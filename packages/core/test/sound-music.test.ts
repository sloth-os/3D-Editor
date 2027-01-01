import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  INSTRUMENTS,
  MOODS,
  SceneDoc,
  STINGS,
  chordOf,
  clearRenderedRecipes,
  compose,
  createEditorState,
  createOperatorRegistry,
  measureLoudness,
  moodOfWords,
  renderRecipe,
  setShots,
  type OperatorContext,
  type Score,
  type ScoreOptions,
} from '../src';
import { pitchClass, voiced } from '../src/audio/music/theory';

const options = (more: Partial<ScoreOptions> = {}): ScoreOptions => ({
  seconds: 32,
  mood: 'TENDER',
  energy: -1,
  tempo: 0,
  key: 'C',
  density: 0.5,
  players: 'MOOD',
  lead: 'MOOD',
  theme: 1,
  hits: [],
  sections: [],
  ending: 'RESOLVE',
  ...more,
});
const barAt = (s: Score, t: number) => s.bars.find((b) => t >= b.at - 0.03 && t < b.at + b.seconds - 0.03);

describe('chords', () => {
  it('reads roman numerals', () => {
    expect(chordOf('I').tones).toEqual([0, 4, 7]);
    expect(chordOf('vi7').tones).toEqual([9, 0, 4, 7]);
    expect(chordOf('V/3')).toMatchObject({ tones: [7, 11, 2], bass: 11 });
    expect(chordOf('bVII').tones).toEqual([10, 2, 5]);
    expect(chordOf('#ivo').tones).toEqual([6, 9, 0]);
    expect(() => chordOf('H')).toThrow('no chord');
  });

  it('leads its voices by small steps', () => {
    let before = voiced(60, chordOf('I'), 4, null, 52, 74);
    for (const name of ['vi', 'IV', 'V7', 'I']) {
      const next = voiced(60, chordOf(name), 4, before, 52, 74);
      const moves = next.map((p, i) => Math.abs(p - before[i]));
      expect(Math.max(...moves), name).toBeLessThanOrEqual(5);
      expect(new Set(next).size).toBe(4);
      before = next;
    }
  });
});

