import { describe, expect, it, vi } from 'vitest';
import { hairSurface, HAIR_STRANDS } from '../src/character/hair';
import { Scalp, type HairSurface } from '../src/character/hair-lock';
import { characterBlueprint } from '../src/character/blueprint';
import { characterMeshes } from '../src/character/build';
import { CHARACTER_COSTS } from '../src/character/costs';
import { bodyShape, type BodyShape } from '../src/character/shape';
import { CHARACTER_PRESETS } from '../src/character/presets';
import { HAIR_STYLES, resolveCharacter, type CharacterSpec, type HairStyle } from '../src/character/spec';
import { characterSkeleton } from '../src/character/skeleton';
import { drawStrands, STRAND_COLUMNS, STRAND_KINDS } from '../src/character/strand-pictures';
import type { SceneDoc } from '../src/doc/scene-doc';
import { crowdBody } from '../src/fx/crowd/body';
import { decodeFloat32 } from '../src/mesh/shape-keys';
import { strandFade, strandShare, withoutStrands } from '../src/render/strand-cover';
import { buildRenderBuffers } from '../src/mesh/render-buffers';
import { renderSceneSoftware } from '../src/render';
import { scene } from './character-fixture';

/*
 * Hair, beards and brows in strands: ribbons with pictures of single hairs over the locks.
 */

vi.setConfig({ testTimeout: 120_000 });

const strands = (hair: NonNullable<CharacterSpec['hair']>, more: CharacterSpec = {}): CharacterSpec => ({
  detail: 0,
  ...more,
  hair: { ...hair, look: 'STRANDS' },
});

function hairOf(spec: CharacterSpec): {
  h: HairSurface;
  scalp: Scalp;
  design: ReturnType<typeof resolveCharacter>;
} {
  const design = resolveCharacter(spec);
  const shape = bodyShape(design);
  return { h: hairSurface(shape, 0.009 * shape.skeleton.face.H * 4)!, scalp: new Scalp(shape), design };
}

/** The vertices of the ribbons. */
const ribbonVertices = (h: HairSurface): number[] => [
  ...new Set(h.surface.faces.flatMap((f, i) => (h.surface.materials[i] === HAIR_STRANDS ? f : []))),
];

const facesOf = (h: HairSurface): number => h.surface.materials.filter((m) => m === HAIR_STRANDS).length;

/** All bones a character has. */
const boneNames = (shape: BodyShape): Set<string> =>
  new Set([
    ...characterBlueprint(shape).bones.map((b) => b.name),
    ...shape.skeleton.bones.map((b) => b.name),
    ...shape.skeleton.extra.map((b) => b.name),
  ]);

const CUTS = HAIR_STYLES.filter((s) => s !== 'none');

describe('hair in strands', () => {
  it.each(CUTS)('%s: ribbons lie outside the head and the eyes, and hang on bones there are', (style) => {
    for (const volume of [-1, 1]) {
      const spec = strands({ style, volume, length: volume });
      const { h, scalp, design } = hairOf(spec);
      const { H, eye, eyeR } = characterSkeleton(design).face;
      const all = ribbonVertices(h);
      expect(all.length).toBeGreaterThan(style === 'wreath' ? 400 : 900);
      const P = h.surface.positions;
      let under = 0;
      let inEye = 0;
      for (const v of all) {
        const p: [number, number, number] = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
        // (the root of a hair stands in the skin)
        if (scalp.over(p) < -0.012 * H) under++;
        for (const c of [eye.L, eye.R]) if (Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) < eyeR) inEye++;
      }
      expect(under / all.length).toBeLessThan(0.004);
      expect(inEye).toBe(0);
      expect(h.normals).toHaveLength(P.length);
      expect(h.holds).toHaveLength(P.length / 3);
      if (volume < 0) continue;
      const made = characterMeshes(design);
      const part = made.parts.find((p) => p.name === 'Hair')!;
      const names = boneNames(made.shape);
      for (const g of part.groups) expect(names.has(g.name), g.name).toBe(true);
    }
  });

  it('is the same for the same spec, and another for another seed', () => {
    const one = (seed: number) => hairOf(strands({ style: 'bob' }, { seed })).h.surface;
    expect(one(3)).toEqual(one(3));
    expect(one(3).positions).not.toEqual(one(4).positions);
  });

  it('keeps the limits of a head near by, at every length and detail', () => {
    for (const style of ['long', 'curls', 'afro', 'braids'] as HairStyle[])
      for (const detail of [0, 2] as const)
        expect(facesOf(hairOf({ ...strands({ style, length: 1, volume: 1 }), detail }).h)).toBeLessThan(
          25_000,
        );
  });

  it('leaves sculpted hair as it was: no ribbons, no normals of its own', () => {
    const { h } = hairOf({ detail: 0, hair: { style: 'bob' } });
    expect(facesOf(h)).toBe(0);
    expect(h.normals).toBeUndefined();
  });
});

