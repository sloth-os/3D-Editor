import type { Vec3 } from '../math/types';
import type { ScriptBeat } from './beats';
import { EACH_OTHER, type DeedWay, type ScriptDeed } from './deeds';
import { isSun } from './outlook';
import type { ScriptLine } from './scenes';
import { headNoun } from './script-words';
import type { PerformGoals } from './perform-goals';
import { fitsWords, isSeat, markCalled } from './stage-marks';
import {
  flat,
  middle,
  wrap,
  yawTo,
  type ActTarget,
  type LookAct,
  type PerformStage,
  type PerformThing,
  type Player,
} from './perform-stage';

/*
 * What people look at in a scene. Eyes are never idle: somebody looks at one thing until something else draws them -
 * whoever speaks, whoever moves, a thing the script shows or a line names - and lets go of it on the way elsewhere.
 */

/** How far beside the way they face somebody still looks with the eyes and the head alone (radians). */
export const TURNS_FROM = 1.05;
/** Farther beside than this nobody looks who cannot turn, or is on the way (radians). */
const REACHES = 1.75;
const ON_THE_WAY = 1.1;
/** Looks shorter than this are none (frames). */
const SHORTEST = 5;
/** Seconds after which somebody notices what another does. */
const NOTICES_S = 0.35;
/** Seconds of a glance. */
const GLANCE_S = 0.9;
/** How much of the way to what they look at the head takes; the eyes do the rest. */
const HEAD_SHARE = 0.75;
/** Seconds eyes and head need to something near by, and more for what is far from where they looked (at 1 radian). */
const TURNS_S = 0.2;
const FARTHER_S = 0.4;
/** Where the words go on to the next thing to look at: 'at the lamp, then at her'. */
const THEN_AT =
  /,?\s*\b(?:and\s+then|then|and)\s+(?=(?:(?:back|up|down|over|out|away)\s+)*(?:at|to|towards?)\s)|,\s*(?=(?:at|to|towards?)\s)/i;
const AT = /\b(?:at|to|towards?|from)\s/gi;

/** What draws the eye of whoever is near it with nothing else to do. */
const DRAWS = [
  'fire',
  'fireplace',
  'campfire',
  'stove',
  'candle',
  'aquarium',
  'television',
  'screen',
  'window',
];
/** What is over everybody's heads. */
const SKY =
  /^(?:sky|stars?|moon|sun|clouds?|ceiling|air|thunder|lightning|rain|snow|snowflakes?|comet|rainbow)$/i;
const DOWN = /^(?:floor|ground|feet|shoes|toes)$/i;
/** What one looks out of, not at. */
const OUT_OF = /^(?:windows?|portholes?|balcony|railings?)$/i;
/** So near to a mark somebody is at it, and so far off its farthest side is what is all round somebody (m). */
const AT_MARK_M = 0.8;
const ROUND_M = 1.2;
/** Nobody bends the head back so far for what only is there (radians over the level). */
const OVERHEAD = 0.75;
/** So long after something was shown the eyes go back to what they were at (s). */
const LINGERS_S = 1;
const FAR = /^(?:horizon|distance|sea|valley|road)$/i;
/** A line that shows something: 'There they are!', 'Look at that!'. */
const SHOWS =
  /^\W*(?:(?:oh|hey|and|wow)\W+)?(?:there\b|look\b(?!\s+(?:after|for|like))|over there\b|see\b.*!)/i;

/** Where in a line somebody shows something (0…1), null when they do not. */
function showsAt(line: string): number | null {
  let at = 0;
  for (const sentence of line.split(/(?<=[.!?…])\s+/)) {
    if (SHOWS.test(sentence) && !/^\W*look\W+at\s+(?:me|you|him|her)\b/i.test(sentence))
      return at / Math.max(1, line.length);
    at += sentence.length + 1;
  }
  return null;
}

