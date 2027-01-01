import type { ExpressionName } from '../character/face-controls';
import type { Vec3 } from '../math/types';
import type { DoorPlace } from '../clips/act/door';
import type { TogetherPlace, TogetherWhat } from '../clips/act/together';
import type { StyleMix } from '../desk/characters/gait-styles';
import type { PresenceScene } from './going';
import type { ScriptLine, ScriptScene } from './scenes';
import { cutAt, shotAt, type SceneTimes, type ScriptTime } from './scene-times';
import type { LineDirection, ToldAct } from './perform-speech';
import type { LineWord } from './spoken-words';
import type { ActingFault } from '../doc/film-types';
import { fitsWords, isCalled, type StageMark } from './stage-marks';
import type { StageBody, StageRoom, StageThing } from './stage-plan';

/*
 * What the planner of a scene's acting (perform-plan.ts) and its parts share: who acts, what they are asked and what
 * they do, where they are by now, and what the pictures show of them.
 */

/** How a body is held. */
export type BodyStance = 'stand' | 'sit' | 'ground' | 'kneel' | 'crouch' | 'lie';

/** Somebody who acts. */
export interface Performer extends StageBody {
  /** The face has parts that move. */
  face: boolean;
  /** Where the scene finds them; `frame`: they come in then, null when they are there from the start. */
  at: Vec3;
  yaw: number;
  floor: number | null;
  stance: BodyStance;
  /** The desk's pose they begin in, when it is another than that of the stance. */
  pose?: string;
  frame: number | null;
  /** How they always walk. */
  habit?: StyleMix;
  /** What goes somewhere with them on it (film/aboard.ts). */
  aboard?: string;
}

/** What is looked at, or gone to. */
export type ActTarget =
  | { type: 'WHO'; who: string }
  | { type: 'OBJECT'; id: string; at: Vec3; what: string; moves?: PerformThing['moves'] }
  | { type: 'POINT'; at: Vec3; what: string };

/** A thing the script speaks of, as far as there is one. */
export interface PerformThing extends StageThing {
  /** The object it is, null for a piece of a set nobody can move. */
  id: string | null;
  /** The object hands go to, also where nobody can move it. */
  touch?: string;
  /** Small enough for a hand. */
  small: boolean;
  /** An effect: what it does happens by itself. */
  effect?: boolean;
  /**
   * Where it is at a frame, when it goes about by itself (a firefly, a boat), and the object eyes follow it by:
   * null for what is all round them.
   */
  moves?(frame: number): (Pick<StageThing, 'min' | 'max'> & { id: string | null }) | null;
  /** Whether anything about it changes between two frames: its place, its light, its colour. */
  changes?(from: number, to: number): boolean;
  /** It goes somewhere with everybody on it: how far its farthest end gets between two frames (m). */
  carries?(from: number, to: number): number;
}

/** A clip of the library that fits. */
export interface ActClip {
  id: string;
  seconds: number;
  /** How the figure must be when it begins, and how it is afterwards. */
  from: BodyStance;
  to: BodyStance;
  /** Seconds after it begins at which the hands arrive, null when nothing is touched. */
  reach: number | null;
  /** It can be held at its height. */
  holds: boolean;
  /** It goes round, as long as wanted. */
  loops: boolean;
}

