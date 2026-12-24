import type * as Y from 'yjs';
import type { Mat4 } from '../math/types';
import type { SceneDoc } from '../doc/scene-doc';
import { docChangeToken } from '../doc/change-token';
import type { ParticleSystemData } from '../doc/types';
import type { EvaluatedObject } from '../eval/evaluate';
import type { EvalError, FrameState } from '../eval/frame-state';
import { frameInput } from '../eval/frame-input';
import { sameGeometry } from '../instancing/mesh-compare';
import { invertAffine, mulAffine } from '../instancing/matrix';
import type { EvaluatedInstance } from '../instancing/types';
import { createMesh, type MeshData } from '../mesh/types';
import { isModifierEnabled, isModifierTimeDependent, modifierDependencies } from '../modifiers';
import { ceilingOver, coverMap, smoothCoverAt, type CoverItem, type CoverOptions } from './cover';
import {
  MAX_SOURCE_DEPTH,
  ParticleEmitter,
  emissionProblem,
  emitterKey,
  matrixScale,
  type EmitterInput,
} from './emitter';
import { SpriteWriter, particlePick, particleSize, spriteKey, tumbling, type ParticleNow } from './life';
import type { EmitterSettings } from './settings';
import { sceneAir, type Air } from './fields';
import { EmitterTracks, emitterSettingsOf, emittersOf, inWind, storedEmitterSettings } from './tracks';
import { MAX_EMITTER_PARTICLES, MAX_SCENE_PARTICLES, type CoverMap, type SpriteBatch } from './types';
import { restPlaces, swarmBatch, swarmOf, type SwarmData } from './swarm';
import { aroundBatch, driftOf } from './weather';

/*
 * The effects of a scene at one frame: every emitter (particle system of type EMITTER) of a visible
 * object as soft particles (EvaluatedScene.sprites) or copies of objects (EvaluatedScene.instances).
 * What an emitter gave for the same frame and inputs is kept, so that moving the viewport's camera or
 * another object does not compute it again.
 */

export interface EffectsContext {
  doc: SceneDoc;
  frame: number;
  forRender: boolean;
  fs: FrameState;
  /** The scene's objects as evaluated at the frame. */
  objects: readonly EvaluatedObject[];
  byId: ReadonlyMap<string, EvaluatedObject>;
  /** Matrices of simulated bodies at a frame, null when nothing is simulated. */
  simulatedAt(frame: number): ReadonlyMap<string, Mat4> | null;
}

export interface EffectsResult {
  sprites: SpriteBatch[];
  instances: EvaluatedInstance[];
  errors: EvalError[];
}

/** Whether any object of the scene has an emitter or a swarm. */
export function hasEmitters(
  objects: Iterable<Pick<EvaluatedObject['data'], 'particle_systems' | 'swarm'>>,
): boolean {
  for (const o of objects) if (o.swarm || (o.particle_systems?.length && emittersOf(o).length)) return true;
  return false;
}

/** Particles there may be of an emitter at once, at the most over the film. */
export function expectedParticles(
  s: EmitterSettings,
  peakRate: number,
  parent: { settings: EmitterSettings; peak: number; peakRate: number } | null,
): number {
  if (s.emit_from === 'VIEW' || s.emit_from === 'SKY') return Math.ceil(s.count);
  if (s.source) {
    if (!parent) return 0;
    if (s.source.on === 'TRAIL') return Math.ceil(parent.peak * peakRate * s.lifetime);
    const events =
      parent.peakRate * Math.max(s.lifetime, 0) + parent.settings.bursts.reduce((n, b) => n + b.count, 0);
    return Math.ceil(events * s.source.count);
  }
  let burst = 0;
  for (const b of s.bursts)
    burst += b.count * Math.min(b.repeat, Math.ceil((s.lifetime * 24) / Math.max(0.1, b.every)) + 1);
  return Math.ceil(peakRate * s.lifetime + burst);
}

/** One emitter as the frame needs it. */
interface System {
  object: EvaluatedObject;
  stored: ParticleSystemData;
  settings: EmitterSettings;
  parent: System | null;
  peakRate: number;
  peak: number;
  shown: boolean;
}

