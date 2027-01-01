import { afterEach, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createCube,
  createEditorState,
  createExportRenderDocument,
  createOperatorRegistry,
  createPlane,
  createUVSphere,
  defaultLook,
  estimateShotPictureBytes,
  renderSceneSoftware,
  renderShotLinear,
  renderShotPicture,
  setShots,
  shotEffort,
  type LightData,
  type LookSettings,
  type MaterialData,
  type MeshData,
  type OperatorContext,
  type Vec3,
} from '../src';
import { createFCurve, insertKeyframe } from '../src/anim/fcurve';
import { compose4, type Mat4 } from '../src/math';
import { pooledBufferBytes, releaseRenderBuffers } from '../src/render/buffers';
import { airPhase, mistShare, mistToSky } from '../src/render/film-air';
import { toonLight } from '../src/render/film-shade';
import { offscreen } from '../src/render/raster';
import { perspectiveView } from '../src/render/view';
import { lookCamera } from './render-desk-helpers';

/* What the film camera draws beyond light and shade: skin and leaves, steps of light, lines, beams, mist. */

afterEach(() => releaseRenderBuffers());

const W = 160;
const H = 90;
const SIZE = { width: W, height: H };

function stage(eye: Vec3 = [0, -6, 0], target: Vec3 = [0, 0, 0]) {
  const doc = SceneDoc.create({ empty: true });
  doc.updateWorld({ color: [0.05, 0.05, 0.05], strength: 1 });
  doc.updateRender({ use_motion_blur: false });
  const camera = lookCamera(doc, eye, target);
  const shot = { id: 'AAAAAAAAAAAAAAAA', name: 'one', camera, frame_start: 1, frame_end: 40 };
  setShots(doc, [shot]);
  const add = (mesh: MeshData, location: Vec3, more: Partial<MaterialData> = {}, scale: Vec3 = [1, 1, 1]) => {
    const material = doc.addMaterial({ base_color: [0.6, 0.6, 0.6, 1], roughness: 1, ...more });
    const id = doc.addObject({
      type: 'MESH',
      name: 'thing',
      data: doc.addMesh('thing', mesh),
      material_slots: [material],
      location,
      scale,
    });
    return { id, material };
  };
  const lamp = (location: Vec3, more: Partial<LightData> = {}, rotation_euler: Vec3 = [0, 0, 0]) =>
    doc.addLight({ type: 'POINT', energy: 400, shadow_soft_size: 0.05, ...more }) &&
    doc.addObject({
      type: 'LIGHT',
      name: 'lamp',
      data: doc.listLights().at(-1)!.id,
      location,
      rotation_euler,
    });
  const look = (l: Partial<LookSettings>) => doc.updateShotFilm(shot.id, { look: l });
  const light = (frame = 1) => {
    const film = renderShotLinear(createExportRenderDocument(doc), shot, frame, SIZE).film!.slice();
    return (x: number, y: number): Vec3 => {
      const o = (y * W + x) * 4;
      return [film[o], film[o + 1], film[o + 2]];
    };
  };
  const picture = (frame = 1) =>
    renderShotPicture(createExportRenderDocument(doc), shot, frame, SIZE).data.slice();
  return { doc, shot, add, lamp, look, light, picture };
}

const ball = () => {
  const m = createUVSphere({ segments: 32, ring_count: 16, radius: 1 });
  return { ...m, faceSmooth: m.faceSmooth.map(() => true) };
};
const sum = (c: Vec3) => c[0] + c[1] + c[2];

