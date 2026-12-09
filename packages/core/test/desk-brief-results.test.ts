import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import { OperatorError } from '../src/operators/context';
import { getShots, setShots } from '../src/desk/shots';
import { planExport, videoExportParamsSchema } from '../src/export';
import { stageBrief, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import { hostShots } from '../src/desk/brief/stage';
import { outputFramesAt, shotResults, shotResultsOf, type ShotIssue } from '../src/desk/brief/results';
import { shotLayout, viewFacing } from '../src/desk/plan';

/*
 * The shot results of a staged brief (desk/brief/results.ts), as the desk embed protocol's result
 * needs them: in brief order whatever order they are asked in, a shot without a staging named on
 * its own (the others still come back), and frames and durations at the brief's frame rate counted
 * as an export at that rate plans them (core's planExport), also after the scene's frame rate
 * changed in the desk.
 */

const FIXTURES = new URL('./fixtures/desk-embed/', import.meta.url);
const openScene = (): SceneBrief =>
  structuredClone(JSON.parse(readFileSync(new URL('open.json', FIXTURES), 'utf8')).scene);

const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';

function staged(): SceneDoc {
  const doc = SceneDoc.create({ empty: true });
  stageBrief(doc, openScene());
  return doc;
}

function refusal(fn: () => unknown): OperatorError {
  try {
    fn();
  } catch (e) {
    if (e instanceof OperatorError) return e;
    throw e;
  }
  throw new Error('expected an OperatorError');
}

/** The frames an export of desk shot `deskShotId` at `fps` plans (the engine's count). */
function plannedFrames(doc: SceneDoc, deskShotId: string, fps: number): number {
  const params = videoExportParamsSchema.parse({ preset: 'reference', shots: [deskShotId], fps });
  return planExport(doc, params).shots[0].outFrames;
}

describe('shotResults: order and shots without a staging', () => {
  let doc: SceneDoc;
  beforeAll(() => (doc = staged()));

  it('keeps brief order whatever order the shots are asked in', () => {
    expect(shotResults(doc).map((r) => r.shotId)).toEqual([SHOT_A, SHOT_B]);
    expect(shotResults(doc, { shots: [SHOT_B, SHOT_A] }).map((r) => r.shotId)).toEqual([SHOT_A, SHOT_B]);
    expect(shotResults(doc, { shots: [SHOT_B, SHOT_B] }).map((r) => r.shotId)).toEqual([SHOT_B]);
  });

  it('names each shot it has no staging of, and still reports the others', () => {
    const later = 'sht_0123456789cccc';
    const r = shotResultsOf(doc, { shots: [later, SHOT_B, 'nope', SHOT_A] });
    expect(r.results.map((x) => x.shotId)).toEqual([SHOT_A, SHOT_B]);
    expect(r.missing).toEqual([later, 'nope']);
    // shotResults refuses the call naming all of them (the operator's and the MCP tool's answer)
    const err = refusal(() => shotResults(doc, { shots: [SHOT_A, later, 'nope'] }));
    expect(err.code).toBe('NOT_FOUND');
    expect(err.message).toContain(`'${later}', 'nope'`);
    expect(refusal(() => shotResults(SceneDoc.create({ empty: true }))).code).toBe('INVALID_PARAMS');
  });

  it('names a shot whose desk shot was deleted', () => {
    const d = staged();
    const deskB = hostShots(d, openScene().id).get(SHOT_B)!.id;
    setShots(
      d,
      getShots(d).filter((s) => s.id !== deskB),
    );
    const r = shotResultsOf(d, { shots: [SHOT_A, SHOT_B] });
    expect(r.results.map((x) => x.shotId)).toEqual([SHOT_A]);
    expect(r.missing).toEqual([SHOT_B]);
    // without a list: the staged shots, nothing missing
    expect(shotResultsOf(d)).toMatchObject({ results: [{ shotId: SHOT_A }], missing: [] });
  });
});

describe("shotResults: frames at the brief's frame rate, as an export plans them", () => {
  it('reports the staged frames at the rate staged', () => {
    const doc = staged();
    const [a, b] = shotResults(doc);
    expect([a.frames, a.durationSec, a.sceneFrames, a.sceneFps]).toEqual([72, 3, 72, 24]);
    expect([b.frames, b.durationSec, b.sceneFrames, b.sceneFps]).toEqual([60, 2.5, 60, 24]);
  });

  it('counts at the brief frame rate after the scene rate changed in the desk', () => {
    const doc = staged();
    doc.updateScene({ fps: 30 });
    const [a, b] = shotResults(doc);
    // the shots keep their 72 and 60 scene frames, now 2.4 s and 2 s long; at the brief's 24 fps an
    // export resamples them to 58 and 48 frames
    expect([a.sceneFrames, a.sceneFps]).toEqual([72, 30]);
    expect([a.frames, a.durationSec]).toEqual([58, 58 / 24]);
    expect([b.frames, b.durationSec]).toEqual([48, 2]);
    for (const r of [a, b]) expect(r.frames).toBe(plannedFrames(doc, r.deskShotId, 24));
  });

  it('counts at another rate when asked (a later brief of another frame rate)', () => {
    const doc = staged();
    const at30 = shotResults(doc, { fps: 30 });
    expect(at30.map((r) => [r.frames, r.durationSec])).toEqual([
      [90, 3],
      [75, 2.5],
    ]);
    for (const r of at30) expect(r.frames).toBe(plannedFrames(doc, r.deskShotId, 30));
    // rates whose frames round: as the export rounds them, at least one frame
    for (const fps of [12, 25, 29.97, 60, 120])
      for (const r of shotResults(doc, { fps })) {
        expect(r.frames, `${fps} fps`).toBe(plannedFrames(doc, r.deskShotId, fps));
        expect(r.durationSec).toBeCloseTo(r.frames / fps, 12);
      }
    expect(outputFramesAt(1, 24, 1)).toBe(1);
    expect(outputFramesAt(7, 24, 30)).toBe(9);
  });
});

describe('shotResults: where the words put the cast across the frame', () => {
  // the hiking film's round 43, C1·S5: Sammy's walk, 0.28 to 0.68 in the words, went from 0.25 to 0.90 of the frame
  const results = (words: string) => {
    const brief = openScene();
    brief.shots[0]!.description = `Wide: Mira runs across the meadow with the kite, Pip chasing. ${words}`;
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief);
    return shotResults(doc)[0]!.issues.filter((i) => i.message.includes('across the frame'));
  };
  it('says who stands further than a tenth of the frame from where the words put it, and where to stand', () => {
    const off = results('Mira holds at 0.02 at frame left; Pip holds at 0.98 at frame right.');
    expect(off.map((i) => i.code)).toEqual(['plan_mismatch', 'plan_mismatch']);
    expect(off[0]!.message).toMatch(
      /Mira stands at 0\.\d\d across the frame at its first frame, its words put Mira at 0\.02/,
    );
    expect(off[1]!.message).toMatch(/Pip stands at 0\.\d\d .*its words put Pip at 0\.98/);
    for (const i of off)
      expect(i.message).toMatch(/mark to about \(x -?\d+\.\d\d, z -?\d+\.\d\d\), as far from the camera/);
  });
  it('says nothing where the words put no one, or put each where it stands', () => {
    expect(results('')).toEqual([]);
    expect(results('The kite at 0.5 of the frame.')).toEqual([]);
    // where they stand, as the staging measures them, give or take a twentieth
    const off = results('Mira holds at 0.02 at frame left; Pip holds at 0.98 at frame right.');
    const at = (who: string) =>
      Number(off.find((i) => i.message.includes(`${who} stands`))!.message.match(/stands at (\d\.\d\d)/)![1]);
    const [mira, pip] = [at('Mira') + 0.05, at('Pip') - 0.05];
    expect(
      results(
        `Mira holds at ${mira.toFixed(2)} at frame left; Pip holds at ${pip.toFixed(2)} at frame right.`,
      ),
    ).toEqual([]);
  });

  it('reads where one alone in the shot ends its walk in the action, and where to end it', () => {
    // the hiking film's round 72, C2·S3: "Then two short strides frame right, settling at the right third", Rosie's
    // 0.35 m walk read as no end: "Rosie's two strides to the right third never happen"
    const MIRA = 'chr_0123456789mira';
    const walked = (action: string) => {
      const brief = openScene();
      Object.assign(brief.shots[0]!, {
        description: 'Medium: Mira halted at one third across in clean right-side profile.',
        action,
        castIds: [MIRA],
        elementIds: [],
        framing: 'medium',
        movement: 'static',
        move: 'locked_off',
        layout: [{ castId: MIRA, side: 'left', facing: 'right' }],
      });
      const doc = SceneDoc.create({ empty: true });
      stageBrief(doc, brief, {
        blocking: {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90, pose: 'walk', toX: -0.6, toZ: 0 } },
          },
        },
      });
      return shotResults(doc)[0]!.issues.filter((i) =>
        /at its last frame, its words put Mira/.test(i.message),
      );
    };
    const short = walked('Then two short strides frame right, settling at the right third.');
    expect(short).toHaveLength(1);
    expect(short[0]!.message).toMatch(
      /Mira ends at 0\.\d\d across the frame at its last frame, its words put Mira at 0\.67: end the walk at about \(x -?\d+\.\d\d, z -?\d+\.\d\d\)/,
    );
    // the action ending her nowhere: nothing
    expect(walked('Then two short strides frame right.')).toEqual([]);
  });
});

