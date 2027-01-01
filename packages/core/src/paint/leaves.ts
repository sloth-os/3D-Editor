import { Rng } from '../generate/random';
import type { Vec3 } from '../math/types';
import type { PNGImage } from '../render/png';
import { hexRgb } from '../sets/palette';
import { LeafCanvas, layLeaf, layStem, type OutlineName, type Patch } from './leaf-shapes';
import { clamp01 } from './tile';

/*
 * Pictures of twigs with clear parts, for crowns, hedges, ivy, ferns and grass. One picture per kind of tree and
 * season holds three cut-outs side by side: two twigs with their leaves (each a quarter of the picture wide) and
 * a whole bough (the right half) for trees further away. All three hang from the middle of their lower edge.
 *
 * The colours are shares of the colour of a material (`tint`), so that palettes and hours of the day go on
 * working; for a picture on its own they are multiplied with the kind's colour of the season.
 */

export const LEAF_SPECIES = [
  'OAK', 'BIRCH', 'MAPLE', 'WILLOW', 'BEECH', 'CHESTNUT', 'OLIVE', 'FIR', 'PINE', 'IVY', 'FERN', 'GRASS', 'REED',
  'BLOSSOM',
] as const; // prettier-ignore
export type LeafSpecies = (typeof LEAF_SPECIES)[number];
export const LEAF_SEASONS = ['SPRING', 'SUMMER', 'AUTUMN', 'WINTER'] as const;
export type LeafSeason = (typeof LEAF_SEASONS)[number];

type Habit = 'LEAVES' | 'NEEDLES' | 'TUFTS' | 'FROND' | 'BLADES' | 'REEDS' | 'FLOWERS';

interface SpeciesDef {
  label: string;
  note: string;
  habit: Habit;
  shape: OutlineName;
  /** Metres from the foot of a twig to its tip; its leaves are `leaf` of that long. */
  twig: number;
  leaf: number;
  /** Leaves on a twig. */
  count: number;
  /** How far leaves stand off the twig (radians). */
  spread: number;
  stalk: number;
  /** Side shoots of a twig. */
  shoots?: number;
  /** Colour by season. */
  colors: Readonly<Record<LeafSeason, string>>;
  /** Keeps its leaves in winter. */
  evergreen?: boolean;
  bark?: string;
}

const green = (SPRING: string, SUMMER: string, AUTUMN: string, WINTER: string) => ({ SPRING, SUMMER, AUTUMN, WINTER }); // prettier-ignore
const same = (c: string) => green(c, c, c, c);

