import { defaultSceneInfo } from '../doc/film-defaults';
import type { SceneDoc } from '../doc/scene-doc';
import type { DeskAngle, DeskFraming, DeskMove, ShotData } from '../doc/types';
import { DeskScene } from '../desk/layout';
import { getShots, MAX_SHOTS, setShots } from '../desk/shots';
import { OperatorError, type OperatorContext } from '../operators/context';
import { filmBreakdown, numberScenes } from './breakdown';
import { giveTime, partWay, planCoverage, type CoverageStyle, type CoverageShot } from './coverage';
import { freeStripChannel, MAX_STRIPS } from './edit';
import { savedCameras } from './other-cuts';
import { clearActing, performScene } from './perform';
import type { ScriptScene } from './scenes';
import { sceneTimes } from './scene-times';
import { captionName } from './script-changes';
import { keepApproved } from './settled';
import { camerasOfScene, framingOfThing, shotsOfPlan, thingHasCome } from './stage-shots';
import { comeWithShots, refreshStaging, stageForShots, type StagedPlaces } from './staging';
import { filmTimeline } from './timeline';
import { filmFrameShape, presetTitle } from './titles';

/*
 * The shots of the script's scenes: planned (coverage.ts), put into the cut in the script's order and
 * into the scene's timeline, given cameras (stage-shots.ts) and tied to their scenes. What is there
 * stays unless its scene is to be replaced.
 */

export interface ShotsFromScriptOptions {
  /** Scene numbers (none: every scene). */
  scenes?: readonly string[];
  style: CoverageStyle;
  pace: number;
  /**
   * AUTO: cameras for shots that have none, and for those of a thing that was not there before; AGAIN: also
   * anew for those made from the script; NONE.
   */
  cameras: 'AUTO' | 'AGAIN' | 'NONE';
  /** Whether who is not in a scene yet is put on the marks of its set. */
  stage: 'AUTO' | 'NONE';
  /** Free scene frames between two script scenes, more where one dissolves into the next. */
  handles: number;
  replace: boolean;
  captions: boolean;
  /** False: only tells the plan. */
  apply: boolean;
}

export interface ShotReport {
  id: string | null;
  name: string;
  purpose: string;
  framing: DeskFraming | null;
  angle: DeskAngle | null;
  move: DeskMove | null;
  who: string[];
  what: string;
  /** Scene frames, and seconds in the film. */
  frame_start: number;
  frame_end: number;
  seconds: number;
  camera: string | null;
  /** Why it has no camera. */
  no_camera?: string;
  /** Its camera sees them only past what stands in the way. */
  blocked?: true;
  /** The thing it is to show that no object is called: it shows the place. */
  missing?: string;
  /** What is said in it, and from which scene frame. */
  lines: { speaker: string; text: string; frame: number }[];
  shows: string;
}

export interface SceneShotsReport {
  number: string;
  heading: string;
  /** MADE, KEPT (it had shots), CAMERAS (its shots got cameras), PLAN (nothing was changed). */
  done: 'MADE' | 'KEPT' | 'CAMERAS' | 'PLAN';
  seconds: number;
  scene_frames: [number, number] | null;
  film_frames: [number, number] | null;
  shots: ShotReport[];
}

export interface ShotsFromScriptResult {
  scenes: SceneShotsReport[];
  made: number;
  with_camera: number;
  removed: number;
  film_seconds: number;
  /** Who was given a place, scene by scene. */
  staged: StagedPlaces[];
  /** Numbers of the scenes whose people acted (film.perform) for the shots before, and stand still now. */
  stopped: string[];
}

/** The film's shots by the number of their script scene. */
function byScene(doc: SceneDoc, shots: readonly ShotData[]): Map<string, ShotData[]> {
  const out = new Map<string, ShotData[]>();
  for (const s of shots) {
    const n = doc.getShotFilm(s.id).scene;
    if (n) out.set(n, [...(out.get(n) ?? []), s]);
  }
  return out;
}

/** Takes shots out of the film, with their cameras and the strips that lie on them. */
export function removeFilmShots(doc: SceneDoc, ids: ReadonlySet<string>): { shots: number; strips: number } {
  const all = getShots(doc);
  const gone = all.filter((s) => ids.has(s.id));
  const kept = all.filter((s) => !ids.has(s.id));
  const used = new Set([...kept.map((s) => s.camera), ...savedCameras(doc)]);
  setShots(doc, kept);
  doc.removeObjects([...new Set(gone.map((s) => s.camera).filter((c): c is string => !!c && !used.has(c)))]);
  let strips = 0;
  for (const s of doc.listStrips())
    if (s.shot && ids.has(s.shot)) {
      doc.removeStrip(s.id);
      strips++;
    }
  for (const id of ids) doc.removeShotFilm(id);
  return { shots: gone.length, strips };
}

