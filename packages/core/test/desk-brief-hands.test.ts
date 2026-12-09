import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import { FrameState } from '../src/eval/frame-state';
import { parseBriefBlocking, stageBrief, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import { quietHands } from '../src/desk/brief/hands';
import { handWorld } from '../src/desk/brief/reach';
import { hostShots } from '../src/desk/brief/stage';
import { DESK_PROPS } from '../src/desk/props';
import { DeskScene } from '../src/desk/layout';

/*
 * A host's shot whose words keep the hands down talks with them down (hands.ts): its `talk` left out, so the
 * forearm a talk raises stays at the side (the hiking film's round 23: Sammy, his paws to hang still, "grips the
 * rail post" with his talking hand); one whose words raise its point points up (`point_up`), and one whose words lift
 * only its forearm gestures with it (`talk`: round 33's C1·S6, "only her forearm lifting", staged a straight-arm reach).
 */

const FIXTURES = new URL('./fixtures/desk-embed/', import.meta.url);
const openScene = (): SceneBrief =>
  structuredClone(JSON.parse(readFileSync(new URL('open.json', FIXTURES), 'utf8')).scene);
const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
/** Shot A: 3 s, Mira and Pip (a wide); shot B: 2.5 s, Mira alone. */
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';
const STILL = 'She speaks, both arms hanging low and motionless at her sides.';

const talking: BriefBlockingInput = {
  shots: {
    [SHOT_A]: {
      [MIRA]: {
        x: -1,
        z: 0,
        facingDeg: 0,
        pose: 'talk',
        beats: [
          { atSec: 1, pose: 'talk', lookAt: PIP },
          { atSec: 2, pose: 'talk' },
          { atSec: 2.5, pose: 'stand' },
        ],
      },
      [PIP]: { x: 1, z: 0, facingDeg: 0 },
    },
    [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 0, beats: [{ atSec: 1, pose: 'talk' }] } },
  },
};

