import type { ScenePlace } from '../doc/types';
import type { Vec3 } from '../math/types';
import { DOOR, metBy, paceOf, throwsTo, type PresenceScene } from './going';
import type { ScriptScene } from './scenes';
import { headNoun } from './script-words';
import {
  ALONG,
  comesByDoor,
  headingMark,
  isCalled,
  isSeat,
  linesBetween,
  mainMark,
  markCalled,
  scriptedStart,
  sideOf,
  talkedTo,
  type ScriptedStart,
  type StageMark,
  type ThingWay,
} from './stage-marks';

/*
 * Where the people of a scene stand when it begins, planned from its script, the marks of its set and the room
 * there is: who the action puts somewhere is there, the others gather where there is most room, two across the
 * picture and turned to each other, more in a half circle open to the audience. Nothing is keyed here
 * (staging.ts does).
 */

/** Somebody to be placed. */
export interface StageBody {
  who: string;
  /** The object that plays it. */
  actor: string;
  person: boolean;
  /** How tall it stands, and the room it needs round it (m). */
  height: number;
  radius: number;
  /** How far an animal's body goes before and behind the middle of its feet (m); a person's: 0. */
  front: number;
  back: number;
  /** From a person's hip to the knee (m), where that is known. */
  thigh?: number;
}

/** The room of a set. */
export interface StageRoom {
  /**
   * Height feet are at on a place near `from`; null: nobody can stand there. `step`: for somebody on the way
   * from there, how high they can step, onto a bridge or a stair too; without it nobody is put on a thing.
   */
  stand(x: number, y: number, from: Readonly<Vec3>, step?: number): number | null;
  /** What is in the way of a body there, null when there is room. */
  taken(at: Readonly<Vec3>, yaw: number, b: StageBody): string | null;
  /** Whether two points see each other. */
  sees(a: Readonly<Vec3>, b: Readonly<Vec3>): boolean;
  /** Whether a wall or a fence is between two places on the ground for somebody `height` tall. */
  barred?(a: Readonly<Vec3>, b: Readonly<Vec3>, height: number): boolean;
  /** Opens or closes a door for the ways of people: they go through an open one, into the hallway behind it. */
  open?(door: string, is: boolean): void;
  /**
   * What one can sit on the edge of near a place (a step, a rock), facing `towards` best, where nobody is
   * (`free`); `floor`: where the feet are. Null without.
   */
  ledge?(
    at: Readonly<Vec3>,
    height: number,
    towards: readonly [number, number],
    free: (p: Readonly<Vec3>) => boolean,
    /** Only one of what the script calls so. */
    word?: string,
  ): { at: Vec3; yaw: number; floor: number } | null;
  /** How far before a place on a seat its front edge is (m), null where it has none near. */
  edge?(at: Readonly<Vec3>, yaw: number): number | null;
  /** The things of the set the script calls by a noun, each with the room it takes. */
  things?(word: string): StageThing[];
  /** How one lies on what a seat belongs to: the place of the hips, and the way the feet point. */
  bed?(at: Readonly<Vec3>, yaw: number, height: number): { at: Vec3; yaw: number } | null;
  /**
   * A body in the picture that shows the whole set; null: it is not seen there. Left out where no picture of
   * the whole set is known.
   */
  picture?(at: Readonly<Vec3>, height: number, radius: number): StageBox | null;
}

/** A thing of a set, and the room it takes along the axes of the world. */
export interface StageThing {
  label: string;
  min: Vec3;
  max: Vec3;
  /** Height of the ground or floor it stands on, or hangs over. */
  floor: number;
}

/** The edges of a body in a picture, in −1 … 1 of its width and height. */
export interface StageBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What is asked for somebody by hand; what is missing is found by the rules. */
export interface GivenPlace {
  who: string;
  mark?: StageMark;
  at?: Vec3;
  beside?: string;
  /** Radians, a point they face, or a name of the scene. */
  facing?: number | Vec3 | string;
  pose?: string;
  from?: number;
}

export interface StageInput {
  scene: PresenceScene & Pick<ScriptScene, 'lines'>;
  /** Who is to be placed, in the order they come. */
  bodies: readonly StageBody[];
  marks: readonly StageMark[];
  room: StageRoom;
  /** The way to the audience on the floor (unit). */
  audience: readonly [number, number];
  /** Where the scene plays when its set has no marks. */
  centre: Vec3;
  /** Who has a place already, with their bodies. */
  standing: readonly { place: ScenePlace; body: StageBody }[];
  given?: readonly GivenPlace[];
  gather?: StageMark | null;
  distance?: number;
  /**
   * How many seconds after the scene begins somebody comes in whom the script lets enter, and the shot they come in
   * with ('' for none).
   */
  comes?(who: string): { shot: string; from: number } | null;
}

export interface PlannedPlace extends ScenePlace {
  /** Why there. */
  why: string;
  /** What is wrong with it. */
  warning?: string;
}

const rad = (deg: number): number => (deg * Math.PI) / 180;
const yawTo = (dx: number, dy: number): number => Math.atan2(dx, -dy);
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const flat = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const turned = ([x, y]: readonly [number, number], a: number): [number, number] => [
  x * Math.cos(a) - y * Math.sin(a),
  x * Math.sin(a) + y * Math.cos(a),
];

/** How far somebody who talks turns from the other towards the audience. */
const CHEAT = rad(20);
/** Farther than this nobody talks: who belongs together stands together (m). */
const TALK_M = 4.5;
/** A mark so many times as far from who one talks with is one word less fitting. */
const FAR_M = 6;
/** Room between two bodies (m). */
const APART_M = 0.08;
/** How far round a place a free one is looked for (m). */
const LOOK_M = 5;

/** The most of the height of the picture of the whole set somebody takes, back to the lens or not. */
const TALLEST = 1.4;
/** How much of a body's width and height another may stand before in that picture. */
const HIDDEN = [0.05, 0.35] as const;
/** How far from its mark somebody goes to be seen there (m). */
const ASIDE_M = 1;
/** How high a body is in a pose, as a share of its height. */
const POSE_HEIGHT: Readonly<Record<string, number>> = {
  sit: 0.52,
  sit_ground: 0.52,
  lie: 0.16,
  kneel: 0.73,
  crouch: 0.62,
};