describe('the pictures of strands', () => {
  it.each(STRAND_KINDS)('%s: dense ribbons are mostly hair, loose ones less, a wisp a few hairs', (kind) => {
    const { width, height, cover } = drawStrands(kind);
    const share = (c: number): number => {
      const w = width / STRAND_COLUMNS;
      let sum = 0;
      for (let y = 0; y < height; y++) for (let x = c * w; x < (c + 1) * w; x++) sum += cover[y * width + x];
      return sum / (w * height);
    };
    const dense = (share(0) + share(1) + share(2) + share(3)) / 4;
    const loose = (share(4) + share(5)) / 2;
    // (with the tips, which part)
    expect(dense).toBeGreaterThan(0.4);
    expect(loose).toBeLessThan(dense);
    expect(share(6)).toBeLessThan(loose);
    expect(share(7)).toBeGreaterThan(0.005);
  });
});

describe('how much of the hair is drawn', () => {
  it('grows with its size in the picture, and the last ribbons fade instead of jumping', () => {
    let was = 0;
    for (let px = 0; px < 700; px += 5) {
      const s = strandShare(px);
      expect(s).toBeGreaterThanOrEqual(was);
      expect(s - was).toBeLessThan(0.02);
      was = s;
    }
    expect(was).toBe(1);
    expect(strandShare(5)).toBe(0);
    for (const rank of [0.1, 0.3, 0.49]) {
      const a = strandFade(rank, 0.5);
      expect(Math.abs(strandFade(rank, 0.505) - a)).toBeLessThan(0.06);
    }
    expect(strandFade(0.6, 0.5)).toBe(0);
  });
});

