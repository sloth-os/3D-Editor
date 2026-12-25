import { slotMapping, type MaterialMapChannel, type TextureSlot } from '@3d-editor/core';
import type { ShaderSource } from './procedural-glsl';

/*
 * Image slots three.js cannot lay on a surface by itself: projected by BOX, turned, or counting only in
 * part. The shader reads them as the CPU rasterizer does (core render/textures.ts), so that the browser
 * shows the pictures where the finished film has them.
 */

/** An image as the shader reads it: once per fragment for all channels it drives. */
export interface SlotRead {
  image: string;
  srgb: boolean;
  /** Image coordinates = (x·u + y·v + z, …): the rows of the slot's mapping. */
  rowU: [number, number, number];
  rowV: [number, number, number];
  /** Cosine and sine of the slot's rotation, BOX blend (−1: by the UV map). */
  turn: [number, number, number];
  uses: { channel: MaterialMapChannel; strength: number }[];
}

/** Whether three.js's own maps would show the slot in another place or strength than the film. */
export function needsSlotShader(slot: TextureSlot | null | undefined, channel: MaterialMapChannel): boolean {
  if (!slot || slot.procedural || !slot.image) return false;
  const m = slotMapping(slot, channel);
  // (normal and occlusion maps have strengths of their own in three.js)
  return m.box || m.sin !== 0 || m.cos !== 1 || (m.strength !== 1 && !/^(normal|occlusion)$/.test(channel));
}

/** The images of slots, those laid alike read once. */
export function slotReads(slots: readonly { channel: MaterialMapChannel; slot: TextureSlot }[]): SlotRead[] {
  const out = new Map<string, SlotRead>();
  for (const { channel, slot } of slots) {
    const m = slotMapping(slot, channel);
    const srgb = channel === 'base_color' || channel === 'emission';
    const read: SlotRead = {
      image: slot.image,
      srgb,
      rowU: [m.a, m.b, m.ox],
      rowV: [m.c, m.d, m.oy],
      turn: [m.cos, m.sin, m.box ? m.blend : -1],
      uses: [],
    };
    const key = JSON.stringify(read);
    if (!out.has(key)) out.set(key, read);
    out.get(key)!.uses.push({ channel, strength: m.strength });
  }
  return [...out.values()];
}

/** Which program the reads need: what drives what; the numbers are uniforms. */
export const slotProgramKey = (reads: readonly SlotRead[]): string =>
  `slots:${reads.map((r) => r.uses.map((u) => u.channel).join('+')).join('|')}`;

/** Functions of the fragment shader; `boxShares` and the sides as in core render/textures.ts. */
export const SLOT_GLSL_LIB = /* glsl */ `
vec3 slotShares(const in vec3 n, const in float blend) {
  vec3 a = abs(n);
  float m = max(a.x, max(a.y, a.z));
  if (m <= 0.0) return vec3(0.0, 0.0, 1.0);
  vec3 s = max(a - m * (1.0 - max(0.001, blend)), 0.0);
  return s / (s.x + s.y + s.z);
}
vec2 slotSide(const in vec3 p, const in vec3 n, const in int side) {
  if (side == 0) return vec2(n.x < 0.0 ? -p.y : p.y, p.z);
  if (side == 1) return vec2(n.y < 0.0 ? p.x : -p.x, p.z);
  return vec2(n.z < 0.0 ? -p.x : p.x, p.y);
}
vec2 slotPlace(const in vec2 c, const in vec3 rowU, const in vec3 rowV) {
  return vec2(dot(vec3(c, 1.0), rowU), dot(vec3(c, 1.0), rowV));
}
vec2 slotStep(const in vec2 c, const in vec3 rowU, const in vec3 rowV) {
  return vec2(dot(c, rowU.xy), dot(c, rowV.xy));
}
vec3 slotBent(const in vec3 texel, const in vec2 turn, const in vec2 cdx, const in vec2 cdy, const in vec3 pdx, const in vec3 pdy, const in vec3 n) {
  float det = cdx.x * cdy.y - cdy.x * cdx.y;
  if (abs(det) < 1e-24) return n;
  float way = det < 0.0 ? -1.0 : 1.0;
  vec3 t = (pdx * cdy.y - pdy * cdx.y) * way;
  vec3 b = (pdy * cdx.x - pdx * cdy.x) * way;
  t -= n * dot(t, n);
  float l = length(t);
  if (l <= 0.0) return n;
  t /= l;
  vec3 square = cross(n, t);
  if (dot(square, b) < 0.0) square = -square;
  vec3 m = texel * 2.0 - 1.0;
  float u = turn.x * m.x - turn.y * m.y;
  float v = turn.y * m.x + turn.x * m.y;
  return normalize(t * u + square * v + n * m.z);
}
`;

