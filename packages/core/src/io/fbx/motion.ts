import type { Vec3 } from '../../math/types';
import type { ActionChannel } from '../../doc/film-types';
import { fitKeys } from '../../anim/keys';
import { encodeSamples } from '../../anim/nla';
import { poseBonePath } from '../../armature/edit';
import { multiply4 } from '../../math/mat4';
import { compatibleEuler } from '../gltf-skins';
import { moves, touches, trackReader, type FbxTake } from './curves';
import type { FbxScene } from './scene';
import { settleItem, type Item, type Stage } from './stage';
import { placeFrame, type LocalValues, type NodeFrame, type Placed } from './transform';

/*
 * A take of the file on the stage: every model placed as its curves say at the project's frames, and what of it moves
 * as channels with few keys.
 */

/** Values one take may make before it is cut (nine for a moving thing and frame). */
const MAX_VALUES = 40_000_000;
/** How far keys may lie from the movement: metres, radians, parts of a scale. */
const NEAR = [2e-4, (0.05 * Math.PI) / 180, 5e-4];
const PATHS = ['location', 'rotation_euler', 'scale'] as const;
const LCL = ['Lcl Translation', 'Lcl Rotation', 'Lcl Scaling'] as const;

export interface TakeFrames {
  /** Frames after the first. */
  count: number;
  /** Second of the file a frame shows. */
  time: (frame: number) => number;
}

export function framesOfTake(take: FbxTake, fps: number): TakeFrames {
  const count = Math.max(0, Math.ceil((take.end - take.start) * fps - 1e-3));
  return { count, time: (f) => Math.min(take.end, take.start + f / fps) };
}

/** Places the models of a stage at any second of a take (or as they stand without one). */
export class Player {
  private readonly readers: (((time: number) => LocalValues) | null)[];
  private readonly parents: Int32Array;
  private readonly moving: Uint8Array;
  private readonly placed: Placed[];
  private readonly index: Map<NodeFrame, number>;

  constructor(
    private readonly scene: FbxScene,
    private readonly stage: Stage,
    readonly take: FbxTake | null,
  ) {
    const { frames } = stage;
    this.index = new Map(frames.map((n, i) => [n, i]));
    this.parents = Int32Array.from(frames, (n) => (n.parent ? this.index.get(n.parent)! : -1));
    this.placed = [...stage.still];
    this.readers = frames.map((n) => {
      const id = n.object.id;
      if (!take || !LCL.some((p) => touches(take, id, p))) return null;
      const t = trackReader(take, id, LCL[0], n.translation);
      const r = trackReader(take, id, LCL[1], n.rotation, 'turn', n.order);
      const z = trackReader(take, id, LCL[2], n.scaling, 'scale');
      return (time) => ({ t: t(time) as Vec3, r: r(time) as Vec3, s: z(time) as Vec3 });
    });
    this.moving = new Uint8Array(frames.length);
    frames.forEach((_n, i) => {
      if (this.readers[i] || (this.parents[i] >= 0 && this.moving[this.parents[i]])) this.moving[i] = 1;
    });
  }

  /** Whether the take has curves for a model's place. */
  has(n: NodeFrame): boolean {
    const id = n.object.id;
    return !!this.take && LCL.some((p) => moves(this.take!, id, p));
  }

  world(n: NodeFrame): Placed {
    return this.placed[this.index.get(n)!];
  }

  /** Places the models alone. */
  place(time: number): void {
    const { frames } = this.stage;
    for (let i = 0; i < frames.length; i++) {
      if (!this.moving[i]) continue;
      const n = frames[i];
      const x = this.readers[i]?.(time) ?? { t: n.translation, r: n.rotation, s: n.scaling };
      this.placed[i] = placeFrame(n, this.parents[i] < 0 ? null : this.placed[this.parents[i]], x);
    }
  }

  /** And what stands for them here (`items`: only these, with everything above them). */
  settle(items: readonly Item[]): void {
    for (const it of items)
      settleItem(
        it,
        it.frame ? multiply4(this.scene.toWorld, this.placed[this.index.get(it.frame)!].world) : null,
      );
  }
}

/** The items whose own transform a take can change. */
function movedItems(player: Player, items: readonly Item[]): Item[] {
  const scaled = new Map<NodeFrame, boolean>();
  const scales = (n: NodeFrame | null): boolean => {
    if (!n) return false;
    let v = scaled.get(n);
    if (v === undefined) scaled.set(n, (v = moves(player.take!, n.object.id, LCL[2]) || scales(n.parent)));
    return v;
  };
  return items.filter((it) => {
    if (!it.frame || it.skin) return false;
    const until = it.parent?.frame ?? null;
    for (let n: NodeFrame | null = it.frame; n && n !== until; n = n.parent) if (player.has(n)) return true;
    return scales(it.frame.parent);
  });
}