/** Names '4-010', '4-020' … that no shot has yet. */
function shotNames(number: string, count: number, taken: ReadonlySet<string>): string[] {
  const make = (tail: string) =>
    Array.from({ length: count }, (_x, i) => `${number}-${String((i + 1) * 10).padStart(3, '0')}${tail}`);
  for (let k = 0; ; k++) {
    const names = make(k ? String.fromCharCode(97 + ((k - 1) % 26)).repeat(Math.ceil(k / 26)) : '');
    if (!names.some((n) => taken.has(n))) return names;
  }
}

/**
 * Where a scene's `frames` begin in the scene's timeline: where its shots were before when they still fit
 * there, else after everything else. `free`: the frames to stay free before it and after it.
 */
function sceneStart(
  others: readonly ShotData[],
  frames: number,
  free: { before: number; after: number },
  first: number,
  before: number | null,
): number {
  if (before !== null) {
    const next = Math.min(
      Infinity,
      ...others.filter((s) => s.frame_end >= before).map((s) => s.frame_start - s.pre_roll),
    );
    if (before + frames + free.after <= next) return before;
  }
  return others.length ? Math.max(...others.map((s) => s.frame_end)) + free.before + 1 : first;
}

/** The scenes with these numbers, in the order of the script. */
export function scenesAsked(all: readonly ScriptScene[], numbers: readonly string[]): ScriptScene[] {
  const wanted = new Set(numbers.map((n) => n.trim().toUpperCase()));
  const missing = [...wanted].filter((n) => !all.some((s) => s.number.toUpperCase() === n));
  if (missing.length)
    throw new OperatorError(
      `The script has no scene ${missing.join(', ')}; its scenes are ${all.map((s) => s.number).join(', ')}`,
      'NOT_FOUND',
    );
  return all.filter((s) => wanted.has(s.number.toUpperCase()));
}

/** How a scene of the script is covered: its shots as they would be made now. */
export function coverageOf(
  now: DeskScene,
  all: readonly ScriptScene[],
  s: ScriptScene,
  o: { style: CoverageStyle; pace: number },
  known?: SceneTakes,
): CoverageShot[] {
  const set = now.doc.getFilm().scenes[s.number]?.set ?? null;
  return planCoverage(s, {
    style: o.style,
    pace: o.pace,
    before: all[s.index - 1] ?? null,
    last: s.index === all.length - 1,
    sizeOf: (thing) => framingOfThing(now, thing, set, s.number),
    ...known,
  });
}

