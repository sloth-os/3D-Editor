import { beforeAll, describe, expect, it } from 'vitest';
import {
  base64Encode,
  faceEvents,
  filmStrips,
  filmTimeline,
  findVoice,
  heardLines,
  filmBreakdown,
  lineFileName,
  lineOfFileName,
  measureLoudness,
  mixFilm,
  NoTakeError,
  outdatedActing,
  readWav,
  readyTake,
  renderRecipe,
  takeNotes,
  timeForLine,
  voiceLines,
  writeWav,
  type PcmSound,
  type SceneDoc,
} from '../src';
import { yardFilm, type Yard } from './film-yard-fixture';

/* Recorded voices: a recording made ready, laid onto a line of the script, its takes, and what goes along. */

const RATE = 48000;

/** Noise and a hum, the same every time. */
function room(seconds: number, level: number, hum = 0, seed = 7): Float32Array {
  const x = new Float32Array(Math.round(seconds * RATE));
  let r = seed;
  for (let i = 0; i < x.length; i++) {
    r = (Math.imul(r, 1664525) + 1013904223) | 0;
    x[i] = (r / 2 ** 31) * level + hum * Math.sin((2 * Math.PI * 35 * i) / RATE);
  }
  return x;
}

/** A voice as a microphone hears it: `before` seconds in, quieter, in a room, a key pressed at the end. */
function recorded(
  voice: PcmSound,
  o: { before?: number; after?: number; gain?: number; noise?: number; hum?: number; click?: boolean } = {},
): PcmSound {
  const { before = 1.2, after = 1.5, gain = 0.2, noise = 0.0008, hum = 0.004, click = true } = o;
  const v = voice.channels[0];
  const x = room(before + v.length / RATE + after, noise, hum);
  const at = Math.round(before * RATE);
  for (let i = 0; i < v.length; i++) x[at + i] += v[i] * gain;
  if (click)
    for (let i = 0; i < 700; i++) x[x.length - 9000 + i] += 0.12 * Math.exp(-i / 150) * Math.sin(i * 0.9);
  return { rate: RATE, channels: [x] };
}

const SCRIPT =
  'EXT. YARD - DAY\n\nANNA (9) sits on the bench.\n\nBEN walks to the bench.\n\n' +
  'BEN\nWhat are you looking at, my dear?\n\n' +
  'ANNA\n(whispering)\nThe light. It is gone.\n\n' +
  'BEN\nNo.\n\n' +
  'EXT. YARD - NIGHT\n\nBen stands by the bench.\n\nBEN\nNo.\n\n' +
  'BEN (V.O.)\nIt never came back.\n';

let y: Yard;
let doc: SceneDoc;
let voices: Map<string, PcmSound>;

const line = (scene: string, n: number) =>
  voiceLines(doc).lines.find((l) => l.scene === scene && l.line === n)!;
const made = (scene: string, n: number) => voices.get(`${scene}.${n}`)!;
const wav = (s: PcmSound) => base64Encode(writeWav(s, 'S24'));
const take = (scene: string, n: number, s: PcmSound, more: Record<string, unknown> = {}) =>
  y.ok('sound.take', { scene, line: n, data_base64: wav(s), ...more }) as unknown as {
    sound: string;
    added: number;
    strip: string;
    first_word_at: number;
    seconds: number;
    loudness_lufs: number;
    gain_db: number;
    mouth: string | null;
    subtitles: number;
    warnings?: string[];
  };
const speechOf = (actor: string) => faceEvents(doc.getObject(actor)).filter((e) => e.type === 'speech');

beforeAll(() => {
  y = yardFilm(SCRIPT);
  y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
  y.mark('Middle', [0, 0, 0]);
  y.ok('character.create', { preset: 'mila', name: 'Anna' });
  y.ok('character.create', { preset: 'ben', name: 'Ben' });
  y.ok('film.script_breakdown', { apply: true });
  y.ok('film.shots_from_script', {});
  doc = y.doc;
  voices = new Map();
}, 180_000);

