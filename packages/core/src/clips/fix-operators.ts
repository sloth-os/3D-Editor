import { z } from 'zod';
import type { ObjectData, PoseFix } from '../doc/types';
import type { Vec3 } from '../math/types';
import { length3, scale3 } from '../math/vec3';
import type { SceneDoc } from '../doc/scene-doc';
import { heldFrame } from '../eval/frame-state';
import { fixedBones, fixShare, fixWithin } from '../armature/fixes';
import { pinBone, pinWeight } from '../armature/pins';
import { movedMeshes, surfaceKeys } from '../armature/surfaces';
import { getShots } from '../desk/shots';
import { isActor, refreshAttached } from '../desk/characters';
import { CHARACTER_PART_PROP } from '../character/parts';
import { OperatorError, type OperatorContext } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { newId } from '../util/id';
import { findObject, frameNumber, objectRef, Warnings, wholeFrame } from './lookup';
import { partWords, pinsOf } from './pins';
import {
  fixesOf,
  fixName,
  fixSpan,
  fixWithout,
  layFix,
  MOST_FIXES,
  MOST_SET,
  setFixes,
  setHere,
  tidyFix,
  type FixWish,
  type PartMoved,
  usualEases,
} from './fixes';
import {
  keepSurfaces,
  MOST_PLACES,
  MOST_PLACES_KEPT,
  placesOf,
  setSurfaceHere,
  surfaceSize,
  sweepSurfaces,
  withoutSurfaces,
} from './surfaces';

/* anim.fix and its kin: corrections on top of finished motion (docs/film-animation.md, "Corrections"). */

/** Most bones one call changes, and most settings of bones a figure keeps. */
const MOST_BONES = 200;
const MOST_KEPT = 5000;

export const roundTo = (v: number, d = 3): number => Math.round(v * 10 ** d) / 10 ** d || 0;
const inDegrees = (v: Readonly<Vec3>): number => roundTo((length3(v) * 180) / Math.PI, 1);

const frames = (what: string) => z.number().int().min(0).max(1000).describe(what);
/** Three numbers, none of them larger than so much. */
export const vector = (most: number) => z.array(z.number().min(-most).max(most)).length(3);
const numbers = z.tuple([z.number(), z.number(), z.number()]).optional();

/** What a correction does to a bone, where it does most. */
function effectOf(f: PoseFix, bone: string) {
  let [turn, move] = [0, 0];
  let size: Vec3 | null = null;
  for (const k of f.keys) {
    const b = k.bones[bone];
    if (!b) continue;
    turn = Math.max(turn, b.turn ? inDegrees(b.turn) : 0);
    move = Math.max(move, b.move ? length3(b.move) : 0);
    size ??= b.size ?? null;
  }
  return {
    ...(turn ? { turned_deg: turn } : {}),
    ...(move ? { moved_m: roundTo(move) } : {}),
    ...(size ? { size: size.map((v) => roundTo(v)) } : {}),
  };
}

/** The shots that show some of a correction. */
const shotsOf = (doc: SceneDoc, f: PoseFix): string[] =>
  getShots(doc).flatMap((s) => (s.enabled && fixWithin(f, s.frame_start, s.frame_end) ? s.name : []));

/** What a mesh is called among those of its figure. */
export const partName = (o: ObjectData): string => {
  const part = o.custom_props?.[CHARACTER_PART_PROP];
  return typeof part === 'string' && part ? part : o.name;
};

/** What a correction does to the surfaces of meshes: how many places of each it moves, and the farthest (m). */
function surfacesOf(doc: SceneDoc, o: ObjectData, f: PoseFix) {
  if (!f.keys.some((k) => k.surfaces?.length)) return {};
  const all = movedMeshes(doc, o.id).flatMap((m) => {
    const size = surfaceSize(f, m);
    return size ? [[partName(m), { places: size.places, most_m: roundTo(size.most) }] as const] : [];
  });
  return all.length ? { surfaces: Object.fromEntries(all) } : {};
}

/** A correction as the operators tell it. */
export const toldFix = (doc: SceneDoc, o: ObjectData, f: PoseFix) => ({
  name: f.name,
  from: f.from,
  until: f.until,
  ease_in: f.ease_in,
  ease_out: f.ease_out,
  amount: f.amount ?? 1,
  ...(f.mute ? { muted: true } : {}),
  set_at: f.keys.map((k) => roundTo(k.frame)),
  bones: Object.fromEntries(fixedBones(f).map((b) => [b, effectOf(f, b)])),
  ...surfacesOf(doc, o, f),
  shots: shotsOf(doc, f),
});

