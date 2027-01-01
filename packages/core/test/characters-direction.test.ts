import { beforeEach, describe, expect, it } from 'vitest';
import {
  addDirections,
  directionInWords,
  filmBreakdown,
  filmTimeline,
  heardLines,
  outdatedActing,
  performScene,
  placeNow,
  sceneTimes,
  type Act,
} from '../src';
import { obey } from '../src/film/perform-told';
import { yardFilm, type Yard } from './film-yard-fixture';

/*
 * Directing the people of a scene (docs/film-editing.md, "Directing the acting"): a direction in words, where it
 * belongs when the script changes, what it does to eyes, hands and time, and the takes.
 */

describe('a direction in words', () => {
  it('is read into numbers, strokes and the words they fall on', () => {
    expect(directionInWords('smaller; still until the word never; then the flat hand on the table')).toEqual({
      energy: 0.6,
      hands: [{ stroke: 'flat_down', word: 'never' }],
    });
    expect(directionInWords('without moving, after a long pause')).toEqual({
      hands: 'still',
      pause_before: 2,
    });
    expect(directionInWords('looks away, slower')).toEqual({ look: 'away', tempo: 0.75 });
    expect(directionInWords("shrugs on 'know'")).toEqual({ hands: [{ stroke: 'shrug', word: 'know' }] });
    expect(directionInWords('points at it with the left hand on the word boat').hands).toEqual([
      { stroke: 'point_at', word: 'boat', hand: 'left' },
    ]);
    expect(directionInWords('to the boat')).toEqual({});
    expect(directionInWords('angry')).toEqual({ face: 'anger', posture: 'angry' });
  });

  it('finds its line again when the script was changed', () => {
    const was = { index: 1, text: 'You never listen to me.' };
    const at = (...lines: string[]) =>
      placeNow(
        was,
        lines.map((text) => ({ text })),
      );
    expect(at('No.', 'You never listen to me.')).toBe(1);
    expect(at('Wait.', 'No.', 'You never listen to me.')).toBe(2);
    expect(at('No.', 'You never listen to me or to her.')).toBe(1);
    expect(at('No.', 'Good night.')).toBeNull();
  });

  it('takes over what one about the same line says anew, and leaves the rest', () => {
    const line = { index: 0, text: 'No.' };
    const one = addDirections([], [{ line, energy: 0.5, look: 'down' }]);
    const two = addDirections(one, [
      { line, energy: 1.5 },
      { line, who: 'BEN', look: 'away' },
    ]);
    expect(two).toEqual([
      { id: 'd1', line, energy: 1.5, look: 'down' },
      { id: 'd2', line, who: 'BEN', look: 'away' },
    ]);
  });
});

describe('what somebody was told', () => {
  it('goes before what was planned for its time, which goes on afterwards', () => {
    const look = (from: number, to: number, who: string): Act =>
      ({ type: 'LOOK', who: 'A', from, to, text: '', target: { type: 'WHO', who }, head: 1 }) as Act;
    const at = { type: 'POINT', at: [0, 0, 0], what: 'down' } as const;
    const out = obey(
      [look(1, 50, 'B'), look(50, 200, 'C')],
      [{ who: 'A', from: 30, to: 80, text: '', look: at as never }],
    );
    expect(out.map((a) => [a.from, a.to, a.type === 'LOOK' && a.target.type])).toEqual([
      [1, 30, 'WHO'],
      [30, 80, 'POINT'],
      [80, 200, 'WHO'],
    ]);
  });
});

const SCRIPT =
  'EXT. YARD - DAY\n\nAnna and Ben stand in the yard.\n\nBEN\nI know what I said to you, and I know what it was for.\n\n' +
  'ANNA\n(angry)\nYou never listen to me! Three times I told you about the gate!\n\nBEN\n(without moving)\n' +
  'The gate was shut when I came home last night.\n\nAnna slaps the gate.\n';

