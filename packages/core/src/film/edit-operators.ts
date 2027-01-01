import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { StripData, StripType, TitleStyle } from '../doc/types';
import { SOUND_BUSES, STRIP_BLENDS, STRIP_TYPES, TITLE_ANIMATIONS } from '../doc/types';
import { defaultStrip } from '../doc/film-defaults';
import { getShots } from '../desk/shots';
import type { OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { ordinaryPicture } from '../paint/assign';
import { filmBreakdown } from './breakdown';
import { freeStripChannel, MAX_CHANNEL, MAX_MARKERS, MAX_STRIPS, splitStrip } from './edit';
import {
  asList,
  blockOf,
  colorParam,
  filmFrame,
  frames,
  listed,
  lookParam,
  mergeLook,
  refs,
  refuse,
  rgba,
  sceneNumberParam,
  shotOf,
} from './params';
import { CLIP_FIELDS, clipFields, clipFrames, clipName, clipPatch } from './clip-fields';
import { scriptLinePlaces, unheardLines } from './script-lines';
import { makeSubtitles, SUBTITLE_RULES, type SpokenLine } from './subtitles';
import {
  filmShotAt,
  filmStrips,
  filmTimecode,
  filmTimeline,
  markerFilmFrame,
  type FilmStrip,
  type FilmTimeline,
} from './timeline';
import { BUILT_IN_FACES, titleFace } from './fonts/face';
import { MAX_TITLE_TEXT, layoutTitle, titlePlain, titleReadSeconds } from './title-layout';
import {
  autoCredits,
  creditStrips,
  filmFrameShape,
  presetTitle,
  TITLE_PRESETS,
  type CreditSection,
} from './titles';

/*
 * The operators of the edit: the strips that lie over the cut, and the titles, credits, subtitles and
 * markers made of them.
 */

const styleParam = z
  .strictObject({
    font: z
      .string()
      .max(200)
      .nullable()
      .optional()
      .describe(
        `A font of the project (name or id), or a built-in one: ${Object.keys(BUILT_IN_FACES).join(', ')}; null = SANS`,
      ),
    size: z
      .number()
      .min(0.005)
      .max(2)
      .optional()
      .describe("Size of the letters' em, a share of the picture's height"),
    color: colorParam('Colour of the letters').optional(),
    align: z.enum(['LEFT', 'CENTER', 'RIGHT']).optional().describe('Which end of the lines stands at x'),
    x: z.number().min(-1).max(2).optional().describe('0 left … 1 right edge of the picture'),
    y: z
      .number()
      .min(-1)
      .max(2)
      .optional()
      .describe('0: its top at the top of the picture, 1: its bottom at the bottom'),
    tracking: z
      .number()
      .min(-0.5)
      .max(5)
      .optional()
      .describe('Extra space between letters, shares of the size'),
    leading: z.number().min(0.5).max(5).optional().describe('Distance of the lines, 1 = single'),
    outline: z.number().min(0).max(0.5).optional().describe('Width of an outline, a share of the size'),
    outline_color: colorParam('Colour of the outline').optional(),
    shadow: z.number().min(0).max(0.5).optional().describe('Drop shadow, a share of the size'),
    background: colorParam('A box behind the text; four numbers with its opacity last').optional(),
    animation: z
      .enum(TITLE_ANIMATIONS)
      .optional()
      .describe(
        'How it comes: FADE, RISE (moving up), TYPE (letter by letter), TRACK (letters part slowly), ROLL (credits)',
      ),
  })
  .describe('How the text looks; only the fields given change');

/** A font by name or id: a file's, a built-in one, null for the built-in sans serif. */
function fontOf(doc: SceneDoc, ref: string | null): string | null {
  if (ref === null || ref.toUpperCase() === 'SANS') return null;
  const own = ref.toUpperCase();
  if (own in BUILT_IN_FACES) return own;
  const built = Object.keys(BUILT_IN_FACES).join(', ');
  return blockOf(doc.listFonts(), ref, 'Font', `Built in: ${built}; film.font_import takes a font file`);
}

function styleOf(doc: SceneDoc, s: z.infer<typeof styleParam> | undefined): Partial<TitleStyle> {
  if (!s) return {};
  const { font, color, outline_color, background, ...rest } = s;
  return {
    ...rest,
    ...(font === undefined ? {} : { font: fontOf(doc, font) }),
    ...(color === undefined ? {} : { color: rgba(color) }),
    ...(outline_color === undefined ? {} : { outline_color: rgba(outline_color) }),
    ...(background === undefined ? {} : { background: rgba(background, 0.6) }),
  };
}

/** The fields of a strip an operator may write, besides its place. */
const fields = {
  name: z.string().min(1).max(200).optional().describe('Its name in the edit'),
  mute: z.boolean().optional().describe('Neither seen nor heard'),
  lock: z.boolean().optional().describe('Refuse changes until it is unlocked'),
  fade_in: frames('Frames it takes to come').optional(),
  fade_out: frames('Frames it takes to go').optional(),
  sound: z.string().max(200).optional().describe('SOUND: a sound of the project (name or id)'),
  bus: z
    .enum(SOUND_BUSES)
    .optional()
    .describe('SOUND: what it is in the mix; music goes down under dialogue'),
  gain_db: z.number().min(-96).max(24).optional().describe('SOUND: level in dB'),
  pan: z.number().min(-1).max(1).optional().describe('SOUND: −1 left … 1 right'),
  offset: z
    .number()
    .min(0)
    .max(100_000)
    .optional()
    .describe('SOUND, CLIP: seconds left out at its beginning'),
  speed: z
    .number()
    .min(0.05)
    .max(20)
    .optional()
    .describe('SOUND, CLIP: playback rate; the pitch of a sound goes with it'),
  loop: z.boolean().optional().describe('SOUND: begins again at its end'),
  envelope: z
    .array(z.tuple([z.number().min(0).max(1_000_000), z.number().min(-96).max(24)]))
    .max(500)
    .optional()
    .describe('SOUND: level changes, [frame from the strip’s start, dB], linear between them'),
  opacity: z.number().min(0).max(1).optional().describe('Pictures: 0 unseen … 1'),
  blend: z.enum(STRIP_BLENDS).optional().describe('Pictures: how it joins what is under it'),
  text: z
    .string()
    .max(MAX_TITLE_TEXT)
    .optional()
    .describe(
      'TITLE, SUBTITLE: the text. A line that begins with {0.5} is half the size, with {2 ROUNDED} twice and in that ' +
        'built-in face; a tab parts two columns',
    ),
  speaker: z.string().max(200).optional().describe('SUBTITLE: who says it'),
  style: styleParam.optional(),
  image: z.string().max(200).optional().describe('IMAGE: an image of the project (name or id)'),
  fit: z
    .enum(['CONTAIN', 'COVER', 'STRETCH'])
    .optional()
    .describe('IMAGE, CLIP: whole inside the frame, filling it, or stretched'),
  scale: z.number().min(0.01).max(100).optional().describe('IMAGE, CLIP: its size, 1 = as it fits'),
  shift: z
    .tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)])
    .optional()
    .describe('IMAGE, CLIP: moved right and up, shares of the frame’s height'),
  ...clipFields,
  motion: z
    .object({
      scale: z.number().min(0.01).max(100).optional().describe('The size it ends with'),
      shift: z
        .tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)])
        .optional()
        .describe('Where it ends'),
    })
    .strict()
    .nullable()
    .optional()
    .describe(
      'IMAGE: a slow move over the whole strip, from scale and shift to these: {scale: 1.12} pushes in, {shift: [0.1, 0]} ' +
        'drifts to the right (with a scale that leaves no edge free); null = it stands still',
    ),
  color: colorParam('COLOR: its colour').optional(),
  look: lookParam.optional(),
};
type FieldParams = { [K in keyof typeof fields]?: z.infer<(typeof fields)[K]> };

