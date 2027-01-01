import { z } from 'zod';
import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  LIBRARY_KIND_NAMES,
  filmExportParamsShape,
  filmLibrary,
  filmTimecode,
  filmTimeline,
  markAccepted,
  runImportCalls,
} from '@3d-editor/core';
import { MEDIA_KINDS, MEDIA_OPERATORS, VOICE_OPERATOR, type MediaKind } from '../film/import';
import { MOVIE_USES } from '../film/movies';
import { isMovie } from '../film/movie-import';
import {
  filmCheckShape,
  filmFramesShape,
  filmListenShape,
  filmOverviewShape,
  hearRequest,
  lookRequest,
} from '../film/params';
import {
  MAX_SHEET_LOOKS,
  MAX_SINGLE_LOOKS,
  type CallOptions,
  type FilmCheckAnswer,
  type FilmImage,
} from '../film/service';
import { MAX_IMPORT_BYTES } from './fetch-limited';
import { toolOnlyOperator } from './operator-groups';
import { firstSentence, searchOperators } from './operator-search';
import { keepAlive, progressReporter, renderToolError } from './rendering';
import {
  EDIT,
  READ_ONLY,
  baseUrl,
  projectArg,
  type ToolContext,
  type ToolExtra,
  type ToolRegistrar,
} from './tool-kit';

/*
 * The film tools (docs/mcp.md, "Film"): what somebody needs who makes a film and can neither see nor hear
 * it. How far it is and what comes next, pictures of any of its frames, its sound as a picture and as
 * numbers, what is wrong with it, what there is ready-made, files from outside, and the finished film.
 * Everything that changes the film goes through its operators (run_operator, batch). The work is done by
 * the film service (film/service.ts), which the REST routes use too.
 */

/** What is said of a film whose sounds are still being made: the next call goes on where this one stopped. */
const notYetHeard = (ready: number): { ready: number; more: string } => ({
  ready: Math.round(ready * 100) / 100,
  more: `The sounds of this film are being made for the first time, ${Math.round(ready * 100)} % of it is ready and kept. The same call goes on from there.`,
});

/** Runs a job of the film service, and tells a client that asked for it how far it is. */
export async function working<T>(
  extra: ToolExtra,
  what: string,
  job: (call: CallOptions) => Promise<T>,
): Promise<T> {
  const tell = progressReporter(extra);
  let counted: { done: number; of: number; what: string } | null = null;
  // also while nothing can be counted: clients give up on a call that stays silent
  const stop = keepAlive(extra, (s) => ({
    progress: (counted?.done ?? 0) + Math.min(0.9, s / 100),
    total: counted?.of ?? 1,
    message: counted?.what ?? `${what}, ${s} s`,
  }));
  try {
    return await job({
      signal: extra.signal,
      onProgress: (done, of, about) => {
        counted = { done, of, what: about };
        tell?.({ progress: done, total: of, message: about });
      },
    });
  } catch (err) {
    throw renderToolError(err, what);
  } finally {
    stop();
  }
}

type Block = CallToolResult['content'][number];

export const imageBlock = (i: Pick<FilmImage, 'data' | 'mime'>): Block => ({
  type: 'image',
  data: Buffer.from(i.data.buffer, i.data.byteOffset, i.data.byteLength).toString('base64'),
  mimeType: i.mime,
});
export const textBlock = (text: string): Block => ({ type: 'text', text });

/** What can be done with a file once it is here. */
const USES: Readonly<Record<MediaKind, string>> = {
  image:
    'texture.assign puts it on a surface, film.strip_add {type: "IMAGE"} lays it over the film, film.shot {board} makes it the storyboard of a shot',
  panorama:
    'It lights the world now and stands behind it: world.environment_set {sun_rotation} turns its sun, {strength} makes it brighter; film.scene {world: {environment: "IMAGE", environment_image}} gives it to one scene',
  sound: 'sound.place lays it into the film at a shot, a frame or an accent',
  font: 'style.font of film.title, film.credits and film.subtitles names it',
  lut: 'look.set gives it to the look of the film, a scene or a shot, if `target` has not done so already',
  script: 'film_overview says what comes next (film.script_breakdown)',
  subtitles: 'They lie over the film now; film.settings {burn_subtitles: true} draws them into the picture',
  motion: 'mocap.retarget {source, actor, frame} has somebody do it',
  movie:
    'film.strip_add {type: "CLIP", movie, with_sound} lays it over the film, film.shot {"plate": {"movie": …}} makes it the finished picture of a shot, film.screen {object, movie} shows it on a television or a telephone, texture.assign {moving} on any surface',
};

