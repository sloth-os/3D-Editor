import { describe, expect, it } from 'vitest';
import type { DeskFraming } from '../src/doc/types';
import type { SceneDoc } from '../src/doc/scene-doc';
import { createCube } from '../src/mesh/primitives';
import { createActor } from '../src/desk/characters';
import { DeskScene, isWaterLabel, projectPoint, viewFromPose } from '../src/desk/layout';
import {
  FRAMING_TABLE,
  bodySeen,
  cameraMoveOf,
  clearView,
  defaultAngle,
  shotSpec,
  solveCamera,
  type LinePoints,
  type SolveSpec,
  DESK_SENSOR_WIDTH_MM,
} from '../src/desk/solver';
import { lineOfAction, linePointsAt, mainPair, mainPairOf } from '../src/desk/line';
import { keepShotInFrame } from '../src/desk/moves';
import { LAYOUT_THIRD } from '../src/desk/plan';
import { setShots } from '../src/desk/shots';
import { DESK_PROPS } from '../src/desk/props';
import { deskDoc, ed, expectNear, landmark, prop, rideo, rideoCamera, standIn } from './desk-fixtures';

/*
 * The camera solver against rideo's own solveCamera (packages/shared/src/blocking): the values below
 * were computed by running rideo's functions on the same blockings and are frozen here in rideo's
 * coordinates (x right, y up, z toward the audience), rounded to the millimetre as rideo places
 * cameras. The scenes are laid out with rideo's numbers (desk-fixtures.ts).
 */

interface Golden {
  pos: number[];
  target: number[];
  lens: number;
  end: { pos: number[]; target: number[] } | null;
}

const spec = (framing: DeskFraming, subjects: string[], o: Partial<SolveSpec> = {}): SolveSpec => ({
  framing,
  angle: 'front',
  height: 'eye',
  move: null,
  lens_mm: FRAMING_TABLE[framing].lens_mm,
  subjects,
  ...o,
});

function expectSolved(
  scene: DeskScene,
  s: SolveSpec,
  g: Golden,
  what: string,
  o: { line?: LinePoints | null; fallbackTarget?: [number, number, number] } = {},
): void {
  const c = solveCamera(scene, s, 1, o);
  expectNear(rideo(c.position), g.pos, 1.5e-3, `${what} position`);
  expectNear(rideo(c.target), g.target, 1.5e-3, `${what} target`);
  expect(c.lens_mm, `${what} lens`).toBe(g.lens);
  if (!g.end) expect(c.end, `${what} end`).toBeNull();
  else {
    expectNear(rideo(c.end!.position), g.end.pos, 1.5e-3, `${what} end position`);
    expectNear(rideo(c.end!.target), g.end.target, 1.5e-3, `${what} end target`);
  }
}

const cam = (pos: number[], target: number[], lens: number, end: Golden['end'] = null): Golden => ({
  pos,
  target,
  lens,
  end,
});

/** One stand-in at the origin facing the audience. */
function single(aspect = 16 / 9, height = 1.7): { doc: SceneDoc; scene: DeskScene; a: string } {
  const doc = deskDoc(aspect);
  const a = standIn(doc, 'Ada', 0, 0, 0, height);
  return { doc, scene: new DeskScene(doc), a };
}

/** Ada at x −0.8 and Ben (1.8 m) at x 0.8 facing each other. */
function two(aspect = 16 / 9) {
  const doc = deskDoc(aspect);
  const a = standIn(doc, 'Ada', -0.8, 0, 90);
  const b = standIn(doc, 'Ben', 0.8, 0, 270, 1.8);
  return { doc, scene: new DeskScene(doc), a, b };
}

