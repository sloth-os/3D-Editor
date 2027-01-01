import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { SceneDoc, filmStrips, filmTimeline, getShots } from '@3d-editor/core';
import { prefs } from '../src/app/prefs';
import { session as sessionSignal, toasts } from '../src/app/store';
import { run } from '../src/editor/editor';
import { ClipInspector } from '../src/film/edit/ClipInspector';
import { EditTimeline } from '../src/film/edit/EditTimeline';
import { Overview } from '../src/film/review/Overview';
import { Rhythm } from '../src/film/review/Rhythm';
import { editStateOf } from '../src/film/edit/state';
import { transportOf } from '../src/playback/transport';
import type { ProjectSession } from '../src/project/session';
import { fitRange, frameToX } from '../src/ui/time/time-view';
import { timeViewOf } from '../src/ui/time/use-time-canvas';
import { filmSession } from './film-session';

/*
 * The edit timeline in a page without a picture (happy-dom draws no canvas): choosing, trimming, moving,
 * cutting and copying through real pointer and key events, one step of the undo history for each.
 */

const W = 1040;
/** The ruler; then subtitles (24), titles (28), shots (64), sounds (38). */
const TOP = 29;
const Y = { subtitles: TOP + 12, titles: TOP + 24 + 16, shots: TOP + 52 + 26, sounds: TOP + 116 + 30 };

let s: ProjectSession;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: W,
    bottom: 400,
    width: W,
    height: 400,
    toJSON: () => ({}),
  } as DOMRect);
  const doc = SceneDoc.create();
  doc.updateScene({ fps: 24, frame_start: 1, frame_end: 144 });
  s = filmSession(doc);
  sessionSignal.value = s;
  for (const [i, name] of ['A', 'B', 'C'].entries())
    run('desk.shot_add', { name, frame_start: 1 + i * 48, frame_end: 48 + i * 48 }, 'ui');
  run(
    'film.strip_add',
    { type: 'TITLE', text: 'The Kite', frame_start: 10, frame_length: 30, fade_in: 0 },
    'ui',
  );
  run(
    'film.strip_add',
    { type: 'SUBTITLE', text: 'Look!', shot: 'B', frame_start: 6, frame_length: 20 },
    'ui',
  );
  run('sound.place', { generator: 'sfx.bell', frame: 100 }, 'ui');
  s.undo.clear();
});
afterEach(() => {
  transportOf(s).dispose();
  cleanup();
  vi.restoreAllMocks();
  sessionSignal.value = null;
});

const edit = () => render(<EditTimeline s={s} />);
const lengths = () =>
  filmTimeline(s.doc)
    .shots.map((x) => `${x.shot.name}${x.length}`)
    .join(' ');
const strips = () => filmStrips(s.doc, filmTimeline(s.doc), { muted: true });
const strip = (type: string) => strips().find((x) => x.strip.type === type)!;
const steps = () => s.undo.undoStack.length;
const undo = () => act(() => void s.undo.undo());
const x = (frame: number) =>
  frameToX(
    timeViewOf(s, 'film').peek() ?? fitRange({ start: 0, end: Math.max(48, filmTimeline(s.doc).length) }, W),
    frame,
  );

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
/** Drags on the canvas from one frame and height to another. */
async function drag(
  el: Element,
  from: [frame: number, y: number],
  to: [frame: number, y: number],
  more: Record<string, unknown> = {},
  end = true,
) {
  const [a, b] = [from, to].map(([f, y]) => ({ x: x(f), y }));
  await act(() => {
    el.dispatchEvent(pointer('pointerdown', a, more));
    el.dispatchEvent(pointer('pointermove', { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, more));
    el.dispatchEvent(pointer('pointermove', b, more));
    if (end) el.dispatchEvent(pointer('pointerup', b, more));
  });
}
const click = (el: Element, [f, y]: [number, number], more: Record<string, unknown> = {}) =>
  act(() => {
    el.dispatchEvent(pointer('pointerdown', { x: x(f), y }, more));
    el.dispatchEvent(pointer('pointerup', { x: x(f), y }, more));
  });
const key = (el: Element, k: string, more: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  });

