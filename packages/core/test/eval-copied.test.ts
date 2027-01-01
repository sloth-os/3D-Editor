import { describe, expect, it, vi } from 'vitest';
import {
  ROOT_COLLECTION_ID,
  SceneDoc,
  SceneEvaluator,
  createCube,
  createGrid,
  newId,
  renderItems,
  type EvaluatedScene,
  type MeshData,
  type ParticleSettings,
  type Vec3,
} from '../src/index';
import { copiedObjects } from '../src/eval/copied';
import * as sampling from '../src/instancing/sampling';

/*
 * What a shot computes of the sets it does not play in (eval/copied.ts): nothing, but for what is drawn as copies by
 * something that is seen.
 */

// Count how often particles are distributed (the real one still runs).
vi.mock('../src/instancing/sampling', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/instancing/sampling')>();
  return { ...mod, scatterParticles: vi.fn(mod.scatterParticles) };
});
// Lets a scene be evaluated as if nothing were left out of a shot's work.
const rule = vi.hoisted(() => ({ off: false }));
vi.mock('../src/eval/copied', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/eval/copied')>();
  return {
    ...mod,
    copiedInShot: (...a: Parameters<typeof mod.copiedInShot>) =>
      rule.off ? new Set(a[0].listObjects().map((o) => o.id)) : mod.copiedInShot(...a),
  };
});
const distributed = () => vi.mocked(sampling.scatterParticles).mock.calls.length;

const block = () => createCube({ size: 1 });
const field = () => createGrid({ x_subdivisions: 4, y_subdivisions: 4, size: 10 });

function world() {
  const doc = SceneDoc.create({ empty: true });
  const thing = (name: string, collection: string, mesh: MeshData = block(), location: Vec3 = [0, 0, 0]) =>
    doc.addObject({ type: 'MESH', name, collection, location, data: doc.addMesh(name, mesh) });
  const collection = (name: string, parent = ROOT_COLLECTION_ID) => doc.addCollection({ name, parent });
  const scatter = (on: string, settings: Partial<ParticleSettings>) => {
    const o = doc.getObject(on)!;
    doc.updateObject(on, {
      particle_systems: [
        ...o.particle_systems,
        {
          id: newId(),
          name: 'Scatter',
          show_viewport: true,
          show_render: true,
          settings: { count: 20, ...settings },
        },
      ],
    });
  };
  const namesOf = (ids: ReadonlySet<string>) => [...ids].map((id) => doc.getObject(id)!.name).sort();
  return { doc, thing, collection, scatter, namesOf };
}

/** Two sets, each a field with stones strewn over it, a tower, and in the first an echo of the second's bell. */
function twoSets() {
  const w = world();
  const { doc } = w;
  const sets = ['Here', 'There'].map((name) => {
    const set = w.collection(name);
    const stones = w.collection(`${name} Stones`, set);
    const stone = w.thing(`${name} Stone`, stones, block(), [0, 0, -50]);
    doc.updateObject(stone, { hide_render: true, hide_viewport: true });
    const ground = w.thing(`${name} Ground`, set, field());
    w.scatter(ground, { instance_type: 'COLLECTION', instance_collection: stones });
    const tower = w.thing(`${name} Tower`, set);
    doc.updateObject(tower, {
      modifiers: [
        {
          id: newId(),
          type: 'SUBSURF',
          name: 'Smooth',
          show_viewport: true,
          show_render: true,
          params: { levels: 1, render_levels: 1 },
        } as never,
      ],
    });
    return { set, stones, stone, ground, tower };
  });
  const bells = w.collection('Bells', sets[1].set);
  const bell = w.thing('Bell', bells, block(), [0, 3, 0]);
  const echo = doc.addObject({
    type: 'EMPTY',
    name: 'Echo',
    collection: sets[0].set,
    location: [20, 0, 0],
    instance_type: 'COLLECTION',
    instance_collection: bells,
  });
  doc.updateFilm({ sets: sets.map((s) => s.set) });
  doc.updateShotFilm('here', { sets: [sets[0].set] });
  doc.updateShotFilm('there', { sets: [sets[1].set] });
  return { ...w, here: sets[0], there: sets[1], bell, echo };
}

