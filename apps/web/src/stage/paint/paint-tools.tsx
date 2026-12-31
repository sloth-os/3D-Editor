import { effect, untracked } from '@preact/signals';
import {
  LivePainting,
  MAX_STROKE_POINTS,
  MeshPaint,
  RestFinder,
  begunPaint,
  hexLinear,
  liftBrush,
  linearHex,
  packStrokePoints,
  relayPaint,
  rememberDrawn,
  surfaceColourAt,
  unpackStrokePoints,
  type FlatBlend,
  type StrokePoint,
  type Vec3,
} from '@3d-editor/core';
import { toast, workspace } from '../../app/store';
import { viewport } from '../../editor/editor';
import type { MenuItem } from '../../editor/menus';
import { lastOperator } from '../../editor/runner';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import type { ViewportEngine } from '../../viewport/engine';
import { showStroke } from '../../viewport/mesh-paint';
import { run, runResult } from '../act';
import { showSide } from '../../ui/panels';
import { SurfaceBrush, type BrushHit, type BrushSize } from '../hands/surface-brush';
import type { MapPen, MapPoint, ModeTools, PenKeys } from '../hooks';
import { PaintBar } from './PaintBar';
import { axesOf, paintStateOf, paintedMesh, paintingOf, takeColour, type PaintState } from './paint-state';
import { readyToPaint } from './ready';

/*
 * Texture Paint: a brush on the surface as it is shown, in any pose. What is under it is drawn in the
 * viewport's own copy of the painting, only the texels it changes; when it is lifted the stroke is stored
 * by one operator call, texel for texel what was seen.
 */

/** Points kept for a stroke before a new one is begun (the lifting of the brush takes some more). */
const FULL = MAX_STROKE_POINTS - 24;

export function createTools(engine: ViewportEngine, session: ProjectSession, host: HTMLElement): ModeTools {
  const brush = new PaintBrush(engine, session, host);
  showSide(workspace.peek(), 'paint');
  return {
    pen: brush,
    map: brush.map,
    Bar: () => <PaintBar s={session} />,
    menu: () => brush.menu(),
    key: (k) => brush.key(k),
    sphere: () => null,
    dispose: () => brush.dispose(),
  };
}

class PaintBrush extends SurfaceBrush {
  private readonly state: PaintState;
  private readonly disposers: (() => void)[] = [];
  private live: LivePainting | null = null;
  private finder: { of: RestFinder; mesh: unknown; live: LivePainting } | null = null;
  /** The painting shown of a mesh that has none stored yet. */
  private shownOnly: { mesh: unknown; paint: MeshPaint } | null = null;
  private waiting: { mesh: unknown; stop: AbortController } | null = null;
  private last3d: StrokePoint | null = null;
  private lifted = false;
  private count = 0;
  private measure = 1;
  private erasing = false;
  private softening = false;
  private shading: ProjectSession['view']['shading']['value'] | null = null;

  constructor(engine: ViewportEngine, session: ProjectSession, host: HTMLElement) {
    super(engine, session, host);
    this.state = paintStateOf(session);
    lastOperator.value = null;
    const { shading } = session.view;
    // a painting is colour under light: the shading without it shows none
    if (shading.peek() === 'SOLID' || shading.peek() === 'WIREFRAME') {
      this.shading = shading.peek();
      shading.value = 'MATERIAL';
    }
    this.disposers.push(
      effect(() => {
        void session.state.$activeId.value;
        void sceneRevisionOf(session).value;
        untracked(() => this.prepare());
      }),
      effect(() => {
        void this.state.size.value;
        void this.state.hardness.value;
        void this.state.strength.value;
        void this.state.colour.value;
        void this.state.tool.value;
        this.schedule();
      }),
    );
  }

  override dispose(): void {
    super.dispose();
    for (const d of this.disposers) d();
    this.waiting?.stop.abort();
    this.engine.setPreview(null);
    this.state.under.value = null;
    const { shading } = this.session.view;
    if (this.shading && shading.peek() === 'MATERIAL') shading.value = this.shading;
  }

