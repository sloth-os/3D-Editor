import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, ObjectData } from '../doc/types';
import { SceneEvaluator } from '../eval/evaluate';
import { appendMesh, createMesh, type MeshData } from '../mesh/types';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { OperatorError } from '../operators/context';
import { descendants } from '../desk/physics/common';
import { buildProp, type BuiltProp } from './props';
import { topLevel } from './surfaces';

/*
 * Models of the film's own in the places a set is made of: an object with what hangs from it, or a collection,
 * taken as one mesh that stands like a prop of the catalogue: feet on z = 0, front towards −Y, in metres. It is
 * kept as a hidden object, and everything a set shows of it is that one mesh. A plan names it `own:<object id>`
 * where it names a prop of the catalogue elsewhere.
 */

/** Custom property of the object that holds such a model (JSON of {@link OwnInfo}). */
export const OWN_MODEL_PROP = 'own_model';
/** What a piece or a layer calls such a model. */
export const OWN = 'own:';
/** Faces such a model has at most: a set repeats it. */
export const OWN_MOST_FACES = 200_000;
const COLLECTION_NAME = 'Own Models';

/**
 * Which place of a model is its origin. x: its middle, or its left edge (a door's hinge); y: its middle, or its back
 * (what hangs on a wall); z: its lowest point, its highest (what hangs from a ceiling) or its middle.
 */
export interface OwnAnchor {
  x: 'MIDDLE' | 'EDGE';
  y: 'MIDDLE' | 'BACK';
  z: 'FOOT' | 'MIDDLE' | 'TOP';
}
export const STANDING: OwnAnchor = { x: 'MIDDLE', y: 'MIDDLE', z: 'FOOT' };

export interface OwnInfo {
  name: string;
  /** What it was taken from: ids of the objects it begins with, or a collection. */
  from: string[];
  collection?: string;
  anchor: OwnAnchor;
  /** Where its front looked when it was taken (radians about Z; 0: −Y). */
  front: number;
  /** Height one sits at, and where its light is, when somebody has said so (in its own metres). */
  seat?: number;
  light_at?: Vec3;
  /** Where the light it has is: of its lamps, else of what glows. */
  light?: Vec3;
  /** Its glowing materials as they are while it does not burn: id → id. */
  off?: Record<string, string>;
  /** What hung from its source but was hidden when it was taken: the cutter of a hole. */
  left?: string[];
  /** What its sources were like, as a short number. */
  made: string;
}

export interface OwnModel extends OwnInfo {
  /** Id of the object that holds it. */
  id: string;
  /** Id of its mesh. */
  data: string;
  built: BuiltProp;
  /** Its materials, by slot. */
  materials: (string | null)[];
}

/** An entry of slots that is a material itself, not a colour of the set. */
export const ownEntry = (material: string | null): string => `@${material ?? ''}`;
export const isOwnEntry = (entry: string): boolean => entry.startsWith('@');
/** The material of such an entry; null: none, or one that is gone. */
export const ownMaterial = (doc: SceneDoc, entry: string): string | null => {
  const id = entry.slice(1);
  return id && doc.getMaterial(id) ? id : null;
};

const boxes = new WeakMap<MeshData, { min: Vec3; max: Vec3 }>();
function boxOf(mesh: MeshData): { min: Vec3; max: Vec3 } {
  const has = boxes.get(mesh);
  if (has) return has;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const P = mesh.positions;
  for (let i = 0; i < P.length; i++) {
    min[i % 3] = Math.min(min[i % 3], P[i]);
    max[i % 3] = Math.max(max[i % 3], P[i]);
  }
  const box = { min, max };
  boxes.set(mesh, box);
  return box;
}

/** The model an object holds; null when it holds none, or has lost its mesh. */
export function readOwn(doc: SceneDoc, id: string): OwnModel | null {
  const o = doc.getObject(id.startsWith(OWN) ? id.slice(OWN.length) : id);
  const text = o?.custom_props[OWN_MODEL_PROP];
  const mesh = o?.data && o.type === 'MESH' ? doc.getMesh(o.data) : null;
  if (!o || typeof text !== 'string' || !mesh?.faces.length) return null;
  let info: OwnInfo;
  try {
    info = JSON.parse(text) as OwnInfo;
  } catch {
    return null;
  }
  const built = { mesh, slots: o.material_slots.map(ownEntry), ...boxOf(mesh), data: o.data! };
  return { ...info, id: o.id, data: o.data!, materials: o.material_slots, built };
}

