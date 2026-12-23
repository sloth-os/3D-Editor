import * as THREE from 'three';
import {
  evalSkyIrradiance,
  farthestFirst,
  fitWorldLight,
  environmentIrradiance,
  noiseTiles,
  NOISE_TILE,
  placeSprites,
  skyIrradianceSH,
  SPRITE_SHAPES,
  type EnvironmentLighting,
  type EvaluatedScene,
  type PlacedSprites,
  type SpriteBatch,
} from '@3d-editor/core';
import { FIRE_SHAPE, SPRITE_FRAGMENT, SPRITE_VERTEX, TONGUE_FRAGMENT, TONGUE_VERTEX } from './sprites-glsl';

/*
 * The soft particles of effects (EvaluatedScene.sprites) in the viewport: smoke, fire, sparks, rain.
 *
 * All sprites of the scene are one instanced draw of squares, sorted from the back to the front for the
 * view, so smoke, sparks and dust of different effects lie in front of and behind one another as they
 * should. Each square is given its light (the scene's lamps and world, worked out here per sprite like
 * the rasterizer does) and its shape is computed per pixel (sprites-glsl.ts). Two pictures are drawn
 * before the scene, and only when sprites need them: the distance of the solid surfaces, at which smoke
 * fades instead of being cut off, and the heat of the fires, whose tongues add up before they are
 * coloured. Without effects nothing is made and nothing drawn.
 *
 * Differences from the rasterizer: lamps shine on smoke also where they are in shadow, and smoke is
 * drawn after glass, never behind it.
 */

/** Numbers per instance: eight attributes of four. */
const STRIDE = 32;
/** Numbers per tongue of fire: the first four of them. */
const TONGUE_STRIDE = 16;
const ATTRIBUTES = ['aPlace', 'aAxis', 'aMisc', 'aLook', 'aHeat', 'aLight0', 'aLight1', 'aLight2'];
/** Least half width in pixels: finer sprites are drawn this wide, but fainter. */
const MIN_RADIUS = 0.75;
/** How far the middle of a tongue of fire is from its root (share of half its length). */
const ROOT = 0.72;
/** Fires whose heat is kept apart (two pictures of four channels); more share the channels. */
const FIRES = 8;
const RAMP_WIDTH = 64;
/** Sprites are drawn from this near on (m). */
const NEAR = 0.05;
/** Shapes that show where a surface cuts them. */
const SOFT = new Set(['SOFT', 'SMOKE', 'MIST', 'FLAME']);
const LINES = new Set(['SPARK', 'STREAK', 'DROP']);

export type SpriteLook = 'SOLID' | 'MATERIAL' | 'RENDERED';

/** A lamp as sprites see it: where it is or from where it shines, and what arrives one metre away. */
interface Lamp {
  sun: boolean;
  at: THREE.Vector3;
  /** Way it shines (spots, areas). */
  way: THREE.Vector3;
  color: [number, number, number];
  /** Cosines of a spot's outer and inner cone, else −2. */
  outer: number;
  inner: number;
  area: boolean;
}

/** Lamps of the three.js scene that are on, and what its ambient lights add to `ambient` (constant). */
export function lampsOf(scene: THREE.Scene, ambient: Float64Array): Lamp[] {
  const out: Lamp[] = [];
  scene.traverseVisible((o) => {
    const l = o as THREE.Light;
    if (!l.isLight || !(l.intensity > 0)) return;
    const c = [l.color.r * l.intensity, l.color.g * l.intensity, l.color.b * l.intensity];
    if (l instanceof THREE.AmbientLight) {
      for (let k = 0; k < 3; k++) ambient[k] += c[k] / Math.PI;
      return;
    }
    const lamp: Lamp = {
      sun: false,
      at: new THREE.Vector3().setFromMatrixPosition(l.matrixWorld),
      way: new THREE.Vector3(),
      color: [c[0], c[1], c[2]],
      outer: -2,
      inner: -2,
      area: false,
    };
    if (l instanceof THREE.DirectionalLight) {
      l.target.updateWorldMatrix(true, false);
      lamp.sun = true;
      lamp.at.sub(new THREE.Vector3().setFromMatrixPosition(l.target.matrixWorld)).normalize();
    } else if (l instanceof THREE.SpotLight) {
      l.target.updateWorldMatrix(true, false);
      lamp.way.setFromMatrixPosition(l.target.matrixWorld).sub(lamp.at).normalize();
      lamp.outer = Math.cos(l.angle);
      lamp.inner = Math.cos(l.angle * (1 - l.penumbra));
    } else if (l instanceof THREE.RectAreaLight) {
      const e = l.matrixWorld.elements;
      lamp.way.set(-e[8], -e[9], -e[10]).normalize();
      const area = l.width * l.height * Math.hypot(e[0], e[1], e[2]) * Math.hypot(e[4], e[5], e[6]);
      lamp.color = [c[0] * area, c[1] * area, c[2] * area];
      lamp.area = true;
    } else if (!(l instanceof THREE.PointLight)) return;
    out.push(lamp);
  });
  return out;
}