describe('the edit timeline', () => {
  it('trims a shot by its end: the film gets shorter, one step of the undo', async () => {
    const el = edit().getByTestId('edit-canvas');
    await drag(el, [47.5, Y.shots], [39.5, Y.shots]);
    expect(lengths()).toBe('A40 B48 C48');
    expect(steps()).toBe(1);
    // its subtitle went along with B
    expect(strip('SUBTITLE').start).toBe(46);
    await undo();
    expect(lengths()).toBe('A48 B48 C48');
  });

  it('rolls a cut with Shift: the film keeps its length', async () => {
    run('film.trim', { shot: 'B', start_by: 10 }, 'ui');
    const el = edit().getByTestId('edit-canvas');
    const before = lengths();
    await drag(el, [47.5, Y.shots], [35.5, Y.shots], { shiftKey: true });
    expect(before).toBe('A48 B38 C48');
    expect(lengths()).toBe('A36 B50 C48');
  });

  it('moves a shot to another place in the film', async () => {
    const el = edit().getByTestId('edit-canvas');
    await drag(el, [120, Y.shots], [10, Y.shots]);
    expect(getShots(s.doc).map((x) => x.name)).toEqual(['C', 'A', 'B']);
    expect(steps()).toBe(1);
  });

  it('moves a strip, and stops it at a cut that is near', async () => {
    const el = edit().getByTestId('edit-canvas');
    await drag(el, [25, Y.titles], [62.6, Y.titles]);
    expect(strip('TITLE').start).toBe(48);
    expect(steps()).toBe(1);
  });

  it('trims a strip by its ends and gives a drag up on Escape', async () => {
    const el = edit().getByTestId('edit-canvas');
    await drag(el, [39.6, Y.titles], [33.6, Y.titles]);
    expect(strip('TITLE').length).toBe(24);
    await drag(el, [20, Y.titles], [80, Y.titles], {}, false);
    await act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await act(() => void el.dispatchEvent(pointer('pointerup', { x: x(80), y: Y.titles })));
    expect(strip('TITLE').start).toBe(10);
    expect(steps()).toBe(1);
  });

  it('chooses with a click, adds with Shift, with a box, and with A', async () => {
    const el = edit().getByTestId('edit-canvas');
    const chosen = () => editStateOf(s).chosen.peek();
    await click(el, [20, Y.titles]);
    expect([...chosen().strips]).toEqual([strip('TITLE').strip.id]);
    await click(el, [60, Y.subtitles], { shiftKey: true });
    expect(chosen().strips.size).toBe(2);
    await click(el, [60, Y.shots]);
    expect([...chosen().shots]).toEqual([filmTimeline(s.doc).shots[1].shot.id]);
    await key(el, 'a');
    expect(chosen().strips.size).toBe(3);
    // beside everything: the playhead comes there, nothing is chosen
    await click(el, [70, Y.sounds]);
    expect(chosen().strips.size + chosen().shots.size).toBe(0);
    expect(transportOf(s).frame.peek()).toBe(70);
    await drag(el, [5, Y.titles], [80, Y.subtitles]);
    expect(chosen().strips.size).toBe(2);
  });

  it('cuts, copies, pastes and deletes by keys, one step each', async () => {
    const el = edit().getByTestId('edit-canvas');
    const t = transportOf(s);
    await click(el, [20, Y.titles]);
    await act(() => t.seek(25));
    await key(el, 's');
    expect(
      strips()
        .filter((x) => x.strip.type === 'TITLE')
        .map((x) => [x.start, x.length]),
    ).toEqual([
      [10, 15],
      [25, 15],
    ]);
    await key(el, 'c', { ctrlKey: true });
    await act(() => t.seek(90));
    await key(el, 'v', { ctrlKey: true });
    expect(
      strips()
        .filter((x) => x.strip.type === 'TITLE')
        .map((x) => x.start),
    ).toEqual([10, 25, 90]);
    await key(el, 'x');
    expect(strips().filter((x) => x.strip.type === 'TITLE')).toHaveLength(2);
    expect(steps()).toBe(3);
    await click(el, [20, Y.shots]);
    await key(el, 's');
    expect(steps()).toBe(4);
    expect(filmTimeline(s.doc).shots).toHaveLength(4);
    await undo();
    await undo();
    expect(strips().filter((x) => x.strip.type === 'TITLE')).toHaveLength(3);
  });

  it('deletes a shot with what hangs on it as one step', async () => {
    const el = edit().getByTestId('edit-canvas');
    await click(el, [70, Y.shots]);
    await key(el, 'Delete');
    expect(lengths()).toBe('A48 C48');
    expect(strips().some((x) => x.strip.type === 'SUBTITLE')).toBe(false);
    expect(steps()).toBe(1);
    await undo();
    expect(lengths()).toBe('A48 B48 C48');
    expect(strip('SUBTITLE').start).toBe(54);
  });

  it('leaves the document alone when a finger moves over what is not chosen', async () => {
    const el = edit().getByTestId('edit-canvas');
    await drag(el, [25, Y.titles], [60, Y.titles], { pointerType: 'touch' });
    expect(strip('TITLE').start).toBe(10);
    expect(steps()).toBe(0);
  });

  it('zooms about the playhead', async () => {
    const el = edit().getByTestId('edit-canvas');
    await click(el, [30, 8]);
    const before = x(30);
    await key(el, '+');
    expect(timeViewOf(s, 'film').peek()).not.toBeNull();
    expect(x(30)).toBeCloseTo(before, 3);
  });

  it('invites to add the first shot', async () => {
    transportOf(s).dispose();
    s = filmSession(SceneDoc.create());
    sessionSignal.value = s;
    const r = edit();
    await act(() => r.getByTestId('edit-empty').querySelector('button')!.click());
    expect(getShots(s.doc)).toHaveLength(1);
    expect(r.queryByTestId('edit-empty')).toBeNull();
  });
});

