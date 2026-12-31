import type { Vec3 } from '../math/types';
import type { ScriptBeat } from './beats';
import type { DeedWay, ScriptDeed } from './deeds';
import { isSeat, markCalled, type StageMark } from './stage-marks';
import { hipsOnSeat, REACHES, talkDistance, type StageBody } from './stage-plan';
import {
  flat,
  middle,
  wrap,
  yawTo,
  type Goal,
  type PerformStage,
  type PerformThing,
  type Player,
} from './perform-stage';
import { headNoun } from './script-words';
import { DOOR, goesSomewhere, metBy } from './going';
import { besideSeat } from './ways';

/*
 * Where people go in a scene, from the script's words: to a mark, a seat, a thing, somebody, out of the door; always
 * places where there is room to stand.
 */

/** So far off somebody stops to whom another comes (m). */
const MET_M = 2.4;
/** How far before a thing or somebody a walk ends (m), and how much farther where that is no place to stand. */
const BEFORE_THING_M = 0.3;
const FARTHER_M = [0, 0.3, 0.7] as const;
/** How far beside the way somebody sits who comes up to them stands at most (rad): their hands reach no farther. */
const BESIDE = 1.5;
/** How far before them the hands of somebody work who stands (share of their height), and the same for them. */
const HANDS_WORK = 0.3;
const HANDS_FARTHER_M = [0, 0.08, 0.16, 0.26, 0.4, 0.7] as const;
/** What is no farther than this from its middle to its edge is worked on in its middle: a lever, a post (m). */
const SLIM_M = 0.32;
/** A metre farther from a thing than one would stand is as bad as going so far round it (rad). */
const ROUND_PER_M = 2.5;
/** What is higher over the floor than this, by one's own height, is taken without bending down. */
const LOW = 0.33;

