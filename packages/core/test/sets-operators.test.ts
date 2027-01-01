import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  createEditorState,
  createOperatorRegistry,
  estimateOperator,
  projectStoredBytes,
  type OperatorContext,
} from '../src/operators';
import { SceneDoc } from '../src/doc/scene-doc';
import { DeskScene } from '../src/desk/layout';
import { shotScene } from '../src/eval/shot-scene';
import { SET_KINDS, listSets, readSet } from '../src/sets';

/* set.create, set.describe, set.prop and set.catalog (docs/film-sets.md). */

const registry = createOperatorRegistry();

function setup(empty = true) {
  const doc = SceneDoc.create({ empty });
  const reports: string[] = [];
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: { type: 'test' },
    source: 'test',
    report: (_level, message) => reports.push(message),
  };
  const run = (id: string, params: unknown = {}): any => {
    const r = registry.run(ctx, id, params);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  const fail = (id: string, params: unknown) => {
    const r = registry.run(ctx, id, params);
    expect(r.ok, JSON.stringify(params)).toBe(false);
    return { code: r.code, error: r.error! };
  };
  return { doc, ctx, run, fail, reports };
}

const ROOM = { kind: 'INTERIOR', variant: 'KITCHEN' };

describe('set.create', () => {
  it('makes a collection with sorted parts, enters it in the film and returns its places', () => {
    const { doc, run } = setup();
    const r = run('set.create', { ...ROOM, scene: '3', name: 'Mill Kitchen' });
    expect(r).toMatchObject({
      name: 'Mill Kitchen',
      kind: 'INTERIOR',
      variant: 'KITCHEN',
      seed: 1,
      scene: '3',
    });
    const film = doc.getFilm();
    expect(film.sets).toEqual([r.collection]);
    expect(film.scenes['3'].set).toBe(r.collection);
    const parts = doc.listCollections().filter((c) => c.parent === r.collection);
    expect(parts.map((c) => c.name)).toEqual([
      'Mill Kitchen Backdrop',
      'Mill Kitchen Dressing',
      'Mill Kitchen Ground',
      'Mill Kitchen Structures',
    ]);
    const ids = new Set([r.collection, ...parts.map((c) => c.id)]);
    const all = doc.listObjects();
    expect(all.length).toBe(r.objects);
    for (const o of all) expect(ids.has(o.collection), o.name).toBe(true);
    for (const o of all) if (o.id !== r.root) expect(o.parent, o.name).toBe(r.root);
    expect(r.marks.map((m: { name: string }) => m.name)).toContain('cook');
    const wide = r.camera_spots.find((s: { name: string }) => s.name === 'wide');
    expect(doc.getObject(wide.camera)?.type).toBe('CAMERA');
    expect(doc.getScene().camera).toBeTruthy();
  });

  it('gives its light to the scene when one is named, else to the project, or to nobody', () => {
    const a = setup();
    const before = a.doc.getWorld();
    a.run('set.create', { ...ROOM, scene: '1' });
    expect(a.doc.getWorld()).toEqual(before);
    expect(a.doc.getFilm().scenes['1'].world).toMatchObject({ environment: 'SKY' });
    const b = setup();
    b.run('set.create', ROOM);
    expect(b.doc.getWorld().environment).toBe('SKY');
    const c = setup();
    c.run('set.create', { ...ROOM, world: 'NONE' });
    expect(c.doc.getWorld()).toEqual(before);
    expect(c.doc.getFilm().scenes).toEqual({});
  });

  it('keeps what a scene already knows, and shots of a scene see its set alone', () => {
    const { doc, run } = setup();
    doc.updateFilm({
      scenes: {
        '2': {
          set: null,
          mood: 'tense',
          palette: ['#102030'],
          world: null,
          lights: {},
          look: null,
          notes: 'n',
        },
      },
    });
    const one = run('set.create', { ...ROOM, scene: '2' });
    const two = run('set.create', { ...ROOM, variant: 'ATTIC', scene: '5', location: [40, 0, 0] });
    expect(doc.getFilm().scenes['2']).toMatchObject({ set: one.collection, mood: 'tense', notes: 'n' });
    expect(doc.getFilm().sets).toEqual([one.collection, two.collection]);
    doc.updateShotFilm('shot', { scene: '5' });
    const view = shotScene(doc, 'shot')!;
    const seen = doc.listObjects().filter((o) => !view.hides(o));
    expect(seen.length).toBe(two.objects);
  });

  it('is one step for undo', () => {
    const { doc, ctx, run } = setup(false);
    const history = new Y.UndoManager(doc.sharedTypes(), {
      trackedOrigins: new Set([ctx.origin]),
      captureTimeout: 0,
    });
    const count = () => [doc.listObjects().length, doc.listMaterials().length, doc.listCollections().length];
    const before = [count(), doc.getFilm(), doc.getWorld()];
    run('set.create', { ...ROOM, scene: '1' });
    expect(count()).not.toEqual(before[0]);
    history.undo();
    expect([count(), doc.getFilm(), doc.getWorld()]).toEqual(before);
    expect(history.undoStack.length > 0).toBe(false);
  });

  it('turns its places and its sun with it', () => {
    const at = (params: object) => {
      const { doc, run } = setup();
      const r = run('set.create', { ...ROOM, ...params });
      return { m: r.marks[0], sun: doc.getWorld().sun_rotation };
    };
    const a = at({});
    const b = at({ location: [10, 5, 1], rotation_z: Math.PI / 2 });
    expect(b.m.at[0]).toBeCloseTo(10 - a.m.at[1], 2);
    expect(b.m.at[1]).toBeCloseTo(5 + a.m.at[0], 2);
    expect(b.m.at[2]).toBeCloseTo(1 + a.m.at[2], 2);
    expect(b.m.yaw).toBeCloseTo(a.m.yaw + Math.PI / 2, 2);
    const turn = (b.sun - a.sun + 4 * Math.PI) % (2 * Math.PI);
    expect(turn).toBeCloseTo(Math.PI / 2, 5);
  });

  it('writes the same objects for the same seed', () => {
    const shot = () => {
      const { doc, run } = setup();
      run('set.create', { ...ROOM, seed: 9 });
      return doc.listObjects().map((o) => [o.name, o.location, o.rotation_euler, o.scale]);
    };
    const sorted = (x: unknown[]) => x.map((v) => JSON.stringify(v)).sort();
    expect(sorted(shot())).toEqual(sorted(shot()));
  });

  it('takes key colours in place of a palette', () => {
    const { doc, run } = setup();
    const a = run('set.create', { ...ROOM, colors: ['#203060', '#e0b070'] });
    const b = run('set.create', { ...ROOM, palette: 'COLD' });
    const c = run('set.create', ROOM);
    const wall = (id: string) => readSet(doc, id)!.info.palette;
    expect(wall(a.collection)).not.toEqual(wall(c.collection));
    expect(wall(b.collection)).not.toEqual(wall(c.collection));
    // names do not repeat
    expect(new Set([a.name, b.name, c.name]).size).toBe(3);
  });

  it('refuses what a kind does not know, in a helpful sentence, and changes nothing', () => {
    const { doc, fail } = setup();
    expect(fail('set.create', { kind: 'INTERIOR', variant: 'kichen' }).error).toMatch(/did you mean KITCHEN/);
    expect(fail('set.create', { ...ROOM, params: { fireplce: true } })).toMatchObject({
      code: 'INVALID_PARAMS',
      error: expect.stringMatching(/did you mean 'fireplace'/),
    });
    expect(fail('set.create', { ...ROOM, params: { height: 90 } }).error).toMatch(/height/);
    expect(fail('set.create', { ...ROOM, size: 100 }).error).toMatch(/3 to 18 m/);
    expect(fail('set.create', { ...ROOM, world: 'SCENE' }).error).toMatch(/scene/);
    expect(fail('set.create', { ...ROOM, colors: ['red'] }).error).toMatch(/#rrggbb/);
    expect(fail('set.create', {}).code).toBe('INVALID_PARAMS');
    expect(doc.listObjects()).toEqual([]);
    expect(doc.getFilm().sets).toEqual([]);
  });

  it('is estimated at what it adds or more', () => {
    for (const kind of ['INTERIOR', 'FOREST']) {
      const { doc, ctx, run } = setup();
      const p = registry.parseParams('set.create', { kind });
      const e = estimateOperator('set.create', ctx, p)!;
      const r = run('set.create', { kind });
      expect(e.faces).toBeGreaterThanOrEqual(r.faces);
      expect(e.addedStoredBytes).toBeGreaterThanOrEqual(projectStoredBytes(doc));
    }
  });
});

describe('set.describe', () => {
  it('lists the sets, and one with its places where it lies now', () => {
    const { doc, run, fail } = setup();
    expect(run('set.describe')).toEqual({ sets: [], others: [] });
    expect(fail('set.describe', { set: 'Kitchen' }).error).toMatch(/no sets yet/);
    const r = run('set.create', { ...ROOM, scene: '4' });
    const other = doc.addCollection({ name: 'My Own' });
    doc.updateFilm({ sets: [...doc.getFilm().sets, other] });
    const list = run('set.describe');
    expect(list.sets).toHaveLength(1);
    expect(list.sets[0]).toMatchObject({ collection: r.collection, scenes: ['4'] });
    expect(list.others).toEqual([{ collection: other, name: 'My Own', scenes: [] }]);

    const before = run('set.describe', { set: 'kitchen' });
    expect(before.marks).toEqual(r.marks);
    expect(before.params).toMatchObject({ season: 'SUMMER' });
    doc.updateObject(r.root, { location: [0, 0, 2] });
    const after = run('set.describe', { set: r.root, objects: true });
    expect(after.marks[0].at[2]).toBeCloseTo(r.marks[0].at[2] + 2, 3);
    expect(after.objects.length).toBeGreaterThan(20);
    expect(Object.keys(after.objects_by_layer)).toContain('dressing');
    expect(fail('set.describe', { set: 'Attic' }).error).toMatch(/'Kitchen'/);
  });
});

describe('set.prop', () => {
  it('adds a prop of its own at the cursor or a place', () => {
    const { doc, ctx, run } = setup();
    ctx.state.cursorLocation = [1, 2, 0];
    const a = run('set.prop', { model: 'barrel' });
    expect(a.location).toEqual([1, 2, 0]);
    const b = run('set.prop', { model: 'table', location: [3, 4], rotation_z: 1, scale: 2, name: 'Desk' });
    expect(doc.getObject(b.object)).toMatchObject({ name: 'Desk', location: [3, 4, 0], scale: [2, 2, 2] });
    expect(b.dimensions[2]).toBeCloseTo(1.5, 1);
    // another one shares its materials
    const n = doc.listMaterials().length;
    run('set.prop', { model: 'barrel' });
    expect(doc.listMaterials().length).toBe(n);
  });

  it('takes the colours of a set, stands on its ground or at a mark and moves with it', () => {
    const { doc, run, fail } = setup();
    const set = run('set.create', {
      ...{ kind: 'MEADOW', size: 36, params: { farm: false }, location: [5, 0, 1] },
      leaves: 'STROKES',
    });
    const record = readSet(doc, set.collection)!;
    const p = run('set.prop', { model: 'crate', set: set.collection, location: [2, -6] });
    const o = doc.getObject(p.object)!;
    expect(o.parent).toBe(set.root);
    expect(doc.getCollection(o.collection)?.parent).toBe(set.collection);
    expect(p.location[2]).not.toBe(0);
    expect(Math.abs(p.location[2] - 1)).toBeLessThan(6);
    expect(p.warnings).toBeUndefined();
    const m = doc.worldMatrix(p.object);
    expect([m[12], m[13]].map((v) => Math.round(v * 1e3) / 1e3)).toEqual([2, -6]);

    const at = set.marks.find((q: { name: string }) => q.name === 'meadow');
    const q = run('set.prop', { model: 'broadleaf', set: 'Meadow', spot: 'meadow', params: { height: 4 } });
    expect(q.location).toEqual(at.at);
    const leaf = q.slots.find((s: { part: string }) => s.part === 'leaf');
    expect(leaf.material).toBe(record.materials.leaf);
    expect(fail('set.prop', { model: 'crate', set: 'Meadow', spot: 'roof' }).error).toMatch(
      /Marks: .*meadow/,
    );
    expect(run('set.prop', { model: 'crate', set: 'Meadow', location: [9000, 0] }).warnings).toHaveLength(1);
  });

  it('stands on the pavement where one lies over the road', () => {
    const { run } = setup();
    const set = run('set.create', { kind: 'CITY_STREET', variant: 'OLD_QUARTER' });
    const [x, y, z] = set.marks.find((q: { name: string }) => q.name === 'pavement').at;
    expect(z).toBeGreaterThan(0.1);
    const p = run('set.prop', { model: 'bench', set: set.collection, location: [x, y] });
    expect(p.location[2]).toBeCloseTo(z, 2);
  });

  it('gives what burns a lamp of its own that goes along with it', () => {
    const { doc, ctx, run, fail } = setup();
    const p = run('set.prop', { model: 'campfire', location: [1, 2] });
    const lamp = doc.getObject(p.light.object)!;
    expect(lamp).toMatchObject({ type: 'LIGHT', parent: p.object, name: 'Camp Fire Light' });
    expect(doc.getLight(lamp.data!)!.energy).toBe(p.light.watts);
    // in the flames, over the logs
    const m = doc.worldMatrix(lamp.id);
    expect(Math.hypot(m[12] - 1, m[13] - 2)).toBeLessThan(0.15);
    expect(m[14]).toBeGreaterThan(0.2);
    // copied and deleted with it
    const lights = () => doc.listObjects().filter((o) => o.type === 'LIGHT');
    ctx.state.selectedIds = [p.object];
    const { objects } = run('object.duplicate', { offset: [3, 0, 0] });
    expect(lights().map((o) => o.parent)).toEqual([p.object, objects[0]]);
    expect(new Set(lights().map((o) => o.data)).size).toBe(2);
    run('object.delete', { objects: [p.object] });
    expect(lights().map((o) => o.parent)).toEqual([objects[0]]);
    expect(run('set.prop', { model: 'campfire', light: 40 }).light.watts).toBe(40);

    for (const params of [
      { model: 'campfire', light: 0 },
      { model: 'campfire', params: { lit: false } },
      { model: 'barrel' },
    ])
      expect(run('set.prop', params), JSON.stringify(params)).not.toHaveProperty('light');
    expect(run('set.prop', { model: 'barrel', light: 50 }).warnings[0]).toMatch(/does not burn/);
    for (const light of [-1, NaN, Infinity, 1e9])
      expect(fail('set.prop', { model: 'torch', light }).code).toBe('INVALID_PARAMS');
  });

  it('hangs what belongs on a wall there, its back to it', () => {
    const { doc, run } = setup();
    const set = run('set.create', { kind: 'INTERIOR', variant: 'BEDROOM' });
    const desk = new DeskScene(doc, { physics: false });
    const walls = desk.setSpace(1, [set.collection])!;
    for (const model of ['wall_clock', 'picture', 'torch']) {
      const p = run('set.prop', { model, set: set.collection, location: [0.4, 0.4] });
      expect(p.warnings, model).toBeUndefined();
      expect(p.location[2], model).toBeGreaterThan(1.4);
      const yaw = doc.getObject(p.object)!.rotation_euler[2];
      const front = [Math.sin(yaw), -Math.cos(yaw)];
      const eye: [number, number, number] = [
        p.location[0] + front[0] * 0.3,
        p.location[1] + front[1] * 0.3,
        p.location[2],
      ];
      expect(walls.cast(eye, [-front[0], -front[1], 0], 1)!.distance, model).toBeCloseTo(0.3, 1);
    }
    // a height of one's own is kept, and so is a turn
    const own = run('set.prop', { model: 'picture', set: set.collection, location: [0, 0, 1] });
    expect(own.location).toEqual([0, 0, 1]);
    // no wall far and wide
    run('set.create', { kind: 'MEADOW', params: { farm: false }, location: [300, 0, 0] });
    expect(run('set.prop', { model: 'torch', set: 'Meadow', location: [300, 0] }).warnings[0]).toMatch(
      /No wall of 'Meadow'/,
    );
  });

  it('has the materials it shows alone', () => {
    const { doc, run } = setup();
    const p = run('set.prop', { model: 'thing', params: { item: 'LANTERN' } });
    const used = new Set(doc.getMesh(p.mesh)!.faceMaterials);
    expect(p.slots).toHaveLength(used.size);
    expect(Math.max(...used)).toBe(p.slots.length - 1);
    expect(doc.getObject(p.object)!.material_slots).toEqual(
      p.slots.map((s: { material: string }) => s.material),
    );
  });

  it('refuses unknown models, parameters and parts', () => {
    const { doc, fail } = setup();
    expect(fail('set.prop', { model: 'spaceship' }).code).toBe('INVALID_PARAMS');
    expect(fail('set.prop', { model: 'table', params: { wdth: 1 } }).error).toMatch(/did you mean 'width'/);
    expect(fail('set.prop', { model: 'table', colors: { roof: '#ffffff' } }).error).toMatch(/Parts: wood/);
    expect(fail('set.prop', { model: 'table', spot: 'door' }).error).toMatch(/set/);
    expect(doc.listObjects()).toEqual([]);
  });
});

describe('set.catalog', () => {
  it('lists kinds, palettes and props, and one of them with its parameters', () => {
    const { doc, run } = setup();
    const all = run('set.catalog');
    expect(all.kinds.map((k: { kind: string }) => k.kind)).toEqual(Object.keys(SET_KINDS));
    expect(all.props).toBeUndefined();
    const listed = run('set.catalog', { props: true }).props.length;
    const counts: number[] = Object.values(all.prop_categories);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(listed);
    const kind = run('set.catalog', { kind: 'MEADOW' });
    expect(kind.params.tree).toMatchObject({ type: 'choice', default: 'OAK' });
    expect(kind.params.grass).toMatchObject({ type: 'number', min: 0.08, max: 0.9 });
    expect(run('set.catalog', { model: 'rock' }).params.detail.values).toEqual([0, 1, 2]);
    expect(run('set.catalog', { category: 'COUNTRY' }).props.length).toBeGreaterThan(5);
    // nothing of it is written
    expect(doc.listObjects()).toEqual([]);
  });
});

it('a project without sets stays as it was', () => {
  const { doc, run } = setup(false);
  const before = JSON.stringify(doc.toSnapshot());
  run('set.describe');
  run('set.catalog', { props: true });
  expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  expect(listSets(doc)).toEqual([]);
});
