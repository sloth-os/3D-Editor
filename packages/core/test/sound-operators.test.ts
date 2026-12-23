import { beforeEach, describe, expect, it } from 'vitest';
import {
  SOUND_GENERATORS,
  SceneDoc,
  base64Encode,
  createEditorState,
  createOperatorRegistry,
  createFilmMixer,
  freeSoundChannel,
  setShots,
  writeWav,
  type OperatorContext,
} from '../src';

const reg = createOperatorRegistry();
let doc: SceneDoc;
let ctx: OperatorContext;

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

interface Placed {
  strips: {
    strip: string;
    sound: string;
    channel: number;
    frame: number;
    film_frame: number;
    frames: number | null;
    timecode: string;
  }[];
  gain_db: number;
  bus: string;
  warnings?: string[];
}

beforeEach(() => {
  doc = SceneDoc.create();
  doc.updateScene({ fps: 24 });
  setShots(doc, [
    { id: 'shot000000000001', name: 'Kitchen', frame_start: 1, frame_end: 96 },
    { id: 'shot000000000002', name: 'Garden', frame_start: 201, frame_end: 320 },
  ]);
  ctx = { doc, state: createEditorState(), origin: 'test', source: 'test', report: () => {} };
});

describe('sound.library', () => {
  it('lists every generator, and those that fit words with their parameters', () => {
    const all = run<{ count: number; generators: { id: string; params?: unknown }[] }>('sound.library');
    expect(all.count).toBe(SOUND_GENERATORS.length);
    expect(all.generators[0].params).toBeUndefined();
    const best = (search: string) => run<typeof all>('sound.library', { search }).generators[0].id;
    expect(best('wooden door creaking')).toMatch(/door|creak/);
    expect(best('steps on gravel')).toBe('sfx.footsteps');
    expect(best('thunder')).toBe('sfx.thunder');
    expect(best('cow')).toBe('sfx.farm_animal');
    const [door] = run<{
      generators: { params: { name: string; options?: string[]; default: unknown }[] }[];
    }>('sound.library', {
      generator: 'sfx.door',
    }).generators;
    expect(door.params.find((p) => p.name === 'action')!.options).toContain('SLAM');
    expect(refused('sound.library', { generator: 'sfx.dor' })).toContain('sfx.door');
  });
});

describe('sound.generate', () => {
  it('stores a recipe once, says how it sounds, and undoes in one step', () => {
    const a = run<{ sound: string; seconds: number; accent_seconds: number; loudness_lufs: number }>(
      'sound.generate',
      {
        generator: 'sfx.door',
        params: { action: 'SLAM' },
      },
    );
    const s = doc.getSound(a.sound)!;
    expect(s).toMatchObject({ source: 'RECIPE', recipe: { generator: 'sfx.door', seed: 1 } });
    expect(s.duration).toBeCloseTo(a.seconds, 3);
    expect(a.accent_seconds).toBeGreaterThan(0);
    expect(a.loudness_lufs).toBeLessThan(-10);
    const again = run<{ sound: string; reused?: boolean }>('sound.generate', {
      generator: 'sfx.door',
      params: { action: 'SLAM' },
    });
    expect(again).toMatchObject({ sound: a.sound, reused: true });
    expect(doc.listSounds()).toHaveLength(1);
    expect(
      run<{ sound: string }>('sound.generate', { generator: 'sfx.door', params: { action: 'SLAM' }, seed: 2 })
        .sound,
    ).not.toBe(a.sound);
  });

  it('changes a sound every strip plays', () => {
    const { strips } = run<Placed>('sound.place', { generator: 'sfx.pop', frames: [0, 10] });
    const r = run<{ strips_changed: number }>('sound.generate', {
      sound: strips[0].sound,
      generator: 'sfx.boing',
    });
    expect(r.strips_changed).toBe(1);
    expect(doc.getSound(strips[0].sound)!.recipe!.generator).toBe('sfx.boing');
  });

  it('refuses what the generator does not take and says what it does', () => {
    expect(refused('sound.generate', { generator: 'sfx.door', params: { speed: 3 } })).toMatch(
      /speed.*action \(/,
    );
    expect(refused('sound.generate', { generator: 'sfx.door', params: { action: 'EXPLODE' } })).toContain(
      'SLAM',
    );
  });
});

describe('sound.import', () => {
  const wav = (level: number) =>
    base64Encode(
      writeWav({
        rate: 44100,
        channels: [Float32Array.from({ length: 44100 }, (_, i) => level * Math.sin(i / 10))],
      }),
    );

  it('reads WAV files and brings them to the level of their bus', () => {
    const r = run<{ sound: string; seconds: number; loudness_lufs: number }>('sound.import', {
      data_base64: wav(0.8),
      name: 'Tune',
      credit: 'Me',
    });
    expect(r).toMatchObject({ seconds: 1, sample_rate: 44100, channels: 1 });
    expect(doc.getSound(r.sound)).toMatchObject({ source: 'FILE', mime: 'audio/wav', credit: 'Me' });
    const loud = run<Placed>('sound.place', { sound: 'Tune', bus: 'MUSIC' });
    expect(loud.gain_db + r.loudness_lufs).toBeCloseTo(-25, 0);
    expect(run<Placed>('sound.place', { sound: 'Tune', bus: 'MUSIC', gain_db: -3 }).gain_db).toBe(-3);
  });

  it('keeps other formats as they are when it is told their length', () => {
    const mp3 = base64Encode(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]));
    expect(refused('sound.import', { data_base64: mp3 })).toContain('seconds');
    const r = run<{ sound: string; mime: string }>('sound.import', { data_base64: mp3, seconds: 12.5 });
    expect(r.mime).toBe('audio/mpeg');
    expect(doc.getSound(r.sound)!.duration).toBe(12.5);
    expect(run<Placed>('sound.place', { sound: r.sound }).warnings!.join()).toContain('gain_db');
    expect(
      refused('sound.import', {
        data_base64: base64Encode(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 9])),
      }),
    ).toContain('WAV');
  });
});

