import { firstTurnTime } from '../desk/characters/gait';
import type { Vec3 } from '../math/types';
import { joinMixes } from '../desk/characters/gait-styles';
import { paceOfStyles } from './manner';
import { presenceOf, type ScenePresence } from './going';
import { PerformGaze, TURNS_FROM } from './perform-gaze';
import { PerformGoals } from './perform-goals';
import {
  flat,
  headingOf,
  middle,
  PerformStage,
  wrap,
  yawTo,
  type Act,
  type ActTarget,
  type BodyStance,
  type Goal,
  type PerformInput,
  type PerformThing,
  type Player,
} from './perform-stage';
import { besideSeat, firstWay, type InTheWay, type StageWay } from './ways';

/*
 * What bodies do in a scene: they walk, turn, sit down, get up, come and go.
 *
 * Time comes first: the picture is cut, and what is said keeps its place. A walk that does not fit goes faster,
 * then begins nearer where the picture is cut anyway, and only then ends later. Whoever leaves walks on until the
 * picture is cut, as far as there is ground.
 */

/** Faster than this one runs (m/s, by the root of the height over 1.7 m). */
const RUNS = 2.2;
/** The most the picture shows of a way when it is cut where they set off: of one to something they do there, else (s). */
const SHOWN_S = 1.6;
const WAY_S = 4;
/** A walk goes this much faster when time is short, before anything else gives. */
const HURRIES = 1.35;
/** Seconds to set off and to come to a stand. */
const SETS_OFF = 0.55;
/** Whoever is out before the picture is cut goes slower, down to this share, and sets off later, up to so long (s). */
const LINGERS = 0.6;
const LINGERS_S = 1.2;
/** So far behind what they follow somebody keeps (shares of their height), looked at anew so often (s). */
const BEHIND_M = 0.8;
const FOLLOWS_S = 0.17;
/** Whoever goes after something this soon after a walk has not stopped in between; and goes on so long after the cut (s). */
const GOES_ON_S = 0.5;
const PAST_CUT_S = 0.4;
/** A way shorter than this is none: they look after it (m). */
const STEPS_M = 0.5;
/** Steps in which the way on is looked at (m). */
const ONWARD_M = 0.4;

/** Where what goes about is gets looked at anew after so many frames, and nobody turns farther at once (radians). */
const SIGHT_EVERY = 4;
const MOST_AT_ONCE = 2.6;

/** Seconds of getting down and up. */
const STANCE_SECONDS: Readonly<Record<BodyStance, number>> = {
  stand: 1.1,
  sit: 1.6,
  ground: 1.6,
  kneel: 1.1,
  crouch: 0.8,
  lie: 2.2,
};

/** The frames somebody has for something. */
export interface ActTime {
  from: number;
  to: number;
  /** Frames of what they do where they go: the feet have so much less. */
  rest?: number;
}

/** How fast somebody walks without a word about it (m/s). */
export const walks = (p: Player): number => 1.25 * Math.sqrt(p.b.height / 1.7);

export class PerformMoves {
  protected readonly s: PerformStage;
  protected readonly goals: PerformGoals;
  protected readonly gaze: PerformGaze;
  protected readonly presence: ScenePresence;
  /** The part of the scene at hand, by its place. */
  protected part = 0;
  /** What whoever walks to a seat looked at before. */
  private back: ActTarget | null = null;

  constructor(protected readonly o: PerformInput) {
    this.s = new PerformStage(o);
    this.goals = new PerformGoals(this.s);
    this.gaze = new PerformGaze(this.s, this.goals);
    this.presence = presenceOf(o.scene);
  }

  protected frames(seconds: number): number {
    return this.s.frames(seconds);
  }

  /** The frame at which the script next needs somebody's body, after the part at hand; `lines`: also to speak. */
  protected needed(who: string, lines: boolean): number {
    const { scene, times } = this.o;
    for (const p of scene.parts.slice(this.part + 1)) {
      if (p.type === 'LINE') {
        if (lines && p.line.speaker === who) return times.lines[p.line.index].from;
        continue;
      }
      const b = p.beat;
      if ((b.by === who || b.with.includes(who)) && b.deeds.length)
        return times.beats[scene.beats.indexOf(b)].from;
    }
    return times.end + 1;
  }

  private inTheWay(p: Player): InTheWay[] {
    return this.s.others(p).map((x) => ({ at: x.at, radius: x.b.radius }));
  }

  // ------------------------------------------------------------------------------------ going

