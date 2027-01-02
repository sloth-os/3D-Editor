import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, TextureSlot } from '../doc/types';
import { keepImage } from '../paint/generated';
import { encodeJPEG } from '../paint/jpeg-encode';
import { encodePNG, type PNGImage } from '../render/png';
import { chance } from './hair-lock';

/*
 * Pictures of hair for the ribbons of heads, beards and fur: one per kind of hair, shared by everybody in a
 * project. A picture is eight columns side by side. In each, single hairs run from the root (the upper edge, v = 1)
 * to tips that end at different heights and grow thinner towards them. One file says where there is hair, the other
 * how bright each hair is beside the next.
 */

export const STRAND_KINDS = ['STRAIGHT', 'WAVY', 'CURLY', 'FRIZZY'] as const;
export type StrandKind = (typeof STRAND_KINDS)[number];

/** Columns of a picture, and what stands in them. */
export const STRAND_COLUMNS = 8;
/** Columns full of hair, with a third of it, with a few, and one single hair that fills its column. */
export const DENSE = [0, 1, 2, 3] as const;
export const LOOSE = [4, 5] as const;
export const WISPS = 6;
export const SINGLE = 7;

const WIDTH = 768;
const HEIGHT = 512;

interface KindDef {
  label: string;
  /** How far a hair swings to the sides (columns), how often, and how much hairs differ in that. */
  swing: number;
  turns: number;
  stray: number;
  /** How far the hairs of a clump draw together towards the tip, 0 … 1. */
  clump: number;
}

const KINDS: Readonly<Record<StrandKind, KindDef>> = {
  STRAIGHT: { label: 'Straight Hair', swing: 0.02, turns: 0.7, stray: 0.5, clump: 0.5 },
  WAVY: { label: 'Wavy Hair', swing: 0.055, turns: 1.6, stray: 0.5, clump: 0.5 },
  CURLY: { label: 'Curly Hair', swing: 0.1, turns: 3.2, stray: 0.45, clump: 0.35 },
  FRIZZY: { label: 'Frizzy Hair', swing: 0.13, turns: 5.5, stray: 1, clump: 0.1 },
};

const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0);

/** How much hair covers each pixel, and how bright it is there (0 … 1). */
export function drawStrands(kind: StrandKind): {
  width: number;
  height: number;
  cover: Float32Array;
  tone: Float32Array;
} {
  const k = KINDS[kind];
  const cover = new Float32Array(WIDTH * HEIGHT);
  const tone = new Float32Array(WIDTH * HEIGHT).fill(0.78);
  const column = WIDTH / STRAND_COLUMNS;
  let serial = STRAND_KINDS.indexOf(kind) * 4096;
  const next = (): number => chance(0x51ed, serial++);
  for (let c = 0; c < STRAND_COLUMNS; c++) {
    const dense = c < 4;
    const single = c === SINGLE;
    const hairs = dense ? 24 + 2 * c : single ? 1 : c === WISPS ? 5 : 11;
    const clumps = dense ? 3 : 2;
    const heads = Array.from({ length: clumps }, (_, i) => (i + 0.5 + 0.5 * (next() - 0.5)) / clumps);
    for (let j = 0; j < hairs; j++) {
      const wall = 0.07 + 0.8 * k.swing;
      const at = single ? 0.5 : wall + ((1 - 2 * wall) * (j + 0.5 + 0.8 * (next() - 0.5))) / hairs;
      const head = heads.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a));
      const long = single ? 1 : (dense ? 0.58 : 0.5) + (dense ? 0.42 : 0.5) * Math.sqrt(next());
      const from = single ? 0 : 0.05 * next() ** 2;
      // half its width (pixels)
      const thick = single ? 0.3 * column : (dense ? 1.35 : c === WISPS ? 1.9 : 1.3) + 0.7 * next();
      const swing = single ? 0 : k.swing * (1 + k.stray * (next() - 0.5) * 2);
      const turns = k.turns * (1 + 0.5 * k.stray * (next() - 0.5));
      const phase = next() * (dense ? 0.3 + k.stray : 1);
      const lean = single ? 0 : (next() - 0.5) * (dense ? 0.1 : 0.22);
      const pull = k.clump * (0.4 + 0.6 * next());
      const own = single ? 0.95 : 0.55 + 0.45 * next();
      for (let y = 0; y < HEIGHT; y++) {
        const t = (y + 0.5) / HEIGHT;
        const s = (t - from) / (long - from);
        if (s < 0 || s > 1) continue;
        const wave = swing * Math.sin(2 * Math.PI * (turns * t + phase)) * Math.min(1, 3 * t);
        const x =
          0.5 +
          (0.5 * Math.tanh(2.1 * (at + (head - at) * pull * s * s + lean * s * s + wave - 0.5))) /
            Math.tanh(1.05);
        // (a little room to the next column, so that none is seen in the other from afar)
        const middle = (c + 0.05 + 0.9 * x) * column;
        const tip = s < 0.5 ? 1 : 1 - 0.85 * ((s - 0.5) / 0.5) ** 1.6;
        const half = thick * tip * (single ? Math.min(1, 0.35 + 2.2 * s) : Math.min(1, 0.4 + 12 * s));
        for (let px = Math.floor(middle - half - 1); px <= Math.ceil(middle + half + 1); px++) {
          if (px < c * column + 1 || px >= (c + 1) * column - 1) continue;
          const off = Math.abs(px + 0.5 - middle);
          const a = clamp01(half - off + 0.5) * Math.min(1, half + 0.2);
          if (!(a > 0)) continue;
          const i = y * WIDTH + px;
          // round: its flanks are darker than its middle
          const shade = own * (1 - 0.3 * Math.min(1, off / (half + 0.3)) ** 2);
          tone[i] += (shade - tone[i]) * a;
          cover[i] += (1 - cover[i]) * a;
        }
      }
    }
  }
  return { width: WIDTH, height: HEIGHT, cover, tone };
}

interface StrandFiles {
  width: number;
  height: number;
  cover: Uint8Array;
  tone: Uint8Array;
}

const made = new Map<StrandKind, StrandFiles>();

function strandFiles(kind: StrandKind): StrandFiles {
  let files = made.get(kind);
  if (!files) {
    const { width, height, cover, tone } = drawStrands(kind);
    const grey = (v: Float32Array): PNGImage => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < v.length; i++) {
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = Math.round(v[i] * 255);
        data[i * 4 + 3] = 255;
      }
      return { width, height, data };
    };
    files = { width, height, cover: encodePNG(grey(cover)), tone: encodeJPEG(grey(tone), 84) };
    made.set(kind, files);
  }
  return files;
}

/** What makes a material one of ribbons with strands: the pictures (kept in the project once) and how they cut. */
export function strandLook(doc: SceneDoc, kind: StrandKind): Partial<MaterialData> {
  const f = strandFiles(kind);
  const name = KINDS[kind].label;
  const keep = (bytes: Uint8Array, what: string, mime: string): TextureSlot => ({
    image: keepImage(doc, `${name}${what}`, { mime, width: f.width, height: f.height, bytes }).id,
    scale: [1, 1],
    offset: [0, 0],
    projection: 'UV',
  });
  return {
    textures: { base_color: keep(f.tone, '', 'image/jpeg'), alpha: keep(f.cover, ' Outline', 'image/png') },
    blend_method: 'CLIP',
    alpha_threshold: 0.4,
    strands: true,
    // (a hair mirrors less of the sky than paint does, or dark hair would turn grey)
    ior: 1.3,
  };
}
