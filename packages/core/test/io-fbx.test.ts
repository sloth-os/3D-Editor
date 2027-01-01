import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  SceneEvaluator,
  base64Encode,
  createEditorState,
  createOperatorRegistry,
  detectFormat,
  encodePNG,
  estimateOperator,
  fbxIsMotion,
  fbxPictures,
  importEstimate,
  importFile,
  looksLikeFbx,
  readImagePixels,
  sniffFormat,
  type ImportOptions,
  type ObjectData,
  type OperatorContext,
  type Vec3,
} from '../src';
import { bytesReader } from '../src/io/import-size';
import { fbxImportSize } from '../src/io/fbx/size';
import { pngFromTga } from '../src/io/tga';
import {
  BOX_FACES,
  FbxBuilder,
  TICKS,
  binaryFbx,
  boxPoints,
  fbxCrate,
  doubles,
  fbxFigure,
  int,
  ints,
  placed,
  rec,
  textFbx,
  type FbxProps,
} from './fbx-fixture';

/* FBX files, written by fbx-fixture.ts: what they hold must stand, look and move in the editor as they say. */

const open = (data: Uint8Array, opts: ImportOptions = {}) => {
  const doc = SceneDoc.create({ empty: true });
  const res = importFile(doc, 'fbx', data, opts);
  return { doc, res };
};
const named = (doc: SceneDoc, name: string): ObjectData => {
  const o = doc.listObjects().find((x) => x.name === name);
  if (!o)
    throw new Error(
      `no ${name} among ${doc
        .listObjects()
        .map((x) => x.name)
        .join(', ')}`,
    );
  return o;
};
const close = (a: readonly number[], b: readonly number[], digits = 5) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v, `${i} of ${a.join(' ')}`).toBeCloseTo(b[i], digits));
};
/** Where the vertices of a mesh object are seen at a frame. */
const seen = (doc: SceneDoc, name: string, frame = 1): Vec3[] => {
  const o = named(doc, name);
  const r = new SceneEvaluator(doc).evaluate(frame).objects.find((x) => x.id === o.id)!;
  const m = r.worldMatrix;
  const p = r.mesh!.positions;
  return Array.from({ length: p.length / 3 }, (_x, i) =>
    [0, 1, 2].map((k) => m[k] * p[3 * i] + m[4 + k] * p[3 * i + 1] + m[8 + k] * p[3 * i + 2] + m[12 + k]),
  ) as Vec3[];
};
const boundsOf = (v: readonly Vec3[]) => [
  ...[0, 1, 2].map((k) => Math.min(...v.map((p) => p[k]))),
  ...[0, 1, 2].map((k) => Math.max(...v.map((p) => p[k]))),
];
const sentence = (f: () => unknown): string => {
  try {
    f();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('nothing was refused');
};

/** A box of 2 m, 3 m to the right, 1 m up and 2 m towards the camera (Y up, centimetres). */
const box = (props: FbxProps = {}): FbxBuilder => {
  const b = new FbxBuilder();
  const m = b.model('Crate', 'Mesh', { 'Lcl Translation': [300, 100, 200], ...props });
  b.mesh(m, boxPoints(100), BOX_FACES);
  return b;
};

describe('the container', () => {
  const b = box({ 'Lcl Rotation': [0, 30, 0] });
  const forms: [string, Uint8Array][] = [
    ['binary, 32 bit', b.binary()],
    ['binary, 32 bit, packed', b.binary({ packed: true })],
    ['binary, 64 bit', b.binary({ version: 7700 })],
    ['binary, 64 bit, packed', b.binary({ version: 7500, packed: true })],
    ['text', b.text()],
  ];
  it.each(forms)('reads the same scene from it: %s', (_name, data) => {
    expect(looksLikeFbx(data)).toBe(true);
    expect(sniffFormat(data)).toBe('fbx');
    const { doc, res } = open(data);
    expect(res.warnings).toEqual([]);
    expect(doc.listObjects().map((o) => o.name)).toEqual(['Crate']);
    const mine = seen(doc, 'Crate');
    const first = seen(open(forms[0][1]).doc, 'Crate');
    mine.forEach((p, i) => close(p, first[i]));
  });

  it('knows the ending', () => {
    expect(detectFormat('Dancer.FBX')).toBe('fbx');
    expect(detectFormat('Dancer.vrm')).toBe('glb');
    expect(sniffFormat(new TextEncoder().encode('v 1 2 3\n'))).toBe('obj');
  });

  it('reads versions before 7: names in place of numbers, meshes inside their models, takes at the end', () => {
    const text = `; FBX 6.1.0 project file
FBXHeaderExtension:  {
  FBXHeaderVersion: 1003
  FBXVersion: 6100
}
Objects:  {
  Model: "Model::Lid", "Mesh" {
    Version: 232
    Properties60:  {
      Property: "Lcl Translation", "Lcl Translation", "A+",0,100,0
      Property: "Lcl Rotation", "Lcl Rotation", "A+",0,0,0
      Property: "Lcl Scaling", "Lcl Scaling", "A+",1,1,1
    }
    Vertices: -50,0,-50,50,0,-50,50,0,50
    ,-50,0,50
    PolygonVertexIndex: 0,3,2,-2
  }
  GlobalSettings:  {
    Properties60:  {
      Property: "UpAxis", "int", "",1
      Property: "FrontAxis", "int", "",2
      Property: "CoordAxis", "int", "",0
      Property: "UnitScaleFactor", "double", "",1
    }
  }
}
Connections:  {
  Connect: "OO", "Model::Lid", "Model::Scene"
}
Takes:  {
  Current: "Open"
  Take: "Open" {
    LocalTime: 0,${TICKS}
    Model: "Model::Lid" {
      Channel: "Transform" {
        Channel: "T" {
          Channel: "Y" {
            Default: 100
            KeyVer: 4005
            KeyCount: 2
            Key: 0,100,L,${TICKS},200,L
          }
        }
      }
    }
  }
}
`;
    const { doc, res } = open(new TextEncoder().encode(text));
    expect(res.warnings).toEqual([]);
    close(boundsOf(seen(doc, 'Lid', 1)), [-0.5, -0.5, 1, 0.5, 0.5, 1]);
    const fps = doc.getScene().fps;
    close(boundsOf(seen(doc, 'Lid', 1 + fps)), [-0.5, -0.5, 2, 0.5, 0.5, 2]);
  });

  it('refuses in a sentence what is cut off, damaged, too old or no FBX file, and changes nothing', () => {
    const doc = SceneDoc.create({ empty: true });
    const before = JSON.stringify(doc.ydoc.toJSON());
    const whole = forms[1][1];
    const say = (data: Uint8Array) => sentence(() => importFile(doc, 'fbx', data));
    const old = new Uint8Array(whole);
    new DataView(old.buffer).setUint32(23, 5800, true);
    expect(say(old)).toMatch(/FBX version 5\.8; versions 6\.1 to 7\.7 are read/);
    expect(say(new TextEncoder().encode('no such thing'))).toBe('This is no FBX file');
    // what ends before its records do
    expect(say(whole.slice(0, whole.length >> 1))).toMatch(/cut off or damaged/);
    // a list that says it is longer than anything
    const greedy = binaryFbx([rec('Objects', [], [rec('Geometry', [ints([1, 2, 3, 4])])])]);
    const at = greedy.findIndex((c, i) => c === 0x69 && greedy[i + 1] === 4 && greedy[i + 5] === 0);
    new DataView(greedy.buffer).setUint32(at + 1, 0xfffffff0, true);
    expect(say(greedy)).toMatch(/^The file /);
    // records inside records without end
    let deep = rec('A', [int(1)]);
    for (let i = 0; i < 3000; i++) deep = rec('A', [], [deep]);
    expect(say(textFbx([rec('Objects', [], [deep])]))).toMatch(/^The file /);
    expect(say(new FbxBuilder().binary())).toBe('The file has no objects');
    expect(JSON.stringify(doc.ydoc.toJSON())).toBe(before);
  });

  it('comes to an end with every file that was changed at random places', () => {
    const data = box().binary({ packed: true });
    let seed = 7;
    const next = (n: number) => ((seed = (seed * 16807) % 2147483647), seed % n);
    for (let i = 0; i < 150; i++) {
      const bad = new Uint8Array(data);
      for (let k = 0; k < 1 + (i % 6); k++) bad[27 + next(bad.length - 27)] = next(256);
      const doc = SceneDoc.create({ empty: true });
      try {
        importFile(doc, 'fbx', bad);
        new SceneEvaluator(doc).evaluate(1);
      } catch (err) {
        expect((err as Error).message, `file ${i}`).toMatch(/^(The|This) .*[^.]$/);
      }
    }
  });
});

describe('where things stand', () => {
  it('comes in metres and Z up, without a scale or a turn left over', () => {
    const { doc } = open(box().binary());
    const o = named(doc, 'Crate');
    close(o.location, [3, -2, 1]);
    close(o.rotation_euler, [0, 0, 0]);
    close(o.scale, [1, 1, 1]);
    close(boundsOf(seen(doc, 'Crate')), [2, -3, 0, 4, -1, 2]);
  });

  it('takes the unit and the axes the file names', () => {
    const b = box();
    b.settings = { ...b.settings, UnitScaleFactor: 100, UpAxis: 2, FrontAxis: 1, FrontAxisSign: -1 };
    const { doc } = open(b.binary());
    close(named(doc, 'Crate').location, [300, 100, 200]);
    close(named(doc, 'Crate').scale, [1, 1, 1]);
  });

  it('puts children under their parents, with turns before and after, pivots and the shift of the mesh alone', () => {
    const b = new FbxBuilder();
    const base = b.model('Base', 'Null', { 'Lcl Translation': [0, 100, 0], 'Lcl Rotation': [0, 90, 0] });
    const lid = b.model(
      'Lid',
      'Mesh',
      {
        'Lcl Translation': [100, 0, 0],
        RotationActive: 1,
        PreRotation: [0, 0, 90],
        RotationPivot: [0, 50, 0],
        GeometricTranslation: [0, 0, 10],
      },
      base,
    );
    b.mesh(lid, [0, 0, 0, 10, 0, 0, 0, 10, 0], [[0, 1, 2]]);
    const { doc } = open(b.binary());
    expect(named(doc, 'Lid').parent).toBe(named(doc, 'Base').id);
    // by hand: (x, y, 10) turned a quarter about Z around (0, 50), then 100 to the right; turned a quarter about Y,
    // one metre up; then Y up becomes Z up
    const world = ([x, y, z]: number[]) => {
      const [a, c, d] = [-(y - 50) + 100, x + 50, z + 10];
      const [e, f, g] = [d, c + 100, -a];
      return [e / 100, -g / 100, f / 100];
    };
    const got = seen(doc, 'Lid');
    [
      [0, 0, 0],
      [10, 0, 0],
      [0, 10, 0],
    ].forEach((p, i) => close(got[i], world(p)));
  });

  it('is one step that can be taken back', () => {
    const doc = SceneDoc.create({ empty: true });
    const undo = new Y.UndoManager([...doc.ydoc.share.values()] as Y.AbstractType<any>[], {
      trackedOrigins: new Set([doc.origin]),
    });
    importFile(doc, 'fbx', fbxFigure(HUMAN, ['Left', 'Right'], { mesh: true }).binary());
    expect(doc.listObjects().length).toBe(2);
    undo.undo();
    expect(doc.listObjects()).toEqual([]);
    expect(doc.listActions()).toEqual([]);
  });
});

const HUMAN = {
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
};

describe('shapes and what they are made of', () => {
  const layer = (name: string, how: string, to: string, more: ReturnType<typeof rec>[]) =>
    rec(
      name,
      [int(0)],
      [rec('MappingInformationType', [how]), rec('ReferenceInformationType', [to]), ...more],
    );

  it('keeps polygons, UVs, colours, smoothing and material slots', () => {
    const b = new FbxBuilder();
    const m = b.model('Crate', 'Mesh');
    const uv = [0, 0, 1, 0, 1, 1, 0, 1];
    b.mesh(m, boxPoints(100), BOX_FACES, [
      layer('LayerElementUV', 'ByPolygonVertex', 'IndexToDirect', [
        rec('UV', [doubles(uv)]),
        rec('UVIndex', [ints(BOX_FACES.flatMap(() => [0, 1, 2, 3]))]),
      ]),
      layer('LayerElementSmoothing', 'ByPolygon', 'Direct', [rec('Smoothing', [ints([1, 1, 0, 0, 0, 0])])]),
      layer('LayerElementMaterial', 'ByPolygon', 'IndexToDirect', [
        rec('Materials', [ints([0, 1, 0, 0, 0, 1])]),
      ]),
    ]);
    b.material(m, 'Wood', { DiffuseColor: [0.5, 0.25, 0.1] });
    b.material(m, 'Iron', { DiffuseColor: [0.2, 0.2, 0.2] });
    const { doc } = open(b.binary());
    const o = named(doc, 'Crate');
    const mesh = doc.getMesh(o.data!)!;
    expect(mesh.faces.map((f) => f.length)).toEqual([4, 4, 4, 4, 4, 4]);
    expect(mesh.faceMaterials).toEqual([0, 1, 0, 0, 0, 1]);
    expect(o.material_slots.map((id) => doc.getMaterial(id!)!.name)).toEqual(['Wood', 'Iron']);
    const uvs = Object.values(mesh.uvs ?? {}).flat(2);
    expect(Math.max(...uvs)).toBe(1);
    expect(Math.min(...uvs)).toBe(0);
    // wound outwards: the corners of a face turn against the clock seen from outside
    const p = (i: number) => mesh.positions.slice(3 * i, 3 * i + 3);
    for (const f of mesh.faces) {
      const [a, c, d] = [p(f[0]), p(f[1]), p(f[2])];
      const e = c.map((v, k) => v - a[k]);
      const g = d.map((v, k) => v - c[k]);
      const n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]];
      expect(n[0] * a[0] + n[1] * a[1] + n[2] * a[2]).toBeGreaterThan(0);
    }
  });

  const picture = encodePNG({
    width: 2,
    height: 2,
    data: new Uint8ClampedArray(16).fill(200),
  } as Parameters<typeof encodePNG>[0]);

  it('takes pictures from inside the file, or from the files beside it, by name', () => {
    for (const inside of [true, false]) {
      const b = box();
      const id = 1000;
      const wood = b.material(id, 'Wood', { DiffuseColor: [1, 1, 1] });
      b.texture(wood, 'DiffuseColor', 'maps\\Wood.png', inside ? picture : undefined);
      for (const data of [b.binary(), b.text()]) {
        const files = inside ? {} : { files: { 'elsewhere/wood.PNG': picture } };
        const { doc, res } = open(data, files);
        expect(res.warnings).toEqual([]);
        const image = doc.listImages()[0];
        expect(image.width).toBe(2);
        expect(doc.listMaterials().length).toBe(1);
        expect(JSON.stringify(doc.listMaterials()[0])).toContain(image.id);
        expect(fbxPictures(data)).toEqual(inside ? [] : ['maps/Wood.png']);
      }
    }
    const b = box();
    b.texture(b.material(1000, 'Wood', {}), 'DiffuseColor', 'wood.png');
    const { doc, res } = open(b.binary());
    expect(res.warnings.join()).toMatch(/Picture 'wood\.png' was not provided/);
    expect(doc.listImages()).toEqual([]);
  });

  it('makes PNG files of Targa pictures: plain, in runs, with a palette, upside down', () => {
    const head = (type: number, depth: number, how: number, palette: number[] = []) => [
      ...[0, palette.length ? 1 : 0, type, 0, 0, palette.length / 3, 0, palette.length ? 24 : 0],
      ...[0, 0, 0, 0, 2, 0, 2, 0, depth, how],
      ...palette,
    ];
    // blue, green, red: red over green on the left, blue over white on the right
    const [r, g, b, w] = [[0, 0, 255], [0, 255, 0], [255, 0, 0], [255, 255, 255]]; // prettier-ignore
    const files = [
      [...head(2, 24, 0x20), ...r, ...b, ...g, ...w],
      [...head(2, 24, 0), ...g, ...w, ...r, ...b],
      [...head(10, 32, 0x28), 0x80, ...r, 255, 0x02, ...b, 255, ...g, 255, ...w, 255],
      [...head(1, 8, 0x20, [...r, ...g, ...b, ...w]), 0, 2, 1, 3],
    ];
    for (const f of files) {
      const png = readImagePixels(pngFromTga(Uint8Array.from(f))!);
      expect([...png.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 255, 255]);
      expect(pngFromTga(Uint8Array.from(f.slice(0, -2)))).toBeNull();
    }
    expect(pngFromTga(picture)).toBeNull();
    const { doc, res } = open(fbxCrate('wood.tga', Uint8Array.from(files[0])));
    expect(res.warnings).toEqual([]);
    expect(doc.listImages()[0]).toMatchObject({ mime: 'image/png', width: 2, height: 2 });
    expect(doc.listMaterials()[0].textures.base_color!.projection).toBe('UV');
  });

  it('brings lights and cameras, looking where they looked', () => {
    const b = new FbxBuilder();
    // (a camera looks along its X axis, a light down its Y axis)
    const c = b.model('Shot', 'Camera', { 'Lcl Translation': [0, 150, 400], 'Lcl Rotation': [0, 90, 0] });
    b.attribute(c, 'Camera', { FocalLength: 50, FilmWidth: 1.417, FilmHeight: 0.945 });
    const l = b.model('Sun', 'Light', { 'Lcl Translation': [0, 500, 0] });
    b.attribute(l, 'Light', { LightType: 1, Color: [1, 0.5, 0.25], Intensity: 200 });
    const { doc } = open(b.binary());
    expect(doc.getScene().camera).toBe(named(doc, 'Shot').id);
    expect(doc.getCamera(named(doc, 'Shot').data!)!.lens).toBeCloseTo(50, 3);
    const world = (name: string) => new FrameState(doc, 1).world(named(doc, name).id)!;
    const looks = (m: ReturnType<typeof world>) => [-m[8], -m[9], -m[10]];
    close(looks(world('Shot')), [0, 1, 0], 4);
    close(looks(world('Sun')), [0, 0, -1], 4);
    const light = doc.getLight(named(doc, 'Sun').data!)!;
    expect(light.type).toBe('SUN');
    expect(light.color[0]).toBeGreaterThan(light.color[2]);
  });
});

