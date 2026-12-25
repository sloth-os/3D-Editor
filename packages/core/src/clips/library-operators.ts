import { z } from 'zod';
import type { Vec3 } from '../math/types';
import type { ObjectData } from '../doc/types';
import { poseBoneOfPath } from '../armature/edit';
import { FrameState } from '../eval/frame-state';
import { OperatorError, type OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { HUMANOID_KINDS, type ActorKind } from '../desk/characters/types';
import { requireActor, type ActorMeta } from '../desk/characters/rig';
import { refreshAttached } from '../desk/characters';
import { actBody } from './act/body';
import {
  applyClip,
  clipFrames,
  mirrorClip,
  writeValues,
  type AppliedClip,
  type ApplyClipOptions,
} from './act/apply';
import { applyClipAt, goToReach } from './act/hands';
import { jumpClip } from './act/jump';
import type { HumanClip } from './act/types';
import {
  ANIMAL_CLIPS,
  HUMAN_CLIPS,
  animalClip,
  animalClipsForVerb,
  clipsForVerb,
  libraryClip,
  searchAnimalClips,
  searchClips,
} from './library';
import { applyAnimalClip, type AnimalClip } from './act/animals';
import { chainsOf, FOLLOW_KINDS, FOLLOW_PROP, followThrough, type FollowChain } from './follow';
import { groundFeet } from './ground';
import { findObject, frameNumber, objectRef, round3, Warnings } from './lookup';
import { applyMotion, MOTION_PRESETS, MOTIONS } from './motion';
import { goThere, reached, targetOf, targetSchema } from './reach-operators';

/*
 * Operators of the motion library and of life (docs/film-animation.md, "The motion library", "Life"):
 * action.library, action.apply, anim.jump, anim.ground, anim.follow_through, anim.overlap, anim.motion.
 */

const actorParam = z.string().describe('Actor or character (name or id)');
const degrees = (v: number) => Math.round((v * 180) / Math.PI);
const round = (v: Readonly<Vec3>): Vec3 => [round3(v[0]), round3(v[1]), round3(v[2])];

/** The clip asked for; an unknown name is answered with clips that may be meant. */
function requireClip<T extends { id: string }>(
  name: string,
  who: string,
  find: (id: string) => T | undefined,
  verb: (v: string) => T[],
  search: (v: string) => T[],
): T {
  const id = name
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const c = find(id);
  if (c) return c;
  const near = [...new Set([...verb(name.replace(/_/g, ' ')), ...search(name)])].slice(0, 6).map((x) => x.id);
  throw new OperatorError(
    `The library has no clip '${name}' for ${who}${near.length ? `: ${near.join(', ')} come near` : ''}; action.library lists all of them`,
    'NOT_FOUND',
  );
}

const isPerson = (meta: ActorMeta): boolean => HUMANOID_KINDS.includes(meta.kind as ActorKind);

function humanActor(ctx: OperatorContext, ref: string): ActorMeta {
  const meta = requireActor(ctx.doc, ref);
  if (!isPerson(meta))
    throw new OperatorError(
      `'${meta.name}' goes on four legs: 'hop_up' of action.apply is an animal's jump`,
      'INVALID_PARAMS',
    );
  return meta;
}

const describeAnimal = (c: AnimalClip, fps: number) => ({
  clip: c.id,
  about: c.about,
  seconds: c.seconds,
  frames: clipFrames(c, fps),
  loop: !!c.loop,
  begins: c.from ?? 'stand',
  ends: c.to ?? 'stand',
  verbs: c.verbs,
  tags: c.tags,
  ...(c.holdAt !== undefined ? { can_hold: true } : {}),
  ...(c.hits?.length ? { hits: c.hits.map((h) => ({ frame: Math.round(h.t * fps), what: h.what })) } : {}),
});

const describe = (c: HumanClip, fps: number) => ({
  clip: c.id,
  about: c.about,
  group: c.group,
  seconds: c.seconds,
  frames: clipFrames(c, fps),
  loop: !!c.loop,
  begins: c.from ?? 'stand',
  ends: c.to ?? 'stand',
  verbs: c.verbs,
  tags: c.tags,
  ...(c.travel ? { travels: c.travel } : {}),
  ...(c.holdAt !== undefined ? { can_hold: true } : {}),
  ...(c.keeps ? { stays: true } : {}),
  ...(c.contacts?.length
    ? {
        contacts: c.contacts.map((k) => ({
          hand: k.hand === 'L' ? 'left' : 'right',
          frame: Math.round(k.t * fps),
          ...(k.to === undefined ? {} : { until: Math.round(k.to * fps) }),
        })),
      }
    : {}),
  ...(c.hits?.length ? { hits: c.hits.map((h) => ({ frame: Math.round(h.t * fps), what: h.what })) } : {}),
});

const applied = (r: AppliedClip, w: Warnings) => ({
  clip: r.clip,
  actor: r.actor,
  frame_start: r.frames[0],
  frame_end: r.frames[1],
  layer: r.layer,
  as: r.as,
  bones: r.bones.length,
  keys: r.keys,
  face: r.face,
  ...(r.strip ? { strip: r.strip } : {}),
  ...(r.carried ? { stands_at: round(r.carried) } : {}),
  ...(r.hits.length ? { hits: r.hits.slice(0, 200) } : {}),
  ...w.result,
});

const chainSchema = z.array(
  z.object({
    name: z.string().min(1).optional(),
    bones: z.array(z.string().min(1)).min(1).max(100),
    stiffness: z.number().positive().max(20).optional(),
    damping: z.number().min(0).max(3).optional(),
    limit: z.number().min(1).max(180).optional(),
  }),
);

/** The chains an object lists in its `follow` property. */
export function parseFollow(json: string): FollowChain[] {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    v = null;
  }
  const r = chainSchema.safeParse(v);
  if (!r.success)
    throw new OperatorError(
      `The '${FOLLOW_PROP}' property is not a list of chains ([{"name", "bones": [], "stiffness", "damping"}])`,
      'INVALID_PARAMS',
    );
  return r.data.map((c) => ({
    name: c.name ?? c.bones[0],
    bones: c.bones,
    stiffness: c.stiffness ?? 1.7,
    damping: c.damping ?? 0.35,
    ...(c.limit ? { limit: c.limit } : {}),
  }));
}

