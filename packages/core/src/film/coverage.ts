import type { DeskAngle, DeskFraming, DeskHeight, DeskMove, TransitionType } from '../doc/types';
import type { ScriptBeat } from './beats';
import { goesSomewhere, goesTo, passesWith, presenceOf, THROWS, type ScenePresence } from './going';
import type { ScriptLine, ScriptScene } from './scenes';
import { ACT_SECONDS, actionVerbs, scriptWords, type ActKind } from './script-words';

/*
 * Coverage: which shots a scene of the script is seen in. A function of the script and a style alone,
 * in names and seconds; stage-shots.ts finds the actors, the frames and the cameras for it.
 *
 * It goes through the scene as the script tells it and asks at each line and each action what an editor
 * asks: does the picture that is up still show it well? If not, it cuts to the one that does. Who speaks
 * is seen; who listens is seen when a line is long or a pause falls; the pictures come closer as a scene
 * goes on, and open again before the eye tires; what somebody looks at follows the look. Afterwards two
 * neighbours that look alike are told apart, and every shot gets the time its picture needs.
 */

export const COVERAGE_STYLES = ['CLASSIC', 'LYRICAL', 'DYNAMIC', 'COMEDY', 'SUSPENSE'] as const;
export type CoverageStyle = (typeof COVERAGE_STYLES)[number];

export const SHOT_PURPOSES = [
  'ESTABLISH',
  'MASTER',
  'TWO_SHOT',
  'OVER_SHOULDER',
  'SINGLE',
  'REACTION',
  'INSERT',
  'POV',
  'ACTION',
] as const;
/** What a shot is for. */
export type ShotPurpose = (typeof SHOT_PURPOSES)[number];

/** A line of the scene heard in a planned shot; times in seconds. */
export interface PlannedLine {
  /** Its place among the scene's lines. */
  line: number;
  speaker: string;
  /** The part of it heard here. */
  text: string;
  /** Seconds from the shot's start, and how long it is heard in this shot. */
  at: number;
  length: number;
  /** Seconds of it heard in shots before. */
  skip: number;
}

export interface CoverageShot {
  purpose: ShotPurpose;
  framing: DeskFraming;
  /** Which side of the figure is seen; `toward`: a three-quarter view on the side its partner is on. */
  angle: DeskAngle | 'toward';
  height: DeskHeight;
  move: DeskMove;
  /** Whom it shows, the most important first; over a shoulder: the near one, then the one who is seen. */
  who: string[];
  /** The thing or place it shows ('' = people). */
  what: string;
  /** What happens in it, in the script's words. */
  text: string;
  seconds: number;
  lines: PlannedLine[];
  /** What of the scene's action happens in it, and when. */
  beats: PlannedBeat[];
  /** How it begins: only the first shot of a scene has one. */
  transition: { type: TransitionType; seconds: number; color: [number, number, number] } | null;
  /** The texts the script wants on the picture ('SUPER:'), one under the other. */
  caption: string;
}

/** A sentence of the action in a shot. */
export interface PlannedBeat {
  /** Its place among the beats of the scene, from 0. */
  beat: number;
  /** Seconds after the shot begins, and how long it has. */
  at: number;
  length: number;
}

/** How a style covers a scene. */
interface Style {
  /** Factor of the time silent action gets. */
  silent: number;
  /** How much closer (+) or wider (−) dialogue is shown, in steps of size. */
  close: number;
  /** 0: no inserts, 1: of things in capitals and of what is looked at, 2: of all that is handled. */
  inserts: 0 | 1 | 2;
  /** 0: none, 1: at pauses and ends, 2: also after questions and answers. */
  reactions: 0 | 1 | 2;
  /** Seconds after which a line is cut to who listens. */
  split: number;
  /** Longest silent take, and longest exchange in one two-shot (seconds). */
  take: number;
  both: number;
  /** Tight shots in a row before the scene opens again. */
  again: number;
  /** Seconds a scene stays on its last picture. */
  end: number;
  moves: Partial<Record<ShotPurpose | 'WALK' | 'CLOSE' | 'LAST', DeskMove>>;
  /** Height of the camera for action. */
  height: DeskHeight;
}

const STYLES: Readonly<Record<CoverageStyle, Style>> = {
  CLASSIC: {
    silent: 1,
    close: 0,
    inserts: 1,
    reactions: 1,
    split: 5.5,
    take: 6,
    both: 6,
    again: 7,
    end: 0.8,
    moves: { ESTABLISH: 'push_in', WALK: 'tracking_follow', CLOSE: 'push_in', LAST: 'pull_out' },
    height: 'eye',
  },
  LYRICAL: {
    silent: 1.45,
    close: -0.5,
    inserts: 0,
    reactions: 1,
    split: 9,
    take: 12,
    both: 12,
    again: 4,
    end: 1.8,
    moves: {
      ESTABLISH: 'crane_down',
      MASTER: 'push_in',
      TWO_SHOT: 'push_in',
      SINGLE: 'push_in',
      REACTION: 'push_in',
      WALK: 'tracking_follow',
      CLOSE: 'push_in',
      LAST: 'pull_out',
    },
    height: 'eye',
  },
  DYNAMIC: {
    silent: 0.75,
    close: 0.5,
    inserts: 2,
    reactions: 1,
    split: 4,
    take: 3.2,
    both: 3,
    again: 10,
    end: 0.3,
    moves: {
      ESTABLISH: 'crane_down',
      SINGLE: 'handheld',
      ACTION: 'handheld',
      WALK: 'tracking_follow',
      CLOSE: 'push_in',
      LAST: 'crane_up',
    },
    height: 'low',
  },
  COMEDY: {
    silent: 1,
    close: -0.6,
    inserts: 1,
    reactions: 2,
    split: 6.5,
    take: 7,
    both: 9,
    again: 4,
    end: 1.2,
    moves: { WALK: 'tracking_follow' },
    height: 'eye',
  },
  SUSPENSE: {
    silent: 1.35,
    close: 0.4,
    inserts: 2,
    reactions: 2,
    split: 5,
    take: 8,
    both: 5,
    again: 9,
    end: 1,
    moves: {
      ESTABLISH: 'push_in',
      MASTER: 'push_in',
      TWO_SHOT: 'push_in',
      SINGLE: 'push_in',
      REACTION: 'push_in',
      INSERT: 'push_in',
      POV: 'handheld',
      WALK: 'tracking_follow',
      CLOSE: 'push_in',
      LAST: 'pull_out',
    },
    height: 'low',
  },
};

/** Metres of the scene the height of the picture covers, by size: what two sizes are compared by. */
const COVERS: Readonly<Record<DeskFraming, number>> = {
  extreme_wide: 10,
  wide: 4.2,
  full: 2.05,
  medium: 1.25,
  medium_close: 0.85,
  close_up: 0.45,
  extreme_close_up: 0.22,
  over_shoulder: 1.1,
  pov: 2.5,
  insert: 0.35,
};