/** Which fields belong to which type of strip. */
const PICTURE = ['opacity', 'blend'] as const;
const OWN: Readonly<Record<StripType, readonly string[]>> = {
  SOUND: ['sound', 'bus', 'gain_db', 'pan', 'offset', 'speed', 'loop', 'envelope'],
  TITLE: ['text', 'style', ...PICTURE],
  SUBTITLE: ['text', 'speaker', 'style', ...PICTURE],
  IMAGE: ['image', 'fit', 'scale', 'shift', 'motion', ...PICTURE],
  CLIP: [
    ...['movie', 'source_shot', 'offset', 'speed', 'end', 'fit', 'scale', 'shift', 'turn', 'window', 'keys'],
    ...PICTURE,
  ],
  COLOR: ['color', ...PICTURE],
  ADJUSTMENT: ['look', ...PICTURE],
};
const COMMON = ['name', 'mute', 'lock', 'fade_in', 'fade_out'];

function patchOf(doc: SceneDoc, type: StripType, p: FieldParams, old: StripData): Partial<StripData> {
  const given = Object.keys(fields).filter((k) => p[k as keyof FieldParams] !== undefined);
  const wrong = given.filter((k) => !COMMON.includes(k) && !OWN[type].includes(k));
  if (wrong.length)
    refuse(`A ${type} strip has no ${listed(wrong)}; it has ${listed([...OWN[type], ...COMMON], 20)}`);
  const out: Record<string, unknown> = {};
  for (const k of given) out[k] = p[k as keyof FieldParams];
  if (p.sound !== undefined)
    out.sound = blockOf(
      doc.listSounds(),
      p.sound,
      'Sound',
      'sound.generate makes sounds, sound.import takes files',
    );
  if (p.image !== undefined)
    out.image = ordinaryPicture(
      doc,
      blockOf(doc.listImages(), p.image, 'Image', 'Images are imported or painted first'),
      'Strips of the edit',
    );
  if (p.motion) {
    // what is not given stays as the image stands
    const ends = { scale: p.scale ?? old.scale, shift: p.shift ?? old.shift, ...old.motion, ...p.motion };
    out.motion = { scale: ends.scale, shift: ends.shift };
  }
  if (p.style !== undefined) out.style = { ...old.style, ...styleOf(doc, p.style) };
  if (p.color !== undefined) out.color = rgba(p.color);
  if (p.look !== undefined) out.look = mergeLook(old.look, p.look);
  if (p.envelope) out.envelope = [...p.envelope].sort((a, b) => a[0] - b[0]);
  if (type === 'CLIP') {
    for (const k of CLIP_FIELDS) delete out[k];
    const clip = clipPatch(doc, p, old.clip);
    if (clip) out.clip = clip;
  }
  return out as Partial<StripData>;
}

/** A strip and its place in the film, also when it is muted (null: its shot is not in the film). */
function placed(doc: SceneDoc, film: FilmTimeline, id: string): FilmStrip | null {
  return filmStrips(doc, film, { muted: true }).find((s) => s.strip.id === id) ?? null;
}

