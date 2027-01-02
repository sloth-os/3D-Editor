import { computed, signal, type ReadonlySignal, type Signal } from '@preact/signals';
import { STREW_KINDS, type StrewStand } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';

/** What the brush that strews is set to, kept while the project is open. */
export interface StrewState {
  /** One of STREW_KINDS, or '' for `things`. */
  kind: Signal<string>;
  /** Objects and collections by id, props of the catalogue by name. */
  things: Signal<string[]>;
  /** Of the brush, in metres of the scene. */
  width: Signal<number>;
  /** How much of it; 1 is usual for what is strewn. */
  density: Signal<number>;
  /** Smallest and largest, and the turn from and to (degrees); null: as is usual for what is strewn. */
  size: Signal<[number, number] | null>;
  turn: Signal<[number, number]>;
  stand: Signal<StrewStand | null>;
  layer: Signal<string>;
  /** The brush takes away, as it does with Ctrl. */
  erase: Signal<boolean>;
  /** The set it goes into where what is under it belongs to none (its root). */
  set: Signal<string | null>;
  /** Of what is chosen: things a square metre, sizes and how they stand. */
  usual: ReadonlySignal<{ density: number; size: [number, number]; stand: StrewStand }>;
}

const states = new WeakMap<object, StrewState>();

export function strewStateOf(s: Pick<ProjectSession, 'view'>): StrewState {
  let state = states.get(s.view);
  if (!state) {
    const kind = signal('LEAVES');
    state = {
      kind,
      things: signal<string[]>([]),
      width: signal(1),
      density: signal(1),
      size: signal<[number, number] | null>(null),
      turn: signal<[number, number]>([-180, 180]),
      stand: signal<StrewStand | null>(null),
      layer: signal('strewn'),
      erase: signal(false),
      set: signal<string | null>(null),
      usual: computed(() => {
        const k = STREW_KINDS[kind.value];
        return k
          ? { density: k.density, size: k.size as [number, number], stand: k.stand }
          : { density: 3, size: [0.85, 1.15] as [number, number], stand: 'UPRIGHT' as const };
      }),
    };
    states.set(s.view, state);
  }
  return state;
}

/** Whether there is something chosen to strew. */
export const canStrew = (t: StrewState): boolean => !!t.kind.value || t.things.value.length > 0;