/** Seconds an eye needs to read a picture of a size. */
export const READ_SECONDS: Readonly<Record<DeskFraming, number>> = {
  extreme_wide: 3,
  wide: 2.4,
  full: 1.8,
  medium: 1.5,
  medium_close: 1.2,
  close_up: 1,
  extreme_close_up: 0.8,
  over_shoulder: 1.4,
  pov: 1.6,
  insert: 1.1,
};

/** The sizes from wide to close, for steps between them. */
const LADDER: readonly DeskFraming[] = [
  'extreme_wide',
  'wide',
  'full',
  'medium',
  'medium_close',
  'close_up',
  'extreme_close_up',
];

/** The longest a picture without words stays, however slow the film is (film.check calls more too long). */
export const LONG_SHOT_S = 12;
/** Seconds before a line begins in its shot, and after it ends. */
export const LINE_HEAD_S = 0.2;
export const LINE_TAIL_S = 0.3;

export interface CoverageOptions {
  style?: CoverageStyle;
  /** 2 cuts twice as fast as 1; what is said keeps its time. */
  pace?: number;
  /** The scene before it in the script, and whether it is the film's last. */
  before?: ScriptScene | null;
  last?: boolean;
  /** How large a thing of the script is: the framing that shows it whole. Null when nothing is it yet. */
  sizeOf?: (thing: string) => DeskFraming | null;
  /** Seconds its sentences take at least, by their place among them, where that is known: the people went through it. */
  takes?: ReadonlyMap<number, number>;
  /** … and after how many seconds of such a sentence somebody has come to where it has them go. */
  ways?: ReadonlyMap<number, number>;
}

interface Draft extends CoverageShot {
  /** Seconds filled so far. */
  t: number;
  /** Paragraph of the action it shows. */
  paragraph: number;
}

/** What somebody does needs to be seen this wide, and may be seen in these. */
const NEEDS: Readonly<Record<ActKind, { framing: DeskFraming; fits: readonly DeskFraming[] }>> = {
  MOVE: { framing: 'full', fits: ['extreme_wide', 'wide', 'full'] },
  ENTER: { framing: 'full', fits: ['extreme_wide', 'wide', 'full'] },
  EXIT: { framing: 'full', fits: ['extreme_wide', 'wide', 'full'] },
  HANDLE: { framing: 'medium', fits: ['full', 'medium'] },
  TOUCH: { framing: 'medium', fits: ['full', 'medium'] },
  IMPACT: { framing: 'medium', fits: ['wide', 'full', 'medium'] },
  POSE: { framing: 'medium', fits: ['wide', 'full', 'medium', 'over_shoulder'] },
  LOOK: { framing: 'medium_close', fits: ['medium', 'medium_close', 'close_up', 'over_shoulder'] },
  FACE: { framing: 'close_up', fits: ['medium_close', 'close_up'] },
  SPEAK: { framing: 'medium_close', fits: ['medium', 'medium_close', 'close_up', 'over_shoulder'] },
  SOUND: { framing: 'medium', fits: ['wide', 'full', 'medium', 'medium_close', 'over_shoulder'] },
  WAIT: { framing: 'medium', fits: ['wide', 'full', 'medium', 'medium_close', 'close_up', 'over_shoulder'] },
  STATE: { framing: 'medium', fits: ['wide', 'full', 'medium', 'medium_close', 'over_shoulder'] },
};

/** What is far away when somebody looks at it: seen with their eyes, not as an insert. */
const FAR =
  /\b(?:horizon|sky|sea|ocean|city|town|village|mountains?|hills?|forest|woods|valley|road|street|ship|island|castle|tower|lighthouse|church|shore|waves|roofs?|moon|stars?|sun|clouds?|river|field|desert|house|window|distance|light)\b/i;
/** What one looks out of, or through: behind it, all is far. */
const OUTLOOK = /\b(?:window|porthole|doorway|telescope|binoculars|spyglass|keyhole)\b/i;
/** Weather and the like: the whole place shows it. */
const WEATHER =
  /\b(?:snow|rain|wind|storm|fog|mist|night|darkness|dawn|dusk|thunder|lightning|sun|sea|waves|silence|lights?)\b/i;
/** Where something is that happens among people. */
const AMONG =
  /\b(?:between|around|round|over|above|past|among|towards?|at|before|in front of) (?:them|both|the (?:two|three))\b/i;
const QUIET = /\b(?:whisper\w*|quiet\w*|soft\w*|low|tender\w*|sob\w*|cry\w*|breath\w*|to (?:him|her)self)\b/i;
const LOUD = /\b(?:shout\w*|yell\w*|call\w*|scream\w*|from afar)\b/i;

const lower = (s: string): string =>
  /^(?:An?|The|His|Her|Its|Their)\b/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
const lastWord = (s: string): string => scriptWords(s).pop()?.word.toLowerCase() ?? '';

/** What is done at the end of a way that wants a picture of its own, closer than the way. */
const AT_ITS_END: ReadonlySet<ActKind> = new Set(['LOOK', 'FACE', 'HANDLE', 'TOUCH']);
/** The shortest the way and what is done at its end may be to be two pictures (s). */
const TWO_PICTURES_S = 1.4;
/** Texts on one picture, one under the other. */
const captionLines = (...texts: string[]): string => texts.filter(Boolean).join('\n');
/** Seconds to find a text on the picture and read it. */
const captionSeconds = (text: string): number => (text ? 1 + scriptWords(text).length * 0.35 : 0);

/**
 * A sentence with a way and something done at its end ('Mira runs to the window and looks out'), in two: each as a
 * sentence of its own. Null when it is one action, or too short for two pictures. `arrives`: seconds of the way, where
 * they are known.
 */
export function partWay(b: ScriptBeat, arrives?: number): { way: ScriptBeat; then: ScriptBeat } | null {
  const goes = b.deeds.findIndex(goesSomewhere);
  const i = goes < 0 ? -1 : b.deeds.findIndex((d, k) => k > goes && AT_ITS_END.has(d.kind));
  if (i < 0 || b.deeds.slice(i).some(goesSomewhere)) return null;
  // 'runs through the yard and laughs' has no end to be at
  const leads = b.deeds
    .slice(0, i)
    .some(
      (d) =>
        d.kind === 'ENTER' ||
        goesTo(d) ||
        (goesSomewhere(d) && d.ways.some((w) => /^(?:to|in|on)$/.test(w.how))),
    );
  if (!leads) return null;
  const [before, after] = [b.deeds.slice(0, i), b.deeds.slice(i)];
  const natural = after.reduce((n, d, k) => n + (k ? 0.6 : 1) * ACT_SECONDS[d.kind], 0);
  const done = Math.min(Math.max(natural, TWO_PICTURES_S), b.seconds - TWO_PICTURES_S);
  if (done < TWO_PICTURES_S) return null;
  const way = arrives === undefined ? b.seconds - done : Math.max(TWO_PICTURES_S, arrives);
  // the words of the second begin where its verb does
  const name = new RegExp(escape(b.by ?? ''), 'i').exec(b.text)?.[0] ?? b.by;
  const verb = [...b.text.matchAll(/(?:,|;|\band\b|\bthen\b)\s+/g)].find((m) => {
    const [first] = actionVerbs(b.text.slice(m.index + m[0].length));
    return first?.base === after[0].verb && actionVerbs(b.text.slice(0, m.index)).length >= i;
  });
  const words = verb
    ? [b.text.slice(0, verb.index).trim(), `${name} ${b.text.slice(verb.index + verb[0].length)}`]
    : [b.text, b.text];
  const to = before.flatMap((d) => goesTo(d) ?? []);
  const part = (deeds: ScriptBeat['deeds'], text: string, seconds: number, others: string[]): ScriptBeat => ({
    ...b,
    deeds,
    text,
    seconds,
    others,
    kind: deeds[0].kind,
    kinds: [...new Set(deeds.map((d) => d.kind))],
    object: deeds.find((d) => d.object)?.object ?? '',
  });
  const with_ = b.others.filter((n) => b.with.includes(n) || to.includes(n));
  const mine = b.others.filter(
    (n) => b.with.includes(n) || after.some((d) => d.partner === n || d.rest.includes(n)),
  );
  return {
    way: { ...part(before, words[0], way, with_), object: before[goes].object },
    then: part(
      after,
      words[1],
      done,
      mine.length
        ? mine
        : b.others.filter(
            (n) => !to.includes(n) || after.some((d) => d.kind !== 'LOOK' && d.kind !== 'FACE'),
          ),
    ),
  };
}

