import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SceneDoc, fcurveKey } from '../src/doc/scene-doc';
import type { ObjectData } from '../src/doc/types';
import { evaluateFCurve } from '../src/anim/fcurve';
import { createEditorState, type OperatorContext } from '../src/operators/context';
import { createOperatorRegistry, estimateOperator } from '../src/operators';
import { getShots } from '../src/desk/shots';
import { DeskScene } from '../src/desk/layout';
import { DESK_PROPS } from '../src/desk/props';
import { editorPose } from '../src/desk/rideo/rules';
import { RIDEO_BLOCKING_POSES, RideoSceneBlockingSchema } from '../src/desk/rideo/schema';
import { exportRideoBlocking } from '../src/desk/rideo/export';
import { ACTOR_POSES } from '../src/desk/characters/types';
import { readLineage } from '../src/desk/state';
import {
  BRIEF_BLOCKING_POSES,
  BriefBlockingSchema,
  parseBriefBlocking,
  shotResults,
  stageBrief,
  type BriefBlocking,
  type BriefBlockingInput,
  type SceneBrief,
} from '../src/desk/brief';
import { planBrief } from '../src/desk/brief/plan';
import { hostShots } from '../src/desk/brief/stage';

/*
 * A host's blocking of a brief (desk/brief/blocking.ts): its schema and its check against the brief
 * (unknown shots and cast, marks of members a shot does not stage, the limits), the plan it makes
 * (the import's input in state 'ready' with the opening marks and each shot's marks, no cameras; a
 * brief without one planned exactly as before), and the staging: every actor on its mark at the first
 * frame of each shot, facing as it says, a walk ending at its target by the shot's end, the desk's own
 * poses keyed, the brief's heights and colours kept, every camera solved, and the operator's blocking
 * parameter and lineage.
 */

const FIXTURES = new URL('./fixtures/desk-embed/', import.meta.url);
const fixture = (name: string) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'));
const openScene = (): SceneBrief => structuredClone(fixture('open.json').scene);

const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';

/** A blocking of open.json: Mira and Pip on their own marks, Mira walking in shot A and sitting in B. */
const blockingOf = (): BriefBlocking => BriefBlockingSchema.parse(blockingInput());
const blockingInput = (): BriefBlockingInput => ({
  actors: { [MIRA]: { x: -2, z: 0.5, facingDeg: 90, pose: 'stand' } },
  shots: {
    [SHOT_A]: {
      [MIRA]: { x: -2, z: 0.5, facingDeg: 90, pose: 'run', toX: 2.5, toZ: 1 },
      [PIP]: { x: 1.5, z: -1, facingDeg: 270, pose: 'stand', toX: null, toZ: null },
    },
    [SHOT_B]: { [MIRA]: { x: 2.5, z: 1, facingDeg: 0, pose: 'sit_ground', toX: null, toZ: null } },
  },
});

const prop = (o: ObjectData | null | undefined, key: string) => o?.custom_props?.[key];
const actorOf = (doc: SceneDoc, castId: string) =>
  doc
    .listObjects()
    .find((o) => prop(o, DESK_PROPS.role) === 'actor' && prop(o, DESK_PROPS.characterId) === castId)!;

/** An object channel's value at `frame` (its F-curve, else its stored value). */
function channel(
  doc: SceneDoc,
  id: string,
  path: 'location' | 'rotation_euler',
  i: number,
  frame: number,
): number {
  const fc = doc.getFCurve(fcurveKey({ target_type: 'object', target_id: id, path, index: i }));
  return (fc ? evaluateFCurve(fc, frame) : undefined) ?? doc.getObject(id)![path][i];
}

/** Where actor `id` stands at `frame`, in SceneBlocking coordinates (x, z), and its facing (degrees, 0–360). */
function standsAt(doc: SceneDoc, id: string, frame: number) {
  const deg = (channel(doc, id, 'rotation_euler', 2, frame) * 180) / Math.PI;
  return {
    x: channel(doc, id, 'location', 0, frame),
    z: -channel(doc, id, 'location', 1, frame),
    facingDeg: ((deg % 360) + 360) % 360,
  };
}

function stagedWith(blocking: unknown, brief = openScene()) {
  const doc = SceneDoc.create({ empty: true });
  const report = stageBrief(doc, brief, { blocking });
  return { doc, report, shots: hostShots(doc, brief.id) };
}