/** Plans, makes and stages the shots of the script. Throws OperatorError with what to do instead. */
export function shotsFromScript(ctx: OperatorContext, o: ShotsFromScriptOptions): ShotsFromScriptResult {
  const { doc } = ctx;
  const all = filmBreakdown(doc).scenes;
  if (!all.length)
    throw new OperatorError('The film has no script yet: write one with film.script_set', 'POLL_FAILED');
  const scenes = o.scenes?.length
    ? scenesAsked(all, o.scenes)
    : all.filter((s) => s.heading || s.parts.length);
  const scene = doc.getScene();
  const fps = scene.fps > 0 ? scene.fps : 24;
  const existing = byScene(doc, getShots(doc));

  const plans = new Map<string, CoverageShot[]>();
  const now = new DeskScene(doc);
  const planOf = (s: ScriptScene, known?: SceneTakes): CoverageShot[] => coverageOf(now, all, s, o, known);
  for (const s of scenes) if (!existing.get(s.number)?.length || o.replace) plans.set(s.number, planOf(s));
  const removed = new Set([...plans.keys()].flatMap((n) => (existing.get(n) ?? []).map((s) => s.id)));
  if (o.apply) keepApproved(doc, removed, 'TIMING', 'it stays in the film');
  const coming = [...plans.values()].reduce((n, p) => n + p.length, 0);
  const count = getShots(doc).length - removed.size + coming;
  if (count > MAX_SHOTS)
    throw new OperatorError(
      `That would make ${count} shots; a project holds at most ${MAX_SHOTS}. Make fewer scenes at a time, a slower ` +
        "pace, or the style 'LYRICAL'",
      'INVALID_PARAMS',
    );

  const reports: SceneShotsReport[] = [];
  if (!o.apply) {
    for (const s of scenes) {
      const plan = plans.get(s.number);
      const shots = plan
        ? shotsOfPlan(
            {
              number: s.number,
              beats: s.beats,
              plan,
              start: 1,
              names: shotNames(s.number, plan.length, new Set()),
            },
            fps,
          )
        : [];
      reports.push({
        number: s.number,
        heading: s.heading,
        done: plan ? 'PLAN' : 'KEPT',
        seconds: round((plan ?? []).reduce((n, p) => n + p.seconds, 0)),
        scene_frames: null,
        film_frames: null,
        shots: shots.map((x) => ({ ...reportOf(x.shot, x.plan, fps, null, null), id: null })),
      });
    }
    return { scenes: reports, made: 0, with_camera: 0, removed: 0, film_seconds: 0, staged: [], stopped: [] };
  }

  // the numbers go into the script first: the shots hang on them
  numberScenes(doc, all);
  const startsBefore = new Map(
    [...existing].map(([n, list]) => [n, Math.min(...list.map((s) => s.frame_start))]),
  );
  // people act on the frames of their shots: with others they act anew
  const still = scenes.filter((s) => existing.get(s.number)?.length && plans.has(s.number));
  const stopped = still.filter((s) => clearActing(doc, s.number).length).map((s) => s.number);
  if (removed.size) removeFilmShots(doc, removed);
  const why = new Map<string, string>();
  const place = new Map(all.map((s) => [s.number, s.index]));
  /** The shots made, by the number of their scene. */
  const made = new Map<string, readonly string[]>();
  /** Puts the planned shots into the film and into the scene's timeline. */
  const put = (): void => {
    for (const s of scenes) {
      const plan = plans.get(s.number);
      if (!plan?.length) continue;
      const others = getShots(doc);
      const frames = Math.round(plan.reduce((n, p) => n + p.seconds, 0) * fps);
      // what dissolves shows both scenes at once: each goes on for half of it into the free frames between them
      const over = plan[0].transition ? Math.round(plan[0].transition.seconds * fps) : 0;
      const start = sceneStart(
        others,
        frames,
        { before: Math.max(o.handles, over), after: o.handles },
        scene.frame_start,
        startsBefore.get(s.number) ?? null,
      );
      const staged = shotsOfPlan(
        {
          number: s.number,
          beats: s.beats,
          plan,
          start,
          names: shotNames(s.number, plan.length, new Set(others.map((x) => x.name))),
          ids: made.get(s.number),
        },
        fps,
      );
      // before the first shot of a later scene
      let at = others.findIndex((x) => (place.get(doc.getShotFilm(x.id).scene) ?? -1) > s.index);
      if (at < 0) at = others.length;
      setShots(doc, [...others.slice(0, at), ...staged.map((x) => x.shot), ...others.slice(at)]);
      for (const x of staged)
        doc.updateShotFilm(x.shot.id, {
          scene: s.number,
          plan: x.plan,
          ...(x.transition ? { transition: x.transition } : {}),
        });
      made.set(
        s.number,
        staged.map((x) => x.shot.id),
      );
      const end = staged[staged.length - 1].shot.frame_end;
      if (end > doc.getScene().frame_end) doc.updateScene({ frame_end: end });
      if (o.captions)
        for (const x of staged) if (x.planned.caption) addCaption(doc, x.shot.id, x.planned.caption, fps);
    }
  };
  put();
  rememberCoverage(doc, [...plans.keys()], o);
  // a film whose script fades out at its end does
  const last = all[all.length - 1];
  if (plans.has(last.number) && /\bFADE|BLACK|ABBLENDE/i.test(last.ending) && !doc.getFilm().fade_out)
    doc.updateFilm({ fade_out: Math.round(1.5 * fps) });

  // the places follow the shots, and who has none gets one before a camera looks for them
  const placed = o.stage === 'AUTO' && o.cameras !== 'NONE' ? stageForShots(doc, scenes) : [];
  if (!placed.length) refreshStaging(doc);
  // what people do takes its time: the scene is cut anew by how long it is, and no shot is over before they are done
  const found = new Set(
    placed.flatMap((r) => r.places.flatMap((p) => (p.kept ? [] : [`${r.number} ${p.who}`]))),
  );
  const known = new Map<string, SceneTakes>();
  for (
    let k = 0;
    k < ROUNDS && takeTheirTime(doc, scenes, plans, o.pace, k < ANEW ? planOf : null, known);
    k++
  ) {
    removeFilmShots(doc, new Set([...made.values()].flat()));
    put();
    comeWithShots(doc, scenes, (number, who) => found.has(`${number} ${who}`));
    refreshStaging(doc);
  }

  const cameras = new Set<string>();
  const blocked = new Set<string>();
  const unmade = new Map<string, string>();
  if (o.cameras !== 'NONE')
    for (const s of scenes) {
      const list = getShots(doc).filter((x) => x.enabled && doc.getShotFilm(x.id).scene === s.number);
      const set = doc.getFilm().scenes[s.number]?.set ?? null;
      const ids = list
        .filter(
          (x) =>
            doc.getShotFilm(x.id).plan && (!x.camera || o.cameras === 'AGAIN' || thingHasCome(doc, x, set)),
        )
        .map((x) => x.id);
      if (!ids.length) continue;
      const r = camerasOfScene(ctx, s, ids);
      for (const x of r.solved) {
        cameras.add(x.id);
        if (x.blocked) blocked.add(x.id);
        if (x.missing) unmade.set(x.id, x.missing);
      }
      for (const x of r.planned) why.set(x.id, x.why);
    }

  const film = filmTimeline(doc);
  for (const s of scenes) {
    const list = getShots(doc).filter((x) => doc.getShotFilm(x.id).scene === s.number);
    const inFilm = film.shots.filter((x) => x.film.scene === s.number);
    const isNew = plans.has(s.number);
    reports.push({
      number: s.number,
      heading: s.heading,
      done: isNew ? 'MADE' : list.some((x) => cameras.has(x.id)) ? 'CAMERAS' : 'KEPT',
      seconds: round(inFilm.reduce((n, x) => n + x.length, 0) / film.fps),
      scene_frames: list.length
        ? [Math.min(...list.map((x) => x.frame_start)), Math.max(...list.map((x) => x.frame_end))]
        : null,
      film_frames: inFilm.length
        ? [inFilm[0].start, inFilm[inFilm.length - 1].start + inFilm[inFilm.length - 1].length - 1]
        : null,
      shots: list.map((x) => ({
        ...reportOf(
          x,
          doc.getShotFilm(x.id).plan ?? null,
          fps,
          x.camera ? (doc.getObject(x.camera)?.name ?? null) : null,
          why.get(x.id) ?? null,
        ),
        ...(blocked.has(x.id) ? { blocked: true as const } : {}),
        ...(unmade.has(x.id) ? { missing: unmade.get(x.id)! } : {}),
      })),
    });
  }
  return {
    scenes: reports,
    made: [...made.values()].flat().length,
    with_camera: cameras.size,
    removed: removed.size,
    film_seconds: round(film.length / film.fps),
    staged: placed,
    stopped,
  };
}

