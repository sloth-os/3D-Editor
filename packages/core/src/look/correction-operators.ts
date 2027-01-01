import { z } from 'zod';
import { isActor } from '../desk/characters';
import { getShots } from '../desk/shots';
import {
  CORRECTION_SHAPES,
  CORRECTION_TIES,
  type CorrectionAdjust,
  type CorrectionColour,
  type CorrectionKey,
  type CorrectionPlace,
  type CorrectionShape,
  type LookSettings,
  type ShotData,
  type StripData,
} from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { createExportRenderDocument } from '../export/document';
import {
  followedPlace,
  keyBeside,
  keyInPicture,
  objectNames,
  placeCorrections,
} from '../film/correction-place';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import {
  ADJUST_FIELDS,
  cleanCorrection,
  correctionMask,
  MAX_CORRECTIONS,
  MAX_OUTLINE_POINTS,
  MAX_SHAPE_KEYS,
  shapeAt,
  type AdjustField,
} from './corrections';
import { finishFilm } from './finish';
import { lookLut } from './lut';
import { correctionView, displayOptions, finalLook, renderShotLight, shutterOf } from './picture';
import { adjustWords, correctionPlaceWords, nameOf } from './correction-words';
import { fail, idParam, listed, placeOf, type LookPlace } from './places';
import { filmOfLight } from './shot-light';

/*
 * Operators of the corrections with a place (corrections.ts):
 *
 *   look.correction_set      makes or changes one: who or where, and what becomes of the light there
 *   look.correction_remove   takes one or all of them away
 */

const CORRECTED = ['film', 'scene', 'shot', 'strip'] as const;

const ref = z.string().min(1).max(200);
const targetParam = z
  .enum(CORRECTED)
  .default('shot')
  .describe(
    "Whose look it belongs to: 'shot' (the usual one), 'scene' (all shots of a script scene), 'film', or 'strip' (an " +
      'ADJUSTMENT strip over the edit: areas and colours only). Those of film, scene and shot add up; one with the same name ' +
      'takes the place of the one above it',
  );
const correctionId = idParam.describe(
  "Id or name of the shot (target 'shot') or of the strip, number of the script scene (target 'scene')",
);

const share = z.number().min(0).max(1);
const pair = z.tuple([share, share]);

const shapeParam = z
  .strictObject({
    kind: z
      .enum(CORRECTION_SHAPES)
      .optional()
      .describe('ELLIPSE (default), RECTANGLE, or OUTLINE with points'),
    follow: ref
      .nullable()
      .optional()
      .describe(
        'Somebody or something it goes with through the shot, growing and shrinking with the distance: a figure is ' +
          'followed by the face. Without place and size it lies just around the face or the thing. Null: it stays where it is',
      ),
    x: z
      .number()
      .min(-2)
      .max(3)
      .optional()
      .describe('Its middle from the left, as a share of the picture (default 0.5)'),
    y: z.number().min(-2).max(3).optional().describe('Its middle from the top, as a share (default 0.5)'),
    width: z
      .number()
      .min(0.005)
      .max(6)
      .optional()
      .describe('Its width as a share of the picture’s (default 0.5)'),
    height: z
      .number()
      .min(0.005)
      .max(6)
      .optional()
      .describe('Its height as a share of the picture’s (default 0.5)'),
    angle: z.number().min(-360).max(360).optional().describe('Turned clockwise, in degrees'),
    soft: share
      .optional()
      .describe('How much of its size the edge is spread over: 0 hard, 0.5 (default), 1 from the middle on'),
    points: z
      .array(z.tuple([z.number().min(-2).max(3), z.number().min(-2).max(3)]))
      .min(3)
      .max(MAX_OUTLINE_POINTS)
      .optional()
      .describe(
        'Corners of an OUTLINE, in order, as shares of the picture from the left and the top; they say place and size',
      ),
  })
  .describe('A soft area of the picture, as it lies at `frame`');

const depthParam = z
  .strictObject({
    from: z.number().min(0).max(1e6).nullable().optional().describe('Nearest metres before the camera'),
    to: z
      .number()
      .min(0)
      .max(1e6)
      .nullable()
      .optional()
      .describe('Farthest metres (left out: to the horizon and the sky)'),
    soft: z
      .number()
      .min(0)
      .max(1e6)
      .optional()
      .describe('Metres its edges are spread over (default: a quarter of the nearer one)'),
  })
  .describe('What is so far away');