const same = (a: ActTarget, b: ActTarget): boolean =>
  a.type === 'WHO'
    ? b.type === 'WHO' && a.who === b.who
    : a.type === 'OBJECT'
      ? b.type === 'OBJECT' && a.id === b.id
      : b.type === 'POINT' && Math.hypot(...a.at.map((v, i) => v - b.at[i])) < 0.2;

export class PerformGaze {
  /** What the scene last showed or spoke of, that is no person. */
  private topic: ActTarget | null = null;

  constructor(
    private readonly s: PerformStage,
    private readonly goals: PerformGoals,
  ) {}

  /** How far beside the way they face somebody sees at a frame what goes about, null when they look at no such thing. */
  astray(p: Player, frame: number): number | null {
    const t = p.look?.target;
    const box = t?.type === 'OBJECT' ? t.moves?.(frame) : null;
    const at = box && middle(box);
    return !at || flat(at, p.at) < 0.3 ? null : wrap(yawTo(p.at, at) - p.yaw);
  }

  /** How far a target is beside the way somebody faces (radians), null where it is not known. */
  beside(p: Player, t: ActTarget, yaw = p.yaw, from: Readonly<Vec3> = p.at): number | null {
    const at = this.s.pointOf(t);
    return !at || flat(at, from) < 0.3 ? null : wrap(yawTo(from, at) - yaw);
  }

  /**
   * Eyes and head on something from a frame on, until something else; `until`: a glance, then back to what it was.
   * The answer: how far somebody on their feet has to turn for it (radians), 0 when the head does.
   */
  look(
    p: Player,
    target: ActTarget,
    from: number,
    text: string,
    o: { until?: number; turns?: boolean } = {},
  ): number {
    const off = this.beside(p, target) ?? 0;
    const turns = !!o.turns && p.stance === 'stand' && Math.abs(off) > TURNS_FROM;
    if (!turns && Math.abs(off) > REACHES) return 0;
    const was = p.look;
    if (was && same(was.target, target) && was.from <= from) {
      p.sees = target;
      return turns ? off : 0;
    }
    if (was) this.end(p, from);
    // a glance that was to last longer is over
    for (const a of this.s.acts)
      if (a.type === 'LOOK' && a.who === p.b.who && a.from < from && a.to > from) a.to = from;
    const act: LookAct = {
      type: 'LOOK',
      who: p.b.who,
      from,
      to: this.s.o.times.end + 1,
      text,
      target,
      head: HEAD_SHARE,
    };
    this.s.acts.push(act);
    p.look = act;
    p.sees = target;
    if (o.until !== undefined) {
      if (was) this.look(p, was.target, Math.max(from + SHORTEST, o.until), was.text);
      else this.end(p, Math.max(from + SHORTEST, o.until));
    }
    return turns ? off : 0;
  }

  /** Lets go of what somebody looks at. */
  end(p: Player, frame: number): void {
    const act = p.look;
    p.look = null;
    if (!act) return;
    if (frame - act.from < SHORTEST) this.s.acts.splice(this.s.acts.indexOf(act), 1);
    else act.to = frame;
  }

  /** Somebody goes a way: what lies beside or behind it they let go of, and take up again at its end. */
  goes(
    p: Player,
    from: number,
    start: Readonly<Vec3>,
    points: readonly Vec3[],
    to: string,
  ): ActTarget | null {
    const other = this.s.players.get(to);
    if (other && other !== p) {
      this.look(p, { type: 'WHO', who: to }, from, p.look?.text ?? '', { turns: true });
      return null;
    }
    const act = p.look;
    if (!act) return null;
    const ahead = [start, ...points];
    const beside = ahead.slice(1).some((q, i) => {
      if (flat(q, ahead[i]) < 0.2) return false;
      const yaw = yawTo(ahead[i], q);
      return [ahead[i], q].some((at) => Math.abs(this.beside(p, act.target, yaw, at) ?? 0) > ON_THE_WAY);
    });
    if (!beside) return null;
    this.end(p, from);
    return act.target;
  }

