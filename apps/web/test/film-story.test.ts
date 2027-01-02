import { describe, expect, it } from 'vitest';
import {
  createEditorState,
  createOperatorRegistry,
  filmBreakdown,
  parseFountain,
  rewrittenScenes,
  SceneDoc,
  scriptScenes,
} from '@3d-editor/core';
import {
  applyEdit,
  enter,
  lineAt,
  lineKinds,
  pagesOf,
  sceneAt,
  setKind,
  suggest,
  type LineKind,
  type SetKind,
} from '../src/film/story/script-model';
import { addPoint, penWidth } from '../src/film/story/drawing';
import { pageMarks } from '../src/film/story/rewritten';
import { thinStroke } from '../src/film/review/notes';
import { dbOf, METER_FLOOR, Needle, placeOfDb } from '../src/film/mixer/meter';
import { meterLevels } from '../src/playback/sound-engine';
import { METER_STEP } from '../src/playback/protocol';

/* What the script page, the pens and the meters work out, without a page. */

const SCRIPT = `Title: The Kite
Author: A. Writer

EXT. HILL - DAY

Wind. ANNA, 8, holds a kite.

ANNA
(calling)
Now!

BEN
Not yet.

CUT TO:

INT. ATTIC - NIGHT

Dust.
`;

const kindsOf = (text: string): LineKind[] => lineKinds(parseFountain(text));
const kindOf = (text: string, line: string): LineKind => kindsOf(text)[text.split('\n').indexOf(line)];

describe('what a line is', () => {
  it('follows the screenplay line by line', () => {
    expect(kindsOf(SCRIPT)).toEqual([
      'TITLE',
      'TITLE',
      'BLANK',
      'SCENE_HEADING',
      'BLANK',
      'ACTION',
      'BLANK',
      'CHARACTER',
      'PARENTHETICAL',
      'DIALOGUE',
      'BLANK',
      'CHARACTER',
      'DIALOGUE',
      'BLANK',
      'TRANSITION',
      'BLANK',
      'SCENE_HEADING',
      'BLANK',
      'ACTION',
      'BLANK',
    ]);
  });

  it('has a kind for every line, whatever is typed', () => {
    for (let n = 0; n <= SCRIPT.length; n += 7) {
      const text = SCRIPT.slice(0, n);
      expect(kindsOf(text)).toHaveLength(text.split('\n').length);
    }
    expect(kindsOf('')).toEqual(['BLANK']);
  });

  it('finds the line and the scene of a place', () => {
    const at = SCRIPT.indexOf('Not yet');
    expect(lineAt(SCRIPT, at + 3)).toMatchObject({ index: 12, text: 'Not yet.', from: at });
    expect(lineAt(SCRIPT, SCRIPT.length).text).toBe('');
    const scenes = scriptScenes(parseFountain(SCRIPT));
    expect(sceneAt(scenes, at)?.place).toBe('HILL');
    expect(sceneAt(scenes, SCRIPT.length)?.place).toBe('ATTIC');
  });
});

describe('Enter', () => {
  const after = (line: string, kind: LineKind, plain = false): string => {
    const e = enter(line, line.length, line.length, kind, plain);
    expect(e.at).toBe(applyEdit(line, e).length);
    return applyEdit(line, e);
  };
  it('goes to what is said after a name, and to a new paragraph after the rest', () => {
    expect(after('ANNA', 'CHARACTER')).toBe('ANNA\n');
    expect(after('(softly)', 'PARENTHETICAL')).toBe('(softly)\n');
    expect(after('Now!', 'DIALOGUE')).toBe('Now!\n\n');
    expect(after('Wind.', 'ACTION')).toBe('Wind.\n\n');
    expect(after('Wind.', 'ACTION', true)).toBe('Wind.\n');
    expect(after('', 'BLANK')).toBe('\n');
  });
  it('before the bracket that closes how a line is said, goes on after it', () => {
    const text = 'PIM\n(softly)';
    const e = enter(text, text.length - 1, text.length - 1, 'PARENTHETICAL');
    expect(applyEdit(text, e)).toBe('PIM\n(softly)\n');
    expect(e.at).toBe(text.length + 1);
    // in the midst of the words it still breaks them
    expect(applyEdit(text, enter(text, 7, 7, 'PARENTHETICAL'))).toBe('PIM\n(so\nftly)');
  });
});