export function requireArmature(ctx: OperatorContext, ref: string): ObjectData {
  const o = findObject(ctx, ref);
  if (o.type !== 'ARMATURE' || !o.data || !ctx.doc.getArmature(o.data))
    throw new OperatorError(
      `'${o.name}' has no bones: corrections lie on characters and other armatures`,
      'INVALID_PARAMS',
    );
  return o;
}

const partsOf = (w: FixWish): string[] => [
  ...new Set([w.move, w.turn, w.bones].flatMap((x) => Object.keys(x ?? {}))),
];

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The corrections of an armature that are meant: by their names, or all. */
function chosen(o: ObjectData, names: readonly string[] | undefined): readonly PoseFix[] {
  const all = fixesOf(o);
  const unknown = names?.find((n) => !all.some((f) => f.id === n || sameName(f.name, n)));
  if (unknown !== undefined)
    throw new OperatorError(
      `'${o.name}' has no correction '${unknown}'${
        all.length
          ? `; there are ${nameList(
              all.map((f) => f.name),
              20,
            )}`
          : ': anim.fix makes one'
      }`,
      'NOT_FOUND',
    );
  if (!all.length)
    throw new OperatorError(`'${o.name}' has no corrections: anim.fix makes them`, 'NOT_FOUND');
  return names ? all.filter((f) => names.some((n) => f.id === n || sameName(f.name, n))) : all;
}

/** Says what did not come where it was to, and what a pin holds back. */
function warnOf(w: Warnings, o: ObjectData, frame: number, moved: readonly PartMoved[], asked: FixWish) {
  const pins = pinsOf(o).filter((p) => pinWeight(p, frame) > 0);
  for (const m of moved) {
    const pin = pins.find(
      (p) => p.part === m.part || (pinBone(m.part) === m.part && pinBone(p.part) === m.part),
    );
    if (pin) {
      w.add(
        `${o.name}'s ${partWords(m.part)} is pinned at frame ${roundTo(frame)} ('${pin.id}') and stays there: move the pin (anim.pin_update), or take it out`,
      );
      continue;
    }
    const wish = length3(asked.move![m.part]);
    if (m.short <= Math.max(0.01, wish * 0.25)) continue;
    const joint = pinBone(m.part) !== m.part;
    w.add(
      `${o.name}'s ${partWords(m.part)} came ${roundTo(length3(m.by) * 100, 1)} cm and is ${roundTo(m.short * 100, 1)} cm short of where it was to go: ${
        joint
          ? 'it swings round the line between both ends of its limb and goes no farther that way; move the hand or foot, or the body'
          : 'a bone turns about its joint and a limb does not stretch; move what it hangs on too'
      }`,
    );
  }
}

const fixNames = z
  .array(z.string().min(1))
  .min(1)
  .max(MOST_FIXES)
  .optional()
  .describe('Names of corrections (default: all of this armature)');

/** What a call says of a correction itself. */
export const fixAsked = {
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('Name of the correction; one that is there is changed (default: after what it moves)'),
  frame: frameNumber.optional().describe('Frame at which it is right so (default: the current one)'),
  from: wholeFrame
    .optional()
    .describe('First frame it holds in full (default: of the shot; without shots half a second before)'),
  until: wholeFrame.optional().describe('Last frame it holds in full'),
  ease_in: frames('Frames it takes to come before `from` (default: 5, never over a cut)').optional(),
  ease_out: frames('Frames it takes to go after `until` (default: 5, never over a cut)').optional(),
  amount: z.number().min(0).max(2).optional().describe('How much of it counts (default: 1)'),
  throughout: z
    .boolean()
    .default(false)
    .describe(
      'Changes a correction set at several frames by as much at all of them (default: at this frame; at the others it stays)',
    ),
};

type Asked = Partial<Pick<PoseFix, 'name' | 'from' | 'until' | 'ease_in' | 'ease_out' | 'amount'>> & {
  frame?: number;
};

