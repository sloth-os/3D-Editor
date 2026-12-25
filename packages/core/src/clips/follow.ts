import type { Mat4, Vec3 } from '../math/types';
import { eulerFromRotation, invert4, multiply4 } from '../math/mat4';
import { cross3, dot3, length3, normalize3, transformDirection3, transformPoint3 } from '../math/vec3';
import type { ActionChannel, ActionData, ArmatureData, ObjectData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { defaultNlaTrack } from '../doc/film-defaults';
import { FrameState } from '../eval/frame-state';
import { poseBonePath } from '../armature/edit';
import { encodeSamples, nearestEuler } from '../anim/nla';
import { OperatorError } from '../operators/context';
import { newId } from '../util/id';
import { restMatrices, partSurfaces, requireActor, vadd, vscale, vsub } from '../desk/characters/rig';
import { DESK_PROPS } from '../desk/props';
import { blueprintOf } from '../desk/characters/kinds';
import { rigKind, rigSize, tracksOf } from './action';
import { storeTracks } from './lookup';
import { placeStrip } from './place';

/*
 * What hangs on a figure follows it: every bone of a chain has a spring at its tip that pulls it to
 * where the pose has it, so tails, ears, hair and coat tails lag behind, swing past and settle. The
 * result is one sampled clip on a track of its own, on top of the others.
 */

export interface FollowChain {
  name: string;
  /** Bones from the root to the tip. */
  bones: string[];
  /** Swings a second when it is let go. */
  stiffness: number;
  /** 0: swings for ever, 1: comes to rest without a swing. */
  damping: number;
  /** Most degrees each of its bones leaves its pose, where that is less than what is asked for all. */
  limit?: number;
}

/** Name of the custom property of an armature object that lists its chains (JSON). */
export const FOLLOW_PROP = 'follow';
export const FOLLOW_TRACK = 'Follow-through';
const FOLLOW_TAG = 'follow_through';

/** How things swing, by the words in their names: [swings a second, damping]. */
export const FOLLOW_KINDS: Readonly<Record<string, readonly [number, number]>> = {
  antenna: [3, 0.15],
  feeler: [3, 0.15],
  ear: [2.5, 0.35],
  belly: [4, 0.4],
  tail: [1.7, 0.35],
  trunk: [1.4, 0.4],
  hair: [1.6, 0.35],
  pony: [1.5, 0.3],
  ponytail: [1.5, 0.3],
  braid: [1.5, 0.3],
  feather: [2.2, 0.3],
  cape: [1.3, 0.45],
  cloak: [1.3, 0.45],
  scarf: [1.5, 0.35],
  coat: [2, 0.5],
  skirt: [2, 0.5],
  hem: [2, 0.5],
  strap: [2, 0.4],
};

const kindOf = (bone: string): string | null => {
  const words = bone
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/);
  for (const w of words)
    for (const k of [w, w.replace(/s$/, '')]) if (Object.hasOwn(FOLLOW_KINDS, k)) return k;
  return null;
};

/** Chains found by the names of bones: tail, ear, hair, cape … */
export function chainsByName(arm: Pick<ArmatureData, 'bones'>): FollowChain[] {
  const out: FollowChain[] = [];
  const kind = new Map(arm.bones.map((b) => [b.name, kindOf(b.name)]));
  const taken = new Set<string>();
  for (const root of arm.bones) {
    const k = kind.get(root.name);
    if (!k || taken.has(root.name)) continue;
    const bones: string[] = [];
    let at: string | undefined = root.name;
    while (at) {
      bones.push(at);
      taken.add(at);
      const from: string = at;
      at = arm.bones.find((b) => b.parent === from && kind.get(b.name) && !taken.has(b.name))?.name;
    }
    out.push({ name: root.name, bones, stiffness: FOLLOW_KINDS[k][0], damping: FOLLOW_KINDS[k][1] });
  }
  return out;
}

// ------------------------------------------------------------------ the springs

export interface FollowOptions {
  from: number;
  to: number;
  /** Share of gravity that pulls at what the pose tilts away from its rest: 0 … 1. */
  gravity: number;
  /** Wind, m/s, world. */
  wind: Vec3;
  /** Most a bone turns away from its pose, radians. */
  limit: number;
  collide: boolean;
}

/** Steps a second the springs are solved in. */
const RATE = 120;
const GRAVITY = 9.81;
/** Share of the damping that is drag of the air; the rest is inside what swings and holds back nothing. */
const AIR = 0.4;