describe('making another kind of a line', () => {
  const make = (text: string, line: string, kind: SetKind): string => {
    const at = text.indexOf(line);
    const e = setKind(text, at, kindOf(text, line), kind);
    const now = applyEdit(text, e);
    expect(e.at).toBeLessThanOrEqual(now.length);
    return now;
  };
  it('reads as that kind afterwards, there and back', () => {
    const base = 'EXT. HILL - DAY\n\nWind.\n\nanna\n\nNow!\n';
    const cue = make(base, 'anna', 'CHARACTER');
    const said = make(cue, 'Now!', 'DIALOGUE');
    expect(said).toContain('ANNA\nNow!');
    expect(kindOf(said, 'ANNA')).toBe('CHARACTER');
    expect(kindOf(said, 'Now!')).toBe('DIALOGUE');
    const how = make(said, 'Now!', 'PARENTHETICAL');
    expect(how).toContain('ANNA\n(Now!)');
    const action = make(said, 'ANNA', 'ACTION');
    expect(kindOf(action, '!ANNA')).toBe('ACTION');
  });
  it('makes headings and transitions of any words', () => {
    const base = 'A hill.\n\nSomething happens.\n\nThen.\n';
    const head = make(base, 'A hill.', 'SCENE_HEADING');
    expect(kindOf(head, 'INT. A HILL.')).toBe('SCENE_HEADING');
    const to = make(base, 'Then.', 'TRANSITION');
    expect(kindOf(to, '> THEN.')).toBe('TRANSITION');
  });
});

describe('proposals', () => {
  const scenes = scriptScenes(parseFountain(SCRIPT));
  const known = { names: ['ANNA', 'BEN', 'CLARA'], places: ['HILL', 'ATTIC'], scenes };
  const at = (text: string, kind: LineKind) => suggest(text, text.length, kind, known)?.options ?? null;

  it('offers beginnings, places and hours of a heading', () => {
    expect(at('EX', 'SCENE_HEADING')).toEqual(['EXT. ']);
    expect(at('EXT. ', 'SCENE_HEADING')).toEqual(['HILL', 'ATTIC']);
    expect(at('EXT. HILL - N', 'SCENE_HEADING')).toEqual(['NIGHT']);
    expect(at('EXT. HILL - NIGHT', 'SCENE_HEADING')).toBeNull();
  });
  it('offers whoever is to answer first, and nothing in the middle of a line', () => {
    const text = SCRIPT.slice(0, SCRIPT.indexOf('CUT TO:'));
    expect(at(text, 'CHARACTER')?.slice(0, 2)).toEqual(['ANNA', 'CLARA']);
    expect(at(`${text}CL`, 'ACTION')).toEqual(['CLARA']);
    expect(at(`${text}ANNA (`, 'CHARACTER')).toContain('(V.O.)');
    expect(at('Wind blows', 'ACTION')).toBeNull();
    expect(suggest('EXT. HILL', 3, 'SCENE_HEADING', known)).toBeNull();
  });
});

