/*
 * Shaders of the soft particles in the viewport (sprites.ts): the shapes of the rasterizer
 * (packages/core/src/render/sprites.ts), computed per pixel from the same noise tiles. A point of a
 * sprite is (u, v), −1…1 each, v downwards.
 */

/** The shapes by their number in `aMisc.w`: SPRITE_SHAPES in its order, then a fire made of its heat. */
export const FIRE_SHAPE = 14;

const NOISE = /* glsl */ `
uniform sampler2D noiseMap;
uniform sampler2D depthMap;
uniform bool hasDepth;
uniform bool ortho;
uniform float cameraNear;
uniform float cameraFar;

/** Tiles of lumps (x) and wisps (y); a tile has 256 values, value i lies in the middle of texel i. */
vec2 tiles(vec2 at) {
  return texture2D(noiseMap, (at + 0.5) / 256.0).xy;
}

/** How much of something at distance z shows in front of the surface behind it. */
float soften(vec2 screen, float z, float softness, float slack) {
  if (!hasDepth) return 1.0;
  float d = texture2D(depthMap, screen).x;
  float surface = ortho
    ? cameraNear + d * (cameraFar - cameraNear)
    : cameraNear * cameraFar / (cameraFar - d * (cameraFar - cameraNear));
  float t = clamp((surface - z + slack) / softness, 0.0, 1.0);
  return t < 0.5 ? 2.0 * t * t : 1.0 - 2.0 * (1.0 - t) * (1.0 - t);
}
`;

export const SPRITE_VERTEX = /* glsl */ `
attribute vec2 corner;
attribute vec4 aPlace;
attribute vec4 aAxis;
attribute vec4 aMisc;
attribute vec4 aLook;
attribute vec4 aHeat;
attribute vec4 aLight0;
attribute vec4 aLight1;
attribute vec4 aLight2;
varying vec2 vUv;
varying vec4 vScreen;
varying float vZ;
varying vec4 vMisc;
varying vec4 vLook;
varying vec4 vHeat;
varying vec4 vLight0;
varying vec4 vLight1;
varying vec4 vLight2;
varying float vPixel;
varying float vReach;

void main() {
  vMisc = aMisc;
  vLook = aLook;
  vHeat = aHeat;
  vLight0 = aLight0;
  vLight1 = aLight1;
  vLight2 = aLight2;
  vPixel = aHeat.w;
  vUv = vec2(corner.x, -corner.y);
  vReach = 0.0;
  if (aMisc.w > ${FIRE_SHAPE - 1}.5) {
    // a fire: the part of the picture it covers; its heat has been hidden by the surfaces already
    gl_Position = vec4(mix(aPlace.xy, aPlace.zw, corner * 0.5 + 0.5), -1.0, 1.0);
    vZ = 0.0;
    vScreen = gl_Position;
    return;
  }
  vec4 mv;
  if (dot(aAxis.xyz, aAxis.xyz) > 0.0 && aAxis.w < 0.0) {
    // it lies in the plane of a normal, turned by its angle
    vec3 n = aAxis.xyz;
    vec3 a = normalize(abs(n.z) < 0.99 ? vec3(-n.y, n.x, 0.0) : vec3(1.0, 0.0, -n.x / n.z));
    vec3 b = cross(n, a);
    float c = cos(aMisc.x);
    float s = sin(aMisc.x);
    vec3 at = aPlace.xyz + ((a * c + b * s) * corner.x + (b * c - a * s) * corner.y) * aPlace.w;
    mv = viewMatrix * vec4(at, 1.0);
    vMisc.x = 0.0;
  } else {
    mv = viewMatrix * vec4(aPlace.xyz, 1.0);
    if (aAxis.w > 0.0) {
      // a line of half length aAxis.z along (x, y) of the view, round at its ends
      vReach = aAxis.z / aPlace.w;
      vec2 along = aAxis.xy * corner.x * (aAxis.z + aPlace.w);
      vec2 across = vec2(aAxis.y, -aAxis.x) * corner.y * aPlace.w;
      mv.xy += along + across;
      vUv = vec2(corner.x * (vReach + 1.0), corner.y);
    } else mv.xy += corner * aPlace.w;
  }
  vZ = -mv.z;
  gl_Position = projectionMatrix * mv;
  vScreen = gl_Position;
}
`;

