import { faceEvents } from '../character/face-curves';
import { clearFace } from '../character/face-actions';
import { subtitlesOf } from '../audio/voice/take-follow';
import { getShots, MAX_SHOTS, newShotId, setShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotBeat, ShotData, ShotFilmData, ShotLine, ShotPlan, StripData } from '../doc/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { jsonEqual } from '../util/json';
import { filmBreakdown, numberScenes } from './breakdown';
import { filmCall, type FilmCall } from './calls';
import {
  OVERLAP_S,
  overlapAt,
  planConform,
  type ComesIn,
  type ConformPlan,
  type ConformStep,
} from './conform-plan';
import type { CoverageStyle } from './coverage';
import { listed } from './params';
import { movedPlan, splitShot, stripsAfterTrim } from './cut';
import { cutOutOf, takeShotsOut } from './cut-out';
import { keepingDirections } from './direction-times';
import { MAX_STRIPS } from './edit';
import { presenceOf } from './going';
import { performScene, untouchedActing } from './perform';
import { followCut, keepingMarks, rippleFilm, shotStillness, whereStill, type TimeEdit } from './ripple';
import { sceneSpan } from './scene-keys';
import { sceneTimes } from './scene-times';
import type { ScriptScene } from './scenes';
import {
  besideTitle,
  captionName,
  captionsOf,
  captionStrips,
  looksLikeAnother,
  looseCaptions,
  rewrittenScenes,
  sceneChanges,
  sharedNumbers,
  titlePicture,
  type ScriptPartPlace,
  type ScriptChange,
  type ScriptChangeKind,
} from './script-changes';
import { forgetHeadings, scriptDiffers, type ScriptDiffers } from './script-differs';
import { settledInScene } from './settled';
import {
  addCaption,
  GIVEN_S,
  MISSED_S,
  reportOf,
  sceneLabel,
  scenesAsked,
  type ShotReport,
} from './shots-from-script';
import { camerasOfScene, describePlan, roleActor, shotsOfPlan } from './stage-shots';
import { openEarlier, refreshStaging, sceneCast, stageForShots, type Rewritten } from './staging';
import { filmTimeline } from './timeline';
import { filmFrameShape, presetTitle } from './titles';

/*
 * Brings the shots of rewritten scenes up to date with the script, as conform-plan.ts has it: shots get time or give it
 * back, take lines and action in, and new ones come between them. What is there stays as it is, whoever made it.
 */

export interface ConformOptions {
  /** Scene numbers (none: every scene that was rewritten). */
  scenes?: readonly string[];
  /** How new shots are planned (absent: as those of the scene were). */
  style?: CoverageStyle;
  pace?: number;
  /** Takes shots of which nothing is left out of the film. */
  remove: boolean;
  /** False: only tells what would be done. */
  apply: boolean;
}

/** A line, or a sentence of the action, that is not as the shots knew it. */
export interface ConformedPart {
  is: ScriptChangeKind;
  what: 'LINE' | 'BEAT';
  speaker?: string;
  text: string;
  was?: string;
  /** The shots it is in now, by name. */
  shots: string[];
  /** What was done, or would be. */
  does?: string;
  /** Why nothing is done about it. */
  not_done?: string;
}

export interface ConformedScene {
  number: string;
  heading: string;
  /** Lines and sentences that are as they were. */
  kept: number;
  parts: ConformedPart[];
  /** New shots (with apply). */
  made: ShotReport[];
  /** Shots of which nothing is left, and those taken out. */
  left_over: string[];
  removed: string[];
  /** How long it lasts in the film (s), and how much longer that is than before; without apply: would be. */
  seconds: number;
  longer: number;
  /** Without apply: new action whose people may need more time than that, which only acting it out tells. */
  may_take_longer?: string[];
  /** What finishes the scene. */
  next: FilmCall[];
  /** Approved shots for whose sake its people are not acted anew (film.perform refuses while they are). */
  approved?: string[];
}

export interface ConformResult {
  applied: boolean;
  scenes: ConformedScene[];
  film_seconds: number;
  /** Names of sounds made to the steps of a movement, and of music, that have another length to fill now. */
  sounds: string[];
  music: string[];
  /** Names of the strips that go with the shots taken out, and the shot of each. */
  went: { strip: string; shot: string }[];
  /** Where the film is another one than the script beside the lines and actions of its scenes. */
  differs: ScriptDiffers;
  warnings: string[];
}

/** How a scene's shots were planned. */
export const coveredAs = (
  doc: SceneDoc,
  number: string,
  o: { style?: CoverageStyle; pace?: number } = {},
): { style: CoverageStyle; pace: number } => {
  const { covered } = doc.getFilm().scenes[number] ?? {};
  return {
    style: o.style ?? (covered?.style as CoverageStyle | undefined) ?? 'CLASSIC',
    pace: o.pace ?? covered?.pace ?? 1,
  };
};