describe('figures', () => {
  it('makes a skeleton an armature: names and places kept, tails at the next bone, its mesh held', () => {
    const { doc, res } = open(fbxFigure(HUMAN, ['Left', 'Right'], { mesh: true }).binary({ packed: true }));
    expect(res.armatures).toHaveLength(1);
    const rig = named(doc, res.armatures![0]);
    const bones = doc.getArmature(rig.data!)!.bones;
    const hips = bones.find((x) => x.name === 'mixamorig:Hips')!;
    close(hips.head, [0, 0, 1]);
    const arm = bones.find((x) => x.name === 'mixamorig:LeftArm')!;
    close(arm.head, [0.17, 0, 1.45]);
    close(arm.tail, [0.45, 0, 1.45]);
    expect(arm.parent).toBe('mixamorig:LeftShoulder');
    const body = named(doc, 'Body');
    expect(doc.getVertexGroups(body.data!)).toHaveLength(1);
    expect(body.modifiers.map((m) => m.type)).toEqual(['ARMATURE']);
  });

  it('plays its take: the bones turn, the mesh goes along', () => {
    const { doc, res } = open(fbxFigure(HUMAN, ['Left', 'Right'], { mesh: true }).binary());
    expect(res.clips).toEqual(['Walk']);
    const last = 1 + doc.getScene().fps;
    const bone = (name: string, f: number) =>
      new FrameState(doc, f).boneMatrix(named(doc, res.armatures![0]).id, `mixamorig:${name}`)!.matrix;
    const at = (m: readonly number[]) => [m[12], m[13], m[14]];
    close(at(bone('LeftForeArm', 1)), [0.45, 0, 1.45], 3);
    // the arm of 28 cm hangs 60 degrees lower, the person stands a metre further forward
    close(
      at(bone('LeftForeArm', last)),
      [0.17 + 0.28 * Math.cos(Math.PI / 3), -1, 1.45 - 0.28 * Math.sin(Math.PI / 3)],
      3,
    );
    const mid = 1 + Math.round(doc.getScene().fps / 2);
    const part = (mid - 1) / doc.getScene().fps;
    close(at(bone('Hips', mid)), [0, -part, 1], 3);
    close(boundsOf(seen(doc, 'Body', 1)), [-0.2, -0.2, 0.8, 0.2, 0.2, 1.2], 3);
    close(boundsOf(seen(doc, 'Body', last)), [-0.2, -1.2, 0.8, 0.2, -0.8, 1.2], 3);
  });

  it('rests as it was bound, and stands as the file has it', () => {
    const b = new FbxBuilder();
    const root = b.model('Root', 'LimbNode', { 'Lcl Translation': [0, 0, 0] });
    const top = b.model(
      'Top',
      'LimbNode',
      { 'Lcl Translation': [0, 100, 0], 'Lcl Rotation': [90, 0, 0] },
      root,
    );
    b.model('End', 'LimbNode', { 'Lcl Translation': [0, 100, 0] }, top);
    const m = b.model('Post', 'Mesh');
    const g = b.mesh(m, [0, 0, 0, 10, 0, 0, 0, 200, 0], [[0, 1, 2]]);
    b.skin(g, [
      { bone: root, vertices: [0, 1], weights: [1, 1], at: placed(0, 0, 0) },
      { bone: top, vertices: [2], weights: [1], at: placed(0, 100, 0) },
    ]);
    const { doc } = open(b.binary());
    const rig = doc.listObjects().find((o) => o.type === 'ARMATURE')!;
    const bone = doc.getArmature(rig.data!)!.bones.find((x) => x.name === 'Top')!;
    close(
      bone.tail.map((v, k) => v - bone.head[k]),
      [0, 0, 1],
    );
    // bent a quarter forward at half its height
    close(seen(doc, 'Post')[2], [0, -1, 1], 4);
  });

  it('makes blend shapes shape keys, those in between too, moved by their channel', () => {
    const b = new FbxBuilder();
    const m = b.model('Face', 'Mesh');
    const g = b.mesh(m, [0, 0, 0, 100, 0, 0, 0, 100, 0], [[0, 1, 2]]);
    const smile = b.blend(g, 'Smile', 0, [
      { full: 50, vertices: [2], by: [0, 100, 0] },
      { full: 100, vertices: [2], by: [0, 0, 100] },
    ]);
    b.blend(g, 'Blink', 25, [{ full: 100, vertices: [1], by: [0, 0, 100] }]);
    b.take('Talk', 1, [{ of: smile, prop: 'DeformPercent', part: 'DeformPercent', keys: [[0, 0], [1, 100]] }]); // prettier-ignore
    const { doc } = open(b.binary());
    const list = doc.getShapeKeys(named(doc, 'Face').data!);
    expect(list.map((k) => k.name).filter((n) => n !== 'Basis')).toEqual(['Smile 50%', 'Smile', 'Blink']);
    const fps = doc.getScene().fps;
    close(seen(doc, 'Face', 1)[1], [1, -0.25, 0], 3);
    close(seen(doc, 'Face', 1)[2], [0, 0, 1], 3);
    close(seen(doc, 'Face', 1 + fps / 2)[2], [0, 0, 2], 2);
    close(seen(doc, 'Face', 1 + fps)[2], [0, -1, 1], 3);
  });

  it('brings every take as a clip, the first playing, and moves objects and focal lengths', () => {
    const b = fbxFigure(HUMAN, ['Left', 'Right']);
    b.take('Rest', 2, [{ of: 1000, prop: 'Lcl Rotation', part: 'Y', keys: [[0, 0], [2, 90]] }]); // prettier-ignore
    const { doc, res } = open(b.binary());
    expect(res.clips).toEqual(['Walk', 'Rest']);
    expect(res.warnings.join()).toMatch(/several takes/);
    const s = new FbxBuilder();
    const c = s.model('Shot', 'Camera', { 'Lcl Translation': [0, 100, 0] });
    const lens = s.attribute(c, 'Camera', { FocalLength: 20 });
    s.take('Zoom', 1, [
      { of: lens, prop: 'FocalLength', part: 'FocalLength', keys: [[0, 20], [1, 80]] },
      { of: c, prop: 'Lcl Translation', part: 'X', keys: [[0, 0], [1, 100]] },
    ]); // prettier-ignore
    const shot = open(s.binary()).doc;
    const last = 1 + shot.getScene().fps;
    const m = new FrameState(shot, last).world(named(shot, 'Shot').id)!;
    close([m[12], m[13], m[14]], [1, 0, 1], 3);
    const lensCurve = [...shot.map('fcurves').values()].find((x: any) => x.path === 'lens') as any;
    expect(lensCurve.keyframes.at(-1).value).toBeCloseTo(80, 3);
    expect(doc.listActions().every((a) => a.skeleton)).toBe(true);
  });
});