const colourParam = z
  .strictObject({
    hue: z
      .number()
      .min(0)
      .max(360)
      .nullable()
      .optional()
      .describe('Degrees: 0 red, 30 orange and skin, 60 yellow, 120 green, 240 blue'),
    hue_range: z.number().min(1).max(180).optional().describe('Degrees to both sides of it (default 30)'),
    saturation: pair.nullable().optional().describe('From and to, 0 grey to 1 full'),
    brightness: pair
      .nullable()
      .optional()
      .describe('From and to, 0 black to 1 white, as the picture shows it'),
    soft: share.optional().describe('How wide the edges of the ranges are (default 0.1)'),
  })
  .describe('What has such colours before the look is laid over it');

const adjustParam = (f: AdjustField) => {
  const n = z.number().min(f.min).max(f.max);
  const says = `${f.description} Range ${f.min} to ${f.max}.`;
  return f.kind === 'NUMBER'
    ? n.optional().describe(says)
    : z
        .union([z.tuple([n, n, n]), n])
        .optional()
        .describe(`${says} One number sets all three.`);
};
const adjustParams: Record<string, z.ZodType<unknown>> = Object.fromEntries(
  ADJUST_FIELDS.map((f) => [f.key, adjustParam(f)]),
);

const round = (v: number, by = 1000) => Math.round(v * by) / by;

/** Where corrections are kept: also in the look of an adjustment strip. */
interface CorrectedPlace {
  target: (typeof CORRECTED)[number];
  /** Of the shot, scene or strip ('' for the film). */
  id: string;
  name: string;
  /** The shot a correction's numbers are meant in: the one whose look it is, or the one at the frame that is given. */
  shot: ShotData | null;
  own: LookPlace['own'];
  write(look: Partial<LookSettings> | null): void;
}

function stripOf(doc: SceneDoc, id: string | undefined): StripData {
  const strips = doc.listStrips().filter((s) => s.type === 'ADJUSTMENT');
  const names = strips.map((s) => s.name);
  if (id === undefined)
    return fail(
      `id is missing: the id or name of the adjustment strip (${listed(names) || 'there is none yet'})`,
    );
  const strip = strips.find((s) => s.id === id) ?? strips.find((s) => s.name === id);
  return (
    strip ??
    fail(
      `There is no adjustment strip '${id}'${names.length ? `; there are ${listed(names)}` : ': film.strip_add {type: "ADJUSTMENT"} makes one'}`,
      'NOT_FOUND',
    )
  );
}

function correctedPlace(
  doc: SceneDoc,
  target: CorrectedPlace['target'],
  id: string | undefined,
  frame?: number,
): CorrectedPlace {
  if (target === 'strip') {
    const strip = stripOf(doc, id);
    return {
      target,
      id: strip.id,
      name: `strip ${strip.name}`,
      shot: null,
      own: strip.look ?? null,
      write: (look) => doc.updateStrip(strip.id, { look: look ?? {} }),
    };
  }
  const place = placeOf(doc, target, id);
  const shown = (s: ShotData) =>
    target === 'shot'
      ? s.id === place.id
      : frame !== undefined &&
        frame >= s.frame_start &&
        frame <= s.frame_end &&
        (target === 'film' || doc.getShotFilm(s.id).scene === place.id);
  return {
    target,
    id: place.id,
    name: place.name,
    shot: getShots(doc).find(shown) ?? null,
    own: place.own,
    write: (look) => place.write(look),
  };
}

/** An object, a collection or a role of the film by its id or name. */
function meant(doc: SceneDoc, name: string): { id: string; name: string } {
  const o = doc.resolveObject(name);
  if (o) return { id: o.id, name: o.name };
  const collections = doc.listCollections();
  const c = collections.find((x) => x.id === name) ?? collections.find((x) => x.name === name);
  if (c) return { id: c.id, name: c.name };
  const same = (x: string) => x.toLowerCase() === name.toLowerCase();
  const role = doc.getFilm().cast.find((r) => same(r.name));
  const actor = role?.actor ? doc.getObject(role.actor) : null;
  if (actor) return { id: actor.id, name: actor.name };
  const near = doc
    .listObjects()
    .filter((x) => x.name.toLowerCase().includes(name.toLowerCase()) || same(x.name))
    .map((x) => x.name);
  return fail(
    `There is no object, collection or role '${name}'${near.length ? `; near it are ${listed(near, 6)}` : ''}`,
    'NOT_FOUND',
  );
}

