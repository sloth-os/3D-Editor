import type { Vec3 } from '../math/types';
import type { ScriptBeat } from './beats';
import { moodOf, type ScriptDeed } from './deeds';
import type { StyleMix } from '../desk/characters/gait-styles';
import { bodyOfMood, mannerInWords, mannerOfDeed, stayingManner } from './manner';
import { deedShares, DOOR, getsUp, GOES, goesSomewhere, paceOf, worksDoor } from './going';
import { PerformHands } from './perform-hands';
import type { ActTime } from './perform-moves';
import {
  flat,
  middle,
  wrap,
  yawTo,
  type Act,
  type BodyStance,
  type Goal,
  type LateAct,
  type NotActed,
  type PerformInput,
  type PerformThing,
  type Player,
} from './perform-stage';
import { strokeInWords, strokeOf } from '../clips/speech';
import { speechActs, wordOf, type LineDirection, type SaidLine, type ToldAct } from './perform-speech';
import { obey, type Command } from './perform-told';
import type { ScriptLine } from './scenes';
import { shotAt, type ScriptTime } from './scene-times';
import { headNoun } from './script-words';

/*
 * What the people of a scene do and when, from the script's action and lines and the frames the shots give them:
 * who walks where, sits down, looks at whom, how a line shows in the face, what the hands do. Nothing is written
 * here (perform.ts does it); the plan knows nothing of keys, only of frames, places and names of clips.
 *
 * It is made of layers: where everybody is and what the pictures show (perform-stage.ts), where words lead
 * (perform-goals.ts), eyes (perform-gaze.ts), bodies (perform-moves.ts), hands (perform-hands.ts), and here what
 * each sentence and each line asks for.
 */

const STANCES: readonly [RegExp, BodyStance][] = [
  [/^(?:sit|perch|settle|seat)$/, 'sit'],
  [/^(?:kneel)$/, 'kneel'],
  [/^(?:crouch|squat)$/, 'crouch'],
  [/^(?:lie|sleep|doze|nap)$/, 'lie'],
  [/^(?:stand|rise|arise|get|wake|awake|awaken)$/, 'stand'],
];
/** Going down on a seat by other words: 'sinks into the chair'. */
/** What is everywhere about one: who walks through it goes some steps, to no place. */
const ALL_ROUND =
  /^(?:snow|snowdrifts?|rain|grass|sand|mud|mist|fog|smoke|dust|dark|darkness|night|wind|storm|leaves|flowers|puddles|moonlight|sunlight|sunshine|light|crowd|silence)$/i;
const DROPS = /^(?:sink|drop|fall|slump|flop|collapse|plop|climb|jump|crawl|slide)$/;
/** What eyes do. */
const LOOKS =
  /^(?:look|watch|stare|gaze|glance|peer|see|notice|spot|study|examine|inspect|face|follow|search|squint|gape|regard|observe|listen)$/;
/** What others look up for. */
const NOTICED: ReadonlySet<string> = new Set(['MOVE', 'ENTER', 'EXIT', 'HANDLE', 'TOUCH', 'POSE', 'IMPACT']);
/** What lasts as long as it is told, however soon the body is done with it. */
const HAS_ITS_TIME: ReadonlySet<string> = new Set(['FACE', 'LOOK', 'SPEAK', 'WAIT', 'STATE']);
/** What makes people start. */
const LOUD =
  /\b(?:bangs?|crash\w*|thunder(?!cloud)\w*|explo\w+|blasts?|slams?|shatters?|smash\w*|gunshots?|booms?)\b/i;
/** A step or two with the face to what one leaves, not a way there and back. */
const STEPS_BACK = /^(?:step|move|back|stagger|stumble|shrink|recoil|retreat|edge|shuffle)$/;
/** Ways that name where from, not where to. */
const FROM = /^(?:from|off|out|away)$/;
/** Going where something else goes. */
const FOLLOWS = /^(?:follow|chase|pursue|trail|shadow|hunt)$/;
/** What changes so much before or after its sentence does it with it (s). */
const EARLY_S = 1;
/** What goes no farther than this has not gone anywhere (m). */
const STIRS_M = 0.4;
/** What one goes to for a thing that lies there. */
const FETCHES = /^(?:pick|take|grab|lift|snatch|fetch|get)$/;

