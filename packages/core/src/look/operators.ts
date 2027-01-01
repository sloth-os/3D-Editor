import { z } from 'zod';
import type { LookSettings, ShotData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { defaultSceneInfo } from '../doc/film-defaults';
import { findShotIndex, getShots } from '../desk/shots';
import { createExportRenderDocument } from '../export/document';
import { keepApproved } from '../film/settled';
import { OperatorError, type OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { encodePNG } from '../render/png';
import { applyGrade, planGrade } from './grade';
import {
  CubeError,
  cubeText,
  DEFAULT_LUT_SIZE,
  isLutSize,
  lookLut,
  lutFromCube,
  lutStrip,
  MAX_LUT_SIZE,
  parseCube,
  type CubeFile,
  type LookLut,
} from './lut';
import { checkShotExposure, MATCH_PARTS, matchLook, sampleShot } from './match';
import type { PictureStats } from './measure';
import { shotEffort } from './effort';
import { finalLook } from './picture';
import { LOOK_PRESETS, lookPreset, presetLook } from './presets';
import {
  completeLook,
  isNeutralField,
  LOOK_FIELDS,
  lookFieldOwner,
  type LookField,
  type LookFieldName,
} from './settings';
import { lookWords } from './words';
import { registerWorldCloudOperators } from './world-clouds';
import { registerWorldPictureOperators } from './world-picture';

/*
 * Operators of the look of the picture:
 *
 *   look.apply_preset     a finished look by name, for the film, a script scene or a shot
 *   look.set              single fields of a look, or takes them back
 *   look.describe         what a look is and where each part of it comes from (read-only)
 *   look.match            makes a shot look like another one
 *   look.exposure_check   how bright shots are, what is black or burnt out, how light the faces are (read-only)
 *   look.lut_import       a .cube look-up table as an image of the project
 *   look.lut_export       a look-up table or a look's grade as .cube text (read-only)
 */

const TARGETS = ['film', 'scene', 'shot'] as const;
type Target = (typeof TARGETS)[number];

const targetParam = z
  .enum(TARGETS)
  .default('film')
  .describe(
    "Whose look: 'film' (every shot starts from it), 'scene' (the shots of one script scene) or 'shot' (one shot); " +
      'the nearest one that says something wins, field by field',
  );
const idParam = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe("Number of the script scene (target 'scene'), or id or name of the shot (target 'shot')");

const fail = (message: string, code: 'INVALID_PARAMS' | 'NOT_FOUND' | 'FAILED' = 'INVALID_PARAMS'): never => {
  throw new OperatorError(message, code);
};

const listed = (names: readonly string[], most = 12) =>
  names.length > most
    ? `${names.slice(0, most).join(', ')} and ${names.length - most} more`
    : names.join(', ');

function shotOf(doc: SceneDoc, ref: string): ShotData {
  const shots = getShots(doc);
  if (!shots.length)
    fail('There are no shots yet: add one with desk.shot_add, or set the look of the film', 'FAILED');
  const i = findShotIndex(shots, ref);
  if (i < 0) fail(`Shot '${ref}' not found; the shots are ${listed(shots.map((s) => s.name))}`, 'NOT_FOUND');
  return shots[i];
}

/** Numbers of the script scenes the film or its shots know. */
function sceneNumbers(doc: SceneDoc): string[] {
  const out = new Set(Object.keys(doc.getFilm().scenes));
  for (const s of getShots(doc)) out.add(doc.getShotFilm(s.id).scene);
  out.delete('');
  return [...out];
}

/** The place a look is kept: what it says itself, and how to write it. */
interface LookPlace {
  target: Target;
  /** Scene number or shot id ('' for the film). */
  id: string;
  name: string;
  own: Partial<LookSettings> | null;
  write(look: Partial<LookSettings> | null): void;
}

function placeOf(doc: SceneDoc, target: Target, id: string | undefined): LookPlace {
  if (target === 'film') {
    if (id !== undefined) fail("id names a scene or a shot: give target 'scene' or 'shot' with it");
    const film = doc.getFilm();
    return {
      target,
      id: '',
      name: 'the film',
      own: film.look,
      write: (look) => doc.updateFilm({ look: completeLook(look) }),
    };
  }
  if (id === undefined)
    return fail(
      target === 'scene'
        ? `id is missing: the number of the script scene (${listed(sceneNumbers(doc)) || 'there is none yet'})`
        : `id is missing: the id or name of the shot (${listed(getShots(doc).map((s) => s.name)) || 'there is none yet'})`,
    );
  if (target === 'shot') {
    const shot = shotOf(doc, id);
    return {
      target,
      id: shot.id,
      name: `shot ${shot.name}`,
      own: doc.getShotFilm(shot.id).look,
      write: (look) => doc.updateShotFilm(shot.id, { look }),
    };
  }
  const known = sceneNumbers(doc);
  if (!known.includes(id))
    fail(
      known.length
        ? `The film has no script scene '${id}'; its scenes are ${listed(known)}`
        : `The film has no script scenes yet, so none has the number '${id}': set the look of the film or of a shot`,
      'NOT_FOUND',
    );
  return {
    target,
    id,
    name: `scene ${id}`,
    own: doc.getFilm().scenes[id]?.look ?? null,
    write: (look) => {
      const { scenes } = doc.getFilm();
      doc.updateFilm({ scenes: { ...scenes, [id]: { ...(scenes[id] ?? defaultSceneInfo()), look } } });
    },
  };
}

/** The look a place ends up with, everything above it included. */
function effectiveLook(doc: SceneDoc, place: LookPlace): LookSettings {
  if (place.target === 'shot') return finalLook(doc, place.id);
  const film = doc.getFilm();
  return completeLook({ ...film.look, ...(place.target === 'scene' ? film.scenes[place.id]?.look : null) });
}

/** The scenes and shots below a place that say something of their own about its fields. */
function ownLooksBelow(doc: SceneDoc, place: LookPlace, keys?: readonly string[]): string[] {
  if (place.target === 'shot') return [];
  const says = (look: Partial<LookSettings> | null | undefined) =>
    !!look && Object.keys(look).some((k) => k !== 'preset' && (!keys || keys.includes(k)));
  const film = doc.getFilm();
  const out: string[] = [];
  if (place.target === 'film')
    for (const [n, s] of Object.entries(film.scenes)) if (says(s.look)) out.push(`scene ${n}`);
  for (const s of getShots(doc)) {
    const f = doc.getShotFilm(s.id);
    if ((place.target === 'film' || f.scene === place.id) && says(f.look)) out.push(`shot ${s.name}`);
  }
  return out;
}

function warnBelow(ctx: OperatorContext, place: LookPlace, keys?: readonly string[]): string[] {
  const below = ownLooksBelow(ctx.doc, place, keys);
  if (below.length)
    ctx.report(
      'WARNING',
      `${listed(below)} ${below.length === 1 ? 'keeps' : 'keep'} what ${below.length === 1 ? 'it says' : 'they say'} of the look themselves; clear it with look.set to let this one through`,
    );
  return below;
}

const presetIds = LOOK_PRESETS.map((p) => p.id) as [string, ...string[]];
const presetList = LOOK_PRESETS.map((p) => `${p.id}: ${p.description}`).join('\n');

/** The parameter of one field in look.set. */
function fieldParam(f: LookField) {
  const n = z.number().min(f.min).max(f.max);
  const says = `${f.description} Range ${f.min} to ${f.max}.`;
  switch (f.kind) {
    case 'INTEGER':
      return n.int().optional().describe(says);
    case 'CHANNELS':
      return z
        .union([z.tuple([n, n, n]), n])
        .optional()
        .describe(`${says} One number sets all three.`);
    case 'COLOR':
      return z.tuple([n, n, n]).optional().describe(f.description);
    case 'IMAGE':
      return z.string().max(200).nullable().optional().describe(f.description);
    default:
      return n.optional().describe(says);
  }
}

const fieldParams: Record<string, z.ZodType<unknown>> = Object.fromEntries(
  LOOK_FIELDS.map((f) => [f.key, fieldParam(f)]),
);
const clearNames = ['all', ...LOOK_FIELDS.map((f) => f.key)] as [string, ...string[]];

/** A field's value given to look.set, as a look holds it. */
function givenValue(doc: SceneDoc, f: LookField, value: unknown): unknown {
  if (f.kind === 'CHANNELS' && typeof value === 'number') return [value, value, value];
  if (f.key !== 'lut' || value === null) return value;
  const image = doc.getImage(value as string) ?? doc.listImages().find((i) => i.name === value);
  if (!image)
    return fail(
      `Image '${value as string}' not found: look.lut_import makes one from a .cube file`,
      'NOT_FOUND',
    );
  if (!isLutSize(image))
    return fail(
      `Image '${image.name}' (${image.width} × ${image.height}) is no look-up table: one is n × n by n pixels, ` +
        `n up to ${MAX_LUT_SIZE}; look.lut_import makes one from a .cube file`,
    );
  if (!lookLut(doc, { lut: image.id }))
    return fail(`Image '${image.name}' cannot be read as a look-up table: it must be a PNG`);
  return image.id;
}

const rounded = (v: number) => Math.round(v * 1000) / 1000;
const tidy = (v: unknown): unknown =>
  typeof v === 'number' ? rounded(v) : Array.isArray(v) ? v.map((x) => rounded(x as number)) : v;

/** Statistics as an agent reads them: percentages, and the lean of the colours. */
function statsReport(s: PictureStats) {
  const pc = (v: number) => Math.round(v * 1000) / 10;
  return {
    mean_brightness_pct: pc(s.mean),
    median_brightness_pct: pc(s.median),
    darkest_5_pct_below: pc(s.p5),
    brightest_5_pct_above: pc(s.p95),
    black_area_pct: pc(s.crushed),
    white_area_pct: pc(s.clipped),
    colour_strength_pct: pc(s.colour),
    warm_lean_pct: pc(s.warmth),
    magenta_lean_pct: pc(s.magenta),
  };
}

const middleFrame = (s: ShotData) => Math.round((s.frame_start + s.frame_end) / 2);

const applyPreset = defineOperator({
  id: 'look.apply_preset',
  label: 'Apply Look',
  description:
    'Gives the film, a script scene or a shot one of the finished looks: light, lens, grade, grain and drawing at once. ' +
    'It replaces every field of the look kept there; look.set changes single fields afterwards.',
  category: 'Look',
  schema: z.object({
    preset: z.enum(presetIds).describe(`The look. ${presetList}`),
    target: targetParam,
    id: idParam,
    amount: z
      .number()
      .min(0)
      .max(1)
      .default(1)
      .describe('How strong: 1 is the look as made, 0.5 half of it, 0 neutral'),
  }),
  redoable: true,
  execute(ctx, p) {
    const place = placeOf(ctx.doc, p.target, p.id);
    const preset = lookPreset(p.preset)!;
    const look = presetLook(preset, p.amount);
    place.write(look);
    const below = warnBelow(ctx, place);
    ctx.report('INFO', `${preset.label} for ${place.name}`);
    return {
      target: place.target,
      id: place.id || null,
      preset: preset.id,
      amount: p.amount,
      look: lookWords(look),
      kept_by_their_own: below,
    };
  },
});

const setLook = defineOperator({
  id: 'look.set',
  label: 'Set Look',
  description:
    'Sets single fields of the look of the film, a script scene or a shot, or takes them back. For a scene or a shot ' +
    'only what is given changes there, everything else goes on coming from the scene or the film.',
  category: 'Look',
  schema: z.object({
    target: targetParam,
    id: idParam,
    ...fieldParams,
    clear: z
      .array(z.enum(clearNames))
      .max(LOOK_FIELDS.length + 1)
      .default([])
      .describe(
        'Fields to take back first: neutral for the film, for a scene or a shot what comes from above; ' +
          "['all'] takes the whole look back",
      ),
  }),
  redoable: true,
  execute(ctx, p) {
    const { doc } = ctx;
    const place = placeOf(doc, p.target, p.id);
    const values = p as unknown as Record<string, unknown>;
    const given = LOOK_FIELDS.filter((f) => values[f.key] !== undefined);
    if (!given.length && !p.clear.length)
      fail(`Nothing to set: give fields (${listed(LOOK_FIELDS.map((f) => f.key))}) or clear`);
    const film = place.target === 'film';
    const next: Record<string, unknown> = p.clear.includes('all') ? {} : { ...place.own };
    for (const k of p.clear) delete next[k];
    for (const f of given) next[f.key] = givenValue(doc, f, values[f.key]);
    // a scene or a shot that says nothing any more has no look of its own
    const keys = Object.keys(next).filter((k) => k !== 'preset');
    place.write(
      film ? (next as Partial<LookSettings>) : keys.length ? (next as Partial<LookSettings>) : null,
    );
    const look = effectiveLook(doc, place);
    // a colour or a radius alone does nothing
    for (const f of given) {
      const owner = lookFieldOwner(f.key);
      if (
        owner &&
        isNeutralField(
          look,
          LOOK_FIELDS.find((x) => x.key === owner)!,
        )
      )
        ctx.report('WARNING', `${f.key} shows only with ${owner}, which is 0 here`);
    }
    const below = given.length
      ? warnBelow(
          ctx,
          place,
          given.map((f) => f.key),
        )
      : [];
    ctx.report('INFO', `Look of ${place.name}: ${lookWords(look)}`);
    return {
      target: place.target,
      id: place.id || null,
      set: Object.fromEntries(given.map((f) => [f.key, tidy(next[f.key])])),
      cleared: p.clear,
      look: lookWords(look),
      kept_by_their_own: below,
    };
  },
});

const describeLook = defineOperator({
  id: 'look.describe',
  label: 'Describe Look',
  description:
    'What the look of the film, a script scene or a shot is, in words and numbers, and where each part of it comes from ' +
    '(film, scene or shot). For a shot also `effort`: what makes its frames slow, and which settings have no ' +
    'effect there. Changes nothing.',
  category: 'Look',
  schema: z.object({
    target: targetParam,
    id: idParam,
    presets: z.boolean().default(false).describe('Also lists the finished looks with what each is for'),
  }),
  undo: false,
  execute(ctx, p) {
    const { doc } = ctx;
    const place = placeOf(doc, p.target, p.id);
    const film = doc.getFilm();
    const shotData = place.target === 'shot' ? doc.getShotFilm(place.id) : null;
    const number = place.target === 'scene' ? place.id : (shotData?.scene ?? '');
    const sceneLook = number ? (film.scenes[number]?.look ?? null) : null;
    const look = effectiveLook(doc, place);
    const from = (key: string) =>
      shotData?.look && key in shotData.look
        ? 'shot'
        : sceneLook && key in sceneLook
          ? `scene ${number}`
          : 'film';
    const used = LOOK_FIELDS.filter((f) => {
      const owner = lookFieldOwner(f.key);
      const says = owner ? LOOK_FIELDS.find((x) => x.key === owner)! : f;
      return f.key === 'lut_amount' ? !!look.lut : !isNeutralField(look, says);
    });
    const preset = look.preset ? lookPreset(look.preset) : undefined;
    const { exposure, view_transform } = doc.getRender();
    return {
      target: place.target,
      id: place.id || null,
      name: place.name,
      look: lookWords(look),
      preset: preset
        ? {
            id: preset.id,
            from: from('preset'),
            changed: LOOK_FIELDS.filter(
              (f) => JSON.stringify(look[f.key]) !== JSON.stringify(preset.look[f.key]),
            ).map((f) => f.key),
          }
        : null,
      fields: Object.fromEntries(used.map((f) => [f.key, { value: tidy(look[f.key]), from: from(f.key) }])),
      render_settings: { exposure: exposure ?? 0, view_transform },
      own_looks_below: ownLooksBelow(doc, place),
      ...(place.target === 'shot' ? { effort: shotEffort(doc, place.id, look) } : {}),
      ...(p.presets
        ? { presets: LOOK_PRESETS.map(({ id, label, description }) => ({ id, label, description })) }
        : {}),
    };
  },
});

const matchShots = defineOperator({
  id: 'look.match',
  label: 'Match Shot',
  description:
    'Makes a shot look like another one: renders both small, compares brightness, contrast and the colours of pale ' +
    "surfaces and writes the difference into the shot's look. For two shots of one scene that do not go together; " +
    'shots of different places keep their own light.',
  category: 'Look',
  schema: z.object({
    shot: z.string().min(1).max(200).describe('Id or name of the shot to change'),
    reference_shot: z.string().min(1).max(200).describe('Id or name of the shot it shall look like'),
    frame: z.number().int().optional().describe('Scene frame of the shot to compare (default: its middle)'),
    reference_frame: z
      .number()
      .int()
      .optional()
      .describe('Scene frame of the reference shot (default: its middle)'),
    parts: z
      .array(z.enum(MATCH_PARTS))
      .min(1)
      .max(MATCH_PARTS.length)
      .default([...MATCH_PARTS])
      .describe('What may be changed: exposure, white_balance, contrast, saturation'),
    amount: z.number().min(0).max(1).default(1).describe('How far to go: 1 all the way, 0.5 half'),
  }),
  redoable: true,
  execute(ctx, p) {
    const { doc } = ctx;
    const shot = shotOf(doc, p.shot);
    const reference = shotOf(doc, p.reference_shot);
    if (shot.id === reference.id) fail('A shot cannot be matched to itself: give another reference_shot');
    const entry = createExportRenderDocument(doc);
    const target = sampleShot(entry, reference, p.reference_frame ?? middleFrame(reference)).stats();
    const sample = sampleShot(entry, shot, p.frame ?? middleFrame(shot));
    const from = finalLook(doc, shot.id);
    const found = matchLook(sample, from, target, p.parts);
    const change: Record<string, number> = {};
    for (const [k, v] of Object.entries(found.look) as [LookFieldName, number][]) {
      const was = from[k] as number;
      const to = rounded(was + (v - was) * p.amount);
      if (Math.abs(to - was) >= 0.005) change[k] = to;
    }
    const changed = Object.keys(change);
    if (changed.length) {
      const own = doc.getShotFilm(shot.id).look;
      doc.updateShotFilm(shot.id, { look: { ...own, ...change } });
    }
    const words = changed.map((k) => `${k} ${rounded(from[k as LookFieldName] as number)} → ${change[k]}`);
    const after = changed.length ? sample.stats({ ...from, ...change }) : found.before;
    const gap = after.mean - target.mean;
    if (p.amount === 1 && p.parts.includes('exposure') && Math.abs(gap) > 0.05)
      ctx.report(
        'WARNING',
        `${shot.name} stays ${Math.round(Math.abs(gap) * 100)} % ${gap < 0 ? 'darker' : 'brighter'} than ${reference.name}: change its lights`,
      );
    const summary = changed.length
      ? `${shot.name} matched to ${reference.name}: ${words.join(', ')}`
      : `${shot.name} matches ${reference.name} already: nothing changed`;
    ctx.report('INFO', summary);
    return {
      shot: shot.id,
      reference_shot: reference.id,
      summary,
      changed: Object.fromEntries(
        changed.map((k) => [k, { from: rounded(from[k as LookFieldName] as number), to: change[k] }]),
      ),
      before: statsReport(found.before),
      after: statsReport(after),
      reference: statsReport(target),
    };
  },
});

/** Shots one exposure check renders at most: each takes a small render. */
const MAX_CHECKED_SHOTS = 8;

const exposureCheck = defineOperator({
  id: 'look.exposure_check',
  label: 'Check Exposure',
  description:
    'Renders shots small and tells how they are exposed: brightness, how much is black or burnt out to white, how light ' +
    'the faces are, and what to do about what is wrong. Changes nothing.',
  category: 'Look',
  schema: z.object({
    shots: z
      .array(z.string().min(1).max(200))
      .max(MAX_CHECKED_SHOTS)
      .default([])
      .describe(`Ids or names of shots, at most ${MAX_CHECKED_SHOTS} (default: the first ones of the film)`),
    from: z
      .number()
      .int()
      .min(0)
      .max(10_000)
      .default(0)
      .describe('Without shots: how many shots of the film to skip, to go on where the last call ended'),
    frame: z
      .number()
      .int()
      .optional()
      .describe('Scene frame to look at (default: the middle of each shot); only with one shot'),
  }),
  undo: false,
  execute(ctx, p) {
    const { doc } = ctx;
    const all = getShots(doc);
    if (!all.length) fail('There are no shots yet: add one with desk.shot_add', 'FAILED');
    const shots = p.shots.length
      ? p.shots.map((s) => shotOf(doc, s))
      : all.slice(p.from, p.from + MAX_CHECKED_SHOTS);
    if (!shots.length) fail(`from is ${p.from}, but the film has only ${all.length} shots`);
    if (p.frame !== undefined && shots.length !== 1) fail('frame goes with exactly one shot in shots');
    const entry = createExportRenderDocument(doc);
    const results = shots.map((s) => {
      const r = checkShotExposure(entry, s, p.frame ?? middleFrame(s));
      return {
        shot: s.id,
        name: s.name,
        frame: r.frame,
        ...statsReport(r.stats),
        faces: r.faces.map((f) => ({
          name: f.name,
          brightness_pct: Math.round(f.brightness * 100),
          height_pct: Math.round(f.size * 100),
        })),
        findings: r.findings,
      };
    });
    const next = p.shots.length ? all.length : p.from + shots.length;
    return {
      shots: results,
      with_findings: results.filter((r) => r.findings.length).map((r) => r.name),
      /** `from` of the call that goes on, null when every shot was looked at. */
      next_from: next < all.length ? next : null,
    };
  },
});

/** The longest .cube text taken: a cube of 65 steps with ten digits a number has about 9 MB. */
const MAX_CUBE_TEXT = 12_000_000;

const lutImport = defineOperator({
  id: 'look.lut_import',
  label: 'Import Look-Up Table',
  description:
    'Reads a .cube look-up table (1D, 3D or both, as grading programs write them) into an image of the project, and ' +
    'puts it into a look when target is given. The table works on finished display values (sRGB).',
  category: 'Look',
  schema: z.object({
    cube: z.string().min(1).max(MAX_CUBE_TEXT).describe('The text of the .cube file'),
    name: z
      .string()
      .min(1)
      .max(120)
      .default('')
      .or(z.literal(''))
      .describe('Name of the image (default: the TITLE of the file)'),
    size: z
      .number()
      .int()
      .min(2)
      .max(MAX_LUT_SIZE)
      .optional()
      .describe(
        `Steps per colour kept (default: the file's own up to ${MAX_LUT_SIZE}, ${DEFAULT_LUT_SIZE} for a 1D table)`,
      ),
    target: z
      .enum(TARGETS)
      .optional()
      .describe(
        "Puts it into this look at once: 'film', 'scene' or 'shot' (default: only the image is made)",
      ),
    id: idParam,
    amount: z.number().min(0).max(1).default(1).describe('With target: how much of the table is used'),
  }),
  redoable: false,
  execute(ctx, p) {
    const { doc } = ctx;
    if (p.id !== undefined && p.target === undefined) fail("id needs target 'scene' or 'shot'");
    const place = p.target ? placeOf(doc, p.target, p.id) : null;
    if (place?.target === 'shot') keepApproved(doc, [place.id], 'PICTURE', 'its look stays');
    let file: CubeFile;
    try {
      file = parseCube(p.cube);
    } catch (err) {
      if (err instanceof CubeError) return fail(`The .cube text cannot be read: ${err.message}`);
      throw err;
    }
    const lut = lutFromCube(file, p.size);
    const strip = lutStrip(lut);
    const name = p.name || file.title || 'Look-up table';
    const image = doc.addImage({
      name,
      mime: 'image/png',
      width: strip.width,
      height: strip.height,
      data: encodePNG(strip),
    });
    if (place) place.write({ ...place.own, lut: image, lut_amount: p.amount });
    const kind = file.cube && file.curve ? '1D and 3D' : file.cube ? '3D' : '1D';
    ctx.report('INFO', `Look-up table ${name}: ${kind}, ${lut.size} steps per colour`);
    return {
      image,
      name,
      kind,
      size: lut.size,
      file_size: file.cube?.size ?? file.curve!.size,
      used_by: place?.name ?? null,
      hint: place ? null : `look.set {lut: '${image}'} uses it`,
    };
  },
});

const lutExport = defineOperator({
  id: 'look.lut_export',
  label: 'Export Look-Up Table',
  description:
    'Gives a look-up table of the project, or the grade of a look (contrast, colours, toning, fade, its table), as .cube ' +
    'text for other programs. Light, lens and grain cannot be in a table. Changes nothing.',
  category: 'Look',
  schema: z.object({
    image: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Image id or name of a look-up table (default: the grade of the look that target names)'),
    target: targetParam,
    id: idParam,
    size: z
      .number()
      .int()
      .min(2)
      .max(MAX_LUT_SIZE)
      .default(17)
      .describe('Steps per colour of a grade: 17 is a text of about 130 kB, 33 of 1 MB'),
  }),
  undo: false,
  execute(ctx, p) {
    const { doc } = ctx;
    if (p.image !== undefined) {
      const image = doc.getImage(p.image) ?? doc.listImages().find((i) => i.name === p.image);
      if (!image) return fail(`Image '${p.image}' not found`, 'NOT_FOUND');
      const lut = lookLut(doc, { lut: image.id });
      if (!lut) return fail(`Image '${image.name}' is no look-up table`);
      return { title: image.name, size: lut.size, cube: cubeText(lut, image.name), left_out: [] };
    }
    const place = placeOf(doc, p.target, p.id);
    const look = effectiveLook(doc, place);
    const lut = gradeTable(look, lookLut(doc, look), p.size);
    const title = `${doc.getFilm().title || 'Film'} ${place.name}`;
    const left = LOOK_FIELDS.filter((f) => f.part !== 'grade' || f.key === 'sharpen').filter(
      (f) => !isNeutralField(look, f),
    );
    if (left.length)
      ctx.report('WARNING', `Not in the table: ${left.map((f) => f.label.toLowerCase()).join(', ')}`);
    return { title, size: p.size, cube: cubeText(lut, title), left_out: left.map((f) => f.key) };
  },
});

/** The display part of a look as a table: what `applyGrade` makes of every step of the colours. */
export function gradeTable(look: LookSettings, lut: LookLut | null, size: number): LookLut {
  const n = size ** 3;
  const px = new Float32Array(n * 4);
  for (let b = 0, p = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++, p += 4) px.set([r / (size - 1), g / (size - 1), b / (size - 1), 1], p);
  const plan = planGrade(look, lut);
  if (plan) applyGrade(px, n, plan);
  const values = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) values.set(px.subarray(i * 4, i * 4 + 3), i * 3);
  return { size, values };
}

/** Registers the operators of the look of the picture: grade, lens, drawing (look.*). */
export function registerLookOperators(reg: OperatorRegistry): void {
  reg.register(applyPreset);
  reg.register(setLook);
  reg.register(describeLook);
  reg.register(matchShots);
  reg.register(exposureCheck);
  reg.register(lutImport);
  reg.register(lutExport);
  registerWorldPictureOperators(reg);
  registerWorldCloudOperators(reg);
}
