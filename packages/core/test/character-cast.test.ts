import { describe, expect, it, vi } from 'vitest';
import { characterMeshes, type CharacterMeshes, type CharacterPart } from '../src/character/build';
import { characterBlueprint } from '../src/character/blueprint';
import { CHARACTER_COSTS } from '../src/character/costs';
import { FACE_KEYS } from '../src/character/face-keys';
import { faceMesh } from '../src/character/face';
import { CHARACTER_PRESETS } from '../src/character/presets';
import { Scalp } from '../src/character/hair-lock';
import { randomCharacterSpec } from '../src/character/random';
import { bodyShape } from '../src/character/shape';
import {
  BEARDS,
  CLOTHES_ITEMS,
  CLOTHES_SLOT,
  HAIR_STYLES,
  characterSpecSchema,
  checkCharacterSpec,
  resolveCharacter,
  type CharacterSpec,
} from '../src/character/spec';
import { SPECIES, SPECIES_FORMS, type Species } from '../src/character/species';
import { splitAlong, surfaceOf } from '../src/character/surface';
import { decodeFloat32 } from '../src/mesh/shape-keys';
import { FrameState } from '../src/eval/frame-state';
import { SceneEvaluator } from '../src/eval/evaluate';
import { followProblem, scene } from './character-fixture';

/*
 * The cast of a film: hair and beards of every cut, everything there is to wear, creatures, and people
 * left to chance. Each is whole and bound, goes with the others, and swings the same whatever frame
 * is asked for first.
 */

vi.setConfig({ testTimeout: 120_000 });

const build = (spec: CharacterSpec): CharacterMeshes =>
  characterMeshes(resolveCharacter({ detail: 0, ...spec }));
const part = (m: CharacterMeshes, name: string): CharacterPart => m.parts.find((p) => p.name === name)!;
const height = (p: CharacterPart, way: 1 | -1): number => {
  let z = -Infinity;
  for (let i = 2; i < p.mesh.positions.length; i += 3) z = Math.max(z, way * p.mesh.positions[i]);
  return way * z;
};

/** Every vertex finite and held by one to four bones there are, their weights adding up to one. */
function expectBound(m: CharacterMeshes): void {
  const bones = new Set([...m.shape.skeleton.bones, ...m.shape.skeleton.extra].map((b) => b.name));
  for (const p of m.parts) {
    const n = p.mesh.positions.length / 3;
    expect(n, p.name).toBeGreaterThan(20);
    expect(p.mesh.positions.every(Number.isFinite), p.name).toBe(true);
    const total = new Float64Array(n);
    const count = new Uint8Array(n);
    for (const g of p.groups) {
      expect(bones.has(g.name), `${p.name} follows ${g.name}`).toBe(true);
      decodeFloat32(g.weights).forEach((w, v) => {
        total[v] += w;
        if (w > 0) count[v]++;
      });
    }
    expect(
      total.every((w) => Math.abs(w - 1) < 1e-3),
      `${p.name}: weights`,
    ).toBe(true);
    expect(
      count.every((c) => c > 0 && c <= 4),
      `${p.name}: bones a vertex`,
    ).toBe(true);
  }
}

describe('hair', () => {
  it.each(HAIR_STYLES.map((s) => [s]))('%s is whole and bound', (style) => {
    const m = build({ hair: { style, length: 1, volume: 1 }, clothes: [] });
    expectBound(m);
    expect(m.parts.some((p) => p.name === 'Hair')).toBe(style !== 'none');
    if (style === 'none') return;
    // nothing hangs before the eyes
    const { eye, eyeR } = m.shape.skeleton.face;
    const { positions: q } = part(m, 'Hair').mesh;
    let before = 0;
    for (let i = 0; i < q.length; i += 3)
      if (q[i + 1] < eye.L[1] && Math.hypot(Math.abs(q[i]) - eye.L[0], q[i + 2] - eye.L[2]) < 0.55 * eyeR)
        before++;
    expect(before).toBe(0);
  });

  it('grows longer with its dial, and is pressed under a hat', () => {
    const low = (length: number) => height(part(build({ hair: { style: 'bob', length } }), 'Hair'), -1);
    expect(low(1)).toBeLessThan(low(-1) - 0.02);
    const bare = build({ hair: { style: 'afro' }, clothes: [] });
    const under = build({ hair: { style: 'afro' }, clothes: [{ item: 'beanie' }] });
    expect(height(part(under, 'Hair'), 1)).toBeLessThan(height(part(under, 'Beanie'), 1));
    expect(height(part(bare, 'Hair'), 1)).toBeGreaterThan(height(part(under, 'Hair'), 1) + 0.03);
  });

  it.each(BEARDS.map((b) => [b]))('a beard (%s) moves with the mouth', (beard) => {
    const m = build({ kind: 'man', hair: { beard }, clothes: [] });
    expectBound(m);
    const locks = m.face.beard;
    expect(!!locks).toBe(beard !== 'none' && beard !== 'stubble');
    if (!locks) return;
    const smile = part(m, 'Head').keys!.get('mouthSmileLeft')!;
    let most = 0;
    for (let i = locks.first * 3; i < (locks.first + locks.holds.length) * 3; i++)
      most = Math.max(most, Math.abs(smile[i]));
    expect(most).toBeGreaterThan(0.002);
  });
});

