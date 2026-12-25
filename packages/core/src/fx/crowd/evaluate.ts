import type { Vec3 } from '../../math/types';
import { multiply4 } from '../../math/mat4';
import type { SceneDoc } from '../../doc/scene-doc';
import type { EvaluatedObject } from '../../eval/evaluate';
import type { EvaluatedInstance } from '../../instancing/types';
import type { MeshData } from '../../mesh/types';
import { hash01 } from '../../instancing/random';
import { base64Decode } from '../../util/json';
import {
  CROWD_PARTS,
  crowdBodyOf,
  crowdOf,
  skinned,
  unpackMatrices,
  type CrowdBody,
  type CrowdData,
} from './data';
import { CrowdPlaces, type Member } from './place';

/*
 * The crowds of a frame: an instance for each member, and the few meshes they share. A body is bent once for
 * each moment of its loop and each dress that is asked for, so that a thousand people cost what fifty meshes do.
 */

interface CrowdContext {
  doc: SceneDoc;
  frame: number;
  objects: readonly EvaluatedObject[];
  byId: ReadonlyMap<string, EvaluatedObject>;
}

export interface CrowdResult {
  instances: EvaluatedInstance[];
  /** The bodies as they are bent and dressed at this frame: `sourceId` of the instances. */
  variants: EvaluatedObject[];
}

/** Below this share of the picture's height a member is drawn from the coarse mesh. */
const FAR = 0.08;

/** A body as it is read from the document. */
interface Read {
  skin: Uint8Array;
  parts: Uint8Array;
  loops: Map<string, { seconds: number; steps: number; stride?: number; m: Float32Array }>;
}

const read = new WeakMap<object, Read>();
function readBody(b: CrowdBody): Read {
  let r = read.get(b);
  if (!r) {
    const loops = b.loops.map(
      (l) =>
        [
          l.name,
          { seconds: l.seconds, steps: l.steps, stride: l.stride, m: unpackMatrices(l.data) },
        ] as const,
    );
    read.set(b, (r = { skin: base64Decode(b.skin), parts: base64Decode(b.parts), loops: new Map(loops) }));
  }
  return r;
}

interface Shape {
  mesh: MeshData;
  skin: Uint8Array;
  parts: Uint8Array;
}

/** The coarse shapes of bodies, by their mesh. */
const coarse = new WeakMap<MeshData, Shape>();

/** The body with all that lies in one small box, on one bone and of one part and stuff drawn into a point. */
function coarseShape(s: Shape, height: number): Shape {
  const known = coarse.get(s.mesh);
  if (known) return known;
  const { mesh, skin, parts } = s;
  const cell = height / 34;
  const slotOf = new Uint8Array(parts.length);
  mesh.faces.forEach((f, i) => f.forEach((v) => (slotOf[v] = mesh.faceMaterials[i] ?? 0)));
  const p = mesh.positions;
  const boxes = new Map<string, number>();
  const to = new Int32Array(parts.length);
  const sum: number[] = [];
  const first: number[] = [];
  for (let v = 0; v < parts.length; v++) {
    const k =
      [0, 1, 2].map((a) => Math.floor(p[v * 3 + a] / cell)).join() +
      `|${skin[v * 8]}|${parts[v]}|${slotOf[v]}`;
    let n = boxes.get(k);
    if (n === undefined) {
      boxes.set(k, (n = first.length));
      first.push(v);
      sum.push(0, 0, 0, 0);
    }
    to[v] = n;
    for (let a = 0; a < 3; a++) sum[n * 4 + a] += p[v * 3 + a];
    sum[n * 4 + 3]++;
  }
  const faces: number[][] = [];
  const faceMaterials: number[] = [];
  mesh.faces.forEach((f, i) => {
    const g = f.map((v) => to[v]).filter((v, k, l) => v !== l[(k + 1) % l.length]);
    if (g.length < 3 || new Set(g).size < g.length) return;
    faces.push(g);
    faceMaterials.push(mesh.faceMaterials[i] ?? 0);
  });
  const c = mesh.colors!;
  const out: Shape = {
    mesh: {
      ...mesh,
      positions: first.flatMap((_, n) => [0, 1, 2].map((a) => sum[n * 4 + a] / sum[n * 4 + 3])),
      faces,
      faceMaterials,
      faceSmooth: faces.map(() => true),
      colors: first.flatMap((v) => c.slice(v * 4, v * 4 + 4)),
    },
    skin: Uint8Array.from(first.flatMap((v) => [...skin.subarray(v * 8, v * 8 + 8)])),
    parts: Uint8Array.from(first.map((v) => parts[v])),
  };
  coarse.set(mesh, out);
  return out;
}

