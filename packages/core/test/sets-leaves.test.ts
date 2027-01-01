import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createEditorState, createOperatorRegistry, type OperatorContext } from '../src/operators';
import { SceneDoc } from '../src/doc/scene-doc';
import { SET_KINDS, planSet, readSet } from '../src/sets';
import { LEAF_SLOTS, dressPlant, tokenOf } from '../src/sets/leaves';
import { PROP_MOST_FACES, SET_MOST } from '../src/sets/costs';
import { SET_PROPS, buildProp } from '../src/sets/props';
import { buildRenderBuffers } from '../src/mesh/render-buffers';
import { createExportRenderDocument, renderShotPicture, shotPictureKey } from '../src';
import { blow, breezeOf } from '../src/instancing/sway';
import { thinnedCards } from '../src/render/raster';
import type { SetPlan } from '../src/sets/types';

/* Leaves of the plants of a set: pictures of twigs or brush strokes (docs/film-sets.md, "Leaves"). */

const registry = createOperatorRegistry();

function setup(toon = 0) {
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
  if (toon) run('look.set', { toon });
  const history = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([ctx.origin]),
    captureTimeout: 0,
  });
  return { doc, run, history };
}

const PLANTS = Object.keys(LEAF_SLOTS);
const plants = (p: SetPlan) => [...p.pieces, ...p.scatters].filter((q) => q.model in LEAF_SLOTS);
const TREES = { FOREST: {}, MEADOW: {}, CITY_STREET: {}, CASTLE: {} };
const SMALL = { kind: 'MEADOW', size: 36, density: 0.3, params: { farm: false } };

describe('plants with twigs', () => {
  it.each(PLANTS)('%s: the same seed gives the same plant, its leaves in the slot of its leaves', (model) => {
    const def = SET_PROPS.get(model)!;
    const params = { ...(def.schema.parse({}) as Record<string, unknown>) };
    const dressed = dressPlant(model, params, undefined, { season: 'SUMMER' })!;
    const a = buildProp(model, dressed.params);
    expect(buildProp(model, { ...dressed.params })).toEqual(a);
    const slot = a.slots.indexOf(LEAF_SLOTS[model]);
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(tokenOf(dressed.tokens[LEAF_SLOTS[model]])).toBe(LEAF_SLOTS[model]);
    // the cards have normals of the crown and their places on the picture
    expect(a.mesh.normals).toBeDefined();
    expect(a.mesh.faceMaterials?.some((m) => m === slot) ?? slot === 0).toBe(true);
    // without twigs nobody gets either
    expect(buildProp(model, params).mesh.normals).toBeUndefined();
  });

  it('keeps to the faces of each way of building, however large the tree', () => {
    for (const model of ['conifer', 'broadleaf', 'birch', 'giant', 'palm', 'bush']) {
      const { shape } = SET_PROPS.get(model)!.schema;
      const largest: Record<string, unknown> = { twigs: 'OAK' };
      for (const [name, field] of Object.entries(shape)) {
        const inner = (field as any).unwrap();
        if (inner.def.type === 'number' && !['seed', 'detail'].includes(name)) largest[name] = inner.maxValue;
      }
      const faces = ([0, 1, 2] as const).map(
        (detail) => buildProp(model, { ...largest, detail }).mesh.faces.length,
      );
      expect(faces[0], model).toBeLessThan(Math.min(20_000, PROP_MOST_FACES));
      expect(faces[1], model).toBeLessThan(3_200);
      expect(faces[2], model).toBeLessThan(450);
    }
  });
});

