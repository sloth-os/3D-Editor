import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import {
  HALATION_COLOR,
  planFinish,
  type FinishPlan,
  type LookLut,
  type LookSettings,
  type SceneDoc,
  completeLook,
  displayOptions,
  finalLook,
  lookLut,
} from '@3d-editor/core';
import type { FilmFinish, ShownLook } from './film-hook';
import { VIEW_TRANSFORM_SHADER, viewTransformUniforms } from './view-transform';

/*
 * The finish of a film picture (core look/finish.ts) as an output pass of the viewport: exposure and white
 * balance, glow (bloom, halation, diffusion), vignette, the view transform and the grade with its look-up
 * table, planned by the core for the size of the camera's frame and computed with the same numbers.
 * Lens fringes and distortion, sharpening and grain are left to the pictures of the film
 * (docs/film-interface.md, "What the viewport shows of the film"). Tests run these functions on the CPU and
 * compare them with the core's (apps/web/test/film-finish.test.ts).
 */

const glow3 = HALATION_COLOR.map((c) => c.toFixed(4)).join(', ');
const RED_SUM = HALATION_COLOR.reduce((a, b) => a + b, 0).toFixed(4);

/** Light of the picture before its glow, and what of it glows. */
export const FINISH_LIGHT_GLSL = /* glsl */ `
uniform float exposure;
uniform mat3 balance;
uniform float threshold;
uniform float knee;
uniform float cap;

vec3 lookLight(vec3 c) {
  vec3 l = c * exposure;
  vec3 m = vec3(
    balance[0][0] * l.r + balance[1][0] * l.g + balance[2][0] * l.b,
    balance[0][1] * l.r + balance[1][1] * l.g + balance[2][1] * l.b,
    balance[0][2] * l.r + balance[1][2] * l.g + balance[2][2] * l.b
  );
  return clamp(m, vec3(0.0), vec3(1000000.0));
}

float brightShare(float peak) {
  float over = peak - threshold + knee;
  if (!(over > 0.0) || !(peak > 0.0)) return 0.0;
  float excess = over < 2.0 * knee ? (over * over) / (4.0 * knee) : peak - threshold;
  return (excess * cap) / ((cap + excess) * peak);
}
`;

