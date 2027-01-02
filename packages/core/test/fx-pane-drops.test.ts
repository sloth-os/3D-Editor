import { afterAll, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createPlane,
  releaseRenderBuffers,
  renderSceneSoftware,
  type PaneDrops,
  type SoftwareRenderOptions,
} from '../src';
import { SceneEvaluator } from '../src/eval/evaluate';
import { getShots } from '../src/desk/shots';
import { rippleFilm } from '../src/film/ripple';
import { PaneShade, isPane } from '../src/render/film-drops';
import { setup } from './light-helpers';

/* Rain on window panes: fx.pane_drops and render/film-drops.ts (docs/film-effects.md, "Drops on panes"). */

afterAll(() => releaseRenderBuffers());

const drops = (x: Partial<PaneDrops> = {}): PaneDrops => ({ amount: 0.7, seed: 1, seconds: 600, ...x });

/** Cover over a square metre of a pane that looks along −Y, in steps of 2 mm. */
function pane(d: PaneDrops, face = -1): number[] {
  const s = new PaneShade(d);
  const out: number[] = [];
  for (let z = 1; z < 1.5; z += 0.004)
    for (let x = 0; x < 0.5; x += 0.004) {
      s.at(x, 2, z, 0, face, 0.001);
      out.push(s.cover);
    }
  return out;
}
const share = (c: number[]) => c.reduce((a, b) => a + b, 0) / c.length;

describe('the drops of a pane', () => {
  it('follow from place, seed and time alone, the same on both faces', () => {
    expect(pane(drops())).toEqual(pane(drops()));
    expect(pane(drops(), 1)).toEqual(pane(drops()));
    expect(pane(drops({ seed: 2 }))).not.toEqual(pane(drops()));
  });

  it('gather with the time and with the rain', () => {
    const at = (seconds: number, amount = 0.7) => share(pane(drops({ seconds, amount })));
    expect(at(0)).toBe(0);
    expect(at(2)).toBeGreaterThan(0);
    expect(at(8)).toBeGreaterThan(at(2));
    expect(at(60)).toBeGreaterThan(at(8));
    expect(at(60, 1)).toBeGreaterThan(at(60, 0.3));
    expect(at(60, 1)).toBeLessThan(0.5);
  });

  it('run down: what moves from one frame to the next is little, and it moves', () => {
    const [a, b] = [pane(drops({ seconds: 100 })), pane(drops({ seconds: 100 + 1 / 24 }))];
    const other = a.filter((v, i) => Math.abs(v - b[i]) > 0.3).length;
    expect(other).toBeGreaterThan(0);
    expect(other / a.length).toBeLessThan(0.03);
  });

  it('lie on upright panes alone', () => {
    const s = new PaneShade(drops({ amount: 1 }));
    let any = false;
    for (let x = 0; x < 1; x += 0.01) any ||= s.at(x, x * 0.7, 1, 0.05, 0.05, 0.001);
    expect(any).toBe(false);
  });

  it('know a pane by its name', () => {
    for (const n of ['Window Glass', 'Kitchen Pane', 'Lamp Room Clear Glass', 'Lit Windows', 'glass.001'])
      expect(isPane(n), n).toBe(true);
    for (const n of ['Lamp Glass', 'Lens Glass', 'Inn Bottle Glass', 'Oak', undefined])
      expect(isPane(n), n).toBe(false);
  });
});

/** A pane before a light wall, seen from the front. */
function window_(panes?: PaneDrops): SceneDoc {
  const doc = SceneDoc.create({ empty: true });
  const plane = doc.addMesh('Plane', createPlane({ size: 3 }));
  const add = (name: string, y: number, base_color: [number, number, number, number], transmission = 0) => {
    const m = doc.addMaterial({ name, base_color, transmission, roughness: transmission ? 0.05 : 0.9 });
    return doc.addObject({
      ...{ type: 'MESH', name, data: plane, location: [0, y, 1], material_slots: [m] },
      rotation_euler: [Math.PI / 2, 0, 0],
    });
  };
  add('Wall', 2, [0.1, 0.5, 0.2, 1]);
  add('Glass', 0, [1, 1, 1, 1], 1);
  doc.updateWorld({
    ...{ environment: 'SKY', sun_elevation: 0.7 },
    ...(panes && { ground: { wet: 0, puddles: 0, snow: 0, panes } }),
  });
  return doc;
}
const picture = (doc: SceneDoc, more: Partial<SoftwareRenderOptions> = {}) =>
  renderSceneSoftware(doc, {
    ...{ width: 96, height: 54, samples: 1, engine: 'RASTER', filmLight: 'standard', msaa: true },
    view: { position: [0, -0.6, 1], target: [0, 0, 1], up: [0, 0, 1], fovY: 0.6 },
    ...more,
  }).data;

