import { describe, expect, it } from 'vitest';
import { DeskScene } from '../src/desk/layout';
import { getShots } from '../src/desk/shots';
import { SceneEvaluator } from '../src/eval/evaluate';
import { createExportRenderDocument } from '../src/export/document';
import { renderShotLinear } from '../src/look/picture';
import type { Vec3 } from '../src/math/types';
import { ShotLightProbe } from '../src/sets/light/measure';
import { listRigs } from '../src/sets/light/rig-write';
import {
  KEY_IRRADIANCE,
  LIGHT_RIGS,
  RIG_ROLES,
  farSide,
  kelvinColor,
  layRig,
  luminance,
  turnBetween,
} from '../src/sets/light/rigs';
import { RIG_MOST_LAMPS } from '../src/sets/costs';
import { setup } from './light-helpers';

/* Light rigs, the light of whole scenes and the lamps of one shot (docs/film-sets.md). */

const plain = { side: 1 as const, intensity: 1, warmth: 0, distance: 1, figure_only: null };
const figure = (stature = 1.7) => ({ face: [0, 0, 1.5] as Vec3, stature, facing: 0.6, camera: 0 });
/** Light of a laid lamp on a face turned to it. */
const arrives = (l: { type: string; energy: number; size: number; at: Vec3 }): number => {
  const d = Math.hypot(l.at[0], l.at[1], l.at[2] - 1.5);
  return l.type === 'AREA'
    ? l.energy / Math.PI / (d * d + l.size ** 2 * 0.0625)
    : l.energy / (4 * Math.PI) / (d * d + l.size ** 2 * 0.25);
};

describe('the rigs as data', () => {
  it('have a key light, few lamps and names of their own', () => {
    expect(Object.keys(LIGHT_RIGS).length).toBeGreaterThanOrEqual(20);
    for (const r of Object.values(LIGHT_RIGS)) {
      expect(r.lamps.length, r.id).toBeLessThanOrEqual(RIG_MOST_LAMPS);
      expect(new Set(r.lamps.map((l) => l.key)).size, r.id).toBe(r.lamps.length);
      for (const l of r.lamps) expect(RIG_ROLES).toContain(l.role);
      expect(r.description.length, r.id).toBeGreaterThan(20);
    }
  });

  it('light a face the same from near and far, and a child like a giant', () => {
    for (const r of Object.values(LIGHT_RIGS))
      for (const stature of [0.9, 1.7, 2.6])
        for (const distance of [0.5, 1, 3])
          for (const l of layRig(r.lamps, figure(stature), { ...plain, distance })) {
            const level = r.lamps.find((q) => q.key === l.key)!.level;
            expect(arrives(l) / (level * KEY_IRRADIANCE), `${r.id} ${l.key}`).toBeCloseTo(1, 5);
          }
  });

  it('come nearer where a wall stands, with the same light', () => {
    const lamps = LIGHT_RIGS.WINDOW.lamps;
    const near = layRig(lamps, figure(), { ...plain, figure_only: false }, () => 0.8);
    for (const l of near) {
      expect(Math.hypot(l.at[0], l.at[1], l.at[2] - 1.5)).toBeLessThanOrEqual(0.8 + 1e-9);
      expect(arrives(l)).toBeCloseTo(l.irradiance, 6);
    }
  });

  it('turn over with the side, and get warmer and cooler', () => {
    const [r, l] = [1, -1].map((side) =>
      layRig(LIGHT_RIGS.SPLIT.lamps, { ...figure(), facing: 0 }, { ...plain, side: side as 1 }),
    );
    expect(r[0].at[1]).toBeCloseTo(-l[0].at[1], 9);
    const tone = (warmth: number) => {
      const [a, , b] = layRig(LIGHT_RIGS.THREE_POINT.lamps, figure(), { ...plain, warmth })[0].color;
      return a / b;
    };
    expect(tone(1)).toBeGreaterThan(tone(0));
    expect(tone(0)).toBeGreaterThan(tone(-1));
    expect(luminance(kelvinColor(4000))).toBeCloseTo(1, 6);
  });

  it('choose the cheek that is turned from the camera', () => {
    expect(farSide(0.8, 0)).toBe(1);
    expect(farSide(-0.8, 0)).toBe(-1);
    expect(farSide(Math.PI - 0.5, Math.PI + 0.5)).toBe(-1);
    expect(turnBetween(3, -3)).toBeCloseTo(2 * Math.PI - 6, 9);
  });
});

