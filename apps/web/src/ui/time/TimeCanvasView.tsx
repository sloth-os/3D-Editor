import type { ComponentChildren } from 'preact';
import { signal } from '@preact/signals';
import type { ReadonlySignal } from '@preact/signals';
import { readStorage, writeStorage } from '../../app/safe-storage';
import type { TimeCanvasRefs } from './use-time-canvas';
import { TIME_UNITS, formatFrame, type FrameRange, type TimeCount, type TimeUnit } from './time-view';

/** The elements of a time canvas (useTimeCanvas); `children` lie over it. */
export function TimeCanvasView(p: {
  refs: TimeCanvasRefs;
  class?: string;
  testId?: string;
  /** Names what is on it, for those who do not see it; without one the children speak for it. */
  label?: string;
  children?: ComponentChildren;
}) {
  return (
    <div
      ref={p.refs.host}
      class={`time-canvas ${p.class ?? ''}`}
      data-testid={p.testId}
      {...(p.label ? { role: 'group', 'aria-label': p.label, tabIndex: 0 } : {})}
    >
      <canvas ref={p.refs.base} aria-hidden="true" />
      <canvas ref={p.refs.over} aria-hidden="true" />
      {p.children}
    </div>
  );
}

/**
 * The current frame as a slider over the ruler, for keyboards and screen readers; pointers go through
 * to the canvas under it. The arrow keys step, with Shift to the ends as everywhere in the editor.
 */
export function TimeSlider(p: {
  /** Reads the frame it shows (shownFrame: it rests while the animation plays); followed by the slider alone. */
  frame: () => number;
  range: FrameRange;
  count: TimeCount;
  height?: number;
  onFrame: (frame: number) => void;
}) {
  const shown = Math.round(p.frame());
  const go = (e: KeyboardEvent, frame: number) => {
    e.preventDefault();
    e.stopPropagation();
    p.onFrame(frame);
  };
  return (
    <div
      class="time-slider"
      role="slider"
      tabIndex={0}
      data-testid="time-slider"
      style={{ height: p.height === undefined ? '100%' : `${p.height}px` }}
      aria-label="Current frame"
      aria-valuemin={p.range.start}
      aria-valuemax={p.range.end}
      aria-valuenow={shown}
      aria-valuetext={
        p.count.unit === 'frames' ? `frame ${shown}` : `${formatFrame(shown, p.count)}, frame ${shown}`
      }
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key === 'Home') go(e, p.range.start);
        else if (e.key === 'End') go(e, p.range.end);
        else if (e.key === 'PageUp') go(e, shown + 10);
        else if (e.key === 'PageDown') go(e, shown - 10);
      }}
    />
  );
}

const UNIT_KEY = '3d-editor:time-unit';
const chosenUnit = signal<TimeUnit>(TIME_UNITS.find((u) => u === readStorage(UNIT_KEY)) ?? 'frames');
/** What the rulers count in, kept for this browser. */
export const timeUnit: ReadonlySignal<TimeUnit> = chosenUnit;

export function setTimeUnit(unit: TimeUnit): void {
  chosenUnit.value = unit;
  writeStorage(UNIT_KEY, unit);
}

const UNIT_LABELS: Readonly<Record<TimeUnit, string>> = {
  frames: 'Frames',
  seconds: 'Seconds',
  timecode: 'Timecode',
};

/** Chooses what the rulers count in. */
export function TimeUnitButton() {
  const unit = timeUnit.value;
  const next = TIME_UNITS[(TIME_UNITS.indexOf(unit) + 1) % TIME_UNITS.length];
  return (
    <button
      type="button"
      class="btn flat"
      data-testid="time-unit"
      title={`The rulers count ${unit === 'timecode' ? 'minutes:seconds:frames' : unit}, from the scene's first frame on for a clock: click for ${UNIT_LABELS[next].toLowerCase()}`}
      onClick={() => setTimeUnit(next)}
    >
      {UNIT_LABELS[unit]}
    </button>
  );
}
