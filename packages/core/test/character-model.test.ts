import { beforeAll, describe, expect, it } from 'vitest';
import { faceEvents } from '../src/character/face-curves';
import { modelFigures, modelOf } from '../src/character/model';
import { shapeName } from '../src/character/model-face';
import { readModelRecord } from '../src/character/model-record';
import { readCharacterSpec } from '../src/character/spec';
import { characterParts } from '../src/character/parts';
import { createConstraint } from '../src/constraints/catalogue';
import { SceneDoc } from '../src/doc/scene-doc';
import { SceneEvaluator } from '../src/eval/evaluate';
import { exportScene } from '../src/io';
import { importGLTF } from '../src/io/gltf-import';
import type { Vec3 } from '../src/math/types';
import { transformPoint3 } from '../src/math/vec3';
import { createMesh } from '../src/mesh/types';
import { scene } from './character-fixture';
import { apartOf, foreignFigure, SHAPES, type ForeignOptions } from './model-fixture';
import { habitOf } from '../src/desk/characters/habit';
import { requireActor } from '../src/desk/characters/rig';

/*
 * Figures from other programs as characters of the film. What they do is compared with what the figure
 * does they were made from (model-fixture.ts).
 */

type Made = ReturnType<typeof foreignFigure>;

/** Both figures in documents of their own, for a test to do with them what it likes. */
function pair(f: Made) {
  const own = scene(SceneDoc.fromUpdate(f.own.doc.encodeState()));
  const there = scene(SceneDoc.fromUpdate(f.there.doc.encodeState()));
  return { own, there };
}

function partOf(s: ReturnType<typeof scene>, id: string, f: Made, part: string) {
  const name = `Figure ${part}`;
  for (const p of characterParts(s.doc, id).values()) if (s.doc.getObject(p)!.name === name) return p;
  throw new Error(`no part ${part}, ${f.figure}`);
}

