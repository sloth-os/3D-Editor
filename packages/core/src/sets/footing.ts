import type { SceneDoc } from '../doc/scene-doc';
import { DeskScene } from '../desk/layout';
import type { GroundUnder } from '../desk/characters/tread';
import { isFilm, underFoot } from './space';

/**
 * What the sets of a film put under the feet of people at a frame; undefined where there is nothing to look up: on the
 * desk, and in a film without sets.
 */
export function filmGround(doc: SceneDoc, frame: number): GroundUnder | undefined {
  if (!isFilm(doc)) return undefined;
  const space = new DeskScene(doc, { physics: false }).setSpace(Math.round(frame));
  return space ? underFoot(space) : undefined;
}