/** Wind comes in gusts that run along a chain: its strength at a second, for the i-th bone. */
const gust = (t: number, i: number): number =>
  1 + 0.35 * Math.sin(2.3 * t - 0.6 * i) + 0.3 * Math.sin(5.9 * t - 0.9 * i + 1.7);

/** A damped spring after `t` seconds, exactly: s stiffness (1/s²), d damping (1/s), goal at rest. */
export function springStep(
  x: number,
  v: number,
  goal: number,
  s: number,
  d: number,
  t: number,
): [number, number] {
  const y = d / 2;
  const j0 = x - goal;
  const w2 = s - y * y;
  const e = Math.exp(-y * t);
  if (Math.abs(w2) < 1e-6 * s) {
    const j1 = v + j0 * y;
    return [e * (j0 + j1 * t) + goal, e * (v - j1 * y * t)];
  }
  if (w2 > 0) {
    const w = Math.sqrt(w2);
    const [c, q] = [Math.cos(w * t), Math.sin(w * t)];
    const B = (v + y * j0) / w;
    return [e * (j0 * c + B * q) + goal, e * ((B * w - y * j0) * c - (j0 * w + y * B) * q)];
  }
  // two decays, a slow and a fast one
  const w = Math.sqrt(-w2);
  const B = (v + y * j0) / w;
  const [slow, fast] = [Math.exp((w - y) * t) / 2, Math.exp((-w - y) * t) / 2];
  const [p, q] = [(j0 + B) * slow, (j0 - B) * fast];
  return [p + q + goal, (w - y) * p - (w + y) * q];
}

/** Rotation that turns direction a onto b, applied to v. */
function turnOnto(a: Readonly<Vec3>, b: Readonly<Vec3>, x: Readonly<Vec3>): Vec3 {
  const axis = cross3(a, b);
  const c = dot3(a, b);
  if (c < -0.999999) return [-x[0], -x[1], -x[2]];
  // Rodrigues with sin and cos taken from the vectors themselves
  const k = 1 / (1 + c);
  return vadd(vadd(vscale(x, c), cross3(axis, x)), vscale(axis, dot3(axis, x) * k));
}

interface Capsule {
  bone: string;
  a: Vec3;
  b: Vec3;
  r: number;
}

/** What of an actor's body its chains bump into: a capsule for each thick bone, in the bone's frame. */
function bodyCapsules(doc: SceneDoc, o: ObjectData, arm: ArmatureData, skip: ReadonlySet<string>): Capsule[] {
  if (o.custom_props?.[DESK_PROPS.role] !== 'actor') return [];
  const rest = restMatrices(arm.bones);
  const points = new Map<string, number[]>();
  for (const s of partSurfaces(blueprintOf(requireActor(doc, o.id))))
    points.set(s.bone, [...(points.get(s.bone) ?? []), ...s.pos]);
  const out: Capsule[] = [];
  for (const [bone, p] of points) {
    const m = rest.get(bone);
    if (!m || skip.has(bone) || /^(?:hand|thumb|index|middle|ring|pinky|finger|toe|foot)/.test(bone))
      continue;
    const inv = invert4(m.matrix);
    let lo = Infinity;
    let hi = -Infinity;
    const d: number[] = [];
    for (let i = 0; i + 2 < p.length; i += 3) {
      const q = transformPoint3(inv, [p[i], p[i + 1], p[i + 2]]);
      lo = Math.min(lo, q[1]);
      hi = Math.max(hi, q[1]);
      d.push(Math.hypot(q[0], q[2]));
    }
    if (!d.length) continue;
    d.sort((x, y) => x - y);
    const r = d[Math.floor(d.length * 0.6)];
    out.push({
      bone,
      a: [0, Math.min(lo + r, (lo + hi) / 2), 0],
      b: [0, Math.max(hi - r, (lo + hi) / 2), 0],
      r,
    });
  }
  return out;
}

const mixMat = (a: Readonly<Mat4>, b: Readonly<Mat4>, u: number): Mat4 =>
  (u <= 0 ? a : u >= 1 ? b : a.map((v, i) => v + (b[i] - v) * u)) as Mat4;

