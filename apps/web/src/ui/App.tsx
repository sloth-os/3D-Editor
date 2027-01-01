import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { session, workspace, toasts, serverConfig, online, openDialog } from '../app/store';
import { prefs } from '../app/prefs';
import { MenuButton, PopupMenuHost, CommandPalette } from './Menu';
import { EDIT_MENU, FILE_MENU, HELP_MENU, RENDER_MENU } from '../editor/menus';
import { Outliner } from './Outliner';
import { Properties } from './properties/Properties';
import { Timeline } from './Timeline';
import { InfoLog, Console, Diagnostics } from './InfoLog';
import { Viewport } from './Viewport';
import { DopeSheet } from './DopeSheet';
import { UVEditor } from './UVEditor';
import { uvModule } from '../stage/hooks';
import { OperatorHost } from './operators/OperatorHost';
import { BackgroundCard } from './BackgroundCard';
import { newFilmModule } from '../film/story/new-film';
import { DialogHost, ProjectList } from './dialogs/Dialogs';
import { DirectorPanel } from './director/DirectorPanel';
import { SequenceStrip } from './director/SequenceStrip';
import { libraryModule, pickProjectFile } from '../library/hook';
import { AssetBrowser } from './assets/AssetBrowser';
import { WORKSPACES, WORKSPACE_IDS, type BottomEditor, type SidePanel, type Workspace } from './workspaces';
import { settleWorkspace } from './enter-workspace';
import {
  LoadedPanel,
  askedBottom,
  chosenSide,
  mainShown,
  opensOn,
  panelsOf,
  placeTabs,
  showMain,
  showSide,
} from './panels';
import { TabStrip, useTabStrip } from './tab-strip';
import { hoveredArea, run } from '../editor/editor';
import { createProject } from '../project/manager';
import { Icon } from './icons';
import {
  LOAD_REFUSED_NOTE,
  deletedOnServerNote,
  refusedOnServerNote,
  type ProjectSession,
} from '../project/session';
import { pwaUpdate, applyPwaUpdate } from '../pwa/register';
import { readStorage, writeStorage } from '../app/safe-storage';
import { isDeskRuntime } from '../app/runtime';

export function Splitter({ dir, onDrag }: { dir: 'v' | 'h'; onDrag: (delta: number) => void }) {
  const [dragging, setDragging] = useState(false);
  const last = useRef(0);
  return (
    <div
      class={`splitter ${dir} ${dragging ? 'dragging' : ''}`}
      onPointerDown={(e) => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        last.current = dir === 'v' ? e.clientX : e.clientY;
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        const cur = dir === 'v' ? e.clientX : e.clientY;
        onDrag(cur - last.current);
        last.current = cur;
      }}
      onPointerUp={() => setDragging(false)}
    />
  );
}

/**
 * A size the person dragged to, kept in the browser (never failing where storage is blocked; the
 * desk keeps its own sizes, apart from the editor's). Another `key` is another size: a workspace
 * with sizes of its own.
 */
export function usePersistentSize(key: string, initial: number): [number, (v: number) => void] {
  const storageKey = `${isDeskRuntime() ? '3d-editor:desk:size' : '3d-editor:size'}:${key}`;
  const [, redraw] = useState(0);
  const kept = useRef<{ key: string; size: number } | null>(null);
  if (kept.current?.key !== storageKey)
    kept.current = { key: storageKey, size: Number(readStorage(storageKey)) || initial };
  return [
    kept.current.size,
    (n: number) => {
      kept.current = { key: storageKey, size: n };
      redraw((x) => x + 1);
      writeStorage(storageKey, String(Math.round(n)));
    },
  ];
}