describe('surfaces of the film', () => {
  it('skin is redder where the light ends, and as bright as before where it is full', () => {
    const s = stage();
    const { material } = s.add(ball(), [0, 0, 0]);
    s.lamp([-8, 0, 0], { energy: 3000 });
    const plain = s.light();
    s.doc.updateMaterial(material, { subsurface_weight: 1 });
    const skin = s.light();
    // the lamp stands on the left: the middle of the ball is where its light ends
    const [r, , b] = skin(W / 2 + 1, H / 2);
    const [pr, , pb] = plain(W / 2 + 1, H / 2);
    expect(r / b).toBeGreaterThan(1.15 * (pr / pb));
    expect(sum(skin(W / 2 + 1, H / 2))).toBeGreaterThan(sum(plain(W / 2 + 1, H / 2)));
    const full = W / 2 - 14;
    expect(sum(skin(full, H / 2)) / sum(plain(full, H / 2))).toBeGreaterThan(0.75);
    expect(sum(skin(full, H / 2)) / sum(plain(full, H / 2))).toBeLessThan(1.25);
  });

  it('a leaf lets light from behind through, unless wood lies behind it', () => {
    const s = stage();
    const { material } = s.add(createCube({ size: 1 }), [0, 0, 0], {}, [2, 0.004, 2]);
    s.lamp([0, 4, 0]);
    // (what is there without the lamp's light: that of all sides)
    const dark = sum(s.light()(W / 2, H / 2));
    s.doc.updateMaterial(material, { translucency: 0.8 });
    const lit = sum(s.light()(W / 2, H / 2));
    expect(lit).toBeGreaterThan(2 * dark);
    s.add(createCube({ size: 1 }), [0, 1, 0], {}, [3, 0.2, 3]);
    expect(sum(s.light()(W / 2, H / 2))).toBeLessThan(1.3 * dark);
  });

  it('a clear coat has a highlight, hair a shine across its strands', () => {
    const s = stage();
    const { material } = s.add(ball(), [0, 0, 0], { base_color: [0.03, 0.02, 0.02, 1] });
    s.lamp([-1, -6, 3]);
    const most = () => {
      const at = s.light();
      let m = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) m = Math.max(m, sum(at(x, y)));
      return m;
    };
    const dull = most();
    s.doc.updateMaterial(material, { coat_weight: 1, coat_roughness: 0.1 });
    expect(most()).toBeGreaterThan(4 * dull);
    s.doc.updateMaterial(material, { coat_weight: 0, strand_shine: 1 });
    expect(most()).toBeGreaterThan(1.5 * dull);
  });

  it('shows in pictures of the film only', () => {
    const s = stage();
    const { material } = s.add(ball(), [0, 0, 0]);
    s.lamp([-4, -2, 1]);
    const plain = () => renderSceneSoftware(s.doc, { ...SIZE, engine: 'RASTER' }).data.slice();
    const was = plain();
    s.doc.updateMaterial(material, { subsurface_weight: 1, translucency: 0.5, strand_shine: 1 });
    expect(plain()).toEqual(was);
  });
});

describe('steps of light', () => {
  it('rise from dark to full, as many as asked for', () => {
    for (const steps of [2, 3, 5, 8]) {
      const levels = new Set<string>();
      let last = 0;
      for (let i = 0; i <= 1000; i++) {
        const v = toonLight({ steps, softness: 0 }, i / 1000);
        expect(v).toBeGreaterThanOrEqual(last);
        last = v;
        // (what is between two levels is their soft edge)
        const n = v * (steps - 1);
        if (Math.abs(n - Math.round(n)) < 1e-9) levels.add(v.toFixed(6));
      }
      expect(last).toBeCloseTo(1, 9);
      expect(toonLight({ steps, softness: 1 }, 0)).toBe(0);
      expect(levels.size).toBe(steps);
    }
  });

  it('leave a lit ball in a few even tones', () => {
    const s = stage();
    s.add(ball(), [0, 0, 0]);
    s.doc.updateWorld({ color: [0, 0, 0] });
    s.lamp([-9, -6, 6], { energy: 4000, shadow_soft_size: 0 });
    const tones = () => {
      const at = s.light();
      const n = new Map<number, number>();
      for (let x = W / 2 - 24; x < W / 2 + 24; x++) {
        const k = Math.round(sum(at(x, H / 2)) * 12);
        n.set(k, (n.get(k) ?? 0) + 1);
      }
      // how much of the row the two commonest tones take
      const most = [...n.values()].sort((a, b) => b - a);
      return (most[0] + (most[1] ?? 0)) / 48;
    };
    const smooth = tones();
    s.look({ toon: 2, toon_softness: 0 });
    expect(tones()).toBeGreaterThan(smooth + 0.15);
  });
});

