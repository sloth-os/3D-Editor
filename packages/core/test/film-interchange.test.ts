import { beforeAll, describe, expect, it } from 'vitest';
import {
  createEditorState,
  createOperatorRegistry,
  cutList,
  droppedNumbers,
  filmTextKind,
  filmTimeline,
  getShots,
  readEdl,
  readOtio,
  readSmpte,
  SceneDoc,
  smpteTimecode,
  writeEdl,
  writeFcpxml,
  type OperatorContext,
} from '../src/index';
import { undoManager } from './film-script-fixture';

const reg = createOperatorRegistry();

function on(doc: SceneDoc) {
  const said: string[] = [];
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp',
    report: (_, m) => said.push(m),
  };
  const run = (id: string, p?: unknown) => reg.run<Record<string, unknown>>(ctx, id, p);
  const ok = (id: string, p?: unknown) => {
    const r = run(id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result!;
  };
  const text = (what: string, p: object = {}) => ok('film.export_text', { what, ...p }).text as string;
  return { doc, said, run, ok, text };
}

let whole: Uint8Array;
/** Four shots of 48, 72, 24 and 96 frames with a card of 24 before the third, and an end of 48. */
const film = () => on(SceneDoc.fromUpdate(whole));

beforeAll(() => {
  const f = on(SceneDoc.create({ empty: true }));
  f.ok('film.script_set', {
    text: 'INT. BARN - DAY\n\nANNA (9) opens the door. A BELL rings.\n\nANNA\nIs anybody here?\n\nINT. YARD - DAY\n\nNobody.\n',
  });
  f.ok('film.settings', { title: 'The Barn & the Bell', tail: 48 });
  let at = 1;
  for (const [name, frames] of [
    ['010', 48],
    ['020', 72],
    ['030', 24],
    ['040', 96],
  ] as const) {
    f.ok('desk.shot_add', { name, frame_start: at, frame_end: at + frames - 1 });
    at += frames;
  }
  f.ok('film.shot', { shot: ['010', '020'], scene: '1' });
  f.ok('film.shot', { shot: '030', gap: 24 });
  f.ok('film.transition', { shot: '020', type: 'DISSOLVE', length: 12 });
  f.ok('film.subtitles', {
    from: 'CUES',
    cues: [{ from: 1, to: 3, text: 'Is anybody here?', speaker: 'ANNA' }],
  });
  whole = f.doc.encodeState();
}, 60_000);

const shape = (doc: SceneDoc) =>
  filmTimeline(doc).shots.map((s) => [s.shot.name, s.gap, s.shot.frame_start, s.shot.frame_end]);

describe('timecode', () => {
  it('drops the numbers 0 and 1 of each minute but the tenth', () => {
    const fps = 30000 / 1001;
    expect(droppedNumbers(fps)).toBe(2);
    expect(droppedNumbers(30)).toBe(0);
    expect(droppedNumbers(60000 / 1001)).toBe(4);
    expect(smpteTimecode(1799, fps, true)).toBe('00:00:59;29');
    expect(smpteTimecode(1800, fps, true)).toBe('00:01:00;02');
    expect(smpteTimecode(17982, fps, true)).toBe('00:10:00;00');
    // an hour by the clock
    expect(smpteTimecode(107892, fps, true)).toBe('01:00:00;00');
    expect(smpteTimecode(107892, fps)).toBe('00:59:56:12');
  });

  it('reads back what it writes', () => {
    for (const fps of [24, 25, 30000 / 1001, 60000 / 1001])
      for (const drop of [false, true])
        for (const f of [0, 1, 1799, 1800, 1801, 3597, 3598, 17981, 17982, 107892, 250_001])
          expect(readSmpte(smpteTimecode(f, fps, drop), fps)).toBe(f);
    expect(readSmpte('00:00:01:24', 24)).toBeNull();
    expect(readSmpte('soon', 24)).toBeNull();
  });
});

