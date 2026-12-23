import type { Signal } from '@preact/signals';
import {
  HOLD_MS,
  IDLE,
  gesture,
  type GestureState,
  type GestureStep,
  type Mods,
  type PointerAt,
} from './gesture';
import {
  clampView,
  fitRange,
  frameToX,
  panBy,
  xToFrame,
  zoomAt,
  type FrameRange,
  type TimeView,
} from './time-view';

/*
 * The controller of a time canvas (docs/film-interface.md, "A time editor"): two canvases over each
 * other in a host element, painted at most once per animation frame, and the gestures every time editor
 * shares: zooming, moving along the time, scrolling the rows, pinching, turning the page at the edges.
 * The panel says what to paint and what a press, a click and a drag of its things do (TimeCanvasSpec).
 */

/** The mapping a paint and a gesture work with. */
export interface TimeMap {
  view: TimeView;
  /** CSS pixels. */
  width: number;
  height: number;
  /** Where the rows begin: the ruler is above. */
  top: number;
  /** Rows scrolled out at the top, in pixels. */
  scroll: number;
  toX(frame: number): number;
  toFrame(x: number): number;
}

/** A place on the canvas. */
export interface TimePoint {
  x: number;
  y: number;
  /** The frame there, not rounded. */
  frame: number;
  /** Pixels from the top of the first row, whatever is scrolled out; negative on the ruler. */
  rowY: number;
  mods: Mods;
  touch: boolean;
}

/** A drag of one of the panel's things. */
export interface TimeDrag {
  move(p: TimePoint, m: TimeMap): void;
  commit(): void;
  /** Escape, or the browser took the pointer: nothing may have changed. Without it Escape does nothing. */
  cancel?(): void;
}

export interface TimeCanvasSpec {
  /** What part of the time shows; null: the whole of `range`. Panels of the same time share it. */
  view: Signal<TimeView | null>;
  /** What "everything" is. */
  range: FrameRange;
  /** The keys and shots there are, when they reach beyond the range: how far the view may go. */
  extent?: FrameRange;
  /** Whether zooming and moving along the time are offered. */
  zooms: boolean;
  /** Rows in pixels, all of them; the wheel scrolls them (without rows it zooms). */
  rows?: { height: number; scroll: Signal<number> };
  /** A scale of values down the canvas in place of rows: what moves the picture up and down. */
  values?: { pan(dy: number): void };
  /** Height of the ruler in pixels. */
  top: number;
  paint(g: CanvasRenderingContext2D, m: TimeMap): void;
  /** What moves: painted on a canvas of its own above the other. */
  paintOver(g: CanvasRenderingContext2D, m: TimeMap): void;
  /** Left button or finger went down (before it is known what it becomes). */
  press?(p: TimePoint, m: TimeMap): void;
  click?(p: TimePoint, m: TimeMap, count: 1 | 2): void;
  /** A finger rested. */
  hold?(p: TimePoint, m: TimeMap): void;
  /** The drag that begins at `from`; none: a finger moves the view, a mouse does nothing. */
  drag?(from: TimePoint, m: TimeMap, held: boolean): TimeDrag | null;
  /** The wheel at a place, before the canvas takes it (a scale of values beside the time): true when it was used. */
  wheel?(e: WheelEvent, p: { x: number; y: number }, m: TimeMap): boolean;
  /** CSS cursor over a place. */
  cursor?(p: TimePoint, m: TimeMap): string;
}

/** Pixels from an edge within which a drag moves the view on. */
const EDGE = 24;

const modsOf = (e: PointerEvent): Mods => ({
  shift: e.shiftKey,
  ctrl: e.ctrlKey || e.metaKey,
  alt: e.altKey,
});

