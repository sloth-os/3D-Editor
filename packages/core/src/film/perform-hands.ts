import { hasHandle } from '../desk/characters/handles';
import type { Vec3 } from '../math/types';
import type { ScriptBeat } from './beats';
import type { ScriptDeed } from './deeds';
import { THROWS } from './going';
import { isLow } from './perform-goals';
import { PerformMoves, type ActTime } from './perform-moves';
import {
  flat,
  middle,
  wrap,
  yawTo,
  type Act,
  type ActClip,
  type Bodies,
  type ClipAct,
  type Goal,
  type HandsAt,
  type PerformThing,
  type Player,
} from './perform-stage';
import { TURNS_FROM } from './perform-gaze';
import { headNoun } from './script-words';
import { isCalled } from './stage-marks';

/*
 * What hands do in a scene: gestures, touching somebody, and things that are taken, put down, given, thrown and
 * caught. A thing the script first speaks of in somebody's hands is there from the start.
 */

/** What brings a hand to a thing and keeps it there. */
const TAKES = /^(?:pick|take|grab|lift|hold|carry|catch|snatch|fetch|raise|grasp|seize|get|pull|clutch)$/;
/** What one has in the hand while one does it. */
const HOLDS = /^(?:hold|carry|clutch|read|eat|drink|sip|bite|unfold|polish|wave|swing)$/;
/** What brings a thing up high, which is seen after it is in the hand. */
const LIFTS = /^(?:lift|raise)$/;
const HIGH = /\b(?:up|high|aloft|over (?:his|her|their) heads?)\b/i;
/** What needs no movement: the arm keeps it before the body. */
const CARRIES = /^(?:hold|carry|clutch)$/;
/** 'with the lantern in his hand', 'a paper boat in her hands': what somebody has while they do something else. */
const WITH_IT =
  /(?:\bwith|,|\band)\s+((?:an?|the|his|her|their)\s+[^,.;]+?)\s+in\s+(?:his|her|their|one|both)\s+(?:\w+\s+)?(?:hands?|arms?|fist)\b/i;
/** What is taken into a hand is smaller than this (m). */
export const IN_HAND_M = 0.6;
/** What one works at with the hands. */
const WORKS = /^(?:mend|repair|fix|sew|carve|polish|wind|unfold)$/;

/** 'walks along the pier with the lantern': what somebody goes about with. */
const GOES_WITH =
  /\b(?:walk|run|come|go|hurrie|hurry|wander|climb|stroll|step|march|creep|sneak|rush|arrive|appear|enter|leave|return|stand|sit|wait)(?:e?s)?\b[^,.;]*?\swith\s+((?:an?|the|his|her|their)\s+(?:[^\s,.;]+\s+){0,2}?[^\s,.;]+)(?=[,.;]|\s+(?:and|to|in|into|on|onto|through|over|along|across|past|at|by|towards?|up|down|under|behind)\b|$)/i;

/** What they go about with that may be a thing in their hand ('with the lantern'), or none ('with a limp'). */
export const goesWith = (text: string): string => GOES_WITH.exec(text)?.[1] ?? '';

/** What a sentence says somebody has in the hands meanwhile, '' for nothing. */
export const inTheirHands = (text: string): string => WITH_IT.exec(text)?.[1] ?? '';

/** Whether a deed puts a thing into somebody's hand, or needs it there. */
export const isPutInHand = (d: ScriptDeed): boolean =>
  d.kind === 'HANDLE' &&
  !!d.object &&
  !/^(?:on|off)$/.test(d.particle) &&
  !/^(?:pull|get)$/.test(d.verb) &&
  [TAKES, HOLDS, GIVES, WORKS, THROWS].some((re) => re.test(d.verb));

/** A thing by its words, without its article. */
const bare = (what: string): string => what.replace(/^(?:an?|the|his|her|its|their|some)\s+/i, '');

/** What is larger than this is lifted by nobody (m). */
const LIFTED_M = 1.5;
/** What is farther off is not what somebody has in mind who lifts or holds it without going there (m). */
const AT_HAND_M = 6;
const PUTS = /^(?:put|drop|set|lay|place|hang|release)$/;
const BARE = /\b(?:ground|floor|grass|sand|snow|earth)$/i;
const GIVES = /^(?:give|hand|pass|offer|bring)$/;
/** How fast it flies, by the verb (m/s). */
const FLIES: Readonly<Record<string, number>> = { hurl: 11, fling: 9, pitch: 11, lob: 5, toss: 5.5, kick: 8 };
const FLIES_M_S = 7;
const FLIGHT_S = [0.4, 2] as const;
/** One's own body: no thing. */
const OWN = /^(?:hands?|arms?|fingers?|head|eyes?|fists?|palms?|shoulders?|face|chin|hair|nose|foot|feet)$/i;
/** How far a place is from the sides of a thing, seen from above (m). */
const farFrom = (t: PerformThing, q: Readonly<Vec3>): number =>
  Math.hypot(...[0, 1].map((i) => Math.max(t.min[i] - q[i], 0, q[i] - t.max[i])));
/** Holding somebody. */
const HUGS = /^(?:hug|embrace|hold|cuddle)$/;
/** The clips of standing, sitting or kneeling there. */
const IDLES = /(?:^|_)idle(?:_|$)/;
/** A movement played so much faster than the library has it looks as it should still. */
const EASY = 1.2;
/** So long a gesture is seen at least (s). */
const UNDERSTOOD_S = 1.8;
/** So long after it goes up they look at what they lift, before they look where it shines (s). */
const LOOKS_PAST_S = 0.5;
/** What a hand needs to come back with what it took, or without what it brought (s). */
const COMES_BACK_S = 0.7;
/** What a hand needs for something where somebody went for it (s). */
const HANDS_ON_S = 1.6;
/** What is done by doing nothing more: a walk has ended by then. */
const STILL = /^(?:be|stop|halt|pause|freeze|stay|remain|linger)$/;
/** Who does not get what is thrown to them. */
const MISSES = /\b(?:miss(?:es|ed)?|drops? it|too late|past (?:him|her|them))\b/i;

