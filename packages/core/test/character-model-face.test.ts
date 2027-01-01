import { describe, expect, it } from 'vitest';
import {
  faceBones,
  faceCan,
  makeFace,
  mouthShapes,
  namedShapes,
  shapeOpens,
  type ShapedMesh,
} from '../src/character/model-face';
import type { ModelBone, ModelRig } from '../src/character/model-rig';
import { characterSkeleton } from '../src/character/skeleton';
import { resolveCharacter } from '../src/character/spec';

/* Blend shapes of other programs as those the faces of the film act with, on faces of a few points. */

const H = 0.25;
const EYE = 0.035;
/** Points across a face: the middle, the lips' corners, the inner and the outer ends of the brows. */
const ACROSS = [0, 0.03, -0.03, 0.015, -0.015, 0.07, -0.07];

/** A mesh whose shapes move each point by a vector. */
function mesh(
  shapes: Record<string, (x: number, i: number) => [number, number, number]>,
  across = ACROSS,
): ShapedMesh {
  return {
    across: Float64Array.from(across),
    shapes: new Map(
      Object.entries(shapes).map(([name, f]) => [
        name,
        () => Float32Array.from(across.flatMap((x, i) => f(x, i))),
      ]),
    ),
  };
}
const face = (meshes: ShapedMesh[], more: Partial<Parameters<typeof makeFace>[1]> = {}) =>
  makeFace(meshes, { H, eyeX: EYE, eyes: true, ...more });
/** How far the points go in a shape of a mesh. */
const shift = (r: ReturnType<typeof makeFace>, key: string, i = 0) => {
  const k = r.meshes[i].keys.find((x) => x.name === key);
  if (!k) return null;
  return ACROSS.map((_, v) => Math.hypot(k.shift[3 * v], k.shift[3 * v + 1], k.shift[3 * v + 2]));
};

