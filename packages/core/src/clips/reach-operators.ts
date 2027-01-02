import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { HAND_SHAPE_NAMES } from '../character/hand-shape';
import { HUMANOID_KINDS, type ActorKind } from '../desk/characters/types';
import { requireActor, type ActorMeta } from '../desk/characters/rig';
import { BODY_PARTS, type ReachFor } from './act/goals';
import { THING_PLACES } from './act/grip';
import { isFilm } from '../sets/space';
import { goToReach, reachWithHand } from './act/hands';
import type { ReachResult } from './act/reach';
import { openDoor } from './act/door';
import { TOGETHER, actTogether } from './act/together';
import { wholeFrame, Warnings } from './lookup';

/*
 * Operators of hands (docs/film-animation.md, "Hands that reach"): anim.reach; `reach` of action.apply takes
 * the same words for where the hands go.
 */

/** Whether somebody goes there first. */
export const goThere = z
  .boolean()
  .default(false)
  .describe('Walk to where it is easily in reach first, from `frame` on; the hand comes after that');

/** Where a hand goes, in the words of the operators. */
export const targetSchema = {
  object: z
    .string()
    .min(1)
    .optional()
    .describe('The thing, by name or id; the hand goes along when it moves'),
  who: z.string().min(1).optional().describe('Somebody (actor or character) instead of a thing'),
  part: z
    .enum(BODY_PARTS)
    .optional()
    .describe("Part of 'who' the hand goes to (default: the nearer shoulder)"),
  side: z
    .enum(['left', 'right'])
    .optional()
    .describe("Of two parts of 'who' the one on that side of the body (default: the nearer)"),
  point: z
    .array(z.number())
    .length(3)
    .optional()
    .describe("A place in the world (metres), or with 'object' in the object's own space"),
  at: z
    .enum(THING_PLACES)
    .optional()
    .describe(
      "Part of the thing as the actor sees it; 'near' (default) where the hand comes to: levers and handles near their free end",
    ),
  lean: z
    .number()
    .min(0)
    .max(1)
    .default(1)
    .describe('How far back and knees help an arm that is too short; 0: only the arm'),
};

/** Whether what touches is pinned (docs/film-animation.md, "Contacts"). */
export const pinParam = z
  .boolean()
  .optional()
  .describe(
    'Pins what rests there (anim.pin): it stays there whatever is changed about the body later. Default: yes in the project of a film',
  );

export type TargetWords = { [K in keyof typeof targetSchema]: z.output<(typeof targetSchema)[K]> };

export const targetOf = (p: Partial<TargetWords>): ReachFor => ({
  object: p.object,
  actor: p.who,
  part: p.part,
  side: p.side,
  point: p.point as Vec3 | undefined,
  at: p.at,
});

export function requirePerson(ctx: OperatorContext, ref: string): ActorMeta {
  const meta = requireActor(ctx.doc, ref);
  if (!HUMANOID_KINDS.includes(meta.kind as ActorKind))
    throw new OperatorError(`'${meta.name}' goes on four legs: it has no hands`, 'INVALID_PARAMS');
  return meta;
}

export const reached = (r: ReachResult) => ({
  hands: r.hands,
  ...(r.lean_deg ? { leans_deg: r.lean_deg } : {}),
  ...(r.stand ? { stand_at: r.stand.at, stand_facing_deg: r.stand.facing_deg } : {}),
});

