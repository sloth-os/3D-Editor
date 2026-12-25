import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useMemo } from 'preact/hooks';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/preact';
import { SceneDoc } from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { run } from '../src/editor/editor';
import { shownFrame } from '../src/editor/shown-frame';
import { filmRevisionOf, sceneRevisionOf } from '../src/project/revisions';
import { OperatorPanel, type OperatorGroup } from '../src/ui/operators/OperatorPanel';
import type { PanelProps } from '../src/ui/panels';
import { useTextDraft } from '../src/ui/text-draft';
import {
  NO_MARKS,
  TIME_COLORS,
  paintGround,
  paintKeys,
  paintPlayhead,
  paintRuler,
  rulerHeight,
} from '../src/ui/time/paint';
import { nearest, snapFrame } from '../src/ui/time/time-view';
import { TimeCanvasView, TimeSlider, timeUnit } from '../src/ui/time/TimeCanvasView';
import { timeViewOf, useTimeCanvas } from '../src/ui/time/use-time-canvas';
import { filmSession } from './film-session';

/*
 * The examples of docs/film-interface.md ("For those who build panels"), as they stand there: a panel
 * with the script, and a time editor with the scene's markers. They keep the page true.
 */

function ScriptPanel({ s }: PanelProps) {
  void filmRevisionOf(s).value; // renders when the film changes, not with every object moved
  const field = useTextDraft(s.doc.getScript(), (text) => run('film.script_set', { text }, 'ui'));
  return <textarea class="script" aria-label="Script" {...field.props} />;
}

const RAIN: OperatorGroup[] = [
  {
    title: 'Weather',
    rows: [
      {
        id: 'fx.add', // the operator; a row is left out while the editor does not have it
        title: 'Let it rain',
        preset: { preset: 'rain' }, // always given, not shown
        only: ['intensity', 'area'], // in this order; without it: all
        labels: { intensity: 'How hard', area: 'Over' },
        units: { area: 'm' },
        start: () => ({ intensity: 1.5 }), // what the form begins with
        verb: 'Rain',
      },
    ],
  },
];

function WeatherPanel({ s }: PanelProps) {
  return <OperatorPanel s={s} id="weather" groups={RAIN} />;
}

function MarkerEditor({ s }: PanelProps) {
  const changed = filmRevisionOf(s).value;
  void sceneRevisionOf(s).value; // the frame range
  const scene = s.doc.getScene();
  const range = { start: scene.frame_start, end: scene.frame_end };
  const count = { unit: timeUnit.value, fps: scene.fps, origin: scene.frame_start };
  const markers = useMemo(() => s.doc.listMarkers().filter((k) => k.space === 'SCENE'), [s, changed]);
  const top = rulerHeight(NO_MARKS);
  const scrub = (p: { frame: number }) => (s.state.frame = Math.round(p.frame));
  // what is dragged is drawn from here, and stored on release
  const live = useMemo(() => ({ id: '', frame: 0 }), []);
  const frameOf = (k: { id: string; frame: number }) => (k.id === live.id ? live.frame : k.frame);

  const refs = useTimeCanvas(
    {
      view: timeViewOf(s, 'scene'), // or 'film': editors of one time share their place in it
      range,
      zooms: true,
      top,
      paint(g, m) {
        paintGround(g, m, count);
        paintRuler(g, m, count, NO_MARKS);
        const frames = markers.map(frameOf).sort((a, b) => a - b);
        paintKeys(g, m, frames, m.top + 20, TIME_COLORS.key);
      },
      paintOver: (g, m) => paintPlayhead(g, m, s.state.$frame.peek(), count),
      press: (p) => p.rowY < 0 && scrub(p),
      drag(from, m) {
        if (from.rowY < 0) return { move: scrub, commit: () => undefined };
        const near = nearest(
          markers.map((k) => k.frame).sort((a, b) => a - b),
          from.frame,
          7 / m.view.ppf,
        );
        const marker = markers.find((k) => k.frame === near);
        if (!marker) return null; // a finger then moves the view
        const end = () => {
          live.id = '';
          refs.canvas.current?.invalidate();
        };
        return {
          move(p, now) {
            live.id = marker.id;
            live.frame = snapFrame(p.frame, [s.state.frame], now.view.ppf).frame;
            refs.canvas.current?.invalidate();
          },
          commit() {
            run('film.marker_set', { marker: marker.id, frame: live.frame }, 'ui');
            end();
          },
          cancel: end,
        };
      },
    },
    () => ({ frame: s.state.$frame.value, playing: s.view.playing.value }),
  );
  return (
    <TimeCanvasView refs={refs} testId="marker-editor" label="Markers over time">
      <TimeSlider
        frame={() => shownFrame(s)}
        range={range}
        count={count}
        height={top}
        onFrame={(f) => (s.state.frame = f)}
      />
    </TimeCanvasView>
  );
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1100, 200));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionSignal.value = null;
});

it('the example panel stores the words typed, and shows those of others', async () => {
  const s = filmSession();
  sessionSignal.value = s;
  const area = render(<ScriptPanel s={s} />).getByLabelText('Script') as HTMLTextAreaElement;
  fireEvent.input(area, { target: { value: 'INT. ATTIC - NIGHT\n\nMara lights a lamp.' } });
  expect(s.doc.getScript()).toBe('');
  fireEvent.blur(area);
  expect(s.doc.getScript()).toContain('Mara lights a lamp.');
  await act(() => void run('film.script_set', { text: 'The rain stops.', append: true }, 'ui'));
  expect(area.value).toContain('Mara lights a lamp.');
  expect(area.value).toContain('The rain stops.');
});

it('the example editor drags a marker: one operator on release, none after Escape', async () => {
  const doc = SceneDoc.create();
  doc.updateScene({ frame_start: 0, frame_end: 100 });
  const id = doc.addMarker({ name: 'Beat', frame: 40, space: 'SCENE' });
  const s = filmSession(doc);
  sessionSignal.value = s;
  const el = render(<MarkerEditor s={s} />).getByTestId('marker-editor');
  // ten pixels a frame, five frames more at both ends
  const send = (type: string, frame: number) =>
    el.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: (frame + 5) * 10,
        clientY: 40,
        buttons: type === 'pointerup' ? 0 : 1,
      }),
    );
  const frame = () => doc.listMarkers().find((k) => k.id === id)!.frame;
  await act(() => {
    send('pointerdown', 40);
    send('pointermove', 50);
    send('pointermove', 63);
  });
  expect(frame()).toBe(40);
  await act(() => void send('pointerup', 63));
  expect(frame()).toBe(63);
  await act(() => {
    send('pointerdown', 63);
    send('pointermove', 80);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    send('pointerup', 80);
  });
  expect(frame()).toBe(63);
});

it('a panel made of a table of operators runs them with what the table gives', async () => {
  const s = filmSession(SceneDoc.create({ empty: true }));
  sessionSignal.value = s;
  const { getByTestId, getByText } = render(<WeatherPanel s={s} />);
  fireEvent.click(getByTestId('weather-fx.add-open'));
  getByText('How hard');
  await act(() => void fireEvent.click(getByText('Rain')));
  await waitFor(() => expect(s.doc.listObjects().length).toBeGreaterThan(0));
  expect(s.undo.undoStack).toHaveLength(1);
});
