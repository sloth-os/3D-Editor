import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData } from '../doc/types';
import { keepLeaves, leafFiles, leafName, leafPatch } from '../paint/leaf-files';
import { LEAF_SEASONS, LEAF_SPECIES, type LeafSeason, type LeafSpecies } from '../paint/leaves';
import type { SetPiece, SetPlan, SetScatter, TokenSwap } from './types';

/*
 * Leaves of the plants of a set: pictures of twigs on cards (PICTURES) or brush strokes (STROKES). The planners
 * say where a plant stands and how it has grown; which leaves it bears, and how finely it is built, is settled here
 * for the whole plan at once.
 */

export const LEAF_WAYS = ['PICTURES', 'STROKES'] as const;
export type LeafWay = (typeof LEAF_WAYS)[number];

export const leavesParam = z
  .enum(LEAF_WAYS)
  .optional()
  .describe(
    'PICTURES: real leaves, drawn and cut out, on the twigs of trees, bushes, ivy and ferns; STROKES: broad brush strokes, for drawn looks',
  );

/** How plants are made where nobody says it: a drawn look has strokes. */
export const usualLeaves = (doc: SceneDoc): LeafWay =>
  doc.getFilm().look.toon >= 2 ? 'STROKES' : 'PICTURES';

/** The slot of each model that bears the leaves. */
export const LEAF_SLOTS: Readonly<Record<string, string>> = {
  conifer: 'needle',
  broadleaf: 'leaf',
  birch: 'leaf',
  giant: 'leaf',
  bush: 'leaf_b',
  hedge: 'leaf_b',
  creeper: 'leaf_b',
  fern: 'fern',
  palm: 'broad',
  reeds: 'grass',
};

/** How much of the wind a plant that stands by itself takes, 0 … 1; undefined: none (it has no leaves of pictures). */
export const swayOf = (model: string, params: Readonly<Record<string, unknown>>): number | undefined =>
  !params.twigs || params.detail === 2 || !(model in LEAF_SLOTS)
    ? undefined
    : model === 'creeper'
      ? 0.25
      : model === 'hedge'
        ? 0.35
        : 1;

/** Models whose snow lies on single twigs. */
const SNOWED: ReadonlySet<string> = new Set(['conifer', 'broadleaf', 'bush']);

/** What a plant is called that has no name of its own: by its model, its colour and its shape. */
export function speciesOf(
  model: string,
  params: Readonly<Record<string, unknown>>,
  token: string,
  kind?: string,
): LeafSpecies {
  switch (model) {
    case 'conifer':
      return 'FIR';
    case 'birch':
      return 'BIRCH';
    case 'fern':
    case 'palm':
      return 'FERN';
    case 'reeds':
      return 'REED';
    case 'creeper':
      return 'IVY';
    case 'hedge':
    case 'bush':
    case 'giant':
      return 'BEECH';
  }
  if (token === 'blossom') return 'BLOSSOM';
  if (params.habit === 'FLAT') return 'OLIVE';
  if (params.habit === 'TALL') return 'BEECH';
  if (kind === 'CITY_STREET') return token === 'leaf' ? 'MAPLE' : 'CHESTNUT';
  return token === 'leaf' ? 'OAK' : token === 'leaf_b' ? 'BEECH' : 'MAPLE';
}

/** The entry of a set's materials for leaves in the colour of a token: `leaf|OAK:SUMMER`. */
export const leafEntry = (token: string, species: LeafSpecies, season: LeafSeason): string =>
  `${token}|${species}:${season}`;

/** The palette token of an entry of a set's materials. */
export const tokenOf = (entry: string): string => entry.split('|')[0];

/** Whether a material entry of a set is one of leaves, whose pictures are their shapes. */
export const isLeafEntry = (entry: string): boolean => /\|[A-Z]+:[A-Z]+$/.test(entry);

