import { Rng } from '../../generate/random';
import type { Vec3 } from '../../math/types';
import type { CloudKind, SkyClouds } from '../../doc/types';
import type { CloudPiece } from './draw';
import { makeHeap, type Heap } from './heaps';

/*
 * Where the clouds of a sky stand. Heaps stand in rings round the eye, so that they get smaller and closer together
 * towards the horizon; layers are thin sheets high above them or a closed lid.
 */

/** A sheet of cloud at one height: a lid of grey heaps (`CLOSED`) or thin streaks (`VEIL`). */
export interface Sheet {
  how: 'CLOSED' | 'VEIL';
  /** Height over the ground (km), and how much of it is there (0..1). */
  height: number;
  amount: number;
  /** How dark it is from below (0..1). */
  dark: number;
  /** The way its streaks run (radians), and where in the noise it lies. */
  along: number;
  salt: number;
}

interface Kind {
  tall: number;
  /** Rings: distance (km) and how many stand in one when the sky is full. */
  rings: readonly (readonly [number, number])[];
  /** Least and largest half length of a heap (km), its depth and height against it. */
  size: readonly [number, number];
  deep: number;
  high: number;
  /** Height of the foot (km). */
  foot: number;
  soft: number;
  thick: number;
  rough: number;
  sheets: (amount: number) => Omit<Sheet, 'along' | 'salt'>[];
}

const KINDS: Readonly<Record<CloudKind, Kind>> = {
  FAIR: {
    tall: 0.3,
    rings: [
      [0.9, 1],
      [2, 2],
      [2.9, 5],
      [4.2, 10],
      [6.5, 16],
      [9.5, 23],
      [14, 34],
      [20, 46],
    ],
    size: [0.45, 1.05],
    deep: 1,
    high: 0.95,
    foot: 0.95,
    soft: 0.05,
    thick: 42,
    rough: 0.2,
    sheets: (a) => [{ how: 'VEIL', height: 7, amount: 0.25 * a, dark: 0 }],
  },
  TOWERS: {
    tall: 0.85,
    rings: [
      [4.8, 4],
      [7.5, 8],
      [11, 15],
      [16, 24],
      [23, 38],
    ],
    size: [0.9, 1.75],
    deep: 1,
    high: 1.25,
    foot: 0.9,
    soft: 0.045,
    thick: 48,
    rough: 0.2,
    sheets: (a) => [{ how: 'VEIL', height: 7, amount: 0.3 * a, dark: 0 }],
  },
  BANKS: {
    tall: 0,
    rings: [
      [2.4, 1],
      [5, 3],
      [8, 7],
      [13, 14],
      [20, 24],
      [30, 32],
    ],
    size: [2.2, 4.4],
    deep: 0.7,
    high: 0.3,
    foot: 1.3,
    soft: 0.11,
    thick: 22,
    rough: 0.26,
    sheets: (a) => [{ how: 'VEIL', height: 7, amount: 0.45 * a, dark: 0 }],
  },
  HIGH: {
    tall: 0,
    rings: [],
    size: [1, 1],
    deep: 1,
    high: 1,
    foot: 1,
    soft: 0.1,
    thick: 10,
    rough: 0.2,
    sheets: (a) => [{ how: 'VEIL', height: 7, amount: 0.25 + 0.75 * a, dark: 0 }],
  },
  OVERCAST: {
    tall: 0.1,
    rings: [
      [9, 8],
      [15, 16],
      [24, 26],
    ],
    size: [1.4, 3],
    deep: 1,
    high: 0.4,
    foot: 1.1,
    soft: 0.12,
    thick: 26,
    rough: 0.28,
    sheets: (a) => [{ how: 'CLOSED', height: 1.6, amount: a, dark: 0.25 }],
  },
  STORM: {
    tall: 0.35,
    rings: [
      [5, 6],
      [8.5, 11],
      [13, 16],
      [20, 26],
    ],
    size: [1.5, 2.8],
    deep: 1,
    high: 0.62,
    foot: 0.85,
    soft: 0.09,
    thick: 46,
    rough: 0.3,
    sheets: (a) => [{ how: 'CLOSED', height: 1.9, amount: 0.5 + 0.5 * a, dark: 0.7 }],
  },
};

/** So many different heaps stand in one sky. */
const SHAPES = 6;
const shapes = new Map<string, Heap>();

/** A heap by its number and how tall it is piled; kept, since every sky of a kind has the same. */
function shape(n: number, tall: number): Heap {
  const key = `${n}:${tall}`;
  let h = shapes.get(key);
  if (!h) {
    if (shapes.size >= 3 * SHAPES) shapes.clear();
    shapes.set(key, (h = makeHeap(0x68 + n, tall)));
  }
  return h;
}

/** The earth falls away under far clouds (km at a distance of km). */
const sinks = (d: number): number => (d * d) / 900;

export function cloudField(c: SkyClouds): { pieces: CloudPiece[]; sheets: Sheet[] } {
  const k = KINDS[c.kind] ?? KINDS.FAIR;
  const amount = Math.max(0, Math.min(1, c.amount));
  const scale = Math.max(0.3, Math.min(3, c.size ?? 1));
  const rng = new Rng(c.seed, 0x736b79);
  const pieces: CloudPiece[] = [];
  // (a full sky has gaps too, a few clouds stand by themselves)
  const there = amount ** 1.1;
  const first = rng.int(0, 5);
  let i = first;
  for (const [far, most] of k.rings) {
    const n = Math.max(1, Math.round(most / scale ** 0.7));
    const turn = rng.range(0, 2 * Math.PI);
    for (let j = 0; j < n; j++) {
      const [rank, side, along, big, yaw, salt] = [0, 0, 0, 0, 0, 0].map(() => rng.next());
      // (what stands overhead is smaller: it would fill the view)
      const s =
        scale *
        (k.size[0] + (k.size[1] - k.size[0]) * big * big) *
        (0.7 + 0.45 * amount) *
        Math.min(1, 0.45 + far / 7.5);
      i++;
      // the larger ones go last when the sky clears
      if (rank * 0.9 + 0.1 * (1 - big) > there) continue;
      const a = turn + ((j + 0.5 + 0.8 * (side - 0.5)) / n) * 2 * Math.PI;
      const d = far * (0.88 + 0.28 * along);
      pieces.push({
        heap: shape(i % SHAPES, k.tall),
        at: [Math.sin(a) * d, Math.cos(a) * d, k.foot * (0.94 + 0.12 * salt) - sinks(d)] as Vec3,
        // their long side across the view, more or less
        yaw: -a + (yaw - 0.5) * 1.7,
        size: [s * 1.12, s * k.deep, s * k.high * (0.85 + 0.3 * side)],
        soft: k.soft,
        thick: k.thick,
        rough: k.rough,
        salt: salt * 7,
      });
    }
  }
  const along = rng.range(0, Math.PI);
  return {
    pieces,
    sheets: k.sheets(amount).map((s, n) => ({ ...s, along, salt: 3.1 * n + 0.37 * (c.seed % 97) })),
  };
}
