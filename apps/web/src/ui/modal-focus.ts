import type { RefObject } from 'preact';
import { useLayoutEffect } from 'preact/hooks';

/** What the keyboard reaches in a window: its enabled controls, links and other tab stops. */
const TAB_STOPS =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * The keyboard focus of one of the modal windows (`box`, focusable with tabIndex -1): the
 * window takes the focus when it opens; Tab and Shift+Tab go round its own controls, from the window
 * itself and from anywhere behind it too, never to the page behind it; when it closes the focus goes
 * back to what had it, if that is still there. While `active` says no
 * (another layer is over the window: the closed desk's panel) Tab is left alone.
 */
export function useModalFocus(box: RefObject<HTMLElement>, active: () => boolean = () => true): void {
  useLayoutEffect(() => {
    const had = document.activeElement;
    const opener = had instanceof HTMLElement && had !== document.body ? had : null;
    // (a field that has it already keeps it)
    if (!box.current?.contains(had)) box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      const el = box.current;
      if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey || !el || !active()) return;
      const stops = [...el.querySelectorAll<HTMLElement>(TAB_STOPS)];
      if (!stops.length) return;
      const at = document.activeElement;
      const [first, last] = [stops[0], stops[stops.length - 1]];
      const inside = at instanceof Node && at !== el && el.contains(at);
      if (!inside || at === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
}
