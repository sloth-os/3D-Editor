import { moviePictureUrl } from '../../film/movies/page-files';
import '../../film/movies/movies.css';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  RADIANCE_MIME,
  decodeRadiance,
  fontFace,
  listMedia,
  panoramaPreview,
  titleWidth,
  type MediaItem,
  type MediaKind,
} from '@3d-editor/core';
import { toast } from '../../app/store';
import { runResult } from '../../editor/editor';
import { importFiles, importFromFilePicker } from '../../io/import-export';
import { isPanorama } from '../../io/media-hook';
import { lay } from '../../io/media';
import type { Peaks } from '../../playback/protocol';
import { decodeSoundFile } from '../../playback/sound-player';
import { transportOf, type Transport } from '../../playback/transport';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Icon } from '../icons';
import { openOperator } from '../operators/state';
import type { PanelProps } from '../panels';
import './media.css';

/*
 * The files a project carries (docs/film-interface.md, "The media browser"): pictures, sounds and
 * typefaces with a preview, their size and length, and what uses them. Names, use and removal go
 * through operators (film.media_set, sound.place, film.strip_add, texture.assign, film.title).
 */

const KINDS: readonly { id: MediaKind | null; label: string }[] = [
  { id: null, label: 'All' },
  { id: 'IMAGE', label: 'Pictures' },
  { id: 'MOVIE', label: 'Moving' },
  { id: 'SOUND', label: 'Sounds' },
  { id: 'FONT', label: 'Fonts' },
];

/** Entries drawn at first, and by "Show more": each has a picture of its own. */
const PAGE = 60;

const sizeOf = (bytes: number): string =>
  bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MB`
    : bytes >= 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${bytes} B`;

const lengthOf = (seconds: number): string =>
  seconds >= 60
    ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
    : `${seconds.toFixed(1)} s`;

function factsOf(x: MediaItem): string {
  const parts: string[] = [];
  if (x.width) parts.push(`${x.width} × ${x.height}`);
  if (x.seconds !== undefined) parts.push(lengthOf(x.seconds));
  parts.push(x.bytes ? sizeOf(x.bytes) : 'made by a generator');
  return parts.join(' · ');
}

const capital = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);

