import { signal, type Signal } from '@preact/signals';
import {
  boneJoints,
  otherSide,
  type ArmatureData,
  type BoneData,
  type BoneEnd,
  type ObjectData,
  type SceneDoc,
} from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';

/** What this person has chosen in Armature Edit Mode, kept while the project is open. */
export interface BoneEditState {
  /** Ends of bones, joints always whole (`endKey`). A bone is chosen when both its ends are. */
  ends: Signal<ReadonlySet<string>>;
  /** The bone the bar and the Data tab are about. */
  active: Signal<string | null>;
  /** A drag draws a new bone out of an end. */
  grow: Signal<boolean>;
  /** null: as the skeleton is, on when it has bones with a side. */
  mirror: Signal<boolean | null>;
  names: Signal<boolean>;
  axes: Signal<boolean>;
  /** The skeleton as it is while something is dragged. */
  live: Signal<BoneData[] | null>;
}

const states = new WeakMap<object, BoneEditState>();

export function boneEditStateOf(s: Pick<ProjectSession, 'view'>): BoneEditState {
  let state = states.get(s.view);
  if (!state)
    states.set(
      s.view,
      (state = {
        ends: signal<ReadonlySet<string>>(new Set()),
        active: signal(null),
        grow: signal(false),
        mirror: signal(null),
        names: signal(false),
        axes: signal(false),
        live: signal(null),
      }),
    );
  return state;
}

/** Whether the other side goes along. */
export const mirrors = (state: BoneEditState, bones: readonly BoneData[]): boolean =>
  state.mirror.value ?? bones.some((b) => otherSide(b.name) !== b.name);

export const endKey = (bone: string, end: BoneEnd['end']): string => `${end} ${bone}`;
export const endsIn = (keys: ReadonlySet<string>): BoneEnd[] =>
  [...keys].map((k) => ({ end: k.slice(0, 4) as BoneEnd['end'], bone: k.slice(5) }));

/** Ends made whole joints: where bones are connected both their ends are one place. */
export function wholeJoints(bones: readonly BoneData[], keys: Iterable<string>): Set<string> {
  const chosen = new Set(keys);
  const out = new Set<string>();
  for (const j of boneJoints(bones))
    if (j.ends.some((e) => chosen.has(endKey(e.bone, e.end))))
      for (const e of j.ends) out.add(endKey(e.bone, e.end));
  return out;
}

export const endsOfBones = (bones: readonly BoneData[], names: Iterable<string>): Set<string> =>
  wholeJoints(
    bones,
    [...names].flatMap((n) => [endKey(n, 'HEAD'), endKey(n, 'TAIL')]),
  );

/** The bones chosen as a whole, in the order of the skeleton. */
export const bonesIn = (bones: readonly BoneData[], keys: ReadonlySet<string>): string[] =>
  bones
    .filter((b) => keys.has(endKey(b.name, 'HEAD')) && keys.has(endKey(b.name, 'TAIL')))
    .map((b) => b.name);

/** What an operator is run on: the bones chosen as a whole, else the active one. */
export function meantBones(state: BoneEditState, bones: readonly BoneData[]): string[] {
  const whole = bonesIn(bones, state.ends.peek());
  const active = state.active.peek();
  if (whole.length) return whole;
  return active && state.ends.peek().size && bones.some((b) => b.name === active) ? [active] : [];
}

export interface EditedRig {
  object: ObjectData;
  arm: ArmatureData;
}

/** The skeleton that is active, or null. */
export function rigOfActive(s: { doc: SceneDoc; state: { activeId: string | null } }): EditedRig | null {
  const o = s.state.activeId ? s.doc.getObject(s.state.activeId) : null;
  const arm = o?.type === 'ARMATURE' && o.data ? s.doc.getArmature(o.data) : null;
  return o && arm ? { object: o, arm } : null;
}
