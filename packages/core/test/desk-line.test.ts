import { describe, expect, it } from 'vitest';
import type { SceneDoc } from '../src/doc/scene-doc';
import type { DeskAngle, ShotData } from '../src/doc/types';
import { DeskScene, viewFromPose, type CameraView } from '../src/desk/layout';
import { clearView, lineSide, solveCamera } from '../src/desk/solver';
import { getShots, setShots } from '../src/desk/shots';
import { crossesLine, enforceLine, lineCarried, lineOfAction, mirrorPose } from '../src/desk/line';
import {
  fitShotToPlan,
  layoutView,
  planAgreement,
  planFit,
  planFitRank,
  shotLayout,
  type ShotLayoutEntry,
} from '../src/desk/plan';
import { backgroundNamed, checkShots } from '../src/desk/checks';
import { createFCurve, insertKeyframe } from '../src/anim/fcurve';
import { createCube } from '../src/mesh/primitives';
import { DESK_PROPS } from '../src/desk/props';
import { deskDoc, ed, expectNear, landmark, rideo, rideoCamera, standIn } from './desk-fixtures';

/*
 * The 180° line and planned layouts against rideo's enforceLine and fitBlockingToPlan (values frozen
 * from running rideo on the same blocking): cuts that crossed the line are mirrored back, orbits
 * keep crossing it, and a shot's camera is refitted to the direction that agrees with its plan.
 */

type Shot = Partial<ShotData> & Pick<ShotData, 'name' | 'frame_start' | 'frame_end'>;

/** Ada at x −0.8 and Ben (1.8 m) at x 0.8 facing each other, rideo's two-shot blocking. */
function pair() {
  const doc = deskDoc();
  const A = standIn(doc, 'Ada', -0.8, 0, 90);
  const B = standIn(doc, 'Ben', 0.8, 0, 270, 1.8);
  return { doc, A, B };
}

function store(doc: SceneDoc, list: Shot[]): Record<string, ShotData> {
  setShots(doc, list);
  return Object.fromEntries(getShots(doc).map((s) => [s.name, s]));
}

const viewAt = (doc: SceneDoc, cam: string, frame: number): CameraView =>
  new DeskScene(doc).camera(cam, frame)!;

/** The angle between where a view looks and the direction to `target` (rideo coordinates). */
function aimsAt(v: CameraView, target: number[]): number {
  const t = ed(target[0], target[1], target[2]);
  const d = t.map((x, i) => x - v.position[i]);
  const n = Math.hypot(...d);
  return Math.acos(Math.min(1, d.reduce((s, x, i) => s + x * v.forward[i], 0) / n));
}

/** rideo's crossed blocking: the pair wide; Ada close from the far side with a push; an orbit; Ben close with a dolly. */
function crossed() {
  const { doc, A, B } = pair();
  const s = store(doc, [
    {
      name: 'S1',
      camera: rideoCamera(doc, 'C1', [0, 1.674, 5.213], [0, 0.9, 0], 24),
      frame_start: 1,
      frame_end: 24,
      framing: 'wide',
      subjects: [A, B],
    },
    {
      name: 'S2',
      camera: rideoCamera(doc, 'C2', [0.747, 1.581, -1.083], [-0.8, 1.564, 0], 85),
      frame_start: 25,
      frame_end: 48,
      framing: 'close_up',
      angle: 'three_quarter_left',
      move: 'push_in',
      subjects: [A],
    },
    {
      name: 'S3',
      camera: rideoCamera(doc, 'C3', [0, 1.674, -2.256], [0, 1.296, 0], 35),
      frame_start: 49,
      frame_end: 72,
      framing: 'medium',
      angle: 'back',
      move: 'orbit_left',
      subjects: [A, B],
    },
    {
      name: 'S4',
      camera: rideoCamera(doc, 'C4', [-0.838, 1.674, -1.147], [0.8, 1.656, 0], 85),
      frame_start: 73,
      frame_end: 96,
      framing: 'close_up',
      angle: 'three_quarter_right',
      move: 'dolly_left',
      subjects: [B],
    },
  ]);
  return { doc, A, B, s };
}

