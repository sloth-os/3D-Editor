import { keypointsOf } from '../desk/characters/keypoints';
import { subtreeBounds } from '../desk/characters/handles';
import { DESK_PROPS } from '../desk/props';
import { getShots } from '../desk/shots';
import { docChangeToken } from '../doc/change-token';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData } from '../doc/types';
import { collectionAncestry } from '../instancing/collections';
import { SWAY_PROP } from '../instancing/sway';
import type { EvaluatedInstance } from '../instancing/types';
import type { Mat4, Vec3 } from '../math/types';
import { meshBounds, type MeshData } from '../mesh/types';
import type { EvaluatedObject } from './evaluate';
import { frameInput } from './frame-input';
import { FrameState } from './frame-state';

/*
 * What is trimmed before the lens: on a location somebody cuts the grass that stands before a face. The copies a set
 * of the film scatters over its ground are left out of a shot where they stand between its lens and the face or the
 * breast of those it is of, or where the lens stands in them (docs/film-editing.md, "Plants before the lens").
 *
 * What goes is found from the document alone, over the whole way of the camera and of the people in the shot: the same
 * copies at each of its frames, in whatever order they are drawn. Trees stay: nobody cuts one down for a picture.
 */

/** Copies higher than this are not trimmed (m). */
export const TRIMMED_M = 2.5;
/** A thing larger than this is not something plants stand before, but they before it: a house, a ship (m). */
const THING_M = 3;
/** The most moments of a shot its camera and people are looked up at, and the fewest frames between two. */
const MOMENTS = 9;
const MOMENT_STEP = 6;
/** Steps between two moments. */
const BETWEEN = 3;
/** Room round a lens (m). */
const LENS_ROOM_M = 0.12;
/** How much of its spread a plant has something in: the tips of its leaves are few. */
const FILLED = 0.8;

/** What is to be seen of somebody: from the eyes to the breast, and so much round them (m). */
interface Seen {
  top: Vec3;
  low: Vec3;
  room: number;
}

/** The way from the lens to somebody at a moment, and the axes of a picture square to it. */
interface Sight extends Seen {
  lens: Vec3;
  ahead: Vec3;
  right: Vec3;
  up: Vec3;
  far: number;
}

interface Trim {
  lenses: Vec3[];
  sights: Sight[];
  /** Where on the ground any of it is. */
  min: [number, number];
  max: [number, number];
}