/** The part of the picture a fire covers (−1…1: left, bottom, right, top), and where its heat goes. */
interface Fire {
  box: [number, number, number, number];
  channel: number;
}

/** One frame's instances, written by {@link writeSprites}. */
export interface SpriteInstances {
  /** Squares from the back to the front, STRIDE numbers each. */
  data: Float32Array;
  count: number;
  /** Tongues of fire for the heat pictures, TONGUE_STRIDE numbers each. */
  tongues: Float32Array;
  tongueCount: number;
}

/** What the sprites are drawn with besides themselves. */
export interface SpriteScene {
  lamps: readonly Lamp[];
  /** The world's light: a constant and its change along x, y, z (fitWorldLight). */
  ambient: Float64Array;
  mist: { density: number; color: readonly [number, number, number] } | null;
}

/** Share of the light of something `z` away that comes through the mist. */
function clearness({ mist }: SpriteScene, z: number): number {
  return mist && mist.density > 0 ? Math.exp(-((mist.density * z) ** 2)) : 1;
}

/** Row of a batch in the picture of heat colours. */
type Rows = Map<SpriteBatch, number>;

/**
 * The sprites as `camera` sees them, in the order they are drawn. `height`: of the picture in pixels.
 * `camera.matrixWorld` and `projectionMatrix` must be up to date.
 */
