import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { SceneDoc } from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { registry, viewport } from '../src/editor/editor';
import { registerUiOperators } from '../src/editor/ui-operators';
import { VIEW_MENU } from '../src/editor/menus';
import type { ProjectSession } from '../src/project/session';
import { currentFlight, endFlight, startFlight } from '../src/stage/fly/fly';
import { floorOf } from '../src/stage/fly/ground';
import { flyModule } from '../src/stage/hooks';
import { CameraMover, EYES, RESTING, nextPace, type Carrying } from '../src/stage/record/movers';
import { currentTake, endTake } from '../src/stage/record/recorder';
import { DEFAULT_POSE, clonePose, posePosition, type ViewPose } from '../src/viewport/navigation';
import type { ViewportEngine } from '../src/viewport/engine';
import { filmSession } from './film-session';

/* Flying through the scene (docs/film-interface.md): every key, what stays, what goes back, and a take. */

registerUiOperators(registry);

let s: ProjectSession;
let host: HTMLElement;
let clock = 0;
let frames: ((t: number) => void)[] = [];
interface Flown {
  pose: ViewPose;
  overrides: Map<string, number[]> | null;
}
let engine: ViewportEngine & Flown;

/** The page goes on by so many seconds. */
function pass(seconds: number): void {
  for (let i = 0; i < seconds * 50; i++) {
    clock += 20;
    const now = frames;
    frames = [];
    for (const f of now) f(clock);
  }
}
const key = (code: string, type = 'keydown', more: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent(type, {
    code,
    key: code.replace(/^Key/, '').toLowerCase(),
    bubbles: true,
    cancelable: true,
    ...more,
  });
  window.dispatchEvent(e);
  return e;
};
const hold = (code: string, seconds: number, more: KeyboardEventInit = {}) => {
  key(code, 'keydown', more);
  pass(seconds);
  key(code, 'keyup');
};
const layer = () => host.querySelector<HTMLElement>('[data-testid=fly-layer]');
const at = () => posePosition(engine.pose).toArray();
const pointer = (type: string, x: number, y: number, more: PointerEventInit = {}) =>
  layer()!.dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, ...more }),
  );

