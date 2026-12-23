import type { Mat4 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { hash01, mix32, streamKey } from '../instancing/random';
import { scatterParticles, surfaceTriangles } from '../instancing/sampling';
import { PARTICLE_DEFAULTS } from '../instancing/settings';
import { smoothCoverAt } from './cover';
import { swirl } from './noise';
import type { EmitterSettings } from './settings';
import { MAX_EMITTER_PARTICLES, type CoverMap } from './types';

/*
 * The particles of an emitter at any moment, each computed from its birth alone: nothing is stepped or
 * remembered, so frame 100 asked for first is the frame 100 of a film played from the start, and so is
 * frame 100.37 of a motion blur.
 *
 * Births belong to the scene frame they happen in: how many a frame has follows from the rate at that
 * frame and a hash of the frame's number, and every other random number of a particle from its key (frame
 * and place in it). A keyed rate therefore needs no sum over the film so far, and changing it at frame 50
 * leaves the particles of the frames before as they were.
 *
 * A flight is the exact solution for a body that takes the speed of the air by its drag k under a
 * constant pull g: with v∞ = wind + g/k, x(τ) = x₀ + v∞τ + (v₀ − v∞)(1 − e^(−kτ))/k. Eddies carry it
 * aside by a flow sampled where the particle would be in air that moves along with it, so neighbours
 * stay together and a column of smoke bends as a whole. Bounces cut the flight into pieces, each solved
 * the same way. The particles of a sub-emitter start from the flight of their parent, computed the same
 * way once more.
 */

/** An emitter at one frame: where it stands and its settings there. */
export interface EmitterMoment {
  matrix: Readonly<Mat4>;
  settings: EmitterSettings;
}

export interface EmitterInput {
  /** The emitter at a whole frame. */
  at(frame: number): EmitterMoment;
  /** Random stream of the emitter: its seed and its place in the scene (32 bits). */
  key: number;
  fps: number;
  /** The scene's gravity, m/s². */
  gravity: readonly [number, number, number];
  /** Mesh of the object (SURFACE, VOLUME), object space. */
  mesh: MeshData | null;
  /**
   * That mesh as it is bent at the frame shown (a character in its pose), null when it always looks the
   * same: SURFACE births lie on it, so that what burns on an arm stays on the arm.
   */
  posed?: MeshData | null;
  /** What stands still in the scene (collide SCENE). */
  cover: CoverMap | null;
  /** The emitter whose particles this one's are born from (settings.source). */
  parent: EmitterInput | null;
  /** Share of its particles there is room for (1: all). */
  share: number;
}

/** What a particle is at one moment (see ParticleEmitter.each). */
export interface ParticleState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Seconds since its birth, and the share of its life that is. */
  age: number;
  life01: number;
  /** Seconds since it came to rest on the ground; 0 while it moves. */
  lying: number;
  key: number;
  /** Size of the emitter at its birth. */
  scale: number;
  /** Settings at its birth. */
  settings: EmitterSettings;
}

/** Random numbers of a particle by its key. */
const CH = {
  TIME: 0,
  LIFE: 1,
  PX: 2,
  PY: 3,
  PZ: 4,
  VX: 5,
  VY: 6,
  SPEED: 7,
  TRI: 8,
  SWAY: 9,
} as const;
/** Bounces before a particle lies still, and the speed off the ground (m/s) too small to bounce. */
const MAX_BOUNCES = 4;
const REST_SPEED = 0.25;
/** Most emitters in a chain of sub-emitters. */
export const MAX_SOURCE_DEPTH = 4;

/** Births of particles, a column per number, grown as needed. */
class Births {
  count = 0;
  /** Frame of birth. */
  t0 = new Float64Array(256);
  /** Seconds it lives. */
  life = new Float64Array(256);
  scale = new Float64Array(256);
  keys = new Uint32Array(256);
  /** Start position and velocity (world). */
  pos = new Float64Array(768);
  vel = new Float64Array(768);

