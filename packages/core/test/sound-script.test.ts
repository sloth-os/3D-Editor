import { beforeAll, describe, expect, it } from 'vitest';
import {
  inSpace,
  renderRecipe,
  saidSounds,
  searchSounds,
  findSoundGenerator,
  stripStart,
  filmTimeline,
  type PcmSound,
  type StripData,
} from '../src';
import { loudestOf } from '../src/audio/dsp/level';
import { sceneMood } from '../src/audio/music/scene-mood';
import { checkSoundParams } from '../src/audio/placing';
import { lineSpace } from '../src/audio/voice/line-space';
import { BEGINS, STOPS, weatherTold } from '../src/audio/picture/weather';
import { yardFilm, type Yard } from './film-yard-fixture';

/* A film of which nothing is known but its script: weather, lines, moods, words that are sounds. */

describe('the weather a script tells of', () => {
  it.each([
    ['The storm is over. Birds sing.', 'rain wind snow thunder'],
    ['The rain has stopped.', 'rain thunder'],
    ['EXT. MEADOW - AFTER THE STORM', 'rain wind snow thunder'],
    ['No wind. Nothing moves.', 'wind'],
  ])('%s: it is over', (text, over) => {
    const w = weatherTold(text);
    expect(w.over.join(' ')).toBe(over);
    expect(w.says).toEqual([]);
  });

  it.each([
    ['Rain begins to fall on the window.', 'rain', BEGINS],
    ['It starts to snow.', 'snow', BEGINS],
    ['The storm breaks.', 'wind', BEGINS],
    ['The rain slowly eases.', 'rain', STOPS],
    ['It stops raining.', 'rain', STOPS],
    ['The storm passes.', 'thunder', STOPS],
  ] as const)('%s: that is a moment', (text, what, table) => {
    expect(table[what].test(text)).toBe(true);
    expect(weatherTold(text).says.length).toBeGreaterThan(0);
  });

  it('is not read from what only sounds like it', () => {
    for (const text of ['She has a brainstorm.', 'He wears a raincoat.', 'The train passes in the night.'])
      expect(weatherTold(text), text).toMatchObject({ says: [], over: [], stops: [] });
    expect(weatherTold('A stormy night. Rain and waves.').over).toEqual([]);
    for (const k of ['rain', 'wind'] as const) {
      expect(BEGINS[k].test('He walks through the rain and the storm.')).toBe(false);
      expect(STOPS[k].test('He walks through the rain and the storm.')).toBe(false);
    }
  });
});

describe('words that are sounds', () => {
  it.each([
    ['The kettle whistles on the stove.', 'sfx.kitchen', { kind: 'KETTLE' }],
    ['Tom whistles a tune.', 'sfx.whistle', { kind: 'TUNE' }],
    ['She whistles for the dog.', 'sfx.whistle', { kind: 'CALL' }],
    ['The referee blows his whistle.', 'sfx.whistle', { kind: 'PEA' }],
    ['Birds sing outside.', 'ambience.birds', {}],
    ['Waves crash on the rocks.', 'sfx.splash', {}],
    ['A wolf howls.', 'sfx.dog', { kind: 'HOWL' }],
    ['A cow moos.', 'sfx.farm_animal', { kind: 'COW' }],
    ['The clock ticks.', 'sfx.clock', { kind: 'KITCHEN' }],
    ['A shot rings out.', 'sfx.explosion', { kind: 'BANG' }],
    ['A helicopter flies over the house.', 'sfx.aircraft', { kind: 'HELICOPTER' }],
    ['He pours tea into a cup.', 'sfx.pour', { into: 'CUP' }],
    ['The baby cries.', 'voice.sound', { kind: 'CRY' }],
    ['It breaks on the stones.', 'sfx.glass_break', { kind: 'GLASS' }],
    ['The plate breaks into a thousand pieces.', 'sfx.glass_break', { kind: 'GLASS' }],
    ['A computer beeps.', 'sfx.blip', {}],
  ])('%s', (text, generator, params) => {
    const said = saidSounds(text);
    expect(said.map((s) => s.source.generator)).toEqual([generator]);
    expect(said[0].source.params).toMatchObject(params);
    expect(() => checkSoundParams(findSoundGenerator(generator)!, said[0].source.params)).not.toThrow();
  });

  it.each([
    'No dog barks.',
    'The phone does not ring.',
    'The telephone never rings.',
    'The bell stops ringing.',
    'He crashes on the sofa.',
    'It breaks her heart.',
    'She turns into a side street.',
    'He closes his eyes at the door.',
    'The sirens of the sea sing.',
  ])('%s is silent', (text) => expect(saidSounds(text)).toEqual([]));

  it('thunder that crashes is thunder and nothing else', () =>
    expect(saidSounds('Thunder crashes.').map((s) => s.what)).toEqual(['thunder']));
});

