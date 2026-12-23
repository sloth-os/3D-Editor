import { describe, expect, it } from 'vitest';
import { SceneDoc, channelsOf, createFCurve, fcurveKey, insertKeyframe } from '@3d-editor/core';
import {
  NO_KEYS,
  choose,
  choosesAll,
  chosenColumns,
  dopeRows,
  extentOf,
  keyColumns,
  keyRefs,
  keysOf,
  opensByDefault,
  presentKeys,
  shiftedKeys,
  stretchTo,
} from '../src/ui/time/dope-rows';

/* The rows of the Dope Sheet and the sets of chosen keys, without a page. */

function scene() {
  const doc = SceneDoc.create();
  const id = doc.objectIds()[0];
  const curve = (index: number, keys: [number, number][]) => {
    let fc = createFCurve({ target_type: 'object', target_id: id, path: 'location', index });
    for (const [frame, value] of keys) fc = insertKeyframe(fc, frame, value);
    doc.setFCurve(fc);
    return fcurveKey(fc);
  };
  // x rests from 10 to 20, y moves then
  const x = curve(0, [
    [1, 0],
    [10, 2],
    [20, 2],
  ]);
  const y = curve(1, [
    [1, 0],
    [10, 0],
    [30, 5],
  ]);
  return { doc, id, x, y, rows: () => dopeRows(channelsOf(doc, [id]), opensByDefault) };
}

describe('rows', () => {
  it('list a summary, the object, its groups and their channels; closed groups hold theirs back', () => {
    const { doc, id, rows } = scene();
    expect(rows().map((r) => [r.kind, r.depth])).toEqual([
      ['summary', 0],
      ['object', 0],
      ['transform', 1],
      ['channel', 2],
      ['channel', 2],
    ]);
    const closed = dopeRows(channelsOf(doc, [id]), (g) => g.kind !== 'object');
    expect(closed.map((r) => r.kind)).toEqual(['summary', 'object']);
    expect(closed[1].channels).toHaveLength(2);
    expect(dopeRows([], () => true)).toEqual([]);
  });

  it('know where any of their channels has a key and where nothing moves', () => {
    const [summary, , , x, y] = scene().rows();
    expect(keyColumns(summary.channels)).toEqual({ frames: [1, 10, 20, 30], held: [false, false, false] });
    expect(keyColumns(x.channels)).toEqual({ frames: [1, 10, 20], held: [false, true] });
    expect(keyColumns(y.channels)).toEqual({ frames: [1, 10, 30], held: [true, false] });
  });
});

describe('chosen keys', () => {
  it('join, leave and change with a click, a box and a name', () => {
    const { x, y, rows } = scene();
    const [summary, , , rowX, rowY] = rows();
    const at10 = keysOf(summary.channels, (f) => f === 10);
    expect(keyRefs(at10)).toEqual([
      { fcurve: x, frame: 10 },
      { fcurve: y, frame: 10 },
    ]);
    let sel = choose(NO_KEYS, at10, 'set');
    sel = choose(sel, keysOf(rowY.channels), 'toggle');
    expect(extentOf(sel)).toEqual({ keys: 4, frames: [1, 10, 30], start: 1, end: 30 });
    // all of them are chosen: the same click takes them out
    sel = choose(sel, keysOf(rowY.channels), 'toggle');
    expect(keyRefs(sel)).toEqual([{ fcurve: x, frame: 10 }]);
    expect(choosesAll(sel, keysOf(rowX.channels))).toBe(false);
    expect(chosenColumns(summary.channels, sel)).toEqual({ all: [], some: [10] });
    expect(chosenColumns(rowX.channels, sel)).toEqual({ all: [10], some: [] });
    expect(choose(sel, at10, 'remove').size).toBe(0);
    expect(extentOf(NO_KEYS)).toBeNull();
  });

  it('are those that exist: keys others removed drop out', () => {
    const { doc, x, rows } = scene();
    const all = keysOf(rows()[0].channels);
    doc.removeFCurve(x);
    expect(extentOf(presentKeys(rows()[0].channels, all))).toMatchObject({ keys: 3, end: 30 });
  });

  it('stretch about their other end, at least a frame long and never the other way round', () => {
    const reach = { start: 10, end: 30 };
    const sel = new Map([['c', new Set([10, 20, 30])]]);
    const at = (edge: 'start' | 'end', to: number) => [
      ...shiftedKeys(sel, { ...stretchTo(reach, edge, to), round: true }).get('c')!,
    ];
    expect(at('end', 50)).toEqual([10, 30, 50]);
    expect(at('start', 20)).toEqual([20, 25, 30]);
    expect(at('end', -90)).toEqual([10, 11]);
    expect(at('start', 99)).toEqual([29, 30]);
  });
});
