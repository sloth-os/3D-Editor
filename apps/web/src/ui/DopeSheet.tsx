import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { channelsOf, type ChannelGroup, type KeyShift } from '@3d-editor/core';
import { registry, run } from '../editor/editor';
import { shownFrame } from '../editor/shown-frame';
import { filmRevisionOf, sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { Checkbox, NumberField } from './fields/fields';
import { Icon } from './icons';
import {
  NO_KEYS,
  choose,
  choosesAll,
  chosenColumns,
  dopeRows,
  extentOf,
  keyColumns,
  keyRefs,
  keysOf,
  opensByDefault,
  presentKeys,
  shiftedKeys,
  stretchTo,
  type ChoiceMode,
  type DopeRow,
  type KeyColumns,
  type KeySelection,
} from './time/dope-rows';
import { dopeStateOf } from './time/dope-state';
import { DopeNames } from './time/DopeNames';
import {
  TIME_COLORS,
  paintGround,
  paintKeys,
  paintOutside,
  paintPlayhead,
  paintRuler,
  rulerHeight,
  shotOnRuler,
} from './time/paint';
import { sceneMarks } from './time/ruler-marks';
import type { TimeDrag, TimeMap, TimePoint } from './time/time-canvas';
import { formatFrame, nearest, snapFrame, sortedFrames, type TimeCount } from './time/time-view';
import { TimeCanvasView, TimeSlider, TimeUnitButton, timeUnit } from './time/TimeCanvasView';
import { timeViewOf, useTimeCanvas } from './time/use-time-canvas';

/*
 * Dope Sheet (docs/film-interface.md): when things move. Rows for objects and what belongs to them, keys
 * chosen by click, box or name, moved and stretched in time on the time canvas. Every drag is shown as it
 * will be stored and is one operator on release.
 */

/** The strip under the ruler with the bar over the chosen keys. */
const BAR_H = 13;
/** Pixels within which a key, or an end of the bar, is hit: by a mouse, by a finger. */
const REACH = 7;
const TOUCH_REACH = 18;

/** Moves of the chosen keys that an undo finds them again after. */
const MOVES_KEPT = 50;

/** Rows are taller where fingers are the pointer. */
const rowHeight = (): number => (window.matchMedia?.('(pointer: coarse)').matches ? 28 : 20);

/** What is being dragged, for the painting: never in the document before the release. */
interface Live {
  shift?: KeyShift;
  /** What the shift says, at the pointer. */
  note?: string;
  snapped?: number | null;
  /** A box: corners in frames and pixels of the rows; and what would be chosen. */
  box?: { f0: number; f1: number; y0: number; y1: number };
  choice?: KeySelection;
}

/** The empty place of the sheet: what to do to see keys. */
function Empty(p: { top: number; onlySelected: boolean; onShowAll: () => void }) {
  return (
    <div class="dope-empty" style={{ top: `${p.top}px` }} data-testid="dopesheet-empty">
      <p>
        {p.onlySelected
          ? 'Nothing that is selected is animated. Press I in the viewport to insert keyframes.'
          : 'No animation in this scene yet. Press I in the viewport to insert keyframes.'}
      </p>
      {p.onlySelected && (
        <button type="button" class="btn" onClick={p.onShowAll}>
          Show everything animated
        </button>
      )}
    </div>
  );
}

export function DopeSheet({ session: s }: { session: ProjectSession }) {
  const revision = sceneRevisionOf(s).value;
  const film = filmRevisionOf(s).value;
  const state = dopeStateOf(s);
  const onlySelected = state.onlySelected.value;
  const ids = onlySelected ? s.state.$selectedIds.value : null;
  const opened = state.open.value;
  const scene = s.doc.getScene();
  const range = { start: scene.frame_start, end: scene.frame_end };
  const count: TimeCount = { unit: timeUnit.value, fps: scene.fps, origin: scene.frame_start };
  const [ROW] = useState(rowHeight);

  const groups = useMemo(
    () => channelsOf(s.doc, ids ?? [...s.doc.objectIds(), 'world', 'scene']),
    [s, revision, ids],
  );
  const isOpen = (g: ChannelGroup) => opened.get(g.id) ?? opensByDefault(g);
  const rows = useMemo(() => dopeRows(groups, isOpen), [groups, opened]);
  const everything = rows[0]?.channels ?? [];
  const marks = useMemo(() => sceneMarks(s.doc), [s, film]);
  const columnsCache = useMemo(() => new Map<string, KeyColumns>(), [groups]);
  const columns = (r: DopeRow): KeyColumns => {
    let c = columnsCache.get(r.id);
    if (!c) columnsCache.set(r.id, (c = keyColumns(r.channels)));
    return c;
  };

  // ---------------------------------------------------------------- the chosen keys

  // where the last moves took the chosen keys: undone and redone, the same keys stay chosen
  const moves = useRef<readonly KeySelection[]>([]);
  const present = (): KeySelection => {
    const sel = state.selection.peek();
    if (!sel.size) return NO_KEYS;
    const there = presentKeys(everything, sel);
    if (choosesAll(there, sel)) return sel;
    const at = moves.current.indexOf(sel);
    if (at < 0) return there;
    // (the nearest step whose keys are all there)
    const near = moves.current
      .map((keys, i) => ({ keys, away: Math.abs(i - at) }))
      .sort((a, b) => a.away - b.away);
    return near.find(({ keys }) => choosesAll(presentKeys(everything, keys), keys))?.keys ?? there;
  };
  const chosenSignal = state.selection.value;
  const selection = useMemo(present, [groups, everything, chosenSignal]);
  useEffect(() => {
    if (moves.current.includes(selection)) state.selection.value = selection;
  }, [selection]);
  const extent = useMemo(() => extentOf(selection), [selection]);
  const pick = (more: KeySelection, mode: ChoiceMode) =>
    (state.selection.value = choose(present(), more, mode));

  /** Moves the chosen keys: one operator, and they stay chosen where they land. */
  const move = (keys: KeySelection, shift: KeyShift): void => {
    const { delta = 0, scale = 1, pivot, round = false } = shift;
    if (!keys.size || (delta === 0 && scale === 1)) return;
    const params =
      scale === 1 ? { keys: keyRefs(keys), delta } : { keys: keyRefs(keys), delta, scale, pivot, round };
    if (!run('anim.keyframes_move', params, 'ui')) return;
    const after = shiftedKeys(keys, shift);
    const at = moves.current.indexOf(keys);
    moves.current = [...(at < 0 ? [keys] : moves.current.slice(0, at + 1)), after].slice(-MOVES_KEPT);
    state.selection.value = after;
  };
  const remove = () => {
    const keys = keyRefs(present());
    if (keys.length && run('anim.keyframes_remove', { keys }, 'ui')) state.selection.value = NO_KEYS;
  };
  const interpolate = (interpolation: string) => {
    const keys = keyRefs(present());
    if (keys.length && registry.has('anim.keyframes_edit'))
      run(
        'anim.keyframes_edit',
        { keys: keys.map((k) => ({ curve: k.fcurve, frame: k.frame, interpolation })) },
        'ui',
      );
    else run('anim.interpolation_type', { type: interpolation }, 'ui');
  };

  // ---------------------------------------------------------------- painting

  const live = useRef<Live>({});
  const chosenCache = useRef<{
    of: unknown;
    by: KeySelection;
    map: Map<string, ReturnType<typeof chosenRow>>;
  }>();
  const chosenRow = (r: DopeRow, sel: KeySelection) => {
    const { all, some } = chosenColumns(r.channels, sel);
    const away = new Set([...all, ...some]);
    return { all, some, rest: away.size ? columns(r).frames.filter((f) => !away.has(f)) : columns(r).frames };
  };
  const chosenIn = (r: DopeRow, sel: KeySelection) => {
    if (chosenCache.current?.of !== groups || chosenCache.current.by !== sel)
      chosenCache.current = { of: groups, by: sel, map: new Map() };
    const { map } = chosenCache.current;
    let c = map.get(r.id);
    if (!c) map.set(r.id, (c = chosenRow(r, sel)));
    return c;
  };

  const barTop = rulerHeight(marks);
  const top = barTop + BAR_H;
  const landed = (frame: number, shift: KeyShift | undefined): number => {
    if (!shift) return frame;
    return [...shiftedKeys(new Map([['', new Set([frame])]]), shift).get('')!][0];
  };

  const paint = (g: CanvasRenderingContext2D, m: TimeMap) => {
    const { shift, choice } = live.current;
    const sel = choice ?? selection;
    g.fillStyle = TIME_COLORS.background;
    g.fillRect(0, 0, m.width, m.height);
    const first = Math.floor(m.scroll / ROW);
    const last = Math.min(rows.length, Math.ceil((m.scroll + m.height - top) / ROW));
    const yOf = (i: number) => top + i * ROW - m.scroll;
    for (let i = first; i < last; i++) {
      g.fillStyle = ROW_COLORS[rows[i].kind] ?? (i % 2 ? '#2e2e2e' : '#2b2b2b');
      g.fillRect(0, yOf(i), m.width, ROW);
    }
    paintGround(g, m, count, true);
    for (let i = first; i < last; i++) {
      const r = rows[i];
      const y = yOf(i) + ROW / 2;
      const { frames, held } = columns(r);
      const c = chosenIn(r, sel);
      g.globalAlpha = r.muted || r.driven ? 0.4 : 1;
      // holds: nothing changes from this key to the next
      g.fillStyle = TIME_COLORS.hold;
      const moving = shift ? new Set([...c.all, ...c.some]) : null;
      for (let k = 0; k < held.length; k++) {
        if (!held[k] || moving?.has(frames[k]) || moving?.has(frames[k + 1])) continue;
        const x0 = m.toX(frames[k]);
        const x1 = m.toX(frames[k + 1]);
        if (x1 < 0 || x0 > m.width) continue;
        g.fillRect(x0, y - 2.5, x1 - x0, 5);
      }
      const radius = r.kind === 'channel' ? 4 : 4.75;
      paintKeys(g, m, c.rest, y, TIME_COLORS.key, radius);
      if (shift) {
        paintKeys(g, m, c.some, y, TIME_COLORS.key, radius);
        const there = sortedFrames([...c.all, ...c.some].map((f) => landed(f, shift)));
        paintKeys(g, m, there, y, TIME_COLORS.selected, radius);
      } else {
        paintKeys(g, m, c.some, y, TIME_COLORS.partly, radius);
        paintKeys(g, m, c.all, y, TIME_COLORS.selected, radius);
      }
      g.globalAlpha = 1;
    }
    paintOutside(g, m, range);
    // the strip of the bar hides rows scrolled under it
    g.fillStyle = '#262626';
    g.fillRect(0, barTop, m.width, BAR_H);
    const { shift: s2 } = live.current;
    if (extent && extent.frames.length > 1 && !choice) {
      const x0 = m.toX(landed(extent.start, s2));
      const x1 = m.toX(landed(extent.end, s2));
      const y = barTop + BAR_H / 2;
      g.fillStyle = 'rgba(255,160,64,0.35)';
      g.fillRect(x0, y - 2, x1 - x0, 4);
      g.fillStyle = TIME_COLORS.selected;
      for (const x of [x0, x1]) {
        g.beginPath();
        g.roundRect(x - 3, barTop + 1.5, 6, BAR_H - 3, 2);
        g.fill();
      }
    }
    paintRuler(g, { ...m, top: barTop }, count, marks);
  };

  const paintOver = (g: CanvasRenderingContext2D, m: TimeMap) => {
    paintPlayhead(g, m, s.state.$frame.peek(), count);
    const { box, note, snapped, shift } = live.current;
    if (box) {
      const x = m.toX(Math.min(box.f0, box.f1));
      const w = Math.abs(box.f1 - box.f0) * m.view.ppf;
      const y0 = Math.max(top, top + Math.min(box.y0, box.y1) - m.scroll);
      const y1 = top + Math.max(box.y0, box.y1) - m.scroll;
      g.fillStyle = TIME_COLORS.box;
      g.fillRect(x, y0, w, y1 - y0);
      g.strokeStyle = TIME_COLORS.boxEdge;
      g.lineWidth = 1;
      g.setLineDash([4, 3]);
      g.strokeRect(x + 0.5, y0 + 0.5, w, y1 - y0);
      g.setLineDash([]);
    }
    if (shift && snapped != null) {
      g.fillStyle = TIME_COLORS.keyAtFrame;
      g.fillRect(m.toX(snapped) - 0.5, barTop, 1, m.height);
    }
    if (shift && note && extent) {
      g.font = '11px system-ui, sans-serif';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      const w = g.measureText(note).width + 12;
      const x = Math.min(m.width - w - 4, Math.max(4, m.toX(landed(extent.end, shift)) + 10));
      g.fillStyle = 'rgba(20,20,20,0.92)';
      g.beginPath();
      g.roundRect(x, top + 3, w, 18, 4);
      g.fill();
      g.fillStyle = '#ffd9b0';
      g.fillText(note, x + 6, top + 12.5);
    }
  };

  // ---------------------------------------------------------------- gestures

  const redraw = () => refs.canvas.current?.invalidate();
  const scrub = (p: TimePoint) => (s.state.frame = Math.max(-100_000, Math.round(p.frame)));

  /** The keys under a point: those of one column of a row. */
  const hit = (p: TimePoint, m: TimeMap): { keys: KeySelection; frame: number } | null => {
    const r = p.rowY >= 0 ? rows[Math.floor(p.rowY / ROW)] : undefined;
    if (!r) return null;
    const frame = nearest(columns(r).frames, p.frame, (p.touch ? TOUCH_REACH : REACH) / m.view.ppf);
    return frame === null ? null : { frame, keys: keysOf(r.channels, (f) => f === frame) };
  };

  /** What of the bar over the chosen keys is under a point. */
  const bar = (p: TimePoint, m: TimeMap): 'start' | 'end' | 'all' | null => {
    const e = extentOf(present());
    const slop = p.touch ? 9 : 0;
    if (!e || e.frames.length < 2 || p.y < barTop - slop / 2 || p.y >= top + slop) return null;
    const reach = p.touch ? TOUCH_REACH : REACH;
    const start = Math.abs(p.x - m.toX(e.start));
    const end = Math.abs(p.x - m.toX(e.end));
    if (Math.min(start, end) <= reach) return start < end ? 'start' : 'end';
    return p.frame > e.start && p.frame < e.end ? 'all' : null;
  };

  /** Frames a drag of `keys` stops at: the current one, markers, ends of shots, keys that stay. */
  const targets = (keys: KeySelection): number[] =>
    sortedFrames([
      Math.round(s.state.frame),
      ...marks.markers.map((k) => k.frame),
      ...marks.shots.flatMap((x) => [x.start, x.end]),
      ...(rows[0] ? chosenRow(rows[0], keys).rest : []),
    ]);

  const signed = (n: number) => `${n > 0 ? '+' : ''}${Number.isInteger(n) ? n : n.toFixed(2)}`;

  const dragKeys = (from: TimePoint, anchor: number, edge: 'start' | 'end' | null): TimeDrag => {
    const keys = present();
    const reach = extentOf(keys)!;
    const stops = targets(keys);
    const end = (done: boolean) => {
      const { shift } = live.current;
      live.current = {};
      if (done && shift) move(keys, shift);
      redraw();
    };
    return {
      move(p, m) {
        const at = anchor + p.frame - from.frame;
        const free = p.mods.ctrl;
        const to = free
          ? { frame: Math.round(at * 100) / 100, snapped: null }
          : snapFrame(at, stops, m.view.ppf);
        if (edge) {
          const shift = { ...stretchTo(reach, edge, to.frame), round: !free };
          const [a, b] = [landed(reach.start, shift), landed(reach.end, shift)];
          live.current = {
            shift,
            snapped: to.snapped,
            note: `${formatFrame(a, count)} – ${formatFrame(b, count)}  ×${shift.scale!.toFixed(2)}`,
          };
        } else {
          const delta = free || to.snapped !== null ? to.frame - anchor : Math.round(at - anchor);
          live.current = {
            shift: { delta },
            snapped: to.snapped,
            note: `${signed(delta)}  ${formatFrame(anchor + delta, count)}`,
          };
        }
        redraw();
      },
      commit: () => end(true),
      cancel: () => end(false),
    };
  };

  const dragBox = (from: TimePoint): TimeDrag => {
    const before = present();
    const mode: ChoiceMode = from.mods.ctrl ? 'remove' : from.mods.shift || from.touch ? 'add' : 'set';
    const end = (done: boolean) => {
      const { choice } = live.current;
      live.current = {};
      if (done && choice) state.selection.value = choice;
      redraw();
    };
    return {
      move(p) {
        const box = { f0: from.frame, f1: p.frame, y0: from.rowY, y1: p.rowY };
        const [f0, f1] = [Math.min(box.f0, box.f1), Math.max(box.f0, box.f1)];
        const a = Math.max(0, Math.floor(Math.min(box.y0, box.y1) / ROW));
        const b = Math.floor(Math.max(box.y0, box.y1) / ROW);
        const covered = new Map(rows.slice(a, b + 1).flatMap((r) => r.channels.map((c) => [c.key, c])));
        const inside = keysOf([...covered.values()], (f) => f >= f0 && f <= f1);
        live.current = { box, choice: choose(before, inside, mode) };
        redraw();
      },
      commit: () => end(true),
      cancel: () => end(false),
    };
  };

  const refs = useTimeCanvas(
    {
      view: timeViewOf(s, 'scene'),
      range,
      extent: rows[0]
        ? {
            start: columns(rows[0]).frames[0] ?? range.start,
            end: columns(rows[0]).frames.at(-1) ?? range.end,
          }
        : undefined,
      zooms: true,
      top,
      rows: { height: rows.length * ROW, scroll: state.scroll },
      paint,
      paintOver,
      press(p, m) {
        if (p.y < barTop) scrub(p);
        // (a finger chooses when it is lifted: it may be about to scroll)
        else if (!p.touch && !bar(p, m)) {
          const h = hit(p, m);
          if (h && p.mods.shift) pick(h.keys, 'toggle');
          else if (h && !choosesAll(present(), h.keys)) pick(h.keys, 'set');
        }
      },
      click(p, m, n) {
        if (p.y < barTop) {
          if (n < 2) return;
          const shot = shotOnRuler(marks, m, p.x, p.y);
          refs.canvas.current?.fit(shot ? { start: shot.start, end: shot.end + 1 } : undefined);
          return;
        }
        if (bar(p, m)) return;
        const h = hit(p, m);
        if (h && !p.mods.shift) pick(h.keys, 'set');
        else if (!h && !p.mods.shift) state.selection.value = NO_KEYS;
      },
      hold(p, m) {
        const h = p.y >= barTop && !bar(p, m) ? hit(p, m) : null;
        if (h) pick(h.keys, 'toggle');
        else if (p.rowY >= 0)
          // a small box under the finger says that a drag now draws one
          live.current = {
            box: {
              f0: p.frame - 12 / m.view.ppf,
              f1: p.frame + 12 / m.view.ppf,
              y0: p.rowY - 12,
              y1: p.rowY + 12,
            },
          };
        redraw();
        const clear = () => {
          if (live.current.box && !live.current.choice) live.current = {};
          redraw();
        };
        window.addEventListener('pointerup', clear, { once: true });
      },
      drag(from, m, held) {
        if (from.y < barTop) return { move: scrub, commit: () => undefined };
        const part = bar(from, m);
        if (part) {
          const e = extentOf(present())!;
          return dragKeys(from, part === 'end' ? e.end : e.start, part === 'all' ? null : part);
        }
        const h = hit(from, m);
        if (h && choosesAll(present(), h.keys)) return dragKeys(from, h.frame, null);
        if (h && from.mods.shift) return null;
        return !from.touch || held ? dragBox(from) : null;
      },
      cursor(p, m) {
        if (p.y < barTop) return 'col-resize';
        const part = bar(p, m);
        if (part) return part === 'all' ? 'grab' : 'ew-resize';
        return hit(p, m) ? 'pointer' : 'default';
      },
    },
    () => ({ frame: s.state.$frame.value, playing: s.view.playing.value }),
  );

  // ---------------------------------------------------------------- keys

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    const c = refs.canvas.current;
    const act = (): boolean => {
      if (e.ctrlKey || e.metaKey) return false;
      if (e.code === 'KeyA' || e.key === 'a') {
        state.selection.value = e.altKey ? NO_KEYS : keysOf(everything);
        return true;
      }
      if (e.altKey) {
        const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        if (by) move(present(), { delta: by * (e.shiftKey ? 10 : 1) });
        return by !== 0;
      }
      if (e.key === 'Delete' || e.key === 'Backspace' || e.key === 'x') remove();
      else if (e.key === 'Home') c?.fit();
      else if (e.key === '+' || e.key === '=') c?.zoom(1.4);
      else if (e.key === '-') c?.zoom(1 / 1.4);
      else return false;
      return true;
    };
    if (!act()) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const stretch = (edge: 'start' | 'end', to: number) =>
    extent && move(present(), { ...stretchTo(extent, edge, to), round: true });
  const canStretch = !!extent && extent.frames.length > 1;
  const scopeNote = selection.size
    ? 'the chosen keys'
    : 'all keys of the selected objects (choose keys to change only those)';

  return (
    <div
      class="column dope"
      style={{ height: '100%' }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <div class="area-header time-header" style={{ gap: '8px' }}>
        <Checkbox
          value={onlySelected}
          label="Only Selected"
          onChange={(v) => (state.onlySelected.value = v)}
        />
        <button
          class="btn flat"
          disabled={!selection.size}
          title="Delete the chosen keys (X)"
          onClick={remove}
        >
          Delete Keys
        </button>
        {(['LINEAR', 'BEZIER', 'CONSTANT'] as const).map((t) => (
          <button
            key={t}
            class="btn flat"
            title={`How ${scopeNote} lead to the next one`}
            onClick={() => interpolate(t)}
          >
            {t[0] + t.slice(1).toLowerCase()}
          </button>
        ))}
        {canStretch && (
          <span class="dope-range">
            <span class="hint">From</span>
            <NumberField
              value={extent.start}
              integer
              testId="keys-from"
              onChange={(v, f) => f && stretch('start', v)}
            />
            <span class="hint">To</span>
            <NumberField
              value={extent.end}
              integer
              testId="keys-to"
              onChange={(v, f) => f && stretch('end', v)}
            />
          </span>
        )}
        <span class="hint" role="status" data-testid="dopesheet-status">
          {extent
            ? `${extent.keys} key${extent.keys === 1 ? '' : 's'}${canStretch ? `, frames ${formatNumber(extent.start)} to ${formatNumber(extent.end)}` : `, frame ${formatNumber(extent.start)}`}`
            : rows.length
              ? 'Click a key or a name, or draw a box'
              : ''}
        </span>
        <span style={{ marginLeft: 'auto' }} />
        <button
          type="button"
          class="btn flat icon"
          title="Show the whole range (Home)"
          aria-label="Show the whole range"
          data-testid="time-fit"
          onClick={() => refs.canvas.current?.fit()}
        >
          <Icon name="fit" />
        </button>
        <TimeUnitButton />
      </div>
      <div class="dope-body">
        <DopeNames
          rows={rows}
          rowHeight={ROW}
          top={top}
          scroll={state.scroll}
          onScroll={(dy) => refs.canvas.current?.scrollBy(dy)}
          chosen={(r) => choosesAll(selection, keysOf(r.channels))}
          onChoose={(r, more) => pick(keysOf(r.channels), more ? 'toggle' : 'set')}
          onOpen={(r, open) => (state.open.value = new Map(opened).set(r.id, open))}
        />
        <TimeCanvasView refs={refs} testId="dopesheet" label="Keys over time">
          <TimeSlider
            frame={() => shownFrame(s)}
            range={range}
            count={count}
            height={barTop}
            onFrame={(f) => (s.state.frame = f)}
          />
          {!rows.length && (
            <Empty
              top={top + 12}
              onlySelected={onlySelected}
              onShowAll={() => (state.onlySelected.value = false)}
            />
          )}
        </TimeCanvasView>
      </div>
    </div>
  );
}

const formatNumber = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

const ROW_COLORS: Partial<Record<DopeRow['kind'], string>> = {
  summary: '#3a3a3a',
  object: '#353535',
  world: '#353535',
  scene: '#353535',
};
