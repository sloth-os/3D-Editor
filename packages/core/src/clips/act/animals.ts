import type { Mat4, Vec3 } from '../../math/types';
import { compose4, invert4, multiply4, rotationFromEuler } from '../../math/mat4';
import { normalize3, transformDirection3, transformPoint3 } from '../../math/vec3';
import type { ArmatureData, ObjectData } from '../../doc/types';
import type { SceneDoc } from '../../doc/scene-doc';
import { FrameState } from '../../eval/frame-state';
import { nearestEuler } from '../../anim/nla';
import { poseBonePath } from '../../armature/edit';
import { OperatorError } from '../../operators/context';
import { legFrame, legRigs, solveLeg, type LegRig } from '../../desk/characters/gait';
import { LEGS, type Leg } from '../../desk/characters/quadruped';
import { restMatrices, vadd, vscale, vsub, type ActorMeta } from '../../desk/characters/rig';
import { refreshAttached } from '../../desk/characters';
import { mixEuler } from '../action';
import { beyondNumber, knotsOf, valueAt, type Knot } from './track';
import type { PartKey } from './types';
import { writeValues } from './apply';

/*
 * Clips of the animals on four legs: what the trunk does is said by the heights of rump and shoulders,
 * where the feet stand is said on the ground, and the legs are solved between the two, so that one clip
 * fits a cat and a horse. Lengths are shares of the length of a leg.
 */

type AnimalStance = 'stand' | 'sit' | 'lie';

/** Heights of rump and front (1: standing), the way forward, sideways, and the trunk's roll and turn. */
export interface TrunkKey extends PartKey {
  rump?: number;
  front?: number;
  y?: number;
  x?: number;
  roll?: number;
  /** Degrees the back is rounded up; less than 0: hollow. */
  arch?: number;
}
/** `reach` 1: the muzzle on the ground; angles in degrees, `nod` down, `turn` to its left. */
export interface NeckKey extends PartKey {
  reach?: number;
  nod?: number;
  turn?: number;
  head?: number;
  tilt?: number;
}
export interface TailKey extends PartKey {
  up?: number;
  side?: number;
  curl?: number;
  /** Degrees it swings to both sides, `wagRate` times a second. */
  wag?: number;
}
/** Where a foot is beside where it stands: ahead, out to its side, up; `tip` degrees its toe is down. */
export interface PawKey extends PartKey {
  y?: number;
  x?: number;
  z?: number;
  tip?: number;
  /** Quick strokes back and forth, `strokeRate` a second. */
  stroke?: number;
}

export interface AnimalClip {
  id: string;
  about: string;
  verbs: string[];
  tags: string[];
  seconds: number;
  loop?: boolean;
  from?: AnimalStance;
  to?: AnimalStance;
  holdAt?: number;
  trunk?: TrunkKey[];
  neck?: NeckKey[];
  tail?: TailKey[];
  paws?: Partial<Record<Leg, PawKey[]>>;
  /** Shaking from the head to the tail: degrees over time. */
  shiver?: (PartKey & { amount: number })[];
  wagRate?: number;
  strokeRate?: number;
  hits?: { t: number; what: string }[];
}

const RAD = Math.PI / 180;
const TAU = 2 * Math.PI;

type Reader = (name: string, rest?: number) => number;

/** Reads the numbers of a list of keys at a time. */
function reader<K extends PartKey>(
  keys: readonly K[] | undefined,
  loop: number | null,
): (t: number) => Reader {
  const cache = new Map<string, Knot<number>[]>();
  return (t) =>
    (name, rest = 0) => {
      let k = cache.get(name);
      if (!k)
        cache.set(
          name,
          (k = knotsOf(
            keys,
            (x) => (x as unknown as Record<string, number | undefined>)[name],
            beyondNumber,
          )),
        );
      return valueAt(k, t, loop, rest);
    };
}

interface AnimalPose {
  rot: Record<string, Vec3>;
  /** Way of the hips from their rest place, figure's space. */
  hips: Vec3;
}

/** Solves the clip's pose at any second for one animal. */
export class AnimalPerformance {
  readonly rest: ReturnType<typeof restMatrices>;
  readonly legs: LegRig[];
  readonly bones: string[];
  readonly legLen: number;
  private readonly parent: Map<string, string | null>;
  private readonly inv = new Map<string, Mat4>();
  private readonly at0;
  private readonly tip: Vec3;

