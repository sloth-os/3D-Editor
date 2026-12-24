import type * as Y from 'yjs';
import type { Mat4, Vec3 } from '../math/types';
import { identity4 } from '../math/mat4';
import type { ObjectData, ParticleSystemData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { docChangeToken } from '../doc/change-token';
import { FrameState } from '../eval/frame-state';
import { frameInput, type FrameInput } from '../eval/frame-input';
import { animationInputsKey } from '../physics/rigid-body';
import { stableStringify } from '../util/json';
import { sceneAir, type Air, type SceneAir } from './fields';
import type { EmitterMoment } from './emitter';
import {
  EMITTER_SETTING_NAMES,
  isEmitterSystem,
  normalizeEmitterSettings,
  type EmitterSettings,
} from './settings';

/*
 * Where the emitters of a scene are at every whole frame, and their settings there. Particles in the
 * air now were born during the seconds before, so a frame of a moving torch needs the torch at some
 * hundred earlier frames. An emitter that stands still (nothing in its chain of parents is animated,
 * driven, constrained or simulated) has one answer for all of them. For the others the scene's
 * transforms are evaluated at each frame asked for and kept for the next frame, until an edit changes
 * what they depend on.
 */

/** The settings of an emitter as stored, or as animated at a frame, with the messages about them. */
export function emitterSettingsOf(p: ParticleSystemData): { settings: EmitterSettings; errors: string[] } {
  // a key on a setting that is not stored (it has its default) writes it beside the settings
  let raw = p.emitter as Record<string, unknown> | undefined;
  const loose = p as unknown as Record<string, unknown>;
  for (const k of EMITTER_SETTING_NAMES) if (loose[k] !== undefined) raw = { ...raw, [k]: loose[k] };
  return normalizeEmitterSettings(raw);
}

/** Settings already read, by the stored record: an unchanged document hands out the same ones. */
const read = new WeakMap<object, { settings: EmitterSettings; errors: string[] }>();
export function storedEmitterSettings(p: ParticleSystemData): {
  settings: EmitterSettings;
  errors: string[];
} {
  let r = read.get(p);
  if (!r) read.set(p, (r = emitterSettingsOf(p)));
  return r;
}

/** The emitters of an object. */
export function emittersOf(o: Pick<ObjectData, 'particle_systems'>): ParticleSystemData[] {
  const list = o.particle_systems;
  return Array.isArray(list) ? list.filter(isEmitterSystem) : [];
}

/** Whether the air of a scene carries an emitter's particles: those that drag slows. */
const carried = (s: EmitterSettings): boolean =>
  s.drag > 0 && s.emit_from !== 'VIEW' && s.emit_from !== 'SKY';

/** The settings with the wind of the scene added to their own; weather takes it without its gusts. */
export function inWind(s: EmitterSettings, air: Air | null, at: Readonly<Mat4>): EmitterSettings {
  if (!air?.blows) return s;
  const around = s.emit_from === 'VIEW' && !s.on_ground;
  if (!around && !carried(s)) return s;
  const w: Vec3 = [0, 0, 0];
  air.wind(at[12], at[13], at[14], w, around);
  const k = around ? 0.7 : 1;
  return { ...s, wind: [s.wind[0] + w[0] * k, s.wind[1] + w[1] * k, s.wind[2] + w[2] * k] };
}

const systemKey = (objectId: string, systemId: string) => `${objectId}\u0000${systemId}`;

interface TrackCache {
  /** State of the document it was last checked against. */
  token: string | null;
  /** What the kept transforms depend on. */
  key: string;
  frames: Map<number, Map<string, EmitterMoment>>;
}

const caches = new WeakMap<Y.Doc | SceneDoc, TrackCache>();
/** Most moments kept per document. */
const MAX_MOMENTS = 60_000;

/** Whether keys, drivers or clips change the settings of an object's emitters. */
function settingsMove(input: FrameInput, id: string): boolean {
  const own = (path: string) => path.startsWith('particle_systems');
  const k = `object:${id}`;
  return (
    !!input.curves.get(k)?.some((fc) => own(fc.path)) ||
    !!input.drivers.get(k)?.some((d) => own(d.path)) ||
    input.nla.has(k)
  );
}

export interface TracksInput {
  doc: SceneDoc;
  /** The transforms of the frame shown. */
  fs: FrameState;
  /** Matrices of simulated bodies at a frame, null when nothing is simulated. */
  simulatedAt(frame: number): ReadonlyMap<string, Mat4> | null;
}

export class EmitterTracks {
  private readonly input: FrameInput;
  private readonly still = new Map<string, boolean>();
  private readonly air: SceneAir | null;
  private cache: TrackCache | null = null;
  /** Objects whose emitters are asked about and move, or whose settings change. */
  private readonly moving: string[];

  constructor(
    private readonly ctx: TracksInput,
    /** The objects whose emitters are asked about. */
    owners: readonly string[],
  ) {
    this.input = frameInput(ctx.doc);
    const air = sceneAir(ctx.doc);
    this.air = air;
    // (what is born in a gust goes with it: such an emitter is another one at every frame)
    this.moving = owners.filter(
      (id) =>
        !this.isStill(id) ||
        settingsMove(this.input, id) ||
        (!!air &&
          emittersOf(this.input.rawById.get(id)!).some((p) => carried(storedEmitterSettings(p).settings))),
    );
  }

  /** Whether nothing ever moves object `id`. */
  isStill(id: string): boolean {
    const known = this.still.get(id);
    if (known !== undefined) return known;
    this.still.set(id, false);
    const o = this.input.rawById.get(id);
    const k = `object:${id}`;
    const still =
      !!o &&
      !this.input.curves.get(k)?.some((fc) => !fc.path.startsWith('particle_systems')) &&
      !this.input.drivers.has(k) &&
      !this.input.nla.has(k) &&
      !o.constraints?.length &&
      !o.float &&
      !this.ctx.fs.simulated?.has(id) &&
      (!o.parent || (o.parent_type !== 'BONE' && this.isStill(o.parent)));
    this.still.set(id, still);
    return still;
  }

  /** Whether the emitters of object `id` move or change their settings. */
  moves(id: string): boolean {
    return this.moving.includes(id);
  }

  /** Whether they move or change by themselves, not only because gusts carry what is born there. */
  travels(id: string): boolean {
    return !this.isStill(id) || settingsMove(this.input, id);
  }

  /** The emitter `p` of object `id` at any whole frame. */
  of(id: string, p: ParticleSystemData): (frame: number) => EmitterMoment {
    if (!this.moving.includes(id)) {
      const moment: EmitterMoment = {
        matrix: this.ctx.fs.world(id) ?? identity4(),
        settings: storedEmitterSettings(p).settings,
      };
      return () => moment;
    }
    const key = systemKey(id, p.id);
    return (frame) =>
      this.frame(frame).get(key) ?? { matrix: identity4(), settings: storedEmitterSettings(p).settings };
  }

  /** The moving emitters at a frame. */
  private frame(frame: number): Map<string, EmitterMoment> {
    const cache = (this.cache ??= this.open());
    const hit = cache.frames.get(frame);
    if (hit) return hit;
    const { doc, fs: shown } = this.ctx;
    const fs = shown.frame === frame ? shown : new FrameState(doc, frame, this.ctx.simulatedAt(frame));
    const out = new Map<string, EmitterMoment>();
    for (const id of this.moving) {
      const o = fs.byId.get(id);
      if (!o) continue;
      const matrix = fs.world(id) ?? identity4();
      const keyed = settingsMove(this.input, id);
      const stored = this.input.rawById.get(id);
      emittersOf(o).forEach((p, i) => {
        const settings = keyed
          ? emitterSettingsOf(p).settings
          : storedEmitterSettings(emittersOf(stored ?? o)[i] ?? p).settings;
        out.set(systemKey(id, p.id), {
          matrix,
          settings: inWind(settings, this.air?.at(frame) ?? null, matrix),
        });
      });
    }
    if (cache.frames.size * Math.max(1, out.size) > MAX_MOMENTS) cache.frames.clear();
    cache.frames.set(frame, out);
    return out;
  }

  /** The document's cache, emptied when what its transforms depend on has changed. */
  private open(): TrackCache {
    const { doc, fs } = this.ctx;
    const at = doc.ydoc ?? doc;
    const token = docChangeToken(doc);
    const known = caches.get(at);
    const wanted = this.moving.join();
    if (known && token !== null && known.token === `${token}|${wanted}`) return known;
    // clips and simulations have more inputs than the key covers: after an edit they are asked anew
    const more = this.input.nla.size > 0 || !!fs.simulated?.size;
    const key = more
      ? `${token ?? NaN}|${wanted}`
      : [
          animationInputsKey(doc, this.moving),
          this.air?.key ?? '',
          doc.getScene().frame_start,
          ...this.moving.map((id) => stableStringify(emittersOf(this.input.rawById.get(id)!))),
        ].join('|');
    const next: TrackCache =
      known && known.key === key
        ? { ...known, token: `${token}|${wanted}` }
        : { token: `${token}|${wanted}`, key, frames: new Map() };
    caches.set(at, next);
    return next;
  }
}