describe('a host blocking: schema and check against the brief', () => {
  it('parses marks with their defaults, every pose of the desk, and leaves unknown fields out', () => {
    const b = BriefBlockingSchema.parse({
      actors: { [MIRA]: { x: 1, z: 2 } },
      shots: { [SHOT_A]: { [PIP]: { x: 0, z: 0, pose: 'trot', camera: 'no' } } },
      cameras: {},
    });
    expect(b).toEqual({
      pieces: [],
      actors: { [MIRA]: { x: 1, z: 2, facingDeg: 0, pose: 'stand' } },
      shots: {
        [SHOT_A]: { [PIP]: { x: 0, z: 0, facingDeg: 0, pose: 'trot', toX: null, toZ: null, beats: [] } },
      },
      props: {},
    });
    expect(BriefBlockingSchema.parse({})).toEqual({ pieces: [], actors: {}, shots: {}, props: {} });
    // SceneBlocking's ten first, then the desk's own: people's and animals'
    expect(BRIEF_BLOCKING_POSES.slice(0, 10)).toEqual([...RIDEO_BLOCKING_POSES]);
    expect([...BRIEF_BLOCKING_POSES]).toEqual([...ACTOR_POSES]);
    for (const pose of ['idle', 'talk', 'arms_crossed', 'hands_on_hips', 'carry', 'look_up', 'sit_ground'])
      expect(BriefBlockingSchema.safeParse({ actors: { [MIRA]: { x: 0, z: 0, pose } } }).success, pose).toBe(
        true,
      );
    for (const pose of ['jump', 'throw', 'kick', 'ride', 'trot', 'gallop', 'eat'])
      expect(BriefBlockingSchema.safeParse({ actors: { [PIP]: { x: 0, z: 0, pose } } }).success, pose).toBe(
        true,
      );
  });

  it('refuses what is not a blocking: ranges, poses, a walk without its other half, the limits', () => {
    const refused = (raw: unknown, what: RegExp) =>
      expect(() => parseBriefBlocking(raw, openScene())).toThrow(what);
    refused('marks', /^invalid blocking: \(blocking\): /);
    refused({ actors: { [MIRA]: { x: 501, z: 0 } } }, /actors\.chr_0123456789mira\.x: /);
    refused({ actors: { [MIRA]: { x: 0, z: 0, facingDeg: 4000 } } }, /facingDeg/);
    refused({ actors: { [MIRA]: { x: 0, z: 0, pose: 'dance' } } }, /actors\.chr_0123456789mira\.pose/);
    refused({ shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, toX: 1 } } } }, /toX and toZ go together/);
    refused({ actors: { [MIRA]: { x: Number.NaN, z: 0 } } }, /actors\.chr_0123456789mira\.x/);
    const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`chr_${i}`, { x: 0, z: 0 }]));
    refused({ actors: many }, /actors: at most 16 cast members/);
    const shots = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`sht_${i}`, {}]));
    refused({ shots }, /shots: at most 200 shots/);
    refused({ actors: { 'not an id': { x: 0, z: 0 } } }, /actors/);
    try {
      parseBriefBlocking({ actors: { [MIRA]: { x: 501, z: 0 } } }, openScene());
    } catch (err) {
      expect((err as { code?: string }).code).toBe('INVALID_PARAMS');
    }
  });

  it('names the shots and cast members the brief does not have, and marks a shot does not stage', () => {
    const brief = openScene();
    const err = (raw: unknown) => {
      try {
        parseBriefBlocking(raw, brief);
      } catch (e) {
        return e as Error & { code?: string };
      }
      throw new Error('accepted');
    };
    const unknown = err({
      actors: { chr_nobody: { x: 0, z: 0 } },
      shots: { sht_nope: {}, [SHOT_A]: { chr_ghost: { x: 0, z: 0 } } },
    });
    expect(unknown.code).toBe('INVALID_PARAMS');
    expect(unknown.message).toBe(
      "invalid blocking: actors.chr_nobody: no cast member 'chr_nobody'; shots.sht_nope: no shot 'sht_nope'; " +
        `shots.${SHOT_A}.chr_ghost: no cast member 'chr_ghost'`,
    );
    // shot B casts Mira only: Pip has no mark there
    expect(err({ shots: { [SHOT_B]: { [PIP]: { x: 0, z: 0 } } } }).message).toMatch(
      /^invalid blocking: shots\.sht_0123456789bbbb\.chr_0123456789pipd: shot 'sht_0123456789bbbb' neither casts nor lays out 'chr_0123456789pipd'/,
    );
    // a member of a shot's layout (not of its castIds) may have a mark there
    brief.shots[1].layout = [{ castId: PIP, side: 'right', facing: 'left' }];
    expect(
      parseBriefBlocking({ shots: { [SHOT_B]: { [PIP]: { x: 0, z: 0 } } } }, brief).shots[SHOT_B][PIP],
    ).toEqual({ x: 0, z: 0, facingDeg: 0, pose: 'stand', toX: null, toZ: null, beats: [] });
  });
});