  /** Has the painting of the active mesh ready before the brush is set down. */
  private prepare(): void {
    if (this.pressed) return;
    const { session: s, engine } = this;
    const { ready } = this.state;
    const t = paintedMesh(s);
    if (this.waiting && this.waiting.mesh !== t?.mesh) {
      this.waiting.stop.abort();
      this.waiting = null;
    }
    if (!t) {
      this.live = this.shownOnly = this.state.under.value = null;
      engine.setPreview(null);
      ready.value = 'NOTHING';
      return;
    }
    const stored = s.doc.getMeshPaint(t.id);
    let paint = stored;
    if (!stored || stored.hasGaps()) {
      const { scale, size } = paintingOf(s.doc, t.object, t.mesh);
      if (this.shownOnly?.mesh !== t.mesh) {
        const record = stored ? relayPaint(stored, t.mesh) : begunPaint(t.mesh, scale, size);
        if (!record) return this.wait(t.mesh, scale, size);
        this.shownOnly = { mesh: t.mesh, paint: new MeshPaint(t.mesh, record, [], `${t.id}:shown`) };
        engine.setPreview({ paints: new Map([[t.id, this.shownOnly.paint]]) });
      }
      paint = this.shownOnly!.paint;
    } else if (this.shownOnly) {
      this.shownOnly = null;
      engine.setPreview(null);
    }
    if (!this.live?.follow(paint!)) this.live = new LivePainting(paint!);
    this.state.under.value = paint;
    ready.value = 'READY';
  }

  private wait(mesh: MeshPaintMesh, scale: [number, number, number], size: number): void {
    const { ready } = this.state;
    this.live = this.state.under.value = null;
    ready.value = 'WAIT';
    if (this.waiting) return;
    const stop = new AbortController();
    this.waiting = { mesh, stop };
    void readyToPaint(mesh, scale, size, stop.signal).then((ok) => {
      if (stop.signal.aborted) return;
      this.waiting = null;
      if (ok) this.prepare();
      else ready.value = 'FAILED';
    });
  }

  protected brush(): BrushSize {
    const { size, strength, hardness } = this.state;
    return { size: size.peek(), strength: strength.peek(), hardness: hardness.peek() };
  }

  protected target(): string | null {
    return paintedMesh(this.session)?.object.id ?? null;
  }

  protected override ringColour(): string {
    const { tool, colour } = this.state;
    return tool.peek() === 'DRAW' || tool.peek() === 'FILL' ? colour.peek() : '#ffffff';
  }

  override press(p: Parameters<SurfaceBrush['press']>[0], keys: PenKeys): boolean {
    // what lies in front is painted: another object under the pen becomes the active one first
    const front = this.frontAt(p.x, p.y);
    const { state } = this.session;
    if (front && front !== state.activeId) {
      state.selectedIds = [front];
      state.activeId = front;
      const o = this.session.doc.getObject(front);
      toast(`Painting '${o?.name}'`);
      this.engine.sync();
      if (!this.live) return true;
    }
    return super.press(p, keys);
  }

  private frontAt(x: number, y: number): string | null {
    const { engine } = this;
    for (const hit of engine.rayAt(x, y).intersectObjects(engine.objects.pickables(), false)) {
      if (hit.object.userData.pickProxy) continue;
      let at: typeof hit.object | null = hit.object;
      while (at && !at.userData.objectId) at = at.parent;
      const id = at?.userData.objectId as string | undefined;
      return id && this.session.doc.getObject(id)?.type === 'MESH' ? id : null;
    }
    return null;
  }

  protected begin(at: BrushHit, keys: PenKeys): boolean {
    const { state } = this;
    const tool = state.tool.peek();
    if (tool === 'PICK') {
      this.pick(at);
      return false;
    }
    if (tool === 'FILL') {
      this.fill(at.face, at.point);
      return true;
    }
    if (!this.live) {
      toast('The surface is being unwrapped for its first painting: one moment');
      return true;
    }
    this.erasing = tool === 'ERASE' || keys.ctrl || keys.eraser;
    this.softening = !this.erasing && keys.shift;
    this.startStroke(at.radius * this.scaleNow());
    return true;
  }