export function registerReachOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'anim.reach',
      label: 'Reach',
      description:
        "Brings a person's hand to a thing, a point or somebody (touch, grab, hold, press), over whatever they do (stand, sit, walk): there at `frame`, held until `until`, then back. The hand closes round bars and handles and lies flat on surfaces, follows what moves, and the back bends when the arm is too short. Says how many metres were missing, and where to stand then. For clips whose hands do something at the place (tap_glass, shake_lever, turn_wheel, push, pull, pick_up, put_down) use action.apply with `reach`.",
      category: 'Animation',
      schema: z.object({
        actor: z.string().describe('Actor or character (name or id)'),
        hand: z
          .enum(['auto', 'left', 'right', 'both'])
          .default('auto')
          .describe("'auto': the one on the side of the thing"),
        ...targetSchema,
        go_there: goThere,
        frame: wholeFrame.optional().describe('Frame the hand is there (default: the current one)'),
        until: wholeFrame.optional().describe('Frame it lets go (default: 0.6 s later)'),
        come: z
          .number()
          .int()
          .min(2)
          .max(480)
          .optional()
          .describe('Frames for the way there (default: what the distance takes)'),
        go: z.number().int().min(2).max(480).optional().describe('Frames for the way back'),
        touch: z
          .enum(['auto', 'palm', 'fingertips'])
          .default('auto')
          .describe(
            "'auto': grips what a hand can close round, else lies on it; 'fingertips': presses, points on it",
          ),
        shape: z
          .enum(HAND_SHAPE_NAMES)
          .optional()
          .describe('Fingers of film characters (default: what fits)'),
        look: z.number().min(0).max(1).default(0.7).describe('How far the head turns to it; 0: it does not'),
        pin: pinParam,
      }),
      execute: (ctx, p) => {
        const meta = requirePerson(ctx, p.actor);
        const w = new Warnings(ctx);
        const start = p.frame ?? Math.round(ctx.state.frame);
        const went = p.go_there
          ? goToReach(ctx.doc, meta.id, targetOf(p), {
              frame: start,
              hand: p.hand,
              grip: p.touch === 'auto',
            })
          : null;
        // it is there as long after the walk as it was to be after `frame`
        const later = went ? went.frame + (p.come ?? Math.round(0.6 * ctx.doc.getScene().fps)) - start : 0;
        const r = reachWithHand(ctx.doc, meta.id, {
          ...targetOf(p),
          hand: p.hand,
          frame: start + later,
          until: p.until === undefined ? undefined : p.until + later,
          come: p.come,
          go: p.go,
          touch: p.touch,
          shape: p.shape,
          lean: p.lean,
          look: p.look,
          pin: p.pin ?? isFilm(ctx.doc),
        });
        r.warnings.forEach((x) => w.add(x));
        return {
          actor: r.actor,
          frame_start: r.frames[0],
          frame_end: r.frames[1],
          ...(went ? { goes: went } : {}),
          ...reached(r),
          as: r.as,
          keys: r.keys,
          ...(r.strip ? { strip: r.strip } : {}),
          ...(r.pins ? { pins: r.pins } : {}),
          ...w.result,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'action.together',
      label: 'Act Together',
      description:
        'Has two people do something with each other: the first walks up to the second, who turns to them; they stop at the distance their bodies ask for, and the hands of each go to where the other really is, whatever their heights. hug (a grown-up kneels down to a child), shoulder (a hand on it), arm_around (side by side), hand_in_hand (goes on while both walk side by side), handshake, high_five, give (a thing from hand to hand). Tells the frames while they touch, where both stand, and how many metres a hand was short.',
      category: 'Animation',
      schema: z.object({
        who: z
          .array(z.string().min(1))
          .length(2)
          .describe('The two, by name or id: who does it and comes, then who it is done with'),
        what: z.enum(TOGETHER).describe('What they do'),
        frame: wholeFrame.optional().describe('Frame it begins, the walk included (default: current)'),
        until: wholeFrame
          .optional()
          .describe('Frame until which they hold each other or the hand stays (default: about 2 s of touch)'),
        approach: z
          .enum(['first', 'none'])
          .default('first')
          .describe("'first': the first one walks to the other; 'none': both stay where they are and go"),
        kneel: z
          .enum(['auto', 'yes', 'no'])
          .default('auto')
          .describe('hug: the taller one goes down on the knees (auto: for somebody a quarter smaller)'),
        object: z.string().min(1).optional().describe('give: the thing, which the first one has in the hand'),
        pin: pinParam,
      }),
      execute: (ctx, p) => {
        const [a, b] = p.who.map((x) => requirePerson(ctx, x));
        const w = new Warnings(ctx);
        const r = actTogether(ctx.doc, a.id, b.id, {
          what: p.what,
          frame: p.frame ?? Math.round(ctx.state.frame),
          until: p.until,
          approach: p.approach,
          kneel: p.kneel,
          object: p.object,
          pin: p.pin ?? isFilm(ctx.doc),
        });
        r.warnings.forEach((x) => w.add(x));
        const { warnings: _w, frames, touch, ...rest } = r;
        return {
          ...rest,
          frame_start: frames[0],
          touch_start: touch[0],
          touch_end: touch[1],
          frame_end: frames[1],
          ...w.result,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'action.door',
      label: 'Open Door',
      description:
        "Somebody opens or closes a door with a hand: goes up to it, lays the hand on it beside its free edge, takes it along as far as the arm goes and lets it swing on. The door is any object that hangs on its own Z axis: the prop door_leaf, 'Tower Door' of a coast, a gate whose origin is at its hinge. Tells when it moves and a place behind it to go on to (desk.actor_move).",
      category: 'Animation',
      schema: z.object({
        actor: z.string().describe('Actor or character (name or id)'),
        door: z.string().min(1).describe('The leaf of the door, by name or id'),
        to: z
          .enum(['open', 'closed'])
          .default('open')
          .describe("'closed': back to where it was before its first key"),
        frame: wholeFrame.optional().describe('Frame it begins, the walk included (default: current)'),
        angle: z.number().min(5).max(175).default(80).describe('How far it opens, degrees from closed'),
        swing: z
          .enum(['push', 'pull'])
          .default('push')
          .describe("Opens away from the actor ('push') or towards them ('pull', they stand aside)"),
        hand: z.enum(['left', 'right']).optional().describe('Default: the one beside the free edge'),
        go_there: z.boolean().default(true).describe('Walk to it first; false: from where they stand'),
        seconds: z.number().min(0.3).max(12).default(1.7).describe('Time the door takes (s)'),
      }),
      execute: (ctx, p) => {
        const actor = requirePerson(ctx, p.actor);
        const w = new Warnings(ctx);
        const r = openDoor(ctx.doc, actor.id, p.door, {
          frame: p.frame ?? Math.round(ctx.state.frame),
          to: p.to,
          angle: p.angle,
          swing: p.swing,
          hand: p.hand,
          goThere: p.go_there,
          seconds: p.seconds,
        });
        r.warnings.forEach((x) => w.add(x));
        return {
          actor: actor.name,
          door: r.door,
          from_deg: r.opens_deg[0],
          to_deg: r.opens_deg[1],
          door_start: r.frames[0],
          door_end: r.frames[1],
          frame_end: r.reach.frames[1],
          stands: r.stand,
          behind_it: r.through,
          ...reached(r.reach),
          ...w.result,
        };
      },
    }),
  );
}