  /**
   * What they look at where they have come to (`to`, the script's words for it): out of a window, else at what they
   * looked at before they went, or at whom they are with now.
   */
  arrives(p: Player, frame: number, back: ActTarget | null, text: string, to = ''): void {
    const word = headNoun(to);
    const out = OUT_OF.test(word) && (!p.look || this.inHand(p, p.look.target)) ? this.outOf(p, word) : null;
    if (out) {
      this.look(p, { type: 'POINT', at: out, what: to }, frame, text);
      return;
    }
    if (p.look) {
      if (Math.abs(this.beside(p, p.look.target) ?? 0) > REACHES) this.end(p, frame);
      return;
    }
    // what is in the hand has been looked at
    if (!back || this.inHand(p, back)) return;
    if (Math.abs(this.beside(p, back) ?? 0) < TURNS_FROM + 0.4) this.look(p, back, frame, text);
  }

  private inHand(p: Player, t: ActTarget): boolean {
    return t.type === 'OBJECT' && p.holds?.act.thing === t.id;
  }

  /** Past what they hold up, to where it shines: out of the window they are at, else far ahead. */
  past(p: Player, from: number, text: string): void {
    if (p.look && !this.inHand(p, p.look.target)) return;
    const at = this.outOf(p, 'window') ?? this.s.ahead(p, 30, 0);
    this.look(p, { type: 'POINT', at, what: 'ahead' }, from, text);
  }

  /** What people look at when a scene begins. */
  begin(p: Player, frame: number): void {
    // what is all round them (the panes of a lamp room) has no middle to look at
    const round = (t: PerformThing): boolean => [0, 1].every((i) => t.min[i] < p.at[i] && t.max[i] > p.at[i]);
    const near = DRAWS.flatMap((word) => this.s.things(word, p.at).slice(0, 1))
      .filter((t) => !round(t))
      .map((t) => ({ t, at: middle(t) }))
      .filter(({ at }) => flat(at, p.at) < 3.2 && Math.abs(wrap(yawTo(p.at, at) - p.yaw)) < 1.2);
    const first = this.s.o.scene.parts.find((x) => x.type === 'LINE');
    const speaks = first?.type === 'LINE' && first.line.speaker === p.b.who;
    const mate = this.s
      .others(p)
      .filter((x) => x.b.frame === null && Math.abs(wrap(yawTo(p.at, x.at) - p.yaw)) < 1.3)
      .sort((a, b) => flat(a.at, p.at) - flat(b.at, p.at))[0];
    const together = mate && flat(mate.at, p.at) < 2;
    if (near[0] && !speaks && !(together && p.stance === 'stand')) {
      const { t, at } = near[0];
      this.look(p, this.thingAt(t, at, t.label), frame, '');
    } else if (mate && (together || speaks)) this.look(p, { type: 'WHO', who: mate.b.who }, frame, '');
  }

  // --------------------------------------------------------------------------------- what is looked at

  /** What a deed has somebody look at one after the other: 'at the lamp, then at her', 'from the boat to the lamp'. */
  targetsOf(p: Player, d: ScriptDeed, b: ScriptBeat): ActTarget[] {
    const first = this.targetOf(p, d, b);
    const ways = d.ways.filter((w) => w.how === 'to' || w.how === 'from');
    let k = 0;
    const seen = d.rest.split(THEN_AT).flatMap((part): DeedWay[] => {
      const own = ways.slice(k, (k += part.match(AT)?.length ?? 0));
      const [a, z] = own;
      // the first of each part; what comes after it says more about it: 'at the lamp at the window'
      if (a?.how === 'from') return z?.how === 'to' ? [a, z] : [];
      return a ? [a] : [];
    });
    if (k !== ways.length || seen.length < 2) return first ? [first] : [];
    const all: ActTarget[] = [];
    for (const w of seen) {
      const t = this.atEndOf(p, w, b);
      if (t && !(all.length && same(all[all.length - 1], t))) all.push(t);
    }
    return all.length > 1 ? all : first ? [first] : [];
  }

