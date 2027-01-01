import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { triangulateMesh } from '../mesh/triangulate';
import { Bvh } from '../modifiers/bvh';
import { lidEdge, onEyeball, type FaceMeasures } from './face-measures';
import { characterParts } from './parts';

/*
 * The ways tears take over a face, as places on the triangles of its mesh (docs/film-characters.md, "Tears"). They are
 * found on the face as it was modelled and found again when the character gets another one.
 */

export const TEARS_PROP = 'film_tears';
const STEPS = 44;

export const tearsOf = (doc: SceneDoc, character: string): ObjectData | null =>
  doc
    .childIds(character)
    .map((id) => doc.getObject(id))
    .find((o) => o?.custom_props?.[TEARS_PROP] !== undefined) ?? null;

/** The way a tear takes over a mesh from under an eye to the jaw: places on its triangles; empty where there is none. */
function wayDown(doc: SceneDoc, mesh: string, f: FaceMeasures, side: 'L' | 'R'): number[][] {
  const m = doc.getMesh(mesh);
  if (!m) return [];
  const tris = triangulateMesh(m).indices;
  if (!tris.length) return [];
  const bvh = new Bvh(m.positions, tris, 3);
  const P = m.positions;
  const s = side === 'L' ? 1 : -1;
  // from the lower lid a little outside its middle, over the cheek, and back in under it
  const [a, e] = lidEdge(f.lids, -1.25);
  const first = onEyeball(f.eye[side], side, a, e, f.lidR);
  const end = f.chin + 0.035 * f.H;
  const out: number[][] = [];
  let depth = NaN;
  for (let i = 0; i < STEPS; i++) {
    const u = i / (STEPS - 1);
    const x = first[0] + s * f.H * (0.02 * Math.sin(u * Math.PI) - 0.03 * u * u + 0.004 * Math.sin(u * 9));
    const z = first[2] - 0.012 * f.H + (end - first[2]) * u;
    const hit = bvh.raycast(x, -3 * f.H, z, 0, 1, 0, 0, 6 * f.H);
    if (!hit) break;
    const y = -3 * f.H + hit.t;
    // (past the edge of the jaw it is the neck that is seen)
    if (y - depth > 0.06 * f.H) break;
    // (a ray through the opening of the eye met the back of the head: the cheek begins here)
    if (depth - y > 0.06 * f.H) out.length = 0;
    depth = y;
    const v = [0, 1, 2].map((k) => tris[hit.prim * 3 + k]);
    const [A, B, C] = v.map((k) => [P[k * 3], P[k * 3 + 2]]);
    const d = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
    if (Math.abs(d) < 1e-14) continue;
    const wa = ((B[1] - C[1]) * (x - C[0]) + (C[0] - B[0]) * (z - C[1])) / d;
    const wb = ((C[1] - A[1]) * (x - C[0]) + (A[0] - C[0]) * (z - C[1])) / d;
    const r = (w: number) => Math.round(w * 1e4) / 1e4;
    out.push([...v, r(wa), r(wb), r(1 - r(wa) - r(wb))]);
  }
  return out.length > STEPS / 3 ? out : [];
}

/** The mesh of a character its face is on, and the ways down it; null where no way is found. */
export function tearWays(doc: SceneDoc, character: string, f: FaceMeasures) {
  const head = characterParts(doc, character).get('Head');
  const meshes = (head ? [head] : doc.childIds(character))
    .map((id) => doc.getObject(id))
    .filter((o): o is ObjectData => o?.type === 'MESH' && !!o.data);
  let best: { target: string; vertices: number; left: number[][]; right: number[][] } | null = null;
  for (const o of meshes) {
    const [left, right] = (['L', 'R'] as const).map((side) => wayDown(doc, o.data!, f, side));
    if (left.length + right.length > (best ? best.left.length + best.right.length : 0))
      best = { target: o.id, vertices: doc.getMesh(o.data!)!.positions.length / 3, left, right };
  }
  return best;
}

/** Radius of a tear on a face (m). */
export const tearSize = (f: FaceMeasures): number => Math.round(0.018 * f.H * 1e5) / 1e5;

/** Lays the tears of a character that got another head over its new cheeks; what runs, and when, stays. */
export function refreshTears(doc: SceneDoc, character: string, f: FaceMeasures): void {
  const o = tearsOf(doc, character);
  const ways = o && tearWays(doc, character, f);
  if (!o || !ways) return;
  doc.updateObject(o.id, {
    modifiers: o.modifiers.map((m) => {
      if (m.type !== 'TEARS') return m;
      const p = m.params as { left?: unknown[]; right?: unknown[] };
      return {
        ...m,
        params: {
          ...m.params,
          ...{ target: ways.target, vertices: ways.vertices, size: tearSize(f) },
          left: p.left?.length ? ways.left : [],
          right: p.right?.length ? ways.right : [],
        },
      };
    }),
  });
}
