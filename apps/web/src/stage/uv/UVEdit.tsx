import { signal } from '@preact/signals';
import {
  facesWithoutRibbons,
  parseEdgeKey,
  selectionFromFaces,
  type MeshData,
  type MeshPaint,
  type ObjectData,
  type Vec3,
} from '@3d-editor/core';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/store';
import { viewport } from '../../editor/editor';
import { UV_MENU, type MenuItem } from '../../editor/menus';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Icon } from '../../ui/icons';
import { MenuButton } from '../../ui/Menu';
import { useTabStrip } from '../../ui/tab-strip';
import { paintListeners } from '../../viewport/mesh-paint';
import { run } from '../act';
import { activeMesh, paintStateOf } from '../paint/paint-state';
import {
  STILL,
  faceAt,
  facesIn,
  gesture,
  isStill,
  islandsOf,
  matrixOf,
  stretchColour,
  stretchOf,
  wholeIslands,
  type Box,
  type FaceUVs,
  type UV,
  type UVGesture,
  type UVKind,
} from './layout';
import { OnModel } from './on-model';
import { PaintPicture } from './picture';
import './uv.css';

/*
 * The UV Editor (docs/film-interface.md): the map of the active mesh over its picture. In Edit Mode what is
 * chosen here is what is chosen in the viewport; in Texture Paint the brush draws on the picture itself.
 */

/** What this person has switched on here, for all projects of the page. */
const show = {
  checker: signal(false),
  stretch: signal(false),
  /** Whether a click takes a whole island or one face. */
  islands: signal(true),
};

interface Layout {
  mesh: MeshData;
  uvs: FaceUVs;
  /** In Texture Paint: the painting whose map this is. */
  paint: MeshPaint | null;
}

const painted = new WeakMap<MeshPaint, FaceUVs>();
function paintLayout(mesh: MeshData, p: MeshPaint): FaceUVs {
  let r = painted.get(p);
  if (!r) {
    let at = 0;
    r = mesh.faces.map((f) => Array.from(p.uvs.subarray(at, (at += f.length * 2))));
    painted.set(p, r);
  }
  return r;
}

function layoutOf(s: ProjectSession, o: ObjectData | null): Layout | null {
  const mesh = o?.type === 'MESH' && o.data ? s.doc.getMesh(o.data) : null;
  if (!o || !mesh) return null;
  if (s.state.mode === 'TEXTURE_PAINT') {
    const p = paintStateOf(s).under.value;
    if (p && p.uvs.length === mesh.faces.reduce((n, f) => n + f.length * 2, 0))
      return { mesh, uvs: paintLayout(mesh, p), paint: p };
  }
  return mesh.uvs ? { mesh, uvs: mesh.uvs, paint: null } : null;
}

function outline(uvs: FaceUVs, faces: Iterable<number>): Path2D {
  const path = new Path2D();
  for (const f of faces) {
    const c = uvs[f];
    path.moveTo(c[0], c[1]);
    for (let i = 2; i < c.length; i += 2) path.lineTo(c[i], c[i + 1]);
    path.closePath();
  }
  return path;
}

const HANDLE = 5;
type Grip = 'nw' | 'ne' | 'se' | 'sw' | 'turn';

