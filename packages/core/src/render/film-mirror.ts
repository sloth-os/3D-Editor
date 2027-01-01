import type { Vec3 } from '../math/types';
import {
  backgroundLighting,
  equirectOf,
  lookupLevels,
  probeLighting,
  probeNearness,
  veiledBackground,
  type EnvironmentLighting,
  type EnvLevel,
  type ProbeFace,
} from './env-light';

/*
 * What shiny things of the film mirror (`SoftwareRenderOptions.filmLight`).
 *
 * The reflection probe (env-light.ts) is a picture of the scene all around one place. Read by direction alone
 * it is right at that place only: the red door it stands in front of shows in the sea a mile behind. The probe
 * of the film camera also knows how far away the things it sees are. The mirror ray of a place is followed
 * through these distances to where it meets something, and the picture is read in the direction of that spot:
 * a floor mirrors the wall that rises from it, and things stand on their own reflections.
 *
 * What stands behind the things the probe sees is not known, and a yes or no at their outlines would tear the
 * mirrored picture into flickering shreds. So the distances are smoothed into a sheet without gaps where they
 * jump, over a wider strip the more a surface scatters, and a ray that only grazes the sheet gets a part of what
 * it touches and goes on with the rest: when the camera moves it meets things a little earlier or later, but
 * never suddenly something else. Where the sheet only spans from the outline of a thing to what lies behind, the
 * ray gets what it gets when it ends out of sight: the sky when the probe stands in the open, in a room the
 * mean light of its walls. The sea under a window is no part of the room: what lies much farther away than the
 * walls around the probe mirrors the sky as well.
 *
 * Dull surfaces mirror nothing one could recognize. They get the light around the probe, or, far from it, the
 * mean light of the room, and in the open the light of the sky and the mean ground.
 */

/**
 * Sheets: how many places of the probe's pictures (of 64 a side) each is smoothed over to every side, and a
 * ray is looked at once per so much of its turn, but not more often than that.
 */
const REACH = [2, 4, 8] as const;
const TURN = [0.2, 0.24, 0.3] as const;
const MOST_STEPS = [10, 9, 7] as const;
/** Part of the way from one sheet to the next, as surfaces get rougher, over which both are looked at. */
const CROSSING = 0.3;
/** Roughness up to which rays are followed, and from which on surfaces are dull. */
const FOLLOWED = 0.55;
const DULL = 0.7;
/** Share of the light a surface mirrors up to which it counts as `RATHER` rougher, and from which on not. */
const FAINT = [0.05, 0.12] as const;
const RATHER = 0.4;
/** The same for next to nothing, the image in a clear pane: it is taken as the probe has it, however smooth. */
const NOTHING = [0.01, 0.025] as const;
/** A place counts as behind the sheet from this share more of the way to it on; and as hidden from the probe. */
const BEHIND = 0.05;
const HIDDEN = 0.33;
/** A ray that comes out again from less than this behind the sheet only grazed it: the shallower, the less it met. */
const DEEP = 0.2;
/** How exactly the place where a ray meets the sheet is found; by how much a quick guess may miss it. */
const MET = 0.01;
const STRAYED = 0.1;
/** So far behind the sheet a ray no longer meets it: it goes by behind the outline of what is nearer. */
const PASSES = [1.15, 1.5] as const;
/** Bends of the distance from one place to the next, as a share of it: in a corner, and where it jumps. */
const CORNER = 0.08;
const JUMP = 0.2;
/** Share by which the sheet may miss the true distance: less counts as met, more as a mere span. */
const TRUE = 0.08;
const SPAN = 0.3;
/** So near the probe, as a share of the way to the sheet, a ray sees what the probe sees in its direction. */
const RIM = 0.04;
/** The blurred surroundings of the probe hold up to the first share of the way to them, and no more at the second. */
const HOLDS = 0.5;
const GONE = 1.2;
/** Share of all directions that show nothing: in a room with windows, in the open. */
const ROOM = 0.08;
const OPEN = 0.3;
/** The place the probe stands in reaches as far as this share of what the probe sees. */
const WITHIN = 0.8;
/** How many times farther away something is that begins to lie outside of it, and that surely does. */
const BEYOND = [2.5, 6] as const;
/** Share of all directions that lead outside, from which on there is an outside, and is one for certain. */
const LEADS = [0.01, 0.04] as const;
/** What is next to a lamp counts as no more than this many times as bright as the middle of the room. */
const HOT = 4;

