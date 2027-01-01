import { z } from 'zod';
import { HABIT_STYLES, type CharacterHabit } from '../../character/habit-spec';
import { readModelRecord } from '../../character/model-record';
import { readCharacterSpec, type CharacterSpec } from '../../character/spec';
import { FILM_CHARACTER_PROP } from '../props';
import type { ActorMeta } from './rig';
import {
  cleanMix,
  joinMixes,
  MOST_STYLE,
  WALK_STYLE_DEFS,
  type StyleMix,
  type WalkStyle,
} from './gait-styles';

/*
 * How somebody always walks and stands (the `habit` of a film character's spec, else what age and build say), and what
 * a movement asks for over it.
 */

/** A style, or up to three together, as an operator takes it. */
export const styleParam = (what: string) =>
  z
    .union([z.enum(HABIT_STYLES), z.array(z.enum(HABIT_STYLES)).max(3)])
    .describe(`${what}: ${stylesInWords()}; or a list of up to three together (old and sad)`);

/** What `gait` of a movement says. */
export const GAIT_WORDS =
  'Gait: walk, run, trot, gallop, or auto (chosen from the speed and the kind). Or, for people, a clip to go by, by ' +
  'its name: a recorded walk, or a figure here that walks (one round of it, the feet on this path)';

export const stylesInWords = (): string =>
  Object.entries(WALK_STYLE_DEFS)
    .map(([k, d]) => `${k} (${d.about.slice(0, -1).replace(/^./, (c) => c.toLowerCase())})`)
    .join('; ');

export const styleAmountParam = z
  .number()
  .min(0)
  .max(MOST_STYLE)
  .describe('How much of the style: 0.5 a hint, 1 plain to see, 1.5 overdone; 0 none, also of their habit');

/** What one can say of a manner: a style, several, or how much of each. */
export type Styles = WalkStyle | readonly WalkStyle[] | StyleMix;

/** A mix of one amount of each named style, or of a mix by the amount. */
export function mixOf(styles: Styles | undefined, amount = 1): StyleMix {
  if (!styles) return {};
  const mix: StyleMix =
    typeof styles === 'string' || Array.isArray(styles)
      ? Object.fromEntries([styles as WalkStyle | WalkStyle[]].flat().map((s) => [s, 1]))
      : (styles as StyleMix);
  return cleanMix(Object.fromEntries(Object.entries(mix).map(([s, a]) => [s, a * amount])));
}

export interface Habit {
  walk: StyleMix;
  stance: StyleMix;
}

const NONE: Habit = { walk: {}, stance: {} };
const known = new Map<string, Habit>();

/** What age and build alone say of how a film character goes. */
function byBody(spec: Pick<CharacterSpec, 'species' | 'kind' | 'build'>): StyleMix {
  if (spec.species && spec.species !== 'person') return {};
  const weight = ((spec.build?.weight ?? 0) + (spec.build?.belly ?? 0)) / 2;
  return cleanMix({
    old: spec.kind === 'elder' ? 0.7 : 0,
    child: spec.kind === 'child' || spec.kind === 'toddler' ? 0.6 : 0,
    heavy: Math.min(0.6, 1.2 * (weight - 0.4)),
  });
}

/** How an actor walks and stands when nothing else is said. */
export function habitOf(meta: Pick<ActorMeta, 'film'>): Habit {
  if (!meta.film) return NONE;
  let h = known.get(meta.film);
  if (!h) {
    const spec = readCharacterSpec({ [FILM_CHARACTER_PROP]: meta.film });
    const model = spec ? null : readModelRecord(meta.film);
    const own: CharacterHabit = (spec ?? model)?.habit ?? {};
    const body = byBody(spec ?? { kind: model?.body.kind });
    const walk = own.walk || own.amount === 0 ? mixOf(own.walk, own.amount ?? 1) : body;
    h = { walk, stance: own.stance ? mixOf(own.stance, own.amount ?? 1) : walk };
    if (known.size > 256) known.clear();
    known.set(meta.film, h);
  }
  return h;
}

/** The manner of a walk: what it asks for over the habit of who walks; an amount of 0 is the plain walk. */
export function walkMix(meta: Pick<ActorMeta, 'film'>, style?: Styles, amount?: number): StyleMix {
  return amount === 0 ? {} : joinMixes(habitOf(meta).walk, mixOf(style, amount ?? 1));
}
