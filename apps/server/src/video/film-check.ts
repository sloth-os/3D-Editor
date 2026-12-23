import { spawn } from 'node:child_process';
import { filmTimecode, type FilmExportPlan, type FilmFramePlan } from '@3d-editor/core';
import { filmCheckArgs } from './film-ffmpeg';

/*
 * A look at the finished file itself: it is decoded once and measured. What was planned and what came
 * out can differ, by a fault of an encoder, a camera inside a wall, a mix that never got its sounds; a
 * film maker, and even more an agent that cannot watch the film, learns of it here.
 */

/** What the finished file holds. */
export interface FilmCheck {
  frames: number;
  duration_s: number;
  video: string;
  audio: string | null;
  subtitles: string | null;
  /** Of the encoded sound: loudness (LUFS; null: silent) and true peak (dBTP). */
  loudness: number | null;
  peak: number | null;
  /** Stretches that are black though a shot shows, and that stand still though it plays. */
  black: FilmStretch[];
  still: FilmStretch[];
  /** What to look at, in words. Empty: nothing was found. */
  findings: string[];
}

/** Film frames, the last inclusive. */
export interface FilmStretch {
  from: number;
  to: number;
  shot: string | null;
}

/** What ffmpeg printed, read. */
export interface CheckOutput {
  frames: number;
  duration: number;
  video: string | null;
  audio: string | null;
  subtitles: string | null;
  loudness: number | null;
  peak: number | null;
  black: [number, number][];
  still: [number, number][];
}

export function parseCheck(text: string): CheckOutput {
  const frames = [...text.matchAll(/^frame=\s*(\d+)/gm)].pop();
  const clock = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
  const input = text.split(/^Output #0/m)[0];
  const stream = (kind: string) => {
    const m = new RegExp(`Stream #0:\\d+[^\\n]*?: ${kind}: ([^\\n]+)`).exec(input);
    return m ? m[1].replace(/\s*\(default\)\s*$/, '').trim() : null;
  };
  const summary = text.slice(text.lastIndexOf('Integrated loudness:'));
  const number = (re: RegExp) => {
    const m = re.exec(summary);
    return m && Number.isFinite(Number(m[1])) ? Number(m[1]) : null;
  };
  const loud = text.includes('Integrated loudness:') ? number(/I:\s+(-?[\d.]+|-inf) LUFS/) : null;
  const spans = (re: RegExp) =>
    [...text.matchAll(re)].map((m): [number, number] => [Number(m[1]), Number(m[2])]);
  // a stretch still going at the end has no end of its own
  const starts = [...text.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...text.matchAll(/freeze_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  return {
    frames: frames ? Number(frames[1]) : 0,
    duration: clock ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : 0,
    video: stream('Video'),
    audio: stream('Audio'),
    subtitles: stream('Subtitle'),
    // the meter's own floor: nothing was heard
    loudness: loud !== null && loud > -70 ? loud : null,
    peak: loud !== null ? number(/Peak:\s+(-?[\d.]+|-inf) dBFS/) : null,
    black: spans(/black_start:([\d.]+) black_end:([\d.]+)/g),
    still: starts.map((s, i) => [s, ends[i] ?? Infinity]),
  };
}

function run(path: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(path, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, signal });
    let text = '';
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (s: string) => {
      text += s;
      // -progress prints a block twice a second: only the last ones count
      if (text.length > 4_000_000) text = text.slice(0, 1_000_000) + text.slice(-2_000_000);
    });
    p.once('error', reject);
    p.once('close', (code) =>
      code === 0 ? resolve(text) : reject(new Error(`ffmpeg could not read the film (${code})`)),
    );
  });
}

export interface CheckWanted {
  plan: FilmExportPlan;
  /** What every frame of the file shows. */
  frames: readonly Pick<FilmFramePlan, 'key' | 'shots'>[];
  audio: boolean;
  subtitles: boolean;
  /** Loudness the mix was made for; null when it is silent. */
  target: number | null;
}

