import { Rng } from '../../generate/random';
import { INSTRUMENTS, type InstrumentName } from './instruments';
import { makeMotif, melodyOf, type Motif } from './melody-line';
import type { Way } from './voices-of';
import { MOOD_DATA, type BassPattern, type DrumPattern, type Layer, type Mood, type MoodName } from './moods';
import {
  chordOf,
  chordToneNear,
  NOTE_NAMES,
  pitchClass,
  pitchOfStep,
  scaleOver,
  SCALES,
  voiced,
  type Chord,
  type KeyName,
} from './theory';

/*
 * A piece of film music as a list of notes. First the time is laid out: accents, changes of mood and the
 * last chord fall exactly where the picture wants them, and between them whole beats are fitted at nearly
 * the mood's own pace. Then phrases of about four bars get their chords, a motif is carried through them,
 * and layers of instruments join and leave as the music grows and falls.
 */

export type SectionMood = MoodName | 'SILENCE';

export interface ScoreSection {
  /** Seconds from the start of the piece. */
  at: number;
  mood: SectionMood;
  /** How strongly it plays, 0…1; left out: as the mood does. */
  energy?: number;
  /** Who has the melody all through it. */
  lead?: InstrumentName;
  key?: KeyName;
}

export const PLAYERS = ['MOOD', 'PIANO', 'MUSIC_BOX', 'STRINGS', 'SMALL', 'FULL'] as const;
export const SCORE_ENDINGS = ['RESOLVE', 'OPEN', 'CUT'] as const;

export interface ScoreOptions {
  seconds: number;
  mood: SectionMood;
  /** 0…1; −1: the mood's own. */
  energy: number;
  /** Beats a minute; 0: the mood's own. */
  tempo: number;
  key: KeyName | 'AUTO';
  /** How much is going on, 0…1 (0.5 as the mood has it). */
  density: number;
  players: (typeof PLAYERS)[number];
  lead: InstrumentName | 'MOOD';
  /** The number of its motif: pieces with the same one belong together. */
  theme: number;
  /** Seconds at which an accent falls. */
  hits: readonly number[];
  sections: readonly ScoreSection[];
  ending: (typeof SCORE_ENDINGS)[number];
}

export interface ScoreNote {
  at: number;
  seconds: number;
  /** MIDI pitch. */
  pitch: number;
  /** 0…1. */
  force: number;
  part: InstrumentName;
  role: 'MELODY' | 'COUNTER' | 'CHORDS' | 'BASS' | 'DRUMS' | 'ACCENT';
  way?: Way;
  /** Everything of it is over at this time (the music stops). */
  until?: number;
}

export interface ScoreBar {
  at: number;
  seconds: number;
  beats: number;
  /** Seconds of each beat from the bar's start, and the bar's end. */
  grid: number[];
  mood: SectionMood;
  section: number;
  chord: string;
  energy: number;
  /** An accent falls on its first beat. */
  hit: boolean;
  /** Bar of its phrase, bars the phrase has, and the phrase's number in its section. */
  place: number;
  phrase: number;
  count: number;
}

export interface Score {
  seconds: number;
  key: KeyName;
  tempo: number;
  motif: Motif;
  bars: ScoreBar[];
  notes: ScoreNote[];
  /** Seconds of the accents, and of the last chord. */
  hits: number[];
  rest: number | null;
}

interface Section {
  from: number;
  to: number;
  mood: SectionMood;
  energy: number;
  lead: InstrumentName | null;
  tonic: number;
}

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

/** Four phrases are one wave: it begins with few, grows, goes elsewhere at its height, and comes to rest. */
const WAVE = [-0.17, -0.02, 0.1, -0.03] as const;

/** Bars of up to four that a stretch of `n` bars is spoken in. */
function phrasesOf(n: number): number[] {
  const out: number[] = [];
  let left = n;
  while (left > 0) {
    // no phrase of a single bar when it can be helped
    const take = left === 5 ? 3 : left > 4 ? 4 : left;
    out.push(take);
    left -= take;
  }
  return out;
}

/** The chords of a phrase shorter than its progression. */
const shortened = (chords: readonly string[], n: number): string[] =>
  (n >= 4
    ? chords
    : n === 3
      ? [chords[0], chords[1], chords[3]]
      : n === 2
        ? [chords[0], chords[3]]
        : [chords[0]]
  ).slice(0, n);

