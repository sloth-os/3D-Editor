import { describe, expect, it } from 'vitest';
import { filmBreakdown, type ScriptDeed } from '../src';
import { filmEditor } from './film-script-fixture';

const TALK = 'ANNA and BEN stand by the well.\n\nANNA\nHello.\n\nBEN\nHello.\n\n';

/** What the last sentence of a scene with Anna and Ben has them do. */
function deeds(text: string): ScriptDeed[] {
  const e = filmEditor();
  e.ok('film.script_set', { text: `EXT. YARD - DAY\n\n${TALK}${text}\n` });
  return filmBreakdown(e.doc).scenes[0].beats.at(-1)!.deeds;
}
/** The ways of a deed as 'to BEN', 'on the table'. */
const ways = (d: ScriptDeed): string[] => d.ways.map((w) => `${w.how} ${w.who ?? w.where}`.trim());

describe('what a sentence has somebody do', () => {
  it('is one deed for each verb, in their order, with where it goes and the mood', () => {
    const [run, stop, ...more] = deeds('ANNA runs towards Ben and stops, shy.');
    expect(more).toEqual([]);
    expect(run).toMatchObject({ verb: 'run', kind: 'MOVE', partner: 'BEN', mood: null });
    expect(ways(run)).toEqual(['to BEN']);
    expect(stop).toMatchObject({ verb: 'stop', kind: 'POSE', mood: { expression: 'shy' } });
  });

  it('knows the thing something is done to, and where it is put', () => {
    const [pick, put] = deeds('Ben picks up the lamp and puts it on the table.');
    expect(pick).toMatchObject({ verb: 'pick', kind: 'HANDLE', object: 'the lamp', particle: 'up' });
    expect(put).toMatchObject({ verb: 'put', kind: 'HANDLE', object: '' });
    expect(ways(put)).toEqual(['on the table']);
  });

  it('knows whom it is given to', () => {
    expect(deeds('Anna throws the ball to Ben.')[0]).toMatchObject({ object: 'the ball', partner: 'BEN' });
    expect(deeds('Anna hands Ben the letter.')[0]).toMatchObject({ partner: 'BEN' });
    expect(deeds('Ben turns to Anna and nods.')[0]).toMatchObject({ verb: 'turn', partner: 'ANNA' });
  });

  it.each<[string, string, string[]]>([
    ['Anna sits down on the bench.', 'POSE', ['down', 'on the bench']],
    ['Ben walks out of the door.', 'EXIT', ['from the door']],
    ['Anna looks at the sea.', 'LOOK', ['to the sea']],
    ['They look at each other.', 'LOOK', ['to each other']],
    ['Anna lies down in the grass.', 'POSE', ['down', 'in the grass']],
  ])('%s', (text, kind, to) => {
    const [d] = deeds(text);
    expect(d.kind).toBe(kind);
    expect(ways(d)).toEqual(to);
  });

  it('shows in the face what the verb or a word says of it', () => {
    expect(deeds('Anna smiles at Ben.')[0].mood).toEqual({ expression: 'joy', amount: 0.7 });
    expect(deeds('Ben is sad.')[0].mood?.expression).toBe('sad');
    expect(deeds('Anna puts on a warm coat.')[0].mood).toBeNull();
    expect(deeds('Anna is not afraid.')[0].mood).toBeNull();
    // a word alone tells of whom was spoken of
    const [turn, fear, ...more] = deeds('Anna turns to the window. Fear.');
    expect(more).toEqual([]);
    expect(turn.kind).toBe('LOOK');
    expect(fear).toMatchObject({ verb: '', kind: 'FACE', mood: { expression: 'fear', amount: 1 } });
  });

  it('is nothing where nobody does it', () => {
    expect(deeds('The wind blows.')).toEqual([]);
  });
});
