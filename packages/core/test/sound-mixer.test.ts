import { describe, expect, it } from 'vitest';
import {
  FilmMixer,
  MOST_BOOST_DB,
  SceneDoc,
  createFilmMixer,
  defaultSceneInfo,
  filmSample,
  gainToDb,
  measureLoudness,
  mixFilm,
  setShots,
  writeWav,
  type PcmSound,
  type SoundBus,
  type StripData,
} from '../src';

const RATE = 48000;

const tone = (seconds: number, freq: number, level: number, rate = RATE): Float32Array =>
  Float32Array.from(
    { length: Math.round(seconds * rate) },
    (_, i) => level * Math.sin((2 * Math.PI * freq * i) / rate),
  );

/** A film of `seconds`, one shot long, at a frame rate. */
function film(seconds = 4, fps = 24): SceneDoc {
  const doc = SceneDoc.create();
  doc.updateScene({ fps });
  setShots(doc, [
    { id: 'shot000000000000', name: 'One', frame_start: 1, frame_end: Math.round(seconds * fps) },
  ]);
  return doc;
}

const addFile = (doc: SceneDoc, channels: Float32Array[], rate = RATE, more = {}): string =>
  doc.addSound(
    {
      name: 'File',
      source: 'FILE',
      mime: 'audio/wav',
      duration: channels[0].length / rate,
      sample_rate: rate,
      channels: channels.length,
      ...more,
    },
    writeWav({ rate, channels }, 'F32'),
  );

const place = (doc: SceneDoc, sound: string, more: Partial<StripData> = {}): string =>
  doc.addStrip({ type: 'SOUND', sound, ...more });

/** The mix without loudness and limiter: what the strips add up to. */
async function plain(doc: SceneDoc): Promise<FilmMixer> {
  const m = createFilmMixer(doc);
  await m.prepare({ measure: false });
  return m;
}

const rms = (x: Float32Array, from: number, to: number): number => {
  let sum = 0;
  [from, to] = [Math.round(from), Math.round(to)];
  for (let i = from; i < to; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / (to - from));
};

/** The highest point between the samples from `from` to `to`, by exact interpolation at 16 points. */
function exactPeak(x: Float32Array, from: number, to: number): number {
  let top = 0;
  for (let i = Math.max(64, from); i < Math.min(x.length - 65, to); i++) {
    if (Math.max(Math.abs(x[i]), Math.abs(x[i + 1])) < 0.6) continue;
    for (let p = 0; p < 16; p++) {
      let sum = p ? 0 : x[i];
      for (let k = -63; p && k <= 64; k++) {
        const d = Math.PI * (k - p / 16);
        sum += ((x[i + k] * Math.sin(d)) / d) * (0.5 + 0.5 * Math.cos(d / 65));
      }
      top = Math.max(top, Math.abs(sum));
    }
  }
  return top;
}