describe('ink lines', () => {
  it('run round a thing before a wall, in the width asked for, and nowhere on the wall', () => {
    const s = stage();
    s.add(createCube({ size: 1 }), [0, 0, 0]);
    s.add(createCube({ size: 1 }), [0, 6, 0], {}, [60, 0.1, 60]);
    const plain = s.light();
    /** How dark the lines make each pixel of a row through the cube, 0 to 1. */
    const ink = (outline: number) => {
      s.look({ outline, outline_color: [0, 0, 0], outline_inner: 0 });
      const at = s.light();
      return Array.from({ length: W }, (_, x) => 1 - sum(at(x, H / 2)) / sum(plain(x, H / 2)));
    };
    const all = (row: number[]) => row.reduce((a, b) => a + b, 0);
    const row = ink(24);
    const lines = row.flatMap((v, x) => (v > 0.02 ? [x] : []));
    // two lines of 24 / 1080 of the height, one at each side of the cube, and nothing else
    expect(all(row) / 2).toBeGreaterThan(1.2);
    expect(all(row) / 2).toBeLessThan(2.4);
    expect(lines.length).toBeLessThanOrEqual(8);
    expect(Math.abs(lines[0] + lines.at(-1)! - (W - 1))).toBeLessThanOrEqual(1);
    const thin = all(ink(12));
    expect(thin).toBeGreaterThan(0.35 * all(row));
    expect(thin).toBeLessThan(0.7 * all(row));
  });

  it('draw the edges of a cube with outline_inner, not the seams of a smooth ball or a floor', () => {
    const s = stage([4, -4, 3], [0, 0, 0]);
    s.doc.updateWorld({ color: [0.8, 0.8, 0.8] });
    const { id } = s.add(createCube({ size: 1.6 }), [0, 0, 0]);
    const middle = () => {
      // the corner towards the camera
      const at = s.light();
      let least = Infinity;
      for (let x = W / 2 - 3; x <= W / 2 + 3; x++) least = Math.min(least, sum(at(x, H / 2 + 8)));
      return least;
    };
    s.look({ outline: 24, outline_color: [0, 0, 0], outline_inner: 0 });
    const plain = middle();
    s.look({ outline: 24, outline_color: [0, 0, 0], outline_inner: 1 });
    expect(middle()).toBeLessThan(0.6 * plain);
    s.doc.updateObject(id, { hide_render: true });
    s.add(ball(), [0, 0, 0]);
    s.add(createPlane({ size: 40 }), [0, 0, -1]);
    const lines = s.light();
    s.look({});
    const none = s.light();
    for (const [x, y] of [
      [W / 2, H / 2],
      [W / 2 + 6, H / 2 - 7],
      [W / 2 + 2, H - 4],
      [12, H - 12],
    ])
      expect(sum(lines(x, y))).toBeCloseTo(sum(none(x, y)), 5);
  });

  it('dark ink never brightens, chalk does', () => {
    const s = stage();
    s.doc.updateWorld({ color: [0.01, 0.01, 0.01] });
    s.add(createCube({ size: 1 }), [0, 0, 0]);
    s.add(createCube({ size: 1 }), [0, 6, 0], {}, [60, 0.1, 60]);
    const brightest = () => {
      const at = s.light();
      let m = 0;
      for (let x = 0; x < W; x++) m = Math.max(m, sum(at(x, H / 2)));
      return m;
    };
    const night = brightest();
    s.look({ outline: 24, outline_color: [0.16, 0.1, 0.07] });
    expect(brightest()).toBeLessThanOrEqual(night + 1e-6);
    s.look({ outline: 24, outline_color: [1, 1, 1] });
    expect(brightest()).toBeGreaterThan(1);
  });
});