it('the library knows whistling before the slide whistle', () => {
  expect(searchSounds('whistle')[0].id).toBe('sfx.whistle');
  expect(searchSounds('footsteps')[0].id).toBe('sfx.footsteps');
});

describe('where a line comes from', () => {
  const at = (
    extensions: string[],
    o: { parenthetical?: string; int_ext?: 'INT' | 'EXT'; speaker?: string } = {},
  ) =>
    lineSpace(
      { extensions, parenthetical: o.parenthetical ?? '', speaker: o.speaker ?? 'ANNA' },
      { int_ext: o.int_ext ?? 'INT' },
      /shout/.test(o.parenthetical ?? '') ? 'SHOUT' : 'NORMAL',
    );

  it('is read from the brackets round it', () => {
    expect(at(['ON THE PHONE'])!.room!.type).toBe('PHONE');
    expect(at(['V.O.'], { parenthetical: 'on the telephone' })!.room!.type).toBe('PHONE');
    expect(at(['OVER RADIO'])!.room!.type).toBe('RADIO');
    expect(at([], { parenthetical: 'through the door' })!.room!.type).toBe('NEXT_DOOR');
    expect(at(['O.S.'], { parenthetical: 'shouting', int_ext: 'EXT' })).toMatchObject({ gain_db: -2 });
    expect(at([], { parenthetical: 'from afar', int_ext: 'EXT' })!.lowpass).toBeLessThan(4000);
    // a narrator is in no room
    expect(at(['V.O.'])).toEqual({ room: null, gain_db: 0 });
    expect(at([], { speaker: 'NARRATOR' })!.room).toBeNull();
    // what says nothing of it leaves the line in the room of its scene
    for (const plain of [at([]), at(["CONT'D"]), at(['O.S.']), at([], { parenthetical: 'softly' })])
      expect(plain).toBeNull();
  });

  it('a telephone takes the colour of a voice, not its loudness', () => {
    const line = renderRecipe({
      generator: 'voice.speech',
      params: { text: 'The bridge is flooded.' },
      seed: 1,
    });
    const call: PcmSound = inSpace(line, { room: { type: 'PHONE', amount: 1 }, lowpass: 0 });
    expect(Math.abs(loudestOf(call.channels[0]) - loudestOf(line.channels[0]))).toBeLessThan(1);
  });
});

const SCRIPT = `Title: The Gate

EXT. YARD - DAY

ANNA stands at the gate. Rain begins to fall.

Anna waits for a long time in the rain and looks down the road.

ANNA
Nobody will come today.

BEN (ON THE PHONE)
I am late.

Thunder. The gate rattles.

Anna runs.

The rain stops. Anna looks up.

INT. HOUSE - DAY

The storm is over. Birds sing outside. Anna laughs.

ANNA
(whispering)
It is over.
`;