/** Whether an object is there to hold such a model. */
export const isOwnModel = (o: ObjectData | undefined): boolean =>
  typeof o?.custom_props[OWN_MODEL_PROP] === 'string';

/** Every model of its own the project keeps for its sets. */
export const listOwn = (doc: SceneDoc): OwnModel[] =>
  doc
    .listObjects()
    .filter(isOwnModel)
    .flatMap((o) => readOwn(doc, o.id) ?? []);

/** Builds the models a plan names: props of the catalogue, and the film's own. */
export type BuildModel = (model: string, params: Record<string, unknown>) => BuiltProp;

/** Nothing to see: a model of its own that somebody has deleted. */
const NOTHING: BuiltProp = { mesh: createMesh(), slots: [], min: [0, 0, 0], max: [0, 0, 0] };

export function modelsOf(doc: SceneDoc): BuildModel {
  const known = new Map<string, OwnModel | null>();
  return (model, params) => {
    if (!model.startsWith(OWN)) return buildProp(model, params);
    let own = known.get(model);
    if (own === undefined) known.set(model, (own = readOwn(doc, model)));
    if (!own) return NOTHING;
    return params.lit === false && own.off
      ? { ...own.built, slots: own.materials.map((m) => ownEntry((m && own.off![m]) || m)) }
      : own.built;
  };
}

/** Whether a model of its own glows: it has another look while it does not burn. */
export const burns = (own: OwnModel): boolean => Object.keys(own.off ?? {}).length > 0;

// ---------------------------------------------------------------- taking one

/** What is taken: an object by id or name with all that hangs from it, or a collection. */
export function sourceOf(doc: SceneDoc, ref: string): { roots: string[]; collection?: string; name: string } {
  const col = doc.getCollection(ref) ?? null;
  const o = col ? null : doc.resolveObject(ref);
  if (o) {
    if (o.type === 'ARMATURE' || o.custom_props.desk_actor !== undefined)
      throw new OperatorError(
        `'${o.name}' is a figure: a set is made of things. Give an object, or a collection of objects`,
        'INVALID_PARAMS',
      );
    return { roots: [o.id], name: o.name };
  }
  const named = col ?? doc.listCollections().find((c) => c.name === ref);
  if (named) {
    const inside = new Set([named.id]);
    for (let n = 0; n !== inside.size;) {
      n = inside.size;
      for (const c of doc.listCollections()) if (c.parent && inside.has(c.parent)) inside.add(c.id);
    }
    const all = doc.listObjects().filter((q) => inside.has(q.collection));
    const ids = new Set(all.map((q) => q.id));
    const roots = all.filter((q) => !q.parent || !ids.has(q.parent)).map((q) => q.id);
    if (roots.length) return { roots, collection: named.id, name: named.name };
  }
  throw new OperatorError(
    `There is no object or collection '${ref}' here. A thing of the library is brought in first: library_add (or ` +
      'library.append), then give its name',
    'NOT_FOUND',
  );
}

const partsOf = (doc: SceneDoc, roots: readonly string[]): ObjectData[] => [
  ...new Map(
    roots
      .flatMap((id) => [doc.getObject(id), ...descendants(doc, id)])
      .filter((o): o is ObjectData => !!o)
      .map((o) => [o.id, o]),
  ).values(),
];