/** On which sides of a thing somebody is, turned from the audience's (degrees), the best first. */
const SIDES: Readonly<Record<ThingWay, readonly number[]>> = {
  // where the audience still sees them
  behind: [140, -140, 125, -125, 160, -160, 180, 110, -110],
  before: [0, 25, -25, 50, -50, 75, -75],
  by: [70, -70, 90, -90, 45, -45, 20, -20, 110, -110, 0, 135, -135, 180],
  on: [0, 45, -45, 90, -90, 135, -135, 180],
  under: [30, -30, 60, -60, 0, 90, -90, 120, -120, 180],
};
/** The same for who sits down on the edge of it, where the audience sees their faces. */
const SITS: readonly number[] = [20, -20, 0, 45, -45, 70, -70, 90, -90, 110, -110, 135, -135, 180];
/** Where somebody comes from who goes somewhere, turned from the audience's side of it (degrees): across the picture. */
const OFF_SIDES: readonly number[] = [
  90, -90, 70, -70, 110, -110, 50, -50, 130, -130, 30, -30, 0, 150, -150, 180,
];
/** The least and the most they begin off it, and what of it they do when there is no room for all (m). */
const OFF_M = [1.8, 7] as const;
const OFF_SHARES: readonly number[] = [1, 0.75, 1.3, 0.55];
/** What burns low on the ground: nothing of it is in the way of a body, and nobody stands in it. */
const HOT = /\b(?:(?:camp|bon) ?fire|fire|embers)\b/i;
/** So far off somebody stops to whom another comes (m). */
const MET_M = 3;
/** So far apart are people of whom one throws something to another (m). */
const THROW_M = 3.2;
/** Smaller things lie about: one steps over them (m). */
const SMALL_M = 0.6;
/** How far before the feet the hand is of somebody who bends down for something, by their height. */
export const REACHES = 0.17;
/** Seconds of a walk's time that go into setting off and stopping. */
const SETS_OFF_S = 0.55;
/** Whether a way straight on is free is looked at so often (m). */
const FREE_STEP_M = 0.4;
/** What is no aim of a way: 'from the door', 'away'. */
const NO_AIM = /^(?:from|off|out|with|away|back)$/;

/** So many of the things called alike are tried, the nearest to where the scene plays first. */
const THINGS_TRIED = 10;

/** Poses in which a body reaches out over the ground before it. */
const ON_THE_GROUND: ReadonlySet<string> = new Set(['sit_ground', 'sit', 'lie']);

/** How far apart two who talk are (m): two adults who stand 1.2 m, who sit on the ground with room for their legs. */
export function talkDistance(
  a: StageBody,
  b: StageBody,
  sits: (b: StageBody) => boolean = () => false,
): number {
  const reach = (x: StageBody) => (x.person ? (sits(x) ? 0.32 : 0.115) * x.height : x.front);
  return Math.max(reach(a) + reach(b) + 0.23 * (a.height + b.height), a.radius + b.radius + 0.15);
}

/** The middles of the circles a body fills on the floor. */
export function bodyCircles(at: Readonly<Vec3>, yaw: number, b: StageBody): Vec3[] {
  const long = Math.max(0, b.front - b.radius);
  const tail = Math.max(0, b.back - b.radius);
  if (long + tail < 0.1) return [[at[0], at[1], at[2]]];
  const n = Math.ceil((long + tail) / Math.max(0.1, b.radius));
  const [fx, fy] = [Math.sin(yaw), -Math.cos(yaw)];
  return Array.from({ length: n + 1 }, (_x, i) => {
    const d = -tail + ((long + tail) * i) / n;
    return [at[0] + fx * d, at[1] + fy * d, at[2]];
  });
}

/**
 * Places for `n` round a point, to the audience's right and away from it (m): two across the picture, more in
 * a half circle whose ends are nearest to the audience.
 */
export function groupShape(n: number, apart: number): [number, number][] {
  if (n <= 1) return [[0, 0]];
  if (n === 2)
    return [
      [-apart / 2, 0],
      [apart / 2, 0],
    ];
  const r = (0.9 * apart) / (2 * Math.sin(Math.PI / (2 * (n - 1))));
  const at = Array.from({ length: n }, (_x, i): [number, number] => {
    const a = Math.PI * (1 - i / (n - 1));
    return [r * Math.cos(a), 0.8 * r * Math.sin(a)];
  });
  const mid = at.reduce((s, p) => s + p[1], 0) / n;
  return at.map(([x, y]) => [x, y - mid]);
}

/** The ways a group is moved and turned about its mark until everybody has room, the smallest change first. */
const GROUP_MOVES = (() => {
  const out: { x: number; y: number; turn: number; tight: number; cost: number }[] = [];
  for (const d of [0, 0.3, 0.6, 1, 1.5, 2.1])
    for (let k = 0; k < (d ? 8 : 1); k++)
      for (const deg of [0, 20, -20, 40, -40, 60, -60, 90])
        for (const tight of [1, 0.85]) {
          const a = (k * Math.PI) / 4;
          const cost = d + Math.abs(deg) / 90 + (1 - tight) * 3;
          out.push({ x: d * Math.cos(a), y: d * Math.sin(a), turn: rad(deg), tight, cost });
        }
  return out.sort((a, b) => a.cost - b.cost).slice(0, 400);
})();

/** Why somebody is where they are when they were put there by hand. */
const GIVEN = 'given';

/** Whether two bodies are drawn over each other in a picture. */
function hides(a: StageBox, b: StageBox): boolean {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom);
  return (
    x > HIDDEN[0] * Math.min(a.right - a.left, b.right - b.left) &&
    y > HIDDEN[1] * Math.min(a.top - a.bottom, b.top - b.bottom)
  );
}

/** Where somebody goes to: its middle on the floor, half its size, how far before it they stop, the way a seat faces. */
interface Aim {
  at: Vec3;
  half: readonly [number, number];
  gap: number;
  front: number | null;
  /** On which side of it they begin when there is room: towards this. */
  from?: Readonly<Vec3>;
}

const quoted = (text: string): string => `'${text.length > 80 ? `${text.slice(0, 79)}…` : text}'`;

