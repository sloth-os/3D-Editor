import type { SceneDoc } from '../doc/scene-doc';
import { DeskScene } from '../desk/layout';
import { createExportRenderDocument } from '../export/document';
import { setAround } from '../fx/home';
import { sampleShot } from '../look/match';
import { finalLook } from '../look/picture';
import { releaseRenderBuffers } from '../render/buffers';
import { filmBreakdown } from './breakdown';
import type { CallRunner } from './call-runner';
import { filmCall, type FilmCall } from './calls';
import { roleActor } from './stage-shots';
import { filmSteps, type FilmStepId } from './steps';
import type { FilmTemplate } from './templates';
import { filmTimeline } from './timeline';

/*
 * A film to begin with: from a template or a script to something that moves and speaks. It is made by the same
 * operators a film maker would call one after the other, in the order of the steps of a film (steps.ts); what a
 * template knows better (who plays, where, in which mood) goes before what the steps would propose.
 */

/** How far to go: the script with what it calls for; people, places and shots; everything. */
export const QUICKSTART_STAGES = ['SCRIPT', 'SHOTS', 'FILM'] as const;
export type QuickstartStage = (typeof QUICKSTART_STAGES)[number];

const STEPS_OF = {
  SCRIPT: ['breakdown'],
  SHOTS: ['cast', 'sets', 'things', 'effects', 'shots'],
  // (lightning strikes in the sky of a picture: once the cameras stand)
  ACTING: ['voices', 'acting', 'effects', 'titles'],
  // (all of these go by the final lengths of the shots)
  LIGHT: ['light'],
  SURFACES: ['surfaces'],
  FINISH: ['subtitles', 'music', 'ambience', 'sounds'],
} as const satisfies Record<string, readonly FilmStepId[]>;
/** Mean brightness a scene in the sun may have, how far its exposure may go down for it, and how many shots tell. */
const BRIGHT = 0.6;
const MOST_STOPS = 1;
const MEASURED_SHOTS = 4;
/** A step may ask for another round of calls (a set for one scene lets others share it). */
const ROUNDS = 4;

/** The calls that write the script of a film and what it is about. */
function scriptCalls(o: QuickstartInput): FilmCall[] {
  const { template: t } = o;
  return [
    ...(o.script ? [filmCall('film.script_set', { text: o.script })] : []),
    filmCall('film.settings', {
      title: o.title,
      ...(o.author ? { author: o.author } : {}),
      ...(o.logline ? { logline: o.logline } : {}),
      fade_in: 24,
    }),
    filmCall('film.script_breakdown', { apply: true }),
    ...Object.entries(t?.scenes ?? {}).map(([number, s]) => filmCall('film.scene', { number, mood: s.mood })),
  ];
}

/** Where somebody of a new film stands before a scene gives them their place: side by side. */
const ASIDE_M = 1.2;

/** What a template says of a film before the steps are asked: its people and its places. */
function templateCalls(doc: SceneDoc, t: FilmTemplate): FilmCall[] {
  const calls: FilmCall[] = [];
  const film = doc.getFilm();
  Object.entries(t.cast).forEach(([role, who], i) => {
    const { character, voice, notes } = who;
    const label = role[0] + role.slice(1).toLowerCase();
    if (character && !roleActor(doc, role))
      calls.push(filmCall('character.create', { name: label, location: [i * ASIDE_M, 0, 0], ...character }));
    calls.push(filmCall('film.role', { name: role, notes, ...(voice ? { voice } : {}) }));
  });
  for (const [number, s] of Object.entries(t.scenes)) {
    if (film.scenes[number]?.set) continue;
    calls.push(
      typeof s.set === 'string'
        ? filmCall('film.scene', { number, set: film.scenes[s.set]?.set ?? null })
        : filmCall('set.create', { ...s.set, scene: number }),
    );
    for (const e of s.effects ?? []) calls.push(filmCall('fx.add', { ...e, scene: number }));
  }
  return calls;
}

/** The things a template puts on others of its sets, once those are there. */
function propCalls(doc: SceneDoc, t: FilmTemplate): FilmCall[] {
  const scene = new DeskScene(doc);
  const film = doc.getFilm();
  return Object.entries(t.scenes).flatMap(([number, s]) => {
    const set = film.scenes[number]?.set;
    if (!set) return [];
    const own = doc.listObjects().filter((o) => setAround(doc, o.collection) === set);
    return (s.props ?? []).flatMap(({ on, prop }) => {
      const under = own.find((o) => o.type === 'MESH' && new RegExp(`\\b${on}\\b`, 'i').test(o.name));
      if (!under || own.some((o) => o.name === prop.name)) return [];
      const { min, max } = scene.bounds(under.id, doc.getScene().frame_start);
      const location = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2]];
      return [filmCall('set.prop', { ...prop, set, location })];
    });
  });
}

export interface QuickstartInput {
  template: FilmTemplate | null;
  /** null: the script the film has. */
  script: string | null;
  title: string;
  author: string;
  logline: string;
  look: string | null;
  style: string;
  to: QuickstartStage;
  /** Whether sets and people get surfaces besides their colours. */
  surfaces: boolean;
}

