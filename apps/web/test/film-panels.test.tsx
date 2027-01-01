import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/preact';
import { session as sessionSignal, workspace } from '../src/app/store';
import { registry } from '../src/editor/editor';
import { registerUiOperators } from '../src/editor/ui-operators';
import { App } from '../src/ui/App';
import '../src/ui/film-panels';
import { WORKSPACE_IDS, type Workspace } from '../src/ui/workspaces';
import { fakeMatchMedia, filmSession } from './film-session';

/*
 * The shell with the panels the editor really has (film-panels.ts), beside the table of workspaces in
 * docs/film-interface.md: which tabs a workspace offers and on which it opens.
 */

vi.mock('../src/pwa/register', () => ({ pwaUpdate: { value: false }, applyPwaUpdate: () => undefined }));
vi.mock('../src/ui/Viewport', () => ({ Viewport: () => <div data-testid="viewport" /> }));

const media = fakeMatchMedia();

beforeAll(() => {
  if (!registry.has('wm.call_menu')) registerUiOperators(registry);
});
beforeEach(() => {
  media.set(false);
  vi.spyOn(window, 'matchMedia').mockImplementation(media.matchMedia);
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionSignal.value = null;
  workspace.value = 'Layout';
  localStorage.clear();
});

/** A cell's tabs and the one the workspace opens on: the bold one, the one named after "opens on", or the first. */
function promised(cell: string): { tabs: string[] | null; opens: string } {
  const every = /^every tab, opens on (?:the )?(.+)$/.exec(cell);
  if (every) return { tabs: null, opens: every[1] };
  const tabs = cell.split(', ').map((t) => t.replace(/ \(.+\)$/, ''));
  const bold = tabs.find((t) => t.startsWith('**'));
  const plain = (t: string): string => t.replaceAll('*', '');
  return { tabs: tabs.map(plain), opens: plain(bold ?? tabs[0]) };
}

const docs = readFileSync(join(import.meta.dirname, '../../../docs/film-interface.md'), 'utf8');
const rows = new Map(
  docs
    .split('\n')
    .map((line) => line.split('|').map((c) => c.trim()))
    .filter((c) => c.length === 7 && (WORKSPACE_IDS as readonly string[]).includes(c[1]))
    .map(([, name, , below, right]) => [name, { below: promised(below), right: promised(right) }]),
);

describe('the workspaces with the panels of the film', () => {
  it.each(WORKSPACE_IDS)('%s offers and opens what the documentation says', (id: Workspace) => {
    const said = rows.get(id)!;
    sessionSignal.value = filmSession();
    workspace.value = id;
    const ui = render(<App />);
    const all = [...(ui.container as HTMLElement).querySelectorAll<HTMLElement>('[data-testid]')];
    const named = (prefix: string) => all.filter((b) => b.dataset.testid!.startsWith(prefix));

    const right = named('right-tab-');
    // (Tools stands in seven of them and is said once, below the table)
    const labels = right.map((t) => t.textContent!);
    if (right.length) {
      const opened = right.filter((t) => t.getAttribute('aria-selected') === 'true');
      expect(opened.map((t) => t.textContent)).toEqual([said.right.opens]);
      expect(labels.filter((t) => t !== 'Tools').sort()).toEqual(
        said.right.tabs!.filter((t) => t !== 'Tools').sort(),
      );
    } else {
      // one panel: no tabs
      expect(said.right.tabs).toEqual([said.right.opens]);
      const only = ui.queryByTestId('director-panel') ? 'Director' : 'Properties';
      expect(only).toBe(said.right.opens);
    }

    const below = named('bottom-tab-').filter((b) => !b.className.includes('director-mobile-only'));
    const open = below.filter((b) => b.className.split(' ').includes('open'));
    expect(open.map((b) => b.textContent)).toEqual([said.below.opens]);
    if (said.below.tabs) expect(below.map((b) => b.textContent).sort()).toEqual([...said.below.tabs].sort());
  });

  it('lets the viewport rest under a page that covers it, but not under the one that shows its picture', () => {
    const s = filmSession();
    sessionSignal.value = s;
    workspace.value = 'Story';
    const ui = render(<App />);
    expect(s.view.behind.value).toBe(true);
    act(() => ui.getByTestId('main-tab-voices').click());
    expect(s.view.behind.value).toBe(false);
    act(() => ui.getByTestId('main-tab-boards').click());
    expect(s.view.behind.value).toBe(true);
    act(() => ui.getByTestId('main-tab-viewport').click());
    expect(s.view.behind.value).toBe(false);
  });
});