/** Local rotations of the chains' bones at every frame of the range. */
export function simulateFollow(
  doc: SceneDoc,
  o: ObjectData,
  arm: ArmatureData,
  chains: readonly FollowChain[],
  opts: FollowOptions,
): { rot: Map<string, Vec3[]>; swing: number; bumps: number } {
  const rest = restMatrices(arm.bones);
  const parentOf = new Map(arm.bones.map((b) => [b.name, b.parent]));
  const names = chains.flatMap((c) => c.bones);
  const mine = new Set(names);
  const caps = opts.collide ? bodyCapsules(doc, o, arm, mine) : [];
  const need = new Set<string>([...names, ...caps.map((c) => c.bone)]);
  for (const b of names) if (parentOf.get(b)) need.add(parentOf.get(b)!);
  const fps = doc.getScene().fps;
  // a second before the range, so that the range begins in the middle of the movement
  const first = opts.from - Math.round(fps);
  const pose = (f: number) => {
    const fs = new FrameState(doc, f);
    const world = fs.world(o.id)!;
    const m = new Map<string, Mat4>();
    for (const b of need) m.set(b, fs.boneMatrix(o.id, b)!.matrix);
    return { world, m };
  };
  const steps = Math.max(1, Math.round(RATE / fps));
  const dt = 1 / (steps * fps);
  const state = new Map<string, { x: Vec3; v: Vec3; tip: Vec3 }>();
  const rot = new Map<string, Vec3[]>(names.map((b) => [b, []]));
  const down: Vec3 = [0, 0, -1];
  let swing = 0;
  let bumps = 0;

  const advance = (
    bones: ReadonlyMap<string, Mat4>,
    world: Mat4,
    step: number,
    time: number,
  ): Map<string, Mat4> => {
    const sim = new Map<string, Mat4>();
    for (const c of chains) {
      const s = (2 * Math.PI * c.stiffness) ** 2;
      const d = 2 * c.damping * Math.sqrt(s);
      const limit = Math.min(opts.limit, ((c.limit ?? 180) * Math.PI) / 180);
      for (const [i, bone] of c.bones.entries()) {
        const own = bones.get(bone)!;
        const p = parentOf.get(bone);
        const over = p ? (sim.get(p) ?? bones.get(p)!) : world;
        const was = p ? bones.get(p)! : world;
        // where the pose has the bone on the parent as it now is
        const goal = sim.has(p ?? '') ? multiply4(over, multiply4(invert4(was), own)) : own;
        const len = rest.get(bone)!.length;
        const head: Vec3 = [goal[12], goal[13], goal[14]];
        const tip = transformPoint3(goal, [0, len, 0]);
        const reach = vsub(tip, head);
        const L = length3(reach);
        if (L < 1e-9) {
          sim.set(bone, goal);
          continue;
        }
        const aim = vscale(reach, 1 / L);
        // gravity pulls by as much as the bone is turned from how it was built: at rest it hangs as drawn
        const drawn = transformDirection3(multiply4(goal, invert4(rest.get(bone)!.matrix)), down);
        const k = length3(drawn) || 1;
        const pull = vscale(vsub(down, vscale(drawn, 1 / k)), (GRAVITY * opts.gravity) / s);
        const at = state.get(bone) ?? { x: tip, v: [0, 0, 0] as Vec3, tip };
        let x = at.x;
        let v = at.v;
        if (step > 0) {
          const along = vscale(vsub(tip, at.tip), (1 - AIR) / step);
          const blow = vscale(opts.wind, gust(time, i));
          const target = vadd(tip, vadd(pull, vscale(vadd(along, blow), d / s)));
          const next = [0, 1, 2].map((k) => springStep(x[k], v[k], target[k], s, d, step));
          x = [next[0][0], next[1][0], next[2][0]];
          v = [next[0][1], next[1][1], next[2][1]];
        }
        // the bone keeps its length; what pulls along it is lost
        const keep = (q: Vec3): Vec3 => {
          let dir = vsub(q, head);
          dir = length3(dir) > 1e-9 ? normalize3(dir) : aim;
          const cos = Math.max(-1, Math.min(1, dot3(dir, aim)));
          const angle = Math.acos(cos);
          if (angle > limit) {
            const side = normalize3(vsub(dir, vscale(aim, cos)));
            dir = vadd(vscale(aim, Math.cos(limit)), vscale(side, Math.sin(limit)));
            const out = vadd(vscale(aim, -Math.sin(limit)), vscale(side, Math.cos(limit)));
            const away = dot3(v, out);
            if (away > 0) v = vsub(v, vscale(out, away));
          }
          return dir;
        };
        let dir = keep(x);
        for (const cap of caps) {
          if (cap.bone === p) continue;
          const m = bones.get(cap.bone)!;
          const [a, b] = [transformPoint3(m, cap.a), transformPoint3(m, cap.b)];
          const ab = vsub(b, a);
          const near = (q: Vec3): Vec3 => {
            const u = dot3(vsub(q, a), ab) / Math.max(1e-12, dot3(ab, ab));
            return vadd(a, vscale(ab, Math.max(0, Math.min(1, u))));
          };
          const scale = length3([m[0], m[1], m[2]]);
          // a chain that is drawn lying in the body stays as deep as it is
          const r = Math.min(cap.r * scale, 0.98 * length3(vsub(tip, near(tip))));
          const q = vadd(head, vscale(dir, L));
          const c0 = near(q);
          const off = vsub(q, c0);
          const far = length3(off);
          if (far < r && far > 1e-9) {
            const n = vscale(off, 1 / far);
            dir = keep(vadd(c0, vscale(n, r)));
            const into = dot3(v, n);
            if (into < 0) v = vsub(v, vscale(n, into));
            bumps++;
          }
        }
        v = vsub(v, vscale(dir, dot3(v, dir)));
        x = vadd(head, vscale(dir, L));
        state.set(bone, { x, v, tip });
        swing = Math.max(swing, Math.acos(Math.max(-1, Math.min(1, dot3(dir, aim)))));
        const m: Mat4 = [...goal] as unknown as Mat4;
        for (let i = 0; i < 3; i++) {
          const t = turnOnto(aim, dir, [goal[4 * i], goal[4 * i + 1], goal[4 * i + 2]]);
          m[4 * i] = t[0];
          m[4 * i + 1] = t[1];
          m[4 * i + 2] = t[2];
        }
        sim.set(bone, m);
      }
    }
    return sim;
  };

  let last = pose(first);
  advance(last.m, last.world, 0, 0);
  for (let f = first + 1; f <= opts.to; f++) {
    const now = pose(f);
    let sim = new Map<string, Mat4>();
    if (f <= opts.from) swing = bumps = 0;
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const mid = new Map<string, Mat4>();
      for (const [b, m] of now.m) mid.set(b, mixMat(last.m.get(b)!, m, u));
      sim = advance(mid, mixMat(last.world, now.world, u), dt, (f - 1 + u) / fps);
    }
    if (f >= opts.from)
      for (const b of names) {
        const p = parentOf.get(b);
        const over = p ? (sim.get(p) ?? now.m.get(p)!) : now.world;
        const set = p ? multiply4(invert4(rest.get(p)!.matrix), rest.get(b)!.matrix) : rest.get(b)!.matrix;
        const local = multiply4(invert4(multiply4(over, set)), sim.get(b)!);
        const col = (i: number) => normalize3([local[4 * i], local[4 * i + 1], local[4 * i + 2]]);
        const [cx, cy, cz] = [col(0), col(1), col(2)];
        const e = eulerFromRotation([...cx, 0, ...cy, 0, ...cz, 0, 0, 0, 0, 1] as unknown as Mat4);
        const list = rot.get(b)!;
        list.push(nearestEuler(e, list.length ? list[list.length - 1] : [0, 0, 0]));
      }
    last = now;
  }
  return { rot, swing, bumps };
}