function report(doc: SceneDoc, film: FilmTimeline, id: string) {
  const s = doc.getStrip(id)!;
  const at = placed(doc, film, id);
  return {
    strip: id,
    name: s.name,
    type: s.type,
    channel: s.channel,
    shot: s.shot ? (getShots(doc).find((x) => x.id === s.shot)?.name ?? null) : null,
    frame_start: s.frame_start,
    film_frames: at
      ? [round(at.start), Number.isFinite(at.length) ? round(at.start + at.length - 1) : null]
      : null,
    timecode: at ? filmTimecode(at.start, film.fps) : null,
    frames: at && Number.isFinite(at.length) ? round(at.length) : null,
  };
}
const round = (v: number): number => Math.round(v * 100) / 100;

/** Says when a strip lies where nobody sees or hears it. */
function warnPlace(ctx: OperatorContext, film: FilmTimeline, id: string): void {
  const s = placed(ctx.doc, film, id);
  if (!s || !film.length) return;
  if (s.start >= film.length)
    ctx.report(
      'WARNING',
      `Strip ${s.strip.name} begins at film frame ${round(s.start)}; the film ends at ${film.length}`,
    );
  else if (s.start < 0)
    ctx.report('WARNING', `Strip ${s.strip.name} begins ${round(-s.start)} frames before the film`);
  else if (Number.isFinite(s.length) && s.start + s.length > film.length + 1)
    ctx.report(
      'WARNING',
      `Strip ${s.strip.name} goes on for ${round(s.start + s.length - film.length)} frames after the film's end`,
    );
}

function room(doc: SceneDoc, count: number): void {
  const has = doc.listStrips().length;
  if (has + count > MAX_STRIPS)
    refuse(
      `The film would have ${has + count} strips; it holds at most ${MAX_STRIPS}. Remove some with film.strip_remove`,
    );
}

function stripsOf(doc: SceneDoc, ref: string | string[], unlocked = true): StripData[] {
  const all = doc.listStrips();
  return asList(ref).map((r) => {
    const s = all.find((x) => x.id === r) ?? all.find((x) => x.name === r);
    if (!s) return refuse(`Strip '${r}' not found; there are ${listed(all.map((x) => x.name))}`, 'NOT_FOUND');
    if (unlocked && s.lock) refuse(`Strip ${s.name} is locked: film.strip_update {"lock": false} unlocks it`);
    return s;
  });
}

const channelParam = z
  .number()
  .int()
  .min(1)
  .max(MAX_CHANNEL)
  .optional()
  .describe('Track, from 1; pictures are drawn from the lowest up (default: the lowest that is free)');

const stripAdd = defineOperator({
  id: 'film.strip_add',
  label: 'Add Strip',
  description:
    'Lays a strip over the cut: a sound, a title, a subtitle, an image, a moving picture or another shot (CLIP), a flat ' +
    'colour, or a change of the look. With ' +
    'shot it moves with that shot. film.title, film.credits and film.subtitles make finished ones.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    type: z.enum(STRIP_TYPES).describe('What it is'),
    shot: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "The shot it moves with (name or id): frame_start then counts from the shot's first film frame",
      ),
    frame_start: filmFrame(
      'First frame: of the film, or counted from the shot; negative leads into the shot',
    ).default(0),
    frame_length: frames(
      'Film frames it lasts (SOUND: 0 plays it to its end; pictures: default 2 s)',
      0,
      1_000_000,
    ).optional(),
    channel: channelParam,
    ...fields,
    with_sound: z
      .boolean()
      .optional()
      .describe('CLIP: the sound that came with the moving picture is laid at the same place'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    room(doc, p.with_sound ? 2 : 1);
    const film = filmTimeline(doc);
    const shot = p.shot === undefined ? null : shotOf(doc, p.shot).id;
    const base = defaultStrip(p.type, '', '');
    if (p.type === 'CLIP') base.fit = 'COVER';
    const patch = patchOf(doc, p.type, p, base);
    if (p.type === 'SOUND' && !patch.sound) refuse('sound is missing: the sound this strip plays');
    if (p.type === 'IMAGE' && !patch.image) refuse('image is missing: the image this strip shows');
    if (p.type === 'CLIP' && !patch.clip?.movie && !patch.clip?.shot)
      refuse('movie or source_shot is missing: the moving picture this strip shows (film.media lists them)');
    if ((p.type === 'TITLE' || p.type === 'SUBTITLE') && !patch.text?.trim())
      refuse('text is missing: what it says');
    if (p.type === 'ADJUSTMENT' && !patch.look)
      refuse('look is missing: what changes under this strip, field by field');
    const length =
      p.frame_length ??
      (p.type === 'SOUND'
        ? 0
        : patch.clip
          ? clipFrames(doc, { ...base, ...patch }, film.fps)
          : Math.round((patch.text ? Math.max(2, titleReadSeconds(patch.text)) : 2) * film.fps));
    if (p.type !== 'SOUND' && length < 1)
      refuse('frame_length must be at least 1: only a sound can run to its own end');
    const sound = patch.sound ? doc.getSound(patch.sound) : null;
    const name =
      patch.name ??
      sound?.name ??
      clipName(doc, patch.clip) ??
      (patch.text ? titlePlain(patch.text).replace(/\s+/g, ' ').trim().slice(0, 40) : undefined) ??
      p.type.charAt(0) + p.type.slice(1).toLowerCase();
    const init = { ...base, ...patch, name, shot, frame_start: p.frame_start, frame_length: length };
    const from = shot
      ? (film.shots.find((s) => s.shot.id === shot)?.start ?? 0) + p.frame_start
      : p.frame_start;
    const lasts =
      length || (init.loop ? Infinity : (((sound?.duration ?? 0) - init.offset) / init.speed) * film.fps);
    const channel = p.channel ?? freeStripChannel(doc, p.type, { start: from, length: lasts }, film);
    const { id: _id, ...data } = init;
    const id = doc.addStrip({ ...data, channel });
    if (shot && !film.shots.some((s) => s.shot.id === shot))
      ctx.report('WARNING', 'Its shot is not in the film (disabled): the strip shows once it is');
    warnPlace(ctx, film, id);
    if (!p.with_sound) return report(doc, film, id);
    const came = patch.clip?.movie ? doc.getMovie(patch.clip.movie)?.sound : undefined;
    if (!came || !doc.getSound(came)) return refuse(`${name} came without a sound: leave with_sound out`);
    const start = { shot, frame_start: p.frame_start, frame_length: length };
    const { id: _s, ...heard } = defaultStrip('SOUND', '', name);
    const sounds = doc.addStrip({
      ...heard,
      ...start,
      sound: came,
      offset: init.offset,
      speed: init.speed,
      bus: 'EFFECTS',
      channel: freeStripChannel(doc, 'SOUND', { start: from, length: lasts }, film),
    });
    return { ...report(doc, film, id), sound: report(doc, film, sounds) };
  },
});