export const LEAF_KINDS: Readonly<Record<LeafSpecies, SpeciesDef>> = {
  OAK: {
    label: 'Oak Leaves', note: 'round lobes, golden brown in autumn', habit: 'LEAVES', shape: 'lobed',
    twig: 0.5, leaf: 0.26, count: 13, shoots: 1, spread: 0.95, stalk: 0.08, colors: green('#a9c257', '#84a345', '#c98a35', '#8f6a3f'),
  },
  BIRCH: {
    label: 'Birch Leaves', note: 'small, pointed and toothed, on long hanging twigs, yellow in autumn', habit: 'LEAVES',
    shape: 'birch', twig: 0.45, leaf: 0.165, count: 17, shoots: 3, spread: 0.8, stalk: 0.28, colors: green('#b4cf62', '#93b14c', '#e0b23e', '#9a7c48'),
  },
  MAPLE: {
    label: 'Maple Leaves', note: 'like a hand, toothed, red and orange in autumn', habit: 'LEAVES', shape: 'maple',
    twig: 0.55, leaf: 0.28, count: 11, spread: 0.95, stalk: 0.22, colors: green('#afc958', '#86a648', '#d9652c', '#8f6240'),
  },
  WILLOW: {
    label: 'Willow Leaves', note: 'long and narrow, on rods that hang', habit: 'LEAVES', shape: 'willow',
    twig: 0.62, leaf: 0.22, count: 23, shoots: 4, spread: 0.55, stalk: 0.04, colors: green('#b9cf72', '#9cb562', '#d8bb52', '#9a8350'),
  },
  BEECH: {
    label: 'Beech Leaves', note: 'smooth ovals with straight veins, in two rows; for hedges too', habit: 'LEAVES', shape: 'beech',
    twig: 0.45, leaf: 0.2, count: 15, shoots: 2, spread: 0.9, stalk: 0.05, colors: green('#aecb5a', '#7fa044', '#c9803a', '#9c6a42'),
  },
  CHESTNUT: {
    label: 'Chestnut Leaves', note: 'seven leaflets from one point, large', habit: 'LEAVES', shape: 'chestnut',
    twig: 0.7, leaf: 0.33, count: 8, spread: 0.85, stalk: 0.25, colors: green('#a8c553', '#7c9d42', '#c98d3a', '#8f6a3f'),
  },
  OLIVE: {
    label: 'Olive Leaves', note: 'small, narrow and grey-green, all year; for the south', habit: 'LEAVES', shape: 'olive',
    twig: 0.42, leaf: 0.17, count: 19, shoots: 5, spread: 0.75, stalk: 0.04, evergreen: true, colors: same('#96a676'),
  },
  FIR: {
    label: 'Fir Twigs', note: 'flat sprays of short needles', habit: 'NEEDLES', shape: 'spruce',
    twig: 0.6, leaf: 0.42, count: 13, spread: 0.8, stalk: 0, evergreen: true, colors: same('#5f8a52'), bark: '#5c4632',
  },
  PINE: {
    label: 'Pine Twigs', note: 'tufts of long needles at the ends of the twigs', habit: 'TUFTS', shape: 'needle',
    twig: 0.5, leaf: 0.19, count: 7, spread: 0.7, stalk: 0, evergreen: true, colors: same('#6b9456'), bark: '#7a5638',
  },
  IVY: {
    label: 'Ivy', note: 'dark, glossy, five points with pale veins; for walls', habit: 'LEAVES', shape: 'ivy',
    twig: 0.42, leaf: 0.215, count: 14, shoots: 2, spread: 1.1, stalk: 0.25, evergreen: true, colors: green('#7fa24a', '#5f8a42', '#6f8a42', '#587a44'),
  },
  FERN: {
    label: 'Fern Fronds', note: 'one feathered frond', habit: 'FROND', shape: 'pinna',
    twig: 0.8, leaf: 0.24, count: 17, spread: 1.22, stalk: 0, colors: green('#a3c456', '#86ab4c', '#c08f3e', '#9a7444'),
  },
  GRASS: {
    label: 'Grass Blades', note: 'a tuft of bent blades', habit: 'BLADES', shape: 'grass',
    twig: 0.45, leaf: 0.9, count: 13, spread: 0.4, stalk: 0, colors: green('#a9c75a', '#a2bc58', '#c9b260', '#b9a878'),
  },
  REED: {
    label: 'Reeds', note: 'tall stems with long leaves and feathery heads', habit: 'REEDS', shape: 'grass',
    twig: 1.8, leaf: 0.42, count: 7, spread: 0.45, stalk: 0, colors: green('#a8bd62', '#a4b25c', '#cdb06a', '#c4a874'),
  },
  BLOSSOM: {
    label: 'Blossom', note: 'five white to pink petals in dense bunches, first leaves between them', habit: 'FLOWERS', shape: 'petal',
    twig: 0.42, leaf: 0.125, count: 46, spread: 0.8, stalk: 0, colors: same('#f6dde2'),
  },
}; // prettier-ignore

export interface LeafPictureOptions {
  species: LeafSpecies;
  season: LeafSeason;
  seed: number;
  /** Pixels from the foot to the tip of a twig; the picture is twice as wide. */
  resolution: number;
  /** PAINTED: clear, simple forms; NATURAL: more that is turned, spotted and eaten. */
  style: 'PAINTED' | 'NATURAL';
  /** Its colour ('#rrggbb'); without one the picture is a share of the material's colour. */
  color?: string | null;
}

export interface LeafPicture {
  color: PNGImage;
  /** White where there is a leaf. */
  mask: PNGImage;
  normal: PNGImage;
  /** Nothing in red, roughness in green. */
  packed: PNGImage;
  /** Share of the picture that is leaf: of each twig, and of the bough. */
  covered: [number, number, number];
  average: string;
}

