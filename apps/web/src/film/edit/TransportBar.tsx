import type { ComponentChildren } from 'preact';
import { filmTimecode } from '@3d-editor/core';
import { transportOf } from '../../playback/transport';
import type { ProjectSession } from '../../project/session';
import { Icon, type IconName } from '../../ui/icons';
import { previewOf } from '../preview';
import { remove, split } from './actions';
import { editStateOf } from './state';

/* The bar over the edit timeline: playing, where the film stands, adding and cutting, the view, the volume. */

function Tool(p: {
  icon?: IconName;
  label?: string;
  title: string;
  testId: string;
  on?: boolean;
  disabled?: boolean;
  onClick: (e: MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      class={`btn flat ${p.label ? '' : 'icon'} ${p.on ? 'active' : ''}`}
      title={p.title}
      aria-label={p.title}
      aria-pressed={p.on}
      disabled={p.disabled}
      data-testid={p.testId}
      onClick={p.onClick}
    >
      {p.icon && <Icon name={p.icon} />}
      {p.label}
    </button>
  );
}

/** The time: a component of its own, so that playing renders these letters and nothing else. */
function Clock({ s }: { s: ProjectSession }) {
  const t = transportOf(s);
  const { film } = t.cut.value;
  const speed = t.speed.value;
  return (
    <span class="edit-clock" data-testid="edit-clock" data-frame={t.frame.value}>
      <b>{filmTimecode(t.frame.value, film.fps)}</b>
      <span>/ {filmTimecode(film.length, film.fps)}</span>
      {t.playing.value && speed !== 1 && <i>{speed}×</i>}
    </span>
  );
}

export function TransportBar(p: {
  s: ProjectSession;
  onFit: () => void;
  onZoom: (k: number) => void;
  onAdd: (x: number, y: number) => void;
  onRange: (side: 'in' | 'out') => void;
  unit: ComponentChildren;
}) {
  const { s } = p;
  const t = transportOf(s);
  const state = editStateOf(s);
  const playing = t.playing.value;
  const none = !t.cut.value.film.length;
  const c = state.chosen.value;
  const range = t.range.value;
  const preview = previewOf(s);
  const quiet = t.muted.value || t.volume.value === 0;
  return (
    <div class="area-header time-header edit-bar">
      <Tool icon="first" title="To the beginning (Home)" testId="film-first" onClick={() => t.seek(0)} />
      <button
        type="button"
        class="btn icon edit-play"
        title={playing ? 'Stop (Space)' : 'Play the film (Space)'}
        aria-label={playing ? 'Stop' : 'Play the film'}
        disabled={none}
        data-testid="film-play"
        data-playing={playing}
        onClick={() => t.toggle()}
      >
        <Icon name={playing ? 'pause' : 'play'} />
      </button>
      <Tool icon="last" title="To the end (End)" testId="film-last" onClick={() => t.seek(Infinity)} />
      <Clock s={s} />
      <Tool
        icon="loop"
        title="Play round and round"
        testId="film-loop"
        on={t.loop.value}
        onClick={() => {
          t.loop.value = !t.loop.peek();
          if (t.playing.peek()) t.play({ from: t.frame.peek() });
        }}
      />
      <Tool
        label="In"
        title="Play from the playhead on (I)"
        testId="film-in"
        disabled={none}
        onClick={() => p.onRange('in')}
      />
      <Tool
        label="Out"
        title="Play up to the playhead (O)"
        testId="film-out"
        disabled={none}
        onClick={() => p.onRange('out')}
      />
      <Tool
        label="Preview"
        title="Draw the pictures ahead, so that slow shots play smoothly (green on the ruler: ready)"
        testId="film-preview"
        on={preview.on.value}
        disabled={none}
        onClick={() => (preview.on.value = !preview.on.peek())}
      />
      {range && (
        <Tool
          icon="close"
          title="Play the whole film again"
          testId="film-range-clear"
          onClick={() => (t.range.value = null)}
        />
      )}
      <span class="edit-sep" />
      <button
        type="button"
        class="btn"
        title="Add a shot, a title, a sound …"
        data-testid="edit-add"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          p.onAdd(r.left, r.bottom + 2);
        }}
      >
        <Icon name="plus" /> Add
      </button>
      <Tool
        icon="cut"
        title="Cut at the playhead: the chosen strips, or the shot (S)"
        testId="edit-split"
        disabled={none}
        onClick={() => split(s)}
      />
      <Tool
        icon="trash"
        title="Delete what is chosen (X)"
        testId="edit-delete"
        disabled={!c.strips.size && !c.shots.size && !c.transition}
        onClick={() => remove(s)}
      />
      <Tool
        icon="magnet"
        title="Snap to cuts, ends, markers and the playhead (Ctrl while dragging: not)"
        testId="edit-snap"
        on={state.snapping.value}
        onClick={() => (state.snapping.value = !state.snapping.peek())}
      />
      <span class="edit-sep wide" />
      <Tool
        icon={quiet ? 'soundOff' : 'sound'}
        title={quiet ? 'Sound on' : 'Sound off'}
        testId="film-mute"
        on={quiet}
        onClick={() => {
          if (t.volume.peek() === 0) t.volume.value = 1;
          t.muted.value = !quiet;
        }}
      />
      <input
        type="range"
        class="edit-volume"
        min={0}
        max={1}
        step={0.02}
        value={t.volume.value}
        aria-label="Volume"
        title="How loud the film plays here; the film itself does not change"
        data-testid="film-volume"
        onInput={(e) => {
          t.volume.value = Number((e.target as HTMLInputElement).value);
          t.muted.value = false;
        }}
      />
      <Tool
        icon="minus"
        title="See more of the film (−)"
        testId="edit-zoom-out"
        onClick={() => p.onZoom(1 / 1.4)}
      />
      <Tool icon="plus" title="Closer (+)" testId="edit-zoom-in" onClick={() => p.onZoom(1.4)} />
      <Tool icon="fit" title="Show the whole film (F)" testId="edit-fit" onClick={p.onFit} />
      {p.unit}
    </div>
  );
}
