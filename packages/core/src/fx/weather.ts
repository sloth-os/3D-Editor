import { hash01, mix32 } from '../instancing/random';
import { coverAt } from './cover';
import { SpriteWriter, type ParticleNow } from './life';
import type { EmitterSettings } from './settings';
import { MAX_EMITTER_PARTICLES, type CoverMap, type SpriteBatch } from './types';

/*
 * Particles all around the viewer (emit_from VIEW and SKY): rain, snow, dust in the air, stars.
 *
 * Rain fills the whole world, but only the box around the camera is ever drawn. The box's particles
 * repeat in all directions like tiles, and `placeSprites` picks for each one the copy nearest to the
 * camera. So the number of particles does not depend on how large the scene is or how far the camera
 * flies, and nothing pops up or jumps when it moves: a particle that leaves the box on one side fades
 * out there and in on the other. As the tiles lie fixed in the world, two shots of one moment see the
 * same drops.
 */

/** Where a viewer stands and which way it looks (unit vector). */
export interface Viewpoint {
  eye: ArrayLike<number>;
  forward: ArrayLike<number>;
}

export interface PlacedSprites {
  /** World positions, xyz each. */
  positions: Float32Array;
  /** Factor on the opacity of each sprite, null: 1 for all. */
  fade: Float32Array | null;
}

/** How far the middle of the box lies in front of the viewer (share of its size). */
const AHEAD = 0.32;
/** Share of the box's half size at which its particles start to fade. */
const CLEAR = 0.8;
/** Particles fade out between these distances from the lens (m). */
const NEAR_GONE = 0.35;
const NEAR_CLEAR = 1.5;

/** Where the sprites of a batch are for one viewer (SpriteBatch.around). */
export function placeSprites(batch: SpriteBatch, view: Viewpoint): PlacedSprites {
  const { around, positions: p, count } = batch;
  if (!around) return { positions: p, fade: null };
  const { eye, forward } = view;
  const out = new Float32Array(count * 3);
  const [sx, sy, sz] = around.size;
  if (around.type === 'SKY') {
    for (let i = 0; i < count * 3; i++) out[i] = eye[i % 3] + p[i] * sx;
    return { positions: out, fade: null };
  }
  const fade = new Float32Array(count);
  const { cover: m, use } = around;
  const cx = eye[0] + forward[0] * AHEAD * sx;
  const cy = eye[1] + forward[1] * AHEAD * sy;
  const cz = eye[2] + forward[2] * AHEAD * sz;
  /** Fades towards the border of the box, d: distance from its middle as a share of the half size. */
  const edge = (d: number) => (d <= CLEAR ? 1 : d >= 1 ? 0 : (1 - d) / (1 - CLEAR));
  for (let i = 0; i < count; i++) {
    const x = p[i * 3] + sx * Math.round((cx - p[i * 3]) / sx);
    const y = p[i * 3 + 1] + sy * Math.round((cy - p[i * 3 + 1]) / sy);
    let z = p[i * 3 + 2];
    let f = edge((Math.abs(x - cx) * 2) / sx) * edge((Math.abs(y - cy) * 2) / sy);
    if (use === 'GROUND') {
      const h = m ? coverAt(m, x, y) : -Infinity;
      // (nor on roofs above the viewer, where only wisps that hang over their edges would be seen)
      if (h === -Infinity || h > eye[2] + 0.5) f = 0;
      else {
        z += h;
        if (h > eye[2]) f *= 1 - (h - eye[2]) / 0.5;
      }
    } else {
      z += sz * Math.round((cz - z) / sz);
      f *= edge((Math.abs(z - cz) * 2) / sz);
      if (f > 0 && use === 'SHELTER' && m && coverAt(m, x - m.slantX * z, y - m.slantY * z) > z) f = 0;
    }
    if (f > 0) {
      const dx = x - eye[0];
      const dy = y - eye[1];
      const dz = z - eye[2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < NEAR_CLEAR) f *= d <= NEAR_GONE ? 0 : (d - NEAR_GONE) / (NEAR_CLEAR - NEAR_GONE);
    }
    out[i * 3] = x;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = z;
    fade[i] = f;
  }
  return { positions: out, fade };
}

/** Random numbers of a particle around the viewer by its key. */
const CH = { X: 40, Y: 41, Z: 42, TILT: 43, TURN: 44, SPEED: 45, PHASE: 46, LIFE: 47, SWAY: 48 } as const;
/** Seconds over which weather sets in after frame_start, and lets up before frame_end. */
const ONSET = 1.5;
const TAU = 2 * Math.PI;

