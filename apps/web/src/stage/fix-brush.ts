import * as THREE from 'three';
import { effect, untracked } from '@preact/signals';
import {
  armatureOf,
  cross3,
  dot3,
  fixName,
  movedMeshes,
  normalize3,
  partName,
  PosedSurface,
  SceneEvaluator,
  shotScene,
  shotShowing,
  SurfaceBrush as Brush,
  type ObjectData,
  type SurfaceStroke,
  type Vec3,
} from '@3d-editor/core';
import { toast } from '../app/store';
import { backgroundRun } from '../editor/background/run';
import { viewport } from '../editor/editor';
import { sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { runPins } from '../ui/time/pins';
import type { ViewportEngine } from '../viewport/engine';
import { pickSurface } from '../viewport/picking';
import { SurfaceBrush, type BrushHit, type BrushSize } from './hands/surface-brush';
import type { PenKeys, PenPoint } from './hooks';
import { intoFix } from './on-top';
import { poseStateOf, type SurfaceTool } from './pose-state';

/*
 * A brush on the surface of a figure as it stands at this frame (docs/film-interface.md, "Surfaces by hand"): pushes
 * out, takes along, evens out. What a stroke does while it is drawn is reckoned by what the operator uses, and it is
 * stored as one call of it when the brush is lifted.
 */

/** Clothes, those worn over others first. */
const OVER = [
  /coat|cape|jacket/i,
  /dress|skirt|apron|dungarees/i,
  /hoodie|sweater/i,
  /shirt|sleeve|tank/i,
  /trousers|shorts/i,
];
const outermost = (o: ObjectData): number => {
  const i = OVER.findIndex((r) => r.test(partName(o)));
  return i < 0 ? OVER.length : i;
};

/** The meshes of a figure that are seen at a frame, the garment that is worn over the others first. */
export function partsSeen(s: ProjectSession, arm: string, frame: number): ObjectData[] {
  const view = shotScene(s.doc, shotShowing(s.doc, frame)?.id);
  return movedMeshes(s.doc, arm)
    .filter((o) => {
      const { hide_render, hide_viewport } = view?.hidden(o) ?? o;
      return !hide_render && !hide_viewport;
    })
    .sort((a, b) => outermost(a) - outermost(b));
}

/** The part that is worked on: the chosen one while it is seen, else the outermost. */
export function partAtHand(s: ProjectSession, arm: string, frame: number): ObjectData | null {
  const seen = partsSeen(s, arm, frame);
  return seen.find((o) => o.id === poseStateOf(s).part.value) ?? seen[0] ?? null;
}

/** What the strongest push of one stroke does, of the brush's radius, and at most (m). */
const PUSH = 0.4;
const MOST_PUSH = 1;
/** What is pressed on is something else when that lies so far before the surface (m): a thing or somebody else, or the
 *  figure's own, of which a knee may stick out of the coat. */
const BEFORE = 0.02;
const OUT = 0.12;
/** Places of a stroke lie this far apart, of the brush's radius; of more than so many every second one goes. */
const APART = 0.2;
const MOST = 400;
/** The surface is made ready for the next stroke this long after the last change. */
const PAUSE_MS = 160;
const NEXT: Record<string, SurfaceTool> = { P: 'PUSH', G: 'GRAB', O: 'SMOOTH' };

interface Ready {
  key: string;
  part: ObjectData;
  posed: PosedSurface;
  brush: Brush;
}

interface Stroke {
  ready: Ready;
  arm: ObjectData;
  frame: number;
  tool: SurfaceTool;
  inwards: boolean;
  radius: number;
  from: readonly number[];
  at: Vec3[];
  move: Vec3 | null;
}

export class FixBrush extends SurfaceBrush {
  private readonly evaluator: SceneEvaluator;
  private readonly stop: () => void;
  private ready: Ready | null = null;
  private stroke: Stroke | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(engine: ViewportEngine, session: ProjectSession, host: HTMLElement) {
    super(engine, session, host);
    this.evaluator = new SceneEvaluator(session.doc);
    engine.showBones(false);
    const state = poseStateOf(session);
    this.stop = effect(() => {
      void sceneRevisionOf(session).value;
      void session.state.$frame.value;
      void state.part.value;
      void state.brushSize.value;
      void state.brushStrength.value;
      untracked(() => {
        this.schedule();
        this.prepareLater();
      });
    });
  }

  override dispose(): void {
    super.dispose();
    this.engine.showBones(true);
    clearTimeout(this.timer);
    this.stop();
  }

  protected brush(): BrushSize {
    const { brushSize, brushStrength } = poseStateOf(this.session);
    return { size: brushSize.peek(), strength: brushStrength.peek(), hardness: 0 };
  }

  protected override idle(): boolean {
    return this.session.view.playing.peek();
  }

  /** Whether what is seen there is something else, that stands before the surface. */
  private hidden(at: BrushHit, part: string): boolean {
    const seen = pickSurface(this.engine, at.x, at.y);
    if (!seen?.solid || seen.id === part) return false;
    const { doc } = this.session;
    const o = doc.getObject(seen.id);
    const own = o !== null && armatureOf(doc, o)?.id === this.arm()?.id;
    const { origin } = this.engine.rayAt(at.x, at.y).ray;
    const before = origin.distanceTo(new THREE.Vector3(...at.point)) - origin.distanceTo(seen.point);
    return before > (own ? OUT : BEFORE);
  }

  protected override ringColour(): string {
    return '#ffb35c';
  }

  private arm(): ObjectData | null {
    const id = this.session.state.$activeId.peek();
    const o = id ? this.session.doc.getObject(id) : null;
    return o?.type === 'ARMATURE' ? o : null;
  }

  private part(): ObjectData | null {
    const arm = this.arm();
    return arm && untracked(() => partAtHand(this.session, arm.id, this.session.state.$frame.peek()));
  }

  protected target(): string | null {
    return this.stroke?.ready.part.id ?? this.part()?.id ?? null;
  }

  private prepareLater(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.stroke && !this.session.view.playing.peek()) this.take();
    }, PAUSE_MS);
  }

  /** The surface as it stands at this frame, to be worked on; a word why not where that cannot be. */
  private take(): Ready | string {
    const { session: s } = this;
    const part = this.part();
    if (!part) return 'This figure shows no mesh at this frame';
    const frame = s.state.$frame.peek();
    const key = `${part.id}|${frame}|${sceneRevisionOf(s).peek()}`;
    if (this.ready?.key === key) return this.ready;
    this.ready = null;
    try {
      const shot = shotShowing(s.doc, frame)?.id;
      const posed = new PosedSurface(s.doc, part, frame, { evaluator: this.evaluator, shot });
      return (this.ready = { key, part, posed, brush: new Brush(posed) });
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  protected begin(at: BrushHit, keys: PenKeys): boolean {
    const { session: s } = this;
    const arm = this.arm();
    const tool = poseStateOf(s).brush.peek();
    if (!arm || !tool || s.view.playing.peek()) return false;
    // (what is laid comes back in one piece, and would take the place of what is done to the figure meanwhile)
    if (backgroundRun.peek()?.operator === 'anim.fix_surface') {
      toast('A surface is being laid: the brush works again when that is done', 'warning');
      return false;
    }
    const ready = this.take();
    if (typeof ready === 'string') {
      toast(ready, 'warning');
      return false;
    }
    if (this.hidden(at, ready.part.id)) return false;
    this.stroke = {
      ready,
      arm,
      frame: s.state.$frame.peek(),
      tool: keys.shift ? 'SMOOTH' : tool,
      inwards: keys.ctrl || keys.eraser,
      radius: Math.max(0.001, Math.min(10, at.radius)),
      from: ready.posed.mesh.positions.slice(),
      at: [],
      move: null,
    };
    return true;
  }

  override move(points: readonly PenPoint[]): void {
    super.move(points);
    const { stroke } = this;
    const p = points[points.length - 1];
    // (what is held goes along with the pointer, also beside the figure)
    if (stroke?.tool !== 'GRAB' || !p || !stroke.at.length) return;
    const from = new THREE.Vector3(...stroke.at[0]);
    const to = this.engine.viewPlanePoint(p.x, p.y, from);
    if (!to) return;
    stroke.move = to.sub(from).toArray() as Vec3;
    this.show();
  }

  protected go(hits: readonly (BrushHit | null)[]): void {
    const { stroke } = this;
    if (!stroke || (stroke.tool === 'GRAB' && stroke.at.length)) return;
    const had = stroke.at.length;
    for (const h of hits) {
      if (!h) continue;
      const last = stroke.at[stroke.at.length - 1];
      const far = last ? Math.hypot(...h.point.map((v, k) => v - last[k])) : Infinity;
      if (far < stroke.radius * APART) continue;
      stroke.at.push([...h.point] as Vec3);
      if (stroke.tool === 'GRAB') break;
      if (stroke.at.length > MOST) stroke.at = stroke.at.filter((_, i) => i % 2 === 0);
    }
    if (stroke.tool !== 'GRAB' && stroke.at.length !== had) this.show();
  }

  /** What the stroke does as far as it is drawn. */
  private doing(stroke: Stroke): SurfaceStroke {
    const much = poseStateOf(this.session).brushStrength.peek();
    const { at, radius, tool, inwards } = stroke;
    if (tool === 'GRAB') return { at, radius, move: stroke.move ?? [0, 0, 0] };
    if (tool === 'SMOOTH') return { at, radius, smooth: much };
    return { at, radius, push: (inwards ? -1 : 1) * Math.min(MOST_PUSH, much * PUSH * radius) };
  }

  private show(): void {
    const { stroke, session } = this;
    const base = stroke && session.doc.getMesh(stroke.ready.part.data!);
    if (!stroke || !base) return;
    const { posed, brush, part } = stroke.ready;
    brush.apply(this.doing(stroke), stroke.from);
    const by = posed.shifts();
    this.engine.setMeshOverride(
      part.id,
      by && { ...base, positions: base.positions.map((v, i) => v + by[i]) },
    );
  }

  protected end(cancel: boolean): void {
    const { stroke } = this;
    this.stroke = null;
    if (!stroke) return;
    const { part } = stroke.ready;
    // (what was drawn lies on the surface at hand: the next stroke takes it up anew)
    this.ready = null;
    const does = stroke.tool !== 'GRAB' || Math.hypot(...(stroke.move ?? [0, 0, 0])) > 1e-6;
    if (!cancel && stroke.at.length && does) this.store(stroke);
    this.engine.setMeshOverride(part.id, null);
    this.prepareLater();
  }

  private store(stroke: Stroke): void {
    const { arm, frame } = stroke;
    const { part } = stroke.ready;
    const { at, radius, move, push, smooth } = this.doing(stroke);
    const world = this.engine.ev?.byId.get(arm.id)?.worldMatrix;
    runPins('anim.fix_surface', {
      object: arm.id,
      part: part.id,
      ...intoFix(this.session, arm, frame, () => fixName(arm, [partName(part)])),
      at,
      radius,
      ...(move ? { move: world ? inSpaceOf(world, move) : move } : {}),
      ...(push ? { push } : {}),
      ...(smooth ? { smooth } : {}),
    });
  }

  // ---------------------------------------------------------------- keys

  /** F, Shift+F, [ and ] as with every brush; P, G, O choose one; Escape goes back to the bones. */
  key(k: string): boolean {
    const state = poseStateOf(this.session);
    const tools = viewport.interaction;
    if (k === 'F' || k === 'Shift+F') {
      const size = k === 'F';
      const x = size ? state.brushSize : state.brushStrength;
      tools?.startTool(
        this.change(
          size
            ? { label: 'Size', value: x.peek(), min: 4, max: 300, perPixel: 0.6, percent: false }
            : { label: 'Strength', value: x.peek(), min: 0.01, max: 1, perPixel: 0.004, percent: true },
          (v) => (x.value = v),
        ),
      );
    } else if (k === '[' || k === ']')
      state.brushSize.value = Math.min(
        300,
        Math.max(4, state.brushSize.peek() * (k === ']' ? 1.15 : 1 / 1.15)),
      );
    else if (k === 'Escape') state.brush.value = null;
    else if (NEXT[k]) state.brush.value = NEXT[k];
    else return false;
    return true;
  }
}

/** A way in the world in metres along the axes of a figure, which may stand askew to each other. */
export function inSpaceOf(m: ArrayLike<number>, way: Readonly<Vec3>): Vec3 {
  const [x, y, z] = [0, 1, 2].map((i) => normalize3([m[4 * i], m[4 * i + 1], m[4 * i + 2]]));
  const size = dot3(x, cross3(y, z));
  if (Math.abs(size) < 1e-3) return [dot3(x, way), dot3(y, way), dot3(z, way)];
  return [cross3(y, z), cross3(z, x), cross3(x, y)].map((c) => dot3(c, way) / size) as Vec3;
}
