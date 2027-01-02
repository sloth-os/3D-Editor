import { z } from 'zod';
import { PictureReader } from '../audio/picture/reader';
import { treadsOf } from '../audio/picture/people';
import { requireActor } from '../desk/characters/rig';
import type { GroundState, PrintTrail } from '../doc/types';
import { shotScene } from '../eval/shot-scene';
import { groundedWorld } from '../eval/ground';
import { refuse, sceneNumberParam } from '../film/params';
import { keepApproved, settledInScene } from '../film/settled';
import { worldOf } from '../look/world-clouds';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { leavesAnything } from '../render/plain-ground';
import { PRINT_GROUNDS } from '../doc/types';

/*
 * Prints of feet (docs/film-effects.md, "Footprints"): where the walks of a scene set down their feet on snow, sand
 * or mud, written into the world of the scene and drawn by the film's pictures (render/film-prints.ts).
 */

/** Steps a scene keeps, the last ones of each. */
const MOST = 3000;
const round = (x: number, by: number) => Math.round(x * by) / by;

export function registerFootprints(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.footprints',
      label: 'Footprints',
      description:
        'Prints of feet behind who walks in a scene, in pictures of the film: soles, paws and hooves with a rim, in snow, sand ' +
        'and mud, each there from the moment the foot comes down; snow that falls on fills them. Finds the steps of what ' +
        'people do in the shots now: call it again after a walk has changed. Returns {scene, trails: [{who, on, steps}]}.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        scene: sceneNumberParam.describe('Number of a scene of the script that has its shots and walks'),
        who: z
          .array(z.string().min(1).max(200))
          .min(1)
          .max(40)
          .optional()
          .describe('Characters (name or id); default: everybody who walks there'),
        on: z
          .enum(['FOUND', ...PRINT_GROUNDS])
          .default('FOUND')
          .describe('What they tread: FOUND takes what lies there, and leaves no prints on hard ground'),
        depth: z.number().min(0.2).max(3).default(1).describe('1: as deep as this ground gives way'),
        fades: z
          .number()
          .min(0.5)
          .max(100_000)
          .optional()
          .describe(
            'Seconds after which a print is gone: wind, wet sand; default: only falling snow fills them',
          ),
        remove: z.boolean().default(false).describe('Take them away (of `who`, or all)'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const { world, write } = worldOf(doc, p.scene);
        keepApproved(doc, settledInScene(doc, p.scene), 'PICTURE', 'its ground stays');
        const who = p.who && new Set(p.who.map((ref) => requireActor(doc, ref).id));
        const { prints = [], ...rest } = world.ground ?? ({ wet: 0, puddles: 0, snow: 0 } as GroundState);
        const others = who ? prints.filter((t) => !who.has(t.who)) : [];
        const trails: PrintTrail[] = [];
        if (!p.remove) {
          const reader = new PictureReader(doc);
          const shots = reader.film.shots.filter((s) => s.film.scene === p.scene);
          if (!shots.length) refuse(`Scene ${p.scene} has no shots with walks yet`, 'NOT_FOUND');
          const by = new Map<string, PrintTrail>();
          for (const t of treadsOf(reader, shots, who)) {
            let on: PrintTrail['on'] | null = p.on === 'FOUND' ? null : p.on;
            if (p.on === 'FOUND') {
              const frame = Math.round(t.frame);
              const now = groundedWorld(doc, world as never, frame, t.shot, shotScene(doc, t.shot));
              if (t.surface === 'SNOW' || (now.ground?.snow ?? 0) > 0.3) on = 'SNOW';
              else if (t.surface === 'SAND' || t.surface === 'MUD') on = t.surface;
              else if (t.surface === 'GRASS' && (now.ground?.wet ?? 0) > 0.6) on = 'MUD';
            }
            if (!on) continue;
            // (who takes their boots off between two shots leaves other prints)
            const key = `${t.who} ${on} ${t.shape}`;
            let trail = by.get(key);
            if (!trail) {
              trail = { who: t.who, shape: t.shape, on, steps: [], ...(p.fades && { fades: p.fades }) };
              by.set(key, trail);
              trails.push(trail);
            }
            const press = Math.min(1.5, t.weight * (0.75 + 0.5 * t.force)) * p.depth;
            trail.steps.push([
              ...[round(t.frame, 100), ...t.at.map((v) => round(v, 1000)), round(t.yaw, 1000)],
              ...[round(t.length, 1000), t.side, round(press, 100)],
            ]);
          }
          if (!trails.length)
            refuse(
              `Nobody sets a foot on snow, sand or mud in scene ${p.scene}: give it snow (world.ground_set, set.weather) ` +
                'or name the ground with `on`',
              'NOT_FOUND',
            );
          let left = MOST;
          for (const t of trails) {
            t.steps = t.steps.slice(-Math.max(1, left));
            left -= t.steps.length;
          }
        }
        const all = [...others, ...trails];
        const keep = all.length || leavesAnything(rest) || rest.panes || doc.getWorld().ground;
        write({ ground: keep ? { ...rest, ...(all.length ? { prints: all } : {}) } : null });
        return {
          scene: p.scene,
          trails: all.map((t) => ({
            who: doc.getObject(t.who)?.name ?? t.who,
            on: t.on,
            steps: t.steps.length,
          })),
        };
      },
    }),
  );
}
