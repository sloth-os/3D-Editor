import type { HumanClip } from '../act/types';
import { IDLE_CLIPS } from './idles';
import { GESTURE_CLIPS } from './gestures';

export const HUMAN_CLIPS: readonly HumanClip[] = [...IDLE_CLIPS, ...GESTURE_CLIPS];
