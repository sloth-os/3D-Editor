import { describe, expect, it, vi } from 'vitest';
import { characterMeshes, type CharacterMeshes, type CharacterPart } from '../src/character/build';
import { characterBlueprint } from '../src/character/blueprint';
import { TRIM, coveredBy, drawnIn, garmentOf, garmentSurface } from '../src/character/clothes';
import { headField } from '../src/character/face';
import { ShapeField, ellipsoidShape } from '../src/character/field';
import { graspOf } from '../src/character/grasp';
import { HAIR_CAP, hairSurface } from '../src/character/hair';
import { Scalp } from '../src/character/hair-lock';
import { LINE, lineHeight, upOf } from '../src/character/hair-styles';
import { HAND_SHAPE_NAMES, handRotations } from '../src/character/hand-shape';
import { CHARACTER_PRESETS, CHARACTER_PRESET_NAMES } from '../src/character/presets';
import { bodyField, bodyShape } from '../src/character/shape';
import {
  HAIR_STYLES,
  mergeCharacterSpec,
  resolveCharacter,
  type CharacterSpec,
  type HairStyle,
} from '../src/character/spec';
import { characterSkeleton } from '../src/character/skeleton';
import { WeightField, toRest } from '../src/character/weights';
import { surfaceOf } from '../src/character/surface';
import { SceneRaycaster } from '../src/generate/spatial';
import { surfaceNet } from '../src/generate/surface-nets';
import { createMesh } from '../src/mesh/types';

/*
 * What a film character is built from: surfaces cut from fields, closed where they must be, bound to
 * the bones by weights that add up, the same for the same spec, for every preset and at the ends of
 * every dial.
 */

vi.setConfig({ testTimeout: 60_000 });

const build = (spec: CharacterSpec): CharacterMeshes =>
  characterMeshes(resolveCharacter({ detail: 0, ...spec }));

/** Edges by how many faces use them. */
function edgeUse(faces: readonly (readonly number[])[]): { open: number; shared: number; more: number } {
  const use = new Map<string, number>();
  for (const f of faces)
    f.forEach((a, i) => {
      const b = f[(i + 1) % f.length];
      const k = a < b ? `${a}:${b}` : `${b}:${a}`;
      use.set(k, (use.get(k) ?? 0) + 1);
    });
  const n = [...use.values()];
  return {
    open: n.filter((x) => x === 1).length,
    shared: n.filter((x) => x === 2).length,
    more: n.filter((x) => x > 2).length,
  };
}

const TOPS = new Set(['T-shirt', 'Longsleeve', 'Tank Top']);
const BOTTOMS = new Set(['Trousers', 'Shorts']);

/** Pieces of a mesh that do not hang together. */
function pieces(p: CharacterPart): number {
  const root = Array.from({ length: p.mesh.positions.length / 3 }, (_, i) => i);
  const find = (a: number): number => {
    while (root[a] !== a) a = root[a] = root[root[a]];
    return a;
  };
  for (const f of p.mesh.faces) for (const v of f) root[find(v)] = find(f[0]);
  return new Set(root.map((_, i) => find(i))).size;
}

/** Sum of weights and number of groups by vertex. */
function sums(p: CharacterPart): { total: Float64Array; count: Uint8Array } {
  const n = p.mesh.positions.length / 3;
  const total = new Float64Array(n);
  const count = new Uint8Array(n);
  for (const g of p.groups) {
    const w = new Float32Array(g.weights.slice().buffer);
    expect(w).toHaveLength(n);
    for (let v = 0; v < n; v++) {
      total[v] += w[v];
      if (w[v] > 0) count[v]++;
    }
  }
  return { total, count };
}

