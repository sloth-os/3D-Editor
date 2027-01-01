import { describe, expect, it } from 'vitest';
import {
  BUS_COLORS,
  FILM_HEARD_SEVERITY,
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  filmSample,
  listenFilm,
  mixFilm,
  setShots,
  writeWav,
  type FilmHeardCode,
  type ListenOptions,
  type SpeechData,
  type StripData,
} from '../src';

const RATE = 48000;
const FPS = 24;

const tone = (seconds: number, level: number, freq = 1000): Float32Array =>
  Float32Array.from(
    { length: Math.round(seconds * RATE) },
    (_, i) => level * Math.sin((2 * Math.PI * freq * i) / RATE),
  );

/** A film of three shots of `seconds` in all, without ducking. */
function film(seconds = 12): SceneDoc {
  const doc = SceneDoc.create({ empty: true });
  doc.updateScene({ fps: FPS });
  const n = (seconds * FPS) / 3;
  setShots(
    doc,
    ['A', 'B', 'C'].map((c, i) => ({
      id: c.repeat(16),
      name: `1-0${i + 1}0`,
      frame_start: 1 + i * n,
      frame_end: (i + 1) * n,
    })),
  );
  doc.updateFilm({ mix: { ...doc.getFilm().mix, duck_db: 0 } });
  return doc;
}

function lay(
  doc: SceneDoc,
  bus: StripData['bus'],
  sound: Float32Array,
  at: number,
  speech: SpeechData | null = null,
): string {
  const id = doc.addSound(
    {
      name: speech?.text ?? bus,
      source: 'FILE',
      mime: 'audio/wav',
      duration: sound.length / RATE,
      sample_rate: RATE,
      channels: 1,
      speech,
    },
    writeWav({ rate: RATE, channels: [sound] }, 'F32'),
  );
  return doc.addStrip({
    type: 'SOUND',
    sound: id,
    bus,
    frame_start: at * FPS,
    frame_length: Math.round((sound.length / RATE) * FPS),
    fade_in: 0,
    fade_out: 0,
  });
}

const says = (speaker: string, text: string, start: number, end: number): SpeechData => ({
  speaker,
  text,
  cues: [],
  words: [{ text, start, end }],
});
const hear = (doc: SceneDoc, o: ListenOptions = {}) => listenFilm(doc, { width: 0, ...o });
const codes = (l: Awaited<ReturnType<typeof listenFilm>>) => l.findings.map((f) => f.code);
const run = (doc: SceneDoc, operator: string, params: unknown) => {
  const reg = createOperatorRegistry();
  const r = reg.run(
    { doc, state: createEditorState(), origin: doc.origin, source: 'mcp', report: () => {} },
    operator,
    params as Record<string, unknown>,
  );
  if (!r.ok) throw new Error(r.error);
};

