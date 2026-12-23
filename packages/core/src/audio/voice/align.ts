import type { SpeechCue, SpeechWord } from '../../doc/film-types';
import { biquad, runBiquad } from '../dsp/filters';
import type { PcmSound } from '../pcm';
import { mouthCues, spokenWords } from './cues';
import { mannerOf } from './feelings';
import { PHONES } from './phones';
import { readLine } from './text';
import { timeLine, type Segment, type TimedLine } from './timing';

/*
 * Fits the words of a line to a recording of it. The line is timed as the built-in voice would say it;
 * then every sound of it takes the stretch of the recording that it fits best by its class: silent before
 * a burst, loud and low for a vowel, bright for an s. The best cut of the whole recording is found at once
 * (dynamic programming), so that one unclear sound does not lead the rest astray.
 */

/** Seconds of a step. */
const STEP = 0.01;
/** The longest recording that is fitted in one go (seconds). */
export const LONGEST_ALIGNED = 60;

export interface AlignedLine {
  cues: SpeechCue[];
  words: SpeechWord[];
  /** Seconds of the first and last sound of speech. */
  start: number;
  end: number;
  /** 0…1: how well the recording fits the words; below about 0.45 it says something else. */
  fit: number;
  /** Words that were read. */
  count: number;
}

interface Heard {
  /** Loudness above the room, 0 the room … 1 the loudest. */
  loud: Float32Array;
  /** Share of what lies above 3 kHz, 0…1. */
  bright: Float32Array;
  steps: number;
}

function hear(sound: PcmSound): Heard {
  const { rate } = sound;
  const n = sound.channels[0].length;
  const mono = new Float32Array(n);
  for (const c of sound.channels) for (let i = 0; i < n; i++) mono[i] += c[i] / sound.channels.length;
  // filters are made for 48 kHz: their corner moves with the rate
  const at = (hz: number) => Math.min(20000, (hz * 48000) / rate);
  const low = mono.slice();
  runBiquad(low, biquad('high', at(120)));
  const high = mono.slice();
  runBiquad(high, biquad('high', at(3200)));
  runBiquad(high, biquad('high', at(3200)));
  const hop = STEP * rate;
  const steps = Math.max(1, Math.floor(n / hop));
  const db = new Float32Array(steps);
  const bright = new Float32Array(steps);
  const window = Math.round(0.022 * rate);
  for (let k = 0; k < steps; k++) {
    const from = Math.max(0, Math.round((k + 0.5) * hop - window / 2));
    const to = Math.min(n, from + window);
    let a = 1e-12;
    let b = 0;
    for (let i = from; i < to; i++) {
      a += low[i] * low[i];
      b += high[i] * high[i];
    }
    db[k] = 10 * Math.log10(a / window);
    // an s has nearly everything up there, a vowel a thousandth
    bright[k] = Math.max(0, Math.min(1, 1 + Math.log10((b + 1e-13) / a) / 1.8));
  }
  const sorted = [...db].sort((x, y) => x - y);
  const top = sorted[Math.floor(0.97 * (steps - 1))];
  // the room: the quietest twentieth, and never more than 45 dB below the voice
  const room = Math.max(top - 45, Math.min(top - 18, sorted[Math.floor(0.05 * (steps - 1))]));
  const loud = db.map((v) => Math.max(0, Math.min(1.1, (v - room) / (top - room))));
  return { loud, bright, steps };
}

/** Kinds of sound that can be told apart by loudness and brightness: what each is like. */
const CLASSES = {
  SILENCE: { loud: 0.08, bright: 0.45, sure: 0.5, spread: 0.24 },
  VOWEL: { loud: 0.9, bright: 0.18, sure: 0.8, spread: 0.2 },
  WEAK: { loud: 0.74, bright: 0.2, sure: 0.8, spread: 0.24 },
  SMOOTH: { loud: 0.74, bright: 0.12, sure: 0.8, spread: 0.24 },
  NASAL: { loud: 0.66, bright: 0.05, sure: 0.8, spread: 0.24 },
  HISS: { loud: 0.62, bright: 0.95, sure: 1.7, spread: 0.26 },
  SOFT_HISS: { loud: 0.42, bright: 0.62, sure: 0.9, spread: 0.3 },
  CLOSED: { loud: 0.22, bright: 0.4, sure: 0.8, spread: 0.25 },
} as const;
type Class = keyof typeof CLASSES;

function classOf(s: Segment): Class {
  if (!s.phone) return 'SILENCE';
  const p = PHONES[s.phone];
  if (p.type === 'VOWEL') return s.stress ? 'VOWEL' : 'WEAK';
  switch (p.kind) {
    case 'SMOOTH':
    case 'TAP':
      return 'SMOOTH';
    case 'NASAL':
      return 'NASAL';
    case 'FRICATIVE':
      return ['S', 'SH', 'Z', 'ZH'].includes(s.phone) ? 'HISS' : 'SOFT_HISS';
    case 'AFFRICATE':
      return 'HISS';
    case 'BREATH':
      return 'SOFT_HISS';
    case 'STOP':
      return 'CLOSED';
  }
}

