import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { LookSettings, ShotData, ShotLight, WorldSettings } from '../doc/types';
import type { Vec3 } from '../math/types';
import { findShotIndex, getShots, MAX_SHOT_FRAME } from '../desk/shots';
import { cleanLookValue, LOOK_FIELDS, lookField } from '../look/settings';
import { OperatorError } from '../operators/context';
import { suggestNames } from '../operators/params-check';

/* What the film's operators share: the parameters several of them take, and how names become ids. */

export const refuse = (
  message: string,
  code: 'INVALID_PARAMS' | 'NOT_FOUND' | 'FAILED' | 'POLL_FAILED' = 'INVALID_PARAMS',
): never => {
  throw new OperatorError(message, code);
};

export const listed = (names: readonly string[], most = 12): string =>
  names.length > most
    ? `${names.slice(0, most).join(', ')} and ${names.length - most} more`
    : names.join(', ') || 'none';

const near = (ref: string, names: readonly string[]): string => {
  const s = suggestNames(ref, names);
  return s.length ? `; did you mean ${s.map((n) => `'${n}'`).join(' or ')}?` : `; there are ${listed(names)}`;
};

/** One or several names or ids. */
export const refs = (what: string, max = 512) =>
  z.union([z.string().min(1).max(200), z.array(z.string().min(1).max(200)).min(1).max(max)]).describe(what);
export const asList = (v: string | readonly string[]): string[] => [
  ...new Set(typeof v === 'string' ? [v] : v),
];

export const filmFrame = (what: string) => z.number().min(-MAX_SHOT_FRAME).max(MAX_SHOT_FRAME).describe(what);
export const frames = (what: string, min = 0, max = 100_000) =>
  z.number().int().min(min).max(max).describe(what);

const unit = z.number().min(0).max(1);
const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
/** '#e8b04a' or [r, g, b(, a)] in 0…1, as the picture shows them. */
export const colorParam = (what: string) =>
  z
    .union([
      z.string().regex(HEX, "a colour like '#e8b04a'"),
      z.tuple([unit, unit, unit]),
      z.tuple([unit, unit, unit, unit]),
    ])
    .describe(`${what}: '#rrggbb' or [red, green, blue] in 0…1`);
export type ColorParam = string | readonly number[];
export function rgb(c: ColorParam): Vec3 {
  if (typeof c !== 'string') return [c[0], c[1], c[2]];
  let h = c.replace('#', '');
  if (h.length === 3) h = [...h].map((x) => x + x).join('');
  const v = (i: number) => Math.round((parseInt(h.slice(i, i + 2), 16) / 255) * 1e4) / 1e4;
  return [v(0), v(2), v(4)];
}
export const rgba = (c: ColorParam, alpha = 1): [number, number, number, number] => [
  ...rgb(c),
  typeof c !== 'string' && c.length > 3 ? c[3] : alpha,
];

export const sceneNumberParam = z
  .union([z.string().min(1).max(20), z.number().int().min(0).max(99_999)])
  .transform((v) => String(v).trim().toUpperCase());

/** The shot a name or id means, or NOT_FOUND with what there is. */
export function shotOf(doc: SceneDoc, ref: string, shots: readonly ShotData[] = getShots(doc)): ShotData {
  const i = findShotIndex(shots, ref);
  if (i < 0)
    refuse(
      shots.length
        ? `Shot '${ref}' not found${near(
            ref,
            shots.map((s) => s.name),
          )}`
        : 'There are no shots yet: film.shots_from_script makes them from the script, desk.shot_add adds one',
      'NOT_FOUND',
    );
  return shots[i];
}

/** The id of a datablock by id or name. */
export function blockOf(
  list: readonly { id: string; name: string }[],
  ref: string,
  what: string,
  hint: string,
): string {
  const hit = list.find((x) => x.id === ref) ?? list.find((x) => x.name === ref);
  if (!hit)
    refuse(
      `${what} '${ref}' not found${
        list.length
          ? near(
              ref,
              list.map((x) => x.name),
            )
          : ''
      }. ${hint}`,
      'NOT_FOUND',
    );
  return hit!.id;
}

export const setOf = (doc: SceneDoc, ref: string): string =>
  blockOf(
    doc.listCollections(),
    ref,
    'Collection',
    'A set is a collection: make one and put its objects into it',
  );

// ---------------------------------------------------------------------------- light and look of a scene or shot

