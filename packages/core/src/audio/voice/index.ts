export { VOICES, VOICE_NAMES, type VoiceName } from './voices';
export { FEELINGS, DELIVERIES, type Feeling, type Delivery } from './feelings';
export { VOICE_NOISES, type VoiceNoise } from './noises';
export { planLine, type LineOptions, type VoicedLine } from './speak';
export { alignLine, LONGEST_ALIGNED, type AlignedLine } from './align';
export { SPEECH_LETTERS } from './text';
export { mannerOfWords, lineSeconds } from './saying';
export { MAX_SPOKEN_LINES } from './operators';
export {
  findVoice,
  LONGEST_RECORDING,
  METER_MARKS,
  NoTakeError,
  readyTake,
  TAKE_ROOM,
  TAKE_SPARE,
  takeNotes,
  type FoundVoice,
  type ReadyTake,
  type ReadyTakeOptions,
} from './takes';
export {
  heardSeconds,
  lineFileName,
  lineOfFileName,
  overPicture,
  timeForLine,
  voiceLines,
  type LineTake,
  type LineVoice,
  type VoiceLine,
} from './lines';
export { SPOKEN_LEVEL } from './voices';