  /** Whom or what a way leads the eyes to. */
  private atEndOf(p: Player, w: DeedWay, b: ScriptBeat): ActTarget | null {
    if (w.who) return { type: 'WHO', who: w.who };
    return w.where
      ? this.thingTarget(p, b.about && /^its?\b/i.test(w.where) ? b.about : w.where, w.how)
      : null;
  }

  /** What a deed is about, as something to look at. */
  targetOf(p: Player, d: ScriptDeed, b: ScriptBeat): ActTarget | null {
    if (d.ways.some((w) => w.where === EACH_OTHER) || d.object === EACH_OTHER) {
      const other = this.s.partnerOf(p);
      return other && { type: 'WHO', who: other.b.who };
    }
    for (const w of d.ways) {
      // 'looks up from the book': not at it any more
      if (w.how === 'from' || (w.how === 'with' && !w.who)) continue;
      const hit = this.atEndOf(p, w, b);
      if (hit) return hit;
    }
    if (d.partner) return { type: 'WHO', who: d.partner };
    const what = d.object || (/\bit\b/i.test(d.rest) ? b.about : '');
    return what ? this.thingTarget(p, what, 'to') : null;
  }

  /** Where somebody was told to look: at somebody, 'away' from whom they are with, 'down', 'up', or at a thing. */
  toldTarget(p: Player, what: string): ActTarget | null {
    if (what === 'down') return { type: 'POINT', at: this.s.ahead(p, 0.9, -1), what };
    if (what === 'up') return { type: 'POINT', at: this.s.ahead(p, 2, 0.9), what };
    if (what !== 'away') return this.thingTarget(p, what, 'to');
    const other = this.s.partnerOf(p);
    const toThem = other ? wrap(yawTo(p.at, other.at) - p.yaw) : 0;
    // to the side where the other is not, as far as a head goes without the body
    const yaw = p.yaw + (toThem > 0 ? -0.75 : 0.75);
    const eyes = (p.floor ?? p.at[2]) + this.s.eyes(p) - 0.25;
    return { type: 'POINT', at: [p.at[0] + 2 * Math.sin(yaw), p.at[1] - 2 * Math.cos(yaw), eyes], what };
  }

  thingTarget(p: Player, what: string, how: string): ActTarget | null {
    const word = headNoun(what);
    const known = this.s.players.get(word.toUpperCase());
    if (known && known !== p) return { type: 'WHO', who: known.b.who };
    const thing = this.inSight(p, this.s.things(what, p.at), what);
    // nobody looks at the boat they are on
    if (thing?.id && thing.id === p.b.aboard) return null;
    const out = this.outOf(p, word, thing);
    if (out) return { type: 'POINT', at: out, what };
    if (thing) return this.thingAt(thing, middle(thing), what);
    const { sun } = this.s.o;
    if (sun && isSun(word))
      return { type: 'POINT', at: this.s.ahead(p, 0, 0).map((v, i) => v + 40 * sun[i]) as Vec3, what };
    if (SKY.test(word)) return { type: 'POINT', at: this.s.ahead(p, 4, 3.2), what };
    if (DOWN.test(word)) return { type: 'POINT', at: this.s.ahead(p, 0.9, -1), what };
    const mark = this.goals.markNamed(p, word, false);
    if (mark) return { type: 'POINT', at: [mark.at[0], mark.at[1], mark.at[2] + 0.9 * p.b.height], what };
    return how === 'to' && FAR.test(word) ? { type: 'POINT', at: this.s.ahead(p, 30, 0), what } : null;
  }