describe('a host blocking: the plan', () => {
  it("hands the import the opening marks and each shot's marks, without cameras, in state 'ready'", () => {
    const brief = openScene();
    const b = BriefBlockingSchema.parse({
      // Pip's opening mark: its mark in the first shot that gives one (shot A)
      actors: { [MIRA]: { x: -2, z: 0.5, facingDeg: 90, pose: 'talk' } },
      shots: blockingOf().shots,
    });
    const plan = planBrief(brief, { blocking: b });
    expect(plan.input.state).toBe('ready');
    const blocking = RideoSceneBlockingSchema.parse({
      ...(plan.input.blocking as object),
      updatedAt: 'x'.repeat(10),
    });
    expect(blocking.actors.map((a) => [a.characterId, a.x, a.z, a.facingDeg, a.pose])).toEqual([
      // a desk pose goes to the import's JSON as its nearest SceneBlocking pose ('talk' → 'stand')
      [MIRA, -2, 0.5, 90, 'stand'],
      [PIP, 1.5, -1, 270, 'stand'],
    ]);
    expect(Object.keys(blocking.shots)).toEqual([SHOT_A, SHOT_B]);
    expect(blocking.shots[SHOT_A]).toEqual({
      marks: {
        [MIRA]: { x: -2, z: 0.5, facingDeg: 90, pose: 'run', toX: 2.5, toZ: 1 },
        [PIP]: { x: 1.5, z: -1, facingDeg: 270, pose: 'stand', toX: null, toZ: null },
      },
      camera: null,
      spec: null,
    });
    expect(blocking.shots[SHOT_B].marks[MIRA].pose).toBe('sit');
    // the desk poses per shot for the import's hook: own mark, else the opening mark's
    expect(plan.poses?.get(SHOT_A)).toEqual(
      new Map([
        [MIRA, 'run'],
        [PIP, 'stand'],
      ]),
    );
    expect(plan.poses?.get(SHOT_B)).toEqual(
      new Map([
        [MIRA, 'sit_ground'],
        [PIP, 'stand'],
      ]),
    );
    expect(plan.blocking).toEqual({ actors: 1, shots: 2, marks: 3, walks: 1, beats: 0, pieces: 0 });
    // the set holds every mark and walk's end
    const set = blocking.set;
    expect(set.width / 2).toBeGreaterThanOrEqual(2.5);
  });

  it('opens members the blocking does not place where the layouts put them, and plans a brief without one as before', () => {
    const brief = openScene();
    const before = planBrief(brief);
    expect(before.input.state).toBe('missing');
    expect(before.input.blocking).toEqual({ set: expect.any(Object), props: expect.any(Array) });
    expect(before.blocking).toBeNull();
    expect(before.poses).toBeNull();
    // only Mira placed: Pip stands on the layouts' opening mark
    const b = BriefBlockingSchema.parse({ shots: { [SHOT_B]: { [MIRA]: { x: 3, z: 2, facingDeg: 45 } } } });
    const plan = planBrief(brief, { blocking: b });
    const actors = (plan.input.blocking as { actors: { characterId: string; x: number; z: number }[] })
      .actors;
    expect(actors.find((a) => a.characterId === MIRA)).toMatchObject({ x: 3, z: 2 });
    expect(actors.find((a) => a.characterId === PIP)).toMatchObject({
      x: before.marks.get(PIP)!.x,
      z: before.marks.get(PIP)!.z,
    });
    // an empty blocking places nobody anew: the layouts' marks, state 'ready'
    const empty = planBrief(brief, { blocking: BriefBlockingSchema.parse({}) });
    expect(empty.input.state).toBe('ready');
    expect([...empty.marks]).toEqual([...before.marks]);
  });
});

