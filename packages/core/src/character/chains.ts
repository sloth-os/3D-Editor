import type { Vec3 } from '../math/types';
import { SIDES, sideSign, type BoneSpec } from '../desk/characters/rig';
import type { HumanoidMarks } from '../desk/characters/mannequin';
import type { FaceMeasures } from './face-measures';
import type { CharacterDesign, HairStyle } from './spec';

/*
 * What swings on a character: chains of bones in hair, scarves and the skirts of coats. They hang as
 * drawn until `anim.follow_through` lets them lag behind the body or stand in the wind; it finds them
 * by the custom property `follow` of the armature.
 */

export interface SwingChain {
  name: string;
  /** The bone it hangs on. */
  parent: string;
  /** From the root to the tip, at rest (character space). */
  points: Vec3[];
  /** Its bones, from the root. */
  bones: string[];
  /** Swings a second when it is let go; 0 swings for ever, 1 comes to rest without a swing. */
  stiffness: number;
  damping: number;
}

/** 'hair_side.L' with two bones: hair_side.1.L, hair_side.2.L. */
export function chainBones(name: string, n: number): string[] {
  const side = /\.[LR]$/.exec(name)?.[0] ?? '';
  const base = side ? name.slice(0, -2) : name;
  return Array.from({ length: n }, (_, i) => `${base}.${i + 1}${side}`);
}

/** Lengths of the hanging hair of a cut: chains at the sides, at the back and over the forehead. */
const HANGS: Partial<
  Record<HairStyle, { sides?: number; low?: number; far?: number; fringe?: boolean; top?: boolean; pony?: boolean; braids?: boolean }>
> = {
  side_part: { fringe: true },
  tousled: { sides: 1, low: 0.22, far: -0.1, fringe: true, top: true },
  bob: { sides: 2, low: 0.04, far: -0.16, fringe: true },
  fringe: { sides: 2, low: 0.2, far: -0.14, fringe: true },
  long: { sides: 3, low: -0.5, far: -0.35, fringe: true },
  ponytail: { sides: 1, low: 0.15, fringe: false, pony: true },
  bun: { sides: 1, low: 0.15 },
  braids: { sides: 1, low: 0.15, braids: true },
  curls: { sides: 1, low: 0.25, fringe: true },
  undercut: { top: true },
};

export function swingChains(design: CharacterDesign, marks: HumanoidMarks, f: FaceMeasures): SwingChain[] {
  const { H, chin } = f;
  const out: SwingChain[] = [];
  const add = (
    name: string,
    parent: string,
    points: Vec3[],
    stiffness: number,
    damping: number,
  ): void => {
    out.push({ name, parent, points, bones: chainBones(name, points.length - 1), stiffness, damping });
  };
  /** A place at an angle round the head (0 the front, 90 its left), `r` from its axis, `z` over the chin (head heights). */
  const at = (a: number, r: number, z: number): Vec3 => {
    const t = (a * Math.PI) / 180;
    return [r * Math.sin(t) * H, (0.03 - r * Math.cos(t)) * H, chin + z * H];
  };
  const hang = HANGS[design.hair.style];
  const { length: long } = design.hair;
  if (hang) {
    // longer hair swings more slowly
    const slow = (z: number) => 1.6 + 0.9 * Math.min(1, Math.max(0, z + 0.5));
    if (hang.sides) {
      const low = (hang.low ?? 0) + (hang.far ?? 0) * long;
      const n = hang.sides;
      for (const S of SIDES) {
        const s = sideSign(S);
        const line = (a0: number, a1: number, r: number): Vec3[] =>
          Array.from({ length: n + 1 }, (_, i) => {
            const t = i / n;
            return at(s * (a0 + (a1 - a0) * t), r, 0.52 + (low - 0.52) * t);
          });
        add(`hair_side.${S}`, 'head', line(74, long > 0.5 || n > 2 ? 58 : 74, 0.44), slow(low), 0.32);
        if (design.hair.style !== 'ponytail' && design.hair.style !== 'bun' && design.hair.style !== 'braids')
          add(`hair_back.${S}`, 'head', line(148, 152, 0.45), slow(low), 0.36);
      }
    }
    if (hang.fringe) add('hair_fringe', 'head', [at(0, 0.33, 0.93), at(0, 0.45, 0.72)], 2.6, 0.35);
    if (hang.top) add('hair_top', 'head', [at(180, 0.06, 0.98), at(180, 0.2, 1.2)], 3, 0.3);
    if (hang.pony) {
      const z = 0.05 - 0.4 * long;
      const p: Vec3[] = [at(180, 0.44, 0.84), at(180, 0.6, 0.76), at(180, 0.66, 0.55), at(180, 0.62, z + 0.25), at(180, 0.64, z)];
      add('hair_pony', 'head', p, 1.6 - 0.25 * long, 0.28);
    }
    if (hang.braids) {
      const z = -0.5 - 0.3 * long;
      for (const S of SIDES) {
        const s = sideSign(S);
        add(
          `hair_braid.${S}`,
          'head',
          [at(s * 100, 0.47, 0.36), at(s * 84, 0.49, 0.14), at(s * 60, 0.47, -0.08), at(s * 48, 0.46, z)],
          1.6 - 0.25 * long,
          0.3,
        );
      }
    }
  }
  void marks;
  return out;
}

/** The bones of chains, for the armature. */
export function chainSpecs(chains: readonly SwingChain[]): BoneSpec[] {
  return chains.flatMap((c) =>
    c.bones.map((name, i): BoneSpec => ({
      name,
      parent: i ? c.bones[i - 1] : c.parent,
      head: c.points[i],
      tail: c.points[i + 1],
      connect: i > 0,
    })),
  );
}

/** What each bone of a chain through `points` takes of a place beside it: the bend spread round the joints. */
export function alongChain(points: readonly Vec3[], p: Readonly<Vec3>): number[] {
  const n = points.length - 1;
  // where along the chain it lies: the nearest place on it
  let best = Infinity;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = [points[i], points[i + 1]];
    const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    const raw = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / l;
    const t = Math.min(1, Math.max(0, raw));
    const q = Math.hypot(a[0] + d[0] * t - p[0], a[1] + d[1] * t - p[1], a[2] + d[2] * t - p[2]);
    if (q < best - 1e-12) [best, s] = [q, i + t];
  }
  const out = new Array<number>(n).fill(0);
  let rest = 1;
  for (let i = 0; i < n; i++) {
    // half of a bone's length to both sides of a joint
    const g = i + 1 < n ? Math.min(1, Math.max(0, s - i - 0.5)) : 0;
    const e = g * g * (3 - 2 * g);
    out[i] = rest * (1 - e);
    rest *= e;
  }
  return out;
}