const seen = (scene: EvaluatedScene) =>
  renderItems(scene, { forRender: true })
    .map((i) => [i.id, i.object.id, i.mesh.positions.length, i.worldMatrix.join()])
    .sort();

describe('the sets a shot leaves out', () => {
  it('have no geometry, but for what something in the picture draws copies of', () => {
    const { doc, here, there, bell, echo } = twoSets();
    const e = new SceneEvaluator(doc).evaluate(1, { forRender: true, shot: 'here' });
    const has = (id: string) => !!e.byId.get(id)!.mesh;
    expect([here.ground, here.tower, here.stone].map(has)).toEqual([true, true, true]);
    expect([there.ground, there.tower, there.stone].map(has)).toEqual([false, false, false]);
    expect(has(bell)).toBe(true);
    // they keep their place, and are not seen
    expect(e.byId.get(there.tower)).toMatchObject({ visible: false, renderVisible: false });
    expect(e.byId.get(bell)!.worldMatrix[13]).toBe(3);
    const owners = new Set(e.instances.map((i) => i.ownerId));
    expect(owners).toEqual(new Set([here.ground, echo]));
    expect(e.instances.filter((i) => i.sourceId === bell)).toHaveLength(1);
    expect(e.errors).toEqual([]);
  });

  it('change nothing of what is seen', () => {
    const { doc, here, there } = twoSets();
    for (const [shot, gone] of [
      ['here', there],
      ['there', here],
    ] as const) {
      const whole = new SceneEvaluator(doc).evaluate(1, { forRender: true });
      const inShot = new SceneEvaluator(doc).evaluate(1, { forRender: true, shot });
      const out = new Set<string>([gone.set, gone.stones, ...(shot === 'here' ? ['Bells'] : [])]);
      const of = (id: string) => {
        const c = whole.byId.get(id)!.data.collection;
        return out.has(c) || out.has(doc.getCollection(c)!.name);
      };
      const rest = renderItems(whole, { forRender: true }).filter((i) => !of(i.ownerId));
      expect(rest.length).toBeGreaterThan(20);
      expect(seen(inShot)).toEqual(
        rest.map((i) => [i.id, i.object.id, i.mesh.positions.length, i.worldMatrix.join()]).sort(),
      );
    }
  });

  it('are read where a modifier of something that is seen reads them', () => {
    const { doc, here, there } = twoSets();
    doc.updateObject(here.tower, {
      modifiers: [
        {
          id: newId(),
          type: 'BOOLEAN',
          name: 'Cut',
          show_viewport: true,
          show_render: true,
          params: { operation: 'DIFFERENCE', object: there.tower },
        } as never,
      ],
    });
    doc.updateObject(there.tower, { location: [0.5, 0.5, 0.5] });
    const e = new SceneEvaluator(doc).evaluate(1, { forRender: true, shot: 'here' });
    expect(e.byId.get(here.tower)!.modifierErrors).toEqual([]);
    expect(e.byId.get(here.tower)!.mesh!.faces.length).toBeGreaterThan(6);
    expect(e.byId.get(there.tower)!.mesh).toBeUndefined();
  });

  it('keep what was strewn over them for the next shot that shows them, until they are deleted', () => {
    const { doc, here, there } = twoSets();
    const evaluator = new SceneEvaluator(doc);
    const at = (shot: string | null, frame = 1) =>
      evaluator.evaluate(frame, { forRender: true, shot }).instances;
    const before = distributed();
    const first = at('here');
    const other = at('there');
    expect(distributed() - before).toBe(2);
    expect(at('here')).toEqual(first);
    expect(at('there')).toEqual(other);
    // the same copies, not others like them
    expect(at('here').find((i) => i.ownerId === here.ground)).toBe(
      first.find((i) => i.ownerId === here.ground),
    );
    // the whole scene and a shot of it do not take each other's list away
    const all = at(null);
    const shot = at('there');
    expect(at(null)).toBe(all);
    expect(at('there')).toBe(shot);
    expect(distributed() - before).toBe(2);
    doc.updateObject(there.ground, { particle_systems: [] });
    expect(at('there').some((i) => i.ownerId === there.ground)).toBe(false);
    expect(distributed() - before).toBe(2);
  });
});

