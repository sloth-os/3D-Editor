import { CASTLE } from './kinds/castle';
import { CAVE } from './kinds/cave';
import { UNDERWATER } from './kinds/undersea';
import { SPACE } from './kinds/space';
import { STAGE } from './kinds/stage';
import { DESERT } from './kinds/desert';
import { SNOWFIELD } from './kinds/snow';
import { CITY_STREET } from './kinds/city';
import { COAST } from './kinds/coast';
import { FOREST } from './kinds/forest';
import { INTERIOR } from './kinds/interior';
import { MEADOW } from './kinds/meadow';
import { MOUNTAIN_VALLEY } from './kinds/mountain';
import { VILLAGE_STREET } from './kinds/village';
import type { SetBasics, SetKindDef } from './kinds/define';
import { openGround, settleGround } from './ground-stuff';
import { settleLeaves, type LeafWay } from './leaves';
import type { SetPlan } from './types';

/*
 * The planner of the sets: a kind, parameters and a seed in, a plan out. Pure: the same input always
 * gives the same plan.
 */

/** The kinds of sets by id. */
export const SET_KINDS: Readonly<Record<string, SetKindDef>> = {
  FOREST,
  VILLAGE_STREET,
  INTERIOR,
  MEADOW,
  MOUNTAIN_VALLEY,
  COAST,
  CITY_STREET,
  CASTLE,
  SNOWFIELD,
  DESERT,
  CAVE,
  UNDERWATER,
  SPACE,
  STAGE,
};

/** What a set is planned from; everything but the kind has a default (its variant's, then its kind's). */
export interface SetRequest {
  kind: string;
  variant?: string;
  seed?: number;
  size?: number;
  season?: SetBasics['season'];
  density?: number;
  age?: number;
  mist?: number;
  palette?: string | readonly string[];
  /** Leaves as pictures of twigs or as brush strokes; default: strokes. */
  leaves?: LeafWay;
  /** The kind's own parameters. */
  params?: Record<string, unknown>;
}

/** Plans a set. Parameters have to be valid: the operators check them (z.ZodError otherwise). */
export function planSet(r: SetRequest): SetPlan {
  const kind = SET_KINDS[r.kind];
  if (!kind) throw new Error(`no kind of set "${r.kind}"`);
  const variant = r.variant && kind.variants[r.variant] ? r.variant : Object.keys(kind.variants)[0];
  const v = kind.variants[variant];
  const pick = <K extends 'size' | 'season' | 'density' | 'age' | 'mist'>(key: K): SetBasics[K] =>
    (r[key] ?? v.basics?.[key] ?? kind.basics[key]) as SetBasics[K];
  const basics: SetBasics = {
    variant,
    seed: r.seed ?? 1,
    size: Math.min(kind.size[1], Math.max(kind.size[0], pick('size'))),
    season: pick('season'),
    density: pick('density'),
    age: pick('age'),
    mist: pick('mist'),
    palette: r.palette ?? v.basics?.palette ?? 'NATURAL',
  };
  const own = kind.schema.parse({ ...v.params, ...r.params });
  const plan = kind.plan(basics, own);
  plan.kind = kind.id;
  settleGround(plan, openGround(kind.id, variant, basics.season));
  if (r.leaves === 'PICTURES') plan.params = { ...plan.params, leaves: r.leaves };
  settleLeaves(plan);
  return plan;
}