export function MediaBrowser({ s }: PanelProps) {
  const revision = sceneRevisionOf(s).value + filmRevisionOf(s).value;
  const items = useMemo(() => listMedia(s.doc), [s, revision]);
  const [kind, setKind] = useState<MediaKind | null>(null);
  const [text, setText] = useState('');
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [most, setMost] = useState(PAGE);
  const [over, setOver] = useState(false);
  const [heard, listen] = useListening(s);
  const words = text.trim().toLowerCase();
  const ofKind = items.filter((x) => !kind || x.kind === kind);
  const unused = ofKind.filter((x) => !x.used_by.length);
  const shown = (unusedOnly ? unused : ofKind)
    .filter((x) => !words || `${x.name} ${x.used_by.join(' ')}`.toLowerCase().includes(words))
    .sort((a, b) => a.name.localeCompare(b.name));
  const freed = unused.reduce((n, x) => n + x.bytes, 0);
  return (
    <div
      class={`media-browser${over ? ' over' : ''}`}
      data-testid="media-browser"
      onDragOver={(e) => {
        if (!e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const files = [...(e.dataTransfer?.files ?? [])];
        if (!files.length) return;
        e.preventDefault();
        e.stopPropagation();
        void importFiles(files);
      }}
    >
      <div class="media-head">
        <div class="media-kinds" role="group" aria-label="Kind">
          {KINDS.map((k) => (
            <button
              key={k.label}
              class="media-chip"
              aria-pressed={kind === k.id}
              data-testid={`media-kind-${k.label.toLowerCase()}`}
              onClick={() => {
                setKind(k.id);
                setMost(PAGE);
              }}
            >
              {k.label} <span>{k.id ? items.filter((x) => x.kind === k.id).length : items.length}</span>
            </button>
          ))}
          <button
            class="media-chip"
            aria-pressed={unusedOnly}
            data-testid="media-unused"
            onClick={() => setUnusedOnly(!unusedOnly)}
          >
            Unused <span>{unused.length}</span>
          </button>
        </div>
        <input
          class="input"
          type="search"
          placeholder="Find by name or use"
          aria-label="Find a file"
          data-testid="media-search"
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
        />
        <button
          class="btn"
          disabled={!unused.length}
          title={
            unused.length
              ? `Takes ${unused.length} out of the project that nothing uses, with their files: ${sizeOf(freed)}. Undo brings them back.`
              : 'Everything here is used'
          }
          data-testid="media-remove-unused"
          onClick={() => {
            const r = runResult('film.media_set', { remove: true, ...(kind ? { kind } : {}) }, 'ui');
            if (r?.ok) toast(`${unused.length} removed, ${sizeOf(freed)} freed`);
          }}
        >
          Remove unused{freed > 0 && <span> ({sizeOf(freed)})</span>}
        </button>
        <button class="btn primary" data-testid="media-import" onClick={() => importFromFilePicker()}>
          <Icon name="plus" size={11} /> Import…
        </button>
      </div>
      <div class="media-list" role="list">
        {shown.slice(0, most).map((x) => (
          <MediaCard key={x.id} s={s} x={x} heard={heard === x.id} onListen={() => listen(x)} />
        ))}
        {!shown.length && (
          <div class="media-empty">
            {items.length
              ? 'Nothing here fits. Change the word or the kind above.'
              : 'Pictures, films, sounds and fonts of the project stand here. Drop files on the page, or press Import….'}
          </div>
        )}
        {shown.length > most && (
          <button class="btn media-more" onClick={() => setMost(most + PAGE)}>
            Show {Math.min(PAGE, shown.length - most)} more of {shown.length - most}
          </button>
        )}
      </div>
    </div>
  );
}

/** Plays one sound at a time, outside the film; the panel's leaving stops it. */
function useListening(s: ProjectSession): [string | null, (x: MediaItem) => void] {
  const [heard, setHeard] = useState<string | null>(null);
  const turn = useRef(0);
  const player = () => transportOf(s).player;
  useEffect(
    () => () => {
      turn.current++;
      player().playOnce();
    },
    [s],
  );
  const listen = async (x: MediaItem) => {
    const mine = ++turn.current;
    player().playOnce();
    if (heard === x.id) return setHeard(null);
    setHeard(x.id);
    const t = transportOf(s);
    try {
      const recipe = s.doc.getSound(x.id)?.recipe;
      const bytes = s.doc.getSoundBytes(x.id);
      let seconds: number;
      if (bytes?.length) {
        t.pause();
        const pcm = await decodeSoundFile(bytes);
        if (turn.current !== mine) return;
        t.player.playOnce(pcm.channels, pcm.rate);
        seconds = pcm.channels[0].length / pcm.rate;
      } else if (recipe) seconds = await t.listen(recipe);
      else throw new Error('the project has no file of it');
      setTimeout(() => turn.current === mine && setHeard(null), seconds * 1000);
    } catch (e) {
      if (turn.current !== mine) return;
      setHeard(null);
      toast(`${x.name} cannot be played: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };
  return [heard, (x) => void listen(x)];
}

/** A moving picture in small; the pointer over it goes through it. */
function Moving({ s, x }: { s: ProjectSession; x: MediaItem }) {
  const m = s.doc.getMovie(x.id);
  const [at, setAt] = useState(0.5);
  if (!m) return null;
  // (a few places are enough to know it by, and each is a file)
  const n = Math.min(m.frames - 1, Math.floor((Math.round(at * 12) / 12) * m.frames));
  return (
    <img
      class="media-movie"
      src={moviePictureUrl(s.id, m, n)}
      alt=""
      loading="lazy"
      onPointerMove={(e) => setAt(e.offsetX / Math.max(1, e.currentTarget.clientWidth))}
      onPointerLeave={() => setAt(0.5)}
    />
  );
}

function MediaCard(p: { s: ProjectSession; x: MediaItem; heard: boolean; onListen: () => void }) {
  const { s, x } = p;
  const [naming, setNaming] = useState(false);
  const used = x.used_by;
  const rename = (name: string) => {
    setNaming(false);
    if (name.trim() && name.trim() !== x.name)
      runResult('film.media_set', { item: x.id, name: name.trim() }, 'ui');
  };
  const toFilm = () => {
    const frame = transportOf(s).frame.peek();
    if (
      x.kind === 'MOVIE'
        ? runResult(
            'film.strip_add',
            { type: 'CLIP', movie: x.id, frame_start: frame, with_sound: !!s.doc.getMovie(x.id)?.sound },
            'ui',
          )?.ok
        : lay(x.kind === 'SOUND' ? 'sound' : 'image', x.id, frame)
    )
      toast(`${x.name} is in the film at frame ${frame}`);
  };
  return (
    <div class="media-card" role="listitem" data-testid={`media-${x.id}`} data-name={x.name}>
      <div class="media-picture">
        {x.kind === 'IMAGE' && (x.mime === RADIANCE_MIME ? <Place s={s} x={x} /> : <Picture s={s} x={x} />)}
        {x.kind === 'SOUND' && (
          <button
            class="media-listen"
            title={p.heard ? 'Stop' : 'Listen'}
            aria-label={`${p.heard ? 'Stop' : 'Listen to'} ${x.name}`}
            aria-pressed={p.heard}
            data-testid="media-listen"
            onClick={p.onListen}
          >
            <Wave t={transportOf(s)} id={x.id} />
            <span>
              <Icon name={p.heard ? 'pause' : 'play'} size={14} />
            </span>
          </button>
        )}
        {x.kind === 'MOVIE' && <Moving s={s} x={x} />}
        {x.kind === 'FONT' && <Letters s={s} x={x} />}
      </div>
      <div class="media-about">
        {naming ? (
          <input
            class="input"
            value={x.name}
            maxLength={200}
            aria-label="Name"
            data-testid="media-name"
            ref={(el) => {
              if (el && document.activeElement !== el) {
                el.focus();
                el.select();
              }
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.isComposing) return;
              if (e.key === 'Enter') rename(e.currentTarget.value);
              if (e.key === 'Escape') {
                e.preventDefault();
                e.currentTarget.value = x.name;
                setNaming(false);
              }
            }}
            onBlur={(e) => rename(e.currentTarget.value)}
          />
        ) : (
          <button
            class="media-name"
            title={`${x.name}: click to rename`}
            data-testid="media-rename"
            onClick={() => setNaming(true)}
          >
            {x.name}
          </button>
        )}
        <div class="media-facts">{factsOf(x)}</div>
        <div
          class={`media-use${used.length ? '' : ' none'}`}
          title={used.length ? used.slice(0, 12).map(capital).join('\n') : undefined}
        >
          {used.length
            ? `${capital(used[0])}${used.length > 1 ? ` and ${used.length - 1} more` : ''}`
            : 'Not used'}
        </div>
        <div class="media-actions">
          {isPanorama(x) && (
            <button
              title="Lights the world with this picture of a place"
              data-testid="media-to-world"
              onClick={() => runResult('world.environment_set', { image: x.id }, 'ui')}
            >
              <Icon name="world" size={11} /> Light the world
            </button>
          )}
          {x.kind !== 'FONT' && x.mime !== RADIANCE_MIME && (
            <button
              title="Lays it into the film at the playhead"
              data-testid="media-to-film"
              onClick={toFilm}
            >
              <Icon name="film" size={11} /> To film
            </button>
          )}
          {x.kind === 'IMAGE' && x.mime !== RADIANCE_MIME && (
            <button
              title="Puts it on a material"
              data-testid="media-to-surface"
              onClick={() => {
                const active = s.doc.getObject(s.state.activeId ?? '');
                openOperator('texture.assign', {
                  image: x.id,
                  ...(active?.type === 'MESH' ? { object: active.id } : {}),
                });
              }}
            >
              <Icon name="material" size={11} /> On surface
            </button>
          )}
          {x.kind === 'MOVIE' && (
            <button
              title="Shows it on a thing that stands in the scene: a television, a telephone, a wall"
              data-testid="media-to-screen"
              onClick={() => {
                const active = s.doc.getObject(s.state.activeId ?? '');
                openOperator('film.screen', { movie: x.id, ...(active ? { object: active.id } : {}) });
              }}
            >
              <Icon name="render" size={11} /> On a screen
            </button>
          )}
          {x.kind === 'FONT' && (
            <button
              title="Makes a title in this font"
              data-testid="media-to-title"
              onClick={() =>
                openOperator('film.title', {
                  preset: 'CHAPTER',
                  frame: transportOf(s).frame.peek(),
                  style: { font: x.id },
                })
              }
            >
              <Icon name="font" size={11} /> New title
            </button>
          )}
          <button
            class="media-remove"
            disabled={used.length > 0}
            title={used.length ? 'It is used: take it out there first' : 'Remove from the project'}
            aria-label={`Remove ${x.name}`}
            data-testid="media-remove"
            onClick={() => runResult('film.media_set', { item: x.id, remove: true }, 'ui')}
          >
            <Icon name="trash" size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}

function Picture({ s, x }: { s: ProjectSession; x: MediaItem }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const bytes = s.doc.getImageBytes(x.id);
    if (!bytes) return;
    const made = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: x.mime }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [s, x.id, x.bytes]);
  return url ? <img src={url} alt="" loading="lazy" decoding="async" /> : null;
}

/** A picture of a place with its full range of light, exposed as a photograph would be. */
function Place({ s, x }: { s: ProjectSession; x: MediaItem }) {
  const ref = useDrawing(
    (g, w, h) => {
      const bytes = s.doc.getImageBytes(x.id);
      if (!bytes) return;
      let small: ReturnType<typeof panoramaPreview>;
      try {
        small = panoramaPreview(decodeRadiance(bytes), w);
      } catch {
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = small.width;
      canvas.height = small.height;
      canvas.getContext('2d')?.putImageData(new ImageData(small.data, small.width, small.height), 0, 0);
      const high = (w * small.height) / small.width;
      g.drawImage(canvas, 0, (h - high) / 2, w, high);
    },
    [x.id, x.bytes],
  );
  return <canvas ref={ref} />;
}

/** A canvas as large as its box, in the screen's pixels, painted again when `deps` change. */
function useDrawing(paint: (g: CanvasRenderingContext2D, w: number, h: number) => void, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const k = Math.min(2, devicePixelRatio || 1);
    const [w, h] = [el.clientWidth || 108, el.clientHeight || 72];
    el.width = Math.round(w * k);
    el.height = Math.round(h * k);
    g.scale(k, k);
    paint(g, w, h);
  }, deps);
  return ref;
}

function Wave({ t, id }: { t: Transport; id: string }) {
  void t.peaksRevision.value;
  const peaks: Peaks | null = t.peaks(id);
  const ref = useDrawing(
    (g, w, h) => {
      const n = peaks?.top.length ?? 0;
      const columns = Math.floor(w / 3);
      for (let i = 0; i < columns; i++) {
        let top = 0;
        const to = Math.max(Math.floor((i * n) / columns) + 1, Math.floor(((i + 1) * n) / columns));
        for (let j = Math.floor((i * n) / columns); j < to && j < n; j++) top = Math.max(top, peaks!.top[j]);
        // (a quiet sound is still seen: the scale is a root)
        const high = Math.max(1, Math.sqrt(top / 255) * (h - 14));
        g.fillStyle = n ? '#58b88a' : '#4c4c4c';
        g.fillRect(i * 3 + 1, (h - high) / 2, 2, high);
      }
    },
    [peaks],
  );
  return <canvas ref={ref} />;
}

/** "Aa" and a few words in a typeface, from the outlines the film draws titles with. */
function Letters({ s, x }: { s: ProjectSession; x: MediaItem }) {
  const ref = useDrawing(
    (g, w, h) => {
      const face = fontFace(s.doc, x.id);
      if (!face) return;
      g.fillStyle = '#e8e8e8';
      const line = (text: string, middle: number, wish: number) => {
        const wide = titleWidth(text, 0, face);
        const size = Math.min(wish, (w - 14) / Math.max(0.01, wide));
        let at = (w - wide * size) / 2;
        const k = size / face.units_per_em;
        const path = new Path2D();
        const letters = [...text];
        letters.forEach((ch, i) => {
          for (const c of face.outline(ch)) {
            for (let j = 0; j < c.length; j += 2)
              path[j ? 'lineTo' : 'moveTo'](at + c[j] * k, middle - c[j + 1] * k);
            path.closePath();
          }
          at += (face.advance(ch) + (letters[i + 1] ? (face.kern?.(ch, letters[i + 1]) ?? 0) : 0)) * k;
        });
        g.fill(path);
      };
      line('Aa', h * 0.56, h * 0.52);
      line('The quick fox 123', h * 0.84, 11);
    },
    [x.id, x.bytes],
  );
  return <canvas ref={ref} />;
}