describe('the plan of a set', () => {
  it.each(Object.keys(TREES))('%s: nothing changes where leaves are not asked for', (kind) => {
    const plain = planSet({ kind });
    expect(plain.params).not.toHaveProperty('leaves');
    for (const p of plants(plain)) {
      expect(p.params.twigs).toBeUndefined();
      expect(Object.values(p.tokens ?? {}).some((t) => t.includes(':'))).toBe(false);
    }
    expect(planSet({ kind, leaves: 'STROKES' })).toEqual(plain);
  });

  it('gives every plant its leaves, and the finest build to a few near the cameras', () => {
    const plan = planSet({ kind: 'FOREST', variant: 'AUTUMN', leaves: 'PICTURES' });
    expect(planSet({ kind: 'FOREST', variant: 'AUTUMN', leaves: 'PICTURES' })).toEqual(plan);
    const all = plants(plan);
    expect(all.length).toBeGreaterThan(5);
    for (const p of all) {
      expect(p.params.twigs, p.key).toBeDefined();
      expect(p.tokens![LEAF_SLOTS[p.model]]).toMatch(/^\w+\|[A-Z]+:AUTUMN$/);
    }
    const near = plan.pieces.filter(
      (p) => p.model in LEAF_SLOTS && !p.params.detail && Number(p.params.height ?? 0) > 2.5,
    );
    expect(near.length).toBeGreaterThan(0);
    expect(near.length).toBeLessThanOrEqual(8);
    const eyes = plan.spots.map((s) => s.at);
    for (const p of near) {
      const d = Math.min(...eyes.map((e) => Math.hypot(e[0] - p.at[0], e[1] - p.at[1])));
      expect(d - Number(p.params.radius ?? p.params.reach ?? 1)).toBeLessThan(15);
    }
  });

  it('stays within what its kind may cost', () => {
    for (const kind of ['FOREST', 'CITY_STREET']) {
      const k = SET_KINDS[kind];
      const plan = planSet({ kind, size: k.size[1], density: 2, age: 1, leaves: 'PICTURES' });
      const seen = new Map<string, number>();
      for (const p of [...plan.pieces, ...plan.scatters])
        seen.set(p.model + JSON.stringify(p.params), buildProp(p.model, p.params).mesh.faces.length);
      const faces = [...seen.values()].reduce((a, n) => a + n, 0);
      expect(faces + plan.surfaces.reduce((a, s) => a + s.faces.length, 0)).toBeLessThan(
        SET_MOST[kind].faces,
      );
    }
  });
});

