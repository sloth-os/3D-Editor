import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SceneDoc,
  StateUnreadable as CoreStateUnreadable,
  packDeskState,
  stageBrief,
  unpackDeskState,
  type SceneBrief,
} from '@3d-editor/core';
import {
  StateUnreadable,
  decodeDeskState,
  encodeDeskState,
  newLineage,
  readLineage,
  restorePlan,
  writeLineage,
} from '../src/embed/state';

/*
 * The desk state between the server and the browser: a state the server packs (core's packDeskState,
 * gzip with fflate, as desk_state_export writes it) decodes with the browser's decodeDeskState, with
 * DecompressionStream and with the script where the browser has none, to the same document and
 * lineage; one the browser encodes (CompressionStream, or uncompressed) unpacks with core's
 * unpackDeskState (desk_state_import). The pieces the browser re-exports are core's own (one
 * StateUnreadable class), and a state of a server staging replaces a local copy of another staging.
 */

const BRIEF = (): SceneBrief =>
  structuredClone(
    JSON.parse(readFileSync(resolve(__dirname, 'fixtures/desk-protocol/open.json'), 'utf8')).scene,
  );

/** A document staged from the example brief with `lineage`, as desk_stage_brief stages it. */
function stagedDoc(lineage: string): SceneDoc {
  const doc = SceneDoc.create({ empty: true });
  doc.transact(() => {
    stageBrief(doc, BRIEF());
    writeLineage(doc, lineage);
  });
  return doc;
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the desk state between the server (core) and the browser', { timeout: 30_000 }, () => {
  it('a state core packs decodes in the browser, with and without DecompressionStream', async () => {
    const lineage = newLineage();
    const doc = stagedDoc(lineage);
    const update = Y.encodeStateAsUpdate(doc.ydoc);
    const header = { sceneId: BRIEF().id, lineage, shots: 2, deskVersion: 'server' };
    const data = packDeskState(update, header);
    // the same document, the same bytes (fflate, no time)
    expect(same(packDeskState(update, header), data)).toBe(true);
    const given = { format: '3d-editor.desk-state', version: 1, data };
    const read = await decodeDeskState(given, BRIEF().id);
    expect(read.lineage).toBe(lineage);
    expect(read.header).toEqual({ ...header, updateBytes: update.length });
    expect(same(read.update, update)).toBe(true);
    expect(readLineage(SceneDoc.fromUpdate(read.update))).toBe(lineage);
    // a browser without DecompressionStream unpacks it with the script
    vi.stubGlobal('DecompressionStream', undefined);
    const js = await decodeDeskState({ ...given, data: data.slice().buffer }, BRIEF().id);
    expect(same(js.update, update)).toBe(true);
    // a server staging replaces a browser's copy of another staging, and merges with its own
    expect(restorePlan({ lineage: read.lineage }, { staged: true, lineage: newLineage() })).toBe('replace');
    expect(restorePlan({ lineage: read.lineage }, { staged: true, lineage })).toBe('merge');
  });

  it('a state the browser encodes unpacks with core, gzipped or not', async () => {
    const lineage = newLineage();
    const update = Y.encodeStateAsUpdate(stagedDoc(lineage).ydoc);
    const header = { sceneId: BRIEF().id, lineage, shots: 2, deskVersion: 'browser' };
    for (const compress of [true, false]) {
      const state = await encodeDeskState(update, header, { compress });
      const read = unpackDeskState(state);
      expect(read.lineage).toBe(lineage);
      expect(read.header).toEqual({ ...header, updateBytes: update.length });
      expect(same(read.update, update)).toBe(true);
      // as its data's bytes too, for its own scene only
      expect(same(unpackDeskState(new Uint8Array(state.data), { sceneId: BRIEF().id }).update, update)).toBe(
        true,
      );
      expect(() => unpackDeskState(state, { sceneId: 'clp_other' })).toThrow(
        /the desk state belongs to scene 'clp_0123456789abcdef', not 'clp_other'/,
      );
    }
    // the browser's errors are core's
    expect(StateUnreadable).toBe(CoreStateUnreadable);
    await expect(
      decodeDeskState({ format: '3d-editor.desk-state', version: 1, data: new Uint8Array(3) }, BRIEF().id),
    ).rejects.toBeInstanceOf(CoreStateUnreadable);
  });

  it('core refuses what the browser refuses: another lineage in the header, a document of another scene', async () => {
    const lineage = newLineage();
    const update = Y.encodeStateAsUpdate(stagedDoc(lineage).ydoc);
    const mismatch = packDeskState(update, {
      sceneId: BRIEF().id,
      lineage: 'other',
      shots: 2,
      deskVersion: 'x',
    });
    expect(() => unpackDeskState(mismatch)).toThrow(/header does not match its scene/);
    await expect(
      decodeDeskState({ format: '3d-editor.desk-state', version: 1, data: mismatch }, BRIEF().id),
    ).rejects.toThrow(/header does not match its scene/);
    const foreign = packDeskState(update, { sceneId: 'clp_other', lineage, shots: 2, deskVersion: 'x' });
    expect(() => unpackDeskState(foreign)).toThrow(/holds no staging of this scene/);
    await expect(
      decodeDeskState({ format: '3d-editor.desk-state', version: 1, data: foreign }, 'clp_other'),
    ).rejects.toThrow(/holds no staging of this scene/);
  });
});