function checkMeshes(m: CharacterMeshes, bones: ReadonlySet<string>): void {
  const h = m.shape.h;
  // ears and horns stand over the head
  const top = m.shape.design.species === 'person' ? 1.12 : 1.4;
  for (const p of m.parts) {
    const pos = p.mesh.positions;
    const n = pos.length / 3;
    expect(n, p.name).toBeGreaterThan(20);
    expect(pos.every(Number.isFinite), p.name).toBe(true);
    // nobody is wider than the arms reach, or lower than the ground by more than a sole's rounding
    for (let v = 0; v < n; v++) {
      if (Math.abs(pos[v * 3]) > 0.42 * h || pos[v * 3 + 2] < -0.004 * h || pos[v * 3 + 2] > top * h)
        throw new Error(`${p.name}: vertex ${v} at ${pos.slice(v * 3, v * 3 + 3).join(', ')}`);
    }
    expect(
      p.mesh.faces.every((f) => f.length >= 3 && new Set(f).size === f.length && f.every((v) => v < n)),
    ).toBe(true);
    expect(edgeUse(p.mesh.faces).more, `${p.name}: edges of more than two faces`).toBe(0);
    expect(Math.max(...p.mesh.faceMaterials), p.name).toBeLessThan(p.materials.length);
    for (const g of p.groups) expect(bones.has(g.name), `${p.name} follows ${g.name}`).toBe(true);
    const { total, count } = sums(p);
    for (let v = 0; v < n; v++)
      if (Math.abs(total[v] - 1) > 1e-3 || count[v] > 4)
        throw new Error(`${p.name}: vertex ${v} has ${count[v]} weights of ${total[v]} in all`);
  }
}

const boneNames = (m: CharacterMeshes): Set<string> =>
  new Set([...m.shape.skeleton.bones, ...m.shape.skeleton.extra].map((b) => b.name));

describe('surface nets', () => {
  it('make a closed surface of quads on the field', () => {
    const f = new ShapeField().add(ellipsoidShape([0, 0, 0], [0.5, 0.4, 0.6]), 0);
    f.add(ellipsoidShape([0.4, 0, 0.3], [0.3, 0.3, 0.3]), 0.1);
    const net = surfaceNet(f, { min: [-1, -1, -1], max: [1.2, 1, 1.2], cell: 0.09 });
    const use = edgeUse(net.quads);
    expect(use.open).toBe(0);
    expect(use.more).toBe(0);
    // one piece without holes: V − E + F = 2
    expect(net.positions.length / 3 - use.shared + net.quads.length).toBe(2);
    for (let v = 0; v < net.positions.length; v += 3)
      expect(Math.abs(f.value(net.positions[v], net.positions[v + 1], net.positions[v + 2]))).toBeLessThan(
        0.004,
      );
  });
});

describe('the presets', () => {
  it.each(CHARACTER_PRESET_NAMES.map((n) => [n]))('%s is whole, bound and dressed', (name) => {
    const spec = CHARACTER_PRESETS[name].spec;
    const m = build(spec);
    checkMeshes(m, boneNames(m));
    const names = m.parts.map((p) => p.name);
    for (const part of ['Body', 'Head', 'Eyes']) expect(names).toContain(part);
    expect(new Set(names).size).toBe(names.length);
    expect(m.vertices).toBe(m.parts.reduce((a, p) => a + p.mesh.positions.length / 3, 0));
  });
});

describe('the ends of the dials', () => {
  const cases: [string, CharacterSpec][] = [
    ['a head as large as they come', { build: { heads: 2.4, legs: 1, weight: 1, hands: 1.6 } }],
    [
      'a small head on a thin tall body',
      { height: 2.6, build: { heads: 8, weight: -1, legs: 1, neck: 1, arms: 1 } },
    ],
    [
      'heavy with short legs',
      { build: { heads: 7.5, weight: 1, belly: 1, legs: -1, arms: -1, neck: -1, hips: 1 } },
    ],
    [
      'strong, three fingers, barefoot',
      { build: { muscle: 1, shoulders: 1, fingers: 3, feet: 1.6 }, clothes: [] },
    ],
    [
      'a toddler with long arms in long sleeves',
      {
        kind: 'toddler',
        height: 0.8,
        build: { heads: 2.4, arms: 1, weight: 1, belly: 1 },
        clothes: [{ item: 'longsleeve' }, { item: 'shorts' }, { item: 'boots' }],
      },
    ],
    [
      'a full figure in a tank top',
      {
        kind: 'woman',
        build: { bust: 1, waist: -1, hips: 1 },
        hair: { style: 'none' },
        clothes: [{ item: 'tank' }, { item: 'shorts' }, { item: 'sneakers' }],
      },
    ],
  ];
  it.each(cases)('%s', (_name, spec) => {
    const m = build(spec);
    checkMeshes(m, boneNames(m));
    // no scrap of cloth is left on an arm or a leg: as many pieces (cloth, hems) as on a plain adult
    const plain = build({ clothes: spec.clothes });
    for (const p of m.parts) {
      const same = plain.parts.find((q) => q.name === p.name);
      if (same && TOPS.has(p.name)) expect(pieces(p), p.name).toBe(pieces(same));
      // a waistband that the top hides is left out
      if (BOTTOMS.has(p.name)) expect([3, 4], p.name).toContain(pieces(p));
    }
  });
});