/** The clip that brings the hand down to a thing and up with it as far as the waist. */
const PICKS_UP = 'pick_up';
/** The clip of hands on a wheel. */
const STEERS = 'turn_wheel';
/** Work that goes on until they do or say something else. */
const WORK = /^(?:stir_pot|eat|type|read)$/;
/** How long what two do together lasts, and how long they hold it (s). */
const TOGETHER_S: Readonly<Record<Bodies, number>> = {
  hug: 4.2,
  handshake: 2.4,
  high_five: 1.4,
  shoulder: 2.6,
  arm_around: 2.8,
};
const HOLDS_S: Readonly<Record<Bodies, number>> = {
  hug: 1.6,
  handshake: 1.1,
  high_five: 0.1,
  shoulder: 1.4,
  arm_around: 1.6,
};
/** Who is this much smaller is hugged on the knees, which takes so much longer (s) (clips/act/together.ts). */
const KNEELS = 0.76;
const KNEEL_S = 2;
/** What a hand has to do with a door until one can go through it (s). */
const DOOR_S = 1.25;
/** So near the mark of a door hangs the door itself (m). */
const DOOR_NEAR_M = 1.3;
const TOUCH_M = 0.42;
/** Farther than this from a thing one goes to it before one takes it (m). */
const REACH_M = 0.75;
/** From one's hand into another's (m). */
const GIVES_M = 0.95;
const G = 9.81;

export class PerformHands extends PerformMoves {
  /** What flew somewhere, by its object: who has it then. */
  private readonly caught = new Map<string, string | null>();

  // ------------------------------------------------------------------------------------ gestures

  protected gesture(
    p: Player,
    d: ScriptDeed,
    t: ActTime,
    text: string,
    at = p.free,
    to?: HandsAt,
  ): string | null {
    const clip = this.o.clip(p.b.who, d.verb, `${d.particle} ${d.object} ${d.rest}`, p.stance);
    if (!clip)
      return d.mood || d.kind === 'STATE' || d.kind === 'WAIT' || STILL.test(d.verb)
        ? null
        : `no movement of the library is '${d.verb}'`;
    // doing nothing is what everybody does in between
    if (IDLES.test(clip.id)) return null;
    this.play(p, clip, Math.max(t.from, Math.min(at, t.to)), t.to, text, 1, to);
    return null;
  }

  /**
   * Plays a clip in the time there is: a little faster when that is short, held when it is long. `at`: what its hands
   * go to.
   */
  protected play(
    p: Player,
    clip: ActClip,
    from: number,
    by: number,
    text: string,
    strength = 1,
    at?: HandsAt,
  ): number {
    const to = WORK.test(clip.id) ? Math.max(by, this.needed(p.b.who, true) - this.frames(0.3)) : by;
    const upper = clip.from !== p.stance || p.stance !== 'stand' || (p.way !== null && p.way.to > from + 4);
    const own = this.frames(clip.seconds);
    const speed = clip.loops
      ? 1
      : Math.min(1.35, Math.max(1, own / Math.max(1, to - from + this.frames(0.6))));
    // an arm that only goes for something is back as soon as it has it
    const back = at?.back && clip.id.startsWith('pose:');
    const lasts = back ? this.frames((clip.reach ?? 0.5) + COMES_BACK_S) : own;
    const length = clip.loops ? Math.max(6, to - from) : Math.round(lasts / speed);
    if (speed > EASY) this.s.hurried += Math.round(lasts / EASY) - length;
    const hold = clip.holds && !back ? Math.max(0, to - from - length) : 0;
    const act: Act = {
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
      ...(at ? { at } : {}),
    };
    this.s.acts.push(act);
    // a gesture is understood soon; what the hands do to something is seen to its end
    const enough = clip.reach === null ? Math.min(length, this.frames(UNDERSTOOD_S)) : length;
    this.s.enough.set(act, from + (clip.loops ? 0 : enough));
    if (!upper) {
      p.free = Math.max(p.free, from + length + hold);
      p.stance = clip.to;
    }
    return speed;
  }

  /** Plays a clip whose hand arrives somewhere; the answer: the frame it does. */
  private reach(
    p: Player,
    clip: ActClip | null,
    from: number,
    to: number,
    text: string,
    at?: HandsAt,
  ): number {
    if (!clip) return from + this.frames(0.5);
    const speed = this.play(p, clip, from, to, text, 1, at);
    return from + Math.round(((clip.reach ?? 0.5) * this.s.fps) / speed);
  }

  /** Where hands go for a thing: to itself, or where it is a part of something, to its nearest side. */
  private handsAt(p: Player, t: PerformThing, back: boolean): HandsAt {
    const chest = p.at[2] + 0.68 * p.b.height;
    const near = (i: number, v: number) => Math.max(t.min[i], Math.min(t.max[i], v));
    const object = t.id ?? t.touch;
    return {
      what: t.label,
      ...(object ? { object } : { point: [near(0, p.at[0]), near(1, p.at[1]), near(2, chest)] }),
      ...(back ? { back } : {}),
      ...(!back && p.holds && p.holds.act.thing !== t.id ? { hand: 'left' as const } : {}),
    };
  }

  /** An arm that reaches out. */
  private readonly reaching = (p: Player): ActClip | null =>
    this.o.clip(p.b.who, 'reach', 'for it', p.stance);

  // ------------------------------------------------------------------------------------ somebody

  protected touches(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime): string | null {
    const other = this.s.players.get(d.partner!);
    if (!other?.here) return `${d.partner} is not there`;
    // once they are where they go
    const meets = other.way && other.way.to > t.from ? Math.min(other.free, t.to + this.frames(3)) : 0;
    const why = this.stepsTo(
      p,
      other,
      this.touching(p, other),
      0.25,
      { from: Math.max(t.from, meets), to: t.to },
      b.text,
    );
    if (why) return why;
    // down to who sits on the ground or kneels
    if (HUGS.test(d.verb) && p.stance === 'stand' && /^(?:ground|kneel|crouch)$/.test(other.stance))
      this.settle(p, 'kneel', null, { from: Math.max(t.from, meets), to: t.to }, b.text);
    const from = Math.max(t.from, meets, p.free);
    this.gaze.look(p, { type: 'WHO', who: other.b.who }, from - 4, b.text);
    if (other.stance === 'stand' && other.free <= from) {
      const off = Math.abs(wrap(yawTo(other.at, p.at) - other.yaw));
      if (HUGS.test(d.verb) || off > TURNS_FROM)
        this.turn(other, yawTo(other.at, p.at), Math.max(t.from, from - this.frames(0.5)), b.text);
    }
    this.gaze.look(other, { type: 'WHO', who: p.b.who }, from, b.text);
    const done = this.gesture(p, d, { from, to: Math.max(t.to, from + 1) }, b.text, from, {
      what: other.b.who,
      who: other.b.who,
    });
    // both arms round each other
    if (HUGS.test(d.verb) && other.stance === 'stand')
      this.gesture(other, d, { from: from + 4, to: t.to }, b.text, from + 4);
    return done;
  }

