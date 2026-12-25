import { useState } from 'preact/hooks';
import { registry } from '../../editor/editor';
import type { ProjectSession } from '../../project/session';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { Panel } from '../fields/fields';
import { Icon } from '../icons';
import type { SchemaChoice } from '../SchemaForm';
import { OperatorForm } from './OperatorForm';
import { selectionOf } from './param-form';
import { openOperator } from './state';

/*
 * Panels made of tables (docs/film-interface.md, "A panel of operators"): each row is an operator with
 * the parameters a film maker needs of it, in words; the rest is a click away in its window. A row
 * whose operator the editor does not have is left out, so a table can name what another part brings.
 */

export interface OperatorRow {
  /** The operator. */
  id: string;
  /** What it does, in words of the craft (default: the operator's label). */
  title?: string;
  hint?: string;
  /** The parameters shown, in this order (default: all). */
  only?: readonly string[];
  labels?: Record<string, string>;
  units?: Record<string, string>;
  /** Parameters stored in radians and shown in degrees. */
  angleKeys?: string[];
  /** Always given to the operator, and not shown. */
  preset?: Record<string, unknown>;
  /** What the form starts with, from what is selected (`selected`: the active object first). */
  start?: (s: ProjectSession, selected: readonly string[]) => Record<string, unknown>;
  choices?: (s: ProjectSession) => Record<string, SchemaChoice[]>;
  /** The button's word. */
  verb?: string;
  /** Tells rows of the same operator apart. */
  key?: string;
}

export interface OperatorGroup {
  title: string;
  rows: readonly OperatorRow[];
  /** Whether it is open at first (default: yes). */
  open?: boolean;
}

export function OperatorPanel(p: {
  s: ProjectSession;
  groups: readonly OperatorGroup[];
  /** Names the panel in test ids and in what is remembered: `<id>-<operator>`. */
  id: string;
}) {
  return (
    <div class="operator-panel" data-testid={`${p.id}-panel`}>
      {p.groups.map((g) => {
        const rows = g.rows.filter((r) => registry.has(r.id));
        if (!rows.length) return null;
        return (
          <Panel key={g.title} title={g.title} id={`${p.id}:${g.title}`} defaultOpen={g.open}>
            {rows.map((r) => (
              <Entry key={r.key ?? r.id} s={p.s} row={r} panel={p.id} />
            ))}
          </Panel>
        );
      })}
    </div>
  );
}

/** The rows open in a project's panels: they are as they were left when the panel comes back. */
const openRows = new WeakMap<object, Set<string>>();

function Entry({ s, row, panel }: { s: ProjectSession; row: OperatorRow; panel: string }) {
  const name = `${panel}-${row.key ?? row.id}`;
  let kept = openRows.get(s.view);
  if (!kept) openRows.set(s.view, (kept = new Set()));
  const [open, setOpen] = useState(kept.has(name));
  const def = registry.get(row.id)!;
  return (
    <div class={`operator-row ${open ? 'open' : ''}`}>
      <button
        type="button"
        class="operator-row-head"
        aria-expanded={open}
        title={row.hint ?? def.description.slice(0, 300)}
        data-testid={`${name}-open`}
        onClick={() => {
          if (open) kept.delete(name);
          else kept.add(name);
          setOpen(!open);
        }}
      >
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} /> <span>{row.title ?? def.label}</span>
      </button>
      {open && <Body s={s} row={row} name={name} />}
    </div>
  );
}

function Body({ s, row, name }: { s: ProjectSession; row: OperatorRow; name: string }) {
  void sceneRevisionOf(s).value;
  void filmRevisionOf(s).value;
  return (
    <div class="operator-row-body">
      {row.hint && <p class="hint">{row.hint}</p>}
      <OperatorForm
        s={s}
        id={row.id}
        only={row.only}
        labels={row.labels}
        units={row.units}
        angleKeys={row.angleKeys}
        preset={row.preset}
        start={row.start?.(s, selectionOf(s))}
        choices={row.choices?.(s)}
        verb={row.verb}
        draft={name}
        testId={name}
        onMore={row.only ? (values) => openOperator(row.id, values) : undefined}
      />
    </div>
  );
}
