import * as THREE from 'three';
import { PLAIN_SNOW, PLAIN_SNOW_ROUGH, groundSeenIn, type GroundState } from '@3d-editor/core';

/*
 * Wet ground and snow (WorldSettings.ground) in the viewport's Rendered shading: the simple form of the core
 * (render/plain-ground.ts) in GLSL. The viewport does not know what stands under a roof, so everything that looks up
 * is snowed in there; the pictures of the film leave it dry (docs/film-sets.md, "Weather").
 * Programs are only changed while a scene has such ground.
 */

const weather = { value: new THREE.Vector3() };
let shown = false;

/** wetPlainly of the core: the colour, and the surface `s` (roughness, metalness). */
export const GROUND_GLSL = /* glsl */ `
uniform vec3 groundWeather;
float groundSoft( float a, float b, float x ) {
  float t = clamp( ( x - a ) / ( b - a ), 0.0, 1.0 );
  return t * t * ( 3.0 - 2.0 * t );
}
float groundLies( vec3 g, float nz ) {
  float from = 0.9 - 0.52 * g.z;
  return groundSoft( 0.0, 0.5, g.z ) * groundSoft( from, from + 0.13, nz );
}
vec3 groundBase( vec3 base, vec2 s, vec3 g, float nz ) {
  float wet = g.x * ( nz > 0.5 ? 1.0 : 0.75 );
  float drinks = ( 1.0 - s.y ) * groundSoft( 0.28, 0.72, s.x ) * wet;
  return mix( base * ( 1.0 - 0.58 * drinks ), vec3( ${PLAIN_SNOW.join(', ')} ), groundLies( g, nz ) );
}
vec2 groundSurface( vec2 s, vec3 g, float nz ) {
  float wet = g.x * ( nz > 0.5 ? 1.0 : 0.75 );
  float level = g.y * groundSoft( 0.97, 0.995, nz );
  float smoothed = ( 0.1 + 0.14 * s.x ) * ( 1.0 - 0.6 * level );
  float rough = smoothed < s.x ? mix( s.x, smoothed, max( wet, level ) ) : s.x;
  return mix( vec2( rough, s.y ), vec2( ${PLAIN_SNOW_ROUGH}, 0.0 ), groundLies( g, nz ) );
}
`;

const AT = '#include <clearcoat_normal_fragment_maps>';

/** Lets a lit material get wet and be snowed in, after its own `onBeforeCompile`. */
export function installGround(material: THREE.Material): void {
  const before = material.onBeforeCompile;
  const key = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    if (!shown || !shader.fragmentShader.includes(AT)) return;
    shader.uniforms.groundWeather = weather;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_GLSL}`)
      .replace(
        AT,
        `${AT}
#ifndef USE_TRANSMISSION
{
  vec2 surface = vec2( roughnessFactor, metalnessFactor );
  float up = inverseTransformDirection( normal, viewMatrix ).z;
  diffuseColor.rgb = groundBase( diffuseColor.rgb, surface, groundWeather, up );
  surface = groundSurface( surface, groundWeather, up );
  roughnessFactor = surface.x;
  metalnessFactor = surface.y;
}
#endif`,
      );
  };
  material.customProgramCacheKey = () => `${key.call(material)}${shown ? '|ground' : ''}`;
}

/** Takes the ground of a scene for its next picture; true when the programs have to be made again. */
export function showGround(ground: GroundState | null | undefined): boolean {
  const on = groundSeenIn(ground);
  if (on) weather.value.set(ground.wet, ground.puddles, ground.snow);
  const changed = on !== shown;
  shown = on;
  return changed;
}
