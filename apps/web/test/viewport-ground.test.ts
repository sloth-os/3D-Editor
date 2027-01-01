import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { wetPlainly, type GroundState } from '@3d-editor/core';
import { GROUND_GLSL, installGround, showGround } from '../src/viewport/ground';
import { glslProgram } from './glsl';

/* Wet ground and snow as the browser draws them: the numbers of the core, and programs only with such ground. */

const ground = (g: Partial<GroundState>): GroundState => ({ wet: 0, puddles: 0, snow: 0, ...g });
const SHADER = {
  vertexShader: '',
  fragmentShader: '#include <common>\n#include <clearcoat_normal_fragment_maps>',
};

function compiled(material: THREE.Material): string {
  const shader = { ...SHADER, uniforms: {} };
  material.onBeforeCompile(shader as never, null as never);
  return shader.fragmentShader;
}

describe('the ground in the viewport', () => {
  it('has the colours and the shine of the core', () => {
    const glsl = glslProgram(GROUND_GLSL.replace(/uniform[^;]*;/, ''));
    for (const g of [ground({ wet: 1 }), ground({ wet: 0.6, puddles: 0.9 }), ground({ wet: 0.3, snow: 0.7 })])
      for (const nz of [-0.5, 0, 0.55, 0.8, 1])
        for (const [rough, metal] of [
          [0.9, 0],
          [0.5, 0],
          [0.05, 0],
          [0.4, 1],
        ]) {
          const s = { baseR: 0.6, baseG: 0.4, baseB: 0.2, roughness: rough, metallic: metal };
          wetPlainly(s, g, nz, 1);
          const w = [g.wet, g.puddles, g.snow];
          const base = glsl('groundBase', [0.6, 0.4, 0.2], [rough, metal], w, nz) as number[];
          const surface = glsl('groundSurface', [rough, metal], w, nz) as number[];
          [s.baseR, s.baseG, s.baseB].forEach((v, i) => expect(base[i]).toBeCloseTo(v, 6));
          expect(surface[0]).toBeCloseTo(s.roughness, 6);
          expect(surface[1]).toBeCloseTo(s.metallic, 6);
        }
  });

  it('changes programs only while a scene has such ground', () => {
    const m = new THREE.MeshPhysicalMaterial();
    installGround(m);
    showGround(null);
    const plainKey = m.customProgramCacheKey();
    expect(compiled(m)).toBe(SHADER.fragmentShader);
    expect(showGround(ground({}))).toBe(false);
    expect(showGround(ground({ wet: 0.5 }))).toBe(true);
    expect(showGround(ground({ wet: 0.7 }))).toBe(false);
    expect(compiled(m)).toContain('groundSurface( surface, groundWeather, up )');
    expect(m.customProgramCacheKey()).not.toBe(plainKey);
    expect(showGround(null)).toBe(true);
  });
});
