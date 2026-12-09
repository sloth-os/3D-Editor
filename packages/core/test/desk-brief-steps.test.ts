import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBriefBlocking, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import {
  TIMED_PACE,
  carriedStances,
  continuedStarts,
  keptSteps,
  stoodStarts,
  stoppedWalks,
  timedWalks,
  travelKept,
} from '../src/desk/brief/steps';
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
    brief.shots[0]!.action = 'Mira takes one step only. Pip crosses.';
    const b = keptSteps(parseBriefBlocking(walking, brief), brief);
    const m = b.shots[SHOT_A]![MIRA]!;
    expect(m.x).toBe(-1);
    expect(m.toX).toBeCloseTo(-1 + MIRA_STEP, 6);
    expect(m.toZ).toBeCloseTo(0.5, 6);
    // 2 m in 2 s: the step in as much less, the stand at its arrival with it (held from there to 2 s, a walk's pose is
    // a stride frozen mid-step)
    expect(m.arriveSec).toBeCloseTo(MIRA_STEP, 6);
    expect(m.pose).toBe('walk');
    expect(m.beats).toEqual([{ atSec: m.arriveSec, pose: 'stand' }]);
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

describe('a walk its words keep to half a step', () => {
  // round 70, C3·S2: "Without travelling across the frame, she puts her leading boot down on the far gravel a half-step
  // to her right", kept on her mark: "Rosie never steps off the deck"
  it('walks half a step from where it starts', () => {
    const brief = openScene();
    brief.shots[0]!.action =
      'Without travelling across the frame, Mira puts her leading boot down on the gravel a half-step to her right.';
    const m = keptSteps(parseBriefBlocking(walking, brief), brief).shots[SHOT_A]![MIRA]!;
    expect(m.x).toBe(-1);
    expect(m.toX).toBeCloseTo(-1 + MIRA_STEP / 2, 6);
    expect(m.toZ).toBeCloseTo(0.5, 6);
  });
});

describe('a shot opened on the last frame of the shot before', () => {
  // round 71, C2·S6: "First frame identical to C2·S5's last … Rosie frame left in a grounded kneel", her mark blocked
  // 0.41 m from where C2·S5 left her kneeling, posed to offer a hand on her feet: "Rosie is already standing"
  const opened = (description: string) => {
    const brief = openScene();
    brief.shots[1]!.description = description;
    return carriedStances(
      continuedStarts(
        parseBriefBlocking(
          {
            shots: {
              [SHOT_A]: { [MIRA]: { x: -1, z: 0.5, facingDeg: 90, pose: 'kneel' } },
              [SHOT_B]: {
                [MIRA]: { x: -0.6, z: 0.5, facingDeg: 90, pose: 'offer_hand', toX: -0.8, toZ: 0.5 },
              },
            },
          },
          brief,
        ),
        brief,
      ),
      brief,
    ).shots[SHOT_B]![MIRA]!;
  };

  it('starts each of the cast where the shot before left them, its walk kept, and carries the stance they ended in', () => {
    const m = opened("First frame identical to S1's last: Mira rises from her kneel and steps back.");
    expect([m.x, m.z, m.toX, m.toZ, m.pose]).toEqual([-1, 0.5, -0.8, 0.5, 'kneel']);
    // words that open it otherwise: where it was blocked, on its feet
    const n = opened('Mira rises and steps back.');
    expect([n.x, n.pose]).toEqual([-0.6, 'offer_hand']);
  });
});

