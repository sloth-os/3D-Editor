import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import {
  DeskScene,
  fcurveKey,
  filmTimeline,
  getShots,
  type CameraMarkData,
  type Vec3,
} from '@3d-editor/core';
import { Vector3 } from 'three';
import { far, take, type Take } from '../../../packages/core/test/film-take-fixture';
import { session as sessionSignal, toasts } from '../src/app/store';
import { run, viewport } from '../src/editor/editor';
import { markHere, markWords, sideWords } from '../src/film/edit/camera-marks';
import { ClipInspector } from '../src/film/edit/ClipInspector';
import { EditTimeline } from '../src/film/edit/EditTimeline';
import { hitShots, markPlaces, markRoom, MARKS_H, SHOT_BAR, type EditHit } from '../src/film/edit/model';
import { chooseShots, editStateOf } from '../src/film/edit/state';
import { transportOf } from '../src/playback/transport';
import type { ProjectSession } from '../src/project/session';
import { fitRange, frameToX } from '../src/ui/time/time-view';
import { timeViewOf } from '../src/ui/time/use-time-canvas';
import { filmSession } from './film-session';

/*
 * The marks a shot's camera goes through, on the edit timeline and in the panel Clip: one take of twelve seconds with
 * two people, whose camera turns from one to the other.
 */

const W = 1040;
/** The ruler; then the shots (64), whose marks lie under their name bar. */
const TOP = 29;
const Y = { marks: TOP + 2 + SHOT_BAR + MARKS_H / 2, shots: TOP + 46 };

const THREE = [
  { who: 'Anna', framing: 'medium', side_deg: 30, lens_mm: 40 },
  { on: 'You knew', framing: 'close_up', travel: 2 },
  { on: 'never said', look: 'Ben', travel: 2 },
];

let t: Take;
let s: ProjectSession;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    ...{ x: 0, y: 0, left: 0, top: 0, right: W, bottom: 400, width: W, height: 400 },
    toJSON: () => ({}),
  } as DOMRect);
  t = take();
  s = filmSession(t.doc);
  sessionSignal.value = s;
  toasts.value = [];
});
afterEach(() => {
  transportOf(s).dispose();
  cleanup();
  vi.restoreAllMocks();
  viewport.engine = null;
  sessionSignal.value = null;
});

const marks = (): CameraMarkData[] =>
  (t.doc.getShotFilm(t.shot().id).camera_marks?.marks ?? []).map(({ saw: _, ...m }) => m);
const times = () => marks().map((m) => [m.from, m.to]);
const shot = () => filmTimeline(t.doc).shots[0];
const chosen = () => editStateOf(s).chosen.peek();
const steps = () => s.undo.undoStack.length;
const three = () => {
  t.marks(THREE);
  s.undo.clear();
};

// ---------------------------------------------------------------- pointer and keys on the canvas

const x = (frame: number) =>
  frameToX(timeViewOf(s, 'film').peek() ?? fitRange({ start: 0, end: filmTimeline(t.doc).length }, W), frame);
const pointer = (type: string, at: { x: number; y: number }, more: object) =>
  new PointerEvent(type, {
    ...{ bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse' },
    ...{ clientX: at.x, clientY: at.y, buttons: type === 'pointerup' ? 0 : 1 },
    ...more,
  });
type Place = [frame: number, y: number];
async function drag(el: Element, from: Place, to: Place, end = true) {
  const [a, b] = [from, to].map(([f, y]) => ({ x: x(f), y }));
  await act(() => {
    el.dispatchEvent(pointer('pointerdown', a, { altKey: false }));
    el.dispatchEvent(pointer('pointermove', { x: (a.x + b.x) / 2, y: b.y }, {}));
    el.dispatchEvent(pointer('pointermove', b, {}));
    if (end) el.dispatchEvent(pointer('pointerup', b, {}));
  });
}
const click = (el: Element, [f, y]: Place) =>
  act(() => {
    el.dispatchEvent(pointer('pointerdown', { x: x(f), y }, {}));
    el.dispatchEvent(pointer('pointerup', { x: x(f), y }, {}));
  });
const key = (el: Element, k: string, more: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  });
const timeline = () => render(<EditTimeline s={s} />).getByTestId('edit-canvas');