/** The correction a call names, if it is there. */
export const fixNamed = (o: ObjectData, name: string | undefined): PoseFix | undefined =>
  name === undefined ? undefined : fixesOf(o).find((f) => f.id === name || sameName(f.name, name));

/**
 * The correction a call is about, as it is there or a new one, with the times and the amount it asks for, and the frame
 * at which it is to be set. Refuses what could not be seen there.
 */
export function draftFix(
  ctx: OperatorContext,
  o: ObjectData,
  p: Asked,
  newName: () => string,
): { had: PoseFix | undefined; draft: PoseFix; at: number } {
  const name = p.name ?? newName();
  const had = fixNamed(o, name);
  if (!had && fixesOf(o).length >= MOST_FIXES)
    throw new OperatorError(
      `'${o.name}' has ${MOST_FIXES} corrections, more are not kept: take some out (anim.fix_remove)`,
      'FAILED',
    );
  const shown = p.frame ?? ctx.state.frame;
  const usual = had ?? fixSpan(ctx.doc, shown);
  const from = p.from ?? usual.from;
  const until = p.until ?? usual.until;
  if (until < from)
    throw new OperatorError(`'until' (${until}) lies before 'from' (${from})`, 'INVALID_PARAMS');
  if (shown < from || shown > until)
    throw new OperatorError(
      `Frame ${roundTo(shown)} lies outside the frames in which ${had ? `'${had.name}'` : 'it'} holds (${from} to ${until}): give a 'frame' among them, or other frames`,
      'INVALID_PARAMS',
    );
  const eases = had ?? usualEases(ctx.doc, from, until);
  const draft: PoseFix = {
    ...(had ?? { id: newId(), name, keys: [] }),
    from,
    until,
    ease_in: p.ease_in ?? eases.ease_in,
    ease_out: p.ease_out ?? eases.ease_out,
    ...(p.amount === undefined ? {} : { amount: p.amount }),
  };
  if (draft.amount === 1) delete draft.amount;
  // a figure on twos shows its last held pose: that is where it is set
  const at = Math.max(heldFrame(shown, o.anim_step), from);
  if (!fixShare(draft, at))
    throw new OperatorError(
      draft.mute
        ? `'${draft.name}' is muted: nothing of it would be seen (anim.fix_update {"mute": false})`
        : `'${draft.name}' has the amount 0: nothing of it would be seen`,
      'INVALID_PARAMS',
    );
  return { had, draft, at };
}

/**
 * Keeps a changed correction (`had`: as it was; null: nothing is left of it) with the surfaces of meshes that were
 * changed with it, by their objects. Refuses what is too much before it writes anything.
 */
export function keepFix(
  ctx: OperatorContext,
  o: ObjectData,
  had: PoseFix | undefined,
  fix: PoseFix | null,
  surfaces: Readonly<Record<string, Record<string, string>>> = {},
): void {
  const { doc } = ctx;
  if (fix && fix.keys.length > MOST_SET)
    throw new OperatorError(
      `A correction is set at ${MOST_SET} frames at most: make keys of the motion instead (nla.bake)`,
      'FAILED',
    );
  const all = fixesOf(o);
  const next = had ? all.flatMap((f) => (f === had ? (fix ?? []) : f)) : fix ? [...all, fix] : [...all];
  const kept = next.reduce((n, f) => n + f.keys.reduce((m, k) => m + Object.keys(k.bones).length, 0), 0);
  if (kept > MOST_KEPT)
    throw new OperatorError(
      `The corrections of '${o.name}' would set ${kept} bones, more than the ${MOST_KEPT} that are kept: make keys of the motion instead (nla.bake)`,
      'FAILED',
    );
  const meshes = movedMeshes(doc, o.id).flatMap((m) => {
    const now = surfaces[m.id] ?? m.surfaces;
    return now ? [{ m, now }] : [];
  });
  let places = 0;
  for (const { m, now } of meshes)
    for (const id of new Set(next.flatMap((f) => surfaceKeys(f, now).map((k) => k.id)))) {
      const n = placesOf({ [id]: now[id] });
      if (n > MOST_PLACES)
        throw new OperatorError(
          `'${partName(m)}' has ${n} places that move, more than the ${MOST_PLACES} that are kept: work on less of it, or give it fewer vertices`,
          'FAILED',
        );
      places += n;
    }
  if (places > MOST_PLACES_KEPT)
    throw new OperatorError(
      `The surfaces of '${o.name}' would keep ${places} places, more than the ${MOST_PLACES_KEPT} that are kept: take corrections out that are not needed (anim.fix_remove), or give 'throughout' for one shape instead of many`,
      'FAILED',
    );
  setFixes(doc, o.id, next);
  for (const { m, now } of meshes) keepSurfaces(doc, m.id, now, next);
  if (isActor(doc, o.id)) refreshAttached(doc, o.id);
}

