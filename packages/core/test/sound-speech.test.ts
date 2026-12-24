import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  VOICE_NOISES,
  VOICES,
  alignLine,
  base64Encode,
  clearRenderedRecipes,
  createEditorState,
  createOperatorRegistry,
  defaultRole,
  mannerOfWords,
  measureLoudness,
  planLine,
  renderRecipe,
  setShots,
  writeWav,
  type LineOptions,
  type OperatorContext,
  type SpeechCue,
} from '../src';
import { readLine } from '../src/audio/voice/text';
import { sayByRule } from '../src/audio/voice/letters';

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

const line = (text: string, more: Partial<LineOptions> = {}): LineOptions => ({
  text,
  ...VOICES.WOMAN,
  rough: 0,
  feeling: 'NEUTRAL',
  strength: 0.6,
  delivery: 'NORMAL',
  tongue: 1,
  ...more,
});
const phones = (text: string): string =>
  readLine(text)
    .words.map((w) => w.phones.map((p) => p.name).join(' '))
    .join(' | ');
const said = (text: string): string[] => readLine(text).words.map((w) => w.word);

/** The pitch (Hz) of a stretch of sound: where it is most like itself a moment later. */
function pitchAt(x: Float32Array, second: number): number {
  const from = Math.round(second * 48000);
  let best = 0;
  let at = 0;
  for (let lag = 96; lag < 800; lag++) {
    let a = 0;
    let b = 1e-9;
    let c = 1e-9;
    for (let i = from; i < from + 1920; i += 2) {
      a += x[i] * x[i + lag];
      b += x[i] * x[i];
      c += x[i + lag] * x[i + lag];
    }
    const r = a / Math.sqrt(b * c);
    if (r > best + 0.03) {
      best = r;
      at = lag;
    }
  }
  return 48000 / at;
}

beforeEach(() => {
  doc = SceneDoc.create();
  doc.updateScene({ fps: 24 });
  setShots(doc, [
    { id: 'shot000000000001', name: 'Pier', frame_start: 1, frame_end: 120 },
    { id: 'shot000000000002', name: 'Boat', frame_start: 201, frame_end: 320 },
  ]);
  doc.updateFilm({
    cast: [
      { ...defaultRole('MILA'), voice: VOICES.GIRL },
      { ...defaultRole('OLD TOM'), voice: VOICES.OLD_MAN },
    ],
  });
  undo = new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set(['test']), captureTimeout: 0 });
  ctx = { doc, state: createEditorState(), origin: 'test', source: 'test', report: () => {} };
});

describe('reading a line', () => {
  it('knows common words, builds others from their parts and reads the rest by rule', () => {
    expect(phones('Please help me')).toBe('P L IY Z | HH EH L P | M IY');
    expect(phones('though through enough')).toBe('DH OW | TH R UW | IX N AH F');
    expect(phones('blorfing')).toMatch(/^B L AO R F IH NG$/);
    expect(sayByRule('nation').join(' ')).toMatch(/SH AX N/);
  });

  it('writes out numbers, times, money and abbreviations', () => {
    expect(said('Dr. Hale is 42.')).toEqual(['doctor', 'hale', 'is', 'forty', 'two']);
    expect(said('in 1984')).toEqual(['in', 'nineteen', 'eighty', 'four']);
    expect(said('at 7:30')).toEqual(['at', 'seven', 'thirty']);
    expect(said('$5')).toEqual(['five', 'dollars']);
    expect(said('the 3rd')).toEqual(['the', 'third']);
  });

  it('takes pauses and tones from the punctuation, stress from asterisks, and leaves brackets out', () => {
    const { words } = readLine('Is it *you*? (She waits.) Come here, now!');
    expect(words.map((w) => w.word)).toEqual(['is', 'it', 'you', 'come', 'here', 'now']);
    expect(words[2]).toMatchObject({ strong: true, tone: 'RISE' });
    expect(words[2].pause).toBeGreaterThan(words[4].pause);
    expect(words[4].pause).toBeGreaterThan(0);
    expect(words[5].tone).toBe('EXCLAIM');
  });
});

