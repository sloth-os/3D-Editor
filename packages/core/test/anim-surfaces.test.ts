import { beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  createExportRenderDocument,
  exportScene,
  extractUnit,
  getShots,
  onlyLaid,
  removeBones,
  SceneDoc,
  SceneEvaluator,
  setShots,
  type FramePreview,
  type ObjectData,
  type PoseFix,
  type Vec3,
} from '../src';
import {
  findSurface,
  movedMeshes,
  packSurface,
  readSurface,
  surfaceAt,
  surfacesAt,
  type Surface,
} from '../src/armature/surfaces';
import { Cover } from '../src/clips/cover';
import { SurfaceBrush } from '../src/clips/surface-brush';
import { PosedSurface } from '../src/clips/surfaces';
import { decodeUnit } from '../src/desk/units';
import { shotPictureKey } from '../src/film/picture-key';
import { shownParts } from '../src/film/shown';
import { importGLTF } from '../src/io/gltf-import';
import { transformPoint3 } from '../src/math/vec3';
import { vertexAdjacency } from '../src/mesh/sculpt';
import { createMesh } from '../src/mesh/types';
import { scene } from './character-fixture';

/* Corrections of a surface on top of finished motion (docs/film-animation.md, "Surfaces"). */

type Stage = ReturnType<typeof scene>;
let girl: Uint8Array;
/** A girl in trousers and a raincoat who kneels, so that her knee comes through the coat: frames 1 to 48 of one shot. */
const kneeling = (): Stage => scene(SceneDoc.fromUpdate(girl));

beforeAll(() => {
  const s = scene();
  s.run('character.create', { preset: 'mira', name: 'Mira', detail: 0, location: [0, 0, 0] });
  s.run('desk.actor_pose', { actor: 'Mira', pose: 'kneel', frame: 1 });
  setShots(s.doc, []);
  for (const [name, from, to] of [
    ['A', 1, 48],
    ['B', 49, 96],
  ] as const)
    s.run('desk.shot_add', {
      name,
      frame_start: from,
      frame_end: to,
      from_view: { position: [0, -3, 1], target: [0, 0, 0.6], lens_mm: 35 },
    });
  girl = s.doc.encodeState();
}, 120_000);

const part = (doc: SceneDoc, name: string): ObjectData =>
  doc.listObjects().find((o) => o.custom_props.character_part === name)!;
const mira = (doc: SceneDoc): ObjectData => doc.resolveObject('Mira')!;
const fixes = (doc: SceneDoc): readonly PoseFix[] => mira(doc).pose.fixes ?? [];

/** Where the vertices of one of her parts are in the world at a frame. */
function seen(
  doc: SceneDoc,
  name: string,
  frame: number,
  preview?: FramePreview,
  evaluator = new SceneEvaluator(doc),
): Vec3[] {
  const o = part(doc, name);
  const ev = evaluator.evaluate(frame, { forRender: true, only: new Set([o.id]), preview }).byId.get(o.id)!;
  const p = ev.mesh!.positions;
  return Array.from({ length: p.length / 3 }, (_, v) =>
    transformPoint3(ev.worldMatrix, [p[3 * v], p[3 * v + 1], p[3 * v + 2]]),
  );
}
const bare = (doc: SceneDoc): FramePreview => ({ fixes: new Map([[mira(doc).id, []]]) });
/** How far a part lies at a frame from where her motion alone has it, vertex by vertex. */
function moved(doc: SceneDoc, name: string, frame: number): { at: Vec3; by: Vec3; far: number }[] {
  const evaluator = new SceneEvaluator(doc);
  const was = seen(doc, name, frame, bare(doc), evaluator);
  return seen(doc, name, frame, undefined, evaluator).map((p, v) => {
    const by = p.map((x, k) => x - was[v][k]) as Vec3;
    return { at: was[v], by, far: Math.hypot(...by) };
  });
}
const most = (list: { far: number }[]): number => Math.max(...list.map((m) => m.far));
/** Where a bone begins in the world. */
function headOf(doc: SceneDoc, bone: string, frame: number): Vec3 {
  const ev = new SceneEvaluator(doc).evaluate(frame, { forRender: true }).byId.get(mira(doc).id)!;
  const m = ev.pose!.bones.get(bone)!.matrix;
  return transformPoint3(ev.worldMatrix, [m[12], m[13], m[14]]);
}
/** How far the body comes through the coat at a frame (m), as the document is now. */
function measure(doc: SceneDoc): (frame: number) => number {
  const coat = part(doc, 'Raincoat');
  // (clothes of another outfit are put away)
  const under = movedMeshes(doc, mira(doc).id).filter((o) => o.id !== coat.id && !o.hide_render);
  const cover = new Cover(doc, mira(doc), coat, under);
  return (frame) => cover.through(frame);
}

/** A square of cloth, so many places along each side. */
function cloth(n: number, size = 1): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) out.push((i * size) / n, (j * size) / n, 0);
  return out;
}
/** A bump in it: up by so much at the middle. */
const bump = (at: readonly number[], high = 0.2): Surface => ({
  at: Float32Array.from(at),
  by: Float32Array.from(
    at.map((_, i) => {
      const v = i - (i % 3);
      const d = Math.hypot(at[v] - 0.5, at[v + 1] - 0.5);
      return i % 3 === 2 ? high * Math.max(0, 1 - d / 0.4) : 0;
    }),
  ),
});

