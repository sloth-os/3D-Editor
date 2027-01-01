import { legRigs, type LegRig } from '../desk/characters/gait';
import { restMatrices, requireActor, type ActorMeta } from '../desk/characters/rig';
import { isHumanoidKind } from '../desk/characters/kinds';
import { deskProp, inPicture, projectPoint, type CameraView, type DeskScene } from '../desk/layout';
import { DESK_PROPS } from '../desk/props';
import {
  CLOTHES_OVER,
  TRUNK_BONES,
  figureBody,
  farFromCapsule,
  placeCapsule,
  type FigureBody,
} from '../clips/follow-sim';
import { solePoints } from '../clips/ground';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { FrameState, heldFrame } from '../eval/frame-state';
import { readBy } from '../eval/reads';
import { invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { length3, transformPoint3 } from '../math/vec3';
import { STEP_M, type SetSpace } from '../sets/space';
import { aboardOf } from './aboard';

/*
 * Measures how the people of a film move while a shot shows them: where their soles are and whether they slide,
 * how fast their joints turn, whether an arm goes into a body, whether anybody moves at all. What is measured is
 * turned into findings by motion-findings.ts.
 */

/** One leg as it is measured: its soles in the frames of the bones they are on. */
interface Sole {
  leg: LegRig;
  /** Heel, ball, tip: the bone, and the place in its frame. */
  points: { bone: string; at: Vec3 }[];
}

interface Figure {
  id: string;
  name: string;
  meta: ActorMeta;
  object: ObjectData;
  /** How tall it stands (m), and that in shares of somebody of 1.7 m. */
  height: number;
  soles: Sole[];
  body: FigureBody;
  joints: readonly (readonly [bone: string, parent: string])[];
  /** Bones that tell whether it lives: body, hands, breath, face. */
  lively: string[];
  /** What it is read from. */
  reads: ReadonlySet<string>;
  person: boolean;
}

/** Where a foot is at a frame, in metres of what the figure stands on. */
export interface FootAt {
  /** How high its lowest point is over the ground there. */
  over: number;
  /** Heel, ball and tip. */
  at: Vec3[];
}

/** A figure at one frame it is seen at. */
export interface SeenAt {
  /** Scene frame. */
  frame: number;
  /** How much of the height of the picture it would fill. */
  large: number;
  /** Its origin, in metres of what it stands on. */
  origin: Vec3;
  /** Whether its feet carry it: nobody who sits, kneels or lies. */
  upright: boolean;
  feet: FootAt[];
  /** How far each joint has turned since the frame before (radians), by place in `joints`. */
  turned: Float32Array;
  /** How far anything of it is from where it was at the frame before (m). */
  moved: number;
  /** Places that tell whether it lives, in the world. */
  lively: Vec3[];
  /** The deepest a forearm or hand is in a body (m). */
  into: { limb: string; whose: string; part: string; depth: number } | null;
}

export interface SeenFigure {
  id: string;
  name: string;
  size: number;
  joints: readonly string[];
  legs: readonly string[];
  /** Consecutive frames, one list for each time it is in the picture. */
  spells: SeenAt[][];
}

export interface ShotMotion {
  figures: SeenFigure[];
  frames: [number, number];
}

const PEOPLE_JOINTS = [
  'spine',
  'chest',
  'neck',
  'head',
  ...['L', 'R'].flatMap((s) =>
    ['upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot'].map((b) => `${b}.${s}`),
  ),
];
const LIVELY = ['hips', 'chest', 'head', 'hand.L', 'hand.R', 'breath', 'jaw', 'gaze.L', 'lid_mid.L'];
/** Places along a forearm and its hand, as shares of the forearm. */
const ALONG = [0.45, 0.75, 1, 1.25];

/** Smaller than this in the picture (share of its height) nobody is looked at. */
export const SMALLEST = 0.1;

/** So far over a sole the ground may be that it has sunk into (m); what is higher is a thing above the foot. */
const REACH_M = 0.2;

/** Hips lower than this share of the height: somebody sits, kneels or lies, and the feet carry nobody. */
const LOW_HIPS = 0.36;

const sub = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function figureOf(doc: SceneDoc, id: string): Figure | null {
  const object = doc.getObject(id);
  const arm = object?.type === 'ARMATURE' && object.data ? doc.getArmature(object.data) : null;
  if (!object || !arm || deskProp(object, DESK_PROPS.role) !== 'actor') return null;
  const meta = requireActor(doc, id);
  const person = isHumanoidKind(meta.kind);
  const rest = restMatrices(arm.bones);
  const legs = legRigs(arm, person ? 'humanoid' : 'quadruped');
  const soles = legs.map((leg): Sole => {
    const toe = leg.toe ? arm.bones.find((b) => b.name === leg.toe) : undefined;
    return {
      leg,
      points: solePoints(leg, (toe?.tail ?? leg.tip) as Vec3).map((p, j) => {
        const bone = j === 2 && leg.toe ? leg.toe : leg.foot;
        return { bone, at: transformPoint3(invert4(rest.get(bone)!.matrix), p) };
      }),
    };
  });
  const names = new Set(arm.bones.map((b) => b.name));
  const joints = arm.bones.flatMap((b): [string, string][] =>
    b.parent && (person ? PEOPLE_JOINTS.includes(b.name) : !/^(?:tail|ear)/.test(b.name))
      ? [[b.name, b.parent]]
      : [],
  );
  const lively = person ? LIVELY.filter((b) => names.has(b)) : joints.map(([b]) => b);
  return {
    id,
    name: object.name,
    meta,
    object,
    height: meta.height,
    soles,
    body: figureBody(doc, object, arm, new Set()),
    joints,
    lively,
    reads: readBy(doc, [id]),
    person,
  };
}

/** The angle between two turns given as matrices whose axes may be longer than one (radians). */
function angleBetween(a: Readonly<Mat4>, b: Readonly<Mat4>): number {
  let trace = 0;
  for (const c of [0, 4, 8])
    trace +=
      (a[c] * b[c] + a[c + 1] * b[c + 1] + a[c + 2] * b[c + 2]) /
      Math.max(1e-12, Math.hypot(a[c], a[c + 1], a[c + 2]) * Math.hypot(b[c], b[c + 1], b[c + 2]));
  return Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
}

/** What is kept of a figure from one frame to the next. */
interface Before {
  frame: number;
  local: Mat4[];
  lively: Vec3[];
}

/** Measures figures; keeps what it has read of them for the next shot. */
export class MotionReader {
  private readonly figures = new Map<string, Figure | null>();

  constructor(
    private readonly doc: SceneDoc,
    private readonly desk: DeskScene,
  ) {}

  private figure(id: string): Figure | null {
    let f = this.figures.get(id);
    if (f === undefined) this.figures.set(id, (f = figureOf(this.doc, id)));
    return f;
  }

  /** How large somebody would stand in the picture (share of its height); 0 when no part of them is in it. */
  private large(f: Figure, world: Readonly<Mat4>, view: CameraView): number {
    const size = Math.hypot(world[8], world[9], world[10]);
    if (!(size > 1e-4)) return 0;
    const h = f.height * size;
    let depth = 0;
    let seen = false;
    for (const s of [0.05, 0.35, 0.65, 0.95]) {
      const p = projectPoint(view, [world[12], world[13], world[14] + s * h]);
      if (Number.isFinite(p.x)) depth = Math.max(depth, p.depth);
      seen ||= inPicture(p, 1.05);
    }
    if (!seen) return 0;
    return view.ortho ? h / (2 * view.tanV) : h / (2 * Math.max(0.05, depth) * view.tanV);
  }

  /** Everybody a camera shows between two frames of the scene, in pieces. */
  *shot(camera: string, from: number, to: number): Generator<void, ShotMotion> {
    const { desk, doc } = this;
    const people = desk.actorIds().flatMap((id) => this.figure(id) ?? []);
    const out = new Map<string, SeenFigure>();
    const before = new Map<string, Before>();
    const carriers = new Map<string, { id: string; start: Mat4 } | null>();
    // (what goes somewhere itself carries its people: for them the ground is where they were put)
    let space: SetSpace | null | undefined;
    for (let frame = from; frame <= to; frame++) {
      const view = desk.camera(camera, frame);
      if (!view) break;
      const worlds = new FrameState(doc, frame, null, {});
      const here = people.flatMap((f) => {
        const world = worlds.world(f.id);
        const large = world ? this.large(f, world, view) : 0;
        if (!world || large < SMALLEST || desk.elsewhere(f.id, frame)) {
          before.delete(f.id);
          return [];
        }
        return [{ f, world, large, size: Math.hypot(world[8], world[9], world[10]) }];
      });
      // (one frame state for all of them: what several stand on is worked out once)
      const bodies = here.map(({ f, size }) =>
        f.body.caps
          .filter((c) => TRUNK_BONES.test(c.bone) || c.bone === 'head')
          .map((c) => {
            const p = placeCapsule(c, worlds.boneMatrix(f.id, c.bone)!.matrix, size);
            return TRUNK_BONES.test(c.bone) ? { ...p, r: p.r / CLOTHES_OVER } : p;
          }),
      );
      if (here.length && space === undefined) space = desk.setSpace(frame);
      here.forEach(({ f, world, large, size }) => {
        const on = aboardOf(desk, f.id, frame);
        let carrier = carriers.get(f.id) ?? null;
        if ((carrier?.id ?? null) !== on) {
          // who goes ashore stands on something else: nothing before that compares
          before.delete(f.id);
          const start = on ? worlds.world(on) : null;
          carriers.set(f.id, (carrier = on && start ? { id: on, start } : null));
        }
        const back = carrier
          ? multiply4(carrier.start, invert4(worlds.world(carrier.id) ?? carrier.start))
          : null;
        const local = (p: Vec3): Vec3 => (back ? transformPoint3(back, p) : p);
        const bone = (b: string): Mat4 => worlds.boneMatrix(f.id, b)!.matrix;
        const origin = local([world[12], world[13], world[14]]);
        const scale = (f.height * size) / 1.7;
        const feet = f.soles.map((s): FootAt => {
          const at = s.points.map((p) => local(transformPoint3(bone(p.bone), p.at)));
          const low = at.reduce((a, b) => (b[2] < a[2] ? b : a));
          const near = low[2] < origin[2] + 0.3 * scale;
          const floor =
            (near && !carrier && space?.footing(low[0], low[1], low[2] - STEP_M + REACH_M)) || null;
          return { at, over: low[2] - (floor ?? origin[2]) };
        });
        const hip = f.person ? local(transformPoint3(bone('hips'), [0, 0, 0]))[2] - origin[2] : 1;
        // (thighs that are level: on a seat, however high)
        const seated = f.person && ['L', 'R'].every((s) => bone(`thigh.${s}`)[6] > -0.5 * size);
        const was = before.get(f.id);
        const locals = f.joints.map(([b, p]) => multiply4(invert4(bone(p)), bone(b)));
        const turned = new Float32Array(f.joints.length);
        const held = heldFrame(frame, f.object.anim_step);
        const heldBefore = heldFrame(frame - 1, f.object.anim_step);
        // (somebody animated on twos turns by two frames' worth at once)
        const span = was && held !== heldBefore ? held - heldBefore : 1;
        if (was) locals.forEach((m, j) => (turned[j] = angleBetween(was.local[j], m) / span));
        const lively = f.lively.map((b) => local(transformPoint3(bone(b), [0, 0.1, 0.05])));
        const moved = was ? Math.max(0, ...lively.map((p, j) => length3(sub(p, was.lively[j])))) : 0;
        let into: SeenAt['into'] = null;
        if (f.person)
          for (const side of ['L', 'R']) {
            const [a, b] = [bone(`forearm.${side}`), bone(`hand.${side}`)];
            for (const u of ALONG) {
              const p: Vec3 = [0, 1, 2].map((i) => a[12 + i] + (b[12 + i] - a[12 + i]) * u) as Vec3;
              bodies.forEach((caps, j) => {
                for (const c of caps) {
                  const depth = c.r - farFromCapsule(c, p[0], p[1], p[2]);
                  if (depth > 0.005 && depth > (into?.depth ?? 0) && inPicture(projectPoint(view, p)))
                    into = {
                      limb: u > 1 ? `hand.${side}` : `forearm.${side}`,
                      whose: here[j].f.id,
                      part: c.bone,
                      depth,
                    };
                }
              });
            }
          }
        let seen = out.get(f.id);
        if (!seen)
          out.set(
            f.id,
            (seen = {
              id: f.id,
              name: f.name,
              size: scale,
              joints: f.joints.map(([b]) => b),
              legs: f.soles.map((s) => s.leg.foot),
              spells: [],
            }),
          );
        if (!was) seen.spells.push([]);
        seen.spells.at(-1)!.push({
          frame,
          large,
          origin,
          upright: hip > LOW_HIPS * f.height * size && !seated,
          feet,
          turned,
          moved,
          lively,
          into,
        });
        before.set(f.id, { frame, local: locals, lively });
      });
      yield;
    }
    return { figures: [...out.values()], frames: [from, to] };
  }
}
