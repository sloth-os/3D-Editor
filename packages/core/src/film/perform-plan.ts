import type { ExpressionName } from '../character/face-controls';
import type { Vec3 } from '../math/types';
import type { ScriptBeat } from './beats';
import { EACH_OTHER, moodOf, type DeedWay, type ScriptDeed } from './deeds';
import type { ScriptLine, ScriptScene } from './scenes';
import { cutAt, shotAt, type SceneTimes, type ScriptTime } from './scene-times';
import { ACT_SECONDS } from './script-words';
import { isCalled, isSeat, type StageMark } from './stage-marks';
import { talkDistance, type StageBody, type StageRoom, type StageThing } from './stage-plan';
import { besideSeat, firstWay, type InTheWay, type StageWay } from './ways';

/*
 * What the people of a scene do and when, from the script's action and lines and the frames the shots give them:
 * who walks where, sits down, looks at whom, how a line shows in the face, what the hands do. Nothing is written
 * here (perform.ts does it); the plan knows nothing of keys, only of frames, places and names of clips.
 *
 * Time comes first: the picture is cut, and what is said keeps its place. A walk that does not fit goes faster,
 * then begins nearer where the picture is cut anyway, and only then ends later.
 */

/** How a body is held. */
export type Stance = 'stand' | 'sit' | 'ground' | 'kneel' | 'crouch' | 'lie';

/** Somebody who acts. */
export interface Performer extends StageBody {
  /** The face has parts that move. */
  face: boolean;
  /** Where the scene finds them; `frame`: they come in then, null when they are there from the start. */
  at: Vec3;
  yaw: number;
  floor: number | null;
  stance: Stance;
  frame: number | null;
}

/** What is looked at, or gone to. */
export type ActTarget =
  | { type: 'WHO'; who: string }
  | { type: 'OBJECT'; id: string; what: string }
  | { type: 'POINT'; at: Vec3; what: string };

/** A thing the script speaks of, as far as there is one. */
export interface PerformThing extends StageThing {
  /** The object it is, null for a piece of a set nobody can move. */
  id: string | null;
  /** Small enough for a hand. */
  small: boolean;
}

/** A clip of the library that fits. */
export interface ActClip {
  id: string;
  seconds: number;
  /** How the figure must be when it begins, and how it is afterwards. */
  from: Stance;
  to: Stance;
  /** Seconds after it begins at which the hands arrive, null when nothing is touched. */
  reach: number | null;
  /** It can be held at its height. */
  holds: boolean;
  /** It goes round, as long as wanted. */
  loops: boolean;
}

interface ActOf {
  who: string;
  /** First frame, and the frame it ends at. */
  from: number;
  to: number;
  /** The words of the script it comes from. */
  text: string;
}
export type Act = ActOf &
  (
    | { type: 'WALK'; start: Vec3; points: Vec3[]; length: number; gait: 'walk' | 'run'; clip: string }
    /** Elsewhere from `from` on, where nobody sees it happen. */
    | { type: 'CUT'; at: Vec3; yaw: number; floor: number | null; stance: Stance; shown: boolean }
    | { type: 'TURN'; yaw: number }
    /** Sits down, gets up, kneels: `at` is where the hips are then, or the feet; `turned`: they face the way. */
    | { type: 'STANCE'; turned: number; stance: Stance; was: Stance; at: Vec3; yaw: number; floor: number }
    | {
        type: 'CLIP';
        clip: string;
        upper: boolean;
        speed: number;
        hold: number;
        until: number | null;
        strength: number;
      }
    | { type: 'HOLD'; thing: string; what: string; let_go: number | null }
    | { type: 'LOOK'; target: ActTarget; head: number }
    | { type: 'FACE'; expression: ExpressionName; amount: number }
    | { type: 'SPEAK'; line: number }
  );
export type ActType = Act['type'];

/** What of the action nobody acts, and why. */
export interface NotActed {
  text: string;
  frame: number;
  why: string;
}

export interface PerformInput {
  scene: Pick<ScriptScene, 'beats' | 'lines' | 'parts'>;
  times: SceneTimes;
  people: readonly Performer[];
  marks: readonly StageMark[];
  room: StageRoom;
  /** What the script calls so, the nearest to a place first. */
  things(word: string, near: Readonly<Vec3>): readonly PerformThing[];
  /** The clip for a verb, `rest` the words after it; null when there is none. */
  clip(verb: string, rest: string, stance: Stance): ActClip | null;
  /** Somebody's way to talk: a clip for a line of so many seconds. */
  talk(line: ScriptLine, stance: Stance, mood: ExpressionName | null): ActClip | null;
}

