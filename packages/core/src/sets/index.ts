/** Sets: places planned and built in one step (docs/film-sets.md). */
export { SET_KINDS, planSet, type SetRequest } from './plan';
export type { SetKindDef, SetVariant } from './kinds/define';
export type { SetPlan, SetSpot, SetLayer } from './types';
export { SET_PALETTES, SET_PALETTE_NAMES, SET_TOKENS, hexLinear, linearHex } from './palette';
export { SET_PROPS } from './props';
export {
  listSets,
  pieceOf as setPiece,
  readSet,
  skyOfSet,
  writeSet,
  type SetInfo,
  type SetRecord,
  type WrittenSet,
} from './write';
export { LIGHT_RIGS, layRig, type LightRig, type RigLamp } from './light/rigs';
export { listRigs, type RigInfo, type RigRecord } from './light/rig-write';
export { sceneLit, type SceneLit } from './light/lit';
export {
  TIMES_OF_DAY as SET_TIMES_OF_DAY,
  TIME_OF_LIGHT,
  type TimeOfDay as SetTimeOfDay,
} from './light/times';
export {
  listHours,
  renewHours,
  writeHour,
  type HourRequest,
  type HourTarget,
  type WrittenHour,
} from './light/hours';
export { lightScene, type AutoOptions, type LitScene } from './light/auto';
export { ShotLightProbe, type MeasuredFace } from './light/measure';
export { requestOf as setRequestOf } from './request';
export { SET_LIGHTS } from './kinds/light';
export { filmGround } from './footing';
export { treadUnder, type GroundUnder, type Tread } from '../desk/characters/tread';
