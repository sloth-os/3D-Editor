import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/math/types';
import type { SceneDoc } from '../src/doc/scene-doc';
import { defaultRigidBody } from '../src/doc/defaults';
import type { Interpolation, ShotData } from '../src/doc/types';
import { createFCurve, insertKeyframe } from '../src/anim/fcurve';
import { DeskScene, rideoSunVector } from '../src/desk/layout';
import { getShots, setDeskSettings, setShots } from '../src/desk/shots';
import { FRAMING_TABLE, solveCamera, type SolveSpec } from '../src/desk/solver';
import { layoutView, viewFacing } from '../src/desk/plan';
import {
  DESK_ISSUE_CODES,
  DESK_ISSUE_SEVERITY,
  blockingLine,
  blockingMoves,
  checkShots,
  stepsKept,
  arrivalSaid,
  type DeskIssue,
} from '../src/desk/checks';
import { buildSet, skySunRotation } from '../src/desk/set';
import { applyPose, createActor } from '../src/desk/characters';
import {
  deskDoc,
  deskOperators,
  ed,
  expectNear,
  landmark,
  prop,
  rideoCamera,
  standIn,
} from './desk-fixtures';

/*
 * Continuity checks (desk/checks.ts): rideo's blockingIssues on rideo's own crafted blocking (the
 * same issues, frozen from running rideo), each of the desk's own issue codes raised by a crafted
 * scene and not by a clean one, and rideo's blocking sentences (blockingLine, blockingMoves) and
 * layouts word for word.
 */

type Shot = Partial<ShotData> & Pick<ShotData, 'name' | 'frame_start' | 'frame_end'>;

/** Keys an object's location at rideo floor points (x, z) per frame. */
function walk(
  doc: SceneDoc,
  id: string,
  keys: [number, number, number][],
  interpolation: Interpolation = 'LINEAR',
) {
  for (let i = 0; i < 3; i++) {
    let fc = createFCurve({ target_type: 'object', target_id: id, path: 'location', index: i });
    for (const [f, x, z] of keys) fc = insertKeyframe(fc, f, ed(x, 0, z)[i], interpolation);
    doc.setFCurve(fc);
  }
}

/** Stores the shots and returns them by name. */
function shots(doc: SceneDoc, list: Shot[]): Record<string, ShotData> {
  setShots(doc, list);
  return Object.fromEntries(getShots(doc).map((s) => [s.name, s]));
}

const codes = (issues: DeskIssue[]) => issues.map((i) => i.code).sort();

/** A camera solved by the desk's solver from `spec`, placed as a camera object. */
function solvedCameraOf(doc: SceneDoc, spec: SolveSpec, name = 'Solved', frame = 1) {
  const c = solveCamera(new DeskScene(doc), spec, frame);
  const r = (v: Vec3) => [v[0], v[2], -v[1]];
  return rideoCamera(doc, name, r(c.position), r(c.target), c.lens_mm);
}

/** A camera solved by the desk's solver for `subjects` (front, eye height), placed as a camera object. */
function solvedCamera(
  doc: SceneDoc,
  name: string,
  framing: keyof typeof FRAMING_TABLE,
  subjects: string[],
  frame = 1,
) {
  const c = solveCamera(
    new DeskScene(doc),
    { framing, angle: 'front', height: 'eye', move: null, lens_mm: FRAMING_TABLE[framing].lens_mm, subjects },
    frame,
  );
  const r = (v: Vec3) => [v[0], v[2], -v[1]];
  return rideoCamera(doc, name, r(c.position), r(c.target), c.lens_mm);
}

describe("rideo's blockingIssues", () => {
  it("raises on rideo's crafted blocking exactly the issues rideo raises", () => {
    const doc = deskDoc();
    setDeskSettings(doc, { set_width: 8, set_depth: 6 });
    landmark(doc, 'shed', 0, 6, 2, 2, 3);
    const A = standIn(doc, 'Ada', -0.5, 0, 90);
    const B = standIn(doc, 'Ben', 0.5, 0, 270);
    const C = standIn(doc, 'Cy', 0.6, 0.1, 0);
    // Ada's mark in shot 2 is off the set, at x −5
    walk(
      doc,
      A,
      [
        [1, -0.5, 0],
        [25, -5, 0],
        [49, -0.5, 0],
      ],
      'CONSTANT',
    );
    const s = shots(doc, [
      {
        name: 'S1',
        camera: rideoCamera(doc, 'C1', [0, 1.6, 6], [0, 1, 0], 24),
        frame_start: 1,
        frame_end: 24,
        framing: 'wide',
        subjects: [A, B],
      },
      {
        name: 'S2',
        camera: rideoCamera(doc, 'C2', [-5, 1.6, -3], [-5, 1.5, 0], 85),
        frame_start: 25,
        frame_end: 48,
        framing: 'close_up',
        subjects: [A],
      },
      {
        name: 'S3',
        camera: rideoCamera(doc, 'C3', [0, 1.6, 3], [0, 1.2, 0], 35),
        frame_start: 49,
        frame_end: 72,
        framing: 'medium',
        subjects: [A, B, C],
        layout: [{ subject: A, side: 'right', facing: 'away' }],
      },
      {
        name: 'S4',
        camera: rideoCamera(doc, 'C4', [3, 1.6, 0.5], [-3, 1.6, 0.5], 50),
        frame_start: 73,
        frame_end: 96,
        framing: 'medium',
        subjects: [B],
      },
    ]);
    const { issues: all, summary } = checkShots(doc);
    // rideo's issues; the desk adds its own occluded_subject: Cy stands 14 cm in front of Ben
    const issues = all.filter((i) => i.code !== 'occluded_subject');
    expect(all.filter((i) => i.code === 'occluded_subject').map((i) => [i.shot, i.objects])).toEqual([
      [s.S1.id, [B, C]],
      [s.S4.id, [B, C]],
    ]);
    const got = issues.map((i) => ({ code: i.code, shot: i.shot, objects: i.objects, severity: i.severity }));
    const shed = doc.findObjectByName('shed')!.id;
    // rideo: camera_inside s1, absent_in_frame s1 Cy, line_crossed s2, outside_set s2 Ada, plan_mismatch s3,
    // actors_overlap s3 Ben, absent_in_frame s4 Ada and Cy
    expect(got).toEqual(
      expect.arrayContaining([
        { code: 'camera_inside', shot: s.S1.id, objects: [s.S1.camera, shed], severity: 'error' },
        { code: 'absent_in_frame', shot: s.S1.id, objects: [C], severity: 'warning' },
        { code: 'line_crossed', shot: s.S2.id, objects: [s.S2.camera, A, B], severity: 'error' },
        { code: 'outside_set', shot: s.S2.id, objects: [A], severity: 'warning' },
        { code: 'plan_mismatch', shot: s.S3.id, objects: [A], severity: 'warning' },
        { code: 'actors_overlap', shot: s.S3.id, objects: [B, C], severity: 'warning' },
        { code: 'absent_in_frame', shot: s.S4.id, objects: [A], severity: 'warning' },
        { code: 'absent_in_frame', shot: s.S4.id, objects: [C], severity: 'warning' },
      ]),
    );
    expect(issues).toHaveLength(8);
    // rideo's sentences, with the shot's name for its number
    const message = (code: string, shot: string) =>
      issues.find((i) => i.code === code && i.shot === shot)!.message;
    expect(message('camera_inside', s.S1.id)).toMatch(/^The camera of shot 'S1' stands inside shed/);
    expect(message('line_crossed', s.S2.id)).toBe(
      "The camera of shot 'S2' crossed the line between Ada and Ben: they swap sides on the cut",
    );
    expect(message('outside_set', s.S2.id)).toBe("Ada stands outside the set in shot 'S2'");
    expect(message('plan_mismatch', s.S3.id)).toBe(
      "The camera of shot 'S3' disagrees with its plan: Ada is in the centre, not right of frame; Ada faces right, not away",
    );
    expect(message('actors_overlap', s.S3.id)).toBe("Ben and Cy stand in the same place in shot 'S3'");
    expect(message('absent_in_frame', s.S1.id)).toBe("Cy is not in shot 'S1' but stands in its frame");
    expect(summary).toBe(
      '4 shots checked: 2 errors, 8 warnings, 0 info (camera_inside, absent_in_frame, occluded_subject, outside_set, line_crossed, actors_overlap, plan_mismatch)',
    );
    // checking some shots reports theirs only (the line is still the scene's)
    expect(codes(checkShots(doc, { shots: ['S2'] }).issues)).toEqual(['line_crossed', 'outside_set']);
  });

  it('raises nothing on a clean cut', () => {
    const doc = deskDoc();
    setDeskSettings(doc, { set_width: 12, set_depth: 10 });
    const A = standIn(doc, 'Ada', -0.8, 0, 90);
    const B = standIn(doc, 'Ben', 0.8, 0, 270, 1.8);
    shots(doc, [
      {
        name: 'Two',
        camera: solvedCamera(doc, 'Cam 1', 'wide', [A, B]),
        frame_start: 1,
        frame_end: 48,
        subjects: [A, B],
        framing: 'wide',
      },
      {
        name: 'Ada',
        camera: rideoCamera(doc, 'Cam 2', [0.747, 1.581, 1.083], [-0.8, 1.564, 0], 85),
        frame_start: 49,
        frame_end: 96,
        subjects: [A],
        framing: 'close_up',
      },
    ]);
    const r = checkShots(doc);
    expect(r.issues).toEqual([]);
    expect(r.summary).toBe('2 shots checked: no issues');
    expect(r.lines).toHaveLength(2);
    expect(r.layouts.map((l) => l.layout.length)).toEqual([2, 1]);
  });

  it('gives each code its severity', () => {
    expect(Object.keys(DESK_ISSUE_SEVERITY).sort()).toEqual([...DESK_ISSUE_CODES].sort());
    expect(DESK_ISSUE_CODES.filter((c) => DESK_ISSUE_SEVERITY[c] === 'error').sort()).toEqual([
      'camera_inside',
      'line_crossed',
      'missing_camera',
      'stands_inside',
      'subject_blocked',
      'subject_out_of_frame',
      'tether_detached',
      'walks_on_water',
    ]);
    expect(DESK_ISSUE_CODES.filter((c) => DESK_ISSUE_SEVERITY[c] === 'info').sort()).toEqual([
      'physics_unbaked',
      'shot_gap',
    ]);
  });
});

