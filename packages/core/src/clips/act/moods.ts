import type { ExpressionName } from '../../character/face-controls';
import type { StyleMix } from '../../desk/characters/gait-styles';

/** What a feeling does to the whole body, standing and walking; feelings that stay in the face are left out. */
export const MOOD_STYLES: Readonly<Partial<Record<ExpressionName, StyleMix>>> = {
  joy: { happy: 0.8 },
  laugh: { happy: 1 },
  content: { happy: 0.3 },
  sad: { sad: 0.95 },
  crying: { sad: 1.25 },
  anger: { angry: 0.85 },
  rage: { angry: 1.25 },
  fear: { afraid: 0.8 },
  terror: { afraid: 1.3 },
  disgust: { afraid: 0.3 },
  smug: { proud: 0.8 },
  tired: { tired: 0.95 },
  sleepy: { tired: 1.1 },
  yawn: { tired: 0.8 },
  love: { happy: 0.45 },
  pain: { tired: 0.5, sad: 0.4 },
  determined: { proud: 0.35, angry: 0.35 },
  embarrassed: { sad: 0.45, afraid: 0.3 },
  proud: { proud: 1 },
  bored: { tired: 0.65 },
  shy: { sad: 0.35, afraid: 0.4 },
  mischief: { happy: 0.35 },
  relief: { happy: 0.25, tired: 0.25 },
  dizzy: { drunk: 0.7 },
};

/** The styles of a feeling that is shown by an amount. */
export const moodMix = (mood: ExpressionName, amount = 1): StyleMix =>
  Object.fromEntries(Object.entries(MOOD_STYLES[mood] ?? {}).map(([s, a]) => [s, a * amount]));
