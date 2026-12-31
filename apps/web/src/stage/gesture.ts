import * as THREE from 'three';
import type { Mat4, Vec3 } from '@3d-editor/core';
import type { ViewportEngine } from '../viewport/engine';
import type { ModalKind, ModalResult, ModalTool } from '../viewport/modal-transform';
import type { ScreenPoint } from './hooks';

/*
 * Moving, turning and scaling with the mouse, the gizmo or numbers, for what is made of bones: reads the
 * pointer, the axes and what is typed, and says what they mean. What it is done to is up to the subclass.
 */

export type Axis = 'X' | 'Y' | 'Z';
export type AxisIndex = 0 | 1 | 2;
const INDEX: Record<Axis, AxisIndex> = { X: 0, Y: 1, Z: 2 };
const WORLD: Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

export type Turn =
  /** About an axis of the bone's own. */
  | { own: AxisIndex; angle: number }
  /** About an axis in world space. */
  | { axis: Vec3; angle: number }
  /** A rotation in world space, from the gizmo. */
  | { matrix: Mat4 };

export abstract class TransformGesture implements ModalTool {
  current: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  protected pivot: Vec3 = [0, 0, 0];
  private pivotScreen: ScreenPoint = { x: 0, y: 0 };
  private readonly start: ScreenPoint;
  protected last: ScreenPoint;
  protected axis: Axis | null = null;
  protected plane = false;
  /** Which axes a constraint names: the bone's own, or the world's. */
  protected own: boolean;
  protected numeric = '';
  private angle = 0;
  private lastAngle = 0;
  private slow: ScreenPoint | null = null;
  protected summary = '';

  constructor(
    readonly engine: ViewportEngine,
    readonly kind: ModalKind,
    mouse: ScreenPoint,
    /** Whether an axis is the bone's own at the first press of its key, or the world's. */
    private readonly ownFirst: boolean,
  ) {
    this.start = { ...mouse };
    this.last = { ...mouse };
    this.own = ownFirst;
  }

  /** To be called before the first movement. */
  protected about(pivot: Vec3): void {
    this.pivot = pivot;
    this.pivotScreen = this.engine.project(pivot);
    this.lastAngle = Math.atan2(this.last.y - this.pivotScreen.y, this.last.x - this.pivotScreen.x);
  }

  abstract readonly isEmpty: boolean;
  /** An axis of the bone in world space, of any length. */
  protected abstract ownAxis(i: AxisIndex): Vec3;
  protected abstract moved(delta: Vec3): void;
  protected abstract turned(t: Turn): void;
  protected abstract sized(factors: Vec3): void;
  protected abstract show(): void;
  abstract finish(confirm: boolean): ModalResult | null;

  /** X, Y, Z: an axis, pressed again the other kind of axes, then free again. */
  setAxis(axis: Axis, plane: boolean): void {
    if (this.axis !== axis || this.plane !== plane) {
      this.axis = axis;
      this.plane = plane;
      this.own = this.ownFirst;
    } else if (this.own === this.ownFirst) this.own = !this.own;
    else this.axis = null;
    this.again();
  }

  protected again(): void {
    this.update(this.last, { ctrl: false, shift: false });
  }

  typeKey(key: string): boolean {
    if (/^[0-9]$/.test(key) || key === '.') this.numeric += key;
    else if (key === '-')
      this.numeric = this.numeric.startsWith('-') ? this.numeric.slice(1) : `-${this.numeric}`;
    else if (key === 'Backspace') this.numeric = this.numeric.slice(0, -1);
    else return false;
    this.again();
    return true;
  }