describe('composing', () => {
  it('writes every mood without a wrong note on a strong beat, in the ranges of its instruments', () => {
    for (const mood of MOODS)
      for (const theme of [1, 2, 5]) {
        const s = compose(options({ mood, theme }), theme);
        expect(s.notes.length, mood).toBeGreaterThan(12);
        const melody = s.notes.filter((n) => n.role === 'MELODY');
        expect(melody.length, mood).toBeGreaterThan(5);
        for (const n of s.notes) {
          expect(Number.isFinite(n.at) && n.at >= 0 && n.at < s.seconds).toBe(true);
          const { range } = INSTRUMENTS[n.part];
          if (range)
            expect(n.pitch >= range[0] && n.pitch <= range[1], `${mood} ${n.part} ${n.pitch}`).toBe(true);
        }
        for (const n of melody) {
          const bar = barAt(s, n.at);
          if (!bar || (s.rest !== null && n.at > s.rest - 0.03)) continue;
          if (Math.abs(n.at - bar.at) > 0.04) continue;
          // the key is C: pitch classes are the chord's own
          expect(chordOf(bar.chord).tones, `${mood} ${theme} at ${n.at}`).toContain(pitchClass(n.pitch));
        }
      }
  });

  it('brings its motif back, and the same one in another mood', () => {
    const rhythm = (s: Score, phrase: number) => {
      const bars = s.bars.filter((b) => b.section === 0 && b.phrase === phrase);
      return s.notes
        .filter(
          (n) =>
            n.role === 'MELODY' && n.at > bars[0].at - 0.05 && n.at < bars[1].at + bars[1].seconds - 0.05,
        )
        .map((n) => Math.abs(Math.round((n.at - bars[0].at) / (bars[0].seconds / 8))));
    };
    const s = compose(options({ seconds: 48 }), 3);
    expect(rhythm(s, 1)).toEqual(rhythm(s, 0));
    expect(compose(options({ mood: 'TENSE' }), 9).motif).toEqual(s.motif);
    expect(compose(options({ theme: 2 }), 3).motif).not.toEqual(s.motif);
  });

  it('puts accents, changes of mood and the last chord on the exact second', () => {
    const s = compose(
      options({
        seconds: 40,
        hits: [9.37, 21.5],
        sections: [
          { at: 0, mood: 'TENSE' },
          { at: 14.21, mood: 'SILENCE' },
          { at: 17, mood: 'WONDER', energy: 0.8 },
        ],
      }),
      1,
    );
    for (const at of [9.37, 17, 21.5])
      expect(
        s.bars.some((b) => Math.abs(b.at - at) < 1e-6),
        String(at),
      ).toBe(true);
    for (const at of [9.37, 21.5])
      expect(s.notes.filter((n) => n.role === 'ACCENT' && n.at === at).length).toBeGreaterThan(3);
    expect(s.notes.some((n) => n.at > 14.22 && n.at < 16.9 && n.role !== 'ACCENT')).toBe(false);
    for (const n of s.notes) if (n.at < 14.2) expect(n.until).toBe(14.21);
    // home: the bass has the tonic, and everything dies away with the piece
    const bass = s.notes.filter((n) => n.at === s.rest && n.role === 'BASS');
    expect(bass.map((n) => pitchClass(n.pitch))).toEqual([0]);
    // the pace stays near the mood's own
    for (const b of s.bars.filter((x) => x.mood === 'WONDER' && x.beats === 4 && x.at < s.rest! - 9))
      expect(Math.abs(Math.log(240 / b.seconds / 84))).toBeLessThan(0.3);
  });

  it('copes with the shortest piece, crowded accents and sections, and nothing but silence', () => {
    for (const seconds of [3, 3.4, 5, 7])
      for (const mood of ['CHASE', 'LULLABY', 'SAD'] as const) {
        const s = compose(options({ seconds, mood }), 1);
        expect(s.notes.length).toBeGreaterThan(2);
      }
    const crowded = compose(
      options({
        seconds: 10,
        hits: Array.from({ length: 40 }, (_, i) => i * 0.25),
        sections: Array.from({ length: 20 }, (_, i) => ({ at: i / 2, mood: MOODS[i % 16] })),
      }),
      1,
    );
    expect(crowded.notes.every((n) => Number.isFinite(n.at) && n.seconds > 0)).toBe(true);
    expect(compose(options({ sections: [{ at: 0, mood: 'SILENCE' }] }), 1).notes).toEqual([]);
  });
});