  add(t0: number, life: number, scale: number, key: number, p: Float64Array): void {
    const i = this.count++;
    if (i >= this.t0.length) this.grow();
    this.t0[i] = t0;
    this.life[i] = life;
    this.scale[i] = scale;
    this.keys[i] = key;
    for (let a = 0; a < 3; a++) {
      this.pos[i * 3 + a] = p[a];
      this.vel[i * 3 + a] = p[3 + a];
    }
  }

  private grow(): void {
    const wider = <T extends Float64Array | Uint32Array>(a: T): T => {
      const b = new (a.constructor as new (n: number) => T)(a.length * 2);
      b.set(a);
      return b;
    };
    this.t0 = wider(this.t0);
    this.life = wider(this.life);
    this.scale = wider(this.scale);
    this.keys = wider(this.keys);
    this.pos = wider(this.pos);
    this.vel = wider(this.vel);
  }
}

/** Scale of a matrix as one number: the edge of the cube with the volume it gives a unit cube. */
export function matrixScale(m: Readonly<Mat4>): number {
  const det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5]);
  const s = Math.cbrt(Math.abs(det));
  return Number.isFinite(s) ? s : 0;
}

/** The matrix a fraction `f` of the way from `a` to `b`, neighbouring frames of a movement. */
export function betweenFrames(a: Readonly<Mat4>, b: Readonly<Mat4>, f: number): Readonly<Mat4> {
  if (a === b || f <= 0) return a;
  return a.map((v, i) => v + (b[i] - v) * f);
}

/** Areas of a mesh's triangles added up, for picking one by its area. */
const areas = new WeakMap<MeshData, Float64Array>();
function areaSums(mesh: MeshData): Float64Array {
  let sums = areas.get(mesh);
  if (!sums) {
    const { area, count } = surfaceTriangles(mesh);
    sums = new Float64Array(count);
    for (let t = 0, sum = 0; t < count; t++) sums[t] = sum += area[t];
    areas.set(mesh, sums);
  }
  return sums;
}

/** Points inside a mesh, from which VOLUME takes the places of birth (xyz each). */
const insides = new WeakMap<MeshData, Float64Array>();
const INSIDE_POINTS = 4096;
function insidePoints(mesh: MeshData): Float64Array {
  let points = insides.get(mesh);
  if (!points) {
    const settings = { ...PARTICLE_DEFAULTS, emit_from: 'VOLUME' as const, count: INSIDE_POINTS };
    points =
      scatterParticles({ mesh, settings, density: null, metric: null }).samples.points ?? new Float64Array(0);
    insides.set(mesh, points);
  }
  return points;
}

/** Why an emitter with these settings has no place to emit from, null when it has one. */
export function emissionProblem(s: EmitterSettings, mesh: MeshData | null): string | null {
  if (s.emit_from !== 'SURFACE' && s.emit_from !== 'VOLUME') return null;
  if (!mesh || !areaSums(mesh).length) return `emit_from ${s.emit_from} needs an object with a surface`;
  if (s.emit_from === 'VOLUME' && !insidePoints(mesh).length)
    return 'emit_from VOLUME needs a closed mesh that encloses a volume';
  return null;
}