describe('a walk that goes nowhere', () => {
  // rounds 63 to 65, C3·S4: "One step only, no more than one boot-length of travel … lowers the lifted boot onto the
  // first board", blocked as a walk ending on its mark: "Sammy never steps onto the deck"
  const nowhere = (action: string) => {
    const brief = openScene();
    brief.shots[1]!.action = action;
    const p = parseBriefBlocking(
      {
        shots: {
          [SHOT_B]: {
            [MIRA]: { x: 0, z: 0.5, facingDeg: 90, pose: 'walk', toX: 0, toZ: 0.5, arriveSec: 1.2 },
          },
        },
      },
      brief,
    );
    return { p, b: keptSteps(p, brief) };
  };

  it('steps one along its facing where its words keep it to a step, as far as they cap its travel', () => {
    // a boot's length of Mira's 1.28 m: 0.19 m to the right (heading 90), arriving when blocked to
    const capped = nowhere(
      'Mira lowers her lifted boot onto the deck. One step only, no more than one boot-length of travel.',
    ).b.shots[SHOT_B]![MIRA]!;
    expect([capped.x, capped.z, capped.pose, capped.arriveSec]).toEqual([0, 0.5, 'walk', 1.2]);
    expect(capped.toX).toBeCloseTo(0.15 * 1.28, 6);
    expect(capped.toZ).toBeCloseTo(0.5, 6);
    // a whole step, its words capping nothing
    expect(nowhere('Mira takes one step only.').b.shots[SHOT_B]![MIRA]!.toX).toBeCloseTo(MIRA_STEP, 6);
  });

  it('stands on its mark where its words keep it there, and is the blocking where they keep nothing', () => {
    const kept = nowhere('Mira stays planted, no travel along the deck.').b.shots[SHOT_B]![MIRA]!;
    expect([kept.toX, kept.toZ, kept.pose, kept.arriveSec]).toEqual([null, null, 'stand', undefined]);
    const plain = nowhere('Mira looks at the gate.');
    expect(plain.b).toBe(plain.p);
  });

  it('carries its step to the shot after it that stood on its mark, no further than a walk from there', () => {
    // round 70, C3·S4: opened on S3's mark, the step undone at the cut ("Sammy's crossing progress resets between
    // shots"); that step, along a facing turned three-quarters to the lens, ended by the near rail, where C3·S5 walked
    // on along the deck
    const brief = openScene();
    brief.shots[0]!.action = 'Mira takes one step only.';
    const after = (then: NonNullable<BriefBlockingInput['shots']>[string][string]) => {
      const b = keptSteps(
        parseBriefBlocking(
          {
            shots: {
              [SHOT_A]: { [MIRA]: { x: 0, z: 0.5, facingDeg: 90, pose: 'walk', toX: 0, toZ: 0.5 } },
              [SHOT_B]: { [MIRA]: then },
            },
          },
          brief,
        ),
        brief,
      );
      return { step: b.shots[SHOT_A]![MIRA]!, next: b.shots[SHOT_B]![MIRA]! };
    };
    // standing on its mark after: the step along her facing, and she stands where it ends
    const stood = after({ x: 0, z: 0.5, facingDeg: 90 });
    expect(stood.step.toX).toBeCloseTo(MIRA_STEP, 6);
    expect(stood.step.toZ).toBeCloseTo(0.5, 6);
    expect(stood.next.x).toBeCloseTo(MIRA_STEP, 6);
    expect(stood.next.z).toBeCloseTo(0.5, 6);
    // walking on from it: the step toward where she walks next, and that walk from where the step ends
    const walked = after({ x: 0, z: 0.5, facingDeg: 0, pose: 'walk', toX: 0, toZ: 1.6 });
    expect(walked.step.toX).toBeCloseTo(0, 6);
    expect(walked.step.toZ).toBeCloseTo(0.5 + MIRA_STEP, 6);
    expect(walked.next.x).toBeCloseTo(0, 6);
    expect(walked.next.z).toBeCloseTo(0.5 + MIRA_STEP, 6);
    expect([walked.next.toX, walked.next.toZ]).toEqual([0, 1.6]);
    // standing elsewhere after: the step along her facing, and she stands where she stood
    const away = after({ x: 1, z: 0, facingDeg: 90, pose: 'walk', toX: 1, toZ: 1.6 });
    expect(away.step.toX).toBeCloseTo(MIRA_STEP, 6);
    expect(away.next).toMatchObject({ x: 1, z: 0 });
  });

  it('keeps the shots after a walk kept short where they were blocked, its end where their words put her', () => {
    // round 71's C3·S2: Rosie's walk to the far bank kept to a half-step would have carried her back onto the deck for
    // the shots whose words stand her on the far gravel
    const brief = openScene();
    brief.shots[0]!.action = 'Mira takes one step only.';
    const b = keptSteps(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0.5, facingDeg: 90, pose: 'walk', toX: 1, toZ: 0.5 } },
            [SHOT_B]: { [MIRA]: { x: 1, z: 0.5, facingDeg: 90 } },
          },
        },
        brief,
      ),
      brief,
    );
    expect(b.shots[SHOT_A]![MIRA]!.toX).toBeCloseTo(-1 + MIRA_STEP, 6);
    expect(b.shots[SHOT_B]![MIRA]!).toMatchObject({ x: 1, z: 0.5 });
  });
});

