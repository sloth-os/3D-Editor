import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { Vector3 } from 'three';
import { DeskScene, type Vec3 } from '@3d-editor/core';
import { far, take, type Take } from '../../../packages/core/test/film-take-fixture';
import { session as sessionSignal, toasts } from '../src/app/store';
import { hoveredArea, viewport } from '../src/editor/editor';
import { Viewfinder } from '../src/film/Viewfinder';
import { transportOf } from '../src/playback/transport';
import type { ProjectSession } from '../src/project/session';
import { StatusBar } from '../src/ui/App';
import { enterWorkspace } from '../src/ui/enter-workspace';
import { currentShotView } from '../src/ui/director/ShotList';
import { viewFromCamera } from '../src/ui/director/shots';
import { ViewportEngine } from '../src/viewport/engine';
import { ViewportInteraction } from '../src/viewport/interaction';
import { clonePose, posePosition } from '../src/viewport/navigation';
import { filmSession } from './film-session';
import { createWebGL2Stub } from './webgl2-stub';

/*
 * Looking round from the film for another picture: one take of twelve seconds with Anna, five metres before the
 * camera, and Ben beside her.
 */

let t: Take;
let s: ProjectSession;
let e: ViewportEngine;
let it_: ViewportInteraction;
let el: HTMLElement;
const size = { w: 1600, h: 900 };

/** Runs one turn of the viewport's frame loop. */
const frame = () => (e as unknown as { loop(now: number): void }).loop(performance.now());

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  localStorage.clear();
  Object.assign(size, { w: 1600, h: 900 });
  t = take();
  s = filmSession(t.doc);
  sessionSignal.value = s;
  toasts.value = [];
  hoveredArea.value = 'viewport';
  el = document.createElement('div');
  const canvas = document.createElement('canvas');
  Object.defineProperties(el, { clientWidth: { get: () => size.w }, clientHeight: { get: () => size.h } });
  el.setPointerCapture = () => undefined;
  el.releasePointerCapture = () => undefined;
  el.appendChild(canvas);
  document.body.appendChild(el);
  const { gl } = createWebGL2Stub(canvas);
  canvas.getContext = ((kind: string) => (kind === 'webgl2' ? gl : null)) as typeof canvas.getContext;
  e = new ViewportEngine(canvas, s);
  e.resize();
  it_ = new ViewportInteraction(e, s, el, { run: () => true, openContextMenu: () => undefined });
  viewport.engine = e;
  viewport.interaction = it_;
});
afterEach(() => {
  cleanup();
  transportOf(s).dispose();
  it_.dispose();
  e.dispose();
  el.remove();
  viewport.engine = viewport.interaction = null;
  sessionSignal.value = null;
  vi.unstubAllGlobals();
});

/** The film is seen at a moment of the take (seconds). */
const film = (seconds: number) =>
  act(() => {
    s.view.filmView.value = true;
    transportOf(s).seek(seconds * 24);
    frame();
  });
const lookRound = () =>
  act(() => {
    e.lookRound();
    frame();
  });
const shown = () => currentShotView(s)!;
/** What the shot's camera shows at the frame. */
const filmed = () => viewFromCamera(t.doc, t.shot().camera!, s.state.frame)!;
const ahead = (v: { position: Vec3; target: Vec3 }) =>
  new Vector3(...v.target).sub(new Vector3(...v.position)).normalize();
const off = (a: ReturnType<typeof shown>, b: ReturnType<typeof shown>) => ({
  place: far(a.position, b.position),
  deg: (ahead(a).angleTo(ahead(b)) * 180) / Math.PI,
  lens: Math.abs(a.lens_mm - b.lens_mm),
});
const modes = () => [s.view.filmView.peek(), s.view.cameraView.peek(), s.view.finder.peek()];

const drag = (button: number, dx: number, dy: number, more: PointerEventInit = {}) =>
  act(() => {
    const at = (x: number, y: number) => ({
      ...{ bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button },
      ...{ clientX: x, clientY: y },
      ...more,
    });
    el.dispatchEvent(new PointerEvent('pointerdown', at(400, 300)));
    el.dispatchEvent(new PointerEvent('pointermove', at(400 + dx / 2, 300 + dy / 2)));
    el.dispatchEvent(new PointerEvent('pointermove', at(400 + dx, 300 + dy)));
    el.dispatchEvent(new PointerEvent('pointerup', at(400 + dx, 300 + dy)));
    frame();
  });

