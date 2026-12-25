import { z } from 'zod';
import {
  SOUND_BUSES,
  SOUND_ROOMS,
  type FilmMix,
  type PeopleSoundChoice,
  type PlaceSoundChoice,
  type SoundDesign,
  type SoundRoom,
  type StripData,
} from '../../doc/film-types';
import { defaultSceneInfo } from '../../doc/film-defaults';
import type { SceneDoc } from '../../doc/scene-doc';
import { filmStrips } from '../../film/timeline';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { filmShot } from '../placing';
import { STEP_SHOES, STEP_SURFACES } from '../sfx/steps';
import { DESIGN_PARTS, type DesignPart } from './cue';
import { designSound, type Designed, type DesignOptions } from './design';
import { hear, type HeardPlace } from './hear';
import { MOST_THINGS } from './impacts';
import { PictureReader } from './reader';

/*
 * The operators of sound to picture: the whole sound of a film at once, and what can be chosen for it. The
 * choices are kept, so that making the sound again after a change of the cut keeps to them.
 */

function refuse(message: string, code: 'INVALID_PARAMS' | 'NOT_FOUND' = 'INVALID_PARAMS'): never {
  throw new OperatorError(message, code);
}

function objectOf(doc: SceneDoc, ref: string): string {
  return (doc.resolveObject(ref) ?? refuse(`Object '${ref}' not found`, 'NOT_FOUND')).id;
}

const refList = (what: string, most = 200) =>
  z
    .union([
      z.string().min(1).max(200),
      z.number(),
      z
        .array(z.union([z.string().min(1).max(200), z.number()]))
        .min(1)
        .max(most),
    ])
    .describe(what);
type Refs = z.infer<ReturnType<typeof refList>>;
const asList = (v: Refs): (string | number)[] => (Array.isArray(v) ? v : [v]);

const sceneParam = refList(
  'Only this scene of the script by its number, or a list (default: the whole film)',
).optional();
const shotParam = refList('Only this shot by name, code or id, or a list').optional();
const db = (what: string) => z.number().min(-40).max(12).describe(what);
const again = z
  .boolean()
  .default(false)
  .describe('Also make anew what was changed or removed by hand; otherwise that stays as it is');

/** The most sounds told of one by one in a result. */
const TOLD = 40;

function scenesOf(r: PictureReader, refs: Refs | undefined): Set<string> | undefined {
  if (refs === undefined) return undefined;
  const all = [...new Set(r.runs.map((x) => x.scene))];
  return new Set(
    asList(refs).map((v) => {
      const n = String(v).trim();
      const hit = all.find((x) => x.toLowerCase() === n.toLowerCase());
      if (hit !== undefined) return hit;
      return r.scenes.has(n)
        ? refuse(
            `Scene ${n} has no shots yet: its sound is made from its picture. film.shots_from_script makes them`,
          )
        : refuse(
            `Scene '${n}' is not in the film; there are ${all.map((x) => x || "'' (shots without a scene)").join(', ')}`,
            'NOT_FOUND',
          );
    }),
  );
}

function shotsOf(doc: SceneDoc, r: PictureReader, refs: Refs | undefined): Set<string> | undefined {
  return refs === undefined ? undefined : new Set(asList(refs).map((v) => filmShot(doc, r.film, v).shot.id));
}

function peopleOf(doc: SceneDoc, r: PictureReader, refs: Refs | undefined): Set<string> | undefined {
  if (refs === undefined || asList(refs).some((x) => /^(?:all|everybody|everyone)$/i.test(String(x))))
    return undefined;
  const ids = r.desk.actorIds();
  const { cast } = doc.getFilm();
  return new Set(
    asList(refs).map((v) => {
      const n = String(v).toLowerCase();
      const role = cast.find((c) => c.name.toLowerCase() === n)?.actor;
      const hit = ids.find((id) => id === v || id === role || doc.getObject(id)?.name.toLowerCase() === n);
      const names = ids.map((id) => doc.getObject(id)?.name ?? id);
      return (
        hit ??
        refuse(`'${v}' is no figure of the scene; there are ${names.join(', ') || 'none'}`, 'NOT_FOUND')
      );
    }),
  );
}

