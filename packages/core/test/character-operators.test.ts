import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { CHARACTER_PART_PROP, characterParts, requireCharacter } from '../src/character/character';
import { FILM_CHARACTER_PROP, DESK_PROPS } from '../src/desk/props';
import { blueprintOf } from '../src/desk/characters/kinds';
import { requireActor } from '../src/desk/characters/rig';
import { SceneDoc } from '../src/doc/scene-doc';
import { FrameState } from '../src/eval/frame-state';
import { SceneEvaluator } from '../src/eval/evaluate';
import type { Vec3 } from '../src/math/types';
import { createEditorState, createOperatorRegistry, type OperatorContext } from '../src/operators';
import { estimateOperator } from '../src/operators/memory';

/*
 * The operators of film characters: what they make, change and refuse, one undo step each, and that
 * the operators of the desk treat a character as the actor it is.
 */

vi.setConfig({ testTimeout: 60_000 });

function scene() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const reports: string[] = [];
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: (level, message) => void reports.push(`${level}: ${message}`),
  };
  const run = (id: string, p: unknown = {}): any => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  const create = (p: Record<string, unknown> = {}) =>
    run('character.create', { detail: 0, location: [0, 0, 0], ...p });
  const undo = () =>
    new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set([doc.origin]), captureTimeout: 0 });
  return { doc, ctx, reports, run, create, undo };
}

const place = (doc: SceneDoc, id: string, bone: string, frame: number): Vec3 => {
  const m = new FrameState(doc, frame).boneMatrix(id, bone)!.matrix;
  return [m[12], m[13], m[14]];
};
const far = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const channels = (doc: SceneDoc, id: string) =>
  JSON.stringify(
    doc.listFCurves(id).map((c) => [c.path, c.index, c.keyframes.map((k) => [k.frame, k.value])]),
  );

describe('character.create', () => {
  it('makes one actor with bound parts, in one undo step', () => {
    const { doc, create, undo } = scene();
    const u = undo();
    const r = create({ preset: 'mila', location: [1, 2, 0], facing_deg: 90, name: 'Mila B' });
    expect(u.undoStack).toHaveLength(1);
    expect(r).toMatchObject({ name: 'Mila B', kind: 'child', location: [1, 2, 0] });
    const o = doc.getObject(r.character)!;
    expect(o.type).toBe('ARMATURE');
    expect(o.rotation_euler[2]).toBeCloseTo(Math.PI / 2, 9);
    expect(o.custom_props![DESK_PROPS.role]).toBe('actor');
    const parts = characterParts(doc, r.character);
    expect([...parts.keys()].sort()).toEqual(r.parts.map((p: { part: string }) => p.part).sort());
    for (const id of parts.values()) {
      const p = doc.getObject(id)!;
      expect(p.custom_props![DESK_PROPS.actor]).toBe(r.character);
      expect(p.modifiers[0]).toMatchObject({ type: 'ARMATURE', params: { object: r.character } });
      expect(p.material_slots.every((m) => !!m && !!doc.getMaterial(m))).toBe(true);
    }
    u.undo();
    expect(doc.listObjects()).toHaveLength(0);
  });

  it('is as tall as asked and stands on the ground', () => {
    const { doc, create } = scene();
    const r = create({ height: 1.4, hair: { style: 'none' } });
    let [lo, hi] = [Infinity, -Infinity];
    for (const it of new SceneEvaluator(doc).evaluate(1).objects) {
      if (it.type !== 'MESH' || !it.mesh) continue;
      for (let v = 2; v < it.mesh.positions.length; v += 3) {
        lo = Math.min(lo, it.mesh.positions[v]);
        hi = Math.max(hi, it.mesh.positions[v]);
      }
    }
    expect(r.height_m).toBe(1.4);
    expect(hi).toBeGreaterThan(1.37);
    expect(hi).toBeLessThan(1.42);
    expect(Math.abs(lo)).toBeLessThan(0.006);
  });

  it('refuses what does not go together and says what to do', () => {
    const { doc, run, create } = scene();
    expect(() => create({ clothes: [{ item: 'tshirt' }, { item: 'tank' }] })).toThrow(/tshirt|tank|top/i);
    expect(() => create({ preset: 'nobody' })).toThrow(/ben/);
    expect(() => create({ age: 4 })).toThrow(/unknown parameter 'age'/);
    expect(() => create({ build: { heads: 1 } })).toThrow(/heads/);
    expect(doc.listObjects()).toHaveLength(0);
    const m = run('desk.actor_add', { kind: 'dog', location: [0, 0, 0] });
    expect(() => run('character.dress', { actor: m.actor, preset: 'ben' })).toThrow(/bones of a person/);
    const a = run('desk.actor_add', { kind: 'man', location: [0, 0, 0] });
    expect(() => run('character.update', { character: a.actor, skin: '#ffffff' })).toThrow(
      /character\.dress/,
    );
  });
});

