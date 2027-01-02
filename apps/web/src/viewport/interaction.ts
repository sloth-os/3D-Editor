import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { signal } from '@preact/signals';
import {
  edgeKey,
  emptySelection,
  parseEdgeKey,
  selectionFromEdges,
  selectionFromFaces,
  selectionFromVerts,
  selectionPivot,
  type MeshSelection,
  type TransformMode,
  type Vec3,
} from '@3d-editor/core';
import type { ViewportEngine } from './engine';
import type { ProjectSession } from '../project/session';
import { ModalTransform, type ModalKind, type ModalTool } from './modal-transform';
import { clonePose, poseBasis, poseDirection, posePosition } from './navigation';
import { nearestEdge, nearestVertex, objectsInRect, pickFace, pickObject, projectEditVerts } from './picking';
import { prefs } from '../app/prefs';
import { telemetry } from '../telemetry/telemetry';
import { continueRepeat, type RepeatAction } from '../editor/runner';
import { BrushStroke } from './brush';
import {
  modelModule,
  type ChoiceTools,
  type GuidedTool,
  type GuidedToolId,
  type GuideKeys,
  type ModeTools,
  type PenPoint,
  type PenTools,
  type StageTools,
} from '../stage/hooks';

export interface InteractionHost {
  run(id: string, params?: unknown, source?: 'hotkey' | 'ui' | 'toolbar'): boolean;
  openContextMenu(x: number, y: number): void;
}

type DragMode = 'orbit' | 'turn' | 'pan' | 'zoom' | 'box' | 'pose' | 'none';

const GIZMO_KINDS: Record<'translate' | 'rotate' | 'scale', ModalKind> = {
  translate: 'translate',
  rotate: 'rotate',
  scale: 'resize',
};

/**
 * Pointer/touch handling for the viewport: Blender-style navigation (MMB / Alt+LMB emulation /
 * touch), click & box selection in object and edit mode, 3D cursor placement, modal G/R/S
 * transforms and the move/rotate/scale gizmo.
 */
export class ViewportInteraction {
  readonly boxRect = signal<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  modal: ModalTool | null = null;
  /** The animation tools, once loaded (stage/hooks.ts); Pose Mode's pointer and keys go to them. */
  stage: StageTools | null = null;
  /** The tools of the mode for work by hand that is on (stage/hooks.ts, `modeModules`), once loaded. */
  tools: ModeTools | null = null;
  /** The tool of Edit Mode that is being guided by hand, until it is finished. */
  readonly guided = signal<GuidedTool | null>(null);
  /** The pointer a guided tool has taken. */
  private guiding: number | null = null;
  /** A brush of these tools is down. */
  private drawing: { pointer: number } | null = null;
  /** A pen has been used: fingers move the view, however many. */
  private penSeen = false;
  private stroke: BrushStroke | null = null;
  private drag: {
    mode: DragMode;
    x: number;
    y: number;
    startX: number;
    startY: number;
    button: number;
    moved: boolean;
    shift: boolean;
    ctrl: boolean;
  } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { dist: number; cx: number; cy: number } | null = null;
  readonly mouse = { x: 0, y: 0, inside: false };
  private gizmo: TransformControls;
  private gizmoProxy = new THREE.Object3D();
  /** `held`: the magnet has what is dragged by the middle; the handle itself says nothing then. */
  private gizmoStart: { matrix: THREE.Matrix4; modal: ModalTool; held: boolean } | null = null;
  private disposers: (() => void)[] = [];

  constructor(
    readonly engine: ViewportEngine,
    readonly session: ProjectSession,
    readonly el: HTMLElement,
    readonly host: InteractionHost,
  ) {
    // before the gizmo, which listens on the canvas and begins its drag there: a finger has not hovered
    el.addEventListener(
      'pointerdown',
      (e) => {
        const p = this.local(e);
        this.mouse.x = p.x;
        this.mouse.y = p.y;
      },
      true,
    );
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('pointercancel', this.onPointerUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerleave', () => {
      this.mouse.inside = false;
      this.stage?.hover(null);
      this.pen?.hover(null);
      this.tools?.choice?.hover(null);
      this.guided.peek()?.hover(null, { shift: false, ctrl: false, touch: false });
    });
    el.addEventListener('pointerenter', () => (this.mouse.inside = true));

