import {
  STREW_MOST,
  STROKE_MOST,
  StrewStroke,
  countCopies,
  listSets,
  type SetRecord,
  type StrewPlace,
  type Vec3,
} from '@3d-editor/core';
import { toast } from '../../app/store';
import type { ProjectSession } from '../../project/session';
import type { ViewportEngine } from '../../viewport/engine';
import { ShownSurfaces } from '../../viewport/surfaces';
import { run } from '../act';
import { SurfaceBrush, type BrushHit, type BrushSize } from '../hands/surface-brush';
import type { ModeTools, PenKeys, PenPoint, ScreenPoint } from '../hooks';
import { StrewBar } from './StrewBar';
import { canStrew, strewStateOf } from './strew-state';

/*
 * The brush that strews things over a set, in Object Mode (docs/film-interface.md, "Strewing by hand"). While it is
 * down it shows where each thing will lie; set.strew puts them there when it is lifted, one step of the undo.
 */

export function createTools(engine: ViewportEngine, session: ProjectSession, host: HTMLElement): ModeTools {
  const brush = new StrewBrush(engine, session, host);
  const done = () => (session.view.strewing.value = false);
  return {
    pen: brush,
    Bar: () => <StrewBar s={session} />,
    menu: () => [],
    key: (k) => {
      const state = strewStateOf(session);
      if (k === 'Escape') done();
      else if (k === 'E') state.erase.value = !state.erase.peek();
      else if (k === '[' || k === ']')
        state.width.value = Math.min(20, Math.max(0.05, state.width.peek() * (k === ']' ? 1.25 : 0.8)));
      else return false;
      return true;
    },
    sphere: () => null,
    dispose: () => brush.dispose(),
  };
}

interface Stroke {
  set: SetRecord;
  erase: boolean;
  spread: StrewStroke | null;
  /** What comes to lie there; while it takes away, the way it goes. */
  places: StrewPlace[];
  seed: number;
  full: boolean;
}

class StrewBrush extends SurfaceBrush {
  private readonly surfaces: ShownSurfaces;
  private stroke: Stroke | null = null;
  private pixels = 30;

  constructor(engine: ViewportEngine, session: ProjectSession, host: HTMLElement) {
    super(engine, session, host);
    this.surfaces = new ShownSurfaces(engine);
  }

  protected brush(): BrushSize {
    return { size: this.pixels, strength: 0.5, hardness: 0 };
  }

  protected target(): string | null {
    return null;
  }

  protected override ringColour(): string {
    const erase = this.stroke ? this.stroke.erase : strewStateOf(this.session).erase.peek();
    return erase ? '#ff8a7a' : '#ffffff';
  }

  protected override hit(p: ScreenPoint & { pressure?: number }): BrushHit | null {
    const { ray } = this.engine.rayAt(p.x, p.y);
    const h = this.surfaces.cast(ray.origin.toArray(), ray.direction.toArray());
    if (!h) return null;
    const radius = strewStateOf(this.session).width.peek() / 2;
    const at = this.engine.project(h.point);
    // as large as it is over there, for the steps of the way
    const d = ray.origin.distanceTo({ x: h.point[0], y: h.point[1], z: h.point[2] } as typeof ray.origin);
    const side = this.engine.rayAt(p.x + 10, p.y).ray;
    const per = side.direction.distanceTo(ray.direction) * d + side.origin.distanceTo(ray.origin);
    this.pixels = Math.max(3, (radius * 10) / Math.max(1e-6, per));
    return { ...h, distance: d, x: at.x, y: at.y, radius, pressure: p.pressure ?? 1 };
  }

  override press(p: PenPoint, keys: PenKeys): boolean {
    this.owner = null;
    return super.press(p, keys);
  }

  /** The set of what the brush was set down on. */
  private owner: SetRecord | null = null;

