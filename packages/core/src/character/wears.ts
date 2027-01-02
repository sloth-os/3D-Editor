import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import { changeInSavedCuts } from '../film/other-cuts';

/* Where the film says which outfit somebody wears: in its scenes, its shots, and the shots of cuts put aside. */

/** The scenes of the script and the shots that say a character wears an outfit. */
export function whereWorn(doc: SceneDoc, actor: string, name: string): { scenes: string[]; shots: string[] } {
  return {
    scenes: Object.entries(doc.getFilm().scenes).flatMap(([n, s]) => (s.wears?.[actor] === name ? [n] : [])),
    shots: getShots(doc).flatMap((s) => (doc.getShotFilm(s.id).wears?.[actor] === name ? [s.id] : [])),
  };
}

/** Writes another name, or nothing any more, wherever the film says that `from` is worn. */
export function rewear(doc: SceneDoc, actor: string, from: string, to: string | null): void {
  const at = whereWorn(doc, actor, from);
  const other = (wears: Readonly<Record<string, string>> | undefined): Record<string, string> => {
    const { [actor]: _was, ...rest } = wears ?? {};
    return to === null ? rest : { ...rest, [actor]: to };
  };
  doc.transact(() => {
    if (at.scenes.length) {
      const scenes = { ...doc.getFilm().scenes };
      for (const n of at.scenes) scenes[n] = { ...scenes[n], wears: other(scenes[n].wears) };
      doc.updateFilm({ scenes });
    }
    // (upkeep: the name goes with the clothes, whatever was approved)
    for (const id of at.shots) doc.updateShotFilm(id, { wears: other(doc.getShotFilm(id).wears) }, true);
    changeInSavedCuts(doc, 'wears', (wears) => (wears[actor] === from ? other(wears) : wears));
  });
}
