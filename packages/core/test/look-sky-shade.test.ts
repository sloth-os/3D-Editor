import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createCube,
  createExportRenderDocument,
  createFCurve,
  createMesh,
  renderSceneSoftware,
  renderShotLinear,
  renderShotPicture,
  setShots,
  type LookSettings,
  type Vec3,
} from '../src';
import { shiningPatches } from '../src/render/film-bounce';

/*
 * What stands in the way of the sky's light in the pictures of the film (render/film-sky-shade.ts), what comes
 * back from what it lights, and what shines by itself (render/film-bounce.ts).
 */

const SIZE = { width: 96, height: 54 };
const SHOT = { id: 'AAAAAAAAAAAAAAAA', name: 'one', frame_start: 1, frame_end: 20 };
const MATTE = { roughness: 1, base_color: [0.5, 0.5, 0.5, 1] as [number, number, number, number] };

/** A floor of 40 m under an even white sky, and boxes on it. */
function field(eye: Vec3 = [0, -4, 1.6], at: Vec3 = [0, 0, 0], light = 1) {
  const doc = SceneDoc.create({ empty: true });
  doc.updateWorld({ environment: 'NONE', color: [light, light, light], strength: 1 });
  const box = (location: Vec3, scale: Vec3, more: object = {}, name = 'Box') =>
    doc.addObject({
      type: 'MESH',
      name,
      data: doc.addMesh(name, createCube({ size: 1 })),
      location,
      scale,
      material_slots: [doc.addMaterial({ name, ...MATTE, ...more })],
    });
  box([0, 0, -0.5], [40, 40, 1], {}, 'Floor');
  const d = [0, 1, 2].map((k) => at[k] - eye[k]);
  const camera = doc.addObject({
    type: 'CAMERA',
    name: 'Camera',
    data: doc.addCamera({ lens: 32 }),
    location: eye,
    rotation_euler: [Math.atan2(Math.hypot(d[0], d[1]), -d[2]), 0, Math.atan2(d[1], d[0]) - Math.PI / 2],
  });
  setShots(doc, [{ ...SHOT, camera }]);
  const shot = { id: SHOT.id, camera };
  const look = (l: Partial<LookSettings>) => doc.updateShotFilm(SHOT.id, { look: l });
  let entry: ReturnType<typeof createExportRenderDocument> | null = null;
  const film = (frame = 1, quality: 'draft' | 'standard' = 'standard') => {
    entry ??= createExportRenderDocument(doc);
    return Float32Array.from(renderShotLinear(entry, shot, frame, { ...SIZE, quality }).film!);
  };
  return { doc, box, camera, shot, look, film };
}

/** Mean green of the pixels around a place of the picture (0 … 1 from the left and from the top). */
function seen(film: ArrayLike<number>, u: number, v: number, r = 2): number {
  const [x, y] = [Math.round(u * SIZE.width), Math.round(v * SIZE.height)];
  let sum = 0;
  for (let j = -r; j <= r; j++)
    for (let i = -r; i <= r; i++) sum += film[((y + j) * SIZE.width + x + i) * 4 + 1];
  return sum / (2 * r + 1) ** 2;
}

/** A table of 2 m × 2 m in the middle of the picture, without its near legs. */
function table(f: ReturnType<typeof field>) {
  f.box([0, 0.4, 0.75], [2, 1.6, 0.06]);
  for (const x of [-0.95, 0.95]) f.box([x, 1.1, 0.37], [0.08, 0.08, 0.72]);
}