/** Everything the canvas shows and does; the component around it tells it what is there. */
class Board {
  /** Left and lower edge of the unit square and its side, in pixels. */
  private view = { x: 0, y: 0, size: 0 };
  private raf = 0;
  layout: Layout | null = null;
  object: ObjectData | null = null;
  chosen: ReadonlySet<number> = new Set();
  image: ImageBitmap | null = null;
  readonly picture = new PaintPicture();
  private paths: { of: FaceUVs; chosen: ReadonlySet<number>; rest: Path2D; on: Path2D } | null = null;
  private colours: { of: MeshData; scale: string; paths: Map<string, Path2D> } | null = null;
  private box: { from: UV; to: UV } | null = null;
  private act: {
    kind: UVKind;
    pivot: UV;
    from: UV | null;
    axis: 'U' | 'V' | null;
    typed: string;
    now: UVGesture;
    /** Held by a button (else it goes on until a click). */
    held: boolean;
  } | null = null;
  private mouse: { x: number; y: number } | null = null;
  private fingers = new Map<number, { x: number; y: number }>();
  private down: {
    id: number;
    at: { x: number; y: number };
    what: 'pan' | 'box' | 'act' | 'paint' | 'touch';
    moved: boolean;
    extend: boolean;
  } | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly s: ProjectSession,
  ) {}

  // ------------------------------------------------------------------ places

  private toMap(p: { x: number; y: number }): UV {
    const { x, y, size } = this.view;
    return [(p.x - x) / size, (y - p.y) / size];
  }
  private toPage(u: number, v: number): { x: number; y: number } {
    const { x, y, size } = this.view;
    return { x: x + u * size, y: y - v * size };
  }
  private local(e: MouseEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  fit(): void {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    const size = Math.max(40, Math.min(w, h) - 28);
    this.view = { x: (w - size) / 2, y: (h + size) / 2, size };
    this.draw();
  }

  private zoom(by: number, at: { x: number; y: number }): void {
    const { view } = this;
    const size = Math.min(60_000, Math.max(30, view.size * by));
    const k = size / view.size;
    this.view = { size, x: at.x + (view.x - at.x) * k, y: at.y + (view.y - at.y) * k };
    this.draw();
  }

  // ------------------------------------------------------------------ drawing

  draw(): void {
    this.raf ||= requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
  }

  private paint(): void {
    const c = this.canvas;
    const { clientWidth: W, clientHeight: H } = c;
    if (!W || !H) return;
    if (!this.view.size) return this.fit();
    const dpr = devicePixelRatio;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#262626';
    g.fillRect(0, 0, W, H);
    const { x, y, size } = this.view;
    const { layout } = this;
    const top = y - size;
    g.imageSmoothingEnabled = size < 1600;
    if (layout?.paint) {
      this.belowPaint(g, x, top, size);
      g.drawImage(this.picture.canvas, x, top, size, size);
    } else if (this.image) g.drawImage(this.image, x, top, size, size);
    else this.belowPaint(g, x, top, size);
    g.strokeStyle = '#6a6a6a';
    g.lineWidth = 1;
    g.strokeRect(x, top, size, size);
    c.dataset.unit = [x, y, size].map((n) => Math.round(n)).join();
    if (!layout) return;

    const onMap = (draw: () => void) => {
      g.save();
      g.transform(size, 0, 0, -size, x, y);
      draw();
      g.restore();
    };
    if (show.stretch.peek() && !layout.paint) onMap(() => this.drawStretch(g));
    const p = this.outlines();
    const thin = (px: number) => px / size;
    const many = layout.uvs.length > 20_000;
    onMap(() => {
      g.lineWidth = thin(1);
      g.strokeStyle = layout.paint ? 'rgba(20,20,20,0.35)' : `rgba(225,225,225,${many ? 0.35 : 0.6})`;
      g.stroke(p.rest);
    });
    const act = this.act;
    const m = act ? matrixOf(act.now, act.pivot) : null;
    onMap(() => {
      if (m) g.transform(...m);
      g.fillStyle = 'rgba(241,126,42,0.2)';
      g.fill(p.on);
      // (the lines keep their width whatever the gesture scales)
      const k = m ? Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1 : 1;
      g.lineWidth = thin(1.2) / k;
      g.strokeStyle = '#f58a3c';
      g.stroke(p.on);
    });
    this.drawEdges(g);
    if (!act && this.chosen.size) this.drawHandles(g);
    if (this.box) {
      const [a, b] = [this.toPage(...this.box.from), this.toPage(...this.box.to)];
      g.fillStyle = 'rgba(255,255,255,0.08)';
      g.strokeStyle = 'rgba(255,255,255,0.7)';
      g.setLineDash([4, 3]);
      g.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      g.setLineDash([]);
    }
    if (act) this.say(g, H);
    if (layout.paint && this.mouse) this.drawBrush(g);
  }

  private belowPaint(g: CanvasRenderingContext2D, x: number, y: number, size: number): void {
    for (let i = 0; i < 8; i++)
      for (let j = 0; j < 8; j++) {
        g.fillStyle = (i + j) % 2 ? '#3a3a3a' : '#333';
        g.fillRect(x + (i * size) / 8, y + (j * size) / 8, size / 8 + 0.5, size / 8 + 0.5);
      }
  }

  private outlines() {
    const { uvs } = this.layout!;
    if (this.paths?.of !== uvs || this.paths.chosen !== this.chosen) {
      const rest: number[] = [];
      uvs.forEach((_, f) => {
        if (!this.chosen.has(f)) rest.push(f);
      });
      const on = [...this.chosen].filter((f) => f < uvs.length);
      this.paths = { of: uvs, chosen: this.chosen, rest: outline(uvs, rest), on: outline(uvs, on) };
    }
    return this.paths;
  }

  private drawStretch(g: CanvasRenderingContext2D): void {
    const { mesh, uvs } = this.layout!;
    const scale = this.object!.scale as Vec3;
    if (this.colours?.of !== mesh || this.colours.scale !== scale.join()) {
      const groups = new Map<string, number[]>();
      stretchOf(mesh, scale).forEach((x, f) => {
        // (few enough colours that each is drawn at once)
        const c = stretchColour(Math.round(x * 8) / 8);
        const l = groups.get(c);
        if (l) l.push(f);
        else groups.set(c, [f]);
      });
      this.colours = {
        of: mesh,
        scale: scale.join(),
        paths: new Map([...groups].map(([c, faces]) => [c, outline(uvs, faces)])),
      };
    }
    g.globalAlpha = 0.75;
    for (const [c, path] of this.colours.paths) {
      g.fillStyle = c;
      g.fill(path);
    }
    g.globalAlpha = 1;
  }

  /** Seams in red, and edges chosen in the viewport on every island they lie on. */
  private drawEdges(g: CanvasRenderingContext2D): void {
    const { mesh, uvs, paint } = this.layout!;
    if (paint || this.act) return;
    const chosen = this.s.state.mode === 'EDIT' ? this.s.state.meshSelection.edges : new Set<string>();
    const seams = Object.entries(mesh.edgeAttrs).flatMap(([k, a]) => (a.seam ? [k] : []));
    if (!chosen.size && !seams.length) return;
    const ends = new Map<number, Map<number, string>>();
    const note = (keys: Iterable<string>, c: string) => {
      for (const k of keys) {
        const [a, b] = parseEdgeKey(k);
        for (const [p, q] of [
          [a, b],
          [b, a],
        ]) {
          let l = ends.get(p);
          if (!l) ends.set(p, (l = new Map()));
          l.set(q, c);
        }
      }
    };
    note(seams, '#ff4a3d');
    if (!this.chosen.size) note(chosen, '#ffb359');
    g.lineWidth = 2;
    mesh.faces.forEach((f, fi) => {
      for (let i = 0; i < f.length; i++) {
        const j = (i + 1) % f.length;
        const colour = ends.get(f[i])?.get(f[j]);
        if (!colour) continue;
        const [a, b] = [
          this.toPage(uvs[fi][i * 2], uvs[fi][i * 2 + 1]),
          this.toPage(uvs[fi][j * 2], uvs[fi][j * 2 + 1]),
        ];
        g.strokeStyle = colour;
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
      }
    });
  }

  private bounds(): Box | null {
    const { layout, chosen } = this;
    if (!layout || !chosen.size) return null;
    const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const f of chosen) {
      const c = layout.uvs[f];
      for (let i = 0; c && i < c.length; i += 2) {
        b[0] = Math.min(b[0], c[i]);
        b[1] = Math.min(b[1], c[i + 1]);
        b[2] = Math.max(b[2], c[i]);
        b[3] = Math.max(b[3], c[i + 1]);
      }
    }
    return b[0] < Infinity ? b : null;
  }

  private grips(): Record<Grip, { x: number; y: number }> | null {
    const b = this.layout?.paint ? null : this.bounds();
    if (!b) return null;
    const [a, c] = [this.toPage(b[0], b[3]), this.toPage(b[2], b[1])];
    const [x0, y0, x1, y1] = [a.x - 5, a.y - 5, c.x + 5, c.y + 5];
    return {
      nw: { x: x0, y: y0 },
      ne: { x: x1, y: y0 },
      se: { x: x1, y: y1 },
      sw: { x: x0, y: y1 },
      turn: { x: (x0 + x1) / 2, y: y0 - 20 },
    };
  }

  private drawHandles(g: CanvasRenderingContext2D): void {
    const h = this.grips();
    if (!h) {
      delete this.canvas.dataset.box;
      return;
    }
    this.canvas.dataset.box = [h.nw.x, h.nw.y, h.se.x, h.se.y].map(Math.round).join();
    g.strokeStyle = 'rgba(255,255,255,0.55)';
    g.lineWidth = 1;
    g.strokeRect(h.nw.x, h.nw.y, h.se.x - h.nw.x, h.se.y - h.nw.y);
    g.beginPath();
    g.moveTo(h.turn.x, h.turn.y);
    g.lineTo(h.turn.x, h.nw.y);
    g.stroke();
    g.fillStyle = '#ffffff';
    g.strokeStyle = '#202020';
    for (const k of ['nw', 'ne', 'se', 'sw'] as const) {
      g.fillRect(h[k].x - 4, h[k].y - 4, 8, 8);
      g.strokeRect(h[k].x - 4, h[k].y - 4, 8, 8);
    }
    g.beginPath();
    g.arc(h.turn.x, h.turn.y, HANDLE, 0, 7);
    g.fill();
    g.stroke();
  }

  private say(g: CanvasRenderingContext2D, H: number): void {
    const { kind, now, typed, axis } = this.act!;
    const text = {
      move: `Move ${now.move.map((x) => x.toFixed(3)).join(', ')}`,
      rotate: `Turn ${((now.rotate * 180) / Math.PI).toFixed(1)}°`,
      scale: `Scale ${now.scale.map((x) => x.toFixed(3)).join(', ')}`,
    }[kind];
    const all = `${text}${axis ? `  along ${axis}` : ''}${typed ? `  [${typed}]` : ''}`;
    g.font = '12px ui-monospace, Menlo, monospace';
    g.fillStyle = 'rgba(20,20,20,0.85)';
    g.fillRect(8, H - 28, g.measureText(all).width + 16, 20);
    g.fillStyle = '#e6e6e6';
    g.textBaseline = 'middle';
    g.fillText(all, 16, H - 18);
  }

  private drawBrush(g: CanvasRenderingContext2D): void {
    const { size, colour } = paintStateOf(this.s);
    const m = this.mouse!;
    g.beginPath();
    g.arc(m.x, m.y, size.peek(), 0, 7);
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(16,16,16,0.5)';
    g.stroke();
    g.lineWidth = 1.4;
    g.strokeStyle = colour.peek();
    g.stroke();
  }

  // ------------------------------------------------------------------ choosing

  /** Makes faces the chosen ones, here and in the viewport; Edit Mode begins where it was not on. */
  choose(faces: Iterable<number>): void {
    const { s, layout } = this;
    if (!layout || layout.paint) return;
    if (s.state.mode !== 'EDIT') {
      if (!run('object.mode_set', { mode: 'EDIT' })) return;
      s.state.selectMode = 'FACE';
    }
    s.state.meshSelection = selectionFromFaces(layout.mesh, faces);
  }

  private pick(at: UV, extend: boolean): void {
    const { layout, chosen } = this;
    if (!layout) return;
    const one = chosen.size === 1 ? [...chosen][0] : -1;
    const f = faceAt(layout.uvs, at[0], at[1], show.islands.peek() ? -1 : one, 2 / this.view.size);
    if (f < 0) {
      if (!extend && this.s.state.mode === 'EDIT') this.choose([]);
      return;
    }
    const faces = show.islands.peek() ? wholeIslands(layout.mesh, [f]) : [f];
    if (!extend) return this.choose(faces);
    const next = new Set(chosen);
    if (chosen.has(f)) for (const x of faces) next.delete(x);
    else for (const x of faces) next.add(x);
    this.choose(next);
  }

  // ------------------------------------------------------------------ gestures

  begin(kind: UVKind, from: UV | null, held = false, axis: 'U' | 'V' | null = null): void {
    if (this.layout?.paint) return;
    const b = this.bounds();
    if (!b) {
      toast('Choose an island first: click it');
      return;
    }
    const pivot: UV = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    this.act = { kind, pivot, from, axis, typed: '', now: { ...STILL }, held };
    this.draw();
  }

  private follow(o: { ctrl: boolean; shift: boolean }): void {
    const { act, mouse } = this;
    if (!act || !mouse) return;
    const to = this.toMap(mouse);
    act.from ??= to;
    const typed = act.typed && Number.isFinite(Number(act.typed)) ? Number(act.typed) : null;
    act.now = gesture(act.kind, act.pivot, act.from, to, {
      axis: act.axis,
      snap: o.ctrl,
      fine: o.shift,
      typed,
    });
    this.draw();
  }

  private finish(ok: boolean): void {
    const { act, object, chosen } = this;
    this.act = null;
    if (act && ok && object && !isStill(act.now))
      run('uv.transform', { object: object.id, faces: [...chosen], pivot: act.pivot, ...act.now });
    this.draw();
  }

  private brushAt(p: { x: number; y: number }, pressure: number) {
    const [u, v] = this.toMap(p);
    return { u, v, radius: paintStateOf(this.s).size.peek() / this.view.size, pressure };
  }

  // ------------------------------------------------------------------ the pointer

  onDown = (e: PointerEvent): void => {
    this.canvas.parentElement?.focus({ preventScroll: true });
    const p = this.local(e);
    this.mouse = p;
    if (this.act && !this.act.held) return this.finish(e.button === 0);
    this.canvas.setPointerCapture(e.pointerId);
    const touch = e.pointerType === 'touch';
    if (touch) {
      this.fingers.set(e.pointerId, p);
      if (this.fingers.size === 2) {
        // two fingers move the map; what the first had begun is taken back
        if (this.down?.what === 'paint') viewport.interaction?.tools?.map?.release(true);
        if (this.down?.what === 'act') this.finish(false);
        this.box = null;
        this.down = { id: -1, at: p, what: 'touch', moved: true, extend: false };
        return;
      }
    }
    const extend = e.shiftKey;
    const start = (what: NonNullable<Board['down']>['what'], moved = false) =>
      (this.down = { id: e.pointerId, at: p, what, moved, extend });
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) return void start('pan');
    const map = viewport.interaction?.tools?.map;
    if (this.layout?.paint && map) {
      const keys = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, eraser: e.button === 5 };
      if (map.press(this.brushAt(p, e.pointerType === 'pen' ? e.pressure : 1), keys)) start('paint', true);
      else if (paintStateOf(this.s).tool.peek() === 'FILL' || paintStateOf(this.s).tool.peek() === 'PICK')
        toast('Fill and Pick work on the model');
      return;
    }
    const h = this.grips();
    const reach = touch ? 22 : 9;
    const grip = h && (Object.keys(h) as Grip[]).find((k) => Math.hypot(h[k].x - p.x, h[k].y - p.y) < reach);
    const at = this.toMap(p);
    if (grip) {
      this.begin(grip === 'turn' ? 'rotate' : 'scale', at, true);
      return void start('act');
    }
    const f = this.layout ? faceAt(this.layout.uvs, ...at, -1, 2 / this.view.size) : -1;
    if (f >= 0 && this.chosen.has(f) && !extend) {
      this.begin('move', at, true);
      return void start('act');
    }
    start(touch ? 'pan' : 'box');
  };

  onMove = (e: PointerEvent): void => {
    const p = this.local(e);
    const before = this.mouse;
    this.mouse = p;
    const { down } = this;
    if (e.pointerType === 'touch' && this.fingers.size === 2) {
      const [a, b] = [...this.fingers.values()];
      const old = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, far: Math.hypot(a.x - b.x, a.y - b.y) };
      this.fingers.set(e.pointerId, p);
      const [c, d] = [...this.fingers.values()];
      const mid = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 };
      this.view.x += mid.x - old.x;
      this.view.y += mid.y - old.y;
      this.zoom(Math.hypot(c.x - d.x, c.y - d.y) / (old.far || 1), mid);
      return;
    }
    if (this.act && !this.act.held) return this.follow({ ctrl: e.ctrlKey, shift: e.shiftKey });
    if (!down || down.id !== e.pointerId) return this.draw();
    if (!down.moved && Math.hypot(p.x - down.at.x, p.y - down.at.y) < 4) return;
    down.moved = true;
    if (down.what === 'pan' && before) {
      this.view.x += p.x - before.x;
      this.view.y += p.y - before.y;
    } else if (down.what === 'box') this.box = { from: this.toMap(down.at), to: this.toMap(p) };
    else if (down.what === 'act') return this.follow({ ctrl: e.ctrlKey, shift: e.shiftKey });
    else if (down.what === 'paint') {
      const all = e.getCoalescedEvents?.() ?? [];
      viewport.interaction?.tools?.map?.move(
        (all.length ? all : [e]).map((q) =>
          this.brushAt(this.local(q), e.pointerType === 'pen' ? q.pressure : 1),
        ),
      );
    }
    this.draw();
  };

  onUp = (e: PointerEvent): void => {
    this.fingers.delete(e.pointerId);
    const { down } = this;
    if (down?.what === 'touch') {
      if (!this.fingers.size) this.down = null;
      return;
    }
    if (!down || down.id !== e.pointerId) return;
    this.down = null;
    const lost = e.type === 'pointercancel';
    if (down.what === 'paint') viewport.interaction?.tools?.map?.release(lost);
    else if (down.what === 'act') {
      if (down.moved) this.finish(!lost);
      else {
        this.act = null;
        // (a press on what is chosen without a movement is a click)
        if (!show.islands.peek()) this.pick(this.toMap(down.at), false);
      }
    } else if (!down.moved && !lost) {
      if (e.button === 0) this.pick(this.toMap(down.at), down.extend);
    } else if (down.what === 'box' && this.box && this.layout) {
      const { from, to } = this.box;
      const b: Box = [
        Math.min(from[0], to[0]),
        Math.min(from[1], to[1]),
        Math.max(from[0], to[0]),
        Math.max(from[1], to[1]),
      ];
      let faces = facesIn(this.layout.uvs, b);
      if (show.islands.peek()) faces = wholeIslands(this.layout.mesh, faces);
      this.choose(down.extend ? new Set([...this.chosen, ...faces]) : faces);
    }
    this.box = null;
    this.draw();
  };

  onLeave = (): void => {
    if (this.down) return;
    this.mouse = this.act ? this.mouse : null;
    this.draw();
  };

  onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.zoom(Math.pow(1.0016, -Math.max(-240, Math.min(240, e.deltaY))), this.local(e));
  };

  /** A key while the pointer is here; true when it was one of these. */
  onKey(e: KeyboardEvent): boolean {
    const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    const { act } = this;
    if (act) {
      if (k === 'Escape') this.finish(false);
      else if (k === 'Enter' || k === ' ') this.finish(true);
      else if (k === 'X' || k === 'U') act.axis = act.axis === 'U' ? null : 'U';
      else if (k === 'Y' || k === 'V') act.axis = act.axis === 'V' ? null : 'V';
      else if (/^[0-9.]$/.test(k)) act.typed += k;
      else if (k === '-') act.typed = act.typed.startsWith('-') ? act.typed.slice(1) : `-${act.typed}`;
      else if (k === 'Backspace') act.typed = act.typed.slice(0, -1);
      this.follow({ ctrl: e.ctrlKey, shift: e.shiftKey });
      return true;
    }
    if (e.ctrlKey || e.metaKey) return false;
    const from = this.mouse && this.toMap(this.mouse);
    if (this.layout?.paint) return viewport.interaction?.tools?.key(e.shiftKey ? `Shift+${k}` : k) ?? false;
    if (e.altKey) {
      if (k === 'A') this.choose([]);
      return k === 'A';
    }
    switch (k) {
      case 'G':
        this.begin('move', from);
        return true;
      case 'R':
        this.begin('rotate', from);
        return true;
      case 'S':
        this.begin('scale', from);
        return true;
      case 'A':
        if (this.layout) this.choose(this.layout.mesh.faces.keys());
        return true;
      case 'L': {
        const f = from && this.layout ? faceAt(this.layout.uvs, ...from, -1, 2 / this.view.size) : -1;
        if (f >= 0) this.choose([...this.chosen, ...wholeIslands(this.layout!.mesh, [f])]);
        return true;
      }
      case 'P':
        pack(this.s, this.object);
        return true;
      case 'U':
        unwrap(this.s, this.object);
        return true;
      case 'Home':
        this.fit();
        return true;
    }
    return false;
  }
}

