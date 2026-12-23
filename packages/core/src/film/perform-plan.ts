import type { Vec3 } from '../math/types';
import type { ScriptBeat } from './beats';
import { moodOf, type ScriptDeed } from './deeds';
import { DOOR, GOES, goesSomewhere, PerformGoals } from './perform-goals';
import { PerformGaze, TURNS_FROM } from './perform-gaze';
import {
  flat,
  headingOf,
  headNoun,
  middle,
  PerformStage,
  wrap,
  yawTo,
  type Act,
  type ActClip,
  type ActTarget,
  type BodyStance,
  type Goal,
  type NotActed,
  type PerformInput,
  type Player,
} from './perform-stage';
import type { ScriptLine } from './scenes';
import { shotAt, type ScriptTime } from './scene-times';
import { ACT_SECONDS } from './script-words';
import { isCalled } from './stage-marks';
import { besideSeat, firstWay, type InTheWay, type StageWay } from './ways';

/*
 * What the people of a scene do and when, from the script's action and lines and the frames the shots give them:
 * who walks where, sits down, looks at whom, how a line shows in the face, what the hands do. Nothing is written
 * here (perform.ts does it); the plan knows nothing of keys, only of frames, places and names of clips.
 *
 * Time comes first: the picture is cut, and what is said keeps its place. A walk that does not fit goes faster,
 * then begins nearer where the picture is cut anyway, and only then ends later.
 */

/** What the way of going is changed by. */
const MANNERS: readonly [RegExp, number][] = [
  [/\b(?:slow\w*|careful\w*|cautious\w*|hesitant\w*|heav\w+)\b/i, 0.7],
  [/\b(?:quiet\w*|silent\w*|soft\w*|gentl\w*)\b/i, 0.8],
  [/\b(?:quick\w*|fast|swift\w*|hurried\w*|brisk\w*|excited\w*|at once)\b/i, 1.4],
];
/** Faster than this one runs (m/s, by the root of the height over 1.7 m). */
const RUNS = 2.2;
/** A walk goes this much faster when time is short, before anything else gives. */
const HURRIES = 1.35;
/** Seconds to set off and to come to a stand. */
const SETS_OFF = 0.55;

/** Seconds of getting down and up. */
const STANCE_SECONDS: Readonly<Record<BodyStance, number>> = {
  stand: 1.1,
  sit: 1.6,
  ground: 1.6,
  kneel: 1.1,
  crouch: 0.8,
  lie: 2.2,
};
const STANCES: readonly [RegExp, BodyStance][] = [
  [/^(?:sit|perch|settle|seat)$/, 'sit'],
  [/^(?:kneel)$/, 'kneel'],
  [/^(?:crouch|squat)$/, 'crouch'],
  [/^(?:lie|sleep|doze|nap)$/, 'lie'],
  [/^(?:stand|rise|get|wake)$/, 'stand'],
];
/** Going down on a seat by other words: 'sinks into the chair'. */
const DROPS = /^(?:sink|drop|fall|slump|flop|collapse|plop|climb|jump|crawl|slide)$/;
/** What eyes do. */
const LOOKS =
  /^(?:look|watch|stare|gaze|glance|peer|see|notice|spot|study|examine|inspect|face|follow|search|squint|gape|regard|observe|listen)$/;
/** What brings a hand to a thing and keeps it there. */
const TAKES = /^(?:pick|take|grab|lift|hold|carry|catch|snatch|fetch|raise|grasp|seize|get|pull)$/;
const LETS_GO = /^(?:put|drop|throw|give|hand|set|lay|place|toss|hang|release|pass)$/;
/** What others look up for. */
const NOTICED: ReadonlySet<string> = new Set(['MOVE', 'ENTER', 'EXIT', 'HANDLE', 'TOUCH', 'POSE', 'IMPACT']);
/** What makes people start. */
const LOUD =
  /\b(?:bangs?|crash\w*|thunder(?!cloud)\w*|explo\w+|blasts?|slams?|shatters?|smash\w*|gunshots?|booms?)\b/i;
