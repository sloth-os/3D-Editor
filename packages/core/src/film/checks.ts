import { isOutdated, listOwn } from '../sets/own';
import { ownInUse } from '../sets/swap';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData, StripData } from '../doc/types';
import { SHOT_STATUSES } from '../doc/types';
import { fixesOf, strayOf } from '../clips/fixes';
import { runThrough, type StaleFollow } from '../clips/follow-track';
import { checkShots, subjectBehind, subjectInFrame, type DeskIssueCode } from '../desk/checks';
import { DeskScene } from '../desk/layout';
import { getShots } from '../desk/shots';
import { shotSets } from '../eval/shot-scene';
import { outfitsOf, USUAL_OUTFIT } from '../character/worn';
import { markAccepted } from './accepted';
import { sinceApproval } from './approve';
import { filmBreakdown, tellsLine, type ScriptBreakdown } from './breakdown';
import { isGroupName, isNarratorName } from './beats';
import { castCalls, creditsCall, filmCall, setCall, type FilmCall } from './calls';
import { missingCostumes } from './costume-calls';
import { cutHeadsTold, turnForHeads } from './cut-heads';
import { leftBehind } from './aboard';
import { plateShort, plateStale } from './plates';
import { LONG_SHOT_S, READ_SECONDS } from './coverage';
import { isOnlyHeard } from './scenes';
import { lackingScenes, rewrittenWords, type ScriptChange } from './script-changes';
import { scriptLinePlaces } from './script-lines';
import { actionSeconds, actionVerbs } from './script-words';
import type { FilmHeardCode } from './listen';
import { motionSteps, type FilmMotionCode } from './motion-findings';
import type { FilmSeenCode } from './seen';
import { listed } from './params';
import { missingThing, roleActor, thingNamed } from './stage-shots';
import { marksSeen, marksStand, placedByProgram, type SeenMark } from './camera-mark';
import { marksOutdated, wholeMark } from './camera-marks';
import { outdatedActing, scenesWithoutActing } from './perform';
import { faultWords } from './perform-stage';
import { outdatedStagings } from './staging';
import { staleSwings, withoutSwing } from './swing';
import { breakLines, subtitleLetters, SUBTITLE_RULES } from './subtitles';
import { BUILT_IN_FACES, fontFace, titleFace } from './fonts/face';
import { layoutTitle, titlePlain, titleReadSeconds, TITLE_SAFE, type TitleLayout } from './title-layout';
import { creditsOwed, filmFrameShape } from './titles';
import {
  filmShotAt,
  filmStrips,
  filmTimecode,
  filmTimeline,
  type FilmShot,
  type FilmStrip,
} from './timeline';

/*
 * What is missing or wrong in a film, each finding with what to do about it. The desk's continuity
 * checks (desk/checks.ts) run here scene by scene of the script: the line of action, jump cuts and
 * screen direction belong to one place and its people; a cut to another scene breaks none of them.
 */

export type FilmSeverity = 'error' | 'warning' | 'info';

export const FILM_ISSUE_SEVERITY = {
  no_script: 'info',
  no_shots: 'warning',
  scene_without_shots: 'warning',
  line_without_shot: 'warning',
  scene_rewritten: 'warning',
  scene_number_twice: 'warning',
  role_not_cast: 'info',
  no_scene: 'info',
  unknown_scene: 'warning',
  no_camera: 'error',
  missing_thing: 'warning',
  not_final: 'info',
  set_missing: 'error',
  scene_without_set: 'info',
  places_outdated: 'warning',
  acting_outdated: 'warning',
  acting_fault: 'warning',
  not_acted: 'info',
  costume_missing: 'warning',
  swing_outdated: 'warning',
  fix_astray: 'warning',
  swing_missing: 'info',
  own_model_outdated: 'warning',
  left_behind: 'warning',
  marks_outdated: 'warning',
  head_cut: 'warning',
  nobody_acts: 'info',
  image_missing: 'error',
  movie_missing: 'error',
  plate_stale: 'warning',
  plate_short: 'warning',
  sound_missing: 'error',
  font_missing: 'warning',
  shot_too_short: 'warning',
  shot_too_long: 'warning',
  line_cut_off: 'warning',
  same_framing: 'warning',
  transition_too_long: 'warning',
  transition_no_handles: 'info',
  enters_or_leaves: 'info',
  strip_lost: 'warning',
  strip_empty: 'warning',
  strip_outside: 'warning',
  strip_in_gap: 'info',
  title_too_short: 'warning',
  title_outside: 'warning',
  titles_overlap: 'warning',
  subtitle_too_fast: 'warning',
  subtitle_too_long: 'warning',
  subtitle_length: 'warning',
  subtitles_overlap: 'warning',
  dialogue_overlap: 'warning',
  no_sound: 'warning',
  uncredited: 'warning',
  no_title: 'info',
  no_credits: 'info',
  length_off: 'info',
  notes_open: 'info',
  approved_changed: 'warning',
} as const satisfies Record<string, FilmSeverity>;
export type FilmIssueCode = keyof typeof FILM_ISSUE_SEVERITY;

/** What the script says of the length of anything shorter means nothing (s). */
const SHORT_FILM_S = 6;

export interface FilmFinding {
  /** Those of listening to the film and of looking at its pictures come from listen.ts and seen.ts. */
  code: FilmIssueCode | DeskIssueCode | FilmHeardCode | FilmSeenCode | FilmMotionCode;
  severity: FilmSeverity;
  /** Ids; null when it is about something else. */
  shot: string | null;
  strip: string | null;
  /** Film frame it is seen at, null for the whole film. */
  frame: number | null;
  message: string;
  /** What to do. */
  fix: string;
  /** The call that mends it as it is; absent where somebody has to decide something first. */
  call?: FilmCall;
  /** It is meant so (film.finding_accept): why, and who said it. */
  accepted?: { why: string; by?: string };
}

/** What to do about a finding of the desk. */
const DESK_FIX: Partial<Record<DeskIssueCode, string>> = {
  line_crossed: 'Solve its camera again (desk.shot_solve), or cut to a neutral shot in between',
  jump_cut:
    'Give one of the two another framing or angle with desk.shot_update, or put a reaction between them',
  screen_direction: 'Turn the camera to the other side of the walk, or put a neutral shot in between',
  subject_out_of_frame: 'Choose a wider framing or a move that follows (tracking_follow), or restage',
  camera_inside: 'Solve the camera again (desk.shot_solve), or move what it stands in',
  occluded_subject: 'Solve again from another angle or height, or move the one in front',
  subject_blocked: 'Solve again from another angle, or move what stands in the way',
  subjects_merged: 'Move them apart, or turn the camera with another angle',
  stands_inside: 'Give them another place with film.stage, or a way round it with desk.actor_move',
  off_ground: 'Give them their place again with film.stage, or move them with desk.actor_move',
  actors_overlap: 'Move them apart',
  outside_set: 'Bring it back into the set, or build a larger one',
  physics_unbaked: 'Bake the simulation with desk.physics_bake',
};
/** Those that another look for the camera's place may mend. */
const SOLVED_AGAIN: ReadonlySet<DeskIssueCode> = new Set([
  'line_crossed',
  'camera_inside',
  'occluded_subject',
  'subject_blocked',
  'subject_out_of_frame',
  'subjects_merged',
]);
/** Why what swings is out of date. */
const STALE_WORDS: Readonly<Record<StaleFollow['why'], string>> = {
  MOVED: 'follows a movement that has been changed since',
  TIMED: 'does not cover the frames the scene has now',
  RIG: 'was made for other bones than there are now',
};
/** Moments of a shot at which is looked whether somebody is in its picture. */
const LOOKS = 9;
/** Findings of the desk a film has its own words for, or does not need. */
const DESK_LEFT_OUT: ReadonlySet<DeskIssueCode> = new Set([
  'missing_camera',
  'empty_shot',
  'shot_gap',
  'duration_clamped',
  'plan_mismatch',
]);

const RANK: Readonly<Record<FilmSeverity, number>> = { error: 0, warning: 1, info: 2 };

/** Findings with the worst first, then in the film's order. */
export const sortFindings = (list: readonly FilmFinding[]): FilmFinding[] =>
  [...list].sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.frame ?? 1e9) - (b.frame ?? 1e9));