beforeEach(() => {
  clock = 1000;
  frames = [];
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
  s = filmSession(SceneDoc.create());
  sessionSignal.value = s;
  host = document.createElement('div');
  const canvas = document.createElement('canvas');
  host.append(canvas);
  document.body.append(host);
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 400 });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 400 });
  const pose = { ...DEFAULT_POSE(), target: new THREE.Vector3(0, 0, 2), distance: 10, yaw: 0, pitch: 0 };
  engine = {
    canvas,
    width: 400,
    height: 400,
    pose,
    camera: new THREE.PerspectiveCamera(),
    overrides: null,
    objects: { pickables: () => [] },
    setPose(p: ViewPose) {
      engine.pose = p;
    },
    setPreview() {},
    setMatrixOverrides(m: Map<string, number[]> | null) {
      engine.overrides = m;
    },
    viewCamera: () => s.evaluator.evaluate(1).activeCamera,
    rayAt: () => new THREE.Raycaster(),
  } as unknown as ViewportEngine & Flown;
  viewport.engine = engine;
});
afterEach(() => {
  endFlight(false);
  endTake(false);
  host.remove();
  viewport.engine = null;
  sessionSignal.value = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('flying with the keys', () => {
  beforeEach(() => startFlight(engine, s));

  it.each([
    ['KeyW', 1, 1],
    ['KeyS', 1, -1],
    ['KeyD', 0, 1],
    ['KeyA', 0, -1],
    ['KeyE', 2, 1],
    ['KeyQ', 2, -1],
    ['ArrowUp', 1, 1],
    ['ArrowLeft', 0, -1],
  ])('%s goes along axis %i', (code, axis, sign) => {
    const from = at();
    hold(code, 1);
    const by = at().map((v, k) => v - from[k]);
    expect(by[axis] * sign).toBeGreaterThan(2);
    by.forEach((v, k) => k !== axis && expect(v).toBeCloseTo(0, 6));
  });

  it('ahead is where one looks, up and down too', () => {
    pointer('pointermove', 100, 100);
    pointer('pointermove', 100, 300);
    pass(0.6);
    expect(engine.pose.pitch).toBeGreaterThan(0.3);
    hold('KeyW', 1);
    expect(at()[2]).toBeLessThan(1.5);
    pointer('pointermove', 250, 300);
    pass(0.6);
    expect(engine.pose.yaw).toBeLessThan(-0.2);
  });

  it('Shift is faster, Alt slower, the wheel sets the pace and shows it', () => {
    const way = (more: KeyboardEventInit) => {
      const y = at()[1];
      hold('KeyW', 1, more);
      pass(1);
      return at()[1] - y;
    };
    const plain = way({});
    expect(way({ shiftKey: true })).toBeGreaterThan(plain * 2);
    expect(way({ altKey: true })).toBeLessThan(plain * 0.5);
    const pace = currentFlight.peek()!.pace;
    layer()!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
    expect(currentFlight.peek()!.pace).toBeCloseTo(nextPace(pace, true), 6);
    expect(host.querySelector('[data-testid=fly-pace]')!.textContent).toContain('m/s');
    expect(way({})).toBeGreaterThan(plain * 1.1);
    layer()!.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }));
  });

  it('G keeps to the ground at the height of the eyes, G again flies', () => {
    key('KeyG');
    pass(2);
    expect(at()[2]).toBeCloseTo(EYES, 2);
    hold('KeyE', 0.5);
    expect(at()[2]).toBeCloseTo(EYES, 2);
    key('KeyG');
    hold('KeyE', 0.5);
    expect(at()[2]).toBeGreaterThan(EYES + 0.5);
  });

  it.each(['Enter', 'click'])('%s stays', (how) => {
    hold('KeyW', 1);
    const there = at();
    if (how === 'click') pointer('pointerdown', 10, 10, { button: 0, pointerType: 'mouse' });
    else key('Enter', 'keydown', { key: 'Enter' });
    expect(layer()).toBeNull();
    at().forEach((v, k) => expect(v).toBeCloseTo(there[k], 6));
    expect(currentFlight.peek()).toBeNull();
  });

  it('Escape goes back, and the keys are free again', () => {
    const from = clonePose(engine.pose);
    expect(key('KeyG').defaultPrevented).toBe(true);
    hold('KeyW', 1);
    key('Escape', 'keydown', { key: 'Escape' });
    expect(engine.pose).toEqual(from);
    expect(key('KeyG').defaultPrevented).toBe(false);
  });

  it('a mouse held by the picture looks, stays with a click, and goes back when the browser frees it', () => {
    let holder: Element | null = host;
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => holder });
    Object.defineProperty(document, 'exitPointerLock', { configurable: true, value: () => (holder = null) });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const look = (movementX: number) => {
      const e = new MouseEvent('mousemove');
      Object.defineProperties(e, { movementX: { value: movementX }, movementY: { value: 0 } });
      document.dispatchEvent(e);
      pass(0.6);
    };
    try {
      document.dispatchEvent(new Event('pointerlockchange'));
      const from = clonePose(engine.pose);
      look(-900); // the pointer was put back
      expect(engine.pose.yaw).toBeCloseTo(from.yaw, 6);
      look(80);
      expect(engine.pose.yaw).toBeLessThan(from.yaw - 0.1);
      holder = null;
      document.dispatchEvent(new Event('pointerlockchange'));
      expect(layer()).toBeNull();
      expect(engine.pose).toEqual(from);
      startFlight(engine, s);
      holder = host;
      document.dispatchEvent(new Event('pointerlockchange'));
      look(80);
      window.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, cancelable: true }));
      expect(layer()).toBeNull();
      expect(engine.pose.yaw).toBeLessThan(from.yaw - 0.1);
    } finally {
      delete (document as { pointerLockElement?: unknown }).pointerLockElement;
      delete (document as { exitPointerLock?: unknown }).exitPointerLock;
    }
  });

  it('nothing is written while the view flies', () => {
    const n = s.undo.undoStack.length;
    hold('KeyW', 1);
    key('Enter', 'keydown', { key: 'Enter' });
    expect(s.undo.undoStack).toHaveLength(n);
  });
});

describe('two thumbs', () => {
  it('the left one moves, the right one looks', () => {
    startFlight(engine, s);
    const touch = (id: number) => ({ pointerId: id, pointerType: 'touch' });
    const from = at();
    pointer('pointerdown', 80, 300, touch(1));
    pointer('pointermove', 80, 240, touch(1));
    pass(1);
    expect(at()[1] - from[1]).toBeGreaterThan(1.5);
    pointer('pointerdown', 320, 300, touch(2));
    pointer('pointermove', 260, 300, touch(2));
    pass(0.5);
    expect(engine.pose.yaw).toBeGreaterThan(0.1);
    pointer('pointerup', 80, 240, touch(1));
    pass(1);
    const still = at();
    pass(1);
    expect(at()[1]).toBeCloseTo(still[1], 2);
    expect(layer()).not.toBeNull();
  });
});