export class TimeCanvas {
  private state: GestureState = IDLE;
  private drag: TimeDrag | null = null;
  private last: PointerAt | null = null;
  private width = 0;
  private height = 0;
  private raf = 0;
  private stale = true;
  private staleOver = true;
  private holdTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly disposers: (() => void)[] = [];
  /** Paints made, for tests and measurements. */
  readonly painted = { base: 0, over: 0 };

  constructor(
    private readonly host: HTMLElement,
    private readonly base: HTMLCanvasElement,
    private readonly over: HTMLCanvasElement,
    private spec: TimeCanvasSpec,
  ) {
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      f: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      host.addEventListener(type, f, options);
      this.disposers.push(() => host.removeEventListener(type, f, options));
    };
    on('pointerdown', (e) => this.onDown(e));
    on('pointermove', (e) => this.onMove(e));
    on('pointerup', (e) => this.feed({ type: 'up', p: this.at(e) }));
    on('pointercancel', (e) => this.feed({ type: 'cancel', id: e.pointerId }));
    on('lostpointercapture', (e) => {
      // (after a release it comes too, when the gesture is over already)
      if (this.state.phase === 'dragging') this.feed({ type: 'cancel', id: e.pointerId });
    });
    on('wheel', (e) => this.onWheel(e), { passive: false });
    // the middle button would start the browser's scrolling, and paste on X11
    on('mousedown', (e) => e.button === 1 && e.preventDefault());
    on('contextmenu', (e) => {
      if (this.last?.touch) e.preventDefault();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || this.state.phase !== 'dragging' || !this.drag?.cancel) return;
      e.preventDefault();
      e.stopPropagation();
      this.feed({ type: 'cancel' });
    };
    window.addEventListener('keydown', onKey, true);
    this.disposers.push(() => window.removeEventListener('keydown', onKey, true));
    this.measure();
    if (typeof ResizeObserver !== 'undefined') {
      const sizes = new ResizeObserver(() => this.measure());
      sizes.observe(host);
      this.disposers.push(() => sizes.disconnect());
    }
  }

  dispose(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    clearTimeout(this.holdTimer);
    // a panel that goes away while something is dragged leaves everything as it was
    this.drag?.cancel?.();
    this.drag = null;
    for (const d of this.disposers) d();
  }

  /** What the panel shows changed. */
  update(spec: TimeCanvasSpec): void {
    this.spec = spec;
    this.invalidate();
  }

  /** Paints again at the next animation frame: everything, or only what moves. */
  invalidate(what: 'all' | 'over' = 'all'): void {
    this.staleOver = true;
    if (what === 'all') this.stale = true;
    if (!this.raf) this.raf = requestAnimationFrame(() => this.frame());
  }

  /** The mapping now. */
  map(): TimeMap {
    const { spec, width, height } = this;
    const view = spec.view.peek() ?? fitRange(spec.range, width);
    const rows = spec.rows;
    return {
      view,
      width,
      height,
      top: spec.top,
      scroll: rows ? this.clampScroll(rows.scroll.peek()) : 0,
      toX: (frame) => frameToX(view, frame),
      toFrame: (x) => xToFrame(view, x),
    };
  }

  /** Zooms about a place (the middle of the canvas without one). */
  zoom(k: number, x = this.width / 2): void {
    if (this.spec.zooms) this.show(zoomAt(this.map().view, x, k));
  }

  /** Shows a stretch of time, or everything. */
  fit(range?: FrameRange): void {
    if (!this.spec.zooms) return;
    this.spec.view.value = range
      ? fitRange(range, this.width, Math.max(1, Math.abs(range.end - range.start) * 0.04))
      : null;
  }

  show(view: TimeView): void {
    const { range, extent } = this.spec;
    const reach = extent
      ? { start: Math.min(range.start, extent.start), end: Math.max(range.end, extent.end) }
      : range;
    this.spec.view.value = clampView(view, reach, this.width);
  }

  scrollBy(dy: number): void {
    const { rows, values } = this.spec;
    if (values) values.pan(dy);
    if (rows) rows.scroll.value = this.clampScroll(rows.scroll.peek() + dy);
  }

  private clampScroll(y: number): number {
    const { rows, top } = this.spec;
    return rows ? Math.max(0, Math.min(rows.height - (this.height - top), y)) : 0;
  }

  // ---------------------------------------------------------------- painting

  private measure(): void {
    const r = this.host.getBoundingClientRect();
    if (r.width === this.width && r.height === this.height) return;
    this.width = r.width;
    this.height = r.height;
    this.invalidate();
  }

  private frame(): void {
    this.raf = 0;
    this.turnAtEdge();
    if (this.stale && this.paint(this.base, (g, m) => this.spec.paint(g, m))) this.painted.base++;
    if (this.staleOver && this.paint(this.over, (g, m) => this.spec.paintOver(g, m))) this.painted.over++;
    this.stale = this.staleOver = false;
  }

  private paint(canvas: HTMLCanvasElement, draw: (g: CanvasRenderingContext2D, m: TimeMap) => void): boolean {
    const g = canvas.getContext('2d');
    if (!g || !this.width || !this.height) return false;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(this.width * dpr);
    const h = Math.round(this.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, this.width, this.height);
    draw(g, this.map());
    return true;
  }

  // ---------------------------------------------------------------- gestures

  private at(e: PointerEvent): PointerAt {
    const r = this.host.getBoundingClientRect();
    return {
      id: e.pointerId,
      x: e.clientX - r.left,
      y: e.clientY - r.top,
      t: e.timeStamp,
      touch: e.pointerType === 'touch',
      button: e.button,
      mods: modsOf(e),
    };
  }

  private point(p: PointerAt, m: TimeMap): TimePoint {
    return {
      x: p.x,
      y: p.y,
      frame: m.toFrame(p.x),
      rowY: p.y - m.top + m.scroll,
      mods: p.mods,
      touch: p.touch,
    };
  }

  private onDown(e: PointerEvent): void {
    if (e.button > 1) return;
    e.stopPropagation();
    // buttons and fields that lie over the canvas keep their own clicks
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a')) return;
    const target = (e.target as HTMLElement).closest<HTMLElement>('[tabindex]');
    (target && this.host.contains(target) ? target : this.host).focus?.({ preventScroll: true });
    try {
      this.host.setPointerCapture?.(e.pointerId);
    } catch {
      /* a pointer that is gone already, or a made-up event */
    }
    this.feed({ type: 'down', p: this.at(e) });
  }

  private onMove(e: PointerEvent): void {
    const p = this.at(e);
    if (this.state.phase === 'idle') {
      const { cursor } = this.spec;
      if (cursor && !p.touch) {
        const m = this.map();
        this.host.style.cursor = cursor(this.point(p, m), m);
      }
      return;
    }
    // the button came up outside the window: the drag ends where it was
    if (!p.touch && e.buttons === 0) {
      const last = this.last ?? p;
      this.feed({ type: 'up', p: { ...last, t: p.t } });
      return;
    }
    this.feed({ type: 'move', p });
  }

  private feed(e: Parameters<typeof gesture>[1]): void {
    if ('p' in e) this.last = e.p;
    const [next, steps] = gesture(this.state, e);
    this.state = next;
    for (const s of steps) this.act(s);
    clearTimeout(this.holdTimer);
    if (next.phase === 'pressed' && next.from.touch && !next.held)
      this.holdTimer = setTimeout(() => this.feed({ type: 'hold' }), HOLD_MS);
  }

  private act(s: GestureStep): void {
    const { spec } = this;
    const m = this.map();
    switch (s.type) {
      case 'press':
        if (s.at.button === 0 && !this.moves(s.at)) spec.press?.(this.point(s.at, m), m);
        break;
      case 'click':
        if (s.at.button === 0 && !s.at.mods.alt) spec.click?.(this.point(s.at, m), m, s.count);
        break;
      case 'hold':
        spec.hold?.(this.point(s.at, m), m);
        break;
      case 'drag': {
        if (s.first) {
          this.drag = this.moves(s.from) ? null : (spec.drag?.(this.point(s.from, m), m, s.held) ?? null);
          if (!this.drag && (s.from.touch || this.moves(s.from))) this.drag = this.hand(s.from);
        }
        this.drag?.move(this.point(s.at, m), m);
        this.invalidate('over');
        break;
      }
      case 'commit': {
        const drag = this.drag;
        this.drag = null;
        drag?.commit();
        this.invalidate();
        break;
      }
      case 'cancel': {
        const drag = this.drag;
        this.drag = null;
        drag?.cancel?.();
        this.invalidate();
        break;
      }
      case 'pinch': {
        this.scrollBy(-s.dy);
        if (spec.zooms) this.show(panBy(zoomAt(m.view, s.x - s.dx, s.k), s.dx));
        break;
      }
    }
  }

  /** Whether a press moves the picture, not something in it: the middle button, or Alt. */
  private moves(p: PointerAt): boolean {
    return p.button === 1 || (p.mods.alt && !p.touch);
  }

  /** The drag that moves the picture along with the pointer. */
  private hand(from: PointerAt): TimeDrag {
    let { x, y } = from;
    return {
      move: (p) => {
        this.scrollBy(y - p.y);
        if (this.spec.zooms) this.show(panBy(this.map().view, p.x - x));
        ({ x, y } = p);
      },
      commit: () => undefined,
    };
  }

  /** While something is dragged over an edge, the view goes on that way. */
  private turnAtEdge(): void {
    const { drag, last, spec } = this;
    // (a view that shows everything stays so)
    if (!drag || !last || this.state.phase !== 'dragging' || !this.width) return;
    if (last.button === 1 || !drag.cancel) return;
    const over = (at: number, from: number, to: number) => (at < from ? at - from : at > to ? at - to : 0);
    const dx = spec.zooms && spec.view.peek() ? over(last.x, EDGE, this.width - EDGE) : 0;
    const dy = spec.rows || spec.values ? over(last.y, spec.top, this.height - 4) : 0;
    if (!dx && !dy) return;
    const step = (d: number) => Math.sign(d) * Math.min(18, 1 + Math.abs(d) * 0.35);
    const before = this.map();
    if (dx) this.show(panBy(before.view, -step(dx)));
    if (dy) this.scrollBy(step(dy));
    const m = this.map();
    if (m.view.t0 === before.view.t0 && m.scroll === before.scroll && !(dy && spec.values)) return;
    drag.move(this.point(last, m), m);
    this.invalidate();
  }

  private onWheel(e: WheelEvent): void {
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1;
    let dx = e.deltaX * unit;
    let dy = e.deltaY * unit;
    const { zooms, rows, wheel } = this.spec;
    const r = this.host.getBoundingClientRect();
    if (wheel?.(e, { x: e.clientX - r.left, y: e.clientY - r.top }, this.map())) {
      e.preventDefault();
      this.invalidate();
      return;
    }
    if (!zooms && !rows) return;
    // (the page itself never zooms or goes back a page over the canvas)
    e.preventDefault();
    if (e.ctrlKey || e.metaKey || (!rows && !e.shiftKey && Math.abs(dy) >= Math.abs(dx))) {
      // a trackpad's pinch comes in small steps, a wheel in notches of a hundred
      const d = Math.max(-50, Math.min(50, dy));
      this.zoom(Math.exp(-d * (Math.abs(d) < 20 ? 0.01 : 0.005)), e.clientX - r.left);
      return;
    }
    if (e.shiftKey && !dx) [dx, dy] = [dy, 0];
    if (dx && zooms) this.show(panBy(this.map().view, -dx));
    if (dy) this.scrollBy(dy);
  }
}