/** What the hands of a movement go to: a thing by its object, somebody by their role, or a place. */
export interface HandsAt {
  /** What it is, in words. */
  what: string;
  object?: string;
  who?: string;
  point?: Vec3;
  /** The hand comes back at once, with what it took or without what it brought; else it stays. */
  back?: boolean;
  /** The other hand has something in it. */
  hand?: 'left';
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
    | {
        type: 'WALK';
        start: Vec3;
        points: Vec3[];
        length: number;
        /** On the way, without the time for setting off, turning and stopping (m/s). */
        speed: number;
        gait: 'walk' | 'run';
        clip: string;
        /** In what manner, over their habit. */
        style?: StyleMix;
        /** They keep facing what they step back from. */
        backwards?: boolean;
      }
    /** Elsewhere from `from` on, where nobody sees it happen. */
    | { type: 'CUT'; at: Vec3; yaw: number; floor: number | null; stance: BodyStance; shown: boolean }
    | { type: 'TURN'; yaw: number }
    /** Sits down, gets up, kneels: `at` is where the hips are then, or the feet; `turned`: they face the way. */
    | {
        type: 'STANCE';
        turned: number;
        stance: BodyStance;
        was: BodyStance;
        /** They jump up. */
        sudden?: boolean;
        at: Vec3;
        yaw: number;
        floor: number;
      }
    /** Two do something with each other, both with the whole body. */
    | { type: 'TOGETHER'; with: string; what: TogetherWhat; seconds: number }
    /** A hand opens or closes a door; `shut` and `open`: its angles (radians). */
    | {
        type: 'DOOR';
        door: string;
        what: string;
        does: 'open' | 'closed';
        swing: 'push' | 'pull';
        shut: number;
        open: number;
        /** Nobody opened it before in the scene, which begins with it open. */
        stood_open: boolean;
      }
    | {
        type: 'CLIP';
        clip: string;
        upper: boolean;
        speed: number;
        hold: number;
        until: number | null;
        strength: number;
        at?: HandsAt;
      }
    | { type: 'HOLD'; thing: string; what: string; let_go: number | null }
    /** What was let go goes its own way, thrown (`arc`) or down onto something: `at` is where its middle ends. */
    | { type: 'FLY'; thing: string; what: string; at: Vec3; arc: boolean }
    | { type: 'LOOK'; target: ActTarget; head: number }
    | { type: 'FACE'; expression: ExpressionName; amount: number }
    /** How they feel shows in how they stand and sit, from there on. */
    | { type: 'CARRY'; styles: StyleMix; feels: string }
    | { type: 'SPEAK'; line: number }
    /** What hands, head and chest do on the words of a line, their own or one they listen to. */
    | { type: 'STROKES'; line: number; listens: boolean; beats: StrokeBeat[] }
  );

/** A stroke (clips/speech) on a word. */
export interface StrokeBeat {
  stroke: string;
  /** The word as the line has it. */
  word: string;
  /** The frame it is stressed at (may be fractional). */
  at: number;
  /** The hand that leads. */
  hand: 'L' | 'R';
  size: number;
  tempo: number;
  /** Frames it stays there, null: as long as it does by itself. */
  stays: number | null;
  /** What it points at. */
  target?: ActTarget;
  /** So many fingers are held up. */
  count?: number;
}
export type ActType = Act['type'];
export type LookAct = Extract<Act, { type: 'LOOK' }>;
export type ClipAct = Extract<Act, { type: 'CLIP' }>;

/** What of the action nobody acts, and why. */
/** A fault of the acting in a sentence. */
export const faultWords = (f: ActingFault): string =>
  `${f.who ? `${f.who} at frame ${f.frame}` : `Frame ${f.frame}`}${f.text ? ` (${f.text})` : ''}: ${f.why}`;

export interface NotActed {
  text: string;
  frame: number;
  why: string;
}

/** What is acted later than the script has it, for want of time before it. */
export interface LateAct {
  text: string;
  /** The frame it begins at, and how many seconds late that is. */
  frame: number;
  seconds: number;
  /** The shot that would have to be so much longer. */
  shot: string;
}

/** What two do with each other's bodies. */
export type Bodies = Exclude<TogetherWhat, 'give' | 'hand_in_hand'>;

