import { z } from 'zod';
import type { ObjectData } from '../doc/types';
import { SceneEvaluator, type EvaluatedObject, type EvaluatedScene } from '../eval/evaluate';
import type { RenderItem } from '../eval/renderables';
import { renderItems } from '../eval/renderables';
import { evaluatedOrco } from '../material/orco';
import { proceduralSurface } from '../material/surface';
import { defaultMaterial } from '../doc/defaults';
import { invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { describeUVs, usableForPaint } from '../mesh/uv-islands';
import { unwrapMesh } from '../mesh/uv-unwrap';
import { OperatorError, type OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { linearToSrgb } from '../render/color';
import { encodePNG } from '../render/png';
import {
  LightReader,
  SurfaceReader,
  TexelPlaces,
  inMapFrame,
  mapFrames,
  readTexels,
  whitePaper,
  type BakeDeps,
} from '../render/pathtrace/bake';
import { TextureCache, boxProjectionScale } from '../render/textures';
import { REACH, atlasMatrix, fieldAt, smoothField, surfaceField } from './bake';
import { repaint } from './mesh-paint';
import {
  linearOf,
  paintObjectParam,
  paintReport,
  paintSizeParam,
  paintTarget,
  readyPaint,
  sizeOf,
  type PaintTarget,
} from './paint-operators';
import { blendTexel, fillHoles, type FlatBlend } from './pixels';
import { flatUVs, surfaceAtlas, type SurfaceAtlas } from './surface';

/*
 * texture.bake: what a surface has or gets (shade in corners, worn edges, its colours, light, the bumps
 * of a finer mesh) written into its painting or into an image on its UV map.
 */

const KINDS = ['OCCLUSION', 'HOLLOWS', 'EDGES', 'COLOR', 'LIGHT', 'NORMAL'] as const;
type Kind = (typeof KINDS)[number];

/** Most rays of one bake that only look round, and most light paths. */
export const MAX_BAKE_RAYS = 40_000_000;
export const MAX_BAKE_PATHS = 8_000_000;
/** Rays per texel unless told otherwise. */
const SAMPLES: Record<Kind, number> = {
  OCCLUSION: 48,
  HOLLOWS: 32,
  EDGES: 32,
  COLOR: 1,
  LIGHT: 24,
  NORMAL: 1,
};
/** What a bake is painted with unless told otherwise. */
const LAID: Partial<Record<Kind, { color: string; blend: FlatBlend; amount: number }>> = {
  OCCLUSION: { color: '#1c1512', blend: 'MULTIPLY', amount: 0.75 },
  HOLLOWS: { color: '#1c1512', blend: 'MULTIPLY', amount: 0.75 },
  EDGES: { color: '#ffffff', blend: 'LIGHTEN', amount: 0.35 },
  COLOR: { color: '#ffffff', blend: 'MIX', amount: 1 },
  LIGHT: { color: '#ffffff', blend: 'MULTIPLY', amount: 0.6 },
};
const NAMES: Record<Kind, string> = {
  OCCLUSION: 'Occlusion',
  HOLLOWS: 'Hollows',
  EDGES: 'Edges',
  COLOR: 'Color',
  LIGHT: 'Light',
  NORMAL: 'Normal',
};

const round = (v: number, d = 3) => Number(v.toFixed(d));
const namesParam = z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(64)]).optional();
const listOf = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** What reading surfaces needs of the document at an evaluated frame. */
export function bakeDeps(ctx: Pick<OperatorContext, 'doc'>, scene: EvaluatedScene): BakeDeps {
  return {
    images: new TextureCache(ctx.doc, { jpeg: true }),
    orco: (item) => evaluatedOrco(ctx.doc, scene, item.object, true),
    boxScale: (item) => boxProjectionScale(ctx.doc, item.object),
  };
}

function itemOf(o: EvaluatedObject): RenderItem {
  return {
    id: o.id,
    object: o,
    data: o.data,
    ownerId: o.id,
    mesh: o.mesh!,
    meshKey: o.meshKey ?? '',
    worldMatrix: o.worldMatrix,
    materials: o.materials,
    instance: false,
  };
}