describe('a recording made ready', () => {
  let voice: PcmSound;
  const text = 'The light. It is gone.';
  beforeAll(() => {
    voice = renderRecipe({ generator: 'voice.speech', params: { text, pitch: 180 }, seed: 1 });
  });

  it('is cut to the line, without the room before it and the key at its end', () => {
    const r = recorded(voice);
    const found = findVoice(r.channels[0], RATE)!;
    expect(found.start).toBeGreaterThan(1.15);
    expect(found.start).toBeLessThan(1.3);
    expect(found.end).toBeLessThan(1.2 + voice.channels[0].length / RATE + 0.1);
    const t = readyTake(r, { text, level: -18 });
    expect(t.from).toBeCloseTo(0.6, 1);
    expect(t.to - t.from).toBeLessThan(voice.channels[0].length / RATE + 0.25);
    expect(t.fit!).toBeGreaterThan(0.6);
    expect(t.words.map((w) => w.text.replace(/\W/g, ''))).toEqual(['The', 'light', 'It', 'is', 'gone']);
    expect(t.said[0] + t.cut).toBeCloseTo(1.2 + 0.03, 1);
    expect(takeNotes(t)).toEqual([]);
  });

  it('is as loud as the voices the film makes, without the rumble, whatever the microphone gave', () => {
    const own = measureLoudness(voice).momentary;
    for (const gain of [0.06, 0.2, 0.7]) {
      const t = readyTake(recorded(voice, { gain }), { text, level: own });
      expect(Math.abs(t.loudness - own)).toBeLessThan(0.5);
      let most = 0;
      for (const v of t.sound.channels[0]) most = Math.max(most, Math.abs(v));
      expect(most).toBeLessThan(0.87);
    }
    const hummed = readyTake(recorded(voice, { hum: 0.05, click: false }), { text, level: -18 });
    const left = hummed.sound.channels[0].subarray(0, Math.round(0.5 * RATE));
    expect(Math.sqrt(left.reduce((n, v) => n + v * v, 0) / left.length)).toBeLessThan(0.05);
    // the ends are silent: no click where it is cut
    expect(Math.abs(hummed.sound.channels[0][0])).toBeLessThan(1e-3);
  });

  it('refuses silence in words, and tells of what crackles, is far away or says something else', () => {
    expect(() => readyTake({ rate: RATE, channels: [room(3, 0.0005)] }, { text, level: -18 })).toThrow(
      NoTakeError,
    );
    expect(() => readyTake({ rate: RATE, channels: [new Float32Array(RATE)] }, { text, level: -18 })).toThrow(
      /Nobody is heard/,
    );
    const loud = recorded(voice, { gain: 4 });
    loud.channels[0] = loud.channels[0].map((v) => Math.max(-1, Math.min(1, v)));
    expect(takeNotes(readyTake(loud, { text, level: -18 })).join()).toContain('too loud');
    expect(takeNotes(readyTake(recorded(voice, { noise: 0.02 }), { text, level: -18 })).join()).toContain(
      'The room is loud',
    );
    expect(
      takeNotes(
        readyTake(recorded(voice, { gain: 0.012, noise: 0.00004, hum: 0 }), { text, level: -18 }),
      ).join(),
    ).toContain('very quietly');
  });

  it('gives lines no voice here can read their time, and takes one side of a stereo file', () => {
    const r = recorded(voice);
    const t = readyTake(
      { rate: RATE, channels: [new Float32Array(r.channels[0].length), r.channels[0]] },
      { text: 'Свет погас.', level: -18 },
    );
    expect(t.fit).toBeNull();
    expect(t.words).toHaveLength(2);
    expect(t.words[0].start).toBeGreaterThanOrEqual(t.from);
    expect(t.words[1].end).toBeLessThanOrEqual(t.to);
    expect(t.cues.length).toBeGreaterThan(3);
    expect(Math.abs(t.loudness + 18)).toBeLessThan(0.5);
  });
});