const secondsOf = (frames: number, fps: number): string => `${(frames / fps).toFixed(1)} s`;
const quoted = (text: string, most = 40): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return `'${t.length > most ? `${t.slice(0, most - 1)}…` : t}'`;
};
const names = (list: readonly string[], most = 8): string =>
  list.length > most ? `${list.slice(0, most).join(', ')} and ${list.length - most} more` : list.join(', ');

export interface FilmCheckOptions {
  /** Shot ids: only what is about them. */
  shots?: readonly string[];
  /** Numbers of script scenes: only what is about them. */
  scenes?: readonly string[];
  /** Whether the desk looks through the cameras too (it reads the scene at every shot). */
  desk?: boolean;
  /** Whether everybody is watched frame by frame too: feet, joints, arms, stillness (motion-findings.ts). */
  motion?: boolean;
  breakdown?: ScriptBreakdown;
  /** Also those that are meant so, with why (`accepted`); else they are left out. */
  accepted?: boolean;
}

/** Looks through the film; the worst first, then in the film's order. */
export function filmChecks(doc: SceneDoc, o: FilmCheckOptions = {}): FilmFinding[] {
  const out: FilmFinding[] = [];
  const film = filmTimeline(doc);
  const { fps } = film;
  const settings = doc.getFilm();
  const script = o.breakdown ?? filmBreakdown(doc);
  const all = getShots(doc);
  let read: DeskScene | null = null;
  /** The scene as the desk reads it, made once. */
  const deskScene = (): DeskScene => (read ??= new DeskScene(doc));
  const add = (
    code: FilmIssueCode,
    message: string,
    fix: string,
    at: { shot?: string | null; strip?: string | null; frame?: number | null } = {},
    call?: FilmCall | false | null,
  ) =>
    out.push({
      code,
      severity: FILM_ISSUE_SEVERITY[code],
      shot: at.shot ?? null,
      strip: at.strip ?? null,
      frame: at.frame == null ? null : Math.round(at.frame),
      message,
      fix,
      ...(call ? { call } : {}),
    });

  checkScript();
  checkFilmShots();
  checkSceneSets();
  checkPlaces();
  checkCostumes();
  if (o.desk !== false) {
    checkDesk();
    checkHeads();
    checkOwnModels();
    checkSwings();
  }
  checkFixes();
  if (o.motion) out.push(...runThrough(motionSteps(doc, { scenes: o.scenes, shots: o.shots })));
  checkMarks();
  checkStrips();
  checkWhole();

  const inScope = scope();
  checkApproved();
  const found = markAccepted(doc, out.filter(inScope));
  return sortFindings(o.accepted ? found : found.filter((f) => !f.accepted));

  /** Which findings the call asked for. */
  function scope(): (f: FilmFinding) => boolean {
    if (!o.shots?.length && !o.scenes?.length) return () => true;
    const ids = new Set(o.shots ?? []);
    for (const s of all) if (o.scenes?.includes(doc.getShotFilm(s.id).scene)) ids.add(s.id);
    return (f) => {
      if (f.shot) return ids.has(f.shot);
      if (f.frame === null) return false;
      const at = filmShotAt(film, f.frame);
      return !!at && ids.has(at.shot.id);
    };
  }

  function checkScript(): void {
    if (!doc.getScript().trim()) {
      if (all.length)
        add(
          'no_script',
          'The film has shots but no script',
          'Write it with film.script_set: breakdown, subtitles and lengths go by it',
        );
      return;
    }
    const seen = new Set<string>();
    const shot = new Set(film.shots.map((s) => s.film.scene));
    for (const s of script.scenes) {
      if (!s.heading && !s.lines.length) continue;
      if (seen.has(s.number))
        add(
          'scene_number_twice',
          `Two scenes of the script have the number ${s.number}`,
          'Give one of them another number between # marks in its heading',
        );
      seen.add(s.number);
      if (all.length && !shot.has(s.number))
        add(
          'scene_without_shots',
          `Scene ${s.number} (${s.heading || 'before the first heading'}) has no shots`,
          `film.shots_from_script {"scene": "${s.number}"} proposes and makes them`,
          {},
          filmCall('film.shots_from_script', { scene: s.number }),
        );
    }
    if (!all.length)
      add(
        'no_shots',
        `The script has ${script.scenes.length} scenes, the film no shots`,
        'film.shots_from_script makes them',
        {},
        filmCall('film.shots_from_script', {}),
      );
    for (const { scene, changes, unheard, other, doubt } of lackingScenes(doc, script.scenes, all)) {
      const { number } = scene;
      // (scene_number_twice tells it: which of the two its shots belong to is for somebody to say)
      if (doubt === 'TWICE') continue;
      const call = filmCall('film.conform', { scene: number, apply: true });
      /** Where a change is told: at its shot, else at the one of what stands before it in the script. */
      const where = (p: ScriptChange) => {
        const i = changes.parts.indexOf(p);
        const near = changes.parts.findLast((x, k) => k <= i && x.places.length > 0);
        const id = near?.places[near.places.length - 1].shot;
        const on =
          film.shots.find((s) => s.shot.id === id) ?? film.shots.find((s) => s.film.scene === number);
        return on ? { shot: on.shot.id, frame: on.start } : {};
      };
      if (doubt) {
        add(
          'scene_rewritten',
          `Hardly anything of scene ${number} (${scene.heading}) is what its shots show: it looks like another scene`,
          'If it is, give the scene of these shots its number back between # marks in its heading, or the shots to ' +
            `their scene with film.shot {"scene"}. film.conform {"scene": "${number}"} tells what would become of them`,
          where(changes.parts[0]),
        );
        continue;
      }
      if (unheard.length)
        add(
          'line_without_shot',
          `Nobody hears ${names(
            unheard.map((p) => quoted(p.text)),
            3,
          )} of scene ${number}: no shot has ${unheard.length > 1 ? 'these lines' : 'this line'}`,
          `film.conform {"scene": "${number}", "apply": true} gives new lines shots, or room in those there are`,
          where(unheard[0]),
          call,
        );
      if (other.length)
        add(
          'scene_rewritten',
          `Scene ${number} was rewritten since its shots were made: ${rewrittenWords(other)}`,
          `film.conform {"scene": "${number}"} tells what it asks of the shots; with "apply": true it does it, and ` +
            'what stays keeps its camera',
          where(other[0]),
          call,
        );
    }
    const uncast = script.cast
      .filter(
        (r) =>
          !isNarratorName(r.name) &&
          !isGroupName(r.name) &&
          !isOnlyHeard(script.scenes, r.name) &&
          !roleActor(doc, r.name),
      )
      .map((r) => r.name);
    if (uncast.length)
      add(
        'role_not_cast',
        `${names(uncast)} ${uncast.length > 1 ? 'have' : 'has'} no actor in the scene`,
        'Add an actor of that name, or give it one with film.role',
        {},
        castCalls(
          script.cast,
          script.cast.filter((r) => r.name === uncast[0]),
        )[0],
      );
  }

  function checkFilmShots(): void {
    const numbers = new Set(script.scenes.map((s) => s.number));
    const sets = new Set(settings.sets.filter((id) => doc.getCollection(id)));
    for (const id of settings.sets)
      if (!sets.has(id))
        add(
          'set_missing',
          `The film names a set that is gone (${id})`,
          'Set film.settings {"sets": […]} to the sets there are',
          {},
          filmCall('film.settings', { sets: [...sets] }),
        );
    for (const [n, s] of Object.entries(settings.scenes))
      if (s.set && !doc.getCollection(s.set))
        add(
          'set_missing',
          `Scene ${n} plays in a set that is gone`,
          `Give it another with film.scene {"number": "${n}", "set": …}`,
          {},
          placeFor(n),
        );

    const unfinished = new Map<string, number>();
    const loose: string[] = [];
    film.shots.forEach((f, i) => {
      const s = f.shot;
      const at = { shot: s.id, frame: f.start };
      if (f.film.status !== 'FINAL') unfinished.set(f.film.status, (unfinished.get(f.film.status) ?? 0) + 1);
      if (!f.film.scene) loose.push(s.name);
      else if (numbers.size && !numbers.has(f.film.scene))
        add(
          'unknown_scene',
          `Shot ${s.name} belongs to scene ${f.film.scene}, which the script does not have`,
          'Give it another scene with film.shot, or number the scene so in the script',
          at,
        );
      if (!s.camera) {
        const planned = f.film.status === 'PLANNED';
        out.push({
          code: 'no_camera',
          severity: planned ? 'info' : 'error',
          ...at,
          strip: null,
          message: `Shot ${s.name} has no camera`,
          fix:
            f.film.plan?.purpose === 'INSERT' &&
            !thingNamed(doc, f.film.plan.what, settings.scenes[f.film.scene]?.set, f.film.scene)
              ? `Make an object called ${quoted(f.film.plan.what)} and call film.shots_from_script for its scene again`
              : f.film.plan
                ? 'Put its people into the scene and call film.shots_from_script for its scene again, or solve it with desk.shot_solve'
                : 'Give it subjects and solve it with desk.shot_solve, or give it a camera with desk.shot_update',
          ...(s.subjects.length && s.subjects.every((id) => doc.getObject(id))
            ? { call: filmCall('desk.shot_solve', { shots: [s.id] }) }
            : {}),
        });
      }
      const { plan } = f.film;
      const about = script.scenes.find((x) => x.number === f.film.scene);
      const thing =
        s.camera && plan
          ? missingThing(doc, s, plan, {
              set: settings.scenes[f.film.scene]?.set ?? null,
              place: about?.place ?? '',
              scene: f.film.scene,
            })
          : null;
      if (thing)
        add(
          'missing_thing',
          `Shot ${s.name} is to show ${quoted(thing)}, but no object is called so: it shows the place`,
          `Make an object or an effect called ${quoted(thing)} and call film.shots_from_script for its scene again`,
          at,
        );
      const missing = (shotSets(settings, f.film) ?? []).filter((id) => !doc.getCollection(id));
      if (missing.length && f.film.sets)
        add(
          'set_missing',
          `Shot ${s.name} plays in a set that is gone`,
          'Set its sets anew with film.shot, or clear them',
          at,
          filmCall('film.shot', { shot: s.id, clear: ['sets'] }),
        );
      if (f.film.board && !doc.getImage(f.film.board))
        add(
          'image_missing',
          `The board of shot ${s.name} is gone`,
          'Give it another image with film.shot {"board": …}, or clear it',
          at,
          filmCall('film.shot', { shot: s.id, clear: ['board'] }),
        );
      checkPlate(f, at);
      checkLength(f, at);
      if (i) checkCut(film.shots[i - 1], f, at);
      checkTransition(f, i ? film.shots[i - 1] : null, at);
      for (const n of f.film.notes)
        if (!n.resolved)
          add(
            'notes_open',
            `Shot ${s.name}, note${n.author ? ` of ${n.author}` : ''}${n.for ? ` for ${n.for}` : ''}: ${quoted(n.text, 120)}` +
              (n.done ? `; done${n.done.by ? ` by ${n.done.by}` : ''}` : ''),
            n.done
              ? 'Look whether it is good, then film.note_set {"resolved": true}'
              : 'Do what it asks for, then film.note_answer {"done": true}',
            { shot: s.id, frame: f.start + (n.frame ?? 0) },
          );
    });
    if (loose.length && numbers.size)
      add(
        'no_scene',
        `${names(loose)} ${loose.length > 1 ? 'belong' : 'belongs'} to no scene of the script`,
        'Say which with film.shot {"scene": …}',
      );
    if (unfinished.size)
      add(
        'not_final',
        `Not finished: ${SHOT_STATUSES.filter((x) => unfinished.has(x))
          .map((x) => `${unfinished.get(x)} ${x.toLowerCase()}`)
          .join(', ')} of ${film.shots.length} shots`,
        'Set the status with film.shot as the work goes on',
      );
  }

  /** Approved shots that are other than they were; only those asked for, each is looked through. */
  function checkApproved(): void {
    for (const [id, a] of doc.approvedShots()) {
      const shot = all.find((s) => s.id === id);
      const at = film.shots.find((s) => s.shot.id === id);
      const where = { shot: id, frame: at?.start ?? null };
      if (!shot || !inScope({ ...where, code: 'approved_changed' } as FilmFinding)) continue;
      const since = sinceApproval(doc, shot, a, at?.length ?? 0);
      if (!since) continue;
      const list = (n: string[]) => listed(n, 6);
      const told = [
        since.frames && `it had ${since.frames[0]} frames and has ${since.frames[1]}`,
        since.changed.length && `changed: ${list(since.changed)}`,
        since.gone.length && `gone: ${list(since.gone)}`,
        since.fresh.length && `new: ${list(since.fresh)}`,
      ].filter(Boolean);
      add(
        'approved_changed',
        `Shot ${shot.name}, approved${a.by ? ` by ${a.by}` : ''} on ${a.at.slice(0, 10)}, is no longer as it ` +
          `was: ${told.join('; ')}`,
        'Look at it: approve it again with film.approve when it is fine so, or take the change back',
        where,
      );
    }
  }

  /** The call that gives a scene a place, when its heading says which. */
  function placeFor(number: string): FilmCall | null {
    const scene = script.scenes.find((s) => s.number === number);
    if (!scene) return null;
    const call = setCall(doc, scene, script.scenes);
    return Object.values(call.params).some((v) => typeof v === 'string' && v.startsWith('<')) ? null : call;
  }

  /** The scenes that have no place yet, once others have one: nothing of the others' shows in them. */
  function checkSceneSets(): void {
    const placeOf = (s: { place: string }): string => s.place.trim().toUpperCase();
    const has = script.scenes.filter((s) => settings.scenes[s.number]?.set);
    if (!has.length) return;
    for (const s of script.scenes) {
      const first = film.shots.find((f) => f.film.scene === s.number);
      if (settings.scenes[s.number]?.set || !first || first.film.sets) continue;
      const twin = has.find((x) => placeOf(x) === placeOf(s));
      add(
        'scene_without_set',
        `Scene ${s.number} (${s.heading}) has no set${twin ? `, though scene ${twin.number} plays at the same place` : ''}: the sets of other scenes do not show in it`,
        twin
          ? `film.scene {"number": "${s.number}", "set": "${settings.scenes[twin.number].set}"} lets it play there`
          : `set.create {"scene": "${s.number}", …} makes one`,
        { shot: first.shot.id, frame: first.start },
        placeFor(s.number),
      );
    }
  }

  /** Whether everybody still begins a scene where it puts them. */
  function checkPlaces(): void {
    for (const n of outdatedStagings(doc)) {
      const first = film.shots.find((f) => f.film.scene === n);
      add(
        'places_outdated',
        `The shots or the people of scene ${n} changed after its places were keyed`,
        `film.stage {"scene": "${n}"} keys them anew`,
        { shot: first?.shot.id, frame: first?.start },
        filmCall('film.stage', { scene: n }),
      );
    }
    for (const n of outdatedActing(doc)) {
      const first = film.shots.find((f) => f.film.scene === n);
      add(
        'acting_outdated',
        `The script, the shots or the places of scene ${n} changed after its people were told to act`,
        `film.perform {"scene": "${n}"} has them act it anew`,
        { shot: first?.shot.id, frame: first?.start },
        filmCall('film.perform', { scene: n }),
      );
    }
    checkFaults();
    for (const { actor, on, scene } of leftBehind(doc)) {
      const first = film.shots.find((f) => f.film.scene === scene);
      const [who, what] = [actor, on].map((id) => doc.getObject(id)?.name ?? id);
      add(
        'left_behind',
        `${who} stands on ${quoted(what)} in scene ${scene}, which goes somewhere without them`,
        `film.stage {"scene": "${scene}"} takes them along`,
        { shot: first?.shot.id, frame: first?.start },
        filmCall('film.stage', { scene }),
      );
    }
    const still = scenesWithoutActing(doc, script.scenes);
    if (still.length)
      add(
        'nobody_acts',
        `Nobody moves in scene ${still.slice(0, 12).join(', ')}${still.length > 12 ? ' …' : ''}`,
        'film.perform has the people act what the script says; or animate them yourself',
        {},
        filmCall('film.perform', { scene: still }),
      );
  }

  /** Models of the film's own that were changed after the sets took them. */
  function checkOwnModels(): void {
    const used = ownInUse(doc);
    const old = listOwn(doc).filter((m) => used.has(m.id) && isOutdated(doc, m));
    if (!old.length) return;
    add(
      'own_model_outdated',
      `${names(old.map((m) => m.name))} ${old.length > 1 ? 'have' : 'has'} been changed since the sets took ${old.length > 1 ? 'them' : 'it'}`,
      'set.swap {"renew": true} shows them as they are now',
      {},
      filmCall('set.swap', { renew: true }),
    );
  }

  /** Hair, scarves and coats that swing after a movement that is another one by now, or not at all. */
  function checkSwings(): void {
    const scenes = o.scenes?.length && !o.shots?.length ? o.scenes : undefined;
    for (const s of runThrough(staleSwings(doc, { scenes }))) {
      const { scene } = s.source;
      const shown =
        film.shots.find((f) => s.frame >= f.shot.frame_start && s.frame <= f.shot.frame_end) ??
        film.shots.find((f) => f.shot.frame_start >= s.frame);
      const mend = { object: s.object.name, outdated: true };
      add(
        'swing_outdated',
        `What swings on ${s.object.name}${scene === undefined ? '' : ` in scene ${scene}`} ${STALE_WORDS[s.why]}`,
        `anim.follow_through ${JSON.stringify(mend)} makes it anew; do it last, after every other change to the movement`,
        {
          shot: shown?.shot.id,
          frame: shown && shown.start + Math.max(0, s.frame - shown.shot.frame_start) / shown.speed,
        },
        filmCall('anim.follow_through', mend),
      );
    }
    for (const { scene, who } of withoutSwing(doc)) {
      const first = film.shots.find((f) => f.film.scene === scene);
      const list = who.map((id) => doc.getObject(id)?.name ?? id);
      add(
        'swing_missing',
        `Hair, scarves or coats of ${names(list)} hang stiffly in scene ${scene}`,
        `anim.follow_through {"scenes": "${scene}"} lets them swing`,
        { shot: first?.shot.id, frame: first?.start },
        filmCall('anim.follow_through', { scenes: scene, object: list }),
      );
    }
  }

  /** Corrections that lie on another movement by now than the one they were made for. */
  function checkFixes(): void {
    for (const object of doc.listObjects())
      for (const fix of fixesOf(object)) {
        if (fix.mute || fix.amount === 0) continue;
        const shows = (frame: number) =>
          film.shots.find((s) => frame >= s.shot.frame_start && frame <= s.shot.frame_end);
        // (one that no shot of the film shows disturbs nobody)
        if (!fix.keys.some((k) => shows(k.frame))) continue;
        const stray = strayOf(doc, object, fix);
        const shown = stray && shows(stray.frame);
        if (!shown) continue;
        const call = (op: string) => `${op} {"object": "${object.name}", "fixes": ["${fix.name}"]`;
        add(
          'fix_astray',
          `The correction ${quoted(fix.name)} of ${object.name} lies on another movement now: at frame ${Math.round(stray.frame)} ${stray.bone} is turned ${Math.round(stray.degrees)}° from how it was when it was made`,
          `Look at it there, and set it anew (anim.fix), weaken it (${call('anim.fix_update')}, "amount": 0.5}) or take it out (${call('anim.fix_remove')}})`,
          {
            shot: shown.shot.id,
            frame: shown.start + (stray.frame - shown.shot.frame_start) / shown.speed,
          },
        );
      }
  }

  /** What did not come out when the people of a scene were told to act, and what nobody does. */
  function checkFaults(): void {
    const old = new Set(outdatedActing(doc));
    for (const [n, { acting }] of Object.entries(settings.scenes)) {
      if (old.has(n)) continue;
      for (const nobody of [false, true]) {
        const faults = (acting?.faults ?? []).filter((f) => !f.who === nobody);
        if (!faults.length) continue;
        const [{ frame }] = faults;
        const mine = film.shots.filter((f) => f.film.scene === n);
        const at = mine.find((f) => frame >= f.shot.frame_start && frame <= f.shot.frame_end) ?? mine[0];
        const told = faults.slice(0, 3).map(faultWords).join('; ');
        const more = faults.length > 3 ? `; and ${faults.length - 3} more` : '';
        add(
          nobody ? 'not_acted' : 'acting_fault',
          `${nobody ? 'Nobody does everything' : 'Not all is done as'} the script says in scene ${n}: ${told}${more}`,
          nobody
            ? 'Put there or make what is missing and call film.perform again, or animate it with keys'
            : `film.stage changes their places, then film.perform {"scene": "${n}"} has them act again`,
          { shot: at?.shot.id, frame: at && at.start + Math.max(0, frame - at.shot.frame_start) },
        );
      }
    }
  }

  /** Who wears something else than the script says, or is to wear what they do not have. */
  function checkCostumes(): void {
    const places = [
      ...Object.entries(doc.getFilm().scenes).map(([scene, { wears }]) => ({
        wears,
        where: { scene },
        as: `scene ${scene}`,
        first: film.shots.find((s) => s.film.scene === scene),
      })),
      ...film.shots.map((s) => ({
        wears: s.film.wears,
        where: { shots: [s.shot.name] },
        as: `shot ${s.shot.name}`,
        first: s,
      })),
    ];
    for (const { wears, where, as, first } of places)
      for (const [actor, name] of Object.entries(wears ?? {})) {
        const who = doc.getObject(actor)?.name;
        if (!who || !first || name === USUAL_OUTFIT || outfitsOf(doc, actor).includes(name)) continue;
        add(
          'costume_missing',
          `${who} has no outfit '${name}' to wear in ${as}, and is seen in the usual clothes`,
          'Give them one of that name with character.outfit, or take the word back: film.costume {"wears": null}',
          { shot: first.shot.id, frame: first.start },
          filmCall('film.costume', { ...where, who, wears: null }),
        );
      }
    for (const c of missingCostumes(doc, script)) {
      const at = c.shots?.[0] ?? film.shots.find((s) => s.film.scene === c.scene);
      if (!at) continue;
      const when = c.shots ? `from shot ${at.shot.name} on` : `in scene ${c.scene}`;
      const wears = c.wears === USUAL_OUTFIT ? 'the usual clothes' : `“${c.wears}”`;
      add(
        'costume_missing',
        `${c.who} is to wear ${wears} ${when}, and the film does not show it: ${quoted(c.text)}`,
        `film.costume puts it on and makes it from these words where there is none; {"wears": "usual"} keeps the clothes ${c.who} has`,
        { shot: at.shot.id, frame: at.start },
        c.call,
      );
    }
  }

  function checkLength(f: FilmShot, at: { shot: string; frame: number }): void {
    const s = f.shot;
    const plan = f.film.plan;
    const seconds = f.length / fps;
    const size = s.framing ? READ_SECONDS[s.framing] : 1.4;
    // one thing is read at a glance, however large it is
    const read = plan?.purpose === 'INSERT' && s.subjects.length === 1 ? Math.min(size, 1.4) : size;
    // what continues in the shot after it needs no time of its own
    if (seconds < read * 0.55)
      add(
        'shot_too_short',
        `Shot ${s.name} (${(s.framing ?? 'no framing').replace(/_/g, ' ')}) lasts ${seconds.toFixed(1)} s; an eye needs about ${read.toFixed(1)} s to read it`,
        'Make it longer, hold its last frame (film.shot hold), or show less in it with a closer framing',
        at,
        longer(f, Math.ceil(read * 0.8 * fps) - f.length),
      );
    const said = plan ? Math.max(0, ...plan.lines.map((l) => (l.frame + l.length) / f.speed)) / fps : 0;
    const kind = plan ? actionVerbs(plan.text)[0]?.kind : undefined;
    const acts = plan ? actionSeconds(plan.text, kind ?? 'STATE') : 0;
    const needs = Math.max(said + 1, acts + (said ? said : 0), read * 2);
    if (seconds > Math.max(LONG_SHOT_S + 0.1, needs * 2))
      add(
        'shot_too_long',
        `Shot ${s.name} lasts ${seconds.toFixed(1)} s${plan ? `; what happens in it needs about ${needs.toFixed(0)} s` : ', a long time for one picture'}`,
        'Cut it shorter, or cut away to a reaction or a detail and back',
        at,
      );
    for (const l of plan?.lines ?? []) {
      const over = (l.frame + l.length) / f.speed - f.length;
      if (over > fps * 0.12 && !isHeardOn(f, l.text, over))
        add(
          'line_cut_off',
          `Shot ${s.name} ends ${secondsOf(over, fps)} before ${l.speaker} has said ${quoted(l.text)}`,
          'Make the shot longer, or let the line go on over the next one (film.shot lines)',
          { shot: s.id, frame: f.start + f.length - 1 },
          longer(f, Math.ceil(over + fps * 0.2)),
        );
    }
  }

  /** Whether the rest of a line is heard over the cut, under the next picture: so many film frames of it. */
  function isHeardOn(f: FilmShot, line: string, rest: number): boolean {
    const cut = f.start + f.length;
    if (cut + rest > film.length + 1) return false;
    return filmStrips(doc, film).some((x) => {
      const said = x.strip.type === 'SOUND' && x.strip.sound && doc.getSound(x.strip.sound)?.speech?.text;
      // (a line ends with a little silence)
      return !!said && x.start < cut && x.start + x.length > cut + rest - fps * 0.2 && tellsLine(said, line);
    });
  }

  /** Makes a shot longer by film frames: with what the scene goes on with, else with its last frame. */
  function longer(f: FilmShot, by: number): FilmCall {
    const more = Math.max(1, by);
    return !f.hold && f.free[1] - f.shot.frame_end >= more * f.speed
      ? filmCall('film.trim', { shot: f.shot.id, end_by: more })
      : filmCall('film.shot', { shot: f.shot.id, hold: f.hold + more });
  }

  function checkCut(a: FilmShot, b: FilmShot, at: { shot: string; frame: number }): void {
    // with both cameras there the desk judges the pictures themselves
    if ((a.shot.camera && b.shot.camera) || b.gap || a.film.scene !== b.film.scene) return;
    const show = (f: FilmShot) =>
      [...(f.film.plan?.who ?? f.shot.subjects), f.film.plan?.what ?? ''].sort().join('|');
    if (!b.shot.framing || a.shot.framing !== b.shot.framing || show(a) !== show(b) || show(a) === '') return;
    if ((a.shot.angle ?? '') !== (b.shot.angle ?? '')) return;
    add(
      'same_framing',
      `Shots ${a.shot.name} and ${b.shot.name} show the same from the same side and distance: the cut would jump`,
      'Give one of them another framing or angle, or put something else between them',
      at,
    );
  }

  function checkTransition(f: FilmShot, before: FilmShot | null, at: { shot: string; frame: number }): void {
    const out = f.film.transition_out;
    if (out && (f.ending?.length ?? 0) < out.length - 1)
      add(
        'transition_too_long',
        f.ending
          ? `Shot ${f.shot.name} is to end with ${out.length} frames of ${out.type.toLowerCase()} and has room for ${f.ending.length}`
          : `Shot ${f.shot.name} does not end with its ${out.type.toLowerCase()}: ${film.shots[f.index + 1]?.transition ? 'the next shot begins with a transition of its own over the same cut' : 'it has no frames for it'}`,
        'Make it shorter with film.transition {end: true}, or take it away with type CUT; frames between the two shots (film.shot {gap}) let both show',
        at,
        filmCall('film.transition', {
          ...{ shot: f.shot.id, end: true },
          ...(f.ending ? { type: out.type, length: f.ending.length } : { type: 'CUT' }),
        }),
      );
    const want = f.film.transition;
    if (!want) return;
    const has = f.transition;
    if (!has || has.length < want.length - 1) {
      add(
        'transition_too_long',
        `The ${want.type.toLowerCase()} into shot ${f.shot.name} is to last ${want.length} frames; its shots leave room for ${has?.length ?? 0}`,
        'Make it shorter with film.transition, or the shots longer',
        at,
        has
          ? filmCall('film.transition', { shot: f.shot.id, type: want.type, length: has.length })
          : filmCall('film.shot', { shot: f.shot.id, clear: ['transition'] }),
      );
      if (!has) return;
    }
    if (!before || f.gap) return;
    const half = Math.ceil(has.length / 2);
    const after = before.hold ? 0 : (before.free[1] - before.shot.frame_end) / before.speed;
    const ahead = (f.shot.frame_start - f.free[0]) / f.speed;
    if (Math.min(after, ahead) >= half - 1) return;
    const lacks = after < half - 1 ? before.shot.name : f.shot.name;
    add(
      'transition_no_handles',
      `In the ${has.type.toLowerCase()} into shot ${f.shot.name} the picture of ${lacks} stands still: only ${Math.max(0, Math.floor(Math.min(after, ahead)))} of the ${half} frames it needs beyond its range are free`,
      'Leave free frames between the two shots in the scene, or make the transition shorter',
      at,
    );
  }

  /**
   * How somebody comes into a shot or goes out of it, who is not in its picture or behind something at one end
   * only and seen for most of it: that is no mistake as it is for the desk. Null: they do not.
   */
  function comesOrGoes(scene: DeskScene, s: ShotData, id: string): string | null {
    const seen = Array.from({ length: LOOKS }, (_, k) => {
      const f = Math.round(s.frame_start + (k / (LOOKS - 1)) * (s.frame_end - s.frame_start));
      return !!subjectInFrame(scene, s.camera!, id, f) && !subjectBehind(scene, s.camera!, id, f);
    });
    const [first, last] = [seen.indexOf(true), seen.lastIndexOf(true)];
    if (first < 0 || last - first + 1 < LOOKS / 2 || seen.slice(first, last).includes(false)) return null;
    const [comes, goes] = [first > 0, last < LOOKS - 1];
    if (!comes && !goes) return null;
    return comes && goes ? 'passes through' : comes ? 'comes into' : 'goes out of';
  }

  /** The marks a shot's camera rests at in the shot, and the scene frames it does. */
  function rests(f: FilmShot): (SeenMark & { frames: [number, number] })[] {
    return marksSeen(f).flatMap((m) =>
      m.rests ? [{ ...m, frames: m.rests.map((x) => f.shot.frame_start + x) as [number, number] }] : [],
    );
  }

  /** Whether the camera of a shot goes through marks as they were laid, and is judged by them. */
  function goesByMarks(f: FilmShot): boolean {
    return !!f.film.camera_marks && marksStand(doc, f.shot);
  }

  /** Whether somebody, or a thing, is seen for most of some frames. */
  function seenFor(s: ShotData, id: string, [a, b]: readonly [number, number]): boolean {
    const looks = [a, Math.round((a + b) / 2), b].filter(
      (f) =>
        subjectInFrame(deskScene(), s.camera!, id, f) !== false &&
        !(deskScene().isActor(id) && subjectBehind(deskScene(), s.camera!, id, f)),
    );
    return looks.length > 1;
  }

  /**
   * Cameras with marks that no longer fit where the people are, or when they speak; and whoever a mark is on and is
   * not seen while the camera rests there.
   */
  function checkMarks(): void {
    const marked = film.shots.filter((f) => f.shot.camera && goesByMarks(f));
    if (!marked.length) return;
    const strips = filmStrips(doc, film);
    for (const f of marked) {
      const filmFrame = (frame: number): number =>
        f.start + Math.round((frame - f.shot.frame_start) / f.speed);
      for (const { mark, own, frames: rest } of rests(f)) {
        const id = own.saw?.object;
        if (!id || !doc.has('objects', id) || seenFor(f.shot, id, rest)) continue;
        out.push({
          code: 'subject_out_of_frame',
          severity: 'error',
          shot: f.shot.id,
          strip: null,
          frame: filmFrame(rest[0]),
          message:
            `${doc.getObject(id)!.name} is not seen at mark ${mark} of shot ${f.shot.name} ` +
            `(${secondsOf(filmFrame(rest[0]) - f.start, fps)} to ${secondsOf(filmFrame(rest[1]) - f.start, fps)} into it)`,
          fix: 'Let the camera turn or go with them there ("then": "TURN" or "FOLLOW"), or give that mark another side',
        });
      }
      const why = marksOutdated(doc, deskScene(), f, strips);
      if (!why) continue;
      add(
        'marks_outdated',
        `The camera of shot ${f.shot.name} goes through marks laid before something changed: ${why.text}`,
        why.gone
          ? 'Give its marks anew with film.camera {shot, marks}'
          : `film.camera {"shot": "${f.shot.name}", "marks": "AGAIN"} lays them by what is there now`,
        { shot: f.shot.id, frame: filmFrame(why.frame) },
        why.gone ? undefined : filmCall('film.camera', { shot: f.shot.id, marks: 'AGAIN' }),
      );
    }
  }

  /** Pictures whose sides cut through the head of somebody who stays there: half a face is seen before all else. */
  function checkHeads(): void {
    const scene = deskScene();
    for (const f of film.shots) {
      const { name, id } = f.shot;
      if (goesByMarks(f)) {
        const { marks } = f.film.camera_marks!;
        for (const { mark, index, frames } of rests(f)) {
          const [frame_start, frame_end] = frames;
          const framing = wholeMark(marks, index).framing ?? null;
          const rest = { ...f.shot, frame_start, frame_end, framing };
          const cut = cutHeadsTold(scene, rest);
          if (!cut) continue;
          const frame = f.start + Math.round((frame_start - f.shot.frame_start) / f.speed);
          const fix = 'Give that mark another x, side_deg or framing with film.camera_mark';
          add('head_cut', `At mark ${mark} of shot ${name} ${cut}`, fix, { shot: id, frame });
        }
        continue;
      }
      const cut = cutHeadsTold(scene, f.shot);
      if (!cut) continue;
      const turn = turnForHeads(scene, f.shot);
      const call = !turn
        ? undefined
        : placedByProgram(doc, f.shot)
          ? filmCall('desk.shot_solve', { shots: [id] })
          : filmCall('film.camera', { shot: id, ...turn });
      add(
        'head_cut',
        `In shot ${name} ${cut}`,
        !call
          ? 'Give it another framing or angle, or stand them farther apart'
          : call.operator === 'desk.shot_solve'
            ? 'Solve its camera again (desk.shot_solve)'
            : `film.camera ${JSON.stringify({ shot: name, ...turn })} turns it away from that`,
        { shot: id, frame: f.start },
        call,
      );
    }
  }

  function checkDesk(): void {
    const scene = deskScene();
    const groups = new Map<string, ShotData[]>();
    for (const f of film.shots) {
      const list = groups.get(f.film.scene) ?? [];
      // two cameras make a cut, whatever goes on over it
      const before = list[list.length - 1];
      list.push(
        before && f.shot.camera !== before.camera ? { ...f.shot, continuity: 'cut' as const } : f.shot,
      );
      groups.set(f.film.scene, list);
    }
    const starts = new Map(film.shots.map((f) => [f.shot.id, f.start]));
    for (const cut of groups.values()) {
      // a planned shot has no view to judge
      const seen = cut.filter((s) => s.camera);
      if (!seen.length) continue;
      for (const i of checkShots(doc, { cut: seen, scene }).issues) {
        if (DESK_LEFT_OUT.has(i.code)) continue;
        // seen with somebody's eyes: the line runs through the camera, and who is there is seen
        const pov = i.shot && cut.find((s) => s.id === i.shot)?.framing === 'pov';
        if (pov && (i.code === 'line_crossed' || i.code === 'absent_in_frame')) continue;
        if (i.code === 'subject_out_of_frame' || i.code === 'subject_blocked') {
          const s = seen.find((x) => x.id === i.shot);
          const [id] = i.objects;
          // a camera that goes through marks shows one after the other; whom they are on, checkMarks tells
          const marked = film.shots.find((f) => f.shot.id === i.shot && f.film.camera_marks);
          if (marked && goesByMarks(marked)) {
            const { marks } = marked.film.camera_marks!;
            // (a shot that shows some of them alone, after a cut, still has the people of all)
            if (marksSeen(marked).length < marks.length || marks.some((m) => m.saw?.object === id)) continue;
            if (rests(marked).some((r) => seenFor(marked.shot, id, r.frames))) continue;
          }
          const way = s && scene.isActor(id) ? comesOrGoes(scene, s, id) : null;
          if (s && way) {
            add(
              'enters_or_leaves',
              `${scene.name(id)} ${way} the picture of shot ${s.name}`,
              'Nothing, where that is meant; else a wider framing, or a move that follows (tracking_follow)',
              { shot: s.id, frame: starts.get(s.id) },
            );
            continue;
          }
        }
        out.push({
          code: i.code,
          severity: i.severity,
          shot: i.shot,
          strip: null,
          frame: i.shot ? (starts.get(i.shot) ?? null) : null,
          message: i.message,
          fix: DESK_FIX[i.code] ?? 'Restage the shot, or solve its camera again with desk.shot_solve',
          ...(i.shot && SOLVED_AGAIN.has(i.code)
            ? { call: filmCall('desk.shot_solve', { shots: [i.shot] }) }
            : {}),
        });
      }
    }
  }

  function checkStrips(): void {
    const strips = filmStrips(doc, film);
    const shape = filmFrameShape(doc);
    const shown = new Set(strips.map((s) => s.strip.id));
    const enabled = new Set(film.shots.map((s) => s.shot.id));
    for (const s of doc.listStrips())
      if (!s.mute && !shown.has(s.id) && s.shot && !enabled.has(s.shot))
        add(
          'strip_lost',
          `Strip ${s.name} hangs on a shot that is not in the film`,
          'Give it another shot or a place in the film with film.strip_move, or remove it',
          { strip: s.id },
          filmCall('film.strip_remove', { strip: s.id }),
        );
    const boxes: { s: FilmStrip; box: NonNullable<TitleLayout['box']> }[] = [];
    for (const f of strips) {
      const s = f.strip;
      const at = { strip: s.id, shot: s.shot, frame: Math.max(0, f.start) };
      const empty = emptyStrip(s);
      if (empty)
        add(empty.code, empty.message, empty.fix, at, filmCall('film.strip_remove', { strip: s.id }));
      if (
        f.start < 0 ||
        (Number.isFinite(f.length) ? f.start + f.length > film.length + 1 : f.start >= film.length)
      )
        add(
          'strip_outside',
          f.start < 0
            ? `Strip ${s.name} begins ${secondsOf(-f.start, fps)} before the film`
            : `Strip ${s.name} ends ${secondsOf(f.start + f.length - film.length, fps)} after the film`,
          f.start < 0
            ? 'Move it (film.strip_move), or cut its start off with film.strip_split'
            : 'Make it shorter, or the film longer with film.settings {"tail": …}',
          at,
          f.start < 0
            ? filmCall('film.strip_move', { strip: s.id, to: 0 })
            : f.start < film.length - 1
              ? filmCall('film.strip_update', {
                  strip: s.id,
                  frame_length: Math.floor(film.length - f.start),
                })
              : filmCall('film.strip_remove', { strip: s.id }),
        );
      if (s.type === 'SUBTITLE' || s.type === 'ADJUSTMENT') {
        const mid = f.start + Math.min(f.length, 1e6) / 2;
        if (mid >= 0 && mid < film.length && !filmShotAt(film, mid))
          add('strip_in_gap', `Strip ${s.name} lies over empty frames`, 'Move it onto a shot', at);
      }
      if ((s.type === 'TITLE' || s.type === 'SUBTITLE') && s.text.trim()) {
        if (s.style.font && !BUILT_IN_FACES[s.style.font] && !fontFace(doc, s.style.font))
          add(
            'font_missing',
            `The font of ${s.name} is gone or damaged: the built-in one is drawn`,
            'Give it another font, or null for the built-in one',
            at,
            filmCall('film.strip_update', { strip: s.id, style: { font: null } }),
          );
        const l = layoutTitle(s.text, s.style, shape, titleFace(doc, s.style));
        if (l.box) {
          checkSafe(f, l.box, shape, at);
          // a roll moves through the picture: it is nowhere for long
          if (s.style.animation !== 'ROLL') boxes.push({ s: f, box: l.box });
        }
        if (s.type === 'TITLE') checkReading(f, at);
        else checkSubtitle(f, at, strips);
      }
    }
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const [a, b] = [boxes[i], boxes[j]];
        const together =
          Math.min(a.s.start + a.s.length, b.s.start + b.s.length) - Math.max(a.s.start, b.s.start);
        if (together < 2) continue;
        const both = [a, b].every((x) => x.s.strip.type === 'SUBTITLE');
        if (!both) {
          const w = Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0);
          const h = Math.min(a.box.y1, b.box.y1) - Math.max(a.box.y0, b.box.y0);
          if (w <= 0 || h <= 0.004) continue;
        }
        add(
          both ? 'subtitles_overlap' : 'titles_overlap',
          `${a.s.strip.name} and ${b.s.strip.name} ${both ? 'are up at the same time' : 'lie on each other'} for ${secondsOf(together, fps)}`,
          both
            ? 'Make the first one shorter, or put both into one subtitle'
            : 'Move one of them in time or in the picture',
          { strip: b.s.strip.id, shot: b.s.strip.shot, frame: Math.max(a.s.start, b.s.start) },
          b.s.start - a.s.start >= fps * 0.8 &&
            filmCall('film.strip_update', {
              strip: a.s.strip.id,
              frame_length: Math.floor(b.s.start - a.s.start),
            }),
        );
      }
    const talk = strips
      .filter((s) => s.strip.type === 'SOUND' && s.strip.bus === 'DIALOGUE' && s.strip.sound)
      .sort((a, b) => a.start - b.start);
    // two who are to speak at once do so in the script
    const dual = scriptLinePlaces(doc, film, script.scenes).filter((l) => l.dual);
    for (let i = 1; i < talk.length; i++) {
      const [a, b] = [talk[i - 1], talk[i]];
      const over = a.start + a.length - b.start;
      if (over < fps * 0.25) continue;
      if (dual.some((d) => Math.abs(d.start - b.start) < fps)) continue;
      add(
        'dialogue_overlap',
        `${a.strip.name} is still speaking for ${secondsOf(over, fps)} when ${b.strip.name} begins`,
        'Move one of them, or make the shot between them longer',
        { strip: b.strip.id, shot: b.strip.shot, frame: b.start },
        filmCall('film.strip_move', { strip: b.strip.id, by: Math.ceil(over) + 1 }),
      );
    }
  }

  /** Whether the pictures of a movie can be had: its record, and the first of its files. */
  function movieGone(id: string): string | null {
    const m = doc.getMovie(id);
    if (!m) return 'is gone';
    return doc.movieFiles?.(m, 0, 'FULL') === null ? 'has no files beside the project' : null;
  }

  function checkPlate(f: FilmShot, at: { shot: string; frame: number }): void {
    const { plate } = f.film;
    if (!plate) return;
    const gone = movieGone(plate.movie);
    const back = filmCall('film.shot', { shot: f.shot.id, plate: null });
    if (gone) {
      add(
        'movie_missing',
        `The finished pictures of shot ${f.shot.name}: their moving picture ${gone}`,
        'Import them again, or show the shot as it is drawn with film.shot {"plate": null}',
        at,
        back,
      );
      return;
    }
    const short = plateShort(f, plate, doc.getMovie(plate.movie)!);
    if (short)
      add(
        'plate_short',
        `Shot ${f.shot.name} has ${short} ${short === 1 ? 'frame' : 'frames'} without a finished picture of its own: the nearest one stands still`,
        'Export its layers again and finish the missing pictures, or make the shot shorter (film.trim)',
        at,
      );
    const c = plateStale(doc, f);
    if (c) {
      const what = [...c.changed, ...c.gone.map((x) => `${x} (gone)`), ...c.fresh.map((x) => `${x} (new)`)];
      add(
        'plate_stale',
        `Shot ${f.shot.name} was changed since its pictures went out to be finished: ${listed(what, 5)}`,
        'Export its layers again and finish them anew, or show it as it is drawn with film.shot {"plate": null}; ' +
          'film.shot {"plate": {"movie": …}} says that its pictures are right as they are',
        at,
      );
    }
  }

  function emptyStrip(s: StripData): { code: FilmIssueCode; message: string; fix: string } | null {
    if (s.type === 'SOUND' && (!s.sound || !doc.getSound(s.sound)))
      return {
        code: 'sound_missing',
        message: `Strip ${s.name} has no sound`,
        fix: 'Give it one with film.strip_update {"sound": …}, or remove it',
      };
    if (s.type === 'IMAGE' && (!s.image || !doc.getImage(s.image)))
      return {
        code: 'image_missing',
        message: `Strip ${s.name} has no image`,
        fix: 'Give it one with film.strip_update {"image": …}, or remove it',
      };
    if (s.type === 'CLIP') {
      const { movie, shot } = s.clip ?? {};
      const gone = movie ? movieGone(movie) : null;
      if (gone)
        return {
          code: 'movie_missing',
          message: `Strip ${s.name}: its moving picture ${gone}`,
          fix: 'Import it again and give it to the strip with film.strip_update {"movie": …}, or remove the strip',
        };
      if (!movie && !(shot && getShots(doc).some((x) => x.id === shot)))
        return {
          code: 'strip_empty',
          message: `Strip ${s.name} shows nothing: its shot is gone`,
          fix: 'Give it another with film.strip_update {"source_shot": …}, or remove it',
        };
    }
    if ((s.type === 'TITLE' || s.type === 'SUBTITLE') && !titlePlain(s.text).trim())
      return {
        code: 'strip_empty',
        message: `Strip ${s.name} has no text`,
        fix: 'Give it a text, or remove it',
      };
    if (s.type === 'ADJUSTMENT' && !Object.keys(s.look ?? {}).length)
      return {
        code: 'strip_empty',
        message: `Strip ${s.name} changes nothing of the look`,
        fix: 'Give it a look with film.strip_update, or remove it',
      };
    return null;
  }

  function checkSafe(
    f: FilmStrip,
    box: NonNullable<TitleLayout['box']>,
    shape: ReturnType<typeof filmFrameShape>,
    at: { strip: string; shot: string | null; frame: number },
  ): void {
    const eps = 0.004;
    const mx = TITLE_SAFE * (shape.x1 - shape.x0) * shape.aspect;
    const my = TITLE_SAFE * (shape.y1 - shape.y0);
    const left = shape.x0 * shape.aspect + mx;
    const right = shape.x1 * shape.aspect - mx;
    const top = shape.y0 + my;
    const bottom = shape.y1 - my;
    const { style } = f.strip;
    const rolls = style.animation === 'ROLL';
    const sides: string[] = [];
    if (box.x0 < left - eps) sides.push('left');
    if (box.x1 > right + eps) sides.push('right');
    if (!rolls) {
      // letters rarely fill the whole height of their line: a quarter of it may stand over
      const slack = style.size * 0.25 + eps;
      if (box.y0 < top - slack) sides.push('top');
      if (box.y1 > bottom + slack) sides.push('bottom');
    }
    if (!sides.length) return;
    // smaller where it does not fit at all, else moved in
    const fits = Math.min(
      (right - left) / (box.x1 - box.x0),
      rolls ? Infinity : (bottom - top) / (box.y1 - box.y0),
    );
    const inward = (a: number, b: number, lo: number, hi: number): number =>
      a < lo ? lo - a : b > hi ? hi - b : 0;
    const round = (v: number): number => Math.round(v * 1000) / 1000;
    const change =
      fits < 1
        ? { size: Math.max(0.01, Math.floor(style.size * fits * 980) / 1000) }
        : {
            x: round(style.x + inward(box.x0, box.x1, left, right) / shape.aspect),
            ...(rolls ? {} : { y: round(style.y + inward(box.y0, box.y1, top, bottom)) }),
          };
    add(
      'title_outside',
      `${f.strip.name} comes closer than ${TITLE_SAFE * 100} % to the ${sides.join(' and ')} edge of the picture`,
      'Make it smaller, break its lines, or move it with style x and y',
      at,
      filmCall('film.strip_update', { strip: f.strip.id, style: change }),
    );
  }

  function checkReading(f: FilmStrip, at: { strip: string; shot: string | null; frame: number }): void {
    if (f.strip.style.animation === 'ROLL') return;
    const need = titleReadSeconds(f.strip.text) * 0.8;
    const seconds = (f.length - (f.strip.fade_in + f.strip.fade_out) / 2) / fps;
    // one word is seen at a glance
    const glance = subtitleLetters(titlePlain(f.strip.text)) <= 12;
    if (seconds < (glance ? 0.6 : need))
      add(
        'title_too_short',
        `${f.strip.name} stands ${secondsOf(f.length, fps)}; ${quoted(titlePlain(f.strip.text))} takes about ${titleReadSeconds(f.strip.text).toFixed(1)} s to read`,
        `Give it ${Math.ceil(titleReadSeconds(f.strip.text) * fps)} frames`,
        at,
        filmCall('film.strip_update', {
          strip: f.strip.id,
          frame_length:
            Math.ceil(titleReadSeconds(f.strip.text) * fps) +
            Math.ceil((f.strip.fade_in + f.strip.fade_out) / 2),
        }),
      );
  }

  function checkSubtitle(
    f: FilmStrip,
    at: { strip: string; shot: string | null; frame: number },
    strips: readonly FilmStrip[],
  ): void {
    const text = titlePlain(f.strip.text);
    const seconds = f.length / fps;
    const letters = subtitleLetters(text);
    const fix = 'Make subtitles anew with film.subtitles, or break this one in two';
    // as long as reading takes, if the next one leaves the room
    const wanted = Math.ceil(
      Math.max(SUBTITLE_RULES.min_seconds, letters / SUBTITLE_RULES.max_cps) * fps + 1e-6,
    );
    const next = Math.min(
      ...strips.filter((x) => x.strip.type === 'SUBTITLE' && x.start > f.start).map((x) => x.start),
    );
    const longer =
      f.start + wanted + SUBTITLE_RULES.gap <= next && wanted <= SUBTITLE_RULES.max_seconds * fps
        ? filmCall('film.strip_update', { strip: f.strip.id, frame_length: wanted })
        : null;
    if (letters / Math.max(seconds, 0.01) > SUBTITLE_RULES.max_cps + 0.5 && letters > 8)
      add(
        'subtitle_too_fast',
        `Subtitle ${quoted(text)} asks for ${Math.round(letters / seconds)} letters a second; ${SUBTITLE_RULES.max_cps} is the most an eye follows`,
        'Give it more time, or fewer words',
        at,
        longer,
      );
    const lines = text.split('\n');
    const longest = Math.max(...lines.map((l) => Array.from(l).length));
    const broken = breakLines(text, SUBTITLE_RULES.max_chars, SUBTITLE_RULES.max_lines);
    if (lines.length > SUBTITLE_RULES.max_lines || longest > SUBTITLE_RULES.max_chars)
      add(
        'subtitle_too_long',
        `Subtitle ${quoted(text)} has ${lines.length} lines of up to ${longest} letters; ${SUBTITLE_RULES.max_lines} of ${SUBTITLE_RULES.max_chars} are the most`,
        fix,
        at,
        broken && filmCall('film.strip_update', { strip: f.strip.id, text: broken.join('\n') }),
      );
    if (
      f.length < Math.floor(SUBTITLE_RULES.min_seconds * fps) - 1 ||
      seconds > SUBTITLE_RULES.max_seconds + 0.1
    )
      add(
        'subtitle_length',
        `Subtitle ${quoted(text)} stands ${seconds.toFixed(1)} s; 0.8 s to ${SUBTITLE_RULES.max_seconds} s are good`,
        seconds > 1 ? fix : 'Let it stand longer, or join it with its neighbour',
        at,
        seconds < 1 && longer,
      );
  }

  function checkWhole(): void {
    if (!film.shots.length) return;
    const strips = filmStrips(doc, film);
    const first = film.shots[0];
    const last = film.shots[film.shots.length - 1];
    const titles = strips.filter((s) => s.strip.type === 'TITLE');
    if (!strips.some((s) => s.strip.type === 'SOUND' && s.strip.sound))
      add(
        'no_sound',
        'The film is silent',
        'Add sounds, voices or music (sound.*) and lay them in with film.strip_add',
        {},
        filmCall(script.scenes.some((s) => s.lines.length) ? 'sound.speak_script' : 'sound.score', {}),
      );
    const opening = Math.max(first.start + first.length, 15 * fps);
    if (!titles.some((s) => s.start < opening))
      add(
        'no_title',
        'The film begins without a title',
        'film.title {"preset": "OPENING"} puts it over the first picture',
        {},
        !!(settings.title || script.title) && filmCall('film.title', { preset: 'OPENING' }),
      );
    if (!titles.some((s) => s.start + s.length > last.start + last.length))
      add(
        'no_credits',
        'Nothing stands after the last shot',
        'film.credits makes the end credits',
        {},
        creditsCall(doc, script.cast),
      );
    const words = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();
    const shown = titles.map((s) => words(titlePlain(s.strip.text)));
    const played = new Set(strips.map((s) => s.strip.sound));
    const set = new Set(titles.map((s) => s.strip.style.font));
    const owed = creditsOwed(doc).filter(
      (c) =>
        (c.kind === 'MODEL' || (c.kind === 'SOUND' ? played : set).has(c.id)) &&
        !shown.some((t) => t.includes(words(c.credit))),
    );
    if (owed.length)
      add(
        'uncredited',
        `No title names ${names(owed.map((c) => quoted(c.credit, 60)))}, whose makers ask for it`,
        'film.credits with replace makes the credits anew with all of them',
        {},
        filmCall('film.credits', { replace: true }),
      );
    const seconds = (last.start + last.length - first.start) / fps;
    const covered = script.scenes.filter(
      (s) => s.heading && film.shots.some((f) => f.film.scene === s.number),
    );
    if (
      covered.length &&
      covered.length === script.scenes.filter((s) => s.heading).length &&
      script.seconds > 0
    ) {
      const ratio = seconds / script.seconds;
      // a few seconds are read too roughly to be compared: a shot has its least length, a line its pause
      const short = Math.max(seconds, script.seconds) < SHORT_FILM_S;
      if (!short && (ratio > 1.6 || ratio < 0.6))
        add(
          'length_off',
          `The shots last ${seconds.toFixed(0)} s; the script reads as ${script.seconds.toFixed(0)} s`,
          ratio > 1
            ? 'See which shots are longer than what happens in them'
            : 'See whether every line and action has its time',
        );
    }
  }
}