describe('the clip inspector', () => {
  it('shows the settings of the film until something is chosen, then that', async () => {
    const r = render(<ClipInspector s={s} />);
    expect(r.container.textContent).toContain('3 shots');
    await act(() => {
      editStateOf(s).chosen.value = {
        strips: new Set([strip('TITLE').strip.id]),
        shots: new Set(),
        transition: null,
        mark: null,
      };
    });
    expect(r.container.textContent).toContain('Letters');
    await act(() => {
      const shot = filmTimeline(s.doc).shots[1].shot.id;
      editStateOf(s).chosen.value = {
        strips: new Set(),
        shots: new Set([shot]),
        transition: null,
        mark: null,
      };
    });
    expect(r.container.textContent).toContain('Transition');
  });

  it('ends a shot in a circle on somebody, and gives a shot time', async () => {
    run('desk.actor_add', { kind: 'adult', name: 'Pim' }, 'ui');
    const shot = () => filmTimeline(s.doc).shots[1];
    const pim = s.doc.listObjects().find((o) => o.name === 'Pim')!.id;
    s.doc.updateFilm({
      cast: [{ name: 'PIM', actor: null, voice: {} as never, color: '#ffffff', notes: '' }],
    });
    s.undo.clear();
    const r = render(<ClipInspector s={s} />);
    await act(() => {
      editStateOf(s).chosen.value = {
        strips: new Set(),
        shots: new Set([shot().shot.id]),
        transition: null,
        mark: null,
      };
    });
    const choose = (id: string, value: string) =>
      act(() => void fireEvent.change(r.getByTestId(id), { target: { value } }));
    await act(() => r.getByText('How it ends').click());
    await choose('shot-ending', 'IRIS');
    expect(shot().ending).toMatchObject({ type: 'IRIS', length: 36 });
    await choose('shot-ending-center', pim);
    expect(shot().film.transition_out?.center).toBe(pim);
    await choose('shot-ending-center', '');
    expect(shot().film.transition_out).toMatchObject({ type: 'IRIS', center: null });
    expect(shot().film.transition).toBeNull();
    expect(steps()).toBe(3);
    const { length } = shot();
    await act(() => r.getByTestId('shot-time-0.5').click());
    expect(shot().length).toBe(length + 12);
    await choose('shot-ending', 'CUT');
    expect(shot().ending ?? null).toBeNull();
  });
});

