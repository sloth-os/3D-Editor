import type { Rng } from '../../generate/random';
import type { Delivery, Manner } from './feelings';
import { MELODY_RATE } from './melody';
import { PHONES, type Band, type Consonant, type Formants, type Vowel } from './phones';
import type { Segment, TimedLine } from './timing';
import { emptyTracks, TRACK_RATE, type Hiss, type Tracks } from './tract';

/*
 * What the mouth does while a line is said: where its resonances lie millisecond by millisecond, when the
 * voice is on, when the nose is open, and what hisses. Vowels bend towards the places of the consonants
 * next to them, and short ones never quite arrive: that is most of what makes speech flow.
 */

/** What the voice is like, all in all. */
export interface Speaker {
  /** Pitch (Hz), size of the vocal tract, breath and hoarseness. */
  pitch: number;
  size: number;
  breath: number;
  rough: number;
}

const NEUTRAL: Formants = [500, 1450, 2450];

/** 1 at 0 … 0 at 1, eased. */
const ease = (x: number): number => (x <= 0 ? 1 : x >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * x));
const mixed = (a: Formants, b: Formants, t: number): Formants => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** The resonances a vowel has next to a consonant. */
function edgeOf(c: Consonant, v: Formants): Formants {
  const [slope, base] = c.f2Front && v[1] > 1550 ? c.f2Front : c.f2;
  const f2 = slope * v[1] + base;
  const f3 = c.pinch ? f2 + c.pinch : c.f3[0];
  return [c.f1, f2, v[2] + (f3 - v[2]) * c.f3[1]];
}

interface Piece {
  segment: Segment;
  phone: Vowel | Consonant;
  /** Whether it has resonances of its own (vowels, l r w y); else they are its neighbours' business. */
  own: boolean;
  /** Its resonances from its beginning (0) to its end (1), before the neighbours pull at them. */
  path(x: number): Formants;
}

const DARK_L: Formants = [460, 830, 2650];

function pieceOf(s: Segment, next: Segment | undefined, smile: number): Piece {
  const phone = PHONES[s.phone!];
  const smiled = (f: Formants): Formants => [f[0], f[1] * (1 + smile), f[2] * (1 + smile * 0.6)];
  if (phone.type === 'VOWEL') {
    const from = smiled(phone.at);
    const to = phone.to ? smiled(phone.to) : from;
    const glides = !!phone.toViseme;
    return {
      segment: s,
      phone,
      own: true,
      // a gliding vowel rests on its first sound, then moves
      path: (x) => mixed(from, to, 1 - ease(glides ? (x - 0.28) / 0.6 : x)),
    };
  }
  const vowelNext = !!next?.phone && PHONES[next.phone].type === 'VOWEL';
  const at = s.phone === 'L' && !vowelNext ? DARK_L : phone.at;
  const own = phone.kind === 'SMOOTH';
  const f = at ? smiled(at) : NEUTRAL;
  return { segment: s, phone, own, path: () => f };
}

/** Seconds a sound needs to come out of, or go into, its neighbour. */
const glideOf = (p: Piece): number => (p.phone.type === 'CONSONANT' ? p.phone.glide : 0.09);

export interface Performance {
  tracks: Tracks;
  hisses: Hiss[];
}

