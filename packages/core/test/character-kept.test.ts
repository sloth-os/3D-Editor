import { describe, expect, it } from 'vitest';
import { decodeFloat32, readCharacterSpec, type MeshData, type SceneDoc, type Vec3 } from '../src';
import { characterParts } from '../src/character/parts';
import { specInOutfit } from '../src/character/spec';
import { boneOutfit, wardrobeMeshes } from '../src/character/wardrobe';
import { USUAL_OUTFIT, wornWith } from '../src/character/worn';
import { scene } from './character-fixture';
import { dressed, KID, NIGHT, part, seen, shows, wardrobe, WINTER } from './outfit-fixture';

/*
 * What was done to a figure by hand stays when its wardrobe, or something else about it, changes: on its garments, its
 * materials, its meshes and its bones.
 */

const TAIL = (outfit: string, side = 'L') =>
  `pose.bones["coat_front.1${outfit && `_${outfit}`}.${side}"].rotation_euler`;
type Run = ReturnType<typeof scene>['run'];
const sway = (run: Run, kid: string, path: string) =>
  run('anim.keyframes_insert_many', {
    ...{ target_type: 'object', target: kid, path, index: 0 },
    ...{ frames: [21, 30], values: [0, 0.4], interpolation: 'LINEAR' },
  });
/** The bones with keys of their own that are called after a garment. */
const keyed = (doc: SceneDoc, kid: string): string[] => [
  ...new Set(
    doc.listFCurves(kid).flatMap((c) => /^pose\.bones\["((?:coat|skirt)_[^"]+)"\]/.exec(c.path)?.[1] ?? []),
  ),
];
const bones = (doc: SceneDoc, kid: string): string[] =>
  doc.getArmature(doc.getObject(kid)!.data!)!.bones.map((b) => b.name);
const mesh = (doc: SceneDoc, kid: string, name: string): MeshData =>
  doc.getMeshCopy(part(doc, kid, name).data!)!;
const cloth = (doc: SceneDoc, kid: string, name: string) =>
  doc.getMaterial(part(doc, kid, name).material_slots[0]!)!;
const at = (m: MeshData, v: number): Vec3 => [0, 1, 2].map((k) => m.positions[v * 3 + k]) as Vec3;
/** The vertex farthest to the front: the tip of the nose. */
const foremost = (m: MeshData): number => {
  let best = 0;
  for (let v = 1; v * 3 < m.positions.length; v++)
    if (m.positions[v * 3 + 1] < m.positions[best * 3 + 1]) best = v;
  return best;
};
const sculptNose = (doc: SceneDoc, run: Run, kid: string): { by: number } => {
  const before = mesh(doc, kid, 'Head');
  const tip = foremost(before);
  run('sculpt.brush_stroke', {
    ...{ object: 'Mila.Head', brush: 'GRAB', points: [at(before, tip)] },
    ...{ radius: 0.06, strength: 1, grab_delta: [0, -0.03, 0.01] },
  });
  const now = mesh(doc, kid, 'Head');
  return { by: Math.hypot(...at(now, tip).map((x, k) => x - at(before, tip)[k])) };
};