/** Keys an object's location through rideo points (x, y, z) at frames (linear between them). */
function keyPath(doc: SceneDoc, id: string, keys: [number, number, number, number][]): void {
  for (let i = 0; i < 3; i++) {
    let fc = createFCurve({ target_type: 'object', target_id: id, path: 'location', index: i });
    for (const [f, x, y, z] of keys) fc = insertKeyframe(fc, f, ed(x, y, z)[i], 'LINEAR');
    doc.setFCurve(fc);
  }
}

describe('the 180° line', () => {
  it("flags the cuts that crossed it (orbits cross it by design), as rideo's blockingIssues", () => {
    const { doc, A, B, s } = crossed();
    const scene = new DeskScene(doc);
    const line = lineOfAction(scene);
    expect(line).toEqual({ a: A, b: B, side: 1 });
    expect(['S1', 'S2', 'S3', 'S4'].map((n) => crossesLine(scene, line, s[n]))).toEqual([
      false,
      true,
      false,
      true,
    ]);
    const crossings = checkShots(doc).issues.filter((i) => i.code === 'line_crossed');
    expect(crossings.map((i) => i.shot)).toEqual([s.S2.id, s.S4.id]);
  });

  it("mirrors the crossed cuts back over the line (rideo's enforceLine) and keys their moves again", () => {
    const { doc, s } = crossed();
    expect(enforceLine(doc)).toEqual({ mirrored: [s.S2.id, s.S4.id] });
    // rideo's positions after enforceLine
    const after = (name: string, frame: number) => rideo(viewAt(doc, s[name].camera!, frame).position);
    expectNear(after('S1', 1), [0, 1.674, 5.213], 1.5e-3, 'S1 kept');
    expectNear(after('S2', 25), [0.747, 1.581, 1.083], 1.5e-3, 'S2 mirrored');
    expect(aimsAt(viewAt(doc, s.S2.camera!, 25), [-0.8, 1.564, 0])).toBeLessThan(1e-3);
    // the push in, from the mirrored start: where rideo's mirrored push ends
    expectNear(after('S2', 48), [0.206, 1.575, 0.704], 1.5e-3, 'S2 push end');
    expectNear(after('S3', 49), [0, 1.674, -2.256], 1.5e-3, 'S3 orbit kept');
    expectNear(after('S4', 73), [-0.838, 1.674, 1.147], 1.5e-3, 'S4 mirrored');
    expect(aimsAt(viewAt(doc, s.S4.camera!, 73), [0.8, 1.656, 0])).toBeLessThan(1e-3);
    // the dolly stays a dolly to the left on screen (rideo would call the mirrored move dolly_right)
    const start = viewAt(doc, s.S4.camera!, 73);
    const end = viewAt(doc, s.S4.camera!, 96);
    const moved = end.position.map((p, i) => p - start.position[i]);
    expect(moved.reduce((acc, d, i) => acc + d * start.right[i], 0)).toBeCloseTo(-1.5, 3); // rideo's moves land on the millimetre
    expect(getShots(doc).find((x) => x.name === 'S4')!.move).toBe('dolly_left');
    expect(checkShots(doc).issues.filter((i) => i.code === 'line_crossed')).toEqual([]);
    // enforcing again changes nothing
    expect(enforceLine(doc)).toEqual({ mirrored: [] });
  });

  it('lets a planned layout win over the line', () => {
    const { doc, A, s } = crossed();
    const shots = getShots(doc);
    // the plan wants Ada centred, facing the camera: what the crossed camera of S2 shows
    shots[1] = { ...shots[1], layout: [{ subject: A, side: 'centre', facing: 'camera' }] };
    setShots(doc, shots);
    expect(enforceLine(doc)).toEqual({ mirrored: [s.S4.id] });
    expect(enforceLine(doc, undefined, { respectPlan: false })).toEqual({ mirrored: [s.S2.id] });
    // only the shots named
    const again = crossed();
    expect(enforceLine(again.doc, ['S4'])).toEqual({ mirrored: [again.s.S4.id] });
  });

  it("takes the pair from the shots it is given, as rideo's lineOfAction", () => {
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', -0.8, 0, 90);
    const B = standIn(doc, 'Ben', 0.8, 0, 270);
    const C = standIn(doc, 'Cy', 0, 2, 180);
    store(doc, [
      { name: 'S1', frame_start: 1, frame_end: 24, subjects: [A, C] },
      { name: 'S2', frame_start: 25, frame_end: 48, subjects: [A, B] },
      { name: 'S3', frame_start: 49, frame_end: 72, subjects: [A, B] },
    ]);
    const scene = new DeskScene(doc);
    const all = getShots(doc);
    // the scene's pair shares the most shots; a solve that has placed only the first shot uses its own
    expect(lineOfAction(scene)).toMatchObject({ a: A, b: B });
    expect(lineOfAction(scene, all.slice(0, 1))).toMatchObject({ a: A, b: C });
    // a single shot with the pair and no camera yet: the side facing the front of the set (+z)
    const line = lineOfAction(scene, [{ ...all[1], camera: null }])!;
    const front = ed(0, 0, 5);
    expect(line).toMatchObject({ a: A, b: B });
    const pts = [scene.subject(A, 25)!.feet, scene.subject(B, 25)!.feet];
    expect(lineSide(pts[0], pts[1], front)).toBe(line.side);
  });

  it("mirrors a pose across the pair's floor line", () => {
    const p = mirrorPose([-1, 0, 0], [1, 0, 0], { position: [0.5, -2, 1.6], target: [0, 1, 1.2], lens: 50 });
    expect(p.position).toEqual([0.5, 2, 1.6]);
    expect(p.target).toEqual([0, -1, 1.2]);
    expect(p.lens).toBe(50);
  });
});