export function alignLine(sound: PcmSound, text: string): AlignedLine | null {
  const said = readLine(text);
  if (!said.words.length) return null;
  const { loud, bright, steps } = hear(sound);
  const line = timeLine(said, 160, mannerOf('NEUTRAL', 0));
  // between words there may be a pause the text does not show
  const parts: { segment: Segment | null; kind: Class; long: number; may: boolean }[] = [];
  line.segments.forEach((s, i) => {
    const before = line.segments[i - 1];
    if (s.phone && before?.phone && before.word !== s.word)
      parts.push({ segment: null, kind: 'SILENCE', long: 0.12, may: true });
    // every silence may be missing: before the first word, and where a comma is read over
    parts.push({ segment: s, kind: classOf(s), long: s.seconds, may: !s.phone });
  });
  // how fast it is spoken: the time in which there is sound against the time the line takes
  let sounding = 0;
  for (let k = 0; k < steps; k++) if (loud[k] > 0.3) sounding += STEP;
  let speaking = 0;
  for (const s of line.segments) if (s.phone) speaking += s.seconds;
  const pace = Math.max(0.35, Math.min(3, sounding / speaking || 1));

  // what each class costs up to every step
  const costs = {} as Record<Class, Float64Array>;
  for (const [name, c] of Object.entries(CLASSES) as [Class, (typeof CLASSES)[Class]][]) {
    const sum = new Float64Array(steps + 1);
    for (let k = 0; k < steps; k++) {
      // a silence cannot be loud, a vowel may be a little louder or softer
      const l = Math.abs(loud[k] - c.loud) / c.spread;
      const b = (Math.abs(bright[k] - c.bright) / 0.3) * Math.min(1, loud[k] / 0.25);
      sum[k + 1] = sum[k] + Math.min(4, l * 0.8) + Math.min(3, b * c.sure);
    }
    costs[name] = sum;
  }

  // the cheapest way to have the first j parts end at step t
  let best = new Float64Array(steps + 1).fill(Infinity);
  best[0] = 0;
  const from: Int32Array[] = [];
  for (const p of parts) {
    const next = new Float64Array(steps + 1).fill(Infinity);
    const back = new Int32Array(steps + 1).fill(-1);
    const sum = costs[p.kind];
    const silent = p.kind === 'SILENCE';
    const usual = Math.max(1, (p.long * (silent ? 1 : pace)) / STEP);
    const least = silent ? 3 : Math.max(2, Math.floor(usual * 0.35));
    const most = silent ? steps : Math.ceil(usual * 3.2) + 6;
    const wide = silent ? 1.4 : p.kind === 'VOWEL' || p.kind === 'WEAK' ? 0.42 : 0.3;
    for (let t = 0; t <= steps; t++) {
      if (p.may && best[t] < Infinity) {
        next[t] = best[t] + 0.8;
        back[t] = t;
      }
      for (let d = least; d <= most && d <= t; d++) {
        const start = best[t - d];
        if (start === Infinity) continue;
        const off = Math.log(d / usual) / wide;
        const cost = start + sum[t] - sum[t - d] + (silent ? 0.3 * Math.abs(off) : 1.6 * off * off);
        if (cost < next[t]) {
          next[t] = cost;
          back[t] = t - d;
        }
      }
    }
    from.push(back);
    best = next;
  }
  // what lies after the last word is silence too: the last part may end anywhere before a quiet rest
  if (best[steps] === Infinity) return null;
  const ends: number[] = [];
  let t = steps;
  for (let j = parts.length - 1; j >= 0; j--) {
    ends[j] = t;
    t = from[j][t];
  }

  const segments: Segment[] = [];
  parts.forEach((p, j) => {
    const a = (j ? ends[j - 1] : 0) * STEP;
    const b = ends[j] * STEP;
    if (b <= a) return;
    if (p.segment?.phone)
      segments.push({
        ...p.segment,
        start: a,
        seconds: b - a,
        open: p.segment.seconds ? (p.segment.open / p.segment.seconds) * (b - a) : 0,
      });
    else segments.push({ phone: null, start: a, seconds: b - a, open: 0, stress: 0, word: -1, weight: 0 });
  });
  const spoken = segments.filter((s) => s.phone);
  const fitted: TimedLine = { seconds: steps * STEP, segments, phrases: [] };
  return {
    cues: mouthCues(fitted),
    words: spokenWords(fitted, said),
    start: spoken[0].start,
    end: spoken[spoken.length - 1].start + spoken[spoken.length - 1].seconds,
    fit: Math.round(100 * Math.exp(-Math.max(0, best[steps] / steps - 0.6) / 1.6)) / 100,
    count: said.words.length,
  };
}