describe('copiedObjects', () => {
  it('follows collections and those in them, objects, names, and what copies in its turn', () => {
    const w = world();
    const { doc } = w;
    const trees = w.collection('Trees');
    const old = w.collection('Old Trees', trees);
    const leaves = w.collection('Leaves');
    const oak = w.thing('Oak', old);
    w.thing('Birch', trees);
    w.thing('Leaf', leaves);
    w.thing('Rock', ROOT_COLLECTION_ID);
    w.thing('Alone', ROOT_COLLECTION_ID);
    w.scatter(oak, { instance_type: 'COLLECTION', instance_collection: 'Leaves' });
    const hill = w.thing('Hill', ROOT_COLLECTION_ID, field());
    w.scatter(hill, { instance_type: 'COLLECTION', instance_collection: trees });
    w.scatter(hill, { instance_type: 'OBJECT', instance_object: 'Rock' });
    const by = (...ids: string[]) =>
      w.namesOf(copiedObjects(doc, doc.listObjects(), (o) => ids.includes(o.id)));
    expect(by(hill)).toEqual(['Birch', 'Leaf', 'Oak', 'Rock']);
    expect(by(oak)).toEqual(['Leaf']);
    expect(by()).toEqual([]);
    // the whole scene is not copied, a missing thing copies nothing, and two that copy each other come to an end
    const empty = (instance_collection: string) =>
      doc.addObject({ type: 'EMPTY', name: 'Copies', instance_type: 'COLLECTION', instance_collection });
    expect(by(empty(ROOT_COLLECTION_ID), empty('nothing'))).toEqual([]);
    const loop = empty(leaves);
    doc.updateObject(loop, { collection: leaves });
    expect(by(loop)).toEqual(['Copies.002', 'Leaf']);
  });

  it('knows what emitters throw about and start from, and whom a crowd is made of', () => {
    const w = world();
    const { doc } = w;
    const petals = w.collection('Petals');
    w.thing('Petal', petals);
    w.thing('Feather', ROOT_COLLECTION_ID);
    w.thing('Pillow', ROOT_COLLECTION_ID);
    w.thing('Body', ROOT_COLLECTION_ID);
    const emitter = (emitter: object) =>
      doc.addObject({
        type: 'EMPTY',
        name: 'Emitter',
        particle_systems: [
          {
            id: newId(),
            name: 'Fall',
            type: 'EMITTER',
            show_viewport: true,
            show_render: true,
            settings: { instance_type: 'NONE' },
            emitter,
          } as never,
        ],
      });
    const by = (id: string) => w.namesOf(copiedObjects(doc, doc.listObjects(), (o) => o.id === id));
    expect(by(emitter({ draw: 'OBJECTS', objects: ['Feather', 'Petals'], mesh_of: 'Pillow' }))).toEqual([
      'Feather',
      'Petal',
      'Pillow',
    ]);
    expect(by(emitter({ draw: 'SPRITES', objects: ['Feather'] }))).toEqual([]);
    const body = doc.findObjectByName?.('Body') ?? doc.listObjects().find((o) => o.name === 'Body')!;
    const crowd = doc.addObject({ type: 'EMPTY', name: 'Crowd' });
    doc.updateObject(crowd, { crowd: { kind: 'CROWD', bodies: [body.id] } as never });
    expect(by(crowd)).toEqual(['Body']);
  });
});