export function writeSprites(
  batches: readonly SpriteBatch[],
  camera: THREE.Camera,
  height: number,
  scene: SpriteScene,
  rows: Rows,
): SpriteInstances {
  const m = camera.matrixWorld.elements;
  const right = [m[0], m[1], m[2]];
  const up = [m[4], m[5], m[6]];
  const forward = [-m[8], -m[9], -m[10]];
  const eye = [m[12], m[13], m[14]];
  const P = camera.projectionMatrix.elements;
  const ortho = P[15] === 1;
  const near = ortho ? -Infinity : NEAR;
  const pixels = P[5] * 0.5 * height;
  const placed: PlacedSprites[] = [];
  let total = 0;
  let tongueTotal = 0;
  for (const b of batches) {
    placed.push(placeSprites(b, { eye, forward }));
    total += b.shape === 'FLAME' ? 1 : b.count;
    if (b.shape === 'FLAME') tongueTotal += b.count;
  }
  const zOf = new Float64Array(total);
  const partOf = new Uint32Array(total);
  const indexOf = new Uint32Array(total);
  const tongues = new Float32Array(tongueTotal * TONGUE_STRIDE);
  /** Fires by their batch. */
  const fires: Fire[] = [];
  let fireCount = 0;
  const distance = (p: Float32Array, i: number) =>
    (p[i * 3] - eye[0]) * forward[0] +
    (p[i * 3 + 1] - eye[1]) * forward[1] +
    (p[i * 3 + 2] - eye[2]) * forward[2];
  let n = 0;
  let tongueCount = 0;
  batches.forEach((b, part) => {
    const { positions: p, fade } = placed[part];
    if (b.shape === 'FLAME') {
      const fire: Fire = { box: [1, 1, -1, -1], channel: fireCount % FIRES };
      let sum = 0;
      let seen = 0;
      for (let i = 0; i < b.count; i++) {
        const z = distance(p, i);
        const weight = (b.heats?.[i] ?? 0) * b.colors[i * 4 + 3] * (fade ? fade[i] : 1);
        if (!(z > near) || !(weight > 0)) continue;
        sum += z;
        seen++;
        const scale = pixels / (ortho ? 1 : z);
        writeTongue(tongueCount++ * TONGUE_STRIDE, b, i, p, z, scale, weight, fire);
      }
      if (!seen) return;
      fires[part] = fire;
      fireCount++;
      zOf[n] = sum / seen;
      partOf[n] = part;
      indexOf[n++] = 0;
      return;
    }
    for (let i = 0; i < b.count; i++) {
      if (!(b.colors[i * 4 + 3] > 0) || !(b.sizes[i] > 0) || (fade && !(fade[i] > 0))) continue;
      const z = distance(p, i);
      if (!(z > near) || !(z < Infinity)) continue;
      zOf[n] = z;
      partOf[n] = part;
      indexOf[n++] = i;
    }
  });
  const order = farthestFirst(zOf, n);
  const data = new Float32Array(n * STRIDE);
  const light = new Float64Array(12);
  let count = 0;
  for (let q = 0; q < n; q++) {
    const s = order[q];
    const b = batches[partOf[s]];
    const z = zOf[s];
    const o = count * STRIDE;
    if (b.shape === 'FLAME') {
      const { box, channel } = fires[partOf[s]];
      if (box[2] <= box[0] || box[3] <= box[1]) continue;
      data.set(box, o);
      data[o + 11] = FIRE_SHAPE;
      data[o + 14] = 1;
      data[o + 15] = b.blend === 'ADD' ? 0 : 1;
      const clear = clearness(scene, z);
      data[o + 16] = channel;
      data[o + 17] = rows.get(b) ?? 0;
      data[o + 18] = clear;
      if (scene.mist) for (let c = 0; c < 3; c++) data[o + 20 + c] = scene.mist.color[c] * (1 - clear);
      count++;
      continue;
    }
    const { positions, fade } = placed[partOf[s]];
    if (writeSprite(o, b, indexOf[s], positions, z, fade ? fade[indexOf[s]] : 1)) count++;
  }
  return { data, count, tongues, tongueCount };

  function writeTongue(
    o: number,
    b: SpriteBatch,
    i: number,
    p: Float32Array,
    z: number,
    scale: number,
    weight: number,
    fire: Fire,
  ): void {
    let wide = b.sizes[i];
    if (wide * scale < MIN_RADIUS) {
      weight *= ((wide * scale) / MIN_RADIUS) ** 2;
      wide = MIN_RADIUS / scale;
    }
    // it points up, and along its motion where it is blown aside
    let ax = right[2];
    let ay = up[2];
    const v = b.velocities;
    if (v) {
      const [vx, vy, vz] = [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]];
      const speed = Math.hypot(vx, vy, vz);
      const k = speed > 1e-6 ? 1.6 / (speed + 0.2) : 0;
      ax += (vx * right[0] + vy * right[1] + vz * right[2]) * k;
      ay += (vx * up[0] + vy * up[1] + vz * up[2]) * k;
    }
    let l = Math.hypot(ax, ay);
    const flatness = Math.min(1, l / 0.6);
    if (l < 1e-6) {
      ax = 0;
      ay = 1;
      l = 1;
    }
    const turn = b.angles ? b.angles[i] : 0;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const ux = (ax * c - ay * s) / l;
    const uy = (ay * c + ax * s) / l;
    const long = wide * (1 + ((b.aspect ?? 1.6) - 1) * flatness);
    // the particle is near the root; the tongue stands above it
    const lift = long * ROOT * flatness;
    const x = p[i * 3] + (right[0] * ux + up[0] * uy) * lift;
    const y = p[i * 3 + 1] + (right[1] * ux + up[1] * uy) * lift;
    const zw = p[i * 3 + 2] + (right[2] * ux + up[2] * uy) * lift;
    const age = b.ages ? b.ages[i] : 0.5;
    tongues[o] = x;
    tongues[o + 1] = y;
    tongues[o + 2] = zw;
    tongues[o + 3] = wide;
    tongues[o + 4] = ux;
    tongues[o + 5] = uy;
    tongues[o + 6] = long;
    tongues[o + 7] = fire.channel;
    tongues[o + 8] = (b.ragged ?? 0.5) * (0.65 + 0.9 * age);
    tongues[o + 9] = b.seeds ? b.seeds[i] : 0.5;
    tongues[o + 10] = age;
    tongues[o + 11] = b.aspect ?? 1.6;
    tongues[o + 13] = Math.max(1e-4, b.softness);
    tongues[o + 14] = weight;
    // the part of the picture the fire covers
    const e = Math.hypot(wide, long);
    const sx = (x - eye[0]) * right[0] + (y - eye[1]) * right[1] + (zw - eye[2]) * right[2];
    const sy = (x - eye[0]) * up[0] + (y - eye[1]) * up[1] + (zw - eye[2]) * up[2];
    const w = ortho ? 1 : z;
    const { box } = fire;
    const cx = (P[0] * sx - P[8] * z) / w + P[12];
    const cy = (P[5] * sy - P[9] * z) / w + P[13];
    box[0] = Math.max(-1, Math.min(box[0], cx - (P[0] * e) / w));
    box[1] = Math.max(-1, Math.min(box[1], cy - (P[5] * e) / w));
    box[2] = Math.min(1, Math.max(box[2], cx + (P[0] * e) / w));
    box[3] = Math.min(1, Math.max(box[3], cy + (P[5] * e) / w));
  }

  function writeSprite(
    o: number,
    b: SpriteBatch,
    i: number,
    p: Float32Array,
    z: number,
    fade: number,
  ): boolean {
    const x = p[i * 3];
    const y = p[i * 3 + 1];
    const zw = p[i * 3 + 2];
    const scale = pixels / (ortho ? 1 : z);
    let size = b.sizes[i];
    let alpha = b.colors[i * 4 + 3] * fade;
    const line = LINES.has(b.shape);
    const lying = !!b.normals;
    if (!ortho && !line && !lying) {
      // what comes very close to the lens goes soft and vanishes instead of filling the picture
      const close = z / (size * 1.5 + near);
      if (close < 1) return false;
      if (close < 2) alpha *= close - 1;
    }
    let pixel = size * scale;
    if (line) {
      let ax = 0;
      let ay = 0;
      const v = b.velocities;
      if (v && b.stretch > 0) {
        const [vx, vy, vz] = [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]];
        const h = b.stretch * 0.5;
        ax = (vx * right[0] + vy * right[1] + vz * right[2]) * h;
        ay = (vx * up[0] + vy * up[1] + vz * up[2]) * h;
        if (!ortho) {
          const deep = (vx * forward[0] + vy * forward[1] + vz * forward[2]) * h;
          const k = Math.max(-0.45, Math.min(0.45, deep / z));
          ax -= ((x - eye[0]) * right[0] + (y - eye[1]) * right[1] + (zw - eye[2]) * right[2]) * k;
          ay -= ((x - eye[0]) * up[0] + (y - eye[1]) * up[1] + (zw - eye[2]) * up[2]) * k;
        }
      }
      const half = Math.hypot(ax, ay);
      if (pixel < MIN_RADIUS) {
        alpha *= (pixel / MIN_RADIUS) * Math.min(1, (half * scale + pixel) / MIN_RADIUS);
        size = MIN_RADIUS / scale;
        pixel = MIN_RADIUS;
      }
      data[o + 4] = half > 1e-9 ? ax / half : 1;
      data[o + 5] = half > 1e-9 ? ay / half : 0;
      data[o + 6] = half;
      data[o + 7] = 1;
    } else if (!lying && pixel < MIN_RADIUS) {
      alpha *= (pixel / MIN_RADIUS) ** 2;
      size = MIN_RADIUS / scale;
      pixel = MIN_RADIUS;
    }
    if (!(alpha > 0.0015)) return false;
    shade(b, i, x, y, zw, z);
    if (b.normals) {
      const nx = b.normals[i * 3];
      const ny = b.normals[i * 3 + 1];
      const nz = b.normals[i * 3 + 2];
      data[o + 4] = nx;
      data[o + 5] = ny;
      data[o + 6] = nz;
      data[o + 7] = -1;
      const facing = Math.abs(nx * forward[0] + ny * forward[1] + nz * forward[2]);
      pixel = Math.max(1, pixel * Math.max(0.15, facing));
      // a thin sheet: lit from either side, and a little through from the other
      const seen = nx * (eye[0] - x) + ny * (eye[1] - y) + nz * (eye[2] - zw) < 0 ? -1 : 1;
      const r = (nx * right[0] + ny * right[1] + nz * right[2]) * seen;
      const u = (nx * up[0] + ny * up[1] + nz * up[2]) * seen;
      const e = -(nx * forward[0] + ny * forward[1] + nz * forward[2]) * seen;
      for (let c = 0; c < 3; c++) {
        const side = light[3 + c] * r + light[6 + c] * u + light[9 + c] * e;
        light[c] = Math.max(0, light[c] + (side > 0 ? side : 0.45 * side));
      }
    }
    data[o] = x;
    data[o + 1] = y;
    data[o + 2] = zw;
    data[o + 3] = size;
    data[o + 8] = b.angles ? b.angles[i] : 0;
    data[o + 9] = b.seeds ? b.seeds[i] : 0.5;
    data[o + 10] = b.ages ? b.ages[i] : 0.5;
    data[o + 11] = SPRITE_SHAPES.indexOf(b.shape);
    data[o + 12] = b.ragged ?? 0.5;
    data[o + 13] = Math.max(1e-4, b.softness);
    data[o + 14] = alpha;
    data[o + 15] = b.blend === 'ADD' ? 0 : 1;
    const hot = b.shape === 'SMOKE' || b.shape === 'MIST';
    data[o + 16] = hot && b.heats && b.ramp ? b.heats[i] : 0;
    // (a row of the heat colours for smoke; for the plain shapes whether it glows)
    data[o + 17] = hot ? (rows.get(b) ?? 0) : b.emission > 1 ? 1 : 0;
    data[o + 18] = lying ? 1 : 0;
    data[o + 19] = pixel;
    for (let c = 0; c < 12; c++) data[o + 20 + c] = light[c];
    return true;
  }

  /** The colour of a sprite as a constant and its change along right, up and towards the eye. */
  function shade(b: SpriteBatch, i: number, x: number, y: number, zw: number, z: number): void {
    const own = b.emission > 0 ? b.emission : 1 - b.lit;
    light.fill(0);
    if (b.lit > 0) {
      const world = new Float64Array(9);
      for (let c = 0; c < 3; c++) light[c] = scene.ambient[c];
      for (let c = 0; c < 9; c++) world[c] = scene.ambient[3 + c];
      for (const l of scene.lamps) {
        let lx = l.at.x;
        let ly = l.at.y;
        let lz = l.at.z;
        let e = 1;
        if (!l.sun) {
          lx -= x;
          ly -= y;
          lz -= zw;
          const d2 = lx * lx + ly * ly + lz * lz;
          const inv = 1 / (Math.sqrt(d2) || 1);
          lx *= inv;
          ly *= inv;
          lz *= inv;
          e = 1 / (d2 + b.sizes[i] ** 2 + 1e-4);
          const c = -(lx * l.way.x + ly * l.way.y + lz * l.way.z);
          if (l.area) e *= Math.max(0, c);
          else if (l.outer > -2) {
            const t = Math.max(0, Math.min(1, (c - l.outer) / Math.max(1e-6, l.inner - l.outer)));
            e *= t * t * (3 - 2 * t);
          }
        }
        e *= 0.5 / Math.PI;
        for (let c = 0; c < 3; c++) {
          const k = l.color[c] * e;
          light[c] += k;
          world[c] += k * lx;
          world[3 + c] += k * ly;
          world[6 + c] += k * lz;
        }
      }
      for (let c = 0; c < 3; c++) {
        light[3 + c] = world[c] * right[0] + world[3 + c] * right[1] + world[6 + c] * right[2];
        light[6 + c] = world[c] * up[0] + world[3 + c] * up[1] + world[6 + c] * up[2];
        light[9 + c] = -(world[c] * forward[0] + world[3 + c] * forward[1] + world[6 + c] * forward[2]);
      }
    }
    const clear = clearness(scene, z);
    for (let c = 0; c < 3; c++) {
      const albedo = b.colors[i * 4 + c];
      light[c] = albedo * (own + b.lit * light[c]) * clear;
      if (b.blend !== 'ADD' && scene.mist) light[c] += (1 - clear) * scene.mist.color[c];
      const slope = albedo * b.lit * clear;
      light[3 + c] *= slope;
      light[6 + c] *= slope;
      light[9 + c] *= slope;
    }
  }
}

