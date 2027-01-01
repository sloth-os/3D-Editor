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

/** The objects themselves and everything their world matrices and poses are read from. */
export function readBy(doc: SceneDoc, ids: Iterable<string>): Set<string> {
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
    for (const b of Object.values(o.pose?.bones ?? {}))
      if (b.constraints?.length) strings(b.constraints, named);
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
