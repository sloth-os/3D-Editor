import { BLOCK_KINDS, fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { ROOT_COLLECTION_ID, type DatablockKind } from '../doc/types';
import { FIRST_CUT, findCut, keepCut, presentCut, savedCuts, type SavedCut } from '../film/other-cuts';
import { idsIn } from '../library/ids';
import { addBlock } from '../library/records';
import { some } from './bringing';
import { inTimeOf } from './scene-time';

/*
 * Cuts somebody has put aside since a state stay when the project goes back to it (docs/storage-and-sync.md "Going
 * back"), with what only they use, in the time the scene has in that state.
 */

/** The cuts `now` has put aside that `then` does not know, by name. */
export const cutsSince = (now: SceneDoc, then: SceneDoc): string[] =>
  savedCuts(now)
    .map((c) => c.name)
    .filter((name) => !findCut(then, name));

/** Puts the cuts `names` of `now` into `target`, which holds the older state. Returns what is to be told. */
export function bringCuts(now: SceneDoc, target: SceneDoc, names: readonly string[]): string[] {
  const left: string[] = [];
  const timed = inTimeOf(now, target);
  const from = timed ?? now;
  try {
    for (const name of names) {
      const was = findCut(now, name)!;
      const cut = findCut(from, name)!;
      const lost = was.shots.filter((s) => !cut.shots.some((x) => x.id === s.id));
      if (lost.length)
        left.push(
          `The cut ${name} has lost ${some(lost.map((s) => s.name))}: the scene had no time for ${lost.length > 1 ? 'them' : 'it'} in that state`,
        );
      if (!timed)
        left.push(
          `The cut ${name} was put aside over another time of the scene: its shots may show other moments of it`,
        );
      const missing = bringUsed(from, target, cut);
      if (missing.length) left.push(`The cut ${name} shows ${some(missing)}, which that state does not have`);
      keepCut(target, { ...cut, name: freeName(target, name, left) });
    }
  } finally {
    if (timed && timed !== now) timed.destroy();
  }
  return left;
}

/** A name for a cut beside the one in the film and those put aside. */
function freeName(target: SceneDoc, name: string, left: string[]): string {
  const taken = (n: string): boolean =>
    n.toLowerCase() === presentCut(target).toLowerCase() || !!findCut(target, n);
  if (!taken(name)) return name;
  let free = `${name} (later)`;
  for (let i = 2; taken(free); i++) free = `${name} (later ${i})`;
  left.push(
    `The cut ${name === FIRST_CUT ? `${name}, as it was before going back,` : name} is called ${free} now: the one in the film has its name`,
  );
  return free;
}

/**
 * Adds what a cut uses and `target` does not have: its cameras, sounds, pictures, typefaces. People and things are the
 * scene's; the names of those that are missing are returned.
 */
function bringUsed(from: SceneDoc, target: SceneDoc, cut: SavedCut): string[] {
  const kinds = new Map<string, DatablockKind>();
  for (const k of BLOCK_KINDS) for (const id of from.map(k).keys()) kinds.set(id, k);
  const missing = new Set<string>();
  const parts = [cut.shots, cut.shot_film, cut.strips, cut.sound_design];
  // grows while it is walked
  const all = idsIn(parts, kinds);
  for (const id of all) {
    const kind = kinds.get(id)!;
    if (target.has(kind, id) || kind === 'strips' || kind === 'markers' || kind === 'collections') continue;
    const o = kind === 'objects' ? from.getObject(id)! : null;
    if (o && o.type !== 'CAMERA') {
      missing.add(o.name);
      continue;
    }
    const record = from.readRecord(kind, id)!;
    if (o) {
      const has = (x: string | null | undefined): boolean => !x || target.has('objects', x);
      for (const x of [o.parent, ...o.constraints.map((c) => c.target)])
        if (x && !has(x)) missing.add(from.getObject(x)?.name ?? x);
      record.constraints = o.constraints.filter((c) => has(c.target));
      if (!target.getCollection(o.collection)) record.collection = ROOT_COLLECTION_ID;
      if (!has(o.parent)) record.parent = null;
      if (o.data) all.add(o.data);
    } else idsIn(record, kinds, all);
    addBlock(target, kind, id, record);
    if (o && !target.getObject(id)!.parent && o.parent) target.setWorldMatrix(id, from.worldMatrix(id));
    for (const c of from.listFCurves(id)) target.setFCurve(c);
    for (const d of from.listDrivers(id)) if (!target.getDriver(fcurveKey(d))) target.setDriver(d);
  }
  return [...missing];
}
