import type { Mat4, Vec3 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import { SceneDoc } from '../../doc/scene-doc';
import type { MaterialData } from '../../doc/types';
import { SceneEvaluator } from '../../eval/evaluate';
import { createMesh, type MeshData } from '../../mesh/types';
import { computeVertexNormals } from '../../mesh/normals';
import { decodeFloat32 } from '../../mesh/shape-keys';
import { collapseDecimate } from '../../modifiers/decimate';
import { createCharacter } from '../../character/character';
import { specInOutfit, type CharacterSpec } from '../../character/spec';
import { USUAL_OUTFIT } from '../../character/worn';
import { applyClip } from '../../clips/act/apply';
import { applyAnimalClip } from '../../clips/act/animals';
import { animalClip, libraryClip } from '../../clips/library';
import { moveAlongPath } from '../../desk/characters';
import { requireActor } from '../../desk/characters/rig';
import { isHumanoidKind } from '../../desk/characters/kinds';
import { base64Encode, stableStringify } from '../../util/json';
import { CROWD_PARTS, packMatrices, type CrowdBody, type CrowdLoop, type CrowdPart } from './data';

/*
 * The bodies of a crowd. A character is made once in a scene of its own, thinned to some five thousand
 * faces, its parts joined into one mesh that carries their colours at the vertices, and the matrices of its bones taken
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
  /** Seated all the while: the clip moves the upper body alone. */
  seated?: boolean;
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

/** A vertex that faces the other way counts as this much further away (m) when the nearest is looked for. */
const TURNED_AWAY = 0.09;

/**
 * The vertex of `whole` each vertex of `thin` stands for: the nearest one that faces the same way, over a
 * grid. The cuff of a hanging sleeve is nearer to the hip than to the next point of the sleeve, but it looks
 * at the hip: taken by distance alone it would stay there when the arm goes up.
 */
function standsFor(whole: MeshData, thin: MeshData): Int32Array {
  const [p, q] = [whole.positions, thin.positions];
  const [pn, qn] = [computeVertexNormals(whole), computeVertexNormals(thin)];
  const cell = 0.03;
  const key = (x: number, y: number, z: number) => (x + 4096) * 67108864 + (y + 4096) * 8192 + z;
  const at = (x: number) => Math.floor(x / cell);
  const grid = new Map<number, number[]>();
  for (let v = 0; v * 3 < p.length; v++) {
    const k = key(at(p[v * 3]), at(p[v * 3 + 1]), at(p[v * 3 + 2]));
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
      if (d >= least) return;
      const same = pn[v * 3] * qn[i * 3] + pn[v * 3 + 1] * qn[i * 3 + 1] + pn[v * 3 + 2] * qn[i * 3 + 2];
      const far = d + ((1 - same) / 2) * TURNED_AWAY ** 2;
      if (far < least) {
        least = far;
        best = v;
      }
    };
    const [a, b, c] = [at(x), at(y), at(z)];
    // ring by ring around the place, until nothing in the next one can be nearer
    for (let ring = 0; ring < 8 && ((ring - 1) * cell) ** 2 < least; ring++)
      for (let da = -ring; da <= ring; da++)
        for (let db = -ring; db <= ring; db++)
          for (let dc = -ring; dc <= ring; dc++)
            if (Math.max(Math.abs(da), Math.abs(db), Math.abs(dc)) === ring)
              grid.get(key(a + da, b + db, c + dc))?.forEach(look);
    if (best < 0) for (let v = 0; v * 3 < p.length; v++) look(v);
    out[i] = best;
  }
  return out;
}

/**
 * Points on the rim of a cuff look neither here nor there: one that shares its bones with hardly any of the
 * points around it in `thin` stands for what the one of them stands for that is most at one with the rest.
 */