interface Kept<T> {
  key: string;
  value: T;
  used: number;
  /** The record it was worked out from. */
  of?: unknown;
}

interface EffectCache {
  /** What stands still in the scene, and the cover maps of it by their options. */
  items: CoverItem[];
  covers: Map<string, Kept<CoverMap | null>>;
  ceilings: Map<string, number>;
  /** Results by object, system and evaluation mode. */
  results: Map<string, Kept<Result>>;
  gen: number;
  /** Changes with `items`. */
  scene: number;
}

interface Result {
  batch: SpriteBatch | null;
  instances: EvaluatedInstance[];
  errors: string[];
}

const caches = new WeakMap<Y.Doc | SceneDoc, EffectCache>();
const MAX_COVERS = 24;

function cacheOf(doc: SceneDoc): EffectCache {
  const at = doc.ydoc ?? doc;
  let c = caches.get(at);
  if (!c)
    caches.set(
      at,
      (c = { items: [], covers: new Map(), ceilings: new Map(), results: new Map(), gen: 0, scene: 0 }),
    );
  return c;
}

/** Drops what is kept of a document's effects. */
export function clearEffectCache(doc: SceneDoc): void {
  caches.delete(doc.ydoc ?? doc);
}

const NOTHING: EffectsResult = { sprites: [], instances: [], errors: [] };

/** The effects of the scene at the frame of `ctx`. */
export function evaluateEffects(ctx: EffectsContext): EffectsResult {
  const owners = ctx.objects.filter(
    (o) => o.data.swarm || (o.data.particle_systems?.length && emittersOf(o.data).length),
  );
  if (!owners.length) return NOTHING;
  const run = new EffectRun(ctx, owners);
  return run.result();
}

class EffectRun {
  private readonly tracks: EmitterTracks;
  private readonly air: Air | null;
  private readonly airKey: string;
  private readonly cache: EffectCache;
  private readonly errors: EvalError[] = [];
  private readonly fps: number;
  private readonly gravity: [number, number, number];
  private stillItems: CoverItem[] | null = null;

  constructor(
    private readonly ctx: EffectsContext,
    private readonly owners: readonly EvaluatedObject[],
  ) {
    this.cache = cacheOf(ctx.doc);
    this.cache.gen++;
    const air = sceneAir(ctx.doc);
    this.air = air?.at(ctx.frame) ?? null;
    this.airKey = air?.key ?? '';
    this.tracks = new EmitterTracks(
      ctx,
      owners.map((o) => o.id),
    );
    const scene = ctx.doc.getScene();
    this.fps = scene.fps > 0 ? scene.fps : 24;
    const g = scene.use_gravity === false ? [0, 0, 0] : scene.gravity;
    this.gravity = [g[0], g[1], g[2]];
  }

  private seen(o: EvaluatedObject): boolean {
    return this.ctx.forRender ? o.renderVisible : o.visible;
  }

  private say(o: EvaluatedObject, message: string): void {
    const source = `fx:${o.id}`;
    if (!this.errors.some((e) => e.source === source && e.message === message))
      this.errors.push({ source, message });
  }

  result(): EffectsResult {
    const systems: System[] = [];
    for (const o of this.owners) systems.push(...this.systemsOf(o));
    const drawn = systems.filter((s) => s.shown && s.settings.draw !== 'NONE');
    // room for all: every emitter gives up the same share
    let total = 0;
    for (const s of drawn) total += Math.min(s.peak, MAX_EMITTER_PARTICLES);
    const share = total > MAX_SCENE_PARTICLES ? MAX_SCENE_PARTICLES / total : 1;
    const out: EffectsResult = { sprites: [], instances: [], errors: this.errors };
    for (const s of drawn) {
      if (s.peak > MAX_EMITTER_PARTICLES)
        this.say(
          s.object,
          `'${s.stored.name}' would have ${s.peak} particles: ${MAX_EMITTER_PARTICLES} are drawn at most`,
        );
      if (share < 1)
        this.say(
          s.object,
          `'${s.stored.name}' draws ${Math.round(share * 100)} % of its particles: the scene's emitters ` +
            `would have ${total}, ${MAX_SCENE_PARTICLES} are drawn at most`,
        );
      const r = this.draw(s, share);
      for (const e of r.errors) this.say(s.object, e);
      if (r.batch) out.sprites.push(r.batch);
      for (const i of r.instances) out.instances.push(i);
    }
    for (const o of this.owners) {
      const stored = o.data.swarm && (frameInput(this.ctx.doc).rawById.get(o.id) ?? o.data);
      const s = stored && this.seen(o) ? swarmOf(stored) : null;
      const batch = s && this.swarm(o, s);
      if (batch) out.sprites.push(batch);
    }
    for (const [k, v] of this.cache.results) if (v.used < this.cache.gen - 8) this.cache.results.delete(k);
    return out;
  }