  /** An axis of the constraint in world space. */
  private axisVec(i: AxisIndex): Vec3 {
    if (!this.own) return WORLD[i];
    const v = this.ownAxis(i);
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n) as Vec3;
  }

  update(mouse: ScreenPoint, mods: { ctrl: boolean; shift: boolean }): void {
    let m = mouse;
    if (mods.shift) {
      this.slow ??= { ...this.last };
      m = {
        x: this.slow.x + (mouse.x - this.slow.x) * 0.1,
        y: this.slow.y + (mouse.y - this.slow.y) * 0.1,
      };
    } else this.slow = null;
    this.last = { ...mouse };
    const typed = this.numeric && !/^-?\.?$/.test(this.numeric) ? Number(this.numeric) : null;
    if (this.kind === 'translate') this.move(m, typed, mods.ctrl);
    else if (this.kind === 'rotate') this.turn(m, typed, mods.ctrl);
    else this.size(m, typed, mods.ctrl);
    this.show();
  }

  private move(m: ScreenPoint, typed: number | null, snap: boolean): void {
    const e = this.engine;
    const pivot = new THREE.Vector3(...this.pivot);
    let d: Vec3 = [0, 0, 0];
    const k = this.axis ? INDEX[this.axis] : null;
    if (typed !== null) {
      const a = this.axisVec(k !== null && this.plane ? ((k ? 0 : 1) as 0 | 1) : (k ?? 0));
      d = a.map((v) => v * typed) as Vec3;
    } else if (k !== null && !this.plane) {
      const axis = new THREE.Vector3(...this.axisVec(k));
      const t = along(e, m, pivot, axis) - along(e, this.start, pivot, axis);
      d = axis.multiplyScalar(snap ? Math.round(t / 0.05) * 0.05 : t).toArray();
    } else {
      const normal = k !== null ? new THREE.Vector3(...this.axisVec(k)) : null;
      const at = (p: ScreenPoint) =>
        normal
          ? e
              .rayAt(p.x, p.y)
              .ray.intersectPlane(
                new THREE.Plane().setFromNormalAndCoplanarPoint(normal, pivot),
                new THREE.Vector3(),
              )
          : e.viewPlanePoint(p.x, p.y, pivot);
      const [a, b] = [at(this.start), at(m)];
      if (a && b) d = b.sub(a).toArray();
      if (snap) d = this.snapped(d, m);
    }
    this.current = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, d[0], d[1], d[2], 1];
    this.fromCurrent();
  }

  /** Where a free move goes with Ctrl: steps of 5 cm. */
  protected snapped(d: Vec3, _mouse: ScreenPoint): Vec3 {
    return d.map((v) => Math.round(v / 0.05) * 0.05) as Vec3;
  }

  private turn(m: ScreenPoint, typed: number | null, snap: boolean): void {
    const a = Math.atan2(m.y - this.pivotScreen.y, m.x - this.pivotScreen.x);
    const by = a - this.lastAngle;
    this.angle += Math.atan2(Math.sin(by), Math.cos(by));
    this.lastAngle = a;
    const viewer = new THREE.Vector3();
    this.engine.camera.getWorldDirection(viewer).negate();
    const k = this.axis ? INDEX[this.axis] : null;
    const axis = k !== null ? new THREE.Vector3(...this.axisVec(k)) : viewer.clone();
    let angle = -this.angle;
    if (k !== null && axis.dot(viewer) < 0) angle = -angle;
    if (typed !== null) angle = THREE.MathUtils.degToRad(typed);
    else if (snap) angle = THREE.MathUtils.degToRad(Math.round(THREE.MathUtils.radToDeg(angle) / 5) * 5);
    this.turned(k !== null && this.own ? { own: k, angle } : { axis: axis.toArray(), angle });
    this.summary = `Turn ${THREE.MathUtils.radToDeg(angle).toFixed(1)}°`;
  }

  private size(m: ScreenPoint, typed: number | null, snap: boolean): void {
    const far = (p: ScreenPoint) => Math.hypot(p.x - this.pivotScreen.x, p.y - this.pivotScreen.y);
    let f = typed ?? far(m) / Math.max(8, far(this.start));
    if (snap && typed === null) f = Math.round(f * 10) / 10;
    const k = this.axis ? INDEX[this.axis] : null;
    this.scaleBy(k === null ? [f, f, f] : (WORLD[k].map((on) => (!on === this.plane ? f : 1)) as Vec3));
  }

  private scaleBy(factors: Vec3): void {
    this.sized(factors);
    this.summary = `Scale ${factors.map((v) => v.toFixed(2)).join(' × ')}`;
  }

  /** The gesture `current` says, a matrix in world space, as the gizmo gives it. */
  private fromCurrent(): void {
    const c = this.current;
    if (this.kind === 'translate') {
      const d: Vec3 = [c[12], c[13], c[14]];
      this.moved(d);
      this.summary = `Move ${Math.hypot(...d).toFixed(3)} m`;
    } else if (this.kind === 'rotate') {
      this.turned({ matrix: [...c] });
      const angle = Math.acos(Math.max(-1, Math.min(1, (c[0] + c[5] + c[10] - 1) / 2)));
      this.summary = `Turn ${THREE.MathUtils.radToDeg(angle).toFixed(1)}°`;
    } else this.scaleBy([c[0], c[5], c[10]]);
  }

  /** Shows `current`, set by the gizmo. */
  preview(): void {
    this.fromCurrent();
    this.show();
  }

  /** What the constraint and the typed value add to the line above the viewport. */
  protected note(): string {
    const axis = this.axis
      ? `  ${this.plane ? 'locking' : 'along'} ${this.own ? "the bone's" : 'the world’s'} ${this.axis}`
      : '';
    return axis + (this.numeric ? `  [${this.numeric}]` : '');
  }
}

/** How far along a line through `at` the place nearest to the pointer lies. */
function along(e: ViewportEngine, p: ScreenPoint, at: THREE.Vector3, axis: THREE.Vector3): number {
  const { origin, direction } = e.rayAt(p.x, p.y).ray;
  const w = at.clone().sub(origin);
  const b = axis.dot(direction);
  const denom = 1 - b * b;
  if (denom < 1e-4) return 0;
  return (b * direction.dot(w) - axis.dot(w)) / denom;
}
