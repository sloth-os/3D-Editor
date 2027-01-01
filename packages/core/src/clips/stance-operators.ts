import { z } from 'zod';
import { EXPRESSION_NAMES } from '../character/face-controls';
import { mixOf, styleAmountParam, styleParam } from '../desk/characters/habit';
import { OperatorError } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { MOOD_STYLES, moodMix } from './act/moods';
import { setStance } from './act/stance';
import { wholeFrame } from './lookup';

/* character.stance: how somebody stands and sits (docs/film-animation.md, "Walks and stances"). */

const round = (v: number, d = 2): number => Math.round(v * 10 ** d) / 10 ** d;

export function registerStanceOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'character.stance',
      label: 'Set Stance',
      description:
        'How somebody stands and sits from a frame on, in the whole body: shoulders, back, head, hanging arms, knees. ' +
        'It lies under what they do there (gestures, looks, breathing, speech stay) and holds until the next one or ' +
        '`until`; clips applied later go over it, and a walk that ends there ends in it. Walks keep their own manner ' +
        "(`style` of desk.actor_move). Give a mood, or a style with an amount; an amount of 0 is anybody's plain stance. " +
        'Returns {styles, frames, walks, knees_give_cm, face_down_deg}.',
      category: 'Film',
      redoable: true,
      schema: z.object({
        character: z.string().describe('Character or actor (its armature object), by name or id'),
        mood: z
          .enum(EXPRESSION_NAMES)
          .optional()
          .describe(
            `A feeling as the face has it (character.expression); these show in the body: ${Object.keys(MOOD_STYLES).join(', ')}`,
          ),
        style: styleParam('Instead of a mood, a manner').optional(),
        amount: styleAmountParam.default(1),
        frame: wholeFrame.optional().describe('Frame it begins at (default: the current frame)'),
        blend: z
          .number()
          .int()
          .min(0)
          .max(1000)
          .optional()
          .describe('Frames it takes to come in (default: a second)'),
        until: wholeFrame
          .optional()
          .describe('Frame from which they stand by their habit again (default: it stays)'),
      }),
      execute(ctx, p) {
        if (p.mood && p.style?.length)
          throw new OperatorError(
            "Give a mood or a style, not both: 'style' takes up to three",
            'INVALID_PARAMS',
          );
        if (!p.mood && !p.style?.length && p.amount > 0)
          throw new OperatorError(
            'Say how: a mood (sad, proud, afraid …) or a style (old, tired …); amount 0 is a plain stance',
            'INVALID_PARAMS',
          );
        const mix = p.mood ? moodMix(p.mood, p.amount) : mixOf(p.style, p.amount);
        if (p.mood && p.amount > 0 && !Object.keys(mix).length)
          ctx.report('WARNING', `'${p.mood}' stays in the face: the body stands by its habit`);
        const r = setStance(ctx.doc, p.character, {
          mix,
          plain: p.amount === 0,
          frame: p.frame ?? Math.round(ctx.state.frame),
          blend: p.blend ?? Math.round(ctx.doc.getScene().fps),
          until: p.until,
        });
        const walks = r.walks.slice(0, 20);
        if (r.walks.length)
          ctx.report(
            'WARNING',
            `They walk in frames ${walks.map(([a, b]) => `${a}–${b}`).join(', ')}: a walk has the manner it was made in ` +
              '(give desk.actor_move the style, and make it again)',
          );
        return {
          character: r.actor,
          styles: Object.fromEntries(Object.entries(r.styles).map(([s, a]) => [s, round(a)])),
          frames: r.frames,
          keys: r.keys,
          ...(walks.length ? { walks } : {}),
          knees_give_cm: round(100 * r.sinks, 1),
          face_down_deg: Math.round(r.chin),
        };
      },
    }),
  );
}
