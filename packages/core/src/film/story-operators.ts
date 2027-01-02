import { z } from 'zod';
import { VOICE_NAMES, VOICES } from '../audio/voice/voices';
import type { FilmSceneInfo, FilmSettings, ShotData, ShotFilmData } from '../doc/types';
import { SHOT_STATUSES, TRANSITION_TYPES } from '../doc/types';
import { defaultRole, defaultSceneInfo, defaultShotFilm, defaultTransition } from '../doc/film-defaults';
import { ACTOR_PALETTE } from '../desk/characters/types';
import { DeskScene } from '../desk/layout';
import { getShots } from '../desk/shots';
import { ownScenes } from '../eval/shot-scene';
import { keepToScenes } from '../fx/home';
import { plateFor, plateParam, plateTold } from './plate-fields';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { approvalTold } from './approve';
import { applyBreakdown, filmBreakdown, roleVoice, renameInScript } from './breakdown';
import { checkReport, filmChecks, isAsBad } from './checks';
import { COVERAGE_STYLES } from './coverage';
import { describeFilm } from './describe';
import type { ReviewNote } from '../doc/film-types';
import { ordinaryPicture } from '../paint/assign';
import { MAX_ANSWERS, MAX_NOTES, MAX_NOTE_STROKES, MAX_ROLES } from './edit';
import { parseFountain } from './fountain';
import { keepSceneNumbers } from './scene-match';
import { lackingScenes } from './script-changes';
import { keepHeadings } from './script-differs';
import { noteState } from './notes';
import {
  asList,
  blockOf,
  colorParam,
  frames,
  lightsParam,
  listed,
  lookParam,
  mergeLights,
  mergeLook,
  mergeWorld,
  refs,
  refuse,
  rgb,
  sceneNumberParam,
  setOf,
  shotOf,
  worldParam,
} from './params';
import { updateShotFilms } from './settled';
import { writeHour } from '../sets/light/hours';
import { hourOfHeading, withSet } from './scene-set';
import { scriptScenes, type ScriptScene } from './scenes';
import { shotsFromScript } from './shots-from-script';
import { stagingReport } from './stage-operators';
import { placeInPicture } from './stage-shots';
import { saidOf, takeOut, thingsIn, type Said } from './things';
import { SHOT_SPEEDS, filmTimecode, filmTimeline, sceneFrameOf, type FilmShot } from './timeline';
import { newId } from '../util/id';

/*
 * The operators of the story side: the film's settings, the script and what it calls for, shots made
 * from it, what the film adds to shots, review notes, and the checks.
 */

export const MAX_SCRIPT = 1_000_000;

const aspectParam = z
  .union([
    z.number().min(0.2).max(5),
    z.string().regex(/^\s*\d+(\.\d+)?\s*(:\s*\d+(\.\d+)?)?\s*$/, "a shape like '2.39:1' or '4:3'"),
  ])
  .nullable()
  .optional()
  .describe(
    "Shape of the picture inside the frame: 2.39, '2.39:1', '4:3'; bars cover the rest. null: the whole frame",
  );

const settings = defineOperator({
  id: 'film.settings',
  label: 'Film Settings',
  description:
    'Sets what the film as a whole is: title, author, shape, opening and closing fades, the empty time after the last ' +
    'shot, which collections are its sets. Only the fields given change; without any it tells the settings.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    title: z.string().max(200).optional().describe('The title'),
    author: z.string().max(200).optional().describe('Who makes it, for title and credits'),
    logline: z.string().max(1000).optional().describe('The story in a sentence'),
    aspect: aspectParam,
    fade_in: frames('Film frames over which the first shot comes from fade_color').optional(),
    fade_out: frames('Film frames over which the last shot goes to fade_color').optional(),
    fade_color: colorParam('Colour of these fades').optional(),
    fade_shape: z
      .enum(['FADE', 'IRIS'])
      .optional()
      .describe('FADE evenly, IRIS as a circle that opens and closes'),
    tail: frames('Empty film frames after the last shot: the place of the credits').optional(),
    burn_subtitles: z.boolean().optional().describe('Whether subtitles are drawn into the picture'),
    sets: z
      .array(z.string().min(1).max(200))
      .max(200)
      .optional()
      .describe('The collections that are sets (names or ids): a shot shows only those it plays in'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const patch: Partial<FilmSettings> = {};
    for (const k of [
      'title',
      'author',
      'logline',
      'fade_in',
      'fade_out',
      'fade_shape',
      'tail',
      'burn_subtitles',
    ] as const)
      if (p[k] !== undefined) Object.assign(patch, { [k]: p[k] });
    if (p.fade_color !== undefined) patch.fade_color = rgb(p.fade_color);
    if (p.aspect !== undefined) {
      let a: number | null = null;
      if (p.aspect !== null) {
        const [w, h] = String(p.aspect).split(':').map(Number);
        a = w / (h || 1);
        if (!(a >= 0.2 && a <= 5))
          refuse(`aspect ${p.aspect} is no shape of a picture: give 0.2 to 5, like '2.39:1'`);
      }
      patch.aspect = a;
    }
    if (p.sets) patch.sets = [...new Set(p.sets.map((s) => setOf(doc, s)))];
    if (Object.keys(patch).length) doc.updateFilm(patch);
    const f = doc.getFilm();
    const film = filmTimeline(doc);
    return {
      title: f.title,
      author: f.author,
      logline: f.logline,
      aspect: f.aspect,
      fade_in: f.fade_in,
      fade_out: f.fade_out,
      fade_color: f.fade_color,
      fade_shape: f.fade_shape,
      tail: f.tail,
      burn_subtitles: f.burn_subtitles,
      sets: f.sets.map((id) => ({ id, name: doc.getCollection(id)?.name ?? null })),
      frames: film.length,
      timecode: filmTimecode(film.length, film.fps),
      changed: Object.keys(patch),
    };
  },
});

const sceneSummary = (s: ScriptScene) => ({
  number: s.number,
  heading: s.heading,
  characters: s.characters,
  lines: s.lines.length,
  seconds: Math.round(s.seconds * 10) / 10,
});