/** Makes the film as far as it is wanted; what is there already stays. `guessed`: scenes whose place nobody knew. */
export function quickstart(run: CallRunner, doc: SceneDoc, o: QuickstartInput): { guessed: string[] } {
  const stage = QUICKSTART_STAGES.indexOf(o.to);
  const guessed: string[] = [];
  for (const c of scriptCalls(o)) run.run(c, c.operator === 'film.script_set');
  steps('SCRIPT');
  if (stage >= 1) {
    if (o.template) {
      for (const c of templateCalls(doc, o.template)) run.run(c);
      for (const c of propCalls(doc, o.template)) run.run(c);
    }
    steps('SHOTS');
  }
  if (stage >= 2) {
    if (o.look) run.run(filmCall('look.apply_preset', { preset: o.look, target: 'film' }));
    steps('ACTING');
    openWithTitle();
    closeWithEnding();
    if (o.surfaces) steps('SURFACES');
    steps('LIGHT');
    settleExposure();
    steps('FINISH');
  }
  return { guessed };

  /** Does what the steps of a stage ask for, until they ask for nothing else. */
  function steps(of: keyof typeof STEPS_OF): void {
    const sent = new Set<string>();
    for (const id of STEPS_OF[of])
      for (let k = 0; k < ROUNDS; k++) {
        const step = filmSteps(doc).find((s) => s.id === id);
        if (!step || step.state === 'done' || step.state === 'none') break;
        if (step.state === 'optional' && id !== 'subtitles' && id !== 'surfaces') break;
        const calls = step.calls
          .filter(seen)
          .filter((c) => c.operator !== 'fx.bolt' || of !== 'SHOTS')
          .map(known)
          .map(adapted)
          .filter((c) => {
            const key = JSON.stringify(c);
            return !/<[^>]+>/.test(key) && !sent.has(key) && sent.add(key);
          });
        if (!calls.length) break;
        for (const c of calls) run.run(c);
      }
  }

  /** Whom the template knows as a voice only gets no body. */
  function seen(c: FilmCall): boolean {
    const name = c.operator.startsWith('character.') ? String(c.params.name).toUpperCase() : '';
    return o.template?.cast[name]?.character !== null;
  }

  /** A place outdoors the catalog has no word for is a meadow until somebody knows better. */
  function known(c: FilmCall): FilmCall {
    if (c.operator !== 'set.create' || c.params.kind !== '<kind>') return c;
    guessed.push(String(c.params.scene));
    return filmCall(c.operator, { ...c.params, kind: 'MEADOW' });
  }

  function adapted(c: FilmCall): FilmCall {
    if (c.operator === 'film.shots_from_script') return filmCall(c.operator, { ...c.params, style: o.style });
    if (c.operator === 'sound.score') return filmCall(c.operator, { ...c.params, ...o.template?.music });
    return c;
  }

  /**
   * Sunshine, lamps and a bright look add up to pale colours: scenes brighter than a picture should be are taken down
   * to it, all shots of a scene alike.
   */
  function settleExposure(): void {
    const film = filmTimeline(doc);
    const entry = createExportRenderDocument(doc);
    for (const number of new Set(film.shots.map((s) => s.film.scene))) {
      const shots = film.shots.filter((s) => s.film.scene === number && s.shot.camera);
      if (!number || !shots.length) continue;
      const step = Math.max(1, shots.length / MEASURED_SHOTS);
      const samples = Array.from({ length: Math.min(MEASURED_SHOTS, shots.length) }, (_, i) => {
        const { shot } = shots[Math.floor((i + 0.5) * step)];
        return {
          sample: sampleShot(entry, shot, Math.round((shot.frame_start + shot.frame_end) / 2)),
          look: finalLook(doc, shot.id),
        };
      });
      const brightness = (by: number): number =>
        samples.reduce(
          (n, { sample, look }) => n + sample.stats({ ...look, exposure: look.exposure + by }).mean,
          0,
        ) / samples.length;
      let by = 0;
      while (by > -MOST_STOPS && brightness(by) > BRIGHT) by -= 0.1;
      if (by < 0)
        run.run(
          filmCall('look.set', {
            ...{ target: 'scene', id: number },
            exposure: Math.round((samples[0].look.exposure + by) * 100) / 100,
          }),
        );
    }
    releaseRenderBuffers();
  }

  /** The last shot closes the way the story asks for. */
  function closeWithEnding(): void {
    const last = filmTimeline(doc).shots.at(-1);
    if (last && o.template?.ending && !last.film.transition_out)
      run.run(filmCall('film.transition', { shot: last.shot.id, end: true, ...o.template.ending }));
  }

  /** The first picture lasts as long as its title takes to read. */
  function openWithTitle(): void {
    const film = filmTimeline(doc);
    const [first] = film.shots;
    const title = doc.listStrips().find((s) => s.type === 'TITLE' && s.shot === first?.shot.id);
    if (!first || !title) return;
    const lacks = title.frame_start + title.frame_length + Math.round(film.fps / 2) - first.length;
    if (lacks > 2)
      run.run(
        filmCall('film.shot_time', { shot: first.shot.id, by: Math.round((lacks / film.fps) * 100) / 100 }),
      );
  }
}

/** What there is of the film now, in numbers. */
export function quickstartReport(doc: SceneDoc) {
  const script = filmBreakdown(doc);
  const film = filmTimeline(doc);
  return {
    title: doc.getFilm().title,
    seconds: Math.round((film.length / film.fps) * 10) / 10,
    scenes: script.scenes
      .filter((s) => s.heading)
      .map((s) => ({
        number: s.number,
        heading: s.heading,
        shots: film.shots.filter((x) => x.film.scene === s.number).length,
      })),
    cast: script.cast.map((r) => ({ name: r.name, actor: roleActor(doc, r.name) })),
    steps: filmSteps(doc).map((s) => ({ step: s.id, state: s.state, about: s.about })),
  };
}
