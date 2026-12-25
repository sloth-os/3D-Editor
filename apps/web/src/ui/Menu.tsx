import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { run, registry, canRun, popupMenu, paletteOpen } from '../editor/editor';
import { availableItems, menuByName, type MenuItem } from '../editor/menus';
import { isDeskRuntime } from '../app/runtime';
import { pageGuard } from '../editor/page-guard';
import { session } from '../app/store';
import { composing } from './fields/fields';
import { searchOperators } from './operators/search';
import { needsParams, openOperator, recentOperators, usedOperator } from './operators/state';

function resolve(items: MenuItem['submenu']): MenuItem[] {
  if (!items) return [];
  return typeof items === 'function' ? items() : items;
}

export function MenuList(p: {
  items: MenuItem[];
  x: number;
  y: number;
  onClose: () => void;
  level?: number;
  /** Leaves a submenu for the menu it belongs to (arrow left, Escape). */
  onBack?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // the item the arrow keys are at
  const [at, setAt] = useState(-1);
  // whether the submenu was opened with the keyboard, which then goes into it
  const [entered, setEntered] = useState(false);
  const [pos, setPos] = useState({ x: p.x, y: p.y });
  const [sub, setSub] = useState<{ index: number; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let x = p.x;
    let y = p.y;
    if (x + r.width > innerWidth - 4)
      x = Math.max(4, p.level ? p.x - r.width - 190 : innerWidth - r.width - 4);
    if (y + r.height > innerHeight - 4) y = Math.max(4, innerHeight - r.height - 4);
    setPos({ x, y });
  }, [p.x, p.y]);
  const items = availableItems(p.items);
  // The arrow keys work in the menu: it takes the keyboard while it is open, and gives it back. Not in
  // the embedded desk, whose page decides over the focus.
  useEffect(() => {
    if (isDeskRuntime() || (p.level && !p.onBack)) return;
    const had = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    if (p.level) step(1, -1);
    const box = ref.current;
    return () => {
      const now = document.activeElement;
      if ((now === box || now === document.body) && had?.isConnected) had.focus({ preventScroll: true });
    };
  }, []);
  const stateOf = (it: MenuItem) => {
    // what the page refuses (the embeddable desk: the chrome it hides, and in a read-only open
    // every change) is greyed out, its reason as the tooltip; UI operators are enabled
    // otherwise whatever their poll says, which needs the viewport the menu does not have
    const refused = it.op ? pageGuard.refusal(it.op) : null;
    const enabled =
      refused === null &&
      (it.enabled ? it.enabled() : it.op ? canRun(it.op) || !!registry.get(it.op)?.uiOnly : true);
    return { refused, enabled };
  };
  const usable = (it: MenuItem | undefined) =>
    !!it && !it.sep && !it.title && (!!it.submenu || stateOf(it).enabled);
  /** Goes to the next item that can be used, round the ends. */
  function step(by: 1 | -1, from = at): void {
    for (let n = 1; n <= items.length; n++) {
      const i = (((from + by * n) % items.length) + items.length) % items.length;
      if (usable(items[i])) return setAt(i);
    }
  }
  const openSub = (i: number, el: Element | null | undefined, keys: boolean) => {
    const r = el?.getBoundingClientRect();
    if (!r) return;
    setEntered(keys);
    setSub({ index: i, x: r.right - 2, y: r.top - 4 });
  };
  const choose = (it: MenuItem) => {
    p.onClose();
    if (it.action) it.action();
    else if (it.op) run(it.op, it.params, 'menu');
  };
  const onKey = (e: KeyboardEvent) => {
    // (a submenu's keys are its own)
    if (isDeskRuntime() || e.target !== ref.current || e.isComposing || e.ctrlKey || e.metaKey || e.altKey)
      return;
    const it = items[at];
    const row = ref.current?.querySelector(`[data-item="${at}"]`);
    if (e.key === 'ArrowDown') step(1);
    else if (e.key === 'ArrowUp') step(-1, at < 0 ? 0 : at);
    else if (e.key === 'Home') step(1, -1);
    else if (e.key === 'End') step(-1, 0);
    else if (it?.submenu && ['ArrowRight', 'Enter', ' '].includes(e.key)) openSub(at, row, true);
    else if (e.key === 'Enter' || e.key === ' ') {
      if (it && usable(it)) choose(it);
    } else if (p.onBack && (e.key === 'ArrowLeft' || e.key === 'Escape')) p.onBack();
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      const letter = e.key.toLowerCase();
      for (let n = 1; n <= items.length; n++) {
        const i = (Math.max(0, at) + n) % items.length;
        if (usable(items[i]) && items[i].label?.toLowerCase().startsWith(letter)) {
          setAt(i);
          break;
        }
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <>
      <div
        class="menu"
        ref={ref}
        role="menu"
        tabIndex={isDeskRuntime() ? undefined : -1}
        onKeyDown={onKey}
        style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {items.map((it, i) => {
          if (it.sep) return <div key={i} class="menu-sep" />;
          if (it.title)
            return (
              <div key={i} class="menu-title">
                {it.title}
              </div>
            );
          const { refused, enabled } = stateOf(it);
          const hasSub = !!it.submenu;
          // greyed out like a disabled item, but a click still runs it (Blender's layout.active); its
          // colours are in styles.css ([data-inactive]), readable under the pointer too
          const inactive = enabled && !hasSub ? (it.inactive?.() ?? null) : null;
          return (
            <div
              key={i}
              role="menuitem"
              aria-disabled={!(enabled || hasSub) || undefined}
              aria-haspopup={hasSub ? 'menu' : undefined}
              data-item={i}
              class={`menu-item ${enabled || hasSub ? '' : 'disabled'} ${sub?.index === i || at === i ? 'hover' : ''}`}
              title={
                inactive
                  ? `${it.label}: ${inactive}`
                  : (refused ?? (it.op ? registry.get(it.op)?.description : undefined))
              }
              data-inactive={inactive ? 'true' : undefined}
              data-testid={`menu-${(it.label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
              onPointerEnter={(e) => {
                setAt(-1);
                if (hasSub) openSub(i, e.currentTarget as HTMLElement, false);
                else setSub(null);
              }}
              onClick={() => {
                if (hasSub || !enabled) return;
                choose(it);
              }}
            >
              <span class="check">{it.checked ? (it.checked() ? '✓' : '') : ''}</span>
              <span class="label">{it.label}</span>
              {it.shortcut && <span class="shortcut">{it.shortcut}</span>}
              {hasSub && <span class="arrow">▸</span>}
            </div>
          );
        })}
      </div>
      {sub && items[sub.index]?.submenu && (
        <MenuList
          key={`${sub.index}:${entered}`}
          items={resolve(items[sub.index].submenu)}
          x={sub.x}
          y={sub.y}
          onClose={p.onClose}
          level={(p.level ?? 0) + 1}
          onBack={
            entered
              ? () => {
                  setSub(null);
                  setEntered(false);
                  ref.current?.focus({ preventScroll: true });
                }
              : undefined
          }
        />
      )}
    </>
  );
}

/** Dropdown menu button used in headers. */
export function MenuButton(p: { label: string; items: () => MenuItem[]; testId?: string }) {
  const [open, setOpen] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(null);
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('blur', close);
    };
  }, [open]);
  return (
    <>
      <button
        class={`menu-button ${open ? 'open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={!!open}
        data-testid={p.testId ?? `menu-button-${p.label.toLowerCase()}`}
        onKeyDown={(e) => {
          if (open || !['Enter', ' ', 'ArrowDown'].includes(e.key)) return;
          // (after a click on it Space still plays, and the arrows go through the time)
          if (!e.currentTarget.matches(':focus-visible')) return;
          e.preventDefault();
          e.stopPropagation();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setOpen({ x: r.left, y: r.bottom + 2 });
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (open) return setOpen(null);
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setOpen({ x: r.left, y: r.bottom + 2 });
        }}
      >
        {p.label}
      </button>
      {open && <MenuList items={p.items()} x={open.x} y={open.y} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Host for popup menus requested via `wm.call_menu` (Shift+A, X, Shift+S, Z, RMB…). */
export function PopupMenuHost() {
  const m = popupMenu.value;
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!m) return;
    // a press anywhere outside the menu (and its submenus) closes it, also on what stops the press for
    // itself (a top-bar menu button or one of its items, a window): the listener runs in the capture
    // phase. A menu left open stayed above a window opened from the top bar.
    const close = (e: Event) => {
      if (host.current?.contains(e.target as Node)) return;
      popupMenu.value = null;
    };
    const t = setTimeout(() => window.addEventListener('pointerdown', close, true), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', close, true);
    };
  }, [m]);
  if (!m || !session.value) return null;
  const items = menuByName(m.name);
  if (!items.length) return null;
  return (
    <div ref={host} style={{ display: 'contents' }}>
      <MenuList items={items} x={m.x - 20} y={m.y - 10} onClose={() => (popupMenu.value = null)} />
    </div>
  );
}

/**
 * F3 operator search: Enter runs the operator found, or opens its window where it needs parameters;
 * Shift + Enter and the button at the end of a row open the window of any.
 */
export function CommandPalette() {
  const [q, setQ] = useState('');
  const [hover, setHover] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const open = paletteOpen.value;
  useEffect(() => {
    list.current?.querySelector('.result.hover')?.scrollIntoView?.({ block: 'nearest' });
  }, [hover]);
  if (!open) return null;
  const s = session.value;
  const results = searchOperators(registry.list(), q, recentOperators(s));
  const close = () => {
    paletteOpen.value = false;
    setQ('');
    setHover(0);
  };
  const exec = (id: string, withForm = false) => {
    close();
    if (s && (withForm || needsParams(id))) return openOperator(id);
    if (s) usedOperator(s, id);
    run(id, undefined, 'palette');
  };
  return (
    <div
      class="modal-backdrop"
      style={{ background: 'transparent', alignItems: 'flex-start' }}
      onPointerDown={close}
    >
      <div
        class="palette"
        role="dialog"
        aria-label="Operator search"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <input
          autoFocus
          placeholder="Search operators… (e.g. 'bevel', 'add cube', 'campfire', 'subtitles')"
          value={q}
          data-testid="palette-input"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={results[hover] ? `palette-${hover}` : undefined}
          onInput={(e) => {
            setQ((e.target as HTMLInputElement).value);
            setHover(0);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            // the keys that confirm or cancel an IME composition belong to it
            if (composing(e)) return;
            if (e.key === 'Escape') close();
            if (e.key === 'ArrowDown') setHover((h) => Math.min(results.length - 1, h + 1));
            if (e.key === 'ArrowUp') setHover((h) => Math.max(0, h - 1));
            if (['ArrowDown', 'ArrowUp'].includes(e.key)) e.preventDefault();
            if (e.key === 'Enter' && results[hover]) exec(results[hover].id, e.shiftKey);
          }}
        />
        <div class="results" id="palette-results" role="listbox" ref={list}>
          {results.map((d, i) => {
            const asks = needsParams(d.id);
            return (
              <div
                key={d.id}
                id={`palette-${i}`}
                role="option"
                aria-selected={i === hover}
                class={`result ${i === hover ? 'hover' : ''}`}
                onPointerMove={() => i !== hover && setHover(i)}
                onClick={() => exec(d.id)}
                title={d.description}
              >
                <span>{asks ? `${d.label}…` : d.label}</span>
                <span class="cat">
                  {d.category} · {d.id}
                </span>
                {!asks && s && (
                  <button
                    type="button"
                    class="result-form"
                    title="Open it with its settings (Shift + Enter)"
                    aria-label={`${d.label}: open with its settings`}
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      exec(d.id, true);
                    }}
                  >
                    …
                  </button>
                )}
              </div>
            );
          })}
          {results.length === 0 && <div class="empty-note">No matching operators</div>}
        </div>
        <div class="palette-foot">
          Enter runs it, or asks for what it needs · Shift + Enter: with its settings
        </div>
      </div>
    </div>
  );
}
