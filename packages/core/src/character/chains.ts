import type { Vec3 } from '../math/types';
import { SIDES, sideSign, type BoneSpec } from '../desk/characters/rig';
import type { HumanoidMarks } from '../desk/characters/mannequin';
import type { FaceMeasures } from './face-measures';
import { earLine, earSwing, tailLine } from './creature';
import { formOf } from './species';
import type { CharacterDesign, ClothesItem, HairStyle } from './spec';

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
  /** Most degrees each bone leaves its pose, for stiff cloth. */
  limit?: number;
}

/** 'hair_side.L' with two bones: hair_side.1.L, hair_side.2.L. */
export function chainBones(name: string, n: number): string[] {
  const side = /\.[LR]$/.exec(name)?.[0] ?? '';
  const base = side ? name.slice(0, -2) : name;
  return Array.from({ length: n }, (_, i) => `${base}.${i + 1}${side}`);
}

/** Lengths of the hanging hair of a cut: chains at the sides, at the back and over the forehead. */
const HANGS: Partial<
  Record<
    HairStyle,
    {
      sides?: number;
      low?: number;
      far?: number;
      fringe?: boolean;
      top?: boolean;
      pony?: boolean;
      braids?: boolean;
    }
  >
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

/** How far garments with a skirt reach down from the hip joints, shares of the way to the knee. */
export const SKIRT_LENGTHS: Partial<Record<ClothesItem, number>> = {
  dress: 0.96,
  coat: 0.92,
  raincoat: 0.86,
  skirt: 0.85,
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
    limit?: number,
  ): void => {
    const bones = chainBones(name, points.length - 1);
    out.push({ name, parent, points, bones, stiffness, damping, ...(limit ? { limit } : {}) });
  };
  /** A place at an angle round the head (0 the front, 90 its left), `r` from its axis, `z` over the chin (head heights). */
  const at = (a: number, r: number, z: number): Vec3 => {
    const t = (a * Math.PI) / 180;
    return [r * Math.sin(t) * H, (0.03 - r * Math.cos(t)) * H, chin + z * H];
  };
  const form = formOf(design.species);
  const swing = form?.ear && earSwing(form.ear);
  if (form?.ear && swing)
    for (const S of SIDES) {
      const line = earLine(form.ear, S, H, chin, 1 + 0.3 * design.face.ears).points;
      const last = line.length - 1;
      const from = Math.max(1, Math.round(0.5 * (swing[0] + swing[1]) * last));
      const soft = form.ear.kind === 'hanging' ? 2 : 3.2;
      add(
        `ear_tip.${S}`,
        `ear.${S}`,
        [line[from], line[Math.round((from + last) / 2)], line[last]],
        soft,
        0.35,
        form.ear.kind === 'pointed' ? 16 : 40,
      );
    }
  if (form?.tail) {
    const line = tailLine(form.tail, tailRoot(design, marks), design.height);
    const n = form.tail.length > 0.25 ? 4 : 1;
    const points = Array.from({ length: n + 1 }, (_, i) => line[Math.round((i * (line.length - 1)) / n)]);
    add('tail_swing', 'hips', points, form.tail.length > 0.25 ? 2 : 3, 0.5, 45);
  }
  const { beard } = design.hair;
  if (beard === 'full' || beard === 'long') {
    const low = -(beard === 'long' ? 0.56 : 0.2) * (1 + 0.4 * design.hair.length);
    add('hair_beard', 'jaw', [at(0, 0.43, 0.04), at(0, 0.45, low / 2), at(0, 0.42, low)], 2.4 + low, 0.4);
  }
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
      const p: Vec3[] = [
        at(180, 0.44, 0.84),
        at(180, 0.6, 0.76),
        at(180, 0.66, 0.55),
        at(180, 0.62, z + 0.25),
        at(180, 0.64, z),
      ];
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
  // ---- clothes
  const h = design.height;
  const m = marks;
  // a coat over a dress and the dress swing as one: down to the longer hem, as stiff as the coat
  const skirts = design.clothes.filter((c) => SKIRT_LENGTHS[c.item] !== undefined);
  for (const c of design.clothes) {
    if (c === skirts[0]) {
      const long = Math.max(...skirts.map((x) => SKIRT_LENGTHS[x.item]! + 0.45 * x.length));
      const hem = m.hipZ - long * (m.hipZ - m.kneeZ);
      const from = m.hipZ - 0.42 * (m.hipZ - hem);
      const heavy = skirts.some((x) => x.item !== 'skirt' && x.item !== 'dress') ? 1 : 0;
      for (const S of SIDES) {
        const x = sideSign(S) * m.hipX;
        for (const [name, dx, dy] of [
          ['front', 0, -0.075],
          ['side', 0.075, 0],
          ['back', 0, 0.085],
        ] as const) {
          const [px, py] = [x + sideSign(S) * dx * h, dy * h];
          const points: Vec3[] = [0, 0.5, 1].map((t) => [px, py, from + (hem - from) * t]);
          add(`coat_${name}.${S}`, `thigh.${S}`, points, 2.6 + heavy, 0.55, heavy ? 13 : 22);
        }
      }
    }
    if (c.item === 'scarf') {
      const k = 1 + 0.5 * c.length;
      const tail = (name: string, x: number, y: number, z: number, l: number) =>
        add(
          name,
          'chest',
          Array.from({ length: 5 }, (_, i): Vec3 => [x * (1 + 0.08 * i), y, z - (l * i) / 4]),
          1.5,
          0.32,
        );
      tail('scarf_front', 0.036 * h, -0.075 * h, m.neckBase - 0.012 * h, 0.2 * k * h);
      tail('scarf_back', -0.038 * h, 0.085 * h, m.neckBase + 0.008 * h, 0.235 * k * h);
    }
    if (c.item === 'cape') {
      const low = m.kneeZ + (m.ankleZ - m.kneeZ) * (0.35 + 0.55 * c.length);
      const drop = (x: number, y: number): Vec3[] =>
        Array.from({ length: 5 }, (_, i) => [
          x * (1 + 0.06 * i),
          y * (1 + 0.1 * i),
          m.shZ - 0.02 * h + ((low - m.shZ + 0.02 * h) * i) / 4,
        ]);
      add('cape_back', 'chest', drop(0, 0.095 * h), 1.2, 0.45);
      for (const S of SIDES)
        add(`cape_side.${S}`, 'chest', drop(sideSign(S) * (m.shX + 0.05 * h), 0.03 * h), 1.2, 0.45);
    }
  }
  return out;
}