describe('characters with strands', () => {
  const look = (doc: SceneDoc, parts: { id: string }[]) =>
    parts.flatMap((p) => doc.getObject(p.id)!.material_slots).map((m) => doc.getMaterial(m!)!);

  it('new characters have them, drawn films and existing characters keep smooth locks', () => {
    const { doc, create, run } = scene();
    const c = create({ name: 'Ada', hair: { style: 'bob' } });
    const m = look(doc, c.parts).find((x) => x.strands)!;
    expect(m).toMatchObject({ blend_method: 'CLIP', strands: true });
    expect(doc.getImage(m.textures.alpha!.image!)).toBeTruthy();
    // a second one of the same kind of hair shares the pictures
    const images = doc.listImages().length;
    create({ name: 'Ben', hair: { style: 'side_part' } });
    expect(doc.listImages()).toHaveLength(images);
    run('character.update', { character: c.character, hair: { look: 'SCULPTED' } });
    const parts = doc.listObjects().filter((o) => o.parent === c.character);
    expect(look(doc, parts).some((x) => x.strands)).toBe(false);
    run('character.update', { character: c.character, hair: { length: 0.4 } });
    expect(
      look(
        doc,
        doc.listObjects().filter((o) => o.parent === c.character),
      ).some((x) => x.strands),
    ).toBe(false);
  });

  it('draws smooth locks alone in plain pictures and from afar', () => {
    const { h } = hairOf(strands({ style: 'bob' }));
    const part = characterMeshes(resolveCharacter(strands({ style: 'bob' }))).parts.find(
      (p) => p.name === 'Hair',
    )!;
    const mats = part.materials.map((k) => (k === 'hair_strands' ? { strands: true } : null)) as never;
    const rb = buildRenderBuffers(part.mesh);
    const bare = withoutStrands(rb, mats);
    expect(rb.triFace.length - bare.triFace.length).toBe(2 * facesOf(h));
    expect(withoutStrands(rb, mats)).toBe(bare);
  });

  it('does not flicker while the camera pushes in slowly', () => {
    const change = (hairLook: 'STRANDS' | 'SCULPTED'): number => {
      const { doc, create, run } = scene();
      const c = create({ hair: { style: 'bob', look: hairLook, color: '#6b4326' } });
      run('object.light_add', { type: 'SUN', rotation: [0.9, 0, -0.5], energy: 3 });
      const z = c.height_m - 0.5 * c.head_m;
      const frames = [0, 1, 2, 3].map(
        (i) =>
          renderSceneSoftware(doc, {
            width: 120,
            height: 120,
            view: { position: [0.3, -3 + 0.004 * i, z], target: [0, 0, z], fovY: (1.5 * c.head_m) / 3 },
            filmLight: 'standard',
            samples: 2,
            msaa: true,
          }).data,
      );
      // what jumps to and fro: the second difference leaves out what moves evenly
      let sum = 0;
      for (let k = 1; k < 3; k++)
        for (let i = 0; i < frames[0].length; i++)
          sum += Math.abs(frames[k - 1][i] - 2 * frames[k][i] + frames[k + 1][i]);
      return sum / (2 * frames[0].length);
    };
    const [strandy, smooth] = [change('STRANDS'), change('SCULPTED')];
    expect(strandy).toBeLessThan(Math.max(1.2, 2.5 * smooth));
  });

  it('the kinds of hair of the presets are all there', () => {
    for (const p of Object.values(CHARACTER_PRESETS))
      expect(resolveCharacter(p.spec).hair.look).toBe('SCULPTED');
  });
});