/** The world's light on a ball for Rendered shading, without the ambient lights of the scene. */
export function worldLight(
  ev: Pick<EvaluatedScene, 'world'>,
  environment: { content: EnvironmentLighting; scale: number } | null,
): Float64Array {
  const out = new Float64Array(12);
  const w = ev.world;
  if (environment) {
    fitWorldLight((x, y, z, c) => {
      environmentIrradiance(environment.content, x, y, z, c);
      for (let k = 0; k < 3; k++) c[k] *= environment.scale;
    }, out);
  } else if (w.environment === 'SKY') {
    const sh = skyIrradianceSH(w);
    const scale = Math.max(0, w.strength) * Math.max(0, w.environment_strength ?? 1);
    fitWorldLight((x, y, z, c) => {
      evalSkyIrradiance(sh, x, y, z, c);
      for (let k = 0; k < 3; k++) c[k] *= scale;
    }, out);
  }
  return out;
}

/** The light of Solid shading and Material Preview: from above, whatever the scene's lamps. */
const PREVIEW_LIGHT = Float64Array.from([0.62, 0.62, 0.62, 0, 0, 0, -0.08, -0.08, -0.08, 0.3, 0.3, 0.3]);

/** Everything on the GPU; made when a scene first has sprites. */
interface Parts {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  tongues: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  tongueScene: THREE.Scene;
  noise: THREE.DataTexture;
  depth: THREE.WebGLRenderTarget;
  depthMaterial: THREE.MeshDepthMaterial;
  heat: THREE.WebGLRenderTarget[];
  empty: THREE.DataTexture;
}