describe('music.score and music.sting', () => {
  const recipe = (params: Record<string, unknown>, seed = 1) => ({ generator: 'music.score', params, seed });

  it('is as long as asked, dies away at its end, and is no louder than music under dialogue', () => {
    const s = renderRecipe(recipe({ seconds: 12.5, mood: 'WONDER' }));
    expect(s.channels).toHaveLength(2);
    expect(s.channels[0].length).toBe(12.5 * 48000);
    const m = measureLoudness(s);
    expect(m.integrated).toBeGreaterThan(-29);
    expect(m.integrated).toBeLessThan(-18);
    const rms = (from: number, to: number) => {
      let sum = 0;
      for (let i = from * 48000; i < to * 48000; i++) sum += s.channels[0][i] ** 2;
      return 10 * Math.log10(sum / ((to - from) * 48000));
    };
    expect(rms(12.25, 12.5)).toBeLessThan(rms(5, 8) - 15);
  });

  it('closes a quiet piece softly: the last chord is not louder than the piece was', () => {
    for (const mood of ['TENDER', 'LULLABY', 'MYSTERIOUS']) {
      const x = renderRecipe({ generator: 'music.score', params: { mood, seconds: 20 }, seed: 1 })
        .channels[0];
      const loudest = (from: number, to: number) => {
        let most = 0;
        for (let at = from; at + 19200 <= to; at += 2400) {
          let sum = 0;
          for (let i = at; i < at + 19200; i++) sum += x[i] * x[i];
          most = Math.max(most, sum);
        }
        return 10 * Math.log10(most);
      };
      const end = Math.round(x.length * 0.78);
      expect(loudest(end, x.length) - loudest(0, end), mood).toBeLessThan(2.5);
    }
  });

  it('is the same for the same seed and another piece for another', () => {
    const p = { seconds: 5, mood: 'PLAYFUL' };
    const a = renderRecipe(recipe(p)).channels[1].slice();
    clearRenderedRecipes();
    expect(Buffer.from(renderRecipe(recipe(p)).channels[1].buffer).equals(Buffer.from(a.buffer))).toBe(true);
    expect(renderRecipe(recipe(p, 2)).channels[1].some((v, i) => v !== a[i])).toBe(true);
  });

  it('is silent where a section says so', () => {
    const s = renderRecipe(
      recipe({
        seconds: 10,
        mood: 'TENSE',
        sections: [
          { at: 3, mood: 'SILENCE' },
          { at: 6, mood: 'TENDER' },
        ],
      }),
    );
    let top = 0;
    for (let i = Math.round(4.9 * 48000); i < 5.8 * 48000; i++)
      top = Math.max(top, Math.abs(s.channels[0][i]));
    expect(top).toBeLessThan(0.003);
  });

  it('differs from film to film in more than its motif', () => {
    const pieces = [1, 2, 3, 4, 5, 6, 7, 8].map((theme) =>
      compose(options({ key: 'AUTO', seconds: 40, theme }), 1),
    );
    const many = (f: (s: Score) => unknown) => new Set(pieces.map(f)).size;
    expect(many((s) => s.key)).toBeGreaterThan(3);
    expect(many((s) => s.tempo)).toBeGreaterThan(3);
    expect(many((s) => s.notes.find((n) => n.role === 'MELODY')!.part)).toBe(3);
    // the same theme in another mood is known again by its key
    const other = compose(options({ key: 'AUTO', mood: 'SAD', seconds: 40 }), 1);
    expect(other.key).toBe(pieces[0].key);
  });

  it('leaves the melody alone at the end of a wave', () => {
    const s = compose(options({ seconds: 60, mood: 'TENSE', energy: 0.5 }), 1);
    const ends = s.bars.filter((b) => b.phrase % 4 === 3 && b.count > 2 && b.place === b.count - 1);
    expect(ends.length).toBeGreaterThan(0);
    const [b] = ends;
    const over = s.notes.filter(
      (n) =>
        n.role !== 'MELODY' && n.at < b.at + b.seconds * 0.9 && n.at + n.seconds > b.at + b.seconds * 0.65,
    );
    expect(over).toEqual([]);
  });

  it('begins with few, grows to a height and comes to rest', () => {
    for (const mood of ['TENDER', 'TENSE', 'PLAYFUL', 'ADVENTUROUS']) {
      const s = renderRecipe({ generator: 'music.score', params: { mood, seconds: 60, theme: 5 }, seed: 1 });
      const level = (a: number, b: number) =>
        measureLoudness({
          rate: 48000,
          channels: s.channels.map((c) => c.subarray(a * 48000, b * 48000)),
        }).integrated;
      const parts = [0, 1, 2, 3, 4].map((k) => level(k * 12, k * 12 + 12));
      expect(Math.max(...parts.slice(1)) - parts[0], mood).toBeGreaterThan(1.5);
      expect(parts.indexOf(Math.max(...parts)), mood).toBeGreaterThan(0);
    }
  });

  it('has its instruments in tune and heard', () => {
    // a fifth apart they beat against no partial: the level alone shows a note that is missing
    for (const kind of STINGS) {
      const s = renderRecipe({ generator: 'music.sting', params: { kind, tail: 1.5 }, seed: 1 });
      expect(measureLoudness(s).momentary, kind).toBeGreaterThan(-24);
      expect(s.accent).toBeLessThan(s.channels[0].length / 48000);
    }
    const riser = renderRecipe({ generator: 'music.sting', params: { kind: 'RISER', lead: 4 }, seed: 1 });
    expect(riser.accent).toBe(4);
  });
});

