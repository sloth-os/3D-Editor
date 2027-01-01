import { evaluateFCurve } from '../anim/fcurve';
import { dataAnimType } from '../anim/nla';
import type { SceneDoc } from '../doc/scene-doc';
import type { FCurve, ObjectData } from '../doc/types';
import { frameInput, type FrameInput } from '../eval/frame-input';
import type { RenderItem } from '../eval/renderables';
import { isModifierTimeDependent } from '../modifiers/registry';

/*
 * What moves while a shot runs, by itself or with what it hangs from, and all that bends with an armature: people,
 * what they carry, carts. The film's renderer keeps what it found about the things that stand still from picture to
 * picture, and leaves small things that move out of its widest maps (film-sky-shade.ts). So the answer has to be
 * the same at every frame of a shot: it is read from the document, and only from what happens between the
 * shot's first frame and its last. What is moved in another shot stands still in this one.
 *
 * A picture depends on the answer a little, so its key counts it (film/picture-key.ts). Every new kind of movement
 * has to be named here: what moves and is taken for still is drawn anew into all maps at every frame.
 *
 * Trees in the wind (`breezeOf`, instancing/sway.ts) are not among them: only the camera sees their leaves stir,
 * and the maps see them upright at every frame.
 */

/** Places between the ends of a shot a curve is looked at, besides its keys. */
const LOOKS = 12;
const DEEPEST = 64;

/** Whether a curve has more than one value: from frame a to b, or at any time. */
function turns(input: FrameInput, curve: FCurve, span?: readonly [number, number]): boolean {
  const keys = input.keys(curve);
  if (!span) return keys.length > 1 || !!curve.modifiers?.length;
  const [a, b] = span;
  const first = evaluateFCurve(curve, a, keys) ?? 0;
  const other = (f: number) =>
    Math.abs((evaluateFCurve(curve, f, keys) ?? 0) - first) > 1e-9 * (1 + Math.abs(first));
  for (let i = LOOKS; i > 0; i--) if (other(a + ((b - a) * i) / LOOKS)) return true;
  return keys.some((k) => k.frame > a && k.frame < b && other(k.frame));
}

/** What was found for a state of the document, by the frames asked for. */
const FOUND = new WeakMap<FrameInput, Map<string, Map<string, boolean>>>();

/** Tells which things move between two frames of the scene (without them: at any time of the film). */
export function movers(doc: SceneDoc, span?: readonly [number, number]): (item: RenderItem) => boolean {
  const input = frameInput(doc);
  let spans = FOUND.get(input);
  if (!spans) FOUND.set(input, (spans = new Map()));
  const name = span ? span.join(':') : '';
  let known = spans.get(name);
  if (!known) spans.set(name, (known = new Map()));
  const found = known;

  const keyed = (key: string): boolean =>
    !!input.drivers.get(key)?.length || !!input.curves.get(key)?.some((c) => turns(input, c, span));
  const plays = (o: ObjectData): boolean =>
    !!o.nla_tracks?.some(
      (t) =>
        !t.mute &&
        t.strips.some((s) => !s.mute && (!span || (s.frame_start < span[1] && s.frame_end > span[0]))),
    );
  const byItself = (o: ObjectData): boolean => {
    const data = o.data ? dataAnimType(o.type) : null;
    return (
      !!o.rigid_body ||
      !!o.float ||
      !!o.crowd ||
      !!o.swarm ||
      !!o.constraints?.length ||
      o.modifiers.some((m) => m.type === 'ARMATURE' || isModifierTimeDependent(m)) ||
      plays(o) ||
      keyed(`object:${o.id}`) ||
      (!!data && keyed(`${data}:${o.data}`))
    );
  };
  const moves = (id: string, depth = 0): boolean => {
    const old = found.get(id);
    if (old !== undefined) return old;
    const o = input.rawById.get(id);
    const does =
      !!o &&
      (byItself(o) ||
        (!!o.parent && depth < DEEPEST && (o.parent_type === 'BONE' || moves(o.parent, depth + 1))));
    found.set(id, does);
    return does;
  };
  return (item) => !!item.particle || moves(item.object.id) || moves(item.ownerId);
}
