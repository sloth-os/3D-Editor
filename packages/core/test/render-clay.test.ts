import { describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import { defaultMaterial } from '../src/doc/defaults';
import type { MaterialData } from '../src/doc/types';
import { TextureCache, claySurface, clayWater } from '../src/render';

/*
 * The clay look (render/index.ts claySurface): every material a uniform matte light grey, glass clear,
 * and water (smooth, blue, not metal or glass) a darker, smoother grey, so a stream reads in the grey
 * world of a previz.
 */

const material = (o: Partial<MaterialData>): MaterialData => ({ ...defaultMaterial('m', 'M'), ...o });
/** sRGB hex to the linear colour a material keeps. */
const linear = (hex: string): [number, number, number, number] => {
  const n = Number.parseInt(hex.slice(1), 16);
  const c = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return [c(((n >> 16) & 255) / 255), c(((n >> 8) & 255) / 255), c((n & 255) / 255), 1];
};

describe('the clay look', () => {
  const textures = new TextureCache(SceneDoc.create({ empty: true }));

  it('shows water darker and smoother than the rest, glass clear, and everything else one grey', () => {
    // the desk's water landmark (#3f7fc0, 0.1) and the store's lake (#2f6fa3, 0.1)
    for (const hex of ['#3f7fc0', '#2f6fa3']) {
      const m = material({ base_color: linear(hex), roughness: 0.1 });
      expect(clayWater(m), hex).toBe(true);
      const s = claySurface(m, textures);
      expect([s.r, s.g, s.b]).toEqual([0.16, 0.16, 0.16]);
      expect(s.roughness).toBe(0.2);
    }
    // a red wall, a matte blue coat, blue metal: the clay's grey
    for (const m of [
      material({ base_color: linear('#b03a2e'), roughness: 0.9 }),
      material({ base_color: linear('#3f7fc0'), roughness: 0.7 }),
      material({ base_color: linear('#3f7fc0'), roughness: 0.1, metallic: 1 }),
    ]) {
      expect(clayWater(m)).toBe(false);
      const s = claySurface(m, textures);
      expect([s.r, s.g, s.b, s.roughness]).toEqual([0.5, 0.5, 0.5, 0.85]);
    }
    const glass = claySurface(
      material({ base_color: linear('#3f7fc0'), roughness: 0.05, transmission: 1 }),
      textures,
    );
    expect([glass.r, glass.g, glass.b]).toEqual([1, 1, 1]);
  });
});