describe('the timing of a line', () => {
  it('gives words and mouth shapes in order, inside the sound, with the lips shut on m, b and p', () => {
    const p = planLine(line('Please. Help me bring him home.'));
    expect(p.words.map((w) => w.text)).toEqual(['Please.', 'Help', 'me', 'bring', 'him', 'home.']);
    p.words.forEach((w, i) => {
      expect(w.end).toBeGreaterThan(w.start);
      if (i) expect(w.start).toBeGreaterThanOrEqual(p.words[i - 1].end - 1e-9);
    });
    expect(p.words[5].end).toBeLessThan(p.seconds);
    p.cues.forEach((c, i) => i && expect(c.time).toBeGreaterThan(p.cues[i - 1].time));
    expect(p.cues[p.cues.length - 1].viseme).toBe('REST');
    const shapeAt = (t: number) => p.cues.filter((c) => c.time <= t + 1e-6).at(-1)!.viseme;
    // 'Please', 'me', 'bring' begin with the lips together, 'help' and 'home' end so
    for (const i of [0, 2, 3]) expect(shapeAt(p.words[i].start)).toBe('MBP');
    for (const i of [1, 5]) expect(shapeAt(p.words[i].end - 0.02)).toBe('MBP');
  });

  it('follows the rate and the feeling: the time of a line is not a matter of the seed', () => {
    const text = 'The boat is still out there, somewhere behind the island.';
    const usual = planLine(line(text)).seconds;
    expect(planLine(line(text, { rate: 330 })).seconds).toBeLessThan(usual * 0.7);
    expect(planLine(line(text, { feeling: 'SAD' })).seconds).toBeGreaterThan(usual * 1.1);
    // about 165 words a minute, pauses included
    expect((10 / usual) * 60).toBeGreaterThan(120);
    expect((10 / usual) * 60).toBeLessThan(230);
  });
});

