import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  channelsIn,
  channelsOf,
  createCube,
  createFCurve,
  fcurveKey,
  type AnimTargetType,
  type ChannelGroup,
  type DriverData,
} from '../src';

/*
 * What is animated on objects as a tree (anim/channels.ts): the rows of the Dope Sheet. Objects with
 * their transform and bones, their data and materials, drivers with and without a curve, names a person
 * reads, and the document's own values, not copies.
 */

function build() {
  const doc = SceneDoc.create({ empty: true });
  const curve = (type: AnimTargetType, id: string, path: string, index = 0, frames = [1, 24]) => {
    const fc = {
      ...createFCurve({ target_type: type, target_id: id, path, index }),
      keyframes: frames.map((frame) => ({ frame, value: frame, interpolation: 'BEZIER' as const })),
    };
    doc.setFCurve(fc);
    return fcurveKey(fc);
  };
  const driver = (type: AnimTargetType, id: string, path: string, index = 0) => {
    const d: DriverData = {
      target_type: type,
      target_id: id,
      path,
      index,
      expression: 'frame / 10',
      variables: [],
      mute: false,
    };
    doc.setDriver(d);
    return fcurveKey(d);
  };
  return { doc, curve, driver };
}

/** The tree as text, two spaces a level. */
function outline(groups: readonly ChannelGroup[], depth = 0): string[] {
  const pad = '  '.repeat(depth);
  return groups.flatMap((g) => [
    `${pad}${g.kind} ${g.label}`,
    ...g.channels.map(
      (c) => `${pad}  - ${c.label}${c.driver ? ' (driven)' : ''}${c.curve ? '' : ' no keys'}`,
    ),
    ...outline(g.groups, depth + 1),
  ]);
}