/** Tells, or does, what a rewritten script asks of its shots. Throws OperatorError with what to do instead. */
export function conformScenes(ctx: OperatorContext, o: ConformOptions): ConformResult {
  const { doc } = ctx;
  const all = filmBreakdown(doc).scenes;
  if (!all.length)
    throw new OperatorError('The film has no script yet: write one with film.script_set', 'POLL_FAILED');
  const asked = o.scenes?.length ? scenesAsked(all, o.scenes) : null;
  const twice = sharedNumbers(all);
  const double = [...twice].filter(([n]) => asked?.some((s) => s.number === n));
  if (double.length)
    throw new OperatorError(
      double
        .map(
          ([n, list]) => `Scene ${n} is there ${list.length} times: ${listed(list.map((s) => s.heading))}. `,
        )
        .join('') +
        'Give all but the one the shots were made for another number between # marks in the heading, then call this again',
      'POLL_FAILED',
    );
  const warnings: string[] = [];
  const scenes =
    asked ??
    rewrittenScenes(doc, all).flatMap(({ scene, changes }) => {
      const { number } = scene;
      if (twice.has(number)) {
        warnings.push(
          `Scene ${number} is left as it is: ${listed(twice.get(number)!.map((s) => s.heading))} both have this number`,
        );
        return [];
      }
      if (!o.apply || !looksLikeAnother(changes)) return [scene];
      warnings.push(
        `Scene ${number} is left as it is: it looks like another scene than the one its shots were made for. ` +
          `If its shots are to show this, film.conform {"scene": "${number}", "apply": true} does it`,
      );
      return [];
    });
  const plans = scenes.map((scene) => {
    const plan = planConform(doc, all, scene, coveredAs(doc, scene.number, o));
    if (plan) return plan;
    const some = getShots(doc).some((s) => s.enabled && doc.getShotFilm(s.id).scene === scene.number);
    throw new OperatorError(
      some
        ? `The shots of scene ${sceneLabel(scene)} do not know which lines they show: film.shot {"lines"} tells them, ` +
            'film.shots_from_script {"replace": true} covers the scene anew'
        : `Scene ${sceneLabel(scene)} has no shots yet: film.shots_from_script makes them`,
      'POLL_FAILED',
    );
  });
  const more = plans.flatMap((p) => p.steps).reduce((n, s) => n + shotsMade(s), 0);
  if (getShots(doc).length + more > MAX_SHOTS)
    throw new OperatorError(
      `That would make ${getShots(doc).length + more} shots; a project holds at most ${MAX_SHOTS}`,
      'INVALID_PARAMS',
    );
  if (!o.apply || asked)
    for (const p of plans)
      if (looksLikeAnother(p.changes))
        warnings.push(
          `Hardly anything of scene ${sceneLabel(p.scene)} is what its shots show: it looks like another scene. If it ` +
            'is, give the scene of these shots its number back between # marks in its heading',
        );
  const before = new Map(plans.map((p) => [p, secondsOf(doc, p.scene)]));
  const work = new Conformer(ctx, all, plans, o);
  if (o.apply && plans.some((p) => p.changes.changed)) work.run();
  else if (o.remove) work.tellWhatGoes();
  const film = filmTimeline(doc);
  const differs = scriptDiffers(doc, all, o.scenes?.length ? scenes.map((s) => s.number) : undefined);
  if (o.apply)
    forgetHeadings(
      doc,
      differs.headings.map((h) => h.scene),
    );
  return {
    applied: o.apply,
    scenes: plans.map((p) => {
      const was = before.get(p)!;
      const lasts = o.apply ? secondsOf(doc, p.scene) : was + p.longer;
      return { ...work.report(p), seconds: round(lasts), longer: round(lasts - was) };
    }),
    film_seconds: round(film.length / film.fps),
    sounds: [...work.sounds],
    music: [...work.music],
    went: work.went,
    differs,
    warnings: [...new Set(warnings), ...work.warnings],
  };
}

const shotsMade = (s: ConformStep): number =>
  s.do === 'MAKE' ? s.shots.length + (s.split === null ? 0 : 1) : 0;
const round = (v: number): number => Math.round(v * 100) / 100;

/** Seconds a scene lasts in the film. */
function secondsOf(doc: SceneDoc, scene: ScriptScene): number {
  const film = filmTimeline(doc);
  return film.shots.filter((s) => s.film.scene === scene.number).reduce((n, s) => n + s.length, 0) / film.fps;
}

/** So often sentences get the time that their people turn out to need, and titles go to their pictures. */
const ROUNDS = 2;
/** What a shot has of its own beside its plan, and a new one between two that have the same takes over. */
const SHARED = [
  'sets',
  'world',
  'lights',
  'objects',
  'materials',
  'wears',
  'hour',
  'through_plants',
  'look',
] as const satisfies readonly (keyof ShotFilmData)[];

const sayings = (speaker: string, text: string): string => `${speaker}: “${text}”`;
/** Words of a plan's text put in the place of others; '' takes them out. */
function inPlace(text: string, was: string, now: string): string {
  const at = was ? text.indexOf(was) : -1;
  if (at < 0) return text;
  return [text.slice(0, at).trim(), now, text.slice(at + was.length).trim()].filter(Boolean).join(' ');
}

class Conformer {
  readonly sounds = new Set<string>();
  readonly music = new Set<string>();
  readonly warnings = new Set<string>();
  went: ConformResult['went'] = [];
  private readonly doc: SceneDoc;
  /** What was done to the scene's time so far: the frames of a plan are those before. */
  private readonly edits: TimeEdit[] = [];
  /** New shots by the plan they came from. */
  private readonly made = new Map<ConformPlan, string[]>();
  private readonly removed = new Map<ConformPlan, string[]>();
  /** Why new shots have no camera, and the things some of them were to show that nobody has made. */
  private readonly blind = new Map<string, string>();
  private readonly missing = new Map<string, string>();
  /** Shots whose notes tell their plan. */
  private readonly told: ReadonlySet<string>;

