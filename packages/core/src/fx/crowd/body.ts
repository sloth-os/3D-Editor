import type { Mat4, Vec3 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import { SceneDoc } from '../../doc/scene-doc';
import type { MaterialData } from '../../doc/types';
import { SceneEvaluator } from '../../eval/evaluate';
import { createMesh, type MeshData } from '../../mesh/types';
import { decodeFloat32 } from '../../mesh/shape-keys';
import { collapseDecimate } from '../../modifiers/decimate';
import { createCharacter } from '../../character/character';
import type { CharacterSpec } from '../../character/spec';
import { applyClip } from '../../clips/act/apply';
import { applyAnimalClip } from '../../clips/act/animals';
import { animalClip, libraryClip } from '../../clips/library';
import { moveAlongPath } from '../../desk/characters';
import { requireActor } from '../../desk/characters/rig';
import { isHumanoidKind } from '../../desk/characters/kinds';
import { base64Encode, stableStringify } from '../../util/json';
import { CROWD_PARTS, packMatrices, type CrowdBody, type CrowdLoop, type CrowdPart } from './data';

/*
 * The bodies of a crowd. A character is made once in a scene of its own, thinned to a tenth of its faces, its
 * parts joined into one mesh that carries their colours at the vertices, and the matrices of its bones taken
 * down while it does what the crowd is to do.
 */

const FPS = 24;
/** Moments of a loop that are kept a second, and at most. */
const PER_SECOND = 10;
const MOST_STEPS = 64;

/** What the members of a crowd do; walking has its own speed. */
export interface LoopWish {
  name: string;
  /** Clip of the library. */
  clip?: string;
  mirror?: boolean;
  /** Metres a second. */
  walk?: number;
}

export interface MadeBody {
  mesh: MeshData;
  body: CrowdBody;
  /** Names of the loops asked for that this kind of body has not. */
  missing: string[];
}

const SKIN: ReadonlySet<string> = new Set(['Body', 'Head']);
const BOTTOM: ReadonlySet<string> = new Set(['Trousers', 'Skirt', 'Shorts', 'Leggings', 'Jeans']);
const SHOES: ReadonlySet<string> = new Set(['Boots', 'Sneakers', 'Shoes', 'Sandals', 'Socks', 'Slippers']);
const OTHER: ReadonlySet<string> = new Set(['Eyes', 'Glasses', 'Teeth', 'Horns', 'Tail', 'Claws']);

/** Slots of a crowd's materials: soft skin, dull cloth, hair and eyes with a shine. */
export const CROWD_SLOTS = ['Skin', 'Cloth', 'Shine'] as const;

interface Thin {
  mesh: MeshData;
  parts: Uint8Array;
  /** Bones that hold the mesh, and four of them with weights for each vertex. */
  bones: string[];
  skin: Uint8Array;
  height: number;
}

/** The nearest vertex of `p` for each vertex of `q`, over a grid. */
function nearest(p: readonly number[], q: readonly number[]): Int32Array {
  const cell = 0.03;
  const key = (x: number, y: number, z: number) =>
    (Math.floor(x / cell) + 4096) * 67108864 + (Math.floor(y / cell) + 4096) * 8192 + Math.floor(z / cell);
  const grid = new Map<number, number[]>();
  for (let v = 0; v * 3 < p.length; v++) {
    const k = key(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
    const list = grid.get(k);
    if (list) list.push(v);
    else grid.set(k, [v]);
  }
  const out = new Int32Array(q.length / 3);
  for (let i = 0; i < out.length; i++) {
    const [x, y, z] = [q[i * 3], q[i * 3 + 1], q[i * 3 + 2]];
    let best = -1;
    let least = Infinity;
    const look = (v: number) => {
      const d = (p[v * 3] - x) ** 2 + (p[v * 3 + 1] - y) ** 2 + (p[v * 3 + 2] - z) ** 2;
      if (d < least) {
        least = d;
        best = v;
      }
    };
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) grid.get(key(x + a * cell, y + b * cell, z + c * cell))?.forEach(look);
    if (best < 0) for (let v = 0; v * 3 < p.length; v++) look(v);
    out[i] = best;
  }
  return out;
}

const partOf = (name: string): CrowdPart =>
  SKIN.has(name)
    ? 'SKIN'
    : name === 'Hair' || name === 'Beard'
      ? 'HAIR'
      : BOTTOM.has(name)
        ? 'BOTTOM'
        : SHOES.has(name)
          ? 'SHOES'
          : OTHER.has(name)
            ? 'OTHER'
            : 'TOP';

/** Joins the thinned parts of the character of `doc` into one mesh. */
function thinned(doc: SceneDoc, parts: { part: string; id: string }[], detail: number): Thin {
  const positions: number[] = [];
  const faces: number[][] = [];
  const faceMaterials: number[] = [];
  const colors: number[] = [];
  const of: number[] = [];
  const skin: number[] = [];
  const bones: string[] = [];
  const boneOf = new Map<string, number>();
  let top = 0;
  for (const { part, id } of parts) {
    const o = doc.getObject(id)!;
    const whole = doc.getMesh(o.data!)!;
    const count = whole.faces.length;
    // small things (glasses, a hat) keep their shape, large ones may lose more
    const want = Math.max(Math.min(count, 60), count * (part === 'Eyes' ? 0.12 : 0.085) * detail);
    const thin = want < count * 0.9 ? collapseDecimate(whole, want / count, { triangulate: true }) : whole;
    const from = nearest(whole.positions, thin.positions);
    const groups = doc.getVertexGroups(o.data!).map((g) => ({ name: g.name, w: decodeFloat32(g.weights) }));
    const slots = o.material_slots.map((s) => (s ? doc.getMaterial(s) : null));
    const kind = partOf(part);
    const slot = kind === 'SKIN' ? 0 : kind === 'HAIR' || kind === 'OTHER' ? 2 : 1;
    const placed = new Map<number, number>();
    const vertex = (v: number, m: number): number => {
      const k = v * 64 + m;
      const known = placed.get(k);
      if (known !== undefined) return known;
      const n = positions.length / 3;
      placed.set(k, n);
      const s = from[v];
      positions.push(thin.positions[v * 3], thin.positions[v * 3 + 1], thin.positions[v * 3 + 2]);
      top = Math.max(top, thin.positions[v * 3 + 2]);
      const c = tint(slots[m], whole, s);
      colors.push(...c, 1);
      // the borders and patterns of a cloth keep their colour when the cloth takes another
      of.push(CROWD_PARTS.indexOf(m > 0 && (kind === 'TOP' || kind === 'BOTTOM') ? 'OTHER' : kind));
      const held = groups
        .map((g) => ({ name: g.name, w: g.w[s] ?? 0 }))
        .filter((g) => g.w > 0.01)
        .sort((a, b) => b.w - a.w)
        .slice(0, 4);
      const all = held.reduce((a, g) => a + g.w, 0) || 1;
      for (let i = 0; i < 4; i++) {
        const g = held[i];
        let b = 0;
        if (g) {
          if (!boneOf.has(g.name)) boneOf.set(g.name, bones.push(g.name) - 1);
          b = boneOf.get(g.name)!;
        }
        skin.push(b);
      }
      for (let i = 0; i < 4; i++) skin.push(held[i] ? Math.round((held[i].w / all) * 255) : 0);
      return n;
    };
    thin.faces.forEach((f, i) => {
      const m = Math.min(63, thin.faceMaterials[i] ?? 0);
      faces.push(f.map((v) => vertex(v, m)));
      faceMaterials.push(slot);
    });
  }
  return {
    mesh: createMesh({ positions, faces, faceMaterials, faceSmooth: faces.map(() => true), colors }),
    parts: Uint8Array.from(of),
    bones,
    skin: Uint8Array.from(skin),
    height: top,
  };
}

function tint(m: MaterialData | null, mesh: MeshData, v: number): Vec3 {
  const c = m?.base_color ?? [0.8, 0.8, 0.8, 1];
  const k = mesh.colors;
  return [0, 1, 2].map((a) => c[a] * (k ? (k[v * 4 + a] ?? 1) : 1)) as unknown as Vec3;
}

/** The matrices of `bones` at `frame`, as the body stands in the space it walks in: three rows each. */
function matricesAt(ev: SceneEvaluator, id: string, bones: readonly string[], frame: number, back: Vec3) {
  const o = ev.evaluate(frame, { forRender: true }).byId.get(id)!;
  const world = o.worldMatrix;
  const out = new Float64Array(bones.length * 12);
  bones.forEach((name, i) => {
    const b = o.pose?.bones.get(name);
    let m: Mat4 = world;
    if (b) m = multiply4(world, multiply4(b.matrix, invert4(b.rest)));
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) out[i * 12 + r * 4 + c] = m[c * 4 + r];
      out[i * 12 + r * 4 + 3] = m[12 + r] - back[r];
    }
  });
  return out;
}