const scriptSet = defineOperator({
  id: 'film.script_set',
  label: 'Write Script',
  description:
    'Writes the script, a screenplay in Fountain: the whole of it, or a piece. Only the letters that differ change, so ' +
    'others can type in it meanwhile. Answers with the scenes, the length estimate and the scenes that changed.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    text: z
      .string()
      .max(MAX_SCRIPT)
      .describe(
        'Fountain text: "Title: …" lines, an empty line, then headings (INT. KITCHEN - DAY), action, NAMES in capitals ' +
          'on a line of their own with what they say under them. The whole script, or what comes in place of a piece',
      ),
    find: z
      .string()
      .min(1)
      .max(MAX_SCRIPT)
      .optional()
      .describe('Replace this piece of the script by text; it must stand there exactly once'),
    all: z.boolean().default(false).describe('With find: replace every place it stands at'),
    from: z.number().int().min(0).max(MAX_SCRIPT).optional().describe('Replace from this character on'),
    to: z
      .number()
      .int()
      .min(0)
      .max(MAX_SCRIPT)
      .optional()
      .describe('… up to this one (not included). Without it nothing is taken away, text is inserted'),
    append: z.boolean().default(false).describe('Put text at the end, after an empty line'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const old = doc.getScript();
    const ways = [p.find !== undefined, p.from !== undefined, p.append].filter(Boolean).length;
    if (ways > 1) refuse('Give one of find, from and append: they say where text goes');
    if (p.to !== undefined && p.from === undefined)
      refuse('to needs from: the character the piece begins at');
    let next = p.text;
    if (p.find !== undefined) {
      const count = old.split(p.find).length - 1;
      if (!count)
        refuse(
          `The script has no ${JSON.stringify(p.find.slice(0, 80))}; it must match letter by letter, line breaks too`,
          'NOT_FOUND',
        );
      if (count > 1 && !p.all)
        refuse(
          `${JSON.stringify(p.find.slice(0, 80))} stands in the script ${count} times: give more of it, or all: true`,
        );
      next = p.all ? old.split(p.find).join(p.text) : old.replace(p.find, () => p.text);
    } else if (p.from !== undefined) {
      const to = p.to ?? p.from;
      if (p.from > old.length || to > old.length || to < p.from)
        refuse(`The script has ${old.length} characters: from ${p.from} to ${to} is no piece of it`);
      next = old.slice(0, p.from) + p.text + old.slice(to);
    } else if (p.append) next = old.trim() ? `${old.replace(/\s*$/, '')}\n\n${p.text}` : p.text;
    const numbered = keepSceneNumbers(doc, next);
    next = numbered.text;
    if (next.length > MAX_SCRIPT)
      refuse(`The script would have ${next.length} characters; it holds at most ${MAX_SCRIPT}`);

    const olds = scriptScenes(parseFountain(old));
    const before = new Map(olds.map((s) => [s.number, old.slice(s.from, s.to)]));
    doc.setScript(next);
    const b = filmBreakdown(doc);
    const headings = keepHeadings(doc, olds, b.scenes);
    const now = new Map(b.scenes.map((s) => [s.number, next.slice(s.from, s.to)]));
    const changed = [...now].filter(([n, t]) => before.get(n) !== t).map(([n]) => n);
    const lost = getShots(doc)
      .map((s) => ({ name: s.name, scene: doc.getShotFilm(s.id).scene }))
      .filter((s) => s.scene && before.has(s.scene) && !now.has(s.scene));
    if (numbered.given_back.length)
      ctx.report(
        'INFO',
        `Scenes that had lost their numbers were found by their words and have them again: ` +
          listed(numbered.given_back.map((s) => `${s.number} ${s.heading}`)),
      );
    if (lost.length)
      ctx.report(
        'WARNING',
        `Shots ${listed(lost.map((s) => s.name))} belong to scene ${listed([...new Set(lost.map((s) => s.scene))])}, ` +
          'which the script no longer has: give them another with film.shot, or the scene its number back',
      );
    if (headings.length)
      ctx.report(
        'INFO',
        `The shots of scene ${listed(headings.map((h) => `${h.scene} were made for ${h.was}`))}: film.conform tells ` +
          'what is to do',
      );
    return {
      characters: next.length,
      scenes: b.scenes.map(sceneSummary),
      seconds: Math.round(b.seconds),
      pages: Math.round((b.eighths / 8) * 10) / 10,
      changed_scenes: changed,
      removed_scenes: [...before.keys()].filter((n) => !now.has(n)),
      shots_without_scene: lost.map((s) => s.name),
      ...(numbered.given_back.length ? { numbers_given_back: numbered.given_back } : {}),
      ...(numbered.fresh.length ? { new_scenes: numbered.fresh } : {}),
      ...(headings.length ? { changed_headings: headings } : {}),
    };
  },
});

const scriptBreakdownOp = defineOperator({
  id: 'film.script_breakdown',
  label: 'Break Down Script',
  description:
    'What the script calls for: its scenes with place, time, characters, lines and seconds; the cast with what each ' +
    'says; places, things and sounds. With apply it keeps this in the film: scene numbers, the cast with voices and ' +
    'the actors of the same name, a record for each scene. What is there already stays.',
  category: 'Film',
  schema: z.object({
    scene: sceneNumberParam.optional().describe('Only this scene of the script, with its lines and actions'),
    apply: z.boolean().default(false).describe('Write cast, scenes, title and scene numbers into the film'),
    number_scenes: z
      .boolean()
      .default(true)
      .describe(
        'With apply: number the headings that have no number (INT. SHED - DAY #2#); shots hang on them',
      ),
  }),
  redoable: true,
  execute(ctx, p) {
    const { doc } = ctx;
    if (!doc.getScript().trim())
      refuse('The film has no script yet: write one with film.script_set', 'POLL_FAILED');
    let b = filmBreakdown(doc);
    const applied = p.apply
      ? applyBreakdown(doc, b, { number_scenes: p.number_scenes, max_roles: MAX_ROLES })
      : null;
    // the voices given now change how long lines take, and the numbers where scenes stand
    if (applied) b = filmBreakdown(doc);
    const one = p.scene;
    const scenes = one ? b.scenes.filter((s) => s.number === one) : b.scenes;
    if (one && !scenes.length)
      refuse(
        `The script has no scene ${one}; its scenes are ${listed(b.scenes.map((s) => s.number))}`,
        'NOT_FOUND',
      );
    if (applied) {
      const uncast = applied.roles.filter((r) => !r.actor).map((r) => r.name);
      if (uncast.length)
        ctx.report(
          'INFO',
          `No actor yet for ${listed(uncast)}: add one of that name, or name it with film.role`,
        );
    }
    const r1 = (v: number) => Math.round(v * 10) / 10;
    return {
      title: b.title,
      author: b.author,
      logline: b.logline,
      seconds: r1(b.seconds),
      pages: r1(b.eighths / 8),
      words: b.words,
      scenes: scenes.map((s) => ({
        ...sceneSummary(s),
        int_ext: s.int_ext,
        place: s.place,
        area: s.area,
        time: s.time,
        daytime: s.daytime,
        synopsis: s.synopsis,
        eighths: s.eighths,
        ...(one
          ? {
              spoken: s.lines.map((l) => ({
                line: l.index + 1,
                speaker: l.speaker,
                text: l.text,
                parenthetical: l.parenthetical,
                off: l.off,
                seconds: r1(l.seconds),
              })),
              action: s.beats.map((x) => ({ text: x.text, kind: x.kind, seconds: r1(x.seconds) })),
            }
          : {}),
      })),
      costumes: b.costumes
        .filter((c) => !one || c.scene === one)
        .map(({ after, said, ...c }) => ({
          ...c,
          ...(after === null ? {} : { after_action: after + 1 }),
          ...(said === c.scene ? {} : { since_scene: said }),
        })),
      ...(one
        ? {}
        : {
            cast: b.cast.map((c) => ({ ...c, seconds: r1(c.seconds) })),
            places: b.places.map((x) => ({ ...x, seconds: r1(x.seconds) })),
            things: b.things,
            sounds: b.sounds,
          }),
      applied,
    };
  },
});