/** Where the cut-outs lie in the picture: u from, u to. */
export const LEAF_PARTS = ['TWIG', 'TWIG_B', 'BOUGH'] as const;
export const LEAF_CELLS = [[0, 0.25], [0.25, 0.5], [0.5, 1]] as const; // prettier-ignore
/** How many times longer the bough is than a twig. */
export const BOUGH = 2.3;

/** The tint of one leaf: two tones a twig, and more of them in autumn. */
function leafTint(rng: Rng, o: LeafPictureOptions, dim: number): Vec3 {
  const v = rng.range(0.9, 1.06) * dim;
  const warm = rng.spread(0.07);
  let c: Vec3 = [1 + warm, 1, 0.94 - warm];
  if (rng.chance(0.28)) c = [0.84, 0.93, 0.86]; // the other tone
  const evergreen = LEAF_KINDS[o.species].evergreen;
  if (o.season === 'AUTUMN' && !evergreen) {
    const q = rng.next();
    if (q < 0.24) c = [1.02, 0.76, 0.6];
    else if (q < 0.46) c = [1.08, 1.22, 0.9];
    else if (q < 0.56) c = [0.74, 0.96, 0.8];
    else if (q < 0.68) c = [0.78, 0.62, 0.62];
  } else if (o.season === 'WINTER' && !evergreen) c = [0.9 + warm, 0.84, 0.8];
  else if (o.season === 'SPRING' && rng.chance(0.3)) c = [1.08, 1.06, 0.86];
  // shade is cooler than light
  return [c[0] * v * (dim < 0.9 ? 0.92 : 1), c[1] * v, c[2] * v * (dim < 0.9 ? 1.08 : 1)];
}

/** The bark of twigs, and the heads of reeds: colours of their own, as shares of the colour of the leaves. */
const BARK = '#685640';
function apart(o: LeafPictureOptions, hex: string, dim: number): Vec3 {
  const own = hexRgb(hex);
  const leaf = hexRgb(LEAF_KINDS[o.species].colors[o.season]);
  return own.map((v, i) => Math.min(1.25, v / leaf[i]!) * dim) as Vec3;
}

interface Sprig {
  foot: readonly [number, number];
  angle: number;
  length: number;
  /** 1: in the light; less: behind. */
  dim: number;
  /** Without side shoots of its own. */
  plain?: boolean;
  /** Veins show. */
  drawn: number;
}

