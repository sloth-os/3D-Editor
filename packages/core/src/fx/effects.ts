import type { Mat4, Vec3 } from '../math/types';
import { decompose4 } from '../math/mat4';
import type { EffectRecord, FCurve, FModifierData, Keyframe, ParticleSystemData } from '../doc/types';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { hash01 } from '../instancing/random';

import { createIcoSphere, createPlane } from '../mesh/primitives';
import { meshBounds, type MeshData } from '../mesh/types';
import { newId } from '../util/id';
import { emitterKey, matrixScale, surfaceArea } from './emitter';
import { expectedParticles } from './evaluate';
import {
  DEBRIS,
  EFFECT_PRESETS,
  type EffectBuild,
  type EffectLight,
  type EffectPreset,
  type EffectPresetName,
} from './presets';
import { emitterChanges, normalizeEmitterSettings, type EmitterPatch } from './settings';

/*
 * Effects in a document: an empty that carries the emitters of a preset, with the light and the pieces
 * of stone that belong to it as its children. The empty's place, turn and scale are the effect's, so it
 * is moved, animated, parented, hidden and removed like any object. What it was made with stays on it
 * (ObjectData.effect), so that it can be changed and made again: `writeEffect` does both.
 */

/** What an effect is made with, besides its preset and its place. */
export interface EffectOptions {
  /** Frame at which it starts or happens; null: it has always been running. */
  frame: number | null;
  /** Frames it goes on; null: without end. */
  length: number | null;
  intensity: number;
  color: Vec3 | null;
  seed: number;
  /** Width and depth (m) of presets with an area; null: the preset's. */
  area: [number, number] | null;
  /** Speed of the air (m/s, world axes); null: what the preset has. */
  wind: Vec3 | null;
  light: boolean;
  /** Object whose surface the effect covers; null: none. */
  surface: string | null;
}

export const EFFECT_OPTION_DEFAULTS: Readonly<EffectOptions> = Object.freeze({
  frame: null,
  length: null,
  intensity: 1,
  color: null,
  seed: 0,
  area: null,
  wind: null,
  light: true,
  surface: null,
});

/** The options of an effect as stored: what is missing or wrong takes its default. */
export function effectOptions(e: Pick<EffectRecord, 'options'> | null | undefined): EffectOptions {
  const o = (e?.options ?? {}) as Partial<EffectOptions>;
  const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const numbers = <T extends number[]>(v: unknown, n: number): T | null =>
    Array.isArray(v) && v.length === n && v.every(Number.isFinite) ? (v as T) : null;
  return {
    frame: typeof o.frame === 'number' ? o.frame : null,
    length: typeof o.length === 'number' && o.length > 0 ? o.length : null,
    intensity: Math.min(10, Math.max(0.05, num(o.intensity, 1))),
    color: numbers<Vec3>(o.color, 3),
    seed: Math.round(num(o.seed, 0)),
    area: numbers<[number, number]>(o.area, 2),
    wind: numbers<Vec3>(o.wind, 3),
    light: o.light !== false,
    surface: typeof o.surface === 'string' ? o.surface : null,
  };
}

/** The preset of a record, null for one this version does not know. */
export function effectPreset(e: Pick<EffectRecord, 'preset'>): EffectPreset | null {
  return Object.hasOwn(EFFECT_PRESETS, e.preset) ? EFFECT_PRESETS[e.preset as EffectPresetName] : null;
}

/** What an effect consists of where it stands. */
export interface EffectPlan extends EffectBuild {
  /** World scale of the object that carries it. */
  scale: number;
  /** First and last frame of it, null where it has none. */
  frames: [number | null, number | null];
}