export function compose(o: ScoreOptions, seed: number): Score {
  const rng = new Rng(seed, 0x6d75);
  const theme = new Rng(o.theme, 0x7468);
  const keyIndex = o.key === 'AUTO' ? [0, 2, 3, 5, 7, 9][theme.int(0, 5)] : NOTE_NAMES.indexOf(o.key);
  const motif = makeMotif(theme.fork(1));

  // ------------------------------------------------------------------ the plan of its moods
  const wanted = [...o.sections].filter((s) => s.at < o.seconds - 0.3).sort((a, b) => a.at - b.at);
  if (!wanted.length || wanted[0].at > 0.02)
    wanted.unshift({ at: 0, mood: o.mood, ...(o.energy >= 0 ? { energy: o.energy } : {}) });
  const base = wanted.find((s) => s.mood !== 'SILENCE');
  // films of one mood differ in more than their motif: in their pace, and in who begins with the melody
  const pace =
    o.tempo && base ? o.tempo / MOOD_DATA[base.mood as MoodName].tempo : theme.fork(3).range(0.92, 1.09);
  const turn = theme.fork(4).int(0, 2);
  const singer = (mood: Mood, s: Section, phrase: number): InstrumentName =>
    s.lead ?? mood.voices[(Math.floor(phrase / 2) + turn) % mood.voices.length];
  let tonic = keyIndex;
  const sections: Section[] = wanted.map((s, i) => {
    if (s.key) tonic = NOTE_NAMES.indexOf(s.key);
    const mood = s.mood === 'SILENCE' ? null : MOOD_DATA[s.mood];
    return {
      from: Math.max(0, s.at),
      to: wanted[i + 1]?.at ?? o.seconds,
      mood: s.mood,
      energy: clamp(s.energy ?? (o.energy >= 0 && !o.sections.length ? o.energy : (mood?.energy ?? 0)), 0, 1),
      lead: s.lead ?? (o.lead === 'MOOD' ? null : o.lead),
      tonic,
    };
  });
  const last = sections[sections.length - 1];
  const silentEnd = last.mood === 'SILENCE';
  // the last chord rings out exactly at the end
  const lastBeat = silentEnd ? 0.7 : 60 / (MOOD_DATA[last.mood as MoodName].tempo * pace);
  const ring =
    silentEnd || o.ending === 'CUT'
      ? 0
      : Math.min(
          (last.to - last.from) * 0.4,
          clamp(lastBeat * 4.5, 1.6, last.mood !== 'SILENCE' && MOOD_DATA[last.mood].free < 0.4 ? 2.4 : 4.6),
        );
  const rest = ring > 0.4 ? r4(o.seconds - ring) : null;
  const hits = [...new Set(o.hits.map(r4))]
    .filter((h) => h >= 0 && h < o.seconds - 0.05)
    .sort((a, b) => a - b);

  // ------------------------------------------------------------------ bars
  const bars: ScoreBar[] = [];
  sections.forEach((s, section) => {
    if (s.mood === 'SILENCE') return;
    const mood = MOOD_DATA[s.mood];
    const end = s === last && rest !== null ? rest : s.to;
    const anchors = [s.from, ...hits.filter((h) => h > s.from + 0.25 && h < end - 0.25), end];
    let phrase = 0;
    for (let a = 0; a + 1 < anchors.length; a++) {
      const from = anchors[a];
      const long = anchors[a + 1] - from;
      const tempo = mood.tempo * pace;
      const beats = Math.max(1, Math.round((long * tempo) / 60));
      const whole = Math.max(1, Math.round(beats / mood.beats));
      // whole bars when the pace bends by no more than a tenth for them, else a shorter bar leads over
      const even = Math.abs(Math.log((whole * mood.beats * 60) / long / tempo)) < 0.1;
      const lengths: number[] = [];
      if (even) lengths.push(...Array<number>(whole).fill(mood.beats));
      else {
        let left = beats;
        while (left >= mood.beats * 2) {
          lengths.push(mood.beats);
          left -= mood.beats;
        }
        if (left > mood.beats + 1) lengths.push(mood.beats, left - mood.beats);
        else lengths.push(left);
      }
      const total = lengths.reduce((x, y) => x + y, 0);
      // the last beats before the final chord take their time
      const slows = s === last && rest !== null && a + 2 === anchors.length && total >= 6;
      const weights = Array.from({ length: total }, (_, i) =>
        slows
          ? 1 + 0.34 * Math.max(0, 1 - (total - 1 - i) / Math.min(5, total * 0.6)) ** 1.5 * (0.4 + mood.free)
          : 1,
      );
      const sum = weights.reduce((x, y) => x + y, 0);
      const times = [from];
      for (const w of weights) times.push(times[times.length - 1] + (w * long) / sum);
      times[total] = anchors[a + 1];
      let beat = 0;
      const counts = phrasesOf(lengths.length);
      counts.forEach((count) => {
        for (let place = 0; place < count; place++) {
          const n = lengths[bars.length - firstOf(bars, section, a)] ?? mood.beats;
          const at = times[beat];
          bars.push({
            at,
            seconds: times[beat + n] - at,
            beats: n,
            grid: times.slice(beat, beat + n + 1).map((t) => t - at),
            mood: s.mood,
            section,
            chord: '',
            energy: s.energy,
            hit: place === 0 && beat === 0 && hits.some((h) => Math.abs(h - at) < 0.02),
            place,
            phrase,
            count,
          });
          spans.set(bars[bars.length - 1], a);
          beat += n;
        }
        phrase++;
      });
    }
  });

  // ------------------------------------------------------------------ energy
  const phrases = sections.map(
    (_, k) => 1 + Math.max(-1, ...bars.filter((b) => b.section === k).map((b) => b.phrase)),
  );
  /** Bars at the end of a wave in whose second half only the melody is left. */
  const breaths = new Set<number>();
  bars.forEach((b, i) => {
    const s = sections[b.section];
    const x = (b.at - s.from) / Math.max(0.1, s.to - s.from);
    const next = sections[b.section + 1];
    // it opens a little below its strength, grows, and leans towards what comes
    let e = s.energy - 0.08 + 0.14 * x;
    // every phrase has its crest, and the one that goes elsewhere is the strongest
    e += 0.07 * (Math.sin((Math.PI * (b.place + 0.75)) / (b.count + 0.5)) - 0.6);
    e += WAVE[b.phrase % 4] * (phrases[b.section] > 2 ? 1 : 0.4);
    // and between two thoughts it takes a breath
    if (b.phrase % 2 === 1 && b.place === b.count - 1 && b.count > 2 && bars[i + 1]?.section === b.section) {
      e -= 0.14;
      if (b.phrase % 4 === 3 && s.energy < 0.7) breaths.add(i);
    }
    const toNext = (s.to - b.at) / Math.max(0.1, b.seconds);
    if (next && next.mood !== 'SILENCE' && toNext < 2.2)
      e += (next.energy - s.energy) * (next.energy > s.energy ? 0.75 : 0.5) * (1 - toNext / 2.4);
    const ahead = bars[i + 1];
    if (ahead?.hit) e += 0.1;
    if (b.hit) e += 0.12;
    if (s === last && rest !== null && o.ending === 'RESOLVE')
      e -= 0.12 * Math.max(0, x - 0.6) * (s.energy < 0.7 ? 1 : 0);
    b.energy = r4(clamp(e, 0.02, 1));
  });

  // ------------------------------------------------------------------ chords
  const picks = new Map<number, { open: number[]; home: number[] }>();
  bars.forEach((b, i) => {
    if (b.place) return;
    const mood = MOOD_DATA[b.mood as MoodName];
    if (!picks.has(b.section))
      picks.set(b.section, {
        open: [rng.int(0, mood.open.length - 1), rng.int(0, mood.open.length - 1)],
        home: [rng.int(0, mood.home.length - 1), rng.int(0, mood.home.length - 1)],
      });
    const pick = picks.get(b.section)!;
    // a a' b a': the second pair of phrases goes elsewhere before it comes back
    const home = b.phrase % 2 === 1;
    const variant = b.phrase % 4 === 2 ? 1 : 0;
    const chords = shortened(
      (home ? mood.home[pick.home[variant]] : mood.open[pick.open[variant]]).split(' '),
      b.count,
    );
    const after = bars[i + b.count];
    const ends = after ? after.hit || after.section !== b.section : rest !== null;
    if (ends && b.count > 1) chords[b.count - 1] = mood.lead;
    for (let k = 0; k < b.count; k++) bars[i + k].chord = chords[k] ?? chords[chords.length - 1];
  });

  // ------------------------------------------------------------------ notes
  const notes: ScoreNote[] = [];
  const players = playersOf(o.players);
  const add = (n: ScoreNote) => {
    const part = players(n.part, n.role);
    if (!part || n.seconds <= 0) return;
    const { range } = INSTRUMENTS[part];
    let { pitch } = n;
    if (range) {
      while (pitch < range[0]) pitch += 12;
      while (pitch > range[1]) pitch -= 12;
    }
    const s = sections.find((q) => n.at >= q.from - 1e-6 && n.at < q.to - 1e-6) ?? last;
    const after = sections[sections.indexOf(s) + 1];
    notes.push({
      ...n,
      part,
      pitch,
      force: r4(clamp(n.force, 0.03, 1)),
      ...(after?.mood === 'SILENCE' ? { until: after.from } : {}),
    });
  };

  const melody = melodyOf(bars, sections, motif, rng.fork(2), o.density);
  // who sings: the section's instrument, or the mood's in turn, a phrase or two each
  for (const m of melody) {
    const b = bars[m.bar];
    const s = sections[b.section];
    const mood = MOOD_DATA[b.mood as MoodName];
    const part = singer(mood, s, b.phrase);
    const force = 0.42 + 0.5 * b.energy;
    const long = m.seconds * (1 - 0.45 * mood.short);
    add({
      at: m.at,
      seconds: long,
      pitch: m.pitch,
      force: force * m.weight,
      part,
      role: 'MELODY',
    });
    // full: the violins or the flute an octave above
    if (b.energy > 0.78 && (part === 'HORN' || part === 'STRINGS') && o.players !== 'SMALL')
      add({
        at: m.at,
        seconds: long,
        pitch: m.pitch + 12,
        force: force * m.weight * 0.75,
        part: 'STRINGS',
        role: 'MELODY',
      });
  }

  const before = new Map<string, number[]>();
  bars.forEach((b, i) => {
    const s = sections[b.section];
    const mood = MOOD_DATA[b.mood as MoodName];
    const chord = chordOf(b.chord);
    const local = rng.fork(1000 + i);
    const sung = melody.filter((m) => m.bar === i);
    const lowest = sung.length ? Math.min(...sung.map((m) => m.pitch)) : 99;
    const thin = b.energy < 0.14;
    const silent = breaths.has(i) ? b.at + b.seconds * 0.55 : Infinity;
    const under = (n: ScoreNote) => {
      if (n.at < silent - 0.05) add(n.at + n.seconds > silent ? { ...n, seconds: silent - n.at } : n);
    };
    mood.layers.forEach((layer, k) => {
      const room = b.energy + (o.density - 0.5) * 0.5;
      if (room < layer.from || (thin && k > 0)) return;
      const join = clamp((room - layer.from) / 0.12, 0.45, 1);
      layerNotes(b, layer, chord, s.tonic, before, `${layer.part}${k}`, lowest, local, (n) =>
        under({
          ...n,
          force: n.force * (0.3 + 0.52 * b.energy) * (layer.level ?? 1) * join * (thin ? 0.8 : 1),
        }),
      );
    });
    if (b.energy >= mood.bass.from && !thin)
      bassNotes(
        b,
        mood.bass.play,
        chord,
        bars[i + 1] ? chordOf(bars[i + 1].chord) : null,
        s.tonic,
        mood,
        (n) =>
          under({
            ...n,
            part: mood.bass.part,
            role: 'BASS',
            force: n.force * (0.36 + 0.5 * b.energy) * (mood.bass.level ?? 1),
          }),
      );
    if (mood.counter && b.energy > 0.42 && b.phrase > 0 && mood.counter !== singer(mood, s, b.phrase))
      counterNotes(b, chord, s.tonic, sung, before, (n) =>
        under({ ...n, part: mood.counter!, role: 'COUNTER', force: n.force * (0.32 + 0.4 * b.energy) }),
      );
    if (mood.drums && b.energy >= mood.drums.from) drumNotes(b, mood.drums.play, local, under, s.tonic);
  });

  // ------------------------------------------------------------------ accents and the last chord
  const strikes = [...hits];
  for (const at of hits) {
    const i = bars.findIndex((b) => Math.abs(b.at - at) < 0.02);
    const s = sections.find((q) => at >= q.from - 0.02 && at < q.to - 0.02) ?? last;
    const mood = s.mood === 'SILENCE' ? null : MOOD_DATA[s.mood];
    const energy = bars[i]?.energy ?? Math.max(0.5, s.energy);
    const chord = chordOf(bars[i]?.chord || mood?.rest || 'I');
    accent(at, chord, s.tonic, energy, s.mood, at - (bars[i - 1]?.at ?? 0), add);
  }
  if (rest !== null) {
    const mood = MOOD_DATA[last.mood as MoodName];
    const chord = chordOf(o.ending === 'OPEN' ? mood.lead : mood.rest);
    lastChord(rest, ring, chord, last, mood, melody[melody.length - 1]?.pitch ?? null, add);
  }

  loosen(notes, bars, strikes, rest, rng.fork(3));
  notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch);
  return {
    seconds: o.seconds,
    key: NOTE_NAMES[keyIndex],
    tempo: bars.length ? Math.round((60 * bars[0].beats) / bars[0].seconds) : 0,
    motif,
    bars,
    notes,
    hits,
    rest,
  };
}

