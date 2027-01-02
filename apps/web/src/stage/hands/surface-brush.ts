import { SurfaceRays, type Mat4, type SurfaceHit, type Vec3 } from '@3d-editor/core';
import * as THREE from 'three';
import type { ProjectSession } from '../../project/session';
import type { ViewportEngine } from '../../viewport/engine';
import type { ModalTool } from '../../viewport/modal-transform';
import type { PenKeys, PenPoint, PenTools, ScreenPoint } from '../hooks';

/*
 * A brush that goes over the surface of the active object as it is shown: rays from the pointer's way, close
 * enough together that a quick movement has no gaps, once for every picture drawn; and the ring that shows
 * where it is and how large.
 */

/** A place the brush was set on. */
export interface BrushHit extends SurfaceHit {
  x: number;
  y: number;
  /** On the surface, in metres of the world, before the pressure. */
  radius: number;
  pressure: number;
}

export interface BrushSize {
  /** Radius in pixels of the page. */
  size: number;
  strength: number;
  hardness: number;
}

export abstract class SurfaceBrush implements PenTools {
  protected readonly canvas = document.createElement('canvas');
  private rays: { of: SurfaceRays; mesh: unknown; matrix: unknown } | null = null;
  private queue: PenPoint[] = [];
  private last: PenPoint | null = null;
  private raf = 0;
  protected pressed = false;
  private at: ScreenPoint | null = null;
  /** While its size or strength is changed the ring stays where it was. */
  private held: ScreenPoint | null = null;

  constructor(
    protected readonly engine: ViewportEngine,
    protected readonly session: ProjectSession,
    host: HTMLElement,
  ) {
    this.canvas.className = 'stage-overlay';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.dataset.testid = 'brush-overlay';
    host.append(this.canvas);
    engine.onAfterRender.add(this.redraw);
  }

  protected abstract brush(): BrushSize;
  /** The object under the brush, as the scene evaluates it; null: there is none to work on. */
  protected abstract target(): string | null;
  /** The brush is set down; false: nothing comes of it. */
  protected abstract begin(at: BrushHit, keys: PenKeys): boolean;
  /** Places on the way, null where it left the surface. */
  protected abstract go(at: readonly (BrushHit | null)[]): void;
  protected abstract end(cancel: boolean): void;
  /** Whether a press would do nothing now: the ring is not laid on the surface then. */
  protected idle(): boolean {
    return false;
  }
  /** What else is drawn over the picture. */
  protected drawMore(_g: CanvasRenderingContext2D): void {}
  /** The colour of the ring. */
  protected ringColour(): string {
    return '#ffffff';
  }

  dispose(): void {
    if (this.pressed) this.release(true);
    cancelAnimationFrame(this.raf);
    this.engine.onAfterRender.delete(this.redraw);
    this.canvas.remove();
  }

  press(p: PenPoint, keys: PenKeys): boolean {
    this.at = p;
    const hit = this.hit(p);
    if (!hit || !this.begin(hit, keys)) return false;
    this.pressed = true;
    this.queue = [];
    this.last = p;
    this.go([hit]);
    this.schedule();
    return true;
  }

  move(points: readonly PenPoint[]): void {
    this.queue.push(...points);
    this.at = points[points.length - 1] ?? this.at;
    this.schedule();
  }

  release(cancel: boolean): void {
    if (!cancel) this.follow();
    this.queue = [];
    this.last = null;
    this.pressed = false;
    this.end(cancel);
    this.schedule();
  }

  hover(p: ScreenPoint | null): void {
    this.at = p;
    this.schedule();
  }

