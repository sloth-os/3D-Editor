import { z } from 'zod';
import type { ObjectData, PoseFix } from '../doc/types';
import type { Vec3 } from '../math/types';
import { invert4 } from '../math/mat4';
import { add3, cross3, dot3, lerp3, sub3, transformPoint3 } from '../math/vec3';
import { Bvh } from '../modifiers/bvh';
import { fixShare, fixWeight } from '../armature/fixes';
import { originOf, tailOf } from '../armature/bone-math';
import { pinBone } from '../armature/pins';
import { movedMeshes, surfaceKeys } from '../armature/surfaces';
import type { ArmaturePose } from '../armature/types';
import { SceneEvaluator, type EvaluatedObject } from '../eval/evaluate';
import { OperatorError, type OperatorContext } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { Cover, farthest, type Through } from './cover';
import { fixesOf, fixName, noteUnder, shotShowing, usualEases } from './fixes';
import {
  draftFix,
  fixAsked,
  fixNamed,
  keepFix,
  partName,
  requireArmature,
  roundTo,
  toldFix,
  vector,
} from './fix-operators';
import { findObject, objectRef, Warnings } from './lookup';
import { partWords } from './pins';
import { SurfaceBrush } from './surface-brush';
import {
  bonesUnder,
  laySurfaces,
  onlyLaid,
  PosedSurface,
  setSurface,
  shiftsOf,
  trianglesOf,
  withoutSurfaces,
  type SeenHow,
  type SurfaceEdit,
} from './surfaces';

/* anim.fix_surface: corrections of a surface on top of finished motion (docs/film-animation.md, "Surfaces"). */

/** How far round a place a brush works when nobody says (of the figure's height), and how far off it may be. */
const RADIUS = 0.06;
const OFF = 0.15;
/** Frames of a shot that are looked at when nothing comes through at the one that was asked for. */
const LOOKED = 24;

const cm = (m: number): string => `${roundTo(m * 100, 1)} cm`;

/** The mesh of a figure that is meant. */
function requirePart(ctx: OperatorContext, arm: ObjectData, ref: string | undefined): ObjectData {
  const all = movedMeshes(ctx.doc, arm.id);
  if (!all.length) throw new OperatorError(`'${arm.name}' moves no mesh`, 'FAILED');
  const names = () => nameList(all.map(partName), 40);
  if (ref === undefined) {
    if (all.length === 1) return all[0];
    throw new OperatorError(`Say which 'part' of '${arm.name}' is meant: ${names()}`, 'INVALID_PARAMS');
  }
  const same = (a: string) => a.trim().toLowerCase() === ref.trim().toLowerCase();
  const part =
    all.find((o) => o.id === ref) ?? all.find((o) => same(partName(o))) ?? all.find((o) => same(o.name));
  if (!part) throw new OperatorError(`'${arm.name}' has no part '${ref}': it has ${names()}`, 'NOT_FOUND');
  return part;
}

/** Where joints, bones and points of a figure are in the world at a frame. */
function placesOn(
  arm: ObjectData,
  ev: EvaluatedObject & { pose: ArmaturePose },
  at: readonly (string | readonly number[])[],
  offset: Readonly<Vec3>,
): Vec3[] {
  return at.map((p) => {
    if (typeof p !== 'string') return [p[0], p[1], p[2]];
    const name = pinBone(p);
    const bone = ev.pose.bones.get(name);
    if (!bone)
      throw new OperatorError(
        `'${arm.name}' has no '${p}'. It has ${nameList([...ev.pose.bones.keys()], 60)}, and the joints elbow.L, elbow.R, knee.L and knee.R`,
        'NOT_FOUND',
      );
    const head = originOf(bone.matrix);
    const place = name === p ? lerp3(head, tailOf(bone.matrix, bone.length), 0.5) : head;
    return add3(transformPoint3(ev.worldMatrix, place), inFigure(ev, offset));
  });
}