describe('a garment somebody has worked on', () => {
  it('stays what it is when its outfit is called something else', () => {
    const { doc, run, kid } = wardrobe();
    const coat = part(doc, kid, 'Coat (winter)');
    const red = coat.material_slots[0]!;
    run('material.update', { material: red, roughness: 0.11 });
    run('object.modifier_add', { object: coat.id, type: 'SOLIDIFY' });
    run('mesh.primitive_cube_add', { name: 'Brooch', size: 0.04 });
    run('object.parent_to', { objects: ['Brooch'], parent: coat.id });
    sway(run, kid, TAIL('winter'));
    let was = 'winter';
    // ('front' is also a word in the names of its bones)
    for (const name of ['front', 'snow']) {
      run('character.outfit', { character: 'Mila', name: was, rename: name });
      const now = part(doc, kid, `Coat (${name})`);
      expect(now).toMatchObject({ id: coat.id, name: `Mila.Coat (${name})`, data: coat.data });
      expect(now.modifiers.map((m) => m.type)).toEqual(['ARMATURE', 'SOLIDIFY']);
      expect(now.material_slots[0]).toBe(red);
      expect(doc.findObjectByName('Brooch')!.parent).toBe(coat.id);
      expect(keyed(doc, kid)).toEqual([`coat_front.1_${name}.L`]);
      expect(bones(doc, kid)).toContain(`coat_front.1_${name}.L`);
      was = name;
    }
    expect(doc.getMaterial(red)!.roughness).toBeCloseTo(0.11);
  });

  it('keeps its own colour and name when the outfit before it is taken away', () => {
    const { doc, run, kid } = dressed({ storm: WINTER, sunday: { words: 'a blue coat and boots' } });
    const blue = part(doc, kid, 'Coat (sunday)').material_slots[0]!;
    expect(doc.getMaterial(blue)!.name).toBe('Mila Coat (sunday)');
    run('material.update', { material: blue, roughness: 0.22, base_color: [0.3, 0.3, 0.9, 1] });
    run('character.outfit', { character: 'Mila', name: 'storm', remove: true });
    expect(cloth(doc, kid, 'Coat (sunday)')).toMatchObject({ id: blue, name: 'Mila Coat', roughness: 0.22 });
    expect(cloth(doc, kid, 'Coat (sunday)').base_color[2]).toBeCloseTo(0.9);
  });

  it('is seen with what hangs on it where it is worn, and nowhere else', () => {
    const { doc, run } = wardrobe();
    run('mesh.primitive_cube_add', { name: 'Brooch', size: 0.04 });
    run('object.parent_to', { objects: ['Brooch'], parent: 'Mila.Coat (winter)' });
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    const where = (): boolean[] => ['A', 'B', null].map((name) => shows(doc, 'Brooch', name));
    expect(where()).toEqual([false, true, false]);
    // (also where the shot has a word of its own for something else)
    run('mesh.primitive_cube_add', { name: 'Crate', location: [3, 0, 0] });
    run('film.shot', { shot: 'A', hide: ['Crate'] });
    expect(where()).toEqual([false, true, false]);
    run('character.outfit', { character: 'Mila', name: 'winter', show: true });
    expect(where()).toEqual([false, true, true]);
  });

  it('stays hidden when somebody has hidden it, whatever else changes', () => {
    const { doc, run, kid } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    run('film.shot', { shot: 'B', hide: ['Mila.Beanie (winter)'] });
    doc.updateObject(part(doc, kid, 'Sneakers').id, { hide_render: true, hide_viewport: true });
    run('character.outfit', { character: 'Mila', name: 'party', words: 'a red dress' });
    run('character.outfit', { character: 'Mila', name: 'winter', rename: 'snow' });
    run('character.outfit', { character: 'Mila', name: 'night', remove: true });
    run('character.update', { character: 'Mila', height: 1.3 });
    expect(seen(doc, kid, 'A')).not.toContain('Sneakers');
    expect(seen(doc, kid, 'A')).toContain('T-shirt');
    expect(seen(doc, kid, 'B')).not.toContain('Beanie (snow)');
    expect(seen(doc, kid, 'C')).toContain('Beanie (snow)');
  });

  it('is hers alone: a copy of her gets other clothes and skin, and she keeps hers', () => {
    const { doc, run, kid } = dressed({ storm: WINTER });
    const looks = (): string =>
      JSON.stringify(
        [...characterParts(doc, kid).keys()].map((n) => [n, cloth(doc, kid, n), part(doc, kid, n).data]),
      );
    const was = looks();
    const head = doc.meshBytes(part(doc, kid, 'Head').data!);
    run('object.select', { objects: ['Mila'] });
    run('object.duplicate', {});
    const copy = doc.listObjects().find((o) => o.type === 'ARMATURE' && o.id !== kid)!;
    run('character.update', { character: copy.id, skin: '#5a3a26', clothes: [{ item: 'dress' }] });
    run('character.outfit', { character: copy.id, name: 'storm', words: 'a green coat and boots' });
    expect(looks()).toBe(was);
    expect(doc.meshBytes(part(doc, kid, 'Head').data!)).toEqual(head);
    expect(cloth(doc, copy.id, 'Coat (storm)').base_color).not.toEqual(
      cloth(doc, kid, 'Coat (storm)').base_color,
    );
  });

  it('lies with the person, in whichever collection they are', () => {
    const { doc, run, kid } = dressed({});
    const cast = doc.addCollection({ name: 'Cast' });
    for (const id of [kid, ...characterParts(doc, kid).values()]) doc.updateObject(id, { collection: cast });
    run('character.outfit', { character: 'Mila', name: 'night', words: 'striped pyjamas' });
    expect(
      new Set([...characterParts(doc, kid).values()].map((id) => doc.getObject(id)!.collection)),
    ).toEqual(new Set([cast]));
  });
});

