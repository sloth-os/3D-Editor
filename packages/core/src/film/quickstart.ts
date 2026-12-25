import type { SceneDoc } from '../doc/scene-doc';
import type { OperatorContext, ReportLevel } from '../operators/context';
import { OperatorError } from '../operators/context';
import { operatorMemoryRefusal } from '../operators/memory';
import type { OperatorRegistry } from '../operators/registry';
import { filmBreakdown } from './breakdown';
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

const STEPS_OF: Readonly<Record<QuickstartStage, readonly FilmStepId[]>> = {
  SCRIPT: ['breakdown'],
  SHOTS: ['cast', 'sets', 'effects', 'shots'],
  FILM: ['voices', 'acting', 'light', 'titles', 'subtitles', 'music', 'ambience', 'sounds'],
};
/** A step may ask for another round of calls (a set for one scene lets others share it). */
const ROUNDS = 4;

export interface QuickstartLog {
  operator: string;
  params: Record<string, unknown>;
  /** What it warned of. */
  warnings: string[];
  /** Why it did not work; the rest goes on without it. */
  failed?: string;
}

/** Runs operators inside of another one: one undo step, and what they say is kept. */
export class CallRunner {
  readonly log: QuickstartLog[] = [];

  constructor(
    private readonly reg: OperatorRegistry,
    private readonly ctx: OperatorContext,
  ) {}

  run(call: FilmCall, must = false): unknown {
    const entry: QuickstartLog = { operator: call.operator, params: call.params, warnings: [] };
    this.log.push(entry);
    const ctx: OperatorContext = {
      ...this.ctx,
      report: (level: ReportLevel, message: string) => {
        if (level !== 'INFO') entry.warnings.push(message);
      },
    };
    try {
      const def = this.reg.get(call.operator);
      if (!def) throw new OperatorError(`There is no operator ${call.operator}`, 'NOT_FOUND');
      const params = this.reg.parseParams(call.operator, call.params);
      const ready = this.reg.poll(ctx, call.operator);
      if (ready !== true) throw new OperatorError(ready, 'POLL_FAILED');
      const refused = operatorMemoryRefusal(call.operator, ctx, params);
      if (refused) throw new OperatorError(refused, 'OUT_OF_MEMORY');
      return def.execute(ctx, params);
    } catch (err) {
      if (must || !(err instanceof OperatorError)) throw err;
      entry.failed = err.message;
      return null;
    }
  }
}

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
      calls.push(
        filmCall('character.create', { name: label, location: [i * ASIDE_M, 0, 0], ...character }),
      );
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
}

/** Makes the film as far as it is wanted; what is there already stays. `guessed`: scenes whose place nobody knew. */
export function quickstart(run: CallRunner, doc: SceneDoc, o: QuickstartInput): { guessed: string[] } {
  const stage = QUICKSTART_STAGES.indexOf(o.to);
  const guessed: string[] = [];
  for (const c of scriptCalls(o)) run.run(c, c.operator === 'film.script_set');
  steps('SCRIPT');
  if (stage >= 1) {
    if (o.template) for (const c of templateCalls(doc, o.template)) run.run(c);
    steps('SHOTS');
  }
  if (stage >= 2) {
    if (o.look) run.run(filmCall('look.apply_preset', { preset: o.look, target: 'film' }));
    steps('FILM');
    openWithTitle();
  }
  return { guessed };

  /** Does what the steps of a stage ask for, until they ask for nothing else. */
  function steps(of: QuickstartStage): void {
    const sent = new Set<string>();
    for (const id of STEPS_OF[of])
      for (let k = 0; k < ROUNDS; k++) {
        const step = filmSteps(doc).find((s) => s.id === id);
        if (!step || step.state === 'done' || step.state === 'none') break;
        if (step.state === 'optional' && id !== 'subtitles') break;
        const calls = step.calls.map(known).map(adapted).filter((c) => {
          const key = JSON.stringify(c);
          return !/<[^>]+>/.test(key) && !sent.has(key) && sent.add(key);
        });
        if (!calls.length) break;
        for (const c of calls) run.run(c);
      }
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

  /** The first picture lasts as long as its title takes to read. */
  function openWithTitle(): void {
    const film = filmTimeline(doc);
    const [first] = film.shots;
    const title = doc.listStrips().find((s) => s.type === 'TITLE' && s.shot === first?.shot.id);
    if (!first || !title) return;
    const lacks = title.frame_start + title.frame_length + Math.round(film.fps / 2) - first.length;
    if (lacks > 2)
      run.run(filmCall('film.shot_time', { shot: first.shot.id, by: Math.round((lacks / film.fps) * 100) / 100 }));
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
