import * as THREE from 'three';
import {
  FrameState,
  PoseEdit,
  applyPoseGesture,
  invert4,
  multiply4,
  poseAt,
  poseChanges,
  transformDirection3,
  transformPoint3,
  type Mat4,
  type PoseChannels,
  type PoseGesture,
  type Vec3,
} from '@3d-editor/core';
import type { ViewportEngine } from '../viewport/engine';
import type { ModalKind, ModalResult, ModalTool } from '../viewport/modal-transform';
import type { ProjectSession } from '../project/session';
import type { ScreenPoint } from './hooks';

type Axis = 'X' | 'Y' | 'Z';
const INDEX: Record<Axis, 0 | 1 | 2> = { X: 0, Y: 1, Z: 2 };
const WORLD: Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** Whether a move of the bone takes hold of its head (hips, hands, feet) or of its tip (the others). */
export const heldByHead = (edit: PoseEdit, bone: string): boolean =>
  edit.movesFreely(bone) || edit.limb(bone) !== null;

/** The feet: what stays planted unless the person chose otherwise. */
export const plantedByDefault = (edit: PoseEdit): string[] =>
  edit
    .limbs()
    .map((l) => l.end)
    .filter((n) => /^(?:foot|paw|hoof|ankle)/i.test(n));

/** The pose of an armature at a frame, ready to be changed. */
export function editPose(
  session: ProjectSession,
  object: string,
  frame: number,
): { edit: PoseEdit; world: Mat4; start: PoseChannels } | null {
  const o = session.doc.getObject(object);
  const arm = o?.type === 'ARMATURE' && o.data ? session.doc.getArmature(o.data) : null;
  if (!arm) return null;
  const fs = new FrameState(session.doc, frame);
  const pose = fs.pose(object);
  const world = fs.world(object);
  if (!pose || !world) return null;
  const start = poseAt(session.doc, object, frame);
  return { edit: new PoseEdit(arm.bones, pose, start), world, start };
}

/**
 * Moving, turning and scaling chosen bones with the mouse, the gizmo or numbers. What is shown is the
 * preview of the evaluator with exactly the channels the operator then stores, in one step for all bones.
 */
export class PoseTransform implements ModalTool {
  current: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  private readonly base: NonNullable<ReturnType<typeof editPose>>;
  private readonly bones: string[];
  private readonly toArmature: Mat4;
  private readonly pivot: Vec3;
  private readonly pivotScreen: ScreenPoint;
  private readonly start: ScreenPoint;
  private last: ScreenPoint;
  private axis: Axis | null = null;
  private plane = false;
  /** Which axes a constraint names: the bone's own first, then the world's. */
  private own = true;
  private numeric = '';
  private angle = 0;
  private lastAngle: number;
  private slow: ScreenPoint | null = null;
  /** How many bones a move bends; null: as the bone has it. */
  private reach: number | null = null;
  private gesture: PoseGesture | null = null;
  private summary = '';

  constructor(
    readonly engine: ViewportEngine,
    readonly session: ProjectSession,
    readonly object: string,
    bones: readonly string[],
    readonly kind: ModalKind,
    mouse: ScreenPoint,
    private readonly pins: readonly string[],
  ) {
    const base = editPose(session, object, session.state.$frame.peek());
    this.bones = base ? bones.filter((b) => base.edit.has(b)) : [];
    this.base = base!;
    this.toArmature = base ? invert4(base.world) : this.current;
    const active = this.bones[this.bones.length - 1];
    this.pivot = active ? this.place(active) : [0, 0, 0];
    this.pivotScreen = engine.project(this.pivot);
    this.start = { ...mouse };
    this.last = { ...mouse };
    this.lastAngle = Math.atan2(mouse.y - this.pivotScreen.y, mouse.x - this.pivotScreen.x);
  }

  private place(bone: string): Vec3 {
    const { edit, world } = this.base;
    return transformPoint3(
      world,
      this.kind !== 'translate' || heldByHead(edit, bone) ? edit.head(bone) : edit.tail(bone),
    );
  }

  get isEmpty(): boolean {
    return !this.bones.length;
  }

  /** X, Y, Z: along the bone's own axis, pressed again the world's, then free again. */
  setAxis(axis: Axis, plane: boolean): void {
    if (this.axis !== axis || this.plane !== plane) {
      this.axis = axis;
      this.plane = plane;
      this.own = true;
    } else if (this.own) this.own = false;
    else this.axis = null;
    this.update(this.last, { ctrl: false, shift: false });
  }

  typeKey(key: string): boolean {
    if (/^[0-9]$/.test(key) || key === '.') this.numeric += key;
    else if (key === '-')
      this.numeric = this.numeric.startsWith('-') ? this.numeric.slice(1) : `-${this.numeric}`;
    else if (key === 'Backspace') this.numeric = this.numeric.slice(0, -1);
    else return false;
    this.update(this.last, { ctrl: false, shift: false });
    return true;
  }