describe('light in the air', () => {
  /** A dark room with one opening on the right, and a sun outside that shines in through it. */
  const room = () => {
    const s = stage([0, -3.6, 0], [0, 0, 0]);
    s.doc.updateWorld({ color: [0.02, 0.02, 0.02] });
    const wall = (at: Vec3, size: Vec3) => s.add(createCube({ size: 1 }), at, {}, size);
    wall([0, 2, 0], [8.2, 0.2, 6]);
    wall([0, -4, 0], [8.2, 0.2, 6]);
    wall([-4, -1, 0], [0.2, 6, 6]);
    wall([0, -1, 2], [8.2, 6, 0.2]);
    wall([0, -1, -2], [8.2, 6, 0.2]);
    wall([4, -1, -0.5], [0.2, 6, 3.2]);
    const sun = s.lamp([0, 0, 0], { type: 'SUN', energy: 4 }, [0, 0.9, 0]);
    return { ...s, sun };
  };
  const total = (at: (x: number, y: number) => Vec3, x: number, y: number) => {
    let n = 0;
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) n += sum(at(x + i, y + j));
    return n / 25;
  };

  it('a sun through an opening throws a beam, brighter with more dust, and none beside it', () => {
    const s = room();
    const plain = s.light();
    s.look({ shafts: 0.5 });
    const half = s.light();
    s.look({ shafts: 1 });
    const full = s.light();
    // the beam falls from the upper right to the lower left
    const added = (at: typeof plain, x: number, y: number) => total(at, x, y) - total(plain, x, y);
    let most = 0;
    let where: [number, number] = [0, 0];
    for (let y = 6; y < H - 6; y += 4)
      for (let x = 6; x < W - 6; x += 4)
        if (added(full, x, y) > most) {
          most = added(full, x, y);
          where = [x, y];
        }
    expect(most).toBeGreaterThan(0.01);
    expect(added(half, ...where)).toBeGreaterThan(0.2 * most);
    expect(added(half, ...where)).toBeLessThan(most);
    expect(Math.abs(added(full, 10, 10))).toBeLessThan(0.1 * most);
  });

  it('needs a light with shadows, and look.describe says so', () => {
    const s = room();
    s.doc.updateLight(s.doc.listLights()[0].id, { use_shadow: false });
    const plain = s.picture();
    s.look({ shafts: 1 });
    expect(s.picture()).toEqual(plain);
    const look = { ...defaultLook(), shafts: 1 };
    expect(shotEffort(s.doc, s.shot.id, look).without_effect.join()).toContain('shafts');
    s.doc.updateLight(s.doc.listLights()[0].id, { use_shadow: true });
    expect(shotEffort(s.doc, s.shot.id, look).without_effect).toEqual([]);
  });

  it('a lamp with a beam of its own throws it without any look, cut off by what stands in it', () => {
    const s = stage([0, -12, 0], [0, 0, 0]);
    const at: Vec3 = [-5, 0, 0];
    const spot = { type: 'SPOT', energy: 900, spot_size: 0.3, shadow_soft_size: 0.1 } as const;
    s.lamp(at, spot, [0, -Math.PI / 2, 0]);
    const plain = s.light();
    const id = s.doc.listLights()[0].id;
    s.doc.updateLight(id, { beam: 1 });
    const beam = s.light();
    const lit = (f: typeof plain, x: number, y = H / 2) => total(f, x, y) - total(plain, x, y);
    const right = W / 2 + 40;
    expect(lit(beam, W / 2)).toBeGreaterThan(0.01);
    // held together: hardly paler farther on, nothing behind the lamp or beside it
    expect(lit(beam, right)).toBeGreaterThan(0.4 * lit(beam, W / 2));
    expect(lit(beam, 4)).toBeLessThan(0.02 * lit(beam, W / 2));
    expect(lit(beam, W / 2, 6)).toBeLessThan(0.02 * lit(beam, W / 2));
    const post = s.add(createCube({ size: 1 }), [1, 0, 0], {}, [0.2, 3, 3]);
    const cut = s.light();
    s.doc.updateLight(id, { beam: 0 });
    const dark = s.light();
    expect(total(cut, right, H / 2) - total(dark, right, H / 2)).toBeLessThan(0.05 * lit(beam, right));
    expect(post.id).toBeTruthy();
  });

  it('comes back from all sides together as the light that was sent out', () => {
    for (const even of [0, 0.45, 1]) {
      let all = 0;
      const n = 4000;
      for (let i = 0; i < n; i++) all += (airPhase(((i + 0.5) / n) * 2 - 1, even) * 4 * Math.PI) / n;
      expect(all).toBeCloseTo(1, 3);
    }
  });
});

