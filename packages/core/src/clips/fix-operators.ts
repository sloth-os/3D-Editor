import { z } from 'zod';
import type { ObjectData, PoseFix } from '../doc/types';
import type { Vec3 } from '../math/types';
import { length3, scale3 } from '../math/vec3';
import type { SceneDoc } from '../doc/scene-doc';
import { heldFrame } from '../eval/frame-state';
import { fixedBones, fixShare } from '../armature/fixes';
import { pinBone, pinWeight } from '../armature/pins';
import { getShots } from '../desk/shots';
import { isActor, refreshAttached } from '../desk/characters';
import { OperatorError, type OperatorContext } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { newId } from '../util/id';
import { findObject, frameNumber, objectRef, Warnings, wholeFrame } from './lookup';
import { partWords, pinsOf } from './pins';
import {
  FIX_EASE,
  fixesOf,
  fixName,
  fixSpan,
  fixWithout,
  layFix,
  MOST_FIXES,
  MOST_SET,
  setFixes,
  setHere,
  type FixWish,
  type PartMoved,
} from './fixes';

/* anim.fix and its kin: corrections on top of finished motion (docs/film-animation.md, "Corrections"). */

/** Most bones one call changes, and most settings of bones a figure keeps. */
const MOST_BONES = 200;
const MOST_KEPT = 5000;

const round = (v: number, d = 3): number => Math.round(v * 10 ** d) / 10 ** d || 0;
const inDegrees = (v: Readonly<Vec3>): number => round((length3(v) * 180) / Math.PI, 1);

const frames = (what: string) => z.number().int().min(0).max(1000).describe(what);
const vec = (most: number) => z.array(z.number().min(-most).max(most)).length(3);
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
    ...(move ? { moved_m: round(move) } : {}),
    ...(size ? { size: size.map((v) => round(v)) } : {}),
  };
}

/** The shots that show some of a correction. */
const shotsOf = (doc: SceneDoc, f: PoseFix): string[] =>
  getShots(doc).flatMap((s) =>
    s.enabled && f.until + f.ease_out >= s.frame_start && f.from - f.ease_in <= s.frame_end ? s.name : [],
  );

/** A correction as the operators tell it. */
const told = (doc: SceneDoc, f: PoseFix) => ({
  name: f.name,
  from: f.from,
  until: f.until,
  ease_in: f.ease_in,
  ease_out: f.ease_out,
  amount: f.amount ?? 1,
  ...(f.mute ? { muted: true } : {}),
  set_at: f.keys.map((k) => round(k.frame)),
  bones: Object.fromEntries(fixedBones(f).map((b) => [b, effectOf(f, b)])),
  shots: shotsOf(doc, f),
});