const roleOp = defineOperator({
  id: 'film.role',
  label: 'Cast Role',
  description:
    'Adds or changes a character of the cast: which actor object plays it, its voice, its colour. rename changes the ' +
    'name in the script too, in its cues and in the action.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    name: z.string().min(1).max(100).describe('The name as the script has it (capitals do not matter)'),
    actor: z
      .string()
      .max(200)
      .nullable()
      .optional()
      .describe('The actor object that plays it (name or id); null: nobody'),
    voice: z
      .union([
        z.enum(VOICE_NAMES),
        z.strictObject({
          like: z.enum(VOICE_NAMES).optional().describe('A ready voice the other fields change'),
          style: z
            .enum(['SPEECH', 'BABBLE'])
            .optional()
            .describe('SPEECH says the words, BABBLE a made-up tongue'),
          pitch: z
            .number()
            .min(50)
            .max(600)
            .optional()
            .describe('Hertz: about 115 a man, 200 a woman, 270 a child'),
          size: z.number().min(0.4).max(1.6).optional().describe('Of the voice: 1 an adult, 0.78 a child'),
          rate: z.number().min(60).max(400).optional().describe('Words a minute'),
          breath: z.number().min(0).max(1).optional().describe('0 clear … 1 breathy'),
          expression: z.number().min(0).max(1).optional().describe('0 even … 1 lively'),
          rough: z.number().min(0).max(1).optional().describe('0 smooth … 1 hoarse, an old or worn voice'),
        }),
      ])
      .optional()
      .describe(
        `Its voice: a ready one (${VOICE_NAMES.join(', ')}) or settings, of which only those given change. A line ` +
          'takes as long as its rate says',
      ),
    color: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .optional()
      .describe("Colour of its lines in the editor, '#rrggbb'"),
    notes: z.string().max(2000).optional().describe('Who it is, what it wants'),
    rename: z.string().min(1).max(100).optional().describe('A new name, changed in the script as well'),
    remove: z.boolean().default(false).describe('Take it out of the cast (the script and the actor stay)'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const name = p.name.trim().toUpperCase();
    const cast = doc.getFilm().cast;
    const i = cast.findIndex((r) => r.name.toUpperCase() === name);
    if (p.remove) {
      if (i < 0) refuse(`The cast has no ${name}; it has ${listed(cast.map((r) => r.name))}`, 'NOT_FOUND');
      doc.updateFilm({ cast: cast.filter((_r, k) => k !== i) });
      return { removed: name, cast: cast.filter((_r, k) => k !== i).map((r) => r.name) };
    }
    if (i < 0 && cast.length >= MAX_ROLES) refuse(`A film has at most ${MAX_ROLES} roles`);
    const known = filmBreakdown(doc).cast.find((r) => r.name === name);
    const role =
      i >= 0
        ? cast[i]
        : {
            ...defaultRole(name),
            color: ACTOR_PALETTE[cast.length % ACTOR_PALETTE.length],
            notes: known?.description ?? '',
            ...(known
              ? {
                  voice: roleVoice(
                    known,
                    cast.map((r) => r.voice),
                  ),
                }
              : {}),
          };
    if (p.actor !== undefined)
      role.actor =
        p.actor === null
          ? null
          : blockOf(
              doc.listObjects().filter((o) => o.type !== 'CAMERA' && o.type !== 'LIGHT'),
              p.actor,
              'Actor',
              'desk.actor_add and character.create make actors',
            );
    if (typeof p.voice === 'string') role.voice = { ...VOICES[p.voice] };
    else if (p.voice) {
      const { like, ...own } = p.voice;
      role.voice = { ...(like ? VOICES[like] : role.voice), ...own };
    }
    if (p.color) role.color = p.color;
    if (p.notes !== undefined) role.notes = p.notes;
    let renamed = 0;
    if (p.rename) {
      const to = p.rename.trim().toUpperCase();
      if (cast.some((r, k) => k !== i && r.name.toUpperCase() === to)) refuse(`The cast has a ${to} already`);
      const r = renameInScript(doc.getScript(), name, to);
      doc.setScript(r.text);
      renamed = r.count;
      for (const id of doc.shotFilmIds()) {
        const plan = doc.getShotFilm(id).plan;
        if (!plan) continue;
        const swap = (n: string) => (n === name ? to : n);
        doc.updateShotFilm(id, {
          plan: {
            ...plan,
            who: plan.who.map(swap),
            lines: plan.lines.map((l) => ({ ...l, speaker: swap(l.speaker) })),
          },
        });
      }
      role.name = to;
    }
    const next = [...cast];
    if (i >= 0) next[i] = role;
    else next.push(role);
    doc.updateFilm({ cast: next });
    if (!known && doc.getScript().trim() && !p.rename)
      ctx.report('WARNING', `The script has no ${name}: a role is known by the name in its cues`);
    return {
      ...role,
      actor_name: role.actor ? (doc.getObject(role.actor)?.name ?? null) : null,
      ...(p.rename ? { places_renamed: renamed } : {}),
    };
  },
});

