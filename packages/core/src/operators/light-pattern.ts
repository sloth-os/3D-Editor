import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import { LIGHT_PATTERN_KINDS, type LightData, type LightPattern } from '../doc/types';
import { worldOf } from '../look/world-clouds';
import { LIGHT_PATTERNS, letThrough } from '../render/light-pattern';
import { TextureCache } from '../render/textures';
import { rekeyAnimated } from './anim';
import { OperatorError, type OperatorContext } from './context';
import { resolveDatablock } from './datablocks';
import { dataTargets, targetParams } from './light-camera';
import { defineOperator, type OperatorRegistry } from './registry';

/*
 * What a light shines through, by operator (render/light-pattern.ts; docs/film-sets.md, "Light through a
 * pattern"): a lamp, or the sun of the world.
 */

const r2 = (v: number): number => Math.round(v * 100) / 100;

const kindLines = LIGHT_PATTERN_KINDS.map((k) => {
  const { says, piece, usual } = LIGHT_PATTERNS[k];
  return `${k}: ${says.charAt(0).toLowerCase()}${says.slice(1)} (size: ${piece}, ${usual.size})`;
}).join('; ');

/** What of a pattern can be keyed (anim/properties.ts). */
const KEYED = ['size', 'strength', 'turn'] as const;

/** What a pattern is before anybody has said anything of it. */
const START = { strength: 1, turn: 0, seed: 1 };

/** A light that can have a pattern: its name, what it has now, and how to write another. */
interface Lit {
  name: string;
  light: string | null;
  type: LightData['type'];
  old: LightPattern | null;
  write(pattern: LightPattern | null): void;
}

const lampsOf = (ctx: OperatorContext, p: { object?: string; objects?: string[] }): Lit[] =>
  dataTargets(ctx, 'lights', p).map((t) => {
    const light = ctx.doc.getLight(t.data)!;
    return {
      name: t.object?.name ?? light.name,
      light: t.data,
      type: light.type,
      old: light.pattern ?? null,
      write: (pattern) => ctx.doc.updateLight(t.data, { pattern }),
    };
  });

function sunOf(doc: SceneDoc, scene: string | undefined): Lit {
  const { world, write } = worldOf(doc, scene);
  if (world.environment !== 'SKY')
    throw new OperatorError(
      'The world has no sun of its own: world.sky_set or set.time_of_day gives it the procedural sky. For a lamp pass object',
      'FAILED',
    );
  return {
    name: scene === undefined ? 'the sun of the sky' : `the sun of scene ${scene}`,
    light: null,
    type: 'SUN',
    old: world.sun_pattern ?? null,
    write: (pattern) => write({ sun_pattern: pattern }),
  };
}