  /** The time of a deed when one has to go there first. */
  private forHands(t: ActTime): ActTime {
    return { ...t, rest: this.frames(HANDS_ON_S) };
  }

  /**
   * Goes up to somebody until they are `reach` apart, when they are farther than `more` from that; to somebody who
   * sits or lies the other one comes.
   */
  private stepsTo(
    p: Player,
    other: Player,
    reach: number,
    more: number,
    t: ActTime,
    text: string,
  ): string | null {
    if (flat(p.at, other.at) <= reach + more) return null;
    if (p.stance !== 'stand') {
      if (other.stance !== 'stand') return null;
      const why = this.stepsTo(other, p, reach, more, t, text);
      p.free = Math.max(p.free, other.free);
      return why;
    }
    const goal = this.goals.closeTo(p, other, reach);
    return goal && this.walk(p, goal, this.forHands(t), 1.1 * Math.sqrt(p.b.height / 1.7), text, 'walk');
  }

  /** As near as one is to somebody one touches (m). */
  protected touching(p: Player, other: Player): number {
    return TOUCH_M + p.b.radius + other.b.radius - 0.3 + (other.stance === 'stand' ? 0 : 0.08);
  }

  /** What two do together by the words of a deed, with the hands of both; null for anything else. */
  protected togetherIn(d: ScriptDeed): Bodies | null {
    const words = `${d.object} ${d.rest}`;
    if (HUGS.test(d.verb) && d.verb !== 'hold') return 'hug';
    if (d.verb === 'shake' && /\bhands?\b/i.test(words)) return 'handshake';
    if (
      /^high-?five$/.test(d.verb) ||
      (/^(?:give|slap|do)$/.test(d.verb) && /\bhigh[- ]fives?\b/i.test(words))
    )
      return 'high_five';
    if (!d.partner || !/^(?:put|lay|place|wrap|throw|sling|rest|set)$/.test(d.verb)) return null;
    if (/\barms?\b/i.test(d.object) && /\b(?:around|round|over|about)\b/i.test(d.rest)) return 'arm_around';
    return /\bhands?\b/i.test(d.object) && /\bshoulders?\b/i.test(d.rest) ? 'shoulder' : null;
  }

  /** Has two do something with each other, on their feet: whoever begins it goes there. */
  protected together(
    p: Player,
    what: Bodies,
    d: ScriptDeed,
    b: ScriptBeat,
    t: ActTime,
    lead: Player | null,
  ): string | null {
    // 'Pip and Moss shake hands': the first of them has done it for both
    if (lead) return null;
    const name = d.partner ?? b.with[0] ?? this.s.partnerOf(p)?.b.who;
    const other = name ? this.s.players.get(name) : undefined;
    if (!other?.here || other === p) return name ? `${name} is not there` : 'there is nobody to do it with';
    if (![p, other].every((x) => x.b.person && x.stance === 'stand'))
      return d.partner ? this.touches(p, d, b, t) : this.gesture(p, d, t, b.text);
    // once they are where they go
    const meets = other.way && other.way.to > t.from ? Math.min(other.free, t.to + this.frames(3)) : 0;
    const begin = Math.max(t.from, meets);
    const place = this.o.meet?.(p.b.who, other.b.who, what, p.at, { at: other.at, yaw: other.yaw });
    if (place) {
      const goal: Goal = { places: [place.at], yaw: () => place.yaw, what: other.b.who, exact: true };
      const pace = 1.1 * Math.sqrt(p.b.height / 1.7);
      // no room to stand before them: as near as they get
      const why = this.walk(p, goal, this.forHands({ from: begin, to: t.to }), pace, b.text, 'walk');
      if (why) return d.partner ? this.touches(p, d, b, t) : why;
      if (other.free <= p.free)
        this.turn(other, place.turn, Math.max(begin, other.free, p.free - this.frames(0.5)), b.text);
    }
    const from = Math.max(begin, p.free, Math.min(other.free, begin + this.frames(3)));
    const low = Math.min(p.b.height, other.b.height) < KNEELS * Math.max(p.b.height, other.b.height);
    const to = from + this.frames(TOGETHER_S[what] + (what === 'hug' && low ? KNEEL_S : 0));
    for (const [x, y] of [
      [p, other],
      [other, p],
    ]) {
      this.gaze.look(x, { type: 'WHO', who: y.b.who }, from - 4, b.text);
      // cheek to cheek nobody looks at the other
      if (what === 'hug') this.gaze.end(x, from + this.frames(0.6));
      x.yaw = place ? (x === p ? place.yaw : place.turn) : yawTo(x.at, y.at);
      x.free = to;
      x.way = null;
      x.seat = null;
    }
    this.s.acts.push({
      type: 'TOGETHER',
      who: p.b.who,
      with: other.b.who,
      from,
      to,
      text: b.text,
      what,
      seconds: HOLDS_S[what],
    });
    if (what === 'hug' && !this.stepsApart(p, other, to, b.text)) this.stepsApart(other, p, to, b.text);
    return null;
  }

