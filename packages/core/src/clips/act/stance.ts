import type { Mat4, Vec3 } from '../../math/types';
import { transformDirection3 } from '../../math/vec3';
import type { SceneDoc } from '../../doc/scene-doc';
import { OperatorError } from '../../operators/context';
import { refreshAttached } from '../../desk/characters';
import { legFrame, solveLeg } from '../../desk/characters/gait';
import { postureNumbers, type PostureNumbers, type StyleMix } from '../../desk/characters/gait-styles';
import { habitOf } from '../../desk/characters/habit';
import { isHumanoidKind } from '../../desk/characters/kinds';
import { requireActor, SIDES, sideSign } from '../../desk/characters/rig';
import { FrameState } from '../../eval/frame-state';
import type { ObjectData } from '../../doc/types';
import { MAX_CLIP_FRAMES } from './apply';
import { DEG, headOf, placeBone, smooth, type ActBody } from './body';
import { posedBody, type BodyPose } from './perform';
import { setStanceEvents, STANCE_LIMIT, stanceAt, stanceEvents, type StanceEvent } from './posture';
import { Figure, writePoses } from './reach';

/*
 * character.stance: how somebody stands and sits from a frame on. What they were given to do stays as it is: where
 * the legs carry them on a spot, back, head, shoulders and hanging arms are moved by what the new stance differs from
 * the old one, and the knees give while the feet stay. Walks keep the manner they were made in.
 */

const BODY = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  ...SIDES.flatMap((S) =>
    ['shoulder', 'upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot', 'toe'].map((b) => `${b}.${S}`),
  ),
];

const NUMBERS = [
  'tuck',
  'lean',
  'curl',
  'poke',
  'chin',
  'shrug',
  'round',
  'ahead',
  'out',
  'inward',
  'elbow',
  'wrist',
  'drop',
] as const;
type Change = Record<(typeof NUMBERS)[number], number>;

/** What a stance has over another one, on a seat or not; null: nothing. */
function changeOf(a: PostureNumbers | null, b: PostureNumbers | null): Change | null {
  if (!a && !b) return null;
  const out = Object.fromEntries(NUMBERS.map((n) => [n, (b?.[n] ?? 0) - (a?.[n] ?? 0)])) as Change;
  return NUMBERS.some((n) => Math.abs(out[n]) > 1e-4) ? out : null;
}

/** How much an arm hangs: 1 down the side, 0 when the hand has something to do. */
function hanging(b: ActBody, posed: ReadonlyMap<string, Mat4>, S: 'L' | 'R'): number {
  const [a, w] = [headOf(posed.get(`upper_arm.${S}`)!), headOf(posed.get(`hand.${S}`)!)];
  return smooth(((a[2] - w[2]) / b.armLen - 0.55) / 0.3);
}

/** A pose carried otherwise by `k` of a change, its feet where they are. */
function carried(b: ActBody, p: BodyPose, d: Change, low: number, k: number): BodyPose {
  const was = posedBody(b, p);
  const rot = { ...p.rot };
  const add = (bone: string, x: number, y = 0, z = 0) => {
    const r = rot[bone] ?? [0, 0, 0];
    rot[bone] = [r[0] + x * k * DEG, r[1] + y * k * DEG, r[2] + z * k * DEG];
  };
  const pitch = d.lean + d.curl - 0.5 * d.tuck;
  add('hips', -d.tuck);
  add('spine', 0.6 * d.lean + 0.15 * d.curl + 0.5 * d.tuck);
  add('chest', 0.4 * d.lean + 0.85 * d.curl);
  add('neck', d.poke + 0.4 * (d.chin - pitch));
  add('head', 0.6 * (d.chin - pitch) - d.poke);
  for (const S of SIDES) {
    const s = sideSign(S);
    const free = hanging(b, was, S);
    add(`shoulder.${S}`, d.shrug, 0, -s * d.round);
    add(`upper_arm.${S}`, free * (-d.ahead - 0.9 * pitch), free * s * d.inward, free * -s * d.out);
    add(`forearm.${S}`, -free * d.elbow);
    add(`hand.${S}`, -free * d.wrist);
  }
  const hips: Vec3 = [p.hips[0], p.hips[1], p.hips[2] - k * (1 - low) * d.drop * b.legLen];
  // the feet stay: hips, then the legs again
  const posed = new Map<string, Mat4>();
  for (const [bone, parent] of b.parent) if (!parent) posed.set(bone, b.rest.get(bone)!);
  placeBone(b, posed, 'hips', rot.hips, transformDirection3(b.inv.get('hips')!, hips));
  for (const S of SIDES) {
    const leg = b.legs[S];
    const along = (bone: string): Vec3 => {
      const m = was.get(bone)!;
      return [m[4], m[5], m[6]];
    };
    const thigh = was.get(leg.upper)!;
    const s = solveLeg(
      leg,
      legFrame(leg, posed.get('hips')!),
      headOf(was.get(leg.foot)!),
      along(leg.foot),
      [thigh[1], -thigh[0], 0],
      leg.toe ? along(leg.toe) : null,
    );
    rot[leg.upper] = s.upper;
    rot[leg.lower] = s.lower;
    rot[leg.foot] = s.foot;
    if (leg.toe) rot[leg.toe] = s.toe;
  }
  return { rot, hips };
}

