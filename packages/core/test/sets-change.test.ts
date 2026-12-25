import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { SceneDoc } from '../src/doc/scene-doc';
import { evaluateScene } from '../src/eval/evaluate';
import { leanAt, swayed, windOf } from '../src/instancing/sway';
import {
  createEditorState,
  createOperatorRegistry,
  estimateOperator,
  projectStoredBytes,
  type OperatorContext,
} from '../src/operators';
import { SET_KINDS, listSets, planSet, readSet } from '../src/sets';
import { DRESS_THEMES } from '../src/sets/extras';
import { SET_PROPS } from '../src/sets/props';
import { Site } from '../src/sets/site';
import { requestOf } from '../src/sets/request';
import { SET_PROPS_KEYS, objectsOfSet, pieceOf } from '../src/sets/write';
import { compose4, multiply4 } from '../src/math/mat4';
import { transformDirection3, transformPoint3 } from '../src/math/vec3';
import { ALL_VARIANTS } from './sets-helpers';

/* set.update, set.dress, set.ground, set.sky, places on pieces and plants in the wind (docs/film-sets.md). */

const registry = createOperatorRegistry();

function setup() {
  const doc = SceneDoc.create({ empty: true });
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: { type: 'test' },
    source: 'test',
    report: () => {},
  };
  const run = (id: string, params: unknown = {}): any => {
    const r = registry.run(ctx, id, params);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  const fail = (id: string, params: unknown) => {
    const r = registry.run(ctx, id, params);
    expect(r.ok, JSON.stringify(params)).toBe(false);
    return r.error!;
  };
  return { doc, ctx, run, fail };
}

const MEADOW = { kind: 'MEADOW', size: 36, name: 'Meadow' };
const ROOM = { kind: 'INTERIOR', variant: 'KITCHEN', name: 'Kitchen' };

const byKey = (doc: SceneDoc, root: string) =>
  new Map(
    doc
      .listObjects()
      .filter((o) => o.parent === root)
      .map((o) => [String(o.custom_props[SET_PROPS_KEYS.key]), o]),
  );

