import { describe, expect, it } from 'vitest';
import { renameBones } from '../src/armature/edit';
import { createEditorState, createOperatorRegistry } from '../src/operators';
import { defaultPoseBone } from '../src/doc/defaults';
import { SceneDoc } from '../src/doc/scene-doc';
import type { PoseBone } from '../src/doc/types';
import { SceneEvaluator } from '../src/eval/evaluate';
import { exportScene, importFile } from '../src/io';
import { axisAngle4, invert4, multiply4 } from '../src/math/mat4';
import type { Mat4, Vec3 } from '../src/math/types';
import { transformPoint3 } from '../src/math/vec3';
import { decodeFloat32, encodeFloat32 } from '../src/mesh/shape-keys';
import { createMesh } from '../src/mesh/types';
import { bone, distance } from './armature-helpers';

/*
 * A mesh bound in another pose than the bones' rest (ModifierData.bind): an arm stored straight out along +X whose
 * bones hang down at rest, with a finger that no entry names.
 */

/** Takes what lies along +X from the origin to hanging down from it. */
const HANG: Mat4 = axisAngle4([0, 1, 0], Math.PI / 2);
/** Places along the arm as it is stored, and how much the forearm holds of each. */
const PLACES: [Vec3, number][] = [
  [[0, 0, 0.1], 0],
  [[0.5, 0, 0], 0],
  [[1, 0, 0.1], 0.5],
  [[1.5, 0.1, 0], 1],
  [[2, 0, 0], 1],
  [[2.4, 0, 0.1], 2],
];

function arm(preserve = false) {
  const doc = new SceneDoc();
  const data = doc.addArmature({
    name: 'Arm',
    bones: [
      bone('Upper', [0, 0, 0], [0, 0, -1]),
      bone('Fore', [0, 0, -1], [0, 0, -2], { parent: 'Upper', use_connect: true }),
      bone('Finger', [0, 0, -2], [0, 0, -2.5], { parent: 'Fore', use_connect: true }),
    ],
  });
  const names = ['Upper', 'Fore', 'Finger'];
  const rig = doc.addObject({
    type: 'ARMATURE',
    name: 'Arm',
    data,
    location: [3, 1, 2],
    rotation_euler: [0, 0, 0.7],
    pose: { bones: Object.fromEntries(names.map((n) => [n, defaultPoseBone()])) },
  });
  const mesh = doc.addMesh(
    'Sleeve',
    createMesh({
      positions: PLACES.flatMap(([p]) => p),
      faces: [
        [0, 1, 2],
        [2, 1, 3],
        [3, 4, 5],
      ],
    }),
  );
  const share = (k: number) => PLACES.map(([, w]) => (k === 2 ? +(w === 2) : w === 2 ? 0 : k ? w : 1 - w));
  doc.setVertexGroups(
    mesh,
    names.map((name, k) => ({ name, weights: encodeFloat32(share(k)) })),
  );
  const sleeve = doc.addObject({
    type: 'MESH',
    name: 'Sleeve',
    data: mesh,
    parent: rig,
    modifiers: [
      {
        id: 'armature',
        name: 'Armature',
        type: 'ARMATURE',
        show_viewport: true,
        show_render: true,
        show_in_editmode: true,
        show_expanded: true,
        params: { object: rig, use_deform_preserve_volume: preserve },
        bind: { Upper: HANG, Fore: HANG },
      },
    ],
  });
  const pose = (bones: Record<string, Partial<PoseBone>>) => {
    const o = doc.getObject(rig)!;
    const next = { ...o.pose.bones };
    for (const [n, p] of Object.entries(bones)) next[n] = { ...defaultPoseBone(), ...p };
    doc.updateObject(rig, { pose: { ...o.pose, bones: next } });
  };
  const points = (d = doc, object = sleeve): Vec3[] => {
    const e = new SceneEvaluator(d).evaluate(1).byId.get(object)!;
    const p = e.mesh!.positions;
    return Array.from({ length: p.length / 3 }, (_, i) =>
      transformPoint3(e.worldMatrix, [p[3 * i], p[3 * i + 1], p[3 * i + 2]]),
    );
  };
  return { doc, rig, sleeve, mesh, pose, points };
}

