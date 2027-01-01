import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  base64Decode,
  base64Encode,
  createEditorState,
  createOperatorRegistry,
  encodeOpenEXR,
  encodePNG,
  encodeRadiance,
  readImageInfo,
  soundMime,
  wavHeader,
  wavInfo,
  wavSamples,
} from '@3d-editor/core';
import { mediaCall, mediaKindOf, parseSoundFacts, type MediaRequest } from '../../src/film/import';
import { PLAIN_NAMES, fbxFigure } from '../../../../packages/core/test/fbx-fixture';
import { clearFfmpegChecks, defaultFfmpegPath, hasFfmpeg, runFfmpeg } from '../../src/video/ffmpeg';

/*
 * Files for a film (docs/mcp.md, `media_import`): what they are is seen from their bytes, and each becomes
 * the call of the operator that takes it. What needs ffmpeg is skipped without it unless FFMPEG_REQUIRED=1.
 */

const withFfmpeg = (await hasFfmpeg(defaultFfmpegPath())) || process.env.FFMPEG_REQUIRED === '1';
const NO_FFMPEG = '/nonexistent/ffmpeg';

beforeEach(() => clearFfmpegChecks());

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function picture(width: number, height: number): Uint8Array {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : (i * 7) & 255;
  return encodePNG({ width, height, data });
}

/** A picture of a place with the full range of light: an even sky and a small sun. */
function place(width = 64): Uint8Array {
  const height = width / 2;
  const light = new Float32Array(width * height * 3).fill(0.3);
  light.fill(4000, (8 * width + 20) * 3, (8 * width + 22) * 3);
  return encodeRadiance({ width, height, data: light });
}