export const SPRITE_FRAGMENT = /* glsl */ `
${NOISE}
uniform sampler2D ramps;
uniform float rampRows;
uniform sampler2D heatA;
uniform sampler2D heatB;
uniform bool plain;
varying vec2 vUv;
varying vec4 vScreen;
varying float vZ;
varying vec4 vMisc;
varying vec4 vLook;
varying vec4 vHeat;
varying vec4 vLight0;
varying vec4 vLight1;
varying vec4 vLight2;
varying float vPixel;
varying float vReach;

vec4 heatColour(float heat, float row) {
  float at = clamp(heat, 0.0, 1.0) * 63.0 + 0.5;
  return texture2D(ramps, vec2(at / 64.0, (row + 0.5) / rampRows));
}

float puffNoise(vec2 p, bool smoke, float seed, float age) {
  float c = cos(vMisc.x);
  float s = sin(vMisc.x);
  vec2 q = vec2(p.x * c + p.y * s, p.y * c - p.x * s);
  vec2 one = tiles(q * (smoke ? 62.0 : 44.0) + vec2(seed * 977.0 + age * 9.0, seed * 3511.0 - age * 31.0));
  vec2 two = tiles(q * (smoke ? 40.0 : 90.0) + vec2(seed * 5303.0 - age * 17.0, seed * 1759.0 - age * 12.0));
  return smoke ? mix(two.y, one.x, 0.62) : mix(two.y, one.y, 0.55);
}

void main() {
  float shape = floor(vMisc.w + 0.5);
  float seed = vMisc.y;
  float age = vMisc.z;
  float ragged = vLook.x;
  float softness = vLook.y;
  float alpha = vLook.z;
  float cover = vLook.w;
  vec2 screen = vScreen.xy / vScreen.w * 0.5 + 0.5;
  vec3 base = vLight0.xyz;
  vec3 toRight = vec3(vLight0.w, vLight1.xy);
  vec3 toUp = vec3(vLight1.zw, vLight2.x);
  vec3 toEye = vLight2.yzw;
  vec3 colour;
  float a = 0.0;

  if (shape == ${FIRE_SHAPE}.0) {
    // the heat of all tongues together, coloured
    vec4 sums = vHeat.x < 3.5 ? texture2D(heatA, screen) : texture2D(heatB, screen);
    float channel = mod(vHeat.x, 4.0);
    float cubes = channel < 0.5 ? sums.x : channel < 1.5 ? sums.y : channel < 2.5 ? sums.z : sums.w;
    if (cubes <= 1e-5) discard;
    float q = pow(cubes, 1.0 / 3.0);
    vec4 fire = heatColour(q, vHeat.y);
    a = fire.a * clamp((q - 0.02) * 8.4, 0.0, 1.0);
    colour = fire.rgb * vHeat.z + base;
  } else {
    float u = vUv.x;
    float v = vUv.y;
    float px = min(0.5, 1.5 / vPixel);
    float r2 = u * u + v * v;
    float slack = 0.0;
    if (shape == 1.0 || shape == 2.0) {
      // SMOKE, MIST: a ball whose edge and relief are noise
      bool smoke = shape == 1.0;
      if (r2 >= 1.0) discard;
      float n = puffNoise(vUv, smoke, seed, age);
      float depth = (smoke ? 1.5 : 0.75) * ragged;
      float fray = (smoke ? 0.12 + 0.5 * age * age : 1.1 * age * age) * depth;
      float edge = smoke ? 0.85 - 0.3 * ragged : 1.0;
      float s = clamp((1.0 - r2 * (1.0 + depth * 0.5) + depth * (n - 0.5) - fray) / edge, 0.0, 1.0);
      a = s * s * (3.0 - 2.0 * s) * alpha;
      if (a < 0.0015) discard;
      vec2 g = vec2(0.0);
      if (smoke) {
        float e = max(1.0 / vPixel, 0.012);
        g = vec2(n - puffNoise(vUv - vec2(e, 0.0), true, seed, age), n - puffNoise(vUv - vec2(0.0, e), true, seed, age));
        g *= 0.045 * (0.4 + ragged) / e;
      }
      vec2 tilt = vec2(u - g.x, -v + g.y);
      float k = 1.0 - dot(tilt, tilt);
      float facing = k > 0.02 ? sqrt(k) : 0.14;
      colour = max(vec3(0.0), base + toRight * tilt.x + toUp * tilt.y + toEye * facing);
      if (vHeat.x > 0.0) {
        float h = vHeat.x * (0.35 + 1.3 * n) - r2 * 0.35 - 0.3;
        if (h > 0.0) colour += heatColour(h, vHeat.y).rgb * min(1.0, h * 4.0);
      }
    } else if (shape == 4.0 || shape == 5.0 || shape == 8.0) {
      // SPARK, STREAK, DROP: a line along the motion; u runs along it in half widths
      vec3 c = max(vec3(0.0), base + 0.5 * toEye);
      float past = max(0.0, abs(u) - vReach);
      float f = 1.0 - past * past - v * v;
      if (f <= 0.0) discard;
      float t = u / (vReach + 1.0);
      if (shape == 4.0) {
        float g = f * f * (0.62 + 0.38 * t);
        a = min(1.0, g * 1.35) * alpha;
        colour = mix(c, vec3(max(c.r, max(c.g, c.b))), g * g * g);
      } else if (shape == 8.0) {
        a = min(1.0, f * 2.0) * alpha;
        colour = c * (0.75 + 0.9 * f * f * (v > 0.0 ? 1.0 : 0.55));
      } else {
        a = f * f * (1.0 - t * t) * alpha;
        colour = c;
      }
    } else {
      bool lying = vHeat.z > 0.5;
      if (r2 >= 1.0) discard;
      if (lying) slack = 0.004 * vZ + 0.01;
      vec3 c = max(vec3(0.0), base + (lying ? 0.0 : 0.5) * toEye);
      colour = c;
      float cs = cos(vMisc.x);
      float sn = sin(vMisc.x);
      vec2 p = vec2(u * cs + v * sn, v * cs - u * sn);
      float au = abs(p.x);
      float av = abs(p.y);
      if (shape == 6.0) {
        // STAR
        float lu = 1.0 - au;
        float lv = 1.0 - av;
        float thin = 0.05 + px * 0.6;
        float h = lu * lu * lu * exp(-(av * av) / (thin * thin * (0.2 + lu)));
        float w = lv * lv * lv * exp(-(au * au) / (thin * thin * (0.2 + lv)));
        float m = max(0.0, 1.0 - r2 / 0.12);
        float f = min(1.0, h + w + m * m);
        a = f * alpha;
        colour = mix(c, vec3(max(c.r, max(c.g, c.b))), f * f * 0.7);
      } else if (shape == 7.0) {
        // FLAKE
        float w = r2 > 0.05 ? (p.x * p.y * cos(seed * 6.283) * 2.0 + (p.x * p.x - p.y * p.y) * sin(seed * 6.283)) / r2 : 0.0;
        float e = clamp((1.0 - sqrt(r2) * (1.12 + 0.12 * w)) / max(0.45, px), 0.0, 1.0);
        a = e * e * (3.0 - 2.0 * e) * alpha;
      } else if (shape == 9.0) {
        // BUBBLE
        float d = sqrt(r2);
        float rim = d * d * d;
        float film = max(0.0, rim * rim - 0.05);
        vec2 one = p + vec2(0.42, 0.45);
        vec2 two = p - vec2(0.45, 0.48);
        float spot = max(0.0, 1.0 - dot(one, one) / 0.022) * 1.6 + max(0.0, 1.0 - dot(two, two) / 0.03) * 0.5;
        a = min(1.0, 0.05 + 0.62 * film + spot) * clamp((1.0 - d) / max(0.03, px), 0.0, 1.0) * alpha;
        float w = (r2 > 0.0 ? atan(p.y, p.x) : 0.0) * 2.0 + d * 9.0 + seed * 20.0 + age * 3.0;
        float k = film / (film + spot + 0.05);
        colour = c * (1.0 + 0.5 * k * cos(w + vec3(0.0, 2.1, 4.2))) + spot * 0.6 * c;
      } else if (shape == 10.0) {
        // RING
        float width = max(px, 0.035 + 0.1 * (1.0 - age));
        float d = (sqrt(r2) - (1.0 - width)) / width;
        float f = max(0.0, 1.0 - d * d);
        a = f * f * alpha;
      } else if (shape == 11.0) {
        // LEAF
        float l = 1.0 - av * av;
        float wide = l > 0.0 ? 0.46 * pow(l, 0.85) * (1.0 + 0.28 * p.y) : 0.0;
        a = clamp((wide - au) / max(px, 0.02), 0.0, 1.0) * alpha;
        float rib = au < 0.03 + px * 0.5 ? 0.72 : 1.0;
        colour = c * rib * (1.0 - 0.16 * abs(sin((p.y * 1.1 + au * 1.6) * 9.0))) * (1.0 + 0.35 * p.x);
      } else if (shape == 12.0) {
        // PETAL
        float t = (1.0 - p.y) / 2.0;
        float wide = t > 0.0 && t < 1.0 ? 0.78 * sqrt(t) * pow(1.0 - t, 0.28) : 0.0;
        float notch = t > 0.86 ? (t - 0.86) * 2.4 * (1.0 - min(1.0, au * 5.0)) : 0.0;
        a = clamp((wide - notch - au) / max(px, 0.03), 0.0, 1.0) * alpha;
        colour = c * (0.72 + 0.4 * t + 0.12 * p.x);
      } else if (shape == 13.0) {
        // PAPER
        a = clamp(min(0.46 - au, 0.86 - av) / max(px, 0.03), 0.0, 1.0) * alpha;
      } else {
        // SOFT; what glows has a small bright middle in a faint halo
        float f = 1.0 - r2;
        float g = f * f;
        a = (vHeat.y > 0.5 ? g * (0.18 + 0.82 * g * g) : g) * alpha;
      }
    }
    a *= soften(screen, vZ, softness, slack);
  }
  if (a < 0.0015) discard;
  if (plain) colour /= max(1.0, max(colour.r, max(colour.g, colour.b)));
  gl_FragColor = vec4(colour * a, a * cover);
}
`;