/** Plans the places of everybody in `bodies`; in their order. */
export function planPlaces(o: StageInput): PlannedPlace[] {
  const { room, audience } = o;
  const given = new Map((o.given ?? []).map((g) => [g.who, g]));
  const bodies = new Map([...o.standing.map((s) => s.body), ...o.bodies].map((b) => [b.who, b]));
  const placed = new Map<string, ScenePlace>(o.standing.map((s) => [s.place.who, s.place]));
  const out = new Map<string, PlannedPlace>();
  const talk = talkedTo(o.scene);
  /** How far apart two people are: as far as one talks, or throws. */
  const between = (a: StageBody, b: StageBody): number =>
    throwsTo(o.scene, a.who, b.who) ? THROW_M : talkDistance(a, b, low);
  const lines = linesBetween(o.scene);
  /** Turned to nobody: at a mark somebody works at, on a seat, or as asked. */
  const fixed = new Set<string>();
  const start = new Map(o.bodies.map((b) => [b.who, scriptedStart(o.scene, b.who, [])]));
  const right: [number, number] = [-audience[1], audience[0]];
  const standing = o.marks.filter((m) => !isSeat(m));
  const heading = headingMark(o.scene, standing);
  const byDoor = comesByDoor(o.scene, standing);
  const main = mainMark(o.scene, o.marks);
  /** Whether somebody begins on the ground, not on their feet. */
  const low = (b: StageBody): boolean =>
    ON_THE_GROUND.has(given.get(b.who)?.pose ?? placed.get(b.who)?.pose ?? start.get(b.who)?.pose ?? '');

  /** What is in the way of `b` at a place: a piece of the set, or somebody else. */
  const inWay = (
    b: StageBody,
    at: Readonly<Vec3>,
    yaw: number,
    also: readonly Vec3[][] = [],
  ): string | null => {
    const mine = bodyCircles(at, yaw, b);
    for (const [who, p] of placed) {
      const other = bodies.get(who);
      if (who === b.who || !other) continue;
      const least = b.radius + other.radius + APART_M;
      if (bodyCircles(p.at, p.yaw, other).some((q) => mine.some((m) => flat(m, q) < least))) return who;
    }
    if (also.some((list) => list.some((q) => mine.some((m) => flat(m, q) < 2 * b.radius + APART_M))))
      return 'the others';
    return room.taken(at, yaw, b);
  };

  /** A body in the picture of the whole set. */
  const pictured = (
    b: StageBody,
    at: Readonly<Vec3>,
    floor: number | null,
    pose: string,
  ): StageBox | null => {
    const up = (POSE_HEIGHT[pose] ?? 1) * b.height;
    if (floor === null) return room.picture?.(at, up, b.radius) ?? null;
    return room.picture?.([at[0], at[1], floor], at[2] - floor + up, b.radius) ?? null;
  };
  /** The same of somebody who begins the scene at a place. */
  const pictureOf = (b: StageBody, at: Readonly<Vec3>): StageBox | null =>
    pictured(b, at, null, given.get(b.who)?.pose ?? start.get(b.who)?.pose ?? 'stand');

  /** Whether the audience sees a body at a place whole, and it hides nobody of the others, nor of `also`. */
  const shows = (b: StageBody, at: Readonly<Vec3>, also: readonly StageBox[] = []): boolean => {
    const me = pictureOf(b, at);
    if (!me || me.top - me.bottom > TALLEST) return false;
    for (const [who, p] of placed) {
      const other = bodies.get(who);
      if (who === b.who || !other || p.from > 0) continue;
      const box = pictured(other, p.at, p.floor, p.pose);
      if (box && hides(me, box)) return false;
    }
    return !also.some((box) => hides(me, box));
  };

  /** The free place nearest to a point, null without one; `reach`: how far they go to be seen by the audience. */
  const nearest = (b: StageBody, at: Readonly<Vec3>, yaw: number, reach = 0): Vec3 | null => {
    const search = (most: number, seen: boolean): Vec3 | null => {
      for (let d = 0; d <= most; d += 0.25) {
        const n = d ? Math.max(8, Math.round((2 * Math.PI * d) / 0.45)) : 1;
        for (let k = 0; k < n; k++) {
          // first to the sides, where the audience sees them
          const [x, y] = turned(right, (k % 2 ? -1 : 1) * Math.ceil(k / 2) * ((2 * Math.PI) / n));
          const p = [at[0] + x * d, at[1] + y * d] as const;
          const z = room.stand(p[0], p[1], at);
          if (z === null || (seen && !shows(b, [p[0], p[1], z]))) continue;
          if (!inWay(b, [p[0], p[1], z], yaw)) return [p[0], p[1], z];
        }
      }
      return null;
    };
    return (reach > 0 && room.picture && search(Math.min(reach, LOOK_M), true)) || search(LOOK_M, false);
  };

  /** Where the scene plays: at whom somebody talks with, else at the mark the heading names or the roomiest. */
  const focus = (b: StageBody): Readonly<Vec3> => {
    const partner = [...placed.values()].find((p) => lines(b.who, p.who) > 0);
    return partner?.at ?? main?.at ?? o.centre;
  };

  /** The place next to a thing on the side `x`, `y` of it, as near as there is room. */
  const nextTo = (
    b: StageBody,
    t: StageThing,
    [x, y]: readonly [number, number],
    yaw: number,
  ): Vec3 | null => {
    const [cx, cy] = [(t.min[0] + t.max[0]) / 2, (t.min[1] + t.max[1]) / 2];
    const half = (Math.abs(x) * (t.max[0] - t.min[0]) + Math.abs(y) * (t.max[1] - t.min[1])) / 2;
    // what lies on the ground is no obstacle, but nobody stands on it: an arm's length off, they reach it
    const small = Math.max(...[0, 1, 2].map((i) => t.max[i] - t.min[i])) < SMALL_M;
    const least = small ? half + REACHES * b.height : HOT.test(t.label) ? half + b.radius : 0;
    let last: Vec3 | null = null;
    for (let d = half + b.radius + 0.6; d >= least; d -= 0.1) {
      const [px, py] = [cx + x * d, cy + y * d];
      const z = room.stand(px, py, [cx, cy, t.floor]);
      if (z !== null && !inWay(b, [px, py, z], yaw)) last = [px, py, z];
      else if (last) break;
    }
    return last;
  };

  /** The things the script calls so, the nearest to where the scene plays for somebody first. */
  const thingsBy = (b: StageBody, word: string): StageThing[] => {
    const near = focus(b);
    const off = (x: StageThing): number =>
      Math.hypot((x.min[0] + x.max[0]) / 2 - near[0], (x.min[1] + x.max[1]) / 2 - near[1]);
    return [...(room.things?.(word) ?? [])].sort((p, q) => off(p) - off(q)).slice(0, THINGS_TRIED);
  };

  /** Where somebody is at a thing of the set: behind it, before it, beside it, on it. */
  const atThing = (b: StageBody, s: ScriptedStart): { at: Vec3; yaw: number } | null => {
    const t = s.thing!;
    const things = thingsBy(b, t.word);
    const open = yawTo(audience[0], audience[1]);
    if (t.way === 'on' && s.pose !== 'sit')
      for (const x of things) {
        const top: Vec3 = [(x.min[0] + x.max[0]) / 2, (x.min[1] + x.max[1]) / 2, x.max[2]];
        const z = room.stand(top[0], top[1], top);
        if (z !== null && !inWay(b, [top[0], top[1], z], open)) return { at: [top[0], top[1], z], yaw: open };
      }
    for (const seen of room.picture ? [true, false] : [false])
      for (const x of things)
        for (const deg of s.pose === 'sit' && t.way !== 'behind' ? SITS : SIDES[t.way]) {
          const side = turned(audience, rad(deg));
          const at = nextTo(b, x, side, open);
          if (at && (!seen || shows(b, at))) return { at, yaw: s.busy ? yawTo(-side[0], -side[1]) : open };
        }
    return null;
  };

  const put = (
    b: StageBody,
    p: {
      at: Readonly<Vec3>;
      yaw: number;
      mark?: StageMark | null;
      floor?: number | null;
      pose?: string;
      why: string;
      warning?: string;
      /** What they sit on, as the script calls it. */
      on?: string;
    },
  ): void => {
    const g = given.get(b.who);
    const told = g?.pose ?? p.pose ?? start.get(b.who)?.pose ?? null;
    if ((p.floor ?? null) === null && told === 'sit' && b.person) {
      const alone = (q: Readonly<Vec3>): boolean =>
        [...placed.values()].every((x) => {
          const other = bodies.get(x.who);
          return x.who === b.who || !other || flat(x.at, q) > b.radius + other.radius + APART_M;
        });
      const edge = room.ledge?.(p.at, b.height, audience, alone, p.on);
      if (edge) p = { ...p, ...edge, warning: undefined };
    }
    const seated = p.floor !== undefined && p.floor !== null;
    const comes = g?.from === undefined && start.get(b.who)?.enters ? o.comes?.(b.who) : null;
    const place: PlannedPlace = {
      who: b.who,
      actor: b.actor,
      at: [p.at[0], p.at[1], p.at[2]],
      yaw: wrap(p.yaw),
      floor: seated ? p.floor! : null,
      mark: p.mark?.name ?? '',
      pose: g?.pose ?? poseOf(b, told, seated),
      from: g?.from ?? comes?.from ?? 0,
      ...(comes ? { shot: comes.shot } : {}),
      why: p.why,
      ...(p.warning ? { warning: p.warning } : {}),
    };
    placed.set(b.who, place);
    out.set(b.who, place);
  };

  /**
   * Room on a seat: its middle, or beside who sits there already; who lies takes what the seat belongs to.
   * `share`: which of how many who sit down on it together.
   */
  const onSeat = (
    b: StageBody,
    m: StageMark,
    share: readonly [i: number, n: number] = [0, 1],
  ): { at: Vec3; floor: number; yaw?: number } | null => {
    const [sx, sy] = turned([1, 0], m.yaw);
    const begins = start.get(b.who);
    if (b.person && (given.get(b.who)?.pose ?? begins?.pose ?? begins?.up?.from) === 'lie') {
      const bed = room.bed?.(m.at, m.yaw, b.height);
      const empty = (p: ScenePlace): boolean =>
        p.who === b.who || flat(p.at, bed!.at) > (p.pose === 'lie' ? 0.3 : 0.6) * b.height;
      if (bed && [...placed.values()].every(empty)) return { ...bed, floor: m.at[2] - 0.46 };
    }
    const own = share[0] - (share[1] - 1) / 2;
    for (const side of new Set([own, 0, 1, -1, 2, -2])) {
      const d = side * (2 * b.radius + 0.02);
      const at: Vec3 = [m.at[0] + sx * d, m.at[1] + sy * d, m.at[2]];
      // the whole of them on it, not over its end
      const held = [-0.6, 0.6].every((k) => {
        const z = room.stand(at[0] + sx * k * b.radius, at[1] + sy * k * b.radius, at);
        return z !== null && Math.abs(z - m.at[2]) <= 0.1;
      });
      if (side && !held) continue;
      const taken = [...placed].some(([who, p]) => {
        const other = bodies.get(who);
        return who !== b.who && !!other && flat(p.at, at) < b.radius + other.radius;
      });
      if (taken) continue;
      const top = side ? room.stand(at[0], at[1], at) : m.at[2];
      if (top === null || Math.abs(top - m.at[2]) > 0.08) continue;
      // the floor before the seat, else about as low as seats are
      const [fx, fy] = turned([0, -1], m.yaw);
      let floor = m.at[2] - 0.46;
      for (const far of [0.5, 0.75, 1]) {
        const z = room.stand(at[0] + fx * far, at[1] + fy * far, [at[0], at[1], floor]);
        if (z !== null && z < m.at[2] - 0.15) {
          floor = z;
          break;
        }
      }
      return { at: hipsOnSeat(room, [at[0], at[1], top], m.yaw, b), floor };
    }
    return null;
  };

  /** The free seat somebody gets up from: the one the words name, else the nearest to what they do next. */
  const seatUpFrom = (b: StageBody, s: ScriptedStart): StageMark | null => {
    if (s.mark && isSeat(s.mark)) return s.mark;
    const thing = s.thing ? room.things?.(s.thing.word)[0] : undefined;
    const near: Readonly<Vec3> =
      s.mark?.at ??
      (thing && [(thing.min[0] + thing.max[0]) / 2, (thing.min[1] + thing.max[1]) / 2, thing.floor]) ??
      (heading ?? main)?.at ??
      o.centre;
    const lies = s.up!.from === 'lie';
    let best: { m: StageMark; d: number } | null = null;
    for (const m of o.marks) {
      if (!isSeat(m) || (lies && !room.bed?.(m.at, m.yaw, b.height)) || !onSeat(b, m)) continue;
      const d = flat(m.at, near);
      if (!best || d < best.d - 1e-9) best = { m, d };
    }
    return best?.m ?? null;
  };

  /** Who stands at a mark already. */
  const at = (m: StageMark): ScenePlace | undefined =>
    [...placed.values()].find((p) => flat(p.at, m.at) < 0.5);

  /** Puts somebody at a mark, or where there is room next to it. */
  const putAt = (
    b: StageBody,
    m: StageMark,
    why: string,
    o: { pose?: string; turns?: boolean; share?: readonly [number, number] } = {},
  ): void => {
    const { pose } = o;
    if (!o.turns) fixed.add(b.who);
    if (isSeat(m)) {
      const seat = onSeat(b, m, o.share);
      if (seat) return put(b, { yaw: m.yaw, ...seat, mark: m, pose, why });
    }
    // where the audience sees them, unless the mark was asked for
    const at = nearest(b, m.at, m.yaw, why === GIVEN ? 0 : m.radius + ASIDE_M);
    const warning = at
      ? undefined
      : `there is no room at '${m.name}' (${inWay(b, m.at, m.yaw) ?? 'nothing to stand on'})`;
    put(b, { at: at ?? m.at, yaw: m.yaw, mark: m, pose, why, warning });
  };

  /** Puts somebody next to another: across the picture when there is room. */
  const putBeside = (b: StageBody, other: ScenePlace, why: string): void => {
    const to = bodies.get(other.who)!;
    const d = o.distance ?? between(b, to);
    const from: Vec3 = [other.at[0], other.at[1], other.floor ?? other.at[2]];
    for (const seen of room.picture ? [true, false] : [false])
      for (const far of [1, 1.2, 1.5, 2])
        for (const deg of [90, -90, 65, -65, 110, -110, 40, -40, 135, -135, 0, 180]) {
          const [x, y] = turned(audience, rad(deg));
          const p: [number, number] = [from[0] + x * d * far, from[1] + y * d * far];
          const z = room.stand(p[0], p[1], from);
          if (z === null) continue;
          const at: Vec3 = [p[0], p[1], z];
          const yaw = yawTo(-x, -y);
          if (seen && !shows(b, at)) continue;
          if (inWay(b, at, yaw) || !room.sees(chest(at, b), chest(from, to))) continue;
          return put(b, { at, yaw, why });
        }
    const at = nearest(b, from, other.yaw);
    put(b, {
      at: at ?? from,
      yaw: other.yaw,
      why,
      ...(at ? {} : { warning: `there is no room beside ${other.who}` }),
    });
  };

  /** Where those go who set out already, and from where. */
  const went = new Map<string, Aim & { from: Vec3 }>();
  /** Where the first thing somebody does leads, null when nothing there is what it names. */
  const aimOf = (b: StageBody, s: ScriptedStart): Aim | null => {
    const { ways, object, partner } = s.goes!.deed;
    const named = [
      ...ways.filter((w) => !NO_AIM.test(w.how)),
      ...(object ? [{ how: '', where: object, who: null }] : []),
      ...(partner && !ways.length ? [{ how: '', where: '', who: partner }] : []),
    ];
    for (const { how, where, who } of named) {
      if (who) {
        const p = placed.get(who);
        const other = bodies.get(who);
        if (p && other) return aimAt(b, p, other);
      }
      if (!where) continue;
      const word = headNoun(where);
      const near = focus(b);
      const [mark] = o.marks
        .filter((m) => markCalled(m, word) > 0)
        .sort((m, n) => markCalled(n, word) - markCalled(m, word) || flat(m.at, near) - flat(n.at, near));
      const [t] = mark ? [] : thingsBy(b, word);
      if (mark) {
        const seat = isSeat(mark);
        const floor = seat ? mark.at[2] - 0.46 : mark.at[2];
        const at: Vec3 = [mark.at[0], mark.at[1], floor];
        // along something that has another mark: from there
        const end =
          how && ALONG.test(how)
            ? o.marks
                .filter((m) => !isSeat(m) && markCalled(m, word) > 0 && flat(m.at, at) > OFF_M[0])
                .sort((m, n) => flat(m.at, at) - flat(n.at, at))[0]
            : undefined;
        return {
          at,
          half: [0, 0],
          gap: seat ? 0.5 : 0,
          front: seat ? mark.yaw : null,
          ...(end ? { from: end.at } : {}),
        };
      }
      if (t)
        return {
          at: [(t.min[0] + t.max[0]) / 2, (t.min[1] + t.max[1]) / 2, t.floor],
          half: [(t.max[0] - t.min[0]) / 2, (t.max[1] - t.min[1]) / 2],
          gap: b.radius + 0.3,
          front: null,
        };
    }
    return null;
  };
  /** Before somebody: where they go to, when they do. */
  const aimAt = (b: StageBody, p: ScenePlace, other: StageBody): Aim => {
    const way = went.get(p.who);
    const at: Vec3 = way?.at ?? [p.at[0], p.at[1], p.floor ?? p.at[2]];
    const gap = talkDistance(b, other, low);
    // two who go to each other come from two sides
    const from = way && ([0, 1, 2].map((i) => 2 * at[i] - way.from[i]) as Vec3);
    return { at, half: [0, 0], gap, front: null, ...(from ? { from } : {}) };
  };

  /** Whether somebody walks straight from one place to another with nothing in their way. */
  const straight = (
    b: StageBody,
    from: Readonly<Vec3>,
    to: readonly [number, number],
    yaw: number,
  ): boolean => {
    const n = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / FREE_STEP_M));
    const slim = { ...b, radius: 0.85 * b.radius };
    let before: Vec3 = [...from];
    for (let i = 1; i <= n; i++) {
      const [x, y] = [0, 1].map((k) => from[k] + ((to[k] - from[k]) * i) / n);
      const z = room.stand(x, y, before);
      if (z === null || room.barred?.(before, [x, y, z], b.height)) return false;
      // the goal itself may be close to what is there
      if (i < n && inWay(slim, [x, y, z], yaw)) return false;
      before = [x, y, z];
    }
    return true;
  };

  /**
   * Puts somebody so many metres off where they go to, with a straight way there and where the audience sees them;
   * `side`: they come from the left (−1) or the right of the picture. False: there is no such place.
   */
  const startOff = (b: StageBody, aim: Aim, metres: number, why: string, side: -1 | 0 | 1): boolean => {
    // from where the scene plays, when both sides are free
    const middle = main && flat(main.at, aim.at) > 1 ? main.at : o.centre;
    const lean = (middle[0] - aim.at[0]) * right[0] + (middle[1] - aim.at[1]) * right[1] < 0 ? -1 : 1;
    const audienceYaw = yawTo(audience[0], audience[1]);
    /** Turned from the audience's side; before a seat, from its front. */
    const dirs =
      aim.front === null
        ? OFF_SIDES.map((deg) => rad(deg * (side || lean)))
        : [0, 30, -30, 60, -60, 90, -90].map((deg) => aim.front! - audienceYaw + rad(deg));
    if (aim.from && !side) {
      const want = yawTo(aim.from[0] - aim.at[0], aim.from[1] - aim.at[1]) - audienceYaw;
      const off = (a: number): number => 1 - Math.cos(a - want);
      dirs.push(want);
      dirs.sort((a, b) => off(a) - off(b));
    }
    const sides = side ? dirs.filter((a) => Math.sin(a) * side > 0.3) : dirs;
    for (const seen of room.picture ? [true, false] : [false])
      for (const share of OFF_SHARES)
        for (const a of sides) {
          const [x, y] = turned(audience, a);
          const edge = Math.min(
            aim.half[0] / Math.max(1e-6, Math.abs(x)),
            aim.half[1] / Math.max(1e-6, Math.abs(y)),
          );
          const [near, far] = [edge + aim.gap, edge + aim.gap + metres * share];
          const p: [number, number] = [aim.at[0] + x * far, aim.at[1] + y * far];
          const z = room.stand(p[0], p[1], aim.at);
          if (z === null) continue;
          const at: Vec3 = [p[0], p[1], z];
          const yaw = yawTo(-x, -y);
          if ((seen && !shows(b, at)) || inWay(b, at, yaw)) continue;
          if (!straight(b, at, [aim.at[0] + x * near, aim.at[1] + y * near], yaw)) continue;
          fixed.add(b.who);
          put(b, { at, yaw, why });
          return true;
        }
    return false;
  };

  /** Next to somebody who goes the same way, turned as they are. */
  const alongside = (b: StageBody, mate: ScenePlace, why: string): boolean => {
    const other = bodies.get(mate.who)!;
    for (const r of [1, 1.4, 1.9])
      for (const deg of [90, -90, 120, -120, 150, -150, 180]) {
        const d = r * (b.radius + other.radius + 0.25);
        const a = mate.yaw + rad(deg);
        const p: [number, number] = [mate.at[0] + Math.sin(a) * d, mate.at[1] - Math.cos(a) * d];
        const z = room.stand(p[0], p[1], mate.at);
        if (z === null || inWay(b, [p[0], p[1], z], mate.yaw)) continue;
        fixed.add(b.who);
        put(b, { at: [p[0], p[1], z], yaw: mate.yaw, why });
        return true;
      }
    return false;
  };

  /** Who begins some way off where they go, or comes in from nowhere the set has; false: like the others. */
  const setsOut = (b: StageBody, mates: Map<string, string>): boolean => {
    const s = start.get(b.who)!;
    if (!s.goes) return false;
    // who comes in by the door begins at it
    const { ways } = s.goes.deed;
    if (
      s.enters &&
      s.mark &&
      DOOR.test(s.mark.name.replace(/_/g, ' ')) &&
      ways.some((w) => DOOR.test(w.where))
    )
      return false;
    const why = `the script: ${quoted(s.text)}`;
    const mate = placed.get(mates.get(s.text) ?? '');
    if (mate && alongside(b, mate, why)) return true;
    let aim = aimOf(b, s);
    if (!aim && s.enters) {
      // to whom they have to do with, else to where the scene plays
      const others = [...placed.values()].filter((p) => p.who !== b.who);
      const to = closest([b], others, talk) ?? others[0];
      const other = to && bodies.get(to.who);
      if (to && other) {
        aim = aimAt(b, to, other);
        // who is met stops some way off
        const part = o.scene.parts.findIndex((x) => x.type === 'BEAT' && x.beat.text === s.text);
        if (metBy(o.scene, b.who, part) === to.who) aim.gap = MET_M;
      } else aim = { at: [...(main?.at ?? o.centre)], half: [0, 0], gap: 0, front: null };
    }
    if (!aim) return false;
    const time = Math.max(0.6, s.goes.seconds - SETS_OFF_S);
    const metres = Math.max(OFF_M[0], Math.min(OFF_M[1], time * paceOf(s.goes.deed, b.height)));
    if (!startOff(b, aim, metres, why, sideOf(s.text))) return false;
    went.set(b.who, { ...aim, from: placed.get(b.who)!.at });
    mates.set(s.text, b.who);
    return true;
  };

  // by hand: marks and points
  for (const b of o.bodies) {
    const g = given.get(b.who);
    if (g?.at) {
      const yaw = typeof g.facing === 'number' ? g.facing : yawTo(audience[0], audience[1]);
      const what = inWay(b, g.at, yaw);
      put(b, { at: g.at, yaw, why: GIVEN, warning: what ? `${what} is in the way there` : undefined });
      const seat = g.pose === 'sit' || g.pose === 'lie' ? seatUnder(room, g.at) : null;
      if (seat) Object.assign(out.get(b.who)!, seat, { warning: undefined });
    } else if (g?.mark) putAt(b, g.mark, GIVEN, { pose: g.pose });
  }
  const beside = o.bodies.filter((b) => !out.has(b.who) && given.get(b.who)?.beside);
  let rest = o.bodies.filter((b) => !out.has(b.who) && !beside.includes(b));

  // where the action puts them, but not out of hearing of whom they talk with
  if (!o.gather) {
    const together = new Map<StageMark, { b: StageBody; s: ScriptedStart }[]>();
    /** Who is at a thing by which words, and where. */
    const atWords = new Map<string, { who: string; at: Vec3 }>();
    for (const b of rest) {
      const company = [...placed.values()].filter((p) => lines(b.who, p.who) > 0);
      const far = (m: StageMark): number =>
        Math.max(0, ...company.map((p) => (flat(p.at, m.at) - 2 * TALK_M) / FAR_M));
      const shut = new Set(o.marks.filter((m) => isSeat(m) && !onSeat(b, m)));
      // a lamp of the stage is near the stage, not the stage
      const there = (word: string, on: boolean): boolean =>
        room.things?.(word).some((t) => !on || isCalled(t.label, word) === 2) ?? false;
      const begins = () =>
        scriptedStart(
          o.scene,
          b.who,
          o.marks.filter((m) => !shut.has(m)),
          { far, there, byDoor },
        );
      let s = begins();
      const seat = s.up && !given.get(b.who)?.pose ? seatUpFrom(b, s) : null;
      if (seat) {
        putAt(b, seat, `the script: ${quoted(s.up!.text)}`, { pose: s.up!.from });
        continue;
      }
      const mate = s.thing ? atWords.get(s.text) : undefined;
      if (mate && s.pose !== 'sit') {
        putBeside(b, placed.get(mate.who)!, `the script: ${quoted(s.text)}`);
        continue;
      }
      // who sits down with another does so next to them
      const spot = mate
        ? { at: mate.at, yaw: yawTo(audience[0], audience[1]) }
        : s.thing
          ? atThing(b, s)
          : null;
      if (spot) {
        const { way, word } = s.thing!;
        if (s.busy || way === 'on') fixed.add(b.who);
        const why = `the script: ${quoted(s.text)}`;
        put(b, { ...spot, pose: s.pose ?? undefined, why, ...(way === 'on' ? { on: word } : {}) });
        if (mate && out.get(b.who)!.floor === null) {
          const at = nearest(b, mate.at, spot.yaw, 1.5);
          if (at) Object.assign(out.get(b.who)!, { at });
        }
        atWords.set(s.text, { who: b.who, at: spot.at });
        continue;
      }
      const first = s;
      const before = s.mark && !isSeat(s.mark) ? at(s.mark) : undefined;
      // who came first has the mark, unless both are put there by the same words
      while (s.mark && !isSeat(s.mark) && at(s.mark)) {
        if (together.get(s.mark)?.some((x) => x.s.text === s.text)) break;
        shut.add(s.mark);
        s = begins();
      }
      const taken = before && (!s.mark || s.score < first.score - 0.6);
      if (taken) s = first;
      if (!s.mark) continue;
      const why = `the script: ${quoted(s.text)}`;
      if (taken) putBeside(b, before, `beside ${before.who}, ${why}`);
      else {
        if (!isSeat(s.mark)) together.set(s.mark, [...(together.get(s.mark) ?? []), { b, s }]);
        // who sits down with others by the same words shares the seat evenly
        const mates = rest.filter((x) => start.get(x.who)?.text === s.text);
        const share = [Math.max(0, mates.indexOf(b)), Math.max(1, mates.length)] as const;
        putAt(b, s.mark, why, { pose: s.pose ?? undefined, turns: !s.busy, share });
      }
    }
    // several at one mark stand round it
    for (const [mark, list] of together) {
      if (list.length < 2) continue;
      for (const { b } of list) placed.delete(b.who);
      const why = `the script: ${quoted(list[0].s.text)}`;
      const bodies = list.map((x) => x.b);
      if (!gather(bodies, mark.at, mark, why)) for (const { b } of list) placed.set(b.who, out.get(b.who)!);
      else for (const { b } of list) fixed.delete(b.who);
    }
  }
  rest = rest.filter((b) => !out.has(b.who));

  // the others together; who goes somewhere at once, or comes in, begins some way off it
  const going = o.gather ? [] : rest.filter((b) => start.get(b.who)!.goes);
  standTogether(rest.filter((b) => !going.includes(b)));
  const mates = new Map<string, string>();
  standTogether(going.filter((b) => !setsOut(b, mates)));
  for (const b of beside) {
    const name = given.get(b.who)!.beside!;
    const other = placed.get(name);
    if (other) putBeside(b, other, `beside ${name}`);
    else putAtCentre(b);
  }

  face();
  return o.bodies.flatMap((b) => out.get(b.who) ?? []);

  /** Puts people together where the scene plays, or next to whom they have to do with. */
  function standTogether(rest: readonly StageBody[]): void {
    if (!rest.length) return;
    const named = o.gather ? null : heading;
    const mark = o.gather ?? main;
    const middle = mark?.at ?? o.centre;
    const partner = closest(rest, [...placed.values()], talk);
    const why = o.gather
      ? `gathers at '${mark!.name}'`
      : named
        ? `the heading names '${named.name}'`
        : mark
          ? `the mark with the most room`
          : 'the middle of the scene';
    const off = partner ? flat(partner.at, middle) : 0;
    const near = partner && !o.gather && (off < 1.5 || off > TALK_M);
    if (near) for (const b of rest) putBeside(b, partner, `beside ${partner.who}`);
    else if (!gather(rest, middle, mark, why))
      for (const b of rest) {
        const p = nearest(b, middle, yawTo(audience[0], audience[1]));
        put(b, {
          at: p ?? middle,
          yaw: yawTo(audience[0], audience[1]),
          mark,
          why,
          ...(p ? {} : { warning: 'there is no room for them' }),
        });
      }
  }

  function putAtCentre(b: StageBody): void {
    const yaw = yawTo(audience[0], audience[1]);
    put(b, { at: nearest(b, o.centre, yaw) ?? o.centre, yaw, why: 'the middle of the scene' });
  }

  /** Puts a group round a point, moved and turned until everybody has room; false: there is none. */
  function gather(
    list: readonly StageBody[],
    at: Readonly<Vec3>,
    mark: StageMark | null,
    why: string,
  ): boolean {
    const order = byTalk(list, talk);
    const apart = o.distance ?? Math.max(0.5, ...pairsOf(order).map(([a, b]) => between(a, b)));
    const alone = order.length === 1;
    const yaw = alone && mark ? mark.yaw : yawTo(audience[0], audience[1]);
    const seen = (m: (typeof GROUP_MOVES)[number]) => [m, true] as const;
    const anyhow = (m: (typeof GROUP_MOVES)[number]) => [m, false] as const;
    const moves = [...(room.picture ? GROUP_MOVES.map(seen) : []), ...GROUP_MOVES.map(anyhow)];
    for (const [m, shown] of moves) {
      if (alone && (m.turn || m.tight < 1)) continue;
      const spots: Vec3[] = [];
      const boxes: StageBox[] = [];
      const circles: Vec3[][] = [];
      const ok = groupShape(order.length, apart * m.tight).every(([x, y], i) => {
        const [rx, ry] = turned([x, y], m.turn);
        const p: [number, number] = [
          at[0] + m.x + right[0] * rx - audience[0] * ry,
          at[1] + m.y + right[1] * rx - audience[1] * ry,
        ];
        const z = room.stand(p[0], p[1], at);
        if (z === null) return false;
        const spot: Vec3 = [p[0], p[1], z];
        if (shown && !shows(order[i], spot, boxes)) return false;
        const toMiddle = alone ? yaw : yawTo(at[0] + m.x - p[0], at[1] + m.y - p[1]);
        if (inWay(order[i], spot, toMiddle, circles)) return false;
        if (i && !room.sees(chest(spot, order[i]), chest(spots[0], order[0]))) return false;
        spots.push(spot);
        if (shown) boxes.push(pictureOf(order[i], spot)!);
        circles.push(bodyCircles(spot, toMiddle, order[i]));
        return true;
      });
      if (!ok) continue;
      order.forEach((b, i) => put(b, { at: spots[i], yaw, mark, why }));
      return true;
    }
    return false;
  }

  /** Turns everybody: as asked, to whom they talk to, else to the middle of the group or the audience. */
  function face(): void {
    for (const p of out.values()) {
      const g = given.get(p.who)?.facing;
      if (typeof g === 'number') p.yaw = wrap(g);
      else if (g !== undefined) {
        const at = typeof g === 'string' ? placed.get(g)?.at : g;
        if (at && flat(at, p.at) > 0.05) p.yaw = yawTo(at[0] - p.at[0], at[1] - p.at[1]);
      } else if (p.floor === null && !fixed.has(p.who)) {
        const others = [...placed.values()].filter((q) => q.who !== p.who && flat(q.at, p.at) < 2 * TALK_M);
        const main = closest([bodies.get(p.who)!], others, talk);
        if (!main) continue;
        const asked = talk(p.who, main.who) > 0 || others.length === 1;
        const [x, y] = asked
          ? [main.at[0], main.at[1]]
          : [0, 1].map((i) => others.reduce((s, q) => s + q.at[i], 0) / others.length);
        const yaw = yawTo(x - p.at[0], y - p.at[1]);
        const open = wrap(yawTo(audience[0], audience[1]) - yaw);
        p.yaw = wrap(yaw + Math.sign(open) * Math.min(CHEAT, Math.abs(open) / 2));
      }
    }
  }
}

