import { workspace } from '../../app/store';
import { transportOf } from '../../playback/transport';
import type { ProjectSession } from '../../project/session';
import { showMain } from '../../ui/panels';

/** A field that opens takes the keyboard (once: one and the same function is called for a new field only). */
export const focusField = (el: HTMLElement | null): void => el?.focus();

/** Goes to a frame of the film, and shows its picture. */
export function goTo(s: ProjectSession, frame: number): void {
  s.view.filmView.value = true;
  showMain(workspace.peek(), null);
  const t = transportOf(s);
  t.pause();
  t.seek(frame);
}