describe('the keys of a coat by hand', () => {
  it('go along when the usual clothes lose the coat that an outfit has too', () => {
    const coat = { clothes: [{ item: 'tshirt' }, { item: 'trousers' }, { item: 'coat', color: '#203050' }] };
    const { doc, run, kid } = dressed({ snow: { words: 'a beanie' } }, { kind: 'child', ...coat });
    sway(run, kid, TAIL(''));
    expect(keyed(doc, kid)).toEqual(['coat_front.1.L']);
    run('character.update', { character: 'Mila', clothes: [{ item: 'tshirt' }, { item: 'trousers' }] });
    expect(keyed(doc, kid)).toEqual(['coat_front.1_snow.L']);
    expect(bones(doc, kid)).not.toContain('coat_front.1.L');
    // and back again, when they get one of the same make
    run('character.update', { character: 'Mila', ...coat });
    expect(keyed(doc, kid).every((b) => bones(doc, kid).includes(b))).toBe(true);
  });

  it('are on both coats when one of two that are the same gets another cut', () => {
    const coat = { clothes: [{ item: 'tshirt' }, { item: 'trousers' }, { item: 'coat', color: '#203050' }] };
    const { doc, run, kid } = dressed({ snow: { words: 'a beanie' } }, { kind: 'child', ...coat });
    sway(run, kid, TAIL(''));
    run('character.outfit', { character: 'Mila', name: 'snow', words: 'a raincoat and a beanie' });
    expect(keyed(doc, kid)).toContain('coat_front.1.L');
    expect(keyed(doc, kid).every((b) => bones(doc, kid).includes(b))).toBe(true);
  });
});

describe('a coat over a dress', () => {
  const twice = (names: string[]): string[] => names.filter((n, i) => names.indexOf(n) !== i);
  const OVER = { clothes: [{ item: 'dress' }, { item: 'coat' }] };

  it('swings with it as one, down to the longer hem', () => {
    const { doc, kid } = dressed({ out: OVER });
    expect(twice(bones(doc, kid))).toEqual([]);
    const usual = dressed({}, { ...KID, clothes: [{ item: 'dress' }] });
    const low = (s: { doc: SceneDoc; kid: string }, bone: string): number =>
      s.doc.getArmature(s.doc.getObject(s.kid)!.data!)!.bones.find((b) => b.name === bone)!.tail[2];
    expect(low({ doc, kid }, 'coat_back.2_out.L')).toBeCloseTo(low(usual, 'coat_back.2.L'));
  });

  it('keeps its keys under another name of the outfit, and where its bones were there twice', () => {
    const { doc, run, kid } = dressed({ out: OVER });
    sway(run, kid, TAIL('out'));
    run('character.outfit', { character: 'Mila', name: 'out', rename: 'church' });
    expect(keyed(doc, kid)).toEqual(['coat_front.1_church.L']);

    // (so had it been stored before they swung as one)
    const armature = doc.getObject(kid)!.data!;
    const all = doc.getArmature(armature)!.bones;
    doc.updateArmature(armature, { bones: [...all, ...all.filter((b) => b.name.startsWith('coat_'))] });
    run('character.outfit', { character: 'Mila', name: 'church', rename: 'sunday' });
    expect(twice(bones(doc, kid))).toEqual([]);
    expect(keyed(doc, kid)).toEqual(['coat_front.1_sunday.L']);
  });
});