export interface PerformInput {
  scene: PresenceScene & Pick<ScriptScene, 'lines'>;
  times: SceneTimes;
  people: readonly Performer[];
  marks: readonly StageMark[];
  room: StageRoom;
  /** What the script calls so ('a hand lamp'), the nearest to a place first. */
  things(what: string, near: Readonly<Vec3>): readonly PerformThing[];
  /** Somebody's clip for a verb, `rest` the words after it; null when there is none. */
  clip(who: string, verb: string, rest: string, stance: BodyStance): ActClip | null;
  /**
   * Where somebody who is at `from` stands to open or close a door that is `was` by then; null for what does not turn
   * on a hinge.
   */
  door?(
    door: string,
    who: string,
    from: Readonly<Vec3>,
    o: { to: 'open' | 'closed'; swing: 'push' | 'pull'; was: 'open' | 'closed' },
  ): DoorPlace | null;
  /** Where `who` coming from `from` stands to do something with somebody on their feet. */
  meet?(
    who: string,
    other: string,
    what: Bodies,
    from: Readonly<Vec3>,
    to: { at: Readonly<Vec3>; yaw: number },
  ): TogetherPlace;
  /** What the mood of the scene gives everybody's body. */
  mood?: StyleMix;
  /** The words of a line at the frames they are said. */
  words(line: ScriptLine, time: ScriptTime): LineWord[];
  /** How a line is to be played, by whoever says it or listens. */
  direction?(who: string, line: number): LineDirection;
  /** What somebody is to do at a time, or with a sentence of the action. */
  told?: readonly ToldAct[];
  /** A clip of the library by its name. */
  named?(id: string): ActClip | null;
  /** What the small choices of the hands are made by: the number of the scene. */
  seed?: string;
  /** Which version of the acting this is, from 1. */
  take?: number;
  /** Whether there is a table, or what serves as one, before somebody who is at a place and faces so. */
  table?(who: string, at: Readonly<Vec3>, yaw: number, stance: BodyStance): boolean;
  /** The way to the sun in the sky of the scene; null: none is seen. */
  sun?: Vec3 | null;
}

/** So much later than the script has it something is late (s). */
const LATE_S = 1;

export const flat = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** The way from one place to another, as bodies face (radians, 0: towards −Y). */
export const yawTo = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.atan2(b[0] - a[0], -(b[1] - a[1]));
export const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
export const middle = (t: Pick<StageThing, 'min' | 'max'>): Vec3 =>
  [0, 1, 2].map((i) => (t.min[i] + t.max[i]) / 2) as Vec3;

/** The way somebody faces who has come along some points; `yaw` when they have not moved. */
export function headingOf(start: Readonly<Vec3>, points: readonly Vec3[], yaw = 0): number {
  const all = [start, ...points];
  const last = all[all.length - 1];
  for (let i = all.length - 2; i >= 0; i--) if (flat(all[i], last) > 0.05) return yawTo(all[i], last);
  return yaw;
}

/** Somebody as the plan has them so far. */
export interface Player {
  b: Performer;
  at: Vec3;
  yaw: number;
  floor: number | null;
  stance: BodyStance;
  /** Whether they are in the scene, and from which frame their body can do something else. */
  here: boolean;
  free: number;
  /** Where they were before they last went, and by which way. */
  before: Vec3 | null;
  way: { points: Vec3[]; from: number; to: number } | null;
  /** Where the way through the door leads that they have just opened to go through, null when they have not. */
  throughDoor: Vec3 | null;
  /** The seat they went to and stand before. */
  seat: Goal | null;
  /** What they hold, by its act. */
  holds: { act: Extract<Act, { type: 'HOLD' }> } | null;
  /** The movement that holds something up, as long as it stays there. */
  raised: ClipAct | null;
  /** What they look at now, and the last thing or person they looked at. */
  look: LookAct | null;
  sees: ActTarget | null;
  mood: ExpressionName | null;
  /** What their feelings give their body, and the manner of what they are doing. */
  feels: StyleMix;
  manner: StyleMix;
}

/** Where a walk may end: places, the best first, and the way to face there. */
export interface Goal {
  places: Vec3[];
  yaw(at: Readonly<Vec3>): number | null;
  seat?: { at: Vec3; yaw: number; floor: number; stance: BodyStance };
  /** Whoever sits down there does so on the ground. */
  low?: boolean;
  what: string;
  /** To the hand: both the place and the way to face there. */
  exact?: boolean;
  /** They are gone when they arrive. */
  out?: boolean;
  /** They step back to it. */
  backwards?: boolean;
  /** Where the way begins when nobody sees them get there: on this side of the square they cross. */
  from?: Vec3;
}