/** Slower than this somebody does not go anywhere (m/s, for a grown-up). */
const GOES_MPS = 0.25;

/** How much somebody is where they are at each frame of a range: 0 while they go somewhere. */
function onTheSpot(doc: SceneDoc, figure: Figure, from: number, to: number, fps: number): Float32Array {
  const n = to - from + 1;
  const near = Math.max(2, Math.round(fps / 6));
  const walks = new Uint8Array(n);
  const travels = doc
    .listFCurves(figure.meta.id)
    .some((c) => c.target_type === 'object' && c.path === 'location' && c.keyframes.length > 1);
  const at = (f: number) => new FrameState(doc, f).get<ObjectData>('object', figure.meta.id)!.location;
  if (travels)
    for (let i = 0; i < n; i += 4) {
      const [a, b] = [at(from + i - near), at(from + i + near)];
      const speed = (Math.hypot(b[0] - a[0], b[1] - a[1]) * fps) / (2 * near);
      if (speed > GOES_MPS * Math.sqrt(figure.body.height / 1.7)) walks.fill(1, i, Math.min(n, i + 4));
    }
  // it goes and comes back over a third of a second beside the steps
  const wide = Math.max(1, Math.round(fps / 3));
  const out = new Float32Array(n).fill(1);
  let last = -Infinity;
  for (let i = 0; i < n; i++) {
    if (walks[i]) last = i;
    out[i] = Math.min(out[i], smooth((i - last) / wide));
  }
  last = Infinity;
  for (let i = n - 1; i >= 0; i--) {
    if (walks[i]) last = i;
    out[i] = Math.min(out[i], smooth((last - i) / wide));
  }
  return out;
}

export interface StanceOptions {
  /** Styles over the habit. */
  mix: StyleMix;
  /** Nothing of the habit either. */
  plain?: boolean;
  frame: number;
  /** Frames to come in and to go. */
  blend: number;
  /** Frame from which they stand by their habit again. */
  until?: number;
}

export interface StanceSet {
  actor: string;
  /** All that carries them from now on, habit and all. */
  styles: StyleMix;
  /** The frames that were keyed anew. */
  frames: [number, number];
  keys: number;
  /** Stretches in which they walk, left as they were made. */
  walks: [number, number][];
  /** How far the knees give (m) and the face goes down (degrees) at the height of it. */
  sinks: number;
  chin: number;
}