describe('shotResults: a walk its words keep at one size, and a camera they stand where another stands', () => {
  const MIRA = 'chr_0123456789mira';
  const PIP = 'chr_0123456789pipd';
  /** The plan mismatches of shot B, its words standing its camera at shot A's: Mira walks `from` → `to`, Pip at `pip`. */
  const second = (words: string, from: [number, number], to: [number, number], pip: [number, number]) => {
    const brief = openScene();
    Object.assign(brief.shots[1]!, {
      description: `Wide, locked at the exact position, height and lens of S1. ${words}`,
      framing: 'wide',
      move: null,
      movement: 'static',
      castIds: [MIRA, PIP],
    });
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
          [SHOT_B]: {
            [MIRA]: { x: from[0], z: from[1], facingDeg: 0, pose: 'walk', toX: to[0], toZ: to[1] },
            [PIP]: { x: pip[0], z: pip[1], facingDeg: 270 },
          },
        },
      },
    });
    return shotResults(doc)[1]!
      .issues.filter((i) => i.code === 'plan_mismatch')
      .map((i) => i.message);
  };
  const STEADY = 'Mira walks parallel to the sensor at constant scale.';
  const steady = (m: readonly string[]) => m.filter((x) => /at one size/.test(x));
  const matched = (m: readonly string[]) => m.filter((x) => /where the camera of shot/.test(x));
  /** The mark a message names, rideo's (x, z). */
  const markOf = (m: string): [number, number] => {
    const r = m.match(/at about \(x (-?\d+\.\d\d), z (-?\d+\.\d\d)\)/)!;
    return [Number(r[1]), Number(r[2])];
  };

  it('says how far a walk its words keep at one size comes at the camera, and where it would end as deep as it starts', () => {
    // the hiking film's round 45, C1·S5: Sammy's strides "parallel to the sensor at constant scale" came 1.2 m nearer
    // S2's camera, ending a hair within a tenth of the frame of its words' share
    const at = steady(second(STEADY, [-1, -1], [0, 1.5], [1, 0]));
    expect(at).toHaveLength(1);
    expect(at[0]).toMatch(
      /Mira's comes \d\.\d m nearer the camera at \(x .*\), \d\.\d to \d\.\d m deep in its frame, growing in it: end the walk at about \(x .*\), as deep as it starts/,
    );
    // that end on another of the cast (round 45's, on Rosie's mark): the walk's start as deep as it ends
    const end = markOf(at[0]!);
    const blocked = steady(second(STEADY, [-1, -1], [0, 1.5], end));
    expect(blocked[0]).toMatch(/start the walk at about \(x .*\), as deep as it ends/);
    const start = markOf(blocked[0]!);
    expect(Math.hypot(start[0] - end[0], start[1] - end[1])).toBeGreaterThan(0.6);
    // a walk across the frame, or one its words do not keep at one size: nothing
    expect(steady(second(STEADY, [-1.5, 0], [1.5, 0], [0, -1.5]))).toEqual([]);
    expect(steady(second('Mira walks off.', [-1, -1], [0, 1.5], [1, 0]))).toEqual([]);
  });

  it('says who turned a camera its words stand where another stands off where that one looks, and where to end', () => {
    // round 45's C1·S7: "locked at the exact meadow-side position, height and lens of S2", Sammy's strides ending past
    // S2's frame, the camera turned off it: "S7 … is not on S2/S5's camera"
    const turned = matched(second('Mira walks off to the right.', [-1, 0], [3.2, 0], [0, -1.5]));
    expect(turned).toHaveLength(1);
    expect(turned[0]).toMatch(
      /where the camera of shot 'Shot 1' stands, but Mira stands at 0\.9\d across that one's frame at its last frame, too far out for it to hold Mira, so the camera turned \d+° off where that one looks: end the walk at about \(x \d\.\d\d, z -?\d\.\d\d\), as far from the camera, 0\.85 across it/,
    );
    // a walk that frame holds: nothing
    expect(matched(second('Mira walks off to the right.', [-1, 0], [1.6, 0], [0, -1.5]))).toEqual([]);
  });
});