describe('solveCamera (rideo goldens)', () => {
  it('frames a single subject at every framing (16:9 and 9:16)', () => {
    const golden: Record<DeskFraming, Golden> = {
      extreme_wide: cam([0, 1.581, 8.859], [0, 0.85, 0], 18),
      wide: cam([0, 1.581, 4.924], [0, 0.85, 0], 24),
      full: cam([0, 1.581, 3.474], [0, 0.884, 0], 35),
      medium: cam([0, 1.581, 2.131], [0, 1.224, 0], 35),
      medium_close: cam([0, 1.581, 2.087], [0, 1.36, 0], 50),
      close_up: cam([0, 1.581, 1.889], [0, 1.564, 0], 85),
      extreme_close_up: cam([0, 1.581, 1.086], [0, 1.581, 0], 100),
      over_shoulder: cam([0, 1.581, 2.715], [0, 1.496, 0], 50),
      pov: cam([0, 1.581, 3.456], [0, 1.53, 0], 28),
      insert: cam([0, 1.581, 1.319], [0, 0.935, 0], 85),
    };
    const { scene, a } = single();
    for (const [framing, g] of Object.entries(golden) as [DeskFraming, Golden][])
      expectSolved(scene, spec(framing, [a]), g, framing);
    const tall = single(9 / 16);
    expectSolved(tall.scene, spec('wide', [tall.a]), cam([0, 1.581, 1.395], [0, 0.85, 0], 24), '9:16 wide');
    expectSolved(
      tall.scene,
      spec('medium', [tall.a]),
      cam([0, 1.581, 0.583], [0, 1.224, 0], 35),
      '9:16 medium',
    );
    expectSolved(
      tall.scene,
      spec('close_up', [tall.a]),
      cam([0, 1.581, 0.597], [0, 1.564, 0], 85),
      '9:16 close up',
    );
  });

  it('places the camera at every height and angle, with a given lens', () => {
    const { scene, a } = single();
    const heights = {
      medium: {
        eye: cam([0, 1.581, 2.131], [0, 1.224, 0], 35),
        low: cam([0, 0.4, 1.997], [0, 1.224, 0], 35),
        high: cam([0, 2.9, 1.363], [0, 1.224, 0], 35),
        overhead: cam([0, 5.7, 0.648], [0, 1.224, 0], 35),
      },
      wide: {
        eye: cam([0, 1.581, 4.924], [0, 0.85, 0], 24),
        low: cam([0, 0.4, 4.957], [0, 0.85, 0], 24),
        high: cam([0, 2.9, 4.536], [0, 0.85, 0], 24),
        overhead: cam([0, 5.7, 1.493], [0, 0.85, 0], 24),
      },
    } as const;
    for (const [framing, byHeight] of Object.entries(heights))
      for (const [height, g] of Object.entries(byHeight))
        expectSolved(
          scene,
          spec(framing as DeskFraming, [a], { height: height as SolveSpec['height'] }),
          g,
          `${framing} ${height}`,
        );
    const angles = {
      front: cam([0, 1.581, 2.131], [0, 1.224, 0], 35),
      three_quarter_left: cam([1.222, 1.581, 1.745], [0, 1.224, 0], 35),
      three_quarter_right: cam([-1.222, 1.581, 1.745], [0, 1.224, 0], 35),
      profile_left: cam([2.131, 1.581, 0], [0, 1.224, 0], 35),
      profile_right: cam([-2.131, 1.581, 0], [0, 1.224, 0], 35),
      back: cam([0, 1.581, -2.131], [0, 1.224, 0], 35),
    } as const;
    for (const [angle, g] of Object.entries(angles))
      expectSolved(scene, spec('medium', [a], { angle: angle as SolveSpec['angle'] }), g, angle);
    // rideo rounds the lens to the millimetre
    expectSolved(
      scene,
      spec('medium', [a], { lens_mm: 60.4 }),
      cam([0, 1.581, 3.686], [0, 1.224, 0], 60),
      'lens',
    );
  });

  it("gives the end of each move the solver plans, and names the move from it (rideo's cameraMoveOf)", () => {
    const { scene, a } = single();
    const start = { pos: [0, 1.581, 2.131], target: [0, 1.224, 0] };
    const ends = {
      push_in: { pos: [0, 1.456, 1.385], target: [0, 1.224, 0] },
      pull_out: { pos: [0, 1.706, 2.877], target: [0, 1.224, 0] },
      dolly_left: { pos: [-1.5, 1.581, 2.131], target: [-1.5, 1.224, 0] },
      dolly_right: { pos: [1.5, 1.581, 2.131], target: [1.5, 1.224, 0] },
      orbit_left: { pos: [-1.065, 1.581, 1.846], target: [0, 1.224, 0] },
      orbit_right: { pos: [1.065, 1.581, 1.846], target: [0, 1.224, 0] },
      crane_up: { pos: [0, 3.581, 2.131], target: [0, 1.224, 0] },
    } as const;
    for (const [move, end] of Object.entries(ends)) {
      const s = spec('medium', [a], { move: move as SolveSpec['move'] });
      expectSolved(
        scene,
        s,
        { ...start, lens: 35, end: { pos: [...end.pos], target: [...end.target] } },
        move,
      );
      const c = solveCamera(scene, s, 1);
      expect(cameraMoveOf(c, c.end), move).toBe(move);
    }
    const still = solveCamera(scene, spec('medium', [a]), 1);
    // no end, or an end too close to call: no move
    expect(cameraMoveOf(still, null)).toBeNull();
    const nudged = {
      position: [still.position[0] + 0.05, still.position[1], still.position[2]],
      target: still.target,
    };
    expect(cameraMoveOf(still, nudged as typeof still)).toBeNull();
  });

  it('follows a turned, taller subject off the origin, a sitting one and a small one', () => {
    const doc = deskDoc();
    const a = standIn(doc, 'Ada', 1.5, -2, 130, 1.9);
    const scene = new DeskScene(doc);
    const turned = {
      front: cam([3.287, 1.767, -3.499], [1.5, 1.52, -2], 50),
      three_quarter_left: cam([2.104, 1.767, -4.253], [1.5, 1.52, -2], 50),
      profile_right: cam([2.999, 1.767, -0.213], [1.5, 1.52, -2], 50),
      back: cam([-0.287, 1.767, -0.501], [1.5, 1.52, -2], 50),
    } as const;
    for (const [angle, g] of Object.entries(turned))
      expectSolved(
        scene,
        spec('medium_close', [a], { angle: angle as SolveSpec['angle'] }),
        g,
        `turned ${angle}`,
      );
    // sitting: the posed height is 0.72 of 1.7 m (CHARACTERS reports the posed head)
    const sitting = single(16 / 9, 0.72 * 1.7);
    expectSolved(
      sitting.scene,
      spec('medium', [sitting.a]),
      cam([0, 1.138, 1.534], [0, 0.881, 0], 35),
      'sitting',
    );
    const small = single(16 / 9, 0.4);
    expectSolved(
      small.scene,
      spec('medium', [small.a], { height: 'low' }),
      cam([0, 0.24, 0.646], [0, 0.288, 0], 35),
      'small medium',
    );
    expectSolved(
      small.scene,
      spec('wide', [small.a], { height: 'low' }),
      cam([0, 0.24, 1.493], [0, 0.2, 0], 24),
      'small wide',
    );
  });

  it('frames two subjects: fronts, three-quarters, back, over the shoulder both ways and points of view', () => {
    const { scene, a, b } = two();
    expectSolved(scene, spec('wide', [a, b]), cam([0, 1.674, 5.213], [0, 0.9, 0], 24), 'wide');
    expectSolved(scene, spec('medium', [a, b]), cam([0, 1.674, 2.256], [0, 1.296, 0], 35), 'medium');
    expectSolved(
      scene,
      spec('medium', [a, b], { angle: 'three_quarter_left' }),
      cam([1.375, 1.674, 1.964], [0, 1.296, 0], 35),
      'medium three-quarter',
    );
    expectSolved(
      scene,
      spec('medium', [a, b], { angle: 'back' }),
      cam([0, 1.674, -2.256], [0, 1.296, 0], 35),
      'medium back',
    );
    expectSolved(
      scene,
      spec('over_shoulder', [a, b], { angle: 'over_shoulder' }),
      cam([-1.382, 1.462, 0.339], [0.8, 1.674, 0], 50),
      'over Ada',
    );
    expectSolved(
      scene,
      spec('over_shoulder', [b, a], { angle: 'over_shoulder' }),
      cam([1.382, 1.548, -0.339], [-0.8, 1.581, 0], 50),
      'over Ben',
    );
    expectSolved(
      scene,
      spec('pov', [a, b], { angle: 'pov' }),
      cam([-0.68, 1.581, 0], [0.8, 1.674, 0], 28),
      "Ada's view of Ben",
    );
    expectSolved(
      scene,
      spec('pov', [a], { angle: 'pov' }),
      cam([-0.68, 1.581, 0], [3.32, 1.581, 0], 28),
      "Ada's view",
    );
    const tall = two(9 / 16);
    expectSolved(
      tall.scene,
      spec('medium', [tall.a, tall.b]),
      cam([0, 1.674, 2.246], [0, 1.296, 0], 35),
      '9:16',
    );
  });

  it("stands a composed over-the-shoulder back, so the near shoulder edges the frame (a host's blocking)", () => {
    const { scene, a, b } = two();
    const plain = solveCamera(scene, spec('over_shoulder', [a, b], { angle: 'over_shoulder' }), 1);
    const composed = solveCamera(
      scene,
      spec('over_shoulder', [a, b], { angle: 'over_shoulder', compose: true }),
      1,
    );
    // Ada at x -0.8 facing Ben at 0.8: the camera behind her, further back than rideo's
    const [cx, , cz] = rideo(composed.position);
    const [px] = rideo(plain.position);
    expect(-0.8 - cx).toBeGreaterThan(-0.8 - px + 0.2);
    expect(cz).toBeGreaterThan(0);
    expect(composed.lens_mm).toBe(plain.lens_mm);
    // how much of the frame's width Ada covers (her bounds projected, clipped to the frame): nearly half
    // before, about a third now, Ben on the third beside her
    const cover = (c: {
      position: Readonly<[number, number, number]> | number[];
      target: unknown;
      lens_mm: number;
    }) => {
      const view = viewFromPose(
        c.position as [number, number, number],
        c.target as [number, number, number],
        c.lens_mm,
        scene.aspect,
      );
      const { min, max } = scene.subject(a, 1)!.bounds;
      const xs: number[] = [];
      for (const x of [min[0], max[0]])
        for (const y of [min[1], max[1]])
          for (const z of [min[2], max[2]]) {
            const p = projectPoint(view, [x, y, z]);
            if (Number.isFinite(p.x)) xs.push(p.x);
          }
      return Math.max(0, Math.min(1, Math.max(...xs)) - Math.max(-1, Math.min(...xs))) / 2;
    };
    expect(cover(plain)).toBeGreaterThan(0.42);
    expect(cover(composed)).toBeGreaterThan(0.2);
    expect(cover(composed)).toBeLessThan(0.4);
  });

  it("puts a composed over-the-shoulder's far subject on the third away from the near shoulder", () => {
    // the hiking film's round 29, C2·S4: planned "Sammy at frame RIGHT", the camera looked at his eyes in the middle of
    // the frame ("Sammy sits centre, not frame right")
    const { scene, a, b } = two();
    const sides = (near: string, far: string, compose: boolean) => {
      const c = solveCamera(
        scene,
        spec('over_shoulder', [near, far], { angle: 'over_shoulder', compose }),
        1,
      );
      const view = viewFromPose(c.position, c.target, c.lens_mm, scene.aspect);
      const x = (id: string) => projectPoint(view, scene.subject(id, 1)!.chest).x;
      return { near: x(near), far: x(far) };
    };
    // rideo's: the far one in the middle
    expect(Math.abs(sides(a, b, false).far)).toBeLessThan(0.1);
    // composed, over either one's shoulder: the far one past the third (rideo's plan thirds), on the side away from the
    // near one
    for (const [near, far] of [
      [a, b],
      [b, a],
    ] as const) {
      const s = sides(near, far, true);
      expect(Math.abs(s.far)).toBeGreaterThan(LAYOUT_THIRD);
      expect(Math.abs(s.far)).toBeLessThan(0.5);
      expect(Math.abs(s.near)).toBeGreaterThan(LAYOUT_THIRD);
      expect(Math.sign(s.near)).toBe(-Math.sign(s.far));
    }
  });

  it("looks at a composed over-the-shoulder's far subject in the middle where its plan puts it in the centre", () => {
    // the hiking film's rounds 46 and 47, C1·S3: "Rosie centre at 0.52", put on her third at 0.70 from 38° off Sammy's
    // back, "Sammy faces right, not away", his head sliced by the frame's edge
    const { scene, a, b } = two();
    const solved = (farCentre: boolean) => {
      const c = solveCamera(
        scene,
        spec('over_shoulder', [a, b], {
          angle: 'over_shoulder',
          compose: true,
          ...(farCentre ? { farCentre } : {}),
        }),
        1,
      );
      const view = viewFromPose(c.position, c.target, c.lens_mm, scene.aspect);
      const near = scene.subject(a, 1)!;
      const far = scene.subject(b, 1)!;
      // how far round (degrees) from straight behind the near one the camera stands, on the floor
      const back = [near.feet[0] - far.feet[0], near.feet[1] - far.feet[1]] as const;
      const to = [c.position[0] - near.feet[0], c.position[1] - near.feet[1]] as const;
      const cos = (back[0] * to[0] + back[1] * to[1]) / (Math.hypot(...back) * Math.hypot(...to));
      return {
        far: projectPoint(view, far.chest).x,
        head: projectPoint(view, near.head).x,
        off: (Math.acos(cos) * 180) / Math.PI,
      };
    };
    const third = solved(false);
    const centre = solved(true);
    expect(Math.abs(third.far)).toBeGreaterThan(LAYOUT_THIRD);
    expect(Math.abs(centre.far)).toBeLessThan(LAYOUT_THIRD);
    // nearer straight behind the near one, its head in the frame
    expect(centre.off).toBeLessThan(third.off);
    expect(Math.abs(centre.head)).toBeLessThanOrEqual(0.85);
    // a host's plan puts it there (shotSpec): its far one, the second of its cast, in the centre
    const shot = (side: 'centre' | 'right') => ({
      framing: 'over_shoulder' as const,
      angle: null,
      height: null,
      move: null,
      lens_mm: null,
      subjects: [a, b],
      layout: [
        { subject: a, side: 'left' as const, facing: 'away' as const },
        { subject: b, side, facing: 'left' as const },
      ],
    });
    expect(shotSpec(scene, shot('centre'), 0, null, true).farCentre).toBe(true);
    expect(shotSpec(scene, shot('right'), 0, null, true).farCentre).toBeUndefined();
    expect(shotSpec(scene, shot('centre'), 0, null, false).farCentre).toBeUndefined();
  });

  it('turns a composed over-the-shoulder toward a near subject it would leave a sliver of', () => {
    const { scene, a, b } = two();
    const cover = (c: { position: number[] | Readonly<number[]>; target: unknown; lens_mm: number }) => {
      const view = viewFromPose(
        c.position as [number, number, number],
        c.target as [number, number, number],
        c.lens_mm,
        scene.aspect,
      );
      const { min, max } = scene.subject(a, 1)!.bounds;
      const xs: number[] = [];
      for (const x of [min[0], max[0]])
        for (const y of [min[1], max[1]])
          for (const z of [min[2], max[2]]) {
            const p = projectPoint(view, [x, y, z]);
            if (Number.isFinite(p.x)) xs.push(p.x);
          }
      return Math.max(0, Math.min(1, Math.max(...xs)) - Math.max(-1, Math.min(...xs))) / 2;
    };
    // far out beside Ada: aimed at Ben's eyes, she is a sliver at the frame's edge
    const ots = spec('over_shoulder', [a, b], { angle: 'over_shoulder' });
    const wide = { ots: [1.05, 1.6] as const };
    const plain = solveCamera(scene, ots, 1, wide);
    expect(cover(plain)).toBeLessThan(0.15);
    // composed, the camera turns toward her until she covers a fifth of the frame, Ben still well in it
    const composed = solveCamera(scene, { ...ots, compose: true }, 1, wide);
    expect(cover(composed)).toBeGreaterThan(0.2);
    const ben = projectPoint(
      viewFromPose(composed.position, composed.target, composed.lens_mm, scene.aspect),
      scene.subject(b, 1)!.eyes,
    );
    expect(Math.abs(ben.x)).toBeLessThan(0.65);
  });

  it('steps a composed over-the-shoulder that a piece blocks in toward the near shoulder', () => {
    const { doc, scene: before, a, b } = two();
    const ots = spec('over_shoulder', [a, b], { angle: 'over_shoulder', compose: true });
    const far = rideo(solveCamera(before, ots, 1).position);
    // a post a quarter of the way from that camera to Ada's chest
    const ada = rideo(before.subject(a, 1)!.chest);
    const px = far[0] + (ada[0] - far[0]) * 0.25;
    const pz = far[2] + (ada[2] - far[2]) * 0.25;
    landmark(doc, 'post', px, pz, 0.3, 0.3, 3);
    const scene = new DeskScene(doc);
    const blocked = solveCamera(scene, ots, 1);
    expect(clearView(scene, blocked, 1, [a, b])).toBe(false);
    const solved = solveCamera(scene, ots, 1, { clearView: true });
    expect(clearView(scene, solved, 1, [a, b])).toBe(true);
    // nearer Ada than the blocked one, still behind her and on Ben's eyes
    const p = rideo(solved.position);
    const dist = (q: number[]) => Math.hypot(q[0]! - ada[0]!, q[2]! - ada[2]!);
    expect(dist(p)).toBeLessThan(dist(far) - 0.2);
    expect(p[0]).toBeLessThan(-0.8);
    // Ben in the frame (where it stepped to see past the post, turned to his third only when Ada stays a third of it)
    const ben = projectPoint(
      viewFromPose(solved.position, solved.target, solved.lens_mm, scene.aspect),
      scene.subject(b, 1)!.chest,
    );
    expect(Math.abs(ben.x)).toBeLessThan(0.5);
    // an uncomposed one stands where it must
    const plain = spec('over_shoulder', [a, b], { angle: 'over_shoulder' });
    expectNear(
      rideo(solveCamera(scene, plain, 1, { clearView: true }).position),
      rideo(solveCamera(scene, plain, 1).position),
      1e-9,
      'uncomposed',
    );
  });

  it("keeps a composed over-the-shoulder's near subject to a third of the frame, its head in it, over one seated", () => {
    // the hiking film's round 18: Rosie (1.1 m) standing over Sammy sat on a root (0.84 m as posed), a 40 mm
    // over her shoulder; rideo's camera stood so near her that she filled 40 % of the frame, her head cut off
    const doc = deskDoc();
    const near = standIn(doc, 'Rosie', 0.85, 0.25, 135, 1.1);
    const far = standIn(doc, 'Sammy', 1.9, -0.8, 315, 0.84);
    const scene = new DeskScene(doc);
    const ots = spec('over_shoulder', [near, far], { angle: 'over_shoulder', compose: true, lens_mm: 40 });
    const c = solveCamera(scene, ots, 1);
    const view = viewFromPose(c.position, c.target, c.lens_mm, scene.aspect);
    const s = scene.subject(near, 1)!;
    // the top of her head inside the frame
    expect(projectPoint(view, s.head).y).toBeLessThan(1);
    // her body at the chest, a shoulder's width either side: at most about a third of the frame
    const xs = [-1, 1].map(
      (k) => projectPoint(view, [s.chest[0] + k * 0.13 * s.height, s.chest[1], s.chest[2]]).x,
    );
    const cover = (Math.min(1, Math.max(...xs)) - Math.max(-1, Math.min(...xs))) / 2;
    expect(cover).toBeLessThan(0.4);
    expect(cover).toBeGreaterThan(0.15);
    // Sammy's eyes in the frame
    const eyes = projectPoint(view, scene.subject(far, 1)!.eyes);
    expect(Math.abs(eyes.x)).toBeLessThan(0.8);
    expect(Math.abs(eyes.y)).toBeLessThan(0.8);
  });

  it("raises a long lens's composed over-the-shoulder that turns the near head into the frame, for room above it", () => {
    // the hiking film's round 38, C1·S3: a 70 mm over Sammy's shoulder (1.2 m) at Rosie (1.1 m) 1.7 m beyond him,
    // looking at her his head beside the frame; turned to put her on her third it came in, "Sammy's back of head is cut
    // by the top border … no margin above the ear"
    const doc = deskDoc();
    const near = standIn(doc, 'Sammy', -2, 0.35, 136.17, 1.2);
    const far = standIn(doc, 'Rosie', -0.8, -0.9, 316.17, 1.1);
    const scene = new DeskScene(doc);
    const c = solveCamera(
      scene,
      spec('over_shoulder', [near, far], { angle: 'over_shoulder', compose: true, lens_mm: 70 }),
      1,
    );
    const view = viewFromPose(c.position, c.target, c.lens_mm, scene.aspect);
    const s = scene.subject(near, 1)!;
    const head = projectPoint(view, s.head);
    // the top of his head in the frame, under its top by an eighth of the half-height or so
    expect(Math.abs(head.x)).toBeLessThan(1);
    expect(head.y).toBeLessThan(0.9);
    // Rosie still in the frame, on the side away from his shoulder, her eyes about as high as his
    const eyes = projectPoint(view, scene.subject(far, 1)!.eyes);
    expect(eyes.x).toBeGreaterThan(0.2);
    expect(eyes.x).toBeLessThan(0.8);
    expect(Math.abs(eyes.y - projectPoint(view, s.eyes).y)).toBeLessThan(0.35);
  });

  it("solves a host's shot framed over the shoulder as one, whatever angle it names", () => {
    const { scene, a, b } = two();
    const shot = {
      framing: 'over_shoulder' as const,
      angle: 'profile_right' as const,
      height: null,
      move: null,
      lens_mm: null,
      subjects: [a, b],
    };
    // rideo's solver takes the angle a shot names; a host's previz (composed) the framing's
    expect(shotSpec(scene, shot, 0).angle).toBe('profile_right');
    expect(shotSpec(scene, shot, 0, null, true).angle).toBe('over_shoulder');
    // one actor has no shoulder to stand behind
    expect(shotSpec(scene, { ...shot, subjects: [a] }, 0, null, true).angle).toBe('profile_right');
  });

  it('stands a composed over-the-shoulder at a long lens as much further back, the near one in the frame', () => {
    const { scene, a, b } = two();
    const placed = (lens_mm: number) => {
      const c = solveCamera(
        scene,
        spec('over_shoulder', [a, b], { angle: 'over_shoulder', compose: true, lens_mm }),
        1,
      );
      const view = viewFromPose(c.position, c.target, c.lens_mm, scene.aspect);
      const s = scene.subject(a, 1)!;
      return {
        from: Math.hypot(c.position[0] - s.feet[0], c.position[1] - s.feet[1]),
        head: projectPoint(view, s.eyes),
      };
    };
    const normal = placed(50);
    const long = placed(85);
    // 1.7 times as far from Ada, her head in the frame (at 85 mm from where a 50 mm stands, it was beside the
    // frame: a corner of her shoulder was all of her)
    expect(long.from / normal.from).toBeGreaterThan(1.5);
    expect(long.from / normal.from).toBeLessThan(1.9);
    expect(Math.abs(long.head.x)).toBeLessThan(1);
    expect(Math.abs(long.head.y)).toBeLessThan(1);
  });

  it('films a composed walk across its path at any angle it names, and leads two abreast it follows, not two in file', () => {
    const across = (c: ReturnType<typeof solveCamera>) => {
      const p = rideo(c.position);
      const t = rideo(c.target);
      return { x: p[0]! - t[0]!, z: p[2]! - t[2]! };
    };
    // Ada walks a metre to the right (rideo +x): from in front of her path at a profile angle, as from its front
    const { scene, a } = single();
    for (const angle of ['profile_left', 'three_quarter_right', 'front'] as const) {
      const d = across(
        solveCamera(scene, spec('medium', [a], { angle, compose: true }), 1, { travel: [1, 0] }),
      );
      expect(Math.abs(d.x), angle).toBeLessThan(0.15 * Math.abs(d.z));
      expect(d.z, angle).toBeGreaterThan(0);
    }
    // under a stride, by its angle (half a metre, two steps, is a walk: TRAVEL_ACROSS_M)
    const short = across(
      solveCamera(scene, spec('medium', [a], { angle: 'profile_left', compose: true }), 1, {
        travel: [0.3, 0],
      }),
    );
    const steps = across(
      solveCamera(scene, spec('medium', [a], { angle: 'profile_left', compose: true }), 1, {
        travel: [0.5, 0],
      }),
    );
    expect(Math.abs(steps.x)).toBeLessThan(0.15 * Math.abs(steps.z));
    expect(Math.abs(short.x)).toBeGreaterThan(Math.abs(short.z));
    // two walking abreast to the right: a camera that follows them leads them, from ahead and round to the
    // audience's side; one that does not films them across their path (from the audience's side)
    const doc = deskDoc();
    const left = standIn(doc, 'Ada', 0, 0.4, 90);
    const right = standIn(doc, 'Ben', 0, -0.4, 90);
    const pair = new DeskScene(doc);
    const lead = across(
      solveCamera(pair, spec('medium', [left, right], { compose: true, move: 'tracking_follow' }), 1, {
        travel: [1.5, 0],
      }),
    );
    expect(lead.x).toBeGreaterThan(1.5 * Math.abs(lead.z));
    expect(lead.z).toBeGreaterThan(0);
    const still = across(
      solveCamera(pair, spec('medium', [left, right], { compose: true }), 1, { travel: [1.5, 0] }),
    );
    expect(Math.abs(still.x)).toBeLessThan(0.15 * still.z);
    // two in single file it follows across their path, never led (round 70's C2·S7, stood so as its check asked, was
    // refitted to the lead its plan's solves without the line gave any two: "Closing walk goes toward the lens")
    const file = deskDoc();
    const behind = standIn(file, 'Ada', -0.4, 0, 90);
    const ahead = standIn(file, 'Ben', 0.4, 0, 90);
    const filed = across(
      solveCamera(
        new DeskScene(file),
        spec('medium', [behind, ahead], { compose: true, move: 'tracking_follow' }),
        1,
        {
          travel: [1.5, 0],
        },
      ),
    );
    expect(Math.abs(filed.x)).toBeLessThan(0.15 * filed.z);
  });

  it('frames a group of three', () => {
    const doc = deskDoc();
    const ids = [
      standIn(doc, 'Ada', -1.2, 0.3, 20),
      standIn(doc, 'Ben', 0, -0.4, 0, 1.8),
      standIn(doc, 'Cy', 1.1, 0.5, -30, 1.2),
    ];
    const scene = new DeskScene(doc);
    expectSolved(scene, spec('wide', ids), cam([2.594, 1.674, 4.637], [-0.033, 0.9, 0.133], 24), 'wide');
    expectSolved(
      scene,
      spec('medium', ids),
      cam([1.544, 1.674, 2.837], [-0.033, 1.296, 0.133], 35),
      'medium',
    );
    expectSolved(
      scene,
      spec('medium', ids, { angle: 'three_quarter_left' }),
      cam([2.016, 1.674, 1.078], [-0.033, 1.296, 0.133], 35),
      'three-quarter',
    );
    expectSolved(
      scene,
      spec('close_up', ids, { height: 'high' }),
      cam([3.224, 3, 5.717], [-0.033, 1.656, 0.133], 85),
      'close-up from high',
    );
  });

  it('frames the prop of an insert, and the fallback target of a shot without subjects', () => {
    const doc = deskDoc();
    const a = standIn(doc, 'Ada', 0.5, 0.2, 45);
    const kite = prop(doc, 'kite', -0.3, 0.6, 0.3);
    const scene = new DeskScene(doc);
    expectSolved(
      scene,
      spec('insert', [a, kite]),
      cam([0.012, 1.581, 0.912], [-0.3, 0.15, 0.6], 85),
      'insert',
    );
    expectSolved(scene, spec('wide', []), cam([0, 1.5, 1.407], [0, 1, 0], 24), 'no subjects', {
      fallbackTarget: [0, 0, 1],
    });
  });

  it('turns a camera a set piece blocks around its target to see past it, only when asked (clearView)', () => {
    const t = single();
    const s = spec('medium', [t.a]);
    const open = solveCamera(t.scene, s, 1);
    // a pillar on the line of sight, halfway between the camera and its target
    const mid = rideo([(open.position[0] + open.target[0]) / 2, (open.position[1] + open.target[1]) / 2, 0]);
    landmark(t.doc, 'pillar', mid[0], mid[2], 0.4, 0.4, 3);
    const blocked = new DeskScene(t.doc);
    // rideo's camera, as the goldens hold, does not look past it
    const kept = solveCamera(blocked, s, 1);
    expectNear(kept.position, open.position);
    expect(clearView(blocked, kept, 1)).toBe(false);
    const turned = solveCamera(blocked, s, 1, { clearView: true });
    expect(clearView(blocked, turned, 1)).toBe(true);
    // turned around its target: as far from it, at its height, the target kept
    const flat = (c: typeof open) => Math.hypot(c.position[0] - c.target[0], c.position[1] - c.target[1]);
    expect(flat(turned)).toBeCloseTo(flat(open), 1);
    expect(turned.position[2]).toBeCloseTo(open.position[2], 2);
    expectNear(turned.target, open.target);
    // a pillar beside the view leaves it as it was
    const aside = single();
    landmark(aside.doc, 'pillar', mid[0] + 2, mid[2], 0.4, 0.4, 3);
    const free = new DeskScene(aside.doc);
    expectNear(solveCamera(free, spec('medium', [aside.a]), 1, { clearView: true }).position, open.position);
  });

  it('turns a camera whose view of one of its subjects a set piece hides, the aim between them clear', () => {
    const t = two();
    const s = spec('medium', [t.a, t.b]);
    const open = solveCamera(t.scene, s, 1);
    // a pillar halfway between the camera and Ada (rideo x −0.8): the line to the aim between them passes it
    const at = rideo(open.position);
    landmark(t.doc, 'pillar', (at[0] - 0.8) / 2, at[2] / 2, 0.5, 0.5, 3);
    const scene = new DeskScene(t.doc);
    const kept = solveCamera(scene, s, 1);
    expect(clearView(scene, kept, 1)).toBe(true);
    expect(clearView(scene, kept, 1, s.subjects)).toBe(false);
    const turned = solveCamera(scene, s, 1, { clearView: true });
    expect(clearView(scene, turned, 1, s.subjects)).toBe(true);
  });

  it('raises, not turns, a camera a set piece blocks where its words keep its pair at one depth (level)', () => {
    // the hiking film's round 31, C3·S7: "at the SAME depth and scale", turned 30° off a footbridge's near rail, "he is
    // clearly smaller/deeper than Rosie"
    const t = two();
    const s = spec('medium', [t.a, t.b]);
    const open = solveCamera(t.scene, s, 1);
    // a post 1.5 m tall halfway between the camera and Ada: her chest hidden, her eyes over it
    const at = rideo(open.position);
    landmark(t.doc, 'post', (at[0] - 0.8) / 2, at[2] / 2, 0.5, 0.5, 1.5);
    const scene = new DeskScene(t.doc);
    // how much further from the lens one of the pair stands than the other
    const ratio = (c: typeof open) => {
      const f = [0, 1, 2].map((i) => c.target[i]! - c.position[i]!);
      const n = Math.hypot(f[0]!, f[1]!, f[2]!);
      const d = [t.a, t.b].map((id) => {
        const p = scene.subject(id, 1)!.chest;
        return [0, 1, 2].reduce((sum, i) => sum + (p[i]! - c.position[i]!) * f[i]!, 0) / n;
      });
      return Math.max(...d) / Math.min(...d);
    };
    expect(ratio(open)).toBeLessThan(1.02);
    const turned = solveCamera(scene, s, 1, { clearView: true });
    expect(clearView(scene, turned, 1, s.subjects)).toBe(true);
    expect(ratio(turned)).toBeGreaterThan(1.05);
    // kept at one depth: raised over it, looking down, square to the pair still
    const level = solveCamera(scene, { ...s, level: true }, 1, { clearView: true });
    expect(clearView(scene, level, 1, s.subjects)).toBe(true);
    expect(ratio(level)).toBeLessThan(1.02);
    expect(level.position[2]).toBeGreaterThan(open.position[2] + 0.3);
  });

  it('raises, not turns, a camera a set piece blocks where its words keep a rail below the feet (raise)', () => {
    // the hiking film's round 50, C3·S3: "perpendicular to the deck, lens high and tilted down 22° so the near rail
    // projects below her boots", turned off the footbridge's near rail onto the bridge's axis
    const t = two();
    const s = spec('medium', [t.a, t.b]);
    const open = solveCamera(t.scene, s, 1);
    const at = rideo(open.position);
    landmark(t.doc, 'post', (at[0] - 0.8) / 2, at[2] / 2, 0.5, 0.5, 1.5);
    const scene = new DeskScene(t.doc);
    const azimuth = (c: typeof open) => Math.atan2(c.position[0] - c.target[0], c.position[1] - c.target[1]);
    // turned round them, else raised over it where they keep a rail below their feet: square to them still
    const turned = solveCamera(scene, s, 1, { clearView: true });
    expect(Math.abs(azimuth(turned) - azimuth(open))).toBeGreaterThan(0.1);
    const raised = solveCamera(scene, { ...s, raise: true }, 1, { clearView: true });
    expect(clearView(scene, raised, 1, s.subjects)).toBe(true);
    expect(Math.abs(azimuth(raised) - azimuth(open))).toBeLessThan(0.02);
    expect(raised.position[2]).toBeGreaterThan(open.position[2] + 0.3);
  });

  it('counts a view whose eyes a beam crosses as blocked, though the chest is seen', () => {
    const t = single();
    const s = spec('medium', [t.a]);
    const open = solveCamera(t.scene, s, 1);
    expect(clearView(t.scene, open, 1, s.subjects)).toBe(true);
    // a thin beam halfway along the view, at the height of the line to Ada's eyes there
    const at = rideo(open.position);
    const eyes = rideo(t.scene.subject(t.a, 1)!.eyes);
    const mid = [(at[0] + eyes[0]) / 2, (at[1] + eyes[1]) / 2, (at[2] + eyes[2]) / 2];
    const beam = t.doc.addObject({
      type: 'MESH',
      name: 'beam',
      data: t.doc.addMesh('beam', createCube({ size: 1 })),
      location: ed(mid[0], mid[1], mid[2]),
      scale: [2, 0.06, 0.06],
      custom_props: { [DESK_PROPS.role]: 'landmark', [DESK_PROPS.label]: 'rail' },
    });
    expect(beam).toBeTruthy();
    const railed = new DeskScene(t.doc);
    expect(clearView(railed, open, 1, s.subjects)).toBe(false);
    expect(clearView(railed, solveCamera(railed, s, 1, { clearView: true }), 1, s.subjects)).toBe(true);
  });

  it("counts a rail across a composed full figure's legs as blocking it, and a close-up's face and chest alone", () => {
    const t = single();
    const full = spec('full', [t.a], { compose: true });
    const open = solveCamera(t.scene, full, 1);
    expect(bodySeen(full)).toBe('knees');
    expect(clearView(t.scene, open, 1, full.subjects, bodySeen(full))).toBe(true);
    // a thin rail halfway along the view, on the line to Ada's thighs (below the camera's aim, above her knees)
    const at = rideo(open.position);
    const s = t.scene.subject(t.a, 1)!;
    const thighs = rideo([s.feet[0], s.feet[1], s.feet[2] + (s.chest[2] - s.feet[2]) * (0.3 + 0.7 / 6)]);
    const mid = [0, 1, 2].map((i) => (at[i]! + thighs[i]!) / 2);
    t.doc.addObject({
      type: 'MESH',
      name: 'rail',
      data: t.doc.addMesh('rail', createCube({ size: 1 })),
      location: ed(mid[0]!, mid[1]!, mid[2]!),
      scale: [2, 0.05, 0.05],
      custom_props: { [DESK_PROPS.role]: 'landmark', [DESK_PROPS.label]: 'rail' },
    });
    const railed = new DeskScene(t.doc);
    // the face, the chest and the camera's aim are seen past it; the legs are not
    expect(clearView(railed, open, 1, full.subjects)).toBe(true);
    expect(clearView(railed, open, 1, full.subjects, bodySeen(full))).toBe(false);
    // a close-up, and a plain brief's camera, look at no more than the face and chest
    expect(bodySeen(spec('close_up', [t.a], { compose: true }))).toBeNull();
    expect(bodySeen(spec('full', [t.a]))).toBeNull();
    expect(bodySeen(spec('medium', [t.a], { compose: true }))).toBe('hips');
  });

  it('pushes the camera out of solid landmarks, not out of water', () => {
    const boxed = single();
    landmark(boxed.doc, 'hut', 0, 2.5, 2, 1.5, 2.5);
    expectSolved(
      new DeskScene(boxed.doc),
      spec('medium', [boxed.a]),
      cam([0, 1.829, 3.61], [0, 1.224, 0], 35),
      'pushed out of the hut',
    );
    // a 4 × 3 × 3 m box where the medium camera (rideo z 2.131, 1.581 m up) stands: water lets it
    // in, any other landmark pushes it out to where rideo pushes it out of a box
    const inside = cam([0, 1.581, 2.131], [0, 1.224, 0], 35);
    const pushed = cam([0, 1.911, 4.103], [0, 1.224, 0], 35);
    const solve = (label: string, props: Record<string, string> = {}) => {
      const t = single();
      const box = landmark(t.doc, label, 0, 2.5, 4, 3, 3);
      t.doc.updateObject(box, { custom_props: { ...t.doc.getObject(box)!.custom_props, ...props } });
      return { scene: new DeskScene(t.doc), a: t.a };
    };
    for (const label of ['lake', 'the ocean', 'a swimming pool', 'the pond by the barn', 'the bay']) {
      const t = solve(label);
      expectSolved(t.scene, spec('medium', [t.a]), inside, `in ${label}`);
    }
    for (const label of ['the lakeside cabin', 'the research hut', 'a pool table', 'the seats', 'sea wall']) {
      const t = solve(label);
      expectSolved(t.scene, spec('medium', [t.a]), pushed, `out of ${label}`);
    }
    // an explicit shape (rideo's landmark shape, set by the import) wins over the label
    const marked = solve('the bath', { desk_shape: 'water' });
    expectSolved(marked.scene, spec('medium', [marked.a]), inside, 'shape water');
    const boxShape = solve('the lake', { desk_shape: 'box' });
    expectSolved(boxShape.scene, spec('medium', [boxShape.a]), pushed, 'shape box');
    // a model's water part (store_part 'water', CATALOG's convention) lets cameras in, its other
    // parts do not
    const fountain = (part: string) => {
      const t = single();
      const root = t.doc.addObject({
        type: 'EMPTY',
        name: 'Fountain',
        location: ed(0, 0, 2.5),
        custom_props: { desk_role: 'landmark', desk_label: 'the fountain' },
      });
      t.doc.addObject({
        type: 'MESH',
        name: part,
        data: t.doc.addMesh(part, createCube({ size: 1 })),
        parent: root,
        location: [0, 0, 1.5],
        scale: [4, 3, 3],
        custom_props: { store_part: part },
      });
      return { scene: new DeskScene(t.doc), a: t.a };
    };
    const water = fountain('water');
    expectSolved(water.scene, spec('medium', [water.a]), inside, "the fountain's water");
    const basin = fountain('basin');
    expectSolved(basin.scene, spec('medium', [basin.a]), pushed, "the fountain's basin");
    expect(
      ['the lake', 'Lake', 'a swimming pool', 'the river', 'the pond by the barn', 'open water'].map(
        isWaterLabel,
      ),
    ).toEqual([true, true, true, true, true, true]);
    expect(
      ['the lakeside cabin', 'the research hut', 'a pool table', 'the seats', 'lake house', ''].map(
        isWaterLabel,
      ),
    ).toEqual([false, false, false, false, false, false]);
  });

  it('pushes a low camera out of a landmark sideways, not down through the floor (rideo)', () => {
    // rideo: Ada (1.18 m) at (−2.44, 2.46) facing 184°, a 3 × 3 × 3 barn at (−2.7, 1.2); a low
    // three-quarter close-up looks up at her from inside the barn and backs out of it
    const doc = deskDoc(7 / 3);
    const a = standIn(doc, 'Ada', -2.44, 2.46, 184, 1.18);
    landmark(doc, 'barn', -2.7, 1.2, 3, 3, 3);
    const scene = new DeskScene(doc);
    const s = spec('close_up', [a], { angle: 'three_quarter_left', height: 'low', lens_mm: 96 });
    expectSolved(scene, s, cam([-4.411, 0.05, 0.026], [-2.44, 1.086, 2.46], 96), 'low close-up');
    expect(scene.insideSolid(solveCamera(scene, s, 1).position, 1)).toBeNull();
  });
});