/** Metres in the figure's own space, as a way in the world. */
function inFigure(ev: EvaluatedObject, v: Readonly<Vec3>): Vec3 {
  const m = ev.worldMatrix;
  const size = [0, 1, 2].map((i) => Math.hypot(m[4 * i], m[4 * i + 1], m[4 * i + 2]) || 1);
  return [0, 1, 2].map((k) => [0, 1, 2].reduce((t, i) => t + (m[4 * i + k] / size[i]) * v[i], 0)) as Vec3;
}

const deepest = (list: readonly Through[]) =>
  list.length ? list.reduce((a, b) => (b.deep > a.deep ? b : a)) : null;

export function registerSurfaceOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'anim.fix_surface',
      label: 'Correct a Surface on Top',
      description:
        "Corrects the surface of a figure's mesh for some frames, on top of its finished motion: a knee that comes through a coat, a sleeve too thin at the elbow, a crease, a collar that cuts into the chin. `cover` lays a garment over whatever comes through it, frame by frame, and by itself for as long as it does. Or work on a place: `at` names joints, bones or points, and there the surface is moved (`move`), pushed out or in (`push`) or evened out (`smooth`). It is a correction like those of anim.fix: kept by name, listed by anim.fix_list, changed by anim.fix_update, taken out by anim.fix_remove; the same name again goes on with it.",
      category: 'Animation',
      redoable: true,
      schema: z.object({
        object: objectRef.describe('Character or other armature, by name or id'),
        part: z
          .string()
          .min(1)
          .optional()
          .describe('The mesh of it: Raincoat, Trousers, Body … (needed when it has more than one)'),
        ...fixAsked,
        cover: z
          .boolean()
          .default(false)
          .describe(
            'Lays this garment over what comes through it: the body, what is worn under it, `clear_of`. Without `from` and `until` for the frames round this one in which something comes through',
          ),
        clear_of: z
          .array(objectRef)
          .min(1)
          .max(16)
          .optional()
          .describe('With `cover`: things it is to keep clear of too, as the stool somebody sits on'),
        margin: z
          .number()
          .min(0)
          .max(0.1)
          .optional()
          .describe(
            'With `cover`: how far it stays from what it lies over (m; default: 0.4 % of the height)',
          ),
        at: z
          .array(z.union([z.string().min(1), vector(1e5)]))
          .min(1)
          .max(500)
          .optional()
          .describe(
            'Places to work on: joints (knee.L, elbow.R), bones (their middle), or points [x, y, z] in the world',
          ),
        offset: vector(5)
          .optional()
          .describe(
            "From the joints and bones named, in the figure's own space: [0, -0.06, 0] is in front (m)",
          ),
        radius: z
          .number()
          .min(0.001)
          .max(10)
          .optional()
          .describe('How far round each place it works, along the surface (m; default: 6 % of the height)'),
        move: vector(10)
          .optional()
          .describe(
            "Moves it there by [x, y, z] metres in the figure's own space (x to its left, y backwards, z up)",
          ),
        push: z
          .number()
          .min(-1)
          .max(1)
          .optional()
          .describe('Pushes it outwards there; less than 0: inwards (m)'),
        smooth: z.number().min(0).max(1).optional().describe('Evens it out there: 0 … 1'),
      }),
      execute: (ctx, p) => {
        const { doc } = ctx;
        const o = requireArmature(ctx, p.object);
        const part = requirePart(ctx, o, p.part);
        const mesh = doc.getMesh(part.data!)!;
        const brushed = !!(p.move?.some((v) => v) || p.push || p.smooth);
        const there = fixNamed(o, p.name);
        if (p.cover && (p.at || p.move || p.push !== undefined || p.smooth !== undefined))
          throw new OperatorError(
            "'cover' lays the whole garment: work on places ('at' with 'move', 'push' or 'smooth') in a call of its own",
            'INVALID_PARAMS',
          );
        if (!p.cover && (p.clear_of || p.margin !== undefined))
          throw new OperatorError("'clear_of' and 'margin' go with 'cover'", 'INVALID_PARAMS');
        if (!p.cover && !(p.at && brushed))
          throw new OperatorError(
            p.at
              ? "Say what is to happen there: 'move', 'push' or 'smooth'"
              : "Say what is to be different: 'cover' lays a garment over what comes through it, or name places with 'at' and 'move', 'push' or 'smooth' them",
            'INVALID_PARAMS',
          );
        const { had, draft, at } = draftFix(ctx, o, p, () => fixName(o, [partName(part)]));
        const shot = shotShowing(doc, at)?.id;
        const evaluator = new SceneEvaluator(doc);
        const w = new Warnings(ctx);
        const look = (only: readonly ObjectData[]) =>
          evaluator.evaluate(at, {
            forRender: true,
            only: new Set(only.map((x) => x.id)),
            noPhysics: true,
            ...(shot ? { shot } : {}),
          }).byId;

        if (!p.cover) {
          const ev = look([o]).get(o.id);
          if (!ev?.pose) throw new OperatorError(`'${o.name}' has no pose at frame ${at}`, 'FAILED');
          const places = placesOn(o, { ...ev, pose: ev.pose }, p.at!, (p.offset as Vec3) ?? [0, 0, 0]);
          const surface = new PosedSurface(doc, part, at, { evaluator, shot });
          const brush = new SurfaceBrush(surface);
          const height = heightOf(ctx, o);
          const radius = p.radius ?? RADIUS * height;
          const off = places.map((x) => brush.distance(x));
          const lost = off.findIndex((x) => x > Math.max(radius, OFF * height));
          if (lost >= 0) {
            const said = p.at![lost];
            throw new OperatorError(
              `The surface of '${partName(part)}' is ${cm(off[lost])} away from ${typeof said === 'string' ? partWords(said) : `[${said.join(', ')}]`}: name a place on it`,
              'INVALID_PARAMS',
            );
          }
          brush.apply({
            at: places,
            radius,
            ...(p.move ? { move: inFigure(ev, p.move as Vec3) } : {}),
            ...(p.push ? { push: p.push } : {}),
            ...(p.smooth ? { smooth: p.smooth } : {}),
          });
          const by = surface.shifts();
          if (!by) {
            w.add(`'${partName(part)}' is as it is wanted there already`);
            return {
              object: o.name,
              part: partName(part),
              fix: had ? toldFix(doc, o, had) : null,
              ...w.result,
            };
          }
          const share = fixShare(draft, at);
          const was = shiftsOf(mesh, part, draft, at);
          const shifts = was.map((v, i) => v + by[i] / share);
          const edit = setSurface(mesh, part, draft, at, shifts, p.throughout);
          const bones = bonesUnder(doc, o, part, shifts);
          const set = surfaceKeys(edit.fix, edit.surfaces).map((k) => k.frame);
          const fix = noteUnder(doc, o, edit.fix, p.throughout ? set : [at], bones);
          keepFix(ctx, o, had, fix, { [part.id]: edit.surfaces });
          return { object: o.name, part: partName(part), fix: toldFix(doc, o, fix), ...w.result };
        }

        // ---- laid over what comes through
        const named = (p.clear_of ?? []).map((ref) => {
          const thing = findObject(ctx, ref);
          if (thing.type !== 'MESH')
            throw new OperatorError(`'${thing.name}' has no surface to keep clear of`, 'INVALID_PARAMS');
          if (thing.id === part.id)
            throw new OperatorError(`'${thing.name}' cannot keep clear of itself`, 'INVALID_PARAMS');
          return thing;
        });
        const parts = movedMeshes(doc, o.id);
        const shown = look([o, ...parts, ...named]);
        // (a room that is one closed box would press on everything in it)
        const things = named.filter((thing) => {
          const within = solidRound(shown.get(thing.id), shown.get(o.id));
          if (within)
            w.add(
              `'${o.name}' stands inside '${thing.name}', whose faces look outwards: nothing is kept clear of that`,
            );
          return !within;
        });
        if (!shown.get(part.id)?.renderVisible)
          throw new OperatorError(
            `'${partName(part)}' is not seen at frame ${roundTo(at)}: '${o.name}' wears something else there, or it is hidden`,
            'FAILED',
          );
        const beneath = parts.filter((x) => x.id !== part.id && shown.get(x.id)?.renderVisible);
        // (laid anew, it starts from the garment without what this correction did to it)
        const bare = withoutSurfaces(draft, [part]);
        const how: SeenHow = {
          evaluator,
          shot,
          ...(had
            ? { preview: { fixes: new Map([[o.id, fixesOf(o).map((f) => (f === had ? bare : f))]]) } }
            : {}),
        };
        const cover = new Cover(doc, o, part, beneath, { ...how, margin: p.margin });
        const clear: PoseFix = { ...bare };
        if (!there && (p.from === undefined || p.until === undefined)) {
          const [first, last] = cover.stretch(at, clear.from, clear.until, things);
          if (p.from === undefined) clear.from = first;
          if (p.until === undefined) clear.until = last;
          const eases = usualEases(doc, clear.from, clear.until);
          clear.ease_in = p.ease_in ?? eases.ease_in;
          clear.ease_out = p.ease_out ?? eases.ease_out;
        }
        ctx.progress?.(`Laying ${partName(part)}`);
        // (where it comes and goes it is laid too: what fits one pose does not fit the next)
        const first = clear.from - Math.max(0, Math.ceil(clear.ease_in) - 1);
        const last = clear.until + Math.max(0, Math.ceil(clear.ease_out) - 1);
        const laid = cover.lay(first, last, { also: [at], things });
        const held = (x: Through) => x.frame >= clear.from && x.frame <= clear.until;
        const most = deepest(laid.through.filter(held));
        if (!most) {
          const other = deepest(laid.through) ?? elsewhere(cover, draft, [first, last], things);
          w.add(
            `Nothing comes through '${partName(part)}' ${clear.from === clear.until ? `at frame ${clear.from}` : `between frames ${clear.from} and ${clear.until}`}${
              other ? `; at frame ${other.frame} it is ${cm(other.deep)}: give that 'frame'` : ''
            }`,
          );
          return {
            object: o.name,
            part: partName(part),
            fix: had ? toldFix(doc, o, had) : null,
            ...w.result,
          };
        }
        const lies = p.throughout
          ? [{ frame: at, shifts: farthest(laid.shapes.map((x) => x.shifts))! }]
          : laid.shapes;
        const left = cover.left(laid.looked, lies, { things, weight: (f) => fixWeight(clear, f) });
        const amount = clear.amount ?? 1;
        const shapes = lies.map((x) =>
          amount === 1 ? x : { ...x, shifts: x.shifts.map((v) => v / amount) },
        );
        const edit: SurfaceEdit = laySurfaces(mesh, part, clear, shapes, draft);
        if (had && surfaceKeys(had, part.surfaces).length && !onlyLaid(had, part))
          w.add(
            `What was done by hand to '${partName(part)}' in '${had.name}' is gone: this took its place. Under another name it is laid over that`,
          );
        const all = farthest(shapes.map((x) => x.shifts))!;
        const fix = noteUnder(
          doc,
          o,
          edit.fix,
          shapes.map((x) => x.frame),
          bonesUnder(doc, o, part, all),
        );
        keepFix(ctx, o, had, fix, { [part.id]: edit.surfaces });
        const still = deepest(left.filter(held));
        if (still)
          w.add(
            `At frame ${still.frame} something still stands ${cm(still.deep)} out of '${partName(part)}' (${cm(most.deep)} at most before)${
              laid.spared ? '; some of the cloth was left as the motion has it, as laying would tear it' : ''
            }: look at it there, and push it out by hand (with the brush Push, or 'at' and 'push')`,
          );
        // (what came through there already: it was to end too early)
        const fading = deepest(left.filter((x) => !held(x) && laid.through.some((y) => y.frame === x.frame)));
        if (fading)
          w.add(
            `At frame ${fading.frame}, where the correction ${fading.frame < clear.from ? 'comes' : 'goes'}, something stands ${cm(fading.deep)} out of '${partName(part)}': ${fading.frame < clear.from ? "let it begin earlier ('from')" : "let it last longer ('until')"}`,
          );
        return {
          object: o.name,
          part: partName(part),
          fix: toldFix(doc, o, fix),
          came_through: {
            frames: laid.through.filter(held).length,
            of: laid.looked.filter((frame) => frame >= clear.from && frame <= clear.until).length,
            most_m: roundTo(most.deep),
            at: most.frame,
          },
          ...w.result,
        };
      },
    }),
  );
}

