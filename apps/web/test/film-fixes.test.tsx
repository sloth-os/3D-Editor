import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { fixesOf, poseAt, type BoneChannels, type PoseFix, type Vec3 } from '@3d-editor/core';
import { session as sessionSignal, toasts } from '../src/app/store';
import { runResult } from '../src/editor/editor';
import type { ProjectSession } from '../src/project/session';
import { PosePanel } from '../src/stage/PosePanel';
import { clearPose, keyPose, setPose, unkeyPose } from '../src/stage/pose-actions';
import { poseStateOf } from '../src/stage/pose-state';
import { PinBarItem } from '../src/ui/time/PinBars';
import { chosenFix, fixBars, heldBars } from '../src/ui/time/fixes';
import { filmSession } from './film-session';

/* Corrections on top of motion by hand (docs/film-interface.md, "Corrections"). */

let s: ProjectSession;
let ann: string;
const op = <T,>(id: string, params: Record<string, unknown>): T => {
  const r = runResult(id, params, 'test');
  if (!r?.ok) throw new Error(`${id}: ${JSON.stringify(r)}`);
  return r.result as T;
};
const fixes = (arm = ann): readonly PoseFix[] => fixesOf(s.doc.getObject(arm));
const names = () => fixes().map((f) => f.name);
const at = (frame: number) => act(() => void (s.state.frame = frame));
const choose = (...bones: string[]) => act(() => void (poseStateOf(s).bones.value = bones));
const turned = (bone: string, by: number, frame = s.state.frame): Record<string, Partial<BoneChannels>> => {
  const [x, y, z] = poseAt(s.doc, ann, frame)[bone].rotation_euler;
  return { [bone]: { rotation_euler: [x + by, y, z] as Vec3 } };
};
/** How a bone bends, as it is seen. */
const bends = (bone: string, frame: number) => poseAt(s.doc, ann, frame)[bone].rotation_euler[0];
/** What somebody does to a chosen bone: bends it by so much. */
const bend = (bone: string, by: number) => {
  choose(bone);
  let ok = false;
  act(() => void (ok = setPose(s, ann, turned(bone, by))));
  return ok;
};
const get = (id: string) => screen.getByTestId(id);
const pressed = (id: string) => get(id).getAttribute('aria-pressed') === 'true';
const click = (id: string) => act(() => get(id).click());
const type = (id: string, text: string) => {
  const box = get(id);
  if (!box.matches('input')) {
    act(() => void fireEvent.pointerDown(box, { button: 0, clientX: 5, pointerId: 1 }));
    act(() => void fireEvent.pointerUp(box, { button: 0, clientX: 5, pointerId: 1 }));
  }
  const field = (box.matches('input') ? box : get(id).querySelector('input')) as HTMLInputElement;
  act(() => void fireEvent.input(field, { target: { value: text } }));
  act(() => void fireEvent.keyDown(field, { key: 'Enter' }));
  act(() => void fireEvent.blur(field));
};
const open = () => render(<PosePanel s={s} />);

