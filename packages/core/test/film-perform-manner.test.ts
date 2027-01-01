import { describe, expect, it } from 'vitest';
import { FrameState, clearActing, getShots, paceOf, stanceAt, stanceEvents, type SceneDoc } from '../src';
import { bodyOfScene, mannerInWords, mannerOfDeed } from '../src/film/manner';
import { crowdBody } from '../src/fx/crowd/body';
import { yardFilm, type Yard } from './film-yard-fixture';

/* film.perform: in what manner people go and stand, by the verb, the words round it, mood, age and habit. */

interface Said {
  scenes: {
    acts: { who: string; frames: [number, number]; does: string }[];
    left_as_they_are: { who: string }[];
  }[];
}

function yard(text: string, who: Record<string, object>, scenes: readonly string[] = ['1'], mood = ''): Yard {
  const y = yardFilm(text, scenes);
  y.box('Gate', [6, 5, 1], [2, 0.2, 2]);
  y.mark('Gate', [6, 3.8, 0]);
  y.mark('Middle', [0, 0, 0]);
  for (const [name, more] of Object.entries(who)) y.ok('character.create', { name, detail: 0, ...more });
  if (mood) y.ok('film.scene', { number: '1', mood });
  y.ok('film.shots_from_script', {});
  return y;
}
const perform = (y: Yard, o: object = {}) => y.ok('film.perform', { swing: false, ...o }) as unknown as Said;
const does = (r: Said, who: string, scene = 0) =>
  r.scenes[scene].acts.filter((a) => a.who === who).map((a) => a.does);
const walk = (r: Said, who = 'TOM') => does(r, who).find((d) => /^(?:walks|runs|sneaks) /.test(d))!;
const bowed = (doc: SceneDoc, id: string, frame: number): number => {
  const m = new FrameState(doc, frame).boneMatrix(id, 'chest')!.matrix;
  return (Math.acos(Math.min(1, m[6] / Math.hypot(m[4], m[5], m[6]))) * 180) / Math.PI;
};
const goes = (verb: string, rest = ' to the gate') => mannerOfDeed({ verb, rest });
const TOM = { TOM: { preset: 'tom' } };

describe('the words', () => {
  it('say a manner: the verb, and what stands by it', () => {
    expect(goes('walk')).toEqual({});
    expect(goes('trudge').tired).toBe(1);
    expect(goes('storm').angry).toBeGreaterThan(1);
    expect(goes('limp')).toEqual({ limp: 1 });
    expect(goes('walk', ' heavily to the gate')).toEqual({ heavy: 0.8 });
    expect(goes('walk', ' to the gate, head down')).toEqual({ sad: 0.9 });
    expect(Object.keys(goes('tiptoe', ' quietly out')).sort()).toEqual(['light', 'sneaky']);
    expect(mannerInWords('limping')).toEqual({ limp: 1 });
    expect(mannerInWords('the light on the gate')).toEqual({});
    expect(bodyOfScene('sad, quiet').sad).toBeGreaterThan(0.3);
    expect(bodyOfScene('an old harbour')).toEqual({});
  });

  it('have their own speed', () => {
    const v = (verb: string) => paceOf({ verb, rest: '' }, 1.7);
    expect(v('hobble')).toBeLessThan(v('walk'));
    expect(v('stride')).toBeGreaterThan(v('walk'));
    expect(v('scurry')).toBeGreaterThan(v('stride'));
  });
});