describe('listenFilm', () => {
  it('measures the finished mix, and hands it out block by block', async () => {
    const doc = film();
    lay(doc, 'MUSIC', tone(12, 0.2, 300), 0);
    lay(doc, 'EFFECTS', tone(1, 0.4), 5);
    const blocks: [Float32Array, Float32Array][] = [];
    const l = await hear(doc, { onBlock: (b, at) => void (blocks.push(b), expect(at % 16384).toBe(0)) });
    const { sound, report } = await mixFilm(doc);
    const heard = [0, 1].map((s) => Float32Array.from(blocks.flatMap((b) => [...b[s]])));
    expect(heard[0].length).toBe(12 * RATE);
    let off = 0;
    for (let i = 0; i < heard[0].length; i += 7)
      off = Math.max(off, Math.abs(heard[0][i] - sound!.channels[0][i]));
    expect(off).toBeLessThan(1e-4);
    for (const k of ['integrated', 'momentary', 'range', 'true_peak'] as const)
      expect(l.loudness![k], k).toBeCloseTo(report[k], 0);
    expect(l).toMatchObject({ from: 0, to: 288, seconds: 12, whole: true, target: -16, image: null });
    expect(Math.abs(l.loudest!.frame - 120)).toBeLessThan(4);
    expect(Object.keys(l.buses).sort()).toEqual(['EFFECTS', 'MUSIC']);
    expect(l.lines).toEqual([]);
    expect(l.silences).toEqual([]);
    expect(codes(l)).toEqual([]);
  });

  it('says how far each line stands above what lies under it, and which are buried', async () => {
    const doc = film();
    // 12 dB apart in the first line, the other way round in the second
    lay(doc, 'MUSIC', tone(4, 0.05), 0);
    lay(doc, 'EFFECTS', tone(4, 0.4), 4);
    lay(doc, 'DIALOGUE', tone(2, 0.2), 1, says('MIRA', 'Hold on!', 0.2, 1.8));
    const buried = lay(doc, 'DIALOGUE', tone(2, 0.2), 5, says('GRANDPA', 'How?', 0.5, 1.5));
    lay(doc, 'AMBIENCE', tone(4, 0.02), 8);
    const l = await hear(doc);
    expect(l.lines.map((x) => [x.speaker, x.text, x.frame, x.seconds, x.shot?.[0]])).toEqual([
      ['MIRA', 'Hold on!', 24, 2, 'A'],
      ['GRANDPA', 'How?', 120, 2, 'B'],
    ]);
    expect(l.lines[0].above).toBeCloseTo(12, 0);
    expect(l.lines[1].above).toBeCloseTo(-6, 0);
    const [f, ...more] = l.findings;
    expect(more).toEqual([]);
    expect(f).toMatchObject({
      code: 'line_buried',
      severity: 'warning',
      strip: buried,
      shot: 'B'.repeat(16),
      frame: 120,
    });
    expect(f.message).toMatch(/^GRANDPA: 'How\?' is 6(\.\d)? dB quieter than effects under it$/);
    // the call helps as far as one raise may go; asked again it helps the rest of the way
    for (let i = 0; i < 3; i++) {
      const [next] = (await hear(doc)).findings.filter((x) => x.code === 'line_buried');
      if (next) run(doc, next.call!.operator, next.call!.params);
    }
    expect(codes(await hear(doc))).not.toContain('line_buried');
  });

  it('tells a line that is much louder or quieter than the others', async () => {
    const doc = film();
    for (const [i, level] of [0.2, 0.2, 0.02, 0.2].entries())
      lay(doc, 'DIALOGUE', tone(2, level), i * 3, says('MIRA', `Line ${i + 1}`, 0, 2));
    const l = await hear(doc);
    const uneven = l.findings.filter((f) => f.code === 'line_uneven');
    expect(uneven).toHaveLength(1);
    expect(uneven[0].message).toMatch(/'Line 3' is 20(\.\d)? dB quieter than the film's lines usually are/);
    expect(uneven[0].call!.params.gain_db).toBeGreaterThan(8);
  });

  it('finds where nothing sounds, but not after the last picture', async () => {
    const doc = film();
    doc.updateFilm({ tail: 5 * FPS });
    lay(doc, 'MUSIC', tone(3, 0.2), 0);
    lay(doc, 'EFFECTS', tone(5, 0.2), 7);
    const l = await hear(doc);
    // a sound rings on for a moment
    expect(l.silences.map((s) => [s.from, s.to, s.timecode, s.seconds])).toEqual([
      [74, 168, '00:00:03:02', 3.9],
      [290, 408, '00:00:12:02', 4.9],
    ]);
    const silent = l.findings.filter((f) => f.code === 'sound_silent');
    expect(silent).toHaveLength(1);
    expect(silent[0]).toMatchObject({ frame: 74, shot: 'A'.repeat(16) });
    expect(silent[0].message).toBe('Nothing sounds for 3.9 s from 00:00:03:02 on');
  });

  it('says when a film stays away from its loudness, and when a moment is pushed down', async () => {
    const doc = film();
    // so quiet that it cannot be raised far enough
    lay(doc, 'AMBIENCE', tone(12, 0.002), 0);
    const quiet = await hear(doc);
    expect(codes(quiet)).toContain('sound_loudness');
    expect(quiet.findings.find((f) => f.code === 'sound_loudness')!.message).toMatch(
      /-16 is what it aims at/,
    );
    // what helps is a call: with it the film is as loud as it should be
    const { call, fix } = quiet.findings.find((f) => f.code === 'sound_loudness')!;
    expect(fix).toContain('The ambience');
    expect(call!.params).toEqual({ ambience: 12 });
    const soft = film();
    lay(soft, 'AMBIENCE', tone(12, 0.02), 0);
    lay(soft, 'MUSIC', tone(12, 0.01, 440), 0);
    const mend = (await hear(soft)).findings.find((f) => f.code === 'sound_loudness')!.call!;
    run(soft, mend.operator, mend.params);
    const mended = await hear(soft);
    expect(codes(mended)).not.toContain('sound_loudness');
    expect(Math.abs(mended.buses.AMBIENCE! - mended.buses.MUSIC! - 6.5)).toBeLessThan(0.5);
    const loud = film();
    lay(loud, 'MUSIC', tone(12, 0.05), 0);
    lay(loud, 'EFFECTS', tone(0.02, 0.95), 6);
    const l = await hear(loud);
    expect(l.limited_db).toBeGreaterThan(5);
    const pushed = l.findings.find((f) => f.code === 'sound_limited')!;
    expect(pushed.shot).toBe('B'.repeat(16));
    expect(Math.abs(pushed.frame! - 144)).toBeLessThan(3);
    expect(loud.getStrip(pushed.strip!)!.bus).toBe('EFFECTS');
  });

  it('listens to a stretch, to single buses, and again without measuring', async () => {
    const doc = film();
    lay(doc, 'MUSIC', tone(12, 0.2, 300), 0);
    lay(doc, 'DIALOGUE', tone(2, 0.2), 5, says('MIRA', 'Now.', 0, 2));
    const all = await hear(doc);
    const part = await hear(doc, { from: 96, to: 192, measured: all.measurement! });
    expect(part).toMatchObject({ from: 96, to: 192, seconds: 4, whole: false });
    expect(part.lines).toHaveLength(1);
    expect(part.lines[0].above).toBe(all.lines[0].above);
    expect(part.gain_db).toBe(all.gain_db);
    // the stretch alone says nothing about the film's loudness
    expect(codes(part)).not.toContain('sound_loudness');
    const blocks: Float32Array[] = [];
    const alone = await hear(doc, { buses: ['DIALOGUE'], onBlock: (b) => void blocks.push(b[0]) });
    const sound = Float32Array.from(blocks.flatMap((b) => [...b]));
    const top = (x: Float32Array) => x.reduce((a, b) => Math.max(a, Math.abs(b)), 0);
    expect(top(sound.subarray(0, 4 * RATE))).toBe(0);
    expect(top(sound.subarray(filmSample(120, FPS), filmSample(150, FPS)))).toBeGreaterThan(0.1);
    // the rest is measured all the same, silence in it is wanted
    expect(alone.lines[0].above).toBe(all.lines[0].above);
    expect(alone.buses).toEqual(all.buses);
    expect(codes(alone)).not.toContain('sound_silent');
  });

  it('stays within the film whatever is asked', async () => {
    const doc = film(3);
    lay(doc, 'MUSIC', tone(3, 0.2), 0);
    expect(await hear(doc, { from: -50, to: 1e9 })).toMatchObject({ from: 0, to: 72, whole: true });
    expect(await hear(doc, { from: 500 })).toMatchObject({ from: 71, to: 72 });
    const none = await hear(SceneDoc.create({ empty: true }));
    expect(none).toMatchObject({ seconds: 0, loudness: null, loudest: null, findings: [], silences: [] });
  });

  it('lets the host breathe and stop it', async () => {
    const doc = film();
    lay(doc, 'MUSIC', tone(12, 0.2), 0);
    let n = 0;
    await hear(doc, { pause: async () => void n++ });
    expect(n).toBeGreaterThan(3);
    await expect(
      hear(doc, {
        pause: async () => {
          throw new Error('stopped');
        },
      }),
    ).rejects.toThrow('stopped');
  });

  it('draws shots, lines, buses, loudness and pitches under one another', async () => {
    const doc = film();
    lay(doc, 'MUSIC', tone(4, 0.2, 300), 0);
    lay(doc, 'DIALOGUE', tone(2, 0.2), 1, says('MIRA', 'Hold on!', 0, 2));
    const one = (await listenFilm(doc, { width: 700 })).image!;
    expect(one.width).toBe(700);
    const at = (x: number, y: number) => [...one.data.subarray((y * 700 + x) * 4, (y * 700 + x) * 4 + 3)];
    const near = (a: number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i] * 255) < 40);
    const has = (color: readonly number[], x0: number, x1: number) => {
      // the lanes lie under time, shots and lines
      for (let y = 80; y < 80 + 2 * 78; y++)
        for (let x = x0; x < x1; x++) if (near(at(x, y), color)) return true;
      return false;
    };
    // music sounds in the first third only
    expect(has(BUS_COLORS.MUSIC, 110, 300)).toBe(true);
    // nothing is drawn of buses without a sound
    expect(has(BUS_COLORS.EFFECTS, 110, 690)).toBe(false);
    // the spectrogram: 300 Hz bright in the first shot, dark in the last
    const row = one.height - 6 - 300 + Math.round((300 * Math.log(16000 / 300)) / Math.log(16000 / 45));
    const light = (x: number) =>
      Math.max(...[-2, -1, 1, 2].map((d) => at(x, row + d).reduce((a, b) => a + b)));
    expect(light(200)).toBeGreaterThan(500);
    expect(light(600)).toBeLessThan(120);
    // a film without lines and with more buses has other lanes
    lay(doc, 'EFFECTS', tone(4, 0.2), 8);
    const two = (await listenFilm(doc, { width: 700 })).image!;
    expect(two.height).toBeGreaterThan(one.height);
  });

  it('says which sounds are cut off flat, which are played nowhere, and that the cut has changed', async () => {
    const doc = SceneDoc.create();
    setShots(doc, [
      { id: 'shot000000000000', name: 'One', frame_start: 1, frame_end: 48 },
      { id: 'shot000000000001', name: 'Two', frame_start: 49, frame_end: 96 },
    ]);
    const x = tone(2, 1.6).map((v) => Math.max(-1, Math.min(1, v)));
    const strip = lay(doc, 'EFFECTS', x, 0);
    const codes = async () => (await listenFilm(doc, { width: 0 })).findings.map((f) => f.code);
    expect(await codes()).toContain('sound_clipped');
    expect(await codes()).not.toContain('sound_unused');
    doc.addSound({
      name: 'Left over',
      source: 'RECIPE',
      recipe: { generator: 'sfx.bell', params: {}, seed: 1 },
    });
    expect((await listenFilm(doc, { width: 0 })).unused).toEqual(['Left over']);
    expect(await codes()).toContain('sound_unused');
    const id = typeof strip === 'string' ? strip : doc.listStrips()[0].id;
    doc.updateFilm({
      sound_design: { strips: [{ strip: id, key: 'steps:shot000000000001:a:WOOD', mark: '' }], rooms: {} },
    });
    expect(await codes()).not.toContain('sound_outdated');
    setShots(doc, [{ id: 'shot000000000000', name: 'One', frame_start: 1, frame_end: 48 }]);
    expect(await codes()).toContain('sound_outdated');
  });

  it('has a severity for every code and nothing else', () => {
    const all: Record<FilmHeardCode, true> = {
      line_buried: true,
      line_uneven: true,
      sound_silent: true,
      sound_loudness: true,
      sound_limited: true,
      sound_clipped: true,
      sound_unused: true,
      sound_outdated: true,
    };
    expect(Object.keys(FILM_HEARD_SEVERITY).sort()).toEqual(Object.keys(all).sort());
  });
});