describe('clothes', () => {
  const WEARERS: CharacterSpec[] = [{ kind: 'man' }, { kind: 'child' }, { species: 'bear' }];
  const bare = WEARERS.map((who) => ({ who, parts: build({ ...who, clothes: [] }).parts.length }));

  it.each(CLOTHES_ITEMS.map((item, i) => [item, bare[i % bare.length]] as const))(
    '%s fits a body and is bound to it',
    (item, { who, parts }) => {
      const m = build({ ...who, clothes: [{ item }] });
      expectBound(m);
      // gloves are hands of another material
      if (CLOTHES_SLOT[item] === 'hands') expect(m.materials.some((x) => x.key === 'gloves')).toBe(true);
      else expect(m.parts.length).toBe(parts + 1);
    },
  );

  it('lie over each other in their order, whatever the order they are named in', () => {
    const items = ['coat', 'shirt', 'scarf', 'trousers', 'boots', 'hat'] as const;
    const a = resolveCharacter({ clothes: items.map((item) => ({ item })) });
    const b = resolveCharacter({ clothes: [...items].reverse().map((item) => ({ item })) });
    expect(a.clothes).toEqual(b.clothes);
    expect(a.clothes.findIndex((c) => c.item === 'coat')).toBeGreaterThan(
      a.clothes.findIndex((c) => c.item === 'shirt'),
    );
  });

  it.each([['cap'], ['hat'], ['sou_wester']] as const)('no hair comes through a %s', (item) => {
    const m = build({ hair: { style: 'tousled', volume: 1 }, clothes: [{ item }] });
    const { H, chin } = m.shape.skeleton.face;
    const scalp = new Scalp(m.shape);
    const rooms = (name: string, from: number) => {
      const { positions: q } = part(m, name).mesh;
      const out: number[] = [];
      for (let i = 0; i < q.length; i += 3)
        if (q[i + 2] > chin + from * H) out.push(scalp.over([q[i], q[i + 1], q[i + 2]]) / H);
      return out;
    };
    // over its edge all round every lock lies closer to the head than any part of the hat, bands included
    const hat = rooms(m.parts.at(-1)!.name, 0.84);
    expect(hat.length).toBeGreaterThan(50);
    expect(Math.min(...hat)).toBeGreaterThan(Math.max(...rooms('Hair', 0.84)) + 0.003);
  });

  it.each([['stripes'], ['checks'], ['dots']] as const)('%s are a second material', (pattern) => {
    const plain = part(build({ clothes: [{ item: 'dress' }] }), 'Dress');
    const drawn = part(build({ clothes: [{ item: 'dress', pattern }] }), 'Dress');
    expect(drawn.materials).toContain('dress_pattern');
    expect(plain.materials).not.toContain('dress_pattern');
    const second = drawn.materials.indexOf('dress_pattern');
    const share = drawn.mesh.faceMaterials.filter((x) => x === second).length / drawn.mesh.faces.length;
    expect(share).toBeGreaterThan(0.1);
    expect(share).toBeLessThan(0.9);
  });

  it('are cut without faces lying double', () => {
    // three of its corners lie on the line
    const s = surfaceOf([0, 0, 0, 1, 0, 0, 1, 1, 0, 0.5, 1.4, 0, 0, 1, 0], [[0, 1, 2, 3, 4]]);
    const value = [0, 1, 0, -1, 0];
    const cut = splitAlong(
      s,
      (p) =>
        value[[0, 1, 2, 3, 4].find((v) => s.positions[v * 3] === p[0] && s.positions[v * 3 + 1] === p[1])!],
    );
    expect(cut.positive.map((i) => s.faces[i])).toEqual([[0, 1, 2]]);
    expect(cut.negative.map((i) => s.faces[i])).toEqual([[0, 2, 3, 4]]);
  });
});