/** A place of birth and the way out from there, in the object's space. */
const place = new Float64Array(6);
function birthPlace(
  s: EmitterSettings,
  mesh: MeshData | null,
  posed: MeshData | null,
  key: number,
  t0: number,
  fps: number,
): void {
  const u = hash01(key, 0, CH.PX);
  const v = hash01(key, 0, CH.PY);
  const w = hash01(key, 0, CH.PZ);
  let x = 0;
  let y = 0;
  let z = 0;
  let nx: number;
  let ny: number;
  let nz: number;
  const kind = s.emit_from;
  if ((kind === 'SURFACE' || kind === 'VOLUME') && mesh) {
    if (kind === 'SURFACE') {
      const sums = areaSums(mesh);
      const pick = hash01(key, 0, CH.TRI);
      // the areas of the unbent mesh choose the triangle: they do not change from frame to frame
      const same = !posed || posed.positions.length === mesh.positions.length;
      const tris = surfaceTriangles(same ? mesh : posed).verts;
      let lo = 0;
      if (same) {
        let hi = sums.length - 1;
        const want = pick * (sums[hi] ?? 0);
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (sums[mid] > want) hi = mid;
          else lo = mid + 1;
        }
      } else lo = Math.min(tris.length / 3 - 1, Math.floor((pick * tris.length) / 3));
      const p = (posed ?? mesh).positions;
      const a = tris[lo * 3] * 3;
      const b = tris[lo * 3 + 1] * 3;
      const c = tris[lo * 3 + 2] * 3;
      const flip = u + v > 1;
      const s1 = flip ? 1 - u : u;
      const s2 = flip ? 1 - v : v;
      const ux = p[b] - p[a];
      const uy = p[b + 1] - p[a + 1];
      const uz = p[b + 2] - p[a + 2];
      const wx = p[c] - p[a];
      const wy = p[c + 1] - p[a + 1];
      const wz = p[c + 2] - p[a + 2];
      x = p[a] + s1 * ux + s2 * wx;
      y = p[a + 1] + s1 * uy + s2 * wy;
      z = p[a + 2] + s1 * uz + s2 * wz;
      nx = uy * wz - uz * wy;
      ny = uz * wx - ux * wz;
      nz = ux * wy - uy * wx;
    } else {
      const points = insidePoints(mesh);
      const i = Math.floor(u * (points.length / 3)) * 3;
      x = points[i] ?? 0;
      y = points[i + 1] ?? 0;
      z = points[i + 2] ?? 0;
      nx = v - 0.5;
      ny = w - 0.5;
      nz = hash01(key, 0, CH.TRI) - 0.5;
    }
  } else if (kind === 'BOX') {
    nx = 2 * u - 1;
    ny = 2 * v - 1;
    nz = 2 * w - 1;
    x = nx * s.extent[0];
    y = ny * s.extent[1];
    z = nz * s.extent[2];
  } else {
    // around a circle (DISC) or on a ball
    let turn = u;
    if (s.arms > 0) turn = Math.floor(u * s.arms) / s.arms + (s.arm_speed * t0) / fps / (2 * Math.PI);
    const a = 2 * Math.PI * turn;
    const inner = 1 - s.fill;
    if (kind === 'DISC') {
      const r = s.arms > 0 ? 1 : Math.sqrt(inner * inner + v * (1 - inner * inner));
      nx = Math.cos(a);
      ny = Math.sin(a);
      nz = 0;
      x = nx * r * s.extent[0];
      y = ny * r * s.extent[1];
      z = (2 * w - 1) * s.extent[2];
    } else {
      const h = s.arms > 0 ? 0 : 2 * v - 1;
      const q = Math.sqrt(1 - h * h);
      nx = Math.cos(a) * q;
      ny = Math.sin(a) * q;
      nz = h;
      if (kind === 'SPHERE') {
        const r = s.arms > 0 ? 1 : Math.cbrt(inner * inner * inner + w * (1 - inner * inner * inner));
        x = nx * r * s.extent[0];
        y = ny * r * s.extent[1];
        z = nz * r * s.extent[2];
      }
    }
  }
  place[0] = x + s.offset[0];
  place[1] = y + s.offset[1];
  place[2] = z + s.offset[2];
  place[3] = nx;
  place[4] = ny;
  place[5] = nz;
}

const start = new Float64Array(6);
const flow = new Float64Array(3);

export class ParticleEmitter {
  private readonly state: ParticleState;
  /** Frames asked for already (their moments are looked up for every birth). */
  private momentFrame = NaN;
  private moment: EmitterMoment | null = null;
  private readonly parent: ParticleEmitter | null;
  /** Particles left out for want of room in the last `each`. */
  cut = 0;

  constructor(
    private readonly input: EmitterInput,
    depth = 0,
  ) {
    this.parent =
      input.parent && depth < MAX_SOURCE_DEPTH ? new ParticleEmitter(input.parent, depth + 1) : null;
    this.state = {
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      age: 0,
      life01: 0,
      lying: 0,
      key: 0,
      scale: 1,
      settings: input.at(0).settings,
    };
  }

  private at(frame: number): EmitterMoment {
    if (frame !== this.momentFrame) {
      this.moment = this.input.at(frame);
      this.momentFrame = frame;
    }
    return this.moment!;
  }