const CLEAR_SCENE = ['set', 'mood', 'palette', 'world', 'lights', 'look', 'notes'] as const;
const sceneOp = defineOperator({
  id: 'film.scene',
  label: 'Script Scene',
  description:
    'Says what holds for all shots of a scene of the script: the set it plays in, its light, its look, its mood and ' +
    'colours. A shot shows them unless it says otherwise itself (film.shot).',
  category: 'Film',
  redoable: true,
  schema: z.object({
    number: sceneNumberParam.describe('Number of the script scene'),
    set: z
      .string()
      .max(200)
      .nullable()
      .optional()
      .describe('The set it plays in: a collection (name or id); null: none'),
    only: refs(
      'Things, lights, effects that are seen in this scene and not in the others, with what hangs from them: a boat ' +
        'on the beach in one of the scenes of a set',
    ).optional(),
    not_only: refs('Things that are no longer kept to this scene').optional(),
    hide: refs('Things of its set all its shots are shown without, with what hangs from them').optional(),
    show: refs('Things they show again').optional(),
    mood: z.string().max(500).optional().describe('How it feels, in words'),
    palette: z
      .array(z.string().regex(/^#[0-9a-f]{6}$/i))
      .max(12)
      .optional()
      .describe("Its colours, '#rrggbb'"),
    world: worldParam.nullable().optional(),
    lights: lightsParam.nullable().optional(),
    look: lookParam.nullable().optional(),
    notes: z.string().max(4000).optional().describe('Notes for whoever works on it'),
    clear: z.array(z.enum(CLEAR_SCENE)).max(7).default([]).describe('Fields to set back first'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const film = doc.getFilm();
    const script = filmBreakdown(doc).scenes;
    if (!script.some((s) => s.number === p.number) && !film.scenes[p.number]) {
      if (script.length)
        refuse(
          `The script has no scene ${p.number}; its scenes are ${listed(script.map((s) => s.number))}`,
          'NOT_FOUND',
        );
      ctx.report('WARNING', 'The film has no script: this scene is known by its number alone');
    }
    // (found before anything is written)
    const thing = (ref: string) =>
      blockOf(doc.listObjects(), ref, 'Object', 'object.add, store.add, set.prop and fx.add make some');
    const [only, freed] = [p.only, p.not_only].map((x) => (x ? asList(x).map(thing) : []));
    const at: Said = {
      set: p.set ? setOf(doc, p.set) : (film.scenes[p.number]?.set ?? null),
      scene: p.number,
    };
    const [hide, show] = [p.hide, p.show].map((x) => thingsIn(doc, x ? asList(x) : [], at));
    const d = defaultSceneInfo();
    const had = film.scenes[p.number]?.set ?? null;
    const other =
      (p.set !== undefined && (p.set === null ? null : setOf(doc, p.set)) !== had) || p.clear.includes('set');
    // the hour it gave its old set goes with that set
    if (other) writeHour(doc, { scene: p.number }, null, null);
    let next: FilmSceneInfo = { ...d, ...doc.getFilm().scenes[p.number] };
    // the set it had tells whether its sky is that set's
    for (const k of p.clear) if (k !== 'set') Object.assign(next, { [k]: d[k] });
    if (p.set !== undefined) next = withSet(doc, next, p.set === null ? null : setOf(doc, p.set));
    else if (p.clear.includes('set')) next = withSet(doc, next, null);
    if (p.mood !== undefined) next.mood = p.mood;
    if (p.palette) next.palette = p.palette;
    if (p.notes !== undefined) next.notes = p.notes;
    next.world = mergeWorld(doc, next.world, p.world);
    next.lights = mergeLights(doc, next.lights, p.lights);
    next.look = mergeLook(next.look, p.look);
    if (hide.length || show.length) next.objects = takeOut(doc, next.objects, hide, show);
    // a set the film does not know as one yet would hide nothing in the other scenes
    const sets = next.set && !film.sets.includes(next.set) ? [...film.sets, next.set] : film.sets;
    doc.updateFilm({
      scenes: { ...doc.getFilm().scenes, [p.number]: next },
      ...(sets === film.sets ? {} : { sets }),
    });
    for (const id of only)
      keepToScenes(doc, id, [...new Set([...(ownScenes(doc.getObject(id)!) ?? []), p.number])]);
    for (const id of freed)
      keepToScenes(
        doc,
        id,
        (ownScenes(doc.getObject(id)!) ?? []).filter((n) => n !== p.number),
      );
    const kept = doc.listObjects().filter((o) => ownScenes(o)?.includes(p.number));
    const mine = script.find((s) => s.number === p.number);
    const hour = other && mine ? hourOfHeading(doc, mine) : null;
    if (hour)
      ctx.report(
        'INFO',
        `'${mine!.heading}' plays in a set that is lit for another hour: set.time_of_day {time: '${hour}', id: '${p.number}'} gives it that hour in this scene`,
      );
    return {
      number: p.number,
      heading: mine?.heading ?? null,
      ...next,
      set_name: next.set ? (doc.getCollection(next.set)?.name ?? null) : null,
      ...(kept.length ? { only: kept.map((o) => o.name) } : {}),
      shots: getShots(doc)
        .filter((s) => doc.getShotFilm(s.id).scene === p.number)
        .map((s) => s.name),
    };
  },
});

const CLEAR_SHOT = [
  'scene',
  'status',
  'lines',
  'sets',
  'world',
  'lights',
  'look',
  'transition',
  'gap',
  'speed',
  'hold',
  'board',
  'plate',
] as const;
const shotOp = defineOperator({
  id: 'film.shot',
  label: 'Film Shot',
  description:
    'Changes what the film knows of one or several shots: script scene, status, sets, light, look, what is taken ' +
    'out of the picture, the pause before it, slow motion, a held last frame, a storyboard image, ' +
    'finished pictures from another program in its place. Its camera is ' +
    'film.camera, its scene frames are desk.shot_update, how it begins is film.transition.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    shot: refs('Name or id of the shot, or a list of them'),
    scene: sceneNumberParam.optional().describe('Number of the script scene it belongs to'),
    status: z.enum(SHOT_STATUSES).optional().describe('How far the work on it is'),
    lines: z
      .array(z.number().int().min(1).max(10_000))
      .max(50)
      .optional()
      .describe("The scene's lines heard in it, by number from 1, said one after the other"),
    sets: z
      .array(z.string().min(1).max(200))
      .max(50)
      .nullable()
      .optional()
      .describe("The sets it plays in (collections, names or ids); null: its scene's"),
    world: worldParam.nullable().optional(),
    lights: lightsParam.nullable().optional(),
    look: lookParam.nullable().optional(),
    hide: refs(
      'Things it is shown without, with what hangs from them: the wall where the camera has to stand, the post ' +
        'before the lens',
    ).optional(),
    show: refs('Things it shows again').optional(),
    through_plants: z
      .boolean()
      .optional()
      .describe(
        'Seen through grass and leaves: what a set scatters stays where it stands before a face. Without it such ' +
          'plants are left out of the shot',
      ),
    gap: frames('Empty film frames before it: a card, a held breath').optional(),
    speed: z
      .number()
      .min(SHOT_SPEEDS[0])
      .max(SHOT_SPEEDS[1])
      .optional()
      .describe('Scene frames for each film frame: 0.5 is slow motion and lasts twice as long'),
    hold: frames('Film frames it stays on its last frame').optional(),
    board: z
      .string()
      .max(200)
      .nullable()
      .optional()
      .describe('An image (name or id) that stands for it until it is drawn'),
    plate: plateParam.nullable().optional(),
    clear: z.array(z.enum(CLEAR_SHOT)).max(13).default([]).describe('Fields to set back first'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const shots = getShots(doc);
    const targets = asList(p.shot).map((r) => shotOf(doc, r, shots));
    if (p.lines && targets.length > 1) refuse('lines are those of one shot: give a single shot');
    const script = p.scene !== undefined || p.lines ? filmBreakdown(doc).scenes : [];
    if (p.scene !== undefined && script.length && !script.some((s) => s.number === p.scene))
      ctx.report(
        'WARNING',
        `The script has no scene ${p.scene}; its scenes are ${listed(script.map((s) => s.number))}`,
      );
    const d = defaultShotFilm();
    const { fps } = filmTimeline(doc);
    const sets = p.sets ? p.sets.map((s) => setOf(doc, s)) : p.sets;
    const board =
      typeof p.board === 'string'
        ? ordinaryPicture(
            doc,
            blockOf(doc.listImages(), p.board, 'Image', 'Images are imported or painted first'),
            'Storyboards',
          )
        : p.board;
    // (found before anything is written)
    const out = targets.map((s) => {
      const film = { ...doc.getShotFilm(s.id), ...(p.scene === undefined ? {} : { scene: p.scene }) };
      const said = saidOf(doc, sets === undefined ? film : { ...film, sets });
      return [p.hide, p.show].map((x) => thingsIn(doc, x ? asList(x) : [], said));
    });
    const patches: [string, Partial<ShotFilmData>][] = [];
    for (const [i, s] of targets.entries()) {
      const old = doc.getShotFilm(s.id);
      const patch: Partial<ShotFilmData> = {};
      for (const k of p.clear)
        if (k === 'lines') patch.plan = old.plan ? { ...old.plan, lines: [] } : null;
        else if (k === 'plate') patch.plate = null;
        else Object.assign(patch, { [k]: d[k] });
      const base = { ...old, ...patch };
      if (p.scene !== undefined) patch.scene = p.scene;
      for (const k of ['status', 'gap', 'speed', 'hold', 'through_plants'] as const)
        if (p[k] !== undefined) Object.assign(patch, { [k]: p[k] });
      if (sets !== undefined) patch.sets = sets;
      if (board !== undefined) patch.board = board;
      if (p.plate !== undefined) patch.plate = p.plate && plateFor(doc, s, p.plate, old.plate);
      if (p.world !== undefined) patch.world = mergeWorld(doc, base.world, p.world);
      if (p.lights !== undefined) patch.lights = mergeLights(doc, base.lights, p.lights);
      if (p.look !== undefined) patch.look = mergeLook(base.look, p.look);
      const [hide, show] = out[i];
      if (hide.length || show.length) {
        const scene = doc.getFilm().scenes[p.scene ?? base.scene];
        patch.objects = takeOut(doc, base.objects, hide, show, scene?.objects);
      }
      if (p.lines) {
        const number = p.scene ?? base.scene;
        const scene = script.find((x) => x.number === number);
        if (!scene) refuse(`Shot ${s.name} belongs to no scene of the script: give scene with lines`);
        let at = Math.round(0.2 * fps);
        const lines = p.lines.map((n) => {
          const l = scene!.lines[n - 1];
          if (!l) refuse(`Scene ${number} has ${scene!.lines.length} lines, no line ${n}`);
          at += Math.round(l.pause * fps);
          const length = Math.max(1, Math.round(l.seconds * fps));
          const out = { line: n - 1, speaker: l.speaker, text: l.text, frame: at, length, skip: 0 };
          at += length + Math.round(0.25 * fps);
          return out;
        });
        patch.plan = {
          ...(base.plan ?? { purpose: '', who: [], what: '', text: s.notes }),
          lines,
        };
        const over = (at - Math.round(0.25 * fps)) / (patch.speed ?? base.speed);
        const has = s.frame_end - s.frame_start + 1;
        if (over > has)
          ctx.report(
            'WARNING',
            `Its lines take ${Math.ceil(over)} frames, shot ${s.name} has ${has}: make it longer`,
          );
      }
      patches.push([s.id, patch]);
    }
    updateShotFilms(doc, patches);
    const film = filmTimeline(doc);
    return {
      shots: targets.map((s) => {
        const f = doc.getShotFilm(s.id);
        const at = film.shots.find((x) => x.shot.id === s.id);
        return {
          id: s.id,
          name: s.name,
          ...f,
          ...(f.approved ? { approved: approvalTold(f.approved) } : {}),
          ...(f.plate && at ? { plate: plateTold(doc, at) } : {}),
          notes: f.notes.length,
          film_frames: at ? [at.start, at.start + at.length - 1] : null,
          timecode: at ? filmTimecode(at.start, film.fps) : null,
        };
      }),
      film_frames: film.length,
    };
  },
});

const transitionOp = defineOperator({
  id: 'film.transition',
  label: 'Transition',
  description:
    'How a shot begins from the one before it. The film gets no longer: half of the transition lies before the cut, ' +
    'half after it. On the first shot, or after a gap, it comes from color. With end: true, how a shot ends by itself: ' +
    'its last frames go into color, before empty frames, at the end of the film, or right before a cut (a fade to a ' +
    'colour, an iris that closes on a face).',
  category: 'Film',
  redoable: true,
  schema: z.object({
    shot: refs('The shot that begins with it (name or id), or a list'),
    end: z
      .boolean()
      .default(false)
      .describe('The shot ends with it instead, going into color; how it begins stays as it is'),
    type: z
      .enum(['CUT', ...TRANSITION_TYPES])
      .default('DISSOLVE')
      .describe(
        'CUT: none. DISSOLVE mixes both (time passes), DIP goes through color, WIPE uncovers along the angle, PUSH ' +
          'moves the old picture out, IRIS opens a circle, WHIP blurs both along the angle',
      ),
    length: frames(
      'Film frames it lasts, both sides of the cut together; at an end they are the last ones of the shot (default: ' +
        '1 s, a whip 1/3 s, an iris at an end 1.5 s)',
      2,
      2000,
    ).optional(),
    color: colorParam('What it goes through (DIP, across a gap) or into (end)').optional(),
    angle_deg: z
      .number()
      .min(-360)
      .max(360)
      .optional()
      .describe('Direction in degrees: 0 to the right, 90 up'),
    softness: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe('Width of the soft edge (WIPE, IRIS), a share of the frame'),
    center: z
      .union([z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]), z.string().min(1).max(200)])
      .nullable()
      .optional()
      .describe(
        'Where the circle of an IRIS closes or opens: [x, y], shares of the picture from the left and from the top, or ' +
          'somebody or something by name, followed as it moves (a face). null: the middle',
      ),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const shots = getShots(doc);
    const targets = asList(p.shot).map((r) => shotOf(doc, r, shots));
    const field = p.end ? 'transition_out' : 'transition';
    if (p.center && p.type !== 'IRIS') refuse('center is the middle of an IRIS: give type IRIS with it');
    const { fps } = filmTimeline(doc);
    const patches = targets.map((s): [string, Partial<ShotFilmData>] => {
      if (p.type === 'CUT') return [s.id, { [field]: null }];
      const film = doc.getShotFilm(s.id);
      const old = film[field];
      const keep = old?.type === p.type ? old : null;
      const t = keep ?? {
        ...defaultTransition(p.type),
        length: Math.max(
          2,
          Math.round((p.type === 'WHIP' ? 1 / 3 : p.end && p.type === 'IRIS' ? 1.5 : 1) * (fps / 2)) * 2,
        ),
      };
      const next = {
        ...t,
        ...(p.length === undefined ? {} : { length: p.length }),
        ...(p.color === undefined ? {} : { color: rgb(p.color) }),
        ...(p.angle_deg === undefined ? {} : { angle: (p.angle_deg * Math.PI) / 180 }),
        ...(p.softness === undefined ? {} : { softness: p.softness }),
        ...(p.center === undefined
          ? {}
          : {
              center:
                typeof p.center === 'string' ? thingsIn(doc, [p.center], saidOf(doc, film))[0] : p.center,
            }),
      };
      return [s.id, { [field]: next }];
    });
    updateShotFilms(doc, patches);
    const film = filmTimeline(doc);
    const found = filmChecks(doc, { shots: targets.map((s) => s.id), desk: false }).filter((f) =>
      f.code.startsWith('transition_'),
    );
    for (const f of found) ctx.report('WARNING', `${f.message}. ${f.fix}`);
    const scene = typeof p.center === 'string' ? new DeskScene(doc) : null;
    // where the picture has what the circle is to close on or to open from, at the last or the first frame
    const circleAt = (s: ShotData, at: FilmShot | undefined): [number, number] | null => {
      const id = doc.getShotFilm(s.id)[field]?.center;
      if (!scene || typeof id !== 'string' || !at || !s.camera) return null;
      const frame = sceneFrameOf(at, p.end ? at.start + at.length - 1 : at.start);
      const seen = placeInPicture(scene, s.camera, id, frame, s);
      if (!seen || seen.some((v) => v < 0 || v > 1))
        ctx.report(
          'WARNING',
          `${doc.getObject(id)?.name ?? p.center} is not in the picture at the ${p.end ? 'end' : 'beginning'} of ` +
            `shot ${s.name}: the circle ${p.end ? 'closes' : 'opens'} ${seen ? 'at its edge' : 'in its middle'}`,
        );
      return seen && (seen.map((v) => Math.round(v * 100) / 100) as [number, number]);
    };
    return {
      shots: targets.map((s) => {
        const at = film.shots.find((x) => x.shot.id === s.id);
        const before = at && at.index > 0 && !at.gap ? film.shots[at.index - 1] : null;
        if (p.end) {
          const after = at && film.shots[at.index + 1];
          const end = at ? at.start + at.length : 0;
          return {
            shot: s.name,
            ending: doc.getShotFilm(s.id).transition_out ?? null,
            length: at?.ending?.length ?? 0,
            film_frames: at?.ending ? [end - at.ending.length, end - 1] : null,
            ...(scene ? { closes_at: circleAt(s, at) } : {}),
            empty_frames_after: at ? (after ? after.gap : film.tail) : null,
          };
        }
        return {
          shot: s.name,
          transition: doc.getShotFilm(s.id).transition,
          // what the shots leave room for
          length: at?.transition?.length ?? 0,
          ...(scene ? { opens_at: circleAt(s, at) } : {}),
          film_frames: at?.transition
            ? [
                Math.ceil(at.start - (before ? at.transition.length / 2 : 0)),
                Math.ceil(at.start + at.transition.length / 2) - 1,
              ]
            : null,
          free_frames_before: at ? at.shot.frame_start - at.free[0] : null,
          free_frames_after_the_shot_before:
            before && Number.isFinite(before.free[1]) ? before.free[1] - before.shot.frame_end : null,
        };
      }),
    };
  },
});

const shotsOp = defineOperator({
  id: 'film.shots_from_script',
  label: 'Shots from Script',
  description:
    'Covers scenes of the script with shots as a director and an editor would: the place, the master, over the ' +
    'shoulder, singles by who speaks and who listens, inserts, reactions, each as long as what is said and done in it ' +
    'takes. Makes them in the cut, puts the cast on the marks of the set (film.stage), and gives each shot a camera; ' +
    'shots of somebody who is not in the scene stay planned. Tells the scene frames each line and action falls on: ' +
    'film.perform has the characters act there. ' +
    'Scenes that have shots keep them unless replace is true; shots without a camera get one when it is called again.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    scene: z
      .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(500)])
      .optional()
      .describe('Number of the scene, or a list; without it all scenes'),
    style: z
      .enum(COVERAGE_STYLES)
      .default('CLASSIC')
      .describe(
        'CLASSIC; LYRICAL: few, long, wide, slowly moving; DYNAMIC: many, short, low and close; COMEDY: two-shots held ' +
          'for the reaction; SUSPENSE: slow and close, creeping in',
      ),
    pace: z
      .number()
      .min(0.25)
      .max(4)
      .default(1)
      .describe('2 cuts twice as fast, 0.5 half as fast; lines keep their time'),
    cameras: z
      .enum(['AUTO', 'AGAIN', 'NONE'])
      .default('AUTO')
      .describe(
        'AUTO: for shots that have none yet; AGAIN: anew for all shots made from the script, after the actors moved; ' +
          'NONE: plan only',
      ),
    stage: z
      .enum(['AUTO', 'NONE'])
      .default('AUTO')
      .describe(
        'AUTO: with the cameras, puts characters nobody has placed yet on the marks of the set; NONE: leaves them',
      ),
    handles: frames('Free scene frames between two script scenes, for dissolves', 0, 1000).default(12),
    replace: z
      .boolean()
      .default(false)
      .describe('Take out the shots these scenes have, with their cameras and strips'),
    captions: z.boolean().default(true).describe("Make a title of each 'SUPER:' of the script"),
    apply: z.boolean().default(true).describe('false: only tell the plan, change nothing'),
  }),
  execute(ctx, p) {
    const r = shotsFromScript(ctx, {
      ...p,
      scenes: p.scene === undefined ? undefined : typeof p.scene === 'string' ? [p.scene] : p.scene,
    });
    const without = r.scenes.flatMap((s) => s.shots.filter((x) => x.no_camera));
    if (without.length) {
      const why = [...new Set(without.map((x) => x.no_camera!))];
      ctx.report('WARNING', `${without.length} shots are planned without a camera: ${listed(why, 5)}`);
    }
    const unmade = r.scenes.flatMap((s) =>
      s.shots.flatMap((x) => (x.missing ? [`'${x.missing}' (${x.name})`] : [])),
    );
    if (unmade.length)
      ctx.report(
        'WARNING',
        `No object is called ${listed(unmade, 5)}: ${unmade.length > 1 ? 'these shots show' : 'this shot shows'} the ` +
          'place instead. Make it, as an object or an effect (fx.add), and call this again',
      );
    const kept = r.scenes.filter((s) => s.done === 'KEPT').map((s) => s.number);
    if (kept.length && !p.replace)
      ctx.report(
        'INFO',
        `Scene ${listed(kept)} ${kept.length > 1 ? 'have' : 'has'} shots already and keeps them (replace: true makes them anew)`,
      );
    const scripts = kept.length ? filmBreakdown(ctx.doc).scenes.filter((s) => kept.includes(s.number)) : [];
    const lacking = lackingScenes(ctx.doc, scripts)
      .filter((l) => !l.doubt)
      .map((l) => l.scene.number);
    if (lacking.length)
      ctx.report(
        'WARNING',
        `Scene ${listed(lacking)} ${lacking.length > 1 ? 'were' : 'was'} rewritten since ${lacking.length > 1 ? 'their' : 'its'} ` +
          'shots were made: film.conform fits these to the script and keeps what stays',
      );
    for (const s of r.staged)
      for (const x of s.places)
        if (x.warning) ctx.report('WARNING', `Scene ${s.number}, ${x.who}: ${x.warning}`);
    const { stopped, ...told } = r;
    if (stopped.length)
      ctx.report(
        'INFO',
        `The people of scene ${listed(stopped)} acted for the shots before; film.perform has them act for these`,
      );
    return {
      ...told,
      staged: r.staged.map((s) => ({ scene: s.number, ...stagingReport(ctx.doc, s) })),
      ...(stopped.length ? { acting_to_do: stopped } : {}),
    };
  },
});