describe('creatures', () => {
  const CREATURES = SPECIES.filter((s) => s !== 'person') as Exclude<Species, 'person'>[];

  it.each(CREATURES.map((s) => [s]))('a %s is whole at every detail and has a face that moves', (species) => {
    const m = build({ species });
    expectBound(m);
    const keys = part(m, 'Head').keys!;
    for (const k of FACE_KEYS)
      expect(
        keys.get(k)!.some((x) => Math.abs(x) > 1e-3),
        `${species} ${k}`,
      ).toBe(true);
    // the largest eyes, closest together, still have an opening each beside the widest mouth
    const eyes = { size: 1, spacing: -1 };
    for (const detail of [0, 1, 2] as const) {
      const shape = bodyShape(resolveCharacter({ species, detail, eyes, face: { mouth: 1, lips: 1 } }));
      const { lids } = faceMesh(shape, 0.03 * shape.skeleton.face.H);
      expect(Math.min(lids.L.length, lids.R.length)).toBeGreaterThan(0);
    }
  });

  it.each(CREATURES.map((s) => [s]))(
    'a %s keeps the bones of the desk and leaves room for its ears',
    (species) => {
      const spec: CharacterSpec = { species };
      const bp = characterBlueprint(bodyShape(resolveCharacter(spec)));
      const person = characterBlueprint(bodyShape(resolveCharacter({})));
      expect(bp.bones.slice(0, 22).map((b) => b.name)).toEqual(person.bones.slice(0, 22).map((b) => b.name));
      const { ear, height: h } = SPECIES_FORMS[species];
      expect(bp.height).toBe(h);
      if (ear && ear.kind !== 'hanging') expect(bp.head.top[2]).toBeGreaterThan(h + 0.01);
      else expect(bp.head.top[2]).toBe(h);
    },
  );

  it('take a coat of other colours and keep the rest of the species', () => {
    const d = resolveCharacter({ species: 'fox', skin: '#EEF1F4', coat: { dark: '#8b98a6' } });
    expect(d.skin).toBe('#eef1f4');
    expect(d.coat).toEqual({ ...d.coat, dark: '#8b98a6', second: SPECIES_FORMS.fox.coat.second });
    expect(d.clothes).toEqual([]);
    expect(d.hair.style).toBe('none');
  });
});

describe('people left to chance', () => {
  it('are the same for a seed and different for others', () => {
    expect(randomCharacterSpec(7)).toEqual(randomCharacterSpec(7));
    const looks = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      const spec = randomCharacterSpec(seed);
      const { seed: _own, ...look } = spec;
      looks.add(JSON.stringify(look));
      characterSpecSchema.parse(spec);
      checkCharacterSpec(spec);
    }
    expect(looks.size).toBe(200);
  });

  it('are of the kind asked for, and come in all of them', () => {
    const kinds = new Set<string | undefined>();
    for (let seed = 0; seed < 60; seed++) {
      expect(randomCharacterSpec(seed, 'elder').kind).toBe('elder');
      const child = randomCharacterSpec(seed, 'child');
      expect(child.hair?.beard).toBe('none');
      expect(child.height).toBeLessThan(1.45);
      kinds.add(randomCharacterSpec(seed).kind);
    }
    expect([...kinds].sort()).toEqual(['child', 'elder', 'man', 'toddler', 'woman']);
  });

  it('are made in one undo step and can be made again from the answer', () => {
    const { doc, run, undo } = scene();
    const steps = undo();
    const r = run('character.random', { seed: 5, detail: 0, location: [0, 0, 0] });
    expect(steps.undoStack).toHaveLength(1);
    steps.undo();
    expect(doc.listObjects()).toHaveLength(0);
    steps.redo();
    const again = run('character.create', { ...r.spec, location: [1, 0, 0] });
    const mesh = (parts: { part: string; id: string }[]) =>
      parts.map((p) => JSON.stringify(doc.getMesh(doc.getObject(p.id)!.data!)?.positions.slice(0, 300)));
    expect(mesh(again.parts)).toEqual(mesh(r.parts));
  });
});

describe('what swings', () => {
  it('is listed for the follow-through and there are bones for it', () => {
    const { doc, create } = scene();
    for (const p of [
      { preset: 'mira' },
      { species: 'fox', clothes: [{ item: 'cape' }] },
      { hair: { style: 'braids', beard: 'long' }, clothes: [{ item: 'coat' }, { item: 'scarf' }] },
      { hair: { style: 'short' }, clothes: [] },
    ]) {
      const c = create(p);
      expect(followProblem(doc, c.character)).toBeNull();
    }
  });

  it('swings the same asked for alone as played up to', () => {
    const { doc, run, create } = scene();
    const c = create({ species: 'fox', clothes: [{ item: 'scarf' }] });
    run('desk.actor_move', { actor: c.character, points: [[2, 0, 0]], frame_start: 1 });
    const r = run('anim.follow_through', { object: c.character });
    expect(r.chains.map((x: { name: string }) => x.name)).toEqual(
      expect.arrayContaining(['tail_swing', 'ear_tip.L', 'scarf_front']),
    );
    const tail = part(build({ species: 'fox' }), 'Tail');
    expect(tail.bones).toContain('tail_swing.4');
    const cold = new FrameState(doc, 25).boneMatrix(c.character, 'tail_swing.4')!.matrix;
    const ev = new SceneEvaluator(doc);
    for (let f = 1; f <= 25; f++) ev.evaluate(f);
    expect(new FrameState(doc, 25).boneMatrix(c.character, 'tail_swing.4')!.matrix).toEqual(cold);
    // it moves against the body while that starts and stops
    const at = (f: number) => {
      const s = new FrameState(doc, f);
      const [a, b] = ['hips', 'tail_swing.4'].map((n) => s.boneMatrix(c.character, n)!.matrix);
      return Math.hypot(b[12] - a[12], b[13] - a[13], b[14] - a[14]);
    };
    const reach = [1, 6, 12, 18, 24, 30, 36].map(at);
    expect(Math.max(...reach) - Math.min(...reach)).toBeGreaterThan(0.005);
  });
});