describe("a host's shot whose words say what its hands do", () => {
  it('talks without the gesture: a talking mark stands, a talk beat keeps only its look', () => {
    const brief = openScene();
    brief.shots[0]!.action = STILL;
    const b = quietHands(parseBriefBlocking(talking, brief), brief);
    const mira = b.shots[SHOT_A]![MIRA]!;
    expect(mira.pose).toBe('stand');
    expect(mira.beats).toEqual([
      { atSec: 1, lookAt: PIP },
      { atSec: 2.5, pose: 'stand' },
    ]);
    // a shot whose words say nothing of the hands talks as it was blocked
    expect(b.shots[SHOT_B]![MIRA]!.beats).toEqual([{ atSec: 1, pose: 'talk' }]);
    // nor does a blocking without such words change
    const plain = parseBriefBlocking(talking, openScene());
    expect(quietHands(plain, openScene())).toBe(plain);
  });

  it('points up where its words raise the point: a point_up, the mark and its beats', () => {
    const brief = openScene();
    brief.shots[0]!.action = 'Mira raises her arm into a rising diagonal above the shoulder line.';
    const b = quietHands(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'point', beats: [{ atSec: 1, pose: 'point' }] },
              [PIP]: { x: 1, z: 0, facingDeg: 0, beats: [{ atSec: 1, pose: 'wave' }] },
            },
            [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 0, pose: 'point' } },
          },
        },
        brief,
      ),
      brief,
    );
    expect(b.shots[SHOT_A]![MIRA]!.pose).toBe('point_up');
    expect(b.shots[SHOT_A]![MIRA]!.beats).toEqual([{ atSec: 1, pose: 'point_up' }]);
    expect(b.shots[SHOT_A]![PIP]!.beats).toEqual([{ atSec: 1, pose: 'wave' }]);
    // a shot whose words do not raise it points level
    expect(b.shots[SHOT_B]![MIRA]!.pose).toBe('point');
  });

  it('gestures with the forearm where its words lift only that: a talk, for the one they name', () => {
    const brief = openScene();
    brief.shots[0]!.action = 'Pip watches. Mira calls out, her right elbow pinned to her ribs, palm up.';
    const b = quietHands(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: -1,
                z: 0,
                facingDeg: 90,
                beats: [
                  { atSec: 1, pose: 'talk' },
                  { atSec: 1.2, pose: 'reach' },
                ],
              },
              [PIP]: { x: 1, z: 0, facingDeg: 270, pose: 'reach' },
            },
            [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 0, pose: 'reach' } },
          },
        },
        brief,
      ),
      brief,
    );
    expect(b.shots[SHOT_A]![MIRA]!.beats).toEqual([
      { atSec: 1, pose: 'talk' },
      { atSec: 1.2, pose: 'talk' },
    ]);
    // the other one's reach, and a shot whose words do not, reach
    expect(b.shots[SHOT_A]![PIP]!.pose).toBe('reach');
    expect(b.shots[SHOT_B]![MIRA]!.pose).toBe('reach');
  });

  it('gestures with the forearm a hand held out to nobody, and keeps one held out to another', () => {
    // round 34, C1·S6: "her right elbow stays pinned to her ribs and ONLY her forearm lifts", Rosie alone, blocked
    // holding a hand out (offer_hand): "a straight forward reach"
    const brief = openScene();
    brief.shots[0]!.action = 'Mira holds her hand out, elbow pinned to her ribs, palm up.';
    brief.shots[1]!.action = 'Mira calls after him, elbow pinned to her ribs, palm up.';
    const b = quietHands(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'offer_hand' },
              [PIP]: { x: 0, z: 0, facingDeg: 270, pose: 'reach' },
            },
            [SHOT_B]: { [MIRA]: { x: -1, z: 0, facingDeg: 90, beats: [{ atSec: 1, pose: 'offer_hand' }] } },
          },
        },
        brief,
      ),
      brief,
    );
    // to Pip, who takes it: held out
    expect(b.shots[SHOT_A]![MIRA]!.pose).toBe('offer_hand');
    // alone: a gesture
    expect(b.shots[SHOT_B]![MIRA]!.beats).toEqual([{ atSec: 1, pose: 'talk' }]);
    // to Pip, its words keeping it clear of him: nobody takes it, a gesture (round 70's C3·S8, "her near elbow softly
    // bent and her open palm offered low at hip height toward him, a head-width clear of his silhouette")
    brief.shots[0]!.action =
      'Mira, her near elbow softly bent, her open palm offered low toward him, a head-width clear of his silhouette.';
    const clear = quietHands(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'offer_hand' },
              [PIP]: { x: 0, z: 0, facingDeg: 270 },
            },
          },
        },
        brief,
      ),
      brief,
    );
    expect(clear.shots[SHOT_A]![MIRA]!.pose).toBe('talk');
  });

  it('is staged with the raised point above the shoulder', () => {
    /** Mira's highest hand over her eyes at the end of shot A, staged with the action `action`. */
    const handOverEyes = (action: string) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      const doc = SceneDoc.create({ empty: true });
      stageBrief(doc, brief, {
        blocking: {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'point' },
              [PIP]: { x: 1, z: 0, facingDeg: 0 },
            },
          },
        },
      });
      const a = hostShots(doc, brief.id).get(SHOT_A)!;
      const actor = doc
        .listObjects()
        .find(
          (o) =>
            o.custom_props?.[DESK_PROPS.characterId] === MIRA &&
            o.custom_props?.[DESK_PROPS.role] === 'actor',
        )!;
      const frame = a.frame_end - 1;
      const hands = (['L', 'R'] as const).map((side) => handWorld(doc, actor.id, side, frame)![2]);
      const eyes = new DeskScene(doc).subject(actor.id, frame)!.eyes[2];
      return Math.max(...hands) - eyes;
    };
    const level = handOverEyes('Mira points at the kite.');
    const up = handOverEyes('Mira points up at the kite, her arm rising above her head.');
    // a level point holds the hand below the eyes; a raised one lifts it well above them
    expect(level).toBeLessThan(0);
    expect(up - level).toBeGreaterThan(0.15);
  });

  it('is staged with the talking hand at the side', () => {
    /** Mira's right hand's height over her feet halfway through shot A, staged with the action `action`. */
    const handHeight = (action: string) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      // Pip a child, a person (the fixture's Pip is a dog)
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      const doc = SceneDoc.create({ empty: true });
      stageBrief(doc, brief, { blocking: talking });
      const a = hostShots(doc, brief.id).get(SHOT_A)!;
      const actor = doc
        .listObjects()
        .find(
          (o) =>
            o.custom_props?.[DESK_PROPS.characterId] === MIRA &&
            o.custom_props?.[DESK_PROPS.role] === 'actor',
        )!;
      const frame = a.frame_start + Math.round(1.5 * 24);
      const hands = (['L', 'R'] as const).map((side) => handWorld(doc, actor.id, side, frame)![2]);
      return Math.max(...hands) - new FrameState(doc, frame).world(actor.id)![14]!;
    };
    const free = handHeight('She speaks to Pip.');
    const down = handHeight(STILL);
    // the talk raises a hand; with the hands kept down it hangs a hand's length lower
    expect(free - down).toBeGreaterThan(0.1);
  });
});