describe('set.update', () => {
  it('writes only what differs: ids stay, what somebody moved, recoloured or deleted stays so', () => {
    const { doc, run } = setup();
    const made = run('set.create', ROOM);
    const before = byKey(doc, made.root);
    const pieces = [...before].filter(([, o]) => o.custom_props[SET_PROPS_KEYS.placed]);
    const [moved, gone] = [pieces[0], pieces[pieces.length - 1]];
    doc.updateObject(moved[1].id, { location: [0.5, 0.25, 0.75] });
    doc.removeObject(gone[1].id);
    const lamp = [...before.values()].find((o) => o.type === 'LIGHT')!;
    doc.updateLight(lamp.data!, { energy: 77 });
    const record = readSet(doc, made.root)!;
    const [token, material] = Object.entries(record.materials)[0];
    doc.updateMaterial(material, { base_color: [0.9, 0.1, 0.1, 1] });

    const same = run('set.update', { set: 'Kitchen' });
    expect(same.objects).toBe(made.objects - 1);
    expect(same.kept).toEqual([moved[0]]);
    expect(same.left_out).toEqual([gone[0]]);

    const r = run('set.update', { set: 'Kitchen', params: { evening: true }, palette: 'GOLDEN' });
    expect(r.kept).toContain(moved[0]);
    const after = byKey(doc, made.root);
    expect(doc.getObject(moved[1].id)!.location).toEqual([0.5, 0.25, 0.75]);
    expect(after.has(gone[0])).toBe(false);
    for (const [key, o] of after) if (before.has(key)) expect(o.id, key).toBe(before.get(key)!.id);
    expect(doc.getMaterial(material)!.base_color, token).toEqual([0.9, 0.1, 0.1, 1]);
    expect(readSet(doc, made.root)!.info.params).toMatchObject({ evening: true, palette: 'GOLDEN' });

    const back = run('set.update', { set: 'Kitchen', reset: true });
    expect(back.kept).toBeUndefined();
    expect(byKey(doc, made.root).has(gone[0])).toBe(true);
    expect(doc.getObject(moved[1].id)!.location).not.toEqual([0.5, 0.25, 0.75]);
  });

  it('gives what set.create gives with the same parameters', () => {
    const { doc, run } = setup();
    const a = run('set.create', { ...MEADOW, seed: 1 });
    run('set.update', { set: a.root, seed: 4, season: 'AUTUMN' });
    const b = run('set.create', { ...MEADOW, seed: 4, season: 'AUTUMN' });
    const list = (root: string) =>
      [...byKey(doc, root)]
        .map(([k, o]) => [k, o.type, o.location, o.rotation_euler, o.custom_props[SET_PROPS_KEYS.made]])
        .sort((p, q) => (String(p[0]) < String(q[0]) ? -1 : 1));
    expect(list(a.root)).toEqual(list(b.root));
    // nothing of the old one is left behind
    const used = new Set(doc.listObjects().map((o) => o.data));
    expect(doc.listMeshBlocks().filter((m) => !used.has(m.id))).toEqual([]);
  });

  it('is one step for undo, and refuses what the kind does not know', () => {
    const { doc, ctx, run, fail } = setup();
    const a = run('set.create', ROOM);
    const history = new Y.UndoManager(doc.sharedTypes(), {
      trackedOrigins: new Set([ctx.origin]),
      captureTimeout: 0,
    });
    const state = () => JSON.stringify([doc.listObjects(), doc.listMaterials(), doc.getWorld()]);
    const before = state();
    run('set.update', { set: a.root, variant: 'bedroom', wind: 0.2 });
    expect(readSet(doc, a.root)!.info.variant).toBe('BEDROOM');
    expect(history.undoStack.length).toBe(1);
    history.undo();
    expect(state()).toBe(before);
    expect(fail('set.update', { set: a.root, variant: 'CELLAR' })).toMatch(/no variant.*KITCHEN/);
    expect(fail('set.update', { set: a.root, params: { dept: 4 } })).toMatch(/depth/);
    expect(fail('set.update', { set: a.root, size: 90 })).toMatch(/wide/);
    expect(fail('set.update', { set: 'Nowhere' })).toMatch(/no set/);
    expect(state()).toBe(before);
  });

  it('is estimated at what it adds or more', () => {
    const { doc, ctx, run } = setup();
    const a = run('set.create', ROOM);
    const stored = projectStoredBytes(doc);
    const p = registry.parseParams('set.update', { set: a.root, seed: 3 });
    const e = estimateOperator('set.update', ctx, p)!;
    run('set.update', { set: a.root, seed: 3 });
    expect(e.addedStoredBytes).toBeGreaterThanOrEqual(projectStoredBytes(doc) - stored);
  });
});

