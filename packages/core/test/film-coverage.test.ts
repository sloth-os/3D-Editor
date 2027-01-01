import { describe, expect, it } from 'vitest';
import {
  COVERAGE_STYLES,
  READ_SECONDS,
  giveTime,
  parseFountain,
  planCoverage,
  scriptScenes,
  type CoverageOptions,
  type CoverageShot,
} from '../src';

/** The plan of the last scene of a script. */
function plan(action: string, o: CoverageOptions = {}): CoverageShot[] {
  const all = scriptScenes(parseFountain(`EXT. YARD - DAY\n\n${action}\n`));
  return planCoverage(all[all.length - 1], { before: all[all.length - 2] ?? null, ...o });
}
const of = (shots: CoverageShot[], text: string): CoverageShot => shots.find((s) => s.text.includes(text))!;

const THREE =
  'ANNA (9), BEN and TOM stand in the yard.\n\nANNA\nHere we are at last.\n\nBEN\nSo it is.\n\nTOM\nWell.\n\n';

describe('the shots of a scene', () => {
  it('shows everybody who does something together, with room for them', () => {
    for (const style of COVERAGE_STYLES) {
      const run = of(plan(`${THREE}ANNA, BEN and TOM run to the gate.`, { style }), 'run to the gate');
      expect(run.who, style).toEqual(['ANNA', 'BEN', 'TOM']);
      expect(run.purpose).toBe('MASTER');
      expect(['full', 'wide', 'extreme_wide']).toContain(run.framing);
      const two = of(plan(`${THREE}ANNA and BEN open the letter.`, { style }), 'open the letter');
      expect(two.who).toEqual(['ANNA', 'BEN']);
      expect(['medium', 'full', 'wide', 'extreme_wide']).toContain(two.framing);
    }
  });

  it('is about those in a picture of the place who do something in it', () => {
    const first = (action: string) => plan(action)[0];
    expect(first('ANNA (9) walks through the yard.')).toMatchObject({ purpose: 'ESTABLISH', who: ['ANNA'] });
    expect(first('Rain. An empty yard.').who).toEqual([]);
    // the next one is not pressed into the same picture
    const shots = plan('ANNA (9) walks through the yard.\n\nBEN (40) sits on the steps and reads.');
    expect(shots[0].who).toEqual(['ANNA']);
    expect(of(shots, 'sits on the steps').who).toEqual(['BEN']);
  });

  it('cuts to what somebody does at the end of a way when they are there', () => {
    const action = `${THREE}Anna runs to the gate and looks out.`;
    const shots = plan(action);
    const [way, then] = shots.slice(-2);
    expect([way.text, then.text]).toEqual(['Anna runs to the gate', 'Anna looks out.']);
    // (the three were seen full just before: she runs in another size)
    expect([way.framing, then.framing]).toEqual(['wide', 'medium_close']);
    expect(way.beats.map((b) => b.beat)).toEqual(then.beats.map((b) => b.beat));
    // the cut falls where people going through it have found the way to end
    const beat = way.beats[0].beat;
    expect(plan(action, { ways: new Map([[beat, 3.2]]) }).at(-2)!.seconds).toBeCloseTo(3.2, 1);
    // one picture: long takes, a way without a goal, and what goes on in the way itself
    expect(plan(action, { style: 'LYRICAL' }).at(-1)!.text).toBe('Anna runs to the gate and looks out.');
    expect(plan(`${THREE}Anna runs through the yard and laughs.`).at(-1)!.text).toMatch(/runs .* and laughs/);
    expect(plan(`${THREE}Anna walks to the chair and sits down.`).at(-1)!.text).toMatch(/walks .* and sits/);
  });

  it('leaves at the end of the film, but not somebody who goes somewhere', () => {
    const end = (action: string, last = true) => plan(`Rain.\n\nWind.\n\n${action}`, { last }).pop()!;
    expect(end('ANNA (9) sits on the steps and reads.').move).toBe('pull_out');
    expect(end('ANNA (9) sits on the steps and reads.', false).move).not.toBe('pull_out');
    expect(end('ANNA (9) runs through the yard and laughs.').move).toBe('tracking_follow');
  });

  it('shows a thing as large as it is, and what is large or far with the eyes of who looks', () => {
    const sizes = { lantern: 'insert', piano: 'medium', church: 'wide' } as const;
    const sizeOf = (what: string) => sizes[what.toLowerCase().split(' ').pop() as keyof typeof sizes] ?? null;
    const looks = (at: string) =>
      plan(`ANNA (9) waits in the yard.\n\nShe looks at the ${at}.`, { sizeOf }).find(
        (s) => s.what === `the ${at}`,
      )!;
    expect(looks('lantern')).toMatchObject({ purpose: 'INSERT', framing: 'insert', who: [] });
    expect(looks('piano')).toMatchObject({ purpose: 'INSERT', framing: 'medium' });
    expect(looks('church')).toMatchObject({ purpose: 'POV', framing: 'pov', who: ['ANNA'] });
    expect(looks('horizon')).toMatchObject({ purpose: 'POV', who: ['ANNA'] });
    // a large thing takes the time of a large picture
    expect(looks('church').seconds).toBeGreaterThanOrEqual(0.75 * READ_SECONDS.wide);
  });

  it('ends a film with a move of the camera, but never through somebody’s own head', () => {
    const end = (action: string) => plan(action, { last: true }).at(-1)!;
    expect(end('ANNA (9) walks out over the hill.')).toMatchObject({ move: 'pull_out' });
    const view = end('ANNA (9) waits in the yard.\n\nShe looks at the horizon.');
    expect(view.purpose).toBe('POV');
    expect(view.move).toBe('locked_off');
  });

  it('keeps to who holds a thing while something happens to it', () => {
    const shots = plan(`${THREE}ANNA lifts a lamp. The wind blows its flame out.`);
    expect(of(shots, 'flame out')).toMatchObject({ who: ['ANNA'], purpose: 'ACTION' });
    expect(of(shots, 'flame out').text).toContain('lifts a lamp');
  });

  it('shows somebody and what comes close to them, and two with what is between them', () => {
    const moth = of(plan(`${THREE}ANNA smiles. She waits.\n\nA moth flies past her face.`), 'moth');
    expect(moth).toMatchObject({ who: ['ANNA'], what: 'a moth', framing: 'medium_close' });
    const seed = of(plan(`${THREE}BEN laughs. TOM nods.\n\nA seed floats between them.`), 'seed');
    expect(seed).toMatchObject({ purpose: 'TWO_SHOT', who: ['BEN', 'TOM'], what: 'a seed' });
  });

  it('looks out of a window with the eyes of who stands there', () => {
    const shots = plan('ANNA (9) waits.\n\nShe turns to the window.\n\nA small boat with a red sail.');
    expect(of(shots, 'red sail')).toMatchObject({ purpose: 'POV', who: ['ANNA'], what: 'a small boat' });
  });
});

