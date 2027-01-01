import { describe, expect, it } from 'vitest';
import {
  applyClip,
  filmBreakdown,
  libraryClip,
  FrameState,
  performScene,
  speechClip,
  strokeInWords,
  strokeOf,
  strokeTimes,
  STROKES,
  tableClip,
  type Act,
  type Vec3,
} from '../src';
import { speechActs, type SaidLine, type SpeechInput } from '../src/film/perform-speech';
import { lineWords, weighWords } from '../src/film/spoken-words';
import { tableBefore } from '../src/film/perform-table';
import { speechCues } from '../src/character/speech-text';
import type { Performer } from '../src/film/perform-stage';
import { yardFilm } from './film-yard-fixture';

/*
 * What hands do on words: the strokes there are (clips/speech), the words of a line and their weight
 * (film/spoken-words.ts), which stroke falls on which (film/perform-speech.ts), and that the hand is there then.
 */

const said = (text: string, seconds = 2.5) => weighWords(text, speechCues(text, seconds));

describe('the strokes', () => {
  it('are some thirty, each with its own name, and are found by what a script calls them', () => {
    expect(STROKES.filter((s) => s.hands !== 'NONE').length).toBeGreaterThanOrEqual(28);
    expect(new Set(STROKES.map((s) => s.id)).size).toBe(STROKES.length);
    expect(strokeInWords('slams the table')?.id).toBe('flat_down');
    expect(strokeInWords('nods slowly')?.id).toBe('nod_slow');
    expect(strokeInWords('arms crossed')?.id).toBe('arms_crossed');
    expect(strokeInWords('push away')?.id).toBe('push_away');
    expect(strokeInWords('quietly')).toBeUndefined();
  });

  it('become one clip whose keys go forward in time, whatever comes together', () => {
    for (const s of STROKES) {
      const list = [0.1, 0.5, 2.9].map((t) => ({ stroke: s.id, t, hand: 'R' as const, size: 1.4, tempo: 2 }));
      const clip = speechClip(list, { seconds: 3, table: true });
      for (const keys of [clip.armL, clip.armR, clip.handL, clip.handR, clip.chest, clip.head])
        keys?.forEach((k, i) => i && expect(k.t, s.id).toBeGreaterThan(keys[i - 1].t));
    }
  });

  it('are smaller at a smaller size, and go no farther than there is room', () => {
    const top = (o: { size?: number; reach?: number }) => {
      const clip = speechClip([{ stroke: 'push_away', t: 1, hand: 'R', size: o.size }], {
        seconds: 3,
        reach: o.reach,
      });
      return Math.max(...clip.armR!.map((k) => (typeof k.to === 'object' ? k.to[1] : 0)));
    };
    expect(top({ size: 0.5 })).toBeLessThan(top({ size: 1 }) - 0.1);
    expect(top({ reach: 0.45 })).toBeLessThanOrEqual(0.45);
  });
});

describe('the words of a line', () => {
  it('weighs what a phrase comes to, a denial and a number over the small words', () => {
    const words = said('You never forget the boat, and I waited three hours.');
    const w = (s: string) => words.find((x) => x.plain === s)!;
    expect(w('never').weight).toBeGreaterThan(w('the').weight + 1);
    expect(w('boat').weight).toBeGreaterThan(w('forget').weight);
    expect(w('three').weight).toBeGreaterThan(w('waited').weight);
    expect(w('boat').ends).toBe(true);
    expect(w('boat').phrase).toBe(0);
    expect(w('three').phrase).toBe(1);
  });

  it('takes the vowel that is stressed for the time of a word', () => {
    const said = {
      words: [{ text: 'forgot.', start: 1, end: 1.6 }],
      cues: [
        { time: 1, viseme: 'FV', strength: 0.7 },
        { time: 1.1, viseme: 'O', strength: 0.46 },
        { time: 1.3, viseme: 'AI', strength: 0.94 },
        { time: 1.5, viseme: 'LNT', strength: 0.6 },
      ] as never,
    };
    expect(weighWords('I forgot.', said)[0].peak).toBeCloseTo(1.36, 2);
  });

  it('gives the frames of a line nobody has spoken yet', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nANNA\nNo.\n');
    const words = lineWords(y.doc, 'Come here now.', { from: 10, to: 58 }, null, 24);
    expect(words.map((w) => w.plain)).toEqual(['come', 'here', 'now']);
    for (const w of words) expect(w.at).toBeGreaterThanOrEqual(w.from);
    expect(words.at(-1)!.to).toBeLessThanOrEqual(59);
  });
});