  constructor(
    private readonly ctx: OperatorContext,
    private readonly all: readonly ScriptScene[],
    private readonly plans: readonly ConformPlan[],
    private readonly o: ConformOptions,
  ) {
    this.doc = ctx.doc;
    this.told = new Set(
      plans.flatMap((p) =>
        p.shots.flatMap((m) => (m.plan && m.shot.notes === describePlan(m.plan) ? [m.shot.id] : [])),
      ),
    );
  }

  run(): void {
    const { doc, plans } = this;
    // the shots hang on the numbers of their scenes
    numberScenes(doc, this.all);
    // a scene that is only planned stays so
    const filmed = plans.filter((p) => p.shots.some((m) => m.shot.camera));
    const were = new Map(filmed.map((p) => [p.scene, this.people(p)]));
    keepingMarks(doc, () => {
      for (const p of plans) {
        this.silence(p);
        this.renew(p);
      }
      const steps = plans.flatMap((of) => of.steps.map((step) => ({ step, of })));
      for (const { step, of } of steps.sort((a, b) => b.step.at - a.step.at || b.step.turn - a.step.turn))
        this.carryOut(step, of);
      // (one that goes to another picture can have been the neighbour of the next)
      for (const p of plans) for (let k = 0; k < ROUNDS && this.title(p); k++);
      if (this.o.remove) this.takeOut();
      stageForShots(
        doc,
        filmed.map((p) => p.scene),
        (scene) => were.get(scene)!,
      );
      refreshStaging(doc);
      for (let k = 0; k < ROUNDS && this.giveTime(); k++) refreshStaging(doc);
      this.note();
    });
    for (const p of filmed) {
      const ids = this.made.get(p);
      if (!ids) continue;
      this.ctx.progress?.(`cameras of scene ${p.scene.number}`);
      const r = camerasOfScene(this.ctx, p.scene, ids);
      for (const x of r.planned) this.blind.set(x.id, x.why);
      for (const x of r.solved) if (x.missing) this.missing.set(x.id, x.missing);
    }
  }

  /** Who was in a scene before it was rewritten, and who came in by words that it has no more. */
  private people(p: ConformPlan): Rewritten {
    const { doc } = this;
    const names = new Set(
      p.shots.flatMap(({ plan }) => (plan ? [...plan.who, ...plan.lines.map((l) => l.speaker)] : [])),
    );
    const told = p.shots.map(({ plan }) => ` ${plan?.text ?? ''} `.toUpperCase());
    const { staging } = doc.getFilm().scenes[p.scene.number] ?? {};
    const fps = doc.getScene().fps || 24;
    const gone = p.changes.parts.filter((x) => x.what === 'BEAT' && !x.title && x.is !== 'KEPT');
    const came = new Set(
      (staging?.places ?? []).flatMap((s) => {
        if (s.from <= 0 || staging!.start === null || presenceOf(p.scene).comes(s.who) !== null) return [];
        const at = staging!.start + s.from * fps;
        const with_ = gone.some((x) =>
          x.places.some((y) => y.shot === s.shot || (at >= y.from - 1 && at <= y.to + 1)),
        );
        return with_ ? [s.who] : [];
      }),
    );
    return {
      was: (who) => names.has(who) || told.some((t) => t.includes(who)),
      came: (who) => came.has(who),
      stays: (who) => {
        const beat = presenceOf(p.scene).comes(who);
        return p.changes.parts.some(
          (x) => x.what === 'BEAT' && !x.title && x.index === beat && (x.is === 'KEPT' || x.is === 'MOVED'),
        );
      },
    };
  }

  // ------------------------------------------------------------------ time

  /** Where a frame of the plans is now. */
  private now(frame: number): number {
    return this.edits.reduce((f, e) => {
      if ('after' in e) return f > e.after ? f + e.delta : f;
      return f - e.cut.reduce((n, c) => n + Math.max(0, Math.min(f, c.to + 1) - c.from), 0);
    }, frame);
  }

  private ripple(edit: TimeEdit, shot?: string, through?: ReadonlyMap<string, string>): void {
    const r = rippleFilm(this.doc, edit, shot && through?.size ? { shot, through } : undefined);
    this.edits.push(edit);
    for (const x of r.sounds) this.sounds.add(x);
    for (const x of r.music) this.music.add(x);
    for (const x of r.warnings) this.warnings.add(x);
  }

  /** An edit of the plans in the frames there are now. */
  private today(edit: TimeEdit): TimeEdit {
    if ('after' in edit) return { ...edit, after: this.now(edit.after) };
    return {
      cut: edit.cut.map((c) => {
        const from = this.now(c.from);
        return { from, to: from + c.to - c.from };
      }),
    };
  }

  /** Time that comes into a shot comes before its last frame, wherever that is now: behind it, it would be no time of it. */
  private inside<T extends TimeEdit>(id: string, edit: T): T {
    if (!('after' in edit)) return edit;
    const { frame_start, frame_end } = this.shot(id);
    return { ...edit, after: Math.max(frame_start, Math.min(edit.after, frame_end - 1)) };
  }