function reader(doc: SceneDoc): PictureReader {
  const r = new PictureReader(doc);
  if (!r.film.shots.length)
    refuse(
      'The film has no shots: sound is made from the picture. Make shots first (film.shots_from_script, shot.create)',
    );
  return r;
}

/** Changes what was chosen for the sound; the strips follow when they are made. */
function choose(doc: SceneDoc, change: (d: SoundDesign) => SoundDesign): void {
  doc.updateFilm({ sound_design: change(doc.getFilm().sound_design ?? { strips: [], rooms: {} }) });
}

function told(d: Designed, detail: boolean): Record<string, unknown> {
  const scenes = d.scenes.map(({ sounds, ...s }) => ({
    ...s,
    sounds: detail || sounds.length <= TOLD ? sounds : sounds.slice(0, TOLD),
    ...(!detail && sounds.length > TOLD ? { more: sounds.length - TOLD } : {}),
  }));
  return {
    strips: d.strips,
    replaced: d.removed,
    steps: d.steps,
    kept: d.kept,
    scenes,
    warnings: d.warnings,
  };
}

/** Makes the sound, and says what is worth saying about it. */
function make(ctx: OperatorContext, o: DesignOptions, detail = false): Record<string, unknown> {
  // read again: what was just chosen counts
  const r = new PictureReader(ctx.doc);
  const d = designSound(ctx.doc, o, r);
  if (d.kept.length)
    d.warnings.push(
      `${d.kept.length} sounds changed or removed by hand were left as they are; "again": true makes them anew`,
    );
  if (!d.strips && !d.kept.length)
    d.warnings.push('Nothing in the picture of these scenes makes such a sound');
  for (const w of d.warnings) ctx.report('WARNING', w);
  return told(d, detail);
}

const levels = z
  .object(
    Object.fromEntries(DESIGN_PARTS.map((p) => [p, db(`dB added to ${p}`).optional()])) as Record<
      DesignPart,
      z.ZodOptional<z.ZodNumber>
    >,
  )
  .strict()
  .optional()
  .describe('dB added to whole parts, e.g. {"CLOTHES": -6}; kept for the next time');

const FOLEY = ['STEPS', 'CLOTHES', 'TOUCHES', 'IMPACTS'] as const satisfies readonly DesignPart[];