describe('a figure from another program', () => {
  let f: Made;
  beforeAll(() => {
    f = foreignFigure();
  });

  /** Both figures, the foreign one made a character. */
  const both = (p: Record<string, unknown> = {}) => {
    const { own, there } = pair(f);
    const made = there.run('character.from_model', {
      model: 'Figure',
      location: [0, 0, 0],
      facing_deg: 0,
      ...p,
    });
    const id: string = made.character;
    const apart = (part: string, frame = 1, every = false) =>
      apartOf(
        { doc: own.doc, id: f.ownParts.find((x) => x.part === part)!.id },
        { doc: there.doc, id: partOf(there, id, f, part) },
        frame,
        every,
      );
    const run = (op: string, of: (who: string) => Record<string, unknown>) => {
      own.run(op, of(f.ownId));
      there.run(op, of(id));
    };
    return { own, there, made, id, apart, run };
  };

  it('has the joints and the height of the figure it is', () => {
    const { own, there, made, id } = both();
    const joints = (s: ReturnType<typeof scene>, who: string) =>
      new Map(s.doc.getArmature(s.doc.getObject(who)!.data!)!.bones.map((b) => [b.name, b.head]));
    const a = joints(own, f.ownId);
    const b = joints(there, id);
    for (const bone of [
      'hips',
      'neck',
      'head',
      'upper_arm.L',
      'forearm.R',
      'hand.L',
      'shin.R',
      'foot.L',
      'eye.R',
    ])
      for (let c = 0; c < 3; c++) expect(b.get(bone)![c], bone).toBeCloseTo(a.get(bone)![c], 2);
    expect(made.kind).toBe('child');
    // (its hair stands a little over the crown)
    expect(made.height_m).toBeGreaterThan(1.19);
    expect(made.height_m).toBeLessThan(1.25);
    expect(made.model).toBe('Figure');
    expect(made.wears).toBeUndefined();
  });

  it('stands, sits and folds its arms as that one does', () => {
    const { apart, run } = both();
    for (const pose of ['sit', 'arms_crossed', 'wave']) {
      run('desk.actor_pose', (actor) => ({ actor, pose }));
      for (const part of ['Head', 'Eyes', 'Hair', 'Shorts', 'Sneakers']) {
        const d = apart(part);
        expect(d.most, `${pose}, ${part}`).toBeLessThan(0.002);
      }
      // the arms lie as thick as they were measured
      expect(apart('Body').mid, pose).toBeLessThan(0.015);
    }
  });

  it('has the manner of its kind, or one of its own', () => {
    const { there, id } = both({ habit: { walk: 'proud', amount: 1.2 } });
    const habit = () => habitOf(requireActor(there.doc, id));
    expect(habit().walk).toEqual({ proud: 1.2 });
    there.run('character.update', { character: id, habit: { walk: ['sad', 'limp'] } });
    expect(Object.keys(habit().walk).sort()).toEqual(['limp', 'sad']);
    expect(there.run('character.describe', { character: id }).model).toBe('Figure');
    expect(() => there.run('character.update', { character: id, habit: { walk: 'old' }, skin: '#aa7755' })).toThrow(); // prettier-ignore
    const child = both();
    expect(habitOf(requireActor(child.there.doc, child.id)).walk).toEqual({ child: 0.6 });
  });

  it('walks as that one does', () => {
    // (the same name: no two people step quite alike)
    const { apart, run } = both({ name: 'Own' });
    const from = apart('Sneakers', 1);
    expect(from.most).toBeLessThan(0.002);
    run('desk.actor_move', (actor) => ({
      actor,
      points: [
        [0, 0, 0],
        [0, -4, 0],
      ],
      frame_start: 10,
    }));
    // (how tall a model is is measured with its hair, so it takes slightly longer steps)
    for (const frame of [20, 31, 44])
      expect(apart('Sneakers', frame).most, `frame ${frame}`).toBeLessThan(0.05);
  });

  it('smiles, is afraid and blinks with its blend shapes', () => {
    const { apart, run, made } = both();
    expect(made.face.acts).toEqual(
      expect.arrayContaining(['smile', 'blink', 'jawOpen', 'browSad', 'eyesX', 'mouthO']),
    );
    expect(made.face.lacks).toEqual(expect.arrayContaining(['tongueOut', 'puff']));
    run('character.expression', (character) => ({
      character,
      expression: 'joy',
      frame: 20,
      in: 0,
      hold: 10,
      out: 2,
    }));
    run('character.expression', (character) => ({
      character,
      expression: 'surprise',
      frame: 60,
      in: 0,
      hold: 10,
      out: 2,
    }));
    run('character.face_key', (character) => ({
      character,
      controls: { blink: 1 },
      frame: 100,
      blend_frames: 5,
    }));
    // (a jaw that turns and a shape that moves straight are not quite the same)
    for (const frame of [25, 65])
      expect(apart('Head', frame, true).most, `frame ${frame}`).toBeLessThan(0.01);
    expect(apart('Head', 100, true).max).toBeLessThan(0.002);
    for (const frame of [25, 65, 100]) expect(apart('Eyes', frame).most).toBeLessThan(0.001);
  });

  it('does move its face in that', () => {
    const { there, id, own } = both();
    there.run('character.face_key', { character: id, controls: { blink: 1 }, frame: 100, blend_frames: 5 });
    const a = { doc: own.doc, id: f.ownParts.find((x) => x.part === 'Head')!.id };
    const b = { doc: there.doc, id: partOf(there, id, f, 'Head') };
    expect(apartOf(a, b, 90, true).max).toBeLessThan(0.001);
    expect(apartOf(a, b, 100, true).max).toBeGreaterThan(0.006);
  });

  it('turns its eyes to what it looks at, and idles', () => {
    const { apart, run, there, id } = both();
    run('character.look_at', (character) => ({ character, point: [1, -2, 1.4], from: 10 }));
    expect(apart('Eyes', 30).most).toBeLessThan(0.002);
    const r = there.run('character.idle', { character: id, from: 40, to: 200 });
    expect(r.curves ?? 1).toBeGreaterThan(0);
    expect(faceEvents(there.doc.getObject(id))).toHaveLength(2);
    // nothing is written for channels this face does not have
    const bones = new Set(there.doc.getArmature(there.doc.getObject(id)!.data!)!.bones.map((b) => b.name));
    for (const c of there.doc.listFCurves(id)) {
      const bone = /^pose\.bones\["(.+?)"\]/.exec(c.path)?.[1];
      if (bone) expect(bones.has(bone), c.path).toBe(true);
    }
  });

  it('keeps the bones of its hair, which swing', () => {
    const { made, there, id } = both();
    expect(made.own_bones).toEqual(
      expect.arrayContaining(['mixamorig:hair_pony.1', 'mixamorig:hair_pony.4']),
    );
    expect(made.swings.some((n: string) => /pony/.test(n))).toBe(true);
    there.run('desk.actor_move', {
      actor: id,
      points: [
        [0, 0, 0],
        [0, -4, 0],
      ],
      frame_start: 10,
    });
    expect(there.run('anim.follow_through', { object: id }).curves ?? 1).toBeGreaterThan(0);
  });

  it('stands where the model stood, facing where it faced', () => {
    const { there } = pair(f);
    const made = there.run('character.from_model', { model: 'Figure Head', name: 'Ana' });
    const o = there.doc.getObject(made.character)!;
    expect(o.name).toBe('Ana');
    expect(o.location[0]).toBeCloseTo(3, 2);
    expect(o.location[1]).toBeCloseTo(2, 2);
    expect(Math.abs(o.rotation_euler[2])).toBeCloseTo(Math.PI, 3);
    expect(o.scale).toEqual([1, 1, 1]);
  });

  it('keeps what hangs on it in its place, on the bones that took those of the model', () => {
    const { there } = pair(f);
    const { doc } = there;
    const hand = { parent: f.figure, parent_type: 'BONE' as const, parent_bone: f.names('hand.R') };
    // (the model is in centimetres) a mesh moves as the hand does: what hangs beside it has to stay there
    const at: Vec3 = [4, 6, 3];
    const ring = createMesh({ positions: [...at, 5, 6, 3, 4, 7, 3], faces: [[0, 1, 2]] });
    doc.addObject({ type: 'MESH', name: 'Ring', data: doc.addMesh('Ring', ring), ...hand });
    const light = () => doc.addLight({ type: 'POINT', energy: 10 });
    const lamp = doc.addObject({ type: 'LIGHT', name: 'Lamp', data: light(), location: at, ...hand });
    const fly = doc.addObject({ type: 'LIGHT', name: 'Fly', data: light(), location: at, ...hand });
    there.run('anim.keyframes_insert_many', {
      target_type: 'object',
      target: fly,
      path: 'location',
      index: 2,
      frames: [1, 20, 40],
      values: [3, 3, 13],
      interpolation: 'LINEAR',
    });
    const glow = doc.addObject({
      type: 'LIGHT',
      name: 'Glow',
      data: light(),
      location: [0, 0, 250],
      parent: f.figure,
    });
    const end = doc.addObject({ type: 'EMPTY', name: 'Hand End', ...hand });
    const aim = doc.addObject({ type: 'EMPTY', name: 'Aim', ...hand });
    const bow = doc.addObject({ type: 'EMPTY', name: 'Bow' });
    const to = (target: string, subtarget: string) => ({
      ...createConstraint('TRACK_TO'),
      target,
      subtarget,
    });
    doc.updateObject(bow, { constraints: [to(aim, ''), to(f.figure, hand.parent_bone)] });
    const made = there.run('character.from_model', { model: 'Figure', location: [0, 0, 0], facing_deg: 0 });
    there.run('desk.actor_pose', { actor: made.character, pose: 'wave' });
    const now = (frame: number) => new SceneEvaluator(doc).evaluate(frame, { forRender: true });
    const where = (scene: ReturnType<typeof now>, id: string) => {
      const w = scene.byId.get(id)!.worldMatrix;
      return [w[12], w[13], w[14]];
    };
    const here = now(20);
    const ringNow = here.byId.get(doc.resolveObject('Ring')!.id)!;
    const spot = transformPoint3(ringNow.worldMatrix, ringNow.mesh!.positions.slice(0, 3) as unknown as Vec3);
    for (const id of [lamp, fly])
      where(here, id).forEach((x, c) => expect(x, doc.getObject(id)!.name).toBeCloseTo(spot[c], 3));
    // ten centimetres further along its own axis
    const later = where(now(40), fly);
    expect(Math.hypot(...later.map((x, c) => x - spot[c]))).toBeCloseTo(0.1, 2);
    expect(where(here, glow)[2]).toBeCloseTo(2.5, 1);
    expect(doc.getObject(lamp)).toMatchObject({ parent: made.character, parent_bone: 'hand.R' });
    expect(doc.getObject(end)).toBeNull();
    expect(doc.getObject(aim)).not.toBeNull();
    expect(doc.getObject(bow)!.constraints.map((c) => c.subtarget)).toEqual(['', 'hand.R']);
  });

  it('can be made as tall as it should be', () => {
    const { there } = pair(f);
    const made = there.run('character.from_model', { model: 'Figure', height: 1.6, kind: 'woman' });
    expect(made.height_m).toBeCloseTo(1.6, 2);
    expect(made.kind).toBe('woman');
  });

  it('takes the place of an actor, whose walk, looks and holds stay', () => {
    const { there } = pair(f);
    const actor = there.run('desk.actor_add', { kind: 'child', name: 'Kid', location: [1, 0, 0] });
    const id: string = actor.id ?? actor.actor ?? there.doc.resolveObject('Kid')!.id;
    there.run('desk.actor_move', {
      actor: id,
      points: [
        [1, 0, 0],
        [1, -3, 0],
      ],
      frame_start: 10,
    });
    const curves = there.doc.listFCurves(id).length;
    expect(curves).toBeGreaterThan(10);
    const made = there.run('character.from_model', { model: 'Figure', actor: 'Kid' });
    expect(made.character).toBe(id);
    expect(made.name).toBe('Kid');
    expect(there.doc.listFCurves(id).length).toBe(curves);
    expect(there.doc.getObject(f.figure)).toBeNull();
    expect([...characterParts(there.doc, id).keys()].sort()).toEqual(
      [
        'Figure Body',
        'Figure Eyes',
        'Figure Hair',
        'Figure Shorts',
        'Figure Sneakers',
        'Figure Tank Top',
        'Head',
      ].sort(),
    );
    there.run('character.expression', { character: 'Kid', expression: 'joy', frame: 20 });
  });

  it('keeps its looks to itself: its spec is none, and another look takes its place', () => {
    const { there, id } = both();
    const props = there.doc.getObject(id)!.custom_props!;
    expect(readCharacterSpec(props)).toBeNull();
    expect(readModelRecord(props.film_character)!.of).toBe('Figure');
    expect(() => there.run('character.update', { character: id, skin: '#aa7755' })).toThrow(
      /from another program/,
    );
    there.run('character.dress', { actor: id, preset: 'tom' });
    expect(there.doc.listObjects().some((o) => o.name.startsWith('Figure '))).toBe(false);
    expect(readCharacterSpec(there.doc.getObject(id)!.custom_props)).not.toBeNull();
  });

  it('is described with what its face cannot do', () => {
    const { there, id } = both();
    const d = there.run('character.describe', { character: id });
    expect(d).toMatchObject({ model: 'Figure', kind: 'child' });
    expect(d.spec).toBeUndefined();
    expect(d.face.lacks).toContain('tongueOut');
    expect(there.run('character.describe', {}).characters).toHaveLength(1);
    expect(modelOf(there.doc.getObject(id))).toMatchObject({
      of: 'Figure',
      kind: 'child',
      lacks: d.face.lacks,
    });
    expect(modelOf(null)).toBeNull();
  });

  it('is listed among what could act until it does', () => {
    const { there } = pair(f);
    expect(modelFigures(there.doc)).toEqual([
      { id: f.figure, name: 'Figure', meshes: 7, bones: expect.any(Number), lacks: [] },
    ]);
    expect(there.run('character.describe', {}).models).toEqual([{ model: f.figure, name: 'Figure' }]);
    there.run('desk.actor_add', { kind: 'child', name: 'Kid' });
    expect(modelFigures(there.doc)).toHaveLength(1);
    there.run('character.from_model', { model: 'Figure' });
    expect(modelFigures(there.doc)).toEqual([]);
  });

  it('says what its face has nothing for', () => {
    const { there, id } = both();
    let frame = 10;
    const ask = (op: string, p: Record<string, unknown>): string[] =>
      there.run(op, { character: id, frame: (frame += 20), ...p }).warnings ?? [];
    expect(ask('character.face_key', { controls: { smile: 1, puff: 1 } }).join()).toMatch(
      /cannot show puff:/,
    );
    expect(ask('character.face_key', { controls: { smile: 1 } })).toEqual([]);
    expect(ask('character.expression', { expression: 'joy' })).toEqual([]);
    expect(ask('character.blink', {})).toEqual([]);
  });

  it('says so when next to nothing of an expression is seen', () => {
    const { jawOpen, mouthSmileLeft, mouthSmileRight } = SHAPES;
    const { there, figure } = foreignFigure({ shapes: { jawOpen, mouthSmileLeft, mouthSmileRight } });
    // (without bones for its eyes)
    const data = there.doc.getObject(figure)!.data!;
    there.doc.updateArmature(data, {
      bones: there.doc.getArmature(data)!.bones.filter((b) => !/Eye/.test(b.name)),
    });
    const { character } = there.run('character.from_model', { model: 'Figure' });
    const ask = (expression: string): string =>
      (there.run('character.expression', { character, expression, frame: 1 }).warnings ?? []).join();
    expect(ask('fear')).toMatch(/hardly anything of fear/);
    expect(ask('laugh')).toBe('');
  });

  it('can be copied, and the copy has a face of its own', () => {
    const { there, id } = both();
    there.run('object.select', { objects: [id, ...characterParts(there.doc, id).values()], active: id });
    there.run('object.duplicate', {});
    const copies = there.doc.listObjects().filter((o) => o.type === 'ARMATURE');
    expect(copies).toHaveLength(2);
    const other = copies.find((o) => o.id !== id)!;
    const own = new Set([
      other.id,
      ...[...characterParts(there.doc, other.id).values()].map((p) => there.doc.getObject(p)!.data!),
    ]);
    const drivers = there.doc.listDrivers().filter((d) => own.has(d.target_id));
    expect(drivers.length).toBe(there.doc.listDrivers().length / 2);
    for (const d of drivers) expect(own.has(d.variables[0].target_id)).toBe(true);
  });

  it('says what it does not find', () => {
    const { there } = pair(f);
    const no = (p: Record<string, unknown>) => () =>
      there.run('character.from_model', { model: 'Figure', ...p });
    expect(no({ model: 'Nobody' })).toThrow(/no object 'Nobody'/);
    expect(no({ bones: { hips: 'Root_M' } })).toThrow(/no bone 'Root_M'/);
    expect(no({ bones: { hip: 'mixamorig:Hips' } })).toThrow(/no slot 'hip'/);
    expect(no({ face: { 'blink.L': 'shut' } })).toThrow(/no blend shape 'shut'/);
    expect(no({ face: { winks: 'eyeBlinkLeft' } })).toThrow(/no control/);
    const cube = there.doc.addObject({ type: 'EMPTY', name: 'Box' });
    expect(no({ model: cube })).toThrow(/no skeleton/);
    there.doc.updateObject(f.figure, { scale: [0.01, 0, 0.01] });
    expect(no({})).toThrow(/scale 0 on an axis/);
    there.doc.updateObject(f.figure, { scale: [0.01, 0.01, 0.01] });
    there.doc.updateArmature(there.doc.getObject(f.figure)!.data!, { bones: [] });
    expect(no({})).toThrow(/has no bones/);
  });

  it('stands as it is seen when it is mirrored or stretched, left on its left', () => {
    const sizes: number[][] = [];
    for (const scale of [
      [0.01, 0.01, 0.01],
      [-0.01, 0.01, 0.01],
      [0.01, 0.01, 0.012],
    ] as Vec3[]) {
      const { there } = pair(f);
      there.doc.updateObject(f.figure, { scale });
      const { character: id } = there.run('character.from_model', { model: 'Figure' });
      there.run('desk.actor_pose', { actor: id, pose: 'sit', frame: 1 });
      const s = new SceneEvaluator(there.doc).evaluate(1, { forRender: true });
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (const o of s.byId.values())
        for (let i = 0; i < (o.mesh?.positions.length ?? 0); i += 3) {
          const q = transformPoint3(o.worldMatrix, o.mesh!.positions.slice(i, i + 3) as Vec3);
          for (const c of [0, 1, 2]) {
            lo[c] = Math.min(lo[c], q[c]);
            hi[c] = Math.max(hi[c], q[c]);
          }
        }
      sizes.push([...[0, 1, 2].map((c) => hi[c] - lo[c]), requireActor(there.doc, id).height]);
      const rig = there.doc.getArmature(there.doc.getObject(id)!.data!)!;
      // its left is towards +X when it looks along −Y
      expect(rig.bones.find((b) => b.name === 'hand.L')!.head[0]).toBeGreaterThan(0);
      expect(there.reports.filter((r) => /hardly meant/.test(r))).toEqual([]);
    }
    const [as, over, tall] = sizes;
    as.forEach((v, c) => expect(over[c]).toBeCloseTo(v, 2));
    expect(tall[3] / as[3]).toBeGreaterThan(1.1);
  });

  it('takes along what hangs on no bone in its file', () => {
    const { there } = pair(f);
    const { doc } = there;
    // a file without fingers, whose hands kept their weights for them
    const data = doc.getObject(f.figure)!.data!;
    doc.updateArmature(data, {
      bones: doc.getArmature(data)!.bones.filter((b) => !/Hand[A-Z]/.test(b.name)),
    });
    const { character: id } = there.run('character.from_model', { model: 'Figure' });
    const s = new SceneEvaluator(doc).evaluate(1, { forRender: true });
    const at = transformPoint3(s.byId.get(id)!.worldMatrix, [0, 0, 0]);
    for (const o of s.byId.values())
      for (let i = 0; i < (o.mesh?.positions.length ?? 0); i += 3) {
        const q = transformPoint3(o.worldMatrix, o.mesh!.positions.slice(i, i + 3) as Vec3);
        expect(Math.hypot(q[0] - at[0], q[1] - at[1])).toBeLessThan(0.4);
      }
  });

  it('comes through a glTF file with its clip, which others can play', () => {
    const { there } = pair(f);
    const arm = there.doc.getObject(f.figure)!;
    const thigh = f.names('thigh.L');
    for (const [frame, value] of [
      [1, 0],
      [12, 0.6],
      [24, 0],
    ])
      there.run('anim.keyframes_insert_many', {
        target_type: 'object',
        target: arm.id,
        path: `pose.bones["${thigh}"].rotation_euler`,
        index: 0,
        frames: [frame],
        values: [value],
      });
    there.doc.updateScene({ frame_start: 1, frame_end: 24 });
    const file = exportScene(there.doc, 'glb', {}) as Uint8Array | { data: Uint8Array };
    const bytes = file instanceof Uint8Array ? file : file.data;
    const next = scene();
    importGLTF(next.doc, bytes, { rigs: true });
    const rig = next.doc.listObjects().find((o) => o.type === 'ARMATURE')!;
    const clips = next.doc.listActions().map((a) => a.name);
    expect(clips).toHaveLength(1);
    const made = next.run('character.from_model', {
      model: rig.id,
      name: 'Ana',
      location: [0, 0, 0],
      facing_deg: 0,
    });
    expect(made.height_m).toBeGreaterThan(1.19);
    expect(made.height_m).toBeLessThan(1.25);
    expect(next.doc.listFCurves(made.character)).toHaveLength(0);
    next.run('mocap.retarget', { source: clips[0], actor: 'Ana', frame: 1 });
  });
});