const CLEAR_STRIP = ['fades', 'envelope', 'style', 'look', 'shift', 'scale', 'offset', 'speaker'] as const;
const stripUpdate = defineOperator({
  id: 'film.strip_update',
  label: 'Change Strip',
  description:
    'Changes fields of one or several strips; only those given change. Where it stands: film.strip_move, or frame_start ' +
    'and frame_length here.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    strip: refs('Name or id of the strip, or a list', MAX_STRIPS),
    frame_start: filmFrame('First frame: of the film, or counted from its shot').optional(),
    frame_length: frames('Film frames it lasts (SOUND: 0 plays it to its end)', 0, 1_000_000).optional(),
    channel: channelParam,
    ...fields,
    clear: z.array(z.enum(CLEAR_STRIP)).max(8).default([]).describe('Fields to set back first'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const list = stripsOf(doc, p.strip, p.lock !== false);
    for (const s of list) {
      const d = defaultStrip(s.type, s.id, s.name);
      const patch: Partial<StripData> = {};
      for (const k of p.clear)
        if (k === 'fades') Object.assign(patch, { fade_in: 0, fade_out: 0 });
        else Object.assign(patch, { [k]: d[k] });
      Object.assign(patch, patchOf(doc, s.type, p, { ...s, ...patch }));
      // one place takes the place of a way from side to side
      if (p.pan !== undefined && s.pan_curve) doc.clearFields('strips', s.id, ['pan_curve']);
      if (p.frame_start !== undefined) patch.frame_start = p.frame_start;
      if (p.channel !== undefined) patch.channel = p.channel;
      if (p.frame_length !== undefined) {
        if (!p.frame_length && s.type !== 'SOUND') refuse(`Strip ${s.name} must last at least one frame`);
        patch.frame_length = p.frame_length;
      }
      doc.updateStrip(s.id, patch);
    }
    const film = filmTimeline(doc);
    for (const s of list) warnPlace(ctx, film, s.id);
    return { strips: list.map((s) => report(doc, film, s.id)) };
  },
});

const stripMove = defineOperator({
  id: 'film.strip_move',
  label: 'Move Strip',
  description:
    'Moves strips in the film: to a film frame, or by some frames; to another channel; onto a shot, with which they ' +
    'move from then on (they stay where they are in the film unless to or by says otherwise). Several keep their distances.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    strip: refs('Name or id of the strip, or a list', MAX_STRIPS),
    to: filmFrame('The film frame the (first) strip is to begin at').optional(),
    by: filmFrame('Film frames later (negative: earlier)').optional(),
    shot: z
      .string()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .describe(
        "The shot to move with, name or id; 'AT' takes the shot it stands on; null: none, it counts from the film's start",
      ),
    channel: channelParam,
    channel_by: z
      .number()
      .int()
      .min(-MAX_CHANNEL)
      .max(MAX_CHANNEL)
      .optional()
      .describe('Instead of channel: tracks up (negative: down); several strips keep their distances'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    if (p.to !== undefined && p.by !== undefined) refuse('Give either to or by');
    if (p.channel !== undefined && p.channel_by !== undefined) refuse('Give either channel or channel_by');
    const up = p.channel_by;
    if (
      p.to === undefined &&
      p.by === undefined &&
      p.shot === undefined &&
      p.channel === undefined &&
      up === undefined
    )
      refuse('Give to, by, shot or channel (or channel_by): where it is to go');
    const film = filmTimeline(doc);
    const list = stripsOf(doc, p.strip);
    const at = list.map((s) => {
      const f = placed(doc, film, s.id);
      if (!f && p.to === undefined)
        refuse(`Strip ${s.name} hangs on a shot that is not in the film: give to, and shot`);
      return f?.start ?? 0;
    });
    const shift = p.to !== undefined ? p.to - Math.min(...at) : (p.by ?? 0);
    const asked = p.shot && p.shot !== 'AT' ? shotOf(doc, p.shot).id : null;
    list.forEach((s, i) => {
      const start = at[i] + shift;
      let shot = p.shot === undefined ? s.shot : asked;
      if (p.shot === 'AT')
        shot =
          (filmShotAt(film, Math.min(film.length - 1, Math.max(0, start))) ?? film.shots[0])?.shot.id ?? null;
      const on = shot ? film.shots.find((x) => x.shot.id === shot) : null;
      if (shot && !on) refuse('That shot is not in the film (disabled): enable it with desk.shot_update');
      doc.updateStrip(s.id, {
        shot,
        frame_start: start - (on?.start ?? 0),
        ...(p.channel === undefined ? {} : { channel: p.channel }),
        ...(up === undefined ? {} : { channel: Math.min(MAX_CHANNEL, Math.max(1, s.channel + up)) }),
      });
    });
    for (const s of list) warnPlace(ctx, film, s.id);
    return { strips: list.map((s) => report(doc, film, s.id)) };
  },
});