/** Which span between two anchors a bar lies in. */
const spans = new WeakMap<ScoreBar, number>();
/** Index of the first bar of a span of a section. */
function firstOf(bars: readonly ScoreBar[], section: number, span: number): number {
  let i = bars.length;
  while (i > 0 && bars[i - 1].section === section && spans.get(bars[i - 1]) === span) i--;
  return i;
}

/** Who plays a part when only some players are there. */
function playersOf(kind: ScoreOptions['players']) {
  const held = new Set<InstrumentName>(['STRINGS', 'CHOIR', 'WARM', 'GLASS', 'BRASS', 'HORN', 'BASSES']);
  return (part: InstrumentName, role: ScoreNote['role']): InstrumentName | null => {
    const drum = !INSTRUMENTS[part].range;
    switch (kind) {
      case 'PIANO':
        if (drum) return null;
        return part === 'PIANO' ||
          !held.has(part) ||
          role === 'MELODY' ||
          role === 'BASS' ||
          role === 'ACCENT'
          ? 'PIANO'
          : null;
      case 'MUSIC_BOX':
        return role === 'MELODY' || part === 'MUSIC_BOX'
          ? 'MUSIC_BOX'
          : part === 'HARP' || part === 'PIANO'
            ? 'HARP'
            : null;
      case 'STRINGS':
        if (drum) return part === 'TIMPANI' ? part : null;
        if (['STRINGS', 'SPICCATO', 'PIZZICATO', 'BASSES', 'CELLO', 'HARP'].includes(part)) return part;
        if (role === 'MELODY') return 'STRINGS';
        return part === 'PIANO' || part === 'MARIMBA' || part === 'GUITAR'
          ? 'PIZZICATO'
          : part === 'BASS'
            ? 'PIZZICATO'
            : null;
      case 'SMALL':
        return part === 'BRASS' || part === 'CHOIR' || part === 'TAIKO' || part === 'CYMBAL' ? null : part;
      default:
        return part;
    }
  };
}