describe('marks beside what the shots do not have yet', () => {
  /** The lines of a page with a mark, as [line, kind, note], after the script was rewritten behind its shots. */
  function marked(...edits: [string, string][]): [string, string, string][] {
    const doc = SceneDoc.create();
    const run = (id: string, params: object) => {
      const r = createOperatorRegistry().run(
        { doc, state: createEditorState(), origin: doc.origin, source: 'test', report: () => undefined },
        id,
        params,
      );
      if (!r.ok) throw new Error(r.error);
    };
    run('film.script_set', { text: SCRIPT });
    run('film.shots_from_script', { cameras: 'NONE', stage: 'NONE' });
    run('film.script_set', { text: edits.reduce((t, [was, now]) => t.replace(was, () => now), SCRIPT) });
    // the page shows what the film has: its headings have the numbers of their scenes
    const text = doc.getScript();
    const lines = text.split('\n');
    return [...pageMarks(text, rewrittenScenes(doc, filmBreakdown(doc).scenes))]
      .sort(([a], [b]) => a - b)
      .map(([i, m]) => [lines[i].replace(/ #\d+#$/, ''), m.kind, m.note]);
  }

  it('are none while the shots have all of it', () => {
    expect(marked()).toEqual([]);
    // how a line is said is no matter of the shots
    expect(marked(['(calling)', '(whispering)'])).toEqual([]);
  });

  it('stand at the lines that are new or read otherwise, with the words the shots have', () => {
    expect(marked(['Not yet.', 'Not yet, wait for the wind.\n\nANNA\nHow long?'])).toEqual([
      ['Not yet, wait for the wind.', 'other', 'The shots have “Not yet.”'],
      ['How long?', 'other', 'No shot has this yet'],
    ]);
    // a sentence of the action marks the line it stands in
    expect(marked(['Dust.', 'Dust. A clock ticks.'])).toEqual([
      ['Dust. A clock ticks.', 'other', 'No shot has this yet'],
    ]);
  });

  it('stand where something is gone, at what was before it', () => {
    expect(marked(['BEN\nNot yet.\n\n', ''])).toEqual([
      ['Now!', 'gone', 'Gone here, and still in the shots: BEN: “Not yet.”'],
    ]);
    expect(marked(['Dust.\n', ''])).toEqual([
      ['INT. ATTIC - NIGHT', 'gone', 'Gone here, and still in the shots: “Dust.”'],
    ]);
  });
});

describe('lengths, pens and meters', () => {
  it('writes pages in eighths', () => {
    expect([1, 7, 8, 12, 24].map(pagesOf)).toEqual(['1/8', '7/8', '1', '1 4/8', '3']);
  });

  it('draws wider under pressure, and leaves out points that only tremble', () => {
    expect(penWidth(10, 0.1)).toBeLessThan(penWidth(10, 0.5));
    expect(penWidth(10, 0.5)).toBeLessThan(penWidth(10, 1));
    const p: number[] = [];
    expect(addPoint(p, 10, 10, 0.5)).toBe(true);
    expect(addPoint(p, 10.5, 10.5, 0.5)).toBe(false);
    expect(addPoint(p, 20, 10, 0.7)).toBe(true);
    expect(p).toEqual([10, 10, 0.5, 20, 10, 0.7]);
  });

  it('keeps the shape of a line drawn over the picture with few points', () => {
    const straight = Array.from({ length: 200 }, (_, i) => [i / 199, 0.5]).flat();
    expect(thinStroke(straight, 16 / 9)).toEqual([0, 0.5, 1, 0.5]);
    const round = Array.from({ length: 2000 }, (_, i) => [
      0.5 + 0.2 * Math.cos(i / 300),
      0.5 + 0.3 * Math.sin(i / 300),
    ]).flat();
    const thin = thinStroke(round, 16 / 9);
    expect(thin.length).toBeLessThan(300);
    // every point that is left lies on the line that was drawn
    for (let i = 0; i < thin.length; i += 2)
      expect(((thin[i] - 0.5) / 0.2) ** 2 + ((thin[i + 1] - 0.5) / 0.3) ** 2).toBeCloseTo(1, 1);
    expect(
      thinStroke(
        Array.from({ length: 9000 }, (_, i) => (Math.sin(i * 99) + 1) / 2),
        1,
      ).length,
    ).toBeLessThanOrEqual(2000);
  });

  it('reads the highest sample of each piece, and lets the needle fall slowly', () => {
    const left = new Float32Array(METER_STEP * 2);
    const right = new Float32Array(METER_STEP * 2);
    left[5] = 0.25;
    right[METER_STEP + 1] = -0.5;
    expect([...meterLevels(left, right)]).toEqual([0.25, 0.5]);
    expect(dbOf(1)).toBe(0);
    expect(dbOf(0)).toBe(METER_FLOOR);
    expect(placeOfDb(0)).toBe(1);
    expect(placeOfDb(METER_FLOOR)).toBe(0);
    const n = new Needle();
    n.take(-6, 1000);
    expect(n.level).toBe(-6);
    n.take(METER_FLOOR, 1100);
    expect(n.level).toBeCloseTo(-8.4, 3);
    expect(n.held).toBe(-6);
  });
});
