import * as THREE from 'three';
import { effect, signal } from '@preact/signals';
import {
  buildTopology,
  flushSelection,
  previewMeshTool,
  type Mat4,
  type MeshData,
  type MeshSelection,
  type OperatorContext,
  type SelectMode,
  type Vec3,
} from '@3d-editor/core';
import type { ComponentType } from 'preact';
import { registry, run } from '../../editor/editor';
import { sceneRevisionOf } from '../../project/revisions';
import { projectEditVerts } from '../../viewport/picking';
import type { GuidedTool, GuideHost, GuideKeys, ScreenPoint } from '../hooks';

/*
 * What the guided tools of Edit Mode share: the mesh they work on, a canvas over the picture, a preview
 * that is the operator itself without storing (core `previewMeshTool`), and the one call that stores.
 */

export interface Edited {
  id: string;
  mesh: MeshData;
  world: Mat4;
}

export const distance = (a: ScreenPoint, b: ScreenPoint): number => Math.hypot(a.x - b.x, a.y - b.y);

export abstract class Guided implements GuidedTool {
  abstract readonly Bar: ComponentType;
  /** Raised when what the bar shows has changed. */
  readonly changed = signal(0);
  /** Why nothing can be made of it now. */
  problem: string | null = null;
  protected readonly canvas = document.createElement('canvas');
  private raf = 0;
  private over = false;
  private late = 0;
  private readonly watch: () => void;

  constructor(protected readonly host: GuideHost) {
    const { canvas } = this;
    canvas.className = 'stage-overlay';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.dataset.testid = 'guided-overlay';
    host.layer.append(canvas);
    host.engine.onAfterRender.add(this.frame);
    // the mode is left, somebody else changes the mesh: worked out anew, or ended
    this.watch = effect(() => {
      const { state } = host.session;
      void state.$mode.value;
      void state.$activeId.value;
      void state.$selectMode.value;
      void state.$meshSelection.value;
      void sceneRevisionOf(host.session).value;
      this.schedule();
    });
  }

  protected get engine() {
    return this.host.engine;
  }

  protected get session() {
    return this.host.session;
  }

  /** The mesh in Edit Mode as it is stored; null once there is none. */
  protected edited(): Edited | null {
    const { doc, state } = this.session;
    const o = state.activeId ? this.engine.ev?.byId.get(state.activeId) : null;
    const mesh = o?.data.type === 'MESH' && o.data.data ? doc.getMesh(o.data.data) : null;
    if (state.mode !== 'EDIT' || !o || !mesh) return null;
    return { id: o.id, mesh, world: [...o.worldMatrix] as unknown as Mat4 };
  }

  private context(): OperatorContext {
    const { doc, state } = this.session;
    return { doc, state, origin: doc.origin, source: 'ui', report: () => undefined, ui: {} };
  }

  /** What an operator would make of the mesh now; null with `problem` set when it refuses. */
  protected dryRun(
    operator: string,
    params: Record<string, unknown>,
  ): { mesh: MeshData; selection: MeshSelection; warnings: string[] } | null {
    this.problem = null;
    try {
      const r = previewMeshTool(registry, this.context(), operator, params);
      const warnings = Array.isArray(r.info?.warnings) ? (r.info.warnings as string[]) : [];
      const selection = flushSelection(r.mesh, r.selection, this.session.state.selectMode);
      return { mesh: r.mesh, selection, warnings };
    } catch (e) {
      this.problem = e instanceof Error ? e.message : String(e);
      return null;
    }
  }

  protected showMesh(r: { mesh: MeshData; selection: MeshSelection } | null): void {
    const e = this.edited();
    if (e) this.engine.setMeshOverride(e.id, r?.mesh ?? null, r?.selection ?? null);
  }

  protected say(text: string): void {
    this.session.view.hud.value = text;
  }

  /** The selection and its kind before a tool whose new line is chosen as edges. */
  private before: { mode: SelectMode; selection: MeshSelection } | null = null;

  /** A new line of edges is chosen afterwards, and seen before: not in face mode, which cannot show it. */
  protected chooseEdges(): void {
    const { state } = this.session;
    if (state.selectMode !== 'FACE') return;
    this.before = { mode: 'FACE', selection: state.meshSelection };
    run('mesh.select_mode', { type: 'EDGE' }, 'hotkey');
  }

  /** Stores what is shown as one undo step; when the operator refuses, the tool stays. */
  protected commit(operator: string, params: Record<string, unknown>): void {
    this.clear();
    if (run(operator, params, 'hotkey')) {
      this.before = null;
      this.end();
    } else this.schedule();
  }

  /** Takes off what was shown, before the operator runs or the tool ends. */
  protected clear(): void {
    const id = this.session.state.activeId;
    if (id && this.engine.meshOverrides.has(id)) this.engine.setMeshOverride(id, null);
  }

  private end(): void {
    if (this.over) return;
    this.over = true;
    this.watch();
    cancelAnimationFrame(this.raf);
    this.clear();
    const { before, session } = this;
    if (before && session.state.mode === 'EDIT') {
      session.state.selectMode = before.mode;
      session.state.meshSelection = before.selection;
    }
    this.engine.onAfterRender.delete(this.frame);
    this.canvas.remove();
    this.session.view.hud.value = null;
    this.engine.requestRender();
    this.host.done();
  }

