import type { LookCorrection } from '../doc/types';

/**
 * The corrections a shot ends up with: those of the film, its scene and its own, one after the other. One with a
 * name that is there already takes the place of the other.
 */
export function stackCorrections(
  ...lists: (readonly LookCorrection[] | null | undefined)[]
): LookCorrection[] | undefined {
  const all = new Map<string, LookCorrection>();
  for (const list of lists) for (const c of Array.isArray(list) ? list : []) all.set(c.name, c);
  return all.size ? [...all.values()] : undefined;
}
