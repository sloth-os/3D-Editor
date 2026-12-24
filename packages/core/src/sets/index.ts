/** Sets: places planned and built in one step (docs/film-sets.md). */
export { SET_KINDS, planSet, type SetRequest } from './plan';
export type { SetKindDef, SetVariant } from './kinds/define';
export type { SetPlan, SetSpot, SetLayer } from './types';
export { SET_PALETTES, SET_PALETTE_NAMES, SET_TOKENS } from './palette';
export { SET_PROPS } from './props';
export {
  listSets,
  readSet,
  skyOfSet,
  writeSet,
  type SetInfo,
  type SetRecord,
  type WrittenSet,
} from './write';
