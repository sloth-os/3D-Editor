import type { Vec3 } from '../math/types';
import type { ScriptBeat } from './beats';
import type { DeedWay, ScriptDeed } from './deeds';
import { isCalled, isSeat, type StageMark } from './stage-marks';
import { hipsOnSeat, talkDistance, type StageBody } from './stage-plan';
import {
  flat,
  headNoun,
  middle,
  wrap,
  yawTo,
  type BodyStance,
  type Goal,
  type PerformStage,
  type PerformThing,
  type Player,
} from './perform-stage';
import { besideSeat } from './ways';

/*
 * Where people go in a scene, from the script's words: to a mark, a seat, a thing, somebody, out of the door; always
 * places where there is room to stand.
 */

/** How somebody goes, by the verb: metres a second of an adult. */
export const GOES: Readonly<Record<string, number>> = {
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
/** Whether a deed leads somewhere. */
export function goesSomewhere(d: ScriptDeed): boolean {
  if (d.verb === 'hide') return d.ways.length > 0;
  if (d.kind !== 'MOVE' && d.kind !== 'ENTER' && d.kind !== 'EXIT') return false;
  return (
    Object.hasOwn(GOES, d.verb) ||
    d.kind !== 'MOVE' ||
    (d.ways.length > 0 && !/^(?:dance|jump|float|fly|swim|fall|land)$/.test(d.verb))
  );
}

export const DOOR = /\b(?:door|entrance|exit|gate|entry)\b/i;
/** How far before a thing or somebody a walk ends (m). */
const BEFORE_THING_M = 0.3;

export class PerformGoals {
  constructor(private readonly s: PerformStage) {}

  /** Where the words of a deed lead, null when they name nothing there is. */
  goalOf(p: Player, d: ScriptDeed, b: ScriptBeat, lead: Player | null): Goal | null {
    if (lead?.way && goesSomewhere(d)) return this.besideOf(p, lead);
    for (const w of d.ways) {
      const goal = this.wayGoal(p, w, b);
      if (goal) return goal;
    }
    if (d.partner && !d.ways.length) {
      const other = this.s.players.get(d.partner);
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

  wayGoal(p: Player, w: DeedWay, b: ScriptBeat): Goal | null {
    if (w.who) {
      const other = this.s.players.get(w.who);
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
    const [thing] = this.s.o.things(word, p.at);
    if (thing) return this.atThing(p, thing, w.how);
    return null;
  }

  /** The mark with a name, nearest to somebody; `seat`: one to sit at. */
  markCalled(p: Player, word: string, seat: boolean): StageMark | null {
    let best: { m: StageMark; score: number } | null = null;
    for (const m of this.s.o.marks) {
      if (isSeat(m) !== seat) continue;
      const how = isCalled(m.name.replace(/_\d+$|_/g, ' ').trim(), word);
      if (!how || this.s.taken(m.at, p.b, p, 0.6)) continue;
      const score = 10 * how - flat(m.at, p.at);
      if (!best || score > best.score) best = { m, score };
    }
    return best?.m ?? null;
  }

  seatOf(p: Player, ways: readonly DeedWay[]): Goal | null {
    for (const w of ways) {
      if (!w.where || !/^(?:in|on|to)$/.test(w.how)) continue;
      const seat = this.markCalled(p, headNoun(w.where), true);
      if (seat) return this.seatGoal(p, seat, w.where);
    }
    return null;
  }

  seatGoal(p: Player, m: StageMark, what: string, stance: BodyStance = 'sit'): Goal {
    const floor = this.floorBefore(m);
    const at = hipsOnSeat(this.s.o.room, m.at, m.yaw, p.b);
    return {
      places: besideSeat(this.s.o.room, at, m.yaw, floor, p.b).slice(0, 4),
      yaw: () => null,
      seat: { at, yaw: m.yaw, floor, stance },
      what,
    };
  }

  /** The height of the floor before a seat. */
  floorBefore(m: Pick<StageMark, 'at' | 'yaw'>): number {
    const guess = m.at[2] - 0.46;
    for (const far of [0.5, 0.75, 1])
      for (const side of [0, 1.2, -1.2]) {
        const a = m.yaw + side;
        const z = this.s.o.room.stand(m.at[0] + Math.sin(a) * far, m.at[1] - Math.cos(a) * far, [
          m.at[0],
          m.at[1],
          guess,
        ]);
        if (z !== null && z < m.at[2] - 0.15) return z;
      }
    return guess;
  }

  /** Places at a point, and round it when somebody is there. */
  aroundPoint(p: Player, at: Readonly<Vec3>, yaw: number, what: string): Goal {
    const places: Vec3[] = [];
    for (const r of [0, 0.5, 0.9, 1.4])
      for (let k = 0; k < (r ? 8 : 1); k++) {
        const a = yaw + Math.PI / 2 + (k * Math.PI) / 4;
        const free = this.s.roomAt(p, at[0] + r * Math.sin(a), at[1] - r * Math.cos(a), at[2], yaw);
        if (free) places.push(free);
      }
    return { places: places.slice(0, 5), yaw: () => yaw, what };
  }

  /** Before somebody, as far as one talks. */
  near(p: Player, other: Player, how = 'to'): Goal {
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
        const free = this.s.roomAt(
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
  besideOf(p: Player, lead: Player): Goal {
    const places: Vec3[] = [];
    const d = p.b.radius + lead.b.radius + 0.25;
    for (const off of [Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, (-3 * Math.PI) / 4, Math.PI])
      for (const r of [d, 1.4 * d]) {
        const a = lead.yaw + off;
        const at = this.s.roomAt(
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
  behindOf(p: Player, other: Player): Goal {
    const { points } = other.way!;
    const last = points[points.length - 1];
    const prior = points[points.length - 2] ?? other.before ?? p.at;
    const l = flat(last, prior) || 1;
    const d = Math.min(0.9 * l, talkDistance(p.b, other.b));
    const at = [0, 1, 2].map((i) => last[i] + ((prior[i] - last[i]) * d) / l) as Vec3;
    return { ...this.aroundPoint(p, at, yawTo(at, last), other.b.who), yaw: (q) => yawTo(q, last) };
  }

  /** At a side of a thing where there is room, turned to it. */
  atThing(p: Player, t: PerformThing, how: string): Goal | null {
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
        const at = this.s.roomAt(p, c[0] + dx * r, c[1] + dy * r, t.floor, Math.atan2(-dx, dy));
        if (!at) continue;
        places.push(at);
        break;
      }
    }
    if (!places.length) return null;
    return { places: places.slice(0, 5), yaw: (at) => yawTo(at, c), what: t.label };
  }

  /** Once round a thing. */
  round(p: Player, t: PerformThing): Goal | null {
    const c = middle(t);
    const far = Math.hypot(t.max[0] - t.min[0], t.max[1] - t.min[1]) / 2 + p.b.radius + 0.35;
    const a = Math.atan2(p.at[1] - c[1], p.at[0] - c[0]) + 1.75 * Math.PI;
    const at = this.s.roomAt(p, c[0] + far * Math.cos(a), c[1] + far * Math.sin(a), t.floor, 0);
    return at && { places: [at], yaw: () => null, what: t.label };
  }

  /** Some steps farther than a point, seen from where somebody is. */
  beyond(p: Player, at: Readonly<Vec3>, what: string): Goal {
    const l = flat(at, p.at) || 1;
    const [dx, dy] = [(at[0] - p.at[0]) / l, (at[1] - p.at[1]) / l];
    const places: Vec3[] = [];
    for (const r of [2.4, 1.8, 3, 1.3])
      for (const side of [0.4, -0.4, 0.9, -0.9]) {
        const free = this.s.roomAt(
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
  across(p: Player, what: string): Goal | null {
    const far = this.s.o.marks
      .filter((m) => !isSeat(m) && flat(m.at, p.at) > 1.5 && !this.s.taken(m.at, p.b, p))
      .sort((a, b) => flat(b.at, p.at) - flat(a.at, p.at))[0];
    if (far) return { ...this.aroundPoint(p, far.at, far.yaw, what) };
    const [thing] = this.s.o.things(headNoun(what), p.at);
    return thing ? this.beyond(p, middle(thing), what) : null;
  }

  /** Away from a point, or from everybody: the mark that is farthest from them. */
  awayFrom(p: Player, point: Readonly<Vec3> | null): Goal | null {
    const others = this.s.others(p).map((x) => x.at);
    const from = point ? [point] : others.length ? others : [p.at];
    const off = (m: StageMark) => Math.min(...from.map((q) => flat(q, m.at)));
    const [best] = this.s.o.marks
      .filter((m) => !isSeat(m) && flat(m.at, p.at) > 1)
      .sort((a, b) => off(b) - off(a));
    return best ? { ...this.aroundPoint(p, best.at, best.yaw, best.name), yaw: () => null } : null;
  }

  /** The way out: the door, or the mark farthest from everybody. */
  wayOut(p: Player): Goal | null {
    const door = this.s.o.marks.find((m) => !isSeat(m) && DOOR.test(`${m.name.replace(/_/g, ' ')}`));
    if (door) return { ...this.aroundPoint(p, door.at, wrap(door.yaw + Math.PI), 'door'), places: [door.at] };
    return this.awayFrom(p, null);
  }

  /** Where somebody who comes in goes: to whom they talk with, else a few steps into the place. */
  comesTo(p: Player, part: number): Goal | null {
    const { scene } = this.s.o;
    const next = scene.parts
      .slice(part + 1)
      .flatMap((x) => (x.type === 'LINE' && x.line.speaker !== p.b.who ? [x.line.speaker] : []))
      .map((n) => this.s.players.get(n))
      .find((x) => x?.here && x !== p);
    if (next) {
      const goal = this.near(p, next);
      if (goal.places.length && flat(goal.places[0], p.at) > 0.8) return goal;
    }
    return this.someSteps(p);
  }

  /** A few steps ahead, or to a side where there is room. */
  someSteps(p: Player): Goal | null {
    const places: Vec3[] = [];
    for (const r of [2.4, 1.6])
      for (const off of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.4, -2.4]) {
        const a = p.yaw + off;
        const at = this.s.roomAt(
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

  nearestSeat(p: Player): Goal | null {
    const free = this.s.o.marks.filter((m) => isSeat(m) && !this.s.taken(m.at, p.b, p, 0.8));
    const [m] = free.sort((a, b) => flat(a.at, p.at) - flat(b.at, p.at));
    return m && flat(m.at, p.at) < 6 ? this.seatGoal(p, m, m.name) : null;
  }
}