export function registerLightPatternOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'light.pattern_set',
      label: 'Set Light Pattern',
      description:
        'What a light shines through, so that it falls in spots, stripes or as a picture on people, things and the ' +
        'air, without building the thing that stands in its way. Kinds, with their usual size in metres: ' +
        `${kindLines}. Works for every type of light and for the sun of the sky (sky_sun); one window or picture ` +
        'lies round the axis of the light, so turn the light to move it. Another kind brings its own size, softness ' +
        'and speed; else what is not given stays as it is. Leaves, water, clouds and spots move by themselves while ' +
        'the film runs. Keys: pattern.strength, pattern.size and pattern.turn of the light (sun_pattern.strength … of ' +
        'the world for sky_sun). Returns { lights: [{ ' +
        'object, light, pattern, lets_through: share of the light that arrives in the mean }] }: raise `energy` when ' +
        'a pattern takes too much.',
      category: 'Data',
      schema: z.object({
        ...targetParams,
        sky_sun: z
          .boolean()
          .default(false)
          .describe(
            'The sun of the procedural sky instead of a light object: clouds over land, leaves, deep water',
          ),
        scene: z
          .string()
          .min(1)
          .optional()
          .describe(
            'With sky_sun: number of a scene of the script, the sun of its own sky. Default: the sky of the project',
          ),
        kind: z
          .enum(LIGHT_PATTERN_KINDS)
          .optional()
          .describe('What stands in the light (default unchanged; needed for a light without a pattern)'),
        image: z
          .string()
          .min(1)
          .optional()
          .describe(
            'IMAGE: the picture of the project that is thrown, name or id; what is see-through in it stays dark',
          ),
        size: z
          .number()
          .min(0.01)
          .max(2000)
          .optional()
          .describe(
            'How large one piece falls, in metres: at any place for a sun, 3 m away from every other light (twice as large at 6 m)',
          ),
        softness: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe('0 sharp edges .. 1 hardly more than a change of light and shade'),
        strength: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe(
            'Share of the light that it shapes: 0.6 leaves some light where the pattern is dark (default 1)',
          ),
        speed: z
          .number()
          .min(0)
          .max(20)
          .optional()
          .describe('How fast it moves: 0 stands still, 1 as in life, 3 in a storm'),
        turn: z
          .number()
          .min(-1000)
          .max(1000)
          .optional()
          .describe('Turned about the way of the light, radians: BLINDS with π/2 stand upright (default 0)'),
        seed: z
          .number()
          .int()
          .min(0)
          .max(1_000_000)
          .optional()
          .describe('Another number, other leaves and branches (default 1)'),
        remove: z.boolean().default(false).describe('Take the pattern away: the light shines freely again'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const { object, objects, sky_sun, scene, remove, image, ...given } = p;
        if (sky_sun && (object || objects?.length))
          throw new OperatorError('Pass either object(s) or sky_sun, not both', 'INVALID_PARAMS');
        if (scene !== undefined && !sky_sun)
          throw new OperatorError('scene goes with sky_sun: a lamp is named by object', 'INVALID_PARAMS');
        const targets = sky_sun ? [sunOf(doc, scene)] : lampsOf(ctx, { object, objects });
        let picture: string | null = null;
        if (image !== undefined) {
          const r = resolveDatablock(doc, 'images', image);
          if (r.warning) ctx.report('WARNING', r.warning);
          picture = r.id;
        }
        const textures = new TextureCache(doc);
        const made = targets.map((t) => {
          const { old } = t;
          if (remove) return { t, pattern: null, through: 1 };
          const kind = given.kind ?? old?.kind ?? (picture ? 'IMAGE' : undefined);
          if (!kind)
            throw new OperatorError(
              `${t.name} has no pattern yet: pass kind, one of ${LIGHT_PATTERN_KINDS.join(', ')}`,
              'INVALID_PARAMS',
            );
          const shown = kind === 'IMAGE' ? (picture ?? old?.image ?? null) : null;
          if (kind === 'IMAGE' && !shown)
            throw new OperatorError('IMAGE throws a picture of the project: pass image', 'INVALID_PARAMS');
          if (kind !== 'IMAGE' && picture) ctx.report('WARNING', `${t.name}: only IMAGE shows a picture`);
          const { usual } = LIGHT_PATTERNS[kind];
          const from: LightPattern = old && old.kind === kind ? old : { ...START, ...old, ...usual, kind };
          const pattern: LightPattern = {
            kind,
            ...(shown && { image: shown }),
            size: given.size ?? from.size,
            softness: given.softness ?? from.softness,
            strength: given.strength ?? from.strength,
            speed: given.speed ?? from.speed,
            turn: given.turn ?? from.turn,
            seed: given.seed ?? from.seed,
          };
          const through = letThrough({ type: t.type, pattern }, (id) => textures.thrown(id));
          if (through === null && shown)
            throw new OperatorError(
              `The picture '${image ?? shown}' cannot be thrown by a light: PNG and JPEG can`,
              'FAILED',
            );
          return { t, pattern, through: through ?? 1 };
        });
        // a value that is keyed gets its key at this frame, else the keys would hide what was set
        const keyed = KEYED.filter((k) => given[k] !== undefined);
        for (const m of made) {
          if (m.pattern || m.t.old) m.t.write(m.pattern);
          if (!m.pattern || !keyed.length) continue;
          if (m.t.light)
            rekeyAnimated(
              ctx,
              'light',
              m.t.light,
              keyed.map((k) => `pattern.${k}`),
            );
          else if (scene === undefined)
            rekeyAnimated(
              ctx,
              'world',
              'world',
              keyed.map((k) => `sun_pattern.${k}`),
            );
        }
        return {
          lights: made.map(({ t, pattern, through }) => ({
            object: t.name,
            light: t.light,
            pattern,
            lets_through: r2(through),
          })),
        };
      },
    }),
  );
}