/** Where a tail grows out of a body on two legs. */
export function tailRoot(design: CharacterDesign, m: HumanoidMarks): Vec3 {
  const h = design.height;
  return [0, 0.034 * h, m.hipZ + 0.02 * h];
}

/**
 * How much of the thigh's turn a coat's chain gives back: in front it hangs, and lies on a lap. What is behind
 * the thigh goes a little further than it: the cloth somebody sits on lies close under the legs. Where it
 * reaches past the knee (`long`) it falls behind the calves instead of through them.
 */
export function skirtHang(bone: string, long: boolean): number {
  if (/^coat_front\.1/.test(bone)) return 0.34;
  if (/^coat_side\.1/.test(bone)) return 0.1;
  if (/^coat_back\.1/.test(bone)) return long ? -0.05 : -0.12;
  return long && /^coat_back\.2/.test(bone) ? 0.75 : 0;
}

/** How thick what lies on the lap is over the thighs of somebody who sits, in heights: 0 without a skirt or a coat. */
export function clothOnLap(design: CharacterDesign): number {
  let thick = 0;
  for (const c of design.clothes) {
    const long = SKIRT_LENGTHS[c.item];
    if (long === undefined || long + 0.45 * c.length < 0.5) continue;
    thick = Math.max(thick, c.item === 'skirt' || c.item === 'dress' ? 0.016 : 0.044);
  }
  return thick;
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