  constructor(
    readonly arm: ArmatureData,
    readonly clip: AnimalClip,
    private readonly mirror: boolean,
  ) {
    this.rest = restMatrices(arm.bones);
    this.legs = legRigs(arm, 'quadruped');
    if (this.legs.length < 4)
      throw new OperatorError('This animal does not go on four legs', 'INVALID_PARAMS');
    this.parent = new Map(arm.bones.map((b) => [b.name, b.parent]));
    for (const [n, m] of this.rest) this.inv.set(n, invert4(m.matrix));
    this.legLen = this.legs.reduce((a, l) => a + l.root[2], 0) / this.legs.length;
    const loop = clip.loop ? clip.seconds : null;
    this.at0 = {
      trunk: reader(clip.trunk, loop),
      neck: reader(clip.neck, loop),
      tail: reader(clip.tail, loop),
      shiver: reader(clip.shiver, loop),
      paws: Object.fromEntries(LEGS.map((l) => [l, reader(clip.paws?.[l], loop)])) as Record<
        Leg,
        (t: number) => Reader
      >,
    };
    this.tip = [...arm.bones.find((b) => b.name === 'head')!.tail] as Vec3;
    this.bones = ['hips', 'spine', 'chest', 'neck', 'head', 'tail.1', 'tail.2', 'tail.3']
      .concat(this.legs.flatMap((l) => [l.upper, l.lower, l.foot]))
      .filter((b) => this.rest.has(b));
  }

  private place(posed: Map<string, Mat4>, bone: string, rot: Readonly<Vec3>, move?: Vec3): Mat4 {
    const p = this.parent.get(bone);
    const rest = this.rest.get(bone)!.matrix;
    const base = p
      ? multiply4(multiply4(posed.get(p) ?? this.rest.get(p)!.matrix, this.inv.get(p)!), rest)
      : rest;
    const local = move ? compose4(move, rot, [1, 1, 1]) : rotationFromEuler(rot);
    const m = multiply4(base, local);
    posed.set(bone, m);
    return m;
  }