type Background = (x: number, y: number, z: number, out: Float64Array) => void;

/**
 * Distances around a probe: the true ones on flat faces and in corners, smoothed where they jump. Places lie on
 * the sides of a cube (+x, −x, +y, −y, +z, −z), `n` × `n` and one more on every edge, along the next axis and,
 * row by row, the one after.
 */
interface Sheet {
  n: number;
  /** One over the distance along the axis of the side, 0 for nothing. */
  near: Float32Array;
  /** 0 where the sheet lies on what the probe sees, 1 where it only spans to what is behind. */
  span: Float32Array;
}

/** A reflection probe with the distances of what it sees. */
export interface MirrorField {
  /** Where the probe stands. */
  at: Readonly<Vec3>;
  /** What it sees, with the world behind it. */
  seen: EnvironmentLighting;
  /** What a place in the open far from it sees: the world, and below the horizon the mean ground. */
  far: EnvironmentLighting;
  /** From fine to coarse. */
  sheets: readonly Sheet[];
  /** For every roughness: how much of a direction shows something, and that share over its distance. */
  near: readonly EnvLevel[];
  /** 0 in a closed room, 1 in the open. */
  open: number;
  /** How far the place around the probe reaches (m), and 1 where one sees out of it, through a window or a door. */
  size: number;
  leads: number;
  /** Its mean light from the sides of a cube (three numbers each), without the glare next to a lamp. */
  room: Float64Array;
}

const smooth = (from: number, to: number, x: number) => {
  const t = x <= from ? 0 : x >= to ? 1 : (x - from) / (to - from);
  return t * t * (3 - 2 * t);
};

/**
 * The value of a map on the sides of a cube (`n` × `n` places each, and `edge` more around) in the direction
 * (x, y, z), between the four places next to it, times the length of the direction along the axis of its side.
 */
function onCube(map: Float32Array, n: number, edge: number, x: number, y: number, z: number): number {
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  const az = z < 0 ? -z : z;
  let m: number;
  let s: number;
  let u: number;
  let v: number;
  if (ax >= ay && ax >= az) {
    m = ax;
    s = x > 0 ? 0 : 1;
    u = y / ax;
    v = z / ax;
  } else if (ay >= az) {
    m = ay;
    s = y > 0 ? 2 : 3;
    u = z / ay;
    v = x / ay;
  } else {
    m = az;
    s = z > 0 ? 4 : 5;
    u = x / az;
    v = y / az;
  }
  const stride = n + 2 * edge;
  const last = stride - 1;
  let fx = (u * 0.5 + 0.5) * n - 0.5 + edge;
  let fy = (v * 0.5 + 0.5) * n - 0.5 + edge;
  if (fx < 0) fx = 0;
  else if (fx > last) fx = last;
  if (fy < 0) fy = 0;
  else if (fy > last) fy = last;
  const i = fx < last ? fx | 0 : last - 1;
  const j = fy < last ? fy | 0 : last - 1;
  const a = fx - i;
  const p = (s * stride + j) * stride + i;
  const top = map[p] + (map[p + 1] - map[p]) * a;
  const bottom = map[p + stride] + (map[p + stride + 1] - map[p + stride]) * a;
  return m * (top + (bottom - top) * (fy - j));
}

