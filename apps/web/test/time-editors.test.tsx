import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { SceneDoc, createFCurve, fcurveKey, insertKeyframe, setShots } from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import type { ProjectSession } from '../src/project/session';
import { DopeSheet } from '../src/ui/DopeSheet';
import { Timeline } from '../src/ui/Timeline';
import { sceneMarks } from '../src/ui/time/ruler-marks';
import { fitRange, frameToX } from '../src/ui/time/time-view';
import { timeViewOf } from '../src/ui/time/use-time-canvas';
import { filmSession } from './film-session';

/*
 * The Timeline and the Dope Sheet in a page without a picture (happy-dom draws no canvas): scrubbing,
 * zooming, choosing, moving, stretching and deleting keys through real pointer and key events, one
 * operator and one undo step for each.
 */

const W = 1040;
const ROW = 20;

let s: ProjectSession;
let id: string;
let key: string;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: W,
    bottom: 300,
    width: W,
    height: 300,
    toJSON: () => ({}),
  } as DOMRect);
  const doc = SceneDoc.create();
  doc.updateScene({ frame_start: 1, frame_end: 95 });
  id = doc.objectIds()[0];
  let fc = createFCurve({ target_type: 'object', target_id: id, path: 'location', index: 0 });
  for (const f of [10, 20, 40]) fc = insertKeyframe(fc, f, f);
  doc.setFCurve(fc);
  key = fcurveKey(fc);
  s = filmSession(doc);
  s.state.selectedIds = [id];
  sessionSignal.value = s;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionSignal.value = null;
});

const frames = () => s.doc.getFCurve(key)?.keyframes.map((k) => k.frame) ?? [];
/** The place of a frame while the whole range shows. */
const x = (frame: number) => frameToX(fitRange({ start: 1, end: 95 }, W), frame);
const pointer = (type: string, at: { x: number; y: number }, more: Record<string, unknown> = {}) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: at.x,
    clientY: at.y,
    buttons: type === 'pointerup' ? 0 : 1,
    ...more,
  });

async function drag(
  el: Element,
  from: { x: number; y: number },
  to: { x: number; y: number },
  more: Record<string, unknown> = {},
  end = true,
) {
  await act(() => {
    el.dispatchEvent(pointer('pointerdown', from, more));
    el.dispatchEvent(pointer('pointermove', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, more));
    el.dispatchEvent(pointer('pointermove', to, more));
    if (end) el.dispatchEvent(pointer('pointerup', to, more));
  });
}
const click = (el: Element, at: { x: number; y: number }, more: Record<string, unknown> = {}) =>
  act(() => {
    el.dispatchEvent(pointer('pointerdown', at, more));
    el.dispatchEvent(pointer('pointerup', at, more));
  });

/** Ruler (16) and the bar's strip (13), then the rows: summary, object, transform, Location X. */
const rowY = (i: number) => 29 + i * ROW + ROW / 2;
const CHANNEL = 3;

describe('the Timeline', () => {
  it('scrubs, and zooms with the wheel about the pointer', async () => {
    const r = render(<Timeline session={s} />);
    const ruler = r.getByTestId('timeline-ruler');
    await click(ruler, { x: x(30), y: 60 });
    expect(s.state.frame).toBe(30);
    await drag(ruler, { x: x(30), y: 60 }, { x: x(52), y: 60 });
    expect(s.state.frame).toBe(52);
    const view = timeViewOf(s, 'scene');
    expect(view.value).toBeNull();
    // (happy-dom's wheel events know no place)
    const wheel = new MouseEvent('wheel', { bubbles: true, cancelable: true, clientX: x(52) });
    act(() => void ruler.dispatchEvent(Object.assign(wheel, { deltaX: 0, deltaY: -100, deltaMode: 0 })));
    expect(view.value!.ppf).toBeGreaterThan(10);
    expect(frameToX(view.value!, 52)).toBeCloseTo(x(52), 3);
  });

  it('shows a frame range that something else changed', async () => {
    const r = render(<Timeline session={s} />);
    await act(() => s.doc.updateScene({ frame_end: 240 }));
    expect(r.getByTestId('frame-end').textContent).toContain('240');
  });

  it('is a slider for the keyboard', () => {
    const r = render(<Timeline session={s} />);
    const slider = r.getByRole('slider', { name: 'Current frame' });
    fireEvent.keyDown(slider, { key: 'End' });
    expect(s.state.frame).toBe(95);
    expect(slider.getAttribute('aria-valuenow')).toBe('95');
  });

  it('shows the shots of the cut and the markers, the film’s where the scene shows them', () => {
    setShots(s.doc, [
      { name: 'Wide', frame_start: 1, frame_end: 48 },
      { name: 'Close', frame_start: 30, frame_end: 60 },
      { name: 'Off', frame_start: 1, frame_end: 95, enabled: false },
    ]);
    s.doc.addMarker({ name: 'Door', space: 'SCENE', frame: 12 });
    // film frame 50 is the third frame of the second shot
    s.doc.addMarker({ name: 'Beat', space: 'FILM', frame: 50 });
    const m = sceneMarks(s.doc);
    expect(m.shots.map((k) => [k.name, k.lane])).toEqual([
      ['Wide', 0],
      ['Close', 1],
    ]);
    expect(m.markers.map((k) => [k.name, k.frame])).toEqual([
      ['Door', 12],
      ['Beat', 32],
    ]);
  });
});

