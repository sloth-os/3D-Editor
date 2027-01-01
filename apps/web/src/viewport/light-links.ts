import * as THREE from 'three';
import type { EvaluatedScene } from '@3d-editor/core';
import { patternKey, patternProgram, patternedLights } from './light-patterns';

/*
 * Lamps that light a figure alone (LightData.only, what light rigs are made of) in the WebGL renders, as
 * the film renderer has them: other objects do not get their light. three.js knows no such thing, so each
 * set of figures is a number, which a point or spot lamp carries in its `decay` (16 × number + decay) and
 * area lamps in an array of their own, and every material has the numbers of the sets its object is in.
 * Programs are only changed while the scene has such lamps.
 *
 * What lamps shine through (light-patterns.ts) goes the same way: 512 × its number in the `decay`.
 */

const STEP = 16;
/** Sets that are told apart; lamps of later ones light everything. */
const MOST = 24;
const PATTERN_STEP = 512;
/** Numbers of the area lamps, in the order three.js lists them. */
const rectLinks = { value: new Float32Array(64) };
let linking = false;

const LINK_GLSL = /* glsl */ `
uniform int lightLinks;
#if NUM_RECT_AREA_LIGHTS > 0
uniform float rectLinks[ NUM_RECT_AREA_LIGHTS ];
#endif
float litBy( float link ) {
  return link < 0.5 || ( ( lightLinks >> int( link - 0.5 ) ) & 1 ) == 1 ? 1.0 : 0.0;
}
`;

/** The fragment lighting of three.js with the links looked at; null when it no longer has these lines. */
export function linkedLights(chunk: string): string | null {
  let out = chunk;
  for (const [from, to] of [
    [
      'pointLight = pointLights[ i ];',
      'pointLight = pointLights[ i ];\npointLight.decay = mod( pointLight.decay, 16.0 );',
    ],
    [
      'getPointLightInfo( pointLight, geometryPosition, directLight );',
      'getPointLightInfo( pointLight, geometryPosition, directLight );\ndirectLight.color *= litBy( mod( floor( pointLights[ i ].decay / 16.0 ), 32.0 ) );',
    ],
    [
      'spotLight = spotLights[ i ];',
      'spotLight = spotLights[ i ];\nspotLight.decay = mod( spotLight.decay, 16.0 );',
    ],
    [
      'getSpotLightInfo( spotLight, geometryPosition, directLight );',
      'getSpotLightInfo( spotLight, geometryPosition, directLight );\ndirectLight.color *= litBy( mod( floor( spotLights[ i ].decay / 16.0 ), 32.0 ) );',
    ],
    [
      'rectAreaLight = rectAreaLights[ i ];',
      'rectAreaLight = rectAreaLights[ i ];\nrectAreaLight.color *= litBy( rectLinks[ i ] );',
    ],
  ]) {
    if (!out.includes(from)) return null;
    out = out.replace(from, to);
  }
  return out;
}

/** The falloff of a lamp that carries a number in its `decay`, when its figures are not asked for. */
function plainDecay(chunk: string): string {
  let out = chunk;
  for (const kind of ['point', 'spot'])
    out = out.replace(
      `${kind}Light = ${kind}Lights[ i ];`,
      (line) => `${line}\n${kind}Light.decay = mod( ${kind}Light.decay, 16.0 );`,
    );
  return out;
}

/** Lets a lit material look at the links and patterns of lamps, after its own `onBeforeCompile`. */
export function installLightLinks(material: THREE.Material): void {
  const links = { value: 0 };
  material.userData.lightLinks = links;
  const before = material.onBeforeCompile;
  const key = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    const patterns = patternKey() !== '';
    if (!linking && !patterns) return;
    const plain = THREE.ShaderChunk.lights_fragment_begin;
    const linked = linking ? linkedLights(plain) : plainDecay(plain);
    const chunk = linked && patterns ? patternedLights(linked) : linked;
    const at = '#include <lights_pars_begin>';
    if (!chunk || !shader.fragmentShader.includes(at)) return;
    let own = '';
    if (linking) {
      shader.uniforms.lightLinks = links;
      shader.uniforms.rectLinks = rectLinks;
      own += LINK_GLSL;
    }
    if (patterns) own += patternProgram(shader.uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace(at, `${at}\n${own}`)
      .replace('#include <lights_fragment_begin>', chunk);
  };
  material.customProgramCacheKey = () => `${key.call(material)}${linking ? '|links' : ''}${patternKey()}`;
}

/** The sets of figures the lamps of a scene are kept to, and the sets each object is in, as bits. */
export function lightLinks(ev: Pick<EvaluatedScene, 'objects' | 'byId'>): {
  /** Number of a lamp's set (1 …), 0 for none. */
  lampSet(id: string): number;
  bits(id: string): number;
  any: boolean;
} {
  const sets: ReadonlySet<string>[] = [];
  const names = new Map<string, number>();
  const lamps = new Map<string, number>();
  for (const o of ev.objects) {
    const only = o.light?.only;
    if (!only?.length || !o.visible) continue;
    const name = [...only].sort().join(' ');
    let n = names.get(name);
    if (!n) {
      if (sets.length >= MOST) continue;
      sets.push(new Set(only));
      names.set(name, (n = sets.length));
    }
    lamps.set(o.id, n);
  }
  const known = new Map<string, number>();
  const bits = (id: string, depth = 0): number => {
    const had = known.get(id);
    if (had !== undefined) return had;
    let b = 0;
    sets.forEach((s, i) => (b |= s.has(id) ? 1 << i : 0));
    const parent = ev.byId.get(id)?.data.parent;
    if (parent && depth < 64) b |= bits(parent, depth + 1);
    known.set(id, b);
    return b;
  };
  return { lampSet: (id) => lamps.get(id) ?? 0, bits: (id) => bits(id), any: sets.length > 0 };
}

/** Whether programs look at links from now on; true when that is another answer than before. */
export function setLinking(on: boolean): boolean {
  const changed = linking !== on;
  linking = on;
  return changed;
}

/** Gives a point or spot lamp the numbers of its figures and of its pattern. */
export const linkedDecay = (decay: number, set: number, pattern = 0): number =>
  decay + STEP * set + PATTERN_STEP * pattern;

/** Tells the materials the numbers of the area lamps, in the order three.js finds them in the scene. */
export function listRectLinks(scene: THREE.Object3D, set: (light: THREE.Light) => number): void {
  let i = 0;
  scene.traverseVisible((o) => {
    if (o instanceof THREE.RectAreaLight && i < rectLinks.value.length) rectLinks.value[i++] = set(o);
  });
}