/** A short number of what a model is taken from: shapes, places, materials. */
function markOfSource(doc: SceneDoc, parts: readonly ObjectData[], more: unknown): string {
  let [a, b] = [0x811c9dc5, 0x9e3779b9];
  const add = (v: number): void => {
    a = Math.imul(a ^ v, 0x01000193);
    b = Math.imul(b ^ v, 0x85ebca6b) + a;
  };
  const text = (s: string): void => {
    for (let i = 0; i < s.length; i++) add(s.charCodeAt(i));
  };
  text(JSON.stringify(more));
  for (const o of parts) {
    text(
      JSON.stringify([
        o.id,
        o.type,
        o.location,
        o.rotation_euler,
        o.scale,
        o.material_slots,
        o.modifiers,
        o.parent,
      ]),
    );
    const mesh = o.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
    if (!mesh) continue;
    for (const v of mesh.positions) add(Math.round(v * 1e5));
    for (const f of mesh.faces) for (const v of f) add(v);
    for (const v of mesh.faceMaterials) add(v);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** The turn about Z an upright object stands with; one that lies or leans keeps the axes of the scene. */
const turnOf = (m: Readonly<Mat4>): number => {
  const l = Math.hypot(m[8], m[9], m[10]);
  return l > 0 && m[10] / l > 0.999 ? Math.atan2(m[1], m[0]) : 0;
};

interface Taken {
  mesh: MeshData;
  slots: (string | null)[];
  light?: Vec3;
  left: string[];
  warnings: string[];
}

/** One mesh of everything that is shown of some objects, turned to the front and set on its origin. */
function take(
  doc: SceneDoc,
  parts: readonly ObjectData[],
  root: string,
  o: { front: number; anchor: OwnAnchor; frame: number; left?: readonly string[] },
): Taken {
  const only = new Set(parts.map((q) => q.id));
  const scene = new SceneEvaluator(doc).evaluate(o.frame, { forRender: true, only });
  const slots: (string | null)[] = [];
  const mesh = createMesh();
  const lights: Vec3[] = [];
  const shapes = scene.objects.filter((e) => e.mesh?.faces.length);
  // (what was put away when it was taken is hidden now, and is taken again all the same)
  const left =
    o.left ??
    (shapes.some((e) => e.renderVisible) ? shapes.filter((e) => !e.renderVisible).map((e) => e.id) : []);
  const warnings: string[] = [];
  const base = scene.byId.get(root);
  const turn = (base ? turnOf(base.worldMatrix) : 0) + o.front;
  const [c, s] = [Math.cos(-turn), Math.sin(-turn)];
  let painted = false;
  for (const e of scene.objects) {
    const at = (p: Readonly<Vec3>): Vec3 => {
      const [x, y, z] = transformPoint3(e.worldMatrix, p);
      return [x * c - y * s, x * s + y * c, z];
    };
    if (e.type === 'LIGHT') lights.push(at([0, 0, 0]));
    if (!e.mesh?.faces.length || left.includes(e.id)) continue;
    if (e.modifierErrors.length)
      throw new OperatorError(
        `'${e.name}' could not be worked out: ${e.modifierErrors.map((q) => q.message).join('; ')}`,
        'FAILED',
      );
    painted ||= !!e.mesh.paint;
    const names = e.data.material_slots.length ? e.data.material_slots : [null];
    const index = names.map((m) => {
      const i = slots.indexOf(m);
      return i >= 0 ? i : slots.push(m) - 1;
    });
    const first = mesh.faces.length;
    appendMesh(mesh, e.mesh, at);
    for (let i = first; i < mesh.faces.length; i++)
      mesh.faceMaterials[i] = index[Math.min(names.length - 1, mesh.faceMaterials[i])] ?? 0;
    // a mirrored part turns its faces inside out
    const m = e.worldMatrix;
    const det =
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[4] * (m[1] * m[10] - m[2] * m[9]) +
      m[8] * (m[1] * m[6] - m[2] * m[5]);
    if (det < 0)
      for (let i = first; i < mesh.faces.length; i++) {
        mesh.faces[i].reverse();
        const uv = mesh.uvs?.[i];
        if (!uv) continue;
        const turned: number[] = [];
        for (let k = uv.length - 2; k >= 0; k -= 2) turned.push(uv[k], uv[k + 1]);
        mesh.uvs![i] = turned;
      }
  }
  if (painted)
    warnings.push('What is painted on the faces stays behind: bake it into a picture of the material first');
  if (!mesh.faces.length) return { mesh, slots, left: [...left], warnings };
  const { min, max } = boxOf(mesh);
  boxes.delete(mesh);
  const by: Vec3 = [
    o.anchor.x === 'EDGE' ? min[0] : (min[0] + max[0]) / 2,
    o.anchor.y === 'BACK' ? max[1] : (min[1] + max[1]) / 2,
    o.anchor.z === 'TOP' ? max[2] : o.anchor.z === 'MIDDLE' ? (min[2] + max[2]) / 2 : min[2],
  ];
  const P = mesh.positions;
  for (let i = 0; i < P.length; i++) P[i] = Math.round((P[i] - by[i % 3]) * 1e5) / 1e5;
  const mean = lights.length
    ? ([0, 1, 2].map((k) => lights.reduce((q, l) => q + l[k], 0) / lights.length - by[k]) as Vec3)
    : glowAt(
        mesh,
        slots.map((id) => (id ? doc.getMaterial(id) : null)),
      );
  return { mesh, slots, ...(mean ? { light: mean.map(r3) as Vec3 } : {}), left: [...left], warnings };
}

const r3 = (v: number): number => Math.round(v * 1e3) / 1e3;
const glows = (m: MaterialData | null): boolean =>
  !!m && (m.emission_strength ?? 0) > 0 && Math.max(...(m.emission_color ?? [0])) > 0.02;

/** The middle of what glows. */
function glowAt(mesh: MeshData, materials: readonly (MaterialData | null)[]): Vec3 | null {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  mesh.faces.forEach((f, i) => {
    if (!glows(materials[mesh.faceMaterials[i]] ?? null)) return;
    for (const v of f)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], mesh.positions[v * 3 + k]);
        hi[k] = Math.max(hi[k], mesh.positions[v * 3 + k]);
      }
  });
  return lo[0] <= hi[0] ? ([0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as Vec3) : null;
}