function leavesOf(entry: string): { species: LeafSpecies; season: LeafSeason } | null {
  const [species, season] = (entry.split('|')[1] ?? '').split(':');
  return LEAF_SPECIES.includes(species as LeafSpecies) && LEAF_SEASONS.includes(season as LeafSeason)
    ? { species: species as LeafSpecies, season: season as LeafSeason }
    : null;
}

/** Pixels from the foot to the tip of a twig. */
const LEAF_PIXELS = 512;

/** The material of an entry: that of its token, with the pictures of its leaves where it names any. */
export function withLeaves(doc: SceneDoc, entry: string, m: Partial<MaterialData>): Partial<MaterialData> {
  const leaves = leavesOf(entry);
  if (!leaves) return m;
  const o = { ...leaves, style: 'PAINTED' as const, seed: 1 };
  const files = leafFiles({ ...o, resolution: LEAF_PIXELS, color: null });
  const images = keepLeaves(doc, leafName(o, true), files);
  const patch = leafPatch({ normal_strength: 1, ...m } as MaterialData, images, { bumps: 0.8 });
  // (snow hides most of what the twig under it looks like)
  if (tokenOf(entry) === 'snow') patch.textures!.base_color!.strength = 0.35;
  return {
    ...m,
    name: `${m.name} ${leafName(o, false)}`,
    // (a leaf shines less than paint does: crowns would turn grey on their lit side)
    ior: 1.28,
    ...patch,
  };
}

/** A plant with leaves of pictures: its parameters and its colours. */
export function dressPlant(
  model: string,
  params: Record<string, unknown>,
  tokens: TokenSwap | undefined,
  o: { season: LeafSeason; kind?: string },
): { params: Record<string, unknown>; tokens: TokenSwap } | null {
  const slot = LEAF_SLOTS[model];
  if (!slot) return null;
  const token = tokenOf(tokens?.[slot] ?? slot);
  const species = (params.twigs as LeafSpecies | undefined) ?? speciesOf(model, params, token, o.kind);
  return {
    params: { ...params, twigs: species },
    tokens: {
      ...tokens,
      [slot]: leafEntry(token, species, o.season),
      // (the snow on its twigs has their shape)
      ...(SNOWED.has(model) ? { snow: leafEntry(tokenOf(tokens?.snow ?? 'snow'), species, o.season) } : {}),
    },
  };
}

/** Trees that are built twig by twig: as many as stand nearest to where cameras and people are, up to so far (m). */
const NEAR_TREES = 8;
const NEAR = 15;

/**
 * Gives the plants of a plan that is made with PICTURES their leaves, and the trees near its cameras the finest
 * build. What has been settled already stays as it is.
 */
export function settleLeaves(plan: SetPlan): void {
  if (plan.params.leaves !== 'PICTURES') return;
  const season = (LEAF_SEASONS as readonly unknown[]).includes(plan.params.season)
    ? (plan.params.season as LeafSeason)
    : 'SUMMER';
  const eyes = plan.spots.map((s) => ({ at: s.at, by: s.kind === 'camera' ? 0 : 3 }));
  const trees: { piece: SetPiece; d: number }[] = [];
  for (const list of [plan.pieces, plan.scatters] as (SetPiece | SetScatter)[][])
    for (const p of list) {
      const dressed = dressPlant(p.model, p.params, p.tokens, { season, kind: plan.kind });
      if (!dressed) continue;
      p.params = dressed.params;
      p.tokens = dressed.tokens;
      if ('at' in p && p.params.detail !== 2 && Number(p.params.height ?? 0) > 2.5) {
        const d = Math.min(...eyes.map((e) => Math.hypot(p.at[0] - e.at[0], p.at[1] - e.at[1]) + e.by));
        trees.push({ piece: p, d: d - Number(p.params.radius ?? p.params.reach ?? 1) });
      }
    }
  trees.sort((a, b) => a.d - b.d || (a.piece.key < b.piece.key ? -1 : 1));
  trees.forEach(({ piece, d }, i) => {
    const near = d < NEAR && i < NEAR_TREES;
    const { detail: _, ...rest } = piece.params;
    piece.params = near ? rest : { ...rest, detail: 1 };
  });
}