/** What takes a body, or a thing it threw, its time. */
const BUSY: ReadonlySet<Act['type']> = new Set(['WALK', 'TURN', 'STANCE', 'CLIP', 'FLY', 'DOOR', 'TOGETHER']);
/** A moment after what somebody did, before the picture goes on (s). */
const REST_S = 0.2;
/** So near where the words lead a seat, or a thing to take, is meant by them (m). */
const THERE_M = 2.6;
/** The longest anybody's deed waits for them to be done with the one before (s). */
const WAITS_S = 3;

export interface Performed {
  acts: Act[];
  not: NotActed[];
  late: LateAct[];
  /** By the place of a sentence among the scene's: the seconds its people need for it, where that is known. */
  needs: Map<number, number>;
  /** By the place of a sentence that has somebody go somewhere: the seconds after its beginning at which they are there. */
  arrives: Map<number, number>;
}

/** Plans the acts of a scene. */
export function planPerformance(o: PerformInput): Performed {
  return new Performance(o).plan();
}

class Performance extends PerformHands {
  /** The frame the last thing of the sentence before began at: what follows does not come before it. */
  private order = 0;
  private readonly needs = new Map<number, number>();
  private readonly arrives = new Map<number, number>();
  /** What is said, for the hands once all else is known. */
  private readonly said: SaidLine[] = [];
  /** What somebody was told, over what the script has them do. */
  private readonly commands: Command[] = [];
  /** What the action asks of the hands that no clip shows. */
  private readonly asked: ToldAct[] = [];
  /** The directions whose time has not come. */
  private readonly waits: ToldAct[] = [...(this.o.told ?? [])].sort((a, b) => a.from - b.from);

  plan(): Performed {
    const { scene, times } = this.o;
    for (const p of this.s.players.values()) if (p.here) this.gaze.begin(p, times.start);
    scene.parts.forEach((p, i) => {
      this.part = i;
      const t = p.type === 'BEAT' ? times.beats[scene.beats.indexOf(p.beat)] : times.lines[p.line.index];
      this.s.arrive(Math.max(t.from, t.to - 1));
      this.obeyUntil(t.from);
      if (p.type === 'BEAT') this.beat(p.beat, t);
      else this.line(p.line, t);
      this.staysUp(t.from, t.to);
    });
    this.obeyUntil(Infinity);
    // the picture may be cut while they still turn
    for (const p of this.s.players.values()) this.keepsSight(p, times.end + this.frames(0.4));
    const planned = this.s.acts.filter((a) => a.from <= times.end || a.type === 'CUT');
    const acts = obey(planned, this.commands);
    const speech = speechActs({
      acts,
      said: this.said,
      people: this.o.people,
      fps: this.s.fps,
      start: times.start,
      end: times.end,
      seed: this.o.seed ?? '',
      take: this.o.take ?? 1,
      table: (who, at, yaw, stance) => this.o.table?.(who, at, yaw, stance) ?? false,
      listens: (who, line) => this.o.direction?.(who, line) ?? {},
      told: [...this.asked, ...(this.o.told ?? [])],
    });
    acts.push(...speech.acts);
    acts.sort((a, b) => a.from - b.from);
    for (const n of speech.not) this.s.leave(n.text, n.frame, `${n.who}: ${n.why}`);
    return { acts, not: this.s.not, late: this.s.late, needs: this.needs, arrives: this.arrives };
  }

  /** What somebody was told for a time that has come by `frame`. */
  private obeyUntil(frame: number): void {
    while (this.waits.length && this.waits[0].from <= frame) {
      const t = this.waits.shift()!;
      const p = this.s.players.get(t.who);
      if (!p?.here) this.s.leave(t.text, t.from, `${t.who} is not there`);
      else {
        this.command(p, t, t.from, t.to, t.text);
        this.clipsOf(p, t, t.from, t.to, t.text, () => t.from);
      }
    }
  }

