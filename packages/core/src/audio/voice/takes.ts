import type { SpeechCue, SpeechWord } from '../../doc/film-types';
import { speechCues } from '../../character/speech-text';
import { biquad, runBiquad } from '../dsp/filters';
import { limitPeaks } from '../dsp/limit';
import { dbToGain, measureLoudness } from '../loudness';
import { SOUND_RATE, soundSamples, type PcmSound } from '../pcm';
import { resampleSound } from '../resample';
import { alignLine, LONGEST_ALIGNED } from './align';
import { readLine } from './text';

/*
 * A recorded voice made ready for the film: where in the recording the line is said, the rumble under it
 * taken away, its loudness brought to that of the made voices, its ends faded, its words and mouth shapes
 * found. What a page shows of a take before it is kept and what an operator stores are the same.
 */

/** The longest recording a take is looked for in (seconds): the line itself has at most LONGEST_ALIGNED. */
export const LONGEST_RECORDING = 300;
/** Seconds heard before the first and after the last sound of the line. */
export const TAKE_ROOM = { before: 0.06, after: 0.16 } as const;
/** Seconds kept on both sides of what is heard, so that its ends can be set wider later. */
export const TAKE_SPARE = 0.6;
/** Highest peak of a take (−1.4 dB): the film's limiter has nothing to do for it. */
const CEILING = 0.85;
/** The most a recording is raised (dB): more would bring up the room and nothing else. */
const MOST_GAIN = 36;
/** Hertz under which nothing of a voice lies: a deep man's lowest tone has 75. */
const RUMBLE = 65;

const STEP = 0.01;
/** A stretch shorter than this, alone at an end, is a key or a chair (s). */
const CLICK_S = 0.09;
const ALONE_S = 0.25;
/** Pauses inside a line (s). */
const PAUSE_S = 0.3;

/** Where a recording holds a voice, and what it holds besides. */
export interface FoundVoice {
  /** Seconds of the first and the last sound of the line. */
  start: number;
  end: number;
  /** Loudness of the voice and of the room without it (dB below full scale, by hundredths of a second). */
  voice_db: number;
  room_db: number;
}

/** Decibels of every hundredth of a second, without what lies under a voice. */
function levels(x: Float32Array, rate: number): Float32Array {
  const y = x.slice();
  runBiquad(y, biquad('high', Math.min(20000, (110 * 48000) / rate)));
  const hop = STEP * rate;
  const steps = Math.max(1, Math.floor(y.length / hop));
  const out = new Float32Array(steps);
  for (let k = 0; k < steps; k++) {
    const from = Math.round(k * hop);
    const to = Math.min(y.length, Math.round((k + 1) * hop));
    let e = 0;
    for (let i = from; i < to; i++) e += y[i] * y[i];
    out[k] = 10 * Math.log10(e / Math.max(1, to - from) + 1e-12);
  }
  return out;
}

/** Finds the line in a recording: what is louder than the room, without the clicks at its ends; null: nobody speaks. */
export function findVoice(x: Float32Array, rate: number): FoundVoice | null {
  const db = levels(x, rate);
  const n = db.length;
  const sorted = [...db].sort((a, b) => a - b);
  // a word may be all there is in a long recording: the voice is as loud as its loudest tenth of a second
  const top = sorted[Math.max(0, n - 10)];
  // digital silence is no room: the quietest that sounds at all
  const room = Math.max(-90, sorted[Math.floor(0.1 * (n - 1))]);
  if (top < -62) return null;
  const about = { voice_db: top, room_db: room };
  if (top - room < 9) return top > -42 ? { start: 0, end: n * STEP, ...about } : null;
  const on = Math.max(room + Math.min(10, (top - room) * 0.5), top - 40);
  const parts: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    if (db[k] < on) continue;
    const last = parts[parts.length - 1];
    if (last && (k - last[1]) * STEP <= PAUSE_S / 3) last[1] = k + 1;
    else parts.push([k, k + 1]);
  }
  const click = ([a, b]: [number, number]) => (b - a) * STEP < CLICK_S;
  while (parts.length > 1 && click(parts[0]) && (parts[1][0] - parts[0][1]) * STEP > ALONE_S) parts.shift();
  while (
    parts.length > 1 &&
    click(parts[parts.length - 1]) &&
    (parts[parts.length - 1][0] - parts[parts.length - 2][1]) * STEP > ALONE_S
  )
    parts.pop();
  if (!parts.length || (parts.length === 1 && (parts[0][1] - parts[0][0]) * STEP < 0.05)) return null;
  let start = parts[0][0];
  let end = parts[parts.length - 1][1];
  // an f or an h at an end is hardly louder than the room
  const faint = room + Math.min(4, (top - room) * 0.25);
  for (let i = 0; i < 15 && start > 0 && db[start - 1] > faint; i++) start--;
  for (let i = 0; i < 25 && end < n && db[end] > faint; i++) end++;
  return { start: start * STEP, end: end * STEP, ...about };
}

