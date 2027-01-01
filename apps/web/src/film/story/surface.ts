import type { LineMark } from './rewritten';
import type { LineKind } from './script-model';

/*
 * An editable page of lines, each standing where its kind belongs: a name in the middle, what is said
 * under it, a heading at the edge. The text is one string; the page shows it with an element for each line
 * and changes only the lines that differ. What is typed is taken over before the browser writes it; only
 * words that are composed (accents, on-screen keyboards) are written by the browser and read back.
 */

export interface SurfaceHooks {
  /** The person replaces a stretch of the text; `how`: the browser's name for it. */
  edit(from: number, to: number, text: string, how: string): void;
  /** The browser wrote into the page: its text now, and the caret. */
  wrote(text: string, at: number): void;
  /** The caret or the selection moved. */
  moved(): void;
}

/** Words between marks, drawn in their style; the marks stay. */
const STYLED = /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\b_[^_]+_\b|\[\[.*?\]\])/;
const styleOf = (t: string): string =>
  t.startsWith('[[')
    ? 'note'
    : t.startsWith('***')
      ? 'bold italic'
      : t.startsWith('**')
        ? 'bold'
        : t.startsWith('*')
          ? 'italic'
          : 'underline';

const markOf = (el: HTMLElement): LineMark | undefined =>
  el.dataset.change ? { kind: el.dataset.change as LineMark['kind'], note: el.title } : undefined;
function mark(el: HTMLElement, m: LineMark | undefined): void {
  if (el.dataset.change === m?.kind && el.title === (m?.note ?? '')) return;
  if (m) {
    el.dataset.change = m.kind;
    el.title = m.note;
  } else {
    delete el.dataset.change;
    el.removeAttribute('title');
  }
}

export class ScriptSurface {
  private lines: { text: string; kind: LineKind | ''; el: HTMLElement }[] = [];
  composing = false;

  constructor(
    readonly root: HTMLElement,
    private readonly hooks: SurfaceHooks,
  ) {
    root.addEventListener('beforeinput', this.onBefore);
    root.addEventListener('input', this.onInput);
    root.addEventListener('compositionstart', this.onCompose);
    root.addEventListener('compositionend', this.onComposed);
    root.addEventListener('copy', this.onCopy);
    root.addEventListener('cut', this.onCopy);
    root.addEventListener('paste', this.onPaste);
    document.addEventListener('selectionchange', this.onSelection);
  }

  dispose(): void {
    document.removeEventListener('selectionchange', this.onSelection);
  }

  /** Shows a text whose lines are of these kinds. */
  show(text: string, kinds: readonly LineKind[]): void {
    const now = text.split('\n');
    const old = this.lines;
    let a = 0;
    while (a < now.length && a < old.length && old[a].text === now[a]) a++;
    let z = 0;
    while (
      z < now.length - a &&
      z < old.length - a &&
      old[old.length - 1 - z].text === now[now.length - 1 - z]
    )
      z++;
    const made = now.slice(a, now.length - z).map((t) => {
      const el = document.createElement('p');
      this.fill(el, t);
      return { text: t, kind: '' as LineKind | '', el };
    });
    const gone = old.slice(a, old.length - z);
    // a line that is being typed in keeps its mark until the page is marked again
    if (gone.length === made.length) made.forEach((x, i) => mark(x.el, markOf(gone[i].el)));
    for (const x of gone) x.el.remove();
    const before = old[old.length - z]?.el ?? null;
    for (const x of made) this.root.insertBefore(x.el, z ? before : null);
    this.lines = [...old.slice(0, a), ...made, ...old.slice(old.length - z)];
    this.lines.forEach((x, i) => {
      const kind = kinds[i] ?? 'ACTION';
      if (x.kind === kind) return;
      x.kind = kind;
      x.el.className = `sl ${kind.toLowerCase().replace('_', '-')}`;
    });
    this.root.classList.toggle('empty', !text.trim());
  }

  /** Marks lines in the margin, by their number from 0. */
  mark(marks: ReadonlyMap<number, LineMark>): void {
    this.lines.forEach(({ el }, i) => mark(el, marks.get(i)));
  }

  /** Writes over lines, by their number from 0, how they are to be played; it is no part of the text. */
  tell(words: ReadonlyMap<number, string>): void {
    this.lines.forEach(({ el }, i) => {
      const now = words.get(i);
      if (el.dataset.told === now) return;
      if (now) el.dataset.told = now;
      else delete el.dataset.told;
    });
  }

  private fill(el: HTMLElement, text: string): void {
    el.textContent = '';
    if (!text) {
      el.append(document.createElement('br'));
      return;
    }
    for (const [i, part] of text.split(STYLED).entries()) {
      if (!part) continue;
      if (i % 2) {
        const span = document.createElement('span');
        span.className = styleOf(part);
        span.textContent = part;
        el.append(span);
      } else el.append(part);
    }
  }