export interface OwnWish {
  front?: number;
  seat?: number;
  light_at?: Vec3;
  name?: string;
}

/**
 * Takes an object or a collection as a model for the sets, or finds the one that was taken from the same before and
 * brings it up to date. `hide`: what it was taken from is no longer shown, unless a set shows it.
 */
export function takeOwn(
  doc: SceneDoc,
  ref: string,
  anchor: OwnAnchor,
  wish: OwnWish,
  o: { frame: number; hide: boolean },
): { own: OwnModel; warnings: string[]; hidden: string[] } {
  // (a model that was taken already may be named itself)
  const itself = readOwn(doc, doc.resolveObject(ref)?.id ?? '');
  const known = itself && itself.from.every((id) => doc.getObject(id)) ? itself : null;
  const src = known
    ? { roots: known.from, collection: known.collection, name: known.name }
    : itself
      ? { roots: [itself.id], name: itself.name }
      : sourceOf(doc, ref);
  const parts = partsOf(doc, src.roots);
  const same = listOwn(doc).find(
    (q) =>
      q.id !== (known ? '' : itself?.id) &&
      JSON.stringify([q.from, q.anchor]) === JSON.stringify([src.roots, anchor]),
  );
  const front = wish.front ?? same?.front ?? (itself ? itself.front * (known ? 1 : 0) : 0);
  const info: Omit<OwnInfo, 'made'> = {
    name: wish.name ?? same?.name ?? src.name,
    from: src.roots,
    ...(src.collection ? { collection: src.collection } : {}),
    anchor,
    front,
    ...pickSaid(wish, same ?? known),
  };
  const warnings: string[] = [];
  const own = write(doc, info, parts, same ?? null, o.frame, warnings);
  const hidden: string[] = [];
  if (o.hide) {
    const sets = new Set(doc.getFilm().sets);
    const inSet = (q: ObjectData): boolean => {
      for (let id: string | null = q.collection; id; id = doc.getCollection(id)?.parent ?? null)
        if (sets.has(id)) return true;
      return false;
    };
    for (const q of parts) {
      if (inSet(q) || q.hide_render || !['MESH', 'CURVE', 'FONT', 'LIGHT'].includes(q.type)) continue;
      doc.updateObject(q.id, { hide_render: true, hide_viewport: true });
      hidden.push(q.id);
    }
  }
  return { own, warnings, hidden };
}

const pickSaid = (wish: OwnWish, was: OwnInfo | null): Pick<OwnInfo, 'seat' | 'light_at'> => {
  const seat = wish.seat ?? was?.seat;
  const light = wish.light_at ?? was?.light_at;
  return { ...(seat === undefined ? {} : { seat }), ...(light ? { light_at: light } : {}) };
};

