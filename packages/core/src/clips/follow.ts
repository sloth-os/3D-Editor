import { z } from 'zod';
import type { ArmatureData, ObjectData } from '../doc/types';
import { OperatorError } from '../operators/context';

/*
 * What hangs on a figure follows it: the chains of bones that do, by the property `follow` of the armature or by
 * the names of its bones. follow-sim.ts moves them, follow-track.ts keeps the result as a clip that knows what it
 * was made from.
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

const chainSchema = z.array(
  z.object({
    name: z.string().min(1).optional(),
    bones: z.array(z.string().min(1)).min(1).max(100),
    stiffness: z.number().positive().max(20).optional(),
    damping: z.number().min(0).max(3).optional(),
    limit: z.number().min(1).max(180).optional(),
  }),
);

/** The chains an object lists in its `follow` property. */
export function parseFollow(json: string): FollowChain[] {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    v = null;
  }
  const r = chainSchema.safeParse(v);
  if (!r.success)
    throw new OperatorError(
      `The '${FOLLOW_PROP}' property is not a list of chains ([{"name", "bones": [], "stiffness", "damping"}])`,
      'INVALID_PARAMS',
    );
  return r.data.map((c) => ({
    name: c.name ?? c.bones[0],
    bones: c.bones,
    stiffness: c.stiffness ?? 1.7,
    damping: c.damping ?? 0.35,
    ...(c.limit ? { limit: c.limit } : {}),
  }));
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