/** A room of 4 m × 4 m × 2.5 m around the origin; `open`: a window of 1.4 m × 1 m in its left wall. */
function room(f: ReturnType<typeof field>, open: boolean) {
  f.box([0, 2.1, 1.25], [4.4, 0.2, 2.5]);
  f.box([0, -2.1, 1.25], [4.4, 0.2, 2.5]);
  f.box([2.1, 0, 1.25], [0.2, 4, 2.5]);
  f.box([0, 0, 2.6], [4.4, 4.4, 0.2]);
  if (!open) return f.box([-2.1, 0, 1.25], [0.2, 4, 2.5]);
  f.box([-2.1, 0, 0.4], [0.2, 4, 0.8]);
  f.box([-2.1, 0, 2.15], [0.2, 4, 0.7]);
  f.box([-2.1, -1.35, 1.3], [0.2, 1.3, 1]);
  f.box([-2.1, 1.35, 1.3], [0.2, 1.3, 1]);
}

describe('the shade from the sky', () => {
  it('leaves an open field as it was', () => {
    const f = field();
    const after = f.film();
    f.look({ sky_shade: 0 });
    const before = f.film();
    for (const [u, v] of [
      [0.5, 0.6],
      [0.2, 0.8],
      [0.8, 0.7],
    ])
      expect(Math.abs(seen(after, u, v) / seen(before, u, v) - 1)).toBeLessThan(0.01);
  });

  it('darkens the floor under a table about as much as it is', () => {
    const f = field([0, -4, 1.2], [0, 0.3, 0.3]);
    table(f);
    const film = f.film();
    f.doc.updateRender({ view_transform: 'STANDARD' });
    const traced = renderSceneSoftware(f.doc, {
      ...SIZE,
      engine: 'PATHTRACER',
      samples: 64,
      cameraId: f.camera,
    }).data;
    const true_ = Float64Array.from(traced, (v) => ((v / 255 + 0.055) / 1.055) ** 2.4);
    const share = (p: ArrayLike<number>) => seen(p, 0.5, 0.6) / seen(p, 0.1, 0.6);
    expect(share(true_)).toBeLessThan(0.7);
    expect(Math.abs(share(film) - share(true_))).toBeLessThan(0.16);
    f.look({ sky_shade: 0 });
    expect(share(f.film())).toBeGreaterThan(0.85);
  });

  it('keeps a closed room dark, and lights it from the side of its window', () => {
    const view: [Vec3, Vec3] = [
      [0, -1.8, 1.4],
      [0, 2, 1],
    ];
    const [dark, lit] = [false, true].map((open) => {
      const f = field(...view);
      room(f, open);
      // a post that stands with an edge to the camera
      const post = f.box([0, 0.5, 0.9], [0.6, 0.6, 1.8], {}, 'Post');
      f.doc.updateObject(post, { rotation_euler: [0, 0, Math.PI / 4] });
      return f.film();
    });
    for (const u of [0.45, 0.55]) expect(seen(dark, u, 0.5)).toBeLessThan(0.03);
    expect(seen(lit, 0.45, 0.5)).toBeGreaterThan(1.8 * seen(dark, 0.45, 0.5));
    expect(seen(lit, 0.45, 0.5)).toBeGreaterThan(1.4 * seen(lit, 0.55, 0.5));
  });

  it('draws the same frame alone and after others, with someone walking by', () => {
    const make = () => {
      const f = field([0, -4, 1.2], [0, 0.3, 0.3]);
      table(f);
      const walker = f.box([-1, -0.6, 0.5], [0.4, 0.4, 1], {}, 'Walker');
      f.doc.setFCurve({
        ...createFCurve({ target_type: 'object', target_id: walker, path: 'location', index: 0 }),
        keyframes: [
          { frame: 1, value: -1, interpolation: 'LINEAR' },
          { frame: 11, value: 1, interpolation: 'LINEAR' },
        ],
      });
      return f;
    };
    const alone = make().film(5);
    const f = make();
    for (const at of [1, 2, 3, 4]) f.film(at);
    expect(f.film(5)).toEqual(alone);
  });

  it('draws the same frame alone and after others, with reeds in the wind and a scene that grows', () => {
    const make = () => {
      const f = field([0, -4, 1.2], [0, 0.3, 0.3]);
      const { doc } = f;
      const blade = f.box([0, 0, 0], [1, 1, 1], {}, 'Blade');
      const mesh = createMesh({ ...createCube({ size: 1 }) });
      mesh.positions = mesh.positions.map((v, i) => (i % 3 === 2 ? (v + 0.5) * 1.6 : v * 0.25));
      doc.updateObject(blade, { data: doc.addMesh('Blade', mesh), hide_render: true, hide_viewport: true });
      const feet = [-1.2, -0.7, -0.2, 0.3, 0.8, 1.3].flatMap((x) => [x, 0.4, 0]);
      doc.addObject({
        type: 'MESH',
        name: 'Reeds',
        data: doc.addMesh('Feet', createMesh({ positions: feet })),
        custom_props: { sway: 0.8 },
        particle_systems: [
          {
            id: 'scatter',
            name: 'Scatter',
            show_viewport: true,
            show_render: true,
            settings: {
              count: 6,
              emit_from: 'VERT',
              distribution: 'JITTERED',
              instance_type: 'OBJECT',
              instance_object: blade,
              particle_size: 1,
              rotation_mode: 'GLOBAL_Z',
            },
          },
        ],
      });
      const far = f.box([0, 30, 1], [1, 1, 1], {}, 'Far');
      doc.setFCurve({
        ...createFCurve({ target_type: 'object', target_id: far, path: 'location', index: 2 }),
        keyframes: [
          { frame: 1, value: 1, interpolation: 'LINEAR' },
          { frame: 20, value: 2.3, interpolation: 'LINEAR' },
        ],
      });
      return f;
    };
    const alone = make().film(17);
    const f = make();
    for (const at of [1, 9]) f.film(at);
    expect(f.film(17)).toEqual(alone);
  });

  it('draws the same picture after a colour changed, or a thing went that throws no shadow', () => {
    /** A floor, a wall beside it and a red sheet; `then` changes them after a first picture. */
    const after = (
      drawn: boolean,
      then: (f: ReturnType<typeof field>, wall: string, sheet: string) => void,
    ) => {
      const f = field([0, -4, 1.2], [0, 0.3, 0.3]);
      const wall = f.box([1.5, 0.5, 1], [0.1, 3, 2], {}, 'Wall');
      const sheet = f.box([-1, 0.5, 0.05], [1, 2, 0.02], { base_color: [1, 0.05, 0.05, 1] }, 'Sheet');
      f.doc.updateObject(sheet, { visible_shadow: false });
      const draw = () =>
        Float32Array.from(
          renderShotLinear(createExportRenderDocument(f.doc), f.shot, 1, { ...SIZE, quality: 'standard' })
            .film!,
        );
      if (drawn) draw();
      then(f, wall, sheet);
      return draw();
    };
    const paint = (f: ReturnType<typeof field>, wall: string) =>
      f.doc.updateMaterial(f.doc.getObject(wall)!.material_slots[0]!, { base_color: [0.1, 0.9, 0.1, 1] });
    expect(after(true, paint)).toEqual(after(false, paint));
    const take = (f: ReturnType<typeof field>, _wall: string, sheet: string) => f.doc.removeObject(sheet);
    expect(after(true, take)).toEqual(after(false, take));
  });

  it('stays where it is while the camera moves', () => {
    // straight down on the floor beside a block, from two places a hand apart: the same floor
    const at = (x: number) => {
      const f = field([x, 0, 4], [x, 0.001, 0]);
      f.box([0, 0.5, 0.5], [1, 1, 1]);
      return f.film();
    };
    const pixel = (2 * 4 * (36 / 2 / 32)) / SIZE.width;
    const [a, b] = [at(0), at(8 * pixel)];
    let far = 0;
    for (let y = 30; y < 50; y++)
      for (let x = 20; x < 80; x++) {
        const o = (y * SIZE.width + x) * 4 + 1;
        far = Math.max(far, Math.abs(a[o] - b[o - 32]) / a[o]);
      }
    expect(far).toBeLessThan(0.06);
  });

  it('lies under the feet of a figure, and is weaker in a draft at most by a little', () => {
    const f = field([0, -3, 1], [0, 0, 0.3]);
    for (const x of [-0.12, 0.12]) f.box([x, 0, 0.45], [0.16, 0.26, 0.9], {}, 'Leg');
    f.box([0, 0, 1.25], [0.5, 0.28, 0.7], {}, 'Body');
    const film = f.film();
    const draft = f.film(1, 'draft');
    f.look({ sky_shade: 0 });
    const flat = f.film();
    // (right before the feet)
    expect(seen(film, 0.5, 0.72, 1)).toBeLessThan(0.9 * seen(flat, 0.5, 0.72, 1));
    expect(Math.abs(seen(draft, 0.5, 0.72, 1) / seen(film, 0.5, 0.72, 1) - 1)).toBeLessThan(0.15);
  });

  it('takes half of the shade with half of the setting', () => {
    const f = field([0, -4, 1.2], [0, 0.3, 0.3]);
    table(f);
    const under = [0, 0.5, 1].map((sky_shade) => {
      f.look({ sky_shade });
      return seen(f.film(), 0.5, 0.6);
    });
    expect(under[1]).toBeLessThan(under[0]);
    expect(under[2]).toBeLessThan(under[1]);
  });

  it('changes no picture outside the film', () => {
    const f = field([0, -4, 1.2], [0, 0.3, 0.3]);
    table(f);
    const o = { ...SIZE, cameraId: f.camera, samples: 1, shadows: 'scene' as const };
    const plain = Uint8ClampedArray.from(renderSceneSoftware(f.doc, o).data);
    expect(renderSceneSoftware(f.doc, { ...o, skyShade: 1 }).data).toEqual(plain);
  });
});