describe('film.perform {direct}', () => {
  let y: Yard;
  const scene = () => filmBreakdown(y.doc).scenes[0];
  const acts = () => performScene(y.doc, scene(), { replace: true, apply: false })!.acts;
  const strokes = (line: number, who = scene().lines[line].speaker) =>
    acts().flatMap((a) =>
      a.type === 'STROKES' && a.who === who && a.line === line && !a.listens ? a.beats : [],
    );
  beforeEach(() => {
    y = yardFilm(SCRIPT);
    y.actor('Anna');
    y.actor('Ben');
    y.ok('film.shots_from_script', { scene: '1' });
  });

  it('does what was asked and nothing beside, and obeys it again', () => {
    expect(strokes(2)).toEqual([]);
    const r = y.ok('film.perform', {
      scene: '1',
      direct: [
        { line: 2, hands: { stroke: 'push away', word: 'never' }, look: 'down' },
        { line: 2, who: 'Ben', hands: 'still' },
      ],
    }) as { scenes: { directions: { id: string; told: string; who: string }[]; acts: { does: string }[] }[] };
    expect(r.scenes[0].directions).toMatchObject([
      { id: 'd1', line: 2, who: 'ANNA', told: "push it away on 'never'; looks down" },
      { id: 'd2', who: 'BEN', told: 'hands still' },
    ]);
    expect(strokes(1).map((b) => [b.stroke, b.word])).toEqual([['push_away', 'never']]);
    const { lines } = scene();
    const now = acts();
    expect(now.some((a) => a.type === 'STROKES' && a.listens && a.who === 'BEN' && a.line === 1)).toBe(false);
    const down = now.find((a) => a.type === 'LOOK' && a.who === 'ANNA' && a.target.type !== 'WHO');
    expect(down).toMatchObject({ target: { what: 'down' }, text: lines[1].text });
    y.ok('film.perform', { scene: '1' });
    expect(y.doc.getFilm().scenes['1'].directions).toHaveLength(2);
    expect(outdatedActing(y.doc)).toEqual([]);
  }, 60_000);

  it('puts a pause into time itself, changes it, and takes it out again', () => {
    const length = () => filmTimeline(y.doc).length;
    const begins = () => sceneTimes(y.doc, scene(), heardLines(y.doc, scene()))!.lines.map((l) => l.from);
    const [was, film] = [begins(), length()];
    y.ok('film.perform', { scene: '1', direct: [{ line: 2, pause_before: 1 }] });
    expect(begins()).toEqual([was[0], was[1] + 24, was[2] + 24]);
    expect(length()).toBe(film + 24);
    // once is once
    y.ok('film.perform', { scene: '1' });
    expect(length()).toBe(film + 24);
    y.ok('film.perform', { scene: '1', direct: [{ line: 2, pause_before: 0.5 }] });
    expect(length()).toBe(film + 12);
    const r = y.ok('film.direction', { scene: '1', remove: 'ALL' }) as { directions: unknown[] };
    expect(r.directions).toEqual([]);
    expect([begins(), length()]).toEqual([was, film]);
  }, 90_000);

  it('keeps directions when the script, the shots or both are made anew', () => {
    y.ok('film.perform', { scene: '1', direct: [{ line: 3, look: 'away', pause_before: 1 }] });
    const before = filmTimeline(y.doc).length;
    const text = y.doc.getScript().replace('BEN\nI know', 'ANNA\nWell?\n\nBEN\nI know');
    y.ok('film.script_set', { text });
    y.ok('film.conform', { scene: '1', apply: true });
    const told = () =>
      (y.ok('film.direction', { scene: '1' }) as { directions: { line: number; told: string }[] }).directions;
    expect(told()).toMatchObject([{ line: 4, told: 'a pause of 1 s before it; looks away' }]);
    y.ok('film.shots_from_script', { scene: '1', replace: true });
    const bare = filmTimeline(y.doc).length;
    y.ok('film.perform', { scene: '1' });
    expect(filmTimeline(y.doc).length).toBe(bare + 24);
    expect(before).toBeGreaterThan(0);
  }, 90_000);

  it('hears the script: what stands in parentheses, and a stroke no movement is there for', () => {
    expect(strokes(2).filter((b) => b.stroke !== 'breathe')).toEqual([]);
    y.ok('film.script_set', {
      text: y.doc
        .getScript()
        .replace('(without moving)', '(shrugs)')
        .replace('Anna slaps the gate', 'Anna shrugs'),
    });
    expect(strokes(2).map((b) => b.stroke)).toEqual(['shrug']);
  });

  it('keeps a direction without acting it, and puts another in its place', () => {
    const keep = (o: object) =>
      y.ok('film.direction', { scene: '1', ...o }) as { directions: { told: string }[] };
    keep({ direct: [{ line: 1, energy: 0.5, look: 'down' }] });
    expect(y.doc.getFilm().scenes['1'].acting).toBeUndefined();
    expect(keep({ direct: [{ line: 1, tempo: 0.8 }] }).directions[0].told).toBe(
      'energy 0.5; tempo 0.8; looks down',
    );
    expect(keep({ direct: [{ line: 1, hands: 'still' }], anew: true }).directions.map((d) => d.told)).toEqual(
      ['hands still'],
    );
  });

  it('refuses what cannot be meant, before anything is written', () => {
    const no = (direct: object) => y.no('film.perform', { scene: '1', direct: [direct] });
    expect(no({ line: 9, energy: 1 })).toMatch(/has 3 lines/);
    expect(no({ line: 2, hands: { stroke: 'shrug', word: 'boat' } })).toMatch(/has no word 'boat'/);
    expect(no({ line: 2, hands: 'juggle' })).toMatch(/There is no stroke or clip 'juggle'/);
    expect(no({ line: 2 })).toMatch(/says nothing/);
    expect(no({ line: 2, beat: 1, energy: 1 })).toMatch(/one of line, beat and from\/to/);
    expect(no({ energy: 1, pause_before: 1 })).toMatch(/A pause goes before a line/);
    expect(no({ hands: 'shrug' })).toMatch(/Say when the hands/);
    expect(no({ who: 'Gus', energy: 1 })).toMatch(/Nobody in scene 1 is called 'Gus'/);
    expect(no({ line: 2, note: 'be wonderful' })).toMatch(/Nothing of 'be wonderful'/);
    expect(y.no('film.direction', { scene: '1', remove: ['d7'] })).toMatch(/has no direction d7/);
    expect(y.doc.getFilm().scenes['1']?.directions).toBeUndefined();
  });

  it('has three takes, each the same whenever it is made, one of which counts', () => {
    type Takes = { scenes: { takes: { take: number; counts?: boolean; hands: string[] }[] }[] };
    const all = (y.ok('film.perform', { scene: '1', takes: 3 }) as Takes).scenes[0].takes;
    expect(all.map((t) => [t.take, !!t.counts])).toEqual([
      [1, true],
      [2, false],
      [3, false],
    ]);
    expect(new Set(all.map((t) => JSON.stringify(t.hands))).size).toBe(3);
    const keys = () =>
      JSON.stringify(y.doc.listFCurves(y.id('Anna')).map((c) => c.keyframes.map((k) => [k.frame, k.value])));
    const first = keys();
    y.ok('film.take_use', { scene: '1', take: 3 });
    const third = keys();
    expect(third).not.toBe(first);
    expect(y.doc.getFilm().scenes['1'].take).toBe(3);
    y.ok('film.take_use', { scene: '1', take: 1 });
    expect(keys()).toBe(first);
    y.ok('film.take_use', { scene: '1', line: 2, take: 3 });
    expect(y.doc.getFilm().scenes['1'].directions).toMatchObject([{ line: { index: 1 }, take: 3 }]);
  }, 120_000);
});

