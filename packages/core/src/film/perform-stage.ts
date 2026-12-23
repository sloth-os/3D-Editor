import type { ExpressionName } from '../character/face-controls';
import type { Vec3 } from '../math/types';
import type { ScriptLine, ScriptScene } from './scenes';
import { cutAt, shotAt, type SceneTimes } from './scene-times';
import type { StageMark } from './stage-marks';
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
}

/** What is looked at, or gone to. */
export type ActTarget =
  | { type: 'WHO'; who: string }
  | { type: 'OBJECT'; id: string; at: Vec3; what: string }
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
  from: BodyStance;
  to: BodyStance;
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
    | { type: 'CUT'; at: Vec3; yaw: number; floor: number | null; stance: BodyStance; shown: boolean }
    | { type: 'TURN'; yaw: number }
    /** Sits down, gets up, kneels: `at` is where the hips are then, or the feet; `turned`: they face the way. */
    | {
        type: 'STANCE';
        turned: number;
        stance: BodyStance;
        was: BodyStance;
        at: Vec3;
        yaw: number;
        floor: number;
      }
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
export type LookAct = Extract<Act, { type: 'LOOK' }>;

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
  /** Somebody's clip for a verb, `rest` the words after it; null when there is none. */
  clip(who: string, verb: string, rest: string, stance: BodyStance): ActClip | null;
  /** Somebody's way to talk: a clip for a line of so many seconds. */
  talk(line: ScriptLine, stance: BodyStance, mood: ExpressionName | null): ActClip | null;
}

export const flat = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** The way from one place to another, as bodies face (radians, 0: towards −Y). */
export const yawTo = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.atan2(b[0] - a[0], -(b[1] - a[1]));
export const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
export const middle = (t: Pick<StageThing, 'min' | 'max'>): Vec3 =>
  [0, 1, 2].map((i) => (t.min[i] + t.max[i]) / 2) as Vec3;

/** The way somebody faces who has come along some points. */
export function headingOf(start: Readonly<Vec3>, points: readonly Vec3[]): number {
  const last = points[points.length - 1];
  const all = [start, ...points];
  for (let i = all.length - 2; i >= 0; i--) if (flat(all[i], last) > 0.05) return yawTo(all[i], last);
  return 0;
}

/** What a thing of the script is: 'the great dark lamp by the door' is a lamp. */
export function headNoun(text: string): string {
  const own = text.split(/\s+(?:of|with|by|at|on|in|from|behind|under|next to|full of)\s+/i)[0];
  const words = own
    .replace(/[^\p{L}\p{N}'’ -]+/gu, ' ')
    .trim()
    .split(/\s+/);
  return (words[words.length - 1] ?? text).replace(/['’]s$/, '');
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
  /** What they hold, by the index of its act. */
  holds: { act: Extract<Act, { type: 'HOLD' }> } | null;
  /** What they look at now, and the last thing or person they looked at. */
  look: LookAct | null;
  sees: ActTarget | null;
  mood: ExpressionName | null;
}

/** Where a walk may end: places, the best first, and the way to face there. */
export interface Goal {
  places: Vec3[];
  yaw(at: Readonly<Vec3>): number | null;
  seat?: { at: Vec3; yaw: number; floor: number; stance: BodyStance };
  what: string;
  /** They are gone when they arrive. */
  out?: boolean;
}

/** The people of a scene as it goes on. */
export class PerformStage {
  readonly acts: Act[] = [];
  readonly not: NotActed[] = [];
  readonly players = new Map<string, Player>();
  readonly fps: number;

  constructor(readonly o: PerformInput) {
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
        look: null,
        sees: null,
        mood: null,
      });
  }

  frames(seconds: number): number {
    return Math.max(1, Math.round(seconds * this.fps));
  }

  leave(text: string, frame: number, why: string): void {
    this.not.push({ text, frame, why });
  }

  /** Everybody else who is there. */
  others(p: Player): Player[] {
    return [...this.players.values()].filter((x) => x !== p && x.here);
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
    if (t.type !== 'WHO') return t.at;
    return this.players.get(t.who)?.at ?? null;
  }

  /** Whom somebody has to do with now: whom they last looked at or spoke with, else who is nearest. */
  partnerOf(p: Player): Player | null {
    const seen = p.sees?.type === 'WHO' ? this.players.get(p.sees.who) : undefined;
    if (seen?.here && seen !== p) return seen;
    return this.others(p).sort((a, b) => flat(a.at, p.at) - flat(b.at, p.at))[0] ?? null;
  }
}