/** The viewport looks from somewhere at somewhere. */
function looking(position: Vec3, target: Vec3): void {
  const d = new Vector3(...position).sub(new Vector3(...target));
  viewport.engine = {
    ...{ width: 1600, height: 900, viewCamera: () => null },
    pose: {
      target: new Vector3(...target),
      distance: d.length(),
      yaw: Math.atan2(d.x, -d.y),
      pitch: Math.asin(d.z / d.length()),
      ...{ ortho: false, fovY: 0.6 },
    },
  } as never;
}

describe('marks on the time of the film', () => {
  const hit = (frame: number, y: number, ppf = 3): EditHit | null => {
    const film = filmTimeline(t.doc);
    return hitShots(film, { fade_in: 0, fade_out: 0 }, frame, y, ppf, 7);
  };
  const BAND = 2 + SHOT_BAR + MARKS_H / 2;

  it('lie where the camera sets off and is there, in slow motion too', () => {
    three();
    expect(markPlaces(shot())).toEqual([
      { mark: 1, leaves: 0, there: 0 },
      { mark: 2, leaves: 72, there: 120 },
      { mark: 3, leaves: 156, there: 204 },
    ]);
    t.ok('film.shot', { shot: 'Take', speed: 0.5 });
    expect(markPlaces(shot())[1]).toEqual({ mark: 2, leaves: 144, there: 240 });
    // (the scene's frames: after the mark before it, before the one after it is there)
    expect([2, 3].map((n) => markRoom(shot(), n))).toEqual([
      [1, 201],
      [73, 288],
    ]);
  });

  it('are under the pointer where they are drawn, the beginning of a way too', () => {
    three();
    expect(hit(119, BAND)).toMatchObject({ on: 'MARK', mark: 2, part: 'THERE' });
    expect(hit(73, BAND)).toMatchObject({ on: 'MARK', mark: 2, part: 'LEAVES' });
    expect(hit(205, BAND)).toMatchObject({ on: 'MARK', mark: 3, part: 'THERE' });
    // the middle of a way, the shot's beginning, and anything below them are the shot
    expect(hit(96, BAND)).toMatchObject({ on: 'SHOT', part: 'BODY' });
    expect(hit(1, BAND)).toMatchObject({ on: 'SHOT', part: 'START' });
    expect(hit(119, 45)).toMatchObject({ on: 'SHOT', part: 'BODY' });
    // where the whole shot is a few pixels wide it is drawn without them
    expect(hit(119, BAND, 0.1)).toMatchObject({ on: 'SHOT' });
  });
});

