import { describe, expect, it, vi } from 'vitest';
import { hairSurface, HAIR_STRANDS } from '../src/character/hair';
import { Scalp, type HairSurface } from '../src/character/hair-lock';
import { characterBlueprint } from '../src/character/blueprint';
import { characterMeshes } from '../src/character/build';
import { bodyShape } from '../src/character/shape';
import { CHARACTER_PRESETS } from '../src/character/presets';
import { HAIR_STYLES, resolveCharacter, type CharacterSpec, type HairStyle } from '../src/character/spec';
import { characterSkeleton } from '../src/character/skeleton';
import { drawStrands, STRAND_COLUMNS, STRAND_KINDS } from '../src/character/strand-pictures';
import type { SceneDoc } from '../src/doc/scene-doc';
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
      const names = new Set(
        [
          ...characterBlueprint(made.shape).bones,
          ...made.shape.skeleton.chains.flatMap((c) => c.bones.map((name) => ({ name }))),
        ].map((b) => b.name),
      );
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