describe('a collar', () => {
  it('has its inner side under the cloth all the way round', () => {
    for (const name of ['jun', 'ben'] as const) {
      const spec = { ...CHARACTER_PRESETS[name].spec, detail: 0 as const };
      const shape = bodyShape(resolveCharacter(spec));
      const g = garmentOf(shape, 'tshirt')!;
      const s = garmentSurface(shape, g, 0.012 * shape.h, []);
      const band = new Set(s.faces.filter((_, i) => s.materials[i] === TRIM).flat());
      const first = Math.min(...band);
      // a ring of the band has six points, the last two on its inner side
      const inner = [...band].filter((v) => (v - first) % 6 >= 4);
      expect(inner.length).toBeGreaterThan(20);
      for (const v of inner) {
        const [x, y, z] = s.positions.slice(v * 3, v * 3 + 3);
        expect(g.field.value(x, y, z), name).toBeLessThan(0);
      }
    }
  });
});

describe('clothes without sleeves', () => {
  it('stay with the trunk: no bone of an arm carries them', () => {
    const { parts } = build({ clothes: [{ item: 'tank' }] });
    const tank = parts.find((p) => p.name === 'Tank Top')!;
    expect(tank.bones.length).toBeGreaterThan(1);
    expect(tank.bones.filter((b) => /arm|deltoid|elbow|hand/.test(b))).toEqual([]);
  });
});

describe('the skin under clothes', () => {
  it.each([
    ['heavy', { weight: 1, bust: 0.8 }, 'sweater'],
    ['thin', { weight: -1 }, 'longsleeve'],
    ['plain', {}, 'shirt'],
  ] as const)('is left out at the armpits and the ribs of a %s figure', (_name, body, item) => {
    const made = build({ kind: 'adult', build: body, clothes: [{ item }, { item: 'trousers' }] });
    const { h, skeleton } = made.shape;
    const { neckBase, hipZ, shX } = skeleton.marks;
    const skin = made.parts.find((p) => p.name === 'Body')!.mesh.positions;
    let deep = 0;
    for (let i = 0; i < skin.length; i += 3) {
      const z = skin[i + 2];
      if (Math.abs(skin[i]) < shX && z < neckBase - 0.12 * h && z > hipZ + 0.1 * h) deep++;
    }
    expect(deep).toBe(0);
  });

  it('a cape lies on the shoulders: it rises with them as the cloth below does', () => {
    const made = build({ kind: 'adult', clothes: [{ item: 'sweater' }, { item: 'cape' }] });
    const most = (name: string, bone: string) =>
      Math.max(...made.parts.find((p) => p.name === name)!.groups.find((g) => g.name === bone)!.weights);
    for (const bone of ['shoulder.L', 'shoulder.R'])
      expect(most('Cape', bone)).toBeGreaterThan(0.6 * most('Sweater', bone));
  });

  it('is drawn in past an opening and left as it is outside', () => {
    const shape = bodyShape(resolveCharacter({}));
    const h = shape.h;
    const g = garmentOf(shape, 'tshirt')!;
    const field = bodyField(shape);
    const net = surfaceNet(field, { ...field.bounds(0.02 * h), cell: 0.014 * h });
    const before = surfaceOf([...net.positions], net.quads);
    const after = drawnIn(surfaceOf([...net.positions], net.quads), field, [g], 0.012 * h, 0.035 * h);
    let [inside, outside] = [0, 0];
    for (let v = 0; v < before.positions.length; v += 3) {
      const [x, y, z] = before.positions.slice(v, v + 3);
      const [X, Y, Z] = after.positions.slice(v, v + 3);
      const deep = coveredBy(g, [x, y, z]);
      if (deep > 0.035 * h) {
        expect(Math.hypot(X - x, Y - y, Z - z)).toBeCloseTo(0.012 * h, 6);
        if (field.value(X, Y, Z) < -0.006 * h) inside++;
        else outside++;
      } else if (deep <= 0) expect([X, Y, Z]).toEqual([x, y, z]);
    }
    expect(inside).toBeGreaterThan(500);
    expect(outside / inside).toBeLessThan(0.02);
  });
});