describe('set.dress', () => {
  it('strews a layer that can be laid anew and taken away', () => {
    const { doc, run, fail } = setup();
    const a = run('set.create', MEADOW);
    const plain = byKey(doc, a.root).size;
    const r = run('set.dress', { set: a.root, theme: 'STONES', layer: 'stones', radius: 9, at: [0, 0] });
    expect(r.placed).toBeGreaterThan(8);
    expect(r.layers).toEqual(['stones']);
    for (const t of r.things) expect(doc.getObject(t.object)).toBeTruthy();
    // off the marks, on the ground
    const marks = readSet(doc, a.root)!.spots.filter((s) => s.kind === 'mark');
    for (const t of r.things) {
      const at = doc.getObject(t.object)!.location;
      for (const m of marks) expect(Math.hypot(at[0] - m.at[0], at[1] - m.at[1])).toBeGreaterThan(m.radius!);
    }
    const again = run('set.dress', { set: a.root, theme: 'STONES', layer: 'stones', radius: 9, at: [0, 0] });
    expect(again.placed).toBe(r.placed);
    run('set.update', { set: a.root, density: 0.6 });
    expect([...byKey(doc, a.root).keys()].some((k) => k.startsWith('stones:'))).toBe(true);
    run('set.update', { set: a.root, density: 1 });
    run('set.dress', { set: a.root, layer: 'stones', remove: true });
    expect(byKey(doc, a.root).size).toBe(plain);
    expect(fail('set.dress', { set: a.root, layer: 'stones', remove: true })).toMatch(/no layer/);
  });

  it('goes along ways and on table tops', () => {
    const { doc, run, fail } = setup();
    const a = run('set.create', MEADOW);
    const fence = run('set.dress', {
      set: a.root,
      theme: 'FENCE',
      points: [
        [-8, -2],
        [-2, 0],
        [6, -1],
      ],
    });
    expect(fence.placed).toBeGreaterThan(2);
    const room = run('set.create', ROOM);
    const table = [...byKey(doc, room.root)].find(([k]) => k === 'table')!;
    const tea = run('set.dress', { set: 'Kitchen', theme: 'DESK', object: 'table', seed: 3 });
    expect(tea.placed).toBeGreaterThan(1);
    for (const t of tea.things) {
      const o = doc.getObject(t.object)!;
      expect(o.location[2]).toBeCloseTo(0.75, 1);
      expect(
        Math.hypot(o.location[0] - table[1].location[0], o.location[1] - table[1].location[1]),
      ).toBeLessThan(1);
    }
    expect(fail('set.dress', { set: 'Kitchen', theme: 'FENCE', object: 'table' })).toMatch(/does not go ON/);
    expect(fail('set.dress', { set: 'Kitchen', theme: 'TEA', where: 'ON' })).toMatch(/object/);
    expect(fail('set.dress', { set: 'Kitchen' })).toMatch(/theme.*model/);
    expect(fail('set.dress', { set: 'Kitchen', theme: 'TOYS', spot: 'moon' })).toMatch(/no mark/);
  });

  it('has only themes that name models and parameters of the catalogue', () => {
    for (const [id, t] of Object.entries(DRESS_THEMES)) {
      expect(t.note, id).toBeTruthy();
      for (const q of t.items) {
        const def = SET_PROPS.get(q.model);
        expect(def, `${id} ${q.model}`).toBeTruthy();
        expect(def!.schema.safeParse(q.params).success, `${id} ${q.model}`).toBe(true);
      }
    }
  });
});

describe('set.ground', () => {
  it('lays a path, digs a stream, raises a hill, and what stands there goes with it', () => {
    const { doc, run, fail } = setup();
    const a = run('set.create', MEADOW);
    const mark = a.marks[0];
    const up = run('set.ground', { set: a.root, kind: 'HILL', spot: mark.name, width: 8, height: 2 });
    expect(up.work).toBe('hill');
    const now = readSet(doc, a.root)!.spots.find((s) => s.name === mark.name)!;
    expect(now.at[2] - mark.at[2]).toBeCloseTo(2, 0);
    run('set.ground', { set: a.root, name: 'hill', remove: true });
    expect(readSet(doc, a.root)!.spots.find((s) => s.name === mark.name)!.at[2]).toBeCloseTo(mark.at[2], 3);

    const r = run('set.ground', {
      set: a.root,
      kind: 'STREAM',
      name: 'brook',
      points: [
        [-12, 7],
        [-3, 9],
        [12, 8],
      ],
    });
    expect(r.works).toEqual(['brook']);
    expect(pieceOf(doc, a.root, 'brook_water')).toBeTruthy();
    expect(run('set.describe', { set: a.root }).ground_works).toEqual([
      { name: 'brook', kind: 'STREAM', width: 2 },
    ]);
    expect(fail('set.ground', { set: a.root, kind: 'PATH', points: [[0, 0]] })).toMatch(/two or more/);
    expect(fail('set.ground', { set: a.root })).toMatch(/kind/);
    run('set.create', ROOM);
    expect(fail('set.ground', { set: 'Kitchen', kind: 'HILL', points: [[0, 0]] })).toMatch(/room/);
  });
});

describe('set.sky', () => {
  it('brings the night to a set and its scene, and takes it away', () => {
    const { doc, run } = setup();
    const a = run('set.create', { ...MEADOW, scene: '2' });
    const day = doc.getFilm().scenes['2'].world!;
    const r = run('set.sky', { set: a.root, light: 'NIGHT', aurora: 0.5 });
    expect(r.light).toBe('NIGHT');
    const night = doc.getFilm().scenes['2'].world!;
    expect(night).not.toEqual(day);
    for (const k of ['stars', 'moon', 'aurora']) expect(pieceOf(doc, a.root, k), k).toBeTruthy();
    run('set.sky', { set: a.root, remove: true });
    expect(pieceOf(doc, a.root, 'stars')).toBeUndefined();
    expect(readSet(doc, a.root)!.info.extras?.sky).toBeUndefined();
  });
});

