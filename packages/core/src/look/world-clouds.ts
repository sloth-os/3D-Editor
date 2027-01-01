import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import { CLOUD_KINDS, type SkyClouds, type WorldSettings } from '../doc/types';
import { OperatorError } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { cloudsBefore, prepareSky } from '../render/sky';

/*
 * The clouds of the procedural sky by operator (render/clouds; docs/film-look.md, "Clouds").
 */

const NEW_CLOUDS: SkyClouds = { kind: 'FAIR', amount: 0.5, seed: 1, speed: 6 };

/** How much of the sky over the horizon clouds cover, and how much of the sun comes through them (0..1). */
function cover(world: WorldSettings): { cover: number; sun: number } {
  const sky = prepareSky(world);
  const c = new Float64Array(4);
  let shut = 0;
  const n = 400;
  // places spread evenly over the sky, from 6 degrees up
  const low = Math.sin(0.105);
  for (let i = 0; i < n; i++) {
    const z = low + ((i + 0.5) / n) * (1 - low);
    const a = i * 2.399963;
    const f = Math.sqrt(1 - z * z);
    cloudsBefore(sky, f * Math.cos(a), f * Math.sin(a), z, 0.02, c);
    shut += (1 - c[3]) / n;
  }
  cloudsBefore(sky, sky.sun[0], sky.sun[1], sky.sun[2], 0.006, c);
  return { cover: Math.round(shut * 100) / 100, sun: Math.round(c[3] * 100) / 100 };
}

/** The world of a scene of the script, and how to write it; without a number the project's. */
export function worldOf(doc: SceneDoc, scene: string | undefined) {
  if (scene === undefined)
    return { world: doc.getWorld(), write: (patch: Partial<WorldSettings>) => doc.updateWorld(patch) };
  const info = doc.getFilm().scenes[scene];
  if (!info) {
    const there = Object.keys(doc.getFilm().scenes);
    throw new OperatorError(
      `The film has no scene '${scene}'${there.length ? `: it has ${there.slice(0, 12).join(', ')}` : ''}`,
      'NOT_FOUND',
    );
  }
  return {
    world: { ...doc.getWorld(), ...info.world },
    write: (patch: Partial<WorldSettings>) => {
      const film = doc.getFilm();
      const now = film.scenes[scene];
      doc.updateFilm({ scenes: { ...film.scenes, [scene]: { ...now, world: { ...now.world, ...patch } } } });
    },
  };
}

export function registerWorldCloudOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'world.clouds_set',
      label: 'Set Clouds',
      description:
        'Clouds in the procedural sky (world environment SKY), lit by its sun and seen by every renderer, in water and in mirrors. What is not given stays as it is; a sky without clouds starts from FAIR, amount 0.5. They stand some kilometres away and drift with `speed`. The same numbers give the same sky. A set brings clouds of its own (`clouds` of set.create and set.sky); its next sky replaces these. Returns { clouds, scene, cover: share of the sky they hide, sun: share of the sun’s disc that comes through }.',
      category: 'World',
      schema: z.object({
        kind: z
          .enum(CLOUD_KINDS)
          .optional()
          .describe(
            'FAIR: small white heaps; TOWERS: high ones; BANKS: long flat ones; HIGH: thin streaks; OVERCAST: a grey lid; STORM: dark and heavy (default unchanged).',
          ),
        amount: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe(
            'How much of the sky they take, 0..1 (default unchanged). OVERCAST closes it from 0.5 on, STORM always.',
          ),
        size: z
          .number()
          .min(0.3)
          .max(3)
          .optional()
          .describe('How large they are against their kind (default unchanged, 1).'),
        seed: z
          .number()
          .int()
          .min(0)
          .max(1_000_000)
          .optional()
          .describe('Another number, another sky (default unchanged).'),
        speed: z
          .number()
          .min(0)
          .max(400)
          .optional()
          .describe(
            'The wind they drift with, metres a second: 6 hardly moves, 30 before a storm, 300 as in a time lapse (default unchanged).',
          ),
        heading: z
          .number()
          .min(-1000)
          .max(1000)
          .optional()
          .describe('Where that wind blows to, radians about Z from +X (default unchanged).'),
        scene: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Number of a scene of the script: the clouds of its own sky. Default: the sky of the project, which scenes without one of their own show.',
          ),
        remove: z.boolean().default(false).describe('Take the clouds away.'),
      }),
      execute(ctx, p) {
        const { world, write } = worldOf(ctx.doc, p.scene);
        const { scene = null, remove, ...given } = p;
        if (remove) {
          if (world.clouds) write({ clouds: null });
          return { clouds: null, scene, cover: 0, sun: 1 };
        }
        if (world.environment === 'IMAGE')
          throw new OperatorError(
            'The world shows a picture of a place, which has its own clouds: world.sky_set gives it the procedural sky',
            'FAILED',
          );
        const patch: Partial<WorldSettings> = {
          clouds: {
            ...(world.clouds ?? NEW_CLOUDS),
            ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)),
          },
        };
        if (world.environment !== 'SKY') {
          patch.environment = 'SKY';
          patch.show_environment_background = true;
          ctx.report('INFO', 'The world shows the procedural sky now: clouds stand in it');
        }
        write(patch);
        return { clouds: patch.clouds, scene, ...cover({ ...world, ...patch }) };
      },
    }),
  );
}