  /** Eyes, face and body as somebody was told. */
  private command(p: Player, d: LineDirection, from: number, to: number, text: string): void {
    const look = d.look ? this.gaze.toldTarget(p, d.look) : undefined;
    if (d.look && !look) this.s.leave(text, from, `${p.b.who}: there is no '${d.look}' to look at`);
    if (look && Math.abs(this.gaze.beside(p, look) ?? 0) > 1.9 && p.stance !== 'stand')
      this.s.leave(text, from, `${p.b.who}: '${d.look}' is behind them, and they cannot turn there`);
    if (d.face) p.mood = d.face.expression;
    this.commands.push({
      who: p.b.who,
      from,
      to,
      text,
      ...(look && { look }),
      ...(d.face && p.b.face && { face: d.face }),
      ...(d.posture && p.b.person && { posture: d.posture }),
      ...(d.hands === 'still' && { still: true }),
      ...(d.energy !== undefined && { energy: d.energy }),
    });
  }

  /** Clips of the library somebody was told to do, by their names; `at`: the frame of a word. */
  private clipsOf(
    p: Player,
    d: LineDirection,
    from: number,
    to: number,
    text: string,
    at: (word: string | undefined) => number,
  ): void {
    for (const x of typeof d.hands === 'object' ? d.hands : []) {
      const clip = strokeOf(x.stroke) ? null : this.o.named?.(x.stroke);
      if (!clip) continue;
      const comes = this.frames(Math.min(clip.reach ?? 0.4, 1));
      const begins = Math.max(this.o.times.start, Math.min(at(x.word), to) - (x.word ? comes : 0));
      if (begins < p.free - this.frames(0.5))
        this.s.leave(text, from, `${p.b.who} is still busy when '${x.stroke}' should come`);
      else this.play(p, clip, begins, to, text);
    }
  }

  // ------------------------------------------------------------------------------------ the action

  private beat(b: ScriptBeat, t: ScriptTime): void {
    const crew = b.by ? [b.by, ...b.with] : [];
    const players = crew.flatMap((n) => this.s.players.get(n) ?? []);
    const [first] = players;
    if (!first) {
      if (b.by) this.s.leave(b.text, t.from, `nobody plays ${b.by}`);
      else this.byItself(b, t);
      return;
    }
    const empty = first.here ? this.holdsIt(first, b.text) : null;
    if (empty) this.s.leave(b.text, t.from, empty);
    if (!b.deeds.length) return;
    const already = this.s.acts.length;
    this.s.hurried = 0;
    const shares = deedShares(b.deeds);
    const wait = this.frames(WAITS_S);
    let at = Math.max(t.from, Math.min(this.order, t.to + wait));
    let planned = t.from;
    b.deeds.forEach((d, i) => {
      const own = (t.to - t.from) * shares[i];
      const to = i === b.deeds.length - 1 ? Math.max(t.to, at + own / 2) : at + own;
      const time = { from: Math.round(at), to: Math.round(to) };
      const before = this.s.acts.length;
      const engaged = first.free;
      players.forEach((p, k) => {
        const done = this.deed(p, d, b, time, k ? first : null);
        if (done && !k) this.s.leave(b.text, time.from, done);
      });
      // when it really begins: its first act by whoever it is about
      const acts = this.s.acts
        .slice(before)
        .filter((a) => a.who === first.b.who && a.type !== 'LOOK' && a.type !== 'CARRY');
      const began = acts.length ? Math.min(...acts.map((a) => a.from)) : Math.max(time.from, 0);
      if (acts.length && (engaged > planned || at > planned)) this.s.delay(b.text, planned, began);
      this.order = Math.max(this.order, began);
      const { free } = first;
      if (NOTICED.has(d.kind))
        for (const x of this.gaze.noticed(first, players, time.from, Math.max(to, free), b.text))
          this.turnsBy(x.p, x.off, x.at, b.text);
      // what follows comes when they are there, or their hands are done; else it has its own time
      const done = Math.min(free, t.to + wait);
      const busy = free > time.from && !HAS_ITS_TIME.has(d.kind);
      at = busy ? done : Math.max(to, d.kind === 'FACE' ? to : done);
      planned += own;
    });
    const seconds = this.busyWith(this.s.acts.slice(already));
    if (seconds) this.needs.set(this.o.scene.beats.indexOf(b), seconds);
    const ways = this.s.acts.slice(already).filter((a) => a.type === 'WALK' && a.who === first.b.who);
    if (ways.length && first.here)
      this.arrives.set(
        this.o.scene.beats.indexOf(b),
        (Math.max(...ways.map((a) => a.to)) - t.from + this.s.hurried) / this.s.fps,
      );
  }