/** Works out the emitters and the light of an effect carried by object `root`. */
export function planEffect(
  doc: SceneDoc,
  root: string,
  preset: EffectPreset,
  o: EffectOptions,
  changed: Record<string, Record<string, unknown>> = {},
): EffectPlan {
  const M = doc.worldMatrix(root);
  const scale = matrixScale(M) || 1;
  const slow = Math.sqrt(scale);
  const fps = doc.getScene().fps || 24;
  let area = o.area ?? preset.area ?? [1, 1];
  const surface = o.surface ? doc.getObject(o.surface) : null;
  const mesh = surface?.data ? doc.getMesh(surface.data) : null;
  // the surface that burns, in square metres at scale 1
  const covers =
    surface && mesh ? (surfaceArea(mesh) * matrixScale(doc.worldMatrix(surface.id)) ** 2) / scale ** 2 : 0;
  if (covers > 0 && preset.area) area = [Math.sqrt(covers * 0.6), Math.sqrt(covers * 0.6)];
  else if (preset.area && o.area) area = [o.area[0] / scale, o.area[1] / scale];
  const build = preset.build({
    frame: o.frame,
    length: preset.kind === 'ONCE' ? null : o.length,
    fps,
    slow,
    intensity: o.intensity,
    color: o.color,
    area,
    ground: M[14],
  });
  const emitters: Record<string, EmitterPatch> = {};
  for (const [name, patch] of Object.entries(build.emitters)) {
    const e: EmitterPatch = { ...patch };
    if (o.seed) e.seed = o.seed;
    if (covers > 0 && preset.surface?.includes(name)) {
      e.emit_from = 'SURFACE';
      e.mesh_of = surface!.id;
      e.offset = [0, 0, 0];
      e.pull = 0;
      e.speed = Math.max(e.speed ?? 0, 0.5 * (e.size ?? 0.05) * 6);
      if (!preset.area) e.rate = Math.min(4000, (e.rate ?? 0) * Math.min(40, Math.max(0.5, covers)));
    }
    if (o.wind) {
      if (e.emit_from === 'VIEW') {
        // the weather goes the way the wind blows instead of its own; what lies on the ground stays there
        if (!(e.on_ground && (e.flat || e.shape === 'RING' || !e.velocity))) {
          e.velocity = [0, 0, e.velocity?.[2] ?? 0];
          e.wind = o.wind;
        }
      } else if ((e.drag ?? 0) > 0) e.wind = o.wind;
    }
    emitters[name] = e;
  }
  for (const [name, patch] of Object.entries(changed))
    emitters[name] = { ...emitters[name], ...(patch as EmitterPatch) };
  const seconds = preset.seconds ?? 0;
  const from = o.frame;
  const to =
    from === null
      ? null
      : preset.kind === 'ONCE'
        ? Math.ceil(from + seconds * fps * slow)
        : o.length === null
          ? null
          : from + o.length;
  return { ...build, emitters, scale, frames: [from, to] };
}

/** What `writeEffect` made of an effect. */
export interface WrittenEffect {
  plan: EffectPlan;
  systems: ParticleSystemData[];
  light: string | null;
  pieces: string[];
}

/**
 * Makes (or makes again) the effect `record` on the object `root`: its emitters, its light with its
 * flicker, and the pieces it throws about. What the user changed of its emitters (`record.emitters`)
 * comes last.
 */