export class ViewportSprites {
  private batches: readonly SpriteBatch[] = [];
  private look: SpriteLook = 'SOLID';
  private world: Float64Array = PREVIEW_LIGHT;
  private worldKey = '';
  private readonly rows: Rows = new Map();
  private parts: Parts | null = null;
  private ramps: THREE.DataTexture | null = null;
  /** Counts syncs, and what the instances were written for. */
  private revision = 0;
  private written = '';

  constructor(private readonly scene: THREE.Scene) {}

  /** Sprites drawn now (for tests and statistics). */
  get count(): number {
    return this.parts?.mesh.visible ? this.parts.mesh.geometry.instanceCount : 0;
  }

  /**
   * Takes the sprites of the scene as it is evaluated now. Wireframe shading shows none.
   * `environment`: the world's picture that lights the scene in Rendered shading, if there is one.
   */
  sync(
    ev: EvaluatedScene,
    shading: SpriteLook | 'WIREFRAME',
    environment: { content: EnvironmentLighting; scale: number } | null = null,
  ): void {
    this.revision++;
    this.batches =
      shading === 'WIREFRAME'
        ? []
        : ev.sprites.filter((b) => b.count > 0 && ev.byId.get(b.ownerId)?.visible !== false);
    if (!this.batches.length) {
      if (this.parts) this.parts.mesh.visible = false;
      return;
    }
    this.look = shading as SpriteLook;
    if (shading === 'RENDERED') {
      const w = ev.world;
      const key = JSON.stringify([w, environment?.scale]);
      if (key !== this.worldKey) this.world = worldLight(ev, environment);
      this.worldKey = key;
    } else {
      this.world = PREVIEW_LIGHT;
      this.worldKey = '';
    }
    this.makeRamps();
  }

