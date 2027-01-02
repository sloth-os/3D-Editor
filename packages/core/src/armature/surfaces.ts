import type { ObjectData, PoseFix } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { decodeSamples, encodeSamples } from '../anim/nla';
import { fixShare } from './fixes';

/*
 * Corrections of a surface: places of a mesh that lie elsewhere for some frames, before its armature moves it
 * (docs/film-animation.md, "Surfaces"). Kept as places at rest and how far each of them is moved there, and not by
 * the numbers of vertices: when the mesh is built anew they are found on it again.
 */

/** Places of a mesh at rest, three numbers each, and how far they are moved. */
export interface Surface {
  at: Float32Array;
  by: Float32Array;
}

/** A surface as a mesh stores it: '' for one that does nothing. */
export function packSurface(s: Surface): string {
  if (!s.at.length) return '';
  const all = new Float32Array(s.at.length * 2);
  all.set(s.at);
  all.set(s.by, s.at.length);
  return encodeSamples(all);
}

const EMPTY: Surface = { at: new Float32Array(0), by: new Float32Array(0) };

/** What was read last, by the stored text: every frame of a shot asks for the same few. */
const read = new Map<string, Surface>();
const KEEP = 64;

export function readSurface(text: string): Surface {
  if (!text) return EMPTY;
  let s = read.get(text);
  if (s) read.delete(text);
  else {
    const all = decodeSamples(text);
    const n = Math.floor(all.length / 6) * 3;
    s = { at: all.subarray(0, n), by: all.subarray(n, 2 * n) };
    if (read.size >= KEEP) read.delete(read.keys().next().value!);
  }
  read.set(text, s);
  return s;
}

/** The vertices of a mesh a surface moves, and how far. */
export interface Laid {
  index: Uint32Array;
  by: Float32Array;
}

/** A vertex is a place when it lies there (the places are kept in 32 bits). */
const SAME = 2e-6;
/** Found again on another mesh, a place counts this far round itself: of the mesh's size, and of the way to the next. */
const REACH = 0.04;
const APART = 3;

/** Points in cells of a given size. */
class Cells {
  private readonly cells = new Map<string, number[]>();

  constructor(
    private readonly at: ArrayLike<number>,
    private readonly size: number,
  ) {
    for (let i = 0; i < at.length; i += 3) {
      const key = this.key(this.cell(at[i]), this.cell(at[i + 1]), this.cell(at[i + 2]));
      const list = this.cells.get(key);
      if (list) list.push(i);
      else this.cells.set(key, [i]);
    }
  }

  private cell(v: number): number {
    return Math.floor(v / this.size);
  }

  private key(x: number, y: number, z: number): string {
    return `${x},${y},${z}`;
  }

  /** The points no farther than a cell from here, with their squared distance. */
  near(x: number, y: number, z: number, each: (i: number, d2: number) => void): void {
    const [cx, cy, cz] = [this.cell(x), this.cell(y), this.cell(z)];
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++)
          for (const p of this.cells.get(this.key(cx + i, cy + j, cz + k)) ?? []) {
            const d2 = (this.at[p] - x) ** 2 + (this.at[p + 1] - y) ** 2 + (this.at[p + 2] - z) ** 2;
            if (d2 <= this.size * this.size) each(p, d2);
          }
  }
}

/** How far the places of a surface lie from each other, from some of them. */
function spacing(at: Float32Array): number {
  const n = at.length / 3;
  const some: number[] = [];
  for (let s = 0; s < Math.min(48, n); s++) {
    const i = Math.floor((s * n) / Math.min(48, n)) * 3;
    let best = Infinity;
    for (let j = 0; j < at.length; j += 3) {
      const d2 = (at[i] - at[j]) ** 2 + (at[i + 1] - at[j + 1]) ** 2 + (at[i + 2] - at[j + 2]) ** 2;
      if (d2 > SAME * SAME && d2 < best) best = d2;
    }
    if (Number.isFinite(best)) some.push(Math.sqrt(best));
  }
  some.sort((a, b) => a - b);
  return some[some.length >> 1] ?? 0.01;
}

/** Finds a surface on a mesh: its own places when it is the mesh it was made on, else what lies near them. */
export function findSurface(s: Surface, positions: ArrayLike<number>): Laid {
  const places = s.at.length / 3;
  if (!places) return { index: new Uint32Array(0), by: new Float32Array(0) };
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const v = positions[i];
    if (v < lo[i % 3]) lo[i % 3] = v;
    if (v > hi[i % 3]) hi[i % 3] = v;
  }
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const apart = spacing(s.at);
  const reach = Math.max(APART * apart, REACH * size);
  const a = [Infinity, Infinity, Infinity];
  const b = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < s.at.length; i++) {
    a[i % 3] = Math.min(a[i % 3], s.at[i] - reach);
    b[i % 3] = Math.max(b[i % 3], s.at[i] + reach);
  }
  const cells = new Cells(s.at, reach);
  const index: number[] = [];
  const by: number[] = [];
  const exact: number[] = [];
  const met = new Uint8Array(places);
  const near: { p: number; d2: number }[] = [];
  for (let v = 0; v < positions.length; v += 3) {
    const [x, y, z] = [positions[v], positions[v + 1], positions[v + 2]];
    if (x < a[0] || x > b[0] || y < a[1] || y > b[1] || z < a[2] || z > b[2]) continue;
    near.length = 0;
    let first = -1;
    let d0 = Infinity;
    cells.near(x, y, z, (p, d2) => {
      near.push({ p, d2 });
      if (d2 < d0) [d0, first] = [d2, p];
    });
    if (first < 0) continue;
    const here = d0 <= SAME * SAME;
    if (here) met[first / 3] = 1;
    const to = [0, 0, 0];
    if (here) for (let k = 0; k < 3; k++) to[k] = s.by[first + k];
    else {
      const most = (Math.sqrt(d0) + 1.5 * apart) ** 2;
      let all = 0;
      for (const { p, d2 } of near) {
        if (d2 > most) continue;
        const w = 1 / (d2 + (0.25 * apart) ** 2);
        all += w;
        for (let k = 0; k < 3; k++) to[k] += w * s.by[p + k];
      }
      for (let k = 0; k < 3; k++) to[k] /= all;
    }
    index.push(v / 3);
    exact.push(here ? 1 : 0);
    by.push(to[0], to[1], to[2]);
  }
  // (on its own mesh what lies beside the places was not touched, and stays)
  const same = met.reduce((n, x) => n + x, 0) >= 0.95 * places;
  const keep = index.flatMap((_, i) =>
    (!same || exact[i]) && Math.hypot(by[3 * i], by[3 * i + 1], by[3 * i + 2]) > 1e-7 ? i : [],
  );
  return {
    index: Uint32Array.from(keep, (i) => index[i]),
    by: Float32Array.from(keep.flatMap((i) => [by[3 * i], by[3 * i + 1], by[3 * i + 2]])),
  };
}