describe('kinds with a light of their own', () => {
  it.each(['CAVE', 'UNDERWATER', 'SPACE', 'STAGE'])(
    '%s refuses another sky and says what lights it',
    (kind) => {
      const { doc, run, fail } = setup();
      const a = run('set.create', { kind });
      const before = JSON.stringify(doc.getWorld());
      expect(fail('set.sky', { set: a.root, light: 'NIGHT' })).toMatch(/set\.update/);
      expect(JSON.stringify(doc.getWorld())).toBe(before);
      // the parameters it names exist
      const own = Object.keys(SET_KINDS[kind].schema.shape);
      for (const [, name] of SET_KINDS[kind].own_sky!.matchAll(/`(\w+)`/g)) expect(own).toContain(name);
    },
  );

  it('rooms, ships and halls have no ground to shape', () => {
    const { run, fail } = setup();
    for (const [kind, variant] of [
      ['INTERIOR', 'KITCHEN'],
      ['SPACE', 'BRIDGE'],
      ['STAGE', 'THEATRE'],
    ]) {
      const a = run('set.create', { kind, variant });
      expect(fail('set.ground', { set: a.root, kind: 'HILL', points: [[0, 0]] })).toMatch(/no ground/);
    }
  });

  it('a stage hangs its curtain as two objects that close at 0 and leave the middle free at 1', () => {
    const reach = (curtain: number) => {
      const plan = planSet({ kind: 'STAGE', seed: 1, params: { curtain } });
      const x = (key: string) =>
        plan.surfaces.find((s) => s.key === key)!.positions.filter((_, i) => i % 3 === 0);
      return [Math.max(...x('curtain_left')), Math.min(...x('curtain_right'))];
    };
    const [l0, r0] = reach(0);
    expect(l0).toBeGreaterThan(-0.05);
    expect(r0).toBeLessThan(0.05);
    const [l1, r1] = reach(1);
    expect(r1 - l1).toBeGreaterThan(5.5);
  });
});

describe('places on pieces', () => {
  it('go where the piece has been moved', () => {
    const { doc, run } = setup();
    const a = run('set.create', { kind: 'COAST', size: 40, name: 'Island' });
    expect(a.waters).toHaveLength(1);
    expect(a.waters[0].level).toBe(0);
    const helm = a.marks.find((m: any) => m.name === 'helm');
    const seat = a.marks.find((m: any) => m.name === 'boat_bench');
    expect(seat.radius).toBe(0);
    const boat = doc.getObject(helm.on)!;
    doc.updateObject(boat.id, { location: [boat.location[0] + 5, boat.location[1], boat.location[2] + 0.4] });
    const now = readSet(doc, a.root)!.spots.find((s) => s.name === 'helm')!;
    expect(now.at[0]).toBeCloseTo(helm.at[0] + 5, 2);
    expect(now.at[2]).toBeCloseTo(helm.at[2] + 0.4, 2);
  });

  it('come with a prop of its own', () => {
    const { run } = setup();
    const r = run('set.prop', { model: 'fishing_boat', location: [10, 0, 0], rotation_z: Math.PI / 2 });
    expect(r.places.map((p: any) => p.name)).toEqual(['helm', 'boat_bench']);
    for (const p of r.places) expect(Math.hypot(p.at[0] - 10, p.at[1])).toBeLessThan(3.5);
  });
});