describe('film mixer', () => {
  it('puts a click at a film frame on its exact sample at every frame rate', async () => {
    const click = new Float32Array(64);
    click[0] = 0.5;
    for (const fps of [23.976, 24, 25, 29.97, 30]) {
      const doc = film(30, fps);
      const id = addFile(doc, [click]);
      place(doc, id, { frame_start: 600, pan: -1 });
      const m = await plain(doc);
      const exact =
        fps === 23.976
          ? (600 * RATE * 1001) / 24000
          : fps === 29.97
            ? (600 * RATE * 1001) / 30000
            : (600 * RATE) / fps;
      expect(filmSample(600, fps)).toBe(Math.round(exact));
      const [left] = m.mixBlock(Math.round(exact) - 10, 20);
      expect(left[9]).toBe(0);
      expect(left[10]).toBeCloseTo(0.5, 5);
      expect(left[11]).toBe(0);
    }
  });

  it('gives the same samples in any order and any block size', async () => {
    const doc = film(6);
    const a = doc.addSound({
      name: 'Wind',
      source: 'RECIPE',
      recipe: { generator: 'ambience.wind', params: { seconds: 4 }, seed: 3 },
      duration: 4,
    });
    place(doc, a, { bus: 'AMBIENCE', loop: true, fade_in: 12, frame_length: 130 });
    const voice = addFile(doc, [tone(1, 300, 0.6)]);
    place(doc, voice, { bus: 'DIALOGUE', frame_start: 48, speed: 1.13 });
    const bang = addFile(doc, [tone(0.2, 900, 1)], 44100);
    place(doc, bang, { bus: 'EFFECTS', frame_start: 60, gain_db: 12 });
    const m = createFilmMixer(doc);
    await m.prepare();
    const whole = m.mixBlock(0, m.length);
    const other = createFilmMixer(doc);
    await other.prepare();
    for (const [start, n] of [
      [200000, 5000],
      [61, 1],
      [118000, 9001],
      [4095, 2],
      [0, 777],
      [m.length - 10, 50],
    ]) {
      const [l, r] = other.mixBlock(start, n);
      for (let i = 0; i < n; i++) {
        expect(l[i]).toBe(start + i < m.length ? whole[0][start + i] : 0);
        expect(r[i]).toBe(start + i < m.length ? whole[1][start + i] : 0);
      }
    }
    expect([...other.mixBlock(-20, 30)[0].slice(0, 20)]).toEqual(new Array(20).fill(0));
  });

  it('keeps the power of a mono sound wherever it is panned, and loses no side of a stereo one', async () => {
    const level = async (pan: number, channels: Float32Array[]) => {
      const doc = film(2);
      place(doc, addFile(doc, channels), { pan });
      const [l, r] = (await plain(doc)).mixBlock(12000, 48000);
      return [rms(l, 0, l.length), rms(r, 0, r.length)];
    };
    const mono = [tone(2, 440, 0.5)];
    for (const pan of [-1, -0.4, 0, 0.7, 1]) {
      const [l, r] = await level(pan, mono);
      expect(Math.hypot(l, r)).toBeCloseTo(0.5 / Math.SQRT2, 3);
    }
    expect((await level(-1, mono))[1]).toBeCloseTo(0, 6);
    const [l, r] = await level(1, [tone(2, 440, 0.5), new Float32Array(2 * RATE)]);
    expect(l).toBeCloseTo(0, 6);
    expect(r).toBeCloseTo(0.25, 2);
  });

  it('follows gain, envelope, fades, offset, speed, length and loop', async () => {
    const doc = film(4);
    const id = addFile(doc, [tone(1, 100, 0.5)]);
    place(doc, id, {
      pan: -1,
      loop: true,
      frame_length: 72,
      gain_db: -6,
      envelope: [
        [24, 0],
        [48, -20],
      ],
    });
    const [l] = (await plain(doc)).mixBlock(0, 4 * RATE);
    const at = (s: number) => gainToDb((rms(l, s * RATE, s * RATE + 4800) * Math.SQRT2) / 0.5);
    expect(at(0.5)).toBeCloseTo(-6, 1);
    // half way down, linear in dB, at the middle of what is measured
    expect(at(1.45)).toBeCloseTo(-16, 0);
    expect(at(2.5)).toBeCloseTo(-26, 1);
    // it loops over the end of the sound and stops after three seconds
    expect(rms(l, 3 * RATE, 4 * RATE)).toBe(0);

    const cut = film(4);
    place(cut, addFile(cut, [tone(1, 100, 0.5)]), { pan: -1, offset: 0.5, speed: 2, fade_in: 3 });
    const [c] = (await plain(cut)).mixBlock(0, RATE);
    expect(rms(c, 0, 600)).toBeLessThan(0.06);
    expect(rms(c, 7000, 11000)).toBeCloseTo(0.5 / Math.SQRT2, 2);
    expect(rms(c, 12100, RATE)).toBe(0);
    // an octave up: 200 Hz crosses zero upwards every 240 samples
    let ups = 0;
    for (let i = 6101; i <= 10900; i++) if (c[i - 1] < 0 && c[i] >= 0) ups++;
    expect(ups).toBe(20);
  });

  it('lowers music and half as much ambience smoothly while somebody speaks, by the words of the line', async () => {
    const doc = film(8);
    const bed = addFile(doc, [tone(8, 200, 0.1)]);
    const line = addFile(doc, [new Float32Array(2 * RATE)], RATE, {
      speech: {
        speaker: 'A',
        text: 'hello there',
        cues: [],
        words: [
          { text: 'hello', start: 0.5, end: 1 },
          { text: 'there', start: 1.1, end: 1.5 },
        ],
      },
    });
    place(doc, line, { bus: 'DIALOGUE', frame_start: 72 });
    place(doc, bed, { bus: 'MUSIC', pan: -1 });
    place(doc, bed, { bus: 'AMBIENCE', pan: 1 });
    const [l, r] = (await plain(doc)).mixBlock(0, 8 * RATE);
    const db = (x: Float32Array, s: number) =>
      gainToDb((rms(x, s * RATE, s * RATE + 2400) * Math.SQRT2) / 0.1);
    expect(db(l, 3)).toBeCloseTo(0, 1);
    expect(db(l, 3.6)).toBeCloseTo(-8, 1);
    expect(db(l, 4.02)).toBeCloseTo(-8, 1); // not up between the words
    expect(db(r, 3.6)).toBeCloseTo(-4, 1);
    expect(db(l, 6)).toBeCloseTo(0, 1);
    // no step anywhere on the way
    let last = db(l, 3);
    for (let s = 3; s < 6; s += 0.05) {
      expect(Math.abs(db(l, s) - last)).toBeLessThan(2.2);
      last = db(l, s);
    }
    doc.updateFilm({ mix: { ...doc.getFilm().mix, mute: ['DIALOGUE'] } });
    expect(db((await plain(doc)).mixBlock(0, 8 * RATE)[0], 3.6)).toBeCloseTo(0, 1);
  });

  it('lowers them further under a whisper, by what it is quieter', async () => {
    const under = async (delivery: string, gain_db = 0): Promise<number> => {
      const doc = film(8);
      const bed = addFile(doc, [tone(8, 200, 0.1)]);
      const recipe = { generator: 'voice.speech', params: { text: 'Hold on to me now.', delivery }, seed: 1 };
      const line = doc.addSound({ name: 'Line', source: 'RECIPE', recipe, duration: 1.5 });
      place(doc, line, { bus: 'DIALOGUE', frame_start: 72, gain_db });
      place(doc, bed, { bus: 'MUSIC', pan: -1 });
      const only = createFilmMixer(doc, { buses: ['MUSIC'] });
      await only.prepare({ measure: false });
      const [l] = only.mixBlock(0, 8 * RATE);
      return gainToDb((rms(l, 3.5 * RATE, 3.5 * RATE + 2400) * Math.SQRT2) / 0.1);
    };
    expect(await under('NORMAL')).toBeCloseTo(-8, 0);
    expect(await under('WHISPER')).toBeCloseTo(-14, 0);
    // somebody made the line louder: the music need not give way any more
    expect(await under('WHISPER', 6)).toBeCloseTo(-8, 0);
    // a line that cannot be heard at all has no bottomless hole in the music
    expect(await under('WHISPER', -20)).toBeCloseTo(-17, 0);
  });

  it('brings the film to the loudness asked for and holds its true peak; stems add up to the mix', async () => {
    const doc = film(20);
    const bed = addFile(doc, [tone(20, 500, 0.1)]);
    place(doc, bed, { bus: 'MUSIC' });
    const hit = Float32Array.from(tone(0.4, 70, 0.95), (v, i) => v * Math.exp(-i / 6000));
    const boom = addFile(doc, [hit]);
    for (const f of [50, 120, 200, 333]) place(doc, boom, { frame_start: f });
    const { sound, stems, report, buses, problems } = await mixFilm(doc, { stems: true });
    expect(problems).toEqual([]);
    expect(Math.abs(report.integrated + 16)).toBeLessThan(0.35);
    expect(report.true_peak).toBeLessThanOrEqual(-1);
    expect(report.limited_db).toBeGreaterThan(1);
    expect(measureLoudness(sound!).integrated).toBeCloseTo(report.integrated, 2);
    expect(buses.MUSIC).toBeLessThan(buses.EFFECTS!);
    expect(buses.DIALOGUE).toBeUndefined();
    const all = Object.keys(stems) as SoundBus[];
    for (const i of [100, 100000, 102345, 480000, sound!.channels[0].length - 5])
      expect(all.reduce((sum, b) => sum + stems[b]!.channels[0][i], 0)).toBeCloseTo(sound!.channels[0][i], 5);
  });

  it('holds the peak also for a stricter meter than its own: cracks, breaking glass, blasts', async () => {
    const doc = film(4);
    for (const [i, generator] of [
      'sfx.impact',
      'sfx.glass_break',
      'sfx.explosion',
      'sfx.thunder',
    ].entries()) {
      const recipe = { generator, params: {}, seed: 2 };
      const sound = doc.addSound({ name: generator, source: 'RECIPE', recipe, duration: 3 });
      place(doc, sound, { frame_start: i * 20, gain_db: 18 });
    }
    doc.updateFilm({ mix: { ...doc.getFilm().mix, loudness: -9 } });
    const { sound, report } = await mixFilm(doc);
    expect(report.limited_db).toBeGreaterThan(3);
    for (const x of sound!.channels) expect(gainToDb(exactPeak(x, 0, x.length))).toBeLessThanOrEqual(-1);
  });

  it('does not blow a quiet film up, and is silent without sounds', async () => {
    const doc = film(4);
    place(doc, addFile(doc, [tone(4, 500, 0.001)]));
    const { report } = await mixFilm(doc);
    expect(report.gain_db).toBeCloseTo(MOST_BOOST_DB, 5);
    const empty = await mixFilm(film(2));
    expect(empty.samples).toBe(2 * RATE);
    expect(empty.report.integrated).toBe(-70);
    expect(empty.sound!.channels[0].some((v) => v !== 0)).toBe(false);
  });

  it('hands a long film out block by block', async () => {
    const doc = film(3);
    place(doc, addFile(doc, [tone(3, 220, 0.2)]));
    const whole = (await mixFilm(doc)).sound!;
    let at = 0;
    const { sound, samples } = await mixFilm(doc, {
      onBlock: ([l], start) => {
        expect(start).toBe(at);
        expect(l[5]).toBe(whole.channels[0][at + 5]);
        at += l.length;
      },
    });
    expect(sound).toBeNull();
    expect(at).toBe(samples);
  });

  it('decodes other files with the host, and names what it cannot play', async () => {
    const doc = film(2);
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const id = doc.addSound({ name: 'Song', source: 'FILE', mime: 'audio/mpeg', duration: 1 }, bytes);
    place(doc, id, { pan: -1 });
    place(
      doc,
      doc.addSound({
        name: 'Old',
        source: 'RECIPE',
        recipe: { generator: 'sfx.gone', params: {}, seed: 1 },
        duration: 1,
      }),
    );
    const lost = createFilmMixer(doc);
    await lost.prepare();
    expect(lost.problems).toHaveLength(2);
    expect(lost.problems.join()).toContain('Song');
    const six = Array.from({ length: 6 }, () => tone(1, 250, 0.2, 24000));
    const decode = (): Promise<PcmSound> => Promise.resolve({ rate: 24000, channels: six });
    const m = createFilmMixer(doc, { decode });
    await m.prepare({ measure: false });
    expect(m.problems).toHaveLength(1);
    expect(rms(m.mixBlock(0, RATE)[0], 1000, 40000)).toBeGreaterThan(0.02);
  });
});