/** Mean speed of an emitter's particles around the viewer (m/s), e.g. of falling rain. */
export function driftOf(s: EmitterSettings): [number, number, number] {
  const k = 1 - s.speed_random / 2;
  return [s.velocity[0] * k + s.wind[0], s.velocity[1] * k + s.wind[1], s.velocity[2] * k + s.wind[2]];
}

export interface AroundInput {
  id: string;
  ownerId: string;
  /** Settings at the frame shown. */
  settings: EmitterSettings;
  /** Random stream (fx/emitter.ts emitterKey). */
  key: number;
  frame: number;
  fps: number;
  /** Size of the emitting object: 1 is the setting's own. */
  scale: number;
  /** Share of its particles there is room for in the scene. */
  share: number;
  /** What the scene covers along the fall (shelter, on_ground). */
  cover: CoverMap | null;
}

/** One eddy of the air: a wave whose crests repeat with the box. */
interface Eddy {
  kx: number;
  ky: number;
  kz: number;
  /** The way it pushes (m), across the wave. */
  ax: number;
  ay: number;
  az: number;
  /** Radians per second, and at time 0. */
  w: number;
  at: number;
}

/**
 * The air's eddies as waves that fit into the box a whole number of times, so that a particle is pushed
 * the same way in every tile. Their size and speed are the settings' on average.
 */
function eddies(s: EmitterSettings, size: readonly number[], key: number): Eddy[] {
  if (!(s.turbulence > 0)) return [];
  const out: Eddy[] = [];
  const n = 4;
  for (let j = 0; j < n; j++) {
    const h = (c: number) => hash01(key, j, 60 + c);
    // a random direction, its wave length around the eddies' size
    const z = 2 * h(0) - 1;
    const a = TAU * ((j + h(1)) / n);
    const r = Math.sqrt(1 - z * z);
    const waves = [r * Math.cos(a), r * Math.sin(a), z].map((d, i): number =>
      size[i] > 0 ? Math.round((d * size[i]) / (s.turbulence_size * (1.4 + j * 0.7))) : 0,
    );
    if (!waves.some((w) => w !== 0)) waves[j % 3] = size[j % 3] > 0 ? 1 : 0;
    const k = waves.map((w, i) => (size[i] > 0 ? (TAU * w) / size[i] : 0));
    // a push across the wave
    const u = [h(2) - 0.5, h(3) - 0.5, h(4) - 0.5];
    const kk = k[0] * k[0] + k[1] * k[1] + k[2] * k[2] || 1;
    const along = (u[0] * k[0] + u[1] * k[1] + u[2] * k[2]) / kk;
    const v = u.map((q, i) => q - along * k[i]);
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    const w = TAU * Math.max(0.02, s.turbulence_speed) * (0.7 + 0.6 * h(5));
    // so that all of them together reach the asked speed (root mean square)
    const push = (s.turbulence * Math.sqrt(2 / n)) / w / l;
    out.push({
      kx: k[0],
      ky: k[1],
      kz: k[2],
      ax: v[0] * push,
      ay: v[1] * push,
      az: v[2] * push,
      w: j % 2 ? -w : w,
      at: TAU * h(6),
    });
  }
  return out;
}

const mod = (a: number, n: number) => (n > 0 ? a - n * Math.floor(a / n) : 0);