  /** Where the emitter is at a moment between frames. */
  matrixAt(frame: number): Readonly<Mat4> {
    const f = Math.floor(frame);
    const a = this.input.at(f).matrix;
    return frame > f ? betweenFrames(a, this.input.at(f + 1).matrix, frame - f) : a;
  }

  /** Longest life (frames) of a particle that may be alive at `frame`. */
  private reach(frame: number): number {
    const { fps } = this.input;
    let reach = 0;
    // a shrinking emitter leaves particles that live longer than those it makes now
    for (let i = 0; i < 6; i++) {
      let longest = 0;
      const from = Math.floor(frame - reach);
      for (const f of reach > 0 ? [from, (from + frame) >> 1, Math.floor(frame)] : [Math.floor(frame)]) {
        const m = this.at(f);
        longest = Math.max(longest, m.settings.lifetime * Math.sqrt(this.scaleAt(f, m)) * fps);
      }
      if (longest <= reach) break;
      reach = longest;
    }
    return reach;
  }

  /** Scale of what is born at a frame: the emitter's, or its parent's. */
  private scaleAt(frame: number, m = this.at(frame)): number {
    return matrixScale(m.matrix);
  }

  /** Calls `visit` with every particle alive at `frame`; `now` is reused from call to call. */
  each(frame: number, visit: (now: Readonly<ParticleState>) => void): void {
    this.cut = 0;
    const births = this.births(frame - this.reach(frame), frame, frame);
    for (let i = 0; i < births.count; i++) if (this.fly(births, i, frame, frame)) visit(this.state);
  }

  // ---------------------------------------------------------------- births

  /**
   * The particles born from frame `from` to frame `to`. `now` is the frame shown: an emitter whose
   * particles `follow` it launches them all from where it is then.
   */
  private births(from: number, to: number, now: number): Births {
    const out = new Births();
    if (this.parent) this.bornFromParticles(out, from, to, now);
    else {
      this.bornByRate(out, from, to, now);
      this.bornInBursts(out, from, to, now);
    }
    return out;
  }

  private bornByRate(out: Births, from: number, to: number, now: number): void {
    const { key, fps, share } = this.input;
    for (let f = Math.floor(from); f <= Math.floor(to); f++) {
      const m = this.at(f);
      const s = m.settings;
      if (!(s.rate > 0)) continue;
      if ((s.frame_start !== null && f + 1 <= s.frame_start) || (s.frame_end !== null && f >= s.frame_end))
        continue;
      const slow = Math.sqrt(this.scaleAt(f, m));
      if (!(slow > 0)) continue;
      // as many as there is room for while they all live
      const alive = s.rate * s.lifetime;
      const room = Math.min(share, alive > MAX_EMITTER_PARTICLES ? MAX_EMITTER_PARTICLES / alive : 1);
      const frameKey = mix32(key ^ Math.imul(f, 0x2545f491));
      const n = Math.floor((s.rate * room) / fps / slow + hash01(frameKey, 0, CH.TIME));
      for (let k = 0; k < n; k++) {
        const particle = mix32(frameKey ^ Math.imul(k + 1, 0x9e3779b1));
        const t0 = f + (k + hash01(particle, 0, CH.TIME)) / n;
        if (t0 < from || t0 > to) continue;
        if ((s.frame_start !== null && t0 < s.frame_start) || (s.frame_end !== null && t0 >= s.frame_end))
          continue;
        if (!this.launch(out, t0, particle, now, null)) return;
      }
      if (room < share) this.cut += Math.round(alive * (1 - room));
    }
  }

  private bornInBursts(out: Births, from: number, to: number, now: number): void {
    const { key, share } = this.input;
    const { bursts } = this.at(Math.floor(to)).settings;
    bursts.forEach((b, j) => {
      const every = Math.max(0.1, b.every);
      const first = Math.max(0, Math.ceil((from - b.frame) / every));
      const last = Math.min(b.repeat - 1, Math.floor((to - b.frame) / every));
      const n = Math.floor(b.count * share + 0.5);
      for (let r = first; r <= last; r++) {
        const burstKey = mix32(key ^ Math.imul(j + 1, 0x6c8e9cf5) ^ Math.imul(r + 1, 0x2f7e15b3));
        for (let k = 0; k < n; k++)
          if (
            !this.launch(out, b.frame + r * every, mix32(burstKey ^ Math.imul(k + 1, 0x9e3779b1)), now, null)
          )
            return;
      }
    });
  }

