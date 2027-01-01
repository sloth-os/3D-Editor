import { bonesUnder, otherSide, type BoneData, type Vec3 } from '@3d-editor/core';
import { toast } from '../../app/store';
import type { ProjectSession } from '../../project/session';
import type { ViewportEngine } from '../../viewport/engine';
import { run, runResult } from '../act';
import {
  boneEditStateOf,
  bonesIn,
  endKey,
  endsOfBones,
  meantBones,
  mirrors,
  rigOfActive,
  wholeJoints,
} from './bone-state';

/* What the bar, the menu and the keys of Armature Edit Mode do with the chosen bones. */

/** The skeleton and the bones an action is for; says what to do when there are none. */
function meant(s: ProjectSession): { object: string; bones: readonly BoneData[]; names: string[] } | null {
  const rig = rigOfActive(s);
  if (!rig) return null;
  const state = boneEditStateOf(s);
  const names = meantBones(state, rig.arm.bones);
  if (!names.length) {
    toast('Click a bone first');
    return null;
  }
  return { object: rig.object.id, bones: rig.arm.bones, names };
}

/** The chosen bones and, where the other side goes along, their twins. */
const withTwins = (s: ProjectSession, m: { bones: readonly BoneData[]; names: string[] }): string[] => {
  if (!mirrors(boneEditStateOf(s), m.bones)) return m.names;
  const twins = m.names.map(otherSide).filter((n) => m.bones.some((b) => b.name === n));
  return [...new Set([...m.names, ...twins])];
};

export function choose(s: ProjectSession, names: readonly string[], active?: string | null): void {
  const rig = rigOfActive(s);
  const state = boneEditStateOf(s);
  if (!rig) return;
  state.ends.value = endsOfBones(rig.arm.bones, names);
  state.active.value = active ?? names[names.length - 1] ?? null;
}

export function chooseMany(
  s: ProjectSession,
  what: 'ALL' | 'NONE' | 'CHAIN' | 'MIRROR' | 'PARENT' | 'CHILD',
): void {
  const bones = rigOfActive(s)?.arm.bones ?? [];
  const state = boneEditStateOf(s);
  const active = state.active.peek();
  if (what === 'NONE') return choose(s, []);
  if (what === 'ALL')
    return choose(
      s,
      bones.map((b) => b.name),
      active,
    );
  const now = bonesIn(bones, state.ends.peek());
  const from = now.length ? now : active ? [active] : [];
  if (!from.length) return;
  const has = (n: string | null): n is string => n !== null && bones.some((b) => b.name === n);
  if (what === 'MIRROR') return choose(s, from.map(otherSide).filter(has));
  const step = (n: string) =>
    what === 'PARENT'
      ? [bones.find((b) => b.name === n)?.parent ?? null]
      : what === 'CHILD'
        ? bones.filter((b) => b.parent === n).map((b) => b.name)
        : [n, ...bonesUnder(bones, n)];
  const next = [...new Set(from.flatMap(step).filter(has))];
  if (next.length) choose(s, next, what === 'CHAIN' ? active : undefined);
}

export function removeBones(s: ProjectSession, how: 'DELETE' | 'DISSOLVE'): void {
  const m = meant(s);
  if (!m) return;
  const bones = withTwins(s, m);
  if (bones.length === m.bones.length)
    return void toast('A skeleton keeps one bone: delete the object instead');
  run(how === 'DELETE' ? 'armature.bone_remove' : 'armature.dissolve', { object: m.object, bones });
}

export function subdivide(s: ProjectSession): void {
  const m = meant(s);
  if (!m) return;
  const r = runResult('armature.subdivide', { object: m.object, bones: withTwins(s, m), cuts: 1 });
  const pieces = (r?.result as { pieces?: Record<string, string[]> } | undefined)?.pieces;
  if (pieces)
    choose(
      s,
      m.names.flatMap((n) => pieces[n] ?? [n]),
      m.names[0],
    );
}

