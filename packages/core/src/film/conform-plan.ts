import { DeskScene } from '../desk/layout';
import { getShots, MAX_SHOT_NAME, MAX_SHOTS } from '../desk/shots';
import { approvedMessage } from '../doc/approved';
import type { SceneDoc } from '../doc/scene-doc';
import type { DeskFraming, ShotApproval, ShotData, ShotFilmData, ShotPlan } from '../doc/types';
import type { FrameRange } from '../desk/brief/timeline';
import { spokenKey } from './breakdown';
import { framingShown, seenIn } from './camera-place';
import {
  LINE_HEAD_S,
  LINE_TAIL_S,
  LONG_SHOT_S,
  mainFigure,
  nearSize,
  otherSize,
  portions,
  READ_SECONDS,
  seenInSize,
  type CoverageShot,
  type CoverageStyle,
} from './coverage';
import { passesWith } from './going';
import { untouchedActing } from './perform';
import { shotStillness, stillFrames, whereStill, type ShotStillness, type TimeEdit } from './ripple';
import { sceneSpan } from './scene-keys';
import type { ScriptScene } from './scenes';
import {
  besideTitle,
  sceneChanges,
  strayTitle,
  titlePicture,
  type ScriptPartPlace,
  type SceneChanges,
  type ScriptChange,
} from './script-changes';
import { SceneVoices } from './script-lines';
import { scriptWords } from './script-words';
import { coverageOf } from './shots-from-script';
import { roleActor } from './stage-shots';
import { filmTimeline, type FilmTimeline } from './timeline';

/*
 * What is to be done to the shots of a scene whose script was rewritten (script-changes.ts), so that they show the
 * script of today and stay what they are: which get more time or less, which take a new line or action in, where new
 * shots go and what these show. Nothing is changed here; conform.ts does it, from the scene's end to its beginning, so
 * that every frame given here is right when its turn comes.
 */

/** A shot of the scene as it is. */
export interface ShotNow {
  shot: ShotData;
  film: ShotFilmData;
  plan: ShotPlan | null;
  /** Scene frames in a second of the film. */
  rate: number;
  approved: ShotApproval | null;
}

/** A new line or action in a shot, in scene frames: how long it is waited for, and how long it lasts. */
export interface ComesIn {
  part: ScriptChange;
  wait: number;
  length: number;
}

export type ConformStep = {
  /** The scene frame it is done at, and its turn among those at the same one. */
  at: number;
  turn: number;
} & (
  | {
      /** A line or an action gets frames, or its shot gives some of them back. */
      do: 'TIME';
      shot: string;
      part: ScriptChange;
      place: ScriptPartPlace;
      edit: TimeEdit | null;
      /** Scene frames it has then, and film frames of it that are heard in shots before. */
      length: number;
      skip: number;
    }
  | {
      /** New parts come into a shot after one of its frames; `rest`: frames after them, before what follows. */
      do: 'TAKE';
      shot: string;
      after: number;
      parts: ComesIn[];
      rest: number;
      /** What began with the shot, and begins after them now. */
      then: ScriptChange | null;
    }
  | {
      /** A silent shot has the line now, and gets `by` frames after one of its own, or gives some back. */
      do: 'FILL';
      shot: string;
      part: ComesIn;
      edit: TimeEdit | null;
    }
  | {
      /** New shots, behind one and before the other in time and in the cut; `split`: the frame `behind` is parted at. */
      do: 'MAKE';
      behind: string | null;
      before: string | null;
      after: number;
      split: number | null;
      /** The name of the second half. */
      rest: string;
      shots: CoverageShot[];
      names: string[];
      parts: ScriptChange[];
    }
);

/** The sound that says a line in the film. */
export interface LineVoice {
  strip: string;
  sound: string | null;
  /** Film frames, and scene frames. */
  start: number;
  length: number;
  from: number;
  to: number;
  /** Whether a person said it, and whether it has the words of today. */
  recorded: boolean;
  now: boolean;
}

/** What becomes of a rewritten scene. */
export interface ConformPlan {
  scene: ScriptScene;
  changes: SceneChanges;
  shots: ShotNow[];
  /** In the order they are to be done. */
  steps: ConformStep[];
  /** What is done about a part, in words. */
  does: Map<ScriptChange, string>;
  /** Parts nothing is done about, and why. */
  stays: Map<ScriptChange, string>;
  /** Shots of which nothing is left. */
  leftOver: ShotNow[];
  /** The words of today of a line over several shots, by its place; '': none are left for it. */
  words: Map<ScriptPartPlace, string>;
  voices: Map<ScriptChange, LineVoice>;
  /** The names of the shots a part is in then. */
  goes: Map<ScriptChange, string[]>;
  /** Seconds of the film that come in, or go (negative). */
  longer: number;
  /** What moves all through a shot whose time changes, by the shot: it goes on doing so over the new length. */
  through: Map<string, ReadonlyMap<string, string>>;
}

/** Times nobody misses (s): what words need more than they have, and what they leave. */
const LACKS_S = 0.1;
const LEAVES_S = 0.3;
/** Silence between two lines of one person, and of two (s). */
const SAME_S = 0.12;
const OTHER_S = 0.25;
/** How large somebody has to be seen to say something: standing, this share of the picture's height; in a long take. */
const SPEAKS_LARGE = 0.3;
const SPEAKS_IN_TAKE = 0.1;
/** Whose face is turned further from the lens than this (degrees) is not seen speaking. */
const FACES = 110;
/** Fewer frames than these are not worth a cut. */
const FEW = 3;

/** A shot that shares no more than this with its neighbour gives it up when something comes between them (s). */
export const OVERLAP_S = 1;

/** The smaller part of a shot that is on both at a scene frame and after it; null: it is not. */
export function overlapAt(
  s: Pick<ShotData, 'frame_start' | 'frame_end'>,
  after: number,
): { side: 'START' | 'END'; frames: number } | null {
  const [a, b] = [after - s.frame_start + 1, s.frame_end - after];
  if (a < 1 || b < 1) return null;
  return a <= b ? { side: 'START', frames: a } : { side: 'END', frames: b };
}

const last = <T>(list: readonly T[]): T => list[list.length - 1];
const lastWord = (s: string): string => scriptWords(s).pop()?.word.toLowerCase() ?? '';
const silentShot = (d: CoverageShot | undefined): boolean => !!d && !d.lines.length && !d.beats.length;
/** Pictures of a thing, and of what somebody sees. */
const ofThing = (purpose: string | undefined): boolean => purpose === 'INSERT' || purpose === 'POV';

/**
 * Names for shots between two others: '4-023' and '4-026' between '4-020' and '4-030', after the last one in steps of
 * ten; with a letter where no number is free.
 */
