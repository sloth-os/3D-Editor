import { z } from 'zod';
import type { GroundState, PaneDrops } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { refuse, sceneNumberParam } from '../film/params';
import { keepApproved, settledInScene } from '../film/settled';
import { worldOf } from '../look/world-clouds';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { isPane } from '../render/film-drops';
import { leavesAnything } from '../render/plain-ground';
import { listSets, readSet } from '../sets/write';

/*
 * Rain on window panes (docs/film-effects.md, "Drops on panes"): numbers of the world of a scene, drawn by the film's
 * pictures (render/film-drops.ts).
 */

/** Objects, each with what hangs from it, that have a pane. */
function withPanes(doc: SceneDoc, roots: readonly string[]): number {
  const all = new Set(roots);
  let n = 0;
  const hangs = (id: string): boolean => {
    for (let cur: string | null = id, k = 0; cur && k < 64; k++) {
      if (all.has(cur)) return true;
      cur = doc.getObject(cur)?.parent ?? null;
    }
    return false;
  };
  for (const o of doc.listObjects())
    if (o.material_slots.some((m) => m && isPane(doc.getMaterial(m)?.name)) && (!roots.length || hangs(o.id)))
      n++;
  return n;
}

export function registerPaneDrops(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.pane_drops',
      label: 'Drops on Panes',
      description:
        'Rain on window panes, in pictures of the film: beads gather, run together and wander down, each with the picture of ' +
        'what is behind it upside down, and lamps glint in them. For all panes of a scene, those of a set (on), or of single ' +
        'things. It brings no rain by itself: set.weather or fx.add does. Returns {scene, panes: how many objects, drops}.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        on: z
          .union([z.string().min(1).max(200), z.array(z.string().min(1).max(200)).min(1).max(100)])
          .optional()
          .describe('A set or objects (id or name) whose panes have them; default: every pane'),
        scene: sceneNumberParam
          .optional()
          .describe('Number of a scene of the script; default: the world of the project'),
        amount: z
          .number()
          .min(0)
          .max(1)
          .default(0.6)
          .describe('0.2 a few beads, 0.6 a rainy day, 1 a storm against the window'),
        from: z
          .number()
          .min(-1e6)
          .max(1e6)
          .optional()
          .describe('Scene frame of the first drop; default: it has rained on them for long'),
        seed: z.number().int().min(0).max(1_000_000).default(1).describe('Another seed, other drops'),
        remove: z.boolean().default(false).describe('Take them away'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const { world, write } = worldOf(doc, p.scene);
        if (p.scene !== undefined)
          keepApproved(doc, settledInScene(doc, p.scene), 'PICTURE', 'its weather stays');
        const { panes: _, ...rest } = world.ground ?? ({ wet: 0, puddles: 0, snow: 0 } as GroundState);
        if (p.remove) {
          write({
            ground:
              leavesAnything(rest) || rest.prints || (p.scene !== undefined && doc.getWorld().ground)
                ? rest
                : null,
          });
          return { scene: p.scene ?? null, panes: 0, drops: null };
        }
        const objects = [p.on ?? []].flat().map((ref) => {
          const set = readSet(doc, ref) ?? listSets(doc).find((s) => s.name === ref);
          const o = set ? doc.getObject(set.root) : doc.resolveObject(ref);
          return o ? o.id : refuse(`There is no set and no object '${ref}'`, 'NOT_FOUND');
        });
        const panes = withPanes(doc, objects);
        if (!panes)
          refuse(
            'Nothing there has a pane: a pane is what a material with glass, pane or window in its name is on',
            'NOT_FOUND',
          );
        const drops: PaneDrops = {
          amount: p.amount,
          seed: p.seed,
          ...(p.from === undefined ? {} : { from: p.from }),
          ...(objects.length ? { objects } : {}),
        };
        write({ ground: { ...rest, panes: drops } });
        return { scene: p.scene ?? null, panes, drops };
      },
    }),
  );
}
