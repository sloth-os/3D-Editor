import { afterEach, describe, expect, it } from 'vitest';
import {
  LOOK_FIELDS,
  LOOK_PRESETS,
  completeLook,
  cubeText,
  defaultLook,
  estimateFinishBytes,
  finishFilm,
  glowLevels,
  gradeCurve,
  gradePicture,
  isNeutralLook,
  lutFromCube,
  lutFromStrip,
  lutStrip,
  makeLut,
  mixLooks,
  parseCube,
  pictureStats,
  presetLook,
  releaseRenderBuffers,
  sampleLut,
  whiteBalanceMatrix,
  bloomKernel,
  type LookSettings,
  type LookLut,
} from '../src';
import { pooledBufferBytes } from '../src/render/buffers';
import { filmToRGBA8 } from '../src/render/pathtrace/display';

/* The finish of the picture (look/finish.ts and the modules beside it): the sums, and what they promise. */

afterEach(() => releaseRenderBuffers());

type Rgb = readonly [number, number, number];

/** A film whose light at each pixel is `at(x, y)` (0…1 across the picture). */
function filmOf(width: number, height: number, at: (x: number, y: number) => Rgb): Float32Array {
  const film = new Float32Array(width * height * 4);
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++, p += 4) film.set([...at((x + 0.5) / width, (y + 0.5) / height), 1], p);
  return film;
}
/** Colours, a dark corner and a small lamp ten times as bright as white. */
const scene = (x: number, y: number): Rgb =>
  Math.hypot((x - 0.7) * 1.78, y - 0.3) < 0.05 ? [10, 9, 7] : [x * 0.8, 0.1 + y * 0.4, 0.6 * (1 - x) * y];
const flat =
  (v: number): (() => Rgb) =>
  () => [v, v, v];

const finish = (film: Float32Array, w: number, h: number, look: Partial<LookSettings>, filmFrame = 0) =>
  finishFilm(film.slice(), w, h, look, { view: 'AGX', filmFrame });
const px = (d: Uint8ClampedArray, w: number, x: number, y: number) => [
  ...d.slice((y * w + x) * 4, (y * w + x) * 4 + 3),
];
const mean = (d: Uint8ClampedArray, w: number, h: number) =>
  pictureStats({ width: w, height: h, data: d }).mean;