export function namesBetween(
  scene: string,
  before: string | null,
  after: string | null,
  count: number,
  taken: ReadonlySet<string>,
): string[] {
  const number = (name: string | null): number | null => {
    const m = name?.startsWith(`${scene}-`) ? /^(\d{1,6})$/.exec(name.slice(scene.length + 1)) : null;
    return m ? Number(m[1]) : null;
  };
  const [a, b] = [before === null ? 0 : number(before), number(after)];
  if (a !== null && (after === null || b !== null)) {
    const step = after === null ? 10 : (b! - a) / (count + 1);
    const names = Array.from(
      { length: count },
      (_x, i) => `${scene}-${String(Math.round(a + step * (i + 1))).padStart(3, '0')}`,
    );
    if (step >= 1 && new Set(names).size === count && !names.some((n) => taken.has(n))) return names;
  }
  const base = (before ?? after ?? scene).slice(0, MAX_SHOT_NAME - 3);
  const names: string[] = [];
  for (let i = 0; names.length < count; i++) {
    const name = `${base}${i >= 26 ? String.fromCharCode(97 + (Math.floor(i / 26) - 1)) : ''}${String.fromCharCode(97 + (i % 26))}`;
    if (!taken.has(name)) names.push(name);
  }
  return names;
}

/** What changes at a place of a part: scene frames that come in or go, those it has then, and the words of today there. */
interface PlaceTime {
  by: number;
  length: number;
  words?: string;
}

export interface ConformStyle {
  style: CoverageStyle;
  pace: number;
}

/** Finds out what becomes of a scene; null when its shots know nothing of the script, or it has none. */
export function planConform(
  doc: SceneDoc,
  all: readonly ScriptScene[],
  scene: ScriptScene,
  o: ConformStyle,
): ConformPlan | null {
  const changes = sceneChanges(doc, scene);
  return changes && new Planner(doc, all, scene, o, changes).plan();
}

class Planner {
  private readonly film: FilmTimeline;
  private readonly fps: number;
  private readonly shots: ShotNow[];
  private readonly byId: Map<string, ShotNow>;
  private readonly people: readonly string[];
  private readonly steps: ConformStep[] = [];
  private readonly does = new Map<ScriptChange, string>();
  private readonly stays = new Map<ScriptChange, string>();
  private readonly words = new Map<ScriptPartPlace, string>();
  private readonly voices = new Map<ScriptChange, LineVoice>();
  private readonly leftOver = new Set<ShotNow>();
  private readonly goes = new Map<ScriptChange, string[]>();
  private readonly through = new Map<string, ReadonlyMap<string, string>>();
  /** Words nobody says any more: what was done while they were said leaves its time. */
  private readonly unsaid: Set<string>;
  private longer = 0;
  /** Scene frames that come into a shot, or go. */
  private readonly grown = new Map<ShotNow, number>();
  private readonly stillness = new Map<ShotNow, ShotStillness>();
  private readonly names: Set<string>;
  private readonly approved: ReadonlyMap<string, ShotApproval>;
  private desk: DeskScene | null = null;
  private covered: CoverageShot[] | null = null;
  private acted: Set<string> | null = null;

  constructor(
    private readonly doc: SceneDoc,
    private readonly all: readonly ScriptScene[],
    private readonly scene: ScriptScene,
    private readonly o: ConformStyle,
    private readonly changes: SceneChanges,
  ) {
    this.film = filmTimeline(doc);
    this.fps = this.film.fps;
    const approved = doc.approvedShots();
    this.approved = approved;
    const every = getShots(doc);
    this.names = new Set(every.map((s) => s.name));
    this.shots = every
      .flatMap((shot): ShotNow[] => {
        const film = doc.getShotFilm(shot.id);
        if (!shot.enabled || film.scene !== scene.number) return [];
        const speed = film.speed > 0 ? film.speed : 1;
        const plan = film.plan ?? null;
        return [{ shot, film, plan, rate: this.fps * speed, approved: approved.get(shot.id) ?? null }];
      })
      .sort((a, b) => a.shot.frame_start - b.shot.frame_start);
    this.byId = new Map(this.shots.map((s) => [s.shot.id, s]));
    this.unsaid = new Set(
      changes.parts.flatMap((p) => (p.what === 'LINE' && p.is === 'GONE' ? [spokenKey('', p.text)] : [])),
    );
    this.people = scene.characters.filter((n) => !scene.voices.includes(n));
  }

  plan(): ConformPlan {
    const { changes } = this;
    if (changes.changed) {
      this.findVoices();
      for (const p of changes.parts) if (p.is === 'REWORDED' && !p.title) this.reword(p);
      this.takeOut();
      this.bringIn();
      this.giveBack();
      this.titles();
      for (const p of changes.parts) if (!p.title && p.is === 'MOVED') this.does.set(p, this.moved(p));
      for (const p of changes.parts)
        if (p.places.length && !this.goes.has(p)) this.goes.set(p, this.namesThen(p));
    }
    // from the end: what is done later in the scene moves nothing that comes before it
    this.steps.sort((a, b) => b.at - a.at || b.turn - a.turn);
    return {
      scene: this.scene,
      changes,
      shots: this.shots,
      steps: this.steps,
      does: this.does,
      stays: this.stays,
      leftOver: [...this.leftOver],
      words: this.words,
      voices: this.voices,
      goes: this.goes,
      longer: this.longer,
      through: this.through,
    };
  }

  // ------------------------------------------------------------------ what is there

  private now(id: string): ShotNow {
    return this.byId.get(id)!;
  }

  private turn(p: ScriptChange): number {
    return this.changes.parts.indexOf(p);
  }

  private still(m: ShotNow): ShotStillness {
    let s = this.stillness.get(m);
    if (!s) {
      if (!this.acted) {
        const span = sceneSpan(this.doc, this.scene.number);
        const { acting } = this.doc.getFilm().scenes[this.scene.number] ?? {};
        // what the program has them do is made anew for the script as it is now
        this.acted = span ? untouchedActing(this.doc, acting, span) : new Set();
      }
      this.stillness.set(m, (s = shotStillness(this.doc, m.shot, this.film, this.acted)));
    }
    return s;
  }

  /** Seconds of the film a shot lasts, with what comes into it. */
  private lasts(m: ShotNow): number {
    return (m.shot.frame_end - m.shot.frame_start + 1 + (this.grown.get(m) ?? 0)) / m.rate;
  }

  private grow(m: ShotNow, by: number): void {
    this.grown.set(m, (this.grown.get(m) ?? 0) + by);
    this.longer += by / m.rate;
  }

  private held(m: ShotNow, doing = 'its length stays'): string {
    return approvedMessage(m.shot.name, m.approved!, doing);
  }

  /** Lays a step aside to be done; an approved shot over the same time would change its length with it: then it is not. */
  private step(parts: readonly ScriptChange[], s: ConformStep): boolean {
    const edits = s.do === 'TIME' || s.do === 'FILL' ? s.edit : { after: s.after, delta: 1 };
    const over = edits && this.settledOver(edits, s.do !== 'MAKE');
    if (over) {
      for (const p of parts) this.stays.set(p, over);
      return false;
    }
    this.steps.push(s);
    if ('shot' in s && edits) this.through.set(s.shot, this.still(this.now(s.shot)).through);
    return true;
  }