describe('film.export_text', () => {
  it('writes the cut as events of the exported film', () => {
    const lines = film().text('EDL').split('\n');
    expect(lines.slice(0, 2)).toEqual(['TITLE: The Barn & the Bell', 'FCM: NON-DROP FRAME']);
    expect(lines).toContain('001  THEBARNT V     C        00:00:00:00 00:00:02:00 01:00:00:00 01:00:02:00');
    expect(lines).toContain('* FROM CLIP NAME: The Barn & the Bell.mp4');
    expect(lines).toContain('* BEGINS WITH: DISSOLVE 12');
    // 4 shots, the card, the end, and the sound of it all
    expect(lines.filter((l) => /^\d{3} /.test(l))).toHaveLength(7);
  });

  it('writes files of single shots with black between them', () => {
    const f = film();
    const edl = f.text('EDL', { media: 'SHOTS', file: 'takes/{shot}.mov' });
    expect(edl).toContain('* FROM CLIP NAME: takes/030.mov');
    expect(edl).toMatch(/ BL {7}V {5}C {8}00:00:00:00 00:00:01:00 01:00:05:00 01:00:06:00/);
    expect(f.said.join()).toMatch(/begin or end with a transition/);
  });

  it('writes tables, the script and subtitles', () => {
    const f = film();
    expect(f.text('SHOT_LIST')).toMatch(/\| 020 \| 1 \| 00:00:02:00 \| 3 \|/);
    expect(f.text('BREAKDOWN')).toMatch(/\| ANNA \|.*\n/);
    expect(f.text('BREAKDOWN_CSV').split('\n')[1]).toContain('INT. BARN - DAY');
    expect(f.text('SRT')).toContain('00:00:01,000 --> 00:00:03,000\nIs anybody here?');
    expect(f.text('VTT')).toContain('<v ANNA>');
    expect(f.text('FOUNTAIN')).toBe(f.doc.getScript());
    expect(f.ok('film.export_text', { what: 'SRT' }).name).toBe('The Barn & the Bell.srt');
  });

  it('writes FCPXML whose times lie on the frames of the rate', () => {
    const f = film();
    const x = f.text('FCPXML');
    expect(x).toContain('<project name="The Barn &amp; the Bell">');
    expect(x).toContain('frameDuration="1/24s"');
    const clips = [...x.matchAll(/<asset-clip [^>]*offset="(\d+)\/24s"[^>]*duration="(\d+)\/24s"/g)];
    let at = 24 * 3600;
    for (const [, offset, duration] of clips) {
      expect(Number(offset)).toBe(at);
      at += Number(duration);
    }
    expect(at - 24 * 3600).toBe(filmTimeline(f.doc).length);
    const ntsc = writeFcpxml({ ...cutList(f.doc), fps: 24000 / 1001 }, { width: 1920, height: 1080 });
    expect(ntsc).toContain('duration="48048/24000s"');
  });

  it('puts sounds on tracks where none lies over another', () => {
    const f = film();
    for (const frame of [0, 10, 60]) f.ok('sound.place', { generator: 'sfx.bird', frame });
    const { tracks } = JSON.parse(f.text('OTIO', { sounds: true })) as {
      tracks: { children: { name: string; kind: string; children: { name: string }[] }[] };
    };
    expect(tracks.children.slice(0, 2).map((t) => t.name)).toEqual(['Picture', 'Mix']);
    const clips = tracks.children.slice(2).flatMap((t) => t.children.filter((c) => c.name));
    expect(clips).toHaveLength(3);
  });

  it('says what is missing', () => {
    const f = film();
    expect(f.run('film.export_text', { what: 'EDL', drop_frame: true }).error).toMatch(/29\.97/);
    expect(f.run('film.export_text', { what: 'EDL', media: 'SHOTS', file: 'x.mov' }).error).toMatch(
      /\{shot\}/,
    );
    expect(f.run('film.export_text', { what: 'OTIO', start: 'noon' }).error).toMatch(/timecode/);
    const empty = on(SceneDoc.create({ empty: true }));
    expect(empty.run('film.export_text', { what: 'OTIO' }).error).toMatch(/no shots/);
    expect(empty.run('film.export_text', { what: 'FOUNTAIN' }).error).toMatch(/no script/);
  });
});

