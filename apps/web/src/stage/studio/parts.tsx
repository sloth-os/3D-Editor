import type { ComponentChildren } from 'preact';
import { NumberField, Row } from '../../ui/fields/fields';

/* Small pieces the panels of people, faces, sets, effects and light share. */

/** `side_part` or `BoardWalk` in words: "Side part". */
export function inWords(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const wordOptions = <T extends string>(names: readonly T[]): { value: T; label: string }[] =>
  names.map((value) => ({ value, label: inWords(value) }));

/** A colour written '#rrggbb', as people and sets keep theirs. */
export function HexField(p: {
  value: string;
  label: string;
  onChange: (hex: string, final: boolean) => void;
  testId?: string;
}) {
  return (
    <div class="colorfield" style={{ background: p.value }} title={`${p.label} ${p.value}`}>
      <input
        type="color"
        value={p.value}
        aria-label={p.label}
        data-testid={p.testId}
        onInput={(e) => p.onChange(e.currentTarget.value, false)}
        onChange={(e) => p.onChange(e.currentTarget.value, true)}
      />
    </div>
  );
}

/** A slider in a row. */
export function Dial(p: {
  label: string;
  title?: string;
  value: number;
  min: number;
  max: number;
  integer?: boolean;
  step?: number;
  precision?: number;
  unit?: string;
  testId?: string;
  onChange: (v: number, final: boolean) => void;
}) {
  return (
    <Row label={p.label} title={p.title}>
      <NumberField
        slider
        integer={p.integer}
        value={p.value}
        min={p.min}
        max={p.max}
        step={p.step ?? (p.integer ? 1 : (p.max - p.min) / 200)}
        precision={p.precision ?? (p.integer ? 0 : 2)}
        unit={p.unit}
        testId={p.testId}
        title={p.title}
        onChange={p.onChange}
      />
    </Row>
  );
}

/** Pictures to choose from, in a grid. */
export function Tile(p: {
  label: string;
  title?: string;
  on?: boolean;
  disabled?: boolean;
  testId?: string;
  onClick: () => void;
  onPointerEnter?: (e: PointerEvent) => void;
  onPointerLeave?: () => void;
  children: ComponentChildren;
}) {
  return (
    <button
      type="button"
      class={p.on ? 'on' : ''}
      title={p.title ?? p.label}
      aria-pressed={p.on ?? false}
      disabled={p.disabled}
      data-testid={p.testId}
      onClick={p.onClick}
      onPointerEnter={p.onPointerEnter}
      onPointerLeave={p.onPointerLeave}
    >
      {p.children}
      <span>{p.label}</span>
    </button>
  );
}