describe('a host blocking: the staging', () => {
  it('stands every actor on its mark at the first frame of each shot, facing as it says, and walks to its target by the shot end', () => {
    const { doc, report, shots } = stagedWith(blockingOf());
    expect(report.blocking).toEqual({ actors: 1, shots: 2, marks: 3, walks: 1, beats: 0, pieces: 0 });
    expect(report.lineage).toBeUndefined();
    const a = shots.get(SHOT_A)!;
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    const near = (got: { x: number; z: number; facingDeg?: number }, want: object, d = 1e-6) => {
      for (const [k, v] of Object.entries(want))
        expect(got[k as keyof typeof got], k).toBeCloseTo(v as number, -Math.log10(d));
    };
    near(standsAt(doc, mira, a.frame_start), { x: -2, z: 0.5, facingDeg: 90 });
    near(standsAt(doc, pip, a.frame_start), { x: 1.5, z: -1, facingDeg: 270 });
    // the walk (a run): at its target by the shot's end
    const end = standsAt(doc, mira, a.frame_end);
    expect(Math.hypot(end.x - 2.5, end.z - 1)).toBeLessThan(0.05);
    const mid = standsAt(doc, mira, Math.round((a.frame_start + a.frame_end) / 2));
    expect(mid.x).toBeGreaterThan(-2);
    expect(mid.x).toBeLessThan(2.5);
    // shot B: Mira's own mark (where the walk ended: no pre-roll), facing the audience
    expect(b.pre_roll).toBe(0);
    near(standsAt(doc, mira, b.frame_start), { x: 2.5, z: 1, facingDeg: 0 });
    // the results tell who walks where
    const results = shotResults(doc);
    expect(results[0].moves).toMatch(/^Mira walks /);
    // every camera solved from its framing, none from the blocking
    expect(report.solved).toEqual([SHOT_A, SHOT_B]);
    expect(getShots(doc).every((s) => !!s.camera)).toBe(true);
  });

  it("keys the desk's own poses: a person sitting on the ground, a dog eating", () => {
    const stand = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -1, z: 0, pose: 'stand' },
          [PIP]: { x: 1, z: 0, facingDeg: 270, pose: 'stand' },
        },
      },
    });
    const posed = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -1, z: 0, pose: 'sit_ground' },
          [PIP]: { x: 1, z: 0, facingDeg: 270, pose: 'eat' },
        },
      },
    });
    const head = (s: ReturnType<typeof stagedWith>, castId: string) => {
      const f = s.shots.get(SHOT_A)!.frame_start;
      return new DeskScene(s.doc).subject(actorOf(s.doc, castId).id, f)!.head[2];
    };
    expect(head(posed, MIRA)).toBeLessThan(head(stand, MIRA) - 0.3);
    expect(head(posed, PIP)).toBeLessThan(head(stand, PIP) - 0.05);
    // the kinds take the nearest pose they have
    expect(editorPose('eat', 'child')).toBe('crouch');
    expect(editorPose('gallop', 'woman')).toBe('run');
    expect(editorPose('talk', 'dog')).toBe('stand');
    expect(editorPose('sit_ground', 'dog')).toBe('sit');
    expect(editorPose('trot', 'horse')).toBe('trot');
    // rideo's ten as they were
    for (const pose of RIDEO_BLOCKING_POSES) expect(editorPose(pose, 'man')).toBe(pose);
    expect(RIDEO_BLOCKING_POSES.map((p) => editorPose(p, 'dog'))).toEqual([
      'stand',
      'walk',
      'gallop',
      'sit',
      'lie',
      'lie',
      'lie',
      'stand',
      'stand',
      'stand',
    ]);
  });

  it("keeps the brief's kinds, heights and colours, and jumps back to the opening mark in a shot without a mark", () => {
    const plain = SceneDoc.create({ empty: true });
    stageBrief(plain, openScene());
    const { doc, shots } = stagedWith({ actors: { [MIRA]: { x: -3, z: 0 } } });
    for (const id of [MIRA, PIP]) {
      const was = actorOf(plain, id).custom_props!;
      const now = actorOf(doc, id).custom_props!;
      for (const key of [DESK_PROPS.kind, DESK_PROPS.heightM, DESK_PROPS.color])
        expect(now[key], `${id} ${key}`).toEqual(was[key]);
    }
    const mira = actorOf(doc, MIRA).id;
    for (const s of [SHOT_A, SHOT_B]) {
      const at = standsAt(doc, mira, shots.get(s)!.frame_start);
      expect([at.x, at.z]).toEqual([-3, 0]);
    }
  });

  it('puts a pre-roll before a cut where the marks jump, and the export writes the marks back', () => {
    const b = blockingOf();
    b.shots[SHOT_B][MIRA] = { x: -4, z: -2, facingDeg: 180, pose: 'wave', toX: null, toZ: null, beats: [] };
    const { doc, shots } = stagedWith(b);
    const shotB = shots.get(SHOT_B)!;
    expect(shotB.pre_roll).toBe(12);
    expect(shotB.frame_start).toBe(shots.get(SHOT_A)!.frame_end + 1 + 12);
    const x = exportRideoBlocking(doc).blocking;
    expect(x.shots[SHOT_B].marks[MIRA]).toMatchObject({ x: -4, z: -2, facingDeg: 180, pose: 'wave' });
    expect(x.shots[SHOT_A].marks[MIRA]).toMatchObject({ x: -2, z: 0.5, pose: 'run', toX: 2.5, toZ: 1 });
    // the export writes every shot's camera (the import solved them)
    expect(Object.values(x.shots).every((s) => s.camera !== null)).toBe(true);
  });
});