/** Holding somebody. */
const HUGS = /^(?:hug|embrace|hold|cuddle)$/;

/** Shorter lines than this are said without hands (s). */
const HANDS_S = 1.3;
const TOUCH_M = 0.42;
/** Farther than this from a thing one goes to it before one takes it (m). */
const REACH_M = 0.75;

/** Plans the acts of a scene. */
export function planPerformance(o: PerformInput): { acts: Act[]; not: NotActed[] } {
  return new Performance(o).plan();
}

class Performance {
  private readonly s: PerformStage;
  private readonly goals: PerformGoals;
  private readonly gaze: PerformGaze;
  /** The part of the scene at hand, by its place. */
  private part = 0;
  /** What whoever walks to a seat looked at before. */
  private back: ActTarget | null = null;

  constructor(private readonly o: PerformInput) {
    this.s = new PerformStage(o);
    this.goals = new PerformGoals(this.s);
    this.gaze = new PerformGaze(this.s, this.goals);
  }

  plan(): { acts: Act[]; not: NotActed[] } {
    const { scene, times } = this.o;
    for (const p of this.s.players.values()) this.gaze.begin(p, p.b.frame ?? times.start);
    scene.parts.forEach((p, i) => {
      this.part = i;
      if (p.type === 'BEAT') this.beat(p.beat, times.beats[scene.beats.indexOf(p.beat)]);
      else this.line(p.line, times.lines[p.line.index]);
    });
    const acts = this.s.acts.sort((a, b) => a.from - b.from);
    return { acts, not: this.s.not };
  }

  private frames(seconds: number): number {
    return this.s.frames(seconds);
  }