describe('a surface as it is kept', () => {
  it('is read as it was written, and nothing at all is kept of one that does nothing', () => {
    const s = bump(cloth(6));
    const back = readSurface(packSurface(s));
    expect([...back.at]).toEqual([...s.at]);
    expect([...back.by]).toEqual([...s.by]);
    expect(packSurface({ at: new Float32Array(0), by: new Float32Array(0) })).toBe('');
    expect(findSurface(readSurface(''), cloth(3)).index).toHaveLength(0);
  });

  it('is found on its own mesh place by place, and nowhere beside them', () => {
    const at = cloth(20);
    const s = bump(at);
    const some = [...Array(at.length / 3).keys()].filter((v) => s.by[3 * v + 2] > 0);
    const laid = findSurface(
      {
        at: Float32Array.from(some.flatMap((v) => at.slice(3 * v, 3 * v + 3))),
        by: Float32Array.from(some.flatMap((v) => [0, 0, s.by[3 * v + 2]])),
      },
      at,
    );
    expect([...laid.index]).toEqual(some);
    laid.index.forEach((v, i) => expect(laid.by[3 * i + 2]).toBeCloseTo(s.by[3 * v + 2], 6));
  });

  it('is found again on another mesh of the same form, finer or coarser', () => {
    const s = bump(cloth(20));
    for (const n of [13, 31]) {
      const at = cloth(n);
      const want = bump(at);
      const got = new Float32Array(at.length);
      const laid = findSurface(s, at);
      laid.index.forEach((v, i) => got.set(laid.by.slice(3 * i, 3 * i + 3), 3 * v));
      for (let i = 2; i < at.length; i += 3) expect(Math.abs(got[i] - want.by[i])).toBeLessThan(0.02);
    }
  });

  it('goes over from one frame it was set at to the next: softly, and straight where they lie close together', () => {
    const at = (b: number, frame: number) =>
      surfaceAt(
        [
          { frame: 10, id: 'a' },
          { frame: b, id: 'b' },
        ],
        frame,
      );
    expect(at(30, 5)).toEqual([{ id: 'a', share: 1 }]);
    expect(at(30, 40)).toEqual([{ id: 'b', share: 1 }]);
    const quarter = at(30, 15);
    expect(quarter[1].share).toBeCloseTo(0.15625, 6);
    expect(quarter[0].share + quarter[1].share).toBeCloseTo(1, 9);
    expect(at(14, 11)[1].share).toBeCloseTo(0.25, 9);
    expect(surfacesAt({ a: 'x' }, null, 10)).toEqual([]);
    const fix = { id: 'f', name: 'F', from: 10, until: 20, ease_in: 4, ease_out: 0 };
    const kept = { a: 'x', none: '' };
    const keys = [{ frame: 10, bones: {}, surfaces: ['a'] }];
    expect(surfacesAt(kept, [{ ...fix, keys }], 12)).toEqual([{ id: 'a', share: 1 }]);
    expect(surfacesAt(kept, [{ ...fix, keys, amount: 0.5 }], 12)).toEqual([{ id: 'a', share: 0.5 }]);
    expect(surfacesAt(kept, [{ ...fix, keys }], 8)[0].share).toBeCloseTo(0.5, 6);
    expect(surfacesAt(kept, [{ ...fix, keys, mute: true }], 12)).toEqual([]);
    expect(surfacesAt(kept, [{ ...fix, keys }], 21)).toEqual([]);
    expect(surfacesAt(kept, [{ ...fix, keys: [{ frame: 10, bones: {}, surfaces: ['none'] }] }], 12)).toEqual(
      [],
    );
  });
});

describe('a posed surface', () => {
  it('tells what a shift in the world is before the armature moves the mesh, and the other way round', () => {
    const { doc } = kneeling();
    const s = new PosedSurface(doc, part(doc, 'Raincoat'), 1);
    let worst = 0;
    for (let v = 0; v < s.rest.length / 3; v += 7) {
      const by: Vec3 = [0.01, -0.02, 0.015];
      const there = s.inWorld(v, s.atRest(v, by));
      worst = Math.max(worst, Math.hypot(...there.map((x, k) => x - by[k])));
    }
    // (a place between two bones that go apart loses a little)
    expect(worst).toBeLessThan(0.004);
    expect(s.shifts()).toBeNull();
    s.mesh.positions[3 * 40 + 2] += 0.05;
    const shifts = s.shifts()!;
    expect([...shifts].flatMap((v, i) => (Math.abs(v) > 1e-9 ? [Math.floor(i / 3)] : []))).toEqual(
      expect.arrayContaining([40]),
    );
    expect(new Set([...shifts].flatMap((v, i) => (Math.abs(v) > 1e-9 ? [Math.floor(i / 3)] : [])))).toEqual(
      new Set([40]),
    );
  });
});