describe('a design', () => {
  it('gives the same meshes every time, and finer ones with more detail', () => {
    const spec = CHARACTER_PRESETS.mila.spec;
    const a = build(spec);
    const b = build(spec);
    expect(b.parts.map((p) => p.mesh.positions)).toEqual(a.parts.map((p) => p.mesh.positions));
    expect(b.parts.map((p) => p.mesh.faces)).toEqual(a.parts.map((p) => p.mesh.faces));
    expect(characterMeshes(resolveCharacter({ ...spec, detail: 1 })).vertices).toBeGreaterThan(
      1.5 * a.vertices,
    );
  });

  it('keeps the bones of the desk first and in its order, whoever it is', () => {
    const names = (s: CharacterSpec) => characterSkeleton(resolveCharacter(s)).bones.map((b) => b.name);
    const adult = names({});
    expect(adult.slice(0, 22)).toEqual(names({ kind: 'toddler' }).slice(0, 22));
    expect(adult).toHaveLength(22 + 30);
    expect(names({ build: { fingers: 3 } })).toHaveLength(22 + 24);
  });

  it('leaves room for a trunk under any head', () => {
    for (const heads of [2.4, 3, 4.9, 8])
      for (const legs of [-1, 0, 1]) {
        const d = resolveCharacter({ build: { heads, legs } });
        const m = characterSkeleton(d).marks;
        expect((m.neckBase - m.hipZ) / d.height, `${heads} heads, legs ${legs}`).toBeGreaterThanOrEqual(
          0.159,
        );
      }
    // the kinds' own proportions are not touched by that rule
    expect(characterSkeleton(resolveCharacter({})).marks.hipZ).toBeCloseTo(0.53 * 1.7, 6);
  });

  it('merges field by field, clothes as a whole', () => {
    const a: CharacterSpec = {
      build: { weight: 1, legs: 0.5 },
      hair: { color: '#112233' },
      clothes: [{ item: 'tank' }],
    };
    const b = mergeCharacterSpec(a, { build: { weight: 0 }, clothes: [{ item: 'shorts' }] });
    expect(b).toEqual({
      build: { weight: 0, legs: 0.5 },
      hair: { color: '#112233' },
      clothes: [{ item: 'shorts' }],
    });
    expect(a.build).toEqual({ weight: 1, legs: 0.5 });
  });
});