function requireArmature(ctx: OperatorContext, ref: string): ObjectData {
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
        `${o.name}'s ${partWords(m.part)} is pinned at frame ${round(frame)} ('${pin.id}') and stays there: move the pin (anim.pin_update), or take it out`,
      );
      continue;
    }
    const wish = length3(asked.move![m.part]);
    if (m.short <= Math.max(0.01, wish * 0.25)) continue;
    const joint = pinBone(m.part) !== m.part;
    w.add(
      `${o.name}'s ${partWords(m.part)} came ${round(length3(m.by) * 100, 1)} cm and is ${round(m.short * 100, 1)} cm short of where it was to go: ${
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
          .describe(
            'First frame it holds in full (default: of the shot; without shots half a second before)',
          ),
        until: wholeFrame.optional().describe('Last frame it holds in full'),
        ease_in: frames('Frames it takes to come before `from` (default: 0 at the cut, else 5)').optional(),
        ease_out: frames('Frames it takes to go after `until` (default: 0 at the cut, else 5)').optional(),
        move: z
          .record(z.string().min(1), vec(10))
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
          .record(z.string().min(1), vec(360))
          .optional()
          .describe(
            'Bone → [x, y, z]: degrees about its own axes from how it is (x bends, y twists, z tilts)',
          ),
        bones: z
          .record(z.string().min(1), z.object({ location: numbers, rotation_euler: numbers, scale: numbers }))
          .optional()
          .describe('Bone → channels as they are to be seen, in the numbers of pose.transforms_set'),
        amount: z.number().min(0).max(2).optional().describe('How much of it counts (default: 1)'),
        throughout: z
          .boolean()
          .default(false)
          .describe(
            'Changes a correction set at several frames by as much at all of them (default: at this frame; at the others it stays)',
          ),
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
        const all = fixesOf(o);
        const there = all.find((f) => f.id === p.name || (p.name !== undefined && sameName(f.name, p.name)));
        if (!wanted && !there)
          throw new OperatorError(
            `Say what is to be different: 'move' parts, 'turn' bones, or give 'bones' as they are to be seen${
              p.name === undefined ? '' : ` ('${o.name}' has no correction '${p.name}' yet)`
            }`,
            'INVALID_PARAMS',
          );
        if (wanted > MOST_BONES)
          throw new OperatorError(`At most ${MOST_BONES} bones in one call`, 'INVALID_PARAMS');

        const name = p.name ?? fixName(o, partsOf(wish));
        const had = there ?? all.find((f) => sameName(f.name, name));
        if (!had && all.length >= MOST_FIXES)
          throw new OperatorError(
            `'${o.name}' has ${MOST_FIXES} corrections, more are not kept: take some out (anim.fix_remove)`,
            'FAILED',
          );
        const shown = p.frame ?? ctx.state.frame;
        const usual = had ?? fixSpan(doc, shown);
        const from = p.from ?? usual.from;
        const until = p.until ?? usual.until;
        if (until < from)
          throw new OperatorError(`'until' (${until}) lies before 'from' (${from})`, 'INVALID_PARAMS');
        if (shown < from || shown > until)
          throw new OperatorError(
            `Frame ${round(shown)} lies outside the frames in which ${had ? `'${had.name}'` : 'it'} holds (${from} to ${until}): give a 'frame' among them, or other frames`,
            'INVALID_PARAMS',
          );
        // (where it does not begin or end with the shot any more it comes and goes softly)
        const ease = (given: number | undefined, now: number, moved: boolean) =>
          given ?? (!had && moved ? FIX_EASE : now);
        const draft: PoseFix = {
          ...(had ?? { id: newId(), name, keys: [] }),
          from,
          until,
          ease_in: ease(p.ease_in, usual.ease_in, from !== usual.from),
          ease_out: ease(p.ease_out, usual.ease_out, until !== usual.until),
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

        const { fix, moved } = wanted
          ? layFix(doc, o, draft, at, wish, p.throughout)
          : { fix: setHere(doc, o, draft, at), moved: [] };
        const w = new Warnings(ctx);
        warnOf(w, o, at, moved, wish);
        if (!fix) {
          if (had)
            setFixes(
              doc,
              o.id,
              all.filter((f) => f !== had),
            );
          else if (!w.list.length) w.add(`'${o.name}' is as it is wanted at frame ${round(at)} already`);
          return { object: o.name, fix: null, ...w.result };
        }
        if (fix.keys.length > MOST_SET)
          throw new OperatorError(
            `A correction is set at ${MOST_SET} frames at most: make keys of the motion instead (nla.bake)`,
            'FAILED',
          );
        const next = had ? all.map((f) => (f === had ? fix : f)) : [...all, fix];
        const kept = next.reduce(
          (n, f) => n + f.keys.reduce((m, k) => m + Object.keys(k.bones).length, 0),
          0,
        );
        if (kept > MOST_KEPT)
          throw new OperatorError(
            `The corrections of '${o.name}' would set ${kept} bones, more than the ${MOST_KEPT} that are kept: make keys of the motion instead (nla.bake)`,
            'FAILED',
          );
        setFixes(doc, o.id, next);
        if (isActor(doc, o.id)) refreshAttached(doc, o.id);
        return {
          object: o.name,
          fix: told(doc, fix),
          ...(moved.length
            ? { moved_m: Object.fromEntries(moved.map((m) => [m.part, m.by.map((v) => round(v))])) }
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
        return { object: o.name, fixes: [...next.values()].map((f) => told(doc, f)) };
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
        frame: frameNumber.optional().describe('Only what was set at this frame'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        const o = requireArmature(ctx, p.object);
        const meant = chosen(o, p.fixes);
        const some = p.bones !== undefined || p.frame !== undefined;
        const unknown = p.bones?.find((b) => !meant.some((f) => fixedBones(f).includes(b)));
        if (unknown !== undefined)
          throw new OperatorError(
            `None of these corrections is about '${unknown}', but about ${nameList([...new Set(meant.flatMap(fixedBones))], 40)}`,
            'NOT_FOUND',
          );
        const frames = meant.flatMap((f) => f.keys.map((k) => round(k.frame)));
        if (p.frame !== undefined && !frames.some((f) => Math.abs(f - p.frame!) < 1e-3))
          throw new OperatorError(
            `None of these corrections was set at frame ${round(p.frame)}, but at ${[...new Set(frames)].slice(0, 40).join(', ')}`,
            'NOT_FOUND',
          );
        const gone: string[] = [];
        const left = fixesOf(o).flatMap((f) => {
          const now = !meant.includes(f)
            ? f
            : some
              ? fixWithout(f, { bones: p.bones, frame: p.frame })
              : null;
          if (!now) gone.push(f.name);
          return now ?? [];
        });
        setFixes(doc, o.id, left);
        if (isActor(doc, o.id)) refreshAttached(doc, o.id);
        return { object: o.name, removed: gone, left: left.map((f) => told(doc, f)) };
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
            .filter((f) => f.until + f.ease_out >= from && f.from - f.ease_in <= to)
            .map((f) => ({ o, f })),
        );
        const shown = all.slice(0, p.limit);
        return {
          count: all.length,
          objects: [...new Set(shown.map((s) => s.o))].map((o) => ({
            object: o.name,
            fixes: shown.filter((s) => s.o === o).map((s) => told(doc, s.f)),
          })),
          ...(all.length > shown.length ? { left_out: all.length - shown.length } : {}),
        };
      },
    }),
  );
}