/** Two people in a dark place, seen by two shots from different sides; both shots belong to scene 1. */
function stage() {
  const t = setup();
  const { doc, run } = t;
  const mira = run('desk.actor_add', { name: 'Mira', kind: 'woman', location: [0, 0, 0] });
  run('desk.actor_add', { name: 'Tom', kind: 'man', location: [1.6, 0, 0] });
  // far off and faint: a scene without any lamp gets a studio's
  const faint = doc.addLight({ name: 'Star', type: 'SUN', energy: 0.05 });
  doc.addObject({ type: 'LIGHT', name: 'Star', data: faint, location: [0, 0, 50] });
  doc.updateWorld({ environment: 'NONE', color: [0.01, 0.012, 0.02], strength: 1 });
  doc.updateFilm({
    scenes: { '1': { set: null, mood: '', palette: [], world: null, lights: {}, look: null, notes: '' } },
  });
  const add = (name: string, at: Vec3, start: number) => {
    const data = doc.addCamera({ name, lens: 40 });
    const [dx, dy] = [at[0] - 0.8, at[1]];
    const camera = doc.addObject({
      type: 'CAMERA',
      name,
      data,
      location: at,
      rotation_euler: [Math.PI / 2, 0, Math.atan2(dy, dx) + Math.PI / 2],
    });
    run('desk.shot_add', { name, camera, frame_start: start, frame_end: start + 23 });
    const shot = getShots(doc).find((s) => s.name === name)!;
    doc.updateShotFilm(shot.id, { scene: '1' });
    return shot.id;
  };
  const a = add('A', [0.8, -5, 1.5], 1);
  const b = add('B', [-2.5, -4, 1.5], 25);
  return { ...t, a, b, mira };
}

const luma = (doc: Parameters<typeof createExportRenderDocument>[0], shot: string, frame: number): number => {
  const entry = createExportRenderDocument(doc);
  const s = getShots(doc).find((q) => q.id === shot)!;
  const { film } = renderShotLinear(entry, s, frame, {
    width: 96,
    height: 54,
    quality: 'draft',
    plain: true,
  });
  let sum = 0;
  for (let i = 0; i < film!.length; i += 4) sum += film![i] + film![i + 1] + film![i + 2];
  return sum;
};