  /** How long bodies need for what a sentence has them do (s): to its end, not in a hurry. */
  private busyWith(acts: readonly Act[]): number {
    let from = Infinity;
    let to = 0;
    for (const a of acts) {
      if (!BUSY.has(a.type)) continue;
      // whoever goes away does so out of the picture
      if (a.type === 'WALK' && this.s.players.get(a.who)?.here === false) continue;
      const enough = this.s.enough.get(a) ?? a.to;
      if (enough <= a.from) continue;
      from = Math.min(from, a.from);
      to = Math.max(to, enough);
    }
    return to > from ? (to - from + this.s.hurried) / this.s.fps + REST_S : 0;
  }

  /** Something happens that nobody does: whoever is there sees it, and starts at a loud one. */
  private byItself(b: ScriptBeat, t: ScriptTime): void {
    const what = b.happens || b.subject || b.things[0] || '';
    this.s.now = t.from;
    const seen = b.kind !== 'WAIT' && !!what && this.gaze.shown(what, t.from, t.to, b.text);
    if (LOUD.test(b.text))
      for (const p of this.s.players.values()) {
        const clip = p.here && p.stance !== 'lie' ? this.o.clip(p.b.who, 'startle', '', p.stance) : null;
        if (clip && p.free <= t.from + 4) this.play(p, clip, t.from + 2, t.to, b.text, 0.8);
      }
    if (!b.happens && (b.kind === 'STATE' || b.kind === 'WAIT' || b.kind === 'SOUND')) return;
    if (what && this.flies(headNoun(what), t.from)) return;
    const [thing] = what ? this.s.things(what, [...this.s.players.values()][0]?.at ?? [0, 0, 0]) : [];
    const early = this.frames(EARLY_S);
    if (thing?.effect || thing?.changes?.(t.from - early, t.to + early)) return;
    if (thing && this.s.travels(thing, t.from, t.to) > STIRS_M) return;
    const does = `nothing makes ${what || 'it'} do that yet: use an effect, or keys`;
    this.s.leave(b.text, t.from, seen ? `they look there, but ${does}` : does);
  }

  /** Has somebody do one thing; the answer: why not. */
  private deed(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime, lead: Player | null): string | null {
    if (d.mood) this.feel(p, d.mood, t.from, t.to, b.text);
    if (!d.verb) return null;
    if (!p.here) return `${p.b.who} is not there any more`;
    const from = Math.max(t.from, Math.min(p.free, t.to + this.frames(WAITS_S)));
    if (from > this.o.times.end) return 'the scene is over before they come to it';
    this.keepsSight(p, from);
    this.s.now = from;
    const { verb } = d;
    const at = { ...t, from };
    p.manner = mannerOfDeed(d);
    const stays = stayingManner(d);
    if (stays) this.carry(p, stays, from, b.text, verb);
    const drops = DROPS.test(verb) ? this.goals.seatFor(p, d, b, true) : null;
    if (drops) return this.settle(p, 'sit', drops, at, b.text);
    const stance = this.stanceOf(p, d);
    if (stance) {
      const goal =
        stance === 'stand' ? null : (this.goals.seatFor(p, d, b) ?? this.goals.goalOf(p, d, b, lead));
      return this.settle(p, stance, goal, at, b.text, /^(?:jump|leap|spring|shoot|bolt)$/.test(verb));
    }
    if (d.kind === 'EXIT' && d.ways.some((w) => w.how === 'off') && p.stance !== 'stand') {
      this.rise(p, at.from, b.text);
      return null;
    }
    if (verb === 'pace') return this.pace(p, at, b.text);
    const door = worksDoor(d);
    if (door) return this.atDoor(p, d, b, at, door, lead);
    if (goesSomewhere(d)) return this.go(p, d, b, at, lead);
    if (verb === 'turn' && !d.object) return this.turnsTo(p, d, b, at);
    if (d.kind === 'LOOK' || LOOKS.test(verb)) return this.looks(p, d, b, at);
    const both = this.togetherIn(d);
    if (both) return this.together(p, both, d, b, at, lead);
    if (d.kind === 'TOUCH' && d.partner) return this.touches(p, d, b, at);
    const reached = this.handTo(p, d, b, at);
    if (reached !== undefined) return reached;
    if (d.kind === 'HANDLE') return this.handles(p, d, b, at);
    return this.hands(p, d, b, at);
  }