const q: Vec3 = [0, 0, 0];
/** The place (u, v) on a side of the cube, into q. */
function towards(s: number, u: number, v: number): void {
  q[s >> 1] = s & 1 ? -1 : 1;
  q[((s >> 1) + 1) % 3] = u;
  q[((s >> 1) + 2) % 3] = v;
}

/** Works along the rows of a square map; with `step` and `line` swapped along its columns. */
type Filter = (from: Float32Array, to: Float32Array, wide: number, step: number, line: number) => void;

/** Weighted means over `reach` places to every side. */
const blurred = (reach: number): Filter => {
  const weights = Array.from({ length: 2 * reach + 1 }, (_, k) => Math.exp(-2 * ((k - reach) / reach) ** 2));
  const all = weights.reduce((x, y) => x + y, 0);
  return (from, to, wide, step, line) => {
    for (let j = 0; j < wide; j++)
      for (let i = reach; i < wide - reach; i++) {
        const p = j * line + i * step;
        let sum = 0;
        for (let k = 0; k <= 2 * reach; k++) sum += from[p + (k - reach) * step] * weights[k];
        to[p] = sum / all;
      }
  };
};

/** The largest over `reach` places to every side. */
const largest =
  (reach: number): Filter =>
  (from, to, wide, step, line) => {
    for (let j = 0; j < wide; j++)
      for (let i = reach; i < wide - reach; i++) {
        const p = j * line + i * step;
        let most = 0;
        for (let k = -reach; k <= reach; k++) if (from[p + k * step] > most) most = from[p + k * step];
        to[p] = most;
      }
  };

/** One of the sheets over the distances `raw` (`Sheet.near` without the edges), smoothed over `reach` places. */
function sheetOf(raw: Float32Array, n: number, reach: number): Sheet {
  const margin = 2 * reach + 2;
  const wide = n + 2 * margin;
  const stride = n + 2;
  const near = new Float32Array(6 * stride * stride);
  const span = new Float32Array(6 * stride * stride);
  const [plain, rows, even, jumps, spread, lies, spans] = Array.from(
    { length: 7 },
    () => new Float32Array(wide * wide),
  );
  const blur = blurred(reach);
  const most = largest(reach);
  const place = (k: number) => ((k + 0.5 - margin) / n) * 2 - 1;
  for (let s = 0; s < 6; s++) {
    // beyond an edge lies the neighbouring side; on a flat face the values go on evenly
    for (let j = 0; j < wide; j++)
      for (let i = 0; i < wide; i++) {
        const inside = i >= margin && j >= margin && i < wide - margin && j < wide - margin;
        if (inside) plain[j * wide + i] = raw[(s * n + j - margin) * n + i - margin];
        else {
          towards(s, place(i), place(j));
          plain[j * wide + i] = onCube(raw, n, 0, q[0], q[1], q[2]);
        }
      }
    blur(plain, rows, wide, 1, wide);
    blur(rows, even, wide, wide, 1);
    jumps.fill(0);
    for (let j = 1; j < wide - 1; j++)
      for (let i = 1; i < wide - 1; i++) {
        const p = j * wide + i;
        const [a, b, c, d, e] = [plain[p], plain[p - 1], plain[p + 1], plain[p - wide], plain[p + wide]];
        const top = Math.max(a, b, c, d, e);
        const bend = Math.max(Math.abs(b - 2 * a + c), Math.abs(d - 2 * a + e));
        if (top > 0) jumps[p] = smooth(CORNER, JUMP, bend / top);
      }
    // wholly smooth as far around a jump as it is smoothed over, and from there on less and less
    rows.fill(0);
    most(jumps, rows, wide, 1, wide);
    spread.fill(0);
    most(rows, spread, wide, wide, 1);
    blur(spread, rows, wide, 1, wide);
    blur(rows, spread, wide, wide, 1);
    for (let p = 0; p < lies.length; p++) {
      lies[p] = plain[p] + (even[p] - plain[p]) * spread[p];
      const larger = Math.max(lies[p], plain[p]);
      spans[p] = larger > 0 ? smooth(TRUE, SPAN, Math.abs(lies[p] - plain[p]) / larger) : 0;
    }
    for (let j = 0; j < stride; j++)
      for (let i = 0; i < stride; i++) {
        const p = (j + margin - 1) * wide + i + margin - 1;
        const o = (s * stride + j) * stride + i;
        near[o] = lies[p];
        // the last place that is still what lies behind (or the sky): from here the sheet rises to the outline
        // of a thing, and what is far away meets it before the next place
        let spanned = spans[p];
        for (let e = 0; e < 9 && spanned < 1; e++) {
          const b = p + (((e / 3) | 0) - 1) * wide + (e % 3) - 1;
          if (lies[b] > lies[p] * (1 + SPAN) && spans[b] > spanned) spanned = spans[b];
        }
        span[o] = spanned;
      }
  }
  return { n, near, span };
}