describe('a mark on the edit timeline', () => {
  it('is chosen with a click, which goes there without turning the view', async () => {
    three();
    const el = timeline();
    await click(el, [120, Y.marks]);
    expect(chosen()).toMatchObject({ shots: new Set([t.shot().id]), mark: 2 });
    expect(transportOf(s).frame.peek()).toBe(120);
    // one looks round: the scene is at that moment
    expect([s.view.filmView.peek(), s.state.frame]).toEqual([false, 121]);
    await click(el, [150, Y.shots]);
    expect(chosen()).toMatchObject({ shots: new Set([t.shot().id]), mark: null });
  });

  it('goes with X, and the shot stays, however often it is pressed', async () => {
    three();
    const el = timeline();
    await click(el, [120, Y.marks]);
    await key(el, 'x');
    expect(times()).toEqual([
      [0, 0],
      [156, 204],
    ]);
    expect(steps()).toBe(1);
    await key(el, 'x');
    expect(getShots(t.doc)).toHaveLength(1);
    expect(steps()).toBe(1);
  });

  it('moves with its way, and then goes by the time, not by the words', async () => {
    three();
    const el = timeline();
    await drag(el, [120, Y.marks], [141, Y.marks]);
    expect(times()).toEqual([
      [0, 0],
      [93, 141],
      [156, 204],
    ]);
    expect(marks()[1].on).toBeUndefined();
    expect(steps()).toBe(1);
    expect(chosen().mark).toBe(2);
    await act(() => void s.undo.undo());
    expect(marks()[1]).toMatchObject({ from: 72, to: 120, on: 'You knew' });
    // not before the one before it, whatever the hand does
    await drag(el, [120, Y.marks], [3, Y.marks]);
    expect(times()[1]).toEqual([1, 49]);
  });

  it('sets off later when the beginning of its way is dragged, and is there when it was', async () => {
    three();
    const el = timeline();
    await drag(el, [72, Y.marks], [91, Y.marks]);
    expect(times()[1]).toEqual([91, 120]);
    expect(steps()).toBe(1);
    // one that is there at its words keeps them
    await act(() => {
      t.ok('film.camera_mark', { shot: 'Take', mark: 2, on: 'You knew', lands: true, travel: 2 });
    });
    expect(marks()[1]).toMatchObject({ from: 24, to: 72, lands: true });
    await drag(el, [24, Y.marks], [40, Y.marks]);
    expect(marks()[1]).toMatchObject({ from: 40, to: 72, on: 'You knew', lands: true });
  });

  it('is one of those a half of the shot shows after a cut, by its number there', async () => {
    three();
    t.ok('film.shot_split', { frame: 130, name: 'Rest' });
    s.undo.clear();
    const [half, rest] = [0, 1].map((i) => () => markPlaces(filmTimeline(t.doc).shots[i]));
    const first = [
      { mark: 1, leaves: 0, there: 0 },
      { mark: 2, leaves: 72, there: 120 },
    ];
    expect(half()).toEqual(first);
    expect(rest()).toEqual([
      { mark: 1, leaves: 130, there: 130 },
      { mark: 2, leaves: 156, there: 204 },
    ]);
    const el = timeline();
    await click(el, [204, Y.marks]);
    const { id } = filmTimeline(t.doc).shots[1].shot;
    expect(chosen()).toMatchObject({ shots: new Set([id]), mark: 2 });
    await drag(el, [204, Y.marks], [220, Y.marks]);
    expect(rest()[1]).toEqual({ mark: 2, leaves: 172, there: 220 });
    expect(half()).toEqual(first);
    await key(el, 'x');
    expect(rest()).toEqual([{ mark: 1, leaves: 130, there: 130 }]);
    // (the one it begins at is not to be taken out with a key: there is nothing chosen then)
    await key(el, 'x');
    expect(rest()).toHaveLength(1);
    expect(half()).toEqual(first);
  });

  it('stays where it was when the drag is given up', async () => {
    three();
    const el = timeline();
    await drag(el, [120, Y.marks], [141, Y.marks], false);
    await act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await act(() => void el.dispatchEvent(pointer('pointerup', { x: x(141), y: Y.marks }, {})));
    expect(times()[1]).toEqual([72, 120]);
    expect(steps()).toBe(0);
  });
});

describe('a mark at the playhead', () => {
  it('has the picture of the viewport, turned by hand, and shows the film with it', async () => {
    const was = t.at(0);
    const el = timeline();
    // (on the ruler)
    await click(el, [168, 8]);
    expect(s.state.frame).toBe(169);
    looking([3, -6, 1.8], [4, 0, 1.3]);
    await key(el, 'M', { shiftKey: true });
    expect(marks()).toHaveLength(2);
    expect(steps()).toBe(1);
    const there = t.at(7);
    expect(far(there.position, [3, -6, 1.8])).toBeLessThan(0.01);
    expect(there.forward[0]).toBeCloseTo(1 / Math.hypot(1, 6, 0.5), 2);
    expect(far(t.at(0).position, was.position)).toBeLessThan(0.03);
    expect(chosen().mark).toBe(2);
    expect([s.view.filmView.peek(), transportOf(s).frame.peek()]).toEqual([true, 168]);
  });

  it('keeps the picture of the film while that is what one sees', async () => {
    three();
    s.view.filmView.value = true;
    transportOf(s).seek(100);
    const was = t.at(100 / 24);
    act(() => markHere(s));
    // (in the middle of a way: it is there now, on the way to where it goes)
    expect(marks()).toHaveLength(4);
    expect(far(t.at(100 / 24).position, was.position)).toBeLessThan(0.03);
    expect(chosen().mark).toBe(2);
  });

  it('asks for a place and for a view first', () => {
    s.view.filmView.value = false;
    s.state.frame = 5;
    markHere(s);
    expect(toasts.value.at(-1)?.message).toMatch(/^Look round from the film first/);
    s.state.frame = 900;
    markHere(s, shot());
    expect(toasts.value.at(-1)?.message).toBe('Move the playhead into Take first');
    markHere(s);
    expect(toasts.value.at(-1)?.message).toBe('Move the playhead into a shot first');
    expect(marks()).toEqual([]);
  });
});