/** How often a recording was cut off at full scale: three samples and more on one level at the top. */
export function countClipped(x: Float32Array): number {
  let count = 0;
  let run = 0;
  for (let i = 1; i < x.length; i++) {
    if (Math.abs(x[i]) > 0.97 && Math.abs(x[i] - x[i - 1]) < 1e-4) {
      if (++run === 2) count++;
    } else run = 0;
  }
  return count;
}

export interface ReadyTakeOptions {
  /** What is said in it. */
  text: string;
  /** Loudness of its loudest 0.4 s (LUFS); null: as it was recorded. */
  level: number | null;
  /** Take the rumble under the voice away (default true). */
  high_pass?: boolean;
  /** Seconds of the recording that are heard, instead of what is found. */
  from?: number;
  to?: number;
}

/** A recording as the film takes it. */
export interface ReadyTake {
  sound: PcmSound;
  /** Seconds of `sound` that are heard, and between which the words lie. */
  from: number;
  to: number;
  said: [number, number];
  /** Seconds of the recording at which `sound` begins. */
  cut: number;
  cues: SpeechCue[];
  words: SpeechWord[];
  /** How well the words fit (alignLine); null: they were spread by their letters. */
  fit: number | null;
  /** What was added to its level, and its loudest 0.4 s now (LUFS). */
  gain_db: number;
  loudness: number;
  /** Decibels between the voice and the room it was recorded in. */
  above_room: number;
  clipped: number;
}

/** A recording no take can be made from, in words. */
export class NoTakeError extends Error {}

function oneChannel(sound: PcmSound): Float32Array {
  const n = soundSamples(sound);
  const energy = sound.channels.map((c) => c.reduce((sum, v) => sum + v * v, 0));
  const most = Math.max(...energy);
  // a microphone on one side of a stereo file: the silent side does not halve it
  const used = sound.channels.filter((_, i) => energy[i] > most * 0.01);
  if (used.length === 1) return used[0].slice();
  const out = new Float32Array(n);
  for (const c of used) for (let i = 0; i < n; i++) out[i] += c[i] / used.length;
  return out;
}

/** Fades the ends of a sound in place: a cut in the middle of the room's noise would click. */
function fadeEnds(x: Float32Array, seconds: number): void {
  const n = Math.min(x.length >> 1, Math.round(seconds * SOUND_RATE));
  for (let i = 0; i < n; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / n);
    x[i] *= g;
    x[x.length - 1 - i] *= g;
  }
}

/** Words of a text that no English voice reads, spread over the time it is said in by their letters. */
function spreadWords(text: string, seconds: number): { cues: SpeechCue[]; words: SpeechWord[] } {
  const said = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const all = said.reduce((n, w) => n + w.length + 1, 0);
  let at = 0;
  const words = said.map((w) => {
    const start = (at / all) * seconds;
    at += w.length + 1;
    return { text: w, start, end: ((at - 1) / all) * seconds };
  });
  return { cues: said.length ? speechCues(text, seconds).cues : [], words };
}

