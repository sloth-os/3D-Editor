import { OperatorError } from '../operators/context';
import { SET_KINDS, type SetRequest } from './plan';
import type { SetRecord } from './write';

const BASICS = ['size', 'season', 'density', 'age', 'mist', 'palette', 'leaves'] as const;

/** What a set was planned from, to plan it again. */
export function requestOf(
  set: SetRecord,
): Required<Pick<SetRequest, 'kind' | 'variant' | 'seed' | 'params'>> & SetRequest {
  const kind = SET_KINDS[set.info.kind];
  if (!kind)
    throw new OperatorError(
      `'${set.name}' is of a kind this version does not know (${set.info.kind})`,
      'FAILED',
    );
  const all = set.info.params;
  const own = Object.fromEntries(Object.entries(all).filter(([k]) => k in kind.schema.shape));
  return {
    kind: kind.id,
    variant: set.info.variant,
    seed: set.info.seed,
    ...(Object.fromEntries(BASICS.map((k) => [k, all[k]])) as Partial<SetRequest>),
    params: own,
  };
}