describe('the finish of a film', () => {
  const W = 96;
  const H = 54;
  const film = filmOf(W, H, scene);

  it('gives the renderer its own bytes back for a neutral look', () => {
    for (const view of ['STANDARD', 'AGX', 'FILMIC', 'ACES', 'NEUTRAL'] as const)
      expect(finishFilm(film.slice(), W, H, defaultLook(), { view, exposure: 1.3 })).toEqual(
        filmToRGBA8(film.slice(), W, H, 1.3, view, null, true),
      );
    // shapes without their strength are neutral too
    const idle = { bloom_radius: 0.3, shadow_color: [1, 0, 0] as [number, number, number], grain_size: 4 };
    expect(finish(film, W, H, idle)).toEqual(finish(film, W, H, {}));
  });

  it('shows the same picture whatever was finished before, and keeps to its memory estimate', () => {
    for (const p of LOOK_PRESETS) {
      releaseRenderBuffers();
      const cold = finish(film, W, H, p.look, 7);
      expect(pooledBufferBytes() + W * H * 4, p.id).toBeLessThanOrEqual(estimateFinishBytes(p.look, W, H));
      finish(filmOf(120, 40, flat(5)), 120, 40, LOOK_PRESETS[3].look, 2);
      expect(finish(film, W, H, p.look, 7), p.id).toEqual(cold);
    }
  });

  it('spreads light without making any, and as far in a small picture as in a large one', () => {
    const lamp = (x: number, y: number): Rgb =>
      Math.hypot((x - 0.5) * 1.78, y - 0.5) < 0.04 ? [8, 8, 8] : [0.02, 0.02, 0.02];
    const glow = (h: number) => {
      const w = Math.round((h * 16) / 9);
      const f = filmOf(w, h, lamp);
      const plain = finish(f, w, h, {});
      const lit = finish(f, w, h, { bloom: 0.6, bloom_radius: 0.15 });
      // beside the lamp by a tenth and by three tenths of the height
      return [0.1, 0.3].map((d) => {
        const at = [Math.floor(w / 2 + d * h), Math.floor(h / 2)] as const;
        return px(lit, w, ...at)[1] - px(plain, w, ...at)[1];
      });
    };
    const small = glow(90);
    const large = glow(360);
    expect(large[0]).toBeGreaterThan(15);
    expect(large[0]).toBeGreaterThan(large[1]);
    small.forEach((v, i) => expect(Math.abs(v - large[i])).toBeLessThan(9));
    // the shares of the pyramid's levels add up to all of the light
    for (const h of [90, 1080])
      expect(glowLevels(bloomKernel(0.1), h).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    // an even surface stays as it is under diffusion
    const even = filmOf(W, H, flat(0.4));
    const spread = finish(even, W, H, { diffusion: 1 });
    expect(Math.abs(mean(spread, W, H) - mean(finish(even, W, H, {}), W, H))).toBeLessThan(0.006);
  });

  it('survives infinite, negative and undefined light', () => {
    const f = film.slice();
    f.set([Infinity, NaN, -3, 1], 4 * (20 * W + 40));
    const out = finish(f, W, H, LOOK_PRESETS.find((p) => p.id === 'dream')!.look);
    // far from it the picture is a picture still
    const stats = pictureStats({ width: W, height: H, data: out });
    expect(stats.clipped).toBeLessThan(0.9);
    expect(stats.crushed).toBeLessThan(0.5);
  });

  it('darkens the corners and not the middle, warms and cools greys, moves red and blue apart', () => {
    const grey = filmOf(W, H, flat(0.3));
    const v = finish(grey, W, H, { vignette: 0.8 });
    const plain = px(finish(grey, W, H, {}), W, W / 2, H / 2)[1];
    expect(px(v, W, 0, 0)[1]).toBeLessThan(plain - 50);
    expect(Math.abs(px(v, W, W / 2, H / 2)[1] - plain)).toBeLessThanOrEqual(2);
    const [r, , b] = px(finish(grey, W, H, { temperature: 0.4 }), W, 5, 5);
    const [r2, , b2] = px(finish(grey, W, H, { temperature: -0.4 }), W, 5, 5);
    expect(r - b).toBeGreaterThan(15);
    expect(b2 - r2).toBeGreaterThan(15);
    // a balanced white keeps its brightness
    const m = whiteBalanceMatrix(0.3, 0.1)!;
    const y = [0.2126, 0.7152, 0.0722].reduce(
      (s, k, i) => s + k * (m[i * 3] + m[i * 3 + 1] + m[i * 3 + 2]),
      0,
    );
    expect(y).toBeCloseTo(1, 2);
    // (a fringe is a share of the picture's size: a third of a pixel here, seen in a larger one)
    const edge = filmOf(640, 360, (x) => (x > 0.9 ? [1, 1, 1] : [0.05, 0.05, 0.05]));
    const [er, , eb] = px(finish(edge, 640, 360, { aberration: 1 }), 640, 576, 180);
    expect(eb - er).toBeGreaterThan(20);
  });

  it('moves the grain with the film frame, on every machine alike, and leaves the brightness alone', () => {
    const grey = filmOf(W, H, flat(0.18));
    const at = (f: number) => finish(grey, W, H, { grain: 0.5 }, f);
    expect(at(3)).toEqual(at(3));
    expect(at(4)).not.toEqual(at(3));
    expect(Math.abs(mean(at(3), W, H) - mean(finish(grey, W, H, {}), W, H))).toBeLessThan(0.01);
    const spread = (d: Uint8ClampedArray) => {
      const s = pictureStats({ width: W, height: H, data: d });
      return s.p95 - s.p5;
    };
    // stronger in the midtones than in the blacks
    const black = finish(filmOf(W, H, flat(0.001)), W, H, { grain: 0.5 }, 3);
    expect(spread(at(3))).toBeGreaterThan(spread(black) * 1.5);
    const plain = finishFilm(grey.slice(), W, H, { grain: 0.5 }, { view: 'AGX', plain: true });
    expect(plain).toEqual(finish(grey, W, H, {}));
  });
});

describe('the grade', () => {
  const steps = Array.from({ length: 101 }, (_, i) => i / 100);

  it('never turns a gradient round nor clips it, and more gain, gamma or lift is never darker', () => {
    for (const lift of [-0.4, 0, 0.3])
      for (const gamma of [0.5, 1, 2])
        for (const gain of [0.6, 1, 1.2, 2, 4])
          for (const contrast of [0.5, 1, 2]) {
            const c = steps.map((x) => gradeCurve(x, lift, gamma, gain, contrast));
            for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThanOrEqual(c[i - 1] - 1e-9);
            expect(Math.min(...c)).toBeGreaterThanOrEqual(0);
            expect(Math.max(...c)).toBeLessThanOrEqual(1);
          }
    for (const x of steps)
      for (let g = 1; g < 4; g += 0.1) {
        expect(gradeCurve(x, 0, 1, g + 0.1, 1)).toBeGreaterThanOrEqual(gradeCurve(x, 0, 1, g, 1) - 1e-9);
        expect(gradeCurve(x, 0, g + 0.1, 1, 1)).toBeGreaterThanOrEqual(gradeCurve(x, 0, g, 1, 1) - 1e-9);
      }
    expect(gradeCurve(1, 0, 1, 3, 1)).toBeCloseTo(1, 9);
    expect(gradeCurve(0, -0.4, 1, 1, 1)).toBe(0);
  });

  it('takes the colour out at saturation 0 and leaves greys grey at any', () => {
    const film = filmOf(64, 36, scene);
    const grey = finish(film, 64, 36, { saturation: 0 });
    for (let p = 0; p < grey.length; p += 4)
      expect(
        Math.max(grey[p], grey[p + 1], grey[p + 2]) - Math.min(grey[p], grey[p + 1], grey[p + 2]),
      ).toBeLessThanOrEqual(1);
    const [r, g, b] = px(finish(filmOf(64, 36, flat(0.3)), 64, 36, { saturation: 2, vibrance: 1 }), 64, 9, 9);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(1);
  });
});

describe('look-up tables', () => {
  const swap = (c: readonly number[]) => [c[1], c[0], c[2] * 0.5];

  it('read what they write, 1D and 3D, with the red channel fastest', () => {
    const lut = makeLut(9, swap);
    const back = lutFromCube(parseCube(cubeText(lut, 'Swap "it"')));
    expect(back.size).toBe(9);
    back.values.forEach((v, i) => expect(v).toBeCloseTo(lut.values[i], 5));
    expect(sampleLut(back, [0.3, 0.8, 0.6]).map((v) => Math.round(v * 1e4) / 1e4)).toEqual([0.8, 0.3, 0.3]);
    const curve = parseCube('LUT_1D_SIZE 3\r\n0 0 0\r\n0.25 0.5 0.75\r\n1 1 1\r\n');
    const c = sampleLut(lutFromCube(curve), [0.5, 0.5, 0.5]);
    [0.25, 0.5, 0.75].forEach((v, i) => expect(c[i]).toBeCloseTo(v, 3));
    const strip = lutFromStrip(lutStrip(lut))!;
    strip.values.forEach((v, i) => expect(Math.abs(v - lut.values[i])).toBeLessThan(0.003));
  });

  it('say what is wrong with a text that is none', () => {
    for (const text of [
      'hello',
      'LUT_3D_SIZE 2\n0 0 0',
      'LUT_3D_SIZE 500',
      'LUT_3D_SIZE 2\n0 0 zero',
      `LUT_3D_SIZE 2\nDOMAIN_MAX 0 0 0\n${'0 0 0\n'.repeat(8)}`,
    ])
      expect(() => parseCube(text), text.slice(0, 30)).toThrow();
  });

  it('change the picture by their amount, and not at all when they change nothing', () => {
    const film = filmOf(64, 36, scene);
    const run = (lut: LookLut, lut_amount: number) =>
      finishFilm(film.slice(), 64, 36, { lut: 'x', lut_amount }, { view: 'AGX', lut });
    const plain = finish(film, 64, 36, {});
    const same = run(
      makeLut(17, (c) => c),
      1,
    );
    same.forEach((v, i) => expect(Math.abs(v - plain[i])).toBeLessThanOrEqual(1));
    const full = px(run(makeLut(17, swap), 1), 64, 40, 20);
    const none = px(plain, 64, 40, 20);
    expect(Math.abs(full[0] - none[1])).toBeLessThanOrEqual(2);
    expect(
      Math.abs(px(run(makeLut(17, swap), 0.5), 64, 40, 20)[0] - (full[0] + none[0]) / 2),
    ).toBeLessThanOrEqual(2);
  });
});

describe('a look over a finished picture', () => {
  const W = 64;
  const H = 36;
  const picture = () => ({ width: W, height: H, data: finish(filmOf(W, H, scene), W, H, {}) });

  it('changes nothing when neutral or at amount 0, and by its amount between', () => {
    const was = picture();
    const run = (look: Partial<LookSettings>, amount: number) => {
      const p = picture();
      gradePicture(p, look, amount, 1);
      return p.data;
    };
    expect(run({}, 1)).toEqual(was.data);
    expect(run({ exposure: 2, grain: 1 }, 0)).toEqual(was.data);
    const m = [0, 0.5, 1].map((a) => mean(run({ exposure: 1, bloom: 0.3 }, a), W, H));
    expect(m[1]).toBeGreaterThan(m[0] + 0.02);
    expect(m[2]).toBeGreaterThan(m[1] + 0.02);
  });

  it('brings the light part back to where it came from', () => {
    const p = picture();
    const was = p.data.slice();
    // a glow without anything bright enough to glow: the way through light and back alone
    gradePicture(p, { bloom: 0.0001, bloom_threshold: 50 }, 1, 1);
    p.data.forEach((v, i) => expect(Math.abs(v - was[i])).toBeLessThanOrEqual(1));
  });

  it('keeps transparency', () => {
    const p = { width: 2, height: 1, data: new Uint8ClampedArray([200, 100, 50, 128, 10, 20, 30, 0]) };
    gradePicture(p, LOOK_PRESETS[1].look, 1, 1);
    expect([p.data[3], p.data[7]]).toEqual([128, 0]);
  });
});

describe('looks as data', () => {
  it('come out whole and in range from anything', () => {
    const l = completeLook({
      exposure: 99,
      toon: 1,
      bloom: NaN,
      gain: [1, 2] as never,
      lift: [9, 0, -9],
      lut: '',
    });
    expect(l).toMatchObject({
      exposure: 8,
      toon: 2,
      bloom: 0,
      gain: [1, 1, 1],
      lift: [0.5, 0, -0.5],
      lut: null,
    });
    expect(Object.keys(l).sort()).toEqual(Object.keys(defaultLook()).sort());
    // the table of fields knows every field of a look
    expect([...LOOK_FIELDS.map((f) => f.key), 'preset'].sort()).toEqual(Object.keys(defaultLook()).sort());
  });

  it('mix from one to the other, shapes with the strength they belong to', () => {
    const a = completeLook({ exposure: 1 });
    const b = completeLook({ bloom: 0.4, bloom_radius: 0.2, contrast: 1.4, lut: 'x' });
    expect(mixLooks(a, b, 0)).toEqual(a);
    expect(mixLooks(a, b, 1)).toEqual(b);
    const m = mixLooks(a, b, 0.5);
    expect(m).toMatchObject({ exposure: 0.5, bloom: 0.2, bloom_radius: 0.2, lut: 'x', lut_amount: 0.5 });
    expect(m.contrast).toBeCloseTo(1.2, 9);
  });
});

describe('the finished looks', () => {
  /** A test chart: a ramp of greys, skin tones from light to dark, and strong colours. */
  const W = 120;
  const H = 60;
  const SKIN: Rgb[] = [
    [0.75, 0.48, 0.36],
    [0.42, 0.23, 0.14],
    [0.12, 0.055, 0.032],
  ];
  const COLOURS: Rgb[] = [
    [0.6, 0.04, 0.04],
    [0.05, 0.35, 0.06],
    [0.04, 0.1, 0.6],
  ];
  const chart = filmOf(W, H, (x, y) => {
    if (y < 0.34) return flat(x * x * 1.2)();
    return (y < 0.67 ? SKIN : COLOURS)[Math.min(2, Math.floor(x * 3))];
  });

  it('have names, sentences and values of their own, and amount 0 is neutral', () => {
    expect(LOOK_PRESETS.length).toBeGreaterThanOrEqual(18);
    expect(new Set(LOOK_PRESETS.map((p) => p.id)).size).toBe(LOOK_PRESETS.length);
    for (const p of LOOK_PRESETS) {
      expect(p.look).toEqual(completeLook(p.look));
      expect(p.look.preset).toBe(p.id);
      expect(isNeutralLook(p.look), p.id).toBe(p.id === 'neutral');
      expect(isNeutralLook({ ...presetLook(p, 0), toon: 0 }), p.id).toBe(true);
      expect(presetLook(p, 1), p.id).toEqual(p.look);
    }
  });

  it.each(['AGX', 'STANDARD'] as const)(
    'keep blacks, whites and skin on a chart shown through %s',
    (view) => {
      for (const { id, look } of LOOK_PRESETS) {
        const d = finishFilm(chart.slice(), W, H, look, { view, plain: true });
        // the greys climb without a flat end (vignettes aside: the middle of the ramp)
        const ramp = [0.3, 0.4, 0.5, 0.6, 0.7].map((x) => px(d, W, Math.floor(x * W), 10)[1]);
        for (let i = 1; i < ramp.length; i++)
          expect(ramp[i], `${id} grey ${i}`).toBeGreaterThan(ramp[i - 1] + 4);
        // skin stays warm unless the look has no colour or is under water, light skin lighter than dark
        const skin = [20, 60, 100].map((x) => px(d, W, x, 30));
        expect(skin[0][1], id).toBeGreaterThan(skin[2][1] + 20);
        if (look.saturation > 0 && id !== 'underwater')
          for (const [r, , b] of skin.slice(0, 2)) expect(r, `${id} skin`).toBeGreaterThan(b);
      }
    },
  );
});