/**
 * Keeps how scenes were covered: what is new in them later is covered in the same way (film.conform). The pauses their
 * people were told to make are in no shot of the new ones: film.perform puts them in again.
 */
function rememberCoverage(
  doc: SceneDoc,
  numbers: readonly string[],
  { style, pace }: Pick<ShotsFromScriptOptions, 'style' | 'pace'>,
): void {
  const scenes = { ...doc.getFilm().scenes };
  const covered = style === 'CLASSIC' && pace === 1 ? undefined : { style, pace };
  let some = false;
  for (const n of numbers) {
    const { covered: was, ...info } = scenes[n] ?? defaultSceneInfo();
    const paused = info.directions?.some((d) => d.paused);
    if (was?.style === covered?.style && was?.pace === covered?.pace && !paused) continue;
    scenes[n] = {
      ...info,
      ...(covered ? { covered } : {}),
      ...(paused ? { directions: info.directions!.map(({ paused: _paused, ...d }) => d) } : {}),
    };
    some = true;
  }
  if (some) doc.updateFilm({ scenes });
}

/** So often shots are given the time that their people need. */
const ROUNDS = 4;
/** … and in the first of these the scene is cut anew by it: how fast somebody goes depends on the time they have. */
const ANEW = 2;
/** Shorter than this nobody misses anything (s), and the most a sentence is given. */
export const MISSED_S = 0.15;
export const GIVEN_S = 4;

