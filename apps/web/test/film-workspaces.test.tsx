import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { SceneDoc, setShots } from '@3d-editor/core';
import { session as sessionSignal, workspace } from '../src/app/store';
import { registry, runResult } from '../src/editor/editor';
import { ViewState } from '../src/editor/state';
import { registerUiOperators } from '../src/editor/ui-operators';
import type { ProjectSession } from '../src/project/session';
import { App } from '../src/ui/App';
import { directorTab } from '../src/ui/director/state';
import { enterWorkspace, settleWorkspace } from '../src/ui/enter-workspace';
import { panelsOf, placeTabs, registerPanel, type PanelDef } from '../src/ui/panels';
import { activePropertiesTab } from '../src/ui/properties/active-tab';
import { BOTTOM_EDITORS, SIDE_PANELS, WORKSPACES, WORKSPACE_IDS, type Workspace } from '../src/ui/workspaces';
import { fakeMatchMedia, filmSession } from './film-session';

/*
 * The workspaces as data, what entering and leaving one does to the viewport, the panels that join them
 * (registerPanel: loaded when they first show, a failed load, a panel that throws), and the shell built
 * from it: tabs and the right column on a wide screen, the list and the bottom tabs on a phone.
 */

// (the service worker's registration is a module of the production build; the viewport needs WebGL)
vi.mock('../src/pwa/register', () => ({ pwaUpdate: { value: false }, applyPwaUpdate: () => undefined }));
vi.mock('../src/ui/Viewport', () => ({ Viewport: () => <div data-testid="viewport" /> }));

const media = fakeMatchMedia();

beforeAll(() => {
  if (!registry.has('wm.call_menu')) registerUiOperators(registry);
});
beforeEach(() => {
  media.set(false);
  vi.spyOn(window, 'matchMedia').mockImplementation(media.matchMedia);
  Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true, writable: true });
  localStorage.clear();
  workspace.value = 'Layout';
  activePropertiesTab.value = 'object';
  directorTab.value = 'shots';
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionSignal.value = null;
  workspace.value = 'Layout';
  localStorage.clear();
});

describe('the table of workspaces', () => {
  it('opens each on a tab it offers, with panels that exist', () => {
    for (const id of WORKSPACE_IDS) {
      const w = WORKSPACES[id];
      expect(w.tabs ?? BOTTOM_EDITORS, id).toContain(w.bottom);
      for (const t of w.tabs ?? []) expect(BOTTOM_EDITORS, id).toContain(t);
      // (the phone's Shots tab is the Director panel of the right column: not offered by name)
      expect(w.tabs ?? [], id).not.toContain('shots');
      expect(w.side.length, id).toBeGreaterThan(0);
      for (const p of w.side) expect(SIDE_PANELS, id).toContain(p);
      expect(w.hint, id).toBeTruthy();
    }
    expect(Object.keys(WORKSPACES).sort()).toEqual([...WORKSPACE_IDS].sort());
  });

  it('keeps what the workspaces of the editor had: every tab, their first tab, their heights', () => {
    const had: [Workspace, string, number, string][] = [
      ['Layout', 'timeline', 0, 'properties'],
      ['Modeling', 'timeline', 0, 'properties'],
      ['Shading', 'uv', 0, 'properties'],
      ['Animation', 'dopesheet', 260, 'properties'],
      ['Scripting', 'console', 260, 'properties'],
      ['Director', 'sequence', 0, 'director'],
    ];
    for (const [id, bottom, min, side] of had) {
      const w = WORKSPACES[id];
      expect([w.bottom, w.minBottom ?? 0, w.side], id).toEqual([bottom, min, [side]]);
      expect(w.tabs, id).toBeUndefined();
      expect(w.sizes, id).toBeUndefined();
    }
  });
});