describe('the clothes of an outfit', () => {
  const green = { clothes: [{ item: 'tshirt' }, { item: 'coat', color: '#208020' }] };
  /** The bones a garment hangs on that swing with it, by whose they are: '' for those of the usual clothes. */
  const hangsOn = (doc: SceneDoc, kid: string, name: string): string[] => {
    const there = new Set(bones(doc, kid));
    const mine = doc.vertexGroupNames(part(doc, kid, name).data!).filter((b) => /^coat_/.test(b));
    expect(mine.length).toBeGreaterThan(3);
    expect(mine.filter((b) => !there.has(b))).toEqual([]);
    return [...new Set(mine.map(boneOutfit))];
  };

  it('hang on their own bones when the usual ones get others of that kind', () => {
    const { doc, run, kid } = dressed({ snow: { words: 'a beanie' } }, { kind: 'child', ...green });
    const { data } = part(doc, kid, 'Coat');
    run('character.update', { character: 'Mila', clothes: [{ item: 'tshirt' }, { item: 'raincoat' }] });
    // (the same mesh, now of the outfit alone)
    expect(part(doc, kid, 'Coat (snow)').data).toBe(data);
    expect(hangsOn(doc, kid, 'Coat (snow)')).toEqual(['_snow']);
    expect(hangsOn(doc, kid, 'Raincoat')).toEqual(['']);
  });

  it('hang on the bones they have in common with the usual ones when these come to have some', () => {
    const { doc, run, kid } = dressed(
      { snow: { words: 'a red coat' }, party: { words: 'a red coat and a beanie' } },
      { kind: 'child', clothes: [{ item: 'tshirt' }] },
    );
    for (const name of ['snow', 'party']) expect(hangsOn(doc, kid, `Coat (${name})`)).toEqual([`_${name}`]);
    run('character.update', { character: 'Mila', ...green });
    for (const name of ['Coat', 'Coat (snow)', 'Coat (party)'].filter((n) => characterParts(doc, kid).has(n)))
      expect(hangsOn(doc, kid, name)).toEqual(['']);
  });
});

describe('a coat two outfits share', () => {
  it('is in each of its own colour once they differ', () => {
    const coat = { item: 'coat', color: '#203050' };
    const { doc, run, kid } = dressed(
      { slippers: { clothes: [coat, { item: 'trousers' }] } },
      { ...KID, clothes: [coat, { item: 'trousers' }, { item: 'boots' }] },
    );
    const blue = cloth(doc, kid, 'Coat').base_color;
    run('material.update', { material: part(doc, kid, 'Coat').material_slots[0]!, roughness: 0.11 });
    run('character.update', {
      character: 'Mila',
      clothes: [{ ...coat, color: '#c8322d' }, { item: 'trousers' }, { item: 'boots' }],
    });
    expect(cloth(doc, kid, 'Coat').base_color).not.toEqual(blue);
    expect(cloth(doc, kid, 'Coat (slippers)')).toMatchObject({ base_color: blue, roughness: 0.11 });
  });
});