describe("a host's previz cameras (composed)", () => {
  it("stand a lone subject's three-quarter 50° round from its front, rideo's own 35°", () => {
    const doc = deskDoc();
    const a = standIn(doc, 'Ada', 0, 0, 90, 1.7);
    const scene = new DeskScene(doc);
    // the camera's way round from where she faces (rideo 90°: +x), on the floor
    const round = (s: SolveSpec) => {
      const c = solveCamera(scene, s, 1);
      const [x, , z] = rideo(c.position);
      return (Math.acos(x / Math.hypot(x, z)) * 180) / Math.PI;
    };
    for (const angle of ['three_quarter_left', 'three_quarter_right'] as const) {
      expect(round(spec('medium', [a], { angle })), angle).toBeCloseTo(35, 0);
      expect(round(spec('medium', [a], { angle, compose: true })), `${angle} composed`).toBeCloseTo(50, 0);
    }
    // a front and a profile as rideo's
    expect(round(spec('medium', [a], { angle: 'profile_left', compose: true }))).toBeCloseTo(90, 0);
    expect(round(spec('medium', [a], { compose: true }))).toBeCloseTo(0, 0);
  });
  it("keep a whole figure's feet in the frame, over its bottom: a full shot or a wider one, not a medium", () => {
    // round 24: "boots cropped at the bottom border", "a hand's width of dirt below both boots"
    const doc = deskDoc();
    const a = standIn(doc, 'Ada', 0, 0, 0, 1.7);
    const scene = new DeskScene(doc);
    const span = { frame_start: 1, frame_end: 1 };
    const feetY = (framing: DeskFraming) => {
      const s = spec(framing, [a], { compose: true });
      const c = solveCamera(scene, s, 1);
      // aimed at the head's height from where it stands: the eyes and the head in frame, the feet below it
      const sub = scene.subject(a, 1)!;
      const pose = {
        position: c.position,
        target: [c.target[0], c.target[1], sub.eyes[2]] as [number, number, number],
        lens: c.lens_mm,
      };
      const before = projectPoint(
        viewFromPose(pose.position, pose.target, pose.lens, scene.aspect),
        sub.feet,
      ).y;
      const kept = keepShotInFrame(scene, s, span, pose);
      return {
        before,
        after: projectPoint(viewFromPose(kept.position, kept.target, kept.lens, scene.aspect), sub.feet).y,
      };
    };
    const full = feetY('full');
    expect(full.before).toBeLessThan(-1);
    expect(full.after).toBeGreaterThanOrEqual(-0.921);
    // a medium cuts the figure at the thighs: its feet are not its to keep
    const medium = feetY('medium');
    expect(medium.after).toBeCloseTo(medium.before, 5);
  });
  it('keep a prop they frame whole: its corners inside the frame, a band over its top', () => {
    // round 24: "the post runs off the top edge of all three frames", "the post is clipped by the left border"
    const doc = deskDoc();
    const a = standIn(doc, 'Ada', 0, 0, 0, 1.7);
    const sign = prop(doc, 'trail sign', 1.2, 0, 1.6);
    const scene = new DeskScene(doc);
    const span = { frame_start: 1, frame_end: 1 };
    const s = spec('wide', [a, sign], { compose: true });
    const c = solveCamera(scene, s, 1);
    // half as far, aimed at Ada's feet: the sign's top out of the frame
    const pose = {
      position: [
        (c.position[0] + c.target[0]) / 2,
        (c.position[1] + c.target[1]) / 2,
        (c.position[2] + c.target[2]) / 2,
      ] as [number, number, number],
      target: [c.target[0], c.target[1], 0] as [number, number, number],
      lens: c.lens_mm,
    };
    const b = scene.bounds(sign, 1);
    const top = (p: typeof pose) =>
      Math.max(
        ...[b.min[0], b.max[0]].flatMap((x) =>
          [b.min[1], b.max[1]].map(
            (y) => projectPoint(viewFromPose(p.position, p.target, p.lens, scene.aspect), [x, y, b.max[2]]).y,
          ),
        ),
      );
    expect(top(pose)).toBeGreaterThan(1);
    const kept = keepShotInFrame(scene, s, span, pose);
    expect(top(kept)).toBeLessThanOrEqual(0.901);
  });
});

