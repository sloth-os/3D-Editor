import type { ComponentChildren } from 'preact';
import type { Signal } from '@preact/signals';
import { Icon, type IconName } from '../../ui/icons';
import './hands.css';

/* Parts of the bars that lie over the viewport in the modes for hands (docs/film-interface.md). */

/** The bar: tools beside the picture, or along its lower edge on a phone, and what the tool is set to. */
export function HandBar(p: { tools: ComponentChildren; children: ComponentChildren; testId: string }) {
  const stop = (e: Event) => e.stopPropagation();
  return (
    <div class="hand-bar" data-testid={p.testId}>
      <div class="hand-tools" role="toolbar" onPointerDown={stop} onWheel={stop}>
        {p.tools}
      </div>
      <div class="hand-settings" onPointerDown={stop} onWheel={stop}>
        {p.children}
      </div>
    </div>
  );
}

export function HandTool(p: {
  icon: IconName;
  title: string;
  on?: boolean;
  testId: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      class={p.on ? 'active' : ''}
      title={p.title}
      aria-label={p.title}
      aria-pressed={p.on}
      disabled={p.disabled}
      data-testid={p.testId}
      onClick={p.onClick}
    >
      <Icon name={p.icon} />
    </button>
  );
}

/** A slider wide enough for a thumb, with its name and value. */
export function HandSlider(p: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** The value as it is read: 28 px, 60 %. */
  show?: (v: number) => string;
  /** Fine at the low end: the slider runs over the square root. */
  root?: boolean;
  testId: string;
  title?: string;
  onChange: (v: number, final: boolean) => void;
}) {
  const [min, max] = [p.min ?? 0, p.max ?? 1];
  const to = p.root ? (v: number) => Math.sqrt((v - min) / (max - min)) : (v: number) => v;
  const from = p.root ? (x: number) => min + x * x * (max - min) : (x: number) => x;
  const text = p.show ? p.show(p.value) : `${Math.round(p.value * 100)} %`;
  const read = (e: Event) => from(Number((e.currentTarget as HTMLInputElement).value));
  return (
    <label class="hand-slider" title={p.title}>
      <span>
        {p.label} <b>{text}</b>
      </span>
      <input
        type="range"
        min={p.root ? 0 : min}
        max={p.root ? 1 : max}
        step={p.root ? 0.005 : (p.step ?? 0.01)}
        value={to(p.value)}
        data-testid={p.testId}
        onInput={(e) => p.onChange(read(e), false)}
        onChange={(e) => p.onChange(read(e), true)}
      />
    </label>
  );
}

export const slide = (x: Signal<number>) => ({ value: x.value, onChange: (v: number) => (x.value = v) });