function insertAfter(src: string, anchor: string, code: string): string {
  if (!src.includes(anchor)) throw new Error(`slot shader: anchor ${anchor} not found`);
  return src.replace(anchor, `${anchor}\n${code}`);
}

/** The lookups of read `i`: colour into slotC<i>, or the bent normal. */
function lookup(i: number, bend: boolean): string {
  const t = `slotMap${i}`;
  const rows = `slotU${i}, slotV${i}`;
  const one = (c: string, dx: string, dy: string) =>
    bend
      ? `slotBent(textureGrad(${t}, slotPlace(${c}, ${rows}), slotStep(${dx}, ${rows}), slotStep(${dy}, ${rows})).xyz, slotTurn${i}.xy, ${dx}, ${dy}, slotPdx, slotPdy, normal)`
      : `textureGrad(${t}, slotPlace(${c}, ${rows}), slotStep(${dx}, ${rows}), slotStep(${dy}, ${rows}))`;
  const type = bend ? 'vec3' : 'vec4';
  const name = bend ? 'slotN' : `slotC${i}`;
  return `${type} ${name} = ${type}(0.0);
if (slotTurn${i}.z < 0.0) {
  ${name} = ${one('vSlotUv', 'slotUvDx', 'slotUvDy')};
} else {
  vec3 slotW = slotShares(vSlotNormal, slotTurn${i}.z);
  ${[0, 1, 2]
    .map((k) => {
      const side = (v: string) => `slotSide(${v}, vSlotNormal, ${k})`;
      return `if (slotW[${k}] > 0.0) ${name} += slotW[${k}] * ${one(side('vSlotPlace'), side('slotDx'), side('slotDy'))};`;
    })
    .join('\n  ')}
}`;
}

/**
 * Injects the reads into a MeshStandard/MeshPhysical shader. Uniforms of read i: `slotMap<i>`, `slotU<i>`,
 * `slotV<i>`, `slotTurn<i>`; of a channel its strength `slotStrength_<channel>`; `slotScale`: what the
 * undeformed positions are multiplied by (core `boxProjectionScale`); `slotOrco`/`slotOrcoWidth`: the
 * texture of undeformed positions and normals (materials.ts `orcoTexture`; width 0: the geometry is
 * undeformed).
 */