const color3 = z.tuple([z.number().min(0), z.number().min(0), z.number().min(0)]);
const amount = z.number().min(0).max(1000);
/** The fields of the world a scene or a shot may change. */
export const worldParam = z
  .strictObject({
    color: color3.optional().describe('Background colour (linear RGB)'),
    strength: amount.optional().describe('Strength of the world light'),
    environment: z
      .enum(['NONE', 'STUDIO', 'SKY', 'IMAGE'])
      .optional()
      .describe('What lights and fills the background'),
    environment_image: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Round picture for environment IMAGE: id or name of an image (world.environment_set)'),
    environment_sun: z
      .boolean()
      .optional()
      .describe('false: the sun of an .hdr picture lights softly, without shadows'),
    environment_strength: amount.optional().describe('Strength of the sky or image'),
    environment_rotation: z.number().optional().describe('Turn of the environment image (radians)'),
    sky_zenith_color: color3.optional().describe('Sky overhead (linear RGB)'),
    sky_horizon_color: color3.optional().describe('Sky at the horizon (linear RGB)'),
    sky_ground_color: color3.optional().describe('Below the horizon (linear RGB)'),
    sun_elevation: z
      .number()
      .min(-Math.PI / 2)
      .max(Math.PI / 2)
      .optional()
      .describe('Height of the sun (radians)'),
    sun_rotation: z.number().optional().describe('Direction of the sun (radians, 0 = +Y, counter-clockwise)'),
    sun_intensity: amount.optional().describe('Strength of the sun'),
    sun_size: z.number().min(0).max(1).optional().describe('Angular size of the sun (radians)'),
    sun_color: color3.optional().describe('Colour of the sun (linear RGB)'),
    mist_density: z
      .number()
      .min(0)
      .max(10)
      .optional()
      .describe('Mist: share of light lost per metre, 0 = none'),
    mist_color: color3.optional().describe('Colour of the mist (linear RGB)'),
  })
  .describe('What changes of the world: sky, sun, mist. Only the fields given change');
export type WorldParam = z.infer<typeof worldParam>;

export const lightsParam = z
  .record(
    z.string().min(1).max(200),
    z.strictObject({
      mute: z.boolean().optional().describe('Off'),
      gain: z.number().min(0).max(1000).optional().describe('Factor of its energy'),
      color: colorParam('Its colour').optional(),
    }),
  )
  .describe('What changes of lamps, by the name or id of the light object: {"Lamp": {"gain": 0.3}}');
export type LightsParam = z.infer<typeof lightsParam>;

export const lookParam = z
  .record(z.string().max(60), z.unknown())
  .describe(
    `What changes of the look, field by field: ${LOOK_FIELDS.map((f) => f.key).join(', ')} (look.set describes them)`,
  );

export function mergeWorld(
  doc: SceneDoc,
  old: Partial<WorldSettings> | null,
  given: WorldParam | null | undefined,
): Partial<WorldSettings> | null {
  if (given === null) return null;
  if (given === undefined) return old;
  const next = { ...old, ...(given as Partial<WorldSettings>) };
  if (given.environment_image)
    next.environment_image = blockOf(
      doc.listImages(),
      given.environment_image,
      'Image',
      'world.environment_set brings one in',
    );
  return Object.keys(next).length ? next : null;
}

export function mergeLights(
  doc: SceneDoc,
  old: Record<string, ShotLight>,
  given: LightsParam | null | undefined,
): Record<string, ShotLight> {
  if (given === null) return {};
  if (given === undefined) return old;
  const lamps = doc.listObjects().filter((o) => o.type === 'LIGHT');
  const next = { ...old };
  for (const [ref, l] of Object.entries(given)) {
    const id = blockOf(lamps, ref, 'Light', 'Lights are light objects of the scene');
    next[id] = {
      ...next[id],
      ...(l.mute === undefined ? {} : { mute: l.mute }),
      ...(l.gain === undefined ? {} : { gain: l.gain }),
      ...(l.color === undefined ? {} : { color: rgb(l.color as ColorParam) }),
    };
  }
  return next;
}

export function mergeLook(
  old: Partial<LookSettings> | null,
  given: Record<string, unknown> | null | undefined,
): Partial<LookSettings> | null {
  if (given === null) return null;
  if (given === undefined) return old;
  const next: Record<string, unknown> = { ...old };
  for (const [k, v] of Object.entries(given)) {
    if (k === 'preset') {
      if (typeof v === 'string') next.preset = v.slice(0, 60);
      continue;
    }
    const f = lookField(k);
    if (!f)
      return refuse(
        `The look has no '${k}'${near(
          k,
          LOOK_FIELDS.map((x) => x.key),
        )}`,
      );
    const clean = cleanLookValue(f, v);
    if (clean === undefined) return refuse(`${k}: ${JSON.stringify(v)} is no value of it. ${f.description}`);
    next[k] = clean;
  }
  return Object.keys(next).length ? (next as Partial<LookSettings>) : null;
}