  /** Walks somebody to a goal in the time there is; the answer: why not. */
  protected walk(p: Player, goal: Goal, t: ActTime, v: number, text: string, verb: string): string | null {
    const { who } = p.b;
    const { room } = this.o;
    const [near] = goal.places;
    const there =
      !!near && p.stance === 'stand' && !goal.seat && flat(near, p.at) < (goal.exact ? 0.05 : 0.3);
    if (there && !goal.out) {
      const yaw = goal.yaw(p.at);
      if (yaw !== null) this.turn(p, yaw, t.from, text);
      return null;
    }
    // nobody saw them get there: the way begins where it is best begun
    const begins = p.stance === 'stand' && this.s.unseen(who, t.from) ? goal.from : undefined;
    const starts = begins
      ? [begins, p.at]
      : p.stance === 'stand' || p.floor === null
        ? [p.at]
        : besideSeat(room, p.at, p.yaw, p.floor, p.b);
    const route = there
      ? { from: p.at, to: p.at, way: { points: [], length: 0 } as StageWay }
      : goal.places.length
        ? firstWay(room, starts.length ? starts : [p.at], goal.places, p.b, this.inTheWay(p))
        : null;
    if (!route) {
      const [at] = goal.places;
      if (!at) return `there is no room at ${goal.what || 'that place'}`;
      if (!this.s.unseen(who, t.from)) return `there is no free way to ${goal.what || 'that place'}`;
      this.put(p, t.from, at, goal.yaw(at) ?? p.yaw, text);
      return goal.out ? this.gone(p, p.free, text) : null;
    }
    let { points, length } = route.way;
    let start = route.from;
    // nobody sees the way: they are there
    const soft = this.needed(who, true);
    const hard = Math.max(this.needed(who, false), t.from + 1);
    const seen = this.s.lastSeen(who, t.from);
    if (!this.s.seen(who, t.from) && seen <= t.from && !this.seesBefore(who, t.from, soft)) {
      this.put(p, t.from, route.to, goal.yaw(route.to) ?? headingOf(start, points, p.yaw), text);
      return goal.out ? this.gone(p, p.free, text) : null;
    }
    const up = p.stance === 'stand' ? 0 : this.frames(STANCE_SECONDS.stand);
    const down = goal.seat ? this.frames(STANCE_SECONDS.sit + 0.6) : 0;
    /** The time there is for the feet: up to what comes next, and the end of what the picture shows. */
    const room_ = Math.max(t.to, Math.min(soft, hard)) - t.from - up - down - (t.rest ?? 0);
    let off = SETS_OFF + (goal.backwards ? 0 : this.turnsIn(p, start, points));
    const time = (speed: number, metres = length) => this.frames(metres / speed + off);
    // somebody slow, by habit or as they feel, takes longer for it
    v *= p.b.person ? paceOfStyles(joinMixes(p.b.habit, p.feels)) : 1;
    let speed = v;
    // whoever leaves is cut away from on the way
    if (!goal.out) {
      if (time(v) > room_)
        speed = Math.min(HURRIES * v, Math.max(v, length / Math.max(0.2, room_ / this.s.fps - off)));
      // the picture is cut where they set off: it finds them on the way
      const shown = Math.min(room_ / this.s.fps - SETS_OFF, t.rest ? SHOWN_S : WAY_S);
      const most = Math.max(1.2, speed * Math.max(0.4, shown));
      if (most < length - 0.5 && this.s.unseen(who, t.from)) {
        const cut = along(start, points, length - most);
        points = cut.after;
        start = cut.at;
        length = most;
        this.put(p, t.from, start, yawTo(start, points[0]), text);
        off = SETS_OFF;
      } else {
        if (start === begins) {
          this.put(p, t.from, start, yawTo(start, points[0] ?? route.to), text);
          off = SETS_OFF;
        }
        this.s.hurried += Math.max(0, time(v) - time(speed));
      }
    }
    if (p.stance !== 'stand') this.rise(p, t.from, text, start);
    let from = Math.max(t.from, p.free);
    if (goal.out) {
      const until = Math.max(seen, from + 1);
      // out of the door, else straight on
      const yaw = goal.yaw(p.at) ?? headingOf(start, points, p.yaw);
      const last = points[points.length - 1] ?? start;
      const more = ((until - from) / this.s.fps - off) * speed - length;
      const on = this.onward(p, last, yaw, more);
      points = [...points, ...on.points];
      length += on.length;
      if (!points.length) return this.gone(p, Math.min(until, from + this.frames(1)), text);
      if (from + time(speed) < until) {
        speed = Math.min(
          speed,
          Math.max(LINGERS * speed, length / Math.max(0.2, (until - from) / this.s.fps - off)),
        );
        from += Math.min(this.frames(LINGERS_S), Math.max(0, until - from - time(speed)));
      }
    }
    const to = from + time(speed);
    const back = goal.backwards ? null : this.gaze.goes(p, from, start, points, goal.what);
    this.along(p, { from, to, text, start, points, length, verb, off, backwards: goal.backwards });
    p.seat = goal.seat ? goal : null;
    if (goal.out) return this.gone(p, Math.min(to, Math.max(seen, from + 1)), text);
    if (goal.seat) {
      this.back = back;
      return null;
    }
    const yaw = goal.yaw(p.at);
    if (yaw !== null && Math.abs(wrap(yaw - p.yaw)) > (goal.exact ? 0.06 : 0.35)) this.turn(p, yaw, to, text);
    this.gaze.arrives(p, to, back, text, goal.what);
    return null;
  }

