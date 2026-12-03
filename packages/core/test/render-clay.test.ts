import { describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import { defaultMaterial } from '../src/doc/defaults';
import type { MaterialData } from '../src/doc/types';
import { defaultProcedural } from '../src/material/procedural';
import { encodePNG } from '../src/render/png';
import { TextureCache, claySurface, clayWater, colourSurface, renderSceneSoftware } from '../src/render';
import { skySun } from '../src/render/sky';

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

  it('keeps each material in its own colour in the colour look, matte, water smoother and glass clear', () => {
    const red = linear('#b03a2e');
    const s = colourSurface(material({ base_color: red, roughness: 0.3, metallic: 0.8 }), textures);
    expect([s.r, s.g, s.b]).toEqual(red.slice(0, 3));
    expect([s.metallic, s.roughness]).toEqual([0, 0.85]);
    const water = colourSurface(material({ base_color: linear('#3f7fc0'), roughness: 0.1 }), textures);
    expect([water.r, water.g, water.b]).toEqual(linear('#3f7fc0').slice(0, 3));
    expect(water.roughness).toBe(0.2);
    const glass = colourSurface(
      material({ base_color: linear('#3f7fc0'), roughness: 0.05, transmission: 1 }),
      textures,
    );
    expect([glass.r, glass.g, glass.b]).toEqual([1, 1, 1]);
    // without a material: the clay's grey
    const none = colourSurface(null, textures);
    expect([none.r, none.g, none.b]).toEqual([0.5, 0.5, 0.5]);
  });

  it("reads a textured material in the colour look by its texture's mean colour, a procedural one by its ramp's middle", () => {
    const doc = SceneDoc.create({ empty: true });
    // a 2×2 image: two white pixels and two black ones (sRGB), the mean linear colour half grey
    const png = encodePNG({
      width: 2,
      height: 2,
      data: new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]),
    });
    const image = doc.addImage({ name: 'bark', mime: 'image/png', width: 2, height: 2, data: png });
    const cache = new TextureCache(doc);
    const slot = { image, scale: [1, 1] as [number, number], offset: [0, 0] as [number, number] };
    const tinted = colourSurface(
      material({ base_color: [0.8, 0.4, 0.2, 1], textures: { base_color: slot } }),
      cache,
    );
    expect([tinted.r, tinted.g, tinted.b].map((v) => +v.toFixed(3))).toEqual([0.4, 0.2, 0.1]);
    // a brick wall's procedural ramp: its middle colour
    const brick = {
      image: '',
      scale: [1, 1] as [number, number],
      offset: [0, 0] as [number, number],
      procedural: defaultProcedural('BRICK', { color_a: [0.2, 0.1, 0.05, 1], color_b: [0.4, 0.3, 0.15, 1] }),
    };
    const wall = colourSurface(
      material({ base_color: [1, 1, 1, 1], textures: { base_color: brick } }),
      cache,
    );
    expect([wall.r, wall.g, wall.b].map((v) => +v.toFixed(3))).toEqual([0.3, 0.2, 0.1]);
  });

  it('draws the sky without its sun disc in a previz look, looking straight at the sun', () => {
    const doc = SceneDoc.create({ empty: true });
    doc.updateWorld({
      environment: 'SKY',
      sun_elevation: (20 * Math.PI) / 180,
      show_environment_background: true,
    });
    const d = skySun(doc.getWorld()).direction;
    const view = {
      position: [0, 0, 1.5] as [number, number, number],
      target: [d[0] * 10, d[1] * 10, 1.5 + d[2] * 10] as [number, number, number],
      fovY: 0.5,
    };
    const brightest = (look: 'material' | 'colour' | 'clay') => {
      const img = renderSceneSoftware(doc, { width: 64, height: 36, view, look } as never);
      let max = 0;
      for (let i = 0; i < img.data.length; i += 4)
        max = Math.max(max, img.data[i]! + img.data[i + 1]! + img.data[i + 2]!);
      return max;
    };
    // the material look shows the disc as a blazing white spot; the previz looks only the sky's glow
    expect(brightest('material')).toBeGreaterThan(740);
    expect(brightest('colour')).toBeLessThan(brightest('material') - 60);
    expect(brightest('clay')).toBeLessThan(brightest('material') - 60);
  });
});