  /** The frame at which the script next needs somebody's body, after the part at hand; `lines`: also to speak. */
  private needed(who: string, lines: boolean): number {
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

  // ------------------------------------------------------------------------------------ the action

  private beat(b: ScriptBeat, t: ScriptTime): void {
    const crew = b.by ? [b.by, ...b.with] : [];
    const players = crew.flatMap((n) => this.s.players.get(n) ?? []);
    if (!players.length) {
      if (b.by) this.s.leave(b.text, t.from, `nobody plays ${b.by}`);
      else this.byItself(b, t);
      return;
    }
    if (!b.deeds.length) return;
    const weights = b.deeds.map((d, i) => (i ? 0.6 : 1) * (ACT_SECONDS[d.kind] ?? 1));
    const all = weights.reduce((x, y) => x + y, 0);
    let at = t.from;
    b.deeds.forEach((d, i) => {
      const last = i === b.deeds.length - 1;
      const to = last ? t.to : at + ((t.to - t.from) * weights[i]) / all;
      const time = { from: Math.round(at), to: Math.round(to), last };
      players.forEach((p, k) => {
        const done = this.deed(p, d, b, time, k ? players[0] : null);
        if (done && !k) this.s.leave(b.text, time.from, done);
      });
      const { free } = players[0];
      if (NOTICED.has(d.kind)) this.gaze.noticed(players[0], players, time.from, Math.max(to, free), b.text);
      // who goes somewhere needs their time, and what follows comes when they are there
      const done = Math.min(free, t.to + this.frames(2));
      at = goesSomewhere(d) && free > time.from ? done : Math.max(to, d.kind === 'FACE' ? to : done);
    });
  }

  /** Something happens that nobody does: whoever is there sees it, and starts at a loud one. */
  private byItself(b: ScriptBeat, t: ScriptTime): void {
    const what = b.subject || b.things[0] || '';
    const seen = b.kind !== 'WAIT' && !!what && this.gaze.shown(what, t.from, b.text);
    if (LOUD.test(b.text))
      for (const p of this.s.players.values()) {
        const clip = p.here && p.stance !== 'lie' ? this.o.clip(p.b.who, 'startle', '', p.stance) : null;
        if (clip && p.free <= t.from + 4) this.play(p, clip, t.from + 2, t.to, b.text, 0.8);
      }
    if (b.kind === 'STATE' || b.kind === 'WAIT' || b.kind === 'SOUND') return;
    const why = seen ? 'they look at it, but it' : what || 'what it tells of';
    this.s.leave(b.text, t.from, `${why} moves by itself: key it, or use an effect`);
  }

  /** Has somebody do one thing; the answer: why not. */
  private deed(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: { from: number; to: number; last: boolean },
    lead: Player | null,
  ): string | null {
    const from = Math.max(t.from, Math.min(p.free, t.to + this.frames(3)));
    if (d.mood) this.feel(p, d.mood, t.from, t.to, b.text);
    if (!d.verb) return null;
    const { verb } = d;
    const at = { ...t, from };
    const drops = DROPS.test(verb) ? this.goals.seatOf(p, d.ways) : null;
    if (drops) return this.settle(p, 'sit', drops, at, b.text);
    const stance = this.stanceOf(p, d);
    if (stance) return this.settle(p, stance, this.goals.goalOf(p, d, b, lead), at, b.text);
    if (d.kind === 'EXIT' && d.ways.some((w) => w.how === 'off')) {
      this.rise(p, at.from, b.text);
      return null;
    }
    if (verb === 'pace') return this.pace(p, at, b.text);
    if (goesSomewhere(d)) return this.go(p, d, b, at, lead);
    if (verb === 'turn' && !d.object) return this.turnsTo(p, d, b, at);
    if (d.kind === 'LOOK' || LOOKS.test(verb)) return this.looks(p, d, b, at);
    if (d.kind === 'TOUCH' && d.partner) return this.touches(p, d, b, at);
    if (d.kind === 'HANDLE') return this.handles(p, d, b, at);
    return this.gesture(p, d, at, b.text);
  }

  // ------------------------------------------------------------------------------------ going

  private inTheWay(p: Player): InTheWay[] {
    return this.s.others(p).map((x) => ({ at: x.at, radius: x.b.radius }));
  }

  private speed(p: Player, d: ScriptDeed): number {
    const manner = MANNERS.find(([re]) => re.test(d.rest))?.[1] ?? 1;
    return (GOES[d.verb] ?? 1.2) * manner * Math.sqrt(p.b.height / 1.7);
  }

  private go(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: { from: number; to: number; last: boolean },
    lead: Player | null,
  ): string | null {
    const leaves = d.kind === 'EXIT' || /^(?:leave|exit)$/.test(d.verb);
    let goal = this.goals.goalOf(p, d, b, lead);
    if (leaves && !(goal && !DOOR.test(goal.what))) goal = this.goals.wayOut(p) ?? goal;
    if (d.kind === 'ENTER' && !goal) goal = this.goals.comesTo(p, this.part);
    if (!goal) {
      const named = d.ways.find((w) => w.where)?.where || d.object;
      if (named) return `there is no '${named}' in the set to go to`;
      goal = this.goals.someSteps(p);
      if (!goal) return 'there is no room to go anywhere';
    }
    if (leaves) goal = { ...goal, out: true };
    // who follows sets off a moment later
    const from = t.from + (lead || d.ways.some((w) => w.how === 'after') ? this.frames(0.3) : 0);
    const why = this.walk(p, goal, { ...t, from }, this.speed(p, d), b.text, d.verb);
    if (why) return why;
    if (goal.seat && /^(?:in|on)$/.test(d.ways.find((w) => w.where)?.how ?? ''))
      this.sitDown(p, goal.seat, p.free, b.text);
    return null;
  }

  /** To and fro. */
  private pace(p: Player, t: { from: number; to: number }, text: string): string | null {
    const home = [...p.at] as Vec3;
    const goal = this.goals.someSteps(p);
    if (!goal) return 'there is no room to pace';
    const v = GOES.pace * Math.sqrt(p.b.height / 1.7);
    const until = Math.min(this.needed(p.b.who, false), this.s.lastSeen(p.b.who, t.from));
    const back: Goal = { places: [home], yaw: () => null, what: '' };
    for (let k = 0; k < 6; k++) {
      if (k && p.free + this.frames(1.6) > Math.max(t.to, until)) break;
      this.walk(
        p,
        k % 2 ? back : goal,
        { from: p.free > t.from ? p.free : t.from, to: until },
        v,
        text,
        'pace',
      );
    }
    return null;
  }

  /** Walks somebody to a goal in the time there is; the answer: why not. */
  private walk(
    p: Player,
    goal: Goal,
    t: { from: number; to: number },
    v: number,
    text: string,
    verb: string,
  ): string | null {
    const { who } = p.b;
    const { room } = this.o;
    const [near] = goal.places;
    if (near && p.stance === 'stand' && !goal.seat && flat(near, p.at) < 0.3) {
      const yaw = goal.yaw(p.at);
      if (yaw !== null) this.turn(p, yaw, t.from, text);
      return goal.out ? this.gone(p, p.free, text) : null;
    }
    const starts =
      p.stance === 'stand' || p.floor === null ? [p.at] : besideSeat(room, p.at, p.yaw, p.floor, p.b);
    const route = goal.places.length
      ? firstWay(room, starts.length ? starts : [p.at], goal.places, p.b, this.inTheWay(p))
      : null;
    if (!route) {
      const [at] = goal.places;
      if (!at) return `there is no room at ${goal.what || 'that place'}`;
      if (!this.s.unseen(who, t.from)) return `there is no free way to ${goal.what || 'that place'}`;
      this.put(p, t.from, at, goal.yaw(at) ?? p.yaw, text);
      return null;
    }
    let { points, length } = route.way;
    let start = route.from;
    // nobody sees the way: they are there
    const soft = this.needed(who, true);
    const hard = Math.max(this.needed(who, false), t.from + 1);
    const seen = this.s.lastSeen(who, t.from);
    if (!this.s.seen(who, t.from) && seen <= t.from && !this.seesBefore(who, t.from, soft)) {
      this.put(p, t.from, route.to, goal.yaw(route.to) ?? headingOf(start, points), text);
      return goal.out ? this.gone(p, p.free, text) : null;
    }
    const up = p.stance === 'stand' ? 0 : this.frames(STANCE_SECONDS.stand);
    const down = goal.seat ? this.frames(STANCE_SECONDS.sit + 0.6) : 0;
    /** The time there is for the feet: up to what comes next, and the end of what the picture shows. */
    const room_ = Math.max(t.to, Math.min(soft, hard)) - t.from - up - down;
    const time = (speed: number, metres = length) => this.frames(metres / speed + SETS_OFF);
    let speed = v;
    if (time(v) > room_)
      speed = Math.min(HURRIES * v, Math.max(v, length / Math.max(0.2, room_ / this.s.fps - SETS_OFF)));
    if (time(speed) > room_ && this.s.unseen(who, t.from)) {
      // the picture is cut where they set off: it finds them on the way
      const most = Math.max(1.2, speed * Math.max(0.4, room_ / this.s.fps - SETS_OFF));
      if (most < length - 0.5) {
        const cut = along(start, points, length - most);
        points = cut.after;
        start = cut.at;
        length = most;
        this.put(p, t.from, start, yawTo(start, points[0]), text);
      }
    }
    if (p.stance !== 'stand') this.rise(p, t.from, text, start);
    const from = Math.max(t.from, p.free);
    const to = from + time(speed);
    const k = Math.sqrt(p.b.height / 1.7);
    const back = this.gaze.goes(p, from, start, points, goal.what);
    this.s.acts.push({
      type: 'WALK',
      who,
      from,
      to,
      text,
      start,
      points,
      length,
      gait: speed > RUNS * k ? 'run' : 'walk',
      clip: /^(?:sneak|creep|tiptoe)$/.test(verb) ? 'sneak' : '',
    });
    p.before = [...start];
    p.way = { points, from, to };
    p.at = [...points[points.length - 1]] as Vec3;
    p.yaw = headingOf(start, points);
    p.floor = null;
    p.stance = 'stand';
    p.free = to;
    if (goal.out) return this.gone(p, to, text);
    if (goal.seat) {
      this.back = back;
      return null;
    }
    const yaw = goal.yaw(p.at);
    if (yaw !== null && Math.abs(wrap(yaw - p.yaw)) > 0.35) this.turn(p, yaw, to, text);
    this.gaze.arrives(p, to, back, text);
    return null;
  }

  /** Whether the picture shows somebody between two frames. */
  private seesBefore(who: string, from: number, to: number): boolean {
    return this.o.times.shots.some((s) => s.end >= from && s.start < to && (s.all || s.who.includes(who)));
  }

  /** Puts somebody elsewhere at a frame. */
  private put(p: Player, frame: number, at: Readonly<Vec3>, yaw: number, text: string): void {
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

  /** They have left: unseen from the end of what the picture shows, at the latest where they arrive. */
  private gone(p: Player, frame: number, text: string): null {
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

  private turn(p: Player, yaw: number, frame: number, text: string): void {
    const by = Math.abs(wrap(yaw - p.yaw));
    if (by < 0.1) return;
    const to = frame + this.frames(0.3 + by * 0.18);
    this.s.acts.push({ type: 'TURN', who: p.b.who, from: frame, to, text, yaw });
    p.yaw = wrap(yaw);
    p.free = Math.max(p.free, to);
  }

  // ------------------------------------------------------------------------------------- stance

  /** The stance a verb leads to, null when it is none. */
  private stanceOf(p: Player, d: ScriptDeed): BodyStance | null {
    if (d.kind === 'EXIT' || d.kind === 'LOOK') return null;
    const hit = STANCES.find(([re]) => re.test(d.verb))?.[1] ?? null;
    // 'gets the cup', 'gets ready' are none
    if (d.verb === 'get' && d.particle !== 'up') return null;
    if (d.verb === 'jump' && d.particle === 'up' && p.stance !== 'stand') return 'stand';
    if (hit === 'sit' && /\b(?:floor|ground|grass|rug|carpet|sand|snow)\b/i.test(d.rest)) return 'ground';
    return hit;
  }

  /** Brings somebody into a stance, at a place when one is named. */
  private settle(
    p: Player,
    stance: BodyStance,
    goal: Goal | null,
    t: { from: number; to: number; last: boolean },
    text: string,
  ): string | null {
    if (stance === 'sit') {
      if (p.stance === 'sit' && (!goal?.seat || flat(goal.seat.at, p.at) < 0.8)) return null;
      const seat = goal?.seat ? goal : this.goals.nearestSeat(p);
      if (!seat?.seat) stance = 'ground';
      else {
        const far = Math.min(...seat.places.map((q) => flat(q, p.at)));
        if (far > 0.35 || p.stance !== 'stand') {
          const v = 1.25 * Math.sqrt(p.b.height / 1.7);
          const why = this.walk(p, seat, t, v, text, 'walk');
          if (why) return why;
        }
        this.sitDown(p, seat.seat, Math.max(t.from, p.free), text);
        return null;
      }
    }
    if (
      goal &&
      !goal.seat &&
      goal.places.length &&
      Math.min(...goal.places.map((q) => flat(q, p.at))) > 1.2
    ) {
      const why = this.walk(p, goal, t, 1.25 * Math.sqrt(p.b.height / 1.7), text, 'walk');
      if (why) return why;
    }
    if (stance === p.stance) return null;
    if (stance === 'stand') {
      this.rise(p, Math.max(t.from, p.free), text);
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

  private sitDown(p: Player, s: NonNullable<Goal['seat']>, frame: number, text: string): void {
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
  private rise(p: Player, frame: number, text: string, at?: Readonly<Vec3>): void {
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
      at: [feet[0], feet[1], floor],
      yaw: p.yaw,
      floor,
    });
    Object.assign(p, { at: [feet[0], feet[1], floor], floor: null, stance: 'stand', free: to });
  }

  // ------------------------------------------------------------------------------- eyes and face

  private looks(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: { from: number; to: number; last: boolean },
  ): string | null {
    const target = this.gaze.targetOf(p, d, b);
    if (!target) {
      if (d.particle === 'up' || d.particle === 'down') {
        const at = this.s.ahead(p, 2, d.particle === 'up' ? 0.8 : -1);
        this.look(p, { type: 'POINT', at, what: d.particle }, t.from, b.text);
        return null;
      }
      if (this.gesture(p, d, t, b.text) === null) return null;
      const named = d.ways.find((w) => w.where)?.where || d.object;
      return named ? `there is no '${named}' to look at` : null;
    }
    this.gaze.sees(target);
    const glance = d.verb === 'glance' ? { until: t.from + this.frames(0.9) } : {};
    this.look(p, target, t.from, b.text, glance);
    // 'points at the window', 'reads the letter'
    if (!LOOKS.test(d.verb) && d.verb !== 'turn') this.gesture(p, d, t, b.text);
    return null;
  }

  /** Eyes and head on something; the body too, when it is beside or behind them and they are free to turn. */
  private look(p: Player, target: ActTarget, from: number, text: string, o: { until?: number } = {}): void {
    const off = this.gaze.look(p, target, from, text, { ...o, turns: p.free <= from + 2 });
    if (off) this.turn(p, wrap(p.yaw + off - Math.sign(off) * 0.25), from + 2, text);
  }

  /** 'turns to her', 'turns away', 'turns round'. */
  private turnsTo(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: { from: number; to: number; last: boolean },
  ): null {
    const away = d.ways.some((w) => w.how === 'away') || d.particle === 'away';
    const target = this.gaze.targetOf(p, d, b) ?? (away ? this.partnerTarget(p) : p.sees);
    const at = target && this.s.pointOf(target);
    if (away) {
      this.gaze.end(p, t.from);
      this.turnBody(p, at ? wrap(yawTo(at, p.at) + 0.5) : p.yaw + 2.4, t.from, b.text);
      return null;
    }
    if (at && flat(at, p.at) > 0.3) {
      this.turnBody(p, yawTo(p.at, at), t.from, b.text);
      this.gaze.look(p, target, t.from, b.text);
    } else if (target) this.gaze.look(p, target, t.from, b.text);
    else {
      this.gaze.end(p, t.from);
      this.turnBody(p, p.yaw + 2.6, t.from, b.text);
    }
    return null;
  }

  private turnBody(p: Player, yaw: number, frame: number, text: string): void {
    if (p.stance === 'stand') this.turn(p, wrap(yaw), frame, text);
  }

  private feel(
    p: Player,
    mood: NonNullable<ScriptDeed['mood']>,
    from: number,
    to: number,
    text: string,
  ): void {
    p.mood = mood.expression;
    if (!p.b.face) return;
    // a face does not change back while the picture shows it
    const shot = shotAt(this.o.times, from);
    const until = Math.max(to + this.frames(0.8), from + this.frames(2), shot ? shot.end + 1 : 0);
    this.s.acts.push({ type: 'FACE', who: p.b.who, from, to: until, text, ...mood });
  }

  // --------------------------------------------------------------------------------------- hands

  private partnerTarget(p: Player): ActTarget | null {
    const other = this.s.partnerOf(p);
    return other && { type: 'WHO', who: other.b.who };
  }

  private gesture(
    p: Player,
    d: ScriptDeed,
    t: { from: number; to: number },
    text: string,
    at = p.free,
  ): string | null {
    const clip = this.o.clip(p.b.who, d.verb, `${d.particle} ${d.object} ${d.rest}`, p.stance);
    if (!clip)
      return d.mood || d.kind === 'STATE' || d.kind === 'WAIT'
        ? null
        : `no movement of the library is '${d.verb}'`;
    this.play(p, clip, Math.max(t.from, Math.min(at, t.to)), t.to, text);
    return null;
  }

  /** Plays a clip in the time there is: a little faster when that is short, held when it is long. */
  private play(p: Player, clip: ActClip, from: number, to: number, text: string, strength = 1): number {
    const upper = clip.from !== p.stance || p.stance !== 'stand' || (p.way !== null && p.way.to > from + 4);
    const own = this.frames(clip.seconds);
    const speed = clip.loops
      ? 1
      : Math.min(1.35, Math.max(1, own / Math.max(1, to - from + this.frames(0.6))));
    const length = clip.loops ? Math.max(6, to - from) : Math.round(own / speed);
    const hold = clip.holds ? Math.max(0, to - from - length) : 0;
    this.s.acts.push({
      type: 'CLIP',
      who: p.b.who,
      from,
      to: from + length + hold,
      text,
      clip: clip.id,
      upper,
      speed,
      hold,
      until: clip.loops ? from + length : null,
      strength,
    });
    if (!upper) {
      p.free = Math.max(p.free, from + length + hold);
      p.stance = clip.to;
    }
    return speed;
  }

  private touches(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: { from: number; to: number; last: boolean },
  ): string | null {
    const other = this.s.players.get(d.partner!);
    if (!other?.here) return `${d.partner} is not there`;
    const reach = TOUCH_M + p.b.radius + other.b.radius - 0.3;
    if (flat(p.at, other.at) > reach + 0.25 && p.stance === 'stand') {
      const a = yawTo(other.at, p.at);
      const at = this.o.room.stand(
        other.at[0] + reach * Math.sin(a),
        other.at[1] - reach * Math.cos(a),
        other.at,
        0.3,
      );
      if (at !== null) {
        const place: Vec3 = [other.at[0] + reach * Math.sin(a), other.at[1] - reach * Math.cos(a), at];
        const goal: Goal = { places: [place], yaw: (q) => yawTo(q, other.at), what: other.b.who };
        const why = this.walk(p, goal, t, 1.1 * Math.sqrt(p.b.height / 1.7), b.text, 'walk');
        if (why) return why;
      }
    }
    const from = Math.max(t.from, p.free);
    this.gaze.look(p, { type: 'WHO', who: other.b.who }, from - 4, b.text);
    if (other.stance === 'stand' && other.free <= from) {
      const off = Math.abs(wrap(yawTo(other.at, p.at) - other.yaw));
      if (HUGS.test(d.verb) || off > TURNS_FROM)
        this.turn(other, yawTo(other.at, p.at), Math.max(t.from, from - this.frames(0.5)), b.text);
    }
    this.gaze.look(other, { type: 'WHO', who: p.b.who }, from, b.text);
    const why = this.gesture(p, d, t, b.text, from);
    // both arms round each other
    if (HUGS.test(d.verb) && other.stance === 'stand')
      this.gesture(other, d, { from: from + 4, to: t.to }, b.text, from + 4);
    return why;
  }

  private handles(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: { from: number; to: number; last: boolean },
  ): string | null {
    const what = d.object || (/\bit\b/i.test(d.rest) || !d.rest ? b.about : '');
    const lets = LETS_GO.test(d.verb);
    const word = what ? headNoun(what) : '';
    const own = !!p.holds && (!word || isCalled(p.holds.act.what, word) > 0);
    const thing =
      word && !own && !/^(?:hands?|arms?|fingers?|head|eyes?|fist)$/i.test(word)
        ? this.o.things(word, p.at)[0]
        : undefined;
    // to where it is put, or where it is
    const goal = lets ? this.goals.goalOf(p, { ...d, object: '', partner: null }, b, null) : null;
    if (
      goal &&
      !goal.seat &&
      goal.places.length &&
      Math.min(...goal.places.map((q) => flat(q, p.at))) > 0.6
    ) {
      const why = this.walk(p, goal, t, 1.2 * Math.sqrt(p.b.height / 1.7), b.text, 'walk');
      if (why && !own) return why;
    } else if (thing && flat(middle(thing), p.at) > REACH_M + p.b.radius && p.stance === 'stand') {
      const at = this.goals.atThing(p, thing, 'to');
      if (at) {
        const why = this.walk(p, at, t, 1.2 * Math.sqrt(p.b.height / 1.7), b.text, 'walk');
        if (why) return why;
      }
    }
    const from = Math.max(t.from, p.free);
    if (thing) {
      const at = middle(thing);
      const target: ActTarget = thing.id
        ? { type: 'OBJECT', id: thing.id, at, what }
        : { type: 'POINT', at, what };
      this.gaze.sees(target);
      this.look(p, target, from - 3, b.text);
    } else if (d.partner) this.look(p, { type: 'WHO', who: d.partner }, from - 3, b.text);
    const clip = this.o.clip(p.b.who, d.verb, `${d.particle} ${d.object} ${d.rest}`, p.stance);
    let arrives = from + this.frames(0.5);
    if (clip) {
      const speed = this.play(p, clip, from, t.to, b.text);
      if (clip.reach !== null) arrives = from + Math.round((clip.reach * this.s.fps) / speed);
    }
    if (own && lets) {
      p.holds!.act.let_go = arrives;
      p.holds!.act.to = arrives;
      p.holds = null;
    } else if (thing?.id && thing.small && TAKES.test(d.verb)) {
      const act: Extract<Act, { type: 'HOLD' }> = {
        type: 'HOLD',
        who: p.b.who,
        from: arrives,
        to: this.o.times.end,
        text: b.text,
        thing: thing.id,
        what: thing.label,
        let_go: null,
      };
      this.s.acts.push(act);
      p.holds = { act };
    }
    if (clip) return null;
    return what && !thing && !own ? `there is no '${what}'` : `no movement of the library is '${d.verb}'`;
  }

  // --------------------------------------------------------------------------------------- lines

  private line(l: ScriptLine, t: ScriptTime): void {
    const p = this.s.players.get(l.speaker);
    if (!p?.here || l.off) return;
    const mood = l.parenthetical ? moodOf(l.parenthetical) : null;
    const listener = this.listener(l);
    this.gaze.speaks(p, listener, l, t.from, t.to);
    if (mood) this.feel(p, mood, t.from - 2, t.to, l.text);
    if (p.b.face)
      this.s.acts.push({ type: 'SPEAK', who: p.b.who, from: t.from, to: t.to, text: l.text, line: l.index });
    if (t.to - t.from > this.frames(HANDS_S)) {
      const clip = this.o.talk(l, p.stance, mood?.expression ?? null);
      const free = Math.max(t.from - 2, p.way && p.way.to > t.from ? t.from : p.free);
      if (clip && free < t.to - this.frames(0.8))
        this.play(p, clip, free, t.to, l.text, l.index % 2 ? 0.8 : 1);
    }
    // who listens turns to who speaks a moment after they begin
    for (const x of this.s.others(p)) {
      if (x.stance === 'lie') continue;
      const later = t.from + (x === listener ? 7 : 12);
      this.look(x, { type: 'WHO', who: p.b.who }, later, l.text);
      const nods =
        x === listener && t.to - t.from > this.frames(2.5)
          ? this.o.clip(x.b.who, 'listen', '', x.stance)
          : null;
      if (nods && x.free <= later) this.play(x, nods, later, t.to, l.text, 0.8);
    }
  }

  /** To whom a line is said: whoever speaks before or after it, else who is nearest. */
  private listener(l: ScriptLine): Player | null {
    const { lines } = this.o.scene;
    for (const x of [lines[l.index - 1], lines[l.index + 1]]) {
      const other = x && x.speaker !== l.speaker ? this.s.players.get(x.speaker) : undefined;
      if (other?.here) return other;
    }
    const p = this.s.players.get(l.speaker);
    return p ? this.s.partnerOf(p) : null;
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