  // ------------------------------------------------------------------ the plans of the shots

  private planOf(shot: string): ShotPlan | null {
    return this.doc.getShotFilm(shot).plan ?? null;
  }

  private plan(shot: string, change: (p: ShotPlan) => ShotPlan): void {
    const plan = this.planOf(shot);
    if (plan) this.doc.updateShotFilm(shot, { plan: change(plan) });
  }

  private shot(id: string): ShotData {
    return getShots(this.doc).find((s) => s.id === id)!;
  }

  /** Writes into the plans which lines and action they have now, in the words of today. */
  private renew(p: ConformPlan): void {
    const drafts = new Map<
      string,
      { text: string; lines: (ShotLine | null)[]; beats: (ShotBeat | null)[] | null }
    >();
    const draft = (shot: string) => {
      let d = drafts.get(shot);
      if (!d) {
        const plan = this.planOf(shot)!;
        d = { text: plan.text, lines: [...plan.lines], beats: plan.beats ? [...plan.beats] : null };
        drafts.set(shot, d);
      }
      return d;
    };
    for (const part of p.changes.parts) {
      if (part.title) continue;
      const stays = p.stays.has(part);
      for (const x of part.places) {
        const d = draft(x.shot);
        const gone = part.is === 'GONE' && !stays;
        const other = part.is === 'REWORDED' && !stays;
        const text = gone ? '' : other ? (p.words.get(x) ?? part.text) : x.text;
        // one that stays in its picture though the script has it no more belongs to no number
        const index = part.index ?? -1;
        if (part.what === 'LINE') {
          const l = d.lines[x.entry];
          d.lines[x.entry] = l && text ? { ...l, line: index, text } : null;
          if (text !== x.text)
            d.text = inPlace(d.text, sayings(part.speaker, x.text), text ? sayings(part.speaker, text) : '');
        } else {
          const b = d.beats?.[x.entry];
          if (d.beats) d.beats[x.entry] = b && text ? { ...b, beat: index, text } : null;
          if (text !== x.text) d.text = inPlace(d.text, x.text, text);
        }
      }
    }
    const there = <T>(list: readonly (T | null)[]): T[] => list.flatMap((x) => (x ? [x] : []));
    for (const [shot, d] of drafts)
      this.plan(shot, (plan) => ({
        ...plan,
        text: d.text,
        lines: there(d.lines),
        ...(d.beats ? { beats: there(d.beats) } : {}),
      }));
  }

  /** Gives a shot lines and action that it did not have, each at its frame of the shot. */
  private add(p: ConformPlan, shot: string, parts: readonly (ComesIn & { frame: number })[]): void {
    const { scene } = p;
    this.plan(shot, (plan) => {
      const lines = [...plan.lines];
      const beats = [...(plan.beats ?? [])];
      const who = [...plan.who];
      const meet = (names: readonly string[]) => {
        for (const n of names) if (!who.includes(n) && scene.characters.includes(n)) who.push(n);
      };
      let { text } = plan;
      for (const { part, frame, length } of parts)
        if (part.what === 'LINE') {
          lines.push({ line: part.index!, speaker: part.speaker, text: part.text, frame, length, skip: 0 });
          const line = scene.lines[part.index!];
          if (!line.off) meet(line.who);
          text = `${text} ${sayings(part.speaker, part.text)}`.trim();
        } else {
          beats.push({ beat: part.index!, text: part.text, frame, length });
          const { by } = scene.beats[part.index!];
          if (by) meet([by]);
          // what is done is told before what is said
          const said = plan.lines.length
            ? text.indexOf(sayings(plan.lines[0].speaker, plan.lines[0].text))
            : -1;
          const at = said < 0 ? text.length : said;
          text = [text.slice(0, at).trim(), part.text, text.slice(at).trim()].filter(Boolean).join(' ');
        }
      const inTime = <T extends { frame: number }>(list: T[]): T[] => list.sort((a, b) => a.frame - b.frame);
      return { ...plan, who, text, lines: inTime(lines), ...(beats.length ? { beats: inTime(beats) } : {}) };
    });
  }

  // ------------------------------------------------------------------ what goes with words

  /** Takes the voices of words nobody says any more out of the film, with their subtitles and the mouths that said them. */
  private silence(p: ConformPlan): void {
    const { doc } = this;
    const film = filmTimeline(doc);
    const inFilm = new Map(film.shots.map((s) => [s.shot.id, s]));
    for (const part of p.changes.parts) {
      if (part.what !== 'LINE' || (part.is !== 'GONE' && part.is !== 'REWORDED') || p.stays.has(part))
        continue;
      const voice = p.voices.get(part);
      if (voice?.now && part.is === 'REWORDED') continue;
      const places = part.places.flatMap((x) => {
        const s = inFilm.get(x.shot);
        if (!s) return [];
        const start = s.start + (x.from - s.shot.frame_start) / s.speed;
        return [{ start, end: start + (x.to - x.from) / s.speed }];
      });
      const start = voice?.start ?? Math.min(...places.map((x) => x.start));
      const end = voice ? voice.start + voice.length : Math.max(...places.map((x) => x.end));
      const old = { speaker: part.speaker, text: part.was ?? part.text };
      if (Number.isFinite(start))
        for (const s of subtitlesOf(doc, old, { start, length: end - start })) doc.removeStrip(s.strip.id);
      if (voice) doc.removeStrip(voice.strip);
      const spans = voice ? [voice] : part.places;
      const actor = roleActor(doc, part.speaker);
      const face = actor ? doc.getObject(actor) : null;
      for (const e of face ? faceEvents(face) : [])
        if (e.type === 'speech' && spans.some((x) => e.frame < x.to && e.end > x.from))
          clearFace(doc, actor!, { from: e.frame, to: e.frame, types: ['speech'] });
    }
  }