  /**
   * Gets the sprites ready for the next renders with `camera` in a picture of `width` × `height`
   * pixels: call after the lights are placed and before the scene is drawn.
   */
  prepare(renderer: THREE.WebGLRenderer, camera: THREE.Camera, width: number, height: number): void {
    if (!this.batches.length) return;
    const parts = this.make();
    camera.updateMatrixWorld();
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const key = `${this.revision} ${w} ${h} ${camera.matrixWorld.elements} ${camera.projectionMatrix.elements}`;
    if (key === this.written) return;
    this.written = key;
    this.scene.updateMatrixWorld();
    const ambient = Float64Array.from(this.world);
    const lamps = this.look === 'RENDERED' ? lampsOf(this.scene, ambient) : [];
    const fog = this.scene.fog instanceof THREE.FogExp2 ? this.scene.fog : null;
    const made = writeSprites(
      this.batches,
      camera,
      h,
      {
        lamps,
        ambient,
        mist: fog ? { density: fog.density, color: [fog.color.r, fog.color.g, fog.color.b] } : null,
      },
      this.rows,
    );
    const { mesh, tongues } = parts;
    fill(mesh.geometry, made.data, made.count, STRIDE);
    fill(tongues.geometry, made.tongues, made.tongueCount, TONGUE_STRIDE);
    mesh.visible = made.count > 0;
    if (!mesh.visible) return;
    const soft = this.batches.some((b) => SOFT.has(b.shape));
    if (soft) this.drawDepth(renderer, camera, parts, w, h);
    for (const { uniforms: u } of [mesh.material, tongues.material]) {
      u.hasDepth.value = soft;
      u.depthMap.value = soft ? parts.depth.depthTexture : parts.empty;
      u.ortho.value = camera.projectionMatrix.elements[15] === 1;
      u.cameraNear.value = (camera as THREE.PerspectiveCamera).near;
      u.cameraFar.value = (camera as THREE.PerspectiveCamera).far;
    }
    const u = mesh.material.uniforms;
    u.ramps.value = this.ramps ?? parts.empty;
    u.rampRows.value = this.ramps?.image.height ?? 1;
    u.plain.value = this.look === 'SOLID';
    if (made.tongueCount) this.drawHeat(renderer, camera, parts, w, h);
    u.heatA.value = parts.heat[0]?.texture ?? parts.empty;
    u.heatB.value = parts.heat[1]?.texture ?? parts.empty;
  }