describe('the body two outfits share', () => {
  /** What is not as it would be if somebody had no other outfit than this one: a part, and by how much. */
  const otherwise = (doc: SceneDoc, kid: string, outfit: string): string[] => {
    const spec = readCharacterSpec(doc.getObject(kid)!.custom_props)!;
    const on = new Map(
      [...characterParts(doc, kid)].flatMap(([name, id]): [string, MeshData][] => {
        const o = doc.getObject(id)!;
        const worn = wornWith(o.custom_props)?.includes(outfit) ?? true;
        return worn ? [[name.replace(/ \(.*$/, ''), doc.getMesh(o.data!)!]] : [];
      }),
    );
    const made = wardrobeMeshes(specInOutfit(spec, outfit)).parts;
    expect([...on.keys()].sort()).toEqual(made.map((p) => p.name).sort());
    return made.flatMap(({ name, mesh: { positions } }) => {
      const is = on.get(name)!.positions;
      if (is.length !== positions.length) return `${name}: ${is.length / 3} for ${positions.length / 3}`;
      const by = Math.max(...is.map((x, i) => Math.abs(x - positions[i])));
      return by > 1e-5 ? `${name}: ${by} m` : [];
    });
  };
  const all = (doc: SceneDoc, kid: string) =>
    [USUAL_OUTFIT, 'hat', 'night'].map((outfit) => otherwise(doc, kid, outfit));

  it('is that of each when one of them gets clothes that cover it, and when it is the same again', () => {
    const bare = { kind: 'child', clothes: [] };
    const { doc, run, kid } = dressed({ hat: { clothes: [{ item: 'hat' }] }, night: NIGHT }, bare);
    const body = () => mesh(doc, kid, 'Body').positions;
    expect(all(doc, kid)).toEqual([[], [], []]);
    const clothes = [{ item: 'tshirt' }, { item: 'skirt' }];
    const whole = body().length;
    run('character.update', { character: 'Mila', clothes });
    expect(body().length).toBeLessThan(whole);
    expect(all(doc, kid)).toEqual([[], [], []]);
    run('character.update', { character: 'Mila', clothes: [] });
    expect(all(doc, kid)).toEqual([[], [], []]);

    // what was done to it by hand is on the body of both then
    const [belly] = [foremost({ ...mesh(doc, kid, 'Body') })];
    run('sculpt.brush_stroke', {
      ...{ object: 'Mila.Body', brush: 'GRAB', points: [at(mesh(doc, kid, 'Body'), belly)] },
      ...{ radius: 0.05, strength: 1, grab_delta: [0, -0.02, 0] },
    });
    const sculpted = body();
    run('character.update', { character: 'Mila', clothes });
    expect(mesh(doc, kid, 'Body (hat)').positions).toEqual(sculpted);
    expect(otherwise(doc, kid, 'night')).toEqual([]);
  });
});

describe('a mesh somebody has worked on', () => {
  it('stays as it is when something else of the wardrobe is made', () => {
    const { doc, run, kid, reports } = dressed({});
    expect(sculptNose(doc, run, kid).by).toBeCloseTo(Math.hypot(0.03, 0.01), 3);
    run('paint.vertex_color_set', { object: 'Mila.T-shirt', color: [0.2, 0.9, 0.3, 1] });
    run('object.vertex_group_smooth', { object: 'Mila.Shorts' });
    const kept = () =>
      ['Head', 'T-shirt', 'Shorts'].map((n) => {
        const { data } = part(doc, kid, n);
        return [doc.meshBytes(data!), doc.getVertexGroups(data!), doc.getShapeKeys(data!)];
      });
    const was = kept();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'striped pyjamas' });
    run('character.update', { character: 'Mila', hair: { style: 'braids', color: '#201008' } });
    run('character.outfit', { character: 'Mila', name: 'striped pyjamas', remove: true });
    // (compared one by one: a whole mesh that differs fills a book)
    for (const [i, now] of kept().entries())
      for (const [k, x] of now.entries()) expect(JSON.stringify(x) === JSON.stringify(was[i][k])).toBe(true);
    expect(reports).toEqual([]);
  });

  it('keeps the work on it when it is made another way', () => {
    const { doc, run, kid } = dressed({});
    const plain = dressed({});
    const { by } = sculptNose(doc, run, kid);
    run('paint.vertex_color_set', { object: 'Mila.Shorts', color: [0.2, 0.9, 0.3, 1] });
    /** How far the nose stands out from where it is on her sister, whom nobody touched. */
    const longer = (): number => {
      const [mine, hers] = [mesh(doc, kid, 'Head'), mesh(plain.doc, plain.kid, 'Head')];
      expect(mine.faces).toEqual(hers.faces);
      const tip = foremost(mine);
      return Math.hypot(...at(mine, tip).map((x, k) => x - at(hers, tip)[k]));
    };
    for (const change of [
      { skin: '#8d5a3c' },
      { face: { nose: 'long', nose_size: 0.6 } },
      { height: 1.35 },
      { build: { weight: 0.7 } },
      { height: 1.15, build: { weight: 0.2 } },
    ]) {
      for (const s of [{ run }, plain]) s.run('character.update', { character: 'Mila', ...change });
      expect(longer()).toBeGreaterThan(by * 0.6);
      expect(longer()).toBeLessThan(by * 1.2);
      const { colors, positions } = mesh(doc, kid, 'Shorts');
      expect(colors).toHaveLength((positions.length / 3) * 4);
      expect(colors!.slice(0, 4).map((x) => Math.round(x * 100) / 100)).toEqual([0.2, 0.9, 0.3, 1]);
    }
  });

  it('is made anew with a word when it was another mesh altogether', () => {
    const { doc, run, kid } = dressed({});
    const { data } = part(doc, kid, 'Shorts');
    doc.setVertexGroups(data!, []);
    doc.setMesh(data!, {
      ...doc.getMeshCopy(data!)!,
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      faces: [[0, 1, 2]],
      faceMaterials: [0],
      faceSmooth: [true],
      uvs: null,
      colors: null,
      edgeAttrs: {},
    });
    const { warnings } = run('character.update', { character: 'Mila', height: 1.35 });
    expect(warnings).toEqual([
      expect.stringMatching(/^'Mila.Shorts' was not as it had been made, and its mesh/),
    ]);
    expect(mesh(doc, kid, 'Shorts').faces.length).toBeGreaterThan(100);
  });

  it('keeps an expression that was added, and lets the others move a sculpted face by as much as before', () => {
    const { doc, run, kid } = dressed({});
    const { data } = part(doc, kid, 'Head');
    const shifts = (name: string): number[] => {
      const base = doc.getMesh(data!)!.positions;
      const key = doc.getShapeKeys(data!).find((k) => k.name === name)!;
      return [...decodeFloat32(key.data)].map((x, i) => x - base[i]);
    };
    const smile = doc.getShapeKeys(data!)[0].name;
    const before = shifts(smile);
    sculptNose(doc, run, kid);
    for (const [i, x] of shifts(smile).entries()) expect(Math.abs(x - before[i])).toBeLessThan(1e-6);

    run('object.shape_key_add', { object: 'Mila.Head', name: 'Snarl' });
    expect(doc.getShapeKeys(data!).map((k) => k.name)).toContain('Snarl');
    run('character.update', { character: 'Mila', face: { nose_size: 0.5 } });
    run('character.outfit', { character: 'Mila', name: 'night', words: 'striped pyjamas' });
    expect(doc.getShapeKeys(data!).map((k) => k.name)).toContain('Snarl');
  });
});