describe('lamps in pieces', () => {
  const NIGHT_ROOM = { kind: 'INTERIOR', variant: 'LAMP_ROOM', light: 'NIGHT', name: 'Lamp Room' };
  /** The parts of a set by key, wherever in it they hang. */
  const parts = (doc: SceneDoc, root: string) =>
    new Map(objectsOfSet(doc, root).map((o) => [String(o.custom_props[SET_PROPS_KEYS.key]), o]));
  const where = (doc: SceneDoc, id: string) => doc.worldMatrix(id).slice(12, 15);

  it('burn where they were planned, and go where the piece they burn in goes', () => {
    for (const { kind, variant } of ALL_VARIANTS.filter((v) =>
      ['LAMP_ROOM', 'ATTIC', 'OPEN_SEA', 'OLD_TOWN', 'NEON', 'CONCERT', 'OASIS', 'SHELTER'].includes(
        v.variant,
      ),
    )) {
      const { doc, run } = setup();
      const made = run('set.create', {
        kind,
        variant,
        location: [3, -2, 1],
        rotation_z: 0.7,
        // caves and stages have no sky to darken
        ...(SET_KINDS[kind].own_sky ? {} : { light: 'NIGHT' }),
      });
      const plan = planSet(requestOf(readSet(doc, made.root)!));
      const held = plan.lamps.filter((l) => l.on);
      expect(held.length, variant).toBeGreaterThan(0);
      const has = parts(doc, made.root);
      const root = doc.worldMatrix(made.root);
      for (const l of held) {
        const [lamp, piece] = [has.get(l.key)!, has.get(l.on!)!];
        expect(lamp.parent, `${variant} ${l.key}`).toBe(piece.id);
        const at = where(doc, lamp.id);
        transformPoint3(root, l.at).forEach((v, i) => expect(at[i]).toBeCloseTo(v, 2));
        const to = transformDirection3(doc.worldMatrix(lamp.id), [0, 0, -1]);
        const aim = transformDirection3(
          multiply4(root, compose4([0, 0, 0], l.rotation, [1, 1, 1])),
          [0, 0, -1],
        );
        aim.forEach((v, i) => expect(to[i]).toBeCloseTo(v, 2));
      }
      const [{ key, on }] = held;
      const [lamp, piece] = [has.get(key)!, has.get(on!)!];
      const was = where(doc, lamp.id);
      doc.updateObject(piece.id, {
        location: [piece.location[0], piece.location[1], piece.location[2] + 2],
      });
      expect(where(doc, lamp.id)[2] - was[2]).toBeCloseTo(2, 3);
    }
  });

  it('stay with it through a change of the set, and are counted as its parts', () => {
    const { doc, run } = setup();
    const made = run('set.create', NIGHT_ROOM);
    const [hand, light] = ['hand_lamp', 'hand_lamp_light'].map((k) => parts(doc, made.root).get(k)!);
    doc.updateObject(hand.id, { location: [0.5, -1.5, 1] });
    const at = where(doc, light.id);
    const r = run('set.update', { set: 'Lamp Room', season: 'WINTER' });
    expect(r.kept).toEqual(['hand_lamp']);
    expect(parts(doc, made.root).get('hand_lamp_light')!.id).toBe(light.id);
    expect(where(doc, light.id)).toEqual(at);
    const told = run('set.describe', { set: 'Lamp Room' });
    expect(told.objects).toBe(objectsOfSet(doc, made.root).length + 1);
    // back to its place, and the light with it
    run('set.update', { set: 'Lamp Room', reset: true });
    expect(doc.getObject(hand.id)!.location).toEqual(hand.location);
    expect(where(doc, light.id)).not.toEqual(at);
    expect(doc.getObject(light.id)!.parent).toBe(hand.id);
  });

  it('burn at another hour from the same piece, and are no part of a set that hangs from theirs', () => {
    const { doc, run } = setup();
    run('film.script_set', {
      text: 'INT. LAMP ROOM - DAY #1#\n\nRain.\n\nINT. LAMP ROOM - NIGHT #2#\n\nDark.\n',
    });
    const made = run('set.create', { ...NIGHT_ROOM, light: 'DAY', scene: '1' });
    run('film.scene', { number: '2', set: 'Lamp Room' });
    const has = parts(doc, made.root);
    expect(has.get('hand_lamp_light')!.parent).toBe(has.get('hand_lamp')!.id);
    expect(doc.getLight(has.get('hand_lamp_light')!.data!)!.energy).toBe(0);
    run('set.time_of_day', { time: 'NIGHT', id: '2' });
    const { lights } = doc.getFilm().scenes['2'];
    const burning = Object.entries(lights).filter(([, l]) => l.energy! > 0);
    expect(burning.map(([id]) => id)).toContain(has.get('hand_lamp_light')!.id);
    // what only the night has: a lamp under the ceiling, its light hung from it
    const night = objectsOfSet(doc, made.root).filter((o) => o.custom_props[SET_PROPS_KEYS.hour]);
    const [bulb, light] = ['MESH', 'LIGHT'].map((t) =>
      night.find((o) => o.type === t && o.name.startsWith('Ceiling')),
    );
    expect(light!.parent).toBe(bulb!.id);

    const n = objectsOfSet(doc, made.root).length;
    const other = run('set.create', ROOM);
    doc.setParent(other.root, has.get('hand_lamp')!.id, true);
    expect(objectsOfSet(doc, made.root)).toHaveLength(n);
  });
});

