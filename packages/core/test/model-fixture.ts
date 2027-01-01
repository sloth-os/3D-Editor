import { axisAngle4, eulerFromRotation, invert4, multiply4 } from '../src/math/mat4';
import type { Mat4, Vec3 } from '../src/math/types';
import { transformDirection3, transformPoint3 } from '../src/math/vec3';
import { rollFromZAxis } from '../src/armature/bone-math';
import type { SceneDoc } from '../src/doc/scene-doc';
import type { BoneData, ShapeKeyData } from '../src/doc/types';
import { SceneEvaluator } from '../src/eval/evaluate';
import { FrameState } from '../src/eval/frame-state';
import { decodeFloat32, encodeFloat32 } from '../src/mesh/shape-keys';
import { createMesh } from '../src/mesh/types';
import { scene } from './character-fixture';

/*
 * A figure as another program hands it over, made from one of the film's own so that there is something
 * to compare it with: with other names, bound with its arms straight out, in centimetres, turned round,
 * its face moved by blend shapes.
 */

/** Mixamo's names by the film's; the others are helpers that go with the bone they help. */
const MIXAMO: Record<string, string> = {
  ...{ hips: 'Hips', spine: 'Spine', chest: 'Spine2', neck: 'Neck', head: 'Head' },
};
for (const [S, side] of [
  ['L', 'Left'],
  ['R', 'Right'],
] as const) {
  const limbs = {
    ...{ shoulder: 'Shoulder', upper_arm: 'Arm', forearm: 'ForeArm', hand: 'Hand' },
    ...{ thigh: 'UpLeg', shin: 'Leg', foot: 'Foot', toe: 'ToeBase', eye: 'Eye' },
  };
  for (const [own, name] of Object.entries(limbs)) MIXAMO[`${own}.${S}`] = side + name;
  for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky'])
    for (const i of [1, 2, 3]) MIXAMO[`${f}.${i}.${S}`] = `${side}Hand${f[0].toUpperCase()}${f.slice(1)}${i}`;
}
const HELPS: Record<string, string> = {
  ...{ deltoid: 'upper_arm', elbow: 'forearm', buttock: 'thigh', knee: 'shin', gaze: 'head' },
  ...{ lid_upper: 'head', lid_lower: 'head', lid_mid: 'head', jaw: 'head', breath: 'chest', root: 'hips' },
};

/** ARKit's shapes, and the controls of the film that make the same movement. */
export const SHAPES: Record<string, Record<string, number>> = {
  eyeBlinkLeft: { 'blink.L': 1 },
  eyeBlinkRight: { 'blink.R': 1 },
  eyeWideLeft: { 'wide.L': 1 },
  eyeWideRight: { 'wide.R': 1 },
  jawOpen: { jawOpen: 1 },
  mouthSmileLeft: { 'smile.L': 1 },
  mouthSmileRight: { 'smile.R': 1 },
  mouthFrownLeft: { 'frown.L': 1 },
  mouthFrownRight: { 'frown.R': 1 },
  mouthUpperUpLeft: { 'upperLip.L': 1 },
  mouthUpperUpRight: { 'upperLip.R': 1 },
  mouthFunnel: { mouthO: 1 },
  mouthPucker: { pucker: 1 },
  browDownLeft: { 'browAngry.L': 1 },
  browDownRight: { 'browAngry.R': 1 },
  browInnerUp: { browSad: 1 },
  browOuterUpLeft: { 'browOuter.L': 1 },
  browOuterUpRight: { 'browOuter.R': 1 },
};

export interface ForeignOptions {
  preset?: string;
  /** Names of its bones by the film's (default: Mixamo's). */
  names?: (film: string) => string;
  /** How far the arms are out of hanging down, in degrees. */
  arms?: number;
  /** Units a metre has in the file. */
  units?: number;
  /** Which way it faces there, in degrees. */
  turned?: number;
  shapes?: Record<string, Record<string, number>>;
  /** Names of shapes as the file has them. */
  shapeNames?: (name: string) => string;
}