/** The colour (linear) that a surface shows before the light, next to a place in the world; null off it. */
export function surfaceColourAt(
  ctx: Pick<OperatorContext, 'doc'>,
  scene: EvaluatedScene,
  object: string,
  at: Readonly<Vec3>,
  normal: Readonly<Vec3>,
): Vec3 | null {
  const o = scene.byId.get(object);
  if (!o?.mesh) return null;
  const reader = new SurfaceReader([itemOf(o)], bakeDeps(ctx, scene));
  const b = Math.hypot(...sizeOf(o.worldMatrix)) * 0.01;
  if (!reader.across(...(at as Vec3), ...(normal as Vec3), b)) return null;
  const h = reader.integrator.isect;
  const s = reader.integrator.surfaceAt(h.inst, h.tri, h.b1, h.b2, 0);
  return [unit(s.baseR), unit(s.baseG), unit(s.baseB)];
}

/** The meshes of the objects named, with what is parented to them. */
function named(ctx: OperatorContext, scene: EvaluatedScene, names: string[], not: string, what: string) {
  const out: EvaluatedObject[] = [];
  for (const name of names) {
    const root = ctx.doc.resolveObject(name);
    if (!root) throw new OperatorError(`${what}: object '${name}' not found`, 'NOT_FOUND');
    const under = (o: ObjectData | null): boolean => {
      for (let n = 0; o && n < 100; n++) {
        if (o.id === root.id) return true;
        o = o.parent ? ctx.doc.getObject(o.parent) : null;
      }
      return false;
    };
    const found = scene.objects.filter((o) => o.mesh?.faces.length && o.id !== not && under(o.data));
    if (!found.length)
      throw new OperatorError(`${what}: '${name}' has no mesh besides the object itself`, 'INVALID_PARAMS');
    for (const o of found) if (!out.includes(o)) out.push(o);
  }
  return out;
}

/** The mesh's own UV map made fit for a picture of the whole surface; whether it was made anew. */
function ownMap(ctx: OperatorContext, t: PaintTarget): boolean {
  const scale = sizeOf(t.world);
  if (usableForPaint(describeUVs(t.mesh, scale))) return false;
  const uses = t.object.material_slots.some((id) => {
    const m = id ? ctx.doc.getMaterial(id) : null;
    return (
      !!m &&
      (proceduralSurface(m)?.usesUv ||
        Object.values(m.textures ?? {}).some((s) => s?.image && !s.procedural && s.projection !== 'BOX'))
    );
  });
  if (t.mesh.uvs && uses)
    throw new OperatorError(
      `The UV map of '${t.object.name}' repeats or overlaps, and its materials lay pictures by it: a baked image needs one place for every place of the surface. Bake \`to: PAINT\`, which has a map of its own, or lay the pictures with projection BOX and run uv.unwrap first`,
      'INVALID_PARAMS',
    );
  ctx.doc.setMesh(t.id, unwrapMesh(t.mesh, null, { scale, margin: 0.01 }).mesh);
  return true;
}

/** The largest map up to `size` whose texels are done with so many samples each. */
function measuredSize(size: number, samples: number, most: number, what: string): number {
  let s = size;
  while (s > 64 && s * s * 0.7 * samples > most) s /= 2;
  if (s * s * 0.7 * samples > most)
    throw new OperatorError(
      `${what} with ${samples} samples a texel would take too long: at most ${Math.floor(most / (64 * 64 * 0.7))}`,
      'INVALID_PARAMS',
    );
  return s;
}