describe('shotResults: the air its words keep between two of its cast', () => {
  // the hiking film's round 45: C2·S7, "only HALF a body-width of clear air between silhouettes", walked two apart;
  // C3·S8, "heads exactly ONE head-width apart", two to three apart, "split by dead space"
  const MIRA = 'chr_0123456789mira';
  const PIP = 'chr_0123456789pipd';
  const WORDS = 'Their heads exactly ONE head-width apart.';
  const gaps = (
    words: string,
    mira: [number, number],
    pip: [number, number],
    pieces: NonNullable<BriefBlockingInput['pieces']> = [],
  ) => {
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    brief.shots[0]!.description = `Wide: Mira and Pip stand by the kite. ${words}`;
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        pieces,
        shots: {
          [SHOT_A]: {
            // as their plan has them: Mira left facing right, Pip right facing left
            [MIRA]: { x: mira[0], z: mira[1], facingDeg: 90 },
            [PIP]: { x: pip[0], z: pip[1], facingDeg: 270 },
          },
        },
      },
    });
    said = shotResults(doc)[0]!.issues.filter((i) => /of air between/.test(i.message));
    return said.map((i) => i.message);
  };
  let said: ShotIssue[] = [];

  it('says how many widths of air show between a pair its words keep a number apart, and how far to move one', () => {
    const far = gaps(WORDS, [-1, 0], [1, 0]);
    expect(far).toHaveLength(1);
    expect(far[0]).toMatch(
      /its words keep 1 head-width of air between Mira and Pip, but \d+\.\d show between them at its \w+ frame: move (Mira|Pip) about \d\.\d\d m toward (Mira|Pip) across the frame \(x [+−]\d\.\d\d, z [+−]\d\.\d\d\)/,
    );
    // moved as it says: nothing more to say
    const m = far[0]!.match(/move (Mira|Pip) about .*\(x ([+−])(\d\.\d\d), z ([+−])(\d\.\d\d)\)/)!;
    const dx = (m[2] === '−' ? -1 : 1) * Number(m[3]);
    const dz = (m[4] === '−' ? -1 : 1) * Number(m[5]);
    // and its fix says so, for a host to make the move itself
    expect(said[0]!.fix).toEqual({
      castId: m[1] === 'Mira' ? MIRA : PIP,
      dx: dx || 0,
      dz: dz || 0,
      part: 'all',
    });
    const moved = m[1] === 'Mira' ? gaps(WORDS, [-1 + dx, dz], [1, 0]) : gaps(WORDS, [-1, 0], [1 + dx, dz]);
    expect(moved).toEqual([]);
    // words that keep no gap: nothing
    expect(gaps('', [-1, 0], [1, 0])).toEqual([]);
  });

  it('moves the one of a pair not held to the set: the other, braced on a pine, stays', () => {
    // the hiking film's round 61, C2·S1: Sammy, his trip braced on the pine, moved 0.41 m back for the air between the
    // pair, and with him his brace and his seat on the root in the shots after
    const mover = (pieces: NonNullable<BriefBlockingInput['pieces']>) => {
      gaps(WORDS, [-1, 0], [1, 0], pieces);
      return said[0]!.fix!.castId;
    };
    const pine = { id: 'pine', label: 'trail pine', model: 'tall_pine', width: 0.6, depth: 0.6, height: 5.5 };
    // a pine at Mira's side, its bark within reach of her chest: Pip moves; at Pip's, Mira does
    expect(mover([{ ...pine, x: -1.45, z: 0 }])).toBe(PIP);
    expect(mover([{ ...pine, x: 1.45, z: 0 }])).toBe(MIRA);
  });

  it('moves a pair together no nearer than two may stand, feet to feet', () => {
    // the hiking film's round 47, C3·S8: two pandas 0.6 m apart, "ONE head-width apart", told to close 0.27 m, to
    // 0.33 m: nearer than two may stand (actors_overlap)
    const brief = openScene();
    Object.assign(brief.cast[0]!, { heightM: 1.1 });
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.1, description: 'A boy of 7.' });
    // side by side facing the lens, as their plan has them: their heads as far apart as their feet
    Object.assign(brief.shots[0]!, {
      description: `Wide: Mira and Pip stand by the kite. ${WORDS}`,
      layout: [
        { castId: MIRA, side: 'left', facing: 'camera' },
        { castId: PIP, side: 'right', facing: 'camera' },
      ],
    });
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -0.3, z: 0, facingDeg: 0 }, [PIP]: { x: 0.3, z: 0, facingDeg: 0 } },
        },
      },
    });
    const said = shotResults(doc)[0]!
      .issues.filter((i) => /of air between/.test(i.message))
      .map((i) => i.message);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(
      /move (Mira|Pip) about 0\.2\d m toward (Mira|Pip) across the frame \(x [+−]0\.2\d, z [+−]0\.0\d\), no nearer than 0\.35 m feet to feet \(nearer, they stand in one place\)$/,
    );
  });
});