export function foreignFigure(o: ForeignOptions = {}) {
  const own = scene();
  const { preset = 'mila', arms = 90, units = 100, turned = 180, shapes = SHAPES } = o;
  const names = o.names ?? ((n: string) => `mixamorig:${MIXAMO[n] ?? n}`);
  const made = own.create({ preset, name: 'Own' });
  const id: string = made.character;
  // ---- the pose it is bound in
  const arm = own.doc.getArmature(own.doc.getObject(id)!.data!)!;
  const was = own.doc.getObject(id)!.pose;
  const straight = Object.fromEntries(
    Object.entries(was.bones).map(([n, b]) => [
      n,
      { ...b, location: [0, 0, 0] as Vec3, rotation_euler: [0, 0, 0] as Vec3, scale: [1, 1, 1] as Vec3 },
    ]),
  );
  own.doc.updateObject(id, { pose: { ...was, bones: straight } });
  const rest = new FrameState(own.doc, 1);
  for (const [S, sign] of [
    ['L', -1],
    ['R', 1],
  ] as const) {
    const m = [...rest.boneMatrix(id, `upper_arm.${S}`)!.matrix] as Mat4;
    m[12] = m[13] = m[14] = 0;
    const turn = axisAngle4([0, 1, 0], (sign * arms * Math.PI) / 180);
    const local = multiply4(invert4(m), multiply4(turn, m));
    straight[`upper_arm.${S}`].rotation_euler = eulerFromRotation(local);
  }
  own.doc.updateObject(id, { pose: { ...was, bones: straight } });
  const out = axisAngle4([0, 0, 1], (turned * Math.PI) / 180);
  for (let i = 0; i < 12; i++) if (i % 4 !== 3) out[i] *= units;

  // ---- its bones
  const state = new FrameState(own.doc, 1);
  const kept = arm.bones.filter((b) => !(b.name.replace(/\.[LR]$/, '') in HELPS));
  const isKept = new Set(kept.map((b) => b.name));
  const into = (n: string): string => {
    const [, base, side] = /^(.*?)(\.[LR])?$/.exec(n)!;
    return HELPS[base]
      ? HELPS[base] + (['head', 'chest', 'hips'].includes(HELPS[base]) ? '' : (side ?? ''))
      : n;
  };
  const bones: BoneData[] = kept.map((b) => {
    const { matrix, length } = state.boneMatrix(id, b.name)!;
    const m = multiply4(out, matrix);
    const head = transformPoint3(m, [0, 0, 0]);
    const tail = transformPoint3(m, [0, length, 0]);
    let parent = b.parent;
    while (parent && !isKept.has(parent)) parent = HELPS[parent.replace(/\.[LR]$/, '')] ?? null;
    return {
      ...b,
      name: names(b.name),
      parent: parent && parent !== b.name ? names(parent) : null,
      head,
      tail,
      roll: rollFromZAxis(head, tail, transformDirection3(m, [0.6, 0, 0.8])),
      use_connect: false,
    };
  });

  // ---- its meshes, as the film's own figure shows them in that pose
  const parts: { part: string; id: string }[] = made.parts;
  const look = () => {
    const ev = new SceneEvaluator(own.doc).evaluate(1, { forRender: true });
    return new Map(parts.map((p) => [p.part, ev.byId.get(p.id)!.mesh!]));
  };
  const plain = look();
  const moved = new Map<string, Map<string, number[]>>();
  for (const [name, controls] of Object.entries(shapes)) {
    own.run('character.face_key', { character: id, controls, frame: 1, blend_frames: 0 });
    moved.set(name, new Map([...look()].map(([part, m]) => [part, [...m.positions]])));
    own.run('character.face_clear', { character: id });
  }

  const there = scene();
  const { doc } = there;
  const data = doc.addArmature({ name: 'Figure', bones, display_type: 'OCTAHEDRAL' });
  const figure = doc.addObject({
    type: 'ARMATURE',
    name: 'Figure',
    data,
    scale: [1 / units, 1 / units, 1 / units],
    location: [3, 2, 0],
    pose: {
      bones: Object.fromEntries(
        bones.map((b) => [b.name, { location: [0, 0, 0], rotation_euler: [0, 0, 0], scale: [1, 1, 1] }]),
      ),
    },
  });
  const given = (n: string) => o.shapeNames?.(n) ?? n;
  for (const { part, id: from } of parts) {
    const mesh = plain.get(part)!;
    const src = own.doc.getObject(from)!;
    const n = mesh.positions.length / 3;
    const through = (p: ArrayLike<number>) => {
      const to = new Array<number>(p.length);
      for (let i = 0; i + 2 < p.length; i += 3) {
        const q = transformPoint3(out, [p[i], p[i + 1], p[i + 2]]);
        for (let c = 0; c < 3; c++) to[i + c] = q[c];
      }
      return to;
    };
    const slots = src.material_slots.map((m) => m && doc.addMaterial({ name: own.doc.getMaterial(m)!.name }));
    const meshId = doc.addMesh(`${part} mesh`, createMesh({ ...mesh, positions: through(mesh.positions) }));
    const groups = new Map<string, Float32Array>();
    for (const g of own.doc.getVertexGroups(src.data!)) {
      const w = decodeFloat32(g.weights);
      const name = names(into(g.name));
      const to = groups.get(name) ?? new Float32Array(n);
      for (let v = 0; v < n; v++) to[v] += w[v];
      groups.set(name, to);
    }
    doc.setVertexGroups(
      meshId,
      [...groups].map(([name, w]) => ({ name, weights: encodeFloat32(w) })),
    );
    const keys: ShapeKeyData[] = [];
    for (const [name, where] of moved) {
      const p = where.get(part)!;
      if (!p.some((x, i) => Math.abs(x - mesh.positions[i]) > 1e-5)) continue;
      keys.push({
        name: given(name),
        value: 0,
        slider_min: 0,
        slider_max: 1,
        mute: false,
        relative_key: '',
        data: encodeFloat32(through(p)),
      });
    }
    if (keys.length) doc.setShapeKeys(meshId, keys);
    doc.addObject({
      type: 'MESH',
      name: `Figure ${part}`,
      data: meshId,
      parent: figure,
      material_slots: slots as string[],
      modifiers: [
        {
          id: 'a',
          name: 'Armature',
          type: 'ARMATURE',
          show_viewport: true,
          show_render: true,
          show_in_editmode: true,
          show_expanded: true,
          params: { object: figure },
        },
      ],
    });
  }
  // back to how it stood
  own.doc.updateObject(id, { pose: was });
  return { own, ownId: id, ownParts: parts, there, figure, names };
}

