import { useEffect, useRef, useState } from 'preact/hooks';
import { filmEmptyColor, filmTimecode, type RenderedImage } from '@3d-editor/core';
import type { ProjectSession } from '../project/session';
import { filmRevisionOf, sceneRevisionOf } from '../project/revisions';
import type { ViewportEngine } from '../viewport/engine';
import { Icon } from '../ui/icons';
import { transportOf } from '../playback/transport';
import { FilmComposer, type Composed } from './composer';
import { InsideFrames } from './movies/inside-frames';
import { pageMoviesOf } from './movies/page-files';
import { Dropped, URGENCY } from './frames/pool';
import { picturesOf } from './pictures';
import { previewOf } from './preview';
import { NotesOverlay } from './review/NotesOverlay';
import { showsFilm } from './shown';
import { Viewfinder } from './Viewfinder';
import './film.css';

/*
 * The film in the viewport (docs/film-interface.md): the viewport draws the shot through its camera, and
 * this lies over it: what comes over the shots, black around the picture, and the buttons of the picture.
 */

/** Widest picture made on the page while the film plays, and at rest. */
const PLAYING_WIDTH = 640;
const RESTING_WIDTH = 1600;

export function FilmView({ s, engine }: { s: ProjectSession; engine: ViewportEngine }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const under = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const movies = pageMoviesOf(s);
  const redraw = useRef<() => void>(() => undefined);
  const [inside] = useState(() => new InsideFrames(picturesOf(s).pool, () => redraw.current()));
  const [composer] = useState(() => new FilmComposer(s.doc, { movies, inside }));
  const t = transportOf(s);
  const picture = s.view.filmPicture.value;
  const playing = s.view.filmPlaying.value;
  const pictures = picturesOf(s);
  const exact = pictures.exact.value;
  const preview = previewOf(s);
  const ahead = preview.on.value;
  const shown = picture !== null;

  useEffect(() => {
    if (!shown) {
      engine.filmSide = 'FROM';
      return;
    }
    const from = document.createElement('canvas');
    const update = () => {
      const p = s.view.filmPicture.peek();
      const r = engine.cameraFrameRect();
      const el = canvas.current;
      const box = frame.current;
      if (!p || !r || !el || !box) return;
      const place = `${r.x}px ${r.y}px ${r.w}px ${r.h}px`;
      if (box.dataset.place !== place) {
        box.dataset.place = place;
        Object.assign(box.style, {
          left: `${r.x}px`,
          top: `${r.y}px`,
          width: `${r.w}px`,
          height: `${r.h}px`,
        });
      }
      const isPlaying = s.view.filmPlaying.peek();
      const dense = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(2, Math.round(Math.min(r.w * dense, isPlaying ? PLAYING_WIDTH : RESTING_WIDTH)));
      const height = Math.max(2, Math.round((width * r.h) / r.w));
      const grab = (w: number, h: number): RenderedImage | null => {
        const gl = engine.renderer.domElement;
        const k = gl.width / Math.max(1, engine.width);
        from.width = w;
        from.height = h;
        const c = from.getContext('2d', { willReadFrequently: true });
        if (!c) return null;
        c.drawImage(gl, r.x * k, r.y * k, r.w * k, r.h * k, 0, 0, w, h);
        return { width: w, height: h, data: c.getImageData(0, 0, w, h).data } as RenderedImage;
      };
      // while it plays, a picture drawn ahead stands in for the viewport's
      const kept = isPlaying && !p.edge ? preview.picture(p.frame, t.speed.peek() < 0 ? -1 : 1) : null;
      if (kept !== 'WAIT') showUnder(kept?.image ?? null);
      if (engine.covered !== !!kept) {
        engine.covered = !!kept;
        if (!kept) engine.invalidate();
      }
      if (kept && (kept === 'WAIT' || kept.whole)) {
        if (kept !== 'WAIT') show(null);
        return;
      }
      const d = engine.drawnFilm;
      const composed = composer.compose(p, {
        width,
        height,
        drawn: d && {
          shot: d.shot.shot.id,
          sceneFrame: d.sceneFrame,
          revision: drawnRevision,
        },
        revision: sceneRevisionOf(s).peek(),
        film: filmRevisionOf(s).peek(),
        grab,
        playing: isPlaying,
      });
      if (composed.wants && composed.wants !== engine.filmSide) {
        engine.filmSide = composed.wants;
        engine.invalidate();
      }
      if (!p.mix && engine.filmSide !== 'FROM') engine.filmSide = 'FROM';
      if (el.dataset.whole !== String(composed.whole)) el.dataset.whole = String(composed.whole);
      show(composed.image);
    };
    const show = (image: Composed['image']) => {
      const el = canvas.current;
      if (!el || image === painted) return;
      painted = image;
      const c = el.getContext('2d');
      if (!c) return;
      if (!image) return void c.clearRect(0, 0, el.width, el.height);
      if (el.width !== image.width || el.height !== image.height) {
        el.width = image.width;
        el.height = image.height;
      }
      c.putImageData(
        new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height),
        0,
        0,
      );
    };
    let painted: unknown = undefined;
    /** Lays a picture drawn ahead over the viewport's; null: none. */
    const showUnder = (image: ImageBitmap | null) => {
      const el = under.current;
      if (!el || (!image && el.hidden)) return;
      el.hidden = !image;
      if (!image) return;
      if (el.width !== image.width || el.height !== image.height) {
        el.width = image.width;
        el.height = image.height;
      }
      el.getContext('2d')?.drawImage(image, 0, 0);
    };
    // (the canvas holds the scene as it was when it was drawn)
    let drawnRevision = -1;
    const drawn = () => {
      drawnRevision = sceneRevisionOf(s).peek();
      update();
    };
    redraw.current = update;
    engine.onAfterRender.add(drawn);
    const stop = [
      showsFilm(s.view, (c, w, h) => {
        const r = engine.cameraFrameRect();
        const gl = engine.renderer.domElement;
        if (!r || !gl.width) return false;
        const ahead = under.current;
        if (ahead && !ahead.hidden) c.drawImage(ahead, 0, 0, w, h);
        else {
          const k = gl.width / Math.max(1, engine.width);
          c.drawImage(gl, r.x * k, r.y * k, r.w * k, r.h * k, 0, 0, w, h);
        }
        const over = canvas.current;
        if (over?.width) c.drawImage(over, 0, 0, w, h);
        return true;
      }),
      s.view.filmPicture.subscribe(update),
      filmRevisionOf(s).subscribe(update),
      movies.revision.subscribe(update),
      s.view.filmPlaying.subscribe(update),
    ];
    engine.invalidate();
    return () => {
      redraw.current = () => undefined;
      engine.onAfterRender.delete(drawn);
      for (const f of stop) f();
      engine.filmSide = 'FROM';
      engine.covered = false;
      engine.invalidate();
    };
  }, [engine, s, composer, shown, preview, t, movies]);

  // the frames from the playhead on are drawn first
  useEffect(() => {
    if (ahead && !playing) preview.soon(300);
  }, [ahead, playing, picture?.frame, preview]);

  // the exact picture is of one state of the film
  const revision = s.revision.value;
  const at = picture?.frame ?? -1;
  useEffect(() => {
    pictures.exact.value = null;
  }, [revision, at, playing, pictures]);

  if (!s.view.filmView.value) return s.view.finder.value ? <Viewfinder s={s} engine={engine} /> : null;
  if (!picture) return <NoPicture s={s} />;
  const cut = t.cut.value;
  const empty = picture.view || picture.mix ? null : filmEmptyColor(s.doc, picture.frame);
  const shot = (picture.view ?? picture.mix?.to)?.shot ?? null;
  return (
    <div
      class="film-view"
      data-testid="film-view"
      onPointerDown={(e) => {
        // the picture is a player: a press plays or stops; the middle button turns the view, out of the film
        if (e.button === 1) return;
        e.stopPropagation();
        if (e.button === 0) t.toggle();
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      <div class="film-picture" ref={frame} data-testid="film-picture" data-frame={picture.frame}>
        <canvas ref={under} class="film-ahead" data-testid="film-ahead" hidden />
        <canvas
          ref={canvas}
          data-testid="film-overlay"
          style={
            empty ? { background: `rgb(${empty.slice(0, 3).map((v) => Math.round(v * 255))})` } : undefined
          }
        />
        {exact?.picture && <ExactPicture picture={exact.picture} />}
        {s.view.cameraGuides.value && <i class="film-safe" />}
        {!playing && <NotesOverlay s={s} frame={picture.frame} />}
      </div>
      <div class="film-corner" onPointerDown={(e) => e.stopPropagation()}>
        <span class="film-time" data-testid="film-time">
          {filmTimecode(picture.frame, cut.film.fps)}
          <span>{shot ? shot.shot.name : 'Gap'}</span>
        </span>
        {!playing && (
          <div>
            {shot?.shot.camera && (
              <button
                class="btn"
                data-testid="film-look-round"
                title="Turn the view from here, to find another picture for this moment (the middle mouse button does it too)"
                onClick={() => engine.lookRound()}
              >
                Look round
              </button>
            )}
            <button
              class={`btn ${exact ? 'active' : ''}`}
              data-testid="film-exact"
              title="Draw this frame as the finished film will show it"
              onClick={() => (exact ? (pictures.exact.value = null) : showExact(s, picture.frame))}
            >
              {exact?.state === 'DRAWING' ? 'Drawing…' : exact?.state === 'FAILED' ? 'Failed' : 'Exact frame'}
            </button>
          </div>
        )}
      </div>
      {inside.drawing.value && !exact && (
        <div class="film-hint" data-testid="film-inside">
          Drawing this frame with the film’s renderer…
        </div>
      )}
      {t.player.blocked.value && playing && (
        <div class="film-hint" data-testid="film-click-to-hear">
          <Icon name="play" /> Click to hear the sound
        </div>
      )}
    </div>
  );
}

function NoPicture({ s }: { s: ProjectSession }) {
  const none = !transportOf(s).cut.value.film.length;
  return (
    <div class="film-hint" data-testid="film-none">
      {none ? 'The film has no shots yet' : `Scene frame ${s.state.$frame.value} is not in the film`}
    </div>
  );
}

/** Draws the frame with the renderer of the export, in a worker. */
function showExact(s: ProjectSession, frame: number): void {
  const { pool, exact } = picturesOf(s);
  const r = s.doc.getRender();
  const k = Math.min(1, 1280 / Math.max(r.resolution_x, r.resolution_y));
  const want = { frame, state: 'DRAWING' as const, picture: null };
  exact.value = want;
  pool
    .draw(
      {
        frame,
        width: Math.max(16, Math.round(r.resolution_x * k)),
        height: Math.max(16, Math.round(r.resolution_y * k)),
        quality: 'standard',
      },
      URGENCY.EXACT,
    )
    .then(
      (picture) => {
        if (exact.peek() === want) exact.value = { frame, state: 'SHOWN', picture };
      },
      (e: unknown) => {
        if (exact.peek() === want && !(e instanceof Dropped)) exact.value = { ...want, state: 'FAILED' };
      },
    );
}

function ExactPicture({ picture }: { picture: { width: number; height: number; data?: Uint8ClampedArray } }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !picture.data) return;
    el.width = picture.width;
    el.height = picture.height;
    el.getContext('2d')?.putImageData(
      new ImageData(picture.data as Uint8ClampedArray<ArrayBuffer>, picture.width, picture.height),
      0,
      0,
    );
  }, [picture]);
  return <canvas ref={ref} data-testid="film-exact-picture" />;
}