describe('sound.score', () => {
  const reg = createOperatorRegistry();
  let doc: SceneDoc;
  let ctx: OperatorContext;
  let undo: Y.UndoManager;
  const run = <T = Record<string, never>>(id: string, params: Record<string, unknown> = {}): T => {
    const r = reg.run(ctx, id, params);
    if (!r.ok) throw new Error(r.error);
    return r.result as T;
  };
  const refused = (id: string, params: Record<string, unknown> = {}): string => {
    const before = JSON.stringify(doc.toSnapshot());
    const r = reg.run(ctx, id, params);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
    return r.error!;
  };
  interface Scored {
    sound: string;
    strip: string;
    film_frame: number;
    seconds: number;
    sections: { at: number; mood: string; film_frame: number }[];
    hits: { on: string; seconds: number; film_frame: number }[];
    replaced?: string[];
    warnings?: string[];
  }
  beforeEach(() => {
    doc = SceneDoc.create();
    doc.updateScene({ fps: 24 });
    setShots(
      doc,
      ['Storm', 'Door', 'Sea', 'Light'].map((name, i) => ({
        id: `shot00000000000${i}`,
        name,
        frame_start: 1 + i * 200,
        frame_end: 96 + i * 200,
      })),
    );
    undo = new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set(['test']), captureTimeout: 0 });
    ctx = { doc, state: createEditorState(), origin: 'test', source: 'test', report: () => {} };
  });

  it('scores the film from its cut: sections, accents and markers at their film frames', () => {
    run('film.marker_set', { name: 'first light', space: 'FILM', frame: 324 });
    const r = run<Scored>('sound.score', {
      sections: [
        { shot: 'Storm', mood: 'TENSE' },
        { shot: 'Sea', offset: -1, mood: 'SILENCE' },
        { shot: 'Sea', mood: 'WONDER', energy: 0.7 },
      ],
      hits_on_cuts: ['Sea', 4],
      markers: ['first light'],
      theme: 3,
    });
    expect(r.seconds).toBe(16);
    expect(r.sections.map((s) => [s.mood, s.at])).toEqual([
      ['TENSE', 0],
      ['SILENCE', 7],
      ['WONDER', 8],
    ]);
    expect(r.hits.map((h) => [h.on, h.film_frame])).toEqual([
      ['Sea', 192],
      ['Light', 288],
      ['first light', 324],
    ]);
    expect(doc.getStrip(r.strip)).toMatchObject({ bus: 'MUSIC', shot: 'shot000000000000', frame_start: 0 });
    undo.undo();
    expect(doc.listStrips()).toHaveLength(0);
  });

  it('takes the moods of the scenes, and the place of the score before', () => {
    doc.setScript('EXT. SEA #1#\n\nWaves.\n\nINT. HOUSE #2#\n\nA fire.\n');
    for (const i of [0, 1]) doc.updateShotFilm(`shot00000000000${i}`, { scene: '1' });
    for (const i of [2, 3]) doc.updateShotFilm(`shot00000000000${i}`, { scene: '2' });
    run('film.scene', { number: '1', mood: 'cold and dangerous' });
    run('film.scene', { number: '2', mood: 'warm, safe' });
    const a = run<Scored>('sound.score', { hits_on_cuts: 'SCENES' });
    expect(a.sections.map((s) => [s.mood, s.at])).toEqual([
      ['TENSE', 0],
      ['TENDER', 8],
    ]);
    expect(a.hits.map((h) => h.on)).toEqual(['Sea']);
    const b = run<Scored>('sound.score', { theme: 4 });
    expect(b.replaced).toEqual(['Score']);
    expect(doc.listStrips().map((s) => s.id)).toEqual([b.strip]);
    // another stretch is left alone
    run('sound.score', { from_shot: 4, name: 'Last' });
    expect(doc.listStrips()).toHaveLength(2);
  });

  it('refuses what no score can be, and says what helps', () => {
    expect(refused('sound.score', { from_shot: 3, to_shot: 1 })).toContain('swap');
    expect(refused('sound.score', { markers: ['light'] })).toContain('film.marker_set');
    expect(refused('sound.score', { hits_on_cuts: ['Nowhere'] })).toContain('Storm');
    expect(
      refused('sound.score', { from_shot: 1, to_shot: 2, sections: [{ shot: 4, mood: 'SAD' }] }),
    ).toContain('outside');
    setShots(doc, []);
    expect(refused('sound.score')).toContain('music.score');
  });

  it('knows moods by many words', () => {
    expect(moodOfWords('a lonely, bleak morning')).toBe('SAD');
    expect(moodOfWords('MYSTERIOUS')).toBe('MYSTERIOUS');
    expect(moodOfWords('blue')).toBeNull();
  });
});