describe('the weights', () => {
  it('take the modelling pose back to the rest and there again', () => {
    const shape = bodyShape(resolveCharacter({}));
    const field = new WeightField(shape);
    const sk = shape.skeleton;
    const points: number[] = [];
    for (const l of [shape.arm.L, shape.leg.R, shape.torso])
      for (let t = 0.05; t < 1; t += 0.05)
        for (const k of [0, 1, 2]) points.push(l.axis.from[k] + (l.axis.to[k] - l.axis.from[k]) * t);
    const w = field.weights(points);
    const rest = toRest(points, w, sk.model);
    // forward again with the same weights
    for (let v = 0; v < points.length / 3; v++) {
      const p = [0, 0, 0];
      for (let i = 0; i < 4; i++) {
        const b = w.index[v * 4 + i];
        if (b < 0) break;
        const m = sk.model.get(w.bones[b])!;
        for (let r = 0; r < 3; r++)
          p[r] +=
            w.weight[v * 4 + i] *
            (m[r] * rest[v * 3] + m[4 + r] * rest[v * 3 + 1] + m[8 + r] * rest[v * 3 + 2] + m[12 + r]);
      }
      for (let r = 0; r < 3; r++) expect(p[r]).toBeCloseTo(points[v * 3 + r], 4);
    }
  });

  it('change without jumps along a limb', () => {
    const shape = bodyShape(resolveCharacter({}));
    const field = new WeightField(shape);
    const { from, to } = shape.arm.L.axis;
    const n = 400;
    const points: number[] = [];
    for (let i = 0; i <= n; i++)
      for (const k of [0, 1, 2]) points.push(from[k] + ((to[k] - from[k]) * i) / n + (k === 1 ? -0.02 : 0));
    const w = field.weights(points);
    const at = (v: number) => {
      const out = new Map<number, number>();
      for (let i = 0; i < 4; i++)
        if (w.index[v * 4 + i] >= 0) out.set(w.index[v * 4 + i], w.weight[v * 4 + i]);
      return out;
    };
    for (let v = 0; v < n; v++) {
      const [a, b] = [at(v), at(v + 1)];
      for (const bone of new Set([...a.keys(), ...b.keys()]))
        expect(Math.abs((a.get(bone) ?? 0) - (b.get(bone) ?? 0)), `vertex ${v}`).toBeLessThan(0.09);
    }
  });
});

describe('the hands', () => {
  const sk = characterSkeleton(resolveCharacter({}));
  it('have a rotation for every finger bone in every shape, the relaxed one none', () => {
    for (const shape of HAND_SHAPE_NAMES)
      for (const S of ['L', 'R'] as const) {
        const rot = handRotations(sk, S, shape);
        expect(Object.keys(rot)).toHaveLength(15);
        expect(
          Object.values(rot)
            .flat()
            .every((x) => Number.isFinite(x) && Math.abs(x) < 2),
        ).toBe(true);
      }
    expect(
      Object.values(handRotations(sk, 'L', 'relaxed'))
        .flat()
        .every((x) => x === 0),
    ).toBe(true);
    // the other hand is the mirror image: the same bend, the spread the other way
    const [l, r] = [handRotations(sk, 'L', 'spread'), handRotations(sk, 'R', 'spread')];
    expect(r['index.1.R'][0]).toBeCloseTo(l['index.1.L'][0], 9);
    expect(r['index.1.R'][2]).toBeCloseTo(-l['index.1.L'][2], 9);
  });

  it('close further round a thinner prop', () => {
    const bend = (r: number) =>
      [1, 2, 3].reduce((a, i) => a + graspOf(sk, 'R', r, r).rot[`middle.${i}.R`][0], 0);
    expect(bend(0.01)).toBeGreaterThan(bend(0.03));
    expect(bend(0.03)).toBeGreaterThan(bend(0.07));
    // a wide flat thing lies on the open hand
    const flat = graspOf(sk, 'R', 0.01, 0.2);
    expect([1, 2, 3].reduce((a, i) => a + flat.rot[`middle.${i}.R`][0], 0)).toBeLessThan(0.3);
  });
});

describe('the blueprint for the desk', () => {
  it('knows the bones the poses move and touches the ground where the shoes do', () => {
    const m = build(CHARACTER_PRESETS.walter.spec);
    const bp = characterBlueprint(m.shape);
    const names = new Set(bp.bones.map((b) => b.name));
    for (const p of bp.parts) expect(names.has(p.bone), p.bone).toBe(true);
    const front = Math.min(...bp.probes.map((p) => p.point[1]));
    const boots = m.parts.find((p) => p.name === 'Boots')!.mesh.positions;
    let toe = 0;
    for (let v = 1; v < boots.length; v += 3) toe = Math.min(toe, boots[v]);
    expect(Math.abs(front - toe)).toBeLessThan(0.012 * m.shape.h);
  });
});

