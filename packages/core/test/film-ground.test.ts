import { afterAll, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createCube,
  createPlane,
  estimateRenderBufferBytes,
  releaseRenderBuffers,
  renderSceneSoftware,
  wetPlainly,
  type GroundState,
  type MaterialData,
  type SoftwareRenderOptions,
} from '../src';

/*
 * Wet ground, puddles and snow in pictures of a film (render/film-ground.ts), and their simple form in the path tracer
 * (render/plain-ground.ts): a yard with a roof on one side and a wall.
 */

afterAll(() => releaseRenderBuffers());

const [W, H] = [96, 54];

function yard(ground?: Partial<GroundState>): SceneDoc {
  const doc = SceneDoc.create({ empty: true });
  const add = (
    name: string,
    data: string,
    location: [number, number, number],
    scale: number[],
    look: object,
  ) =>
    doc.addObject({
      type: 'MESH',
      name,
      data,
      location,
      scale: scale as [number, number, number],
      material_slots: [doc.addMaterial({ name, roughness: 0.9, ...look } as Partial<MaterialData>)],
    });
  const cube = doc.addMesh('Cube', createCube({ size: 1 }));
  add('Yard', doc.addMesh('Yard', createPlane({ size: 30 })), [0, 0, 0], [1, 1, 1], {
    base_color: [0.4, 0.35, 0.28, 1],
  });
  add('Roof', cube, [-5, 0, 4], [6, 8, 0.2], { base_color: [0.5, 0.1, 0.1, 1] });
  doc.updateWorld({ environment: 'SKY', sun_elevation: 1.2, ...(ground && { ground: g(ground) }) });
  return doc;
}
const g = (x: Partial<GroundState>): GroundState => ({ wet: 0, puddles: 0, snow: 0, ...x });

const picture = (doc: SceneDoc, more: Partial<SoftwareRenderOptions> = {}) =>
  renderSceneSoftware(doc, {
    ...{ width: W, height: H, samples: 1, engine: 'RASTER', filmLight: 'standard', msaa: true },
    view: { position: [0, -14, 3], target: [0, 0, 0.5], up: [0, 0, 1], fovY: 0.7 },
    ...more,
  }).data;

/** Mean of a patch about a place given in shares of the picture. */
function shade(data: Uint8ClampedArray, x: number, y: number, r = 3): number[] {
  const out = [0, 0, 0];
  let n = 0;
  for (let j = Math.round(y * H) - r; j <= Math.round(y * H) + r; j++)
    for (let i = Math.round(x * W) - r; i <= Math.round(x * W) + r; i++, n++)
      for (let c = 0; c < 3; c++) out[c] += data[(j * W + i) * 4 + c];
  return out.map((v) => v / n);
}
/** Open ground to the right, and dry ground under the middle of the roof. */
const OPEN = [0.8, 0.8] as const;
const UNDER = [0.3, 0.56] as const;

describe('wet ground and snow in a film picture', () => {
  it('leaves every picture as it is without them, and plain pictures also with them', () => {
    expect(picture(yard({}))).toEqual(picture(yard()));
    const plain = { filmLight: undefined };
    expect(picture(yard({ wet: 1, snow: 1 }), plain)).toEqual(picture(yard(), plain));
  });

  it('darkens what stands under the sky, and not what stands under a roof', () => {
    const dry = picture(yard());
    const wet = picture(yard({ wet: 1 }));
    expect(shade(wet, ...OPEN)[0]).toBeLessThan(shade(dry, ...OPEN)[0] * 0.9);
    const [a, b] = [shade(wet, ...UNDER, 1), shade(dry, ...UNDER, 1)];
    for (let c = 0; c < 3; c++) expect(Math.abs(a[c] - b[c])).toBeLessThan(6);
  });

  it('lays snow on what looks up: white in the open, nothing under the roof', () => {
    const dry = picture(yard());
    const snow = picture(yard({ snow: 1 }));
    const [r, , b] = shade(snow, ...OPEN);
    expect(r).toBeGreaterThan(shade(dry, ...OPEN)[0] + 25);
    expect(b).toBeGreaterThan(r - 6);
    expect(Math.abs(shade(snow, ...UNDER, 1)[0] - shade(dry, ...UNDER, 1)[0])).toBeLessThan(14);
  });

  it('puts puddles on level ground in part, the same in every picture', () => {
    const wet = picture(yard({ wet: 1 }));
    const puddles = picture(yard({ wet: 1, puddles: 0.8 }));
    expect(picture(yard({ wet: 1, puddles: 0.8 }))).toEqual(puddles);
    let other = 0;
    let all = 0;
    for (let y = Math.round(0.7 * H); y < H; y++)
      for (let x = Math.round(0.5 * W); x < W; x++, all++) {
        const i = (y * W + x) * 4;
        if (Math.abs(wet[i + 2] - puddles[i + 2]) > 10) other++;
      }
    expect(other / all).toBeGreaterThan(0.05);
    expect(other / all).toBeLessThan(0.9);
  });

  it('counts its maps in what a picture takes', () => {
    const size = { width: W, height: H, filmLight: 'standard' as const };
    const [dry, wet] = [yard(), yard({ wet: 1 })].map((d) => estimateRenderBufferBytes(size, d));
    expect(wet - dry).toBeGreaterThan(30e6);
    expect(estimateRenderBufferBytes({ width: W, height: H }, yard({ wet: 1 }))).toBe(
      estimateRenderBufferBytes({ width: W, height: H }, yard()),
    );
  });
});

describe('the simple form', () => {
  const surface = () => ({ baseR: 0.4, baseG: 0.35, baseB: 0.28, roughness: 0.9, metallic: 0 });

  it('darkens and smooths, whitens what looks up, and leaves what is covered', () => {
    const s = surface();
    wetPlainly(s, g({ wet: 1 }), 1, 1);
    expect(s.baseR).toBeCloseTo(0.4 * 0.42, 5);
    expect(s.roughness).toBeLessThan(0.3);
    const wall = surface();
    wetPlainly(wall, g({ snow: 1 }), 0, 1);
    expect(wall).toEqual(surface());
    const top = surface();
    wetPlainly(top, g({ snow: 1 }), 1, 1);
    expect(top.baseR).toBeCloseTo(0.83, 5);
    const under = surface();
    wetPlainly(under, g({ wet: 1, puddles: 1, snow: 1 }), 1, 0);
    expect(under).toEqual(surface());
  });

  it('is what the path tracer draws, dry under the roof', () => {
    const traced = (d: SceneDoc) => picture(d, { engine: 'PATHTRACER', samples: 16, filmLight: undefined });
    const [dry, snow] = [traced(yard()), traced(yard({ snow: 1 }))];
    expect(shade(snow, ...OPEN)[2]).toBeGreaterThan(shade(dry, ...OPEN)[2] + 40);
    expect(traced(yard({}))).toEqual(dry);
  });
});