/** The people of a scene as it goes on. */
export class PerformStage {
  readonly acts: Act[] = [];
  readonly not: NotActed[] = [];
  readonly late: LateAct[] = [];
  readonly players = new Map<string, Player>();
  readonly fps: number;
  /** Where the middle of a thing is that somebody took elsewhere, by its object. */
  readonly moved = new Map<string, Vec3>();
  /** The frame of what is being planned: things that go about by themselves are where they are then. */
  now: number;
  /** By how many frames people were hurried, as there was no time to take it easy. */
  hurried = 0;
  /** From which frame on the picture may leave somebody who is not done with an act yet. */
  readonly enough = new Map<Act, number>();
  private readonly came = new Set<string>();

  constructor(readonly o: PerformInput) {
    this.fps = o.times.fps;
    this.now = o.times.start;
    for (const b of o.people)
      this.players.set(b.who, {
        b,
        at: b.at,
        yaw: b.yaw,
        floor: b.floor,
        stance: b.stance,
        here: b.frame === null,
        free: b.frame ?? o.times.start,
        before: null,
        way: null,
        throughDoor: null,
        seat: null,
        holds: null,
        raised: null,
        look: null,
        sees: null,
        mood: null,
        feels: o.mood ?? {},
        manner: {},
      });
  }

  frames(seconds: number): number {
    return Math.max(1, Math.round(seconds * this.fps));
  }

  leave(text: string, frame: number, why: string): void {
    this.not.push({ text, frame, why });
  }

  /** Tells that something begins later than it should, when that shows. */
  delay(text: string, planned: number, frame: number): void {
    const seconds = (frame - planned) / this.fps;
    const shot = shotAt(this.o.times, Math.max(this.o.times.start, planned - 1));
    if (seconds < LATE_S || !shot || this.late.some((l) => l.text === text)) return;
    this.late.push({ text, frame, seconds: Math.round(seconds * 10) / 10, shot: shot.id });
  }

  /** Lets those in who are there by a frame. */
  arrive(frame: number): void {
    for (const p of this.players.values())
      if (!p.here && p.b.frame !== null && !this.came.has(p.b.who) && p.b.frame <= frame) {
        p.here = true;
        this.came.add(p.b.who);
      }
  }

  /** Everybody else who is there. */
  others(p: Player): Player[] {
    return [...this.players.values()].filter((x) => x !== p && x.here);
  }

  /**
   * What the script calls so, each where it is by now: what more of its words fit first ('a hand lamp' is no
   * street lamp, however near), then the nearest to a place.
   */
  things(what: string, near: Readonly<Vec3>): PerformThing[] {
    const off = (t: PerformThing): number => flat(middle(t), near);
    const fits = (t: PerformThing): number => fitsWords(t.label, what);
    return this.o
      .things(what, near)
      .map((t) => {
        const at = t.id ? (this.handAt(t.id) ?? this.moved.get(t.id)) : undefined;
        if (!at) return this.where(t);
        const by = middle(t).map((v, i) => at[i] - v);
        const [min, max] = [t.min, t.max].map((c) => c.map((v, i) => v + by[i]) as Vec3);
        return { ...t, min, max, floor: min[2] };
      })
      .sort((a, b) => fits(b) - fits(a) || off(a) - off(b));
  }

  /** A thing where it is now, when it goes about by itself. */
  private where(t: PerformThing): PerformThing {
    const now = t.moves?.(this.now);
    if (!now) return t;
    // over the ground it was over, as far as a room or a slope lets it
    return { ...t, ...now, floor: Math.min(now.max[2], t.floor) };
  }

