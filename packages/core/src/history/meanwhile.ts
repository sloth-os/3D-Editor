import type * as Y from 'yjs';
import { BLOCK_KINDS, CURVE_MAPS, SETTINGS_KINDS, SHOT_FILM_MAP, type SceneDoc } from '../doc/scene-doc';
import { idsIn } from '../library/ids';
import type { DocPatch } from './patch';

/**
 * What others change in a project while something is worked out for it: whether that touches what is to be written. A
 * patch writes values as they were when it was made, a whole list of shots among them, so a change it names would be
 * lost; one of anything else stays beside it.
 */
export class Meanwhile {
  /** `<map>/<key or id>` of what was changed. */
  private readonly changed = new Set<string>();
  /** Datablocks that were deleted. */
  private readonly deleted = new Set<string>();
  private script: string;
  private readonly stops: (() => void)[] = [];

  constructor(private readonly doc: SceneDoc) {
    this.script = doc.getScript();
    for (const name of [...SETTINGS_KINDS, ...CURVE_MAPS, SHOT_FILM_MAP, ...BLOCK_KINDS] as const) {
      const map = doc.map(name) as Y.Map<unknown>;
      const note = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
        for (const e of events)
          if (e.target !== map) this.changed.add(`${name}/${e.path[0]}`);
          else
            for (const [key, { action }] of e.changes.keys) {
              this.changed.add(`${name}/${key}`);
              if (action === 'delete') this.deleted.add(key);
            }
      };
      map.observeDeep(note);
      this.stops.push(() => map.unobserveDeep(note));
    }
  }

  /** From here on. */
  start(): void {
    this.changed.clear();
    this.deleted.clear();
    this.script = this.doc.getScript();
  }

  /** Whether a patch worked out since the start would undo something of it, or builds on something that is gone. */
  meets(patch: DocPatch): boolean {
    if (patch.script !== undefined && this.doc.getScript() !== this.script) return true;
    if (!this.changed.size) return false;
    // (nothing is written into a shot that was approved meanwhile)
    for (const key of this.changed)
      if (key.startsWith(SHOT_FILM_MAP) && key.endsWith(':approved')) return true;
    for (const [name, c] of Object.entries(patch.keys))
      if ([...c.clear, ...Object.keys(c.set)].some((k) => this.changed.has(`${name}/${k}`))) return true;
    for (const [kind, records] of Object.entries(patch.blocks))
      if (Object.keys(records).some((id) => this.changed.has(`${kind}/${id}`))) return true;
    return this.deleted.size > 0 && idsIn([patch.keys, patch.blocks], this.deleted).size > 0;
  }

  stop(): void {
    for (const stop of this.stops.splice(0)) stop();
  }
}