describe('character.update', () => {
  it('changes a colour and leaves the ids, the meshes and the keys alone', () => {
    const { doc, run, create, undo } = scene();
    const r = create({ preset: 'ben', detail: 0 });
    run('desk.actor_move', { actor: r.character, points: [[0, -3, 0]], frame_start: 1 });
    const ids = [...characterParts(doc, r.character)];
    const data = ids.map(([, id]) => doc.getObject(id)!.data);
    const keys = channels(doc, r.character);
    const u = undo();
    run('character.update', { character: r.name, hair: { color: '#101010' } });
    expect(u.undoStack).toHaveLength(1);
    expect([...characterParts(doc, r.character)]).toEqual(ids);
    expect(ids.map(([, id]) => doc.getObject(id)!.data)).toEqual(data);
    expect(channels(doc, r.character)).toBe(keys);
    expect(requireCharacter(doc, r.character).spec.hair).toMatchObject({ color: '#101010' });
    u.undo();
    expect(requireCharacter(doc, r.character).spec.hair?.color).not.toBe('#101010');
  });

  it('changes clothes: what is taken off goes, what is put on comes', () => {
    const { doc, run, create } = scene();
    const r = create({ clothes: [{ item: 'tshirt' }, { item: 'trousers' }, { item: 'sneakers' }] });
    const before = characterParts(doc, r.character);
    run('character.update', {
      character: r.character,
      clothes: [{ item: 'tshirt', color: '#00aa00' }, { item: 'shorts' }],
    });
    const after = characterParts(doc, r.character);
    expect([...after.keys()]).toEqual(expect.arrayContaining(['T-shirt', 'Shorts']));
    expect(after.has('Trousers') || after.has('Sneakers')).toBe(false);
    expect(after.get('T-shirt')).toBe(before.get('T-shirt'));
    expect(after.get('Body')).toBe(before.get('Body'));
    expect(doc.getObject(before.get('Trousers')!)).toBeNull();
  });

  it('keeps what a hand changed on a material', () => {
    const { doc, run, create } = scene();
    const r = create({ preset: 'ben' });
    const shirt = doc.getObject(characterParts(doc, r.character).get('T-shirt')!)!.material_slots[0]!;
    doc.updateMaterial(shirt, { roughness: 0.123 });
    run('character.update', { character: r.character, eyes: { color: '#445566' } });
    expect(doc.getMaterial(shirt)!.roughness).toBe(0.123);
  });

  it('keeps the feet on the ground when the legs change', () => {
    const { doc, run, create } = scene();
    const r = create({ pose: 'sit' });
    run('desk.actor_pose', { actor: r.character, pose: 'sit', frame: 10 });
    const low = () =>
      Math.min(place(doc, r.character, 'foot.L', 10)[2], place(doc, r.character, 'foot.R', 10)[2]);
    const a = low();
    run('character.update', { character: r.character, build: { legs: -1 } });
    expect(Math.abs(low() - a)).toBeLessThan(0.02);
  });

  it('refuses to change nothing', () => {
    const { run, create } = scene();
    const r = create();
    expect(() => run('character.update', { character: r.character })).toThrow(/Nothing to change/);
  });
});