/** The value below which a share of the weight of `values` lies (0 without any). */
function quantile(values: ArrayLike<number>, weights: ArrayLike<number>, share: number): number {
  const order = Array.from({ length: values.length }, (_, i) => i)
    .filter((i) => weights[i] > 0)
    .sort((a, b) => values[a] - values[b]);
  let rest = 0;
  for (const i of order) rest += weights[i];
  rest *= share;
  for (const i of order) if ((rest -= weights[i]) <= 0) return values[i];
  return 0;
}

const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** The field of a probe at `at` with the six `faces` it rendered; they carry their `inverseDepth`. */
export function mirrorField(
  at: Readonly<Vec3>,
  faces: readonly ProbeFace[],
  background: Background,
): MirrorField {
  const n = faces[0].size;
  const count = 6 * n * n;
  const raw = new Float32Array(count);
  /** Of every place that shows something: the angle it takes up, how far away it is, and its colour. */
  const angles = new Float32Array(count);
  const far = new Float32Array(count);
  const color = new Float32Array(count * 3);
  let nothing = 0;
  let all = 0;
  /** How much of what lies below the horizon shows something. */
  let below = 0;
  let covered = 0;
  for (let s = 0; s < 6; s++) {
    const face = faces.find((f) => f.forward[s >> 1] * (s & 1 ? -1 : 1) > 0.9);
    if (!face) continue;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const u = ((i + 0.5) / n) * 2 - 1;
        const v = ((j + 0.5) / n) * 2 - 1;
        towards(s, u, v);
        const x = q[0] * face.right[0] + q[1] * face.right[1] + q[2] * face.right[2];
        const y = q[0] * face.up[0] + q[1] * face.up[1] + q[2] * face.up[2];
        const p = Math.floor((0.5 - y * 0.5) * n) * n + Math.floor((x * 0.5 + 0.5) * n);
        const near = face.cov[p] > 0 ? (face.inverseDepth?.[p] ?? 0) : 0;
        const o = (s * n + j) * n + i;
        raw[o] = near > 0 ? near : 0;
        const l2 = 1 + u * u + v * v;
        const angle = Math.pow(l2, -1.5);
        all += angle;
        if (near > 0) {
          angles[o] = angle;
          far[o] = Math.sqrt(l2) / near;
          for (let c = 0; c < 3; c++) color[o * 3 + c] = face.color[p * 3 + c] / face.cov[p];
        } else nothing += angle;
        if (q[2] < 0) {
          const w = (angle * -q[2]) / Math.sqrt(l2);
          below += w;
          covered += face.cov[p] * w;
        }
      }
  }

  const size = quantile(far, angles, WITHIN);
  // seen from anywhere else in the place a thing counts by its size, however much it hides from the probe
  const areas = angles.map((angle, o) => angle * Math.min(far[o], size) ** 2);
  const bright = new Float32Array(count);
  for (let o = 0; o < count; o++) bright[o] = luminance(color[o * 3], color[o * 3 + 1], color[o * 3 + 2]);
  const most = HOT * quantile(bright, areas, 0.5);
  // the mean light of the place, and the mean ground: that far away counts, not the carpet under the probe
  const room = new Float64Array(18);
  const weight = new Float64Array(6);
  const ground = [0, 0, 0, 0];
  let leads = nothing;
  for (let s = 0; s < 6; s++)
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const o = (s * n + j) * n + i;
        if (!(angles[o] > 0)) continue;
        towards(s, ((i + 0.5) / n) * 2 - 1, ((j + 0.5) / n) * 2 - 1);
        const l = Math.hypot(q[0], q[1], q[2]);
        const out = size > 0 ? smooth(BEYOND[0], BEYOND[1], far[o] / size) : 0;
        leads += angles[o] * out;
        const dim = bright[o] > most ? most / bright[o] : 1;
        for (let k = 0; k < 3; k++) {
          const c = (areas[o] * Math.abs(q[k]) * (1 - out)) / l;
          const side = 2 * k + (q[k] < 0 ? 1 : 0);
          weight[side] += c;
          for (let e = 0; e < 3; e++) room[side * 3 + e] += color[o * 3 + e] * dim * c;
        }
        if (q[2] < 0) {
          const w = ((angles[o] * -q[2]) / l) * (1e-4 + out);
          for (let e = 0; e < 3; e++) ground[e] += color[o * 3 + e] * dim * w;
          ground[3] += w;
        }
      }
  // a side that shows nothing of the place gets the mean of the others
  const sum = [0, 1, 2].map((e) => {
    let x = 0;
    for (let side = 0; side < 6; side++) x += room[side * 3 + e];
    return x;
  });
  const sides = weight.reduce((x, y) => x + y, 0);
  for (let o = 0; o < 18; o++) {
    const w = weight[(o / 3) | 0];
    room[o] = w > 0 ? room[o] / w : sides > 0 ? sum[o % 3] / sides : 0;
  }

  const mean = ground[3] > 0 ? ground.slice(0, 3).map((c) => c / ground[3]) : [0, 0, 0];
  const share = below > 0 ? covered / below : 0;
  const sky = veiledBackground(faces, background);
  return {
    at,
    seen: probeLighting(faces, background),
    far: backgroundLighting((x, y, z, out) => {
      sky(x, y, z, out);
      if (z < 0) for (let c = 0; c < 3; c++) out[c] += (mean[c] - out[c]) * share;
    }),
    sheets: REACH.map((reach) => sheetOf(raw, n, reach)),
    near: probeNearness(faces),
    open: smooth(ROOM, OPEN, nothing / (all || 1)),
    size,
    leads: smooth(LEADS[0], LEADS[1], leads / (all || 1)),
    room,
  };
}