  /** Of several that are called so the first; who cannot turn looks at one they see: the window before them. */
  private inSight(p: Player, all: readonly PerformThing[], what: string): PerformThing | undefined {
    const [first] = all;
    if (!first || p.stance === 'stand') return first;
    const sees = (t: PerformThing): boolean => {
      const at = middle(t);
      return flat(at, p.at) < 0.3 || Math.abs(wrap(yawTo(p.at, at) - p.yaw)) < REACHES;
    };
    const fits = fitsWords(first.label, what);
    return all.find((t) => fitsWords(t.label, what) === fits && sees(t)) ?? first;
  }

  /** A thing as something to look at: eyes follow what goes about. */
  thingAt(t: PerformThing, at: Vec3, what: string): ActTarget {
    if (!t.id) return { type: 'POINT', at, what };
    return { type: 'OBJECT', id: t.id, at, what, ...(t.moves && { moves: t.moves }) };
  }

  /**
   * Where somebody looks who is at the mark of what a word names, or has it all round them: to where the mark faces
   * (out of the window), else to its nearest side; null for what is elsewhere.
   */
  private outOf(p: Player, word: string, t?: PerformThing): Vec3 | null {
    const eyes = (p.floor ?? p.at[2]) + this.s.eyes(p);
    const ahead = (yaw: number): Vec3 => [p.at[0] + 3 * Math.sin(yaw), p.at[1] - 3 * Math.cos(yaw), eyes];
    const mark = this.s.o.marks.find(
      (m) => !isSeat(m) && markCalled(m, word) === 2 && flat(m.at, p.at) < AT_MARK_M,
    );
    if (mark && OUT_OF.test(word)) return ahead(mark.yaw);
    if (!t) return null;
    const sides = [
      { off: p.at[0] - t.min[0], yaw: -Math.PI / 2 },
      { off: t.max[0] - p.at[0], yaw: Math.PI / 2 },
      { off: p.at[1] - t.min[1], yaw: 0 },
      { off: t.max[1] - p.at[1], yaw: Math.PI },
    ].sort((a, b) => a.off - b.off);
    if (!(sides[0].off > 0.05 && (sides[3].off > ROUND_M || t.moves))) return null;
    // no higher than it is: at the lights in the grass, at the rug
    const [x, y, z] = ahead(sides[0].yaw);
    return [x, y, Math.min(z, Math.max(t.max[2], t.floor))];
  }

  // ----------------------------------------------------------------------------- what draws the eyes

  /**
   * Others see what somebody does: whoever is not busy looking at something the script says turns the eyes there. The
   * answer: who has to turn the body for it, from which frame on and how far (radians).
   */
  noticed(
    by: Player,
    crew: readonly Player[],
    from: number,
    to: number,
    text: string,
  ): { p: Player; at: number; off: number }[] {
    const later = this.s.frames(NOTICES_S);
    return this.s.others(by).flatMap((p, i) => {
      if (crew.includes(p) || p.stance === 'lie' || p.free > from + later) return [];
      if (to - from < later + SHORTEST) return [];
      const at = from + later + 3 * i;
      const off = this.look(p, { type: 'WHO', who: by.b.who }, at, text, { turns: true });
      return off ? [{ p, at, off }] : [];
    });
  }

  /**
   * A thing does something by itself, a sound comes from it: everybody who is there looks while it does, unless they
   * had to bend their head back for it.
   */
  shown(what: string, from: number, to: number, text: string): boolean {
    let some = false;
    [...this.s.players.values()].forEach((p, i) => {
      if (!p.here || p.stance === 'lie') return;
      const target = this.thingTarget(p, what, 'at');
      if (!target) return;
      this.topic = target;
      const at = this.s.pointOf(target);
      const up = at ? Math.atan2(at[2] - (p.floor ?? p.at[2]) - this.s.eyes(p), flat(at, p.at)) : 0;
      if (up > OVERHEAD) return;
      some = true;
      const until = to + this.s.frames(LINGERS_S);
      this.look(p, target, from + this.s.frames(NOTICES_S) + 4 * i, text, { turns: true, until });
    });
    return some;
  }

