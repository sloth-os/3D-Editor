import type { ArmatureData, BoneFix, PoseBone, PoseFix } from '../doc/types';
import type { Vec3 } from '../math/types';
import { invert4, multiply4 } from '../math/mat4';
import { scale3 } from '../math/vec3';
import { curveValue } from '../anim/keys';
import { decomposeLocRotSize, matrixToStoredEuler } from '../constraints/math';
import { NO_OFFSET, offsetChannels, together, turnQuat, type BoneOffset } from './offset';
import { PoseEdit, REST_CHANNELS, type BoneChannels } from './pose-transform';
import type { ArmaturePose } from './types';

/*
 * Corrections on top of finished motion: what they give each bone at a frame, and how it is laid over what keys,
 * clips and constraints give. A bone without constraints takes it in its channels, where whoever bakes or pins the
 * pose finds it; a bone that looks at something, or is reached for by IK, takes it after that (armature/pose.ts).
 */

/** How much a correction counts at a frame, without its amount: 0 … 1. */
export function fixWeight(
  f: Pick<PoseFix, 'from' | 'until' | 'ease_in' | 'ease_out'>,
  frame: number,
): number {
  // (one that comes at a cut is whole for all of its first frame: the shutter opens before it)
  const part = (past: number, ease: number) =>
    past <= 0 ? 1 : ease > 0 ? Math.max(0, 1 - past / ease) : past < 0.5 ? 1 : 0;
  const u = Math.min(part(f.from - frame, f.ease_in), part(frame - f.until, f.ease_out));
  return u * u * (3 - 2 * u);
}

/** Whether any of a correction falls into these frames, muted or not. */
export const fixWithin = (f: Omit<PoseFix, 'keys'>, from: number, to: number): boolean =>
  fixWeight(f, to < f.from ? to : from > f.until ? from : f.from) > 0;

/** How much of a correction is seen at a frame. */
export const fixShare = (f: Omit<PoseFix, 'keys'>, frame: number): number =>
  f.mute ? 0 : fixWeight(f, frame) * (f.amount ?? 1);

/** The bones a correction is about. */
export const fixedBones = (f: Pick<PoseFix, 'keys'>): string[] => [
  ...new Set(f.keys.flatMap((k) => Object.keys(k.bones))),
];

const NOTHING: Vec3 = [0, 0, 0];
const SAME: Vec3 = [1, 1, 1];

/** The channels of bones that corrections change, as paths of the object. */
export function fixedChannels(fixes: readonly Pick<PoseFix, 'keys'>[]): string[] {
  const out = new Set<string>();
  for (const f of fixes)
    for (const k of f.keys)
      for (const [bone, { move, turn, size }] of Object.entries(k.bones)) {
        const at = `pose.bones[${JSON.stringify(bone)}].`;
        if (move) out.add(`${at}location`);
        if (turn) out.add(`${at}rotation_euler`);
        if (size) out.add(`${at}scale`);
      }
  return [...out];
}

/** What a correction gives a bone at a frame, in full strength: between the frames it was set at it goes over softly. */
export function fixAt(f: Pick<PoseFix, 'keys'>, bone: string, frame: number): Required<BoneFix> {
  const list = f.keys.filter((k) => Object.hasOwn(k.bones, bone));
  const part = (field: keyof BoneFix, none: Vec3): Vec3 => {
    if (!list.some((k) => k.bones[bone][field])) return [...none];
    if (list.length === 1) return [...list[0].bones[bone][field]!];
    return none.map((v, i) => {
      const keyframes = list.map((k) => ({
        frame: k.frame,
        value: k.bones[bone][field]?.[i] ?? v,
        interpolation: 'BEZIER' as const,
      }));
      return curveValue({ keyframes }, frame) ?? v;
    }) as Vec3;
  };
  return { move: part('move', NOTHING), turn: part('turn', NOTHING), size: part('size', SAME) };
}

/** What a share of a correction gives. */
export const shareOf = (b: Readonly<BoneFix>, share: number): BoneOffset => ({
  move: scale3(b.move ?? NOTHING, share),
  turn: turnQuat(scale3(b.turn ?? NOTHING, share)),
  size: (b.size ?? SAME).map((v) => Math.max(0, 1 + (v - 1) * share)) as Vec3,
});

