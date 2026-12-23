import type { Signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DopeRow } from './dope-rows';

/**
 * The names of the Dope Sheet's rows, beside the canvas with their keys: a tree in the page, so that
 * rows can be opened, chosen and read out without the canvas. Only the rows in the picture are on the
 * page; it scrolls with the canvas (`scroll`, pixels).
 */
export function DopeNames(p: {
  rows: readonly DopeRow[];
  rowHeight: number;
  /** Height of the ruler beside it. */
  top: number;
  scroll: Signal<number>;
  onScroll: (dy: number) => void;
  chosen: (r: DopeRow) => boolean;
  onChoose: (r: DopeRow, more: boolean) => void;
  onOpen: (r: DopeRow, open: boolean) => void;
}) {
  const { rows, rowHeight: H } = p;
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const [at, setAt] = useState<string | null>(null);
  useEffect(() => {
    const el = box.current!;
    const measure = () => setHeight(el.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  // (the rows' height may have shrunk under it: then it stands at the end)
  const scroll = Math.max(0, Math.min(rows.length * H - height, p.scroll.value));
  const first = Math.floor(scroll / H);
  const shown = rows.slice(first, first + Math.ceil((height || 400) / H) + 1);
  const current = Math.max(
    0,
    rows.findIndex((r) => r.id === at),
  );

  const goTo = (i: number) => {
    const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!r) return;
    setAt(r.id);
    const y = rows.indexOf(r) * H;
    if (y < scroll) p.onScroll(y - scroll);
    else if (y + H > scroll + height) p.onScroll(y + H - scroll - height);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const r = rows[current];
    if (!r || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowDown') goTo(current + 1);
    else if (e.key === 'ArrowUp') goTo(current - 1);
    else if (e.key === 'Home') goTo(0);
    else if (e.key === 'End') goTo(rows.length - 1);
    else if (e.key === 'ArrowRight') {
      if (r.open === false) p.onOpen(r, true);
      else if (r.open) goTo(current + 1);
    } else if (e.key === 'ArrowLeft') {
      if (r.open) p.onOpen(r, false);
      else {
        // to the row it belongs to
        let i = current - 1;
        while (i > 0 && rows[i].depth >= r.depth) i--;
        goTo(i);
      }
    } else if (e.key === 'Enter' || e.key === ' ') p.onChoose(r, e.shiftKey);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // a finger drags the rows; the click after it chooses nothing
  const finger = useRef<{ y: number; moved: boolean } | null>(null);
  return (
    <div class="dope-names">
      <div style={{ height: `${p.top}px` }} class="dope-names-top" />
      <div
        ref={box}
        class="dope-tree"
        role="tree"
        aria-label="What is animated"
        aria-multiselectable="true"
        aria-activedescendant={rows.length ? `dope-row-${current}` : undefined}
        tabIndex={0}
        data-testid="dopesheet-rows"
        onKeyDown={onKeyDown}
        onWheel={(e) => {
          if (e.ctrlKey) return;
          e.preventDefault();
          p.onScroll(e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY);
        }}
        onPointerDown={(e) =>
          (finger.current = e.pointerType === 'touch' ? { y: e.clientY, moved: false } : null)
        }
        onPointerMove={(e) => {
          const f = finger.current;
          if (!f || (!f.moved && Math.abs(e.clientY - f.y) < 8)) return;
          p.onScroll(f.y - e.clientY);
          finger.current = { y: e.clientY, moved: true };
        }}
      >
        <div style={{ transform: `translateY(${first * H - scroll}px)` }}>
          {shown.map((r, k) => {
            const i = first + k;
            return (
              <div
                key={r.id}
                id={`dope-row-${i}`}
                class={`dope-name ${r.kind} ${r.muted ? 'muted' : ''} ${i === current ? 'current' : ''}`}
                role="treeitem"
                aria-level={r.depth + 1}
                aria-expanded={r.open ?? undefined}
                aria-selected={p.chosen(r)}
                data-testid={`dope-row-${r.label}`}
                title={r.driven ? `${r.label}: a driver sets it, its keys do nothing` : r.label}
                style={{ height: `${H}px`, paddingLeft: `calc(4px + ${r.depth} * var(--dope-indent))` }}
                onClick={(e) => {
                  if (finger.current?.moved) return;
                  setAt(r.id);
                  p.onChoose(r, e.shiftKey || e.ctrlKey || e.metaKey);
                }}
              >
                {r.open === null ? (
                  <span class="dope-twist" />
                ) : (
                  <span
                    class={`dope-twist ${r.open ? 'open' : ''}`}
                    data-testid={`dope-open-${r.label}`}
                    onClick={(e) => {
                      if (finger.current?.moved) return;
                      e.stopPropagation();
                      setAt(r.id);
                      p.onOpen(r, !r.open);
                    }}
                  >
                    <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true">
                      <path d="M3 1.5 7.5 5 3 8.5z" fill="currentColor" />
                    </svg>
                  </span>
                )}
                <span class="dope-label">{r.label}</span>
                {r.driven && <span class="dope-driven" aria-label="driven" />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
