import { ROOT_COLLECTION_ID, type ObjectData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { normalizeParticleSettings } from '../instancing/settings';
import { crowdOf } from '../fx/crowd/data';
import { isEmitterSystem } from '../fx/settings';
import { storedEmitterSettings } from '../fx/tracks';
import { frameInput } from './frame-input';
import type { ShotScene } from './shot-scene';
import { modifierDependencies } from '../modifiers/registry';

/*
 * What is drawn of objects that are not seen themselves. A collection instance, a scatter, an emitter that lets leaves
 * fall and a crowd draw copies of other objects, which are often hidden or belong to another set. Of all that a shot
 * leaves out (eval/shot-scene.ts) these alone need their geometry, and what the modifiers of a surface that something
 * is strewn over read: the instancer builds that surface once more, without what bends it (instancing/expand.ts).
 */

/** What an object draws copies of, or reads to place them, by ids or names: objects, collections, and what may be either. */
interface Sources {
  objects: string[];
  collections: string[];
  things: string[];
}

function sourcesOf(o: ObjectData): Sources | null {
  const systems = Array.isArray(o.particle_systems) ? o.particle_systems : [];
  const crowd = crowdOf(o);
  if (!systems.length && !crowd && o.instance_type !== 'COLLECTION') return null;
  const out: Sources = { objects: [...(crowd?.bodies ?? [])], collections: [], things: [] };
  if (o.instance_type === 'COLLECTION' && o.instance_collection) out.collections.push(o.instance_collection);
  if (systems.length && Array.isArray(o.modifiers))
    out.objects.push(...o.modifiers.flatMap(modifierDependencies));
  for (const p of systems) {
    if (!p || typeof p !== 'object') continue;
    if (isEmitterSystem(p)) {
      const { settings } = storedEmitterSettings(p);
      if (settings.draw === 'OBJECTS') out.things.push(...settings.objects);
      if (settings.mesh_of) out.objects.push(settings.mesh_of);
      continue;
    }
    const { settings } = normalizeParticleSettings(p.settings);
    if (settings.instance_type === 'OBJECT' && settings.instance_object)
      out.objects.push(settings.instance_object);
    if (settings.instance_type === 'COLLECTION' && settings.instance_collection)
      out.collections.push(settings.instance_collection);
  }
  return out;
}

/**
 * The objects that those of `objects` which `draws` says yes to draw copies of, and what these copy in their turn. By
 * name the first object or collection of that name is meant, as where the copies are made.
 */
export function copiedObjects(
  doc: SceneDoc,
  objects: readonly ObjectData[],
  draws: (o: ObjectData) => boolean,
): ReadonlySet<string> {
  const copied = new Set<string>();
  const followed = new Set<string>();
  let byName: Map<string, ObjectData> | null = null;
  let byId: Map<string, ObjectData> | null = null;
  const objectOf = (ref: string): ObjectData | undefined => {
    byId ??= new Map(objects.map((o) => [o.id, o]));
    const hit = byId.get(ref);
    if (hit) return hit;
    if (!byName) {
      byName = new Map();
      for (const o of objects) if (!byName.has(o.name)) byName.set(o.name, o);
    }
    return byName.get(ref);
  };
  const collections = doc.listCollections();
  const membersOf = (ref: string): ObjectData[] => {
    const root = collections.find((c) => c.id === ref) ?? collections.find((c) => c.name === ref);
    if (!root || root.id === ROOT_COLLECTION_ID || followed.has(root.id)) return [];
    const inside = new Set([root.id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const c of collections) {
        if (!c.parent || !inside.has(c.parent) || inside.has(c.id)) continue;
        inside.add(c.id);
        grew = true;
      }
    }
    followed.add(root.id);
    return objects.filter((o) => inside.has(o.collection));
  };
  const todo = objects.filter(draws);
  for (let o = todo.pop(); o; o = todo.pop()) {
    const from = sourcesOf(o);
    if (!from) continue;
    const found = [
      ...from.objects.map(objectOf),
      ...from.collections.flatMap(membersOf),
      ...from.things.flatMap((ref) => objectOf(ref) ?? membersOf(ref)),
    ];
    for (const c of found) {
      if (!c || copied.has(c.id)) continue;
      copied.add(c.id);
      todo.push(c);
    }
  }
  return copied;
}

/** By state of a document and shot: the same for every frame of a shot. */
const known = new WeakMap<object, Map<string, ReadonlySet<string>>>();

/** What of all that shot `shotId` leaves out is still drawn, as copies by something that is seen. */
export function copiedInShot(doc: SceneDoc, shotId: string, view: ShotScene): ReadonlySet<string> {
  const input = frameInput(doc);
  let shots = known.get(input);
  if (!shots) known.set(input, (shots = new Map()));
  let copied = shots.get(shotId);
  if (!copied) shots.set(shotId, (copied = copiedObjects(doc, input.raw, (o) => !view.hides(o))));
  return copied;
}
