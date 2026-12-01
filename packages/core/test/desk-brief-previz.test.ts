import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SceneDoc, fcurveKey } from '../src/doc/scene-doc';
import type { ObjectData } from '../src/doc/types';
import { evaluateFCurve } from '../src/anim/fcurve';
import { FrameState } from '../src/eval/frame-state';
import { DeskScene } from '../src/desk/layout';
import { DESK_PROPS } from '../src/desk/props';
import { RIDEO_PROPS } from '../src/desk/rideo/import';
import { checkShots } from '../src/desk/checks';
import { standTop } from '../src/desk/stand';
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
import { hostShots } from '../src/desk/brief/stage';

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

  it('refuses beats past their shot, aimed at nobody or at themselves, turns in a walk, and empty beats', () => {
    const beat = (b: object, mark: object = {}) => ({
      shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, ...mark, beats: [b] } } },
    });
    // shot A lasts 3 s
    expect(refusal(beat({ atSec: 3, pose: 'wave' }))).toMatch(/beats\.0\.atSec: at 3 s, past the shot's 3 s/);
    expect(refusal(beat({ atSec: 1, lookAt: 'nobody' }))).toMatch(
      /'nobody' is no other cast member and no set piece/,
    );
    expect(refusal(beat({ atSec: 1, faceTo: MIRA }))).toMatch(/is no other cast member and no set piece/);
    // a walk faces its path: a walker looks, it does not turn
    const walk = { toX: 2, toZ: 0 };
    expect(refusal(beat({ atSec: 1, facingDeg: 90 }, walk))).toMatch(
      /walks in the shot: its walk faces its path/,
    );
    expect(refusal(beat({ atSec: 1, faceTo: PIP }, walk))).toMatch(/walks in the shot/);
    expect(refusal(beat({ atSec: 1, lookAt: PIP }, walk))).toBeNull();
    // a beat gives a pose, a turn or a look; a turn is a heading or a target
    expect(BriefBeatSchema.safeParse({ atSec: 1 }).success).toBe(false);
    expect(BriefBeatSchema.safeParse({ atSec: 1, facingDeg: 90, faceTo: PIP }).success).toBe(false);
    const many = Array.from({ length: BRIEF_BLOCKING_LIMITS.beats + 1 }, (_, i) => ({
      atSec: i * 0.1,
      pose: 'wave',
    }));
    expect(refusal({ shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, beats: many } } } })).toMatch(/beats/);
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
    // she faces right until 1 s, then turns toward the pine (rideo (3, −3) from (−1, 0))
    expect(facing(doc, mira, at(0.5))).toBeCloseTo(90, 0);
    // rideo's heading of (dx, dz): 0 toward the audience (+z), 90 to the right (+x)
    const toPine = (Math.atan2(3 - -1, -3 - 0) * 180) / Math.PI;
    expect(Math.abs(facing(doc, mira, at(1.6)) - ((toPine + 360) % 360))).toBeLessThan(3);
    // her head tracks the pine from 1 s, and ahead again from 2 s
    const look = (frame: number) => {
      const bones = new FrameState(doc, frame).get<ObjectData>('object', mira)!.pose.bones;
      const c = bones.head.constraints?.find(
        (x) => x.type === 'DAMPED_TRACK' && x.target === pieceOf(doc, 'pine').id,
      );
      return c?.influence ?? 0;
    };
    expect(look(at(0.5))).toBe(0);
    expect(look(at(1.6))).toBeCloseTo(1, 5);
    expect(look(at(2.6))).toBeCloseTo(0, 5);
    // and she crouches from 2 s
    const head = (frame: number) => new DeskScene(doc).subject(mira, frame)!.head[2];
    expect(head(at(2.6))).toBeLessThan(head(at(1.6)) - 0.2);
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
  });

  it('reports an actor sunk into a deck or standing in a rock, not one stood on a low block', () => {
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
    // Pip and then Mira stand on the block; Mira's mark in the rock leaves her in it
    expect(channel(doc, actorOf(doc, PIP).id, 'location', 2, a.frame_start)).toBeCloseTo(0.5, 5);
    expect(channel(doc, actorOf(doc, MIRA).id, 'location', 2, a.frame_start)).toBe(0);
    const inside = checkShots(doc).issues.filter((i) => i.code === 'stands_inside');
    expect(inside.map((i) => [i.shot, i.severity])).toEqual([[a.id, 'error']]);
    expect(inside[0].message).toMatch(/^Mira stands inside tall rock in shot /);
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