/** Registers sound.design, sound.foley, sound.ambience, sound.space and sound.mix_settings. */
export function registerPictureOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'sound.design',
      label: 'Design Sound',
      category: 'Sound',
      description:
        'Gives the film its sound in one call, from what is in the picture: a bed for the place, hour and weather of ' +
        'every scene; the steps and clothes of everybody who moves, on the ground they walk on; what hands touch; ' +
        'effects that are seen (fire, splashes …); things that hit something; sounds the script names; and the room ' +
        'each scene sounds in. Distance and direction come from the camera of each shot. Voices (sound.speak_script) ' +
        'and music (sound.score) are separate. Call it again after changes of picture or cut: it replaces its own ' +
        'strips and leaves what was changed by hand. film_listen judges the result.',
      schema: z.object({
        scene: sceneParam,
        parts: z
          .array(z.enum(DESIGN_PARTS))
          .min(1)
          .max(DESIGN_PARTS.length)
          .default([...DESIGN_PARTS])
          .describe(
            'What is made: beds, steps, clothes, what hands do, effects seen, hits, words of the script',
          ),
        levels,
        rooms: z.boolean().default(true).describe('Give every scene the room its place has'),
        again,
        detail: z
          .boolean()
          .default(false)
          .describe(`Name every sound (default: the first ${TOLD} of a scene)`),
      }),
      redoable: true,
      execute(ctx, p) {
        const r = reader(ctx.doc);
        const scenes = scenesOf(r, p.scene);
        const given = Object.fromEntries(Object.entries(p.levels ?? {}).filter(([, v]) => v !== undefined));
        if (Object.keys(given).length) choose(ctx.doc, (d) => ({ ...d, levels: { ...d.levels, ...given } }));
        return make(ctx, { parts: new Set(p.parts), scenes, rooms: p.rooms, replace: p.again }, p.detail);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.foley',
      label: 'Foley',
      category: 'Sound',
      description:
        'What bodies and things are heard to do, from how they move: steps exactly where the feet come down, clothes ' +
        'when arms and bodies move, what hands touch (from film.perform), and hits and fast passes of things that ' +
        'fall, bounce or are thrown (physics or keys). Chooses ground, shoes and level for somebody and keeps that for ' +
        'later calls. Replaces what it made before for the same people and shots.',
      schema: z.object({
        who: refList("Figure by name, role or id, or a list; 'all'").default('all'),
        scene: sceneParam,
        shot: shotParam,
        parts: z
          .array(z.enum(FOLEY))
          .min(1)
          .max(FOLEY.length)
          .default([...FOLEY])
          .describe('What is made'),
        surface: z
          .enum(STEP_SURFACES)
          .nullable()
          .optional()
          .describe('The ground (default, null: what is under the feet)'),
        shoes: z
          .enum(STEP_SHOES)
          .nullable()
          .optional()
          .describe('What is on the feet (default, null: what the figure wears)'),
        level: db('dB added to steps and clothes').optional(),
        things: refList('IMPACTS: only these objects', MOST_THINGS).optional(),
        again,
        detail: z
          .boolean()
          .default(false)
          .describe(`Name every sound (default: the first ${TOLD} of a scene)`),
      }),
      redoable: true,
      execute(ctx, p) {
        const { doc } = ctx;
        const r = reader(doc);
        const scenes = scenesOf(r, p.scene);
        const shots = shotsOf(doc, r, p.shot);
        const who = peopleOf(doc, r, p.who);
        const things =
          p.things === undefined ? undefined : new Set(asList(p.things).map((x) => objectOf(doc, String(x))));
        const { surface, shoes, level } = p;
        if (surface !== undefined || shoes !== undefined || level !== undefined)
          choose(doc, (d) => ({
            ...d,
            people: chosenPeople(d.people ?? [], { who, scenes, shots }, { surface, shoes, level }),
          }));
        // people are asked for: things that fly about are not theirs
        const parts = new Set<DesignPart>(p.parts);
        if (who && !things) parts.delete('IMPACTS');
        return make(ctx, { parts, scenes, shots, who, things, rooms: false, replace: p.again }, p.detail);
      },
    }),
  );

  const share = (what: string) => z.number().min(0).max(1).nullable().optional().describe(what);
  reg.register(
    defineOperator({
      id: 'sound.ambience',
      label: 'Ambience',
      category: 'Sound',
      description:
        'The bed of a scene: layers for its place, hour and weather through all its shots, and single sounds where ' +
        'nobody speaks. Without choices it follows set, script and effects; what is chosen here is kept and used by ' +
        'sound.design too. `lead` and `lag` let a scene be heard before its picture or after it (J- and L-cuts).',
      schema: z.object({
        scene: sceneParam,
        place: z
          .string()
          .min(1)
          .max(200)
          .nullable()
          .optional()
          .describe("Words for the place, e.g. 'forest', 'harbour', 'kitchen'"),
        inside: z.boolean().nullable().optional().describe('A room, or the open'),
        night: z.boolean().nullable().optional().describe('Night, or day'),
        rain: share('Rain, 0 none … 1 pouring'),
        wind: share('Wind, 0 still … 1 storm'),
        snow: share('Snow in the air: damps everything'),
        thunder: z.boolean().nullable().optional().describe('Thunder now and then'),
        level: db('dB added to it').nullable().optional(),
        lead: z
          .number()
          .min(0)
          .max(20)
          .nullable()
          .optional()
          .describe('Seconds it is heard before its first picture (default 0.25)'),
        lag: z
          .number()
          .min(0)
          .max(20)
          .nullable()
          .optional()
          .describe('Seconds it goes on after its last picture (default 0.25)'),
        spots: z
          .boolean()
          .nullable()
          .optional()
          .describe('Single sounds now and then: a gull, a creak, an owl'),
        reset: z
          .boolean()
          .default(false)
          .describe('Forget earlier choices for these scenes first; a null forgets one'),
        room: z.boolean().default(true).describe('Give the scene the room its place has'),
        again,
      }),
      redoable: true,
      execute(ctx, p) {
        const { doc } = ctx;
        const r = reader(doc);
        const scenes = scenesOf(r, p.scene);
        const { place, inside, night, rain, wind, snow, thunder, level, lead, lag, spots } = p;
        const given = { place, inside, night, rain, wind, snow, thunder, level, lead, lag, spots };
        const some = Object.values(given).some((v) => v !== undefined);
        if (some || p.reset)
          choose(doc, (d) => {
            // a choice for all scenes takes the place of the same choice for single ones
            const places = Object.fromEntries(
              Object.entries(p.reset && !scenes ? {} : (d.places ?? {})).map(([k, v]) => [
                k,
                scenes ? v : chosen(v, given, true),
              ]),
            );
            for (const k of scenes ?? ['*']) places[k] = chosen(p.reset ? {} : places[k], given);
            return {
              ...d,
              places: Object.fromEntries(Object.entries(places).filter(([, v]) => Object.keys(v).length)),
            };
          });
        return make(ctx, { parts: new Set(['PLACES']), scenes, rooms: p.room, replace: p.again }, true);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.space',
      label: 'Sound in Space',
      category: 'Sound',
      description:
        'Where something is heard: in a room, through a wall or a telephone, dull from far away, or from the place of ' +
        'an object, whose distance and direction from the camera then set its level and side all along. For scenes it ' +
        'sets the room their voices and effects sound in.',
      schema: z
        .object({
          strip: refList('Strip by name or id, or a list').optional(),
          scene: refList('Scenes of the script whose room is set').optional(),
          room: z
            .enum([...SOUND_ROOMS, 'NONE', 'SCENE'])
            .optional()
            .describe('The room; NONE: dry; SCENE: a strip takes the room of its scene again'),
          amount: z.number().min(0).max(1).default(0.4).describe('How much of the room is heard'),
          lowpass: z
            .number()
            .min(60)
            .max(20_000)
            .nullable()
            .optional()
            .describe('Strips: nothing above it is heard (Hz); null: open'),
          follow: z
            .string()
            .max(200)
            .nullable()
            .optional()
            .describe('Strips: the object the sound comes from; null: the middle, one level'),
        })
        .refine((p) => p.strip !== undefined || p.scene !== undefined, 'Name strips or scenes'),
      redoable: true,
      execute(ctx, p) {
        const { doc } = ctx;
        const warnings: string[] = [];
        const strips = p.strip === undefined ? [] : asList(p.strip).map((x) => soundStrip(doc, String(x)));
        if (p.scene !== undefined && (p.room === undefined || p.room === 'SCENE'))
          refuse(`Say which room the scenes get: one of ${SOUND_ROOMS.join(', ')}, or NONE`);
        const room: SoundRoom | null | undefined =
          p.room === undefined || p.room === 'SCENE'
            ? undefined
            : p.room === 'NONE'
              ? null
              : { type: p.room, amount: p.amount };
        const scenes: string[] = [];
        if (p.scene !== undefined) {
          const r = reader(doc);
          const { scenes: infos } = doc.getFilm();
          for (const n of scenesOf(r, p.scene)!) {
            if (!r.scenes.has(n))
              refuse('Shots without a scene have no room of their own: set it on their strips');
            const { room: _was, ...rest } = infos[n] ?? defaultSceneInfo();
            infos[n] = room ? { ...rest, room } : { ...rest, room: { type: 'ROOM', amount: 0 } };
            scenes.push(n);
          }
          doc.updateFilm({ scenes: infos });
        }
        for (const s of strips) {
          const next: StripData = { ...s };
          if (p.room === 'SCENE') delete next.room;
          else if (p.room !== undefined) next.room = room ?? null;
          if (p.lowpass === null) delete next.lowpass;
          else if (p.lowpass !== undefined) next.lowpass = p.lowpass;
          if (p.follow === null) {
            delete next.pan_curve;
            Object.assign(next, { envelope: [], pan: 0 });
          } else if (p.follow !== undefined) {
            const h = followed(doc, s, objectOf(doc, p.follow));
            if (!h) {
              warnings.push(`No shot with a camera shows while strip ${s.name} plays: it stays where it was`);
              continue;
            }
            delete next.pan_curve;
            Object.assign(next, {
              envelope: h.envelope,
              pan: h.pan,
              ...(h.pan_curve ? { pan_curve: h.pan_curve } : {}),
            });
            if (p.lowpass === undefined && h.lowpass) next.lowpass = h.lowpass;
          }
          rewriteStrip(doc, next);
        }
        for (const w of warnings) ctx.report('WARNING', w);
        return {
          strips: strips.map((s) => {
            const { id, name, room: at, lowpass, pan, pan_curve, envelope } = doc.getStrip(s.id)!;
            return {
              id,
              name,
              room: at === undefined ? 'SCENE' : at,
              lowpass: lowpass ?? null,
              pan,
              moves: !!pan_curve,
              envelope,
            };
          }),
          scenes,
          warnings,
        };
      },
    }),
  );

  const bus = (what: string) => z.number().min(-60).max(12).optional().describe(what);
  reg.register(
    defineOperator({
      id: 'sound.mix_settings',
      label: 'Mix Settings',
      category: 'Sound',
      description:
        'How the finished film is mixed: the loudness it is brought to, its highest peak, the level of each bus, buses ' +
        'left out, and how far everything goes down under dialogue. Only what is given changes; without parameters it ' +
        'tells how it is. film_listen measures the mix.',
      schema: z.object({
        loudness: z
          .number()
          .min(-40)
          .max(-8)
          .optional()
          .describe('LUFS over the whole film: −14 to −16 for the web, −23 for television, −27 for cinema'),
        peak: z.number().min(-12).max(0).optional().describe('Highest true peak (dBTP), −1 as a rule'),
        dialogue: bus('Level of the voices (dB)'),
        music: bus('Level of the music (dB)'),
        effects: bus('Level of steps, touches and effects (dB)'),
        ambience: bus('Level of the places (dB)'),
        mute: z
          .array(z.enum(SOUND_BUSES))
          .max(SOUND_BUSES.length)
          .optional()
          .describe('Buses left out of the mix; []: none'),
        ducking: z
          .number()
          .min(0)
          .max(30)
          .optional()
          .describe('dB music goes down under dialogue; places and effects go down less'),
      }),
      redoable: true,
      execute({ doc }, p) {
        const { mix } = doc.getFilm();
        const next: FilmMix = {
          loudness: p.loudness ?? mix.loudness,
          peak: p.peak ?? mix.peak,
          gain_db: {
            DIALOGUE: p.dialogue ?? mix.gain_db.DIALOGUE,
            MUSIC: p.music ?? mix.gain_db.MUSIC,
            EFFECTS: p.effects ?? mix.gain_db.EFFECTS,
            AMBIENCE: p.ambience ?? mix.gain_db.AMBIENCE,
          },
          mute: p.mute ? [...new Set(p.mute)] : mix.mute,
          duck_db: p.ducking ?? mix.duck_db,
        };
        if (Object.values(p).some((v) => v !== undefined)) doc.updateFilm({ mix: next });
        return { ...next };
      },
    }),
  );
}