/** The grade in display values, after the view transform. */
export const FINISH_GRADE_GLSL = /* glsl */ `
uniform sampler2D gradeCurve;
uniform bool curved;
uniform float saturation;
uniform float vibrance;
uniform vec3 shadowShift;
uniform vec3 highlightShift;
uniform float fade;
uniform sampler2D lutImage;
uniform int lutSize;
uniform float lutAmount;

float curveOf(float v, int channel) {
  float t = clamp(v, 0.0, 1.0) * 1024.0;
  int i = int(floor(t));
  vec4 a = texelFetch(gradeCurve, ivec2(i, 0), 0);
  vec4 b = texelFetch(gradeCurve, ivec2(i + 1, 0), 0);
  float f = t - float(i);
  if (channel == 0) return mix(a.r, b.r, f);
  if (channel == 1) return mix(a.g, b.g, f);
  return mix(a.b, b.b, f);
}

float lumaOf(vec3 c) { return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; }

vec3 coloured(vec3 c) {
  float hi = max(c.r, max(c.g, c.b));
  float lo = min(c.r, min(c.g, c.b));
  if (!(hi > lo)) return c;
  float l = lumaOf(c);
  float s = saturation;
  if (vibrance != 0.0) {
    float pale = lo / hi;
    float w = pale * sqrt(pale);
    if (c.r > c.g && c.g > c.b) {
      float hue = ((c.g - c.b) / (c.r - c.b) - 0.42) / 0.42;
      if (hue < 1.0 && hue > -1.0) w *= 1.0 - 0.6 * (1.0 - hue * hue);
    }
    s *= 1.0 + vibrance * w;
  }
  if (s > 1.0) {
    float up = (1.0 - l) / (hi - l);
    float down = l / (l - lo);
    float room = min(up, down) - 1.0;
    float more = s - 1.0;
    s = room > 0.0 ? 1.0 + (more * room) / sqrt(more * more + room * room) : 1.0;
  }
  return vec3(l) + (c - vec3(l)) * s;
}

vec3 lutAt(int i, int j, int k) {
  return texelFetch(lutImage, ivec2(k * lutSize + i, j), 0).rgb;
}

vec3 lookedUp(vec3 c) {
  float m = float(lutSize - 1);
  vec3 p = c * m;
  vec3 q = min(floor(p), vec3(m - 1.0));
  vec3 f = p - q;
  int i = int(q.r);
  int j = int(q.g);
  int k = int(q.b);
  // tetrahedral, as the core does it: the cell is cut along its grey diagonal
  // corner, along the largest part, along all but the smallest, far corner
  int ax = 0;
  int ay = 0;
  int az = 0;
  if (f.r >= f.g && f.r >= f.b) ax = 1;
  else if (f.g >= f.b) ay = 1;
  else az = 1;
  int bx = 1;
  int by = 1;
  int bz = 1;
  if (f.b <= f.r && f.b <= f.g) bz = 0;
  else if (f.g <= f.r) by = 0;
  else bx = 0;
  float hi = max(f.r, max(f.g, f.b));
  float lo = min(f.r, min(f.g, f.b));
  float mid = f.r + f.g + f.b - hi - lo;
  return lutAt(i, j, k) * (1.0 - hi) + lutAt(i + ax, j + ay, k + az) * (hi - mid)
    + lutAt(i + bx, j + by, k + bz) * (mid - lo) + lutAt(i + 1, j + 1, k + 1) * lo;
}

vec3 lookGrade(vec3 v) {
  vec3 c = v;
  if (curved) c = vec3(curveOf(c.r, 0), curveOf(c.g, 1), curveOf(c.b, 2));
  if (saturation != 1.0 || vibrance != 0.0) c = coloured(c);
  float l = lumaOf(c);
  c += shadowShift * ((1.0 - l) * (1.0 - l) * l) / (l + 0.06) + highlightShift * l * l;
  vec3 q = vec3(1.0) - c;
  c = clamp(c + q * q * q * fade, vec3(0.0), vec3(1.0));
  if (lutSize > 1) c = mix(c, lookedUp(c), lutAmount);
  return c;
}
`;

/** The factor of the vignette at a point of the frame: `d` is half its diagonals from the middle. */
export const FINISH_VIGNETTE_GLSL = /* glsl */ `
uniform float vignette;
uniform float vignetteStart;

float vignetteAt(float d) {
  if (!(vignette > 0.0)) return 1.0;
  float t = clamp((min(d, 1.0) - vignetteStart) / (1.0 - vignetteStart), 0.0, 1.0);
  return exp2(-3.0 * vignette * t * t * (3.0 - 2.0 * t));
}
`;

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const SAFE = /* glsl */ `
vec3 safe(vec3 c) {
  return vec3(
    isnan(c.r) || isinf(c.r) ? 0.0 : max(c.r, 0.0),
    isnan(c.g) || isinf(c.g) ? 0.0 : max(c.g, 0.0),
    isnan(c.b) || isinf(c.b) ? 0.0 : max(c.b, 0.0)
  );
}
`;

/** What glows (`bright`), or all light held under the cap (the diffusion's veil). */
const EXTRACT = /* glsl */ `
uniform sampler2D tDiffuse;
uniform bool veil;
varying vec2 vUv;
${SAFE}${FINISH_LIGHT_GLSL}
void main() {
  vec3 c = lookLight(safe(texture2D(tDiffuse, vUv).rgb));
  float peak = max(c.r, max(c.g, c.b));
  gl_FragColor = vec4(c * (veil ? cap / (cap + peak) : brightShare(peak)), 1.0);
}`;