function rangeOf(ctx: OperatorContext, from?: number, to?: number): [number, number] {
  const s = ctx.doc.getScene();
  const a = Math.round(from ?? s.frame_start);
  const b = Math.round(to ?? s.frame_end);
  if (b <= a) throw new OperatorError(`'to' (${b}) must lie after 'from' (${a})`, 'INVALID_PARAMS');
  if (b - a > 14_400)
    throw new OperatorError(
      `${b - a} frames are more than one call takes (14400): name a shorter range`,
      'INVALID_PARAMS',
    );
  return [a, b];
}

export function registerLibraryOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'action.library',
      label: 'Motion Library',
      description:
        "Lists the library's clips for people, or for animals on four legs: what each shows, its length in frames, the verbs and tags it stands for, how it begins and ends (stand, sit, kneel, ground, lie), and the frames at which something is heard. action.apply plays them.",
      undo: false,
      category: 'Animation',
      schema: z.object({
        who: z
          .enum(['person', 'animal'])
          .default('person')
          .describe('Clips for people, or for animals on four legs'),
        search: z.string().max(200).optional().describe("Words that must all be found: 'joy loop', 'lamp'"),
        verb: z
          .string()
          .max(60)
          .optional()
          .describe("Clips that act this verb out, best first: 'begs', 'sat down'"),
        group: z
          .enum(['idle', 'talk', 'gesture', 'feeling', 'stance', 'action', 'reaction', 'move', 'dance'])
          .optional()
          .describe('Only clips of this group'),
      }),
      execute: (ctx, p) => {
        const rate = ctx.doc.getScene().fps;
        if (p.who === 'animal') {
          if (p.group)
            throw new OperatorError(
              "The clips for animals have no groups: leave 'group' out",
              'INVALID_PARAMS',
            );
          let beasts: readonly AnimalClip[] = p.verb ? animalClipsForVerb(p.verb) : ANIMAL_CLIPS;
          if (p.search) {
            const found = new Set(searchAnimalClips(p.search));
            beasts = beasts.filter((c) => found.has(c));
          }
          return { clips: beasts.map((c) => describeAnimal(c, rate)), total: ANIMAL_CLIPS.length };
        }
        let list: readonly HumanClip[] = HUMAN_CLIPS;
        if (p.verb) list = clipsForVerb(p.verb);
        if (p.search) {
          const found = new Set(searchClips(p.search));
          list = list.filter((c) => found.has(c));
        }
        if (p.group) list = list.filter((c) => c.group === p.group);
        return { clips: list.map((c) => describe(c, rate)), total: HUMAN_CLIPS.length };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'action.apply',
      label: 'Act a Clip',
      description:
        'Has a person, or an animal on four legs, act a clip of the library (action.library): solved for the body the figure has, blended in from the pose it is in, with its face. Gestures go back to what the figure did before; sit_down, kneel and the like stay. Clips that go somewhere carry the figure along.',
      category: 'Animation',
      schema: z.object({
        actor: actorParam,
        clip: z.string().min(1).describe("Clip of the library: 'wave', 'sit_down', 'laugh' …"),
        frame: frameNumber.int().optional().describe('Frame it begins (default: the current one)'),
        speed: z.number().min(0.1).max(5).default(1).describe('2: twice as fast'),
        repeat: z.number().min(0.1).max(500).optional().describe('Loops: how many rounds'),
        until: frameNumber.int().optional().describe('Loops: up to this frame'),
        hold: z
          .number()
          .int()
          .min(0)
          .max(10_000)
          .optional()
          .describe("Frames to stay longer at the clip's height (hug, plead, point …), breathing on"),
        layer: z
          .enum(['auto', 'full', 'upper', 'lower'])
          .default('auto')
          .describe(
            "'upper': back, head and arms over what the legs do; 'lower': hips and legs under what the arms do; 'auto': upper when the figure walks or sits, else full",
          ),
        mirror: z.boolean().default(false).describe('Left and right exchanged'),
        blend_in: z
          .number()
          .int()
          .min(0)
          .max(240)
          .optional()
          .describe('Frames to come in (a quarter second)'),
        blend_out: z
          .number()
          .int()
          .min(0)
          .max(240)
          .optional()
          .describe('Frames to go back (a quarter second)'),
        as: z
          .enum(['keys', 'strip'])
          .default('keys')
          .describe("'keys' on the figure, or a 'strip' on its tracks that can be moved and mixed"),
        strength: z.number().min(0).max(2).default(1).describe('Size of what back, head and hips do'),
        face: z.boolean().default(true).describe('The face acts too (characters with a face)'),
        seat: z
          .number()
          .min(0.05)
          .max(3)
          .optional()
          .describe('Height of the seat, metres, for clips that sit'),
        travel: z.number().min(0).max(50).optional().describe('Metres to go, for clips that go somewhere'),
        reach: z
          .object({
            hand: z
              .enum(['auto', 'left', 'right'])
              .default('auto')
              .describe('Only this hand of the clip goes there (default: all that take hold of something)'),
            ...targetSchema,
            go_there: goThere,
            turn: z
              .number()
              .min(-160)
              .max(160)
              .optional()
              .describe(
                'turn_wheel: degrees the wheel goes over to each side, first to its left (default 62); a wheel with keys of its own takes the hands along',
              ),
          })
          .optional()
          .describe(
            'Where the hands go in clips that take hold of something (contacts in action.library): the lever, the pane, the wheel',
          ),
      }),
      execute: (ctx, p) => {
        const meta = requireActor(ctx.doc, p.actor);
        const { actor: _actor, clip, frame, reach, ...rest } = p;
        const w = new Warnings(ctx);
        const start = frame ?? Math.round(ctx.state.frame);
        if (!isPerson(meta)) {
          if (p.as === 'strip')
            throw new OperatorError(
              "Clips of animals are written as keys: leave 'as' out, nla.push_down makes a strip of them afterwards",
              'INVALID_PARAMS',
            );
          if (reach)
            throw new OperatorError(`${meta.name} has no hands: leave 'reach' out`, 'INVALID_PARAMS');
          const extra = (['seat', 'travel'] as const).find((k) => p[k] !== undefined);
          if (extra) w.add(`'${extra}' is for people and does nothing for ${meta.name}`);
          const def = requireClip(clip, 'animals', animalClip, animalClipsForVerb, searchAnimalClips);
          const a = applyAnimalClip(ctx.doc, meta, def, { ...rest, frame: start });
          a.warnings.forEach((x) => w.add(x));
          return {
            clip: def.id,
            actor: meta.name,
            frame_start: a.frames[0],
            frame_end: a.frames[1],
            layer: a.layer,
            as: 'keys',
            bones: a.bones.length,
            keys: a.keys,
            ...(a.hits.length ? { hits: a.hits.slice(0, 200) } : {}),
            ...w.result,
          };
        }
        const def = requireClip(clip, 'people', libraryClip, clipsForVerb, searchClips);
        const how = { ...(rest as Partial<ApplyClipOptions>), frame: start };
        if (!reach) {
          const r = applyClip(ctx.doc, meta.id, def, how);
          r.warnings.forEach((x) => w.add(x));
          return applied(r, w);
        }
        const hands = new Set((p.mirror ? mirrorClip(def) : def).contacts?.map((k) => k.hand));
        const went =
          reach.go_there && hands.size
            ? goToReach(ctx.doc, meta.id, targetOf(reach), {
                frame: start,
                hand:
                  reach.hand !== 'auto'
                    ? reach.hand
                    : hands.size > 1
                      ? 'both'
                      : hands.has('L')
                        ? 'left'
                        : 'right',
                grip: !!def.contacts?.some((k) => k.how === 'grip'),
              })
            : null;
        if (went) how.frame = went.frame;
        const r = applyClipAt(ctx.doc, meta.id, def, how, {
          ...targetOf(reach),
          hand: reach.hand,
          lean: reach.lean,
          turn: reach.turn,
        });
        r.warnings.forEach((x) => w.add(x));
        return {
          ...applied(r, w),
          ...(went ? { goes: went } : {}),
          reach: { ...reached(r.reach), ...(r.turned ? { turns_the_wheel: true } : {}) },
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.jump',
      label: 'Jump',
      description:
        'Has a person jump to a point: turns to it, gathers in the knees, flies as long as gravity asks for the height, lands in the knees and stands. Also up onto something or down from it.',
      category: 'Animation',
      schema: z.object({
        actor: actorParam,
        to: z
          .array(z.number())
          .min(2)
          .max(3)
          .optional()
          .describe('Where it lands, [x, y] or [x, y, z]; without it on the spot'),
        height: z.number().min(0.03).max(5).default(0.35).describe('How high the body rises, metres'),
        frame: frameNumber.int().optional().describe('Frame it begins to gather (default: the current one)'),
        turn: z.boolean().default(true).describe('Turn to the point while gathering'),
        face: z.boolean().default(true).describe('The face acts too'),
      }),
      execute: (ctx, p) => {
        const meta = humanActor(ctx, p.actor);
        const doc = ctx.doc;
        const frame = p.frame ?? Math.round(ctx.state.frame);
        const w = new Warnings(ctx);
        const fps = doc.getScene().fps;
        const o = new FrameState(doc, frame).get<ObjectData>('object', meta.id) ?? doc.getObject(meta.id)!;
        const to: Vec3 = p.to ? [p.to[0], p.to[1], p.to[2] ?? o.location[2]] : ([...o.location] as Vec3);
        const d: Vec3 = [to[0] - o.location[0], to[1] - o.location[1], to[2] - o.location[2]];
        const far = Math.hypot(d[0], d[1]);
        const scale = Math.abs(o.scale[0]) || 1;
        if (o.parent) w.add(`'${meta.name}' has a parent: 'to' counts in the parent's space`);
        if (d[2] > 0.9 * p.height)
          throw new OperatorError(
            `A jump of ${p.height} m does not reach ${round3(d[2])} m up: raise 'height' above ${round3(d[2] / 0.9)}`,
            'INVALID_PARAMS',
          );
        // the arc over the straight line from start to landing, so that the highest point is `height`
        const mid = p.height - d[2] / 2;
        const arc = (mid + Math.sqrt(Math.max(0, mid * mid - (d[2] * d[2]) / 4))) / 2;
        const arm = doc.getArmature(meta.armature);
        if (!arm) throw new OperatorError(`'${meta.name}' has no armature data`, 'FAILED');
        const leg = actBody(meta, arm).legLen;
        const clip = jumpClip(libraryClip('jump')!, arc / scale, leg);
        const [off, land] = clip.hits!.map((h) => Math.round(h.t * fps));
        const speed = far / ((land - off) / fps);
        if (speed > 6 * scale * Math.max(0.6, meta.height / 1.7))
          w.add(
            `${meta.name} flies at ${round3(speed)} m/s, faster than a leap: more 'height' gives it time for ${round3(far)} m`,
          );
        const back = far < 1e-3 || p.turn;
        // turned to the point before it takes off
        let yaw = o.rotation_euler[2];
        if (far > 1e-3) {
          const want = Math.atan2(d[0], -d[1]);
          const turn = Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw));
          if (p.turn && Math.abs(turn) > 0.01) {
            const n = Math.max(2, off - 1);
            writeValues(
              doc,
              { target_id: meta.id, path: 'rotation_euler', index: 2 },
              frame,
              Array.from({ length: n + 1 }, (_v, i) => {
                const u = i / n;
                return yaw + turn * u * u * (3 - 2 * u);
              }),
              0.002,
            );
            yaw += turn;
          }
        }
        const r = applyClip(doc, meta.id, clip, { frame, travel: 0, layer: 'full', face: p.face });
        // over the ground at an even speed while it flies
        const total = r.frames[1] - r.frames[0];
        const way = (i: number) => Math.max(0, Math.min(1, (i - off) / Math.max(1, land - off)));
        for (let k = 0; k < 3; k++)
          if (Math.abs(d[k]) > 1e-6) {
            const values = Array.from({ length: total + 1 }, (_v, i) => o.location[k] + d[k] * way(i));
            r.keys += writeValues(
              doc,
              { target_id: meta.id, path: 'location', index: k },
              frame,
              values,
              0.001,
            );
          }
        if (!back) w.add(`${meta.name} jumps without turning to the point`);
        refreshAttached(doc, meta.id);
        r.warnings.forEach((x) => w.add(x));
        r.carried = to;
        return { ...applied(r, w), takes_off: frame + off, lands: frame + land, distance: round3(far) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.ground',
      label: 'Feet on the Ground',
      description:
        'Repairs feet that slide or sink after clips were blended or layered: finds where each foot stands, holds it there and lifts it out of the ground, the knee follows. Writes keys on the leg bones.',
      category: 'Animation',
      schema: z.object({
        actor: z.string().describe('Actor, character or animal of the desk (name or id)'),
        from: frameNumber.int().optional().describe('First frame (the scene)'),
        to: frameNumber.int().optional().describe('Last frame (the scene)'),
        ground: z.number().optional().describe("Height of the ground (the figure's own origin)"),
        hold: z
          .boolean()
          .default(true)
          .describe('Hold standing feet in place; false: only lift sinking ones'),
        slide: z
          .number()
          .min(0.05)
          .max(5)
          .default(0.9)
          .describe('Fastest a foot slides and still counts as standing, m/s'),
        ease: z
          .number()
          .int()
          .min(0)
          .max(24)
          .default(4)
          .describe('Frames in which the repair comes and goes'),
      }),
      execute: (ctx, p) => {
        const meta = requireActor(ctx.doc, p.actor);
        const [from, to] = rangeOf(ctx, p.from, p.to);
        const r = groundFeet(ctx.doc, meta, {
          from,
          to,
          ground: p.ground,
          hold: p.hold,
          slide: p.slide,
          ease: p.ease,
        });
        const w = new Warnings(ctx);
        if (r.legs.every((l) => !l.stands.length))
          w.add(`No foot of '${meta.name}' stands between ${from} and ${to}: check 'ground' and 'slide'`);
        if (r.keys) refreshAttached(ctx.doc, meta.id);
        return {
          actor: meta.name,
          from,
          to,
          keys: r.keys,
          feet: r.legs.map((l) => ({
            foot: l.foot,
            stands: l.stands.slice(0, 100),
            slid: round3(l.slid),
            sunk: round3(l.sunk),
          })),
          ...w.result,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.follow_through',
      label: 'Follow-through',
      description:
        "Lets what hangs on a figure swing after it: tails, ears, hair, capes, scarves, antennas. Damped springs on chains of bones, bumping into the body, as one clip on a track of its own. Running it again replaces it. Chains come from 'bones', from the object's 'follow' property, or from names of bones " +
        `(${Object.keys(FOLLOW_KINDS).join(', ')}).`,
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        chains: z
          .array(z.string())
          .max(100)
          .optional()
          .describe('Only these chains (names, or how they begin)'),
        bones: z
          .array(z.string())
          .max(100)
          .optional()
          .describe('One chain of bones, from its root to its tip'),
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
        gravity: z
          .number()
          .min(0)
          .max(3)
          .default(0.5)
          .describe('How much it hangs down when the figure bends'),
        wind: z
          .tuple([z.number(), z.number(), z.number()])
          .default([0, 0, 0])
          .describe('Wind, m/s, world [x, y, z]'),
        limit: z.number().min(1).max(120).default(45).describe('Most degrees a bone leaves its pose'),
        collide: z
          .boolean()
          .default(true)
          .describe("Stay out of the body (the desk's actors and characters)"),
        from: frameNumber.int().optional().describe('First frame (the scene)'),
        to: frameNumber.int().optional().describe('Last frame (the scene)'),
      }),
      execute: (ctx, p) => {
        const o = findObject(ctx, p.object);
        const arm = o.type === 'ARMATURE' && o.data ? ctx.doc.getArmature(o.data) : null;
        if (!arm)
          throw new OperatorError(
            `'${o.name}' is not an armature: chains are made of bones`,
            'INVALID_PARAMS',
          );
        const chains = chainsOf(o, arm, p, parseFollow);
        if (!chains.length)
          throw new OperatorError(
            `'${o.name}' has no bones named like something that hangs (tail, ear, hair, cape …): give 'bones', or list chains in its '${FOLLOW_PROP}' property`,
            'INVALID_PARAMS',
          );
        const [from, to] = rangeOf(ctx, p.from, p.to);
        const r = followThrough(ctx.doc, o, chains, {
          from,
          to,
          gravity: p.gravity,
          wind: p.wind,
          limit: (p.limit * Math.PI) / 180,
          collide: p.collide,
        });
        const w = new Warnings(ctx);
        r.warnings.forEach((x) => w.add(x));
        if (r.swing < 0.01)
          w.add(
            `Nothing of '${o.name}' swings: it does not move between ${from} and ${to}; animate it first, then run this again`,
          );
        return {
          object: o.name,
          from,
          to,
          chains: chains.map((c) => ({
            name: c.name,
            bones: c.bones,
            stiffness: c.stiffness,
            damping: c.damping,
          })),
          track: r.track,
          strip: r.strip,
          replaced: r.replaced,
          widest_swing: degrees(r.swing),
          ...w.result,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.overlap',
      label: 'Overlap',
      description:
        'Lets bones move one after the other: the keys of each bone of a list come a little later than those of the one before it, so that a wave runs through an arm, a back or a tail.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        bones: z.array(z.string()).min(1).max(100).describe('Bones from the one that leads to the last'),
        delay: z
          .number()
          .min(-24)
          .max(24)
          .default(2)
          .describe('Frames each bone comes after the one before it'),
        first: z.boolean().default(false).describe('Also delay the first bone'),
        from: frameNumber.optional().describe('Only keys from here on'),
        to: frameNumber.optional().describe('Only keys up to here'),
      }),
      execute: (ctx, p) => {
        const o = findObject(ctx, p.object);
        if (o.type !== 'ARMATURE') throw new OperatorError(`'${o.name}' has no bones`, 'INVALID_PARAMS');
        const w = new Warnings(ctx);
        const curves = ctx.doc.listFCurves(o.id);
        const out: { bone: string; delay: number; keys: number }[] = [];
        const lo = p.from ?? -Infinity;
        const hi = p.to ?? Infinity;
        p.bones.forEach((bone, i) => {
          if (!o.pose.bones[bone]) throw new OperatorError(`'${o.name}' has no bone '${bone}'`, 'NOT_FOUND');
          const delay = p.delay * (i + (p.first ? 1 : 0));
          let keys = 0;
          for (const fc of curves) {
            if (poseBoneOfPath(fc.path) !== bone || !fc.keyframes.length) continue;
            const inside = fc.keyframes.filter((k) => k.frame >= lo && k.frame <= hi);
            keys += inside.length;
            if (!delay || !inside.length) continue;
            // keys outside the range stay; what is pushed onto them gives way
            const outside = fc.keyframes.filter((k) => k.frame < lo || k.frame > hi);
            const moved = inside.map((k) => ({ ...k, frame: k.frame + delay }));
            const next = Math.min(Infinity, ...outside.filter((k) => k.frame > hi).map((k) => k.frame));
            const before = Math.max(-Infinity, ...outside.filter((k) => k.frame < lo).map((k) => k.frame));
            const kept = moved.filter((k) => k.frame < next - 1e-3 && k.frame > before + 1e-3);
            ctx.doc.setFCurve({ ...fc, keyframes: [...outside, ...kept].sort((a, b) => a.frame - b.frame) });
          }
          if (!keys && delay)
            w.add(`'${bone}' has no keys${(p.from ?? p.to) ? ' in the range' : ''}: it does not move later`);
          out.push({ bone, delay, keys });
        });
        if (out.every((b) => !b.keys))
          throw new OperatorError(
            `None of these bones of '${o.name}' has keys: key them first, or put the clip on it as keys (nla.bake)`,
            'INVALID_PARAMS',
          );
        return { object: o.name, bones: out, ...w.result };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.motion',
      label: 'Motion for Props',
      description:
        'Gives an object a ready movement with weight: ' +
        MOTION_PRESETS.map((k) => `${k} (${MOTIONS[k].about})`).join('; ') +
        '. Squash and stretch keep its volume. Returns the frames at which it hits something, for sounds.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        preset: z.enum(MOTION_PRESETS).describe('The movement'),
        frame: frameNumber.int().optional().describe('Frame it begins (default: the current one)'),
        length: z
          .number()
          .int()
          .min(2)
          .max(14_400)
          .optional()
          .describe('Frames it takes (as gravity or its size asks)'),
        amount: z
          .number()
          .min(0)
          .max(3600)
          .optional()
          .describe(
            'Its size: metres for bounce, hop, drop, float, shake; degrees for wobble, pendulum, spin',
          ),
        times: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('How many bounces, hops, swings or turns'),
        squash: z.number().min(0).max(1.5).default(0.5).describe('0: stiff as stone, 1: like jelly'),
        decay: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe('Height or swing left each time: 1 loses nothing'),
        axis: z
          .tuple([z.number(), z.number(), z.number()])
          .optional()
          .describe('Axis it turns about (wobble, pendulum, float, spin)'),
        to: z
          .array(z.number())
          .min(2)
          .max(3)
          .optional()
          .describe('Where hop and roll end, [x, y] or [x, y, z]'),
        path: z.string().optional().describe('Curve that roll follows'),
      }),
      execute: (ctx, p) => {
        const o = findObject(ctx, p.object);
        if (p.axis && Math.hypot(...p.axis) < 1e-6)
          throw new OperatorError("'axis' has no direction", 'INVALID_PARAMS');
        const frame = p.frame ?? Math.round(ctx.state.frame);
        const w = new Warnings(ctx);
        const r = applyMotion(ctx.doc, o, {
          preset: p.preset,
          frame,
          length: p.length,
          amount: p.amount,
          times: p.times,
          squash: p.squash,
          decay: p.decay,
          axis: p.axis,
          to: p.to ? [p.to[0], p.to[1], p.to[2] ?? o.location[2]] : undefined,
          path: p.path,
        });
        r.warnings.forEach((x) => w.add(x));
        return {
          object: o.name,
          preset: p.preset,
          frame_start: r.frames[0],
          frame_end: r.frames[1],
          keys: r.keys,
          ...(r.hits.length ? { hits: r.hits } : {}),
          ...w.result,
        };
      },
    }),
  );
}
