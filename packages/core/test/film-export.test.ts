import { describe, expect, it } from 'vitest';
import {
  FILM_SIZES,
  estimateFilmLayersBytes,
  filmLayerBytes,
  filmLayerFrames,
  filmCreditsText,
  filmCues,
  filmExportParamsSchema,
  filmExportSize,
  filmFramePlan,
  filmLayerShots,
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

describe('the layers of a film export', () => {
  /** The shots of `cut` seen by a camera, except those named. */
  function seen(...without: string[]): FilmEditor {
    const e = cut();
    const camera = e.doc.addObject({ type: 'CAMERA', name: 'Cam', data: e.doc.addCamera({}) });
    setShots(
      e.doc,
      getShots(e.doc).map((s) => ({ ...s, camera: without.includes(s.name) ? null : camera })),
    );
    return e;
  }
  /** The pictures an export with these parameters has. */
  function pictures({ doc }: FilmEditor, p: FilmExportInput = {}) {
    const plan = planFilmExport(doc, parse({ layers: ['LIGHT'], ...p }));
    const frames = Array.from({ length: plan.frames }, (_, i) =>
      filmFramePlan(doc, plan.from + i, plan.options),
    );
    return filmLayerShots(doc, plan, frames);
  }
  const ends = (shots: ReturnType<typeof pictures>) =>
    shots.map((s) => {
      const [a, b] = [s.frames[0], s.frames[s.frames.length - 1]];
      return [s.file, a.number, b.number, a.frame, b.frame, a.scene_frame];
    });

  it('number the frames of every shot from 1001 on, also in a part of it', () => {
    const e = seen();
    expect(ends(pictures(e))).toEqual([
      ['a', 1001, 1024, 0, 23, 1],
      ['b', 1001, 1048, 24, 71, 25],
      ['c', 1001, 1024, 72, 95, 73],
    ]);
    expect(ends(pictures(e, { range: { from: 60, to: 80 } }))).toEqual([
      ['b', 1037, 1048, 60, 71, 61],
      ['c', 1001, 1009, 72, 80, 73],
    ]);
  });

  it('count a transition as the shot is seen in it, from both sides', () => {
    const e = seen();
    e.ok('film.transition', { shot: 'B', type: 'DISSOLVE', length: 8 });
    e.ok('film.transition', { shot: 'C', type: 'DISSOLVE', length: 5 });
    const all = pictures(e);
    const { shots } = filmTimeline(e.doc);
    all.forEach((s, i) => {
      expect(s.frames[0].number).toBe(1001);
      expect(s.frames.map((f) => f.number)).toEqual(s.frames.map((_, k) => 1001 + k));
      expect(s.frames.length).toBeGreaterThan(shots[i].length);
    });
    // a part gives its frames the numbers they have in the whole
    const whole = new Map(all.flatMap((s) => s.frames.map((f) => [`${s.file} ${f.frame}`, f.number])));
    for (const range of [{ shots: ['B'] }, { from: shots[1].start - 2, to: shots[1].start + 1 }])
      for (const s of pictures(e, { range }))
        for (const f of s.frames) expect(f.number).toBe(whole.get(`${s.file} ${f.frame}`));
  });

  it('leave out what no camera sees, and give every shot files of its own', () => {
    const e = seen('B');
    setShots(
      e.doc,
      getShots(e.doc).map((s) => ({ ...s, name: { A: '2 / 080', B: 'B', C: '2-080' }[s.name]! })),
    );
    expect(pictures(e).map((s) => [s.file, s.name])).toEqual([
      ['2-080', '2 / 080'],
      ['2-080-2', '2-080'],
    ]);
    setShots(
      e.doc,
      getShots(e.doc).map((s) => ({ ...s, name: '桥' })),
    );
    expect(pictures(e).map((s) => s.file)).toEqual(['shot-1', 'shot-3']);
  });

  it('are refused where there are none, or more than an export draws', () => {
    const bare = cut();
    expect(() => planFilmExport(bare.doc, parse({ layers: ['DEPTH'] }))).toThrow(/No shot .* has a camera/);
    const e = seen();
    e.ok('film.shot', { shot: 'B', hold: 3000 });
    expect(() => planFilmExport(e.doc, parse({ layers: ['DEPTH'] }))).toThrow(/range\.shots/);
    const some = parse({ layers: ['DEPTH'], range: { shots: ['A'] } });
    expect(planFilmExport(e.doc, some).frames).toBe(24);
    expect(filmExportParamsSchema.safeParse({ layers: ['BEAUTY'] }).success).toBe(false);
  });

  it('say what memory they take, and what of the disk', () => {
    const { doc } = seen('B');
    const large = parse({ size: '1080p', layers: ['LIGHT', 'MATTES'] });
    const plan = planFilmExport(doc, large);
    // 48 of the 96 frames, about 6 MB each
    expect(filmLayerFrames(doc, plan.shots)).toBe(48);
    const bytes = filmLayerBytes(doc, plan, large.layers);
    expect(bytes / 48 / 1e6).toBeGreaterThan(5);
    expect(bytes / 48 / 1e6).toBeLessThan(8);
    expect(filmLayerBytes(doc, plan, [])).toBe(0);
    const size = { width: 640, height: 360, quality: 'standard' } as const;
    const light = estimateFilmLayersBytes(doc, { ...size, layers: ['LIGHT'] });
    expect(estimateFilmLayersBytes(doc, { ...size, layers: ['MATTES'] })).toBeGreaterThan(light);
    expect(estimateFilmLayersBytes(cut().doc, { ...size, layers: ['LIGHT'] })).toBe(0);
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
