import { OPERATOR_FIXED_BYTES, type Estimator, type OperatorCosts } from '../operators/memory-base';
import { base64Decode } from '../util/json';
import { DIRECTORY_BYTES, documentBytes } from './directory';

/*
 * What the operators of the library cost (operators/memory-base.ts OperatorCosts). Only operators/memory.ts
 * imports this module.
 */

/** Memory a document takes for each byte of its stored state: its records, their copies, and lists of numbers. */
const HELD_BYTES = 6;

const appended: Estimator = (_ctx, p) => {
  const data = typeof p.data === 'string' ? p.data : '';
  const packed = Math.floor((data.length * 3) / 4);
  // the directory of the archive, at its end, says how large the document is
  const tail = data.slice(-Math.ceil(DIRECTORY_BYTES / 3) * 4);
  let said = 0;
  try {
    said = documentBytes(base64Decode(tail));
  } catch {
    // not base64: the operator refuses it
  }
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