  protected begin(at: BrushHit, keys: PenKeys): boolean {
    const { doc } = this.session;
    const state = strewStateOf(this.session);
    const sets = listSets(doc);
    const { id } = at as BrushHit & { id: string };
    for (let o = doc.getObject(id), n = 0; o && n < 50; o = o.parent ? doc.getObject(o.parent) : null, n++)
      this.owner ??= sets.find((x) => x.root === o!.id) ?? null;
    const set = this.owner ?? sets.find((x) => x.root === state.set.peek()) ?? sets[0];
    if (!set) {
      toast('What is strewn belongs to a set: build one first', 'warning');
      return false;
    }
    const erase = keys.ctrl || keys.eraser || state.erase.peek();
    if (!erase && !canStrew(state)) {
      toast('Choose what to strew first', 'warning');
      return false;
    }
    const layers = set.info.extras?.dress ?? [];
    // another arrangement with every stroke, and the same again after an undo
    const seed = 1 + Math.round(layers.reduce((n, l) => n + countCopies(l), 0));
    const density = state.usual.peek().density * state.density.peek();
    this.stroke = {
      set,
      erase,
      places: [],
      seed,
      full: false,
      spread: erase
        ? null
        : new StrewStroke(density, seed, (from, direction, far) => {
            const h = this.surfaces.cast(from, direction, far);
            return h && { at: h.point, normal: h.normal };
          }),
    };
    return true;
  }

  protected go(hits: readonly (BrushHit | null)[]): void {
    const { stroke } = this;
    if (!stroke) return;
    for (const h of hits) {
      if (!h || stroke.full) continue;
      const place = { at: h.point, normal: h.normal };
      if (stroke.spread) stroke.places.push(...stroke.spread.dab(place, h.radius));
      else stroke.places.push(place);
      if (stroke.places.length <= STROKE_MOST) continue;
      stroke.places.length = STROKE_MOST;
      stroke.full = true;
    }
  }

  protected end(cancel: boolean): void {
    const { stroke } = this;
    this.stroke = null;
    if (!stroke || cancel || !stroke.places.length) return;
    const state = strewStateOf(this.session);
    const mm = (v: readonly number[], n: number): number[] => v.map((x) => Math.round(x * n) / n);
    const common = { set: stroke.set.collection };
    if (stroke.erase) {
      const layers = (stroke.set.info.extras?.dress ?? []).filter((l) => l.where === 'BRUSH');
      // (going over bare ground is no mistake)
      if (layers.length)
        run('set.strew', {
          ...common,
          erase: true,
          points: stroke.places.map((p) => mm(p.at, 1e3)),
          radius: state.width.peek() / 2,
        });
      return;
    }
    const size = state.size.peek();
    const stand = state.stand.peek();
    const kind = state.kind.peek();
    const layer = state.layer.peek().trim() || 'strewn';
    const there = (stroke.set.info.extras?.dress ?? []).find((l) => l.name === layer);
    if (there && countCopies(there) + stroke.places.length > STREW_MOST)
      toast(`The layer "${layer}" is full: give what comes next another layer in the Sets panel`, 'warning');
    else
      run('set.strew', {
        ...common,
        layer,
        ...(kind ? { kind } : { things: state.things.peek() }),
        points: stroke.places.map((p) => [...mm(p.at, 1e3), ...mm(p.normal, 1e3)]),
        ...(size ? { size } : {}),
        ...(stand ? { stand } : {}),
        turn_deg: state.turn.peek(),
        seed: stroke.seed,
      });
    if (stroke.full)
      toast(`One stroke lays ${STROKE_MOST} things at most: lift the brush and go on`, 'warning');
  }

  /** Where each thing will lie. */
  protected override drawMore(g: CanvasRenderingContext2D): void {
    const { stroke } = this;
    this.canvas.dataset.strewn = String(stroke && !stroke.erase ? stroke.places.length : 0);
    if (!stroke || stroke.erase) return;
    for (const { at, normal } of stroke.places) {
      const q = this.engine.project(at);
      if (q.x < 0 || q.y < 0 || q.x > this.engine.width || q.y > this.engine.height) continue;
      const tip = at.map((v, k) => v + normal[k] * 0.08) as Vec3;
      const up = this.engine.project(tip);
      g.strokeStyle = 'rgba(16,16,16,0.5)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(q.x, q.y);
      g.lineTo(up.x, up.y);
      g.stroke();
      g.fillStyle = '#ffd24a';
      g.beginPath();
      g.arc(q.x, q.y, 2.4, 0, 7);
      g.fill();
    }
  }
}
