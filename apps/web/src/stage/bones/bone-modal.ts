import * as THREE from 'three';
import {
  boneRestMatrix,
  dragBoneEnds,
  extrudeBone,
  invert4,
  otherSide,
  transformDirection3,
  transformPoint3,
  uniqueBoneName,
  type BoneData,
  type BoneEnd,
  type Mat4,
  type Vec3,
} from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import type { ViewportEngine } from '../../viewport/engine';
import type { ModalKind, ModalResult } from '../../viewport/modal-transform';
import { TransformGesture, type AxisIndex, type Turn } from '../gesture';
import type { ScreenPoint } from '../hooks';
import { boneEditStateOf, endKey, endsOfBones, mirrors, wholeJoints, type EditedRig } from './bone-state';

const IDENTITY = new THREE.Matrix4();
/** Pixels within which Ctrl takes a moved end to another joint. */
const SNAP = 14;

/** What a drag begins with, beside the bones there are. */
export type Make = 'GROWN' | 'COPIES' | null;

/**
 * Moving, turning and scaling the ends of bones, new bones that grow out of ends, copies, and the roll.
 * What is shown is the list of bones the operator then stores.
 */
export class BoneTransform extends TransformGesture {
  private readonly world: Mat4;
  private readonly toRig: Mat4;
  private readonly stored: readonly BoneData[];
  /** The bones the gesture works on: those stored, and copies. */
  private readonly base: BoneData[];
  private readonly ends: BoneEnd[];
  private readonly mirror: boolean;
  private bones: BoneData[];
  /** Names of bones that are not stored yet. */
  private made: string[] = [];
  private rolled = 0;

  constructor(
    engine: ViewportEngine,
    private readonly session: ProjectSession,
    private readonly rig: EditedRig,
    ends: readonly BoneEnd[],
    kind: ModalKind,
    mouse: ScreenPoint,
    private readonly make: Make = null,
    /** The turn is about the bones' own length. */
    private readonly roll = false,
  ) {
    super(engine, kind, mouse, false);
    const state = boneEditStateOf(session);
    this.world = [...session.doc.worldMatrix(rig.object.id)] as unknown as Mat4;
    this.toRig = invert4(this.world);
    this.stored = rig.arm.bones;
    this.mirror = mirrors(state, rig.arm.bones);
    this.ends = [...ends];
    this.base = [...this.stored];
    if (make === 'COPIES') this.copy();
    this.bones = this.base;
    const at = this.places();
    const mid = [0, 1, 2].map(
      (k) => at.reduce((sum, p) => sum + p[k], 0) / Math.max(1, at.length),
    ) as unknown as Vec3;
    this.about(transformPoint3(this.world, mid));
  }

  /** The bones chosen as a whole once more, with nothing in between them and those they were made from. */
  private copy(): void {
    const whole = new Set(this.ends.filter((e) => e.end === 'HEAD').map((e) => e.bone));
    const chosen = this.stored.filter(
      (b) => whole.has(b.name) && this.ends.some((e) => e.bone === b.name && e.end === 'TAIL'),
    );
    const names = new Map<string, string>();
    for (const b of chosen) {
      const name = uniqueBoneName(this.base, b.name);
      names.set(b.name, name);
      const parent = b.parent !== null ? names.get(b.parent) : undefined;
      this.base.push({
        ...b,
        name,
        parent: parent ?? b.parent,
        use_connect: b.use_connect && parent !== undefined,
      });
    }
    this.made = [...names.values()];
    this.ends.splice(
      0,
      this.ends.length,
      ...this.made.flatMap((bone): BoneEnd[] => [
        { bone, end: 'HEAD' },
        { bone, end: 'TAIL' },
      ]),
    );
  }

  /** The places of the ends, each joint once. */
  private places(): Vec3[] {
    const at = new Map(this.base.map((b) => [b.name, b]));
    const seen = new Map<string, Vec3>();
    for (const e of this.ends) {
      const b = at.get(e.bone);
      const p = b && (e.end === 'HEAD' ? b.head : b.tail);
      if (p) seen.set(p.map((x) => x.toFixed(6)).join(), p);
    }
    return [...seen.values()];
  }

