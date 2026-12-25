import { describe, expect, it } from 'vitest';
import {
  checkReport,
  describeFilm,
  filmChecks,
  filmLooks,
  filmTimeline,
  isAsBad,
  lookLine,
  readFilmTime,
  cuesInSeconds,
  readSubtitles,
  sheetPictureWidth,
  tellsLine,
  writeSrt,
  writeVtt,
  type FilmCue,
} from '../src';
import { harbourFilm } from './film-script-fixture';

/** The harbour's film with its shots. */
function cutFilm() {
  const e = harbourFilm();
  e.ok('film.shots_from_script', { cameras: 'NONE' });
  return e;
}

describe('the pictures of a film to look at', () => {
  const e = cutFilm();
  const { doc } = e;
  const film = filmTimeline(doc);
  const names = (pick: Parameters<typeof filmLooks>[1]) => filmLooks(doc, pick).looks.map((x) => x.name);

  it('are one of every shot, or those asked for, in the order of the film', () => {
    expect(names({})).toEqual(film.shots.map((s) => s.shot.name));
    const [first, second] = film.shots;
    expect(names({ shots: [second.shot.name, first.shot.id] })).toEqual([first.shot.name, second.shot.name]);
    expect(names({ shots: [first.shot.name], per_shot: 3 })).toEqual(Array(3).fill(first.shot.name));
    const scene = film.shots[film.shots.length - 1].film.scene;
    expect(new Set(filmLooks(doc, { scenes: [scene] }).looks.map((x) => x.scene))).toEqual(new Set([scene]));
    // the same frame once, whatever asks for it
    const at = filmLooks(doc, { frames: [5, 0, 5], shots: [first.shot.name] }).looks.map((x) => x.frame);
    expect(at).toEqual([...new Set(at)].sort((a, b) => a - b));
    expect(at).toEqual(expect.arrayContaining([0, 5]));
  });

  it('say whose mouth moves, with the words only where the description lacks them', () => {
    const x = {
      ...filmLooks(doc, {}).looks[0],
      shows: 'He nods. OTTO: “Well, then… come!”',
      over: ['The End'],
    };
    expect(lookLine({ ...x, says: ['OTTO: Well, then ... come!'] }, 3)).toMatch(
      / \[OTTO speaks\] \[over it: The End\]$/,
    );
    expect(lookLine({ ...x, says: ['MILA: No.'] }, 3)).toContain(' [MILA says: No.]');
    // another picture of the same shot tells only what is new
    const again = lookLine({ ...x, says: ['MILA: No.'] }, 4, true);
    expect(again).toMatch(/^4\. \S+, .*\) \[MILA says: No\.\] \[over it: The End\]$/);
    expect(again).not.toContain('He nods');
    expect(tellsLine('你好吗？', '你好')).toBe(false);
    expect(tellsLine('米拉：“你好！”', '你好')).toBe(true);
    expect(tellsLine('Anything', '…')).toBe(false);
  });

  it('go through a stretch in steps', () => {
    const range = { from: 10, to: 34, every: 8 };
    expect(filmLooks(doc, { range }).looks.map((x) => x.frame)).toEqual([10, 18, 26, 34]);
    const auto = filmLooks(doc, { range: { from: 0, to: 110 } }).looks;
    expect(auto).toHaveLength(12);
    expect([auto[0].frame, auto[11].frame]).toEqual([0, 110]);
  });

  it('say what there is not', () => {
    expect(filmLooks(doc, { shots: ['9-999'], scenes: ['77'], frames: [1e6] })).toEqual({
      looks: [],
      unknown: ['shot 9-999', 'scene 77', 'film frame 1000000'],
    });
  });

  it('tell what each is to show and who speaks at that moment', () => {
    const said = film.shots.find((s) => s.film.plan?.lines.length)!;
    const line = said.film.plan!.lines[0];
    e.ok('sound.speak_script', { scene: said.film.scene });
    const { looks } = filmLooks(doc, { shots: [said.shot.name], per_shot: 24 });
    const [x] = looks;
    expect(x.shows).toBe(said.film.plan!.text.replace(/\s+/g, ' ').trim());
    expect(x.who).toEqual(said.film.plan!.who);
    expect(x.seconds).toBeCloseTo(said.length / film.fps, 1);
    expect(looks.flatMap((l) => l.says).join(' ')).toContain(line.text.split(/\s+/)[0]);
    expect(lookLine(x, 1)).toMatch(new RegExp(`^1\\. ${said.shot.name}, `));
    expect(x.scene_frame).toBeGreaterThanOrEqual(said.shot.frame_start);
  });
});

describe('the pictures of a sheet', () => {
  it('are as wide as they can be for a sheet of a width', () => {
    for (const [columns, width] of [
      [1, 1568],
      [3, 1568],
      [4, 1568],
      [7, 900],
    ]) {
      const w = sheetPictureWidth(columns, width);
      const gap = Math.max(4, Math.round(w * 0.025));
      expect(columns * (w + gap) + gap).toBeLessThanOrEqual(width);
      expect(columns * (w + 2 + gap) + gap).toBeGreaterThan(width - 2 * columns);
      expect(w % 2).toBe(0);
    }
  });
});

