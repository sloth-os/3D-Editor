import { VISEMES, type SpeechCue, type Viseme } from '../doc/film-types';
import type { Keyframe } from '../doc/types';
import {
  EXPRESSIONS,
  FACE_CONTROLS,
  FACE_CONTROL_NAMES,
  bothSides,
  expressionValues,
  faceChannels,
  parseControl,
  visemeControls,
  type ExpressionName,
  type FaceControl,
} from './face-controls';
import type { FaceMeasures } from './face-measures';

/*
 * The acting of a face over time: a list of events (an expression, keyed controls, a blink, a line of
 * speech, a stretch of idling) and the curves they come to. The list is what is kept; the curves are
 * made from the whole of it each time, so that a line said while laughing still closes the lips and a
 * blink closes the eye from wherever the lids are.
 */

/** An expression comes in, is held (null: until the next one) and goes back to rest. */
export interface ExpressionEvent {
  type: 'expression';
  frame: number;
  name: ExpressionName;
  amount: number;
  in: number;
  hold: number | null;
  out: number;
}

/** Controls that have these values at the frame. */
export interface KeyEvent {
  type: 'key';
  frame: number;
  values: Record<string, number>;
  /** Frames before it in which the face leaves what it did. */
  blend: number;
}

/** The eyes are shut at `frame`, and for `shut` frames after it. */
export interface BlinkEvent {
  type: 'blink';
  frame: number;
  close: number;
  shut: number;
  open: number;
  side?: 'L' | 'R';
}

/** A line: mouth shapes at whole frames, the lead on the sound taken off already. */
export interface SpeechEvent {
  type: 'speech';
  frame: number;
  end: number;
  /** Frame, index of the viseme (VISEMES), strength. */
  cues: [number, number, number][];
  /** How far the brows go along with stressed words. */
  brows: number;
  /** The sound it belongs to. */
  sound?: string;
}

/** Signs of life in a face that does nothing else: blinks, darts of the eyes, breath. */
export interface IdleEvent {
  type: 'idle';
  frame: number;
  end: number;
  seed: number;
  fps: number;
  /** Blinks a minute. */
  blinks: number;
  /** Size of the eyes' darts, 1 = usual. */
  darts: number;
  /** Depth of the breath, 1 = usual. */
  breath: number;
  /** Only these frames of it are left: the rest of the stretch belongs to others now. */
  cut?: [from: number, to: number];
}

/** The frames an idle is seen in. */
export const idleRange = (e: IdleEvent): [from: number, to: number] => e.cut ?? [e.frame, e.end];

export type FaceEvent = ExpressionEvent | KeyEvent | BlinkEvent | SpeechEvent | IdleEvent;

const EPS = 1e-6;

/** 0 → 1 with a flat start and end, as an auto-clamped Bezier key goes. */
const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** A value over time by its knots, even between them, held before the first and after the last. */
class Line {
  readonly t: number[] = [];
  readonly v: number[] = [];
  /** 1: a knot at what is being aimed at, 0: one on the way out of it. */
  private readonly aim: (0 | 1)[] = [];

  constructor(private readonly rest = 0) {}