describe('a walk its words open standing', () => {
  // round 65, C3·S3: "Rosie STARTS with both boots together on the last boards … no stride", blocked as a walk, its
  // first frame a stride: "Rosie starts mid-stride on the deck, not on the S1 mark"
  it('sets off from a stand, its walk kept; one opened mid-stride, a run and a walk going nowhere keep their pose', () => {
    const brief = openScene();
    brief.shots[0]!.action = 'Mira starts with both boots together, then walks to the gate. Pip runs ahead.';
    brief.shots[1]!.description = 'Frame one: Mira mid-stride toward the gate.';
    const b = stoodStarts(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1, z: 0.5, facingDeg: 90, pose: 'walk', toX: 1, toZ: 0.5 },
              [PIP]: { x: 1, z: 0, facingDeg: 270, pose: 'run', toX: -1, toZ: 0 },
            },
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 0, pose: 'walk', toX: 0, toZ: 1.6 } },
          },
        },
        brief,
      ),
      brief,
    );
    const m = b.shots[SHOT_A]![MIRA]!;
    expect([m.pose, m.x, m.toX, m.toZ]).toEqual(['stand', -1, 1, 0.5]);
    // Pip's run is not hers, and runs; shot B's words open her mid-stride
    expect(b.shots[SHOT_A]![PIP]!.pose).toBe('run');
    expect(b.shots[SHOT_B]![MIRA]!.pose).toBe('walk');
    // a walk going nowhere is no walk to set off on
    brief.shots[1]!.description = 'Mira opens boots-planted on the deck.';
    const still = parseBriefBlocking(
      { shots: { [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 0, pose: 'walk', toX: 0, toZ: 0 } } } },
      brief,
    );
    expect(stoodStarts(still, brief)).toBe(still);
  });
});

describe('a walk its words time', () => {
  it('arrives when its words say, no sooner than a brisk walk carries it there', () => {
    // the hiking film's round 51, C1·S7: "steps a short pace to frame right in the first second … then holds", a
    // 0.4 m walk over the whole shot: "Rosie walks the whole of S7 instead of one short pace"
    const brief = openScene();
    brief.shots[1]!.action = 'Mira steps a short pace forward in the first second, then holds.';
    const stepping = parseBriefBlocking(
      { shots: { [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 0, pose: 'walk', toX: 0, toZ: 0.4 } } } },
      brief,
    );
    expect(timedWalks(stepping, brief).shots[SHOT_B]![MIRA]!.arriveSec).toBe(1);
    // shot A's 2 m in its first second: as soon as TIMED_PACE of her 1.28 m a second carries her, after her 2 s no
    // more; and Pip, whom the words do not time, as blocked
    brief.shots[0]!.description = 'Mira crosses the meadow in the first second. Pip follows.';
    const b = timedWalks(parseBriefBlocking(walking, brief), brief);
    expect(b.shots[SHOT_A]![MIRA]!.arriveSec).toBeCloseTo(2 / (TIMED_PACE * 1.28), 6);
    // the stand at its arrival with it
    expect(b.shots[SHOT_A]![MIRA]!.beats).toEqual([
      { atSec: b.shots[SHOT_A]![MIRA]!.arriveSec, pose: 'stand' },
    ]);
    expect(b.shots[SHOT_A]![PIP]).toEqual(parseBriefBlocking(walking, brief).shots[SHOT_A]![PIP]);
  });

  it('keeps a walk arriving by when its words time it, and blocking its words time none of', () => {
    const brief = openScene();
    brief.shots[0]!.action = 'Mira walks over to Pip by 2.5 s.';
    // her 2 m by 2 s, its words by 2.5 s: as blocked (and Pip, the words not his)
    const p = parseBriefBlocking(walking, brief);
    expect(timedWalks(p, brief)).toBe(p);
    // by mid-shot (1.5 s), sooner than TIMED_PACE of her height a second carries her 2 m: as soon as it does
    brief.shots[0]!.action = 'Mira walks over to Pip by mid-shot.';
    expect(timedWalks(p, brief).shots[SHOT_A]![MIRA]!.arriveSec).toBeCloseTo(2 / (TIMED_PACE * 1.28), 6);
    const plain = openScene();
    const q = parseBriefBlocking(walking, plain);
    expect(timedWalks(q, plain)).toBe(q);
  });
});

