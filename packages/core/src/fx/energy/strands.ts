import type { Mat4, Vec3 } from '../../math/types';
import { invert4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import { createMesh, type MeshData } from '../../mesh/types';

/*
 * Lines of light as a mesh: a bright core as a thin tube, and round it a glow of three ribbons that cross in
 * the line and fade towards their edges, so that it looks soft from every side. The strength at a place is
 * the alpha of its vertex colour; the colours are those of the two materials (slot 0 core, slot 1 glow).
 */

export interface StrandPoint {
  p: Vec3;
  /** Radius of the core (m). */
  r: number;
  /** Strength, 0…1. */
  a: number;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vec3): Vec3 | null => {
  const l = Math.hypot(...v);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null;
};

/** Any direction square to `t`. */
export function squareTo(t: Vec3): Vec3 {
  return unit(cross(t, Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]))!;
}

const SIDES = 5;
const TAU = Math.PI * 2;

export class StrandMesh {
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];
  private readonly faces: number[][] = [];
  private readonly slots: number[] = [];

  /** Adds a line. `glow`: how far the glow reaches, in radii of the core; 0: none. `core`: whether it has one. */
  add(points: readonly StrandPoint[], glow: number, glowStrength: number, core = true): void {
    const n = points.length;
    if (n < 2) return;
    let side: Vec3 | null = null;
    const start = this.positions.length / 3;
    const row = (core ? SIDES : 0) + (glow > 0 ? 13 : 0);
    if (!row) return;
    let gone = 0;
    for (let i = 0; i < n; i++) {
      const { p, r, a } = points[i];
      if (i) gone += Math.hypot(...sub(p, points[i - 1].p));
      // (a glow that began at once would show the flat end of its band)
      const begins = r * glow > 0 ? Math.min(1, gone / (r * glow)) ** 1.5 : 1;
      const t = unit(sub(points[Math.min(n - 1, i + 1)].p, points[Math.max(0, i - 1)].p)) ?? [0, 0, 1];
      // the sides turn as little as they can along the line
      if (side) {
        const d = side[0] * t[0] + side[1] * t[1] + side[2] * t[2];
        side = unit([side[0] - t[0] * d, side[1] - t[1] * d, side[2] - t[2] * d]);
      }
      side ??= squareTo(t);
      const up = cross(t, side);
      const put = (angle: number, far: number, alpha: number) => {
        const [c, s] = [Math.cos(angle) * far, Math.sin(angle) * far];
        for (let k = 0; k < 3; k++) this.positions.push(p[k] + side![k] * c + up[k] * s);
        this.colors.push(1, 1, 1, alpha);
      };
      if (core) for (let k = 0; k < SIDES; k++) put((k / SIDES) * TAU, r, a);
      if (glow > 0) {
        put(0, 0, a * glowStrength * begins);
        // light falls off steeply, then slowly
        for (let k = 0; k < 6; k++) put((k / 6) * TAU, r * glow * 0.3, a * glowStrength * 0.36 * begins);
        for (let k = 0; k < 6; k++) put((k / 6) * TAU, r * glow, 0);
      }
    }
    for (let i = 0; i + 1 < n; i++) {
      if (points[i].a <= 0 && points[i + 1].a <= 0) continue;
      const a = start + i * row;
      const b = a + row;
      if (core)
        for (let k = 0; k < SIDES; k++) {
          const l = (k + 1) % SIDES;
          this.face([a + k, a + l, b + l, b + k], 0);
        }
      if (glow > 0) {
        const o = core ? SIDES : 0;
        for (let k = 1; k <= 6; k++) {
          this.face([a + o, a + o + k, b + o + k, b + o], 1);
          this.face([a + o + k, a + o + k + 6, b + o + k + 6, b + o + k], 1);
        }
      }
    }
  }

  /** A band between two lines of points of the same number. */
  band(one: readonly Vec3[], other: readonly Vec3[], strong: readonly number[]): void {
    const start = this.positions.length / 3;
    const across = 5;
    one.forEach((p, i) => {
      for (let k = 0; k <= across; k++) {
        const u = k / across;
        this.positions.push(...p.map((v, c) => v + (other[i][c] - v) * u));
        this.colors.push(1, 1, 1, strong[i] * u ** 2.2);
      }
    });
    for (let i = 0; i + 1 < one.length; i++)
      for (let k = 0; k < across; k++) {
        const v = start + i * (across + 1) + k;
        this.face([v, v + 1, v + across + 2, v + across + 1], 1);
      }
  }

  private face(f: number[], slot: number) {
    this.faces.push(f);
    this.slots.push(slot);
  }

  /** The mesh; its points are metres from the origin of an object with the matrix `world`, along the axes of the world. */
  mesh(world: Mat4): MeshData {
    const inv = invert4([...world.slice(0, 12), 0, 0, 0, 1] as unknown as Mat4);
    const p = this.positions;
    if (inv)
      for (let i = 0; i < p.length; i += 3) {
        const v = transformPoint3(inv, [p[i], p[i + 1], p[i + 2]]);
        p[i] = v[0];
        p[i + 1] = v[1];
        p[i + 2] = v[2];
      }
    return createMesh({
      positions: p,
      colors: this.colors,
      faces: this.faces,
      faceMaterials: this.slots,
      faceSmooth: this.faces.map(() => true),
    });
  }
}