describe('import_scene.fbx', () => {
  const registry = createOperatorRegistry();
  const context = (): OperatorContext & { said: string[] } => {
    const doc = SceneDoc.create({ empty: true });
    const said: string[] = [];
    return {
      doc,
      state: createEditorState(),
      origin: doc.origin,
      source: 'test',
      report: (_l, m) => void said.push(m),
      said,
    };
  };

  it('imports, selects, and says why it does not', () => {
    const ctx = context();
    const r = registry.run<any>(ctx, 'import_scene.fbx', {
      data_base64: base64Encode(fbxFigure(HUMAN, ['Left', 'Right'], { mesh: true }).binary()),
      name: 'Dancer',
      location: [5, 0, 0],
    });
    expect(r.ok).toBe(true);
    expect(ctx.state.selectedIds).toHaveLength(2);
    close(boundsOf(seen(ctx.doc, 'Body', 1)), [4.8, -0.2, 0.8, 5.2, 0.2, 1.2], 3);
    const bad = registry.run<any>(context(), 'import_scene.fbx', {
      data_base64: base64Encode(new Uint8Array(40)),
    });
    expect(bad.ok).toBe(false);
    expect(bad.ok ? '' : bad.error).toContain('This is no FBX file');
  });

  it('takes the pictures beside the file', () => {
    const b = box();
    b.texture(b.material(1000, 'Wood', {}), 'DiffuseColor', 'wood.png');
    const png = encodePNG({ width: 1, height: 1, data: new Uint8ClampedArray(4).fill(255) } as Parameters<
      typeof encodePNG
    >[0]);
    const ctx = context();
    const params = { data_base64: base64Encode(b.binary()), files: { 'wood.png': base64Encode(png) } };
    expect(registry.run<any>(ctx, 'import_scene.fbx', params).ok).toBe(true);
    expect(ctx.doc.listImages()).toHaveLength(1);
    const one = estimateOperator('import_scene.fbx', ctx, params)!;
    const none = estimateOperator('import_scene.fbx', ctx, { data_base64: params.data_base64 })!;
    expect(one.bytes).toBeGreaterThan(none.bytes);
  });

  it('is counted before it is run, never as less than it makes', () => {
    const b = fbxFigure(HUMAN, ['Left', 'Right'], { mesh: true });
    const data = b.binary({ packed: true });
    const size = fbxImportSize(bytesReader(data))!;
    const { doc } = open(data);
    expect(size.meshes).toBe(1);
    expect(size.objects).toBeGreaterThanOrEqual(doc.listObjects().length);
    expect(size.faces).toBeGreaterThanOrEqual(6);
    expect(size.skinWeights).toBe(8);
    const keys = doc.listActions().flatMap((a) => a.channels.map((c) => c.keyframes.length));
    expect(size.keyframes).toBeGreaterThanOrEqual(keys.reduce((n, k) => n + k, 0));
    // a file that claims a mesh too large for any memory is known for it without being unpacked
    const big = new FbxBuilder();
    const m = big.model('Hill', 'Mesh');
    big.mesh(m, Array(900_000).fill(0), [Array.from({ length: 900_000 }, (_x, i) => i % 300_000)]);
    const packed = big.binary({ packed: true });
    expect(packed.length).toBeLessThan(2_000_000);
    expect(importEstimate('fbx', bytesReader(packed)).bytes).toBeGreaterThan(60e6);
    expect(fbxImportSize(bytesReader(new Uint8Array(100)))).toBeNull();
  });

  it('knows a motion without a figure', () => {
    expect(fbxIsMotion(fbxFigure(HUMAN, ['Left', 'Right']).binary())).toBe(true);
    expect(fbxIsMotion(fbxFigure(HUMAN, ['Left', 'Right'], { mesh: true }).binary())).toBe(false);
    expect(fbxIsMotion(box().binary())).toBe(false);
    expect(fbxIsMotion(new Uint8Array(10))).toBe(false);
  });
});