describe('mist on the ground', () => {
  const m = { base: 1, height: 3 };
  it('is as much on a way as its thickness summed up along it', () => {
    const thick = (z: number) => (z < m.base ? 1 : Math.exp(-(z - m.base) / m.height));
    for (const [a, b] of [
      [0, 10],
      [10, 0],
      [-4, 0.5],
      [6, 6],
      [2, 2.0005],
    ]) {
      let all = 0;
      for (let i = 0; i < 2000; i++) all += thick(a + ((b - a) * (i + 0.5)) / 2000) / 2000;
      expect(mistShare(m, a, b)).toBeCloseTo(all, 3);
    }
    let all = 0;
    for (let t = 0.005; t < 400; t += 0.01) all += thick(2 + 0.25 * t) * 0.01;
    expect(mistToSky(m, 2, 0.25)).toBeCloseTo(all, 2);
    expect(mistToSky(m, 2, 0)).toBe(Infinity);
  });

  it('hides the foot of a tower and leaves its top clear', () => {
    const s = stage([0, -30, 6], [0, 0, 6]);
    s.doc.updateWorld({ mist_density: 0.05, mist_color: [0, 0, 1], color: [0.5, 0.5, 0.5] });
    s.add(createCube({ size: 1 }), [0, 0, 6], {}, [3, 3, 20]);
    const blue = (at: (x: number, y: number) => Vec3, y: number) => at(W / 2, y)[2] / at(W / 2, y)[0];
    const even = s.light();
    s.doc.updateWorld({ mist_height: 2 });
    const ground = s.light();
    expect(blue(ground, H - 3)).toBeGreaterThan(2 * blue(ground, 3));
    expect(blue(ground, 3)).toBeLessThan(0.7 * blue(even, 3));
  });
});

describe('frames of a drawn film', () => {
  const everything = (s: ReturnType<typeof stage>) => {
    s.look({ toon: 3, outline: 3, outline_inner: 0.5, shafts: 0.7 });
    s.add(ball(), [-1, 0, 0], { subsurface_weight: 0.5, coat_weight: 0.5, strand_shine: 0.5 });
    const { id } = s.add(createCube({ size: 1 }), [1, 0, 0], { translucency: 0.5, sheen_weight: 1 });
    s.lamp([-3, -3, 2], { beam: 0.5 });
    s.lamp([3, -3, 3], { type: 'SPOT', beam: 1 }, [0.8, 0.6, 0]);
    let keys = createFCurve({ target_type: 'object', target_id: id, path: 'location', index: 2 });
    keys = insertKeyframe(insertKeyframe(keys, 1, -1, 'LINEAR'), 21, 1, 'LINEAR');
    s.doc.setFCurve(keys);
  };

  it('are the same alone, played, and after pictures of another project', () => {
    const s = stage();
    everything(s);
    releaseRenderBuffers();
    const cold = s.picture(9);
    s.picture(7);
    s.picture(8);
    expect(s.picture(9)).toEqual(cold);
    // the same lamps, other things before them
    const other = stage();
    everything(other);
    other.add(createCube({ size: 1 }), [0, -1, 1]);
    other.picture(9);
    expect(s.picture(9)).toEqual(cold);
  });

  it('are counted in the memory of a picture', () => {
    const s = stage();
    everything(s);
    releaseRenderBuffers();
    s.picture(3);
    const counted = estimateShotPictureBytes(s.doc, s.shot.id, SIZE);
    expect(counted).toBeGreaterThanOrEqual(pooledBufferBytes());
    s.look({});
    expect(estimateShotPictureBytes(s.doc, s.shot.id, SIZE)).toBeLessThan(counted);
  });
});