/** How open the surroundings of a place `off` away from the probe are: outside of a room they are the sky's. */
function openAt(f: MirrorField, off: number): number {
  if (f.open >= 1 || !(f.leads > 0) || !(f.size > 0)) return f.open;
  return f.open + (1 - f.open) * f.leads * smooth(BEYOND[0], BEYOND[1], off / f.size);
}

/** The mean light of the place around the probe out of a direction (unit), into out. */
function roomLight(f: MirrorField, dx: number, dy: number, dz: number, out: Float64Array): void {
  const x = dx < 0 ? 3 : 0;
  const y = dy < 0 ? 9 : 6;
  const z = dz < 0 ? 15 : 12;
  for (let c = 0; c < 3; c++)
    out[c] = dx * dx * f.room[x + c] + dy * dy * f.room[y + c] + dz * dz * f.room[z + c];
}

/**
 * How far along the way to the sheet a place (from the probe) lies: under 1 before it, over 1 behind it, 0 where
 * there is nothing. Along a ray it grows evenly in front of a flat face.
 */
const wayTo = (sheet: Sheet, x: number, y: number, z: number) => onCube(sheet.near, sheet.n, 1, x, y, z);

const uv = new Float64Array(2);
const part = new Float64Array(3);

/** Mixes the value of `levels` at `uv` into out. */
function mix(levels: readonly EnvLevel[], roughness: number, share: number, out: Float64Array): void {
  if (share <= 0) return;
  if (share >= 1) {
    lookupLevels(levels, uv, roughness, out);
    return;
  }
  lookupLevels(levels, uv, roughness, part);
  out[0] += (part[0] - out[0]) * share;
  out[1] += (part[1] - out[1]) * share;
  out[2] += (part[2] - out[2]) * share;
}

