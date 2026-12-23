import { describe, expect, it } from 'vitest';
import {
  COVERAGE_STYLES,
  READ_SECONDS,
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