describe('actors CHARACTERS measures (their posed bodies)', () => {
  /** An adult built by CHARACTERS at the origin facing the audience, in `pose`. */
  function actor(pose: string, kind: 'adult' | 'horse' = 'adult') {
    const doc = deskDoc();
    const { actor: id } = createActor(doc, { kind, location: [0, 0, 0], facing_deg: 0, pose });
    return { doc, id, scene: new DeskScene(doc) };
  }

  it('stand on their mark (the armature origin), not on the middle of their soles', () => {
    for (const pose of ['stand', 'sit', 'sit_ground', 'lie']) {
      const { id, scene } = actor(pose);
      const s = scene.subject(id, 1)!;
      expect(s.posed, pose).toBe(true);
      expectNear([s.feet[0], s.feet[1]], [0, 0], 1e-9, `${pose} mark`);
      expect(s.height, pose).toBeCloseTo(s.head[2] - s.feet[2], 9);
    }
    // a lying horse rests on its body, its hooves up: it is as tall as its head is high
    const horse = actor('lie', 'horse');
    const h = horse.scene.subject(horse.id, 1)!;
    expect(h.feet[2]).toBeLessThan(0.1);
    expect(h.height).toBeGreaterThan(h.head[2] - 0.1);
  });

  it('are framed on their face in a close-up, whatever the pose and the angle', () => {
    for (const pose of ['stand', 'sit', 'sit_ground', 'lie']) {
      const { id, scene } = actor(pose);
      for (const angle of ['front', 'three_quarter_right', 'profile_left'] as const) {
        const c = solveCamera(scene, spec('close_up', [id], { angle }), 1);
        const view = viewFromPose(c.position, c.target, c.lens_mm, scene.aspect);
        const eyes = projectPoint(view, scene.subject(id, 1)!.eyes);
        const what = `${pose} ${angle}`;
        expect(eyes.depth, what).toBeGreaterThan(0.2);
        expect(Math.abs(eyes.x), what).toBeLessThan(0.2);
        expect(Math.abs(eyes.y), what).toBeLessThan(0.3);
      }
    }
  });

  it('frame a standing person where rideo frames its figure', () => {
    const { id, scene } = actor('stand');
    const s = scene.subject(id, 1)!;
    for (const framing of ['wide', 'medium', 'medium_close', 'close_up'] as const) {
      const c = solveCamera(scene, spec(framing, [id]), 1);
      // rideo's figure of the same height over the same mark
      const rideoTarget = s.feet[2] + Math.max(0.3, s.height) * FRAMING_TABLE[framing].look;
      expect(Math.abs(c.target[2] - rideoTarget), framing).toBeLessThan(0.02);
      expect(Math.hypot(c.target[0], c.target[1]), framing).toBeLessThan(0.1);
    }
  });
});