  /** Why an edit of the scene's time is refused: an approved shot is on there. `inside`: it goes into a shot. */
  private settledOver(edit: TimeEdit, inside: boolean): string | null {
    for (const shot of getShots(this.doc)) {
      const approval = this.approved.get(shot.id);
      if (!approval) continue;
      const { frame_start: a, frame_end: b } = shot;
      if (
        'after' in edit
          ? a <= edit.after && b > edit.after - (inside ? 1 : 0)
          : edit.cut.some((c) => c.from <= b && c.to >= a)
      )
        return approvedMessage(shot.name, approval, 'its length stays');
    }
    return null;
  }

  private get fresh(): CoverageShot[] {
    this.desk ??= new DeskScene(this.doc);
    return (this.covered ??= coverageOf(this.desk, this.all, this.scene, this.o));
  }

  /** The strips that say the lines there are. */
  private findVoices(): void {
    const said = new SceneVoices(this.doc, this.scene.number, this.film);
    const inFilm = new Map(this.film.shots.map((s) => [s.shot.id, s]));
    for (const p of this.changes.parts) {
      if (p.what !== 'LINE' || !p.places.length) continue;
      const [first] = p.places;
      const s = inFilm.get(first.shot);
      if (!s) continue;
      const near = s.start + (first.from - s.shot.frame_start) / s.speed;
      const old = said.take(p.speaker, p.was ?? p.text, near);
      const v = old ?? (p.was === undefined ? null : said.take(p.speaker, p.text, near));
      if (!v) continue;
      const { sound } = v.strip;
      this.voices.set(p, {
        strip: v.strip.id,
        sound,
        start: v.start,
        length: v.length,
        from: v.from,
        to: v.to,
        recorded: !!sound && !!this.doc.getSound(sound)?.take,
        now: !old || p.was === undefined,
      });
    }
  }

  /** The frames of a shot in which a part of it happens: where its plan has it, and where it is heard. */
  private stretch(p: ScriptChange, at: ScriptPartPlace): { from: number; to: number } {
    const { shot } = this.now(at.shot);
    const v = p.places.length === 1 ? this.voices.get(p) : undefined;
    const from = Math.max(
      shot.frame_start,
      Math.min(at.from, v && v.from <= shot.frame_end ? v.from : at.from),
    );
    const to = Math.min(shot.frame_end + 1, Math.max(at.to, v && v.from <= shot.frame_end ? v.to : at.to));
    return { from: Math.min(from, shot.frame_end), to: Math.max(to, from + 1) };
  }

  // ------------------------------------------------------------------ other words

  private reword(p: ScriptChange): void {
    const voice = this.voices.get(p);
    const own = p.places.map((x) => this.now(x.shot));
    const settled = own.find((m) => m.approved?.what === 'ALL');
    if (settled) return void this.stays.set(p, this.held(settled, 'what is said and done in it stays'));
    if (voice?.recorded && !voice.now)
      return void this.stays.set(
        p,
        `${p.speaker} was recorded with the old words: they stay until there is another take`,
      );
    const edits = p.what === 'LINE' ? this.lineTimes(p, voice) : this.beatTimes(p);
    const timed = own.find((m, i) => m.approved && edits[i].by);
    if (timed) return void this.stays.set(p, this.held(timed));
    let heard = 0;
    const steps = edits.map((e, i) => {
      const m = own[i];
      const at = p.places[i];
      const { from, to } = this.stretch(p, at);
      const skip = at.skip ? Math.round(heard) : 0;
      if (p.places[i + 1]?.skip !== at.skip) heard += (e.length / m.rate) * this.fps;
      const cut = e.by < 0 ? this.cut(p, m, from, to - 1, -e.by) : [];
      const edit: TimeEdit | null =
        e.by > 0
          ? { after: whereStill(this.still(m), from, to - 1, true), delta: e.by }
          : cut.length
            ? { cut }
            : null;
      const length = e.by ? e.length : at.to - at.from;
      return { m, at, from, edit, by: e.by > 0 ? e.by : -count(cut), skip, length };
    });
    // in all of its pictures or in none
    for (const { edit } of steps) {
      const over = edit && this.settledOver(edit, true);
      if (over) return void this.stays.set(p, over);
    }
    const said: string[] = [];
    steps.forEach(({ m, at, from, edit, by, skip, length }, i) => {
      const { words } = edits[i];
      if (words !== undefined) this.words.set(at, words);
      const step = { at: from, turn: this.turn(p), do: 'TIME', shot: m.shot.id, part: p, place: at } as const;
      this.step([p], { ...step, edit, length, skip });
      this.grow(m, by);
      if (words === '' && !by) said.push(`nothing of it is left in ${m.shot.name}`);
      if (by) said.push(`${m.shot.name} gets ${seconds(by / m.rate)} ${by > 0 ? 'longer' : 'shorter'}`);
    });
    const names = namesOf(own);
    this.does.set(
      p,
      said.length
        ? said.join(', ')
        : `${names.join(', ')} ${names.length > 1 ? 'stay as long as they are' : 'stays as long as it is'}`,
    );
  }

  /** By its places: how many scene frames more the words of today take, and how many they take there. */
  private lineTimes(p: ScriptChange, voice: LineVoice | undefined): PlaceTime[] {
    const part = this.scene.parts[p.part!];
    const wanted = part.type === 'LINE' ? part.line.seconds : 0;
    // over several pictures each keeps its share of it
    const skips = [...new Set(p.places.map((x) => x.skip))].sort((a, b) => a - b);
    const first = skips.map((s) => p.places.find((x) => x.skip === s)!);
    const had = first.map((x) => (x.to - x.from) / this.now(x.shot).rate);
    const planned = had.reduce((a, b) => a + b, 0);
    const lasted = voice && !voice.now ? voice.length / this.fps : planned;
    // words that end in an earlier picture leave nothing to the later ones
    const pace = planned ? lasted / planned : 1;
    let [speaks, until] = [0, 0];
    while (speaks < had.length && (!speaks || wanted > until + LACKS_S)) until += had[speaks++] * pace;
    const texts = [...portions(p.text, had.slice(0, speaks)), ...had.slice(speaks).map(() => '')];
    const letters = texts.reduce((n, t) => n + t.length, 0) || 1;
    const more = wanted - lasted;
    const change = more > LACKS_S || more < -LEAVES_S;
    return p.places.map((x) => {
      const i = skips.indexOf(x.skip);
      const { rate } = this.now(x.shot);
      const words = texts[i];
      const length = Math.max(1, Math.round(wanted * (words.length / letters) * rate));
      const { plan } = this.now(x.shot);
      // (a picture with nothing else to show is left over as it is)
      const alone = !words && plan!.lines.length + (plan!.beats?.length ?? 0) < 2;
      if (!change || alone) return { by: 0, length: x.to - x.from, words };
      const by = Math.round(length - had[i] * pace * rate);
      // (its voice was longer than planned: what was behind it in the picture is used up)
      const over = x.from + length - (this.now(x.shot).shot.frame_end + 1);
      return { by: by > 0 ? Math.max(by, over) : by, length, words };
    });
  }