describe('the voice', () => {
  const speech = (more: Partial<LineOptions>, seed = 1, text = 'Oh, there you are at last.') => ({
    generator: 'voice.speech',
    params: { ...line(text), ...more } as Record<string, unknown>,
    seed,
  });

  it('has the pitch it is given, and a whisper has none', () => {
    const at = (voice: keyof typeof VOICES, more: Partial<LineOptions> = {}) => {
      const o = line('Mama', { ...VOICES[voice], expression: 0, ...more });
      const x = renderRecipe({ generator: 'voice.speech', params: { ...o }, seed: 1 }).channels[0];
      return pitchAt(x, planLine(o).words[0].start + 0.12);
    };
    expect(at('MAN') / VOICES.MAN.pitch).toBeCloseTo(1, 0);
    const woman = at('WOMAN');
    expect(woman).toBeGreaterThan(165);
    expect(woman).toBeLessThan(260);
    expect(at('MAN')).toBeLessThan(woman * 0.75);
    expect(at('GIANT')).toBeLessThan(at('MAN'));
  });

  it('is as loud as dialogue, a whisper less, a shout more, and never clips', () => {
    const loud = (more: Partial<LineOptions>) => {
      const s = renderRecipe(speech(more));
      const m = measureLoudness(s);
      expect(m.true_peak).toBeLessThan(-1);
      return m.integrated;
    };
    const usual = loud({});
    expect(usual).toBeGreaterThan(-23);
    expect(usual).toBeLessThan(-17);
    expect(loud({ delivery: 'WHISPER' })).toBeLessThan(usual - 3);
    expect(loud({ delivery: 'SHOUT' })).toBeGreaterThan(usual + 1);
  });

  it('is the same for the same seed, another take for another, with the same words at the same times', () => {
    const a = renderRecipe(speech({})).channels[0].slice();
    clearRenderedRecipes();
    const b = renderRecipe(speech({})).channels[0];
    expect(Buffer.from(b.buffer).equals(Buffer.from(a.buffer))).toBe(true);
    const c = renderRecipe(speech({}, 2)).channels[0];
    expect(c.length).toBe(a.length);
    expect(c.some((v, i) => v !== a[i])).toBe(true);
  });

  it('is silent where the line pauses and sounds where it speaks', () => {
    const o = line('Wait. Listen.', { breath: 0 });
    const p = planLine(o);
    const x = renderRecipe({ generator: 'voice.speech', params: { ...o }, seed: 1 }).channels[0];
    const level = (from: number, to: number) => {
      let sum = 0;
      const [a, b] = [Math.round(from * 48000), Math.round(to * 48000)];
      for (let i = a; i < b; i++) sum += x[i] * x[i];
      return 10 * Math.log10(sum / (b - a) + 1e-12);
    };
    const [wait, listen] = p.words;
    expect(level(wait.start + 0.05, wait.end - 0.08)).toBeGreaterThan(
      level(wait.end + 0.08, wait.end + 0.16) + 20,
    );
    expect(level(listen.start, listen.end)).toBeGreaterThan(-32);
  });

  it('babbles any text in a tongue of its own, with mouth shapes', () => {
    const o = line('Привет, как дела?', { style: 'BABBLE' });
    const p = planLine(o);
    expect(p.words.length).toBeGreaterThan(1);
    expect(p.cues.length).toBeGreaterThan(5);
    expect(planLine({ ...o, tongue: 7 }).cues).not.toEqual(p.cues);
    expect(planLine(line('Привет')).words).toHaveLength(0);
  });

  it('makes every sound without words, each heard and ending in silence', () => {
    for (const kind of VOICE_NOISES) {
      const s = renderRecipe({ generator: 'voice.sound', params: { kind, pitch: 210, size: 0.88 }, seed: 1 });
      expect(measureLoudness(s).momentary, kind).toBeGreaterThan(-30);
      expect(Math.abs(s.channels[0].at(-1)!)).toBeLessThan(0.001);
    }
  });
});

describe('sound.align', () => {
  /** A line in a noisy room, beginning late, as a file. */
  const recorded = (text: string, voice: keyof typeof VOICES) => {
    const o = line(text, { ...VOICES[voice], feeling: 'EXCITED' });
    const x = renderRecipe({ generator: 'voice.speech', params: { ...o }, seed: 4 }).channels[0];
    const out = new Float32Array(x.length + 36000);
    out.set(x, 14400);
    let z = 1;
    for (let i = 0; i < out.length; i++) {
      z = (z * 16807) % 2147483647;
      out[i] += (z / 2147483647 - 0.5) * 0.002;
    }
    return { sound: { rate: 48000, channels: [out] }, words: planLine(o).words };
  };

  it('finds the words of a recording within a frame or two', () => {
    for (const voice of ['MAN', 'WOMAN'] as const) {
      const { sound, words } = recorded('I have never seen anything like this in my life!', voice);
      const got = alignLine(sound, 'I have never seen anything like this in my life!')!;
      const off = got.words.map((w, i) => Math.abs(w.start - 0.3 - words[i].start)).sort((a, b) => a - b);
      expect(off[off.length >> 1]).toBeLessThan(0.04);
      expect(off.at(-1)!).toBeLessThan(0.14);
      expect(got.start).toBeGreaterThan(0.2);
    }
  });

  it('stores them with a WAV file, in one undo step, and refuses what it cannot hear', () => {
    const text = 'The storm is coming.';
    const { sound } = recorded(text, 'MAN');
    const { sound: id } = run<{ sound: string }>('sound.import', {
      data_base64: base64Encode(writeWav(sound)),
      name: 'take 3',
      credit: 'test',
    });
    const r = run<{ words: unknown[]; fit: number }>('sound.align', {
      sound: 'take 3',
      text,
      speaker: 'old tom',
    });
    expect(r.words).toHaveLength(4);
    expect(r.fit).toBeGreaterThan(0.6);
    expect(doc.getSound(id)!.speech).toMatchObject({ speaker: 'OLD TOM', text });
    undo.undo();
    expect(doc.getSound(id)!.speech).toBeNull();
    expect(refused('sound.align', { sound: 'take 4', text })).toContain('take 3');
    const { sound: made } = run<{ sound: string }>('sound.generate', { generator: 'sfx.door' });
    expect(refused('sound.align', { sound: made, text })).toContain('sound.speak');
    expect(refused('sound.align', { sound: 'take 3', text: '...' })).toContain('no words');
  });
});