  /** Number of knots up to and at `t`. */
  private upTo(t: number): number {
    let [a, b] = [0, this.t.length];
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.t[m] <= t + EPS) a = m + 1;
      else b = m;
    }
    return a;
  }

  at(t: number): number {
    const n = this.t.length;
    if (!n) return this.rest;
    const i = this.upTo(t);
    if (i === 0) return this.rest;
    if (i === n) return this.v[n - 1];
    const [a, b] = [this.t[i - 1], this.t[i]];
    return this.v[i - 1] + (this.v[i] - this.v[i - 1]) * smooth((t - a) / (b - a));
  }

  /** Adds a knot at the end, or changes the last one. */
  push(t: number, v: number, aim: 0 | 1 = 1): void {
    const n = this.t.length;
    if (n && t < this.t[n - 1] + EPS) {
      this.v[n - 1] = v;
      this.aim[n - 1] = aim;
      return;
    }
    this.t.push(t);
    this.v.push(v);
    this.aim.push(aim);
  }

  /** What comes after `t` goes; the line stands at its value there. */
  cut(t: number): number {
    const now = this.at(t);
    const n = this.upTo(t);
    this.t.length = n;
    this.v.length = n;
    this.aim.length = n;
    this.push(t, now);
    return now;
  }

  /** The same line between two frames alone: where it is cut on its way, it has every frame of the way. */
  within(from: number, to: number): Line {
    const out = new Line(this.rest);
    if (!this.t.length) return out;
    const inside = this.t.filter((t) => t > from && t < to);
    const [first, last] = [inside[0] ?? to, inside.at(-1) ?? to];
    const ways = (a: number, b: number) =>
      this.at(a) === this.at(b) ? [a] : Array.from({ length: Math.ceil(b - a) }, (_, i) => a + i);
    for (const t of new Set([...ways(from, first), ...inside, ...ways(last, to), to]))
      out.push(t, this.at(t));
    return out;
  }

  /** The value at `t` is `v`, reached over `blend` frames, and stays so for as long as what was aimed at would have. */
  set(t: number, v: number, blend: number): void {
    const later = this.upTo(t);
    const tail = this.t.slice(later).map((x, i) => [x, this.v[later + i], this.aim[later + i]] as const);
    const from = t - blend;
    const last = this.upTo(t - EPS * 4);
    if (!last || this.t[last - 1] < from - EPS) this.cut(from);
    else {
      this.t.length = last;
      this.v.length = last;
      this.aim.length = last;
    }
    this.push(t, v);
    for (const [x, y, aim] of tail) this.push(x, aim ? v : y, aim);
  }
}

/** How far an expression overshoots what it settles at. */
const OVERSHOOT = 0.05;
const SETTLE = 4;
/** Frames the parts of the face are early (−) or late (+) by when it changes: eyes and brows lead the mouth. */
const lagOf = (c: FaceControl, name: string): number =>
  c.mouth ? 1 : name.startsWith('brow') || name.startsWith('eyes') ? -1 : 0;

const CLOSING = new Set<Viseme>(['MBP', 'FV']);
const VOWELS = new Set<Viseme>(['AI', 'E', 'O', 'U']);
/** How much of an expression's hold on the mouth is left while it speaks. */
const LEFT_IN_SPEECH: Readonly<Record<string, number>> = {
  smile: 0.65,
  frown: 0.65,
  mouthSide: 0.55,
  upperLip: 0.35,
  jawSide: 0.6,
  jawOut: 0.5,
  jawOpen: 0.2,
  press: 0,
  pucker: 0.1,
};
/** Controls that part the lips: none of them is on while the lips close. */
const PARTS_LIPS = new Set(['jawOpen', 'upperLip', 'lowerLip', 'mouthO', 'stretch', 'sneer', 'tongueOut']);
/** Rounding and width reach over to the neighbours of a sound. */
const SPILLS = ['mouthO', 'pucker', 'stretch.L', 'stretch.R'] as const;

/**
 * Mouth shapes of a sound at whole frames: `lead` frames ahead of it, none closer than two frames,
 * with those that close the lips never left out.
 */
export function speechFrames(
  cues: readonly SpeechCue[],
  o: { start: number; fps: number; lead: number; speed?: number },
): [number, number, number][] {
  const out: [number, number, number][] = [];
  const weight = (v: number) => (CLOSING.has(VISEMES[v]) ? 2 : VOWELS.has(VISEMES[v]) ? 1 : 0);
  for (const c of [...cues].sort((a, b) => a.time - b.time)) {
    const f = Math.round(o.start + (c.time * o.fps) / (o.speed ?? 1) - o.lead);
    const cue: [number, number, number] = [
      f,
      VISEMES.indexOf(c.viseme),
      Math.min(1, Math.max(0, c.strength)),
    ];
    const last = out[out.length - 1];
    if (last && last[1] === cue[1] && last[1] !== VISEMES.indexOf('MBP')) {
      last[2] = Math.max(last[2], cue[2]);
      continue;
    }
    if (!last || f - last[0] >= 2) out.push(cue);
    else if (weight(cue[1]) > weight(last[1])) {
      // the more telling shape takes the place, unless that brings it too near the one before
      const before = out[out.length - 2];
      out[out.length - 1] = before && f - before[0] < 2 ? [before[0] + 2, cue[1], cue[2]] : cue;
    } else if (weight(last[1]) === 2 && weight(cue[1]) > 0) out.push([last[0] + 2, cue[1], cue[2]]);
  }
  return out;
}

