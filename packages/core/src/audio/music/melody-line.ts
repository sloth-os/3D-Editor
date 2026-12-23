import type { Rng } from '../../generate/random';
import type { ScoreBar } from './compose';
import { MOOD_DATA, type MoodName } from './moods';
import { chordOf, pitchClass, pitchOfStep, scaleOver, SCALES, type Chord } from './theory';

/*
 * The melody of a piece: a motif of two bars that is stated, answered, moved, turned round and brought
 * home, always in the shape of the chords under it.
 */

/** Two bars of a tune: how its notes go up and down, and their rhythm in bars of three and of four beats. */
export interface Motif {
  /** Scale steps over the first note. */
  steps: number[];
  /** Step of the scale it begins on. */
  first: number;
  /** Beats at which the notes begin, over two bars. */
  rhythm: { 3: readonly number[]; 4: readonly number[] };
}

const RHYTHMS: Readonly<
  Record<number, { 3: readonly (readonly number[])[]; 4: readonly (readonly number[])[] }>
> = {
  5: {
    4: [
      [0, 2, 3, 4, 6],
      [0, 1.5, 2, 4, 6],
      [0, 1, 2, 4, 5],
    ],
    3: [
      [0, 1, 2, 3, 4],
      [0, 2, 2.5, 3, 4],
      [0, 1.5, 2, 3, 4],
    ],
  },
  6: {
    4: [
      [0, 1.5, 2, 3, 4, 6],
      [0, 1, 2, 3, 4, 6],
      [0, 2, 2.5, 3, 4, 6],
    ],
    3: [
      [0, 1.5, 2, 2.5, 3, 4],
      [0, 1, 2, 2.5, 3, 4],
      [0, 0.5, 1, 2, 3, 4],
    ],
  },
  7: {
    4: [
      [0, 1, 1.5, 2, 3, 4, 6],
      [0, 0.5, 1, 2, 3, 4, 6],
      [0, 1.5, 2, 2.5, 3, 4, 5],
    ],
    3: [
      [0, 0.5, 1, 1.5, 2, 3, 4],
      [0, 1, 1.5, 2, 2.5, 3, 4],
      [0, 0.5, 1, 2, 2.5, 3, 4],
    ],
  },
};

/** Invents a motif: the best of many by what makes a tune easy to keep. */
export function makeMotif(rng: Rng): Motif {
  const count = rng.int(5, 7);
  const which = rng.int(0, 2);
  const rhythm = { 3: RHYTHMS[count][3][which], 4: RHYTHMS[count][4][which] };
  let best: Motif | null = null;
  let most = -Infinity;
  for (let t = 0; t < 60; t++) {
    const first = rng.pick([0, 2, 4, 4]);
    const steps = [0];
    while (steps.length < count) {
      const move = rng.pick([1, 1, -1, -1, 2, -2, 1, -1, 3, 4, 5, -3, 0]);
      steps.push(steps[steps.length - 1] + move);
    }
    const moves = steps.slice(1).map((s, i) => s - steps[i]);
    const top = Math.max(...steps);
    const low = Math.min(...steps);
    let score = rng.next() * 1.5;
    const leaps = moves.filter((m) => Math.abs(m) > 2);
    // one leap gives a tune its face; the melody then turns back by step
    score += leaps.length === 1 ? 3 : leaps.length === 0 ? 0 : -3 * leaps.length;
    moves.forEach((m, i) => {
      if (Math.abs(m) > 2 && moves[i + 1] !== undefined)
        score += Math.sign(moves[i + 1]) === -Math.sign(m) && Math.abs(moves[i + 1]) <= 2 ? 1.5 : -2;
    });
    score += steps.filter((s) => s === top).length === 1 ? 1.5 : -1;
    score -= Math.abs(top - low - 5) * 0.8;
    score -= moves.filter((m) => m === 0).length * 1.2;
    // where it ends it can rest: on the first, third or fifth step
    score += [0, 2, 4].includes((((first + steps[count - 1]) % 7) + 7) % 7) ? 1.5 : 0;
    const turns = moves.slice(1).filter((m, i) => Math.sign(m) !== Math.sign(moves[i])).length;
    score -= Math.abs(turns - 2) * 0.8;
    if (score > most) {
      most = score;
      best = { steps, first, rhythm };
    }
  }
  return best!;
}

export interface SungNote {
  at: number;
  seconds: number;
  pitch: number;
  weight: number;
  /** Index of its bar. */
  bar: number;
  /** Whether it stands on a strong beat (where it is a tone of the chord). */
  strong: boolean;
}

interface Planned {
  /** Beats from the phrase's start. */
  beat: number;
  step: number;
}