describe('through a camera', () => {
  const cam = () => s.doc.getObject(s.doc.getScene().camera!)!;
  beforeEach(() => {
    s.view.cameraView.value = true;
    s.doc.updateObject(cam().id, { location: [1, 2, 3], rotation_euler: [Math.PI / 2, 0, 0] });
    s.undo.clear();
    startFlight(engine, s);
  });

  it('carries the camera; it stays in one undo step', () => {
    const view = clonePose(engine.pose);
    hold('KeyW', 1);
    const m = engine.overrides!.get(cam().id)!;
    expect(m[13]).toBeGreaterThan(4);
    expect(cam().location, 'nothing is stored on the way').toEqual([1, 2, 3]);
    pass(1);
    const end = engine.overrides!.get(cam().id)!;
    key('Enter', 'keydown', { key: 'Enter' });
    expect(cam().location[1]).toBeCloseTo(end[13], 5);
    expect(cam().rotation_euler[0]).toBeCloseTo(Math.PI / 2, 5);
    expect(engine.overrides).toBeNull();
    expect(s.view.cameraView.peek()).toBe(true);
    expect(engine.pose.target.toArray(), 'the view beside it is where it was').toEqual(view.target.toArray());
    expect(s.undo.undoStack).toHaveLength(1);
    s.undo.undo();
    expect(cam().location).toEqual([1, 2, 3]);
  });

  it('Escape puts it back without a trace', () => {
    hold('KeyW', 1);
    key('Escape', 'keydown', { key: 'Escape' });
    expect(cam().location).toEqual([1, 2, 3]);
    expect(engine.overrides).toBeNull();
    expect(s.undo.undoStack).toHaveLength(0);
  });

  it('R lays the way down as keys from where it is, in one step', () => {
    hold('KeyD', 1);
    pass(1);
    const from = engine.overrides!.get(cam().id)![12];
    key('KeyW');
    key('KeyR');
    expect(layer()).toBeNull();
    expect(currentTake.peek()?.phase).toBe('RUN');
    pass(2);
    key('Enter', 'keydown', { key: 'Enter' });
    expect(currentTake.peek()).toBeNull();
    const id = cam().id;
    const curve = (path: string, index: number) => s.doc.getFCurve(`object:${id}:${path}:${index}`);
    const curves = s.doc.listFCurves().filter((f) => f.target_id === id);
    expect(
      curves.some((f) => f.path === 'location'),
      String(curve('location', 0)),
    ).toBe(true);
    const y = curves.find((f) => f.path === 'location' && f.index === 1)!.keyframes;
    expect(y[y.length - 1].frame).toBeGreaterThan(40);
    expect(y[y.length - 1].value).toBeGreaterThan(5);
    const x = curves.find((f) => f.path === 'location' && f.index === 0);
    expect(x ? x.keyframes[0].value : cam().location[0]).toBeCloseTo(from, 1);
    expect(s.undo.undoStack).toHaveLength(1);
  });
});

describe('the ground', () => {
  it('is what lies under the feet, a step up too, not a table beside them', () => {
    const box = (z: number, top: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.1));
      m.position.set(z, 0, top - 0.05);
      m.updateMatrixWorld(true);
      return m;
    };
    const objects = [box(0, 0.3), box(4, 0.8)];
    const floor = floorOf({ objects: { pickables: () => objects } } as never);
    expect(floor([0, 0, EYES])).toBeCloseTo(0.3, 5);
    expect(floor([4, 0, EYES]), 'a table').toBeCloseTo(0, 5);
    expect(floor([4, 0, EYES + 0.8]), 'stood upon').toBeCloseTo(0.8, 5);
    expect(floor([20, 0, 9])).toBe(0);
    // (walking through a box one does not fall to its underside)
    const deep = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 4), new THREE.MeshBasicMaterial({ side: 2 }));
    objects.push(deep.translateX(10));
    deep.updateMatrixWorld(true);
    expect(floor([10, 0, EYES])).toBe(0);
  });

  it('keeps a carried camera at eye height over it', () => {
    const c: Carrying = { pace: 1, free: false, floor: () => 2 };
    const m = new CameraMover(
      { id: 'c', location: [0, 0, 0], rotation_euler: [1, 0, 0], scale: [1, 1, 1] },
      0.8,
      c,
    );
    for (let i = 0; i < 100; i++) m.step(0.02, RESTING);
    expect(m.values()[2]).toBeCloseTo(2 + EYES, 3);
  });
});

describe('where it begins', () => {
  it('stands in the View menu of the editor only', () => {
    const has = () => VIEW_MENU().some((m) => m.label === 'Fly');
    const { load } = flyModule;
    flyModule.load = null;
    expect(has()).toBe(false);
    flyModule.load = () => Promise.resolve({ startFlight });
    expect(has()).toBe(true);
    flyModule.load = load;
  });
});