describe('what shines by itself', () => {
  it('lights the wall before it, in its colour', () => {
    const f = field([0, -3, 1], [0, 1, 1], 0.1);
    f.box([0, 2, 1.5], [6, 0.1, 3], {}, 'Wall');
    const dark = f.film();
    f.box([0, 1.2, 1], [1, 0.05, 0.6], { emission_color: [0.1, 0.4, 1], emission_strength: 5 }, 'Screen');
    const g = createExportRenderDocument(f.doc);
    const lit = renderShotLinear(g, f.shot, 1, SIZE).film!;
    const o = (Math.round(0.33 * SIZE.height) * SIZE.width + Math.round(0.5 * SIZE.width)) * 4;
    expect(lit[o + 2]).toBeGreaterThan(3 * dark[o + 2]);
    expect(lit[o + 2]).toBeGreaterThan(2 * lit[o]);
  });

  it('gives a square as much light as it sends out, whichever way it is cut', () => {
    const quad = (n: number) => {
      const positions: number[] = [];
      const indices: number[] = [];
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) positions.push(i / n, j / n, 0);
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const a = j * (n + 1) + i;
          indices.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
        }
      return {
        positions,
        indices,
        from: 0,
        to: indices.length,
        turn: 1 as const,
        radiance: [2, 1, 0] as Vec3,
      };
    };
    for (const n of [1, 7]) {
      const p = shiningPatches([quad(n)], [0, 0, 5]);
      let sum = 0;
      for (let o = 0; o < p.length; o += 10) {
        sum += p[o + 6];
        expect([...p.slice(o + 3, o + 6)]).toEqual([0, 0, 1]);
      }
      expect(sum).toBeCloseTo(2, 6);
    }
  });

  it('is the same picture in every order', () => {
    const f = field([0, -3, 1], [0, 1, 1], 0.05);
    f.box([0, 1.2, 1], [1, 0.05, 0.6], { emission_color: [1, 0.4, 0.1], emission_strength: 5 }, 'Screen');
    const entry = createExportRenderDocument(f.doc);
    const draw = (frame: number) =>
      Uint8ClampedArray.from(renderShotPicture(entry, f.shot, frame, { ...SIZE, quality: 'draft' }).data);
    const first = draw(3);
    draw(7);
    expect(draw(3)).toEqual(first);
  });
});