  /** How far a thing goes by itself between two frames (m), 0 for one that stays where it is. */
  travels(t: PerformThing, from: number, to: number): number {
    if (t.carries) return t.carries(from, to);
    let [far, last]: [number, Vec3 | null] = [0, null];
    for (let k = 0; t.moves && k <= 6; k++) {
      const box = t.moves(Math.round(from + ((to - from) * k) / 6));
      const at = box && middle(box);
      if (at && last) far += Math.hypot(...at.map((v, i) => v - last![i]));
      last = at;
    }
    return far;
  }

  /** Where a thing is that somebody has in the hand. */
  private handAt(thing: string): Vec3 | null {
    const p = [...this.players.values()].find((x) => x.holds?.act.thing === thing);
    return p ? this.ahead(p, 0.15 * p.b.height, -0.35 * p.b.height) : null;
  }

  /** Who holds what the script calls so, null when nobody does. */
  holderOf(word: string): Player | null {
    return [...this.players.values()].find((p) => p.holds && isCalled(p.holds.act.what, word) > 0) ?? null;
  }

  /** Whether the picture shows somebody at a frame. */
  seen(who: string, frame: number): boolean {
    const s = shotAt(this.o.times, frame);
    return !!s && (s.all || s.who.includes(who));
  }

  /** Whether somebody can be elsewhere from a frame on: the picture is cut there, or does not show them. */
  unseen(who: string, frame: number): boolean {
    return cutAt(this.o.times, frame, 2) || !this.seen(who, frame) || !this.seen(who, frame - 1);
  }

  /** The first frame from `frame` on that does not show somebody, the end of the scene when all do. */
  lastSeen(who: string, frame: number): number {
    const { shots, end } = this.o.times;
    for (const s of shots) {
      if (s.end < frame) continue;
      if (!this.seen(who, Math.max(s.start, frame))) return Math.max(s.start, frame);
    }
    return end + 1;
  }

  /** Whether somebody else is at a place. */
  taken(at: Readonly<Vec3>, b: StageBody, not: Player | null, share = 1): boolean {
    return [...this.players.values()].some(
      (x) => x !== not && x.here && flat(x.at, at) < share * (x.b.radius + b.radius) + 0.05,
    );
  }

  /** Whether a body has room to stand at a place, by the room and by the others. */
  roomAt(p: Player, x: number, y: number, z: number, yaw: number): Vec3 | null {
    const h = this.o.room.stand(x, y, [x, y, z], 0.4);
    if (h === null) return null;
    const at: Vec3 = [x, y, h];
    const slim = { ...p.b, radius: 0.8 * p.b.radius };
    return this.o.room.taken(at, yaw, slim) || this.taken(at, p.b, p) ? null : at;
  }

  /** A point before somebody, so much over their eyes. */
  ahead(p: Player, far: number, up: number): Vec3 {
    const eyes = (p.floor ?? p.at[2]) + this.eyes(p);
    return [p.at[0] + far * Math.sin(p.yaw), p.at[1] - far * Math.cos(p.yaw), eyes + up];
  }

  eyes(p: Player): number {
    return p.b.height * (p.stance === 'stand' ? 0.93 : p.stance === 'lie' ? 0.2 : 0.7);
  }

  /** Where a target is, as far as that is known. */
  pointOf(t: ActTarget): Vec3 | null {
    if (t.type === 'WHO') return this.players.get(t.who)?.at ?? null;
    if (t.type === 'POINT') return t.at;
    const now = t.moves?.(this.now);
    return this.handAt(t.id) ?? (now ? middle(now) : t.at);
  }

  /** Whom somebody has to do with now: whom they last looked at or spoke with, else who is nearest. */
  partnerOf(p: Player): Player | null {
    const seen = p.sees?.type === 'WHO' ? this.players.get(p.sees.who) : undefined;
    if (seen?.here && seen !== p) return seen;
    return this.others(p).sort((a, b) => flat(a.at, p.at) - flat(b.at, p.at))[0] ?? null;
  }
}
