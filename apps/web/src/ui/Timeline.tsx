import { useMemo } from 'preact/hooks';
import { channelsIn, channelsOf } from '@3d-editor/core';
import { isDeskRuntime } from '../app/runtime';
import { run } from '../editor/editor';
import { shownFrame } from '../editor/shown-frame';
import { filmRevisionOf, sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { NumberField } from './fields/fields';
import { Icon } from './icons';
import {
  NO_MARKS,
  TIME_COLORS,
  paintGround,
  paintKey,
  paintKeys,
  paintOutside,
  paintPlayhead,
  paintRuler,
  rulerHeight,
  shotOnRuler,
} from './time/paint';
import { sceneMarks } from './time/ruler-marks';
import { ChosenPin, PIN_ROW, PinLanes, useHeldBars } from './time/PinBars';
import type { HeldBar } from './time/fixes';
import type { TimePoint } from './time/time-canvas';
import { nearest, sortedFrames, type FrameRange, type TimeCount } from './time/time-view';
import { TimeCanvasView, TimeSlider, TimeUnitButton, timeUnit } from './time/TimeCanvasView';
import { timeViewOf, useTimeCanvas } from './time/use-time-canvas';

const NO_PINS: readonly HeldBar[] = [];

/** The current frame as a field: the only part of the Timeline that renders while it plays. */
function CurrentFrame({ s }: { s: ProjectSession }) {
  return (
    <NumberField
      value={s.state.$frame.value}
      integer
      step={1}
      testId="current-frame"
      onChange={(v) => (s.state.frame = v)}
    />
  );
}

/** Playback, the current frame, auto keying and the frame range. */
function TimelineHeader(p: {
  s: ProjectSession;
  desk: boolean;
  range: FrameRange;
  pins: readonly HeldBar[];
}) {
  const { s, desk, range } = p;
  const st = s.state;
  const playing = s.view.playing.value;
  return (
    <div class="area-header time-header" style={{ gap: '6px' }}>
      <button
        class="btn flat icon"
        title="Jump to start (Shift ←)"
        onClick={() => run('screen.frame_jump', { end: false }, 'ui')}
      >
        <Icon name="first" />
      </button>
      <button
        class="btn flat icon"
        title="Previous keyframe (↓)"
        onClick={() => run('screen.keyframe_jump', { next: false }, 'ui')}
      >
        <Icon name="prev" />
      </button>
      <button
        class={`btn flat icon ${playing ? 'active' : ''}`}
        title="Play / Pause (Space)"
        data-testid="play"
        onClick={() => run('screen.animation_play', {}, 'ui')}
      >
        <Icon name={playing ? 'pause' : 'play'} />
      </button>
      <button
        class="btn flat icon"
        title="Next keyframe (↑)"
        onClick={() => run('screen.keyframe_jump', { next: true }, 'ui')}
      >
        <Icon name="next" />
      </button>
      <button
        class="btn flat icon"
        title="Jump to end (Shift →)"
        onClick={() => run('screen.frame_jump', { end: true }, 'ui')}
      >
        <Icon name="last" />
      </button>
      <div style={{ width: '70px' }}>
        <CurrentFrame s={s} />
      </div>
      <button
        class={`btn flat icon ${st.$autoKeying.value ? 'active' : ''}`}
        title="Auto Keying: transforms insert keyframes automatically"
        data-testid="autokey"
        onClick={() => (st.autoKeying = !st.autoKeying)}
        style={{ color: st.$autoKeying.value ? '#ff6b6b' : undefined }}
      >
        ●
      </button>
      <button
        class="btn flat"
        title="Insert keyframe on selected (I)"
        onClick={() => run('anim.keyframe_insert', {}, 'ui')}
      >
        <Icon name="key" size={12} /> Key
      </button>
      <ChosenPin s={s} bars={p.pins} />
      <div style={{ marginLeft: 'auto', display: 'flex', gap: '4px', alignItems: 'center' }}>
        <span class="hint">Start</span>
        <div style={{ width: '64px' }}>
          <NumberField
            value={range.start}
            testId="frame-start"
            integer
            step={1}
            onChange={(v, f) =>
              f && run('data.set_property', { kind: 'scene', values: { frame_start: v } }, 'ui')
            }
          />
        </div>
        <span class="hint">End</span>
        <div style={{ width: '64px' }}>
          <NumberField
            value={range.end}
            testId="frame-end"
            integer
            step={1}
            onChange={(v, f) =>
              f && run('data.set_property', { kind: 'scene', values: { frame_end: v } }, 'ui')
            }
          />
        </div>
        {!desk && <TimeUnitButton />}
      </div>
    </div>
  );
}

/**
 * Timeline with playback controls, frame range, scrubbing and the keyframes of the selection, on the
 * time canvas (docs/film-interface.md). In the embedded desk it always shows the whole range, without
 * the shots and markers, which the desk's own panels show.
 */
export function Timeline({ session: s }: { session: ProjectSession }) {
  const desk = isDeskRuntime();
  const revision = sceneRevisionOf(s).value;
  const film = filmRevisionOf(s).value;
  const ids = s.state.$selectedIds.value;
  const scene = s.doc.getScene();
  const range = { start: scene.frame_start, end: scene.frame_end };
  const count: TimeCount = {
    unit: desk ? 'frames' : timeUnit.value,
    fps: scene.fps,
    origin: scene.frame_start,
  };
  const keys = useMemo(() => {
    const curves = desk
      ? ids.flatMap((id) => s.doc.listFCurves(id))
      : channelsIn(channelsOf(s.doc, ids)).flatMap((c) => c.curve ?? []);
    return sortedFrames(curves.flatMap((fc) => fc.keyframes.map((k) => k.frame)));
  }, [s, revision, ids, desk]);
  const marks = useMemo(() => (desk ? NO_MARKS : sceneMarks(s.doc)), [s, film, desk]);
  const bars = useHeldBars(s, ids);
  const pins = desk ? NO_PINS : bars;
  const lanes = pins.length ? (Math.max(...pins.map((b) => b.lane)) + 1) * PIN_ROW + 2 : 0;
  const top = rulerHeight(marks);
  // (pins and corrections at the lower edge take up to 55 % of the canvas, as pins.css has it)
  const rowY = (height: number) => top + Math.max(12, height - top - Math.min(lanes, 0.55 * height)) / 2;
  const scrub = (p: TimePoint) => (s.state.frame = Math.max(-100_000, Math.round(p.frame)));

  const refs = useTimeCanvas(
    {
      view: timeViewOf(s, 'scene'),
      range,
      extent: keys.length ? { start: keys[0], end: keys[keys.length - 1] } : undefined,
      zooms: !desk,
      top,
      paint(g, m) {
        paintGround(g, m, count);
        paintRuler(g, m, count, marks);
        paintOutside(g, m, range);
        paintKeys(g, m, keys, rowY(m.height), TIME_COLORS.key, 5);
      },
      paintOver(g, m) {
        const frame = s.state.$frame.peek();
        paintPlayhead(g, m, frame, count);
        if (nearest(keys, frame, 1e-3) !== null) {
          g.fillStyle = TIME_COLORS.keyAtFrame;
          g.strokeStyle = TIME_COLORS.keyEdge;
          g.lineWidth = 1;
          paintKey(g, m.toX(frame), rowY(m.height), 5);
        }
      },
      press: scrub,
      click(p, m, n) {
        if (n < 2 || desk || p.rowY >= 0) return;
        const shot = shotOnRuler(marks, m, p.x, p.y);
        refs.canvas.current?.fit(shot ? { start: shot.start, end: shot.end + 1 } : undefined);
      },
      drag: () => ({ move: scrub, commit: () => undefined }),
    },
    () => ({ frame: s.state.$frame.value, playing: s.view.playing.value || s.view.filmPlaying.value }),
  );

  const onKeyDown = (e: KeyboardEvent) => {
    if (desk || e.ctrlKey || e.metaKey || e.altKey) return;
    const c = refs.canvas.current;
    if (e.key === '+' || e.key === '=') c?.zoom(1.4);
    else if (e.key === '-') c?.zoom(1 / 1.4);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div class="timeline" onPointerDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
      <TimelineHeader s={s} desk={desk} range={range} pins={pins} />
      <TimeCanvasView refs={refs} class="timeline-ruler" testId="timeline-ruler">
        <TimeSlider
          frame={() => shownFrame(s)}
          range={range}
          count={count}
          onFrame={(f) => (s.state.frame = f)}
        />
        {pins.length > 0 && <PinLanes s={s} bars={pins} view={timeViewOf(s, 'scene')} range={range} />}
      </TimeCanvasView>
    </div>
  );
}