describe('a bench that is named, of two', () => {
  const benches = (action: string) => {
    const y = yardFilm(`EXT. YARD - DAY\n\nAnna sits on the first bench.\n\n${action}\n\nANNA\nHere.\n`);
    for (const [name, x] of [
      ['First Bench', -2],
      ['Second Bench', 3],
    ] as const) {
      y.box(name, [x, 1, 0.225], [1.4, 0.45, 0.45]);
      y.mark(name, [x, 1, 0.45]);
    }
    y.box('Lantern', [-2, 0.4, 0.14], [0.16, 0.16, 0.28]);
    y.actor('Anna');
    y.ok('film.shots_from_script', {});
    const { acts } = performScene(y.doc, filmBreakdown(y.doc).scenes[0], { replace: true, apply: false })!;
    const walk = acts.find((a) => a.type === 'WALK')!;
    expect(walk.type === 'WALK' && walk.points.at(-1)![0]).toBeGreaterThan(1.5);
    return { acts, there: walk.to };
  };

  it('is where a thing is carried to, also by who sits on the other', () => {
    const { acts, there } = benches('Anna puts the lantern on the second bench.');
    expect(acts.find((a) => a.type === 'FLY')!.from).toBeGreaterThan(there);
  });

  it.each(['Anna reaches for the second bench.', 'Anna lays a hand on the second bench.'])(
    'is gone to before the hand is on it: %s',
    (action) => {
      const { acts, there } = benches(action);
      const arm = acts.find((a) => a.type === 'CLIP' && a.clip === 'pose:reach')!;
      expect(arm).toMatchObject({ at: { what: 'Second Bench' } });
      expect(arm.from).toBeGreaterThanOrEqual(there);
    },
  );
});
