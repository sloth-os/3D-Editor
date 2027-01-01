import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearRenderedRecipes,
  mixFilm,
  renderRecipe,
  type ExportRenderDocument,
  type FilmListening,
  type PcmSound,
  type SceneDoc,
} from '@3d-editor/core';
import { exportScene } from '../helpers/video-fake-renderer';
import { answerFilm, type FilmListenRequest, type FilmUnheard } from '../../src/film/ask';
import { soundStore } from '../../src/render/sound-store';

/* The sounds of a film, kept between listenings (render/sound-store.ts). */

let dir: string;
let doc: SceneDoc;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'film-sounds-'));
  doc = exportScene({ shots: 3, frames: 48 }).doc;
  for (const [i, generator] of ['sfx.impact', 'ambience.wind', 'sfx.door'].entries()) {
    const sound = doc.addSound({
      name: generator,
      source: 'RECIPE',
      recipe: { generator, params: {}, seed: 1 },
      duration: 3,
    });
    const room = i === 2 ? { room: { type: 'HALL' as const, amount: 1 } } : {};
    doc.addStrip({ type: 'SOUND', sound, bus: 'EFFECTS', channel: i + 1, frame_start: i * 24, ...room });
  }
  clearRenderedRecipes();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const on = { version: '1', read: true, write: true };
const listen = (o: Partial<FilmListenRequest> = {}) =>
  answerFilm({ doc } as ExportRenderDocument, {
    ask: 'listen',
    what: {
      width: 0,
      until: Infinity,
      ffmpegPath: '/nonexistent/ffmpeg',
      dir,
      stopFile: path.join(dir, 'stop'),
      sounds: { dir, ...on },
      ...o,
    },
  }) as Promise<(FilmListening & { samples: number }) | FilmUnheard>;
/** Sample for sample. */
const same = (a: PcmSound, b: PcmSound): boolean =>
  a.rate === b.rate &&
  a.channels.length === b.channels.length &&
  a.channels.every((c, i) => c.length === b.channels[i].length && c.every((v, k) => v === b.channels[i][k]));
const files = () => readdirSync(path.join(dir, 'sounds')).sort();

describe('kept sounds', () => {
  it('are the same samples, dry and in a room, and made once', async () => {
    const plain = await mixFilm(doc);
    const make = () => {
      const s = soundStore({ dir, ...on });
      return { s, mixed: mixFilm(doc, { keep: s.keep }) };
    };
    const first = make();
    expect(same((await first.mixed).sound!, plain.sound!)).toBe(true);
    expect(first.s.stored).toBe(4);
    clearRenderedRecipes();
    const second = make();
    expect(same((await second.mixed).sound!, plain.sound!)).toBe(true);
    expect(second.s.stored).toBe(0);
  });

  it('are made anew by another version, when damaged, and where nothing can be written', () => {
    const recipe = { generator: 'sfx.impact', params: {}, seed: 1 };
    let made = 0;
    const ask = (o: object = {}) =>
      soundStore({ dir, ...on, ...o }).keep('a', () => {
        made++;
        return renderRecipe(recipe);
      });
    const sound = ask();
    expect(same(ask(), sound)).toBe(true);
    expect(made).toBe(1);
    ask({ version: '2' });
    expect(made).toBe(2);
    for (const f of files()) {
      const b = readFileSync(path.join(dir, 'sounds', f));
      b[b.length - 9] ^= 1;
      writeFileSync(path.join(dir, 'sounds', f), b);
    }
    expect(same(ask(), sound)).toBe(true);
    expect(made).toBe(3);
    // a file stands where the folder should be
    writeFileSync(path.join(dir, 'file'), '');
    expect(same(ask({ dir: path.join(dir, 'file') }), sound)).toBe(true);
    expect(made).toBe(4);
  });
});

describe('a listening without time', () => {
  it('answers what is ready and comes to its end in the next calls', async () => {
    const seen: number[] = [];
    let measured: FilmUnheard['measurement'] = null;
    for (let calls = 0; calls < 10; calls++) {
      clearRenderedRecipes();
      const r = await listen({ until: 0, ...(measured ? { measured } : {}) });
      if (!('ready' in r)) {
        expect(r.loudness).toEqual(((await listen()) as FilmListening).loudness);
        expect(seen.length).toBeGreaterThan(1);
        expect([...seen].sort((a, b) => a - b)).toEqual(seen);
        return;
      }
      seen.push(r.ready);
      measured = r.measurement ?? measured;
    }
    throw new Error(`never heard: ${seen.join(', ')}`);
  });

  it('goes through all of it where nothing can be kept for the next call', async () => {
    const r = await listen({ until: 0, sounds: undefined, measured: undefined });
    // only its level is found: the next call starts with it
    expect(r).toMatchObject({
      ready: 1,
      measurement: expect.objectContaining({ levels: expect.anything() }),
    });
    const measured = (r as FilmUnheard).measurement!;
    expect(await listen({ until: 0, sounds: undefined, measured })).toHaveProperty('samples');
  });
});