describe('a creature on the desk', () => {
  it('takes the place of a mannequin, changes its species and keeps its object and its walk', () => {
    const { doc, run, reports } = scene();
    const actor = run('desk.actor_add', { kind: 'child', location: [0, 0, 0] });
    const id = actor.object ?? actor.actor ?? actor.id;
    run('desk.actor_move', { actor: id, points: [[0, -2, 0]], frame_start: 1 });
    const keys = doc.listFCurves(id).length;
    const c = run('character.dress', { actor: id, species: 'rabbit', detail: 0 });
    expect(c.character).toBe(id);
    expect(doc.listFCurves(id).length).toBeGreaterThanOrEqual(keys);
    const u = run('character.update', { character: id, species: 'cat', clothes: [{ item: 'sweater' }] });
    expect(u.character).toBe(id);
    expect(u.parts.map((p: { part: string }) => p.part)).toEqual(expect.arrayContaining(['Tail', 'Sweater']));
    const back = run('character.update', { character: id, species: 'person' });
    expect(back.parts.some((p: { part: string }) => p.part === 'Tail')).toBe(false);
    expect(followProblem(doc, id)).toBeNull();
    expect(reports.filter((r) => r.startsWith('error'))).toEqual([]);
  });

  it('feels, looks and speaks with the operators of people', () => {
    const { doc, run, create } = scene();
    const c = create({ preset: 'pip' });
    run('character.expression', { character: c.character, expression: 'joy', frame: 10 });
    run('character.lipsync', { character: c.character, text: 'A small mouse speaks up.', frame: 20 });
    run('character.look_at', { character: c.character, point: [2, -3, 1], from: 5 });
    const head = c.parts.find((p: { part: string }) => p.part === 'Head').id;
    const state = new SceneEvaluator(doc).evaluate(30);
    expect(state).toBeTruthy();
    expect(doc.getShapeKeys(doc.getObject(head)!.data!).length).toBeGreaterThan(FACE_KEYS.length);
  });
});

describe('what it costs', () => {
  it('is no less than what is made, whatever is worn', () => {
    const { doc, ctx } = scene();
    const estimate = (id: string, p: Record<string, unknown>) => CHARACTER_COSTS.estimates![id](ctx, p)!;
    const everything = [...new Map(CLOTHES_ITEMS.map((item) => [CLOTHES_SLOT[item], item])).values()];
    const specs: CharacterSpec[] = [
      { clothes: everything.map((item) => ({ item })), hair: { style: 'long', length: 1, beard: 'long' } },
      { height: 2, clothes: [{ item: 'raincoat', pattern: 'dots', pattern_size: 0.01, length: 1, fit: 1 }] },
      { preset: 'grandpa' } as CharacterSpec,
      { species: 'monster' },
      {},
    ];
    for (const spec of specs) {
      const { preset, ...own } = spec as CharacterSpec & { preset?: 'grandpa' };
      const m = build(preset ? CHARACTER_PRESETS[preset].spec : own);
      const cost = estimate('character.create', { ...spec, detail: 0 });
      expect(cost.faces).toBeGreaterThanOrEqual(m.faces);
      expect(cost.objects).toBeGreaterThanOrEqual(m.parts.length + 1);
    }
    expect(doc.listObjects()).toHaveLength(0);
  });

  it('counts the clothes an update keeps', () => {
    const { ctx, create } = scene();
    const c = create({ clothes: [{ item: 'dress', pattern: 'dots' }] });
    const cost = (p: Record<string, unknown>) =>
      CHARACTER_COSTS.estimates!['character.update'](ctx, p)!.faces;
    expect(cost({ character: c.character, skin: '#ffddcc' })).toBeGreaterThan(
      cost({ character: c.character, clothes: [{ item: 'dress' }] }) + 20_000,
    );
  });
});