function Presence({ s }: { s: ProjectSession }) {
  const peers = s.peers.value;
  const following = s.view.following.value;
  const me = prefs.value;
  return (
    <div class="presence" data-testid="presence">
      <div class="avatar" title={`${me.userName} (you)`} style={{ background: me.userColor }}>
        {me.userName.slice(0, 1)}
      </div>
      {peers.map((p) => (
        <div
          key={p.clientId}
          class={`avatar ${following === p.clientId ? 'following' : ''}`}
          title={`${p.state.user.name}${p.state.user.kind === 'agent' ? ' (AI agent)' : ''} — click to ${following === p.clientId ? 'stop following' : 'follow their view'}`}
          style={{ background: p.state.user.color }}
          data-testid="peer-avatar"
          onClick={() => (s.view.following.value = following === p.clientId ? null : p.clientId)}
        >
          {p.state.user.kind === 'agent' ? <Icon name="bot" size={12} /> : p.state.user.name.slice(0, 1)}
        </div>
      ))}
    </div>
  );
}

/**
 * The status bar's sync and storage status. Sync status `deleted`: the server closed the connection
 * because it deleted the project; `refused`: because it did not take this browser's changes (or
 * cannot load the project: SyncRefusal.load) for memory. The browser then no longer connects to it
 * by itself; the tooltip says what the toast said then (ProjectSession.tellWhenDeletedOnServer).
 */
export function SyncStatus({ s }: { s: ProjectSession }) {
  const st = s.provider?.status.value ?? 'disabled';
  const wd = s.webdav;
  const wdStatus = wd?.status.value;
  const dot =
    st === 'connected'
      ? 'ok'
      : st === 'connecting'
        ? 'warn'
        : st === 'deleted' || st === 'refused'
          ? 'err'
          : 'off';
  const label =
    st === 'connected'
      ? `Live · ${s.peers.value.length + 1} device(s)`
      : st === 'connecting'
        ? 'Connecting…'
        : st === 'offline'
          ? 'Offline'
          : st === 'deleted'
            ? 'Deleted on server'
            : st === 'refused'
              ? 'Too large for server'
              : 'Local only';
  const refusal = st === 'refused' ? s.provider?.refusal.value : null;
  const title =
    st === 'refused'
      ? refusal?.load
        ? `The server did not open this project: ${refusal.message}. ${LOAD_REFUSED_NOTE}`
        : `The server did not take this project${refusal ? `: ${refusal.message}.` : '.'} ${refusedOnServerNote(!!wd?.target.viaServer)}`
      : st !== 'deleted'
        ? 'Real-time sync'
        : wd?.target.viaServer
          ? `The server deleted this project. ${deletedOnServerNote(true)}`
          : `The server deleted this project. ${deletedOnServerNote(false)} Save (Ctrl+S) or a reload tries the server again.`;
  return (
    <>
      <span title={title} data-testid="sync-status" data-status={st}>
        <span class={`dot ${dot}`} />
        {label}
        {s.provider?.latencyMs.value != null && st === 'connected'
          ? ` · ${s.provider.latencyMs.value} ms`
          : ''}
      </span>
      <span
        title={wd?.error.value ?? 'Storage'}
        data-testid="storage-status"
        data-status={wdStatus ?? 'browser'}
      >
        <span
          class={`dot ${!wd ? 'ok' : wdStatus === 'synced' ? 'ok' : wdStatus === 'error' ? 'err' : 'warn'}`}
        />
        {wd ? `WebDAV ${wdStatus}` : 'Saved in browser'}
      </span>
    </>
  );
}

export function StatusBar() {
  const s = session.value;
  const mode = s?.state.$mode.value;
  const finder = s?.view.finder.value;
  return (
    <div class="statusbar" data-testid="statusbar">
      {s ? (
        <>
          {finder ? (
            <span class="hide-mobile">
              <kbd>LMB</kbd> {s.view.finderTurns.value ? 'Turn' : 'Go Round'} <kbd>Shift LMB</kbd> Move{' '}
              <kbd>RMB</kbd> Turn <kbd>Enter</kbd> Mark Here <kbd>Esc</kbd> Back
            </span>
          ) : (
            <span class="hide-mobile">
              <kbd>LMB</kbd> Select <kbd>MMB</kbd> Rotate View <kbd>RMB</kbd> Context Menu
            </span>
          )}
          {mode === 'EDIT' && !finder && (
            <span class="hide-mobile">
              <kbd>E</kbd> Extrude <kbd>I</kbd> Inset <kbd>Tab</kbd> Object Mode
            </span>
          )}
          <span class="right">
            {!online.value && <span style={{ color: 'var(--warn)' }}>● Offline</span>}
            <SyncStatus s={s} />
            <span>v{__APP_VERSION__}</span>
          </span>
        </>
      ) : (
        <span class="right">
          <span>
            {serverConfig.value ? `Server v${serverConfig.value.version}` : 'Standalone (no server)'}
          </span>
          <span>v{__APP_VERSION__}</span>
        </span>
      )}
    </div>
  );
}