describe('a head of hair', () => {
  const RAD = Math.PI / 180;
  const cut = (style: HairStyle) => {
    const shape = bodyShape(resolveCharacter({ detail: 0, hair: { style } }));
    const { H, chin } = shape.skeleton.face;
    const { surface: s } = hairSurface(shape, 0.045 * H)!;
    const mesh = createMesh({ positions: s.positions, faces: s.faces, faceMaterials: s.materials });
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const rays = new SceneRaycaster([{ id: 'hair', objectId: 'hair', instancer: null, mesh, matrix }]);
    const skin = headField(shape, false);
    /** What one sees along a line of sight: a lock, the layer below, or no hair. */
    const seen = (from: number[], d: number[]): 'lock' | 'cap' | null => {
      const hit = rays.cast(from as [number, number, number], d as [number, number, number], 6 * H);
      if (!hit) return null;
      for (let q = 2 * H; q < hit.distance; q += 0.02 * H)
        if (skin.value(from[0] + d[0] * q, from[1] + d[1] * q, from[2] + d[2] * q) < 0) return null;
      return s.materials[hit.face] === HAIR_CAP ? 'cap' : 'lock';
    };
    /** The share of the hair that is the bare layer, seen from `yaw` round the head and `pitch` above. */
    const bare = (yaw: number, pitch: number): number => {
      const [t, e] = [yaw * RAD, pitch * RAD];
      const f = [Math.cos(e) * Math.sin(t), -Math.cos(e) * Math.cos(t), Math.sin(e)];
      const right = [Math.cos(t), Math.sin(t), 0];
      const up = [-Math.sin(e) * Math.sin(t), Math.sin(e) * Math.cos(t), Math.cos(e)];
      const mid = [0, 0.03 * H, chin + 0.75 * H];
      let [cap, all] = [0, 0];
      for (let i = -20; i <= 20; i++)
        for (let j = -16; j <= 16; j++) {
          const at = mid.map((m, k) => m + (f[k] * 3 + right[k] * 0.031 * i + up[k] * 0.031 * j) * H);
          const what = seen(
            at,
            f.map((x) => -x),
          );
          if (what) all++;
          if (what === 'cap') cap++;
        }
      return cap / all;
    };
    /** The same in a place of the head: from `a` to `b` round it, from the hairline up to `up` degrees over it. */
    const bareAt = (a: number, b: number, up: number): number => {
      const scalp = new Scalp(shape);
      let [cap, all] = [0, 0];
      for (let i = 0; i <= 12; i++)
        for (let j = 1; j <= 8; j++) {
          const x = a + ((b - a) * i) / 12;
          const p = scalp.on(x, upOf(lineHeight(LINE, x)) + (up * j) / 8);
          const [t, e] = [0.5 * (a + b) * RAD, 30 * RAD];
          const f = [Math.cos(e) * Math.sin(t), -Math.cos(e) * Math.cos(t), Math.sin(e)];
          const what = seen(
            p.map((v, k) => v + 3 * H * f[k]),
            f.map((v) => -v),
          );
          if (what) all++;
          if (what === 'cap') cap++;
        }
      return cap / all;
    };
    return { bare, bareAt };
  };

  // (the sides of the undercut are shaved, and an elder's wreath is thin at the temples)
  const styles = HAIR_STYLES.filter((x) => x !== 'none' && x !== 'undercut' && x !== 'wreath');
  it.each(styles)('%s shows locks and not the layer below them, from all sides', (style) => {
    const { bare } = cut(style);
    // cropped hair ends short of its line at the temples
    const most = style === 'short' || style === 'combed_back' ? 0.15 : 0.095;
    for (const [side, yaw, pitch] of [
      ['front above', 0, 35],
      ['three-quarter', 35, 15],
      ['the other three-quarter', -35, 15],
      ['back', 180, 10],
    ] as const)
      expect(bare(yaw, pitch), side).toBeLessThan(most);
  });

  // the parting ends over the forehead: between the first long lock and the hairline lie small ones
  it.each([
    ['bob', -24, -50],
    ['long', 18, 44],
    ['tousled', 20, 46],
  ] as const)('%s has no hollow at the front end of its parting', (style, part, to) => {
    expect(cut(style).bareAt(part, to, 12)).toBeLessThan(0.12);
  });
});
