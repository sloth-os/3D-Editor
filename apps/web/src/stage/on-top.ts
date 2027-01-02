import {
  bonesOfClips,
  fixedBones,
  fixesOf,
  fixName,
  momentOf,
  poseAt,
  type BoneChannels,
  type ObjectData,
  type PoseFix,
} from '@3d-editor/core';
import { toast } from '../app/store';
import { run } from '../editor/editor';
import { sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { chosenFix } from '../ui/time/fixes';
import { runPins } from '../ui/time/pins';
import { poseStateOf } from './pose-state';

/*
 * Corrections on top of motion while posing (docs/film-interface.md, "Corrections"): whether a change of the pose
 * goes into one, into which, and what the keys of Pose Mode do then.
 */

const played = new WeakMap<object, { revision: number; arm: string; bones: ReadonlySet<string> }>();

/** The bones that clips move: a key there would hide them at every frame. */
function clipBones(s: ProjectSession, arm: ObjectData): ReadonlySet<string> {
  const revision = sceneRevisionOf(s).peek();
  const had = played.get(s.view);
  if (had?.revision === revision && had.arm === arm.id) return had.bones;
  const bones = bonesOfClips(s.doc, arm);
  played.set(s.view, { revision, arm: arm.id, bones });
  return bones;
}

/**
 * Whether a change of these bones lies on top of the motion: as somebody chose for this figure, else where clips
 * move some of them.
 */
export function isOnTop(s: ProjectSession, arm: ObjectData, bones: readonly string[]): boolean {
  const told = poseStateOf(s).onTop.value;
  if (told?.arm === arm.id) return told.on;
  const by = clipBones(s, arm);
  return by.size > 0 && bones.some((b) => by.has(b));
}

/** The corrections of a figure that count at a frame. */
export const fixesAt = (arm: ObjectData | null | undefined, frame: number): PoseFix[] =>
  fixesOf(arm).filter((f) => f.from <= frame && frame <= f.until && !f.mute && f.amount !== 0);

/** The one a change goes into: the chosen one, as long as it counts at this frame. */
export function fixAtHand(s: ProjectSession, arm: ObjectData, frame: number): PoseFix | null {
  const ref = chosenFix(s).value;
  return (ref?.arm === arm.id && fixesAt(arm, frame).find((f) => f.name === ref.name)) || null;
}

const isSetAt = (f: PoseFix, frame: number): boolean => f.keys.some((k) => Math.abs(k.frame - frame) < 1e-3);

/**
 * Where a change at a frame goes: into the correction at hand, at all its frames as long as it is the same all
 * through, else into a new one.
 */
export function intoFix(s: ProjectSession, arm: ObjectData, frame: number, named: () => string) {
  const had = fixAtHand(s, arm, frame);
  const name = had?.name ?? named();
  chosenFix(s).value = { arm: arm.id, name };
  return {
    name,
    frame,
    ...(had
      ? had.keys.length === 1 && { throughout: true }
      : poseStateOf(s).moment.peek() && momentOf(s.doc, frame)),
  };
}

/** The step that lays a changed pose on top of the motion; a new correction is named after the bones that were held. */
export function layOnTop(
  s: ProjectSession,
  arm: ObjectData,
  bones: Readonly<Record<string, Partial<BoneChannels>>>,
  held: readonly string[],
  frame: number,
): { operator: 'anim.fix'; params: Record<string, unknown> } {
  const into = intoFix(s, arm, frame, () => fixName(arm, held.length ? held : Object.keys(bones)));
  return { operator: 'anim.fix', params: { object: arm.id, ...into, bones } };
}

/** I, and 'Set here': from now on the correction at hand can be changed at this frame alone. */
export function setFixHere(s: ProjectSession, arm: ObjectData, frame: number): boolean {
  const fix = fixAtHand(s, arm, frame);
  if (!fix) {
    toast("Change the pose: it is kept as a correction. 'On top' off keys the pose itself");
    return false;
  }
  if (isSetAt(fix, frame)) {
    toast(`'${fix.name}' is set at frame ${frame} already`);
    return false;
  }
  return !!runPins('anim.fix', { object: arm.id, name: fix.name, frame })?.ok;
}

/** Alt+I: takes what the correction at hand was set to at this frame away. */
export function unsetFixHere(s: ProjectSession, arm: ObjectData, frame: number): boolean {
  const fix = fixAtHand(s, arm, frame);
  if (!fix || !isSetAt(fix, frame)) {
    toast(`No correction is set at frame ${frame}`);
    return false;
  }
  return run('anim.fix_remove', { object: arm.id, fixes: [fix.name], frame }, 'hotkey');
}

/** Takes back what the correction at hand does to some bones: all of it, or only how it moves, turns or sizes them. */
export function clearOnTop(
  s: ProjectSession,
  arm: ObjectData,
  bones: readonly string[],
  channel: keyof BoneChannels | 'all',
  frame: number,
): boolean {
  const fix = fixAtHand(s, arm, frame);
  const mine = fix ? fixedBones(fix).filter((b) => bones.includes(b)) : [];
  if (!fix || !mine.length) {
    toast(fix ? `'${fix.name}' does nothing to these bones` : 'No correction lies on these bones here');
    return false;
  }
  if (channel === 'all')
    return run('anim.fix_remove', { object: arm.id, fixes: [fix.name], bones: mine }, 'ui');
  const others = new Map([[arm.id, fixesOf(arm).filter((f) => f !== fix)]]);
  const shown = poseAt(s.doc, arm.id, frame);
  const without = poseAt(s.doc, arm.id, frame, { fixes: others });
  const goal = Object.fromEntries(mine.map((b) => [b, { ...shown[b], [channel]: without[b][channel] }]));
  const { operator, params } = layOnTop(s, arm, goal, mine, frame);
  return !!runPins(operator, params)?.ok;
}