const QUARREL = [
  'You said you would be home at six, and I believed you.',
  'I know what I said, and I do not want to hear it again.',
  'Three times this week the soup went cold! You never call!',
  'The boat had water in the engine. What was I supposed to do?',
  'You could have called me. One word, that is all I ask of you!',
  'I work out there every day so that we can keep this house!',
  'I never asked you for a house! I asked you for an evening.',
  'That is not fair, and you know that it is not fair at all.',
];

function quarrel(
  o: Partial<SpeechInput> & { mood?: SaidLine['mood']; direct?: Record<number, SaidLine['direct']> } = {},
) {
  const person = (who: string, x: number, yaw: number): Performer => ({
    who,
    actor: who,
    at: [x, 0, 0],
    yaw,
    stance: 'stand',
    height: 1.7,
    person: true,
    face: true,
    radius: 0.25,
    front: 0.15,
    back: 0.15,
    floor: 0,
    frame: null,
  });
  const people = [person('A', 0, Math.PI / 2), person('B', 1.2, -Math.PI / 2)];
  let frame = 20;
  const lines = QUARREL.map((text, index): SaidLine => {
    const [who, other] = index % 2 ? ['B', 'A'] : ['A', 'B'];
    const time = { from: frame, to: frame + 100, planned: false };
    frame += 110;
    const words = weighWords(text, speechCues(text, 100 / 24)).map(({ start, end, peak, ...w }) => ({
      ...w,
      from: time.from + start * 24,
      to: time.from + end * 24,
      at: time.from + peak * 24,
    }));
    const line = { index, speaker: who, text, parenthetical: '', off: false } as never;
    const mood = o.mood === undefined ? 'anger' : o.mood;
    return {
      line,
      time,
      who,
      listener: other,
      others: [other],
      mood,
      heard: mood,
      words,
      direct: o.direct?.[index] ?? {},
    };
  });
  const r = speechActs({
    acts: [],
    said: lines,
    people,
    fps: 24,
    start: 1,
    end: frame + 20,
    seed: '1',
    take: 1,
    table: () => false,
    listens: () => ({}),
    ...o,
  });
  const strokes = r.acts.filter((a) => a.type === 'STROKES');
  const hands = (line: number) =>
    strokes
      .filter((a) => a.line === line && !a.listens)
      .flatMap((a) => a.beats)
      .filter((b) => strokeOf(b.stroke)!.lead);
  return { ...r, strokes, hands, lines };
}

describe('which stroke falls on which word', () => {
  it('is the same every time, and another in another take', () => {
    expect(quarrel().acts).toEqual(quarrel().acts);
    expect(quarrel({ take: 2 }).acts).not.toEqual(quarrel().acts);
  });

  it('puts one to four into a long angry line, apart from one another, and none twice within three lines', () => {
    for (const seed of ['1', '2', '3', '4', '5']) {
      const q = quarrel({ seed });
      const mine: Record<string, string[][]> = { A: [], B: [] };
      let before: string[] = [];
      q.lines.forEach((l, i) => {
        const beats = q.hands(i);
        expect(beats.length).toBeGreaterThanOrEqual(1);
        expect(beats.length).toBeLessThanOrEqual(4);
        beats.forEach((b, k) => k && expect(b.at - beats[k - 1].at).toBeGreaterThan(18));
        const names = beats.map((b) => b.stroke);
        const recent = mine[l.who].slice(-3).flat();
        for (const n of names) {
          expect(recent, `${l.who} ${n}`).not.toContain(n);
          // nobody answers a hand with the same hand
          expect(before, n).not.toContain(n);
        }
        for (const b of beats) expect(l.words.some((w) => w.text === b.word && w.at === b.at)).toBe(true);
        mine[l.who].push(names);
        before = names;
      });
    }
  });

  it('is little in a calm voice and less in a low one', () => {
    const count = (o: Parameters<typeof quarrel>[0]) =>
      QUARREL.reduce((n, _l, i) => n + quarrel(o).hands(i).length, 0);
    const [loud, calm, low] = [count({}), count({ mood: null }), count({ mood: 'sad' })];
    expect(calm).toBeLessThan(loud);
    expect(low).toBeLessThan(calm);
  });

  it('leaves a hand that holds something, and a body that does something else, alone', () => {
    const holds = {
      who: 'A',
      from: 1,
      to: 20,
      text: '',
      type: 'HOLD',
      what: 'Lamp',
      let_go: null,
    } as never as Act;
    const held = quarrel({ acts: [holds] });
    for (const a of held.strokes.filter((x) => x.who === 'A' && !x.listens))
      for (const b of a.beats) {
        const s = strokeOf(b.stroke)!;
        if (s.hands !== 'NONE') expect([s.hands, b.hand]).toEqual(['ONE', 'L']);
      }
    const waves = { who: 'A', from: 1, to: 2000, text: '', type: 'CLIP', clip: 'wave' } as never as Act;
    expect(quarrel({ acts: [waves] }).strokes.filter((x) => x.who === 'A')).toEqual([]);
  });

  it('has who listens be still for most of it, and nod only where a phrase ends', () => {
    let nods = 0;
    for (const seed of ['1', '2', '3', '4', '5', '6']) {
      const q = quarrel({ seed, mood: null });
      for (const a of q.strokes.filter((x) => x.listens)) {
        expect(a.beats.length).toBeLessThanOrEqual(4);
        for (const b of a.beats.filter((x) => x.stroke.startsWith('nod'))) {
          nods++;
          expect(q.lines[a.line].words.some((w) => w.ends && b.at - w.to > 0 && b.at - w.to < 12)).toBe(true);
        }
      }
    }
    expect(nods).toBeGreaterThan(0);
  });

  it('does what it is told on the word it is told, and says what it cannot', () => {
    const q = quarrel();
    const told = speechActs({
      acts: [],
      said: [
        { ...q.lines[2], direct: { hands: [{ word: 'never', stroke: 'fist_beat', hand: 'left' }] } },
        { ...q.lines[4], direct: { hands: [{ word: 'zebra', stroke: 'chop' }] } },
        { ...q.lines[6], direct: { hands: 'still' } },
      ],
      people: [],
      fps: 24,
      start: 1,
      end: 2000,
      seed: '1',
      take: 1,
      table: () => false,
      listens: () => ({}),
    });
    const own = told.acts.filter((a) => a.type === 'STROKES' && !a.listens);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ beats: [{ stroke: 'fist_beat', word: 'never', hand: 'L' }] });
    expect(told.not[0].why).toMatch(/no word 'zebra'/);
  });
});