interface Spoken {
  sound: string;
  strip: string;
  film_frame: number;
  frames: number;
  words: { word: string; from: number; to: number }[];
  warnings?: string[];
}

describe('sound.speak', () => {
  it('puts a line into a shot in the voice of the role, with words and cues, and undoes in one step', () => {
    const r = run<Spoken>('sound.speak', {
      role: 'Mila',
      text: 'Please. Help me bring him home.',
      emotion: 'PLEADING',
      delivery: 'WHISPER',
      shot: 'Boat',
      frame: 12,
    });
    const strip = doc.getStrip(r.strip)!;
    expect(strip).toMatchObject({ bus: 'DIALOGUE', shot: 'shot000000000002', frame_start: 12 });
    const sound = doc.getSound(r.sound)!;
    expect(sound.name).toBe('MILA: Please. Help me bring him home.');
    expect(sound.recipe).toMatchObject({
      generator: 'voice.speech',
      params: { pitch: VOICES.GIRL.pitch, delivery: 'WHISPER', feeling: 'PLEADING' },
    });
    expect(sound.speech!.speaker).toBe('MILA');
    expect(sound.speech!.cues.length).toBeGreaterThan(12);
    expect(r.film_frame).toBe(132);
    expect(r.words[1].word).toBe('Help');
    expect(r.words[1].from).toBeCloseTo(132 + sound.speech!.words[1].start * 24, 0);
    undo.undo();
    expect(doc.listSounds()).toHaveLength(0);
    expect(doc.listStrips()).toHaveLength(0);
  });

  it('answers another line, says when two are heard at once, and lasts as long as asked', () => {
    const a = run<Spoken>('sound.speak', { role: 'MILA', text: 'Where is the boat?', shot: 1 });
    const b = run<Spoken>('sound.speak', { role: 'OLD TOM', text: 'Gone.', after: a.strip, pause: 0.5 });
    expect(b.film_frame).toBeCloseTo(a.film_frame + a.frames + 12, 0);
    expect(b.warnings).toBeUndefined();
    const c = run<Spoken>('sound.speak', { voice: 'MAN', text: 'Not yet it is not.', shot: 1, frame: 4 });
    expect(c.warnings!.join()).toContain('MILA');
    const d = run<{ seconds: number }>('sound.speak', {
      voice: 'MAN',
      text: 'Not yet it is not.',
      seconds: 2,
      place: false,
    });
    expect(d.seconds).toBeCloseTo(2, 1);
  });

  it('sighs in the same voice, with a mouth that opens', () => {
    const r = run<Spoken>('sound.speak', { role: 'OLD TOM', noise: 'SIGH', shot: 2 });
    const s = doc.getSound(r.sound)!;
    expect(s.recipe!.params).toMatchObject({ kind: 'SIGH', pitch: VOICES.OLD_MAN.pitch });
    expect(s.speech!.words).toEqual([]);
    expect(s.speech!.cues.some((c: SpeechCue) => c.viseme === 'AI')).toBe(true);
  });

  it('refuses without changing anything, and says what helps', () => {
    expect(refused('sound.speak', { role: 'MILLA', text: 'Hi.' })).toContain('MILA');
    expect(refused('sound.speak', { role: 'MILA' })).toContain('noise');
    expect(refused('sound.speak', { voice: 'MAN', text: '♪♪' })).toContain('BABBLE');
    expect(refused('sound.speak', { voice: 'MAN', text: 'Hi.', after: 'nothing' })).toContain('no strip');
  });
});

