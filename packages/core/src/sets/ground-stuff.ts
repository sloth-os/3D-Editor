import type { SetPlan } from './types';

/*
 * What land is made of. The ground of a place is one surface with a colour at every point. Where rock, sand,
 * earth or turf covers the open ground, its faces have a slot of their own: the colour is the same either way,
 * but a texture then fits what is painted there, and a step sounds like it.
 */

export type LandStuff = 'TURF' | 'LEAVES' | 'EARTH' | 'SAND' | 'STONE' | 'SNOW' | 'BOARDS';

/** What covers the open ground, by the slot of its faces. The slot of the open ground is 'ground'. */
export const COVERS = {
  ground_turf: 'TURF',
  ground_stone: 'STONE',
  ground_sand: 'SAND',
  ground_earth: 'EARTH',
} as const satisfies Record<string, LandStuff>;

export type GroundSlot = 'ground' | keyof typeof COVERS;

/** What the open ground of a kind of place is. */
export function openGround(kind: string, variant: string, season?: unknown): LandStuff {
  if (kind === 'SNOWFIELD' || season === 'WINTER') return 'SNOW';
  switch (kind) {
    case 'DESERT':
    case 'UNDERWATER':
    case 'SPACE':
      return 'SAND';
    case 'FOREST':
      return variant === 'AUTUMN' || season === 'AUTUMN' ? 'LEAVES' : 'TURF';
    case 'CITY_STREET':
    case 'CAVE':
      return 'STONE';
    case 'STAGE':
      return 'BOARDS';
    case 'COAST':
      return variant === 'BEACH' ? 'SAND' : variant === 'HARBOUR' ? 'STONE' : 'TURF';
    default:
      return 'TURF';
  }
}

/** The slot of what a paint of the ground lays over it, by the token of its colour. */
export function coverOf(token: string): GroundSlot {
  if (/^(?:rock|cliff|stone|cobble|cave|mesa)/.test(token)) return 'ground_stone';
  if (/^sand/.test(token)) return 'ground_sand';
  if (/^(?:path|bank|soil|mortar)/.test(token)) return 'ground_earth';
  if (/^(?:grass|moss)/.test(token)) return 'ground_turf';
  return 'ground';
}

/**
 * Gives the ground of a plan the slots it needs: what covers it with the stuff it is made of anyway is no cover,
 * and neither is a path or some grass in the snow.
 */
export function settleGround(plan: SetPlan, open: LandStuff): void {
  const s = plan.surfaces.find((q) => q.key === 'ground');
  if (!s || s.slots[0] !== 'ground') return;
  const slots = ['ground'];
  const to = s.slots.map((token, i) => {
    const stuff = COVERS[token as keyof typeof COVERS] as LandStuff | undefined;
    const same = i === 0 || stuff === open || (open === 'SNOW' && stuff !== 'STONE');
    if (same || !s.face_slots.includes(i)) return 0;
    slots.push(token);
    return slots.length - 1;
  });
  s.face_slots = s.face_slots.map((i) => to[i]);
  s.slots = slots;
  // the vertices carry the colours, as shares of one colour
  for (const token of slots) plan.palette[token] = plan.palette.ground;
}