type ShapeInput = z.infer<typeof shapeParam>;

/** The picture's width over its height. */
function aspectOf(doc: SceneDoc): number {
  const { resolution_x, resolution_y } = doc.getRender();
  return resolution_x > 0 && resolution_y > 0 ? resolution_x / resolution_y : 16 / 9;
}

/** The shape a caller means, with what is left open from the one that is there. */
function shapeFrom(
  doc: SceneDoc,
  p: ShapeInput,
  old: CorrectionShape | undefined,
  place: CorrectedPlace,
  frame: number,
  keyed: boolean,
): CorrectionShape {
  const aspect = aspectOf(doc);
  const { shot } = place;
  const kind = p.kind ?? (p.points ? 'OUTLINE' : (old?.kind ?? 'ELLIPSE'));
  const follow =
    p.follow === undefined ? old?.follow : p.follow === null ? undefined : meant(doc, p.follow).id;
  if (follow && place.target === 'strip')
    fail(
      'An adjustment strip lies over the cut and follows nothing: put the correction into the look of the shot',
    );
  if (follow && !doc.getObject(follow))
    fail('A shape follows an object: a collection has no place of its own');
  const seen = (id: string) => {
    const at = shot && followedPlace(doc, id, shot, frame, aspect);
    if (shot && !at)
      fail(
        `${nameOf(doc, id) ?? 'It'} is not before the camera of ${shot.name} at frame ${frame}: give another frame`,
        'FAILED',
      );
    return at;
  };
  const numbers = [p.x, p.y, p.width, p.height].some((v) => v !== undefined) || !!p.points;
  const was = old && shapeAt(old, frame);
  // the shape as it lies in the picture, or beside what it follows
  let key: CorrectionKey;
  if (follow) {
    const at = seen(follow);
    const size = isActor(doc, follow) && !at ? { width: 0.3, height: 0.34 } : at;
    if (numbers && !at)
      fail(
        "Place and size are shares of a shot's picture: give target 'shot' with them, or a frame of a shot",
      );
    const fitted: CorrectionKey = {
      frame,
      x: 0,
      y: 0,
      // (with its soft edge outside of what it holds)
      width: round((size?.width ?? 0.3) * 1.25),
      height: round((size?.height ?? 0.34) * 1.25),
      angle: 0,
    };
    let base = fitted;
    if (was)
      if (old!.follow === follow) base = was;
      else if (!old!.follow && at) base = keyBeside(was, at, aspect);
    if (numbers) {
      const shown = keyInPicture(base, at!, aspect);
      key = keyBeside(placed(shown), at!, aspect);
    } else key = { ...base, angle: p.angle ?? base.angle };
  } else {
    let base: CorrectionKey = { frame, x: 0.5, y: 0.5, width: 0.5, height: 0.5, angle: 0 };
    if (was && !old!.follow) base = was;
    else if (was && old!.follow) {
      const at = seen(old!.follow);
      if (at) base = keyInPicture(was, at, aspect);
    }
    key = placed(base);
  }
  key = { ...key, frame };
  let points = old?.points;
  if (p.points) {
    // (the corners in the frame of the whole outline)
    const [xs, ys] = [0, 1].map((c) => p.points!.map((q) => q[c]));
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const half = (v: number, a: number, b: number) => (b > a ? round(((v - a) / (b - a)) * 2 - 1, 1e5) : 0);
    points = p.points.map(([x, y]) => [half(x, x0, x1), half(y, y0, y1)]);
  }
  if (kind === 'OUTLINE' && !points) fail('An OUTLINE needs its points');
  const others = keyed && old && old.follow === follow ? old.keys.filter((k) => k.frame !== frame) : [];
  if (others.length >= MAX_SHAPE_KEYS) fail(`A shape has ${MAX_SHAPE_KEYS} keys at most`);
  const tidy = (k: CorrectionKey): CorrectionKey => ({
    frame: k.frame,
    x: round(k.x, 1e5),
    y: round(k.y, 1e5),
    width: round(k.width, 1e5),
    height: round(k.height, 1e5),
    angle: round(k.angle, 100),
  });
  return {
    kind,
    ...(kind === 'OUTLINE' && { points }),
    soft: p.soft ?? old?.soft ?? 0.5,
    ...(follow && { follow }),
    keys: [...others, tidy(key)].sort((a, b) => a.frame - b.frame),
  };

  function placed(k: CorrectionKey): CorrectionKey {
    if (p.points) {
      const [xs, ys] = [0, 1].map((c) => p.points!.map((q) => q[c]));
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      return {
        ...k,
        x: (x0 + x1) / 2,
        y: (y0 + y1) / 2,
        width: Math.max(0.002, x1 - x0),
        height: Math.max(0.002, y1 - y0),
        angle: 0,
      };
    }
    return {
      ...k,
      x: p.x ?? k.x,
      y: p.y ?? k.y,
      width: p.width ?? k.width,
      height: p.height ?? k.height,
      angle: p.angle ?? k.angle,
    };
  }
}