const paceIn = (o: CoverageOptions): number => Math.min(4, Math.max(0.25, o.pace ?? 1));

class Planner {
  readonly shots: Draft[] = [];
  private readonly style: Style;
  private readonly pace: number;
  /** Those who are seen in the scene, and the two it is mostly between; and who of them is there when. */
  private readonly cast: string[];
  private readonly two: string[];
  private readonly presence: ScenePresence;
  /** The part of the scene that is being shown, by its place. */
  private moment = 0;
  /** Tight shots since both or the place were seen. */
  private tight = 0;
  private lastSpeaker = '';
  /** Things of the script an insert showed already, by their last word, and those still to be shown. */
  private readonly shown = new Set<string>();
  private pending: string[] = [];
  /** Who has just looked at something. */
  private looking = '';
  /** Whether they look out of a window. */
  private through = false;
  /** What the last one who did something has in the hands, or looks at. */
  private held = '';
  private caption = '';
  /** The beat that is being shown, by its place in the scene. */
  private now = -1;

  constructor(
    private readonly scene: ScriptScene,
    private readonly o: CoverageOptions,
  ) {
    this.style = STYLES[o.style ?? 'CLASSIC'];
    this.pace = paceIn(o);
    this.cast = scene.characters.filter((n) => !scene.voices.includes(n));
    this.presence = presenceOf(scene);
    const weight = new Map(this.cast.map((n) => [n, 0]));
    const add = (n: string, w: number) => weight.has(n) && weight.set(n, weight.get(n)! + w);
    for (const l of scene.lines) for (const n of l.who) add(n, 2);
    for (const b of scene.beats) for (const n of [b.by, ...b.others]) if (n) add(n, 1);
    // the two with the most to do, in the order they come in
    const two = [...this.cast].sort((a, b) => weight.get(b)! - weight.get(a)!).slice(0, 2);
    this.two = this.cast.filter((n) => two.includes(n));
  }

  /** Those who are there now: nobody is seen before they come in, or after they went. */
  private get seen(): string[] {
    const there = this.presence.at(this.moment);
    return this.cast.filter((n) => there.has(n));
  }

  /** The two of the scene, as far as they are there. */
  private get pair(): string[] {
    const there = this.presence.at(this.moment);
    return this.two.filter((n) => there.has(n));
  }

  plan(): CoverageShot[] {
    const { scene } = this;
    let from = this.open();
    for (; from < scene.parts.length; from++) {
      const p = scene.parts[from];
      const next = scene.parts[from + 1];
      this.moment = from;
      if (p.type === 'LINE')
        this.say(p.line, next?.type === 'LINE' ? next.line : null, next?.type === 'BEAT' ? next.beat : null);
      else this.act(p.beat, next?.type === 'BEAT' ? next.beat : null);
    }
    this.close();
    this.vary();
    return this.shots.map((d) => this.finish(d));
  }

  private get cur(): Draft | undefined {
    return this.shots[this.shots.length - 1];
  }

  /** Whether a shot shows several people at once. */
  private both(d: Draft): boolean {
    if (d.purpose === 'TWO_SHOT' || d.purpose === 'MASTER') return true;
    return d.who.length > 1 && !['OVER_SHOULDER', 'POV', 'INSERT'].includes(d.purpose);
  }

  private silent(seconds: number): number {
    return (seconds * this.style.silent) / this.pace;
  }

  private cut(d: Pick<Draft, 'purpose' | 'framing'> & Partial<Draft>): Draft {
    const s = this.style;
    const draft: Draft = {
      angle: 'toward',
      height: 'eye',
      move: s.moves[d.purpose] ?? 'locked_off',
      who: [],
      what: '',
      text: '',
      seconds: 0,
      lines: [],
      beats: [],
      transition: null,
      caption: '',
      t: 0,
      paragraph: -1,
      ...d,
    };
    if (this.caption) {
      draft.caption = this.caption;
      this.caption = '';
    }
    this.shots.push(draft);
    if (COVERS[draft.framing] >= 1.9 || this.both(draft)) this.tight = 0;
    else this.tight++;
    return draft;
  }

  private tell(d: Draft, text: string): void {
    if (text && !d.text.includes(text)) d.text += `${d.text ? ' ' : ''}${text}`;
  }

  /** Gives the beat of the moment so many seconds of a shot. */
  private spend(d: Draft, seconds: number): void {
    if (this.now >= 0) d.beats.push({ beat: this.now, at: d.t, length: seconds });
    d.t += seconds;
  }

  // -------------------------------------------------------------------------- the opening

  /** The first pictures: the place when it is new, with what the script says of it. Gives the next part. */
  private open(): number {
    const { scene, style } = this;
    const before = this.o.before;
    const same = !!before && before.place === scene.place && before.int_ext === scene.int_ext;
    const newTime = !!before && !!scene.daytime && before.daytime !== scene.daytime;
    const parts = scene.parts;
    let i = 0;
    // what is told of the place before anybody does anything
    while (i < parts.length) {
      const p = parts[i];
      if (p.type !== 'BEAT' || p.beat.by || p.beat.others.length || p.beat.camera || p.beat.super) break;
      if (p.beat.kind !== 'STATE' && p.beat.kind !== 'MOVE') break;
      i++;
    }
    const lead = parts.slice(0, i).map((p) => (p as { beat: ScriptBeat }).beat);
    this.now = lead.length ? -1 : this.scene.beats.indexOf((parts[i] as { beat: ScriptBeat })?.beat);
    const first = parts[i];
    const hint = first?.type === 'BEAT' ? first.beat.camera : null;
    // the script opens with a picture of its own: 'CLOSE ON a hand'
    if (!lead.length && hint?.framing && COVERS[hint.framing] < 2) return i;
    const outside = scene.int_ext !== 'INT';
    if (same && !newTime) {
      if (!lead.length) return 0;
      const d = this.cut({
        purpose: 'MASTER',
        framing: 'wide',
        angle: 'front',
        who: [...this.seen],
        what: scene.place,
      });
      return this.lead(d, lead, i);
    }
    // a short scene does not stop for its place: the first action is seen in it
    if (!lead.length && scene.seconds < 7 && first?.type === 'BEAT' && first.beat.by) {
      const b = first.beat;
      const d = this.cut({
        purpose: 'ESTABLISH',
        framing: 'wide',
        angle: 'front',
        what: scene.place,
        move: this.moveOf(b),
      });
      this.show(d, b);
      if (b.super) this.write(b.super);
      return 1;
    }
    const d = this.cut({
      purpose: 'ESTABLISH',
      framing: outside ? 'extreme_wide' : 'wide',
      angle: 'front',
      height: outside || style.moves.ESTABLISH === 'crane_down' ? 'high' : 'eye',
      what: scene.place,
    });
    return this.lead(d, lead, i);
  }