function write(
  doc: SceneDoc,
  info: Omit<OwnInfo, 'made'>,
  parts: readonly ObjectData[],
  into: OwnModel | null,
  frame: number,
  warnings: string[],
): OwnModel {
  const made = markOfSource(doc, parts, [info.anchor, info.front]);
  const store = (rest: Partial<OwnInfo>): string => JSON.stringify({ ...info, ...rest, made });
  const obj = into && doc.getObject(into.id);
  if (into && obj && into.made === made) {
    const { light, off, left } = into;
    doc.updateObject(into.id, {
      custom_props: {
        ...obj.custom_props,
        [OWN_MODEL_PROP]: store({
          ...(light ? { light } : {}),
          ...(off ? { off } : {}),
          ...(left ? { left } : {}),
        }),
      },
    });
    return readOwn(doc, into.id)!;
  }
  const got = take(doc, parts, info.from[0], { ...info, frame, left: into?.left });
  const { mesh, slots, light, left } = got;
  warnings.push(...got.warnings);
  if (!mesh.faces.length)
    throw new OperatorError(`'${info.name}' has no faces: a model needs a shape`, 'INVALID_PARAMS');
  if (mesh.faces.length > OWN_MOST_FACES)
    throw new OperatorError(
      `'${info.name}' has ${mesh.faces.length.toLocaleString('en')} faces; a model of a set has at most ${OWN_MOST_FACES.toLocaleString('en')}: make it simpler first (modifier DECIMATE)`,
      'INVALID_PARAMS',
    );
  const off: Record<string, string> = {};
  for (const id of slots) {
    const m = id ? doc.getMaterial(id) : null;
    if (!m || !glows(m)) continue;
    const { id: _id, ...fields } = m;
    const dark = { ...fields, name: `${m.name} (off)`, emission_strength: 0 };
    const had = into?.off?.[m.id];
    if (had && doc.getMaterial(had)) {
      doc.updateMaterial(had, dark);
      off[m.id] = had;
    } else off[m.id] = doc.addMaterial(dark);
  }
  const custom_props = {
    ...obj?.custom_props,
    [OWN_MODEL_PROP]: store({
      ...(light ? { light } : {}),
      ...(Object.keys(off).length ? { off } : {}),
      left,
    }),
  };
  if (into && obj) {
    doc.setMesh(into.data, mesh);
    doc.updateObject(into.id, { material_slots: slots, custom_props });
    return readOwn(doc, into.id)!;
  }
  const collection =
    doc.listObjects().find(isOwnModel)?.collection ?? doc.addCollection({ name: COLLECTION_NAME });
  const name = `${info.name} (model)`;
  const id = doc.addObject({
    type: 'MESH',
    name,
    data: doc.addMesh(name, mesh),
    material_slots: slots,
    collection,
    hide_render: true,
    hide_viewport: true,
    custom_props,
  });
  return readOwn(doc, id)!;
}

/** Whether what a model was taken from is there and has changed since. */
export function isOutdated(doc: SceneDoc, own: OwnModel): boolean {
  if (!own.from.length || own.from.some((id) => !doc.getObject(id))) return false;
  return markOfSource(doc, partsOf(doc, own.from), [own.anchor, own.front]) !== own.made;
}

/** Brings models up to date with what they were taken from; gives the names of those that changed. */
export function renewOwn(doc: SceneDoc, ids: Iterable<string>, frame: number): string[] {
  const out: string[] = [];
  for (const id of new Set(ids)) {
    const own = readOwn(doc, id);
    if (!own || !isOutdated(doc, own)) continue;
    const {
      id: _i,
      data: _d,
      built: _b,
      materials: _m,
      made: _a,
      light: _l,
      off: _o,
      left: _e,
      ...info
    } = own;
    write(doc, info, partsOf(doc, own.from), own, frame, []);
    out.push(own.name);
  }
  return out;
}

/** What of it things stand on, as a height over its origin; its highest point where nothing is level. */
export const topOfModel = (b: BuiltProp): number => topLevel(b.mesh)?.z ?? b.max[2];
