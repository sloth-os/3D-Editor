import { OPERATOR_FIXED_BYTES, type Estimator, type OperatorCosts } from '../operators/memory-base';
import type { OperatorContext } from '../operators/context';
import { base64Decode } from '../util/json';
import { DIRECTORY_BYTES, documentBytes } from './directory';

/*
 * What the operators of the library cost (operators/memory-base.ts OperatorCosts). Only operators/memory.ts
 * imports this module.
 */

/** Memory a document takes for each byte of its stored state: its records, their copies, and lists of numbers. */
const HELD_BYTES = 6;

/** How large the file of a run is, and the document in it: read from its end, without unpacking it. */
function sizes(ctx: OperatorContext, p: Record<string, unknown>): { packed: number; said: number } {
  const { attached } = ctx;
  if (attached) return { packed: attached.length, said: documentBytes(attached.subarray(-DIRECTORY_BYTES)) };
  const data = typeof p.data === 'string' ? p.data : '';
  const packed = Math.floor((data.length * 3) / 4);
  // the directory of the archive, at its end, says how large the document is
  const tail = data.slice(-Math.ceil(DIRECTORY_BYTES / 3) * 4);
  try {
    return { packed, said: documentBytes(base64Decode(tail)) };
  } catch {
    // not base64: the operator refuses it
    return { packed, said: 0 };
  }
}

const appended: Estimator = (ctx, p) => {
  const { packed, said } = sizes(ctx, p);
  const document = Math.max(packed, said);
  return {
    bytes: OPERATOR_FIXED_BYTES + packed + document * (1 + 2 * HELD_BYTES),
    faces: 0,
    addedStoredBytes: document,
    lower: 'the number of things (`things`): one after the other',
  };
};

export const LIBRARY_COSTS: OperatorCosts = {
  estimates: { 'library.append': appended, 'library.update': appended },
  unestimated: [{ match: 'library.things', reason: 'reads names and numbers of what there is' }],
  boundedGrowth: {},
};
