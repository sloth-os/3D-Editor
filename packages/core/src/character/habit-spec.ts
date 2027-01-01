/* The names of the ways somebody can walk and stand (desk/characters/gait-styles.ts has their numbers). */

export const HABIT_STYLES = [
  'old',
  'child',
  'tired',
  'sad',
  'proud',
  'angry',
  'happy',
  'sneaky',
  'limp',
  'drunk',
  'heavy',
  'march',
  'skip',
  'light',
  'cold',
  'afraid',
] as const;
export type HabitStyle = (typeof HABIT_STYLES)[number];

/** How a character always walks and stands. */
export interface CharacterHabit {
  walk?: HabitStyle | HabitStyle[];
  stance?: HabitStyle | HabitStyle[];
  amount?: number;
}
