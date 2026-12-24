import type { Vec3 } from '../../math/types';
import type { BoneData, VertexGroupData } from '../../doc/types';
import type { MeshData } from '../../mesh/types';
import { vertexGroupWeights } from '../../mesh/shape-keys';
import { groupOf, joined, sheet, type Sheet } from './shapes';

/*
 * Clothes that hang and fly: a coat, a cape, a skirt, a scarf. Cut round the body of a figure as it stands
 * without a pose (its skinned meshes, in the space of its armature), with room to move; the bones carry the
 * part that sits on the body and the rest is cloth.
 */

export const GARMENTS = ['COAT', 'CAPE', 'SKIRT', 'SCARF'] as const;
export type GarmentKind = (typeof GARMENTS)[number];

export interface GarmentCut {
  kind: GarmentKind;
  /** Where it ends: 0 at the waist (a cape: the neck) … 1 at the ankles. */
  length: number;
  /** Metres its hem stands off the body. */
  width: number;
  /** Size of its faces (m). */
  size: number;
  collar: boolean;
}

export interface GarmentMade extends Sheet {
  groups: VertexGroupData[];
}

export interface FigureBody {
  bones: readonly BoneData[];
  parts: readonly { mesh: MeshData; groups: readonly VertexGroupData[] }[];
}

/** Weights of a garment's points by bone. */
type Weights = Map<string, Float32Array>;

/** The points of a body with the bones that carry them. */
interface Flesh {
  n: number;
  p: number[];
  /** For each point its bones and their shares. */
  weights: [string, number][][];
  /** Its strongest bone, and whether that is one of an arm. */
  arm: boolean[];
  head: boolean[];
}

const ARM = /^(upper_arm|forearm|hand|thumb|index|middle|ring|pinky|finger|palm|elbow)/;
const HEAD = /^(head|jaw|eye|gaze|lid)/;

function fleshOf(b: FigureBody): Flesh {
  const out: Flesh = { n: 0, p: [], weights: [], arm: [], head: [] };
  for (const { mesh, groups } of b.parts) {
    const n = mesh.positions.length / 3;
    const own: [string, number][][] = Array.from({ length: n }, () => []);
    for (const g of groups) vertexGroupWeights(g, n).forEach((w, i) => w > 0 && own[i].push([g.name, w]));
    for (let i = 0; i < n; i++) {
      if (!own[i].length) continue;
      out.p.push(mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]);
      out.weights.push(own[i]);
      let best = own[i][0];
      for (const w of own[i]) if (w[1] > best[1]) best = w;
      out.arm.push(ARM.test(best[0]));
      out.head.push(HEAD.test(best[0]));
      out.n++;
    }
  }
  return out;
}

/** The outline of a body at a height: how far it reaches in each direction from (cx, cy), without hollows. */
const TURNS = 48;
type Outline = Float64Array;

function outlineAt(f: Flesh, z: number, thick: number, cy: number, arms: boolean): Outline | null {
  const support = new Float64Array(TURNS).fill(-Infinity);
  let any = false;
  for (let i = 0; i < f.n; i++) {
    if (Math.abs(f.p[i * 3 + 2] - z) > thick || (f.arm[i] && !arms) || f.head[i]) continue;
    any = true;
    for (let a = 0; a < TURNS; a++) {
      const t = (a / TURNS) * 2 * Math.PI;
      const d = f.p[i * 3] * Math.cos(t) + (f.p[i * 3 + 1] - cy) * Math.sin(t);
      if (d > support[a]) support[a] = d;
    }
  }
  return any ? support : null;
}

/** The outline of the neck itself, where it leaves the shoulders. */
function neckOutline(f: Flesh, neck: BoneData, cy: number): Outline | null {
  const support = new Float64Array(TURNS).fill(-Infinity);
  const [z0, z1] = [neck.head[2], neck.tail[2]];
  let any = false;
  for (let i = 0; i < f.n; i++) {
    const t = (f.p[i * 3 + 2] - z0) / (z1 - z0);
    const own = f.weights[i].find(([b]) => b === 'neck')?.[1] ?? 0;
    if (own < 0.6 || t < 0.1 || t > 0.75) continue;
    any = true;
    for (let a = 0; a < TURNS; a++) {
      const w = (a / TURNS) * 2 * Math.PI;
      const d = f.p[i * 3] * Math.cos(w) + (f.p[i * 3 + 1] - cy) * Math.sin(w);
      if (d > support[a]) support[a] = d;
    }
  }
  return any ? support : null;
}