  dispose(): void {
    this.batches = [];
    this.ramps?.dispose();
    this.ramps = null;
    const p = this.parts;
    if (!p) return;
    this.scene.remove(p.mesh);
    for (const m of [p.mesh, p.tongues]) {
      m.geometry.dispose();
      m.material.dispose();
    }
    p.noise.dispose();
    p.empty.dispose();
    p.depthMaterial.dispose();
    p.depth.dispose();
    for (const t of p.heat) t.dispose();
    this.parts = null;
    this.written = '';
  }

  /** One row of colours per batch that has some. */
  private makeRamps(): void {
    this.rows.clear();
    const hot = this.batches.filter((b) => b.ramp);
    this.ramps?.dispose();
    this.ramps = null;
    if (!hot.length) return;
    const data = new Uint16Array(hot.length * RAMP_WIDTH * 4);
    hot.forEach((b, row) => {
      this.rows.set(b, row);
      const ramp = b.ramp!;
      const last = ramp.length / 4 - 1;
      for (let i = 0; i < RAMP_WIDTH; i++) {
        const at = (i / (RAMP_WIDTH - 1)) * last;
        const j = Math.max(0, Math.min(last - 1, Math.floor(at)));
        const k = Math.min(last, j + 1);
        for (let c = 0; c < 4; c++) {
          const v = ramp[j * 4 + c] + (ramp[k * 4 + c] - ramp[j * 4 + c]) * (at - j);
          data[(row * RAMP_WIDTH + i) * 4 + c] = THREE.DataUtils.toHalfFloat(Math.min(65504, v));
        }
      }
    });
    this.ramps = texture(data, RAMP_WIDTH, hot.length, THREE.RGBAFormat, THREE.ClampToEdgeWrapping);
  }