  get isEmpty(): boolean {
    return !this.ends.length;
  }

  protected ownAxis(i: AxisIndex): Vec3 {
    const active = boneEditStateOf(this.session).active.peek();
    const b =
      this.base.find((x) => x.name === active) ?? this.base.find((x) => x.name === this.ends[0]?.bone);
    if (!b) return [1, 0, 0];
    const m = boneRestMatrix(b.head, b.tail, b.roll).matrix;
    return transformDirection3(this.world, [m[i * 4], m[i * 4 + 1], m[i * 4 + 2]]);
  }

  /** Takes the ends through a transform about the middle of them, given in world space. */
  private through(m: THREE.Matrix4): void {
    const [x, y, z] = this.pivot;
    const about = new THREE.Matrix4()
      .makeTranslation(x, y, z)
      .multiply(m)
      .multiply(new THREE.Matrix4().makeTranslation(-x, -y, -z));
    const all = new THREE.Matrix4()
      .fromArray(this.toRig)
      .multiply(about)
      .multiply(new THREE.Matrix4().fromArray(this.world));
    const map = (p: Readonly<Vec3>): Vec3 => new THREE.Vector3(...p).applyMatrix4(all).toArray();
    if (this.make === 'GROWN') this.growTo(map);
    else this.bones = dragBoneEnds(this.base, this.ends, map, this.mirror);
  }

  /** A new bone from every chosen joint to where the gesture takes it. */
  private growTo(map: (p: Readonly<Vec3>) => Vec3): void {
    let { base: bones } = this;
    this.made = [];
    const at = new Map(bones.map((b) => [b.name, b]));
    const add = (from: string, end: BoneEnd['end'], to: Vec3, name?: string) => {
      const r = extrudeBone(bones, { from, end, to, ...(name ? { name } : {}) });
      bones = r.bones;
      this.made.push(r.name);
    };
    const tails = this.ends.filter((e) => e.end === 'TAIL');
    const done = new Set(tails.map((e) => e.bone));
    // (a joint grows out of the bone that ends there, a head without one beside its bone)
    const from = [
      ...tails,
      ...this.ends.filter((e) => {
        const b = at.get(e.bone);
        return e.end === 'HEAD' && b && !(b.use_connect && b.parent !== null && done.has(b.parent));
      }),
    ];
    const over = new Set(from.map((e) => endKey(e.bone, e.end)));
    for (const e of from) {
      const b = at.get(e.bone);
      if (!b) continue;
      const start = e.end === 'TAIL' ? b.tail : b.head;
      const to = map(start);
      const far = Math.hypot(...to.map((v, k) => v - start[k]));
      if (far < 1e-4) continue;
      const twin = otherSide(b.name);
      const flip: Vec3 = [-to[0], to[1], to[2]];
      const both = this.mirror && !over.has(endKey(twin, e.end));
      if (both && twin !== b.name && at.has(twin)) {
        add(b.name, e.end, to);
        add(twin, e.end, flip, otherSide(this.made.at(-1)!));
      } else if (this.mirror && twin === b.name && Math.abs(to[0]) > Math.max(1e-3, far * 0.12)) {
        // out of the middle grows a pair
        const side = to[0] > 0 ? 'L' : 'R';
        add(b.name, e.end, to, uniquePair(bones, b.name, side));
        add(b.name, e.end, flip, otherSide(this.made.at(-1)!));
      } else add(b.name, e.end, this.mirror && twin === b.name ? [0, to[1], to[2]] : to);
    }
    this.bones = bones;
  }

  protected moved(d: Vec3): void {
    this.through(new THREE.Matrix4().makeTranslation(...d));
  }

  /** With Ctrl a single end goes to the joint nearest to the pointer, else in steps. */
  protected override snapped(d: Vec3, mouse: ScreenPoint): Vec3 {
    const mine = new Set(this.places().map((p) => p.join()));
    let best: { far: number; to: Vec3 } | null = null;
    for (const b of this.stored)
      for (const p of [b.head, b.tail]) {
        if (mine.has(p.join())) continue;
        const to = transformPoint3(this.world, p);
        const q = this.engine.project(to);
        const far = Math.hypot(q.x - mouse.x, q.y - mouse.y);
        if (far < SNAP && (!best || far < best.far)) best = { far, to };
      }
    const { to } = best ?? {};
    return to ? (to.map((v, k) => v - this.pivot[k]) as Vec3) : super.snapped(d, mouse);
  }

