import { computed, type ReadonlySignal } from '@preact/signals';
import { filmStrips, filmTimeline, type FilmStrip, type FilmTimeline, type SceneDoc } from '@3d-editor/core';
import { filmRevisionOf, type Revisions } from '../project/revisions';

/* The film of an open project as the interface reads it: laid out once for each change of the film. */

export interface CutState {
  film: FilmTimeline;
  /** Every strip with its place, muted ones too, in drawing order. */
  strips: FilmStrip[];
  /** Whether anything of it sounds. */
  sounds: boolean;
  /** The scene's range, for playing the timeline. */
  range: readonly [number, number];
}

type Filmed = Revisions & { doc: SceneDoc };
const cuts = new WeakMap<Filmed, ReadonlySignal<CutState>>();

export function cutOf(s: Filmed): ReadonlySignal<CutState> {
  let cut = cuts.get(s);
  if (!cut) {
    cut = computed(() => {
      void filmRevisionOf(s).value;
      const film = filmTimeline(s.doc);
      const strips = filmStrips(s.doc, film, { muted: true });
      const scene = s.doc.getScene();
      return {
        film,
        strips,
        sounds: strips.some((x) => x.strip.type === 'SOUND' && !x.strip.mute && x.strip.sound),
        range: [scene.frame_start, scene.frame_end],
      };
    });
    cuts.set(s, cut);
  }
  return cut;
}