  private make(): Parts {
    if (this.parts) return this.parts;
    const { lumps, wisps } = noiseTiles();
    const data = new Uint16Array(NOISE_TILE * NOISE_TILE * 2);
    for (let i = 0; i < lumps.length; i++) {
      data[i * 2] = THREE.DataUtils.toHalfFloat(lumps[i]);
      data[i * 2 + 1] = THREE.DataUtils.toHalfFloat(wisps[i]);
    }
    const noise = texture(data, NOISE_TILE, NOISE_TILE, THREE.RGFormat, THREE.RepeatWrapping);
    const empty = texture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.ClampToEdgeWrapping);
    const shared = () => ({
      noiseMap: { value: noise },
      depthMap: { value: empty },
      hasDepth: { value: false },
      ortho: { value: false },
      cameraNear: { value: 0.1 },
      cameraFar: { value: 1000 },
    });
    const mesh = squares(
      STRIDE,
      new THREE.ShaderMaterial({
        name: 'Sprites',
        vertexShader: SPRITE_VERTEX,
        fragmentShader: SPRITE_FRAGMENT,
        uniforms: {
          ...shared(),
          ramps: { value: empty },
          rampRows: { value: 1 },
          heatA: { value: empty },
          heatB: { value: empty },
          plain: { value: false },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        // colours are premultiplied: what glows covers nothing (alpha 0) and only adds
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
      }),
    );
    mesh.renderOrder = 1;
    mesh.name = 'sprites';
    this.scene.add(mesh);
    const tongues = squares(
      TONGUE_STRIDE,
      new THREE.ShaderMaterial({
        name: 'SpriteHeat',
        vertexShader: TONGUE_VERTEX,
        fragmentShader: TONGUE_FRAGMENT,
        uniforms: { ...shared(), half0: { value: 0 } },
        transparent: true,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
      }),
    );
    const tongueScene = new THREE.Scene();
    tongueScene.add(tongues);
    const depth = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
    depth.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
    const depthMaterial = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide, colorWrite: false });
    return (this.parts = { mesh, tongues, tongueScene, noise, depth, depthMaterial, heat: [], empty });
  }

  /** The distance of the solid surfaces: the scene once more, without what is see-through. */
  private drawDepth(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    { depth, depthMaterial }: Parts,
    width: number,
    height: number,
  ): void {
    depth.setSize(width, height);
    const hidden: THREE.Object3D[] = [];
    this.scene.traverseVisible((o) => {
      const { isMesh, material } = o as THREE.Mesh;
      const line = (o as THREE.Line).isLine || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite;
      if (!isMesh && !line) return;
      const solid =
        isMesh &&
        (Array.isArray(material) ? material : [material]).some(
          (m) => !m.transparent && !((m as THREE.MeshPhysicalMaterial).transmission > 0),
        );
      if (!solid) hidden.push(o);
    });
    for (const o of hidden) o.visible = false;
    const { background, fog, overrideMaterial } = this.scene;
    this.scene.background = null;
    this.scene.fog = null;
    this.scene.overrideMaterial = depthMaterial;
    try {
      drawInto(renderer, depth, this.scene, camera);
    } finally {
      this.scene.overrideMaterial = overrideMaterial;
      this.scene.background = background;
      this.scene.fog = fog;
      for (const o of hidden) o.visible = true;
    }
  }

  /** The heat of the fires, four in a picture, at half the size: flames are soft. */
  private drawHeat(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    { heat, tongues, tongueScene }: Parts,
    width: number,
    height: number,
  ): void {
    const fires = this.batches.filter((b) => b.shape === 'FLAME').length;
    for (let i = 0; i < Math.min(FIRES / 4, Math.ceil(fires / 4)); i++) {
      heat[i] ??= new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
      heat[i].setSize(Math.ceil(width / 2), Math.ceil(height / 2));
      tongues.material.uniforms.half0.value = i * 4;
      drawInto(renderer, heat[i], tongueScene, camera);
    }
  }
}

/** Renders a scene into a cleared target (all channels 0) and leaves the renderer as it was. */
function drawInto(
  renderer: THREE.WebGLRenderer,
  target: THREE.WebGLRenderTarget,
  scene: THREE.Scene,
  camera: THREE.Camera,
): void {
  const before = renderer.getRenderTarget();
  const color = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  const { autoClear } = renderer;
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = true;
  try {
    renderer.render(scene, camera);
  } finally {
    renderer.setRenderTarget(before);
    renderer.setClearColor(color, alpha);
    renderer.autoClear = autoClear;
  }
}

function texture(
  data: Uint16Array<ArrayBuffer>,
  width: number,
  height: number,
  format: THREE.PixelFormat,
  wrap: THREE.Wrapping,
): THREE.DataTexture {
  const t = new THREE.DataTexture(data, width, height, format, THREE.HalfFloatType);
  t.wrapS = t.wrapT = wrap;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** A mesh of instanced squares. Its own corners are points, so that other materials draw nothing. */
function squares(
  stride: number,
  material: THREE.ShaderMaterial,
): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
  g.setAttribute('corner', new THREE.Float32BufferAttribute([-1, -1, 1, -1, 1, 1, -1, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  fill(g, new Float32Array(stride), 0, stride);
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  return mesh;
}

/** Gives the squares their instances; the buffer grows by doubling and is written over otherwise. */
function fill(g: THREE.InstancedBufferGeometry, data: Float32Array, count: number, stride: number): void {
  const old = g.getAttribute('aPlace') as THREE.InterleavedBufferAttribute | undefined;
  let buffer = old?.data;
  const length = count * stride;
  if (!buffer || buffer.array.length < length) {
    // (three.js frees a geometry's buffers when it is disposed of; it is uploaded anew when drawn)
    if (buffer) g.dispose();
    const size = Math.max(length, 256 * stride, (buffer?.array.length ?? 0) * 2);
    buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(size), stride).setUsage(
      THREE.DynamicDrawUsage,
    );
    for (let i = 0; i < stride / 4; i++)
      g.setAttribute(ATTRIBUTES[i], new THREE.InterleavedBufferAttribute(buffer, 4, i * 4));
  }
  (buffer.array as Float32Array).set(data.subarray(0, length));
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(0, length);
  buffer.needsUpdate = true;
  g.instanceCount = count;
}