describe('a figure whose names say nothing', () => {
  const option: ForeignOptions = {
    arms: 40,
    units: 1,
    turned: 0,
    shapes: { jawOpen: SHAPES.jawOpen, smile: { smile: 1 }, blink: { blink: 1 } },
    shapeNames: (n) => ({ jawOpen: 'shape_01', smile: 'shape_02', blink: 'shape_03' })[n]!,
  };

  it('is understood when its bones and its shapes are named', () => {
    const numbers = new Map<string, string>();
    const f = foreignFigure({
      ...option,
      names: (n) => {
        if (!numbers.has(n)) numbers.set(n, `joint${String(numbers.size + 1).padStart(3, '0')}`);
        return numbers.get(n)!;
      },
    });
    const { own, there } = pair(f);
    expect(() => there.run('character.from_model', { model: 'Figure' })).toThrow(/name them with 'bones'/);
    const bones = Object.fromEntries(
      [...numbers].filter(([n]) => !/^(hair|eye|toe|thumb|index|middle|ring|pinky)/.test(n)),
    );
    const face = { jawOpen: 'shape_01', smile: 'shape_02', blink: 'shape_03' };
    const made = there.run('character.from_model', {
      model: 'Figure',
      location: [0, 0, 0],
      facing_deg: 0,
      bones,
      face,
    });
    expect(made.face.acts).toEqual(expect.arrayContaining(['smile', 'blink', 'jawOpen']));
    // one shape for both eyes is one for each now
    const head = there.doc.getObject(partOf(there, made.character, f, 'Head'))!.data!;
    expect(there.doc.getShapeKeys(head).map((k) => k.name)).toEqual(
      expect.arrayContaining(['lidShutLeft', 'lidShutRight', 'mouthSmileLeft', 'mouthSmileRight', 'jawOpen']),
    );
    for (const [s, c] of [
      [own, f.ownId],
      [there, made.character],
    ] as const)
      s.run('character.face_key', { character: c, controls: { 'blink.L': 1 }, frame: 20, blend_frames: 0 });
    const d = apartOf(
      { doc: own.doc, id: f.ownParts.find((x) => x.part === 'Head')!.id },
      { doc: there.doc, id: partOf(there, made.character, f, 'Head') },
      20,
      true,
    );
    // (near the nose each half has a little of the other)
    expect(d.max).toBeLessThan(0.004);
  });
});

describe('the names of blend shapes', () => {
  it.each([
    ['eyeBlinkLeft', 'eyeblink', 'L'],
    ['blendShape1.eyeBlink_R', 'eyeblink', 'R'],
    ['Blink_Left', 'blink', 'L'],
    ['A14_Eye_Blink_Left', 'eyeblink', 'L'],
    ['Mouth_Smile_L', 'mouthsmile', 'L'],
    ['Face.M_F00_000_00_Fcl_MTH_A', 'mf0000000fclmtha', null],
    ['Fcl_EYE_Close_R', 'fcleyeclose', 'R'],
    ['mouthLeft', 'mouthleft', null],
    ['Jaw_L', 'jawleft', null],
    ['Midmouth_Right', 'midmouthright', null],
    ['Eye_L_Look_R', 'eyelookin', 'L'],
    ['Eye_R_Look_R', 'eyelookout', 'R'],
    ['Eye_R_Look_Up', 'eyelookup', 'R'],
    ['viseme_O', 'visemeo', null],
    ['browInnerUp', 'browinnerup', null],
    ['まばたき', 'まばたき', null],
  ])('%s', (name, key, side) => {
    expect(shapeName(name)).toEqual({ key, side });
  });
});
