import { z } from 'zod';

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

const habitStyles = z.union([z.enum(HABIT_STYLES), z.array(z.enum(HABIT_STYLES)).max(3)]);

/** How a character always walks and stands. */
export const habitSchema = z
  .object({
    walk: habitStyles.optional().describe('How the character walks wherever nothing else is said'),
    stance: habitStyles.optional().describe('How it stands and sits (default: as it walks)'),
    amount: z
      .number()
      .min(0)
      .max(1.5)
      .optional()
      .describe('How much of it: 0.5 a hint, 1 (default), 1.5 overdone; 0: like anybody'),
  })
  .describe(
    'How the character walks and stands in every scene (default: what the kind and the build say: an elder walks ' +
      `like an old man, a child like a child, somebody very heavy like that): ${HABIT_STYLES.join(', ')}, or up to three of them`,
  );
export type CharacterHabit = z.infer<typeof habitSchema>;