describe('the outfits of somebody who is changed otherwise', () => {
  const worn = (doc: SceneDoc, kid: string) =>
    Object.keys(readCharacterSpec(doc.getObject(kid)!.custom_props)!.outfits ?? {});

  it('stay when they are dressed anew or given one more, and go by their names', () => {
    const { doc, run, kid } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    run('character.dress', { actor: 'Mila', clothes: [{ item: 'dress' }], hair: { style: 'braids' } });
    expect(worn(doc, kid)).toEqual(['night', 'winter']);
    expect(seen(doc, kid, 'B')).toContain('Coat (winter)');
    run('character.update', { character: 'Mila', outfits: { party: { clothes: [{ item: 'dress' }] } } });
    expect(worn(doc, kid)).toEqual(['night', 'winter', 'party']);

    const r = run('character.update', { character: 'Mila', outfits: { winter: null }, height: 1.3 });
    expect(worn(doc, kid)).toEqual(['night', 'party']);
    expect(r.height_m).toBeCloseTo(1.3);
    expect(doc.getFilm().scenes['2'].wears ?? {}).toEqual({});
    expect(() => run('character.update', { character: 'Mila', outfits: { winter: null } })).toThrow(
      /'Mila' has no outfit 'winter'; it has night, party/,
    );
  });

  it('are asked for when a scene says one that is not there', () => {
    const { doc, run, kid } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    const missing = () =>
      run('film.check', {}).findings.filter((f: { code: string }) => f.code === 'costume_missing');
    expect(missing()).toEqual([]);
    // (one takes the outfit away while another dresses a scene in it)
    const { scenes } = doc.getFilm();
    doc.updateFilm({ scenes: { ...scenes, '2': { ...scenes['2'], wears: { [kid]: 'gone' } } } });
    const [f] = missing();
    expect(f).toMatchObject({ severity: 'warning', shot: expect.any(String) });
    expect(f.message).toBe("Mila has no outfit 'gone' to wear in scene 2, and is seen in the usual clothes");
    run(f.call.operator, f.call.params);
    expect(missing()).toEqual([]);
  });
});