  /** Something the script has somebody look at. */
  sees(target: ActTarget): void {
    if (target.type !== 'WHO') this.topic = target;
  }

  /** Frames eyes and head take from what somebody looks at to something else: longer the farther it is. */
  private turning(p: Player, to: ActTarget): number {
    const { s } = this;
    const eyes: Vec3 = [p.at[0], p.at[1], (p.floor ?? p.at[2]) + s.eyes(p)];
    const [a, b] = [p.look?.target, to].map((t) => {
      const at = t && s.pointOf(t);
      if (!at) return null;
      const other = t.type === 'WHO' ? s.players.get(t.who) : undefined;
      const way = [at[0], at[1], other ? (other.floor ?? at[2]) + s.eyes(other) : at[2]];
      const by = way.map((v, i) => v - eyes[i]);
      const long = Math.hypot(...by);
      return long > 0.05 ? by.map((v) => v / long) : null;
    });
    const angle = a && b ? Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) : 0;
    return s.frames(TURNS_S + FARTHER_S * Math.min(1, angle));
  }

  /** Who speaks looks at whom they speak to, and for a moment at what they speak of. */
  speaks(p: Player, listener: Player | null, l: ScriptLine, from: number, to: number): void {
    const { s } = this;
    const you: ActTarget | null = listener && { type: 'WHO', who: listener.b.who };
    const long = to - from;
    const shows = this.topic ? showsAt(l.text) : null;
    if (shows !== null) {
      const at = from + Math.round(shows * long);
      if (you && shows > 0.15) this.look(p, you, from - 5, l.text);
      this.look(p, this.topic!, at - 6, l.text);
      if (you && to - at > s.frames(2)) this.look(p, you, at + Math.round(0.6 * (to - at)), l.text);
      return;
    }
    // there with the first word, but not before they have seen what they looked at
    if (you) {
      const soon = from - s.frames(TURNS_S);
      const seen = (p.look?.from ?? -Infinity) + s.frames(GLANCE_S);
      this.look(p, you, Math.min(soon, Math.max(from - this.turning(p, you), seen)), l.text);
    }
    if (long < s.frames(1.6)) return;
    const named = this.namedIn(p, l.text);
    if (named) {
      const at = from + Math.round(named.share * long);
      this.topic = named.target;
      this.look(p, named.target, at, l.text, { until: at + s.frames(GLANCE_S) });
    } else if (listener && long > s.frames(4.5)) {
      // in a long line the eyes leave the other for a moment
      const side = l.index % 2 ? 0.6 : -0.6;
      const eyes = (p.floor ?? p.at[2]) + s.eyes(p) - 0.35;
      const a = yawTo(p.at, listener.at) + side;
      const at: Vec3 = [p.at[0] + 2 * Math.sin(a), p.at[1] - 2 * Math.cos(a), eyes];
      const start = from + Math.round(0.45 * long);
      const until = start + s.frames(GLANCE_S);
      this.look(p, { type: 'POINT', at, what: 'aside' }, start, l.text, { until });
    }
  }

  /** The first thing of the set a line names, and where in the line. */
  private namedIn(p: Player, line: string): { target: ActTarget; share: number } | null {
    const re = /\b(?:the|that|this|these|those|your|my|our|his|her)\s+([\p{L}'’-]+(?:\s+[\p{L}'’-]+)?)/giu;
    for (const m of line.matchAll(re)) {
      const [first, second] = m[1].split(/\s+/);
      for (const word of second ? [`${first} ${second}`, first] : [first]) {
        if (word.length < 3) continue;
        const [thing] = this.s.things(word, p.at);
        if (!thing) continue;
        const target = this.thingAt(thing, middle(thing), word);
        if (Math.abs(this.beside(p, target) ?? 0) > TURNS_FROM + 0.3) return null;
        return { target, share: Math.min(0.7, m.index / Math.max(1, line.length)) };
      }
    }
    return null;
  }
}