describe('anim.fix_surface', () => {
  it('lays a coat over the knee that comes through it, for the frames of the shot, and leaves the pose alone', () => {
    const { doc, run } = kneeling();
    const before = measure(doc)(1);
    expect(before).toBeGreaterThan(0.01);
    const r = run('anim.fix_surface', { object: 'Mira', part: 'Raincoat', frame: 1, cover: true });
    expect(r).toMatchObject({
      object: 'Mira',
      part: 'Raincoat',
      fix: { name: 'Raincoat', from: 1, until: 48, ease_in: 0, ease_out: 0, bones: {}, shots: ['A'] },
    });
    expect(r.came_through.most_m).toBeCloseTo(before, 2);
    expect(r.fix.surfaces.Raincoat.places).toBeGreaterThan(20);
    expect(r.fix.surfaces.Raincoat.most_m).toBeGreaterThan(0.01);
    const through = measure(doc);
    expect(through(1)).toBeLessThan(0.006);
    expect(through(30)).toBeLessThan(0.006);
    // the shot after it, what she wears else and how she kneels are as they were
    expect(most(moved(doc, 'Raincoat', 60))).toBe(0);
    for (const p of ['Trousers', 'Body']) expect(most(moved(doc, p, 1))).toBe(0);
    expect(part(doc, 'Trousers').surfaces).toBeUndefined();
    // what is far from the knee has not moved
    const knee = headOf(doc, 'shin.R', 1);
    const other = headOf(doc, 'shin.L', 1);
    for (const m of moved(doc, 'Raincoat', 1))
      if (m.far > 0.01)
        expect(
          Math.min(...[knee, other].map((k) => Math.hypot(...m.at.map((x, i) => x - k[i])))),
        ).toBeLessThan(0.5);
  });

  it('holds by itself only as long as something comes through, and goes along with a movement', () => {
    const { doc, run } = kneeling();
    // she stands, kneels down and stands up again
    for (const [pose, frame] of [
      ['stand', 1],
      ['kneel', 20],
      ['kneel', 28],
      ['stand', 44],
    ] as const)
      run('desk.actor_pose', { actor: 'Mira', pose, frame, blend_frames: 14 });
    const bared = measure(doc);
    const plain = Array.from({ length: 48 }, (_, i) => i + 1).filter((f) => bared(f) > 0);
    expect(plain[0]).toBeGreaterThan(3);
    expect(plain.at(-1)).toBeLessThan(46);
    const { fix } = run('anim.fix_surface', {
      object: 'Mira',
      part: 'Raincoat',
      name: 'Knee',
      frame: 24,
      cover: true,
    });
    expect(fix.name).toBe('Knee');
    expect(fix.ease_in).toBe(5);
    expect(fix.ease_out).toBe(5);
    expect(Math.abs(fix.from - plain[0])).toBeLessThanOrEqual(2);
    expect(Math.abs(fix.until - plain.at(-1)!)).toBeLessThanOrEqual(2);
    expect(fix.set_at.length).toBeGreaterThan(2);
    const through = measure(doc);
    for (const f of plain) expect(through(f), `frame ${f}`).toBeLessThan(0.01);
    // it does not jump: no place goes more than a little farther from one frame to the next
    let last = moved(doc, 'Raincoat', fix.from - 6);
    for (let f = fix.from - 5; f <= fix.from + 6; f++) {
      const now = moved(doc, 'Raincoat', f);
      const step = Math.max(...now.map((m, v) => Math.hypot(...m.by.map((x, k) => x - last[v].by[k]))));
      expect(step, `frame ${f}`).toBeLessThan(0.05);
      last = now;
    }
  });

  it('keeps clear of things, and takes one shape for all frames when it is asked to', () => {
    const { doc, run } = kneeling();
    run('mesh.primitive_cube_add', { size: 0.1, location: [0, -0.16, 0.62], name: 'Box' });
    const coat = () => seen(doc, 'Raincoat', 1);
    const inside = () =>
      coat().filter(
        (p) => Math.abs(p[0]) < 0.045 && Math.abs(p[1] + 0.16) < 0.045 && Math.abs(p[2] - 0.62) < 0.045,
      ).length;
    const before = inside();
    const r = run('anim.fix_surface', {
      object: 'Mira',
      part: 'raincoat',
      frame: 1,
      cover: true,
      clear_of: ['Box'],
      throughout: true,
      until: 20,
    });
    expect(r.fix.set_at).toEqual([1]);
    expect(r.fix.until).toBe(20);
    expect(r.fix.ease_out).toBe(5);
    expect(inside()).toBeLessThanOrEqual(before);
    expect(measure(doc)(1)).toBeLessThan(0.01);
  });

  it('pushes, moves and smooths a place, in metres and in the figure’s own space', () => {
    const { doc, run } = kneeling();
    run('object.transform_set', { objects: ['Mira'], rotation_euler: [0, 0, Math.PI / 2] });
    const at = { object: 'Mira', part: 'Raincoat', frame: 1 };
    const elbow = headOf(doc, 'forearm.L', 1);
    const r = run('anim.fix_surface', { ...at, name: 'Puff', at: ['elbow.L'], radius: 0.1, push: 0.03 });
    expect(r.fix.surfaces.Raincoat.most_m).toBeGreaterThan(0.02);
    let now = moved(doc, 'Raincoat', 1);
    expect(most(now)).toBeGreaterThan(0.025);
    expect(most(now)).toBeLessThan(0.033);
    for (const m of now)
      if (m.far > 1e-4) {
        // (round the sleeve, and away from the arm)
        const out = m.at.map((x, k) => x - elbow[k]);
        expect(Math.hypot(...out)).toBeLessThan(0.2);
      }
    const outwards = now.filter((m) => m.far > 0.01);
    const along = outwards.map((m) => m.by.reduce((t, x, k) => t + x * (m.at[k] - elbow[k]), 0));
    expect(along.filter((x) => x > 0).length / along.length).toBeGreaterThan(0.7);
    run('anim.fix_remove', { object: 'Mira', fixes: ['Puff'] });
    expect(part(doc, 'Raincoat').surfaces).toBeUndefined();

    // (she is turned by a quarter: what is to her left is at +y now)
    run('anim.fix_surface', { ...at, name: 'Out', at: ['upper_arm.L'], move: [0.04, 0, 0] });
    now = moved(doc, 'Raincoat', 1);
    const far = now.reduce((a, b) => (b.far > a.far ? b : a));
    expect(far.by[1]).toBeGreaterThan(0.035);
    expect(Math.abs(far.by[0])).toBeLessThan(0.006);
    run('anim.fix_remove', { object: 'Mira' });

    // a crease gets less
    const rough = (x: Vec3[]) => {
      const m = doc.getMesh(part(doc, 'Raincoat').data!)!;
      const beside = new Map<number, Set<number>>();
      for (const f of m.faces)
        f.forEach((v, i) => {
          const u = f[(i + 1) % f.length];
          for (const [a, b] of [
            [v, u],
            [u, v],
          ])
            (beside.get(a) ?? beside.set(a, new Set()).get(a)!).add(b);
        });
      let all = 0;
      for (const [v, list] of beside) {
        if (Math.hypot(...x[v].map((y, k) => y - elbow[k])) > 0.08) continue;
        const mean = [0, 1, 2].map((k) => [...list].reduce((t, u) => t + x[u][k], 0) / list.size);
        all += Math.hypot(...mean.map((y, k) => y - x[v][k]));
      }
      return all;
    };
    const was = rough(seen(doc, 'Raincoat', 1));
    run('anim.fix_surface', { ...at, name: 'Even', at: ['elbow.L'], radius: 0.15, smooth: 1 });
    expect(rough(seen(doc, 'Raincoat', 1))).toBeLessThan(0.9 * was);
  });

  it('takes along what lies on the cloth, and what is folded in at an edge, instead of tearing them off', () => {
    const { doc } = kneeling();
    const s = new PosedSurface(doc, part(doc, 'Raincoat'), 1);
    const brush = new SurfaceBrush(s);
    // down the front lies a band, which is a piece of its own, looks the other way, and is folded in at both sides
    const met = brush.apply({ at: [[0, -0.17, 0.5]], radius: 0.1, push: 0.01 });
    const by = (v: number) => [0, 1, 2].map((k) => s.mesh.positions[3 * v + k] - s.was[3 * v + k]);
    const sum = [0, 0, 0];
    let moved = 0;
    for (let v = 0; v < s.was.length / 3; v++) {
      if (Math.hypot(...by(v)) < 0.005) continue;
      moved++;
      by(v).forEach((x, k) => (sum[k] += x));
    }
    expect(moved).toBeGreaterThan(met / 4);
    // (she looks to −y)
    expect(sum[1] / moved).toBeLessThan(-0.006);
    let [edges, torn] = [0, 0];
    vertexAdjacency(s.mesh).forEach((list, v) => {
      for (const u of list) {
        const [a, b] = [by(u), by(v)];
        if (u < v || Math.max(Math.hypot(...a), Math.hypot(...b)) < 0.001) continue;
        edges++;
        if (Math.hypot(...a.map((x, k) => x - b[k])) > 0.006) torn++;
      }
    });
    expect(edges).toBeGreaterThan(200);
    expect(torn).toBe(0);
  });

  it('works on the lock that lies there, and on all of hair in the ring', () => {
    const { doc } = kneeling();
    const hair = new PosedSurface(doc, part(doc, 'Hair'), 1);
    const brush = new SurfaceBrush(hair);
    const at = hair.mesh.positions.slice();
    const top = [...Array(at.length / 3).keys()].reduce((a, b) => (at[3 * b + 2] > at[3 * a + 2] ? b : a));
    const p = at.slice(3 * top, 3 * top + 3) as Vec3;
    expect(brush.distance(p)).toBeLessThan(1e-6);
    brush.apply({ at: [p], radius: 0.05, move: [0, 0, 0.03] });
    const far = (v: number) => Math.hypot(...[0, 1, 2].map((k) => at[3 * v + k] - p[k]));
    const up = (v: number) => hair.mesh.positions[3 * v + 2] - at[3 * v + 2];
    expect(up(top)).toBeCloseTo(0.03, 6);
    // (whatever lock it belongs to)
    const near = [...Array(at.length / 3).keys()].filter((v) => far(v) < 0.02);
    expect(near.length).toBeGreaterThan(5);
    for (const v of near) expect(up(v)).toBeGreaterThan(0.005);
    for (const v of [...Array(at.length / 3).keys()].filter((u) => far(u) > 0.06)) expect(up(v)).toBe(0);
  });

  it('keeps clear of no room she stands in that is one solid box', () => {
    const { doc, run } = kneeling();
    run('mesh.primitive_cube_add', { size: 4, name: 'Room', location: [0, 0, 1.99] });
    const call = { object: 'Mira', part: 'Raincoat', frame: 1, cover: true, name: 'Coat' };
    const without = run('anim.fix_surface', call);
    const laid = moved(doc, 'Raincoat', 1);
    const told = run('anim.fix_surface', { ...call, clear_of: ['Room'] });
    expect(told.warnings[0]).toMatch(/'Mira' stands inside 'Room'/);
    expect(told.fix.surfaces).toEqual(without.fix.surfaces);
    expect(Math.max(...moved(doc, 'Raincoat', 1).map((m, v) => Math.abs(m.far - laid[v].far)))).toBeLessThan(
      1e-4,
    );
  }, 120_000);

  it('goes on with what is there: more of it, at another frame, or by as much at all of them', () => {
    const { doc, run } = kneeling();
    const call = { object: 'Mira', part: 'Raincoat', name: 'Sleeve', at: ['elbow.L'], radius: 0.1 };
    run('anim.fix_surface', { ...call, frame: 10, push: 0.01 });
    const one = most(moved(doc, 'Raincoat', 10));
    run('anim.fix_surface', { ...call, frame: 10, push: 0.01 });
    expect(most(moved(doc, 'Raincoat', 10))).toBeCloseTo(2 * one, 2);
    const two = run('anim.fix_surface', { ...call, frame: 30, push: 0.02 });
    expect(two.fix.set_at).toEqual([10, 30]);
    expect(most(moved(doc, 'Raincoat', 10))).toBeCloseTo(2 * one, 2);
    expect(most(moved(doc, 'Raincoat', 30))).toBeCloseTo(4 * one, 2);
    expect(most(moved(doc, 'Raincoat', 20))).toBeCloseTo(3 * one, 2);
    run('anim.fix_surface', { ...call, frame: 30, push: -0.01, throughout: true });
    expect(most(moved(doc, 'Raincoat', 10))).toBeCloseTo(one, 2);
    expect(most(moved(doc, 'Raincoat', 30))).toBeCloseTo(3 * one, 2);
    // set here too, as it is; with bones beside it
    const here = run('anim.fix', { object: 'Mira', name: 'Sleeve', frame: 20 });
    expect(here.fix.set_at).toEqual([10, 20, 30]);
    expect(most(moved(doc, 'Raincoat', 20))).toBeCloseTo(2 * one, 2);
    run('anim.fix', { object: 'Mira', name: 'Sleeve', frame: 20, turn: { head: [10, 0, 0] } });
    const list = run('anim.fix_list', { object: 'Mira' }).objects[0].fixes;
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0].bones)).toEqual(['head']);
    expect(list[0].surfaces.Raincoat.places).toBeGreaterThan(5);
    // half of it, and then none
    run('anim.fix_update', { object: 'Mira', fixes: ['Sleeve'], amount: 0.5 });
    expect(most(moved(doc, 'Raincoat', 30))).toBeCloseTo(1.5 * one, 2);
    run('anim.fix_remove', { object: 'Mira', fixes: ['Sleeve'], parts: ['Raincoat'] });
    expect(part(doc, 'Raincoat').surfaces).toBeUndefined();
    expect(fixes(doc)).toHaveLength(1);
    expect(fixes(doc)[0].keys.every((k) => !k.surfaces)).toBe(true);
    run('anim.fix_remove', { object: 'Mira' });
    expect(fixes(doc)).toHaveLength(0);
  });

  it('lays the garment anew when it is asked for again, and does not pile one on the other', () => {
    const { doc, run } = kneeling();
    const call = { object: 'Mira', part: 'Raincoat', name: 'Coat', frame: 1, until: 1, cover: true };
    run('anim.fix_surface', call);
    const first = most(moved(doc, 'Raincoat', 1));
    run('anim.fix_surface', call);
    expect(fixes(doc)).toHaveLength(1);
    expect(most(moved(doc, 'Raincoat', 1))).toBeCloseTo(first, 2);
    // (and the one it took the place of)
    expect(Object.keys(part(doc, 'Raincoat').surfaces!)).toHaveLength(2);
  });

  it('says so when laying takes the place of work by hand, and under another name leaves it', () => {
    const push = { object: 'Mira', part: 'Raincoat', at: ['chest'], radius: 0.06, push: 0.04, frame: 1 };
    const cover = { object: 'Mira', part: 'Raincoat', frame: 1, until: 1, cover: true };
    const chest = (doc: SceneDoc) => {
      const at = headOf(doc, 'chest', 1);
      return Math.max(
        ...moved(doc, 'Raincoat', 1).map((m) =>
          Math.hypot(...m.at.map((x, k) => x - at[k])) < 0.16 ? m.far : 0,
        ),
      );
    };
    const over = kneeling();
    over.run('anim.fix_surface', { ...push, name: 'Coat' });
    expect(chest(over.doc)).toBeGreaterThan(0.03);
    const told = over.run('anim.fix_surface', { ...cover, name: 'Knee' });
    expect(JSON.stringify(told.warnings ?? [])).not.toMatch(/by hand to/);
    expect(chest(over.doc)).toBeGreaterThan(0.03);
    expect(onlyLaid(fixes(over.doc)[0], part(over.doc, 'Raincoat'))).toBe(false);
    expect(onlyLaid(fixes(over.doc)[1], part(over.doc, 'Raincoat'))).toBe(true);

    const same = kneeling();
    same.run('anim.fix_surface', { ...push, name: 'Coat' });
    const r = same.run('anim.fix_surface', { ...cover, name: 'Coat' });
    expect(r.warnings.join(' ')).toMatch(/done by hand to 'Raincoat' in 'Coat' is gone/);
    expect(chest(same.doc)).toBeLessThan(0.01);
    // laid anew what was laid is no loss
    const again = same.run('anim.fix_surface', { ...cover, name: 'Coat' });
    expect(JSON.stringify(again.warnings ?? [])).not.toMatch(/by hand to/);
  }, 120_000);

  it('refuses what it cannot do, with a way out, and changes nothing', () => {
    const { doc, ctx, run } = kneeling();
    const was = JSON.stringify(doc.toSnapshot());
    const no = (p: Record<string, unknown>): string => {
      let text = '';
      try {
        run('anim.fix_surface', { object: 'Mira', frame: 1, ...p });
      } catch (e) {
        text = (e as Error).message;
      }
      expect(JSON.stringify(doc.toSnapshot())).toBe(was);
      return text;
    };
    expect(no({ cover: true })).toMatch(/which 'part'.*'Raincoat'/);
    expect(no({ part: 'Cape', cover: true })).toMatch(/no part 'Cape'.*'Raincoat'/);
    expect(no({ part: 'Raincoat' })).toMatch(/'cover'.*'at'/);
    expect(no({ part: 'Raincoat', at: ['knee.L'] })).toMatch(/'move', 'push' or 'smooth'/);
    expect(no({ part: 'Raincoat', at: ['knee.L'], push: 0.1, cover: true })).toMatch(/call of its own/);
    expect(no({ part: 'Raincoat', at: ['knee.L'], push: 0.1, margin: 0.01 })).toMatch(/go with 'cover'/);
    expect(no({ part: 'Raincoat', at: ['wing.L'], push: 0.1 })).toMatch(/no 'wing.L'.*knee\.L/);
    expect(no({ part: 'Raincoat', at: [[0, 0, 5]], push: 0.1 })).toMatch(/away from \[0, 0, 5\]/);
    expect(no({ part: 'Raincoat', cover: true, frame: 10, from: 20 })).toMatch(/outside the frames/);
    expect(no({ part: 'Raincoat', cover: true, clear_of: ['Camera'] })).toMatch(/Camera/);
    part(doc, 'Raincoat');
    // and says where something comes through when nothing does where it was asked
    run('desk.actor_pose', { actor: 'Mira', pose: 'stand', frame: 1 });
    run('desk.actor_pose', { actor: 'Mira', pose: 'kneel', frame: 30 });
    const r = run('anim.fix_surface', { object: 'Mira', part: 'Raincoat', frame: 1, cover: true });
    expect(r.fix).toBeNull();
    expect(r.warnings[0]).toMatch(/Nothing comes through 'Raincoat'.*at frame \d+ it is/);
    expect(ctx.state.frame).toBe(1);
  });

  it('works on what is worn in the shot', () => {
    const { doc, run } = kneeling();
    run('character.outfit', {
      character: 'Mira',
      name: 'indoors',
      clothes: [{ item: 'sweater' }, { item: 'trousers' }],
    });
    run('film.costume', { shots: ['B'], who: 'Mira', wears: 'indoors' });
    expect(() =>
      run('anim.fix_surface', { object: 'Mira', part: 'Raincoat', frame: 60, cover: true }),
    ).toThrow(/not seen at frame 60/);
    run('anim.fix_surface', { object: 'Mira', part: 'Raincoat', frame: 10, cover: true });
    expect(measure(doc)(10)).toBeLessThan(0.006);
  });
});