/**
 * What all corrections of an armature give its bones at a frame, in their order; null: nothing. `held`: the frame
 * whose pose it shows, when it is animated on twos.
 */
export function offsetsAt(
  fixes: readonly PoseFix[] | null | undefined,
  frame: number,
  held = frame,
): Map<string, BoneOffset> | null {
  let out: Map<string, BoneOffset> | null = null;
  for (const f of fixes ?? []) {
    // (one that begins at a cut between two held poses is there from the cut on)
    const at = frame >= f.from ? Math.max(held, f.from) : held;
    const share = fixShare(f, at);
    if (!share) continue;
    out ??= new Map();
    for (const bone of fixedBones(f))
      out.set(bone, together(out.get(bone) ?? NO_OFFSET, shareOf(fixAt(f, bone, at), share)));
  }
  return out;
}

/** The bones of a pose that constraints have the last word on: their own, or a chain that reaches for something. */
export function heldBones(
  arm: Pick<ArmatureData, 'bones'>,
  bones: Readonly<Record<string, PoseBone>>,
): Set<string> {
  const out = new Set<string>();
  for (const [name, b] of Object.entries(bones))
    for (const c of b.constraints ?? []) {
      if (c.mute || !(c.influence > 0)) continue;
      out.add(name);
      if (c.type !== 'IK' || !c.target) continue;
      const parents = new Map(arm.bones.map((x) => [x.name, x.parent ?? null]));
      const most = Number(c.params?.chain_count) || Infinity;
      let n: string | null | undefined = c.params?.use_tail === false ? parents.get(name) : name;
      for (let i = 0; n && i < most; i++, n = parents.get(n)) out.add(n);
    }
  return out;
}

export const channelsOf = (b: Partial<BoneChannels> | undefined): BoneChannels => ({
  location: [...(b?.location ?? REST_CHANNELS.location)] as Vec3,
  rotation_euler: [...(b?.rotation_euler ?? REST_CHANNELS.rotation_euler)] as Vec3,
  scale: [...(b?.scale ?? REST_CHANNELS.scale)] as Vec3,
});

/**
 * The bones of a pose with corrections on top, and what is left to lay over the constraints of those that have some
 * (PoseContext.over).
 */
export function withOffsets(
  arm: Pick<ArmatureData, 'bones'>,
  bones: Readonly<Record<string, PoseBone>>,
  offsets: ReadonlyMap<string, BoneOffset>,
): { bones: Record<string, PoseBone>; over: Map<string, BoneOffset> | null } {
  const out: Record<string, PoseBone> = { ...bones };
  let over: Map<string, BoneOffset> | null = null;
  const held = heldBones(arm, bones);
  const there = new Set(arm.bones.map((b) => b.name));
  for (const [name, o] of offsets) {
    if (!there.has(name)) continue;
    if (held.has(name)) {
      (over ??= new Map()).set(name, o);
      continue;
    }
    const b = Object.hasOwn(bones, name) ? bones[name] : undefined;
    out[name] = { constraints: [], ...b, ...offsetChannels(channelsOf(b), o) };
  }
  return { bones: out, over };
}

/**
 * A pose ready to be changed, whose channels are what is seen of each bone: what constraints make of it is in them.
 * `start`: the channels that gave the pose.
 */
export function seenPose(
  arm: Pick<ArmatureData, 'bones'>,
  pose: ArmaturePose,
  start: Readonly<Record<string, PoseBone>>,
): PoseEdit {
  const plain = new PoseEdit(arm.bones, pose, start);
  const held = heldBones(arm, start);
  const seen: Record<string, BoneChannels> = {};
  for (const name of pose.order) {
    const own = channelsOf(Object.hasOwn(start, name) ? start[name] : undefined);
    if (held.has(name)) {
      const t = decomposeLocRotSize(multiply4(invert4(plain.frame(name)), pose.bones.get(name)!.matrix));
      own.rotation_euler = matrixToStoredEuler(t.rot, own.rotation_euler);
      own.scale = t.size;
      if (!plain.connected(name)) own.location = t.loc;
    }
    seen[name] = own;
  }
  return new PoseEdit(arm.bones, pose, seen);
}