/** The sprites of a VIEW or SKY emitter at a frame, null when there are none. */
export function aroundBatch(input: AroundInput): SpriteBatch | null {
  const { settings: s, key, frame, fps, scale } = input;
  const time = frame / fps;
  let amount = Math.min(s.count, MAX_EMITTER_PARTICLES) * input.share;
  if (s.frame_start !== null) amount *= Math.min(1, Math.max(0, (frame - s.frame_start) / fps / ONSET));
  if (s.frame_end !== null) amount *= Math.min(1, Math.max(0, (s.frame_end - frame) / fps / ONSET));
  const n = Math.ceil(amount);
  if (!(n > 0)) return null;
  const sky = s.emit_from === 'SKY';
  const size: [number, number, number] = [
    s.extent[0] * scale,
    s.extent[1] * scale,
    s.on_ground ? 0 : s.extent[2] * scale,
  ];
  if (!(size[0] > 0) || (!sky && (!(size[1] > 0) || (!s.on_ground && !(size[2] > 0))))) return null;
  const flat = s.flat || s.shape === 'RING';
  const out = new SpriteWriter(s, time, flat && !sky ? [0, 0, 1] : null, n);
  const slow = Math.sqrt(scale) || 1;
  const p: ParticleNow = {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    life01: 0.5,
    aloft: 0,
    lying: 0,
    key: 0,
    scale,
  };
  if (sky) {
    const turn = s.orbit * time;
    for (let i = 0; i < n; i++) {
      const k = mix32(key ^ Math.imul(i + 1, 0x9e3779b1));
      // evenly over the half of the sky above, a little below the horizon included
      const z = -0.04 + 1.04 * hash01(k, 0, CH.Z);
      const r = Math.sqrt(1 - z * z);
      const a = TAU * hash01(k, 0, CH.X) + turn;
      p.x = r * Math.cos(a);
      p.y = r * Math.sin(a);
      p.z = z;
      p.key = k;
      p.life01 = hash01(k, 0, CH.LIFE);
      out.add(p, Math.min(1, amount - i));
    }
    const batch = out.batch(input.id, input.ownerId, scale);
    if (batch) batch.around = { type: 'SKY', size: [size[0], size[0], size[0]], cover: null, use: 'FREE' };
    return batch;
  }
  const [dx, dy, dz] = driftOf(s);
  const waves = eddies(s, size, key);
  const speed = Math.hypot(s.velocity[0], s.velocity[1], s.velocity[2]);
  const cos = Math.cos(s.spread);
  for (let i = 0; i < n; i++) {
    let k = mix32(key ^ Math.imul(i + 1, 0x9e3779b1));
    const life = s.lifetime * (1 - s.lifetime_random * hash01(k, 0, CH.LIFE)) * slow;
    let since = time;
    if (life > 0) {
      const turns = time / life + hash01(k, 0, CH.PHASE);
      const turn = Math.floor(turns);
      p.life01 = turns - turn;
      since = p.life01 * life;
      // each life is another particle in another place
      k = mix32(k ^ Math.imul(turn, 0x2545f491));
    } else p.life01 = hash01(k, 0, CH.PHASE);
    const slower = (1 - s.speed_random * hash01(k, 0, CH.SPEED)) * slow;
    let vx = s.velocity[0];
    let vy = s.velocity[1];
    let vz = s.velocity[2];
    if (s.spread > 0 && speed > 0) {
      // tilted within the cone around the velocity
      const c = 1 - hash01(k, 0, CH.TILT) * (1 - cos);
      const q = Math.sqrt(1 - c * c) * speed;
      const a = TAU * hash01(k, 0, CH.TURN);
      const ux = vx / speed;
      const uy = vy / speed;
      const uz = vz / speed;
      let ex = -uy;
      let ey = ux;
      const l = Math.sqrt(ex * ex + ey * ey);
      if (l < 1e-6) {
        ex = 1;
        ey = 0;
      } else {
        ex /= l;
        ey /= l;
      }
      const g = Math.cos(a) * q;
      const h = Math.sin(a) * q;
      vx = vx * c + ex * g - uz * ey * h;
      vy = vy * c + ey * g + uz * ex * h;
      vz = vz * c + (ux * ey - uy * ex) * h;
    }
    p.vx = vx * slower + s.wind[0] * slow;
    p.vy = vy * slower + s.wind[1] * slow;
    p.vz = vz * slower + s.wind[2] * slow;
    let x = hash01(k, 0, CH.X) * size[0] + p.vx * since;
    let y = hash01(k, 0, CH.Y) * size[1] + p.vy * since;
    let z = s.on_ground
      ? (s.offset[2] + hash01(k, 0, CH.Z) * s.extent[2]) * scale
      : hash01(k, 0, CH.Z) * size[2] + p.vz * since;
    if (waves.length) {
      const qx = x - dx * slow * time;
      const qy = y - dy * slow * time;
      const qz = z - dz * slow * time;
      let ox = 0;
      let oy = 0;
      let oz = 0;
      for (const e of waves) {
        const a = e.kx * qx + e.ky * qy + e.kz * qz + (e.w * time) / slow + e.at;
        const d = Math.sin(a) * scale;
        ox += e.ax * d;
        oy += e.ay * d;
        oz += e.az * d;
      }
      x += ox;
      y += oy;
      if (!s.on_ground) z += oz;
    }
    if (s.sway > 0) {
      const a = TAU * hash01(k, 0, CH.SWAY);
      const d = Math.sin((TAU * s.sway_rate * time) / slow + a * 7) * s.sway * scale;
      x += Math.cos(a) * d;
      y += Math.sin(a) * d;
    }
    p.x = mod(x, size[0]);
    p.y = mod(y, size[1]);
    p.z = s.on_ground ? z : mod(z, size[2]);
    p.key = k;
    p.aloft = since / slow;
    out.add(p, Math.min(1, amount - i));
  }
  const batch = out.batch(input.id, input.ownerId, scale);
  if (batch)
    batch.around = {
      type: 'BOX',
      size,
      cover: s.on_ground || s.shelter ? input.cover : null,
      use: s.on_ground ? 'GROUND' : s.shelter && input.cover ? 'SHELTER' : 'FREE',
    };
  return batch;
}
