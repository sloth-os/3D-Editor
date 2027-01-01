import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Icon } from '../icons';
import { isDeskRuntime } from '../../app/runtime';
import { readStorage, writeStorage } from '../../app/safe-storage';

function fmt(v: number, precision: number, unit?: string): string {
  if (!Number.isFinite(v)) return String(v);
  let s = v.toFixed(precision);
  if (precision > 0) s = s.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  return unit ? `${s}${unit}` : s;
}

/** Evaluates simple arithmetic typed into fields (e.g. "2*pi", "1/3+0.5"). */
export function evalExpression(s: string): number | null {
  const clean = s
    .trim()
    .toLowerCase()
    .replace(/pi/g, String(Math.PI))
    .replace(/[^0-9+\-*/().e\s]/g, '');
  if (!clean) return null;
  try {
    const v = Function(`"use strict"; return (${clean});`)() as unknown;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Animation state of a field, coloured like Blender: on a keyframe (yellow), animated between
 * keyframes (green), set by a driver (purple).
 */
export type FieldState = 'keyed' | 'animated' | 'driven';

export interface NumberFieldProps {
  value: number;
  onChange: (v: number, final: boolean) => void;
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  unit?: string;
  /** Show a slider fill between min and max. */
  slider?: boolean;
  integer?: boolean;
  /** Display transform (e.g. radians → degrees). */
  toDisplay?: (v: number) => number;
  fromDisplay?: (v: number) => number;
  state?: FieldState | null;
  testId?: string;
  title?: string;
  /**
   * Text shown instead of the value while it is not a finite number, e.g. 'Auto' for an optional
   * parameter left unset (dragging then starts from 0, typing replaces it).
   */
  placeholder?: string;
}

/**
 * Blender-style number field: drag horizontally to change (Shift = fine, Ctrl = snap),
 * click to type a value or expression, Enter to confirm, Esc to cancel.
 */
export function NumberField(p: NumberFieldProps) {
  const toD = p.toDisplay ?? ((v: number) => v);
  const fromD = p.fromDisplay ?? ((v: number) => v);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const entry = useRef<HTMLInputElement>(null);
  // the text is selected once, when the entry opens: a ref callback written in place runs again on
  // every render, and every typed key renders the field, so each key replaced what was typed before it
  // ("1.5" typed key by key gave 5). The entry takes the focus itself: browsers focus an inserted
  // element marked autofocus once a page at most, and select() need not focus it
  useLayoutEffect(() => {
    if (!editing) return;
    entry.current?.focus({ preventScroll: true });
    entry.current?.select();
  }, [editing]);
  // whether the text entry is still open: Enter and Escape close it, so the blur that browsers fire
  // when they remove the focused input does not commit (or cancel into a commit) a second time
  const entryOpen = useRef(false);
  const drag = useRef<{ x: number; start: number; moved: boolean; id: number; value: number } | null>(null);
  // a drag whose field is taken away (an agent replaced what it shows) ends as a release would, on the
  // value it reached and for what the field showed then: else it stays open, and the next drag of the
  // field went on with it (one undo step for both)
  const latest = useRef(p);
  latest.current = p;
  useEffect(
    () => () => {
      const d = drag.current;
      drag.current = null;
      if (d?.moved) latest.current.onChange(d.value, true);
    },
    [],
  );
  const precision = p.precision ?? (p.integer ? 0 : 3);
  const step = p.step ?? (p.integer ? 1 : 0.01);
  const clamp = (v: number) => {
    let x = v;
    if (p.min !== undefined) x = Math.max(p.min, x);
    if (p.max !== undefined) x = Math.min(p.max, x);
    if (p.integer) x = Math.round(x);
    return x;
  };
  const display = toD(p.value);
  const unset = p.placeholder !== undefined && !Number.isFinite(display);
  const onDown = (e: PointerEvent) => {
    if (editing || e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = {
      x: e.clientX,
      start: unset ? 0 : display,
      moved: false,
      id: e.pointerId,
      value: p.value,
    };
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 3) return;
    d.moved = true;
    const speed = e.shiftKey ? step * 0.1 : step;
    let v = d.start + dx * speed;
    if (e.ctrlKey) v = Math.round(v / (step * 10)) * (step * 10);
    d.value = clamp(fromD(v));
    p.onChange(d.value, false);
  };
  const onUp = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) {
      const dx = e.clientX - d.x;
      const speed = e.shiftKey ? step * 0.1 : step;
      let v = d.start + dx * speed;
      if (e.ctrlKey) v = Math.round(v / (step * 10)) * (step * 10);
      p.onChange(clamp(fromD(v)), true);
    } else {
      setText(unset ? '' : fmt(display, Math.max(precision, 4)));
      setEditing(true);
      entryOpen.current = true;
    }
  };
  /** Commits the text in the entry (a script can type and press Enter before the field renders it). */
  const commit = (typed: string) => {
    if (!entryOpen.current) return;
    entryOpen.current = false;
    const v = evalExpression(typed);
    setEditing(false);
    if (v !== null) p.onChange(clamp(fromD(v)), true);
  };
  const fill =
    p.slider && p.min !== undefined && p.max !== undefined && !unset
      ? Math.max(0, Math.min(1, (display - toD(p.min)) / (toD(p.max) - toD(p.min) || 1)))
      : null;
  return (
    <div
      class={`numfield ${p.state ?? ''}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      data-testid={p.testId}
      title={p.title}
    >
      {fill !== null && !editing && <div class="fill" style={{ width: `${fill * 100}%` }} />}
      {editing ? (
        <input
          autoFocus
          value={text}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (composing(e)) return;
            if (e.key === 'Enter') commit((e.currentTarget as HTMLInputElement).value);
            if (e.key === 'Escape') {
              entryOpen.current = false;
              setEditing(false);
            }
          }}
          onBlur={(e) => commit((e.currentTarget as HTMLInputElement).value)}
          ref={entry}
        />
      ) : (
        <>
          {p.label && <span class="nf-label">{p.label}</span>}
          <span class="nf-value">{unset ? p.placeholder : fmt(display, precision, p.unit)}</span>
        </>
      )}
    </div>
  );
}

export function VectorField(p: {
  value: number[];
  labels?: string[];
  onChange: (v: number[], final: boolean) => void;
  step?: number;
  precision?: number;
  unit?: string;
  toDisplay?: (v: number) => number;
  fromDisplay?: (v: number) => number;
  min?: number;
  max?: number;
  states?: (FieldState | null)[];
  testId?: string;
  /** Text shown for components that are not finite numbers (see {@link NumberFieldProps}). */
  placeholder?: string;
}) {
  const labels = p.labels ?? ['X', 'Y', 'Z', 'W'];
  return (
    <div class="vector">
      {p.value.map((v, i) => (
        <NumberField
          key={i}
          label={labels[i]}
          value={v}
          step={p.step}
          precision={p.precision}
          unit={p.unit}
          min={p.min}
          max={p.max}
          toDisplay={p.toDisplay}
          fromDisplay={p.fromDisplay}
          state={p.states?.[i] ?? null}
          testId={p.testId ? `${p.testId}-${i}` : undefined}
          placeholder={p.placeholder}
          onChange={(x, final) => {
            const next = p.value.slice();
            next[i] = x;
            p.onChange(next, final);
          }}
        />
      ))}
    </div>
  );
}

const linearToSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

/** Color swatch editing linear RGB values through the browser color picker (sRGB). */
export function ColorField(p: {
  value: number[];
  onChange: (v: number[], final: boolean) => void;
  testId?: string;
}) {
  const [r, g, b] = p.value;
  const hex =
    '#' +
    [r, g, b]
      .map((c) =>
        Math.round(Math.max(0, Math.min(1, linearToSrgb(c))) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('');
  return (
    <div class="colorfield" style={{ background: hex }} title={hex} data-testid={p.testId}>
      <input
        type="color"
        value={hex}
        onInput={(e) => {
          const h = (e.target as HTMLInputElement).value;
          const c = [1, 3, 5].map((i) => srgbToLinear(parseInt(h.slice(i, i + 2), 16) / 255));
          p.onChange(p.value.length === 4 ? [...c, p.value[3]] : c, false);
        }}
        onChange={(e) => {
          const h = (e.target as HTMLInputElement).value;
          const c = [1, 3, 5].map((i) => srgbToLinear(parseInt(h.slice(i, i + 2), 16) / 255));
          p.onChange(p.value.length === 4 ? [...c, p.value[3]] : c, true);
        }}
      />
    </div>
  );
}

export function Checkbox(p: {
  value: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  testId?: string;
}) {
  return (
    <label
      class={`checkbox ${p.value ? 'on' : ''}`}
      data-testid={p.testId}
      onClick={() => p.onChange(!p.value)}
    >
      <span class="box">{p.value ? <Icon name="check" size={11} /> : null}</span>
      {p.label}
    </label>
  );
}

export function SelectField<T extends string>(p: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  testId?: string;
  /** Tooltip (e.g. the parameter description). */
  title?: string;
  disabled?: boolean;
}) {
  return (
    <select
      class="select"
      value={p.value}
      data-testid={p.testId}
      title={p.title}
      disabled={p.disabled}
      onChange={(e) => p.onChange((e.target as HTMLSelectElement).value as T)}
    >
      {p.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function EnumButtons<T extends string>(p: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  /** Test id of the row; each button gets `${testId}-${value}`. */
  testId?: string;
  title?: string;
  /** Buttons share the row width without wrapping (narrow paddings), e.g. six axis buttons. */
  compact?: boolean;
}) {
  return (
    <div class="enum-row" data-testid={p.testId} title={p.title} style={p.compact ? COMPACT_ROW : undefined}>
      {p.options.map((o) => (
        <button
          key={o.value}
          class={`btn ${p.value === o.value ? 'active' : ''}`}
          style={p.compact ? COMPACT_BUTTON : undefined}
          aria-pressed={p.value === o.value}
          data-testid={p.testId ? `${p.testId}-${o.value}` : undefined}
          onClick={() => p.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const COMPACT_ROW = { flexWrap: 'nowrap' } as const;
const COMPACT_BUTTON = {
  // content-sized, sharing the spare width: long labels keep their room
  flex: '1 1 auto',
  padding: '0 3px',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
} as const;

/**
 * Row of independent toggle buttons (Blender's X / Y / Z axis toggles): each option is a boolean
 * shown as a pressed (active) or released button.
 */
export function ToggleGroup(p: {
  options: { label: string; value: boolean; title?: string }[];
  onChange: (index: number, value: boolean) => void;
  /** Test id of the row; each button gets `${testId}-${index}`. */
  testId?: string;
}) {
  return (
    <div class="enum-row" data-testid={p.testId} style={COMPACT_ROW}>
      {p.options.map((o, i) => (
        <button
          key={i}
          class={`btn ${o.value ? 'active' : ''}`}
          style={COMPACT_BUTTON}
          title={o.title}
          aria-pressed={o.value}
          data-testid={p.testId ? `${p.testId}-${i}` : undefined}
          onClick={() => p.onChange(i, !o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A key that confirms or cancels an IME composition belongs to the composition, not to the field or
 * window it is typed in: Chrome and Firefox send it with key code 229 and mark it `isComposing`,
 * Safari sends it after the composition ended, with key code 229. Not so the Enter (Go) key of an
 * Android keyboard: Gboard keeps the word being typed as a composition, and Chrome sends its Enter
 * as a real Enter (key code 13) while that composition is still open, so it is marked `isComposing`
 * but ends the typing like any Enter.
 */
export function composing(e: KeyboardEvent): boolean {
  if (e.keyCode === 229) return true;
  return e.isComposing && !(e.key === 'Enter' && e.keyCode === 13);
}

/**
 * The text a field edits: it starts as `value` and is set to it again whenever `value` changes (an
 * undo, an agent, another person's edit, an edit the field committed). The text is set in the commit
 * that brings the new value: an effect would run after the next frame, or sooner when the field
 * renders again, and on a new field it replaced what was typed in it before then (a name typed as soon
 * as the Projects window appeared, so the Escape meant to cancel the typing closed the window).
 */
export function useEditedText(value: string): [string, (text: string) => void] {
  const [text, setText] = useState(value);
  useLayoutEffect(() => setText(value), [value]);
  return [text, setText];
}

export function TextField(p: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  testId?: string;
  type?: string;
  commitOnBlur?: boolean;
  /** Id of a `<datalist>` with suggestions. */
  list?: string;
  title?: string;
  /** Accessible name when there is no visible label. */
  ariaLabel?: string;
}) {
  const [v, setV] = useEditedText(p.value);
  const box = useRef<HTMLInputElement>(null);
  /**
   * The text committed last: the change event and the blur after an Enter, and the change event and
   * blur Chromium sends to a focused input it removes, must not commit it again (with stale props).
   */
  const committed = useRef<string | null>(null);
  const latest = useRef(p);
  latest.current = p;
  /** A commit was made: show the stored value once the parent has rendered it. */
  const showStored = useRef(false);
  const [, rerender] = useState(0);
  /**
   * Commits the text in the input, not the rendered `v`: a script (a password manager) can fill the
   * field and blur it before the field renders the new text.
   */
  const commit = (text: string) => {
    if (text === p.value || text === committed.current) return;
    committed.current = text;
    try {
      p.onChange(text);
    } finally {
      showStored.current = true;
      rerender((n) => n + 1);
    }
  };
  // After a commit the field shows the stored value, as Blender's fields do: the new one, or the old
  // one when the edit was refused or changed (an empty name, a name that differs only in spaces,
  // coefficients that do not parse). This runs once the parent has rendered what it stored, so an
  // edit stored as typed writes nothing into the input: the caret, the selection and the input's own
  // undo stay. (Resetting from the props of the commit wrote the old text and then the new one.)
  useLayoutEffect(() => {
    if (!showStored.current) return;
    showStored.current = false;
    if (box.current && box.current.value !== p.value) setV(p.value);
  });
  // Text filled in without a change event or a blur (a password manager) and left in the field is
  // committed when the field goes away, as a blur would, once and after the removal: Chromium sends
  // a change event and a blur to a focused input it removes (they commit it then), Firefox and Safari
  // send neither.
  useEffect(
    () => () => {
      const el = box.current;
      const q = latest.current;
      if (!el || q.commitOnBlur === false) return;
      queueMicrotask(() => {
        if (el.value === q.value || el.value === committed.current) return;
        committed.current = el.value;
        q.onChange(el.value);
      });
    },
    [],
  );
  return (
    <input
      ref={box}
      class="textfield"
      type={p.type ?? 'text'}
      value={v}
      placeholder={p.placeholder}
      list={p.list}
      title={p.title}
      aria-label={p.ariaLabel}
      data-testid={p.testId}
      onInput={(e) => {
        const text = (e.target as HTMLInputElement).value;
        committed.current = null;
        setV(text);
        if (p.commitOnBlur === false) {
          committed.current = text;
          p.onChange(text);
        }
      }}
      onKeyDown={(e) => {
        if (composing(e)) return e.stopPropagation();
        const el = e.currentTarget as HTMLInputElement;
        if (e.key === 'Enter') commit(el.value);
        if (e.key === 'Escape') {
          // with no typing to cancel, Escape goes on to what holds the field (it closes a dialog)
          if (el.value === p.value) return;
          el.value = p.value;
          setV(p.value);
        }
        e.stopPropagation();
      }}
      // the change event commits a value filled in without focus or blur (Firefox and Safari fill
      // saved passwords so)
      onChange={(e) => commit((e.currentTarget as HTMLInputElement).value)}
      onBlur={(e) => commit((e.currentTarget as HTMLInputElement).value)}
    />
  );
}

export function Row(p: {
  label?: string;
  children: ComponentChildren;
  full?: boolean;
  /**
   * The label column is as wide as the label instead of 40% of the row, for short labels in nested
   * list entries (a driver variable's Target and Path) whose values need the width.
   */
  compact?: boolean;
  /** Tooltip of the label (e.g. the property description). */
  title?: string;
}) {
  return (
    <div class={`prop-row ${p.full ? 'full' : ''} ${p.compact ? 'compact' : ''}`}>
      {!p.full && <label title={p.title}>{p.label}</label>}
      <div>{p.children}</div>
    </div>
  );
}

export function Panel(p: {
  title: string;
  children: ComponentChildren;
  defaultOpen?: boolean;
  actions?: ComponentChildren;
  id?: string;
}) {
  // whether it is open, kept in the browser: the desk keeps its own, apart from the editor's (they
  // share storage where the desk is on the editor's site), as it does its panels' sizes
  const key = `${isDeskRuntime() ? '3d-editor:desk:panel' : '3d-editor:panel'}:${p.id ?? p.title}`;
  const [open, setOpen] = useState(() => {
    const s = readStorage(key);
    return s === null ? p.defaultOpen !== false : s === '1';
  });
  return (
    <div class="panel">
      <div
        class="panel-header"
        onClick={() => {
          setOpen(!open);
          writeStorage(key, open ? '0' : '1');
        }}
      >
        <span class="chev">{open ? '▾' : '▸'}</span>
        <span class="title" title={p.title}>
          {p.title}
        </span>
        {p.actions && (
          <span class="actions" onClick={(e) => e.stopPropagation()}>
            {p.actions}
          </span>
        )}
      </div>
      {open && <div class="panel-body">{p.children}</div>}
    </div>
  );
}

export const RAD = {
  toDisplay: (v: number) => (v * 180) / Math.PI,
  fromDisplay: (v: number) => (v * Math.PI) / 180,
};
