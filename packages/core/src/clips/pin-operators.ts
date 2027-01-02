import { z } from 'zod';
import type { Mat4, Vec3 } from '../math/types';
import { eulerFromRotation, invert4, multiply4 } from '../math/mat4';
import { length3, sub3, transformPoint3 } from '../math/vec3';
import { eulerToMatrix, normalizedAxes } from '../constraints/math';
import { PIN_PARTS, pinBone } from '../armature/pins';
import type { PosePin } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import { readBy } from '../eval/reads';
import { HAND_SHAPE_NAMES } from '../character/hand-shape';
import { refreshAttached } from '../desk/characters';
import { OperatorError, type OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { wholeFrame, Warnings } from './lookup';
import {
  addPins,
  contactPoint,
  fingersOf,
  IN_WORLD,
  laidFlat,
  partWords,
  PIN_EASE,
  PIN_NEAR,
  pinMisses,
  pinsOf,
  pinsUntil,
  refuseCircle,
  setPins,
  turnIn,
  type NewPin,
  type PinOn,
  type PinPart,
} from './pins';
import { requirePerson } from './reach-operators';

/* anim.pin and its kin: contacts that last (docs/film-animation.md, "Contacts"). */

const round = (v: number, d = 3): number => Math.round(v * 10 ** d) / 10 ** d || 0;
const round3 = (v: Readonly<Vec3>): Vec3 => [round(v[0]), round(v[1]), round(v[2])];

const frames = (what: string) => z.number().int().min(0).max(1000).describe(what);
const parts = z.array(z.enum(PIN_PARTS)).min(1).max(PIN_PARTS.length);

const TURNS = ['keep', 'free', 'flat'] as const;
const turnWords =
  "'keep': turned as it is at the frame it is measured at; 'flat': the palm down, the sole level; 'free': held at a point, turned as the movement has it (fingertips on a table, a foot rolling off its ball)";

/** Farther than this from a thing nobody touches it (m). */
const TOUCHES = 0.12;

/** How far a point is from the box of an object's mesh; null for what has none. */
function fromBox(doc: SceneDoc, fs: FrameState, id: string, p: Readonly<Vec3>): number | null {
  const o = doc.getObject(id);
  const mesh = o?.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
  const m = fs.world(id);
  if (!mesh?.positions.length || !m) return null;
  const at = transformPoint3(invert4(m), p);
  const near = [...at] as Vec3;
  for (let k = 0; k < 3; k++) {
    let [lo, hi] = [Infinity, -Infinity];
    for (let i = k; i < mesh.positions.length; i += 3) {
      lo = Math.min(lo, mesh.positions[i]);
      hi = Math.max(hi, mesh.positions[i]);
    }
    near[k] = Math.min(hi, Math.max(lo, at[k]));
  }
  return length3(sub3(transformPoint3(m, near), p));
}

/** What a pin holds on to, in words. */
function onWords(doc: SceneDoc, p: PinOn): string | null {
  if (!p.object) return null;
  const name = doc.getObject(p.object)?.name ?? `${p.object} (gone)`;
  return p.bone ? `${name}: ${partWords(p.bone)}` : name;
}

/** The pins of a body as the operators tell them. */
function told(doc: SceneDoc, arm: string, pins: readonly PosePin[]) {
  const misses = pinMisses(doc, arm, pins);
  const within = readBy(doc, [arm]);
  return pins.map((p) => {
    const miss = misses.get(p.id) ?? null;
    const fs = new FrameState(doc, p.from, null, { within });
    const to = p.object && !doc.getObject(p.object) ? null : fs.pinTarget(p);
    return {
      id: p.id,
      part: p.part,
      on: onWords(doc, p),
      at: to ? round3(transformPoint3(to, p.place)) : null,
      from: p.from,
      until: p.until,
      ease_in: p.ease_in,
      ease_out: p.ease_out,
      turn: p.turn ? 'held' : 'free',
      give: p.give ?? 1,
      misses_m: miss ? round(miss.metres) : null,
      ...(miss?.frames ? { misses_frames: miss.frames } : {}),
    };
  });
}

/** Says which pins are not reached, and what helps. */
function warnMisses(w: Warnings, name: string, list: ReturnType<typeof told>): void {
  for (const p of list) {
    if (p.misses_m === null)
      w.add(
        `${name}'s ${partWords(p.part)} is pinned to something that is gone: pin it again, or take '${p.id}' out`,
      );
    else if (p.misses_m > PIN_NEAR)
      w.add(
        `${name}'s ${partWords(p.part)} stays ${Math.round(p.misses_m * 100)} cm short of its place (${p.id}, frames ${p.misses_frames!.join(' to ')}): the body is too far away there; move it nearer, or end the pin before`,
      );
  }
}

/** The pins of a body that are meant: by their ids, by parts, or all; those that hold between two frames. */
function chosen(
  ctx: OperatorContext,
  arm: string,
  name: string,
  p: { pins?: string[]; parts?: PinPart[]; frame?: number },
): PosePin[] {
  const all = pinsOf(ctx.doc.getObject(arm));
  const unknown = p.pins?.filter((x) => !all.some((y) => y.id === x)) ?? [];
  if (unknown.length)
    throw new OperatorError(
      `${name} has no pin '${unknown[0]}'${all.length ? `; there are ${all.map((x) => x.id).join(', ')}` : ': anim.pin makes one'}`,
      'NOT_FOUND',
    );
  const out = all.filter(
    (x) =>
      (!p.pins || p.pins.includes(x.id)) &&
      (!p.parts || (p.parts as string[]).includes(x.part)) &&
      (p.frame === undefined || (p.frame >= x.from - x.ease_in && p.frame <= x.until + x.ease_out)),
  );
  if (!out.length)
    throw new OperatorError(
      all.length
        ? `None of ${name}'s pins is meant; there are ${all.map((x) => `${x.id} (${x.from} to ${x.until})`).join(', ')}`
        : `${name} has no pins: anim.pin makes them`,
      'NOT_FOUND',
    );
  return out;
}

const which = {
  actor: z.string().describe('Actor or character (name or id)'),
  pins: z
    .array(z.string().min(1))
    .min(1)
    .max(200)
    .optional()
    .describe('Names of pins, as anim.pin tells them'),
  parts: parts.optional().describe('All pins of these parts'),
  frame: wholeFrame.optional().describe('Only those that hold at this frame'),
};

const placeSchema = z
  .array(z.number().min(-1e6).max(1e6))
  .length(3)
  .describe("Where it goes instead (metres): in the world, or with 'object' in the object's own space");

export function registerPinOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'anim.pin',
      label: 'Pin It Here',
      description:
        'Holds hands, feet, elbows, knees or hips of a person where they are at a frame, for as long as the contact lasts: palms on a table, soles on a step, the seat on a chair, both hands on a broom. It is solved after keys and clips at every frame, so it survives whatever is changed later, and goes along with what it is pinned to. Back and hips come along when a limb is too short. Bring the hand there first (anim.reach does both); give `point` to move it. Returns {pins: [{id, part, at, from, until, misses_m}]}.',
      category: 'Animation',
      redoable: true,
      schema: z.object({
        actor: z.string().describe('Actor or character (name or id)'),
        parts: parts.describe('What is held'),
        object: z
          .string()
          .min(1)
          .optional()
          .describe('The thing it is held to and goes along with (name or id); default: the world'),
        who: z.string().min(1).optional().describe('Somebody (actor or character) instead of a thing'),
        bone: z
          .string()
          .min(1)
          .optional()
          .describe("Bone of 'who' (hand.L, chest, upper_arm.R; default: chest)"),
        from: wholeFrame.optional().describe('First frame it is there (default: the current one)'),
        until: wholeFrame.optional().describe('Last frame (default: the end of the shot, else 2 s later)'),
        at: wholeFrame
          .optional()
          .describe("Frame at which the part is where it is to stay (default: 'from')"),
        point: placeSchema.optional(),
        turn: z.enum(TURNS).default('keep').describe(turnWords),
        ease_in: frames('Frames it takes to get there before `from`').default(PIN_EASE),
        ease_out: frames('Frames it takes to leave after `until`').default(PIN_EASE),
        give: z
          .number()
          .min(0)
          .max(1)
          .default(1)
          .describe('How far back and hips come along when the limb is too short; 0: only the limb'),
        shape: z
          .enum(HAND_SHAPE_NAMES)
          .optional()
          .describe('Fingers of film characters meanwhile (default: as they move)'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        const meta = requirePerson(ctx, p.actor);
        const w = new Warnings(ctx);
        if (p.object && p.who) throw new OperatorError("Give 'object' or 'who', not both", 'INVALID_PARAMS');
        const from = p.from ?? Math.round(ctx.state.frame);
        const until = p.until ?? Math.max(from, pinsUntil(doc, from));
        if (until < from)
          throw new OperatorError(`'until' (${until}) lies before 'from' (${from})`, 'INVALID_PARAMS');
        let on: PinOn = { ...IN_WORLD };
        if (p.object) {
          const o = doc.getObject(p.object) ?? doc.resolveObject(p.object);
          if (!o) throw new OperatorError(`Object '${p.object}' not found`, 'NOT_FOUND');
          on = { object: o.id, bone: null };
        } else if (p.who) {
          const other = requirePerson(ctx, p.who);
          on = { object: other.id, bone: p.bone ? pinBone(p.bone) : 'chest' };
          const bones = doc.getArmature(doc.getObject(other.id)!.data!)!.bones;
          if (!bones.some((b) => b.name === on.bone))
            throw new OperatorError(
              `${other.name} has no bone '${p.bone}': take hand.L, hand.R, chest, upper_arm.L, hips …`,
              'NOT_FOUND',
            );
        } else if (p.bone)
          throw new OperatorError("'bone' is a part of somebody: give 'who'", 'INVALID_PARAMS');
        for (const part of p.parts) refuseCircle(doc, meta.id, part, on);
        const at = p.at ?? from;
        const fs = new FrameState(doc, at, null, {
          within: readBy(doc, [meta.id, ...(on.object ? [on.object] : [])]),
        });
        const to = fs.pinTarget(on);
        if (!to) throw new OperatorError('What it is to be pinned to has no place at that frame', 'FAILED');
        const point = p.point && transformPoint3(on.object ? to : IDENTITY, p.point as Vec3);
        const add = p.parts.map((part): NewPin => {
          const m = fs.boneMatrix(meta.id, pinBone(part))!.matrix;
          const contact = contactPoint(doc, meta.id, part);
          const lies = p.turn === 'flat' ? laidFlat(doc, meta.id, part, m) : m;
          const place = point ?? transformPoint3(m, contact);
          if (!point && p.object && !part.startsWith('hips')) {
            const far = fromBox(doc, fs, on.object!, place);
            if (far !== null && far > TOUCHES)
              w.add(
                `At frame ${at} ${meta.name}'s ${partWords(part)} is ${Math.round(far * 100)} cm away from '${p.object}' and is held there in the air: bring it there first (anim.reach)`,
              );
          }
          return {
            part,
            ...on,
            place: transformPoint3(invert4(to), place),
            turn: p.turn === 'free' || isJoint(part) ? null : turnIn(to, lies),
            point: contact,
            from,
            until,
            ease_in: p.ease_in,
            ease_out: p.ease_out,
            ...(p.give < 1 ? { give: p.give } : {}),
            ...below(doc, meta.id, part, p.shape),
          };
        });
        const made = addPins(doc, meta.id, add);
        refreshAttached(doc, meta.id);
        const list = told(doc, meta.id, made);
        warnMisses(w, meta.name, list);
        return { actor: meta.name, pins: list, ...w.result };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.pin_update',
      label: 'Change Pins',
      description:
        "Changes pins of a person (anim.pin): when they hold, how they come and go, where they are, what they hold on to (the place stays, and goes along with the new thing from then on). Choose them by name, by part, or by a frame at which they hold; without any of these all of the person's are changed.",
      category: 'Animation',
      redoable: true,
      schema: z.object({
        ...which,
        from: wholeFrame.optional().describe('New first frame'),
        until: wholeFrame.optional().describe('New last frame'),
        shift: z
          .number()
          .int()
          .min(-1e5)
          .max(1e5)
          .optional()
          .describe('Moves them by so many frames instead'),
        ease_in: frames('Frames to get there').optional(),
        ease_out: frames('Frames to leave').optional(),
        point: placeSchema.optional(),
        move: z
          .array(z.number().min(-1000).max(1000))
          .length(3)
          .optional()
          .describe('Moves the place by this much in the world instead (metres)'),
        turn: z.enum(TURNS).optional().describe(turnWords),
        object: z
          .string()
          .nullable()
          .optional()
          .describe('Holds on to this thing from now on, at the place it has; null: to the world'),
        give: z.number().min(0).max(1).optional().describe('How far back and hips come along'),
        shape: z.enum(HAND_SHAPE_NAMES).optional().describe('Fingers of film characters meanwhile'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        const meta = requirePerson(ctx, p.actor);
        const w = new Warnings(ctx);
        const meant = chosen(ctx, meta.id, meta.name, p);
        if (p.shift !== undefined && (p.from !== undefined || p.until !== undefined))
          throw new OperatorError("Give 'shift', or 'from' and 'until'", 'INVALID_PARAMS');
        if (p.point && p.move) throw new OperatorError("Give 'point' or 'move', not both", 'INVALID_PARAMS');
        let on: PinOn | null = null;
        if (p.object !== undefined) {
          const o = p.object === null ? null : (doc.getObject(p.object) ?? doc.resolveObject(p.object));
          if (p.object !== null && !o) throw new OperatorError(`Object '${p.object}' not found`, 'NOT_FOUND');
          on = { object: o?.id ?? null, bone: null };
          for (const x of meant) refuseCircle(doc, meta.id, x.part, on);
        }
        const within = readBy(doc, [meta.id, ...(on?.object ? [on.object] : [])]);
        const next = meant.map((x): PosePin => {
          const from = p.from ?? x.from + (p.shift ?? 0);
          const until = p.until ?? x.until + (p.shift ?? 0);
          if (until < from)
            throw new OperatorError(
              `'${x.id}' would end (${until}) before it begins (${from})`,
              'INVALID_PARAMS',
            );
          let y: PosePin = {
            ...x,
            from,
            until,
            ease_in: p.ease_in ?? x.ease_in,
            ease_out: p.ease_out ?? x.ease_out,
            ...(p.give === undefined ? {} : { give: p.give }),
            ...below(doc, meta.id, x.part, p.shape),
          };
          if (!on && !p.point && !p.move && p.turn === undefined) return y;
          const fs = new FrameState(doc, x.from, null, { within });
          const was = x.object && !doc.getObject(x.object) ? null : fs.pinTarget(x);
          const to = on ? fs.pinTarget(on) : was;
          if (!to || (!was && !p.point))
            throw new OperatorError(
              `What '${x.id}' is pinned to is gone: give 'object' and 'point'`,
              'INVALID_PARAMS',
            );
          const space = on ?? x;
          let at = was ? transformPoint3(was, x.place) : ([0, 0, 0] as Vec3);
          if (p.point) at = transformPoint3(space.object ? to : IDENTITY, p.point as Vec3);
          if (p.move) at = at.map((v, i) => v + p.move![i]) as Vec3;
          const bone = fs.boneMatrix(meta.id, pinBone(x.part))!.matrix;
          const turn =
            p.turn === 'free' || isJoint(x.part)
              ? null
              : p.turn === 'flat'
                ? turnIn(to, laidFlat(doc, meta.id, x.part, bone))
                : p.turn === 'keep'
                  ? turnIn(to, bone)
                  : x.turn && was && on
                    ? eulerFromRotation(
                        multiply4(
                          invert4(normalizedAxes(to, false)),
                          multiply4(normalizedAxes(was, false), eulerToMatrix(x.turn)),
                        ),
                      )
                    : x.turn;
          y = { ...y, object: space.object, bone: space.bone, place: transformPoint3(invert4(to), at), turn };
          return y;
        });
        const ids = new Set(meant.map((x) => x.id));
        setPins(
          doc,
          meta.id,
          pinsOf(doc.getObject(meta.id)).filter((x) => !ids.has(x.id)),
        );
        const made = addPins(doc, meta.id, next);
        refreshAttached(doc, meta.id);
        const list = told(doc, meta.id, made);
        warnMisses(w, meta.name, list);
        return { actor: meta.name, pins: list, ...w.result };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.pin_remove',
      label: 'Let Go',
      description:
        'Takes pins of a person out (anim.pin): by name, by part, those that hold at a frame, or all of them. What keys and clips say about hands and feet counts again there.',
      category: 'Animation',
      schema: z.object({
        ...which,
      }),
      execute: (ctx, p) => {
        const meta = requirePerson(ctx, p.actor);
        const meant = chosen(ctx, meta.id, meta.name, p);
        const ids = new Set(meant.map((x) => x.id));
        const left = pinsOf(ctx.doc.getObject(meta.id)).filter((x) => !ids.has(x.id));
        setPins(ctx.doc, meta.id, left);
        refreshAttached(ctx.doc, meta.id);
        return { actor: meta.name, removed: [...ids], left: left.map((x) => x.id) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.pin_list',
      label: 'List Pins',
      description:
        'The contacts that last (anim.pin) of a person, or of everybody: which part, what it is held to, where, between which frames, and how far it stays short of its place.',
      category: 'Animation',
      undo: false,
      schema: z.object({
        actor: z.string().optional().describe('Actor or character (name or id); default: everybody'),
        from: wholeFrame.optional().describe('Only pins that hold after this frame'),
        to: wholeFrame.optional().describe('Only pins that hold before this frame'),
        limit: z.number().int().min(1).max(500).default(100).describe('So many at most'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        const all = (p.actor ? [doc.getObject(requirePerson(ctx, p.actor).id)!] : doc.listObjects()).flatMap(
          (o) =>
            pinsOf(o)
              .filter(
                (x) => (p.from === undefined || x.until >= p.from) && (p.to === undefined || x.from <= p.to),
              )
              .map((x) => ({ o, x })),
        );
        const shown = all.slice(0, p.limit);
        const people = [...new Set(shown.map((s) => s.o))];
        return {
          count: all.length,
          people: people.map((o) => ({
            actor: o.name,
            pins: told(
              doc,
              o.id,
              shown.filter((s) => s.o === o).map((s) => s.x),
            ),
          })),
          ...(all.length > shown.length ? { left_out: all.length - shown.length } : {}),
        };
      },
    }),
  );
}

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const isJoint = (part: string): boolean => pinBone(part) !== part;

function below(
  doc: SceneDoc,
  arm: string,
  part: string,
  shape: (typeof HAND_SHAPE_NAMES)[number] | undefined,
): Pick<PosePin, 'below'> {
  const fingers = shape && fingersOf(doc, arm, part, shape);
  return fingers ? { below: fingers } : {};
}