/** Where surfaces lie on a mesh: found once, by the mesh's own places (they are replaced and never changed in place). */
const found = new WeakMap<object, Map<string, Laid>>();

function laidOn(text: string, positions: ArrayLike<number> & object): Laid {
  let of = found.get(positions);
  if (!of) found.set(positions, (of = new Map()));
  let l = of.get(text);
  if (!l) {
    if (of.size >= KEEP) of.clear();
    of.set(text, (l = findSurface(readSurface(text), positions)));
  }
  return l;
}

/** The armature that moves a mesh: the one its modifier names, else the one it hangs on. */
export const moverOf = (o: Pick<ObjectData, 'modifiers' | 'parent'>): string | null => {
  const by = o.modifiers?.find((m) => m.type === 'ARMATURE' && m.params.object)?.params.object;
  return typeof by === 'string' ? by : o.parent;
};

/** The meshes an armature moves. */
export const movedMeshes = (doc: Pick<SceneDoc, 'listObjects'>, arm: string): ObjectData[] =>
  doc.listObjects().filter((o) => o.type === 'MESH' && o.data && moverOf(o) === arm);

/** One surface and how much of it is seen. */
export interface SurfaceShare {
  id: string;
  share: number;
}

/** Of a correction: the frames it was set at for a mesh that keeps these surfaces. */
export const surfaceKeys = (
  f: Pick<PoseFix, 'keys'>,
  kept: Readonly<Record<string, string>> | undefined,
): { frame: number; id: string }[] =>
  kept
    ? f.keys.flatMap((k) => {
        const id = k.surfaces?.find((s) => Object.hasOwn(kept, s));
        return id === undefined ? [] : [{ frame: k.frame, id }];
      })
    : [];

/** Frames between which a surface goes over straight: set so close together it follows a movement. */
const CLOSE = 6;

/** What a correction gives the surface of a mesh at a frame, in full strength: between two frames it goes over softly. */
export function surfaceAt(keys: readonly { frame: number; id: string }[], frame: number): SurfaceShare[] {
  const i = keys.findIndex((k) => k.frame > frame);
  if (i === 0) return [{ id: keys[0].id, share: 1 }];
  if (i < 0) return keys.length ? [{ id: keys[keys.length - 1].id, share: 1 }] : [];
  const [a, b] = [keys[i - 1], keys[i]];
  const u = (frame - a.frame) / (b.frame - a.frame);
  const t = b.frame - a.frame > CLOSE ? u * u * (3 - 2 * u) : u;
  return [
    { id: a.id, share: 1 - t },
    { id: b.id, share: t },
  ].filter((s) => s.share > 0);
}

/** The ids of all surfaces corrections ask for. */
export const surfacesAsked = (fixes: readonly Pick<PoseFix, 'keys'>[]): Set<string> =>
  new Set(fixes.flatMap((f) => f.keys.flatMap((k) => k.surfaces ?? [])));

/** What the corrections of its armature do to the surface of a mesh at a frame. `held`: as in offsetsAt. */
export function surfacesAt(
  kept: Readonly<Record<string, string>> | undefined,
  fixes: readonly PoseFix[] | null | undefined,
  frame: number,
  held = frame,
): SurfaceShare[] {
  if (!kept) return [];
  return (fixes ?? []).flatMap((f) => {
    const at = frame >= f.from ? Math.max(held, f.from) : held;
    const share = fixShare(f, at);
    if (!share) return [];
    return surfaceAt(surfaceKeys(f, kept), at).flatMap((s) =>
      kept[s.id] ? [{ id: s.id, share: s.share * share }] : [],
    );
  });
}

/** Moves the places of a mesh at rest as its surfaces say. `own`: the mesh's stored places, by which they are found. */
export function withSurfaces(
  positions: readonly number[],
  own: ArrayLike<number> & object,
  kept: Readonly<Record<string, string>>,
  shares: readonly SurfaceShare[],
): number[] {
  const out = positions.slice();
  for (const { id, share } of shares) {
    const { index, by } = laidOn(kept[id], own);
    for (let i = 0; i < index.length; i++)
      for (let k = 0; k < 3; k++) out[3 * index[i] + k] += share * by[3 * i + k];
  }
  return out;
}
