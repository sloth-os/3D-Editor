import { tracksOf, type ActionData, type ObjectData } from '@3d-editor/core';
import { toast } from '../../app/store';
import { run } from '../../editor/editor';
import type { ProjectSession } from '../../project/session';
import { NEW_TRACK, keysOverClip } from './model';
import { clipStateOf } from './state';

/** A name no track of an object has. */
function freeTrackName(o: ObjectData, name: string): string {
  const taken = new Set(tracksOf(o).map((t) => t.name));
  let free = name;
  for (let i = 2; taken.has(free); i++) free = `${name} ${i}`;
  return free;
}

/**
 * Puts a clip on an object at a frame: on a track, on a new one, or (null) where there is room. Keys that
 * would hide it become a clip below it: what a person places shows. The strip is chosen afterwards.
 */
export function placeClip(
  s: ProjectSession,
  object: ObjectData,
  clip: ActionData,
  frame: number,
  track: string | null = null,
): boolean {
  const before = new Set(tracksOf(object).flatMap((t) => t.strips.map((x) => x.id)));
  const under = keysOverClip(s.doc, object, clip);
  const done = run(
    'nla.strip_add',
    {
      object: object.id,
      action: clip.id,
      frame,
      ...(track === NEW_TRACK ? { track: freeTrackName(object, clip.name) } : track ? { track } : {}),
      own_keys: under ? 'PUSH_DOWN' : 'KEEP',
    },
    'ui',
  );
  if (!done) return false;
  const now = s.doc.getObject(object.id);
  const added = now
    ? tracksOf(now).flatMap((t) => t.strips.filter((x) => !before.has(x.id) && x.action === clip.id))
    : [];
  if (added.length) clipStateOf(s).chosen.value = { object: object.id, ids: [added[added.length - 1].id] };
  toast(
    `'${clip.name}' plays on ${object.name} from frame ${Math.round(frame)}${
      under ? '; the keys it would lie under are now a clip below it' : ''
    }`,
  );
  return true;
}