/** Half a second of a tone in 16 bits (or `seconds` of it). */
function wav(seconds = 0.5, rate = 48000, gain = 0.5): Uint8Array {
  const n = Math.round(seconds * rate);
  const wave = Float32Array.from({ length: n }, (_, i) => gain * Math.sin((2 * Math.PI * 440 * i) / rate));
  const head = wavHeader('S16', rate, 1, n);
  const body = wavSamples([wave], 'S16', 0, 0, n);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

const SRT =
  '1\n00:00:01,500 --> 00:00:03,000\nMILA: Hello.\n\n2\n00:00:04,000 --> 00:00:05,000\n<i>Rain.</i>\n';
const CUBE = 'TITLE "Warm"\nLUT_3D_SIZE 2\n' + '0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
const TAKE = `HIERARCHY
ROOT Hips
{
  OFFSET 0 0 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  End Site { OFFSET 0 10 0 }
}
MOTION
Frames: 3
Frame Time: 0.04
0 90 0 0 0 0
0 91 0 5 0 0
0 92 0 9 0 0
`;
const SCRIPT = 'EXT. BEACH - DAY\n\nA boat lies in the sand.\n';

const call = (req: MediaRequest, o: { ffmpegPath?: string; fetch?: typeof fetch } = {}) =>
  mediaCall(req, {
    ffmpegPath: o.ffmpegPath ?? NO_FFMPEG,
    fetch: o.fetch ?? (() => Promise.reject(new Error('nothing is fetched here'))),
  });
const data = (b: Uint8Array): MediaRequest => ({ data_base64: base64Encode(b) });
const answering = (body: Uint8Array, type = 'application/octet-stream'): typeof fetch =>
  (() =>
    Promise.resolve(
      new Response(body as BodyInit, { status: 200, headers: { 'content-type': type } }),
    )) as unknown as typeof fetch;

describe('what a file is', () => {
  it('is seen from what it holds, whatever it is called', () => {
    expect(mediaKindOf(picture(2, 2), 'a.wav')).toBe('image');
    expect(mediaKindOf(wav(0.01), 'a.png')).toBe('sound');
    expect(mediaKindOf(place(), 'a.png')).toBe('panorama');
    expect(mediaKindOf(bytes(SRT))).toBe('subtitles');
    expect(mediaKindOf(bytes(TAKE))).toBe('motion');
    expect(mediaKindOf(bytes('WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n'))).toBe('subtitles');
    expect(mediaKindOf(bytes(CUBE))).toBe('lut');
    expect(mediaKindOf(bytes(SCRIPT))).toBe('script');
    expect(mediaKindOf(bytes('Title: The Kite\n\nFADE IN:'))).toBe('script');
    expect(mediaKindOf(Uint8Array.from([0, 1, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0]))).toBe('font');
    expect(mediaKindOf(bytes('OTTO and more'))).toBe('font');
  });

  it('is told by its name only when nothing in it tells', () => {
    expect(mediaKindOf(bytes('A girl flies a kite.'), 'kite.fountain')).toBe('script');
    expect(mediaKindOf(bytes('A girl flies a kite.'))).toBeNull();
    expect(mediaKindOf(new Uint8Array(0))).toBeNull();
  });
});

describe('text files', () => {
  it('become the script, the look-up table, the subtitles', async () => {
    expect(await call({ text: SCRIPT })).toMatchObject({
      kind: 'script',
      operator: 'film.script_set',
      params: { text: SCRIPT },
    });
    expect(await call({ text: CUBE, name: 'Warm' })).toMatchObject({
      kind: 'lut',
      operator: 'look.lut_import',
      params: { cube: CUBE, name: 'Warm' },
    });
    const subtitles = await call({ text: SRT });
    expect(subtitles.operator).toBe('film.subtitles');
    expect(subtitles.file.cues).toBe(2);
    expect(subtitles.params).toMatchObject({ from: 'CUES' });
    expect((subtitles.params.cues as object[])[0]).toMatchObject({ from: 1.5, to: 3 });
  });

  it('become a clip of motion capture', async () => {
    const r = await call({ ...data(bytes(TAKE)), name: 'Walk 3' });
    expect(r).toMatchObject({
      kind: 'motion',
      operator: 'mocap.import',
      params: { data: TAKE, name: 'Walk 3' },
      file: { joints: 1, frames: 3, seconds: 0.12 },
    });
    // the operator takes what it is given
    const doc = SceneDoc.create({ empty: true });
    const ctx = {
      doc,
      state: createEditorState(),
      origin: doc.origin,
      source: 'mcp' as const,
      report: () => {},
    };
    const made = createOperatorRegistry().run<{ clip: string }>(ctx, r.operator, r.params);
    expect(made.ok && made.result?.clip).toBe('Walk 3');
    await expect(call({ text: TAKE.slice(0, 90), kind: 'motion' })).rejects.toThrow(/MOTION/);
    await expect(call({ text: 'Not a take', kind: 'motion' })).rejects.toThrow(/HIERARCHY/);
  });

  it('is taken from an FBX file as well, without the figure that is in it', async () => {
    const dance = fbxFigure(PLAIN_NAMES, ['Left', 'Right'], { mesh: true });
    for (const file of [dance.binary({ packed: true }), dance.text()]) {
      expect(mediaKindOf(file)).toBe('motion');
      const r = await call({ ...data(file), name: 'Dance' });
      expect(r).toMatchObject({ kind: 'motion', operator: 'mocap.import', params: { name: 'Dance' } });
      expect(r.notes.join()).toMatch(/only the motion was taken: import_model brings in the figure/);
      const doc = SceneDoc.create({ empty: true });
      const ctx = {
        doc,
        state: createEditorState(),
        origin: doc.origin,
        source: 'mcp' as const,
        report: () => {},
      };
      const made = createOperatorRegistry().run<{ clip: string }>(ctx, r.operator, r.params);
      expect(made.ok && made.result?.clip).toBe('Dance');
      expect(doc.listObjects()).toEqual([]);
    }
  });

  it('that hold something else are refused', async () => {
    await expect(call({ text: 'No cue in it', kind: 'subtitles' })).rejects.toThrow(/no subtitles in it/);
    await expect(call({ ...data(picture(2, 2)), kind: 'script' })).rejects.toThrow(/This is no text file/);
    await expect(call({ text: 'A kite.' })).rejects.toThrow(/cannot be seen: pass kind \(image, sound/);
    await expect(call({ text: '' })).rejects.toThrow('The file is empty.');
  });
});

describe('where a file comes from', () => {
  it('is one place', async () => {
    await expect(call({})).rejects.toThrow('Pass exactly one of url, data_base64 or text.');
    await expect(call({ text: SCRIPT, ...data(wav(0.01)) })).rejects.toThrow(/exactly one of/);
    await expect(call({ data_base64: 'C:\\pictures\\wall.png' })).rejects.toThrow(/not valid base64/);
  });

  it('gives it its name when it is an address', async () => {
    const png = picture(3, 2);
    const got = await call(
      { url: 'https://files.example/art/Old%20Wall.png?key=1' },
      { fetch: answering(png, 'image/png') },
    );
    expect(got.params).toEqual({ data_base64: base64Encode(png), name: 'Old Wall' });
    // the query of an address may hold a key: it is not told
    expect(got.file).toMatchObject({ from: 'https://files.example/art/Old%20Wall.png', width: 3, height: 2 });
    await expect(
      call({ url: 'https://files.example/page' }, { fetch: answering(bytes('<html>'), 'text/html') }),
    ).rejects.toThrow(/is a web page, not a file/);
    await expect(call({ url: 'https://files.example/a.png' })).rejects.toMatchObject({
      code: 'NOT_DOWNLOADABLE',
    });
  });

  it('may be a data: address', async () => {
    const got = await call({ data_base64: `data:image/png;base64,${base64Encode(picture(2, 2))}` });
    expect(got.kind).toBe('image');
  });
});

describe('pictures and sounds without ffmpeg', () => {
  it('that the editor reads itself stay as they are', async () => {
    const png = picture(4, 4);
    expect((await call({ ...data(png), name: 'Wall' })).params).toEqual({
      data_base64: base64Encode(png),
      name: 'Wall',
    });
    const sound = wav(0.25);
    const got = await call({ ...data(sound), credit: 'Me' });
    expect(got).toMatchObject({
      operator: 'sound.import',
      params: { data_base64: base64Encode(sound), name: 'Sound', credit: 'Me' },
      file: { seconds: 0.25, sample_rate: 48000, channels: 1 },
    });
  });

  it('of a whole place light the world, with all the light in them', async () => {
    const hdr = place();
    const got = await call({ ...data(hdr), name: 'Quarry', max_side: 1024 });
    expect(got).toMatchObject({
      kind: 'panorama',
      operator: 'world.environment_set',
      // (made smaller by the operator: ffmpeg would cut off what is brighter than white)
      params: { data_base64: base64Encode(hdr), name: 'Quarry', max_width: 1024 },
      file: { type: 'image/vnd.radiance', width: 64, height: 32 },
    });
    const doc = SceneDoc.create({ empty: true });
    const ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'mcp', report: () => {} };
    const r = createOperatorRegistry().run<any>(ctx as never, got.operator, got.params);
    expect(r).toMatchObject({ ok: true, result: { high_dynamic_range: true, sun: { lamp: true } } });
    expect(doc.getWorld().environment).toBe('IMAGE');

    // an ordinary picture is taken for one when it is said to be, and an .hdr for a plain image
    const png = picture(8, 4);
    expect(await call({ ...data(png), kind: 'panorama' })).toMatchObject({
      operator: 'world.environment_set',
      params: { data_base64: base64Encode(png), name: 'Environment' },
    });
    expect(await call({ ...data(hdr), kind: 'image' })).toMatchObject({
      operator: 'texture.image_import',
      params: { data_base64: base64Encode(hdr) },
    });
    // OpenEXR likewise, whole: the operator makes it an .hdr
    const channels = ['R', 'G', 'B'].map((name) => ({
      name,
      type: 'HALF' as const,
      data: [1, 2, 3, 4, 5, 6, 7, 8],
    }));
    const exr = encodeOpenEXR({ width: 4, height: 2, channels });
    expect(await call({ ...data(exr), name: 'Bridge', max_side: 512 })).toMatchObject({
      kind: 'panorama',
      operator: 'world.environment_set',
      params: { data_base64: base64Encode(exr), name: 'Bridge', max_width: 512 },
      file: { type: 'image/x-exr', width: 4, height: 2 },
    });
  });

  it('that have to be converted or measured say what is missing', async () => {
    const gif = bytes('GIF89a\x01\x00\x01\x00');
    await expect(call(data(gif))).rejects.toMatchObject({ code: 'FFMPEG_UNAVAILABLE' });
    await expect(call({ ...data(picture(40, 20)), max_side: 20 })).rejects.toMatchObject({
      code: 'FFMPEG_UNAVAILABLE',
    });
    await expect(call({ ...data(bytes('<svg xmlns="x"/>')), kind: 'image' })).rejects.toThrow(/SVG drawing/);
    await expect(call({ ...data(bytes('nothing')), kind: 'sound' })).rejects.toThrow(/no sound file/);
  });
});

describe('what ffmpeg says of a sound', () => {
  const report = (stream: string, rest = '') =>
    `Input #0, mp3, from 'in':\n  Stream #0:0: Audio: ${stream}\nOutput #0, null\n  Stream #0:0: Audio: pcm, 1 Hz, mono\n` +
    `size=N/A time=00:01:02.50 bitrate=N/A\n${rest}`;

  it('is its length to the sample, rate, channels and loudness', () => {
    expect(
      parseSoundFacts(
        report(
          'mp3, 44100 Hz, stereo, fltp',
          '[x] Number of samples: 441000\n  Integrated loudness:\n    I:         -18.3 LUFS\n  True peak:\n    Peak:       -1.2 dBFS\n',
        ),
      ),
    ).toEqual({ seconds: 10, sample_rate: 44100, channels: 2, loudness: -18.3, peak: -1.2 });
  });

  it('falls back to the running time, and knows other layouts and silence', () => {
    const f = (s: string, rest = '') => parseSoundFacts(report(s, rest))!;
    expect(f('aac, 48000 Hz, 5.1, fltp')).toMatchObject({ seconds: 62.5, channels: 6 });
    expect(f('pcm_s16le, 8000 Hz, 3 channels, s16').channels).toBe(3);
    expect(f('mp3, 44100 Hz, mono', 'Integrated loudness:\n    I:         -70.0 LUFS\n').loudness).toBeNull();
    expect(parseSoundFacts('Invalid data found')).toBeNull();
  });
});

describe.skipIf(!withFfmpeg)('with ffmpeg', () => {
  const ffmpegPath = defaultFfmpegPath();
  const made = async (args: string[], input: Uint8Array): Promise<Uint8Array> => {
    const dir = await mkdtemp(path.join(tmpdir(), 'film-import-'));
    try {
      await writeFile(path.join(dir, 'in'), input);
      const out = path.join(dir, `out.${args.at(-1)!}`);
      await runFfmpeg(ffmpegPath, [
        '-v',
        'error',
        '-y',
        '-i',
        path.join(dir, 'in'),
        ...args.slice(0, -1),
        out,
      ]);
      return new Uint8Array(await readFile(out));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  it('other pictures become PNG, and large ones smaller', async () => {
    const bmp = await made(['bmp'], picture(60, 40));
    const got = await call({ ...data(bmp), name: 'Sky' }, { ffmpegPath });
    expect(got.file.type).toBe('image/bmp');
    expect(got.notes[0]).toMatch(/converted to a PNG of 60 × 40 pixels/);
    expect(readImageInfo(base64Decode(got.params.data_base64 as string))).toMatchObject({
      mime: 'image/png',
      width: 60,
      height: 40,
    });
    const small = await call({ ...data(picture(60, 40)), max_side: 30 }, { ffmpegPath });
    expect(readImageInfo(base64Decode(small.params.data_base64 as string))).toMatchObject({
      width: 30,
      height: 20,
    });
  });

  it('sounds are measured, and long WAV files kept without loss in less room', async () => {
    const mp3 = await made(['-c:a', 'flac', 'flac'], wav(0.5));
    const got = await call(data(mp3), { ffmpegPath });
    expect(got.params).toMatchObject({ seconds: 0.5, sample_rate: 48000, channels: 1 });
    expect(got.params.data_base64).toBe(base64Encode(mp3));

    const long = wav(12, 48000, 0.25);
    expect(long.byteLength).toBeGreaterThan(1024 * 1024);
    const kept = await call({ ...data(long), name: 'Tone' }, { ffmpegPath });
    const packed = base64Decode(kept.params.data_base64 as string);
    expect(soundMime(packed)).toBe('audio/flac');
    expect(kept.params).toMatchObject({ seconds: 12, name: 'Tone' });
    expect(kept.notes[0]).toMatch(/without loss as FLAC/);
    expect(kept.file.loudness).toBeCloseTo(-15.7, 0);
    // the samples come back as they were
    const back = await made(['-c:a', 'pcm_s16le', '-map_metadata', '-1', 'wav'], packed);
    expect(wavInfo(back).frames).toBe(wavInfo(long).frames);
    expect(Buffer.from(back.slice(-48000)).equals(Buffer.from(long.slice(-48000)))).toBe(true);
  });

  it('what is no picture though it begins like one is told so', async () => {
    const broken = await made(['bmp'], picture(60, 40));
    await expect(call(data(broken.slice(0, 40)), { ffmpegPath })).rejects.toThrow(
      /The picture cannot be read/,
    );
  });
});

describe('a recorded voice', () => {
  it('becomes the take of its line', async () => {
    const c = await call({ ...data(wav()), scene: '3', line: 2, credit: 'Ann, own recording' });
    expect(c.operator).toBe('sound.take');
    expect(c.params).toMatchObject({ scene: '3', line: 2, credit: 'Ann, own recording' });
    expect(base64Decode(String(c.params.data_base64))).toEqual(wav());
    expect(c.file.seconds).toBe(0.5);
  });

  it('needs its scene and its line, and has to be a sound', async () => {
    await expect(call({ ...data(wav()), line: 2 })).rejects.toThrow(/both `scene`.*and `line`/);
    await expect(call({ ...data(wav()), scene: '3' })).rejects.toThrow(/both `scene`.*and `line`/);
    await expect(call({ ...data(wav()), scene: '3', line: 1, kind: 'image' })).rejects.toThrow(
      /Only a sound/,
    );
    await expect(call({ ...data(picture(2, 2)), scene: '3', line: 1 })).rejects.toThrow(/no sound file/);
  });

  it.skipIf(!withFfmpeg)('is converted when it is no WAV file', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'voice-'));
    try {
      await writeFile(path.join(dir, 'a.wav'), wav(1, 44100));
      await runFfmpeg(defaultFfmpegPath(), ['-i', path.join(dir, 'a.wav'), path.join(dir, 'a.flac')]);
      const c = await call(
        { ...data(new Uint8Array(await readFile(path.join(dir, 'a.flac')))), scene: '3', line: 1 },
        { ffmpegPath: defaultFfmpegPath() },
      );
      const info = wavInfo(base64Decode(String(c.params.data_base64)));
      expect(info).toMatchObject({ rate: 48000, channels: 1 });
      expect(info.frames / info.rate).toBeCloseTo(1, 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