  /** The wheel lengthens or shortens the chain a move bends. */
  wheel(up: boolean): void {
    if (this.kind !== 'translate') return;
    const { edit } = this.base;
    const bone = this.bones[this.bones.length - 1];
    if (edit.movesFreely(bone)) return;
    const limb = edit.limb(bone);
    const now = this.reach ?? (limb ? 2 : 1);
    const longest = edit.chain(limb ? limb.lower : bone, 12).length;
    this.reach = Math.max(1, Math.min(longest, now + (up ? 1 : -1)));
    this.update(this.last, { ctrl: false, shift: false });
  }

  /** An axis of the constraint in world space. */
  private axisVec(i: 0 | 1 | 2): Vec3 {
    if (!this.own) return WORLD[i];
    const m = multiply4(this.base.world, this.base.edit.pose.bones.get(this.bones.at(-1)!)!.matrix);
    const v: Vec3 = [m[i * 4], m[i * 4 + 1], m[i * 4 + 2]];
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
      if (snap) d = d.map((v) => Math.round(v / 0.05) * 0.05) as Vec3;
    }
    this.current = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, d[0], d[1], d[2], 1];
    this.fromCurrent();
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
    this.gesture =
      k !== null && this.own
        ? { kind: 'rotate', own: k, angle }
        : { kind: 'rotate', axis: transformDirection3(this.toArmature, axis.toArray()), angle };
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
    this.gesture = { kind: 'resize', factors };
    this.summary = `Scale ${factors.map((v) => v.toFixed(2)).join(' × ')}`;
  }

  /** The gesture `current` says, a matrix in world space, as the gizmo gives it. */
  private fromCurrent(): void {
    const c = this.current;
    if (this.kind === 'translate') {
      const d: Vec3 = [c[12], c[13], c[14]];
      this.gesture = {
        kind: 'translate',
        delta: transformDirection3(this.toArmature, d),
        ...(this.reach ? { reach: this.reach } : {}),
      };
      this.summary = `Move ${Math.hypot(...d).toFixed(3)} m`;
    } else if (this.kind === 'rotate') {
      const w = rotationOnly(this.base.world);
      this.gesture = { kind: 'rotate', matrix: multiply4(invert4(w), multiply4(c, w)) };
      const angle = Math.acos(Math.max(-1, Math.min(1, (c[0] + c[5] + c[10] - 1) / 2)));
      this.summary = `Turn ${THREE.MathUtils.radToDeg(angle).toFixed(1)}°`;
    } else this.scaleBy([c[0], c[5], c[10]]);
  }

  /** Shows `current`, set by the gizmo. */
  preview(): void {
    this.fromCurrent();
    this.show();
  }

  private show(): void {
    if (!this.gesture) return;
    applyPoseGesture(this.base.edit, this.bones, this.gesture, { pinned: this.pins });
    this.engine.setPreview({ poses: new Map([[this.object, Object.fromEntries(this.base.edit.changed)]]) });
    const names = this.bones.length > 2 ? `${this.bones.length} bones` : this.bones.join(', ');
    const axis = this.axis
      ? `  ${this.plane ? 'locking' : 'along'} ${this.own ? "the bone's" : 'the world’s'} ${this.axis}`
      : '';
    const chain = this.reach ? `  chain of ${this.reach}` : '';
    this.session.view.hud.value = `${this.summary}  ${names}${axis}${chain}${this.numeric ? `  [${this.numeric}]` : ''}`;
  }

  finish(confirm: boolean): ModalResult | null {
    this.engine.setPreview(null);
    this.session.view.hud.value = null;
    if (!confirm || !this.gesture) return null;
    const bones = poseChanges(this.base.start, Object.fromEntries(this.base.edit.changed));
    if (!Object.keys(bones).length) return null;
    return {
      operator: 'pose.transforms_set',
      params: { object: this.object, bones, keyframe: this.session.state.$autoKeying.peek() },
    };
  }

  /** Where the bones are now, for a gizmo that turns with them. */
  static frameOf(world: Readonly<Mat4>, matrix: Readonly<Mat4>): [number, number, number, number] {
    const m = new THREE.Matrix4().fromArray(multiply4(world, matrix));
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(m)).toArray() as [
      number,
      number,
      number,
      number,
    ];
  }
}

const rotationOnly = (m: Readonly<Mat4>): Mat4 =>
  new THREE.Matrix4().extractRotation(new THREE.Matrix4().fromArray(m as number[])).toArray() as Mat4;

/** How far along a line through `at` the place nearest to the pointer lies. */
function along(e: ViewportEngine, p: ScreenPoint, at: THREE.Vector3, axis: THREE.Vector3): number {
  const { origin, direction } = e.rayAt(p.x, p.y).ray;
  const w = at.clone().sub(origin);
  const b = axis.dot(direction);
  const denom = 1 - b * b;
  if (denom < 1e-4) return 0;
  return (b * direction.dot(w) - axis.dot(w)) / denom;
}