const object = objectRef.describe('Character or other armature, by name or id');

export function registerFixOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'anim.fix',
      label: 'Correct on Top',
      description:
        'Corrects finished motion without touching it: for some frames a few bones are moved or turned on top of whatever plays there (acting, motion capture, clips, keys, looks). Shoulders too high through a shot, an elbow that goes through a coat for five frames. Look at the frame, then say what is to be different there: `move` parts by metres, `turn` bones by degrees, or give `bones` as they are to be seen. Holds through the shot unless `from` and `until` say otherwise. The same name again changes that correction at this frame, or, without a change, sets it there too, as it is.',
      category: 'Animation',
      redoable: true,
      schema: z.object({
        object,
        ...fixAsked,
        move: z
          .record(z.string().min(1), vector(10))
          .optional()
          .describe(
            "Part → [x, y, z]: metres from where it is, in the figure's own space (x to its left, y backwards, z up). A hand or foot takes its limb along, elbow.L, elbow.R, knee.L and knee.R swing round it, hips move the body, other bones are led by their tip",
          ),
        stay: z
          .array(z.string().min(1))
          .max(16)
          .optional()
          .describe('Hands and feet that stay where they are meanwhile (default: the feet)'),
        turn: z
          .record(z.string().min(1), vector(360))
          .optional()
          .describe(
            'Bone → [x, y, z]: degrees about its own axes from how it is (x bends, y twists, z tilts)',
          ),
        bones: z
          .record(z.string().min(1), z.object({ location: numbers, rotation_euler: numbers, scale: numbers }))
          .optional()
          .describe('Bone → channels as they are to be seen, in the numbers of pose.transforms_set'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        const o = requireArmature(ctx, p.object);
        const rad = Math.PI / 180;
        const wish: FixWish = {
          ...(p.bones ? { bones: p.bones } : {}),
          ...(p.move ? { move: p.move as Record<string, Vec3> } : {}),
          ...(p.turn
            ? {
                turn: Object.fromEntries(Object.entries(p.turn).map(([b, v]) => [b, scale3(v as Vec3, rad)])),
              }
            : {}),
          ...(p.stay ? { stay: p.stay } : {}),
        };
        const wanted = [p.bones, p.move, p.turn].reduce((n, x) => n + Object.keys(x ?? {}).length, 0);
        const there = fixNamed(o, p.name);
        if (!wanted && !there)
          throw new OperatorError(
            `Say what is to be different: 'move' parts, 'turn' bones, or give 'bones' as they are to be seen${
              p.name === undefined ? '' : ` ('${o.name}' has no correction '${p.name}' yet)`
            }`,
            'INVALID_PARAMS',
          );
        if (wanted > MOST_BONES)
          throw new OperatorError(`At most ${MOST_BONES} bones in one call`, 'INVALID_PARAMS');

        const { had, draft, at } = draftFix(ctx, o, p, () => fixName(o, partsOf(wish)));
        const surfaces: Record<string, Record<string, string>> = {};
        let fix: PoseFix | null;
        let moved: PartMoved[] = [];
        if (wanted) ({ fix, moved } = layFix(doc, o, draft, at, wish, p.throughout));
        else {
          fix = setHere(doc, o, draft, at);
          for (const m of movedMeshes(doc, o.id)) {
            if (!surfaceSize(fix, m)) continue;
            const set = setSurfaceHere(doc.getMesh(m.data!)!, m, fix, at);
            fix = set.fix;
            surfaces[m.id] = set.surfaces;
          }
        }
        const w = new Warnings(ctx);
        warnOf(w, o, at, moved, wish);
        keepFix(ctx, o, had, fix, surfaces);
        if (!fix) {
          if (!had && !w.list.length) w.add(`'${o.name}' is as it is wanted at frame ${roundTo(at)} already`);
          return { object: o.name, fix: null, ...w.result };
        }
        return {
          object: o.name,
          fix: toldFix(doc, o, fix),
          ...(moved.length
            ? { moved_m: Object.fromEntries(moved.map((m) => [m.part, m.by.map((v) => roundTo(v))])) }
            : {}),
          ...w.result,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.fix_update',
      label: 'Change Corrections',
      description:
        'Changes corrections on top of motion (anim.fix) as a whole: the frames in which they hold, how they come and go, how much of them counts, whether they count at all, their name. What they do to the bones stays.',
      category: 'Animation',
      redoable: true,
      schema: z.object({
        object,
        fixes: fixNames,
        from: wholeFrame.optional().describe('New first frame'),
        until: wholeFrame.optional().describe('New last frame'),
        shift: z
          .number()
          .int()
          .min(-1e5)
          .max(1e5)
          .optional()
          .describe('Moves them by so many frames instead, with the frames they were set at'),
        ease_in: frames('Frames to come').optional(),
        ease_out: frames('Frames to go').optional(),
        amount: z.number().min(0).max(2).optional().describe('How much of them counts: 0.5 is half of it'),
        mute: z.boolean().optional().describe('Leaves them out, or counts them again'),
        rename: z.string().trim().min(1).max(100).optional().describe('New name, of one correction'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        const o = requireArmature(ctx, p.object);
        const meant = chosen(o, p.fixes);
        if (p.shift !== undefined && (p.from !== undefined || p.until !== undefined))
          throw new OperatorError("Give 'shift', or 'from' and 'until'", 'INVALID_PARAMS');
        const all = fixesOf(o);
        if (p.rename !== undefined) {
          if (meant.length > 1)
            throw new OperatorError(
              `'rename' is for one correction: name it in 'fixes' (${nameList(
                meant.map((f) => f.name),
                20,
              )})`,
              'INVALID_PARAMS',
            );
          if (all.some((f) => f !== meant[0] && sameName(f.name, p.rename!)))
            throw new OperatorError(`'${o.name}' has a correction '${p.rename}' already`, 'INVALID_PARAMS');
        }
        const by = p.shift ?? 0;
        const next = new Map(
          meant.map((f): [PoseFix, PoseFix] => {
            const from = p.from ?? f.from + by;
            const until = p.until ?? f.until + by;
            if (until < from)
              throw new OperatorError(
                `'${f.name}' would end (${until}) before it begins (${from})`,
                'INVALID_PARAMS',
              );
            const { amount = 1, mute = false, ...rest } = f;
            const now = { amount: p.amount ?? amount, mute: p.mute ?? mute };
            return [
              f,
              {
                ...rest,
                name: p.rename ?? f.name,
                from,
                until,
                ease_in: p.ease_in ?? f.ease_in,
                ease_out: p.ease_out ?? f.ease_out,
                ...(now.amount === 1 ? {} : { amount: now.amount }),
                ...(now.mute ? { mute: true } : {}),
                keys: by ? f.keys.map((k) => ({ ...k, frame: k.frame + by })) : f.keys,
              },
            ];
          }),
        );
        setFixes(
          doc,
          o.id,
          all.map((f) => next.get(f) ?? f),
        );
        if (isActor(doc, o.id)) refreshAttached(doc, o.id);
        return { object: o.name, fixes: [...next.values()].map((f) => toldFix(doc, o, f)) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.fix_remove',
      label: 'Remove Corrections',
      description:
        'Takes corrections on top of motion (anim.fix) out: by name or all of them, whole, or only for some bones, or only what was set at one frame. The motion under them is seen again as it is.',
      category: 'Animation',
      schema: z.object({
        object,
        fixes: fixNames,
        bones: z
          .array(z.string().min(1))
          .min(1)
          .max(MOST_BONES)
          .optional()
          .describe('Only what they do to these bones'),
        parts: z
          .array(z.string().min(1))
          .min(1)
          .max(64)
          .optional()
          .describe('Only what they do to the surfaces of these meshes of it: Raincoat (anim.fix_surface)'),
        frame: frameNumber.optional().describe('Only what was set at this frame'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        const o = requireArmature(ctx, p.object);
        const meant = chosen(o, p.fixes);
        const some = p.bones !== undefined || p.parts !== undefined || p.frame !== undefined;
        const bones = [...new Set(meant.flatMap(fixedBones))];
        const unknown = p.bones?.find((b) => !bones.includes(b));
        if (unknown !== undefined)
          throw new OperatorError(
            `None of these corrections is about '${unknown}'${
              bones.length ? `, but about ${nameList(bones, 40)}` : ': they are about surfaces (`parts`)'
            }`,
            'NOT_FOUND',
          );
        const about = movedMeshes(doc, o.id).filter((m) => meant.some((f) => surfaceSize(f, m)));
        const named = (m: ObjectData, part: string) =>
          m.id === part || sameName(partName(m), part) || sameName(m.name, part);
        const strange = p.parts?.find((part) => !about.some((m) => named(m, part)));
        if (strange !== undefined)
          throw new OperatorError(
            `None of these corrections is about the surface of '${strange}'${
              about.length ? `, but about ${nameList(about.map(partName), 40)}` : ''
            }`,
            'NOT_FOUND',
          );
        const parts = about.filter((m) => p.parts?.some((part) => named(m, part)));
        const frames = meant.flatMap((f) => f.keys.map((k) => roundTo(k.frame)));
        if (p.frame !== undefined && !frames.some((f) => Math.abs(f - p.frame!) < 1e-3))
          throw new OperatorError(
            `None of these corrections was set at frame ${roundTo(p.frame)}, but at ${[...new Set(frames)].slice(0, 40).join(', ')}`,
            'NOT_FOUND',
          );
        /** Without what is named of it; with a frame only there. */
        const partly = (f: PoseFix): PoseFix | null => {
          const less = p.parts ? withoutSurfaces(f, parts, p.frame) : f;
          return p.parts && !p.bones ? tidyFix(less) : fixWithout(less, { bones: p.bones, frame: p.frame });
        };
        const gone: string[] = [];
        const left = fixesOf(o).flatMap((f) => {
          const now = !meant.includes(f) ? f : some ? partly(f) : null;
          if (!now) gone.push(f.name);
          return now ?? [];
        });
        setFixes(doc, o.id, left);
        gone.push(...sweepSurfaces(doc, o.id));
        if (isActor(doc, o.id)) refreshAttached(doc, o.id);
        const still = fixesOf(doc.getObject(o.id));
        return { object: o.name, removed: gone, left: still.map((f) => toldFix(doc, o, f)) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.fix_list',
      label: 'List Corrections',
      description:
        'The corrections that lie on top of motion (anim.fix): of one figure or of all, of a shot, between two frames. For each its frames, how much of it counts, the bones with how far they are moved and turned, and the shots that show it.',
      category: 'Animation',
      undo: false,
      schema: z.object({
        object: objectRef.optional().describe('Character or other armature (default: all)'),
        shot: z.string().min(1).optional().describe('Only what this shot shows (name or id)'),
        from: wholeFrame.optional().describe('Only what counts after this frame'),
        to: wholeFrame.optional().describe('Only what counts before this frame'),
        limit: z.number().int().min(1).max(500).default(100).describe('So many at most'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        let [from, to] = [p.from ?? -Infinity, p.to ?? Infinity];
        if (p.shot !== undefined) {
          const shots = getShots(doc);
          const shot = shots.find((s) => s.id === p.shot) ?? shots.find((s) => sameName(s.name, p.shot!));
          if (!shot)
            throw new OperatorError(
              `There is no shot '${p.shot}'${
                shots.length
                  ? `; there are ${nameList(
                      shots.map((s) => s.name),
                      40,
                    )}`
                  : ''
              }`,
              'NOT_FOUND',
            );
          [from, to] = [Math.max(from, shot.frame_start), Math.min(to, shot.frame_end)];
        }
        const all = (p.object ? [requireArmature(ctx, p.object)] : doc.listObjects()).flatMap((o) =>
          fixesOf(o)
            .filter((f) => fixWithin(f, from, to))
            .map((f) => ({ o, f })),
        );
        const shown = all.slice(0, p.limit);
        return {
          count: all.length,
          objects: [...new Set(shown.map((s) => s.o))].map((o) => ({
            object: o.name,
            fixes: shown.filter((s) => s.o === o).map((s) => toldFix(doc, s.o, s.f)),
          })),
          ...(all.length > shown.length ? { left_out: all.length - shown.length } : {}),
        };
      },
    }),
  );
}