describe('laying never makes a garment worse', () => {
  /** How many edges of a part are torn at a frame: much longer than the motion alone has them, and than as made. */
  const torn = (doc: SceneDoc, name: string, frame: number): number => {
    const rest = doc.getMesh(part(doc, name).data!)!;
    const [was, now] = [seen(doc, name, frame, bare(doc)), seen(doc, name, frame)];
    const far = (a: Readonly<Vec3>, b: Readonly<Vec3>) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const made = (v: number) => rest.positions.slice(3 * v, 3 * v + 3) as Vec3;
    let n = 0;
    vertexAdjacency(rest).forEach((beside, v) => {
      for (const w of beside) {
        if (w < v) continue;
        const before = Math.max(far(was[v], was[w]), far(made(v), made(w)));
        if (far(now[v], now[w]) > Math.max(1.6 * before, before + 0.05)) n++;
      }
    });
    return n;
  };

  it('leaves the collar of a coat over a shirt alone when the knees are covered', () => {
    const s = scene();
    const clothes = ['trousers', 'shirt', 'coat', 'boots'].map((item) => ({ item }));
    s.run('character.create', { preset: 'walter', name: 'Mira', detail: 0, location: [0, 0, 0], clothes });
    s.run('desk.actor_pose', { actor: 'Mira', pose: 'sit', frame: 1 });
    setShots(s.doc, []);
    const told = s.run('anim.fix_surface', {
      object: 'Mira',
      part: 'Coat',
      frame: 1,
      cover: true,
      from: 1,
      until: 24,
    });
    expect(told.came_through.most_m).toBeGreaterThan(0.02);
    expect(String(told.warnings)).not.toMatch(/still stands/);
    expect(torn(s.doc, 'Coat', 1)).toBe(0);
    // (it gives way to the chin it lies under by some centimetres, but is not pulled through the shirt's collar)
    const neck = headOf(s.doc, 'neck', 1)[2];
    const collar = moved(s.doc, 'Coat', 1).filter((m) => m.at[2] > neck);
    expect(collar.length).toBeGreaterThan(50);
    expect(most(collar)).toBeLessThan(0.035);
  }, 120_000);

  it('takes a hood that hangs over the coat for no body under it', () => {
    const s = scene();
    const clothes = ['trousers', 'hoodie', 'coat'].map((item) => ({ item }));
    s.run('character.create', { preset: 'ben', name: 'Mira', detail: 0, location: [0, 0, 0], clothes });
    s.run('desk.actor_pose', { actor: 'Mira', pose: 'sit_ground', frame: 1 });
    setShots(s.doc, []);
    s.run('anim.fix_surface', { object: 'Mira', part: 'Coat', frame: 1, cover: true, until: 24 });
    expect(torn(s.doc, 'Coat', 1)).toBe(0);
    const chest = headOf(s.doc, 'chest', 1)[2];
    expect(most(moved(s.doc, 'Coat', 1).filter((m) => m.at[2] > chest))).toBeLessThan(0.03);
  }, 120_000);

  it('leaves the cloth as it was where a thin plate cuts through it, and says so', () => {
    const { doc, run } = kneeling();
    const hips = headOf(doc, 'hips', 1);
    run('mesh.primitive_cube_add', {
      size: 1,
      name: 'Plate',
      location: [hips[0] + 0.25, hips[1], hips[2] - 0.1],
    });
    run('object.transform_set', { objects: ['Plate'], scale: [0.36, 0.36, 0.03] });
    const told = run('anim.fix_surface', {
      object: 'Mira',
      part: 'Raincoat',
      frame: 1,
      cover: true,
      clear_of: ['Plate'],
    });
    expect(told.warnings[0]).toMatch(/something still stands .* out of 'Raincoat'/);
    expect(torn(doc, 'Raincoat', 1)).toBe(0);
  }, 120_000);
});