// ------------------------------------------------------------------------------------ layers

type Put = (n: ScoreNote) => void;

function layerNotes(
  b: ScoreBar,
  layer: Layer,
  chord: Chord,
  tonic: number,
  before: Map<string, number[]>,
  key: string,
  melody: number,
  rng: Rng,
  put: Put,
): void {
  const [low, top] = layer.range ?? INSTRUMENTS[layer.part].range ?? [48, 72];
  // the accompaniment stays under the melody, but for harps and bells that run through it
  const free = layer.play === 'RIPPLE' || layer.play === 'SPARK' || melody > 90;
  const high = free ? top : Math.max(low + 12, Math.min(top, melody + 2));
  const voices = layer.voices ?? 4;
  const chordNotes = voiced(tonic, chord, voices, before.get(key) ?? null, low, high);
  before.set(key, chordNotes);
  const { grid } = b;
  const t = (beat: number): number => {
    const i = Math.min(b.beats, Math.floor(beat));
    return grid[i] + (beat - i) * ((grid[i + 1] ?? grid[i]) - grid[i]);
  };
  const note = (beat: number, beats: number, pitch: number, force: number, way?: ScoreNote['way']) => {
    if (beat >= b.beats) return;
    const at = t(beat);
    put({
      at: b.at + at,
      seconds: t(Math.min(b.beats, beat + beats)) - at,
      pitch,
      force,
      part: layer.part,
      role: 'CHORDS',
      ...(way ? { way } : {}),
    });
  };
  const n = b.beats;
  switch (layer.play) {
    case 'HOLD':
      for (const p of chordNotes) note(0, n, p, 0.8);
      break;
    case 'SWELL':
      for (const p of chordNotes) note(0, n, p, 0.85, 'SWELL');
      break;
    case 'TREMBLE':
      for (const p of chordNotes) note(0, n, p, 0.75, 'TREMBLE');
      break;
    case 'BLOCK':
      for (let beat = 0; beat < n; beat += n === 4 || n === 2 ? 2 : n)
        for (const p of chordNotes) note(beat, Math.min(2, n - beat) * 0.95, p, beat ? 0.68 : 0.8);
      break;
    case 'BROKEN':
    case 'RIPPLE': {
      const step = layer.play === 'RIPPLE' ? 0.25 : 0.5;
      const pitches: number[] = [];
      for (let p = low; p <= high; p++) if (chord.tones.includes(pitchClass(p - tonic))) pitches.push(p);
      if (pitches.length < 2) break;
      const count = Math.round(n / step);
      // up, and in a wide enough range down again; where it starts moves with the chord
      const start = Math.max(
        0,
        pitches.findIndex((p) => p >= chordNotes[0]),
      );
      const span = Math.max(
        1,
        Math.min(pitches.length - 1 - start, layer.play === 'RIPPLE' ? 9 : n === 3 ? 4 : 5),
      );
      for (let i = 0; i < count; i++) {
        const k = span ? i % (2 * span) : 0;
        const at = pitches[Math.min(pitches.length - 1, start + (k <= span ? k : 2 * span - k))];
        const beat = i * step;
        note(beat, layer.play === 'RIPPLE' ? 1.2 : 1, at, i === 0 ? 0.78 : beat % 1 === 0 ? 0.62 : 0.52);
      }
      break;
    }
    case 'ROLL':
      chordNotes.forEach((p, i) => {
        const at = t(0) + i * 0.045;
        put({
          at: b.at + at,
          seconds: b.seconds - at,
          pitch: p,
          force: 0.72,
          part: layer.part,
          role: 'CHORDS',
        });
      });
      break;
    case 'OFFBEAT':
      for (let beat = n === 3 ? 1 : 0.5; beat < n; beat += 1)
        for (const p of chordNotes) note(beat, 0.4, p, 0.62 + 0.1 * (Math.floor(beat) % 2));
      break;
    case 'PULSE':
      for (let beat = 0; beat < n; beat += 0.5)
        for (const p of chordNotes) note(beat, 0.4, p, beat % 2 === 0 ? 0.8 : beat % 1 === 0 ? 0.66 : 0.54);
      break;
    case 'DRIVE': {
      // three and three and two: the figure of a film that is on its way
      const order = [0, 1, 2, 0, 1, 2, 1, 2];
      for (let i = 0; i < n * 2; i++) {
        const strong = i === 0 || i === 3 || i === 6;
        note(i / 2, 0.42, chordNotes[order[i % 8] % chordNotes.length], strong ? 0.86 : 0.58);
        if (strong && chordNotes.length > 2 && b.energy > 0.7) note(i / 2, 0.42, chordNotes[0] + 12, 0.5);
      }
      break;
    }
    case 'SPARK': {
      const tones = voiced(tonic, chord, 3, null, low, high);
      for (let beat = 0; beat < n; beat += 1)
        if (rng.chance(0.4))
          note(beat + (rng.chance(0.5) ? 0.5 : 0), 1, rng.pick(tones), rng.range(0.35, 0.6));
      break;
    }
  }
}