describe('the camera in the panel Clip', () => {
  const inspect = async (mark: number | null = null) => {
    const r = render(<ClipInspector s={s} />);
    await act(() => {
      editStateOf(s).chosen.value = { ...chooseShots([t.shot().id]), mark };
    });
    return r;
  };
  const press = (el: HTMLElement) => act(() => void fireEvent.click(el));
  const typeNumber = (el: HTMLElement, value: string) =>
    act(() => {
      fireEvent.pointerDown(el, { button: 0, clientX: 5, pointerId: 1 });
      fireEvent.pointerUp(el, { button: 0, clientX: 5, pointerId: 1 });
    }).then(() =>
      act(() => {
        const input = el.querySelector('input')!;
        fireEvent.input(input, { target: { value } });
        fireEvent.keyDown(input, { key: 'Enter' });
      }),
    );
  const pick = async (r: ReturnType<typeof render>, field: string, label: string) => {
    await press(r.getByTestId(field));
    const rows = [...document.querySelectorAll(`[data-testid="${field}-list"] .pick-row`)] as HTMLElement[];
    const row = rows.find((k) => k.textContent?.startsWith(label));
    if (!row) throw new Error(`no ${label} among ${rows.map((k) => k.textContent).join(', ')}`);
    await press(row);
  };

  it('tells how it is done while there are none', async () => {
    const r = await inspect();
    expect(r.getByTestId('camera-marks-none').textContent).toContain('Mark here');
    expect(r.queryByTestId('camera-lay-again')).toBeNull();
    looking([0, -6, 1.8], [0, 0, 1.3]);
    await act(() => transportOf(s).seek(72));
    await press(r.getByTestId('camera-mark-here'));
    expect(r.getByTestId('camera-marks').children).toHaveLength(2);
    expect(r.getByTestId('mark-settings').textContent).toContain('Mark 2');
  });

  it('has a row for each, says what is new at it, and goes there', async () => {
    three();
    const r = await inspect();
    const row = (n: number) => r.getByTestId(`camera-mark-${n}`);
    expect(row(1).textContent).toBe('1beginsAnna, medium, from the front, their left, 40 mm');
    expect(row(2).textContent).toBe('23 → 5 s “You knew”close up');
    expect(row(3).textContent).toBe('36.5 → 8.5 s “never said”looks at Ben');
    expect(r.queryByTestId('mark-settings')).toBeNull();
    await press(row(3));
    expect(transportOf(s).frame.peek()).toBe(204);
    expect(row(3).getAttribute('aria-pressed')).toBe('true');
    expect(row(3).getAttribute('aria-current')).toBe('true');
    // on the way to the second
    await act(() => transportOf(s).seek(80));
    expect(row(2).getAttribute('aria-current')).toBe('true');
    expect(row(3).getAttribute('aria-current')).toBeNull();
  });

  it('has rows for those alone that the half of a cut shot shows', async () => {
    three();
    t.ok('film.shot_split', { frame: 130, name: 'Rest' });
    const r = render(<ClipInspector s={s} />);
    const { id } = filmTimeline(t.doc).shots[1].shot;
    await act(() => {
      editStateOf(s).chosen.value = { ...chooseShots([id]), mark: null };
    });
    const rows = [...r.getByTestId('camera-marks').children].map((x) => x.textContent);
    expect(rows).toEqual([
      '1beginsAnna, close up, from the front, their left, 40 mm',
      '21.1 → 3.1 s “never said”looks at Ben',
    ]);
  });

  it('changes one of them: its time, its words, what it shows', async () => {
    three();
    const r = await inspect(2);
    const field = (id: string) => r.getByTestId(`mark-${id}`);
    await typeNumber(field('there'), '4');
    expect(marks()[1]).toMatchObject({ from: 72, to: 96, on: 'You knew' });
    await typeNumber(field('leaves'), '2.5');
    expect(times()[1]).toEqual([60, 96]);
    expect(marks()[1].on).toBeUndefined();
    const on = field('on') as HTMLInputElement;
    await act(() => {
      fireEvent.input(on, { target: { value: 'the spring' } });
      fireEvent.blur(on);
    });
    // ('Since the spring, and …': the words of the line from 5 s on)
    expect(marks()[1].on).toBe('the spring');
    expect(marks()[1].from).toBeGreaterThan(120);
    await press(r.getByTestId('mark-lands-THERE'));
    expect(marks()[1]).toMatchObject({ on: 'the spring', lands: true });
    expect(steps()).toBe(4);
    expect(toasts.value.filter((k) => k.level === 'error')).toEqual([]);
  });

  it('shows paler what comes from the mark before, and takes back what one says itself', async () => {
    three();
    const r = await inspect(2);
    const word = (id: string) => r.getByTestId(`mark-${id}`).closest('.cam-word')!;
    expect(word('framing').classList.contains('inherited')).toBe(false);
    expect(word('side_deg').classList.contains('inherited')).toBe(true);
    expect(r.getByTestId('mark-side_deg').textContent).toContain('30');
    await typeNumber(r.getByTestId('mark-side_deg'), '-20');
    expect(marks()[1].side_deg).toBe(-20);
    expect(word('side_deg').classList.contains('inherited')).toBe(false);
    await press(r.getByTestId('mark-clear-side_deg'));
    expect(marks()[1].side_deg).toBeUndefined();
    // across the picture in hundredths, as the eye measures
    await press(r.getByText('More'));
    await typeNumber(r.getByTestId('mark-x'), '25');
    expect(marks()[1].x).toBe(0.25);
  });

  it('puts the camera before somebody else, and lets it look at and be sharp on others', async () => {
    three();
    const r = await inspect(2);
    await pick(r, 'mark-who', 'Ben');
    expect(marks()[1].who).toBe('Ben');
    await pick(r, 'mark-focus', 'Anna');
    expect(marks()[1].focus).toBe('Anna');
    await pick(r, 'mark-look', 'Anna');
    expect(marks()[1].look).toBe('Anna');
    await pick(r, 'mark-look', 'Whom it stands before');
    expect(marks()[1].look).toBeUndefined();
    await press(r.getByTestId('mark-then-STAY'));
    expect(marks()[1].then).toBe('STAY');
    expect(steps()).toBe(5);
  });

  it('gives one the picture of the viewport, and takes one out', async () => {
    three();
    const r = await inspect(3);
    s.view.filmView.value = true;
    await press(r.getByTestId('mark-from-view'));
    expect(toasts.value.at(-1)?.message).toMatch(/^Look round from the film first/);
    expect(steps()).toBe(0);
    s.view.filmView.value = false;
    looking([5, -4, 1.6], [4, 0, 1.3]);
    await press(r.getByTestId('mark-from-view'));
    expect(far(t.at(11).position, [5, -4, 1.6])).toBeLessThan(0.01);
    await press(r.getByTestId('mark-take-out'));
    expect(marks()).toHaveLength(2);
    expect(r.queryByTestId('mark-settings')).toBeNull();
    expect(r.getByTestId('camera-marks').children).toHaveLength(2);
  });

  it('says when the camera was moved by hand, and lays its marks again', async () => {
    three();
    const was = t.at(5);
    const r = await inspect();
    expect(r.queryByTestId('camera-by-hand')).toBeNull();
    const camera = t.shot().camera!;
    await act(() => {
      for (const c of t.doc.listFCurves(camera)) t.doc.removeFCurve(fcurveKey(c));
      t.doc.updateObject(camera, { location: [9, 9, 9] });
    });
    expect(far(t.at(5).position, was.position)).toBeGreaterThan(3);
    expect(r.getByTestId('camera-by-hand').textContent).toContain('by hand');
    await press(r.getByTestId('camera-lay-again'));
    expect(far(t.at(5).position, was.position)).toBeLessThan(0.03);
    expect(r.queryByTestId('camera-by-hand')).toBeNull();
  });

  it('changes nothing in an approved shot, and says why', async () => {
    three();
    run('film.approve', { shots: ['Take'], by: 'Ana' }, 'ui');
    const before = times();
    const r = await inspect(2);
    await press(r.getByTestId('mark-take-out'));
    expect(toasts.value.at(-1)).toMatchObject({
      level: 'error',
      message: expect.stringMatching(/^Shot Take is approved by Ana/),
    });
    expect(times()).toEqual(before);
  });
});

describe('what a mark says in words', () => {
  it('says from where somebody is seen', () => {
    expect([0, 30, -45, 90, -90, 140, 180].map(sideWords)).toEqual([
      'from the front',
      'from the front, their left',
      'from the front, their right',
      'their left side',
      'their right side',
      'from behind, their left',
      'from behind',
    ]);
  });

  it('calls a mark put in from a view by whom it shows', () => {
    const { aspect } = new DeskScene(t.doc);
    expect(aspect).toBeGreaterThan(1);
    looking([3, -6, 1.8], [4, 0, 1.3]);
    transportOf(s).seek(168);
    markHere(s);
    const all = marks()[1];
    const words = markWords(t.doc, { mark: 2, leaves_s: 5, there_s: 7, own: all, all });
    expect(words).toMatch(/^Ben, \d+ mm/);
  });
});