describe('strands of a face', () => {
  const slotFaces = (spec: CharacterSpec, name: string, slots: string[]) => {
    const made = characterMeshes(resolveCharacter(spec));
    const part = made.parts.find((p) => p.name === name);
    const faces = (part?.mesh.faces ?? []).filter((_, i) =>
      slots.includes(part!.materials[part!.mesh.faceMaterials[i]]),
    );
    return { made, part: part!, faces, verts: [...new Set(faces.flat())] };
  };
  const BEARDS = ['stubble', 'moustache', 'goatee', 'short', 'full', 'long'] as const;

  it.each(BEARDS)('%s: hangs on bones there are, and leaves the lower lip and the eyes free', (beard) => {
    const spec = strands({ style: 'short', beard });
    const head = slotFaces(spec, 'Head', ['beard_strands']);
    const own = slotFaces(spec, 'Beard', ['beard_strands']);
    expect(head.faces.length + own.faces.length).toBeGreaterThan(beard === 'moustache' ? 60 : 150);
    const { eye } = head.made.face.measures;
    const { eyeR } = head.made.shape.skeleton.face;
    const info = head.made.face.info;
    const P = head.part.mesh.positions;
    const at = (v: number, Q: ArrayLike<number> = P) => [Q[v * 3], Q[v * 3 + 1], Q[v * 3 + 2]];
    // the lower lip: what the zone of the lips has under the mouth
    const red = info.zone.flatMap((z, v) =>
      z === 'lip' && info.half[v] < 0 && info.near[v] > 0.99 ? [at(v)] : [],
    );
    expect(red.length).toBeGreaterThan(10);
    const wide = 0.7 * Math.max(...red.map((p) => Math.abs(p[0])));
    const middle = red.filter((p) => Math.abs(p[0]) < wide);
    const mid = middle.reduce((a, p) => a + p[2], 0) / middle.length;
    for (const { part, verts } of [head, own]) {
      if (!part) continue;
      const Q = part.mesh.positions;
      let over = 0;
      for (const v of verts) {
        const p = at(v, Q);
        const front = Math.min(...middle.map((r) => r[1])) + 0.01;
        if (Math.abs(p[0]) < wide && Math.abs(p[2] - mid) < 0.002 && p[1] < front) over++;
        for (const c of [eye.L, eye.R])
          expect(Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])).toBeGreaterThan(eyeR);
      }
      expect(over / verts.length).toBeLessThan(0.01);
    }
    const bones = boneNames(head.made.shape);
    for (const p of [head.part, own.part])
      for (const g of p?.groups ?? []) expect(bones.has(g.name)).toBe(true);
    expect(slotFaces(spec, 'Head', ['beard_strands']).part.mesh).toEqual(head.part.mesh);
  });

  it('a beard follows the jaw, brows follow every control and lashes the lids', () => {
    const spec = strands({ style: 'short', beard: 'full' });
    const moved = (slots: string[], key: RegExp): number => {
      const { part, verts } = slotFaces(spec, 'Head', slots);
      let most = 0;
      for (const [name, d] of part.keys!)
        if (key.test(name))
          for (const v of verts) most = Math.max(most, Math.hypot(d[v * 3], d[v * 3 + 1], d[v * 3 + 2]));
      return most;
    };
    for (const key of [
      /^browInnerUp/,
      /^browDownLeft/,
      /^browDownRight/,
      /^browOuterUpLeft/,
      /^browOuterUpRight/,
    ])
      expect(moved(['brow_strands'], key), String(key)).toBeGreaterThan(0.002);
    expect(moved(['beard_strands'], /^mouth/)).toBeGreaterThan(0.002);
    // the jaw takes the ribbons of the chin along
    const { part, verts } = slotFaces(spec, 'Head', ['beard_strands']);
    const lashes = slotFaces(spec, 'Head', ['lash_strands']).verts;
    for (const S of ['L', 'R']) {
      const lid = decodeFloat32(part.groups.find((g) => g.name === `lid_upper.${S}`)!.weights);
      expect(lashes.filter((v) => lid[v] > 0.9).length, S).toBeGreaterThan(20);
    }
    const jaw = decodeFloat32(part.groups.find((g) => g.name === 'jaw')!.weights);
    expect(Math.max(...verts.map((v) => jaw[v]))).toBeGreaterThan(0.8);
  });

  it('brows have a good number of hairs of their own, and each kind of brow another shape', () => {
    const few = slotFaces(strands({ style: 'short' }), 'Head', ['brow_strands']);
    const bushy = slotFaces({ ...strands({ style: 'short' }), face: { brows: 'bushy' } }, 'Head', [
      'brow_strands',
    ]);
    expect(few.faces.length).toBeGreaterThan(40);
    expect(bushy.verts.length).toBeGreaterThan(0);
    expect(bushy.part.mesh.positions).not.toEqual(few.part.mesh.positions);
  });
});

