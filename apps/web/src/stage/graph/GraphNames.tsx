import type { AnimChannel, ChannelGroup } from '@3d-editor/core';
import { Icon } from '../../ui/icons';
import { choosesAll, keysOf, type KeySelection } from '../../ui/time/dope-rows';
import type { HeldBar } from '../../ui/time/fixes';
import { channelColor } from './model';
import type { GraphState } from './state';

/** Every channel of a group and those in it. */
const within = (g: ChannelGroup): AnimChannel[] => [...g.channels, ...g.groups.flatMap(within)];

/**
 * The channels beside the graph: a tree with their colours, an eye that shows a curve and a lock that keeps
 * it as it is. A name chooses the keys of its curves and shows them; Alt with an eye shows them alone.
 */
export function GraphNames(p: {
  groups: readonly ChannelGroup[];
  state: GraphState;
  shown: ReadonlySet<string>;
  locked: ReadonlySet<string>;
  /** Height of the ruler beside it. */
  top: number;
  selection: KeySelection;
  onChoose: (channels: AnimChannel[], more: boolean) => void;
  /** Pins and corrections of the figures, listed under them; `pinRow` shows one. */
  pins: readonly HeldBar[];
  pinRow: (bar: HeldBar, depth: number) => preact.JSX.Element;
}) {
  const { state } = p;
  const open = state.open.value;
  let place = 0;
  const places = new Map<string, number>();
  const number = (list: readonly ChannelGroup[]) => {
    for (const g of list) {
      for (const c of g.channels) places.set(c.key, place++);
      number(g.groups);
    }
  };
  number(p.groups);

  /** Switches a group or a channel; what was switched inside a group by hand follows it. */
  const put = (
    of: GraphState['shown'],
    id: string,
    inside: readonly string[],
    on: boolean,
    alone = false,
  ) => {
    const next = alone ? new Map(p.groups.map((g) => [g.id, false] as const)) : new Map(of.peek());
    for (const x of inside) next.delete(x);
    of.value = next.set(id, on);
  };
  const row = (
    id: string,
    label: string,
    depth: number,
    channels: AnimChannel[],
    inside: string[],
    group?: ChannelGroup,
  ) => {
    const curves = channels.filter((c) => c.curve);
    const on = curves.some((c) => p.shown.has(c.key));
    const locked = curves.length > 0 && curves.every((c) => p.locked.has(c.key));
    const isOpen = group ? (open.get(group.id) ?? group.kind !== 'bone') : null;
    const chosen = choosesAll(p.selection, keysOf(curves));
    return (
      <div
        key={id}
        class={`dope-name graph-name ${group?.kind ?? ''} ${on ? '' : 'off'}`}
        style={{ paddingLeft: `calc(${depth} * var(--dope-indent) + 2px)` }}
        role="treeitem"
        aria-selected={chosen}
        aria-expanded={isOpen ?? undefined}
        data-testid={`graph-row-${label}`}
      >
        {group ? (
          <button
            type="button"
            class={`dope-twist ${isOpen ? 'open' : ''}`}
            aria-label={`${isOpen ? 'Close' : 'Open'} ${label}`}
            onClick={() => (state.open.value = new Map(open).set(group.id, !isOpen))}
          >
            <Icon name="chevronRight" size={10} />
          </button>
        ) : (
          <span
            class="graph-swatch"
            style={{ background: channelColor(channels[0], places.get(channels[0].key) ?? 0) }}
          />
        )}
        <button
          type="button"
          class="graph-label"
          title={label}
          onClick={(e) => {
            if (!on) put(state.shown, id, inside, true);
            p.onChoose(curves, e.shiftKey);
          }}
        >
          {label}
        </button>
        <button
          type="button"
          class={`graph-switch ${locked ? 'on' : ''}`}
          aria-pressed={locked}
          aria-label={`Lock ${label}`}
          title={locked ? 'Locked: click to change it again' : 'Lock: keep it as it is'}
          onClick={() => put(state.locked, id, inside, !locked)}
        >
          {locked ? <Lock /> : <Lock open />}
        </button>
        <button
          type="button"
          class={`graph-switch ${on ? 'on' : ''}`}
          aria-pressed={on}
          aria-label={`Show ${label}`}
          title="Show or hide (Alt: this alone)"
          data-testid={`graph-eye-${label}`}
          onClick={(e) => put(state.shown, id, inside, e.altKey || !on, e.altKey)}
        >
          <Icon name={on ? 'eye' : 'eyeOff'} size={13} />
        </button>
      </div>
    );
  };
  const listed = new Set<string>();
  const pinRows = (g: ChannelGroup, depth: number) => {
    const own = g.kind === 'object' ? p.pins.filter((b) => b.arm === g.target_id) : [];
    if (own.length) listed.add(g.target_id);
    return own.map((b) => p.pinRow(b, depth));
  };
  const rows = (list: readonly ChannelGroup[], depth: number): preact.JSX.Element[] =>
    list.flatMap((g) => {
      const all = within(g);
      if (!all.some((c) => c.curve)) return [];
      const inner = (x: ChannelGroup): string[] => [
        ...x.channels.map((c) => c.key),
        ...x.groups.flatMap((y) => [y.id, ...inner(y)]),
      ];
      const isOpen = open.get(g.id) ?? g.kind !== 'bone';
      return [
        row(g.id, g.label, depth, all, inner(g), g),
        ...(isOpen
          ? [
              ...pinRows(g, depth + 1),
              ...g.channels.filter((c) => c.curve).map((c) => row(c.key, c.label, depth + 1, [c], [])),
              ...rows(g.groups, depth + 1),
            ]
          : []),
      ];
    });
  const tree = rows(p.groups, 0);
  const open0 = new Set(p.groups.map((g) => g.target_id));
  return (
    <div class="dope-names">
      <div style={{ height: `${p.top}px` }} class="dope-names-top" />
      <div class="graph-tree" role="tree" aria-label="Channels" aria-multiselectable="true">
        {tree}
        {/* a figure that moves by nothing but clips, and what it holds on to */}
        {p.pins.filter((b) => !listed.has(b.arm) && !open0.has(b.arm)).map((b) => p.pinRow(b, 0))}
      </div>
    </div>
  );
}

function Lock({ open }: { open?: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      aria-hidden="true"
    >
      <path
        d={`M3.5 7.5h9v6h-9z${open ? 'M5.5 7.5V5a2.5 2.5 0 0 1 4.7-1.2' : 'M5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5'}`}
      />
    </svg>
  );
}