  /** What somebody needs to turn into a way before the first step (s). */
  private turnsIn(p: Player, start: Readonly<Vec3>, points: readonly Vec3[]): number {
    const first = points.find((q) => flat(q, start) > 0.05);
    const by = first ? Math.abs(wrap(yawTo(start, first) - p.yaw)) : 0;
    return firstTurnTime(p.b.person ? 'humanoid' : 'quadruped', p.b.height, by);
  }

  /** Puts somebody on a way: the act, and where they are and what they can do once it is over. */
  private along(
    p: Player,
    w: Pick<Extract<Act, { type: 'WALK' }>, 'from' | 'to' | 'text' | 'start' | 'points' | 'length'> & {
      verb: string;
      /** What of the time goes for setting off, turning into the way and stopping (s). */
      off?: number;
      backwards?: boolean;
    },
  ): void {
    const { from, to, start, points } = w;
    const speed = w.length / Math.max(0.05, (to - from) / this.s.fps - (w.off ?? SETS_OFF));
    const style = p.b.person && !w.backwards ? joinMixes(p.manner, p.feels) : {};
    const act: Act = {
      type: 'WALK',
      who: p.b.who,
      from,
      to,
      text: w.text,
      start,
      points,
      length: w.length,
      speed,
      gait: !style.skip && speed > RUNS * Math.sqrt(p.b.height / 1.7) ? 'run' : 'walk',
      ...(Object.keys(style).length ? { style } : {}),
      clip: /^(?:sneak|creep|tiptoe)$/.test(w.verb) ? 'sneak' : '',
      ...(w.backwards ? { backwards: true } : {}),
    };
    this.s.acts.push(act);
    this.s.enough.set(act, Math.min(to, from + this.frames(WAY_S)));
    p.before = [...start];
    p.way = { points, from, to };
    p.at = [...points[points.length - 1]] as Vec3;
    if (!w.backwards) p.yaw = headingOf(start, points, p.yaw);
    p.floor = null;
    p.stance = 'stand';
    p.free = to;
    p.seat = null;
  }