describe('channelsOf', () => {
  it('groups an actor by transform, bones in the armature’s order, face controls and constraints', () => {
    const { doc, curve, driver } = build();
    const rig = doc.addArmature({
      name: 'Rig',
      bones: ['Hips', 'Spine', 'Arm.L', 'Arm.R'].map((name) => ({ name })) as never,
    });
    const id = doc.addObject({
      type: 'ARMATURE',
      name: 'Mira',
      data: rig,
      custom_props: { smile: 0, 'blink 2': 0, 'blink 10': 0 },
    });
    curve('object', id, 'pose.bones["Arm.R"].rotation_euler', 1);
    curve('object', id, 'pose.bones["Arm.R"].rotation_euler', 0);
    curve('object', id, 'pose.bones["Hips"].location', 2);
    curve('object', id, 'pose.bones["Arm.R"].constraints["IK"].influence');
    curve('object', id, 'pose.bones["Gone"].scale', 0);
    curve('object', id, 'custom_props["smile"]');
    curve('object', id, 'custom_props["blink 10"]');
    curve('object', id, 'custom_props["blink 2"]');
    curve('object', id, 'constraints["Track To"].influence');
    curve('object', id, 'hide_viewport');
    curve('object', id, 'location', 1);
    curve('object', id, 'location', 0);
    driver('object', id, 'rotation_euler', 2);
    expect(outline(channelsOf(doc, [id]))).toEqual([
      'object Mira',
      '  transform Transform',
      '    - Location X',
      '    - Location Y',
      '    - Rotation Z (driven) no keys',
      '    - Hidden',
      '  bone Hips',
      '    - Location Z',
      '  bone Arm.R',
      '    - Rotation X',
      '    - Rotation Y',
      '    - IK: Influence',
      '  bone Gone',
      '    - Scale X',
      '  properties Properties',
      '    - blink 2',
      '    - blink 10',
      '    - smile',
      '  constraint Track To',
      '    - Influence',
    ]);
  });

  it('lists an object’s data and materials under it, shared ones under each object', () => {
    const { doc, curve, driver } = build();
    const mesh = doc.addMesh('Head', createCube({ size: 1 }));
    const skin = doc.addMaterial({ name: 'Skin' });
    const plain = doc.addMaterial({ name: 'Plain' });
    const slots = [skin, plain, skin, null];
    const a = doc.addObject({ type: 'MESH', name: 'A', data: mesh, material_slots: slots });
    const b = doc.addObject({ type: 'MESH', name: 'B', data: mesh, material_slots: [skin] });
    const key = curve('mesh', mesh, 'shape_keys["Smile"].value');
    driver('mesh', mesh, 'shape_keys["Smile"].value');
    curve('material', skin, 'base_color', 3);
    curve('material', skin, 'roughness');
    curve('material', skin, 'textures.base_color.procedural.scale');
    const groups = channelsOf(doc, [b, a]);
    const under = [
      '  shape_keys Shape Keys',
      '    - Smile (driven)',
      '  material Skin',
      '    - Base Color A',
      '    - Roughness',
      '    - Base Color Texture: Scale',
    ];
    expect(outline(groups)).toEqual(['object B', ...under, 'object A', ...under]);
    // the same channel, told apart by the group it is listed in
    const keys = channelsIn(groups).map((c) => c.key);
    expect(keys.filter((k) => k === key)).toHaveLength(2);
    const ids = groups.flatMap((g) => [g.id, ...g.groups.map((x) => x.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('names lights, cameras, curves and the world', () => {
    const { doc, curve } = build();
    const lamp = doc.addLight({ name: 'Key', type: 'SPOT' });
    const cam = doc.addCamera({ name: 'Main' });
    const light = doc.addObject({ type: 'LIGHT', name: 'Key Light', data: lamp });
    const camera = doc.addObject({ type: 'CAMERA', name: 'Main', data: cam });
    curve('light', lamp, 'energy');
    curve('light', lamp, 'color', 2);
    curve('camera', cam, 'lens');
    curve('camera', cam, 'dof_focus_distance');
    curve('world', 'world', 'sun_elevation');
    expect(outline(channelsOf(doc, [light, camera, 'world', 'scene']))).toEqual([
      'object Key Light',
      '  light Light',
      '    - Color B',
      '    - Power',
      'object Main',
      '  camera Camera',
      '    - Focal Length',
      '    - Focus Distance',
      'world World',
      '  - Sun Elevation',
    ]);
  });

  it('asks the object whether a modifier’s parameter is a vector', () => {
    const { doc, curve } = build();
    const id = doc.addObject({
      type: 'MESH',
      name: 'Fence',
      data: doc.addMesh('Post', createCube({ size: 1 })),
      modifiers: [
        { id: 'm1', type: 'ARRAY', name: 'Array', params: { relative_offset: [1, 0, 0], count: 3 } },
      ] as never,
    });
    curve('object', id, 'modifiers["Array"].relative_offset', 0);
    curve('object', id, 'modifiers["Array"].count', 0);
    expect(outline(channelsOf(doc, [id]))).toEqual([
      'object Fence',
      '  modifier Array',
      '    - Count',
      '    - Relative Offset X',
    ]);
  });

  it('leaves out what is not animated or gone, and a curve without keys', () => {
    const { doc, curve } = build();
    const still = doc.addObject({ type: 'EMPTY', name: 'Still' });
    const keyed = doc.addObject({ type: 'EMPTY', name: 'Keyed' });
    curve('object', still, 'location', 0, []);
    expect(channelsOf(doc, [still, keyed, 'world'])).toEqual([]);
    curve('object', keyed, 'scale', 2);
    expect(channelsOf(doc, [still, keyed, 'nobody']).map((g) => g.label)).toEqual(['Keyed']);
  });

  it('hands out the stored curves, which it never copies', () => {
    const { doc, curve } = build();
    const id = doc.addObject({ type: 'EMPTY', name: 'Ball' });
    const key = curve('object', id, 'location', 0);
    const [channel] = channelsIn(channelsOf(doc, [id]));
    expect(channel.curve).toBe(doc.map('fcurves').get(key));
    expect(channelsIn(channelsOf(doc, [id]))[0].curve).toBe(channel.curve);
  });
});