describe('a film that is only told', () => {
  let y: Yard;
  const own = (re: RegExp): StripData[] =>
    y.doc
      .getFilm()
      .sound_design!.strips.filter((d) => re.test(d.key))
      .map((d) => y.doc.getStrip(d.strip)!);
  const start = (s: StripData) => stripStart(filmTimeline(y.doc), s)!;
  const named = (re: RegExp) => y.doc.listStrips().filter((s) => re.test(s.name));

  beforeAll(() => {
    y = yardFilm(SCRIPT, ['1', '2']);
    y.mark('Gate', [6, 3.8, 0]);
    y.actor('Anna');
    y.actor('Ben');
    y.ok('film.shots_from_script', {});
    y.ok('sound.speak_script', {});
    y.ok('sound.design', { parts: ['PLACES', 'SCRIPT'] });
  }, 120_000);

  it('rains from the sentence in which the rain begins to the one in which it stops', () => {
    const rains = named(/rain/);
    expect(rains).toHaveLength(1);
    const [rain] = rains;
    const scene = filmTimeline(y.doc).shots.filter((s) => s.film.scene === '1');
    const end = scene[scene.length - 1].start + scene[scene.length - 1].length;
    expect(start(rain)).toBeGreaterThan(scene[0].start + 12);
    expect(start(rain) + rain.frame_length).toBeLessThan(end);
    expect(rain.fade_in).toBeGreaterThan(24);
  });

  it('has the one thunder the script is about, and none after the storm', () => {
    const all = named(/thunder/);
    const [said] = own(/^script:.*thunder/);
    expect(said).toBeDefined();
    for (const t of all) {
      expect(start(t)).toBeGreaterThanOrEqual(start(said));
      if (t.id !== said.id) expect(Math.abs(start(t) - start(said))).toBeGreaterThan(24 * 4);
      expect(filmTimeline(y.doc).shots.find((s) => s.shot.id === t.shot)!.film.scene).toBe('1');
    }
    expect(own(/^script:2:.*birds/)).toHaveLength(1);
  });

  it('frightens nobody before the thunder is heard', () => {
    y.ok('film.perform', {});
    y.ok('sound.design', { parts: ['PLACES', 'SCRIPT', 'TOUCHES'] });
    const [gasp] = named(/gasp/);
    const [said] = own(/^script:.*thunder/);
    expect(start(gasp) - start(said)).toBeGreaterThan(24 * 0.2);
    expect(start(gasp) - start(said)).toBeLessThan(24 * 1.5);
  });

  it('has everybody laugh with the voice they speak with, in the cast or not', () => {
    const sound = (re: RegExp) => y.doc.getSound(named(re)[0].sound!)!.recipe!;
    expect(sound(/Anna: laugh/).params.pitch).toBe(sound(/^ANNA/).params.pitch);
  });

  it('has Ben at the other end of the line, and keeps how his strip was mixed when he is spoken again', () => {
    const ben = () => named(/^BEN/)[0];
    expect(ben().room).toEqual({ type: 'PHONE', amount: 1 });
    expect(named(/^ANNA/)[0].room).toBeUndefined();
    y.ok('sound.space', { strip: ben().id, room: 'RADIO', lowpass: 3000 });
    y.ok('sound.speak_script', { role: 'BEN', again: true, seed: 2 });
    expect(ben()).toMatchObject({ room: { type: 'RADIO' }, lowpass: 3000 });
  });

  it('has its music follow what happens', () => {
    const r = y.ok('sound.score', {}) as {
      sections: { mood: string }[];
      theme: number;
      strip: string;
      moods_by_the_script: { scene: string; mood: string; by: string[] }[];
    };
    expect(r.moods_by_the_script.map((m) => m.scene)).toContain('2');
    expect(r.sections.length).toBeGreaterThan(0);
    // once more keeps the motif and the level somebody gave it
    y.doc.updateStrip(r.strip, { gain_db: -7 });
    const again = y.ok('sound.score', { mood: 'SAD' }) as typeof r;
    expect(again.theme).toBe(r.theme);
    expect(y.doc.getStrip(again.strip)!.gain_db).toBe(-7);
  });
});

describe('somebody whistles', () => {
  it('and stops before the next words', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nAnna whistles a tune.\n\nANNA\nThere you are.\n', ['1']);
    y.actor('Anna');
    y.ok('film.shots_from_script', {});
    y.ok('sound.speak_script', {});
    y.ok('sound.design', { parts: ['SCRIPT'] });
    const film = filmTimeline(y.doc);
    const strip = (re: RegExp) => y.doc.listStrips().find((s) => re.test(s.name))!;
    const [tune, line] = [strip(/^whistling/), strip(/^ANNA/)];
    expect(tune.frame_length).toBeGreaterThan(12);
    expect(stripStart(film, tune)! + tune.frame_length).toBeLessThan(stripStart(film, line)!);
  });
});

describe('a scene that tells no mood before one that does', () => {
  it('does not give away what is coming, and has the thunder without rain', () => {
    const y = yardFilm(
      'EXT. YARD - DAY\n\nA table and two chairs.\n\nEXT. HILL - NIGHT\n\nThunder and lightning. Everybody is afraid.\n',
      ['1', '2'],
    );
    y.ok('film.shots_from_script', {});
    const r = y.ok('sound.score', {}) as { sections: { mood: string }[] };
    expect(r.sections.map((s) => s.mood)).toEqual(['TENDER', 'TENSE']);
    y.ok('sound.design', {});
    const names = y.doc.listStrips().map((s) => s.name);
    expect(names.join()).toContain('thunder');
    expect(names.join()).not.toMatch(/rain/);
  });
});

describe('moods of scenes nobody has given one', () => {
  const scene = (heading: string, daytime: 'DAY' | 'NIGHT', ...action: string[]) =>
    sceneMood({ heading, daytime, action, lines: [] })?.mood ?? null;

  it('are read from what happens', () => {
    expect(scene('EXT. HILL - NIGHT', 'NIGHT', 'Thunder and lightning. She is afraid.')).toBe('TENSE');
    expect(scene('EXT. WOOD - DAY', 'DAY', 'The dog chases the cat.')).toBe('CHASE');
    expect(scene('INT. ROOM - DAY', 'DAY', 'She weeps at the grave.')).toBe('SAD');
    expect(scene('EXT. MEADOW - DAY', 'DAY', 'Birds sing. Cows in the sun.')).toBe('PASTORAL');
    // the storm that is over frightens nobody
    expect(scene('EXT. HILL - DAY', 'DAY', 'The storm is over. The thunder has stopped.')).toBeNull();
    expect(scene('INT. ROOM - DAY', 'DAY', 'A table and two chairs.')).toBeNull();
  });
});