  /**
   * Goes after something that goes about by itself, some steps behind it, eyes on it, as long as nothing else needs
   * them and the picture shows it, and on past the cut. Who comes to it on foot does not stop before: it is one way.
   * What stays near enough they only look at. The answer: why not.
   */
  protected follow(
    p: Player,
    thing: PerformThing,
    t: ActTime,
    v: number,
    text: string,
    verb: string,
  ): string | null {
    const { who } = p.b;
    const { fps } = this.s;
    this.gaze.look(p, this.gaze.thingAt(thing, middle(thing), thing.label), t.from, text);
    if (p.stance !== 'stand') this.rise(p, t.from, text);
    const next = this.needed(who, true);
    const until = Math.min(
      next > this.o.times.end ? Infinity : Math.max(t.to, next),
      this.s.lastSeen(who, t.from) + this.frames(PAST_CUT_S),
    );
    const before = this.comesFrom(p, t.from, text);
    const start = [...p.at] as Vec3;
    const step = this.frames(FOLLOWS_S);
    const sets = this.frames(SETS_OFF / 2);
    const points: Vec3[] = [];
    let [at, length, to, waits] = [start, 0, 0, 0];
    for (let f = before?.to ?? Math.max(t.from, p.free) + sets; f + step <= until - sets; f += step) {
      const box = thing.moves?.(f + step);
      if (!box) break;
      const aim = middle(box);
      const far = Math.min(flat(aim, at) - BEHIND_M * p.b.height, (HURRIES * v * step) / fps);
      if (far < 0.04) {
        waits += step;
        continue;
      }
      const next = this.stepTo(p, at, yawTo(at, aim), far);
      if (!next) break;
      length += flat(at, next);
      points.push(next);
      [at, to] = [next, f + step];
    }
    if (length < STEPS_M) return null;
    to += sets;
    const last = points.length - 1;
    const ground = points.filter((_q, i) => i === last || i % 3 === 2);
    // (as long as it does not stay where they come to it, and has them stand and watch)
    if (before && waits <= this.frames(GOES_ON_S)) {
      // nor do they turn to where they would have stood
      for (const a of this.bodyFrom(who, before)) this.s.acts.splice(this.s.acts.indexOf(a), 1);
      this.along(p, {
        from: before.from,
        to,
        text,
        start: before.start,
        points: [...before.points, ...ground],
        length: before.length + length,
        verb,
        off: (before.to - before.from) / fps - before.length / before.speed,
      });
      this.s.enough.set(this.s.acts.at(-1)!, Math.min(to, before.to + this.frames(WAY_S)));
      return null;
    }
    // it drifts slower than anybody walks: they watch it go before they go after it
    const least = this.frames(length / (LINGERS * v) + SETS_OFF);
    const from = Math.max(t.from, p.free, to - least);
    this.along(p, { from, to, text, start, points: ground, length, verb });
    return null;
  }

  /** The walk of the same sentence somebody has just ended, with nothing but a turn after it; null without one. */
  private comesFrom(p: Player, frame: number, text: string): Extract<Act, { type: 'WALK' }> | null {
    const walk = this.s.acts.findLast((a) => a.who === p.b.who && a.type === 'WALK');
    if (walk?.type !== 'WALK' || walk.text !== text || walk.backwards) return null;
    if (this.bodyFrom(p.b.who, walk).some((a) => a !== walk && a.type !== 'TURN')) return null;
    return frame - p.free <= this.frames(GOES_ON_S) && flat(walk.points.at(-1)!, p.at) < 0.01 ? walk : null;
  }

  /** What somebody's body does from an act on. */
  private bodyFrom(who: string, from: Act): Act[] {
    return this.s.acts
      .slice(this.s.acts.indexOf(from))
      .filter((a) => a.who === who && a.type !== 'LOOK' && a.type !== 'CARRY' && a.type !== 'FACE');
  }

  /** A step towards a way to face, a little beside it where something is in the way; null when there is none. */
  private stepTo(p: Player, at: Readonly<Vec3>, yaw: number, step: number): Vec3 | null {
    const { room } = this.o;
    const slim = { ...p.b, radius: 0.8 * p.b.radius };
    for (const off of [0, 0.35, -0.35, 0.75, -0.75, 1.2, -1.2]) {
      const a = yaw + off;
      const [x, y] = [at[0] + Math.sin(a) * step, at[1] - Math.cos(a) * step];
      const z = room.stand(x, y, at, 0.3);
      if (z === null || room.taken([x, y, z], a, slim) || this.s.taken([x, y, z], p.b, p)) continue;
      if (room.barred?.(at, [x, y, z], p.b.height)) continue;
      return [x, y, z];
    }
    return null;
  }

  /** The way on from where a way ends, straight or nearly so, as far as there is room and up to so many metres. */
  private onward(p: Player, from: Readonly<Vec3>, yaw: number, metres: number): StageWay {
    const { room } = this.o;
    const slim = { ...p.b, radius: 0.8 * p.b.radius };
    let best: StageWay = { points: [], length: 0 };
    if (metres < ONWARD_M) return best;
    for (const off of [0, 0.3, -0.3, 0.7, -0.7, 1.1, -1.1]) {
      const a = yaw + off;
      const points: Vec3[] = [];
      let at: Vec3 = [...from];
      let length = 0;
      while (length < metres - 0.05) {
        const step = Math.min(ONWARD_M, metres - length);
        const [x, y] = [at[0] + Math.sin(a) * step, at[1] - Math.cos(a) * step];
        const z = room.stand(x, y, at, 0.3);
        if (z === null || room.taken([x, y, z], a, slim) || this.s.taken([x, y, z], p.b, p)) break;
        if (room.barred?.(at, [x, y, z], p.b.height)) break;
        at = [x, y, z];
        length += step;
        points.push(at);
      }
      // every third place is enough for the ground
      if (length > best.length + ONWARD_M)
        best = { points: points.filter((_p, i) => i === points.length - 1 || i % 3 === 2), length };
      if (best.length >= metres - 0.05) break;
    }
    return best;
  }