  /** The stance a verb leads to, null when it is none. */
  private stanceOf(p: Player, d: ScriptDeed): BodyStance | null {
    if (d.kind === 'EXIT' || d.kind === 'LOOK') return null;
    const hit = STANCES.find(([re]) => re.test(d.verb))?.[1] ?? null;
    // 'gets the cup', 'gets ready' are none
    if (d.verb === 'get' && d.particle !== 'up') return null;
    if (getsUp(d)) return p.stance === 'stand' && !hit ? null : 'stand';
    if (hit === 'sit' && /\b(?:floor|ground|grass|rug|carpet|sand|snow)\b/i.test(d.rest)) return 'ground';
    return hit;
  }

  // ------------------------------------------------------------------------------------ going

  private go(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime, lead: Player | null): string | null {
    const { who } = p.b;
    const passage = this.presence.passage(who, d);
    const leaves = passage === 'OUT';
    // through a door that is shut: open it first
    if (passage && !lead && !p.throughDoor) {
      const free = this.throughTheDoor(p, passage, { ...t }, b.text);
      if (free !== null) t = { ...t, from: free, to: Math.max(t.to, free) };
    }
    // who follows sets off a moment later
    const from = t.from + (lead || d.ways.some((w) => w.how === 'after') ? this.frames(0.3) : 0);
    const pace = paceOf(d, p.b.height);
    const ahead = leaves ? null : this.goesAfter(p, d, b, from, t.to);
    if (ahead) return this.follow(p, ahead, { ...t, from }, pace, b.text, d.verb);
    const back = STEPS_BACK.test(d.verb) && (d.verb === 'back' || /^(?:back|away)$/.test(d.particle));
    if (back && !leaves && !d.ways.some((w) => w.where && !FROM.test(w.how) && w.how !== 'back')) {
      const goal = this.goals.backOf(p, d);
      if (goal) return this.walk(p, goal, { ...t, from }, 0.6 * pace, b.text, d.verb);
    }
    let goal = this.goalFor(p, d, b, leaves ? null : lead, leaves);
    if (leaves) goal = lead?.way ? (this.goals.besideOf(p, lead) ?? goal) : goal;
    // who comes in by the door does not go to it
    if (
      passage === 'IN' &&
      (!goal || DOOR.test(goal.what) || (goal.places[0] && flat(goal.places[0], p.at) < 1))
    )
      goal = this.goals.comesTo(p, this.part) ?? goal;
    if (d.kind === 'ENTER' && !goal) goal = this.goals.comesTo(p, this.part);
    if (!goal) {
      const named = d.ways.find((w) => w.where && !FROM.test(w.how))?.where || (leaves ? '' : d.object);
      if (named && !leaves && !ALL_ROUND.test(headNoun(named)))
        return `there is no '${named}' in the set to go to`;
      goal = this.goals.someSteps(p);
      if (!goal) return 'there is no room to go anywhere';
    }
    if (leaves) goal = { ...goal, seat: undefined, out: true };
    const why = this.walk(p, goal, { ...t, from }, pace, b.text, d.verb);
    p.throughDoor = null;
    if (why) return why;
    if (goal.seat && /^(?:in|on)$/.test(d.ways.find((w) => w.where)?.how ?? ''))
      this.sitDown(p, goal.seat, p.free, b.text);
    return null;
  }