  /**
   * Brings the texts on the pictures up to date, now that all shots are there: each has its own in the script's order.
   * False when they are.
   */
  private title(p: ConformPlan): boolean {
    const { doc } = this;
    const parts = sceneChanges(doc, p.scene)?.parts ?? [];
    const titles = parts.filter((x) => x.title);
    if (titles.every((x) => x.is === 'KEPT')) return false;
    const now = new Map<string, string[]>(titles.flatMap((x) => x.places.map((y) => [y.shot, []])));
    const taken = new Set(
      titles.flatMap((x) => (x.is === 'KEPT' || x.is === 'REWORDED' ? [x.places[0].shot] : [])),
    );
    for (const x of titles) {
      if (x.is === 'GONE') continue;
      let shot = x.places[0]?.shot;
      if (x.is === 'NEW' || x.is === 'MOVED') {
        const { before, after } = besideTitle(parts, parts.indexOf(x), (y) => y.places.length > 0);
        shot =
          titlePicture(before?.places[before.places.length - 1].shot, after?.places[0].shot, taken) ??
          (p.shots.find((m) => !p.leftOver.includes(m)) ?? p.shots[0]).shot.id;
        taken.add(shot);
      }
      if (shot) now.set(shot, [...(now.get(shot) ?? []), p.scene.beats[x.index!].super]);
    }
    const { fps } = filmTimeline(doc);
    const captions = captionStrips(doc.listStrips());
    // a film that was made without them, or had them taken out, stays without
    const wanted =
      captions.some((s) => s.shot) || !doc.shotFilmIds().some((id) => doc.getShotFilm(id).plan?.caption);
    const loose = looseCaptions(doc);
    const caption = new Map(
      [...now.keys()].map((id) => [id, captionsOf(id, this.planOf(id), loose).join('\n')]),
    );
    /** The strip with a shot's texts, also when somebody laid it over another picture or wrote it otherwise. */
    const captionOn = (shot: string, text: string) =>
      captions.find((s) => s.shot === shot && s.text === text) ??
      captions.find((s) => text && s.text === text && caption.get(s.shot ?? '') !== text) ??
      captions.find((s) => s.shot === shot && ![...caption].some(([id, x]) => id !== shot && x === s.text));
    const goes = new Map([...now].map(([shot, texts]) => [shot, texts.join('\n')]));
    // a title that goes to another picture as it is keeps whatever was set on it
    const given = new Map<string, string>();
    for (const [shot, text] of goes) {
      if (!text || caption.get(shot)) continue;
      const from = [...goes].find(([id, t]) => caption.get(id) === text && t !== text && !given.has(id))?.[0];
      const strip = from && captionOn(from, text);
      if (!strip) continue;
      given.set(from, shot);
      if (strip.shot === from) doc.updateStrip(strip.id, { shot });
    }
    const takenOver = new Set(given.values());
    for (const [shot, text] of goes) {
      const was = given.has(shot) ? '' : caption.get(shot)!;
      if (text === was && !given.has(shot)) continue;
      const strip = given.has(shot) ? undefined : captionOn(shot, was);
      if (strip && text) {
        const { frame_length } = presetTitle('CAPTION', text, { frame: filmFrameShape(doc), fps });
        doc.updateStrip(strip.id, {
          name: captionName(text),
          text,
          frame_length: Math.max(strip.frame_length, frame_length),
        });
      } else if (strip) doc.removeStrip(strip.id);
      else if (!was && text && wanted && !takenOver.has(shot)) addCaption(doc, shot, text, fps);
      this.plan(shot, ({ caption: _was, ...plan }) => (text ? { ...plan, caption: text } : plan));
    }
    return true;
  }

  /** Tells the plans in the notes of the shots again, where these told them before. */
  private note(): void {
    const { doc } = this;
    let some = false;
    const shots = getShots(doc).map((s) => {
      const plan = this.told.has(s.id) ? this.planOf(s.id) : null;
      const notes = plan ? describePlan(plan) : s.notes;
      if (notes === s.notes) return s;
      some = true;
      return { ...s, notes };
    });
    if (some) setShots(doc, shots);
  }

  // ------------------------------------------------------------------ the steps

  private carryOut(s: ConformStep, p: ConformPlan): void {
    if (s.do === 'MAKE') return this.make(s, p);
    const through = p.through.get(s.shot);
    if (s.do === 'TAKE') return this.take(s, p, through);
    if (s.edit) this.ripple(this.inside(s.shot, this.today(s.edit)), s.shot, through);
    if (s.do === 'FILL') return this.fill(s, p);
    if (s.part.is === 'REWORDED') this.entry(s.shot, s.part, s.place, { length: s.length, skip: s.skip });
  }