  /** Lays what is told of a place over its first picture, and the last of it over details. */
  private lead(d: Draft, lead: readonly ScriptBeat[], next: number): number {
    lead.forEach((b, k) => {
      this.now = this.scene.beats.indexOf(b);
      const detail = k > 0 && this.style.inserts > 0 && !!b.subject && !WEATHER.test(b.subject);
      // one picture of the place, then what is in it
      if (detail && (k === lead.length - 1 || this.style.inserts > 1)) this.insert(b.subject, b);
      else if (this.cur === d) {
        this.spend(d, this.silent(k ? b.seconds * 0.7 : b.seconds));
        this.tell(d, b.text);
      } else this.insert(b.subject || this.scene.place, b);
    });
    return next;
  }

  // -------------------------------------------------------------------------- what is said

  /** Whom a line is said to: who spoke last, else who answers, else the other of the two. */
  private listener(line: ScriptLine): string {
    const { lines } = this.scene;
    const other = (l: ScriptLine | undefined) =>
      l && !l.off ? l.who.find((n) => !line.who.includes(n) && this.seen.includes(n)) : undefined;
    // somebody is called by name
    const called = this.seen.find(
      (n) => !line.who.includes(n) && new RegExp(`\\b${escape(lastWord(n))}\\b`, 'i').test(line.text),
    );
    if (called) return called;
    for (let i = line.index - 1; i >= 0; i--) if (other(lines[i])) return other(lines[i])!;
    for (let i = line.index + 1; i < lines.length; i++) if (other(lines[i])) return other(lines[i])!;
    return this.pair.find((n) => !line.who.includes(n)) ?? this.seen.find((n) => !line.who.includes(n)) ?? '';
  }

  /** How close a line is seen: 0 both, 1 over the shoulder, 2 the head and shoulders, 3 the face. */
  private closeness(line: ScriptLine): number {
    const n = this.scene.lines.length;
    const progress = n > 1 ? line.index / (n - 1) : 0.6;
    let v = progress * 2.6 + this.style.close;
    if (QUIET.test(line.parenthetical)) v += 0.7;
    if (LOUD.test(line.parenthetical)) v -= 0.6;
    // a short scene has no time to come all the way
    return Math.max(0, Math.min(3, v, 0.9 + 0.45 * n + this.style.close));
  }

  private say(line: ScriptLine, next: ScriptLine | null, beat: ScriptBeat | null): void {
    const { style, cur } = this;
    const speakers = line.who.filter((n) => this.seen.includes(n));
    this.looking = '';
    if (line.off || !speakers.length) return this.over(line);
    const speaker = speakers[0];
    const other = this.listener(line);
    const turn = this.lastSpeaker !== speaker;
    this.lastSpeaker = speaker;

    if (line.dual && cur?.lines.length) {
      // two at once: both are seen
      const with_ = cur.lines[cur.lines.length - 1];
      cur.lines.push({ ...this.part(line, line.text, 0, line.seconds), at: with_.at });
      cur.t = Math.max(cur.t, with_.at + line.seconds);
      if (!this.both(cur) && cur.lines.length < 3)
        Object.assign(cur, {
          purpose: 'TWO_SHOT',
          framing: 'medium',
          angle: 'front',
          who: this.together(speaker, other),
        });
      return;
    }

    const main = cur ? this.main(cur) : '';
    const level = this.closeness(line);
    if (cur && !this.stale(cur)) {
      const fits = cur.t + line.seconds;
      const seesBoth =
        this.both(cur) && speakers.every((n) => cur.who.includes(n)) && COVERS[cur.framing] < 5;
      // both are in the picture: it holds while the words are short
      if (seesBoth && fits <= style.both && (level < 0.9 || line.seconds < 1.2)) return this.speak(cur, line);
      // the same one goes on speaking
      if (main === speaker && COVERS[cur.framing] <= 2.1 && cur.purpose !== 'ESTABLISH') {
        if (line.pause && other && style.reactions && cur.lines.length) {
          // a pause: who listens, and back, closer
          this.react(other, line.pause + 0.4);
          const d = this.single(speaker, Math.min(3, level + 1));
          return this.speak(d, line);
        }
        if (fits <= style.split + 2.5) return this.speak(cur, line);
      }
    }

    let d: Draft;
    if (
      speakers.length > 1 ||
      (other && (level < 0.7 || (this.tight >= style.again && line.seconds < style.split)))
    )
      d = this.cut({
        purpose: 'TWO_SHOT',
        // it opens wide the first time, and to breathe
        framing: this.tight >= style.again || this.style.close < -0.3 ? 'full' : 'medium',
        angle: 'front',
        who: speakers.length > 1 ? speakers : this.together(speaker, other),
      });
    else if (other && level < 1.6)
      d = this.cut({
        purpose: 'OVER_SHOULDER',
        framing: 'over_shoulder',
        angle: 'over_shoulder',
        who: [other, speaker],
      });
    else d = this.single(speaker, level);

    // a long line is cut to the one who hears it
    if (line.seconds > style.split && other && style.reactions) this.split(d, line, speaker, other, level);
    else this.speak(d, line, turn);

    // the last word of an exchange lands on who heard it
    const answered = next && next.who.some((n) => n !== speaker) && !next.off;
    const does = beat && (beat.by === other || beat.by === speaker || beat.others.includes(other));
    if (other && !answered && !does && !next && beat && style.reactions === 2) this.react(other, 1);
    if (other && answered && style.reactions === 2 && /\?$/.test(line.text) && this.cur) this.cur.t += 0.4;
  }

  /** The two people of a shot, in the order they stand in the scene's pair. */
  private together(a: string, b: string): string[] {
    const order = this.seen.filter((n) => n === a || n === b);
    return order.length > 1 ? order : [a];
  }

  private main(d: Draft): string {
    return mainFigure(d);
  }

  /** Whether a shot is over: it has been on long enough. */
  private stale(d: Draft): boolean {
    return d.t > this.style.take + 3;
  }

  private single(name: string, level: number): Draft {
    const framing: DeskFraming = level < 2.35 ? 'medium_close' : 'close_up';
    return this.cut({ purpose: 'SINGLE', framing, who: [name] });
  }

