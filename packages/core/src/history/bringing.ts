import { LOOK_POINT_PROP } from '../character/face-actions';
import { BLOCK_KINDS, fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { DatablockKind } from '../doc/types';
import { idsIn } from '../library/ids';
import type { Thing } from '../library/kinds';
import { addBlock, sameFields } from '../library/records';
import { Holdings, listThings } from '../library/things';

/*
 * Datablocks of an older state of a project, put into a copy of it as it is now: what a thing needs to be there, and
 * what is told of it. Things (take-thing.ts), the keys of a shot (take-keys.ts) and shots (take.ts) come back with it.
 */

/** What an answer tells of what came back. */
export interface Told {
  /** What was put back, by name. */
  taken: string[];
  /** What was there and had to go. */
  removed: string[];
  /** What could not come back, or is still otherwise, in words. */
  left: string[];
  /** Approved shots whose approval or contents go with it. */
  approved: string[];
}

export const told = (): Told => ({ taken: [], removed: [], left: [], approved: [] });

/** Makes a document of its stored state (SceneDoc.fromUpdate). */
export type Open = (update: Uint8Array) => SceneDoc;

/** More names than this are counted. */
const NAMES = 8;
export const some = (names: readonly string[]): string =>
  names.length > NAMES
    ? `${names.slice(0, NAMES).join(', ')} and ${names.length - NAMES} more`
    : names.join(', ');

/** Puts datablocks of an older state into a copy of the document. */
export class Bringing {
  readonly kinds = new Map<string, DatablockKind>();
  readonly then: Holdings;
  readonly things: Thing[];
  /** Whose part an object is, of the things of the older state. */
  private readonly owner = new Map<string, string>();

  constructor(
    readonly doc: SceneDoc,
    readonly old: SceneDoc,
    readonly open: Open,
  ) {
    for (const k of BLOCK_KINDS) for (const id of old.map(k).keys()) this.kinds.set(id, k);
    this.then = new Holdings(old);
    this.things = listThings(old, this.then);
  }

  /** The thing an object of the older state is a part of: a person, a set, else the topmost object it hangs from. */
  ownerOf(id: string): string {
    if (!this.owner.size)
      for (const t of this.things)
        if (t.kind === 'CHARACTER' || t.kind === 'EFFECT')
          for (const o of this.then.family(t.id)) if (!this.owner.has(o.id)) this.owner.set(o.id, t.id);
    return this.owner.get(id) ?? this.then.top(id);
  }

  record(id: string): Record<string, unknown> {
    return this.old.readRecord(this.kinds.get(id)!, id)!;
  }

  has(id: string): boolean {
    const k = this.kinds.get(id);
    return !!k && this.doc.has(k, id);
  }

  /** Datablocks these name that are no objects, and the objects that are only there for them. */
  withNeeds(ids: Iterable<string>): Set<string> {
    const out = new Set<string>();
    for (const id of ids) if (this.kinds.has(id)) out.add(id);
    const mine = new Set([...out].map((id) => this.ownerOf(id)));
    // grows while it is walked
    for (const id of out)
      for (const other of idsIn(this.record(id), this.kinds)) {
        if (out.has(other)) continue;
        if (this.kinds.get(other) !== 'objects') out.add(other);
        else if (mine.has(this.ownerOf(other)) || this.helps(other)) out.add(other);
      }
    return out;
  }

  /** A point somebody looks at, or an empty or a way that is nothing by itself. */
  private helps(id: string): boolean {
    const o = this.then.byId.get(id)!;
    return (
      (o.type === 'EMPTY' || o.type === 'CURVE') &&
      (typeof o.custom_props[LOOK_POINT_PROP] === 'string' ||
        (!o.parent && !this.things.some((t) => t.id === id && t.kind !== 'OBJECT')))
    );
  }

  /** Adds what the document does not have; the names of the objects that came. */
  addMissing(ids: Iterable<string>, curves: boolean): string[] {
    const names: string[] = [];
    const all = [...ids].filter((id) => !this.has(id));
    for (const kind of BLOCK_KINDS)
      for (const id of all) {
        if (this.kinds.get(id) !== kind) continue;
        addBlock(this.doc, kind, id, this.record(id));
        if (kind === 'objects') names.push(this.then.byId.get(id)!.name);
      }
    if (curves) for (const id of all) this.curves(id);
    return names;
  }

  /** Gives a datablock the curves and drivers it had, and no others. */
  curves(id: string): void {
    const had = this.old.listFCurves(id);
    const keys = new Set(had.map(fcurveKey));
    for (const c of this.doc.listFCurves(id))
      if (!keys.has(fcurveKey(c))) this.doc.removeFCurve(fcurveKey(c));
    for (const c of had) if (!sameFields(this.doc.getFCurve(fcurveKey(c)), c)) this.doc.setFCurve(c);
    const drivers = this.old.listDrivers(id);
    const driven = new Set(drivers.map(fcurveKey));
    for (const d of this.doc.listDrivers(id))
      if (!driven.has(fcurveKey(d))) this.doc.removeDriver(fcurveKey(d));
    for (const d of drivers) if (!sameFields(this.doc.getDriver(fcurveKey(d)), d)) this.doc.setDriver(d);
  }
}