describe('the line of action in the solver', () => {
  /** rideo's shots: the pair wide, Ada close, the pair medium, Ben close; the first one placed. */
  function placed() {
    const t = two();
    const cam1 = rideoCamera(t.doc, 'Cam 1', [0, 1.674, 5.213], [0, 0.9, 0], 24);
    setShots(t.doc, [
      {
        id: 's1',
        name: 'S1',
        camera: cam1,
        frame_start: 1,
        frame_end: 24,
        framing: 'wide',
        subjects: [t.a, t.b],
      },
      { id: 's2', name: 'S2', frame_start: 25, frame_end: 48, framing: 'close_up', subjects: [t.a] },
      { id: 's3', name: 'S3', frame_start: 49, frame_end: 72, framing: 'medium', subjects: [t.a, t.b] },
      { id: 's4', name: 'S4', frame_start: 73, frame_end: 96, framing: 'close_up', subjects: [t.b] },
    ]);
    return { ...t, scene: new DeskScene(t.doc) };
  }

  it('takes the pair sharing the most shots and the side of the first camera framing both', () => {
    const { doc, scene, a, b } = placed();
    expect(mainPair(doc, scene)).toEqual([a, b]);
    expect(lineOfAction(scene)).toEqual({ a, b, side: 1 });
    // singles only: the two seen most
    expect(mainPairOf([{ subjects: ['x'] }, { subjects: ['y'] }, { subjects: ['y'] }], () => true)).toEqual([
      'y',
      'x',
    ]);
    expect(mainPairOf([{ subjects: ['x'] }], () => true)).toBeNull();
  });

  it("keeps later cameras on the scene's side, as rideo's solver does", () => {
    const { scene, a, b } = placed();
    const line = linePointsAt(scene, lineOfAction(scene), 25);
    expect(line).not.toBeNull();
    // the default angle of shot 2 (one actor, index 1) is three-quarter right
    expect(defaultAngle('close_up', 1, 1)).toBe('three_quarter_right');
    expect(
      shotSpec(
        scene,
        { framing: 'close_up', angle: null, height: null, move: null, lens_mm: null, subjects: [a] },
        1,
      ),
    ).toMatchObject({ angle: 'three_quarter_right', height: 'eye', lens_mm: 85 });
    const opts = { line };
    expectSolved(
      scene,
      spec('close_up', [a], { angle: 'three_quarter_right' }),
      cam([0.747, 1.581, 1.083], [-0.8, 1.564, 0], 85),
      'shot 2',
      opts,
    );
    expectSolved(
      scene,
      spec('close_up', [a], { angle: 'back' }),
      cam([-2.577, 1.581, 0.64], [-0.8, 1.564, 0], 85),
      'shot 2 from the back',
      opts,
    );
    expectSolved(
      scene,
      spec('medium', [a, b], { angle: 'back' }),
      cam([0, 1.674, -2.256], [0, 1.296, 0], 35),
      'shot 3 from the back',
      opts,
    );
    expectSolved(
      scene,
      spec('close_up', [b], { angle: 'profile_left' }),
      cam([0.8, 1.674, 2], [0.8, 1.656, 0], 85),
      'shot 4 in profile',
      opts,
    );
  });
});