const mix = (a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 =>
  [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as Vec3;
const sub = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const long = (a: Readonly<Vec3>): number => Math.hypot(a[0], a[1], a[2]);

/** Eyes and breast of an actor, top and bottom of a thing; null: it is not there, or too large. */
function seenOf(doc: SceneDoc, fs: FrameState, id: string): Seen | null {
  const o = fs.byId.get(id);
  if (!o || o.hide_render) return null;
  if (o.type === 'ARMATURE' && o.custom_props[DESK_PROPS.role] === 'actor') {
    const { format, points } = keypointsOf(fs, doc, id);
    const between = (i: number, j: number): Vec3 | null => {
      const [a, b] = [points[i], points[j]];
      return a && b ? mix(a, b, 0.5) : null;
    };
    const human = format === 'openpose18';
    const top = human ? between(14, 15) : between(0, 1);
    const neck = points[human ? 1 : 3];
    if (!top || !neck) return null;
    const hips = human ? between(8, 11) : null;
    const shoulders = points[2] && points[5] && human ? long(sub(points[2], points[5])) : 0;
    const room = Math.max(1.1 * shoulders, 1.2 * long(sub(top, neck)));
    return { top, low: hips ? mix(neck, hips, 0.35) : [...neck], room };
  }
  const box = subtreeBounds(doc, fs, id);
  if (!box) return null;
  const size = sub(box.max, box.min);
  if (Math.max(...size) > THING_M) return null;
  const at = mix(box.min, box.max, 0.5);
  const half = Math.max(size[0], size[1]) / 2;
  const reach = Math.max(0, size[2] / 2 - half);
  return { top: [at[0], at[1], at[2] + reach], low: [at[0], at[1], at[2] - reach], room: half };
}

/** The way from a lens to what is seen; null: it is right at the lens. */
function sightOf(lens: Vec3, seen: Seen): Sight | null {
  const to = sub(mix(seen.top, seen.low, 0.4), lens);
  const far = long(to);
  if (far < 0.2) return null;
  const ahead = to.map((v) => v / far) as Vec3;
  const flat = Math.hypot(ahead[0], ahead[1]);
  const right: Vec3 = flat > 1e-3 ? [ahead[1] / flat, -ahead[0] / flat, 0] : [1, 0, 0];
  const up: Vec3 = [
    right[1] * ahead[2] - right[2] * ahead[1],
    right[2] * ahead[0] - right[0] * ahead[2],
    right[0] * ahead[1] - right[1] * ahead[0],
  ];
  return { ...seen, lens, ahead, right, up, far };
}

function trimOf(doc: SceneDoc, s: ShotData): Trim | null {
  if (!s.camera || !frameInput(doc).rawById.has(s.camera)) return null;
  const span = Math.max(0, s.frame_end - s.frame_start);
  const n = Math.min(MOMENTS, Math.max(2, Math.ceil(span / MOMENT_STEP) + 1));
  const moments = Array.from({ length: span ? n : 1 }, (_, i) => {
    const fs = new FrameState(doc, s.frame_start + (span * i) / Math.max(1, n - 1));
    const m = fs.world(s.camera!);
    return {
      lens: m ? ([m[12], m[13], m[14]] as Vec3) : null,
      seen: s.subjects.map((id) => seenOf(doc, fs, id)),
    };
  });
  const lenses: Vec3[] = [];
  const sights: Sight[] = [];
  moments.forEach((a, i) => {
    const b = moments[i + 1] ?? a;
    for (let k = 0; k < (b === a ? 1 : BETWEEN); k++) {
      const t = k / BETWEEN;
      if (!a.lens || !b.lens) continue;
      const lens = mix(a.lens, b.lens, t);
      lenses.push(lens);
      a.seen.forEach((p, j) => {
        const q = b.seen[j] ?? p;
        const at =
          p && q && sightOf(lens, { top: mix(p.top, q.top, t), low: mix(p.low, q.low, t), room: p.room });
        if (at) sights.push(at);
      });
    }
  });
  if (!lenses.length) return null;
  const min: [number, number] = [Infinity, Infinity];
  const max: [number, number] = [-Infinity, -Infinity];
  const grow = (p: Readonly<Vec3>, room: number): void => {
    for (const i of [0, 1] as const) {
      min[i] = Math.min(min[i], p[i] - room);
      max[i] = Math.max(max[i], p[i] + room);
    }
  };
  for (const p of lenses) grow(p, LENS_ROOM_M);
  for (const p of sights) for (const q of [p.top, p.low]) grow(q, p.room);
  return { lenses, sights, min, max };
}

const known = new WeakMap<object, { token: string; trims: Map<string, Trim | null> }>();

/** What a shot has trimmed; null: nothing, or it is meant to look through plants. */
function trimFor(doc: SceneDoc, shotId: string): Trim | null {
  const film = doc.getShotFilm(shotId);
  if (film.through_plants) return null;
  const token = docChangeToken(doc);
  let mine = known.get(doc.ydoc ?? doc);
  if (token === null || mine?.token !== token)
    known.set(doc.ydoc ?? doc, (mine = { token: token ?? '', trims: new Map() }));
  let trim = mine.trims.get(shotId);
  if (trim === undefined) {
    const s = getShots(doc).find((x) => x.id === shotId);
    mine.trims.set(shotId, (trim = s ? trimOf(doc, s) : null));
  }
  return trim;
}

type P2 = readonly [number, number];

function apart(p: P2, a: P2, b: P2): number {
  const [x, y] = [b[0] - a[0], b[1] - a[1]];
  const l = x * x + y * y;
  const t = l > 1e-12 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y);
}

/** How far two lines are from each other in a picture; 0 when they cross. */
function linesApart(a: P2, b: P2, c: P2, d: P2): number {
  const side = (p: P2, q: P2, r: P2): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  return Math.min(apart(a, c, d), apart(b, c, d), apart(c, a, b), apart(d, a, b));
}

/** Whether something that stands from `foot` to `tip`, `wide` round that line, is before what a sight goes to. */
function standsBefore(s: Sight, foot: Readonly<Vec3>, tip: Readonly<Vec3>, wide: number): boolean {
  const near = 0.05;
  let [p, q] = [sub(foot, s.lens), sub(tip, s.lens)];
  let [dp, dq] = [dot(p, s.ahead), dot(q, s.ahead)];
  if (Math.max(dp, dq) < near || Math.min(dp, dq) > s.far) return false;
  // the part of it that is behind the lens is in no picture
  if (dp < near) [p, dp] = [mix(p, q, (near - dp) / (dq - dp)), near];
  if (dq < near) [q, dq] = [mix(q, p, (near - dq) / (dp - dq)), near];
  const on = (v: Readonly<Vec3>, d: number): P2 => [
    (dot(v, s.right) * s.far) / d,
    (dot(v, s.up) * s.far) / d,
  ];
  const [top, low] = [sub(s.top, s.lens), sub(s.low, s.lens)];
  const gap = linesApart(
    on(p, dp),
    on(q, dq),
    on(top, dot(top, s.ahead) || s.far),
    on(low, dot(low, s.ahead) || s.far),
  );
  return gap <= s.room + (wide * s.far) / Math.min(dp, dq);
}

/** Whether a lens stands in it. */
function standsRound(lens: Readonly<Vec3>, foot: Readonly<Vec3>, tip: Readonly<Vec3>, wide: number): boolean {
  const axis = sub(tip, foot);
  const l = dot(axis, axis);
  const to = sub(lens, foot);
  const t = l > 1e-12 ? Math.max(0, Math.min(1, dot(to, axis) / l)) : 0;
  return long(sub(to, axis.map((v) => v * t) as Vec3)) <= wide + LENS_ROOM_M;
}

interface Shape {
  /** The line through its middle, from bottom to top, and how far it spreads from there. */
  at: [number, number];
  low: number;
  high: number;
  wide: number;
}

const shapes = new WeakMap<MeshData, Shape | null>();

function shapeOf(mesh: MeshData): Shape | null {
  let s = shapes.get(mesh);
  if (s === undefined) {
    const b = meshBounds(mesh);
    s = b && {
      at: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2],
      low: b.min[2],
      high: b.max[2],
      wide: (FILLED * Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1])) / 2,
    };
    shapes.set(mesh, s);
  }
  return s;
}