describe('what lies outside of a view', () => {
  it('is told by a ball as by the eight corners of the box', () => {
    const view = perspectiveView([0, 0, 0], [0, 1, 0], [0, 0, 1], 1, 1.6, 0.1, 50);
    const mesh = createCube({ size: 1 });
    let seed = 7;
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
    const V = view.viewProj;
    const slow = (M: Mat4) => {
      let all = 63;
      for (let i = 0; i < 8; i++) {
        const p = [i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5];
        const w = [0, 1, 2].map((k) => M[k] * p[0] + M[4 + k] * p[1] + M[8 + k] * p[2] + M[12 + k]);
        const c = [0, 1, 2, 3].map((k) => V[k] * w[0] + V[4 + k] * w[1] + V[8 + k] * w[2] + V[12 + k]);
        let out = 0;
        for (let k = 0; k < 3; k++)
          out |= ((c[k] < -c[3] ? 1 : 0) << (2 * k)) | ((c[k] > c[3] ? 2 : 0) << (2 * k));
        all &= out;
      }
      return all !== 0;
    };
    let hidden = 0;
    for (let i = 0; i < 3000; i++) {
      const M = compose4(
        [rnd() * 40, rnd() * 60, rnd() * 40],
        [rnd() * 3, rnd() * 3, rnd() * 3],
        [0.1 + 6 * Math.abs(rnd()), 0.1 + 6 * Math.abs(rnd()), 0.1 + 3 * Math.abs(rnd())],
      );
      const o = offscreen(view, mesh, M);
      expect(o).toBe(slow(M));
      if (o) hidden++;
    }
    expect(hidden).toBeGreaterThan(500);
    expect(hidden).toBeLessThan(2900);
  });
});

describe('operators', () => {
  it('set beams, skin and ground mist, and say what has no effect', () => {
    const s = stage();
    const { material } = s.add(ball(), [0, 0, 0], { emission_strength: 3, emission_color: [1, 0.5, 0.2] });
    const warnings: string[] = [];
    const ctx: OperatorContext = {
      doc: s.doc,
      state: createEditorState(),
      origin: s.doc.origin,
      source: 'test',
      report: (level, message) => void (level === 'WARNING' && warnings.push(message)),
    };
    const reg = createOperatorRegistry();
    const run = (id: string, params: object) => {
      const r = reg.run<Record<string, any>>(ctx, id, params);
      if (!r.ok) throw new Error(`${id}: ${r.error}`);
      return r.result as Record<string, any>;
    };
    const effort = () => run('look.describe', { target: 'shot', id: 'one' }).effort;
    // what glows lights its surroundings with the shade from the sky, and nothing without it
    expect(effort().without_effect).toEqual([]);
    run('look.set', { target: 'shot', id: 'one', sky_shade: 0 });
    expect(effort().without_effect.join()).toContain('glowing');
    const lamp = s.lamp([-3, -3, 2]);
    expect(effort()).toMatchObject({ shadow_lamps: 1, without_effect: [] });
    run('light.properties_set', { object: lamp, beam: 0.7 });
    expect(s.doc.listLights()[0].beam).toBe(0.7);
    run('light.properties_set', { object: lamp, use_shadow: false, beam: 1 });
    expect(warnings.join()).toContain('beam');
    for (let i = 0; i < 4; i++) s.lamp([i, -4, 2]);
    expect(effort().slow.join()).toContain('use_shadow: false');
    run('material.update', { material, subsurface_weight: 0.5, strand_shine: 0.2 });
    expect(s.doc.getMaterial(material)).toMatchObject({ subsurface_weight: 0.5, strand_shine: 0.2 });
    run('world.mist_set', { density: 0.02, height: 4, base: 1 });
    expect(s.doc.getWorld()).toMatchObject({ mist_density: 0.02, mist_height: 4, mist_base: 1 });
  });
});