// ---------------------------------------------------------------------------- measured

/** Width of the small picture a correction is measured on. */
const MEASURED_WIDTH = 240;

/** How much of a shot's picture a correction takes, and how bright it is there with and without it. */
function measureCorrection(doc: SceneDoc, shot: ShotData, name: string, frame: number) {
  const entry = createExportRenderDocument(doc);
  const width = MEASURED_WIDTH;
  const height = Math.max(16, Math.min(640, Math.round(width / aspectOf(doc))));
  const opts = { width, height, quality: 'draft', plain: true } as const;
  const light = renderShotLight(entry, shot, frame, { ...opts, keep: true });
  const look = finalLook(doc, shot.id);
  const show = displayOptions(doc);
  const at = shutterOf(doc, frame, opts).frame;
  const list = placeCorrections(doc, look, shot, at, width / height);
  const mine = list.find((c) => c.name === name);
  if (!mine) return null;
  const n = width * height;
  const seen = correctionView(doc, look);
  const mask = correctionMask(mine, filmOfLight(light, new Float32Array(n * 4)), light, seen);
  const bright = (corrections: typeof list): number => {
    const data = finishFilm(filmOfLight(light, new Float32Array(n * 4)), width, height, look, {
      ...show,
      lut: lookLut(doc, look),
      plain: true,
      corrected: { light, list: corrections },
    });
    let sum = 0;
    let all = 0;
    for (let i = 0; i < n; i++) {
      sum += mask[i] * (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]);
      all += mask[i];
    }
    return all > 0 ? round(sum / all / 2.55, 10) : 0;
  };
  const covers = mask.reduce((a, v) => a + v, 0) / n;
  return {
    frame,
    covers_pct: round(covers * 100, 10),
    brightness_pct: { without: bright(list.filter((c) => c !== mine)), with: bright(list) },
  };
}

// ---------------------------------------------------------------------------- the operators