  /** Whether the picture shows somebody between two frames. */
  private seesBefore(who: string, from: number, to: number): boolean {
    return this.o.times.shots.some((s) => s.end >= from && s.start < to && (s.all || s.who.includes(who)));
  }

  /** Puts somebody elsewhere at a frame. */
  protected put(p: Player, frame: number, at: Readonly<Vec3>, yaw: number, text: string): void {
    this.s.acts.push({
      type: 'CUT',
      who: p.b.who,
      from: frame,
      to: frame,
      text,
      at: [...at],
      yaw,
      floor: null,
      stance: 'stand',
      shown: true,
    });
    Object.assign(p, { at: [...at], yaw, floor: null, stance: 'stand', free: frame, way: null });
  }

  /** They have left: unseen from a frame on. */
  private gone(p: Player, frame: number, text: string): null {
    if (this.s.seen(p.b.who, frame) && this.s.seen(p.b.who, frame - 1) && frame <= this.o.times.end)
      this.s.leave(text, frame, `${p.b.who} is out while the picture still shows the place: cut away there`);
    this.s.acts.push({
      type: 'CUT',
      who: p.b.who,
      from: frame,
      to: frame,
      text,
      at: p.at,
      yaw: p.yaw,
      floor: null,
      stance: 'stand',
      shown: false,
    });
    p.here = false;
    this.gaze.end(p, frame);
    // the others look after them for a moment
    for (const x of this.s.others(p))
      if (x.look?.target.type === 'WHO' && x.look.target.who === p.b.who) this.gaze.end(x, frame + 14);
    return null;
  }

  protected turn(p: Player, yaw: number, frame: number, text: string): void {
    const by = Math.abs(wrap(yaw - p.yaw));
    if (by < 0.1) return;
    const to = frame + this.frames(0.3 + by * 0.18);
    this.s.acts.push({ type: 'TURN', who: p.b.who, from: frame, to, text, yaw });
    p.yaw = wrap(yaw);
    p.free = Math.max(p.free, to);
  }

  // ------------------------------------------------------------------------------------- stance

  /** Brings somebody into a stance, at a place when one is named; the answer: why not. */
  protected settle(
    p: Player,
    stance: BodyStance,
    goal: Goal | null,
    t: ActTime,
    text: string,
    sudden = false,
  ): string | null {
    if (stance === 'sit') {
      if (p.stance === 'sit' && (!goal?.seat || flat(goal.seat.at, p.at) < 0.8)) return null;
      const near = goal?.places[0];
      const seat = goal?.seat
        ? goal
        : goal?.low
          ? null
          : near
            ? this.goals.nearestSeat(p, near, 2)
            : (p.seat ?? this.goals.nearestSeat(p, p.at, 6));
      if (!seat?.seat) stance = 'ground';
      else {
        const far = Math.min(...seat.places.map((q) => flat(q, p.at)));
        if (far > 0.35 || p.stance !== 'stand') {
          const why = this.walk(p, seat, t, walks(p), text, 'walk');
          if (why) return why;
        }
        this.sitDown(p, seat.seat, Math.max(t.from, p.free), text);
        return null;
      }
    }
    const far = goal && !goal.seat ? Math.min(...goal.places.map((q) => flat(q, p.at))) : 0;
    if (goal && Number.isFinite(far) && far > (goal.low ? 0.45 : 1.2)) {
      const why = this.walk(p, goal, t, walks(p), text, 'walk');
      if (why) return why;
    }
    if (stance === p.stance) return null;
    if (stance === 'stand') {
      this.rise(p, Math.max(t.from, p.free), text, undefined, sudden);
      return null;
    }
    const from = Math.max(t.from, p.free);
    const to = from + this.frames(STANCE_SECONDS[stance]);
    const floor = p.floor ?? p.at[2];
    this.s.acts.push({
      type: 'STANCE',
      who: p.b.who,
      from,
      to,
      turned: from,
      text,
      stance,
      was: p.stance,
      at: p.at,
      yaw: p.yaw,
      floor,
    });
    p.stance = stance;
    p.floor = floor;
    p.free = to;
    return null;
  }