describe('sets made at random that copy from each other', () => {
  /** Three sets, in which everything may copy, cut or carry what belongs to another. */
  function tangle(seed: number) {
    const w = world();
    const { doc } = w;
    const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
    const pick = <T>(list: readonly T[]): T => list[next(list.length)];
    const sets = ['A', 'B', 'C'].map((n) => w.collection(n));
    const groups = [...sets];
    for (let i = 0; i < 6; i++) groups.push(w.collection(`Group ${i}`, pick(groups)));
    const things: string[] = [];
    const collections = groups.slice(3);
    // (a copied collection is meant by its id or its name)
    const ref = (id: string, name: string) => (next(2) ? id : name);
    const group = () => {
      const c = pick(collections);
      return ref(c, doc.getCollection(c)!.name);
    };
    const thing = () => {
      const o = pick(things);
      return ref(o, doc.getObject(o)!.name);
    };
    for (let i = 0; i < 16; i++) {
      const flat = next(3) === 0;
      const at: Vec3 = [next(20) - 10, next(20) - 10, next(4)];
      const id = w.thing(`Thing ${i}`, pick(groups), flat ? field() : block(), at);
      const modifiers: object[] = [];
      const modifier = (type: string, params: object) =>
        modifiers.push({ id: newId(), type, name: type, show_viewport: true, show_render: true, params });
      if (things.length) {
        const other = pick(things);
        if (next(3) === 0) doc.updateObject(id, { parent: other });
        if (next(3) === 0)
          modifier('ARRAY', {
            ...{ count: 2, use_relative_offset: false },
            ...{ use_object_offset: true, offset_object: other, end_cap: pick(things) },
          });
        if (next(3) === 0) modifier('BOOLEAN', { operation: 'UNION', object: other });
        if (next(4) === 0) modifier('SHRINKWRAP', { target: other });
      }
      if (next(4) === 0) modifier('WAVE', { height: 0.3 });
      const hidden = next(4) === 0;
      doc.updateObject(id, { modifiers: modifiers as never, hide_render: hidden, hide_viewport: hidden });
      things.push(id);
    }
    for (let i = 0; i < 9; i++) {
      const on = pick(things);
      const settings = { count: 3, seed: next(100) };
      if (i % 3 === 0) w.scatter(on, { ...settings, instance_type: 'OBJECT', instance_object: thing() });
      else if (i % 3 === 1)
        w.scatter(on, { ...settings, instance_type: 'COLLECTION', instance_collection: group() });
      else
        doc.addObject({
          ...{ type: 'EMPTY', name: `Copy ${i}`, collection: pick(groups) },
          ...{ instance_type: 'COLLECTION', instance_collection: group() },
        });
    }
    for (let i = 0; i < 3; i++)
      doc.addObject({
        ...{ type: 'EMPTY', name: `Falling ${i}`, collection: pick(groups) },
        particle_systems: [
          {
            ...{ id: newId(), name: 'Fall', type: 'EMITTER', show_viewport: true, show_render: true },
            settings: { instance_type: 'NONE' },
            emitter: {
              ...{ rate: 40, lifetime: 2, draw: i ? 'OBJECTS' : 'SPRITES', objects: [thing(), group()] },
              ...{ emit_from: 'SURFACE', mesh_of: thing(), collide: next(2) ? 'SCENE' : 'NONE' },
            },
          } as never,
        ],
      });
    doc.updateFilm({ sets });
    sets.forEach((set, i) => {
      doc.updateShotFilm(`only ${i}`, { sets: [set] });
      doc.updateShotFilm(`without ${i}`, { sets: sets.filter((c) => c !== set) });
    });
    return doc;
  }

  const shots = [0, 1, 2].flatMap((i) => [`only ${i}`, `without ${i}`]);
  const picture = (scene: EvaluatedScene) => ({
    seen: renderItems(scene, { forRender: true }).map((i) => [i.id, i.worldMatrix, i.mesh.positions]),
    sprites: scene.sprites.map((b) => ({ ...b })),
    errors: scene.errors,
  });

  it('show in every shot what they would show if everything were computed', () => {
    let copies = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const doc = tangle(seed * 7919);
      // one evaluator goes from shot to shot, as an export does
      const evaluator = new SceneEvaluator(doc);
      for (const shot of shots) {
        const opts = { forRender: true, shot };
        const got = picture(evaluator.evaluate(20, opts));
        rule.off = true;
        const want = picture(new SceneEvaluator(doc).evaluate(20, opts));
        rule.off = false;
        copies += got.seen.length;
        expect(got, `seed ${seed}, shot '${shot}'`).toEqual(want);
      }
    }
    expect(copies).toBeGreaterThan(2000);
  }, 60_000);
});