const difference = (a: Float64Array, b: Float64Array): number => {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return d;
};

/** One loop of what the character `id` does in a copy of its scene; null when its kind cannot do it. */
function loopOf(bytes: Uint8Array, id: string, bones: string[], w: LoopWish): CrowdLoop | null {
  const doc = SceneDoc.fromSnapshot(bytes);
  const meta = requireActor(doc, id);
  const ev = new SceneEvaluator(doc);
  const steps = (s: number) => Math.min(MOST_STEPS, Math.max(8, Math.round(s * PER_SECOND)));
  if (w.walk) {
    // heads for -Y; the middle of the way has neither start nor stop in it
    const speed = w.walk;
    const start = FPS * 5;
    moveAlongPath(doc, id, [[0, -speed * 12, 0]], { frame_start: 1, speed_mps: speed });
    const at = (f: number) => matricesAt(ev, id, bones, f, [0, (-speed * f) / FPS, 0]);
    const first = at(start);
    // one round ends where the bones are as they were at its beginning
    let best = 0;
    let least = Infinity;
    let most = 0;
    const seen: number[] = [];
    for (let f = 6; f <= FPS * 2.4; f += 0.5) {
      const d = difference(first, at(start + f));
      seen.push(d);
      most = Math.max(most, d);
    }
    for (let i = 1; i < seen.length - 1; i++)
      if (seen[i] <= seen[i - 1] && seen[i] <= seen[i + 1] && seen[i] < most * 0.06) {
        best = 6 + i * 0.5;
        break;
      }
    if (!best) return null;
    for (let f = best - 0.5; f <= best + 0.5; f += 0.05) {
      const d = difference(first, at(start + f));
      if (d < least) [least, best] = [d, f];
    }
    const n = Math.max(12, steps((best / FPS) * 1.6));
    const all: number[] = [];
    // centred on the way, so that the member is where its place on the way says
    let mid = 0;
    const rounds = Array.from({ length: n }, (_, k) => at(start + (best * k) / n));
    for (const r of rounds) mid += r[7] / n;
    for (const r of rounds) {
      for (let b = 0; b < bones.length; b++) r[b * 12 + 7] -= mid;
      all.push(...r);
    }
    const seconds = best / FPS;
    return { name: w.name, seconds, steps: n, stride: seconds * speed, data: packMatrices(all) };
  }
  let seconds: number;
  if (isHumanoidKind(meta.kind)) {
    const clip = libraryClip(w.clip ?? 'idle');
    if (!clip) return null;
    seconds = clip.seconds;
    applyClip(doc, id, clip, {
      frame: 1,
      face: false,
      mirror: w.mirror,
      blend_in: 0,
      blend_out: 0,
      ...(clip.loop && { repeat: 1 }),
    });
  } else {
    const clip = animalClip(w.clip ?? 'stand_idle');
    if (!clip) return null;
    seconds = clip.seconds;
    applyAnimalClip(doc, meta, clip, { frame: 1, blend_in: 0, blend_out: 0 });
  }
  const n = steps(seconds);
  const all: number[] = [];
  for (let k = 0; k < n; k++) all.push(...matricesAt(ev, id, bones, 1 + (seconds * FPS * k) / n, [0, 0, 0]));
  return { name: w.name, seconds, steps: n, data: packMatrices(all) };
}