const setCorrection = defineOperator({
  id: 'look.correction_set',
  label: 'Correct a Part of the Picture',
  description:
    'Changes the light in one part of a shot’s picture, without lamps and without drawing it again: the face brighter, the ' +
    'wall behind it darker and cooler, the sky alone. The part is who or what is there, a range of depth, a soft area that ' +
    'can go with a face, a range of colour, or several of these at once (each narrows it; `not` turns one round). Makes the ' +
    'correction of this name, or changes what is given of it. Answers how much of the picture it takes and how bright it is there.',
  category: 'Look',
  schema: z.object({
    target: targetParam,
    id: correctionId,
    name: z
      .string()
      .min(1)
      .max(80)
      .describe('Its name, such as "Face" or "Wall": the same name again changes it'),
    who: z
      .union([ref, z.array(ref).max(100)])
      .nullable()
      .optional()
      .describe(
        'People, things, sets or collections by name, with all that hangs from them, with the soft edges of the picture ("Mira", "Mira.Head"); null: not tied to anybody',
      ),
    depth: depthParam.nullable().optional(),
    shape: shapeParam.nullable().optional(),
    colour: colourParam.nullable().optional(),
    not: z
      .array(z.enum(CORRECTION_TIES))
      .max(CORRECTION_TIES.length)
      .optional()
      .describe(
        "Which of them count the other way round: who 'Mira' with not ['who'] is everything but Mira",
      ),
    ...adjustParams,
    amount: share.optional().describe('How much of it (default 1); 0 switches it off and keeps it'),
    frame: z
      .number()
      .int()
      .optional()
      .describe(
        'Scene frame the shape is meant at, and that is measured (default: the middle of the shot; for the film or a scene a frame of one of its shots)',
      ),
    key: z
      .boolean()
      .default(false)
      .describe(
        'Sets the shape at `frame` only: between its keys it moves. Else it holds for the whole shot',
      ),
    from: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe('First scene frame it holds for (null: from the start)'),
    to: z.number().int().nullable().optional().describe('Last scene frame it holds for (null: to the end)'),
    fade: z
      .number()
      .min(0)
      .max(1000)
      .optional()
      .describe('Frames over which it comes and goes at from and to'),
    measure: z
      .boolean()
      .default(true)
      .describe(
        'Draws a small picture of the shot to tell how much of it is taken and how bright it is there',
      ),
  }),
  redoable: true,
  execute(ctx, p) {
    const { doc } = ctx;
    const place = correctedPlace(doc, p.target, p.id, p.frame);
    const list = [...(place.own?.corrections ?? [])];
    const i = list.findIndex((c) => c.name === p.name);
    // (a shot can change what its scene or the film says: it starts from that)
    const above = i < 0 && place.target === 'shot' ? finalLook(doc, place.id).corrections : undefined;
    const old = i >= 0 ? list[i] : above?.find((c) => c.name === p.name);
    const { shot } = place;
    const frame = p.frame ?? (shot ? Math.round((shot.frame_start + shot.frame_end) / 2) : 0);
    if (shot && (frame < shot.frame_start || frame > shot.frame_end))
      fail(`${shot.name} runs from frame ${shot.frame_start} to ${shot.frame_end}: ${frame} is not in it`);
    if (place.target === 'strip' && (p.who || p.depth))
      fail(
        'An adjustment strip lies over the finished cut, where nothing is known of people and distances: put the ' +
          "correction into the look of the shot (target 'shot')",
      );
    const where: CorrectionPlace = { ...old?.where };
    if (p.who !== undefined) {
      const ids = (p.who === null ? [] : Array.isArray(p.who) ? p.who : [p.who]).map((x) => meant(doc, x).id);
      if (ids.length) where.who = [...new Set(ids)];
      else delete where.who;
    }
    if (p.depth === null) delete where.depth;
    else if (p.depth) {
      const was = where.depth;
      const from = p.depth.from === undefined ? was?.from : (p.depth.from ?? undefined);
      const to = p.depth.to === undefined ? was?.to : (p.depth.to ?? undefined);
      if (from === undefined && to === undefined) fail('depth needs from, to or both, in metres');
      if (from !== undefined && to !== undefined && from >= to)
        fail(`depth: from (${from}) has to be less than to (${to})`);
      where.depth = {
        ...(from !== undefined && { from }),
        ...(to !== undefined && { to }),
        soft: p.depth.soft ?? was?.soft ?? round(Math.min(from ?? Infinity, to ?? Infinity) / 4),
      };
    }
    if (p.shape === null) delete where.shape;
    else if (p.shape) where.shape = shapeFrom(doc, p.shape, where.shape, place, frame, p.key);
    else if (p.key) fail('key keeps a place of the shape at this frame: give shape with it');
    if (p.colour === null) delete where.colour;
    else if (p.colour) {
      const c: Record<string, unknown> = { soft: 0.1, ...where.colour };
      for (const [k, v] of Object.entries(p.colour))
        if (v === null) delete c[k];
        else if (v !== undefined) c[k] = v;
      if (c.hue === undefined && !c.saturation && !c.brightness)
        fail('colour needs a hue, a range of saturation or a range of brightness');
      where.colour = c as unknown as CorrectionColour;
    }
    if (p.not) where.not = p.not;
    const lost = where.not?.filter((t) => !where[t]) ?? [];
    if (p.not && lost.length) fail(`not: it is tied to no ${lost.join(', ')}`);
    const values = p as unknown as Record<string, unknown>;
    const adjust: Record<string, unknown> = { ...old?.adjust };
    for (const f of ADJUST_FIELDS) {
      const v = values[f.key];
      if (v !== undefined) adjust[f.key] = f.kind === 'CHANNELS' && typeof v === 'number' ? [v, v, v] : v;
    }
    const time = (given: number | null | undefined, was: number | undefined) =>
      given === undefined ? was : (given ?? undefined);
    const next = cleanCorrection({
      name: p.name,
      where,
      adjust: adjust as CorrectionAdjust,
      amount: p.amount ?? old?.amount ?? 1,
      from: time(p.from, old?.from),
      to: time(p.to, old?.to),
      fade: p.fade ?? old?.fade,
    })!;
    if (next.from !== undefined && next.to !== undefined && next.from > next.to)
      fail(`from (${next.from}) lies after to (${next.to})`);
    if (i < 0 && list.length >= MAX_CORRECTIONS)
      fail(
        `${place.name} has ${MAX_CORRECTIONS} corrections already: change or remove one of them`,
        'FAILED',
      );
    if (i >= 0) list[i] = next;
    else list.push(next);
    place.write({ ...place.own, corrections: list });
    // (a caller that does not want it measured, as a panel does, sees it)
    if (p.measure && !Object.keys(next.adjust).length)
      ctx.report(
        'WARNING',
        `${p.name} changes nothing yet: give exposure, temperature, saturation or another value`,
      );
    if (next.where.who && !objectNames(doc, next.where.who).length)
      ctx.report('WARNING', `${p.name} is tied to nothing that is drawn`);
    const words = correctionPlaceWords(doc, next.where);
    const does = adjustWords(next.adjust) || 'nothing yet';
    const measured = p.measure && shot ? measureCorrection(doc, shot, p.name, frame) : null;
    if (measured && measured.covers_pct < 0.05)
      ctx.report(
        'WARNING',
        `${p.name} is nowhere in the picture at frame ${frame}: look at who, depth and colour, or give another frame`,
      );
    ctx.report('INFO', `${place.name}: ${p.name}, ${words}: ${does}`);
    const shown =
      shot && next.where.shape
        ? placeCorrections(doc, { corrections: [next] }, shot, frame, aspectOf(doc))[0].shape
        : null;
    return {
      target: place.target,
      id: place.id || null,
      name: p.name,
      made: !old,
      where: words,
      does,
      amount: next.amount,
      ...(shown && {
        shape_at_frame: {
          frame,
          x: round(shown.x),
          y: round(shown.y),
          width: round(shown.width / aspectOf(doc)),
          height: round(shown.height),
          angle: shown.angle,
          keys: next.where.shape!.keys.map((k) => k.frame),
        },
      }),
      ...(measured && { measured }),
      corrections: list.map((c) => c.name),
    };
  },
});