/** What going through a scene has told of it: seconds by the place of its sentences (CoverageOptions). */
interface SceneTakes {
  takes: Map<number, number>;
  ways: Map<number, number>;
}

/**
 * Gives sentences the time people need for them where they have less; false when none does. `anew`: plans a scene's
 * shots again by how long things take, so that a long one is cut; without it its shots get longer.
 */
function takeTheirTime(
  doc: SceneDoc,
  scenes: readonly ScriptScene[],
  plans: Map<string, CoverageShot[]>,
  pace: number,
  anew: ((s: ScriptScene, known: SceneTakes) => CoverageShot[]) | null,
  known: Map<string, SceneTakes>,
): boolean {
  let some = false;
  let room = MAX_SHOTS - getShots(doc).length;
  for (const s of scenes) {
    const plan = plans.get(s.number);
    const times = plan && sceneTimes(doc, s);
    const acted = times && performScene(doc, s, { replace: true, apply: false, heard: false });
    if (!plan || !times || !acted) continue;
    const more = new Map<number, number>();
    let own = known.get(s.number);
    if (!own) known.set(s.number, (own = { takes: new Map(), ways: new Map() }));
    // the picture is cut where a way ends
    let ends = false;
    if (anew)
      for (const [beat, seconds] of acted.arrives) {
        if (!partWay(s.beats[beat])) continue;
        const cut = getShots(doc).find(
          (x) => doc.getShotFilm(x.id).scene === s.number && x.frame_start > times.beats[beat].from,
        );
        const off = cut ? (cut.frame_start - times.beats[beat].from) / times.fps - seconds : 0;
        if (Math.abs(off) <= MISSED_S) continue;
        own.ways.set(beat, seconds);
        ends = true;
      }
    for (const [beat, seconds] of acted.needs) {
      const has = (times.beats[beat].to - times.beats[beat].from) / times.fps;
      const lacks = Math.min(GIVEN_S, seconds - has) / Math.max(1, Math.sqrt(pace));
      if (lacks <= MISSED_S) continue;
      more.set(beat, lacks);
      own.takes.set(beat, has + lacks);
    }
    if (!more.size && !ends) continue;
    const cut = anew?.(s, own);
    const fits = !!cut && cut.length - plan.length <= room;
    if (fits) room -= cut.length - plan.length;
    plans.set(s.number, fits ? cut : giveTime(plan, more));
    some = true;
  }
  return some;
}

const round = (v: number): number => Math.round(v * 100) / 100;

export function reportOf(
  s: ShotData,
  plan: ReturnType<SceneDoc['getShotFilm']>['plan'],
  fps: number,
  camera: string | null,
  why: string | null,
): ShotReport {
  return {
    id: s.id,
    name: s.name,
    purpose: plan?.purpose ?? '',
    framing: s.framing,
    angle: s.angle,
    move: s.move === 'locked_off' ? null : s.move,
    who: plan?.who ?? [],
    what: plan?.what ?? '',
    frame_start: s.frame_start,
    frame_end: s.frame_end,
    seconds: round((s.frame_end - s.frame_start + 1) / fps),
    camera,
    ...(why ? { no_camera: why } : {}),
    lines: (plan?.lines ?? []).map((l) => ({
      speaker: l.speaker,
      text: l.text,
      frame: s.frame_start + l.frame,
    })),
    shows: plan?.text ?? s.notes,
  };
}

/** A text the script wants on the picture, on its shot, so many film frames after its first one. */
export function addCaption(
  doc: SceneDoc,
  shot: string,
  text: string,
  fps: number,
  start = Math.round(0.4 * fps),
): void {
  if (doc.listStrips().length >= MAX_STRIPS) return;
  const film = filmTimeline(doc);
  const on = film.shots.find((s) => s.shot.id === shot);
  if (!on) return;
  const title = presetTitle('CAPTION', text, { frame: filmFrameShape(doc), fps });
  doc.addStrip({
    type: 'TITLE',
    name: captionName(text),
    shot,
    frame_start: start,
    channel: freeStripChannel(doc, 'TITLE', { start: on.start + start, length: title.frame_length }, film),
    ...title,
  });
}

/** Scenes of a script by their numbers, for messages. */
export const sceneLabel = (s: Pick<ScriptScene, 'number' | 'heading'>): string =>
  s.heading ? `${s.number} (${s.heading})` : s.number;
