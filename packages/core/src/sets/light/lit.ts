import { getShots } from '../../desk/shots';
import { defaultSceneInfo } from '../../doc/film-defaults';
import type { SceneDoc } from '../../doc/scene-doc';
import { ContentHash } from '../../util/content-hash';
import { listRigs } from './rig-write';

/*
 * Whether the people of a scene have been given their light. A scene its set lights well gets no lamps, so
 * light_rig.auto leaves a mark: what the light was laid for. Another set, hour, camera or acting makes it old.
 */

const shotsOf = (doc: SceneDoc, scene: string) =>
  getShots(doc).filter((s) => s.enabled && s.camera && doc.getShotFilm(s.id).scene === scene);

function madeFor(doc: SceneDoc, scene: string): string {
  const info = doc.getFilm().scenes[scene];
  return new ContentHash()
    .value([info?.set ?? null, info?.hour ?? null, info?.mood ?? '', info?.acting?.made_from ?? null])
    .value(shotsOf(doc, scene).map((s) => [s.id, s.camera, s.frame_start, s.frame_end]))
    .digest();
}

/** Marks a scene as lit the way it is now, or as not lit. */
export function markLit(doc: SceneDoc, scene: string, lit: boolean): void {
  const { scenes } = doc.getFilm();
  const { lit: before, ...info } = scenes[scene] ?? defaultSceneInfo();
  const mark = lit ? madeFor(doc, scene) : undefined;
  if (mark !== before)
    doc.updateFilm({ scenes: { ...scenes, [scene]: mark ? { ...info, lit: mark } : info } });
}

/** AUTO: lit by itself; OLD: that was for another set, hour, camera or acting; HAND: it has rigs somebody made. */
export type SceneLit = 'AUTO' | 'OLD' | 'HAND' | null;

export function sceneLit(doc: SceneDoc, scene: string, rigs = listRigs(doc)): SceneLit {
  const mark = doc.getFilm().scenes[scene]?.lit;
  if (mark) return mark === madeFor(doc, scene) ? 'AUTO' : 'OLD';
  const shots = new Set(shotsOf(doc, scene).map((s) => s.id));
  return rigs.some((r) => r.info.scenes.includes(scene) || r.info.shots.some((s) => shots.has(s)))
    ? 'HAND'
    : null;
}