describe('the operators', () => {
  it('set.create draws pictures, a drawn look has strokes, and either can be asked for', () => {
    const { doc, run } = setup();
    const r = run('set.create', SMALL);
    const set = readSet(doc, r.collection)!;
    expect(set.info.params.leaves).toBe('PICTURES');
    const leaf = Object.entries(set.materials).find(([t]) => t.startsWith('leaf') && t.includes('|'))!;
    const m = doc.getMaterial(leaf[1])!;
    expect(m.blend_method).toBe('CLIP');
    expect(m.textures!.alpha!.image).toBeTruthy();
    // the tokens of its leaves are still in the palette it keeps
    expect(set.info.palette).toHaveProperty(tokenOf(leaf[0]));
    expect(Object.keys(set.info.palette).some((t) => t.includes('|'))).toBe(false);

    const drawn = setup(3);
    const s = readSet(drawn.doc, drawn.run('set.create', SMALL).collection)!;
    expect(s.info.params).not.toHaveProperty('leaves');
    expect(drawn.doc.listImages()).toHaveLength(0);
    const asked = drawn.run('set.create', { ...SMALL, leaves: 'PICTURES' });
    expect(readSet(drawn.doc, asked.collection)!.info.params.leaves).toBe('PICTURES');
  }, 30_000);

  it('set.update changes one way into the other and back, in one step each', () => {
    const { doc, run, history } = setup();
    const r = run('set.create', { ...SMALL, leaves: 'STROKES' });
    const before = readSet(doc, r.collection)!;
    const ids = doc.listObjects().map((o) => o.id);
    // another change leaves the strokes as they are
    run('set.update', { set: r.collection, mist: 0.4 });
    expect(readSet(doc, r.collection)!.info.params).not.toHaveProperty('leaves');
    run('set.update', { set: r.collection, leaves: 'PICTURES' });
    expect(readSet(doc, r.collection)!.info.params.leaves).toBe('PICTURES');
    expect(new Set(doc.listObjects().map((o) => o.id))).toEqual(new Set(ids));
    history.undo();
    expect(readSet(doc, r.collection)!.info.params).not.toHaveProperty('leaves');
    history.redo();
    // the season redraws the twigs, the way stays
    run('set.update', { set: r.collection, season: 'AUTUMN' });
    const turned = readSet(doc, r.collection)!;
    expect(turned.info.params.leaves).toBe('PICTURES');
    expect(Object.keys(turned.materials).some((t) => t.endsWith(':AUTUMN'))).toBe(true);
    run('set.update', {
      set: r.collection,
      leaves: 'STROKES',
      season: 'SUMMER',
      mist: before.info.params.mist,
    });
    expect(readSet(doc, r.collection)!.info.params).not.toHaveProperty('leaves');
  }, 60_000);

  it('set.prop plants a tree with twigs, of the kind that is named', () => {
    const { doc, run } = setup();
    const a = run('set.prop', { model: 'broadleaf', params: { height: 4, radius: 1.5, twigs: 'MAPLE' } });
    const slot = a.slots.find((s: { part: string }) => s.part === 'leaf');
    expect(doc.getMaterial(slot.material)!.name).toMatch(/maple/i);
    // the second one shares the pictures
    const images = doc.listImages().length;
    run('set.prop', { model: 'broadleaf', params: { height: 5, radius: 1.5, twigs: 'MAPLE' } });
    expect(doc.listImages()).toHaveLength(images);
    const b = run('set.prop', { model: 'broadleaf', leaves: 'STROKES', params: { height: 4 } });
    const plain = b.slots.find((s: { part: string }) => s.part === 'leaf');
    expect(doc.getMaterial(plain.material)!.textures?.alpha).toBeUndefined();
    // what has no leaves does not care
    run('set.prop', { model: 'barrel', leaves: 'PICTURES' });
    expect(doc.listImages()).toHaveLength(images);
  }, 30_000);

  it('ivy climbs a wall, and texture.dress leaves the twigs alone', () => {
    const { doc, run } = setup();
    const r = run('set.create', { kind: 'CASTLE', density: 0.3, leaves: 'PICTURES' });
    const d = run('set.dress', {
      ...{ set: r.collection, theme: 'IVY', where: 'ALONG', layer: 'ivy' },
      points: [[-16.55, -14], [-16.55, 3]], // prettier-ignore
    });
    expect(d.placed).toBeGreaterThan(5);
    const set = readSet(doc, r.collection)!;
    const ivy = Object.entries(set.materials).find(([t]) => t.includes('|IVY:'))!;
    const alpha = doc.getMaterial(ivy[1])!.textures!.alpha!.image;
    const dressed = run('texture.dress', { on: r.root, resolution: 256, replace: true });
    expect(dressed.had_pictures).toContain(doc.getMaterial(ivy[1])!.name);
    expect(doc.getMaterial(ivy[1])!.textures!.alpha!.image).toBe(alpha);
  }, 60_000);

  it('keeps the leaves of a set at another hour', () => {
    const { doc, run } = setup();
    const r = run('set.create', { ...SMALL, kind: 'FOREST', params: {}, variant: 'PINE' });
    run('set.time_of_day', { set: r.collection, time: 'NIGHT' });
    const set = readSet(doc, r.collection)!;
    expect(set.info.params.leaves).toBe('PICTURES');
    expect(Object.keys(set.materials).some((t) => t.includes('|FIR:'))).toBe(true);
  }, 60_000);
});

describe('crowns from afar', () => {
  const crown = () =>
    buildRenderBuffers(buildProp('broadleaf', { height: 9, radius: 4, crown: 0.3, twigs: 'OAK' }).mesh);

  it('small images draw fewer, larger cards that still show their own leaves', () => {
    const rb = crown();
    const thin = thinnedCards(rb, 32);
    expect(thin.indices.length).toBeLessThan(rb.indices.length * 0.5);
    expect(thinnedCards(rb, 256)).toBe(rb);
    expect(thin.uvs).toBe(rb.uvs);
    // together they cover about as much as all of them did
    const area = (b: typeof rb) => {
      let sum = 0;
      for (let t = 0; t < b.indices.length; t += 3) {
        const [p, q, r] = [0, 1, 2].map((k) =>
          b.positions.subarray(b.indices[t + k] * 3, b.indices[t + k] * 3 + 3),
        );
        const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        const v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
        sum +=
          Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
      }
      return sum;
    };
    expect(area(thin) / area(rb)).toBeGreaterThan(0.75);
    expect(area(thin) / area(rb)).toBeLessThan(1.25);
  });
});