  /** The emitters of an object, each with the one it takes its births from. */
  private systemsOf(o: EvaluatedObject): System[] {
    const list = emittersOf(o.data);
    const input = frameInput(this.ctx.doc);
    const curves = input.curves.get(`object:${o.id}`);
    const byName = new Map<string, System>();
    const out = list.map((p): System => {
      const stored = emittersOf(input.rawById.get(o.id) ?? o.data).find((q) => q.id === p.id) ?? p;
      const { errors } = storedEmitterSettings(stored);
      const own = this.tracks.moves(o.id) ? emitterSettingsOf(p) : storedEmitterSettings(stored);
      const settings = inWind(own.settings, this.air, o.worldMatrix);
      for (const e of errors) this.say(o, `'${p.name}': ${e}`);
      let peakRate = settings.rate;
      for (const fc of curves ?? [])
        if (fc.path === `particle_systems["${p.name}"].rate`)
          for (const k of fc.keyframes) if (k.value > peakRate) peakRate = k.value;
      const shown =
        this.seen(o) && (this.ctx.forRender ? p.show_render !== false : p.show_viewport !== false);
      const s: System = { object: o, stored, settings, parent: null, peakRate, peak: 0, shown };
      if (!byName.has(p.name)) byName.set(p.name, s);
      return s;
    });
    for (const s of out) {
      const from = s.settings.source?.system;
      if (!from) continue;
      s.parent = byName.get(from) ?? null;
      if (!s.parent && s.shown)
        this.say(o, `'${s.stored.name}' is born from '${from}', which is not an emitter of '${o.name}'`);
    }
    const peakOf = (s: System, depth: number): number => {
      if (s.peak) return s.peak;
      if (depth > MAX_SOURCE_DEPTH) return 0;
      const parent = s.parent && {
        settings: s.parent.settings,
        peak: peakOf(s.parent, depth + 1),
        peakRate: s.parent.peakRate,
      };
      return (s.peak = expectedParticles(s.settings, s.peakRate, parent));
    };
    for (const s of out) peakOf(s, 0);
    return out;
  }

  /** The lights of a swarm; those that rest lie on the ground under their places. */
  private swarm(o: EvaluatedObject, s: SwarmData): SpriteBatch | null {
    const rests = s.points.some((p) => p.form === 'REST');
    if (rests) this.items();
    const key = JSON.stringify([this.ctx.frame, this.fps, o.worldMatrix, rests && this.cache.scene]);
    const slot = `${o.id}\u0000swarm\u0000${this.ctx.forRender ? 'R' : 'V'}`;
    const kept = this.cache.results.get(slot);
    // (its settings are one object for as long as the document holds them)
    if (kept && kept.key === key && kept.of === s) {
      kept.used = this.cache.gen;
      return kept.value.batch;
    }
    const heights = new Map<number, Float32Array | null>();
    const ground = (k: number): Float32Array | null => {
      if (s.points[k].form !== 'REST') return null;
      let h = heights.get(k);
      if (h === undefined) heights.set(k, (h = this.groundUnder(s, k, o.worldMatrix)));
      return h;
    };
    const batch = swarmBatch(s, {
      id: `${o.id}:swarm`,
      ownerId: o.id,
      matrix: o.worldMatrix,
      frame: this.ctx.frame,
      fps: this.fps,
      ground,
    });
    if (batch) batch.key = spriteKey(batch);
    const value = { batch, instances: [], errors: [] };
    this.cache.results.set(slot, { key, value, used: this.cache.gen, of: s });
    return batch;
  }