describe('shotResults: two of its cast standing in one place', () => {
  // the hiking film's round 60, C2·S1: Rosie following Sammy up the trail, his walk started 0.2 m behind his mark, 0.34
  // m from her, "the pair overlap at the start of the trip", the blocking told only that they stand in the same place
  const MIRA = 'chr_0123456789mira';
  const PIP = 'chr_0123456789pipd';
  let said: ShotIssue[] = [];
  const overlaps = (mira: { x: number; toX?: number }, pip: { x: number; toX?: number }) => {
    const brief = openScene();
    brief.shots[0]!.description = 'Wide: Mira and Pip on the meadow.';
    const doc = SceneDoc.create({ empty: true });
    const mark = (m: { x: number; toX?: number }, facingDeg: number) =>
      m.toX === undefined
        ? { x: m.x, z: 0, facingDeg }
        : { x: m.x, z: 0, facingDeg: 90, pose: 'walk' as const, toX: m.toX, toZ: 0 };
    stageBrief(doc, brief, {
      blocking: { shots: { [SHOT_A]: { [MIRA]: mark(mira, 90), [PIP]: mark(pip, 270) } } },
    });
    said = shotResults(doc)[0]!.issues.filter((i) => i.code === 'actors_overlap');
    return said.map((i) => i.message);
  };

  it('says how far apart to move one of two standing in one place, and gives that move', () => {
    const close = overlaps({ x: -0.1 }, { x: 0.1 });
    expect(close).toHaveLength(1);
    const m =
      /^(?:Mira and Pip|Pip and Mira) stand in the same place in shot 'Shot 1': move (Mira|Pip) about (0\.\d\d) m away from (?:Mira|Pip) \(x ([+−])(\d\.\d\d), z [+−]0\.0\d\), 0\.45 m feet to feet$/.exec(
        close[0]!,
      );
    expect(m).not.toBeNull();
    // 0.2 m apart: 0.25 m more
    expect(Number(m![2])).toBeCloseTo(0.25, 1);
    const dx = (m![3] === '−' ? -1 : 1) * Number(m![4]);
    expect(said[0]!.fix).toEqual({
      castId: m![1] === 'Mira' ? MIRA : PIP,
      dx,
      dz: expect.any(Number),
      part: 'all',
    });
    // away from the other: Mira on the left moves left, Pip on the right moves right
    expect(Math.sign(dx)).toBe(m![1] === 'Mira' ? -1 : 1);
    // moved so: nothing more to say
    expect(
      m![1] === 'Mira' ? overlaps({ x: -0.1 + dx }, { x: 0.1 }) : overlaps({ x: -0.1 }, { x: 0.1 + dx }),
    ).toEqual([]);
  });

  it("moves the start of one's walk when the one it moves walks", () => {
    const start = overlaps({ x: -0.15, toX: -1.5 }, { x: 0.05, toX: 1.4 });
    expect(start).toHaveLength(1);
    expect(start[0]).toMatch(/: move (?:Mira|Pip)'s walk's start about 0\.\d\d m away from (?:Mira|Pip) /);
    expect(said[0]!.fix?.part).toBe('start');
  });
});

describe('shotResults: a hug that holds nothing', () => {
  // the hiking film's round 46, C2·S4: Sammy's hug of the pine on from C2·S2, re-marked 1.2 m off it beside Rosie,
  // staged upright hugging the air: "Opens upright, not braced", the blocking told only that the camera disagreed
  const MIRA = 'chr_0123456789mira';
  const PIP = 'chr_0123456789pipd';
  const empty = (mark: { x: number; z: number; facingDeg: number }, pineX = 1.5) => {
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, openScene(), {
      blocking: {
        pieces: [
          {
            id: 'pine',
            label: 'trail pine',
            model: 'tall_pine',
            x: pineX,
            z: -1,
            width: 0.6,
            depth: 0.6,
            height: 5,
          },
        ],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2, z: 0, facingDeg: 90 } },
          [SHOT_B]: { [MIRA]: { ...mark, pose: 'hug' } },
        },
      },
    });
    return shotResults(doc)[1]!
      .issues.filter((i) => i.code === 'plan_mismatch' && /hugs nothing/.test(i.message))
      .map((i) => i.message);
  };

  it('says who hugs nothing within reach, and where to stand at the nearest piece it could hold', () => {
    // facing the audience, the pine 1.4 m behind her
    const off = empty({ x: 0.5, z: 0, facingDeg: 0 });
    expect(off).toHaveLength(1);
    expect(off[0]).toMatch(
      /^Mira hugs nothing in shot 'Shot 2': its blocking poses Mira hugging, but nothing stands within reach of Mira's mark; the trail pine stands 1\.\d m from it: stand Mira at its bark, about \(x -?\d\.\d\d, z -?\d\.\d\d\), facingDeg -?\d+, or pose Mira otherwise$/,
    );
    // stood there, facing it: the hug holds the pine
    const m = off[0]!.match(/about \(x (-?\d\.\d\d), z (-?\d\.\d\d)\), facingDeg (-?\d+)/)!;
    expect(empty({ x: Number(m[1]), z: Number(m[2]), facingDeg: Number(m[3]) })).toEqual([]);
    // nothing to hold within 3 m: says so
    expect(empty({ x: 0.5, z: 0, facingDeg: 0 }, 6)).toEqual([
      "Mira hugs nothing in shot 'Shot 2': its blocking poses Mira hugging, but nothing stands within reach of Mira's mark; nothing Mira could hold stands within 3 m of it: pose Mira otherwise",
    ]);
  });
});

