import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { pollObjectMode, vec3 } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { CHARACTER_FRAME_LIMIT } from './costs';
import {
  blinkFace,
  clearFace,
  expressFace,
  idleFace,
  keyFace,
  lipsyncSound,
  lipsyncStrip,
  lipsyncText,
  lookFace,
} from './face-actions';
import type { FaceWritten } from './face-curves';
import { EXPRESSIONS, EXPRESSION_NAMES, FACE_CONTROLS, FACE_CONTROL_NAMES } from './face-controls';
import { SPOKEN_TEXT_LIMIT } from './speech-text';

/*
 * The operators that act with a film character's face: expressions, single controls, looks, blinks,
 * signs of life, speech.
 */

const characterField = z
  .string()
  .min(1)
  .describe('The character: its name or id, or the id of one of its parts');
const sceneFrame = z.number().min(-CHARACTER_FRAME_LIMIT).max(CHARACTER_FRAME_LIMIT);
const frameField = (about: string) => sceneFrame.optional().describe(`${about} (default: the current frame)`);
const frames = (most: number) => z.number().int().min(0).max(most);

/** The longest stretch a character idles for in one call: half an hour at 24 frames a second. */
export const IDLE_FRAMES_LIMIT = 43_200;

const now = (ctx: OperatorContext, frame: number | undefined): number => frame ?? ctx.state.frame;

/** What an operator of the face returns, its warnings reported. */
function said(
  ctx: OperatorContext,
  r: FaceWritten & { meta: { id: string; name: string } },
  more: Record<string, unknown>,
) {
  for (const w of r.warnings) ctx.report('WARNING', w);
  return {
    character: r.meta.id,
    name: r.meta.name,
    ...more,
    curves: r.curves,
    keys: r.keys,
    ...(r.warnings.length ? { warnings: r.warnings } : {}),
  };
}

