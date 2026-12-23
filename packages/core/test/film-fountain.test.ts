import { describe, expect, it } from 'vitest';
import {
  FOUNTAIN_TYPES,
  fountainPlain,
  fountainSpans,
  parseFountain,
  writeFountain,
  type FountainElement,
  type FountainScript,
} from '../src';
import { HARBOUR } from './film-script-fixture';

/** Types and texts, the short way to say what a script was read as. */
const read = (text: string) => parseFountain(text).elements.map((e): [string, string] => [e.type, e.text]);
const lines = (...l: string[]) => l.join('\n');

describe('reading a Fountain script', () => {
  it('tells headings, action, cues, what is said and transitions apart', () => {
    const s = parseFountain(HARBOUR);
    expect(s.title_page.map((f) => [f.key, f.value])).toEqual([
      ['Title', 'The Paper Boat'],
      ['Credit', 'written by'],
      ['Author', 'M. Lindqvist'],
      ['Contact', 'The Harbour Office\nPier 3'],
    ]);
    const of = (t: string) => s.elements.filter((e) => e.type === t).map((e) => e.text);
    expect(of('SCENE_HEADING')).toEqual([
      'EXT. HARBOUR - DAWN',
      "INT. OTTO'S SHED - CONTINUOUS",
      'EXT. HARBOUR - DAY',
    ]);
    expect(of('TRANSITION')).toEqual(['FADE IN:', 'CUT TO:', 'FADE OUT.']);
    expect(new Set(of('CHARACTER'))).toEqual(new Set(['MILA', 'OTTO']));
    expect(of('PARENTHETICAL')).toEqual(['without looking up', 'beat', 'whispering']);
    expect(of('SYNOPSIS')).toEqual(['Otto shows her the red boat.']);
    expect(of('CENTERED')).toEqual(['THE END']);
    const letter = s.elements.find((e) => e.text.includes('LETTER'))!;
    expect(letter.notes).toEqual(['Is the letter readable?']);
    expect(letter.text).toMatch(/mast\.$/);
    // places in the text
    const cue = s.elements.find((e) => e.type === 'CHARACTER')!;
    expect(HARBOUR.slice(cue.from, cue.to)).toBe('OTTO');
    expect(HARBOUR.split('\n')[cue.line! - 1]).toBe('OTTO');
  });

  it('follows the marks that force a type, and the numbers of scenes', () => {
    expect(
      parseFountain(
        lines(
          '.SNIPER SCOPE POV #12A#',
          '',
          '@McCLANE (O.S.) (CONT’D)',
          'Yippee.',
          '',
          '!SCANNING THE AISLES...',
          'Where is that pit boss?',
          '',
          '> Burn to white.',
          '',
          '>THE END<',
          '',
          '...where silence falls.',
          '',
          '===',
          '',
          '~Willy Wonka! Willy Wonka!',
          '',
          '## The middle',
          '',
          '= She leaves.',
        ),
      ).elements.map(({ raw: _raw, from: _f, to: _t, line: _l, ...e }) => e),
    ).toEqual([
      { type: 'SCENE_HEADING', text: 'SNIPER SCOPE POV', scene_number: '12A' },
      { type: 'CHARACTER', text: 'McCLANE', extensions: ['O.S.', 'CONT’D'], dual: false },
      { type: 'DIALOGUE', text: 'Yippee.' },
      { type: 'ACTION', text: 'SCANNING THE AISLES...\nWhere is that pit boss?' },
      { type: 'TRANSITION', text: 'Burn to white.' },
      { type: 'CENTERED', text: 'THE END' },
      { type: 'ACTION', text: '...where silence falls.' },
      { type: 'PAGE_BREAK', text: '' },
      { type: 'LYRICS', text: 'Willy Wonka! Willy Wonka!' },
      { type: 'SECTION', text: 'The middle', depth: 2 },
      { type: 'SYNOPSIS', text: 'She leaves.' },
    ]);
    for (const h of [
      'INT./EXT. CAR - DAY',
      'int. kitchen - night',
      'I/E SHIP',
      'EXT BRIDGE - DAY',
      'EST. CITY',
    ])
      expect(read(`${h}\n\nx`)[0], h).toEqual(['SCENE_HEADING', h]);
    for (const a of ['INTERIOR LIGHT', 'Extra people come.', 'Est modus in rebus.'])
      expect(read(`${a}\n\nx`)[0][0], a).toBe('ACTION');
  });

  it('keeps what a character says together: parentheses, empty lines with two spaces, two at once', () => {
    const s = parseFountain(
      lines(
        'BRICK',
        'Screw retirement.',
        '',
        'STEEL ^',
        '(to himself,',
        'very low)',
        'One.',
        '  ',
        'Two.',
        '~la la',
        '',
        'He leaves.',
      ),
    );
    expect(s.elements.map((e) => [e.type, e.text, e.dual ?? null])).toEqual([
      ['CHARACTER', 'BRICK', false],
      ['DIALOGUE', 'Screw retirement.', null],
      ['CHARACTER', 'STEEL', true],
      ['PARENTHETICAL', 'to himself,\nvery low', null],
      ['DIALOGUE', 'One.\n\nTwo.', null],
      ['LYRICS', 'la la', null],
      ['ACTION', 'He leaves.', null],
    ]);
  });

  it('sets notes and boneyards apart without breaking what they stand in', () => {
    const s = parseFountain(
      lines(
        'INT. HALL - DAY',
        '/* INT. OLD HALL - NIGHT',
        '',
        'All of this',
        'is cut. */',
        '',
        'ANNA',
        '[[softer?]]',
        'Hello /*there*/ you.',
        '/* one take */',
        'Bye.',
        '',
        '[[A note of its own',
        '  ',
        'over an empty line]]',
        '',
        'She [[Anna]] goes.',
        '',
        'An open [[ bracket',
        '',
        'and an open /* bone',
      ),
    );
    expect(s.elements.map((e) => [e.type, e.text, e.notes ?? []])).toEqual([
      ['SCENE_HEADING', 'INT. HALL - DAY', []],
      ['BONEYARD', ' INT. OLD HALL - NIGHT\n\nAll of this\nis cut. ', []],
      ['CHARACTER', 'ANNA', []],
      ['NOTE', 'softer?', []],
      ['DIALOGUE', 'Hello you.\nBye.', []],
      ['NOTE', 'A note of its own\n  \nover an empty line', []],
      ['ACTION', 'She goes.', ['Anna']],
      ['ACTION', 'An open [[ bracket', []],
      ['ACTION', 'and an open /* bone', []],
    ]);
    expect(writeFountain(s)).toBe(s.source);
  });

  it('reads what people write without the empty lines, and what only looks like a cue', () => {
    expect(
      read(
        lines(
          'Title: Late',
          'INT. KITCHEN - DAY',
          'Anna stirs a pot.',
          'ANNA:',
          'Dinner!',
          'BEN',
          'Coming.',
          'ANNA',
          'Now.',
          'BEN',
          'NO!',
          'CUT TO:',
          'EXT. GARDEN - NIGHT',
          'Dark.',
          '',
          'BOOM!',
          'The shed is gone.',
          '',
          'MOMENTS LATER',
          'Smoke.',
        ),
      ),
    ).toEqual([
      ['SCENE_HEADING', 'INT. KITCHEN - DAY'],
      ['ACTION', 'Anna stirs a pot.'],
      ['CHARACTER', 'ANNA'],
      ['DIALOGUE', 'Dinner!'],
      ['CHARACTER', 'BEN'],
      ['DIALOGUE', 'Coming.'],
      ['CHARACTER', 'ANNA'],
      ['DIALOGUE', 'Now.'],
      ['CHARACTER', 'BEN'],
      ['DIALOGUE', 'NO!\nCUT TO:'],
      ['SCENE_HEADING', 'EXT. GARDEN - NIGHT'],
      ['ACTION', 'Dark.'],
      ['ACTION', 'BOOM!\nThe shed is gone.'],
      ['ACTION', 'MOMENTS LATER\nSmoke.'],
    ]);
    // a script without a title page that begins with what looks like a key of one
    expect(parseFountain('FADE IN:\n\nEXT. SEA - DAY\n').title_page).toEqual([]);
    expect(read('GROßVATER\nJa.')[0]).toEqual(['CHARACTER', 'GROßVATER']);
    expect(read('')).toEqual([]);
  });
});