  private part(line: ScriptLine, text: string, skip: number, length: number): PlannedLine {
    return { line: line.index, speaker: line.speaker, text, at: 0, length, skip };
  }

  private speak(d: Draft, line: ScriptLine, turn = false): void {
    const wait = d.lines.length || d.t > 0 ? (turn ? 0.25 : 0.12) : LINE_HEAD_S;
    const at = d.t + (wait + line.pause) / Math.sqrt(this.pace);
    d.lines.push({ ...this.part(line, line.text, 0, line.seconds), at });
    d.t = at + line.seconds;
  }

  /** Who listens, silent. */
  private react(name: string, seconds: number): Draft {
    const d = this.cut({
      purpose: 'REACTION',
      framing: this.cur && COVERS[this.cur.framing] < 0.6 ? 'close_up' : 'medium_close',
      who: [name],
    });
    d.t = this.silent(seconds);
    d.text = `${name} listens.`;
    return d;
  }

  /** A long line over several pictures: who speaks, who listens, who speaks. */
  private split(d: Draft, line: ScriptLine, speaker: string, other: string, level: number): void {
    const parts = lineSentences(line.text);
    const all = parts.reduce((n, p) => n + p.length, 0) || 1;
    const groups: { text: string; seconds: number }[] = [];
    // stretches of at least two seconds that end where a sentence ends
    for (const p of parts) {
      const seconds = (line.seconds * p.length) / all;
      const g = groups[groups.length - 1];
      if (g && (g.seconds < 2.2 || seconds < 1.1)) {
        g.text += ` ${p}`;
        g.seconds += seconds;
      } else groups.push({ text: p, seconds });
    }
    let skip = 0;
    let shot = d;
    groups.forEach((g, i) => {
      if (i) {
        const hears = i % 2 === 1;
        shot = hears
          ? this.cut({
              purpose: 'REACTION',
              framing: 'medium_close',
              who: [other],
              text: `${other} listens.`,
            })
          : this.single(speaker, Math.min(3, level + 0.8));
      }
      const at = i ? 0 : LINE_HEAD_S + line.pause;
      shot.lines.push({ ...this.part(line, g.text, skip, g.seconds), at });
      shot.t = at + g.seconds;
      skip += g.seconds;
    });
  }

  /** A voice from off: it lies over what is seen, or over who hears it. */
  private over(line: ScriptLine): void {
    const cur = this.cur;
    const hears = this.pair.find((n) => !line.who.includes(n)) ?? this.seen[0];
    const room =
      cur && !this.stale(cur) && cur.t + line.seconds <= Math.max(this.style.take, 4) && !cur.lines.length;
    if (room && (cur.purpose !== 'INSERT' || line.seconds < 2)) return this.speak(cur, line, true);
    const d = hears
      ? this.cut({ purpose: 'REACTION', framing: 'medium_close', who: [hears] })
      : this.cut({ purpose: 'MASTER', framing: 'wide', angle: 'front', what: this.scene.place });
    if (hears) d.text = `${hears} hears it.`;
    this.speak(d, line);
  }

  // -------------------------------------------------------------------------- what is done

  /** A text on the picture there is; one that has its text leaves it to the next. */
  private write(text: string): void {
    const cur = this.cur;
    if (cur && !cur.caption) {
      cur.caption = text;
      // it has to be read
      cur.t = Math.max(cur.t, captionSeconds(text));
    } else this.caption = captionLines(this.caption, text);
  }

  private act(b: ScriptBeat, next: ScriptBeat | null): void {
    const { style } = this;
    this.now = this.scene.beats.indexOf(b);
    const looked = this.looking;
    this.looking = '';
    if (b.super && !b.seconds) return this.write(b.super);
    if (b.camera?.framing || b.camera?.pov) this.asked(b);
    else if (!b.by) this.happens(b, looked);
    else {
      const two = style.close < -0.3 || !this.seen.includes(b.by) ? null : partWay(b, this.arrival());
      if (two && this.silent(Math.min(two.way.seconds, two.then.seconds)) >= TWO_PICTURES_S / 2) {
        this.does(two.way);
        this.does(two.then, true);
        if (two.then.kind === 'LOOK') this.looks(two.then, next);
      } else this.does(b);
    }
    if (b.super) this.write(b.super);
    if (b.by) this.held = b.object;
    if (b.by && b.kinds.includes('LOOK') && b.kind === 'LOOK') this.looks(b, next);

    // things in capitals are seen close once, when nobody is running with them
    for (const t of b.things)
      if (!this.shown.has(lastWord(t)) && !this.pending.includes(t)) this.pending.push(t);
    if (style.inserts && b.kind !== 'MOVE' && b.kind !== 'ENTER' && b.kind !== 'EXIT') {
      const about = `${b.text} ${b.object}`.toLowerCase();
      const now = this.pending.filter((t) => about.includes(lastWord(t)));
      this.pending = this.pending.filter((t) => !now.includes(t));
      for (const t of now) if (!this.shown.has(lastWord(t))) this.insert(t, null);
      if (
        !now.length &&
        style.inserts === 2 &&
        b.by &&
        b.kind === 'HANDLE' &&
        b.object &&
        !this.shown.has(lastWord(b.object))
      )
        this.insert(b.object, null);
    }
  }

  /** How the camera goes with an action. */
  private moveOf(b: ScriptBeat): DeskMove {
    if (b.camera?.move) return b.camera.move;
    // also who goes over to do something there
    if (b.kind === 'MOVE' || b.kinds.includes('MOVE')) return this.style.moves.WALK ?? 'locked_off';
    return this.style.moves.ACTION ?? 'locked_off';
  }

  /** When somebody is where the sentence of the moment has them go, in its seconds, where that is known. */
  private arrival(): number | undefined {
    const s = this.o.ways?.get(this.now);
    return s === undefined ? undefined : (s * this.pace) / this.style.silent;
  }

  /** Shows an action in a shot. */
  private show(d: Draft, b: ScriptBeat, share = 1): void {
    this.spend(d, this.silent(b.seconds * share));
    d.paragraph = b.paragraph;
    // a picture of the place is about those who do something in it
    if (d.purpose === 'ESTABLISH')
      for (const n of [b.by, ...b.with, ...b.others])
        if (n && this.seen.includes(n) && !d.who.includes(n)) d.who.push(n);
    this.tell(d, b.text);
  }

  /** The script says itself how it wants to see this. */
  private asked(b: ScriptBeat): void {
    const c = b.camera!;
    const things = b.things.length ? b.things : [b.object || b.subject].filter(Boolean);
    const who = [b.by, ...b.others].filter((n): n is string => !!n && this.seen.includes(n));
    if (c.pov) {
      const d = this.cut({
        purpose: 'POV',
        framing: 'pov',
        angle: 'pov',
        who: who.slice(0, 1),
        what: things[0] ?? '',
      });
      return this.show(d, b);
    }
    const framing = c.framing!;
    const near = COVERS[framing] < 0.5 && (!who.length || !b.by);
    const d = near
      ? this.cut({
          purpose: 'INSERT',
          framing: 'insert',
          angle: 'front',
          height: c.height ?? 'high',
          what: things[0] ?? '',
        })
      : this.cut({
          purpose: who.length > 1 && COVERS[framing] > 1 ? 'MASTER' : 'ACTION',
          framing,
          angle: who.length > 1 ? 'front' : 'toward',
          who,
          what: who.length ? '' : (things[0] ?? this.scene.place),
        });
    if (c.height) d.height = c.height;
    d.move = c.move ?? (b.kind === 'MOVE' && b.by ? this.moveOf(b) : d.move);
    if (near) for (const t of b.things) this.shown.add(lastWord(t));
    this.show(d, b);
  }

