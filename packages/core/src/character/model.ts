import { boneRestMatrix, rotationBetween } from '../armature/bone-math';
import { chainsByName, FOLLOW_PROP } from '../clips/follow';
import { SLOTS } from '../clips/mocap/slots';
import { bareNow } from '../clips/surfaces';
import { refreshAttached } from '../desk/characters';
import { renewHolds } from '../desk/characters/attach';
import { replaceLook } from '../desk/characters/figure';
import { isHumanoidKind, posedBones, requirePose } from '../desk/characters/kinds';
import { HUMANOID_DEFAULT_HEIGHTS, type HumanoidKind } from '../desk/characters/mannequin';
import { SIDES, boneData, vsub, type BoneSpec } from '../desk/characters/rig';
import { DESK_PROPS, FILM_CHARACTER_PROP } from '../desk/props';
import { restParentWorld, restWorld } from '../desk/units/remove';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type {
  BoneData,
  ConstraintData,
  ModifierData,
  ObjectData,
  PoseBone,
  ShapeKeyData,
} from '../doc/types';
import { compose4, decompose4, identity4, invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { normalize3, transformDirection3, transformPoint3 } from '../math/vec3';
import { decodeFloat32, encodeFloat32 } from '../mesh/shape-keys';
import { vertexCount, type MeshData } from '../mesh/types';
import { OperatorError } from '../operators/context';
import { characterBlueprint, filmModel, filmShape } from './blueprint';
import { characterActor, type CharacterObjects } from './character';
import { refreshFace } from './face-curves';
import { EYES_TURN } from './face-measures';
import {
  bindOf,
  boneAt,
  filmWeights,
  kindOf,
  measureModel,
  modelBones,
  shareBreath,
  straighten,
} from './model-body';
import {
  faceActs,
  faceBones,
  faceCan,
  faceDrivers,
  makeFace,
  mouthShapes,
  namedShapes,
  shapeOpens,
  type ShapedMesh,
} from './model-face';
import { writeModelRecord } from './model-record';
import type { CharacterHabit } from './habit-spec';
import {
  MODEL_NEEDS,
  fingerPoints,
  layOutModel,
  modelSlots,
  standModel,
  under,
  type ModelBone,
  type ModelLayout,
  type ModelRig,
} from './model-rig';
import { modelShape } from './model-shape';
import { CHARACTER_PART_PROP } from './parts';
import { feetSlide, refitHips, refitSurfaces, travels } from './refit';
import { FINGERS, fingerBone, type CharacterSkeleton } from './skeleton';

/*
 * A figure that was modelled and rigged in another program as a character of the film: it gets the film's
 * own skeleton, laid out in it by what its bones are (model-rig.ts), its meshes hang on that as they hung
 * on theirs, and what was measured of it is kept where the film's own characters keep what they are made
 * from. From then on it walks, holds, looks and speaks like one of them.
 */

export interface ModelOptions {
  /** The imported armature, one of its meshes or the object they hang under. */
  model: string;
  /** An actor of the scene that is to look like the model from now on. */
  actor?: string;
  name?: string;
  kind?: HumanoidKind;
  height?: number;
  /** Bones that are not known by their names: slot → bone. */
  bones?: Readonly<Record<string, string>>;
  /** The same for blend shapes: control of a face, or shape of the film → its shape. */
  face?: Readonly<Record<string, string>>;
  location?: Vec3;
  facing_deg?: number;
  pose?: string;
  habit?: CharacterHabit;
}

export interface ModelCharacter extends CharacterObjects {
  kind: HumanoidKind;
  height: number;
  /** Bones of its own it kept, and those of them that swing. */
  own_bones: string[];
  swings: string[];
  /** Controls of a face that do something in this one, and those that do nothing. */
  face: { acts: string[]; lacks: string[] };
  warnings: string[];
}

/** A figure from another program that is no actor yet. */
export interface ModelFigure {
  id: string;
  name: string;
  meshes: number;
  bones: number;
  /** Bones that were not found by their names: with one of them missing it can only act when they are named. */
  lacks: string[];
}

/** The figures of a scene that came with a skeleton and are no actors: what `characterFromModel` can be asked for. */
export function modelFigures(doc: SceneDoc): ModelFigure[] {
  const objects = doc.listObjects();
  const meshes = new Map<string, number>();
  for (const o of objects) {
    if (o.type !== 'MESH') continue;
    const on = new Set(o.modifiers.map(armatureOf));
    if (o.parent && o.parent_type === 'BONE') on.add(o.parent);
    for (const id of on) if (id) meshes.set(id, (meshes.get(id) ?? 0) + 1);
  }
  return objects.flatMap((o) => {
    const skins = o.type === 'ARMATURE' && !o.custom_props?.[DESK_PROPS.role] ? meshes.get(o.id) : 0;
    const bones = skins && o.data ? doc.getArmature(o.data)?.bones : null;
    if (!skins || !bones) return [];
    const slots = modelSlots([...bonesIn(bones, identity4()).values()]);
    const lacks = MODEL_NEEDS.filter((s) => !slots.has(s));
    return [{ id: o.id, name: o.name, meshes: skins, bones: bones.length, lacks }];
  });
}

/** What the film knows of a character that came from another program. */
export interface ModelFacts {
  /** Name of the figure it was made of. */
  of: string;
  kind: HumanoidKind;
  height: number;
  /** Controls of a face that do something in this one, and those that do nothing. */
  acts: string[];
  lacks: string[];
}

/** The same, read from an actor; null for a mannequin and for a character of the film's own making. */
export function modelOf(actor: Pick<ObjectData, 'custom_props'> | null | undefined): ModelFacts | null {
  const film = actor?.custom_props?.[FILM_CHARACTER_PROP];
  const record = typeof film === 'string' ? filmModel(film) : null;
  if (!record) return null;
  const { kind, height } = record.body;
  return { of: record.of, kind, height, ...faceCan(filmShape(film as string)!.skeleton.face, record.face) };
}

const DEG = Math.PI / 180;
/** Figures of other heights than these (m) are in other units than metres. */
const LIKELY: readonly [number, number] = [0.4, 3];

/** A mesh of the model as it comes in. */
interface Piece {
  object: ObjectData;
  mesh: MeshData;
  /** From its own space to the armature's. */
  matrix: Mat4;
  groups: Map<string, Float32Array>;
  /** Groups of its own that are no bones. */
  others: { name: string; weights: Uint8Array }[];
  keys: ShapeKeyData[];
}

const armatureOf = (m: ModifierData): string | null =>
  m.type === 'ARMATURE' && typeof m.params.object === 'string' ? m.params.object : null;

/** The armature `ref` names: itself, a mesh that hangs on one, or something with one under it. */
function modelArmature(doc: SceneDoc, ref: string): ObjectData {
  const o = doc.getObject(ref) ?? doc.resolveObject(ref);
  if (!o)
    throw new OperatorError(`There is no object '${ref}': give the name of the imported model`, 'NOT_FOUND');
  let found: ObjectData | null = o.type === 'ARMATURE' ? o : null;
  for (const m of o.modifiers ?? []) {
    const id = armatureOf(m);
    found ??= id ? (doc.getObject(id) ?? doc.resolveObject(id)) : null;
  }
  for (let p = o.parent; p && !found; p = doc.getObject(p)?.parent ?? null) {
    const x = doc.getObject(p);
    if (x?.type === 'ARMATURE') found = x;
  }
  const below = [o.id];
  for (let i = 0; i < below.length && !found; i++)
    for (const id of doc.childIds(below[i])) {
      const x = doc.getObject(id)!;
      if (x.type === 'ARMATURE') found ??= x;
      below.push(id);
    }
  if (!found?.data)
    throw new OperatorError(
      `'${o.name}' has no skeleton: a model that is to act comes with its armature (import it with 'rigs: true')`,
      'INVALID_PARAMS',
    );
  return found;
}

/** What a transform is without what it stretches or mirrors: the same place, heading and mean size. */
function evenly(m: Mat4): { even: Mat4; size: number } {
  const { location, rotation, scale } = decompose4(m);
  const s = scale.map(Math.abs);
  const size = Math.min(...s) > 1e-9 ? (s[0] + s[1] + s[2]) / 3 : 0;
  return { even: compose4(location, rotation, [size, size, size]), size };
}

/** Slots with left and right exchanged: on a mirrored figure what is called left is its right side. */
const swapped = <T>(slots: Iterable<readonly [string, T]>): Map<string, T> =>
  new Map(
    [...slots].map(([slot, x]) => [slot.replace(/\.[LR]$/, (S) => (S === '.L' ? '.R' : '.L')), x] as const),
  );

/** The bones of an armature with their frames, in the space `to` takes them to. */
function bonesIn(bones: readonly BoneData[], to: Mat4): Map<string, ModelBone> {
  const by = new Map(bones.map((b) => [b.name, b]));
  return new Map(
    bones.map((b) => {
      const up = b.use_connect && b.parent ? by.get(b.parent) : undefined;
      const head = up ? up.tail : b.head;
      const { matrix: m } = boneRestMatrix(head, b.tail, b.roll);
      return [
        b.name,
        {
          name: b.name,
          parent: b.parent,
          head: transformPoint3(to, head),
          tail: transformPoint3(to, b.tail),
          z: normalize3(transformDirection3(to, [m[8], m[9], m[10]])),
        },
      ];
    }),
  );
}

/** The bone of an armature that carries an object at some depth below it; null: it stands beside the bones. */
function carrierOf(doc: SceneDoc, arm: ObjectData, id: string): string | null {
  for (let o = doc.getObject(id), i = 0; o?.parent && i < 256; o = doc.getObject(o.parent), i++)
    if (o.parent === arm.id) return o.parent_type === 'BONE' && o.parent_bone ? o.parent_bone : null;
  return null;
}

/** Every mesh that moves with an armature: bound to it, or hung on one of its bones, at whatever depth. */
function piecesOf(doc: SceneDoc, arm: ObjectData, back: Mat4): Piece[] {
  const out: Piece[] = [];
  const bones = new Set(doc.getArmature(arm.data!)!.bones.map((b) => b.name));
  const below = new Set(belowOf(doc, arm.id));
  for (const o of doc.listObjects()) {
    if (o.type !== 'MESH' || !o.data) continue;
    const bound = o.modifiers.some((m) => armatureOf(m) === arm.id);
    const bone = !bound && below.has(o.id) ? carrierOf(doc, arm, o.id) : null;
    if (!bound && !(bone && bones.has(bone))) continue;
    const mesh = doc.getMesh(o.data);
    if (!mesh) continue;
    const n = vertexCount(mesh);
    const groups = new Map<string, Float32Array>();
    const others: Piece['others'] = [];
    for (const g of doc.getVertexGroups(o.data)) {
      const w = decodeFloat32(g.weights);
      if (bones.has(g.name) && bound && w.length === n) groups.set(g.name, w);
      else others.push(g);
    }
    if (bone) groups.set(bone, new Float32Array(n).fill(1));
    const keys = doc.getShapeKeys(o.data).filter((k) => k.data.byteLength === 12 * n);
    out.push({ object: o, mesh, matrix: multiply4(back, restWorld(doc, o.id)), groups, others, keys });
  }
  return out;
}

/** What hangs below an object, at every depth. */
function belowOf(doc: SceneDoc, id: string): string[] {
  const out = [...doc.childIds(id)];
  for (let i = 0; i < out.length; i++) out.push(...doc.childIds(out[i]));
  return out;
}

/** Something that hung on a model and is no mesh of it: a sword, a lamp, the camera on a helmet. */
interface Hung {
  id: string;
  /** What it hangs from at rest, in the space of the model's armature. */
  from: Mat4;
  /** The model's bone that carries it; null: none does. */
  bone: string | null;
}

/** The things that hang on a model or on its meshes themselves (what hangs on those goes along). */
function hungOn(doc: SceneDoc, arm: ObjectData, pieces: readonly Piece[], back: Mat4): Hung[] {
  const parts = new Set(pieces.map((p) => p.object.id));
  return [arm.id, ...parts].flatMap((up) =>
    doc
      .childIds(up)
      .filter((id) => !parts.has(id))
      .map((id): Hung => ({
        id,
        from: multiply4(back, restParentWorld(doc, doc.getObject(id)!)!),
        bone: carrierOf(doc, arm, id),
      })),
  );
}

function through(m: Readonly<Mat4>, p: ArrayLike<number>): Float64Array {
  const out = new Float64Array(p.length);
  for (let i = 0; i + 2 < p.length; i += 3)
    for (let c = 0; c < 3; c++)
      out[i + c] = m[c] * p[i] + m[4 + c] * p[i + 1] + m[8 + c] * p[i + 2] + m[12 + c];
  return out;
}

/** A mesh that was turned inside out by a mirrored transform, the right way round again. */
const outside = (mesh: MeshData): MeshData => ({
  ...mesh,
  faces: mesh.faces.map((f) => [...f].reverse()),
  uvs:
    mesh.uvs &&
    mesh.uvs.map((u) =>
      Array.from({ length: u.length / 2 }, (_, i) => u.slice(u.length - 2 * i - 2, u.length - 2 * i)).flat(),
    ),
});

const determinant = (m: Readonly<Mat4>): number =>
  m[0] * (m[5] * m[10] - m[6] * m[9]) -
  m[4] * (m[1] * m[10] - m[2] * m[9]) +
  m[8] * (m[1] * m[6] - m[2] * m[5]);

/** The transforms of the fingers from the model's pose to the relaxed hand of the film's skeleton. */
function bindFingers(rig: ModelRig, lay: ModelLayout, sk: CharacterSkeleton): void {
  const by = new Map(sk.bones.map((b) => [b.name, b]));
  for (const S of SIDES)
    for (const f of FINGERS) {
      const points = fingerPoints(rig, f, S);
      if (!points) continue;
      let turn = [...lay.bind.get(`hand.${S}`)!] as Mat4;
      turn[12] = turn[13] = turn[14] = 0;
      for (const i of [1, 2, 3] as const) {
        const own = by.get(fingerBone(f, i, S));
        if (!own || i >= points.length) break;
        const d = normalize3(transformDirection3(turn, vsub(points[i], points[i - 1])));
        turn = multiply4(rotationBetween(d, normalize3(vsub(own.tail, own.head))), turn);
        const q = transformPoint3(turn, points[i - 1]);
        const m = [...turn] as Mat4;
        for (let c = 0; c < 3; c++) m[12 + c] = own.head[c] - q[c];
        lay.bind.set(own.name, m);
      }
    }
}

const STILL: Omit<PoseBone, 'constraints'> = {
  location: [0, 0, 0],
  rotation_euler: [0, 0, 0],
  scale: [1, 1, 1],
};

/** Makes a character of an imported figure, or gives an actor its looks. */
export function characterFromModel(doc: SceneDoc, o: ModelOptions): ModelCharacter {
  const arm = modelArmature(doc, o.model);
  if (arm.custom_props?.[DESK_PROPS.role] === 'actor')
    throw new OperatorError(
      `'${arm.name}' is an actor already${arm.custom_props[FILM_CHARACTER_PROP] ? ', and a character' : ''}`,
      'INVALID_PARAMS',
    );
  const meta = o.actor === undefined ? null : characterActor(doc, o.actor);
  if (meta && !isHumanoidKind(meta.kind))
    throw new OperatorError(
      `'${meta.name}' is a ${meta.kind.replace(/_/g, ' ')}: a model with the bones of a person cannot take its place`,
      'INVALID_PARAMS',
    );
  const warnings: string[] = [];
  const data = doc.getArmature(arm.data!)!;
  const world = doc.worldMatrix(arm.id);
  const { even, size } = evenly(world);
  if (!(size > 0))
    throw new OperatorError(
      `'${arm.name}' has the scale 0 on an axis: give it its size back first (scale 1, or what the file has)`,
      'INVALID_PARAMS',
    );
  const mirrored = determinant(world) < 0;
  if (!data.bones.length)
    throw new OperatorError(
      `The skeleton '${arm.name}' has no bones: import the figure again with 'rigs: true', or bind it to a rig first`,
      'INVALID_PARAMS',
    );

  // ---- what its bones are
  const back = invert4(even);
  const bones = bonesIn(data.bones, multiply4(back, world));
  for (const [slot, bone] of Object.entries(o.bones ?? {})) {
    if (!SLOTS.includes(slot))
      throw new OperatorError(
        `There is no slot '${slot}' for a bone: choose from ${SLOTS.filter((s) => !/\.[23]\.|R$/.test(s)).join(', ')} ` +
          '(those with L also with R)',
        'INVALID_PARAMS',
      );
    if (!bones.has(bone))
      throw new OperatorError(
        `'${arm.name}' has no bone '${bone}' for '${slot}': its bones are ${[...bones.keys()].slice(0, 60).join(', ')}`,
        'INVALID_PARAMS',
      );
  }
  const slots = mirrored
    ? swapped(modelSlots([...bones.values()], Object.fromEntries(swapped(Object.entries(o.bones ?? {})))))
    : modelSlots([...bones.values()], o.bones);
  const lacks = MODEL_NEEDS.filter((s) => !slots.has(s));
  if (lacks.length)
    throw new OperatorError(
      `It is not clear which bones of '${arm.name}' are its ${lacks.join(', ')}: name them with 'bones', e.g. ` +
        `{"${lacks[0]}": "<bone>"}. An animal, or a thing with joints, has none of them and is no character: it is ` +
        `moved by its own clips and by keys on its bones. Its bones are ${[...bones.keys()].slice(0, 80).join(', ')}`,
      'INVALID_PARAMS',
    );
  const pieces = piecesOf(doc, arm, back);
  if (!pieces.length)
    throw new OperatorError(
      `No mesh hangs on the skeleton '${arm.name}': a model needs one to be seen`,
      'INVALID_PARAMS',
    );
  const hung = hungOn(doc, arm, pieces, back);
  const raw: ModelRig = {
    bones,
    slots,
    skins: pieces.map((p) => ({ positions: through(p.matrix, p.mesh.positions), groups: p.groups })),
  };

  // ---- what its face is moved by
  const names = [...new Set(pieces.flatMap((p) => p.keys.map((k) => k.name)))];
  for (const [control, shape] of Object.entries(o.face ?? {})) {
    if (!namedShapes(control))
      throw new OperatorError(
        `'${control}' is no control of a face: name one of them ('smile', 'blink.L', 'jawOpen') or a shape ` +
          "('mouthSmileLeft', 'eyeLookUpRight')",
        'INVALID_PARAMS',
      );
    if (!names.includes(shape))
      throw new OperatorError(
        `'${arm.name}' has no blend shape '${shape}' for '${control}': ` +
          (names.length ? `it has ${names.slice(0, 80).join(', ')}` : 'it has none at all'),
        'INVALID_PARAMS',
      );
  }
  const faced = faceBones(raw);
  if (faced.jaw) {
    const open = mouthShapes(names, o.face);
    const jaws = [...under(bones, faced.jaw)];
    const held = raw.skins.map(({ positions, groups }, i) => {
      const n = positions.length / 3;
      let weight: Float32Array | undefined;
      for (const b of jaws) {
        const w = groups.get(b);
        if (!w) continue;
        weight ??= new Float32Array(n);
        for (let v = 0; v < n; v++) weight[v] += w[v];
      }
      const shift = open.length && weight ? new Float32Array(3 * n) : undefined;
      for (const k of pieces[i].keys)
        if (shift && open.includes(k.name)) addShift(shift, pieces[i], k, pieces[i].matrix);
      return { positions, weight, shift };
    });
    // (a jaw whose shape does all of it keeps its bone under its own name, and no more)
    if (!held.some((h) => h.weight) || (open.length && shapeOpens(held, bones.get(faced.jaw)!.head)))
      delete faced.jaw;
  }

  // ---- standing on the ground in metres, and on the film's skeleton
  const read = (k: number) => {
    const stood = standModel(raw, k);
    const lay = layOutModel(stood.rig);
    const own = modelBones(stood.rig, lay, faced);
    const weights = stood.rig.skins.map((s) => filmWeights(s.positions, s.groups, own, stood.rig));
    const bind = bindOf(lay, own);
    const skins = stood.rig.skins.map((s, i) => straighten(s.positions, weights[i], bind));
    const joint = (name: string) =>
      faced[name]
        ? transformPoint3(lay.bind.get('head')!, stood.rig.bones.get(faced[name])!.head)
        : undefined;
    const body = measureModel({
      rig: stood.rig,
      lay,
      skins,
      kind: o.kind ?? (meta?.kind as HumanoidKind),
      eyes: { L: joint('eye.L'), R: joint('eye.R') },
      jaw: joint('jaw'),
    });
    return { ...stood, lay, own, weights, skins, body };
  };
  let m = read(size);
  const tall = m.body.height;
  let want = o.height ?? meta?.height;
  if (want === undefined && (tall < LIKELY[0] || tall > LIKELY[1])) {
    want = HUMANOID_DEFAULT_HEIGHTS[o.kind ?? 'adult'];
    warnings.push(
      `'${arm.name}' is ${tall > 100 ? Math.round(tall) : Math.round(tall * 100) / 100} m tall in its file, which is ` +
        `hardly meant: it stands ${want} m tall now ('height' gives it another height)`,
    );
  }
  if (want !== undefined && Math.abs(want - tall) > 1e-3 * want) m = read((size * want) / tall);
  const { body, lay, own, rig } = m;
  if (!o.kind && !meta) body.kind = kindOf(body.height);
  const shape = modelShape(body);
  const sk = shape.skeleton;
  bindFingers(rig, lay, sk);
  const pose = meta ? null : requirePose(body.kind, o.pose ?? 'stand');
  m.weights.forEach((w, i) => shareBreath(w, m.skins[i].positions, body.marks, body.height));

  // ---- its blend shapes as those the film's faces act with
  const placed = pieces.map((p) => multiply4(m.matrix, p.matrix));
  const turned = lay.bind.get('head')!;
  const made = makeFace(
    pieces.map((p, i): ShapedMesh => {
      const at = rig.skins[i].positions;
      const across = new Float64Array(p.keys.length ? at.length / 3 : 0);
      for (let v = 0; v < across.length; v++)
        across[v] =
          turned[0] * at[3 * v] + turned[4] * at[3 * v + 1] + turned[8] * at[3 * v + 2] + turned[12];
      const shift = (k: ShapeKeyData) => () => addShift(new Float32Array(at.length), p, k, placed[i]);
      return { across, shapes: new Map(p.keys.map((k) => [k.name, shift(k)])) };
    }),
    { H: body.marks.headH, eyeX: body.face.eye[0], eyes: !!faced['eye.L'], given: o.face },
  );
  const channels = [
    ...faceActs(made, sk.face, [
      ...Object.keys(faced),
      ...(m.weights.some((w) => w.has('breath')) ? ['breath'] : []),
    ]),
    ...(faced['eye.L'] ? [EYES_TURN] : []),
  ];
  const can = faceCan(sk.face, channels);
  // (the mesh with the most of them, of a head and its beard the head)
  const acting = made.meshes.map(
    (x, i) =>
      x.keys.filter((k) => made.acted.has(k.name)).length * (1 - 1 / (2 + vertexCount(pieces[i].mesh))),
  );
  const headAt = acting.indexOf(Math.max(...acting));
  const faces = acting.some((n) => n > 0);
  if (!can.acts.length)
    warnings.push(
      `${arm.name} has no blend shapes, and no bones for eyes and jaw: its face cannot act, only its head turns`,
    );

  return doc.transact(() => {
    // ---- the bones: the film's, then those it keeps of its own
    const kept: BoneSpec[] = own.extra.map((x) => {
      const b = rig.bones.get(x.from)!;
      const t = lay.bind.get(x.goes) ?? lay.bind.get('head')!;
      return {
        name: x.name,
        parent: x.parent,
        head: transformPoint3(t, b.head),
        tail: transformPoint3(t, b.tail),
        zAxis: normalize3(transformDirection3(t, b.z)),
      };
    });
    const all = boneData([...sk.bones, ...sk.extra, ...kept]).map((b) => ({ ...b, use_deform: true }));
    const swings = chainsByName({ bones: boneData(kept) });
    const parentOf = new Map(all.map((b) => [b.name, b.parent]));
    const props = (before: ObjectData['custom_props']) => {
      const { [FOLLOW_PROP]: _f, ...rest } = before ?? {};
      return {
        ...rest,
        [DESK_PROPS.role]: 'actor',
        [DESK_PROPS.kind]: body.kind,
        [DESK_PROPS.heightM]: body.height,
        [DESK_PROPS.color]: colourOf(doc, pieces),
        [FILM_CHARACTER_PROP]: writeModelRecord({
          of: arm.name,
          body,
          face: channels,
          habit: o.habit,
        }),
        ...(swings.length ? { [FOLLOW_PROP]: JSON.stringify(swings) } : {}),
      };
    };
    const still = (bones: Record<string, PoseBone>) => {
      for (const b of all) bones[b.name] ??= { ...STILL };
      return bones;
    };

    const target = meta?.id ?? arm.id;
    const look = () => {
      if (meta) {
        const before = doc.getArmature(meta.armature)!;
        const at = (name: string) => before.bones.find((b) => b.name === name)?.head[2] ?? 0;
        const legs = at('hips') - at('foot.L');
        const k = legs > 1e-3 ? (sk.marks.hipZ - sk.marks.ankleZ) / legs : 1;
        doc.updateArmature(meta.armature, { bones: all });
        refitHips(doc, meta, k);
        refitSurfaces(doc, meta.id, before.bones);
        if (Math.abs(k - 1) > 0.02 && travels(doc, meta.id)) warnings.push(feetSlide(meta.name, k));
        const obj = doc.getObject(meta.id)!;
        doc.updateObject(meta.id, {
          pose: { ...obj.pose, bones: still({ ...obj.pose.bones }) },
          custom_props: props(obj.custom_props),
        });
      } else becomeActor(doc, arm, all);
      if (!meta) {
        const where = standing(even, m.matrix);
        const bp = characterBlueprint(shape);
        const posed = posedBones(body.kind, doc.getArmature(doc.getObject(arm.id)!.data!)!, bp, pose!);
        if (arm.pose.fixes?.length)
          warnings.push(`The corrections of '${arm.name}' went with the bones and the motion it had`);
        doc.updateObject(arm.id, {
          location: o.location ? [...o.location] : where.location,
          rotation_euler: [0, 0, o.facing_deg === undefined ? where.yaw : o.facing_deg * DEG],
          pose: { bones: still({ ...posed }) },
          custom_props: props(arm.custom_props),
        });
        if (o.name?.trim()) doc.updateObject(arm.id, { name: o.name.trim() });
      }
      hang(target);
    };

    /** The shape keys of a mesh: those the face acts with, then those of its own nothing was made of. */
    const keysFor = (p: Piece, i: number, base: readonly number[]): ShapeKeyData[] => {
      const shifts = made.meshes[i].keys.map((k) => [k.name, k.shift] as const);
      // (the mesh the curves of a face lie on has every shape the others follow)
      if (faces && i === headAt)
        for (const name of made.acted) if (!shifts.some(([n]) => n === name)) shifts.push([name, null!]);
      const out = shifts.map(([name, shift]): ShapeKeyData => {
        const at = Float32Array.from(base);
        if (shift) for (let c = 0; c < at.length; c++) at[c] += shift[c];
        return {
          name,
          value: 0,
          slider_min: -0.3,
          slider_max: 1.3,
          mute: false,
          relative_key: '',
          data: encodeFloat32(at),
        };
      });
      const taken = new Set(out.map((k) => k.name));
      for (const k of p.keys) {
        if (made.meshes[i].used.has(k.name)) continue;
        let name = k.name;
        for (let n = 2; taken.has(name); n++) name = `${k.name} ${n}`;
        taken.add(name);
        const at = through(placed[i], decodeFloat32(k.data));
        out.push({ ...k, name, relative_key: '', data: encodeFloat32(at) });
      }
      return out;
    };

    /** Puts the meshes on the skeleton of the actor. */
    const hang = (actor: string) => {
      const meshes: string[] = [];
      const users = doc.dataUserCounts();
      const names = new Set<string>();
      pieces.forEach((p, i) => {
        const to = placed[i];
        const flipped = determinant(to) < 0;
        const base = flipped ? outside(p.mesh) : p.mesh;
        const mesh: MeshData = { ...base, positions: Array.from(through(to, p.mesh.positions)) };
        const keys = keysFor(p, i, mesh.positions);
        let id = p.object.data!;
        if ((users.get(id) ?? 0) > 1) {
          users.set(id, users.get(id)! - 1);
          id = doc.addMesh(p.object.name, mesh);
        } else doc.setMesh(id, mesh);
        if (p.keys.length || keys.length) doc.setShapeKeys(id, keys);
        meshes[i] = id;
        const held = [...m.weights[i]].map(([name, w]) => ({ name, weights: encodeFloat32(w) }));
        doc.setVertexGroups(id, [...held, ...p.others]);
        const bind: Record<string, Mat4> = {};
        for (const { name } of held) {
          let b: string | null | undefined = name;
          while (b && !lay.bind.has(b)) b = parentOf.get(b);
          if (b) bind[b] = lay.bind.get(b)!.map((x) => Math.round(x * 1e7) / 1e7) as unknown as Mat4;
        }
        const was = p.object.modifiers.find((x) => armatureOf(x) === arm.id);
        const mod: ModifierData = {
          id: was?.id ?? 'armature',
          name: was?.name ?? 'Armature',
          type: 'ARMATURE',
          show_viewport: true,
          show_render: true,
          show_in_editmode: true,
          show_expanded: true,
          params: { ...was?.params, object: actor },
          bind,
        };
        let part = faces && i === headAt ? 'Head' : p.object.name;
        for (let n = 2; names.has(part); n++) part = `${p.object.name} ${n}`;
        names.add(part);
        stopMoving(doc, p.object.id);
        stopMoving(doc, p.object.data!);
        doc.updateObject(p.object.id, {
          data: id,
          parent: actor,
          parent_type: 'OBJECT',
          parent_bone: '',
          location: [0, 0, 0],
          rotation_euler: [0, 0, 0],
          scale: [1, 1, 1],
          modifiers: was
            ? p.object.modifiers.map((x) => (x === was ? mod : x))
            : [mod, ...p.object.modifiers],
          custom_props: {
            ...p.object.custom_props,
            [DESK_PROPS.actor]: actor,
            [CHARACTER_PART_PROP]: part,
          },
        });
      });
      made.meshes.forEach((x, i) => {
        const own = x.keys.map((k) => k.name);
        for (const d of faceDrivers(meshes[i], own, meshes[headAt], actor, sk.face)) doc.setDriver(d);
      });
    };

    if (meta) {
      warnings.push(...replaceLook(doc, meta, look));
      renewHolds(doc, meta.id);
      warnings.push(...refreshFace(doc, { ...meta, height: body.height }, sk.face));
    } else look();
    const bind = bindOf(lay, own);
    carryOver(doc, target, hung, (h) => {
      const stands = multiply4(m.matrix, h.from);
      const bone = h.bone ? boneAt(own, h.bone, stands[14]) : null;
      return { bone, to: bone ? multiply4(bind(bone) as Mat4, m.matrix) : m.matrix };
    });
    renameBones(doc, arm.id, target, (b) => boneAt(own, b, rig.bones.get(b)?.head[2] ?? 0), warnings);
    tidy(doc, arm, target, hung);
    warnings.push(...bareNow(doc, target));
    refreshAttached(doc, target);
    return {
      character: target,
      name: doc.getObject(target)!.name,
      kind: body.kind,
      height: body.height,
      parts: pieces.map((p) => ({
        part: String(doc.getObject(p.object.id)!.custom_props?.[CHARACTER_PART_PROP]),
        id: p.object.id,
        vertices: vertexCount(p.mesh),
      })),
      own_bones: kept.map((b) => b.name),
      swings: swings.map((c) => c.name),
      face: can,
      warnings,
    };
  });
}

/** Adds how far a shape key moves each vertex, through a transform. */
function addShift(to: Float32Array, p: Piece, k: ShapeKeyData, m: Readonly<Mat4>): Float32Array {
  const at = decodeFloat32(k.data);
  const ref = k.relative_key ? p.keys.find((x) => x.name === k.relative_key) : undefined;
  const from: ArrayLike<number> = ref ? decodeFloat32(ref.data) : p.mesh.positions;
  for (let i = 0; i + 2 < to.length; i += 3) {
    const [x, y, z] = [at[i] - from[i], at[i + 1] - from[i + 1], at[i + 2] - from[i + 2]];
    if (x || y || z) for (let c = 0; c < 3; c++) to[i + c] += m[c] * x + m[4 + c] * y + m[8 + c] * z;
  }
  return to;
}

/** Takes the animation off an object or a mesh: what moved it in its file moves it no more. */
function stopMoving(doc: SceneDoc, id: string): void {
  for (const c of doc.listFCurves(id)) doc.removeFCurve(fcurveKey(c));
  for (const d of doc.listDrivers(id)) doc.removeDriver(fcurveKey(d));
  if (doc.getObject(id)?.nla_tracks?.length) doc.updateObject(id, { nla_tracks: [] });
}

/** The imported armature as the actor's: the film's bones in the place of its own, nothing that moves it. */
function becomeActor(doc: SceneDoc, arm: ObjectData, bones: BoneData[]): void {
  stopMoving(doc, arm.id);
  let data = arm.data!;
  if ((doc.dataUserCounts().get(data) ?? 0) > 1)
    data = doc.addArmature({ name: arm.name, bones, display_type: 'STICK' });
  else doc.updateArmature(data, { bones, display_type: 'STICK', pose_position: 'POSE' });
  doc.updateObject(arm.id, {
    data,
    parent: null,
    parent_type: 'OBJECT',
    parent_bone: '',
    scale: [1, 1, 1],
    constraints: [],
  });
}

/** Where a model stands in the scene and which way it faces, if it is upright there. */
function standing(world: Mat4, toCharacter: Mat4): { location: Vec3; yaw: number } {
  const out = multiply4(world, invert4(toCharacter));
  const up = normalize3(transformDirection3(out, [0, 0, 1]));
  const front = transformDirection3(out, [0, -1, 0]);
  const at = transformPoint3(out, [0, 0, 0]);
  const round = (x: number) => Math.round(x * 1e5) / 1e5 + 0;
  return up[2] > 0.7
    ? { location: at.map(round) as Vec3, yaw: round(Math.atan2(front[0], -front[1])) }
    : { location: [round(at[0]), round(at[1]), 0], yaw: 0 };
}

/** The colour the desk's plans show a model in: that of the material with the most faces. */
function colourOf(doc: SceneDoc, pieces: readonly Piece[]): string {
  const faces = new Map<string, number>();
  for (const p of pieces)
    for (const i of p.mesh.faceMaterials) {
      const id = p.object.material_slots[i] ?? '';
      faces.set(id, (faces.get(id) ?? 0) + 1);
    }
  const most = [...faces].sort((a, b) => b[1] - a[1])[0]?.[0];
  const c = (most && doc.getMaterial(most)?.base_color) || [0.5, 0.5, 0.5];
  const hex = (x: number) => {
    const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(255 * Math.min(1, Math.max(0, s)))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${hex(c[0])}${hex(c[1])}${hex(c[2])}`;
}

/** Every id that constraints, modifiers and drivers of the scene name. */
function namedIds(doc: SceneDoc): string {
  return JSON.stringify([
    doc.listObjects().map((o) => [o.constraints, o.modifiers.map((m) => m.params), o.pose?.bones]),
    doc.listDrivers().map((d) => d.variables),
  ]);
}

/**
 * Hangs on the actor what hung on the model, where it was, on the bone that took the place of its bone. What
 * moves by itself (keys, drivers, constraints) gets an empty above it, in whose space it goes on as before.
 */
function carryOver(
  doc: SceneDoc,
  actor: string,
  hung: readonly Hung[],
  place: (h: Hung) => { bone: string | null; to: Mat4 },
): void {
  for (const h of hung) {
    const o = doc.getObject(h.id);
    if (!o) continue;
    const { bone, to } = place(h);
    const on = {
      parent: actor,
      parent_type: bone ? ('BONE' as const) : ('OBJECT' as const),
      parent_bone: bone ?? '',
    };
    const shift = multiply4(
      invert4(restParentWorld(doc, { ...o, ...on })!),
      multiply4(restWorld(doc, actor), multiply4(to, h.from)),
    );
    const moves =
      o.constraints.length ||
      o.nla_tracks?.length ||
      [...doc.listFCurves(h.id), ...doc.listDrivers(h.id)].some((c) =>
        /^(location|rotation|scale)/.test(c.path),
      );
    const at = (m: Mat4) => {
      const { location, rotation, scale } = decompose4(m);
      return { ...on, location, rotation_euler: rotation, scale };
    };
    if (moves) {
      const mount = doc.addObject({ type: 'EMPTY', name: `${o.name} Mount`, ...at(shift) });
      doc.updateObject(h.id, { parent: mount, parent_type: 'OBJECT', parent_bone: '' });
    } else doc.updateObject(h.id, at(multiply4(shift, doc.localMatrix(o))));
  }
}

/** Takes away what a model leaves behind: empties that marked the ends of bones, its own skeleton, its root. */
function tidy(doc: SceneDoc, arm: ObjectData, actor: string, hung: readonly Hung[]): void {
  const named = namedIds(doc);
  const idle = (id: string) => {
    const o = doc.getObject(id);
    return (
      o?.type === 'EMPTY' &&
      !doc.childIds(id).length &&
      !named.includes(id) &&
      !o.custom_props?.[DESK_PROPS.role] &&
      !doc.listFCurves(id).length
    );
  };
  for (const h of hung)
    for (const id of [h.id, ...belowOf(doc, h.id)].reverse()) if (idle(id)) doc.removeObject(id);
  if (actor !== arm.id) doc.removeObject(arm.id);
  for (let up = arm.parent; up && idle(up);) {
    const over: string | null = doc.getObject(up)!.parent;
    doc.removeObject(up);
    up = over;
  }
}

/** Constraints elsewhere that name a bone of the model, by the name the film has for it. */
function renameBones(
  doc: SceneDoc,
  arm: string,
  actor: string,
  filmBone: (bone: string) => string | null,
  warnings: string[],
): void {
  const tied = new Set<string>();
  const renamed = (list: readonly ConstraintData[], name: string): ConstraintData[] | null => {
    let any = false;
    const out = list.map((c) => {
      if (c.target !== arm) return c;
      const bone = c.subtarget ? filmBone(c.subtarget) : '';
      if (bone === c.subtarget && actor === arm) return c;
      any = true;
      if (c.subtarget && !/LOCATION|TRACK|DISTANCE|FLOOR/.test(c.type)) tied.add(name);
      return { ...c, target: actor, subtarget: bone ?? '' };
    });
    return any ? out : null;
  };
  for (const o of doc.listObjects()) {
    const own = renamed(o.constraints, o.name);
    if (own) doc.updateObject(o.id, { constraints: own });
    if (o.type !== 'ARMATURE' || !o.pose) continue;
    let any = false;
    const bones = Object.fromEntries(
      Object.entries(o.pose.bones).map(([name, b]) => {
        const list = b.constraints?.length ? renamed(b.constraints, o.name) : null;
        any ||= !!list;
        return [name, list ? { ...b, constraints: list } : b];
      }),
    );
    if (any) doc.updateObject(o.id, { pose: { ...o.pose, bones } });
  }
  if (tied.size)
    warnings.push(
      `${[...tied].map((n) => `'${n}'`).join(', ')} ${tied.size > 1 ? 'were' : 'was'} tied to bones of the model that ` +
        'rest in another way now: look where it is, and give it into a hand with desk.actor_hold',
    );
}