describe('what becomes of a corrected surface', () => {
  it('is not torn when its mesh is changed by hand: a vertex beside, one more between two', () => {
    const at = cloth(20);
    const s = { ...bump(at), of: at.length / 3 };
    const v = [...Array(at.length / 3).keys()].reduce((a, b) => (s.by[3 * b + 2] > s.by[3 * a + 2] ? b : a));
    const nudged = at.slice();
    nudged[3 * v] += 0.002;
    const laid = findSurface(s, nudged);
    const of = (w: number) => laid.by[3 * [...laid.index].indexOf(w) + 2];
    expect(of(v)).toBeCloseTo(s.by[3 * v + 2], 3);
    // (one more in the middle of an edge goes as its neighbours do)
    const more = findSurface(s, [...at, at[3 * v] + 0.025, at[3 * v + 1], 0]);
    const last = [...more.index].indexOf(at.length / 3);
    expect(more.by[3 * last + 2]).toBeGreaterThan(0.5 * s.by[3 * v + 2]);
  });

  it('keeps each of two vertices at one place to its own way', () => {
    const at = [0, 0, 0, 0, 0, 0, 1, 0, 0];
    const s: Surface = {
      at: Float32Array.from(at),
      by: Float32Array.from([0, 0, 0.1, 0, 0, 0.3, 0, 0, 0]),
      of: 3,
    };
    const laid = findSurface(readSurface(packSurface(s)), at);
    const up = (v: number) => laid.by[3 * [...laid.index].indexOf(v) + 2];
    expect([up(0), up(1)].map((x) => Math.round(x * 1000) / 1000)).toEqual([0.1, 0.3]);
  });

  it('is nothing where what is kept makes no sense, instead of stopping the scene', () => {
    const { doc, run } = kneeling();
    run('anim.fix_surface', { object: 'Mira', part: 'Raincoat', at: ['chest'], push: 0.03, name: 'Chest' });
    const coat = part(doc, 'Raincoat');
    const id = Object.keys(coat.surfaces!)[0];
    const as = (text: unknown) => doc.updateObject(coat.id, { surfaces: { [id]: text as string } });
    const good = coat.surfaces![id];
    for (const bad of [7, null, 'x', good.slice(0, good.length - 9), packSurface(bump([NaN, 0, 0]))]) {
      as(bad);
      expect(Number.isFinite(most(moved(doc, 'Raincoat', 1)))).toBe(true);
      expect(most(moved(doc, 'Raincoat', 1))).toBe(0);
    }
    as(good);
    expect(most(moved(doc, 'Raincoat', 1))).toBeGreaterThan(0.02);
    expect(run('anim.fix', { object: 'Mira', turn: { head: [5, 0, 0] }, frame: 1 }).fix).toBeTruthy();
  });

  it('goes along when the mesh itself is moved into place', () => {
    const { doc, run } = kneeling();
    run('anim.fix_surface', { object: 'Mira', part: 'Raincoat', at: ['chest'], push: 0.03, name: 'Chest' });
    const before = most(moved(doc, 'Raincoat', 1));
    const coat = part(doc, 'Raincoat');
    run('object.transform_set', { objects: [coat.name], location: [0, 0.01, 0] });
    run('object.select', { objects: [coat.name] });
    run('object.transform_apply', { location: true });
    expect(most(moved(doc, 'Raincoat', 1))).toBeCloseTo(before, 3);
  });

  it('goes with its garment, with a word, and leaves no correction that does nothing', () => {
    const { doc, run } = kneeling();
    run('anim.fix_surface', { object: 'Mira', part: 'Raincoat', at: ['chest'], push: 0.03, name: 'Chest' });
    run('anim.fix', { object: 'Mira', turn: { head: [5, 0, 0] }, frame: 1, name: 'Nod' });
    const clothes = ['trousers', 'sweater', 'boots'].map((item) => ({ item }));
    const told = run('character.dress', { actor: 'Mira', clothes });
    expect(told.warnings.join(' ')).toMatch(/'Chest' was about a surface Mira no longer has/);
    expect(fixes(doc).map((f) => f.name)).toEqual(['Nod']);
  }, 120_000);

  it('stays on a garment whose outfit is called something else, and on one that splits by outfit', () => {
    const { doc, run } = kneeling();
    run('character.outfit', {
      character: 'Mira',
      name: 'rain',
      clothes: [{ item: 'raincoat' }, { item: 'boots' }],
    });
    const coatOf = () =>
      movedMeshes(doc, mira(doc).id).find((o) => /^Raincoat/.test(String(o.custom_props.character_part)))!;
    run('character.outfit', { character: 'Mira', name: 'rain', show: true });
    run('anim.fix_surface', {
      object: 'Mira',
      part: coatOf().name,
      at: ['chest'],
      push: 0.03,
      name: 'Chest',
    });
    const was = Object.values(coatOf().surfaces!);
    run('character.outfit', { character: 'Mira', name: 'rain', rename: 'storm' });
    expect(Object.values(coatOf().surfaces ?? {})).toEqual(was);
    expect(fixes(doc).map((f) => f.name)).toEqual(['Chest']);
  }, 120_000);

  const puffed = (): Stage => {
    const s = kneeling();
    s.run('anim.fix_surface', {
      object: 'Mira',
      part: 'Raincoat',
      name: 'Sleeve',
      frame: 10,
      at: ['elbow.L'],
      radius: 0.1,
      push: 0.03,
    });
    return s;
  };

  it('makes the picture of its shot another one, and leaves the other shots as they were', () => {
    const plain = kneeling().doc;
    const { doc } = puffed();
    const key = (d: SceneDoc, i: number, frame: number) =>
      shotPictureKey(createExportRenderDocument(d), getShots(d)[i], frame, {
        width: 320,
        height: 180,
        quality: 'draft',
      }).key;
    expect(key(doc, 0, 10)).not.toBe(key(plain, 0, 10));
    expect(key(doc, 1, 60)).toBe(key(plain, 1, 60));
    // and what an approval compares
    const shown = (d: SceneDoc, i: number) => shownParts(d, getShots(d)[i]);
    expect(shown(doc, 0)).not.toEqual(shown(plain, 0));
    expect(shown(doc, 1)).toEqual(shown(plain, 1));
  });

  it('goes along when she grows, and when the coat is made again with other vertices', () => {
    const { doc, run } = puffed();
    const at = (d: SceneDoc) => {
      const list = moved(d, 'Raincoat', 10).filter((m) => m.far > 0.01);
      const elbow = headOf(d, 'forearm.L', 10);
      const mid = [0, 1, 2].map((k) => list.reduce((t, m) => t + m.at[k], 0) / list.length);
      return { off: Math.hypot(...mid.map((x, k) => x - elbow[k])), most: most(list), count: list.length };
    };
    const was = at(doc);
    expect(was.off).toBeLessThan(0.04);
    run('character.update', { character: 'Mira', height: 1.75 });
    const tall = at(doc);
    expect(tall.off).toBeLessThan(0.05);
    expect(tall.most).toBeGreaterThan(was.most);
    expect(tall.most).toBeLessThan(1.4 * was.most);
    run('character.update', { character: 'Mira', detail: 1 });
    const fine = at(doc);
    expect(fine.count).toBeGreaterThan(1.5 * tall.count);
    expect(fine.off).toBeLessThan(0.05);
    expect(fine.most).toBeGreaterThan(0.8 * tall.most);
    expect(fine.most).toBeLessThan(1.1 * tall.most);
  });

  it('is in a glTF file as shapes of the mesh that come and go', () => {
    const { doc, run } = puffed();
    run('anim.fix_update', {
      object: 'Mira',
      fixes: ['Sleeve'],
      from: 8,
      until: 20,
      ease_in: 4,
      ease_out: 4,
    });
    const scene = doc.getScene();
    doc.updateScene({ frame_start: 1, frame_end: 30 });
    const out = exportScene(doc, 'glb', {});
    const back = SceneDoc.create({ empty: true });
    back.updateScene({ fps: scene.fps, frame_start: 1, frame_end: 30 });
    importGLTF(back, out.data as Uint8Array, { rigs: true });
    const coat = back.listObjects().find((o) => o.type === 'MESH' && /Raincoat/.test(o.name))!;
    const where = (frame: number) => {
      const ev = new SceneEvaluator(back).evaluate(frame, { forRender: true }).byId.get(coat.id)!;
      const p = ev.mesh!.positions;
      return Array.from({ length: p.length / 3 }, (_, v) =>
        transformPoint3(ev.worldMatrix, [p[3 * v], p[3 * v + 1], p[3 * v + 2]]),
      );
    };
    for (const frame of [1, 6, 12, 22, 28]) {
      const want = seen(doc, 'Raincoat', frame);
      const now = where(frame);
      // (vertices may be split at seams: every one of ours is met by one of theirs)
      for (let v = 0; v < want.length; v += 11)
        expect(
          Math.min(...now.map((p) => Math.hypot(p[0] - want[v][0], p[1] - want[v][1], p[2] - want[v][2]))),
          `vertex ${v} at frame ${frame}`,
        ).toBeLessThan(0.004);
    }
  });

  /** How far what is seen of a mesh at a frame is from what it was, at most. */
  const away = (now: readonly Vec3[], was: readonly Vec3[]) =>
    Math.max(...now.map((p, v) => Math.hypot(...p.map((x, k) => x - was[v][k]))));
  /** An object by name as it is seen at a frame. */
  function shown(doc: SceneDoc, name: string, frame: number): Vec3[] {
    const o = new SceneEvaluator(doc)
      .evaluate(frame, { forRender: true })
      .byId.get(doc.resolveObject(name)!.id)!;
    const p = o.mesh!.positions;
    return Array.from({ length: p.length / 3 }, (_, v) =>
      transformPoint3(o.worldMatrix, [p[3 * v], p[3 * v + 1], p[3 * v + 2]]),
    );
  }

  it.each([
    ['object.modifier_apply', (coat: ObjectData) => ({ modifier: coat.modifiers[0].name })],
    ['object.convert', () => ({ target: 'MESH' })],
  ])('is baked into the mesh with its pose by %s', (op, params) => {
    const { doc, ctx, run, reports } = puffed();
    ctx.state.frame = 10;
    const coat = part(doc, 'Raincoat');
    const was = shown(doc, coat.name, 10);
    run('object.select', { objects: [coat.name] });
    run(op, params(coat));
    expect(doc.getObject(coat.id)!.modifiers).toEqual([]);
    expect(away(shown(doc, coat.name, 10), was)).toBeLessThan(1e-4);
    // and nothing says any more what is done to it
    expect(doc.getObject(coat.id)!.surfaces).toBeUndefined();
    expect(fixes(doc)).toEqual([]);
    expect(reports.join(' ')).toMatch(/'Sleeve' was about a surface Mira no longer has/);
  });

  it('goes along when its garment is joined with another one, and so does that of the other', () => {
    const { doc, run } = puffed();
    const sweater = { object: 'Mira', part: 'Sweater', at: ['elbow.R'], radius: 0.1, push: 0.03 };
    // one correction of both garments, set at other frames, and one of the sweater alone
    run('anim.fix_surface', { ...sweater, name: 'Sleeve', frame: 20 });
    run('anim.fix_surface', { ...sweater, name: 'Right', frame: 10, from: 5, until: 15 });
    const names = [part(doc, 'Raincoat').name, part(doc, 'Sweater').name];
    const look = () => [6, 10, 14, 20, 40].map((f) => names.flatMap((n) => shown(doc, n, f)));
    const was = look();
    run('object.select', { objects: names, active: names[0] });
    run('object.join', {});
    names.length = 1;
    look().forEach((now, i) => expect(away(now, was[i]), `picture ${i}`).toBeLessThan(1e-3));
    expect(fixes(doc).map((f) => f.name)).toEqual(['Sleeve', 'Right']);
    expect(fixes(doc).flatMap((f) => f.keys.map((k) => k.surfaces!.length))).toEqual([1, 1, 1]);
  });

  it('goes with a garment that is deleted, and with frames that are cut out', () => {
    const { doc, run, reports } = puffed();
    run('anim.fix_surface', {
      object: 'Mira',
      part: 'Trousers',
      name: 'Knee',
      frame: 35,
      from: 30,
      until: 39,
      at: ['knee.L'],
      push: 0.01,
    });
    run('film.shot_time', { shot: 'A', by: -1 });
    expect(fixes(doc).map((f) => f.name)).toEqual(['Sleeve']);
    expect(part(doc, 'Trousers').surfaces).toBeUndefined();
    expect(part(doc, 'Raincoat').surfaces).toBeDefined();
    run('object.delete', { objects: [part(doc, 'Raincoat').name] });
    expect(fixes(doc)).toEqual([]);
    expect(reports.join(' ')).toMatch(/'Sleeve' was about a surface Mira no longer has/);
  });

  it('stays behind with the acting when the figure goes elsewhere, and keeps to the bones that are left', () => {
    const { doc, run } = puffed();
    const unit = extractUnit(doc, { kind: 'figure', actor: mira(doc).id }, { deskVersion: 'test' });
    const objects = Object.values(decodeUnit(unit.data).body.blocks.objects!);
    expect(objects.length).toBeGreaterThan(5);
    expect(objects.some((o) => 'surfaces' in o)).toBe(false);
    run('object.select', { objects: ['Mira'] });
    run('object.duplicate', {});
    const copy = doc.resolveObject('Mira.001')!;
    expect(copy.pose.fixes).toHaveLength(1);
    const coat = doc
      .listObjects()
      .find((o) => o.parent === copy.id && o.custom_props.character_part === 'Raincoat')!;
    expect(coat.surfaces).toEqual(part(doc, 'Raincoat').surfaces);
    removeBones(doc, mira(doc).data!, ['hand.L']);
    expect(fixes(doc)).toHaveLength(1);
  });
});

