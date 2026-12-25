export * from './spec';
export * from './presets';
export * from './character';
export { HAND_SHAPES, HAND_SHAPE_NAMES, type HandShape } from './hand-shape';
export { characterMeshes, type CharacterMaterial, type CharacterMeshes, type CharacterPart } from './build';
export {
  EXPRESSIONS,
  EXPRESSION_NAMES,
  FACE_CONTROLS,
  FACE_CONTROL_NAMES,
  visemeControls,
  type ExpressionName,
  type FaceControl,
  type FaceControlName,
  type FaceValues,
} from './face-controls';
export { FACE_KEYS } from './face-keys';
export * from './face-actions';
export { FACE_EVENT_LIMIT, FILM_FACE_PROP, faceEvents } from './face-curves';
export {
  FaceTimeline,
  type BlinkEvent,
  type ExpressionEvent,
  type FaceEvent,
  type IdleEvent,
  type KeyEvent,
  type SpeechEvent,
} from './face-track';
export { SPOKEN_TEXT_LIMIT, speechCues } from './speech-text';
export { knownPoses, type KnownPose } from './known-poses';
export { randomCharacterSpec } from './random';
export { COATS, SPECIES, SPECIES_FORMS, type CoatPattern, type Species, type SpeciesForm } from './species';