describe('entering a workspace', () => {
  const camera = () => {
    const doc = SceneDoc.create();
    expect(doc.getScene().camera).toBeTruthy();
    return { doc, view: new ViewState() };
  };
  const seen = (v: ViewState) => [v.shading.value, v.cameraView.value, v.followShots.value];

  it('sets what helps there and puts it back on leaving', () => {
    const s = camera();
    // the light and the look are those of the shot at the current frame
    enterWorkspace(s, 'Lighting');
    expect(seen(s.view)).toEqual(['RENDERED', true, true]);
    expect(s.view.filmLook.value).toBe(true);
    enterWorkspace(s, 'Edit');
    expect(seen(s.view)).toEqual(['SOLID', true, true]);
    enterWorkspace(s, 'Deliver');
    expect(seen(s.view)).toEqual(['SOLID', true, true]);
    expect(activePropertiesTab.value).toBe('render');
    enterWorkspace(s, 'Modeling');
    expect(seen(s.view)).toEqual(['SOLID', false, false]);
    expect(s.view.filmLook.value).toBe(false);
    expect(activePropertiesTab.value).toBe('object');
  });

  it('leaves alone what the person changed meanwhile, and what was so before', () => {
    const s = camera();
    s.view.cameraView.value = true;
    enterWorkspace(s, 'Lighting');
    s.view.shading.value = 'WIREFRAME';
    enterWorkspace(s, 'Layout');
    expect(seen(s.view)).toEqual(['WIREFRAME', true, false]);
  });

  it('keeps the Material Preview of Shading, and sets it again when Shading is chosen again', () => {
    const s = camera();
    enterWorkspace(s, 'Shading');
    enterWorkspace(s, 'Layout');
    expect(s.view.shading.value).toBe('MATERIAL');
    enterWorkspace(s, 'Shading');
    s.view.shading.value = 'SOLID';
    enterWorkspace(s, 'Shading');
    expect(s.view.shading.value).toBe('MATERIAL');
  });

  it('enters the camera view only when the scene or a shot has a camera', () => {
    const doc = SceneDoc.create({ empty: true });
    const s = { doc, view: new ViewState() };
    enterWorkspace(s, 'Edit');
    expect(seen(s.view)).toEqual(['SOLID', false, false]);
    const data = doc.addCamera({ name: 'Shot' });
    const cam = doc.addObject({ type: 'CAMERA', name: 'Shot', data });
    setShots(doc, [{ name: 'Wide', frame_start: 1, frame_end: 24, camera: cam }]);
    enterWorkspace(s, 'Edit');
    expect(seen(s.view)).toEqual(['SOLID', true, true]);
  });

  it('settles a project opened in a workspace once', () => {
    const s = camera();
    settleWorkspace(s, 'Lighting');
    expect(s.view.shading.value).toBe('RENDERED');
    s.view.shading.value = 'SOLID';
    settleWorkspace(s, 'Lighting');
    expect(s.view.shading.value).toBe('SOLID');
  });
});