describe('a shot that is approved', () => {
  const choose = (...names: string[]) =>
    act(() => {
      const ids = getShots(s.doc).flatMap((x) => (names.includes(x.name) ? [x.id] : []));
      editStateOf(s).chosen.value = { strips: new Set(), shots: new Set(ids), transition: null, mark: null };
    });
  const inspect = async (...names: string[]) => {
    const r = render(<ClipInspector s={s} />);
    await choose(...names);
    return r;
  };
  const approved = (name: string) =>
    s.doc.getShotFilm(getShots(s.doc).find((x) => x.name === name)!.id).approved;
  const pressed = (r: ReturnType<typeof render>) =>
    [...r.getByTestId('shot-approved').children].map((b) => b.getAttribute('aria-pressed')).join(' ');

  it('says by whom, refuses a trim, and may change again when that is taken back', async () => {
    const was = prefs.peek();
    prefs.value = { ...was, userName: 'Ana' };
    const r = await inspect('B');
    expect(pressed(r)).toBe('true false false');
    await act(() => r.getByTestId('shot-approved-NO').click());
    expect(steps()).toBe(0);
    await act(() => r.getByTestId('shot-approved-ALL').click());
    expect(steps()).toBe(1);
    expect(approved('B')).toMatchObject({ what: 'ALL', by: 'Ana', frames: 48 });
    expect(pressed(r)).toBe('false false true');
    expect(r.getByTestId('shot-approval').textContent).toMatch(/^Approved by Ana, .*2\d\d\d.*\.$/);

    // the edge dragged in the edit goes back to where it was, and the reason is told
    const el = edit().getByTestId('edit-canvas');
    await drag(el, [95.5, Y.shots], [87.5, Y.shots]);
    expect(lengths()).toBe('A48 B48 C48');
    expect(steps()).toBe(1);
    expect(toasts.value.at(-1)).toMatchObject({
      level: 'error',
      message: expect.stringMatching(/^Shot B is approved by Ana .*“Approve Shots”/),
    });
    // its neighbour can still be trimmed
    await drag(el, [143.5, Y.shots], [135.5, Y.shots]);
    expect(lengths()).toBe('A48 B48 C40');

    await choose('B');
    await act(() => r.getByTestId('shot-approved-NO').click());
    expect(approved('B')).toBeNull();
    expect(r.queryByTestId('shot-approval')).toBeNull();
    prefs.value = was;
  });

  it('is one of several chosen: the choice is for all of them', async () => {
    run('film.approve', { shots: ['A'], what: 'TIMING' }, 'ui');
    const r = await inspect('A', 'B');
    expect(pressed(r)).toBe('false false false');
    await act(() => r.getByTestId('shot-approved-TIMING').click());
    expect([approved('A')?.what, approved('B')?.what, approved('C')]).toEqual([
      'TIMING',
      'TIMING',
      undefined,
    ]);
    // the cut alone: the look may change, the speed not
    expect(run('film.shot', { shot: 'A', look: { contrast: 0.3 } }, 'ui')).toBe(true);
    expect(run('film.shot', { shot: 'A', speed: 2 }, 'ui')).toBe(false);
  });

  it('has a tick in the overview', () => {
    run('film.approve', { shots: ['A'], by: 'Ana' }, 'ui');
    run('film.approve', { shots: ['B'], what: 'TIMING', note: 'For the music' }, 'ui');
    const r = render(<Overview s={s} />);
    const ticks = r.getAllByTestId('overview-approved');
    expect(ticks.map((t) => t.title)).toEqual([
      expect.stringMatching(/^Approved by Ana, /),
      expect.stringMatching(/^Its cut is approved, .*: “For the music”$/),
    ]);
  });
});

describe('the rhythm of the cut', () => {
  it('has a bar for each shot, goes to it, and does what a hint says', async () => {
    // thirteen shots of one length: an even beat
    for (let i = 3; i < 13; i++) run('desk.shot_add', { name: `S${i}`, frame_start: 1, frame_end: 48 }, 'ui');
    const r = render(<Rhythm s={s} />);
    const bars = r.container.querySelectorAll<HTMLButtonElement>('.rhythm-bars button');
    expect(bars).toHaveLength(13);
    expect(r.getAllByTestId('rhythm-hint').length).toBeGreaterThan(0);
    expect(r.container.textContent).toContain('2.0 s a shot');
    await act(() => bars[2].click());
    expect(transportOf(s).frame.value).toBe(96);
    const found = filmTimeline(s.doc).shots[2].shot.id;
    expect([...editStateOf(s).chosen.value.shots]).toEqual([found]);
  });
});

describe('the overview', () => {
  it('says which pictures are still being drawn: those of shots with a camera', async () => {
    run('object.camera_add', {}, 'ui');
    const camera = s.doc.listObjects().find((o) => o.type === 'CAMERA')!.id;
    run('desk.shot_update', { shot: 'B', camera }, 'ui');
    const r = render(<Overview s={s} />);
    expect(r.getAllByTestId('overview-shot')).toHaveLength(3);
    expect(r.container.querySelectorAll('.overview-picture.waiting')).toHaveLength(
      getShots(s.doc).filter((x) => x.camera).length,
    );
    expect(r.getByTestId('overview-waiting').textContent).toContain('still being drawn');
  });
});