/**
 * The surroundings of the probe in a direction, without following a ray, for a place `off` away from it: they
 * hold until what is seen there is nearer to the probe than the place.
 */
function around(
  f: MirrorField,
  off: number,
  open: number,
  dx: number,
  dy: number,
  dz: number,
  roughness: number,
  out: Float64Array,
): void {
  equirectOf(dx, dy, dz, uv);
  lookupLevels(f.near, uv, roughness, out);
  const away = out[0] > 1e-3 ? smooth(HOLDS, GONE, (off * out[1]) / out[0]) : 0;
  if (away < 1) lookupLevels(f.seen.maps.levels, uv, roughness, out);
  if (away <= 0) return;
  outOfSight(f, open, dx, dy, dz, roughness, vague);
  for (let c = 0; c < 3; c++) out[c] += (vague[c] - out[c]) * away;
}

/** What a ray in a direction gets that ends where the probe sees nothing of it. */
function outOfSight(
  f: MirrorField,
  open: number,
  dx: number,
  dy: number,
  dz: number,
  roughness: number,
  out: Float64Array,
): void {
  if (open < 1) roomLight(f, dx, dy, dz, out);
  if (open <= 0) return;
  equirectOf(dx, dy, dz, uv);
  mix(f.far.maps.levels, roughness, open, out);
}

const vague = new Float64Array(3);
const other = new Float64Array(3);

/**
 * The light that comes to the place (px, py, pz) out of its mirror direction (dx, dy, dz; unit), blurred for
 * its `roughness`, into out. `worth`: the share of it the surface gives back, for dull surfaces that mirror
 * little need no rays.
 */
export function sampleMirror(
  f: MirrorField,
  px: number,
  py: number,
  pz: number,
  dx: number,
  dy: number,
  dz: number,
  roughness: number,
  out: Float64Array,
  worth = 1,
): void {
  const vx = px - f.at[0];
  const vy = py - f.at[1];
  const vz = pz - f.at[2];
  const off = Math.sqrt(vx * vx + vy * vy + vz * vz);
  const open = openAt(f, off);
  const rougher =
    worth < FAINT[1]
      ? RATHER * (1 - smooth(FAINT[0], FAINT[1], worth)) + DULL * (1 - smooth(NOTHING[0], NOTHING[1], worth))
      : 0;
  const dull = smooth(FOLLOWED, DULL, roughness + rougher);
  if (dull >= 1) {
    around(f, off, open, dx, dy, dz, roughness, out);
    return;
  }
  // the sheet that is as smooth as the surface scatters: most of its light stays within 4 · roughness² rad,
  // and a place is 2 / n wide
  const level = Math.log2(Math.max(1e-6, (2 * roughness * roughness * f.sheets[0].n) / REACH[0]));
  const k = level <= 0 ? 0 : level >= f.sheets.length - 1 ? f.sheets.length - 1 : Math.floor(level);
  const t = k < f.sheets.length - 1 ? smooth((1 - CROSSING) / 2, (1 + CROSSING) / 2, level - k) : 0;
  follow(f, t < 1 ? k : k + 1, vx, vy, vz, off, open, dx, dy, dz, roughness, out);
  if (t > 0 && t < 1) {
    follow(f, k + 1, vx, vy, vz, off, open, dx, dy, dz, roughness, other);
    for (let c = 0; c < 3; c++) out[c] += (other[c] - out[c]) * t;
  }
  if (dull > 0) {
    around(f, off, open, dx, dy, dz, roughness, other);
    for (let c = 0; c < 3; c++) out[c] += (other[c] - out[c]) * dull;
  }
}