  /** How far the ground under each light of a REST point lies above (below) that point. */
  private groundUnder(s: SwarmData, k: number, m: Readonly<Mat4>): Float32Array | null {
    const at = restPlaces(s, k, m);
    const scale = matrixScale(m) || 1;
    const p = s.points[k];
    const [x, y, z] = [0, 1, 2].map(
      (c) => m[c] * p.at[0] + m[4 + c] * p.at[1] + m[8 + c] * p.at[2] + m[12 + c],
    );
    // (under the roof or the tree the place is under)
    const ceiling = ceilingOver(this.items(), x, y, z + 0.3);
    const r = [4, 8, 16, 32, 64, 128].find((q) => q >= p.radius * scale + 1) ?? 200;
    const map = this.cover({ below: ceiling, area: { x, y, r } });
    if (!map) return null;
    const out = new Float32Array(s.count);
    const most = 2 + p.radius * scale * 0.6;
    for (let i = 0; i < s.count; i++) {
      const h = smoothCoverAt(map, at[i * 3], at[i * 3 + 1]) - at[i * 3 + 2];
      if (Math.abs(h) < most) out[i] = h / scale;
    }
    return out;
  }

  /** What an emitter shows, kept from an earlier evaluation when nothing it depends on has changed. */
  private draw(s: System, share: number): Result {
    const { ctx, cache } = this;
    const { doc } = ctx;
    // where it is and how it is set: its own state, or that of the whole document when that moves
    const state = this.tracks.travels(s.object.id) ? docChangeToken(doc) : s.object.worldMatrix.join();
    if (state === null) return this.compute(s, share);
    const slot = `${s.object.id}\u0000${s.stored.id}\u0000${ctx.forRender ? 'R' : 'V'}`;
    const parts: unknown[] = [ctx.frame, this.fps, this.gravity, share, state, this.airKey];
    if (this.needsCover(s)) {
      this.items();
      parts.push(cache.scene);
    }
    for (let p: System | null = s, n = 0; p && n <= MAX_SOURCE_DEPTH; p = p.parent, n++)
      parts.push(p.stored.name, p.stored.emitter ?? null);
    parts.push(s.object.name, s.object.meshKey ?? '');
    for (let p: System | null = s, n = 0; p && n <= MAX_SOURCE_DEPTH; p = p.parent, n++) {
      const other = p.settings.mesh_of ? this.meshObject(p) : null;
      if (other) parts.push(other.id, other.meshKey ?? '', other.worldMatrix);
    }
    for (const name of s.settings.draw === 'OBJECTS' ? this.things(s.settings.objects, s, null) : [])
      parts.push(name.id, name.data.scale);
    const key = JSON.stringify(parts);
    const kept = cache.results.get(slot);
    if (kept && kept.key === key) {
      kept.used = cache.gen;
      return kept.value;
    }
    const value = this.compute(s, share);
    cache.results.set(slot, { key, value, used: cache.gen });
    return value;
  }

  private needsCover(s: System): boolean {
    for (let p: System | null = s, n = 0; p && n <= MAX_SOURCE_DEPTH; p = p.parent, n++) {
      const q = p.settings;
      if (q.emit_from === 'VIEW' ? q.shelter || q.on_ground : q.collide === 'SCENE') return true;
    }
    return false;
  }

  private compute(s: System, share: number): Result {
    const { ctx } = this;
    const out: Result = { batch: null, instances: [], errors: [] };
    const { settings } = s;
    const id = `${s.object.id}:${s.stored.id}`;
    const scale = matrixScale(s.object.worldMatrix);
    if (!(scale > 0)) return out;
    if (settings.emit_from === 'VIEW' || settings.emit_from === 'SKY') {
      if (settings.draw === 'OBJECTS') {
        out.errors.push(`'${s.stored.name}': emit_from ${settings.emit_from} draws sprites, not objects`);
        return out;
      }
      const [dx, dy, dz] = driftOf(settings);
      const falls = dz < -0.05;
      const slant = (d: number) => (falls ? Math.max(-3, Math.min(3, d / dz)) : 0);
      const cover =
        settings.shelter || settings.on_ground
          ? this.cover({ slantX: settings.shelter ? slant(dx) : 0, slantY: settings.shelter ? slant(dy) : 0 })
          : null;
      out.batch = aroundBatch({
        id,
        ownerId: s.object.id,
        settings,
        key: emitterKey(settings.seed, s.object.name, s.stored.name),
        frame: ctx.frame,
        fps: this.fps,
        scale,
        share,
        cover,
      });
      return out;
    }
    const problem = s.settings.source ? null : emissionProblem(settings, this.emissionMesh(s));
    if (problem) {
      out.errors.push(`'${s.stored.name}': ${problem}`);
      return out;
    }
    const input = this.inputOf(s, share, 0);
    if (!input) return out;
    const emitter = new ParticleEmitter(input);
    if (settings.draw === 'OBJECTS') this.copies(s, emitter, id, out);
    else this.sprites(s, emitter, id, scale, out);
    if (emitter.cut > 0 && s.peak <= MAX_EMITTER_PARTICLES)
      out.errors.push(
        `'${s.stored.name}' has more than ${MAX_EMITTER_PARTICLES} particles at once: the rest is left out`,
      );
    return out;
  }

