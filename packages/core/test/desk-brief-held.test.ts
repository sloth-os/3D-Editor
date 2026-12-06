import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBriefBlocking, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import { heldTrips } from '../src/desk/brief/held';

/*
 * A trip a host's shot's words hold to its end stays on its feet (held.ts): a beat's pose after the stumble is left
 * out, its look or turn kept (the hiking film's rounds 34 and 35, C2·S1: "HOLD to the final frame", blocked with a
 * sit on the ground a second after the trip; round 45's, with a hug of the pine a quarter of a second after it).
 */

const FIXTURES = new URL('./fixtures/desk-embed/', import.meta.url);
const openScene = (): SceneBrief =>
  structuredClone(JSON.parse(readFileSync(new URL('open.json', FIXTURES), 'utf8')).scene);
const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
/** Shot A: 3 s, Mira and Pip (a wide); shot B: 2.5 s, Mira alone. */
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';
const HELD = 'Mira trips on the root, torso pitched into the post; HOLD to the final frame. Pip watches.';

const tripping: BriefBlockingInput = {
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
          { atSec: 1, pose: 'stumble', lookAt: PIP },
          { atSec: 2, pose: 'sit_ground', lookAt: PIP },
          { atSec: 2.5, pose: 'kneel' },
        ],
      },
      [PIP]: { x: 1, z: 0, facingDeg: 270, beats: [{ atSec: 2, pose: 'sit' }] },
    },
    [SHOT_B]: {
      [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'stumble', beats: [{ atSec: 1, pose: 'sit_ground' }] },
    },
  },
};

describe('a trip its words hold to the end', () => {
  it('keeps the stumbler on its feet: a later beat setting it down keeps only its look', () => {
    const brief = openScene();
    brief.shots[0]!.action = HELD;
    const b = heldTrips(parseBriefBlocking(tripping, brief), brief);
    expect(b.shots[SHOT_A]![MIRA]!.beats).toEqual([
      { atSec: 1, pose: 'stumble', lookAt: PIP },
      { atSec: 2, lookAt: PIP },
    ]);
    // the one the words do not hold sits as blocked
    expect(b.shots[SHOT_A]![PIP]!.beats).toEqual([{ atSec: 2, pose: 'sit' }]);
    // a shot whose words hold nothing falls as it was blocked
    expect(b.shots[SHOT_B]![MIRA]!.beats).toEqual([{ atSec: 1, pose: 'sit_ground' }]);
  });

  it('keeps the stumble its last pose: a later gesture keeps only its turn and its look', () => {
    // round 45's C2·S1: a hug of the pine after the trip, keyed as the whole body on one standing still, stood it up
    const brief = openScene();
    brief.shots[0]!.action = HELD;
    const b = heldTrips(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: {
                x: 0,
                z: 0,
                facingDeg: 90,
                pose: 'stumble',
                beats: [
                  { atSec: 0, pose: 'stumble', lookAt: PIP },
                  { atSec: 0.25, pose: 'hug', faceTo: PIP, lookAt: PIP },
                  { atSec: 1, pose: 'stumble', lookAt: PIP },
                  { atSec: 2, pose: 'wave' },
                ],
              },
              [PIP]: { x: 1, z: 0, facingDeg: 270 },
            },
          },
        },
        brief,
      ),
      brief,
    );
    expect(b.shots[SHOT_A]![MIRA]!.beats).toEqual([
      { atSec: 0, pose: 'stumble', lookAt: PIP },
      { atSec: 0.25, faceTo: PIP, lookAt: PIP },
      { atSec: 1, pose: 'stumble', lookAt: PIP },
    ]);
  });

  it('keeps a stumble posed from the start up, and a sit before it', () => {
    const brief = openScene();
    brief.shots[0]!.action = HELD;
    brief.shots[1]!.action = 'She stumbles against the post and holds the brace to the end.';
    const b = heldTrips(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_B]: {
              [MIRA]: {
                x: 0,
                z: 0,
                facingDeg: 90,
                pose: 'stumble',
                beats: [{ atSec: 1, pose: 'sit_ground' }],
              },
            },
            [SHOT_A]: {
              [MIRA]: {
                x: 0,
                z: 0,
                facingDeg: 90,
                pose: 'sit',
                beats: [{ atSec: 1, pose: 'stumble' }],
              },
              [PIP]: { x: 1, z: 0, facingDeg: 270 },
            },
          },
        },
        brief,
      ),
      brief,
    );
    expect(b.shots[SHOT_B]![MIRA]!.beats).toEqual([]);
    expect(b.shots[SHOT_A]![MIRA]!.pose).toBe('sit');
  });

  it('leaves a blocking whose words hold no trip, or set the stumbler down, as it is', () => {
    const plain = parseBriefBlocking(tripping, openScene());
    expect(heldTrips(plain, openScene())).toBe(plain);
    const brief = openScene();
    brief.shots[0]!.action = 'Mira trips on the root and sprawls on the dirt; HOLD to the final frame.';
    const fell = parseBriefBlocking(tripping, brief);
    expect(heldTrips(fell, brief)).toBe(fell);
  });
});