  /** Changes what a plan keeps of a line or an action. */
  private entry(
    shot: string,
    part: ScriptChange,
    place: ScriptPartPlace,
    to: { length: number; skip?: number },
  ): void {
    this.plan(shot, (plan) =>
      part.what === 'LINE'
        ? {
            ...plan,
            lines: plan.lines.map((l) =>
              l.line === part.index && l.skip === place.skip ? { ...l, ...to } : l,
            ),
          }
        : {
            ...plan,
            beats: plan.beats?.map((b) => (b.beat === part.index ? { ...b, length: to.length } : b)),
          },
    );
  }

  private take(
    s: Extract<ConformStep, { do: 'TAKE' }>,
    p: ConformPlan,
    through: ReadonlyMap<string, string> | undefined,
  ): void {
    const { doc } = this;
    const by = s.parts.reduce((n, x) => n + x.wait + x.length, s.rest);
    const edit = this.inside(s.shot, { after: this.now(s.after), delta: by });
    const { after } = edit;
    const mine = (x: { line?: number; beat?: number }) =>
      s.then!.what === 'LINE' ? x.line === s.then!.index : x.beat === s.then!.index;
    const plan = this.planOf(s.shot);
    const was = s.then && [...(plan?.lines ?? []), ...(plan?.beats ?? [])].find(mine);
    const voice = s.then && p.voices.get(s.then);
    const strip = voice ? doc.getStrip(voice.strip) : undefined;
    this.ripple(edit, s.shot, through);
    this.plan(s.shot, (now) => {
      // what is there lasts as long as before, and what began with the shot begins after them
      const as = <T extends { line?: number; beat?: number; frame: number; length: number }>(
        x: T,
        old: T,
      ): T =>
        was && mine(x) ? { ...x, frame: was.frame + by, length: was.length } : { ...x, length: old.length };
      return {
        ...now,
        lines: now.lines.map((x, i) => as(x, plan!.lines[i])),
        ...(now.beats ? { beats: now.beats.map((x, i) => as(x, plan!.beats![i])) } : {}),
      };
    });
    if (strip && doc.getStrip(strip.id)?.frame_start === strip.frame_start) {
      const { speed } = doc.getShotFilm(s.shot);
      doc.updateStrip(strip.id, {
        frame_start: strip.frame_start + Math.round(by / (speed > 0 ? speed : 1)),
      });
    }
    let frame = after + 1 - this.shot(s.shot).frame_start;
    this.add(
      p,
      s.shot,
      s.parts.map((x) => {
        const at = frame + x.wait;
        frame = at + x.length;
        return { ...x, frame: at };
      }),
    );
  }

  private fill(s: Extract<ConformStep, { do: 'FILL' }>, p: ConformPlan): void {
    const line = s.part.part.what === 'LINE';
    this.plan(s.shot, (plan) => ({
      ...plan,
      purpose: plan.purpose === 'REACTION' ? (line ? 'SINGLE' : 'ACTION') : plan.purpose,
      text: plan.text.replace(/^[^.“”]* listens\.\s*/, ''),
    }));
    this.add(p, s.shot, [{ ...s.part, frame: s.part.wait }]);
  }

  /** Cuts a shot in two at a scene frame; what lies on the second half goes on with it. */
  private part(id: string, frame: number, name: string): string {
    const { doc } = this;
    const at = filmTimeline(doc).shots.find((s) => s.shot.id === id)!;
    const second = newShotId();
    const shots = getShots(doc);
    const i = shots.findIndex((s) => s.id === id);
    const halves = splitShot(
      { shot: shots[i], film: doc.getShotFilm(id) },
      (frame - shots[i].frame_start) / at.speed,
      { id: second, name },
    )!;
    setShots(doc, [...shots.slice(0, i), halves.first.shot, halves.second.shot, ...shots.slice(i + 1)]);
    doc.updateShotFilm(id, halves.first.film);
    doc.updateShotFilm(second, halves.second.film);
    const next = filmTimeline(doc).shots.find((s) => s.shot.id === second)!;
    for (const s of doc.listStrips())
      if (s.shot === id && at.start + s.frame_start >= next.start)
        doc.updateStrip(s.id, { shot: second, frame_start: at.start + s.frame_start - next.start });
    return second;
  }