const noteStrokeSchema = z.object({
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .describe('#rrggbb'),
  width: z.number().min(0.001).max(0.1).describe("Width as a share of the picture's height, 0.006 as a rule"),
  points: z
    .array(z.number().min(-0.5).max(1.5))
    .min(2)
    .max(2000)
    .refine((v) => v.length % 2 === 0, 'points are pairs: x, y, x, y …')
    .describe("x, y, x, y …: shares of the picture's width and height from its upper left corner"),
});

const noteSet = defineOperator({
  id: 'film.note_set',
  label: 'Review Note',
  description:
    'Writes a note of a review to a shot, on one of its frames or on all of it; with note it changes one, and with ' +
    'resolved settles it. What was done about it is said with film.note_answer.',
  category: 'Film',
  schema: z.object({
    shot: z.string().min(1).max(200).describe('Name or id of the shot'),
    note: z.string().max(100).optional().describe('Id of the note to change'),
    text: z.string().min(1).max(2000).optional().describe('What it says'),
    author: z.string().max(100).optional().describe('Who says it'),
    for: z
      .string()
      .max(100)
      .optional()
      .describe('Whom it is for: a name, "light", "animation"; "": whoever takes it'),
    frame: z
      .number()
      .int()
      .min(0)
      .max(1_000_000)
      .nullable()
      .optional()
      .describe("Film frame counted from the shot's start; null or left out: the whole shot"),
    resolved: z
      .boolean()
      .optional()
      .describe('true settles it: whoever decides is content; false opens it again, to do once more'),
    drawing: z
      .array(noteStrokeSchema)
      .max(MAX_NOTE_STROKES)
      .optional()
      .describe('Lines drawn over the picture of its frame; []: none'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const s = shotOf(doc, p.shot);
    const notes = doc.getShotFilm(s.id).notes;
    const i = p.note ? notes.findIndex((n) => n.id === p.note) : -1;
    if (p.note && i < 0)
      refuse(`Shot ${s.name} has no note '${p.note}'; it has ${listed(notes.map((n) => n.id))}`, 'NOT_FOUND');
    if (i < 0 && !p.text && !p.drawing?.length) refuse('text is missing: what the note says');
    if (i < 0 && notes.length >= MAX_NOTES)
      refuse(`A shot has at most ${MAX_NOTES} notes: remove settled ones`);
    const old =
      i >= 0
        ? notes[i]
        : {
            id: newId(),
            author: '',
            text: '',
            frame: null,
            resolved: false,
            created_at: new Date().toISOString(),
          };
    const note: ReviewNote = {
      ...old,
      ...(p.text === undefined ? {} : { text: p.text }),
      ...(p.author === undefined ? {} : { author: p.author }),
      ...(p.frame === undefined ? {} : { frame: p.frame }),
      ...(p.resolved === undefined ? {} : { resolved: p.resolved }),
    };
    if (p.drawing?.length) note.drawing = p.drawing;
    else if (p.drawing) delete note.drawing;
    if (p.for) note.for = p.for;
    else if (p.for === '') delete note.for;
    // what was done was something else
    if ((p.text !== undefined && p.text !== old.text) || p.drawing || p.resolved === false) delete note.done;
    const next = [...notes];
    if (i >= 0) next[i] = note;
    else next.push(note);
    doc.updateShotFilm(s.id, { notes: next });
    const at = filmTimeline(doc).shots.find((x) => x.shot.id === s.id);
    if (at && note.frame !== null && note.frame >= at.length)
      ctx.report(
        'WARNING',
        `Shot ${s.name} has ${at.length} film frames: frame ${note.frame} lies after its end`,
      );
    return {
      shot: s.name,
      note,
      film_frame: at ? at.start + (note.frame ?? 0) : null,
      open: next.filter((n) => !n.resolved).length,
    };
  },
});

const noteAnswer = defineOperator({
  id: 'film.note_answer',
  label: 'Answer Note',
  description:
    'Says something to a note of a review, and that what it asks for is done; then it waits for a look of whoever ' +
    'decides, who settles it with film.note_set {resolved: true} or says what is still missing with done: false.',
  category: 'Film',
  schema: z.object({
    shot: z.string().min(1).max(200).describe('Name or id of the shot'),
    note: z.string().min(1).max(100).describe('Id of the note'),
    text: z.string().min(1).max(2000).optional().describe('What is said to it: what was changed, a question'),
    author: z.string().max(100).optional().describe('Who says it'),
    done: z
      .boolean()
      .optional()
      .describe(
        'true: what it asks for is done; false: it is to do, again or still, also when it was settled',
      ),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const s = shotOf(doc, p.shot);
    const notes = doc.getShotFilm(s.id).notes;
    const i = notes.findIndex((n) => n.id === p.note);
    if (i < 0)
      refuse(`Shot ${s.name} has no note '${p.note}'; it has ${listed(notes.map((n) => n.id))}`, 'NOT_FOUND');
    if (!p.text && p.done === undefined) refuse('Give text, done, or both');
    const old = notes[i]!;
    if (p.text && (old.answers?.length ?? 0) >= MAX_ANSWERS)
      refuse(`A note has at most ${MAX_ANSWERS} answers: settle it and write a new one`);
    const now = new Date().toISOString();
    const note: ReviewNote = {
      ...old,
      ...(p.text
        ? { answers: [...(old.answers ?? []), { author: p.author ?? '', text: p.text, created_at: now }] }
        : {}),
    };
    if (p.done) note.done = { by: p.author ?? '', at: now };
    else if (p.done === false) {
      delete note.done;
      note.resolved = false;
    }
    doc.updateShotFilm(s.id, { notes: notes.map((n, k) => (k === i ? note : n)) });
    return { shot: s.name, note, state: noteState(note) };
  },
});

const noteRemove = defineOperator({
  id: 'film.note_remove',
  label: 'Remove Notes',
  description: 'Deletes review notes of a shot: those named, or all that are resolved.',
  category: 'Film',
  schema: z.object({
    shot: z.string().min(1).max(200).describe('Name or id of the shot'),
    notes: z
      .array(z.string().max(100))
      .min(1)
      .max(MAX_NOTES)
      .optional()
      .describe('Ids of the notes; without them the resolved ones'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const s = shotOf(doc, p.shot);
    const notes = doc.getShotFilm(s.id).notes;
    const lost = p.notes?.filter((id) => !notes.some((n) => n.id === id)) ?? [];
    if (lost.length) refuse(`Shot ${s.name} has no note ${listed(lost)}`, 'NOT_FOUND');
    const next = notes.filter((n) => (p.notes ? !p.notes.includes(n.id) : !n.resolved));
    doc.updateShotFilm(s.id, { notes: next });
    return { shot: s.name, removed: notes.length - next.length, left: next.length };
  },
});

const describeOp = defineOperator({
  id: 'film.describe',
  label: 'Describe Film',
  description:
    'The whole film as text and as data: scenes, shots with film frames and timecode, strips, sounds, lengths, what is ' +
    'missing. Call it first on a film you do not know.',
  category: 'Film',
  undo: false,
  schema: z.object({
    scene: sceneNumberParam.optional().describe('Only this scene of the script'),
    detail: z.boolean().default(true).describe('false: only names, frames and framings of the shots'),
  }),
  execute: (ctx, p) => describeFilm(ctx.doc, p),
});

const checkOp = defineOperator({
  id: 'film.check',
  label: 'Check Film',
  description:
    'Looks through the film for what is missing or wrong, the worst first, each finding with its shot or strip, its film ' +
    'frame and what to do: cameras, continuity (line of action, jump cuts, people out of frame), lengths, transitions, ' +
    'titles and subtitles, sound, credits. `motion` watches everybody move too: feet that slide, joints that snap. ' +
    'What is meant so is accepted with film.finding_accept and left out.',
  category: 'Film',
  undo: false,
  schema: z.object({
    scene: z
      .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(500)])
      .optional()
      .describe('Only these scenes of the script'),
    shots: z
      .array(z.string().min(1).max(200))
      .max(512)
      .optional()
      .describe('Only these shots (names or ids)'),
    min_severity: z
      .enum(['error', 'warning', 'info'])
      .default('info')
      .describe('error: faults only; warning: what probably shows; info: also what is not done yet'),
    continuity: z
      .boolean()
      .default(true)
      .describe('Look through the cameras too (reads the scene at every shot: the slow part)'),
    motion: z
      .boolean()
      .default(false)
      .describe(
        'Watch everybody in every frame of the shots too: feet that slide, sink or hover, joints that snap, arms in ' +
          'bodies, things off the hand, people like statues (about a second for 4 s of film; once, at the end)',
      ),
    accepted: z
      .boolean()
      .default(false)
      .describe('Also list what is accepted as meant (film.finding_accept), with why'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const all = getShots(doc);
    const scenes = typeof p.scene === 'string' ? [p.scene] : p.scene;
    if (scenes) {
      const known = new Set([
        ...filmBreakdown(doc).scenes.map((s) => s.number),
        ...all.map((s) => doc.getShotFilm(s.id).scene).filter(Boolean),
      ]);
      const missing = scenes.filter((n) => !known.has(n));
      if (missing.length)
        refuse(`The film has no scene ${listed(missing)}; its scenes are ${listed([...known])}`, 'NOT_FOUND');
    }
    const found = filmChecks(doc, {
      shots: p.shots?.map((r) => shotOf(doc, r, all).id),
      scenes,
      desk: p.continuity,
      motion: p.motion,
      accepted: true,
    }).filter((f) => isAsBad(f, p.min_severity));
    const told = p.accepted ? found : found.filter((f) => !f.accepted);
    return checkReport(doc, told, found.length - told.length);
  },
});

export function registerStoryOperators(reg: OperatorRegistry): void {
  reg.register(settings);
  reg.register(scriptSet);
  reg.register(scriptBreakdownOp);
  reg.register(roleOp);
  reg.register(sceneOp);
  reg.register(shotsOp);
  reg.register(shotOp);
  reg.register(transitionOp);
  reg.register(noteSet);
  reg.register(noteAnswer);
  reg.register(noteRemove);
  reg.register(describeOp);
  reg.register(checkOp);
}