/** A twig with its leaves. */
function sprig(p: Patch, o: LeafPictureOptions, rng: Rng, g: Sprig): void {
  const def = LEAF_KINDS[o.species];
  const bow = rng.spread(0.28);
  const path: [number, number][] = [];
  const turnAt = (q: number) => g.angle + bow * (q - 0.3);
  let [x, y] = g.foot;
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    path.push([x, y]);
    x += (Math.cos(turnAt(i / steps)) * g.length) / steps;
    y += (Math.sin(turnAt(i / steps)) * g.length) / steps;
  }
  const at = (q: number): [number, number] => {
    const f = clamp01(q) * steps;
    const i = Math.min(steps - 1, Math.floor(f));
    const [a, b] = [path[i]!, path[i + 1]!];
    return [a[0] + (b[0] - a[0]) * (f - i), a[1] + (b[1] - a[1]) * (f - i)];
  };
  // (the leaves of a side shoot are as large as those of its twig)
  const L = def.leaf * g.length * (g.plain ? 1.5 : 1);
  const natural = o.style === 'NATURAL';
  const autumn = o.season === 'AUTUMN' && !def.evergreen;
  const dead = o.season === 'WINTER' && !def.evergreen;
  const bark = apart(o, def.bark ?? BARK, g.dim);
  const seed = () => rng.int(0, 1 << 24);
  const lean = (k = 0.34): [number, number] => [rng.spread(k), rng.spread(k)];
  // (bare twigs are drawn a little thicker, or they would be lost at some distance)
  const thick = g.length * (dead && o.species !== 'BEECH' ? 1.5 : 1);
  const stem = (pts: [number, number][], a: number, b: number) => layStem(p, pts, a * thick, b * thick, bark);

  switch (def.habit) {
    case 'LEAVES': {
      stem(path, 0.02, 0.007);
      // (in winter the beech keeps many of its dry leaves, the others a last few on more bare shoots)
      const holds = !dead ? 1 : o.species === 'BEECH' ? 0.35 : g.plain ? 0 : 0.14;
      const n = Math.round(def.count * holds);
      const shoots = g.plain ? 0 : (def.shoots ?? 0) + (dead ? 3 : 0);
      for (let i = 0; i < shoots; i++) {
        const q = 0.08 + (0.52 * (i + rng.next() * 0.5)) / shoots;
        const k = {
          angle: turnAt(q) + (i % 2 ? 1 : -1) * rng.range(0.3, 0.5),
          length: g.length * (0.7 - 0.25 * q),
        };
        sprig(p, o, rng, { ...g, ...k, foot: at(q), dim: g.dim * (i % 2 ? 0.8 : 0.94), plain: true });
      }
      const young = o.season === 'SPRING' ? 0.86 : 1;
      const put = (q: number, side: number, dim: number, big: number): void => {
        const s = at(q);
        const off = side * def.spread * (1 - 0.45 * q) + rng.spread(0.34);
        const a = turnAt(q) + off;
        const size = L * young * big * rng.range(0.82, 1.12) * (1 - 0.22 * q * q);
        const edge = rng.next();
        const worn = rng.next() < (autumn || dead ? 0.35 : natural ? 0.12 : 0) ? rng.range(0.3, 1) : 0;
        layLeaf(p, {
          shape: def.shape,
          at: [s[0] + Math.cos(a) * size * def.stalk, s[1] + Math.sin(a) * size * def.stalk],
          angle: a + rng.spread(0.12),
          length: size,
          tint: leafTint(rng, o, g.dim * dim),
          turned: edge < 0.24 ? rng.range(0.4, 0.66) : rng.range(0.82, 1),
          bend: rng.spread(dead ? 0.7 : 0.32),
          stalk: def.stalk,
          lean: lean(),
          worn,
          dry: dead || (autumn && worn > 0.6),
          drawn: g.drawn,
          seed: seed(),
        });
      };
      // those behind first, in the shade; then the twig; then the others from the foot to the tip
      const behind = Math.round(n * 0.42);
      for (let i = 0; i < behind; i++)
        put(0.2 + (0.72 * (i + rng.next())) / behind, i % 2 ? 1 : -1, 0.66, 0.96);
      stem(path, 0.018, 0.006);
      for (let i = 0; i < n; i++)
        put(0.1 + 0.84 * Math.pow((i + 0.3 + rng.spread(0.3)) / n, 0.85), i % 2 ? -1 : 1, 1, 1);
      if (holds > 0.3 || rng.next() < 0.2) put(0.98, rng.spread(0.2), 1, 1);
      break;
    }
    case 'NEEDLES': {
      const shoot = (s: [number, number], a: number, l: number, dim: number) =>
        layLeaf(p, {
          shape: 'spruce',
          at: s,
          angle: a,
          length: l,
          tint: leafTint(rng, o, g.dim * dim),
          bend: rng.spread(0.3),
          lean: lean(0.3),
          shade: 0.5,
          drawn: g.drawn,
          seed: seed(),
        });
      const n = def.count;
      for (let i = 0; i < n - 3; i++) shoot(at(0.1 + (0.7 * i) / n), turnAt(0.4) + (i % 2 ? 1 : -1) * rng.range(0.25, 0.7), L * 1.1, 0.6); // prettier-ignore
      stem(path, 0.018, 0.006);
      for (let i = 0; i < n; i++) {
        const q = 0.08 + (0.8 * (i + 0.2)) / n;
        shoot(
          at(q),
          turnAt(q) + (i % 2 ? 1 : -1) * def.spread * rng.range(0.85, 1.1),
          L * (1.12 - 0.62 * q),
          1,
        );
      }
      shoot(at(0.52), turnAt(0.55), L * 1.18, 1);
      break;
    }
    case 'TUFTS': {
      stem(path, 0.024, 0.01);
      for (let i = 0; i < def.count; i++) {
        const last = i === def.count - 1;
        const q = last ? 0.72 : 0.12 + (0.55 * i) / (def.count - 1);
        const a = turnAt(q) + (last ? 0 : (i % 2 ? 1 : -1) * rng.range(0.55, 0.95));
        const s = at(q);
        const l = g.length * (last ? 0.06 : rng.range(0.1, 0.2));
        const e: [number, number] = [s[0] + Math.cos(a) * l, s[1] + Math.sin(a) * l];
        stem([s, e], 0.014, 0.01);
        for (let k = 0; k < 44; k++) {
          const q2 = k / 43;
          layLeaf(p, {
            shape: 'needle',
            at: [s[0] + (e[0] - s[0]) * (0.2 + 0.8 * q2), s[1] + (e[1] - s[1]) * (0.2 + 0.8 * q2)],
            angle: a + rng.spread(1.25) * (1.15 - 0.45 * q2),
            length: L * rng.range(0.8, 1.15),
            tint: leafTint(rng, o, g.dim * (0.62 + 0.42 * q2)),
            bend: rng.spread(0.35),
            lean: lean(0.5),
            shade: 0.25,
            seed: seed(),
          });
        }
      }
      break;
    }
    case 'FROND': {
      const n = def.count;
      stem(path, 0.014, 0.004);
      for (let i = n - 1; i >= 0; i--) {
        const q = 0.1 + (0.87 * i) / (n - 1);
        const l =
          L *
          (0.5 + 0.72 * Math.sin(Math.PI * Math.min(1, 0.16 + q * 0.5))) *
          Math.pow(1.02 - q, 0.55) *
          1.25;
        for (const side of [-1, 1])
          layLeaf(p, {
            shape: 'pinna',
            at: at(q + (side > 0 ? 0.012 : 0)),
            angle: turnAt(q) + side * def.spread * (1 - 0.3 * q) + rng.spread(0.06),
            length: l * rng.range(0.93, 1.05),
            tint: leafTint(rng, o, g.dim),
            bend: -side * 0.35,
            lean: [side * 0.25, 0.12],
            shade: 0.42,
            drawn: g.drawn,
            seed: seed(),
          });
      }
      stem(path, 0.011, 0.003);
      break;
    }
    case 'BLADES': {
      for (let i = 0; i < def.count; i++) {
        const q = i / def.count;
        const side = rng.spread(1);
        layLeaf(p, {
          shape: 'grass',
          at: [g.foot[0] + side * 0.05 * g.length, g.foot[1] - 0.01],
          angle: g.angle - side * def.spread + rng.spread(0.1),
          length: L * rng.range(0.55, 1.05),
          turned: 1 / rng.range(0.9, 1.5),
          tint: leafTint(rng, o, g.dim * (0.66 + 0.36 * q)),
          bend: -side * rng.range(0.25, 0.9),
          lean: lean(0.4),
          shade: 0.3,
          drawn: 0.6,
          seed: seed(),
        });
      }
      break;
    }
    case 'REEDS': {
      const pale: Vec3 = [1.05 * g.dim, 0.98 * g.dim, 0.86 * g.dim];
      layStem(p, path, 0.013 * g.length, 0.006 * g.length, pale);
      for (let i = 0; i < def.count; i++) {
        const q = 0.08 + (0.62 * i) / def.count;
        const side = i % 2 ? 1 : -1;
        layLeaf(p, {
          shape: 'grass',
          at: at(q),
          angle: turnAt(q) + side * def.spread * rng.range(0.6, 1.1),
          length: L * rng.range(0.8, 1.15),
          turned: 0.62,
          tint: leafTint(rng, o, g.dim),
          bend: side * rng.range(0.3, 1),
          lean: lean(0.3),
          drawn: 0.6,
          seed: seed(),
        });
      }
      const head = apart(o, '#a98460', rng.range(0.9, 1.05) * g.dim);
      for (let k = 0; k < 60; k++) {
        const q = k / 59;
        layLeaf(p, {
          shape: 'needle',
          at: at(0.99 - 0.25 * q),
          angle: turnAt(1) + (k % 2 ? 1 : -1) * rng.range(0.15, 0.6),
          length: g.length * 0.085 * (0.6 + Math.sin(Math.PI * Math.min(1, 0.15 + q))),
          turned: 0.8,
          tint: head,
          bend: rng.spread(0.5),
          lean: lean(0.5),
          shade: 0.16,
          seed: seed(),
        });
      }
      break;
    }
    case 'FLOWERS': {
      stem(path, 0.022, 0.008);
      const twig = (q: number, side: number): [number, number] => {
        const s = at(q);
        const a = turnAt(q) + side * rng.range(0.7, 1.2);
        const l = g.length * rng.range(0.06, 0.16);
        const e: [number, number] = [s[0] + Math.cos(a) * l, s[1] + Math.sin(a) * l];
        stem([s, e], 0.01, 0.006);
        return e;
      };
      for (let i = 0; i < 6; i++) {
        const q = 0.14 + 0.15 * i;
        const e = twig(q, i % 2 ? 1 : -1);
        const a = turnAt(q) + (i % 2 ? 1 : -1) * 0.6;
        layLeaf(p, {
          ...{ shape: 'beech' as const, at: e, angle: a, length: L * rng.range(1, 1.35), seed: seed() },
          tint: [0.52 * g.dim, 0.78 * g.dim, 0.34 * g.dim],
          lean: lean(),
          drawn: g.drawn,
        });
      }
      const n = def.count;
      for (let i = 0; i < n; i++) {
        const q = 0.1 + (0.9 * (i % 9)) / 8.6;
        const side = i % 2 ? 1 : -1;
        const front = i > n * 0.4;
        const s = front ? at(q) : twig(q * 0.95, side);
        const d = rng.range(0.02, front ? 0.1 : 0.05) * g.length;
        const a = rng.range(0, 6.283);
        const l = L * rng.range(0.85, 1.15);
        const tone = (front ? 1.04 : 0.82) * rng.range(0.94, 1.04) * g.dim;
        const pink = rng.range(0.86, 1.02);
        const turn = rng.range(0, 6.283);
        const c = [s[0] + Math.cos(a) * d, s[1] + Math.sin(a) * d];
        layLeaf(p, {
          shape: 'petal',
          // (its foot is at the rim of its square)
          at: [c[0]! - Math.cos(turn) * l * 0.5, c[1]! - Math.sin(turn) * l * 0.5],
          angle: turn,
          length: l,
          turned: rng.range(0.55, 1),
          tint: [tone, tone * pink, tone * (0.3 + 0.7 * pink)],
          lean: lean(0.5),
          shade: 0.28,
          heart: [0.98, 0.72, 0.42],
          seed: seed(),
        });
      }
      break;
    }
  }
}