  private sprites(s: System, emitter: ParticleEmitter, id: string, scale: number, out: Result): void {
    const { settings } = s;
    const M = s.object.worldMatrix;
    const l = Math.hypot(M[8], M[9], M[10]) || 1;
    const up: [number, number, number] | null =
      settings.flat || settings.shape === 'RING' ? [M[8] / l, M[9] / l, M[10] / l] : null;
    const writer = new SpriteWriter(settings, this.ctx.frame / this.fps, up);
    const now = { ...PARTICLE };
    emitter.each(this.ctx.frame, (p) => {
      now.x = p.x;
      now.y = p.y;
      now.z = p.z;
      now.vx = p.vx;
      now.vy = p.vy;
      now.vz = p.vz;
      now.life01 = p.life01;
      now.aloft = (p.age - p.lying) / Math.sqrt(p.scale);
      now.lying = p.lying / Math.sqrt(p.scale);
      now.key = p.key;
      now.scale = p.scale;
      writer.add(now);
    });
    out.batch = writer.batch(id, s.object.id, scale);
  }

  /** The particles as copies of objects. */
  private copies(s: System, emitter: ParticleEmitter, id: string, out: Result): void {
    const { settings } = s;
    const things = this.things(settings.objects, s, out);
    if (!things.length) return;
    emitter.each(this.ctx.frame, (p) => {
      const thing = things[particlePick(p.key, things.length)];
      const size = particleSize(settings, p.key, p.life01) * p.scale;
      if (!(size > 1e-6)) return;
      const slow = Math.sqrt(p.scale);
      const [x, y, z, w] = tumbling(settings, p.key, (p.age - p.lying) / slow, p.lying / slow);
      // rotation times the size of the particle and of the thing itself
      const [sx, sy, sz] = thing.data.scale;
      const a = size * sx;
      const b = size * sy;
      const c = size * sz;
      out.instances.push({
        id: `${id}:${p.key}`,
        ownerId: s.object.id,
        sourceId: thing.id,
        particle: true,
        matrix: [
          (1 - 2 * (y * y + z * z)) * a,
          2 * (x * y + z * w) * a,
          2 * (x * z - y * w) * a,
          0,
          2 * (x * y - z * w) * b,
          (1 - 2 * (x * x + z * z)) * b,
          2 * (y * z + x * w) * b,
          0,
          2 * (x * z + y * w) * c,
          2 * (y * z - x * w) * c,
          (1 - 2 * (x * x + y * y)) * c,
          0,
          p.x,
          p.y,
          p.z,
          1,
        ],
      });
    });
  }

  /** The objects with a surface that `names` (ids or names of objects or collections) stand for. */
  private things(names: readonly string[], s: System, out: Result | null): EvaluatedObject[] {
    const { objects, byId, doc } = this.ctx;
    const found: EvaluatedObject[] = [];
    for (const name of names) {
      const o = byId.get(name) ?? objects.find((x) => x.name === name);
      if (o) {
        if (o.mesh) found.push(o);
        else out?.errors.push(`'${s.stored.name}': '${o.name}' has no surface to copy`);
        continue;
      }
      const c = doc.getCollection(name) ?? doc.listCollections().find((x) => x.name === name);
      if (c) found.push(...objects.filter((x) => x.data.collection === c.id && x.mesh));
      else out?.errors.push(`'${s.stored.name}': there is no object or collection '${name}'`);
    }
    if (!names.length) out?.errors.push(`'${s.stored.name}' draws OBJECTS but names none in 'objects'`);
    return found;
  }