/** Follows a mirror ray from the place (vx, vy, vz), seen from the probe and `off` away, to one of the sheets. */
function follow(
  f: MirrorField,
  k: number,
  vx: number,
  vy: number,
  vz: number,
  off: number,
  open: number,
  dx: number,
  dy: number,
  dz: number,
  roughness: number,
  out: Float64Array,
): void {
  const sheet = f.sheets[k];
  out[0] = out[1] = out[2] = 0;
  // how much of the ray has met nothing yet; where it went behind the sheet last, and how much of it met there
  let left = 1;
  let there = -1;
  let share = 0;
  // the last place before the sheet: how far along the ray, and along the way to the sheet
  let before = true;
  let a = 0;
  let wa = 0;
  if (off > 1e-6) {
    wa = wayTo(sheet, vx, vy, vz);
    // whether the ray has come away from the surface it starts on
    let away = wa < 1 - MET;
    before = (k ? wayTo(f.sheets[0], vx, vy, vz) : wa) <= 1 + HIDDEN;
    // a surface the probe sees may lie a little behind the sheet, and the ray leaves it from there
    let limit = before && wa > 1 ? wa + BEHIND : 1 + BEHIND;
    const c = (vx * dx + vy * dy + vz * dz) / off;
    const turn = Math.acos(c > 1 ? 1 : c < -1 ? -1 : c);
    const steps = Math.min(MOST_STEPS[k], 2 + ((turn / TURN[k]) | 0));
    for (let i = 1; i < steps && share < 1; i++) {
      // even steps of the turn from the direction of the place to that of the ray
      const t = (off * i) / (steps - i);
      const w = wayTo(sheet, vx + t * dx, vy + t * dy, vz + t * dz);
      if (w > limit) {
        if (before) there = meet(sheet, vx, vy, vz, dx, dy, dz, a, wa, t, w, limit, away);
        before = false;
        // a face takes the ray in deeper and deeper; an outline that is only touched lets go of it again
        if (there >= 0) share = Math.max(share, smooth(0, DEEP, w - limit));
        continue;
      }
      if (share > 0) {
        seenAt(f, sheet, open, vx, vy, vz, dx, dy, dz, there, roughness, found);
        left = take(out, left, share);
      }
      there = -1;
      share = 0;
      before = true;
      if (w < 1 - MET) away = true;
      a = t;
      wa = w;
      if (w + BEHIND < limit) limit = w > 1 ? w + BEHIND : 1 + BEHIND;
    }
  }
  const slope = wayTo(sheet, dx, dy, dz);
  if (there >= 0) {
    // it stays behind the sheet, or it still comes out into the sky
    seenAt(f, sheet, open, vx, vy, vz, dx, dy, dz, there, roughness, found);
    left = take(out, left, slope > 0 ? 1 : share);
  }
  if (left <= 0) return;
  if (!(slope > 0)) {
    // the sky, with the blurred edges of what stands before it
    around(f, off, open, dx, dy, dz, roughness, found);
  } else if (before) {
    // from here on the direction hardly changes
    let t = a + (wa < 1 ? (1 - wa) / slope : 0);
    let w = 0;
    for (let i = 0; i < 3; i++) {
      w = wayTo(sheet, vx + t * dx, vy + t * dy, vz + t * dz);
      if (i === 2) break;
      t += (1 - w) / slope;
      if (!(t > a)) t = a;
    }
    if (w < 1 - STRAYED || w > 1 + STRAYED) {
      // unless the place is far away: then its ray turns slowly, and comes behind what is next to the probe
      let b = Math.max(t, 2 / slope);
      for (let i = 0; i < 12; i++, b *= 2) {
        w = wayTo(sheet, vx + b * dx, vy + b * dy, vz + b * dz);
        if (w > 1 + BEHIND) break;
        a = b;
        wa = w;
      }
      t = w > 1 + BEHIND ? meet(sheet, vx, vy, vz, dx, dy, dz, a, wa, b, w, 1 + BEHIND, true) : b;
    }
    seenAt(f, sheet, open, vx, vy, vz, dx, dy, dz, t, roughness, found);
    // where the sheet begins it starts out as the sky beside it ends
    const begun = smooth(0, RIM, slope * off);
    if (begun < 1) {
      around(f, off, open, dx, dy, dz, roughness, rim);
      for (let c = 0; c < 3; c++) found[c] = rim[c] + (found[c] - rim[c]) * begun;
    }
  } else outOfSight(f, open, dx, dy, dz, roughness, found);
  take(out, left, 1);
}