function atOne(thin: MeshData, from: Int32Array, weights: readonly ArrayLike<number>[]): void {
  const around: Set<number>[] = Array.from(from, () => new Set());
  for (const f of thin.faces)
    f.forEach((v, k) => {
      const w = f[(k + 1) % f.length];
      around[v].add(w);
      around[w].add(v);
    });
  const share = (a: number, b: number): boolean => {
    let n = 0;
    for (const w of weights) n += Math.min(w[a] ?? 0, w[b] ?? 0);
    return n > 0.1;
  };
  for (let pass = 0; pass < 3; pass++)
    around.forEach((ring, v) => {
      const fits = (s: number): number => [...ring].filter((n) => share(s, from[n])).length;
      let most = fits(from[v]);
      if (most * 4 >= ring.size) return;
      for (const n of ring) {
        const k = fits(from[n]);
        if (k > most) [most, from[v]] = [k, from[n]];
      }
    });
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

/**
 * Locks of hair are many small closed bodies, which lose hardly a face when edges are drawn together: here
 * what lies in one small box becomes a point, in boxes as large as it takes.
 */
function clustered(m: MeshData, want: number): MeshData {
  const p = m.positions;
  for (let cell = 0.008; ; cell *= 1.25) {
    const boxes = new Map<string, number>();
    const sum: number[] = [];
    const to = new Int32Array(p.length / 3);
    for (let v = 0; v < to.length; v++) {
      const k = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
      let n = boxes.get(k);
      if (n === undefined) {
        boxes.set(k, (n = sum.length / 4));
        sum.push(0, 0, 0, 0);
      }
      to[v] = n;
      for (let a = 0; a < 3; a++) sum[n * 4 + a] += p[v * 3 + a];
      sum[n * 4 + 3]++;
    }
    const known = new Set<string>();
    const faces = m.faces.flatMap((f) => {
      const g = f.map((v) => to[v]).filter((v, k, l) => v !== l[(k + 1) % l.length]);
      if (g.length < 3 || new Set(g).size < g.length) return [];
      const key = [...g].sort((a, b) => a - b).join();
      if (known.has(key)) return [];
      known.add(key);
      return [g];
    });
    if (faces.length > want * 1.15 && cell < 0.2) continue;
    return createMesh({
      positions: Array.from({ length: (sum.length / 4) * 3 }, (_, i) => {
        const n = Math.floor(i / 3) * 4;
        return sum[n + (i % 3)] / sum[n + 3];
      }),
      faces,
    });
  }
}

/** Faces a part may have at detail 1. */
const BUDGET: Partial<Record<CrowdPart, number>> = {
  SKIN: 700,
  HAIR: 1000,
  TOP: 750,
  BOTTOM: 450,
  SHOES: 220,
  OTHER: 160,
};

/** The same of parts that need more, or less: what one looks at first is the face. */
const BUDGET_OF: Record<string, number> = { Head: 1100, Eyes: 300 };

/** Triangles of a mesh. */
const corners = (m: MeshData): number => m.faces.reduce((n, f) => n + f.length - 2, 0);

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
    const want = Math.min(count, Math.max(60, (BUDGET_OF[part] ?? BUDGET[partOf(part)] ?? 500) * detail));
    // Borders of stuffs and seams would hold their places: colours are taken over point by point instead. Not
    // so in a face, where brows, lips and the iris have to keep theirs.
    const drawn = part === 'Head' || part === 'Eyes';
    const plain: MeshData = {
      ...whole,
      uvs: null,
      colors: null,
      faceMaterials: drawn ? whole.faceMaterials : whole.faces.map(() => 0),
    };
    const thin =
      want >= count * 0.9
        ? plain
        : partOf(part) === 'HAIR'
          ? clustered(plain, want)
          : collapseDecimate(plain, want / corners(whole), { triangulate: true });
    const from = standsFor(whole, thin);
    const slotAt = new Uint8Array(whole.positions.length / 3);
    whole.faces.forEach((f, i) => f.forEach((v) => (slotAt[v] = Math.min(63, whole.faceMaterials[i] ?? 0))));
    const groups = doc.getVertexGroups(o.data!).map((g) => ({ name: g.name, w: decodeFloat32(g.weights) }));
    atOne(
      thin,
      from,
      groups.map((g) => g.w),
    );
    const slots = o.material_slots.map((s) => (s ? doc.getMaterial(s) : null));
    const kind = partOf(part);
    const slot = kind === 'SKIN' ? 0 : kind === 'HAIR' || kind === 'OTHER' ? 2 : 1;
    const placed = new Map<number, number>();
    const vertex = (v: number, stuff: number): number => {
      const s = from[v];
      const m = drawn ? stuff : slotAt[s];
      const known = placed.get(v * 64 + m);
      if (known !== undefined) return known;
      const n = positions.length / 3;
      placed.set(v * 64 + m, n);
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
      const stuff = Math.min(63, thin.faceMaterials[i] ?? 0);
      faces.push(f.map((v) => vertex(v, stuff)));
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
function loopOf(
  bytes: ReturnType<SceneDoc['toSnapshot']>,
  id: string,
  bones: string[],
  w: LoopWish,
): CrowdLoop | null {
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
  let from = 1;
  if (isHumanoidKind(meta.kind)) {
    const clip = libraryClip(w.clip ?? 'idle');
    if (!clip) return null;
    seconds = clip.seconds;
    if (w.seated) {
      const sits = libraryClip('sit_down')!;
      from = 1 + Math.ceil(sits.seconds * FPS);
      const still = { face: false, blend_in: 0, blend_out: 0, seat: SEAT };
      applyClip(doc, id, sits, { ...still, frame: 1 });
      applyClip(doc, id, libraryClip('sit_idle')!, { ...still, frame: from, repeat: 1 });
    }
    if (!w.seated || clip.id !== 'sit_idle')
      applyClip(doc, id, clip, {
        frame: from,
        face: false,
        blend_in: 0,
        blend_out: 0,
        ...(w.seated && { layer: 'upper' as const, blend_in: 5, blend_out: 6 }),
        ...(clip.loop && { repeat: 1 }),
      });
  } else {
    const clip = animalClip(w.clip ?? 'stand_idle');
    if (!clip) return null;
    seconds = clip.seconds;
    applyAnimalClip(doc, meta, clip, { frame: 1, blend_in: 0, blend_out: 0 });
  }
  const back: Vec3 = [0, 0, 0];
  if (w.seated) {
    // whoever sits is where the seat is, not where the feet are
    const o = ev.evaluate(from).byId.get(id)!;
    const hips = o.pose?.bones.get('hips');
    if (hips) back[1] = multiply4(o.worldMatrix, hips.matrix)[13];
  }
  const n = steps(seconds);
  const at = (k: number) => matricesAt(ev, id, bones, from + (seconds * FPS * k) / n, back);
  const first = at(0);
  // the last moment leads to the first, whatever the clip leaves between them
  const gap = at(n - 0.01).map((v, i) => first[i] - v);
  const all: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = k / n;
    const share = t * t * (3 - 2 * t);
    all.push(...at(k).map((v, i) => v + gap[i] * share));
  }
  return { name: w.name, seconds, steps: n, data: packMatrices(all) };
}

/** Height of a seat (m). */
export const SEAT = 0.44;

/** Bodies made lately: making a person again takes seconds. Their making depends on nothing but the key. */
const made = new Map<string, MadeBody>();
const KEPT = 24;

/** Makes the body of `spec` with its loops. */
export function crowdBody(person: CharacterSpec, loops: readonly LoopWish[], detail: number): MadeBody {
  // (in the clothes it always wears)
  const spec = specInOutfit(person, USUAL_OUTFIT);
  const key = stableStringify([spec, loops, detail]);
  const known = made.get(key);
  if (known) return known;
  const doc = SceneDoc.create({ empty: true });
  // (a coarse character is made in a third of the time)
  const c = createCharacter(doc, {
    ...spec,
    detail: detail > 1.5 ? 1 : 0,
    // (nobody in a crowd is near enough for single hairs)
    hair: { ...spec.hair, look: 'SCULPTED' },
    // stripes finer than the mesh would come out as spots
    ...(detail < 2 && {
      clothes: spec.clothes?.map(({ pattern: _p, pattern_color: _c, ...worn }) => worn),
    }),
  });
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