/** Half the size: the binomial 1 5 10 10 5 1 both ways, two taps read at once by the texture's filter. */
const HALVE = /* glsl */ `
uniform sampler2D source;
uniform vec2 texel;
void main() {
  vec2 at = floor(gl_FragCoord.xy) * 2.0 + 1.0;
  vec3 sum = vec3(0.0);
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      // 1 and 5 lie at 2 and 1 texels: together at 1 + 1/6 beyond the edge of the middle pair
      vec2 o = vec2(float(x), float(y)) * 1.6666667;
      float w = (x == 0 ? 0.625 : 0.1875) * (y == 0 ? 0.625 : 0.1875);
      sum += texture2D(source, (at + o) * texel).rgb * w;
    }
  gl_FragColor = vec4(sum, 1.0);
}`;

/** A level with its weight, and the sum of the smaller ones enlarged onto it (rgb; the halation in a). */
const ADD_UP = /* glsl */ `
uniform sampler2D level;
uniform sampler2D below;
uniform vec2 belowTexel;
uniform float weight;
uniform float redWeight;
uniform bool last;

vec4 enlarged(sampler2D t, vec2 texel, vec2 pixel) {
  // the tent 1 5 7 3 / 16 of an even target, turned round for an odd one
  vec2 odd = mod(pixel, 2.0);
  vec2 base = floor(pixel * 0.5) + 0.5;
  vec2 side = 1.0 - odd * 2.0;
  vec2 a = base + side * 0.3;
  vec2 b = base - side * 1.1666667;
  return (
    texture2D(t, a * texel) * 0.390625 +
    texture2D(t, vec2(b.x, a.y) * texel) * 0.234375 +
    texture2D(t, vec2(a.x, b.y) * texel) * 0.234375 +
    texture2D(t, b * texel) * 0.140625
  );
}
void main() {
  vec2 pixel = floor(gl_FragCoord.xy);
  vec3 c = texelFetch(level, ivec2(pixel), 0).rgb;
  vec4 own = vec4(c * weight, dot(c, vec3(${glow3})) / ${RED_SUM} * redWeight);
  gl_FragColor = last ? own : own + enlarged(below, belowTexel, pixel);
}`;

const viewFunctions = VIEW_TRANSFORM_SHADER.fragmentShader
  .slice(0, VIEW_TRANSFORM_SHADER.fragmentShader.indexOf('void main()'))
  .replace('uniform float exposure;', '')
  .replace('varying vec2 vUv;', '')
  .replace('uniform sampler2D tDiffuse;', '');