describe('panels that join a workspace', () => {
  const Panel = ({ s }: { s: ProjectSession }) => <p data-testid="panel">{s.doc.name}</p>;
  const def = (over: Partial<PanelDef> = {}): PanelDef => ({
    id: 'script',
    label: 'Script',
    slot: 'right',
    workspaces: ['Story'],
    load: async () => Panel,
    ...over,
  });
  const out: (() => void)[] = [];
  const add = (d: PanelDef) => out.push(registerPanel(d));
  afterEach(() => {
    cleanup();
    for (const f of out.splice(0)) f();
  });

  it('are offered in their workspaces and slot, and no two share an id', () => {
    add(def());
    add(def({ id: 'boards', slot: 'bottom', workspaces: ['Story', 'Edit'] }));
    expect(panelsOf('Story', 'right').map((p) => p.id)).toEqual(['script']);
    expect(panelsOf('Edit', 'bottom').map((p) => p.id)).toEqual(['boards']);
    expect(panelsOf('Edit', 'right')).toEqual([]);
    expect(() => registerPanel(def())).toThrow(/'script' is registered already/);
    expect(() => registerPanel(def({ id: 'timeline' }))).toThrow(/'timeline'/);
  });

  it('stand before the tab they name, at the end otherwise', () => {
    const tabs = [{ id: 'a' }, { id: 'b' }];
    const more = [
      { id: 'x', before: 'b' },
      { id: 'y', before: 'gone' },
      { id: 'z' },
      { id: 'w', before: 'b' },
    ];
    expect(placeTabs(tabs, more).map((t) => t.id)).toEqual(['a', 'x', 'w', 'b', 'y', 'z']);
    expect(tabs).toHaveLength(2);
  });

  const mount = (ws: Workspace) => {
    sessionSignal.value = filmSession();
    workspace.value = ws;
    return render(<App />);
  };
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

  it('load their code when their tab is first opened, once', async () => {
    const load = vi.fn(async () => Panel);
    add(def({ load }));
    const ui = mount('Story');
    // the Director panel first, the script beside it
    expect(ui.getAllByRole('tab').map((t) => t.dataset.testid)).toContain('right-tab-script');
    expect(ui.getByTestId('director-panel')).toBeTruthy();
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(ui.getByTestId('right-tab-script'));
    expect(ui.getByTestId('panel-loading').textContent).toBe('Loading Script…');
    await settle();
    expect(ui.getByTestId('panel')).toBeTruthy();
    fireEvent.click(ui.getByTestId('right-tab-director'));
    expect(ui.queryByTestId('panel')).toBeNull();
    fireEvent.click(ui.getByTestId('right-tab-script'));
    expect(ui.getByTestId('panel')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('open their workspace when they say so, in the bottom area at least as tall as they need', async () => {
    add(
      def({ id: 'boards', label: 'Boards', slot: 'bottom', opens: true, minHeight: 320, before: 'sequence' }),
    );
    const ui = mount('Story');
    await settle();
    expect(ui.getByTestId('bottom-tab-boards').className).toContain('open');
    expect(ui.getByTestId('panel')).toBeTruthy();
    expect((ui.getByTestId('panel').closest('.area') as HTMLElement).style.height).toBe('320px');
    const order = [...ui.container.querySelectorAll('[data-testid^="bottom-tab-"]')].map(
      (b) => b.textContent,
    );
    expect(order.indexOf('Boards')).toBe(order.indexOf('Sequence') - 1);
    // another workspace does not offer it
    act(() => void runResult('screen.workspace_set', { name: 'Layout' }, 'test'));
    expect(ui.queryByTestId('bottom-tab-boards')).toBeNull();
    expect(ui.getByTestId('bottom-tab-timeline').className).toContain('open');
  });

  it('say that they could not be loaded and try again', async () => {
    let online = false;
    add(def({ load: () => (online ? Promise.resolve(Panel) : Promise.reject(new Error('offline'))) }));
    const ui = mount('Story');
    fireEvent.click(ui.getByTestId('right-tab-script'));
    await settle();
    expect(ui.getByTestId('panel-notice').textContent).toContain('Script could not be loaded');
    online = true;
    fireEvent.click(ui.getByTestId('panel-again'));
    await settle();
    expect(ui.getByTestId('panel')).toBeTruthy();
  });

  it('leave the editor standing when they throw', async () => {
    let broken = true;
    const Broken = () => {
      if (broken) throw new Error('no reel');
      return <p data-testid="panel">fine</p>;
    };
    add(def({ load: async () => Broken }));
    const ui = mount('Story');
    fireEvent.click(ui.getByTestId('right-tab-script'));
    await settle();
    expect(ui.getByTestId('panel-notice').textContent).toContain('Script stopped working: no reel');
    expect(ui.getByTestId('viewport')).toBeTruthy();
    broken = false;
    fireEvent.click(ui.getByTestId('panel-again'));
    expect(ui.getByTestId('panel').textContent).toBe('fine');
  });
});

describe('the shell', () => {
  let s: ProjectSession;
  const mount = () => {
    s = filmSession();
    sessionSignal.value = s;
    return render(<App />);
  };
  const shownTabs = (ui: ReturnType<typeof render>) =>
    [...(ui.container as HTMLElement).querySelectorAll<HTMLElement>('[data-testid^="bottom-tab-"]')]
      .filter((b) => !b.className.includes('director-mobile-only') || media.narrow)
      .map((b) => b.dataset.testid!.replace('bottom-tab-', ''));

  it('switches workspaces with the tabs: bottom tabs, right column, viewport', () => {
    const ui = mount();
    expect(shownTabs(ui)).toEqual(BOTTOM_EDITORS.filter((t) => t !== 'shots'));
    expect(ui.container.querySelector('.properties')).toBeTruthy();
    fireEvent.click(ui.getByTestId('workspace-lighting'));
    expect(ui.getByTestId('workspace-lighting').getAttribute('aria-pressed')).toBe('true');
    expect(shownTabs(ui)).toEqual(['timeline', 'dopesheet', 'info']);
    expect(s.view.shading.value).toBe('RENDERED');
    fireEvent.click(ui.getByTestId('workspace-edit'));
    expect(ui.getByTestId('bottom-tab-sequence').className).toContain('open');
    expect(ui.getByTestId('director-panel')).toBeTruthy();
    expect(ui.container.querySelector('.properties')).toBeNull();
    // a workspace of the editor offers every tab again
    fireEvent.click(ui.getByTestId('workspace-modeling'));
    expect(shownTabs(ui)).toEqual(BOTTOM_EDITORS.filter((t) => t !== 'shots'));
  });

  it('leaves a tab the workspace does not offer for its own', () => {
    const ui = mount();
    fireEvent.click(ui.getByTestId('bottom-tab-uv'));
    fireEvent.click(ui.getByTestId('workspace-fx'));
    expect(ui.getByTestId('bottom-tab-timeline').className).toContain('open');
  });

  it('keeps the panel chosen in a right column with several, moved to with the arrow keys', () => {
    const ui = mount();
    fireEvent.click(ui.getByTestId('workspace-character'));
    const tab = (id: string) => ui.getByTestId(`right-tab-${id}`);
    expect(tab('properties').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tab('properties'), { key: 'ArrowRight' });
    expect(tab('director').getAttribute('aria-selected')).toBe('true');
    expect(ui.getByTestId('director-panel')).toBeTruthy();
    fireEvent.click(ui.getByTestId('workspace-layout'));
    // one panel: no tabs
    expect(ui.queryByTestId('right-tab-properties')).toBeNull();
    fireEvent.click(ui.getByTestId('workspace-character'));
    expect(tab('director').getAttribute('aria-selected')).toBe('true');
  });

  it('has the list of workspaces and the right column under the viewport on a phone', () => {
    media.set(true);
    const ui = mount();
    const list = ui.getByTestId('workspace-select') as HTMLSelectElement;
    expect([...list.options].map((o) => o.value)).toEqual([...WORKSPACE_IDS]);
    expect(list.value).toBe('Layout');
    expect(shownTabs(ui).slice(0, 6)).toEqual([
      'timeline',
      'sequence',
      'shots',
      'outliner',
      'properties',
      'assets',
    ]);
    // the right column is not there twice
    expect(ui.container.querySelector('.properties')).toBeNull();
    const area = () => ui.getByTestId('bottom-tab-timeline').closest('.area') as HTMLElement;
    expect(area().style.height).toBe('150px');
    fireEvent.click(ui.getByTestId('bottom-tab-properties'));
    expect(ui.container.querySelectorAll('.properties')).toHaveLength(1);
    expect(area().style.height).toBe(`${Math.round(844 * 0.55)}px`);
    fireEvent.click(ui.getByTestId('bottom-tab-outliner'));
    expect(ui.getByTestId('outliner-Cube')).toBeTruthy();
    expect(ui.getAllByTestId('new-collection')).toHaveLength(1);
    // Edit has the Director panel in its right column: Shots here, no Properties
    fireEvent.change(list, { target: { value: 'Edit' } });
    expect(workspace.value).toBe('Edit');
    expect(shownTabs(ui)).toEqual(['timeline', 'sequence', 'shots', 'outliner', 'assets', 'dopesheet']);
    // turned to landscape, a phone-only tab gives way to the workspace's own
    fireEvent.click(ui.getByTestId('bottom-tab-outliner'));
    act(() => media.set(false));
    expect(ui.getByTestId('bottom-tab-sequence').className).toContain('open');
    expect(ui.getAllByTestId('outliner-Cube')).toHaveLength(1);
  });
});
