import { createFCurve } from '../anim/fcurve';
import { matrixToCompatibleEuler } from '../constraints/math';
import { refreshAttached } from '../desk/characters';
import { HOLD_BLEND, holdObject } from '../desk/characters/attach';
import { heldUpright } from '../desk/characters/handles';
import { DeskScene } from '../desk/layout';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { Keyframe } from '../doc/types';
import { FrameState } from '../eval/frame-state';
import { invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import type { ActingFault } from '../doc/film-types';
import type { Act, ActType, Performer } from './perform-stage';
import type { SceneSpan } from './scene-keys';

/*
 * Writes what happens to things in a scene: they lie, are taken into a hand, go with it, are let go of, fly to
 * where they are caught or come down, are put on a table. In the order of time over everybody who has them.
 */

type ActOfType<T extends ActType> = Extract<Act, { type: T }>;
export type ThingAct = { p: Performer; a: ActOfType<'HOLD' | 'FLY'> };

/** The clips that move the arm which has something in its hand; over the others it is carried before the body. */
const USES_HAND =
  /^(?:pose:.+|pick_up|put_down|throw|catch|lift_lamp|signal_lamp|eat|stir_pot|drink|read|phone|wave|point|tap_glass|shake_lever|turn_wheel|push|pull|climb|hug|clap|cheer|beckon|halt|type|dance.*)$/;

const G = 9.81;
/** Turns a second of what is thrown. */
const SPINS = 0.9;
/** Shorter flights do not turn (s). */
const SPIN_S = 0.3;
/** The hand that takes something off the ground dips lower than it lies: the thing goes with it once it is up again. */
const DIPS_S = 0.4;
const DIPS_M = 0.01;
/** Frames in which it comes into the hand then. */
const LIFTS = 3;
/** Nobody minds how something comes into a hand that is so near (m). */
const GLIDES_M = 0.6;

export interface ThingWriter {
  doc: SceneDoc;
  fps: number;
  span: SceneSpan;
  /** The first frame of the scene that is shown: its span begins a little before. */
  start: number;
  /** All acts of the scene that are written. */
  acts: readonly Act[];
  faults: ActingFault[];
  /** Does something that may fail with a reason: the reason is told, the rest goes on. */
  tried: (p: Performer, a: Act, f: () => void) => void;
}

/** Writes who has which thing when, and where it goes in between. */
export function writeThings(w: ThingWriter, list: readonly ThingAct[]): void {
  const { doc, span } = w;
  /** How each lies before anybody takes it. */
  const lay = new Map<string, Mat4 | null>();
  /** What is in the air when somebody catches it: written once their hand is there. */
  const caught = new Map<string, ActOfType<'FLY'>>();
  const inOrder = [...list].sort((x, y) => x.a.from - y.a.from || (x.a.type === 'FLY' ? -1 : 1));
  for (const { p, a } of inOrder) {
    if (!lay.has(a.thing)) lay.set(a.thing, new FrameState(doc, span.from).world(a.thing) ?? null);
    w.tried(p, a, () => {
      if (a.type === 'FLY') {
        const catches = inOrder.some(
          (x) => x.a.type === 'HOLD' && x.a.thing === a.thing && x.a.from === a.to,
        );
        if (catches) caught.set(a.thing, a);
        else fly(w, a, lay.get(a.thing)!, false);
        return;
      }
      const flight = caught.get(a.thing);
      caught.delete(a.thing);
      const hold = (frame: number, glide?: number) =>
        holdObject(doc, p.actor, a.thing, {
          hand: 'right',
          frame,
          ...(a.let_go === null ? {} : { release_frame: Math.max(frame + 1, a.let_go) }),
          ...(glide === undefined ? {} : { glide }),
          hang: heldUpright(doc.getObject(a.thing)?.name ?? ''),
          free: w.acts.flatMap((x) =>
            x.who === p.who && x.type === 'CLIP' && USES_HAND.test(x.clip) ? [freeIn(x, a.thing)] : [],
          ),
        });
      const r = hold(a.from, flight ? 0 : undefined);
      const up = flight ? a.from : liftedAt(w, a);
      if (up > a.from) hold(up, LIFTS);
      refreshAttached(doc, p.actor);
      if (flight) fly(w, flight, lay.get(a.thing)!, true);
      // from the start of a scene it is in the hand: nobody sees it come there
      else if (a.from > (p.frame ?? w.start) + 1 && r.distance_m > GLIDES_M)
        for (const why of r.warnings) w.faults.push({ frame: a.from, text: a.text, who: p.who, why });
    });
  }
}

/** While the arm moves as an act has it; one that took this thing brings it to where it is carried, and stays there. */
function freeIn(x: ActOfType<'CLIP'>, thing: string): readonly [number, number] {
  const took = x.clip === 'pose:reach' && x.at?.back && x.at.object === thing;
  return [x.from, took ? Math.max(x.from + 1, x.to - HOLD_BLEND - 2) : x.to];
}

/** The first frame of a hold at which the thing in the hand is no lower than it lay. */
function liftedAt(w: ThingWriter, a: ActOfType<'HOLD'>): number {
  const height = (f: number) => new FrameState(w.doc, f).world(a.thing)?.[14] ?? 0;
  const rests = height(Math.max(w.span.from, a.from - 2 * HOLD_BLEND)) - DIPS_M;
  const last = Math.min(a.from + Math.round(DIPS_S * w.fps), (a.let_go ?? Infinity) - 2);
  for (let f = a.from; f <= last; f++) if (height(f) >= rests) return f;
  return a.from;
}

/** Has something that nobody holds go through the air into a hand (`caught`), or down to where it is put. */
function fly(w: ThingWriter, a: ActOfType<'FLY'>, lay: Mat4 | null, caught: boolean): void {
  const { doc } = w;
  const o = doc.getObject(a.thing);
  if (!o || !lay) return;
  const state = new FrameState(doc, a.from);
  const parent = invert4(state.parent(a.thing));
  const now = state.world(a.thing) ?? lay;
  const hand = caught ? new FrameState(doc, a.to).world(a.thing) : null;
  // where its origin is from its middle, as it lies
  const box = middleAt(doc, a.thing, w.span.from);
  const off = [0, 1, 2].map((i) => lay[12 + i] - (box ? box[i] : lay[12 + i]));
  const end: Vec3 = hand ? [hand[12], hand[13], hand[14]] : ([0, 1, 2].map((i) => a.at[i] + off[i]) as Vec3);
  const begin: Vec3 = [now[12], now[13], now[14]];
  // from its last frame in the air on it is in the hand
  const to = Math.max(a.from + 1, caught ? a.to - 1 : a.to);
  const span = to - a.from;
  const seconds = span / w.fps;
  const local = (q: Readonly<Vec3>): Vec3 => transformPoint3(parent, q);
  const [p0, p1] = [local(begin), local(end)];
  // up and down it goes as things fall: a parabola is one Bézier piece, whose handles its slopes give
  const rise = a.arc ? (0.5 * G * seconds * seconds) / 3 : 0;
  const up = local([begin[0], begin[1], begin[2] + rise]).map((v, i) => v - p0[i]);
  for (let i = 0; i < 3; i++) {
    const third = (p1[i] - p0[i]) / 3;
    const slope = a.arc ? [third + up[i], third - up[i]] : [third * 0.3, third * 0.3];
    piece(doc, a.thing, 'location', i, [
      {
        frame: a.from,
        value: p0[i],
        interpolation: 'BEZIER',
        handle_right_type: 'FREE',
        handle_right: [span / 3, slope[0]],
      },
      {
        frame: to,
        value: p1[i],
        interpolation: 'CONSTANT',
        handle_left_type: 'FREE',
        handle_left: [-span / 3, -slope[1]],
      },
    ]);
  }
  const turned = matrixToCompatibleEuler(multiply4(parent, now), o.rotation_euler);
  // into the hand as the hand has it, on a table as it lay before, on the ground as it comes
  const last = hand ?? (a.arc ? null : lay);
  const rests = last ? matrixToCompatibleEuler(multiply4(parent, last), turned) : turned;
  const turns = a.arc && seconds > SPIN_S ? SPINS * seconds : 0;
  const spin = 2 * Math.PI * (last ? Math.round(turns) : turns);
  for (let i = 0; i < 3; i++)
    piece(doc, a.thing, 'rotation_euler', i, [
      { frame: a.from, value: turned[i], interpolation: 'LINEAR' },
      { frame: to, value: rests[i] + (i === 0 ? spin : 0), interpolation: 'CONSTANT' },
    ]);
}

/** Puts keys into a channel in place of those between the first and the last one. */
function piece(doc: SceneDoc, id: string, path: string, index: number, keys: Keyframe[]): void {
  const base = { target_type: 'object' as const, target_id: id, path, index };
  const c = doc.getFCurve(fcurveKey(base)) ?? createFCurve(base);
  const [a, b] = [keys[0].frame - 1e-3, keys[keys.length - 1].frame + 1e-3];
  const [before, after] = [c.keyframes.filter((k) => k.frame < a), c.keyframes.filter((k) => k.frame > b)];
  doc.setFCurve({ ...c, keyframes: [...before, ...keys, ...after], extrapolation: 'CONSTANT' });
}

/** The middle of a thing at a frame, null for one without a surface. */
function middleAt(doc: SceneDoc, id: string, frame: number): Vec3 | null {
  const b = new DeskScene(doc, { physics: false }).bounds(id, frame);
  return b.min.every(Number.isFinite) ? (b.min.map((v, i) => (v + b.max[i]) / 2) as Vec3) : null;
}