export function rename(s: ProjectSession, bone: string, to: string): void {
  const rig = rigOfActive(s);
  const name = to.trim();
  if (!rig || !name || name === bone) return;
  const state = boneEditStateOf(s);
  // Arm.L, Arm.R: the other side is called alike
  const twin = otherSide(bone);
  const has = (n: string) => rig.arm.bones.some((b) => b.name === n);
  const both =
    twin !== bone &&
    has(twin) &&
    otherSide(name) !== name &&
    !has(otherSide(name)) &&
    mirrors(state, rig.arm.bones);
  const r = run('armature.bones_set', {
    object: rig.object.id,
    bones: [{ bone, name }, ...(both ? [{ bone: twin, name: otherSide(name) }] : [])],
  });
  if (!r) return;
  // what was chosen stays chosen under its new name
  const now = (n: string) => (n === bone ? name : both && n === twin ? otherSide(name) : n);
  state.ends.value = new Set([...state.ends.peek()].map((k) => `${k.slice(0, 5)}${now(k.slice(5))}`));
  state.active.value = now(state.active.peek() ?? name);
}

export function setParent(
  s: ProjectSession,
  bones: readonly string[],
  parent: string,
  connect = false,
): void {
  const rig = rigOfActive(s);
  const list = bones.filter((b) => b !== parent);
  if (!rig || !list.length) return;
  run('armature.bones_set', {
    object: rig.object.id,
    bones: list.map((bone) => ({ bone, parent, connect: !!parent && connect })),
  });
}

/** The chosen bones hang on the active one. */
export function parentToActive(s: ProjectSession, connect: boolean): void {
  const m = meant(s);
  const active = boneEditStateOf(s).active.peek();
  if (!m || !active) return;
  if (m.names.length < 2) return void toast('Choose the children, then with Shift the bone they hang on');
  setParent(s, m.names, active, connect);
}

export function setRoll(
  s: ProjectSession,
  by: { towards: Vec3 } | { like: string } | { roll: number },
): void {
  const m = meant(s);
  if (!m) return;
  if ('roll' in by && mirrors(boneEditStateOf(s), m.bones)) {
    // (a mirrored bone has the opposite roll)
    const twins = withTwins(s, m).filter((n) => !m.names.includes(n));
    run('armature.bones_set', {
      object: m.object,
      bones: [
        ...m.names.map((bone) => ({ bone, roll: by.roll })),
        ...twins.map((bone) => ({ bone, roll: -by.roll })),
      ],
    });
  } else run('armature.roll_set', { object: m.object, bones: withTwins(s, m), ...by, space: 'WORLD' });
}

export function rollToView(s: ProjectSession, engine: ViewportEngine): void {
  const { x, y, z } = engine.camera.getWorldDirection(engine.camera.position.clone());
  setRoll(s, { towards: [-x, -y, -z] });
}

export function symmetrize(s: ProjectSession, from: 'LEFT' | 'RIGHT'): void {
  const rig = rigOfActive(s);
  if (rig) run('armature.symmetrize', { object: rig.object.id, from });
}

/** A bone more, where the 3D cursor is, a fifth of the skeleton long. */
export function addBone(s: ProjectSession): void {
  const rig = rigOfActive(s);
  if (!rig) return;
  const { bones } = rig.arm;
  const top = Math.max(...bones.flatMap((b) => [b.head[2], b.tail[2]]));
  const low = Math.min(...bones.flatMap((b) => [b.head[2], b.tail[2]]));
  const r = runResult('armature.bone_add', {
    object: rig.object.id,
    head: s.state.cursorLocation,
    length: Math.max(0.02, (top - low) / 5 || 0.2),
    space: 'WORLD',
  });
  const name = (r?.result as { bone?: string } | undefined)?.bone;
  if (name) {
    choose(s, [name]);
    // (its tip is what one goes on with)
    const now = rigOfActive(s)!.arm.bones;
    boneEditStateOf(s).ends.value = wholeJoints(now, [endKey(name, 'HEAD'), endKey(name, 'TAIL')]);
  }
}