  private make(s: Extract<ConformStep, { do: 'MAKE' }>, p: ConformPlan): void {
    const { doc } = this;
    const { fps } = filmTimeline(doc);
    const after = this.now(s.after);
    const next = s.split === null ? s.before : this.part(s.behind!, this.now(s.split), s.rest);
    const staged = shotsOfPlan(
      { number: p.scene.number, beats: p.scene.beats, plan: s.shots, start: after + 1, names: s.names },
      fps,
    );
    const end = staged[staged.length - 1].shot.frame_end;
    for (const x of getShots(doc)) if (x.enabled) this.giveUp(x, after);
    this.ripple({ after, delta: end - after });
    const before = filmTimeline(doc);
    const list = getShots(doc);
    const first = list.findIndex((x) => x.id === next);
    const at = first >= 0 ? first : list.findIndex((x) => x.id === s.behind) + 1;
    if (s.behind) staged[0].shot.continuity = 'continuous';
    const own = this.shared(s.behind, next);
    keepingDirections(doc, () => {
      setShots(doc, [...list.slice(0, at), ...staged.map((x) => x.shot), ...list.slice(at)]);
      for (const x of staged) doc.updateShotFilm(x.shot.id, { scene: p.scene.number, plan: x.plan, ...own });
    });
    if (!s.behind) openEarlier(doc, p.scene.number, end - after);
    // who opens the scene now opens it as the one before did
    if (!s.behind && next && !doc.approvedShots().has(next)) {
      const { transition, gap } = doc.getShotFilm(next);
      doc.updateShotFilm(staged[0].shot.id, { transition, gap });
      doc.updateShotFilm(next, { transition: null, gap: 0 });
    }
    if (end > doc.getScene().frame_end) doc.updateScene({ frame_end: end });
    for (const name of followCut(doc, before)) this.music.add(name);
    this.made.set(p, [...(this.made.get(p) ?? []), ...staged.map((x) => x.shot.id)]);
  }

  /** A shot that is on before and after new ones gives up the few frames it has on one side: they would part it. */
  private giveUp(shot: ShotData, after: number): void {
    const { doc } = this;
    const film = doc.getShotFilm(shot.id);
    const speed = film.speed > 0 ? film.speed : 1;
    const over = overlapAt(shot, after);
    if (!over || over.frames > doc.getScene().fps * speed * OVERLAP_S) return;
    const now = over.side === 'START' ? { frame_start: after + 1 } : { frame_end: after };
    keepingDirections(doc, () =>
      setShots(
        doc,
        getShots(doc).map((x) => (x.id === shot.id ? { ...x, ...now } : x)),
      ),
    );
    if (over.side === 'END') return;
    doc.updateShotFilm(shot.id, movedPlan(film, -over.frames));
    const moves = new Map([[shot.id, -Math.round(over.frames / speed)]]);
    for (const [id, frame_start] of stripsAfterTrim(
      doc.listStrips().filter((s) => !s.lock),
      moves,
    ))
      doc.updateStrip(id, { frame_start });
  }

  /** What two neighbours have of their own, as far as it is the same. */
  private shared(a: string | null, b: string | null): Partial<ShotFilmData> {
    const [x, y] = [a, b].map((id) => (id ? this.doc.getShotFilm(id) : null));
    const one = x ?? y;
    if (!one) return {};
    return Object.fromEntries(
      SHARED.flatMap((k) =>
        one[k] !== undefined && (!x || !y || jsonEqual(x[k], y[k])) ? [[k, structuredClone(one[k])]] : [],
      ),
    );
  }

  /** The shots of which nothing is left, without those somebody has approved. */
  private leftOver(): { plan: ConformPlan; shot: ShotData }[] {
    const approved = this.doc.approvedShots();
    return this.plans.flatMap((plan) =>
      plan.leftOver.flatMap(({ shot }) => (approved.has(shot.id) ? [] : [{ plan, shot }])),
    );
  }

  private takeOut(): void {
    const gone = this.leftOver();
    if (!gone.length) return;
    const names = new Map(gone.map(({ shot }) => [shot.id, shot.name]));
    const r = takeShotsOut(this.doc, new Set(names.keys()), { cameras: true });
    for (const x of r.music) this.music.add(x);
    this.went = wentWith(r.goes, names);
    for (const { plan, shot } of gone) this.removed.set(plan, [...(this.removed.get(plan) ?? []), shot.name]);
  }

  /** What apply would take out with the shots of which nothing is left. */
  tellWhatGoes(): void {
    const names = new Map(this.leftOver().map(({ shot }) => [shot.id, shot.name]));
    const old = new Set(
      this.plans.flatMap((p) =>
        p.changes.parts.flatMap((x) => (x.is === 'KEPT' ? [] : (p.voices.get(x)?.strip ?? []))),
      ),
    );
    const { goes } = cutOutOf(this.doc, new Set(names.keys()));
    this.went = wentWith(
      goes.filter((s) => !old.has(s.id)),
      names,
    );
  }