  cancel(): void {
    this.end();
  }

  /** Works out what is shown once before the next picture, however often the pointer moves. */
  protected schedule(): void {
    if (this.raf || this.over) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.settle();
    });
  }

  /** What is waiting to be worked out, now. */
  protected settle(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.over) return;
    if (!this.edited()) {
      // the scene that is shown is behind the project for a moment: once more, before the next picture
      const { doc, state } = this.session;
      const o = state.activeId ? doc.getObject(state.activeId) : null;
      if (state.mode !== 'EDIT' || o?.type !== 'MESH' || this.late++ > 600) this.end();
      else this.schedule();
      return;
    }
    this.late = 0;
    this.update();
    this.changed.value++;
    this.frame();
  }

  /** Brings the preview to where the hand is. */
  protected abstract update(): void;
  protected abstract paint(g: CanvasRenderingContext2D): void;

  private readonly frame = (): void => {
    const { canvas, engine } = this;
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
    this.paint(g);
  };

  // ---- places

  private flat: { key: unknown[]; verts: { x: number; y: number; visible: boolean }[] } | null = null;
  private topo: { mesh: MeshData; edges: [number, number][] } | null = null;

  protected edgesOf(mesh: MeshData): [number, number][] {
    if (this.topo?.mesh !== mesh) this.topo = { mesh, edges: buildTopology(mesh).edges };
    return this.topo.edges;
  }

  /** The vertices in the picture, and which of them are seen (kept until the view changes). */
  protected flatVerts(e: Edited): { x: number; y: number; visible: boolean }[] {
    const cam = this.engine.camera;
    cam.updateMatrixWorld();
    const key = [
      e.mesh,
      e.world.join(),
      cam.matrixWorld.elements.join(),
      cam.projectionMatrix.elements.join(),
      this.engine.width,
      this.engine.height,
      this.session.view.xray.value,
    ];
    if (!this.flat || !this.flat.key.every((v, i) => v === key[i]))
      this.flat = {
        key,
        verts: projectEditVerts(this.engine, e.mesh, e.world, this.session.view.xray.value),
      };
    return this.flat.verts;
  }

  /** Metres of the world that a pixel covers at a place. */
  protected metresPerPixel(at: Vec3): number {
    const o = new THREE.Vector3(...at);
    const a = this.engine.project(o);
    const p = this.engine.viewPlanePoint(a.x, a.y, o);
    const q = this.engine.viewPlanePoint(a.x + 10, a.y, o);
    return p && q ? p.distanceTo(q) / 10 : 0.01;
  }

  // ---- the hand

  press(_p: ScreenPoint, _keys: GuideKeys): boolean {
    return false;
  }
  move(_p: ScreenPoint, _keys: GuideKeys): void {}
  release(_cancel: boolean): void {}
  tap(_p: ScreenPoint, _keys: GuideKeys): void {}
  hover(_p: ScreenPoint | null, _keys: GuideKeys): void {}
  wheel(_up: boolean): boolean {
    return false;
  }
  abstract key(e: KeyboardEvent): boolean;
}

/** Before the first touch or move: whether this is a screen for fingers. */
export const byTouch = (): boolean => window.matchMedia?.('(pointer: coarse)').matches ?? false;

/** A step that reads well and is about `size`: 1, 2 or 5 of a power of ten. */
export function roundStep(size: number): number {
  const p = 10 ** Math.floor(Math.log10(Math.max(size, 1e-9)));
  const r = size / p;
  return (r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10) * p;
}

// ---- drawing over the picture

export const INK = '#7fe3ff';
export const SNAPPED = '#ffe27a';

/** A line with a dark rim: seen on light and dark pictures alike. */
export function stroke(
  g: CanvasRenderingContext2D,
  way: readonly ScreenPoint[],
  colour: string,
  width: number,
  dash: number[] = [],
  rim = true,
): void {
  if (way.length < 2) return;
  g.lineCap = dash.length ? 'butt' : 'round';
  g.setLineDash(dash);
  for (const [c, w] of [
    ['rgba(0, 0, 0, 0.55)', rim ? width + 2 : 0],
    [colour, width],
  ] as const) {
    if (!w) continue;
    g.strokeStyle = c;
    g.lineWidth = w;
    g.beginPath();
    way.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    g.stroke();
  }
  g.setLineDash([]);
}

export function dot(g: CanvasRenderingContext2D, p: ScreenPoint, r: number, fill: string): void {
  g.beginPath();
  g.arc(p.x, p.y, r, 0, Math.PI * 2);
  g.fillStyle = fill;
  g.strokeStyle = 'rgba(0, 0, 0, 0.75)';
  g.lineWidth = 1.5;
  g.fill();
  g.stroke();
}

export function ring(g: CanvasRenderingContext2D, p: ScreenPoint, r: number, colour: string): void {
  for (const [c, w] of [
    ['rgba(0, 0, 0, 0.55)', 4],
    [colour, 2],
  ] as const) {
    g.beginPath();
    g.arc(p.x, p.y, r, 0, Math.PI * 2);
    g.strokeStyle = c;
    g.lineWidth = w;
    g.stroke();
  }
}
