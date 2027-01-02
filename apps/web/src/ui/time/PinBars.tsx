import type { Signal } from '@preact/signals';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Icon } from '../icons';
import { chosenPin, dragged, isSame, pinBars, removePin, retimePin, type PinBar, type PinEnd } from './pins';
import { fitRange, frameToX, type FrameRange, type TimeView } from './time-view';
import './pins.css';

/** Height of a row of bars in pixels, as pins.css has it. */
export const PIN_ROW = matchMedia('(pointer: coarse)').matches ? 22 : 14;

/** The pins of what is chosen, for a component that shows them. */
export function usePinBars(s: ProjectSession, ids: readonly string[]): PinBar[] {
  const revision = sceneRevisionOf(s).value;
  return useMemo(() => pinBars(s.doc, ids), [s, revision, ids]);
}

interface Drag {
  id: number;
  x: number;
  end: PinEnd;
  moved: boolean;
}

/**
 * One pin as a bar over the time: dragged it goes elsewhere, an end of it makes it longer or shorter, a click
 * chooses it. What is shown while it is dragged is stored once, when it is let go.
 */
export function PinBarItem({ s, bar, view }: { s: ProjectSession; bar: PinBar; view: TimeView }) {
  const drag = useRef<Drag | null>(null);
  const [now, setNow] = useState<{ from: number; until: number } | null>(null);
  const of = chosenPin(s);
  const { pin } = bar;
  const shown = now ?? pin;
  const left = frameToX(view, shown.from);
  const width = Math.max(4, (shown.until - shown.from) * view.ppf);
  const on = isSame(of.value, bar);

  const start = (end: PinEnd) => (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).closest('.pin-bar')!.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, end, moved: false };
    of.value = { arm: bar.arm, id: bar.id };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    e.stopPropagation();
    const by = e.clientX - d.x;
    if (!d.moved && Math.abs(by) < 3) return;
    d.moved = true;
    setNow(dragged(pin, d.end, by / view.ppf));
  };
  const stop = (store: boolean) => (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    e.stopPropagation();
    drag.current = null;
    if (store && now) retimePin(bar, pin, now);
    setNow(null);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && drag.current) {
      drag.current = null;
      setNow(null);
    } else if (e.key === 'Delete' || e.key === 'Backspace') removePin(s, bar);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      retimePin(bar, pin, dragged(pin, e.shiftKey ? 'until' : 'both', e.key === 'ArrowLeft' ? -1 : 1));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const side = /\.([LR])$/.exec(pin.part)?.[1] ?? 'mid';
  return (
    <div
      class={`pin-bar ${side} ${on ? 'on' : ''}`}
      style={{ left: `${left}px`, width: `${width}px` }}
      role="button"
      tabIndex={0}
      aria-pressed={on}
      aria-label={`${bar.who}: ${bar.words}, frames ${shown.from} to ${shown.until}`}
      title={`${bar.words}: ${shown.from} to ${shown.until}. Drag it or its ends, Delete takes it out`}
      data-testid={`pin-bar-${bar.id}`}
      onPointerDown={start('both')}
      onPointerMove={move}
      onPointerUp={stop(true)}
      onPointerCancel={stop(false)}
      onKeyDown={key}
    >
      <span class="pin-end" data-end="from" onPointerDown={start('from')} />
      <span class="pin-name">{bar.words}</span>
      <span class="pin-end" data-end="until" onPointerDown={start('until')} />
    </div>
  );
}

/** What part of the time shows over the width of an element. */
export function useTimeView(view: Signal<TimeView | null>, range: FrameRange) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  return { host, view: view.value ?? fitRange(range, width || 1), width };
}

/** The bars at the lower edge of a time canvas. */
export function PinLanes(p: {
  s: ProjectSession;
  bars: readonly PinBar[];
  view: Signal<TimeView | null>;
  range: FrameRange;
}) {
  const { host, view, width } = useTimeView(p.view, p.range);
  const rows = Math.max(...p.bars.map((b) => b.lane)) + 1;
  return (
    <div class="pin-lanes" ref={host} style={{ height: `${rows * PIN_ROW}px` }} data-testid="pin-lanes">
      {width > 0 &&
        p.bars.map((b) => (
          <div key={`${b.arm}/${b.id}`} class="pin-lane" style={{ top: `${b.lane * PIN_ROW}px` }}>
            <PinBarItem s={p.s} bar={b} view={view} />
          </div>
        ))}
    </div>
  );
}

/** The chosen pin in words, with the button that takes it out. */
export function ChosenPin({ s, bars }: { s: ProjectSession; bars: readonly PinBar[] }) {
  const ref = chosenPin(s).value;
  const bar = bars.find((b) => isSame(b, ref));
  if (!bar) return null;
  return (
    <span class="pin-chosen" data-testid="pin-chosen">
      <span class="pin-words">
        {bar.words} {bar.pin.from}–{bar.pin.until}
      </span>
      <button
        type="button"
        class="btn flat icon"
        title="Let go: take this pin out (Delete)"
        aria-label="Let go"
        data-testid="pin-remove"
        onClick={() => removePin(s, bar)}
      >
        <Icon name="close" size={12} />
      </button>
    </span>
  );
}

/** A pin in the channel list of the Graph Editor: its name, and its bar over the time the graph shows. */
export function PinRow(p: {
  s: ProjectSession;
  bar: PinBar;
  depth: number;
  view: Signal<TimeView | null>;
  range: FrameRange;
  /** Width of the graph, whose time the bar is on. */
  graph: number;
}) {
  const { host, width } = useTimeView(p.view, p.range);
  const big = p.view.value ?? fitRange(p.range, p.graph || 600);
  // as much of the time as the graph shows, in a smaller space
  const view = { t0: big.t0, ppf: (big.ppf * width) / Math.max(1, p.graph || 600) };
  const of = chosenPin(p.s);
  const on = isSame(of.value, p.bar);
  return (
    <div
      class={`dope-name graph-name graph-pin ${on ? 'on' : ''}`}
      role="treeitem"
      aria-selected={on}
      style={{ paddingLeft: `calc(${p.depth} * var(--dope-indent) + 2px)` }}
      data-testid={`graph-pin-${p.bar.id}`}
    >
      <button
        type="button"
        class="pin-label"
        title={p.bar.words}
        onClick={() => (of.value = { arm: p.bar.arm, id: p.bar.id })}
      >
        {p.bar.words}
      </button>
      <div class="pin-track" ref={host}>
        {width > 0 && <PinBarItem s={p.s} bar={p.bar} view={view} />}
      </div>
      <button
        type="button"
        class="graph-switch"
        aria-label={`Let go: ${p.bar.words}`}
        title="Let go: take this pin out"
        onClick={() => removePin(p.s, p.bar)}
      >
        <Icon name="close" size={10} />
      </button>
    </div>
  );
}