  /** Metres of the painting for one of the world: it is measured at the size the object had. */
  private scaleNow(): number {
    const [a, b] = [this.live!.atlas.scale, axesOf(this.shown()!.worldMatrix)];
    return (this.measure = Math.cbrt(Math.abs((a[0] * a[1] * a[2]) / (b[0] * b[1] * b[2]))));
  }

  /** `radius` in the painting's measure. */
  private startStroke(radius: number): void {
    const { state } = this;
    const live = this.live!;
    const tool = state.tool.peek();
    const grain = state.grain.peek();
    const blend = this.erasing
      ? 'ERASE'
      : this.softening || tool === 'SOFTEN'
        ? 'SOFTEN'
        : tool === 'SMEAR'
          ? 'SMEAR'
          : state.blend.peek();
    live.begin({
      blend,
      color: hexLinear(state.colour.peek()),
      hardness: state.hardness.peek(),
      ...(grain && blend !== 'SOFTEN' && blend !== 'SMEAR'
        ? { grain, cell: Math.max(radius * 0.12, live.atlas.texel) }
        : {}),
      ...(state.mirror.peek() ? { mirror: true } : {}),
    });
    this.last3d = null;
    this.lifted = false;
    this.count = 0;
  }

  /** Places on the shown mesh found on the surface at rest. */
  private rest(): RestFinder | null {
    const live = this.live;
    const o = this.shown();
    const t = paintedMesh(this.session);
    if (!live || !o || !t) return null;
    const mesh = this.surface()!.mesh;
    if (this.finder?.mesh !== mesh || this.finder.live !== live)
      this.finder = { of: new RestFinder(live.atlas, t.mesh, mesh, mesh.paint?.uvs ?? null), mesh, live };
    return this.finder.of;
  }

  protected go(at: readonly (BrushHit | null)[]): void {
    if (!this.live?.running) return;
    const finder = this.rest();
    const o = this.shown();
    if (!finder || !o) return;
    const back = new DOMMatrix(o.worldMatrix as number[]).inverse();
    this.along(
      at.map((h) => {
        const q = h && back.transformPoint(new DOMPoint(...h.point));
        const f = q && finder.find(h.face, [q.x, q.y, q.z]);
        return f && { ...f, radius: h!.radius * this.measure, pressure: h!.pressure };
      }),
    );
  }

  /** The same brush on the map: what is drawn there lies on the surface, and the other way round. */
  readonly map: MapPen = {
    press: (p, keys) => {
      const tool = this.state.tool.peek();
      if (!this.live || tool === 'PICK' || tool === 'FILL') return false;
      this.erasing = tool === 'ERASE' || keys.ctrl || keys.eraser;
      this.softening = !this.erasing && keys.shift;
      this.pressed = true;
      this.startStroke(this.onMap(p)?.radius ?? this.live.atlas.texel);
      this.along([this.onMap(p)]);
      return true;
    },
    move: (points) => this.along(points.map((p) => this.onMap(p))),
    release: (cancel) => {
      this.pressed = false;
      this.end(cancel);
    },
  };

  private onMap(p: MapPoint) {
    const { live } = this;
    const f = live && p.u >= 0 && p.u <= 1 && p.v >= 0 && p.v <= 1 ? this.rest()?.onMap(p.u, p.v) : null;
    return f && { ...f, radius: p.radius * live!.atlas.size * live!.atlas.texel, pressure: p.pressure };
  }