  private bornFromParticles(out: Births, from: number, to: number, now: number): void {
    const parent = this.parent!;
    const { fps, key, share } = this.input;
    const source = this.at(Math.floor(to)).settings.source!;
    const others = parent.births(from - parent.reach(from), to, now);
    for (let i = 0; i < others.count; i++) {
      const base = mix32(others.keys[i] ^ key);
      const born = others.t0[i];
      let end = born + others.life[i] * fps;
      if (source.on === 'TRAIL') {
        const { settings: s } = this.at(Math.floor(Math.max(from, born)));
        if (!(s.rate > 0)) continue;
        const gap = (fps / (s.rate * share)) * Math.sqrt(others.scale[i]);
        const landed = parent.landing(others, i);
        if (landed >= 0) end = Math.min(end, born + landed * fps);
        for (let k = Math.max(0, Math.floor((from - born) / gap)); ; k++) {
          const particle = mix32(base ^ Math.imul(k + 1, 0x9e3779b1));
          const t0 = born + (k + hash01(particle, 0, CH.TIME)) * gap;
          if (born + k * gap > to || born + k * gap > end) break;
          if (t0 < from || t0 > to || t0 > end || !parent.fly(others, i, t0, now)) continue;
          if (!this.launch(out, t0, particle, now, parent.state)) return;
        }
        continue;
      }
      const landed = parent.landing(others, i);
      let at = end;
      if (source.on === 'HIT') {
        if (landed < 0) continue;
        at = born + landed * fps;
      } else if (landed >= 0 && parent.at(Math.floor(born)).settings.on_hit === 'DIE')
        at = Math.min(end, born + landed * fps);
      if (at > end || at < from || at > to || !parent.fly(others, i, at - 1e-6, now)) continue;
      const n = Math.floor(source.count * share + hash01(base, 1, CH.TIME));
      for (let k = 0; k < n; k++)
        if (!this.launch(out, at, mix32(base ^ Math.imul(k + 1, 0x9e3779b1)), now, parent.state)) return;
    }
  }

