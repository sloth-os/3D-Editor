import type { LookSettings } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { shotScene } from '../eval/shot-scene';
import { MAX_SHADOW_LAMPS } from '../render/film-shadows';

/*
 * What makes the frames of a shot slow, and what of its look cannot be seen: read from the document alone,
 * without drawing anything.
 */

export interface ShotEffort {
  /** Lamps whose shadows are drawn: a point or area light looks to six sides. */
  shadow_lamps: number;
  /** Objects of the shot (without the copies of scattered ones). */
  objects: number;
  /** What costs time, and what to do about it; empty when nothing stands out. */
  slow: string[];
  /** Settings that do nothing here, and why. */
  without_effect: string[];
}

/** So many lamps with six sides, and so many objects, are worth a word. */
const MANY_LAMPS = 4;
const MANY_OBJECTS = 3000;

export function shotEffort(doc: SceneDoc, shotId: string, look: LookSettings): ShotEffort {
  const view = shotScene(doc, shotId);
  const render = doc.getRender();
  const shadows = render.use_shadows !== false;
  const world = view ? view.world(doc.getWorld()) : doc.getWorld();
  let sides = 0;
  let narrow = 0;
  let suns = 0;
  let objects = 0;
  let own = 0;
  let glowing = 0;
  const glows = new Map<string, boolean>();
  for (const o of doc.listObjects()) {
    const hidden = view?.hides(o) || (view?.hidden(o) ?? o.hide_render);
    if (hidden) continue;
    objects++;
    if (o.type === 'LIGHT' && o.data) {
      const light = doc.getLight(o.data);
      const l = light && (view ? view.light(o.id, light) : light);
      if (!l || !(l.energy > 0) || !l.use_shadow || !shadows) continue;
      if (l.type === 'SUN') suns++;
      else if (l.type === 'SPOT') narrow++;
      else sides++;
      if ((l.beam ?? 0) > 0) own++;
    } else if (o.type === 'MESH')
      for (const id of view ? view.slots(o) : o.material_slots) {
        if (!id) continue;
        if (!glows.has(id)) {
          const m = doc.getMaterial(id);
          glows.set(id, !!m && m.emission_strength > 0 && Math.max(...m.emission_color.slice(0, 3)) > 0);
        }
        if (glows.get(id)) {
          glowing++;
          break;
        }
      }
  }
  // (the sun of a sky is over the horizon)
  if (shadows && world.environment === 'SKY' && world.sun_intensity > 0 && world.sun_elevation > 0) suns++;
  const slow: string[] = [];
  const idle: string[] = [];
  if (sides >= MANY_LAMPS)
    slow.push(
      `${sides} point and area lights throw shadows, and each looks to six sides: give those that only fill ` +
        'use_shadow: false (light.properties_set)' +
        (sides + narrow > MAX_SHADOW_LAMPS ? `; only the first ${MAX_SHADOW_LAMPS} throw any` : ''),
    );
  if (objects >= MANY_OBJECTS)
    slow.push(
      `${objects} objects are part of it: hide what the camera never sees (film.shot {hide}), or give the shot its own set`,
    );
  if (look.toon >= 2) slow.push('steps of light (toon) add up to about a sixth');
  if (look.outline > 0) slow.push('ink lines (outline) add up to about a sixth');
  if (look.shafts > 0 || own) slow.push('light in the air (shafts, beam) adds up to about a fifth');
  if (look.shafts > 0 && !(sides + narrow + suns))
    idle.push(
      shadows
        ? 'shafts: no sun and no lamp with shadows shines here, and only those throw beams'
        : 'shafts: the render settings have use_shadows: false, and only light with shadows throws beams',
    );
  // (they light what is around them as part of the light that comes back)
  if (glowing && !(sides + narrow + suns) && (look.sky_shade === 0 || !shadows))
    idle.push(
      `glowing materials (${glowing} object${glowing > 1 ? 's' : ''}) light nothing around them: put a lamp in them (object.light_add)`,
    );
  return { shadow_lamps: sides + narrow, objects, slow, without_effect: idle };
}