describe('desk.stage_brief with a blocking', () => {
  const ctxOf = (doc: SceneDoc): OperatorContext => ({
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'api',
    report: () => {},
  });

  it('stages it, writes a new lineage in the same step, and refuses a blocking the brief does not match', () => {
    const reg = createOperatorRegistry();
    const doc = SceneDoc.create({ empty: true });
    const r = reg.run<{ blocking?: object; lineage?: string }>(ctxOf(doc), 'desk.stage_brief', {
      brief: openScene(),
      blocking: blockingOf(),
    });
    expect(r.ok).toBe(true);
    expect(r.result?.blocking).toEqual({ actors: 1, shots: 2, marks: 3, walks: 1, beats: 0, pieces: 0 });
    expect(readLineage(doc)).toMatch(/^[0-9a-f]{32}$/);
    expect(r.result?.lineage).toBe(readLineage(doc));
    // another staging gets another lineage
    const other = SceneDoc.create({ empty: true });
    expect(reg.run(ctxOf(other), 'desk.stage_brief', { brief: openScene() }).ok).toBe(true);
    expect(readLineage(other)).toMatch(/^[0-9a-f]{32}$/);
    expect(readLineage(other)).not.toBe(readLineage(doc));
    // the same scene again with a blocking: an update takes none
    const again = reg.run(ctxOf(doc), 'desk.stage_brief', { brief: openScene(), blocking: {} });
    expect(again).toMatchObject({ ok: false, code: 'INVALID_PARAMS' });
    expect(again.error).toMatch(/stage the blocking in a new project/);
    const bad = reg.run(ctxOf(SceneDoc.create({ empty: true })), 'desk.stage_brief', {
      brief: openScene(),
      blocking: { shots: { sht_nope: {} } },
    });
    expect(bad).toMatchObject({ ok: false, code: 'INVALID_PARAMS' });
    expect(bad.error).toBe("invalid blocking: shots.sht_nope: no shot 'sht_nope'");
  });
});

describe('the memory estimate of a staging with a blocking', () => {
  it("counts the blocking's marks and walks, and bounds the keys the staging adds", () => {
    const reg = createOperatorRegistry();
    const doc = SceneDoc.create({ empty: true });
    const ctx: OperatorContext = {
      doc,
      state: createEditorState(),
      origin: doc.origin,
      source: 'api',
      report: () => {},
    };
    const estimate = (params: Record<string, unknown>) =>
      estimateOperator('desk.stage_brief', ctx, reg.parseParams('desk.stage_brief', params))!;
    // three seconds of running in shot A, a mark of its own for Mira in shot B
    const blocking = blockingOf();
    const plain = estimate({ brief: openScene() });
    const blocked = estimate({ brief: openScene(), blocking });
    expect(blocked.keyframes!).toBeGreaterThan(plain.keyframes!);
    // a mark costs less than a walk
    const still = structuredClone(blocking);
    still.shots[SHOT_A][MIRA] = { ...still.shots[SHOT_A][MIRA], toX: null, toZ: null };
    const standing = estimate({ brief: openScene(), blocking: still });
    expect(standing.keyframes!).toBeGreaterThan(plain.keyframes!);
    expect(standing.keyframes!).toBeLessThan(blocked.keyframes!);
    // marks of shots the brief does not have count nothing (the staging refuses them)
    expect(
      estimate({ brief: openScene(), blocking: { shots: { sht_nope: { [MIRA]: { x: 0, z: 0 } } } } })
        .keyframes,
    ).toBe(plain.keyframes);
    stageBrief(doc, openScene(), { blocking });
    const keys = doc.listFCurves().reduce((n, fc) => n + fc.keyframes.length, 0);
    expect(keys).toBeLessThanOrEqual(blocked.keyframes!);
  });
});