export function writeEffect(
  doc: SceneDoc,
  root: string,
  record: Pick<EffectRecord, 'preset' | 'options' | 'emitters'>,
): WrittenEffect {
  const preset = effectPreset(record);
  if (!preset) throw new Error(`There is no effect '${record.preset}'`);
  const o = effectOptions(record);
  const object = doc.getObject(root)!;
  const before = object.effect ?? null;
  const plan = planEffect(doc, root, preset, o, record.emitters);
  // (a copy of an effect still names the light and pieces of the one it was copied from)
  const own = (id: string | null | undefined): string | null =>
    id && doc.getObject(id)?.parent === root ? id : null;

  const pieces = (before?.pieces ?? []).filter((id) => own(id));
  if (plan.debris && !pieces.length)
    pieces.push(...addPieces(doc, root, object.name, object.collection, plan.debris));
  if (!plan.debris && !plan.water && pieces.length) removePieces(doc, pieces.splice(0));
  if (plan.water) {
    if (!pieces.length) pieces.push(addWater(doc, root, object.name, object.collection));
    writeWater(doc, pieces[0], plan, o);
  }

  let light = own(before?.light);
  if (plan.light && o.light)
    light = writeLight(doc, root, light, plan.light, plan, o, object.name, object.collection);
  else if (light) {
    removeLight(doc, light);
    light = null;
  }

  const old = new Map((object.particle_systems ?? []).map((p) => [p.name, p]));
  const systems = Object.entries(plan.emitters).map(([name, patch]): ParticleSystemData => {
    const e = patch.objects?.includes(DEBRIS)
      ? { ...patch, objects: patch.objects.flatMap((x) => (x === DEBRIS ? pieces : [x])) }
      : patch;
    const kept = old.get(name);
    return {
      id: kept?.id ?? newId(),
      name,
      type: 'EMITTER',
      show_viewport: kept?.show_viewport ?? true,
      show_render: kept?.show_render ?? true,
      settings: { instance_type: 'NONE' },
      emitter: emitterChanges(normalizeEmitterSettings(e).settings),
    };
  });
  const scatters = (object.particle_systems ?? []).filter((p) => p.type !== 'EMITTER');
  const options: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o))
    if (JSON.stringify(v) !== JSON.stringify(EFFECT_OPTION_DEFAULTS[k as keyof EffectOptions]))
      options[k] = v;
  doc.updateObject(root, {
    particle_systems: [...scatters, ...systems],
    effect: { preset: record.preset, options, emitters: record.emitters, light, pieces },
  });
  return { plan, systems, light, pieces };
}

/** Removes an effect's light and pieces, and the object itself when it is the empty made for it. */
export function removeEffect(doc: SceneDoc, root: string): number {
  const o = doc.getObject(root);
  if (!o?.effect) return 0;
  const { light, pieces } = o.effect;
  const mine = [light, ...pieces].filter((id): id is string => !!id && doc.getObject(id)?.parent === root);
  removePieces(doc, mine.slice(light && mine[0] === light ? 1 : 0));
  if (light && mine[0] === light) removeLight(doc, light);
  doc.removeObjects([root]);
  return mine.length + 1;
}

// -------------------------------------------------------------------------- the light

/** Names of F-curves: one scalar channel of the light's data. */
const ENERGY = { target_type: 'light', path: 'energy', index: 0 } as const;

function writeLight(
  doc: SceneDoc,
  root: string,
  kept: string | null,
  light: EffectLight,
  plan: EffectPlan,
  o: EffectOptions,
  name: string,
  collection: string,
): string {
  const { scale } = plan;
  // light falls with the square of the distance: what is twice as large needs four times as much
  const watts = light.watts * scale ** 2 * Math.pow(o.intensity, 0.6);
  let id = kept;
  if (!id) {
    const data = doc.addLight({ type: 'POINT', name: `${name} Light` });
    id = doc.addObject({ type: 'LIGHT', name: `${name} Light`, data, parent: root, collection });
  }
  doc.updateObject(id, { location: light.at });
  const data = doc.getObject(id)!.data!;
  doc.updateLight(data, {
    color: light.color,
    energy: watts,
    shadow_soft_size: light.radius * scale,
    use_shadow: false,
  });
  const curve = lightCurve(doc, data, light, plan, o, watts, name);
  if (curve) doc.setFCurve(curve);
  else doc.removeFCurve(fcurveKey({ ...ENERGY, target_id: data }));
  return id;
}