it('keeps a stroke that is asked for fresh: the lines around it do without it', () => {
  const hands = [{ word: 'never', stroke: 'flat_down' }];
  let without = 0;
  for (const seed of ['1', '2', '3', '4', '5', '6', '7', '8']) {
    const around = (q: ReturnType<typeof quarrel>) =>
      [4, 5, 7].flatMap((i) => q.hands(i).map((b) => b.stroke));
    const q = quarrel({ seed, direct: { 6: { hands } } });
    expect(q.hands(6).map((b) => b.stroke)).toEqual(['flat_down']);
    expect(around(q)).not.toContain('flat_down');
    without += around(quarrel({ seed })).filter((x) => x === 'flat_down').length;
  }
  // it would have been there
  expect(without).toBeGreaterThan(0);
});

/** Rays from above onto boxes [x0, x1, y0, y1, top]. */
const boxes = (list: readonly [number, number, number, number, number][]) => ({
  cast(from: Readonly<Vec3>, _way: Readonly<Vec3>, far = Infinity) {
    const tops = list
      .filter((b) => from[0] > b[0] && from[0] < b[1] && from[1] > b[2] && from[1] < b[3])
      .map((b) => b[4]);
    const top = Math.max(...tops.filter((z) => z < from[2]));
    return from[2] - top < far ? ({ point: [from[0], from[1], top] } as never) : null;
  },
});

describe('a table before somebody', () => {
  const who = { at: [0, 0, 0] as Vec3, yaw: 0, low: 0.6, high: 1.1, height: 1.7, shoulder: 0.19, arm: 0.5 };
  it('is found with its edge, and the hands lie beside what stands on it', () => {
    const bare = tableBefore(boxes([[-1, 1, -1.5, -0.25, 0.75]]), who)!;
    expect(bare.top).toBeCloseTo(0.75);
    expect(bare.edge).toBeCloseTo(0.25, 1);
    const plate = tableBefore(
      boxes([
        [-1, 1, -1.5, -0.25, 0.75],
        [-0.14, 0.14, -0.6, -0.3, 0.78],
      ]),
      who,
    )!;
    for (const [x] of [plate.lies.L, plate.lies.R]) expect(Math.abs(x)).toBeGreaterThan(0.14);
    expect(plate.lies.L[0]).toBeGreaterThan(0);
    expect(plate.lies.R[0]).toBeLessThan(0);
  });

  it('is none where there is no top, or too far away for the hands', () => {
    expect(tableBefore(boxes([]), who)).toBeNull();
    expect(tableBefore(boxes([[-1, 1, -1.5, -0.25, 0.3]]), who)).toBeNull();
    expect(tableBefore(boxes([[-1, 1, -2.5, -0.9, 0.75]]), who)).toBeNull();
  });
});