describe('writing a Fountain script', () => {
  const TEXTS = [
    HARBOUR,
    HARBOUR.replace(/\n/g, '\r\n'),
    `\uFEFF\n\n  \n${HARBOUR}\n\n\n`,
    '',
    '\n  \n',
    'no line break',
    '[[only a note]]',
    '\n/* only a bone */\n\n',
    'a [[b]] c /* d\n\ne */ f\n   \n  @x\ny',
  ];

  it('gives back exactly what was read', () => {
    for (const t of TEXTS) expect(writeFountain(parseFountain(t))).toBe(t);
  });

  it('gives back any text at all, in the same pieces when it is read again', () => {
    // texts made of the marks Fountain knows, from a fixed sequence
    let seed = 7;
    const next = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n;
    const bits = [
      '\n',
      '\n\n',
      ' ',
      '  ',
      '\t',
      'INT. A - DAY',
      'EXT. B',
      'ANNA',
      'BEN ^',
      '(x)',
      '(',
      ')',
      '>',
      '<',
    ];
    bits.push(
      '.',
      '!',
      '@',
      '#',
      '#1#',
      '=',
      '===',
      '~',
      '[[',
      ']]',
      '/*',
      '*/',
      '*',
      '**',
      '_',
      '\\',
      'word',
      ':',
    );
    bits.push('Title:', 'CUT TO:', '\r\n', 'é🌊', '...', 'Hello there.');
    for (let k = 0; k < 1500; k++) {
      const t = Array.from({ length: 1 + next(30) }, () => bits[next(bits.length)]).join('');
      const s = parseFountain(t);
      expect(writeFountain(s)).toBe(t);
      for (const e of s.elements) {
        expect(FOUNTAIN_TYPES).toContain(e.type);
        expect(e.from!).toBeLessThan(e.to!);
      }
    }
  });

  it('writes pieces a program made in standard form, with a mark where they would read as something else', () => {
    const made: FountainElement[] = [
      { type: 'SCENE_HEADING', text: 'INT. LAB - NIGHT', scene_number: '4' },
      { type: 'ACTION', text: 'THE DOOR\nopens.' },
      { type: 'ACTION', text: '#1 on the list.' },
      { type: 'CHARACTER', text: 'McCoy', extensions: ['V.O.'] },
      { type: 'PARENTHETICAL', text: 'low' },
      { type: 'DIALOGUE', text: 'One.\n\nTwo.' },
      { type: 'CHARACTER', text: 'ANNA', dual: true },
      { type: 'DIALOGUE', text: 'Three.' },
      { type: 'TRANSITION', text: 'DISSOLVE TO:' },
      { type: 'TRANSITION', text: 'Slow fade.' },
      { type: 'CENTERED', text: 'THE END' },
      { type: 'SECTION', text: 'Act two', depth: 1 },
      { type: 'SYNOPSIS', text: 'It ends.' },
      { type: 'LYRICS', text: 'la\nlo' },
      { type: 'PAGE_BREAK', text: '' },
      { type: 'NOTE', text: 'later' },
      { type: 'SCENE_HEADING', text: 'SOMEWHERE ELSE' },
    ];
    const script: Pick<FountainScript, 'elements' | 'title_page'> = {
      title_page: [
        { key: 'Title', value: 'Two\nLines' },
        { key: 'Author', value: 'A' },
      ],
      elements: made,
    };
    const text = writeFountain(script);
    const back = parseFountain(text);
    expect(back.title_page.map(({ raw: _raw, ...f }) => f)).toEqual(script.title_page);
    expect(back.elements.map((e) => [e.type, e.text])).toEqual(made.map((e) => [e.type, e.text]));
    expect(back.elements[0].scene_number).toBe('4');
    expect(back.elements.filter((e) => e.type === 'CHARACTER').map((e) => [e.extensions, e.dual])).toEqual([
      [['V.O.'], false],
      [[], true],
    ]);
    // writing it again changes nothing
    expect(writeFountain(back)).toBe(text);
  });

  it('changes one piece and leaves every other character alone', () => {
    const s = parseFountain(HARBOUR);
    const e = s.elements.find((x) => x.text === "That won't get far.")!;
    e.text = 'That will sink.';
    delete e.raw;
    expect(writeFountain(s)).toBe(HARBOUR.replace("That won't get far.", 'That will sink.'));
  });

  it('reads long and hostile texts in a time that grows with their length', () => {
    const t0 = performance.now();
    for (const bit of [
      '/*',
      '[[',
      '[[ x\n\n',
      '(',
      '*a',
      '_',
      '\n',
      'A\n',
      '#',
      '>',
      '***',
      'INT. A - DAY\n',
      '[[]]',
    ])
      expect(writeFountain(parseFountain(bit.repeat(40_000))).length).toBe(bit.length * 40_000);
    for (const t of [
      `INT. A${' '.repeat(300_000)}B`,
      `A${' '.repeat(300_000)}(`,
      `${'A '.repeat(100_000)}TO`,
    ])
      expect(writeFountain(parseFountain(`${t}\nx`))).toBe(`${t}\nx`);
    fountainSpans('*a _b **c '.repeat(20_000));
    expect(performance.now() - t0).toBeLessThan(6000);
  });
});