/** Height of the body over a place, from the points within `near` metres of it. */
function topAt(f: Flesh, x: number, y: number, near: number): number {
  let top = -Infinity;
  for (let i = 0; i < f.n; i++)
    if (!f.head[i] && (f.p[i * 3] - x) ** 2 + (f.p[i * 3 + 1] - y) ** 2 < near * near)
      top = Math.max(top, f.p[i * 3 + 2]);
  return top;
}

/** Distance from the middle to the outline in a direction. */
function reachOf(o: Outline, angle: number): number {
  let r = Infinity;
  for (let a = 0; a < TURNS; a++) {
    const c = Math.cos(angle - (a / TURNS) * 2 * Math.PI);
    if (c > 0.05) r = Math.min(r, Math.max(0.01, o[a]) / c);
  }
  return r;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The weights of the nearest points of the body, evened out over the garment. */
function carry(s: Sheet, f: Flesh, use: (i: number, z: number) => boolean, rounds: number): Weights {
  const p = s.mesh.positions;
  const n = p.length / 3;
  let own: Map<string, number>[] = [];
  for (let i = 0; i < n; i++) {
    const [x, y, z] = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
    // the few nearest, by their nearness
    const near: [number, number][] = [];
    for (let k = 0; k < f.n; k++) {
      if (!use(k, z)) continue;
      const d = (f.p[k * 3] - x) ** 2 + (f.p[k * 3 + 1] - y) ** 2 + (f.p[k * 3 + 2] - z) ** 2;
      if (near.length < 6 || d < near[near.length - 1][0]) {
        near.push([d, k]);
        near.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        if (near.length > 6) near.pop();
      }
    }
    const m = new Map<string, number>();
    for (const [d, k] of near)
      for (const [name, w] of f.weights[k]) m.set(name, (m.get(name) ?? 0) + w / (1e-5 + d));
    own.push(m);
  }
  const next: number[][] = Array.from({ length: n }, () => []);
  for (const face of s.mesh.faces)
    face.forEach((a, k) => {
      const b = face[(k + 1) % face.length];
      next[a].push(b);
      next[b].push(a);
    });
  const even = (m: Map<string, number>): Map<string, number> => {
    let sum = 0;
    for (const w of m.values()) sum += w;
    return new Map([...m].map(([k, w]) => [k, w / (sum || 1)]));
  };
  own = own.map(even);
  for (let r = 0; r < rounds; r++)
    own = own.map((m, i) => {
      const out = new Map(m);
      for (const j of next[i])
        for (const [k, w] of own[j]) out.set(k, (out.get(k) ?? 0) + w / next[i].length);
      return even(out);
    });
  const groups = new Map<string, Float32Array>();
  own.forEach((m, i) => {
    // the four strongest
    const top = [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 4);
    const sum = top.reduce((q, t) => q + t[1], 0) || 1;
    for (const [name, w] of top) {
      if (w / sum < 0.01) continue;
      let g = groups.get(name);
      if (!g) groups.set(name, (g = new Float32Array(n)));
      g[i] = w / sum;
    }
  });
  return groups;
}

/** Room between the body and what sits on it (m). */
const ROOM = 0.022;
const FRONT = -Math.PI / 2;

/** Cuts a garment for a figure; null when it has not the bones that would carry it. */
export function cutGarment(body: FigureBody, cut: GarmentCut): GarmentMade | null {
  const bone = new Map(body.bones.map((b) => [b.name, b]));
  const [hips, chest, neck, head] = ['hips', 'chest', 'neck', 'head'].map((b) => bone.get(b));
  const foot = bone.get('foot.L') ?? bone.get('foot.R');
  const arm = bone.get('upper_arm.L');
  if (!hips || !chest || !neck || !head || !foot) return null;
  const f = fleshOf(body);
  if (!f.n) return null;
  const waist = hips.tail[2];
  const ankle = foot.head[2];
  const throat = neck.head[2];
  const tall = throat - ankle;
  const shoulder = arm ? arm.head[2] : throat - 0.05;
  const cy = (hips.head[1] + chest.head[1]) / 2;

  if (cut.kind === 'SCARF') return scarf(f, neck, cut, cy);

  const cape = cut.kind === 'CAPE';
  const skirt = cut.kind === 'SKIRT';
  const from = cape ? throat : waist;
  const hem = from - (from - ankle) * Math.min(0.97, Math.max(0.05, cut.length));
  const start = skirt ? waist + 0.015 * tall : shoulder - 0.012 * tall;
  // outlines from there down, none narrower than the one before it where the cloth hangs from that
  const rows = Math.max(6, Math.min(70, Math.round((start - hem) / cut.size)));
  const outline: Outline[] = [];
  let last: Outline | null = null as Outline | null;
  const lowArms = shoulder - 0.045 * tall;
  for (let j = 0; j <= rows; j++) {
    const z = start + ((hem - start) * j) / rows;
    const here = outlineAt(f, z, 0.016 * tall, cy, cape || z > lowArms) ?? last;
    if (!here) return null;
    const o: Outline = Float64Array.from(here);
    if (last && (cape || z < waist)) for (let a = 0; a < TURNS; a++) o[a] = Math.max(o[a], last[a]);
    outline.push(o);
    last = o;
  }
  for (let r = 0; r < 2; r++)
    for (let j = 1; j < rows; j++)
      for (let a = 0; a < TURNS; a++)
        outline[j][a] = Math.max(
          outline[j][a],
          (outline[j - 1][a] + 2 * outline[j][a] + outline[j + 1][a]) / 4,
        );
  const wide =
    outline.reduce(
      (m, o) =>
        Math.max(
          m,
          o.reduce((x, y) => Math.max(x, y), 0),
        ),
      0,
    ) + cut.width;
  const columns = Math.max(24, Math.min(120, Math.round((2 * Math.PI * wide) / cut.size)));
  // over the shoulders: from the neck outwards, as high as the body is there; and the collar above that
  const throatLine = skirt ? null : neckOutline(f, neck, cy);
  const yoke = throatLine ? Math.max(4, Math.round((0.16 * tall) / cut.size)) : 0;
  const collar = throatLine && cut.collar ? 3 : 0;
  const flareFrom = cape ? shoulder : waist;
  const all = collar + yoke + rows;
  /** How far the front stands open at a height (radians to each side). */
  const opening = (z: number): number =>
    cape ? 0.28 + 0.5 * smooth(throat, shoulder - 0.12 * tall, z) : cut.kind === 'COAT' ? -0.1 : 0;
  const spin = (u: number, z: number): number => FRONT + opening(z) + u * (2 * Math.PI - 2 * opening(z));
  const heights = Array.from({ length: columns + 1 }, () => new Float64Array(yoke + 1));
  const lineHeight = throat - 0.006 * tall;
  if (throatLine)
    for (let i = 0; i <= columns; i++) {
      for (let q = 0; q <= yoke; q++) {
        const angle = spin(i / columns, throat - ((throat - start) * q) / yoke);
        const r = lerp(reachOf(throatLine, angle), reachOf(outline[0], angle), q / yoke);
        const top = topAt(f, Math.cos(angle) * r, cy + Math.sin(angle) * r, 0.02 * tall);
        heights[i][q] = Math.min(lineHeight, Math.max(start, top));
      }
      heights[i][0] = lineHeight;
      heights[i][yoke] = start;
      // it only falls from the neck outwards, and without steps
      for (let q = 1; q <= yoke; q++) heights[i][q] = Math.min(heights[i][q], heights[i][q - 1]);
      for (let r = 0; r < 3; r++)
        for (let q = 1; q < yoke; q++)
          heights[i][q] = Math.max(heights[i][q], (heights[i][q - 1] + heights[i][q + 1]) / 2 - 0.003 * tall);
    }
  const place = (u: number, v: number): Vec3 => {
    const row = Math.round(v * all);
    const lap = cut.kind === 'COAT' ? 0.016 * (0.5 - u) : 0;
    if (throatLine && row < collar + yoke) {
      const q = row - collar;
      const column = Math.round(u * columns);
      const z = q < 0 ? lineHeight - q * 0.014 * tall : heights[column][q];
      const angle = spin(u, q < 0 ? throat : throat - ((throat - start) * q) / yoke);
      const inner = reachOf(throatLine, angle);
      const r =
        q < 0
          ? inner + 0.006 - q * 0.0055 * tall
          : lerp(inner, reachOf(outline[0], angle), q / yoke) + ROOM * (q / yoke);
      // (one side of the front lies over the other)
      const out = r + lap;
      return [
        Math.cos(angle) * out,
        cy + Math.sin(angle) * out,
        z + (q < 0 ? 0.3 * ROOM : 1.15 * ROOM * (1 - 0.35 * (q / yoke) ** 2)),
      ];
    }
    const j = row - collar - yoke;
    const z = start + ((hem - start) * j) / rows;
    const angle = spin(u, z);
    const below = smooth(flareFrom, hem, z) * 0.35 + 0.65 * Math.max(0, (flareFrom - z) / (flareFrom - hem));
    let r = reachOf(outline[j], angle) + ROOM + lap + cut.width * below;
    // gathered folds, so that it falls in waves
    r += 0.3 * cut.width * below * (0.5 + 0.5 * Math.sin(angle * 9 + 1.3 * Math.sin(angle * 2)));
    return [Math.cos(angle) * r, cy + Math.sin(angle) * r, z];
  };
  const held = (u: number, v: number): number => {
    const j = Math.round(v * all) - collar - yoke;
    const z = start + ((hem - start) * Math.max(0, j)) / rows;
    // a coat is buttoned down to the hips
    const edge = cut.kind === 'COAT' ? 1 - smooth(0.02, 0.06, Math.min(u, 1 - u)) : 0;
    const buttons = edge * smooth(waist - 0.22 * tall, waist - 0.14 * tall, z);
    // what lies on the shoulders or is buttoned stays with the bones; from there it comes loose
    return j < 0
      ? 1
      : cape
        ? smooth(start - 0.05 * tall, start, z)
        : Math.max(buttons, smooth(waist - 0.05 * tall, waist + 0.015 * tall, z));
  };
  const ring = cut.kind === 'SKIRT';
  let main = sheet(columns, all, place, held);
  if (ring) main = closed(main, columns, all);
  const made: { sheet: Sheet; material: number }[] = [{ sheet: main, material: 0 }];
  const carried: Weights[] = [
    carry(main, f, (i, z) => !f.head[i] && (!f.arm[i] || cape || z > lowArms), cape ? 6 : 4),
  ];
  if (cut.kind === 'COAT')
    for (const side of ['L', 'R']) {
      const s = sleeve(f, bone, side, cut.size);
      if (!s) continue;
      made.push({ sheet: s, material: 0 });
      const right = side === 'R' ? -1 : 1;
      carried.push(carry(s, f, (i) => !f.head[i] && f.p[i * 3] * right > 0.02 * tall, 2));
    }
  const whole = joined(made);
  return {
    ...whole,
    groups: merged(
      made.map((m) => m.sheet),
      carried,
    ),
  };
}

/** A sheet whose last column is its first: a tube. */
function closed(s: Sheet, columns: number, rows: number): Sheet {
  const map = (i: number): number => {
    const j = Math.floor(i / (columns + 1));
    const k = i - j * (columns + 1);
    return j * columns + (k === columns ? 0 : k);
  };
  const positions: number[] = [];
  const held: number[] = [];
  for (let j = 0; j <= rows; j++)
    for (let k = 0; k < columns; k++) {
      const i = j * (columns + 1) + k;
      positions.push(s.mesh.positions[i * 3], s.mesh.positions[i * 3 + 1], s.mesh.positions[i * 3 + 2]);
      held.push(s.held[i]);
    }
  return { mesh: { ...s.mesh, positions, faces: s.mesh.faces.map((f) => f.map(map)) }, held };
}

/** A sleeve round an arm, from within the shoulder to the wrist; all of it goes with the bones. */
function sleeve(f: Flesh, bone: Map<string, BoneData>, side: string, size: number): Sheet | null {
  const [upper, fore, hand] = [`upper_arm.${side}`, `forearm.${side}`, `hand.${side}`].map((b) =>
    bone.get(b),
  );
  if (!upper || !fore || !hand) return null;
  const a = upper.head as Vec3;
  const b = hand.head as Vec3;
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l = Math.hypot(...d);
  const [ux, uy, uz] = d.map((v) => v / l);
  // two directions across the arm: away from the body, and to the front
  const out: Vec3 = side === 'L' ? [1, 0, 0] : [-1, 0, 0];
  const dot = out[0] * ux + out[1] * uy + out[2] * uz;
  const e = [out[0] - dot * ux, out[1] - dot * uy, out[2] - dot * uz];
  const el = Math.hypot(...e);
  const [ex, ey, ez] = e.map((v) => v / el);
  const [gx, gy, gz] = [uy * ez - uz * ey, uz * ex - ux * ez, ux * ey - uy * ex];
  const rows = Math.max(6, Math.round(l / size));
  // how thick the arm is along its length
  const thick = new Float64Array(rows + 1);
  for (let i = 0; i < f.n; i++) {
    if (!f.arm[i]) continue;
    const [px, py, pz] = [f.p[i * 3] - a[0], f.p[i * 3 + 1] - a[1], f.p[i * 3 + 2] - a[2]];
    const t = (px * ux + py * uy + pz * uz) / l;
    const r = Math.hypot(px - t * l * ux, py - t * l * uy, pz - t * l * uz);
    const j = Math.round(t * rows);
    if (j >= 0 && j <= rows && r < 0.4 * l && r > thick[j]) thick[j] = r;
  }
  for (let j = 1; j <= rows; j++) if (!thick[j]) thick[j] = thick[j - 1];
  for (let j = rows - 1; j >= 0; j--) if (!thick[j]) thick[j] = thick[j + 1];
  // (the shoulder itself does not count)
  const most = thick.slice(Math.ceil(0.25 * rows)).reduce((m, v) => Math.max(m, v), 0);
  return sheet(
    18,
    rows + 3,
    (u, v) => {
      const j = v * (rows + 3) - 3;
      const t = Math.max(0, j) / rows;
      const k = Math.min(rows, Math.max(0, Math.round(j)));
      const r = Math.max(Math.min(thick[k], 1.25 * most), 0.75 * most) + ROOM + 0.02 * t;
      const angle = 2 * Math.PI * u;
      // the first rows close over the shoulder, inside the coat
      const cap = j < 0 ? Math.cos((Math.min(3, -j) / 3) * 0.5 * Math.PI) : 1;
      const back = j < 0 ? -Math.sin((Math.min(3, -j) / 3) * 0.5 * Math.PI) * r * 0.9 : t * l;
      const [c, s] = [Math.cos(angle) * r * cap, Math.sin(angle) * r * cap];
      return [
        a[0] + ux * back + ex * c + gx * s,
        a[1] + uy * back + ey * c + gy * s,
        a[2] + uz * back + ez * c + gz * s,
      ];
    },
    () => 1,
  );
}

/** A scarf wound round the neck, with two ends that hang down in front or fly. */
function scarf(f: Flesh, neck: BoneData, cut: GarmentCut, cy: number): GarmentMade | null {
  const z0 = neck.head[2] + 0.3 * (neck.tail[2] - neck.head[2]);
  const bare = neckOutline(f, neck, cy);
  if (!bare) return null;
  // round the neck and the collar of what is worn
  const over = outlineAt(f, neck.head[2] + 0.035, 0.03, cy, false);
  const widest = 0.055 + bare.reduce((a, b) => a + b, 0) / TURNS;
  const o = bare.map((r, a) => Math.max(r + 0.012, Math.min(widest, over?.[a] ?? 0)));
  const [thick, high] = [0.03, 0.05];
  const reach = (angle: number) => reachOf(o, angle) + thick * 0.55;
  // it lies on the shoulders, or on the collar of a coat
  const lies = Array.from({ length: 41 }, (_, i) => {
    const a = FRONT + (2 * Math.PI * i) / 40;
    const r = reach(a);
    return Math.max(
      z0,
      Math.min(z0 + 0.05, topAt(f, Math.cos(a) * r, cy + Math.sin(a) * r, 0.022) + 0.6 * high),
    );
  });
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < 40; i++) lies[i] = (lies[(i + 39) % 40] + 2 * lies[i] + lies[(i + 1) % 40]) / 4;
    lies[40] = lies[0];
  }
  const round = sheet(
    40,
    10,
    (u, v) => {
      const a = FRONT + 2 * Math.PI * u;
      const b = 2 * Math.PI * v;
      // wound: a crease along it, and deeper in front
      const crease = 1 - 0.22 * Math.exp(-(((Math.abs(((v + 0.02) % 1) - 0.5) - 0.06) / 0.07) ** 2));
      const r = reach(a) + Math.cos(b) * thick * crease * (1 + 0.18 * Math.sin(a * 5 + 1));
      const z =
        lies[Math.round(u * 40) % 40] +
        Math.sin(b) * high * (1 + 0.12 * Math.sin(a * 3)) -
        0.022 * Math.max(0, Math.cos(a - FRONT));
      return [Math.cos(a) * r, cy + Math.sin(a) * r, z];
    },
    () => 1,
  );
  const long = 0.25 + 0.95 * cut.length;
  const ends = [
    { at: FRONT + 0.42, long, turn: 0.25 },
    { at: FRONT - 0.3, long: long * 0.75, turn: -0.25 },
  ].map(({ at, long: l, turn }) => {
    const wide = 0.13;
    // it lies on the chest, and hangs from where that comes out most
    const down: number[] = [];
    for (let j = 0, out = 0; j <= 40; j++) {
      const here = outlineAt(f, z0 - 0.02 - (j / 40) * l, 0.03, cy, false);
      if (here) out = Math.max(out, reachOf(here, at) + 0.02);
      down.push(out);
    }
    const r = reach(at) + thick * 1.1;
    const [cx, cyy] = [Math.cos(at) * r, cy + Math.sin(at) * r];
    const [sx, sy] = [-Math.sin(at + turn * 0.2), Math.cos(at + turn * 0.2)];
    return sheet(
      6,
      Math.max(8, Math.round(l / (cut.size * 0.8))),
      (u, v) => {
        const w = wide * (0.6 + 0.4 * smooth(0, 0.2, v)) * (u - 0.5);
        const fold = 0.012 * Math.sin(u * Math.PI * 2) * (1 - 0.5 * v);
        const out = Math.max(0, down[Math.round(v * 40)] - r) * smooth(0, 0.08, v) + fold;
        return [cx + sx * w + Math.cos(at) * out, cyy + sy * w + Math.sin(at) * out, z0 - 0.012 - v * l];
      },
      (_u, v) => (v * l < 0.045 ? 1 : 0),
    );
  });
  const list = [round, ...ends];
  const made = joined(list.map((s) => ({ sheet: s, material: 0 })));
  const groups = list.map((s) => carry(s, f, (i) => !f.arm[i] && !f.head[i], 3));
  return { ...made, groups: merged(list, groups) };
}

function merged(sheets: readonly Sheet[], lists: readonly Weights[]): VertexGroupData[] {
  const out = new Map<string, Float32Array>();
  const n = sheets.reduce((q, s) => q + s.held.length, 0);
  let base = 0;
  sheets.forEach((s, k) => {
    for (const [name, weights] of lists[k]) {
      let w = out.get(name);
      if (!w) out.set(name, (w = new Float32Array(n)));
      w.set(weights, base);
    }
    base += s.held.length;
  });
  return [...out].map(([name, weights]) => groupOf(name, weights));
}
