import * as THREE from 'three';
import {
  facesOfSelection,
  invert4,
  traceKnife,
  transformDirection3,
  transformPoint3,
  type KnifeTrace,
  type Vec3,
} from '@3d-editor/core';
import type { GuideHost, GuideKeys, ScreenPoint } from '../hooks';
import { nearestVertex } from '../../viewport/picking';
import { GuideBar, Switch } from './GuideBar';
import { Guided, INK, SNAPPED, byTouch, distance, dot, ring, stroke, type Edited } from './guided';

/*
 * The knife (K): points clicked on the surface become a cut. While it is drawn the same function of the
 * core that cuts tells where the line runs (`traceKnife`); `mesh.knife_cut` then stores it.
 */

/** From where a point was drawn: a place, or the direction of a view without perspective. */
type Look = { eye: Vec3 } | { direction: Vec3 };
type Hold = 'VERT' | 'EDGE' | 'MIDDLE' | 'FACE' | 'AIR';

interface Point {
  at: Vec3;
  look: Look;
  hold: Hold;
}

const REACH = { vert: 11, edge: 8, grab: 9 };
const TOUCH = { vert: 22, edge: 17, grab: 26 };
/** Two presses within this time in one place close the line. */
const DOUBLE_MS = 400;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export class Knife extends Guided {
  private points: Point[] = [];
  /** Where the next point would be. */
  private aim: Point | null = null;
  private aimCloses = false;
  private pointer: ScreenPoint | null = null;
  private keys: GuideKeys = { shift: false, ctrl: false, touch: byTouch() };
  private closed = false;
  through = false;
  /** Lines only every 45 degrees on the screen. */
  steps = false;
  /** Points go to the middle of edges, as with Ctrl. */
  middles = false;
  private trace: KnifeTrace | null = null;
  /** The point that is held: a new one, or one that is moved. */
  private held: { i: number; from: ScreenPoint; moved: boolean; before: Point | null } | null = null;
  private last: { at: number; p: ScreenPoint } | null = null;

  constructor(
    host: GuideHost,
    private readonly onlySelected: boolean,
  ) {
    super(host);
  }

  // ---- where a point goes

  private look(p: ScreenPoint): { ray: THREE.Raycaster; look: Look } {
    const ray = this.engine.rayAt(p.x, p.y);
    const { origin, direction } = ray.ray;
    const ortho = (this.engine.camera as THREE.OrthographicCamera).isOrthographicCamera;
    return { ray, look: ortho ? { direction: direction.toArray() } : { eye: origin.toArray() } };
  }

  private screen(at: Vec3): ScreenPoint {
    return this.engine.project(at);
  }

  /** The point under a place of the picture, on a corner or an edge when one is near. */
  private place(e: Edited, p: ScreenPoint, keys: GuideKeys, from: Point | null): Point {
    let way: ScreenPoint | null = null;
    const start = from && this.screen(from.at);
    if (this.steps && start) {
      const turn = Math.round(Math.atan2(p.y - start.y, p.x - start.x) / (Math.PI / 4)) * (Math.PI / 4);
      way = { x: Math.cos(turn), y: Math.sin(turn) };
      const along = (p.x - start.x) * way.x + (p.y - start.y) * way.y;
      p = { x: start.x + way.x * along, y: start.y + way.y * along };
    }
    const { ray, look } = this.look(p);
    const reach = keys.touch ? TOUCH : REACH;
    const middles = this.middles || keys.ctrl;
    const hit = ray.intersectObject(this.engine.edit.cage, false)[0];
    const f =
      hit?.faceIndex !== undefined && hit.faceIndex !== null ? this.engine.edit.triFace[hit.faceIndex] : -1;
    const world = (v: number): Vec3 =>
      transformPoint3(e.world, [
        e.mesh.positions[v * 3],
        e.mesh.positions[v * 3 + 1],
        e.mesh.positions[v * 3 + 2],
      ]);
    const free: Point = hit
      ? { at: hit.point.toArray(), look, hold: 'FACE' }
      : { at: this.inAir(e, p), look, hold: 'AIR' };
    if (keys.shift) return free;
    let sides: [number, number][];
    if (hit && f >= 0 && e.mesh.faces[f]) {
      const face = e.mesh.faces[f];
      sides = face.map((v, i) => [v, face[(i + 1) % face.length]]);
      if (!way && !middles) {
        const near = face
          .map((v) => ({ v, d: distance(this.screen(world(v)), p) }))
          .reduce((a, b) => (b.d < a.d ? b : a));
        if (near.d < reach.vert) return { at: world(near.v), look, hold: 'VERT' };
      }
    } else {
      const flat = this.flatVerts(e);
      const v = way || middles ? -1 : nearestVertex(flat, p.x, p.y, reach.vert);
      if (v >= 0) return { at: world(v), look, hold: 'VERT' };
      const pad = reach.edge * (middles ? 3 : 1);
      sides = this.edgesOf(e.mesh).filter(([a, b]) => {
        const [p0, p1] = [flat[a], flat[b]];
        return (
          (p0.visible || p1.visible) &&
          Math.min(p0.x, p1.x) < p.x + pad &&
          Math.max(p0.x, p1.x) > p.x - pad &&
          Math.min(p0.y, p1.y) < p.y + pad &&
          Math.max(p0.y, p1.y) > p.y - pad
        );
      });
    }
    let best: { far: number; point: Point } | null = null;
    for (const [a, b] of sides) {
      const [A, B] = [world(a), world(b)];
      const [p0, p1] = [this.screen(A), this.screen(B)];
      const d = { x: p1.x - p0.x, y: p1.y - p0.y };
      const l2 = d.x * d.x + d.y * d.y;
      if (l2 < 1e-6) continue;
      let s: number;
      if (way) {
        // where the line in steps of 45 degrees meets the edge
        const cross = way.x * d.y - way.y * d.x;
        if (Math.abs(cross) < 1e-6 * Math.sqrt(l2)) continue;
        s = ((p0.y - start!.y) * way.x - (p0.x - start!.x) * way.y) / -cross;
        if (s < -1e-6 || s > 1 + 1e-6) continue;
      } else s = ((p.x - p0.x) * d.x + (p.y - p0.y) * d.y) / l2;
      s = Math.max(0, Math.min(1, s));
      const q = { x: p0.x + d.x * s, y: p0.y + d.y * s };
      const far = distance(q, p);
      if (far > reach.edge * (way || middles ? 3 : 1) || (best && far >= best.far)) continue;
      const t = middles && !way ? 0.5 : this.alongEdge(A, B, q);
      const at = A.map((v, k) => v + (B[k] - v) * t) as Vec3;
      best = { far, point: { at, look, hold: middles && !way ? 'MIDDLE' : 'EDGE' } };
    }
    return best?.point ?? free;
  }

  /** The share of the way from A to B that is seen at a place of the picture. */
  private alongEdge(A: Vec3, B: Vec3, q: ScreenPoint): number {
    const { origin, direction } = this.engine.rayAt(q.x, q.y).ray;
    const u = new THREE.Vector3(...sub(B, A));
    const w = new THREE.Vector3(...A).sub(origin);
    const [b, c, d] = [u.dot(direction), u.dot(u), u.dot(w)];
    const down = c - b * b;
    if (down < 1e-12 * c) return 0;
    return Math.max(0, Math.min(1, (b * direction.dot(w) - d) / down));
  }

  /** Beside the mesh: on the plane through its middle that faces the view. */
  private inAir(e: Edited, p: ScreenPoint): Vec3 {
    const mid = new THREE.Vector3();
    const s = this.engine.edit.cage.geometry.boundingSphere;
    if (s) mid.copy(s.center);
    mid.applyMatrix4(new THREE.Matrix4().fromArray(e.world));
    return (this.engine.viewPlanePoint(p.x, p.y, mid) ?? mid).toArray();
  }

  // ---- the hand

  /** The point within reach of a place, or −1. */
  private pointAt(p: ScreenPoint, touch: boolean): number {
    let best = { i: -1, far: (touch ? TOUCH : REACH).grab };
    this.points.forEach((q, i) => {
      const far = distance(this.screen(q.at), p);
      if (far < best.far) best = { i, far };
    });
    return best.i;
  }

  override press(p: ScreenPoint, keys: GuideKeys): boolean {
    const e = this.edited();
    if (!e || (this.closed && keys.touch && this.pointAt(p, true) < 0)) return !keys.touch;
    this.keys = keys;
    this.pointer = null;
    const now = performance.now();
    const again = this.last && now - this.last.at < DOUBLE_MS && distance(this.last.p, p) < 6;
    this.last = { at: now, p };
    if (again && !this.closed && !keys.touch) {
      this.close();
      return true;
    }
    const i = this.pointAt(p, keys.touch);
    if (i >= 0) {
      this.held = { i, from: p, moved: false, before: this.points[i] };
      return true;
    }
    if (keys.touch || this.closed) return !keys.touch;
    this.points.push(this.place(e, p, keys, this.points.at(-1) ?? null));
    this.held = { i: this.points.length - 1, from: p, moved: false, before: null };
    this.schedule();
    return true;
  }

  override move(p: ScreenPoint, keys: GuideKeys): void {
    const { held } = this;
    const e = this.edited();
    if (!held || !e) return;
    if (!held.moved && distance(held.from, p) < 4) return;
    held.moved = true;
    this.keys = keys;
    const from = this.points[held.i ? held.i - 1 : 1] ?? null;
    this.points[held.i] = this.place(e, p, keys, from);
    this.schedule();
  }

  override release(cancel: boolean): void {
    const { held } = this;
    this.held = null;
    if (!held) return;
    if (cancel) {
      if (held.before) this.points[held.i] = held.before;
      else this.points.splice(held.i, 1);
    } else if (held.before && !held.moved && held.i === 0 && this.points.length > 2) this.close();
    this.schedule();
  }

  override tap(p: ScreenPoint, keys: GuideKeys): void {
    const e = this.edited();
    if (!e || this.closed) return;
    this.keys = keys;
    this.points.push(this.place(e, p, keys, this.points.at(-1) ?? null));
    this.schedule();
  }

  override hover(p: ScreenPoint | null, keys: GuideKeys): void {
    this.pointer = p;
    this.keys = keys;
    this.schedule();
  }

  private close(): void {
    if (this.points.length < 3) return;
    this.closed = true;
    this.schedule();
  }

  back(): void {
    if (this.closed) this.closed = false;
    else this.points.pop();
    this.held = null;
    this.schedule();
  }

  toggle(what: 'through' | 'steps' | 'middles'): void {
    this[what] = !this[what];
    this.schedule();
  }

  key(e: KeyboardEvent): boolean {
    const k = e.key.toUpperCase();
    if ((e.ctrlKey || e.metaKey) && k !== 'Z') return false;
    if (k === 'ESCAPE') this.cancel();
    else if (k === 'ENTER' || k === ' ') this.cut();
    else if (k === 'BACKSPACE' || ((e.ctrlKey || e.metaKey) && k === 'Z')) this.back();
    else if (k === 'C') this.toggle('steps');
    else if (k === 'Z' && !e.altKey) this.toggle('through');
    else return false;
    return true;
  }

  // ---- what is cut

  /** The points, with the one under the hand while the line is drawn. */
  private line(): Point[] {
    if (!this.aim || this.closed || this.held) return this.points;
    return this.aimCloses ? [...this.points, this.points[0]] : [...this.points, this.aim];
  }

  /** From where the line is seen, as the operator takes it. */
  private looks(points: readonly Point[]): { eye: Vec3 } | { direction: Vec3 } | { eyes: Vec3[] } {
    const first = points[0].look;
    const place = (l: Look) => ('eye' in l ? l.eye : l.direction);
    const same = (l: Look) =>
      'eye' in l === 'eye' in first && place(l).every((v, k) => Math.abs(v - place(first)[k]) < 1e-7);
    if (points.every((p) => same(p.look))) return first;
    // the view was turned: a place for each point, far away for a view without perspective
    const far = 1000 * Math.max(1, this.engine.pose.distance);
    return {
      eyes: points.map(({ look, at }) =>
        'eye' in look ? look.eye : (at.map((v, k) => v - look.direction[k] * far) as Vec3),
      ),
    };
  }

  private params(points: readonly Point[]): Record<string, unknown> {
    return {
      points: points.map((p) => p.at),
      cyclic: this.closed,
      ...this.looks(points),
      through: this.through,
      // the points are where they were snapped: only what lies within a pixel of an edge goes to it
      snap: this.metresPerPixel(points[0].at),
      ...(this.onlySelected ? { only_selected: true } : {}),
    };
  }

  protected update(): void {
    const e = this.edited()!;
    this.aim = null;
    this.aimCloses = false;
    if (this.pointer && !this.held && !this.closed) {
      const near = this.pointAt(this.pointer, false);
      this.aimCloses = near === 0 && this.points.length > 2;
      this.aim =
        near >= 0 ? this.points[near] : this.place(e, this.pointer, this.keys, this.points.at(-1) ?? null);
    }
    this.trace = null;
    this.problem = null;
    const points = this.line();
    if (points.length > 1) {
      const inv = invert4(e.world);
      const at = (p: Vec3): Vec3 => transformPoint3(inv, p);
      const looks = this.looks(points);
      const s = Math.cbrt(Math.abs(new THREE.Matrix4().fromArray(e.world).determinant())) || 1;
      try {
        this.trace = traceKnife(
          e.mesh,
          [
            {
              points: points.map((p) => at(p.at)),
              cyclic: this.closed,
              ...('eyes' in looks ? { eyes: looks.eyes.map(at) } : {}),
            },
          ],
          {
            ...('eye' in looks ? { eye: at(looks.eye) } : {}),
            ...('direction' in looks ? { direction: transformDirection3(inv, looks.direction) } : {}),
            through: this.through,
            faces: this.onlySelected
              ? (facesOfSelection(e.mesh, this.session.state.meshSelection) ?? new Set())
              : undefined,
            snap: this.metresPerPixel(points[0].at) / s,
          },
        );
      } catch {
        // (two points in one place)
      }
    }
    // (browser tests read what is cut from here)
    this.canvas.dataset.points = String(this.points.length);
    this.canvas.dataset.crossings = String(this.trace?.crossings.length ?? 0);
    this.say(this.words());
  }

  /** The ends of an open line that lie inside a face: nothing is cut from there to the first edge. */
  private loose(): { start: boolean; end: boolean } {
    const a = this.trace?.anchors[0];
    if (!a || this.closed || this.aimCloses) return { start: false, end: false };
    return { start: a[0]?.on === 'FACE', end: a.at(-1)?.on === 'FACE' };
  }

  private words(): string {
    const n = this.points.length;
    const touch = this.keys.touch;
    if (!n) return touch ? 'Knife: tap the surface' : 'Knife: click the surface';
    const c = this.trace?.crossings.length ?? 0;
    const loose = this.loose();
    const hint = this.closed
      ? touch
        ? 'closed'
        : 'closed · Enter cuts'
      : n > 1 && !this.aim && (loose.start || loose.end)
        ? 'an end inside a face: go on to an edge'
        : touch
          ? 'drag a point to move it'
          : 'Enter cuts';
    return `Knife: ${n} ${n === 1 ? 'point' : 'points'}, meets ${c} ${c === 1 ? 'edge' : 'edges'} · ${hint}`;
  }

  cut(): void {
    if (!this.edited()) return;
    if (this.points.length < 2) return this.cancel();
    if (!this.onlySelected) this.chooseEdges();
    this.commit('mesh.knife_cut', this.params(this.points));
  }

  get count(): number {
    return this.points.length;
  }

  // ---- the picture

  protected paint(g: CanvasRenderingContext2D): void {
    const e = this.edited();
    if (!e) return;
    const points = this.line();
    const way = points.map((p) => this.screen(p.at));
    if (this.closed && way.length) way.push(way[0]);
    // what is drawn, faint; what is cut of it, bright
    stroke(g, way, 'rgba(127, 227, 255, 0.45)', 1, [5, 4]);
    const t = this.trace;
    if (t) {
      const eye = new THREE.Vector3();
      this.engine.camera.getWorldPosition(eye);
      const loose = this.loose();
      const a = t.anchors[0] ?? [];
      const ends = [loose.start ? a[0] : null, loose.end ? a.at(-1) : null];
      const inside = (i: number): boolean => {
        const p = t.cuts.points[i];
        return p.at === 'FACE' && ends.some((x) => x?.co.every((v, k) => Math.abs(v - p.co[k]) < 1e-9));
      };
      const at = t.cuts.points.map((p): ScreenPoint => {
        const P = e.mesh.positions;
        const v = (i: number): Vec3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
        const co =
          p.at === 'FACE'
            ? p.co
            : p.at === 'VERT'
              ? v(p.v)
              : (v(p.a).map((x, k) => x + (v(p.b)[k] - x) * p.t) as Vec3);
        return this.screen(transformPoint3(e.world, co));
      });
      for (const pieces of t.cuts.pieces.values())
        for (const [p, q] of pieces) if (!inside(p) && !inside(q)) stroke(g, [at[p], at[q]], INK, 2);
      for (const c of t.crossings) dot(g, this.screen(transformPoint3(e.world, c)), 3, '#ff6b5e');
    }
    this.points.forEach((p, i) =>
      dot(g, way[i], this.keys.touch ? 6 : 4, p.hold === 'FACE' ? '#ffffff' : INK),
    );
    if (this.aim) {
      const q = this.aimCloses ? way[0] : this.screen(this.aim.at);
      const on = this.aimCloses || this.aim.hold === 'VERT' || this.aim.hold === 'MIDDLE';
      if (on) ring(g, q, 8, SNAPPED);
      dot(g, q, 3.5, this.aim.hold === 'FACE' || this.aim.hold === 'AIR' ? '#ffffff' : SNAPPED);
    }
  }

  readonly Bar = () => {
    void this.changed.value;
    return (
      <GuideBar
        tool={this}
        name="Knife"
        confirm="Cut"
        ready={() => this.points.length > 1}
        onConfirm={() => this.cut()}
      >
        <Switch
          on={() => this.through}
          label="Through"
          keys="Z"
          title="Cut also what is hidden behind"
          id="through"
          onClick={() => this.toggle('through')}
        />
        <Switch
          on={() => this.steps}
          label="45°"
          keys="C"
          title="Lines only every 45 degrees"
          id="steps"
          onClick={() => this.toggle('steps')}
        />
        <Switch
          on={() => this.middles}
          label="Middle"
          keys="Ctrl"
          title="Points go to the middle of edges"
          id="middles"
          onClick={() => this.toggle('middles')}
        />
        <Switch
          on={() => false}
          label="Back"
          keys="Bksp"
          title="Take the last point back"
          id="back"
          onClick={() => this.back()}
        />
      </GuideBar>
    );
  };
}