describe('leaving the film to look round', () => {
  it.each([
    ['a wide viewport', 1600, 900],
    ['a flat one', 1600, 420],
    ['a phone', 390, 420],
  ])('shows what the camera showed, in %s', (_, w, h) => {
    Object.assign(size, { w, h });
    e.resize();
    film(5);
    expect(modes()).toEqual([true, true, false]);
    const was = filmed();
    lookRound();
    expect(modes()).toEqual([false, false, true]);
    const { place, deg, lens } = off(shown(), was);
    expect(place).toBeLessThan(0.001);
    expect(deg).toBeLessThan(0.05);
    expect(lens).toBeLessThan(0.05);
    // the frame of the film's shape lies over it, with something beside it
    const r = e.cameraFrameRect()!;
    expect(r.w / r.h).toBeCloseTo(16 / 9, 3);
    expect(r.w).toBeLessThan(w * 0.9);
    // round whom the shot is of: Anna stands five metres before the camera
    expect(e.pose.distance).toBeGreaterThan(4);
    expect(e.pose.distance).toBeLessThan(6);
  });

  it('begins with the picture of the moment, also of a camera that has moved', () => {
    t.ok('film.camera', {
      shot: 'Take',
      marks: [
        { who: 'Anna', framing: 'medium' },
        { time: 4, who: 'Ben', framing: 'close_up', travel: 2, lens_mm: 70 },
      ],
    });
    film(6);
    const was = filmed();
    lookRound();
    const { place, deg, lens } = off(shown(), was);
    expect([place < 0.001, deg < 0.05, lens < 0.05]).toEqual([true, true, true]);
    expect(shown().lens_mm).toBeGreaterThan(60);
  });

  it('is what the middle button does over the film', () => {
    film(5);
    const was = filmed();
    drag(1, 60, 0);
    expect(modes()).toEqual([false, false, true]);
    // round Anna: as far from her as before, and looking at her
    const anna = new DeskScene(t.doc).subject(t.id('Anna'), s.state.frame)!.chest;
    const now = shown();
    expect(far(now.position, was.position)).toBeGreaterThan(1);
    expect(Math.abs(far(now.position, anna) - far(was.position, anna))).toBeLessThan(0.3);
  });

  it('leaves the view of the scene as it was', () => {
    const scene = clonePose(e.pose);
    e.persistPose();
    const kept = localStorage.getItem('3d-editor:view:film-test');
    film(5);
    lookRound();
    drag(0, 90, 20);
    expect(posePosition(e.pose).distanceTo(posePosition(scene))).toBeGreaterThan(0.5);
    expect(localStorage.getItem('3d-editor:view:film-test')).toBe(kept);
    act(() => void (s.view.filmView.value = true));
    expect(modes()).toEqual([true, true, false]);
    expect(e.pose).toEqual(scene);
  });

  it('ends with the camera view and with another workspace', () => {
    film(5);
    lookRound();
    act(() => void (s.view.cameraView.value = true));
    expect(modes()).toEqual([false, true, false]);
    film(5);
    lookRound();
    act(() => enterWorkspace(s, 'Layout'));
    expect(s.view.finder.peek()).toBe(false);
  });
});

describe('the view while one looks for a picture', () => {
  beforeEach(() => {
    film(5);
    lookRound();
  });

  it('turns with every drag: round them, on the spot, to the side', () => {
    const was = shown();
    s.state.selectedIds = [];
    drag(0, 50, 0);
    expect(off(shown(), was).place).toBeGreaterThan(1);
    expect(s.state.selectedIds).toEqual([]);

    // on the spot, with the right button: what was in the middle went along with the pointer
    const before = shown();
    drag(2, 100, 0);
    const turned = off(shown(), before);
    expect(turned.place).toBeLessThan(0.001);
    expect(turned.deg).toBeGreaterThan(2);
    const p = new Vector3(...before.position).addScaledVector(ahead(before), 5);
    expect(e.project(p).x).toBeGreaterThan(e.width / 2 + 85);
    expect(e.project(p).x).toBeLessThan(e.width / 2 + 115);

    // and with the first one while Turn is on
    act(() => void (s.view.finderTurns.value = true));
    drag(0, 0, 60);
    expect(off(shown(), before).place).toBeLessThan(0.001);
    act(() => void (s.view.finderTurns.value = false));

    const aside = shown();
    drag(0, 80, 0, { shiftKey: true });
    const moved = off(shown(), aside);
    expect([moved.place > 0.1, moved.deg < 0.001]).toEqual([true, true]);
  });

  it('keeps what lies in the frame when the viewport gets another shape', () => {
    const was = shown();
    Object.assign(size, { w: 500, h: 800 });
    e.resize();
    frame();
    expect(off(shown(), was)).toMatchObject({ place: 0, deg: 0 });
    expect(off(shown(), was).lens).toBeLessThan(0.02);
  });

  it('goes along when the playhead moves, and stays where it was turned to', () => {
    const was = shown();
    act(() => transportOf(s).seek(8 * 24));
    expect(s.state.frame).toBe(193);
    expect(modes()).toEqual([false, false, true]);
    expect(off(shown(), was)).toEqual({ place: 0, deg: 0, lens: 0 });
  });
});

