export * from './spec';
export * from './presets';
export * from './character';
export {
  characterFromModel,
  modelFigures,
  modelOf,
  type ModelCharacter,
  type ModelFacts,
  type ModelFigure,
  type ModelOptions,
} from './model';
export { HAND_SHAPES, HAND_SHAPE_NAMES, type HandShape } from './hand-shape';
export { characterMeshes, type CharacterMaterial, type CharacterMeshes, type CharacterPart } from './build';
export {
  EXPRESSIONS,
  EXPRESSION_NAMES,
  FACE_CONTROLS,
  FACE_CONTROL_NAMES,
  expressionValues,
  visemeControls,
  type ExpressionName,
  type FaceControl,
  type FaceControlName,
  type FaceValues,
} from './face-controls';
export { FACE_KEYS } from './face-keys';
export { characterSkeleton, type CharacterSkeleton } from './skeleton';
export { wardrobeMeshes, type WardrobeMeshes, type WardrobePart } from './wardrobe';
export { USUAL_OUTFIT, WORN_PROP, outfitsOf, shownOutfit, wornWith } from './worn';
export { clothesNamed, meantToWear, outfitNamed, type MeantToWear } from './outfits';
export { whereWorn } from './wears';
export { READY_OUTFITS, type ReadyOutfit } from './ready-outfits';
export * from './face-actions';
export { FACE_EVENT_LIMIT, FILM_FACE_PROP, faceEvents } from './face-curves';
export {
  FaceTimeline,
  eventEnd,
  type BlinkEvent,
  type ExpressionEvent,
  type FaceEvent,
  type IdleEvent,
  type KeyEvent,
  type SpeechEvent,
} from './face-track';
export { SPOKEN_TEXT_LIMIT, speechCues } from './speech-text';
export { knownPoses, type KnownPose } from './known-poses';
export { beings, creatureIn, describedCharacterSpec, kindInWords } from './described';
export { sexOf, sexOfName } from './he-she';
export { randomCharacterSpec } from './random';
export { COATS, SPECIES, SPECIES_FORMS, type CoatPattern, type Species, type SpeciesForm } from './species';