const removeCorrection = defineOperator({
  id: 'look.correction_remove',
  label: 'Remove Correction',
  description:
    'Takes a correction of a part of the picture away, or all of them that the film, a scene, a shot or an adjustment ' +
    'strip has of its own. look.correction_set with amount 0 switches one off and keeps it.',
  category: 'Look',
  schema: z.object({
    target: targetParam,
    id: correctionId,
    name: z.string().min(1).max(80).optional().describe('Which one (left out: all of them)'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const place = correctedPlace(doc, p.target, p.id);
    const list = place.own?.corrections ?? [];
    if (!list.length) fail(`${place.name} has no corrections of its own`, 'NOT_FOUND');
    const rest = p.name === undefined ? [] : list.filter((c) => c.name !== p.name);
    if (rest.length === list.length)
      fail(
        `${place.name} has no correction '${p.name}'; it has ${listed(list.map((c) => c.name))}`,
        'NOT_FOUND',
      );
    const { corrections: _gone, ...look } = place.own!;
    const next = rest.length ? { ...look, corrections: rest } : look;
    place.write(Object.keys(next).length || place.target === 'film' ? next : null);
    const removed = list.filter((c) => !rest.includes(c)).map((c) => c.name);
    ctx.report('INFO', `${place.name}: ${listed(removed)} removed`);
    return {
      target: place.target,
      id: place.id || null,
      removed,
      corrections: rest.map((c) => c.name),
    };
  },
});

export function registerCorrectionOperators(reg: OperatorRegistry): void {
  reg.register(setCorrection);
  reg.register(removeCorrection);
}