describe('the hand on the word', () => {
  // (who sits has the hips 0.4 m behind the place they stood at)
  const table = {
    top: 0.78,
    edge: -0.12,
    deep: 2,
    left: 1,
    right: -1,
    lies: { L: [0.2, 0.02], R: [-0.2, 0.02] },
  } as const;
  const seated = () => {
    const y = yardFilm('EXT. YARD - DAY\n\nANNA\nNo.\n');
    const id = y.actor('Anna');
    applyClip(y.doc, id, libraryClip('sit_idle')!, { frame: 1, until: 192, seat: 0.46 });
    const hand = (S: 'L' | 'R', f: number): Vec3 => {
      const m = new FrameState(y.doc, f).boneMatrix(id, `hand.${S}`)!.matrix;
      return [m[12], m[13], m[14]];
    };
    return { ...y, id, hand };
  };

  it('lies on the table while nothing is said, and strikes it on the word', () => {
    const { doc, id, hand } = seated();
    applyClip(doc, id, tableClip(7, 3), {
      frame: 1,
      layer: 'upper',
      table,
      blend_in: 0,
      blend_out: 0,
      face: false,
    });
    const top = table.top;
    for (const S of ['L', 'R'] as const)
      for (const f of [12, 40, 100]) {
        expect(hand(S, f)[2] - top, `${S} ${f}`).toBeGreaterThan(0.01);
        expect(hand(S, f)[2] - top, `${S} ${f}`).toBeLessThan(0.06);
      }
    const clip = speechClip([{ stroke: 'flat_down', t: 1.5, hand: 'R' }], { seconds: 3.2, table: true });
    applyClip(doc, id, clip, { frame: 24, layer: 'upper', table, blend_in: 2, blend_out: 2, face: false });
    const heights = Array.from({ length: 24 }, (_x, i) => hand('R', 40 + i)[2] - top);
    expect(Math.max(...heights)).toBeGreaterThan(0.12);
    // down on the frame of the word, and there it stays
    const word = 24 + 36 - 40;
    expect(heights[word]).toBeLessThan(0.06);
    expect(heights[word - 4]).toBeGreaterThan(heights[word] + 0.05);
    for (let f = 24; f < 100; f++)
      for (const S of ['L', 'R'] as const) {
        const [, yy, z] = hand(S, f);
        if (-yy > table.edge) expect(z - top, `${S} ${f}`).toBeGreaterThan(-0.005);
      }
  });

  it('says by what time a stroke sets off and is over', () => {
    const t = strokeTimes(strokeOf('chop')!, { t: 2 });
    expect([t.from, t.at].every((x, i, a) => !i || x > a[i - 1])).toBe(true);
    expect(strokeTimes(strokeOf('chop')!, { t: 2, tempo: 2 }).from).toBeGreaterThan(t.from);
    // what strikes hard is lifted for longer than it comes down
    const flat = strokeTimes(strokeOf('flat_down')!, { t: 2 });
    expect(flat.ready - flat.from).toBeGreaterThan(1.3 * (flat.at - flat.ready));
  });
});

describe('a scene with lines', () => {
  it('has the hands speak, and tells on which word and at which frame', () => {
    const y = yardFilm(
      'EXT. YARD - DAY\n\nAnna and Ben stand in the yard.\n\nANNA\n(angry)\nYou never listen to me! Three times I told you about the gate!\n\nBEN\nI know.\n',
    );
    y.actor('Anna');
    y.actor('Ben');
    y.ok('film.shots_from_script', { scene: '1' });
    const plan = performScene(y.doc, filmBreakdown(y.doc).scenes[0], { replace: true, apply: false })!;
    const strokes = plan.acts.filter((a) => a.type === 'STROKES' && !a.listens);
    expect(strokes.length).toBeGreaterThan(0);
    const r = y.ok('film.perform', { scene: '1' }) as { scenes: { acts: { who: string; does: string }[] }[] };
    expect(r.scenes[0].acts.some((a) => / on '[^']+.*\(.*frame \d+\)/.test(a.does))).toBe(true);
    // acted again it is the same to the key
    const keys = () =>
      JSON.stringify(y.doc.listFCurves(y.id('Anna')).map((c) => c.keyframes.map((k) => [k.frame, k.value])));
    const before = keys();
    y.ok('film.perform', { scene: '1' });
    expect(keys()).toBe(before);
  });
});