describe('sound.place', () => {
  it('puts the accent of a sound on a frame of a shot, also from a scene frame', async () => {
    const r = run<Placed>('sound.place', {
      generator: 'sfx.explosion',
      params: { kind: 'CARTOON' },
      shot: 'Garden',
      frame: 48,
      align: 'ACCENT',
    });
    // a second of fuse before the bang
    expect(r.strips[0]).toMatchObject({ frame: 24, film_frame: 96 + 24, timecode: '00:00:05:00' });
    const m = createFilmMixer(doc);
    await m.prepare({ measure: false });
    const [l] = m.mixBlock(0, m.length);
    let top = 0;
    for (let i = 0; i < l.length; i++) if (Math.abs(l[i]) > Math.abs(l[top])) top = i;
    expect(Math.abs((top / 48000) * 24 - (96 + 48))).toBeLessThan(2);
    const s = run<Placed & { shot: { name: string } }>('sound.place', {
      generator: 'sfx.pop',
      scene_frame: 211,
    });
    expect(s.shot.name).toBe('Garden');
    expect(s.strips[0]).toMatchObject({ frame: 10, film_frame: 106 });
    expect(refused('sound.place', { generator: 'sfx.pop', scene_frame: 150 })).toContain('150');
  });

  it('lets ambience go round to the end of its shot, faded, and one bus per channel', () => {
    const rain = run<Placed>('sound.place', { generator: 'ambience.rain', params: { seconds: 4 }, shot: 1 });
    const strip = doc.getStrip(rain.strips[0].strip)!;
    expect(strip).toMatchObject({
      bus: 'AMBIENCE',
      loop: true,
      frame_length: 96,
      fade_in: 12,
      fade_out: 12,
      channel: 1,
    });
    const steps = run<Placed>('sound.place', { generator: 'sfx.pop', frame: 5 });
    expect(steps.strips[0].channel).toBe(2);
    const later = run<Placed>('sound.place', { generator: 'sfx.pop', frame: 100, seed: 4 });
    expect(later.strips[0].channel).toBe(2);
    const whole = run<Placed>('sound.place', { generator: 'ambience.wind', params: { seconds: 4 } });
    expect(whole.strips[0]).toMatchObject({ frames: null, channel: 3 });
  });

  it('places changing takes at many frames in one undo step', () => {
    const r = run<Placed>('sound.place', {
      generator: 'sfx.knock',
      params: { knocks: 1 },
      frames: [40, 0, 10, 20, 30],
    });
    expect(r.strips.map((s) => s.frame)).toEqual([0, 10, 20, 30, 40]);
    const sounds = r.strips.map((s) => s.sound);
    for (let i = 1; i < sounds.length; i++) expect(sounds[i]).not.toBe(sounds[i - 1]);
  });

  it('refuses what cannot be meant and warns of what will not be heard', () => {
    expect(refused('sound.place')).toContain('generator');
    expect(refused('sound.place', { generator: 'sfx.pop', sound: 'x' })).toContain('either');
    expect(refused('sound.place', { generator: 'sfx.pop', frame: 1, time: 2 })).toContain('only one');
    expect(refused('sound.place', { generator: 'sfx.pop', shot: 'Attic' })).toContain('Kitchen');
    expect(refused('sound.place', { sound: 'sfx.pop' })).toContain('generator');
    expect(run<Placed>('sound.place', { generator: 'sfx.pop', frame: 900 }).warnings!.join()).toContain(
      '216',
    );
  });

  it('finds the lowest free channel of a bus', () => {
    const taken = [
      { channel: 1, bus: null, from: 0, to: 10 },
      { channel: 2, bus: 'EFFECTS' as const, from: 0, to: 10 },
    ];
    expect(freeSoundChannel(taken, 'EFFECTS', 5, 6)).toBe(3);
    expect(freeSoundChannel(taken, 'EFFECTS', 10, 20)).toBe(2);
    expect(freeSoundChannel(taken, 'MUSIC', 50, 60)).toBe(3);
  });
});

describe('sound.remove_unused', () => {
  it('removes what no strip plays', () => {
    run('sound.generate', { generator: 'sfx.pop' });
    run('sound.place', { generator: 'sfx.boing' });
    expect(run<{ removed: number; kept: number }>('sound.remove_unused')).toMatchObject({
      removed: 1,
      kept: 1,
    });
    expect(doc.listStrips()).toHaveLength(1);
  });
});