const near = (got: Vec3[], want: Vec3[], by = 1e-5) => {
  expect(got).toHaveLength(want.length);
  got.forEach((p, i) => expect(distance(p, want[i]), `place ${i}`).toBeLessThan(by));
};

describe('a mesh bound in another pose than the rest', () => {
  for (const preserve of [false, true])
    it(`lies at the bones' rest, and turns with them (${preserve ? 'dual quaternions' : 'linear'})`, () => {
      const a = arm(preserve);
      const world = a.doc.worldMatrix(a.rig);
      const hung = PLACES.map(([p]) => transformPoint3(HANG, p));
      near(
        a.points(),
        hung.map((p) => transformPoint3(world, p)),
      );
      // the upper arm swings forward about the shoulder, all of it, the finger with no entry of its own too
      a.pose({ Upper: { rotation_euler: [0.9, 0, 0] } });
      const e = new SceneEvaluator(a.doc).evaluate(1).byId.get(a.rig)!;
      const up = e.pose!.bones.get('Upper')!;
      const swung = multiply4(up.matrix, invert4(up.rest));
      near(
        a.points(),
        hung.map((p) => transformPoint3(world, transformPoint3(swung, p))),
      );
    });

  it('bends at the elbow where the bones have it', () => {
    const a = arm();
    a.pose({ Fore: { rotation_euler: [1.2, 0, 0] } });
    const world = a.doc.worldMatrix(a.rig);
    const e = new SceneEvaluator(a.doc).evaluate(1).byId.get(a.rig)!;
    const fore = e.pose!.bones.get('Fore')!;
    const bent = multiply4(fore.matrix, invert4(fore.rest));
    near(
      a.points(),
      PLACES.map(([p, w]) => {
        const still = transformPoint3(HANG, p);
        const moved = transformPoint3(bent, still);
        const k = Math.min(1, w);
        return transformPoint3(world, still.map((x, i) => x * (1 - k) + moved[i] * k) as Vec3);
      }),
    );
  });

  it('keeps its binding when a bone gets another name', () => {
    const a = arm();
    a.pose({ Fore: { rotation_euler: [1.2, 0, 0] }, Upper: { rotation_euler: [0.2, 0, 0.4] } });
    const before = a.points();
    renameBones(a.doc, a.doc.getObject(a.rig)!.data!, new Map([['Fore', 'forearm.L']]));
    expect(Object.keys(a.doc.getObject(a.sleeve)!.modifiers[0].bind!)).toEqual(['Upper', 'forearm.L']);
    near(a.points(), before);
  });

  it('gets weights of the bones where they lay when it was bound', () => {
    const a = arm();
    const ctx = {
      doc: a.doc,
      state: createEditorState(),
      origin: a.doc.origin,
      source: 'test' as const,
      report: () => {},
    };
    createOperatorRegistry().run(ctx, 'object.parent_to', {
      objects: ['Sleeve'],
      parent: 'Arm',
      type: 'ARMATURE_ENVELOPE',
    });
    const of = (name: string) =>
      Array.from(decodeFloat32(a.doc.getVertexGroups(a.mesh).find((g) => g.name === name)!.weights));
    // half-way along the upper arm, and half-way along the forearm
    expect(of('Upper')[1]).toBe(1);
    expect(of('Fore')[1]).toBe(0);
    expect(of('Fore')[3]).toBeGreaterThan(0.9);
    expect(of('Upper')[3]).toBe(0);
  });

  it('goes through a glTF file, still and moving', () => {
    const a = arm();
    a.pose({ Upper: { rotation_euler: [0.5, 0.1, 0.3] }, Fore: { rotation_euler: [1.1, 0, 0] } });
    const file = exportScene(a.doc, 'glb').data;
    const back = new SceneDoc();
    const r = importFile(back, 'glb', file, { rigs: true });
    const skin = r.objects.map((id) => back.getObject(id)!).find((o) => o.type === 'MESH')!;
    // (the importer may lay the vertices of a face corner by corner)
    const want = a.points();
    for (const p of a.points(back, skin.id))
      expect(Math.min(...want.map((q) => distance(p, q))), String(p)).toBeLessThan(1e-4);
  });
});