describe("the desk's own checks", () => {
  it.each([
    ['She sets her boot onto the gravel — one step, no travel across frame — then turns.', 'Rosie', 1],
    // the hiking film's round 49, C3·S3: a step of a kind, then a colon
    ['One clear step: leading boot lands on the flush far gravel, no further travel.', 'Rosie', 1],
    ['Rosie takes a single small step.', 'Rosie', 1],
    ['Rosie stands one clear step behind him.', 'Rosie', null],
    // the hiking film's round 50, C1·S7: "she" is the sentence's Rosie, not the Sammy she tracks, and walking "to
    // centre" is no walk at all only toward it
    [
      'Rosie steps a short pace, then holds, head only tracking Sammy, eyes off frame right — she never turns to camera and never walks to centre.',
      'Sammy',
      null,
    ],
    [
      'Rosie steps a short pace, then holds, head only tracking Sammy, eyes off frame right — she never turns to camera and never walks to centre.',
      'Rosie',
      null,
    ],
    ['Rosie holds, watching Sammy — she never moves.', 'Rosie', 0],
    ['Rosie holds, watching Sammy — she never moves.', 'Sammy', null],
    // one the words name as an object ("watching Rosie") is not whom they keep; two named together both are
    ['Sammy holds, watching Rosie, and never steps off his mark.', 'Sammy', 0],
    ['Sammy holds, watching Rosie, and never steps off his mark.', 'Rosie', null],
    ['Sammy and Rosie stay planted.', 'Sammy', 0],
    ['Sammy and Rosie stay planted.', 'Rosie', 0],
    ['Both boots planted, neither figure changes position.', 'Sammy', 0],
    ['Sammy stays planted while Rosie walks to him.', 'Sammy', 0],
    ['Sammy stays planted while Rosie walks to him.', 'Rosie', null],
    ['She steps off, then stays planted on that one mark for the rest of the shot.', 'Rosie', 1],
    ['Rosie one short stride behind him, watching.', 'Rosie', null],
    ['He walks to the pine and hugs it.', 'Sammy', null],
    // the hiking film's round 59: a step its words measure, whatever follows it (C3·S3, C3·S7); travel kept only from
    // the camera's way keeps nobody on a mark (C3·S3: "Rosie never leaves the deck in S3")
    [
      'From the last boards: one boot-length step frame right onto the flush far gravel in the first second.',
      'Rosie',
      1,
    ],
    ['One boot-length step only: Sammy sets his leading boot flat on the flush far gravel.', 'Sammy', 1],
    ['Rosie takes a single short stride-length step onto the gravel.', 'Rosie', 1],
    [
      'Both boots clearly OFF the boards, total travel one boot-length, no travel toward the lens.',
      'Rosie',
      null,
    ],
    ['She holds the turn, no travel toward or away from the camera.', 'Rosie', null],
    ['Rosie stands one boot-length behind him.', 'Rosie', null],
    ['Rosie waits at the rail, no travel along the deck.', 'Rosie', 0],
    // the hiking film's round 70, C3·S2: half a step, more than the travel its words keep her from
    [
      'Without travelling across the frame, she puts her leading boot down on the far gravel a half-step to her right, settles both feet flat.',
      'Rosie',
      0.5,
    ],
    ['Rosie shifts half a pace toward him and holds.', 'Rosie', 0.5],
    ['Rosie stands half a step behind him.', 'Sammy', null],
  ])('keeps one its words keep on its mark to a step or none: %s (%s)', (words, who, steps) => {
    expect(stepsKept(words, who, ['Sammy', 'Rosie'])?.steps ?? null).toBe(steps);
  });

  it.each([
    // the hiking film's round 51, C1·S7: Rosie's pace, not Sammy's whom she tracks; a share's stop is no sentence's
    [
      'Sammy takes two long strides and settles at 0.82. Rosie lifts one boot clear of the grass and steps a short pace to frame right in the first second (0.48→0.52), plants with a visible settle, then holds, head only tracking Sammy.',
      'Rosie',
      1,
    ],
    [
      'Sammy takes two long strides and settles at 0.82. Rosie lifts one boot clear of the grass and steps a short pace to frame right in the first second (0.48→0.52), plants with a visible settle, then holds, head only tracking Sammy.',
      'Sammy',
      null,
    ],
    // round 51, C3·S3: words naming none of the cast are everyone's
    [
      'One clear step only, travelling frame RIGHT: her leading boot lands on the flush far gravel, trailing boot settles beside it by mid-shot, no further travel.',
      'Rosie',
      2,
    ],
    ['Sammy at 0.58 walks to the post in the first two seconds, then turns.', 'Sammy', 2],
    ['Sammy at 0.58 walks to the post in the first two seconds, then turns.', 'Rosie', null],
    ['Sammy steps off within the first half-second.', 'Sammy', 0.5],
    ['Sammy crosses to the sign in the first half, then waits.', 'Sammy', 2],
    ['Sammy walks on and reaches the gate by 1.5 s.', 'Sammy', 1.5],
    // the latest timing of the walk is its arrival
    ['Sammy steps off in the first second and plants the trailing boot by mid-shot.', 'Sammy', 2],
    // a timing of no walk or step before it, one at or past the shot's end, or the last of it
    ['In the first second the cheek lifts off the bark and the head swings back.', 'Sammy', null],
    ['Sammy holds, his head turning in the first second.', 'Sammy', null],
    ['Sammy walks on, slowing in the first four seconds.', 'Sammy', null],
    ['Sammy takes two long strides, holding the last half second.', 'Sammy', null],
  ])('times one its words time the walk or step of: %s (%s)', (words, who, sec) => {
    expect(arrivalSaid(words, who, ['Sammy', 'Rosie'], 4)).toBe(sec);
  });

  it('warns of one who walks further than its words keep it to', () => {
    // the hiking film's rounds 28 to 30, C3·S3: "one step, no travel across frame", blocked as a 1.5 m walk across it
    // and kept through every re-blocking, the checks saying nothing of it
    const walked = (to: number) => {
      const doc = deskDoc();
      const A = standIn(doc, 'Rosie', 0, 0, 90, 1.1);
      walk(doc, A, [
        [1, 0, 0],
        [24, to, 0],
      ]);
      const s = shots(doc, [
        {
          name: 'S1',
          camera: rideoCamera(doc, 'C1', [1, 1.2, 5], [1, 0.8, 0], 35),
          frame_start: 1,
          frame_end: 24,
          framing: 'full',
          subjects: [A],
          notes:
            'Rosie sets her leading boot onto the gravel — one step, no travel across frame — then turns left.',
        },
      ]);
      return checkShots(doc).issues.filter((i) => i.shot === s.S1.id && /travels/.test(i.message));
    };
    expect(walked(1.5).map((i) => [i.code, i.message])).toEqual([
      [
        'plan_mismatch',
        "Rosie travels 1.5 m in shot 'S1', though its words keep Rosie to one step (\"one step, no travel across frame — " +
          'then turns left"): end the walk within a step of where it starts',
      ],
    ]);
    // a step is one
    expect(walked(0.4)).toEqual([]);
  });

  it('names the piece in the way of an over-the-shoulder its camera disagrees with its plan for', () => {
    // the hiking film's round 30, C1·S3: the trail sign's post between Sammy and Rosie, on the camera's side; the
    // camera, stepped in past it, lost Sammy ("no shoulder-owner"), and the blocking, told only that, kept the post
    const shoulder = (post: boolean) => {
      const doc = deskDoc();
      const A = standIn(doc, 'Ada', -2.1, 0.8, 111.8, 1.2);
      const B = standIn(doc, 'Ben', -0.6, 0.2, 291.8, 1.1);
      if (post) landmark(doc, 'post', -1.2, 0.7, 0.12, 0.12, 1.5);
      const s = shots(doc, [
        {
          name: 'S1',
          // where the composed over-the-shoulder stepped in to, 0.66 m behind her
          camera: rideoCamera(doc, 'C1', [-2.57, 1.03, 1.4], [-0.76, 1.02, 0.08], 85),
          frame_start: 1,
          frame_end: 24,
          framing: 'over_shoulder',
          subjects: [A, B],
          layout: [
            { subject: A, side: 'left', facing: 'away' },
            { subject: B, side: 'right', facing: 'left' },
          ],
        },
      ]);
      return checkShots(doc).issues.filter((i) => i.code === 'plan_mismatch' && i.shot === s.S1.id);
    };
    const blocked = shoulder(true);
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.message).toContain(
      "the post stands between Ada and Ben, in the way of a camera over Ada's shoulder",
    );
    // nothing between them: the plan's misses alone
    const clear = shoulder(false);
    expect(clear).toHaveLength(1);
    expect(clear[0]!.message).not.toContain('stands between');
  });

  it('says where the near one of an over-the-shoulder would stand to read as a shoulder, stood too near the far one', () => {
    // the hiking film's round 46, C2·S4: Rosie 0.45 m in front of Sammy, who sits down in the shot, the camera 2.2 m
    // behind her: "Not an over-shoulder — Rosie is a full figure at centre"
    const shoulder = (near: [number, number]) => {
      const doc = deskDoc();
      const A = standIn(doc, 'Ada', near[0], near[1], 133, 1.2);
      const B = standIn(doc, 'Ben', 0.66, 0.22, -47, 1.25);
      const s = shots(doc, [
        {
          name: 'S1',
          // where the composed over-the-shoulder stood back to for him, settling, to show whole
          camera: rideoCamera(doc, 'C1', [-0.03, 1.04, 2.68], [0.66, 0.8, 0.22], 40),
          frame_start: 1,
          frame_end: 24,
          framing: 'over_shoulder',
          subjects: [A, B],
          layout: [
            { subject: A, side: 'left', facing: 'away' },
            { subject: B, side: 'right', facing: 'left' },
          ],
        },
      ]);
      return checkShots(doc)
        .issues.filter((i) => i.code === 'plan_mismatch' && i.shot === s.S1.id)
        .map((i) => i.message);
    };
    const near = shoulder([0.33, 0.53]);
    expect(near).toHaveLength(1);
    expect(near[0]).toContain(
      'Ada stands 0.45 m from Ben, the camera 2.2 m behind Ada, so Ada shows nearly as large as Ben, not as a ' +
        'shoulder: stand Ada about 1.1 m from Ben toward the camera, about (x 0.35, z 1.31)',
    );
    // stood there, she is one: that is not said, whatever else of the plan is
    expect(shoulder([0.35, 1.31]).join('\n')).not.toContain('not as a shoulder');
    // nor where she stands beyond him, the camera not behind her
    expect(shoulder([1.0, -0.2]).join('\n')).not.toContain('not as a shoulder');
  });

  it("says a plan's misses as at the later of a shot's first and last frames where both disagree as far", () => {
    // the hiking film's round 54, C2·S4: Sammy, braced from the shot before at its first frame and seated turned to
    // Rosie by its last, said to face "camera right, not left" (its first frame), and the review read "his chest and
    // head turned three-quarters frame RIGHT in the middle and end frames"
    const said = (keyed: boolean) => {
      const doc = deskDoc();
      const A = standIn(doc, 'Rosie', 0, 0, -21, 1.1);
      if (keyed) {
        // square to a camera in front at first, then turned three-quarters to its left
        let fc = createFCurve({ target_type: 'object', target_id: A, path: 'rotation_euler', index: 2 });
        fc = insertKeyframe(fc, 1, (-21 * Math.PI) / 180, 'CONSTANT');
        fc = insertKeyframe(fc, 12, (-60 * Math.PI) / 180, 'CONSTANT');
        doc.setFCurve(fc);
      }
      const s = shots(doc, [
        {
          name: 'S1',
          camera: rideoCamera(doc, 'C1', [0, 0.8, 4], [0, 0.7, 0], 35),
          frame_start: 1,
          frame_end: 24,
          framing: 'medium',
          subjects: [A],
          layout: [{ subject: A, side: 'centre', facing: 'right' }],
        },
      ]);
      return checkShots(doc)
        .issues.filter((i) => i.code === 'plan_mismatch' && i.shot === s.S1.id)
        .map((i) => i.message);
    };
    // as it ends, not as it starts
    expect(said(true)).toEqual([expect.stringContaining('Rosie faces camera left, not right')]);
    // held: as it stands
    expect(said(false)).toEqual([expect.stringContaining('Rosie faces camera, not right')]);
  });

  it('says how far to turn one its plan faces another way through its camera', () => {
    // the hiking film's round 31, C1·S5: Rosie planned "in TRUE RIGHT profile", blocked at −21° (toward where Sammy's
    // walk starts), told only "Rosie faces camera left, not right" through two re-blockings, and kept there
    const facing = (deg: number, framing: ShotData['framing'] = 'medium', host = true) => {
      const doc = deskDoc();
      const A = standIn(doc, 'Rosie', 0, 0, deg, 1.1);
      const s = shots(doc, [
        {
          name: 'S1',
          camera: rideoCamera(doc, 'C1', [0, 0.8, 4], [0, 0.7, 0], 35),
          frame_start: 1,
          frame_end: 24,
          framing,
          subjects: [A],
          layout: [{ subject: A, side: 'centre', facing: 'right' }],
          // a host's shot (a brief's staging): rideo's own blocking keeps rideo's sentences
          external: host ? { source: 'host', project: null, clip: 'scene', shot: 'shot', index: 0 } : null,
        },
      ]);
      return checkShots(doc).issues.filter((i) => i.code === 'plan_mismatch' && i.shot === s.S1.id);
    };
    // a camera square to the audience: right is rideo's 90°, 111° round from her −21°
    const turned = facing(-21);
    expect(turned).toHaveLength(1);
    expect(turned[0]!.message).toContain('Rosie faces camera, not right');
    expect(turned[0]!.message).toContain(
      "Rosie faces right through it with Rosie's facingDeg about 111° higher",
    );
    // facing so already: agreed; over a shoulder: no turn told
    expect(facing(80)).toEqual([]);
    expect(
      facing(-21, 'over_shoulder')
        .map((i) => i.message)
        .join(),
    ).not.toContain('facingDeg');
    // rideo's own blocking: rideo's sentence alone
    expect(facing(-21, 'medium', false).map((i) => i.message)).toEqual([
      "The camera of shot 'S1' disagrees with its plan: Rosie faces camera, not right",
    ]);
    // two who face each other, filmed from a side: their eyeline kept, no turn told (round 31, C3·S1: Rosie, opened
    // toward a wide's lens, would have been turned 75° away from Sammy)
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', 0, 0, 90, 1.1);
    const B = standIn(doc, 'Ben', 1.2, 0, 270, 1.1);
    const s = shots(doc, [
      {
        name: 'S1',
        camera: rideoCamera(doc, 'C1', [3.5, 0.9, 1.2], [0.6, 0.8, 0], 35),
        frame_start: 1,
        frame_end: 24,
        framing: 'medium',
        subjects: [A, B],
        layout: [
          { subject: A, side: 'left', facing: 'right' },
          { subject: B, side: 'right', facing: 'left' },
        ],
        external: { source: 'host', project: null, clip: 'scene', shot: 'shot', index: 0 },
      },
    ]);
    const paired = checkShots(doc).issues.filter((i) => i.code === 'plan_mismatch' && i.shot === s.S1.id);
    expect(paired).toHaveLength(1);
    expect(paired[0]!.message).toMatch(/faces .*, not (left|right)/);
    expect(paired[0]!.message).not.toContain('facingDeg');
    // two who face each other down the set, one behind the other, filmed from the audience's side: told, the desk
    // opening no such pair (round 52, C1·S2: Sammy in front of Rosie facing her, "facing right" and Rosie
    // "three-quarters left" asked: "Sammy back to camera, Rosie frontal")
    const deep = deskDoc();
    const S = standIn(deep, 'Sammy', -0.3, 1.3, 165, 1.2);
    const R = standIn(deep, 'Rosie', 0.05, 0, -15, 1.1);
    const d = shots(deep, [
      {
        name: 'S1',
        camera: rideoCamera(deep, 'C1', [0, 1.1, 2.8], [0, 0.8, 0], 24),
        frame_start: 1,
        frame_end: 24,
        framing: 'wide',
        subjects: [S, R],
        layout: [
          { subject: S, side: 'left', facing: 'right' },
          { subject: R, side: 'right', facing: 'left' },
        ],
        external: { source: 'host', project: null, clip: 'scene', shot: 'shot', index: 0 },
      },
    ]);
    const behind = checkShots(deep).issues.filter((i) => i.code === 'plan_mismatch' && i.shot === d.S1.id);
    expect(behind).toHaveLength(1);
    expect(behind[0]!.message).toContain(
      "Sammy faces right through it with Sammy's facingDeg about 75° lower",
    );
    expect(behind[0]!.message).toContain(
      "Rosie faces left through it with Rosie's facingDeg about 75° lower",
    );
    // one whom the other only walks toward across the set, the walk facing its path, filmed from the audience's side:
    // told, the desk opening no pair with a walker (round 67, C1·S5: Sammy walking past Rosie on the near line toward
    // her side of the frame, Rosie blocked facing where his walk ends, "Rosie faces the lens through the walk")
    const walked = deskDoc();
    const W = standIn(walked, 'Sammy', -2.03, 1.9, 90, 1.2);
    walk(walked, W, [
      [1, -2.03, 1.9],
      [24, -0.58, 1.9],
    ]);
    const V = standIn(walked, 'Rosie', 0.6, -0.5, -26, 1.1);
    const w = shots(walked, [
      {
        name: 'S1',
        camera: rideoCamera(walked, 'C1', [0.3, 1.1, 5.5], [-0.5, 0.8, 0.5], 24),
        frame_start: 1,
        frame_end: 24,
        framing: 'wide',
        subjects: [W, V],
        layout: [
          { subject: W, side: 'left', facing: 'right' },
          { subject: V, side: 'right', facing: 'left' },
        ],
        external: { source: 'host', project: null, clip: 'scene', shot: 'shot', index: 0 },
      },
    ]);
    const toward = checkShots(walked).issues.filter((i) => i.code === 'plan_mismatch' && i.shot === w.S1.id);
    expect(toward).toHaveLength(1);
    expect(toward[0]!.message).toContain('Rosie faces camera, not left');
    // the walker faces its path: told nothing
    expect(toward[0]!.message).toMatch(
      /Rosie faces left through it with Rosie's facingDeg about \d+° lower$/,
    );
    expect(toward[0]!.message).not.toContain("Sammy's facingDeg");
    // one held to the set, braced on a pine's bark ahead of her chest: no turn told, turned it would leave the bark
    // (round 68, C2·S2: told to turn Sammy's braced body 170°, the blocking turned him off the trunk, "Look-back brace
    // has no trunk to brace against")
    const held = (pine: boolean) => {
      const doc = deskDoc();
      const A = standIn(doc, 'Rosie', 0, 0, -21, 1.1);
      if (pine) landmark(doc, 'pine', -0.16, 0.42, 0.3, 0.3, 2);
      const s = shots(doc, [
        {
          name: 'S1',
          camera: rideoCamera(doc, 'C1', [0, 0.8, 4], [0, 0.7, 0], 35),
          frame_start: 1,
          frame_end: 24,
          framing: 'medium',
          subjects: [A],
          layout: [{ subject: A, side: 'centre', facing: 'right' }],
          external: { source: 'host', project: null, clip: 'scene', shot: 'shot', index: 0 },
        },
      ]);
      return checkShots(doc)
        .issues.filter((i) => i.code === 'plan_mismatch' && i.shot === s.S1.id)
        .map((i) => i.message)
        .join();
    };
    expect(held(false)).toContain("Rosie's facingDeg about 111° higher");
    expect(held(true)).toContain('Rosie faces camera, not right');
    expect(held(true)).not.toContain('facingDeg');
  });

  /** Ada alone at the origin facing the audience, framed medium from the front over frames 1–48. */
  function alone() {
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', 0, 0, 0);
    const cam = solvedCamera(doc, 'Cam', 'medium', [A]);
    return { doc, A, cam };
  }

  it('subjects_merged: one figure in front of another in the picture, not two side by side or over a shoulder', () => {
    // the hiking film's round 42, C1·S5 and S7: Sammy's walks blocked to end in front of Rosie as the camera off to one
    // side saw them, "a visible band of grass between their silhouettes in every frame" asked
    const merged = (x: number, z: number, framing: ShotData['framing'] = 'medium') => {
      const doc = deskDoc();
      const A = standIn(doc, 'Sammy', 0, 1, 0, 1.2);
      const B = standIn(doc, 'Rosie', x, z, 0, 1.1);
      const s = shots(doc, [
        {
          name: 'S1',
          camera: rideoCamera(doc, 'C1', [0, 1, 5], [0, 0.6, 0], 35),
          frame_start: 1,
          frame_end: 24,
          framing,
          subjects: [A, B],
        },
      ]);
      return {
        A,
        B,
        issues: checkShots(doc).issues.filter((i) => i.shot === s.S1.id && i.code === 'subjects_merged'),
      };
    };
    // Rosie 1.5 m behind Sammy, just off his line of sight: merged, Sammy to move across the frame (along x: the
    // camera looks down z)
    const behind = merged(0.1, -0.5);
    expect(behind.issues.map((i) => [i.severity, i.objects])).toEqual([['warning', [behind.A, behind.B]]]);
    const m = /move Sammy about (\d\.\d) m across the frame \(x ([+−])(\d\.\d), z [+−](\d\.\d)\)/.exec(
      behind.issues[0]!.message,
    );
    expect(behind.issues[0]!.message).toMatch(
      /^Sammy stands in front of Rosie through the camera of shot 'S1' at its first frame, their figures merged in the picture: /,
    );
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(0.2);
    expect(m![2]).toBe('−');
    expect(Number(m![4])).toBeLessThan(0.05);
    // a figure's width across the frame between them, side by side at one depth, or over a shoulder: not merged
    expect(merged(0.9, -0.5).issues).toEqual([]);
    expect(merged(0.25, 1).issues).toEqual([]);
    expect(merged(0.1, -0.5, 'over_shoulder').issues).toEqual([]);
  });

  it('missing_camera, empty_shot and duration_clamped', () => {
    const { doc, A, cam } = alone();
    shots(doc, [
      { name: 'Ok', camera: cam, frame_start: 1, frame_end: 48, subjects: [A] },
      { name: 'No camera', frame_start: 49, frame_end: 96, subjects: [A] },
      // (a camera turned away from Ada: she would be absent_in_frame in front of it)
      {
        name: 'Nobody',
        camera: rideoCamera(doc, 'Away', [0, 1.6, 3], [0, 1.6, 10], 35),
        frame_start: 97,
        frame_end: 144,
        subjects: [],
      },
    ]);
    const r = checkShots(doc);
    expect(codes(r.issues)).toEqual(['empty_shot', 'missing_camera']);
    expect(r.issues.find((i) => i.code === 'missing_camera')!.severity).toBe('error');
    expect(r.lines.find((l) => l.line === '')).toBeDefined();
    // the video model makes 2–3 s clips: a 2 s shot is fine, a 4 s one too long, a 1 s one too short
    setDeskSettings(doc, { max_shot_s: 3, min_shot_s: 2 });
    shots(doc, [
      { name: 'Fits', camera: cam, frame_start: 1, frame_end: 48, subjects: [A] },
      { name: 'Long', camera: cam, frame_start: 49, frame_end: 144, subjects: [A] },
      { name: 'Short', camera: cam, frame_start: 145, frame_end: 168, subjects: [A] },
    ]);
    const clamped = checkShots(doc).issues.filter((i) => i.code === 'duration_clamped');
    expect(clamped.map((i) => getShots(doc).find((s) => s.id === i.shot)!.name)).toEqual(['Long', 'Short']);
    expect(clamped[0].message).toMatch(/lasts 4\.00 s; the video model makes at most 3 s/);
    expect(clamped[1].message).toMatch(/lasts 1\.00 s; the video model makes at least 2 s/);
  });

  it('subject_out_of_frame on the frames it leaves, but not for the shoulder of an over-the-shoulder', () => {
    const { doc, A, cam } = alone();
    // Ada walks 6 m to the right during the shot: out of frame by its middle
    walk(doc, A, [
      [1, 0, 0],
      [48, 6, 0],
    ]);
    const s = shots(doc, [{ name: 'Walk', camera: cam, frame_start: 1, frame_end: 48, subjects: [A] }]);
    const out = checkShots(doc).issues.filter((i) => i.code === 'subject_out_of_frame');
    expect(out).toEqual([
      {
        code: 'subject_out_of_frame',
        severity: 'error',
        shot: s.Walk.id,
        objects: [A],
        message: "Ada is not in the frame of shot 'Walk' (frames 25, 48)",
      },
    ]);
    // over the shoulder (the default angle of the framing for two actors): the shoulder is exempt
    const two = deskDoc();
    const a = standIn(two, 'Ada', -0.8, 0, 90);
    const b = standIn(two, 'Ben', 0.8, 0, 270);
    const ots = rideoCamera(two, 'OTS', [-1.382, 1.462, 0.339], [0.8, 1.674, 0], 50);
    shots(two, [
      { name: 'OTS', camera: ots, frame_start: 1, frame_end: 24, framing: 'over_shoulder', subjects: [a, b] },
    ]);
    expect(checkShots(two).issues).toEqual([]);
    // the same camera as a medium two-shot leaves Ada out
    shots(two, [
      { name: 'OTS', camera: ots, frame_start: 1, frame_end: 24, framing: 'medium', subjects: [a, b] },
    ]);
    expect(codes(checkShots(two).issues)).toEqual(['subject_out_of_frame']);
  });

  it('subject_out_of_frame spares one its words take out past the side it leaves by, once in the frame', () => {
    // rounds 66 and 67, C2·S3: "three easy strides frame right so she is fully OUT of frame past the right edge on the
    // final frame" (brief/exits.ts walks her out of the frame)
    const outOf = (dx: number, notes: string) => {
      const { doc, A, cam } = alone();
      // Ada walks 6 m across the frame during the shot: out of it by its middle
      walk(doc, A, [
        [1, 0, 0],
        [48, dx, 0],
      ]);
      shots(doc, [{ name: 'Walk', camera: cam, frame_start: 1, frame_end: 48, subjects: [A], notes }]);
      return checkShots(doc).issues.filter((i) => i.code === 'subject_out_of_frame').length;
    };
    const words = 'Ada walks on so she is fully out of frame past the right edge on the final frame.';
    expect(outOf(6, words)).toBe(0);
    expect(outOf(6, '')).toBe(1);
    // out past the other side
    expect(outOf(-6, words)).toBe(1);
  });

  it("subject_out_of_frame spares what a shot leaves out by design: a viewer, an insert's cast, a turn away", () => {
    // a point of view from Ada's eyes at Ben: Ada stands behind the camera
    const pov = deskDoc();
    const a = standIn(pov, 'Ada', -0.8, 0, 90);
    const b = standIn(pov, 'Ben', 0.8, 0, 270);
    const c = solveCamera(
      new DeskScene(pov),
      { framing: 'pov', angle: 'pov', height: 'eye', move: null, lens_mm: 28, subjects: [a, b] },
      1,
    );
    const r = (v: Vec3) => [v[0], v[2], -v[1]];
    const povCam = rideoCamera(pov, 'POV', r(c.position), r(c.target), c.lens_mm);
    shots(pov, [
      { name: 'POV', camera: povCam, frame_start: 1, frame_end: 24, framing: 'pov', subjects: [a, b] },
    ]);
    expect(codes(checkShots(pov).issues)).toEqual([]);
    // the same camera framed as a medium two-shot leaves Ada out
    shots(pov, [
      { name: 'POV', camera: povCam, frame_start: 1, frame_end: 24, framing: 'medium', subjects: [a, b] },
    ]);
    expect(checkShots(pov).issues.map((i) => [i.code, i.objects])).toEqual([['subject_out_of_frame', [a]]]);

    // an insert frames its prop: its cast is out of frame by design, the prop is not
    const ins = deskDoc();
    const ada = standIn(ins, 'Ada', 0.5, 0.2, 45);
    const mug = prop(ins, 'mug', -0.3, 0.6, 0.1);
    const insert = (id: string) =>
      solvedCameraOf(ins, {
        framing: 'insert',
        angle: 'front',
        height: 'eye',
        move: null,
        lens_mm: 85,
        subjects: [id],
      });
    const onMug = insert(mug);
    shots(ins, [
      {
        name: 'Insert',
        camera: onMug,
        frame_start: 1,
        frame_end: 24,
        framing: 'insert',
        subjects: [ada, mug],
      },
    ]);
    expect(codes(checkShots(ins).issues)).toEqual([]);
    const away = rideoCamera(ins, 'Away', [3, 0.2, 3], [6, 0.2, 6], 85);
    shots(ins, [
      {
        name: 'Insert',
        camera: away,
        frame_start: 1,
        frame_end: 24,
        framing: 'insert',
        subjects: [ada, mug],
      },
    ]);
    expect(checkShots(ins).issues.map((i) => [i.code, i.objects])).toEqual([['subject_out_of_frame', [mug]]]);

    // pans, tilts and whip pans turn away from their subjects by design: their first frame counts;
    // other moves count at every sample: the solve keeps the subjects in frame through a dolly, a
    // longer dolly keyed over the shot afterwards loses them
    for (const move of ['whip_pan', 'pan_left', 'tilt_up', 'dolly_right'] as const) {
      const d = deskDoc();
      const ops = deskOperators(d);
      standIn(d, 'Ada', -0.8, 0, 90);
      standIn(d, 'Ben', 0.8, 0, 270);
      ops.run('desk.shot_add', { subjects: ['Ada', 'Ben'], framing: 'close_up', move });
      const out = () => checkShots(d).issues.filter((i) => i.code === 'subject_out_of_frame');
      expect(out(), move).toEqual([]);
      ops.run('desk.camera_move', { shot: getShots(d)[0].id, move, amount: 4 });
      expect(out().length > 0, move).toBe(move === 'dolly_right');
    }
  });

  it('subject_blocked: a piece between the camera and the whole subject, not a low one or one beside the view', () => {
    const { doc, A, cam } = alone();
    shots(doc, [{ name: 'Shot', camera: cam, frame_start: 1, frame_end: 24, subjects: [A] }]);
    // a wall taller than Ada halfway between her and the camera (rideo z 2.131)
    const wall = landmark(doc, 'garden wall', 0, 1.1, 2, 0.2, 2.5);
    const blocked = checkShots(doc).issues;
    expect(blocked.map((i) => [i.code, i.severity, i.objects])).toEqual([
      ['subject_blocked', 'error', [A, wall]],
    ]);
    expect(blocked[0].message).toMatch(
      /^Ada is hidden behind garden wall from the camera of shot 'Shot' \(frames 1, \d+, 24\): move them out from behind it/,
    );
    doc.removeObjects([wall]);
    // a low wall leaves her head and chest in sight; a wall beside the view hides nothing
    const low = landmark(doc, 'low wall', 0, 1.1, 2, 0.2, 0.6);
    expect(checkShots(doc).issues).toEqual([]);
    doc.removeObjects([low]);
    landmark(doc, 'side wall', 2.5, 1.1, 2, 0.2, 2.5);
    expect(checkShots(doc).issues).toEqual([]);
  });

  it('camera_inside a landmark or under the ground, not over water or a plane', () => {
    const { doc, A, cam } = alone();
    shots(doc, [{ name: 'Shot', camera: cam, frame_start: 1, frame_end: 24, subjects: [A] }]);
    // water taller than the camera stands: cameras may stand in it
    const lake = landmark(doc, 'lake', 0, 2.131, 4, 4, 3);
    expect(checkShots(doc).issues).toEqual([]);
    doc.removeObjects([lake]);
    // a label that only starts with a water word is solid
    const cabin = landmark(doc, 'the lakeside cabin', 0, 2.131, 4, 4, 3);
    expect(checkShots(doc).issues.map((i) => [i.code, i.objects])).toEqual([['camera_inside', [cam, cabin]]]);
    doc.removeObjects([cabin]);
    const hut = landmark(doc, 'hut', 0, 2.131, 1, 1, 3);
    const inside = checkShots(doc).issues;
    expect(inside.map((i) => [i.code, i.objects])).toEqual([['camera_inside', [cam, hut]]]);
    doc.removeObjects([hut]);
    buildSet(doc, {
      width: 12,
      depth: 10,
      ground: 'grass',
      interior: false,
      sun_azimuth_deg: 135,
      sun_elevation_deg: 40,
      sky: true,
    });
    expect(checkShots(doc).issues).toEqual([]);
    doc.updateObject(cam, { location: ed(0, -0.5, 2.131) });
    const under = checkShots(doc).issues;
    expect(under.map((i) => i.code)).toContain('camera_inside');
    expect(under.find((i) => i.code === 'camera_inside')!.message).toMatch(/stands inside the ground/);
  });

  it('screen_direction when an actor crosses the frame one way, then the other after a cut', () => {
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', -1, 0, 90);
    const front = rideoCamera(doc, 'Front', [0, 1.6, 6], [0, 1, 0], 24);
    // Ada walks left to right in shot 1 and back right to left in shot 2
    walk(doc, A, [
      [1, -1, 0],
      [48, 1, 0],
      [96, -1, 0],
    ]);
    const s = shots(doc, [
      { name: 'There', camera: front, frame_start: 1, frame_end: 48, subjects: [A] },
      { name: 'Back', camera: front, frame_start: 48, frame_end: 96, subjects: [A], continuity: 'cut' },
    ]);
    const dir = checkShots(doc).issues.filter((i) => i.code === 'screen_direction');
    expect(dir.map((i) => [i.shot, i.objects])).toEqual([[s.Back.id, [A]]]);
    // a continuous shot carries the action on: no warning
    shots(doc, [
      { name: 'There', camera: front, frame_start: 1, frame_end: 48, subjects: [A] },
      {
        name: 'Back',
        camera: front,
        frame_start: 48,
        frame_end: 96,
        subjects: [A],
        continuity: 'continuous',
      },
    ]);
    expect(checkShots(doc).issues.filter((i) => i.code === 'screen_direction')).toEqual([]);
  });

  it("screen_direction takes one seated at a shot's start or end across the frame only on its feet", () => {
    // the hiking film's round 37, C2·S6: Sammy helped up off the pine's root, stood up over his feet a third of a metre
    // toward Rosie (contact.ts closeSits), then walking on the other way in C2·S7
    const doc = deskDoc();
    const { actor: ben } = createActor(doc, {
      kind: 'adult',
      name: 'Ben',
      location: ed(0.4, 0, 0),
      facing_deg: -90,
    });
    const front = rideoCamera(doc, 'Front', [0, 1, 3], [0, 0.8, 0], 50);
    // seated on a seat, standing up at frame 20 over his feet 0.4 m to the left, moved there from 6 frames before the
    // stand to 6 after it as closeSits moves a rise; after the cut, a walk to the right
    applyPose(doc, ben, 'sit', { frame: 1, blend_frames: 1 });
    applyPose(doc, ben, 'stand', { frame: 20, blend_frames: 6 });
    const keys: [number, number, number][] = [
      [1, 0.4, 0],
      [14, 0.4, 0],
      [26, 0, 0],
      [49, 0, 0],
      [96, 1.5, 0],
    ];
    walk(doc, ben, keys);
    const scene = new DeskScene(doc);
    expect(scene.seat(ben, 1)).not.toBeNull();
    expect(scene.seat(ben, 40)).toBeNull();
    const cut = (first: number) =>
      shots(doc, [
        { name: 'Up', camera: front, frame_start: first, frame_end: 48, subjects: [ben] },
        { name: 'On', camera: front, frame_start: 49, frame_end: 96, subjects: [ben], continuity: 'cut' },
      ]);
    const dir = () => checkShots(doc).issues.filter((i) => i.code === 'screen_direction');
    // seated at the start: on his feet from frame 20 or so, he hardly moves
    cut(1);
    expect(dir()).toEqual([]);
    // on his feet at both ends of a shot, the same move to the left is a crossing, then the other way
    applyPose(doc, ben, 'stand', { frame: 1, blend_frames: 1 });
    cut(1);
    expect(dir().map((i) => i.objects)).toEqual([[ben]]);
  });

  it('jump_cut between near-identical setups of the same subjects, not after a real change of angle', () => {
    const { doc, A } = alone();
    const c1 = rideoCamera(doc, 'C1', [0, 1.581, 2.131], [0, 1.224, 0], 35);
    const c2 = rideoCamera(doc, 'C2', [0.3, 1.581, 2.1], [0, 1.224, 0], 35);
    const c3 = rideoCamera(doc, 'C3', [2.131, 1.581, 0], [0, 1.224, 0], 35);
    const s = shots(doc, [
      { name: 'A', camera: c1, frame_start: 1, frame_end: 24, subjects: [A] },
      { name: 'B', camera: c2, frame_start: 25, frame_end: 48, subjects: [A] },
      { name: 'C', camera: c3, frame_start: 49, frame_end: 72, subjects: [A] },
    ]);
    const jumps = checkShots(doc).issues.filter((i) => i.code === 'jump_cut');
    expect(jumps.map((i) => i.shot)).toEqual([s.B.id]);
    expect(jumps[0].message).toMatch(/camera turned 8° \(less than 30°\)/);
  });

  it('shot_gap beyond the pre-roll, and physics_unbaked for live rigid bodies', () => {
    const { doc, A, cam } = alone();
    const s = shots(doc, [
      { name: 'One', camera: cam, frame_start: 1, frame_end: 24, subjects: [A] },
      { name: 'Two', camera: cam, frame_start: 37, frame_end: 60, subjects: [A], pre_roll: 12 },
      { name: 'Three', camera: cam, frame_start: 80, frame_end: 100, subjects: [A], pre_roll: 12 },
    ]);
    const gaps = checkShots(doc).issues.filter((i) => i.code === 'shot_gap');
    expect(gaps.map((i) => [i.shot, i.severity])).toEqual([[s.Three.id, 'info']]);
    expect(gaps[0].message).toMatch(/^19 scene frames between shot 'Two' \(ends at 60\) and shot 'Three'/);
    const ball = landmark(doc, 'ball', 3, -3, 0.3, 0.3, 0.3);
    doc.updateObject(ball, { rigid_body: defaultRigidBody('ACTIVE') });
    const live = checkShots(doc).issues.filter((i) => i.code === 'physics_unbaked');
    expect(live).toMatchObject([{ shot: null, objects: [ball], severity: 'info' }]);
    doc.updateObject(ball, { rigid_body: { ...defaultRigidBody('ACTIVE'), kinematic: true } });
    expect(checkShots(doc).issues.filter((i) => i.code === 'physics_unbaked')).toEqual([]);
  });
});