function bassNotes(
  b: ScoreBar,
  play: BassPattern,
  chord: Chord,
  next: Chord | null,
  tonic: number,
  mood: Mood,
  put: (n: Omit<ScoreNote, 'part' | 'role'>) => void,
): void {
  const range = INSTRUMENTS[mood.bass.part].range ?? [28, 48];
  const floor = Math.max(
    range[0],
    mood.bass.part === 'PIANO' ||
      mood.bass.part === 'HARP' ||
      mood.bass.part === 'WARM' ||
      mood.bass.part === 'GUITAR'
      ? 36
      : 31,
  );
  /** The pitch of a tone in the bass's best octave. */
  const deep = (tone: number): number => {
    let p = floor + pitchClass(tonic + tone - floor);
    if (p > floor + 14) p -= 12;
    return p;
  };
  const root = deep(chord.bass);
  const fifth = chord.tones[2] !== undefined ? deep(chord.tones[Math.min(2, chord.tones.length - 1)]) : root;
  const n = b.beats;
  const note = (beat: number, beats: number, pitch: number, force: number) => {
    const i = Math.floor(beat);
    if (beat >= n) return;
    const at = b.grid[i] + (beat - i) * (b.grid[i + 1] - b.grid[i]);
    const long = (beats * b.seconds) / n;
    put({ at: b.at + at, seconds: Math.min(long, b.seconds - at), pitch, force });
  };
  switch (play) {
    case 'LONG':
      note(0, n, root, 0.85);
      break;
    case 'PEDAL':
      // the tonic stays whatever the chords do, until the phrase turns
      note(0, n, b.place === b.count - 1 && b.count > 2 ? root : deep(0), 0.85);
      break;
    case 'TWO':
      note(0, 1.6, root, 0.88);
      if (n >= 3) note(n === 3 ? 2 : 2, n === 3 ? 0.9 : 1.6, fifth, 0.7);
      break;
    case 'DRIVE':
      for (let beat = 0; beat < n; beat += 0.5)
        note(
          beat,
          0.45,
          beat === n - 0.5 && next ? fifth : root,
          beat % 2 === 0 ? 0.9 : beat % 1 === 0 ? 0.72 : 0.6,
        );
      break;
    case 'WALK':
    case 'STEP': {
      const to = next ? deep(next.bass) : root;
      const line = [root, deep(chord.tones[1]), fifth, to + (to > fifth ? -1 : 1)];
      for (let beat = 0; beat < n; beat++)
        note(beat, play === 'STEP' ? 0.5 : 0.95, line[beat % 4], beat === 0 ? 0.88 : 0.72);
      break;
    }
  }
}

