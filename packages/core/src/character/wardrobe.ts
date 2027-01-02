import { ContentHash } from '../util/content-hash';
import { characterMeshes, type CharacterMaterial, type CharacterMeshes, type CharacterPart } from './build';
import type { SwingChain } from './chains';
import type { CharacterSkeleton } from './skeleton';
import { outfitKey, resolveCharacter, specInOutfit, type CharacterSpec } from './spec';
import { USUAL_OUTFIT } from './worn';

/*
 * A character in all its outfits. Every outfit is the whole figure in those clothes, built like the one in its usual
 * clothes and laid over it: what comes out the same (face, eyes, mostly the hair, a pair of boots worn with both) is
 * there once, what differs (the clothes, the skin that shows with them) once for each outfit. All of it hangs on one
 * armature, so that walks, looks, speech and expressions are one person's whatever it wears (worn.ts: which part goes
 * with which outfit, and where that is said).
 */

export interface WardrobePart extends CharacterPart {
  /** Names of the outfits it goes with (USUAL_OUTFIT among them); absent: with all. */
  worn?: string[];
  /** What it is in a figure, and what its materials are there, slot by slot; absent: as they are called here. */
  of?: string;
  looks?: string[];
}
export interface WardrobeMeshes extends CharacterMeshes {
  parts: WardrobePart[];
  /** Names of all outfits, the usual one first; absent: there is no other. */
  outfits?: string[];
}

/** 'coat_back.1.L' of an outfit whose skirt swings by itself: 'coat_back.1_night.L'. */
const boneIn = (bone: string, key: string): string => bone.replace(/(\.\d+)(?=\.[LR]$|$)/, `$1_${key}`);
/** What of a bone's name says whose outfit it belongs to: '_night', or '' for the usual one. */
export const boneOutfit = (bone: string): string => /\.\d+(_\w+)(?:\.[LR])?$/.exec(bone)?.[1] ?? '';
/** 'coat_back.1.L' again. */
export const plainBone = (bone: string): string => bone.replace(/(\.\d+)_\w+(?=\.[LR]$|$)/, '$1');

/** A word for everything a part is, without its name: two that have the same one are the same. */
function wordOf(p: CharacterPart, materials: ReadonlyMap<string, CharacterMaterial>): string {
  const h = new ContentHash();
  h.numbers(p.mesh.positions).numbers(p.mesh.faceMaterials);
  for (const f of p.mesh.faces) h.numbers(f);
  if (p.mesh.colors) h.numbers(p.mesh.colors);
  if (p.mesh.normals) h.numbers(p.mesh.normals);
  for (const uv of p.mesh.uvs ?? []) h.numbers(uv);
  for (const g of p.groups) h.text(g.name).bytes(g.weights);
  return h.value(p.materials.map((k) => materials.get(k) ?? k)).digest();
}

const byKey = (m: CharacterMeshes): Map<string, CharacterMaterial> =>
  new Map(m.materials.map((x) => [x.key, x]));

/** The last figures that were built, by their designs: a change builds what was and what is, one after the other. */
const built = new Map<string, CharacterMeshes>();
/** Faces that are kept: eight figures of middle detail, about 100 MB. */
const KEPT_FACES = 400_000;

function figureIn(spec: CharacterSpec, name: string): CharacterMeshes {
  const design = resolveCharacter(specInOutfit(spec, name));
  const key = JSON.stringify(design);
  const have = built.get(key) ?? characterMeshes(design);
  built.delete(key);
  built.set(key, have);
  let faces = 0;
  for (const m of built.values()) faces += m.faces;
  for (const [old, m] of built) {
    if (faces <= KEPT_FACES || built.size < 3) break;
    built.delete(old);
    faces -= m.faces;
  }
  return have;
}

