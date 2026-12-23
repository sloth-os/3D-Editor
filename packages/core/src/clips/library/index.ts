import type { HumanClip } from '../act/types';
import { IDLE_CLIPS } from './idles';
import { GESTURE_CLIPS } from './gestures';
import { TALK_CLIPS } from './talks';
import { FEELING_CLIPS } from './feelings';
import { STANCE_CLIPS } from './stances';
import { ACTION_CLIPS } from './actions';
import { STORY_CLIPS } from './story';
import { MORE_CLIPS } from './more';

export const HUMAN_CLIPS: readonly HumanClip[] = [
  ...IDLE_CLIPS,
  ...TALK_CLIPS,
  ...GESTURE_CLIPS,
  ...FEELING_CLIPS,
  ...STANCE_CLIPS,
  ...ACTION_CLIPS,
  ...STORY_CLIPS,
  ...MORE_CLIPS,
];