function counterNotes(
  b: ScoreBar,
  chord: Chord,
  tonic: number,
  sung: readonly { pitch: number }[],
  before: Map<string, number[]>,
  put: (n: Omit<ScoreNote, 'part' | 'role'>) => void,
): void {
  const last = before.get('counter')?.[0] ?? 57;
  const taken = new Set(sung.slice(0, 1).map((m) => pitchClass(m.pitch)));
  const halves = b.beats === 4 ? [0, 2] : [0];
  let from = last;
  halves.forEach((beat, k) => {
    // a chord tone near the last one that the melody does not have, moving on when it can
    const options = [];
    for (let p = 50; p <= 67; p++)
      if (chord.tones.includes(pitchClass(p - tonic)))
        options.push({
          p,
          cost:
            Math.abs(p - from) +
            (p === from ? 2.5 : 0) +
            (taken.has(pitchClass(p)) ? 4 : 0) +
            Math.abs(p - 58) * 0.25,
        });
    options.sort((x, y) => x.cost - y.cost);
    const pitch = options[0]?.p ?? from;
    const end = halves[k + 1] ?? b.beats;
    put({ at: b.at + b.grid[beat], seconds: b.grid[end] - b.grid[beat], pitch, force: 0.8, way: 'SWELL' });
    from = pitch;
  });
  before.set('counter', [from]);
}