describe('two people at one corrected garment', () => {
  const PUSH = {
    object: 'Mira',
    part: 'Raincoat',
    name: 'Sleeve',
    frame: 10,
    at: ['elbow.L'],
    radius: 0.08,
    push: 0.03,
  };
  /** Ann and Bob at one film, each in a browser of their own, with the corrected coat; who counts as later is set. */
  function both(ann: number, bob: number) {
    const { doc, run } = kneeling();
    run('anim.fix_surface', PUSH);
    const state = doc.encodeState();
    const [a, b] = [ann, bob].map((client) => {
      const s = scene(SceneDoc.fromUpdate(state));
      s.doc.ydoc.clientID = client;
      return s;
    });
    const meet = () => {
      const [ofA, ofB] = [a.doc.encodeState(), b.doc.encodeState()];
      Y.applyUpdate(a.doc.ydoc, ofB, 'remote');
      Y.applyUpdate(b.doc.ydoc, ofA, 'remote');
    };
    const out = (s: Stage) => most(moved(s.doc, 'Raincoat', 10));
    return { a, b, meet, out };
  }
  const BOBS: [string, string, Record<string, unknown>][] = [
    ['lets it end earlier', 'anim.fix_update', { object: 'Mira', fixes: ['Sleeve'], until: 30 }],
    ['pins her hand', 'anim.pin', { actor: 'Mira', parts: ['hand.R'], from: 5, until: 20 }],
  ];

  it.each(BOBS)(
    'leaves one of both changes where one pushes it on and the other %s',
    (_, op, params) => {
      for (const [ann, bob] of [
        [1, 2],
        [2, 1],
      ]) {
        const { a, b, meet, out } = both(ann, bob);
        expect(out(a)).toBeCloseTo(0.03, 3);
        a.run('anim.fix_surface', { ...PUSH, push: 0.01 });
        b.run(op, params);
        meet();
        // (the later one counts, as everywhere)
        expect(out(a), `${ann} ${bob}`).toBeCloseTo(ann > bob ? 0.04 : 0.03, 2);
        expect(out(b)).toBe(out(a));
      }
    },
    120_000,
  );

  it.each(BOBS)(
    'takes back one step where the other has meanwhile changed something of her: %s',
    (_, op, params) => {
      const { a, b, meet, out } = both(1, 2);
      const steps = a.undo();
      a.run('anim.fix_surface', { ...PUSH, push: 0.01 });
      meet();
      b.run(op, params);
      meet();
      expect(out(b)).toBeCloseTo(0.04, 2);
      steps.undo();
      meet();
      expect(out(a)).toBeCloseTo(0.03, 3);
      expect(out(b)).toBe(out(a));
      steps.redo();
      meet();
      expect(out(b)).toBeCloseTo(0.04, 2);
    },
    120_000,
  );

  it('gives the garment back as it was when laying it anew is taken back', () => {
    const { a, b, meet, out } = both(1, 2);
    const before = moved(a.doc, 'Raincoat', 10).map((m) => m.far);
    const steps = a.undo();
    a.run('anim.fix_surface', { object: 'Mira', part: 'Raincoat', name: 'Sleeve', frame: 10, cover: true });
    meet();
    b.run('anim.pin', { actor: 'Mira', parts: ['hand.R'], from: 5, until: 20 });
    meet();
    expect(
      Math.max(...moved(b.doc, 'Raincoat', 10).map((m, v) => Math.abs(m.far - before[v]))),
    ).toBeGreaterThan(0.01);
    steps.undo();
    meet();
    expect(out(b)).toBeCloseTo(0.03, 3);
  }, 120_000);

  it('keeps no more than what the last change took the place of', () => {
    const { doc, run } = kneeling();
    const kept = () => Object.keys(part(doc, 'Raincoat').surfaces ?? {}).length;
    const set = () => fixes(doc)[0].keys.map((k) => k.surfaces!.length);
    run('anim.fix_surface', PUSH);
    expect([kept(), set()]).toEqual([1, [1]]);
    for (let i = 0; i < 3; i++) run('anim.fix_surface', { ...PUSH, push: 0.005 });
    expect([kept(), set()]).toEqual([2, [2]]);
    run('anim.fix_surface', { ...PUSH, frame: 20, push: 0.005 });
    expect([kept(), fixes(doc)[0].keys.length]).toEqual([2, 2]);
    // laid anew it is set where that is needed and nowhere else
    const cover = { object: 'Mira', part: 'Raincoat', name: 'Sleeve', cover: true };
    const laid = run('anim.fix_surface', { ...cover, frame: 20, throughout: true });
    expect(laid.fix.set_at).toEqual([20]);
    expect(kept()).toBe(3);
    run('anim.fix_surface', { ...cover, frame: 20, throughout: true });
    expect(kept()).toBe(2);
    run('anim.fix_remove', { object: 'Mira' });
    expect(part(doc, 'Raincoat').surfaces).toBeUndefined();
  }, 120_000);
});

