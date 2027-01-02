import { z } from 'zod';
import type { ObjectData } from '../doc/types';
import { DESK_PROPS } from '../desk/props';
import { createMesh } from '../mesh/types';
import { OperatorError } from '../operators/context';
import { pollObjectMode } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { requireFigure } from './character';
import { TEARS_PROP, tearSize, tearWays, tearsOf } from './tear-ways';

/*
 * Tears (docs/film-characters.md, "Tears"): one thing that hangs from the character, with a modifier that lets drops
 * run down ways over the cheeks (fx/energy/tears.ts). The ways are found in tear-ways.ts.
 */

export function registerTears(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'character.tears',
      label: 'Tears',
      description:
        'A film character weeps: tears well up under the eyes, run down the cheeks in spurts and leave a wet line that ' +
        'dries. They stay on the skin whatever the face does, in every picture and in the viewport. The sad face is ' +
        'character.expression. Another call replaces them. Returns {tears: the object, sides, from, to}.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: z.string().min(1).describe('The character: its name or id, or the id of one of its parts'),
        amount: z
          .number()
          .min(0)
          .max(1)
          .default(0.4)
          .describe(
            '0.1 a single tear now and then, 0.4 quiet weeping, 1 one after another; 0 takes them away',
          ),
        side: z
          .enum(['BOTH', 'LEFT', 'RIGHT'])
          .default('BOTH')
          .describe("The character's own left or right eye"),
        from: z
          .number()
          .min(-1e6)
          .max(1e6)
          .optional()
          .describe('Scene frame the first wells up (default: the current frame)'),
        to: z
          .number()
          .min(-1e6)
          .max(1e6)
          .optional()
          .describe('Scene frame after which no new one comes (default: they go on)'),
        seed: z.number().int().min(0).max(1_000_000).default(1).describe('Another seed, other times'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const { meta, shape } = requireFigure(doc, p.character);
        const old = tearsOf(doc, meta.id);
        const from = p.from ?? ctx.state.frame;
        if (!(p.amount > 0)) {
          if (old) doc.removeObjects([old.id]);
          return { character: meta.id, tears: null };
        }
        if (p.to !== undefined && p.to < from)
          throw new OperatorError('`to` lies before `from`', 'INVALID_PARAMS');
        const face = shape.skeleton.face;
        const ways = tearWays(doc, meta.id, face);
        const sides = (['left', 'right'] as const).filter(
          (k) => ways?.[k].length && (p.side === 'BOTH' || p.side === k.toUpperCase()),
        );
        if (!ways || !sides.length)
          throw new OperatorError(
            `No way for a tear was found on the face of '${meta.name}': its head is not where a person's is`,
            'FAILED',
          );
        const params = {
          ...{ target: ways.target, vertices: ways.vertices },
          left: sides.includes('left') ? ways.left : [],
          right: sides.includes('right') ? ways.right : [],
          ...{ size: tearSize(face), amount: p.amount, seed: p.seed },
          ...{ frame: from, end: p.to ?? null },
        };
        const modifiers: ObjectData['modifiers'] = [
          {
            ...{ id: 'tears', name: 'Tears', type: 'TEARS' },
            ...{ show_viewport: true, show_render: true, show_in_editmode: true, show_expanded: true },
            params,
          },
        ];
        let id = old?.id;
        if (id) doc.updateObject(id, { modifiers });
        else {
          const name = `${meta.name}.Tears`;
          const material = doc.addMaterial({
            ...{ name: `${meta.name} Tears`, base_color: [0.97, 0.99, 1, 1], roughness: 0.03 },
            ...{ transmission: 0.82, ior: 1.5 },
          });
          id = doc.addObject({
            ...{ type: 'MESH', name, data: doc.addMesh(name, createMesh()) },
            ...{ parent: meta.id, material_slots: [material], modifiers },
            collection: doc.getObject(ways.target)!.collection,
            custom_props: { [DESK_PROPS.actor]: meta.id, [TEARS_PROP]: 1 },
          });
        }
        return { character: meta.id, name: meta.name, tears: id, sides, from, to: p.to ?? null };
      },
    }),
  );
}