/** How the light of an effect goes on, flickers and goes out, null when it is steady. */
function lightCurve(
  doc: SceneDoc,
  target_id: string,
  light: EffectLight,
  { scale, frames }: EffectPlan,
  o: EffectOptions,
  watts: number,
  name: string,
): FCurve | null {
  const fps = doc.getScene().fps || 24;
  const second = fps * Math.sqrt(scale);
  const key = (frame: number, value: number): Keyframe => ({ frame, value, interpolation: 'LINEAR' });
  const base = { ...ENERGY, target_id, mute: false };
  if (light.flash) {
    const at = o.frame ?? doc.getScene().frame_start ?? 1;
    const keyframes = light.flash.map(([t, share]) => key(at + t * second, share * watts));
    if (!light.every) return { ...base, keyframes, extrapolation: 'CONSTANT' };
    // the first flash of the next round closes this one
    const [t, share] = light.flash[0];
    keyframes.push(key(at + (t + light.every) * second, share * watts));
    return { ...base, keyframes, extrapolation: 'CYCLIC' };
  }
  const [from, to] = frames;
  const keyframes: Keyframe[] = [];
  if (from !== null) keyframes.push(key(from - 1, 0), key(from + 0.25 * second, watts));
  else keyframes.push(key(1, watts));
  if (to !== null)
    keyframes.push(key(Math.max(to, from! + 0.25 * second + 1), watts), key(to + 0.6 * second, 0));
  const modifiers: FModifierData[] = [];
  if (light.flicker) {
    const params: Record<string, number | boolean | string> = {
      blend_type: 'REPLACE',
      scale: Math.max(1.2, light.flicker.seconds * second),
      // the noise stays mostly within a seventh of its strength either way
      strength: watts * light.flicker.share * 3,
      phase: 1 + (Math.abs(o.seed) % 997) + hash01(emitterKey(0, name, 'light'), 0, 0) * 230,
      depth: 1,
    };
    if (from !== null) {
      params.use_restricted_range = true;
      params.frame_start = from;
      params.frame_end = to !== null ? to + 0.6 * second : 1e6;
      params.blend_in = 0.25 * second;
      params.blend_out = to !== null ? 0.6 * second : 0;
    }
    modifiers.push({ type: 'NOISE', params });
    modifiers.push({ type: 'LIMITS', params: { use_min_y: true, min_y: 0 } });
  }
  return { ...base, keyframes, extrapolation: 'CONSTANT', ...(modifiers.length && { modifiers }) };
}

/** Removes the light of an effect with the curve of its flicker. */
function removeLight(doc: SceneDoc, id: string): void {
  const data = doc.getObject(id)?.data;
  doc.removeObjects([id]);
  if (data && !doc.getLight(data)) doc.removeFCurve(fcurveKey({ ...ENERGY, target_id: data }));
}

// -------------------------------------------------------------------------- pieces

/** Removes pieces, and their material once nothing else has it. */
function removePieces(doc: SceneDoc, ids: string[]): void {
  const materials = new Set(ids.flatMap((id) => doc.getObject(id)?.material_slots ?? []));
  doc.removeObjects(ids);
  if (!materials.size) return;
  const used = new Set(doc.listObjects().flatMap((o) => o.material_slots ?? []));
  for (const m of materials) if (m && !used.has(m)) doc.removeMaterial(m);
}

/** The mesh of the water an effect throws up: a hidden seed from which its modifier makes the water. */
function addWater(doc: SceneDoc, root: string, name: string, collection: string): string {
  const material = doc.addMaterial({ name: `${name} Water`, ...THROWN_LOOK });
  return doc.addObject({
    type: 'MESH',
    name: `${name} Water`,
    data: doc.addMesh(`${name} Water`, createPlane({ size: 0.02 })),
    parent: root,
    collection,
    material_slots: [material],
    hide_select: true,
  });
}

/** Clear water in the air: it shines, and what is behind it shows through. */
const THROWN_LOOK = { roughness: 0.06, metallic: 0, ior: 1.333, alpha: 0.62, blend_method: 'BLEND' as const };

function writeWater(doc: SceneDoc, id: string, plan: EffectPlan, o: EffectOptions): void {
  const { params, color } = plan.water!;
  const object = doc.getObject(id)!;
  const kept = object.modifiers.find((m) => m.type === 'THROWN_WATER');
  doc.updateObject(id, {
    modifiers: [
      {
        id: kept?.id ?? newId(),
        name: 'Thrown Water',
        type: 'THROWN_WATER',
        show_viewport: true,
        show_render: true,
        show_in_editmode: true,
        show_expanded: true,
        params: {
          ...params,
          end: plan.frames[1],
          amount: Math.min(4, o.intensity),
          slow: Math.sqrt(plan.scale),
          seed: o.seed,
        },
      },
    ],
  });
  const material = object.material_slots[0];
  if (material) doc.updateMaterial(material, { base_color: [...color, 1] });
}

