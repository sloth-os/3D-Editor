import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { filmTimecode, type FilmShot } from '@3d-editor/core';
import { run } from '../../editor/editor';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { transportOf } from '../../playback/transport';
import { EnumButtons, NumberField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import { openOperator } from '../../ui/operators/state';
import { ColorStrip, Thumb } from '../review/Overview';
import { goTo } from '../review/ReviewPanel';
import { thumbsOf } from '../thumbs';
import { runTogether } from '../edit/actions';
import { PlayBar } from '../edit/TransportBar';
import { DrawBoard } from './DrawBoard';
import { openScene, storyOf } from './state';
import './story.css';

/*
 * The boards: a card for each shot in the order of the film, with a drawing or the shot's own picture,
 * what happens in it and how long it lasts. Cards are dragged to where they belong. A shot that has no
 * camera yet is shown by its board in the film too, so boards with voices are the first cut.
 */

export function BoardsPage({ s }: PanelProps) {
  const t = transportOf(s);
  void filmRevisionOf(s).value;
  void sceneRevisionOf(s).value;
  const { film } = t.cut.value;
  const thumbs = thumbsOf(s, true);
  void thumbs.revision.value;
  const [show, setShow] = useState<'BOARDS' | 'PICTURES'>('BOARDS');
  const [drawing, setDrawing] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  const { scenes } = storyOf(s).told.value.breakdown;
  const drawn = film.shots.find((x) => x.shot.id === drawing);
  const now = t.shotNow()?.shot.id;
  void t.frame.value;

  if (!film.shots.length)
    return (
      <div class="overview-none boards-none" data-testid="boards-none">
        <p>
          {scenes.length
            ? 'The film has no shots yet. The script can say which ones it needs: each gets a card here to draw on.'
            : 'The film has no shots yet. Write the script first: it can say which shots it needs.'}
        </p>
        <button
          type="button"
          class="btn primary"
          disabled={!scenes.length}
          data-testid="boards-plan"
          onClick={() =>
            void runTogether(s, [
              ['film.shots_from_script', { cameras: 'NONE' }],
              ['film.board', {}],
            ])
          }
        >
          Cards from the script
        </button>
      </div>
    );

  const move = (id: string, to: number): void => {
    const from = film.shots.findIndex((x) => x.shot.id === id);
    if (to < 0 || to > film.shots.length || to === from || to === from + 1) return;
    const where =
      to < film.shots.length
        ? { before: film.shots[to].shot.id }
        : { after: film.shots[film.shots.length - 1].shot.id };
    run('film.reorder', { shots: [id], ...where }, 'ui');
  };
  const bare = film.shots.filter((x) => !x.shot.camera && !x.film.board);
  let scene = '';
  return (
    <div class="column boards" data-testid="boards">
      <PlayBar s={s} />
      <div class="boards-bar">
        <span>
          {film.shots.length} shots, {filmTimecode(film.length, film.fps)}
        </span>
        <EnumButtons
          compact
          value={show}
          testId="boards-show"
          options={[
            { value: 'BOARDS', label: 'Drawings' },
            { value: 'PICTURES', label: 'Pictures' },
          ]}
          onChange={setShow}
        />
        <i class="script-gap" />
        {bare.length > 0 && (
          <button
            type="button"
            class="btn"
            title="A drawing of who is in it, how large, and how they and the camera move"
            data-testid="boards-sketch"
            onClick={() => run('film.board', { shot: bare.map((x) => x.shot.id) }, 'ui')}
          >
            Sketch {bare.length === 1 ? 'the empty card' : `${bare.length} empty cards`}
          </button>
        )}
        <button type="button" class="btn" onClick={() => openOperator('film.shots_from_script')}>
          Shots from the script…
        </button>
      </div>
      <ColorStrip s={s} onFrame={(f) => t.seek(f)} />
      <div class="boards-grid">
        {film.shots.map((x, i) => {
          const info = x.film.scene !== scene ? scenes.find((y) => y.number === x.film.scene) : undefined;
          scene = x.film.scene;
          const board = x.film.board ? thumbs.image(x.film.board) : null;
          return (
            <Fragment key={x.shot.id}>
              {info && (
                <button
                  type="button"
                  class="boards-scene"
                  title="Open it in the script"
                  onClick={() => openScene(s, info.number)}
                >
                  {info.number}. {info.heading}
                </button>
              )}
              <Card
                s={s}
                x={x}
                now={x.shot.id === now}
                board={show === 'BOARDS' ? board : null}
                picture={thumbs.get(x)}
                before={drag?.to === i && drag.id !== x.shot.id}
                after={drag?.to === film.shots.length && i === film.shots.length - 1}
                onDraw={() => setDrawing(x.shot.id)}
                onDrag={(to) => setDrag(to === null ? null : { id: x.shot.id, to: to < 0 ? i : to })}
                onOver={(right) => drag && setDrag({ ...drag, to: right ? i + 1 : i })}
                onDrop={() => {
                  if (drag) move(drag.id, drag.to);
                  setDrag(null);
                }}
                onMove={(by) => move(x.shot.id, by > 0 ? i + 2 : i - 1)}
              />
            </Fragment>
          );
        })}
      </div>
      {drawn && <DrawBoard key={drawn.shot.id} s={s} shot={drawn} onClose={() => setDrawing(null)} />}
    </div>
  );
}

function Bitmap({ image }: { image: ImageBitmap }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = Math.min(640, image.width);
    c.height = Math.round((c.width * image.height) / image.width);
    const g = c.getContext('2d');
    if (g) g.imageSmoothingQuality = 'high';
    g?.drawImage(image, 0, 0, c.width, c.height);
  }, [image]);
  return <canvas ref={ref} />;
}

