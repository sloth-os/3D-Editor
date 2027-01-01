import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { filmTimecode, noteState, pictureSwatches, type FilmShot } from '@3d-editor/core';
import { readStorage, writeStorage } from '../../app/safe-storage';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { transportOf } from '../../playback/transport';
import type { PanelProps } from '../../ui/panels';
import { Checkbox } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { chooseShots, editStateOf } from '../edit/state';
import { thumbsOf } from '../thumbs';
import { approvalWords } from './approval';
import { goTo } from './go';
import { Rhythm } from './Rhythm';
import './review.css';

/*
 * The whole film at one look: a picture of every shot, as many beside each other as one likes, in colour or
 * in grey (which shows whether the light alone tells where to look), under a strip of its colours in time.
 */

const KEY = '3d-editor:overview-size';
const RHYTHM_KEY = '3d-editor:overview-rhythm';

/** Shows a canvas another module keeps, as large as its place. */
export function Thumb({ canvas }: { canvas: HTMLCanvasElement | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !canvas) return;
    el.width = canvas.width;
    el.height = canvas.height;
    el.getContext('2d')?.drawImage(canvas, 0, 0);
  }, [canvas]);
  return <canvas ref={ref} class={canvas ? '' : 'empty'} />;
}

const swatches = new WeakMap<HTMLCanvasElement, { color: string; share: number }[]>();

/** The few colours of a picture, dark below and light above. */
export function colorsOf(c: HTMLCanvasElement): { color: string; share: number }[] {
  let out = swatches.get(c);
  if (!out) {
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return [];
    const { data } = g.getImageData(0, 0, c.width, c.height);
    out = pictureSwatches({ width: c.width, height: c.height, data }, 5).map((x) => ({
      color: x.color,
      share: x.share,
    }));
    swatches.set(c, out);
  }
  return out;
}

/** The colours of every shot over the time of the film; a press goes there. */
export function ColorStrip({ s, onFrame }: PanelProps & { onFrame: (frame: number) => void }) {
  const { film } = transportOf(s).cut.value;
  const thumbs = thumbsOf(s, true);
  void thumbs.revision.value;
  const at = transportOf(s).frame.value;
  const length = Math.max(1, film.length);
  return (
    <div
      class="color-strip"
      data-testid="color-strip"
      title="The colours of the film over its time"
      onPointerDown={(e) => {
        const b = e.currentTarget.getBoundingClientRect();
        onFrame(Math.floor(((e.clientX - b.left) / b.width) * film.length));
      }}
    >
      {film.shots.map((x) => {
        const c = thumbs.get(x);
        return (
          <span
            key={x.shot.id}
            style={{ left: `${(x.start / length) * 100}%`, width: `${(x.length / length) * 100}%` }}
          >
            {c && colorsOf(c).map((w, i) => <i key={i} style={{ background: w.color, flexGrow: w.share }} />)}
          </span>
        );
      })}
      <b style={{ left: `${(at / length) * 100}%` }} />
    </div>
  );
}

export function Overview({ s }: PanelProps) {
  const t = transportOf(s);
  const { film } = t.cut.value;
  void filmRevisionOf(s).value;
  void sceneRevisionOf(s).value;
  const thumbs = thumbsOf(s, true);
  void thumbs.revision.value;
  const [size, setSize] = useState(() => Number(readStorage(KEY)) || 210);
  const [grey, setGrey] = useState(false);
  const [rhythm, setRhythm] = useState(() => readStorage(RHYTHM_KEY) === '1');
  const now = t.shotNow()?.shot.id;
  void t.frame.value;
  const scenes = useMemo(() => new Set(film.shots.map((x) => x.film.scene)).size, [film]);
  const waiting = film.shots.filter((x) => x.shot.camera && !thumbs.get(x)).length;
  if (!film.shots.length)
    return (
      <div class="overview-none">
        <p>The film has no shots yet.</p>
      </div>
    );
  return (
    <div class="overview" data-testid="overview">
      <div class="overview-bar">
        <span>
          {film.shots.length} shots{scenes > 1 && `, ${scenes} scenes`}, {filmTimecode(film.length, film.fps)}
          {waiting > 0 && <em data-testid="overview-waiting"> · {waiting} still being drawn</em>}
        </span>
        <Checkbox
          value={rhythm}
          label="Rhythm"
          testId="overview-rhythm"
          onChange={(v) => {
            setRhythm(v);
            writeStorage(RHYTHM_KEY, v ? '1' : '');
          }}
        />
        <Checkbox value={grey} label="Grey" testId="overview-grey" onChange={setGrey} />
        <label>
          Size
          <input
            type="range"
            min={110}
            max={420}
            value={size}
            onInput={(e) => {
              setSize(Number(e.currentTarget.value));
              writeStorage(KEY, e.currentTarget.value);
            }}
          />
        </label>
      </div>
      <ColorStrip s={s} onFrame={(f) => goTo(s, f)} />
      {rhythm && <Rhythm s={s} />}
      <div
        class={`overview-grid ${grey ? 'grey' : ''}`}
        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${size}px, 100%), 1fr))` }}
      >
        {film.shots.map((x) => (
          <Shot key={x.shot.id} s={s} x={x} now={x.shot.id === now} canvas={thumbs.get(x)} />
        ))}
      </div>
    </div>
  );
}

function Shot({
  s,
  x,
  now,
  canvas,
}: PanelProps & { x: FilmShot; now: boolean; canvas: HTMLCanvasElement | null }) {
  const r = s.doc.getRender();
  const { fps } = transportOf(s).cut.value.film;
  const open = x.film.notes.filter((n) => !n.resolved).length;
  const done = x.film.notes.filter((n) => noteState(n) === 'DONE').length;
  return (
    <button
      type="button"
      class={`overview-shot ${now ? 'active' : ''}`}
      data-testid="overview-shot"
      title={x.film.plan?.text || x.shot.notes || undefined}
      onClick={() => {
        editStateOf(s).chosen.value = chooseShots([x.shot.id]);
        goTo(s, x.start);
      }}
    >
      <span
        class={`overview-picture ${x.shot.camera && !canvas ? 'waiting' : ''}`}
        style={{ aspectRatio: `${r.resolution_x} / ${r.resolution_y}` }}
      >
        <Thumb canvas={canvas} />
      </span>
      <span class="overview-words">
        <b>{x.shot.name}</b>
        {x.film.approved && (
          <em
            class={x.film.approved.what === 'TIMING' ? 'part' : ''}
            title={approvalWords(x.film.approved)}
            data-testid="overview-approved"
          >
            <Icon name="check" size={13} />
          </em>
        )}
        {open > 0 && (
          <i
            class={done === open ? 'done' : ''}
            title={(open === 1 ? 'One open note' : `${open} open notes`) + (done ? `, ${done} done` : '')}
          >
            {open}
          </i>
        )}
        <span>{(x.length / fps).toFixed(1)} s</span>
      </span>
    </button>
  );
}