  /** Adds the particle `key` born at `t0`, from another particle or the emitter; false: no room left. */
  private launch(out: Births, t0: number, key: number, now: number, from: ParticleState | null): boolean {
    if (out.count >= MAX_EMITTER_PARTICLES) {
      this.cut++;
      return false;
    }
    const { mesh, posed, fps } = this.input;
    const f = Math.floor(t0);
    const m = this.at(f);
    const s = m.settings;
    const M = s.follow ? this.matrixAt(now) : this.matrixAt(t0);
    const scale = from ? from.scale : matrixScale(M);
    // directions keep their length: only the sizes of the effect grow with the emitter
    const inv = 1 / (matrixScale(M) || 1);
    const slow = Math.sqrt(scale);
    birthPlace(s, mesh, posed ?? null, key, t0, fps);
    const [x, y, z, nx, ny, nz] = place;
    const turnX = (a: number, b: number, c: number) => (M[0] * a + M[4] * b + M[8] * c) * inv;
    const turnY = (a: number, b: number, c: number) => (M[1] * a + M[5] * b + M[9] * c) * inv;
    const turnZ = (a: number, b: number, c: number) => (M[2] * a + M[6] * b + M[10] * c) * inv;
    if (from) {
      start[0] = from.x + turnX(x, y, z) * scale;
      start[1] = from.y + turnY(x, y, z) * scale;
      start[2] = from.z + turnZ(x, y, z) * scale;
    } else {
      start[0] = M[0] * x + M[4] * y + M[8] * z + M[12];
      start[1] = M[1] * x + M[5] * y + M[9] * z + M[13];
      start[2] = M[2] * x + M[6] * y + M[10] * z + M[14];
    }
    // the start velocity, tilted within its cone
    let [vx, vy, vz] = s.velocity;
    const v = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (s.spread > 0 && v > 0) {
      const cos = 1 - hash01(key, 0, CH.VX) * (1 - Math.cos(s.spread));
      const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
      const a = 2 * Math.PI * hash01(key, 0, CH.VY);
      vx /= v;
      vy /= v;
      vz /= v;
      // two directions across it
      let ax = -vy;
      let ay = vx;
      let l = Math.sqrt(ax * ax + ay * ay);
      if (l < 1e-6) {
        ax = 1;
        ay = 0;
        l = 1;
      }
      ax /= l;
      ay /= l;
      const bx = -vz * ay;
      const by = vz * ax;
      const bz = vx * ay - vy * ax;
      const c = Math.cos(a) * sin;
      const d = Math.sin(a) * sin;
      const ox = vx * cos + ax * c + bx * d;
      const oy = vy * cos + ay * c + by * d;
      vz = (vz * cos + bz * d) * v;
      vx = ox * v;
      vy = oy * v;
    }
    const n = s.speed / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    const share = (1 - s.speed_random * hash01(key, 0, CH.SPEED)) * slow;
    const a = (vx + nx * n) * share;
    const b = (vy + ny * n) * share;
    const c = (vz + nz * n) * share;
    start[3] = turnX(a, b, c);
    start[4] = turnY(a, b, c);
    start[5] = turnZ(a, b, c);
    if (s.inherit_velocity) {
      const k = s.inherit_velocity;
      if (from) {
        start[3] += from.vx * k;
        start[4] += from.vy * k;
        start[5] += from.vz * k;
      } else if (!s.follow) {
        const p = m.matrix;
        const q = this.input.at(f + 1).matrix;
        start[3] += (q[12] - p[12]) * fps * k;
        start[4] += (q[13] - p[13]) * fps * k;
        start[5] += (q[14] - p[14]) * fps * k;
      }
    }
    const life = s.lifetime * (1 - s.lifetime_random * hash01(key, 0, CH.LIFE)) * slow;
    if (life > 0 && Number.isFinite(start[0] + start[1] + start[2] + start[3] + start[4] + start[5]))
      out.add(t0, life, scale, key, start);
    return true;
  }

  // ---------------------------------------------------------------- flights

  /** Position and velocity of the piece of flight in `piece`, `t` seconds after its start. */
  private along(t: number): void {
    const p = this.piece;
    const o = this.out;
    const k = p[9];
    if (k > 1e-6) {
      const e = -Math.expm1(-k * t);
      for (let a = 0; a < 3; a++) {
        const end = p[6 + a];
        o[a] = p[a] + end * t + ((p[3 + a] - end) * e) / k;
        o[3 + a] = end + (p[3 + a] - end) * (1 - e);
      }
    } else
      for (let a = 0; a < 3; a++) {
        const g = p[6 + a];
        o[a] = p[a] + p[3 + a] * t + 0.5 * g * t * t;
        o[3 + a] = p[3 + a] + g * t;
      }
  }

  /**
   * The piece of flight being solved: start position and velocity, final velocity (with drag) or
   * acceleration (without), drag; and what `along` gives.
   */
  private readonly piece = new Float64Array(10);
  private readonly out = new Float64Array(6);

  /** Height of the ground below (or at) a point of a flight, −Infinity where there is none. */
  private groundAt(s: EmitterSettings, x: number, y: number, z: number): number {
    if (s.collide === 'PLANE') return s.ground;
    const m = this.input.cover;
    return m ? smoothCoverAt(m, x - m.slantX * z, y - m.slantY * z) : -Infinity;
  }