export function articulate(
  line: TimedLine,
  melody: Float32Array,
  speaker: Speaker,
  manner: Manner,
  delivery: Delivery,
  rng: Rng,
): Performance {
  const t = emptyTracks(line.seconds);
  const n = t.pitch.length;
  const hisses: Hiss[] = [];
  const { segments } = line;
  const pieces = segments.map((s, i) => (s.phone ? pieceOf(s, segments[i + 1], manner.smile) : null));
  const whisper = delivery === 'WHISPER';
  const scale = 1 / speaker.size;

  // ---------------------------------------------------------------- resonances
  /** The nearest sound with resonances of its own, looking one way over at most three others. */
  const near = (i: number, way: 1 | -1): Formants | null => {
    for (let k = i + way, far = 0; far < 3; k += way, far++) {
      const p = pieces[k];
      if (!p) return null;
      if (p.own) return p.path(way > 0 ? 0 : 1);
    }
    return null;
  };
  /** The resonances at the seam between sound i and the next one. */
  const seams = pieces.map((a, i): Formants | null => {
    const b = pieces[i + 1];
    if (!a || !b) return null;
    if (a.own && b.own) {
      const [va, vb] = [a.path(1), b.path(0)];
      if (a.phone.type === 'CONSONANT') return edgeOf(a.phone, vb);
      if (b.phone.type === 'CONSONANT') return edgeOf(b.phone, va);
      return mixed(va, vb, 0.5);
    }
    const breathy = (p: Piece) => p.phone.type === 'CONSONANT' && p.phone.kind === 'BREATH';
    if (a.own) return breathy(b) ? a.path(1) : edgeOf(b.phone as Consonant, a.path(1));
    if (b.own) return breathy(a) ? b.path(0) : edgeOf(a.phone as Consonant, b.path(0));
    const v = near(i, -1) ?? near(i, 1) ?? NEUTRAL;
    return mixed(edgeOf(a.phone as Consonant, v), edgeOf(b.phone as Consonant, near(i, 1) ?? v), 0.5);
  });
  const released = (s: Segment): number => s.start + s.seconds - s.open;
  /** Resonances of sound i at a time (which may lie before its beginning: the breath after a stop). */
  const at = (i: number, time: number): Formants => {
    const p = pieces[i]!;
    const s = p.segment;
    const before = pieces[i - 1];
    const after = pieces[i + 1];
    const from = before && before.segment.open && p.own ? released(before.segment) : s.start;
    const end = s.start + s.seconds;
    const x = Math.max(0, Math.min(1, (time - s.start) / s.seconds));
    const a = seams[i - 1] ?? null;
    const b = seams[i] ?? null;
    if (!p.own) {
      const v0 = a ?? edgeOf(p.phone as Consonant, near(i, 1) ?? NEUTRAL);
      const v1 = b ?? edgeOf(p.phone as Consonant, near(i, -1) ?? NEUTRAL);
      const f = mixed(v0, v1, 1 - ease(x));
      if (p.phone.type === 'CONSONANT' && p.phone.kind === 'NASAL') return [p.path(0)[0], f[1], f[2]];
      return f;
    }
    let f = p.path(x);
    if (a && before) {
      const long = Math.min(glideOf(before.phone.type === 'CONSONANT' ? before : p), s.seconds * 0.8);
      const e = ease((time - from) / (long + (s.start - from) * 0.8));
      const target = p.path(0);
      f = [f[0] + (a[0] - target[0]) * e, f[1] + (a[1] - target[1]) * e, f[2] + (a[2] - target[2]) * e];
    }
    if (b && after) {
      const long = Math.min(glideOf(after.phone.type === 'CONSONANT' ? after : p), s.seconds * 0.8);
      const e = ease((end - time) / long);
      const target = p.path(1);
      f = [f[0] + (b[0] - target[0]) * e, f[1] + (b[1] - target[1]) * e, f[2] + (b[2] - target[2]) * e];
    }
    return f;
  };

  // ---------------------------------------------------------------- what is on when
  const fill = (track: Float32Array, a: number, b: number, v: number) => {
    const from = Math.max(0, Math.round(a * TRACK_RATE));
    const to = Math.min(n, Math.round(b * TRACK_RATE));
    for (let k = from; k < to; k++) track[k] = v;
  };
  const f1Open = whisper ? 1.14 : delivery === 'SHOUT' ? 1.12 : 1;
  /** Slow changes of level: phrases begin firm and die away. */
  const levelAt = (time: number): number => {
    const phrase = line.phrases.find((p) => time < p.end + 0.02) ?? line.phrases[line.phrases.length - 1];
    if (!phrase) return 1;
    const x = Math.max(0, Math.min(1, (time - phrase.start) / Math.max(0.1, phrase.end - phrase.start)));
    const last = phrase.tone === 'TRAIL' ? 7 : phrase.tone === 'FALL' ? 4 : phrase.tone === 'RISE' ? 1 : 2;
    return 10 ** (-(1.2 * x + last * Math.max(0, (x - 0.65) / 0.35) ** 2) / 20);
  };
  let piece = 0;
  for (let k = 0; k < n; k++) {
    const time = k / TRACK_RATE;
    while (piece < segments.length - 1 && time >= segments[piece].start + segments[piece].seconds) piece++;
    const s = segments[piece];
    let i = piece;
    if (!s.phone) i = pieces[piece + 1] ? piece + 1 : pieces[piece - 1] ? piece - 1 : -1;
    else if (s.open && time >= released(s) && pieces[piece + 1]?.own) i = piece + 1;
    const [f1, f2, f3] = i < 0 ? NEUTRAL : at(i, time);
    t.f1[k] = f1 * f1Open * scale;
    t.f2[k] = f2 * scale;
    t.f3[k] = Math.max(f3, f2 + 180) * scale;
  }

  const spoken = whisper ? 0 : 1;
  const breathing = Math.min(1, speaker.breath * 0.75 + manner.breath);
  segments.forEach((s, i) => {
    if (!s.phone) return;
    const phone = PHONES[s.phone];
    const a = s.start;
    const b = s.start + s.seconds;
    const before = pieces[i - 1];
    const after = pieces[i + 1];
    const strength = 0.55 + 0.45 * s.weight;
    const varied = 1 + rng.spread(0.06);
    const on = (level: number, from = a, to = b) => {
      const v = level * varied;
      if (whisper) fill(t.breath, from, to, v * 1.0);
      else {
        fill(t.voice, from, to, v);
        fill(t.breath, from, to, v * breathing * 0.85);
      }
    };
    const hiss = (
      at_: number,
      seconds: number,
      rise: number,
      fall: number,
      more = 0,
      bands?: readonly Band[],
    ) => {
      const h = (phone as Consonant).hiss;
      if (!h) return;
      hisses.push({
        at: at_,
        seconds,
        bands: bands ?? h.bands,
        high: h.high,
        db:
          h.db +
          more +
          20 * Math.log10(strength) +
          rng.spread(1) +
          (whisper ? 5 : delivery === 'SHOUT' ? -3 : delivery === 'SOFT' ? 1 : 0) +
          20 * Math.log10(levelAt(at_)) * 0.6,
        rise,
        fall,
        voiced: (phone as Consonant).voiced && !whisper,
      });
    };
    if (phone.type === 'VOWEL') {
      on(strength);
      // a stressed vowel at a word's start is set apart from what is before it
      if (s.stress === 1 && before && before.segment.word !== s.word && before.own)
        fill(t.voice, a - 0.012, a + 0.014, strength * 0.35 * spoken);
      return;
    }
    const voicedNext = !!after && !(after.phone.type === 'CONSONANT' && !after.phone.voiced);
    switch (phone.kind) {
      case 'SMOOTH':
        on(strength * (s.phone === 'L' ? 0.75 : 0.8));
        break;
      case 'NASAL':
        on(strength * 0.78);
        fill(t.damped, a, b, s.phone === 'M' ? 0.15 : 0.4);
        fill(t.nose, a - 0.012, b + 0.008, 0.4);
        fill(t.b1, a, b, 130);
        // the nose opens before the consonant and shuts after it: vowels next to it sound a little through it
        if (before?.phone.type === 'VOWEL') fill(t.nose, a - 0.055, a - 0.012, 0.35);
        if (after?.phone.type === 'VOWEL') fill(t.nose, b + 0.008, b + 0.035, 0.3);
        break;
      case 'TAP':
        on(strength * 0.32);
        fill(t.closed, a, b, 0.4);
        break;
      case 'BREATH': {
        const between = before && before.phone.type === 'VOWEL' && voicedNext;
        fill(t.breath, a, b, 0.4 * strength * (whisper ? 1.5 : 1));
        fill(t.b1, a, b, 350);
        if (between && !whisper) fill(t.voice, a, b, 0.4);
        // the voice comes in while the breath still flows
        fill(t.breath, b, b + 0.025, 0.4 * strength);
        break;
      }
      case 'FRICATIVE': {
        if (phone.voiced && !whisper) {
          const strongHiss = s.phone === 'Z' || s.phone === 'ZH';
          // at the end of a phrase the voice gives out before the hiss
          const until = after ? b : a + s.seconds * 0.55;
          fill(t.voice, a, until, strength * (strongHiss ? 0.3 : 0.42));
          fill(t.closed, a, until, strongHiss ? 0.6 : 0.35);
        }
        hiss(a - 0.012, s.seconds + 0.02, Math.min(0.035, s.seconds * 0.4), after ? 0.025 : s.seconds * 0.55);
        break;
      }
      case 'STOP':
      case 'AFFRICATE': {
        const free = released(s);
        if (phone.voiced && !whisper && before) {
          // a shut mouth still leaks: a voiced closure is dull, not silent
          fill(t.voice, a, free, 0.34);
          fill(t.closed, a, free, 0.75);
        }
        if (phone.kind === 'AFFRICATE') {
          hiss(free, s.open + 0.012, 0.006, 0.03);
          break;
        }
        // a stop before another one is not let go
        if (
          after?.phone.type === 'CONSONANT' &&
          (after.phone.kind === 'STOP' || after.phone.kind === 'AFFRICATE')
        )
          break;
        let bands: Band[] | undefined;
        if (s.phone === 'K' || s.phone === 'G') {
          const f2 = (seams[i] ?? seams[i - 1] ?? NEUTRAL)[1];
          const [low, high] = phone.hiss!.bands;
          bands = [[f2 * 1.08, low[1], 0], high];
        }
        const lasts = { P: 0.012, B: 0.007, T: 0.018, D: 0.008, K: 0.03, G: 0.018 }[s.phone as 'P'];
        const weak = !after ? -4 : after.phone.type === 'CONSONANT' && !after.own ? -5 : 0;
        hiss(free, lasts + 0.006, 0.0004, lasts, weak, bands);
        if (!phone.voiced && s.open > 0.02) {
          // what flows out before the voice comes in: first at the place it was held, then from the throat
          hiss(
            free + 0.004,
            Math.min(0.045, s.open),
            0.004,
            Math.min(0.035, s.open * 0.8),
            weak - (s.phone === 'K' ? 5 : 11),
            bands,
          );
          fill(t.breath, free + 0.004, b, (after ? 0.45 : 0.22) * strength);
          fill(t.b1, free, b, 400);
        }
        break;
      }
    }
  });
  // a breath before the phrases
  line.segments.forEach((s, i) => {
    if (s.phone || !i || i === segments.length - 1 || s.seconds < 0.26) return;
    const long = Math.min(0.42, s.seconds * 0.7);
    hisses.push({
      at: s.start + s.seconds - long - 0.02,
      seconds: long,
      bands: [
        [1500, 900, 0],
        [2900, 1500, 0],
        [5200, 4000, -7],
      ],
      high: 700,
      db: -38 + 14 * Math.min(1.1, manner.gasp) + 4 * speaker.breath,
      rise: long * 0.6,
      fall: long * 0.35,
      voiced: false,
    });
  });

  // ---------------------------------------------------------------- the voice itself
  smoothen(t.f1, 6);
  smoothen(t.f2, 7);
  smoothen(t.f3, 7);
  smoothen(t.b1, 8);
  smoothen(t.nose, 9);
  smoothen(t.damped, 5);
  smoothen(t.closed, 5);
  smoothen(t.voice, 5);
  smoothen(t.breath, 5);
  const wave = rng.range(0, 1);
  for (let k = 0; k < n; k++) {
    const time = k / TRACK_RATE;
    const level = levelAt(time);
    const x = time * MELODY_RATE;
    const m = Math.min(melody.length - 2, Math.floor(x));
    const lift = melody[m] + (melody[m + 1] - melody[m]) * Math.min(1, x - m);
    const shiver =
      manner.tremble * Math.sin(2 * Math.PI * (manner.trembles * time + wave) + Math.sin(time * 2.1));
    t.pitch[k] = Math.max(45, Math.min(900, speaker.pitch * 2 ** ((manner.pitch + lift + shiver) / 12)));
    // a mouth opens further for a high voice: the first resonance never lies below the pitch
    t.f1[k] = Math.max(t.f1[k], t.pitch[k] * 1.04);
    // louder where it is higher, laxer where it dies away
    const press = Math.max(-1, Math.min(1.2, lift / 9));
    const quiver = 1 + 0.25 * manner.tremble * Math.sin(2 * Math.PI * (manner.trembles * time + wave + 0.2));
    t.voice[k] *= level * (1 + 0.25 * press) * quiver;
    t.breath[k] *= 0.35 + 0.65 * level;
    t.rd[k] = 0.72 + 1.25 * speaker.breath - 0.75 * manner.tense - 0.25 * press + 0.5 * (1 - level);
  }
  return { tracks: t, hisses };
}

/** A running mean over 2·r + 1 values, twice. */
function smoothen(x: Float32Array, r: number): void {
  const n = x.length;
  const from = new Float64Array(n + 1);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) from[i + 1] = from[i] + x[i];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - r);
      const b = Math.min(n, i + r + 1);
      x[i] = (from[b] - from[a]) / (b - a);
    }
  }
}