/** The last frame at which a key moves the body of a figure. */
function lastKey(doc: SceneDoc, id: string): number {
  let last = -Infinity;
  for (const c of doc.listFCurves(id))
    if (c.target_type === 'object' && /^pose\.bones\["(?:hips|spine|chest|thigh|upper_arm)/.test(c.path))
      for (const k of c.keyframes) last = Math.max(last, k.frame);
  for (const t of doc.getObject(id)?.nla_tracks ?? [])
    for (const s of t.strips) last = Math.max(last, s.frame_end);
  return last;
}

/** Has somebody stand and sit in another way from a frame on, under whatever they do there. */
export function setStance(doc: SceneDoc, actor: string, o: StanceOptions): StanceSet {
  const meta = requireActor(doc, actor);
  if (!isHumanoidKind(meta.kind))
    throw new OperatorError(
      `Stances are for people: '${meta.name}' is a ${meta.kind} (desk.actor_pose and action.apply pose animals)`,
      'INVALID_PARAMS',
    );
  if (o.until !== undefined && o.until <= o.frame + o.blend)
    throw new OperatorError(
      `'until' (${o.until}) must lie after the stance has come in (frame ${o.frame + o.blend})`,
      'INVALID_PARAMS',
    );
  const habit = habitOf(meta).stance;
  const before = stanceEvents(doc.getObject(meta.id));
  const fresh: StanceEvent[] = [
    { frame: o.frame, mix: o.mix, blend: o.blend, ...(o.plain ? { plain: true } : {}) },
    ...(o.until === undefined ? [] : [{ frame: o.until, mix: {}, blend: o.blend }]),
  ];
  const ends = o.until ?? o.frame;
  const after = [...before.filter((e) => e.frame < o.frame || e.frame > ends), ...fresh].sort(
    (a, b) => a.frame - b.frame,
  );
  if (after.length > STANCE_LIMIT)
    throw new OperatorError(`'${meta.name}' changes its stance ${STANCE_LIMIT} times already`, 'FAILED');
  const figure = new Figure(doc, meta);
  const { body, under } = figure;
  const next = before.find((e) => e.frame > ends)?.frame ?? Infinity;
  const held = Math.max(ends + o.blend, lastKey(doc, meta.id));
  const to = Math.round(Math.min(next - 1, held, o.frame + MAX_CLIP_FRAMES));
  const from = Math.round(o.frame);
  const free = onTheSpot(doc, figure, from, to, doc.getScene().fps);
  // the steps of a walk keep their own keys: what is written anew lies between them
  const runs: { from: number; poses: BodyPose[]; closed?: boolean }[] = [];
  const first = doc.getScene().frame_start;
  let [sinks, chin] = [0, 0];
  for (let f = from; f <= to; f++) {
    const k = free[f - from];
    if (k <= 0) continue;
    const p = under.at(f);
    const low = 1 - smooth((1 + p.hips[2] / body.legLen - 0.8) / 0.14);
    const lies = Math.abs(p.rot.hips?.[0] ?? 0) > 1;
    const d = lies
      ? null
      : changeOf(
          postureNumbers(stanceAt(habit, before, f), low),
          postureNumbers(stanceAt(habit, after, f), low),
        );
    const last = runs.at(-1);
    const run = last && !last.closed && last.from + last.poses.length === f ? last : null;
    if (!d) {
      // (what does not change any more closes the stretch, on the pose there is)
      if (run) {
        run.poses.push(p);
        run.closed = true;
      }
      continue;
    }
    if (run) run.poses.push(carried(body, p, d, low, k));
    else {
      // the frame before stays as it is
      const lead = f > first && f - 1 !== (last ? last.from + last.poses.length - 1 : -Infinity);
      runs.push({
        from: lead ? f - 1 : f,
        poses: [...(lead ? [under.at(f - 1)] : []), carried(body, p, d, low, k)],
      });
    }
    sinks = Math.max(sinks, k * (1 - low) * d.drop * body.legLen);
    if (Math.abs(k * d.chin) > Math.abs(chin)) chin = k * d.chin;
  }
  setStanceEvents(doc, meta.id, after);
  let keys = 0;
  for (const r of runs)
    keys += writePoses(doc, figure, BODY, r.from, r.poses, { name: 'Stance', strip: under.strips }).keys;
  refreshAttached(doc, meta.id);
  const walks: [number, number][] = [];
  free.forEach((k, i) => {
    if (k > 0) return;
    const last = walks.at(-1);
    if (last && last[1] === from + i - 1) last[1] = from + i;
    else walks.push([from + i, from + i]);
  });
  const styles = stanceAt(habit, after, o.frame + o.blend);
  return { actor: meta.id, styles, frames: [from, to], keys, walks, sinks, chin };
}