/** A choice with what is new; null forgets one. `drop`: what is given is only taken out. */
function chosen(
  was: PlaceSoundChoice | undefined,
  given: { [K in keyof PlaceSoundChoice]?: PlaceSoundChoice[K] | null },
  drop = false,
): PlaceSoundChoice {
  const out: Record<string, unknown> = { ...was };
  for (const [k, v] of Object.entries(given)) {
    if (v === undefined) continue;
    if (v === null || drop) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** Choices for people with new ones; what is said of everybody everywhere takes the place of single ones. */
function chosenPeople(
  list: readonly PeopleSoundChoice[],
  of: { who?: ReadonlySet<string>; scenes?: ReadonlySet<string>; shots?: ReadonlySet<string> },
  given: { surface?: string | null; shoes?: string | null; level?: number },
): PeopleSoundChoice[] {
  const keys = (['surface', 'shoes', 'level'] as const).filter((k) => given[k] !== undefined);
  const within = (id: string | null, all: ReadonlySet<string> | undefined) =>
    !all || (id !== null && all.has(id));
  const out = list
    .map((x) => {
      // a shot alone says enough of where
      if (!within(x.who, of.who) || !within(x.shot, of.shots) || (!of.shots && !within(x.scene, of.scenes)))
        return x;
      const left = { ...x };
      for (const k of keys) delete left[k];
      return left;
    })
    .filter((x) => x.surface !== undefined || x.shoes !== undefined || x.level !== undefined);
  const set = Object.fromEntries(keys.flatMap((k) => (given[k] === null ? [] : [[k, given[k]]])));
  if (!Object.keys(set).length) return out;
  for (const who of of.who ?? [null])
    for (const shot of of.shots ?? [null])
      for (const scene of shot ? [null] : (of.scenes ?? [null])) out.push({ who, scene, shot, ...set });
  if (out.length > MOST_CHOICES)
    refuse(
      `More than ${MOST_CHOICES} choices for steps and clothes: choose for whole scenes or for everybody`,
    );
  return out;
}
const MOST_CHOICES = 2000;

function soundStrip(doc: SceneDoc, ref: string): StripData {
  const all = doc.listStrips();
  const s = all.find((x) => x.id === ref) ?? all.find((x) => x.name === ref);
  if (!s) return refuse(`Strip '${ref}' not found; film.edit_list lists them`, 'NOT_FOUND');
  if (s.type !== 'SOUND') refuse(`Strip ${s.name} is no sound`);
  if (s.lock) refuse(`Strip ${s.name} is locked: film.strip_update {"lock": false} unlocks it`);
  return s;
}

/** Writes a strip; optional fields it no longer has are taken away. */
function rewriteStrip(doc: SceneDoc, s: StripData): void {
  const gone = (['room', 'lowpass', 'pan_curve'] as const).filter((k) => s[k] === undefined);
  if (gone.length) doc.clearFields('strips', s.id, gone);
  doc.updateStrip(s.id, s);
}

/** Level, direction and dullness of a strip that comes from an object, through every shot it plays under. */
function followed(doc: SceneDoc, strip: StripData, object: string): ReturnType<typeof hear> | null {
  const r = new PictureReader(doc);
  const s = filmStrips(doc, r.film, { muted: true }).find((x) => x.strip.id === strip.id);
  if (!s) return null;
  const places: HeardPlace[] = [];
  const every = Math.max(4, Math.ceil(s.length / 400));
  for (const shot of r.film.shots) {
    const from = Math.max(s.start, shot.start);
    const to = Math.min(s.start + s.length, shot.start + shot.length);
    for (let f = from; f < to; f += every) {
      const at = shot.shot.frame_start + (f - shot.start) * shot.speed;
      const view = r.view(shot, at);
      if (view) places.push({ frame: f - s.start, at: r.desk.origin(object, at), view });
    }
  }
  return places.length ? hear(places) : null;
}