describe('character.dress', () => {
  it('casts a mannequin: ids, keys, steps, looks and holds stay', () => {
    const { doc, run, undo } = scene();
    const a = run('desk.actor_add', { kind: 'woman', location: [0, 0, 0], name: 'Lead' });
    const aim = run('desk.actor_add', { kind: 'man', location: [3, -2, 0] });
    const cup = run('mesh.primitive_cylinder_add', {
      radius: 0.03,
      depth: 0.12,
      location: [-0.4, -0.4, 0.9],
    });
    const cupId = cup?.object ?? doc.listObjects().find((o) => /Cylinder/.test(o.name))!.id;
    run('desk.actor_move', { actor: a.actor, points: [[0, -4, 0]], frame_start: 20 });
    run('desk.actor_look_at', { actor: a.actor, target: aim.actor, frame: 5 });
    run('desk.actor_hold', { actor: a.actor, prop: cupId, frame: 10, release_frame: 60 });
    const keys = () =>
      doc
        .listFCurves(a.actor)
        .filter((c) => !/Hold /.test(c.path))
        .map((c) => [c.path, c.index, c.keyframes.length]);
    const before = keys();
    const steps = [25, 40, 55].map((f) => place(doc, a.actor, 'foot.L', f));
    const u = undo();
    const r = run('character.dress', { actor: 'Lead', preset: 'amara', detail: 0 });
    expect(u.undoStack).toHaveLength(1);
    expect(r).toMatchObject({ character: a.actor, name: 'Lead', kind: 'woman' });
    expect(keys()).toEqual(before);
    [25, 40, 55].forEach((f, i) =>
      expect(far(place(doc, a.actor, 'foot.L', f), steps[i]), `frame ${f}`).toBeLessThan(0.03),
    );
    // the mannequin's parts are gone, the character's have come
    const kids = doc.childIds(a.actor).map((id) => doc.getObject(id)!);
    expect(kids.filter((o) => o.type === 'MESH').every((o) => !!o.custom_props?.[CHARACTER_PART_PROP])).toBe(
      true,
    );
    // the hand is closed round the cup while it is held, and open again after
    const bend = (f: number) => {
      const p = [1, 3].map((i) => new FrameState(doc, f).boneMatrix(a.actor, `middle.${i}.R`)!.matrix);
      return Math.acos(Math.min(1, p[0][4] * p[1][4] + p[0][5] * p[1][5] + p[0][6] * p[1][6]));
    };
    expect(bend(30)).toBeGreaterThan(bend(80) + 0.3);
    u.undo();
    expect(doc.getObject(a.actor)!.custom_props![FILM_CHARACTER_PROP]).toBeUndefined();
  });

  it('turns one character into another and says when its steps no longer fit', () => {
    const { run, create } = scene();
    const r = create({ kind: 'adult' });
    run('desk.actor_move', { actor: r.character, points: [[0, -4, 0]], frame_start: 1 });
    const d = run('character.dress', { actor: r.character, preset: 'mila', detail: 0 });
    expect(d.character).toBe(r.character);
    expect(d.kind).toBe('child');
    expect(d.height_m).toBeLessThan(1.4);
    expect(d.warnings.join(' ')).toMatch(/desk\.actor_move/);
  });
});

describe('a character on the desk', () => {
  it('has only the bones of the desk and the fingers keyed, never the helpers', () => {
    const { doc, run, create } = scene();
    const r = create();
    run('desk.actor_pose', { actor: r.character, pose: 'crouch', frame: 10, hold_frames: 5 });
    run('desk.actor_move', { actor: r.character, points: [[0, -3, 0]], frame_start: 30 });
    const keyed = new Set(
      doc.listFCurves(r.character).flatMap((c) => /pose\.bones\["([^"]+)"\]/.exec(c.path)?.[1] ?? []),
    );
    const bones = new Set(blueprintOf(requireActor(doc, r.character)).bones.map((b) => b.name));
    expect(keyed.size).toBeGreaterThan(20);
    for (const b of keyed) expect(bones.has(b), b).toBe(true);
    for (const h of ['elbow.L', 'knee.R', 'deltoid.L', 'buttock.R'])
      expect(doc.getObject(r.character)!.pose.bones[h].constraints![0]).toMatchObject({
        type: 'COPY_ROTATION',
        influence: 0.5,
        target: r.character,
      });
  });

  it('goes into a set as one thing: its parts go along, what else hangs on it stays', () => {
    const t = scene();
    const who = t.create({ name: 'Double', preset: 'grandpa' });
    const bag = t.run('object.empty_add', {}).object;
    t.doc.updateObject(bag, { parent: who.character });
    const before = t.doc.getObject(bag)!.collection;
    const set = t.doc.addCollection({ name: 'Set' });
    t.run('object.select', { objects: ['Double'] });
    const r = t.run('object.move_to_collection', { collection: 'Set' });
    expect(r).toEqual({ collection: set, moved: who.parts.length + 1 });
    for (const id of [who.character, ...who.parts.map((p: { id: string }) => p.id)])
      expect(t.doc.getObject(id)!.collection).toBe(set);
    expect(t.doc.getObject(bag)!.collection).toBe(before);
  });

  it('copied or deleted by its armature, its body and clothes go along', () => {
    const { doc, ctx, run, create } = scene();
    const r = create({ name: 'Twin' });
    const bag = run('object.empty_add', {}).object;
    doc.updateObject(bag, { parent: r.character });
    const needs = () => estimateOperator('object.duplicate', ctx, { linked: false, offset: [0, 0, 0] })!;
    run('object.select', { objects: [r.character, ...r.parts.map((p: { id: string }) => p.id)] });
    const whole = needs();
    run('object.select', { objects: ['Twin'] });
    // what goes along is counted before it is copied
    expect(needs()).toEqual(whole);
    expect(whole.bytes).toBeGreaterThan(5e6);
    expect(run('object.duplicate').objects).toHaveLength(r.parts.length + 1);
    const copy = doc.listObjects().find((o) => o.type === 'ARMATURE' && o.id !== r.character)!;
    expect(characterParts(doc, copy.id).size).toBe(r.parts.length);
    run('object.select', { objects: ['Twin'] });
    expect(run('object.delete')).toEqual({ deleted: r.parts.length + 1 });
    expect(doc.getObject(bag)).toBeDefined();
    expect(characterParts(doc, copy.id).size).toBe(r.parts.length);
  });

  it('copied, the copy follows itself', () => {
    const { doc, run, create } = scene();
    const r = create({ clothes: [] });
    for (const id of doc.childIds(r.character)) run('object.select', { objects: [id], extend: true });
    run('object.duplicate');
    const copy = doc.listObjects().find((o) => o.type === 'ARMATURE' && o.id !== r.character)!;
    expect(copy).toBeDefined();
    for (const id of characterParts(doc, copy.id).values()) {
      const p = doc.getObject(id)!;
      expect(p.custom_props![DESK_PROPS.actor]).toBe(copy.id);
      expect(p.modifiers[0].params.object).toBe(copy.id);
    }
    expect(copy.pose.bones['elbow.L'].constraints![0].target).toBe(copy.id);
    run('character.update', { character: copy.id, skin: '#223344' });
    expect(requireCharacter(doc, r.character).spec.skin).not.toBe('#223344');
  });
});

