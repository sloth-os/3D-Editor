import type { HumanClip } from '../act/types';
import { IDLE_CLIPS } from './idles';
import { GESTURE_CLIPS } from './gestures';
import { TALK_CLIPS } from './talks';
import { FEELING_CLIPS } from './feelings';
import { STANCE_CLIPS } from './stances';
import { ACTION_CLIPS } from './actions';

export const HUMAN_CLIPS: readonly HumanClip[] = [
  ...IDLE_CLIPS,
  ...TALK_CLIPS,
  ...GESTURE_CLIPS,
  ...FEELING_CLIPS,
  ...STANCE_CLIPS,
  ...ACTION_CLIPS,
];