describe('light_rig.add, update, remove', () => {
  it('hangs the lamps from an empty that goes along with the figure', () => {
    const { doc, run } = stage();
    const r = run('light_rig.add', { rig: 'THREE_POINT', subject: 'Mira' });
    expect(r.lamps.map((l: { role: string }) => l.role)).toEqual(
      expect.arrayContaining(['KEY', 'FILL', 'RIM']),
    );
    const at = () => {
      const m = new SceneEvaluator(doc).evaluate(1).byId.get(r.lamps[0].object)!.worldMatrix;
      return [m[12], m[13], m[14]];
    };
    const was = at();
    const actor = doc.resolveObject('Mira')!;
    doc.updateObject(actor.id, { location: [3, 1, 0] });
    const now = at();
    expect(now[0] - was[0]).toBeCloseTo(3, 4);
    expect(now[1] - was[1]).toBeCloseTo(1, 4);
  });

  it('puts a large lamp that glints little behind somebody in shiny clothes', () => {
    const { doc, run } = stage();
    const rim = (...wears: string[]) => {
      const clothes = [...wears, 'trousers'].map((item) => ({ item }));
      run('character.dress', { actor: 'Mira', clothes });
      const r = run('light_rig.add', { rig: 'THREE_POINT', subject: 'Mira' });
      const lamp = r.lamps.find((l: { role: string }) => l.role === 'RIM').object;
      const light = doc.getLight(doc.getObject(lamp)!.data!)!;
      run('light_rig.remove', { name: r.name });
      return light;
    };
    const wool = rim('sweater', 'wellies');
    expect(wool.specular_factor).toBeUndefined();
    const oilcloth = rim('raincoat');
    expect(oilcloth.specular_factor).toBeCloseTo(0.3, 9);
    expect(oilcloth.size).toBeGreaterThan(wool.size * 2);
    // the light on hair and shoulders is the same
    expect(oilcloth.energy).toBeCloseTo(wool.energy, 6);
  });

  it('burns in its shot alone when it is for a shot', () => {
    const { doc, run, a, b } = stage();
    const [darkA, darkB] = [luma(doc, a, 12), luma(doc, b, 36)];
    const r = run('light_rig.add', { rig: 'THREE_POINT', subject: 'Mira', shot: 'A' });
    expect(luma(doc, a, 12)).toBeGreaterThan(darkA * 1.5);
    expect(luma(doc, b, 36)).toBeCloseTo(darkB, 6);
    expect(doc.getObject(r.rig)!.hide_render).toBe(true);
    run('light_rig.update', { name: r.name, shot: 'B' });
    expect(luma(doc, a, 12)).toBeCloseTo(darkA, 6);
    expect(luma(doc, b, 36)).toBeGreaterThan(darkB * 1.5);
  });

  it('lights nobody but its figure with lamps that are for the figure alone', () => {
    const { doc, run, a } = stage();
    const face = (name: string): number => {
      const s = getShots(doc).find((q) => q.id === a)!;
      const id = doc.resolveObject(name)!.id;
      const p = new ShotLightProbe(createExportRenderDocument(doc), s, 12, [id]);
      return p.face(p.faces[0]).brightness;
    };
    const [mira, tom] = [face('Mira'), face('Tom')];
    run('light_rig.add', { rig: 'SOFT_PORTRAIT', subject: 'Mira', shot: 'A', figure_only: true });
    expect(face('Mira')).toBeGreaterThan(mira + 0.2);
    expect(face('Tom')).toBeCloseTo(tom, 3);
  });

  it('is one step to undo, and goes without a trace', () => {
    const { doc, run, a } = stage();
    const was = JSON.stringify([doc.listObjects(), doc.getShotFilm(a), doc.getFilm()]);
    const r = run('light_rig.add', { rig: 'CAMPFIRE', subject: 'Mira', shot: ['A', 'B'] });
    expect(doc.listFCurves().length).toBeGreaterThan(0);
    const curves = doc.listFCurves().length;
    run('light_rig.remove', { name: r.name });
    expect(doc.listFCurves().length).toBeLessThan(curves);
    expect(JSON.stringify([doc.listObjects(), doc.getFilm()])).toBe(
      JSON.stringify([JSON.parse(was)[0], JSON.parse(was)[2]]),
    );
    expect(Object.keys(doc.getShotFilm(a).objects ?? {})).toEqual([]);
  });

  it('flickers the same whichever frame is asked first', () => {
    const { doc, run } = stage();
    const r = run('light_rig.add', { rig: 'CANDLE', subject: 'Mira' });
    const id = r.lamps.find((l: { key: string }) => l.key === 'key').object;
    const at = (order: number[]) => {
      const e = new SceneEvaluator(doc);
      return new Map(order.map((f) => [f, e.evaluate(f).byId.get(id)!.light!.energy]));
    };
    const [x, y] = [at([1, 7, 13, 29]), at([29, 13, 1, 7])];
    for (const [f, v] of x) expect(y.get(f)).toBe(v);
    expect(new Set(x.values()).size).toBe(4);
    for (const v of x.values()) expect(v).toBeGreaterThanOrEqual(0);
  });

  it('says what is wrong', () => {
    const { fail } = stage();
    expect(fail('light_rig.add', { rig: 'THREE_POINT', subject: 'Nobody' }).code).toBe('NOT_FOUND');
    expect(fail('light_rig.add', { rig: 'THREE_POINT', subject: 'Mira', scene: '9' }).error).toContain(
      'scene 9',
    );
    expect(fail('light_rig.update', { name: 'x' }).code).toBe('NOT_FOUND');
    expect(fail('light_rig.remove', {}).error).toContain('which rigs');
  });
});