describe('the lines of a film', () => {
  it('are listed with what says them, in the order of the film', () => {
    const { lines, lost } = voiceLines(doc);
    expect(lost).toEqual([]);
    expect(lines.map((l) => `${l.scene}.${l.line} ${l.speaker}`)).toEqual([
      '1.1 BEN',
      '1.2 ANNA',
      '1.3 BEN',
      '2.1 BEN',
      '2.2 BEN',
    ]);
    expect(lines.every((l) => l.voice === 'NOTHING' && l.place && l.until!.shot > 0)).toBe(true);
    expect(lines[0].until!.next).toBeGreaterThan(0);
    y.ok('sound.speak_script', {});
    y.ok('film.subtitles', { from: 'SOUNDS' });
    y.ok('film.perform', {});
    for (const l of voiceLines(doc).lines) {
      expect(l.voice).toBe('VOICE');
      expect(l.made).toBe(l.strip!.sound);
      voices.set(`${l.scene}.${l.line}`, renderRecipe(doc.getSound(l.made!)!.recipe!));
    }
    const r = y.ok('sound.lines', { role: 'ben', voice: ['VOICE'] }) as { lines: unknown[]; voices: number };
    expect(r.lines).toHaveLength(4);
    expect(r.voices).toBe(4);
    expect(y.no('sound.lines', { scene: '1', role: 5 })).toBeTruthy();
  });

  it('are found by the names of files', () => {
    const { lines } = voiceLines(doc);
    const at = (name: string) => {
      const l = lineOfFileName(name, lines);
      return l && `${l.scene}.${l.line}`;
    };
    for (const l of lines) expect(at(`${lineFileName(l)}.wav`)).toBe(`${l.scene}.${l.line}`);
    expect(at('takes/s01_l02 take 4.WAV')).toBe('1.2');
    expect(at('Scene 2 line 2.mp3')).toBe('2.2');
    expect(at('ben - what are you looking at my dear (3).wav')).toBe('1.1');
    // "No." is said twice: the name does not say which
    expect(at('Ben No.wav')).toBeNull();
    expect(at('12.wav')).toBeNull();
    expect(at('2026-12-31 recording 5.wav')).toBeNull();
  });
});

