import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  base64Encode,
  createEditorState,
  createOperatorRegistry,
  estimateOperator,
  slotsOf,
  type EditorState,
  type OperatorContext,
  type RigBone,
} from '../src';
import { fbxFigure, FbxBuilder, type FigureNames } from './fbx-fixture';

/* The motion of FBX files as recorded motion, on skeletons named as the programs name them (fbx-fixture.ts). */

const registry = createOperatorRegistry();
let doc: SceneDoc;
let state: EditorState;
beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  state = createEditorState();
});
const context = (): OperatorContext => ({ doc, state, origin: doc.origin, source: 'test', report: () => {} });
const attempt = (id: string, params: unknown) => registry.run<any>(context(), id, params);
const run = (id: string, params: unknown): any => {
  const r = attempt(id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.result;
};

const PROGRAMS: Readonly<Record<string, readonly [FigureNames, readonly [string, string]]>> = {
  'names of Mixamo': [
    {
      hips: 'mixamorig:Hips',
      spine: 'mixamorig:Spine',
      neck: 'mixamorig:Neck',
      head: 'mixamorig:Head',
      shoulder: 'mixamorig:{S}Shoulder',
      arm: 'mixamorig:{S}Arm',
      forearm: 'mixamorig:{S}ForeArm',
      hand: 'mixamorig:{S}Hand',
      thigh: 'mixamorig:{S}UpLeg',
      shin: 'mixamorig:{S}Leg',
      foot: 'mixamorig:{S}Foot',
      fingers: ['mixamorig:{S}HandThumb1', 'mixamorig:{S}HandIndex1', 'mixamorig:{S}HandPinky1'],
    },
    ['Left', 'Right'],
  ],
  'names of MotionBuilder': [
    {
      hips: 'Hips',
      spine: 'Spine',
      neck: 'Neck',
      head: 'Head',
      shoulder: '{S}Shoulder',
      arm: '{S}Arm',
      forearm: '{S}ForeArm',
      hand: '{S}Hand',
      thigh: '{S}UpLeg',
      shin: '{S}Leg',
      foot: '{S}Foot',
      fingers: ['{S}HandThumb1', '{S}HandIndex1', '{S}HandPinky1'],
    },
    ['Left', 'Right'],
  ],
  'names of Biped': [
    {
      hips: 'Bip01 Pelvis',
      spine: 'Bip01 Spine',
      neck: 'Bip01 Neck',
      head: 'Bip01 Head',
      shoulder: 'Bip01 {S} Clavicle',
      arm: 'Bip01 {S} UpperArm',
      forearm: 'Bip01 {S} Forearm',
      hand: 'Bip01 {S} Hand',
      thigh: 'Bip01 {S} Thigh',
      shin: 'Bip01 {S} Calf',
      foot: 'Bip01 {S} Foot',
      fingers: ['Bip01 {S} Finger0', 'Bip01 {S} Finger1', 'Bip01 {S} Finger4'],
    },
    ['L', 'R'],
  ],
  'names of Character Creator': [
    {
      hips: 'CC_Base_Hip',
      spine: 'CC_Base_Spine01',
      neck: 'CC_Base_NeckTwist01',
      head: 'CC_Base_Head',
      shoulder: 'CC_Base_{S}_Clavicle',
      arm: 'CC_Base_{S}_Upperarm',
      forearm: 'CC_Base_{S}_Forearm',
      hand: 'CC_Base_{S}_Hand',
      thigh: 'CC_Base_{S}_Thigh',
      shin: 'CC_Base_{S}_Calf',
      foot: 'CC_Base_{S}_Foot',
      fingers: ['CC_Base_{S}_Thumb1', 'CC_Base_{S}_Index1', 'CC_Base_{S}_Pinky1'],
    },
    ['L', 'R'],
  ],
  'names of Unreal': [
    {
      hips: 'pelvis',
      spine: 'spine_01',
      neck: 'neck_01',
      head: 'head',
      shoulder: 'clavicle_{S}',
      arm: 'upperarm_{S}',
      forearm: 'lowerarm_{S}',
      hand: 'hand_{S}',
      thigh: 'thigh_{S}',
      shin: 'calf_{S}',
      foot: 'foot_{S}',
      fingers: ['thumb_01_{S}', 'index_01_{S}', 'pinky_01_{S}'],
    },
    ['l', 'r'],
  ],
};
const MIXAMO = PROGRAMS['names of Mixamo'];

describe('the motion of an FBX file', () => {
  it.each(Object.entries(PROGRAMS))('goes onto a character: %s', (_what, [names, sides]) => {
    const clip = run('mocap.import', {
      data: base64Encode(fbxFigure(names, sides).binary({ packed: true })),
      name: 'Forward',
    });
    expect(clip.file.take).toBe('Walk');
    const action = doc.listActions().find((a) => a.name === 'Forward')!;
    const found = slotsOf(action.skeleton as readonly RigBone[]);
    const of = (name: string, side: number) => name.replace('{S}', sides[side]);
    expect(found.get('hips')).toBe(names.hips);
    expect(found.get('neck')).toBe(names.neck);
    ['L', 'R'].forEach((S, k) => {
      expect(found.get(`upper_arm.${S}`)).toBe(of(names.arm, k));
      expect(found.get(`forearm.${S}`)).toBe(of(names.forearm, k));
      expect(found.get(`thigh.${S}`)).toBe(of(names.thigh, k));
      expect(found.get(`shin.${S}`)).toBe(of(names.shin, k));
      ['thumb', 'index', 'pinky'].forEach((f, i) =>
        expect(found.get(`${f}.1.${S}`)).toBe(of(names.fingers![i], k)),
      );
    });
    run('desk.actor_add', { kind: 'man', name: 'M', location: [0, 0, 0], facing_deg: 0 });
    run('mocap.retarget', { actor: 'M', source: 'Forward', frame: 1, blend_in: 0 });
    const fps = doc.getScene().fps;
    const arm = (side: string, frame: number) => {
      const m = new FrameState(doc, frame).boneMatrix(
        doc.resolveObject('M')!.id,
        `upper_arm.${side}`,
      )!.matrix;
      return [m[4], m[5], m[6]].map((v) => v / Math.hypot(m[4], m[5], m[6]));
    };
    // the left arm goes from level down by 60 degrees, the other stays
    expect(arm('L', 1)[2]).toBeCloseTo(0, 1);
    expect(arm('L', fps + 1)[2]).toBeCloseTo(-Math.sin(Math.PI / 3), 1);
    expect(arm('R', fps + 1)[2]).toBeCloseTo(0, 1);
  });

  it('takes the take named or counted, and says which there are', () => {
    const b = fbxFigure(...MIXAMO);
    b.take('Turn', 2, [{ of: 1000, prop: 'Lcl Rotation', part: 'Y', keys: [[0, 0], [2, 90]] }]); // prettier-ignore
    const data = base64Encode(b.binary());
    const first = run('mocap.import', { data, name: 'One' });
    expect(first.file.takes).toEqual(['Walk', 'Turn']);
    expect(run('mocap.import', { data, name: 'Two', take: 'turn' }).file.take).toBe('Turn');
    expect(run('mocap.import', { data, name: 'Three', take: '2' }).file.take).toBe('Turn');
    const none = attempt('mocap.import', { data, take: 'Jump' });
    expect(none.ok ? '' : none.error).toMatch(/no take 'Jump'.*Walk, Turn/);
  });

  it('comes as text too, and without the meshes of the file', () => {
    const b = fbxFigure(...MIXAMO, { mesh: true });
    run('mocap.import', { data: new TextDecoder().decode(b.text()), name: 'Said' });
    expect(doc.listObjects()).toEqual([]);
    expect(doc.listActions().map((a) => a.name)).toEqual(['Said']);
  });

  it('is refused in words where nobody moves', () => {
    const still = new FbxBuilder();
    still.model('Post', 'Null');
    const say = (data: Uint8Array) => {
      const r = attempt('mocap.import', { data: base64Encode(data) });
      return r.ok ? '' : (r.error ?? '');
    };
    expect(say(still.binary())).toMatch(/no skeleton/);
    const pose = new FbxBuilder();
    pose.model('End', 'LimbNode', {}, pose.model('Root', 'LimbNode'));
    expect(say(pose.binary())).toMatch(/No take of the file moves a skeleton/);
    expect(
      say(
        fbxFigure(...MIXAMO)
          .binary()
          .slice(0, 3000),
      ),
    ).toMatch(/cut off or damaged/);
    expect(doc.listActions()).toEqual([]);
  });

  it('is counted by the keys of the file', () => {
    const data = base64Encode(fbxFigure(...MIXAMO).binary());
    const e = estimateOperator('mocap.import', context(), { data })!;
    run('mocap.import', { data });
    expect(e.bytes).toBeGreaterThan(data.length);
    expect(e.bytes).toBeLessThan(200e6);
  });
});