export function registerBakeOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'texture.bake',
      label: 'Bake',
      description:
        'Writes what a surface has, or what arrives at it, into its painting (to PAINT, the default) or into a new image on its UV map (to IMAGE). OCCLUSION: shade where little sky is seen, in corners, under ledges, between parts; it makes simple shapes look rich. HOLLOWS and EDGES: grime in the narrow corners, wear on the outer ones. COLOR: its colours with pictures and paint as one image, or those of the finer objects `from` on this mesh. LIGHT: the light of the scene. NORMAL (IMAGE only): the bumps of its materials, or the relief of the finer mesh `from`, as a normal map for texture.assign. A few seconds: OCCLUSION, HOLLOWS and EDGES 2 to 20 s, LIGHT up to a minute (fewer samples or a smaller size are faster). One step to undo. Returns { object, what, to, size, samples, mean, image, warnings, … }.',
      category: 'Material',
      schema: z.object({
        object: paintObjectParam,
        what: z.enum(KINDS).describe('What is written: see the description.'),
        to: z
          .enum(['PAINT', 'IMAGE'])
          .optional()
          .describe(
            'PAINT lays it over the colours of the mesh at once; IMAGE makes a picture for texture.assign (default: PAINT, for NORMAL IMAGE).',
          ),
        size: paintSizeParam.describe('Pixels a side (default: what the painting has, else 1024).'),
        samples: z
          .number()
          .int()
          .min(1)
          .max(1024)
          .optional()
          .describe(
            'Rays per texel: more are smoother and slower (default: OCCLUSION 48, HOLLOWS and EDGES 32, LIGHT 24; COLOR and NORMAL read each texel once).',
          ),
        amount: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe(
            'PAINT: how strongly it is laid on (default: shade 0.75, edges 0.35, light 0.6, colours 1).',
          ),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/, "a colour is written '#rrggbb'")
          .optional()
          .describe(
            "PAINT: what shade is tinted with or edges are lightened with, '#rrggbb' (default: a warm near-black, white).",
          ),
        reach: z
          .number()
          .positive()
          .max(1000)
          .optional()
          .describe(
            'How far it looks, in metres (default: a quarter of the object’s size for OCCLUSION, 4 % for HOLLOWS, 1.5 % for EDGES). With `from`: how far the two surfaces may lie apart.',
          ),
        from: namesParam.describe(
          'COLOR and NORMAL: the finer object or objects to take it from, in the same place as this one.',
        ),
        with: namesParam.describe(
          'OCCLUSION: other objects that shade it too, such as the floor or the rest of a prop.',
        ),
        name: z.string().min(1).max(100).optional().describe('IMAGE: name of the image.'),
      }),
      execute: (ctx, p) => {
        const what = p.what as Kind;
        const to = p.to ?? (what === 'NORMAL' ? 'IMAGE' : 'PAINT');
        const t = paintTarget(ctx, p.object);
        const from = listOf(p.from);
        if (what === 'NORMAL' && to === 'PAINT')
          throw new OperatorError(
            'A painting has colours only: bake NORMAL `to: IMAGE` and lay the image with texture.assign (channel normal)',
            'INVALID_PARAMS',
          );
        if (from.length && what !== 'COLOR' && what !== 'NORMAL')
          throw new OperatorError(`${what} takes nothing \`from\` other objects`, 'INVALID_PARAMS');
        if (what === 'COLOR' && to === 'PAINT' && !from.length)
          throw new OperatorError(
            'The colours of a mesh are on it already: name a finer object with `from`, or bake them `to: IMAGE`',
            'INVALID_PARAMS',
          );
        if (p.with !== undefined && what !== 'OCCLUSION')
          throw new OperatorError('`with` goes with OCCLUSION: LIGHT sees the whole scene', 'INVALID_PARAMS');

        // the map it goes on
        const warnings: string[] = [];
        let paint = null;
        let begun = false;
        let mapped = false;
        if (to === 'PAINT') ({ paint, begun } = readyPaint(ctx, t, p.size));
        else {
          mapped = ownMap(ctx, t);
          if (mapped) t.mesh = ctx.doc.getMesh(t.id)!;
        }
        const size = paint?.size ?? p.size ?? 1024;
        const uvs = paint?.uvs ?? flatUVs(t.mesh.uvs!);
        const scale = paint?.record.scale ?? sizeOf(t.world);
        const samples = p.samples ?? SAMPLES[what];
        const scene = new SceneEvaluator(ctx.doc).evaluate(ctx.state.frame, { forRender: true });

        /** Linear values per texel of the final size: 1 or 3 channels. */
        let read: (texel: number, out: number[]) => boolean;
        let atlas = paint?.atlas();

        let brightest: number | undefined;

        if (what === 'OCCLUSION' || what === 'HOLLOWS' || what === 'EDGES') {
          atlas ??= surfaceAtlas(t.mesh, uvs, size, scale);
          const n = measuredSize(Math.min(size, 1024), samples, MAX_BAKE_RAYS, what);
          const small = n === size ? atlas : surfaceAtlas(t.mesh, uvs, n, scale);
          const wide = Math.hypot(...[0, 1, 2].map((k) => atlas!.max[k]! - atlas!.min[k]!));
          const back = multiply4(atlasMatrix(scale), invert4(t.world));
          const others = named(ctx, scene, listOf(p.with), t.object.id, '`with`').map((o) => ({
            mesh: o.mesh!,
            matrix: multiply4(back, o.worldMatrix) as Mat4,
          }));
          const f = surfaceField(small, t.mesh, what, {
            samples,
            distance: p.reach ?? wide * REACH[what],
            others,
          });
          const gain = what === 'OCCLUSION' ? 1.25 : what === 'HOLLOWS' ? 1.8 : 2.6;
          read = (texel, out) => {
            out[0] = out[1] = out[2] = Math.min(1, fieldAt(f, n, texel, size) * gain);
            return true;
          };
        } else {
          const ev = scene.byId.get(t.object.id);
          const shown = ev?.mesh;
          const layout = paint ? shown?.paint?.uvs : shown?.uvs && flatUVs(shown.uvs);
          if (!ev || !shown || !layout)
            throw new OperatorError(
              `'${t.object.name}' shows a surface that its map does not reach (a modifier makes new faces without one): apply the modifiers first`,
            );
          const world = sizeOf(ev.worldMatrix);
          const deps = bakeDeps(ctx, scene);
          const own = itemOf(ev);
          if (what === 'LIGHT') {
            const n = measuredSize(Math.min(size, 512), samples, MAX_BAKE_PATHS, what);
            const small = surfaceAtlas(shown, layout, n, world);
            const paper = whitePaper(null, defaultMaterial('white', 'White'));
            const white: RenderItem = {
              ...own,
              mesh: { ...shown, colors: null, paint: undefined },
              materials: ev.materials.length ? ev.materials.map(() => paper) : [paper],
            };
            const items = renderItems(scene, { forRender: true }).filter((i) => i.id !== ev.id);
            const reader = new LightReader([white, ...items], deps, scene);
            const light = reader.measure(small, white, samples);
            const parts = [0, 1, 2].map((c) => {
              const one = new Float32Array(n * n);
              for (let i = 0; i < one.length; i++) one[i] = light[i * 3 + c]!;
              smoothField(one, small, 2);
              return one;
            });
            const lum = Array.from(small.texels, (x) => Math.max(...parts.map((c) => c[x]!))).sort(
              (a, b) => a - b,
            );
            brightest = lum[Math.floor(lum.length * 0.98)] || 1;
            read = (texel, out) => {
              for (let c = 0; c < 3; c++)
                out[c] = Math.min(1, fieldAt(parts[c]!, n, texel, size) / brightest!);
              return true;
            };
          } else {
            const fine = named(ctx, scene, from, ev.id, '`from`').map(itemOf);
            const at = surfaceAtlas(shown, layout, size, world);
            const values = new Float32Array(size * size * 3);
            const known = new Uint8Array(size * size);
            const missed = readSurface(what, at, own, fine, deps, {
              reach: p.reach ?? Math.hypot(...[0, 1, 2].map((k) => at.max[k]! - at.min[k]!)) * 0.04,
              put: (texel, v) => {
                values.set(v, texel * 3);
                known[texel] = 1;
              },
              warnings,
            });
            if (missed > 0.98)
              throw new OperatorError(
                `Nothing of ${from.map((n) => `'${n}'`).join(', ')} lies near '${t.object.name}': put them in the same place, or give a larger \`reach\``,
              );
            if (missed > 0.02)
              warnings.push(
                `${Math.round(missed * 100)} % of the surface found nothing within \`reach\` and took over what is beside it`,
              );
            read = (texel, out) => {
              for (let c = 0; c < 3; c++) out[c] = values[texel * 3 + c]!;
              return !!known[texel];
            };
            atlas ??= at;
          }
        }
        atlas ??= surfaceAtlas(t.mesh, uvs, size, scale);

        // ---- into the painting or an image
        const v = [0, 0, 0];
        let sum = 0;
        for (const texel of atlas.texels) if (read(texel, v)) sum += (v[0]! + v[1]! + v[2]!) / 3;
        const result = {
          what,
          to,
          size,
          samples,
          mean: round(atlas.texels.length ? sum / atlas.texels.length : 0, 4),
          ...(brightest !== undefined ? { brightest: round(brightest, 4) } : {}),
        };
        if (paint) {
          const report = paintReport(ctx, t, paint, begun);
          const laid = LAID[what]!;
          const [r, g, b] = linearOf(p.color ?? laid.color);
          const amount = p.amount ?? laid.amount;
          const record = repaint(paint, (px, a) => {
            for (const texel of a.texels) {
              if (!read(texel, v)) continue;
              if (what === 'COLOR') blendTexel(px, texel, 'MIX', v[0]!, v[1]!, v[2]!, amount);
              else if (what === 'LIGHT') blendTexel(px, texel, 'MULTIPLY', v[0]!, v[1]!, v[2]!, amount);
              else blendTexel(px, texel, laid.blend, r, g, b, v[0]! * amount);
            }
          });
          ctx.doc.setMeshPaint(t.id, record);
          return { ...report, ...result, strokes: 0, warnings: [...report.warnings, ...warnings] };
        }
        const picture = new Uint8ClampedArray(size * size * 4);
        const srgb = what === 'COLOR' || what === 'LIGHT';
        for (const texel of atlas.texels) {
          if (!read(texel, v)) continue;
          const o = texel * 4;
          for (let c = 0; c < 3; c++)
            picture[o + c] =
              what === 'NORMAL'
                ? (v[c]! * 0.5 + 0.5) * 255
                : (srgb ? linearToSrgb(v[c]!) : what === 'OCCLUSION' ? 1 - v[c]! : v[c]!) * 255;
          picture[o + 3] = 255;
        }
        fillHoles(picture, size);
        for (let i = 3; i < picture.length; i += 4) picture[i] = 255;
        const name = p.name ?? `${t.object.name} ${NAMES[what]}`;
        const id = ctx.doc.addImage({
          name,
          mime: 'image/png',
          width: size,
          height: size,
          data: encodePNG({ width: size, height: size, data: picture }),
        });
        if (mapped)
          warnings.push(
            `'${t.object.name}' ${t.mesh.uvs ? 'was unwrapped for it' : 'was unwrapped'}: the image lies on its new UV map`,
          );
        return {
          object: t.object.name,
          ...result,
          image: ctx.doc.getImage(id)!.name,
          image_id: id,
          warnings,
        };
      },
    }),
  );
}