/** The melody over all bars. */
export function melodyOf(
  bars: readonly ScoreBar[],
  sections: readonly { tonic: number; energy: number }[],
  motif: Motif,
  rng: Rng,
  density: number,
): SungNote[] {
  const out: SungNote[] = [];
  let near: number | null = null;
  bars.forEach((first, index) => {
    if (first.place) return;
    const phrase = bars.slice(index, index + first.count);
    const mood = MOOD_DATA[first.mood as MoodName];
    const { tonic: key, energy } = sections[first.section];
    // very soft music leaves room: a few notes, then air
    const local = rng.fork(index + 1);
    const starts: number[] = [0];
    for (const b of phrase) starts.push(starts[starts.length - 1] + b.beats);
    const total = starts[phrase.length];
    const after = bars[index + first.count];
    if (energy < 0.3 && first.phrase % 3 === 2 && after) return;
    const goesHome = first.phrase % 2 === 1 || !after;
    const plan = planPhrase(motif, mood.beats, phrase, starts, first.phrase, goesHome, local);
    const thinned = thin(plan, clampShare(mood.busy + (density - 0.5) * 0.6), mood.beats, energy, local);

    // the octave that lies best: near the mood's register, and near where the melody was
    const lowest = Math.min(...thinned.map((n) => n.step));
    const highest = Math.max(...thinned.map((n) => n.step));
    let tonic = 60 + pitchClass(key);
    const middle = () => tonic + ((lowest + highest) / 2) * (12 / 7);
    const want = near !== null ? (near + mood.low + 7) / 2 : mood.low + 7;
    while (middle() < want - 6) tonic += 12;
    while (middle() > want + 6) tonic -= 12;

    const barAt = (beat: number): number => {
      let k = 0;
      while (k < phrase.length - 1 && beat >= starts[k + 1] - 1e-6) k++;
      return k;
    };
    const chords = phrase.map((b) => chordOf(b.chord));
    const pitches: { n: Planned; pitch: number; strong: boolean; bar: number }[] = [];
    thinned.forEach((n, i) => {
      const k = barAt(n.beat);
      const chord = chords[k];
      const scale = scaleOver(SCALES[mood.scale], chord);
      const inBar = n.beat - starts[k];
      const long = (thinned[i + 1]?.beat ?? total) - n.beat;
      const strong = inBar === 0 || (phrase[k].beats === 4 && inBar === 2) || long >= 1.5;
      const wish = pitchOfStep(tonic, scale, n.step);
      const last = pitches[pitches.length - 1];
      const rises = i ? Math.sign(n.step - thinned[i - 1].step) : 0;
      let pitch = wish;
      if (strong)
        pitch = chordTone(tonic, chord, wish, rises, last?.pitch ?? null, n.step === thinned[i - 1]?.step);
      pitches.push({ n, pitch, strong, bar: k });
    });
    // light notes lead somewhere by step, or belong to the chord
    pitches.forEach((p, i) => {
      if (p.strong) return;
      const chord = chords[p.bar];
      if (chord.tones.includes(pitchClass(p.pitch - tonic))) return;
      const a = pitches[i - 1]?.pitch;
      const b = pitches[i + 1]?.pitch;
      const joined = (q: number | undefined) =>
        q !== undefined && Math.abs(q - p.pitch) <= 2 && q !== p.pitch;
      if (joined(b) && (joined(a) || a === undefined || Math.abs(a - p.pitch) <= 5)) return;
      p.pitch = chordTone(tonic, chord, p.pitch, 0, a ?? null, false);
    });
    // the last note of a phrase that comes home is the tonic's, or the third's while the music goes on
    pitches.forEach((p, i) => {
      const from = p.n.beat;
      const to = pitches[i + 1]?.n.beat ?? total;
      const b = phrase[p.bar];
      const time = (beat: number): number => {
        const k = barAt(Math.min(beat, total - 1e-6));
        const bar = phrase[k];
        const x = beat - starts[k];
        const f = Math.min(bar.beats - 1, Math.floor(x));
        return bar.at + bar.grid[f] + (x - f) * (bar.grid[f + 1] - bar.grid[f]);
      };
      const at = time(from);
      const ends = i === pitches.length - 1;
      // a singer breathes before the next phrase
      const seconds = (time(to) - at) * (ends ? 0.86 : 0.98);
      const x = from / total;
      const arch = 0.86 + 0.2 * Math.sin(Math.PI * Math.min(1, x * 1.15));
      out.push({
        at,
        seconds,
        pitch: p.pitch,
        weight: arch * (p.strong ? 1 : 0.86) * (b.hit && from === starts[p.bar] ? 1.15 : 1),
        bar: index + p.bar,
        strong: p.strong,
      });
    });
    near = pitches.length ? pitches[pitches.length - 1].pitch : near;
  });
  return out;
}

const clampShare = (v: number): number => Math.max(0, Math.min(1, v));