describe('the film told as a table', () => {
  const { doc } = cutFilm();
  it('has a line for every shot: film frame, name, picture, what it shows, who says what', () => {
    const { text } = describeFilm(doc, { checks: false });
    for (const s of filmTimeline(doc).shots) {
      const line = text.split('\n').find((l) => l.includes(`  ${s.shot.name}  `))!;
      expect(line.trim().startsWith(`${s.start}  `), line).toBe(true);
      const words = s.film.plan?.text.split(/\s+/).slice(0, 3).join(' ');
      if (words) expect(line).toContain(words);
      // and every line once
      for (const l of s.film.plan?.lines ?? [])
        expect(line.split(l.text.split(/[.,!?]/)[0]).length, line).toBe(2);
    }
    // without detail it is short
    expect(describeFilm(doc, { checks: false, detail: false }).text.length).toBeLessThan(text.length);
  });
});

describe('a time of the film', () => {
  it('is read as people write it', () => {
    const at = (t: number | string) => readFilmTime(t, 24);
    expect([at(2), at('2'), at('0:02'), at('00:00:02:00'), at(' 2.5 ')]).toEqual([48, 48, 48, 48, 60]);
    expect(at('1:12')).toBe(72 * 24);
    expect(at('01:01:12:05')).toBe((3600 + 72) * 24 + 5);
    expect(readFilmTime('00:00:01:10', 23.976)).toBe(34);
    for (const bad of ['', 'x', '1:2:3:4:5', '-3', '1:', '1:x']) expect(at(bad), bad).toBeNull();
    expect(at(-1)).toBeNull();
  });
});

describe('the report of the check', () => {
  it('counts what is as bad as asked for, with names and times', () => {
    const e = cutFilm();
    const all = filmChecks(e.doc);
    const report = checkReport(e.doc, all);
    expect(report.errors + report.warnings + report.infos).toBe(all.length);
    const [first] = filmTimeline(e.doc).shots;
    expect(report.findings.find((f) => f.shot === first.shot.id)).toMatchObject({
      code: 'no_camera',
      shot_name: first.shot.name,
      timecode: '00:00:00:00',
    });
    expect(all.filter((f) => isAsBad(f, 'warning')).every((f) => f.severity !== 'info')).toBe(true);
    expect(checkReport(e.doc, []).text).toBe('Nothing is missing or wrong.');
  });
});

describe('readSubtitles', () => {
  const cues: FilmCue[] = [
    { from: 1000, to: 2500, text: 'Please.\nHelp me & him.', speaker: '' },
    { from: 3_723_004, to: 3_725_000, text: '<How>?', speaker: '' },
  ];
  it('gives back what is written as SubRip and WebVTT', () => {
    expect(readSubtitles(writeSrt([cues[0]]))).toEqual([cues[0]]);
    const spoken = cues.map((c) => ({ ...c, speaker: 'MIRA' }));
    expect(readSubtitles(writeVtt(spoken))).toEqual(spoken);
    expect(readSubtitles(writeSrt([cues[0]]).replace(/\n/g, '\r\n'))).toEqual([cues[0]]);
  });

  it('takes what others write: short times, styles, names, notes, and leaves out what it cannot read', () => {
    const text =
      '\uFEFFWEBVTT\n\nNOTE by hand\n\n01:02.5 --> 01:04.000 align:start\n<i>Quiet</i> {\\an8}now\n\n' +
      '2\n00:00:09,000 --> 00:00:08,000\nbackwards\n\n3\n00:00:05,1 --> 00:00:06,20\nOLD MAN: How?\n\n4\nno time\n';
    expect(readSubtitles(text)).toEqual([
      { from: 5100, to: 6200, text: 'How?', speaker: 'OLD MAN' },
      { from: 62500, to: 64000, text: 'Quiet now', speaker: '' },
    ]);
    expect(readSubtitles('nothing of the kind')).toEqual([]);
    // without an empty line between two of them, and with a class to a voice
    const close =
      '1\r\n0:00:01,5 --> 0:00:02,000 X1:10 Y1:20\r\n{\\an8}<i>Hush.</i>\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n' +
      '<font color="#fff">12</font>\r\n\r\nintro\r\n00:05.000 --> 00:06.000\r\n<v.loud Theo>Stop!&lrm;</v>\r\n';
    expect(readSubtitles(close)).toEqual([
      { from: 1500, to: 2000, text: 'Hush.', speaker: '' },
      { from: 3000, to: 4000, text: '12', speaker: '' },
      { from: 5000, to: 6000, text: 'Stop!', speaker: 'Theo' },
    ]);
    expect(cuesInSeconds(readSubtitles(close)).slice(1)).toEqual([
      { from: 3, to: 4, text: '12' },
      { from: 5, to: 6, text: 'Stop!', speaker: 'Theo' },
    ]);
  });
});