  /** The surface particles start from: before the deformation that changes from frame to frame. */
  private emissionMesh(s: System): MeshData | null {
    const o = this.meshObject(s);
    if (!o) return null;
    const mesh = (this.meshStill(o) ? o.mesh : o.baseMesh) ?? o.baseMesh ?? null;
    return mesh && o !== s.object ? seenFrom(mesh, o.worldMatrix, s.object.worldMatrix) : mesh;
  }

  /** The same surface as it is bent at this frame, null when it always looks the same. */
  private posedMesh(s: System): MeshData | null {
    if (s.settings.emit_from !== 'SURFACE') return null;
    const o = this.meshObject(s);
    if (!o?.mesh || this.meshStill(o)) return null;
    return o !== s.object ? seenFrom(o.mesh, o.worldMatrix, s.object.worldMatrix) : o.mesh;
  }

  /** The object whose mesh an emitter's particles start from. */
  private meshObject(s: System): EvaluatedObject | null {
    const name = s.settings.mesh_of;
    if (!name) return s.object;
    const { byId, objects } = this.ctx;
    return byId.get(name) ?? objects.find((o) => o.name === name) ?? null;
  }

  private inputOf(s: System, share: number, depth: number): EmitterInput | null {
    const { object, stored, settings } = s;
    let parent: EmitterInput | null = null;
    if (settings.source) {
      if (!s.parent || depth >= MAX_SOURCE_DEPTH) return null;
      parent = this.inputOf(s.parent, share, depth + 1);
      if (!parent) return null;
    }
    return {
      at: this.tracks.of(object.id, stored),
      key: emitterKey(settings.seed, object.name, stored.name),
      fps: this.fps,
      gravity: this.gravity,
      mesh: this.emissionMesh(s),
      posed: this.posedMesh(s),
      cover: settings.collide === 'SCENE' ? this.landing(s) : null,
      parent,
      share,
    };
  }

  // ---------------------------------------------------------------- what stands still

  /** Whether an object's surface is the same at every frame. */
  private meshStill(o: EvaluatedObject): boolean {
    const flags = { forRender: this.ctx.forRender, editMode: false };
    for (const m of o.data.modifiers)
      if (
        isModifierEnabled(m, flags) &&
        (isModifierTimeDependent(m) || modifierDependencies(m).some((d) => !this.tracks.isStill(d)))
      )
        return false;
    const input = frameInput(this.ctx.doc);
    const data = o.data.data;
    if (data)
      for (const type of ['mesh', 'curve']) {
        const k = `${type}:${data}`;
        if (input.curves.has(k) || input.drivers.has(k) || input.nla.has(k)) return false;
      }
    return true;
  }

  /** Everything that stands still and is seen, with the number that changes when it does. */
  private items(): CoverItem[] {
    if (this.stillItems) return this.stillItems;
    const { cache } = this;
    const list: CoverItem[] = [];
    for (const o of this.ctx.objects) {
      if (!o.mesh || !this.seen(o) || o.simulated || o.data.display_type === 'WIRE') continue;
      if (!this.tracks.isStill(o.id)) continue;
      const water = stillWater(o);
      if (water) list.push(water);
      if (water || !this.meshStill(o)) continue;
      list.push({ mesh: o.mesh, matrix: o.worldMatrix });
    }
    const same =
      list.length === cache.items.length &&
      list.every((a, i) => {
        const b = cache.items[i];
        if (a.mesh !== b.mesh && !sameGeometry(a.mesh, b.mesh)) return false;
        for (let k = 0; k < 16; k++) if (a.matrix[k] !== b.matrix[k]) return false;
        return true;
      });
    if (!same) {
      cache.items = list;
      cache.covers.clear();
      cache.ceilings.clear();
      cache.scene++;
    }
    return (this.stillItems = cache.items);
  }