function drumNotes(b: ScoreBar, play: DrumPattern, rng: Rng, put: Put, tonic: number): void {
  const n = b.beats;
  const level = 0.35 + 0.6 * b.energy;
  const hit = (part: InstrumentName, beat: number, force: number, pitch = 60) => {
    if (beat >= n) return;
    const i = Math.floor(beat);
    const at = b.grid[i] + (beat - i) * (b.grid[i + 1] - b.grid[i]);
    put({
      at: b.at + at,
      seconds: 1,
      pitch,
      force: force * level * rng.range(0.92, 1.06),
      part,
      role: 'DRUMS',
    });
  };
  const deep = 40 + pitchClass(tonic - 40);
  const fill = b.place === b.count - 1;
  switch (play) {
    case 'HEART':
      hit('TAIKO', 0, 0.62);
      hit('TAIKO', 0.5, 0.42);
      if (b.energy > 0.65 && n === 4) hit('TAIKO', 2, 0.5);
      break;
    case 'MARCH':
      hit('TIMPANI', 0, 0.8, deep);
      if (n === 4) hit('TIMPANI', 2, 0.6, deep - 5);
      for (const beat of [1, 1.5, 3]) hit('SNARE', beat, beat === 1.5 ? 0.35 : 0.5);
      if (fill) for (const beat of [3.25, 3.5, 3.75]) hit('SNARE', beat, 0.3 + (beat - 3) * 0.4);
      if (b.place === 0 && b.phrase % 2 === 0) hit('CYMBAL', 0, 0.6);
      break;
    case 'DRUMS':
      for (const [beat, f] of [
        [0, 0.95],
        [1.5, 0.7],
        [3, 0.8],
      ] as const)
        hit('TAIKO', beat, f);
      for (let beat = 0.5; beat < n; beat += 1) hit('SNARE', beat, 0.2 + 0.12 * (beat % 2));
      if (fill && b.energy > 0.6)
        for (let beat = n - 1; beat < n; beat += 0.25) hit('TAIKO', beat, 0.5 + 0.4 * (beat - n + 1));
      if (b.place === 0 && b.phrase % 2 === 0) hit('CYMBAL', 0, 0.55);
      break;
    case 'BRUSH':
      for (let beat = 0; beat < n; beat++) hit('BRUSH', beat, beat % 2 ? 0.6 : 0.4);
      hit('BRUSH', n - 0.5, 0.35);
      break;
    case 'CLOCK':
      for (let beat = 0; beat < n; beat += 0.5) hit('SHAKER', beat, beat % 1 ? 0.55 : 0.38);
      if (b.energy > 0.5) for (const beat of [1, 3]) hit('WOODBLOCK', beat, 0.4);
      break;
    case 'WOOD':
      hit('WOODBLOCK', 0, 0.6);
      hit('WOODBLOCK', 2, 0.5, 67);
      if (fill) hit('WOODBLOCK', 3.5, 0.55, 67);
      if (b.place === 0 && b.phrase % 2 === 0) hit('TRIANGLE', 0, 0.35);
      break;
    case 'BELLS':
      if (b.place === 0) hit('TRIANGLE', 0, 0.4);
      break;
  }
}

/** Moods whose accents are struck; the others open like a door. */
const STRUCK = new Set<SectionMood>([
  'ADVENTUROUS',
  'TENSE',
  'TRIUMPHANT',
  'COMIC',
  'BUSY',
  'CHASE',
  'PLAYFUL',
  'SILENCE',
]);

function accent(
  at: number,
  chord: Chord,
  tonic: number,
  energy: number,
  mood: SectionMood,
  room: number,
  put: Put,
): void {
  const force = 0.55 + 0.4 * energy;
  const tones = voiced(tonic, chord, 4, null, 55, 76);
  const deep = 31 + pitchClass(tonic + chord.root - 31);
  const lead = Math.min(1.6, room * 0.9);
  if (STRUCK.has(mood)) {
    if (lead > 0.4 && energy > 0.45)
      put({ at: at - lead, seconds: lead, pitch: 60, force: force * 0.75, part: 'SWELL', role: 'ACCENT' });
    put({ at, seconds: 2, pitch: 60, force, part: 'TAIKO', role: 'ACCENT' });
    put({ at, seconds: 2, pitch: deep + 12, force: force * 0.9, part: 'TIMPANI', role: 'ACCENT' });
    if (energy > 0.5) put({ at, seconds: 3, pitch: 60, force: force * 0.8, part: 'CYMBAL', role: 'ACCENT' });
    for (const p of tones) {
      put({ at, seconds: 0.45, pitch: p, force, part: 'SPICCATO', role: 'ACCENT' });
      if (energy > 0.55)
        put({
          at,
          seconds: 0.9,
          pitch: p - 7 < 48 ? p : p - 12,
          force: force * 0.85,
          part: 'BRASS',
          role: 'ACCENT',
        });
    }
    put({ at, seconds: 1.6, pitch: deep, force, part: 'BASSES', role: 'ACCENT' });
    return;
  }
  // a run of the harp up into it, then bells, a deep string and the voices
  if (lead > 0.35) {
    const steps = [];
    for (let p = 57; p <= 91; p++)
      if (chord.tones.includes(pitchClass(p - tonic)) || pitchClass(p - tonic) === 2) steps.push(p);
    const run = Math.min(lead, 0.9);
    steps.forEach((p, i) => {
      const x = i / steps.length;
      put({
        at: at - run * (1 - x ** 0.85),
        seconds: 1.2,
        pitch: p,
        force: force * (0.3 + 0.4 * x),
        part: 'HARP',
        role: 'ACCENT',
      });
    });
    if (energy > 0.4)
      put({ at: at - lead, seconds: lead, pitch: 60, force: force * 0.45, part: 'SWELL', role: 'ACCENT' });
  }
  for (const p of tones) {
    put({ at, seconds: 2.4, pitch: p + 12, force: force * 0.6, part: 'CELESTA', role: 'ACCENT' });
    put({ at, seconds: 2.6, pitch: p, force: force * 0.7, part: 'STRINGS', role: 'ACCENT' });
  }
  put({ at, seconds: 2.6, pitch: deep, force: force * 0.85, part: 'BASSES', role: 'ACCENT' });
  if (energy > 0.55) put({ at, seconds: 3, pitch: 60, force: force * 0.35, part: 'CYMBAL', role: 'ACCENT' });
  if (energy > 0.6)
    put({ at, seconds: 2, pitch: deep + 12, force: force * 0.6, part: 'TIMPANI', role: 'ACCENT' });
}

