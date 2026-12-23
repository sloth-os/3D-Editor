import type { Rng } from '../../generate/random';
import { loudestOf } from '../dsp/level';
import { Stage } from '../dsp/stage';
import type { Wave } from '../dsp/wave';
import { SOUND_RATE } from '../pcm';
import type { Score, ScoreNote } from './compose';
import { INSTRUMENTS } from './instruments';

/*
 * Plays a score: every note by its instrument, at its place on the stage, in one hall. Notes that are the
 * same but for their time are made two or three times and taken in turn, as no hand strikes twice alike.
 */

/** Loudness (LUFS) of a note with full force, before the piece is levelled. */
const FULL = -14;
/** Decibels between the softest and the strongest note. */
const DYNAMIC = 21;
/** Takes of the same note. */
const TAKES = 2;

interface Made {
  waves: Wave[];
  loud: number;
}

/** Puts the notes on the stage. */
export function perform(stage: Stage, score: Pick<Score, 'notes'>, rng: Rng): void {
  const near = new Stage(stage.seconds, stage.stereo, false);
  const far = new Stage(stage.seconds, stage.stereo, false);
  const made = new Map<string, Made>();
  const turn = new Map<string, number>();
  for (const n of score.notes) {
    const inst = INSTRUMENTS[n.part];
    const force = Math.round(n.force * 8) / 8 || 0.125;
    const held =
      inst.holds || n.part === 'SWELL' || n.part === 'PIANO' || n.part === 'GUITAR' || n.part === 'BASS';
    const long = held ? Math.round(n.seconds * 25) / 25 : 0;
    const same = `${n.part}|${n.pitch}|${force}|${long}|${n.way ?? ''}`;
    const take = (turn.get(same) ?? -1) + 1;
    turn.set(same, take);
    const key = `${same}|${take % TAKES}`;
    let m = made.get(key);
    if (!m) {
      const out = inst.make({
        pitch: n.pitch,
        seconds: Math.max(0.05, long),
        force,
        ...(n.way ? { way: n.way } : {}),
        rng: rng.fork(hashOf(key)),
      });
      const waves = Array.isArray(out) ? out : [out];
      const loud = Math.max(...waves.map((w) => loudestOf(w.data)));
      m = { waves, loud: loud < -120 ? 0 : loud };
      made.set(key, m);
    }
    // short notes measure softer than long ones of the same height: they need not be as loud as those
    const gain = 10 ** ((FULL - DYNAMIC * (1 - n.force) + inst.db - m.loud) / 20) * shortness(n, inst.holds);
    const waves = n.until !== undefined ? m.waves.map((w) => stopped(w, n.until! - n.at)) : m.waves;
    put(near, waves, n.at, gain * Math.sqrt(1 - inst.hall), inst.pan);
    put(far, waves, n.at, gain * Math.sqrt(inst.hall), inst.pan * 0.8);
  }
  near.room('room', 0.1, 1);
  far.room('hall', 0.6, 0.8);
  silenceTails(score, far);
  stage.left.add(near.left).add(far.left);
  if (stage.stereo) stage.right.add(near.right).add(far.right);
  stage.each((w) => w.high(35).peak(260, -2, 0.8).highShelf(4500, 2.5));
}

/** Held notes that are short are played with the same force, not blown up to the loudness of long ones. */
const shortness = (n: ScoreNote, holds: boolean): number =>
  holds
    ? Math.min(1, Math.sqrt((n.seconds + 0.1) / 0.45))
    : n.part === 'SPICCATO' || n.part === 'PIZZICATO'
      ? 0.8
      : 1;

function put(stage: Stage, waves: readonly Wave[], at: number, gain: number, pan: number): void {
  if (waves.length === 1) {
    stage.add(waves[0], at, gain, pan);
    return;
  }
  // a pair keeps its width and leans to its side
  const x = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4;
  stage.left.add(waves[0], at, gain * Math.cos(x) * Math.SQRT2);
  if (stage.stereo) stage.right.add(waves[1], at, gain * Math.sin(x) * Math.SQRT2);
  else stage.left.add(waves[1], at, gain * Math.sin(x) * Math.SQRT2);
}

/** A note that is damped at `seconds` from its start. */
function stopped(w: Wave, seconds: number): Wave {
  const from = Math.max(0, Math.round((seconds - 0.03) * SOUND_RATE));
  if (from >= w.length) return w;
  const c = w.copy();
  const fall = 0.12 * SOUND_RATE;
  for (let i = from; i < c.length; i++) c.data[i] *= Math.max(0, 1 - (i - from) / fall) ** 2;
  return c;
}

/** Where the music stops, the hall does not ring on for long either: what follows is meant to be heard. */
function silenceTails(score: Pick<Score, 'notes'>, far: Stage): void {
  const stops = [...new Set(score.notes.flatMap((n) => (n.until !== undefined ? [n.until] : [])))];
  for (const at of stops) {
    const next = score.notes.find((n) => n.at >= at - 0.01)?.at ?? Infinity;
    far.each((w) => {
      const from = Math.round((at + 0.25) * SOUND_RATE);
      const to = Math.min(w.length, Math.round(Math.max(at, next - 0.02) * SOUND_RATE));
      for (let i = from; i < to; i++) w.data[i] *= Math.exp(-(i - from) / (0.45 * SOUND_RATE));
    });
  }
}

const hashOf = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