  at(t: number): AnimalPose {
    const { clip, legLen } = this;
    const s = this.mirror ? -1 : 1;
    const trunk = this.at0.trunk(t);
    const neck = this.at0.neck(t);
    const tail = this.at0.tail(t);
    const amount = this.at0.shiver(t)('amount');
    const rate = 5.5;
    // the shaking runs from the head to the tail
    const shake = (late: number) => amount * RAD * Math.sin(TAU * (rate * t - late));
    const rot: Record<string, Vec3> = {};
    const posed = new Map<string, Mat4>();
    const front = this.legs.find((l) => l.front)!.root;
    const back = this.legs.find((l) => !l.front)!.root;
    const hips0 = this.rest.get('hips')!.matrix;
    const long = back[1] - front[1];
    const rump = trunk('rump', 1);
    const fore = trunk('front', 1);
    const pitch = Math.asin(Math.max(-0.95, Math.min(0.95, ((rump - fore) * legLen) / long)));
    const arch = trunk('arch') * RAD;
    const roll = s * trunk('roll') * RAD;
    // half of the back's bend is taken by the hips, so that both ends keep their heights
    rot.hips = [pitch - arch / 2, roll + shake(0.45), 0];
    rot.spine = [arch / 2, shake(0.3) * 0.5, 0];
    rot.chest = [arch / 2, shake(0.15) * 0.6, 0];
    // the hind legs' roots go to their height while the hips turn about their own head
    const turned = transformDirection3(
      multiply4(hips0, multiply4(rotationFromEuler(rot.hips), this.inv.get('hips')!)),
      vsub(back, [hips0[12], hips0[13], hips0[14]]),
    );
    const want: Vec3 = [
      back[0] + s * trunk('x') * legLen,
      back[1] - trunk('y') * legLen,
      back[2] + (rump - 1) * legLen,
    ];
    const hips: Vec3 = [want[0] - back[0], want[1] - turned[1] - hips0[13], want[2] - turned[2] - hips0[14]];
    for (const b of this.arm.bones) if (!b.parent) posed.set(b.name, this.rest.get(b.name)!.matrix);
    this.place(posed, 'hips', rot.hips, transformDirection3(this.inv.get('hips')!, hips));
    this.place(posed, 'spine', rot.spine);
    this.place(posed, 'chest', rot.chest);

    // neck and head: level as at rest, then down to the ground as far as asked
    const bow = (a: number): [Vec3, Vec3] => [
      [-pitch - arch / 2 + a, 0, 0],
      [-0.25 * a, 0, 0],
    ];
    const low = (a: number): number => {
      const [n, h] = bow(a);
      const m = new Map(posed);
      this.place(m, 'neck', n);
      const head = this.place(m, 'head', h);
      return transformPoint3(head, transformPoint3(this.inv.get('head')!, this.tip))[2];
    };
    const reach = neck('reach');
    let down = 0;
    if (Math.abs(reach) > 1e-3) {
      // farther than this a neck does not bend: a short one leaves the muzzle over the ground
      let [a, b] = [0, 1.9];
      for (let i = 0; i < 18; i++) {
        const m = (a + b) / 2;
        if (low(m) > 0.045 * legLen) a = m;
        else b = m;
      }
      down = reach * a;
    }
    const [n, h] = bow(down);
    const turn = s * neck('turn') * RAD;
    rot.neck = [n[0] + neck('nod') * RAD, shake(0) * 0.7, turn * 0.6];
    rot.head = [h[0] + neck('head') * RAD, shake(-0.1) + s * neck('tilt') * RAD, turn * 0.4];
    this.place(posed, 'neck', rot.neck);
    this.place(posed, 'head', rot.head);

    const wag = tail('wag') * RAD;
    const swing = (late: number) => wag * Math.sin(TAU * ((clip.wagRate ?? 3) * t - late));
    const side = s * tail('side') * RAD;
    const up = tail('up') * RAD + 0.6 * pitch;
    const curl = tail('curl') * RAD;
    rot['tail.1'] = [up, 0, 0.5 * side + 0.5 * swing(0) + shake(0.6)];
    rot['tail.2'] = [curl, 0, 0.3 * side + 0.35 * swing(0.12) + shake(0.7)];
    rot['tail.3'] = [curl, 0, 0.2 * side + 0.35 * swing(0.24) + shake(0.8)];

    for (const leg of this.legs) {
      const id = this.mirror ? ((leg.id[0] + (leg.id[1] === 'L' ? 'R' : 'L')) as Leg) : (leg.id as Leg);
      const paw = this.at0.paws[id](t);
      const stroke = paw('stroke') * Math.sin(TAU * (clip.strokeRate ?? 5) * t);
      const end: Vec3 = [
        leg.end[0] + leg.side * paw('x') * legLen,
        leg.end[1] - (paw('y') + stroke) * legLen,
        leg.end[2] + paw('z') * legLen,
      ];
      const f = normalize3(vsub(leg.tip, leg.end));
      const a = paw('tip') * RAD;
      const dir: Vec3 = [
        f[0],
        f[1] * Math.cos(a) - f[2] * Math.sin(a),
        f[1] * Math.sin(a) + f[2] * Math.cos(a),
      ];
      const r = solveLeg(leg, legFrame(leg, posed.get(leg.parent)!), end, dir, [0, -1, 0]);
      rot[leg.upper] = r.upper;
      rot[leg.lower] = r.lower;
      rot[leg.foot] = r.foot;
    }
    return { rot, hips };
  }
}

const smooth = (u: number) => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

export interface AnimalClipOptions {
  frame: number;
  speed?: number;
  repeat?: number;
  until?: number;
  hold?: number;
  layer?: 'auto' | 'full' | 'upper' | 'lower';
  mirror?: boolean;
  blend_in?: number;
  blend_out?: number;
}