// ------------------------------------------------------------------ onto a track

/** Takes follow-through of these bones away where it plays in the range; true when there was some. */
export function clearFollow(
  doc: SceneDoc,
  id: string,
  bones: ReadonlySet<string>,
  from: number,
  to: number,
): boolean {
  const o = doc.getObject(id)!;
  const gone = new Set<string>();
  const paths = new Set([...bones].map((b) => poseBonePath(b, 'rotation_euler')));
  const tracks = tracksOf(o)
    .map((t) => ({
      ...t,
      strips: t.strips.filter((s) => {
        const a = doc.getAction(s.action);
        if (!a?.tags?.includes(FOLLOW_TAG) || s.frame_end < from || s.frame_start > to) return true;
        if (!a.channels.some((c) => paths.has(c.path))) return true;
        gone.add(s.action);
        return false;
      }),
    }))
    .filter((t) => t.name !== FOLLOW_TRACK || t.strips.length > 0);
  if (!gone.size) return false;
  storeTracks(doc, o, tracks);
  for (const a of gone)
    if (!doc.listObjects().some((x) => tracksOf(x).some((t) => t.strips.some((s) => s.action === a))))
      doc.removeAction(a);
  return true;
}

/** Simulates the chains and puts the clip on its track. */
export function followThrough(
  doc: SceneDoc,
  o: ObjectData,
  chains: readonly FollowChain[],
  opts: FollowOptions,
) {
  const arm = doc.getArmature(o.data!)!;
  const names = chains.flatMap((c) => c.bones);
  const replaced = clearFollow(doc, o.id, new Set(names), opts.from, opts.to);
  const { rot, swing, bumps } = simulateFollow(doc, doc.getObject(o.id)!, arm, chains, opts);
  const channels: ActionChannel[] = names.flatMap((b) =>
    [0, 1, 2].map((index): ActionChannel => ({
      target: 'OBJECT',
      path: poseBonePath(b, 'rotation_euler'),
      index,
      keyframes: [],
      extrapolation: 'CONSTANT',
      samples: encodeSamples(rot.get(b)!.map((e) => e[index])),
    })),
  );
  const action: ActionData = {
    id: newId(),
    name: `${FOLLOW_TRACK} (${o.name})`,
    channels,
    frame_start: opts.from,
    frame_end: opts.to,
    rig: rigKind(arm),
    rig_size: rigSize(arm),
    use_cyclic: false,
    tags: [FOLLOW_TAG],
    description: 'What hangs on the figure lags behind and swings after it',
  };
  const a = doc.getAction(doc.addAction(action, action.id))!;
  const now = doc.getObject(o.id)!;
  const tracks = tracksOf(now);
  let top = tracks.at(-1);
  if (top?.name !== FOLLOW_TRACK) {
    top = defaultNlaTrack(newId(), FOLLOW_TRACK);
    storeTracks(doc, now, [...tracks, top]);
  }
  const scene = doc.getScene();
  const soft = Math.min(Math.round(scene.fps / 4), Math.floor((opts.to - opts.from) / 3));
  const placed = placeStrip(doc, doc.getObject(o.id)!, a, {
    frame: opts.from,
    track: top.id,
    blend_in: opts.from > scene.frame_start ? soft : 0,
    blend_out: opts.to < scene.frame_end ? soft : 0,
    extrapolation: 'NOTHING',
    own_keys: 'PUSH_DOWN',
  });
  // keys that were pushed down made a track on top: this one goes back up
  const after = tracksOf(doc.getObject(o.id)!);
  if (after.at(-1)?.id !== top.id)
    storeTracks(doc, doc.getObject(o.id)!, [
      ...after.filter((t) => t.id !== top.id),
      after.find((t) => t.id === top.id)!,
    ]);
  return {
    replaced,
    swing,
    bumps,
    track: placed.track.name,
    strip: placed.strip.name,
    action: a.name,
    warnings: placed.warnings,
  };
}

