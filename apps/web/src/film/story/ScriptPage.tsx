import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { parseFountain, rewrittenScenes, type FountainScript, type ScriptBreakdown } from '@3d-editor/core';
import { openDialog } from '../../app/store';
import { run } from '../../editor/editor';
import { filmRevisionOf } from '../../project/revisions';
import { SelectField } from '../../ui/fields/fields';
import type { PanelProps } from '../../ui/panels';
import { openOperator } from '../../ui/operators/state';
import { TextDraft } from '../../ui/text-draft';
import { importMedia } from '../../io/media';
import { pickFiles } from '../edit/actions';
import {
  applyEdit,
  enter,
  isHeading,
  LINE_KINDS,
  lineAt,
  lineKinds,
  minutesOf,
  pagesOf,
  sceneAt,
  setKind,
  suggest,
  type LineKind,
  type ScriptEdit,
  type SetKind,
} from './script-model';
import { DirectionBar, toldOnPage } from './DirectionBar';
import { openVoices } from '../voices/studio';
import { pageMarks, type LineMark } from './rewritten';
import { readTyped, storyOf } from './state';
import { ScriptSurface } from './surface';
import './story.css';

/*
 * The script (docs/film-interface.md, "The script"): the screenplay as a page one types into. Each line
 * stands where its kind belongs, Tab changes what it is, Enter goes to what comes after it, and names,
 * places and hours are proposed. The text is Fountain, kept in the document; changes others make while one
 * types are merged in.
 */

const EXAMPLE = `Title: The Paper Boat
Author: 

EXT. HARBOUR - MORNING

Fog lies on the water. MILA, 9, folds a sheet of paper into a boat.

MILA
(to the boat)
You only have to float once.

She sets it on the water. The boat turns, and stays.
`;

/** What the shots do not have yet is looked for when nothing was typed for this long (ms). */
const REST_MS = 400;

interface Caret {
  at: number;
  kind: LineKind;
  /** Where its line ends on the page, for the proposals. */
  x: number;
  y: number;
}

/** What was written since the shots were made, of the text as it stood when nobody typed. */
function useRewritten(
  s: PanelProps['s'],
  text: string,
  breakdown: ScriptBreakdown,
  revision: number,
): { text: string; marks: ReadonlyMap<number, LineMark>; scenes: ReadonlySet<string> } {
  const look = () => {
    const found = rewrittenScenes(s.doc, breakdown.scenes);
    return {
      text,
      marks: pageMarks(text, found),
      scenes: new Set(found.map((x) => x.scene.number)) as ReadonlySet<string>,
    };
  };
  const [now, setNow] = useState(look);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => setNow(look()), REST_MS);
    return () => clearTimeout(t);
  }, [s, breakdown, revision]);
  return now;
}