  private cover(opts: CoverOptions): CoverMap | null {
    const items = this.items();
    const { covers, gen } = this.cache;
    const key = JSON.stringify([opts.slantX, opts.slantY, opts.below, opts.area], (_, v: unknown) =>
      v === Infinity ? 'inf' : v,
    );
    const kept = covers.get(key);
    if (kept) {
      kept.used = gen;
      return kept.value;
    }
    if (covers.size >= MAX_COVERS) {
      const oldest = [...covers].sort((a, b) => a[1].used - b[1].used)[0];
      covers.delete(oldest[0]);
    }
    const value = coverMap(items, opts);
    covers.set(key, { key, value, used: gen });
    return value;
  }

  /** What the particles of an emitter can land on: the surfaces under the ceiling it is under. */
  private landing(s: System): CoverMap | null {
    const { object, settings } = s;
    if (!this.tracks.isStill(object.id)) return this.cover({});
    const M = object.worldMatrix;
    const scale = matrixScale(M);
    const at = `${M[12]},${M[13]},${M[14]}`;
    const items = this.items();
    let below = this.cache.ceilings.get(at);
    if (below === undefined) {
      below = ceilingOver(items, M[12], M[13], M[14]);
      this.cache.ceilings.set(at, below);
    }
    // as far as they get
    const speed = Math.hypot(...settings.velocity) + Math.abs(settings.speed) + Math.hypot(...settings.wind);
    const reach = Math.max(...settings.extent) + Math.max(...settings.offset.map(Math.abs));
    let far = (speed * settings.lifetime + reach) * scale + 1;
    for (let p = s.parent, n = 0; p && n < MAX_SOURCE_DEPTH; p = p.parent, n++) far += 20 * scale;
    const r = [4, 8, 16, 32, 64, 128].find((x) => x >= far) ?? 200;
    return this.cover({ below, area: { x: M[12], y: M[13], r } });
  }
}

const PARTICLE: ParticleNow = {
  x: 0,
  y: 0,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  life01: 0,
  aloft: 0,
  lying: 0,
  key: 0,
  scale: 1,
};

/** Meshes moved into another object's space, by that move: an emitter asks for the same one every frame. */
const moved = new WeakMap<MeshData, { key: string; mesh: MeshData }>();

/** `mesh` of an object at `from` in the space of one at `to`. */
function seenFrom(mesh: MeshData, from: Readonly<Mat4>, to: Readonly<Mat4>): MeshData {
  const inv = invertAffine(to);
  if (!inv) return mesh;
  const M = mulAffine(inv, from);
  // (what moves together stands still to each other but for rounding)
  const key = Array.from(M, (v) => v.toFixed(5)).join();
  const kept = moved.get(mesh);
  if (kept?.key === key) return kept.mesh;
  const p = mesh.positions;
  const positions = new Array<number>(p.length);
  for (let i = 0; i < p.length; i += 3)
    for (let a = 0; a < 3; a++)
      positions[i + a] = M[a] * p[i] + M[4 + a] * p[i + 1] + M[8 + a] * p[i + 2] + M[12 + a];
  const out: MeshData = { ...mesh, positions };
  moved.set(mesh, { key, mesh: out });
  return out;
}

/** The level of a moving water, which rain falls on as on a floor: where the most of its small waves are. */
function stillWater(o: EvaluatedObject): CoverItem | null {
  const m = o.data.modifiers.find((x) => x.type === 'OCEAN' && x.show_render);
  if (!m) return null;
  const { height, shape, reach } = m.params as { height?: number; shape?: string; reach?: number };
  const matrix = [...o.worldMatrix] as Mat4;
  matrix[14] += Math.min(0.06, 0.5 * (typeof height === 'number' ? height : 0));
  if (shape === 'MESH') return o.baseMesh ? { mesh: o.baseMesh, matrix } : null;
  const r = typeof reach === 'number' ? reach : 4000;
  let mesh = levels.get(r);
  if (!mesh) {
    mesh = createMesh({ positions: [-r, -r, 0, r, -r, 0, r, r, 0, -r, r, 0], faces: [[0, 1, 2, 3]] });
    if (levels.size > 50) levels.clear();
    levels.set(r, mesh);
  }
  return { mesh, matrix, endless: true };
}
const levels = new Map<number, MeshData>();