export function Toasts() {
  return (
    <div class="toasts">
      {toasts.value.map((t) => (
        <div key={t.id} class={`toast ${t.level}`} data-testid="toast">
          {t.message}
        </div>
      ))}
    </div>
  );
}

export function Area(p: {
  kind: 'outliner' | 'properties' | 'timeline' | 'console' | 'other';
  style?: Record<string, string>;
  children: ComponentChildren;
  title?: ComponentChildren;
}) {
  return (
    <div class="area" style={p.style} onPointerEnter={() => (hoveredArea.value = p.kind)}>
      {p.title && <div class="area-header">{p.title}</div>}
      {p.children}
    </div>
  );
}

export type { BottomEditor };

/**
 * Narrow screens (phones, tablets held upright): the right column is hidden (styles.css
 * .hide-mobile) and the Director panel is the bottom area's "Shots" tab (director.css).
 */
export const NARROW_SCREEN = '(max-width: 760px)';

/** Whether the window is narrow ({@link NARROW_SCREEN}), followed as it is resized or turned. */
export function useNarrowScreen(): boolean {
  const query = () => (typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_SCREEN) : null);
  const [narrow, setNarrow] = useState(() => !!query()?.matches);
  useEffect(() => {
    const mq = query();
    if (!mq) return;
    const update = () => setNarrow(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return narrow;
}

/**
 * The share of the window's height the bottom area takes on a narrow screen while it shows the
 * Shots or Assets tab (the Director panel with its shot inspector, the Asset Browser): the 150 px it
 * opens with hold the shot list's header and two rows.
 */
export const NARROW_PANEL_SHARE = 0.55;

/** A tab of the bottom area. */
interface BottomTab {
  id: string;
  label: string;
  render: () => ComponentChildren;
  /** Opens the area to {@link NARROW_PANEL_SHARE} of the window on a narrow screen. */
  panel?: boolean;
  /** Shown on narrow screens only, where the right column is hidden. */
  mobileOnly?: boolean;
  /** The least height of the area while it shows, in pixels. */
  minHeight?: number;
}

/**
 * A tab a page adds to the bottom area's own (the embedded desk's Library; in the editor the panels of
 * a workspace, and on a phone those of its right column): its id is no BottomEditor's; `before` names
 * the tab it stands before (at the end without it).
 */
export interface ExtraBottomTab extends BottomTab {
  before?: string;
}

/**
 * Tabs of the bottom area. "Shots" (the Director panel) is shown on narrow screens only, where the
 * right column is hidden; the header scrolls sideways when the tabs do not fit.
 */
const bottomTabs = (s: ProjectSession): (BottomTab & { id: BottomEditor })[] => [
  { id: 'timeline', label: 'Timeline', render: () => <Timeline session={s} /> },
  { id: 'sequence', label: 'Sequence', render: () => <SequenceStrip s={s} /> },
  { id: 'shots', label: 'Shots', mobileOnly: true, panel: true, render: () => <DirectorPanel s={s} /> },
  { id: 'assets', label: 'Assets', panel: true, render: () => <AssetBrowser session={s} /> },
  { id: 'dopesheet', label: 'Dope Sheet', render: () => <DopeSheet session={s} /> },
  {
    id: 'uv',
    label: 'UV Editor',
    // (a map to work on needs more room than one to look at)
    minHeight: uvModule.load ? 300 : undefined,
    render: () => <UVEditor session={s} />,
  },
  { id: 'info', label: 'Info', render: () => <InfoLog /> },
  { id: 'console', label: 'Console', render: () => <Console /> },
  { id: 'diagnostics', label: 'Diagnostics', render: () => <Diagnostics /> },
];

function BottomArea({
  tab,
  onTab,
  tabs,
}: {
  tab: string;
  onTab: (tab: string) => void;
  /** The tabs offered, in order. */
  tabs: readonly BottomTab[];
}) {
  const strip = useRef<HTMLDivElement>(null);
  useTabStrip(strip, tab);
  return (
    <div class="column" style={{ height: '100%' }}>
      <div class="area-header tab-strip" style={{ height: '24px' }} ref={strip}>
        {tabs.map((t) => (
          <button
            key={t.id}
            class={`menu-button ${tab === t.id ? 'open' : ''} ${t.mobileOnly ? 'director-mobile-only' : ''}`}
            data-tab={t.id}
            data-testid={`bottom-tab-${t.id}`}
            onClick={() => onTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>{tabs.find((t) => t.id === tab)?.render()}</div>
    </div>
  );
}

/** The window's inner height; while `active`, the caller renders again when it changes. */
function useWindowHeight(active: boolean): number {
  const [, setHeight] = useState(0);
  useEffect(() => {
    if (!active) return;
    const update = () => setHeight(window.innerHeight);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [active]);
  return window.innerHeight;
}

/**
 * The area under the viewport: its splitter and its tabs (BottomArea), opening on the workspace's
 * tab (`initial`), `size` pixels tall (the height dragged to, at least `minHeight`).
 *
 * On a narrow screen ({@link NARROW_SCREEN}) the Shots and Assets tabs, and the panels of the right
 * column, open it to {@link NARROW_PANEL_SHARE} of the window (a height of their own once dragged),
 * so that the shot inspector shows under the shot list; and a phone-only tab gives way to the
 * workspace's tab once the window is wide (a tablet turned, a window widened): its tab button is
 * hidden then, and the panel belongs in the right column.
 */
export function BottomPane(p: {
  s: ProjectSession;
  /** The tab it opens on, one of those offered. */
  initial: string;
  size: number;
  setSize: (height: number) => void;
  minHeight?: number;
  /** The tabs offered (default: all). */
  tabs?: readonly BottomEditor[];
  /** Tabs of the page's own (the desk's Library); one that goes away gives way to `initial`. */
  extraTabs?: readonly ExtraBottomTab[];
}) {
  const { initial } = p;
  const narrow = useNarrowScreen();
  const [tab, setTab] = useState<string>(initial);
  useEffect(() => setTab(initial), [initial]);
  const own = bottomTabs(p.s).filter((t) => !p.tabs || p.tabs.includes(t.id));
  const offered = placeTabs<ExtraBottomTab>(own, p.extraTabs ?? []);
  const current = offered.find((t) => t.id === tab);
  const gone = !current || (!!current.mobileOnly && !narrow);
  useEffect(() => {
    if (gone) setTab(initial);
  }, [gone, initial]);
  // (after the tab a workspace opens on)
  const asked = askedBottom.value;
  useEffect(() => {
    if (asked === null) return;
    askedBottom.value = null;
    if (offered.some((t) => t.id === asked && (narrow || !t.mobileOnly))) setTab(asked);
  }, [asked]);
  const panel = narrow && !!current?.panel;
  // 0: NARROW_PANEL_SHARE of the window
  const [panelSize, setPanelSize] = usePersistentSize('bottom-narrow-panel', 0);
  const windowH = useWindowHeight(panel && !panelSize);
  const height = panel
    ? panelSize || Math.round(windowH * NARROW_PANEL_SHARE)
    : Math.max(p.size, p.minHeight ?? 0, current?.minHeight ?? 0);
  return (
    <>
      <Splitter
        dir="h"
        onDrag={(d) => {
          if (panel) setPanelSize(Math.max(60, Math.min(window.innerHeight - 120, height - d)));
          else p.setSize(Math.max(60, Math.min(window.innerHeight - 200, p.size - d)));
        }}
      />
      <Area
        kind={initial === 'console' ? 'console' : 'timeline'}
        style={{ height: `${height}px`, flex: 'none' }}
      >
        <BottomArea tab={tab} onTab={setTab} tabs={offered} />
      </Area>
    </>
  );
}

/** The Outliner's header: its name and what makes a collection. */
function OutlinerHeader() {
  return (
    <>
      <span>Outliner</span>
      <span style={{ marginLeft: 'auto', display: 'flex', gap: '2px' }}>
        <button
          class="btn flat icon"
          title="New collection"
          data-testid="new-collection"
          onClick={() => run('collection.create', { name: 'Collection' }, 'ui')}
        >
          <Icon name="collection" size={13} />
        </button>
        <button
          class="btn flat icon"
          title="Move selection to a new collection (M)"
          onClick={() => run('object.move_to_collection', { new_collection_name: 'Collection' }, 'ui')}
        >
          <Icon name="plus" size={13} />
        </button>
      </span>
    </>
  );
}

/** A panel of the right column, under the Outliner. */
interface SideTab {
  id: string;
  label: string;
  before?: string;
  opens?: boolean;
  render: () => ComponentChildren;
}

/** The right column's panels in a workspace: its own and those registered for it (panels.tsx). */
function sideTabsOf(s: ProjectSession, ws: Workspace): SideTab[] {
  const own: Record<SidePanel, SideTab> = {
    properties: { id: 'properties', label: 'Properties', render: () => <Properties session={s} /> },
    director: { id: 'director', label: 'Director', render: () => <DirectorPanel s={s} /> },
  };
  return placeTabs(
    WORKSPACES[ws].side.map((id) => own[id]),
    panelsOf(ws, 'right').map((def) => ({
      ...def,
      opens: opensOn(def, ws),
      render: () => <LoadedPanel key={def.id} def={def} s={s} />,
    })),
  );
}

/** The workspace's panels in the right column: one as it is, several under a strip of tabs. */
function SidePanels({ s, ws }: { s: ProjectSession; ws: Workspace }) {
  const tabs = sideTabsOf(s, ws);
  // it opens on the panel that says so, else on its own first one, wherever that stands in the strip
  const [own] = WORKSPACES[ws].side;
  const chosen =
    tabs.find((t) => t.id === chosenSide.value[ws]) ??
    tabs.find((t) => t.opens) ??
    tabs.find((t) => t.id === own)!;
  if (tabs.length === 1) return <>{chosen.render()}</>;
  return (
    <>
      <TabStrip
        label={`${ws} panels`}
        tabs={tabs}
        chosen={chosen.id}
        onChoose={(id) => (chosenSide.value = { ...chosenSide.peek(), [ws]: id })}
        testIdPrefix="right-tab-"
      />
      <div style={{ flex: 1, minHeight: 0 }} role="tabpanel" aria-label={chosen.label}>
        {chosen.render()}
      </div>
    </>
  );
}

/**
 * The tabs a workspace adds to the bottom area: the panels registered for it, and for a phone, whose
 * right column is hidden, the Outliner and the right column's panels (the Director panel has the Shots
 * tab there).
 */
function workspaceTabs(s: ProjectSession, ws: Workspace): ExtraBottomTab[] {
  const phone = { mobileOnly: true, panel: true, before: 'assets' };
  return [
    {
      ...phone,
      id: 'outliner',
      label: 'Outliner',
      render: () => (
        <div class="column" style={{ height: '100%' }}>
          <div class="area-header">
            <OutlinerHeader />
          </div>
          <Outliner session={s} />
        </div>
      ),
    },
    ...sideTabsOf(s, ws)
      .filter((t) => t.id !== 'director')
      .map(({ id, label, render }) => ({ ...phone, id, label, render })),
    ...panelsOf(ws, 'bottom').map((def) => ({
      id: def.id,
      label: def.label,
      before: def.before,
      minHeight: def.minHeight,
      render: () => <LoadedPanel key={def.id} def={def} s={s} />,
    })),
  ];
}

/**
 * The area over the bottom one: the viewport, and where the workspace has main panels (panels.tsx) a strip
 * of tabs that puts one of them in its place. The viewport stays under it, so nothing is loaded again.
 */
function MainArea({ s, ws }: { s: ProjectSession; ws: Workspace }) {
  const panels = panelsOf(ws, 'main');
  const id = mainShown(ws);
  const def = panels.find((p) => p.id === id);
  const behind = !!def && !def.viewport;
  useEffect(() => {
    s.view.behind.value = behind;
  }, [s, behind]);
  return (
    <div class="column main-area">
      {panels.length > 0 && (
        <TabStrip
          label="What the main area shows"
          testIdPrefix="main-tab-"
          chosen={def?.id ?? 'viewport'}
          onChoose={(tab) => showMain(ws, tab === 'viewport' ? null : tab)}
          tabs={placeTabs<{ id: string; label: string; before?: string }>(
            [{ id: 'viewport', label: WORKSPACES[ws].enter?.filmView ? 'Picture' : '3D View' }],
            panels,
          )}
        />
      )}
      <div class="column main-stage">
        <Viewport session={s} />
        {def && (
          <div class="main-panel" onPointerEnter={() => (hoveredArea.value = 'other')}>
            <LoadedPanel key={def.id} def={def} s={s} />
          </div>
        )}
      </div>
    </div>
  );
}

const hasFilmSteps = () => !!session.peek() && panelsOf('Story', 'right').some((p) => p.id === 'steps');

/** Help: what comes next in a film (film/story/StepsPanel.tsx). */
function showFilmSteps(): void {
  if (workspace.peek() !== 'Edit') workspace.value = 'Story';
  showSide(workspace.peek(), 'steps');
  if (window.matchMedia?.(NARROW_SCREEN).matches) askedBottom.value = 'steps';
}

function Editor({ s }: { s: ProjectSession }) {
  const ws = workspace.value;
  const { bottom, tabs, minBottom, side, sizes } = WORKSPACES[ws];
  const narrow = useNarrowScreen();
  const [rightW, setRightW] = usePersistentSize(sizes?.right ? `right:${ws}` : 'right', sizes?.right ?? 330);
  const [outlinerH, setOutlinerH] = usePersistentSize('outliner', 230);
  const [bottomH, setBottomH] = usePersistentSize(
    sizes?.bottom ? `bottom:${ws}` : 'bottom',
    sizes?.bottom ?? 150,
  );
  useEffect(() => settleWorkspace(s, ws), [s, ws]);
  const opens = panelsOf(ws, 'bottom').find((p) => opensOn(p, ws));
  return (
    <div class="main">
      <div class="column" style={{ flex: 1 }}>
        <MainArea s={s} ws={ws} />
        <BottomPane
          s={s}
          initial={opens?.id ?? bottom}
          size={bottomH}
          setSize={setBottomH}
          minHeight={minBottom}
          tabs={tabs && side.includes('director') ? [...tabs, 'shots'] : tabs}
          extraTabs={workspaceTabs(s, ws)}
        />
      </div>
      {!narrow && (
        <>
          <Splitter
            dir="v"
            onDrag={(d) => setRightW(Math.max(220, Math.min(window.innerWidth - 300, rightW - d)))}
          />
          <div class="column" style={{ width: `${rightW}px`, flex: 'none' }}>
            <Area
              kind="outliner"
              style={{ height: `${outlinerH}px`, flex: 'none' }}
              title={<OutlinerHeader />}
            >
              <Outliner session={s} />
            </Area>
            <Splitter
              dir="h"
              onDrag={(d) => setOutlinerH(Math.max(80, Math.min(window.innerHeight - 200, outlinerH + d)))}
            />
            <Area kind="properties" style={{ flex: '1' }}>
              <SidePanels s={s} ws={ws} />
            </Area>
          </div>
        </>
      )}
    </div>
  );
}

/** The workspaces: tabs that scroll sideways when they do not fit, a list on narrow screens. */
function WorkspaceSwitch() {
  const ws = workspace.value;
  const strip = useRef<HTMLDivElement>(null);
  useTabStrip(strip, ws);
  const enter = (name: string) => run('screen.workspace_set', { name }, 'ui');
  return (
    <>
      <div class="workspace-tabs tab-strip" ref={strip}>
        {WORKSPACE_IDS.map((w) => (
          <button
            key={w}
            class={ws === w ? 'active' : ''}
            aria-pressed={ws === w}
            title={WORKSPACES[w].hint}
            data-tab={w}
            data-testid={`workspace-${w.toLowerCase()}`}
            onClick={() => enter(w)}
          >
            {w}
          </button>
        ))}
      </div>
      <select
        class="select mobile-only"
        aria-label="Workspace"
        data-testid="workspace-select"
        value={ws}
        onChange={(e) => enter(e.currentTarget.value)}
      >
        {WORKSPACE_IDS.map((w) => (
          <option key={w} value={w} title={WORKSPACES[w].hint}>
            {w}
          </option>
        ))}
      </select>
    </>
  );
}

function Welcome() {
  return (
    <div class="welcome" data-testid="welcome">
      <div class="welcome-inner">
        <h1>
          <img src="icons/icon.svg" width={32} height={32} alt="" /> 3D Editor
        </h1>
        <div class="tagline">
          Make animated films, models and renders in the browser. It works offline, keeps projects in your
          browser or on your server, and everybody on a project sees the changes at once.
        </div>
        <div class="actions">
          {newFilmModule.load && (
            <button class="btn primary" data-testid="new-film-open" onClick={() => openDialog('new-film')}>
              <Icon name="film" size={12} /> New Film…
            </button>
          )}
          <button
            class={newFilmModule.load ? 'btn' : 'btn primary'}
            data-testid="new-project"
            onClick={() => void createProject('Untitled')}
          >
            <Icon name="plus" size={12} /> New Project
          </button>
          <button
            class="btn"
            data-testid="new-empty-project"
            onClick={() => void createProject('Untitled', { empty: true })}
          >
            New Empty Project
          </button>
          {libraryModule.load && (
            <button class="btn" onClick={pickProjectFile} data-testid="open-project-file">
              Open File…
            </button>
          )}
          <button class="btn" onClick={() => openDialog('preferences')} data-testid="open-preferences">
            Preferences (storage & sync)
          </button>
        </div>
        <h3>Recent projects</h3>
        <ProjectList />
      </div>
    </div>
  );
}

export function App() {
  const s = session.value;
  const update = pwaUpdate.value;
  return (
    <div class="app">
      <div class="topbar" onPointerEnter={() => (hoveredArea.value = 'other')}>
        <img class="logo" src="icons/icon.svg" alt="3D Editor" />
        <MenuButton label="File" items={FILE_MENU} />
        <MenuButton label="Edit" items={EDIT_MENU} />
        <MenuButton label="Render" items={RENDER_MENU} />
        <MenuButton
          label="Help"
          items={() => HELP_MENU((k) => openDialog(k), hasFilmSteps() ? showFilmSteps : undefined)}
        />
        {s && <WorkspaceSwitch />}
        <div class="spacer" />
        {update && (
          <button class="btn primary" onClick={applyPwaUpdate} title="A new version is available">
            Update available — reload
          </button>
        )}
        {s && (
          <>
            <span class="project-title" data-testid="project-title">
              {s.title.value}
            </span>
            <Presence s={s} />
            <button class="btn flat icon" title="Copy share link" onClick={() => run('wm.share', {}, 'ui')}>
              <Icon name="share" />
            </button>
            <button
              class="btn flat icon"
              title="Projects"
              data-testid="open-projects"
              onClick={() => openDialog('projects')}
            >
              <Icon name="menu" />
            </button>
          </>
        )}
      </div>
      {s ? <Editor s={s} /> : <Welcome />}
      <StatusBar />
      {s && <OperatorHost s={s} />}
      <PopupMenuHost />
      <CommandPalette />
      <DialogHost />
      <BackgroundCard />
      <Toasts />
    </div>
  );
}
