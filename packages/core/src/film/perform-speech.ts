import { faceChance } from '../character/face-track';
import type { ExpressionName } from '../character/face-controls';
import type { StyleMix } from '../desk/characters/gait-styles';
import { STROKES, strokeOf, strokeTimes, type Stroke, type StrokeTemper } from '../clips/speech';
import type { ScriptLine } from './scenes';
import type { ScriptTime } from './scene-times';
import type { LineWord } from './spoken-words';
import {
  flat,
  wrap,
  yawTo,
  type Act,
  type ActTarget,
  type BodyStance,
  type Performer,
  type StrokeBeat,
} from './perform-stage';
import type { Vec3 } from '../math/types';

/*
 * What hands, heads and chests do with what is said. Once all that the script has people do is known, each line gets
 * its strokes (clips/speech): few, on the words that carry it, chosen by what these say, by the temper of the line and
 * by who says it; and whoever listens does next to nothing, which is the hardest part. The same scene is always acted
 * in the same way; another take of it is another choice.
 */

/** A line as it is said. */
export interface SaidLine {
  line: ScriptLine;
  time: ScriptTime;
  who: string;
  listener: string | null;
  others: readonly string[];
  /** What they feel by then. */
  mood: ExpressionName | null;
  words: readonly LineWord[];
  /** What the listener feels. */
  heard: ExpressionName | null;
  direct: LineDirection;
}

/** A stroke, or a clip, somebody was told to do. */
export interface ToldStroke {
  word?: string;
  stroke: string;
  hand?: 'left' | 'right';
}

/** What a director, or the script, says of how something is played. */
export interface LineDirection {
  energy?: number;
  tempo?: number;
  hands?: 'still' | readonly ToldStroke[];
  take?: number;
  /** Somebody's name, 'away', 'up', 'down', or a thing of the set in words. */
  look?: string;
  posture?: StyleMix;
  face?: { expression: ExpressionName; amount: number };
}

/** What somebody is to do at a time: with a sentence of the action, or for a part of the scene. */
export interface ToldAct extends LineDirection {
  who: string;
  from: number;
  to: number;
  /** The sentence it goes with, or the direction in words. */
  text: string;
}

export interface SpeechInput {
  acts: readonly Act[];
  said: readonly SaidLine[];
  people: readonly Performer[];
  fps: number;
  start: number;
  end: number;
  /** What the choices are made by: the scene. */
  seed: string;
  take: number;
  /** Whether somebody who is there, and faces so, has a table before them. */
  table(who: string, at: Readonly<Vec3>, yaw: number, stance: BodyStance): boolean;
  /** How somebody listens in the time of a line, when that was said. */
  listens(who: string, line: number): LineDirection;
  /** Strokes that were asked for where nobody need speak. */
  told?: readonly ToldAct[];
}

export interface SpeechActs {
  acts: Act[];
  /** What was asked for and could not be done. */
  not: { text: string; frame: number; who: string; why: string }[];
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
const hashOf = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
};

// ------------------------------------------------------------------------------- how a line is meant

const ANGRY: ReadonlySet<string> = new Set(['anger', 'rage', 'determined', 'disgust', 'smug', 'suspicious']);
const LIVELY: ReadonlySet<string> = new Set(['joy', 'laugh', 'surprise', 'mischief']);
const TENDER: ReadonlySet<string> = new Set(['love', 'content', 'relief']);
const DOWN: ReadonlySet<string> = new Set([
  'sad',
  'crying',
  'fear',
  'terror',
  'tired',
  'sleepy',
  'bored',
  'pain',
  'embarrassed',
  'ashamed',
]);

/** How much of a body goes along with a line by what stands in its parentheses and how it ends. */
function energyOf(l: ScriptLine, mood: ExpressionName | null): number {
  const how = l.parenthetical;
  let e = 1;
  if (mood && (ANGRY.has(mood) || LIVELY.has(mood))) e = 1.45;
  if (mood && DOWN.has(mood)) e = 0.6;
  if (/\bwhisper/i.test(how)) e = 0.3;
  else if (/\b(?:quiet|soft|low|calm|under (?:his|her) breath|murmur|mutter|flat|dry|dead)/i.test(how))
    e *= 0.55;
  else if (/\b(?:shout|yell|scream|loud|furious|roar|excited)/i.test(how)) e = 1.7;
  const loud = (l.text.match(/!/g)?.length ?? 0) / Math.max(1, l.text.match(/[.!?…]+/g)?.length ?? 1);
  return e + 0.35 * loud;
}