  protected schedule(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.pressed) this.follow();
      this.redraw();
    });
  }

  /** Takes up what the pointer did since the last picture. */
  private follow(): void {
    const step = Math.max(2, this.brush().size * 0.22);
    const hits: (BrushHit | null)[] = [];
    for (const p of this.queue) {
      const a = this.last ?? p;
      const n = Math.floor(Math.hypot(p.x - a.x, p.y - a.y) / step);
      for (let i = 1; i <= n; i++) {
        const t = (i * step) / Math.hypot(p.x - a.x, p.y - a.y);
        const mix = (k: 'x' | 'y' | 'pressure') => a[k] + (p[k] - a[k]) * t;
        const q = { x: mix('x'), y: mix('y'), pressure: mix('pressure') };
        hits.push(this.hit(q));
        this.last = q;
      }
    }
    this.queue = [];
    if (hits.length) this.go(hits);
  }

  /** The object as it is shown, or null. */
  protected shown() {
    const id = this.target();
    const o = id ? this.engine.ev?.byId.get(id) : null;
    return o?.mesh ? o : null;
  }

  protected surface(): SurfaceRays | null {
    const o = this.shown();
    if (!o) return null;
    // (while the brush is down the surface stays as it was, whatever is painted on it)
    if (this.rays && (this.pressed || (this.rays.mesh === o.mesh && this.rays.matrix === o.worldMatrix)))
      return this.rays.of;
    const of = new SurfaceRays(o.mesh!, o.worldMatrix as Mat4);
    this.rays = { of, mesh: o.mesh, matrix: o.worldMatrix };
    return of;
  }

  /** What lies under a place of the picture. */
  protected hit(p: ScreenPoint & { pressure?: number }): BrushHit | null {
    const { ray } = this.engine.rayAt(p.x, p.y);
    const h = this.surface()?.hit(ray.origin.toArray(), ray.direction.toArray());
    if (!h) return null;
    const mid = new THREE.Vector3(...h.point);
    const { size } = this.brush();
    const a = this.engine.viewPlanePoint(p.x, p.y, mid);
    const b = this.engine.viewPlanePoint(p.x + size, p.y, mid);
    const radius = a && b ? a.distanceTo(b) : 0;
    return { ...h, x: p.x, y: p.y, radius, pressure: p.pressure ?? 1 };
  }

  protected readonly redraw = (): void => {
    const { engine, canvas } = this;
    const { width, height } = engine;
    const dpr = window.devicePixelRatio || 1;
    const [w, h] = [Math.round(width * dpr), Math.round(height * dpr)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    this.drawMore(g);
    const p = this.held ?? this.at;
    if (p) this.drawRing(g, p);
  };

  private drawRing(g: CanvasRenderingContext2D, p: ScreenPoint): void {
    const { size, hardness, strength } = this.brush();
    const hit = this.idle() ? null : this.hit(p);
    const round = (share: number) => {
      g.beginPath();
      if (!hit) {
        g.arc(p.x, p.y, size * share, 0, 7);
        return;
      }
      const n = new THREE.Vector3(...hit.normal);
      const u = new THREE.Vector3(Math.abs(n.x) < 0.7 ? 1 : 0, Math.abs(n.x) < 0.7 ? 0 : 1, 0);
      u.cross(n).normalize();
      const v = n.clone().cross(u);
      const at: Vec3 = [0, 0, 0];
      for (let i = 0; i <= 40; i++) {
        const [c, s] = [Math.cos((i / 20) * Math.PI), Math.sin((i / 20) * Math.PI)];
        for (let d = 0; d < 3; d++)
          at[d] = hit.point[d] + (u.getComponent(d) * c + v.getComponent(d) * s) * hit.radius * share;
        const q = this.engine.project(at);
        if (i) g.lineTo(q.x, q.y);
        else g.moveTo(q.x, q.y);
      }
    };
    const line = (width: number, style: string, alpha: number) => {
      g.lineWidth = width;
      g.strokeStyle = style;
      g.globalAlpha = alpha;
      g.stroke();
    };
    round(1);
    const alpha = hit ? 1 : 0.35;
    line(3, '#101010', 0.45 * alpha);
    line(1.4, this.ringColour(), alpha);
    if (hit && hardness > 0.05 && hardness < 0.97) {
      round(hardness);
      line(1, this.ringColour(), 0.45);
    }
    if (this.held) {
      round(1);
      g.globalAlpha = strength * 0.6;
      g.fillStyle = this.ringColour();
      g.fill();
    }
    g.globalAlpha = 1;
    this.canvas.dataset.over = hit ? 'surface' : 'nothing';
  }

  /** F and Shift+F: the pointer goes sideways for more and less; numbers may be typed. */
  protected change(
    what: { label: string; value: number; max: number; min: number; perPixel: number; percent: boolean },
    set: (v: number) => void,
  ): ModalTool {
    const from = this.at ?? { x: this.engine.width / 2, y: this.engine.height / 2 };
    const { hud } = this.session.view;
    let start: ScreenPoint | null = null;
    let typed = '';
    this.held = { ...from };
    const put = (v: number) => {
      const x = Math.min(what.max, Math.max(what.min, v));
      set(x);
      hud.value = `${what.label}  ${what.percent ? `${Math.round(x * 100)} %` : `${Math.round(x)} px`}`;
      this.schedule();
    };
    put(what.value);
    return {
      kind: 'resize',
      alone: true,
      current: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      isEmpty: false,
      update: (m) => {
        start ??= { x: m.x, y: m.y };
        if (!typed) put(what.value + (m.x - start.x) * what.perPixel);
      },
      setAxis: () => {},
      typeKey: (k) => {
        if (k === 'Backspace') typed = typed.slice(0, -1);
        else if (/^[0-9.]$/.test(k)) typed += k;
        else return false;
        const v = Number(typed);
        if (typed && Number.isFinite(v)) put(what.percent ? v / 100 : v);
        return true;
      },
      preview: () => {},
      finish: (confirm) => {
        if (!confirm) set(what.value);
        hud.value = null;
        this.held = null;
        this.schedule();
        return null;
      },
    };
  }
}