describe('the bar of the viewfinder', () => {
  const bar = () => {
    film(5);
    lookRound();
    const ui = render(<Viewfinder s={s} engine={e} />);
    return { ...ui, at: (id: string) => ui.getByTestId(id) };
  };
  const key = (k: string, on: EventTarget = window) =>
    act(
      () => void on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })),
    );
  const marks = () => t.doc.getShotFilm(t.shot().id).camera_marks?.marks ?? [];

  it('marks the picture for the moment, and shows the film with it', () => {
    const ui = bar();
    expect(ui.at('viewfinder').textContent).toMatch(/^5\.0 sTake/);
    drag(0, 70, 10);
    const wanted = shown();
    fireEvent.click(ui.at('finder-mark'));
    expect(marks().map((m) => [m.from, m.to, m.lands ?? false])).toEqual([
      [0, 0, false],
      [expect.any(Number), 120, true],
    ]);
    expect(modes()).toEqual([true, true, false]);
    expect(transportOf(s).frame.peek()).toBe(120);
    // the film shows what lay in the frame
    const { place, deg, lens } = off(filmed(), wanted);
    expect(place).toBeLessThan(0.02);
    expect(deg).toBeLessThan(0.3);
    expect(lens).toBeLessThan(0.2);
  });

  it('marks with Enter, goes back with Escape, and leaves the keys to who has them', () => {
    const ui = bar();
    key('Escape');
    expect([modes(), marks()]).toEqual([[true, true, false], []]);
    lookRound();
    // in a field, and while the pointer is over something else
    const field = document.body.appendChild(document.createElement('input'));
    key('Enter', field);
    field.remove();
    hoveredArea.value = 'timeline';
    key('Enter');
    expect(marks()).toEqual([]);
    hoveredArea.value = 'viewport';
    key('Enter');
    expect(marks()).toHaveLength(2);
    ui.unmount();
  });

  it('has the lens of the picture, and changes it where one stands', () => {
    const ui = bar();
    const was = shown();
    expect(ui.at('finder-lens').textContent).toContain('35');
    const field = ui.at('finder-lens');
    fireEvent.pointerDown(field, { button: 0, clientX: 5, pointerId: 1 });
    fireEvent.pointerUp(field, { button: 0, clientX: 5, pointerId: 1 });
    const input = field.matches('input') ? field : field.querySelector('input')!;
    fireEvent.input(input, { target: { value: '85' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const now = shown();
    expect(now.lens_mm).toBeCloseTo(85, 1);
    expect(off(now, was)).toMatchObject({ place: 0, deg: 0 });
    // (Enter was the field's)
    expect(s.view.finder.peek()).toBe(true);
  });

  it('has the status bar say what the mouse does now', () => {
    const ui = render(<StatusBar />);
    const words = () => ui.getByTestId('statusbar').textContent;
    expect(words()).toContain('LMB Select MMB Rotate View RMB Context Menu');
    film(5);
    lookRound();
    expect(words()).toContain('LMB Go Round Shift LMB Move RMB Turn Enter Mark Here Esc Back');
    act(() => void (s.view.finderTurns.value = true));
    expect(words()).toContain('LMB Turn');
    act(() => void (s.view.filmView.value = true));
    expect(words()).toContain('LMB Select');
  });

  it('marks nothing where the film has no shot', () => {
    const ui = bar();
    act(() => void (s.state.frame = 900));
    expect(ui.at('viewfinder').textContent).toContain('No shot at this frame');
    expect((ui.at('finder-mark') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(ui.at('finder-back'));
    expect([modes(), s.state.frame]).toEqual([[true, true, false], 121]);
  });
});