    // transform gizmo
    this.gizmo = new TransformControls(engine.camera, engine.canvas);
    this.gizmo.setSize(0.9);
    engine.overlay.add(this.gizmoProxy);
    engine.overlay.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('dragging-changed', (e) =>
      this.onGizmoDragging(!!(e as unknown as { value: boolean }).value),
    );
    this.gizmo.addEventListener('objectChange', () => this.onGizmoChange());
    this.gizmo.addEventListener('change', () => engine.requestRender());
    engine.onAfterRender.add(this.updateGizmo);
    this.disposers.push(() => engine.onAfterRender.delete(this.updateGizmo));
  }

  /** What clicks choose and gestures move in the mode that is on, besides objects and meshes. */
  private get choice(): ChoiceTools | null {
    return this.session.state.mode === 'POSE' ? this.stage : (this.tools?.choice ?? null);
  }

  /** The brush that is on: of the mode's tools, or of Pose Mode. */
  private get pen(): PenTools | null {
    return (this.session.state.mode === 'POSE' ? this.stage?.pen : this.tools?.pen) ?? null;
  }

  // ------------------------------------------------------------------ gizmo

  private updateGizmo = () => {
    const tool = this.session.view.tool.value;
    const modeMap: Record<string, 'translate' | 'rotate' | 'scale'> = {
      move: 'translate',
      rotate: 'rotate',
      scale: 'scale',
    };
    const gmode = modeMap[tool];
    const st = this.session.state;
    const posed = gmode ? this.choice?.gizmo(GIZMO_KINDS[gmode]) : null;
    const byMode = st.mode !== 'OBJECT' && st.mode !== 'EDIT';
    const hasSel =
      st.mode === 'EDIT' ? st.meshSelection.verts.size > 0 : byMode ? !!posed : st.selectedIds.length > 0;
    if (!gmode || !hasSel || this.modal || this.guided.peek() || this.session.view.finder.peek()) {
      if (this.gizmo.object) {
        this.gizmo.detach();
        this.engine.requestRender();
      }
      return;
    }
    if (this.gizmoStart) return;
    this.gizmo.camera = this.engine.camera;
    if (this.gizmo.mode !== gmode) this.gizmo.setMode(gmode);
    const { snapping, snapTo } = this.session.view;
    const snap = snapping.value && (gmode !== 'translate' || snapTo.value === 'INCREMENT');
    // the grid's step in the view drawn (also during an animated view change)
    this.gizmo.setTranslationSnap(snap ? (this.engine.shownPose.distance > 4 ? 1 : 0.1) : null);
    this.gizmo.setRotationSnap(snap ? THREE.MathUtils.degToRad(5) : null);
    this.gizmo.setScaleSnap(snap ? 0.1 : null);
    const p =
      posed?.position ??
      this.gizmoPivot(gmode === 'translate' ? 'TRANSLATE' : gmode === 'rotate' ? 'ROTATE' : 'RESIZE');
    this.gizmoProxy.position.set(p[0], p[1], p[2]);
    if (posed) this.gizmoProxy.quaternion.fromArray(posed.quaternion);
    else this.gizmoProxy.quaternion.identity();
    // bones turn about their own axes
    this.gizmo.setSpace(posed && gmode === 'rotate' ? 'local' : 'world');
    this.gizmoProxy.scale.set(1, 1, 1);
    this.gizmoProxy.updateMatrixWorld(true);
    if (this.gizmo.object !== this.gizmoProxy) {
      this.gizmo.attach(this.gizmoProxy);
      this.engine.requestRender();
    }
  };

  private pivotCache: { key: unknown[]; pivot: Vec3 } | null = null;

  /**
   * Where the gizmo sits: the pivot a transform in `mode` uses (selectionPivot, where the scene
   * shows the selection at the current frame), computed again only when the scene's evaluation, the
   * selection, the pivot point or the cursor changed (the gizmo is placed after every frame).
   */
  private gizmoPivot(mode: TransformMode): Vec3 {
    const st = this.session.state;
    const key: unknown[] = [
      this.engine.ev,
      this.session.doc,
      mode,
      st.mode,
      st.frame,
      st.pivotPoint,
      st.activeId,
      st.selectedIds,
      st.meshSelection,
      st.cursorLocation.join(),
    ];
    const cached = this.pivotCache;
    if (cached && cached.key.every((v, i) => v === key[i])) return cached.pivot;
    const pivot = selectionPivot(this.session.doc, st, st.pivotPoint, { mode });
    this.pivotCache = { key, pivot };
    return pivot;
  }

  private onGizmoDragging(dragging: boolean): void {
    if (dragging) {
      const modal = this.newModal(GIZMO_KINDS[this.gizmo.mode]);
      if (!modal) return;
      const { snapping, snapTo } = this.session.view;
      const held =
        this.gizmo.mode === 'translate' &&
        this.gizmo.axis === 'XYZ' &&
        !this.choice &&
        snapping.peek() &&
        snapTo.peek() !== 'INCREMENT';
      this.gizmoStart = { matrix: this.gizmoProxy.matrixWorld.clone(), modal, held };
      return;
    }
    const g = this.gizmoStart;
    this.gizmoStart = null;
    if (!g) return;
    const res = g.modal.finish(true);
    if (res && g.held) {
      this.host.run(res.operator, res.params, 'toolbar');
      this.updateGizmo();
      return;
    }
    // bones are stored as they were shown
    if (res && this.choice) this.host.run(res.operator, res.params, 'toolbar');
    else if (res) {
      const p = res.params;
      if (this.gizmo.mode === 'translate')
        p.value = this.gizmoProxy.position
          .clone()
          .sub(new THREE.Vector3().setFromMatrixPosition(g.matrix))
          .toArray();
      else if (this.gizmo.mode === 'rotate') {
        const q = this.gizmoProxy.quaternion.clone();
        const angle = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
        const s = Math.sqrt(Math.max(0, 1 - q.w * q.w)) || 1;
        const axis = [q.x / s, q.y / s, q.z / s].map((v) => v * Math.sign(q.w || 1));
        p.value = angle;
        p.axis = axis;
      } else p.value = this.gizmoProxy.scale.toArray();
      if (Math.abs(Number(p.value) || 0) > 0 || Array.isArray(p.value))
        this.host.run(res.operator, p, 'toolbar');
    }
    this.updateGizmo();
  }

  private onGizmoChange(): void {
    const g = this.gizmoStart;
    if (!g || g.held) return;
    // reuse the modal transform preview with the gizmo's delta
    const m = g.modal;
    const pos = this.gizmoProxy.position.clone().sub(new THREE.Vector3().setFromMatrixPosition(g.matrix));
    const mat = new THREE.Matrix4();
    if (this.gizmo.mode === 'translate') mat.makeTranslation(pos.x, pos.y, pos.z);
    else if (this.gizmo.mode === 'rotate')
      // from where it was turned at the start: the identity except on a bone
      mat.makeRotationFromQuaternion(
        this.gizmoProxy.quaternion
          .clone()
          .multiply(new THREE.Quaternion().setFromRotationMatrix(g.matrix).invert()),
      );
    else mat.makeScale(this.gizmoProxy.scale.x, this.gizmoProxy.scale.y, this.gizmoProxy.scale.z);
    m.current = mat.toArray();
    m.preview();
  }

  /** True while the gizmo handles the pointer. */
  private gizmoActive(): boolean {
    return !!this.gizmo.object && (this.gizmo.dragging || this.gizmo.axis !== null);
  }

  // ------------------------------------------------------------------ modal transforms

  /** The action the running modal transform completes (see {@link startModal}). */
  private modalContinues: RepeatAction | null = null;

  /**
   * Starts an interactive G / R / S transform. `continues`: the operation it completes (the
   * duplicate of Duplicate and Move, the extrusion of Extrude and Move), which Repeat Last (Shift+R)
   * then repeats together with the confirmed transform, like Blender's macros.
   */
  startModal(kind: ModalKind, continues: RepeatAction | null = null): void {
    if (this.modal) return;
    this.endGuided();
    const st = this.session.state;
    if (st.mode !== 'OBJECT' && st.mode !== 'EDIT' && !this.choice) return;
    const m = this.newModal(kind);
    if (!m) return;
    if (m.isEmpty) {
      m.finish(false);
      return;
    }
    this.modal = m;
    this.modalContinues = continues;
    this.el.focus();
    telemetry.count('editor.modal.started', 1, { kind });
  }

  /** Starts a gesture of a mode's tools that runs as G, R and S do: the size of a brush. */
  startTool(tool: ModalTool): void {
    if (this.modal) return;
    this.modal = tool;
    this.modalContinues = null;
    this.el.focus();
  }

  /** Counts what was asked for: a tool that is loaded after another was begun is not started. */
  private asked = 0;

  /** Begins a tool of Edit Mode that is guided by hand; `layer`: where it may draw. */
  async startGuided(id: GuidedToolId, params: Record<string, unknown> = {}): Promise<void> {
    const layer = this.el.querySelector<HTMLElement>('.stage-host');
    if (!modelModule.load || !layer || this.modal) return;
    this.endGuided();
    const mine = ++this.asked;
    const { createGuided } = await modelModule.load();
    if (mine !== this.asked || this.modal || this.session.state.mode !== 'EDIT') return;
    const { engine, session } = this;
    this.guided.value = createGuided(
      { engine, session, layer, done: () => (this.guided.value = null) },
      id,
      params,
    );
    if (!this.guided.peek()) return;
    this.el.focus({ preventScroll: true });
    telemetry.count('editor.guided.started', 1, { tool: id });
  }

  endGuided(): void {
    this.asked++;
    this.guiding = null;
    this.guided.peek()?.cancel();
    this.guided.value = null;
  }

  private guideKeys(e: PointerEvent): GuideKeys {
    const ctrl = e.ctrlKey || e.metaKey || this.session.view.snapping.value;
    return { shift: e.shiftKey, ctrl, touch: e.pointerType === 'touch' };
  }

  /** A transform of what the mode is about; null in Pose Mode without a chosen bone. */
  private newModal(kind: ModalKind): ModalTool | null {
    const mouse = { x: this.mouse.x, y: this.mouse.y };
    if (this.session.state.mode === 'POSE' || this.choice) return this.choice?.transform(kind, mouse) ?? null;
    return new ModalTransform(this.engine, this.session, kind, mouse);
  }

  finishModal(confirm: boolean): void {
    const m = this.modal;
    if (!m) return;
    const continues = this.modalContinues;
    this.modal = null;
    this.modalContinues = null;
    const res = m.finish(confirm);
    telemetry.count('editor.modal.finished', 1, { kind: m.kind, confirmed: confirm });
    if (res) {
      // the confirmed transform is the last step of the operation it completes (Repeat Last)
      continueRepeat(continues);
      try {
        this.host.run(res.operator, res.params, 'hotkey');
      } finally {
        continueRepeat(null);
      }
    }
  }

  /** Keys while a modal transform runs. Returns true if handled. */
  modalKey(e: KeyboardEvent): boolean {
    const m = this.modal;
    if (!m) return false;
    const k = e.key;
    if (k === 'Escape') {
      this.finishModal(false);
      return true;
    }
    if (k === 'Enter' || k === ' ') {
      this.finishModal(true);
      return true;
    }
    const up = k.toUpperCase();
    if (up === 'X' || up === 'Y' || up === 'Z') {
      m.setAxis(up, e.shiftKey);
      return true;
    }
    if (up === 'G' || up === 'R' || up === 'S') {
      const kind: ModalKind = up === 'G' ? 'translate' : up === 'R' ? 'rotate' : 'resize';
      const st = this.session.state;
      // G again slides what is chosen over the surface; not while it completes an extrusion or a copy
      const slides = up === 'G' && m.kind === 'translate' && !this.modalContinues;
      if (slides && st.mode === 'EDIT' && modelModule.load) {
        this.finishModal(false);
        void this.startGuided(st.meshSelection.edges.size ? 'EDGE_SLIDE' : 'VERT_SLIDE');
      } else if (kind !== m.kind && !m.alone) {
        m.finish(false);
        this.modal = this.newModal(kind);
      }
      return true;
    }
    if (m.typeKey(k)) return true;
    return false;
  }

  // ------------------------------------------------------------------ pointer handling

  private local(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private penPoint(e: PointerEvent): PenPoint {
    // (a mouse has no pressure; a finger's says how flat it lies)
    const pressure = e.pointerType === 'pen' ? e.pressure : 1;
    return { ...this.local(e), pressure };
  }

  private onPointerDown = (e: PointerEvent) => {
    const p = this.local(e);
    this.mouse.x = p.x;
    this.mouse.y = p.y;
    this.el.focus({ preventScroll: true });
    if (this.modal) {
      // the second finger says that the first was not meant to drag: both move the view
      const second = this.posing && e.pointerType === 'touch';
      this.finishModal(!second && e.button === 0);
      e.preventDefault();
      if (!second) return;
      this.posing = false;
    }
    if (e.pointerType === 'pen') this.penSeen = true;
    if (e.pointerType === 'touch') {
      this.pointers.set(e.pointerId, p);
      // (the gizmo has captured the finger that drags it, and ends when that goes up)
      if (!this.gizmo.dragging) this.el.setPointerCapture(e.pointerId);
      if (this.pointers.size === 2) {
        // the second finger says that the first was not meant to draw
        if (this.drawing) {
          this.drawing = null;
          this.pen?.release(true);
        }
        const [a, b] = [...this.pointers.values()];
        this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
        this.drag = null;
        if (this.guiding !== null) {
          this.guiding = null;
          this.guided.peek()?.release(true);
        }
        return;
      }
    }
    if (this.gizmoActive()) return;
    // while one looks for a picture every drag is for the view
    const finder = this.session.view.finder.peek();
    const emulate = e.button === 0 && (finder || (prefs.value.ui.emulate3Button && e.altKey));
    const guided = this.guided.peek();
    if (guided && e.button === 2) {
      guided.cancel();
      e.preventDefault();
      return;
    }
    if (guided && e.button === 0 && !emulate) {
      if (guided.press(p, this.guideKeys(e))) {
        // (a press can finish the tool)
        this.guiding = this.guided.peek() ? e.pointerId : null;
        this.el.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      if (e.pointerType !== 'touch') return;
    }
    const st = this.session.state;
    const painting = st.mode === 'SCULPT' || st.mode === 'VERTEX_PAINT';
    const brushPointer = e.pointerType === 'touch' ? this.pointers.size === 1 : e.button === 0 && !emulate;
    if (painting && brushPointer && !finder) {
      const o = st.activeId ? this.session.doc.getObject(st.activeId) : null;
      if (o?.type === 'MESH' && o.data) {
        this.stroke = new BrushStroke(
          this.engine,
          this.session,
          o.id,
          o.data,
          st.mode === 'VERTEX_PAINT',
          e.ctrlKey,
        );
        this.stroke.move(p.x, p.y);
        this.el.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    const { pen } = this;
    const draws =
      e.pointerType === 'touch'
        ? this.pointers.size === 1 && !this.penSeen
        : (e.button === 0 && !emulate) || (e.pointerType === 'pen' && e.button === 5);
    if (pen && draws && !finder) {
      const keys = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, eraser: e.button === 5 };
      if (pen.press(this.penPoint(e), keys)) {
        this.drawing = { pointer: e.pointerId };
        this.el.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    let mode: DragMode = 'none';
    if (e.button === 1 || emulate) {
      const turns = finder && this.session.view.finderTurns.peek();
      mode = e.shiftKey ? 'pan' : e.ctrlKey ? 'zoom' : turns ? 'turn' : 'orbit';
    } else if (finder && e.button === 2) mode = 'turn';
    else if (e.button === 0) {
      const touch = e.pointerType === 'touch';
      // (a brush beside what it paints turns the view)
      mode = touch || pen ? 'orbit' : 'box';
      if (!e.shiftKey && !e.ctrlKey && this.choice?.grabs(p, touch)) mode = 'pose';
    } else if (e.button === 2) {
      if (e.shiftKey) this.placeCursor(p.x, p.y);
      else this.host.openContextMenu(e.clientX, e.clientY);
      return;
    }
    this.drag = {
      mode,
      x: p.x,
      y: p.y,
      startX: p.x,
      startY: p.y,
      button: e.button,
      moved: false,
      shift: e.shiftKey,
      ctrl: e.ctrlKey,
    };
    this.el.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  private onPointerMove = (e: PointerEvent) => {
    const p = this.local(e);
    this.mouse.x = p.x;
    this.mouse.y = p.y;
    this.mouse.inside = p.x >= 0 && p.y >= 0 && p.x <= this.engine.width && p.y <= this.engine.height;
    if (this.gizmoStart?.held) {
      this.gizmoStart.modal.update(p, { ctrl: true, shift: false });
      return;
    }
    if (this.modal) {
      this.modal.update(p, { ctrl: e.ctrlKey || this.session.view.snapping.value, shift: e.shiftKey });
      return;
    }
    if (this.stroke) {
      this.stroke.move(p.x, p.y);
      return;
    }
    if (this.guiding !== null) {
      if (e.pointerId !== this.guiding) return;
      if (e.pointerType === 'touch') this.pointers.set(e.pointerId, p);
      this.guided.peek()?.move(p, this.guideKeys(e));
      return;
    }
    if (this.drawing) {
      if (e.pointerId !== this.drawing.pointer) return;
      if (e.pointerType === 'touch') this.pointers.set(e.pointerId, p);
      const all = e.getCoalescedEvents?.() ?? [];
      this.pen?.move((all.length ? all : [e]).map((q) => this.penPoint(q)));
      return;
    }
    if (e.pointerType === 'touch' && this.pointers.has(e.pointerId)) {
      this.pointers.set(e.pointerId, p);
      if (this.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2;
        const cy = (a.y + b.y) / 2;
        this.pan(cx - this.pinch.cx, cy - this.pinch.cy);
        if (dist > 0 && this.pinch.dist > 0) this.zoomBy(this.pinch.dist / dist);
        this.pinch = { dist, cx, cy };
        return;
      }
    }
    const d = this.drag;
    if (!d) {
      if (e.pointerType === 'touch') return;
      const guided = this.guided.peek();
      if (guided) {
        // (its bar lies over the view: a hand on the way to a button guides nothing)
        const over = (e.target as Element | null)?.closest?.('.hand-tools, .hand-settings');
        guided.hover(over ? null : p, this.guideKeys(e));
        return;
      }
      this.choice?.hover(p);
      this.pen?.hover(p);
      return;
    }
    const dx = p.x - d.x;
    const dy = p.y - d.y;
    if (!d.moved && Math.hypot(p.x - d.startX, p.y - d.startY) > 4) d.moved = true;
    d.x = p.x;
    d.y = p.y;
    if (d.mode === 'pose') {
      // a bone that is dragged is posed at once: moved, or turned and scaled with those tools
      if (!d.moved) return;
      this.drag = null;
      this.mouse.x = d.startX;
      this.mouse.y = d.startY;
      const tool = this.session.view.tool.value;
      this.startModal(tool === 'rotate' ? 'rotate' : tool === 'scale' ? 'resize' : 'translate');
      this.posing = !!this.modal;
      this.mouse.x = p.x;
      this.mouse.y = p.y;
      const posed = this.modal as ModalTool | null;
      posed?.update(p, { ctrl: e.ctrlKey || this.session.view.snapping.value, shift: e.shiftKey });
      return;
    }
    if (d.mode === 'orbit' && d.moved) this.orbit(dx, dy);
    else if (d.mode === 'turn' && d.moved) this.turn(dx, dy);
    else if (d.mode === 'pan') this.pan(dx, dy);
    else if (d.mode === 'zoom') this.zoomBy(Math.pow(1.01, dy));
    else if (d.mode === 'box' && d.moved && this.session.view.tool.value !== 'cursor')
      this.boxRect.value = {
        x0: Math.min(d.startX, p.x),
        y0: Math.min(d.startY, p.y),
        x1: Math.max(d.startX, p.x),
        y1: Math.max(d.startY, p.y),
      };
  };

  /** The running transform was begun by dragging a bone and ends when the button or finger goes up. */
  private posing = false;

  private onPointerUp = (e: PointerEvent) => {
    if (this.posing) {
      this.posing = false;
      this.pointers.delete(e.pointerId);
      this.finishModal(e.type !== 'pointercancel');
      return;
    }
    if (this.guiding !== null) {
      if (e.pointerId !== this.guiding) return;
      this.guiding = null;
      this.pointers.delete(e.pointerId);
      this.guided.peek()?.release(e.type === 'pointercancel');
      return;
    }
    if (this.drawing) {
      if (e.pointerId !== this.drawing.pointer) return;
      this.drawing = null;
      this.pointers.delete(e.pointerId);
      this.pen?.release(e.type === 'pointercancel');
      return;
    }
    if (this.stroke) {
      const stroke = this.stroke;
      this.stroke = null;
      if (e.pointerType === 'touch') this.pointers.delete(e.pointerId);
      const mesh = stroke.finish();
      if (mesh) {
        pendingStroke = { objectId: stroke.objectId, meshId: stroke.meshId, mesh };
        this.host.run('sculpt.commit_stroke', {}, 'ui');
      }
      return;
    }
    if (e.pointerType === 'touch') {
      const wasPinch = !!this.pinch;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (wasPinch) {
        this.drag = null;
        this.engine.persistPose();
        return;
      }
    }
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const p = this.local(e);
    if (d.mode === 'pose') {
      this.clickSelect(p.x, p.y, false, false, false, e.pointerType === 'touch');
      return;
    }
    if (d.mode === 'orbit' || d.mode === 'turn' || d.mode === 'pan' || d.mode === 'zoom') {
      const guided = this.guided.peek();
      const tapped = d.mode === 'orbit' && !d.moved && e.pointerType === 'touch';
      if (tapped && guided) guided.tap(p, this.guideKeys(e));
      else if (tapped && !this.session.view.finder.peek())
        this.clickSelect(p.x, p.y, false, false, false, true);
      this.engine.persistPose();
      return;
    }
    if (d.mode === 'box') {
      const rect = this.boxRect.value;
      this.boxRect.value = null;
      if (this.session.view.tool.value === 'cursor' && !d.moved) {
        this.placeCursor(p.x, p.y);
        return;
      }
      if (rect && d.moved) this.boxSelect(rect, d.shift, d.ctrl);
      else this.clickSelect(p.x, p.y, e.shiftKey, e.altKey, e.ctrlKey);
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (this.modal) {
      if (this.modal.wheel) this.modal.wheel(e.deltaY < 0);
      else if (this.session.state.proportionalEditing) {
        const st = this.session.state;
        st.proportionalSize = Math.max(0.001, st.proportionalSize * (e.deltaY > 0 ? 1.1 : 1 / 1.1));
        this.modal.update(this.mouse, { ctrl: false, shift: false });
      }
      return;
    }
    if (!e.ctrlKey && this.guided.peek()?.wheel(e.deltaY < 0)) return;
    if (e.ctrlKey && Math.abs(e.deltaY) < 50) {
      // trackpad pinch
      this.zoomBy(Math.pow(1.01, e.deltaY));
    } else if (e.shiftKey) this.pan(-e.deltaY * 0.5, 0);
    else {
      const dir = prefs.value.ui.invertZoom ? -1 : 1;
      this.zoomBy(Math.pow(1.15, Math.sign(e.deltaY) * dir * Math.min(3, Math.abs(e.deltaY) / 50 || 1)));
    }
    this.engine.persistPose();
  };

  // ------------------------------------------------------------------ navigation

  private leaveCameraView(): void {
    const v = this.session.view;
    // out of the film one goes on from its picture, to look for another
    if (v.filmPicture.peek()) this.engine.lookRound();
    if (v.cameraView.value) v.cameraView.value = false;
    v.following.value = null;
  }

  orbit(dx: number, dy: number): void {
    this.leaveCameraView();
    const p = this.engine.pose;
    const s = 0.008 * prefs.value.ui.orbitSensitivity;
    p.yaw -= dx * s;
    p.pitch = THREE.MathUtils.clamp(p.pitch + dy * s, -Math.PI / 2, Math.PI / 2);
    // Auto perspective: leaving an axis-aligned view returns to perspective
    if (p.ortho && this.autoOrtho) {
      p.ortho = false;
      this.autoOrtho = false;
    }
    this.engine.requestRender();
  }
  autoOrtho = false;

  /** Turns the view where it stands: what is seen goes along with the pointer. */
  turn(dx: number, dy: number): void {
    this.leaveCameraView();
    const p = this.engine.pose;
    const eye = posePosition(p);
    const s = (2 * Math.tan(p.fovY / 2)) / Math.max(1, this.engine.height);
    // (far up or down the same way in the picture is a longer one round)
    p.yaw += (dx * s) / Math.max(0.2, Math.cos(p.pitch));
    p.pitch = THREE.MathUtils.clamp(p.pitch - dy * s, -Math.PI / 2, Math.PI / 2);
    p.target.copy(eye).addScaledVector(poseDirection(p), -p.distance);
    this.engine.requestRender();
  }

  pan(dx: number, dy: number): void {
    this.leaveCameraView();
    const p = this.engine.pose;
    const { right, up } = poseBasis(p);
    const scale = (2 * p.distance * Math.tan(p.fovY / 2)) / Math.max(1, this.engine.height);
    p.target.addScaledVector(right, -dx * scale).addScaledVector(up, dy * scale);
    this.engine.requestRender();
  }

  zoomBy(factor: number): void {
    this.leaveCameraView();
    const p = this.engine.pose;
    p.distance = THREE.MathUtils.clamp(p.distance * factor, 0.01, 100000);
    this.engine.requestRender();
  }

  // ------------------------------------------------------------------ selection

  private placeCursor(x: number, y: number): void {
    const rc = this.engine.rayAt(x, y);
    const hits = rc
      .intersectObjects(this.engine.objects.pickables(), false)
      .filter((h) => !h.object.userData.pickProxy);
    let pt: THREE.Vector3 | null = hits[0]?.point ?? null;
    if (!pt) pt = this.engine.viewPlanePoint(x, y, new THREE.Vector3(...this.session.state.cursorLocation));
    if (pt) this.host.run('view3d.cursor_set', { location: [pt.x, pt.y, pt.z] }, 'ui');
  }

  clickSelect(x: number, y: number, extend: boolean, alt = false, ctrl = false, touch = false): void {
    const st = this.session.state;
    if (this.choice) return this.choice.click({ x, y }, extend, touch);
    if (st.mode === 'EDIT') return this.clickSelectEdit(x, y, extend, alt, ctrl);
    if (st.mode !== 'OBJECT') return;
    const id = pickObject(this.engine, x, y);
    telemetry.count('editor.select.click', 1, { mode: 'OBJECT', hit: !!id });
    if (!id) {
      if (!extend) {
        st.selectedIds = [];
      }
      return;
    }
    if (extend) {
      const sel = st.selectedIds;
      if (sel.includes(id) && st.activeId === id) st.selectedIds = sel.filter((s) => s !== id);
      else {
        st.selectedIds = sel.includes(id) ? sel : [...sel, id];
        st.activeId = id;
      }
    } else {
      st.selectedIds = [id];
      st.activeId = id;
    }
  }

  private editContext() {
    const st = this.session.state;
    const ev = this.engine.ev;
    const o = st.activeId ? ev?.byId.get(st.activeId) : null;
    const mesh = o?.baseMesh;
    if (!o || !mesh) return null;
    return { o, mesh };
  }

  private clickSelectEdit(x: number, y: number, extend: boolean, alt: boolean, ctrl: boolean): void {
    const st = this.session.state;
    const ctx = this.editContext();
    if (!ctx) return;
    const { o, mesh } = ctx;
    const xray = this.session.view.xray.value;
    const mode = st.selectMode;
    const cur = st.meshSelection;
    let next: MeshSelection | null = null;
    if (alt) {
      // edge loop / ring selection via the mesh operator when available
      const proj = projectEditVerts(this.engine, mesh, o.worldMatrix, xray);
      const k = nearestEdge(proj, this.engine.edit.edges, x, y, 20);
      if (k) {
        const [a, b] = parseEdgeKey(k);
        this.host.run('mesh.loop_select', { edge: [a, b], extend, ring: ctrl }, 'ui');
      }
      return;
    }
    if (mode === 'VERT') {
      const proj = projectEditVerts(this.engine, mesh, o.worldMatrix, xray);
      const v = nearestVertex(proj, x, y);
      if (v >= 0) {
        const verts = new Set(extend ? cur.verts : []);
        if (extend && cur.verts.has(v)) verts.delete(v);
        else verts.add(v);
        next = selectionFromVerts(mesh, verts);
      } else if (!extend) next = emptySelection();
    } else if (mode === 'EDGE') {
      const proj = projectEditVerts(this.engine, mesh, o.worldMatrix, xray);
      const k = nearestEdge(proj, this.engine.edit.edges, x, y);
      if (k) {
        const edges = new Set(extend ? cur.edges : []);
        if (extend && cur.edges.has(k)) edges.delete(k);
        else edges.add(k);
        next = selectionFromEdges(mesh, edges);
      } else if (!extend) next = emptySelection();
    } else {
      const f = pickFace(this.engine, x, y);
      if (f >= 0) {
        const faces = new Set(extend ? cur.faces : []);
        if (extend && cur.faces.has(f)) faces.delete(f);
        else faces.add(f);
        next = selectionFromFaces(mesh, faces);
      } else if (!extend) next = emptySelection();
    }
    if (next) st.meshSelection = next;
    telemetry.count('editor.select.click', 1, { mode: `EDIT_${mode}` });
  }

  boxSelect(r: { x0: number; y0: number; x1: number; y1: number }, extend: boolean, subtract: boolean): void {
    const st = this.session.state;
    telemetry.count('editor.select.box', 1, { mode: st.mode });
    if (this.choice) return this.choice.box(r, extend, subtract);
    if (st.mode === 'OBJECT') {
      const ids = objectsInRect(this.engine, r);
      if (subtract) st.selectedIds = st.selectedIds.filter((id) => !ids.includes(id));
      else {
        st.selectedIds = extend ? [...new Set([...st.selectedIds, ...ids])] : ids;
        if (ids.length && (!st.activeId || !st.selectedIds.includes(st.activeId)))
          st.activeId = ids[ids.length - 1];
      }
      return;
    }
    if (st.mode !== 'EDIT') return;
    const ctx = this.editContext();
    if (!ctx) return;
    const { o, mesh } = ctx;
    const proj = projectEditVerts(this.engine, mesh, o.worldMatrix, this.session.view.xray.value);
    const inside = new Set<number>();
    proj.forEach((p, i) => {
      if (p.visible && p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1) inside.add(i);
    });
    const cur = st.meshSelection;
    const mode = st.selectMode;
    if (mode === 'VERT') {
      const verts = new Set(extend || subtract ? cur.verts : []);
      for (const v of inside) {
        if (subtract) verts.delete(v);
        else verts.add(v);
      }
      st.meshSelection = selectionFromVerts(mesh, verts);
    } else if (mode === 'EDGE') {
      const edges = new Set(extend || subtract ? cur.edges : []);
      for (const [a, b] of this.engine.edit.edges)
        if (inside.has(a) && inside.has(b)) {
          const k = edgeKey(a, b);
          if (subtract) edges.delete(k);
          else edges.add(k);
        }
      st.meshSelection = selectionFromEdges(mesh, edges);
    } else {
      const faces = new Set(extend || subtract ? cur.faces : []);
      mesh.faces.forEach((f, i) => {
        if (!f.every((v) => inside.has(v))) return;
        if (subtract) faces.delete(i);
        else faces.add(i);
      });
      st.meshSelection = selectionFromFaces(mesh, faces);
    }
  }

  setOrthoAuto(): void {
    const p = clonePose(this.engine.pose);
    p.ortho = true;
    this.autoOrtho = true;
    this.engine.setPose(p, true);
  }

  dispose(): void {
    this.endGuided();
    for (const d of this.disposers) d();
    this.gizmo.detach();
    this.gizmo.dispose();
    this.el.removeEventListener('pointerdown', this.onPointerDown);
    this.el.removeEventListener('pointermove', this.onPointerMove);
    this.el.removeEventListener('pointerup', this.onPointerUp);
    this.el.removeEventListener('pointercancel', this.onPointerUp);
    this.el.removeEventListener('wheel', this.onWheel);
  }
}

/** Mesh produced by the last interactive brush stroke, consumed by `sculpt.commit_stroke`. */
export let pendingStroke: {
  objectId: string;
  meshId: string;
  mesh: import('@3d-editor/core').MeshData;
} | null = null;
export function takePendingStroke() {
  const s = pendingStroke;
  pendingStroke = null;
  return s;
}