  /** Places on the surface at rest, with radii in the painting's measure; null where the brush is off it. */
  private along(
    at: readonly ({ at: Vec3; normal: Vec3; radius: number; pressure: number } | null | undefined)[],
  ): void {
    const { live, state } = this;
    if (!live?.running) return;
    const points: StrokePoint[] = [];
    const strength = state.strength.peek();
    for (const f of at) {
      if (!f) {
        this.lifted = this.last3d !== null;
        continue;
      }
      const size = state.pressSize.peek() ? 0.2 + 0.8 * f.pressure : 1;
      // (as it is stored: single precision)
      const [p] = unpackStrokePoints(
        packStrokePoints([
          {
            at: f.at,
            normal: f.normal,
            radius: Math.max(f.radius * size, live.atlas.texel * 0.6),
            strength: state.pressStrength.peek() ? strength * f.pressure : strength,
          },
        ]),
      );
      const before = this.last3d;
      if (before) {
        // a step much longer than the brush's own way over the surface: it went past an edge to what lies behind
        const far = Math.hypot(...p.at.map((x, d) => x - before.at[d]));
        if (this.lifted || far > Math.max(p.radius, before.radius) * 2.5)
          points.push(...liftBrush(before, p));
        else points.push(p);
      } else points.push(p);
      this.last3d = p;
      this.lifted = false;
    }
    if (!points.length) return;
    this.count += points.length;
    showStroke(live.paint, live.pixels, live.atlas, live.add(points));
    this.engine.requestRender();
    if (this.count >= FULL) {
      const { radius } = this.last3d!;
      this.store();
      if (this.live) this.startStroke(radius);
    }
  }

  protected end(cancel: boolean): void {
    const { live } = this;
    if (live?.running) {
      if (cancel) showStroke(live.paint, live.pixels, live.atlas, live.cancel());
      else this.store();
    }
    this.engine.requestRender();
    this.prepare();
  }

  /** The stroke as one operator call. */
  private store(): void {
    const live = this.live!;
    const drawn = live.end();
    const t = paintedMesh(this.session);
    if (!drawn || !t) return;
    const { stroke } = drawn;
    if (live.paint !== this.shownOnly?.paint) rememberDrawn(live.paint, drawn);
    const ok = run('texture.paint_stroke', {
      object: t.object.id,
      points: unpackStrokePoints(stroke.points).map((p) => ({
        rest: p.at,
        normal: p.normal,
        radius: p.radius,
        strength: p.strength,
      })),
      color: this.state.colour.peek(),
      blend: stroke.blend,
      hardness: stroke.hardness,
      ...(stroke.grain ? { grain: stroke.grain, cell: stroke.cell } : {}),
      mirror: !!stroke.mirror,
      size: live.atlas.size,
    });
    // what could not be stored is not shown either
    if (!ok) this.live = null;
    const was = this.pressed;
    this.pressed = false;
    this.prepare();
    this.pressed = was;
  }

  private fill(face: number, point: readonly number[]): void {
    const t = paintedMesh(this.session);
    const { state } = this;
    const reach = state.fill.peek();
    if (!t) return;
    let faces: number[] | undefined;
    if (reach !== 'ALL') {
      const o = this.shown()!;
      const q = new DOMMatrix(o.worldMatrix as number[]).inverse().transformPoint(new DOMPoint(...point));
      const own =
        this.rest()?.faceAt(face, [q.x, q.y, q.z]) ??
        (o.mesh!.faces.length === t.mesh.faces.length ? face : null);
      if (own === null) return toast('There is no place for paint here', 'warning');
      if (reach === 'MATERIAL') {
        const slots = t.mesh.faceMaterials;
        faces = t.mesh.faces.flatMap((_, i) => (slots[i] === slots[own] ? [i] : []));
      } else faces = pieceOf(t.mesh.faces, own);
    }
    run('texture.paint_fill', {
      object: t.object.id,
      color: state.colour.peek(),
      amount: state.strength.peek(),
      blend: state.blend.peek() satisfies FlatBlend,
      ...(faces ? { where: { faces } } : {}),
    });
  }

  private pick(at: BrushHit): void {
    const ev = this.engine.ev;
    const id = this.target();
    const c = ev && id && surfaceColourAt(this.session, ev, id, at.point, at.normal);
    if (!c) return;
    takeColour(this.state, linearHex(c));
    if (this.state.tool.peek() === 'PICK') this.state.tool.value = 'DRAW';
  }

