import { describe, expect, it } from 'vitest';
import {
  FILM_SIZES,
  filmCreditsText,
  filmCues,
  filmExportParamsSchema,
  filmExportSize,
  filmShotList,
  filmTimeline,
  getShots,
  planFilmExport,
  setShots,
  writeSrt,
  writeVtt,
  type FilmExportInput,
} from '../src';
import { filmEditor, harbourFilm, type FilmEditor } from './film-script-fixture';

/*
 * What a film export is asked for and what it writes (export/film-params.ts, film-plan.ts, film-files.ts):
 * sizes, the part of the film, its samples of sound, subtitle files, shot list, credits.
 */

const parse = (p: FilmExportInput = {}) => filmExportParamsSchema.parse(p);

/** Shots A, B, C of 24, 48 and 24 frames without cameras. */
function cut(fps = 24): FilmEditor {
  const e = filmEditor();
  e.doc.updateScene({ fps });
  e.doc.updateRender({ resolution_x: 1920, resolution_y: 1080 });
  for (const [name, a, b] of [
    ['A', 1, 24],
    ['B', 25, 72],
    ['C', 73, 96],
  ] as const)
    e.ok('desk.shot_add', { name, frame_start: a, frame_end: b });
  setShots(
    e.doc,
    getShots(e.doc).map((s) => ({ ...s, camera: null })),
  );
  e.ok('film.settings', { title: 'Der kleine Bär', author: 'A. Maker' });
  return e;
}

describe('the parameters of a film export', () => {
  it('needs none, and refuses unknown ones and contradictions', () => {
    expect(parse()).toMatchObject({
      quality: 'standard',
      codec: 'h264',
      video_quality: 'good',
      audio: true,
      boards: 'MISSING',
      files: ['poster', 'contact_sheet'],
      reuse: true,
    });
    const bad = (p: unknown) => filmExportParamsSchema.safeParse(p).success;
    expect(bad({ fps: 30 })).toBe(false);
    expect(bad({ range: { from: 1, shots: ['A'] } })).toBe(false);
    expect(bad({ range: { start: 1 } })).toBe(false);
    expect(bad({ width: 641 })).toBe(false);
    expect(bad({ files: ['edl'] })).toBe(false);
    expect(bad({ size: '4k' })).toBe(false);
  });

  it('makes even sizes in the shape of the picture', () => {
    const size = (x: number, y: number, p: FilmExportInput) => {
      const s = filmExportSize({ resolution_x: x, resolution_y: y, resolution_percentage: 100 }, parse(p));
      return `${s.width}x${s.height}`;
    };
    expect(FILM_SIZES.map((s) => size(1920, 1080, { size: s }))).toEqual([
      '1280x720',
      '1920x1080',
      '2560x1440',
      '3840x2160',
      '1080x1080',
      '1080x1920',
    ]);
    expect(size(1080, 1920, { size: '720p' })).toBe('720x1280');
    expect(size(1080, 1920, { size: '2160p' })).toBe('2160x3840');
    expect(size(1920, 1080, {})).toBe('1920x1080');
    expect(size(1920, 1080, { width: 640 })).toBe('640x360');
    expect(size(1920, 1080, { width: 640, height: 640, size: '1080p' })).toBe('640x640');
    for (const [x, y] of [
      [2048, 858],
      [999, 777],
    ])
      for (const s of FILM_SIZES) {
        const [w, h] = size(x, y, { size: s }).split('x').map(Number);
        expect((w % 2) + (h % 2)).toBe(0);
        expect(Math.max(w, h)).toBeLessThanOrEqual(3840);
      }
  });
});