/** Tongues of fire: their heat, added up in the channel of their fire. */
export const TONGUE_VERTEX = /* glsl */ `
attribute vec2 corner;
attribute vec4 aPlace;
attribute vec4 aAxis;
attribute vec4 aMisc;
attribute vec4 aLook;
uniform float half0;
varying vec2 vUv;
varying vec4 vScreen;
varying float vZ;
varying vec4 vMisc;
varying vec4 vLook;
varying float vChannel;

void main() {
  vMisc = aMisc;
  vLook = aLook;
  vUv = corner;
  vChannel = aAxis.w - half0;
  if (vChannel < 0.0 || vChannel > 3.5) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  // aAxis: the way it points on the picture, and its half length
  vec4 mv = viewMatrix * vec4(aPlace.xyz, 1.0);
  mv.xy += aAxis.xy * aAxis.z * corner.y + vec2(aAxis.y, -aAxis.x) * aPlace.w * corner.x;
  vZ = -mv.z;
  gl_Position = projectionMatrix * mv;
  vScreen = gl_Position;
}
`;

export const TONGUE_FRAGMENT = /* glsl */ `
${NOISE}
varying vec2 vUv;
varying vec4 vScreen;
varying float vZ;
varying vec4 vMisc;
varying vec4 vLook;
varying float vChannel;

void main() {
  float torn = vMisc.x;
  float t = (vUv.y + 1.0) * 0.5;
  float n = tiles(vec2(vUv.x * 30.0 + vMisc.y * 4099.0, -t * 29.0 * vMisc.w + vMisc.y * 2741.0 + vMisc.z * 46.0)).y - 0.5;
  float width = t < 0.3 ? 0.55 + 1.5 * t : pow((1.0 - t) / 0.7, 0.8);
  float q = (vUv.x + n * torn * 1.5 * t) / (width + 0.02);
  float body = 1.0 - q * q - t * t * 0.3 + n * torn * (0.35 + 1.1 * t);
  if (body <= 0.0) discard;
  float f = body * min(1.0, t / 0.18) * vLook.z * (1.15 - 0.55 * t);
  f *= soften(vScreen.xy / vScreen.w * 0.5 + 0.5, vZ, vLook.y, 0.0);
  // the hottest tongue counts most: the fire stays one body in which single flames show
  float cubes = f * f * f;
  gl_FragColor = cubes * vec4(vChannel < 0.5, vChannel > 0.5 && vChannel < 1.5, vChannel > 1.5 && vChannel < 2.5, vChannel > 2.5);
}
`;