describe('fur', () => {
  const ANIMALS = ['fox', 'bear', 'rabbit', 'cat', 'mouse', 'dog', 'monster'] as const;
  const ribbonsOf = (spec: CharacterSpec) => {
    const made = characterMeshes(resolveCharacter(spec));
    return {
      made,
      of: made.parts.map((part) => {
        const at = part.materials.indexOf('fur_strands');
        const faces = part.mesh.faces.filter((_, i) => at >= 0 && part.mesh.faceMaterials[i] === at);
        return { part, faces, verts: [...new Set(faces.flat())] };
      }),
    };
  };

  it.each(ANIMALS)('%s: grows on body, head and tail, off the nose and the eyes', (species) => {
    const { made, of } = ribbonsOf(strands({}, { species }));
    const named = (n: string) => of.find((x) => x.part.name === n);
    expect(named('Body')!.faces.length).toBeGreaterThan(1000);
    expect(named('Head')!.faces.length + (named('Fur')?.faces.length ?? 0)).toBeGreaterThan(800);
    const { nose, eye } = made.face.measures;
    const { H, eyeR } = made.shape.skeleton.face;
    for (const { part, verts } of [named('Head')!, named('Fur')!])
      for (const v of verts) {
        const p = part.mesh.positions.slice(v * 3, v * 3 + 3);
        const to = (c: readonly number[]) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
        expect(to(nose)).toBeGreaterThan(0.06 * H);
        expect(Math.min(to(eye.L), to(eye.R))).toBeGreaterThan(eyeR);
      }
    const bones = boneNames(made.shape);
    const all = of.reduce((a, x) => a + x.faces.length, 0);
    expect(all).toBeLessThan(12_000);
    for (const { part, verts } of of) {
      const held = new Float32Array(part.mesh.positions.length / 3);
      for (const g of part.groups) {
        expect(bones.has(g.name), g.name).toBe(true);
        decodeFloat32(g.weights).forEach((w, v) => (held[v] += w));
      }
      // every ribbon is held as firmly as the skin under it
      for (const v of verts) expect(held[v]).toBeCloseTo(1, 2);
    }
  });

  it('takes its colours from the coat, and is the same for the same spec', () => {
    const spec = strands({}, { species: 'fox', seed: 4 });
    const one = ribbonsOf(spec);
    const two = ribbonsOf(spec);
    expect(two.made.parts.map((p) => p.mesh)).toEqual(one.made.parts.map((p) => p.mesh));
    const tail = one.of.find((x) => x.part.name === 'Tail')!;
    const c = tail.part.mesh.colors!;
    const reds = tail.verts.map((v) => c[v * 4] / Math.max(1e-3, c[v * 4 + 2]));
    // red at the root, white at the tip
    expect(Math.max(...reds)).toBeGreaterThan(1.5 * Math.min(...reds));
  });

  it('people, sculpted creatures and crowds have none', () => {
    for (const spec of [strands({}), { detail: 0, species: 'fox' } as CharacterSpec])
      expect(ribbonsOf(spec).of.every((x) => !x.faces.length)).toBe(true);
    const body = crowdBody(strands({}, { species: 'fox' }), [], 1);
    expect(body.mesh).toEqual(crowdBody({ detail: 0, species: 'fox' }, [], 1).mesh);
  });

  it('a creature in several outfits has one head with one coat of fur on it', () => {
    const { doc, create } = scene();
    const c = create({
      ...strands({}, { species: 'fox' }),
      outfits: { storm: { clothes: [{ item: 'raincoat' }] } },
    });
    const names = doc
      .listObjects()
      .filter((o) => o.parent === c.character)
      .map((o) => String(o.custom_props?.character_part));
    expect(names.filter((n) => /^(Head|Fur)\b/.test(n)).sort()).toEqual(['Fur', 'Head']);
    expect(names.filter((n) => /^Body\b/.test(n)).length).toBeGreaterThan(0);
  });
});

describe('what strands cost', () => {
  it.each([
    { hair: { style: 'curls', length: 1, volume: 1, beard: 'long' } },
    { hair: { style: 'afro', length: 1, volume: 1 } },
    { species: 'bear' },
    { species: 'monster' },
  ] as CharacterSpec[])('the estimate of %j covers the faces it makes', (wish) => {
    const { ctx } = scene();
    for (const detail of [0, 1, 2] as const) {
      const spec: CharacterSpec = { ...wish, detail, clothes: [], hair: { ...wish.hair, look: 'STRANDS' } };
      const made = characterMeshes(resolveCharacter(spec));
      const said = CHARACTER_COSTS.estimates['character.create'](ctx, { ...spec })!;
      expect(said.faces).toBeGreaterThanOrEqual(made.faces);
      expect(said.faces).toBeLessThan(2.6 * made.faces);
      const hair = made.parts.find((p) => p.name === 'Hair');
      expect(hair?.mesh.faces.length ?? 0).toBeLessThan(25_000);
    }
  });
});