function Card(p: {
  s: PanelProps['s'];
  x: FilmShot;
  now: boolean;
  board: ImageBitmap | null;
  picture: HTMLCanvasElement | null;
  before: boolean;
  after: boolean;
  onDraw: () => void;
  /** −1: it is taken up; null: let go. */
  onDrag: (to: number | null) => void;
  onOver: (right: boolean) => void;
  onDrop: () => void;
  onMove: (by: 1 | -1) => void;
}) {
  const { s, x } = p;
  const r = s.doc.getRender();
  const { fps } = transportOf(s).cut.value.film;
  const text = x.film.plan?.text || x.shot.notes;
  // (what happens in it often says already what is said)
  const lines = (x.film.plan?.lines ?? []).filter((l) => !text.includes(l.text));
  return (
    <article
      class={`board ${p.now ? 'now' : ''} ${p.before ? 'before' : ''} ${p.after ? 'after' : ''}`}
      draggable
      data-testid="board"
      onDragStart={(e) => {
        e.dataTransfer?.setData('text/plain', x.shot.name);
        p.onDrag(-1);
      }}
      onDragEnd={() => p.onDrag(null)}
      onDragOver={(e) => {
        e.preventDefault();
        const b = e.currentTarget.getBoundingClientRect();
        p.onOver(e.clientX > b.left + b.width / 2);
      }}
      onDrop={(e) => {
        e.preventDefault();
        p.onDrop();
      }}
    >
      <button
        type="button"
        class="board-picture"
        style={{ aspectRatio: `${r.resolution_x} / ${r.resolution_y}` }}
        title="Draw on it"
        data-testid="board-open"
        onClick={p.onDraw}
      >
        {p.board ? <Bitmap image={p.board} /> : <Thumb canvas={x.shot.camera ? p.picture : null} />}
        {!p.board && !x.shot.camera && <span>Draw it</span>}
      </button>
      <div class="board-head">
        <button type="button" title="Show it in the film" onClick={() => goTo(s, x.start)}>
          {x.shot.name}
        </button>
        <i class="script-gap" />
        <button
          type="button"
          class="btn flat icon"
          title="Earlier"
          aria-label="Earlier"
          onClick={() => p.onMove(-1)}
        >
          <Icon name="prev" />
        </button>
        <button
          type="button"
          class="btn flat icon"
          title="Later"
          aria-label="Later"
          onClick={() => p.onMove(1)}
        >
          <Icon name="next" />
        </button>
        <NumberField
          value={x.length / fps}
          min={1 / fps}
          max={600}
          step={0.1}
          precision={1}
          unit=" s"
          testId="board-seconds"
          onChange={(v, final) => {
            const by = Math.round(v * fps) - x.length;
            if (final && by) run('film.trim', { shot: x.shot.id, end_by: by }, 'ui');
          }}
        />
      </div>
      {text && <p>{text}</p>}
      {lines.map((l) => (
        <p key={l.line} class="said">
          <b>{l.speaker}</b> {l.text}
        </p>
      ))}
    </article>
  );
}