describe('shapes of a face from another program', () => {
  it('divides what is for both sides, and the halves make the whole again', () => {
    const r = face([mesh({ mouthSmile: () => [0, 0, 0.01] })]);
    const [l, x] = [shift(r, 'mouthSmileLeft')!, shift(r, 'mouthSmileRight')!];
    expect(l[1]).toBeCloseTo(0.01, 5);
    expect(l[2]).toBeCloseTo(0, 5);
    expect(x[2]).toBeCloseTo(0.01, 5);
    ACROSS.forEach((_, i) => expect(l[i] + x[i]).toBeCloseTo(0.01, 6));
    expect([...r.meshes[0].used]).toEqual(['mouthSmile']);
    expect(r.acted).toEqual(new Set(['mouthSmileLeft', 'mouthSmileRight']));
  });

  it('divides a whole brow into its inner and its outer half', () => {
    const up = (side: number) => (x: number) =>
      [0, 0, Math.sign(x) === side ? 0.01 : 0] as [number, number, number];
    const r = face([mesh({ BrowsUp_Left: up(1), BrowsUp_Right: up(-1) })]);
    const [inner, outer] = [shift(r, 'browInnerUpLeft')!, shift(r, 'browOuterUpLeft')!];
    expect(inner[3]).toBeCloseTo(0.01, 5);
    expect(outer[3]).toBeCloseTo(0, 5);
    expect(inner[5]).toBeCloseTo(0, 5);
    expect(outer[5]).toBeCloseTo(0.01, 5);
    expect(inner[6]).toBe(0);
  });

  it('leaves to the jaw what the jaw does in a sound', () => {
    // 'a' opens the mouth; 'o' opens it half as far and rounds the lips
    const r = face([
      mesh({
        Fcl_MTH_A: (_x, i) => [0, 0, i < 3 ? -0.02 : 0],
        Fcl_MTH_O: (_x, i) => (i < 3 ? [0, -0.008, -0.01] : [0, 0, 0]),
      }),
    ]);
    expect(r.driven).toEqual(new Set(['jawOpen']));
    const o = r.meshes[0].keys.find((k) => k.name === 'mouthFunnel')!.shift;
    expect(o[1]).toBeCloseTo(-0.008, 5);
    expect(o[2]).toBeCloseTo(0, 5);
  });

  it('puts two shapes of sides together where the film has one', () => {
    const r = face([
      mesh({
        mouthPressLeft: (x) => [0, 0, x > 0 ? 0.002 : 0],
        mouthPressRight: (x) => [0, 0, x < 0 ? 0.002 : 0],
      }),
    ]);
    const p = shift(r, 'mouthPress')!;
    expect(p[1]).toBeCloseTo(0.002, 6);
    expect(p[2]).toBeCloseTo(0.002, 6);
  });

  it('sees when left and right are named from the front', () => {
    const r = face([
      mesh({
        eyeBlinkLeft: (x) => [0, 0, x < -0.02 ? -0.01 : 0],
        eyeBlinkRight: (x) => [0, 0, x > 0.02 ? -0.01 : 0],
        mouthSmileLeft: (x) => [0, 0, x < 0 ? 0.01 : 0],
        mouthSmileRight: (x) => [0, 0, x > 0 ? 0.01 : 0],
      }),
    ]);
    // +X is the left of a figure that looks to −Y
    expect(shift(r, 'lidShutLeft')![1]).toBeCloseTo(0.01, 5);
    expect(shift(r, 'lidShutLeft')![2]).toBe(0);
    expect(shift(r, 'mouthSmileRight')![2]).toBeCloseTo(0.01, 5);
  });

  it('has the shapes of every mesh, and only those that move something in it', () => {
    const r = face([
      mesh({ jawOpen: () => [0, 0, -0.02], eyeBlinkLeft: (x) => [0, 0, x > 0.01 ? -0.01 : 0] }),
      mesh({ jawOpen: () => [0, 0, -0.02], eyeBlinkLeft: () => [0, 0, 0] }),
    ]);
    expect(r.meshes[0].keys.map((k) => k.name).sort()).toEqual(['jawOpen', 'lidShutLeft']);
    expect(r.meshes[1].keys.map((k) => k.name)).toEqual(['jawOpen']);
  });

  it('turns eyes by shapes where they have no bones, each eye for itself', () => {
    const looks = {
      lookLeft: () => [0.004, 0, 0] as [number, number, number],
      lookUp: () => [0, 0, 0.004] as [number, number, number],
    };
    const r = face([mesh(looks)], { eyes: false });
    expect(shift(r, 'eyeLookOutLeft')![1]).toBeCloseTo(0.004, 5);
    expect(shift(r, 'eyeLookOutLeft')![2]).toBeCloseTo(0, 5);
    expect(shift(r, 'eyeLookInRight')![2]).toBeCloseTo(0.004, 5);
    expect(shift(r, 'eyeLookUpRight')![2]).toBeCloseTo(0.004, 5);
    expect(face([mesh(looks)]).meshes[0].keys).toHaveLength(0);
  });

  it('acts with whole expressions where a face has nothing finer', () => {
    const only = {
      Angry: (x: number) => [0, 0, Math.abs(x) < 0.02 ? -0.01 : 0] as [number, number, number],
      Sad: (x: number) => [0, 0, Math.abs(x) < 0.02 ? 0.01 : -0.002] as [number, number, number],
      Surprised: () => [0, 0, 0.02] as [number, number, number],
    };
    const r = face([mesh(only)]);
    expect(r.acted).toEqual(
      new Set(['Down', 'InnerUp', 'OuterUp'].flatMap((k) => [`brow${k}Left`, `brow${k}Right`])),
    );
    // both ends of a brow up is what surprise is, also when grief has the inner one
    const of = (key: string) => r.meshes[0].keys.find((k) => k.name === key)!.shift;
    for (const S of ['Left', 'Right']) {
      const [inner, outer] = [of(`browInnerUp${S}`), of(`browOuterUp${S}`)];
      const v = S === 'Left' ? 5 : 6;
      expect(inner[3 * v + 2]).toBeCloseTo(-0.002, 5);
      expect(inner[3 * v + 2] + outer[3 * v + 2]).toBeCloseTo(0.02, 5);
    }
    // a face that has both leaves them alone
    const both = face([
      mesh({ ...only, browDownLeft: () => [0, 0, -0.01], browDownRight: () => [0, 0, -0.01] }),
    ]);
    expect(both.meshes[0].used.has('Angry')).toBe(false);
  });

  it('says a control acts by what it is there for, not by what it does by the way', () => {
    const m = characterSkeleton(resolveCharacter({ kind: 'woman' })).face;
    // eyes that shut and nothing else: an angry brow would only draw the lids together a little
    const lids = faceCan(m, ['lidShutLeft', 'lidShutRight']);
    expect(lids.acts).toEqual(['squint', 'smileEyes', 'lidDrop', 'blink']);
    expect(lids.lacks).toContain('browAngry');
    expect(faceCan(m, ['browDownLeft', 'browDownRight']).acts).toEqual(['browAngry']);
    // half of what makes a raised brow is enough to see it
    expect(faceCan(m, ['browOuterUpLeft']).acts).toEqual(['browRaise', 'browOuter']);
    expect(faceCan(m, []).acts).toEqual([]);
  });

  it('takes the shapes somebody names before those it finds', () => {
    const r = face([mesh({ smile: () => [0, 0, 0.01], shape_9: () => [0, -0.01, 0] })], {
      given: { smile: 'shape_9', 'browRaise.L': 'smile' },
    });
    const s = r.meshes[0].keys.find((k) => k.name === 'mouthSmileLeft')!.shift;
    expect(s[4]).toBeCloseTo(-0.01, 5);
    expect(r.acted.has('browInnerUpLeft')).toBe(true);
    expect(r.acted.has('browInnerUpRight')).toBe(false);
  });

  it.each([
    ['smile', [{ key: 'mouthSmile', side: null }]],
    ['blink.L', [{ key: 'lidShut', side: 'L' }]],
    ['mouthSmileRight', [{ key: 'mouthSmile', side: 'R' }]],
    ['eyeLookUpLeft', [{ key: 'eyeLookUp', side: 'L' }]],
    ['mouthLeft', [{ key: 'mouthLeft', side: null }]],
    ['jawOpen', [{ key: 'jawOpen', side: null }]],
    ['winks', null],
  ])('knows what %s is', (control, is) => expect(namedShapes(control)).toEqual(is));

  it('knows which shape opens the mouth', () => {
    expect(mouthShapes(['viseme_aa', 'mouthOpen', 'jawOpen'])).toEqual(['jawOpen']);
    expect(mouthShapes(['viseme_aa', 'mouthOpen'])).toEqual(['mouthOpen']);
    expect(mouthShapes(['shape_1'], { jawOpen: 'shape_1' })).toEqual(['shape_1']);
    expect(mouthShapes(['smile'])).toEqual([]);
  });
});