interface SpeechLines {
  /** How far speech has the mouth, 0…1. */
  own: Line;
  /** How far the lips are being closed. */
  closing: Line;
  /** How far they are rounded. */
  round: Line;
  controls: Map<string, Line>;
  brows: Line;
}

/** Curves of the mouth over a line, each sound coloured by those next to it. */
function speechLines(e: SpeechEvent): SpeechLines {
  const { cues } = e;
  const shapes = cues.map(([, v, s]) => bothSides(visemeControls(VISEMES[v], s)));
  const names = new Set(shapes.flatMap((s) => [...s.keys()]));
  if (names.has('mouthO')) names.add('pucker');
  const lines: SpeechLines = {
    own: new Line(),
    closing: new Line(),
    round: new Line(),
    controls: new Map([...names].map((n) => [n, new Line()])),
    brows: new Line(),
  };
  if (!cues.length) return lines;
  const first = cues[0][0];
  lines.own.push(first - 4, 0);
  lines.own.push(first, 1);
  for (const l of [lines.closing, lines.round, ...lines.controls.values()]) l.push(first - 4, 0);
  let stressed = -Infinity;
  cues.forEach(([f, v, s], i) => {
    const kind = VISEMES[v];
    const next = i + 1 < cues.length ? cues[i + 1][0] : Math.max(e.end, f + 3);
    const [p, n] = [shapes[i - 1], shapes[i + 1]];
    const close = CLOSING.has(kind);
    /** The shape is held until two frames before the next one, a vowel relaxing meanwhile. */
    const until = close ? Math.min(f + 1, next - 1) : next - 2;
    for (const [name, line] of lines.controls) {
      let x = shapes[i].get(name) ?? 0;
      const near = (c: string) => Math.max(p?.get(c) ?? 0, n?.get(c) ?? 0);
      const around = near(name);
      if (close) {
        // closed lips push forward next to a rounded sound, and stay closed
        if (name === 'pucker') x = Math.max(x, 0.3 * Math.max(around, near('mouthO')));
      } else if ((SPILLS as readonly string[]).includes(name) && !VOWELS.has(kind) && kind !== 'REST')
        x = Math.max(x, 0.45 * around);
      if (name === 'jawOpen' && !close && kind !== 'REST') x = Math.max(x, 0.4 * around);
      line.push(f, x);
      if (until > f + EPS) line.push(until, VOWELS.has(kind) ? 0.85 * x : x);
    }
    const rounded = (k: number) =>
      Math.min(1, (shapes[k]?.get('pucker') ?? 0) + (shapes[k]?.get('mouthO') ?? 0));
    const round = kind === 'REST' ? 0 : Math.max(rounded(i), 0.4 * Math.max(rounded(i - 1), rounded(i + 1)));
    lines.round.push(f, round);
    if (until > f + EPS) lines.round.push(until, round);
    lines.closing.push(f, close ? 1 : 0);
    if (until > f + EPS) lines.closing.push(until, close ? 1 : 0);
    // a stressed vowel lifts the brows a little, not every one of them
    if (e.brows > 0 && VOWELS.has(kind) && s >= 0.7 && f - stressed >= 14) {
      const louder = cues.slice(Math.max(0, i - 3), i + 4).every((c) => c[2] <= s + EPS);
      if (louder) {
        stressed = f;
        lines.brows.push(f - 3, 0);
        lines.brows.push(f, 0.34 * s * e.brows);
        lines.brows.push(f + 3, 0.22 * s * e.brows);
        lines.brows.push(f + 9, 0);
      }
    }
  });
  const end = Math.max(e.end, cues[cues.length - 1][0] + 3);
  for (const l of lines.controls.values()) l.push(end, 0);
  lines.closing.push(end, 0);
  lines.round.push(end, 0);
  lines.own.push(cues[cues.length - 1][0] + 1, 1);
  lines.own.push(end + 3, 0);
  return lines;
}