beforeEach(() => {
  s = filmSession();
  sessionSignal.value = s;
  toasts.value = [];
  op('desk.actor_add', { kind: 'woman', name: 'Ann' });
  ann = s.doc.resolveObject('Ann')!.id;
  // a clip moves the left arm and the head, the back is keyed by hand
  op('action.add', {
    name: 'Gesture',
    rig: 'humanoid',
    from: 1,
    to: 97,
    channels: ['upper_arm.L', 'forearm.L', 'hand.L', 'head'].map((bone) => ({
      bone,
      path: 'rotation_euler',
      keys: [1, 49, 97].map((frame, i) => ({ frame, value: [-0.2 - 0.1 * i, 0, 0] })),
    })),
  });
  op('nla.strip_add', { object: 'Ann', action: 'Gesture', frame: 1 });
  op('pose.transforms_set', {
    object: 'Ann',
    bones: { spine: { rotation_euler: [0.1, 0, 0] } },
    keyframe: true,
    frame: 1,
  });
  op('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48, solve: false });
  op('desk.shot_add', { name: 'B', frame_start: 49, frame_end: 96, solve: false });
  s.state.selectedIds = [ann];
  s.state.activeId = ann;
  s.state.mode = 'POSE';
  s.state.frame = 24;
});
afterEach(() => {
  cleanup();
  sessionSignal.value = null;
});

describe('what is done to a pose lies on top', () => {
  it('by itself where a clip moves the chosen bones, and as somebody says', () => {
    open();
    choose('hand.L');
    expect(pressed('pose-on-top')).toBe(true);
    choose('spine');
    expect(pressed('pose-on-top')).toBe(false);
    expect(get('pose-key').textContent).toContain('Key pose');
    click('pose-on-top');
    expect(pressed('pose-on-top')).toBe(true);
    expect(get('pose-key').textContent).toContain('Set here');
    // for this figure only
    act(() => void op('desk.actor_add', { kind: 'man', name: 'Ben', location: [2, 0, 0] }));
    const ben = s.doc.resolveObject('Ben')!.id;
    act(() => {
      s.state.selectedIds = [ben];
      s.state.activeId = ben;
    });
    expect(pressed('pose-on-top')).toBe(false);
  });

  it('keys where no clip is, and leaves the clip where one is', () => {
    act(() => void (s.state.autoKeying = true));
    const curves = s.doc.listFCurves(ann).length;
    expect(bend('spine', 0.2)).toBe(true);
    expect(fixes()).toEqual([]);
    const keyed = s.doc.listFCurves(ann).length;
    const before = [10, 24, 40].map((f) => bends('head', f));
    expect(bend('head', -0.25)).toBe(true);
    expect(s.doc.listFCurves(ann).length).toBe(keyed);
    expect(keyed).toBeGreaterThanOrEqual(curves);
    expect(names()).toEqual(['Head']);
    expect(fixes()[0]).toMatchObject({ from: 1, until: 48, ease_in: 0, ease_out: 0 });
    [10, 24, 40].forEach((f, i) => expect(bends('head', f)).toBeCloseTo(before[i] - 0.25, 4));
    expect(bends('head', 60)).toBeCloseTo(-0.3229, 2);
  });

  it('into the same correction as long as it holds, at all its frames until it is set at a second one', () => {
    const clip = [10, 24, 40].map((f) => bends('head', f));
    const by = () => [10, 24, 40].map((f, i) => Number((bends('head', f) - clip[i]).toFixed(3)));
    bend('head', -0.2);
    at(40);
    bend('head', -0.1);
    expect(names()).toEqual(['Head']);
    expect(by()).toEqual([-0.3, -0.3, -0.3]);
    // I sets it here: from now on it changes here alone
    act(() => void keyPose(s));
    expect(fixes()[0].keys.map((k) => k.frame)).toEqual([24, 40]);
    bend('head', 0.3);
    expect(by()).toEqual([-0.3, -0.3, 0]);
    expect(unkeyPose(s)).toBe(true);
    expect(by()).toEqual([-0.3, -0.3, -0.3]);
    // in the next shot there is another one, with the same bone
    at(60);
    bend('head', 0.1);
    expect(names()).toEqual(['Head', 'Head.001']);
    expect(fixes()[1]).toMatchObject({ from: 49, until: 96 });
  });

  it('is taken back for some bones, or only how it turns them', () => {
    const was = poseAt(s.doc, ann, 24);
    choose('upper_arm.L', 'head');
    act(
      () =>
        void setPose(s, ann, {
          head: { scale: [1.1, 1.1, 1.1], rotation_euler: [-0.6, 0.1, 0] },
          'upper_arm.L': { rotation_euler: [-0.9, 0, 0.2] },
        }),
    );
    expect(names()).toEqual(['Left upper arm and head']);
    choose('head');
    expect(clearPose(s, 'rotation_euler')).toBe(true);
    const now = poseAt(s.doc, ann, 24);
    now.head.rotation_euler.forEach((v, i) => expect(v).toBeCloseTo(was.head.rotation_euler[i], 5));
    expect(now.head.scale[2]).toBeCloseTo(1.1, 5);
    expect(now['upper_arm.L'].rotation_euler[0]).toBeCloseTo(-0.9, 5);
    expect(clearPose(s, 'all')).toBe(true);
    expect(poseAt(s.doc, ann, 24).head.scale[2]).toBeCloseTo(1, 6);
    choose('upper_arm.L');
    expect(clearPose(s, 'all')).toBe(true);
    expect(fixes()).toEqual([]);
    toasts.value = [];
    expect(clearPose(s, 'all')).toBe(false);
    expect(toasts.value.at(-1)?.message).toContain('No correction lies on these bones');
    expect(keyPose(s)).toBe(false);
    expect(toasts.value.at(-1)?.message).toContain('Change the pose');
  });
});

describe('the corrections of a figure in the panel', () => {
  it('say where the next change goes', () => {
    open();
    choose('head');
    expect(get('fix-into').textContent ?? '').toContain('A new one');
    expect(get('fix-holds-SHOT')).toBeTruthy();
    click('fix-holds-MOMENT');
    bend('head', -0.2);
    expect(fixes()[0]).toMatchObject({ from: 12, until: 36, ease_in: 5, ease_out: 5 });
    expect(screen.queryByTestId('fix-holds-SHOT')).toBeNull();
    expect((get('fix-into') as HTMLSelectElement).value).toBe('Head');
    act(() => void fireEvent.change(get('fix-into'), { target: { value: '' } }));
    bend('head', -0.1);
    expect(names()).toEqual(['Head', 'Head.001']);
  });

  it('are found, weakened, left out, renamed, moved in time and thrown away', () => {
    const clip = bends('head', 24);
    bend('head', -0.4);
    open();
    const [{ id }] = fixes();
    at(60);
    click(`fix-pick-${id}`);
    expect(s.state.frame).toBe(24);
    expect(chosenFix(s).value).toEqual({ arm: ann, name: 'Head' });
    const full = bends('head', 24);
    type('fix-amount', '0.5');
    expect(fixes()[0].amount).toBe(0.5);
    expect(poseStateOf(s).trying.value).toBeNull();
    expect(bends('head', 24)).toBeCloseTo(full + 0.2, 3);
    click(`fix-mute-${id}`);
    expect(pressed(`fix-mute-${id}`)).toBe(false);
    expect(bends('head', 24)).toBeCloseTo(clip, 6);
    click(`fix-mute-${id}`);
    type('fix-name', 'Chin down');
    expect(names()).toEqual(['Chin down']);
    expect(chosenFix(s).value?.name).toBe('Chin down');
    type(`fix-from-${id}`, '20');
    type(`fix-to-${id}`, '30');
    type('fix-ease-in', '4');
    expect(fixes()[0]).toMatchObject({ from: 20, until: 30, ease_in: 4, ease_out: 0 });
    at(28);
    click('fix-set-here');
    expect(fixes()[0].keys.map((k) => k.frame)).toEqual([24, 28]);
    click('fix-unset');
    expect(fixes()[0].keys.map((k) => k.frame)).toEqual([24]);
    click(`fix-drop-${id}`);
    expect(fixes()).toEqual([]);
    expect(screen.queryByTestId('fixes')).toBeNull();
    act(() => void s.undo.undo());
    expect(names()).toEqual(['Chin down']);
  });

  it('leave single bones out, and say when the motion under them is another one', () => {
    choose('upper_arm.L', 'head');
    act(
      () =>
        void setPose(s, ann, {
          head: { rotation_euler: [-0.6, 0, 0] },
          'upper_arm.L': { rotation_euler: [-0.9, 0, 0.2] },
        }),
    );
    open();
    choose('head');
    expect(screen.queryByTestId('fix-astray')).toBeNull();
    click('fix-clear-bones');
    expect(Object.keys(fixes()[0].keys[0].bones)).toEqual(['upper_arm.L']);
    act(() => {
      op('action.add', {
        name: 'Other',
        rig: 'humanoid',
        from: 1,
        to: 97,
        channels: [
          { bone: 'upper_arm.L', path: 'rotation_euler', keys: [{ frame: 1, value: [-1.6, 0, 0] }] },
        ],
      });
      op('nla.strip_add', { object: 'Ann', action: 'Other', frame: 1 });
    });
    expect(get('fix-astray').textContent).toMatch(
      /at frame 24 left upper arm is turned \d\d° from how it was/,
    );
  });
});

describe('the bars of corrections over the time', () => {
  it('lie under those of the pins, and are moved, trimmed and deleted like them', () => {
    op('anim.pin', { actor: 'Ann', parts: ['foot.L', 'hand.R'], from: 5, until: 30 });
    bend('head', -0.4);
    expect(heldBars(s.doc, [ann]).map((b) => [b.kind, b.words, b.lane])).toEqual([
      ['PIN', 'Left foot', 0],
      ['PIN', 'Right hand', 1],
      ['FIX', 'Head', 2],
    ]);
    const bar = () => fixBars(s.doc, [ann])[0];
    const view = { ppf: 4, offset: 0 };
    const shown = render(<PinBarItem s={s} bar={bar()} view={view as never} />);
    const el = () => get(`fix-bar-${bar().id}`);
    const drag = (target: Element, by: number) => {
      const p = (clientX: number) => ({ button: 0, clientX, clientY: 5, pointerId: 1 });
      act(() => void fireEvent.pointerDown(target, p(50)));
      act(() => void fireEvent.pointerMove(target, p(50 + by)));
      act(() => void fireEvent.pointerUp(target, p(50 + by)));
      shown.rerender(<PinBarItem s={s} bar={bar()} view={view as never} />);
    };
    drag(el(), 40);
    // the frame it was set at goes along
    expect(fixes()[0]).toMatchObject({ from: 11, until: 58, keys: [{ frame: 34 }] });
    drag(el().querySelector('[data-end=until]')!, -80);
    expect(fixes()[0]).toMatchObject({ from: 11, until: 38, keys: [{ frame: 34 }] });
    act(() => void fireEvent.keyDown(el(), { key: 'Delete' }));
    expect(fixes()).toEqual([]);
  });
});