describe('a walk its words cap the travel of', () => {
  it('reads the cap by the measure its words name, per metre of height', () => {
    expect(travelKept('One step only, no more than half a body width of screen travel.')).toBeCloseTo(
      0.11,
      6,
    );
    expect(travelKept('One step only, no more than one boot length of travel.')).toBeCloseTo(0.15, 6);
    expect(travelKept('No more than two strides of travel.')).toBeCloseTo(0.8, 6);
    expect(travelKept('One step only.')).toBeNull();
  });

  it('keeps a walk its words keep to a step within the travel they cap, at its pace', () => {
    // the hiking film's round 39, C3·S3: "One step only … no more than half a body width of screen travel", kept to a
    // stride of 0.44 m, "she travels roughly two body widths (well past the half-body-width limit)"
    const brief = openScene();
    brief.shots[0]!.action =
      'Mira takes one step only, no more than half a body width of screen travel. Pip crosses.';
    const m = keptSteps(parseBriefBlocking(walking, brief), brief).shots[SHOT_A]![MIRA]!;
    expect(m.toX).toBeCloseTo(-1 + 0.11 * 1.28, 6);
    // 2 m in 2 s: its 0.14 m as much sooner, no sooner than 0.2 s
    expect(m.arriveSec).toBeCloseTo(0.2, 6);
    // a walk inside the cap is the blocking's own
    const short = parseBriefBlocking(
      { shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'walk', toX: 0.1, toZ: 0 } } } },
      brief,
    );
    expect(keptSteps(short, brief)).toBe(short);
  });
});

describe('a walk that has arrived', () => {
  it('stands where it stopped when a beat then poses it to walk or run, its look kept', () => {
    // the hiking film's round 37, C2·S1: Rosie, arrived at 1.55 s and posed to walk then, "holds a normal mid-stride
    // walking pose in all three frames"
    const brief = openScene();
    const input: BriefBlockingInput = {
      shots: {
        [SHOT_A]: {
          [MIRA]: {
            x: -1,
            z: 0,
            facingDeg: 90,
            pose: 'walk',
            toX: 0,
            toZ: 0,
            arriveSec: 1.5,
            beats: [
              { atSec: 1, pose: 'run' },
              { atSec: 1.5, pose: 'walk', lookAt: PIP },
              { atSec: 2.5, pose: 'run' },
            ],
          },
          // posed to walk where it stands: no walk to have arrived
          [PIP]: { x: 1, z: 0, facingDeg: 270, beats: [{ atSec: 1, pose: 'walk' }] },
        },
      },
    };
    const b = stoppedWalks(parseBriefBlocking(input, brief));
    expect(b.shots[SHOT_A]![MIRA]!.beats).toEqual([
      { atSec: 1, pose: 'run' },
      { atSec: 1.5, pose: 'stand', lookAt: PIP },
      { atSec: 2.5, pose: 'stand' },
    ]);
    expect(b.shots[SHOT_A]![PIP]!.beats).toEqual([{ atSec: 1, pose: 'walk' }]);
    // a walk posed no further after it arrives: the blocking itself
    const plain = parseBriefBlocking(walking, brief);
    expect(stoppedWalks(plain)).toBe(plain);
  });
});