describe('light_rig.auto', () => {
  it('makes dark faces readable, keeps the key on one side and says what it did', () => {
    const { doc, run, a, b } = stage();
    const r = run('light_rig.auto', {});
    expect(r.scenes).toHaveLength(1);
    const people = r.scenes[0].shots.flatMap((s: any) => s.people);
    expect(people.length).toBeGreaterThanOrEqual(4);
    for (const p of people) if (p.before) expect(p.after.face_pct, p.name).toBeGreaterThan(p.before.face_pct);
    const report = run('light_rig.report', { scene: '1' });
    const seen = report.shots.flatMap((s: any) => s.faces);
    for (const f of seen) expect(f.face_pct).toBeGreaterThan(30);
    expect(
      report.shots.flatMap((s: any) => s.warnings).filter((w: string) => /other side|too dark/.test(w)),
    ).toEqual([]);
    // what was promised is what is rendered
    for (const [i, id] of [a, b].entries()) {
      const s = getShots(doc).find((q) => q.id === id)!;
      const p = new ShotLightProbe(
        createExportRenderDocument(doc),
        s,
        s.frame_start + 12,
        new DeskScene(doc).actorIds(),
      );
      for (const f of p.faces) {
        const told = r.scenes[0].shots[i].people.find((q: any) => q.name === doc.getObject(f.actor)!.name);
        if (told?.after) expect(Math.abs(p.face(f).brightness * 100 - told.after.face_pct)).toBeLessThan(14);
      }
    }
  }, 60_000);

  it('gives dark skin more light than light skin, and lets it be dark', () => {
    const lit = (skin: [number, number, number]) => {
      const { doc, run, a } = stage();
      // (the figures are made of one material a part; the face shows its first)
      for (const m of doc.listMaterials()) doc.updateMaterial(m.id, { base_color: [...skin, 1] });
      const people = run('light_rig.auto', {}).scenes[0].shots.flatMap((s: any) => s.people);
      const energy = (key: string) =>
        Math.max(
          0,
          ...listRigs(doc).flatMap((r) => r.lamps.filter((l) => l.key === key).map((l) => l.light.energy)),
        );
      const s = getShots(doc).find((q) => q.id === a)!;
      const probe = new ShotLightProbe(
        createExportRenderDocument(doc),
        s,
        s.frame_start + 12,
        new DeskScene(doc).actorIds(),
      );
      const seen = probe.faces.map((f) => probe.face(f).brightness);
      return { face: seen.reduce((x, y) => x + y) / seen.length, told: people[0].after.face_pct, energy };
    };
    const pale = lit([0.9, 0.38, 0.16]);
    const dark = lit([0.16, 0.047, 0.016]);
    // three stops between the skins: more than one of them stays in the picture, and none of the face is lost
    expect(dark.face).toBeLessThan(pale.face * 0.75);
    expect(dark.face).toBeGreaterThan(0.18);
    expect(dark.told).toBeLessThan(pale.told * 0.75);
    const [key, rim] = ['key', 'rim'].map((k) => dark.energy(k) / pale.energy(k));
    expect(key).toBeGreaterThan(1.3);
    expect(key).toBeLessThan(4);
    // hair and clothes are no darker than anybody's: their edge is the same
    expect(rim).toBeGreaterThan(0.5);
    expect(rim).toBeLessThan(1.6);
  }, 120_000);

  it('can be run again: the same lamps, not more of them', () => {
    const { doc, run } = stage();
    run('light_rig.auto', {});
    const energies = () =>
      listRigs(doc)
        .flatMap((r) => r.lamps.map((l) => `${r.name} ${l.key} ${l.light.energy}`))
        .sort();
    const first = energies();
    const again = run('light_rig.auto', { scene: '1' });
    expect(energies()).toEqual(first);
    expect(again.scenes[0].removed).toBeGreaterThan(0);
  }, 60_000);

  it('keeps a rig whose lamps somebody has changed, unless it is told to replace it', () => {
    const { doc, run } = stage();
    run('light_rig.auto', {});
    const [r] = listRigs(doc);
    const lamp = doc.getObject(r.lamps[0].id)!;
    doc.updateLight(lamp.data!, { energy: 777 });
    expect(run('light_rig.auto', {}).scenes[0].kept).toEqual([r.name]);
    expect(doc.getLight(lamp.data!)!.energy).toBe(777);
    run('light_rig.auto', { replace: true });
    expect(doc.getObject(lamp.id)).toBeNull();
  }, 60_000);

  it('takes a pale scene down for all its shots, and keeps an exposure somebody has set', () => {
    const { doc, run } = stage();
    doc.updateWorld({ environment: 'NONE', color: [1, 1, 1], strength: 1 });
    const of = () => doc.getFilm().scenes['1'];
    const codes = () =>
      run('look.exposure_check', { shots: ['A'] }).shots[0].findings.map((f: { code: string }) => f.code);
    expect(codes()).toContain('PALE');
    const film = doc.getFilm().look.exposure;
    const { exposure } = run('light_rig.auto', {}).scenes[0];
    expect(exposure.stops).toBeLessThan(0);
    expect(exposure.stops).toBeGreaterThanOrEqual(-1);
    expect(exposure.picture_pct.after).toBeLessThan(exposure.picture_pct.before);
    expect(of().look!.exposure).toBeCloseTo(film + exposure.stops, 6);
    expect(codes()).not.toContain('PALE');
    // measured from the start each time, not taken down further
    expect(run('light_rig.auto', {}).scenes[0].exposure).toEqual(exposure);

    run('look.set', { target: 'scene', id: '1', exposure: 0.4 });
    expect(run('light_rig.auto', {}).scenes[0].exposure).toBeUndefined();
    expect(of().look!.exposure).toBe(0.4);
  }, 60_000);

  it('leaves the exposure alone in the dark, and when told to', () => {
    const { doc, run } = stage();
    expect(run('light_rig.auto', {}).scenes[0].exposure).toBeUndefined();
    doc.updateWorld({ environment: 'NONE', color: [1, 1, 1], strength: 1 });
    expect(run('light_rig.auto', { exposure: false }).scenes[0].exposure).toBeUndefined();
    expect(doc.getFilm().scenes['1'].look?.exposure).toBeUndefined();
  }, 60_000);

  it('knows no moon and no night sky under water, and gives skin its colour back there', () => {
    const { doc, run } = setup();
    run('film.script_set', {
      text: 'EXT. REEF - NIGHT\n\nIDA stands by the edge.\n\nIDA\nHere we are at last.\n',
    });
    run('film.script_breakdown', { apply: true });
    run('desk.actor_add', { name: 'Ida', kind: 'woman' });
    run('set.create', { kind: 'UNDERWATER', scene: '1' });
    run('film.shots_from_script', {});
    const { light } = run('light_rig.auto', {}).scenes[0];
    expect(light).toMatch(/from the (light from above|place itself)/);
    const keys = listRigs(doc).flatMap((r) => r.lamps.filter((l) => l.key === 'key'));
    expect(keys.length).toBeGreaterThan(0);
    for (const { light: l } of keys) expect(l.color[0]).toBeGreaterThan(l.color[2]);
  }, 60_000);

  it('asks for shots first', () => {
    const { fail } = setup();
    expect(fail('light_rig.auto', {}).error).toContain('no shots');
  });
});