  private beatTimes(p: ScriptChange): PlaceTime[] {
    const had = p.places.map((x) => (x.to - x.from) / this.now(x.shot).rate);
    const more = this.takes(p).seconds - had.reduce((a, b) => a + b, 0);
    return p.places.map((x, i) => {
      const was = x.to - x.from;
      if (i < p.places.length - 1 || (more < LACKS_S && more > -LEAVES_S)) return { by: 0, length: was };
      const by = Math.max(1 - was, Math.round(more * this.now(x.shot).rate));
      return { by, length: was + by };
    });
  }

  /** Frames that can go out of a shot in a stretch of it; what the program has people do there counts for nothing. */
  private cut(p: ScriptChange, m: ShotNow, from: number, to: number, by: number): FrameRange[] {
    const s = this.still(m);
    const key = spokenKey('', p.was ?? p.text);
    const others = s.lines.filter((l) => {
      const said = spokenKey('', l.text);
      return said !== key && !this.unsaid.has(said);
    });
    const least = Math.round((m.shot.framing ? READ_SECONDS[m.shot.framing] : 1) * m.rate);
    const has = m.shot.frame_end - m.shot.frame_start + 1 + (this.grown.get(m) ?? 0);
    const out = stillFrames(s, from, to, Math.min(by, has - least), others);
    return count(out) < FEW ? [] : out;
  }

  // ------------------------------------------------------------------ what is gone

  /** Finds the shots of which nothing is left. */
  private takeOut(): void {
    const left = new Map<string, number>();
    const lost = new Map<string, ScriptChange[]>();
    for (const p of this.changes.parts) {
      const goes = p.is === 'GONE';
      if (p.title) {
        // a picture with words of the script on it is there for them
        if (!goes) for (const x of p.places) left.set(x.shot, (left.get(x.shot) ?? 0) + 1);
        continue;
      }
      if (goes) {
        const settled = p.places.map((x) => this.now(x.shot)).find((m) => m.approved?.what === 'ALL');
        if (settled) this.stays.set(p, this.held(settled, 'what is said and done in it stays'));
      }
      for (const x of p.places)
        if ((goes && !this.stays.has(p)) || this.words.get(x) === '')
          lost.set(x.shot, [...(lost.get(x.shot) ?? []), p]);
        else left.set(x.shot, (left.get(x.shot) ?? 0) + 1);
    }
    for (const [id] of lost) if (!left.get(id)) this.leftOver.add(this.now(id));
    // the picture of a thing that only went with an action that is gone
    const text = this.changes.parts.filter((p) => p.is !== 'GONE').map((p) => p.text.toLowerCase());
    const gone = this.changes.parts.filter((p) => p.is === 'GONE' && !p.title && !this.stays.has(p));
    for (const m of this.shots) {
      const word = ofThing(m.plan?.purpose) && !left.get(m.shot.id) ? lastWord(m.plan!.what) : '';
      if (
        word &&
        gone.some((p) => p.text.toLowerCase().includes(word)) &&
        !text.some((t) => t.includes(word))
      )
        this.leftOver.add(m);
    }
  }

  /** Takes the time out that is left by what is gone, in shots that have something else to show. */
  private giveBack(): void {
    for (const p of this.changes.parts) {
      if (p.is !== 'GONE' || p.title || this.stays.has(p)) continue;
      const said: string[] = [];
      for (const x of p.places) {
        const m = this.now(x.shot);
        if (this.leftOver.has(m)) {
          said.push(`nothing is left of ${m.shot.name}`);
          continue;
        }
        if (this.steps.some((s) => s.do === 'FILL' && s.shot === x.shot)) continue;
        const { from, to } = this.stretch(p, x);
        const cut = m.approved ? [] : this.cut(p, m, from, to - 1, to - from);
        if (!cut.length) continue;
        const step = { at: from, turn: this.turn(p), do: 'TIME', shot: x.shot, part: p, place: x } as const;
        if (this.settledOver({ cut }, true)) continue;
        this.step([p], { ...step, edit: { cut }, length: 0, skip: 0 });
        this.grow(m, -count(cut));
        said.push(`${m.shot.name} gets ${seconds(count(cut) / m.rate)} shorter`);
      }
      const names = namesOf(p.places.map((x) => this.now(x.shot)));
      this.does.set(
        p,
        said.length
          ? [...new Set(said)].join(', ')
          : `${names.join(', ')} ${names.length > 1 ? 'keep their length' : 'keeps its length'}`,
      );
    }
  }

  // ------------------------------------------------------------------ what is new

  /** Seconds a new line or action takes, and how long it is waited for. */
  private takes(p: ScriptChange): { seconds: number; pause: number } {
    const part = this.scene.parts[p.part!];
    if (part.type === 'LINE') return { seconds: part.line.seconds, pause: part.line.pause };
    const planned = this.planned(p.index!);
    return { seconds: (planned || part.beat.seconds) * this.slower, pause: 0 };
  }

  private planned(beat: number): number {
    return this.fresh.reduce(
      (n, d) => n + d.beats.reduce((m, b) => m + (b.beat === beat ? b.length : 0), 0),
      0,
    );
  }

  private share: number | null = null;
  /** How much longer the actions that stayed have than they would be given now: the scene was cut slower than asked. */
  private get slower(): number {
    if (this.share !== null) return this.share;
    const all = this.changes.parts.flatMap((p) => {
      if (p.what !== 'BEAT' || p.is !== 'KEPT' || !p.places.length) return [];
      const planned = this.planned(p.index!);
      const has = p.places.reduce((n, x) => n + (x.to - x.from) / this.now(x.shot).rate, 0);
      return planned > 0 ? [has / planned] : [];
    });
    all.sort((a, b) => a - b);
    const middle = all.length ? all[Math.floor((all.length - 1) / 2)] : 1;
    return (this.share = Math.min(2, Math.max(0.5, middle)));
  }