describe('a gesture carried on from a lowered stance', () => {
  it('keeps the stance its cast member ended the shot before in on the same mark, the gesture over it', () => {
    // the hiking film's round 40, C2·S6: Sammy seated on the root at C2·S5's end and Rosie crouched by him, posed to
    // reach and to offer a hand at C2·S6's start, keyed standing: "S6 opens standing — the rise never happens"
    const brief = openScene();
    brief.shots[1]!.castIds = [MIRA, PIP];
    const input: BriefBlockingInput = {
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'sit', beats: [{ atSec: 1, pose: 'reach' }] },
          [PIP]: {
            x: -0.6,
            z: 0,
            facingDeg: 90,
            pose: 'crouch',
            beats: [{ atSec: 0.5, pose: 'offer_hand' }],
          },
        },
        [SHOT_B]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'reach', beats: [{ atSec: 1, pose: 'stand' }] },
          [PIP]: {
            x: -0.6,
            z: 0,
            facingDeg: 90,
            pose: 'offer_hand',
            beats: [
              { atSec: 0, lookAt: MIRA },
              { atSec: 1, pose: 'stand' },
            ],
          },
        },
      },
    };
    const b = carriedStances(parseBriefBlocking(input, brief), brief);
    const mira = b.shots[SHOT_B]![MIRA]!;
    expect(mira.pose).toBe('sit');
    expect(mira.beats).toEqual([
      { atSec: 0, pose: 'reach' },
      { atSec: 1, pose: 'stand' },
    ]);
    const pip = b.shots[SHOT_B]![PIP]!;
    expect(pip.pose).toBe('crouch');
    expect(pip.beats).toEqual([
      { atSec: 0, pose: 'offer_hand', lookAt: MIRA },
      { atSec: 1, pose: 'stand' },
    ]);
  });

  it('carries a lowered stance on over shots in a row that open on a gesture', () => {
    // the hiking film's round 68, C2·S4 to C2·S6: Sammy seated at C2·S4's end, posed to reach at C2·S5's start and again
    // at C2·S6's: seated through C2·S5, standing at C2·S6's first frame, "Sammy is already standing at the first frame
    // of S6"
    const brief = openScene();
    brief.shots[1]!.castIds = [MIRA];
    const SHOT_C = 'sht_0123456789cccc';
    brief.shots.push({ ...structuredClone(brief.shots[1]!), id: SHOT_C, index: 2 });
    const input: BriefBlockingInput = {
      shots: {
        [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'sit' } },
        [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'reach' } },
        [SHOT_C]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'reach', beats: [{ atSec: 1, pose: 'stand' }] },
        },
      },
    };
    const b = carriedStances(parseBriefBlocking(input, brief), brief);
    expect(b.shots[SHOT_B]![MIRA]!.pose).toBe('sit');
    expect(b.shots[SHOT_C]![MIRA]!.pose).toBe('sit');
    expect(b.shots[SHOT_C]![MIRA]!.beats).toEqual([
      { atSec: 0, pose: 'reach' },
      { atSec: 1, pose: 'stand' },
    ]);
  });

  it('leaves a gesture on another mark, after one standing, or in a shot first of its cast as blocked', () => {
    const brief = openScene();
    const moved: BriefBlockingInput = {
      shots: {
        [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'sit' } },
        [SHOT_B]: { [MIRA]: { x: 0.5, z: 0, facingDeg: 90, pose: 'reach' } },
      },
    };
    const m = parseBriefBlocking(moved, brief);
    expect(carriedStances(m, brief)).toBe(m);
    const standing: BriefBlockingInput = {
      shots: {
        [SHOT_A]: {
          [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'sit', beats: [{ atSec: 1, pose: 'stand' }] },
        },
        [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'reach' } },
      },
    };
    const s = parseBriefBlocking(standing, brief);
    expect(carriedStances(s, brief)).toBe(s);
    const first: BriefBlockingInput = {
      shots: { [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, pose: 'reach' } } },
    };
    const f = parseBriefBlocking(first, brief);
    expect(carriedStances(f, brief)).toBe(f);
  });
});