  protected turned(t: Turn): void {
    if (this.roll) {
      this.rolled = 'angle' in t ? t.angle : 0;
      const names = new Set(this.ends.map((e) => e.bone));
      this.bones = this.base.map((b) => {
        if (names.has(b.name)) return { ...b, roll: b.roll + this.rolled };
        const twin = this.mirror && names.has(otherSide(b.name));
        return twin ? { ...b, roll: b.roll - this.rolled } : b;
      });
      return;
    }
    if ('matrix' in t) return this.through(new THREE.Matrix4().fromArray(t.matrix));
    const axis = 'own' in t ? this.ownAxis(t.own) : t.axis;
    this.through(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(...axis).normalize(), t.angle));
  }

  protected sized(f: Vec3): void {
    this.through(IDENTITY.clone().makeScale(...f));
  }

  protected show(): void {
    boneEditStateOf(this.session).live.value = this.bones;
    const what =
      this.make === 'GROWN'
        ? `New bone  ${this.length()}`
        : this.make === 'COPIES'
          ? `Copy  ${this.summary}`
          : this.roll
            ? this.summary.replace('Turn', 'Roll')
            : this.summary;
    this.session.view.hud.value = what + this.note();
    this.engine.requestRender();
  }

  private length(): string {
    const b = this.bones.find((x) => x.name === this.made[0]);
    return b ? `${Math.hypot(...b.tail.map((v, k) => v - b.head[k])).toFixed(3)} m` : '';
  }

  finish(confirm: boolean): ModalResult | null {
    const state = boneEditStateOf(this.session);
    state.live.value = null;
    this.session.view.hud.value = null;
    const { bones, made } = this;
    if (!confirm) return null;
    const before = new Map(this.stored.map((b) => [b.name, b]));
    const same = (a: readonly number[], b: readonly number[]) => a.every((v, k) => Math.abs(v - b[k]) < 1e-9);
    const changes = bones.flatMap((b): Record<string, unknown>[] => {
      const old = before.get(b.name);
      if (!old)
        return [
          {
            bone: b.name,
            head: b.head,
            tail: b.tail,
            roll: b.roll,
            parent: b.parent ?? '',
            connect: b.use_connect,
            deform: b.use_deform,
          },
        ];
      if (same(b.head, old.head) && same(b.tail, old.tail))
        return Math.abs(b.roll - old.roll) > 1e-9 ? [{ bone: b.name, roll: b.roll }] : [];
      return [{ bone: b.name, head: b.head, tail: b.tail }];
    });
    if (!changes.length) return null;
    if (this.make) {
      // what was made is what one goes on with: the new tips, the copies
      const first = this.mirror
        ? made.filter((n) => !made.includes(otherSide(n)) || !lies(bones, n, -1))
        : made;
      state.ends.value =
        this.make === 'GROWN'
          ? wholeJoints(
              bones,
              first.map((n) => endKey(n, 'TAIL')),
            )
          : endsOfBones(bones, made);
      state.active.value = first[0] ?? made[0] ?? null;
    }
    return {
      operator: 'armature.bones_set',
      params: { object: this.rig.object.id, bones: changes, ...(this.make ? { add: true } : {}) },
    };
  }
}

/** Whether a bone ends on a side of the body. */
const lies = (bones: readonly BoneData[], name: string, side: 1 | -1): boolean =>
  (bones.find((b) => b.name === name)?.tail[0] ?? 0) * side > 0;

/** A name for the side that is free on both sides: `spine` gives `spine.L`, then `spine.001.L`. */
function uniquePair(bones: readonly BoneData[], name: string, side: 'L' | 'R'): string {
  const taken = new Set(bones.map((b) => b.name));
  for (let i = 0; ; i++) {
    const base = i ? `${name}.${String(i).padStart(3, '0')}` : name;
    if (!taken.has(`${base}.L`) && !taken.has(`${base}.R`)) return `${base}.${side}`;
  }
}