  /** What somebody goes after that goes about by itself: 'follows the firefly', 'runs after the ball'. */
  private goesAfter(p: Player, d: ScriptDeed, b: ScriptBeat, from: number, to: number): PerformThing | null {
    const after = d.ways.find((w) => w.how === 'after');
    if (d.partner || after?.who || !(after || FOLLOWS.test(d.verb))) return null;
    const words = after?.where || d.object;
    const what = b.about && (!words || /^its?\b/i.test(words)) ? b.about : words;
    const [thing] = what ? this.s.things(what, p.at) : [];
    return thing && this.s.travels(thing, from, to) > STIRS_M ? thing : null;
  }

  /** Where a deed leads: to where what comes next is done, when that is there; out of the place when they leave. */
  private goalFor(
    p: Player,
    d: ScriptDeed,
    b: ScriptBeat,
    lead: Player | null,
    leaves: boolean,
  ): Goal | null {
    if (leaves) {
      const ways = d.ways.filter((w) => !FROM.test(w.how));
      const to = this.goals.goalOf(p, { ...d, object: '', partner: null, ways }, b, null);
      if (to && !DOOR.test(to.what)) return { ...to, yaw: () => null };
      const whom = d.ways.find((w) => w.how === 'from' && w.who);
      if (p.throughDoor) return { places: [p.throughDoor], yaw: () => null, what: 'door' };
      return (whom && this.goals.wayGoal(p, whom, b)) ?? this.goals.wayOut(p) ?? to;
    }
    const goal = this.goals.goalOf(p, d, b, lead);
    const next = lead ? null : this.nextOf(p, d, b);
    if (!next) return goal;
    const near = (at: Readonly<Vec3> | undefined): boolean =>
      !!at && (!goal?.places.length || flat(goal.places[0], at) < THERE_M);
    if (this.stanceOf(p, next.deed) === 'sit') {
      const seat = this.goals.seatFor(p, next.deed, next.beat) ?? this.goals.seatFor(p, d, b);
      if (seat?.seat && near(seat.seat.at)) return seat;
    }
    const other = next.deed.kind === 'TOUCH' ? this.s.players.get(next.deed.partner ?? '') : undefined;
    if (other?.here && near(other.at)) return this.goals.closeTo(p, other, this.touching(p, other)) ?? goal;
    if (next.deed.kind === 'HANDLE' && FETCHES.test(next.deed.verb) && next.deed.object) {
      const [thing] = this.s.things(next.deed.object, goal?.places[0] ?? p.at);
      const at = thing && near(middle(thing)) ? this.goals.atThing(p, thing, 'to') : null;
      if (at) return at;
    }
    return goal;
  }

  /** What somebody does right after a deed, in the same sentence or the next, null when something lies between. */
  private nextOf(p: Player, d: ScriptDeed, b: ScriptBeat): { deed: ScriptDeed; beat: ScriptBeat } | null {
    const own = b.deeds[b.deeds.indexOf(d) + 1];
    if (own) return { deed: own, beat: b };
    const next = this.o.scene.parts[this.part + 1];
    if (next?.type !== 'BEAT' || next.beat.by !== p.b.who || !next.beat.deeds.length) return null;
    return { deed: next.beat.deeds[0], beat: next.beat };
  }

  /** To and fro. */
  private pace(p: Player, t: ActTime, text: string): string | null {
    const home = [...p.at] as Vec3;
    const goal = this.goals.someSteps(p);
    if (!goal) return 'there is no room to pace';
    const v = GOES.pace * Math.sqrt(p.b.height / 1.7);
    const until = Math.min(this.needed(p.b.who, false), this.s.lastSeen(p.b.who, t.from));
    const back: Goal = { places: [home], yaw: () => null, what: '' };
    for (let k = 0; k < 6; k++) {
      if (k && p.free + this.frames(1.6) > Math.max(t.to, until)) break;
      this.walk(p, k % 2 ? back : goal, { from: Math.max(p.free, t.from), to: until }, v, text, 'pace');
    }
    return null;
  }

  /** What hands do by a verb: a movement of the library, else a stroke that is called so ('slams the table'). */
  private hands(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime): string | null {
    const why = this.gesture(p, d, t, b.text);
    const stroke = why && p.b.person ? strokeInWords(`${d.verb}s ${d.particle} ${d.object} ${d.rest}`) : null;
    if (!stroke) return why;
    const to = Math.max(t.to, t.from + this.frames(1));
    this.asked.push({ who: p.b.who, from: t.from, to, text: b.text, hands: [{ stroke: stroke.id }] });
    return null;
  }