export function ScriptPage({ s }: PanelProps) {
  const story = storyOf(s);
  const revision = filmRevisionOf(s).value;
  const stored = s.doc.getScript();
  const pageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const surface = useRef<ScriptSurface | null>(null);
  const [, redraw] = useState(0);
  const [caret, setCaret] = useState<Caret | null>(null);
  const [picked, setPicked] = useState(0);
  const [closed, setClosed] = useState(false);
  // what the line at the caret is meant to become while nothing says so yet
  const meant = useRef<{ index: number; kind: LineKind } | null>(null);

  /** Where the caret was last, in the text. */
  const lastAt = useRef(0);

  const draft = useMemo(
    () => new TextDraft(stored, (text) => run('film.script_set', { text }, 'ui')),
    // (a draft belongs to its project)
    [s],
  );
  const text0 = useRef('');
  const places = draft.sync(stored, surface.current?.selection() ?? []);
  const { text } = draft;
  const { script, breakdown } = useMemo(() => readTyped(text), [text]);
  const kindsOf = (of: FountainScript): LineKind[] => {
    const k = lineKinds(of);
    const m = meant.current;
    if (m && m.index < k.length) k[m.index] = m.kind;
    return k;
  };
  const kinds = useMemo(() => kindsOf(script), [script, meant.current]);

  const rewritten = useRewritten(s, text, breakdown, revision);

  const told = useMemo(
    () => toldOnPage(text, kinds, breakdown.scenes, (n) => s.doc.getFilm().scenes[n]?.directions ?? []),
    [s, text, kinds, breakdown, revision],
  );

  const look = useRef({ text, kinds, breakdown });
  look.current = { text, kinds, breakdown };

  const kindAt = (at: number): LineKind => {
    const { index } = lineAt(look.current.text, at);
    return look.current.kinds[index] ?? 'ACTION';
  };

  /** Puts a changed text in place, the caret with it. */
  const next = useRef<{ from: number; to: number } | null>(null);
  const change = (now: string, at: number, to = at): void => {
    next.current = { from: at, to };
    draft.type(now);
    // (the next key can come before the page is drawn again)
    look.current = { ...look.current, text: now, kinds: kindsOf(parseFountain(now)) };
    surface.current?.show(now, look.current.kinds);
    surface.current?.select(at, to);
    setClosed(false);
    setPicked(0);
    redraw((n) => n + 1);
  };
  const applied = (e: ScriptEdit): void => change(applyEdit(look.current.text, e), e.at);

  const place = (): void => {
    const el = surface.current;
    const sel = el?.selection();
    if (!el || !sel) return;
    const [at] = sel;
    lastAt.current = at;
    const now = look.current.text;
    const { index } = lineAt(now, at);
    if (meant.current && meant.current.index !== index) {
      meant.current = null;
      redraw((n) => n + 1);
    }
    const scene = sceneAt(look.current.breakdown.scenes, at);
    if (scene && story.scene.peek() !== scene.number) story.scene.value = scene.number;
    const line = el.lineAt(at);
    const box = pageRef.current?.getBoundingClientRect();
    const range = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
    const own = line?.getBoundingClientRect();
    if (!box || !own) return;
    const pad = parseFloat(getComputedStyle(line!).paddingLeft) || 0;
    setCaret({
      at: sel[0] === sel[1] ? at : -1,
      kind: kindAt(at),
      x: (range && range.width + range.left > 0 ? range.left : own.left + pad) - box.left,
      y: own.bottom - box.top,
    });
  };

  const onEdit = (from: number, to: number, put: string, how: string): void => {
    const { text: was } = look.current;
    const line = lineAt(was, from);
    const kind = kindAt(from);
    if (how.startsWith('history')) {
      draft.flush();
      run(how === 'historyUndo' ? 'ed.undo' : 'ed.redo', {}, 'ui');
      return;
    }
    if (how.startsWith('format')) {
      const mark =
        how === 'formatBold' ? '**' : how === 'formatItalic' ? '*' : how === 'formatUnderline' ? '_' : '';
      if (mark && to > from)
        change(
          was.slice(0, from) + mark + was.slice(from, to) + mark + was.slice(to),
          from,
          to + 2 * mark.length,
        );
      return;
    }
    if (put === '\n' && (how === 'insertParagraph' || how === 'insertLineBreak')) {
      const e = enter(was, from, to, kind, how === 'insertLineBreak');
      const goesOn = kind === 'CHARACTER' || kind === 'PARENTHETICAL';
      const { index } = lineAt(applyEdit(was, e), e.at);
      meant.current = goesOn && line.text.trim() ? { index, kind: 'DIALOGUE' } : null;
      applied(e);
      return;
    }
    let words = put;
    if (how === 'insertText' || how === 'insertCompositionText') {
      // names and headings are written in capitals
      const capitals = kind === 'CHARACTER' || kind === 'TRANSITION' || kind === 'SCENE_HEADING';
      if (capitals || isHeading(line.text)) words = put.toUpperCase();
    }
    let now = was.slice(0, from) + words + was.slice(to);
    const at = from + words.length;
    // the line has just become a heading: all of it in capitals
    const after = lineAt(now, at);
    if (put && isHeading(after.text) && !isHeading(line.text))
      now = now.slice(0, after.from) + after.text.toUpperCase() + now.slice(after.to);
    change(now, at);
  };

  // the hooks see the newest functions
  const hooks = useRef({ onEdit, place, change });
  hooks.current = { onEdit, place, change };
  useLayoutEffect(() => {
    const el = new ScriptSurface(pageRef.current!, {
      edit: (...a) => hooks.current.onEdit(...a),
      wrote: (t, at) => hooks.current.change(t, at),
      moved: () => hooks.current.place(),
    });
    surface.current = el;
    return () => {
      el.dispose();
      surface.current = null;
      draft.flush();
      draft.dispose();
    };
  }, [draft]);

  useLayoutEffect(() => {
    const el = surface.current;
    if (!el || el.composing) return;
    el.show(text, kinds);
    if (rewritten.text === text) el.mark(rewritten.marks);
    el.tell(told);
    const go = next.current ?? (places?.length === 2 ? { from: places[0], to: places[1] } : null);
    next.current = null;
    if (go) {
      el.select(go.from, go.to);
      place();
      // what is typed stays in sight
      if (text0.current !== text) el.lineAt(go.from)?.scrollIntoView({ block: 'nearest' });
    }
    text0.current = text;
  });

  // to a scene that was chosen elsewhere
  const goal = story.goal.value;
  useEffect(() => {
    if (!goal) return;
    show(goal.at);
  }, [goal]);
  const show = (at: number): void => {
    const el = surface.current;
    if (!el) return;
    pageRef.current?.focus({ preventScroll: true });
    el.select(at);
    el.lineAt(at)?.scrollIntoView({ block: 'start' });
  };

  useEffect(() => {
    const leave = () => draft.flush();
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, [draft]);

  const known = useMemo(
    () => ({
      names: [...breakdown.cast.map((c) => c.name), ...s.doc.getFilm().cast.map((r) => r.name)],
      places: breakdown.places.map((p) => p.place),
      scenes: breakdown.scenes,
    }),
    [breakdown],
  );
  const proposals =
    caret && caret.at >= 0 && !closed && caret.at <= text.length
      ? suggest(text, caret.at, caret.kind, known)
      : null;

  const take = (i: number): void => {
    if (!proposals) return;
    const option = proposals.options[i];
    const kind = caret!.kind;
    if (kind === 'CHARACTER' || kind === 'ACTION')
      meant.current = { index: lineAt(text, proposals.from).index, kind: 'CHARACTER' };
    applied({ ...proposals, text: option, at: proposals.from + option.length });
  };

  const make = (kind: SetKind): void => {
    const at = surface.current?.selection()?.[0] ?? caret?.at ?? -1;
    if (at < 0) return;
    const line = lineAt(text, at);
    pageRef.current?.focus({ preventScroll: true });
    if (!line.text.trim() && kind !== 'SCENE_HEADING' && kind !== 'PARENTHETICAL') {
      meant.current = kind === 'ACTION' ? null : { index: line.index, kind };
      change(text, at);
      return;
    }
    const e = setKind(text, at, kindAt(at), kind);
    meant.current =
      kind === 'CHARACTER' ? { index: lineAt(applyEdit(text, e), e.at).index, kind: 'CHARACTER' } : null;
    applied(e);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && ['z', 'y', 's'].includes(e.key.toLowerCase())) {
      draft.flush();
      if (e.key.toLowerCase() === 's') return;
      e.preventDefault();
      e.stopPropagation();
      run(e.key.toLowerCase() === 'y' || e.shiftKey ? 'ed.redo' : 'ed.undo', {}, 'ui');
      return;
    }
    if (proposals && !ctrl) {
      const n = proposals.options.length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setPicked((picked + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) {
        e.preventDefault();
        take(Math.min(picked, n - 1));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setClosed(true);
        return;
      }
    }
    if (e.key === 'Tab' && !e.shiftKey && caret && caret.at >= 0) {
      e.preventDefault();
      const empty = !lineAt(text, caret.at).text.trim();
      const to: Partial<Record<LineKind, SetKind>> = empty
        ? { CHARACTER: 'TRANSITION', TRANSITION: 'SCENE_HEADING', DIALOGUE: 'PARENTHETICAL' }
        : { CHARACTER: 'ACTION', ACTION: 'CHARACTER', DIALOGUE: 'PARENTHETICAL', PARENTHETICAL: 'DIALOGUE' };
      make(to[caret.kind] ?? (empty ? 'CHARACTER' : 'ACTION'));
    }
  };

  const chosen = story.scene.value;
  const shotsOf = new Map<string, number>();
  for (const x of story.told.value.film.shots)
    shotsOf.set(x.film.scene, (shotsOf.get(x.film.scene) ?? 0) + 1);
  const kindNow = caret ? (caret.kind === 'BLANK' ? 'ACTION' : caret.kind) : 'ACTION';
  // (the page keeps its caret while something else has the keys)
  const sceneNow = caret && breakdown.scenes.find((x) => x.heading && x.number === chosen);
  const lineNow = sceneNow?.lines.find((l) => l.from <= lastAt.current && l.to >= lastAt.current) ?? null;
  const isKnownKind = LINE_KINDS.some((k) => k.value === kindNow);
  return (
    <div class="column script" data-testid="script">
      <div class="script-bar">
        <SelectField
          value={isKnownKind ? kindNow : ''}
          testId="script-kind"
          title="What the line at the caret is (Tab changes it)"
          options={[...(isKnownKind ? [] : [{ value: '', label: 'Other' }]), ...LINE_KINDS]}
          onChange={(v) => v && make(v as SetKind)}
        />
        <span class="script-length" data-testid="script-length">
          {breakdown.scenes.length
            ? `${pagesOf(breakdown.eighths)} pages, about ${minutesOf(breakdown.seconds)} min`
            : 'No scenes yet'}
        </span>
        <i class="script-gap" />
        <button
          type="button"
          class="btn"
          title="Opens a script in Fountain format in place of this one"
          onClick={() => pickFiles('.fountain,.txt', (f) => void importMedia(f))}
        >
          Open…
        </button>
        <button type="button" class="btn" disabled={!text.trim()} onClick={() => save(text, breakdown.title)}>
          Save as file
        </button>
        <button
          type="button"
          class="btn primary"
          disabled={!breakdown.scenes.some((x) => x.heading)}
          title="People, places, shots, voices, acting, light and music, as far as they are missing"
          data-testid="script-make"
          onClick={() => {
            draft.flush();
            openDialog('new-film', { here: true });
          }}
        >
          Make the film…
        </button>
        <button
          type="button"
          class="btn"
          disabled={!breakdown.scenes.length}
          data-testid="script-shots"
          onClick={() => {
            draft.flush();
            openOperator('film.shots_from_script', chosen ? { scene: chosen } : {});
          }}
        >
          Shots from the script…
        </button>
        <button
          type="button"
          class="btn"
          title="Speak the lines yourself"
          disabled={!breakdown.scenes.some((x) => x.lines.length)}
          data-testid="script-voices"
          onClick={() => {
            draft.flush();
            openVoices(s, { scene: chosen });
          }}
        >
          Record voices
        </button>
      </div>
      {sceneNow && (
        <DirectionBar
          key={`${sceneNow.number}:${lineNow?.index ?? ''}`}
          s={s}
          scene={sceneNow}
          line={lineNow}
          shots={shotsOf.has(sceneNow.number)}
          onBefore={() => draft.flush()}
        />
      )}
      <div class="script-desk">
        <SceneList
          breakdown={breakdown}
          chosen={chosen}
          shots={shotsOf}
          rewritten={rewritten.scenes}
          palette={(n) => s.doc.getFilm().scenes[n]?.palette ?? []}
          onChoose={show}
        />
        <div class="script-scroll" ref={scrollRef}>
          <div class="script-sheet">
            <div
              ref={pageRef}
              class="script-page"
              contentEditable
              role="textbox"
              aria-multiline="true"
              aria-label="The script"
              spellcheck
              autocapitalize="sentences"
              data-testid="script-page"
              onKeyDown={onKeyDown}
              onBlur={() => draft.flush()}
            />
            {!text.trim() && (
              <div class="script-start">
                <p>
                  A scene begins with a line like <b>EXT. HARBOUR - MORNING</b>. Under it stands what is seen.
                  Press <kbd>Tab</kbd> in an empty line for a name, <kbd>Enter</kbd> after it for what is
                  said.
                </p>
                <button
                  type="button"
                  class="btn"
                  data-testid="script-example"
                  onClick={() => change(EXAMPLE, EXAMPLE.length)}
                >
                  Begin with an example
                </button>
              </div>
            )}
            {proposals && caret && (
              <ul
                class="script-proposals"
                role="listbox"
                style={{ left: `${Math.max(0, caret.x)}px`, top: `${caret.y}px` }}
                data-testid="script-proposals"
              >
                {proposals.options.map((o, i) => (
                  <li
                    key={o}
                    role="option"
                    aria-selected={i === picked}
                    class={i === picked ? 'on' : ''}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      take(i);
                    }}
                  >
                    {o}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function save(text: string, title: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = `${(title || 'Script').replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'Script'}.fountain`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** The scenes beside the page: how long each is, its colours, and how many shots it has. */
function SceneList(p: {
  breakdown: ScriptBreakdown;
  chosen: string | null;
  shots: ReadonlyMap<string, number>;
  /** Those with words their shots do not have yet. */
  rewritten: ReadonlySet<string>;
  palette: (scene: string) => readonly string[];
  onChoose: (at: number) => void;
}) {
  let section = '';
  return (
    <nav class="script-scenes" aria-label="Scenes" data-testid="script-scenes">
      {p.breakdown.scenes
        .filter((x) => x.heading)
        .map((x) => {
          const head = x.section && x.section !== section ? (section = x.section) : null;
          const n = p.shots.get(x.number) ?? 0;
          const colors = p.palette(x.number);
          return (
            <>
              {head && <h4 key={`s${x.index}`}>{head}</h4>}
              <button
                key={x.index}
                type="button"
                class={x.number === p.chosen ? 'on' : ''}
                data-testid="script-scene"
                title={x.synopsis || x.heading}
                onClick={() => p.onChoose(x.from)}
              >
                <i class={`script-hour ${(x.daytime || 'none').toLowerCase()}`}>
                  {colors.map((c) => (
                    <b key={c} style={{ background: c }} />
                  ))}
                </i>
                <span>
                  <strong>
                    {x.number}. {x.place || x.heading}
                  </strong>
                  <small>
                    {[
                      x.int_ext.replace('_', '/').toLowerCase(),
                      x.time.toLowerCase(),
                      minutesOf(x.seconds),
                      n ? `${n} shot${n > 1 ? 's' : ''}` : 'no shots',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    {p.rewritten.has(x.number) && <em data-testid="script-rewritten"> · rewritten</em>}
                  </small>
                </span>
              </button>
            </>
          );
        })}
      {!p.breakdown.scenes.length && <p>The scenes of the script stand here.</p>}
    </nav>
  );
}