const FINISH = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D glowMap;
uniform sampler2D veilMap;
uniform vec2 glowTexel;
uniform bool glows;
uniform bool veils;
uniform float bloomSelf;
uniform float veilSelf;
uniform float redSelf;
uniform float halation;
uniform vec4 frame;
varying vec2 vUv;
${SAFE}${FINISH_LIGHT_GLSL}${FINISH_VIGNETTE_GLSL}${viewFunctions}${FINISH_GRADE_GLSL}
vec4 enlarged(sampler2D t, vec2 pixel) {
  vec2 odd = mod(pixel, 2.0);
  vec2 base = floor(pixel * 0.5) + 0.5;
  vec2 side = 1.0 - odd * 2.0;
  vec2 a = (base + side * 0.3) * glowTexel;
  vec2 b = (base - side * 1.1666667) * glowTexel;
  return texture2D(t, a) * 0.390625 + texture2D(t, vec2(b.x, a.y)) * 0.234375
    + texture2D(t, vec2(a.x, b.y)) * 0.234375 + texture2D(t, b) * 0.140625;
}
void main() {
  vec4 t = texture2D(tDiffuse, vUv);
  vec3 c = lookLight(safe(t.rgb));
  if (glows || veils) {
    float peak = max(c.r, max(c.g, c.b));
    float share = glows ? brightShare(peak) : 0.0;
    vec2 pixel = floor(gl_FragCoord.xy);
    vec4 g = glows ? enlarged(glowMap, pixel) : vec4(0.0);
    vec3 v = veils ? enlarged(veilMap, pixel).rgb : vec3(0.0);
    vec3 red = vec3(${glow3});
    float e = max(0.0, g.a + redSelf * share * dot(c, red) / ${RED_SUM}) * halation;
    c = c * (1.0 + bloomSelf * share + (veils ? veilSelf * cap / (cap + peak) : 0.0)) + g.rgb + v + red * e;
  }
  vec2 away = (gl_FragCoord.xy - frame.xy - frame.zw * 0.5) * 2.0;
  c *= vignetteAt(length(away) / length(frame.zw));
  vec3 o = mode == 1 ? logSigmoid(c) : mode == 2 ? neutral(c) : srgbEncode3(c);
  gl_FragColor = vec4(lookGrade(clamp(o, vec3(0.0), vec3(1.0))), t.a);
}`;

const uniform = <T>(value: T) => ({ value });

function material(
  fragmentShader: string,
  uniforms: Record<string, { value: unknown }>,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

/** The core's plan as the values of the shaders' uniforms (besides textures). */
export function finishUniforms(look: LookSettings, plan: FinishPlan): Record<string, unknown> {
  const { glow: g, grade, balance: m } = plan;
  // three.js takes a matrix row by row, as the core keeps it
  const balance = new THREE.Matrix3();
  if (m) balance.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
  return {
    exposure: plan.exposure,
    balance,
    threshold: g?.threshold ?? 1,
    knee: g?.knee ?? 0.5,
    cap: g?.cap ?? 24,
    bloomSelf: g?.bloomLevels ? g.bloom * g.bloomLevels[0] - g.bloomTaken : 0,
    veilSelf: g?.diffusionLevels ? g.diffusion * (g.diffusionLevels[0] - 1) : 0,
    redSelf: g?.halationLevels ? g.halationLevels[0] - 1 : 0,
    halation: g?.halationLevels ? g.halation : 0,
    vignette: look.vignette,
    vignetteStart: 0.8 * (1 - look.vignette_softness),
    curved: !!grade?.curve,
    saturation: grade?.saturation ?? 1,
    vibrance: grade?.vibrance ?? 0,
    shadowShift: new THREE.Vector3(...(grade?.shadows ?? [0, 0, 0])),
    highlightShift: new THREE.Vector3(...(grade?.highlights ?? [0, 0, 0])),
    fade: grade?.fade ?? 0,
    lutSize: grade?.lut?.size ?? 0,
    lutAmount: grade?.lutAmount ?? 0,
  };
}

/** The curves of a grade as texels (red, green, blue, 1): `CURVE_STEPS + 2` of them. */
export function curveTexels(curve: Float32Array): Float32Array {
  const n = curve.length / 3;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) out.set([curve[i], curve[n + i], curve[2 * n + i], 1], i * 4);
  return out;
}

/** A table as texels: its blue slices side by side, red to the right, green downwards. */
export function lutTexels(lut: LookLut): Float32Array {
  const n = lut.size;
  const out = new Float32Array(n * n * n * 4);
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const from = (r + n * (g + n * b)) * 3;
        const to = (g * n * n + b * n + r) * 4;
        out.set([lut.values[from], lut.values[from + 1], lut.values[from + 2], 1], to);
      }
  return out;
}

function floats(data: Float32Array, width: number, height: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

export class FilmFinishPass extends Pass implements FilmFinish {
  private readonly quad = new FullScreenQuad();
  private readonly target = (): THREE.WebGLRenderTarget =>
    new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private extracted = this.target();
  private down: THREE.WebGLRenderTarget[] = [];
  private sums: { glow: THREE.WebGLRenderTarget[]; veil: THREE.WebGLRenderTarget[] } = { glow: [], veil: [] };
  private lights = {
    exposure: uniform(1),
    balance: uniform(new THREE.Matrix3()),
    threshold: uniform(1),
    knee: uniform(0.5),
    cap: uniform(24),
  };
  private extract = material(EXTRACT, { tDiffuse: uniform(null), veil: uniform(false), ...this.lights });
  private halve = material(HALVE, { source: uniform(null), texel: uniform(new THREE.Vector2()) });
  private addUp = material(ADD_UP, {
    level: uniform(null),
    below: uniform(null),
    belowTexel: uniform(new THREE.Vector2()),
    weight: uniform(0),
    redWeight: uniform(0),
    last: uniform(false),
  });
  private finish = material(FINISH, {
    tDiffuse: uniform(null),
    glowMap: uniform(null),
    veilMap: uniform(null),
    glowTexel: uniform(new THREE.Vector2()),
    glows: uniform(false),
    veils: uniform(false),
    frame: uniform(new THREE.Vector4(0, 0, 1, 1)),
    curve: uniform(null),
    mode: uniform(0),
    inset: uniform(0),
    outset: uniform(0),
    gradeCurve: uniform(null),
    lutImage: uniform(null),
    ...Object.fromEntries(
      'bloomSelf veilSelf redSelf halation vignette vignetteStart saturation vibrance fade lutSize lutAmount'
        .split(' ')
        .map((k) => [k, uniform(0)]),
    ),
    curved: uniform(false),
    shadowShift: uniform(new THREE.Vector3()),
    highlightShift: uniform(new THREE.Vector3()),
    ...this.lights,
  });
  private shown: ShownLook | null = null;
  private height = 0;
  private plan: FinishPlan | null = null;
  private lut: LookLut | null = null;

  /** Sets what is shown; `frame` is the camera's frame in pixels of the picture, from its lower left corner. */
  setLook(shown: ShownLook, frame: { x: number; y: number; w: number; h: number }): void {
    const u = this.finish.uniforms;
    (u.frame.value as THREE.Vector4).set(frame.x, frame.y, frame.w, frame.h);
    const height = Math.max(1, Math.round(frame.h));
    if (this.shown === shown && this.height === height) return;
    this.shown = shown;
    this.height = height;
    const plan = planFinish(shown.look, Math.round(frame.w), height, {
      exposure: shown.exposure,
      lut: shown.lut,
      plain: true,
    });
    this.plan = plan;
    for (const [k, v] of Object.entries(finishUniforms(shown.look, plan))) u[k].value = v;
    for (const [k, v] of Object.entries(viewTransformUniforms(shown.view))) u[k].value = v;
    (u.gradeCurve.value as THREE.Texture | null)?.dispose();
    const curve = plan.grade?.curve;
    u.gradeCurve.value = curve ? floats(curveTexels(curve), curve.length / 3, 1) : null;
    const lut = plan.grade?.lut ?? null;
    if (lut !== this.lut) {
      (u.lutImage.value as THREE.Texture | null)?.dispose();
      u.lutImage.value = lut ? floats(lutTexels(lut), lut.size * lut.size, lut.size) : null;
      this.lut = lut;
    }
  }

  private draw(renderer: THREE.WebGLRenderer, m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) {
    renderer.setRenderTarget(to);
    this.quad.material = m;
    this.quad.render(renderer);
  }

  private sized(list: THREE.WebGLRenderTarget[], i: number, w: number, h: number): THREE.WebGLRenderTarget {
    const t = (list[i] ??= this.target());
    if (t.width !== w || t.height !== h) t.setSize(w, h);
    return t;
  }

  /** The blurs of what glows or of the veil, added up at half the picture's size. */
  private blurs(
    renderer: THREE.WebGLRenderer,
    from: THREE.Texture,
    width: number,
    height: number,
    kind: 'glow' | 'veil',
    weight: (level: number) => number,
    red: (level: number) => number,
    levels: number,
  ): THREE.Texture {
    if (this.extracted.width !== width || this.extracted.height !== height)
      this.extracted.setSize(width, height);
    this.extract.uniforms.tDiffuse.value = from;
    this.extract.uniforms.veil.value = kind === 'veil';
    this.draw(renderer, this.extract, this.extracted);
    let source = this.extracted;
    for (let i = 0, w = width, h = height; i < levels; i++) {
      w = (w + 1) >> 1;
      h = (h + 1) >> 1;
      const to = this.sized(this.down, i, w, h);
      this.halve.uniforms.source.value = source.texture;
      (this.halve.uniforms.texel.value as THREE.Vector2).set(1 / source.width, 1 / source.height);
      this.draw(renderer, this.halve, to);
      source = to;
    }
    const u = this.addUp.uniforms;
    for (let i = levels - 1; i >= 0; i--) {
      const d = this.down[i];
      const to = this.sized(this.sums[kind], i, d.width, d.height);
      const below = i < levels - 1 ? this.sums[kind][i + 1] : null;
      u.level.value = d.texture;
      u.below.value = below?.texture ?? null;
      if (below) (u.belowTexel.value as THREE.Vector2).set(1 / below.width, 1 / below.height);
      u.weight.value = weight(i);
      u.redWeight.value = red(i);
      u.last.value = !below;
      this.draw(renderer, this.addUp, to);
    }
    return this.sums[kind][0].texture;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    const g = this.plan?.glow;
    const u = this.finish.uniforms;
    const { width, height } = readBuffer;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    const bright = Math.max((g?.bloomLevels?.length ?? 1) - 1, (g?.halationLevels?.length ?? 1) - 1);
    const veil = (g?.diffusionLevels?.length ?? 1) - 1;
    u.glows.value = !!g && bright > 0;
    u.veils.value = !!g && veil > 0;
    if (g && bright > 0)
      u.glowMap.value = this.blurs(
        renderer,
        readBuffer.texture,
        width,
        height,
        'glow',
        (i) => (g.bloomLevels?.[i + 1] ?? 0) * g.bloom,
        (i) => g.halationLevels?.[i + 1] ?? 0,
        bright,
      );
    if (g && veil > 0)
      u.veilMap.value = this.blurs(
        renderer,
        readBuffer.texture,
        width,
        height,
        'veil',
        (i) => (g.diffusionLevels?.[i + 1] ?? 0) * g.diffusion,
        () => 0,
        veil,
      );
    (u.glowTexel.value as THREE.Vector2).set(1 / ((width + 1) >> 1), 1 / ((height + 1) >> 1));
    u.tDiffuse.value = readBuffer.texture;
    this.draw(renderer, this.finish, this.renderToScreen ? null : writeBuffer);
    renderer.autoClear = auto;
  }

  override dispose(): void {
    for (const t of [this.extracted, ...this.down, ...this.sums.glow, ...this.sums.veil]) t.dispose();
    for (const m of [this.extract, this.halve, this.addUp, this.finish]) m.dispose();
    (this.finish.uniforms.gradeCurve.value as THREE.Texture | null)?.dispose();
    (this.finish.uniforms.lutImage.value as THREE.Texture | null)?.dispose();
    this.quad.dispose();
  }
}

let last: { doc: SceneDoc; shot: string | null; revision: number; tried: unknown; shown: ShownLook } | null =
  null;

export function shownLook(
  doc: SceneDoc,
  shot: string | null,
  revision: number,
  tried: Partial<LookSettings> | null,
): ShownLook {
  if (last?.doc === doc && last.shot === shot && last.revision === revision && last.tried === tried)
    return last.shown;
  const own = shot ? finalLook(doc, shot) : completeLook(doc.getFilm().look);
  const look = tried ? completeLook({ ...own, ...tried }) : own;
  const { exposure, view } = displayOptions(doc);
  const shown = { look, lut: lookLut(doc, look), exposure: exposure ?? 1, view };
  last = { doc, shot, revision, tried, shown };
  return shown;
}

export const createFinish = (): FilmFinish => new FilmFinishPass();