describe('a take of a line', () => {
  it('plays in the line’s strip where the line was, as loud and as long as it was said', () => {
    const before = line('1', 1);
    const words = doc.getSound(before.made!)!.speech!.words;
    const t = take('1', 1, recorded(made('1', 1)));
    const now = line('1', 1);
    expect(now).toMatchObject({ voice: 'TAKE', take: 1, made: before.made });
    expect(now.strip!.id).toBe(before.strip!.id);
    // the first word falls where it fell: within a frame
    const { fps } = filmTimeline(doc);
    expect(Math.abs(now.strip!.speech - before.strip!.speech)).toBeLessThan(0.01);
    const strip = doc.getStrip(t.strip)!;
    const heard = now.strip!.start + (doc.getSound(t.sound)!.speech!.words[0].start - strip.offset) * fps;
    expect(Math.abs(heard - (before.strip!.start + words[0].start * fps))).toBeLessThan(1);
    expect(Math.abs(now.strip!.length - before.strip!.length)).toBeLessThan(0.25 * fps);
    const own = measureLoudness(made('1', 1)).momentary;
    expect(Math.abs(t.loudness_lufs - own)).toBeLessThan(0.5);
    const file = readWav(doc.getSoundBytes(t.sound)!);
    expect(file.channels).toHaveLength(1);
    expect(doc.getSoundBytes(t.sound)!.length).toBeLessThan(file.rate * 2 * (t.seconds + 1.3));
  });

  it('takes the mouth and the subtitles along, and leaves the acting that of the program', () => {
    const ben = y.id('Ben');
    const l = line('1', 1);
    const mine = speechOf(ben).filter((e) => e.type === 'speech' && e.sound === l.strip!.sound);
    expect(mine).toHaveLength(1);
    expect(speechOf(ben).some((e) => e.type === 'speech' && e.sound === l.made)).toBe(false);
    const film = filmTimeline(doc);
    const subs = filmStrips(doc, film).filter((s) => s.strip.type === 'SUBTITLE');
    const own = subs.filter((s) => l.text.includes(s.strip.text!.replace(/\n/g, ' ')));
    expect(own.length).toBeGreaterThan(0);
    expect(Math.abs(own[0].start - l.strip!.speech)).toBeLessThan(4);
    // hardly longer than the made one: nobody has to act anew
    expect(outdatedActing(doc)).toEqual([]);
    const again = y.ok('film.perform', { scene: '1' }) as { left?: unknown[] };
    expect(again.left ?? []).toEqual([]);
  });

  it('is one of several: chosen, cut, moved, removed, each in one step', () => {
    const slow = made('1', 1).channels[0];
    const longer = new Float32Array(slow.length + RATE);
    longer.set(slow.subarray(0, slow.length >> 1));
    longer.set(slow.subarray(slow.length >> 1), (slow.length >> 1) + RATE * 0.9);
    const first = line('1', 1).strip!;
    const t = take('1', 1, recorded({ rate: RATE, channels: [longer] }));
    expect(t.added).toBe(2);
    expect(t.warnings?.join() ?? '').toMatch(/film\.shot_time|next line begins/);
    expect(line('1', 1).strip!.speech).toBeCloseTo(first.speech, 1);
    const l = line('1', 1);
    expect(l.takes.map((x) => x.number)).toEqual([1, 2]);

    // its picture is made longer at its end: the line stays, and is seen whole
    const film = filmTimeline(doc);
    const time = timeForLine({ ...l, strip: { ...l.strip!, length: l.until!.shot + 20 } }, film)!;
    expect(time.by).toBeCloseTo(20 / film.fps + 0.15, 1);
    const shot = film.shots.find((s) => s.shot.id === l.until!.last_shot)!;
    expect(time.shot).toBe(shot.shot.id);
    expect(time.at).toBeCloseTo((shot.length - 2) / film.fps, 2);
    expect(timeForLine({ ...l, strip: { ...l.strip!, length: l.until!.shot } }, film)).toBeNull();

    // its ends: the words stay where they are
    const { from, to } = doc.getSound(t.sound)!.take!;
    y.ok('sound.take_set', { scene: '1', line: 1, from: from - 0.2, to: to - 0.1 });
    const cut = line('1', 1).strip!;
    expect(cut.speech).toBeCloseTo(l.strip!.speech, 1);
    expect(cut.length).toBeCloseTo(l.strip!.length + 0.1 * 24, 1);

    y.ok('sound.take_set', { scene: '1', line: 1, move_by: 0.25 });
    expect(line('1', 1).strip!.speech).toBeCloseTo(cut.speech + 6, 1);
    y.ok('sound.take_set', { scene: '1', line: 1, take: 'MADE' });
    expect(line('1', 1)).toMatchObject({ voice: 'VOICE', take: null });
    expect(line('1', 1).strip!.speech).toBeCloseTo(cut.speech + 6, 1);
    // cutting a take that is not heard leaves the film as it is
    y.ok('sound.take_set', { scene: '1', line: 1, take: 1, to: 1.5, use: false });
    expect(line('1', 1).voice).toBe('VOICE');
    y.ok('sound.take_set', { scene: '1', line: 1, take: 2 });
    y.ok('sound.take_set', { scene: '1', line: 1, remove: true });
    expect(line('1', 1)).toMatchObject({ voice: 'TAKE', take: 1 });
    expect(doc.getSound(t.sound)).toBeNull();
    y.ok('sound.take_set', { scene: '1', line: 1, remove: true });
    expect(line('1', 1)).toMatchObject({ voice: 'VOICE', takes: [] });

    const was = JSON.stringify(doc.toSnapshot());
    expect(y.no('sound.take_set', { scene: '1', line: 1, take: 7 })).toContain('no takes');
    expect(y.no('sound.take_set', { scene: '1', line: 1 })).toContain('Say what to change');
    expect(y.no('sound.take_set', { scene: '1', line: 1, from: 1 })).toContain('say which one');
    expect(y.no('sound.take', { scene: '1', line: 9, data_base64: 'AAAA' })).toContain('3 lines');
    expect(y.no('sound.take', { scene: '1', line: 1, data_base64: 'AAAA' })).toContain('WAV');
    expect(y.no('sound.take', { scene: '1', line: 1 })).toContain('Give the recording');
    expect(
      y.no('sound.take', {
        scene: '1',
        line: 1,
        data_base64: wav({ rate: RATE, channels: [room(2, 0.0005)] }),
      }),
    ).toContain('Nobody is heard');
    expect(JSON.stringify(doc.toSnapshot())).toBe(was);
  });

  it('stays when the script is spoken again, unused sounds go, or the line is reworded', () => {
    // the second "No." only: the first keeps its made voice
    const t = take('2', 1, recorded(made('2', 1)));
    expect(line('1', 3).voice).toBe('VOICE');
    expect(line('2', 1)).toMatchObject({ voice: 'TAKE', take: 1 });
    y.ok('sound.speak_script', { again: true });
    expect(line('2', 1)).toMatchObject({ voice: 'TAKE', strip: { sound: t.sound } });
    const second = take('2', 1, recorded(made('2', 1)), { use: false });
    y.ok('sound.remove_unused', {});
    expect(line('2', 1).takes.map((x) => x.sound)).toEqual([t.sound, second.sound]);
    expect(line('2', 1).made).not.toBeNull();
    y.ok('film.script_set', {
      text: SCRIPT.replace('bench.\n\nBEN\nNo.\n\nBEN (V.O.)', 'bench.\n\nBEN\nNever.\n\nBEN (V.O.)'),
    });
    expect(line('2', 1)).toMatchObject({ text: 'Never.', voice: 'TAKE', take: 1 });
    expect(line('2', 1).takes[0].says).toBe('No.');
    const spoken = y.ok('sound.speak_script', { scene: '2' }) as { kept: number };
    expect(spoken.kept).toBe(2);
    y.ok('sound.remove_unused', { takes: true });
    expect(line('2', 1).takes).toHaveLength(1);
    // the strip was taken out of the edit: the take is still what says the line
    doc.removeStrip(line('2', 1).strip!.id);
    y.ok('film.script_set', { text: SCRIPT });
    y.ok('sound.speak_script', { scene: '2' });
    expect(line('2', 1)).toMatchObject({ voice: 'TAKE', take: 1 });
  });

  it('has its picture to its end when the shot is given the time', () => {
    const one = yardFilm('EXT. YARD - DAY\n\nBEN\nNo.\n\nANNA\nYes.\n');
    one.ok('character.create', { preset: 'mila', name: 'Anna' });
    one.ok('film.script_breakdown', { apply: true });
    one.ok('film.shots_from_script', {});
    const own = () => voiceLines(one.doc).lines[1];
    const mouth = () => faceEvents(one.doc.getObject(one.id('Anna'))).find((e) => e.type === 'speech')!;
    const long = renderRecipe({
      generator: 'voice.speech',
      params: { text: 'Yes, and that for a very long time, my dear, as you know.', pitch: 200 },
      seed: 3,
    });
    const r = one.ok('sound.take', { scene: '1', line: 2, data_base64: wav(recorded(long)) }) as {
      warnings: string[];
    };
    const was = own();
    const time = timeForLine(was, filmTimeline(one.doc))!;
    expect(r.warnings.join()).toContain(`{shot: "${time.shot}", by: ${time.by}, at: ${time.at}}`);
    const spoken = mouth();
    one.ok('film.shot_time', { ...time });
    const now = own();
    expect(Math.abs(now.strip!.start - was.strip!.start)).toBeLessThan(0.5);
    expect(now.strip!.length).toBe(was.strip!.length);
    // the mouth speaks on with it over the time that went in
    expect(mouth()).toEqual(spoken);
    expect(now.until!.shot).toBeGreaterThan(now.strip!.length);
    expect(timeForLine(now, filmTimeline(one.doc))).toBeNull();
  });

  it('is heard over the picture without a mouth, and in the mix like the voice it replaces', async () => {
    const before = await mixFilm(doc);
    const l = line('2', 2);
    const t = take('2', 2, recorded(made('2', 2)));
    expect(l.off).toBe(true);
    expect(t.mouth).toBeNull();
    const after = await mixFilm(doc);
    expect(Math.abs(after.report.integrated - before.report.integrated)).toBeLessThan(0.5);
    expect(after.problems).toEqual([]);
    expect(heardLines(doc, filmBreakdown(doc).scenes[1]).get(1)!.strip).toBe(line('2', 2).strip!.id);
  });

  it('waits for its place when the scene has no shots yet', () => {
    const early = yardFilm('INT. ROOM - DAY\n\nBEN\nThis is the first line of all.\n');
    early.ok('film.script_breakdown', { apply: true });
    const said = renderRecipe({
      generator: 'voice.speech',
      params: { text: 'This is the first line of all.', pitch: 120 },
      seed: 2,
    });
    const first = () => voiceLines(early.doc).lines[0];
    for (const n of [1, 2]) {
      const r = early.ok('sound.take', {
        scene: '1',
        line: 1,
        data_base64: wav(recorded(said)),
      }) as { strip: string | null; warnings: string[] };
      expect(r.strip).toBeNull();
      expect(r.warnings.join(' ')).toContain('no shots yet');
      expect(first()).toMatchObject({ voice: 'TAKE', take: n, strip: null, place: null });
    }
    early.ok('film.shots_from_script', {});
    early.ok('sound.speak_script', {});
    expect(first()).toMatchObject({ voice: 'TAKE', take: 2 });
    expect(first().strip).not.toBeNull();
  });
});
