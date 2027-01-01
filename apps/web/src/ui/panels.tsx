import { Component, type ComponentChildren, type ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { ProjectSession } from '../project/session';
import { telemetry } from '../telemetry/telemetry';
import { BOTTOM_EDITORS, SIDE_PANELS, WORKSPACES, type Workspace } from './workspaces';

/*
 * Panels that join the workspaces from outside the shell (docs/film-interface.md, "For those who build
 * panels"): a film step registers what it adds, under which workspaces and in which slot, and how its
 * code is loaded. The code is loaded when the panel first shows, so the editor starts no slower for a
 * step nobody opens. The embedded desk registers none (its page must load no code after its start).
 */

export type PanelSlot = 'main' | 'bottom' | 'right';

export interface PanelProps {
  s: ProjectSession;
}

export interface PanelDef {
  /** Names it everywhere: `main-tab-<id>`, `bottom-tab-<id>`, `right-tab-<id>`. */
  id: string;
  /** Its tab's text. */
  label: string;
  /**
   * In place of the viewport, under a strip of tabs that leads back to it; the area under it; or the right
   * column (on a phone a tab under the viewport too).
   */
  slot: PanelSlot;
  /** Where it is offered. */
  workspaces: readonly Workspace[];
  /**
   * The id of the tab it stands before, its place in the strip (at the end without one); 'viewport' names
   * that of the viewport among the main ones.
   */
  before?: string;
  /** Its workspaces open on it, or those named do. */
  opens?: boolean | readonly Workspace[];
  /** Of a main one: it shows what the viewport draws, which goes on under it (else it rests meanwhile). */
  viewport?: true;
  /** The least height of the bottom area while it shows, in pixels. */
  minHeight?: number;
  load: () => Promise<ComponentType<PanelProps>>;
}

const registered = signal<readonly PanelDef[]>([]);

/** Ids of the shell's own panels, which others cannot take. */
const TAKEN: ReadonlySet<string> = new Set([...BOTTOM_EDITORS, ...SIDE_PANELS, 'outliner', 'library']);

/** Adds a panel to its workspaces (they show it at once). Returns a function that takes it out again. */
export function registerPanel(def: PanelDef): () => void {
  if (TAKEN.has(def.id) || registered.peek().some((p) => p.id === def.id))
    throw new Error(`A panel '${def.id}' is registered already: give this one another id`);
  registered.value = [...registered.peek(), def];
  return () => {
    registered.value = registered.peek().filter((p) => p !== def);
  };
}

/** The panels registered for a slot of a workspace, in the order they were registered (subscribes). */
export function panelsOf(workspace: Workspace, slot: PanelSlot): PanelDef[] {
  return registered.value.filter((p) => p.slot === slot && p.workspaces.includes(workspace));
}

/** Whether a workspace opens on a panel (the first of those that say so). */
export function opensOn(p: Pick<PanelDef, 'opens'>, workspace: Workspace): boolean {
  return Array.isArray(p.opens) ? p.opens.includes(workspace) : p.opens === true;
}

/** The panel each workspace shows in place of the viewport; null: the viewport. */
const chosenMain = signal<Partial<Record<Workspace, string | null>>>({});

/** The id of the main panel a workspace shows (subscribes), null: the viewport. */
export function mainShown(workspace: Workspace): string | null {
  const panels = panelsOf(workspace, 'main');
  const chosen = chosenMain.value[workspace];
  if (chosen === null) return null;
  return (panels.find((p) => p.id === chosen) ?? panels.find((p) => opensOn(p, workspace)))?.id ?? null;
}

/** Shows a main panel of a workspace, or its viewport (null). */
export function showMain(workspace: Workspace, id: string | null): void {
  chosenMain.value = { ...chosenMain.peek(), [workspace]: id };
}

/** The panel chosen in the right column of each workspace, kept while the page is open. */
export const chosenSide = signal<Partial<Record<Workspace, string>>>({});

/** Brings a panel of the right column forward in a workspace; nothing happens where it is not offered. */
export function showSide(workspace: Workspace, id: string): void {
  if (
    WORKSPACES[workspace].side.some((p) => p === id) ||
    panelsOf(workspace, 'right').some((p) => p.id === id)
  )
    chosenSide.value = { ...chosenSide.peek(), [workspace]: id };
}

/** The tab under the viewport that was asked for; the area takes it and forgets it. */
export const askedBottom = signal<string | null>(null);

/** Brings a tab under the viewport forward; nothing happens in a workspace that has no such tab. */
export function showBottom(id: string): void {
  askedBottom.value = id;
}

/** `tabs` with `more` among them, each before the tab it names, at the end without one. */
export function placeTabs<T extends { id: string; before?: string }>(
  tabs: readonly T[],
  more: readonly T[],
): T[] {
  const out = [...tabs];
  for (const t of more) {
    const at = t.before ? out.findIndex((x) => x.id === t.before) : -1;
    if (at < 0) out.push(t);
    else out.splice(at, 0, t);
  }
  return out;
}

const loaded = new WeakMap<PanelDef, ComponentType<PanelProps>>();

/**
 * Keeps a panel that throws while it draws from taking the editor with it: says what happened and
 * opens it anew on request.
 */
class PanelGuard extends Component<{ label: string; children: ComponentChildren }, { error: string | null }> {
  override state = { error: null as string | null };

  override componentDidCatch(err: unknown): void {
    const error = err instanceof Error ? err.message : String(err);
    telemetry.log('ERROR', `panel failed: ${error}`, { 'panel.label': this.props.label });
    this.setState({ error });
  }

  override render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <PanelNotice
        text={`${this.props.label} stopped working: ${error}. The project is as it was.`}
        action="Open it again"
        onAction={() => this.setState({ error: null })}
      />
    );
  }
}

function PanelNotice(p: { text: string; action: string; onAction: () => void }) {
  return (
    <div class="panel-notice" role="alert" data-testid="panel-notice">
      <p>{p.text}</p>
      <button type="button" class="btn" data-testid="panel-again" onClick={p.onAction}>
        {p.action}
      </button>
    </div>
  );
}

/** A registered panel: loads its code when it first shows, and says so while it does. */
export function LoadedPanel({ def, s }: { def: PanelDef; s: ProjectSession }) {
  const [attempt, setAttempt] = useState(0);
  // the attempt that failed and why, or the one that brought the panel
  const [outcome, setOutcome] = useState<{ def: PanelDef; attempt: number; error: string | null } | null>(
    null,
  );
  const Panel = loaded.get(def);
  useEffect(() => {
    if (loaded.has(def)) return;
    let shown = true;
    const done = (error: string | null) => shown && setOutcome({ def, attempt, error });
    const span = telemetry.startSpan('panel.load', { 'panel.id': def.id });
    // (a loader may also throw before it returns a promise)
    Promise.resolve()
      .then(def.load)
      .then(
        (component) => {
          loaded.set(def, component);
          span.setOk().end();
          done(null);
        },
        (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          span.setError(message).end();
          done(message);
        },
      );
    return () => {
      shown = false;
    };
  }, [def, attempt]);
  if (Panel)
    return (
      <PanelGuard key={def.id} label={def.label}>
        <Panel s={s} />
      </PanelGuard>
    );
  if (outcome?.def === def && outcome.attempt === attempt && outcome.error !== null)
    return (
      <PanelNotice
        text={`${def.label} could not be loaded. Check the connection and try again; after an update of the editor, reload the page.`}
        action="Try again"
        onAction={() => setAttempt(attempt + 1)}
      />
    );
  return (
    <div class="panel-loading" role="status" data-testid="panel-loading">
      Loading {def.label}…
    </div>
  );
}