  /** After a hug one goes back as far as one talks, eyes on the other; false without room for it. */
  private stepsApart(p: Player, other: Player, from: number, text: string): boolean {
    const away = yawTo(other.at, p.at);
    const d = Math.max(0.75, 0.27 * (p.b.height + other.b.height));
    for (const r of [d, 0.8 * d, 0.65 * d])
      for (const off of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2]) {
        const [x, y] = [other.at[0] + r * Math.sin(away + off), other.at[1] - r * Math.cos(away + off)];
        const at = this.s.roomAt(p, x, y, p.at[2], p.yaw);
        if (!at) continue;
        const goal = { places: [at], yaw: () => null, what: other.b.who, backwards: true };
        if (this.walk(p, goal, { from, to: from + this.frames(1) }, 0.7, text, 'step')) continue;
        this.gaze.look(p, { type: 'WHO', who: other.b.who }, from, text);
        this.gaze.look(other, { type: 'WHO', who: p.b.who }, from + 4, text);
        return true;
      }
    return false;
  }

  // --------------------------------------------------------------------------------------- doors

  /** Whether a door stands open by now; one that is first closed in a scene does from its beginning. */
  private readonly doors = new Map<string, 'open' | 'closed'>();

  /** Opens or closes a door by hand; whoever then comes in by it stands behind it. */
  protected atDoor(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: ActTime,
    does: 'open' | 'closed',
    lead: Player | null,
  ): string | null {
    if (lead) return null;
    const [thing] = this.s.things(d.object, p.at);
    if (!thing) return `there is no '${headNoun(d.object)}' in the set`;
    const next = b.deeds[b.deeds.indexOf(d) + 1];
    const passage = next ? this.presence.passage(p.b.who, next) : null;
    const done = this.worksAt(p, thing, does, passage === 'IN', t, b.text);
    if (typeof done === 'string') return done;
    if (done && (passage || next?.kind === 'EXIT')) p.throughDoor = done.through;
    return null;
  }

  /** Opens the door somebody comes in or goes out by, when it hangs there and is shut; the frame they can go at. */
  protected throughTheDoor(p: Player, passage: 'IN' | 'OUT', t: ActTime, text: string): number | null {
    const mark = this.goals.doorMark();
    const [thing] = mark ? this.s.things('door', mark.at) : [];
    if (!mark || !thing || flat(middle(thing), mark.at) > DOOR_NEAR_M) return null;
    // whoever comes in by another way does not come by the door
    if (passage === 'IN' && flat(p.at, mark.at) > 2 * DOOR_NEAR_M) return null;
    if (this.doorIs(thing.touch) === 'open') return null;
    const done = this.worksAt(p, thing, 'open', passage === 'IN', t, text);
    if (!done || typeof done === 'string') return null;
    p.throughDoor = done.through;
    return p.free;
  }

  private doorIs = (id: string | undefined): 'open' | 'closed' | undefined => this.doors.get(id ?? '');

  /** The answer: the place behind the door, null when it is so already, or why not. */
  private worksAt(
    p: Player,
    thing: PerformThing,
    does: 'open' | 'closed',
    behind: boolean,
    t: ActTime,
    text: string,
  ): { through: Vec3 } | string | null {
    const id = thing.touch;
    const { door, room } = this.o;
    const stood = id && !this.doors.has(id) && does === 'closed';
    const was = this.doorIs(id) ?? (does === 'closed' ? 'open' : 'closed');
    if (was === does) return null;
    // a room's door opens into it
    const swing = behind || !this.goals.indoors ? 'push' : 'pull';
    const from = behind && id ? door?.(id, p.b.who, p.at, { to: does, swing: 'pull', was })?.through : p.at;
    const place = id && from ? door?.(id, p.b.who, from, { to: does, swing, was }) : null;
    if (!id || !place)
      return `${thing.label} does not turn on a hinge: hang a door_leaf or a room_door_leaf there (set.prop)`;
    let at = t.from;
    if (behind) this.put(p, at, place.at, place.yaw, text);
    else {
      if (was === 'open') room.open?.(id, true);
      const goal = { places: [place.at], yaw: () => place.yaw, what: thing.label, exact: true };
      const why = this.walk(p, goal, this.forHands(t), 1.2 * Math.sqrt(p.b.height / 1.7), text, 'walk');
      if (why) return why;
    }
    at = Math.max(at, p.free);
    this.gaze.look(p, this.gaze.thingAt(thing, middle(thing), thing.label), at - 3, text, {
      until: at + this.frames(DOOR_S),
    });
    this.s.acts.push({
      type: 'DOOR',
      who: p.b.who,
      from: at,
      to: at + this.frames(DOOR_S),
      text,
      door: id,
      what: thing.label,
      does,
      swing,
      shut: place.shut,
      open: place.open,
      stood_open: !!stood,
    });
    p.free = at + this.frames(DOOR_S);
    this.doors.set(id, does);
    room.open?.(id, does === 'open');
    return { through: place.through };
  }

  // -------------------------------------------------------------------------------------- things

  protected handles(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime): string | null {
    const { verb } = d;
    const what = d.object || (/\bit\b/i.test(d.rest) || !d.rest ? this.itOf(p, d, b) : '');
    const word = what ? headNoun(what) : '';
    if (OWN.test(word)) return this.gesture(p, d, t, b.text);
    const own = !!p.holds && (!word || isCalled(p.holds.act.what, word) > 0);
    const thing = word && !own ? this.s.things(what, p.at)[0] : undefined;
    // caught already as it was thrown
    const has = thing?.id ?? (own ? p.holds?.act.thing : undefined);
    if (has && TAKES.test(verb) && this.caught.get(has) === p.b.who) return null;
    if (THROWS.test(verb) && (own || thing?.small)) return this.throws(p, d, b, t, what, thing ?? null);
    const to = d.partner ?? d.ways.find((w) => w.who && w.how === 'to')?.who;
    if (GIVES.test(verb) && to && (own || thing?.small)) return this.gives(p, to, b, t, what, d);
    // the lamp that hangs from the ceiling is not the one she gives him
    if (thing && ((GIVES.test(verb) && to) || this.outOfReach(p, thing, verb))) {
      this.takes(p, d, b, t, what, null);
      return `there is no '${bare(what)}' that goes into a hand (${thing.label} does not): make one, called so`;
    }
    if (PUTS.test(verb) && (own || thing?.small)) return this.puts(p, d, b, t, what);
    // what one reads or carries is in the hand when the script first tells of it
    if (HOLDS.test(verb) && !own && thing && this.inHand(p, thing, word, b.text))
      return this.shows(p, d, b, t, thing);
    return this.takes(p, d, b, t, what, own ? null : (thing ?? null));
  }

  /** 'reaches for the lantern', 'lays a hand on the bench': goes there, and the hand to it; undefined when it is not that. */
  protected handTo(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime): string | null | undefined {
    if (d.partner || d.ways.some((w) => w.who)) return undefined;
    const to = /^(?:reach|stretch)$/.test(d.verb)
      ? /\b(?:for|towards?|to)\s+(.+)$/i
      : /^(?:put|set|lay|place)$/.test(d.verb) && /\bhands?\b/i.test(d.object)
        ? /\b(?:on|onto|to|against)\s+(.+)$/i
        : null;
    const what = to?.exec(d.rest)?.[1];
    if (!what || OWN.test(headNoun(what))) return undefined;
    const [thing] = this.s.things(what, p.at);
    if (!thing || (p.holds && p.holds.act.thing === thing.id)) return undefined;
    // who sits gets up for what is out of reach
    const at =
      p.stance !== 'stand' && farFrom(thing, p.at) > REACH_M && this.goals.atThing(p, thing, 'to', true);
    const why = at && this.walk(p, at, this.forHands(t), 1.2 * Math.sqrt(p.b.height / 1.7), b.text, 'walk');
    if (why) return why;
    return this.takes(p, d, b, t, what, thing);
  }

  /** Whether a thing that is lifted or carried cannot be the one that is meant: too large, too high, too far away. */
  private outOfReach(p: Player, t: PerformThing, verb: string): boolean {
    // (what is small is brought to the hand from wherever it was put)
    if (t.small || (!LIFTS.test(verb) && !CARRIES.test(verb))) return false;
    if (flat(middle(t), p.at) > AT_HAND_M) return true;
    if (!LIFTS.test(verb)) return false;
    const size = Math.max(...[0, 1, 2].map((i) => t.max[i] - t.min[i]));
    return size > LIFTED_M || t.min[2] - p.at[2] > p.b.height;
  }

  /** Has somebody hold what a sentence says they have in their hands meanwhile; the answer: why they do not. */
  protected holdsIt(p: Player, text: string): string | null {
    const sure = inTheirHands(text);
    const what = sure || goesWith(text);
    const word = headNoun(what);
    if (!what || OWN.test(word) || (p.holds && isCalled(p.holds.act.what, word) > 0)) return null;
    const [thing] = this.s.things(what, p.at).filter((x) => x.small);
    if (!thing?.id && !sure) return null;
    if (!thing?.id) return `there is no '${bare(what)}' that goes into a hand: make one, called so`;
    this.inHand(p, thing, word, text);
    return null;
  }

  /** What 'it' is: what one has in the hand to give or to put down, what the sentence named last, or the one before. */
  private itOf(p: Player, d: ScriptDeed, b: ScriptBeat): string {
    // 'goes to the window and lifts it': the lamp in the hand, not the window
    if (p.holds && /^(?:lift|raise|hold)$/.test(d.verb)) return '';
    if (p.holds && !TAKES.test(d.verb)) return b.about;
    for (const x of b.deeds.slice(0, b.deeds.indexOf(d)).reverse()) {
      const named = x.object || x.ways.find((w) => w.where && !w.who && !/^its?\b/i.test(w.where))?.where;
      if (named) return named;
    }
    return b.about;
  }

  /** Has somebody hold a small thing from when the scene has them, unless the script told of it before. */
  private inHand(p: Player, thing: PerformThing, word: string, text: string): boolean {
    if (!thing.id || !thing.small || p.holds || this.s.holderOf(word) || this.s.moved.has(thing.id))
      return false;
    const { beats } = this.o.scene;
    const at = beats.findIndex((b) => b.text === text);
    const told = new RegExp(`\\b${word.replace(/[^\p{L}\d ]/gu, '.')}`, 'iu');
    if (beats.slice(0, Math.max(0, at)).some((b) => told.test(b.text))) return false;
    this.hold(p, thing, p.b.frame ?? this.o.times.start, text);
    return true;
  }

  private hold(p: Player, thing: PerformThing, from: number, text: string): void {
    const act: Extract<Act, { type: 'HOLD' }> = {
      type: 'HOLD',
      who: p.b.who,
      from,
      to: this.o.times.end,
      text,
      thing: thing.id!,
      what: thing.label,
      let_go: null,
    };
    this.s.acts.push(act);
    p.holds = { act };
  }

  /** Lets go of what somebody holds. */
  private letGo(p: Player, frame: number): Extract<Act, { type: 'HOLD' }> {
    const { act } = p.holds!;
    act.let_go = frame;
    act.to = frame;
    p.holds = null;
    return act;
  }

  /** Looks at a thing. */
  private seesThing(p: Player, thing: PerformThing, from: number, text: string): void {
    const target = this.gaze.thingAt(thing, middle(thing), thing.label);
    this.gaze.sees(target);
    this.look(p, target, from, text);
  }

  /** Does something with a thing that is in the hand. */
  private shows(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime, thing: PerformThing): string | null {
    const from = Math.max(t.from, p.free);
    if (d.verb !== 'carry') this.seesThing(p, thing, from - 3, b.text);
    // who only has it carries it before them
    if (CARRIES.test(d.verb) && !HIGH.test(d.rest) && !/\bout\b/i.test(d.rest)) return null;
    const clip = this.clipWith(p, d, thing.label);
    if (clip) this.play(p, clip, from, t.to, b.text);
    return null;
  }

  /** The movement for a deed with what is in the hand: 'lifts it' is read as what 'it' is. */
  private clipWith(p: Player, d: ScriptDeed, held: string): ActClip | null {
    return this.o.clip(p.b.who, d.verb, `${d.particle} ${d.object || held} ${d.rest}`, p.stance);
  }

  /** Whether something lies so low that one bends down for it. */
  private isLow(p: Player, z: number): boolean {
    return p.stance === 'stand' && isLow(p.b, p.at[2], z);
  }

  /** Goes to a thing, looks at it, does something with the hand there; keeps what is small. */
  private takes(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: ActTime,
    what: string,
    thing: PerformThing | null,
  ): string | null {
    const word = what ? headNoun(what) : '';
    const holder = thing && word ? this.s.holderOf(word) : null;
    if (holder && holder !== p) {
      const why = this.stepsTo(p, holder, GIVES_M, 0.2, t, b.text);
      if (why) return why;
    } else if (thing && p.stance === 'stand') {
      const c = middle(thing);
      const far =
        this.isLow(p, c[2]) && thing.small ? this.goals.reachDown(p, thing) + 0.2 : REACH_M + p.b.radius;
      if (flat(c, p.at) > far) {
        const at = this.goals.atThing(p, thing, 'to', true);
        const why =
          at && this.walk(p, at, this.forHands(t), 1.2 * Math.sqrt(p.b.height / 1.7), b.text, 'walk');
        if (why) return why;
      } else if (Math.abs(wrap(yawTo(p.at, c) - p.yaw)) > TURNS_FROM)
        this.turn(p, yawTo(p.at, c), Math.max(t.from, p.free), b.text);
    }
    const from = Math.max(t.from, p.free);
    const keeps = !!thing?.id && thing.small && TAKES.test(d.verb);
    const high = keeps && (!!holder || !this.isLow(p, middle(thing)[2]));
    const own = !!p.holds && !thing && (!word || isCalled(p.holds.act.what, word) > 0);
    const does = this.clipWith(p, d, own ? p.holds!.act.what : '');
    // whoever steers looks where they go
    if (does?.id === STEERS) this.gaze.past(p, from, b.text);
    else if (thing) this.seesThing(p, thing, from - 3, b.text);
    else if (d.partner) this.look(p, { type: 'WHO', who: d.partner }, from - 3, b.text);
    // 'lifts the lamp' off the shelf: the hand goes to it, and then up with it
    const up = (LIFTS.test(d.verb) || HIGH.test(d.rest)) && does?.id !== PICKS_UP ? does : null;
    const lifts = keeps ? up : null;
    const clip =
      (high ? this.reaching(p) : null) ?? (lifts ? this.o.clip(p.b.who, 'pick', 'up', p.stance) : does);
    const arrives = this.reach(
      p,
      clip,
      from,
      t.to,
      b.text,
      thing ? this.handsAt(p, thing, keeps) : undefined,
    );
    if (keeps) {
      if (holder && holder !== p) this.letGo(holder, arrives);
      if (p.holds) this.letGo(p, arrives - 1);
      this.hold(p, thing, arrives, b.text);
    }
    if (lifts) {
      const then = Math.max(p.free, arrives + 1);
      this.play(p, lifts, then, t.to, b.text);
      this.stays(p, lifts, then, b.text);
    } else if (own && up) this.stays(p, up, from, b.text);
    // (with empty hands, when nobody made what they take)
    const lacks = !!what && !thing && !own;
    if (clip && !(lacks && isPutInHand(d))) return null;
    return lacks ? `there is no '${bare(what)}'` : `no movement of the library is '${d.verb}'`;
  }

  /** What a clip has brought up stays there (`staysUp`), and they look past it. */
  private stays(p: Player, clip: ActClip, from: number, text: string): void {
    const act = this.s.acts.findLast((a): a is ClipAct => a.type === 'CLIP' && a.who === p.b.who);
    if (act?.clip === clip.id && clip.holds) p.raised = act;
    this.gaze.past(p, from + this.frames(LOOKS_PAST_S), text);
  }

  /**
   * What somebody holds up is there until what comes next is over (`to`), or until their hands or their body do something
   * else. Asked after each part of the scene, from `since` on.
   */
  protected staysUp(since: number, to: number): void {
    for (const p of this.s.players.values()) {
      const act = p.raised;
      if (!act || act.from >= since) continue;
      p.raised = null;
      const other = this.s.acts.filter(
        (a) =>
          a !== act &&
          a.who === act.who &&
          a.from > act.from &&
          (a.type === 'CLIP' || a.type === 'STANCE' || (a.type === 'WALK' && !act.upper)),
      );
      const until = Math.min(to, ...other.map((a) => a.from));
      if (until <= act.to) continue;
      act.hold += until - act.to;
      act.to = until;
    }
  }

  /** What somebody has in the hand by the words for it, taken first when it lies somewhere. */
  private inHands(p: Player, what: string, b: ScriptBeat, t: ActTime): string | null {
    const word = what && headNoun(what);
    if (p.holds && (!word || isCalled(p.holds.act.what, word) > 0)) return null;
    const [thing] = this.s.things(what, p.at);
    if (!thing) return `there is no '${word}'`;
    if (this.inHand(p, thing, word, b.text)) return null;
    const take: ScriptDeed = {
      verb: 'pick',
      kind: 'HANDLE',
      rest: '',
      object: word,
      partner: null,
      particle: 'up',
      ways: [],
      mood: null,
    };
    const why = this.takes(p, take, b, t, word, thing);
    return why ?? (p.holds ? null : `'${thing.label}' cannot be taken into a hand`);
  }

  /** Puts something down where the script says, else on the ground. */
  private puts(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime, what: string): string | null {
    const why = this.inHands(p, what, b, t);
    if (why) return why;
    // 'on the ground' is where they are, no place to go to
    const on = d.ways.find((w) => w.where && /^(?:on|in|to|by|under)$/.test(w.how) && !BARE.test(w.where));
    const [place] = on ? this.s.things(on.where, p.at) : [];
    const to = on ? this.goals.goalOf(p, { ...d, object: '', partner: null }, b, null) : null;
    // a bench to put something on is no seat to take, and of two benches the one that is named is meant: they go
    // before that, unless it is at hand already
    let goal = to?.seat ? null : to;
    if (place && !goal?.places.some((q) => farFrom(place, q) < 2 * REACH_M))
      goal = farFrom(place, p.at) < REACH_M ? null : this.goals.atThing(p, place, 'to');
    if (goal && goal.places.length && Math.min(...goal.places.map((q) => flat(q, p.at))) > 0.6) {
      const stuck = this.walk(p, goal, this.forHands(t), 1.2 * Math.sqrt(p.b.height / 1.7), b.text, 'walk');
      if (stuck) return stuck;
    }
    const onto = on && place && !/^(?:by|under)$/.test(on.how) ? place : null;
    // with one's face to where it goes
    if (onto && p.stance === 'stand') {
      const yaw = yawTo(p.at, this.restingPlace(p, onto));
      if (Math.abs(wrap(yaw - p.yaw)) > TURNS_FROM) this.turn(p, yaw, Math.max(t.from, p.free), b.text);
    }
    const from = Math.max(t.from, p.free);
    const { act } = p.holds!;
    const [thing] = this.o.things(act.what, p.at).filter((x) => x.id === act.thing);
    const half = thing ? (thing.max[2] - thing.min[2]) / 2 : 0.1;
    // what hangs from its handle stands under the hand
    const over = thing && hasHandle(thing.label) ? 2 * half : half;
    const at = this.restingPlace(p, onto);
    const falls = d.verb === 'drop';
    const clip = falls
      ? null
      : this.isLow(p, at[2])
        ? this.o.clip(p.b.who, 'put', 'it down', p.stance)
        : this.reaching(p);
    if (!falls) this.look(p, { type: 'POINT', at, what: act.what }, from - 2, b.text, { until: t.to });
    const goes: HandsAt = {
      what: onto?.label ?? 'the ground',
      point: [at[0], at[1], at[2] + over],
      back: true,
    };
    const lets = falls ? from + 4 : this.reach(p, clip, from, t.to, b.text, goes);
    this.letGo(p, lets);
    const seconds = falls ? Math.sqrt((2 * Math.max(0.1, p.at[2] + 0.5 * p.b.height - at[2])) / G) : 0.2;
    this.fly(p, act, lets, seconds, [at[0], at[1], at[2] + half], falls, b.text);
    return null;
  }

  /** The top of a thing next to somebody, else the ground before them. */
  private restingPlace(p: Player, on: PerformThing | null): Vec3 {
    const { room } = this.o;
    if (on) {
      const x = Math.max(on.min[0] + 0.12, Math.min(on.max[0] - 0.12, p.at[0] + 0.55 * Math.sin(p.yaw)));
      const y = Math.max(on.min[1] + 0.12, Math.min(on.max[1] - 0.12, p.at[1] - 0.55 * Math.cos(p.yaw)));
      const c = middle(on);
      for (const [u, v] of [
        [x, y],
        [(x + c[0]) / 2, (y + c[1]) / 2],
        [c[0], c[1]],
      ]) {
        const z = room.stand(u, v, [u, v, on.max[2]], 0.35);
        if (z !== null && z > on.floor + 0.1) return [u, v, z];
      }
      return [c[0], c[1], on.max[2]];
    }
    const floor = p.floor ?? p.at[2];
    for (const far of [0.45, 0.35, 0.6]) {
      const [x, y] = [p.at[0] + far * Math.sin(p.yaw), p.at[1] - far * Math.cos(p.yaw)];
      const z = room.stand(x, y, [x, y, floor], 0.4);
      if (z !== null) return [x, y, z];
    }
    return [p.at[0], p.at[1], floor];
  }

  /** From hand to hand. */
  private gives(
    p: Player,
    to: string,
    b: ScriptBeat,
    t: ActTime,
    what: string,
    d: ScriptDeed,
  ): string | null {
    const other = this.s.players.get(to);
    if (!other?.here) return `${to} is not there`;
    const why = this.inHands(p, what, b, t) ?? this.stepsTo(p, other, GIVES_M, 0.25, t, b.text);
    if (why) return why;
    const from = Math.max(t.from, p.free);
    this.look(p, { type: 'WHO', who: to }, from - 3, b.text);
    this.look(other, { type: 'WHO', who: p.b.who }, from, b.text);
    // who sits does not turn to them: the hand goes there
    const sits = p.stance !== 'stand';
    const clip = sits
      ? this.reaching(p)
      : this.o.clip(p.b.who, d.verb, `${d.particle} ${d.object} ${d.rest}`, p.stance);
    const until = Math.max(t.to, from + this.frames(1.4));
    const meet = sits ? this.between(p, other) : undefined;
    const offered = this.reach(p, clip, from, until, b.text, meet && { ...meet, what: to });
    if (d.verb === 'offer' || other.holds) return null;
    const taken = this.reach(other, this.reaching(other), offered - 2, offered + this.frames(1.2), b.text, {
      what: p.holds!.act.what,
      ...(meet ? { point: meet.point } : { object: p.holds!.act.thing }),
      back: true,
    });
    if (sits) {
      // held out until it is taken, and as long again as the arm needs to come back
      const held = this.s.acts.findLast((a): a is ClipAct => a.type === 'CLIP' && a.who === p.b.who);
      if (held?.from === from) held.to = Math.max(held.to, taken + this.frames(0.8));
    }
    const act = this.letGo(p, taken);
    this.hold(other, { ...this.asThing(act), id: act.thing }, taken + this.frames(0.25), b.text);
    return null;
  }

  /** Where two hands meet: who sits holds a thing out to the one who stands beside them. */
  private between(p: Player, other: Player): { point: Vec3 } {
    const far = flat(p.at, other.at) || 1;
    const k = Math.min(0.55, 0.6 * far) / far;
    const floor = p.floor ?? p.at[2];
    return {
      point: [
        p.at[0] + k * (other.at[0] - p.at[0]),
        p.at[1] + k * (other.at[1] - p.at[1]),
        floor + Math.min(0.56 * p.b.height, 0.66 * other.b.height),
      ],
    };
  }

  private asThing(act: Extract<Act, { type: 'HOLD' }>): PerformThing {
    const at: Vec3 = [0, 0, 0];
    return { label: act.what, min: at, max: at, floor: 0, id: act.thing, small: true };
  }

  /** Throws or kicks something: to somebody who catches it, to a thing, or away. */
  private throws(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    t: ActTime,
    what: string,
    thing: PerformThing | null,
  ): string | null {
    const kicks = d.verb === 'kick';
    const to = d.partner ?? d.ways.find((w) => w.who && /^(?:to|over|at)$/.test(w.how))?.who ?? null;
    const other = to ? this.s.players.get(to) : undefined;
    if (to && !other?.here) return `${to} is not there`;
    const where = d.ways.find((w) => w.where && !/^(?:from|off|with|away|back)$/.test(w.how));
    const [aim] = where ? this.s.things(where.where, p.at) : [];
    if (kicks) {
      if (!thing) return this.gesture(p, d, t, b.text);
    } else {
      const why = this.inHands(p, what, b, t);
      if (why) return why;
    }
    /** Where it comes down when nobody catches it. */
    const target = this.landing(p, d, other ?? null, aim ?? null);
    if (kicks) {
      const c = middle(thing!);
      const a = yawTo(c, target);
      const far = 0.3 + p.b.radius;
      const z = this.o.room.stand(c[0] - far * Math.sin(a), c[1] + far * Math.cos(a), [
        c[0],
        c[1],
        thing!.floor,
      ]);
      if (z === null) return `there is no room to kick ${thing!.label}`;
      const place: Vec3 = [c[0] - far * Math.sin(a), c[1] + far * Math.cos(a), z];
      const why = this.walk(
        p,
        { places: [place], yaw: () => a, what: '' },
        this.forHands(t),
        1.25,
        b.text,
        'walk',
      );
      if (why) return why;
    } else if (p.stance === 'stand') this.turn(p, yawTo(p.at, target), Math.max(t.from, p.free), b.text);
    const from = Math.max(t.from, p.free);
    if (other) this.look(p, { type: 'WHO', who: other.b.who }, from - 3, b.text);
    const clip = this.o.clip(p.b.who, d.verb, `${d.particle} ${d.object} ${d.rest}`, p.stance);
    const lets = this.reach(p, clip, from, Math.max(t.to, from + 1), b.text);
    const act = kicks ? { thing: thing!.id!, what: thing!.label } : this.letGo(p, lets);
    const seconds = Math.max(
      FLIGHT_S[0],
      Math.min(FLIGHT_S[1], flat(p.at, target) / (FLIES[d.verb] ?? FLIES_M_S)),
    );
    const lands = lets + this.frames(seconds);
    if (other && !kicks && this.catches(other, p, lands, b)) {
      const hands: Vec3 = [
        other.at[0] + 0.32 * Math.sin(other.yaw),
        other.at[1] - 0.32 * Math.cos(other.yaw),
        (other.floor ?? other.at[2]) + this.s.eyes(other) * 0.74,
      ];
      this.fly(p, act, lets, seconds, hands, true, b.text);
      this.hold(other, { ...this.asThing(this.lastHold(act)), id: act.thing }, lands, b.text);
      this.caught.set(act.thing, other.b.who);
      return null;
    }
    this.fly(p, act, lets, seconds, target, true, b.text);
    this.caught.set(act.thing, null);
    // eyes go after it
    for (const x of [p, ...(other ? [other] : [])])
      this.gaze.look(x, { type: 'OBJECT', id: act.thing, at: target, what: act.what }, lets + 3, b.text);
    return null;
  }

  private lastHold(act: { thing: string; what: string }): Extract<Act, { type: 'HOLD' }> {
    return { type: 'HOLD', who: '', from: 0, to: 0, text: '', let_go: null, ...act };
  }

  /** Where something thrown comes down: before whom it is thrown to, at a thing, else some way off on the ground. */
  private landing(p: Player, d: ScriptDeed, other: Player | null, aim: PerformThing | null): Vec3 {
    const { room } = this.o;
    const ground = (x: number, y: number, z: number): Vec3 => [
      x,
      y,
      (room.stand(x, y, [x, y, z], 1.5) ?? z) + 0.1,
    ];
    if (other) {
      const a = yawTo(other.at, p.at);
      const floor = other.floor ?? other.at[2];
      return ground(other.at[0] + 0.5 * Math.sin(a), other.at[1] - 0.5 * Math.cos(a), floor);
    }
    if (aim) {
      const c = middle(aim);
      const over = d.ways.some((w) => /^(?:over|past|behind)$/.test(w.how));
      if (!over) return c;
      const a = yawTo(p.at, c);
      const far = flat(p.at, c) + 2;
      return ground(p.at[0] + far * Math.sin(a), p.at[1] - far * Math.cos(a), aim.floor);
    }
    const floor = p.floor ?? p.at[2];
    for (const far of [6, 4.5, 3, 2])
      for (const off of [0, 0.4, -0.4, 0.9, -0.9]) {
        const a = p.yaw + off;
        const [x, y] = [p.at[0] + far * Math.sin(a), p.at[1] - far * Math.cos(a)];
        const chest = floor + 0.7 * p.b.height;
        const z = room.stand(x, y, [x, y, floor], 1.5);
        if (z !== null && room.sees([p.at[0], p.at[1], chest], [x, y, z + 0.3])) return [x, y, z + 0.1];
      }
    return this.restingPlace(p, null);
  }

  /** Has somebody catch what flies to them, when they are free for it and the script does not say otherwise. */
  private catches(other: Player, by: Player, lands: number, b: ScriptBeat): boolean {
    const told = this.o.scene.parts
      .slice(this.part + 1, this.part + 3)
      .map((x) => (x.type === 'BEAT' ? x.beat.text : x.line.text));
    if (other.holds || other.stance === 'lie' || [b.text, ...told].some((x) => MISSES.test(x))) return false;
    const clip = this.o.clip(other.b.who, 'catch', 'it', other.stance);
    const before = this.frames(clip?.reach ?? 0.5);
    if (other.free > lands - this.frames(0.4)) return false;
    this.look(other, { type: 'WHO', who: by.b.who }, Math.max(other.free, lands - before - 6), b.text);
    const from = Math.max(other.free, lands - before);
    if (clip) this.play(other, clip, from, lands + this.frames(0.6), b.text);
    return true;
  }

  /** What nobody holds any more goes its way. */
  private fly(
    p: Player,
    act: { thing: string; what: string },
    from: number,
    seconds: number,
    at: Vec3,
    arc: boolean,
    text: string,
  ): void {
    const to = from + this.frames(seconds);
    this.s.moved.set(act.thing, at);
    this.s.acts.push({
      type: 'FLY',
      who: p.b.who,
      from,
      to,
      text,
      thing: act.thing,
      what: act.what,
      at,
      arc,
    });
  }

  /** Whether something flies or falls about then, that the script speaks of as if by itself. */
  protected flies(word: string, frame: number): boolean {
    return this.s.acts.some(
      (a) => a.type === 'FLY' && isCalled(a.what, word) > 0 && Math.abs(a.to - frame) < this.frames(4),
    );
  }
}