/** Shades a top or trousers may have instead of its own: cloth as it is worn, none of them loud. */
const CLOTHS: readonly Vec3[] = [
  [0.55, 0.52, 0.45],
  [0.05, 0.09, 0.18],
  [0.33, 0.07, 0.05],
  [0.1, 0.2, 0.13],
  [0.5, 0.3, 0.08],
  [0.16, 0.16, 0.17],
  [0.14, 0.25, 0.4],
  [0.4, 0.16, 0.2],
];
const LEGS: readonly Vec3[] = [
  [0.05, 0.08, 0.16],
  [0.07, 0.07, 0.08],
  [0.26, 0.19, 0.11],
  [0.15, 0.17, 0.18],
  [0.11, 0.07, 0.04],
];

/** The colours of a body in one of its dresses; dress 0 is its own. */
function dressed(s: Shape, dress: number, colors: readonly Vec3[], body: number): number[] {
  const c = s.mesh.colors ?? [];
  if (!colors.length && dress === 0) return c;
  const pick = (list: readonly Vec3[], ch: number): Vec3 =>
    list[Math.floor(hash01(0x5eed + ch, body * 16 + dress, ch) * list.length)];
  const top = pick(colors.length ? colors : CLOTHS, 1);
  const legs = dress ? pick(LEGS, 2) : null;
  const shade = 0.8 + 0.4 * hash01(0x5eed, body * 16 + dress, 3);
  const TOP = CROWD_PARTS.indexOf('TOP');
  const BOTTOM = CROWD_PARTS.indexOf('BOTTOM');
  const out = c.slice();
  for (let v = 0; v < s.parts.length; v++) {
    const to = s.parts[v] === TOP ? top : s.parts[v] === BOTTOM ? legs : null;
    if (to) for (let a = 0; a < 3; a++) out[v * 4 + a] = Math.min(1, to[a] * shade);
  }
  return out;
}

interface Kept {
  meshes: Map<string, MeshData>;
  colors: Map<string, number[]>;
}
/** Bent meshes of a document: a loop comes back to the same moments, and blur asks for a frame's neighbours. */
const kept = new WeakMap<SceneDoc, Kept>();
const MOST_KEPT = 700;

const kit = (doc: SceneDoc): Kept => {
  let k = kept.get(doc);
  if (!k) kept.set(doc, (k = { meshes: new Map(), colors: new Map() }));
  return k;
};

/** The matrices of the bones at a moment of a loop. */
function moment(r: Read, loop: string, phase: number): Float64Array | null {
  const l = r.loops.get(loop) ?? r.loops.values().next().value;
  if (!l) return null;
  const u = phase * l.steps;
  const i = Math.floor(u) % l.steps;
  const j = (i + 1) % l.steps;
  const n = l.m.length / l.steps;
  const t = u - Math.floor(u);
  const m = new Float64Array(n);
  for (let k = 0; k < n; k++) m[k] = l.m[i * n + k] * (1 - t) + l.m[j * n + k] * t;
  return m;
}

function bent(shape: Shape, r: Read, m: Pick<Member, 'loop' | 'phase' | 'from'>, colors: number[]): MeshData {
  const at = moment(r, m.loop, m.phase);
  if (!at) return { ...shape.mesh, colors };
  const was = m.from && moment(r, m.from.loop, m.from.phase);
  if (was) for (let k = 0; k < at.length; k++) at[k] += (was[k] - at[k]) * m.from!.left;
  return skinned(shape.mesh, shape.skin, at, colors);
}

/** Moments are rounded, so that members who do the same at the same time share a mesh. */
const MOMENTS = 20000;
const rounded = (u: number): number => Math.round(u * MOMENTS) % MOMENTS;