  /** The text the page holds after the browser wrote into it. */
  private read(): string {
    return [...this.root.childNodes].map((n) => (n.textContent ?? '').replace(/\u00a0/g, ' ')).join('\n');
  }

  /** The place in the text of a point of the page. */
  private placeOf(node: Node, offset: number): number {
    const children = [...this.root.childNodes];
    if (node === this.root) {
      let at = 0;
      for (const c of children.slice(0, offset)) at += (c.textContent ?? '').length + 1;
      return offset >= children.length ? Math.max(0, at - 1) : at;
    }
    let line: Node = node;
    while (line.parentNode && line.parentNode !== this.root) line = line.parentNode;
    let at = 0;
    for (const c of children) {
      if (c === line) break;
      at += (c.textContent ?? '').length + 1;
    }
    const r = document.createRange();
    r.setStart(line, 0);
    r.setEnd(node, offset);
    return at + r.toString().length;
  }

  /** The selected stretch of the text; null when the caret is elsewhere. */
  selection(): [number, number] | null {
    const sel = document.getSelection();
    if (!sel?.rangeCount || !this.root.contains(sel.anchorNode)) return null;
    const r = sel.getRangeAt(0);
    if (!this.root.contains(r.endContainer)) return null;
    return [this.placeOf(r.startContainer, r.startOffset), this.placeOf(r.endContainer, r.endOffset)];
  }

  private pointOf(at: number): [Node, number] {
    let left = at;
    for (const x of this.lines) {
      if (left <= x.text.length) {
        const walk = document.createTreeWalker(x.el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const { length } = n as Text;
          if (left <= length) return [n, left];
          left -= length;
        }
        return [x.el, 0];
      }
      left -= x.text.length + 1;
    }
    return [this.root, this.root.childNodes.length];
  }

  select(from: number, to = from): void {
    const sel = document.getSelection();
    if (!sel) return;
    const [a, ao] = this.pointOf(from);
    const [b, bo] = to === from ? [a, ao] : this.pointOf(to);
    sel.setBaseAndExtent(a, ao, b, bo);
  }

  /** The element of the line a place is in. */
  lineAt(at: number): HTMLElement | null {
    let left = at;
    for (const x of this.lines) {
      if (left <= x.text.length) return x.el;
      left -= x.text.length + 1;
    }
    return this.lines[this.lines.length - 1]?.el ?? null;
  }

  private readonly onSelection = (): void => {
    if (!this.composing && this.root.contains(document.getSelection()?.anchorNode ?? null))
      this.hooks.moved();
  };

  private readonly onBefore = (e: InputEvent): void => {
    if (this.composing || e.isComposing || !e.cancelable) return;
    e.preventDefault();
    const sel = this.selection();
    if (!sel) return;
    let [from, to] = sel;
    const target = e.getTargetRanges?.()[0];
    if (target && this.root.contains(target.startContainer) && this.root.contains(target.endContainer)) {
      from = this.placeOf(target.startContainer, target.startOffset);
      to = this.placeOf(target.endContainer, target.endOffset);
    }
    const how = e.inputType;
    if (how === 'insertParagraph' || how === 'insertLineBreak') this.hooks.edit(from, to, '\n', how);
    else if (how.startsWith('delete')) this.hooks.edit(from, to, '', how);
    else if (how.startsWith('insert') || how.startsWith('format') || how.startsWith('history'))
      this.hooks.edit(from, to, e.data ?? e.dataTransfer?.getData('text/plain') ?? '', how);
  };

  private readonly onInput = (): void => {
    if (!this.composing) this.taken();
  };

  private readonly onCompose = (): void => {
    this.composing = true;
  };

  private readonly onComposed = (): void => {
    this.composing = false;
    this.taken();
  };

  /** Reads what the browser wrote and draws the page anew around it. */
  private taken(): void {
    const at = this.selection()?.[0] ?? 0;
    const text = this.read();
    // (lines the browser made or changed belong to nobody: all are made again)
    this.root.textContent = '';
    this.lines = [];
    this.hooks.wrote(text, at);
  }

  private readonly onCopy = (e: ClipboardEvent): void => {
    const sel = this.selection();
    if (!sel || sel[0] === sel[1]) return;
    e.preventDefault();
    const text = this.lines.map((x) => x.text).join('\n');
    e.clipboardData?.setData('text/plain', text.slice(...sel));
    if (e.type === 'cut') this.hooks.edit(sel[0], sel[1], '', 'deleteByCut');
  };

  private readonly onPaste = (e: ClipboardEvent): void => {
    const sel = this.selection();
    const text = e.clipboardData?.getData('text/plain');
    e.preventDefault();
    if (sel && text) this.hooks.edit(sel[0], sel[1], text.replace(/\r\n?/g, '\n'), 'insertFromPaste');
  };
}