/** A number of 0…1 from integers: the same for the same ones. */
export function faceChance(seed: number, n: number): number {
  let h = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(n | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

interface IdleLines {
  blinks: BlinkEvent[];
  x: Line;
  y: Line;
  breath: Line;
}

/** What is left of a stretch of idling. */
function idleLines(e: IdleEvent): IdleLines {
  const all = wholeIdle(e);
  if (!e.cut) return all;
  const [from, to] = e.cut;
  return {
    blinks: all.blinks.filter((b) => b.frame >= from && b.frame <= to),
    x: all.x.within(from, to),
    y: all.y.within(from, to),
    breath: all.breath.within(from, to),
  };
}

/** What a stretch of idling comes to: irregular, and the same for the same seed. */
function wholeIdle(e: IdleEvent): IdleLines {
  const out: IdleLines = { blinks: [], x: new Line(), y: new Line(), breath: new Line() };
  const { fps, seed } = e;
  let k = 0;
  const chance = () => faceChance(seed, ++k);
  if (e.blinks > 0) {
    const mean = (60 / e.blinks) * fps;
    let f = e.frame + mean * (0.25 + 0.6 * chance());
    while (f < e.end - 8) {
      const b = blinkAt(Math.round(f), fps, chance() < 0.3 ? 1 : 0);
      out.blinks.push(b);
      // now and then twice in a row
      if (chance() < 0.14 && f + b.open + b.close + 6 < e.end - 8)
        out.blinks.push(blinkAt(Math.round(f + b.shut + b.open + b.close + 1), fps, 0));
      f += mean * (0.4 + 1.2 * chance());
    }
  }
  if (e.darts > 0) {
    out.x.push(e.frame, 0);
    out.y.push(e.frame, 0);
    let f = e.frame + fps * (0.3 + chance());
    while (f < e.end - 6) {
      const home = chance() < 0.38;
      const way = chance() * 2 - 1;
      const x = home ? 0 : Math.sign(way) * (0.05 + 0.13 * Math.abs(way)) * e.darts;
      const y = home ? 0 : (chance() - 0.55) * 0.16 * e.darts;
      const at = Math.round(f);
      for (const [line, v] of [
        [out.x, x],
        [out.y, y],
      ] as const) {
        line.push(at, line.at(at));
        line.push(at + 2, v);
      }
      f += fps * (0.35 + 2.3 * chance() ** 1.6);
    }
    for (const line of [out.x, out.y]) {
      line.push(e.end - 2, line.at(e.end - 2));
      line.push(e.end, 0);
    }
  }
  if (e.breath > 0) {
    let f = e.frame;
    out.breath.push(f, 0);
    for (;;) {
      const period = fps * (3.3 + 1.3 * chance());
      if (f + period > e.end) break;
      const deep = (0.75 + 0.4 * chance()) * e.breath;
      out.breath.push(Math.round(f + 0.4 * period), deep);
      out.breath.push(Math.round(f + 0.88 * period), 0);
      out.breath.push(Math.round(f + period), 0);
      f = Math.round(f + period);
    }
  }
  return out;
}

/** An ordinary blink: quick to close, slower to open. */
export function blinkAt(frame: number, fps: number, shut = 0, slow = 1): BlinkEvent {
  const k = (fps / 24) * slow;
  return {
    type: 'blink',
    frame,
    close: Math.max(1, Math.round(2 * k)),
    shut: Math.max(0, Math.round(shut * k)),
    open: Math.max(1, Math.round(4 * k)),
  };
}

const blinkLevel = (b: BlinkEvent, t: number): number => {
  if (t <= b.frame - b.close || t >= b.frame + b.shut + b.open) return 0;
  if (t < b.frame) return smooth((t - b.frame + b.close) / b.close);
  if (t <= b.frame + b.shut) return 1;
  return 1 - smooth((t - b.frame - b.shut) / b.open);
};

/** Names of the controls with their sides: 'smile.L', 'jawOpen', … */
const SIDED_NAMES: readonly string[] = FACE_CONTROL_NAMES.flatMap((n) =>
  FACE_CONTROLS[n].sided ? [`${n}.L`, `${n}.R`] : [n],
);
const controlOf = (name: string): FaceControl => FACE_CONTROLS[parseControl(name)!.control];

/** The channel of the breath: how far the chest is lifted, 0…1. */
export const BREATH = 'breath';

/** The controls of a face at any frame, from the events of its track. */
export class FaceTimeline {
  private readonly lines = new Map<string, Line>();
  private readonly speech: { e: SpeechEvent; from: number; to: number; lines: SpeechLines }[] = [];
  private readonly idle: { from: number; to: number; lines: IdleLines }[] = [];
  private readonly blinks: BlinkEvent[] = [];

  constructor(events: readonly FaceEvent[]) {
    const line = (name: string): Line => {
      let l = this.lines.get(name);
      if (!l) this.lines.set(name, (l = new Line()));
      return l;
    };
    const inOrder = events.map((e, i) => ({ e, i })).sort((a, b) => a.e.frame - b.e.frame || a.i - b.i);
    for (const { e } of inOrder)
      switch (e.type) {
        case 'expression': {
          const aim = expressionValues(e.name, e.amount);
          for (const name of new Set([...aim.keys(), ...this.lines.keys()])) {
            const c = controlOf(name);
            const v = aim.get(name) ?? 0;
            const l = line(name);
            const lag = e.in >= 3 ? lagOf(c, name) : 0;
            const from = e.frame + Math.max(0, lag);
            const was = l.cut(from);
            const there = Math.max(from + 1, e.frame + e.in + lag);
            const quick = e.in >= 2 && Math.abs(v - was) > 0.2 && Math.abs(v) > EPS;
            const most = c.min < 0 ? 1.3 : v >= 0 ? 1.3 : 0;
            if (quick) {
              l.push(there, Math.min(most, Math.max(-1.3, v + (v - was) * OVERSHOOT)));
              if (e.hold === null || e.hold >= SETTLE) l.push(there + SETTLE, v);
            } else l.push(there, v);
            if (e.hold !== null) {
              l.push(there + e.hold, v);
              l.push(there + e.hold + Math.max(1, e.out), 0, 0);
            }
          }
          break;
        }
        case 'key':
          for (const [name, v] of bothSides(e.values)) line(name).set(e.frame, v, e.blend);
          break;
        case 'blink':
          this.blinks.push(e);
          break;
        case 'speech': {
          if (!e.cues.length) break;
          const lines = speechLines(e);
          this.speech.push({ e, from: lines.own.t[0], to: lines.own.t[lines.own.t.length - 1], lines });
          break;
        }
        case 'idle': {
          const lines = idleLines(e);
          const [from, to] = idleRange(e);
          this.idle.push({ from, to, lines });
          this.blinks.push(...lines.blinks);
          break;
        }
      }
    this.blinks.sort((a, b) => a.frame - b.frame);
    this.idle.sort((a, b) => a.from - b.from);
  }

  /** The value of a control ('smile.L', 'jawOpen'). */
  at(name: string, t: number): number {
    const { control, side } = parseControl(name)!;
    const c: FaceControl = FACE_CONTROLS[control];
    let v = this.lines.get(name)?.at(t) ?? 0;
    if (control === 'blink') {
      for (const b of this.blinks) if (!b.side || b.side === side) v = Math.max(v, blinkLevel(b, t));
      return Math.min(1, v);
    }
    if (control === 'eyesX' || control === 'eyesY') {
      for (const { from, to, lines } of this.idle)
        if (t >= from && t <= to) v += (control === 'eyesX' ? lines.x : lines.y).at(t);
      return Math.min(1, Math.max(-1, v));
    }
    if (c.mouth || control === 'sneer' || control === 'browRaise')
      for (const { from, to, lines } of this.speech) {
        if (t < from || t > to) continue;
        if (control === 'browRaise') {
          v += lines.brows.at(t);
          continue;
        }
        const own = lines.own.at(t);
        const left = control === 'sneer' ? 1 : (LEFT_IN_SPEECH[control] ?? 0.3);
        const shut = PARTS_LIPS.has(control) ? 1 - lines.closing.at(t) : 1;
        const said = lines.controls.get(name)?.at(t) ?? 0;
        // rounded lips cannot smile
        const wide = control === 'smile' || control === 'stretch' || control === 'frown';
        const kept = v * left * shut * (wide ? 1 - 0.75 * lines.round.at(t) : 1);
        // a smile makes a sound wider, it does not add to the opening
        v = v * (1 - own) + own * (control === 'jawOpen' ? Math.max(kept, said) : Math.min(1.1, kept + said));
      }
    return v;
  }

  /** The frames at which a control's curve needs a key. */
  knots(name: string): number[] {
    const { control, side } = parseControl(name)!;
    const c: FaceControl = FACE_CONTROLS[control];
    const out = [...(this.lines.get(name)?.t ?? [])];
    if (control === 'blink')
      for (const b of this.blinks) {
        if (b.side && b.side !== side) continue;
        out.push(b.frame - b.close, b.frame, b.frame + b.shut, b.frame + b.shut + b.open);
        // it opens fast at first and then slows down
        if (b.open >= 4) out.push(b.frame + b.shut + Math.round(b.open / 2));
      }
    if (control === 'eyesX' || control === 'eyesY')
      for (const { lines } of this.idle) out.push(...(control === 'eyesX' ? lines.x : lines.y).t);
    if (control === 'browRaise') for (const { lines } of this.speech) out.push(...lines.brows.t);
    if (c.mouth || control === 'sneer')
      for (const { lines } of this.speech) {
        const said = lines.controls.get(name);
        const held = this.lines.has(name);
        if (said || held) out.push(...lines.own.t);
        if (said) out.push(...said.t);
        if (held) out.push(...lines.closing.t);
      }
    return out;
  }

  /** Whether any event moves the control. */
  uses(name: string): boolean {
    return this.knots(name).length > 0;
  }

  breath(): { t: number[]; v: number[] } {
    const t: number[] = [];
    const v: number[] = [];
    const add = (x: number, y: number) => {
      if (t.length && x <= t[t.length - 1]) return;
      t.push(x);
      v.push(y);
    };
    /** At rest beside a stretch that was cut in the middle of a breath. */
    const rest = (x: number) => v.length > 0 && v[v.length - 1] !== 0 && add(x, 0);
    for (const { lines } of this.idle) {
      const { breath } = lines;
      if (!breath.t.length) continue;
      if (t.length && breath.t[0] > t[t.length - 1] + 1) rest(t[t.length - 1] + 1);
      if (breath.v[0] !== 0) add(breath.t[0] - 1, 0);
      breath.t.forEach((x, i) => add(x, breath.v[i]));
    }
    if (t.length) rest(t[t.length - 1] + 1);
    return { t, v };
  }

  /** All controls that are not at rest at a frame. */
  values(t: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const name of SIDED_NAMES) {
      const v = this.at(name, t);
      if (Math.abs(v) > EPS) out.set(name, v);
    }
    return out;
  }
}

/** The channels (faceChannels) a control can move. */
function channelsOf(m: FaceMeasures, name: string): Set<string> {
  const c = controlOf(name);
  const out = new Set<string>();
  for (const v of c.min < 0 ? [1, -1] : [1])
    for (const k of faceChannels(m, new Map([[name, v]])).keys()) out.add(k);
  if (name.startsWith('blink')) out.add(`lid_upper.${name.slice(-1)}:y`);
  return out;
}

const roundTo = (v: number, digits: number): number => Math.round(v * 10 ** digits) / 10 ** digits;

/** Leaves out the keys inside a stretch where nothing changes. */
function lean(keys: Keyframe[]): Keyframe[] {
  const near = (a: Keyframe, b: Keyframe) => Math.abs(a.value - b.value) < 1e-5;
  const out = keys.filter(
    (k, i) => !(i && i < keys.length - 1 && near(k, keys[i - 1]) && near(k, keys[i + 1])),
  );
  if (out.length === 2 && near(out[0], out[1])) out.length = 1;
  return out;
}

/** The keys of every channel of a face: shape keys by name, bones as 'jaw:x' (see faceChannels). */
export function bakeFace(m: FaceMeasures, events: readonly FaceEvent[]): Map<string, Keyframe[]> {
  const line = new FaceTimeline(events);
  const times = new Map<string, Set<number>>();
  for (const name of SIDED_NAMES) {
    const knots = line.knots(name);
    if (!knots.length) continue;
    for (const id of channelsOf(m, name)) {
      const all = times.get(id) ?? new Set();
      for (const t of knots) all.add(roundTo(t, 2));
      times.set(id, all);
    }
  }
  const seen = new Map<number, Map<string, number>>();
  const channelsAt = (t: number) => {
    let c = seen.get(t);
    if (!c) seen.set(t, (c = faceChannels(m, line.values(t))));
    return c;
  };
  const out = new Map<string, Keyframe[]>();
  const put = (id: string, keys: Keyframe[]) => {
    const some = lean(keys);
    if (some.some((k) => Math.abs(k.value) > 1e-5)) out.set(id, some);
  };
  for (const id of [...times.keys()].sort())
    put(
      id,
      [...times.get(id)!]
        .sort((a, b) => a - b)
        .map((frame) => ({
          frame,
          value: roundTo(channelsAt(frame).get(id) ?? 0, 5),
          interpolation: 'BEZIER',
        })),
    );
  const breath = line.breath();
  put(
    BREATH,
    breath.t.map((frame, i) => ({ frame, value: roundTo(breath.v[i], 4), interpolation: 'BEZIER' })),
  );
  return out;
}

/** The last frame at which an event does something (Infinity: it stays). */
export function eventEnd(e: FaceEvent): number {
  switch (e.type) {
    case 'expression':
      return e.hold === null ? Infinity : e.frame + e.in + e.hold + e.out + 1;
    case 'key':
      return e.frame;
    case 'blink':
      return e.frame + e.shut + e.open;
    case 'idle':
      return idleRange(e)[1];
    default:
      return e.end;
  }
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** An event as it was stored, or null when it is none. */
export function readFaceEvent(x: unknown): FaceEvent | null {
  if (!x || typeof x !== 'object') return null;
  const e = x as Record<string, unknown>;
  if (!num(e.frame)) return null;
  switch (e.type) {
    case 'expression':
      return typeof e.name === 'string' &&
        Object.hasOwn(EXPRESSIONS, e.name) &&
        num(e.amount) &&
        num(e.in) &&
        num(e.out) &&
        (e.hold === null || num(e.hold))
        ? (x as ExpressionEvent)
        : null;
    case 'key':
      return num(e.blend) &&
        !!e.values &&
        typeof e.values === 'object' &&
        Object.entries(e.values).every(([k, v]) => parseControl(k) && num(v))
        ? (x as KeyEvent)
        : null;
    case 'blink':
      return num(e.close) && num(e.shut) && num(e.open) ? (x as BlinkEvent) : null;
    case 'speech':
      return num(e.end) &&
        num(e.brows) &&
        Array.isArray(e.cues) &&
        e.cues.every((c) => Array.isArray(c) && num(c[0]) && VISEMES[c[1] as number] && num(c[2]))
        ? (x as SpeechEvent)
        : null;
    case 'idle':
      return num(e.end) &&
        num(e.seed) &&
        num(e.fps) &&
        e.fps > 0 &&
        num(e.blinks) &&
        num(e.darts) &&
        num(e.breath) &&
        (e.cut === undefined || (Array.isArray(e.cut) && num(e.cut[0]) && num(e.cut[1])))
        ? (x as IdleEvent)
        : null;
    default:
      return null;
  }
}