describe('emphasis', () => {
  const styled = (t: string) =>
    fountainSpans(t).map((s) => [
      s.text,
      `${s.bold ? 'b' : ''}${s.italic ? 'i' : ''}${s.underline ? 'u' : ''}`,
    ]);

  it('gives the styles of a text', () => {
    expect(styled('a *b* **c** ***d*** _e_')).toEqual([
      ['a ', ''],
      ['b', 'i'],
      [' ', ''],
      ['c', 'b'],
      [' ', ''],
      ['d', 'bi'],
      [' ', ''],
      ['e', 'u'],
    ]);
    expect(styled('_all **of** it_')).toEqual([
      ['all ', 'u'],
      ['of', 'bu'],
      [' it', 'u'],
    ]);
    expect(styled('***both* one**')).toEqual([
      ['both', 'bi'],
      [' one', 'b'],
    ]);
  });

  it('leaves alone what is no pair, is escaped, stands in a word or goes over a line', () => {
    for (const t of ['2 * 3 * 4', '5*', 'a_file_name', '*open', '*one\ntwo*', '****'])
      expect(fountainPlain(t)).toBe(t);
    expect(fountainPlain('\\*not\\* a \\_mark\\_')).toBe('*not* a _mark_');
    expect(fountainPlain('Run, **RUN**!')).toBe('Run, RUN!');
  });
});