/** The chains an outfit does not have in common with the usual clothes, under names of its own, and the names. */
function ownChains(usual: CharacterSkeleton, now: CharacterSkeleton, key: string) {
  const same = new Map(usual.chains.map((c) => [c.name, JSON.stringify(c)]));
  const names = new Map<string, string>();
  const chains: SwingChain[] = [];
  for (const c of now.chains) {
    if (same.get(c.name) === JSON.stringify(c)) continue;
    for (const b of c.bones) names.set(b, boneIn(b, key));
    const side = /\.[LR]$/.exec(c.name)?.[0] ?? '';
    chains.push({
      ...c,
      name: `${side ? c.name.slice(0, -2) : c.name}_${key}${side}`,
      bones: c.bones.map((b) => names.get(b)!),
    });
  }
  return { chains, names };
}

/** Parts that are the still half of the ribbons on a head (build.ts). */
const ON_FACE: ReadonlySet<string> = new Set(['Beard', 'Fur']);

/** Everything a character is made of in all its outfits; without any it is `characterMeshes` of its design. */
export function wardrobeMeshes(spec: CharacterSpec): WardrobeMeshes {
  const usual = figureIn(spec, USUAL_OUTFIT);
  const outfits = Object.keys(spec.outfits ?? {});
  if (!outfits.length) return usual;

  const sk = usual.shape.skeleton;
  const skeleton: CharacterSkeleton = {
    ...sk,
    extra: [...sk.extra],
    chains: [...sk.chains],
    rest: new Map(sk.rest),
    model: new Map(sk.model),
  };
  const materials = byKey(usual);
  /** What there is so far, by the name it has in a figure, with the outfits it goes with. */
  const there = usual.parts.map((p) => ({
    name: p.name,
    part: p as WardrobePart,
    word: wordOf(p, materials),
    worn: [USUAL_OUTFIT],
  }));
  for (const name of outfits) {
    const now = figureIn(spec, name);
    const mine = byKey(now);
    const own = ownChains(sk, now.shape.skeleton, outfitKey(name));
    skeleton.chains.push(...own.chains);
    for (const b of now.shape.skeleton.extra) {
      const as = own.names.get(b.name);
      if (!as) continue;
      skeleton.extra.push({ ...b, name: as, parent: own.names.get(b.parent!) ?? b.parent });
      skeleton.rest.set(as, now.shape.skeleton.rest.get(b.name)!);
      skeleton.model.set(as, now.shape.skeleton.model.get(b.name)!);
    }
    const inOwn = (bone: string): string => own.names.get(bone) ?? bone;
    for (const p of now.parts) {
      // the face is one: its expressions and its speech are keyed on that mesh, and what grows on it goes with it
      const face = (p.keys || ON_FACE.has(p.name)) && there.find((x) => x.name === p.name);
      const part: CharacterPart = {
        ...p,
        groups: p.groups.map((g) => ({ ...g, name: inOwn(g.name) })),
        bones: p.bones.map(inOwn),
      };
      const word = face ? '' : wordOf(part, mine);
      const have = face || there.find((x) => x.name === p.name && x.word === word);
      if (have) {
        have.worn.push(name);
        continue;
      }
      // a colour or a cloth that the key does not stand for yet gets one of its own
      const keys = p.materials.map((k) => {
        const m = mine.get(k)!;
        const as = [k, `${k} (${name})`].find(
          (x) =>
            !materials.has(x) ||
            JSON.stringify({ ...materials.get(x)!, key: k, label: m.label }) === JSON.stringify(m),
        )!;
        if (!materials.has(as))
          materials.set(as, { ...m, key: as, label: as === k ? m.label : `${m.label} (${name})` });
        return as;
      });
      there.push({
        name: p.name,
        part: { ...part, name: `${p.name} (${name})`, of: p.name, materials: keys, looks: p.materials },
        word,
        worn: [name],
      });
    }
  }
  const all = outfits.length + 1;
  const parts = there.map(({ part, worn }): WardrobePart => (worn.length === all ? part : { ...part, worn }));
  return {
    shape: { ...usual.shape, skeleton },
    face: usual.face,
    parts,
    outfits: [USUAL_OUTFIT, ...outfits],
    materials: [...materials.values()],
    vertices: parts.reduce((a, p) => a + p.mesh.positions.length / 3, 0),
    faces: parts.reduce((a, p) => a + p.mesh.faces.length, 0),
  };
}