/** How large a copy is made: the wind bends its height, not its breadth. */
const scaleOf = (m: Mat4): number => Math.hypot(m[0], m[1], m[2]);

/** Whether a copy of something is low enough to be trimmed. */
export function isTrimmable(mesh: MeshData, m: Mat4): boolean {
  const s = shapeOf(mesh);
  return !!s && (s.high - s.low) * scaleOf(m) <= TRIMMED_M;
}

/**
 * The copies of an evaluation without those trimmed in shot `shotId`. Only what a set of the film scatters is: what
 * somebody has scattered elsewhere stays.
 */
export function trimmedFor(
  doc: SceneDoc,
  shotId: string,
  copies: EvaluatedInstance[],
  byId: ReadonlyMap<string, EvaluatedObject>,
): EvaluatedInstance[] {
  const { sets } = doc.getFilm();
  if (!sets.length) return copies;
  const owners = new Map<string, { bends: boolean } | null>();
  const ownerOf = (id: string): { bends: boolean } | null => {
    let own = owners.get(id);
    if (own === undefined) {
      const o = byId.get(id)?.data;
      const scatters =
        !!o &&
        o.instance_type !== 'COLLECTION' &&
        !!o.particle_systems?.length &&
        collectionAncestry(doc, o.collection).some((c) => sets.includes(c));
      owners.set(id, (own = scatters ? { bends: !!o.custom_props[SWAY_PROP] } : null));
    }
    return own;
  };
  if (!copies.some((c) => ownerOf(c.ownerId))) return copies;
  const trim = trimFor(doc, shotId);
  if (!trim) return copies;
  const kept = copies.filter((c) => {
    const own = c.particle ? null : ownerOf(c.ownerId);
    const mesh = own && byId.get(c.sourceId)?.mesh;
    const s = mesh ? shapeOf(mesh) : null;
    if (!own || !s) return true;
    const m = c.matrix;
    const k = scaleOf(m);
    const wide = s.wide * k;
    if (
      m[12] + wide < trim.min[0] ||
      m[12] - wide > trim.max[0] ||
      m[13] + wide < trim.min[1] ||
      m[13] - wide > trim.max[1] ||
      (s.high - s.low) * k > TRIMMED_M
    )
      return true;
    // what the wind bends is taken as it stands without it: it neither comes nor goes with a gust
    const l = Math.hypot(m[8], m[9], m[10]) || 1;
    const up: Vec3 = own.bends ? [0, 0, 1] : [m[8] / l, m[9] / l, m[10] / l];
    const along = (z: number): Vec3 =>
      [0, 1, 2].map((i) => m[12 + i] + m[i] * s.at[0] + m[4 + i] * s.at[1] + up[i] * z * k) as Vec3;
    const [foot, tip] = [along(s.low), along(s.high)];
    return !(
      trim.lenses.some((p) => standsRound(p, foot, tip, wide)) ||
      trim.sights.some((p) => standsBefore(p, foot, tip, wide))
    );
  });
  return kept.length === copies.length ? copies : kept;
}