const stripSplit = defineOperator({
  id: 'film.strip_split',
  label: 'Split Strip',
  description:
    'Cuts a strip in two at a film frame. Nothing is seen or heard of the cut: a sound goes on where it was, with its ' +
    'level and fades.',
  category: 'Film',
  schema: z.object({
    strip: z.string().min(1).max(200).describe('Name or id of the strip'),
    frame: filmFrame('The film frame the second part begins at'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    room(doc, 1);
    const film = filmTimeline(doc);
    const [s] = stripsOf(doc, p.strip);
    if (s.type === 'TITLE' && s.style.animation === 'ROLL')
      refuse('Rolling credits cannot be split: make them anew with film.credits, its sections in two calls');
    const f = placed(doc, film, s.id);
    if (!f) return refuse(`Strip ${s.name} hangs on a shot that is not in the film`);
    const at = Math.round(p.frame - f.start);
    if (at < 1 || at >= f.length)
      refuse(
        `Frame ${p.frame} is not inside strip ${s.name}: it lasts from ${round(f.start)} to ${Number.isFinite(f.length) ? round(f.start + f.length - 1) : "the film's end"}`,
      );
    const [a, b] = splitStrip(s, at, f.length, {
      fps: film.fps,
      sound_seconds: s.sound ? doc.getSound(s.sound)?.duration : undefined,
    });
    const { id: _id, ...rest } = s;
    doc.updateStrip(s.id, a);
    const second = doc.addStrip({ ...rest, ...b, name: `${s.name} (2)` });
    return { strips: [report(doc, film, s.id), report(doc, film, second)] };
  },
});

const stripRemove = defineOperator({
  id: 'film.strip_remove',
  label: 'Remove Strips',
  description: 'Takes strips out of the edit. The sounds, images and fonts they use stay in the project.',
  category: 'Film',
  schema: z.object({ strip: refs('Name or id of the strip, or a list', MAX_STRIPS) }),
  execute(ctx, p) {
    const list = stripsOf(ctx.doc, p.strip);
    for (const s of list) ctx.doc.removeStrip(s.id);
    return { removed: list.map((s) => s.name), left: ctx.doc.listStrips().length };
  },
});

const titleOp = defineOperator({
  id: 'film.title',
  label: 'Title',
  description:
    'Makes a title: the opening title, a chapter, a name low on the left, a caption with place or time, one big word, a ' +
    'card to read, a single credit, the end. It is sized for the shape of the film and stands long enough to be read.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    preset: z.enum(TITLE_PRESETS).describe('What kind of title'),
    text: z
      .string()
      .max(MAX_TITLE_TEXT)
      .optional()
      .describe("The text; OPENING takes the film's title without one, THE_END says 'The End'"),
    second: z
      .string()
      .max(500)
      .optional()
      .describe("A smaller line under it; OPENING takes 'by' the author without one"),
    shot: z.string().min(1).max(200).optional().describe('The shot it stands on and moves with (name or id)'),
    frame: filmFrame('First frame: counted from the shot with shot, else a film frame').optional(),
    length: frames(
      'Film frames it stands (default: as long as it takes to read, and no longer than its shot)',
      1,
      100_000,
    ).optional(),
    card: z
      .boolean()
      .default(false)
      .describe(
        'Makes empty frames before the shot for it, so that it stands over black (the shot’s gap grows)',
      ),
    style: styleParam.optional(),
    channel: channelParam,
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    room(doc, 1);
    let film = filmTimeline(doc);
    const { fps } = film;
    const settings = doc.getFilm();
    const text = (
      p.text ?? (p.preset === 'OPENING' ? settings.title : p.preset === 'THE_END' ? 'The End' : '')
    ).trim();
    if (!text)
      refuse(
        p.preset === 'OPENING'
          ? 'The film has no title: give text, or set it with film.settings {"title": …}'
          : 'text is missing: what the title says',
      );
    const by =
      p.preset === 'OPENING' && p.text === undefined && settings.author ? `by ${settings.author}` : undefined;
    const second = p.second ?? by;
    const own = styleOf(doc, p.style);
    const titled = (length?: number) =>
      presetTitle(p.preset, text, {
        second: second || undefined,
        style: own,
        face: own.font === undefined ? undefined : titleFace(doc, { font: own.font }),
        frame: filmFrameShape(doc),
        fps,
        length,
      });
    let title = titled(p.length);
    let on = p.shot === undefined ? null : shotOf(doc, p.shot);
    let start: number;
    const end = p.preset === 'THE_END' && !on && p.frame === undefined;
    if (end) {
      const last = film.shots[film.shots.length - 1];
      if (!last) return refuse('The film has no shots yet: The End stands after the last one', 'FAILED');
      on = last.shot;
      start = last.length;
      // credits that stand there already come after it
      const after = doc
        .listStrips()
        .filter((s) => s.type === 'TITLE' && s.shot === last.shot.id && s.frame_start >= last.length);
      for (const s of after) doc.updateStrip(s.id, { frame_start: s.frame_start + title.frame_length });
      const needs =
        Math.max(0, ...after.map((s) => s.frame_start + s.frame_length - last.length)) + title.frame_length;
      if (settings.tail < needs) doc.updateFilm({ tail: needs });
    } else {
      if (!on && (p.preset === 'OPENING' || p.card)) on = film.shots[0]?.shot ?? null;
      if (!on && p.frame === undefined) return refuse('Give shot or frame: where the title is to stand');
      if (p.card) {
        const at = film.shots.find((s) => s.shot.id === on!.id);
        if (!at) return refuse('That shot is not in the film (disabled)');
        doc.updateShotFilm(on!.id, { gap: Math.max(at.gap, title.frame_length) });
        start = -title.frame_length;
      } else {
        start = p.frame ?? Math.round(fps * (p.preset === 'OPENING' ? 0.75 : 0.3));
        // it ends with its shot, where that is long enough to read it: sooner begun if need be
        const shown = on && film.shots.find((s) => s.shot.id === on!.id)?.length;
        if (shown && p.length === undefined && start >= 0 && start + title.frame_length > shown) {
          const reads = Math.ceil(titleReadSeconds(title.text) * fps) + title.fade_in;
          const from = p.frame ?? Math.min(start, Math.max(0, shown - reads));
          if (shown - from >= reads) {
            start = from;
            title = titled(shown - from);
          }
        }
      }
    }
    film = filmTimeline(doc);
    const base = on ? (film.shots.find((s) => s.shot.id === on.id)?.start ?? 0) : 0;
    const channel =
      p.channel ?? freeStripChannel(doc, 'TITLE', { start: base + start, length: title.frame_length }, film);
    const id = doc.addStrip({
      type: 'TITLE',
      name: `${p.preset === 'THE_END' ? 'The End' : p.preset.charAt(0) + p.preset.slice(1).toLowerCase().replace('_', ' ')}: ${titlePlain(text).replace(/\s+/g, ' ').slice(0, 40)}`,
      shot: on?.id ?? null,
      frame_start: start,
      channel,
      ...title,
    });
    warnPlace(ctx, film, id);
    if (film.shots.length && title.frame_length < titleReadSeconds(title.text) * fps * 0.7)
      ctx.report(
        'WARNING',
        `It takes about ${titleReadSeconds(title.text).toFixed(1)} s to read and stands ${(title.frame_length / fps).toFixed(1)} s`,
      );
    return {
      ...report(doc, film, id),
      text: titlePlain(title.text),
      size: title.style.size,
      film_length: film.length,
    };
  },
});

const CREDITS_NAME = 'Credits';
const creditsOp = defineOperator({
  id: 'film.credits',
  label: 'Credits',
  description:
    'Makes the end credits after the last shot, rolling or as cards, and the empty frames they need. auto adds the ' +
    'maker, the characters, and the makers and licences of the sounds, models and fonts in the project.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    sections: z
      .array(
        z.object({
          heading: z.string().max(200).optional().describe("'Animation', 'Voices'"),
          entries: z
            .array(
              z.object({
                role: z
                  .string()
                  .max(200)
                  .optional()
                  .describe('What they did, on the left: a character, a task'),
                names: z.array(z.string().min(1).max(300)).min(1).max(200).describe('Who'),
              }),
            )
            .min(1)
            .max(200),
        }),
      )
      .max(60)
      .default([])
      .describe('Your own credits; they come first'),
    auto: z.boolean().default(true).describe('Add what the film itself knows'),
    style: z
      .enum(['ROLL', 'CARDS'])
      .optional()
      .describe(
        'ROLL moves up through the picture, CARDS stand one after the other (default: by their length)',
      ),
    title: z
      .string()
      .max(200)
      .optional()
      .describe("What stands on top of a roll (default: the film's title; '' = nothing)"),
    title_style: styleParam.optional(),
    length: frames('Film frames they take in all (default: a pace to read)', 24, 100_000).optional(),
    replace: z.boolean().default(true).describe('Take out the credits made before'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const film = filmTimeline(doc);
    const last = film.shots[film.shots.length - 1];
    if (!last) return refuse('The film has no shots yet: credits stand after the last one', 'FAILED');
    const settings = doc.getFilm();
    // in the order they come in
    const script = filmBreakdown(doc).cast.map((r) => r.name);
    const cast = settings.cast.map((r) => r.name);
    const sections: CreditSection[] = [
      ...p.sections,
      ...(p.auto ? autoCredits(doc, { characters: cast.length ? cast : script }) : []),
    ];
    if (!sections.length)
      refuse('There is nothing to credit: give sections, or set the author with film.settings');
    const lines = sections.reduce(
      (n, s) => n + (s.heading ? 1 : 0) + s.entries.reduce((k, e) => k + e.names.length, 0),
      0,
    );
    const old = doc.listStrips().filter((s) => s.type === 'TITLE' && s.name.startsWith(CREDITS_NAME));
    if (p.replace) for (const s of old) doc.removeStrip(s.id);
    const style = p.style ?? (lines > 12 ? 'ROLL' : 'CARDS');
    const own = styleOf(doc, p.title_style);
    const render = doc.getRender();
    const strips = creditStrips(sections, {
      title: p.title ?? settings.title,
      style,
      title_style: own,
      face: own.font === undefined ? undefined : titleFace(doc, { font: own.font }),
      lines: Math.round((render.resolution_y * render.resolution_percentage) / 100),
      frame: filmFrameShape(doc),
      fps: film.fps,
      length: p.length,
    });
    room(doc, strips.length);
    // after The End, and whatever else stands in the tail
    let at = last.length;
    for (const s of doc.listStrips())
      if (s.type === 'TITLE' && s.shot === last.shot.id && s.frame_start >= last.length)
        at = Math.max(at, s.frame_start + s.frame_length);
    const first = at;
    const ids: string[] = [];
    strips.forEach((s, i) => {
      const channel = freeStripChannel(
        doc,
        'TITLE',
        { start: last.start + at, length: s.frame_length },
        film,
      );
      ids.push(
        doc.addStrip({
          type: 'TITLE',
          name: strips.length > 1 ? `${CREDITS_NAME} ${i + 1}` : CREDITS_NAME,
          shot: last.shot.id,
          frame_start: at,
          channel,
          ...s,
        }),
      );
      at += s.frame_length;
    });
    // the credits own the tail: it is as long as what stands in it
    const tail = at - last.length;
    if (settings.tail < tail || (p.replace && old.length)) doc.updateFilm({ tail });
    const now = filmTimeline(doc);
    return {
      style,
      strips: ids.map((id) => report(doc, now, id)),
      frames: at - first,
      seconds: round((at - first) / film.fps),
      tail: doc.getFilm().tail,
      film_length: now.length,
      text: strips.map((s) => titlePlain(s.text)).join('\n\n'),
    };
  },
});

const subtitlesOp = defineOperator({
  id: 'film.subtitles',
  label: 'Subtitles',
  description:
    'Makes the subtitles: from the script (each line where its shot says it is heard), from the spoken sounds of the ' +
    'edit, or from your own cues. Broken where the sentence breaks, two lines of 42 letters at most, long enough to read.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    from: z
      .enum(['SCRIPT', 'SOUNDS', 'CUES'])
      .default('SCRIPT')
      .describe(
        'SCRIPT: the lines of the script; SOUNDS: what the dialogue strips say, by their words; CUES: your own',
      ),
    scene: sceneNumberParam.optional().describe('Only the lines of this scene of the script'),
    cues: z
      .array(
        z.object({
          from: z.number().min(0).max(100_000).describe("Seconds from the film's start"),
          to: z.number().min(0).max(100_000).describe('Seconds at which it goes'),
          text: z.string().min(1).max(1000).describe('What is said'),
          speaker: z.string().max(200).optional().describe('Who says it'),
        }),
      )
      .max(2000)
      .optional()
      .describe('CUES: what is said when'),
    replace: z
      .boolean()
      .default(true)
      .describe('Take out the subtitles there are (of the scene, with scene)'),
    names: z.boolean().default(false).describe("Begin with the speaker's name where the speaker is not seen"),
    max_chars: z
      .number()
      .int()
      .min(16)
      .max(80)
      .default(SUBTITLE_RULES.max_chars)
      .describe('Letters in a line'),
    max_lines: z.number().int().min(1).max(3).default(SUBTITLE_RULES.max_lines).describe('Lines at once'),
    cps: z
      .number()
      .min(8)
      .max(30)
      .default(SUBTITLE_RULES.cps)
      .describe('Letters a second to read them at where there is room'),
    style: styleParam.optional(),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const film = filmTimeline(doc);
    if (!film.shots.length) refuse('The film has no shots yet: subtitles lie over them', 'FAILED');
    const { fps } = film;
    const sceneShots = new Set(
      film.shots.filter((s) => p.scene === undefined || s.film.scene === p.scene).map((s) => s.shot.id),
    );
    if (!sceneShots.size)
      refuse(`No shot belongs to scene ${p.scene}: film.shots_from_script makes them`, 'NOT_FOUND');
    const lines: SpokenLine[] = [];
    let guessed = 0;
    if (p.from === 'CUES') {
      if (!p.cues?.length) refuse('cues are missing: [{from, to, text}] in seconds');
      for (const c of p.cues!) {
        if (c.to <= c.from) refuse(`The cue ${JSON.stringify(c.text.slice(0, 40))} ends before it begins`);
        lines.push({
          start: c.from * fps,
          length: (c.to - c.from) * fps,
          speaker: c.speaker ?? '',
          text: c.text,
        });
      }
    } else if (p.from === 'SOUNDS') {
      for (const s of filmStrips(doc, film)) {
        const sound = s.strip.type === 'SOUND' && s.strip.sound ? doc.getSound(s.strip.sound) : null;
        if (!sound?.speech?.text.trim()) continue;
        const on = filmShotAt(film, Math.max(0, s.start));
        if (p.scene !== undefined && !(on && sceneShots.has(on.shot.id))) continue;
        const toFrames = (t: number) => ((t - s.strip.offset) / s.strip.speed) * fps;
        lines.push({
          start: s.start,
          length: s.length,
          speaker: sound.speech.speaker,
          text: sound.speech.text,
          words: sound.speech.words.map((w) => ({
            text: w.text,
            start: toFrames(w.start),
            end: toFrames(w.end),
          })),
        });
      }
      if (!lines.length)
        refuse(
          'No sound of the edit says anything: give it lines with spoken sounds, or take from: "SCRIPT"',
          'FAILED',
        );
    } else {
      const { scenes } = filmBreakdown(doc);
      const places = scriptLinePlaces(doc, film, scenes).filter(
        (l) => p.scene === undefined || l.scene === p.scene,
      );
      const unheard = unheardLines(places, scenes, film, (n) => p.scene === undefined || n === p.scene);
      if (!places.length)
        refuse(
          unheard ??
            'No line of the script is heard in the film: write one with film.script_set and give its scenes shots',
          'FAILED',
        );
      guessed = places.filter((l) => !l.planned).length;
      if (unheard) ctx.report('WARNING', unheard);
      for (const l of places)
        lines.push({
          start: l.start,
          length: l.length,
          speaker: l.speaker,
          text: p.names && l.off && l.speaker ? `${l.speaker}: ${l.text}` : l.text,
        });
    }
    const shape = filmFrameShape(doc);
    const base = defaultStrip('SUBTITLE', '', '').style;
    // inside the bars of a wide picture
    const style: TitleStyle = {
      ...base,
      x: (shape.x0 + shape.x1) / 2,
      y: 0.94,
      size: 0.05,
      outline: 0.055,
      shadow: 0.09,
      ...styleOf(doc, p.style),
    };
    let max_chars = p.max_chars;
    let cues = makeSubtitles(lines, fps, { max_chars, max_lines: p.max_lines, cps: p.cps });
    // an upright picture has room for fewer letters in a line
    const face = titleFace(doc, style);
    while (max_chars > 12 && cues.some((c) => layoutTitle(c.text, style, shape, face).wrapped)) {
      max_chars = Math.max(12, Math.floor(max_chars * 0.92));
      cues = makeSubtitles(lines, fps, { max_chars, max_lines: p.max_lines, cps: p.cps });
    }
    // the last line always stands on the same height above the picture's lower edge
    const floor = shape.y0 + 0.945 * (shape.y1 - shape.y0);
    const styleFor = (text: string): TitleStyle => {
      if (p.style?.y !== undefined) return style;
      const box = layoutTitle(text, style, shape, face).box;
      const high = box ? box.y1 - box.y0 : 0;
      return high < 0.9 ? { ...style, y: Math.round(((floor - high) / (1 - high)) * 1e4) / 1e4 } : style;
    };
    if (p.replace)
      for (const s of doc.listStrips())
        if (s.type === 'SUBTITLE' && (p.scene === undefined || (s.shot && sceneShots.has(s.shot))))
          doc.removeStrip(s.id);
    room(doc, cues.length);
    const strips = filmStrips(doc, film, { muted: true });
    const total = { start: Math.min(...cues.map((c) => c.start)), length: 0 };
    total.length = Math.max(...cues.map((c) => c.start + c.length)) - total.start;
    const channel = freeStripChannel(doc, 'SUBTITLE', total, film, strips);
    const made = cues.map((c) => {
      const on = filmShotAt(film, Math.min(film.length - 1, Math.max(0, c.start)));
      const id = doc.addStrip({
        type: 'SUBTITLE',
        name: c.text.replace(/\s+/g, ' ').slice(0, 60),
        shot: on?.shot.id ?? null,
        frame_start: c.start - (on?.start ?? 0),
        frame_length: c.length,
        channel,
        text: c.text,
        speaker: c.speaker,
        style: styleFor(c.text),
      });
      return {
        strip: id,
        from: c.start,
        frames: c.length,
        timecode: filmTimecode(c.start, fps),
        speaker: c.speaker,
        text: c.text,
      };
    });
    if (guessed)
      ctx.report(
        'WARNING',
        `${guessed} lines are laid out by the script's own timing: their shots do not say which lines are heard in them ` +
          '(film.shot {"lines": …})',
      );
    if (!doc.getFilm().burn_subtitles)
      ctx.report('INFO', 'burn_subtitles is off: they are written as files, not drawn into the picture');
    return { subtitles: made.length, channel, cues: made };
  },
});