/** Ways to all sides, along no edge. */
const SIDES: readonly Readonly<Vec3>[] = [
  [1, 0.013, 0.007],
  [-1, 0.011, 0.017],
  [0.019, 1, 0.011],
  [0.007, -1, 0.013],
  [0.013, 0.017, 1],
  [0.011, 0.007, -1],
];

/** Whether the middle of a figure lies inside something solid: nearly all ways out of it lead through a face's back. */
function solidRound(thing: EvaluatedObject | undefined, figure: EvaluatedObject | undefined): boolean {
  const { pose, worldMatrix } = figure ?? {};
  const middle = pose?.bones.get('hips') ?? pose?.bones.values().next().value;
  const to = thing?.mesh && invert4(thing.worldMatrix);
  if (!to || !middle) return false;
  const { positions } = thing.mesh!;
  const m = middle.matrix;
  const p = transformPoint3(to, transformPoint3(worldMatrix!, [m[12], m[13], m[14]]));
  const tris = trianglesOf(thing.mesh!);
  if (!tris.length) return false;
  const bvh = new Bvh(positions, tris, 3);
  const at = (i: number): Vec3 => [0, 1, 2].map((k) => positions[3 * tris[i] + k]) as Vec3;
  const backs = SIDES.filter((d) => {
    const hit = bvh.raycast(p[0], p[1], p[2], d[0], d[1], d[2], 0, Infinity);
    if (!hit) return false;
    const a = at(3 * hit.prim);
    const out = cross3(sub3(at(3 * hit.prim + 1), a), sub3(at(3 * hit.prim + 2), a));
    return dot3(out, d) > 0;
  });
  return backs.length >= SIDES.length - 1;
}

/** How tall the skeleton of a figure stands in the world (m). */
function heightOf(ctx: OperatorContext, o: ObjectData): number {
  const z = ctx.doc.getArmature(o.data!)!.bones.flatMap((b) => [b.head[2], b.tail[2]]);
  const m = ctx.doc.worldMatrix(o.id);
  return Math.max(0.05, (Math.max(...z) - Math.min(...z)) * (Math.hypot(m[8], m[9], m[10]) || 1));
}

/** Where else in the frames a correction could hold something comes through, when nothing does where it was looked for. */
function elsewhere(
  cover: Cover,
  f: PoseFix,
  looked: readonly [number, number],
  things: readonly ObjectData[],
): { frame: number; deep: number } | null {
  const step = Math.max(1, Math.round((f.until - f.from) / LOOKED));
  let most: { frame: number; deep: number } | null = null;
  for (let frame = f.from; frame <= f.until; frame += step) {
    if (frame >= looked[0] && frame <= looked[1]) continue;
    const deep = cover.through(frame, things);
    if (deep > (most?.deep ?? 0)) most = { frame, deep };
  }
  return most;
}