const chest = (at: Readonly<Vec3>, b: StageBody): Vec3 => [at[0], at[1], at[2] + 0.72 * b.height];

/** Share of the thigh that lies on a seat at least. */
const ON_SEAT = 0.9;

/** Where the hips of somebody go who sits on a seat at `at`: nearer to its edge when their legs are short for it. */
export function hipsOnSeat(
  room: Pick<StageRoom, 'edge'>,
  at: Readonly<Vec3>,
  yaw: number,
  b: Pick<StageBody, 'thigh'>,
): Vec3 {
  const edge = b.thigh ? (room.edge?.(at, yaw) ?? null) : null;
  const ahead = edge === null ? 0 : Math.min(edge - 0.1, edge - ON_SEAT * b.thigh!);
  if (ahead < 0.02) return [at[0], at[1], at[2]];
  return [at[0] + Math.sin(yaw) * ahead, at[1] - Math.cos(yaw) * ahead, at[2]];
}

/** The top of a seat at a point somebody is to sit at: `at` and the floor beside it. */
function seatUnder(room: StageRoom, at: Readonly<Vec3>): { at: Vec3; floor: number } | null {
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    const low = room.stand(at[0] + 0.6 * Math.cos(a), at[1] + 0.6 * Math.sin(a), [
      at[0],
      at[1],
      at[2] - 0.45,
    ]);
    if (low !== null && at[2] - low > 0.2 && at[2] - low < 1)
      return { at: [at[0], at[1], at[2]], floor: low };
  }
  return null;
}