export function injectSlotShader(shader: ShaderSource, reads: readonly SlotRead[]): void {
  const varyings = 'varying vec3 vSlotPlace;\nvarying vec3 vSlotNormal;\nvarying vec2 vSlotUv;';
  shader.vertexShader = insertAfter(
    shader.vertexShader,
    '#include <common>',
    `${varyings}
uniform highp sampler2D slotOrco;
uniform int slotOrcoWidth;
uniform vec3 slotScale;
vec3 slotUnpack(const in float packed) {
  float x = floor(packed / 4096.0);
  vec2 e = vec2(x, packed - x * 4096.0) / 2047.5 - 1.0;
  vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) {
    float nx = (1.0 - abs(e.y)) * (e.x < 0.0 ? -1.0 : 1.0);
    n.y = (1.0 - abs(e.x)) * (e.y < 0.0 ? -1.0 : 1.0);
    n.x = nx;
  }
  return normalize(n);
}`,
  );
  shader.vertexShader = insertAfter(
    shader.vertexShader,
    '#include <begin_vertex>',
    `vec4 slotRest = slotOrcoWidth > 0 ? texelFetch(slotOrco, ivec2(gl_VertexID % slotOrcoWidth, gl_VertexID / slotOrcoWidth), 0) : vec4(position, 0.0);
vSlotPlace = slotRest.xyz * slotScale;
vSlotNormal = (slotOrcoWidth > 0 ? slotUnpack(slotRest.w) : normal) * vec3(slotScale.x < 0.0 ? -1.0 : 1.0, slotScale.y < 0.0 ? -1.0 : 1.0, slotScale.z < 0.0 ? -1.0 : 1.0);
vSlotUv = uv;`,
  );
  const channels = reads.flatMap((r, i) => r.uses.map((u) => ({ channel: u.channel, i })));
  const uniforms = [
    ...reads.map(
      (_, i) =>
        `uniform sampler2D slotMap${i};\nuniform vec3 slotU${i};\nuniform vec3 slotV${i};\nuniform vec3 slotTurn${i};`,
    ),
    ...channels.map((c) => `uniform float slotStrength_${c.channel};`),
  ].join('\n');
  let fs = insertAfter(
    shader.fragmentShader,
    '#include <common>',
    `${varyings}\n${uniforms}\n${SLOT_GLSL_LIB}`,
  );
  // derivatives and pictures first, the first place they are needed at
  const colours = reads.flatMap((r, i) => (r.uses.some((u) => u.channel !== 'normal') ? [i] : []));
  const at = (channel: MaterialMapChannel) => channels.find((c) => c.channel === channel)?.i;
  const part = (channel: MaterialMapChannel, what: string) =>
    `(1.0 + (${what} - 1.0) * slotStrength_${channel})`;
  const base = at('base_color');
  const first = [
    'vec3 slotDx = dFdx(vSlotPlace);\nvec3 slotDy = dFdy(vSlotPlace);',
    'vec2 slotUvDx = dFdx(vSlotUv);\nvec2 slotUvDy = dFdy(vSlotUv);',
    ...colours.map((i) => lookup(i, false)),
    ...(base === undefined ? [] : [`diffuseColor *= ${part('base_color', `slotC${base}`)};`]),
  ];
  fs = insertAfter(fs, '#include <map_fragment>', first.join('\n'));
  for (const [channel, anchor, code] of [
    ['alpha', 'alphamap', (i: number) => `diffuseColor.a *= ${part('alpha', `slotC${i}.g`)};`],
    ['roughness', 'roughnessmap', (i: number) => `roughnessFactor *= ${part('roughness', `slotC${i}.g`)};`],
    ['metallic', 'metalnessmap', (i: number) => `metalnessFactor *= ${part('metallic', `slotC${i}.b`)};`],
    [
      'emission',
      'emissivemap',
      (i: number) => `totalEmissiveRadiance *= ${part('emission', `slotC${i}.rgb`)};`,
    ],
    [
      'occlusion',
      'aomap',
      (i: number) => `{
  float slotOpen = ${part('occlusion', `slotC${i}.r`)};
  reflectedLight.indirectDiffuse *= slotOpen;
  reflectedLight.indirectSpecular *= slotOpen;
}`,
    ],
    [
      'normal',
      'normal_fragment_maps',
      (i: number) => `{
  vec3 slotPdx = dFdx(-vViewPosition);
  vec3 slotPdy = dFdy(-vViewPosition);
  ${lookup(i, true)}
  normal = normalize(mix(normal, normalize(slotN), slotStrength_normal));
}`,
    ],
  ] as const) {
    const i = at(channel);
    if (i === undefined) continue;
    fs = insertAfter(fs, `#include <${anchor}${channel === 'normal' ? '' : '_fragment'}>`, code(i));
  }
  shader.fragmentShader = fs;
}