  /** Seconds after the start of `piece`, at most `most`, at which it meets the ground; −1: not. */
  private meets(s: EmitterSettings, most: number): number {
    const p = this.piece;
    const o = this.out;
    const clear = (t: number) => {
      this.along(t);
      return o[2] - this.groundAt(s, o[0], o[1], o[2]);
    };
    // started below what the map shows (under a roof): nothing to land on
    if (clear(0) < -1e-6) return -1;
    if (s.collide === 'PLANE') {
      if (!(p[8] < 0) && !(p[5] < 0)) return -1;
      if (clear(most) >= 0) return -1;
      // down from the top of its path the height only falls
      let lo = 0;
      if (p[5] > 0) {
        const k = p[9];
        lo = k > 1e-6 ? Math.log1p(-p[5] / p[8]) / k : -p[5] / p[8];
        if (!(lo >= 0)) lo = 0;
      }
      return this.between(clear, Math.min(lo, most), most);
    }
    // over uneven ground: along the flight in steps, then closer where it goes below
    const steps = 48;
    let before = 0;
    for (let i = 1; i <= steps; i++) {
      const t = (most * i) / steps;
      if (clear(t) < 0) return this.between(clear, before, t);
      before = t;
    }
    return -1;
  }

  /** Where `f` falls below 0 between `lo` and `hi` (f(lo) ≥ 0 > f(hi)). */
  private between(f: (t: number) => number, lo: number, hi: number): number {
    for (let i = 0; i < 26 && hi - lo > 1e-5; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) >= 0) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** Loads the flight of birth `i` into `piece`. */
  private begin(b: Births, i: number, s: EmitterSettings): void {
    const p = this.piece;
    const slow = Math.sqrt(b.scale[i]) || 1;
    const k = s.drag / slow;
    const g = this.input.gravity;
    for (let a = 0; a < 3; a++) {
      p[a] = b.pos[i * 3 + a];
      p[3 + a] = b.vel[i * 3 + a];
      const pull = g[a] * s.gravity;
      p[6 + a] = k > 1e-6 ? s.wind[a] + pull / k : pull;
    }
    p[9] = k;
  }

  private settingsOf(b: Births, i: number): EmitterSettings {
    return this.at(Math.floor(b.t0[i])).settings;
  }

  /** Seconds after its birth at which particle `i` first meets the ground, −1: it does not. */
  private landing(b: Births, i: number): number {
    const s = this.settingsOf(b, i);
    if (s.collide === 'NONE') return -1;
    this.begin(b, i, s);
    return this.meets(s, b.life[i]);
  }

  /** Works out particle `i` at `frame` into `state`; false: it is not there (yet, or any more). */
  private fly(b: Births, i: number, frame: number, now: number): boolean {
    const { fps } = this.input;
    const age = (frame - b.t0[i]) / fps;
    const life = b.life[i];
    if (!(age >= 0) || !(age < life)) return false;
    const s = this.settingsOf(b, i);
    const st = this.state;
    const key = b.keys[i];
    const scale = b.scale[i];
    const slow = Math.sqrt(scale) || 1;
    this.begin(b, i, s);
    const p = this.piece;
    const o = this.out;
    let left = age;
    let lying = 0;
    let resting = false;
    if (s.collide !== 'NONE')
      for (let hits = 1; ; hits++) {
        const t = this.meets(s, left);
        if (t < 0) break;
        if (s.on_hit === 'DIE') return false;
        this.along(t);
        left -= t;
        const ground = this.groundAt(s, o[0], o[1], o[2]);
        const up = -o[5] * s.bounce;
        p[0] = o[0];
        p[1] = o[1];
        p[2] = ground > -Infinity ? ground : o[2];
        p[3] = o[3] * (1 - s.friction);
        p[4] = o[4] * (1 - s.friction);
        p[5] = up;
        if (s.on_hit === 'STICK' || hits >= MAX_BOUNCES || up < REST_SPEED * slow) {
          resting = true;
          lying = left;
          break;
        }
      }
    if (resting) {
      o[0] = p[0];
      o[1] = p[1];
      o[2] = p[2];
      o[3] = o[4] = o[5] = 0;
    } else this.along(left);
    // how long it was carried about by the air
    const aloft = age - lying;
    if (s.turbulence > 0) {
      const size = s.turbulence_size * scale;
      const t = b.t0[i] / fps;
      // where it would be in air that moves along with it
      const k = p[9];
      const wx = k > 1e-6 ? p[6] : s.wind[0];
      const wy = k > 1e-6 ? p[7] : s.wind[1];
      const wz = k > 1e-6 ? p[8] : s.wind[2];
      const T = t + aloft;
      swirl(
        (o[0] - wx * T) / size,
        (o[1] - wy * T) / size,
        (o[2] - wz * T) / size,
        T * s.turbulence_speed,
        this.input.key,
        flow,
      );
      const strength = s.turbulence * slow;
      const reach = strength * aloft;
      for (let a = 0; a < 3; a++) {
        o[a] += flow[a] * reach;
        if (!resting) o[3 + a] += flow[a] * strength;
      }
    }
    if (s.orbit !== 0 || s.pull !== 0) this.turn(s, b.t0[i], now, aloft / slow, 1 / slow, resting);
    if (s.sway > 0) {
      const a = 2 * Math.PI * hash01(key, 0, CH.SWAY);
      const w = (2 * Math.PI * s.sway_rate) / slow;
      const phase = w * aloft + a * 7;
      const amp = s.sway * scale;
      const side = (Math.sin(phase) - Math.sin(a * 7)) * amp;
      o[0] += Math.cos(a) * side;
      o[1] += Math.sin(a) * side;
      if (!resting) {
        const speed = Math.cos(phase) * amp * w;
        o[3] += Math.cos(a) * speed;
        o[4] += Math.sin(a) * speed;
      }
    }
    if (s.collide !== 'NONE') {
      const ground = this.groundAt(s, o[0], o[1], o[2] + 0.05);
      if (o[2] < ground && ground - o[2] < 1) o[2] = ground;
    }
    if (!Number.isFinite(o[0] + o[1] + o[2])) return false;
    st.x = o[0];
    st.y = o[1];
    st.z = o[2];
    st.vx = o[3];
    st.vy = o[4];
    st.vz = o[5];
    st.age = age;
    st.life01 = age / life;
    st.lying = lying;
    st.key = key;
    st.scale = scale;
    st.settings = s;
    return true;
  }