describe('film.import_text', () => {
  it('knows what a text is', () => {
    const f = film();
    expect(filmTextKind(f.text('OTIO'))).toBe('OTIO');
    expect(filmTextKind(f.text('EDL'))).toBe('EDL');
    expect(filmTextKind(f.text('SRT'))).toBe('SUBTITLES');
    expect(filmTextKind(f.text('VTT'))).toBe('SUBTITLES');
    expect(filmTextKind(f.text('FOUNTAIN'))).toBe('FOUNTAIN');
  });

  it.each(['OTIO', 'EDL'])('changes nothing when an unchanged %s comes back', (what) => {
    for (const media of ['FILM', 'SHOTS']) {
      const f = film();
      const before = shape(f.doc);
      const r = f.ok('film.import_text', { text: f.text(what, { media }) });
      expect(r).toMatchObject({ what, trimmed: [], split: [], reordered: false, pauses: 0, missing: [] });
      expect(shape(f.doc)).toEqual(before);
    }
  });

  it('takes over another order, shorter shots, a pause and a shot cut in two', () => {
    const f = film();
    const cut = JSON.parse(f.text('OTIO'));
    const undo = undoManager(f.doc);
    const [a, b, card, c, d, end] = cut.tracks.children[0].children;
    b.source_range.start_time.value += 6; // begins 6 frames later
    b.source_range.duration.value -= 10; // and ends 4 earlier
    const second = structuredClone(d);
    d.source_range.duration.value = 40;
    second.source_range.start_time.value += 50;
    second.source_range.duration.value = 46;
    cut.tracks.children[0].children = [c, a, d, card, second, b, end];
    const r = f.ok('film.import_text', { text: JSON.stringify(cut) });
    expect(shape(f.doc)).toEqual([
      ['030', 0, 121, 144],
      ['010', 0, 1, 48],
      ['040', 0, 145, 184],
      ['040 (2)', 24, 195, 240],
      ['020', 0, 55, 116],
    ]);
    expect(r).toMatchObject({ split: ['040 (2)'], reordered: true, missing: [] });
    // all of it is one step
    undo.undo();
    expect(shape(f.doc).map((s) => s[0])).toEqual(['010', '020', '030', '040']);
  });

  it('keeps shots a cut does not have, or removes them when asked', () => {
    const without = (doc: SceneDoc) => {
      const list = cutList(doc);
      return writeEdl({ ...list, pieces: list.pieces.filter((p) => p.name !== '020') });
    };
    const f = film();
    const r = f.ok('film.import_text', { text: without(f.doc) });
    expect(r.missing).toEqual(['020']);
    expect(getShots(f.doc).map((s) => s.name)).toEqual(['010', '020', '030', '040']);
    expect(f.said.join()).toMatch(/does not have 020/);
    const g = film();
    g.ok('film.import_text', { text: without(g.doc), remove_missing: true });
    expect(getShots(g.doc).map((s) => s.name)).toEqual(['010', '030', '040']);
  });

  it('finds shots by their place in the film when a program dropped every comment', () => {
    const f = film();
    const bare = f
      .text('EDL')
      .split('\n')
      .filter((l) => !l.startsWith('*'))
      .join('\n');
    const r = f.ok('film.import_text', { text: bare });
    expect(r).toMatchObject({ trimmed: [], reordered: false, missing: [], pauses: 0 });
  });

  it('refuses what is no cut of this film', () => {
    const f = film();
    expect(f.run('film.import_text', { text: '{"a": 1}' }).error).toMatch(/OpenTimelineIO/);
    expect(f.run('film.import_text', { text: '{', what: 'OTIO' }).error).toMatch(/JSON/);
    expect(f.run('film.import_text', { text: 'Hello', what: 'SUBTITLES' }).error).toMatch(/no subtitles/);
    expect(f.run('film.import_text', { text: 'Hello', what: 'EDL' }).error).toMatch(/no clip/i);
    const other = readOtio(f.text('OTIO'), 24);
    expect(other.pieces).toHaveLength(6);
    expect(readEdl('nothing', 24).pieces).toEqual([]);
  });

  it('reads scripts and subtitles', () => {
    const f = film();
    f.ok('film.import_text', { text: '1\n00:00:02,000 --> 00:00:04,000\nHello!\n' });
    expect(f.text('SRT')).toContain('Hello!');
    f.ok('film.import_text', { text: 'EXT. HILL - DAY\n\nWind.\n' });
    expect(f.doc.getScript()).toContain('HILL');
  });
});