describe("rideo's blocking sentences and layouts", () => {
  it("says where the sun is: rideo's default sun from a front camera is ahead of it, behind the scene", () => {
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', 0, 0, 0);
    const cam = rideoCamera(doc, 'Cam', [0, 1.581, 2.131], [0, 1.224, 0], 35);
    const s = shots(doc, [
      { name: 'S', camera: cam, frame_start: 1, frame_end: 24, framing: 'medium', subjects: [A] },
    ]);
    expect(blockingLine(doc, s.S, 1)).toBe(
      'Blocking: Ada is in the centre, facing the camera. Light: the sun is ahead of the camera, behind the scene.',
    );
    // rideo's sun vector for 135°/40°, in editor axes
    expectNear(rideoSunVector(135, 40), [0.5416752204197018, 0.5416752204197018, 0.6427876096865393], 1e-12);
  });

  /** rideo's layout scene: a lake and a barn behind, Ada walking right while Ben waits. */
  function layoutScene() {
    const doc = deskDoc();
    setDeskSettings(doc, { set_width: 12, set_depth: 10 });
    landmark(doc, 'the lake', 0, -4, 6, 2, 0.05);
    landmark(doc, 'a barn', 3, -4.5, 3, 2, 3);
    const A = standIn(doc, 'Ada', -1, 0.8, 90);
    const B = standIn(doc, 'Ben', 1, -1.5, 0);
    walk(doc, A, [
      [1, -1, 0.8],
      [48, 1.5, 0.8],
    ]);
    const cam = rideoCamera(doc, 'Cam', [3.716, 1.581, 2.881], [0, 0.85, -0.35], 24);
    const s = shots(doc, [
      { name: 'S', camera: cam, frame_start: 1, frame_end: 48, framing: 'wide', subjects: [A, B] },
    ]);
    return { doc, A, B, shot: s.S };
  }

  it('lays out a wide two-shot as rideo does: thirds, facings, what is behind, the light and the moves', () => {
    const { doc, shot } = layoutScene();
    const scene = new DeskScene(doc);
    const view = layoutView(scene, shot, 1, scene.camera(shot.camera!, 1))!;
    const [ada, ben] = view.subjects;
    expect(ada).toMatchObject({ name: 'Ada', side: 'left', in_frame: true, depth_label: null, edge: null });
    expect(ada.x).toBeCloseTo(-0.41272100815927343, 3);
    expect(ada.y).toBeCloseTo(0.17811753162900318, 3);
    expect(ada.depth).toBeCloseTo(4.9233421887979265, 3);
    expect(viewFacing(ada)).toBe('camera');
    expect(ada.to).toEqual({ side: 'centre', toward: 'camera' });
    expect(ben).toMatchObject({ name: 'Ben', side: 'right', to: null });
    expect(viewFacing(ben)).toBe('camera');
    expect(view).toMatchObject({ behind: ['the lake'], light: 'right', light_side: null, interior: false });
    expect(blockingLine(doc, shot, 1)).toBe(
      'Blocking: Ada is left of frame, facing the camera; Ben is right of frame, facing the camera. Behind them: the lake. Light: the sun comes from the right.',
    );
    expect(blockingMoves(doc, shot)).toBe('Ada walks towards the camera.');
  });

  it('places the sun at every azimuth, inside the key light of an interior', () => {
    const golden: Record<number, [string, string | null, string]> = {
      0: ['behind', 'left', 'the sun is behind the camera, on the left'],
      45: ['behind', null, 'the sun is behind the camera'],
      90: ['behind', 'right', 'the sun is behind the camera, on the right'],
      135: ['right', null, 'the sun comes from the right'],
      180: ['ahead', null, 'the sun is ahead of the camera, behind the scene'],
      225: ['ahead', null, 'the sun is ahead of the camera, behind the scene'],
      270: ['ahead', null, 'the sun is ahead of the camera, behind the scene'],
      315: ['left', null, 'the sun comes from the left'],
    };
    const { doc, shot } = layoutScene();
    const blocking =
      'Blocking: Ada is left of frame, facing the camera; Ben is right of frame, facing the camera. Behind them: the lake.';
    for (const [az, [light, side, words]] of Object.entries(golden)) {
      doc.updateWorld({
        environment: 'SKY',
        sun_rotation: skySunRotation(Number(az)),
        sun_elevation: (40 * Math.PI) / 180,
      });
      const scene = new DeskScene(doc);
      const view = layoutView(scene, shot, 1, scene.camera(shot.camera!, 1))!;
      expect([view.light, view.light_side], `azimuth ${az}`).toEqual([light, side]);
      expect(blockingLine(doc, shot, 1), `azimuth ${az}`).toBe(`${blocking} Light: ${words}.`);
    }
    // the set's sky drives the light too
    buildSet(doc, {
      width: 12,
      depth: 10,
      ground: 'grass',
      interior: false,
      sun_azimuth_deg: 315,
      sun_elevation_deg: 40,
      sky: true,
    });
    expect(blockingLine(doc, shot, 1)).toBe(`${blocking} Light: the sun comes from the left.`);
    // a sun lamp instead of the sky
    buildSet(doc, {
      width: 12,
      depth: 10,
      ground: 'grass',
      interior: false,
      sun_azimuth_deg: 0,
      sun_elevation_deg: 40,
      sky: false,
    });
    expect(blockingLine(doc, shot, 1)).toBe(`${blocking} Light: the sun is behind the camera, on the left.`);
    setDeskSettings(doc, { interior: true });
    doc.updateWorld({
      environment: 'SKY',
      sun_rotation: skySunRotation(135),
      sun_elevation: (40 * Math.PI) / 180,
    });
    buildSet(doc, {
      width: 12,
      depth: 10,
      ground: 'wood',
      interior: true,
      sun_azimuth_deg: 135,
      sun_elevation_deg: 40,
      sky: true,
    });
    expect(blockingLine(doc, shot, 1)).toBe(`${blocking} Light: the key light comes from the right.`);
  });

  it('leaves the depth words to the actors when a prop is among the subjects (rideo lays out characters only)', () => {
    const doc = deskDoc();
    const ada = standIn(doc, 'Ada', -0.8, 1.5, 0);
    const ben = standIn(doc, 'Ben', 0.8, -0.2, 0);
    const crate = prop(doc, 'crate', 0.2, 2.6, 1);
    const cam = rideoCamera(doc, 'Cam', [0, 1.6, 5], [0, 1, 0], 24);
    // rideo's sentence for this staging (the crate is no character)
    const said =
      'Blocking: Ada is in the centre in the foreground, facing the camera; Ben is in the centre, facing the camera. Light: the sun is ahead of the camera, behind the scene.';
    for (const subjects of [
      [ada, ben],
      [ada, ben, crate],
      [crate, ada, ben],
    ]) {
      const s = shots(doc, [
        { name: 'S', camera: cam, frame_start: 1, frame_end: 24, framing: 'wide', subjects },
      ]);
      expect(blockingLine(doc, s.S, 1), subjects.length.toString()).toBe(said);
      const scene = new DeskScene(doc);
      const view = layoutView(scene, s.S, 1, scene.camera(cam, 1))!;
      expect(view.subjects).toHaveLength(subjects.length);
      expect(view.subjects.find((e) => e.subject === ada)!.depth_label).toBe('foreground');
      expect(view.subjects.find((e) => e.subject === ben)!.depth_label).toBeNull();
    }
  });

  it("names the shoulder of an over-the-shoulder shot, rideo's six facings and the depth of a deep staging", () => {
    const doc = deskDoc();
    const A = standIn(doc, 'Ada', -0.8, 0, 90);
    const B = standIn(doc, 'Ben', 0.8, 0, 270, 1.8);
    const ots = rideoCamera(doc, 'OTS', [-1.382, 1.462, 0.339], [0.8, 1.674, 0], 50);
    const s = shots(doc, [
      {
        name: 'OTS',
        camera: ots,
        frame_start: 1,
        frame_end: 24,
        framing: 'over_shoulder',
        angle: 'over_shoulder',
        subjects: [A, B],
      },
    ]);
    const scene = new DeskScene(doc);
    const view = layoutView(scene, s.OTS, 1, scene.camera(ots, 1))!;
    expect(view.subjects[0]).toMatchObject({ name: 'Ada', in_frame: false, edge: 'left', side: 'left' });
    expect(viewFacing(view.subjects[0])).toBe('away');
    expect(view.subjects[1]).toMatchObject({ name: 'Ben', in_frame: true, side: 'centre' });
    expect(blockingLine(doc, s.OTS, 1)).toBe(
      "Blocking: Ben is in the centre, facing the camera, Ada's shoulder in the left foreground. Light: the sun is ahead of the camera, behind the scene.",
    );

    const facings: Record<number, string> = {
      0: 'camera',
      30: 'camera',
      50: 'camera_right',
      80: 'right',
      100: 'right',
      140: 'right',
      180: 'away',
      200: 'away',
      230: 'left',
      280: 'left',
      320: 'camera_left',
    };
    for (const [deg, facing] of Object.entries(facings)) {
      const d = deskDoc();
      const a = standIn(d, 'Ada', 0, 0, Number(deg));
      const cam = rideoCamera(d, 'Cam', [0, 1.581, 2.131], [0, 1.224, 0], 35);
      const sh = shots(d, [{ name: 'S', camera: cam, frame_start: 1, frame_end: 24, subjects: [a] }]);
      const sc = new DeskScene(d);
      expect(viewFacing(layoutView(sc, sh.S, 1, sc.camera(cam, 1))!.subjects[0]), `facing ${deg}°`).toBe(
        facing,
      );
    }

    const deep = deskDoc();
    const ada = standIn(deep, 'Ada', -0.6, 2, 0);
    const ben = standIn(deep, 'Ben', 0.4, -3, 0);
    const cy = standIn(deep, 'Cy', 0.9, -0.5, 0);
    walk(deep, cy, [
      [1, 0.9, -0.5],
      [24, 0.9, 2.5],
    ]);
    const cam = rideoCamera(deep, 'Cam', [0, 1.6, 7], [0, 1, 0], 24);
    const sh = shots(deep, [
      { name: 'Deep', camera: cam, frame_start: 1, frame_end: 24, framing: 'wide', subjects: [ada, ben, cy] },
    ]);
    const sc = new DeskScene(deep);
    const dv = layoutView(sc, sh.Deep, 1, sc.camera(cam, 1))!;
    expect(dv.subjects.map((e) => e.depth_label)).toEqual(['foreground', null, null]);
    expect(dv.subjects[2].to).toEqual({ side: 'centre', toward: 'camera' });
    expect(blockingLine(deep, sh.Deep, 1)).toBe(
      'Blocking: Ada is in the centre in the foreground, facing the camera; Ben is in the centre, facing the camera; Cy is in the centre, facing the camera. Light: the sun is ahead of the camera, behind the scene.',
    );
    expect(blockingMoves(deep, sh.Deep)).toBe('Cy walks towards the camera.');
  });
});
