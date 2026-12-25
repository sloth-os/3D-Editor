import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { composing } from '../fields/fields';
import { Icon } from '../icons';
import type { RefChoice } from './param-refs';

/*
 * A choice from a list that can be long (the objects of a film scene, the 69 clips of the library): a
 * button with what is chosen, and under it the list with its groups and a field to search in. Words
 * that are not in the list can be given too: operators take names, and make things of new ones.
 */

/** Lists longer than this have a field to search in. */
const SEARCH_FROM = 9;
/** Rows drawn at most: the search finds the rest. */
const MOST_ROWS = 200;

function matches(c: RefChoice, terms: readonly string[]): boolean {
  const hay = `${c.label} ${c.group ?? ''} ${c.hint ?? ''}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export function PickList(p: {
  anchor: HTMLElement;
  choices: readonly RefChoice[];
  current: string;
  /** The first row, which takes the value out ('' for none). */
  empty?: string;
  /** Whether words that are not in the list are taken. */
  free: boolean;
  testId?: string;
  onPick: (value: string) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const search = p.free || p.choices.length >= SEARCH_FROM;
  const rows = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = p.choices.filter((c) => matches(c, terms));
    const out: RefChoice[] = [];
    if (p.empty !== undefined && !terms.length) out.push({ value: '', label: p.empty });
    out.push(...found.slice(0, MOST_ROWS));
    const typed = q.trim();
    if (p.free && typed && !found.some((c) => c.label.toLowerCase() === typed.toLowerCase()))
      out.push({ value: typed, label: `Use “${typed}”` });
    return { list: out, more: found.length - MOST_ROWS };
  }, [q, p.choices, p.empty, p.free]);
  const [at, setAt] = useState(() =>
    Math.max(
      0,
      rows.list.findIndex((c) => c.value === p.current),
    ),
  );
  const [place, setPlace] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    const r = p.anchor.getBoundingClientRect();
    const width = Math.min(Math.max(r.width, 230), innerWidth - 16);
    const below = innerHeight - r.bottom - 10;
    const above = r.top - 10;
    const height = Math.min(320, Math.max(below, above));
    setPlace({
      left: Math.max(8, Math.min(r.left, innerWidth - width - 8)),
      top: below >= height || below >= above ? r.bottom + 2 : Math.max(8, r.top - 2 - height),
      width,
      height,
    });
  }, [p.anchor]);

  // the keyboard goes into the list, and back to the button when it closes
  useEffect(() => {
    (box.current?.querySelector('input') ?? box.current)?.focus({ preventScroll: true });
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node) && !p.anchor.contains(e.target as Node)) p.onClose();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('blur', p.onClose);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('blur', p.onClose);
    };
  }, []);
  useEffect(() => {
    box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);

  const pick = (c: RefChoice | undefined) => {
    if (c) p.onPick(c.value);
  };
  const onKey = (e: KeyboardEvent) => {
    if (composing(e)) return;
    const last = rows.list.length - 1;
    const to: Record<string, number> = {
      ArrowDown: Math.min(last, at + 1),
      ArrowUp: Math.max(0, at - 1),
      PageDown: Math.min(last, at + 8),
      PageUp: Math.max(0, at - 8),
    };
    if (e.key in to) setAt(to[e.key]);
    else if (e.key === 'Enter') pick(rows.list[at]);
    else if (e.key === 'Escape' || e.key === 'Tab') p.onClose();
    else return void e.stopPropagation();
    e.preventDefault();
    e.stopPropagation();
  };
  let group: string | undefined;
  return (
    <div
      ref={box}
      class="pick-list"
      tabIndex={-1}
      style={
        place
          ? {
              left: `${place.left}px`,
              top: `${place.top}px`,
              width: `${place.width}px`,
              maxHeight: `${place.height}px`,
            }
          : { visibility: 'hidden' }
      }
      data-testid={p.testId ? `${p.testId}-list` : undefined}
      onKeyDown={onKey}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {search && (
        <input
          class="pick-search"
          type="text"
          placeholder={p.choices.length ? (p.free ? 'Search, or type a name' : 'Search') : 'Type a name'}
          aria-label="Search the list"
          value={q}
          onInput={(e) => {
            setQ((e.target as HTMLInputElement).value);
            setAt(0);
          }}
        />
      )}
      <div class="pick-rows" role="listbox">
        {rows.list.map((c, i) => {
          const head = c.group !== group && c.group;
          group = c.group;
          return (
            <Fragment key={`${c.group ?? ''}:${c.value}`}>
              {head && <div class="pick-group">{head}</div>}
              <div
                role="option"
                aria-selected={i === at}
                class={`pick-row ${i === at ? 'hover' : ''} ${c.value === p.current ? 'chosen' : ''}`}
                title={c.hint}
                data-value={c.value}
                onPointerMove={() => i !== at && setAt(i)}
                onClick={() => pick(c)}
              >
                <span>{c.label}</span>
                {c.hint && <small>{c.hint}</small>}
              </div>
            </Fragment>
          );
        })}
        {rows.more > 0 && <div class="pick-note">{rows.more} more: type to find them</div>}
        {rows.list.length === 0 && <div class="pick-note">Nothing here{q ? ` for “${q}”` : ' yet'}</div>}
      </div>
    </div>
  );
}

/** A button that shows what is chosen and opens the list. */
export function PickField(p: {
  value: string;
  choices: () => readonly RefChoice[];
  onChange: (value: string) => void;
  empty?: string;
  free?: boolean;
  placeholder?: string;
  testId?: string;
  title?: string;
  label?: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const choices = p.choices();
  const chosen = choices.find((c) => c.value === p.value) ?? choices.find((c) => c.label === p.value);
  const close = (back = true) => {
    setOpen(false);
    if (back) button.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        class={`pick ${p.value ? '' : 'unset'}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={p.label ? `${p.label}: ${chosen?.label ?? (p.value || 'nothing chosen')}` : undefined}
        title={chosen?.hint ?? p.title}
        data-testid={p.testId}
        data-value={p.value}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' || open) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        <span>{chosen?.label ?? (p.value || p.placeholder || p.empty || 'Choose…')}</span>
        <Icon name="chevronDown" size={11} />
      </button>
      {open && button.current && (
        <PickList
          anchor={button.current}
          choices={choices}
          current={chosen?.value ?? p.value}
          empty={p.empty}
          free={p.free ?? false}
          testId={p.testId}
          onClose={() => close(false)}
          onPick={(v) => {
            close();
            p.onChange(v);
          }}
        />
      )}
    </>
  );
}