/**
 * Findings as film.check answers: counted, each with its shot's name and its timecode, and in words. Those
 * that are meant so count on their own (`accepted`) and are told at the end; `more`: how many were left out.
 */
export function checkReport(doc: SceneDoc, found: readonly FilmFinding[], more = 0) {
  const { fps } = filmTimeline(doc);
  const wrong = found.filter((f) => !f.accepted);
  const meant = found.filter((f) => f.accepted);
  const count = (s: FilmSeverity) => wrong.filter((f) => f.severity === s).length;
  const names = new Map(getShots(doc).map((s) => [s.id, s.name]));
  return {
    errors: count('error'),
    warnings: count('warning'),
    infos: count('info'),
    accepted: meant.length + more,
    findings: [...wrong, ...meant].map((f) => ({
      ...f,
      shot_name: f.shot ? (names.get(f.shot) ?? null) : null,
      timecode: f.frame === null ? null : filmTimecode(f.frame, fps),
    })),
    text: [
      ...(wrong.length ? wrong.map((f) => findingLine(f, fps)) : ['Nothing is missing or wrong.']),
      ...meant.map((f) => `MEANT SO: ${findingLine(f, fps)} ${f.accepted!.why}`),
      ...(more ? [`${more} ${more > 1 ? 'findings are' : 'finding is'} accepted as meant.`] : []),
    ].join('\n'),
  };
}

/** Whether a finding is at least as bad as asked for. */
export const isAsBad = (f: Pick<FilmFinding, 'severity'>, least: FilmSeverity): boolean =>
  least === 'info' || f.severity === 'error' || f.severity === least;

/** A finding in one line, with its place in the film. */
export function findingLine(f: FilmFinding, fps: number): string {
  return `${f.severity.toUpperCase()} ${f.code}${f.frame === null ? '' : ` @ ${filmTimecode(f.frame, fps)}`}: ${f.message}. ${f.fix}.`;
}