/** Colours or normals of a surface (or of finer ones over it), texel by texel; the share that found none. */
function readSurface(
  what: 'COLOR' | 'NORMAL',
  atlas: SurfaceAtlas,
  own: RenderItem,
  fine: RenderItem[],
  deps: BakeDeps,
  o: { reach: number; put: (texel: number, v: Vec3) => void; warnings: string[] },
): number {
  const reader = new SurfaceReader([own], deps);
  const out: Vec3 = [0, 0, 0];
  const frames = what === 'NORMAL' ? mapFrames(atlas, own.mesh, own.worldMatrix) : null;
  const inst = reader.instance(own.id);
  if (inst < 0) return 1;
  const places = new TexelPlaces(atlas, reader, inst);
  const it = reader.integrator;
  const p = places.place;
  if (!fine.length && what === 'COLOR') {
    readTexels(atlas, reader, own, (texel, s) => o.put(texel, [s.baseR, s.baseG, s.baseB].map(unit) as Vec3));
    o.warnings.push(...reader.warnings);
    return 0;
  }
  const over = fine.length ? new SurfaceReader(fine, deps) : null;
  if (over) o.warnings.push(...over.warnings);
  let missed = 0;
  const m: Vec3 = [0, 0, 1];
  for (let k = 0; k < atlas.texels.length; k++) {
    if (!places.at(k)) continue;
    it.surfaceAt(inst, p.tri, p.b1, p.b2, atlas.texel, true);
    const [x, y, z] = it.isect.ray as unknown as number[];
    const [nx, ny, nz] = [it.nrmX, it.nrmY, it.nrmZ];
    let from = it;
    let s;
    if (over) {
      if (!over.across(x!, y!, z!, nx, ny, nz, o.reach)) {
        missed++;
        continue;
      }
      from = over.integrator;
      const h = from.isect;
      s = from.surfaceAt(h.inst, h.tri, h.b1, h.b2, atlas.texel);
    } else s = it.surfaceAt(inst, p.tri, p.b1, p.b2, atlas.texel);
    if (frames) {
      m[0] = from.nrmX;
      m[1] = from.nrmY;
      m[2] = from.nrmZ;
      inMapFrame(frames, atlas.tri[k]!, nx, ny, nz, m, out);
      o.put(atlas.texels[k]!, out);
    } else o.put(atlas.texels[k]!, [s.baseR, s.baseG, s.baseB].map(unit) as Vec3);
  }
  return atlas.texels.length ? missed / atlas.texels.length : 1;
}

const unit = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);