describe('light_rig.shot_light', () => {
  it('turns lamps down in one shot, and back', () => {
    const { doc, run, a, b } = stage();
    const data = doc.addLight({ name: 'Lamp', type: 'POINT', energy: 200 });
    const lamp = doc.addObject({ type: 'LIGHT', name: 'Lamp', data, location: [0.5, -2, 2] });
    const [ga, gb] = [luma(doc, a, 12), luma(doc, b, 36)];
    run('light_rig.shot_light', { shot: 'A', light: 'Lamp', gain: 0.25, color: '#ffbb66' });
    expect(doc.getShotFilm(a).lights[lamp].gain).toBe(0.25);
    expect(luma(doc, a, 12)).toBeLessThan(ga * 0.6);
    expect(luma(doc, b, 36)).toBeCloseTo(gb, 6);
    run('light_rig.shot_light', { scene: '1', light: 'ALL', mute: true });
    expect(doc.getFilm().scenes['1'].lights[lamp]).toEqual({ mute: true });
    run('light_rig.shot_light', { scene: '1', light: 'ALL' });
    run('light_rig.shot_light', { shot: 'A', light: 'Lamp' });
    expect(luma(doc, a, 12)).toBeCloseTo(ga, 6);
    expect(doc.getShotFilm(a).lights).toEqual({});
  });
});