  /** Goes through the runs of new parts between two that are there. */
  private bringIn(): void {
    const { parts } = this.changes;
    const stands = (p: ScriptChange) =>
      p.places.length > 0 && !p.title && (p.is === 'KEPT' || p.is === 'REWORDED');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].is !== 'NEW' || parts[i].title) continue;
      let end = i;
      while (end < parts.length && !stands(parts[end])) end++;
      const run = parts.slice(i, end).filter((p) => p.is === 'NEW' && !p.title);
      const before = parts.slice(0, i).findLast(stands) ?? null;
      this.place(before, run, parts[end] ?? null);
      i = end;
    }
  }

  private place(before: ScriptChange | null, run: readonly ScriptChange[], after: ScriptChange | null): void {
    const a = before ? this.now(last(before.places).shot) : null;
    const b = after ? this.now(after.places[0].shot) : null;
    if (a && a === b) return this.within(a, before!, run, after!);
    const rest = [...run];
    const between = this.shots.filter(
      (m) =>
        (!a || m.shot.frame_start > a.shot.frame_start) && (!b || m.shot.frame_start < b.shot.frame_start),
    );
    // what the coverage has in one picture with what is there; a thing that is shown after it parts them
    const lead: ScriptChange[] = [];
    const parted = between.some((m) => ofThing(m.plan?.purpose) && !this.leftOver.has(m));
    while (a && !parted && rest.length && this.together(lead.at(-1) ?? before!, rest[0]))
      if (this.canTake(a, this.stretch(before!, last(before!.places)).to, [...lead, rest[0]]))
        lead.push(rest.shift()!);
      else break;
    const tail: ScriptChange[] = [];
    while (b && rest.length && this.together(last(rest), tail[0] ?? after!))
      if (this.canTake(b, b.shot.frame_start, [last(rest), ...tail])) tail.unshift(rest.pop()!);
      else break;
    if (a && lead.length) this.takeAfter(a, before!, lead, a.shot.frame_end);
    if (b && tail.length) this.takeBefore(b, tail, after!, b.shot.frame_start);
    this.among(a, between, b, rest);
  }

  /** New parts in the middle of a shot. */
  private within(m: ShotNow, before: ScriptChange, run: readonly ScriptChange[], after: ScriptChange): void {
    if (m.approved) {
      for (const p of run) this.stays.set(p, this.held(m));
      return;
    }
    const { frame_start, frame_end } = m.shot;
    const end = Math.min(this.stretch(before, last(before.places)).to, frame_end);
    const begins = Math.max(end, this.stretch(after, after.places[0]).from);
    const sees = run.map((p) => this.shows(m, end, p, true));
    const first = sees.indexOf(false);
    if (first < 0) return this.takeAfter(m, before, run, begins, after);
    const until = sees.lastIndexOf(false) + 1;
    const [lead, others, tail] = [run.slice(0, first), run.slice(first, until), run.slice(until)];
    // both halves are seen for a frame of the film at least, and the first can get longer behind what it has
    const least = Math.max(1, Math.ceil(m.rate / this.fps));
    const earliest = Math.max(frame_start + least, end + (lead.length ? 1 : 0));
    const latest = frame_end + 1 - least;
    const refused = m.film.camera_marks
      ? `${m.shot.name} goes through marks and does not show ${[...new Set(others.map((p) => this.who(p)))].join(' and ')}: ` +
        'give it a mark for that (film.camera), or part it with film.shot_split, and call film.conform again'
      : earliest > latest
        ? `${m.shot.name} is too short to be parted`
        : null;
    if (refused) {
      for (const p of others) this.stays.set(p, refused);
      if (lead.length + tail.length) this.takeAfter(m, before, [...lead, ...tail], begins, after);
      return;
    }
    const cut = Math.min(latest, Math.max(earliest, Math.round(begins - LINE_HEAD_S * m.rate)));
    if (tail.length) this.takeBefore(m, tail, after, cut);
    this.make(m, others, null, cut);
    if (lead.length) this.takeAfter(m, before, lead, cut - 1);
  }

  /** Gives parts that go into no shot beside them to silent shots between, or shots of their own. */
  private among(
    a: ShotNow | null,
    between: readonly ShotNow[],
    b: ShotNow | null,
    rest: readonly ScriptChange[],
  ): void {
    for (let k = 0; k < rest.length; k++)
      for (let n = 0; n < between.length; n++) {
        const m = between[n];
        if (!this.canFill(m, rest[k])) continue;
        this.make(between[n - 1] ?? a, rest.slice(0, k), m, null);
        this.fill(m, rest[k]);
        return this.among(m, between.slice(n + 1), b, rest.slice(k + 1));
      }
    this.make(between.at(-1) ?? a, rest, b, null);
  }

  /** Whether the coverage shows two parts, one after the other, in one picture. */
  private together(a: ScriptChange, b: ScriptChange): boolean {
    const has = (d: CoverageShot, p: ScriptChange) =>
      p.what === 'LINE' ? d.lines.some((l) => l.line === p.index) : d.beats.some((x) => x.beat === p.index);
    const first = this.fresh.findLast((d) => has(d, a));
    return !!first && first === this.fresh.find((d) => has(d, b));
  }

  private canTake(m: ShotNow, frame: number, parts: readonly ScriptChange[]): boolean {
    const { frame_start, frame_end } = m.shot;
    if (m.approved || this.leftOver.has(m) || frame_end === frame_start) return false;
    const at = Math.min(Math.max(frame, frame_start), frame_end);
    if (!parts.every((p) => this.shows(m, at, p, false))) return false;
    const long = this.lasts(m);
    const more = parts.reduce((n, p) => n + this.takes(p).seconds + this.takes(p).pause + OTHER_S, 0);
    // a long take that shows everybody is meant as one
    return long + more <= LONG_SHOT_S || (long > LONG_SHOT_S && this.showsAll(m, at));
  }

  private showsAll(m: ShotNow, frame: number): boolean {
    return this.people.length > 0 && this.people.every((n) => this.sees(m, frame, n, SPEAKS_IN_TAKE, 180));
  }

  /** Whether a silent shot can have a part: it is of who says or does it. */
  private canFill(m: ShotNow, p: ScriptChange): boolean {
    if (m.approved || !m.plan || (m.plan.purpose !== 'REACTION' && !this.leftOver.has(m))) return false;
    const part = this.scene.parts[p.part!];
    const who = part.type === 'LINE' ? (part.line.off ? '' : part.line.who[0]) : part.beat.by;
    return !!who && mainFigure(m.plan) === who && this.shows(m, m.shot.frame_start, p, false);
  }

  private who(p: ScriptChange): string {
    const part = this.scene.parts[p.part!];
    return part.type === 'LINE' ? part.line.who.join(' and ') : (part.beat.by ?? `“${short(p.text)}”`);
  }

  /** Whether a shot shows who says or does something as that has to be seen; `take`: within one of its own, however small. */
  private shows(m: ShotNow, frame: number, p: ScriptChange, take: boolean): boolean {
    const part = this.scene.parts[p.part!];
    const here = (names: readonly string[]) => names.filter((n) => this.people.includes(n));
    const large = take ? SPEAKS_IN_TAKE : SPEAKS_LARGE;
    if (part.type === 'LINE')
      return (
        part.line.off || here(part.line.who).every((n) => this.sees(m, frame, n, large, take ? 180 : FACES))
      );
    const b = part.beat;
    // the script asks for a picture of its own
    if (b.camera?.framing || b.camera?.pov) return false;
    const passed = b.deeds.flatMap((d) => passesWith(d) ?? []);
    const crew = here([...new Set([b.by ?? '', ...b.with, ...passed, ...(b.by ? [] : b.others)])]);
    if (!crew.every((n) => this.sees(m, frame, n, SPEAKS_IN_TAKE, 180))) return false;
    if (take) return true;
    const place = m.plan?.purpose === 'ESTABLISH' || m.plan?.purpose === 'MASTER';
    if (!b.by) return crew.length ? !b.things.length : place;
    return seenInSize(this.framing(m, b.by, frame), b.kinds);
  }

  /** Whether somebody is seen in a shot so large at least, with the face so far from the lens at most. */
  private sees(m: ShotNow, frame: number, name: string, large: number, face: number): boolean {
    this.desk ??= new DeskScene(this.doc);
    const id = roleActor(this.doc, name);
    const view = m.shot.camera && id ? this.desk.camera(m.shot.camera, frame) : null;
    if (view) {
      const s = seenIn(this.desk, view, id!, frame);
      return !!s && !s.hidden_by && s.size >= large && Math.abs(s.face_deg) <= face;
    }
    const { plan } = m;
    if (!plan || ofThing(plan.purpose)) return false;
    return plan.purpose === 'OVER_SHOULDER' && face < 180 ? plan.who[1] === name : plan.who.includes(name);
  }

  /** The size somebody is seen in: through the camera, else as the shot is meant. */
  private framing(m: ShotNow, name: string, frame: number): DeskFraming {
    this.desk ??= new DeskScene(this.doc);
    const id = roleActor(this.doc, name);
    const view = m.shot.camera && id ? this.desk.camera(m.shot.camera, frame) : null;
    const s = view && seenIn(this.desk, view, id!, frame);
    const p = s && this.desk.subject(id!, frame);
    return p ? framingShown(p, p.stature / Math.max(0.01, s.size)) : (m.shot.framing ?? 'medium');
  }

  /** New parts in scene frames of a shot, one after the other behind `before`. */
  private comeIn(m: ShotNow, parts: readonly ScriptChange[], before: ScriptChange | null): ComesIn[] {
    let was = before;
    return parts.map((part) => {
      const { seconds: s, pause } = this.takes(part);
      const gap = part.what === 'BEAT' ? 0 : was && was.speaker === part.speaker ? SAME_S : OTHER_S;
      const wait = was || part.what === 'BEAT' ? gap : 0;
      was = part;
      return {
        part,
        wait: Math.round((wait + pause) * m.rate),
        length: Math.max(1, Math.round(s * m.rate)),
      };
    });
  }

  /** New parts behind `before`, where it is quiet before the frame `until` of the same shot; `next` comes after them. */
  private takeAfter(
    m: ShotNow,
    before: ScriptChange,
    parts: readonly ScriptChange[],
    until: number,
    next: ScriptChange | null = null,
  ): void {
    // (behind its last frame a shot would not get longer)
    const latest = Math.min(until, m.shot.frame_end) - 1;
    const from = Math.min(this.stretch(before, last(before.places)).to - 1, latest);
    const after = whereStill(this.still(m), from, latest);
    // a voice can begin a little later than its line was planned to
    const then = next && next.places[0].from <= after ? next : null;
    this.comesInto(m, after, this.comeIn(m, parts, before), 0, then);
  }

  /** New parts before `next` in a picture that begins at the frame `start`. */
  private takeBefore(m: ShotNow, parts: readonly ScriptChange[], next: ScriptChange, start: number): void {
    const from = Math.min(this.stretch(next, next.places[0]).from, m.shot.frame_end);
    const after = from > start ? whereStill(this.still(m), start, from - 1, true) : start;
    const come = this.comeIn(m, parts, null);
    // the breath before the first word is there already, unless the picture begins with what comes next
    if (after - start < LINE_HEAD_S * m.rate && parts[0].what === 'LINE')
      come[0].wait += Math.round(LINE_HEAD_S * m.rate) - (after - start);
    const rest = Math.round((next.what === 'LINE' ? OTHER_S : SAME_S) * m.rate);
    this.comesInto(m, after, come, rest, from > start ? null : next);
  }

  private comesInto(
    m: ShotNow,
    after: number,
    parts: ComesIn[],
    rest: number,
    then: ScriptChange | null,
  ): void {
    const by = parts.reduce((n, x) => n + x.wait + x.length, rest);
    const step = { at: after + 1, turn: this.turn(parts[0].part), do: 'TAKE', shot: m.shot.id } as const;
    const come = parts.map((x) => x.part);
    if (!this.step(come, { ...step, after, parts, rest, then })) return;
    this.grow(m, by);
    for (const [i, part] of come.entries()) {
      const long = this.lasts(m) > LONG_SHOT_S ? ` and lasts ${seconds(this.lasts(m))}` : '';
      this.does.set(
        part,
        `comes into ${m.shot.name}${i ? '' : `, which gets ${seconds(by / m.rate)} longer${long}`}`,
      );
      this.goes.set(part, [m.shot.name]);
    }
  }

  private fill(m: ShotNow, part: ScriptChange): void {
    const { seconds: s, pause } = this.takes(part);
    const line = part.what === 'LINE';
    const wait = Math.round((line ? LINE_HEAD_S + pause : 0) * m.rate);
    const length = Math.max(1, Math.round(s * m.rate));
    const has = m.shot.frame_end - m.shot.frame_start + 1;
    const by = wait + length + Math.round((line ? LINE_TAIL_S : 0) * m.rate) - has;
    const { frame_start, frame_end } = m.shot;
    let edit: TimeEdit | null = null;
    if (by > LACKS_S * m.rate)
      edit = { after: whereStill(this.still(m), frame_start, frame_end - 1, true), delta: by };
    else if (by < -LEAVES_S * m.rate && this.leftOver.has(m)) {
      const cut = this.cut(part, m, frame_start, frame_end, -by);
      if (cut.length) edit = { cut };
    }
    const step = { at: frame_start, turn: this.turn(part), do: 'FILL', shot: m.shot.id } as const;
    if (!this.step([part], { ...step, part: { part, wait, length }, edit })) return;
    if (edit) this.grow(m, 'after' in edit ? by : -count(edit.cut));
    this.leftOver.delete(m);
    this.does.set(
      part,
      `goes to ${m.shot.name}, which ${line ? `showed ${mainFigure(m.plan!)} listening` : `is of ${mainFigure(m.plan!)}`}`,
    );
    this.goes.set(part, [m.shot.name]);
  }

  // ------------------------------------------------------------------ shots of their own

  private make(
    behind: ShotNow | null,
    parts: readonly ScriptChange[],
    before: ShotNow | null,
    split: number | null,
  ): void {
    if (!parts.length || (!behind && !before)) return;
    const shots = this.own(parts);
    for (const p of parts)
      if (!shots.some((d) => inShot(d, p)))
        this.stays.set(p, 'the coverage has no time for it: film.shot gives a shot what it is to show');
    if (!shots.length) return;
    const next = split === null ? before : behind;
    this.fit(shots, behind, next);
    const { shot: after } = this.neighbours(behind, split);
    const names = namesBetween(
      this.scene.number,
      behind?.shot.name ?? null,
      split === null ? (before?.shot.name ?? null) : after,
      shots.length + (split === null ? 0 : 1),
      this.names,
    );
    for (const n of names) this.names.add(n);
    const rest = split === null ? '' : names.pop()!;
    const frame = split === null ? this.opening(behind, before) : split - 1;
    const made = parts.filter((p) => !this.stays.has(p));
    const done = this.step(made, {
      at: frame + 1,
      turn: this.turn(parts[0]),
      do: 'MAKE',
      behind: behind?.shot.id ?? null,
      before: split === null ? (before?.shot.id ?? null) : null,
      after: frame,
      split,
      rest,
      shots,
      names,
      parts: made,
    });
    if (!done) return;
    const lasts = shots.reduce((n, d) => n + d.seconds, 0);
    this.longer += lasts;
    const others = this.others(frame, lasts, split === null ? null : behind);
    for (const p of made) {
      const own = names.filter((_n, i) => inShot(shots[i], p));
      const of = shots.find((d) => inShot(d, p))!;
      const shows = [SIZES[of.framing], of.who.join(' and ') || of.what].filter(Boolean).join(', ');
      this.does.set(
        p,
        `gets ${own.join(', ')} (${shows})${split === null ? '' : `; ${behind!.shot.name} is parted for it`}${others}`,
      );
      this.goes.set(p, own);
    }
  }

  /** The name of the shot of the scene that comes after one in time. */
  private neighbours(behind: ShotNow | null, split: number | null): { shot: string | null } {
    if (split === null || !behind) return { shot: null };
    return { shot: this.shots[this.shots.indexOf(behind) + 1]?.shot.name ?? null };
  }

  /** What becomes of shots that are on both before and after the time that comes in, in words; their time is counted. */
  private others(after: number, seconds: number, but: ShotNow | null): string {
    return getShots(this.doc)
      .flatMap((shot) => {
        const over = shot.enabled && shot.id !== but?.shot.id ? overlapAt(shot, after) : null;
        if (!over) return [];
        const { speed } = this.doc.getShotFilm(shot.id);
        const rate = this.fps * (speed > 0 ? speed : 1);
        const gives = over.frames <= rate * OVERLAP_S;
        this.longer += gives ? -over.frames / rate : seconds;
        return gives
          ? `; ${shot.name} gives the ${over.frames} frame${over.frames > 1 ? 's' : ''} up that two shots had`
          : `; ${shot.name}, which is on before it and after it, gets as much longer`;
      })
      .join('');
  }

  /** The last scene frame before new shots: where the fewest others are on that would get longer with them. */
  private opening(behind: ShotNow | null, before: ShotNow | null): number {
    if (!behind) return before!.shot.frame_start - 1;
    const at = [behind.shot.frame_end, ...(before ? [before.shot.frame_start - 1] : [])];
    const over = (f: number) =>
      getShots(this.doc)
        .filter((s) => s.enabled && s.frame_start <= f && s.frame_end > f)
        .reduce((n, s) => n + (this.approved.has(s.id) ? MAX_SHOTS : 1), 0);
    return at.reduce((a, b) => (over(b) < over(a) ? b : a));
  }

  /** The shots the coverage has for parts, with nothing else in them. */
  private own(parts: readonly ScriptChange[]): CoverageShot[] {
    const lines = new Set(parts.filter((p) => p.what === 'LINE').map((p) => p.index));
    const beats = new Set(parts.filter((p) => p.what === 'BEAT').map((p) => p.index));
    const only = (d: CoverageShot) => ({
      lines: d.lines.filter((l) => lines.has(l.line)),
      beats: d.beats.filter((b) => beats.has(b.beat)),
    });
    const has = (d: CoverageShot) => only(d).lines.length + only(d).beats.length > 0;
    const first = this.fresh.findIndex(has);
    if (first < 0) return [];
    let end = this.fresh.findLastIndex(has);
    // the picture of a thing right after it belongs to it
    while (silentShot(this.fresh[end + 1]) && ofThing(this.fresh[end + 1].purpose)) end++;
    return this.fresh.slice(first, end + 1).flatMap((d) => {
      if (silentShot(d)) return [{ ...d, transition: null, caption: '' }];
      if (!has(d)) return [];
      return [this.timed(d, only(d))];
    });
  }

  /** How much faster than usual the scene is cut. */
  private get quick(): number {
    return Math.sqrt(Math.min(4, Math.max(0.25, this.o.pace)));
  }

  /** A planned shot with some of its parts, which keep their distances. */
  private timed(d: CoverageShot, only: Pick<CoverageShot, 'lines' | 'beats'>): CoverageShot {
    const slow = this.quick;
    const all = [...d.lines, ...d.beats].sort((a, b) => a.at - b.at);
    const mine = all.filter(
      (x) => (only.lines as unknown[]).includes(x) || (only.beats as unknown[]).includes(x),
    );
    const at = new Map<unknown, number>();
    let end = 0;
    mine.forEach((x, i) => {
      const before = mine[i - 1];
      const own = all.indexOf(x);
      const pause = 'line' in x ? this.scene.lines[x.line].pause : 0;
      let t: number;
      if (!before) t = own === 0 ? x.at : 'line' in x ? (LINE_HEAD_S + pause) / slow : 0;
      else if (all[own - 1] === before) t = at.get(before)! + x.at - before.at;
      else t = end + ('line' in x ? (OTHER_S + pause) / slow : 0);
      at.set(x, t);
      end = Math.max(end, t + this.lengthOf(x));
    });
    const lastLine = only.lines.some((l) => at.get(l)! + l.length >= end - 1e-6);
    const pieces = only.lines.some((l) => l.skip > 0) || this.goesOn(d);
    const read = pieces ? 0 : READ_SECONDS[d.framing] / slow;
    const shown = [...new Set(only.beats.map((b) => this.scene.beats[b.beat].text))].join(' ');
    const said = only.lines.map((l) => `${l.speaker}: “${l.text}”`).join(' ');
    // the scene has shown its place already
    const again = d.purpose === 'ESTABLISH' && this.shots.some((m) => m.plan?.purpose === 'ESTABLISH');
    return {
      ...d,
      ...(again ? { purpose: 'MASTER' as const, framing: 'wide' as const, height: 'eye' as const } : {}),
      transition: null,
      caption: '',
      text: [shown, said].filter(Boolean).join(' ') || d.text,
      lines: only.lines.map((l) => ({ ...l, at: at.get(l)! })),
      beats: only.beats.map((b) => ({ ...b, at: at.get(b)!, length: this.lengthOf(b) })),
      seconds: Math.max(end + (lastLine && !this.goesOn(d) ? LINE_TAIL_S / slow : 0), read),
    };
  }

  private lengthOf(x: { length: number }): number {
    return 'beat' in x ? x.length * this.slower : x.length;
  }

  /** Whether a line goes on in the shot after this one. */
  private goesOn(d: CoverageShot): boolean {
    return (this.fresh[this.fresh.indexOf(d) + 1]?.lines[0]?.skip ?? 0) > 0;
  }

  /** Gives new shots that look like the one beside them another size. */
  private fit(shots: CoverageShot[], behind: ShotNow | null, before: ShotNow | null): void {
    interface Picture {
      main: string;
      alone: boolean;
      framing: DeskFraming;
    }
    const planned = (d: CoverageShot | undefined): Picture | null =>
      d && !ofThing(d.purpose)
        ? {
            main: mainFigure(d),
            alone: d.who.length < 2 || d.purpose === 'OVER_SHOULDER',
            framing: d.framing,
          }
        : null;
    const there = (m: ShotNow | null, frame: number): Picture | null => {
      if (!m?.plan || ofThing(m.plan.purpose)) return null;
      const main = mainFigure(m.plan);
      const alone = m.plan.who.length < 2 || m.plan.purpose === 'OVER_SHOULDER';
      return main ? { main, alone, framing: this.framing(m, main, frame) } : null;
    };
    const first = there(behind, behind?.shot.frame_end ?? 0);
    const end = there(before, before?.shot.frame_start ?? 0);
    shots.forEach((d, i) => {
      const own = planned(d);
      if (!own?.main) return;
      const [a, b] = [i ? planned(shots[i - 1]) : first, i + 1 < shots.length ? planned(shots[i + 1]) : end];
      const same = (x: Picture | null) =>
        !!x && x.main === own.main && x.alone === own.alone && nearSize(x.framing, own.framing);
      const beside = same(a) ? a : same(b) ? b : null;
      if (!beside) return;
      const other = beside === a ? b : a;
      // over a shoulder there is one size: the same one alone, closer
      if (d.purpose === 'OVER_SHOULDER')
        Object.assign(d, { purpose: 'SINGLE', framing: 'medium_close', angle: 'toward', who: [own.main] });
      const pick = nearSize(d.framing, beside.framing)
        ? otherSize(d, beside.framing, other?.main === own.main ? other.framing : null)
        : d.framing;
      if (pick) {
        d.framing = pick;
        // an eye needs longer for a wider picture; the pieces of one line have the time of its words
        const pieces = d.lines.some((l) => l.skip > 0) || (shots[i + 1]?.lines[0]?.skip ?? 0) > 0;
        if (!pieces) d.seconds = Math.max(d.seconds, READ_SECONDS[pick] / this.quick);
      } else d.angle = d.angle === 'front' ? 'toward' : 'front';
    });
  }

  /** The shots a part is in when all is done; a shot that is parted has another name behind the cut. */
  private namesThen(p: ScriptChange): string[] {
    const names = p.places.map((x) => {
      let [at, name] = [-Infinity, this.now(x.shot).shot.name];
      for (const s of this.steps)
        if (s.do === 'MAKE' && s.behind === x.shot && s.split !== null && s.split <= x.from && s.split > at)
          [at, name] = [s.split, s.rest];
      return name;
    });
    return [...new Set(names)];
  }

  // ------------------------------------------------------------------ words on the picture

  /** The names of the scene's shots in their order when all is done. */
  private order(): string[] {
    const names = this.shots.map((m) => m.shot.name);
    const at = (id: string | null) => (id === null ? -1 : names.indexOf(this.now(id).shot.name));
    // in the order of the scene: what is made later in it stands behind what was made before it
    for (const s of this.steps.toSorted((a, b) => a.at - b.at || a.turn - b.turn)) {
      if (s.do !== 'MAKE') continue;
      const next = s.split === null ? at(s.before) : -1;
      const more = s.split === null ? s.names : [...s.names, s.rest];
      names.splice(next >= 0 ? next : at(s.behind) + 1, 0, ...more);
    }
    return names;
  }

  /** What becomes of the texts on the pictures: one whose words stay moves too when new shots come before its own. */
  private titles(): void {
    const { parts } = this.changes;
    if (!parts.some((p) => p.title)) return;
    const order = this.order();
    const shown = (p: ScriptChange) => this.goes.get(p) ?? this.namesThen(p);
    const turns = (p: ScriptChange) => {
      const names = shown(p);
      return names.length ? ([order.indexOf(names[0]), order.indexOf(last(names))] as const) : null;
    };
    parts.forEach((p, i) => {
      if (p.title && p.is === 'KEPT' && strayTitle(parts, i, turns, order.length)) p.is = 'MOVED';
    });
    /** Pictures that have a text already. */
    const taken = new Set(
      parts.flatMap((p) => (p.title && (p.is === 'KEPT' || p.is === 'REWORDED') ? shown(p) : [])),
    );
    for (const p of parts) if (p.title && p.is !== 'KEPT') this.does.set(p, this.titled(p, taken));
  }

  /** The shot a new text on the picture goes on: that of what comes before it in the script, else after it. */
  private titled(p: ScriptChange, taken: Set<string>): string {
    if (p.is === 'GONE') return 'its title goes';
    if (p.is === 'REWORDED') return 'its title says so';
    const { parts } = this.changes;
    const { before, after } = besideTitle(
      parts,
      parts.indexOf(p),
      (x) => this.goes.has(x) || x.places.length > 0,
    );
    const own = this.shots.find((m) => !this.leftOver.has(m)) ?? this.shots[0];
    const names = (x: ScriptChange) => this.goes.get(x) ?? this.namesThen(x);
    // (with words of the script on it a shot is there for them)
    if (!before && !after) this.leftOver.delete(own);
    const name =
      titlePicture(before && last(names(before)), after && names(after)[0], taken) ?? own.shot.name;
    taken.add(name);
    this.goes.set(p, [name]);
    return p.is === 'MOVED' ? `its title goes to ${name}` : `gets a title on ${name}`;
  }

  // ------------------------------------------------------------------ what stands elsewhere

  private moved(p: ScriptChange): string {
    const { parts } = this.changes;
    const m = this.now(p.places[0].shot);
    const alone = parts.every((x) => x.is === 'MOVED' || x.places.every((y) => y.shot !== m.shot.id));
    const at = parts.indexOf(p);
    const stands = (x: ScriptChange) => x.places.length > 0 && x.is !== 'MOVED' && x.is !== 'GONE';
    const before = parts.slice(0, at).findLast(stands);
    const after = parts.slice(at + 1).find(stands);
    const beside = before ?? after;
    const where = beside && this.now((before ? last(beside.places) : beside.places[0]).shot);
    if (!alone || !where || where === m)
      return `is in ${m.shot.name} still, with what was around it: film.shot_split parts it, film.reorder puts it where it belongs`;
    const call = { shots: [m.shot.name], [before ? 'after' : 'before']: where.shot.name };
    return `is in ${m.shot.name} still: film.reorder ${JSON.stringify(call)} puts it where it belongs`;
  }
}

/** Sizes in words. */
const SIZES: Readonly<Record<DeskFraming, string>> = {
  extreme_wide: 'extreme wide',
  wide: 'wide',
  full: 'full',
  medium: 'medium',
  medium_close: 'medium close',
  close_up: 'close-up',
  extreme_close_up: 'extreme close-up',
  over_shoulder: 'over the shoulder',
  pov: 'point of view',
  insert: 'insert',
};

const count = (ranges: readonly FrameRange[]): number => ranges.reduce((n, r) => n + r.to - r.from + 1, 0);
const seconds = (s: number): string => `${Math.round(Math.abs(s) * 10) / 10} s`;
const short = (text: string): string => (text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text);
const namesOf = (list: readonly ShotNow[]): string[] => [...new Set(list.map((m) => m.shot.name))];
const inShot = (d: CoverageShot, p: ScriptChange): boolean =>
  p.what === 'LINE' ? d.lines.some((l) => l.line === p.index) : d.beats.some((b) => b.beat === p.index);
