import { z } from 'zod';
import { chainsOf, FOLLOW_KINDS, FOLLOW_PROP, parseFollow } from '../clips/follow';
import type { FollowFigure } from '../clips/follow-sim';
import { followThrough, runThrough, type FollowWish, type FollowWritten } from '../clips/follow-track';
import { findObject, wholeFrame } from '../clips/lookup';
import type { ObjectData } from '../doc/types';
import type { OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { filmBreakdown } from './breakdown';
import { asList, listed, refs, refuse, sceneNumberParam } from './params';
import { sceneCast } from './staging';
import { airOfScene, renewSwings, staleSwings, SWING, swingersOf, swingScene } from './swing';

/* anim.follow_through: what hangs on figures swings after them (docs/film-animation.md, "Follow-through"). */

/** Frames one call takes, over all of its figures. */
const MOST_FRAMES = 14_400;
const MOST_FIGURES = 50;

const round = (v: number, d = 1): number => Math.round(v * 10 ** d) / 10 ** d;

/** What a clip came out as, in numbers somebody can judge who does not see it. */
function report(w: FollowWritten, from: number, to: number, scene?: string) {
  return {
    object: w.object,
    ...(scene === undefined ? {} : { scene }),
    from,
    to,
    chains: w.chains.map((c, i) => {
      const s = w.motion.chains[i];
      return {
        name: c.name,
        bones: c.bones,
        stiffness: c.stiffness,
        damping: c.damping,
        widest_deg: Math.round(s.degrees),
        tip_cm: round(s.metres * 100),
        at_frame: s.frame,
      };
    }),
    track: w.track,
    strip: w.strip,
    replaced: w.replaced,
    widest_swing: Math.round((w.motion.swing * 180) / Math.PI),
    ...(w.motion.began.length ? { begins_anew_at: w.motion.began } : {}),
  };
}

function figureOf(ctx: OperatorContext, o: ObjectData, p: Parameters<typeof chainsOf>[2]): FollowFigure {
  const arm = o.type === 'ARMATURE' && o.data ? ctx.doc.getArmature(o.data) : null;
  if (!arm) return refuse(`'${o.name}' is not an armature: chains are made of bones`);
  const chains = chainsOf(o, arm, p, parseFollow);
  if (!chains.length)
    refuse(
      `'${o.name}' has no bones named like something that hangs (tail, ear, hair, cape …): give 'bones', or list ` +
        `chains in its '${FOLLOW_PROP}' property`,
    );
  return { object: o, arm, chains };
}

const followThroughOperator = defineOperator({
  id: 'anim.follow_through',
  label: 'Follow-through',
  description:
    'Lets what hangs on figures swing after them: tails, ears, hair, capes, scarves, coats, antennas. Damped springs on ' +
    'chains of bones, bumping into the body, the ground, the seat and whoever stands close, as one clip on a track of ' +
    'its own. Running it again replaces it. film.perform does it by itself for the people of a script; with `scenes` ' +
    'this does the same again, with `outdated` only where the movement has changed since. Chains come from `bones`, ' +
    `from the object's '${FOLLOW_PROP}' property, or from names of bones (${Object.keys(FOLLOW_KINDS).join(', ')}).`,
  category: 'Animation',
  schema: z.object({
    object: refs('The armatures (names or ids); may be left out with `scenes` or `outdated`: everybody', MOST_FIGURES)
      .optional(),
    scenes: z
      .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(500)])
      .optional()
      .describe(
        'Script scenes, in place of from and to: each over all of its frames, settled where it begins and wherever ' +
          'somebody jumps to another place, in the wind it has',
      ),
    outdated: z
      .boolean()
      .default(false)
      .describe('true: only makes those anew that no longer fit the movement, as they were asked for'),
    chains: z.array(z.string()).max(100).optional().describe('Only these chains (names, or how they begin)'),
    bones: z.array(z.string()).max(100).optional().describe('One chain of bones, from its root to its tip'),
    stiffness: z
      .number()
      .min(0.2)
      .max(20)
      .optional()
      .describe('Swings a second: 1.5 a pony tail, 3 an antenna (by the name)'),
    damping: z
      .number()
      .min(0)
      .max(3)
      .optional()
      .describe('0.15 swings long, 0.5 heavy cloth, 1 no swing (by the name)'),
    gravity: z.number().min(0).max(3).default(0.5).describe('How much it hangs down when the figure bends'),
    wind: z
      .union([z.literal('SCENE'), z.tuple([z.number(), z.number(), z.number()])])
      .optional()
      .describe(
        'Wind, m/s, world [x, y, z]; SCENE: what blows there (fx.wind, the wind of the set, a light breeze outdoors, ' +
          'none indoors). Default: SCENE with `scenes`, else none',
      ),
    limit: z.number().min(1).max(120).default(45).describe('Most degrees a bone leaves its pose'),
    collide: z
      .boolean()
      .default(true)
      .describe("Stay out of bodies, the ground and the seat (the desk's actors and characters)"),
    from: wholeFrame.optional().describe('First frame (the scene)'),
    to: wholeFrame.optional().describe('Last frame (the scene)'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const objects = p.object === undefined ? [] : asList(p.object).map((n) => findObject(ctx, n));
    const who = objects.length ? new Set(objects.map((o) => o.id)) : undefined;
    const numbers = p.scenes === undefined ? undefined : typeof p.scenes === 'string' ? [p.scenes] : p.scenes;
    if (!who && !numbers && !p.outdated)
      refuse('Say who: `object`, or `scenes` for everybody in script scenes, or `outdated: true` for all that is');
    if ((p.bones ?? p.chains) && (objects.length !== 1 || p.outdated))
      refuse('`bones` and `chains` are of one figure: name one `object`');

    if (p.outdated) {
      const stale = runThrough(staleSwings(doc, { who, scenes: numbers }));
      const swings = runThrough(renewSwings(doc, stale));
      if (!stale.length) ctx.report('INFO', 'Everything that swings fits the movement');
      return {
        outdated: stale.length,
        renewed: swings.map((w) => ({
          object: w.object,
          strip: w.strip,
          widest_swing: Math.round((w.motion.swing * 180) / Math.PI),
          tip_cm: round(100 * Math.max(0, ...w.motion.chains.map((c) => c.metres))),
        })),
      };
    }

    const wish: FollowWish = {
      ...(p.chains ? { chains: p.chains } : {}),
      ...(p.bones ? { bones: p.bones } : {}),
      ...(p.stiffness === undefined ? {} : { stiffness: p.stiffness }),
      ...(p.damping === undefined ? {} : { damping: p.damping }),
      gravity: p.gravity,
      wind: p.wind ?? (numbers ? SWING.wind : [0, 0, 0]),
      limit: p.limit,
      collide: p.collide,
    };
    if (numbers) {
      if (p.from !== undefined || p.to !== undefined)
        refuse('`scenes` says the frames already: leave out from and to, or the scenes');
      if (p.bones ?? p.chains ?? p.stiffness ?? p.damping)
        refuse(
          'With `scenes` every chain swings as it is built: for some chains, or another stiffness, give from and to',
        );
      const all = filmBreakdown(doc).scenes;
      const swings = numbers.flatMap((n) => {
        const scene = all.find((s) => s.number.toUpperCase() === n);
        if (!scene)
          refuse(
            all.length
              ? `The script has no scene ${n}; it has ${listed(all.map((s) => s.number))}`
              : 'The film has no script, so it has no scenes: give from and to',
            'NOT_FOUND',
          );
        for (const o of objects)
          if (!sceneCast(doc, scene!).some((c) => c.actor === o.id))
            ctx.report('WARNING', `'${o.name}' is not in scene ${n}`);
        const r = swingScene(doc, scene!, { who, wish });
        if (!r && !swingersOf(doc, scene!).length)
          ctx.report('INFO', `Nobody in scene ${n} has anything that swings`);
        else if (!r) ctx.report('WARNING', `Scene ${n} has no shots yet, which say when it is`);
        return (r?.swings ?? []).map((w) => report(w, r!.from, r!.to, r!.scene));
      });
      return { swings };
    }

    const range = doc.getScene();
    const from = Math.round(p.from ?? range.frame_start);
    const to = Math.round(p.to ?? range.frame_end);
    if (to <= from) refuse(`'to' (${to}) must lie after 'from' (${from})`);
    if ((to - from) * objects.length > MOST_FRAMES)
      refuse(
        `${to - from} frames${objects.length > 1 ? ` of ${objects.length} figures` : ''} are more than one call takes ` +
          `(${MOST_FRAMES}): name a shorter range`,
      );
    const figures = objects.map((o) => figureOf(ctx, o, p));
    const wind = wish.wind === 'SCENE' ? airOfScene(doc, null) : wish.wind;
    const swings = followThrough(doc, figures, { from, to }, wish, wind);
    for (const w of swings) {
      w.warnings.forEach((x) => ctx.report('WARNING', x));
      if (w.motion.swing < 0.01)
        ctx.report(
          'WARNING',
          `Nothing of '${w.object}' swings: it does not move between ${from} and ${to}; animate it first, then run this again`,
        );
    }
    const out = swings.map((w) => report(w, from, to));
    if (objects.length > 1) return { swings: out };
    return out[0] ?? refuse(`'${objects[0].name}' is not to be seen between ${from} and ${to}`);
  },
});

export function registerSwingOperators(reg: OperatorRegistry): void {
  reg.register(followThroughOperator);
}