  /** Somebody does something; `anew`: in a picture of its own. */
  private does(b: ScriptBeat, anew = false): void {
    const { style, cur } = this;
    const by = b.by!;
    const others = b.others.filter((n) => this.seen.includes(n));
    if (!this.seen.includes(by)) return this.happens({ ...b, by: null, subject: by }, '');
    // the widest any part of it needs
    const needs = b.kinds.map((k) => NEEDS[k]).sort((x, y) => COVERS[y.framing] - COVERS[x.framing])[0];
    // everybody who does it is seen doing it
    const crew = this.seen.filter((n) => n === by || b.with.includes(n));
    // what goes from one to the other shows both, and all of its way when it is thrown
    const goes = b.deeds.filter((d) => d.kind === 'HANDLE' && others.includes(passesWith(d) ?? ''));
    const other = goes.length > 0 ? passesWith(goes[0])! : others[0];
    const together =
      crew.length > 1 ||
      b.kind === 'TOUCH' ||
      goes.length > 0 ||
      (others.length > 0 && ['LOOK', 'WAIT', 'MOVE', 'ENTER'].includes(b.kind));
    // whoever comes in is not to be seen appearing: the picture is cut to them
    const comes = [by, ...b.with].some((n) => b.deeds.some((d) => this.presence.passage(n, d) === 'IN'));
    const goesOn = !anew && !!cur && !(comes && cur.t > 0.1) && !this.stale(cur);
    if (goesOn && cur.t + this.silent(b.seconds) <= style.take) {
      const shows =
        cur.purpose === 'ESTABLISH'
          ? // the first thing done in a place is seen in it; the next ones only where all plays in wide pictures
            !cur.who.length || style.close < -0.3
          : together
            ? this.both(cur) && (crew.length > 1 ? crew : [by, ...others]).every((n) => cur.who.includes(n))
            : this.both(cur)
              ? cur.who.includes(by)
              : this.main(cur) === by && cur.purpose !== 'POV';
      const fits = b.kinds.every((k) => NEEDS[k].fits.includes(cur.framing));
      const soon = cur.t < 2.2 || b.kind === 'STATE' || b.kind === 'WAIT';
      if (shows && fits && (cur.paragraph === b.paragraph || soon)) return this.show(cur, b);
    }
    if (b.kind === 'WAIT' && others.length && crew.length < 3)
      return this.show(
        // nobody speaks: the distance between them tells it
        this.cut({ purpose: 'TWO_SHOT', framing: 'full', angle: 'front', who: this.together(by, other) }),
        b,
      );
    let framing = needs.framing;
    // the same one again: a different size than before
    if (cur && this.main(cur) === by && !together && nearSize(cur.framing, framing)) {
      const [at, step] = [LADDER.indexOf(framing), COVERS[framing] > 1.5 ? 1 : -1];
      framing = [LADDER[at + step], LADDER[at - step]].find((f) => needs.fits.includes(f)) ?? framing;
    }
    if (this.style.close < -0.3 && framing === 'medium') framing = 'full';
    if (goes.some((d) => THROWS.test(d.verb)) && COVERS[framing] < COVERS.full) framing = 'full';
    // three and more need room, two not less than to the waist
    if (crew.length > 1 && COVERS[framing] < 1.2) framing = 'medium';
    if (crew.length > 2 && COVERS[framing] < 2) framing = 'full';
    const d = this.cut({
      purpose:
        crew.length > 2
          ? 'MASTER'
          : together
            ? 'TWO_SHOT'
            : b.kind === 'FACE' || b.kind === 'LOOK'
              ? 'REACTION'
              : 'ACTION',
      framing,
      angle: together || b.kind === 'ENTER' ? 'front' : b.kind === 'EXIT' ? 'back' : 'toward',
      height: b.kind === 'MOVE' || b.kind === 'IMPACT' ? style.height : 'eye',
      who: crew.length > 1 ? crew : together ? this.together(by, other) : [by],
    });
    d.move = b.kind === 'FACE' || b.kind === 'LOOK' ? d.move : this.moveOf(b);
    this.show(d, b);
  }

  /** Something happens that nobody does: the place, a thing, a sound. */
  private happens(b: ScriptBeat, looked: string): void {
    const { style, cur } = this;
    const others = b.others.filter((n) => this.seen.includes(n));
    // it tells of whom we see: no other picture, and little more time
    if (
      cur &&
      others.length &&
      others.every((n) => cur.who.includes(n)) &&
      b.kind === 'STATE' &&
      !b.things.length
    )
      return this.show(cur, b, 0.5);
    // … or of what they hold: 'Mira lifts the lamp. The wind blows its flame out.'
    if (cur && b.about && b.about === this.held && cur.t + this.silent(b.seconds) <= style.take)
      return this.show(cur, b);
    // or goes on about what we see
    if (
      cur &&
      cur.what &&
      b.subject &&
      lastWord(cur.what) === lastWord(b.subject) &&
      cur.t + b.seconds <= style.take
    )
      return this.show(cur, b);
    const what = b.things[0] ?? (b.subject || b.object);
    if (looked && what) {
      const far = this.through || this.isFar(what) || FAR.test(b.text);
      const d = far
        ? this.cut({ purpose: 'POV', framing: 'pov', angle: 'pov', who: [looked], what: lower(what) })
        : this.cut({
            purpose: 'INSERT',
            framing: 'insert',
            angle: 'front',
            height: 'high',
            what: lower(what),
          });
      this.shown.add(lastWord(what));
      return this.show(d, b);
    }
    const thing = b.things[0] ?? b.subject;
    // 'A firefly drifts past her face': she and the firefly
    if (thing && b.near && this.seen.includes(b.near.name) && b.kind !== 'SOUND') {
      const framing = b.near.part === 'FACE' ? 'medium_close' : 'medium';
      const d = this.cut({ purpose: 'REACTION', framing, who: [b.near.name], what: lower(thing) });
      for (const t of [thing, ...b.things]) this.shown.add(lastWord(t));
      return this.show(d, b);
    }
    // 'It rises between them': both, and it
    if (thing && others.length > 1 && AMONG.test(b.text) && b.kind !== 'SOUND') {
      const d = this.cut({
        purpose: others.length > 2 ? 'MASTER' : 'TWO_SHOT',
        framing: 'full',
        angle: 'front',
        who: others,
        what: lower(thing),
      });
      for (const t of [thing, ...b.things]) this.shown.add(lastWord(t));
      return this.show(d, b);
    }
    if (b.kind === 'SOUND' || (b.sounds.length && b.kind !== 'MOVE')) {
      // a thing that sounds is seen, a sound from afar is heard by somebody
      const far = /\b(?:far|distant|outside|somewhere|off|away|behind)\b/i.test(b.text);
      if (!far && b.subject && style.inserts) return void this.insert(b.subject, b);
      if (this.seen.length) {
        const d = this.cut({
          purpose: 'REACTION',
          framing: this.seen.length > 1 ? 'medium' : 'medium_close',
          angle: this.seen.length > 1 ? 'front' : 'toward',
          who: this.pair.length ? [...this.pair] : [this.seen[0]],
        });
        return this.show(d, b);
      }
    }
    if (b.kind === 'IMPACT' && b.subject) {
      const d = this.cut({ purpose: 'ACTION', framing: 'medium', angle: 'front', what: lower(b.subject) });
      return this.show(d, b);
    }
    if (b.kind === 'MOVE' && b.subject) {
      const d = this.cut({ purpose: 'ACTION', framing: 'wide', angle: 'front', what: lower(b.subject) });
      return this.show(d, b);
    }
    const place = !b.subject || WEATHER.test(b.subject);
    if (!place && style.inserts) return void this.insert(b.things[0] ?? b.subject, b);
    if (b.things.length && style.inserts) return void this.insert(b.things[0], b);
    if (cur && (COVERS[cur.framing] > 2 || cur.t < 1.2) && cur.t + this.silent(b.seconds) <= style.take)
      return this.show(cur, b);
    const d = this.cut({
      purpose: 'MASTER',
      framing: 'wide',
      angle: 'front',
      who: [...this.seen],
      what: this.scene.place,
    });
    this.show(d, b);
  }