  key(k: string): boolean {
    const { state } = this;
    const tools = viewport.interaction;
    switch (k) {
      case 'F':
        tools?.startTool(
          this.change(
            { label: 'Size', value: state.size.peek(), min: 2, max: 400, perPixel: 0.6, percent: false },
            (v) => (state.size.value = v),
          ),
        );
        return true;
      case 'Shift+F':
        tools?.startTool(
          this.change(
            {
              label: 'Strength',
              value: state.strength.peek(),
              min: 0.01,
              max: 1,
              perPixel: 0.004,
              percent: true,
            },
            (v) => (state.strength.value = v),
          ),
        );
        return true;
      case 'S': {
        const m = viewport.interaction?.mouse;
        // (what lies under the pointer, whichever object it is)
        const front = m && this.frontAt(m.x, m.y);
        const hit = m && front === this.target() ? this.hit(m) : null;
        if (hit) this.pick(hit);
        else state.tool.value = 'PICK';
        return true;
      }
      case 'X':
        takeColour(state, state.other.peek());
        return true;
      case '[':
      case ']':
        state.size.value = Math.min(400, Math.max(2, state.size.peek() * (k === ']' ? 1.15 : 1 / 1.15)));
        return true;
      case 'B':
        state.tool.value = 'DRAW';
        return true;
      case 'E':
        state.tool.value = 'ERASE';
        return true;
      case 'K':
        state.tool.value = 'FILL';
        return true;
      case 'M':
        state.mirror.value = !state.mirror.peek();
        return true;
      case 'Delete':
      case 'Shift+D':
      case 'Alt+D':
      case 'Shift+A':
      case 'Ctrl+J':
      case 'Ctrl+A':
        toast('That works on objects: leave Texture Paint first (Tab)');
        return true;
    }
    return false;
  }

  menu(): MenuItem[] {
    const { state } = this;
    const t = paintedMesh(this.session);
    const use = (label: string, tool: PaintState['tool']['value'], shortcut?: string): MenuItem => ({
      label,
      ...(shortcut ? { shortcut } : {}),
      checked: () => state.tool.peek() === tool,
      action: () => (state.tool.value = tool),
    });
    const turn = (label: string, x: PaintState['mirror'], shortcut?: string): MenuItem => ({
      label,
      ...(shortcut ? { shortcut } : {}),
      checked: () => x.peek(),
      action: () => (x.value = !x.peek()),
    });
    const painted = () => !!t && !!this.session.doc.getMeshPaint(t.id);
    return [
      use('Draw', 'DRAW', 'B'),
      use('Soften', 'SOFTEN'),
      use('Smear', 'SMEAR'),
      use('Erase', 'ERASE', 'E'),
      use('Fill', 'FILL', 'K'),
      use('Pick Colour', 'PICK', 'S'),
      { label: 'Previous Colour', shortcut: 'X', action: () => takeColour(state, state.other.peek()) },
      { sep: true },
      { label: 'Size', shortcut: 'F', action: () => this.key('F') },
      { label: 'Strength', shortcut: 'Shift+F', action: () => this.key('Shift+F') },
      turn('Mirror X', state.mirror, 'M'),
      turn('Pressure Changes Size', state.pressSize),
      turn('Pressure Changes Strength', state.pressStrength),
      { sep: true },
      {
        label: 'Fill All',
        enabled: () => !!t,
        action: () => runResult('texture.paint_fill', { object: t!.object.id, color: state.colour.peek() }),
      },
      {
        label: 'Clear Paint',
        enabled: painted,
        action: () => runResult('texture.paint_clear', { object: t!.object.id }),
      },
    ];
  }
}

type MeshPaintMesh = NonNullable<ReturnType<typeof paintedMesh>>['mesh'];

/** The faces that hang together with one by their corners. */
export function pieceOf(faces: readonly (readonly number[])[], from: number): number[] {
  const at = new Map<number, number[]>();
  faces.forEach((f, i) => {
    for (const v of f) {
      const l = at.get(v);
      if (l) l.push(i);
      else at.set(v, [i]);
    }
  });
  const seen = new Uint8Array(faces.length);
  seen[from] = 1;
  const out = [from];
  for (let i = 0; i < out.length; i++)
    for (const v of faces[out[i]])
      for (const f of at.get(v)!)
        if (!seen[f]) {
          seen[f] = 1;
          out.push(f);
        }
  return out.sort((a, b) => a - b);
}