/** The chains asked for, or the ones the object's `follow` property lists, or those its bones are named for. */
export function chainsOf(
  o: ObjectData,
  arm: ArmatureData,
  asked: { chains?: string[]; bones?: string[]; stiffness?: number; damping?: number },
  parse: (json: string) => FollowChain[],
): FollowChain[] {
  const listed = o.custom_props?.[FOLLOW_PROP];
  let all = typeof listed === 'string' && listed.trim() ? parse(listed) : chainsByName(arm);
  if (asked.bones?.length) {
    const kind = kindOf(asked.bones[0]);
    const [f, z] = kind ? FOLLOW_KINDS[kind] : [1.7, 0.35];
    all = [{ name: asked.bones[0], bones: asked.bones, stiffness: f, damping: z }];
  } else if (asked.chains?.length) {
    const words = asked.chains;
    const missing = words.find((w) => !all.some((c) => c.name === w || c.name.startsWith(w)));
    if (missing)
      throw new OperatorError(
        `'${o.name}' has no chain '${missing}' (${all.map((c) => c.name).join(', ') || 'none found'}): give its 'bones'`,
        'NOT_FOUND',
      );
    all = all.filter((c) => words.some((w) => c.name === w || c.name.startsWith(w)));
  }
  const known = new Set(arm.bones.map((b) => b.name));
  const seen = new Set<string>();
  for (const c of all)
    for (const [i, b] of c.bones.entries()) {
      if (!known.has(b))
        throw new OperatorError(`'${o.name}' has no bone '${b}' (chain '${c.name}')`, 'NOT_FOUND');
      if (seen.has(b)) throw new OperatorError(`Bone '${b}' is in two chains`, 'INVALID_PARAMS');
      seen.add(b);
      if (i && arm.bones.find((x) => x.name === b)!.parent !== c.bones[i - 1])
        throw new OperatorError(
          `'${b}' does not hang on '${c.bones[i - 1]}': list a chain from its root to its tip`,
          'INVALID_PARAMS',
        );
    }
  return all.map((c) => ({
    ...c,
    stiffness: asked.stiffness ?? c.stiffness,
    damping: asked.damping ?? c.damping,
  }));
}