describe('the bones of a face', () => {
  const rig = (names: [string, string | null][]): ModelRig => ({
    bones: new Map(
      names.map(([name, parent]): [string, ModelBone] => [
        name,
        { name, parent, head: [0, 0, 1], tail: [0, 0, 1.1], z: [0, -1, 0] },
      ]),
    ),
    slots: new Map([['head', names[0][0]]]),
    skins: [],
  });

  it.each([
    [
      [
        ['mixamorig:Head', null],
        ['mixamorig:LeftEye', 'mixamorig:Head'],
        ['mixamorig:RightEye', 'mixamorig:Head'],
      ],
      'mixamorig:LeftEye',
      undefined,
    ],
    [
      [
        ['J_Bip_C_Head', null],
        ['J_Adj_L_FaceEye', 'J_Bip_C_Head'],
        ['J_Adj_R_FaceEye', 'J_Bip_C_Head'],
      ],
      'J_Adj_L_FaceEye',
      undefined,
    ],
    [
      [
        ...([
          ['CC_Base_Head', null],
          ['CC_Base_FacialBone', 'CC_Base_Head'],
          ['CC_Base_JawRoot', 'CC_Base_FacialBone'],
        ] as [string, string | null][]),
        ...([
          ['CC_Base_L_Eye', 'CC_Base_FacialBone'],
          ['CC_Base_R_Eye', 'CC_Base_FacialBone'],
        ] as [string, string][]),
      ],
      'CC_Base_L_Eye',
      'CC_Base_JawRoot',
    ],
    [
      [
        ['Head', null],
        ['Eyelid_L', 'Head'],
        ['Eyebrow_R', 'Head'],
        ['Eye_L', 'Head'],
      ],
      undefined,
      undefined,
    ],
  ] as [[string, string | null][], string | undefined, string | undefined][])('%#', (names, left, jaw) => {
    const found = faceBones(rig(names));
    expect(found['eye.L']).toBe(left);
    expect(!!found['eye.R']).toBe(!!left);
    expect(found.jaw).toBe(jaw);
  });

  it('turns the jaw by its bone where the shape only helps it', () => {
    const positions = Float64Array.from([0, -0.08, 1, 0, -0.1, 1]);
    const weight = Float32Array.from([1, 1]);
    const moves = (d: number) => Float32Array.from([0, 0, -d, 0, 0, -d]);
    expect(shapeOpens([{ positions, weight, shift: moves(0.03) }], [0, 0, 1])).toBe(true);
    expect(shapeOpens([{ positions, weight, shift: moves(0.002) }], [0, 0, 1])).toBe(false);
    expect(shapeOpens([{ positions, weight, shift: undefined }], [0, 0, 1])).toBe(false);
  });
});