describe('shotResults: a sit with no seat', () => {
  // the hiking film's round 70, C2·S4 to S6: the blocking moved the root seat to a far corner of the set, and Sammy sat
  // on air three shots running ("Sammy sits on air"), the staging's warning never reaching the blocking
  const MIRA = 'chr_0123456789mira';
  const PIP = 'chr_0123456789pipd';
  const seated = (rockX: number | null) => {
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, openScene(), {
      blocking: {
        pieces:
          rockX === null
            ? []
            : [
                {
                  id: 'seat',
                  label: 'root seat',
                  model: 'rock',
                  x: rockX,
                  z: 0,
                  width: 0.55,
                  depth: 0.5,
                  height: 0.4,
                },
              ],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2, z: 0, facingDeg: 90 } },
          [SHOT_B]: { [MIRA]: { x: 0.5, z: 0, facingDeg: 0, pose: 'sit' } },
        },
      },
    });
    return shotResults(doc)[1]!
      .issues.filter((i) => i.code === 'plan_mismatch' && /sits on nothing/.test(i.message))
      .map((i) => i.message);
  };

  it('says who sits on nothing, the nearest seat beyond reach and where to stand it, else that none stands near', () => {
    // the seat 3 m off
    const far = seated(3.5);
    expect(far).toHaveLength(1);
    expect(far[0]).toMatch(
      /^Mira sits on nothing in shot 'Shot 2': its blocking poses Mira sitting, but no seat stands within reach of Mira's mark; the root seat stands 3\.\d m from where Mira sits, at \(x 3\.50, z 0\.00\): stand it under Mira, about \(x 0\.\d\d, z -?0\.\d\d\), or pose Mira sit_ground$/,
    );
    // stood where it says: she sits on it, nothing to say
    const m = far[0]!.match(/stand it under Mira, about \(x (-?\d\.\d\d), z (-?\d\.\d\d)\)/)!;
    expect(seated(Number(m[1]))).toEqual([]);
    // no seat in the set: says so
    expect(seated(null)).toEqual([
      expect.stringMatching(
        /; nothing of seat height stands near: stand a seat under Mira, about \(x 0\.\d\d, z -?0\.\d\d\), or pose Mira sit_ground$/,
      ),
    ]);
  });
});

describe('shotResults: what its words keep out of the frame by name', () => {
  // the hiking film's rounds 45 to 47, C2·S3: "no root or boulder in frame", the pine's root and the rock beside it
  // filling the right of Rosie's frame, the shot results saying nothing of it
  const MIRA = 'chr_0123456789mira';
  const PIP = 'chr_0123456789pipd';
  const kept = (words: string) => {
    const brief = openScene();
    brief.shots[0]!.description = `Wide: Mira and Pip stand on the meadow. ${words}`;
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        pieces: [
          {
            id: 'root',
            label: 'pine root',
            model: 'tree_root',
            x: 0,
            z: -1.5,
            width: 1.6,
            depth: 0.3,
            height: 0.4,
          },
          {
            id: 'pine',
            label: 'background pine',
            model: 'tall_pine',
            x: 1,
            z: -3,
            width: 0.6,
            depth: 0.6,
            height: 5,
          },
        ],
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
        },
      },
    });
    return shotResults(doc)[0]!
      .issues.filter((i) => i.code === 'plan_mismatch' && /out of the frame/.test(i.message))
      .map((i) => i.message);
  };

  it('names each set piece its words keep out by name that shows in the frame, and leaves the others', () => {
    const named = kept('No root or boulder in frame.');
    expect(named).toHaveLength(1);
    expect(named[0]).toMatch(
      /its words keep the root and the boulder out of the frame, and the pine root standing at \(x -?\d\.\d\d, z -?\d\.\d\d\) shows in it at its first frame, the camera at \(x -?\d+\.\d\d, z -?\d+\.\d\d\): move the cast so the camera's view of them passes clear of it$/,
    );
    // words that keep nothing out by name: nothing
    expect(kept('Soft background trunks behind them.')).toEqual([]);
  });
  it('names each set piece whose label holds a word its words list out of the frame, that word alone', () => {
    // round 53, C2·S3: "hero root, boulder and trunk out of frame", read as keeping props out only
    const listed = kept('Hero root, boulder and trunk out of frame, soft background trunks behind them.');
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatch(
      /its words keep props, the root, the boulder and the trunk out of the frame, and the pine root standing at \(x -?\d\.\d\d, z -?\d\.\d\d\) shows in it at its first frame/,
    );
    // the background pine, a trunk to the eye, holds no word they list
    expect(listed.join(' ')).not.toMatch(/background pine standing/);
  });
});