/** A branch with its twigs, for trees that are further away. */
function bough(p: Patch, o: LeafPictureOptions, rng: Rng): void {
  const def = LEAF_KINDS[o.species];
  const up = Math.PI / 2;
  const l = 1 / BOUGH;
  const g = (foot: [number, number], angle: number, length: number, dim: number): void =>
    sprig(p, o, rng, { foot, angle, length, dim, drawn: 0.5 });
  if (def.habit === 'FROND' || def.habit === 'BLADES' || def.habit === 'REEDS') {
    const n = def.habit === 'FROND' ? 7 : def.habit === 'REEDS' ? 9 : 11;
    for (let i = 0; i < n; i++) {
      const q = ((i * 0.618) % 1) * 2 - 1;
      const back = i < n * 0.45;
      if (def.habit === 'FROND')
        g([q * 0.03, 0], up - q * 1.15, 0.52 + 0.3 * (1 - Math.abs(q)), back ? 0.66 : 1);
      else g([q * 0.4, 0], up - q * 0.16, (back ? 0.9 : 0.78) * rng.range(0.82, 1.06), back ? 0.72 : 1);
    }
    return;
  }
  const bark = apart(o, def.bark ?? BARK, 0.85);
  const bow = rng.spread(0.05);
  const main = (q: number): [number, number] => [bow * Math.sin(q * 3), q * 0.62];
  const needles = def.habit === 'NEEDLES';
  const side = (q: number, s: number, dim: number, wide: number): void => {
    const reach = 0.13 * Math.sin(Math.PI * Math.min(1, 0.4 + q * 0.6)) * (needles ? 0.6 : 1);
    const a = up - s * wide * rng.range(0.8, 1.15) * (1 - 0.4 * q);
    const from = main(q);
    const to: [number, number] = [from[0] + Math.cos(a) * reach, from[1] + Math.sin(a) * reach];
    layStem(p, [from, to], 0.008, 0.005, bark);
    g(to, a + s * 0.3, l * rng.range(0.78, 1), dim);
  };
  const row = (n: number, dim: number, wide: number, from = 0.02): void => {
    for (let i = 0; i < n; i++)
      side(
        from + ((0.98 - from) * (i + rng.range(0.1, 0.9))) / n,
        i % 2 ? 1 : -1,
        dim * (i % 3 ? 1 : 0.86),
        wide,
      );
  };
  row(9, 0.6, 1.25);
  layStem(p, Array.from({ length: 9 }, (_, i) => main(i / 8)), 0.016, 0.006, bark); // prettier-ignore
  row(needles ? 12 : 10, 0.95, 1.3);
  // those that stand towards the eye
  row(5, 1, 0.45, 0.1);
  g(main(0.86), up, l * 0.92, 1);
}