/** The tone of the chord a strong note takes: the nearest, rather on the way the tune is going. */
function chordTone(
  tonic: number,
  chord: Chord,
  wish: number,
  way: number,
  last: number | null,
  same: boolean,
): number {
  let best = wish;
  let least = Infinity;
  for (let p = wish - 6; p <= wish + 6; p++) {
    const tone = pitchClass(p - tonic);
    if (!chord.tones.includes(tone)) continue;
    let cost = Math.abs(p - wish);
    if (last !== null) {
      if (!same && p === last) cost += 2.2;
      if (way && Math.sign(p - last) === -way) cost += 1.5;
      if (Math.abs(p - last) > 9) cost += 3;
    }
    // sevenths and ninths are colours, not places to rest
    if (chord.tones.indexOf(tone) > 2) cost += 0.8;
    if (cost < least) {
      least = cost;
      best = p;
    }
  }
  return best;
}

/** The notes of a phrase in scale steps: the motif, then what answers it. */
function planPhrase(
  motif: Motif,
  beats: 3 | 4,
  phrase: readonly ScoreBar[],
  starts: readonly number[],
  number: number,
  home: boolean,
  rng: Rng,
): Planned[] {
  const rhythm = motif.rhythm[beats];
  const total = starts[phrase.length];
  const out: Planned[] = [];
  const turned = number % 4 === 2;
  /** The motif's step i, in this phrase's own way: moved up a third and turned round in the contrasting one. */
  const step = (i: number): number =>
    motif.first +
    (turned
      ? 2 - motif.steps[Math.min(i, motif.steps.length - 1)]
      : motif.steps[Math.min(i, motif.steps.length - 1)]);
  rhythm.forEach((beat, i) => {
    // a bar that is shorter or longer than the motif's own: what does not fit is left out
    const bar = Math.floor(beat / beats);
    const inBar = beat - bar * beats;
    if (bar < phrase.length && inBar < phrase[bar].beats)
      out.push({ beat: starts[bar] + inBar, step: step(i) });
  });
  if (phrase.length === 1) return out.slice(0, Math.max(1, Math.ceil(out.length / 2)));
  if (phrase.length > 2) {
    // the answer: the first bar's rhythm again, a step higher or lower, on its way to the last note
    const firstBar = rhythm.filter((b) => b < beats);
    const shift = home ? -1 : rng.pick([1, 1, -1]);
    if (phrase.length > 3)
      firstBar.forEach((beat, i) => {
        if (beat < phrase[2].beats) out.push({ beat: starts[2] + beat, step: step(i) + shift });
      });
  }
  const end = starts[phrase.length - 1];
  const kept =
    phrase.length > 2 ? out.filter((n) => n.beat < end) : out.filter((n) => n.beat < end || n.beat === end);
  const from = kept[kept.length - 1]?.step ?? motif.first;
  // home: down to the tonic; open: to the second or the fifth step, where one waits
  const goal = home ? nearestStep(0, from) : nearestStep(rng.pick([1, 4]), from);
  if (phrase.length > 2) {
    if (phrase[phrase.length - 1].beats >= 3 && Math.abs(goal - from) > 1) {
      kept.push({ beat: end, step: goal + Math.sign(from - goal) });
      kept.push({ beat: end + (home ? 1 : 2), step: goal });
    } else kept.push({ beat: end, step: goal });
  } else if (kept.length && kept[kept.length - 1].beat === end) kept[kept.length - 1].step = goal;
  return kept.filter((n) => n.beat < total);
}

/** The step with this name (0…6) nearest to `from`. */
function nearestStep(name: number, from: number): number {
  return name + 7 * Math.round((from - name) / 7);
}

/** Fewer notes in calm music, runs between them in busy music. */
function thin(plan: readonly Planned[], busy: number, beats: number, energy: number, rng: Rng): Planned[] {
  let out = [...plan];
  if (energy < 0.14) {
    // hardly there: the beginning of the motif and nothing more
    return out.slice(0, 3).filter((n, i) => i === 0 || n.beat % 1 === 0);
  }
  if (busy < 0.3)
    out = out.filter(
      (n, i) => i === 0 || n.beat % beats === 0 || (beats === 4 && n.beat % 2 === 0) || i === out.length - 1,
    );
  if (busy > 0.55) {
    const more: Planned[] = [];
    out.forEach((n, i) => {
      more.push(n);
      const next = out[i + 1];
      if (!next || next.beat - n.beat < 1 || !rng.chance((busy - 0.45) * 1.1)) return;
      const gap = next.beat - n.beat;
      const between =
        next.step === n.step
          ? n.step + 1
          : n.step + Math.trunc((next.step - n.step) / 2 || Math.sign(next.step - n.step) * -1);
      more.push({ beat: n.beat + gap - 0.5, step: between });
    });
    out = more;
  }
  return out;
}