describe('the picture', () => {
  it('has drops in a film, and only there; on the things named', () => {
    const differ = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 6) n++;
      return n / (a.length / 4);
    };
    const dry = picture(window_());
    const wet = picture(window_(drops({ seconds: undefined })));
    expect(differ(dry, wet)).toBeGreaterThan(0.04);
    expect(differ(dry, wet)).toBeLessThan(0.7);
    const plain = { filmLight: undefined };
    expect(picture(window_(drops()), plain)).toEqual(picture(window_(), plain));
    expect(picture(window_(drops({ objects: ['nobody'] })))).toEqual(dry);
    expect(picture(window_(drops({ amount: 0 })))).toEqual(dry);
  });
});

describe('fx.pane_drops', () => {
  const SCRIPT = 'INT. LAMP ROOM - DAY\n\nRain.\n\nINT. LAMP ROOM - NIGHT\n\nQuiet.\n';
  function film() {
    const t = setup();
    t.run('film.script_set', { text: SCRIPT });
    const r = t.run('set.create', { kind: 'INTERIOR', variant: 'LAMP_ROOM', name: 'Lamp Room', scene: '1' });
    t.run('film.scene', { number: '2', set: 'Lamp Room' });
    const camera = r.camera_spots.find((s: { camera: string | null }) => s.camera).camera;
    const shots = ['1', '2'].map((scene, i) => {
      t.run('desk.shot_add', {
        ...{ name: `S${scene}`, camera },
        ...{ frame_start: 1 + i * 48, frame_end: 48 + i * 48 },
      });
      const { id } = getShots(t.doc).find((s) => s.name === `S${scene}`)!;
      t.doc.updateShotFilm(id, { scene });
      return id;
    });
    const at = (i: number, frame: number) =>
      new SceneEvaluator(t.doc).evaluate(frame, { forRender: true, shot: shots[i] }).world.ground?.panes;
    return { ...t, at };
  }

  it('puts them on the panes of a set in one scene, counts their seconds and takes them away', () => {
    const { doc, run, at } = film();
    const r = run('fx.pane_drops', { on: 'Lamp Room', scene: 1, amount: 0.5, from: 25 });
    expect(r).toMatchObject({ scene: '1', panes: 1, drops: { amount: 0.5, seed: 1, from: 25 } });
    expect(at(0, 20)).toBeUndefined();
    expect(at(0, 49)).toMatchObject({ amount: 0.5, seconds: 1 });
    expect(at(1, 60)).toBeUndefined();
    expect(doc.getWorld().ground).toBeUndefined();
    rippleFilm(doc, { after: 10, delta: 24 });
    expect(doc.getFilm().scenes['1'].world!.ground!.panes!.from).toBe(49);
    run('fx.pane_drops', { scene: 1, remove: true });
    expect(doc.getFilm().scenes['1'].world?.ground ?? null).toBeNull();
  });

  it('stays when the scene gets its weather, and goes when that is dry', () => {
    const { run, at } = film();
    run('fx.pane_drops', { scene: 1 });
    run('set.weather', { scene: 1, kind: 'RAIN' });
    expect(at(0, 20)).toMatchObject({ amount: 0.6 });
    run('set.weather', { scene: 1, kind: 'DRY' });
    expect(at(0, 20)).toBeUndefined();
  });

  it('says when there is no pane, no such set and no such scene', () => {
    const { fail } = film();
    const no = (id: string, p: unknown) => fail(id, p).error;
    expect(no('fx.pane_drops', { on: 'Nowhere' })).toMatch(/no set and no object 'Nowhere'/);
    expect(no('fx.pane_drops', { on: 'Mug', scene: 1 })).toMatch(/has a pane/);
    expect(no('fx.pane_drops', { scene: 9 })).toMatch(/9/);
  });
});