describe('leaves in the wind', () => {
  const air = { strength: 0.5, yaw: 0.4, seconds: 1.25 };
  const points = () => Float64Array.from([5, 7, 1, 5.3, 7.2, 1, 7, 8, 6, 7, 8, 6, 4, 6, 11]);
  const tips = Float32Array.from([0, 0, 0, 1, 1]);

  it('the foot stands, what is higher goes further, a leaf more than its wood, each moment is its own', () => {
    const rest = points();
    const a = points();
    blow(a, [5, 7, 1], tips, air);
    const gone = (p: Float64Array, i: number) =>
      Math.hypot(...[0, 1, 2].map((k) => p[i * 3 + k] - rest[i * 3 + k]));
    expect(gone(a, 0)).toBe(0);
    expect(gone(a, 1)).toBeLessThan(1e-3);
    expect(gone(a, 2)).toBeGreaterThan(0);
    expect(gone(a, 3)).not.toBeCloseTo(gone(a, 2), 4);
    for (let i = 0; i < 5; i++) expect(gone(a, i)).toBeLessThan(0.4);
    const b = points();
    blow(b, [5, 7, 1], tips, air);
    expect(b).toEqual(a);
    const later = points();
    blow(later, [5, 7, 1], tips, { ...air, seconds: 1.3 });
    expect(later).not.toEqual(a);
  });

  it('a shot is another picture at each frame while there is wind, and the same in still air', () => {
    const { doc, run } = setup();
    const r = run('set.create', { kind: 'CITY_STREET', density: 0.5, wind: 0.4, leaves: 'PICTURES' });
    // (neither moving grain nor clouds)
    run('look.set', { grain: 0 });
    doc.updateWorld({ clouds: null });
    const root = doc.getObject(r.root)!;
    const trees = doc.listObjects().filter((o) => o.custom_props.sway !== undefined && o.parent === root.id);
    expect(trees.length).toBeGreaterThan(2);
    const item = (o: (typeof trees)[number]) => ({ mesh: doc.getMesh(o.data!)!, instance: false, data: o });
    expect(breezeOf(item(trees[0]), root.custom_props, 2)).toMatchObject({ strength: 0.4, seconds: 2 });
    expect(breezeOf(item(trees[0]), { ...root.custom_props, wind: 0 }, 2)).toBeNull();
    const camera = r.camera_spots[0].camera;
    const shot = { id: 's', name: 's', camera, frame_start: 1, frame_end: 9, duration: 9 };
    const keys = () => {
      const entry = createExportRenderDocument(doc);
      return [1, 4].map(
        (f) => shotPictureKey(entry, shot as never, f, { width: 64, height: 36 } as never).key,
      );
    };
    const [a, b] = keys();
    expect(a).not.toBe(b);
    run('set.update', { set: r.collection, wind: 0 });
    const [c, d] = keys();
    expect(c).toBe(d);
  }, 60_000);

  it('a picture after others is the one a fresh start gives: nothing kept of the shade shows', () => {
    const { doc, run } = setup();
    const r = run('set.create', { kind: 'MEADOW', density: 0.3, wind: 0.6, leaves: 'PICTURES' });
    const shot = { id: 's', name: 's', camera: r.camera_spots[1].camera, frame_start: 1, frame_end: 9 };
    const opts = { width: 96, height: 54, quality: 'draft' };
    const film = (of: SceneDoc) => {
      const entry = createExportRenderDocument(of);
      return (f: number) =>
        Buffer.from(renderShotPicture(entry, { ...shot, duration: 9 } as never, f, opts as never).data);
    };
    const running = film(doc);
    const first = running(2);
    const later = running(6);
    const fresh = film(SceneDoc.fromUpdate(doc.encodeState()))(6);
    // (swaying grass may round one step of 255 another way, whatever the trees are made of)
    expect(Math.max(...later.map((v, i) => Math.abs(v - fresh[i])))).toBeLessThanOrEqual(1);
    expect(later.equals(first)).toBe(false);
    // and a drawn look draws pictures of leaves too, when it is asked to
    run('look.set', { toon: 3, outline: 1 });
    expect(film(doc)(6).equals(later)).toBe(false);
  }, 120_000);
});