/** Draws the picture of a kind of leaves. */
export function makeLeafPicture(o: LeafPictureOptions): LeafPicture {
  const h = o.resolution;
  const w = h * 2;
  // twice as fine as the picture: clean edges, and veins that do not break
  const K = 2;
  const cv = new LeafCanvas(w * K, h * K);
  const H = h * K;
  const gap = Math.max(2, Math.round(H * 0.008));
  LEAF_CELLS.forEach(([u0, u1], c) => {
    const box = [Math.round(u0 * w * K) + gap, gap, Math.round(u1 * w * K) - gap, H] as const;
    const size = H * 0.985;
    const patch: Patch = { canvas: cv, x: ((u0 + u1) / 2) * w * K, y: H, size, box };
    const rng = new Rng(o.seed * 7919 + c * 104_729, 0x6c76 + c * 977);
    const length = LEAF_KINDS[o.species].habit === 'LEAVES' ? 0.8 : 0.9;
    if (c < 2) sprig(patch, o, rng, { foot: [0, 0], angle: Math.PI / 2, length, dim: 1, drawn: 1 });
    else bough(patch, o, rng);
  });
  return finish(o, cv, w, h, K);
}

/** From the canvas to pictures: made smaller, and what is clear gets the colour of the leaves beside it. */
function finish(o: LeafPictureOptions, cv: LeafCanvas, w: number, h: number, K: number): LeafPicture {
  const n = w * h;
  const sum = new Float32Array(n * 6);
  const alpha = new Float32Array(n);
  for (let y = 0; y < h * K; y++)
    for (let x = 0; x < w * K; x++) {
      const i = y * w * K + x;
      const a = cv.alpha[i]! / (K * K);
      if (!a) continue;
      const j = Math.floor(y / K) * w + Math.floor(x / K);
      alpha[j]! += a;
      for (let c = 0; c < 3; c++) sum[j * 6 + c]! += cv.rgb[i * 3 + c]! * a;
      sum[j * 6 + 3]! += cv.slope[i * 2]! * a;
      sum[j * 6 + 4]! += cv.slope[i * 2 + 1]! * a;
      sum[j * 6 + 5]! += cv.rough[i]! * a;
    }
  const own = o.color ? hexRgb(o.color) : null;
  const values = spread(sum, alpha, w, h);
  // (without a colour of its own the picture shades another: as light on average as that colour's brush strokes)
  let [light, weight] = [0, 0];
  for (let i = 0; i < n; i++) {
    light += alpha[i]! * (values[i * 6]! * 0.3 + values[i * 6 + 1]! * 0.59 + values[i * 6 + 2]! * 0.11);
    weight += alpha[i]!;
  }
  const gain = own ? 1 : Math.min(1.7, TINT / (light / Math.max(1e-6, weight)));
  const picture = (): PNGImage => ({ width: w, height: h, data: new Uint8ClampedArray(n * 4).fill(255) });
  const [color, mask, normal, packed] = [picture(), picture(), picture(), picture()];
  const mean = [0, 0, 0];
  const covered: [number, number, number] = [0, 0, 0];
  let leaves = 0;
  for (let i = 0; i < n; i++) {
    const a = alpha[i]!;
    for (let c = 0; c < 3; c++) {
      // (with a colour of its own the picture shows that colour, without one it only shades another)
      const v = clamp01(values[i * 6 + c]! * gain * (own ? own[c]! : 1));
      color.data[i * 4 + c] = Math.round(v * 255);
      mask.data[i * 4 + c] = Math.round(clamp01(a) * 255);
      mean[c]! += v * a;
    }
    leaves += a;
    const u = (i % w) / w;
    if (a >= 0.5) covered[u < 0.25 ? 0 : u < 0.5 ? 1 : 2]++;
    const [nx, ny] = [values[i * 6 + 3]!, values[i * 6 + 4]!];
    const l = Math.hypot(nx, ny, 1);
    normal.data[i * 4] = Math.round((0.5 + (0.5 * nx) / l) * 255);
    normal.data[i * 4 + 1] = Math.round((0.5 + (0.5 * ny) / l) * 255);
    normal.data[i * 4 + 2] = Math.round((0.5 + 0.5 / l) * 255);
    packed.data[i * 4 + 1] = Math.round(clamp01(values[i * 6 + 5]!) * 255);
    packed.data[i * 4 + 2] = 0;
  }
  const average = '#' + mean.map((v) => Math.round((v / leaves) * 255).toString(16).padStart(2, '0')).join(''); // prettier-ignore
  const cell = [n / 4, n / 4, n / 2];
  return {
    color,
    mask,
    normal,
    packed,
    covered: covered.map((v, i) => v / cell[i]!) as [number, number, number],
    average,
  };
}

