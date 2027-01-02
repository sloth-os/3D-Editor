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
import type { ModalKind, ModalResult } from '../viewport/modal-transform';
import type { ProjectSession } from '../project/session';
import { TransformGesture, type AxisIndex, type Turn } from './gesture';
import { isOnTop } from './on-top';
import { storing } from './pose-actions';
import type { ScreenPoint } from './hooks';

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
 * Posing chosen bones. What is shown is the preview of the evaluator with exactly the channels the operator
 * then stores, in one step for all bones.
 */
export class PoseTransform extends TransformGesture {
  private readonly base: NonNullable<ReturnType<typeof editPose>>;
  private readonly bones: string[];
  private readonly toArmature: Mat4;
  /** How many bones a move bends; null: as the bone has it. */
  private reach: number | null = null;
  private gesture: PoseGesture | null = null;

  constructor(
    engine: ViewportEngine,
    readonly session: ProjectSession,
    readonly object: string,
    bones: readonly string[],
    kind: ModalKind,
    mouse: ScreenPoint,
    private readonly pins: readonly string[],
  ) {
    super(engine, kind, mouse, true);
    const base = editPose(session, object, session.state.$frame.peek());
    this.bones = base ? bones.filter((b) => base.edit.has(b)) : [];
    this.base = base!;
    this.toArmature = base ? invert4(base.world) : this.current;
    const active = this.bones[this.bones.length - 1];
    this.about(active ? this.place(active) : [0, 0, 0]);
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
    this.again();
  }

  protected ownAxis(i: AxisIndex): Vec3 {
    const m = multiply4(this.base.world, this.base.edit.pose.bones.get(this.bones.at(-1)!)!.matrix);
    return [m[i * 4], m[i * 4 + 1], m[i * 4 + 2]];
  }

  protected moved(d: Vec3): void {
    this.gesture = {
      kind: 'translate',
      delta: transformDirection3(this.toArmature, d),
      ...(this.reach ? { reach: this.reach } : {}),
    };
  }

  protected turned(t: Turn): void {
    if ('own' in t) this.gesture = { kind: 'rotate', own: t.own, angle: t.angle };
    else if ('axis' in t)
      this.gesture = {
        kind: 'rotate',
        axis: transformDirection3(this.toArmature, t.axis),
        angle: t.angle,
      };
    else {
      const w = rotationOnly(this.base.world);
      this.gesture = { kind: 'rotate', matrix: multiply4(invert4(w), multiply4(t.matrix, w)) };
    }
  }

  protected sized(factors: Vec3): void {
    this.gesture = { kind: 'resize', factors };
  }

  protected show(): void {
    if (!this.gesture) return;
    applyPoseGesture(this.base.edit, this.bones, this.gesture, { pinned: this.pins });
    this.engine.setPreview({ poses: new Map([[this.object, Object.fromEntries(this.base.edit.changed)]]) });
    const names = this.bones.length > 2 ? `${this.bones.length} bones` : this.bones.join(', ');
    const chain = this.reach ? `  chain of ${this.reach}` : '';
    this.session.view.hud.value = `${this.summary}  ${names}${chain}${this.onTop ? '  on top' : ''}${this.note()}`;
  }

  /** Whether what is shown will lie on top of the motion. */
  private get onTop(): boolean {
    const o = this.session.doc.getObject(this.object);
    return !!o && isOnTop(this.session, o, [...this.base.edit.changed.keys()]);
  }

  finish(confirm: boolean): ModalResult | null {
    this.engine.setPreview(null);
    this.session.view.hud.value = null;
    if (!confirm || !this.gesture) return null;
    const bones = poseChanges(this.base.start, Object.fromEntries(this.base.edit.changed));
    if (!Object.keys(bones).length) return null;
    return storing(this.session, this.object, bones, this.bones);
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

export const rotationOnly = (m: Readonly<Mat4>): Mat4 =>
  new THREE.Matrix4().extractRotation(new THREE.Matrix4().fromArray(m as number[])).toArray() as Mat4;