/** The last chord: the tonic from the bass up, everybody who is there, and a last word of the melody. */
function lastChord(
  at: number,
  ring: number,
  chord: Chord,
  s: Section,
  mood: Mood,
  sung: number | null,
  put: Put,
): void {
  // everybody at once is loud: where the piece was quiet and free they come in softly
  const force = 0.36 + 0.5 * s.energy - 0.34 * mood.free * (1 - s.energy);
  const dying = (part: InstrumentName): { way?: Way } => (INSTRUMENTS[part].holds ? { way: 'FADE' } : {});
  const lead = s.lead ?? mood.voices[0];
  const near = sung ?? mood.low + 5;
  const final = chordToneNear(s.tonic, { ...chord, tones: [chord.root] }, near);
  put({ at, seconds: ring, pitch: final, force: force * 1.05, part: lead, role: 'MELODY', ...dying(lead) });
  mood.layers.forEach((layer) => {
    if (s.energy < layer.from || layer.play === 'SPARK') return;
    const [low, top] = layer.range ?? [52, 74];
    const plucked = !INSTRUMENTS[layer.part].holds;
    voiced(
      s.tonic,
      chord,
      layer.voices ?? (plucked ? 5 : 3),
      null,
      low,
      Math.max(low + 14, Math.min(top, final + 1)),
    ).forEach((p, i) => {
      const spread = plucked && mood.free > 0.3 ? 0.05 * i : 0;
      put({
        at: at + spread,
        seconds: ring - spread,
        pitch: p,
        force: force * 0.75 * (layer.level ?? 1),
        part: layer.part,
        role: 'CHORDS',
        ...dying(layer.part),
      });
    });
  });
  const deep = 31 + pitchClass(s.tonic + chord.bass - 31);
  put({
    at,
    seconds: ring,
    pitch: INSTRUMENTS[mood.bass.part].range![0] > 33 ? deep + 12 : deep,
    force: force * 0.95,
    part: mood.bass.part,
    role: 'BASS',
    ...dying(mood.bass.part),
  });
  if (s.energy > 0.7) {
    put({ at, seconds: ring, pitch: deep + 12, force, part: 'TIMPANI', role: 'DRUMS' });
    put({ at, seconds: ring, pitch: 60, force: force * 0.7, part: 'CYMBAL', role: 'DRUMS' });
  } else if (ring > 2.4 && mood.free > 0.5)
    // one more, high and small, when the chord is already dying away
    put({
      at: at + ring * 0.36,
      seconds: ring * 0.6,
      pitch: final + 12 > 98 ? final : final + 12,
      force: force * 0.5,
      part: lead === 'PIANO' || lead === 'MUSIC_BOX' || lead === 'CELESTA' ? lead : 'CELESTA',
      role: 'MELODY',
    });
}

/** Hands are not machines: small differences of time and force, none where an accent falls. */
function loosen(
  notes: ScoreNote[],
  bars: readonly ScoreBar[],
  hits: readonly number[],
  rest: number | null,
  rng: Rng,
): void {
  for (const n of notes) {
    const exact =
      n.role === 'ACCENT' ||
      [...hits, ...(rest === null ? [] : [rest])].some((h) => Math.abs(n.at - h) < 0.004);
    n.force = r4(clamp(n.force * (1 + rng.spread(0.07)), 0.03, 1));
    if (exact) {
      n.at = r4(n.at);
      continue;
    }
    const bar = bars.find((b) => n.at >= b.at - 1e-6 && n.at < b.at + b.seconds);
    const free = bar && bar.mood !== 'SILENCE' ? MOOD_DATA[bar.mood].free : 0.2;
    const swing = bar && bar.mood !== 'SILENCE' ? (MOOD_DATA[bar.mood].swing ?? 0) : 0;
    let at = n.at + clamp(rng.normal(), -2, 2) * (0.003 + 0.007 * free);
    // the singer takes a little time over the beat
    if (n.role === 'MELODY') at += 0.008 * free;
    if (swing && bar) {
      const beat = ((n.at - bar.at) * bar.beats) / bar.seconds;
      if (Math.abs((beat % 1) - 0.5) < 0.04) at += (swing * bar.seconds) / bar.beats / 6;
    }
    n.at = r4(Math.max(0, at));
  }
}

export { pitchOfStep, scaleOver, SCALES };