/** Compares what is in the file with what was to be in it. */
export function judgeFilm(got: CheckOutput, want: CheckWanted): FilmCheck {
  const { plan, frames } = want;
  const { fps } = plan;
  const findings: string[] = [];
  const at = (frame: number) => `${filmTimecode(plan.from + frame, fps)} (frame ${plan.from + frame})`;
  const stretches = (
    spans: readonly [number, number][],
    counts: (i: number) => boolean,
    seconds: number,
  ): FilmStretch[] => {
    const out: FilmStretch[] = [];
    for (const [a, b] of spans) {
      const end = Math.min(plan.frames, Number.isFinite(b) ? Math.round(b * fps) : plan.frames);
      // cut where another shot begins, so that every stretch names one
      let from = -1;
      for (let i = Math.max(0, Math.round(a * fps)); i <= end; i++) {
        const on = i < end && counts(i);
        const cut = on && from >= 0 && frames[i].shots[0]?.shot !== frames[from].shots[0]?.shot;
        if ((!on || cut) && from >= 0) {
          const shot = frames[from].shots[0]?.name ?? null;
          const last = out[out.length - 1];
          // a blink between two still stretches of a shot makes them no less still
          if (last && last.shot === shot && plan.from + from - last.to <= fps / 2)
            last.to = plan.from + i - 1;
          else if ((i - from) / fps >= seconds)
            out.push({ from: plan.from + from, to: plan.from + i - 1, shot });
          from = -1;
        }
        if (on && from < 0) from = i;
      }
    }
    return out;
  };
  const shows = (i: number) => !!frames[i]?.shots.length && !/\bfade 0(?:\.[0-3]\d*)?\b/.test(frames[i].key);
  const black = stretches(got.black, shows, 0.4);
  const still = stretches(
    got.still,
    (i) => shows(i) && frames[i].key !== frames[i - 1]?.key && frames[i].shots[0].source === 'SHOT',
    1.5,
  );
  if (got.frames !== plan.frames)
    findings.push(`the file has ${got.frames} frames instead of ${plan.frames}: export it again`);
  const seconds = plan.frames / fps;
  if (Math.abs(got.duration - seconds) > Math.max(0.05, 1.5 / fps))
    findings.push(`the file lasts ${got.duration.toFixed(2)} s instead of ${seconds.toFixed(2)} s`);
  if (want.audio && !got.audio) findings.push('the file has no sound track');
  if (want.subtitles && !got.subtitles) findings.push('the file has no subtitle track');
  if (want.audio && want.target !== null) {
    if (got.loudness === null) findings.push('the sound track is silent though the film has sounds');
    else if (plan.sampleFrom === 0 && got.loudness < want.target - 6)
      findings.push(
        `the film is quiet: ${got.loudness.toFixed(1)} LUFS, its mix aims at ${want.target}; raise what is to be heard (film.strip_update gain_db)`,
      );
    if (got.peak !== null && got.peak > 0)
      findings.push(`the encoded sound peaks at ${got.peak.toFixed(1)} dBTP: lower the mix's peak`);
  }
  const some = <T>(list: readonly T[], say: (v: T) => string) => {
    for (const v of list.slice(0, 8)) findings.push(say(v));
    if (list.length > 8) findings.push(`and ${list.length - 8} more such stretches`);
  };
  some(
    black,
    (s) =>
      `black from ${at(s.from - plan.from)} to ${at(s.to - plan.from)}${s.shot ? ` in shot '${s.shot}'` : ''}: is its camera inside something, or its light off?`,
  );
  some(
    still,
    (s) =>
      `nothing moves from ${at(s.from - plan.from)} to ${at(s.to - plan.from)}${s.shot ? ` in shot '${s.shot}'` : ''}`,
  );
  return {
    frames: got.frames,
    duration_s: got.duration,
    video: got.video ?? '',
    audio: got.audio,
    subtitles: got.subtitles,
    loudness: got.loudness,
    peak: got.peak,
    black,
    still,
    findings,
  };
}

/** Decodes the finished film and says what is wrong with it. */
export async function checkFilm(
  ffmpegPath: string,
  file: string,
  want: CheckWanted,
  signal?: AbortSignal,
): Promise<FilmCheck> {
  return judgeFilm(parseCheck(await run(ffmpegPath, filmCheckArgs(file, want.audio), signal)), want);
}