/** Mean lightness (of 1, as displayed) of a picture that only shades another colour. */
const TINT = 0.95;

/** Values weighed by alpha, carried into the clear parts from the nearest leaves (levels, each half as large). */
function spread(sum: Float32Array, alpha: Float32Array, w: number, h: number): Float32Array {
  interface Level { w: number; h: number; v: Float32Array; a: Float32Array } // prettier-ignore
  const levels: Level[] = [{ w, h, v: sum, a: alpha }];
  for (let l = levels[0]!; l.w > 1 || l.h > 1; l = levels[levels.length - 1]!) {
    const [lw, lh] = [Math.max(1, l.w >> 1), Math.max(1, l.h >> 1)];
    const next: Level = { w: lw, h: lh, v: new Float32Array(lw * lh * 6), a: new Float32Array(lw * lh) };
    for (let y = 0; y < l.h; y++)
      for (let x = 0; x < l.w; x++) {
        const i = y * l.w + x;
        if (!l.a[i]) continue;
        const j = Math.min(lh - 1, y >> 1) * lw + Math.min(lw - 1, x >> 1);
        next.a[j]! += l.a[i]!;
        for (let c = 0; c < 6; c++) next.v[j * 6 + c]! += l.v[i * 6 + c]!;
      }
    levels.push(next);
  }
  let up: Float32Array | null = null;
  let from: Level | null = null;
  for (const l of levels.reverse()) {
    const out = new Float32Array(l.w * l.h * 6);
    for (let y = 0; y < l.h; y++)
      for (let x = 0; x < l.w; x++) {
        const i = y * l.w + x;
        const a = l.a[i]!;
        const j = from ? Math.min(from.h - 1, y >> 1) * from.w + Math.min(from.w - 1, x >> 1) : 0;
        // (a touch of a leaf is enough to take its colour)
        const k = up ? Math.min(1, a * 8) : 1;
        for (let c = 0; c < 6; c++) {
          const own = a > 0 ? l.v[i * 6 + c]! / a : 0;
          out[i * 6 + c] = own * k + (up ? up[j * 6 + c]! * (1 - k) : 0);
        }
      }
    up = out;
    from = l;
  }
  return up!;
}