/** The members of one crowd at a frame, in its own space, with the bodies they are copies of. */
export function crowdMembers(
  c: CrowdData,
  bodies: readonly CrowdBody[],
  frame: number,
  fps: number,
): Member[] {
  return new CrowdPlaces(
    c,
    bodies.map((b) => ({ loops: readBody(b).loops })),
    fps,
  ).members(frame);
}

export function evaluateCrowds(ctx: CrowdContext): CrowdResult {
  const { doc, frame, byId } = ctx;
  const instances: EvaluatedInstance[] = [];
  const variants = new Map<string, EvaluatedObject>();
  const { fps, camera } = doc.getScene();
  const cam = camera ? byId.get(camera) : undefined;
  const lens = cam?.camera as { type?: string; lens?: number; sensor_width?: number } | undefined;
  // height of the picture in the plane one metre away, for a wide picture
  const view =
    lens && lens.type !== 'ORTHO' ? ((lens.sensor_width ?? 36) / (lens.lens ?? 50)) * 0.5625 : null;
  const store = kit(doc);
  for (const o of ctx.objects) {
    const c = crowdOf(o.data);
    if (!c || (!o.visible && !o.renderVisible)) continue;
    const sources = c.bodies.flatMap((id) => {
      const s = byId.get(id);
      const body = crowdBodyOf(s?.data);
      return s?.mesh && body ? [{ s, body, r: readBody(body) }] : [];
    });
    if (!sources.length) continue;
    const places = new CrowdPlaces(
      c,
      sources.map((x) => ({ loops: x.r.loops })),
      fps || 24,
    );
    const tones = c.colors.length ? JSON.stringify(c.colors) : '';
    places.members(frame).forEach((m, i) => {
      const { s, body, r } = sources[m.body];
      const matrix = multiply4(o.worldMatrix, m.matrix);
      let far = !cam && c.count > 300;
      if (cam && view) {
        const w = cam.worldMatrix;
        const d = Math.hypot(matrix[12] - w[12], matrix[13] - w[13], matrix[14] + body.height / 2 - w[14]);
        far = body.height / (d * view) < FAR;
      }
      const q = rounded(m.phase);
      const from = m.from && {
        loop: m.from.loop,
        phase: rounded(m.from.phase) / MOMENTS,
        left: Math.round(m.from.left * 100) / 100,
      };
      const over = from ? `<${from.loop}:${rounded(from.phase)}:${from.left}` : '';
      const id = `${s.id}@${m.loop}:${q}${over}:${m.dress}${far ? 'f' : ''}${tones && `:${tones}`}`;
      if (!variants.has(id)) {
        const key = `${s.meshKey ?? ''}|${id}|${body.loops.find((l) => l.name === m.loop)?.data.length ?? 0}`;
        let mesh = store.meshes.get(key);
        if (!mesh) {
          let shape: Shape = { mesh: s.mesh!, skin: r.skin, parts: r.parts };
          if (far) shape = coarseShape(shape, body.height);
          const cKey = `${s.meshKey ?? ''}|${s.id}|${m.dress}|${far}|${tones}`;
          let colors = store.colors.get(cKey);
          if (!colors) store.colors.set(cKey, (colors = dressed(shape, m.dress, c.colors, m.body)));
          mesh = bent(shape, r, { loop: m.loop, phase: q / MOMENTS, from }, colors);
        } else store.meshes.delete(key);
        store.meshes.set(key, mesh);
        variants.set(id, { ...s, id, mesh, baseMesh: mesh, meshKey: `crowd ${key}` });
      }
      instances.push({
        id: `${o.id}:${i}`,
        ownerId: o.id,
        sourceId: id,
        matrix,
        // birds far up are none of what shadows and bounds are fitted to
        ...(c.move.form === 'FLOCK' && { particle: true }),
      });
    });
  }
  const most = Math.max(MOST_KEPT, variants.size);
  for (const k of store.meshes.keys()) {
    if (store.meshes.size <= most) break;
    store.meshes.delete(k);
  }
  if (store.colors.size > 400) store.colors.clear();
  return { instances, variants: [...variants.values()] };
}
