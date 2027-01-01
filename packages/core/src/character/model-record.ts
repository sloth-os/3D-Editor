import { z } from 'zod';
import { HUMANOID_KINDS } from '../desk/characters/types';
import type { HumanoidKind, HumanoidMarks } from '../desk/characters/mannequin';
import type { ModelBody } from './model-body';
import { OperatorError } from '../operators/context';
import { habitSchema, type CharacterHabit } from './habit-spec';
import { FIVE } from './skeleton';

/*
 * What the film keeps of a figure that came from another program, in the custom property its own characters
 * keep their spec in: what was measured of its body, and which parts of a face it can move.
 */

export interface ModelRecord {
  /** Name of what it was made of. */
  of: string;
  body: ModelBody;
  /** The channels of a face (shape keys of its head, 'bone:channel') that move something in it. */
  face: string[];
  /** How it always walks and stands (default: by its kind). */
  habit?: CharacterHabit;
}

const num = z.number().finite();
const place = z.tuple([num, num, num]);
const rows = z
  .array(z.tuple([num, num, num, num]))
  .min(2)
  .max(32);
const MARKS = [
  ...([
    'headH',
    'chin',
    'neckTop',
    'neckBase',
    'hipZ',
    'spineZ',
    'chestZ',
    'shZ',
    'elbowZ',
    'wristZ',
  ] as const),
  ...(['tipZ', 'kneeZ', 'ankleZ', 'T', 'shX', 'hipX', 'heelY', 'ballY', 'toeY'] as const),
] satisfies (keyof HumanoidMarks)[];

const recordSchema = z.object({
  model: z.literal(1),
  of: z.string(),
  kind: z.enum(HUMANOID_KINDS as unknown as [HumanoidKind, ...HumanoidKind[]]),
  height: num.positive(),
  marks: z.object(Object.fromEntries(MARKS.map((k) => [k, num])) as Record<keyof HumanoidMarks, typeof num>),
  back: z.object({ spine: num, chest: num, neck: num, head: num, arm: num }),
  collar: place,
  fingers: z.array(
    z.object({
      finger: z.enum(FIVE.map((f) => f.finger) as [string, ...string[]]),
      base: place,
      lengths: place,
      radius: z.tuple([num, num]),
    }),
  ),
  torso: rows,
  neck: rows,
  arm: rows,
  leg: rows,
  places: z.object({ eye: place, eyeR: num, nose: place, mouth: place, ear: place, jaw: place.optional() }),
  face: z.array(z.string()),
  habit: habitSchema.optional(),
});

/** The record as the custom property holds it. */
export function writeModelRecord(r: ModelRecord): string {
  const text = stringOf(r);
  if (!readModelRecord(text))
    throw new OperatorError(
      `The body of '${r.of}' could not be measured: its meshes have to cover head, trunk, arms and legs`,
      'FAILED',
    );
  return text;
}

function stringOf(r: ModelRecord): string {
  const { kind, height, marks, back, collar, fingers, torso, neck, arm, leg, face } = r.body;
  const own = fingers.map(({ finger, base, lengths, radius }) => ({ finger, base, lengths, radius }));
  return JSON.stringify({
    ...{ model: 1, of: r.of, kind, height, marks, back, collar, fingers: own },
    ...{ torso, neck, arm, leg, places: face, face: r.face },
    ...(r.habit ? { habit: r.habit } : {}),
  });
}

/** What the property of a film character says of a model; null when it is one of the film's own, or not readable. */
export function readModelRecord(text: unknown): ModelRecord | null {
  if (typeof text !== 'string' || !text.includes('"model"')) return null;
  let parsed;
  try {
    parsed = recordSchema.safeParse(JSON.parse(text));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  const { model: _m, of, face, places, fingers, habit, ...body } = parsed.data;
  const plans = FIVE.map((usual) => {
    const own = fingers.find((f) => f.finger === usual.finger);
    return own ? { ...usual, base: own.base, lengths: own.lengths, radius: own.radius } : { ...usual };
  });
  return { of, face, body: { ...body, fingers: plans, face: places }, ...(habit ? { habit } : {}) };
}