describe('who comes in, and what goes over', () => {
  it('shows nobody before they come in, and cuts to them when they do', () => {
    const shots = plan(
      'ANNA sits on the steps, a book in her lap. She turns a page.\n\nBEN comes in from the left.\n\nBEN\nThere you are.',
    );
    const comes = shots.findIndex((s) => s.text.includes('comes in'));
    expect(comes).toBeGreaterThan(0);
    for (const s of shots.slice(0, comes)) expect(s.who, s.text).not.toContain('BEN');
    expect(shots[comes].who[0]).toBe('BEN');
    // from the first frame of the picture on
    expect(shots[comes].beats[0].at).toBeLessThan(0.1);
  });

  it('shows both when one gives the other something, and all of the way when it is thrown', () => {
    const start = 'ANNA and BEN stand in the yard. Anna holds a BALL.\n\n';
    const gives = of(plan(`${start}Anna gives the ball to Ben.`), 'gives');
    expect(gives).toMatchObject({ purpose: 'TWO_SHOT', framing: 'medium', angle: 'front' });
    expect([...gives.who].sort()).toEqual(['ANNA', 'BEN']);
    const shots = plan(`${start}Anna throws the ball to Ben.\n\nBen catches the ball.`);
    const throws = of(shots, 'throws');
    expect(throws).toMatchObject({ purpose: 'TWO_SHOT', framing: 'full' });
    // and it is caught in the same picture
    expect(of(shots, 'catches')).toBe(throws);
    // the same when it is taken from somebody
    const takes = of(plan(`${start}Ben takes the ball from Anna.`), 'takes');
    expect([takes.purpose, [...takes.who].sort()]).toEqual(['TWO_SHOT', ['ANNA', 'BEN']]);
    // what is put somewhere is about who does it
    expect(of(plan(`${start}Anna puts the ball on the steps.`), 'puts').who).toEqual(['ANNA']);
  });
});