  // ------------------------------------------------------------------------------- eyes and face

  private looks(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime): string | null {
    const all = this.gaze.targetsOf(p, d, b);
    const target = all.at(-1);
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
    const glance = d.verb === 'glance' ? { until: t.from + this.frames(0.9) } : {};
    // one after the other, each as long
    all.forEach((x, i) => {
      this.gaze.sees(x);
      this.look(p, x, Math.round(t.from + ((t.to - t.from) * i) / all.length), b.text, i ? {} : glance);
    });
    // 'points at the window', 'reads the letter'
    if (!LOOKS.test(d.verb) && d.verb !== 'turn') this.gesture(p, d, t, b.text);
    if (p.sees === target || glance.until) return null;
    return `${target.type === 'WHO' ? target.who : target.what} is behind them, and they cannot turn there`;
  }

  /** 'turns to her', 'turns away', 'turns round'. */
  private turnsTo(p: Player, d: ScriptDeed, b: ScriptBeat, t: ActTime): null {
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
    const styles = bodyOfMood(mood);
    if (Object.keys(styles).length) this.carry(p, styles, from, text, mood.expression);
    if (!p.b.face) return;
    // a face does not change back while the picture shows it
    const shot = shotAt(this.o.times, from);
    const until = Math.max(to + this.frames(0.8), from + this.frames(2), shot ? shot.end + 1 : 0);
    this.s.acts.push({ type: 'FACE', who: p.b.who, from, to: until, text, ...mood });
  }

  /** From here on they carry themselves as they feel. */
  private carry(p: Player, styles: StyleMix, from: number, text: string, feels: string): void {
    if (!p.b.person) return;
    p.feels = styles;
    this.s.acts.push({ type: 'CARRY', who: p.b.who, from, to: from + this.frames(1), text, styles, feels });
  }

  // --------------------------------------------------------------------------------------- lines

  private line(l: ScriptLine, t: ScriptTime): void {
    const p = this.s.players.get(l.speaker);
    if (!p?.here || l.off) return;
    const mood = l.parenthetical ? moodOf(l.parenthetical) : null;
    const listener = this.listener(l);
    for (const x of [p, ...this.s.others(p)]) this.keepsSight(x, t.from - 5);
    this.gaze.speaks(p, listener, l, t.from, t.to);
    if (mood) this.feel(p, mood, t.from - 2, t.to, l.text);
    // (a low voice does not make anybody creep)
    const manner = mannerInWords(
      l.parenthetical.replace(/\b(?:quietly|silently|carefully|cautiously)\b/gi, ''),
    );
    if (Object.keys(manner).length) this.carry(p, manner, t.from - 2, l.text, l.parenthetical);
    if (p.b.face)
      this.s.acts.push({ type: 'SPEAK', who: p.b.who, from: t.from, to: t.to, text: l.text, line: l.index });
    // who listens turns to who speaks a moment after they begin
    for (const x of this.s.others(p)) {
      if (x.stance === 'lie') continue;
      this.look(x, { type: 'WHO', who: p.b.who }, t.from + (x === listener ? 7 : 12), l.text);
    }
    const words = p.b.person ? this.o.words(l, t) : [];
    const direct = this.o.direction?.(p.b.who, l.index) ?? {};
    this.command(p, direct, t.from - 2, t.to, l.text);
    const frameOf = (w: string | undefined): number => (w ? wordOf(words, w)?.at : undefined) ?? t.from;
    this.clipsOf(p, direct, t.from, t.to, l.text, frameOf);
    for (const x of this.s.others(p))
      this.command(x, this.o.direction?.(x.b.who, l.index) ?? {}, t.from, t.to, l.text);
    if (p.b.person)
      this.said.push({
        line: l,
        time: t,
        who: p.b.who,
        listener: listener?.b.who ?? null,
        others: this.s.others(p).flatMap((x) => (x.b.person ? [x.b.who] : [])),
        mood: p.mood,
        words,
        heard: listener?.mood ?? null,
        direct,
      });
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
