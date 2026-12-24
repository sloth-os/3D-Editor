import type { Mat4, Vec3 } from '../math/types';
import type { ForceFieldData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { docChangeToken } from '../doc/change-token';
import { FrameState } from '../eval/frame-state';
import { frameInput } from '../eval/frame-input';
import { streamKey } from '../instancing/random';
import { animationInputsKey } from '../physics/rigid-body';
import { gradientNoise } from './noise';

/*
 * The air of a scene and what pushes in it: objects with a force field (`ObjectData.force_field`).
 *
 *   WIND        moving air, along the object's +Z axis, with gusts that travel with it. Cloth, ropes, particles
 *               with drag and rigid bodies are carried by it; hair and scarves on bone chains ask windAt.
 *   FORCE       pushes away from the object (negative: draws to it)
 *   VORTEX      pushes round the object's Z axis
 *   TURBULENCE  swirls that change with time
 *   DRAG        slows what moves
 *
 * All of it is a function of place and time, so every simulation meets the same gust at the same moment.
 */

/** Size of the gusts of a WIND that names none (m). */
const GUST_SIZE = 9;

interface Field {
  data: ForceFieldData;
  /** Its place, and the direction of its Z axis. */
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  key: number;
}

const N = new Float64Array(4);

/** The fields of a scene at one moment. */
export class Air {
  /** Whether air moves anywhere, and whether anything else pushes. */
  readonly blows: boolean;
  readonly pushes: boolean;

  constructor(
    private readonly fields: readonly Field[],
    /** Seconds since frame 0. */
    readonly seconds: number,
  ) {
    this.blows = fields.some((f) => f.data.type === 'WIND');
    this.pushes = fields.some((f) => f.data.type !== 'WIND');
  }

  /** The speed of the air at a point of the world (m/s), into `out`. `steady`: without gusts. */
  wind(x: number, y: number, z: number, out: Vec3 | Float64Array, steady = false): void {
    let [wx, wy, wz] = [0, 0, 0];
    for (const f of this.fields) {
      if (f.data.type !== 'WIND') continue;
      const speed = f.data.strength * reach(f, x, y, z);
      if (speed === 0) continue;
      let k = 1;
      let side = 0;
      let lift = 0;
      if (f.data.noise > 0 && !steady) {
        const size = f.data.size > 0 ? f.data.size : GUST_SIZE;
        // gusts travel with the wind: what is seen here reaches the next tree a moment later
        const run = f.data.strength * this.seconds;
        const [px, py, pz] = [(x - f.dx * run) / size, (y - f.dy * run) / size, (z - f.dz * run) / size];
        const change = this.seconds * 0.11;
        gradientNoise(px, py, pz + change, f.key, N);
        let gust = 1.15 * N[0];
        gradientNoise(px * 0.23 + 7.7, py * 0.23, pz * 0.23 - change, f.key ^ 0x51, N);
        gust += 0.9 * N[0];
        gradientNoise(px * 2.9, py * 2.9 + change, pz * 2.9, f.key ^ 0xa3, N);
        gust += 0.4 * N[0];
        side = 0.5 * N[1] * f.data.noise;
        lift = 0.35 * N[2] * f.data.noise;
        k = Math.max(0.05, 1 + f.data.noise * gust);
      }
      // across the wind, level where the wind is level
      const h = Math.hypot(f.dx, f.dy);
      const [sx, sy] = h > 1e-3 ? [-f.dy / h, f.dx / h] : [1, 0];
      wx += speed * (k * f.dx + side * sx);
      wy += speed * (k * f.dy + side * sy);
      wz += speed * (k * f.dz + lift);
    }
    out[0] = wx;
    out[1] = wy;
    out[2] = wz;
  }

  /** What else pushes at a point on something of the velocity (vx, vy, vz): an acceleration (m/s²), into `out`. */
  push(x: number, y: number, z: number, vx: number, vy: number, vz: number, out: Vec3 | Float64Array): void {
    let [ax, ay, az] = [0, 0, 0];
    for (const f of this.fields) {
      const d = f.data;
      if (d.type === 'WIND') continue;
      const s = d.strength * reach(f, x, y, z);
      if (s === 0) continue;
      const [rx, ry, rz] = [x - f.x, y - f.y, z - f.z];
      if (d.type === 'FORCE') {
        const l = Math.sqrt(rx * rx + ry * ry + rz * rz);
        if (l < 1e-6) continue;
        ax += (s * rx) / l;
        ay += (s * ry) / l;
        az += (s * rz) / l;
      } else if (d.type === 'VORTEX') {
        const [cx, cy, cz] = [f.dy * rz - f.dz * ry, f.dz * rx - f.dx * rz, f.dx * ry - f.dy * rx];
        const l = Math.sqrt(cx * cx + cy * cy + cz * cz);
        if (l < 1e-6) continue;
        ax += (s * cx) / l;
        ay += (s * cy) / l;
        az += (s * cz) / l;
      } else if (d.type === 'TURBULENCE') {
        const size = Math.max(0.01, d.size > 0 ? d.size : 1);
        const t = this.seconds * (d.flow || 0.5);
        gradientNoise(x / size, y / size, z / size + t, f.key, N);
        ax += s * 1.6 * N[0];
        gradientNoise(x / size + 31.4, y / size + t, z / size, f.key ^ 0x7, N);
        ay += s * 1.6 * N[0];
        gradientNoise(x / size + t, y / size, z / size - 17.3, f.key ^ 0x1f, N);
        az += s * 1.6 * N[0];
      } else {
        ax -= s * vx;
        ay -= s * vy;
        az -= s * vz;
      }
    }
    out[0] = ax;
    out[1] = ay;
    out[2] = az;
  }
}

/** Share of a field's strength at a point: its fall-off and its end. */
function reach(f: Field, x: number, y: number, z: number): number {
  const { distance_max: most, falloff_power: power } = f.data;
  if (!(most > 0) && !(power > 0)) return 1;
  const l = Math.hypot(x - f.x, y - f.y, z - f.z);
  let k = power > 0 ? 1 / Math.pow(Math.max(1, l), power) : 1;
  if (most > 0) k *= l >= most ? 0 : Math.min(1, 4 * (1 - l / most));
  return k;
}

/** The fields of a document, at any frame. */
export class SceneAir {
  private readonly frames = new Map<number, Air>();

  constructor(
    private readonly doc: SceneDoc,
    /** The objects that have one. */
    readonly ids: readonly string[],
    /** Changes when a field may be another one at some frame. */
    readonly key: string,
    private readonly fps: number,
  ) {}

  at(frame: number): Air {
    let air = this.frames.get(frame);
    if (!air) {
      air = airOf(new FrameState(this.doc, frame), this.ids, this.fps);
      if (this.frames.size >= 600) this.frames.clear();
      this.frames.set(frame, air);
    }
    return air;
  }
}

/** The fields of objects `ids` as the state of a frame has them. */
export function airOf(fs: FrameState, ids: readonly string[], fps: number): Air {
  const fields: Field[] = [];
  for (const id of ids) {
    const o = fs.byId.get(id);
    const data = o?.force_field;
    const m: Mat4 | null = data ? fs.world(id) : null;
    if (!data || !m || !Number.isFinite(data.strength)) continue;
    const l = Math.hypot(m[8], m[9], m[10]) || 1;
    fields.push({
      data,
      x: m[12],
      y: m[13],
      z: m[14],
      dx: m[8] / l,
      dy: m[9] / l,
      dz: m[10] / l,
      key: streamKey(data.seed, 0x3157),
    });
  }
  return new Air(fields, fs.frame / fps);
}

const known = new WeakMap<object, { token: string | null; air: SceneAir | null }>();

/** The air of a document; null when nothing in it has a force field. */
export function sceneAir(doc: SceneDoc): SceneAir | null {
  const owner = doc.ydoc ?? doc;
  const token = docChangeToken(doc);
  const kept = known.get(owner);
  if (kept && token !== null && kept.token === token) return kept.air;
  const ids = [...frameInput(doc).rawById.values()].filter((o) => o.force_field).map((o) => o.id);
  let air: SceneAir | null = null;
  if (ids.length) {
    const fps = doc.getScene().fps || 24;
    const key = `${animationInputsKey(doc, ids)}/${fps}`;
    air = kept?.air?.key === key ? kept.air : new SceneAir(doc, ids, key, fps);
  }
  known.set(owner, { token, air });
  return air;
}

/**
 * The speed of the air (m/s, world axes) at a point of the world and a frame, which may lie between two: what
 * hair, scarves and leaves that are not simulated can lean on. [0, 0, 0] in a scene without wind.
 */
export function windAt(doc: SceneDoc, point: Readonly<Vec3>, frame: number): Vec3 {
  const out: Vec3 = [0, 0, 0];
  sceneAir(doc)?.at(frame).wind(point[0], point[1], point[2], out);
  return out;
}