describe('the space of a strip', () => {
  /** Sound for a tenth of a second, then nothing. */
  const burst = () => Float32Array.from({ length: RATE }, (_, i) => (i < 4800 ? 0.5 * Math.sin(i / 8) : 0));
  const both = (m: FilmMixer, bus: SoundBus, from: number, n: number) => m.stemBlock(bus, from, n);

  it('is the room of its scene for voices and effects, not for music and places, and its own if it has one', async () => {
    const tail = async (bus: SoundBus, more: Partial<StripData> = {}, room = true) => {
      const doc = film(4);
      doc.updateShotFilm('shot000000000000', { scene: '1' });
      if (room)
        doc.updateFilm({ scenes: { '1': { ...defaultSceneInfo(), room: { type: 'CHURCH', amount: 0.8 } } } });
      place(doc, addFile(doc, [burst()]), { bus, shot: 'shot000000000000', ...more });
      const [l] = both(await plain(doc), bus, 0, 2 * RATE);
      return rms(l, 0.3 * RATE, 1.5 * RATE);
    };
    expect(await tail('DIALOGUE')).toBeGreaterThan(1e-3);
    expect(await tail('EFFECTS')).toBeGreaterThan(1e-3);
    expect(await tail('MUSIC')).toBe(0);
    expect(await tail('AMBIENCE')).toBe(0);
    expect(await tail('EFFECTS', { room: null })).toBe(0);
    expect(await tail('MUSIC', { room: { type: 'HALL', amount: 0.6 } })).toBeGreaterThan(1e-3);
    expect(await tail('EFFECTS', {}, false)).toBe(0);
  });

  it('goes from side to side along its curve, and loses its high tones, in any order', async () => {
    const doc = film(4);
    const x = tone(4, 6000, 0.3);
    place(doc, addFile(doc, [x]), {
      bus: 'EFFECTS',
      pan_curve: [
        [0, -1],
        [96, 1],
      ],
    });
    place(doc, addFile(doc, [x]), { bus: 'MUSIC', lowpass: 400 });
    const m = await plain(doc);
    const [l, r] = both(m, 'EFFECTS', 0, 4 * RATE);
    const at = (c: Float32Array, s: number) => rms(c, (s - 0.05) * RATE, (s + 0.05) * RATE);
    expect(at(r, 0.1)).toBeLessThan(0.1 * at(l, 0.1));
    expect(at(l, 2)).toBeCloseTo(at(r, 2), 2);
    expect(at(l, 3.9)).toBeLessThan(0.1 * at(r, 3.9));
    const [dull] = both(m, 'MUSIC', 0, 4 * RATE);
    expect(at(dull, 2)).toBeLessThan(0.02);
    const again = both(await plain(doc), 'EFFECTS', 77_777, 3000);
    for (const side of [0, 1]) expect([...again[side]]).toEqual([...[l, r][side].slice(77_777, 80_777)]);
  });
});
