import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

/*
 * Long texts typed into the document in batches (docs/film-interface.md, "What changed"): the words of
 * a script go in at a pause and at the latest after a few seconds, so that each step of the undo is a
 * thought and not a letter, and typing waits for nothing. Changes others make meanwhile are merged into
 * what is being typed.
 */

/** Milliseconds without a key after which the text is committed, and the longest it waits. */
export const DRAFT_PAUSE_MS = 900;
export const DRAFT_WAIT_MS = 4000;

/** One stretch replaced by another: `text` instead of what stands from `from` to `to`. */
interface Edit {
  from: number;
  to: number;
  text: string;
}

/** What makes `b` of `a`, as one replaced stretch; never between the halves of a surrogate pair. */
function editOf(a: string, b: string): Edit {
  const max = Math.min(a.length, b.length);
  let from = 0;
  while (from < max && a.charCodeAt(from) === b.charCodeAt(from)) from++;
  if (from > 0 && (a.charCodeAt(from - 1) & 0xfc00) === 0xd800) from--;
  let tail = 0;
  while (tail < max - from && a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)) tail++;
  if (tail > 0 && (a.charCodeAt(a.length - tail) & 0xfc00) === 0xdc00) tail--;
  return { from, to: a.length - tail, text: b.slice(from, b.length - tail) };
}

/**
 * What `mine` and `theirs` made of `base`, both together. Where both rewrote the same stretch, mine is
 * kept and theirs stands before it: nobody's words are lost. `at` places in `mine` (the selection) come
 * back as places in the result.
 */
export function mergeText(
  base: string,
  mine: string,
  theirs: string,
  at: readonly number[] = [],
): { text: string; at: number[] } {
  if (mine === base) return { text: theirs, at: at.map((i) => placeAfter(editOf(base, theirs), i)) };
  if (theirs === base || theirs === mine) return { text: mine, at: [...at] };
  const m = editOf(base, mine);
  const t = editOf(base, theirs);
  if (t.to <= m.from) {
    const grown = t.text.length - (t.to - t.from);
    const text = base.slice(0, t.from) + t.text + base.slice(t.to, m.from) + m.text + base.slice(m.to);
    return { text, at: at.map((i) => (i >= t.to ? i + grown : Math.min(i, t.from))) };
  }
  if (t.from >= m.to) {
    const text = base.slice(0, m.from) + m.text + base.slice(m.to, t.from) + t.text + base.slice(t.to);
    // (their stretch, as mine sees it)
    const shift = m.text.length - (m.to - m.from);
    const inMine = { from: t.from + shift, to: t.to + shift, text: t.text };
    return { text, at: at.map((i) => placeAfter(inMine, i)) };
  }
  // whole words: two halves of a word would make one that nobody wrote
  let from = Math.min(m.from, t.from);
  while (from > 0 && !/\s/.test(base[from - 1])) from--;
  let to = Math.max(m.to, t.to);
  while (to < base.length && !/\s/.test(base[to])) to++;
  // both stretches widened to the same one of the base
  const wide = (e: Edit) => base.slice(from, e.from) + e.text + base.slice(e.to, to);
  const mineWide = wide(m);
  const other = wide(t);
  const theirsWide = other && mineWide && !/\s$/.test(other) ? `${other} ` : other;
  const text = base.slice(0, from) + theirsWide + mineWide + base.slice(to);
  return { text, at: at.map((i) => (i >= from ? i + theirsWide.length : i)) };
}

/** Where a place is after an edit before, at or behind it. */
function placeAfter(e: Edit, i: number): number {
  if (i <= e.from) return i;
  if (i >= e.to) return i + e.text.length - (e.to - e.from);
  return e.from + Math.min(e.text.length, i - e.from);
}

/** The words typed and not yet in the document, without a page: a text field drives it. */
export class TextDraft {
  /** What the field shows. */
  text: string;
  /** The document's text the draft was typed on. */
  private base: string;
  private firstTyped = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    value: string,
    /** Stores a text; false when the document refused it (it then shows its own again). */
    private readonly commit: (text: string) => boolean | void,
    private readonly wait: { pause: number; longest: number } = {
      pause: DRAFT_PAUSE_MS,
      longest: DRAFT_WAIT_MS,
    },
  ) {
    this.text = this.base = value;
  }

  get dirty(): boolean {
    return this.text !== this.base;
  }

  type(text: string, now = performance.now()): void {
    if (!this.dirty) this.firstTyped = now;
    this.text = text;
    clearTimeout(this.timer);
    if (!this.dirty) return;
    const left = this.firstTyped + this.wait.longest - now;
    this.timer = setTimeout(() => this.flush(), Math.max(0, Math.min(this.wait.pause, left)));
  }

  /** Stores what was typed now: leaving the field, closing the page, a command that needs the text. */
  flush(): void {
    clearTimeout(this.timer);
    if (!this.dirty) return;
    const before = this.base;
    // (the document's change comes back through sync() while it is stored)
    this.base = this.text;
    if (this.commit(this.text) === false) this.text = this.base = before;
  }

  /** The document's text now. Returns where the places `at` of the field went, null when nothing changed. */
  sync(value: string, at: readonly number[] = []): number[] | null {
    if (value === this.base) return null;
    const before = this.text;
    const merged = mergeText(this.base, this.text, value, at);
    this.base = value;
    this.text = merged.text;
    return this.text === before ? null : merged.at;
  }

  dispose(): void {
    this.flush();
    clearTimeout(this.timer);
  }
}

/**
 * A text area over a text of the document: `value` is the document's text, `commit` stores one (its
 * undo step). Give the returned props to the `<textarea>`; `flush` stores what is typed at once.
 */
export function useTextDraft(value: string, commit: (text: string) => boolean | void) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [, redraw] = useState(0);
  const latest = useRef(commit);
  latest.current = commit;
  const made = useRef<TextDraft | null>(null);
  const draft = (made.current ??= new TextDraft(value, (t) => {
    const ok = latest.current(t);
    if (ok === false) redraw((n) => n + 1);
    return ok;
  }));
  const el = area.current;
  const places = draft.sync(value, el ? [el.selectionStart, el.selectionEnd] : []);
  // the caret stays at its words when others change the text before it
  useLayoutEffect(() => {
    if (places?.length === 2 && el && document.activeElement === el)
      el.setSelectionRange(places[0], places[1]);
  });
  useEffect(() => {
    const leave = () => draft.flush();
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', leave);
      draft.dispose();
    };
  }, [draft]);
  return {
    props: {
      ref: area,
      value: draft.text,
      onInput: (e: { currentTarget: HTMLTextAreaElement }) => {
        draft.type(e.currentTarget.value);
        redraw((n) => n + 1);
      },
      onBlur: () => draft.flush(),
    },
    flush: () => draft.flush(),
  };
}