describe('the plan of a film export', () => {
  it('takes the whole film, or frames, or shots of it', () => {
    const { doc } = cut();
    const all = planFilmExport(doc, parse({ size: '720p' }));
    expect(all).toMatchObject({ from: 0, to: 95, frames: 96, fps: 24, width: 1280, height: 720 });
    expect(all.shots.map((s) => [s.name, s.start, s.frames])).toEqual([
      ['A', 0, 24],
      ['B', 24, 48],
      ['C', 72, 24],
    ]);
    // the poster: the middle of the longest shot
    expect(all.poster).toBe(48);
    expect(all.samples).toBe(96 * 2000);
    const part = planFilmExport(doc, parse({ range: { from: 20, to: 29 } }));
    expect(part).toMatchObject({ from: 20, to: 29, frames: 10, sampleFrom: 40000, samples: 20000 });
    expect(part.shots.map((s) => [s.name, s.start, s.frames])).toEqual([
      ['A', 0, 4],
      ['B', 4, 6],
    ]);
    expect(planFilmExport(doc, parse({ range: { shots: ['c', 'B'] } }))).toMatchObject({ from: 24, to: 95 });
    const long = planFilmExport(doc, parse({ range: { from: 90, to: 500 }, poster_frame: 3 }));
    expect(long.to).toBe(95);
    expect(long.poster).toBe(90);
    expect(long.warnings).toEqual([
      expect.stringMatching(/ends at frame 95/),
      expect.stringMatching(/poster_frame 3 /),
      'a shot without a camera shows a storyboard panel or a slate: C',
    ]);
  });

  it('counts samples without drift at rates that are no whole numbers', () => {
    const { doc } = cut(23.976);
    const whole = planFilmExport(doc, parse());
    let at = 0;
    for (let f = 0; f < 96; f += 7) {
      const p = planFilmExport(doc, parse({ range: { from: f, to: Math.min(95, f + 6) } }));
      expect(p.sampleFrom).toBe(at);
      at += p.samples;
    }
    expect(at).toBe(whole.samples);
    expect(Math.abs(whole.samples - (96 * 48000 * 1001) / 24000)).toBeLessThan(1);
  });

  it('says what cannot be exported', () => {
    const { doc } = cut();
    const no = (p: FilmExportInput) => {
      try {
        planFilmExport(doc, parse(p));
      } catch (err) {
        return `${(err as { code: string }).code} ${(err as Error).message}`;
      }
      return '';
    };
    expect(no({ range: { shots: ['D'] } })).toMatch(/^NOT_FOUND .*A, B, C/);
    expect(no({ range: { from: 96 } })).toMatch(/^INVALID_PARAMS .*0 to 95/);
    expect(no({ range: { from: 9, to: 8 } })).toMatch(/^INVALID_PARAMS/);
    expect(no({ boards: 'NEVER' })).toMatch(/^INVALID_PARAMS .*'A' has no camera/);
    expect(() => planFilmExport(filmEditor().doc, parse())).toThrow(/no shots/);
  });

  it('burns the subtitles when the film does, and names its files by the title', () => {
    const { doc } = cut();
    expect(planFilmExport(doc, parse())).toMatchObject({
      subtitles: 'BURN',
      options: { subtitles: true },
      slug: 'der-kleine-bar',
    });
    doc.updateFilm({ burn_subtitles: false });
    expect(planFilmExport(doc, parse())).toMatchObject({ subtitles: 'FILES', options: { subtitles: false } });
    expect(planFilmExport(doc, parse({ subtitles: 'SOFT' })).options.subtitles).toBe(false);
  });
});

describe('the files beside a film', () => {
  it('writes subtitles from the first frame of the part', () => {
    const { doc } = cut();
    const add = (text: string, start: number, length: number, speaker = '') =>
      doc.addStrip({ type: 'SUBTITLE', text, frame_start: start, frame_length: length, speaker } as never);
    add('Second & <last>', 48, 24, 'Otto');
    add('First\nof two lines', 12, 12);
    const srt = writeSrt(filmCues(doc));
    expect(srt).toBe(
      '1\n00:00:00,500 --> 00:00:01,000\nFirst\nof two lines\n\n2\n00:00:02,000 --> 00:00:03,000\nSecond & <last>\n',
    );
    const vtt = writeVtt(filmCues(doc, { from: 36, frames: 24 }));
    expect(vtt).toBe('WEBVTT\n\n00:00:00.500 --> 00:00:01.000\n<v Otto>Second &amp; &lt;last&gt;\n');
    expect(filmCues(doc, { from: 0, frames: 12 })).toEqual([]);
  });

  it('lists the shots, safe for spreadsheets, and the credits', () => {
    const { doc } = harbourFilm();
    doc.updateFilm({ title: 'The Paper Boat', author: 'M. Lindqvist' });
    const e = cut();
    setShots(
      e.doc,
      getShots(e.doc).map((s, i) => ({ ...s, name: ['=1+1', 'a, "b"', 'C'][i] })),
    );
    const rows = filmShotList(e.doc).trimEnd().split('\n');
    expect(rows).toHaveLength(1 + filmTimeline(e.doc).shots.length);
    expect(rows[1]).toMatch(/^1,'=1\+1,.*,0,24,1,24,1,,CUT,/);
    expect(rows[2]).toContain('"a, ""b"""');
    expect(filmShotList(e.doc, { from: 72, frames: 24 }).trimEnd().split('\n')).toHaveLength(2);
    const text = filmCreditsText(doc);
    expect(text).toMatch(/^The Paper Boat\n/);
    expect(text).toContain('M. Lindqvist');
  });
});
