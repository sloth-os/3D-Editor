import { driverReads } from '../desk/units/drivers';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { frameInput } from './frame-input';

/*
 * What an object's place and pose are read from: its parents, the targets of its constraints and of those of
 * its bones, what its drivers read, the water it floats on, and what these are read from in turn. Whoever asks
 * for the movement of one figure at many frames evaluates these objects alone (FrameStateOptions.within).
 */

/** Strings anywhere in a value: constraints name their targets in fields of many names. */
function strings(v: unknown, out: string[]): void {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
}

/** Bones that only look somewhere: where a hand or a hip is does not depend on it. */
const LOOKS = /^(?:head|neck|gaze|eye|lid|jaw)/i;

/**
 * The objects themselves and everything their world matrices and poses are read from. `bodies`: leaves out what heads
 * and eyes look at.
 */
export function readBy(doc: SceneDoc, ids: Iterable<string>, bodies = false): Set<string> {
  const input = frameInput(doc);
  const out = new Set<string>();
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop()!;
    const o: ObjectData | undefined = out.has(id) ? undefined : input.rawById.get(id);
    if (!o) continue;
    out.add(id);
    const named: string[] = [];
    if (o.parent) named.push(o.parent);
    strings(o.constraints, named);
    for (const [name, b] of Object.entries(o.pose?.bones ?? {}))
      if (b.constraints?.length && !(bodies && LOOKS.test(name))) strings(b.constraints, named);
    for (const p of o.pose?.pins ?? []) if (p.object) named.push(p.object);
    for (const d of input.drivers.get(`object:${id}`) ?? []) named.push(...driverReads(d).map((r) => r.id));
    if (o.float) {
      named.push(o.float.water);
      // what stands in the water breaks its waves
      for (const m of input.rawById.get(o.float.water)?.modifiers ?? []) strings(m.params, named);
    }
    for (const n of named) if (input.rawById.has(n)) stack.push(n);
  }
  return out;
}

const HANGS = new WeakMap<object, Map<string, boolean>>();

/**
 * Whether the place of something, or the body somebody has, is read from a thing, directly or through others (kept as
 * long as nothing changes).
 */
export function hangsOn(doc: SceneDoc, id: string, on: string): boolean {
  if (id === on) return true;
  const input = frameInput(doc);
  let known = HANGS.get(input);
  if (!known) HANGS.set(input, (known = new Map()));
  const key = `${id} ${on}`;
  let hangs = known.get(key);
  if (hangs === undefined) known.set(key, (hangs = readBy(doc, [id], true).has(on)));
  return hangs;
}