/** Has an animal of the desk act a clip out, as keys on its bones. */
export function applyAnimalClip(doc: SceneDoc, meta: ActorMeta, clip: AnimalClip, o: AnimalClipOptions) {
  const arm = doc.getArmature(meta.armature)!;
  const perf = new AnimalPerformance(arm, clip, !!o.mirror);
  const fps = doc.getScene().fps;
  const warnings: string[] = [];
  const one = Math.max(2, Math.round((clip.seconds * fps) / (o.speed ?? 1)));
  const k = clip.seconds / one;
  let total = one;
  if (clip.loop) total = Math.round(o.until !== undefined ? o.until - o.frame : one * (o.repeat ?? 1));
  else if ((o.repeat ?? 1) !== 1 || o.until !== undefined)
    warnings.push(`'${clip.id}' has a beginning and an end: it is played once`);
  if (total < 2)
    throw new OperatorError(`'until' (${o.until}) must lie after 'frame' (${o.frame})`, 'INVALID_PARAMS');
  const held = o.hold ?? 0;
  if (held && clip.holdAt === undefined)
    throw new OperatorError(
      `'${clip.id}' cannot be held: 'until' or 'repeat' make a loop longer`,
      'INVALID_PARAMS',
    );
  const stay = held ? Math.round(clip.holdAt! / k) : Infinity;
  total += held;
  if (total > 14_400)
    throw new OperatorError(`${total} frames are more than one call fills (14400)`, 'INVALID_PARAMS');
  const hipsRest = perf.rest.get('hips')!.matrix;
  const under = Array.from({ length: total + 1 }, (_v, i): AnimalPose => {
    const shown = new FrameState(doc, o.frame + i).get<ObjectData>('object', meta.id)!;
    const b = shown.pose.bones;
    return {
      rot: Object.fromEntries(perf.bones.map((x) => [x, [...(b[x]?.rotation_euler ?? [0, 0, 0])] as Vec3])),
      hips: transformDirection3(hipsRest, (b.hips?.location ?? [0, 0, 0]) as Vec3),
    };
  });
  const legBones = perf.legs.flatMap((l) => [l.upper, l.lower]);
  const walks = under.some((p) =>
    legBones.some((b) => p.rot[b].some((v, i) => Math.abs(v - under[0].rot[b][i]) > 0.12)),
  );
  if (o.layer === 'lower')
    throw new OperatorError("An animal's clip is 'full' or 'upper' (neck, head and tail)", 'INVALID_PARAMS');
  const layer = o.layer === 'upper' || (o.layer !== 'full' && walks && !clip.to) ? 'upper' : 'full';
  if (walks && layer === 'full') warnings.push(`${meta.name} walks while '${clip.id}' plays: its feet slide`);
  const bones = layer === 'upper' ? perf.bones.filter((b) => /^(?:neck|head|tail)/.test(b)) : perf.bones;
  const quarter = Math.round(fps / 4);
  const inn = Math.min(total, o.blend_in ?? Math.min(quarter, Math.round(total / 3)));
  const out =
    clip.to && clip.to !== 'stand'
      ? 0
      : Math.min(total - inn, o.blend_out ?? Math.min(quarter, Math.round(total / 3)));
  const poses = under.map((base, i) => {
    const t = (i <= stay ? i : Math.max(stay, i - held)) * k;
    const p = perf.at(clip.loop ? t : Math.min(clip.seconds, t));
    // what got up stays up, whatever lies under it
    const w = Math.min(
      inn ? smooth(i / inn) : 1,
      out && !(clip.from && clip.from !== 'stand') ? smooth((total - i) / out) : 1,
    );
    if (w >= 1) return p;
    return {
      rot: Object.fromEntries(perf.bones.map((b) => [b, mixEuler(base.rot[b], p.rot[b], w)])),
      hips: vadd(vscale(base.hips, 1 - w), vscale(p.hips, w)),
    };
  });
  let keys = 0;
  const put = (bone: string, prop: 'rotation_euler' | 'location', v: Vec3[], tolerance: number) => {
    for (let i = 0; i < 3; i++)
      keys += writeValues(
        doc,
        { target_id: meta.id, path: poseBonePath(bone, prop), index: i },
        o.frame,
        v.map((x) => x[i]),
        tolerance,
      );
  };
  for (const b of bones) {
    let near: Vec3 = under[0].rot[b];
    put(
      b,
      'rotation_euler',
      poses.map((p) => (near = nearestEuler(p.rot[b], near))),
      0.0018,
    );
  }
  if (bones.includes('hips')) {
    const inv = invert4(hipsRest);
    put(
      'hips',
      'location',
      poses.map((p) => transformDirection3(inv, p.hips)),
      0.0008 * meta.height,
    );
  }
  refreshAttached(doc, meta.id);
  const hits: { frame: number; what: string }[] = [];
  for (let c = 0; c * one < total; c++)
    for (const h of clip.hits ?? []) {
      const f = Math.round(h.t / k);
      const frame = o.frame + c * one + (f > stay ? f + held : f);
      if (frame <= o.frame + total) hits.push({ frame, what: h.what });
    }
  return { frames: [o.frame, o.frame + total] as [number, number], layer, bones, keys, hits, warnings };
}