describe('sound.speak_script', () => {
  const script = `INT. BOATHOUSE - NIGHT #1#

Mila stands in the door.

MILA
(whispering)
Please. Help me bring him home.

OLD TOM
(tired)
In this weather? Nobody comes back from there tonight, girl.

EXT. SEA - NIGHT #2#

The boat climbs a wave.

OLD TOM
(shouting)
Hold on!
`;
  beforeEach(() => {
    doc.setScript(script);
    doc.updateShotFilm('shot000000000001', { scene: '1' });
    doc.updateShotFilm('shot000000000002', { scene: '2' });
  });
  interface Lines {
    lines: {
      scene: string;
      line: number;
      speaker: string;
      strip: string;
      film_frame: number;
      frames: number;
      delivery: string;
      emotion: string;
      kept?: boolean;
      moved_by?: number;
    }[];
    spoken: number;
    kept: number;
    warnings?: string[];
  }

  it('speaks every line in its shot as the brackets say, one after the other', () => {
    const r = run<Lines>('sound.speak_script');
    expect(r.spoken).toBe(3);
    expect(r.lines.map((l) => [l.speaker, l.delivery, l.emotion])).toEqual([
      ['MILA', 'WHISPER', 'NEUTRAL'],
      ['OLD TOM', 'NORMAL', 'TIRED'],
      ['OLD TOM', 'SHOUT', 'NEUTRAL'],
    ]);
    const [a, b, c] = r.lines;
    expect(b.film_frame).toBeGreaterThanOrEqual(a.film_frame + a.frames);
    expect(c.film_frame).toBeGreaterThanOrEqual(120);
    expect(doc.getStrip(c.strip)!.shot).toBe('shot000000000002');
    undo.undo();
    expect(doc.listStrips()).toHaveLength(0);
  });

  it('keeps what is spoken, and replaces it when asked', () => {
    const first = run<Lines>('sound.speak_script');
    const again = run<Lines>('sound.speak_script');
    expect(again).toMatchObject({ spoken: 0, kept: 3 });
    expect(doc.listStrips()).toHaveLength(3);
    run('film.role', { name: 'OLD TOM', voice: { pitch: 80 } });
    const changed = run<Lines>('sound.speak_script', { role: 'old tom', again: true });
    expect(changed.spoken).toBe(2);
    expect(doc.listStrips()).toHaveLength(3);
    expect(doc.getStrip(first.lines[0].strip)).toBeTruthy();
    const one = run<Lines>('sound.speak_script', {
      emotions: [{ scene: '1', line: 1, emotion: 'AFRAID', delivery: 'SOFT' }],
    });
    expect(one.spoken).toBe(1);
    expect(one.lines[0]).toMatchObject({ emotion: 'AFRAID', delivery: 'SOFT' });
  });

  it('refuses scenes and roles that are not there', () => {
    expect(refused('sound.speak_script', { scene: '9' })).toContain('1, 2');
    expect(refused('sound.speak_script', { role: 'ANNA' })).toContain('MILA');
    doc.setScript('');
    expect(refused('sound.speak_script')).toContain('no script');
  });

  it('reads how a line is said from the words in its brackets', () => {
    expect(mannerOfWords('whispering, scared')).toEqual({ feeling: 'AFRAID', delivery: 'WHISPER' });
    expect(mannerOfWords('calls out')).toEqual({ feeling: 'NEUTRAL', delivery: 'SHOUT' });
    expect(mannerOfWords('through tears')).toEqual({ feeling: 'SAD', delivery: 'NORMAL' });
    expect(mannerOfWords('to Anna')).toEqual({ feeling: 'NEUTRAL', delivery: 'NORMAL' });
  });
});