/** Broken stones of three shapes, about 12 cm in radius, hidden: only their copies are seen. */
function addPieces(doc: SceneDoc, root: string, name: string, collection: string, color: Vec3): string[] {
  const material = doc.addMaterial({
    name: `${name} Debris`,
    base_color: [...color, 1],
    roughness: 0.95,
    metallic: 0,
  });
  return [0, 1, 2].map((i) => {
    const mesh = brokenStone(i);
    return doc.addObject({
      type: 'MESH',
      name: `${name} Debris ${i + 1}`,
      data: doc.addMesh(`${name} Debris ${i + 1}`, mesh),
      parent: root,
      collection,
      material_slots: [material],
      hide_viewport: true,
      hide_render: true,
      hide_select: true,
    });
  });
}

/** A ball cut flat by random planes: what breaks off a wall or a rock. */
export function brokenStone(seed: number, radius = 0.12): MeshData {
  const mesh = createIcoSphere({ subdivisions: 2, radius: 1 });
  const p = mesh.positions;
  for (let c = 0; c < 9; c++) {
    const z = 2 * hash01(seed, c, 0) - 1;
    const r = Math.sqrt(1 - z * z);
    const a = 2 * Math.PI * hash01(seed, c, 1);
    const n = [r * Math.cos(a), r * Math.sin(a), z];
    const d = 0.38 + 0.35 * hash01(seed, c, 2);
    for (let i = 0; i < p.length; i += 3) {
      const h = p[i] * n[0] + p[i + 1] * n[1] + p[i + 2] * n[2] - d;
      if (h > 0) for (let k = 0; k < 3; k++) p[i + k] -= h * n[k];
    }
  }
  const stretch = [1.25 - 0.3 * hash01(seed, 0, 3), 1, 0.65 + 0.3 * hash01(seed, 1, 3)];
  for (let i = 0; i < p.length; i++) p[i] *= radius * stretch[i % 3];
  return mesh;
}

// -------------------------------------------------------------------------- places

/** Local turn (Euler) of an object whose Z axis is to point along `direction`. */
export function turnTowards(direction: Vec3): Vec3 {
  const l = Math.hypot(...direction);
  if (!(l > 1e-9)) return [0, 0, 0];
  const z: Vec3 = [direction[0] / l, direction[1] / l, direction[2] / l];
  if (z[2] > 1 - 1e-9) return [0, 0, 0];
  // its X axis stays level
  const up = Math.abs(z[2]) > 0.9999;
  const q = up ? 1 : Math.hypot(z[0], z[1]);
  const x: Vec3 = up ? [1, 0, 0] : [-z[1] / q, z[0] / q, 0];
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const M: Mat4 = [...x, 0, ...y, 0, ...z, 0, 0, 0, 0, 1] as unknown as Mat4;
  return decompose4(M).rotation;
}

/** The middle of the top of an object's mesh, in its own space; its origin when it has none. */
export function topOf(doc: SceneDoc, id: string): Vec3 {
  const o = doc.getObject(id);
  const mesh = o?.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
  const b = mesh && meshBounds(mesh);
  if (!b) return [0, 0, 0];
  return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.max[2]];
}

/** Particles the emitters of a plan have at once, at most. */
export function planParticles(emitters: Record<string, EmitterPatch>): number {
  const read = new Map(
    Object.entries(emitters).map(([name, e]) => [name, normalizeEmitterSettings(e).settings] as const),
  );
  const count = (name: string, depth: number): number => {
    const s = read.get(name);
    if (!s || depth > 4) return 0;
    const from = s.source && read.get(s.source.system);
    return expectedParticles(
      s,
      s.rate,
      from ? { settings: from, peak: count(s.source!.system, depth + 1), peakRate: from.rate } : null,
    );
  };
  let n = 0;
  for (const [name, s] of read) if (s.draw !== 'NONE') n += count(name, 0);
  return n;
}