describe('character.hands', () => {
  it('keys the fingers of one hand only', () => {
    const { doc, run, create } = scene();
    const r = create();
    const h = run('character.hands', { character: r.character, shape: 'fist', side: 'left', frame: 20 });
    expect(h.frames).toEqual([15, 20]);
    const bones = new Set(doc.listFCurves(r.character).map((c) => /"([^"]+)"/.exec(c.path)![1]));
    expect(bones.size).toBe(15);
    expect([...bones].every((b) => b.endsWith('.L'))).toBe(true);
    expect(
      far(place(doc, r.character, 'index.3.L', 20), place(doc, r.character, 'index.3.L', 10)),
    ).toBeGreaterThan(0.02);
  });

  it('says that a hand that holds something stays closed', () => {
    const { doc, run, create, reports } = scene();
    const r = create();
    run('mesh.primitive_cylinder_add', { radius: 0.02, depth: 0.3, location: [-0.4, -0.4, 0.9] });
    const prop = doc.listObjects().find((o) => /Cylinder/.test(o.name))!.id;
    run('desk.actor_hold', { actor: r.character, prop, frame: 10 });
    const h = run('character.hands', { character: r.character, shape: 'open', side: 'right', frame: 20 });
    expect(h.warnings[0]).toMatch(/stay closed/);
    expect(reports.some((x) => /stay closed/.test(x))).toBe(true);
    expect(
      run('character.hands', { character: r.character, shape: 'open', side: 'left' }).warnings,
    ).toBeUndefined();
  });
});

describe('character.describe', () => {
  it('lists who there is, and one in full', () => {
    const { run, create, doc } = scene();
    const r = create({ preset: 'tom', build: { legs: 0.2 } });
    const m = run('desk.actor_add', { kind: 'man', location: [2, 0, 0] });
    const all = run('character.describe');
    expect(all.characters.map((c: { character: string }) => c.character)).toEqual([r.character]);
    expect(all.mannequins.map((c: { actor: string }) => c.actor)).toEqual([m.actor]);
    expect(all.presets.length).toBeGreaterThanOrEqual(8);
    const part = doc.childIds(r.character)[0];
    const one = run('character.describe', { character: part });
    expect(one).toMatchObject({ character: r.character, spec: { build: { legs: 0.2 } } });
    expect(one.resolved.build.fingers).toBe(4);
    expect(one.bones).toContain('thumb.3.R');
    // what it describes makes the same character again
    const again = create({ ...one.spec, name: 'Again' });
    expect(again.vertices).toBe(one.parts.reduce((a: number, p: { vertices: number }) => a + p.vertices, 0));
  });
});