const unwrap = (s: ProjectSession, o: ObjectData | null, params: object = {}) => {
  if (!o) return;
  // (a head takes a second or two: the press is seen before)
  toast('Unwrapping …');
  setTimeout(() => run('uv.unwrap', { object: o.id, ...params }), 40);
};
const pack = (s: ProjectSession, o: ObjectData | null) => {
  const mesh = o && s.doc.getMesh(o.data!);
  if (!mesh) return;
  // (all of them: packing some would lay them over the others; ribbons of hair keep the places of their pictures)
  const faces = facesWithoutRibbons(s.doc, o, mesh) ?? mesh.faces.keys();
  run('uv.pack_islands', { object: o.id, faces: [...faces] });
};

export function UVEdit({ session: s }: { session: ProjectSession }) {
  void sceneRevisionOf(s).value;
  const sel = s.state.$meshSelection.value;
  const mode = s.state.$mode.value;
  void s.state.$activeId.value;
  void paintStateOf(s).size.value;
  const o = activeMesh(s);
  const layout = layoutOf(s, o);
  const mesh = o?.type === 'MESH' && o.data ? s.doc.getMesh(o.data) : null;
  const ref = useRef<HTMLCanvasElement>(null);
  const board = useRef<Board | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  useTabStrip(strip, mode);
  const image = useBaseImage(s, o);
  const { checker, stretch, islands } = show;
  const chosen = mode === 'EDIT' ? sel.faces : NONE;

  useEffect(() => {
    const c = ref.current!;
    const b = (board.current = new Board(c, s));
    const seen = new ResizeObserver(() => b.fit());
    seen.observe(c);
    const wheel = (e: WheelEvent) => b.onWheel(e);
    c.addEventListener('wheel', wheel, { passive: false });
    const brush: Parameters<typeof paintListeners.add>[0] = (paint, p, atlas, index) => {
      if (b.layout?.paint !== paint) return;
      b.picture.draw(p, atlas, index);
      b.draw();
    };
    paintListeners.add(brush);
    return () => {
      seen.disconnect();
      c.removeEventListener('wheel', wheel);
      paintListeners.delete(brush);
      b.dispose();
      board.current = null;
    };
  }, [s]);

  // the board shows what is there now
  useEffect(() => {
    const b = board.current;
    if (!b) return;
    b.layout = layout;
    b.object = o;
    b.chosen = chosen;
    b.image = image;
    if (layout?.paint && o) {
      const slots = o.material_slots.map((m) => (m ? s.doc.getMaterial(m) : null));
      const plain: Vec3 = [0.8, 0.8, 0.8];
      const colours = slots.map((m) => (m ? (m.base_color.slice(0, 3) as Vec3) : plain));
      b.picture.show(layout.paint, (f) => colours[layout.mesh.faceMaterials[f]] ?? plain);
    }
    b.draw();
  });

  // squares and seams on the model
  const model = useMemo(() => ({ of: null as OnModel | null }), []);
  useEffect(() => {
    const engine = viewport.engine;
    if (!engine) return;
    const seamed = mode === 'EDIT' && mesh ? mesh : null;
    if (!model.of && (checker.value || seamed)) model.of = new OnModel(engine);
    model.of?.show(o?.id ?? null, {
      checker: checker.value && !!layout && !layout.paint,
      mesh: seamed,
    });
  });
  useEffect(
    () => () => {
      model.of?.dispose();
      model.of = null;
    },
    [model],
  );

  const count = layout && !layout.paint ? islandsOf(layout.mesh).list.length : 0;
  const editing = mode === 'EDIT';
  const seam = (clear: boolean) => {
    if (!sel.edges.size) return toast('Choose edges in the viewport first (Edit Mode, edges)');
    run('mesh.mark_seam', { clear });
  };
  const menu = (): MenuItem[] => [
    { label: 'Unwrap', shortcut: 'U', enabled: () => !!mesh, action: () => unwrap(s, o) },
    {
      label: 'Unwrap Along Marked Seams Only',
      enabled: () => !!mesh,
      action: () => unwrap(s, o, { seams: 'MARKED' }),
    },
    { label: 'Pack Islands', shortcut: 'P', enabled: () => count > 0, action: () => pack(s, o) },
    { sep: true },
    { label: 'Move', shortcut: 'G', action: () => board.current?.begin('move', null) },
    { label: 'Turn', shortcut: 'R', action: () => board.current?.begin('rotate', null) },
    { label: 'Scale', shortcut: 'S', action: () => board.current?.begin('scale', null) },
    {
      label: 'Mirror Left to Right',
      enabled: () => count > 0,
      action: () => run('uv.transform', { object: o!.id, mirror: 'U', each: true }),
    },
    {
      label: 'Mirror Upside Down',
      enabled: () => count > 0,
      action: () => run('uv.transform', { object: o!.id, mirror: 'V', each: true }),
    },
    { sep: true },
    {
      label: 'Select All',
      shortcut: 'A',
      action: () => layout && board.current?.choose(layout.mesh.faces.keys()),
    },
    { label: 'Select None', shortcut: 'Alt+A', action: () => board.current?.choose([]) },
    { label: 'Show the Whole Map', shortcut: 'Home', action: () => board.current?.fit() },
    { sep: true },
    { label: 'Mark Seam', enabled: () => editing, action: () => seam(false) },
    { label: 'Clear Seam', enabled: () => editing, action: () => seam(true) },
    { label: 'Other Projections', submenu: UV_MENU },
  ];
  const button = (
    label: string,
    testId: string,
    title: string,
    act: () => void,
    on?: boolean,
    off?: boolean,
  ) => (
    <button
      type="button"
      class={`btn ${on ? 'active' : ''}`}
      aria-pressed={on}
      disabled={off}
      title={title}
      data-testid={testId}
      onClick={act}
    >
      {label}
    </button>
  );
  return (
    <div class="column uv-edit" onPointerDown={(e) => e.stopPropagation()}>
      <div class="area-header tab-strip" ref={strip}>
        <MenuButton label="UV" items={menu} />
        {layout?.paint ? (
          <span class="hint" data-testid="uv-info">
            Painting on the picture · {layout.paint.size} × {layout.paint.size}
          </span>
        ) : (
          <>
            {button(
              'Unwrap',
              'uv-unwrap',
              'Cuts the surface open and lays it flat (U)',
              () => unwrap(s, o),
              false,
              !mesh,
            )}
            {button(
              'Pack',
              'uv-pack',
              'Lays all islands into the square, evenly large (P)',
              () => pack(s, o),
              false,
              !count,
            )}
            <span class="btn-group">
              {button(
                'Mark Seam',
                'uv-seam',
                'The chosen edges are cut by Unwrap',
                () => seam(false),
                false,
                !editing,
              )}
              {button(
                'Clear',
                'uv-seam-clear',
                'The chosen edges are no seams',
                () => seam(true),
                false,
                !editing,
              )}
            </span>
            <span class="btn-group">
              {button(
                'Islands',
                'uv-islands',
                'A click takes a whole island',
                () => (islands.value = true),
                islands.value,
              )}
              {button(
                'Faces',
                'uv-faces',
                'A click takes one face',
                () => (islands.value = false),
                !islands.value,
              )}
            </span>
          </>
        )}
        {!layout?.paint &&
          button(
            'Squares',
            'uv-checker',
            'Shows squares of the map on the model: where they are not square the picture is drawn out',
            () => (checker.value = !checker.peek()),
            checker.value,
            !layout,
          )}
        {!layout?.paint &&
          button(
            'Stretch',
            'uv-stretch',
            'Colours the map: green fits, blue has too few pixels for its size, red too many',
            () => (stretch.value = !stretch.peek()),
            stretch.value,
            !layout,
          )}
        <button
          type="button"
          class="btn icon"
          title="Show the whole map (Home)"
          aria-label="Show the whole map"
          data-testid="uv-fit"
          onClick={() => board.current?.fit()}
        >
          <Icon name="fit" />
        </button>
        {count > 0 && (
          <span class="hint" data-testid="uv-info">
            {count} island{count === 1 ? '' : 's'} · {layout!.uvs.length} faces
            {chosen.size ? ` · ${chosen.size} chosen` : ''}
          </span>
        )}
      </div>
      <div
        class="uv-board"
        tabIndex={0}
        data-testid="uv-board"
        onPointerEnter={(e) => (e.currentTarget as HTMLElement).focus({ preventScroll: true })}
        onKeyDown={(e) => {
          if (!board.current?.onKey(e)) return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <canvas
          ref={ref}
          data-testid="uv-editor"
          data-chosen={chosen.size}
          onPointerDown={(e) => board.current?.onDown(e)}
          onPointerMove={(e) => board.current?.onMove(e)}
          onPointerUp={(e) => board.current?.onUp(e)}
          onPointerCancel={(e) => board.current?.onUp(e)}
          onPointerLeave={() => board.current?.onLeave()}
          onContextMenu={(e) => e.preventDefault()}
        />
        {!layout && (
          <p class="uv-empty">
            {mesh ? 'This mesh has no UV map yet: press Unwrap.' : 'Click a mesh to see its UV map.'}
          </p>
        )}
      </div>
    </div>
  );
}

const NONE: ReadonlySet<number> = new Set();

/** The picture of the base colour of the object's first material. */
function useBaseImage(s: ProjectSession, o: ObjectData | null): ImageBitmap | null {
  const mat = o?.material_slots?.[0] ? s.doc.getMaterial(o.material_slots[0]) : null;
  const id = mat?.textures.base_color?.image ?? null;
  const [img, setImg] = useState<ImageBitmap | null>(null);
  useEffect(() => {
    setImg(null);
    const bytes = id && s.doc.getImageBytes(id);
    const info = id && s.doc.getImage(id);
    if (!bytes || !info) return;
    let open = true;
    void createImageBitmap(new Blob([bytes as BlobPart], { type: info.mime })).then(
      (b) => open && setImg(b),
      () => undefined,
    );
    return () => {
      open = false;
    };
  }, [id, s]);
  return img;
}
