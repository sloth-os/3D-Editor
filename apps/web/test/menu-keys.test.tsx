import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import type { MenuItem } from '../src/editor/menus';
import { MenuButton } from '../src/ui/Menu';
import { Modal } from '../src/ui/dialogs/Dialogs';

/* Menus and windows without a mouse. */

afterEach(cleanup);

const key = (k: string, more = {}) =>
  act(() => void fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...more }));
const lit = () => [...document.querySelectorAll('[role=menuitem].hover')].map((x) => x.textContent);

it('a menu opens, moves, enters a submenu, runs an entry and gives the focus back, all by keys', async () => {
  const ran = vi.fn();
  const items: MenuItem[] = [
    { label: 'Off', action: ran, enabled: () => false },
    { label: 'First', action: () => ran('first') },
    { sep: true },
    {
      label: 'More',
      submenu: [
        { label: 'Inner', action: () => ran('inner') },
        { label: 'Other', action: ran },
      ],
    },
    { label: 'Last', action: () => ran('last') },
  ];
  render(<MenuButton label="Things" items={() => items} />);
  const button = screen.getByTestId('menu-button-things');
  button.focus();
  await key('ArrowDown');
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement?.getAttribute('role')).toBe('menu');
  // what cannot be used and the lines between are passed over
  await key('ArrowDown');
  expect(lit()).toEqual(['First']);
  await key('ArrowDown');
  await key('ArrowRight');
  expect(screen.getAllByRole('menu')).toHaveLength(2);
  expect(lit().at(-1)).toBe('Inner');
  await key('ArrowLeft');
  expect(screen.getAllByRole('menu')).toHaveLength(1);
  await key('End');
  expect(lit()).toEqual(['Last']);
  await key('f');
  expect(lit()).toEqual(['First']);
  await key('ArrowUp');
  expect(lit()).toEqual(['Last']);
  await key('Enter');
  expect(ran.mock.calls).toEqual([['last']]);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(button);
  await key('Enter');
  await key('Escape');
  expect(screen.queryByRole('menu')).toBeNull();
});

it('a window takes the focus, keeps Tab inside, and gives the focus back', async () => {
  const outside = document.createElement('button');
  document.body.append(outside);
  outside.focus();
  const { unmount } = render(
    <Modal title="Things">
      <button>one</button>
      <button data-testid="two">two</button>
    </Modal>,
  );
  const box = screen.getByRole('dialog', { name: 'Things' });
  expect(box.contains(document.activeElement)).toBe(true);
  screen.getByTestId('two').focus();
  await key('Tab');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Close');
  await key('Tab', { shiftKey: true });
  expect(document.activeElement).toBe(screen.getByTestId('two'));
  unmount();
  expect(document.activeElement).toBe(outside);
  outside.remove();
});