const markerSet = defineOperator({
  id: 'film.marker_set',
  label: 'Marker',
  description:
    'Names a frame of the film (a beat of the music, a turn of the story) or of the scene’s timeline; with marker it changes one.',
  category: 'Film',
  schema: z.object({
    marker: z.string().min(1).max(200).optional().describe('Name or id of the marker to change'),
    name: z.string().min(1).max(200).optional().describe('What it is called'),
    frame: z.number().int().min(-1_048_574).max(10_000_000).optional().describe('The frame it stands at'),
    space: z
      .enum(['FILM', 'SCENE'])
      .optional()
      .describe('Which frames it counts: of the film (default), or of the scene'),
    color: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .optional()
      .describe("'#rrggbb'"),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const all = doc.listMarkers();
    let id =
      p.marker === undefined ? null : blockOf(all, p.marker, 'Marker', 'Without marker a new one is made');
    const patch = {
      ...(p.name === undefined ? {} : { name: p.name }),
      ...(p.frame === undefined ? {} : { frame: p.frame }),
      ...(p.space === undefined ? {} : { space: p.space }),
      ...(p.color === undefined ? {} : { color: p.color }),
    };
    if (id) doc.updateMarker(id, patch);
    else {
      if (p.name === undefined || p.frame === undefined) refuse('A new marker needs name and frame');
      if (all.length >= MAX_MARKERS) refuse(`A project has at most ${MAX_MARKERS} markers`);
      id = doc.addMarker({ space: 'FILM', ...patch });
    }
    const film = filmTimeline(doc);
    const m = doc.getMarker(id)!;
    const at = markerFilmFrame(film, m);
    return {
      marker: id,
      name: m.name,
      space: m.space,
      frame: m.frame,
      film_frame: at,
      timecode: at === null ? null : filmTimecode(at, film.fps),
      shot: at === null ? null : (filmShotAt(film, at)?.shot.name ?? null),
    };
  },
});

const markerRemove = defineOperator({
  id: 'film.marker_remove',
  label: 'Remove Markers',
  description: 'Takes markers away.',
  category: 'Film',
  schema: z.object({ marker: refs('Name or id of the marker, or a list', MAX_MARKERS) }),
  execute(ctx, p) {
    const { doc } = ctx;
    const all = doc.listMarkers();
    const ids = asList(p.marker).map((r) => blockOf(all, r, 'Marker', ''));
    for (const id of ids) doc.removeMarker(id);
    return { removed: ids.length, left: all.length - ids.length };
  },
});

export function registerEditOperators(reg: OperatorRegistry): void {
  reg.register(stripAdd);
  reg.register(stripUpdate);
  reg.register(stripMove);
  reg.register(stripSplit);
  reg.register(stripRemove);
  reg.register(titleOp);
  reg.register(creditsOp);
  reg.register(subtitlesOp);
  reg.register(markerSet);
  reg.register(markerRemove);
}