/** Distances between the vertices of a part of two figures at a frame (m), of those that hang on one bone alone. */
export function apartOf(
  a: { doc: SceneDoc; id: string },
  b: { doc: SceneDoc; id: string },
  frame = 1,
  every = false,
): { mid: number; most: number; max: number } {
  const ma = new SceneEvaluator(a.doc).evaluate(frame, { forRender: true }).byId.get(a.id)!;
  const mb = new SceneEvaluator(b.doc).evaluate(frame, { forRender: true }).byId.get(b.id)!;
  const n = ma.mesh!.positions.length / 3;
  const one = new Float32Array(n);
  for (const g of a.doc.getVertexGroups(a.doc.getObject(a.id)!.data!)) {
    const w = decodeFloat32(g.weights);
    for (let v = 0; v < n; v++) one[v] = Math.max(one[v], w[v]);
  }
  const d: number[] = [];
  for (let v = 0; v < n; v++) {
    if (!every && one[v] < 0.995) continue;
    const at = (m: typeof ma) => {
      const p = m.mesh!.positions;
      return transformPoint3(m.worldMatrix, [p[3 * v], p[3 * v + 1], p[3 * v + 2]]);
    };
    const [p, q] = [at(ma), at(mb)];
    d.push(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
  }
  d.sort((x, y) => x - y);
  return {
    mid: d[Math.floor(d.length / 2)],
    most: d[Math.floor(0.98 * (d.length - 1))],
    max: d[d.length - 1],
  };
}