export function registerFaceOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'character.expression',
      label: 'Set Expression',
      description:
        'Give the face of a film character an expression from a frame on. It comes in over `in` frames, brows and ' +
        'eyes first, from whatever the face did before, and stays until the next expression, or for `hold` frames ' +
        'and then goes back to rest. Blinks and speech go on over it. ' +
        EXPRESSION_NAMES.map((n) => `${n}: ${EXPRESSIONS[n].about}`).join('; ') +
        '.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        expression: z.enum(EXPRESSION_NAMES).describe('The expression; neutral takes the last one back'),
        amount: z
          .number()
          .min(0)
          .max(1.3)
          .default(1)
          .describe('How strong: 0.4 a hint, 1 plain, 1.3 overdone'),
        frame: frameField('Scene frame it begins at'),
        in: frames(1000)
          .optional()
          .describe('Frames it takes to come in (default: a quarter second; 0 to 2 for a shock)'),
        hold: frames(100_000).optional().describe('Frames it is held (default: until the next expression)'),
        out: frames(1000).optional().describe('Frames it takes to go after `hold` (default: 0.4 seconds)'),
      }),
      execute(ctx, p) {
        const frame = now(ctx, p.frame);
        const r = expressFace(ctx.doc, p.character, p.expression, { ...p, frame, hold: p.hold ?? null });
        return said(ctx, r, { expression: p.expression, frame });
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.face_key',
      label: 'Key Face Controls',
      description:
        'Set single controls of a film character’s face at a frame, over the expression it has. They stay so until ' +
        'the next key of the same control or the next expression. A control of both sides can be given for one: ' +
        `"smile.L" is the character’s left. ${FACE_CONTROL_NAMES.map((n) => `${n}: ${FACE_CONTROLS[n].about}`).join('; ')}.`,
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        controls: z
          .record(z.string().max(32), z.number().min(-1).max(1.3))
          .describe('Controls and their values, 0 at rest … 1 full, e.g. {"smile": 0.6, "browRaise.L": 1}'),
        frame: frameField('Scene frame at which they have these values'),
        blend_frames: frames(1000)
          .optional()
          .describe('Frames before it in which the face leaves what it did (default: a quarter second)'),
      }),
      execute(ctx, p) {
        const frame = now(ctx, p.frame);
        return said(ctx, keyFace(ctx.doc, p.character, p.controls, frame, p.blend_frames), { frame });
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.blink',
      label: 'Blink',
      description:
        'Have a film character blink: the lids close in 2 frames and open in 4, from wherever they are. For blinks ' +
        'that come by themselves use character.idle.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        frame: frameField('Scene frame at which the eyes are shut'),
        frames: z.array(sceneFrame).min(1).max(200).optional().describe('Several blinks instead of one'),
        shut: frames(10_000).default(0).describe('Frames the eyes stay shut'),
        slow: z
          .number()
          .min(0.5)
          .max(10)
          .default(1)
          .describe('Times as long to close and to open: 2 to 3 is sleepy'),
        side: z.enum(['left', 'right', 'both']).default('both').describe('One eye alone winks'),
      }),
      execute(ctx, p) {
        const at = p.frames ?? [now(ctx, p.frame)];
        const side = p.side === 'left' ? 'L' : p.side === 'right' ? 'R' : undefined;
        const r = blinkFace(ctx.doc, p.character, at, { shut: p.shut, slow: p.slow, side });
        return said(ctx, r, { frames: at });
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.look_at',
      label: 'Look At',
      description:
        'Have a film character look at something from a frame on: the eyes jump there in 2 frames, the lids go with ' +
        'them, the head follows 2 to 3 frames later, and it blinks on the way. It keeps looking when the character ' +
        'or the target moves. Another character is looked at in the face. With none of target, point and camera it ' +
        'looks straight ahead again. (desk.actor_look_at turns the head alone.)',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        target: z.string().min(1).optional().describe('An object or a character, by name or id'),
        point: vec3.optional().describe('Or a place in the scene, in metres'),
        camera: z.boolean().optional().describe('Or true: the camera that films at `from`'),
        from: frameField('Scene frame at which the eyes start'),
        to: sceneFrame
          .optional()
          .describe('Scene frame at which it looks ahead again (default: it keeps looking)'),
        eyes: z.boolean().default(true).describe('Turn the eyes'),
        head: z
          .union([z.boolean(), z.number().min(0).max(1)])
          .default(true)
          .describe(
            'Turn the head: true all the way, or the share of the way it takes while the eyes do the rest ' +
              '(0.75 is how people look at most things); false for a glance',
          ),
        blink: z.boolean().optional().describe('Blink on the way (default: when eyes and head turn)'),
      }),
      execute(ctx, p) {
        const from = now(ctx, p.from);
        const r = lookFace(ctx.doc, p.character, { ...p, point: p.point as Vec3 | undefined, from });
        for (const w of r.warnings) ctx.report('WARNING', w);
        return {
          character: r.meta.id,
          name: r.meta.name,
          target: r.target ? { id: r.target.id, name: r.target.name } : null,
          from,
          ...(p.to !== undefined ? { to: p.to } : {}),
          ...(r.warnings.length ? { warnings: r.warnings } : {}),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.idle',
      label: 'Keep Alive',
      description:
        'Keep a film character alive over some frames, under everything else it does: blinks at uneven times, small ' +
        'darts of the eyes, breath in the chest, a slow sway of head and back. The same seed gives the same. Use it on ' +
        'everybody a shot shows for longer than a second; another idle over the same frames replaces it.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        from: sceneFrame.optional().describe('First frame (default: the scene’s first)'),
        to: sceneFrame.optional().describe('Last frame (default: the scene’s last)'),
        seed: z
          .number()
          .int()
          .min(0)
          .max(1_000_000)
          .optional()
          .describe('Another number, other times (default: from the name)'),
        blinks: z
          .number()
          .min(0)
          .max(60)
          .default(15)
          .describe('Blinks a minute: 8 calm, 15 usual, 30 nervous'),
        darts: z.number().min(0).max(3).default(1).describe('Size of the eyes’ darts; 0: the eyes are still'),
        breath: z.number().min(0).max(4).default(1).describe('Depth of the breath: 2 to 3 out of breath'),
        sway: z
          .number()
          .min(0)
          .max(4)
          .default(1)
          .describe('How much head and back sway; 0 leaves them alone'),
      }),
      execute(ctx, p) {
        const scene = ctx.doc.getScene();
        const [from, to] = [p.from ?? scene.frame_start, p.to ?? scene.frame_end];
        if (to - from > IDLE_FRAMES_LIMIT)
          throw new OperatorError(
            `${to - from} frames are more than the ${IDLE_FRAMES_LIMIT} one call takes: give a shorter stretch with 'from' and 'to'`,
            'INVALID_PARAMS',
          );
        const r = idleFace(ctx.doc, p.character, { ...p, from, to });
        return said(ctx, r, { from: Math.round(from), to: Math.round(to), seed: r.seed, swaying: r.swaying });
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.lipsync',
      label: 'Lip Sync',
      description:
        'Move the mouth of a film character to speech: to the mouth cues of a sound from a scene frame, to a sound ' +
        'strip of the film (each cue on the picture it is heard over), or, without a sound, to the words of a text. ' +
        'The mouth leads the sound by 1 to 2 frames, the lips close fully for m, b and p, the brows lift on stressed ' +
        'words; an expression goes on under it. Speech that is there over the same frames is replaced.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        sound: z.string().min(1).optional().describe('A sound with speech, by name or id'),
        strip: z.string().min(1).optional().describe('Or a sound strip of the film, by name or id'),
        text: z.string().min(1).max(SPOKEN_TEXT_LIMIT).optional().describe('Or the words that are said'),
        frame: frameField('Scene frame at which the sound or the words start; not with `strip`'),
        seconds: z
          .number()
          .min(0.1)
          .max(3600)
          .optional()
          .describe('How long the words take, with `text` (default: at an ordinary pace)'),
        lead: z
          .number()
          .min(0)
          .max(10)
          .optional()
          .describe('Frames the mouth is ahead (default: 1.5 at 24 frames a second)'),
        brows: z.number().min(0).max(3).default(1).describe('How much the brows go along with the stress'),
      }),
      execute(ctx, p) {
        const given = [p.sound, p.strip, p.text].filter((x) => x !== undefined).length;
        if (given !== 1)
          throw new OperatorError(
            "Give one of 'sound', 'strip' and 'text': what the character says",
            'INVALID_PARAMS',
          );
        if (p.strip !== undefined && p.frame !== undefined)
          throw new OperatorError(
            "A strip has its place in the film: leave out 'frame', or give its 'sound' and the 'frame'",
            'INVALID_PARAMS',
          );
        const frame = now(ctx, p.frame);
        const o = { lead: p.lead, brows: p.brows };
        const r =
          p.strip !== undefined
            ? lipsyncStrip(ctx.doc, p.character, p.strip, o)
            : p.sound !== undefined
              ? lipsyncSound(ctx.doc, p.character, p.sound, frame, o)
              : lipsyncText(ctx.doc, p.character, p.text!, frame, { ...o, seconds: p.seconds });
        return said(ctx, r, {
          ...('sound' in r ? { sound: r.sound.name } : { seconds: r.duration }),
          lines: r.lines.map((l) => ({ from: l.frame, to: l.end, shapes: l.cues.length })),
        });
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.face_clear',
      label: 'Clear Face Animation',
      description:
        'Take away what character.expression, face_key, blink, idle and lipsync gave a film character’s face: all of ' +
        'it, or what begins between two frames, or only some kinds. The rest is made anew without it.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        from: sceneFrame.optional().describe('First frame (default: from the beginning)'),
        to: sceneFrame.optional().describe('Last frame (default: to the end)'),
        kinds: z
          .array(z.enum(['expression', 'key', 'blink', 'speech', 'idle']))
          .min(1)
          .max(5)
          .optional()
          .describe('Kinds of events (default: all)'),
      }),
      execute(ctx, p) {
        const r = clearFace(ctx.doc, p.character, { from: p.from, to: p.to, types: p.kinds });
        if (!r.removed)
          throw new OperatorError(
            `${r.meta.name}'s face does nothing there: character.describe lists its events`,
            'INVALID_PARAMS',
          );
        return said(ctx, r, { removed: r.removed });
      },
    }),
  );
}