describe('film.perform', () => {
  const going = (verb: string) =>
    `EXT. YARD - DAY\n\nTOM stands in the middle.\n\nTom ${verb} to the gate.\n\nTOM\nHere it is.\n`;

  it('walks as the verb says', () => {
    for (const [verb, said] of [
      ['trudges', /tired 1/],
      ['limps', /limp 1/],
      ['marches', /march 1/],
      ['saunters', /happy 0.3, proud 0.4|proud 0.4, happy 0.3/],
      ['skips', /^walks .*skip 1/],
      ['tiptoes', /^sneaks .*sneaky 0.8/],
    ] as const)
      expect(walk(perform(yard(going(verb), TOM), { apply: false })), verb).toMatch(said);
    expect(walk(perform(yard(going('walks'), TOM), { apply: false }))).toMatch(/m\/s\)$/);
  });

  it('bends whoever is sad, from the word on, and only in that scene', () => {
    const text =
      'EXT. YARD - DAY\n\nTOM stands in the middle.\n\nTOM\nWe had a good time here, all of us.\n\n' +
      'TOM\n(sadly)\nIt is over now, and nobody will come here any more.\n\n' +
      'EXT. YARD - NIGHT\n\nTOM stands in the middle.\n\nTOM\nThat was yesterday, and now it is today.\n';
    const y = yard(text, TOM, ['1', '2']);
    const r = perform(y);
    const act = r.scenes[0].acts.find((a) => /^stands and sits sad/.test(a.does))!;
    expect(act).toBeTruthy();
    const id = y.id('TOM');
    const events = stanceEvents(y.doc.getObject(id));
    expect(events.every((e) => e.scene === '1')).toBe(true);
    const shots = getShots(y.doc);
    const second = shots.find((s) => y.doc.getShotFilm(s.id).scene === '2')!;
    expect(stanceAt({}, events, second.frame_start)).toEqual({});
    expect(bowed(y.doc, id, act.frames[0] + 40)).toBeGreaterThan(bowed(y.doc, id, act.frames[0] - 4) + 6);
    // it comes over a second, not at once
    const quick = Array.from({ length: 24 }, (_v, i) => bowed(y.doc, id, act.frames[0] + i));
    for (let i = 1; i < quick.length; i++) expect(Math.abs(quick[i] - quick[i - 1])).toBeLessThan(4);
    expect(bowed(y.doc, id, second.frame_start + 10)).toBeLessThan(10);
    // again is the same; taken back is gone
    const before = JSON.stringify(events);
    perform(y);
    expect(JSON.stringify(stanceEvents(y.doc.getObject(id)))).toBe(before);
    clearActing(y.doc, '1');
    expect(stanceEvents(y.doc.getObject(id))).toEqual([]);
  });

  it('has an old man take longer than a young one, and the mood of the scene in both', () => {
    const text = going('walks');
    const speed = (who: object, mood = '') =>
      Number(
        /\(([\d.]+) m\/s/.exec(walk(perform(yard(text, { TOM: who }, ['1'], mood), { apply: false })))![1],
      );
    const young = speed({ preset: 'tom' });
    expect(speed({ preset: 'walter' })).toBeLessThan(0.85 * young);
    expect(speed({ preset: 'tom', habit: { walk: 'limp' } })).toBeLessThan(0.9 * young);
    const y = yard(text, TOM, ['1'], 'sad and quiet');
    expect(walk(perform(y))).toMatch(/sad 0\.\d/);
    expect(stanceEvents(y.doc.getObject(y.id('TOM')))[0].mix.sad).toBeGreaterThan(0.3);
  });

  it('leaves a stance that was given by hand', () => {
    const y = yard(going('walks').replace('TOM\nHere', 'TOM\n(angry)\nHere'), TOM);
    const first = getShots(y.doc)[0].frame_start;
    y.ok('character.stance', { character: 'TOM', style: 'proud', frame: first });
    perform(y, { replace: true });
    const events = stanceEvents(y.doc.getObject(y.id('TOM')));
    expect(events.map((e) => e.mix)).toEqual([{ proud: 1 }]);
  });
});

describe('fx.crowd with styles', () => {
  it('deals them out by the seed; what is for people left to chance is refused to characters', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nNobody is here.\n');
    const street = {
      path: [
        [-8, 0, 0],
        [8, 0, 0],
      ],
      count: 6,
      variants: 3,
      detail: 0.4,
    };
    const made = (o: object) =>
      (
        y.doc.getObject((y.ok('fx.crowd', { ...street, ...o }) as { crowd: string }).crowd)!.crowd as {
          bodies: string[];
        }
      ).bodies;
    const a = made({ name: 'A', styles: ['old', 'march', 'plain'] });
    expect(new Set(a).size).toBe(3);
    expect(made({ name: 'B', styles: ['old', 'march', 'plain'] })).toEqual(a);
    expect(made({ name: 'C', styles: ['happy'] })).not.toEqual(a);
    expect(() => y.ok('fx.crowd', { ...street, characters: ['tom'], styles: ['old'] })).toThrow(/habit/);
  });

  it('walks round in every one of them', () => {
    for (const walk of ['limp', 'skip', 'cold', 'sneaky'] as const)
      expect(
        crowdBody({ kind: 'man', habit: { walk } }, [{ name: 'walk', walk: 1.25 }], 0.2).missing,
      ).toEqual([]);
  });
});