/** Bodies made lately: making a person again takes seconds. Their making depends on nothing but the key. */
const made = new Map<string, MadeBody>();
const KEPT = 24;

/** Makes the body of `spec` with its loops. */
export function crowdBody(spec: CharacterSpec, loops: readonly LoopWish[], detail: number): MadeBody {
  const key = stableStringify([spec, loops, detail]);
  const known = made.get(key);
  if (known) return known;
  const doc = SceneDoc.create({ empty: true });
  const c = createCharacter(doc, spec);
  const thin = thinned(doc, c.parts, detail);
  const id = c.character;
  // the bones alone from here on
  doc.removeObjects(c.parts.map((p) => p.id));
  const bytes = doc.toSnapshot();
  const missing: string[] = [];
  const out: CrowdLoop[] = [];
  for (const w of loops) {
    const l = loopOf(bytes, id, thin.bones, w);
    if (l) out.push(l);
    else missing.push(w.name);
  }
  const body: MadeBody = {
    mesh: thin.mesh,
    body: {
      kind: 'BODY',
      bones: thin.bones.length,
      skin: base64Encode(thin.skin),
      parts: base64Encode(thin.parts),
      loops: out,
      height: thin.height,
    },
    missing,
  };
  made.set(key, body);
  if (made.size > KEPT) made.delete(made.keys().next().value!);
  return body;
}
