import { dialog } from '../app/store';
import { hoveredArea, paletteOpen, popupMenu, viewport } from '../editor/editor';
import type { ProjectSession } from '../project/session';
import type { Transport } from './transport';

/*
 * The keys of the film while the viewport shows it: J K L, the arrows by frames and cuts, Home and End.
 * They are asked before the editor's own keys, which they replace there (docs/film-interface.md).
 */

const typing = (e: KeyboardEvent): boolean => {
  const el = e.target as HTMLElement | null;
  return !!el?.closest?.('input, textarea, select, [contenteditable]');
};

/** What a key does to the film; false when it is none of these. */
export function filmKey(t: Transport, e: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean {
  switch (e.key) {
    case 'j':
    case 'J':
      t.shuttle(-1);
      return true;
    case 'k':
    case 'K':
      t.pause();
      return true;
    case 'l':
    case 'L':
      t.shuttle(1);
      return true;
    case 'ArrowLeft':
    case 'ArrowRight': {
      t.pause();
      t.scrub(t.frame.peek() + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
      return true;
    }
    case 'ArrowUp':
    case 'ArrowDown':
      t.toCut(e.key === 'ArrowUp' ? -1 : 1);
      return true;
    case 'Home':
      t.seek(0);
      return true;
    case 'End':
      t.seek(Infinity);
      return true;
    default:
      return false;
  }
}

export function filmKeys(s: ProjectSession, t: Transport): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!s.view.filmPicture.peek() || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
    if (dialog.peek() || paletteOpen.peek() || popupMenu.peek() || viewport.interaction?.modal) return;
    const el = e.target as HTMLElement | null;
    // an open menu has the keys; a menu's button only when the keyboard went to it, not after a click
    if (el?.closest?.('[role=menu], [aria-haspopup=menu]:focus-visible')) return;
    if (hoveredArea.peek() === 'other' && el?.closest?.('[role=tree]')) return;
    if (!filmKey(t, e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener('keydown', onKey, true);
  return () => window.removeEventListener('keydown', onKey, true);
}