const temperOf = (mood: ExpressionName | null, text: string): StrokeTemper =>
  mood && ANGRY.has(mood)
    ? 'firm'
    : mood && DOWN.has(mood)
      ? 'low'
      : mood && (LIVELY.has(mood) || TENDER.has(mood))
        ? 'warm'
        : /!/.test(text)
          ? 'firm'
          : 'calm';

/** Words, and the strokes that say the same; `near`: what stands beside them in the phrase. */
interface Meaning {
  word: RegExp;
  near?: RegExp;
  does: readonly [stroke: string, much: number][];
}
const NUMBERS: Readonly<Record<string, number>> = {
  one: 1,
  once: 1,
  first: 1,
  '1': 1,
  two: 2,
  twice: 2,
  second: 2,
  '2': 2,
  three: 3,
  third: 3,
  '3': 3,
  four: 4,
  '4': 4,
  five: 5,
  '5': 5,
};
const MEANS: readonly Meaning[] = [
  { word: /^(?:one|two|three|four|five|once|twice|first|second|third|[1-5])$/, does: [['count', 1.5]] },
  {
    word: /^(?:know|idea|matter|care|maybe|perhaps|whatever|forgot|forget)$/,
    near: /\b(?:don't|dont|not|no|i|who|what|does)\b/,
    does: [
      ['shrug', 1.5],
      ['palms_up', 0.7],
      ['forehead', 0.5],
    ],
  },
  {
    word: /^(?:never|stop|enough|nothing|nobody|nowhere|won't|cannot|can't)$/,
    does: [
      ['push_away', 1],
      ['wave_off', 0.8],
      ['chop', 0.7],
      ['push_both', 0.6],
      ['flat_down', 0.5],
    ],
  },
  {
    word: /^(?:no|not|don't|isn't|wasn't|didn't|wouldn't)$/,
    does: [
      ['push_away', 0.6],
      ['wave_off', 0.7],
    ],
  },
  {
    word: /^(?:there|away|out|outside|far|over|gone|leave|left|sea|world|sky|road|home|tomorrow|yesterday)$/,
    does: [
      ['there', 0.9],
      ['wave_off', 0.3],
    ],
  },
  {
    word: /^(?:here|now|today|this|tonight)$/,
    does: [
      ['here', 0.9],
      ['flat_down', 0.4],
    ],
  },
  {
    word: /^(?:all|every|everything|everybody|everyone|whole|big|huge|great|always|whole|so|much|many|million|thousand|hundred)$/,
    does: [
      ['spread_wide', 1],
      ['palms_up', 0.4],
    ],
  },
  {
    word: /^(?:only|just|exactly|little|small|tiny|bit|word|single|simple|point|careful|carefully|precise)$/,
    does: [['pinch', 1]],
  },
  {
    word: /^(?:must|will|promise|swear|sure|true|truth|believe|mean|honest|honestly)$/,
    near: /\b(?:i|i'll|i'm|me)\b/,
    does: [
      ['self', 1.2],
      ['flat_down', 0.4],
    ],
  },
  {
    word: /^(?:must|listen|keep|wait|important|law|rule|rules|done|over|end)$/,
    does: [
      ['chop', 0.6],
      ['flat_down', 0.7],
      ['fist_palm', 0.5],
    ],
  },
  {
    word: /^(?:think|thought|remember|mad|crazy|idea|stupid|fool|head|understand)$/,
    does: [
      ['forehead', 0.8],
      ['pinch', 0.3],
    ],
  },
  {
    word: /^(?:tired|sorry|late|hot|wrong|fault|ashamed|worry|worried|afraid|hard)$/,
    does: [
      ['to_neck', 0.9],
      ['rub_arm', 0.5],
      ['forehead', 0.5],
      ['through_hair', 0.5],
    ],
  },
  { word: /^(?:or|other|else|either|both|between|same|fair|better|worse)$/, does: [['weigh', 1]] },
  { word: /^(?:i|me|my|mine|myself|heart|love)$/, does: [['self', 0.9]] },
  {
    word: /^(?:you|your|yours|yourself)$/,
    does: [
      ['palm_at', 0.9],
      ['point_at', 0.9],
    ],
  },
  { word: /./, near: /\b(?:i|i'm|me|my|mine|i've)\b/, does: [['self', 0.45]] },
  {
    word: /./,
    near: /\b(?:you|your|you're|yours)\b/,
    does: [
      ['palm_at', 0.55],
      ['point_at', 0.5],
    ],
  },
];
/** What the hands do with a word that says nothing to them. */
const PLAIN: Readonly<Record<StrokeTemper, readonly [string, number][]>> = {
  calm: [
    ['open_palm', 0.5],
    ['weigh', 0.4],
    ['finger_beat', 0.45],
    ['palm_at', 0.2],
    ['pinch', 0.25],
    ['palms_up', 0.15],
  ],
  firm: [
    ['chop', 0.5],
    ['flat_down', 0.45],
    ['point_at', 0.3],
    ['fist_palm', 0.2],
    ['palms_up', 0.25],
    ['push_away', 0.15],
    ['open_palm', 0.2],
  ],
  warm: [
    ['open_palm', 0.5],
    ['palms_up', 0.45],
    ['spread_wide', 0.3],
    ['self', 0.3],
    ['weigh', 0.2],
    ['there', 0.15],
  ],
  low: [
    ['finger_beat', 0.5],
    ['rub_arm', 0.3],
    ['to_neck', 0.25],
    ['open_palm', 0.2],
    ['through_hair', 0.2],
    ['adjust', 0.25],
  ],
};
const POINTS: ReadonlySet<string> = new Set(['palm_at', 'point_at']);
/** In how many lines of theirs nobody does a thing again. */
const AGAIN_LINES = 3;
/** Two words with strokes of the same person are so far apart (s). */
const APART_S = 1.15;
/** Shorter than this a line has no hands (s). */
const HANDS_S = 0.7;
/** So long before a line its first stroke may set off, and after it the last one be over (s). */
const AHEAD_S = 0.6;
const AFTER_S = 1.2;

interface Chosen {
  beat: StrokeBeat;
  s: Stroke;
}

/** When somebody's hands are doing something else. */
class Hands {
  private readonly list: { who: string; from: number; to: number; both: boolean }[] = [];
  private readonly walks: { who: string; from: number; to: number }[] = [];

  constructor(acts: readonly Act[]) {
    for (const a of acts) {
      const span = { from: a.from - 2, to: a.to + 1 };
      if (a.type === 'TOGETHER')
        this.list.push({ who: a.who, ...span, both: true }, { who: a.with, ...span, both: true });
      else if (a.type === 'CLIP' || a.type === 'DOOR' || a.type === 'STANCE')
        this.list.push({ who: a.who, ...span, both: true });
      else if (a.type === 'CUT') this.list.push({ who: a.who, from: a.from - 1, to: a.from + 1, both: true });
      // what they carry is in the right hand
      else if (a.type === 'HOLD')
        this.list.push({ who: a.who, from: a.from - 6, to: (a.let_go ?? Infinity) + 6, both: false });
      else if (a.type === 'WALK') this.walks.push({ who: a.who, from: a.from, to: a.to });
    }
  }

  takes(who: string, from: number, to: number): void {
    this.list.push({ who, from, to, both: true });
  }

  free(who: string, hand: 'L' | 'R', from: number, to: number): boolean {
    return !this.list.some((b) => b.who === who && b.from < to && b.to > from && (b.both || hand === 'R'));
  }

  /** The first frame after `from` at which something of theirs begins, or `to`. */
  until(who: string, from: number, to: number): number {
    return Math.min(
      to,
      ...this.list.filter((b) => b.who === who && b.both && b.from > from).map((b) => b.from),
    );
  }

  walks_(who: string, frame: number): boolean {
    return this.walks.some((w) => w.who === who && w.from < frame && w.to > frame);
  }
}

export function speechActs(o: SpeechInput): SpeechActs {
  return new SpeechPlan(o).plan();
}

class SpeechPlan {
  private readonly hands: Hands;
  private readonly out: SpeechActs = { acts: [], not: [] };
  /** What everybody did lately: by their lines. */
  private readonly did = new Map<string, string[][]>();
  /** The strokes of the line before, whoever said it. */
  private before: string[] = [];
  /** Those that are asked for in the lines about this one: what is meant to tell there is not worn out here. */
  private meant: string[] = [];
  private readonly lastHand = new Map<string, 'L' | 'R'>();
  /** Until when somebody keeps what they do while they listen, and after which line they did a thing last. */
  private readonly keeps = new Map<string, number>();
  private readonly heardSo = new Map<string, number>();

  constructor(private readonly o: SpeechInput) {
    this.hands = new Hands(o.acts);
  }

  plan(): SpeechActs {
    const { said } = this.o;
    for (const t of this.o.told ?? []) this.asked(t);
    said.forEach((l, i) => {
      const next = said[i + 1];
      this.meant = said
        .slice(Math.max(0, i - 1), i + AGAIN_LINES)
        .flatMap((x) =>
          x !== l && typeof x.direct.hands === 'object' ? x.direct.hands.map((h) => h.stroke) : [],
        );
      const beats = this.speaks(l);
      this.push(l.who, l, beats, false);
      const names = beats.filter((b) => b.s.hands !== 'NONE').map((b) => b.s.id);
      this.did.set(l.who, [names, ...(this.did.get(l.who) ?? [])].slice(0, AGAIN_LINES));
      this.before = names;
      for (const who of l.others) this.push(who, l, this.listens(l, who, next ?? null), true);
    });
    return this.out;
  }

  /** Strokes at a time of the scene, one after the other in it. */
  private asked(t: ToldAct): void {
    const { fps } = this.o;
    const list = typeof t.hands === 'object' ? t.hands.filter((x) => strokeOf(x.stroke)) : [];
    const tempo = t.tempo ?? 1;
    const beats = list.flatMap((x, i): StrokeBeat[] => {
      const s = strokeOf(x.stroke)!;
      const comes = -strokeTimes(s, { t: 0, tempo }).from * fps;
      const at = Math.round(
        t.from + Math.max(comes, ((i + 0.5) * Math.min(t.to - t.from, 2 * fps)) / list.length),
      );
      const no = (why: string): [] => {
        this.out.not.push({ text: t.text, frame: t.from, who: t.who, why });
        return [];
      };
      const hand = x.hand ? (x.hand === 'left' ? 'L' : 'R') : this.handFor(t.who, s, at, tempo, null);
      if (!hand) return no(`their hands have something else to do when '${s.id}' should come`);
      if (s.table && !this.table(t.who, at)) return no(`there is no table before them for '${s.id}'`);
      const size = clamp(0.6 + 0.4 * (t.energy ?? 1), 0.5, 1.3);
      return [
        { stroke: s.id, word: '', at, hand, size, tempo, stays: s.kept ? Math.max(0, t.to - at) : null },
      ];
    });
    if (!beats.length) return;
    const spans = beats.map((b) => strokeTimes(strokeOf(b.stroke)!, { t: 0, tempo }));
    const act: Act = {
      type: 'STROKES',
      who: t.who,
      from: Math.round(Math.max(this.o.start, Math.min(...beats.map((b, i) => b.at + spans[i].from * fps)))),
      to: Math.round(
        Math.min(this.o.end + 1, Math.max(...beats.map((b, i) => b.at + (b.stays ?? 0) + spans[i].to * fps))),
      ),
      text: t.text,
      line: -1,
      listens: false,
      beats,
    };
    this.out.acts.push(act);
    this.hands.takes(t.who, act.from, act.to);
  }

  private push(who: string, l: SaidLine, list: readonly Chosen[], listens: boolean): void {
    if (!list.length) return;
    const { fps } = this.o;
    const beats = list.map((b) => b.beat).sort((a, b) => a.at - b.at);
    const spans = list.map(({ beat, s }) => {
      const t = strokeTimes(s, {
        t: 0,
        tempo: beat.tempo,
        ...(beat.stays === null ? {} : { stays: beat.stays / fps }),
      });
      return [beat.at + t.from * fps, beat.at + t.to * fps];
    });
    this.out.acts.push({
      type: 'STROKES',
      who,
      from: Math.round(Math.max(this.o.start, Math.min(...spans.map((s) => s[0])))),
      to: Math.round(Math.min(this.o.end + 1, Math.max(...spans.map((s) => s[1])))),
      text: l.line.text,
      line: l.line.index,
      listens,
      beats,
    });
  }

  private chance(who: string, line: number, n: number): number {
    return faceChance(hashOf(`${this.o.seed}|${who}|${this.o.take}`), line * 64 + n);
  }

  /** What somebody is like in all scenes: 0 … 1 for the n-th thing about them. */
  private habit(who: string, n: number): number {
    return faceChance(hashOf(who), 900 + n);
  }

  private stanceAt(who: string, frame: number): BodyStance {
    const p = this.o.people.find((x) => x.who === who);
    let stance = p?.stance ?? 'stand';
    for (const a of this.o.acts) {
      if (a.from > frame) break;
      if (a.who !== who) continue;
      if (a.type === 'STANCE' || (a.type === 'CUT' && a.shown)) stance = a.stance;
      else if (a.type === 'WALK') stance = 'stand';
    }
    return stance;
  }

  /** Where somebody is at a frame, and how they face. */
  private placeAt(who: string, frame: number): { at: Vec3; yaw: number } | null {
    const p = this.o.people.find((x) => x.who === who);
    if (!p) return null;
    let [at, yaw] = [p.at, p.yaw];
    for (const a of this.o.acts) {
      if (a.from > frame) break;
      if (a.who !== who) continue;
      if (a.type === 'WALK') {
        const way = [at, ...a.points];
        at = way[way.length - 1];
        const from = way.findLast((q) => flat(q, at) > 0.05);
        if (from) yaw = yawTo(from, at);
      } else if (a.type === 'TURN' || a.type === 'STANCE' || a.type === 'CUT') {
        yaw = a.yaw;
        if (a.type !== 'TURN') at = a.at;
      }
    }
    return { at, yaw };
  }

  private table(who: string, frame: number): boolean {
    const p = this.placeAt(who, frame);
    return !!p && this.o.table(who, p.at, p.yaw, this.stanceAt(who, frame));
  }

  /** How far to the left (+) of the way somebody faces a target is (radians). */
  private side(who: string, target: ActTarget, frame: number): number | null {
    const me = this.placeAt(who, frame);
    const at = target.type === 'WHO' ? this.placeAt(target.who, frame)?.at : target.at;
    return me && at && flat(at, me.at) > 0.2 ? wrap(yawTo(me.at, at) - me.yaw) : null;
  }

  // ------------------------------------------------------------------------------------ who speaks

  private speaks(l: SaidLine): Chosen[] {
    const { fps } = this.o;
    const { who, direct, words } = l;
    const take = direct.take ?? this.o.take;
    const index = l.line.index;
    const seconds = (l.time.to - l.time.from) / fps;
    // who is loud by nature is so in all lines
    const own = energyOf(l.line, l.mood) * (0.82 + 0.36 * this.habit(who, 0));
    const energy = own * (direct.energy ?? 1) * [1, 0.72, 1.35][(take - 1) % 3];
    const pace = [1, 0.9, 1.12][(take - 1) % 3];
    const tempo = clamp((direct.tempo ?? 1) * pace * (0.9 + 0.2 * clamp(energy, 0.3, 1.8)), 0.5, 2);
    const size = clamp(0.5 + 0.5 * energy, 0.4, 1.3);
    if (!words.length || this.stanceAt(who, l.time.from) === 'lie') return [];
    const told = direct.hands === undefined || direct.hands === 'still' ? [] : direct.hands;
    const list: Chosen[] = [];
    for (const t of told) {
      const c = this.told(l, t, { energy, tempo });
      if (c) list.push(c);
    }
    if (direct.hands === undefined && seconds > HANDS_S) {
      const chance = this.chance(who, index, 0);
      const calm = energy < 1.15;
      const most = calm
        ? seconds < 4.2
          ? 1
          : 2
        : seconds < 2.2
          ? 1
          : seconds < 4.5
            ? 2
            : seconds < 8
              ? 3
              : 4;
      const n = energy < 0.2 ? 0 : clamp(Math.floor((seconds * energy) / 2.5 + 0.85 * chance), 0, most);
      list.push(...this.choose(l, n, { energy, tempo, size }));
    }
    if (direct.hands !== 'still' && !told.length) list.push(...this.heads(l, list, { energy, tempo, size }));
    return list;
  }

  /** A stroke that was asked for, on the word it was asked for. */
  private told(l: SaidLine, t: ToldStroke, o: { energy: number; tempo: number }): Chosen | null {
    const s = strokeOf(t.stroke);
    const word = t.word ? wordOf(l.words, t.word) : l.words.reduce((a, b) => (b.weight > a.weight ? b : a));
    const no = (why: string): null => {
      this.out.not.push({ text: l.line.text, frame: l.time.from, who: l.who, why });
      return null;
    };
    if (!s) return null;
    if (!word) return no(`the line has no word '${t.word}' for '${s.id}' to fall on`);
    const hand = t.hand ? (t.hand === 'left' ? 'L' : 'R') : this.handFor(l.who, s, word.at, o.tempo, null);
    if (!hand) return no(`their hands have something else to do at '${word.text}'`);
    if (s.table && !this.table(l.who, word.at)) return no(`there is no table before them for '${s.id}'`);
    // (what was asked for by name has to be seen, however small the rest is)
    return { s, beat: this.beatOf(l, s, word, hand, { ...o, size: clamp(0.6 + 0.4 * o.energy, 0.85, 1.3) }) };
  }

  /** The hand a stroke can be done with, null when there is none. */
  private handFor(
    who: string,
    s: Stroke,
    at: number,
    tempo: number,
    target: ActTarget | null,
  ): 'L' | 'R' | null {
    const { fps } = this.o;
    const t = strokeTimes(s, { t: 0, tempo });
    const span = [at + t.from * fps, at + t.to * fps] as const;
    if (s.hands === 'NONE') return 'R';
    const [L, R] = (['L', 'R'] as const).map((h) => this.hands.free(who, h, ...span));
    if (s.hands === 'BOTH') return L && R ? 'R' : null;
    const off = target && this.side(who, target, at);
    // one shows to the left with the left hand
    if (off && Math.abs(off) > 0.35) {
      if (Math.abs(off) > 1.9) return null;
      const h = off > 0 ? 'L' : 'R';
      return (h === 'L' ? L : R) ? h : null;
    }
    const last = this.lastHand.get(who);
    const likes = this.habit(who, 1) < 0.22 ? 'L' : 'R';
    // more often the one they write with, seldom three times in a row
    const first =
      last === likes && faceChance(hashOf(who), Math.round(at)) < 0.4 ? (likes === 'R' ? 'L' : 'R') : likes;
    return (first === 'L' ? L : R) ? first : L ? 'L' : R ? 'R' : null;
  }

  private beatOf(
    l: SaidLine,
    s: Stroke,
    word: LineWord,
    hand: 'L' | 'R',
    o: { tempo: number; size: number; stays?: number; target?: ActTarget | null },
  ): StrokeBeat {
    const target =
      o.target ?? (POINTS.has(s.id) && l.listener ? ({ type: 'WHO', who: l.listener } as const) : null);
    const count = s.id === 'count' ? NUMBERS[word.plain] : undefined;
    const sizes =
      typeof s.lead?.at.to === 'string' ? 1 : this.hands.walks_(l.who, word.at) ? 0.7 * o.size : o.size;
    return {
      stroke: s.id,
      word: word.text,
      at: word.at,
      hand,
      size: Math.round(sizes * 100) / 100,
      tempo: Math.round(o.tempo * 100) / 100,
      stays: o.stays ?? null,
      ...(target ? { target } : {}),
      ...(count ? { count } : {}),
    };
  }

  /** The strokes of a line: the best words with the best that can be done on each. */
  private choose(l: SaidLine, n: number, o: { energy: number; tempo: number; size: number }): Chosen[] {
    if (n < 1) return [];
    const { fps } = this.o;
    const { who, words } = l;
    const temper = temperOf(l.mood, l.line.text);
    const index = l.line.index;
    const recent = (this.did.get(who) ?? []).flat();
    const looks = this.o.acts.filter(
      (a): a is Extract<Act, { type: 'LOOK' }> =>
        a.type === 'LOOK' &&
        a.who === who &&
        a.target.type !== 'WHO' &&
        a.from > l.time.from &&
        a.from < l.time.to,
    );
    const all: { word: LineWord; s: Stroke; score: number; target: ActTarget | null }[] = [];
    const accents = words.filter((w) => w.weight >= 1);
    const base = accents.length ? accents : [words.reduce((a, b) => (b.weight > a.weight ? b : a))];
    words.forEach((word, i) => {
      const accent = base.includes(word);
      const phrase = words.filter((w) => w.phrase === word.phrase);
      const near = phrase.map((w) => w.plain).join(' ');
      const options = new Map<string, number>();
      const add = (id: string, much: number): void =>
        void options.set(id, Math.max(options.get(id) ?? 0, much));
      for (const m of MEANS) {
        if (!m.word.test(word.plain) || (m.near && !m.near.test(near))) continue;
        // a light word has a stroke of its own only where the phrase leans on it
        if (!accent && (m.word.source === '.' || !word.ends)) continue;
        for (const [id, much] of m.does) add(id, much);
      }
      if (accent) {
        for (const [id, much] of PLAIN[temper]) add(id, much);
        if (word.tone === '?' && word.ends) for (const id of ['palms_up', 'open_palm']) add(id, 0.9);
      }
      let shown: ActTarget | null = null;
      const look = accent && looks.find((a) => word.at - a.from > 0 && word.at - a.from < 1.1 * fps);
      if (look) {
        shown = look.target;
        add(temper === 'firm' ? 'point_at' : 'palm_at', 1.7);
      }
      for (const [id, much] of options) {
        const s = strokeOf(id)!;
        if (recent.includes(id) || this.before.includes(id) || this.meant.includes(id)) continue;
        if (id === 'point_at' && temper !== 'firm' && !shown) continue;
        if (id === 'palm_at' && temper === 'firm' && much < 1.5) continue;
        if (POINTS.has(id) && !shown && !l.listener) continue;
        if (s.only && s.only !== (this.stanceAt(who, word.at) === 'stand' ? 'stand' : 'sit')) continue;
        if (s.table && !this.table(who, word.at)) continue;
        if (!s.tempers.includes(temper) && much < 0.9) continue;
        const chance = this.chance(who, index, 2 + ((i * 31 + STROKES.indexOf(s)) % 60));
        // small lines have small strokes: nobody throws both arms up over a murmur
        const big = s.hands === 'BOTH' && o.energy < 0.8 ? 0.7 : 0;
        all.push({
          word,
          s,
          score: word.weight + much + 0.75 * chance - big,
          target: POINTS.has(id) ? shown : null,
        });
      }
    });
    all.sort((a, b) => b.score - a.score || a.word.at - b.word.at);
    const out: Chosen[] = [];
    for (const c of all) {
      if (out.length >= n) break;
      if (out.some((x) => x.s.id === c.s.id || Math.abs(x.beat.at - c.word.at) < (APART_S * fps) / o.tempo))
        continue;
      const t = strokeTimes(c.s, { t: 0, tempo: o.tempo });
      if (c.word.at + t.from * fps < Math.max(this.o.start, l.time.from - AHEAD_S * fps)) continue;
      const hand = this.handFor(
        who,
        c.s,
        c.word.at,
        o.tempo,
        c.target ?? (POINTS.has(c.s.id) ? this.toListener(l) : null),
      );
      if (!hand) continue;
      const stays = c.s.kept ? Math.min(AFTER_S * fps, c.s.stays * fps) : undefined;
      out.push({ s: c.s, beat: this.beatOf(l, c.s, c.word, hand, { ...o, target: c.target, stays }) });
      if (c.s.hands === 'ONE') this.lastHand.set(who, hand);
    }
    return out;
  }

  private toListener(l: SaidLine): ActTarget | null {
    return l.listener ? { type: 'WHO', who: l.listener } : null;
  }

  /** What the head does on the words the hands leave alone. */
  private heads(
    l: SaidLine,
    hands: readonly Chosen[],
    o: { energy: number; tempo: number; size: number },
  ): Chosen[] {
    const { fps } = this.o;
    const { who, words } = l;
    if (o.energy < 0.12 || !this.hands.free(who, 'L', l.time.from, l.time.from + 1)) return [];
    const out: Chosen[] = [];
    const index = l.line.index;
    const add = (id: string, word: LineWord, more: { size?: number; stays?: number } = {}): void => {
      const s = strokeOf(id)!;
      const hand = this.chance(who, index, 40 + out.length) < 0.5 ? 'L' : 'R';
      out.push({ s, beat: this.beatOf(l, s, word, hand, { ...o, ...more }) });
    };
    const taken = (w: LineWord, apart: number): boolean =>
      [...hands, ...out].some((x) => Math.abs(x.beat.at - w.at) < apart * fps);
    const strong = [...words].filter((w) => w.weight >= 1).sort((a, b) => b.weight - a.weight);
    const most = Math.max(1, Math.floor(((l.time.to - l.time.from) / fps) * 0.55));
    for (const w of strong) {
      if (out.length >= most) break;
      if (taken(w, 0.75)) continue;
      const chance = this.chance(who, index, 20 + out.length);
      if (/^(?:no|never|not|nobody|nothing)$/.test(w.plain) && chance < 0.75)
        add('shake', w, { size: 0.7 * o.size });
      else if (w.tone === '?' && w.ends && chance < 0.6)
        add('tilt', w, { stays: 0.5 * fps, size: 0.7 * o.size });
      else add('head_beat', w, { size: o.size * (0.6 + 0.7 * chance) });
    }
    // who is angry comes nearer with what they say
    if (temperOf(l.mood, l.line.text) === 'firm' && this.chance(who, index, 30) < 0.45 && strong.length) {
      const w = strong.reduce((a, b) => (b.at < a.at ? b : a));
      add('lean_in', w, { stays: Math.max(0.4 * fps, l.time.to - w.at - 0.3 * fps), size: 0.8 * o.size });
    }
    return out;
  }

  // ------------------------------------------------------------------------------------ who listens

  /**
   * Somebody listens: still for the most part. Nods come only where a phrase ends, half of them slow, and seldom from
   * whoever is being scolded; else a head that tilts, a face that turns off for a moment, arms that close.
   */
  private listens(l: SaidLine, who: string, next: SaidLine | null): Chosen[] {
    const { fps } = this.o;
    const direct = this.o.listens(who, l.line.index);
    const person = this.o.people.find((p) => p.who === who);
    if (!person?.person || direct.hands === 'still' || !l.words.length) return [];
    if (this.stanceAt(who, l.time.from) === 'lie') return [];
    const out: Chosen[] = [];
    const index = l.line.index;
    const chance = (n: number): number => this.chance(who, index, n);
    const seconds = (l.time.to - l.time.from) / fps;
    const energy = (direct.energy ?? 1) * [1, 0.7, 1.3][((direct.take ?? this.o.take) - 1) % 3];
    const tempo = direct.tempo ?? 1;
    const size = clamp(0.55 + 0.4 * energy, 0.3, 1.2);
    const answers = next?.who === who;
    const mine = who === l.listener;
    const add = (
      id: string,
      word: Pick<LineWord, 'at' | 'text'>,
      more: { size?: number; stays?: number } = {},
    ): void => {
      const s = strokeOf(id)!;
      const again = `${who} ${id}`;
      if (s.kept && index - (this.heardSo.get(again) ?? -Infinity) < 2 * AGAIN_LINES) return;
      const t = strokeTimes(s, {
        t: 0,
        tempo,
        ...(more.stays === undefined ? {} : { stays: more.stays / fps }),
      });
      const [from, to] = [word.at + t.from * fps, word.at + t.to * fps];
      if (
        from < this.o.start ||
        !this.hands.free(who, 'L', from, to) ||
        (s.hands !== 'NONE' && !this.hands.free(who, 'R', from, to))
      )
        return;
      const hand = chance(50 + out.length) < 0.5 ? 'L' : 'R';
      const w = { ...l.words[0], ...word };
      this.heardSo.set(again, index);
      out.push({ s, beat: this.beatOf({ ...l, who }, s, w, hand, { tempo, size, ...more }) });
    };
    if (direct.hands?.length) {
      for (const t of direct.hands) {
        const c = this.told({ ...l, who }, t, { energy, tempo });
        if (c) out.push(c);
      }
    } else if (energy > 0.15) {
      const scolded = !!l.mood && ANGRY.has(l.mood);
      const own = l.heard;
      const ends = l.words.filter((w) => w.ends);
      const nods = (scolded || (own && ANGRY.has(own)) ? 0.1 : 0.3) + 0.35 * this.habit(who, 2);
      const busy = (this.keeps.get(who) ?? -Infinity) > l.time.from;
      const middle = l.words[Math.floor(l.words.length / 2)];
      if (seconds > 1.8 && !busy) {
        const c = chance(1);
        const closes = own && ANGRY.has(own) ? 0.6 : scolded ? 0.25 : 0.07;
        const standing = this.stanceAt(who, l.time.from) === 'stand';
        const table = this.table(who, l.time.from);
        if (mine && seconds > 2.4 && c < closes && !table) {
          // closed until they speak themselves
          const until = answers ? next.time.from - 0.5 * fps : l.time.to + 0.4 * fps;
          const id = standing && chance(2) < 0.4 ? 'hands_on_hips' : 'arms_crossed';
          const at = l.words[Math.min(2, l.words.length - 1)];
          const stays = Math.max(fps, this.hands.until(who, at.at, until) - at.at);
          add(id, at, { stays });
          this.keeps.set(who, at.at + stays + 4 * fps);
        } else if (own && DOWN.has(own) && c < 0.5)
          add(chance(2) < 0.5 ? 'rub_arm' : 'wring', middle, { stays: 1.6 * fps });
        else if (c > 0.82) add('shift', middle, {});
        else if (c > 0.62) add(scolded ? 'look_off' : 'tilt', middle, {});
        else if (scolded && c > 0.5) add('chin_up', middle, {});
      }
      let last = -Infinity;
      ends.forEach((w, k) => {
        const at = w.to + 0.12 * fps;
        if (k === ends.length - 1 && answers) return;
        if (at - last < 2.2 * fps || chance(10 + k) > nods * (mine ? 1 : 0.4)) return;
        add(
          chance(20 + k) < 0.5 ? 'nod_slow' : 'nod',
          { at: at + 0.2 * fps, text: w.text },
          { size: size * (0.5 + 0.5 * chance(30 + k)) },
        );
        last = at;
      });
    }
    // a breath before they answer
    if (
      answers &&
      direct.hands === undefined &&
      energy > 0.1 &&
      chance(3) < 0.35 + 0.4 * this.habit(who, 3)
    ) {
      const at = next.words[0]?.from ?? next.time.from;
      add(
        'breath',
        { at: at - 0.16 * fps, text: '' },
        { size: clamp(0.7 * energyOf(next.line, next.mood), 0.5, 1.2) },
      );
    }
    return out;
  }
}

/** The word of a line somebody means: its last when they give several ('by six'), the weightiest of those alike. */
export function wordOf(words: readonly LineWord[], said: string): LineWord | null {
  const asked =
    said
      .toLowerCase()
      .replace(/’/g, "'")
      .match(/[\p{L}\p{N}']+/gu) ?? [];
  if (!asked.length) return null;
  const hits = words.flatMap((w, i) =>
    asked.every((a, k) => words[i - asked.length + 1 + k]?.plain === a) ? [w] : [],
  );
  return hits.length ? hits.reduce((a, b) => (b.weight > a.weight ? b : a)) : null;
}