  /** After a look: what is looked at, unless the script tells of it itself. */
  private looks(b: ScriptBeat, next: ScriptBeat | null): void {
    const { style } = this;
    if (next && !next.by && next.kind !== 'SOUND' && !next.super) {
      this.looking = b.by!;
      this.through = OUTLOOK.test(b.object);
      return;
    }
    if (!style.inserts || !b.object || b.others.some((n) => lastWord(n) === lastWord(b.object))) return;
    if (/^(?:nothing|nowhere|anywhere|each|one another|away|back|up|down)\b/i.test(b.object)) return;
    // at a person who has no name here: they are in the picture already
    if (/\b(?:him|her|them|man|woman|boy|girl)\b/i.test(b.object)) return;
    if (this.isFar(b.object)) {
      const d = this.cut({
        purpose: 'POV',
        framing: 'pov',
        angle: 'pov',
        who: [b.by!],
        what: lower(b.object),
      });
      d.t = this.silent(1.4);
      d.text = `What ${b.by} sees: ${lower(b.object)}.`;
    } else this.insert(b.object, null);
  }

  /** Whether a thing is seen with the eyes of who looks at it, not close: it is far away, or a building. */
  private isFar(what: string): boolean {
    return FAR.test(what) || COVERS[this.o.sizeOf?.(what) ?? 'insert'] > 2;
  }

  private insert(what: string, b: ScriptBeat | null): Draft {
    const thing = lower(what);
    this.shown.add(lastWord(what));
    const framing = this.o.sizeOf?.(what) ?? 'insert';
    const d = this.cut({ purpose: 'INSERT', framing, angle: 'front', height: 'high', what: thing });
    if (b) this.show(d, b);
    else {
      d.t = this.silent(1.3);
      d.text = `Close on ${thing}.`;
    }
    return d;
  }

  // -------------------------------------------------------------------------- the end

  private close(): void {
    const { style, scene } = this;
    const last = scene.parts[scene.parts.length - 1];
    if (last?.type === 'LINE' && style.reactions && scene.lines.length > 2 && !last.line.off) {
      const other = this.listener(last.line);
      if (other && this.cur && this.main(this.cur) !== other && !this.both(this.cur)) this.react(other, 1.5);
    }
    const cur = this.cur;
    if (!cur) return;
    cur.t += this.silent(style.end * (this.o.last ? 2 : 1));
    // nobody's eyes move back through their own head, and who goes somewhere is not left behind
    const follows = cur.move === style.moves.WALK;
    if (this.o.last && COVERS[cur.framing] > 1 && cur.purpose !== 'POV' && !follows)
      cur.move = style.moves.LAST ?? cur.move;
    // the closest picture of the scene is the one it all came to
    const faces = this.shots.filter((d) => d.framing === 'close_up' && d.lines.length && d.t > 2);
    const peak = faces[faces.length - 1];
    if (peak && style.moves.CLOSE && peak !== cur) peak.move = style.moves.CLOSE;
    cur.caption = captionLines(cur.caption, this.caption);
  }

  /** Neighbours that look alike: they become one, or one of them another size. */
  private vary(): void {
    const { shots } = this;
    for (let i = 1; i < shots.length; i++) {
      const a = shots[i - 1];
      const b = shots[i];
      const same =
        a.purpose !== 'INSERT' &&
        b.purpose !== 'INSERT' &&
        a.who.length > 0 &&
        this.main(a) === this.main(b) &&
        this.both(a) === this.both(b) &&
        a.purpose !== 'POV' &&
        b.purpose !== 'POV';
      if (!same || !nearSize(a.framing, b.framing)) continue;
      const over = a.purpose === 'OVER_SHOULDER' || b.purpose === 'OVER_SHOULDER';
      if (!over && a.t + b.t <= this.style.take && !b.caption) {
        // the same picture twice is one shot
        for (const l of b.lines) a.lines.push({ ...l, at: l.at + a.t });
        for (const x of b.beats) a.beats.push({ ...x, at: x.at + a.t });
        a.t += b.t;
        if (b.text && !b.text.endsWith('listens.')) this.tell(a, b.text);
        shots.splice(i--, 1);
        continue;
      }
      const turn = b.purpose === 'OVER_SHOULDER' ? a : b;
      if (turn.purpose === 'OVER_SHOULDER') continue;
      const next = shots[i + 1];
      const other = turn === b ? a : b;
      // one that differs from the shot after as well, when there is one
      const after = turn === b && next?.who.length && this.main(next) === this.main(b) ? next : null;
      const pick = otherSize(turn, other.framing, after?.framing ?? null);
      if (pick) turn.framing = pick;
      else turn.angle = other.angle === 'front' ? 'toward' : 'front';
    }
  }