export interface ItemMotion {
  item: Item;
  /** Location, rotation, scale: x, y, z of each at every frame. */
  values: Float64Array[];
  held: boolean;
}

/** What moves in a take, sampled at every frame; the stage is left at the first one. */
export function motionOf(
  player: Player,
  stage: Stage,
  frames: TakeFrames,
  warn: (m: string) => void,
): { moved: ItemMotion[]; frames: TakeFrames } {
  const take = player.take!;
  const moved = movedItems(player, stage.items);
  let { count } = frames;
  if ((count + 1) * moved.length * 9 > MAX_VALUES) {
    count = Math.max(1, Math.floor(MAX_VALUES / (9 * moved.length)) - 1);
    warn(`'${take.name}' is too long to be taken whole: its first ${count} frames were`);
  }
  // the ones that need to stand right for them
  const need = new Set<Item>();
  for (const it of moved) for (let x: Item | null = it; x && !need.has(x); x = x.parent) need.add(x);
  const order = stage.items.filter((it) => need.has(it));
  // (an armature is looked at by all its bones)
  for (const it of stage.items)
    if (it.bone && need.has(it) && !need.has(it.bone.rig.item)) order.unshift(it.bone.rig.item);
  const out = moved.map((item): ItemMotion => ({
    item,
    values: Array.from({ length: 9 }, () => new Float64Array(count + 1)),
    held: stepped(take, item),
  }));
  const before: (Vec3 | null)[] = moved.map(() => null);
  for (let f = 0; f <= count; f++) {
    player.place(frames.time(f));
    player.settle(order);
    out.forEach((m, k) => {
      const { location, rotation, scale } = m.item.own;
      const turned = (before[k] = compatibleEuler(rotation, before[k]));
      [location, turned, scale].forEach((v, j) => {
        for (let c = 0; c < 3; c++) m.values[3 * j + c][f] = v[c];
      });
    });
  }
  player.place(frames.time(0));
  player.settle(order);
  return { moved: out, frames: { ...frames, count } };
}

/** All its keys hold their value until the next. */
function stepped(take: FbxTake, item: Item): boolean {
  let any = false;
  const until = item.parent?.frame ?? null;
  for (let n = item.frame; n && n !== until; n = n.parent)
    for (const l of take.layers)
      for (const p of LCL)
        for (const c of l.tracks.get(n.object.id)?.get(p)?.curves ?? []) {
          if (!c || c.times.length < 2) continue;
          any = true;
          for (let i = 0; i + 1 < c.kind.length; i++) if (c.kind[i] > 1) return false;
        }
  return any;
}

const spread = (v: Float64Array): number => {
  let [lo, hi] = [Infinity, -Infinity];
  for (const x of v) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return hi - lo;
};

/** Values of every frame as a channel: few keys, or samples where there would be nearly as many keys as frames. */
export function channelOf(
  target: 'OBJECT' | 'DATA',
  path: string,
  index: number,
  values: Float64Array,
  near: number,
  held = false,
  keysOnly = false,
): ActionChannel {
  const flat = spread(values) <= 1e-9;
  const keyframes = flat
    ? [{ frame: 1, value: values[0], interpolation: 'LINEAR' as const }]
    : fitKeys(values, 1, near, held);
  const dense = !keysOnly && !held && keyframes.length > 24 && keyframes.length > values.length / 3;
  return {
    target,
    path,
    index,
    keyframes: dense ? [] : keyframes,
    ...(dense ? { samples: encodeSamples(values) } : {}),
    extrapolation: 'CONSTANT',
  };
}

/**
 * The channels of something that moved, those that stay where they are left out; a bone also has what it holds other
 * than at rest.
 */
export function channelsOf(m: ItemMotion, keysOnly: boolean): ActionChannel[] {
  const { bone } = m.item;
  return PATHS.flatMap((path, j) => {
    const three = [0, 1, 2].map((c) => m.values[3 * j + c]);
    const rest = path === 'scale' ? 1 : 0;
    // (what moves little is seen from near)
    const near = j ? NEAR[j] : Math.min(NEAR[j], Math.max(1e-5, 1e-3 * Math.max(...three.map(spread))));
    const still = three.every((v) => spread(v) <= near * 0.1);
    if (still && (!bone || three.every((v) => Math.abs(v[0] - rest) <= near * 0.1))) return [];
    const full = bone ? poseBonePath(bone.name, path) : path;
    return three.map((v, c) =>
      channelOf('OBJECT', full, c, still ? v.slice(0, 1) : v, near, m.held, keysOnly),
    );
  });
}