const found = new Float64Array(3);
const rim = new Float64Array(3);

/** Adds what was `found` for a share of what is `left` of a ray to out; returns what is left then. */
function take(out: Float64Array, left: number, share: number): number {
  const s = left * share;
  out[0] += found[0] * s;
  out[1] += found[1] * s;
  out[2] += found[2] * s;
  return left - s;
}

/** What a ray gets from where it meets the sheet, `t` along it. */
function seenAt(
  f: MirrorField,
  sheet: Sheet,
  open: number,
  vx: number,
  vy: number,
  vz: number,
  dx: number,
  dy: number,
  dz: number,
  t: number,
  roughness: number,
  out: Float64Array,
): void {
  const x = vx + t * dx;
  const y = vy + t * dy;
  const z = vz + t * dz;
  const l = Math.sqrt(x * x + y * y + z * z);
  if (!(l > 1e-9)) {
    equirectOf(dx, dy, dz, uv);
    lookupLevels(f.seen.maps.levels, uv, roughness, out);
    return;
  }
  const side = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  const spans = onCube(sheet.span, sheet.n, 1, x, y, z) / side;
  // (it did not meet what is much nearer to the probe there, but went by behind it)
  const passes = smooth(PASSES[0], PASSES[1], wayTo(sheet, x, y, z));
  const lost = spans + (1 - spans) * passes;
  if (lost > 0) outOfSight(f, open, dx, dy, dz, roughness, out);
  if (lost >= 1) return;
  equirectOf(x / l, y / l, z / l, uv);
  // a spot the size the ray has spread to by then, seen from the probe
  const blur = roughness * Math.sqrt(t / l);
  mix(f.seen.maps.levels, blur < 1 ? blur : 1, 1 - lost, out);
}

/**
 * Where a ray meets the sheet between a place `a` before it and one `b` behind it, farther along the way to it
 * than `limit`. The ray may start on the sheet: until it has come `away` from it, it has met what takes it clearly
 * behind, the wall and not the floor it stands on.
 */
function meet(
  sheet: Sheet,
  vx: number,
  vy: number,
  vz: number,
  dx: number,
  dy: number,
  dz: number,
  a: number,
  wa: number,
  b: number,
  wb: number,
  limit: number,
  away: boolean,
): number {
  for (let i = 0; i < 12; i++) {
    let s = 0.5;
    if (away && wb < 3) {
      // as if the face were flat, but never too close to one end (behind an outline it would lead nowhere)
      s = (1 - wa) / (wb - wa);
      if (i & 1) s = (s + 0.5) / 2;
      s = s > 0.02 ? (s < 0.98 ? s : 0.98) : 0.02;
    }
    const t = a + (b - a) * s;
    const w = wayTo(sheet, vx + t * dx, vy + t * dy, vz + t * dz);
    if (w < 1 - MET) {
      a = t;
      wa = w;
      away = true;
    } else if (away) {
      b = t;
      wb = w;
      if (w < 1 + MET) break;
    } else if (w > limit) {
      b = t;
      wb = w;
    } else a = t;
  }
  return b;
}
