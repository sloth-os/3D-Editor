import type { RefObject } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { isDeskRuntime } from '../app/runtime';

/*
 * Strips of tabs that scroll sideways when they do not fit: the workspaces, the area under the viewport
 * and the right column. The strip needs the class `tab-strip` (styles.css), which hides its scroll bar
 * and fades out the end behind which there are more tabs.
 */

/** Says at which ends of a strip there is more (styles.css fades them out). */
function markEnds(el: HTMLElement): void {
  const left = el.scrollLeft > 1;
  const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  el.dataset.more = left && right ? 'both' : left ? 'left' : right ? 'right' : 'none';
}

/**
 * Makes the strip `ref` scroll: the chosen tab (`chosen`, its key in `data-tab`) is brought into view
 * when it changes, the wheel scrolls sideways, and `data-more` says at which ends there is more.
 */
export function useTabStrip(ref: RefObject<HTMLElement>, chosen: string): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || isDeskRuntime()) return;
    const update = () => markEnds(el);
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || el.scrollWidth <= el.clientWidth) return;
      // a wheel that only turns up and down moves the strip along; a trackpad's own direction stays
      const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      el.scrollLeft += e.deltaMode === 1 ? by * 16 : by;
      e.preventDefault();
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    sizes?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      el.removeEventListener('wheel', onWheel);
      sizes?.disconnect();
    };
  }, [ref]);
  useEffect(() => {
    const el = ref.current;
    if (!el || isDeskRuntime()) return;
    const tab = [...el.children].find((c) => (c as HTMLElement).dataset?.tab === chosen);
    tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    markEnds(el);
  }, [ref, chosen]);
}

/** The tabs of a column's panels: a tablist whose arrow keys move along it. */
export function TabStrip(p: {
  label: string;
  tabs: readonly { id: string; label: string }[];
  chosen: string;
  onChoose: (id: string) => void;
  /** Test ids of the tabs: this and the tab's id. */
  testIdPrefix: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useTabStrip(ref, p.chosen);
  const onKeyDown = (e: KeyboardEvent) => {
    const at = p.tabs.findIndex((t) => t.id === p.chosen);
    const n = p.tabs.length;
    const to =
      e.key === 'ArrowRight'
        ? (at + 1) % n
        : e.key === 'ArrowLeft'
          ? (at + n - 1) % n
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : -1;
    if (to < 0) return;
    // (the arrow keys move the current frame elsewhere)
    e.preventDefault();
    e.stopPropagation();
    p.onChoose(p.tabs[to].id);
    (ref.current?.children[to] as HTMLElement | undefined)?.focus();
  };
  return (
    <div class="area-header tab-strip" role="tablist" aria-label={p.label} ref={ref} onKeyDown={onKeyDown}>
      {p.tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === p.chosen}
          tabIndex={t.id === p.chosen ? 0 : -1}
          class={`menu-button ${t.id === p.chosen ? 'open' : ''}`}
          data-tab={t.id}
          data-testid={`${p.testIdPrefix}${t.id}`}
          onClick={() => p.onChoose(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