  /** Turns the point in `out` about the emitter's Z axis and draws it towards it, for `t` seconds. */
  private turn(s: EmitterSettings, t0: number, now: number, t: number, rate: number, resting: boolean): void {
    const o = this.out;
    const M = s.follow ? this.matrixAt(now) : this.matrixAt(t0);
    const l = Math.sqrt(M[8] * M[8] + M[9] * M[9] + M[10] * M[10]) || 1;
    const ax = M[8] / l;
    const ay = M[9] / l;
    const az = M[10] / l;
    const x = o[0] - M[12];
    const y = o[1] - M[13];
    const z = o[2] - M[14];
    const h = x * ax + y * ay + z * az;
    const rx = x - h * ax;
    const ry = y - h * ay;
    const rz = z - h * az;
    const near = Math.exp(-s.pull * t);
    const c = Math.cos(s.orbit * t) * near;
    const d = Math.sin(s.orbit * t) * near;
    // axis × r, a quarter turn on
    const qx = ay * rz - az * ry;
    const qy = az * rx - ax * rz;
    const qz = ax * ry - ay * rx;
    const nx = rx * c + qx * d;
    const ny = ry * c + qy * d;
    const nz = rz * c + qz * d;
    o[0] = M[12] + h * ax + nx;
    o[1] = M[13] + h * ay + ny;
    o[2] = M[14] + h * az + nz;
    if (resting) return;
    o[3] += ((ay * nz - az * ny) * s.orbit - nx * s.pull) * rate;
    o[4] += ((az * nx - ax * nz) * s.orbit - ny * s.pull) * rate;
    o[5] += ((ax * ny - ay * nx) * s.orbit - nz * s.pull) * rate;
  }
}

/**
 * Random stream of an emitter from its seed, its object's name and its own: names, not ids, so that a
 * scene made again by the same steps looks the same, and a copy of a torch burns differently.
 */
export function emitterKey(seed: number, owner: string, name: string): number {
  let h = 0x811c9dc5;
  for (const text of [owner, '\u0000', name])
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return streamKey(seed, h >>> 0);
}

/** Area of a mesh's surface (its own units, squared). */
export function surfaceArea(mesh: MeshData): number {
  return areaSums(mesh).at(-1) ?? 0;
}