/** How somebody goes, by the verb: metres a second of an adult. */
const GOES: Readonly<Record<string, number>> = {
  walk: 1.25,
  go: 1.25,
  come: 1.25,
  cross: 1.3,
  step: 1,
  stroll: 0.95,
  wander: 0.85,
  pace: 1.1,
  march: 1.45,
  hurry: 1.9,
  storm: 1.9,
  rush: 3,
  run: 3.1,
  race: 3.6,
  dash: 3.6,
  chase: 3.3,
  flee: 3.5,
  jog: 2.4,
  skip: 2.2,
  sneak: 0.6,
  creep: 0.5,
  tiptoe: 0.6,
  stagger: 0.8,
  limp: 0.7,
  shuffle: 0.6,
  trudge: 0.8,
  approach: 1.1,
  follow: 1.3,
  join: 1.25,
  return: 1.25,
  leave: 1.3,
  enter: 1.2,
  exit: 1.3,
  hide: 1.7,
  retreat: 0.9,
  move: 1.1,
  head: 1.3,
  arrive: 1.2,
  pass: 1.3,
  climb: 0.7,
  back: 0.8,
};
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
const STANCE_SECONDS: Readonly<Record<Stance, number>> = {
  stand: 1.1,
  sit: 1.6,
  ground: 1.6,
  kneel: 1.1,
  crouch: 0.8,
  lie: 2.2,
};
const STANCES: readonly [RegExp, Stance][] = [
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
/** Holding somebody. */
const HUGS = /^(?:hug|embrace|hold|cuddle)$/;
const DOOR = /\b(?:door|entrance|exit|gate|entry)\b/i;

/** Shorter lines than this are said without hands (s). */
const HANDS_S = 1.3;
/** How far beside the way they face somebody still looks with the eyes and the head alone (radians). */
const TURNS_FROM = 1.05;
/** How far before a thing or somebody a walk ends (m). */
const BEFORE_THING_M = 0.3;
const TOUCH_M = 0.42;
/** Farther than this from a thing one goes to it before one takes it (m). */
const REACH_M = 0.75;

const flat = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const yawTo = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.atan2(b[0] - a[0], -(b[1] - a[1]));
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const middle = (t: Pick<StageThing, 'min' | 'max'>): Vec3 =>
  [0, 1, 2].map((i) => (t.min[i] + t.max[i]) / 2) as Vec3;

/** Somebody as the plan has them so far. */
interface Player {
  b: Performer;
  at: Vec3;
  yaw: number;
  floor: number | null;
  stance: Stance;
  /** Whether they are in the scene, and from which frame their body can do something else. */
  here: boolean;
  free: number;
  /** Where they were before they last went, and by which way. */
  before: Vec3 | null;
  way: { points: Vec3[]; from: number; to: number } | null;
  /** What they hold, by the index of its act. */
  holds: { act: Extract<Act, { type: 'HOLD' }> } | null;
  /** The thing or person of the last look. */
  sees: ActTarget | null;
  mood: ExpressionName | null;
}

/** Where a walk may end: places, the best first, and the way to face there. */
interface Goal {
  places: Vec3[];
  yaw(at: Readonly<Vec3>): number | null;
  seat?: { at: Vec3; yaw: number; floor: number; stance: Stance };
  /** The way is over after so many metres, wherever that is. */
  most?: number;
  what: string;
  /** They are gone when they arrive. */
  out?: boolean;
}

/** Plans the acts of a scene. */
export function planPerformance(o: PerformInput): { acts: Act[]; not: NotActed[] } {
  return new Performance(o).plan();
}

class Performance {
  private readonly acts: Act[] = [];
  private readonly not: NotActed[] = [];
  private readonly players = new Map<string, Player>();
  /** The part of the scene at hand, by its place. */
  private part = 0;
  private readonly fps: number;

  constructor(private readonly o: PerformInput) {
    this.fps = o.times.fps;
    for (const b of o.people)
      this.players.set(b.who, {
        b,
        at: b.at,
        yaw: b.yaw,
        floor: b.floor,
        stance: b.stance,
        here: true,
        free: b.frame ?? o.times.start,
        before: null,
        way: null,
        holds: null,
        sees: null,
        mood: null,
      });
  }

  plan(): { acts: Act[]; not: NotActed[] } {
    const { scene, times } = this.o;
    scene.parts.forEach((p, i) => {
      this.part = i;
      if (p.type === 'BEAT') this.beat(p.beat, times.beats[scene.beats.indexOf(p.beat)]);
      else this.line(p.line, times.lines[p.line.index]);
    });
    this.acts.sort((a, b) => a.from - b.from);
    return { acts: this.acts, not: this.not };
  }

  // -------------------------------------------------------------------------------------- what is seen

  /** Whether the picture shows somebody at a frame. */
  private seen(who: string, frame: number): boolean {
    const s = shotAt(this.o.times, frame);
    return !!s && (s.all || s.who.includes(who));
  }

  /** Whether somebody can be elsewhere from a frame on: the picture is cut there, or does not show them. */
  private unseen(who: string, frame: number): boolean {
    return cutAt(this.o.times, frame, 2) || !this.seen(who, frame) || !this.seen(who, frame - 1);
  }

  /** The first frame from `frame` on that does not show somebody, the end of the scene when all do. */
  private lastSeen(who: string, frame: number): number {
    const { shots, end } = this.o.times;
    for (const s of shots) {
      if (s.end < frame) continue;
      if (!this.seen(who, Math.max(s.start, frame))) return Math.max(s.start, frame);
    }
    return end + 1;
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

  private frames(seconds: number): number {
    return Math.max(1, Math.round(seconds * this.fps));
  }

  // ------------------------------------------------------------------------------------ the action

  private beat(b: ScriptBeat, t: ScriptTime): void {
    const crew = b.by ? [b.by, ...b.with] : [];
    const players = crew.flatMap((n) => this.players.get(n) ?? []);
    if (!players.length) {
      if (b.by) this.leave(b.text, t.from, `nobody plays ${b.by}`);
      else if (b.kind !== 'STATE' && b.kind !== 'WAIT' && b.kind !== 'SOUND')
        this.leave(
          b.text,
          t.from,
          `${b.subject || 'what it tells of'} moves by itself: key it, or use an effect`,
        );
      return;
    }
    if (!b.deeds.length) return;
    const weights = b.deeds.map((d, i) => (i ? 0.6 : 1) * (ACT_SECONDS[d.kind] ?? 1));
    const all = weights.reduce((x, y) => x + y, 0);
    let at = t.from;
    b.deeds.forEach((d, i) => {
      const to = i === b.deeds.length - 1 ? t.to : at + ((t.to - t.from) * weights[i]) / all;
      const time = { from: Math.round(at), to: Math.round(to), last: i === b.deeds.length - 1 };
      players.forEach((p, k) => {
        const done = this.deed(p, d, b, time, k ? players[0] : null);
        if (done && !k) this.leave(b.text, time.from, done);
      });
      // who goes somewhere needs their time; what follows waits for them
      at = Math.max(to, d.kind === 'FACE' ? to : Math.min(players[0].free, t.to + this.frames(2)));
    });
  }

  private leave(text: string, frame: number, why: string): void {
    this.not.push({ text, frame, why });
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
    const drops = DROPS.test(verb) ? this.seatOf(p, d.ways) : null;
    if (drops) return this.settle(p, 'sit', drops, at, b.text);
    const stance = this.stanceOf(p, d);
    if (stance) return this.settle(p, stance, this.goalOf(p, d, b, lead), at, b.text);
    if (d.kind === 'EXIT' && d.ways.some((w) => w.how === 'off')) {
      this.rise(p, at.from, b.text);
      return null;
    }
    if (verb === 'pace') return this.pace(p, at, b.text);
    if (this.goes(d)) return this.go(p, d, b, at, lead);
    if (verb === 'turn' && !d.object) return this.turnsTo(p, d, b, at);
    if (d.kind === 'LOOK' || LOOKS.test(verb)) return this.looks(p, d, b, at);
    if (d.kind === 'TOUCH' && d.partner) return this.touches(p, d, b, at);
    if (d.kind === 'HANDLE') return this.handles(p, d, b, at);
    return this.gesture(p, d, at, b.text);
  }

  private goes(d: ScriptDeed): boolean {
    if (d.verb === 'hide') return d.ways.length > 0;
    if (d.kind !== 'MOVE' && d.kind !== 'ENTER' && d.kind !== 'EXIT') return false;
    return (
      Object.hasOwn(GOES, d.verb) ||
      d.kind !== 'MOVE' ||
      (d.ways.length > 0 && !/^(?:dance|jump|float|fly|swim|fall|land)$/.test(d.verb))
    );
  }

  // --------------------------------------------------------------------------------- where to

  /** Where the words of a deed lead, null when they name nothing there is. */
  private goalOf(p: Player, d: ScriptDeed, b: ScriptBeat, lead: Player | null): Goal | null {
    if (lead?.way && this.goes(d)) return this.besideOf(p, lead);
    for (const w of d.ways) {
      const goal = this.wayGoal(p, w, b);
      if (goal) return goal;
    }
    if (d.partner && !d.ways.length) {
      const other = this.players.get(d.partner);
      if (other) return this.near(p, other);
    }
    if (d.object) {
      const goal = this.wayGoal(p, { how: 'to', where: d.object, who: null }, b);
      // 'crosses the room', 'crosses the bridge': over it, to its other side
      if (goal || d.verb !== 'cross') return goal;
      return this.across(p, d.object);
    }
    return null;
  }

  private wayGoal(p: Player, w: DeedWay, b: ScriptBeat): Goal | null {
    if (w.who) {
      const other = this.players.get(w.who);
      if (!other || other === p) return null;
      if (w.how === 'after' && other.way) return this.behindOf(p, other);
      if (w.how === 'past') return this.beyond(p, other.at, w.who);
      if (w.how === 'from') return this.awayFrom(p, other.at);
      return this.near(p, other, w.how);
    }
    if (!w.where) {
      if (w.how === 'back' && p.before) return { places: [p.before], yaw: () => null, what: 'back' };
      return w.how === 'away' ? this.awayFrom(p, null) : null;
    }
    if (w.how === 'with' || w.how === 'from' || w.how === 'off') return null;
    const where = b.about && /^its?\b/i.test(w.where) ? b.about : w.where;
    if (w.how === 'across') return this.across(p, where);
    const word = headNoun(where);
    const seat = /^(?:in|on|to)$/.test(w.how) ? this.markCalled(p, word, true) : null;
    if (seat) return this.seatGoal(p, seat, where);
    const mark = /^(?:to|by|before|in|on|up|down|along)$/.test(w.how)
      ? this.markCalled(p, word, false)
      : null;
    if (mark) return this.aroundPoint(p, mark.at, mark.yaw, mark.name);
    const [thing] = this.o.things(word, p.at);
    if (thing) return this.atThing(p, thing, w.how);
    return null;
  }

  /** The mark with a name, nearest to somebody; `seat`: one to sit at. */
  private markCalled(p: Player, word: string, seat: boolean): StageMark | null {
    let best: { m: StageMark; score: number } | null = null;
    for (const m of this.o.marks) {
      if (isSeat(m) !== seat) continue;
      const how = isCalled(m.name.replace(/_\d+$|_/g, ' ').trim(), word);
      if (!how || this.taken(m.at, p.b, p, 0.6)) continue;
      const score = 10 * how - flat(m.at, p.at);
      if (!best || score > best.score) best = { m, score };
    }
    return best?.m ?? null;
  }

  private seatOf(p: Player, ways: readonly DeedWay[]): Goal | null {
    for (const w of ways) {
      if (!w.where || !/^(?:in|on|to)$/.test(w.how)) continue;
      const seat = this.markCalled(p, headNoun(w.where), true);
      if (seat) return this.seatGoal(p, seat, w.where);
    }
    return null;
  }

  private seatGoal(p: Player, m: StageMark, what: string, stance: Stance = 'sit'): Goal {
    const floor = this.floorBefore(m);
    return {
      places: besideSeat(this.o.room, m.at, m.yaw, floor, p.b).slice(0, 4),
      yaw: () => null,
      seat: { at: m.at, yaw: m.yaw, floor, stance },
      what,
    };
  }

  /** The height of the floor before a seat. */
  private floorBefore(m: Pick<StageMark, 'at' | 'yaw'>): number {
    const guess = m.at[2] - 0.46;
    for (const far of [0.5, 0.75, 1])
      for (const side of [0, 1.2, -1.2]) {
        const a = m.yaw + side;
        const z = this.o.room.stand(m.at[0] + Math.sin(a) * far, m.at[1] - Math.cos(a) * far, [
          m.at[0],
          m.at[1],
          guess,
        ]);
        if (z !== null && z < m.at[2] - 0.15) return z;
      }
    return guess;
  }

  /** Whether somebody else is at a place. */
  private taken(at: Readonly<Vec3>, b: StageBody, not: Player | null, share = 1): boolean {
    return [...this.players.values()].some(
      (x) => x !== not && x.here && flat(x.at, at) < share * (x.b.radius + b.radius) + 0.05,
    );
  }

  /** Whether a body has room to stand at a place, by the room and by the others. */
  private roomAt(p: Player, x: number, y: number, z: number, yaw: number): Vec3 | null {
    const h = this.o.room.stand(x, y, [x, y, z], 0.4);
    if (h === null) return null;
    const at: Vec3 = [x, y, h];
    const slim = { ...p.b, radius: 0.8 * p.b.radius };
    return this.o.room.taken(at, yaw, slim) || this.taken(at, p.b, p) ? null : at;
  }

  /** Places at a point, and round it when somebody is there. */
  private aroundPoint(p: Player, at: Readonly<Vec3>, yaw: number, what: string): Goal {
    const places: Vec3[] = [];
    for (const r of [0, 0.5, 0.9, 1.4])
      for (let k = 0; k < (r ? 8 : 1); k++) {
        const a = yaw + Math.PI / 2 + (k * Math.PI) / 4;
        const free = this.roomAt(p, at[0] + r * Math.sin(a), at[1] - r * Math.cos(a), at[2], yaw);
        if (free) places.push(free);
      }
    return { places: places.slice(0, 5), yaw: () => yaw, what };
  }

  /** Before somebody, as far as one talks. */
  private near(p: Player, other: Player, how = 'to'): Goal {
    const floor = other.floor ?? other.at[2];
    const sits = (b: StageBody) => b === other.b && other.stance !== 'stand';
    const d = Math.max(0.75, talkDistance(p.b, other.b, sits));
    const ahead = how === 'behind' ? Math.PI : 0;
    // on the side one comes from, but not from behind
    const come = wrap(yawTo(other.at, p.at) - other.yaw);
    const first = how === 'behind' ? 0 : Math.max(-1.1, Math.min(1.1, come));
    const places: Vec3[] = [];
    for (const r of [d, 1.25 * d, 0.8 * d, 1.6 * d])
      for (const off of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.7, -1.7]) {
        const a = other.yaw + ahead + first + off;
        const free = this.roomAt(
          p,
          other.at[0] + r * Math.sin(a),
          other.at[1] - r * Math.cos(a),
          floor,
          a + Math.PI,
        );
        if (free) places.push(free);
      }
    return {
      places: places.slice(0, 6),
      yaw: (at) => yawTo(at, other.at),
      what: other.b.who,
    };
  }

  /** Next to somebody who goes first. */
  private besideOf(p: Player, lead: Player): Goal {
    const places: Vec3[] = [];
    const d = p.b.radius + lead.b.radius + 0.25;
    for (const off of [Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, (-3 * Math.PI) / 4, Math.PI])
      for (const r of [d, 1.4 * d]) {
        const a = lead.yaw + off;
        const at = this.roomAt(
          p,
          lead.at[0] + r * Math.sin(a),
          lead.at[1] - r * Math.cos(a),
          lead.at[2],
          lead.yaw,
        );
        if (at) places.push(at);
      }
    return { places: places.slice(0, 5), yaw: () => lead.yaw, what: lead.b.who };
  }

  /** After somebody who is on the way: up to a step behind where they stop. */
  private behindOf(p: Player, other: Player): Goal {
    const { points } = other.way!;
    const last = points[points.length - 1];
    const prior = points[points.length - 2] ?? other.before ?? p.at;
    const l = flat(last, prior) || 1;
    const d = Math.min(0.9 * l, talkDistance(p.b, other.b));
    const at = [0, 1, 2].map((i) => last[i] + ((prior[i] - last[i]) * d) / l) as Vec3;
    return { ...this.aroundPoint(p, at, yawTo(at, last), other.b.who), yaw: (q) => yawTo(q, last) };
  }

  /** At a side of a thing where there is room, turned to it. */
  private atThing(p: Player, t: PerformThing, how: string): Goal | null {
    const c = middle(t);
    const half = [(t.max[0] - t.min[0]) / 2, (t.max[1] - t.min[1]) / 2];
    const come = Math.atan2(p.at[1] - c[1], p.at[0] - c[0]);
    if (how === 'around') return this.round(p, t);
    // along something long: to its other end
    if (/^(?:up|down|along)$/.test(how) && Math.max(...half) > 2) {
      const i = half[0] > half[1] ? 0 : 1;
      const end = [...c] as Vec3;
      end[i] += (p.at[i] < c[i] ? 1 : -1) * (half[i] - 0.6);
      return {
        places: [[end[0], end[1], t.max[2] - t.floor < 1 ? t.max[2] : t.floor]],
        yaw: () => null,
        what: t.label,
      };
    }
    if (how === 'past') return this.beyond(p, c, t.label);
    const start = how === 'behind' ? come + Math.PI : come;
    const places: Vec3[] = [];
    // in a door, or so large that one is in it: 'into the clearing'
    for (const off of [0, 0.35, -0.35, 0.8, -0.8, 1.3, -1.3, 1.9, -1.9, 2.6, -2.6, Math.PI]) {
      const [dx, dy] = [Math.cos(start + off), Math.sin(start + off)];
      const edge = Math.min(half[0] / Math.max(1e-6, Math.abs(dx)), half[1] / Math.max(1e-6, Math.abs(dy)));
      for (const gap of [BEFORE_THING_M, 0.6, 1]) {
        const r = edge + p.b.radius + gap;
        const at = this.roomAt(p, c[0] + dx * r, c[1] + dy * r, t.floor, Math.atan2(-dx, dy));
        if (!at) continue;
        places.push(at);
        break;
      }
    }
    if (!places.length) return null;
    return { places: places.slice(0, 5), yaw: (at) => yawTo(at, c), what: t.label };
  }

  /** Once round a thing. */
  private round(p: Player, t: PerformThing): Goal | null {
    const c = middle(t);
    const far = Math.hypot(t.max[0] - t.min[0], t.max[1] - t.min[1]) / 2 + p.b.radius + 0.35;
    const a = Math.atan2(p.at[1] - c[1], p.at[0] - c[0]) + 1.75 * Math.PI;
    const at = this.roomAt(p, c[0] + far * Math.cos(a), c[1] + far * Math.sin(a), t.floor, 0);
    return at && { places: [at], yaw: () => null, what: t.label };
  }

  /** Some steps farther than a point, seen from where somebody is. */
  private beyond(p: Player, at: Readonly<Vec3>, what: string): Goal {
    const l = flat(at, p.at) || 1;
    const [dx, dy] = [(at[0] - p.at[0]) / l, (at[1] - p.at[1]) / l];
    const places: Vec3[] = [];
    for (const r of [2.4, 1.8, 3, 1.3])
      for (const side of [0.4, -0.4, 0.9, -0.9]) {
        const free = this.roomAt(
          p,
          at[0] + dx * r - dy * side,
          at[1] + dy * r + dx * side,
          p.at[2],
          Math.atan2(dx, -dy),
        );
        if (free) places.push(free);
      }
    return { places: places.slice(0, 5), yaw: () => null, what };
  }

  /** The farthest mark on the other side: 'crosses the room'. */
  private across(p: Player, what: string): Goal | null {
    const far = this.o.marks
      .filter((m) => !isSeat(m) && flat(m.at, p.at) > 1.5 && !this.taken(m.at, p.b, p))
      .sort((a, b) => flat(b.at, p.at) - flat(a.at, p.at))[0];
    if (far) return { ...this.aroundPoint(p, far.at, far.yaw, what) };
    const [thing] = this.o.things(headNoun(what), p.at);
    return thing ? this.beyond(p, middle(thing), what) : null;
  }

  /** Away from a point, or from everybody: the mark that is farthest from them. */
  private awayFrom(p: Player, point: Readonly<Vec3> | null): Goal | null {
    const others = [...this.players.values()].filter((x) => x !== p && x.here).map((x) => x.at);
    const from = point ? [point] : others.length ? others : [p.at];
    const off = (m: StageMark) => Math.min(...from.map((q) => flat(q, m.at)));
    const [best] = this.o.marks
      .filter((m) => !isSeat(m) && flat(m.at, p.at) > 1)
      .sort((a, b) => off(b) - off(a));
    return best ? { ...this.aroundPoint(p, best.at, best.yaw, best.name), yaw: () => null } : null;
  }

  // ------------------------------------------------------------------------------------ going

  private others(p: Player): InTheWay[] {
    return [...this.players.values()].flatMap((x) =>
      x !== p && x.here && !x.b.actor.startsWith('-') ? [{ at: x.at, radius: x.b.radius }] : [],
    );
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
    let goal = this.goalOf(p, d, b, lead);
    if (leaves && !(goal && !DOOR.test(goal.what))) goal = this.wayOut(p) ?? goal;
    if (d.kind === 'ENTER' && !goal) goal = this.comesTo(p);
    if (!goal) {
      const named = d.ways.find((w) => w.where)?.where || d.object;
      if (named) return `there is no '${named}' in the set to go to`;
      goal = this.someSteps(p);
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

  /** The way out: the door, or the mark farthest from everybody. */
  private wayOut(p: Player): Goal | null {
    const door = this.o.marks.find((m) => !isSeat(m) && DOOR.test(`${m.name.replace(/_/g, ' ')}`));
    if (door) return { ...this.aroundPoint(p, door.at, wrap(door.yaw + Math.PI), 'door'), places: [door.at] };
    return this.awayFrom(p, null);
  }

  /** Where somebody who comes in goes: to whom they talk with, else a few steps into the place. */
  private comesTo(p: Player): Goal | null {
    const { scene } = this.o;
    const next = scene.parts
      .slice(this.part + 1)
      .flatMap((x) => (x.type === 'LINE' && x.line.speaker !== p.b.who ? [x.line.speaker] : []))
      .map((n) => this.players.get(n))
      .find((x) => x?.here && x !== p);
    if (next) {
      const goal = this.near(p, next);
      if (goal.places.length && flat(goal.places[0], p.at) > 0.8) return goal;
    }
    return this.someSteps(p);
  }

  /** A few steps ahead, or to a side where there is room. */
  private someSteps(p: Player): Goal | null {
    const places: Vec3[] = [];
    for (const r of [2.4, 1.6])
      for (const off of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.4, -2.4]) {
        const a = p.yaw + off;
        const at = this.roomAt(
          p,
          p.at[0] + r * Math.sin(a),
          p.at[1] - r * Math.cos(a),
          p.floor ?? p.at[2],
          a,
        );
        if (at) places.push(at);
      }
    return places.length ? { places: places.slice(0, 5), yaw: () => null, what: '' } : null;
  }

  /** To and fro. */
  private pace(p: Player, t: { from: number; to: number }, text: string): string | null {
    const home = [...p.at] as Vec3;
    const goal = this.someSteps(p);
    if (!goal) return 'there is no room to pace';
    const v = GOES.pace * Math.sqrt(p.b.height / 1.7);
    const until = Math.min(this.needed(p.b.who, false), this.lastSeen(p.b.who, t.from));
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
      ? firstWay(room, starts.length ? starts : [p.at], goal.places, p.b, this.others(p))
      : null;
    if (!route) {
      const [at] = goal.places;
      if (!at) return `there is no room at ${goal.what || 'that place'}`;
      if (!this.unseen(who, t.from)) return `there is no free way to ${goal.what || 'that place'}`;
      this.put(p, t.from, at, goal.yaw(at) ?? p.yaw, text);
      return null;
    }
    let { points, length } = route.way;
    if (goal.most !== undefined && length > goal.most) {
      points = along(route.from, points, goal.most).before;
      length = goal.most;
    }
    let start = route.from;
    // nobody sees the way: they are there
    const soft = this.needed(who, true);
    const hard = Math.max(this.needed(who, false), t.from + 1);
    const seen = this.lastSeen(who, t.from);
    if (!this.seen(who, t.from) && seen <= t.from && !this.seesBefore(who, t.from, soft)) {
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
      speed = Math.min(HURRIES * v, Math.max(v, length / Math.max(0.2, room_ / this.fps - SETS_OFF)));
    if (time(speed) > room_ && this.unseen(who, t.from)) {
      // the picture is cut where they set off: it finds them on the way
      const most = Math.max(1.2, speed * Math.max(0.4, room_ / this.fps - SETS_OFF));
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
    this.acts.push({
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
    const yaw = goal.seat ? null : goal.yaw(p.at);
    if (yaw !== null && Math.abs(wrap(yaw - p.yaw)) > 0.35) this.turn(p, yaw, to, text);
    return null;
  }

  /** Whether the picture shows somebody between two frames. */
  private seesBefore(who: string, from: number, to: number): boolean {
    return this.o.times.shots.some((s) => s.end >= from && s.start < to && (s.all || s.who.includes(who)));
  }

  /** Puts somebody elsewhere at a frame. */
  private put(p: Player, frame: number, at: Readonly<Vec3>, yaw: number, text: string): void {
    this.acts.push({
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
    this.acts.push({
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
    return null;
  }

  private turn(p: Player, yaw: number, frame: number, text: string): void {
    const by = Math.abs(wrap(yaw - p.yaw));
    if (by < 0.1) return;
    const to = frame + this.frames(0.3 + by * 0.18);
    this.acts.push({ type: 'TURN', who: p.b.who, from: frame, to, text, yaw });
    p.yaw = wrap(yaw);
    p.free = Math.max(p.free, to);
  }

  // ------------------------------------------------------------------------------------- stance

  /** The stance a verb leads to, null when it is none. */
  private stanceOf(p: Player, d: ScriptDeed): Stance | null {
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
    stance: Stance,
    goal: Goal | null,
    t: { from: number; to: number; last: boolean },
    text: string,
  ): string | null {
    if (stance === 'sit') {
      if (p.stance === 'sit' && (!goal?.seat || flat(goal.seat.at, p.at) < 0.8)) return null;
      const seat = goal?.seat ? goal : this.nearestSeat(p);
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
    this.acts.push({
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

  private nearestSeat(p: Player): Goal | null {
    const free = this.o.marks.filter((m) => isSeat(m) && !this.taken(m.at, p.b, p, 0.8));
    const [m] = free.sort((a, b) => flat(a.at, p.at) - flat(b.at, p.at));
    return m && flat(m.at, p.at) < 6 ? this.seatGoal(p, m, m.name) : null;
  }

  private sitDown(p: Player, s: NonNullable<Goal['seat']>, frame: number, text: string): void {
    const by = Math.abs(wrap(s.yaw - p.yaw));
    const turned = by < 0.2 ? frame : frame + this.frames(0.25 + 0.17 * by);
    const to = turned + this.frames(STANCE_SECONDS.sit);
    this.acts.push({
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
  }

  /** Gets somebody on their feet, at `at` when they sat on something. */
  private rise(p: Player, frame: number, text: string, at?: Readonly<Vec3>): void {
    if (p.stance === 'stand') return;
    const floor = p.floor ?? p.at[2];
    const feet =
      at ?? (p.stance === 'sit' ? besideSeat(this.o.room, p.at, p.yaw, floor, p.b)[0] : null) ?? p.at;
    const from = Math.max(frame, p.free);
    const to = from + this.frames(STANCE_SECONDS.stand);
    this.acts.push({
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

  /** What a deed is about, as something to look at. */
  private targetOf(p: Player, d: ScriptDeed, b: ScriptBeat): ActTarget | null {
    if (d.ways.some((w) => w.where === EACH_OTHER) || d.object === EACH_OTHER) {
      const other = this.partnerOf(p);
      return other && { type: 'WHO', who: other.b.who };
    }
    for (const w of d.ways) {
      if (w.who && w.how !== 'from') return { type: 'WHO', who: w.who };
      if (!w.where || w.how === 'with') continue;
      const hit = this.thingTarget(p, b.about && /^its?\b/i.test(w.where) ? b.about : w.where, w.how);
      if (hit) return hit;
    }
    if (d.partner) return { type: 'WHO', who: d.partner };
    const what = d.object || (/\bit\b/i.test(d.rest) ? b.about : '');
    return what ? this.thingTarget(p, what, 'to') : null;
  }

  private thingTarget(p: Player, what: string, how: string): ActTarget | null {
    const word = headNoun(what);
    if (/^(?:sky|stars?|moon|sun|clouds?|ceiling|air)$/i.test(word))
      return { type: 'POINT', at: this.ahead(p, 4, 3.2), what };
    if (/^(?:floor|ground|feet|shoes|toes)$/i.test(word))
      return { type: 'POINT', at: this.ahead(p, 0.9, -1), what };
    const known = this.players.get(word.toUpperCase());
    if (known && known !== p) return { type: 'WHO', who: known.b.who };
    const [thing] = this.o.things(word, p.at);
    if (thing)
      return thing.id ? { type: 'OBJECT', id: thing.id, what } : { type: 'POINT', at: middle(thing), what };
    const mark = this.markCalled(p, word, false);
    if (mark) return { type: 'POINT', at: [mark.at[0], mark.at[1], mark.at[2] + 0.9 * p.b.height], what };
    return how === 'to' && /^(?:horizon|distance|sea|valley|road)$/i.test(word)
      ? { type: 'POINT', at: this.ahead(p, 30, 0), what }
      : null;
  }

  /** A point before somebody, so much over their eyes. */
  private ahead(p: Player, far: number, up: number): Vec3 {
    const eyes = (p.floor ?? p.at[2]) + this.eyes(p);
    return [p.at[0] + far * Math.sin(p.yaw), p.at[1] - far * Math.cos(p.yaw), eyes + up];
  }

  private eyes(p: Player): number {
    return p.b.height * (p.stance === 'stand' ? 0.93 : p.stance === 'lie' ? 0.2 : 0.7);
  }

  private pointOf(t: ActTarget): Vec3 | null {
    if (t.type === 'POINT') return t.at;
    if (t.type === 'WHO') return this.players.get(t.who)?.at ?? null;
    return null;
  }

  private looks(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: { from: number; to: number; last: boolean },
  ): string | null {
    const target = this.targetOf(p, d, b);
    if (!target) {
      if (d.particle === 'up' || d.particle === 'down') {
        const at = this.ahead(p, 2, d.particle === 'up' ? 0.8 : -1);
        this.look(p, { type: 'POINT', at, what: d.particle }, t.from, t.to + this.frames(0.6), b.text);
        return null;
      }
      if (this.gesture(p, d, t, b.text) === null) return null;
      const named = d.ways.find((w) => w.where)?.where || d.object;
      return named ? `there is no '${named}' to look at` : null;
    }
    this.look(p, target, t.from, Math.max(t.to, t.from + this.frames(1)) + this.frames(0.5), b.text);
    // 'points at the window', 'reads the letter'
    if (!LOOKS.test(d.verb) && d.verb !== 'turn') this.gesture(p, d, t, b.text);
    return null;
  }

  /** Eyes and head on something; the body too, when it is beside or behind them. */
  private look(p: Player, target: ActTarget, from: number, to: number, text: string, turns = true): void {
    const at = this.pointOf(target);
    if (at && turns && p.stance === 'stand' && flat(at, p.at) > 0.3 && p.free <= from + 2) {
      const yaw = yawTo(p.at, at);
      const off = wrap(yaw - p.yaw);
      if (Math.abs(off) > TURNS_FROM) this.turn(p, wrap(yaw - Math.sign(off) * 0.25), from + 2, text);
    }
    p.sees = target;
    this.acts.push({
      type: 'LOOK',
      who: p.b.who,
      from,
      to: Math.max(from + 6, to),
      text,
      target,
      head: 0.75,
    });
  }

  /** 'turns to her', 'turns away', 'turns round'. */
  private turnsTo(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: { from: number; to: number; last: boolean },
  ): null {
    const away = d.ways.some((w) => w.how === 'away') || d.particle === 'away';
    const target = this.targetOf(p, d, b) ?? (away ? this.partnerTarget(p) : p.sees);
    const at = target && this.pointOf(target);
    if (away) {
      this.turnBody(p, at ? wrap(yawTo(at, p.at) + 0.5) : p.yaw + 2.4, t.from, b.text);
      return null;
    }
    if (at && flat(at, p.at) > 0.3) {
      this.turnBody(p, yawTo(p.at, at), t.from, b.text);
      this.look(p, target, t.from, t.to + this.frames(0.6), b.text, false);
    } else if (target) this.look(p, target, t.from, t.to + this.frames(0.6), b.text, false);
    else this.turnBody(p, p.yaw + 2.6, t.from, b.text);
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
    const until = Math.max(to, from + this.frames(1.2)) + this.frames(0.8);
    this.acts.push({ type: 'FACE', who: p.b.who, from, to: until, text, ...mood });
  }

  // --------------------------------------------------------------------------------------- hands

  /** Whom somebody has to do with now: whom they last looked at or spoke with, else who is nearest. */
  private partnerOf(p: Player): Player | null {
    const seen = p.sees?.type === 'WHO' ? this.players.get(p.sees.who) : undefined;
    if (seen?.here && seen !== p) return seen;
    const others = [...this.players.values()].filter((x) => x !== p && x.here);
    return others.sort((a, b) => flat(a.at, p.at) - flat(b.at, p.at))[0] ?? null;
  }
  private partnerTarget(p: Player): ActTarget | null {
    const other = this.partnerOf(p);
    return other && { type: 'WHO', who: other.b.who };
  }

  private gesture(
    p: Player,
    d: ScriptDeed,
    t: { from: number; to: number },
    text: string,
    at = p.free,
  ): string | null {
    const clip = this.o.clip(d.verb, `${d.particle} ${d.object} ${d.rest}`, p.stance);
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
    this.acts.push({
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
    const other = this.players.get(d.partner!);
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
    this.look(p, { type: 'WHO', who: other.b.who }, from - 4, t.to, b.text, false);
    if (other.stance === 'stand' && other.free <= from) {
      const off = Math.abs(wrap(yawTo(other.at, p.at) - other.yaw));
      if (HUGS.test(d.verb) || off > TURNS_FROM)
        this.turn(other, yawTo(other.at, p.at), Math.max(t.from, from - this.frames(0.5)), b.text);
    }
    this.look(other, { type: 'WHO', who: p.b.who }, from, t.to, b.text, false);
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
    const goal = lets ? this.goalOf(p, { ...d, object: '', partner: null }, b, null) : null;
    if (
      goal &&
      !goal.seat &&
      goal.places.length &&
      Math.min(...goal.places.map((q) => flat(q, p.at))) > 0.6
    ) {
      const why = this.walk(p, goal, t, 1.2 * Math.sqrt(p.b.height / 1.7), b.text, 'walk');
      if (why && !own) return why;
    } else if (thing && flat(middle(thing), p.at) > REACH_M + p.b.radius && p.stance === 'stand') {
      const at = this.atThing(p, thing, 'to');
      if (at) {
        const why = this.walk(p, at, t, 1.2 * Math.sqrt(p.b.height / 1.7), b.text, 'walk');
        if (why) return why;
      }
    }
    const from = Math.max(t.from, p.free);
    if (thing)
      this.look(
        p,
        thing.id ? { type: 'OBJECT', id: thing.id, what } : { type: 'POINT', at: middle(thing), what },
        from - 3,
        t.to,
        b.text,
      );
    else if (d.partner) this.look(p, { type: 'WHO', who: d.partner }, from - 3, t.to, b.text);
    const clip = this.o.clip(d.verb, `${d.particle} ${d.object} ${d.rest}`, p.stance);
    let arrives = from + this.frames(0.5);
    if (clip) {
      const speed = this.play(p, clip, from, t.to, b.text);
      if (clip.reach !== null) arrives = from + Math.round((clip.reach * this.fps) / speed);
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
      this.acts.push(act);
      p.holds = { act };
    }
    if (clip) return null;
    return what && !thing && !own ? `there is no '${what}'` : `no movement of the library is '${d.verb}'`;
  }

  // --------------------------------------------------------------------------------------- lines

  private line(l: ScriptLine, t: ScriptTime): void {
    const p = this.players.get(l.speaker);
    const mood = l.parenthetical ? moodOf(l.parenthetical) : null;
    const listener = this.listener(l);
    if (p?.here && !l.off) {
      if (listener) {
        this.look(p, { type: 'WHO', who: listener.b.who }, t.from - 5, t.to, l.text);
        // in a long line the eyes leave the other for a moment
        const long = t.to - t.from;
        if (long > this.frames(4.5)) {
          const side = l.index % 2 ? 0.6 : -0.6;
          const eyes = (p.floor ?? p.at[2]) + this.eyes(p) - 0.35;
          const a = yawTo(p.at, listener.at) + side;
          const at: Vec3 = [p.at[0] + 2 * Math.sin(a), p.at[1] - 2 * Math.cos(a), eyes];
          const from = t.from + Math.round(0.45 * long);
          this.look(p, { type: 'POINT', at, what: 'aside' }, from, from + this.frames(0.9), l.text, false);
          this.look(p, { type: 'WHO', who: listener.b.who }, from + this.frames(0.9), t.to, l.text, false);
        }
      }
      if (mood) this.feel(p, mood, t.from - 2, t.to, l.text);
      if (p.b.face)
        this.acts.push({ type: 'SPEAK', who: p.b.who, from: t.from, to: t.to, text: l.text, line: l.index });
      if (t.to - t.from > this.frames(HANDS_S)) {
        const clip = this.o.talk(l, p.stance, mood?.expression ?? null);
        const free = Math.max(t.from - 2, p.way && p.way.to > t.from ? t.from : p.free);
        if (clip && free < t.to - this.frames(0.8))
          this.play(p, clip, free, t.to, l.text, l.index % 2 ? 0.8 : 1);
      }
    }
    // who listens turns to who speaks a moment after they begin
    for (const x of this.players.values()) {
      if (x === p || !x.here || !p?.here || l.off) continue;
      const later = x === listener ? 7 : 12;
      this.look(x, { type: 'WHO', who: p.b.who }, t.from + later, t.to + 4, l.text);
      const nods =
        x === listener && t.to - t.from > this.frames(2.5) ? this.o.clip('listen', '', x.stance) : null;
      if (nods && x.free <= t.from + later) this.play(x, nods, t.from + later, t.to, l.text, 0.8);
    }
  }

  /** To whom a line is said: whoever speaks before or after it, else who is nearest. */
  private listener(l: ScriptLine): Player | null {
    const { lines } = this.o.scene;
    for (const x of [lines[l.index - 1], lines[l.index + 1]]) {
      const other = x && x.speaker !== l.speaker ? this.players.get(x.speaker) : undefined;
      if (other?.here) return other;
    }
    const p = this.players.get(l.speaker);
    return p ? this.partnerOf(p) : null;
  }
}

/** The way somebody faces who has come along some points. */
function headingOf(start: Readonly<Vec3>, points: readonly Vec3[]): number {
  const last = points[points.length - 1];
  const all = [start, ...points];
  for (let i = all.length - 2; i >= 0; i--) if (flat(all[i], last) > 0.05) return yawTo(all[i], last);
  return 0;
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

/** What a thing of the script is: 'the great dark lamp by the door' is a lamp. */
function headNoun(text: string): string {
  const own = text.split(/\s+(?:of|with|by|at|on|in|from|behind|under|next to|full of)\s+/i)[0];
  const words = own
    .replace(/[^\p{L}\p{N}'’ -]+/gu, ' ')
    .trim()
    .split(/\s+/);
  return (words[words.length - 1] ?? text).replace(/['’]s$/, '');
}