describe('shotResults: the surface its words end a walk on', () => {
  // the hiking film's round 48, C3·S7: "Sammy sets his leading boot flat on the far gravel", his walk kept to a step on
  // the footbridge's deck: "Sammy never reaches the far bank", the blocking told nothing
  const MIRA = 'chr_0123456789mira';
  const PIP = 'chr_0123456789pipd';
  const ends = (words: string, toX: number, bankX = 4.6, fromX = 1.5) => {
    const brief = openScene();
    brief.shots[0]!.description = `Wide: Mira crosses the footbridge. ${words}`;
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        pieces: [
          {
            id: 'bridge',
            label: 'footbridge',
            model: 'footbridge',
            x: 0,
            z: 0,
            width: 6.12,
            depth: 1.52,
            height: 1.9,
          },
          {
            id: 'bank',
            label: 'far gravel bank',
            model: 'rock',
            x: bankX,
            z: 0,
            width: 3,
            depth: 2.4,
            height: 0.3,
          },
        ],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: fromX, z: 0, facingDeg: 90, pose: 'walk', toX, toZ: 0 },
            [PIP]: { x: 5, z: 1.5, facingDeg: 270 },
          },
        },
      },
    });
    ended = shotResults(doc)[0]!.issues.filter(
      (i) => i.code === 'plan_mismatch' && /ends the walk/.test(i.message),
    );
    return ended.map((i) => i.message);
  };
  let ended: ShotIssue[] = [];

  it('says where the surface its words end a walk on begins, when it ends on another', () => {
    const short = ends('Mira steps off the last board onto the far gravel in one stride.', 2.4);
    expect(short).toHaveLength(1);
    expect(short[0]).toMatch(
      /^Mira ends the walk in shot 'Shot 1' on the footbridge, though its words set Mira on the far gravel bank, whose top it reaches about \d\.\d\d m further on, at \(x \d\.\d\d, z -?0\.\d\d\)$/,
    );
    // its fix: the walk's end on as far as that top is and a step more; ended there, nothing more to say
    const further = Number(/reaches about (\d\.\d\d) m/.exec(short[0]!)![1]);
    expect(ended[0]!.fix).toEqual({ castId: MIRA, dx: expect.any(Number), dz: 0, part: 'end' });
    expect(ended[0]!.fix!.dx).toBeCloseTo(further + 0.15, 2);
    expect(
      ends('Mira steps off the last board onto the far gravel in one stride.', 2.4 + ended[0]!.fix!.dx),
    ).toEqual([]);
    // ended on the ground short of the bank, a piece of the blocking: or move the bank back toward where it ends (round
    // 57's far gravel bank, laid past the end of a longer footbridge than the desk built)
    const ground = ends('Mira steps off the last board onto the far gravel in one stride.', 3.6, 6.2);
    expect(ground).toHaveLength(1);
    const m =
      /^Mira ends the walk in shot 'Shot 1' on the ground, though its words set Mira on the far gravel bank, whose top it reaches about (\d\.\d\d) m further on, at \(x \d\.\d\d, z -?0\.\d\d\); or move the far gravel bank, a piece of the blocking, (\d\.\d\d) m back toward where Mira ends the walk: its middle at about \(x (\d\.\d\d), z -?0\.\d\d\)$/.exec(
        ground[0]!,
      );
    expect(m).not.toBeNull();
    // a step past where its top begins, the bank's middle as far back
    expect(Number(m![2])).toBeCloseTo(Number(m![1]) + 0.15, 2);
    expect(Number(m![3])).toBeCloseTo(6.2 - Number(m![2]), 1);
    // walked on to it: nothing; words that end it on nothing named: nothing
    expect(ends('Mira steps off the last board onto the far gravel in one stride.', 4)).toEqual([]);
    expect(ends('Mira walks on, smiling.', 2.4)).toEqual([]);
  });

  it('says where to start a walk its words keep to a step, for the step to end on the surface they name', () => {
    // round 59's C3·S3: Rosie marked inside the end of the footbridge and walked on to the far gravel, her walk kept to
    // a step on its deck, told only where the gravel's top begins further on
    const words = 'Mira takes one boot-length step frame right onto the far gravel.';
    const kept = ends(words, 4.6);
    expect(kept).toHaveLength(1);
    const m =
      /^Mira ends the walk in shot 'Shot 1' on the footbridge, though its words set Mira on the far gravel bank, whose top it reaches about (\d\.\d\d) m further on, at \(x \d\.\d\d, z -?0\.\d\d\); its words keep the walk to one step \("one boot-length step frame right onto the far gravel"\), so start it (\d\.\d\d) m further on, at about \(x (\d\.\d\d), z -?0\.\d\d\), for it to end at about \(x (\d\.\d\d), z -?0\.\d\d\)$/.exec(
        kept[0]!,
      );
    expect(m).not.toBeNull();
    // a step past where its top begins, the step as long as its words keep it (0.4 of Mira's 1.28 m)
    expect(Number(m![2])).toBeCloseTo(Number(m![1]) + 0.15, 2);
    expect(Number(m![3])).toBeCloseTo(1.5 + Number(m![2]), 1);
    expect(Number(m![4]) - Number(m![3])).toBeCloseTo(0.4 * 1.28, 1);
    // its fix: the whole walk on as far; started there, the step ends on it
    expect(ended[0]!.fix).toEqual({ castId: MIRA, dx: Number(m![2]), dz: 0, part: 'all' });
    expect(ends(words, 4.6, 4.6, Number(m![3]))).toEqual([]);
  });

  it("takes the surface a walk's words name last for where it ends", () => {
    // round 60's C3·S4: "both boots on the near gravel … settles until both feet are flat on the deck", the near gravel
    // the shot opens on taken for where the walk ends, his walk kept to a step 1.7 m short of the footbridge
    const words =
      'Mira opens with both boots on the far gravel. She lowers her lifted boot onto the first board and settles until both feet are flat on the deck.';
    const short = ends(words, 4.2, 4.6, 4.8);
    expect(short).toHaveLength(1);
    const m =
      /^Mira ends the walk in shot 'Shot 1' on the far gravel bank, though its words set Mira on the footbridge, whose top it reaches about (\d\.\d\d) m further on, at \(x (\d\.\d\d), z -?0\.\d\d\)$/.exec(
        short[0]!,
      );
    expect(m).not.toBeNull();
    // the deck's end, 3.06 m from the bridge's middle
    expect(Number(m![2])).toBeCloseTo(3.06, 0);
    expect(ended[0]!.fix).toEqual({ castId: MIRA, dx: expect.any(Number), dz: 0, part: 'end' });
    expect(ended[0]!.fix!.dx).toBeCloseTo(-(Number(m![1]) + 0.15), 2);
    expect(ends(words, 4.2 + ended[0]!.fix!.dx, 4.6, 4.8)).toEqual([]);
  });

  it("takes the words after another's name in a sentence for that one's", () => {
    // Pip waits on the deck; Mira's walk ends on the far gravel
    const theirs = 'Mira walks onto the far gravel while Pip waits on the deck.';
    expect(ends(theirs, 4.6)).toEqual([]);
    expect(ends(theirs, 2.4)).toEqual([
      expect.stringMatching(
        /^Mira ends the walk in shot 'Shot 1' on the footbridge, though its words set Mira on the far gravel bank, whose/,
      ),
    ]);
  });

  it('says a walk ends with a boot on the edge of the surface its words name, and how far on both boots stand on it', () => {
    // round 60's C3·S7: a step ending 8 cm past the end of the footbridge's deck, "still standing on the last boards
    // with the deck rail behind his legs"
    const words = 'Mira steps off the last board onto the far gravel in one stride.';
    const edge = ends(words, 3.35);
    expect(edge).toHaveLength(1);
    const m =
      /^Mira ends the walk in shot 'Shot 1' with a boot on the edge of the far gravel bank, the other on (?:the footbridge|the ground), though its words set Mira on the far gravel bank: end it about (0\.\d\d) m further on, at about \(x (\d\.\d\d), z -?0\.\d\d\), both boots on it$/.exec(
        edge[0]!,
      );
    expect(m).not.toBeNull();
    // a boot (0.15 m) back along the walk on it
    expect(Number(m![1])).toBeGreaterThan(0);
    expect(Number(m![1])).toBeLessThanOrEqual(0.15);
    expect(ended[0]!.fix).toEqual({ castId: MIRA, dx: Number(m![1]), dz: 0, part: 'end' });
    expect(ends(words, 3.35 + ended[0]!.fix!.dx)).toEqual([]);
    // kept to a step: the whole step on as far
    const step = 'Mira takes one boot-length step frame right onto the far gravel.';
    const kept = ends(step, 4.6, 4.6, 2.84);
    expect(kept).toHaveLength(1);
    const k =
      /^Mira ends the walk in shot 'Shot 1' with a boot on the edge of the far gravel bank, the other on (?:the footbridge|the ground), though its words set Mira on the far gravel bank; its words keep the walk to one step \("one boot-length step frame right onto the far gravel"\), so start it (0\.\d\d) m further on, at about \(x (\d\.\d\d), z -?0\.\d\d\), for it to end at about \(x (\d\.\d\d), z -?0\.\d\d\)$/.exec(
        kept[0]!,
      );
    expect(k).not.toBeNull();
    expect(ended[0]!.fix).toEqual({ castId: MIRA, dx: Number(k![1]), dz: 0, part: 'all' });
    expect(ends(step, 4.6, 4.6, 2.84 + ended[0]!.fix!.dx)).toEqual([]);
    // both boots on it: nothing
    expect(ends(words, 3.6)).toEqual([]);
  });

  // round 56's C3·S1: "Sammy frame LEFT on the NEAR GRAVEL, clearly off the deck", marked inside the end of the
  // footbridge's deck: "Sammy is on the deck, not on the near gravel"
  let stood: ShotIssue[] = [];
  const stands = (words: string, x: number, bankX = 4.6) => {
    const brief = openScene();
    brief.shots[0]!.description = `Wide: the footbridge. ${words}`;
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        pieces: [
          {
            id: 'bridge',
            label: 'footbridge',
            model: 'footbridge',
            x: 0,
            z: 0,
            width: 6.12,
            depth: 1.52,
            height: 1.9,
          },
          {
            id: 'bank',
            label: 'far gravel bank',
            model: 'rock',
            x: bankX,
            z: 0,
            width: 3,
            depth: 2.4,
            height: 0.3,
          },
        ],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x, z: 0, facingDeg: 90 },
            [PIP]: { x: 5, z: 1.5, facingDeg: 270 },
          },
        },
      },
    });
    stood = shotResults(doc)[0]!.issues.filter(
      (i) => i.code === 'plan_mismatch' && /^Mira stands in shot/.test(i.message),
    );
    return stood.map((i) => i.message);
  };

  it('says where one who stands should stand on the surface its words set it on, when it stands on another', () => {
    const deck = stands('Mira waits on the far gravel, clearly off the deck.', 1.5);
    expect(deck).toHaveLength(1);
    expect(deck[0]).toMatch(
      /^Mira stands in shot 'Shot 1' on the footbridge, 0\.\d\d m up, though its words set Mira on the far gravel bank, whose top begins about 1\.\d\d m away: stand Mira at about \(x (\d\.\d\d), z -?0\.\d\d\)$/,
    );
    // off the deck's end (3.06 m from the bridge's middle), along its length
    const there = Number(/\(x (\d\.\d\d)/.exec(deck[0]!)![1]);
    expect(there).toBeGreaterThan(3.1);
    // its fix: the mark moved there; stood there, nothing more to say
    expect(stood[0]!.fix).toEqual({ castId: MIRA, dx: expect.any(Number), dz: 0, part: 'all' });
    expect(1.5 + stood[0]!.fix!.dx).toBeCloseTo(there, 1);
    expect(stands('Mira waits on the far gravel, clearly off the deck.', 1.5 + stood[0]!.fix!.dx)).toEqual(
      [],
    );
    // on the ground beside the bank, a piece of the blocking: or move the bank toward her
    const ground = stands('Mira waits on the far gravel, clearly off the deck.', 3.6, 6.2);
    expect(ground).toHaveLength(1);
    const m =
      /^Mira stands in shot 'Shot 1' on the ground, though its words set Mira on the far gravel bank, whose top begins about (\d\.\d\d) m away: stand Mira at about \(x \d\.\d\d, z -?\d\.\d\d\); or move the far gravel bank, a piece of the blocking, (\d\.\d\d) m toward Mira: its middle at about \(x (\d\.\d\d), z -?\d\.\d\d\)$/.exec(
        ground[0]!,
      );
    expect(m).not.toBeNull();
    expect(Number(m![2])).toBeCloseTo(Number(m![1]) + 0.15, 2);
    expect(Number(m![3])).toBeLessThan(6.2);
    // a deck's words name the one footbridge (round 57's C3·S1: "Rosie on the LAST BOARDS inside the RIGHT THIRD"),
    // which stays where it is: no move of it said
    const boards = stands('Mira waits on the last boards inside the right third, looking back.', 3.6, 6.2);
    expect(boards).toHaveLength(1);
    expect(boards[0]).toMatch(
      /^Mira stands in shot 'Shot 1' on the ground, though its words set Mira on the footbridge, whose top begins about 0\.\d\d m away: stand Mira at about \(x (2\.\d\d), z -?0\.\d\d\)$/,
    );
    expect(Number(/\(x (\d\.\d\d)/.exec(boards[0]!)![1])).toBeLessThan(3.06);
    expect(stands('Mira waits, her trailing boot on the last board.', 3.6, 6.2)).toEqual([]);
    // words naming a label too: the label's (round 57's C3·S3, "Rosie starts with both boots on the last boards … one
    // boot-length step frame right onto the far gravel")
    const both = stands(
      'Mira starts with both boots on the last boards, then Mira takes one boot-length step frame right onto the far gravel.',
      3.6,
      6.2,
    );
    expect(both).toHaveLength(1);
    expect(both[0]).toMatch(/though its words set Mira on the far gravel bank, whose top begins about/);
    expect(stands('Mira waits on the deck.', 1.5)).toEqual([]);
    // stood on it: nothing; a part of Mira set on it, or the words of another: nothing
    expect(stands('Mira waits on the far gravel, clearly off the deck.', 4.5)).toEqual([]);
    expect(stands('Mira waits, her front boot on the far gravel.', 1.5)).toEqual([]);
    expect(stands('Pip waits on the far gravel. Mira watches him.', 1.5)).toEqual([]);
  });
});