/** Whether something at a height is so near to the floor somebody stands on that they bend down for it. */
export const isLow = (b: Pick<StageBody, 'height'>, floor: number, z: number): boolean =>
  z - floor < LOW * b.height;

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
      // 'crosses the room', 'crosses the bridge': over it, to its other side
      const over = d.verb === 'cross' ? this.across(p, d.object) : null;
      return over ?? this.wayGoal(p, { how: 'to', where: d.object, who: null }, b);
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
      return (w.how === 'by' && this.besideOf(p, other)) || this.near(p, other, w.how);
    }
    if (!w.where) {
      if (w.how === 'back' && p.before) return { places: [p.before], yaw: () => null, what: 'back' };
      return w.how === 'away' ? this.awayFrom(p, null) : null;
    }
    if (w.how === 'with' || w.how === 'from' || w.how === 'off') return null;
    const where = b.about && /^its?\b/i.test(w.where) ? b.about : w.where;
    if (w.how === 'across') return this.across(p, where);
    const word = headNoun(where);
    const seat = /^(?:in|on|to)$/.test(w.how) ? this.markNamed(p, word, true) : null;
    if (seat) return this.seatAt(p, seat, where);
    const mark = /^(?:to|by|before|in|on|up|down|along)$/.test(w.how) ? this.markNamed(p, word, false) : null;
    if (mark) return this.aroundPoint(p, mark.at, mark.yaw, mark.name);
    const [thing] = this.s.things(where, p.at);
    if (thing) return this.atThing(p, thing, w.how);
    return null;
  }

  /** The mark with a name, nearest to somebody; `seat`: one to sit at. */
  markNamed(p: Player, word: string, seat: boolean): StageMark | null {
    let best: { m: StageMark; score: number } | null = null;
    for (const m of this.s.o.marks) {
      if (isSeat(m) !== seat) continue;
      const how = markCalled(m, word);
      const taken = this.s.taken(m.at, p.b, p, 0.6);
      // before a door there is room for two
      if (!how || (taken && seat)) continue;
      const score = 10 * how - flat(m.at, p.at) - (taken ? 5 : 0);
      if (!best || score > best.score) best = { m, score };
    }
    return best?.m ?? null;
  }

  /**
   * Where somebody sits down by the words of a deed: next to whom it names, on what it names, else at the place it
   * names; null when it names none. `marks`: only on seats the set has marks for ('climbs into the bed').
   */
  seatFor(p: Player, d: ScriptDeed, b: ScriptBeat, marks = false): Goal | null {
    for (const w of d.ways) {
      if (w.who) {
        const other = marks || w.how === 'from' ? undefined : this.s.players.get(w.who);
        if (!other?.here || other === p) continue;
        const beside = this.seatBeside(p, other);
        if (beside) return beside;
        const goal = this.besideOf(p, other);
        if (goal) return { ...goal, low: other.stance !== 'stand' };
        continue;
      }
      if (!w.where || !/^(?:in|on|to)$/.test(w.how)) continue;
      const where = b.about && /^its?\b/i.test(w.where) ? b.about : w.where;
      const seat = this.seatCalled(p, headNoun(where), where, marks);
      if (seat) return seat;
    }
    return null;
  }

  /** The seat with a name: its mark, else the edge of what is called so. */
  private seatCalled(p: Player, word: string, what: string, marks: boolean): Goal | null {
    const mark = this.markNamed(p, word, true);
    if (mark) return this.seatAt(p, mark, what);
    if (marks) return null;
    for (const t of this.s.things(what, p.at).slice(0, 3)) {
      const c = middle(t);
      const ledge = this.ledge(p, [c[0], c[1], t.floor], word);
      if (ledge) return ledge;
    }
    return null;
  }

  /** The edge of something near a place that somebody can sit on, on the side they come from. */
  private ledge(p: Player, at: Readonly<Vec3>, word?: string): Goal | null {
    const l = flat(p.at, at);
    const to = l > 0.1 ? ([(p.at[0] - at[0]) / l, (p.at[1] - at[1]) / l] as const) : ([0, -1] as const);
    const free = (q: Readonly<Vec3>) => !this.s.taken(q, p.b, p, 0.9);
    const found = this.s.o.room.ledge?.(at, p.b.height, to, free, word);
    return found ? this.seatAt(p, found, word ?? '', found.floor) : null;
  }

  /** On the same seat as somebody, next to them: on the side one comes from when there is room. */
  private seatBeside(p: Player, other: Player): Goal | null {
    if (other.stance !== 'sit' || other.floor === null) return null;
    const { room } = this.s.o;
    const [sx, sy] = [Math.cos(other.yaw), Math.sin(other.yaw)];
    const r = p.b.radius;
    const d = r + other.b.radius + 0.06;
    const first = (p.at[0] - other.at[0]) * sx + (p.at[1] - other.at[1]) * sy < 0 ? -1 : 1;
    for (const side of [first, -first]) {
      const at: Vec3 = [other.at[0] + side * d * sx, other.at[1] + side * d * sy, other.at[2]];
      const held = [-0.6, 0, 0.6].every((k) => {
        const z = room.stand(at[0] + sx * k * r, at[1] + sy * k * r, at, 0.12);
        return z !== null && Math.abs(z - at[2]) <= 0.1;
      });
      if (held && !this.s.taken(at, p.b, p, 0.9))
        return this.seatAt(p, { at, yaw: other.yaw }, other.b.who, other.floor);
    }
    return null;
  }

  private seatAt(
    p: Player,
    m: Pick<StageMark, 'at' | 'yaw'>,
    what: string,
    floor = this.floorBefore(m),
  ): Goal {
    const at = hipsOnSeat(this.s.o.room, m.at, m.yaw, p.b);
    return {
      places: besideSeat(this.s.o.room, at, m.yaw, floor, p.b).slice(0, 4),
      yaw: () => null,
      seat: { at, yaw: m.yaw, floor, stance: 'sit' },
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

  /**
   * Up to somebody, `reach` apart, from the side one comes from; to somebody who sits not behind their back. Null when
   * there is no ground.
   */
  closeTo(p: Player, other: Player, reach: number): Goal | null {
    const come = yawTo(other.at, p.at);
    const places: Vec3[] = [];
    const beside = wrap(come - other.yaw);
    const ways =
      other.stance === 'stand' || Math.abs(beside) < BESIDE
        ? [0, 0.4, -0.4, 0.9, -0.9].map((off) => come + off)
        : [1, 0.7, 0.4, -1, -0.7, -0.4].map((k) => other.yaw + k * Math.sign(beside) * BESIDE);
    for (const a of ways) {
      const [x, y] = [other.at[0] + reach * Math.sin(a), other.at[1] - reach * Math.cos(a)];
      const z = this.s.o.room.stand(x, y, [x, y, other.floor ?? other.at[2]], 0.3);
      if (z !== null) places.push([x, y, z]);
    }
    return places.length ? { places, yaw: (q) => yawTo(q, other.at), what: other.b.who } : null;
  }

  /** Next to somebody, turned as they are; null when there is no room. */
  besideOf(p: Player, lead: Player): Goal | null {
    const places: Vec3[] = [];
    const d = p.b.radius + lead.b.radius + 0.25;
    for (const off of [Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, (-3 * Math.PI) / 4, Math.PI])
      for (const r of [d, 1.4 * d]) {
        const a = lead.yaw + off;
        const at = this.s.roomAt(
          p,
          lead.at[0] + r * Math.sin(a),
          lead.at[1] - r * Math.cos(a),
          lead.floor ?? lead.at[2],
          lead.yaw,
        );
        if (at) places.push(at);
      }
    return places.length ? { places: places.slice(0, 5), yaw: () => lead.yaw, what: lead.b.who } : null;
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

  /**
   * At a side of a thing where there is room, turned to it: the side one comes from, unless one can stand
   * nearer to it at another. `hands`: so near that they work on it.
   */
  atThing(p: Player, t: PerformThing, how: string, hands = false): Goal | null {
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
    const down = t.small && isLow(p.b, t.floor, c[2]);
    const found: { at: Vec3; cost: number }[] = [];
    const farther = down ? [0, 0.15, 0.4] : hands ? HANDS_FARTHER_M : FARTHER_M;
    // in a door, or so large that one is in it: 'into the clearing'
    for (const off of [0, 0.35, -0.35, 0.8, -0.8, 1.3, -1.3, 1.9, -1.9, 2.6, -2.6, Math.PI]) {
      const [dx, dy] = [Math.cos(start + off), Math.sin(start + off)];
      let near = this.reachDown(p, t);
      if (!down) {
        const box = Math.min(half[0] / Math.max(1e-6, Math.abs(dx)), half[1] / Math.max(1e-6, Math.abs(dy)));
        // what is round leaves the corners of its box free, and what is not is in the way there
        const round = (half[0] * half[1]) / Math.max(1e-6, Math.hypot(half[1] * dx, half[0] * dy));
        const edge = Math.min(round, box);
        const work = HANDS_WORK * p.b.height;
        near = !hands
          ? box + p.b.radius + BEFORE_THING_M
          : edge > SLIM_M
            ? edge + Math.max(p.b.radius, work)
            : Math.max(edge + p.b.radius, work);
      }
      for (const more of farther) {
        const r = near + more;
        const at = this.s.roomAt(p, c[0] + dx * r, c[1] + dy * r, t.floor, Math.atan2(-dx, dy));
        if (!at) continue;
        found.push({ at, cost: Math.abs(off) + ROUND_PER_M * more });
        break;
      }
    }
    if (!found.length) return null;
    const places = found.sort((a, b) => a.cost - b.cost).map((x) => x.at);
    return { places: places.slice(0, 5), yaw: (at) => yawTo(at, c), what: t.label };
  }

  /** How far from the middle of a small thing on the ground one stands to pick it up (m). */
  reachDown(p: Player, t: PerformThing): number {
    return (t.max[0] - t.min[0] + t.max[1] - t.min[1]) / 4 + REACHES * p.b.height;
  }

  /** Once round a thing. */
  round(p: Player, t: PerformThing): Goal | null {
    const c = middle(t);
    const far = Math.hypot(t.max[0] - t.min[0], t.max[1] - t.min[1]) / 2 + p.b.radius + 0.35;
    const a = Math.atan2(p.at[1] - c[1], p.at[0] - c[0]) + 1.75 * Math.PI;
    const at = this.s.roomAt(p, c[0] + far * Math.cos(a), c[1] + far * Math.sin(a), t.floor, 0);
    return at && { places: [at], yaw: () => null, what: t.label };
  }

  /** A step or two back from somebody or something, or from what is before them: they keep facing it. */
  backOf(p: Player, d: ScriptDeed): Goal | null {
    const from = d.ways.find((w) => w.how === 'from');
    const who = from?.who ?? d.partner;
    const other = who ? this.s.players.get(who) : undefined;
    const [thing] = from?.where ? this.s.things(from.where, p.at) : [];
    const at = other?.at ?? (thing && middle(thing));
    const yaw = at && flat(at, p.at) > 0.3 ? yawTo(p.at, at) : p.yaw;
    const places: Vec3[] = [];
    for (const r of [1.1, 0.75, 0.5])
      for (const off of [0, 0.4, -0.4, 0.8, -0.8]) {
        const a = yaw + Math.PI + off;
        const [x, y] = [p.at[0] + r * Math.sin(a), p.at[1] - r * Math.cos(a)];
        const free = this.s.roomAt(p, x, y, p.floor ?? p.at[2], yaw);
        if (free) places.push(free);
      }
    return places.length ? { places: places.slice(0, 4), yaw: () => null, what: '', backwards: true } : null;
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

  /** To the other side of a place that has a mark, else to the farthest mark: 'crosses the room'. */
  across(p: Player, what: string): Goal | null {
    const word = headNoun(what);
    const [named] = this.s.o.marks
      .filter((m) => !isSeat(m) && markCalled(m, word))
      .sort((a, b) => flat(a.at, p.at) - flat(b.at, p.at));
    const over = named && this.through(p, named, what);
    if (over) return over;
    const far = this.s.o.marks
      .filter((m) => !isSeat(m) && flat(m.at, p.at) > 1.5 && !this.s.taken(m.at, p.b, p))
      .sort((a, b) => flat(b.at, p.at) - flat(a.at, p.at))[0];
    if (far) return { ...this.aroundPoint(p, far.at, far.yaw, what) };
    const [thing] = this.s.things(what, p.at);
    return thing ? this.beyond(p, middle(thing), what) : null;
  }

  /**
   * From one side of a place to the other: across the view of who looks at it from before its mark and a little up
   * to them, where there is room on both sides; from where somebody stands who is seen there.
   */
  private through(p: Player, m: StageMark, what: string): Goal | null {
    const side = (yaw: number, r: number) =>
      this.s.roomAt(p, m.at[0] + r * Math.sin(yaw), m.at[1] - r * Math.cos(yaw), m.at[2], yaw);
    const ways: { from: Vec3; to: Vec3 }[] = [];
    for (const r of [3, 2.2, 1.5]) {
      for (const deg of [75, -75, 50, -50, 100, -100, 25, -25, 130, -130, 155, -155, 0, 180]) {
        const yaw = m.yaw + (deg * Math.PI) / 180;
        const [from, to] = [side(yaw + Math.PI, r), side(yaw, r)];
        if (from && to) ways.push({ from, to });
      }
      if (ways.length) break;
    }
    if (!ways.length) return null;
    // who comes from one side goes to the other; from its middle, the way that comes first
    const off = flat(m.at, p.at) > 1.2;
    if (off) ways.sort((a, b) => flat(a.from, p.at) - flat(b.from, p.at));
    return { places: ways.slice(0, 5).map((w) => w.to), yaw: () => null, what, from: ways[0].from };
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

  /** The mark at the way in and out. */
  doorMark(): StageMark | null {
    return this.s.o.marks.find((m) => !isSeat(m) && DOOR.test(m.name.replace(/_/g, ' '))) ?? null;
  }

  /** Whether the scene plays in a room. */
  get indoors(): boolean {
    return !/^EXT/.test(this.s.o.scene.int_ext);
  }

  /** The way out: the door, or the mark farthest from everybody. */
  wayOut(p: Player): Goal | null {
    const door = this.doorMark();
    if (door) return { ...this.aroundPoint(p, door.at, wrap(door.yaw + Math.PI), 'door'), places: [door.at] };
    return this.awayFrom(p, null);
  }

  /** Where somebody who comes in goes: to whom they talk with, else, or when somebody comes to them, some steps. */
  comesTo(p: Player, part: number): Goal | null {
    const { scene } = this.s.o;
    const comer = this.s.players.get(metBy(scene, p.b.who, part) ?? '');
    if (comer?.here && comer !== p) {
      const some = this.someSteps(p, comer.at);
      return some && { ...some, what: comer.b.who };
    }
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

  /** A few steps ahead, or to a side where there is room; `off`: not up to who is there. */
  someSteps(p: Player, off: Readonly<Vec3> | null = null): Goal | null {
    const places: Vec3[] = [];
    for (const r of off ? [2.4, 1.6, 1, 0.6] : [2.4, 1.6])
      for (const side of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.4, -2.4]) {
        const a = p.yaw + side;
        const [x, y] = [p.at[0] + r * Math.sin(a), p.at[1] - r * Math.cos(a)];
        const at = this.s.roomAt(p, x, y, p.floor ?? p.at[2], a);
        if (at && (!off || flat(at, off) > MET_M)) places.push(at);
        if (off && Math.abs(side) >= 1) break;
      }
    return places.length ? { places: places.slice(0, 5), yaw: () => null, what: '' } : null;
  }

  /** The free seat nearest to a place, up to so many metres off: one of the set's, else something to sit on. */
  nearestSeat(p: Player, near: Readonly<Vec3>, within: number): Goal | null {
    const free = this.s.o.marks.filter((m) => isSeat(m) && !this.s.taken(m.at, p.b, p, 0.8));
    const [m] = free.sort((a, b) => flat(a.at, near) - flat(b.at, near));
    if (m && flat(m.at, near) < within) return this.seatAt(p, m, m.name);
    return this.ledge(p, [near[0], near[1], p.floor ?? near[2]]);
  }
}