  /** Gives new action the time its people need where it has less; false when none does. */
  private giveTime(): boolean {
    const { doc } = this;
    let some = false;
    const approved = doc.approvedShots();
    for (const { scene, changes, stays } of this.plans) {
      const fresh = changes.parts.filter(
        (p) => p.what === 'BEAT' && !p.title && (p.is === 'NEW' || p.is === 'REWORDED') && !stays.has(p),
      );
      const times = fresh.length ? sceneTimes(doc, scene) : null;
      const acted = times && performScene(doc, scene, { replace: false, apply: false, heard: false });
      if (!acted) continue;
      const { pace } = coveredAs(doc, scene.number, this.o);
      const needs = fresh.flatMap(({ index }) => {
        const { from, to } = times.beats[index!];
        const lacks = Math.min(GIVEN_S, (acted.needs.get(index!) ?? 0) - (to - from) / times.fps);
        const by = lacks / Math.max(1, Math.sqrt(pace));
        return by > MISSED_S ? [{ beat: index!, by, to }] : [];
      });
      const span = sceneSpan(doc, scene.number);
      const info = doc.getFilm().scenes[scene.number];
      const ours = span ? untouchedActing(doc, info?.acting, span) : new Set<string>();
      for (const { beat, by } of needs.sort((a, b) => b.to - a.to)) {
        const of = (s: ShotData) => this.planOf(s.id)?.beats?.find((b) => b.beat === beat);
        const shot = getShots(doc)
          .filter((s) => s.enabled && doc.getShotFilm(s.id).scene === scene.number && of(s))
          .sort((a, b) => a.frame_start - b.frame_start)
          .pop();
        if (!shot) continue;
        const { frame, length } = of(shot)!;
        const still = shotStillness(doc, shot, filmTimeline(doc), ours);
        const from = shot.frame_start + frame;
        const after = whereStill(still, from, from + length - 1, true);
        if (getShots(doc).some((s) => approved.has(s.id) && s.frame_start <= after && s.frame_end > after))
          continue;
        const { speed } = doc.getShotFilm(shot.id);
        const delta = Math.round(by * times.fps * (speed > 0 ? speed : 1));
        this.ripple({ after, delta }, shot.id, still.through);
        this.plan(shot.id, (plan) => ({
          ...plan,
          beats: plan.beats?.map((b) => (b.beat === beat ? { ...b, length: length + delta } : b)),
        }));
        some = true;
      }
    }
    return some;
  }

  // ------------------------------------------------------------------ what is told

  report(p: ConformPlan): Omit<ConformedScene, 'seconds' | 'longer'> {
    const { doc } = this;
    const { fps } = filmTimeline(doc);
    const made = new Set(this.made.get(p));
    const removed = this.removed.get(p) ?? [];
    const shots = getShots(doc).filter((s) => made.has(s.id));
    const next = this.next(p);
    const settled = next.some((c) => c.operator === 'film.perform')
      ? settledInScene(doc, p.scene.number)
      : [];
    return {
      number: p.scene.number,
      heading: p.scene.heading,
      kept: p.changes.parts.filter((x) => x.is === 'KEPT').length,
      parts: p.changes.parts.filter((x) => x.is !== 'KEPT').map((x) => toldPart(p, x)),
      made: shots.map((s) => ({
        ...reportOf(
          s,
          this.planOf(s.id),
          fps,
          s.camera ? (doc.getObject(s.camera)?.name ?? null) : null,
          this.blind.get(s.id) ?? null,
        ),
        ...(this.missing.has(s.id) ? { missing: this.missing.get(s.id)! } : {}),
      })),
      left_over: p.leftOver.map((m) => m.shot.name).filter((n) => !removed.includes(n)),
      removed,
      next,
      ...this.unsure(p),
      ...(settled.length ? { approved: settled.map((id) => this.shot(id).name) } : {}),
    };
  }

  /** New action with somebody who goes or reaches: with apply it gets the time they turn out to need (giveTime). */
  private unsure(p: ConformPlan): Pick<ConformedScene, 'may_take_longer'> {
    if (this.o.apply) return {};
    const cast = new Set(sceneCast(this.doc, p.scene).flatMap((x) => (x.actor ? [x.who] : [])));
    const list = p.changes.parts.filter((x) => {
      if (x.what !== 'BEAT' || x.title || !(x.is === 'NEW' || x.is === 'REWORDED') || p.stays.has(x))
        return false;
      const { by, with: others, deeds } = p.scene.beats[x.index!];
      return (
        [by, ...others].some((n) => !!n && cast.has(n)) &&
        deeds.some((d) => d.kind !== 'LOOK' && d.kind !== 'FACE')
      );
    });
    return list.length ? { may_take_longer: list.map((x) => x.text) } : {};
  }

  /** The calls that finish a scene: voices for what is said, acting, subtitles; only what the film has already. */
  private next(p: ConformPlan): FilmCall[] {
    const { doc } = this;
    const { number } = p.scene;
    const other = p.changes.parts.filter((x) => x.is !== 'KEPT' && x.is !== 'MOVED' && !x.title);
    if (!other.length) return [];
    const lines = other.some((x) => x.what === 'LINE' && x.is !== 'GONE' && !p.stays.has(x));
    const strips = doc.listStrips();
    const out: FilmCall[] = [];
    if (lines && strips.some((s) => s.sound && doc.getSound(s.sound)?.speech))
      out.push(filmCall('sound.speak_script', { scene: number }));
    if (doc.getFilm().scenes[number]?.acting) out.push(filmCall('film.perform', { scene: number }));
    if (strips.some((s) => s.type === 'SUBTITLE') && strips.length < MAX_STRIPS)
      out.push(filmCall('film.subtitles', { scene: number }));
    return out;
  }
}

const wentWith = (strips: readonly StripData[], shots: ReadonlyMap<string, string>): ConformResult['went'] =>
  strips.map((s) => ({ strip: s.name, shot: shots.get(s.shot!) ?? '' }));

function toldPart(p: ConformPlan, x: ScriptChange): ConformedPart {
  const stays = p.stays.get(x);
  const does = p.does.get(x);
  return {
    is: x.is,
    what: x.what,
    ...(x.speaker ? { speaker: x.speaker } : {}),
    text: x.text,
    ...(x.was === undefined ? {} : { was: x.was }),
    shots: p.goes.get(x) ?? [],
    ...(stays ? { not_done: stays } : does ? { does } : {}),
  };
}