/** The pose somebody begins in. */
function poseOf(b: StageBody, told: string | null, seated: boolean): string {
  if (seated) return told === 'lie' ? 'lie' : 'sit';
  if (!b.person) return told === 'sit_ground' ? 'sit' : told === 'sit' || told === 'lie' ? told : 'stand';
  return told === 'sit' ? 'sit_ground' : (told ?? 'stand');
}

const pairsOf = <T>(list: readonly T[]): [T, T][] =>
  list.flatMap((a, i) => list.slice(i + 1).map((b): [T, T] => [a, b]));

/** The two who talk most at the ends, the others between them. */
function byTalk(list: readonly StageBody[], talk: (a: string, b: string) => number): StageBody[] {
  if (list.length < 3) return [...list];
  let best: [StageBody, StageBody] = [list[0], list[1]];
  for (const [a, b] of pairsOf(list)) if (talk(a.who, b.who) > talk(best[0].who, best[1].who)) best = [a, b];
  return [best[0], ...list.filter((b) => !best.includes(b)), best[1]];
}

/** Of `among`, whom `list` has most to do with; the first when nobody talks. */
function closest(
  list: readonly StageBody[],
  among: readonly ScenePlace[],
  talk: (a: string, b: string) => number,
): ScenePlace | null {
  let best: { p: ScenePlace; n: number } | null = null;
  for (const p of among) {
    const n = list.reduce((s, b) => s + talk(b.who, p.who), 0);
    if (!best || n > best.n) best = { p, n };
  }
  return best?.p ?? null;
}
