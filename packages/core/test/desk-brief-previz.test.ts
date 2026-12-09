import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SceneDoc, fcurveKey } from '../src/doc/scene-doc';
import type { ObjectData, ShotData } from '../src/doc/types';
import { evaluateFCurve } from '../src/anim/fcurve';
import { FrameState } from '../src/eval/frame-state';
import { animatedPose } from '../src/desk/characters/keys';
import { posedArmature } from '../src/desk/characters/poses';
import { transformPoint3 } from '../src/math/vec3';
import { DeskScene, inPicture, projectPoint, viewFromPose } from '../src/desk/layout';
import { shotCameraView } from '../src/desk/plan';
import { DESK_PROPS } from '../src/desk/props';
import { getShots, setShots } from '../src/desk/shots';
import { createActor } from '../src/desk/characters';
import { RIDEO_PROPS, modelLayout } from '../src/desk/rideo/import';
import { exportRideoBlocking } from '../src/desk/rideo/export';
import { docParts, footprint } from '../src/desk/rideo/footprint';
import { removeKeeping } from '../src/desk/units/remove';
import { checkShots, jumpCut } from '../src/desk/checks';
import { hiddenBehind, pointInside, standTop } from '../src/desk/stand';
import {
  BRIEF_BLOCKING_LIMITS,
  BriefBeatSchema,
  BriefBlockingSchema,
  parseBriefBlocking,
  stageBrief,
  type BriefBlockingInput,
  type SceneBrief,
} from '../src/desk/brief';
import { pieceLandmarkId, planBrief } from '../src/desk/brief/plan';
import { OPEN_DEG, THREE_QUARTER_DEG, openedHeading, openedMarks } from '../src/desk/brief/open';
import {
  CAMERA_LOOK_DEG,
  OPENED_FACE_DEG,
  OPENED_LENS_DEG,
  faceThePlan,
  keepLooksOffLens,
  keepOpenedOffLens,
  openLooksToCamera,
  turnShoulderLooksToLens,
} from '../src/desk/brief/beats';
import { lookAtObject, looksOver } from '../src/desk/characters/attach';
import { applyCameraMove, movePoseAt, pushRoom, type PushRoom } from '../src/desk/moves';
import { depthReversal, propsShown, spotsToTry } from '../src/operators/desk-shots';
import { shotSpec } from '../src/desk/solver';
import { hostShots } from '../src/desk/brief/stage';
import { LEANED_IN_DEG } from '../src/desk/brief/words';
import { shotResults } from '../src/desk/brief/results';
import { deskDoc, expectNear, rideoCamera } from './desk-fixtures';

/*
 * What a host's previz needs of a brief staging (desk/brief/blocking.ts, beats.ts, stand.ts): set
 * pieces built as the models they name, beats keyed at their moments (a pose, a turn toward a piece or
 * a cast member, a look and a look ahead again), marks and walks on the deck of a footbridge, and
 * stands_inside for an actor sunk into one; the checks of all of it against the brief.
 */

const FIXTURES = new URL('./fixtures/desk-embed/', import.meta.url);
const openScene = (): SceneBrief =>
  structuredClone(JSON.parse(readFileSync(new URL('open.json', FIXTURES), 'utf8')).scene);

const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
/** Shot A: 3 s, Mira and Pip; shot B: 2.5 s, Mira alone. */
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';

const prop = (o: ObjectData | null | undefined, key: string) => o?.custom_props?.[key];
const actorOf = (doc: SceneDoc, castId: string) =>
  doc
    .listObjects()
    .find((o) => prop(o, DESK_PROPS.role) === 'actor' && prop(o, DESK_PROPS.characterId) === castId)!;
const pieceOf = (doc: SceneDoc, id: string) =>
  doc.listObjects().find((o) => prop(o, RIDEO_PROPS.id) === pieceLandmarkId(id))!;

/** The world middle of an actor's hand at `frame`, as its keys pose it. */
function handPoint(
  doc: SceneDoc,
  id: string,
  side: 'L' | 'R',
  frame: number,
  fs = new FrameState(doc, frame),
) {
  const o = doc.getObject(id)!;
  const arm = doc.getArmature(o.data!)!;
  const bones = animatedPose(doc, id, frame);
  const hand = arm.bones.find((b) => b.name === `hand.${side}`)!;
  const mid: [number, number, number] = [
    (hand.head[0] + hand.tail[0]) / 2,
    (hand.head[1] + hand.tail[1]) / 2,
    (hand.head[2] + hand.tail[2]) / 2,
  ];
  const delta = posedArmature(arm, bones).deltas.get(`hand.${side}`)!;
  return transformPoint3(fs.world(id)!, transformPoint3(delta, mid));
}

/** An object channel's value at `frame` (its F-curve, else its stored value). */
function channel(doc: SceneDoc, id: string, path: 'location' | 'rotation_euler', i: number, frame: number) {
  const fc = doc.getFCurve(fcurveKey({ target_type: 'object', target_id: id, path, index: i }));
  return (fc ? evaluateFCurve(fc, frame) : undefined) ?? doc.getObject(id)![path][i];
}

/** An actor's heading at `frame` in rideo degrees (0 faces the audience, 90 faces right), 0–360. */
const facing = (doc: SceneDoc, id: string, frame: number) => {
  const deg = (channel(doc, id, 'rotation_euler', 2, frame) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
};

/** What a look constraint's target stands for: a look point's thing, else the target itself. */
const lookOf = (doc: SceneDoc, id: string): string => String(prop(doc.getObject(id), 'desk_look_of') ?? id);

function stagedWith(blocking: BriefBlockingInput, brief = openScene()) {
  const doc = SceneDoc.create({ empty: true });
  const report = stageBrief(doc, brief, { blocking });
  return { doc, report, shots: hostShots(doc, brief.id) };
}

const piece = (id: string, o: Partial<NonNullable<BriefBlockingInput['pieces']>[number]> = {}) => ({
  id,
  label: 'boulder',
  x: 3,
  z: -2,
  width: 1,
  depth: 1,
  height: 1,
  ...o,
});

/** The message parseBriefBlocking refuses `raw` with, or null when it takes it. */
function refusal(raw: unknown, brief = openScene()): string | null {
  try {
    parseBriefBlocking(raw, brief);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

describe('set pieces and beats: the schema and the check against the brief', () => {
  it('takes pieces of built-in models and beats inside their shots aimed at a piece or another member', () => {
    const b = parseBriefBlocking(
      {
        pieces: [piece('pine', { label: 'pine tree', model: 'pine_tree', height: 6 })],
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: -1,
              z: 0,
              beats: [
                { atSec: 1, lookAt: 'pine', pose: 'look_up' },
                { atSec: 2, faceTo: PIP, lookAt: null },
              ],
            },
          },
        },
      },
      openScene(),
    );
    expect(b.pieces).toEqual([
      {
        id: 'pine',
        label: 'pine tree',
        model: 'pine_tree',
        shape: 'box',
        x: 3,
        z: -2,
        width: 1,
        depth: 1,
        height: 6,
        rotationDeg: 0,
      },
    ]);
    expect(b.shots[SHOT_A][MIRA].beats).toEqual([
      { atSec: 1, lookAt: 'pine', pose: 'look_up' },
      { atSec: 2, faceTo: PIP, lookAt: null },
    ]);
  });

  it('refuses beats past their shot, aimed at nobody or at themselves, turns in a walk before it arrives, and empty beats', () => {
    const beat = (b: object, mark: object = {}) => ({
      shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, ...mark, beats: [b] } } },
    });
    // shot A lasts 3 s
    expect(refusal(beat({ atSec: 3, pose: 'wave' }))).toMatch(/beats\.0\.atSec: at 3 s, past the shot's 3 s/);
    expect(refusal(beat({ atSec: 1, lookAt: 'nobody' }))).toMatch(
      /'nobody' is no other cast member, set piece, element of the brief or landmark of the set/,
    );
    expect(refusal(beat({ atSec: 1, faceTo: MIRA }))).toMatch(/is no other cast member/);
    // an element of the brief (the kite) and a landmark of the set by its id are targets too
    expect(refusal(beat({ atSec: 1, lookAt: 'ele_0123456789kite' }))).toBeNull();
    expect(refusal(beat({ atSec: 1, faceTo: 'l1' }))).toBeNull();
    // a walk faces its path: a walker looks, and turns only once it arrives (round 41, C3·S3: Rosie's pivot after her
    // one step, "Rosie never pivots to face frame left")
    const walk = { toX: 2, toZ: 0 };
    expect(refusal(beat({ atSec: 1, facingDeg: 90 }, walk))).toMatch(
      /walks the whole shot: its walk faces its path/,
    );
    expect(refusal(beat({ atSec: 1, faceTo: PIP }, walk))).toMatch(/walks the whole shot/);
    expect(refusal(beat({ atSec: 1, lookAt: PIP }, walk))).toBeNull();
    const arrives = { ...walk, arriveSec: 1.5 };
    expect(refusal(beat({ atSec: 1, faceTo: PIP }, arrives))).toMatch(
      /walks until 1\.5 s: its walk faces its path, a turn comes at its arrival or after/,
    );
    expect(refusal(beat({ atSec: 1.5, facingDeg: 90 }, arrives))).toBeNull();
    expect(refusal(beat({ atSec: 2, faceTo: PIP }, arrives))).toBeNull();
    // a beat gives a pose, a turn or a look; a turn is a heading or a target
    expect(BriefBeatSchema.safeParse({ atSec: 1 }).success).toBe(false);
    expect(BriefBeatSchema.safeParse({ atSec: 1, facingDeg: 90, faceTo: PIP }).success).toBe(false);
    const many = Array.from({ length: BRIEF_BLOCKING_LIMITS.beats + 1 }, (_, i) => ({
      atSec: i * 0.1,
      pose: 'wave',
    }));
    expect(refusal({ shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, beats: many } } } })).toMatch(/beats/);
  });

  it('turns one who walks as its beat after the walk arrives turns it, where the walk ends', () => {
    // round 41, C3·S3: Rosie's pivot after her one step, left out with every walker's turn, "Rosie never pivots to face
    // frame left"
    const brief = openScene();
    brief.shots[0]!.layout = [];
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: 0,
              z: 0,
              facingDeg: 90,
              pose: 'walk',
              toX: 0.6,
              toZ: 0,
              arriveSec: 1,
              beats: [{ atSec: 1.5, facingDeg: 300 }],
            },
            [PIP]: { x: 3, z: -2, facingDeg: 0 },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    // along its path as it walks, then turned to the beat's heading where it stopped, to the shot's end
    expect(Math.abs(facing(doc, mira, a.frame_start + 12) - 90)).toBeLessThan(15);
    expect(Math.abs(facing(doc, mira, a.frame_end) - 300)).toBeLessThan(10);
    expect(Math.abs(channel(doc, mira, 'location', 0, a.frame_end) - 0.6)).toBeLessThan(0.15);
  });

  it('refuses pieces that share an id or take a cast member’s, unknown models and animal models', () => {
    expect(refusal({ pieces: [piece('a'), piece('a')] })).toMatch(
      /pieces\.1\.id: 'a' names another piece or a cast member/,
    );
    expect(refusal({ pieces: [piece(MIRA)] })).toMatch(/names another piece or a cast member/);
    expect(refusal({ pieces: [piece('a', { model: 'unicorn_statue' })] })).toMatch(
      /no built-in model 'unicorn_statue'/,
    );
    expect(refusal({ pieces: [piece('a', { model: 'horse' })] })).toMatch(/'horse' is a cast member's model/);
    // an id leaves room for its landmark's prefix
    expect(refusal({ pieces: [piece('x'.repeat(39))] })).toMatch(/at most 38 characters/);
    const many = Array.from({ length: BRIEF_BLOCKING_LIMITS.pieces + 1 }, (_, i) => piece(`p${i}`));
    expect(BriefBlockingSchema.safeParse({ pieces: many }).success).toBe(false);
  });
});

describe('set pieces and beats: the plan and the staging', () => {
  it('plans the pieces as landmarks of the set, grown to hold them, apart from its own', () => {
    const brief = openScene();
    const plain = planBrief(brief, { blocking: BriefBlockingSchema.parse({}) });
    const plan = planBrief(brief, {
      blocking: BriefBlockingSchema.parse({
        pieces: [piece('far', { label: 'signpost', model: 'signpost', x: 14, z: 0, rotationDeg: 30 })],
      }),
    });
    type Planned = { set: { width: number; landmarks: { id: string }[] } };
    const set = (plan.input.blocking as Planned).set;
    const plainIds = (plain.input.blocking as Planned).set.landmarks.map((l) => l.id);
    expect(set.landmarks.map((l) => l.id)).toEqual([...plainIds, 'p:far']);
    expect(set.landmarks.at(-1)).toMatchObject({
      label: 'signpost',
      model: 'signpost',
      x: 14,
      rotationDeg: 30,
    });
    expect(set.width).toBeGreaterThan(2 * 14);
    expect(plan.blocking).toMatchObject({ pieces: 1, beats: 0 });
  });

  it('builds each piece as the model it names, and keys poses, turns and looks at their moments', () => {
    const { doc, report, shots } = stagedWith({
      pieces: [
        piece('pine', {
          label: 'tall pine',
          model: 'pine_tree',
          x: 3,
          z: -3,
          width: 2.4,
          depth: 2.4,
          height: 7,
        }),
        piece('root', {
          label: 'tree root',
          model: 'log',
          x: 0,
          z: 1.5,
          width: 1.2,
          depth: 0.3,
          height: 0.25,
        }),
      ],
      shots: {
        [SHOT_A]: {
          [MIRA]: {
            x: -1,
            z: 0,
            facingDeg: 90,
            beats: [
              { atSec: 1, faceTo: 'pine', lookAt: 'pine' },
              { atSec: 2, pose: 'crouch', lookAt: null },
            ],
          },
          [PIP]: { x: 1, z: 0, facingDeg: 270 },
        },
      },
    });
    expect(report.blocking).toEqual({ actors: 0, shots: 1, marks: 2, walks: 0, beats: 2, pieces: 2 });
    // the models named, not the ones their labels would match
    const built = (id: string) => JSON.parse(String(prop(pieceOf(doc, id), RIDEO_PROPS.build)))[2];
    expect(built('pine')).toBe('pine_tree');
    expect(built('root')).toBe('log');
    const mira = actorOf(doc, MIRA).id;
    const a = shots.get(SHOT_A)!;
    const at = (sec: number) => a.frame_start + Math.round(sec * 24);
    // she faces right (Pip, facing her: the pair opened to the audience, open.ts) until 1 s, then turns toward the
    // pine (rideo (3, −3) from (−1, 0))
    expect(facing(doc, mira, at(0.5))).toBeCloseTo(90 - OPEN_DEG, 0);
    // rideo's heading of (dx, dz): 0 toward the audience (+z), 90 to the right (+x)
    const toPine = (Math.atan2(3 - -1, -3 - 0) * 180) / Math.PI;
    expect(Math.abs(facing(doc, mira, at(1.6)) - ((toPine + 360) % 360))).toBeLessThan(3);
    // her head tracks the pine's middle (a look point at the middle of its bounds) from 1 s, and ahead
    // again from 2 s
    const look = (frame: number) => {
      const bones = new FrameState(doc, frame).get<ObjectData>('object', mira)!.pose.bones;
      const c = bones.head.constraints?.find(
        (x) => x.type === 'TRACK_TO' && lookOf(doc, x.target!) === pieceOf(doc, 'pine').id,
      );
      return c?.influence ?? 0;
    };
    const point = doc.listObjects().find((o) => prop(o, 'desk_look_of') === pieceOf(doc, 'pine').id)!;
    expect(point.location[2]).toBeGreaterThan(2);
    expect(look(at(0.5))).toBe(0);
    expect(look(at(1.6))).toBeCloseTo(1, 5);
    expect(look(at(2.6))).toBeCloseTo(0, 5);
    // and she crouches from 2 s
    const head = (frame: number) => new DeskScene(doc).subject(mira, frame)!.head[2];
    expect(head(at(2.6))).toBeLessThan(head(at(1.6)) - 0.2);
  });

  it('turns at a cut on the cut, or in its pre-roll, never over the last frames of the shot before', () => {
    // the hiking film's round 45, C2·S3: Rosie, held in profile to the cut, turned to C2·S4's first facing over
    // C2·S3's last 8 frames, "ends with her back to the lens"
    const turned = (x: number, z: number) => {
      const { doc, shots } = stagedWith({
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1.5, z: -1, facingDeg: 0 } },
          [SHOT_B]: { [MIRA]: { x, z, facingDeg: 90, beats: [{ atSec: 0, facingDeg: 130 }] } },
        },
      });
      const mira = actorOf(doc, MIRA).id;
      const b = shots.get(SHOT_B)!;
      return {
        pre: b.pre_roll,
        last: facing(doc, mira, shots.get(SHOT_A)!.frame_end),
        first: facing(doc, mira, b.frame_start),
      };
    };
    // on her mark across the cut (no pre-roll): turned on the cut, in profile to the last frame before it
    const cut = turned(-1, 0);
    expect(cut.pre).toBe(0);
    expect(cut.last).toBeCloseTo(90, 0);
    expect(cut.first).toBeCloseTo(130, 0);
    // her mark moved: turned in the pre-roll
    const rolled = turned(-0.4, 0.5);
    expect(rolled.pre).toBeGreaterThan(0);
    expect(rolled.last).toBeCloseTo(90, 0);
    expect(rolled.first).toBeCloseTo(130, 0);
  });

  it("looks at another person's head, not the feet their origin stands on", () => {
    // Pip faces the audience: no pair opens (open.ts), whose looks at each other track a point opened from the head
    const { doc } = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -1, z: 0, facingDeg: 90, beats: [{ atSec: 0.5, lookAt: PIP }] },
          [PIP]: { x: 1, z: 0, facingDeg: 0 },
        },
      },
    });
    const bones = doc.getObject(actorOf(doc, MIRA).id)!.pose.bones;
    const c = bones.head.constraints!.find((x) => x.type === 'TRACK_TO')!;
    expect([c.target, c.subtarget]).toEqual([actorOf(doc, PIP).id, 'head']);
  });

  it('turns and looks toward the prop of an element of the brief and a landmark of the set', () => {
    const { doc, report, shots } = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: {
            x: -1,
            z: 0,
            facingDeg: 90,
            beats: [
              { atSec: 0.5, faceTo: 'l1', lookAt: 'l1' },
              { atSec: 1.5, lookAt: 'ele_0123456789kite' },
              { atSec: 2.5, lookAt: 'l9' },
            ],
          },
          [PIP]: { x: 1, z: 0, facingDeg: 270 },
        },
      },
    });
    const mira = actorOf(doc, MIRA).id;
    const a = shots.get(SHOT_A)!;
    const at = (sec: number) => a.frame_start + Math.round(sec * 24);
    const role = (id: string) => prop(doc.getObject(id), DESK_PROPS.role);
    const looks = (frame: number) =>
      (new FrameState(doc, frame).get<ObjectData>('object', mira)!.pose.bones.head.constraints ?? [])
        .filter((c) => c.type === 'TRACK_TO' && (c.influence ?? 0) > 0.5)
        .map((c) => lookOf(doc, c.target!))
        .map((id) => [role(id), String(prop(doc.getObject(id), DESK_PROPS.label) ?? '')]);
    // the pond the set's words give is the set's landmark l1; the kite the brief's prop element
    expect(looks(at(1.2))).toEqual([['landmark', 'pond']]);
    expect(looks(at(2.2))).toEqual([['prop', expect.stringMatching(/kite/i)]]);
    // turned toward the pond
    const pondId = doc.listObjects().find((o) => prop(o, RIDEO_PROPS.id) === 'l1')!.id;
    const pond = new FrameState(doc, at(1.2)).world(pondId)!;
    const toPond = (Math.atan2(pond[12] - -1, -pond[13] - 0) * 180) / Math.PI;
    expect(Math.abs(facing(doc, mira, at(1.2)) - ((toPond + 360) % 360))).toBeLessThan(3);
    // a landmark id the set has not is a warning, not a failure
    expect(report.warnings.some((w) => /nothing staged as 'l9' to look at/.test(w))).toBe(true);
  });

  it('stands a mark and a walk on the deck of a footbridge piece, and the checks find nobody inside it', () => {
    const bridge = piece('bridge', {
      label: 'footbridge',
      model: 'footbridge',
      x: 0,
      z: 0,
      width: 6.12,
      depth: 1.52,
      height: 1.9,
    });
    const { doc, shots } = stagedWith({
      pieces: [bridge],
      shots: {
        [SHOT_A]: {
          // Mira walks across the bridge; Pip stands on its deck, off its middle
          [MIRA]: { x: -4.5, z: 0, facingDeg: 90, pose: 'walk', toX: 4.5, toZ: 0 },
          [PIP]: { x: 1.5, z: 0.3, facingDeg: 270 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const z = (castId: string, frame: number) => channel(doc, actorOf(doc, castId).id, 'location', 2, frame);
    // the deck there: 0.2 m at the ends rising 0.72 m to the middle, planks 5 cm thick
    const deck = (x: number) => 0.2 + 0.72 * (1 - ((2 * x) / 6) ** 2) + 0.025;
    expect(z(PIP, a.frame_start)).toBeCloseTo(deck(1.5), 1);
    expect(z(MIRA, a.frame_start)).toBe(0);
    const mid = Math.round((a.frame_start + a.frame_end) / 2);
    const x = channel(doc, actorOf(doc, MIRA).id, 'location', 0, mid);
    expect(Math.abs(x)).toBeLessThan(2.5);
    expect(z(MIRA, mid)).toBeCloseTo(deck(x), 1);
    expect(z(MIRA, a.frame_end)).toBeCloseTo(0, 5);
    const inside = checkShots(doc).issues.filter((i) => i.code === 'stands_inside');
    expect(inside).toEqual([]);
    // the deck is a top to stand on; its rail and the stream bank beside it are not
    const rays = new DeskScene(doc).solidRays(a.frame_start);
    expect(standTop(rays, 0, 0)?.z).toBeCloseTo(deck(0), 1);
    expect(standTop(rays, 2.9, -0.66)).toBeNull();
    expect(standTop(rays, 0, 2)).toBeNull();
    // over the deck between the rails is in the bridge's box, not in the bridge; in a plank is
    const bridgeId = pieceOf(doc, 'bridge').id;
    expect(new DeskScene(doc).insideSolid([0, 0, 1.5], a.frame_start)?.owner).toBe(bridgeId);
    expect(pointInside(rays, [0, 0, 1.5])).toBeNull();
    expect(pointInside(rays, [0.1, 0, deck(0.1) - 0.025])?.owner).toBe(bridgeId);
  });

  it("builds a footbridge's handrail as high on its cast as on an adult", () => {
    // the hiking film's round 49: the footbridge's 0.95 m rail at the 1.2 m pandas' shoulders, "near handrail bars
    // across Sammy's whole body" from every side
    const railOver = (adult: boolean) => {
      const brief = openScene();
      if (adult)
        Object.assign(
          brief.cast.find((c) => c.id === MIRA)!,
          { kind: 'adult', heightM: 1.75 },
        );
      brief.elements.push({
        id: 'ele_0123456789brdg',
        name: 'Wooden footbridge',
        description: 'An arched plank footbridge with a handrail on each side.',
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      brief.shots[0].elementIds.push('ele_0123456789brdg');
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -5, z: 3, facingDeg: 90 }, [PIP]: { x: -4, z: 3, facingDeg: 90 } },
          },
          props: { ele_0123456789brdg: { x: 0, z: 0 } },
        },
        brief,
      );
      const rays = new DeskScene(doc).solidRays(shots.get(SHOT_A)!.frame_start);
      // the deck's top at the bridge's middle, and the top of the rail over its near edge (0.66 m off its axis)
      const deck = standTop(rays, 0, 0)!.z;
      const hit = rays.rc.cast([0, -0.66, 5], [0, 0, -1])!;
      return hit.point[2] - deck;
    };
    // Mira, a child of 1.28 m (and her dog): 0.95 m × 1.28 / 1.7
    expect(railOver(false)).toBeCloseTo((0.95 * 1.28) / 1.7, 1);
    expect(railOver(false)).toBeLessThan(0.75);
    // an adult: the footbridge's own
    expect(railOver(true)).toBeCloseTo(0.95, 1);
  });

  it('builds a trail sign with one plank, and turns a prop as its pin says', () => {
    const brief = openScene();
    brief.elements.push({
      id: 'ele_0123456789sign',
      name: 'Wooden Trail Sign',
      description: 'A blank plank on a post at the trailhead.',
      kind: 'prop',
    } as SceneBrief['elements'][number]);
    brief.shots[0].elementIds.push('ele_0123456789sign');
    const marks = {
      [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 2, z: 0, facingDeg: 270 } },
    };
    const signOf = (doc: SceneDoc) =>
      exportRideoBlocking(doc).blocking.props.find((p) => p.elementId === 'ele_0123456789sign')!;
    const plankTip = (doc: SceneDoc) => {
      const root = doc
        .listObjects()
        .find((o) => o.custom_props?.[DESK_PROPS.elementId] === 'ele_0123456789sign')!;
      const fs = new FrameState(doc, 1);
      // the tip of the plank: the point of the sign's mesh furthest from the post's axis
      let best: number[] = [];
      let far = -1;
      for (const o of doc.listObjects())
        if (o.type === 'MESH' && doc.isAncestor(root.id, o.id)) {
          const m = doc.getMesh(o.data!)!;
          const w = fs.world(o.id)!;
          for (let i = 0; i < m.positions.length; i += 3) {
            const p = transformPoint3(w, [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!]);
            const d = Math.hypot(p[0] - root.location[0], p[1] - root.location[1]);
            if (d > far) [far, best] = [d, p];
          }
        }
      return best;
    };
    // unturned, its plank points along +x (heading 90)
    const plain = stagedWith({ shots: marks }, brief);
    expect(signOf(plain.doc)).toMatchObject({ model: 'trail_sign', rotationDeg: 0 });
    const at = signOf(plain.doc);
    expect(plankTip(plain.doc)[0] - at.x).toBeGreaterThan(0.7);
    // pinned where it stood, turned 180°: it points along −x
    const turned = stagedWith(
      { shots: marks, props: { ele_0123456789sign: { x: at.x, z: at.z, rotationDeg: 180 } } },
      brief,
    );
    expect(signOf(turned.doc)).toMatchObject({ model: 'trail_sign', rotationDeg: 180, x: at.x, z: at.z });
    expect(plankTip(turned.doc)[0] - at.x).toBeLessThan(-0.7);
  });

  it("frames a wide's figures as large as its words size them, the set pieces it names not whole", () => {
    // round 43, C2·S1: "Tight wide …, both figures at least two-thirds of frame height …, no sky band. Hero pine frame
    // right": framed whole, the pine pulled the camera back, the figures at 40 to 45 % under a band of sky
    const tallest = (words: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, {
        framing: 'wide',
        move: null,
        movement: 'static',
        lensMm: 24,
        description: `Wide of Mira and Pip by the old pine${words}.`,
        // no kite flown over them to frame
        elementIds: brief.shots[0]!.elementIds.filter((e) => e !== 'ele_0123456789kite'),
      });
      const { doc, shots } = stagedWith(
        {
          pieces: [piece('pine', { label: 'old pine', x: 1.5, z: -1, width: 0.6, depth: 0.6, height: 6 })],
          shots: {
            [SHOT_A]: { [MIRA]: { x: -0.5, z: 0, facingDeg: 90 }, [PIP]: { x: 0.5, z: 0, facingDeg: 270 } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const view = scene.camera(a.camera!, a.frame_start)!;
      // the taller figure's height through the camera, a share of the frame's
      return Math.max(
        ...[MIRA, PIP].map((cid) => {
          const sub = scene.subject(actorOf(doc, cid).id, a.frame_start)!;
          const top = projectPoint(view, [sub.feet[0], sub.feet[1], sub.head[2]]);
          const foot = projectPoint(view, sub.feet);
          return (top.y - foot.y) / 2;
        }),
      );
    };
    const loose = tallest('');
    const sized = tallest(', both figures at least two-thirds of frame height');
    expect(loose).toBeLessThan(0.5);
    expect(sized).toBeGreaterThan(0.55);
  });

  it('tells of two of the cast standing further apart than the frame its words size them in shows', () => {
    // round 44, C3·S1: Sammy and Rosie at the two ends of the footbridge, 6.3 m apart, the words asking each at least
    // half the frame's height: "Establishing is a wide, not the planned medium"
    const spread = (gap: number) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 85,
        description: 'Medium two-shot of Mira and Pip, both figures at least half of frame height.',
        elementIds: brief.shots[0]!.elementIds.filter((e) => e !== 'ele_0123456789kite'),
      });
      const { doc } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -gap / 2, z: 0, facingDeg: 90 },
              [PIP]: { x: gap / 2, z: 0, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      return shotResults(doc)
        .find((r) => r.shotId === SHOT_A)!
        .issues.filter((i) => i.message.includes('wider than a frame that close shows'));
    };
    const far = spread(6);
    expect(far).toHaveLength(1);
    expect(far[0]!.code).toBe('plan_mismatch');
    expect(far[0]!.message).toMatch(
      /its words give the figures 50 % of the frame's height, but (Mira and Pip|Pip and Mira) stand [56]\.\d m apart across it, wider than a frame that close shows: within \d\.\d m of each other they would fit/,
    );
    // or the share that shows them as they stand (round 54's C3·S1: told only how near to stand, Sammy moved from the
    // near gravel onto the deck his words keep him off)
    const asIs = Number(/, or at (\d+) % of the frame's height as they stand$/.exec(far[0]!.message)?.[1]);
    expect(asIs).toBeGreaterThan(20);
    expect(asIs).toBeLessThan(50);
    // a step apart, they fit
    expect(spread(1)).toEqual([]);
  });

  it('tells of one of a pair its words keep at one size showing larger, and where the other would match', () => {
    // round 54, C3·S8: Sammy 1.2 m tall and Rosie 1.1 m at one depth, "Sammy's head is markedly larger than Rosie's and
    // sits about a third of a head-height above hers"
    const sized = (
      pip: { x: number; z: number },
      words = 'at the SAME camera depth and the SAME rendered head size',
    ) => {
      const brief = openScene();
      Object.assign(brief.cast[0]!, { kind: 'woman', heightM: 1.64, description: 'A woman of 30.' });
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 50,
        description: `Medium two-shot of Mira and Pip ${words}.`,
        elementIds: brief.shots[0]!.elementIds.filter((e) => e !== 'ele_0123456789kite'),
      });
      const { doc } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -0.6, z: 0, facingDeg: 90 },
              [PIP]: { x: pip.x, z: pip.z, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      return shotResults(doc)
        .find((r) => r.shotId === SHOT_A)!
        .issues.filter((i) => i.message.includes('at one size in the frame'))
        .map((i) => i.message);
    };
    // side by side, the woman shows larger: the boy stands nearer the camera to match
    const level = sized({ x: 0.6, z: 0 });
    expect(level).toHaveLength(1);
    expect(level[0]).toMatch(
      /its words keep Mira and Pip at one size in the frame, but Mira shows \d+ % larger at its (first|middle|last) frame \(1\.\d\d m tall, \d\.\d m from the camera; Pip 1\.\d\d m tall, \d\.\d m from it\): stand Pip about \d\.\d\d m nearer the camera, about \(x -?\d\.\d\d, z -?\d\.\d\d\)/,
    );
    // stood where it says, he shows as large
    const m = /about \(x (-?\d\.\d\d), z (-?\d\.\d\d)\)/.exec(level[0]!)!;
    expect(sized({ x: Number(m[1]), z: Number(m[2]) })).toEqual([]);
    // words that keep them at one depth alone ask nothing of their size
    expect(sized({ x: 0.6, z: 0 }, 'at an equal distance to the camera')).toEqual([]);
  });

  it("tells of one its words keep at most a share of another's height showing larger, and where it would not", () => {
    // rounds 53 to 55, C1·S1: "Rosie on the far grass line … reading no more than three-quarters of Sammy's height",
    // staged on his line at nine-tenths of it
    const shown = (
      pip: { x: number; z: number },
      words = ", Pip reading no more than half of Mira's height",
    ) => {
      const brief = openScene();
      Object.assign(brief.cast[0]!, { kind: 'woman', heightM: 1.64, description: 'A woman of 30.' });
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 50,
        description: `Medium two-shot of Mira and Pip${words}.`,
        elementIds: brief.shots[0]!.elementIds.filter((e) => e !== 'ele_0123456789kite'),
      });
      const { doc } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -0.6, z: 0, facingDeg: 90 },
              [PIP]: { x: pip.x, z: pip.z, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      return shotResults(doc)
        .find((r) => r.shotId === SHOT_A)!
        .issues.filter((i) => i.message.includes("of Mira's height in the frame"))
        .map((i) => i.message);
    };
    // side by side, the boy shows at about three-quarters of the woman's height: he stands further back to show at half
    const level = shown({ x: 0.6, z: 0 });
    expect(level).toHaveLength(1);
    expect(level[0]).toMatch(
      /its words keep Pip at no more than 50 % of Mira's height in the frame, but Pip shows at \d+ % of it at its (first|middle|last) frame \(Pip 1\.\d\d m tall, \d\.\d m from the camera; Mira 1\.\d\d m tall, \d\.\d m from it\): stand Pip about \d\.\d\d m further from the camera on its line through Pip, about \(x -?\d\.\d\d, z -?\d\.\d\d\)/,
    );
    // stood where it says, he shows at half her height or less
    const m = /about \(x (-?\d\.\d\d), z (-?\d\.\d\d)\)/.exec(level[0]!)!;
    expect(shown({ x: Number(m[1]), z: Number(m[2]) })).toEqual([]);
    // three-quarters he already keeps; words with no share ask nothing
    expect(shown({ x: 0.6, z: 0 }, ", Pip reading no more than three-quarters of Mira's height")).toEqual([]);
    expect(shown({ x: 0.6, z: 0 }, ', Pip reading clearly smaller than Mira')).toEqual([]);
  });

  it('tells of a prop that shows in a shot whose words keep props out, where it and the camera stand', () => {
    // round 43, C1·S3: an over-the-shoulder behind Sammy, its words "No post or trunk in any border", the trail sign
    // between him and Rosie: "S3 is framed through the signpost, not over Sammy's shoulder"
    const keptOut = (words: string, at: { x: number; z: number }) => {
      const brief = openScene();
      brief.elements.push({
        id: 'ele_0123456789sign',
        name: 'Wooden Trail Sign',
        description: 'A blank plank on a post at the trailhead.',
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      // the sign is the close-up's, not the two-shot's
      brief.shots[1]!.elementIds.push('ele_0123456789sign');
      brief.shots[0]!.description = `Wide: Mira runs across the meadow with the kite, Pip chasing${words}.`;
      const { doc } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 0 } },
          },
          props: { ele_0123456789sign: at },
        },
        brief,
      );
      return shotResults(doc)
        .find((r) => r.shotId === SHOT_A)!
        .issues.filter((i) => i.message.includes('keep props out'));
    };
    // between the pair and the camera
    const shown = keptOut('. No prop anywhere in frame', { x: 0, z: 1.5 });
    expect(shown).toHaveLength(1);
    expect(shown[0]!.code).toBe('plan_mismatch');
    expect(shown[0]!.message).toMatch(
      /the Wooden Trail Sign standing at \(x -?\d+\.\d\d, z 1\.\d\d\) shows in it at its first frame, the camera at \(x -?\d+\.\d\d, z -?\d+\.\d\d\): move the cast/,
    );
    // words that keep nothing out say nothing of it; nor do they of one out of sight
    expect(keptOut('', { x: 0, z: 1.5 })).toEqual([]);
    expect(keptOut('. No prop anywhere in frame', { x: 0, z: 40 })).toEqual([]);
  });

  it("holds a beat's pose after a walk arrives: a trip, then the fall, to the shot's end", () => {
    const { doc, shots } = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: {
            x: -1,
            z: 0,
            facingDeg: 90,
            pose: 'walk',
            toX: 0,
            toZ: 0,
            arriveSec: 1,
            beats: [
              { atSec: 1, pose: 'stumble' },
              { atSec: 2, pose: 'sit_ground' },
            ],
          },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc, { physics: false });
    const at = (sec: number) => a.frame_start + Math.round(sec * 24);
    const headZ = (sec: number) => scene.subject(mira, at(sec))!.head[2];
    const standing = headZ(0.5);
    // pitched forward once the walk has stopped (its settling steps no longer stand it up again): the head
    // well ahead of the feet (she faces rideo +x), and lower (a braced trip, near 30°: rounds 52 and 53)
    const tripped = scene.subject(mira, at(1.4))!;
    expect(tripped.head[0] - tripped.feet[0]).toBeGreaterThan(0.2);
    expect(headZ(1.4)).toBeLessThan(standing - 0.01);
    // on the ground from the fall to the shot's end
    for (const sec of [2.2, 2.6, 2.95]) expect(headZ(sec)).toBeLessThan(standing * 0.7);
  });

  it("frames a prop whole whose words ask a part of it whole: a sign's plank", () => {
    // round 53, C1·S1: "sign centred at 0.50 with the whole plank inside frame and at least a full head height of sky
    // above the post top", the sign none of the shot's subjects, its plank cut by the top border: "No sky headroom
    // above the sign in the establish"
    const framed = (words: string) => {
      const brief = openScene();
      brief.elements.push({
        id: 'ele_0123456789sign',
        name: 'Wooden Trail Sign',
        description: 'A wooden signpost with one blank plank.',
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      brief.shots[0].elementIds.push('ele_0123456789sign');
      Object.assign(brief.shots[0]!, { framing: 'medium', lensMm: 40, description: words });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0.5, facingDeg: 90 }, [PIP]: { x: 0.8, z: 0, facingDeg: 270 } },
          },
          props: { ele_0123456789sign: { x: 0, z: -0.3 } },
        },
        brief,
      );
      const scene = new DeskScene(doc);
      return shots
        .get(SHOT_A)!
        .subjects.filter((id) => scene.isProp(id))
        .map((id) => scene.name(id));
    };
    expect(framed('Medium two-shot, the sign centred, the whole plank inside frame.')).toEqual([
      'Wooden Trail Sign',
    ]);
    expect(framed('Medium two-shot, the whole sign inside frame.')).toEqual(['Wooden Trail Sign']);
    // a part named but not asked whole: none of its subjects
    expect(framed('Medium two-shot, the plank pointing frame right.')).toEqual([]);
    // the camera pulled back so a part of it stands at a side (rounds 68 and 69, C1·S6, framed on Rosie alone: "S6 has
    // no sign in frame")
    expect(
      framed(
        'Locked medium, camera swung left and pulled back so the near end of the blank plank sits inside the LEFT border.',
      ),
    ).toEqual(['Wooden Trail Sign']);
  });

  it('keeps a prop where the blocking pins it: the marks blocked onto it hold', () => {
    const brief = openScene();
    brief.elements.push({
      id: 'ele_0123456789brdg',
      name: 'Wooden footbridge',
      description: 'An arched plank footbridge.',
      kind: 'prop',
    } as SceneBrief['elements'][number]);
    brief.shots[0].elementIds.push('ele_0123456789brdg');
    const bridgeOf = (input: unknown) =>
      (input as { props: { elementId: string; x: number; z: number }[] }).props.find(
        (x) => x.elementId === 'ele_0123456789brdg',
      )!;
    // where a staging without the blocking puts it (what the host blocked round)
    const seen = bridgeOf(planBrief(brief).input.blocking);
    const marks = {
      [SHOT_A]: {
        [MIRA]: { x: seen.x - 4, z: seen.z + 1.5, facingDeg: 90 },
        [PIP]: { x: seen.x, z: seen.z, facingDeg: 90 },
      },
    };
    // unpinned, it moves beside the blocked marks; pinned, it stays where the host saw it
    const moved = bridgeOf(
      planBrief(brief, { blocking: BriefBlockingSchema.parse({ shots: marks }) }).input.blocking,
    );
    expect([moved.x, moved.z]).not.toEqual([seen.x, seen.z]);
    const pinned = BriefBlockingSchema.parse({
      shots: marks,
      props: { ele_0123456789brdg: { x: seen.x, z: seen.z } },
    });
    const kept = bridgeOf(planBrief(brief, { blocking: pinned }).input.blocking);
    expect([kept.x, kept.z]).toEqual([seen.x, seen.z]);
    // Pip stands on its deck
    const { doc, shots } = stagedWith(pinned, brief);
    const f = shots.get(SHOT_A)!.frame_start;
    const pip = actorOf(doc, PIP).id;
    const top = standTop(
      new DeskScene(doc).solidRays(f),
      channel(doc, pip, 'location', 0, f),
      channel(doc, pip, 'location', 1, f),
    );
    expect(top?.label).toBe('Wooden footbridge');
    // a pin of an element the brief does not have is refused
    expect(() => stagedWith({ shots: marks, props: { ele_nobody: { x: 0, z: 0 } } }, brief)).toThrow(
      /props\.ele_nobody: no element 'ele_nobody'/,
    );
  });

  it('runs a stream under a footbridge, across its span and clear of the banks; without one, behind the cast', () => {
    const brief = openScene();
    brief.set.description = 'A forest trail where a stream cuts across the path.';
    const streamOf = (b: SceneBrief) => planBrief(b).set.landmarks.find((l) => l.shape === 'water')!;
    // no bridge: the strip runs across the view behind the cast
    const behind = streamOf(brief);
    expect([behind.width, behind.depth]).toEqual([16, 1.5]);
    expect(behind.z).toBeLessThan(0);
    brief.elements.push({
      id: 'ele_0123456789brdg',
      name: 'Wooden footbridge',
      description: 'An arched plank footbridge over the stream.',
      kind: 'prop',
    } as SceneBrief['elements'][number]);
    brief.shots[0].elementIds.push('ele_0123456789brdg');
    const planned = planBrief(brief);
    const bridge = (
      planned.input.blocking as { props: { elementId: string; x: number; z: number }[] }
    ).props.find((x) => x.elementId === 'ele_0123456789brdg')!;
    const under = planned.set.landmarks.find((l) => l.shape === 'water')!;
    // along z, through the bridge, within its span (0.6 m banks at each end of its 6.12 m)
    expect([under.width, under.depth]).toEqual([1.5, 16]);
    expect(under.z).toBeCloseTo(bridge.z, 3);
    expect(Math.abs(under.x - bridge.x)).toBeLessThanOrEqual(6.12 / 2 - 0.6 - 0.75 + 1e-6);
    // someone on a bank beside the bridge (off its deck): the stream keeps clear of them, within the span
    const pinned = planBrief(brief, {
      blocking: BriefBlockingSchema.parse({
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: bridge.x - 1, z: bridge.z + 1.5, facingDeg: 90 },
            [PIP]: { x: bridge.x + 4, z: bridge.z + 1.5, facingDeg: 270 },
          },
        },
        props: { ele_0123456789brdg: { x: bridge.x, z: bridge.z } },
      }),
    });
    const clear = pinned.set.landmarks.find((l) => l.shape === 'water')!;
    expect(Math.abs(clear.x - (bridge.x - 1))).toBeGreaterThan(0.75 + 0.5);
    expect(Math.abs(clear.x - bridge.x)).toBeLessThanOrEqual(6.12 / 2 - 0.6 - 0.75 + 1e-6);
    expect(clear.z).toBeCloseTo(bridge.z, 3);
  });

  it('builds a footbridge as long as its words make it, never shorter than the stream under it and its banks', () => {
    // the hiking film's round 57: "its deck only a few slow panda steps long", built at its model's 6.12 m, Sammy and
    // Rosie at its two ends 6 m apart, "Two-shot renders as a wide, figures far too small"
    const plannedWith = (set: string, own = 'An arched plank footbridge with a handrail on each side.') => {
      const brief = openScene();
      brief.set.description = set;
      brief.elements.push({
        id: 'ele_0123456789brdg',
        name: 'Wooden Footbridge',
        description: own,
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      brief.shots[0].elementIds.push('ele_0123456789brdg');
      const planned = planBrief(brief);
      const bridge = (
        planned.input.blocking as { props: { elementId: string; x: number; size: number }[] }
      ).props.find((p) => p.elementId === 'ele_0123456789brdg')!;
      return { ...bridge, water: planned.set.landmarks.find((l) => l.shape === 'water') };
    };
    const meadow = 'A wide green meadow on a breezy afternoon.';
    // its model's own length without words of its length, or with words of another thing's
    expect(plannedWith(meadow).size).toBeCloseTo(6.12, 3);
    expect(plannedWith(`${meadow} The path to it is two metres long.`).size).toBeCloseTo(6.12, 3);
    // a few of Mira's steps, each 0.4 of her 1.28 m
    const few = `${meadow} The Wooden Footbridge is a short footbridge, its deck only a few slow steps long.`;
    expect(plannedWith(few).size).toBeCloseTo(3 * 0.4 * 1.28, 2);
    // its own description, in metres
    expect(plannedWith(meadow, 'A 4 m long arched plank footbridge.').size).toBeCloseTo(4, 3);
    // over a stream: the stream and a 0.6 m bank at each end at least, the stream under it
    const stream = 'A forest trail where a stream cuts across the path.';
    const short = plannedWith(`${stream} The footbridge is only a few steps long.`);
    expect(short.size).toBeCloseTo(1.5 + 2 * 0.6, 3);
    expect([short.water!.width, short.water!.depth]).toEqual([1.5, 16]);
    expect(short.water!.x).toBeCloseTo(short.x, 3);
    const long = plannedWith(`${stream} The footbridge is 4 m long.`);
    expect(long.size).toBeCloseTo(4, 3);
    expect(Math.abs(long.water!.x - long.x)).toBeLessThanOrEqual(4 / 2 - 0.6 - 0.75 + 1e-6);
  });

  it('builds a footbridge its words shorten whole, its handrail within the heights its model takes', () => {
    const brief = openScene();
    brief.set.description =
      'A forest trail where a stream cuts across the path. The footbridge is only a few steps long.';
    brief.elements.push({
      id: 'ele_0123456789brdg',
      name: 'Wooden Footbridge',
      description: 'An arched plank footbridge with a handrail on each side.',
      kind: 'prop',
    } as SceneBrief['elements'][number]);
    brief.shots[0].elementIds.push('ele_0123456789brdg');
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -5, z: 3, facingDeg: 90 }, [PIP]: { x: -4, z: 3, facingDeg: 90 } },
        },
        props: { ele_0123456789brdg: { x: 0, z: 0 } },
      },
      brief,
    );
    const rays = new DeskScene(doc).solidRays(shots.get(SHOT_A)!.frame_start);
    // 2.7 m long, scaled whole (0.44 of the model): its deck 1.2 m from its middle, none 1.6 m off
    expect(standTop(rays, 1.2, 0)?.label).toBe('Wooden Footbridge');
    expect(standTop(rays, 1.6, 0)?.label).not.toBe('Wooden Footbridge');
    // its rail over the deck: Mira's 0.95 m × 1.28 / 1.7 would take 1.62 m of the model, which takes 1.5 at most
    const k = 2.7 / 6.12;
    const deck = standTop(rays, 0, 0)!.z;
    const hit = rays.rc.cast([0, -(0.7 - 0.04) * k, 5], [0, 0, -1])!;
    expect(hit.point[2] - deck).toBeCloseTo(1.5 * k, 1);
  });

  it('stands a mark on a footbridge the brief names as a prop, which nobody holds', () => {
    const brief = openScene();
    brief.elements.push({
      id: 'ele_0123456789brdg',
      name: 'Wooden footbridge',
      description: 'An arched plank footbridge over the stream.',
      kind: 'prop',
    } as SceneBrief['elements'][number]);
    const marks = {
      [SHOT_A]: { [MIRA]: { x: -3, z: 2, facingDeg: 90 }, [PIP]: { x: 3, z: 2, facingDeg: 270 } },
    };
    const planned = planBrief(brief, { blocking: BriefBlockingSchema.parse({ shots: marks }) });
    const bridge = (
      planned.input.blocking as { props: { elementId: string; x: number; z: number }[] }
    ).props.find((x) => x.elementId === 'ele_0123456789brdg')!;
    // Pip's mark where the bridge was planned (it then stands a little further on: props keep clear of marks)
    const { doc, shots } = stagedWith(
      {
        shots: { [SHOT_A]: { ...marks[SHOT_A], [PIP]: { x: bridge.x, z: bridge.z + 0.2, facingDeg: 270 } } },
      },
      brief,
    );
    const f = shots.get(SHOT_A)!.frame_start;
    const pip = actorOf(doc, PIP).id;
    const [px, py] = [channel(doc, pip, 'location', 0, f), channel(doc, pip, 'location', 1, f)];
    const top = standTop(new DeskScene(doc).solidRays(f), px, py);
    // on the deck (0.2 m at its ends, 0.9 m in its middle), not on the ground under it
    expect(top?.label).toBe('Wooden footbridge');
    expect(channel(doc, pip, 'location', 2, f)).toBeCloseTo(top!.z, 5);
    expect(top!.z).toBeGreaterThan(0.2);
    expect(checkShots(doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
  });

  it('builds a box much longer than its model as a row of it, and stretches the model to any other', () => {
    // a bush is about as wide as deep: a 6.5 m bank of them is a row of five; a tall thin box takes a pine
    expect(modelLayout([1.4, 1.4, 1], { width: 6.5, depth: 1.2, height: 0.8 })).toEqual({
      copies: 5,
      along: 0,
      size: [1.3, 1.2, 0.8],
    });
    expect(modelLayout([1.4, 1.4, 1], { width: 1.2, depth: 6.5, height: 0.8 })).toMatchObject({
      copies: 5,
      along: 1,
    });
    expect(modelLayout([2.8, 2.8, 7], { width: 1.7, depth: 1.7, height: 6 })).toEqual({
      copies: 1,
      along: 0,
      size: [1.7, 1.7, 6],
    });
    // a wall twice its own length is stretched, not cut into two
    expect(modelLayout([2.5, 0.25, 1.1], { width: 5, depth: 0.25, height: 3 })).toMatchObject({ copies: 1 });
    const { doc } = stagedWith({
      pieces: [
        piece('ferns', {
          label: 'fern bank',
          model: 'bush',
          x: 0,
          z: -3,
          width: 6.5,
          depth: 1.2,
          height: 0.8,
        }),
        piece('gravel', {
          label: 'gravel bank',
          model: 'rock',
          x: -4,
          z: 2,
          width: 3.8,
          depth: 1.4,
          height: 0.12,
        }),
      ],
      shots: { [SHOT_A]: { [MIRA]: { x: -1, z: 0 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } } },
    });
    const box = (id: string) => {
      const f = footprint(doc, new FrameState(doc, 1), docParts(doc), pieceOf(doc, id).id)!;
      return [f.width, f.depth, f.height].map((v) => Math.round(v * 10) / 10);
    };
    const row = pieceOf(doc, 'ferns');
    expect(row.type).toBe('EMPTY');
    expect(doc.listObjects().filter((o) => o.parent === row.id).length).toBeGreaterThanOrEqual(4);
    const [w, d, h] = box('ferns');
    expect(w).toBeGreaterThan(5.5);
    expect(w).toBeLessThan(7);
    expect(d).toBeLessThan(1.5);
    expect(h).toBeLessThan(0.9);
    // the rocks of a gravel bank stay inside the box asked for
    expect(box('gravel').every((v, k) => v <= [3.8, 1.4, 0.12][k] + 0.05)).toBe(true);
    // the copies are the row's own: the row's objects go with it
    const below = (id: string): string[] =>
      doc
        .listObjects()
        .filter((o) => o.parent === id)
        .flatMap((o) => [o.id, ...below(o.id)]);
    const rowObjects = [row.id, ...below(row.id)];
    removeKeeping(doc, [row.id]);
    expect(rowObjects.filter((id) => doc.getObject(id))).toEqual([]);
  });

  it("composes a host's previz: a pointing arm and the head stay in the frame through a push-in", () => {
    const brief = openScene();
    // shot B: a medium close-up of Mira pushing in as she points across the meadow
    Object.assign(brief.shots[1], { framing: 'medium_close', movement: 'push_in' });
    const blocking = {
      shots: {
        [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
        [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'point' } },
      },
    } as const;
    const { doc, shots } = stagedWith(blocking, brief);
    const b = shots.get(SHOT_B)!;
    const scene = new DeskScene(doc);
    const mira = actorOf(doc, MIRA).id;
    for (const f of [b.frame_start, Math.round((b.frame_start + b.frame_end) / 2), b.frame_end]) {
      const view = shotCameraView(scene, b, f)!;
      const sub = scene.subject(mira, f)!;
      // the head's top, and the tip of the arm held out (its bounds' farthest reach at the chest)
      const tip = [sub.bounds.min, sub.bounds.max]
        .flatMap((c) => [
          [c[0], sub.chest[1], sub.chest[2]],
          [sub.chest[0], c[1], sub.chest[2]],
        ])
        .reduce((a, p) =>
          Math.hypot(p[0] - sub.chest[0], p[1] - sub.chest[1]) >
          Math.hypot(a[0] - sub.chest[0], a[1] - sub.chest[1])
            ? p
            : a,
        );
      for (const p of [sub.head, tip]) {
        const q = projectPoint(view, p as [number, number, number]);
        expect(Math.abs(q.x), `frame ${f}`).toBeLessThanOrEqual(0.96);
        expect(q.y, `frame ${f}`).toBeLessThanOrEqual(0.96);
      }
    }
  });

  it("frames a host's wide shot on the set pieces its words name", () => {
    const brief = openScene();
    brief.shots[0].description = 'Wide: Mira runs past the tall pine toward the pond, Pip at her heels.';
    const { doc, shots } = stagedWith(
      {
        pieces: [
          piece('pine', {
            label: 'tall pine',
            model: 'pine_tree',
            x: 3,
            z: -3,
            width: 1.5,
            depth: 1.5,
            height: 8,
          }),
          piece('stump', {
            label: 'old stump',
            model: 'tree_stump',
            x: -4,
            z: -3,
            width: 0.6,
            depth: 0.6,
            height: 0.5,
          }),
        ],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
        },
      },
      brief,
    );
    const subjects = shots.get(SHOT_A)!.subjects;
    expect(subjects).toContain(pieceOf(doc, 'pine').id);
    expect(subjects).not.toContain(pieceOf(doc, 'stump').id);
    // where its first clause stands the camera is not what it frames (round 18: "Wide at panda eye height
    // from the fern bank" framed the bank too); a piece named after it still is
    const placed = openScene();
    placed.shots[0].description =
      'Wide at eye height from the old stump, uphill frame right: Mira runs past the tall pine toward the pond.';
    const from = stagedWith(
      {
        pieces: [
          piece('pine', {
            label: 'tall pine',
            model: 'pine_tree',
            x: 3,
            z: -3,
            width: 1.5,
            depth: 1.5,
            height: 8,
          }),
          piece('stump', {
            label: 'old stump',
            model: 'tree_stump',
            x: -4,
            z: -3,
            width: 0.6,
            depth: 0.6,
            height: 0.5,
          }),
        ],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
        },
      },
      placed,
    );
    const framed = from.shots.get(SHOT_A)!.subjects;
    expect(framed).toContain(pieceOf(from.doc, 'pine').id);
    expect(framed).not.toContain(pieceOf(from.doc, 'stump').id);
    // nor a side of the set its words film from, anywhere in them (round 66's C2·S7: "tracking follow from the
    // fern-bank side but swung 40° further up-trail" framed the bank, the follow carrying the camera two thirds as far
    // as the pair walked, the pair a fifth of the frame high)
    const sided = openScene();
    sided.shots[0].description =
      'Wide at eye height, tracking follow from the old-stump side: Mira runs past the tall pine toward the pond.';
    const side = stagedWith(
      {
        pieces: [
          piece('pine', {
            label: 'tall pine',
            model: 'pine_tree',
            x: 3,
            z: -3,
            width: 1.5,
            depth: 1.5,
            height: 8,
          }),
          piece('stump', {
            label: 'old stump',
            model: 'tree_stump',
            x: -4,
            z: -3,
            width: 0.6,
            depth: 0.6,
            height: 0.5,
          }),
        ],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
        },
      },
      sided,
    );
    expect(side.shots.get(SHOT_A)!.subjects).toContain(pieceOf(side.doc, 'pine').id);
    expect(side.shots.get(SHOT_A)!.subjects).not.toContain(pieceOf(side.doc, 'stump').id);
  });

  it("frames a host's wide shot on a piece its words name in one sentence, not on words scattered over sentences", () => {
    // the hiking film's round 46, C2·S1: "Tight wide at panda eye height, uphill frame right. Hero pine frame right
    // with a thick root" named the 5.5 m "uphill pine" behind the pair, framed whole: "a very wide frame"
    const brief = openScene();
    brief.shots[0].description =
      'Wide at eye height, uphill frame right. Mira trips on the pine root, Pip at her heels.';
    const { doc, shots } = stagedWith(
      {
        pieces: [
          piece('uphill', {
            label: 'uphill pine',
            model: 'tall_pine',
            x: 3,
            z: -3,
            width: 0.6,
            depth: 0.6,
            height: 6,
          }),
          piece('root', {
            label: 'pine root',
            model: 'tree_root',
            x: 0,
            z: -0.6,
            width: 1.6,
            depth: 0.26,
            height: 0.3,
          }),
        ],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2, z: 0.3, facingDeg: 90 } },
        },
      },
      brief,
    );
    const subjects = shots.get(SHOT_A)!.subjects;
    expect(subjects).toContain(pieceOf(doc, 'root').id);
    expect(subjects).not.toContain(pieceOf(doc, 'uphill').id);
  });

  it("stands a host's wide its words tighten nearer, a share of a wide's frame", () => {
    // the hiking film's rounds 45 and 46, C2·S1: "Tight wide at panda eye height", the trip at a wide's size, "both
    // figures sit small in the lower centre of a very wide frame"
    const reach = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        description,
        action: '',
        elementIds: ['ele_0123456789mead'],
        movement: 'static',
        move: 'locked_off',
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const cam = new DeskScene(doc).camera(a.camera!, a.frame_start)!;
      return Math.hypot(cam.position[0], cam.position[1], cam.position[2] - 0.8);
    };
    const tight = reach('Tight wide at eye height: Mira and Pip face each other on the meadow.');
    const wide = reach('Wide at eye height: Mira and Pip face each other on the meadow.');
    expect(tight / wide).toBeGreaterThan(0.65);
    expect(tight / wide).toBeLessThan(0.85);
  });

  it("stands a host's camera low where its words drop it to knee height", () => {
    // the hiking film's round 72, C2·S7: "tracking follow … dropped to knee height", staged at 1.5 m, "The camera also
    // reads at standing height, not the planned knee height"
    const stood = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        description,
        action: '',
        elementIds: ['ele_0123456789mead'],
        framing: 'wide',
        movement: 'static',
        move: 'locked_off',
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      return { height: a.height, z: new DeskScene(doc).camera(a.camera!, a.frame_start)!.position[2] };
    };
    const low = stood(
      'Wide two-shot, 24 mm, dropped to knee height: Mira and Pip face each other on the meadow.',
    );
    const level = stood('Wide two-shot, 24 mm: Mira and Pip face each other on the meadow.');
    expect(low.height).toBe('low');
    expect(level.height).toBeNull();
    expect(low.z).toBeLessThan(0.6);
    expect(level.z).toBeGreaterThan(1.2);
  });

  it("frames a host's wide shot on the props its elements stage too, and a brief without a blocking as before", () => {
    const brief = openScene();
    brief.elements.push({
      id: 'ele_0123456789sign',
      name: 'Wooden trail sign',
      description: 'A plank on a post at the trailhead.',
      kind: 'prop',
    } as SceneBrief['elements'][number]);
    brief.shots[0].elementIds = [...brief.shots[0].elementIds, 'ele_0123456789sign'];
    const sign = (doc: SceneDoc) =>
      doc.listObjects().find((o) => prop(o, DESK_PROPS.elementId) === 'ele_0123456789sign')!.id;
    const marks = {
      shots: { [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } } },
    };
    const hosted = stagedWith(marks, brief);
    const a = hosted.shots.get(SHOT_A)!;
    expect(a.subjects).toContain(sign(hosted.doc));
    const view = shotCameraView(new DeskScene(hosted.doc), a, a.frame_start)!;
    const at = projectPoint(view, new DeskScene(hosted.doc).subject(sign(hosted.doc), a.frame_start)!.center);
    expect(Math.abs(at.x)).toBeLessThanOrEqual(1);
    // a brief staged without a host's blocking frames its cast alone, as it always did
    const plain = SceneDoc.create({ empty: true });
    stageBrief(plain, brief);
    expect(hostShots(plain, brief.id).get(SHOT_A)!.subjects).not.toContain(sign(plain));
  });

  it("frames a prop its full shot's words place at a side of the frame, not a medium's", () => {
    // the hiking film's rounds 26 to 35, C1·S5: a medium-wide, "The signpost holds a fixed position at the left
    // border", framed on the cast alone: "Signpost missing from S5 entirely"
    const framed = (framing: 'full' | 'medium', description: string) => {
      const brief = openScene();
      brief.elements.push({
        id: 'ele_0123456789sign',
        name: 'Wooden trail sign',
        description: 'A plank on a post at the trailhead.',
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      Object.assign(brief.shots[0]!, {
        framing,
        description,
        elementIds: [...brief.shots[0]!.elementIds, 'ele_0123456789sign'],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
          },
          props: { ele_0123456789sign: { x: -2.4, z: 0.3 } },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const sign = doc.listObjects().find((o) => prop(o, DESK_PROPS.elementId) === 'ele_0123456789sign')!.id;
      const view = shotCameraView(new DeskScene(doc), a, a.frame_start)!;
      return {
        subject: a.subjects.includes(sign),
        x: projectPoint(view, new DeskScene(doc).subject(sign, a.frame_start)!.center).x,
      };
    };
    const PLACED = 'Full shot of the two; the signpost holds a fixed position at the left border.';
    const placed = framed('full', PLACED);
    expect(placed.subject).toBe(true);
    expect(placed.x).toBeGreaterThan(-1);
    expect(placed.x).toBeLessThan(0);
    // a medium's words place what it frames in part ("the post's upper section inside the LEFT border"), and words
    // that place it nowhere frame the cast alone
    expect(framed('medium', PLACED.replace('Full shot', 'Medium')).subject).toBe(false);
    expect(framed('full', 'Full shot of the two by the signpost.').subject).toBe(false);
  });

  it('times a walk to arrive before its shot ends and hold there, and refuses an arrival without a walk', () => {
    const walk = { x: -3, z: 0, facingDeg: 90, pose: 'walk', toX: 0, toZ: 0 } as const;
    const { doc, shots } = stagedWith({
      shots: {
        [SHOT_A]: { [MIRA]: { ...walk, arriveSec: 1.5 }, [PIP]: { x: 2.5, z: -1, facingDeg: 270 } },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const x = (frame: number) => channel(doc, mira, 'location', 0, frame);
    // at the walk's end by 1.5 s (36 frames), and still there when the shot ends
    expect(x(a.frame_start + 37)).toBeCloseTo(0, 1);
    expect(x(a.frame_end)).toBeCloseTo(0, 1);
    expect(x(a.frame_start + 12)).toBeLessThan(-0.5);
    // an arrival times a walk, inside its shot (3 s)
    const arrive = (mark: object) => refusal({ shots: { [SHOT_A]: { [MIRA]: mark } } });
    expect(arrive({ x: 0, z: 0, arriveSec: 1 })).toMatch(/does not walk in the shot: arriveSec times a walk/);
    expect(arrive({ ...walk, arriveSec: 3 })).toMatch(/arrives at 3 s, past the shot's 3 s/);
  });

  it('closes a hug on what it hugs by its geometry, and warns of a hug of nothing', () => {
    // a post 0.3 m thick a metre beyond Mira's mark, facing it (rideo −z is away from the audience)
    const { doc, shots, report } = stagedWith({
      pieces: [piece('post', { label: 'old post', x: 0, z: -1, width: 0.3, depth: 0.3, height: 2.5 })],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 180, pose: 'hug' },
          [PIP]: { x: 2, z: 0, facingDeg: 270 },
        },
        [SHOT_B]: { [MIRA]: { x: -2, z: 1, facingDeg: 0, pose: 'hug' } },
      },
    });
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const sub = scene.subject(actorOf(doc, MIRA).id, a.frame_start)!;
    const rays = scene.solidRays(a.frame_start);
    const hit = rays.rc.cast(sub.chest, [sub.facing[0], sub.facing[1], 0], 2)!;
    // her chest a body's depth (9 % of her 1.28 m) from the post's face
    expect(hit.distance).toBeCloseTo(0.09 * sub.height, 1);
    expect(report.warnings.some((w) => /^Mira hugs nothing within reach in /.test(w))).toBe(true);
  });

  it("films a host's walk across its path, and a hug from the audience's side", () => {
    const cameraAt = (doc: SceneDoc, shot: ShotData) => {
      const m = new FrameState(doc, shot.frame_start).world(shot.camera!)!;
      return [m[12], m[13], m[14]] as const;
    };
    // Mira walks 4 m to the right (rideo +x) across shot A: the camera stands in front of the set
    // (editor −y), looking across her path, not along it
    const walk = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -2, z: 0, facingDeg: 90, pose: 'walk', toX: 2, toZ: 0 },
          [PIP]: { x: 0, z: -1.5, facingDeg: 90 },
        },
      },
    });
    const a = walk.shots.get(SHOT_A)!;
    const c = cameraAt(walk.doc, a);
    const mira = actorOf(walk.doc, MIRA).id;
    const mid = new DeskScene(walk.doc).subject(mira, Math.round((a.frame_start + a.frame_end) / 2))!.feet;
    expect(c[1]).toBeLessThan(mid[1] - 2);
    expect(Math.abs(c[0] - mid[0])).toBeLessThan(Math.abs(c[1] - mid[1]));
    // Mira walks 2 m past Pip, who waits upstage: the walk's way, not half of it (he does not travel); a
    // shot with no planned layout, so its camera is the travel's alone
    const unplanned = openScene();
    unplanned.shots[0]!.layout = [];
    const past = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'walk', toX: 1, toZ: 0 },
            [PIP]: { x: 0, z: -1.5, facingDeg: 180 },
          },
        },
      },
      unplanned,
    );
    const pa = past.shots.get(SHOT_A)!;
    const pc = cameraAt(past.doc, pa);
    const pm = new DeskScene(past.doc).subject(
      actorOf(past.doc, MIRA).id,
      Math.round((pa.frame_start + pa.frame_end) / 2),
    )!.feet;
    expect(pc[1]).toBeLessThan(pm[1] - 1.5);
    expect(Math.abs(pc[0] - pm[0])).toBeLessThan(Math.abs(pc[1] - pm[1]));
    // Mira, alone in shot B, hugs a post to her right (she faces rideo +x): the camera stands at her side
    // the audience sees (editor −y), across from her, not beyond the post (which hides her) nor behind her
    const hug = stagedWith({
      pieces: [piece('post', { label: 'old post', x: 0.45, z: 0, width: 0.3, depth: 0.3, height: 2.5 })],
      shots: {
        [SHOT_A]: { [MIRA]: { x: -2, z: 1, facingDeg: 90 }, [PIP]: { x: -1, z: 1, facingDeg: 270 } },
        [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'hug' } },
      },
    });
    const h = hug.shots.get(SHOT_B)!;
    expect(h.angle).toBe('profile_right');
    const hc = cameraAt(hug.doc, h);
    const at = new DeskScene(hug.doc).subject(actorOf(hug.doc, MIRA).id, h.frame_start)!.feet;
    expect(hc[1]).toBeLessThan(at[1] - 1);
    expect(Math.abs(hc[0] - at[0])).toBeLessThan(Math.abs(hc[1] - at[1]));
  });

  it('frames a medium whose words ask for a full figure head to toe, its feet inside the frame', () => {
    const framedFeet = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, { framing: 'medium', movement: 'static', move: null, description });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -2, z: 1, facingDeg: 90 }, [PIP]: { x: -1, z: 1, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 0 } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      const view = shotCameraView(scene, b, b.frame_start)!;
      const mira = scene.subject(actorOf(doc, MIRA).id, b.frame_start)!;
      return {
        framing: b.framing,
        feet: projectPoint(view, mira.feet).y,
        eyes: projectPoint(view, mira.eyes).y,
      };
    };
    // "medium full": the feet in, with room under them, and the eyes in
    const full = framedFeet('Medium full of Mira at the gate, framed from the grass below her boots.');
    expect(full.framing).toBe('full');
    expect(full.feet).toBeGreaterThan(-0.95);
    expect(full.eyes).toBeLessThan(0.95);
    // a plain medium cuts her above the feet
    expect(framedFeet('Medium of Mira at the gate.').feet).toBeLessThan(-1);
  });

  it('films a body a rail crosses from where no bar does: turned round it, else raised, looking down', () => {
    const staged = (pieces: BriefBlockingInput['pieces']) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, { framing: 'medium', movement: 'static', move: null });
      const { doc, shots } = stagedWith(
        {
          pieces,
          shots: {
            [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 90 }, [PIP]: { x: 2, z: 0, facingDeg: 270 } },
            // the two-shot's line runs along rideo x, its camera at the front; Mira faces the audience
            // (rideo +z), alone in shot B
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 0 } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const m = new FrameState(doc, b.frame_start).world(b.camera!)!;
      const cam: [number, number, number] = [m[12]!, m[13]!, m[14]!];
      const scene = new DeskScene(doc);
      const mira = scene.subject(actorOf(doc, MIRA).id, b.frame_start)!;
      const rays = scene.solidRays(b.frame_start);
      // her body from her chest to her eyes, every 2 cm
      let seen = true;
      for (let t = 0; t <= 1.0001; t += 0.02 / (mira.eyes[2] - mira.chest[2])) {
        const p: [number, number, number] = [0, 1, 2].map(
          (i) => mira.chest[i]! + (mira.eyes[i]! - mira.chest[i]!) * Math.min(1, t),
        ) as [number, number, number];
        if (hiddenBehind(rays, cam, [p])) seen = false;
      }
      return { height: cam[2], eyes: mira.eyes[2], seen };
    };
    // at her eyes' height with nothing in the way
    const open = staged([]);
    expect(Math.abs(open.height - open.eyes)).toBeLessThan(0.15);
    expect(open.seen).toBe(true);
    // a straight post-and-rail fence 0.6 m in front of her (1.27 m tall: chest 0.91 m, eyes 1.16 m): seen whole
    // past it (from rideo's 35° three-quarter its top rail crossed her from every turn round her, and the camera
    // rose over it; from a host's 50° it runs under her chest; the rise over a rail: the footbridge's deck below)
    const fenced = staged([
      piece('fence', {
        label: 'rail fence',
        model: 'rail_fence',
        x: 0,
        z: 0.6,
        width: 6,
        depth: 0.1,
        height: 1.18,
      }),
    ]);
    expect(fenced.seen).toBe(true);
    // on the crown of an arched footbridge, facing the audience: its handrail across her; the camera turns
    // toward an end of the bridge, where the rail runs lower
    const bridged = staged([
      piece('bridge', {
        label: 'wooden footbridge',
        model: 'footbridge',
        x: 0,
        z: 0,
        width: 6,
        depth: 1.4,
        height: 2,
      }),
    ]);
    expect(bridged.seen).toBe(true);
  });

  it('keeps the line through where one of the pair last stood in a shot that puts it away', () => {
    const brief = openScene();
    Object.assign(brief.shots[1]!, { framing: 'medium', movement: 'static', move: null, layout: [] });
    const { doc, shots } = stagedWith(
      {
        shots: {
          // the two-shot: the line along rideo x through z 0, its camera at the front of the set
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
          // Mira alone (Pip put away), facing upstage: her front three-quarter would stand behind the set
          [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 180 } },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const b = shots.get(SHOT_B)!;
    const scene = new DeskScene(doc);
    expect(scene.subject(actorOf(doc, PIP).id, b.frame_start)!.hidden).toBe(true);
    const camY = (shot: ShotData) => new FrameState(doc, shot.frame_start).world(shot.camera!)![13]!;
    const at = scene.subject(actorOf(doc, MIRA).id, b.frame_start)!.feet;
    // both cameras at the front of the set (editor −y), on the line's one side
    expect(camY(a)).toBeLessThan(at[1] - 0.5);
    expect(camY(b)).toBeLessThan(at[1] - 0.5);
  });

  it('steps a camera aside so a post does not stand right behind a head', () => {
    const shotsOf = (pieces: BriefBlockingInput['pieces']) =>
      stagedWith({
        pieces,
        shots: {
          [SHOT_A]: { [MIRA]: { x: -2, z: 1, facingDeg: 90 }, [PIP]: { x: -1, z: 1, facingDeg: 270 } },
          [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 0 } },
        },
      });
    const look = (doc: SceneDoc, shot: ShotData) => {
      const m = new FrameState(doc, shot.frame_start).world(shot.camera!)!;
      const scene = new DeskScene(doc);
      const eyes = scene.subject(actorOf(doc, MIRA).id, shot.frame_start)!.eyes;
      const d = [eyes[0] - m[12], eyes[1] - m[13], eyes[2] - m[14]];
      const n = Math.hypot(d[0]!, d[1]!, d[2]!);
      return { scene, eyes, dir: d.map((v) => v / n) as [number, number, number] };
    };
    // where shot B's camera looks at Mira without the post
    const plain = shotsOf([]);
    const { eyes, dir } = look(plain.doc, plain.shots.get(SHOT_B)!);
    // a post 1.5 m right behind her head from there (rideo z is editor −y)
    const at = [eyes[0] + dir[0] * 1.5, eyes[1] + dir[1] * 1.5];
    const withPost = shotsOf([
      piece('post', { label: 'sign post', x: at[0], z: -at[1]!, width: 0.15, depth: 0.15, height: 3 }),
    ]);
    const b = withPost.shots.get(SHOT_B)!;
    const seen = look(withPost.doc, b);
    const from: [number, number, number] = [
      seen.eyes[0] + seen.dir[0] * 0.2,
      seen.eyes[1] + seen.dir[1] * 0.2,
      seen.eyes[2] + seen.dir[2] * 0.2,
    ];
    expect(seen.scene.solidRays(b.frame_start).rc.cast(from, seen.dir, 4)).toBeNull();
  });

  it("sinks a host's flat natural piece into the ground, its top where asked", () => {
    const { doc } = stagedWith({
      pieces: [
        piece('bank', {
          label: 'far gravel bank',
          model: 'rock',
          x: 2,
          z: 0.7,
          width: 2.7,
          depth: 2,
          height: 0.18,
        }),
      ],
      shots: { [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 90 }, [PIP]: { x: -1, z: 1, facingDeg: 90 } } },
    });
    const bank = pieceOf(doc, 'bank');
    const fs = new FrameState(doc, doc.getScene().frame_start);
    let min = Infinity;
    let max = -Infinity;
    for (const o of doc.listObjects())
      if (o.type === 'MESH' && (o.id === bank.id || doc.isAncestor(bank.id, o.id))) {
        const m = doc.getMesh(o.data!)!;
        const w = fs.world(o.id)!;
        for (let i = 0; i < m.positions.length; i += 3) {
          const z = transformPoint3(w, [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!])[2];
          min = Math.min(min, z);
          max = Math.max(max, z);
        }
      }
    // its top as asked, its lower half under the ground: an outcrop, not a slab laid on it
    expect(max).toBeCloseTo(0.18, 2);
    expect(min).toBeLessThan(-0.1);
  });

  it("builds a host's narrow tree at its natural proportions, its trunk on the mark a hug holds", () => {
    const { doc, report } = stagedWith({
      pieces: [
        piece('pine', {
          label: 'trail pine',
          model: 'tall_pine',
          x: 1.5,
          z: -1,
          width: 0.8,
          depth: 0.8,
          height: 6,
        }),
      ],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 1.15, z: -1, facingDeg: 90, pose: 'hug' },
          [PIP]: { x: -2, z: 1, facingDeg: 90 },
        },
      },
    });
    const pine = pieceOf(doc, 'pine');
    // its trunk's foot on the mark: rideo (1.5, −1) is editor (1.5, 1)
    expect(pine.location[0]).toBeCloseTo(1.5, 3);
    expect(pine.location[1]).toBeCloseTo(1, 3);
    // its crown as wide as a 6 m pine's (3.9 m at 9 m), not 0.8 m
    const f = footprint(doc, new FrameState(doc, doc.getScene().frame_start), docParts(doc), pine.id)!;
    expect(f.width).toBeGreaterThan(2.2);
    // the hug holds it
    expect(report.warnings.filter((w) => /nothing within reach/.test(w))).toEqual([]);
    // a tree root's thick end on its mark too, turned as asked (90°: running away from the audience)
    const root = stagedWith({
      pieces: [
        piece('root', {
          label: 'pine root',
          model: 'tree_root',
          x: 1.5,
          z: -1,
          width: 1.6,
          depth: 0.45,
          height: 0.29,
          rotationDeg: 90,
        }),
      ],
      shots: { [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2, z: 1, facingDeg: 90 } } },
    });
    const r = pieceOf(root.doc, 'root');
    expect([r.location[0], r.location[1]].map((v) => +v.toFixed(3))).toEqual([1.5, 1]);
    expect(r.rotation_euler[2]).toBeCloseTo(Math.PI / 2, 5);
  });

  it('wraps a hug round the trunk it holds, one hand past each side', () => {
    // a post 0.3 m thick a metre beyond Mira's mark, facing it
    const { doc, shots } = stagedWith({
      pieces: [piece('post', { label: 'old post', x: 0, z: -1, width: 0.3, depth: 0.3, height: 2.5 })],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 180, pose: 'hug' },
          [PIP]: { x: 2, z: 0, facingDeg: 270 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    for (const f of [a.frame_start, Math.round((a.frame_start + a.frame_end) / 2), a.frame_end]) {
      const fs = new FrameState(doc, f);
      const hands = (['L', 'R'] as const).map((side) => handPoint(doc, mira, side, f, fs));
      // the post's axis is at editor (0, 1) (rideo z −1 is editor y +1): each hand by its side, a hand's
      // thickness off its 0.15 m radius, at about the chest's height
      for (const h of hands) {
        const r = Math.hypot(h[0], h[1] - 1);
        expect(r).toBeGreaterThan(0.12);
        expect(r).toBeLessThan(0.3);
      }
      // one each side of the post (her left is editor −x as she faces −z in rideo, editor +y)
      expect(Math.sign(hands[0]![0])).not.toBe(Math.sign(hands[1]![0]));
      // past its front: level with its axis or beyond it
      for (const h of hands) expect(h[1]).toBeGreaterThan(0.9);
    }
  });

  it('keeps an offered hand joined while the one who took it moves', () => {
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    // the boy takes Mira's hand and steps 0.5 m beside her as she leads him (shot A, 3 s)
    const { doc, shots, report } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'offer_hand' },
            [PIP]: { x: 0.6, z: 0.1, facingDeg: 270, pose: 'reach', toX: 0.6, toZ: 0.6 },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    for (const sec of [0.5, 1.5, 2.5]) {
      const f = a.frame_start + Math.round(sec * 24);
      const fs = new FrameState(doc, f);
      const offered = handPoint(doc, mira, 'R', f, fs);
      const gap = Math.min(
        ...(['L', 'R'] as const).map((side) => {
          const h = handPoint(doc, pip, side, f, fs);
          return Math.hypot(h[0] - offered[0], h[1] - offered[1], h[2] - offered[2]);
        }),
      );
      expect(gap, `${sec} s`).toBeLessThan(0.1);
      // he takes her right hand with his left (the nearer); the right his reach holds out hangs at his side
      const free = handPoint(doc, pip, 'R', f, fs);
      const sub = new DeskScene(doc).subject(pip, f)!;
      expect(free[2], `${sec} s`).toBeLessThan(sub.chest[2] - 0.15);
      expect(Math.hypot(free[0] - sub.chest[0], free[1] - sub.chest[1]), `${sec} s`).toBeLessThan(0.35);
    }
    expect(report.warnings.filter((w) => /hands in/.test(w))).toEqual([]);
  });

  it('lets nobody take an offered hand that its words keep clear of whom it is offered to', () => {
    // round 64's C3·S7: Rosie's hand offered to Sammy as he steps off the deck, "the open palm held a full
    // head-width clear of his silhouette. The silhouettes never touch or overlap", taken all along, his arm held out
    // to it from the deck: "Offered palm meets Sammy's hand — silhouettes touch"
    const offered = (description: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      brief.shots[0]!.description = description;
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'offer_hand', beats: [{ atSec: 0, lookAt: PIP }] },
              [PIP]: {
                x: 1.2,
                z: 0,
                facingDeg: 270,
                pose: 'walk',
                toX: 0.6,
                toZ: 0,
                arriveSec: 1.5,
                beats: [{ atSec: 1.5, pose: 'stand' }],
              },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const pip = actorOf(doc, PIP).id;
      return [0.2, 2.5].map((sec) => {
        const f = a.frame_start + Math.round(sec * 24);
        const fs = new FrameState(doc, f);
        const hand = handPoint(doc, mira, 'R', f, fs);
        const sub = new DeskScene(doc).subject(pip, f)!;
        return {
          gap: Math.min(
            ...(['L', 'R'] as const).map((side) => {
              const h = handPoint(doc, pip, side, f, fs);
              return Math.hypot(h[0] - hand[0], h[1] - hand[1], h[2] - hand[2]);
            }),
          ),
          // how far his hands are held out from his chest, across the floor
          out: Math.max(
            ...(['L', 'R'] as const).map((side) => {
              const h = handPoint(doc, pip, side, f, fs);
              return Math.hypot(h[0] - sub.chest[0], h[1] - sub.chest[1]);
            }),
          ),
        };
      });
    };
    // words that do not keep it clear: he takes it all along, his arm held out to it from his walk in
    const [walking, stood] = offered('Mira offers the boy her hand as he steps off the deck.');
    expect(walking!.out).toBeGreaterThan(0.4);
    expect(stood!.gap).toBeLessThan(0.1);
    // words that keep it clear: his hands stay at his sides, hers held out toward him, apart from his
    const clear = offered(
      'Mira offers the boy her hand, the open palm held a full head-width clear of his silhouette. The silhouettes never touch or overlap.',
    );
    for (const x of clear) {
      expect(x.gap).toBeGreaterThan(0.15);
      expect(x.out).toBeLessThan(0.35);
    }
  });

  it('leans in one holding a hand out that its words lean in, by name, the hands still joined', () => {
    // round 29, C2·S5: "Rosie leans in close with bent elbow and open palm", staged bolt upright, "No lean-in: the paw
    // beat is a long straight-armed reach"
    const held = (action: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      brief.shots[0]!.action = action;
      const { doc, shots, report } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'offer_hand' },
              [PIP]: {
                x: 0.7,
                z: 0,
                facingDeg: 270,
                pose: 'sit_ground',
                beats: [{ atSec: 0.5, pose: 'reach' }],
              },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const f = a.frame_start + Math.round(2 * 24);
      const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
      const fs = new FrameState(doc, f);
      const offered = handPoint(doc, mira, 'R', f, fs);
      const gap = Math.min(
        ...(['L', 'R'] as const).map((side) => {
          const h = handPoint(doc, pip, side, f, fs);
          return Math.hypot(h[0] - offered[0], h[1] - offered[1], h[2] - offered[2]);
        }),
      );
      return {
        mira: channel(doc, mira, 'rotation_euler', 0, f),
        pip: channel(doc, pip, 'rotation_euler', 0, f),
        gap,
        report,
      };
    };
    const upright = held('Mira offers her hand and Pip takes it.');
    const leant = held('Mira leans in close with a bent elbow, her palm open; Pip takes her hand.');
    expect(upright.mira).toBeCloseTo(0, 6);
    expect(leant.mira).toBeCloseTo((15 * Math.PI) / 180, 3);
    // Pip, who reaches seated, is not leaned
    expect(leant.pip).toBeCloseTo(0, 6);
    expect(leant.gap).toBeLessThan(0.1);
    expect(leant.report.warnings.filter((w) => /hands in/.test(w))).toEqual([]);
  });

  it("joins an offered hand with the other's nearer hand, halfway between them", () => {
    const brief = openScene();
    // Pip a boy, sitting on the ground in front of Mira, who offers her hand
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    const { doc, shots, report } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'offer_hand' },
            [PIP]: {
              x: 0.55,
              z: 0,
              facingDeg: 270,
              pose: 'sit_ground',
              beats: [{ atSec: 1, pose: 'reach' }],
            },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    const late = a.frame_start + 2 * 24;
    const fs = new FrameState(doc, late);
    const offered = handPoint(doc, mira, 'R', late, fs);
    const taken = (['L', 'R'] as const).map((side) => handPoint(doc, pip, side, late, fs));
    const gap = Math.min(
      ...taken.map((h) => Math.hypot(h[0] - offered[0], h[1] - offered[1], h[2] - offered[2])),
    );
    expect(gap).toBeLessThan(0.06);
    expect(report.warnings.filter((w) => /hands in/.test(w))).toEqual([]);
  });

  it("turns a host's camera that would cut to its subjects at the same angle, and leaves a plain brief's", () => {
    const brief = openScene();
    // shot B: a second wide of the same pair, cut to from shot A, both facing the audience
    const facingUs = [
      { castId: MIRA, side: 'left' as const, facing: 'camera' as const },
      { castId: PIP, side: 'right' as const, facing: 'camera' as const },
    ];
    brief.shots[0]!.layout = facingUs;
    Object.assign(brief.shots[1], {
      castIds: [MIRA, PIP],
      layout: facingUs,
      framing: 'wide',
      movement: 'static',
    });
    const still = { [MIRA]: { x: -1, z: 0, facingDeg: 0 }, [PIP]: { x: 1, z: 0, facingDeg: 0 } };
    const jumps = (doc: SceneDoc, shots: Map<string, ShotData>) =>
      jumpCut(new DeskScene(doc), shots.get(SHOT_A)!, shots.get(SHOT_B)!);
    const hosted = stagedWith({ shots: { [SHOT_A]: still, [SHOT_B]: still } }, brief);
    expect(jumps(hosted.doc, hosted.shots)).toBeNull();
    const plain = SceneDoc.create({ empty: true });
    stageBrief(plain, brief);
    expect(jumps(plain, hostShots(plain, brief.id))).not.toBeNull();
  });

  it("keeps a host's two facing each other in their planned profiles rather than turn one's face from the lens", () => {
    const brief = openScene();
    // shot B: a second wide of the same pair facing each other: any turn off the jump cut turns one's face more than
    // 110° from the lens (round 22: a jump cut reads worse than a facing a little off the plan, not than a face lost)
    Object.assign(brief.shots[1], {
      castIds: [MIRA, PIP],
      layout: brief.shots[0].layout,
      framing: 'wide',
      movement: 'static',
    });
    const still = { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } };
    const { doc, shots } = stagedWith({ shots: { [SHOT_A]: still, [SHOT_B]: still } }, brief);
    const b = shots.get(SHOT_B)!;
    const scene = new DeskScene(doc);
    for (const id of [MIRA, PIP]) {
      const sub = scene.subject(actorOf(doc, id).id, b.frame_end)!;
      const cam = scene.camera(b.camera!, b.frame_end)!;
      const to = [cam.position[0] - sub.feet[0], cam.position[1] - sub.feet[1]];
      const face = sub.face ?? sub.facing;
      const cos = (face[0] * to[0] + face[1] * to[1]) / Math.hypot(to[0], to[1]);
      expect((Math.acos(cos) * 180) / Math.PI, id).toBeLessThan(110);
    }
    // and the cut is none: B is pulled back along its line (JUMP_RESIZE), a change of size (round 23's footbridge
    // deck: "S4 to S5 is a jump cut on the same subject")
    const a = shots.get(SHOT_A)!;
    expect(jumpCut(scene, a, b)).toBeNull();
    const reach = (shot: typeof a, frame: number) => {
      const cam = scene.camera(shot.camera!, frame)!;
      const feet = [MIRA, PIP].map((id) => scene.subject(actorOf(doc, id).id, frame)!.feet);
      const mid = [(feet[0]![0] + feet[1]![0]) / 2, (feet[0]![1] + feet[1]![1]) / 2];
      return Math.hypot(cam.position[0] - mid[0]!, cam.position[1] - mid[1]!);
    };
    expect(reach(b, b.frame_start) / reach(a, a.frame_end)).toBeGreaterThan(1.3);
  });

  it("keeps as solved a host's cut its words open on the last frame of the shot before: no jump cut to vary", () => {
    // the hiking film's round 46, C2·S6: "First frame identical to C2·S5's last", pulled back half again off C2·S5 as
    // no turn cleared the pine, "S6 opens much wider from a different height"
    const staged = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1], {
        castIds: [MIRA, PIP],
        layout: brief.shots[0].layout,
        framing: 'wide',
        movement: 'static',
        move: null,
        lensMm: null,
        description,
      });
      const still = { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } };
      const { doc, shots } = stagedWith({ shots: { [SHOT_A]: still, [SHOT_B]: still } }, brief);
      const scene = new DeskScene(doc);
      const b = shots.get(SHOT_B)!;
      const cam = scene.camera(b.camera!, b.frame_start)!;
      return {
        continuity: b.continuity,
        // how far its camera stands from the middle of the pair (on the floor)
        reach: Math.hypot(cam.position[0], cam.position[1]),
        jumps: checkShots(doc).issues.filter((i) => i.code === 'jump_cut'),
      };
    };
    // cut to afresh: pulled back off the jump cut (as above)
    const cut = staged('Wide: the two of them facing each other.');
    expect(cut.continuity).toBe('cut');
    // its words open it on the first's last frame: where its own solve stands it, the cut not reported as a jump cut
    const continued = staged("Wide: first frame identical to S1's last, the two of them facing each other.");
    expect(continued.continuity).toBe('continuous');
    expect(cut.reach / continued.reach).toBeGreaterThan(1.3);
    expect(continued.jumps).toEqual([]);
  });

  it("stands the camera of a host's shot its words open on the last frame of a still one before where that one's stands", () => {
    // the hiking film's round 60, C2·S6: "First frame identical to C2·S5's last", its pull-out solved afresh round the
    // pair from behind the pine: "Foreground trunk cuts through Sammy for the whole shot", "the camera has moved behind
    // a tree"
    const staged = (description: string, first: 'locked_off' | 'push_in' = 'locked_off') => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { movement: first === 'push_in' ? 'push in' : 'static', move: first });
      Object.assign(brief.shots[1], {
        castIds: [MIRA, PIP],
        layout: brief.shots[0].layout,
        framing: 'medium',
        movement: 'static',
        move: null,
        lensMm: 50,
        description,
      });
      const still = { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } };
      const { doc, shots } = stagedWith({ shots: { [SHOT_A]: still, [SHOT_B]: still } }, brief);
      const scene = new DeskScene(doc);
      const [a, b] = [shots.get(SHOT_A)!, shots.get(SHOT_B)!];
      const [va, vb] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(b.camera!, b.frame_start)!];
      return { off: Math.hypot(...([0, 1, 2] as const).map((i) => vb.position[i] - va.position[i])), va, vb };
    };
    const opens = "Medium, 50 mm: first frame identical to S1's last, the two of them facing each other.";
    // its words open it on the still first's last frame: stood where that one stands, with its lens
    const matched = staged(opens);
    expect(matched.off).toBeLessThan(0.01);
    expect(matched.vb.lens).toBeCloseTo(matched.va.lens, 3);
    // cut to afresh, or opened on a push-in's last frame (which ends elsewhere than it starts): stood where its own
    // solve stands it
    expect(staged('Medium, 50 mm: the two of them facing each other.').off).toBeGreaterThan(0.3);
    expect(staged(opens, 'push_in').off).toBeGreaterThan(0.3);
  });

  it("leaves a host's cut out of a push or a pull to its checks, not varied from where the move starts", () => {
    // the hiking film's round 47: C2·S6's pull-out into C2·S7's walk, judged from where the pull starts, S7 pulled back
    // half again to the size the pull ends at, a jump cut still, its pair small in the frame
    const reach = (move: 'pull_out' | 'locked_off') => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { movement: move === 'pull_out' ? 'pull out' : 'static', move });
      Object.assign(brief.shots[1], {
        castIds: [MIRA, PIP],
        layout: brief.shots[0].layout,
        framing: 'wide',
        movement: 'static',
        move: null,
        lensMm: null,
        description: 'Wide: the two of them facing each other.',
      });
      const still = { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } };
      const { doc, shots } = stagedWith({ shots: { [SHOT_A]: still, [SHOT_B]: still } }, brief);
      const b = shots.get(SHOT_B)!;
      const cam = new DeskScene(doc).camera(b.camera!, b.frame_start)!;
      return Math.hypot(cam.position[0], cam.position[1]);
    };
    // cut to from a still camera: pulled back off the jump cut; from a pull's end: as its own solve stands it
    expect(reach('locked_off') / reach('pull_out')).toBeGreaterThan(1.3);
  });

  it('moves two who walk together out of a piece together, as far apart as blocked', () => {
    // round 64's C2·S7: Rosie and Sammy walking abreast 0.6 m apart, Rosie marked in the trail pine and moved out of it
    // alone, 1 m apart: "The payoff is not side by side — Sammy still leads by 2.6 body-widths"
    const apart = (pipWalks: boolean) => {
      const { doc, shots } = stagedWith({
        pieces: [piece('rock', { label: 'tall rock', x: 0, z: 0, width: 0.8, depth: 0.8, height: 2.2 })],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 0.1, z: 0, facingDeg: 90, pose: 'walk', toX: 2.6, toZ: 0 },
            [PIP]: pipWalks
              ? { x: 0.1, z: 0.8, facingDeg: 90, pose: 'walk', toX: 2.6, toZ: 0.8 }
              : { x: 0.1, z: 0.8, facingDeg: 90 },
          },
          // where her walk ends (her opening mark, in the rock, is not where she stands in it)
          [SHOT_B]: { [MIRA]: { x: 3.2, z: 0, facingDeg: 90 } },
        },
      });
      const a = shots.get(SHOT_A)!;
      const at = (castId: string, f: number) => {
        const id = actorOf(doc, castId).id;
        return [channel(doc, id, 'location', 0, f), channel(doc, id, 'location', 1, f)] as const;
      };
      expect(checkShots(doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
      return [a.frame_start, a.frame_end].map((f) => {
        const [m, p] = [at(MIRA, f), at(PIP, f)];
        return [p[0] - m[0], p[1] - m[1]];
      });
    };
    // walking abreast: both moved, Pip still 0.8 m beside her (editor −y: toward the audience), neither ahead
    for (const [dx, dy] of apart(true)) {
      expect(dx).toBeCloseTo(0, 2);
      expect(dy).toBeCloseTo(-0.8, 2);
    }
    // Pip standing: Mira moved out alone
    const [first] = apart(false);
    expect(Math.hypot(first![0]!, first![1]! + 0.8)).toBeGreaterThan(0.3);
  });

  it('moves two who walk together off a root their legs cross together, as far apart as blocked', () => {
    // round 64's C2·S7: Rosie and Sammy walking abreast 0.6 m apart from the trail pine's root, each moved off it
    // alone (0.4 m and 0.15 m, two ways), 1 m apart: "The payoff is not side by side — Sammy still leads by 2.6
    // body-widths"
    const apart = (pipWalks: boolean) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      const { doc, shots, report } = stagedWith(
        {
          pieces: [
            piece('root', {
              label: 'pine root',
              model: 'tree_root',
              x: 0,
              z: 0,
              width: 1.6,
              depth: 0.26,
              height: 0.3,
            }),
          ],
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'walk', toX: 2.5, toZ: 0 },
              [PIP]: pipWalks
                ? { x: 0, z: 0.8, facingDeg: 90, pose: 'walk', toX: 2.5, toZ: 0.8 }
                : { x: 0, z: 0.8, facingDeg: 90 },
            },
            [SHOT_B]: { [MIRA]: { x: 3.5, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      expect(report.warnings.filter((w) => /legs are in/.test(w))).toEqual([]);
      const a = shots.get(SHOT_A)!;
      const at = (castId: string, f: number) => {
        const id = actorOf(doc, castId).id;
        return [channel(doc, id, 'location', 0, f), channel(doc, id, 'location', 1, f)] as const;
      };
      return {
        moved: Math.hypot(at(MIRA, a.frame_start)[0], at(MIRA, a.frame_start)[1]),
        apart: [a.frame_start, a.frame_end].map((f) => {
          const [m, p] = [at(MIRA, f), at(PIP, f)];
          return [p[0] - m[0], p[1] - m[1]];
        }),
      };
    };
    // walking abreast: moved off the root together, Pip still 0.8 m beside her (editor −y: toward the audience)
    const together = apart(true);
    expect(together.moved).toBeGreaterThan(0.05);
    for (const [dx, dy] of together.apart) {
      expect(dx).toBeCloseTo(0, 2);
      expect(dy).toBeCloseTo(-0.8, 2);
    }
    // Pip standing: Mira moved off it alone
    const alone = apart(false);
    expect(alone.moved).toBeGreaterThan(0.05);
    expect(Math.hypot(alone.apart[0]![0]!, alone.apart[0]![1]! + 0.8)).toBeGreaterThan(0.05);
  });

  it('moves a mark out of a rock it stands in, stands one on a low block, and reports one sunk into a deck', () => {
    const { doc, shots } = stagedWith({
      pieces: [
        piece('rock', { label: 'tall rock', x: -2, z: 0, width: 1.4, depth: 1.4, height: 2.2 }),
        piece('block', { label: 'stone block', x: 2, z: 0, width: 1.2, depth: 1.2, height: 0.5 }),
      ],
      shots: {
        [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 0 }, [PIP]: { x: 2, z: 0, facingDeg: 0 } },
        [SHOT_B]: { [MIRA]: { x: 2, z: 0, facingDeg: 0 } },
      },
    });
    const a = shots.get(SHOT_A)!;
    // Pip and then Mira stand on the block; Mira's mark in the rock is moved out of it, beside it
    expect(channel(doc, actorOf(doc, PIP).id, 'location', 2, a.frame_start)).toBeCloseTo(0.5, 5);
    const mira = actorOf(doc, MIRA).id;
    const [mx, my] = [
      channel(doc, mira, 'location', 0, a.frame_start),
      channel(doc, mira, 'location', 1, a.frame_start),
    ];
    // beyond the rock's face (0.7 m from its middle) by half a body's width
    expect(Math.hypot(mx - -2, my - 0)).toBeGreaterThanOrEqual(0.9);
    expect(Math.hypot(mx - -2, my - 0)).toBeLessThanOrEqual(1.5);
    expect(checkShots(doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
    // sunk into a footbridge's deck: an actor keyed on the floor under its middle
    const bridge = SceneDoc.create({ empty: true });
    stageBrief(bridge, openScene(), {
      blocking: {
        pieces: [
          piece('bridge', {
            label: 'footbridge',
            model: 'footbridge',
            x: 0,
            z: 0,
            width: 6.12,
            depth: 1.52,
            height: 1.9,
          }),
        ],
      },
    });
    const kid = actorOf(bridge, MIRA).id;
    for (let i = 0; i < 3; i++)
      bridge.removeFCurve(fcurveKey({ target_type: 'object', target_id: kid, path: 'location', index: i }));
    bridge.updateObject(kid, { location: [0, 0, 0] });
    const sunk = checkShots(bridge).issues.filter((i) => i.code === 'stands_inside');
    expect(sunk.some((i) => i.message.startsWith('Mira stands inside footbridge'))).toBe(true);
  });
});

describe("a host's previz: what round 18 of the hiking film showed", () => {
  const cameraOf = (doc: SceneDoc, shot: ShotData, frame = shot.frame_start) => {
    const m = new FrameState(doc, frame).world(shot.camera!)!;
    return { at: [m[12]!, m[13]!, m[14]!] as const, forward: [-m[8]!, -m[9]!, -m[10]!] as const };
  };

  it('films a medium of one walking past another who waits across the walk, not turned into it', () => {
    const brief = openScene();
    Object.assign(brief.shots[0]!, { framing: 'medium', move: 'dolly_right', lensMm: 35, layout: [] });
    // Pip a child as tall as Mira: round 18's Sammy and Rosie
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 8.' });
    // Mira walks 1.5 m to the right a body's depth in front of Pip, who waits turned to her
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -0.3, z: 1.8, facingDeg: 90, pose: 'walk', toX: 1.2, toZ: 1.8 },
            [PIP]: { x: 0, z: 0.9, facingDeg: -18 },
          },
        },
      },
      brief,
    );
    const f = cameraOf(doc, shots.get(SHOT_A)!).forward;
    // looking across the path (editor +y), not three-quarters along it
    expect(Math.abs(f[0])).toBeLessThan(0.25 * Math.abs(f[1]));
    expect(f[1]).toBeGreaterThan(0);
  });

  it("keeps a single on the line's side though its plan faces it the other way", () => {
    const brief = openScene();
    // Mira alone faces right, as she walked; the plan has her face left, which only the far side gives
    Object.assign(brief.shots[1]!, {
      framing: 'medium',
      move: null,
      layout: [{ castId: MIRA, side: 'right', facing: 'left' }],
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
          [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 } },
        },
      },
      brief,
    );
    const at = new DeskScene(doc).subject(actorOf(doc, MIRA).id, shots.get(SHOT_B)!.frame_start)!.feet;
    // at the front of the set (editor −y), as the two-shot's camera
    expect(cameraOf(doc, shots.get(SHOT_A)!).at[1]).toBeLessThan(at[1]);
    expect(cameraOf(doc, shots.get(SHOT_B)!).at[1]).toBeLessThan(at[1]);
  });

  it('turns one who looks back at another behind her round to them, by the front, to the end of the shot', () => {
    const withBeat = (pose: 'walk' | 'sit') => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, { framing: 'medium', move: null, layout: [] });
      const walks = pose === 'walk';
      return stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 270 }, [PIP]: { x: -3, z: 0, facingDeg: 90 } },
            [SHOT_B]: {
              [MIRA]: walks
                ? {
                    x: 0,
                    z: 0,
                    facingDeg: 90,
                    pose: 'walk',
                    toX: 1,
                    toZ: 0,
                    arriveSec: 1,
                    beats: [{ atSec: 1.2, pose: 'stand', lookAt: PIP }],
                  }
                : { x: 0, z: 0, facingDeg: 90, pose: 'sit', beats: [{ atSec: 1.2, lookAt: PIP }] },
            },
          },
        },
        brief,
      );
    };
    const { doc, shots } = withBeat('walk');
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const beat = b.frame_start + Math.round(1.2 * 24);
    // facing right when she looks, toward Pip (rideo 270°, across the set: opened to the audience, open.ts) eight
    // frames on and at the shot's end
    expect(facing(doc, mira, beat)).toBeCloseTo(90, 0);
    const toward = (h: number, deg: number) => Math.min(Math.abs(h - deg), 360 - Math.abs(h - deg));
    expect(toward(facing(doc, mira, beat + 8), 270 + OPEN_DEG)).toBeLessThan(5);
    expect(toward(facing(doc, mira, b.frame_end), 270 + OPEN_DEG)).toBeLessThan(5);
    // halfway round she faces the audience (rideo 0°), not the back of the set
    expect(toward(facing(doc, mira, beat + 4), 0)).toBeLessThan(30);
    // a look behind at the shot's first frame: turned round at the cut, the frame a previz review reads first
    const first = stagedWith({
      shots: {
        [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 270 }, [PIP]: { x: -3, z: 0, facingDeg: 90 } },
        [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: PIP }] } },
      },
    });
    const fb = first.shots.get(SHOT_B)!;
    const firstMira = actorOf(first.doc, MIRA).id;
    expect(toward(facing(first.doc, firstMira, fb.frame_start), 270 + OPEN_DEG)).toBeLessThan(5);
    expect(toward(facing(first.doc, firstMira, fb.frame_end), 270 + OPEN_DEG)).toBeLessThan(5);
    // seated, she looks with her head alone
    const sat = withBeat('sit');
    const sb = sat.shots.get(SHOT_B)!;
    expect(facing(sat.doc, actorOf(sat.doc, MIRA).id, sb.frame_end)).toBeCloseTo(90, 0);
  });

  it('sees past one who walks up in front of another, to his face', () => {
    const brief = openScene();
    Object.assign(brief.shots[0]!, { framing: 'medium', move: null, layout: [] });
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 8.' });
    // Mira walks up to stand a metre in front of Pip, between him and the front of the set
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -1.2, z: 1, facingDeg: 90, pose: 'walk', toX: 0, toZ: 1, arriveSec: 2 },
            [PIP]: { x: 0, z: 0, facingDeg: 0 },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const view = shotCameraView(scene, a, a.frame_end)!;
    const mira = scene.subject(actorOf(doc, MIRA).id, a.frame_end)!;
    const pip = scene.subject(actorOf(doc, PIP).id, a.frame_end)!;
    const eyes = projectPoint(view, pip.eyes);
    const chest = projectPoint(view, mira.chest);
    const head = projectPoint(view, mira.head);
    // his eyes in the picture, beside her body or above her head
    expect(Math.abs(eyes.x)).toBeLessThan(1);
    const behind = Math.abs(eyes.x - chest.x) < 0.2 / (chest.depth * view.tanH) && eyes.y < head.y;
    expect(behind).toBe(false);
  });

  it('leans a hug a root at the trunk keeps back into the trunk, its arms round as far as they reach', () => {
    const { doc, shots, report } = stagedWith({
      pieces: [
        piece('trunk', { label: 'old post', x: 0, z: -1, width: 0.5, depth: 0.5, height: 2.5 }),
        // a root at its foot, toward the hugger: knee-high, under where her feet would have to go
        piece('root', { label: 'pine root', x: 0, z: -0.55, width: 0.7, depth: 0.45, height: 0.3 }),
      ],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 180, pose: 'hug' },
          [PIP]: { x: 2, z: 0, facingDeg: 270 },
        },
        [SHOT_B]: { [MIRA]: { x: -2, z: 1, facingDeg: 0 } },
      },
    });
    const a = shots.get(SHOT_A)!;
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const mid = Math.round((a.frame_start + a.frame_end) / 2);
    // leaned in through the shot, upright again in the next
    expect(channel(doc, mira, 'rotation_euler', 0, mid)).toBeGreaterThan(0.05);
    expect(channel(doc, mira, 'rotation_euler', 0, b.frame_start + 2)).toBeCloseTo(0, 6);
    // her chest at the bark
    const scene = new DeskScene(doc);
    const sub = scene.subject(mira, mid)!;
    const hit = scene.solidRays(mid).rc.cast(sub.chest, [sub.facing[0], sub.facing[1], 0], 2)!;
    expect(hit.distance).toBeLessThan(0.09 * sub.height + 0.06);
    // both hands on it: no hug that falls short
    expect(report.warnings.filter((w) => /falls \d+ cm short/.test(w))).toEqual([]);
  });

  it('steps round a rock between a hug and what it hugs, and up to a piece its hug turns to a step off', () => {
    // round 44, C2·S2: the rock Sammy was to sit on in S4 stood between him and the pine, "a full arm's length of clear
    // air sits between his chest and the bark"; C2·S4: his mark 1.6 m from the pine his hug turns to, "S4 opens upright
    // with an arm out, not in S2's end pose"
    const { doc, shots, report } = stagedWith({
      pieces: [
        piece('trunk', { label: 'old post', x: 0, z: -1, width: 0.5, depth: 0.5, height: 2.5 }),
        // a rock as high as her hips between her and it
        piece('rock', { label: 'rock', x: 0, z: -0.45, width: 0.5, depth: 0.4, height: 0.7 }),
      ],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 180, pose: 'hug' },
          [PIP]: { x: 2.5, z: 0, facingDeg: 270 },
        },
        // 1.7 m from it, turned to it by her hug's beat
        [SHOT_B]: {
          [MIRA]: {
            x: -1.2,
            z: 0.2,
            facingDeg: 0,
            pose: 'hug',
            beats: [{ atSec: 0, faceTo: 'trunk', pose: 'hug' }],
          },
        },
      },
    });
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc);
    // her chest a body's depth from the post's bark (its axis at rideo z −1, the editor's y 1; 0.5 m square): in shot A
    // past the rock (stopped by it, 0.47 m from the axis), in shot B stepped up to it from a diagonal (its corner 0.35 m
    // from the axis)
    const chest = (shot: ShotData) => {
      const sub = scene.subject(mira, Math.round((shot.frame_start + shot.frame_end) / 2))!;
      return { off: Math.hypot(sub.chest[0], sub.chest[1] - 1), depth: 0.09 * sub.height };
    };
    const a = chest(shots.get(SHOT_A)!);
    expect(a.off).toBeLessThan(0.25 / Math.cos((20 * Math.PI) / 180) + a.depth + 0.03);
    const b = chest(shots.get(SHOT_B)!);
    expect(b.off).toBeLessThan(0.36 + b.depth + 0.03);
    expect(report.warnings.some((w) => /steps \d+° round what it hugs/.test(w))).toBe(true);
    expect(report.warnings.some((w) => /steps \d\.\d m up to what its hug turns to/.test(w))).toBe(true);
  });

  it('leans a hug its words lean in, its feet stood back so its chest stays at the bark', () => {
    // the hiking film's round 29, C2·S2: "torso leaned in about 20 degrees", staged upright against the pine
    const hugged = (action: string) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      const { doc, shots, report } = stagedWith(
        {
          pieces: [piece('trunk', { label: 'old post', x: 0, z: -1, width: 0.5, depth: 0.5, height: 2.5 })],
          shots: {
            [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 180, pose: 'hug' } },
            [SHOT_B]: { [MIRA]: { x: -2, z: 1, facingDeg: 0 } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const mid = Math.round((a.frame_start + a.frame_end) / 2);
      const sub = new DeskScene(doc).subject(mira, mid)!;
      const hit = new DeskScene(doc).solidRays(mid).rc.cast(sub.chest, [sub.facing[0], sub.facing[1], 0], 2)!;
      return {
        lean: channel(doc, mira, 'rotation_euler', 0, mid),
        feet: Math.hypot(sub.feet[0], sub.feet[1] - 1),
        chest: hit.distance - 0.09 * sub.height,
        report,
      };
    };
    const upright = hugged('Mira hugs the old post.');
    const leant = hugged('Mira hugs the old post, her torso leaned in about 20 degrees, cheek on the wood.');
    expect(upright.lean).toBeCloseTo(0, 6);
    expect(leant.lean).toBeCloseTo((20 * Math.PI) / 180, 3);
    // her feet stood back from the post, her chest on it as upright
    expect(leant.feet).toBeGreaterThan(upright.feet + 0.2);
    expect(Math.abs(leant.chest)).toBeLessThan(0.05);
    expect(Math.abs(upright.chest)).toBeLessThan(0.05);
    expect(leant.report.warnings.filter((w) => /falls \d+ cm short|hugs nothing/.test(w))).toEqual([]);
  });

  it('closes a hug that ends a walk on the piece it looks at, turned to it and leaned in as its words ask', () => {
    // the hiking film's round 30, C2·S1: Sammy walks to the pine, stumbles and hugs it as he arrives, "torso pitched
    // forward until chest and BOTH flung-forward paws meet the bark": staged upright, a hand out to the bark
    const brief = openScene();
    brief.shots[0]!.action =
      'Mira stumbles into the old post, torso pitched forward until her chest meets it.';
    const { doc, shots, report } = stagedWith(
      {
        // the post ahead of where she arrives, 27° to her right of her path (rideo +x)
        pieces: [piece('trunk', { label: 'old post', x: 0, z: -0.3, width: 0.5, depth: 0.5, height: 2.5 })],
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: -1.5,
              z: 0,
              facingDeg: 90,
              pose: 'walk',
              toX: -0.6,
              toZ: 0,
              arriveSec: 1,
              beats: [
                { atSec: 1, pose: 'stumble' },
                { atSec: 1.2, pose: 'hug', lookAt: 'trunk' },
              ],
            },
            [PIP]: { x: -3, z: 1, facingDeg: 90 },
          },
          [SHOT_B]: { [MIRA]: { x: -2, z: 1, facingDeg: 0 } },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const end = a.frame_end - 2;
    // turned to the post as she hugs it, leaned in, upright while she walked
    expect(Math.abs(facing(doc, mira, end) - 116.6)).toBeLessThan(5);
    expect(channel(doc, mira, 'rotation_euler', 0, end)).toBeGreaterThan(0.2);
    expect(channel(doc, mira, 'rotation_euler', 0, a.frame_start + 12)).toBeCloseTo(0, 6);
    // her chest at the post
    const scene = new DeskScene(doc);
    const sub = scene.subject(mira, end)!;
    const hit = scene.solidRays(end).rc.cast(sub.chest, [sub.facing[0], sub.facing[1], 0], 2)!;
    expect(hit.distance - 0.09 * sub.height).toBeLessThan(0.08);
    expect(report.warnings.filter((w) => /hugs nothing/.test(w))).toEqual([]);
  });

  it("leans each shot's hug from upright, not on top of the lean the shot before left", () => {
    // the hiking film's round 30, C2·S1 into C2·S2: the second hug leant 20° on top of the first's 15°, its hands off
    // the bark
    const brief = openScene();
    brief.shots[0]!.action = 'Mira hugs the old post, torso leaned in about 15 degrees.';
    brief.shots[1]!.action = 'Mira hugs the old post, torso leaned in about 20 degrees.';
    const post = piece('trunk', { label: 'old post', x: 0, z: -1, width: 0.5, depth: 0.5, height: 2.5 });
    const { doc, shots } = stagedWith(
      {
        pieces: [post],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 0, z: 0, facingDeg: 180, pose: 'hug' },
            [PIP]: { x: 2, z: 0, facingDeg: 270 },
          },
          [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 180, pose: 'hug' } },
        },
      },
      brief,
    );
    const mira = actorOf(doc, MIRA).id;
    const mid = (s: ShotData) => Math.round((s.frame_start + s.frame_end) / 2);
    expect(channel(doc, mira, 'rotation_euler', 0, mid(shots.get(SHOT_A)!))).toBeCloseTo(
      (15 * Math.PI) / 180,
      3,
    );
    expect(channel(doc, mira, 'rotation_euler', 0, mid(shots.get(SHOT_B)!))).toBeCloseTo(
      (20 * Math.PI) / 180,
      3,
    );
  });
});

describe("a host's previz: what round 20 of the hiking film showed", () => {
  /** The influence at `frame` of an actor's head look at what `of` is (an object, or what a look point stands for). */
  const lookAt = (doc: SceneDoc, actor: string, of: (target: string) => boolean, frame: number) => {
    const bones = new FrameState(doc, frame).get<ObjectData>('object', actor)!.pose.bones;
    const c = bones.head.constraints?.find((x) => x.type === 'TRACK_TO' && of(x.target!));
    return c?.influence ?? 0;
  };
  const toward = (h: number, deg: number) => Math.min(Math.abs(h - deg), 360 - Math.abs(h - deg));
  const asChild = (brief: SceneBrief) =>
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 8.' });

  it("ends a look at the next shot's cut, unless that shot's first look is at the same", () => {
    const staged = (beats: { atSec: number; lookAt: string }[]) =>
      stagedWith({
        pieces: [piece('pine', { label: 'tall pine', model: 'pine_tree', x: 3, z: -3, height: 7 })],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -1, z: 0, facingDeg: 90, beats: [{ atSec: 0.5, lookAt: 'pine' }] },
            [PIP]: { x: 1, z: 0, facingDeg: 270 },
          },
          [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90, beats } },
        },
      });
    const atPine = (doc: SceneDoc) => (t: string) => lookOf(doc, t) === pieceOf(doc, 'pine').id;
    // a shot that looks at nothing: the head ahead from its first frame (round 20: Sammy's head still turned
    // back to the trail sign he had looked up at three shots before)
    const ahead = staged([]);
    const mira = actorOf(ahead.doc, MIRA).id;
    const a = ahead.shots.get(SHOT_A)!;
    const b = ahead.shots.get(SHOT_B)!;
    expect(lookAt(ahead.doc, mira, atPine(ahead.doc), a.frame_end)).toBeCloseTo(1, 5);
    expect(lookAt(ahead.doc, mira, atPine(ahead.doc), b.frame_start)).toBe(0);
    // one that looks at the pine again: held through the cut
    const held = staged([{ atSec: 1, lookAt: 'pine' }]);
    const heldMira = actorOf(held.doc, MIRA).id;
    expect(lookAt(held.doc, heldMira, atPine(held.doc), b.frame_start + 2)).toBeCloseTo(1, 5);
    // one that looks at Pip from its first frame: there at the cut, the frame its review reads first (round 23:
    // Rosie's look blending in after the cut, "starts in profile facing frame RIGHT"); a later look blends in
    // Pip is put away in B: her head tracks where he was last seen (a look point of his)
    const atPip = (doc: SceneDoc) => (t: string) => lookOf(doc, t).startsWith(actorOf(doc, PIP).id);
    const first = staged([{ atSec: 0, lookAt: PIP }]);
    const firstMira = actorOf(first.doc, MIRA).id;
    expect(lookAt(first.doc, firstMira, atPip(first.doc), b.frame_start)).toBeCloseTo(1, 5);
    expect(lookAt(first.doc, firstMira, atPine(first.doc), b.frame_start)).toBe(0);
    // one a beat after the cut too (round 66's C1·S6: Rosie's look at Sammy, off screen, at 0.1 s, "In the first frame
    // her muzzle points frame RIGHT, toward the pines, and only turns left later")
    const soon = staged([{ atSec: 0.1, lookAt: PIP }]);
    expect(lookAt(soon.doc, actorOf(soon.doc, MIRA).id, atPip(soon.doc), b.frame_start)).toBeCloseTo(1, 5);
    const later = staged([{ atSec: 1, lookAt: PIP }]);
    const laterMira = actorOf(later.doc, MIRA).id;
    const beat = b.frame_start + 24;
    expect(lookAt(later.doc, laterMira, atPip(later.doc), beat)).toBe(0);
    expect(lookAt(later.doc, laterMira, atPip(later.doc), beat + 6)).toBeCloseTo(1, 5);
  });

  it('bows the head its shot lowers: a look at a thing far off tracks the floor ahead toward it', () => {
    // round 24: Sammy, "head clearly lowered to the water", looking at the stream's middle four metres off
    const staged = (action: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, { framing: 'medium', move: null, layout: [], action });
      asChild(brief);
      return stagedWith(
        {
          pieces: [piece('pond', { label: 'pond', x: 3, z: -1, width: 2, depth: 2, height: 0.2 })],
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
            [SHOT_B]: {
              [MIRA]: {
                x: -1,
                z: 0,
                facingDeg: 90,
                beats: [
                  { atSec: 0, lookAt: 'pond' },
                  { atSec: 1.5, lookAt: PIP },
                ],
              },
            },
          },
        },
        brief,
      );
    };
    // where the head looks at `frame`: the target it tracks in full, and how far down from the eyes (degrees)
    const look = (doc: SceneDoc, frame: number) => {
      const mira = actorOf(doc, MIRA).id;
      const bones = new FrameState(doc, frame).get<ObjectData>('object', mira)!.pose.bones;
      const c = bones.head.constraints?.find((x) => x.type === 'TRACK_TO' && (x.influence ?? 0) > 0.99);
      const at = doc.getObject(c!.target!)!.location;
      const sub = new DeskScene(doc).subject(mira, frame)!;
      const d = Math.hypot(at[0] - sub.feet[0], at[1] - sub.feet[1]);
      return { target: c!.target!, down: (Math.atan2(sub.eyes[2] - at[2], d) * 180) / Math.PI, d };
    };
    const bowed = staged('Mira waits with her head lowered to the pond, then looks up at Pip.');
    const b = bowed.shots.get(SHOT_B)!;
    const low = look(bowed.doc, b.frame_start + 2);
    expect(low.down).toBeGreaterThan(40);
    expect(low.d).toBeLessThan(1.3);
    // a look at one of the cast lifts the head to it: her eyes lift to Pip
    const lifted = look(bowed.doc, b.frame_end);
    expect(lookOf(bowed.doc, lifted.target)).toMatch(actorOf(bowed.doc, PIP).id);
    expect(lifted.down).toBeLessThan(25);
    // words that keep the head down through it: low, toward where Pip was last seen (round 26: "only his eyes lift
    // toward off-screen right while the head stays down")
    const kept = staged(
      'Mira waits with her head lowered to the pond; only her eyes lift toward Pip, her head staying down.',
    );
    const toPip = look(kept.doc, b.frame_end);
    expect(lookOf(kept.doc, toPip.target)).toMatch(actorOf(kept.doc, PIP).id);
    expect(toPip.down).toBeGreaterThan(40);
    const mira = new DeskScene(kept.doc).subject(actorOf(kept.doc, MIRA).id, b.frame_end)!;
    expect(kept.doc.getObject(toPip.target)!.location[0] - mira.feet[0]).toBeGreaterThan(0.5);
    // words that lower no head: the pond's middle, far off
    const plain = staged('Mira waits by the pond, then looks at Pip.');
    const level = look(plain.doc, b.frame_start + 2);
    expect(lookOf(plain.doc, level.target)).toBe(pieceOf(plain.doc, 'pond').id);
    expect(level.down).toBeLessThan(25);
  });

  it('frames a medium close its words ask chest-up from the chest up, not the waist', () => {
    // round 26, C3·S2: "Chest-up medium close", framed waist-up ("framing is waist-up, not chest-up")
    const staged = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, { framing: 'medium_close', move: null, layout: [], description });
      return stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 30 } },
          },
        },
        brief,
      );
    };
    const far = (r: ReturnType<typeof staged>) => {
      const b = r.shots.get(SHOT_B)!;
      const scene = new DeskScene(r.doc);
      const view = scene.camera(b.camera!, b.frame_start)!;
      const eyes = scene.subject(actorOf(r.doc, MIRA).id, b.frame_start)!.eyes;
      return Math.hypot(...view.position.map((v, i) => v - eyes[i]!));
    };
    const waist = far(staged('Medium close of Mira at eye height, three-quarters to frame right.'));
    const chest = far(staged('Chest-up medium close of Mira at eye height, three-quarters to frame right.'));
    expect(chest / waist).toBeLessThan(0.8);
  });

  it('keeps a hand held out for a gesture inside a composed frame: its fingertips, not only its wrist', () => {
    // round 27, C1·S6: Rosie's offered paw for "slow down", "The 'slow down' gesture is cropped out of frame"
    const brief = openScene();
    asChild(brief);
    Object.assign(brief.shots[1]!, {
      framing: 'medium_close',
      move: null,
      lensMm: 80,
      layout: [],
      description: 'Locked medium close of Mira at eye height, three-quarters to frame right.',
      action: 'Mira calls after him, her paw held out open toward him.',
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
          [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 55, beats: [{ atSec: 1, pose: 'offer_hand' }] } },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const scene = new DeskScene(doc);
    const mira = actorOf(doc, MIRA).id;
    const f = b.frame_end - 1;
    const view = scene.camera(b.camera!, f)!;
    const sub = scene.subject(mira, f)!;
    const fs = new FrameState(doc, f);
    const at = (bone: string) => {
      const m = fs.boneMatrix(mira, bone)!.matrix;
      return [m[12]!, m[13]!, m[14]!] as const;
    };
    // the offered (right) hand's fingertips: on from its wrist along its forearm by a tenth of her height
    const wrist = at('hand.R');
    const elbow = at('forearm.R');
    const d = wrist.map((v, i) => v - elbow[i]!);
    const k = (0.1 * sub.height) / Math.hypot(...d);
    const tip = wrist.map((v, i) => v + d[i]! * k) as [number, number, number];
    const q = projectPoint(view, tip);
    expect(Math.abs(q.x)).toBeLessThan(1);
    expect(Math.abs(q.y)).toBeLessThan(1);
  });

  it('pans a composed single to the side its plan puts it on, but not to show a prop its words keep out', () => {
    // round 26, C1·S6: "Rosie holds CENTRE-RIGHT", framed in the middle ("Rosie is in the centre, not right of frame")
    const staged = (side: 'left' | 'right', description: string) => {
      const brief = openScene();
      brief.elements.push({
        id: 'ele_0123456789sign',
        name: 'Wooden Trail Sign',
        description: 'A blank plank on a post at the trailhead.',
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      brief.shots[0].elementIds.push('ele_0123456789sign');
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        lensMm: 50,
        layout: [{ castId: MIRA, side, facing: 'right' }],
        description,
      });
      return stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2.5, z: 0, facingDeg: 90 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 60 } },
          },
          // behind her and to her side: where the frame's right edge looks once she is panned to its left
          props: { ele_0123456789sign: { x: 1.4, z: -0.8 } },
        },
        brief,
      );
    };
    const xOf = (r: ReturnType<typeof staged>) => {
      const b = r.shots.get(SHOT_B)!;
      const scene = new DeskScene(r.doc);
      const f = Math.round((b.frame_start + b.frame_end) / 2);
      return projectPoint(scene.camera(b.camera!, f)!, scene.subject(actorOf(r.doc, MIRA).id, f)!.chest).x;
    };
    expect(xOf(staged('right', 'Medium of Mira at eye height.'))).toBeGreaterThan(0.33);
    const free = xOf(staged('left', 'Medium of Mira at eye height.'));
    expect(free).toBeLessThan(-0.36);
    // words that keep props out of the frame: panned no further than shows no more of the sign behind her, just past
    // the third
    const kept = xOf(staged('left', 'Medium of Mira at eye height, no prop anywhere in frame.'));
    expect(kept).toBeLessThan(-0.33);
    expect(kept).toBeGreaterThan(-0.36);
  });

  it('swings a still single round its subject to where no prop its words keep out of the frame shows', () => {
    // the hiking film's rounds 27, 37 and 38, C1·S4: "swung far enough toward Sammy's front-right that post, plank and
    // trail pad are outside every border", solved with the trail sign's post filling the right of frame
    const staged = (description: string) => {
      const brief = openScene();
      brief.elements.push({
        id: 'ele_0123456789sign',
        name: 'Wooden Trail Sign',
        description: 'A blank plank on a post at the trailhead.',
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      brief.shots[0].elementIds.push('ele_0123456789sign');
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: 'locked_off',
        lensMm: 50,
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
        description,
      });
      const r = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2.5, z: 0, facingDeg: 90 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90 } },
          },
          // beside her, a little toward the audience: in the frame a camera solved round her sees
          props: { ele_0123456789sign: { x: 0.9, z: 0.4 } },
        },
        brief,
      );
      const b = r.shots.get(SHOT_B)!;
      const scene = new DeskScene(r.doc);
      const sign = r.doc.listObjects().find((o) => o.name === 'Wooden Trail Sign')!.id;
      // how much of the sign shows where the review reads the shot: of 27 points over its bounds, those in the picture
      let shows = 0;
      for (const f of [b.frame_start, Math.round((b.frame_start + b.frame_end) / 2), b.frame_end - 1]) {
        const view = scene.camera(b.camera!, f)!;
        const box = scene.bounds(sign, f)!;
        for (const i of [0, 0.5, 1])
          for (const j of [0, 0.5, 1])
            for (const k of [0, 0.5, 1])
              if (
                inPicture(
                  projectPoint(view, [
                    box.min[0] + i * (box.max[0] - box.min[0]),
                    box.min[1] + j * (box.max[1] - box.min[1]),
                    box.min[2] + k * (box.max[2] - box.min[2]),
                  ]),
                  1,
                )
              )
                shows++;
      }
      const mira = scene.subject(actorOf(r.doc, MIRA).id, b.frame_start)!;
      const eyes = projectPoint(scene.camera(b.camera!, b.frame_start)!, mira.eyes);
      return { shows, eyes };
    };
    // solved round her, the sign shows beside her
    expect(staged('Medium of Mira at eye height, pine wall behind her.').shows).toBeGreaterThan(0);
    // its words keep it out of every border: swung round her to where none of it shows, she still in the frame
    const out = staged(
      'Medium of Mira at eye height; the sign is outside every border, only pine wall behind her.',
    );
    expect(out.shows).toBe(0);
    expect(Math.abs(out.eyes.x)).toBeLessThan(0.9);
    expect(Math.abs(out.eyes.y)).toBeLessThan(0.9);
  });
  it('swings a still single round its subject to where no set piece its words keep out of the frame shows', () => {
    // the hiking film's round 62, C2·S3: "so the hero root, boulder and trunk are entirely OUT of frame", the pine's
    // root and the rock beside it, set pieces, left in the right of Rosie's frame: "Hero geometry still fills Rosie's
    // reverse"
    const staged = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: 'locked_off',
        lensMm: 50,
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
        description,
      });
      const r = stagedWith(
        {
          // beside her, a little toward the audience: in the frame a camera solved round her sees
          pieces: [piece('rock', { label: 'boulder', x: 0.9, z: 0.4, width: 0.5, depth: 0.5, height: 0.6 })],
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2.5, z: 0, facingDeg: 90 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      const b = r.shots.get(SHOT_B)!;
      const scene = new DeskScene(r.doc);
      const rock = pieceOf(r.doc, 'rock').id;
      const shows = [b.frame_start, Math.round((b.frame_start + b.frame_end) / 2), b.frame_end - 1].reduce(
        (n, f) => {
          const view = scene.camera(b.camera!, f)!;
          const target: [number, number, number] = [
            view.position[0] + view.forward[0],
            view.position[1] + view.forward[1],
            view.position[2] + view.forward[2],
          ];
          return n + propsShown(scene, [rock], { position: view.position, target, lens: view.lens }, f);
        },
        0,
      );
      const mira = scene.subject(actorOf(r.doc, MIRA).id, b.frame_start)!;
      const eyes = projectPoint(scene.camera(b.camera!, b.frame_start)!, mira.eyes);
      return { shows, eyes };
    };
    // solved round her, the boulder shows beside her
    expect(staged('Medium of Mira at eye height, pine wall behind her.').shows).toBeGreaterThan(0);
    // its words keep it out: swung round her to where none of it shows, she still in the frame
    const out = staged('Medium of Mira at eye height, so the boulder is entirely out of frame.');
    expect(out.shows).toBe(0);
    expect(Math.abs(out.eyes.x)).toBeLessThan(0.9);
    expect(Math.abs(out.eyes.y)).toBeLessThan(0.9);
  });

  it('pans a camera that follows a walking single to the side its plan puts it on', () => {
    // rounds 30 to 33, C2·S3: Rosie's tracked steps up the trail, "ends LEFT OF CENTRE … with generous look room to
    // her right", held in the middle of the frame: "She ends right of centre with no lead room"
    const xs = () => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: 'tracking_follow',
        lensMm: 50,
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
        description: 'Medium of Mira walking up the trail, look room to her right.',
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2.5, z: 0, facingDeg: 90 } },
            [SHOT_B]: {
              [MIRA]: { x: -0.6, z: 0, facingDeg: 90, pose: 'walk', toX: 0.6, toZ: 0, arriveSec: 1.8 },
            },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      return [b.frame_start, b.frame_end].map(
        (f) => projectPoint(scene.camera(b.camera!, f)!, scene.subject(actorOf(doc, MIRA).id, f)!.chest).x,
      );
    };
    // followed, on the left third from its first frame to its last
    for (const x of xs()) expect(x).toBeLessThan(-0.33);
  });

  it('pans a composed single to where its words put it across the frame, its plan saying the middle', () => {
    // round 42, C1·S6: "Rosie holds centre-right at 0.62", planned in the centre and framed in the middle
    const x = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        lensMm: 50,
        layout: [{ castId: MIRA, side: 'centre', facing: 'right' }],
        description,
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2.5, z: 0, facingDeg: 90 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 70 } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      return projectPoint(
        scene.camera(b.camera!, b.frame_start)!,
        scene.subject(actorOf(doc, MIRA).id, b.frame_start)!.chest,
      ).x;
    };
    // solved round her, in the middle; put at 0.62 of the width, there (projected x 0.24)
    expect(Math.abs(x('Medium of Mira, three-quarters to frame right.'))).toBeLessThan(0.08);
    expect(
      Math.abs(x('Medium of Mira; Mira holds centre-right at 0.62, three-quarters to frame right.') - 0.24),
    ).toBeLessThan(0.07);
  });

  it('pans a composed group to where its words put its cast across the frame', () => {
    // round 49, C1·S1: "sign centre, Sammy 0.28, Rosie 0.70", staged with Sammy at 0.18 and Rosie at 0.51, "the right
    // third of the frame is empty pine"
    const xs = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { framing: 'wide', lensMm: 35, move: null, description });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -0.8, z: 0, facingDeg: 90 }, [PIP]: { x: 0.8, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const cam = scene.camera(a.camera!, a.frame_start)!;
      return [MIRA, PIP].map(
        (id) => projectPoint(cam, scene.subject(actorOf(doc, id).id, a.frame_start)!.chest).x,
      ) as [number, number];
    };
    // solved round them: as far either side of the middle
    const [m0, p0] = xs('Wide two-shot of Mira and Pip.');
    expect(Math.abs(m0 + p0)).toBeLessThan(0.1);
    // put at 0.15 and 0.5 of the width (projected −0.7 and 0): panned to the left, missing them as far either way
    const [m1, p1] = xs('Wide two-shot. Mira stands at 0.15 on the left. Pip sits at 0.5.');
    expect(m1).toBeLessThan(m0 - 0.2);
    expect(p1).toBeLessThan(p0 - 0.2);
    expect(Math.abs(m1 + 0.7 + p1 - 0) / 2).toBeLessThan(0.05);
  });

  it('stands a still group where its words put its cast across the frame, a pan leaving them far off', () => {
    // round 52, C1·S1: "Sammy on the near grass line at 0.28 … Rosie … at 0.68", 40 mm, solved 3.1 m from both of them:
    // "both figures on the borders", "Rosie reads at roughly Sammy's height"
    const staged = (
      description: string,
      framing: 'medium' | 'wide' = 'medium',
      at: [number, number, number, number] = [-1.6, 1.2, 0.4, -0.4],
    ) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { framing, lensMm: 40, move: 'locked_off', description });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: at[0], z: at[1], facingDeg: 120 },
              [PIP]: { x: at[2], z: at[3], facingDeg: 300 },
            },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const cam = scene.camera(a.camera!, a.frame_start)!;
      const [m, p] = [MIRA, PIP].map((id) => scene.subject(actorOf(doc, id).id, a.frame_start)!);
      // the crowns and feet of the two out of its frame at the frames the review reads
      const mid = Math.round((a.frame_start + a.frame_end) / 2);
      const cut = [a.frame_start, mid, a.frame_end].flatMap((f) =>
        [MIRA, PIP].flatMap((id) => {
          const x = scene.subject(actorOf(doc, id).id, f)!;
          return [x.head, x.feet].filter((q) => !inPicture(projectPoint(scene.camera(a.camera!, f)!, q)));
        }),
      ).length;
      return {
        cut,
        shares: [m, p].map((x) => (projectPoint(cam, x!.chest).x + 1) / 2),
        far: [m, p].map((x) => Math.hypot(x!.feet[0] - cam.position[0], x!.feet[1] - cam.position[1])),
        position: cam.position,
        lens: cam.lens,
      };
    };
    // its words putting them nowhere: framed round them, as far either side of the middle
    const plain = staged('Medium two-shot of Mira and Pip.');
    // put at 0.3 and 0.62 of the width: a pan alone misses them, stood where it meets both at its height and lens
    const said = staged('Medium two-shot. Mira on the near line at 0.3; Pip on the far line at 0.62.');
    expect(Math.abs(said.shares[0]! - 0.3)).toBeLessThan(0.04);
    expect(Math.abs(said.shares[1]! - 0.62)).toBeLessThan(0.04);
    // Mira, on the near line, the nearer the lens (round to the right, the shares met with Pip the nearer)
    expect(said.far[0]!).toBeLessThan(said.far[1]! - 1);
    expect(said.lens).toBe(plain.lens);
    expect(said.position[2]).toBeCloseTo(plain.position[2], 3);
    expect(
      Math.hypot(said.position[0] - plain.position[0], said.position[1] - plain.position[1]),
    ).toBeGreaterThan(0.25);
    // a wide, framing them whole: stood where they show whole still
    const whole = staged('Wide two-shot. Mira on the near line at 0.3; Pip on the far line at 0.62.', 'wide');
    expect(Math.abs(whole.shares[0]! - 0.3)).toBeLessThan(0.04);
    expect(whole.cut).toBe(0);
    // a metre apart, put at 0.15 and 0.85: only a camera in close shows them so, their crowns and feet out of its frame
    const apart = staged(
      'Wide two-shot. Mira on the near line at 0.15; Pip on the far line at 0.85.',
      'wide',
      [-0.5, 0.3, 0.5, -0.3],
    );
    expect(apart.cut).toBe(0);
  });

  it('tries in full only the spots for a group a glance does not rule out', () => {
    // round 60, C1·S1: of the spots meeting the shares best, 55 stood Rosie on the far line the nearer the lens and 42
    // made a jump cut with the wide after it; the first it could take was the 98th, past the 30 it tried
    const spots = Array.from({ length: 120 }, (_, i) => i);
    expect(spotsToTry(spots, (i) => i >= 97, 30)).toEqual(spots.slice(97, 127));
    // none ruled out: the first 30, in order; all ruled out: none
    expect(spotsToTry(spots, () => true, 30)).toEqual(spots.slice(0, 30));
    expect(spotsToTry(spots, () => false, 30)).toEqual([]);
    // the glance looks no further than the tries it fills
    let looked = 0;
    spotsToTry(spots, () => ++looked > 0, 30);
    expect(looked).toBe(30);
  });

  it("raises a still camera whose words keep one of its cast below another's feet, and the station it shares", () => {
    // round 51, C1·S5: "on a near line two body depths closer to camera … so his shoulder line stays below Rosie's
    // boots line", Sammy walking across in front of Rosie, filmed 1.1 m up: "Sammy and Rosie merge in S5's middle
    // frame"
    const staged = (a: string, b: string) => {
      const brief = openScene();
      const still = { framing: 'wide', lensMm: 24, move: 'locked_off', movement: 'static' } as const;
      const layout = [
        { castId: MIRA, side: 'left', facing: 'right' },
        { castId: PIP, side: 'right', facing: 'left' },
      ] as SceneBrief['shots'][number]['layout'];
      Object.assign(brief.shots[0]!, { ...still, description: a, layout });
      Object.assign(brief.shots[1]!, {
        ...still,
        description: b,
        castIds: [MIRA, PIP],
        elementIds: [],
        layout,
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -0.8, z: 1.2, facingDeg: 90 },
              [PIP]: { x: 0.6, z: -1.2, facingDeg: 270 },
            },
            [SHOT_B]: {
              [MIRA]: { x: -0.8, z: 1.2, facingDeg: 90, pose: 'walk', toX: 1.2, toZ: 1.2 },
              [PIP]: { x: 0.6, z: -1.2, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      const scene = new DeskScene(doc);
      const [sa, sb] = [shots.get(SHOT_A)!, shots.get(SHOT_B)!];
      const mira = actorOf(doc, MIRA).id;
      const pip = actorOf(doc, PIP).id;
      // how far under Pip's paws Mira's shoulder line shows at the frames the review reads, at the least
      const under = Math.min(
        ...[sb.frame_start, Math.round((sb.frame_start + sb.frame_end) / 2), sb.frame_end].map((f) => {
          const view = scene.camera(sb.camera!, f)!;
          const m = scene.subject(mira, f)!;
          const top = projectPoint(view, [m.chest[0], m.chest[1], m.feet[2] + 0.82 * m.height]);
          return projectPoint(view, scene.subject(pip, f)!.feet).y - top.y;
        }),
      );
      return {
        a: scene.camera(sa.camera!, sa.frame_start)!.position,
        b: scene.camera(sb.camera!, sb.frame_start)!.position,
        under,
      };
    };
    const plain = staged('Wide of Mira and Pip.', "Wide from S1's exact camera position. Mira walks right.");
    // solved for them: Mira's shoulders across the frame from Pip's paws, the station shared
    expect(plain.under).toBeLessThan(0);
    expect(plain.b[0]).toBeCloseTo(plain.a[0], 2);
    expect(plain.b[2]).toBeCloseTo(plain.a[2], 2);
    // its words keep her shoulder line below his paws: the station raised until it shows so, both shots' cameras there
    const words =
      "Wide from S1's exact camera position. Mira walks right on the near line, her shoulder line staying below Pip's paws.";
    const raised = staged('Wide of Mira and Pip.', words);
    expect(raised.under).toBeGreaterThanOrEqual(0.02);
    expect(raised.b[2]).toBeGreaterThan(plain.b[2] + 0.3);
    expect(raised.a[0]).toBeCloseTo(raised.b[0], 2);
    expect(raised.a[1]).toBeCloseTo(raised.b[1], 2);
    expect(raised.a[2]).toBeCloseTo(raised.b[2], 2);
    // a camera of its own: raised alone, the other where it stood
    const own = staged(
      'Wide of Mira and Pip.',
      words.replace("Wide from S1's exact camera position. ", 'Wide. '),
    );
    expect(own.under).toBeGreaterThanOrEqual(0.02);
    expect(own.a[2]).toBeCloseTo(plain.a[2], 2);
  });

  it('stands a station its shots each name back until it frames all their casts', () => {
    // round 52, C1·S2, S5 and S7, each naming another's camera: stood at S5's own, solved for Sammy walking on the near
    // line, S2's hop on the same mark 1.5 m from its 24 mm lens: "Sammy's head is cut off by the top border in all
    // three frames", critical
    const staged = (a: string, b: string) => {
      const brief = openScene();
      const still = { framing: 'wide', lensMm: 24, move: 'locked_off', movement: 'static' } as const;
      const layout = [
        { castId: MIRA, side: 'left', facing: 'right' },
        { castId: PIP, side: 'right', facing: 'right' },
      ] as SceneBrief['shots'][number]['layout'];
      Object.assign(brief.shots[0]!, { ...still, framing: 'medium', description: a, layout });
      Object.assign(brief.shots[1]!, {
        ...still,
        framing: 'medium',
        description: b,
        layout: [{ castId: MIRA, side: 'centre', facing: 'right' }],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: -0.8,
                z: 1.3,
                facingDeg: 90,
                beats: [
                  { atSec: 0.75, pose: 'crouch' },
                  { atSec: 1.35, pose: 'jump' },
                  { atSec: 1.75, pose: 'stand' },
                ],
              },
              [PIP]: { x: -0.5, z: 0, facingDeg: 90 },
            },
            [SHOT_B]: { [MIRA]: { x: -0.8, z: 1.3, facingDeg: 90, pose: 'walk', toX: 0, toZ: 1.3 } },
          },
        },
        brief,
      );
      const scene = new DeskScene(doc);
      const [sa, sb] = [shots.get(SHOT_A)!, shots.get(SHOT_B)!];
      const mira = actorOf(doc, MIRA).id;
      // her crown at the frames shot 1's review reads, the highest up its frame
      const crown = Math.max(
        ...[sa.frame_start, Math.round((sa.frame_start + sa.frame_end) / 2), sa.frame_end].map(
          (f) => projectPoint(scene.camera(sa.camera!, f)!, scene.subject(mira, f)!.head).y,
        ),
      );
      const [va, vb] = [scene.camera(sa.camera!, sa.frame_start)!, scene.camera(sb.camera!, sb.frame_start)!];
      return { crown, a: va.position, b: vb.position, lens: [va.lens, vb.lens] };
    };
    const one = "Medium from S2's exact camera position. Mira hops once on the spot.";
    const two = "Medium from S1's exact camera position. Mira walks right on the near line.";
    // stood at shot 2's own camera, as shot 1 names it alone: her hop takes her crown out of its top
    const named = staged(one, two.replace("from S1's exact camera position", 'of Mira'));
    expect(named.crown).toBeGreaterThan(0.88);
    expect(Math.hypot(named.a[0] - named.b[0], named.a[1] - named.b[1])).toBeLessThan(0.01);
    // each naming the other's: stood back along the floor until her crown keeps its room, both shots there, its height
    // and lens kept
    const each = staged(one, two);
    expect(each.crown).toBeLessThanOrEqual(0.88);
    expect(Math.hypot(each.a[0] - each.b[0], each.a[1] - each.b[1], each.a[2] - each.b[2])).toBeLessThan(
      0.01,
    );
    expect(each.a[2]).toBeCloseTo(named.a[2], 3);
    expect(each.lens).toEqual(named.lens);
    expect(Math.hypot(each.a[0], each.a[1])).toBeGreaterThan(Math.hypot(named.a[0], named.a[1]));
  });

  it('stands a station its shots each name back until their casts stand where their words put them across it', () => {
    // round 63, C1·S2, S5 and S7 at one station: "Sammy … at 0.28 … Rosie … at 0.62", stood where Sammy showed at 0.13
    // and Rosie at 0.79 in all three, half as far back as their words had it
    const staged = (a: string) => {
      const brief = openScene();
      const still = { framing: 'wide', lensMm: 24, move: 'locked_off', movement: 'static' } as const;
      Object.assign(brief.shots[0]!, {
        ...still,
        description: a,
        layout: [
          { castId: MIRA, side: 'left', facing: 'right' },
          { castId: PIP, side: 'right', facing: 'right' },
        ],
      });
      Object.assign(brief.shots[1]!, {
        ...still,
        framing: 'medium',
        description:
          "Medium from S1's exact camera position. Mira walks right on the near line, Pip on the far line.",
        castIds: [MIRA, PIP],
        layout: [
          { castId: MIRA, side: 'left', facing: 'right' },
          { castId: PIP, side: 'right', facing: 'right' },
        ],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1.6, z: 1.1, facingDeg: 90 },
              [PIP]: { x: -0.25, z: 0, facingDeg: 90 },
            },
            [SHOT_B]: {
              [MIRA]: { x: -1.6, z: 1.1, facingDeg: 90, pose: 'walk', toX: -0.7, toZ: 1.1 },
              [PIP]: { x: -0.25, z: 0, facingDeg: 90 },
            },
          },
        },
        brief,
      );
      const scene = new DeskScene(doc);
      const sa = shots.get(SHOT_A)!;
      const view = scene.camera(sa.camera!, sa.frame_start)!;
      const across = (cid: string) =>
        (projectPoint(view, scene.subject(actorOf(doc, cid).id, sa.frame_start)!.chest).x + 1) / 2;
      return { mira: across(MIRA), pip: across(PIP), at: view.position };
    };
    const plain = staged("Wide from S2's exact camera position. Mira on the near line, Pip on the far line.");
    const put = staged(
      "Wide from S2's exact camera position. Mira on the near line at 0.36. Pip on the far line at 0.56.",
    );
    const miss = (x: typeof plain) => [Math.abs(x.mira - 0.36), Math.abs(x.pip - 0.56)];
    // stood where it frames all their casts, the two further out than their words put them
    expect(miss(plain)[0]! + miss(plain)[1]!).toBeGreaterThan(0.2);
    // stood further back along the floor until each is within about a tenth of the frame's width of where its words
    // put it (as the station reads it, where its review reads it)
    for (const m of miss(put)) expect(m).toBeLessThanOrEqual(0.11);
    expect(miss(put)[0]! + miss(put)[1]!).toBeLessThan(miss(plain)[0]! + miss(plain)[1]!);
    expect(Math.hypot(put.at[0], put.at[1])).toBeGreaterThan(Math.hypot(plain.at[0], plain.at[1]));
  });

  it("measures how far a camera turns its cast's depth order round", () => {
    // the hiking film's round 63, C1·S1: Sammy on the near line (rideo z 1.1), Rosie on the far line (z 0), his camera
    // a little round to their right, stood round to their side for the shares: "S1 depth reversed"
    const feet: [number, number, number][] = [
      [-1.6, -1.1, 0],
      [0.49, 0, 0],
    ];
    const front = depthReversal(feet, [-1.74, -5.57, 1.16]);
    const solved = depthReversal(feet, [1.51, -3.18, 1.16]);
    const side = depthReversal(feet, [3.54, -0.87, 1.16]);
    // from the audience's side ahead of him, none; from a little round, a little; from their side, the most
    expect(front).toBe(0);
    expect(solved).toBeGreaterThan(0);
    expect(solved).toBeLessThan(0.3);
    expect(side).toBeGreaterThan(solved + 1);
    // one alone, or two at one depth, turn nothing round
    expect(depthReversal([feet[0]!], [3.54, -0.87, 1.16])).toBe(0);
    expect(depthReversal([feet[0]!, [0.49, -1.1, 0]], [3.54, -0.87, 1.16])).toBe(0);
  });

  it('ends a walk that would end one of the cast in front of another in the picture clear of it', () => {
    // round 53, C1·S5: "settles boots-planted at 0.58 — short of Rosie's screen position — with a visible band of
    // grass between the silhouettes in every frame", Sammy's walk on the near line ending in front of Rosie
    const staged = (pip: [number, number]) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        framing: 'wide',
        lensMm: 24,
        move: 'locked_off',
        description: 'Wide of the two. Mira walks right along the near line.',
      });
      const { doc, report, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1.6, z: 1.2, facingDeg: 90, pose: 'walk', toX: 0.4, toZ: 1.2 },
              [PIP]: { x: pip[0], z: pip[1], facingDeg: 270 },
            },
            [SHOT_B]: { [MIRA]: { x: 0.4, z: 1.2, facingDeg: 90 } },
          },
        },
        brief,
      );
      const [a, b] = [shots.get(SHOT_A)!, shots.get(SHOT_B)!];
      const scene = new DeskScene(doc);
      const mira = actorOf(doc, MIRA).id;
      const merged = checkShots(doc, { shots: [a.id] }).issues.filter(
        (i) => i.code === 'subjects_merged' && /at its last frame/.test(i.message),
      );
      return {
        end: scene.subject(mira, a.frame_end)!.feet,
        next: scene.subject(mira, b.frame_start)!.feet,
        merged: merged.length,
        warnings: report.warnings,
      };
    };
    // Pip on the far line behind where her walk ends as the camera sees them: ended sooner, clear of him, the next
    // shot's mark (where it ended) with it
    const behind = staged([0.85, -0.6]);
    expect(behind.end[0]).toBeLessThan(0.3);
    expect(behind.merged).toBe(0);
    expect(Math.hypot(behind.next[0] - behind.end[0], behind.next[1] - behind.end[1])).toBeLessThan(0.01);
    expect(
      behind.warnings.some((w) =>
        /Mira's walk ended in front of Pip in its picture: ended clear of Pip/.test(w),
      ),
    ).toBe(true);
    // Pip well to the side: walked as blocked
    const aside = staged([2.6, -0.6]);
    expect(aside.end[0]).toBeCloseTo(0.4, 3);
    expect(aside.warnings.some((w) => /walk ended in front of/.test(w))).toBe(false);
  });

  it('ends a walk leaving the frame of the camera its words stand its shot at inside that frame, the camera kept', () => {
    // round 51, C1·S7: "locked at the exact meadow-side position, height and lens of S2 and S5", Sammy's two strides
    // past S2's frame, the camera turned 12° to hold him and still clipping him: "S7 does not pick up where S5 ended, on
    // a different camera" (critical, as in rounds 43, 45 and 46), "Sammy clipped by the right border at S7's end"
    const SHOT_C = 'sht_0123456789cccc';
    const staged = (description: string) => {
      const brief = openScene();
      const still = { framing: 'wide', lensMm: 35, move: 'locked_off', movement: 'static' } as const;
      const layout = [
        { castId: MIRA, side: 'left', facing: 'right' },
        { castId: PIP, side: 'right', facing: 'left' },
      ] as SceneBrief['shots'][number]['layout'];
      Object.assign(brief.shots[0]!, { ...still, description: 'Wide of Mira and Pip.', layout });
      Object.assign(brief.shots[1]!, { ...still, description, castIds: [MIRA, PIP], elementIds: [], layout });
      brief.shots.push({
        ...structuredClone(brief.shots[1]!),
        id: SHOT_C,
        index: 2,
        framing: 'medium',
        description: 'Medium of Mira.',
        castIds: [MIRA],
        layout: [{ castId: MIRA, side: 'centre', facing: 'right' }],
      });
      const { doc, report, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -0.8, z: 0, facingDeg: 90 }, [PIP]: { x: 0.8, z: -1, facingDeg: 270 } },
            [SHOT_B]: {
              [MIRA]: {
                x: -0.8,
                z: 0,
                facingDeg: 90,
                pose: 'walk',
                toX: 4,
                toZ: 0,
                arriveSec: 2,
                beats: [{ atSec: 2, pose: 'stand' }],
              },
              [PIP]: { x: 0.8, z: -1, facingDeg: 270 },
            },
            [SHOT_C]: { [MIRA]: { x: 4, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      const scene = new DeskScene(doc);
      const [a, b, c] = [shots.get(SHOT_A)!, shots.get(SHOT_B)!, shots.get(SHOT_C)!];
      const [va, vb] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(b.camera!, b.frame_start)!];
      const mira = actorOf(doc, MIRA).id;
      const end = scene.subject(mira, b.frame_end)!;
      const cos =
        va.forward[0] * vb.forward[0] + va.forward[1] * vb.forward[1] + va.forward[2] * vb.forward[2];
      const feetApart = (f: number) =>
        Math.hypot(
          scene.subject(mira, f)!.feet[0] - end.feet[0],
          scene.subject(mira, f)!.feet[1] - end.feet[1],
        );
      return {
        apart: Math.hypot(
          va.position[0] - vb.position[0],
          va.position[1] - vb.position[1],
          va.position[2] - vb.position[2],
        ),
        turned: (Math.acos(Math.min(1, cos)) * 180) / Math.PI,
        end: projectPoint(vb, end.chest).x,
        // arrived by the middle of its shot; the next shot's mark, where it stood when the walk ended, with it
        middle: feetApart(Math.round((b.frame_start + b.frame_end) / 2)),
        next: feetApart(c.frame_start),
        warnings: report.warnings,
      };
    };
    // stood at shot 1's camera, looking where it looks: her walk ends just inside its frame (0.70 of its half-width)
    const at = staged("Wide from S1's exact camera position. Mira walks right past Pip.");
    expect(at.apart).toBeLessThan(0.01);
    expect(at.turned).toBeLessThan(0.5);
    expect(Math.abs(at.end - 0.7)).toBeLessThan(0.03);
    expect(at.middle).toBeLessThan(0.02);
    expect(at.next).toBeLessThan(0.02);
    expect(at.warnings.some((w) => /Mira's walk left that frame: ended at 0\.85 across it/.test(w))).toBe(
      true,
    );
    // where its words settle her (0.8 of the width: 0.6 of the half-width)
    const said = staged(
      "Wide from S1's exact camera position. Mira walks right and settles boots-planted at 0.8.",
    );
    expect(said.turned).toBeLessThan(0.5);
    expect(Math.abs(said.end - 0.6)).toBeLessThan(0.03);
  });

  it("raises no camera so far that a sign's plank hides the one its words keep the other below", () => {
    // round 51, C1·S5: Rosie on the far line just behind the trail sign, the plank brought down across her head by any
    // camera high enough to show Sammy's shoulders below her boots
    const staged = (sign: boolean) => {
      const brief = openScene();
      brief.elements.push({
        id: 'ele_0123456789sign',
        name: 'Wooden Trail Sign',
        description: 'A blank plank on a post at the trailhead.',
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      const layout = [
        { castId: PIP, side: 'left', facing: 'right' },
        { castId: MIRA, side: 'right', facing: 'left' },
      ] as SceneBrief['shots'][number]['layout'];
      Object.assign(brief.shots[0]!, {
        framing: 'wide',
        lensMm: 24,
        move: 'locked_off',
        movement: 'static',
        description: "Wide. Pip trots right on the near line, his head staying below Mira's feet.",
        elementIds: sign ? ['ele_0123456789sign'] : [],
        layout,
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [PIP]: { x: -0.8, z: 1.2, facingDeg: 90, pose: 'walk', toX: 1.2, toZ: 1.2 },
              [MIRA]: { x: 0.4, z: -1.2, facingDeg: 270 },
            },
            [SHOT_B]: { [MIRA]: { x: 0.4, z: -1.2, facingDeg: 270 } },
          },
          ...(sign ? { props: { ele_0123456789sign: { x: -0.05, z: -0.9 } } } : {}),
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const view = scene.camera(a.camera!, a.frame_start)!;
      const mira = scene.subject(actorOf(doc, MIRA).id, a.frame_start)!;
      const rays = scene.solidRays(a.frame_start);
      return { height: view.position[2], seen: !hiddenBehind(rays, view.position, [mira.eyes]) };
    };
    const open = staged(false);
    const signed = staged(true);
    // nothing in the way: raised; the plank just in front of her: kept low enough to see her eyes under it
    expect(open.height).toBeGreaterThan(signed.height + 0.3);
    expect(signed.seen).toBe(true);
  });

  it('pans a composed group to where its words put a prop beside it, by the word for a part of it', () => {
    // round 49, C1·S2: "post shaft at frame 0.45 … Sammy a full body width LEFT of the post at 0.30", the trail sign
    // framed at 0.18; the sign answers to "post" (a part of it), not to its own names
    const signX = (description: string) => {
      const brief = openScene();
      brief.elements.push({
        id: 'ele_0123456789sign',
        name: 'Wooden Trail Sign',
        description: 'A blank plank on a post at the trailhead.',
        kind: 'prop',
      } as SceneBrief['elements'][number]);
      brief.shots[0].elementIds.push('ele_0123456789sign');
      Object.assign(brief.shots[0]!, { framing: 'wide', lensMm: 35, move: null, description });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -0.8, z: 0, facingDeg: 90 }, [PIP]: { x: 0.8, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90 } },
          },
          props: { ele_0123456789sign: { x: 0, z: -1 } },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const sign = doc
        .listObjects()
        .find((o) => o.custom_props?.[DESK_PROPS.elementId] === 'ele_0123456789sign')!;
      const post = scene.origin(sign.id, a.frame_start);
      const chest = scene.subject(actorOf(doc, MIRA).id, a.frame_start)!.chest;
      return projectPoint(scene.camera(a.camera!, a.frame_start)!, [post[0], post[1], chest[2]]).x;
    };
    // behind them, where the camera framing them puts it; its post put at 0.3 of the width (projected −0.4): there
    const middle = signX('Wide two-shot of Mira and Pip.');
    expect(Math.abs(middle + 0.4)).toBeGreaterThan(0.2);
    expect(
      Math.abs(signX('Wide two-shot of Mira and Pip. The post at 0.3, its plank pointing right.') + 0.4),
    ).toBeLessThan(0.05);
    // a share in the clause of one of the cast is that one's: "Pip at 0.5 beside the post at 0.3" puts no post there
    expect(signX('Wide two-shot of Mira. Pip at 0.5 beside the post at 0.3.')).toBeCloseTo(
      signX('Wide two-shot of Mira. Pip at 0.5 beside the post.'),
      3,
    );
  });

  it('pans a composed single where it stands though its aim, at nobody, then meets a set piece', () => {
    // round 32, C3·S6: "Rosie sits centre, not in the right third", her pan refused because the line of its aim met the
    // footbridge's handrail, which hid nothing of her (the words put it at frame left)
    const staged = (pieces: NonNullable<BriefBlockingInput['pieces']>) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        lensMm: 50,
        layout: [{ castId: MIRA, side: 'right', facing: 'right' }],
        description: 'Medium of Mira at eye height.',
      });
      return stagedWith(
        {
          pieces,
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2.5, z: 0, facingDeg: 90 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 60 } },
          },
        },
        brief,
      );
    };
    const seen = (r: ReturnType<typeof staged>) => {
      const b = r.shots.get(SHOT_B)!;
      const scene = new DeskScene(r.doc);
      const f = Math.round((b.frame_start + b.frame_end) / 2);
      const cam = scene.camera(b.camera!, f)!;
      const chest = scene.subject(actorOf(r.doc, MIRA).id, f)!.chest;
      return { cam, chest, x: projectPoint(cam, chest).x };
    };
    // panned out to the right third with nothing in the way
    const free = seen(staged([]));
    expect(free.x).toBeGreaterThan(0.33);
    // a thin post standing on the line of that aim halfway to her, clear of the lines to her body
    const half = Math.hypot(...free.chest.map((c, i) => c - free.cam.position[i]!)) / 2;
    const at = free.cam.position.map((c, i) => c + free.cam.forward[i]! * half);
    const post = piece('post', {
      label: 'old post',
      x: at[0]!,
      z: -at[1]!,
      width: 0.08,
      depth: 0.08,
      height: at[2]! + 0.2,
    });
    expect(seen(staged([post])).x).toBeGreaterThan(0.33);
  });

  it("stands a camera its words put where another shot's stands there", () => {
    // round 26 and 27, C1·S7: "locked at the EXACT meadow-side position, height and lens of S2", "S7 is not the S2
    // camera"
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'wide',
      move: null,
      lensMm: 24,
      layout: [],
      description:
        'Wide, 24 mm, locked at the EXACT position, height and lens of S1, Mira alone by the kite.',
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -0.8, z: 0, facingDeg: 90 }, [PIP]: { x: 0.8, z: 0, facingDeg: 270 } },
          [SHOT_B]: { [MIRA]: { x: -0.5, z: 0, facingDeg: 30 } },
        },
      },
      brief,
    );
    const [a, b] = [shots.get(SHOT_A)!, shots.get(SHOT_B)!];
    const scene = new DeskScene(doc);
    const [va, vb] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(b.camera!, b.frame_start)!];
    for (const i of [0, 1, 2]) expect(vb.position[i]).toBeCloseTo(va.position[i]!, 2);
    expect(vb.lens).toBeCloseTo(va.lens, 3);
  });

  it("looks from where its words stand it as near where the other shot's camera looks as keeps its subject", () => {
    // round 32, C1·S7: S2's aim lost Sammy, who walks on to the right third, and S7 looked where its own camera looked:
    // "In S2 the post sits at ~0.55 frame width; in S7 it sits at ~0.32"
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'wide',
      move: null,
      lensMm: 24,
      layout: [],
      description:
        'Wide, 24 mm, locked at the EXACT position, height and lens of S1, Mira alone by the kite.',
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -0.8, z: 0, facingDeg: 90 }, [PIP]: { x: 0.8, z: 0, facingDeg: 270 } },
          // out past the edge of shot A's frame
          [SHOT_B]: { [MIRA]: { x: 2.8, z: 0, facingDeg: 30 } },
        },
      },
      brief,
    );
    const [a, b] = [shots.get(SHOT_A)!, shots.get(SHOT_B)!];
    const scene = new DeskScene(doc);
    const [va, vb] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(b.camera!, b.frame_start)!];
    const chest = scene.subject(actorOf(doc, MIRA).id, b.frame_start)!.chest;
    for (const i of [0, 1, 2]) expect(vb.position[i]).toBeCloseTo(va.position[i]!, 2);
    // she is in its frame, which turned from shot A's less than the way to her
    expect(Math.abs(projectPoint(vb, chest).x)).toBeLessThan(1);
    const yaw = (d: readonly number[]) => Math.atan2(d[1]!, d[0]!);
    const apart = (x: number, y: number) => Math.abs(((x - y + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
    const toHer = yaw([chest[0] - va.position[0]!, chest[1] - va.position[1]!]);
    // looking straight at her: 38° round from shot A's aim; as near it as keeps her, 11°
    expect(apart(yaw(vb.forward), yaw(va.forward))).toBeLessThan(apart(toHer, yaw(va.forward)) / 2);
  });

  it("holds one walked on near the edge of the other shot's frame a body width inside its own", () => {
    // round 33, C1·S7: S2's aim kept Sammy in frame by a hair, his chest at 0.91 of the half-width: "ends with Sammy
    // clipped at the right border", its words "a full body width of margin inside the right border"
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'wide',
      move: null,
      lensMm: 24,
      layout: [],
      description:
        'Wide, 24 mm, locked at the EXACT position, height and lens of S1, Mira alone by the kite.',
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -0.8, z: 0, facingDeg: 90 }, [PIP]: { x: 0.8, z: 0, facingDeg: 270 } },
          // inside the edge of shot A's frame: 0.9 of the half-width from its middle
          [SHOT_B]: { [MIRA]: { x: 2.5, z: 0, facingDeg: 30 } },
        },
      },
      brief,
    );
    const [a, b] = [shots.get(SHOT_A)!, shots.get(SHOT_B)!];
    const scene = new DeskScene(doc);
    const [va, vb] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(b.camera!, b.frame_start)!];
    for (const i of [0, 1, 2]) expect(vb.position[i]).toBeCloseTo(va.position[i]!, 2);
    const chest = scene.subject(actorOf(doc, MIRA).id, b.frame_start)!.chest;
    expect(Math.abs(projectPoint(va, chest).x)).toBeGreaterThan(0.85);
    expect(Math.abs(projectPoint(vb, chest).x)).toBeLessThan(0.75);
  });

  it('pushes a composed push-in no further than its subjects keep their room', () => {
    // round 25: C3·S8, "the push eats the margins … Sammy's head has almost no headroom"; C1·S4, "the top of
    // Sammy's head and his raised paw are both within a hair of the top border"
    const brief = openScene();
    asChild(brief);
    Object.assign(brief.shots[0]!, {
      framing: 'medium_close',
      move: 'push_in',
      layout: [],
      description: 'Medium close two-shot, the camera pushing in on them.',
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -0.4, z: 0, facingDeg: 30 }, [PIP]: { x: 0.4, z: 0, facingDeg: 330 } },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const cam = scene.camera(a.camera!, a.frame_end)!;
    for (const id of [actorOf(doc, MIRA).id, actorOf(doc, PIP).id]) {
      const s = scene.subject(id, a.frame_end)!;
      const top = projectPoint(cam, [
        s.chest[0],
        s.chest[1],
        Math.max(s.head[2], scene.bounds(id, a.frame_end).max[2]),
      ]);
      expect(top.y).toBeLessThan(0.9);
      for (const k of [1, -1]) {
        const side = [s.facing[1] * k * 0.11 * s.height, -s.facing[0] * k * 0.11 * s.height];
        const p = projectPoint(cam, [s.chest[0] + side[0]!, s.chest[1] + side[1]!, s.chest[2]]);
        expect(Math.abs(p.x)).toBeLessThan(0.94);
      }
    }
    // still a push: the end is nearer than the start
    const from = scene.camera(a.camera!, a.frame_start)!.position;
    const target = scene.subject(actorOf(doc, MIRA).id, a.frame_start)!.chest;
    expect(Math.hypot(...cam.position.map((x, i) => x - target[i]!))).toBeLessThan(
      Math.hypot(...from.map((x, i) => x - target[i]!)) - 0.05,
    );
  });

  it('tilts a composed push-in up onto the head it would push out of the frame', () => {
    // round 29, C3·S2: "The push starts upper-chest and ends tight on the head and shoulders", tilted down 20°: the
    // room of the head let it push 7 % of the way, "S2's push-in never happens"
    const brief = openScene();
    asChild(brief);
    Object.assign(brief.shots[0]!, {
      framing: 'medium_close',
      move: 'push_in',
      lensMm: 85,
      layout: [],
      description:
        'Medium close of Mira, tilted down 20 degrees, the push ends tight on her head and shoulders.',
    });
    const { doc, shots } = stagedWith(
      { shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 30 } } } },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const [start, end] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(a.camera!, a.frame_end)!];
    const mira = actorOf(doc, MIRA).id;
    const s = scene.subject(mira, a.frame_end)!;
    const dist = (v: { position: readonly number[] }) =>
      Math.hypot(...v.position.map((x, i) => x - s.chest[i]!));
    // the full push, a third of the way (not the most of it the room of her head allowed straight on)
    expect(dist(end)).toBeLessThan(dist(start) * 0.7);
    // tilted up as it went, her head under the frame's top, her shoulders above its bottom
    expect(end.forward[2]).toBeGreaterThan(start.forward[2] + 0.01);
    const top = projectPoint(end, [
      s.chest[0],
      s.chest[1],
      Math.max(s.head[2], scene.bounds(mira, a.frame_end).max[2]),
    ]);
    expect(top.y).toBeLessThan(0.9);
    expect(projectPoint(end, s.chest).y).toBeGreaterThan(-1);
  });

  it('pushes a composed push-in onto a lowered head as far as the joints of the shoulders stay in frame', () => {
    // round 32, C3·S2: "The push starts on a loose upper-chest crop and ends visibly tight on head and shoulders", his
    // chin tucked: the mid-chest held in frame stopped it 60 % of the way, "Head size is essentially unchanged"
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      framing: 'medium_close',
      move: 'push_in',
      lensMm: 85,
      layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
      description:
        'Chest-up medium close of Mira, tilted down 20°, head lowered to the stone, the push starts on a loose ' +
        'upper-chest crop and ends tight on head and shoulders.',
    });
    brief.shots[0]!.castIds = [MIRA];
    const { doc, shots } = stagedWith(
      {
        pieces: [piece('stone', { label: 'stone', x: 1.2, z: 1.2, width: 0.4, depth: 0.4, height: 0.15 })],
        shots: {
          [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 60, beats: [{ atSec: 0, lookAt: 'stone' }] } },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const [start, end] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(a.camera!, a.frame_end)!];
    const mira = actorOf(doc, MIRA).id;
    const [s0, s1] = [scene.subject(mira, a.frame_start)!, scene.subject(mira, a.frame_end)!];
    const dist = (v: { position: readonly number[] }, c: readonly number[]) =>
      Math.hypot(...v.position.map((x, i) => x - c[i]!));
    // pushed in more than a fifth of the way (its mid-chest kept in frame: 15 %)
    expect(dist(end, s1.chest) / dist(start, s0.chest)).toBeLessThan(0.8);
    // her head under the frame's top, the joints of her shoulders above its bottom
    expect(projectPoint(end, s1.head).y).toBeLessThan(0.9);
    expect(projectPoint(end, [s1.chest[0], s1.chest[1], s1.chest[2] + 0.08 * s1.height]).y).toBeGreaterThan(
      -1,
    );
  });

  it('pushes a composed push-in whose first frame leaves the head little room no nearer the top', () => {
    // round 41, C3·S2: its first frame's crown at 88 % of the half-height, pushed the whole way untilted, "By the middle
    // frame the crown of the head is at the top edge and in the end frame it is cut off"
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      framing: 'medium_close',
      move: 'push_in',
      lensMm: 85,
      layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
      description:
        'Chest-up medium close of Mira, tilted down 20°, the push ends tight on her head and shoulders.',
    });
    brief.shots[0]!.castIds = [MIRA];
    const { doc, shots } = stagedWith(
      { shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 45 } } } },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const mira = actorOf(doc, MIRA).id;
    const crown = (f: number) => {
      const s = scene.subject(mira, f)!;
      return [s.chest[0], s.chest[1], Math.max(s.head[2], scene.bounds(mira, f).max[2])] as const;
    };
    // its camera aimed lower until her crown is past the room a push keeps (88 % of the half-height)
    const cam = scene.camera(a.camera!, a.frame_start)!;
    const aim = cam.position.map((x, i) => x + cam.forward[i]! * 2) as [number, number, number];
    let pose = { position: [...cam.position] as [number, number, number], target: aim, lens: cam.lens! };
    const top = (p: typeof pose, f: number, t: number, room: PushRoom = { amount: 0, lift: 0 }) => {
      const at = movePoseAt(p, 'push_in', t, scene.aspect, room.amount, room.lift);
      return projectPoint(viewFromPose(at.position, at.target, at.lens, scene.aspect), [...crown(f)]).y;
    };
    for (let drop = 0; top(pose, a.frame_start, 0) < 0.91 && drop < 1; drop += 0.005)
      pose = { ...pose, target: [aim[0], aim[1], aim[2] - drop] };
    const start = top(pose, a.frame_start, 0);
    expect(start).toBeGreaterThan(0.9);
    expect(start).toBeLessThan(0.95);
    const spec = shotSpec(
      scene,
      { ...a, framing: 'medium_close', move: 'push_in', lens_mm: 85 },
      0,
      null,
      true,
    );
    const room = pushRoom(scene, spec, a, pose);
    // still a push, her crown at its middle and last frames no nearer the top than at its first
    expect(room.amount).toBeGreaterThan(0);
    const mid = Math.round((a.frame_start + a.frame_end) / 2);
    expect(top(pose, mid, (mid - a.frame_start) / (a.frame_end - a.frame_start), room)).toBeLessThanOrEqual(
      start + 1e-6,
    );
    expect(top(pose, a.frame_end, 1, room)).toBeLessThanOrEqual(start + 1e-6);
  });

  it('pulls out and pushes in as little as its words make the move shallow', () => {
    // round 30, C2·S6: "The very shallow pull-out keeps both figures at least half the frame height in the last
    // frame", pulled out the library's full move on top of a jump cut's pull-back: "Pull-out goes too far"
    const moved = (move: 'pull_out' | 'push_in', words: string) => {
      const brief = openScene();
      asChild(brief);
      Object.assign(brief.shots[0]!, { framing: 'medium', move, layout: [], description: words });
      const { doc, shots } = stagedWith(
        { shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 30 } } } },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const [start, end] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(a.camera!, a.frame_end)!];
      const chest = scene.subject(actorOf(doc, MIRA).id, a.frame_end)!.chest;
      const dist = (v: { position: readonly number[] }) =>
        Math.hypot(...v.position.map((x, i) => x - chest[i]!));
      return dist(end) / dist(start);
    };
    // the library's pull-out: a third further; a very shallow one a twelfth
    expect(moved('pull_out', 'Medium of Mira, the camera pulls out.')).toBeGreaterThan(1.25);
    const shallow = moved('pull_out', 'Medium of Mira; the very shallow pull-out keeps her large in frame.');
    expect(shallow).toBeGreaterThan(1.03);
    expect(shallow).toBeLessThan(1.15);
    // a shallow push-in half the library's
    const push = moved('push_in', 'Medium of Mira, a shallow push toward her.');
    expect(push).toBeGreaterThan(0.75);
    expect(push).toBeLessThan(0.95);
  });

  it('dollies a composed lateral dolly no faster than one who walks its way, never past those in frame', () => {
    // round 32, C1·S5: "ends on an empty frame — both pandas walk out of the shot … The dolly right plus Sammy's
    // three strides outrun the frame", the library's 1.5 m dolly past a 0.7 m walk and one who stood
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      framing: 'medium',
      move: 'dolly_right',
      lensMm: 35,
      layout: [],
      description: 'Medium tracking, 35 mm, one slow dolly right as Mira walks on past Pip.',
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -0.8, z: 0.45, facingDeg: 90, pose: 'walk', toX: -0.1, toZ: 0.45, arriveSec: 2 },
            [PIP]: { x: -0.75, z: -0.3, facingDeg: 90 },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const [start, end] = [scene.camera(a.camera!, a.frame_start)!, scene.camera(a.camera!, a.frame_end)!];
    const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
    const x = (view: typeof start, id: string, f: number) =>
      projectPoint(view, scene.subject(id, f)!.chest).x;
    // the walker no further back in the frame at its end than she started (the library's dolly: 0.64 further), both
    // still in it
    expect(x(end, mira, a.frame_end)).toBeGreaterThan(x(start, mira, a.frame_start) - 0.1);
    for (const id of [mira, pip]) expect(Math.abs(x(end, id, a.frame_end))).toBeLessThan(0.92);
    expect(checkShots(doc).issues.filter((i) => i.code === 'subject_out_of_frame')).toEqual([]);
    // still a dolly right, less far than the library's 1.5 m
    const right = [start.forward[1], -start.forward[0]];
    const moved =
      (end.position[0] - start.position[0]) * right[0]! + (end.position[1] - start.position[1]) * right[1]!;
    expect(moved / Math.hypot(right[0]!, right[1]!)).toBeGreaterThan(0.2);
    expect(Math.hypot(end.position[0] - start.position[0], end.position[1] - start.position[1])).toBeLessThan(
      1.2,
    );
  });

  it('lifts the chin of a look_up beat looking at one level with it, there or put away', () => {
    // round 25, C2·S3: Rosie, "her chin lifts a clear 20 degrees and her eyes angle up toward frame right at
    // Sammy", her look_up at him level: "her head is level and her gaze is straight ahead"
    const staged = (pose: 'look_up' | 'talk') => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, { framing: 'medium', move: null, layout: [] });
      asChild(brief);
      return stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1, z: 0, facingDeg: 90, beats: [{ atSec: 1, lookAt: PIP, pose }] },
              [PIP]: { x: 1, z: 0, facingDeg: 270 },
            },
            [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90, beats: [{ atSec: 1, lookAt: PIP, pose }] } },
          },
        },
        brief,
      );
    };
    // how far up from her eyes (degrees) the head's full look goes at `frame`, and toward whom
    const up = (doc: SceneDoc, frame: number) => {
      const mira = actorOf(doc, MIRA).id;
      const bones = new FrameState(doc, frame).get<ObjectData>('object', mira)!.pose.bones;
      const c = bones.head.constraints?.find((x) => x.type === 'TRACK_TO' && (x.influence ?? 0) > 0.99);
      const at = new FrameState(doc, frame).world(c!.target!)!;
      const sub = new DeskScene(doc).subject(mira, frame)!;
      const d = Math.hypot(at[12]! - sub.eyes[0], at[13]! - sub.eyes[1]);
      return { deg: (Math.atan2(at[14]! - sub.eyes[2], d) * 180) / Math.PI, of: lookOf(doc, c!.target!) };
    };
    const lifted = staged('look_up');
    const a = lifted.shots.get(SHOT_A)!;
    const b = lifted.shots.get(SHOT_B)!;
    const pip = actorOf(lifted.doc, PIP).id;
    for (const f of [a.frame_start + 40, b.frame_start + 40]) {
      const u = up(lifted.doc, f);
      expect(u.deg).toBeGreaterThan(19);
      expect(u.of).toMatch(pip);
    }
    // a talk to him looks at him, level
    const level = staged('talk');
    expect(Math.abs(up(level.doc, a.frame_start + 40).deg)).toBeLessThan(10);
  });

  it('looks at one put away where it was last seen, at its eyes, and turns round to it there', () => {
    const brief = openScene();
    Object.assign(brief.shots[1]!, { framing: 'medium', move: null, layout: [] });
    asChild(brief);
    // Pip walks off to the right in shot A; shot B is Mira's alone, facing left, and she looks after him: put
    // away, he is parked on his opening mark at the left
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 0, z: 1, facingDeg: 0 },
            [PIP]: { x: -2, z: 0, facingDeg: 90, pose: 'walk', toX: 2, toZ: 0 },
          },
          [SHOT_B]: { [MIRA]: { x: 0, z: 1, facingDeg: 270, beats: [{ atSec: 0.5, lookAt: PIP }] } },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    const scene = new DeskScene(doc);
    expect(scene.subject(pip, b.frame_end)!.hidden).toBe(true);
    const seen = scene.subject(pip, a.frame_end)!.eyes;
    // her head tracks a point at his eyes where shot A left him, not the point he is shrunk to on the floor
    const point = doc
      .listObjects()
      .find((o) => prop(o, DESK_PROPS.role) === 'look' && String(prop(o, 'desk_look_of')).startsWith(pip))!;
    expectNear([...point.location], [...seen], 1e-6, 'last seen');
    expect(lookAt(doc, mira, (t) => t === point.id, b.frame_end)).toBeCloseTo(1, 5);
    // and she turns round to him there (rideo heading from (0, 1) to (2, 0), across the set: opened to the
    // audience, open.ts), not to his opening mark
    const heading = (Math.atan2(2 - 0, 0 - 1) * 180) / Math.PI;
    expect(toward(facing(doc, mira, b.frame_end), openedHeading(heading))).toBeLessThan(5);
  });

  it("cheats an over-the-shoulder's far eyeline off the lens: the far face three-quarters past the near shoulder", () => {
    // round 26: C2·S4 "Sammy looks straight down the lens", C1·S3 "Rosie addresses the lens, not Sammy's near eye"
    const brief = openScene();
    Object.assign(brief.shots[0]!, { framing: 'over_shoulder', move: null, lensMm: 50, layout: [] });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -0.6, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: PIP }] },
            [PIP]: { x: 0.6, z: 0, facingDeg: 270, beats: [{ atSec: 0, lookAt: MIRA }] },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const mid = Math.round((a.frame_start + a.frame_end) / 2);
    const cam = scene.camera(a.camera!, mid)!;
    const dist = (id: string) => {
      const c = scene.subject(id, mid)!.chest;
      return Math.hypot(c[0] - cam.position[0], c[1] - cam.position[1]);
    };
    const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
    const far = dist(mira) > dist(pip) ? mira : pip;
    // how far (degrees) the far face turns from the lens
    const faceTurn = (frame: number) => {
      const sub = scene.subject(far, frame)!;
      const at = scene.camera(a.camera!, frame)!.position;
      const to = [at[0] - sub.eyes[0], at[1] - sub.eyes[1]];
      const face = sub.face ?? sub.facing;
      const cos =
        (face[0] * to[0] + face[1] * to[1]) / Math.hypot(to[0]!, to[1]!) / Math.hypot(face[0], face[1]);
      return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    };
    // the far face turned past the near shoulder, well off the lens (its eyeline to the near head, with the camera
    // behind that shoulder, is under 20° off it), all through the shot
    for (const f of [a.frame_start + 2, mid, a.frame_end - 1])
      expect(faceTurn(f), `${f}`).toBeGreaterThan(30);
  });

  it("turns an over-the-shoulder's far one, square to the lens, three-quarters to the side its plan faces it", () => {
    // round 35, C1·S3: Rosie, blocked facing Sammy 14° off the lens behind his shoulder, asked "three-quarters toward
    // lens-LEFT and Sammy's near eye — never chest to lens": "Her shoulders and hips read chest-to-camera"
    const farTurn = (
      layout: SceneBrief['shots'][number]['layout'],
      turn: { atSec: number; facingDeg: number }[] = [],
      at = 0.5,
    ) => {
      const brief = openScene();
      asChild(brief);
      Object.assign(brief.shots[0]!, { framing: 'over_shoulder', move: null, lensMm: 50, layout });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -0.6, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: PIP }] },
              [PIP]: { x: 0.6, z: 0, facingDeg: 270, beats: [{ atSec: 0, lookAt: MIRA }, ...turn] },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const mid = Math.round(a.frame_start + (a.frame_end - 1 - a.frame_start) * at);
      const view = scene.camera(a.camera!, mid)!;
      const sub = scene.subject(actorOf(doc, PIP).id, mid)!;
      const to = [view.position[0] - sub.feet[0], view.position[1] - sub.feet[1]];
      const cos = (sub.facing[0] * to[0]! + sub.facing[1] * to[1]!) / Math.hypot(to[0]!, to[1]!);
      return {
        off: (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI,
        left: sub.facing[0] * view.right[0] + sub.facing[1] * view.right[1] < 0,
        heading: (Math.atan2(sub.facing[0], -sub.facing[1]) * 180) / Math.PI,
      };
    };
    const PLAN = [
      { castId: MIRA, side: 'left' as const, facing: 'away' as const },
      { castId: PIP, side: 'right' as const, facing: 'left' as const },
    ];
    const planned = farTurn(PLAN);
    expect(planned.off).toBeGreaterThan(35);
    expect(planned.off).toBeLessThan(55);
    expect(planned.left).toBe(true);
    // without a plan facing it to a side, square to the lens as blocked
    expect(farTurn([]).off).toBeLessThan(35);
    // one a beat turns later (round 35's C2·S4: Sammy facing the lens until he turns to sit at 1.4 s, "Sammy faces
    // the lens at the open instead of 45 degrees off it"): three-quarters until that turn, then as the beat turns it
    const turn = [{ atSec: 1.5, facingDeg: 240 }];
    const first = farTurn(PLAN, turn, 0);
    expect(first.off).toBeGreaterThan(35);
    expect(first.left).toBe(true);
    expect(Math.abs((((farTurn(PLAN, turn, 1).heading - -120) % 360) + 540) % 360) - 180).toBeLessThan(3);
  });

  it('stands an over-the-shoulder back until its near head is whole in the frame where its words keep it so', () => {
    // the hiking film's rounds 61 to 63, C1·S3, 70 mm, Rosie planned in the centre: "camera pulled back and lowered until
    // the entire back of Sammy's head and his right shoulder are inside the left quarter with a hand-width of sky above
    // his ear", his head cut by the frame's top and left: "Over-shoulder foreground head still cropped"
    const nearHead = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        framing: 'over_shoulder',
        move: null,
        lensMm: 70,
        description,
        layout: [
          { castId: MIRA, side: 'left', facing: 'away' },
          { castId: PIP, side: 'centre', facing: 'left' },
        ],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -2.8, z: 1, facingDeg: 139.57, beats: [{ atSec: 0.1, lookAt: PIP }] },
              [PIP]: {
                x: -1.65,
                z: -0.35,
                facingDeg: -40.43,
                pose: 'talk',
                beats: [{ atSec: 0.1, lookAt: MIRA }],
              },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const view = scene.camera(a.camera!, a.frame_start)!;
      const sub = scene.subject(actorOf(doc, MIRA).id, a.frame_start)!;
      const top = projectPoint(view, [sub.eyes[0], sub.eyes[1], sub.feet[2] + sub.height]);
      return { y: top.y, x: Math.abs(top.x) };
    };
    const plain = nearHead('Over-the-shoulder close past Mira at Pip, Pip centre at 0.55.');
    const whole = nearHead(
      "Over-the-shoulder close past Mira at Pip, Pip centre at 0.55, the entire back of Mira's head inside the frame.",
    );
    // as solved, a shoulder at the frame's edge, the top of her head out of the frame or at its edge
    expect(plain.y > 0.88 || plain.x > 0.8).toBe(true);
    // its words keep her head whole: stood back until the top of it keeps its room and its side comes in
    expect(whole.y).toBeLessThanOrEqual(0.88);
    expect(whole.x).toBeLessThanOrEqual(0.85);
  });

  it('stands an over-the-shoulder close behind the near shoulder, below its head, where its words cut that head out', () => {
    // the hiking film's rounds 66 to 69, C2·S4: "lens 0.4 m behind Rosie's right shoulder, her head out of frame", stood
    // back until her shoulder was the frame's edge, 2.1 m behind her: "S4 is a back-view two-shot, not a true
    // over-shoulder"
    const near = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        framing: 'over_shoulder',
        move: null,
        lensMm: 50,
        description,
        layout: [
          { castId: MIRA, side: 'left', facing: 'away' },
          { castId: PIP, side: 'right', facing: 'left' },
        ],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -2.8, z: 1, facingDeg: 139.57, beats: [{ atSec: 0.1, lookAt: PIP }] },
              [PIP]: { x: -1.65, z: -0.35, facingDeg: -40.43, beats: [{ atSec: 0.1, lookAt: MIRA }] },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const view = scene.camera(a.camera!, a.frame_start)!;
      const m = scene.subject(actorOf(doc, MIRA).id, a.frame_start)!;
      const p = scene.subject(actorOf(doc, PIP).id, a.frame_start)!;
      return {
        chin: projectPoint(view, [m.eyes[0], m.eyes[1], m.feet[2] + 0.87 * m.height]).y,
        pip: projectPoint(view, p.eyes),
        back: Math.hypot(view.position[0] - m.feet[0], view.position[1] - m.feet[1]),
        out: checkShots(doc).issues.filter((i) => /Mira is out of frame/.test(i.message)),
      };
    };
    const plain = near('Over-the-shoulder medium past Mira at Pip.');
    const cut = near(
      "Over-the-shoulder medium, 50 mm, lens 0.4 m behind Mira's right shoulder, her head out of frame.",
    );
    // as solved, her head in the frame, the camera stood back from her
    expect(plain.chin).toBeLessThan(1);
    // cut: within a metre of her, her chin past the frame's top, Pip's eyes in the frame, and the plan reads her in
    // it by her shoulder
    expect(cut.back).toBeLessThan(1);
    expect(cut.back).toBeLessThan(plain.back);
    expect(cut.chin).toBeGreaterThan(1);
    expect(Math.abs(cut.pip.x)).toBeLessThan(0.9);
    expect(Math.abs(cut.pip.y)).toBeLessThan(0.9);
    expect(cut.out).toEqual([]);
  });

  it('tilts an over-the-shoulder that cuts its near head down to a far one seated, not up at its eyes', () => {
    // the hiking film's round 71, C2·S4: lowered under Rosie's chin and looking at Sammy's eyes, "Sammy occupies about
    // a third of frame height … the right half is blank sky", his sit-down cut off at his waist
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      framing: 'over_shoulder',
      move: null,
      lensMm: 50,
      description:
        "Over-the-shoulder medium, 50 mm, lens 0.4 m behind Mira's right shoulder, her head out of frame.",
      layout: [
        { castId: MIRA, side: 'left', facing: 'away' },
        { castId: PIP, side: 'right', facing: 'left' },
      ],
    });
    const { doc, shots } = stagedWith(
      {
        pieces: [
          piece('block', { label: 'stone block', x: -1.5, z: -0.5, width: 0.5, depth: 0.5, height: 0.4 }),
        ],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -2.8, z: 1, facingDeg: 139.57, beats: [{ atSec: 0.1, lookAt: PIP }] },
            [PIP]: {
              x: -1.65,
              z: -0.35,
              facingDeg: -40.43,
              pose: 'sit',
              beats: [{ atSec: 0.1, lookAt: MIRA }],
            },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const at = a.frame_end - 1;
    const view = scene.camera(a.camera!, at)!;
    const m = scene.subject(actorOf(doc, MIRA).id, at)!;
    const p = scene.subject(actorOf(doc, PIP).id, at)!;
    // her chin past the frame's top; his head in the frame, his seated chest above its middle and his boots in it (looked
    // at in the eyes from under her chin, his chest fell below the middle and his boots to the frame's bottom)
    expect(projectPoint(view, [m.eyes[0], m.eyes[1], m.feet[2] + 0.87 * m.height]).y).toBeGreaterThan(1);
    expect(projectPoint(view, p.head).y).toBeLessThan(0.9);
    expect(projectPoint(view, p.chest).y).toBeGreaterThan(0);
    expect(projectPoint(view, p.feet).y).toBeGreaterThan(-0.9);
  });

  it("turns an over-the-shoulder's far one who sits down there three-quarters to its side, seated so", () => {
    // round 37, C2·S4: Sammy, blocked facing Rosie and sitting down on the root at 1.65 s, left square to the lens
    // (turned through the solved camera, a seated body would leave its seat), "Sammy faces the lens"
    const seat = piece('block', { label: 'stone block', x: 1.05, z: 0, width: 0.5, depth: 0.5, height: 0.4 });
    const sits = (layout: SceneBrief['shots'][number]['layout']) => {
      const brief = openScene();
      asChild(brief);
      Object.assign(brief.shots[0]!, { framing: 'over_shoulder', move: null, lensMm: 50, layout });
      const { doc, shots } = stagedWith(
        {
          pieces: [seat],
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -0.6, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: PIP }] },
              [PIP]: {
                x: 0.6,
                z: 0,
                facingDeg: 270,
                beats: [
                  { atSec: 0, lookAt: MIRA },
                  { atSec: 1, pose: 'sit', lookAt: MIRA },
                ],
              },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const end = a.frame_end - 1;
      const view = scene.camera(a.camera!, end)!;
      const sub = scene.subject(actorOf(doc, PIP).id, end)!;
      const to = [view.position[0] - sub.feet[0], view.position[1] - sub.feet[1]];
      const cos = (sub.facing[0] * to[0]! + sub.facing[1] * to[1]!) / Math.hypot(to[0]!, to[1]!);
      const hips = new FrameState(doc, end).boneMatrix(actorOf(doc, PIP).id, 'hips')!.matrix;
      return {
        off: (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI,
        left: sub.facing[0] * view.right[0] + sub.facing[1] * view.right[1] < 0,
        // over the block, above its top
        seated: Math.abs(hips[12]! - 1.05) < 0.3 && Math.abs(hips[13]!) < 0.3 && hips[14]! > 0.4,
      };
    };
    const planned = sits([
      { castId: MIRA, side: 'left', facing: 'away' },
      { castId: PIP, side: 'right', facing: 'left' },
    ]);
    expect(planned.off).toBeGreaterThan(35);
    expect(planned.off).toBeLessThan(70);
    expect(planned.left).toBe(true);
    expect(planned.seated).toBe(true);
    // without a plan facing it to a side, square to the lens as blocked
    expect(sits([]).off).toBeLessThan(35);
  });

  it('solves the cameras after the beats: an over-the-shoulder looks at one who sits down where he mostly is', () => {
    const brief = openScene();
    Object.assign(brief.shots[0]!, { framing: 'over_shoulder', move: null, lensMm: 40, layout: [] });
    asChild(brief);
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -0.9, z: 0, facingDeg: 90 },
            [PIP]: { x: 0.9, z: 0, facingDeg: 270, beats: [{ atSec: 0.3, pose: 'sit_ground' }] },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const pip = actorOf(doc, PIP).id;
    const standing = scene.subject(pip, a.frame_start)!.eyes[2];
    const seated = scene.subject(pip, a.frame_end)!.eyes[2];
    expect(seated).toBeLessThan(standing - 0.3);
    // the height the camera's aim passes him at: below his standing eyes, toward where he sits (solved before
    // the beats, it looked where he stood at the first frame, and he sat down out of the bottom of the frame),
    // above the floor
    const m = new FrameState(doc, a.frame_start).world(a.camera!)!;
    const feet = scene.subject(pip, a.frame_start)!.feet;
    const along = Math.hypot(feet[0] - m[12]!, feet[1] - m[13]!);
    const aim = m[14]! + (-m[10]! / Math.hypot(m[8]!, m[9]!)) * along;
    expect(aim).toBeLessThan(standing - 0.1);
    expect(aim).toBeGreaterThan(0);
    expect(seated).toBeGreaterThan(0);
    // seated, whole in the frame: from his feet to the top of his head (round 22: "the settle onto the root is
    // entirely out of frame", looked at by his eyes over the shot)
    const view = shotCameraView(scene, a, a.frame_end)!;
    const end = scene.subject(pip, a.frame_end)!;
    for (const p of [end.feet, end.head]) {
      const q = projectPoint(view, p);
      expect(Math.abs(q.y)).toBeLessThan(1);
    }
    // and standing at the first frame, his head in it too: the camera steps back until his whole settle fits
    // (round 24: Sammy's head above the frame at the first, "the seated figure's boots cut off" at the others)
    const first = projectPoint(
      shotCameraView(scene, a, a.frame_start)!,
      scene.subject(pip, a.frame_start)!.head,
    );
    expect(first.y).toBeLessThan(0.95);
    expect(projectPoint(view, end.feet).y).toBeGreaterThan(-0.95);
  });

  it("never refits a host's shot to a back nobody asked for, and keeps a walk filmed across its path", () => {
    // Mira alone in shot B, planned at the right facing left, at every heading: no refit to her back
    for (const facingDeg of [0, 90, 180, 270]) {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        layout: [{ castId: MIRA, side: 'right', facing: 'left' }],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg } },
          },
        },
        brief,
      );
      expect(shots.get(SHOT_B)!.angle, `facing ${facingDeg}`).not.toBe('back');
      void doc;
    }
    // she walks off to the right and turns round at the end to look back at Pip (put away, last seen at the
    // left): filmed across her walk, as one who walks off a footbridge and turns back (round 20's "Rosie faces
    // away" when it was refitted to a view down the deck)
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'medium',
      move: null,
      layout: [{ castId: MIRA, side: 'right', facing: 'left' }],
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -3, z: 0, facingDeg: 90 } },
          [SHOT_B]: {
            [MIRA]: {
              x: -1,
              z: 0,
              facingDeg: 90,
              pose: 'walk',
              toX: 0.4,
              toZ: 0,
              arriveSec: 1.2,
              beats: [{ atSec: 1.5, pose: 'stand', lookAt: PIP }],
            },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const m = new FrameState(doc, b.frame_start).world(b.camera!)!;
    // looking across the path (editor +y), not along it
    expect(Math.abs(m[8]!)).toBeLessThan(0.3 * Math.abs(m[9]!));
  });
});

describe("a host's previz: what round 21 of the hiking film showed", () => {
  it('stands on a footbridge deck wherever its gaps split a footprint, and leaves a mark there on the bridge', () => {
    const bridge = piece('bridge', {
      label: 'footbridge',
      model: 'footbridge',
      x: 0,
      z: 0,
      width: 6.12,
      depth: 1.52,
      height: 1.9,
    });
    const { doc, shots } = stagedWith({
      pieces: [bridge],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -4.5, z: 0, facingDeg: 90 },
          // two of his footprint's points between planks (Sammy near the crown in round 21's C3·S4)
          [PIP]: { x: -0.52, z: 0, facingDeg: 90 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const deck = (x: number) => 0.2 + 0.72 * (1 - ((2 * x) / 6) ** 2) + 0.025;
    // every centimetre along the deck's middle line is its deck, gaps between planks or not
    const rays = new DeskScene(doc).solidRays(a.frame_start);
    const floor: number[] = [];
    for (let k = -250; k <= 250; k++) {
      const top = standTop(rays, k / 100, 0);
      if (!top || Math.abs(top.z - deck(k / 100)) > 0.1) floor.push(k / 100);
    }
    expect(floor).toEqual([]);
    // the mark stands on the deck, where it was: not moved off the bridge as one stood inside it
    const pip = actorOf(doc, PIP).id;
    expect(channel(doc, pip, 'location', 0, a.frame_start)).toBeCloseTo(-0.52, 5);
    expect(channel(doc, pip, 'location', 1, a.frame_start)).toBeCloseTo(0, 5);
    expect(channel(doc, pip, 'location', 2, a.frame_start)).toBeCloseTo(deck(-0.52), 1);
    expect(checkShots(doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
  });

  it("stands one at a footbridge deck's edge on the deck beside its rail, not on the floor inside it", () => {
    const bridge = piece('bridge', {
      label: 'footbridge',
      model: 'footbridge',
      x: 0,
      z: 0,
      width: 6.12,
      depth: 1.52,
      height: 1.9,
    });
    const { doc, shots } = stagedWith({
      pieces: [bridge],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -4.5, z: 0, facingDeg: 90 },
          // the hiking film's round 70, C3·S3: a step along Sammy's facing ended by the near rail, past where four
          // points of a footprint meet the deck ("sunk through the deck, standing in the stream")
          [PIP]: { x: -0.5, z: 0.56, facingDeg: 90 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const deck = (x: number) => 0.2 + 0.72 * (1 - ((2 * x) / 6) ** 2) + 0.025;
    const pip = actorOf(doc, PIP).id;
    expect(channel(doc, pip, 'location', 0, a.frame_start)).toBeCloseTo(-0.5, 5);
    expect(channel(doc, pip, 'location', 1, a.frame_start)).toBeCloseTo(-0.56, 5);
    expect(channel(doc, pip, 'location', 2, a.frame_start)).toBeCloseTo(deck(-0.5), 1);
    expect(checkShots(doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
    // every centimetre across the deck from its middle line to its rail is its deck, and past the bridge the floor
    const rays = new DeskScene(doc).solidRays(a.frame_start);
    const floor: number[] = [];
    for (let k = 0; k <= 60; k++) {
      const top = standTop(rays, -0.5, -k / 100);
      if (!top || Math.abs(top.z - deck(-0.5)) > 0.1) floor.push(k / 100);
    }
    expect(floor).toEqual([]);
    expect(standTop(rays, -0.5, -0.85)).toBeNull();
  });

  it('holds a pose a frame at least: a stand just after a jump keeps the other arm down to the next cut', () => {
    const { doc, shots } = stagedWith({
      shots: {
        [SHOT_A]: {
          // a jump, a stand 3 frames on, then a point: the right arm up, the left where the stand put it
          [MIRA]: {
            x: -1,
            z: 0,
            facingDeg: 90,
            beats: [
              { atSec: 0.5, pose: 'jump' },
              { atSec: 0.625, pose: 'stand' },
              { atSec: 1.5, pose: 'point' },
            ],
          },
          [PIP]: { x: 1, z: 0, facingDeg: 270 },
        },
        // she walks in the next shot: a mark of its own, keyed at its cut
        [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'walk', toX: 1, toZ: 0 } },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const bone = (name: string, frame: number) => animatedPose(doc, mira, frame)[name]!.rotation_euler[0]!;
    // the jump bent the knee (14°: poses.ts), and the stand straightened it again
    const stood = a.frame_start + 20;
    expect(Math.abs(bone('shin.L', a.frame_start + 12) - bone('shin.L', stood))).toBeGreaterThan(0.2);
    // to the cut: the left arm stays as the stand left it, the right one points
    for (let f = stood; f <= a.frame_end; f += 4) {
      expect(bone('forearm.L', f), `frame ${f}`).toBeCloseTo(bone('forearm.L', stood), 2);
      expect(bone('upper_arm.L', f), `frame ${f}`).toBeCloseTo(bone('upper_arm.L', stood), 2);
    }
    expect(Math.abs(bone('upper_arm.R', a.frame_end) - bone('upper_arm.R', stood))).toBeGreaterThan(0.8);
  });

  /** How far round (degrees) actor `id`'s face is turned from shot `s`'s camera at `frame` (0: to the lens). */
  const faceTurn = (doc: SceneDoc, s: ShotData, id: string, frame: number) => {
    const scene = new DeskScene(doc);
    const sub = scene.subject(id, frame)!;
    const cam = scene.camera(s.camera!, frame)!;
    const to = [cam.position[0] - sub.feet[0], cam.position[1] - sub.feet[1]];
    const face = sub.face ?? sub.facing;
    const cos = (face[0] * to[0] + face[1] * to[1]) / Math.hypot(to[0], to[1]);
    return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  };
  const deckBridge = () =>
    piece('bridge', {
      label: 'footbridge',
      model: 'footbridge',
      x: 0,
      z: 0,
      width: 6.12,
      depth: 1.52,
      height: 1.9,
    });

  it("films one on a footbridge's deck from the side its plan asks, raised over the near rail", () => {
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'full',
      move: null,
      layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
    });
    const { doc, shots } = stagedWith(
      {
        pieces: [deckBridge()],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -4.5, z: 0, facingDeg: 90 }, [PIP]: { x: -5.5, z: 0, facingDeg: 90 } },
          // a step along the deck near its crown (Sammy in round 21's C3·S4)
          [SHOT_B]: {
            [MIRA]: { x: -0.52, z: 0, facingDeg: 90, pose: 'walk', toX: -0.32, toZ: 0, arriveSec: 1 },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const cam = new DeskScene(doc).camera(b.camera!, b.frame_start)!;
    // across the deck (editor y) more than along it: from its side, a three-quarter at most (a host's lone
    // subject's three-quarter is 50° round from its front)
    expect(Math.abs(cam.forward[1])).toBeGreaterThan(Math.abs(cam.forward[0]));
    // over the near rail, looking down: the deck there 0.9 m up, its rail about 0.6 m above it
    expect(cam.position[2]).toBeGreaterThan(1.9);
    expect(cam.forward[2]).toBeLessThan(-0.15);
    expect(checkShots(doc).issues.filter((i) => i.shot === b.id && i.code === 'plan_mismatch')).toEqual([]);
  });

  it("judges a host's plan where its review reads it: one who walks off a footbridge and turns back faces the lens", () => {
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'full',
      move: null,
      layout: [{ castId: MIRA, side: 'right', facing: 'left' }],
    });
    const { doc, shots } = stagedWith(
      {
        pieces: [deckBridge()],
        shots: {
          [SHOT_A]: { [MIRA]: { x: 2.4, z: 0, facingDeg: 90 }, [PIP]: { x: -4.5, z: 0, facingDeg: 90 } },
          // from the deck's last boards onto the bank, then round to Pip, put away (Rosie in round 21's C3·S3)
          [SHOT_B]: {
            [MIRA]: {
              x: 2.4,
              z: 0,
              facingDeg: 90,
              pose: 'walk',
              toX: 4.2,
              toZ: 0,
              arriveSec: 1.2,
              beats: [{ atSec: 1.6, pose: 'stand', lookAt: PIP }],
            },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    // her face to the lens as the shot ends, not the back of her head
    const late = Math.round(b.frame_start + 0.85 * (b.frame_end - b.frame_start));
    expect(faceTurn(doc, b, mira, late)).toBeLessThan(100);
    // her facing agrees with the plan where the review reads it; what is left is her walk across the frame from its
    // left to her mark at its right (round 26's C3·S3: "the notes explicitly required her to start at frame RIGHT")
    expect(
      checkShots(doc)
        .issues.filter((i) => i.shot === b.id && i.code === 'plan_mismatch')
        .map((i) => i.message),
    ).toEqual([
      "The camera of shot 'Shot 2' disagrees with its plan: Mira is left of frame at its first frame, not right of frame (crossing the frame)",
    ]);
  });

  it("judges a host's plan by where the face looks: one looking down to his right at the water shows his face", () => {
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'medium_close',
      layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
    });
    const { doc, shots } = stagedWith(
      {
        pieces: [
          piece('rock', {
            label: 'flat rock',
            model: 'rock',
            x: 1.4,
            z: 0,
            width: 0.6,
            depth: 0.6,
            height: 0.2,
          }),
        ],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 90 }, [PIP]: { x: -3, z: 0, facingDeg: 90 } },
          // three-quarters to the audience and the right, her head turned on to the low rock at her right (Sammy at
          // the stream in round 21's C3·S2)
          [SHOT_B]: { [MIRA]: { x: -2.2, z: 0, facingDeg: 55, beats: [{ atSec: 0, lookAt: 'rock' }] } },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    for (const share of [0.15, 0.5, 0.85]) {
      const f = Math.round(b.frame_start + share * (b.frame_end - b.frame_start));
      expect(faceTurn(doc, b, mira, f), `${share}`).toBeLessThan(100);
    }
  });

  it("films a host's walk of a stride across its path: two steps are a profile, not a walk at the lens", () => {
    // no planned layout: the camera is the walk's alone
    const brief = openScene();
    Object.assign(brief.shots[1]!, { framing: 'full', move: null, layout: [] });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1.3, z: 0, facingDeg: 270 } },
          // two steps up the trail, half a metre (Rosie in round 21's C2·S3)
          [SHOT_B]: {
            [MIRA]: { x: -0.5, z: 0, facingDeg: 90, pose: 'walk', toX: 0, toZ: 0, arriveSec: 1.5 },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    // from across her steps (editor y), she in profile
    const cam = new DeskScene(doc).camera(b.camera!, b.frame_start)!;
    expect(Math.abs(cam.forward[1])).toBeGreaterThan(2 * Math.abs(cam.forward[0]));
    expect(faceTurn(doc, b, mira, Math.round((b.frame_start + b.frame_end) / 2))).toBeGreaterThan(60);
  });

  it('keeps an offered hand joined as the one it helps up rises into a stand', () => {
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    // Pip on the ground takes Mira's hand at 0.5 s and stands up at 1.5 s, holding on
    const { doc, shots, report } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'offer_hand' },
            [PIP]: {
              x: 0.55,
              z: 0,
              facingDeg: 270,
              pose: 'sit_ground',
              beats: [
                { atSec: 0.5, pose: 'reach' },
                { atSec: 1.5, pose: 'stand' },
              ],
            },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    const scene = new DeskScene(doc);
    // he stands up
    expect(scene.subject(pip, a.frame_end)!.chest[2]).toBeGreaterThan(
      scene.subject(pip, a.frame_start + 24)!.chest[2] + 0.2,
    );
    for (const sec of [1, 1.6, 2, 2.5, 2.9]) {
      const f = a.frame_start + Math.round(sec * 24);
      const fs = new FrameState(doc, f);
      const offered = handPoint(doc, mira, 'R', f, fs);
      const gap = Math.min(
        ...(['L', 'R'] as const).map((side) => {
          const h = handPoint(doc, pip, side, f, fs);
          return Math.hypot(h[0] - offered[0], h[1] - offered[1], h[2] - offered[2]);
        }),
      );
      expect(gap, `${sec} s`).toBeLessThan(0.1);
    }
    expect(report.warnings.filter((w) => /hands in/.test(w))).toEqual([]);
  });

  it('poses a crouch its words make a half one higher, on flat feet', () => {
    // round 42, C2·S5: "Rosie drops into a half-crouch on clear dirt with BOTH boots flat on the ground and weight over
    // her feet", posed in the deep crouch: "it reads as kneeling, not a grounded half-crouch"
    const hips = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { layout: [], description });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'crouch' },
              [PIP]: { x: 2, z: 0, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const f = a.frame_start + 24;
      const fs = new FrameState(doc, f);
      const toes = (['L', 'R'] as const).map((side) => fs.boneMatrix(mira, `toe.${side}`)!.matrix[14]!);
      return { hips: fs.boneMatrix(mira, 'hips')!.matrix[14]!, toes };
    };
    const deep = hips('Mira crouches by the kite.');
    const half = hips('Mira drops into a half-crouch by the kite, both boots flat.');
    // higher by 6 cm at least (her height 1.28 m), her toes on the ground
    expect(half.hips).toBeGreaterThan(deep.hips + 0.06);
    for (const z of half.toes) expect(Math.abs(z)).toBeLessThan(0.08);
  });

  it('stands one whose words check its stride in a check at the end of its walk, not with its feet together', () => {
    // rounds 53 and 55, C2·S1: "Rosie checks her stride one full stride behind and holds: rear boot weighted, front
    // boot lifted, weight back … never feet together", blocked to walk and stand, "a dead stand"
    const feet = (words: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { description: `Wide of the meadow. ${words}`, layout: [] });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: -2,
                z: 0,
                facingDeg: 90,
                pose: 'walk',
                toX: -0.8,
                toZ: 0,
                arriveSec: 1.5,
                beats: [{ atSec: 1.5, pose: 'walk', lookAt: PIP }],
              },
              [PIP]: { x: 1.5, z: 0, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const fs = new FrameState(doc, a.frame_end - 1);
      const [l, r] = (['L', 'R'] as const).map((side) => fs.boneMatrix(mira, `foot.${side}`)!.matrix);
      return { apart: Math.hypot(l![12]! - r![12]!, l![13]! - r![13]!), up: Math.max(l![14]!, r![14]!) };
    };
    const checked = feet(
      'Mira checks her stride and holds: rear boot weighted, front boot lifted, weight back.',
    );
    // a stride apart, the front ankle lifted (a standing one's is 6 cm up)
    expect(checked.apart).toBeGreaterThan(0.2);
    expect(checked.up).toBeGreaterThan(0.1);
    // her walk ends as it did, her feet side by side
    const plain = feet('Mira walks up to Pip and stands.');
    expect(plain.apart).toBeLessThan(0.18);
    expect(plain.up).toBeLessThan(0.08);
  });

  it("walks one its words take out of the frame on out of its still camera's frame", () => {
    // rounds 66 and 67, C2·S3: "three easy strides frame right so she is fully OUT of frame past the right edge on the
    // final frame", her walk blocked to end at 0.9 across a locked medium: "Rosie never clears the right edge"
    const lastSeen = (action: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        framing: 'medium',
        movement: 'static',
        move: null,
        lensMm: 50,
        castIds: [MIRA],
        description: 'Medium of Mira on the meadow, in right profile.',
        action,
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
      });
      const { doc, shots, report } = stagedWith(
        { shots: { [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'walk', toX: 0, toZ: 0 } } } },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const mira = actorOf(doc, MIRA).id;
      // the frame its review reads last: her near (left) edge across it
      const f = a.frame_end - 1;
      const sub = scene.subject(mira, f)!;
      const view = scene.camera(a.camera!, f)!;
      const n = Math.hypot(view.right[0], view.right[1]);
      const w = 0.13 * sub.height;
      const edge = projectPoint(view, [
        sub.chest[0] - (view.right[0] / n) * w,
        sub.chest[1] - (view.right[1] / n) * w,
        sub.chest[2],
      ]).x;
      return { edge, out: report.issues.filter((i) => i.code === 'subject_out_of_frame').length };
    };
    const gone = lastSeen(
      'Three easy strides frame right so she is fully OUT of frame past the right edge on the final frame.',
    );
    expect(gone.edge).toBeGreaterThan(1);
    expect(gone.out).toBe(0);
    // walking on, in the frame as blocked
    expect(lastSeen('Three easy strides frame right.').edge).toBeLessThan(1);
  });

  it('stands one whose words check its stride in a check, blocked in a stride that goes nowhere', () => {
    // round 67, C2·S1: "Rosie checks her stride on frame one and holds dead on her mark: rear boot weighted, front boot
    // lifted, weight back", blocked to walk with nowhere to go, held in a walking stride: "she is still in a walking
    // pose, not weight-back with the front boot lifted"
    const front = (words: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { description: `Wide of the meadow. ${words}`, layout: [] });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -2, z: 0, facingDeg: 90, pose: 'walk', beats: [{ atSec: 0, lookAt: PIP }] },
              [PIP]: { x: 1.5, z: 0, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const fs = new FrameState(doc, Math.round((a.frame_start + a.frame_end) / 2));
      const [l, r] = (['L', 'R'] as const).map((side) => fs.boneMatrix(mira, `foot.${side}`)!.matrix);
      // the ankle of the foot further along her facing (+x), above the ground
      return (l![12]! > r![12]! ? l! : r!)[14]!;
    };
    expect(
      front('Mira checks her stride and holds: rear boot weighted, front boot lifted, weight back.'),
    ).toBeGreaterThan(0.1);
    expect(front('Mira strides on.')).toBeLessThan(0.1);
  });

  it('walks one posed to walk as its walk goes, stepping from a stand, and one its words open standing from one', () => {
    // round 65, C1·S5 and C1·S7: Sammy, set off from a stand and posed to walk 0.2 s and 0.05 s in, slid through both
    // walks with his boots 0.52 m apart from the first frame, "S7 does not pick up where S5 ended"; C3·S3: "Rosie
    // STARTS with both boots together … no stride", blocked as a walk opening in a stride
    const strides = (pose: 'stand' | 'walk', words: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { description: `Wide of the meadow. ${words}`, layout: [] });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: -2,
                z: 0,
                facingDeg: 90,
                pose,
                toX: 0.5,
                toZ: 0,
                arriveSec: 2.5,
                beats: [
                  { atSec: 0.05, pose: 'walk' },
                  { atSec: 2.5, pose: 'stand' },
                ],
              },
              [PIP]: { x: 1.8, z: -1, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      // her boots' distance apart on the floor at a frame
      const apart = (f: number) => {
        const fs = new FrameState(doc, f);
        const [l, r] = (['L', 'R'] as const).map((side) => fs.boneMatrix(mira, `foot.${side}`)!.matrix);
        return Math.hypot(l![12]! - r![12]!, l![13]! - r![13]!);
      };
      // over the middle of the walk, from half a second to two seconds in
      const mid = Array.from({ length: 16 }, (_, k) => apart(a.frame_start + 12 + k * 2));
      return { first: apart(a.frame_start), swing: Math.max(...mid) - Math.min(...mid) };
    };
    // set off from a stand: the boots side by side at the first frame, and stepping as she goes
    const posed = strides('stand', 'Mira crosses toward Pip.');
    expect(posed.first).toBeLessThan(0.2);
    expect(posed.swing).toBeGreaterThan(0.15);
    // blocked as a walk: a stride at the first frame, unless her words open her standing
    expect(strides('walk', 'Mira crosses toward Pip.').first).toBeGreaterThan(0.3);
    expect(
      strides('walk', 'Mira starts with both boots together, then crosses toward Pip.').first,
    ).toBeLessThan(0.2);
  });

  it('kneels one whose words put it down on one knee, the hand it offers over the kneel and taken', () => {
    // rounds 61 to 64, C2·S5: "Rosie … down on ONE KNEE — rear knee on dirt … an open palm-up paw held in clear air at
    // his seated chest height", blocked as an offer_hand on her feet: "Rosie stands instead of kneeling"
    const offered = (words: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, { description: `Medium of the meadow. ${words}`, layout: [] });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'offer_hand', beats: [{ atSec: 0, lookAt: PIP }] },
              [PIP]: { x: 0.85, z: 0, facingDeg: 270, pose: 'sit', beats: [{ atSec: 0.5, pose: 'reach' }] },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const pip = actorOf(doc, PIP).id;
      const f = a.frame_end - 1;
      const fs = new FrameState(doc, f);
      const offeredHand = handPoint(doc, mira, 'R', f, fs);
      return {
        hips: fs.boneMatrix(mira, 'hips')!.matrix[14]!,
        gap: Math.min(
          ...(['L', 'R'] as const).map((side) => {
            const h = handPoint(doc, pip, side, f, fs);
            return Math.hypot(h[0] - offeredHand[0], h[1] - offeredHand[1], h[2] - offeredHand[2]);
          }),
        ),
      };
    };
    const knelt = offered('Mira, down on ONE KNEE, holds her open palm out to the boy.');
    const stood = offered('Mira holds her open palm out to the boy.');
    // her hips lowered by the kneel, the hand still taken
    expect(knelt.hips).toBeLessThan(stood.hips - 0.2);
    expect(knelt.gap).toBeLessThan(0.1);
  });

  it('stands one whose words freeze it in fear in a freeze: the shoulders drawn up, the arms stiff out and back', () => {
    // rounds 40 to 64, C3·S1: "chin buried hard onto the chest, shoulders hunched toward the ears, elbows out and back,
    // weight on the rear foot", stood neutral (a check, for its weight on the rear foot): "Fear freeze not staged in the
    // opening image"; round 66's, its forearms folded across its belly: "hands resting near his hips … He reads as
    // waiting, not scared"
    const posed = (words: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, { description: `Medium of the meadow. ${words}`, layout: [] });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 0 }, [PIP]: { x: 2, z: -1, facingDeg: 270 } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const f = Math.round((a.frame_start + a.frame_end) / 2);
      const fs = new FrameState(doc, f);
      const at = (bone: string) => fs.boneMatrix(mira, bone)!.matrix;
      const chest = new DeskScene(doc).subject(mira, f)!.chest;
      return {
        // the shoulder joints' height over the chest's middle
        shoulders: (at('upper_arm.L')[14]! + at('upper_arm.R')[14]!) / 2 - chest[2],
        // how far in front of the chest (toward the audience: she faces it, editor −y) the hands are held
        hands: Math.max(
          ...(['L', 'R'] as const).map((side) => chest[1] - handPoint(doc, mira, side, f, fs)[1]),
        ),
        // how far out from the chest's middle, sideways (editor x), the hands are held
        out: Math.min(
          ...(['L', 'R'] as const).map((side) => Math.abs(handPoint(doc, mira, side, f, fs)[0] - chest[0])),
        ),
        // how far in front of the chest the elbows are (less than nothing: behind it)
        elbows: Math.max(...(['L', 'R'] as const).map((side) => chest[1] - at(`forearm.${side}`)[13]!)),
      };
    };
    const frozen = posed(
      'Mira holds an unmistakable fear freeze: chin buried against the chest, shoulders hunched toward the ears, elbows out and back, weight on the rear foot.',
    );
    const plain = posed('Mira stands and watches Pip.');
    expect(frozen.shoulders - plain.shoulders).toBeGreaterThan(0.04);
    // the arms held stiff, out from the sides and back, not folded in front
    expect(frozen.out - plain.out).toBeGreaterThan(0.15);
    expect(frozen.elbows).toBeLessThan(-0.03);
    expect(frozen.hands).toBeLessThan(0.05);
  });

  it('holds out toward what it looks at a reach nobody takes', () => {
    // round 55, C3·S6: Rosie's open paw "outward toward off-screen LEFT" to Sammy, posed straight ahead of her, at the
    // lens: "The offered paw does not read as an offer"
    const { doc, shots } = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 0.5, pose: 'reach', lookAt: PIP }] },
          // ahead of her and 39° to her right (the audience's side)
          [PIP]: { x: 1.5, z: 1.2, facingDeg: 270 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    const f = a.frame_end - 2;
    const fs = new FrameState(doc, f);
    const shoulder = fs.boneMatrix(mira, 'upper_arm.R')!.matrix;
    const hand = handPoint(doc, mira, 'R', f, fs);
    const to = new DeskScene(doc).subject(pip, f)!.chest;
    const bearing = (x: number, y: number) => (Math.atan2(y, x) * 180) / Math.PI;
    const off =
      bearing(hand[0] - shoulder[12]!, hand[1] - shoulder[13]!) -
      bearing(to[0] - shoulder[12]!, to[1] - shoulder[13]!);
    expect(Math.abs(((off + 540) % 360) - 180)).toBeLessThan(12);
    // still held out at the reach's height, not dropped
    expect(hand[2]).toBeGreaterThan(shoulder[14]! - 0.15);
  });

  it('holds a reach its body turns to face the plan out toward what it looks at from the body turned', () => {
    // the hiking film's round 67, C1·S7: Rosie's palm-up paw held out at Sammy, facing the lens, turned three-quarters to
    // the side her plan faces her (faceThePlan): the paw held out at him from there, not swung round with her body.
    // Side by side facing the audience, each reaching for the other, planned facing each other: no camera agrees with
    // both, and the one it does not is turned
    const { doc, shots } = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 0, pose: 'reach', beats: [{ atSec: 0.1, lookAt: PIP }] },
          [PIP]: { x: 1.5, z: 0, facingDeg: 0, pose: 'reach', beats: [{ atSec: 0.1, lookAt: MIRA }] },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const f = a.frame_end - 2;
    const apart = (x: number, y: number) => Math.abs(((((x - y) % 360) + 540) % 360) - 180);
    const ids = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
    const turned = ids.filter((id) => apart(facing(doc, id, f), 0) > 20);
    expect(turned).toHaveLength(1);
    const [who] = turned as [string];
    const other = ids.find((id) => id !== who)!;
    // its hand held out at the other, from the body turned (swung round with the body, 15° past)
    const fs = new FrameState(doc, f);
    const scene = new DeskScene(doc);
    const to = scene.subject(other, f)!.chest;
    const bearing = (x: number, y: number) => (Math.atan2(y, x) * 180) / Math.PI;
    const offs = (['L', 'R'] as const).map((side) => {
      const shoulder = fs.boneMatrix(who, side === 'R' ? 'upper_arm.R' : 'upper_arm.L')!.matrix;
      const hand = handPoint(doc, who, side, f, fs);
      if (Math.hypot(hand[0] - shoulder[12]!, hand[1] - shoulder[13]!) < 0.2) return Infinity;
      const off =
        bearing(hand[0] - shoulder[12]!, hand[1] - shoulder[13]!) -
        bearing(to[0] - shoulder[12]!, to[1] - shoulder[13]!);
      return Math.abs(((off + 540) % 360) - 180);
    });
    expect(Math.min(...offs)).toBeLessThan(8);
  });

  it('holds a reach or a point its words raise an angle above the shoulder line that high', () => {
    // round 56's C1·S4: Sammy's reach for "one shallow rising diagonal no more than 20 degrees above the shoulder
    // line", held flat and a little down: "the point aims downward"
    const risen = (pose: 'reach' | 'point', action: string) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 0.5, pose, lookAt: null }] },
              [PIP]: { x: -2, z: -1, facingDeg: 90 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const f = a.frame_end - 2;
      const fs = new FrameState(doc, f);
      const shoulder = fs.boneMatrix(mira, 'upper_arm.R')!.matrix;
      const hand = handPoint(doc, mira, 'R', f, fs);
      const flat = Math.hypot(hand[0] - shoulder[12]!, hand[1] - shoulder[13]!);
      return (Math.atan2(hand[2] - shoulder[14]!, flat) * 180) / Math.PI;
    };
    // 5° under the 20 its words hold it under; as posed without them, about level
    expect(
      risen(
        'reach',
        'Mira raises her right arm into one shallow rising diagonal no more than 20 degrees above the shoulder line.',
      ),
    ).toBeCloseTo(15, -1);
    expect(risen('reach', 'Mira reaches out.')).toBeLessThan(5);
    // a point its words raise: at their angle, not the 30° of a point_up
    expect(risen('point', 'Mira points at about 12 degrees above the shoulder line.')).toBeCloseTo(12, -1);
  });

  it('keeps a hand offered to the end its words hold the contact to', () => {
    // round 61, C2·S5: "Contact holds unchanged to the final beat", Rosie kneeling, her paw offered from 0.4 s and let go
    // by a kneel at 1 s, "The offered paw and the clasp never happen"
    const gapAt = (words: string, sec: number) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, { description: `Medium: Mira kneels by Pip. ${words}`, layout: [] });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: 0,
                z: 0,
                facingDeg: 90,
                pose: 'kneel',
                beats: [
                  { atSec: 0.4, pose: 'offer_hand', faceTo: PIP },
                  { atSec: 1, pose: 'kneel' },
                ],
              },
              [PIP]: {
                x: 0.55,
                z: 0,
                facingDeg: 270,
                pose: 'sit_ground',
                beats: [{ atSec: 0.6, pose: 'reach' }],
              },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const f = a.frame_start + Math.round(sec * 24);
      const fs = new FrameState(doc, f);
      const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
      const offered = handPoint(doc, mira, 'R', f, fs);
      return Math.min(
        ...(['L', 'R'] as const).map((side) => {
          const h = handPoint(doc, pip, side, f, fs);
          return Math.hypot(h[0] - offered[0], h[1] - offered[1], h[2] - offered[2]);
        }),
      );
    };
    // held to the end: joined at the end as in the middle
    const held = 'His paw closes inside hers. Contact holds unchanged to the final beat.';
    expect(gapAt(held, 2.5)).toBeLessThan(0.1);
    // its words holding nothing: the kneel at 1 s lets the offered paw go
    expect(gapAt('His paw closes inside hers.', 2.5)).toBeGreaterThan(0.15);
  });

  it('keeps the hands joined as the one helping rises with the one helped', () => {
    // round 42, C2·S6: Rosie crouched with her paw out and Sammy seated holding it, blocked to stand at once, "In the
    // middle frame both stand with arms at their sides — the joined paws are gone"
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    const { doc, shots, report } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: 0,
              z: 0,
              facingDeg: 90,
              pose: 'crouch',
              beats: [
                { atSec: 0.3, pose: 'offer_hand' },
                { atSec: 1.5, pose: 'stand' },
              ],
            },
            [PIP]: {
              x: 0.55,
              z: 0,
              facingDeg: 270,
              pose: 'sit_ground',
              beats: [
                { atSec: 0.5, pose: 'reach' },
                { atSec: 1.5, pose: 'stand' },
              ],
            },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    const scene = new DeskScene(doc);
    // both up by the end
    for (const id of [mira, pip])
      expect(scene.subject(id, a.frame_end)!.chest[2]).toBeGreaterThan(
        scene.subject(id, a.frame_start + 24)!.chest[2] + 0.1,
      );
    // holding on through the rise and after it
    for (const sec of [1, 2, 2.5, 2.9]) {
      const f = a.frame_start + Math.round(sec * 24);
      const fs = new FrameState(doc, f);
      const offered = handPoint(doc, mira, 'R', f, fs);
      const gap = Math.min(
        ...(['L', 'R'] as const).map((side) => {
          const h = handPoint(doc, pip, side, f, fs);
          return Math.hypot(h[0] - offered[0], h[1] - offered[1], h[2] - offered[2]);
        }),
      );
      expect(gap, `${sec} s`).toBeLessThan(0.1);
    }
    expect(report.warnings.filter((w) => /hands in/.test(w))).toEqual([]);
  });

  it('lets the hands go at a beat after the rise that turns them or looks away', () => {
    // round 55, C2·S6: both risen holding hands, blocked to stand facing up the trail a second before the end ("In the
    // last second both release the clasp, drop paws to their sides and rotate together"), held on: "both figures are
    // still square to each other … with paws still between them"
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    type Last = { facingDeg?: number; faceTo?: string; lookAt?: string | null };
    const staged = (mine: Last, his: Last) =>
      stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: 0,
                z: 0,
                facingDeg: 90,
                pose: 'crouch',
                beats: [
                  { atSec: 0.3, pose: 'offer_hand', faceTo: PIP, lookAt: PIP },
                  { atSec: 1.2, pose: 'stand', faceTo: PIP, lookAt: PIP },
                  { atSec: 2.2, pose: 'stand', ...mine },
                ],
              },
              [PIP]: {
                x: 0.55,
                z: 0,
                facingDeg: 270,
                pose: 'sit_ground',
                beats: [
                  { atSec: 0.5, pose: 'reach', faceTo: MIRA, lookAt: MIRA },
                  { atSec: 1.2, pose: 'stand', faceTo: MIRA, lookAt: MIRA },
                  { atSec: 2.2, pose: 'stand', ...his },
                ],
              },
            },
          },
        },
        brief,
      );
    const gaps = (mine: Last, his: Last) => {
      const { doc, shots } = staged(mine, his);
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const pip = actorOf(doc, PIP).id;
      return [1.7, 2.9].map((sec) => {
        const f = a.frame_start + Math.round(sec * 24);
        const fs = new FrameState(doc, f);
        const offered = handPoint(doc, mira, 'R', f, fs);
        return Math.min(
          ...(['L', 'R'] as const).map((side) => {
            const h = handPoint(doc, pip, side, f, fs);
            return Math.hypot(h[0] - offered[0], h[1] - offered[1], h[2] - offered[2]);
          }),
        );
      });
    };
    // held as they rise; let go once both turn up the trail and look ahead
    const [risen, turned] = gaps({ facingDeg: 0, lookAt: null }, { facingDeg: 0, lookAt: null });
    expect(risen).toBeLessThan(0.1);
    expect(turned).toBeGreaterThan(0.25);
    // a stand that only repeats the turn and the look holds on
    const [, kept] = gaps({ faceTo: PIP, lookAt: PIP }, { faceTo: MIRA, lookAt: MIRA });
    expect(kept).toBeLessThan(0.1);
  });

  it("seats one at a trunk's foot on the root there, not on the trunk's flared foot", () => {
    // the hiking film's round 38, C2·S4: Sammy sitting down at the pine, seated on the slope of its foot, his hips at the
    // bark with the root beside him, "Sammy sits on air, not on the root"
    const { doc, shots, report } = stagedWith({
      pieces: [
        piece('pine', {
          label: 'trail pine',
          model: 'tall_pine',
          x: 2.4,
          z: 0.75,
          width: 0.6,
          depth: 0.6,
          height: 5.5,
        }),
        piece('root', {
          label: 'pine root',
          model: 'tree_root',
          x: 2.4,
          z: 0.75,
          width: 1.6,
          depth: 0.4,
          height: 0.45,
          rotationDeg: -90,
        }),
      ],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 2, z: 0.75, facingDeg: 321, beats: [{ atSec: 1.2, pose: 'sit' }] },
          [PIP]: { x: -2, z: 1, facingDeg: 90 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc);
    const f = a.frame_end - 2;
    const hips = new FrameState(doc, f).boneMatrix(mira, 'hips')!.matrix;
    // straight under her hips, the root's top
    const rays = scene.solidRays(f);
    const hit = rays.rc.cast([hips[12]!, hips[13]!, hips[14]!], [0, 0, -1], 1)!;
    expect(rays.owners.get(hit.target.id)?.owner).toBe(pieceOf(doc, 'root').id);
    expect(hips[14]! - hit.point[2]).toBeLessThan(0.15);
    expect(report.warnings.filter((w) => /sits on nothing/.test(w))).toEqual([]);
  });

  it('keeps one seated across the cut whose next shot poses a gesture on the same mark, rising when it stands', () => {
    // the hiking film's round 40, C2·S6: Sammy seated on the root at C2·S5's end, posed to reach at C2·S6's start,
    // keyed standing: "S6 opens standing — the rise never happens"
    const brief = openScene();
    const { doc, shots } = stagedWith(
      {
        pieces: [piece('stump', { label: 'stump', x: 0.75, z: 0, width: 0.4, depth: 0.4, height: 0.4 })],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 0.75, z: 0, facingDeg: 270, pose: 'sit' },
            [PIP]: { x: -1, z: 0, facingDeg: 90 },
          },
          [SHOT_B]: {
            [MIRA]: { x: 0.75, z: 0, facingDeg: 270, pose: 'reach', beats: [{ atSec: 1.2, pose: 'stand' }] },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const hips = (f: number) => new FrameState(doc, f).boneMatrix(mira, 'hips')!.matrix[14]!;
    // seated at the cut, as the shot before left her; on her feet once she stands
    expect(hips(b.frame_start)).toBeLessThan(0.62);
    expect(hips(b.frame_end - 1)).toBeGreaterThan(0.62);
  });

  it("keeps a talk's hand its words pin close in at the side, the forearm alone raised", () => {
    // the hiking film's rounds 37 to 40, C1·S6: Rosie's "slow down", "elbow pinned … ONLY the forearm rotating up so the
    // open palm-up paw stops at chest height within a hand-width of her ribs", posed to talk, her hand thrown forward
    const held = (action: string) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 1, pose: 'talk' }] },
              [PIP]: { x: -2.5, z: 1, facingDeg: 90 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const f = a.frame_end - 2;
      const sub = new DeskScene(doc).subject(mira, f)!;
      const fs = new FrameState(doc, f);
      const at = (bone: string) => fs.boneMatrix(mira, bone)!.matrix;
      const hand = at('hand.R');
      return {
        // how far before her chest along her facing, and how high her elbow (the forearm's head) to her chest
        ahead: (hand[12]! - sub.chest[0]) * sub.facing[0] + (hand[13]! - sub.chest[1]) * sub.facing[1],
        elbow: at('forearm.R')[14]! - sub.chest[2],
      };
    };
    const pinned = held("Mira calls 'slow down': elbow pinned at her side, only the forearm rotating up.");
    expect(pinned.ahead).toBeLessThan(0.2);
    expect(pinned.elbow).toBeLessThan(-0.05);
    // words that keep nothing in: the talk's own hand, further out
    const free = held("Mira calls 'slow down' to Pip.");
    expect(free.ahead).toBeGreaterThan(pinned.ahead + 0.05);
  });

  it('holds a hand offered to one seated at the chest of the one who takes it, not at the knee', () => {
    // round 33, C2·S5: "open palm-up paw at his seated CHEST height", Sammy's paw lifting off his knee into it; the
    // hands met halfway to where his paw rested, "the joined paws sit at Sammy's knee/thigh level" (two of a height,
    // the offered hand held low)
    const brief = openScene();
    Object.assign(brief.cast[0]!, { kind: 'child', heightM: 1.1, description: 'A girl of 6.' });
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    const { doc, shots, report } = stagedWith(
      {
        pieces: [piece('stump', { label: 'stump', x: 0.75, z: 0, width: 0.4, depth: 0.4, height: 0.4 })],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'offer_hand' },
            // taking it from his pose, his paw on his knee
            [PIP]: { x: 0.75, z: 0, facingDeg: 270, pose: 'sit' },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
    const scene = new DeskScene(doc);
    for (const sec of [1, 2, 2.9]) {
      const f = a.frame_start + Math.round(sec * 24);
      const fs = new FrameState(doc, f);
      const offered = handPoint(doc, mira, 'R', f, fs);
      // joined, at his seated chest
      const taken = (['L', 'R'] as const)
        .map((side) => handPoint(doc, pip, side, f, fs))
        .sort(
          (x, y) =>
            Math.hypot(x[0] - offered[0], x[1] - offered[1], x[2] - offered[2]) -
            Math.hypot(y[0] - offered[0], y[1] - offered[1], y[2] - offered[2]),
        )[0]!;
      expect(Math.hypot(taken[0] - offered[0], taken[1] - offered[1], taken[2] - offered[2])).toBeLessThan(
        0.1,
      );
      // (within 3 cm of it: seated on the stump's top turned 30° toward her, not 60° on a seat its upright side made,
      // he sits a little further off than her arm takes to his chest)
      expect(offered[2], `${sec} s`).toBeGreaterThan(scene.subject(pip, f)!.chest[2] - 0.03);
      // in the air between their chests, not in his lap (round 66's C2·S5: met 18 cm in front of his chest with her
      // arm near straight, "The clasp lands at lap height with a straight arm")
      const chests = [scene.subject(mira, f)!.chest, scene.subject(pip, f)!.chest];
      const apart = Math.hypot(chests[1]![0] - chests[0]![0], chests[1]![1] - chests[0]![1]);
      for (const c of chests)
        expect(Math.hypot(offered[0] - c[0], offered[1] - c[1]), `${sec} s`).toBeGreaterThan(0.3 * apart);
    }
    expect(report.warnings.filter((w) => /hands in/.test(w))).toEqual([]);
  });

  it("joins from its first frame the paws a shot's words clasp there, blocked with none held out or held out later", () => {
    // round 69, C2·S5: "Frame one: paws already clasped in clear air between their chests", blocked kneeling and seated
    // with no hand held out, "The clasp of paws never happens"; C2·S6, "Frame one identical to C2·S5 last: … his left
    // paw closed in her right paw", the hands offered and reached for 1.8 s in
    const gaps = (action: string, later: boolean) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      brief.shots[0]!.action = action;
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: 0,
                z: 0,
                facingDeg: 90,
                pose: 'kneel',
                beats: [
                  { atSec: 0, lookAt: PIP },
                  ...(later ? [{ atSec: 1, pose: 'offer_hand' as const }] : []),
                ],
              },
              [PIP]: {
                x: 0.7,
                z: 0,
                facingDeg: 270,
                pose: 'sit_ground',
                beats: [{ atSec: 0, lookAt: MIRA }, ...(later ? [{ atSec: 1, pose: 'reach' as const }] : [])],
              },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
      // her hand nearest his, at the frames the review reads (the first, the middle, the last)
      return [a.frame_start, Math.round((a.frame_start + a.frame_end) / 2), a.frame_end - 1].map((f) => {
        const fs = new FrameState(doc, f);
        const hers = (['L', 'R'] as const).map((side) => handPoint(doc, mira, side, f, fs));
        const his = (['L', 'R'] as const).map((side) => handPoint(doc, pip, side, f, fs));
        return Math.min(
          ...hers.flatMap((h) => his.map((p) => Math.hypot(h[0] - p[0], h[1] - p[1], h[2] - p[2]))),
        );
      });
    };
    const clasped = 'Frame one: paws already clasped between their chests; the joined paws never separate.';
    for (const later of [false, true])
      gaps(clasped, later).forEach((g, i) => expect(g, `${later} ${i}`).toBeLessThan(0.1));
    // without the words: no hand held out, else none at the first frame
    expect(Math.min(...gaps('Mira kneels by Pip, who sits.', false))).toBeGreaterThan(0.2);
    expect(gaps('Mira kneels by Pip, who sits.', true)[0]).toBeGreaterThan(0.2);
  });

  it('holds an offered hand from the first frame of a shot that opens on the reach for it', () => {
    // round 31, C2·S6: Sammy's reach for Rosie's hand at 0.1 s, the hands joined at C2·S5's end (Rosie leaned in
    // there, upright after) 16 cm apart at C2·S6's first frame, "the clasp is also not joined at the first frame"
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    brief.shots[0]!.action = 'Mira leans in from the hips, her hand held out to Pip.';
    brief.shots[1]!.castIds = [MIRA, PIP];
    const helper = { x: 0, z: 0, facingDeg: 90, pose: 'offer_hand' as const };
    const { doc, shots, report } = stagedWith(
      {
        shots: {
          [SHOT_A]: {
            [MIRA]: helper,
            [PIP]: {
              x: 0.55,
              z: 0,
              facingDeg: 270,
              pose: 'sit_ground',
              beats: [{ atSec: 0.5, pose: 'reach' }],
            },
          },
          [SHOT_B]: {
            [MIRA]: helper,
            [PIP]: {
              x: 0.55,
              z: 0,
              facingDeg: 270,
              pose: 'sit_ground',
              beats: [
                { atSec: 0.1, pose: 'reach' },
                { atSec: 1.2, pose: 'stand' },
              ],
            },
          },
        },
      },
      brief,
    );
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    const gap = (f: number) => {
      const fs = new FrameState(doc, f);
      const offered = handPoint(doc, mira, 'R', f, fs);
      return Math.min(
        ...(['L', 'R'] as const).map((side) => {
          const h = handPoint(doc, pip, side, f, fs);
          return Math.hypot(h[0] - offered[0], h[1] - offered[1], h[2] - offered[2]);
        }),
      );
    };
    const a = shots.get(SHOT_A)!;
    const b = shots.get(SHOT_B)!;
    expect(gap(a.frame_end)).toBeLessThan(0.1);
    // joined from the first frame on, through the reach blending in
    for (const k of [0, 1, 2, 4, 8, 24]) expect(gap(b.frame_start + k), `frame ${k}`).toBeLessThan(0.1);
    expect(report.warnings.filter((w) => /hands in/.test(w))).toEqual([]);
  });
});

describe("a host's previz: what round 22 of the hiking film showed", () => {
  /** How far round (degrees) actor `id`'s body faces from shot `s`'s camera at `frame` (0: to the lens). */
  const bodyTurn = (doc: SceneDoc, s: ShotData, id: string, frame: number) => {
    const scene = new DeskScene(doc);
    const sub = scene.subject(id, frame)!;
    const cam = scene.camera(s.camera!, frame)!;
    const to = [cam.position[0] - sub.feet[0], cam.position[1] - sub.feet[1]];
    const cos = (sub.facing[0] * to[0] + sub.facing[1] * to[1]) / Math.hypot(to[0], to[1]);
    return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  };
  const pine = (x: number, z: number) =>
    piece('pine', { label: 'trail pine', model: 'tall_pine', x, z, width: 0.8, depth: 0.8, height: 6 });
  /** The least distance (m) on the floor from point `p` to the middle of the pine's trunk. */
  const fromTrunk = (doc: SceneDoc, p: readonly number[]) => {
    const t = new FrameState(doc, 0).world(pieceOf(doc, 'pine').id)!;
    return Math.hypot(p[0] - t[12]!, p[1] - t[13]!);
  };

  it("judges a host's facing by the chest and the face together: a walk at the lens with the head turned is no profile", () => {
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'full',
      move: 'tracking_follow',
      layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          // Pip up the trail behind her, upstage (Sammy at the pine in round 22's C2·S3)
          [SHOT_A]: { [MIRA]: { x: -1.5, z: 1, facingDeg: 90 }, [PIP]: { x: 0.8, z: -0.4, facingDeg: 90 } },
          // two steps up the trail, 0.4 m, her head turned up to him
          [SHOT_B]: {
            [MIRA]: {
              x: -0.4,
              z: 1,
              facingDeg: 90,
              pose: 'walk',
              toX: 0,
              toZ: 1,
              arriveSec: 1.5,
              beats: [{ atSec: 0, lookAt: PIP }],
            },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    // her head turned 40° to him and her chest square to the lens read as a three-quarter to the right: her chest
    // turned from the lens, a three-quarter at least
    for (const share of [0.15, 0.85]) {
      const f = Math.round(b.frame_start + share * (b.frame_end - b.frame_start));
      expect(bodyTurn(doc, b, mira, f), `${share}`).toBeGreaterThan(25);
    }
  });

  it('keeps a pose a beat repeats, legs and all, to the end of its shot', () => {
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    brief.shots[1]!.castIds = [MIRA, PIP];
    const { doc, shots } = stagedWith(
      {
        pieces: [pine(1.5, -1)],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -2, z: 1, facingDeg: 90 },
            // braced in a stumble, then a hug, and the hug again with a look back, put away at the cut (Sammy in
            // round 22's C2·S2, not in the shot after it)
            [PIP]: {
              x: 1.1,
              z: -0.7,
              facingDeg: 90,
              pose: 'stumble',
              beats: [
                { atSec: 0, lookAt: 'pine' },
                { atSec: 0.4, pose: 'hug', faceTo: 'pine', lookAt: 'pine' },
                { atSec: 2, pose: 'hug', faceTo: 'pine', lookAt: MIRA },
              ],
            },
          },
          // Pip on another mark in the next shot: its key holds what the frame before had at the cut (keyed before
          // the beats: the stumble), as Sammy's did, back on his mark two shots on
          [SHOT_B]: { [MIRA]: { x: -2, z: 1, facingDeg: 90 }, [PIP]: { x: -1, z: 0.5, facingDeg: 270 } },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const pip = actorOf(doc, PIP).id;
    // the hug's legs (straight) through its last frames, not the stumble's trailing one (its hip 38° back)
    for (const f of [a.frame_end - 4, a.frame_end]) {
      const thigh = new FrameState(doc, f).get<ObjectData>('object', pip)!.pose.bones['thigh.R']!;
      expect(Math.abs(thigh.rotation_euler![0]), `${f}`).toBeLessThan(0.1);
    }
  });

  it('leans a hug carried on from the shot before on the same mark as far as it leant there', () => {
    // the hiking film's round 45, C2·S4: Sammy's hug of the pine on from C2·S2's, leant in 15° there by its words and
    // 8° here, "C2·S4 opens upright, not in the pose C2·S2 ended on"
    const lean = (carried: boolean) => {
      const brief = openScene();
      brief.shots[0]!.action = 'Mira hugs the pine, leaning into the bark.';
      brief.shots[1]!.action = 'Mira holds on to the pine.';
      const { doc, shots } = stagedWith(
        {
          pieces: [pine(1.5, -1)],
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 0.6, z: -1, facingDeg: 90, pose: 'hug' },
              [PIP]: { x: -2.5, z: 0, facingDeg: 90 },
            },
            [SHOT_B]: { [MIRA]: { x: carried ? 0.6 : 0.5, z: -1, facingDeg: 90, pose: 'hug' } },
          },
        },
        brief,
      );
      const mira = actorOf(doc, MIRA).id;
      const at = (f: number) =>
        (new FrameState(doc, f).get<ObjectData>('object', mira)!.rotation_euler[0] * 180) / Math.PI;
      return { a: at(shots.get(SHOT_A)!.frame_end), b: at(shots.get(SHOT_B)!.frame_start) };
    };
    // on the same mark: as far as it leant at the cut
    const on = lean(true);
    expect(on.a).toBeGreaterThan(10);
    expect(on.b).toBeCloseTo(on.a, 0);
    // from another mark, a hug of its own, its words asking no lean
    expect(lean(false).b).toBeLessThan(on.a - 5);
  });

  it('closes a hug a beat poses on what it hugs, filmed from its side', () => {
    const { doc, shots, report } = stagedWith({
      pieces: [pine(1.5, -1)],
      shots: {
        [SHOT_A]: { [MIRA]: { x: -1.5, z: 0, facingDeg: 90 }, [PIP]: { x: -2.5, z: 0, facingDeg: 90 } },
        // braced in a stumble 0.9 m short of the pine, then hugging it from a beat
        [SHOT_B]: {
          [MIRA]: { x: 0.6, z: -1, facingDeg: 90, pose: 'stumble', beats: [{ atSec: 0.4, pose: 'hug' }] },
        },
      },
    });
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc);
    const end = scene.subject(mira, b.frame_end)!;
    // her chest a body's depth from the bark, not 0.9 m from the trunk's middle (a hand's breadth more when her
    // legs, leaning in, would stand in the trunk's foot: contact.ts freeLegs steps her back off it)
    expect(fromTrunk(doc, end.chest)).toBeLessThan(0.5);
    // her hands round it
    for (const side of ['L', 'R'] as const)
      expect(fromTrunk(doc, handPoint(doc, mira, side, b.frame_end)), side).toBeLessThan(0.4);
    expect(report.warnings.filter((w) => /hugs nothing|hug in/.test(w))).toEqual([]);
    // from her side: the camera square to her facing
    const turn = bodyTurn(doc, b, mira, b.frame_end - 2);
    expect(turn).toBeGreaterThan(60);
    expect(turn).toBeLessThan(120);
  });

  it('films a hug its shot frames with another of the cast as its plan has them, not along their line', () => {
    // the hiking film's round 46, C2·S1: Sammy pitched into the pine and Rosie a stride behind him, planned right and
    // left of frame both facing right; the hug's profile angle, which the solver takes round the line between the
    // two, filmed along it from beyond her: "Sammy stands upright, back to lens"
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      description: 'Wide: Mira hugs the pine, Pip a stride behind her.',
      action: 'Mira hugs the pine.',
      elementIds: ['ele_0123456789mead'],
      movement: 'static',
      move: 'locked_off',
      layout: [
        { castId: MIRA, side: 'right', facing: 'right' },
        { castId: PIP, side: 'left', facing: 'right' },
      ],
    });
    const { doc, shots } = stagedWith(
      {
        pieces: [pine(1.5, -1)],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 1.15, z: -1, facingDeg: 90, pose: 'hug' },
            [PIP]: { x: -0.4, z: -0.2, facingDeg: 90 },
          },
          [SHOT_B]: { [MIRA]: { x: 1.15, z: -1, facingDeg: 90, pose: 'hug' } },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    // the camera in front of the set (editor −y), not out along their line beyond Pip
    const scene = new DeskScene(doc);
    const cam = scene.camera(a.camera!, a.frame_start)!.position;
    expect(cam[1]).toBeLessThan(scene.subject(mira, a.frame_start)!.feet[1] - 2);
    // her face as her plan has it, and her body not turned from the lens (her hug swung round the trunk toward the
    // audience as far as its legs need: contact.ts)
    expect(shotResults(doc).find((r) => r.shotId === SHOT_A)!.planAgrees).toBe(true);
    expect(bodyTurn(doc, a, mira, a.frame_end - 2)).toBeLessThan(140);
    // her hug alone in shot B keeps the profile from the audience's side
    expect(shots.get(SHOT_B)!.angle).toBe('profile_right');
  });

  it('looks level into what it hugs, and lays the head on the cheek its words lay on it', () => {
    // round 35, C2·S2: Sammy hugging the pine, "chest and LEFT CHEEK flat on the bark", his look at the pine aimed
    // at its crown 2.75 m up, his head thrown back: "The chest and cheek are held off the wood by a visible gap"
    const face = (action: string) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      const { doc, shots } = stagedWith(
        {
          pieces: [pine(1.6, -1)],
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: 1.2, z: -1, facingDeg: 90, pose: 'hug', beats: [{ atSec: 0, lookAt: 'pine' }] },
              [PIP]: { x: -2, z: 1, facingDeg: 90 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mid = Math.round((a.frame_start + a.frame_end) / 2);
      const mira = actorOf(doc, MIRA).id;
      // the face: the head's +z; how far up it looks, and how far round from the trunk, toward her right
      const m = new FrameState(doc, mid).boneMatrix(mira, 'head')!.matrix;
      const [fx, fy, fz] = [m[8]!, m[9]!, m[10]!];
      const t = new FrameState(doc, mid).world(pieceOf(doc, 'pine').id)!;
      const into = [t[12]! - m[12]!, t[13]! - m[13]!];
      const flat = Math.hypot(fx, fy);
      const round =
        (Math.atan2(into[0]! * fy - into[1]! * fx, into[0]! * fx + into[1]! * fy) * 180) / Math.PI;
      return { up: (Math.atan2(fz, flat) * 180) / Math.PI, round };
    };
    const laid = face('Mira hugs the pine, chest and LEFT CHEEK flat on the bark.');
    expect(Math.abs(laid.up)).toBeLessThan(15);
    // on its side, round from the trunk toward her right (clockwise from above: negative), the left cheek to the bark
    expect(laid.round).toBeLessThan(-60);
    expect(laid.round).toBeGreaterThan(-110);
    // words that lay no cheek on it: level into the trunk (the hug's own head a little to one side), not up at the
    // crown
    const plain = face('Mira hugs the pine.');
    expect(Math.abs(plain.up)).toBeLessThan(15);
    expect(plain.round).toBeGreaterThan(-45);
  });

  it('lands a trip on what it falls against, the walk bent toward it, not turned to it', () => {
    const { doc, shots, report } = stagedWith({
      pieces: [pine(1.6, -1.35)],
      shots: {
        // a walk to half a metre short of the pine, a quarter of a metre off its path, and a trip looking at it
        // (Sammy in round 22's C2·S1: "the trip never lands on the trunk")
        [SHOT_A]: {
          [MIRA]: {
            x: -0.5,
            z: -1,
            facingDeg: 90,
            pose: 'walk',
            toX: 1,
            toZ: -1,
            arriveSec: 1.5,
            beats: [{ atSec: 1.5, pose: 'stumble', lookAt: 'pine' }],
          },
          [PIP]: { x: -2, z: 1, facingDeg: 90 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const f = a.frame_end - 2;
    // a hand on the bark (the trunk's middle within its radius and a hand's)
    const near = Math.min(
      ...(['L', 'R'] as const).map((side) => fromTrunk(doc, handPoint(doc, mira, side, f))),
    );
    expect(near).toBeLessThan(0.2);
    // braced: her chest a body's depth from the bark, not an arm's length (round 24: "a clear gap between his
    // chest and the bark ... reaching for the tree, not slamming into it"), and both hands on it, elbows bent
    expect(fromTrunk(doc, new DeskScene(doc).subject(mira, f)!.chest)).toBeLessThan(0.45);
    for (const side of ['L', 'R'] as const)
      expect(fromTrunk(doc, handPoint(doc, mira, side, f)), side).toBeLessThan(0.3);
    // still facing along her path (rideo 90°), her side to the audience
    expect(facing(doc, mira, f)).toBeCloseTo(90, 0);
    expect(report.warnings.filter((w) => /trip/.test(w))).toEqual([]);
  });

  it('keeps a trip its words hold to the end on its feet, braced on what it falls against', () => {
    // the hiking film's rounds 34 and 35, C2·S1: "HOLD to the final frame", blocked with a sit on the ground a second
    // after the trip, "Trip ends in a collapse on the ground, not a standing brace"
    const tripped = (action: string) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      const { doc, shots } = stagedWith(
        {
          pieces: [pine(1.6, -1.35)],
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: -0.5,
                z: -1,
                facingDeg: 90,
                pose: 'walk',
                toX: 1,
                toZ: -1,
                arriveSec: 1.5,
                beats: [
                  { atSec: 1.5, pose: 'stumble', lookAt: 'pine' },
                  { atSec: 2.3, pose: 'sit_ground' },
                ],
              },
              [PIP]: { x: -2, z: 1, facingDeg: 90 },
            },
          },
        },
        brief,
      );
      const mira = actorOf(doc, MIRA).id;
      const f = shots.get(SHOT_A)!.frame_end - 2;
      return {
        hips: new FrameState(doc, f).boneMatrix(mira, 'hips')!.matrix[14]!,
        hand: Math.min(...(['L', 'R'] as const).map((side) => fromTrunk(doc, handPoint(doc, mira, side, f)))),
      };
    };
    const held = tripped(
      'Mira jams a boot on the root, torso pitched into the pine; HOLD to the final frame.',
    );
    expect(held.hips).toBeGreaterThan(0.45);
    expect(held.hand).toBeLessThan(0.2);
    // a boot's landing sets nobody down (round 69's C2·S1: "leading boot about to land on the root … hold to the final
    // frame", let go to the sit, "Trip ends in a crumple, not the braced hello")
    expect(
      tripped(
        'Mira mid-stride, leading boot about to land on the root, torso pitched into the pine; hold to the final frame.',
      ).hips,
    ).toBeGreaterThan(0.45);
    // words that hold nothing: down on the ground as blocked
    expect(tripped('Mira jams a boot on the root, torso pitched into the pine.').hips).toBeLessThan(0.25);
  });

  it('holds a trip its words hold to the end through a later hug, the next shot opening on its feet', () => {
    // the hiking film's round 45, C2·S1: the trip blocked with a hug of the pine a quarter of a second after it,
    // keyed as the whole body ("Sammy stands upright at the trunk"), and a sit on the ground after that; C2·S2,
    // posed to hug on the same mark, carried on seated from the sit C2·S1 had left out, its feet in the ground
    const brief = openScene();
    brief.shots[0]!.action =
      'Mira jams a boot on the root, torso pitched into the pine; HOLD to the final frame.';
    const hug = { pose: 'hug' as const, faceTo: 'pine', lookAt: 'pine' };
    const { doc, shots } = stagedWith(
      {
        pieces: [pine(1.6, -1.35)],
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: 1,
              z: -1,
              facingDeg: 90,
              pose: 'stumble',
              beats: [
                { atSec: 0, pose: 'stumble', faceTo: 'pine', lookAt: 'pine' },
                { atSec: 0.25, ...hug },
                { atSec: 1, pose: 'sit_ground' },
              ],
            },
            [PIP]: { x: -2, z: 1, facingDeg: 90 },
          },
          [SHOT_B]: { [MIRA]: { x: 1, z: -1, facingDeg: 90, pose: 'hug', beats: [{ atSec: 0, ...hug }] } },
        },
      },
      brief,
    );
    const mira = actorOf(doc, MIRA).id;
    const a = shots.get(SHOT_A)!;
    const height = (bone: string, f: number) => new FrameState(doc, f).boneMatrix(mira, bone)!.matrix[14]!;
    // the stumble to the cut, braced: its trailing foot off the ground, a hand on the bark
    const f = a.frame_end - 2;
    expect(height('foot.R', f)).toBeGreaterThan(0.1);
    const hands = (['L', 'R'] as const).map((side) => fromTrunk(doc, handPoint(doc, mira, side, f)));
    expect(Math.min(...hands)).toBeLessThan(0.2);
    // the next shot on its feet from its first frame
    expect(height('hips', shots.get(SHOT_B)!.frame_start)).toBeGreaterThan(0.45);
  });

  it('lands a trip into a trunk on its path chest to the bark, its legs out of it, the rest leant in', () => {
    // the hiking film's round 38, C2·S1: the stumble's leading boot in the pine's foot, its legs moved back off it and
    // the chest left short, "still visible air between chest/paws and the trunk"; and C2·S2, opening "pitched into
    // the trunk exactly as C2·S1 ended", its hands thrown through the pine
    const brief = openScene();
    const { doc, shots, report } = stagedWith(
      {
        pieces: [pine(2.4, 0.75)],
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: 1.2,
              z: 0.75,
              facingDeg: 90,
              pose: 'walk',
              toX: 2,
              toZ: 0.75,
              arriveSec: 1.25,
              beats: [{ atSec: 1.25, pose: 'stumble', lookAt: 'pine' }],
            },
            [PIP]: { x: -2, z: 1, facingDeg: 90 },
          },
          [SHOT_B]: {
            [MIRA]: {
              x: 2,
              z: 0.75,
              facingDeg: 90,
              pose: 'stumble',
              beats: [{ atSec: 0.35, pose: 'hug', faceTo: 'pine', lookAt: 'pine' }],
            },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc, { physics: false });
    const trunk = new FrameState(doc, 0).world(pieceOf(doc, 'pine').id)!;
    /** How far point `p` stands past the middle of the trunk along her facing (less than nothing: short of it). */
    const past = (p: readonly number[], f: number) => {
      const d = scene.subject(mira, f)!.facing;
      return (p[0]! - trunk[12]!) * d[0] + (p[1]! - trunk[13]!) * d[1];
    };
    const f = a.frame_end - 2;
    const sub = scene.subject(mira, f)!;
    const rays = scene.solidRays(f);
    // her chest a body's depth from the bark (a hand's breadth at most), not 17 cm short of it
    const bark = rays.rc.cast(sub.chest, [sub.facing[0], sub.facing[1], 0], 1.5)!;
    expect(bark.distance - 0.09 * sub.height).toBeLessThan(0.06);
    // her legs out of the trunk: each joint short of its middle and in no piece
    const fs = new FrameState(doc, f);
    for (const bone of ['thigh', 'shin', 'foot', 'toe'].flatMap((n) => [`${n}.L`, `${n}.R`])) {
      const m = fs.boneMatrix(mira, bone)!.matrix;
      const p = [m[12]!, m[13]!, m[14]!] as const;
      expect(pointInside(rays, p), bone).toBeNull();
      expect(past(p, f), bone).toBeLessThan(0);
    }
    // both hands braced on its near side
    for (const side of ['L', 'R'] as const) {
      expect(fromTrunk(doc, handPoint(doc, mira, side, f)), side).toBeLessThan(0.3);
      expect(past(handPoint(doc, mira, side, f), f), side).toBeLessThan(0);
    }
    expect(report.warnings.filter((w) => /trip|legs/.test(w))).toEqual([]);
    // the shot after opens on the stumble with its hands on the bark, not through the trunk
    const b = shots.get(SHOT_B)!;
    for (const side of ['L', 'R'] as const)
      expect(past(handPoint(doc, mira, side, b.frame_start), b.frame_start), side).toBeLessThan(0);
  });

  it('lands a brace carried on from a trip with turns and looks alone on what its words brace it on', () => {
    // the hiking film's round 68, C2·S2: the brace on from C2·S1's trip blocked as a stumble where the walk ended, its
    // beats turning it away and looking back, "hips and paws braced to the bark": stood 0.45 m back from the pine C2·S1
    // landed on, braced on nothing, "Look-back brace has no trunk to brace against"
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'medium',
      description: 'Medium of Mira, hips and paws braced to the bark, her head turned back toward Pip.',
      action: 'She holds the brace.',
    });
    const { doc, shots } = stagedWith(
      {
        pieces: [pine(2.4, 0.75)],
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: 1.2,
              z: 0.75,
              facingDeg: 90,
              pose: 'walk',
              toX: 2,
              toZ: 0.75,
              arriveSec: 1.25,
              beats: [{ atSec: 1.25, pose: 'stumble', lookAt: 'pine' }],
            },
            [PIP]: { x: -2, z: 1, facingDeg: 90 },
          },
          [SHOT_B]: {
            [MIRA]: {
              x: 2,
              z: 0.75,
              facingDeg: 270,
              pose: 'stumble',
              beats: [
                { atSec: 0, facingDeg: 270, lookAt: PIP },
                { atSec: 0.6, facingDeg: 268, lookAt: PIP },
              ],
            },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc, { physics: false });
    const f = Math.round((b.frame_start + b.frame_end) / 2);
    const sub = scene.subject(mira, f)!;
    // facing the pine, her chest a body's depth from its bark (a hand's breadth at most), as the trip before left her
    const trunk = new FrameState(doc, 0).world(pieceOf(doc, 'pine').id)!;
    const to = [trunk[12]! - sub.feet[0], trunk[13]! - sub.feet[1]];
    expect((sub.facing[0] * to[0] + sub.facing[1] * to[1]) / Math.hypot(to[0]!, to[1]!)).toBeGreaterThan(0.9);
    const bark = scene.solidRays(f).rc.cast(sub.chest, [sub.facing[0], sub.facing[1], 0], 1.5)!;
    expect(bark.distance - 0.09 * sub.height).toBeLessThan(0.06);
  });

  it('leans a trip its words pitch in from its feet, its chest still on the bark', () => {
    // the hiking film's round 63, C2·S1: "torso pitches forward until chest and BOTH paws are flat on the bark", landed
    // chest to the pine upright, its arms out: "The trip never happens — no root contact, no brace"
    const tripped = (action: string) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      const { doc, shots } = stagedWith(
        {
          pieces: [pine(2.4, 0.75)],
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: 1.2,
                z: 0.75,
                facingDeg: 90,
                pose: 'walk',
                toX: 2,
                toZ: 0.75,
                arriveSec: 1.25,
                beats: [{ atSec: 1.25, pose: 'stumble', lookAt: 'pine' }],
              },
              [PIP]: { x: -2, z: 1, facingDeg: 90 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const f = a.frame_end - 2;
      const sub = new DeskScene(doc, { physics: false }).subject(mira, f)!;
      const bark = new DeskScene(doc)
        .solidRays(f)
        .rc.cast(sub.chest, [sub.facing[0], sub.facing[1], 0], 1.5)!;
      return {
        lean: (channel(doc, mira, 'rotation_euler', 0, f) * 180) / Math.PI,
        gap: bark.distance - 0.09 * sub.height,
        // the lowest of its soles: on the ground, not in it (round 66's C2·S1, leant 35° with the leading sole 15 cm
        // in the dirt, "Sammy's mark is inside the ground during the brace")
        floor: sub.feet[2],
      };
    };
    // as it lands with no lean asked: leant in no further than its feet leave it short of the bark (its leading toe,
    // risen out of the floor with the lean, kept out of the trunk: about 14°)
    const plain = tripped('Mira trips on the root and catches herself on the pine.');
    // its words pitch it in: leant from its feet as far as they ask on top of that, its feet stood back so its chest
    // still meets the bark
    const pitched = tripped(
      'Mira trips on the root, torso pitches forward until chest and BOTH paws are flat on the bark.',
    );
    expect(pitched.lean).toBeGreaterThanOrEqual(LEANED_IN_DEG - 1);
    expect(pitched.lean).toBeGreaterThanOrEqual(plain.lean);
    expect(pitched.gap).toBeLessThan(0.08);
    for (const t of [plain, pitched]) expect(Math.abs(t.floor)).toBeLessThan(0.015);
  });

  it('lands a trip along a root that runs down its path no further back than its body keeps it', () => {
    // the hiking film's round 39, C2·S1: the pine's root along Sammy's path, his stumbling legs across it wherever he
    // stood; kept out of it, the trip backed 0.9 m off the pine, behind Rosie, and the line turned over for the scene
    const brief = openScene();
    Object.assign(brief.cast[0]!, { heightM: 1.2 });
    const { doc, shots } = stagedWith(
      {
        pieces: [
          piece('pine', {
            label: 'trail pine',
            model: 'tall_pine',
            x: 2.4,
            z: 0.75,
            width: 0.6,
            depth: 0.6,
            height: 5.5,
          }),
          piece('root', {
            label: 'pine root',
            model: 'tree_root',
            x: 2.4,
            z: 0.75,
            width: 1.6,
            depth: 0.4,
            height: 0.45,
            rotationDeg: 180,
          }),
        ],
        shots: {
          [SHOT_A]: {
            // beside the root's line, a quarter of a metre off it
            [MIRA]: {
              x: 1.55,
              z: 1,
              facingDeg: 90,
              pose: 'walk',
              toX: 2,
              toZ: 1,
              arriveSec: 1.6,
              beats: [{ atSec: 1.6, pose: 'stumble', lookAt: 'pine' }],
            },
            [PIP]: { x: 0.95, z: 1, facingDeg: 90, pose: 'walk', toX: 1.35, toZ: 1, arriveSec: 1.65 },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const f = a.frame_end - 2;
    const mira = scene.subject(actorOf(doc, MIRA).id, f)!;
    const pip = scene.subject(actorOf(doc, PIP).id, f)!;
    // at the pine, no further back than her walk's end (2 m) though her legs cross the root there, still ahead of Pip
    expect(fromTrunk(doc, mira.chest)).toBeLessThan(0.6);
    expect(mira.feet[0]).toBeGreaterThan(1.95);
    expect(mira.feet[0]).toBeGreaterThan(pip.feet[0] + 0.5);
  });

  it('holds a look behind that turns one who has just walked over the steps her walk settles with', () => {
    const { doc, shots } = stagedWith({
      shots: {
        [SHOT_A]: {
          // walks right, and on arriving looks back at Pip behind her: she turns round to him
          [MIRA]: {
            x: -1,
            z: 0,
            facingDeg: 90,
            pose: 'walk',
            toX: 0.5,
            toZ: 0,
            arriveSec: 1.2,
            beats: [{ atSec: 1.25, pose: 'stand', lookAt: PIP }],
          },
          [PIP]: { x: -2.5, z: 0, facingDeg: 90 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    // turned round to him (rideo 270°, opened to the audience: open.ts) from the turn's end to the cut, not back
    // to her path between
    for (let f = a.frame_start + Math.round(1.25 * 24) + 8; f <= a.frame_end; f += 2)
      expect(Math.abs(facing(doc, mira, f) - (270 + OPEN_DEG)), `${f}`).toBeLessThan(10);
  });

  it('turns the head alone for a glance behind that a look elsewhere ends at once', () => {
    // round 29, C3·S8: Rosie's 0.15 s glance at the pines behind her turned her round, and she stayed turned,
    // "Rosie ends turned away" from Sammy
    const glancing = (back: number) => {
      const { doc, shots } = stagedWith({
        pieces: [piece('pines', { label: 'far pines', x: -3, z: 0, width: 1, depth: 1, height: 3 })],
        shots: {
          [SHOT_A]: {
            // facing Pip ahead of her (rideo +x), the pines behind her
            [MIRA]: {
              x: 0,
              z: 0,
              facingDeg: 90,
              pose: 'stand',
              beats: [
                { atSec: 0, lookAt: PIP },
                { atSec: 1, lookAt: 'pines' },
                // looking ahead again (as round 29's Rosie did)
                { atSec: 1 + back, lookAt: null },
              ],
            },
            [PIP]: { x: 1.5, z: 0, facingDeg: 270 },
          },
        },
      });
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      // how far round from how she faced before the glance she faces half a second into it
      const [h0, h1] = [facing(doc, mira, a.frame_start + 12), facing(doc, mira, a.frame_start + 36)];
      return Math.min(Math.abs(h1 - h0), 360 - Math.abs(h1 - h0));
    };
    // a glance of a sixth of a second: still facing Pip after it
    expect(glancing(0.15)).toBeLessThan(5);
    // a look of a second and more turns her round to the pines
    expect(glancing(1.2)).toBeGreaterThan(60);
  });
  it('turns the head alone for a look behind that the words keep over the shoulder', () => {
    // round 67, C3·S7: "her head already turned partway back over her shoulder toward frame right", her look at the
    // mountain top behind her held 0.8 s and turned her round: "Rosie turns her back to the scene"
    const looking = (words: string) => {
      const brief = openScene();
      brief.shots[0]!.description = words;
      const { doc, shots } = stagedWith(
        {
          pieces: [piece('pines', { label: 'far pines', x: -3, z: 0, width: 1, depth: 1, height: 3 })],
          shots: {
            [SHOT_A]: {
              // facing Pip ahead of her (rideo +x), the pines behind her, looked at from 1 s to the end
              [MIRA]: {
                x: 0,
                z: 0,
                facingDeg: 90,
                pose: 'stand',
                beats: [
                  { atSec: 0, lookAt: PIP },
                  { atSec: 1, lookAt: 'pines' },
                ],
              },
              [PIP]: { x: 1.5, z: 0, facingDeg: 270 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      const late = a.frame_end - 2;
      const [h0, h1] = [facing(doc, mira, a.frame_start + 12), facing(doc, mira, late)];
      const s = new DeskScene(doc).subject(mira, late)!;
      const f = s.face ?? s.facing;
      const head =
        (Math.acos(Math.max(-1, Math.min(1, s.facing[0] * f[0] + s.facing[1] * f[1]))) * 180) / Math.PI;
      return { body: Math.min(Math.abs(h1 - h0), 360 - Math.abs(h1 - h0)), head };
    };
    // the words keep her head over her shoulder: her body still facing Pip, her head turned round toward the pines
    const over = looking(
      'Wide of Pip watching Mira, her head turned back over her shoulder toward the far pines.',
    );
    expect(over.body).toBeLessThan(5);
    expect(over.head).toBeGreaterThan(45);
    // and so do words keeping her looks to the head (round 69, C3·S7: "She finishes a small head-only glance right
    // toward the mountain top … her body staying three-quarter frame left", turned round: "Rosie's reaction is played
    // with her back to the lens")
    const headOnly = looking('Wide of Pip; Mira finishes a small head-only glance toward the far pines.');
    expect(headOnly.body).toBeLessThan(5);
    expect(headOnly.head).toBeGreaterThan(45);
    // without them, the look held to the end turns her round to the pines
    expect(looking('Wide of Pip watching Mira, then her look at the far pines.').body).toBeGreaterThan(60);
    expect(looking('Wide of Pip; Mira finishes a small glance toward the far pines.').body).toBeGreaterThan(
      60,
    );
  });
  it('looks back over the shoulder on its side at one behind a hug it does not turn round from', () => {
    // round 30, C2·S2: Sammy, leaned into the trunk he hugs, looking back at Rosie 172° round ("over his LEFT
    // shoulder"): his head dipped toward the bark and turned 11°, "the head is still turned into the trunk"
    const brief = openScene();
    brief.shots[0]!.action = 'She hugs the post, torso leaned in about 20 degrees, then looks back at Pip.';
    // seen from her left, the side Pip stands on: both facing left of frame, as the plan has them
    brief.shots[0]!.layout = [
      { castId: MIRA, side: 'left', facing: 'left' },
      { castId: PIP, side: 'right', facing: 'left' },
    ];
    const { doc, shots } = stagedWith(
      {
        pieces: [piece('trunk', { label: 'old post', x: 0, z: -1, width: 0.5, depth: 0.5, height: 2.5 })],
        shots: {
          [SHOT_A]: {
            // hugging the post ahead of her (rideo −z), Pip behind her and 10° round on her left (−x)
            [MIRA]: { x: 0, z: 0, facingDeg: 180, pose: 'hug', beats: [{ atSec: 1, lookAt: PIP }] },
            [PIP]: { x: -0.26, z: 1.48, facingDeg: 170 },
          },
          [SHOT_B]: { [MIRA]: { x: -2, z: 1, facingDeg: 0 } },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc);
    // how far round her face is from where her body faces (degrees, counter-clockwise from above: her left)
    const turn = (frame: number) => {
      const s = scene.subject(mira, frame)!;
      const f = s.face ?? s.facing;
      const cross = s.facing[0] * f[1] - s.facing[1] * f[0];
      return (Math.atan2(cross, s.facing[0] * f[0] + s.facing[1] * f[1]) * 180) / Math.PI;
    };
    const before = a.frame_start + 12;
    const after = a.frame_end - 2;
    expect(Math.abs(turn(before))).toBeLessThan(10);
    // turned to her left, toward Pip, most of a right angle; her body still at the post
    expect(turn(after)).toBeGreaterThan(60);
    expect(turn(after)).toBeLessThan(100);
    expect(Math.abs(facing(doc, mira, after) - 180)).toBeLessThan(1);
    // her head up, not dipped to the bark
    expect(scene.subject(mira, after)!.eyes[2]).toBeGreaterThan(scene.subject(mira, before)!.eyes[2] - 0.03);
  });
  it('looks back over the shoulder its camera sees at one nearly straight behind a hug', () => {
    // round 43, C2·S2: Sammy, pitched into the trunk with the camera 92° to his right, looking back at Rosie 167°
    // round over his left shoulder: the back of his head to the lens, "the 90-degree head turn never happens"
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'medium',
      move: null,
      movement: 'static',
      lensMm: 40,
      description: 'Medium on Mira at frame right, hugging the old post, facing right.',
      action: 'She hugs the post, torso leaned in about 20 degrees, then looks back at Pip.',
      layout: [{ castId: MIRA, side: 'right', facing: 'right' }],
    });
    const { doc, shots } = stagedWith(
      {
        pieces: [piece('trunk', { label: 'old post', x: 0.55, z: 0, width: 0.5, depth: 0.5, height: 2.5 })],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -3.5, z: -0.6, facingDeg: 90 },
            [PIP]: { x: -1.63, z: -0.6, facingDeg: 270 },
          },
          // hugging the post ahead of her (+x), Pip where shot A left him: behind her, 12° round on her left (−z)
          [SHOT_B]: {
            [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'hug', beats: [{ atSec: 1, lookAt: PIP }] },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc);
    const after = b.frame_end - 2;
    const s = scene.subject(mira, after)!;
    const cam = scene.camera(b.camera!, after)!;
    const f = s.face ?? s.facing;
    // how far round from where her body faces (degrees, counter-clockwise from above: her left)
    const round = (x: number, y: number) =>
      (Math.atan2(s.facing[0] * y - s.facing[1] * x, s.facing[0] * x + s.facing[1] * y) * 180) / Math.PI;
    const lens = round(cam.position[0] - s.eyes[0], cam.position[1] - s.eyes[1]);
    // the camera on her right, Pip on her left
    expect(lens).toBeLessThan(-30);
    // her face turned back to her right, to the camera's side, well round from the post
    expect(round(f[0], f[1])).toBeLessThan(-40);
    // and no nearer the lens than a three-quarter
    const offLens = Math.abs(round(f[0], f[1]) - lens);
    expect(offLens).toBeGreaterThan(CAMERA_LOOK_DEG - 5);
    // her body still at the post
    expect(Math.abs(facing(doc, mira, after) - 90)).toBeLessThan(1);
  });
  it("leaves to its plan a face's profile its words ask where that face looks back over the shoulder", () => {
    // round 62, C2·S2: Sammy braced on the pine facing frame right, "so the face is in clean left-facing profile", his
    // body filmed in profile and his look back 96° round at the lens: "Look-back is a head to the lens"
    const angleOf = (action: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 40,
        description: 'Medium on Mira at frame right.',
        action,
        layout: [{ castId: MIRA, side: 'right', facing: 'left' }],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -3.5, z: -0.6, facingDeg: 90 },
              [PIP]: { x: -1.63, z: -0.6, facingDeg: 270 },
            },
            // stumbling toward frame right, looking back at Pip where shot A left him, behind her
            [SHOT_B]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'stumble', beats: [{ atSec: 0, lookAt: PIP }] },
            },
          },
        },
        brief,
      );
      return getShots(doc).find((s) => s.id === shots.get(SHOT_B)!.id)!.angle;
    };
    // the body's profile its words ask: held at it, from the audience's side
    expect(angleOf('She stumbles, her body in clean right profile, looking back at Pip.')).toBe(
      'profile_right',
    );
    // her face's profile, the face looking back over her shoulder: not held at her body's
    expect(
      angleOf('She stumbles, her head turned back so the face is in clean left-facing profile.'),
    ).not.toBe('profile_right');
  });
  it('puts a look over the shoulder 90° round from where the looker ends, past a lens beside it at one behind', () => {
    // round 54: a hug stepped to its post looking back 114° round; C2·S2, Sammy braced on the pine with the camera 93°
    // to his right and Rosie 163° round on that side: his look, stopped 25° short of the lens, turned his face frame
    // right, away from Rosie
    const placed = (lensDeg: number, round: number, pointDeg: number, worded = false) => {
      const doc = deskDoc();
      const a = createActor(doc, { kind: 'adult', location: [0, 0, 0] }).actor;
      const eyes = new DeskScene(doc).subject(a, 1)!.eyes;
      // a direction `deg` round from where it faces (−y), counter-clockwise from above: its left
      const dir = (deg: number) =>
        [Math.sin((deg * Math.PI) / 180), -Math.cos((deg * Math.PI) / 180)] as const;
      const rideo = (x: number, y: number, z: number) => [x, z, -y];
      const [cx, cy] = dir(lensDeg);
      const cam = rideoCamera(doc, 'C1', rideo(eyes[0] + 3 * cx, eyes[1] + 3 * cy, 1), rideo(...eyes), 40);
      setShots(doc, [
        { name: 'S1', camera: cam, frame_start: 1, frame_end: 48, framing: 'medium', subjects: [a] },
      ]);
      const [px, py] = dir(pointDeg);
      const point = doc.addObject({
        type: 'EMPTY',
        name: 'Look point: over the shoulder',
        location: [eyes[0] + 1.7 * px, eyes[1] + 1.7 * py, eyes[2]],
        custom_props: {
          [DESK_PROPS.role]: 'look',
          desk_look_of: `pip~shoulder~${a}@10`,
          desk_look_round: round,
        },
      });
      turnShoulderLooksToLens(
        doc,
        getShots(doc),
        worded ? new Map([[getShots(doc)[0]!.id, new Set([a])]]) : new Map(),
      );
      const p = doc.getObject(point)!.location;
      return (Math.atan2(p[0] - eyes[0], -(p[1] - eyes[1])) * 180) / Math.PI;
    };
    // one 163° round on the camera's side, the lens 93° round: past the lens toward it, a three-quarter off it
    expect(placed(-93, -163, 90)).toBeCloseTo(-93 - CAMERA_LOOK_DEG, 0);
    // the lens 125° round: 90° round shows the face, 35° off it
    expect(placed(-125, -163, 90)).toBeCloseTo(-90, 0);
    // the lens 110° round: past it is beyond the neck's reach, short of it instead
    expect(placed(-110, -163, 90)).toBeCloseTo(-110 + CAMERA_LOOK_DEG, 0);
    // one 120° round, made before a step left the point 114° round: back to 90° on its side, the lens 130° round
    expect(placed(-130, -120, -114)).toBeCloseTo(-90, 0);
    // and with the lens 93° round on that side, 90° would look into it: past it toward the one looked at
    expect(placed(-93, -120, -114)).toBeCloseTo(-93 - CAMERA_LOOK_DEG, 0);
    expect(placed(-100, -140, -90)).toBeCloseTo(-100 - CAMERA_LOOK_DEG, 0);
    // the lens on the other side: 90° round on its own
    expect(placed(93, -120, -114)).toBeCloseTo(-90, 0);
    // one 140° round, the lens 50° round on the other side: 90° round on its own, the back of the head to the lens;
    // kept over the shoulder by its shot's words, round the shoulder the camera sees (round 67's C3·S7: "her head
    // already turned partway back over her shoulder toward frame right", which turned her round)
    expect(placed(50, -140, -140)).toBeCloseTo(-90, 0);
    expect(placed(50, -140, -140, true)).toBeCloseTo(90, 0);
  });

  it('keeps three-quarters off the lens a look the words keep off it at one the shot does not show', () => {
    // round 67, C1·S6: Rosie alone in profile, looking at Sammy off frame left 25° off the lens, "never frontal and
    // never to lens" asked: "her chest and muzzle have swung toward camera, so the palm-up 'slow down' is played to the
    // lens, not to Sammy"
    const looked = (lookDeg: number, shown = false) => {
      const doc = deskDoc();
      const a = createActor(doc, { kind: 'adult', location: [0, 0, 0] }).actor;
      const eyes = new DeskScene(doc).subject(a, 1)!.eyes;
      // a direction `deg` round from the lens (−y), counter-clockwise from above
      const dir = (deg: number) =>
        [Math.sin((deg * Math.PI) / 180), -Math.cos((deg * Math.PI) / 180)] as const;
      const [bx, by] = dir(lookDeg);
      const b = createActor(doc, { kind: 'adult', location: [3 * bx, 3 * by, 0] }).actor;
      const rideo = (x: number, y: number, z: number) => [x, z, -y];
      const cam = rideoCamera(doc, 'C1', rideo(eyes[0], eyes[1] - 3, eyes[2]), rideo(...eyes), 50);
      setShots(doc, [
        {
          name: 'S1',
          camera: cam,
          frame_start: 1,
          frame_end: 48,
          framing: 'medium',
          subjects: shown ? [a, b] : [a],
        },
      ]);
      lookAtObject(doc, a, b, { frame: 1, subtarget: 'head' });
      const moved = keepLooksOffLens(doc, getShots(doc));
      const look = looksOver(doc, a, 24, 24)[0]!;
      const fs = new FrameState(doc, 24);
      const t = look.subtarget ? fs.boneMatrix(look.target, look.subtarget)!.matrix : fs.world(look.target)!;
      const head = fs.boneMatrix(a, 'head')!.matrix;
      return {
        moved: moved.length > 0,
        deg: (Math.atan2(t[12]! - head[12]!, -(t[13]! - head[13]!)) * 180) / Math.PI,
      };
    };
    // 25° off the lens on either side: 40° off it, on that side
    expect(OPENED_LENS_DEG).toBe(40);
    const left = looked(25);
    expect(left.moved).toBe(true);
    expect(left.deg).toBeCloseTo(OPENED_LENS_DEG, 0);
    expect(looked(-25).deg).toBeCloseTo(-OPENED_LENS_DEG, 0);
    // a three-quarter already, or one the shot shows: as it was
    const wide = looked(50);
    expect(wide.moved).toBe(false);
    expect(wide.deg).toBeCloseTo(50, 0);
    const shown = looked(25, true);
    expect(shown.moved).toBe(false);
    expect(shown.deg).toBeCloseTo(25, 0);
  });

  it("turns after the cut the head of one whose shot's action turns it, its line and moves saying so", () => {
    // round 56's C2·S2: "In the first second the head swings a full 90 degrees back over his LEFT shoulder", Sammy's look
    // already over his shoulder at the cut, "The head turn never happens"; the line said "facing right" of him alone
    const staged = (action: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 40,
        description: 'Medium on Mira at frame right in profile, facing right.',
        action,
        layout: [{ castId: MIRA, side: 'right', facing: 'right' }],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 90 }, [PIP]: { x: -2, z: 0.6, facingDeg: 90 } },
            [SHOT_B]: {
              [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 0, facingDeg: 90, lookAt: PIP }] },
            },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      const mira = actorOf(doc, MIRA).id;
      // how far round from its body its face looks (degrees)
      const round = (f: number) => {
        const s = scene.subject(mira, f)!;
        const face = s.face ?? s.facing;
        const c = (s.facing[0] * face[0] + s.facing[1] * face[1]) / Math.hypot(face[0], face[1]);
        return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
      };
      const r = shotResults(doc).find((x) => x.shotId === SHOT_B)!;
      return {
        first: round(b.frame_start),
        mid: round(Math.round((b.frame_start + b.frame_end) / 2)),
        line: r.line,
        moves: r.moves,
      };
    };
    const swung = staged("In the first second Mira's head swings back over her shoulder to Pip.");
    // ahead at the cut, round over the shoulder by the middle, the body held
    expect(swung.first).toBeLessThan(10);
    expect(swung.mid).toBeGreaterThan(60);
    expect(swung.line).toMatch(/^Blocking: Mira is right of frame, facing right\. /);
    expect(swung.moves).toMatch(
      /\bMira's head turns (?:to the camera|three-quarters to the (?:left|right))\./,
    );
    // words that turn no head: there at the cut, as the line says
    const held = staged('Mira holds, looking back at Pip.');
    expect(held.first).toBeGreaterThan(60);
    expect(held.line).toMatch(
      /^Blocking: Mira is right of frame, facing right, the head turned (?:to the camera|three-quarters to the (?:left|right))\. /,
    );
    expect(held.moves ?? '').not.toMatch(/head turns/);
  });

  it("turns toward its camera the look of one alone whose shot's words open the face to the camera", () => {
    // round 31, C3·S2: Sammy alone, three-quarter to frame right, "his FACE rotated three-quarter open to camera
    // so both eyes read", looking at the stream on his right: his face 62° off the lens, "three-quarter AWAY"
    const offLens = (words: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 50,
        description: `Medium on Mira at frame left, three-quarter to frame right${words}.`,
        action: 'She looks off at the stream, chin level.',
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
      });
      const { doc, shots } = stagedWith(
        {
          pieces: [piece('stream', { label: 'stream', x: 4, z: -0.5, width: 1.5, depth: 6, height: 0.3 })],
          shots: {
            [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 90 }, [PIP]: { x: 2, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 60, beats: [{ atSec: 0, lookAt: 'stream' }] } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      const mid = Math.round((b.frame_start + b.frame_end) / 2);
      const s = scene.subject(actorOf(doc, MIRA).id, mid)!;
      const cam = scene.camera(b.camera!, mid)!;
      const f = s.face ?? s.facing;
      const [cx, cy] = [cam.position[0] - s.eyes[0], cam.position[1] - s.eyes[1]];
      return (
        (Math.acos((f[0] * cx + f[1] * cy) / Math.hypot(f[0], f[1]) / Math.hypot(cx, cy)) * 180) / Math.PI
      );
    };
    expect(offLens('')).toBeGreaterThan(55);
    // a three-quarter to the lens as the review's model reads one (round 42), still to her right
    const opened = offLens(', her face three-quarter open to camera');
    expect(opened).toBeLessThan(CAMERA_LOOK_DEG + 5);
    expect(opened).toBeGreaterThan(CAMERA_LOOK_DEG - 5);
    // round 55's: "HEAD rotated back toward the lens so the face is three-quarter OPEN with both eyes readable"
    const turned = offLens(', her head rotated back toward the lens so the face is three-quarter OPEN');
    expect(turned).toBeLessThan(CAMERA_LOOK_DEG + 5);
    expect(turned).toBeGreaterThan(CAMERA_LOOK_DEG - 5);
  });

  it('turns out of the lens, toward where the body faces, a look into it where the words open the face', () => {
    // round 44, C3·S5: Sammy's look at Rosie off-screen 5° off the lens, his eyes into it
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      framing: 'medium',
      move: null,
      movement: 'static',
      lensMm: 50,
      description:
        'Medium on Mira at frame left, three-quarter to frame right, her face three-quarter open to camera.',
      action: 'She looks off.',
      layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
    });
    const { doc, shots } = stagedWith(
      {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 90 }, [PIP]: { x: 2, z: 0, facingDeg: 270 } },
          [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 50 } },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc);
    const mid = Math.round((b.frame_start + b.frame_end) / 2);
    const s0 = scene.subject(mira, mid)!;
    const cam = scene.camera(b.camera!, mid)!;
    const [dx, dy] = [cam.position[0] - s0.eyes[0], cam.position[1] - s0.eyes[1]];
    // a look at a point straight beyond the lens from her eyes, at their height
    const beyond = doc.addObject({
      type: 'EMPTY',
      name: 'beyond the lens',
      location: [s0.eyes[0] + 3 * dx, s0.eyes[1] + 3 * dy, s0.eyes[2]],
    });
    lookAtObject(doc, mira, beyond, { frame: b.frame_start, blend_frames: 0 });
    const offLens = () => {
      const s = new DeskScene(doc).subject(mira, mid)!;
      const f = s.face ?? s.facing;
      return (
        (Math.acos((f[0] * dx + f[1] * dy) / Math.hypot(f[0], f[1]) / Math.hypot(dx, dy)) * 180) / Math.PI
      );
    };
    expect(offLens()).toBeLessThan(5);
    openLooksToCamera(doc, [b]);
    // a three-quarter, out of it
    expect(offLens()).toBeGreaterThan(CAMERA_LOOK_DEG - 5);
    expect(offLens()).toBeLessThan(CAMERA_LOOK_DEG + 5);
  });

  it('opens over its shoulder the face of one in profile whose look goes behind it, where its words open it', () => {
    // round 44, C3·S4: Sammy side-on, his look at the stream 126° off the lens, past the most a look opens from, "Sammy
    // in pure profile … face closed to camera"
    const offLens = (words: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 50,
        description: `Medium on Mira at frame left in true right profile${words}.`,
        action: 'She looks back at the stream.',
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
      });
      const { doc, shots } = stagedWith(
        {
          pieces: [
            piece('stream', { label: 'stream', x: 2.5, z: -2.5, width: 1.5, depth: 1.5, height: 0.3 }),
          ],
          shots: {
            [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 90 }, [PIP]: { x: 2, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: 'stream' }] } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      const mid = Math.round((b.frame_start + b.frame_end) / 2);
      const s = scene.subject(actorOf(doc, MIRA).id, mid)!;
      const cam = scene.camera(b.camera!, mid)!;
      const angle = (d: readonly number[]) => {
        const [cx, cy] = [cam.position[0] - s.eyes[0], cam.position[1] - s.eyes[1]];
        return (
          (Math.acos((d[0]! * cx + d[1]! * cy) / Math.hypot(d[0]!, d[1]!) / Math.hypot(cx, cy)) * 180) /
          Math.PI
        );
      };
      return { face: angle(s.face ?? s.facing), body: angle(s.facing) };
    };
    const closed = offLens('');
    // her body in profile, her look behind it past the most a look opens from
    expect(closed.body).toBeGreaterThan(65);
    expect(closed.face).toBeGreaterThan(110);
    // opened over her shoulder, a three-quarter
    expect(offLens(', her face three-quarter open to camera').face).toBeLessThan(60);
  });

  it("lifts no further than a three-quarter below a camera above the head its shot's words lower and open to it", () => {
    // round 35, C3·S4 and S5: Sammy, "head lowered" to the stream 45° below his eyes under a camera 35° to 46° above
    // them, "FACE three-quarter OPEN to camera (never a back view)": his face 87° to 98° off the lens, "we read the
    // top and back of his head"
    const faceOff = (words: string) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 50,
        description: `Medium on Mira at frame left, three-quarter to frame right${words}, her FACE three-quarter open to camera.`,
        action: 'She looks down at the stream, head lowered.',
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
      });
      const { doc, shots } = stagedWith(
        {
          pieces: [piece('stream', { label: 'stream', x: 2.5, z: -0.5, width: 1.5, depth: 6, height: 0.1 })],
          shots: {
            [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 90 }, [PIP]: { x: 2, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 60, beats: [{ atSec: 0, lookAt: 'stream' }] } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const mid = Math.round((b.frame_start + b.frame_end) / 2);
      const cam = new DeskScene(doc).camera(b.camera!, mid)!;
      // the face: the head's +z, its angle to the lens (degrees, in three dimensions)
      const m = new FrameState(doc, mid).boneMatrix(actorOf(doc, MIRA).id, 'head')!.matrix;
      const to = [cam.position[0] - m[12]!, cam.position[1] - m[13]!, cam.position[2] - m[14]!];
      const cos =
        (m[8]! * to[0]! + m[9]! * to[1]! + m[10]! * to[2]!) /
        Math.hypot(m[8]!, m[9]!, m[10]!) /
        Math.hypot(to[0]!, to[1]!, to[2]!);
      return {
        off: (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI,
        above: (Math.atan2(to[2]!, Math.hypot(to[0]!, to[1]!)) * 180) / Math.PI,
      };
    };
    const high = faceOff(', camera raised high above her, tilted down 40°');
    expect(high.above).toBeGreaterThan(25);
    // lowered at most 30° below the lens, the head turns as far as its words open it (round 44: 45° below it, the
    // turn stopped short, "a closed profile")
    expect(high.off).toBeLessThan(45);
    // at her eye height the head stays lowered: no camera above to lift it to
    const level = faceOff('');
    expect(Math.abs(level.above)).toBeLessThan(10);
    // (lowered at most 30° below the lens: opened 25° across it, still well down, not lifted to the lens)
    expect(level.off).toBeGreaterThan(CAMERA_LOOK_DEG + 5);
  });

  it("turns toward its camera the looks at each other of two its shot's words open to the camera, one walking up", () => {
    // round 33, C3·S7: Sammy walks off the footbridge up to Rosie, both faces asked "open to camera"; never opened as a
    // pair (he walks), they look at each other in profile: "both figures are in near-profile facing each other"
    const offLens = (words: string) => {
      const brief = openScene();
      // Pip a child, a person (the fixture's Pip is a dog)
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 35,
        description: `Medium two-shot, Mira walking up to Pip${words}.`,
        layout: [
          { castId: MIRA, side: 'left', facing: 'right' },
          { castId: PIP, side: 'right', facing: 'left' },
        ],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: -1.5,
                z: 0,
                facingDeg: 90,
                pose: 'walk',
                toX: -0.5,
                toZ: 0,
                arriveSec: 1.5,
                beats: [{ atSec: 1.5, lookAt: PIP, pose: 'stand' }],
              },
              [PIP]: { x: 0.5, z: 0, facingDeg: 270, beats: [{ atSec: 0, lookAt: MIRA }] },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const f = a.frame_end - 2;
      const cam = scene.camera(a.camera!, f)!;
      return [MIRA, PIP].map((cid) => {
        const s = scene.subject(actorOf(doc, cid).id, f)!;
        const d = s.face ?? s.facing;
        const [cx, cy] = [cam.position[0] - s.eyes[0], cam.position[1] - s.eyes[1]];
        return (
          (Math.acos((d[0] * cx + d[1] * cy) / Math.hypot(d[0], d[1]) / Math.hypot(cx, cy)) * 180) / Math.PI
        );
      });
    };
    for (const x of offLens('')) expect(x).toBeGreaterThan(55);
    // three-quarters to the lens, each still on its side
    for (const x of offLens(', both faces open to camera')) {
      expect(x).toBeLessThan(OPENED_FACE_DEG + 5);
      expect(x).toBeGreaterThan(OPENED_FACE_DEG - 5);
    }
  });

  it("holds a look blended in during a shot to its end when the next shot's first beat looks elsewhere", () => {
    // round 43, C2·S1 and C2·S3: a look keyed at a cut took the one before it off from the value the cut had already
    // given it, keying it off on the frame before: Sammy's look at the pine he trips on and Rosie's held look up at him
    // faded out over the rest of their shots
    const { doc, shots } = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -1, z: 0, facingDeg: 90, beats: [{ atSec: 1, lookAt: PIP }] },
          [PIP]: { x: 1, z: 0, facingDeg: 270 },
        },
        [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: null }] } },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const scene = new DeskScene(doc);
    // her face, from above, and how far it turns from where it was once her look at Pip blended in (degrees)
    const face = (frame: number) => {
      const s = scene.subject(mira, frame)!;
      return s.face ?? s.facing;
    };
    const held = face(a.frame_start + 36);
    const turned = (frame: number) => {
      const f = face(frame);
      return (
        (Math.acos(
          Math.min(
            1,
            (f[0] * held[0] + f[1] * held[1]) / Math.hypot(f[0], f[1]) / Math.hypot(held[0], held[1]),
          ),
        ) *
          180) /
        Math.PI
      );
    };
    // turned by the look: off where her body faces
    const body = scene.subject(mira, a.frame_start + 36)!.facing;
    expect(Math.abs(held[0] * body[1] - held[1] * body[0])).toBeGreaterThan(0.1);
    // and held there to the shot's last frame
    for (const f of [Math.round((a.frame_start + 36 + a.frame_end) / 2), a.frame_end - 1, a.frame_end])
      expect(turned(f)).toBeLessThan(2);
  });

  it("opens to its camera the faces of two its shot's words open to the camera who look ahead", () => {
    // round 43, C3·S8: the pair blocked looking ahead (lookAt null), turned to each other 43° off the lens, both
    // faces "rotated three-quarter OPEN to the downstream camera" asked: "both figures are in profile facing each other"
    const offLens = (words: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, {
        framing: 'medium',
        move: null,
        movement: 'static',
        lensMm: 35,
        description: `Medium two-shot, Mira at frame left and Pip at frame right, facing each other${words}.`,
        action: 'Mira smiles; Pip nods.',
        layout: [
          { castId: MIRA, side: 'left', facing: 'right' },
          { castId: PIP, side: 'right', facing: 'left' },
        ],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -0.4, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: null }] },
              [PIP]: { x: 0.4, z: 0, facingDeg: 270, beats: [{ atSec: 0, lookAt: null }] },
            },
            // the next shot's first beat at its cut: the look before it held to its last frame
            [SHOT_B]: { [MIRA]: { x: -0.4, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: PIP }] } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      return [a.frame_start, Math.round((a.frame_start + a.frame_end) / 2), a.frame_end - 1].flatMap((f) => {
        const cam = scene.camera(a.camera!, f)!;
        return [MIRA, PIP].map((cid) => {
          const s = scene.subject(actorOf(doc, cid).id, f)!;
          const d = s.face ?? s.facing;
          const [cx, cy] = [cam.position[0] - s.eyes[0], cam.position[1] - s.eyes[1]];
          return (
            (Math.acos((d[0] * cx + d[1] * cy) / Math.hypot(d[0], d[1]) / Math.hypot(cx, cy)) * 180) / Math.PI
          );
        });
      });
    };
    for (const x of offLens('')) expect(x).toBeGreaterThan(CAMERA_LOOK_DEG + 10);
    // three-quarters to the lens from the first frame to the last
    for (const x of offLens(', both faces three-quarter open to camera')) {
      expect(x).toBeLessThan(CAMERA_LOOK_DEG + 5);
      expect(x).toBeGreaterThan(CAMERA_LOOK_DEG - 10);
    }
  });

  it('turns back toward the other one of a pair opened to the audience that a camera to its side sees front-on', () => {
    // round 32, C3·S1: Rosie, blocked 36° off a wide's lens looking at Sammy, opened 40° toward the audience to 5°
    // off it: "Rosie faces camera rather than back over her shoulder at Sammy"
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      framing: 'wide',
      move: null,
      lensMm: 24,
      layout: [
        { castId: MIRA, side: 'left', facing: 'right' },
        { castId: PIP, side: 'right', facing: 'left' },
      ],
      description: 'Wide of the two by the kite, both faces three-quarter open to camera.',
    });
    const blocking: BriefBlockingInput = {
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -1, z: 0, facingDeg: 90 },
          [PIP]: { x: 1, z: 0, facingDeg: 270, beats: [{ atSec: 0.2, lookAt: MIRA }] },
        },
      },
    };
    const { doc, shots } = stagedWith(blocking, brief);
    const a = shots.get(SHOT_A)!;
    const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
    // the camera stood where Pip, opened 40° toward the audience, faces it: off to his side of the set
    const at = (deg: number): [number, number, number] => [
      1 + Math.sin((deg * Math.PI) / 180) * 5,
      -Math.cos((deg * Math.PI) / 180) * 5,
      1.6,
    ];
    applyCameraMove(doc, a.camera!, null, {
      frame_start: a.frame_start,
      frame_end: a.frame_end,
      start: { position: at(-50), target: [0, 0, 1.2], lens: 24 },
    });
    const mid = Math.round((a.frame_start + a.frame_end) / 2);
    // degrees off the lens a body (or a face) is
    const offLens = (id: string, f: number, face = false) => {
      const scene = new DeskScene(doc);
      const sub = scene.subject(id, f)!;
      const cam = scene.camera(a.camera!, f)!;
      const dir = face ? (sub.face ?? sub.facing) : sub.facing;
      const to = [cam.position[0] - sub.eyes[0], cam.position[1] - sub.eyes[1]];
      const cos =
        (dir[0] * to[0]! + dir[1] * to[1]!) / Math.hypot(dir[0], dir[1]) / Math.hypot(to[0]!, to[1]!);
      return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
    };
    expect(offLens(pip, a.frame_start)).toBeLessThan(10);
    const miraWas = offLens(mira, a.frame_start);
    const parsed = parseBriefBlocking(blocking, brief);
    const turned = keepOpenedOffLens(
      doc,
      parsed,
      openedMarks(parsed, brief),
      [a],
      new Map([
        [MIRA, mira],
        [PIP, pip],
      ]),
    );
    expect(turned).toEqual([a.id]);
    // a three-quarter to the lens on Mira's side, no further round than he was blocked (facing her), his face with him
    // (opened to the lens the staging had, OPENED_FACE_DEG, not left front-on to this one)
    for (const f of [a.frame_start, mid, a.frame_end]) {
      expect(offLens(pip, f)).toBeGreaterThan(35);
      expect(offLens(pip, f)).toBeLessThan(45);
      expect(offLens(pip, f, true)).toBeGreaterThan(OPENED_FACE_DEG);
    }
    const toward = (h: number, deg: number) => Math.min(Math.abs(h - deg), 360 - Math.abs(h - deg));
    expect(toward(facing(doc, pip, mid), 270)).toBeLessThan(toward(facing(doc, pip, mid), 270 + OPEN_DEG));
    // she, further round off the lens, as she was
    expect(offLens(mira, a.frame_start)).toBeCloseTo(miraWas, 3);
  });
  it('turns back to a three-quarter the opened face of a pair whose body a camera sees off the lens', () => {
    // round 62, C1·S2: Rosie's body turned back 40° off the lens, her look at Sammy, opened further, 25° off it:
    // "Rosie faces the lens in the wide instead of three-quarters left"
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      framing: 'wide',
      move: null,
      lensMm: 24,
      layout: [
        { castId: MIRA, side: 'left', facing: 'right' },
        { castId: PIP, side: 'right', facing: 'left' },
      ],
      description: 'Wide of the two by the kite.',
    });
    const blocking: BriefBlockingInput = {
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -1, z: 0, facingDeg: 90 },
          [PIP]: { x: 1, z: 0, facingDeg: 270, beats: [{ atSec: 0.2, lookAt: MIRA }] },
        },
      },
    };
    const { doc, shots } = stagedWith(blocking, brief);
    const a = shots.get(SHOT_A)!;
    const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
    const late = a.frame_end - 2;
    // his opened looks at Mira as openLookPoint makes them: 40° round from her eyes toward the audience (−Y)
    for (const o of doc.listObjects()) {
      const at = String(o.custom_props?.desk_look_of ?? '').match(new RegExp(`~open~${pip}@(\\d+)$`));
      if (!at) continue;
      const scene = new DeskScene(doc);
      const [pe, me] = [scene.subject(pip, Number(at[1]))!.eyes, scene.subject(mira, Number(at[1]))!.eyes];
      const [vx, vy] = [me[0] - pe[0], me[1] - pe[1]];
      const r = (40 * Math.PI) / 180;
      const [p, q] = [1, -1].map((k) => [
        pe[0] + vx * Math.cos(k * r) - vy * Math.sin(k * r),
        pe[1] + vx * Math.sin(k * r) + vy * Math.cos(k * r),
      ]);
      const to = p![1]! <= q![1]! ? p! : q!;
      doc.updateObject(o.id, { location: [to[0]!, to[1]!, me[2]] });
    }
    // the lens 27° round from his eyes toward the audience's side: his body, opened 25° (to 295), 38° off it, his
    // face, opened further, within 35° of it
    const eyes = new DeskScene(doc).subject(pip, late)!.eyes;
    const r = (-27 * Math.PI) / 180;
    applyCameraMove(doc, a.camera!, null, {
      frame_start: a.frame_start,
      frame_end: a.frame_end,
      start: {
        position: [eyes[0] + Math.sin(r) * 5, eyes[1] - Math.cos(r) * 5, 1.6],
        target: [0, 0, 1.2],
        lens: 24,
      },
    });
    const offLens = (id: string, f: number, face = false) => {
      const scene = new DeskScene(doc);
      const sub = scene.subject(id, f)!;
      const cam = scene.camera(a.camera!, f)!;
      const dir = face ? (sub.face ?? sub.facing) : sub.facing;
      const to = [cam.position[0] - sub.eyes[0], cam.position[1] - sub.eyes[1]];
      const cos =
        (dir[0] * to[0]! + dir[1] * to[1]!) / Math.hypot(dir[0], dir[1]) / Math.hypot(to[0]!, to[1]!);
      return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
    };
    const bodyWas = offLens(pip, late);
    expect(bodyWas).toBeGreaterThan(35);
    expect(offLens(pip, late, true)).toBeLessThan(33);
    const parsed = parseBriefBlocking(blocking, brief);
    const turned = keepOpenedOffLens(
      doc,
      parsed,
      openedMarks(parsed, brief),
      [a],
      new Map([
        [MIRA, mira],
        [PIP, pip],
      ]),
    );
    expect(turned).toEqual([a.id]);
    // his face a three-quarter on Mira's side, his body as it was (its eyes moved with the head)
    expect(offLens(pip, late, true)).toBeGreaterThan(36);
    expect(offLens(pip, late, true)).toBeLessThan(46);
    expect(offLens(pip, late)).toBeCloseTo(bodyWas, 0);
  });
  it('turns a pair facing each other down the set, one behind the other, to face as planned', () => {
    // the hiking film's round 52, C1·S2: Sammy 1.3 m in front of Rosie facing her, his back to the station's lens, "ONE
    // small weighted hop on the spot" asked "facing right" and Rosie "three-quarters left": "S2 stages the opposite of
    // its plan: Sammy back to camera, Rosie frontal"
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      move: null,
      lensMm: 35,
      description:
        'Wide of the two, Mira making one small hop on the spot facing right, Pip three-quarters left.',
    });
    const toward = (a: readonly number[], b: readonly number[]) =>
      (Math.atan2(b[0]! - a[0]!, b[1]! - a[1]!) * 180) / Math.PI;
    const turnedFrom = (
      at: { mira: [number, number]; pip: [number, number] },
      camera: [number, number, number],
    ) => {
      const blocking: BriefBlockingInput = {
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: at.mira[0],
              z: at.mira[1],
              facingDeg: toward(at.mira, at.pip),
              beats: [
                { atSec: 0.5, pose: 'crouch' },
                { atSec: 0.9, pose: 'jump' },
                { atSec: 1.2, pose: 'stand' },
              ],
            },
            [PIP]: { x: at.pip[0], z: at.pip[1], facingDeg: toward(at.pip, at.mira) },
          },
        },
      };
      const { doc, shots } = stagedWith(blocking, brief);
      const a = shots.get(SHOT_A)!;
      const ids = new Map([
        [MIRA, actorOf(doc, MIRA).id],
        [PIP, actorOf(doc, PIP).id],
      ]);
      // facing each other as blocked, the camera put where asked
      for (const [castId, id] of ids) {
        const key = fcurveKey({ target_type: 'object', target_id: id, path: 'rotation_euler', index: 2 });
        if (doc.getFCurve(key)) doc.removeFCurve(key);
        const deg = castId === MIRA ? toward(at.mira, at.pip) : toward(at.pip, at.mira);
        doc.updateObject(id, { rotation_euler: [0, 0, (deg * Math.PI) / 180] });
      }
      applyCameraMove(doc, a.camera!, null, {
        frame_start: a.frame_start,
        frame_end: a.frame_end,
        start: { position: camera, target: [0, 0, 0.6], lens: 35 },
      });
      const turned = faceThePlan(doc, parseBriefBlocking(blocking, brief), [a], ids);
      const mid = Math.round((a.frame_start + a.frame_end) / 2);
      return {
        turned: turned.length > 0,
        mira: facing(doc, ids.get(MIRA)!, mid),
        pip: facing(doc, ids.get(PIP)!, mid),
      };
    };
    // Mira in front of Pip as the audience sees them, her back to its lens through her hop: each turned three-quarters
    // to the side the plan faces it, half way from the lens (11° to her right, 1° to his left) to the frame's side
    const down = turnedFrom({ mira: [-0.3, 1.3], pip: [0.05, 0] }, [0, -2.8, 1.1]);
    expect(down.turned).toBe(true);
    expect(THREE_QUARTER_DEG).toBe(45);
    expect(Math.abs(down.mira - (toward([-0.3, 1.3], [0, 2.8]) + 90) / 2)).toBeLessThan(2);
    expect(Math.abs(down.pip - (360 + toward([0.05, 0], [0, 2.8]) + 270) / 2)).toBeLessThan(2);
    // across the set, filmed from its side: their eyeline kept as blocked
    const across = turnedFrom({ mira: [-0.7, 0], pip: [0.7, 0] }, [4, -0.5, 1]);
    expect(across.turned).toBe(false);
    expect(across.mira).toBeCloseTo(90, 3);
    expect(across.pip).toBeCloseTo(270, 3);
  });

  it('turns one whom the other only walks toward to face as planned, and a reach nobody takes with it', () => {
    // the hiking film's round 67, C1·S5: Sammy walking past Rosie on the near line toward her side of the frame, Rosie
    // blocked facing where his walk ends, "Rosie faces the lens through the walk"; C1·S7: Rosie's palm-up paw held out
    // at him, "Rosie frontal again in S7"
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      move: null,
      lensMm: 24,
      description: 'Wide of Mira walking up on the near line, Pip watching her come.',
    });
    const toward = (a: readonly number[], b: readonly number[]) =>
      (Math.atan2(b[0]! - a[0]!, b[1]! - a[1]!) * 180) / Math.PI;
    const apart = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
    const pipAt = [0.6, -0.5] as const;
    const start = [-2, 1.9] as const;
    const end = [-0.6, 1.9] as const;
    type Pose = NonNullable<NonNullable<BriefBlockingInput['shots']>[string]>[string]['pose'];
    /** Pip facing where Mira's walk ends; Mira walking there, or standing at `at` facing Pip in `pose`. */
    const turnedWith = (
      pip: { pose?: Pose; lookAt?: string },
      mira?: { at: readonly number[]; pose: Pose },
    ) => {
      const blocking: BriefBlockingInput = {
        shots: {
          [SHOT_A]: {
            [MIRA]: mira
              ? { x: mira.at[0]!, z: mira.at[1]!, facingDeg: toward(mira.at, pipAt), pose: mira.pose }
              : { x: start[0], z: start[1], facingDeg: 90, pose: 'walk', toX: end[0], toZ: end[1] },
            [PIP]: {
              x: pipAt[0],
              z: pipAt[1],
              facingDeg: toward(pipAt, end),
              ...(pip.pose ? { pose: pip.pose } : {}),
              ...(pip.lookAt ? { beats: [{ atSec: 0.1, lookAt: pip.lookAt }] } : {}),
            },
          },
        },
      };
      const { doc, shots } = stagedWith(blocking, brief);
      const a = shots.get(SHOT_A)!;
      const ids = new Map([
        [MIRA, actorOf(doc, MIRA).id],
        [PIP, actorOf(doc, PIP).id],
      ]);
      // Pip facing where Mira's walk ends, as blocked; the camera put on the audience's side
      const pid = ids.get(PIP)!;
      const key = fcurveKey({ target_type: 'object', target_id: pid, path: 'rotation_euler', index: 2 });
      if (doc.getFCurve(key)) doc.removeFCurve(key);
      doc.updateObject(pid, { rotation_euler: [0, 0, (toward(pipAt, end) * Math.PI) / 180] });
      applyCameraMove(doc, a.camera!, null, {
        frame_start: a.frame_start,
        frame_end: a.frame_end,
        start: { position: [0.3, -5.5, 1.1], target: [-0.5, -0.5, 0.8], lens: 24 },
      });
      const turned = faceThePlan(doc, parseBriefBlocking(blocking, brief), [a], ids);
      return { turned, heading: facing(doc, pid, Math.round((a.frame_start + a.frame_end) / 2)), a };
    };
    // Pip 23° off the lens, facing it: turned three-quarters to frame left, toward Mira, as the plan faces Pip: half
    // way from the lens to the camera's left
    const lens = toward(pipAt, [0.3, 5.5]);
    expect(apart(toward(pipAt, end), lens)).toBeLessThan(35);
    const [lx, lz] = [-0.3 / Math.hypot(0.3, 6), 6 / Math.hypot(0.3, 6)];
    const [vx, vz] = [-0.8 / Math.hypot(0.8, 5), -5 / Math.hypot(0.8, 5)];
    const half = toward([0, 0], [lx + vz, lz - vx]);
    expect(THREE_QUARTER_DEG).toBe(45);
    const walked = turnedWith({});
    expect(walked.turned).toEqual([walked.a.id]);
    expect(apart(walked.heading, half)).toBeLessThan(2);
    // a reach of Pip's nobody takes turns too
    const reaching = turnedWith({ pose: 'reach', lookAt: MIRA });
    expect(reaching.turned).toEqual([reaching.a.id]);
    expect(apart(reaching.heading, half)).toBeLessThan(2);
    // one Mira offers a hand to take does not
    expect(turnedWith({ pose: 'reach', lookAt: MIRA }, { at: end, pose: 'offer_hand' }).turned).toEqual([]);
    // Mira standing where her walk would start, facing Pip across the set: their eyeline kept
    expect(turnedWith({}, { at: start, pose: 'stand' }).turned).toEqual([]);
  });

  it('turns one to its planned side no further round than side-on to the audience', () => {
    // the hiking film's round 40, C3·S5: a camera down the footbridge's deck from its far end, Sammy asked to face frame
    // right, turned upstream to it: "S5 reverses Sammy's facing and the camera station", "we see Sammy's back"
    const brief = openScene();
    brief.shots[0]!.castIds = [MIRA];
    Object.assign(brief.shots[0]!, {
      framing: 'medium',
      move: null,
      lensMm: 50,
      layout: [{ castId: MIRA, side: 'centre', facing: 'right' }],
      description: 'Medium of Mira, three-quarter to frame right.',
    });
    const blocking: BriefBlockingInput = { shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 0 } } } };
    const turnedFrom = (camera: [number, number, number]) => {
      const { doc, shots } = stagedWith(blocking, brief);
      const a = shots.get(SHOT_A)!;
      const mira = actorOf(doc, MIRA).id;
      // facing the audience as blocked, the camera put where asked
      const fc = doc.getFCurve(
        fcurveKey({ target_type: 'object', target_id: mira, path: 'rotation_euler', index: 2 }),
      );
      if (fc)
        doc.removeFCurve(
          fcurveKey({ target_type: 'object', target_id: mira, path: 'rotation_euler', index: 2 }),
        );
      doc.updateObject(mira, { rotation_euler: [0, 0, 0] });
      applyCameraMove(doc, a.camera!, null, {
        frame_start: a.frame_start,
        frame_end: a.frame_end,
        start: { position: camera, target: [0, 0, 0.9], lens: 50 },
      });
      const turned = faceThePlan(doc, parseBriefBlocking(blocking, brief), [a], new Map([[MIRA, mira]]));
      return {
        turned: turned.length > 0,
        heading: facing(doc, mira, Math.round((a.frame_start + a.frame_end) / 2)),
      };
    };
    // from the audience's side, facing the lens: turned three-quarters to frame right
    const front = turnedFrom([0, -3, 1.2]);
    expect(front.turned).toBe(true);
    expect(front.heading).toBeCloseTo(THREE_QUARTER_DEG, 0);
    // from the set's side down its line, frame right lies upstream: as blocked, facing the audience
    const along = turnedFrom([3.3, -0.3, 1.5]);
    expect(along.turned).toBe(false);
    expect(along.heading).toBeCloseTo(0, 3);
    // from off to one side of the audience's front, its three-quarter right 24° past side-on: turned (round 68, C1·S4:
    // the lens 69° round to Sammy's right, "three-quarters RIGHT toward the pines", left facing the lens)
    const side = turnedFrom([3.08, -1.18, 1.5]);
    expect(side.turned).toBe(true);
    expect(side.heading).toBeGreaterThan(100);
    expect(side.heading).toBeLessThan(125);
  });

  it('looks down ahead at what lies underfoot, never turning round to it', () => {
    // round 33, C3·S5: Sammy on the footbridge's crown looking at the stream, its middle 0.17 m behind his heels and
    // 1.9 m down, turned round to it: "the crown freeze is played with his back to camera"
    const rock = piece('rock', { label: 'flat rock', x: 0, z: 0, width: 1, depth: 1, height: 1 });
    const pool = piece('pool', { label: 'rock pool', x: -0.6, z: 0, width: 0.4, depth: 0.4, height: 0.05 });
    const { doc, shots } = stagedWith({
      pieces: [rock, pool],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 0.5, lookAt: 'pool' }] },
          [PIP]: { x: 2.5, z: 0, facingDeg: 0 },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    // on the rock, the pool behind her and far below her eyes
    expect(channel(doc, mira, 'location', 2, a.frame_end)).toBeGreaterThan(0.9);
    // still facing where she did, her face down ahead of her, not round behind
    expect(facing(doc, mira, a.frame_end)).toBeCloseTo(90, 0);
    const face = new DeskScene(doc).subject(mira, a.frame_end)!.face!;
    expect(face[0] / Math.hypot(face[0], face[1])).toBeGreaterThan(0.9);
  });

  it("turns one who stands where it is facing otherwise than its shot's plan to face as planned", () => {
    // rounds 26 to 33, C1·S5: "Rosie planted ... in TRUE RIGHT profile", blocked toward the lens through every pass
    // that told the blocking to turn her, "her chest and both shoulders are square to the lens"
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      framing: 'medium',
      move: null,
      lensMm: 35,
      layout: [
        { castId: MIRA, side: 'left', facing: 'right' },
        { castId: PIP, side: 'right', facing: 'right' },
      ],
      description: 'Medium of the two, Mira in right profile watching Pip walk off to the right.',
    });
    const blocking: BriefBlockingInput = {
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: -1, z: 0, facingDeg: 0, beats: [{ atSec: 0.5, lookAt: PIP }] },
          [PIP]: { x: 0.2, z: 0.3, facingDeg: 90, pose: 'walk', toX: 1.4, toZ: 0.3 },
        },
      },
    };
    const { doc, shots } = stagedWith(blocking, brief);
    const a = shots.get(SHOT_A)!;
    const scene = new DeskScene(doc);
    const mira = actorOf(doc, MIRA).id;
    // her body square to the lens on its right through the shot, where it faced the lens
    for (const f of [a.frame_start, Math.round((a.frame_start + a.frame_end) / 2), a.frame_end]) {
      const cam = scene.camera(a.camera!, f)!;
      const sub = scene.subject(mira, f)!;
      const right = Math.hypot(cam.right[0], cam.right[1]);
      expect((sub.facing[0] * cam.right[0] + sub.facing[1] * cam.right[1]) / right).toBeGreaterThan(0.9);
    }
    // and the shot agrees with its plan
    const issues = checkShots(doc, { shots: [a.id] }).issues.filter((i) => i.code === 'plan_mismatch');
    expect(issues.map((i) => i.message).join(' ')).not.toMatch(/Mira faces/);
  });

  it('turns one facing otherwise than its plan to a three-quarter on its side, where its words ask no profile', () => {
    // the hiking film's round 38, C3·S5: "body three-quarter to frame RIGHT with his FACE three-quarter OPEN to the
    // downstream camera … never profile", blocked facing the lens, turned to a dead profile: "the explicit 'never
    // profile' is violated"
    const turned = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        framing: 'medium',
        move: null,
        lensMm: 35,
        layout: [
          { castId: MIRA, side: 'left', facing: 'right' },
          { castId: PIP, side: 'right', facing: 'right' },
        ],
        description,
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1, z: 0, facingDeg: 0, beats: [{ atSec: 0.5, lookAt: PIP }] },
              [PIP]: { x: 0.2, z: 0.3, facingDeg: 90, pose: 'walk', toX: 1.4, toZ: 0.3 },
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const mira = actorOf(doc, MIRA).id;
      const cam = scene.camera(a.camera!, a.frame_start)!;
      const sub = scene.subject(mira, a.frame_start)!;
      const right = Math.hypot(cam.right[0], cam.right[1]);
      const lens = [cam.position[0] - sub.feet[0], cam.position[1] - sub.feet[1]];
      const far = Math.hypot(lens[0]!, lens[1]!);
      const issues = checkShots(doc, { shots: [a.id] }).issues.filter((i) => i.code === 'plan_mismatch');
      return {
        right: (sub.facing[0] * cam.right[0] + sub.facing[1] * cam.right[1]) / right,
        lens: (sub.facing[0] * lens[0]! + sub.facing[1] * lens[1]!) / far,
        issues: issues.map((i) => i.message).join(' '),
      };
    };
    // a three-quarter to frame right, her face open to the lens (45° off it), and the plan agrees
    const open = turned(
      'Medium of the two, Mira three-quarter to frame right watching Pip walk off, never profile.',
    );
    expect(open.right).toBeGreaterThan(0.6);
    expect(open.right).toBeLessThan(0.8);
    expect(open.lens).toBeGreaterThan(0.6);
    expect(open.issues).not.toMatch(/Mira faces/);
    // words that ask for a profile: square to the lens
    const side = turned('Medium of the two, Mira in right profile watching Pip walk off to the right.');
    expect(side.right).toBeGreaterThan(0.9);
    expect(side.issues).not.toMatch(/Mira faces/);
  });

  it("keeps a host's planned facing when it turns a camera off a jump cut, a step along a footbridge's deck", () => {
    const brief = openScene();
    brief.shots[0]!.castIds = [MIRA];
    Object.assign(brief.shots[0]!, {
      framing: 'full',
      move: null,
      layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
    });
    Object.assign(brief.shots[1]!, {
      framing: 'full',
      move: null,
      layout: [{ castId: MIRA, side: 'centre', facing: 'right' }],
    });
    const deck = piece('bridge', {
      label: 'footbridge',
      model: 'footbridge',
      x: 0,
      z: 0,
      width: 6.12,
      depth: 1.52,
      height: 1.9,
    });
    // a step along the deck in each shot, head lowered to the boards (Sammy in round 22's C3·S4 and C3·S5)
    const step = (x: number) => ({
      x,
      z: 0,
      facingDeg: 90,
      pose: 'walk' as const,
      toX: x + 0.25,
      toZ: 0,
      arriveSec: 0.9,
      beats: [{ atSec: 0.9, pose: 'stand' as const, lookAt: 'bridge' }],
    });
    const { doc, shots } = stagedWith(
      { pieces: [deck], shots: { [SHOT_A]: { [MIRA]: step(-0.9) }, [SHOT_B]: { [MIRA]: step(-0.65) } } },
      brief,
    );
    const mira = actorOf(doc, MIRA).id;
    for (const id of [SHOT_A, SHOT_B]) {
      const s = shots.get(id)!;
      for (const share of [0.15, 0.85]) {
        const f = Math.round(s.frame_start + share * (s.frame_end - s.frame_start));
        // never down the deck at her, square to the lens
        expect(bodyTurn(doc, s, mira, f), `${id} ${share}`).toBeGreaterThan(25);
      }
    }
  });
  it("films a lone subject its words ask in profile side-on, from the audience's side, and keeps that angle", () => {
    // round 23: Rosie, asked "in clean right-side profile", refitted to a three-quarter front by her plan's sides
    const staged = (action: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
        action,
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      const sub = scene.subject(actorOf(doc, MIRA).id, b.frame_start)!;
      const cam = scene.camera(b.camera!, b.frame_start)!;
      const to = [cam.position[0] - sub.feet[0], cam.position[1] - sub.feet[1]];
      const cos = (sub.facing[0] * to[0] + sub.facing[1] * to[1]) / Math.hypot(to[0]!, to[1]!);
      return {
        angle: getShots(doc).find((s) => s.id === b.id)!.angle,
        deg: (Math.acos(cos) * 180) / Math.PI,
        front: cam.position[1] < sub.feet[1],
      };
    };
    const profile = staged('Mira stands in clean profile from her right side, looking at the kite.');
    expect(profile.angle).toBe('profile_right');
    expect(Math.abs(profile.deg - 90)).toBeLessThan(5);
    expect(profile.front).toBe(true);
    // words that ask none: the desk's own three-quarter
    const own = staged('Mira stands looking at the kite.');
    expect(own.angle).not.toBe('profile_right');
    expect(own.deg).toBeLessThan(70);
  });

  it('films two its words ask in profile as their plan has them, not along the line between them', () => {
    // the hiking film's round 46: a kept profile, which the solver takes round the line between two of the cast, looks
    // along it, one hiding the other (C2·S1's hug; C1·S5's "both in true right profile", matched to S2's camera)
    const staged = (description: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        description,
        action: 'They stand and look up the trail.',
        elementIds: ['ele_0123456789mead'],
        movement: 'static',
        move: 'locked_off',
        layout: [
          { castId: MIRA, side: 'left', facing: 'right' },
          { castId: PIP, side: 'right', facing: 'right' },
        ],
      });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: -0.3, facingDeg: 90 } },
            [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      return {
        turns: [MIRA, PIP].map((id) => bodyTurn(doc, a, actorOf(doc, id).id, a.frame_end - 2)),
        facings: [MIRA, PIP].map((id) => facing(doc, actorOf(doc, id).id, a.frame_end - 2)),
        agrees: shotResults(doc).find((r) => r.shotId === SHOT_A)!.planAgrees,
      };
    };
    // side-on to the lens both, as planned, asked in profile or not, each still facing up the trail as blocked (not
    // turned for a camera at the end of their line)
    for (const words of [
      'Wide: Mira and Pip one behind the other, both in true right profile.',
      'Wide: Mira and Pip one behind the other.',
    ]) {
      const { turns, facings, agrees } = staged(words);
      expect(agrees, words).toBe(true);
      for (const t of turns) {
        expect(t, words).toBeGreaterThan(55);
        expect(t, words).toBeLessThan(125);
      }
      for (const f of facings) expect(Math.abs(f - 90), words).toBeLessThan(10);
    }
  });

  it('tilts a camera its words tilt so many degrees down, and one that keeps the sky out past the horizon', () => {
    // round 24, scene 3: "above rail height, tilted down 15° so no sky band", staged at eye level
    const staged = (description: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[1]!, { framing: 'medium', move: null, layout: [], description });
      const { doc, shots } = stagedWith(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
            [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      const cam = scene.camera(b.camera!, b.frame_start)!;
      const eyes = projectPoint(cam, scene.subject(actorOf(doc, MIRA).id, b.frame_start)!.eyes);
      return {
        // degrees below the horizontal it looks
        down: (-Math.asin(cam.forward[2]) * 180) / Math.PI,
        half: (Math.atan(cam.tanV) * 180) / Math.PI,
        framed: Math.abs(eyes.x) < 1 && Math.abs(eyes.y) < 1,
      };
    };
    const own = staged('Medium of Mira by the kite.');
    expect(own.down).toBeLessThan(10);
    const down = staged('Medium of Mira by the kite, camera raised, tilted down 25°.');
    expect(Math.abs(down.down - 25)).toBeLessThan(1.5);
    expect(down.framed).toBe(true);
    // no sky band: the horizon above the frame's top, half the frame's height and 2° more
    const sky = staged('Medium of Mira by the kite with no sky band.');
    expect(sky.down).toBeGreaterThan(sky.half + 1);
    expect(sky.framed).toBe(true);
    // at an eye height, words that tilt no way keep it there
    expect(staged('Medium of Mira at eye height with no sky band.').down).toBeLessThan(10);
  });

  it('tilts a camera its words keep a rail below the feet of further down than they say, until no rail hides them, to 10° past them', () => {
    // round 32, C3·S5: "tilted down 35° so the entire near rail projects below Sammy's boots", staged at 35°: "the near
    // rail's top bar runs straight across Sammy's shins"; a fence rail at a handrail's height before her, long enough
    // that no camera turned off it sees past its ends
    const rail = piece('rail', { label: 'fence rail', x: 0, z: 0.75, width: 8, depth: 0.1, height: 0.9 });
    const staged = (description: string, pieces = [rail]) => {
      const brief = openScene();
      Object.assign(brief.shots[1]!, {
        framing: 'medium',
        move: null,
        lensMm: 50,
        layout: [{ castId: MIRA, side: 'centre', facing: 'right' }],
        description,
      });
      const { doc, shots } = stagedWith(
        {
          pieces,
          shots: {
            [SHOT_A]: { [MIRA]: { x: -2, z: 0, facingDeg: 90 }, [PIP]: { x: -3, z: 0, facingDeg: 90 } },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90 } },
          },
        },
        brief,
      );
      const b = shots.get(SHOT_B)!;
      const scene = new DeskScene(doc);
      const cam = scene.camera(b.camera!, b.frame_start)!;
      const sub = scene.subject(actorOf(doc, MIRA).id, b.frame_start)!;
      const rays = scene.solidRays(b.frame_start);
      // her foot, ankle and shin: a fiftieth, a tenth and a fifth of the way up to her chest
      const hidden = [0.02, 0.1, 0.2].filter((k) =>
        hiddenBehind(rays, cam.position, [
          [0, 1, 2].map((i) => sub.feet[i]! + (sub.chest[i]! - sub.feet[i]!) * k) as [number, number, number],
        ]),
      ).length;
      const chest = projectPoint(cam, sub.chest);
      return {
        down: (-Math.asin(cam.forward[2]) * 180) / Math.PI,
        hidden,
        seen: Math.abs(chest.x) < 1 && Math.abs(chest.y) < 1,
      };
    };
    const asked = 'Medium full-figure, 50 mm, camera raised above the fence rail, tilted down 25°';
    // at the words' tilt the rail hides her foot; told to keep it below her boots, tilted further, 32°, it hides none
    const plain = staged(`${asked}.`);
    expect(plain.hidden).toBeGreaterThan(0);
    const kept = staged(`${asked} so the rail sits below her boots.`);
    expect(kept.hidden).toBe(0);
    expect(kept.down).toBeGreaterThan(plain.down + 4);
    expect(kept.seen).toBe(true);
    // round 37, C3·S7: "tilted down 15° so … the rail sits below both figures' boots", tilted to 51° to clear the near
    // rail, "a near top-down view; both faces are crowns": no more than 10° past the words, the rail left across her
    // feet where only a steeper camera clears it (rails round her, a footbridge's deck between them: 50° without)
    const pen = (['front', 'back', 'left', 'right'] as const).map((side, i) =>
      piece(`rail-${side}`, {
        label: `${side} rail`,
        x: [0, 0, -0.6, 0.6][i]!,
        z: [0.6, -0.6, 0, 0][i]!,
        width: i < 2 ? 1.3 : 0.1,
        depth: i < 2 ? 0.1 : 1.3,
        height: 1,
      }),
    );
    const low = staged(`${asked}.`, pen);
    const held = staged(`${asked} so the rail sits below her boots.`, pen);
    expect(low.hidden).toBeGreaterThan(0);
    expect(held.down).toBeLessThan(low.down + 10.5);
    expect(held.hidden).toBeGreaterThan(0);
    expect(held.seen).toBe(true);
  });

  it('seats one who sits beside a seat on it, and one who sits down from a beat as the sit comes in', () => {
    const block = piece('block', {
      label: 'stone block',
      x: 0.45,
      z: 0,
      width: 0.5,
      depth: 0.5,
      height: 0.4,
    });
    /** Where the hips of `id` are at `frame` (world) and what top stands under them. */
    const seated = (doc: SceneDoc, id: string, frame: number) => {
      const hips = new FrameState(doc, frame).boneMatrix(id, 'hips')!.matrix;
      return { x: hips[12]!, y: hips[13]!, z: hips[14]! };
    };
    // a third of a metre beside the block, her back to it (Sammy beside the pine's root in round 22's C2·S5)
    const sat = stagedWith({
      pieces: [block],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 270, pose: 'sit' },
          [PIP]: { x: -2.5, z: 1, facingDeg: 90 },
        },
      },
    });
    const a = sat.shots.get(SHOT_A)!;
    const mira = actorOf(sat.doc, MIRA).id;
    const end = seated(sat.doc, mira, a.frame_end);
    // over the block (rideo x 0.2 to 0.7 is editor x), resting on its top (0.4 m)
    expect(end.x).toBeGreaterThan(0.2);
    expect(end.x).toBeLessThan(0.7);
    expect(end.z).toBeGreaterThan(0.4);
    expect(end.z).toBeLessThan(0.65);
    expect(sat.report.warnings.filter((w) => /sits on nothing/.test(w))).toEqual([]);
    // the block's top under her hips is her seat, not a top through her (stand.ts BodySeat; round 23: Sammy
    // seated on the pine's root "stands inside" it)
    expect(new DeskScene(sat.doc).seat(mira, a.frame_end)).not.toBeNull();
    expect(checkShots(sat.doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
    // standing first, sitting down at 1 s: on her mark until then, on the block after
    const down = stagedWith({
      pieces: [block],
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 270, beats: [{ atSec: 1, pose: 'sit' }] },
          [PIP]: { x: -2.5, z: 1, facingDeg: 90 },
        },
      },
    });
    const b = down.shots.get(SHOT_A)!;
    const m2 = actorOf(down.doc, MIRA).id;
    expect(Math.abs(seated(down.doc, m2, b.frame_start + 12).x)).toBeLessThan(0.05);
    expect(seated(down.doc, m2, b.frame_end).x).toBeGreaterThan(0.2);
    // standing, she has no seat; seated, the block is hers
    expect(new DeskScene(down.doc).seat(m2, b.frame_start + 12)).toBeNull();
    expect(checkShots(down.doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
    // nothing to sit on near her: a warning
    const none = stagedWith({
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 270, pose: 'sit' },
          [PIP]: { x: -2.5, z: 1, facingDeg: 90 },
        },
      },
    });
    expect(none.report.warnings.some((w) => /^Mira sits on nothing in /.test(w))).toBe(true);
  });

  it('turns one who sits a seat away from a root onto it, its feet clear, and stands it up over its feet', () => {
    // the hiking film's round 25, C2·S4–S6: Sammy two-thirds of a metre in front of the pine's root ("the seat
    // reads as air"), the one offering him a hand facing where he sat
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    const pieces = [
      piece('pine', {
        label: 'trail pine',
        model: 'tall_pine',
        x: 2,
        z: 0.35,
        width: 0.6,
        depth: 0.6,
        height: 5.5,
      }),
      piece('root', {
        label: 'pine root',
        model: 'tree_root',
        x: 2,
        z: 0.35,
        width: 1.6,
        depth: 0.5,
        height: 0.45,
        rotationDeg: 180,
      }),
    ];
    const sitter = { x: 1.85, z: 1, facingDeg: 270, pose: 'sit' as const };
    const helper = { x: 1.3, z: 1.2, facingDeg: 90, pose: 'offer_hand' as const };
    const { doc, report, shots } = stagedWith(
      {
        pieces,
        shots: {
          [SHOT_A]: {
            [MIRA]: { ...sitter, beats: [{ atSec: 2.2, pose: 'stand' }] },
            // turning on the last half second the way the trail runs, which is the way Mira had sat
            [PIP]: { ...helper, beats: [{ atSec: 2.6, facingDeg: 90 }] },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const pip = actorOf(doc, PIP).id;
    expect(report.warnings.filter((w) => /sits on nothing/.test(w))).toEqual([]);
    const scene = new DeskScene(doc);
    const bone = (id: string, name: string, frame: number) => {
      const m = new FrameState(doc, frame).boneMatrix(id, name)!.matrix;
      return [m[12]!, m[13]!, m[14]!] as const;
    };
    // what of the root stands over a point between two heights
    const rootOver = (x: number, y: number, high: number, low: number) => {
      const rays = scene.solidRays(a.frame_start);
      const root = pieceOf(doc, 'root').id;
      return rays.rc
        .castAll([x, y, high], [0, 0, -1], high - low, 8, {
          skip: (t) => rays.owners.get(t.id)?.owner !== root,
        })
        .some((h) => h.front && h.normal[2] >= 0.3);
    };
    // seated a second in: on the root's top, its feet on the ground beside it, not under it
    const mid = a.frame_start + 24;
    const hips = bone(mira, 'hips', mid);
    expect(rootOver(hips[0], hips[1], hips[2], 0)).toBe(true);
    expect(scene.seat(mira, mid)).not.toBeNull();
    const feet = ['foot.L', 'foot.R', 'toe.L', 'toe.R'].map((n) => bone(mira, n, mid));
    for (const f of feet) expect(rootOver(f[0], f[1], hips[2], f[2] + 0.05)).toBe(false);
    // the hand held out to her held out to where she sits (in front of him, within 60°)
    const toHer = Math.atan2(hips[1] - bone(pip, 'hips', mid)[1], hips[0] - bone(pip, 'hips', mid)[0]);
    const pipFacing = scene.subject(pip, mid)!.facing;
    const off = Math.atan2(
      Math.sin(toHer - Math.atan2(pipFacing[1], pipFacing[0])),
      Math.cos(toHer - Math.atan2(pipFacing[1], pipFacing[0])),
    );
    expect(Math.abs(off)).toBeLessThan(Math.PI / 6);
    // risen by the shot's end: over where her feet were, on the ground, in nothing
    const up = scene.subject(mira, a.frame_end)!;
    const sole = [feet.reduce((t, f) => t + f[0], 0) / 4, feet.reduce((t, f) => t + f[1], 0) / 4];
    expect(Math.hypot(up.feet[0] - sole[0], up.feet[1] - sole[1])).toBeLessThan(0.12);
    expect(up.feet[2]).toBeLessThan(0.02);
    expect(checkShots(doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
    // Pip's own turn at the end is Pip's: facing up the trail, not turned to where Mira stood up (round 26's C2·S6)
    const ends = scene.subject(pip, a.frame_end)!.facing;
    expect(Math.abs(Math.atan2(ends[1], ends[0]))).toBeLessThan(Math.PI / 36);
    // seated on into the next shot from the same mark: on the same seat all through it, not moved off it twice
    const on = stagedWith(
      { pieces, shots: { [SHOT_A]: { [MIRA]: sitter, [PIP]: helper }, [SHOT_B]: { [MIRA]: sitter } } },
      brief,
    );
    const sat = actorOf(on.doc, MIRA).id;
    const hipsAt = (frame: number) => {
      const m = new FrameState(on.doc, frame).boneMatrix(sat, 'hips')!.matrix;
      return [m[12]!, m[13]!] as const;
    };
    const a2 = on.shots.get(SHOT_A)!;
    const b2 = on.shots.get(SHOT_B)!;
    const seatA = hipsAt(a2.frame_end);
    for (const f of [b2.frame_start, Math.round((b2.frame_start + b2.frame_end) / 2), b2.frame_end]) {
      const h = hipsAt(f);
      expect(Math.hypot(h[0] - seatA[0], h[1] - seatA[1])).toBeLessThan(0.03);
    }
    expect(on.report.warnings.filter((w) => /sits on nothing/.test(w))).toEqual([]);
  });

  it('steps one holding a hand out to one seated in, to a clasp with the elbows bent, short of where it stands up', () => {
    // the hiking film's round 37, C2·S5 and S6: Sammy seated on the pine's root 0.55 m behind his mark, Rosie left on
    // hers, "Hand-up played as two straight arms across a wide gap"
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    const pieces = [
      piece('pine', {
        label: 'trail pine',
        model: 'tall_pine',
        x: 2,
        z: 0.35,
        width: 0.6,
        depth: 0.6,
        height: 5.5,
      }),
      piece('root', {
        label: 'pine root',
        model: 'tree_root',
        x: 2,
        z: 0.35,
        width: 1.6,
        depth: 0.5,
        height: 0.45,
        rotationDeg: 180,
      }),
    ];
    const sitter = { x: 1.85, z: 1, facingDeg: 270, pose: 'sit' as const };
    const helper = { x: 1.3, z: 1.2, facingDeg: 90, pose: 'offer_hand' as const };
    const clasp = (rises: boolean) => {
      const { doc, report, shots } = stagedWith(
        {
          pieces,
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                ...sitter,
                beats: [
                  { atSec: 0.5, pose: 'reach' },
                  ...(rises ? [{ atSec: 1.6, pose: 'stand' as const }] : []),
                ],
              },
              [PIP]: helper,
            },
          },
        },
        brief,
      );
      const a = shots.get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const apart = (frame: number) => {
        const m = scene.subject(actorOf(doc, MIRA).id, frame)!.chest;
        const p = scene.subject(actorOf(doc, PIP).id, frame)!.chest;
        return Math.hypot(m[0] - p[0], m[1] - p[1]);
      };
      return {
        seated: apart(a.frame_start + 30),
        end: apart(a.frame_end),
        apart: report.warnings.filter((w) => /hands in .* stay .* apart/.test(w)),
        inside: checkShots(doc).issues.filter((i) => i.code === 'stands_inside'),
      };
    };
    // their mean height 1.24 m (Mira's 1.28, Pip's 1.2): stepped in until his chest is 0.5 m from where she stands up,
    // over her feet; seated, her chest 0.7 m from his, 0.84 before
    const held = clasp(false);
    expect(held.seated).toBeLessThan(0.75);
    expect(held.apart).toEqual([]);
    expect(held.inside).toEqual([]);
    // helped up, she stands over her feet that far from him, 0.63 before: hands held close, the bodies apart
    const up = clasp(true);
    expect(up.end).toBeGreaterThan(0.4 * 1.24 - 0.03);
    expect(up.end).toBeLessThan(0.56);
    expect(up.inside).toEqual([]);
  });

  it('stands one helped up from a seat kept from the shot before no nearer the helper than a clasp with bent elbows', () => {
    // round 41's blocking restaged, C2·S6: Sammy seated on the root from C2·S5, Rosie crouched with her paw out, both up
    // at 1.4 s: he stood over his feet as they lay later in the shot than her step in measured them, 0.23 m from her,
    // their bodies merged
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    brief.shots[1]!.castIds = [MIRA, PIP];
    const pieces = [
      piece('pine', {
        label: 'trail pine',
        model: 'tall_pine',
        x: 2.2,
        z: 0.75,
        width: 0.6,
        depth: 0.6,
        height: 5.5,
      }),
      piece('root', {
        label: 'pine root',
        model: 'tree_root',
        x: 2.2,
        z: 0.75,
        width: 1.6,
        depth: 0.4,
        height: 0.45,
        rotationDeg: 180,
      }),
    ];
    const { doc, shots } = stagedWith(
      {
        pieces,
        shots: {
          [SHOT_A]: {
            [MIRA]: {
              x: 1.6,
              z: 1,
              facingDeg: -67.62,
              pose: 'sit',
              beats: [{ atSec: 0.65, faceTo: PIP, lookAt: PIP, pose: 'reach' }],
            },
            [PIP]: {
              x: 1.09,
              z: 1.21,
              facingDeg: 112.38,
              pose: 'crouch',
              beats: [{ atSec: 0.3, faceTo: MIRA, lookAt: MIRA, pose: 'offer_hand' }],
            },
          },
          [SHOT_B]: {
            [MIRA]: {
              x: 1.6,
              z: 1,
              facingDeg: -67.62,
              pose: 'reach',
              beats: [{ atSec: 1.2, faceTo: PIP, lookAt: PIP, pose: 'stand' }],
            },
            [PIP]: {
              x: 1.09,
              z: 1.21,
              facingDeg: 112.38,
              pose: 'offer_hand',
              beats: [{ atSec: 1.2, faceTo: MIRA, lookAt: MIRA, pose: 'stand' }],
            },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const scene = new DeskScene(doc);
    const [mira, pip] = [actorOf(doc, MIRA).id, actorOf(doc, PIP).id];
    // seated at the cut as the shot before left her, standing by its end
    expect(scene.subject(mira, b.frame_start)!.chest[2]).toBeLessThan(
      scene.subject(mira, b.frame_end)!.chest[2] - 0.15,
    );
    // their chests at least 40 % of their mean height (1.24 m) apart once she is up, both in nothing
    const m = scene.subject(mira, b.frame_end)!.chest;
    const q = scene.subject(pip, b.frame_end)!.chest;
    expect(Math.hypot(m[0] - q[0], m[1] - q[1])).toBeGreaterThan(0.4 * 1.24 - 0.03);
    expect(checkShots(doc).issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
  });

  it('stands one seated on into a shot up over its feet there, though a later turn keys its mark', () => {
    // round 31, C2·S6: Sammy seated on the pine's root from C2·S5, standing up at 1.2 s and turning on the last
    // second; his rise, measured from where his seat and the turn's keys met, was added to the mark the turn's keys
    // held, and stood him 0.33 m past his feet toward Rosie: "he steps frame-left rather than rising vertically"
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    const pieces = [
      piece('pine', {
        label: 'trail pine',
        model: 'tall_pine',
        x: 2,
        z: 0.35,
        width: 0.6,
        depth: 0.6,
        height: 5.5,
      }),
      piece('root', {
        label: 'pine root',
        model: 'tree_root',
        x: 2,
        z: 0.35,
        width: 1.6,
        depth: 0.5,
        height: 0.45,
        rotationDeg: 180,
      }),
    ];
    const sitter = { x: 1.85, z: 1, facingDeg: 270, pose: 'sit' as const };
    const { doc, shots } = stagedWith(
      {
        pieces,
        shots: {
          [SHOT_A]: { [MIRA]: sitter, [PIP]: { x: 1.3, z: 1.2, facingDeg: 90, pose: 'offer_hand' } },
          [SHOT_B]: {
            [MIRA]: {
              ...sitter,
              beats: [
                { atSec: 1, pose: 'stand' },
                { atSec: 2, facingDeg: 90 },
              ],
            },
          },
        },
      },
      brief,
    );
    const b = shots.get(SHOT_B)!;
    const mira = actorOf(doc, MIRA).id;
    // seated on from shot A, its feet on the ground beside the root
    const seated = b.frame_start + 6;
    const feet = ['foot.L', 'foot.R', 'toe.L', 'toe.R'].map((n) => {
      const m = new FrameState(doc, seated).boneMatrix(mira, n)!.matrix;
      return [m[12]!, m[13]!] as const;
    });
    const sole = [feet.reduce((t, f) => t + f[0], 0) / 4, feet.reduce((t, f) => t + f[1], 0) / 4];
    expect(new DeskScene(doc).seat(mira, seated)).not.toBeNull();
    // risen over them, and still there once turned up the trail
    for (const f of [b.frame_start + 40, b.frame_end]) {
      const up = new DeskScene(doc).subject(mira, f)!;
      expect(
        Math.hypot(up.feet[0] - sole[0], up.feet[1] - sole[1]),
        `frame ${f - b.frame_start}`,
      ).toBeLessThan(0.15);
    }
  });

  it('stands one up over its feet from a seat its mark is on, not in the seat', () => {
    // round 36, C2·S6: Sammy's mark on the pine's root, seated there and standing up at 1.4 s: stood up at the mark,
    // "his standing shins and boots occupy the same space as the diagonal root"
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    const { doc, shots, report } = stagedWith(
      {
        pieces: [
          piece('pine', {
            label: 'trail pine',
            model: 'tall_pine',
            x: 2.4,
            z: 0.75,
            width: 0.6,
            depth: 0.6,
            height: 5.5,
          }),
          piece('root', {
            label: 'pine root',
            model: 'tree_root',
            x: 2.4,
            z: 0.75,
            width: 1.6,
            depth: 0.4,
            height: 0.45,
            rotationDeg: -90,
          }),
        ],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: 2.25, z: 1.2, facingDeg: -90, pose: 'sit', beats: [{ atSec: 1.4, pose: 'stand' }] },
            [PIP]: { x: 1.65, z: 1.2, facingDeg: 90 },
          },
        },
      },
      brief,
    );
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    expect(new DeskScene(doc).seat(mira, a.frame_start + 6)).not.toBeNull();
    // standing, in front of the root (its near face 0.2 m from its middle, at rideo x 2.2), not in it
    const up = new DeskScene(doc).subject(mira, a.frame_end - 1)!;
    expect(up.feet[0]).toBeLessThan(2.2);
    expect(report.issues.filter((i) => i.code === 'stands_inside')).toEqual([]);
  });

  it("takes legs out of a root's ridge: a hug swung round its trunk, a stand moved off it", () => {
    // the hiking film's round 25, C2·S2: Sammy hugging the pine on its root's ridge, "his boots are buried in the
    // root", the root crossing his hips and thighs
    const pieces = [
      piece('pine', {
        label: 'trail pine',
        model: 'tall_pine',
        x: 2,
        z: 0.35,
        width: 0.6,
        depth: 0.6,
        height: 5.5,
      }),
      piece('root', {
        label: 'pine root',
        model: 'tree_root',
        x: 2,
        z: 0.35,
        width: 1.6,
        depth: 0.5,
        height: 0.45,
        rotationDeg: 180,
      }),
    ];
    /** Whether actor `id`'s legs (hip to knee to ankle to toe, each side) cross the root at `frame`. */
    const inRoot = (doc: SceneDoc, id: string, frame: number) => {
      const scene = new DeskScene(doc);
      const fs = new FrameState(doc, frame);
      const rays = scene.solidRays(frame);
      const root = pieceOf(doc, 'root').id;
      const at = (n: string) => {
        const m = fs.boneMatrix(id, n)!.matrix;
        return [m[12]!, m[13]!, m[14]!] as [number, number, number];
      };
      return (['L', 'R'] as const).some((side) => {
        const pts = ['thigh', 'shin', 'foot', 'toe'].map((n) => at(`${n}.${side}`));
        return pts.slice(1).some((b, i) => {
          const a = pts[i]!;
          const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as [number, number, number];
          const len = Math.hypot(...d);
          return rays.rc
            .castAll(a, [d[0] / len, d[1] / len, d[2] / len], len, 4, {
              skip: (t) => rays.owners.get(t.id)?.owner !== root,
            })
            .some((h) => h.point[2] > 0.03);
        });
      });
    };
    const hug = stagedWith({
      pieces,
      shots: { [SHOT_A]: { [MIRA]: { x: 1.4, z: 0.35, facingDeg: 90, pose: 'hug' } } },
    });
    const a = hug.shots.get(SHOT_A)!;
    const mira = actorOf(hug.doc, MIRA).id;
    const mid = Math.round((a.frame_start + a.frame_end) / 2);
    expect(inRoot(hug.doc, mira, mid)).toBe(false);
    // still at the trunk, facing it: its chest within a body's depth or so of the bark (the trunk 0.16 m round)
    const sub = new DeskScene(hug.doc).subject(mira, mid)!;
    const trunk = pieceOf(hug.doc, 'pine');
    const box = new DeskScene(hug.doc).bounds(trunk.id, mid);
    const axis = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2];
    const to = [axis[0]! - sub.chest[0], axis[1]! - sub.chest[1]];
    const far = Math.hypot(to[0]!, to[1]!);
    expect(far).toBeLessThan(0.45);
    expect((to[0]! * sub.facing[0] + to[1]! * sub.facing[1]) / far).toBeGreaterThan(0.9);
    expect(hug.report.warnings.filter((w) => /hugs nothing|legs are in/.test(w))).toEqual([]);
    // a trip with its legs in the trunk's foot: no swing round the trunk clears them, so it steps back off it
    const pine = pieces.slice(0, 1);
    const close = stagedWith({
      pieces: pine,
      shots: {
        [SHOT_A]: {
          [MIRA]: {
            x: 1.7,
            z: 0.35,
            facingDeg: 90,
            beats: [{ atSec: 0.5, lookAt: 'pine', pose: 'stumble' }],
          },
        },
      },
    });
    const c = close.shots.get(SHOT_A)!;
    const m3 = actorOf(close.doc, MIRA).id;
    expect(close.report.warnings.filter((w) => /legs are in/.test(w))).toEqual([]);
    const cMid = Math.round((c.frame_start + c.frame_end) / 2);
    const legsIn = (doc: SceneDoc, id: string, frame: number, label: string) => {
      const scene = new DeskScene(doc);
      const fs = new FrameState(doc, frame);
      const rays = scene.solidRays(frame);
      const owner = pieceOf(doc, label).id;
      const at = (n: string) => {
        const m = fs.boneMatrix(id, n)!.matrix;
        return [m[12]!, m[13]!, m[14]!] as [number, number, number];
      };
      return (['L', 'R'] as const).some((side) => {
        const pts = ['thigh', 'shin', 'foot', 'toe'].map((n) => at(`${n}.${side}`));
        return pts.slice(1).some((b, i) => {
          const a = pts[i]!;
          const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as [number, number, number];
          const len = Math.hypot(...d);
          return rays.rc
            .castAll(a, [d[0] / len, d[1] / len, d[2] / len], len, 4, {
              skip: (t) => rays.owners.get(t.id)?.owner !== owner,
            })
            .some((h) => h.point[2] > 0.03);
        });
      });
    };
    expect(legsIn(close.doc, m3, cMid, 'pine')).toBe(false);
    // standing on the ridge with nothing to hold: moved off it, half a metre at most
    const stand = stagedWith({ pieces, shots: { [SHOT_A]: { [MIRA]: { x: 1, z: 0.35, facingDeg: 0 } } } });
    const s = stand.shots.get(SHOT_A)!;
    const m2 = actorOf(stand.doc, MIRA).id;
    const sMid = Math.round((s.frame_start + s.frame_end) / 2);
    expect(inRoot(stand.doc, m2, sMid)).toBe(false);
    const feet = new DeskScene(stand.doc).subject(m2, sMid)!.feet;
    expect(Math.hypot(feet[0] - 1, feet[1] + 0.35)).toBeLessThan(0.55);
  });

  it('keeps the trailing boot of a trip leant in from its feet on the ground', () => {
    // the hiking film's round 55, C2·S1 and S2: Sammy leant 15° in from his feet to the pine, his trailing boot lifted
    // with it, "both legs hang in the air behind him, boots clear of the dirt"
    const { doc, shots } = stagedWith({
      pieces: [
        piece('pine', {
          label: 'trail pine',
          model: 'tall_pine',
          x: 1.8,
          z: -0.3,
          width: 0.6,
          depth: 0.6,
          height: 5.5,
        }),
        piece('root', {
          label: 'pine root',
          model: 'tree_root',
          x: 1.8,
          z: -0.3,
          width: 1.6,
          depth: 0.26,
          height: 0.45,
          rotationDeg: 180,
        }),
      ],
      shots: {
        [SHOT_A]: {
          [MIRA]: {
            x: -0.3,
            z: -0.3,
            facingDeg: 90,
            pose: 'walk',
            toX: 1,
            toZ: -0.3,
            arriveSec: 1.6,
            beats: [{ atSec: 1.6, faceTo: 'pine', lookAt: 'pine', pose: 'stumble' }],
          },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const end = a.frame_end - 1;
    // leant in from her feet
    expect(channel(doc, mira, 'rotation_euler', 0, end)).toBeGreaterThan(0.1);
    // the tip of each boot on the ground (a few centimetres at most)
    const fs = new FrameState(doc, end);
    for (const side of ['L', 'R'] as const) {
      const toe = fs.boneMatrix(mira, `toe.${side}`)!;
      const m = toe.matrix;
      expect(m[14]! + m[6]! * toe.length, side).toBeLessThan(0.04);
    }
  });

  it('takes a narrow root from between the legs of one tripping into its trunk', () => {
    // the hiking film's round 55, C2·S1 and S2: a root a hand wide ran along Sammy's walk to the pine he tripped into,
    // between his legs to over his knees, "the root passes under Sammy's hips and both legs hang in the air behind
    // him": neither leg crosses it, the line between the knees and the one between the ankles do
    const pieces = [
      piece('pine', {
        label: 'trail pine',
        model: 'tall_pine',
        x: 1.8,
        z: -0.3,
        width: 0.6,
        depth: 0.6,
        height: 5.5,
      }),
      piece('root', {
        label: 'pine root',
        model: 'tree_root',
        x: 1.8,
        z: -0.3,
        width: 1.6,
        depth: 0.26,
        height: 0.45,
        rotationDeg: 180,
      }),
    ];
    const { doc, report, shots } = stagedWith({
      pieces,
      shots: {
        [SHOT_A]: {
          [MIRA]: {
            x: -0.3,
            z: -0.3,
            facingDeg: 90,
            pose: 'walk',
            toX: 1,
            toZ: -0.3,
            arriveSec: 1.6,
            beats: [{ atSec: 1.6, faceTo: 'pine', lookAt: 'pine', pose: 'stumble' }],
          },
        },
      },
    });
    const a = shots.get(SHOT_A)!;
    const mira = actorOf(doc, MIRA).id;
    const root = pieceOf(doc, 'root').id;
    /** Whether the root crosses the line between the knees, or the ankles, at `frame` (or a leg itself). */
    const straddles = (frame: number) => {
      const fs = new FrameState(doc, frame);
      const rays = new DeskScene(doc).solidRays(frame);
      const at = (n: string) => {
        const m = fs.boneMatrix(mira, n)!.matrix;
        return [m[12]!, m[13]!, m[14]!] as [number, number, number];
      };
      const crosses = (p: [number, number, number], q: [number, number, number]) => {
        const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]] as [number, number, number];
        const len = Math.hypot(...d);
        return rays.rc
          .castAll(p, [d[0] / len, d[1] / len, d[2] / len], len, 4, {
            skip: (t) => rays.owners.get(t.id)?.owner !== root,
          })
          .some((h) => h.point[2] > 0.03);
      };
      const legs = (['L', 'R'] as const).map((side) =>
        ['thigh', 'shin', 'foot', 'toe'].map((n) => at(`${n}.${side}`)),
      );
      return (
        crosses(legs[0]![1]!, legs[1]![1]!) ||
        crosses(legs[0]![2]!, legs[1]![2]!) ||
        legs.some((pts) => pts.slice(1).some((q, i) => crosses(pts[i]!, q)))
      );
    };
    for (const f of [Math.round((a.frame_start + a.frame_end) / 2), a.frame_end - 1])
      expect(straddles(f)).toBe(false);
    expect(report.warnings.filter((w) => /legs are in/.test(w))).toEqual([]);
    // still at the trunk: its chest within an arm's reach of the bark (the trunk 0.16 m round)
    const end = new DeskScene(doc).subject(mira, a.frame_end - 1)!;
    const trunk = new DeskScene(doc).bounds(pieceOf(doc, 'pine').id, a.frame_end - 1);
    const axis = [(trunk.min[0] + trunk.max[0]) / 2, (trunk.min[1] + trunk.max[1]) / 2];
    expect(Math.hypot(axis[0]! - end.chest[0], axis[1]! - end.chest[1])).toBeLessThan(0.75);
  });
});