describe('a mesh somebody made', () => {
  function flagged() {
    const { doc, run } = scene();
    run('object.armature_add', { location: [0, 0, 0], name: 'Arm' });
    const arm = doc.resolveObject('Arm')!;
    const bone = doc.getArmature(arm.data!)!.bones[0].name;
    const at = cloth(8).map((v, i) => (i % 3 === 2 ? 0.5 : v - 0.5));
    const faces = Array.from({ length: 64 }, (_, i) => {
      const v = i + Math.floor(i / 8);
      return [v, v + 9, v + 10, v + 1];
    });
    const mesh = doc.addMesh('Flag', createMesh({ positions: at, faces }));
    const flag = doc.addObject({ name: 'Flag', type: 'MESH', data: mesh, parent: arm.id });
    doc.setVertexGroups(mesh, [
      { name: bone, weights: new Uint8Array(Float32Array.from({ length: 81 }, () => 1).buffer) },
    ]);
    doc.updateObject(flag, {
      modifiers: [
        {
          id: 'a',
          name: 'Armature',
          type: 'ARMATURE',
          show_viewport: true,
          show_render: true,
          params: { object: arm.id },
        },
      ] as never,
    });
    return { doc, run, arm, flag };
  }
  const push = { object: 'Arm', frame: 5, at: [[0, 0, 0.5]], radius: 0.3, push: 0.1 };

  it('may be corrected like the clothes of a character, by its own name', () => {
    const { doc, run, flag } = flagged();
    const r = run('anim.fix_surface', push);
    expect(r.part).toBe('Flag');
    expect(r.fix.name).toBe('Flag');
    const top = new SceneEvaluator(doc).evaluate(5, { forRender: true }).byId.get(flag)!.mesh!.positions;
    expect(Math.abs(top[3 * 40 + 2] - 0.5)).toBeCloseTo(0.1, 3);
  });

  it.each(['anim.fix_surface', 'anim.fix'])(
    'is another picture with %s though its armature is hidden',
    (op) => {
      const { doc, run, arm } = flagged();
      run('desk.shot_add', {
        name: 'A',
        frame_start: 1,
        frame_end: 48,
        from_view: { position: [0, -3, 1], target: [0, 0, 0.6], lens_mm: 35 },
      });
      doc.updateObject(arm.id, { hide_render: true });
      const was = shownParts(doc, getShots(doc)[0]);
      const bone = doc.getArmature(arm.data!)!.bones[0].name;
      run(op, op === 'anim.fix' ? { object: 'Arm', frame: 5, turn: { [bone]: [30, 0, 0] } } : push);
      expect(shownParts(doc, getShots(doc)[0])).not.toEqual(was);
    },
  );
});