/** A finding as an agent needs it: where, what, how to mend it, and the call that does. */
const findingOf = (f: FilmCheckAnswer['findings'][number]) => ({
  severity: f.severity,
  code: f.code,
  ...(f.shot_name ? { shot: f.shot_name } : {}),
  ...(f.frame === null ? {} : { frame: f.frame, timecode: f.timecode }),
  ...(f.strip ? { strip: f.strip } : {}),
  message: f.message,
  fix: f.fix,
  ...(f.call ? { call: f.call } : {}),
  ...(f.accepted ? { accepted: f.accepted } : {}),
});

export function registerFilmTools(tool: ToolRegistrar, ctx: ToolContext): void {
  tool(
    'film_overview',
    {
      title: 'Film overview',
      description:
        'How far a film is and what comes next. The film as a table (every shot with film frame, timecode, length, framing, what it is to show, its lines; the strips over it), the steps of making one with what each has and lacks, and `next`: the step to go on with, as operator calls ready to be sent, all with batch {operations: next.calls} (words in <angle brackets> are yours to fill in). `step` gives the calls of another step. Call it first on a film you do not know, and after every step.',
      annotations: READ_ONLY,
    },
    { project: projectArg, ...filmOverviewShape },
    async ({ project, ...a }, extra) => {
      const p = await ctx.agent.project(project);
      const { text, ...rest } = await working(extra, 'Reading the film', (call) =>
        ctx.film.overview(p, a, call),
      );
      return { content: [textBlock(text), textBlock(JSON.stringify(rest))] };
    },
  );

  tool(
    'film_frames',
    {
      title: 'Look at the film',
      description: `Pictures of any frames of the film as it would be exported, with titles, transitions and looks, without an export: the middle of every shot on one labelled sheet by default, or the shots of scenes, single shots, frames, a stretch. With them a line for each: when it is and what the shot is to show, so compare the two. \`notes\` shows what a review has noted, with the lines drawn for it. Up to ${MAX_SHEET_LOOKS} pictures on a sheet (quick draft pictures) or ${MAX_SINGLE_LOOKS} single ones in finished quality; when it stops earlier, \`skip\` goes on. Look after every step, and always before you call a shot done.`,
      annotations: READ_ONLY,
    },
    { project: projectArg, ...filmFramesShape },
    async ({ project, ...a }, extra) => {
      const p = await ctx.agent.project(project);
      const of = a.state ? { id: p.id, scene: (await ctx.history.scene(p.id, a.state)).scene } : p;
      const seen = await working(extra, 'Drawing the film', (call) =>
        ctx.film.look(of, lookRequest(of.scene, a), call),
      );
      const n = seen.looks.length;
      const head = [
        `${n === 1 ? 'Picture' : 'Pictures'} ${a.skip + 1}${n > 1 ? ` to ${a.skip + n}` : ''} of ${seen.of}` +
          `${seen.sheet ? ' on one sheet, left to right' : ''}, ${seen.seconds} s.`,
        ...(seen.next === null ? [] : [`More: the same call with skip: ${seen.next}.`]),
        ...(seen.unknown.length ? [`The film has no ${seen.unknown.join(', no ')}.`] : []),
        ...seen.warnings,
      ];
      return {
        content: [...seen.images.map(imageBlock), textBlock([...head, '', ...seen.lines].join('\n'))],
      };
    },
  );

  tool(
    'film_listen',
    {
      title: 'Listen to the film',
      description:
        "What the film's finished mix sounds like, for somebody who cannot hear it: a picture (the shots, a waveform of every bus, the loudness, a spectrogram, the lines where they are said) and numbers: loudness against its target, every bus, each spoken line and how far it stands above everything else, silences, the loudest moment, and what is wrong. All of it, or a stretch, a scene, shots or one strip; `buses` hears only those. `url` is the sound file, for a person to play. Up to 10 minutes at once.",
      annotations: READ_ONLY,
    },
    { project: projectArg, ...filmListenShape },
    async ({ project, ...a }, extra) => {
      const p = await ctx.agent.project(project);
      const h = await working(extra, 'Listening to the film', (call) =>
        ctx.film.listen(p, hearRequest(p.scene, a), call),
      );
      if (!h.heard) return { content: [textBlock(JSON.stringify(notYetHeard(h.ready)))] };
      const { samples: _, ...heard } = h.heard;
      const { fps } = filmTimeline(p.scene);
      const findings = markAccepted(p.scene, heard.findings).filter((f) => !f.accepted);
      const meant = heard.findings.length - findings.length;
      const answer = {
        begins: filmTimecode(heard.from, fps),
        ends: filmTimecode(heard.to, fps),
        ...heard,
        findings,
        ...(meant ? { accepted_as_meant: meant } : {}),
        ...(h.file
          ? {
              url: `${baseUrl(extra, ctx.config)}/api/projects/${p.id}/renders/${h.file.render}/${h.file.name}`,
              bytes: h.file.bytes,
            }
          : {}),
        ...(h.warnings.length ? { warnings: h.warnings } : {}),
      };
      return { content: [...(h.image ? [imageBlock(h.image)] : []), textBlock(JSON.stringify(answer))] };
    },
  );

  tool(
    'film_check',
    {
      title: 'Check the film',
      description:
        'What is missing or wrong in the film, the worst first: story, people and shots that are not made yet, cuts that jump or cross the line, somebody out of the picture or in a wall, titles and subtitles too fast, sounds that lack. Each says where and what to do; `call`, if there, is the operator call that mends it. `pictures` also draws every shot small: too dark, burnt out, faces that cannot be read. `motion` watches everybody move: feet that slide, joints that snap, statues. `sound` listens to the mix: drowned lines, silence. What is meant so, accept: operator film.finding_accept {code, shot or strip, why, says: its message}; it is told again only when it changes, `accepted` lists it.',
      annotations: READ_ONLY,
    },
    {
      project: projectArg,
      ...filmCheckShape,
      limit: z.number().int().min(1).max(500).default(60).describe('Most findings told'),
    },
    async ({ project, limit, ...a }, extra) => {
      const p = await ctx.agent.project(project);
      const r = await working(extra, 'Checking the film', (call) => ctx.film.check(p, a, call));
      return {
        errors: r.errors,
        warnings: r.warnings,
        infos: r.infos,
        ...(r.accepted ? { accepted_as_meant: r.accepted } : {}),
        ...(r.left_out ? { less_bad_left_out: r.left_out } : {}),
        looked_at: a.pictures
          ? `the pictures of ${r.looked} shot${r.looked === 1 ? '' : 's'}`
          : 'no pictures (pass pictures: true)',
        movement: a.motion
          ? `of the people in ${r.watched} shot${r.watched === 1 ? '' : 's'}`
          : 'not watched (pass motion: true)',
        ...(r.not_looked.length ? { no_time_for: r.not_looked } : {}),
        listened: r.listened
          ? 'to the whole mix'
          : r.sound_ready < 1
            ? notYetHeard(r.sound_ready).more
            : 'no (pass sound: true)',
        findings: r.findings.slice(0, limit).map(findingOf),
        ...(r.findings.length > limit ? { more: r.findings.length - limit } : {}),
        seconds: r.seconds,
      };
    },
  );

  tool(
    'film_library',
    {
      title: 'What there is ready-made',
      description:
        'Finds what a film can use ready-made by plain words: "she waves", "thunderstorm", "spooky", "old man", "door slams". Movements and faces, characters, voices, sets, props and models, materials, effects, water, cloth, sounds and music, looks, framings, camera moves, transitions, titles. Every match is what it is and `use`: the operator call that brings it in, with what is yours to fill in in <angle brackets>. Also other operators that answer the words. Without `search`: the kinds and how many there are of each; with `kind` alone: the entries of a kind.',
      annotations: READ_ONLY,
    },
    {
      search: z.string().max(200).optional().describe('What is looked for, in plain words (English)'),
      kind: z.enum(LIBRARY_KIND_NAMES).optional().describe('Only things of this kind'),
      limit: z.number().int().min(1).max(100).default(12).describe('Most entries'),
    },
    (a) => {
      const { matches, found, kinds } = filmLibrary({ search: a.search, kind: a.kind, limit: a.limit });
      const words = a.search?.trim() ?? '';
      const used = new Set(matches.map((m) => m.use.operator));
      const operators = words
        ? searchOperators(ctx.registry.describe(), words, {
            among: (o) => !toolOnlyOperator(o.id) && !used.has(o.id),
          })
            .slice(0, 5)
            .map((o) => ({ id: o.id, about: firstSentence(o.description) }))
        : [];
      return {
        found,
        ...(kinds ? { kinds } : { matches }),
        ...(operators.length ? { operators } : {}),
        ...(words && !found
          ? { hint: 'Nothing ready-made has these words: try others, or build it (list_operators).' }
          : {}),
      };
    },
  );

  tool(
    'media_import',
    {
      title: 'Import media',
      description: `Brings a file into the film from an http(s) address, as base64 or as text (max ${MAX_IMPORT_BYTES / 1048576} MB): a picture (PNG, JPEG; WebP, GIF, TIFF, AVIF, BMP, PSD become PNG), a round picture of a place that lights the world (.hdr, .exr), a sound (WAV, MP3, Ogg, Opus, FLAC, M4A, AIFF; its length and loudness are measured), a font, a .cube look-up table, a script in Fountain, subtitles (SRT, VTT), motion capture (BVH, FBX: its motion alone), a moving picture (MP4, MOV, WebM, GIF, or a ZIP of numbered PNG, JPEG, EXR). Answers with what the file is and the id it has here; \`params\` are further parameters of the operator it ends in. Give \`credit\` with maker and licence: it goes into the credits. Use only files you may use.`,
      annotations: { ...EDIT, openWorldHint: true },
    },
    {
      project: projectArg,
      kind: z
        .enum(MEDIA_KINDS)
        .optional()
        .describe(
          `What it is for (default: seen from the file). Ends in: ${MEDIA_KINDS.map((k) => `${k} ${MEDIA_OPERATORS[k]}`).join(', ')}`,
        ),
      url: z.string().max(4000).optional(),
      data_base64: z.string().min(1).optional().describe('The file itself (a data: URI works too)'),
      text: z.string().min(1).optional().describe('A script, subtitles or a .cube table as they are written'),
      name: z.string().max(200).optional().describe("What it is called here (default: the file's name)"),
      credit: z
        .string()
        .max(500)
        .optional()
        .describe('Sounds and fonts: maker, source and licence, for the credits'),
      max_side: z
        .number()
        .int()
        .min(16)
        .max(8192)
        .optional()
        .describe('Pictures: longer side in pixels at most; larger ones are made smaller'),
      scene: z
        .string()
        .max(20)
        .optional()
        .describe('With `line`: a recorded voice for this scene of the script, by its number'),
      line: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .optional()
        .describe(
          "The line of the scene the recording says, from 1 (sound.lines lists them): it becomes a take and is heard in place of the made voice; mouth, subtitles and the picture's sound follow (sound.take)",
        ),
      as: z
        .enum(MOVIE_USES)
        .optional()
        .describe(
          'ZIP of numbered pictures. SHOTS: pictures of shots finished elsewhere, named as film_export writes its layers (`<shot>.<number>.exr`); each goes to its shot in place of the drawn one',
        ),
      fps: z
        .number()
        .min(0.1)
        .max(240)
        .optional()
        .describe(
          'Moving pictures: how many a second (default: what the file says; numbered ones: the film’s)',
        ),
      look: z
        .enum(['DONE', 'APPLY'])
        .optional()
        .describe(
          'With SHOTS. DONE: they are shown as they are. APPLY: their linear light goes through the look of the shot (default for OpenEXR)',
        ),
      sound: z.boolean().default(true).describe('Moving pictures: bring their sound too'),
      params: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Further parameters of the operator, e.g. {"target": "film"} for a look-up table'),
    },
    async ({ project, params, as, fps, look, sound, ...file }) => {
      const p = await ctx.agent.project(project);
      const got = await ctx.film.received(file);
      const unsaid = file.kind === undefined && file.line === undefined;
      if (as || file.kind === 'movie' || (unsaid && isMovie(got.bytes, got.file || file.name))) {
        const { calls, ...told } = await ctx.film.movie(p.room, got, {
          ...{ as, fps, look, sound },
          ...{ name: file.name, credit: file.credit },
        });
        p.step(() => runImportCalls(calls, (op, v) => p.runOrThrow(op, v).result));
        const results = p.scene.listMovies().filter((m) => told.movies.some((x) => x.files === m.files));
        ctx.log.info({ project: p.id, kind: 'movie', movies: told.movies.length }, 'media imported');
        return {
          kind: 'movie',
          ...told,
          movies: told.movies.map((m) => ({ ...m, id: results.find((x) => x.files === m.files)?.id })),
          use:
            as === 'SHOTS'
              ? 'The shots show them now under titles, transitions and sound: film_frames looks, film_check tells of missing and outdated ones, film.shot {"plate": null} goes back to the drawn shot'
              : USES.movie,
        };
      }
      const media = await ctx.film.media(file, got);
      const done = p.runOrThrow(media.operator, { ...media.params, ...params });
      ctx.log.info({ project: p.id, kind: media.kind, bytes: media.file.bytes }, 'media imported');
      return {
        kind: media.kind,
        file: media.file,
        ...(media.notes.length ? { notes: media.notes } : {}),
        operator: media.operator,
        result: done.result,
        use:
          media.operator === VOICE_OPERATOR
            ? 'It says its line now: sound.take_set chooses between takes, trims and moves them'
            : USES[media.kind],
      };
    },
  );

  tool(
    'film_export',
    {
      title: 'Export the film',
      description:
        'Export the film as one file with picture and sound: every shot in the order of the edit with its transitions, titles, looks and the mastered mix, MP4 or WebM, with poster, contact sheet and subtitles beside it. Runs in the background and returns at once with the export id: follow it with export_status (wait_s waits; film.check then says what the finished file holds), stop it with cancel_export. Pictures are kept: the next export draws only what has changed; another look takes minutes. quality draft with size 720p is quick. For further work in other programs: codec prores (a master), layers (shots as OpenEXR for compositing). film_publish keeps the finished one for good.',
      annotations: EDIT,
    },
    { project: projectArg, ...filmExportParamsShape },
    async ({ project, ...params }) => {
      const id = await ctx.agent.resolveProjectId(project);
      const job = await ctx.exports.startFilm(id, params);
      return {
        export: job.id,
        status: job.status,
        frames_total: job.progress.frames_total,
        estimate_s: job.progress.eta_s,
        ...(job.film
          ? { duration_s: job.film.duration_s, size: `${job.film.width}x${job.film.height}` }
          : {}),
        ...(job.warnings.length ? { warnings: job.warnings } : {}),
      };
    },
  );

  tool(
    'film_publish',
    {
      title: 'Publish the film',
      description:
        'Keep a finished export for good under a name and a version: exports are deleted after a while, published ones stay with their download links until they are taken back. publish: false takes one back. Each publishing of the same name gets the next version number. list_exports shows them in `published`.',
      annotations: { ...EDIT, idempotentHint: true },
    },
    {
      export: z.string().min(1).describe('Export id (from film_export or list_exports)'),
      publish: z.boolean().default(true).describe('false: take it back'),
      name: z.string().trim().min(1).max(200).optional().describe("Its name (default: the film's title)"),
      version: z.number().int().min(1).max(100_000).optional().describe('Default: the next one of this name'),
      note: z.string().max(2000).optional().describe('What is new in it'),
    },
    async ({ export: id, ...a }, extra) => {
      const job = await ctx.exports.publish(id, a);
      const base = baseUrl(extra, ctx.config);
      return {
        export: job.id,
        published: job.published ?? null,
        files: job.files.map((f) => ({ name: f.name, kind: f.kind, bytes: f.bytes, url: `${base}${f.url}` })),
      };
    },
  );
}

/** `project://{id}/film`: the film as a table, as film_overview gives it. */
export function registerFilmResource(server: McpServer, ctx: ToolContext): void {
  server.registerResource(
    'project-film',
    new ResourceTemplate('project://{id}/film', {
      list: async () => ({
        resources: (await ctx.rooms.listProjects()).map((p) => ({
          uri: `project://${p.id}/film`,
          name: `${p.name} – film`,
          mimeType: 'text/plain',
        })),
      }),
    }),
    {
      title: 'Project film',
      description: 'The film of a project as a table: scenes, shots, lines, strips, and how far it is',
      mimeType: 'text/plain',
    },
    async (uri, variables) => {
      const p = await ctx.agent.project(String(Array.isArray(variables.id) ? variables.id[0] : variables.id));
      const { text, steps } = await ctx.film.overview(p);
      const far = steps.map((s) => `  ${s.state.padEnd(8)} ${s.label}: ${s.about}`);
      return {
        contents: [
          { uri: uri.href, mimeType: 'text/plain', text: [text, '', 'How far it is:', ...far].join('\n') },
        ],
      };
    },
  );
}