describe('plants in the wind', () => {
  it('lean by a closed form of place and time, in any order of frames', () => {
    const wind = windOf({ sway: 0.4 }, { wind: 0.8 })!;
    for (let i = 0; i < 400; i++) {
      const l = leanAt(wind, (i % 20) - 10, i / 9, i * 0.13, (i % 7) / 7);
      expect(l).toBeGreaterThan(-0.4);
      expect(l).toBeLessThan(1.15);
    }
    expect(windOf({ sway: 0.4 }, { wind: 0 })).toBeNull();
    expect(windOf({}, { wind: 1 })).toBeNull();
    const list = [
      { id: 'a', ownerId: 'o', sourceId: 's', matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 3, 4, 5, 1] },
    ] as any;
    const a = swayed(list, wind, 1);
    swayed(list, wind, 2);
    expect(swayed(list, wind, 1)).toEqual(a);
    expect(a[0].matrix.slice(12)).toEqual([3, 4, 5, 1]);
    expect(a[0].matrix.slice(8, 10)).not.toEqual([0, 0]);
    expect(list[0].matrix[8]).toBe(0);
  });

  it('move in a set from frame to frame, and stand still without wind', () => {
    const { doc, run } = setup();
    const a = run('set.create', { ...MEADOW, wind: 0.6 });
    const at = (frame: number) =>
      JSON.stringify(
        evaluateScene(doc, frame)
          .instances.slice(0, 40)
          .map((i) => i.matrix),
      );
    const [one, nine] = [at(1), at(9)];
    expect(one).not.toBe(nine);
    expect(at(1)).toBe(one);
    run('set.update', { set: a.root, wind: 0 });
    expect(at(1)).toBe(at(9));
    expect(listSets(doc)).toHaveLength(1);
  });
});

describe('the ground a set is planned on', () => {
  const site = new Site({ seed: 3, half: [10, 10], reach: 30, cell: 0.5, land: (x) => x * 0.02 });
  site.addWay(
    {
      key: 'path',
      kind: 'path',
      points: [
        [-9, -2],
        [0, 1],
        [9, -1],
      ],
      width: 1.4,
    },
    { depth: 0, shoulder: 1, ease: 2 },
  );

  it('answers whether a way is near like it measures the distance', () => {
    for (let i = 0; i < 200; i++) {
      const [x, y] = [((i * 7) % 200) / 10 - 10, ((i * 13) % 200) / 10 - 10];
      const far = site.toWay(x, y);
      const near = site.toWay(x, y, undefined, 1.5);
      expect(near < 1.5).toBe(far < 1.5);
      if (near < 1.5) expect(near).toBe(far);
    }
  });

  it('strews the same points when the density gives up early', () => {
    const slow = (x: number, y: number) => 0.5 + 0.4 * Math.sin(x) * Math.cos(y);
    const o = { salt: 5, half: [8, 8] as [number, number], spacing: 0.7 };
    const a = site.strew({ ...o, density: slow });
    const b = site.strew({ ...o, density: (x, y, luck) => (slow(x, y) < luck ? 0 : slow(x, y)) });
    expect(a.length).toBeGreaterThan(50);
    expect(b).toEqual(a);
  });
});