  protected sitDown(p: Player, s: NonNullable<Goal['seat']>, frame: number, text: string): void {
    const by = Math.abs(wrap(s.yaw - p.yaw));
    const turned = by < 0.2 ? frame : frame + this.frames(0.25 + 0.17 * by);
    const to = turned + this.frames(STANCE_SECONDS.sit);
    this.s.acts.push({
      type: 'STANCE',
      who: p.b.who,
      from: frame,
      to,
      turned,
      text,
      stance: s.stance,
      was: p.stance,
      at: s.at,
      yaw: s.yaw,
      floor: s.floor,
    });
    Object.assign(p, { at: [...s.at], yaw: s.yaw, floor: s.floor, stance: s.stance, free: to });
    this.gaze.arrives(p, to - this.frames(0.5), this.back ?? this.partnerTarget(p), text);
    this.back = null;
  }

  /** Gets somebody on their feet, at `at` when they sat on something. */
  protected rise(p: Player, frame: number, text: string, at?: Readonly<Vec3>, sudden = false): void {
    if (p.stance === 'stand') return;
    const floor = p.floor ?? p.at[2];
    const feet =
      at ?? (p.stance === 'sit' ? besideSeat(this.o.room, p.at, p.yaw, floor, p.b)[0] : null) ?? p.at;
    const from = Math.max(frame, p.free);
    const to = from + this.frames(STANCE_SECONDS.stand);
    this.s.acts.push({
      type: 'STANCE',
      who: p.b.who,
      from,
      to,
      turned: from,
      text,
      stance: 'stand',
      was: p.stance,
      sudden,
      at: [feet[0], feet[1], floor],
      yaw: p.yaw,
      floor,
    });
    Object.assign(p, { at: [feet[0], feet[1], floor], floor: null, stance: 'stand', free: to });
  }

  // ------------------------------------------------------------------------------------- eyes

  /** Eyes and head on something; the body too, when it is beside or behind them and they are free to turn. */
  protected look(p: Player, target: ActTarget, from: number, text: string, o: { until?: number } = {}): void {
    const off = this.gaze.look(p, target, from, text, { ...o, turns: p.free <= from + 2 });
    if (off) this.turnsBy(p, off, from, text);
  }

  /** The body follows the eyes, nearly as far as they went. */
  protected turnsBy(p: Player, off: number, frame: number, text: string): void {
    this.turn(p, wrap(p.yaw + off - Math.sign(off) * 0.25), frame + 2, text);
  }

  /**
   * Whoever has the eyes on something that goes about turns after it, up to a frame: from when the head alone reaches it
   * no longer, to where it is once they have turned.
   */
  protected keepsSight(p: Player, until: number): void {
    if (!p.look || !p.here || p.stance !== 'stand') return;
    const { text } = p.look;
    for (let f = Math.max(p.free, p.look.from); f < until; f = Math.max(f + SIGHT_EVERY, p.free)) {
      const off = this.gaze.astray(p, f);
      if (off === null || Math.abs(off) <= TURNS_FROM) continue;
      const turned = f + this.frames(0.7);
      if (turned > until) return;
      const later = this.gaze.astray(p, turned) ?? off;
      // round the way it went, not the other
      const way = Math.sign(off);
      this.turnsBy(p, Math.sign(later) === way ? later : way * MOST_AT_ONCE, f, text);
    }
  }

  protected partnerTarget(p: Player): ActTarget | null {
    const other = this.s.partnerOf(p);
    return other && { type: 'WHO', who: other.b.who };
  }
}

/** Cuts a way after so many metres. */
function along(
  start: Readonly<Vec3>,
  points: StageWay['points'],
  metres: number,
): { at: Vec3; before: Vec3[]; after: Vec3[] } {
  let rest = metres;
  let p = start;
  for (let i = 0; i < points.length; i++) {
    const l = Math.hypot(...([0, 1, 2].map((k) => points[i][k] - p[k]) as Vec3));
    if (rest <= l) {
      const at = [0, 1, 2].map((k) => p[k] + ((points[i][k] - p[k]) * rest) / (l || 1)) as Vec3;
      return { at, before: [...points.slice(0, i), at], after: points.slice(i) };
    }
    rest -= l;
    p = points[i];
  }
  const at = [...points[points.length - 1]] as Vec3;
  return { at, before: [...points], after: [at] };
}
