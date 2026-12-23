import { computed, type ReadonlySignal } from '@preact/signals';
import { isDeskRuntime } from '../app/runtime';
import type { ProjectSession } from '../project/session';
import { sequencePlaying } from '../ui/director/playback';

/*
 * The frame at which panels show values. While the timeline or the cut plays it rests on the frame at
 * which that began, so that playing draws the viewport and the current frame's line and no panel (as
 * Blender leaves its Properties editor alone by default); it follows the current frame otherwise.
 * What a panel does on a click is done at the real current frame (`s.state.frame`).
 *
 * The embedded desk's panels follow every frame.
 */

type Shown = Pick<ProjectSession, 'state' | 'view'>;

const shown = new WeakMap<Shown['state'], ReadonlySignal<number>>();

/** The frame a panel shows its values at (reading it subscribes the component). */
export function shownFrame(s: Shown): number {
  let frame = shown.get(s.state);
  if (!frame) {
    // it is computed anew when playing starts and stops, not with the frames played in between
    frame = computed(() =>
      !isDeskRuntime() && (s.view.playing.value || s.view.filmPlaying.value || sequencePlaying.value)
        ? s.state.$frame.peek()
        : s.state.$frame.value,
    );
    shown.set(s.state, frame);
  }
  return frame.value;
}
