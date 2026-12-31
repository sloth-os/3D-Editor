import type { Mat4 } from '../../math/types';
import { eulerFromRotation, invert4, multiply4 } from '../../math/mat4';
import { boneRestMatrix, rotationPart } from '../../armature/bone-math';
import { utf8Encode } from '../../io/bytes';
import { FbxError, looksLikeFbx, parseFbx } from '../../io/fbx/container';
import { takesOf } from '../../io/fbx/curves';
import { framesOfTake, Player } from '../../io/fbx/motion';
import { sceneOf } from '../../io/fbx/scene';
import { stageOf, type Item } from '../../io/fbx/stage';
import { base64Decode } from '../../util/json';
import { MAX_BVH_JOINTS, MAX_BVH_VALUES, type Bvh, type BvhJoint } from './bvh';
import { slotsOf } from './slots';

/*
 * The motion of an FBX file as a recording: every skeleton of it as one person, its joints from the hips down with
 * their turns at the project's frame rate, in metres and Z up.
 */

export interface FbxRecording {
  bvh: Bvh;
  take: string;
  takes: string[];
  /** Seconds of the take. */
  seconds: number;
}

const DEG = 180 / Math.PI;
/** Position, then turns about Z, Y and X, as euler angles are applied. */
const WHOLE = [0, 1, 2, 5, 4, 3];
const TURN = [5, 4, 3];

/** The bytes of an FBX file given as base64, or as its own text; null for anything else. */
export function fbxBytes(data: string): Uint8Array | null {
  const head = data.slice(0, 400);
  if (/^\s*[A-Za-z\d+/=\s]+$/.test(head)) {
    let bytes: Uint8Array;
    try {
      bytes = base64Decode(data);
    } catch {
      return null;
    }
    return looksLikeFbx(bytes) ? bytes : null;
  }
  return looksLikeFbx(utf8Encode(head)) ? utf8Encode(data) : null;
}

/** `take`: a name or a number from 1; the first that moves by default. */
export function recordingOfFbx(data: Uint8Array, fps: number, take?: string): FbxRecording {
  const s = sceneOf(parseFbx(data));
  const stage = stageOf(s, 'Skeleton', () => {});
  if (!stage.rigs.length) throw new FbxError('The file has no skeleton: nobody moves in it');
  const all = takesOf(s);
  const names = all.map((t, i) => t.name.trim() || `Take ${i + 1}`);
  const bones = stage.rigs.flatMap((r) => r.joints);
  const moving = all.map((t) => {
    const p = new Player(s, stage, t);
    return bones.some((n) => p.has(n));
  });
  if (!moving.includes(true)) throw new FbxError('No take of the file moves a skeleton');
  let at = moving.indexOf(true);
  if (take !== undefined) {
    const lower = take.trim().toLowerCase();
    at = names.findIndex((n) => n.toLowerCase() === lower);
    if (at < 0 && /^\d+$/.test(lower)) at = Number(lower) - 1;
    if (!all[at])
      throw new FbxError(`The file has no take '${take}'. Its takes are ${names.slice(0, 30).join(', ')}`);
  }
  const player = new Player(s, stage, all[at]);
  const frames = framesOfTake(all[at], fps);
  if (frames.count < 1) throw new FbxError(`The take '${names[at]}' is a single pose`);

  const joints: BvhJoint[] = [];
  const heads: (readonly [number, number, number])[] = [];
  /** For every joint its bone, and its turn at rest in the world, turned back. */
  const from: { item: Item; back: Mat4; parent: number }[] = [];
  let width = 0;
  for (const rig of stage.rigs) {
    const slots = slotsOf(rig.bones.map((b) => ({ ...b, parent: b.parent ?? null })));
    const hips = rig.bones.findIndex((b) => b.name === slots.get('hips'));
    // (what lies over the hips only carries them)
    const top = hips < 0 ? 0 : hips;
    const place = new Map<string, number>();
    rig.bones.forEach((b, i) => {
      const parent = i === top ? -1 : place.get(b.parent ?? '');
      if (parent === undefined || (i !== top && !place.size)) return;
      const rest = multiply4(rig.item.actual, boneRestMatrix(b.head, b.tail, b.roll ?? 0).matrix);
      const channels = parent < 0 ? WHOLE : TURN;
      const above = parent < 0 ? null : heads[parent];
      const head = [rest[12], rest[13], rest[14]] as const;
      place.set(b.name, joints.length);
      heads.push(head);
      joints.push({
        name: b.name,
        parent,
        offset: above ? [head[0] - above[0], head[1] - above[1], head[2] - above[2]] : [0, 0, 0],
        channels,
        first: width,
      });
      width += channels.length;
      from.push({ item: rig.boneItems[i], back: invert4(rotationPart(rest)), parent });
    });
  }
  const count = frames.count + 1;
  if (joints.length > MAX_BVH_JOINTS)
    throw new FbxError(
      `The skeletons of the file have ${joints.length} joints, more than the ${MAX_BVH_JOINTS} one motion takes`,
    );
  if (count * width > MAX_BVH_VALUES)
    throw new FbxError(`${count} frames of ${joints.length} joints are too many: cut the take into parts`);

  // only what the joints hang on has to be placed
  const need = new Set<Item>(stage.rigs.map((r) => r.item));
  for (const f of from) for (let x: Item | null = f.item; x && !need.has(x); x = x.parent) need.add(x);
  for (const r of stage.rigs) for (let x = r.item.parent; x; x = x.parent) need.add(x);
  const order = stage.items.filter((it) => need.has(it));
  const values = new Float64Array(count * width);
  const turned: Mat4[] = [];
  for (let f = 0; f < count; f++) {
    player.place(frames.time(f));
    player.settle(order);
    from.forEach(({ item, back, parent }, k) => {
      const now = multiply4(item.bone!.rig.item.actual, item.actual);
      turned[k] = multiply4(rotationPart(now), back);
      const own = parent < 0 ? turned[k] : multiply4(invert4(turned[parent]), turned[k]);
      const [x, y, z] = eulerFromRotation(own);
      const row = f * width + joints[k].first;
      if (parent < 0) values.set([now[12], now[13], now[14]], row);
      values.set([z * DEG, y * DEG, x * DEG], row + (parent < 0 ? 3 : 0));
    });
  }
  return {
    bvh: { joints, width, frames: count, frameTime: 1 / fps, values },
    take: names[at],
    takes: names,
    seconds: frames.count / fps,
  };
}
