import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBriefBlocking, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import { bracedTrips, heldTrips } from '../src/desk/brief/held';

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

  it('keeps a brace its words keep still on its feet', () => {
    // round 66's C2·S2: "Hips, boots and paws do not move", blocked with a sit on the ground 1.9 s in
    const brief = openScene();
    brief.shots[1]!.action =
      'Open braced on the post, head turned back to Pip. Hips, boots and paws do not move.';
    const b = heldTrips(parseBriefBlocking(tripping, brief), brief);
    expect(b.shots[SHOT_B]![MIRA]!.beats).toEqual([]);
    // the shot whose words keep nobody still falls as it was blocked
    expect(b.shots[SHOT_A]![MIRA]!.beats.map((x) => x.pose)).toEqual(['stumble', 'sit_ground', 'kneel']);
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

type MarkInput = NonNullable<BriefBlockingInput['shots']>[string][string];
type PieceInput = NonNullable<BriefBlockingInput['pieces']>[number];

describe('a trip its words brace on a tree or a piece', () => {
  // the hiking film's rounds 58 and 59, C2·S2: "chest and BOTH paws flat on the bark … head already swung a full 90
  // degrees back over his LEFT shoulder", blocked as a stumble facing Rosie, away from the pine: "The brace has no
  // contact — Sammy reaches into empty air"
  const pine = {
    id: 'pine',
    label: 'trail pine',
    model: 'tall_pine',
    x: 0.75,
    z: -0.25,
    width: 0.6,
    depth: 0.6,
    height: 5.5,
  };
  const root = {
    id: 'root',
    label: 'pine root',
    model: 'tree_root',
    x: 0.6,
    z: -0.25,
    width: 1.6,
    depth: 0.26,
    height: 0.45,
  };
  const rail = { id: 'rail', label: 'fence rail', x: -0.4, z: -0.25, width: 2, depth: 0.1, height: 1 };
  const braced = (words: string, mark: MarkInput, pieces: PieceInput[] = [pine, root]) => {
    const brief = openScene();
    brief.shots[1]!.description = words;
    return bracedTrips(parseBriefBlocking({ pieces, shots: { [SHOT_B]: { [MIRA]: mark } } }, brief), brief)
      .shots[SHOT_B]![MIRA]!;
  };
  const stumbling: MarkInput = {
    x: 0.34,
    z: -0.25,
    facingDeg: -90,
    pose: 'stumble',
    beats: [
      { atSec: 0, pose: 'stumble', facingDeg: -90, lookAt: PIP },
      { atSec: 0.8, pose: 'stumble', facingDeg: -96, lookAt: PIP },
    ],
  };

  it('faces the stumble to the tree its words set its paws on, its looks kept, while the stumble holds', () => {
    const m = braced(
      'Mira in the grounded brace: chest and BOTH paws flat on the bark, elbows bent 90.',
      stumbling,
    );
    // the pine, not the root at its foot: straight to her right
    expect(m.facingDeg).toBeCloseTo(90, 6);
    expect(m.beats).toEqual([
      { atSec: 0, pose: 'stumble', faceTo: 'pine', lookAt: PIP },
      { atSec: 0.8, pose: 'stumble', faceTo: 'pine', lookAt: PIP },
    ]);
    // a beat posing it otherwise ends the brace: its turn is its own
    const seated = braced('Mira opens braced with chest and paws on the bark, then sits on the root.', {
      ...stumbling,
      beats: [
        { atSec: 0, pose: 'stumble', facingDeg: -50, lookAt: PIP },
        { atSec: 1.6, pose: 'sit', faceTo: PIP, lookAt: PIP },
      ],
    });
    expect(seated.beats).toEqual([
      { atSec: 0, pose: 'stumble', faceTo: 'pine', lookAt: PIP },
      { atSec: 1.6, pose: 'sit', faceTo: PIP, lookAt: PIP },
    ]);
    // a walk ending in the stumble: the stumble's beat turns to it, the walk's facing kept
    const walking = braced('Mira trips on the root: chest and paws flat on the bark.', {
      x: -0.85,
      z: -0.25,
      facingDeg: 75,
      pose: 'walk',
      toX: 0.34,
      toZ: -0.25,
      arriveSec: 1.6,
      beats: [{ atSec: 1.6, pose: 'stumble', lookAt: PIP }],
    });
    expect(walking.facingDeg).toBe(75);
    expect(walking.beats).toEqual([{ atSec: 1.6, pose: 'stumble', faceTo: 'pine', lookAt: PIP }]);
  });

  it('faces it to the piece its words name, the nearest within reach of its mark', () => {
    const m = braced('Mira stumbles, both hands pressed against the rail.', stumbling, [pine, rail]);
    expect(m.beats.map((x) => x.faceTo)).toEqual(['rail', 'rail']);
    expect(m.facingDeg).toBeCloseTo(-90, 6);
  });

  it('leaves a stumble whose words brace it on nothing near, or brace another, as blocked', () => {
    const far = { ...pine, x: 4 };
    const words = 'Mira in the grounded brace: chest and BOTH paws flat on the bark.';
    expect(braced(words, stumbling, [far, root])).toEqual(braced('Mira stumbles.', stumbling, [far, root]));
    expect(braced('Pip braces both paws on the bark. Mira watches.', stumbling).beats[0]!.facingDeg).toBe(
      -90,
    );
    // not a stumble: as blocked
    const standing: MarkInput = { x: 0.34, z: -0.25, facingDeg: -90, beats: [{ atSec: 0, lookAt: PIP }] };
    expect(braced(words, standing).facingDeg).toBe(-90);
  });
});
