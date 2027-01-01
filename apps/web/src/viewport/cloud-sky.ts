import * as THREE from 'three';
import type { WorldSettings } from '@3d-editor/core';
import { pageWorker, type WorkerLike } from '../playback/doc-thread';
import {
  serveSky,
  skyPicture,
  type SkyAnswer,
  type SkyPicture,
  type SkyRequest,
  type SkyWish,
} from './sky-work';

/*
 * Skies with clouds in the viewport. A worker draws them: soon a coarse one, a few seconds later the sharp one, so the
 * page stays free. Until then the sky shows what it had. Clouds that drift are drawn again when they have moved by what
 * one can see. The last few skies are kept: a cut from scene to scene finds its sky again.
 */

const LIGHT: SkyWish = { width: 256, height: 128, sun: false };
const COARSE: SkyWish = { width: 512, height: 256, sun: true };
const SHARP: SkyWish = { width: 2048, height: 1024, sun: true };
/** For phones and tablets. */
const SHARP_SMALL: SkyWish = { width: 1024, height: 512, sun: true };
/** Skies kept with their textures. */
const MOST = 4;
/** Metres clouds drift before they are drawn again, and before that is worth a coarse picture first. */
const STEP = 40;
const LEAP = 90;

/** A sky as it is shown: what lights the scene, and what stands behind it. */
export interface CloudySky {
  environment: THREE.Texture;
  background: THREE.Texture;
}

interface Kept {
  /** The sky without its clouds, and with them but without their drift. */
  bare: string;
  light: THREE.WebGLRenderTarget | null;
  background: THREE.DataTexture | null;
  /** The drift the background shows (m). */
  drift: number;
}

const skyWorker = (): WorkerLike<SkyAnswer> =>
  typeof Worker === 'function'
    ? new Worker(new URL('./sky.worker.ts', import.meta.url), { type: 'module', name: 'sky' })
    : pageWorker<SkyRequest, SkyAnswer>((post) => serveSky((a) => post(a)));

export const hasClouds = (w: WorldSettings): boolean => !!w.clouds && w.clouds.amount > 0;

/** How far the clouds of a world have drifted (m). */
const driftOf = (w: WorldSettings): number => (w.clouds?.time ?? 0) * (w.clouds?.speed ?? 0);

function shapeOf(bare: string, w: WorldSettings): string {
  const { time: _t, speed: _s, ...shape } = w.clouds!;
  return bare + JSON.stringify(shape);
}

export function skyTexture(p: SkyPicture): THREE.DataTexture {
  const tex = new THREE.DataTexture(p.data, p.width, p.height, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

export class CloudSkies {
  private worker: WorkerLike<SkyAnswer> | null = null;
  private readonly kept = new Map<string, Kept>();
  private id = 0;
  /** What is being drawn: the sky's shape, its drift, its pictures. */
  private asked: { shape: string; bare: string; drift: number; pictures: readonly SkyWish[] } | null = null;
  private failed = false;
  private readonly sharp: SkyWish;

  constructor(
    private readonly pmrem: THREE.PMREMGenerator,
    /** Called when there is more to show. */
    private readonly ready: () => void,
    private readonly create: () => WorkerLike<SkyAnswer> = skyWorker,
  ) {
    const small = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.sharp = small ? SHARP_SMALL : SHARP;
  }

  /**
   * The sky of a world with clouds as far as it is drawn, or the last one that had its colours; null when there is
   * none yet. `bare` names the sky without its clouds. Asks for what is missing.
   */
  look(world: WorldSettings, bare: string): CloudySky | null {
    const shape = shapeOf(bare, world);
    const k = this.kept.get(shape);
    if (k) {
      // (the one used last goes last)
      this.kept.delete(shape);
      this.kept.set(shape, k);
    }
    const drift = driftOf(world);
    const off = k?.background ? Math.abs(drift - k.drift) : Infinity;
    const step = Math.max(STEP, 0.25 * (world.clouds!.speed ?? 0));
    const sharp = (k?.background?.image as { width: number } | undefined)?.width === this.sharp.width;
    if ((off > step || !sharp) && !this.underWay(shape, drift, step)) {
      const pictures = [...(k?.light ? [] : [LIGHT]), ...(off > LEAP ? [COARSE] : []), this.sharp];
      this.ask({ shape, bare, drift, pictures }, world);
    }
    const shown =
      k?.light && k.background
        ? k
        : [...this.kept.values()].reverse().find((q) => q.bare === bare && q.background);
    return shown?.light && shown.background
      ? { environment: shown.light.texture, background: shown.background }
      : null;
  }

  /** The sky at once, for a picture that is drawn only once. */
  now(world: WorldSettings, bare: string): CloudySky {
    const shape = shapeOf(bare, world);
    const drift = driftOf(world);
    const k = this.keep(shape, bare);
    if (!k.light) this.put(k, skyPicture(world, LIGHT), drift);
    const width = (k.background?.image as { width: number } | undefined)?.width;
    if (width !== this.sharp.width || Math.abs(k.drift - drift) > 1)
      this.put(k, skyPicture(world, this.sharp), drift);
    return { environment: k.light!.texture, background: k.background! };
  }

  private underWay(shape: string, drift: number, step: number): boolean {
    const a = this.asked;
    return this.failed || (!!a && a.shape === shape && Math.abs(a.drift - drift) <= step);
  }

  private ask(a: NonNullable<CloudSkies['asked']>, world: WorldSettings): void {
    this.asked = a;
    if (!this.worker) {
      this.worker = this.create();
      this.worker.onmessage = (e) => this.onAnswer(e.data);
      // (without a worker the sky stays bare)
      this.worker.onerror = (e) => {
        e.preventDefault?.();
        this.stop();
        this.failed = true;
      };
    }
    this.worker.postMessage({ id: ++this.id, world, pictures: a.pictures } satisfies SkyRequest);
  }

  private onAnswer(r: SkyAnswer): void {
    const a = this.asked;
    if (!a || r.id !== this.id) return;
    if ('error' in r) {
      this.asked = null;
      this.failed = true;
      return;
    }
    this.put(this.keep(a.shape, a.bare), r.picture, a.drift);
    if (r.at === a.pictures.length - 1) this.asked = null;
    this.ready();
  }

  private keep(shape: string, bare: string): Kept {
    let k = this.kept.get(shape);
    if (!k) {
      this.kept.set(shape, (k = { bare, light: null, background: null, drift: 0 }));
      for (const [key, old] of this.kept) {
        if (this.kept.size <= MOST) break;
        old.light?.dispose();
        old.background?.dispose();
        this.kept.delete(key);
      }
    }
    return k;
  }

  private put(k: Kept, p: SkyPicture, drift: number): void {
    const tex = skyTexture(p);
    if (p.sun) {
      k.background?.dispose();
      k.background = tex;
      k.drift = drift;
    } else {
      const light = this.pmrem.fromEquirectangular(tex);
      tex.dispose();
      k.light?.dispose();
      k.light = light;
    }
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = null;
    this.asked = null;
  }

  dispose(): void {
    this.stop();
    for (const k of this.kept.values()) {
      k.light?.dispose();
      k.background?.dispose();
    }
    this.kept.clear();
  }
}