describe('shotResults: two walking abreast whose plan crosses them side by side', () => {
  // the hiking film's round 70, C2·S7: "Rosie left-of-centre and Sammy right-of-centre at exactly the same camera
  // depth … both in clean three-quarter profile toward frame right", blocked abreast and led from ahead: "Closing walk
  // goes toward the lens, not left to right"
  const MIRA = 'chr_0123456789mira';
  const PIP = 'chr_0123456789pipd';
  const walked = (
    mira: [number, number],
    pip: [number, number],
    o: { facing?: 'right' | 'camera'; pipWalk?: number } = {},
  ) => {
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      description: 'Wide two-shot: Mira and Pip walk up the trail side by side.',
      action: 'Both walk left to right in step.',
      // the two alone, as round 70's pair (not the kite)
      elementIds: [],
      framing: 'wide',
      move: 'tracking_follow',
      movement: 'tracking',
      layout: [
        { castId: MIRA, side: 'left', facing: o.facing ?? 'right' },
        { castId: PIP, side: 'right', facing: o.facing ?? 'right' },
      ],
    });
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: mira[0], z: mira[1], facingDeg: 90, pose: 'walk', toX: mira[0] + 2.8, toZ: mira[1] },
            [PIP]: {
              x: pip[0],
              z: pip[1],
              facingDeg: 90,
              pose: 'walk',
              toX: pip[0] + (o.pipWalk ?? 2.8),
              toZ: pip[1],
            },
          },
        },
      },
    });
    const r = shotResults(doc)[0]!;
    // how each faces on screen at the shot's first frame (rideo's six facings)
    const s = hostShots(doc, brief.id).get(SHOT_A)!;
    const facings = shotLayout(doc, s, s.frame_start)
      .filter((e) => e.actor)
      .map((e) => viewFacing(e));
    return { r, facings, said: r.issues.filter((i) => /walk abreast/.test(i.message)) };
  };

  it('walks the one its plan puts ahead onto the line of the other, and then a camera beside them crosses them', () => {
    const abreast = walked([-1.5, 0.5], [-1.4, 0.1]);
    // led from ahead: both turned to the lens
    expect(abreast.facings).toEqual(['camera_right', 'camera_right']);
    expect(abreast.said).toHaveLength(1);
    expect(abreast.said[0]!.message).toMatch(
      /Mira and Pip walk abreast, .* walk Pip \d\.\d\d m ahead of Mira, on Mira's line \(x \+\d\.\d\d, z \+\d\.\d\d\)/,
    );
    const fix = abreast.said[0]!.fix!;
    expect(fix).toMatchObject({ castId: PIP, part: 'all' });
    // moved as it says: in single file, filmed from beside them, both in profile toward frame right
    const filed = walked([-1.5, 0.5], [-1.4 + fix.dx, 0.1 + fix.dz]);
    expect(filed.said).toEqual([]);
    expect(filed.facings).toEqual(['right', 'right']);
  });

  it('says nothing of a pair in single file, two walks unalike, nor a plan that faces them to the lens', () => {
    expect(walked([-1.5, 0.5], [-0.8, 0.5]).said).toEqual([]);
    expect(walked([-1.5, 0.5], [-1.4, 0.1], { pipWalk: 1 }).said).toEqual([]);
    expect(walked([-1.5, 0.5], [-1.4, 0.1], { facing: 'camera' }).said).toEqual([]);
  });
});