  private finish(d: Draft): CoverageShot {
    const { t, paragraph: _paragraph, ...shot } = d;
    const slow = Math.sqrt(this.pace);
    const end = Math.max(0, ...d.lines.map((l) => l.at + l.length));
    // a line that goes on in the next shot is not held up by this one's end
    const goesOn = this.shots[this.shots.indexOf(d) + 1]?.lines[0]?.skip;
    const tail = d.lines.length && !goesOn ? LINE_TAIL_S / slow : 0;
    // what somebody sees from afar takes as long as the thing's own picture
    const size = d.purpose === 'POV' && d.what ? this.o.sizeOf?.(d.what) : null;
    const eye = Math.max(READ_SECONDS[d.framing], size ? 0.75 * READ_SECONDS[size] : 0);
    const read = goesOn || d.lines.some((l) => l.skip) ? 0 : eye / slow;
    shot.seconds = Math.max(
      Math.min(Math.max(t, captionSeconds(d.caption)), LONG_SHOT_S),
      end + tail,
      read * (d.purpose === 'ESTABLISH' ? Math.sqrt(this.style.silent) : 1),
    );
    // what a long picture has no time for is not seen
    shot.beats = d.beats.flatMap((b) => {
      const at = Math.min(b.at, shot.seconds);
      const length = Math.min(b.length, shot.seconds - at);
      return length > 0 ? [{ ...b, at, length }] : [];
    });
    const said = shot.lines.map((l) => `${l.speaker}: “${l.text}”`).join(' ');
    shot.text = [d.text || (d.lines.length ? '' : d.what), said].filter(Boolean).join(' ').trim();
    return shot;
  }
}

/**
 * Gives sentences of a scene, by their place among them, so many seconds more in the last shot that shows them;
 * what comes after them in it moves.
 */
export function giveTime(plan: readonly CoverageShot[], more: ReadonlyMap<number, number>): CoverageShot[] {
  const out = plan.map((p) => ({
    ...p,
    beats: p.beats.map((b) => ({ ...b })),
    lines: p.lines.map((l) => ({ ...l })),
  }));
  for (const [beat, seconds] of more) {
    const shot = [...out].reverse().find((p) => p.beats.some((b) => b.beat === beat));
    const own = shot?.beats.find((b) => b.beat === beat);
    if (!shot || !own) continue;
    const end = own.at + own.length - 0.05;
    for (const x of [...shot.beats, ...shot.lines]) if (x !== own && x.at >= end) x.at += seconds;
    own.length += seconds;
    shot.seconds += seconds;
  }
  return out;
}

/** Sizes an eye takes for the same: less than a third apart. */
export function nearSize(a: DeskFraming, b: DeskFraming): boolean {
  const [x, y] = [COVERS[a], COVERS[b]];
  return Math.min(x, y) / Math.max(x, y) > 0.7;
}

/** Whom a shot is of: over a shoulder the one who is seen, else the first. */
export const mainFigure = (d: { purpose: string; who: readonly string[] }): string =>
  (d.purpose === 'OVER_SHOULDER' ? d.who[1] : d.who[0]) ?? '';

/**
 * Another size for a picture that looks like the one `beside` it: closer for who speaks or listens, wider for who does
 * something; where it can be, other than the one `after` it too. Undefined when there is none.
 */
export function otherSize(
  d: Pick<CoverageShot, 'framing' | 'purpose' | 'lines'>,
  beside: DeskFraming,
  after: DeskFraming | null,
): DeskFraming | undefined {
  const step = LADDER.indexOf(d.framing);
  const wants = d.lines.length || d.purpose === 'REACTION' ? [1, -1, 2] : [-1, 1, -2];
  const sizes = wants
    .map((k) => LADDER[step + k])
    .filter((f) => f && f !== 'extreme_wide' && f !== 'extreme_close_up' && !nearSize(f, beside));
  return sizes.find((f) => !after || !nearSize(f, after)) ?? sizes[0];
}

/** Whether what somebody does can be seen in a picture of a size, or in one a step closer or wider. */
export function seenInSize(framing: DeskFraming, kinds: readonly ActKind[]): boolean {
  const at = LADDER.indexOf(framing);
  return kinds.every((k) =>
    NEEDS[k].fits.some((f) => f === framing || (at >= 0 && Math.abs(LADDER.indexOf(f) - at) <= 1)),
  );
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A line's sentences; one long sentence at its commas. */
export function lineSentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?…]["”'’)]*)\s+/).filter(Boolean);
  return parts.length > 1 ? parts : text.split(/(?<=[,;:–—])\s+/).filter(Boolean);
}

/** A text over so many pictures, by the share each of them has of it; cut where a sentence ends. */
export function portions(text: string, shares: readonly number[]): string[] {
  if (shares.length < 2) return [text];
  const sentences = lineSentences(text);
  const units = sentences.length < shares.length ? text.split(/\s+/).filter(Boolean) : sentences;
  const letters = units.reduce((n, u) => n + u.length, 0) || 1;
  const all = shares.reduce((a, b) => a + b, 0) || 1;
  const out = shares.map(() => [] as string[]);
  let done = 0;
  for (const u of units) {
    const middle = (done + u.length / 2) / letters;
    let k = 0;
    for (let edge = shares[0] / all; k < shares.length - 1 && middle >= edge;) edge += shares[++k] / all;
    out[k].push(u);
    done += u.length;
  }
  return out.map((x) => x.join(' '));
}

/** What a script's transition means for the cut; null for a plain one. */
export function scriptTransition(text: string): CoverageShot['transition'] {
  const t = text.toUpperCase();
  const make = (type: TransitionType, seconds: number, c: number) => ({
    type,
    seconds,
    color: [c, c, c] as [number, number, number],
  });
  if (/WHITE/.test(t)) return make('DIP', 1.5, 1);
  if (/IRIS/.test(t)) return make('IRIS', 1.5, 0);
  if (/DISSOLVE|CROSS ?FADE|ÜBERBLENDUNG/.test(t)) return make('DISSOLVE', 1, 0);
  if (/FADE|BLACK/.test(t)) return make('DIP', 1.5, 0);
  if (/WIPE/.test(t)) return make('WIPE', 1, 0);
  if (/WHIP/.test(t)) return make('WHIP', 0.5, 0);
  return null;
}

/** A scene whose sentences last in the plan as long as they take at least. */
function taking(scene: ScriptScene, takes: ReadonlyMap<number, number>, o: CoverageOptions): ScriptScene {
  const per = paceIn(o) / STYLES[o.style ?? 'CLASSIC'].silent;
  const beats = scene.beats.map((b, i) => {
    const seconds = Math.max(b.seconds, (takes.get(i) ?? 0) * per);
    return seconds === b.seconds ? b : { ...b, seconds };
  });
  const parts = scene.parts.map((p) =>
    p.type === 'BEAT' ? { ...p, beat: beats[scene.beats.indexOf(p.beat)] } : p,
  );
  return { ...scene, beats, parts };
}

/** Plans the shots of a scene. The same scene and options always give the same plan. */
export function planCoverage(scene: ScriptScene, o: CoverageOptions = {}): CoverageShot[] {
  const shots = new Planner(o.takes?.size ? taking(scene, o.takes, o) : scene, o).plan();
  const first = shots[0];
  if (first) {
    first.transition = scriptTransition(scene.transition);
    const before = o.before;
    // later in the same place, without a word about how: it dissolves
    if (
      !scene.transition &&
      before &&
      before.place === scene.place &&
      /\b(?:LATER|SPÄTER|PLUS TARD|MÁS TARDE)\b/.test(scene.time) &&
      o.style !== 'DYNAMIC'
    )
      first.transition = scriptTransition('DISSOLVE');
  }
  return shots;
}
