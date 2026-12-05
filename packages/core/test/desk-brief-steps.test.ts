import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBriefBlocking, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import { keptSteps } from '../src/desk/brief/steps';
import { defaultActorHeight } from '../src/desk/characters';

/*
 * A walk a host's shot's words keep to a step stays one (steps.ts): one step from where it starts toward where it was
 * going, at its pace; kept on its mark, no walk (the hiking film's round 37, C3·S3: "one step, no more than half a
 * body width of screen travel", blocked as a 1.3 m walk across the deck through three re-blockings).
 */

const FIXTURES = new URL('./fixtures/desk-embed/', import.meta.url);
const openScene = (): SceneBrief =>
  structuredClone(JSON.parse(readFileSync(new URL('open.json', FIXTURES), 'utf8')).scene);
const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
/** Shot A: 3 s, Mira (1.28 m) and Pip (no height: an adult's); shot B: 2.5 s, Mira alone. */
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';
/** A step of Mira's: 40 % of her 1.28 m. */
const MIRA_STEP = 0.4 * 1.28;

const walking: BriefBlockingInput = {
  shots: {
    [SHOT_A]: {
      [MIRA]: {
        x: -1,
        z: 0.5,
        facingDeg: 90,
        pose: 'walk',
        toX: 1,
        toZ: 0.5,
        arriveSec: 2,
        beats: [{ atSec: 2, pose: 'stand' }],
      },
      [PIP]: { x: 1, z: 0, facingDeg: 270, pose: 'walk', toX: -1, toZ: 0 },
    },
    [SHOT_B]: {
      [MIRA]: { x: 0, z: 0, facingDeg: 0, pose: 'walk', toX: 0, toZ: 1.6 },
    },
  },
};

describe('a walk its words keep to a step', () => {
  it('walks one step from where it starts, at its pace, the one the words name alone', () => {
    const brief = openScene();
    brief.shots[0]!.action =
      'Mira takes one step, no more than half a body width of screen travel. Pip crosses.';
    const b = keptSteps(parseBriefBlocking(walking, brief), brief);
    const m = b.shots[SHOT_A]![MIRA]!;
    expect(m.x).toBe(-1);
    expect(m.toX).toBeCloseTo(-1 + MIRA_STEP, 6);
    expect(m.toZ).toBeCloseTo(0.5, 6);
    // 2 m in 2 s: the step in as much less
    expect(m.arriveSec).toBeCloseTo(MIRA_STEP, 6);
    expect(m.pose).toBe('walk');
    expect(m.beats).toEqual([{ atSec: 2, pose: 'stand' }]);
    // Pip, whom the words do not keep, crosses as blocked; a shot whose words keep nobody walks as blocked
    expect(b.shots[SHOT_A]![PIP]).toEqual(parseBriefBlocking(walking, brief).shots[SHOT_A]![PIP]);
    expect(b.shots[SHOT_B]![MIRA]!.toZ).toBe(1.6);
  });

  it('times a walk that takes its whole shot by the shot, and keeps one the check lets be', () => {
    const brief = openScene();
    brief.shots[1]!.description = 'Mira takes one step only toward the gate.';
    brief.shots[0]!.description = 'Pip takes a single step; Mira waits.';
    const b = keptSteps(parseBriefBlocking(walking, brief), brief);
    // 1.6 m over shot B's 2.5 s, past a step and a half more (1.28 m): one step, arriving as much sooner
    const m = b.shots[SHOT_B]![MIRA]!;
    expect(m.toZ).toBeCloseTo(MIRA_STEP, 6);
    expect(m.arriveSec).toBeCloseTo((2.5 * MIRA_STEP) / 1.6, 6);
    // Pip, of no height (an adult's: a step of 0.68 m), 2 m, past a step and a half more (1.7 m): one step
    expect(b.shots[SHOT_A]![PIP]!.toX).toBeCloseTo(1 - 0.4 * defaultActorHeight('adult'), 6);
    // a walk no longer than the check lets it is the blocking's own
    const short = parseBriefBlocking(
      { shots: { [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 0, pose: 'walk', toX: 0, toZ: 1.2 } } } },
      brief,
    );
    expect(keptSteps(short, brief)).toBe(short);
  });

  it('leaves out the walk of one its words keep on its mark, standing it there', () => {
    const brief = openScene();
    brief.shots[1]!.action = 'Mira stays planted, no travel along the deck.';
    const b = keptSteps(parseBriefBlocking(walking, brief), brief);
    const m = b.shots[SHOT_B]![MIRA]!;
    expect([m.x, m.z, m.toX, m.toZ, m.pose, m.arriveSec]).toEqual([0, 0, null, null, 'stand', undefined]);
    // with no words keeping anyone, the blocking itself
    const plain = openScene();
    const p = parseBriefBlocking(walking, plain);
    expect(keptSteps(p, plain)).toBe(p);
  });
});