describe('texts on the picture', () => {
  const ANNA = 'ANNA (9) walks through the yard.';
  const BEN = 'BEN (40) sits on the steps and reads.';
  const captions = (action: string, o?: CoverageOptions) => plan(action, o).map((s) => [s.text, s.caption]);

  it('lie on the picture of what they stand with', () => {
    for (const style of COVERAGE_STYLES) {
      expect(of(plan(`${ANNA}\nSUPER: Autumn\n\n${BEN}`, { style }), ANNA).caption, style).toBe('Autumn');
      expect(of(plan(`${ANNA}\n\n${BEN}\nSUPER: Autumn`, { style }), BEN).caption, style).toBe('Autumn');
    }
    // what stands before the first sentence opens the scene
    expect(captions(`SUPER: Autumn\n\n${ANNA}\n\n${BEN}`)).toEqual([
      [ANNA, 'Autumn'],
      [BEN, ''],
    ]);
  });

  it('follow each other from picture to picture, and share the last one', () => {
    const both = [
      [ANNA, 'London'],
      [BEN, 'Autumn'],
    ];
    expect(captions(`${ANNA}\nSUPER: London\nSUPER: Autumn\n\n${BEN}`)).toEqual(both);
    expect(captions(`${ANNA}\n\nSUPER: London\n\nSUPER: Autumn\n\n${BEN}`)).toEqual(both);
    expect(captions('SUPER: London\n\nSUPER: Autumn')).toEqual([['YARD', 'London\nAutumn']]);
  });

  it('have the time to be read, wherever they come to lie', () => {
    const long = 'A long time ago, in a town by the sea';
    for (const style of COVERAGE_STYLES)
      for (const action of [
        `SUPER: ${long}\n\nANNA waves.\n\n${BEN}`,
        `ANNA waves.\nSUPER: ${long}\n\n${BEN}`,
        // the first one has the picture of the place, this one waits for the next
        `SUPER: Once\n\nSUPER: ${long}\n\nANNA waves.\n\n${BEN}`,
      ]) {
        const shot = plan(action, { style }).find((s) => s.caption === long)!;
        expect(shot.seconds, `${style}: ${action}`).toBeGreaterThan(4);
      }
    expect(plan(`SUPER: Once\n\nSUPER: ${long}`)[0].seconds).toBeGreaterThan(4);
  });
});

describe('more time for a sentence', () => {
  const shots = plan(
    'ANNA and BEN stand in the yard.\n\nAnna picks up a stone.\n\nBen laughs.\n\nBEN\nYou and your stones.',
  );
  const total = (l: readonly CoverageShot[]) => l.reduce((n, s) => n + s.seconds, 0);

  it('has its shot last longer, and moves what comes after it in that shot', () => {
    const picks = shots.find((s) => s.text.includes('picks up'))!;
    const beat = picks.beats.find((b) => b.length > 0 && of(shots, 'picks up').beats.includes(b))!.beat;
    const more = giveTime(shots, new Map([[beat, 2]]));
    expect(total(more)).toBeCloseTo(total(shots) + 2, 6);
    expect(more).toHaveLength(shots.length);
    const changed = more.filter((s, i) => s.seconds !== shots[i].seconds);
    expect(changed).toHaveLength(1);
    const [own] = changed;
    const was = shots[more.indexOf(own)];
    const at = was.beats.find((b) => b.beat === beat)!;
    expect(own.beats.find((b) => b.beat === beat)!.length).toBeCloseTo(at.length + 2, 6);
    own.beats.forEach((b, i) => {
      const later = was.beats[i].at >= at.at + at.length - 0.05;
      expect(b.at).toBeCloseTo(was.beats[i].at + (later ? 2 : 0), 6);
    });
  });

  it('leaves the plan it is given alone, and forgets a sentence nobody sees', () => {
    const before = JSON.stringify(shots);
    expect(giveTime(shots, new Map([[99, 3]]))).toEqual(shots);
    giveTime(shots, new Map([[0, 3]]));
    expect(JSON.stringify(shots)).toBe(before);
  });
});