describe('planned layouts', () => {
  /** rideo's planned shots, cameras where rideo's solver placed them from the default specs. */
  function planned() {
    const { doc, A, B } = pair();
    const cam = (name: string, pos: number[], target: number[], lens: number) =>
      rideoCamera(doc, name, pos, target, lens);
    const s = store(doc, [
      {
        name: 'S1',
        camera: cam('C1', [0, 1.674, 2.256], [0, 1.296, 0], 35),
        frame_start: 1,
        frame_end: 24,
        framing: 'medium',
        subjects: [A, B],
        layout: [
          { subject: A, side: 'left', facing: 'right' },
          { subject: B, side: 'right', facing: 'left' },
        ],
      },
      {
        name: 'S2',
        camera: cam('C2', [0, 1.674, 2.256], [0, 1.296, 0], 35),
        frame_start: 25,
        frame_end: 48,
        framing: 'medium',
        subjects: [A, B],
        layout: [
          { subject: A, side: 'right', facing: 'left' },
          { subject: B, side: 'left', facing: 'right' },
        ],
      },
      {
        name: 'S3',
        camera: cam('C3', [0.747, 1.581, -1.083], [-0.8, 1.564, 0], 85),
        frame_start: 49,
        frame_end: 72,
        framing: 'close_up',
        subjects: [A],
        layout: [{ subject: A, side: 'centre', facing: 'camera' }],
      },
      {
        name: 'S4',
        camera: cam('C4', [0.945, 1.581, 1.222], [-0.8, 1.224, 0], 35),
        frame_start: 73,
        frame_end: 96,
        framing: 'medium',
        subjects: [A],
        layout: [{ subject: A, side: 'centre', facing: 'away' }],
      },
      {
        name: 'S5',
        camera: cam('C5', [-1.382, 1.462, 0.339], [0.8, 1.674, 0], 50),
        frame_start: 97,
        frame_end: 120,
        framing: 'over_shoulder',
        subjects: [A, B],
        layout: [{ subject: B, side: 'right', facing: 'camera' }],
      },
    ]);
    return { doc, A, B, s };
  }

  it("scores each camera against its plan as rideo's planAgreement", () => {
    const { doc, s } = planned();
    const golden: Record<string, [boolean, number, string[]]> = {
      S1: [true, 6, []],
      S2: [
        false,
        -2,
        [
          'Ada is left of frame, not right of frame',
          'Ada faces right, not left',
          'Ben is right of frame, not left of frame',
          'Ben faces left, not right',
          'Ben is not left of Ada',
        ],
      ],
      S3: [true, 3, []],
      S4: [false, 2, ['Ada faces camera right, not away']],
      S5: [false, 1, ['Ben is in the centre, not right of frame']],
    };
    for (const [name, [agrees, score, misses]] of Object.entries(golden)) {
      const shot = s[name];
      const a = planAgreement(shotLayout(doc, shot, shot.frame_start), shot.layout);
      expect({ agrees: a.agrees, score: a.score, misses: a.misses }, name).toEqual({ agrees, score, misses });
    }
    // no camera: every planned subject mismatched
    expect(planAgreement(null, s.S1.layout)).toMatchObject({
      agrees: false,
      misses: ['the shot has no camera'],
    });
    expect(planAgreement([], [])).toEqual({ agrees: true, score: 0, misses: [], mismatched: [], facings: 0 });
  });

  it("refits the cameras that disagree to the direction rideo's fitBlockingToPlan picks", () => {
    const { doc, s } = planned();
    const golden: Record<
      string,
      { angle: DeskAngle; pos: number[]; target: number[]; score: number } | null
    > = {
      S1: null,
      S2: { angle: 'back', pos: [0, 1.674, -2.256], target: [0, 1.296, 0], score: 6 },
      S3: null,
      S4: { angle: 'back', pos: [-2.931, 1.581, 0], target: [-0.8, 1.224, 0], score: 3 },
      S5: { angle: 'three_quarter_right', pos: [-1.875, 1.674, 2.678], target: [0, 1.584, 0], score: 3 },
    };
    const scene = new DeskScene(doc);
    getShots(doc).forEach((shot, index) => {
      const fit = planFit(scene, shot, index)!;
      const g = golden[shot.name];
      expect(fit.agreement.agrees, shot.name).toBe(true);
      if (!g) {
        expect(fit.spec, shot.name).toBeNull();
        return;
      }
      expect(fit.own.agrees, shot.name).toBe(false);
      expect(fit.spec!.angle, shot.name).toBe(g.angle);
      expectNear(rideo(fit.solved!.position), g.pos, 1.5e-3, `${shot.name} position`);
      expectNear(rideo(fit.solved!.target), g.target, 1.5e-3, `${shot.name} target`);
      expect(fit.agreement.score, shot.name).toBe(g.score);
    });
    // without a plan there is nothing to fit
    expect(planFit(scene, { ...s.S1, layout: [] }, 0)).toBeNull();
  });

  it('turns a shot that is not an over-the-shoulder into one only when that agrees with the plan', () => {
    const fit = (a: number[], b: number[], plan: [string, string][]) => {
      const doc = deskDoc();
      const A = standIn(doc, 'Ada', a[0], a[1], a[2]);
      const B = standIn(doc, 'Ben', b[0], b[1], b[2]);
      const ids = [A, B];
      setShots(doc, [
        {
          name: 'S',
          frame_start: 1,
          frame_end: 24,
          framing: 'medium',
          angle: 'front',
          subjects: ids,
          layout: plan.map(([side, facing], i) => ({
            subject: ids[i],
            side: side as 'left',
            facing: facing as 'camera',
          })),
        },
      ]);
      const scene = new DeskScene(doc);
      const shot = getShots(doc)[0];
      const shoulder = (subjects: string[]) => {
        const c = solveCamera(
          scene,
          { framing: 'medium', angle: 'over_shoulder', height: 'eye', move: null, lens_mm: 35, subjects },
          1,
        );
        const view = viewFromPose(c.position, c.target, c.lens_mm, scene.aspect);
        return planAgreement(layoutView(scene, shot, 1, view)!.subjects, shot.layout);
      };
      return { result: planFit(scene, shot, 0)!, overBen: shoulder([B, A]), overAda: shoulder([A, B]) };
    };
    // no camera meets this plan; the shoulder over Ben comes closest (5) but still disagrees, so the
    // best standard angle stays (rideo keeps the front, 4) and the shot stays a medium front shot
    const near = fit(
      [1.7, -0.5, 45],
      [1, 0.6, 90],
      [
        ['centre', 'camera'],
        ['left', 'camera'],
      ],
    );
    expect(near.overBen).toMatchObject({ agrees: false, score: 5 });
    expect(near.result.agreement).toMatchObject({ agrees: false, score: 4 });
    expect(near.result.spec!.angle).toBe('front');
    // here only the shoulder over Ada agrees: it is taken
    const only = fit(
      [-1, 1, 135],
      [-0.3, -0.1, 225],
      [
        ['left', 'right'],
        ['centre', 'left'],
      ],
    );
    expect(only.overAda.agrees).toBe(true);
    expect(only.result.agreement.agrees).toBe(true);
    expect(only.result.spec!.angle).toBe('over_shoulder');
  });

  it('keeps an over-the-shoulder shot one unless another angle agrees with the plan outright', () => {
    const fit = (a: number[], b: number[], plan: [string, string][]) => {
      const doc = deskDoc();
      const A = standIn(doc, 'Ada', a[0], a[1], a[2]);
      const B = standIn(doc, 'Ben', b[0], b[1], b[2]);
      const ids = [A, B];
      setShots(doc, [
        {
          name: 'S',
          frame_start: 1,
          frame_end: 24,
          framing: 'over_shoulder',
          subjects: ids,
          layout: plan.map(([side, facing], i) => ({
            subject: ids[i],
            side: side as 'left',
            facing: facing as 'camera',
          })),
        },
      ]);
      return planFit(new DeskScene(doc), getShots(doc)[0], 0)!;
    };
    // the plan has them face each other; they face the audience: no camera agrees, and the front would
    // come closest (rideo's choice, a flat two-shot): the shot stays over a shoulder
    const facingOut = fit(
      [-0.8, 0, 0],
      [0.8, 0, 0],
      [
        ['left', 'right'],
        ['right', 'left'],
      ],
    );
    expect(facingOut.agreement.agrees).toBe(false);
    expect(facingOut.spec!.angle).toBe('over_shoulder');
    // a plan the front meets outright: the front is taken
    const front = fit(
      [-0.8, 0, 0],
      [0.8, 0, 0],
      [
        ['left', 'camera'],
        ['right', 'camera'],
      ],
    );
    expect(front.agreement.agrees).toBe(true);
    expect(front.spec!.angle).toBe('front');
  });

  it("keeps a composed over-the-shoulder shot (a host's previz) on its shoulders even when the front agrees", () => {
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', -0.8, 0, 0);
    const B = standIn(doc, 'Ben', 0.8, 0, 0);
    setShots(doc, [
      {
        name: 'S',
        frame_start: 1,
        frame_end: 24,
        framing: 'over_shoulder',
        subjects: [A, B],
        layout: [
          { subject: A, side: 'left', facing: 'camera' },
          { subject: B, side: 'right', facing: 'camera' },
        ],
      },
    ]);
    const shot = getShots(doc)[0];
    expect(planFit(new DeskScene(doc), shot, 0)!.spec!.angle).toBe('front');
    const composed = planFit(new DeskScene(doc), shot, 0, { compose: true })!;
    expect(composed.spec?.angle ?? 'over_shoulder').toBe('over_shoulder');
  });

  it('writes the refitted camera and the angle it took', () => {
    const { doc, s } = planned();
    expect(fitShotToPlan(doc, s.S1)).toMatchObject({ changed: false, agreement: { agrees: true } });
    expect(fitShotToPlan(doc, s.S2)).toMatchObject({ changed: true, agreement: { agrees: true, score: 6 } });
    expectNear(rideo(viewAt(doc, s.S2.camera!, 25).position), [0, 1.674, -2.256], 1.5e-3, 'S2 camera');
    expect(getShots(doc).find((x) => x.name === 'S2')!.angle).toBe('back');
    // the plan is met: no plan_mismatch left for the refitted shot
    const mismatches = checkShots(doc)
      .issues.filter((i) => i.code === 'plan_mismatch')
      .map((i) => i.shot);
    expect(mismatches).not.toContain(s.S2.id);
    expect(mismatches).toEqual(expect.arrayContaining([s.S4.id, s.S5.id]));
  });

  it('moves with a pair that swap sides in a shot, and not with a camera that crosses on its own', () => {
    const { doc, A, B } = pair();
    // S1: Ada walks from Ben's left past his front to his right, the camera still at the front of the set;
    // S2: the pair from the same place; S3: Ada alone from there
    keyPath(doc, A, [
      [1, -0.8, 0, 0],
      [24, 1.6, 0, 1.2],
    ]);
    const front = (name: string) => rideoCamera(doc, name, [0.4, 1.674, 5.2], [0.4, 0.9, 0.4], 35);
    const s = store(doc, [
      { name: 'S1', camera: front('C1'), frame_start: 1, frame_end: 24, framing: 'wide', subjects: [A, B] },
      { name: 'S2', camera: front('C2'), frame_start: 25, frame_end: 48, framing: 'wide', subjects: [A, B] },
      { name: 'S3', camera: front('C3'), frame_start: 49, frame_end: 72, framing: 'medium', subjects: [A] },
    ]);
    const scene = new DeskScene(doc);
    const line = lineOfAction(scene)!;
    expect(line.side).toBe(1);
    // the cut out of S1 keeps the side they ended on, turned over
    const carried = lineCarried(scene, line, getShots(doc), s.S2.frame_start)!;
    expect(carried.side).toBe(-1);
    expect(lineCarried(scene, line, getShots(doc), s.S1.frame_start)).toBe(line);
    // the same camera after the swap crosses the scene's first side, not the one carried
    expect(crossesLine(scene, line, s.S2)).toBe(true);
    expect(crossesLine(scene, carried, s.S2)).toBe(false);
    expect(checkShots(doc).issues.filter((i) => i.code === 'line_crossed')).toEqual([]);
    // an orbit that crosses on its own carries nothing over (the crossed blocking: S4 is still flagged)
    const orbit = crossed();
    const all = getShots(orbit.doc);
    const at = new DeskScene(orbit.doc);
    expect(lineCarried(at, lineOfAction(at), all, orbit.s.S4.frame_start)).toEqual(lineOfAction(at));
  });

  it('carries on the side a cut kept across it showed, flagging only the cut into it', () => {
    // the pair from the front of the set; then from behind it (a crossed cut kept so: a walk across the line filmed
    // from the audience's side, a plan that wins over the line); then from behind again
    const { doc, A, B } = pair();
    const at = (name: string, pos: number[], lens: number) => rideoCamera(doc, name, pos, [0, 0.9, 0], lens);
    const s = store(doc, [
      { name: 'S1', camera: at('C1', [0, 1.674, 5.2], 35), frame_start: 1, frame_end: 24, subjects: [A, B] },
      {
        name: 'S2',
        camera: at('C2', [0, 1.674, -5.2], 35),
        frame_start: 25,
        frame_end: 48,
        subjects: [A, B],
      },
      {
        name: 'S3',
        camera: at('C3', [0.4, 1.674, -4.8], 50),
        frame_start: 49,
        frame_end: 72,
        subjects: [A, B],
      },
    ]);
    const shots = getShots(doc);
    const scene = new DeskScene(doc);
    const line = lineOfAction(scene)!;
    expect(line.side).toBe(1);
    expect(lineCarried(scene, line, shots, s.S2.frame_start)).toBe(line);
    // the cut after the crossed one keeps the side it showed: no second jump
    const carried = lineCarried(scene, line, shots, s.S3.frame_start)!;
    expect(carried.side).toBe(-1);
    expect(crossesLine(scene, line, s.S3)).toBe(true);
    expect(crossesLine(scene, carried, s.S3)).toBe(false);
    expect(
      checkShots(doc)
        .issues.filter((i) => i.code === 'line_crossed')
        .map((i) => i.shot),
    ).toEqual([s.S2.id]);
  });

  it('flags a set piece its words put behind its subjects that shows nowhere behind them', () => {
    // round 26, C1·S4: "Pine wall and open sky fill the background", filmed looking out over the meadow
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', 0, 1, 90);
    landmark(doc, 'pine wall', 0, -2, 11, 1.2, 4.8);
    const notes = 'Medium of Ada pointing up the trail. Pine wall and open sky fill the background.';
    const shot = (camera: string) =>
      store(doc, [
        { name: 'S1', camera, frame_start: 1, frame_end: 24, framing: 'medium', subjects: [A], notes },
      ]).S1;
    const messages = () =>
      checkShots(doc)
        .issues.filter((i) => i.code === 'plan_mismatch')
        .map((i) => i.message);
    // from the meadow, looking at the pines: the wall behind her
    shot(rideoCamera(doc, 'C1', [0, 1.6, 5], [0, 1, 1], 50));
    expect(messages()).toEqual([]);
    // from the pines' side, looking out over the meadow: no wall behind her
    shot(rideoCamera(doc, 'C2', [0.5, 1.6, -1], [0, 1, 1], 50));
    expect(messages()).toEqual([
      "The camera of shot 'S1' disagrees with its plan: pine wall is not behind Ada",
    ]);
  });

  it.each([
    ['Pine wall and open sky fill the background.', true],
    ['Dense pine wall fills the whole background.', true],
    ['The background shows the pine wall and the trail.', true],
    ['Fern bank and dark trunks behind her.', false],
    // where the camera stands, and what is behind something else
    ['Medium full from the pine-wall side, 50 mm. Pine wall behind her.', false],
    ["Swung along the pine wall so the trunk reads behind Sammy's shoulder.", false],
  ])('reads the set pieces words put behind the subjects: %s', (words, named) => {
    expect(backgroundNamed(words, 'pine wall')).toBe(named);
  });

  it('flags one planned on one side who stands on the other at the first frame or the last: crossing the frame', () => {
    // Ada walks across a locked-off wide from its left to its right; her plan has her right of frame, as its last
    // frame shows her (the hiking film's round 26: Rosie walked in from the left to her mark at the right)
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', -2.5, 0, 90);
    keyPath(doc, A, [
      [1, -2.5, 0, 0],
      [24, 2.5, 0, 0],
    ]);
    store(doc, [
      {
        name: 'S1',
        camera: rideoCamera(doc, 'C1', [0, 1.674, 6], [0, 0.9, 0], 24),
        frame_start: 1,
        frame_end: 24,
        framing: 'wide',
        subjects: [A],
        layout: [{ subject: A, side: 'right', facing: 'right' }],
      },
    ]);
    const mismatches = () => checkShots(doc).issues.filter((i) => i.code === 'plan_mismatch');
    expect(mismatches().map((i) => [i.message, i.objects])).toEqual([
      [
        "The camera of shot 'S1' disagrees with its plan: Ada is left of frame at its first frame, not right of frame (crossing the frame)",
        [A],
      ],
    ]);
    // she starts on the right of frame and steps on along it: agreeing throughout
    keyPath(doc, A, [
      [1, 1.8, 0, 0],
      [24, 2.5, 0, 0],
    ]);
    expect(mismatches()).toEqual([]);
  });
});