/** Makes a take of a recording; throws a NoTakeError when nobody is heard in it. */
export function readyTake(recording: PcmSound, o: ReadyTakeOptions): ReadyTake {
  const seconds = soundSamples(recording) / recording.rate;
  if (!(seconds > 0)) throw new NoTakeError('The recording is empty.');
  if (seconds > LONGEST_RECORDING)
    throw new NoTakeError(
      `The recording lasts ${Math.round(seconds)} s; a line is looked for in at most ${LONGEST_RECORDING} s: cut it first.`,
    );
  const raw = oneChannel(recording);
  const clipped = countClipped(raw);
  const { channels } = resampleSound({ rate: recording.rate, channels: [raw] }, SOUND_RATE);
  const whole = channels[0];
  const found = findVoice(whole, SOUND_RATE);
  if (!found)
    throw new NoTakeError(
      'Nobody is heard in the recording: check that the right microphone is chosen, that it is not muted, and speak closer to it.',
    );
  const from = Math.max(0, Math.min(seconds, o.from ?? found.start - TAKE_ROOM.before));
  const to = Math.max(0, Math.min(seconds, o.to ?? found.end + TAKE_ROOM.after));
  if (to - from < 0.05) throw new NoTakeError('Nothing is left between the two ends.');
  if (to - from > LONGEST_ALIGNED)
    throw new NoTakeError(
      `What is said lasts ${Math.round(to - from)} s; a line has at most ${LONGEST_ALIGNED} s: record it in parts, or give \`from\` and \`to\`.`,
    );
  const cut = Math.max(0, from - TAKE_SPARE);
  const x = whole.slice(
    Math.round(cut * SOUND_RATE),
    Math.round(Math.min(seconds, to + TAKE_SPARE) * SOUND_RATE),
  );
  if (o.high_pass !== false) runBiquad(x, biquad('high', RUMBLE));
  else {
    // a microphone's constant voltage would click at every cut
    const mean = x.reduce((a, b) => a + b, 0) / x.length;
    for (let i = 0; i < x.length; i++) x[i] -= mean;
  }
  const [a, b] = [from - cut, to - cut];
  const heard = (): Float32Array => x.slice(Math.round(a * SOUND_RATE), Math.round(b * SOUND_RATE));
  const before = measureLoudness({ rate: SOUND_RATE, channels: [heard()] }).momentary;
  let gain = o.level === null || before <= -70 ? 0 : Math.min(MOST_GAIN, o.level - before);
  const raise = (db: number): void => {
    const g = dbToGain(db);
    for (let i = 0; i < x.length; i++) x[i] *= g;
  };
  raise(gain);
  limitPeaks([x], CEILING);
  let loudness = measureLoudness({ rate: SOUND_RATE, channels: [heard()] }).momentary;
  // what the peaks lost is given back once: a voice with hard peaks ends as loud as the others
  if (o.level !== null && gain < MOST_GAIN && o.level - loudness > 0.2) {
    const more = Math.min(4, o.level - loudness);
    raise(more);
    limitPeaks([x], CEILING);
    gain += more;
    loudness = measureLoudness({ rate: SOUND_RATE, channels: [heard()] }).momentary;
  }
  fadeEnds(x, 0.012);

  const english = readLine(o.text).words.length > 0;
  const line = english ? alignLine({ rate: SOUND_RATE, channels: [heard()] }, o.text) : null;
  const first = Math.max(a, found.start - cut);
  const last = Math.min(b, Math.max(first + 0.05, found.end - cut));
  const spread = line ? null : spreadWords(o.text, last - first);
  const shift = line ? a : first;
  const move = <T extends { time: number } | { start: number; end: number }>(v: T): T =>
    'time' in v
      ? { ...v, time: round3(v.time + shift) }
      : { ...v, start: round3(v.start + shift), end: round3(v.end + shift) };
  const words = (line ?? spread!).words.map(move);
  const said: [number, number] =
    line && line.fit >= 0.45 && words.length
      ? [Math.max(first, words[0].start), Math.min(last, Math.max(words[words.length - 1].end, first + 0.05))]
      : [first, last];
  return {
    sound: { rate: SOUND_RATE, channels: [x] },
    from: round3(a),
    to: round3(b),
    said: [round3(said[0]), round3(Math.max(said[0] + 0.01, said[1]))],
    cut,
    cues: (line ?? spread!).cues.map(move),
    words,
    fit: line ? line.fit : null,
    gain_db: gain,
    loudness,
    above_room: found.voice_db - found.room_db,
    clipped,
  };
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** What somebody at a microphone should know of a take, in words; empty: nothing. */
export function takeNotes(t: Pick<ReadyTake, 'clipped' | 'above_room' | 'gain_db' | 'fit'>): string[] {
  const out: string[] = [];
  if (t.clipped > 2)
    out.push(
      'It was too loud for the microphone and crackles: turn its level down, or step back, and record it again.',
    );
  if (t.above_room < 22)
    out.push('The room is loud next to the voice: speak closer to the microphone, or shut out what hums.');
  else if (t.gain_db > 24)
    out.push('It was recorded very quietly: turn the microphone’s level up, or speak closer to it.');
  if (t.fit !== null && t.fit < 0.45)
    out.push('The words fit the recording badly: is this the right line, and nothing else loud in it?');
  return out;
}

/** What a level meter says of a peak (0…1): the voice of a take lies between the two. */
export const METER_MARKS = { quiet: dbToGain(-30), loud: dbToGain(-3) } as const;