describe('the Dope Sheet', () => {
  const sheet = () => {
    const r = render(<DopeSheet session={s} />);
    return {
      ...r,
      el: r.getByTestId('dopesheet'),
      status: () => r.getByTestId('dopesheet-status').textContent,
    };
  };

  it('moves a key by dragging it: one operator, one undo step, and the key stays chosen', async () => {
    const { el, status } = sheet();
    await drag(el, { x: x(20), y: rowY(CHANNEL) }, { x: x(27), y: rowY(CHANNEL) });
    expect(frames()).toEqual([10, 27, 40]);
    expect(status()).toBe('1 key, frame 27');
    await act(() => void s.undo.undo());
    expect(frames()).toEqual([10, 20, 40]);
    expect(status()).toBe('1 key, frame 20');
  });

  it('finds the chosen keys again through several undos and redos', async () => {
    const r = render(<DopeSheet session={s} />);
    const sheet = r.getByTestId('dopesheet');
    await click(sheet, { x: x(40), y: rowY(CHANNEL) });
    for (let i = 0; i < 3; i++) fireEvent.keyDown(sheet, { key: 'ArrowRight', altKey: true });
    const status = r.getByTestId('dopesheet-status');
    await vi.waitFor(() => expect(status.textContent).toBe('1 key, frame 43'));
    for (const frame of [42, 41, 40]) {
      await act(() => void s.undo.undo());
      expect(status.textContent).toBe(`1 key, frame ${frame}`);
    }
    await act(() => void s.undo.redo());
    expect(status.textContent).toBe('1 key, frame 41');
  });

  it('sets how the chosen keys lead to the next one, and no others', async () => {
    const r = render(<DopeSheet session={s} />);
    await click(r.getByTestId('dopesheet'), { x: x(20), y: rowY(CHANNEL) });
    fireEvent.click(r.getByText('Linear'));
    const kinds = () => s.doc.getFCurve(key)!.keyframes.map((k) => k.interpolation);
    expect(kinds()).toEqual(['BEZIER', 'LINEAR', 'BEZIER']);
    await act(() => void s.undo.undo());
    expect(kinds()).toEqual(['BEZIER', 'BEZIER', 'BEZIER']);
  });

  it('stops at other keys and at the current frame unless Ctrl is held', async () => {
    s.state.frame = 1;
    const { el } = sheet();
    await drag(el, { x: x(20), y: rowY(CHANNEL) }, { x: x(39.6), y: rowY(CHANNEL) });
    expect(frames()).toEqual([10, 40]);
    await act(() => void s.undo.undo());
    await drag(el, { x: x(20), y: rowY(CHANNEL) }, { x: x(35.5), y: rowY(CHANNEL) }, { ctrlKey: true });
    expect(frames()[1]).toBeCloseTo(35.5, 1);
  });

  it('gives a drag up on Escape and when the browser takes the pointer', async () => {
    const { el } = sheet();
    await drag(el, { x: x(20), y: rowY(CHANNEL) }, { x: x(30), y: rowY(CHANNEL) }, {}, false);
    await act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await act(() => void el.dispatchEvent(pointer('pointerup', { x: x(30), y: rowY(CHANNEL) })));
    expect(frames()).toEqual([10, 20, 40]);
    await drag(el, { x: x(20), y: rowY(CHANNEL) }, { x: x(30), y: rowY(CHANNEL) }, {}, false);
    await act(() => void el.dispatchEvent(pointer('pointercancel', { x: x(30), y: rowY(CHANNEL) })));
    expect(frames()).toEqual([10, 20, 40]);
  });

  it('draws a box around keys, adds with Shift and takes away with Ctrl', async () => {
    const { el, status } = sheet();
    const y = rowY(CHANNEL);
    await drag(el, { x: x(5), y: y - 5 }, { x: x(25), y: y + 5 });
    expect(status()).toBe('2 keys, frames 10 to 20');
    await drag(el, { x: x(35), y: y - 5 }, { x: x(45), y: y + 5 }, { shiftKey: true });
    expect(status()).toBe('3 keys, frames 10 to 40');
    await drag(el, { x: x(5), y: y - 5 }, { x: x(15), y: y + 5 }, { ctrlKey: true });
    expect(status()).toBe('2 keys, frames 20 to 40');
    await click(el, { x: x(70), y });
    expect(status()).toContain('Click a key');
  });

  it('stretches the chosen keys with the end of their bar and with the numbers', async () => {
    const r = sheet();
    await act(() => void fireEvent.click(r.getByTestId('dope-row-Location X')));
    expect(r.status()).toBe('3 keys, frames 10 to 40');
    await drag(r.el, { x: x(40), y: 22 }, { x: x(70), y: 22 });
    expect(frames()).toEqual([10, 30, 70]);
    expect(r.status()).toBe('3 keys, frames 10 to 70');
    // the bar itself moves them
    await drag(r.el, { x: x(50), y: 22 }, { x: x(53), y: 22 });
    expect(frames()).toEqual([13, 33, 73]);
    expect(r.getByTestId('keys-to').textContent).toContain('73');
  });

  it('chooses, moves and deletes by keys', async () => {
    const r = sheet();
    const key = (init: Record<string, unknown>) => act(() => void fireEvent.keyDown(r.el, init));
    await key({ key: 'a', code: 'KeyA' });
    expect(r.status()).toBe('3 keys, frames 10 to 40');
    await key({ key: 'ArrowRight', altKey: true });
    await key({ key: 'ArrowRight', altKey: true, shiftKey: true });
    expect(frames()).toEqual([21, 31, 51]);
    await key({ key: 'a', code: 'KeyA', altKey: true });
    expect(r.status()).toContain('Click a key');
    await key({ key: 'a', code: 'KeyA' });
    await key({ key: 'Delete' });
    expect(frames()).toEqual([]);
  });

  it('opens and closes rows, and walks them with the arrow keys', async () => {
    const r = sheet();
    const tree = r.getByRole('tree');
    const names = () => r.getAllByRole('treeitem').map((e) => e.textContent);
    expect(names()).toEqual(['Summary', s.doc.getObject(id)!.name, 'Transform', 'Location X']);
    await act(() => void fireEvent.keyDown(tree, { key: 'ArrowDown' }));
    await act(() => void fireEvent.keyDown(tree, { key: 'ArrowLeft' }));
    expect(names()).toHaveLength(2);
    await act(() => void fireEvent.keyDown(tree, { key: 'Enter' }));
    expect(r.status()).toBe('3 keys, frames 10 to 40');
    await act(() => void fireEvent.keyDown(tree, { key: 'ArrowRight' }));
    expect(names()).toHaveLength(4);
  });

  it('a finger scrolls and zooms; it moves only a key that is chosen', async () => {
    const { el } = sheet();
    const touch = { pointerType: 'touch' };
    const y = rowY(CHANNEL);
    const view = timeViewOf(s, 'scene');
    view.value = { t0: 0, ppf: 20 };
    const at = (f: number) => ({ x: frameToX(view.value!, f), y });
    await drag(el, at(20), { x: at(20).x - 100, y }, touch);
    expect(frames()).toEqual([10, 20, 40]);
    expect(view.value.t0).toBeCloseTo(5);
    await click(el, at(20), touch);
    await drag(el, at(20), at(25), touch);
    expect(frames()).toEqual([10, 25, 40]);
  });

  it('says what to do when nothing is animated, and shows everything on request', async () => {
    s.state.selectedIds = [];
    const r = sheet();
    expect(r.getByTestId('dopesheet-empty').textContent).toContain('Press I');
    await act(() => void fireEvent.click(r.getByText('Show everything animated')));
    expect(r.getAllByRole('treeitem').length).toBeGreaterThan(1);
  });
});

describe('while it plays', () => {
  it('no panel renders for a frame, and the view turns the page', async () => {
    let rendered = 0;
    const spy = vi.spyOn(s.doc, 'getScene').mockImplementation(
      ((real) => () => {
        rendered++;
        return real.call(s.doc);
      })(SceneDoc.prototype.getScene),
    );
    render(
      <>
        <Timeline session={s} />
        <DopeSheet session={s} />
      </>,
    );
    const view = timeViewOf(s, 'scene');
    await act(() => {
      view.value = { t0: 0, ppf: 40 };
      s.view.playing.value = true;
    });
    rendered = 0;
    for (let f = 2; f <= 25; f++) await act(() => void (s.state.frame = f));
    expect(rendered).toBe(0);
    await act(() => void (s.state.frame = 27));
    expect(view.value!.t0).toBeCloseTo(27 - W / 40 / 10);
    spy.mockRestore();
  });
});