describe("a host's previz: the plan's refit sees as well as the shot's own camera", () => {
  it("ranks a host's refits by their facings before their sides, a plain one by rideo's points", () => {
    // Ada planned left of frame facing right: her own camera sees her in profile but centred (a following camera
    // holds her so), a front view puts her on her third facing the lens
    const at = (
      side: ShotLayoutEntry['side'],
      facing: ShotLayoutEntry['facing'],
      x: number,
    ): ShotLayoutEntry => ({
      subject: 'ada',
      name: 'Ada',
      actor: true,
      x,
      y: 0,
      depth: 4,
      in_frame: true,
      side,
      facing,
      turn: null,
      depth_label: null,
      edge: null,
      to: null,
    });
    const plan = [{ subject: 'ada', side: 'left' as const, facing: 'right' as const }];
    const own = { in_frame: true, agreement: planAgreement([at('centre', 'right', 0.1)], plan) };
    const front = { in_frame: true, agreement: planAgreement([at('left', 'camera', -0.5)], plan) };
    expect([own.agreement.facings, front.agreement.facings]).toEqual([0, 1]);
    const ahead = (a: typeof own, b: typeof own, compose: boolean) => {
      const ra = planFitRank(a, compose);
      const rb = planFitRank(b, compose);
      const i = ra.findIndex((x, k) => x !== rb[k]);
      return i >= 0 && ra[i]! > rb[i]!;
    };
    // rideo's points take the third (2) over the facing (1); a host's previz keeps the face turned as planned
    expect(ahead(front, own, false)).toBe(true);
    expect(ahead(own, front, true)).toBe(true);
    // agreeing outright and in frame still come first
    const agrees = { in_frame: true, agreement: planAgreement([at('left', 'right', -0.5)], plan) };
    expect(ahead(agrees, own, true)).toBe(true);
    expect(ahead(own, { ...agrees, in_frame: false }, true)).toBe(true);
  });

  it("does not refit a host's single to a view down the line the cut into it carries", () => {
    // the hiking film's round 50, C3·S3: Rosie's one step off the footbridge toward Sammy's side of the line refitted to
    // a front view from the bridge's axis, the line of the pair running into the lens, "S3 abandons the shared station
    // and flips the axis"
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', 0, 0, 90);
    const B = standIn(doc, 'Ben', -3, 0, 90);
    const s = store(doc, [
      {
        name: 'S1',
        camera: rideoCamera(doc, 'C1', [-1.5, 1.5, 6], [-1.5, 0.9, 0], 35),
        frame_start: 1,
        frame_end: 24,
        subjects: [A, B],
      },
      {
        name: 'S2',
        camera: rideoCamera(doc, 'C2', [0, 1.5, 4.5], [0, 0.9, 0], 35),
        frame_start: 25,
        frame_end: 48,
        framing: 'full',
        subjects: [A],
        layout: [{ subject: A, side: 'centre', facing: 'camera' }],
      },
    ]);
    const scene = new DeskScene(doc);
    const [a, b] = [A, B].map((id) => scene.subject(id, 25)!.feet);
    const line = {
      a: [...a!],
      b: [...b!],
      side: lineSide(a!, b!, viewAt(doc, s.S1!.camera!, 1).position),
    } as never;
    // the angle (degrees) between where a camera looks and the pair's line, level
    const offLine = (p: Readonly<number[]>, t: Readonly<number[]>) => {
      const [ux, uy, vx, vy] = [b![0]! - a![0]!, b![1]! - a![1]!, t[0]! - p[0]!, t[1]! - p[1]!];
      return (
        (Math.acos(Math.abs(ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy))) * 180) / Math.PI
      );
    };
    // Ada faces along the line, away from Ben: her front, which the plan's "facing camera" asks for, is down the line
    const plain = planFit(scene, s.S2!, 1, { line })!;
    expect(plain.spec?.angle).toBe('front');
    expect(offLine(plain.solved!.position, plain.solved!.target)).toBeLessThan(5);
    // a host's previz takes no view within 15° of the line
    const composed = planFit(scene, s.S2!, 1, { line, compose: true })!;
    expect(composed.spec).not.toBeNull();
    expect(offLine(composed.solved!.position, composed.solved!.target)).toBeGreaterThan(15);
  });

  it('raises a refit to the planned facing over a fence that hides her legs from it, so it sees her whole', () => {
    // Ada faces the audience; the plan has her face right, which only a camera to her side gives; a board fence
    // runs either side of her from her knees to her hips, so from her side her face and chest show, her legs not
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', 0, 0, 0);
    for (const x of [-0.9, 0.9])
      doc.addObject({
        type: 'MESH',
        name: `fence ${x}`,
        data: doc.addMesh(`fence ${x}`, createCube({ size: 1 })),
        location: ed(x, 0.675, 0),
        scale: [0.05, 6, 0.75],
        custom_props: { [DESK_PROPS.role]: 'landmark', [DESK_PROPS.label]: 'board fence' },
      });
    const s = store(doc, [
      {
        name: 'S1',
        camera: rideoCamera(doc, 'C1', [0, 1.5, 4.5], [0, 0.9, 0], 35),
        frame_start: 1,
        frame_end: 24,
        framing: 'full',
        subjects: [A],
        layout: [{ subject: A, side: 'centre', facing: 'right' }],
      },
    ]);
    const scene = new DeskScene(doc);
    // a plain refit turns to her side, past the fence to her legs; a host's previz raises that view over the
    // fence, looking down, and sees her whole (the hiking film's round 21: a side view over a footbridge's near
    // rail, not one down its deck)
    const plain = planFit(scene, s.S1, 0)!;
    expect(plain.spec).not.toBeNull();
    expect(clearView(scene, plain.solved!, 1, [A], 'knees')).toBe(false);
    expect(clearView(scene, plain.solved!, 1, [A])).toBe(true);
    const raised = planFit(scene, s.S1, 0, { compose: true })!;
    expect(raised.spec).not.toBeNull();
    expect(raised.agreement.agrees).toBe(true);
    expect(raised.solved!.position[2]).toBeGreaterThan(plain.solved!.position[2] + 0.3);
    expect(clearView(scene, raised.solved!, 1, [A], 'knees')).toBe(true);
  });
});
