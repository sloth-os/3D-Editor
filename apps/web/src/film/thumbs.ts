import { signal } from '@preact/signals';
import { moviePictureAt, type FilmShot, type StripData } from '@3d-editor/core';
import type { ProjectSession } from '../project/session';
import { sceneRevisionOf } from '../project/revisions';
import { Dropped, URGENCY } from './frames/pool';
import { pageMoviesOf } from './movies/page-files';
import { picturesOf } from './pictures';
import { transportOf } from '../playback/transport';

/*
 * The shots' little pictures, and those of the marks their cameras go through: drawn in workers when something
 * shows them, kept with the shot's range, and drawn anew some time after the last change of the scene, the old
 * picture standing meanwhile.
 */

const HEIGHT = 96;
/** Height of the pictures of the overview. */
const LARGE = 216;
/** Quiet time after a change of the scene before pictures are drawn anew. */
const AFTER_MS = 1500;

interface Thumb {
  /** Range, camera and scene it was asked for. */
  key: string;
  canvas: HTMLCanvasElement | null;
  busy: boolean;
}

/** A moment of a shot that has a picture of its own: the film frame, and a name among those of the shot. */
export interface ThumbMoment {
  name: string;
  frame: number;
}

interface Wanted {
  shot: FilmShot;
  moment?: ThumbMoment;
}

export class ShotThumbs {
  /** Goes up when a picture came. */
  readonly revision = signal(0);
  private readonly thumbs = new Map<string, Thumb>();
  private wanted = new Map<string, Wanted>();
  private readonly images = new Map<string, ImageBitmap | null>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private settled = -1;

  constructor(
    private readonly s: ProjectSession,
    private readonly height = HEIGHT,
  ) {
    pageMoviesOf(s).revision.subscribe((n) => n && this.revision.value++);
  }

  private keyOf({ shot: x, moment }: Wanted): string {
    const { frame_start, frame_end, camera } = x.shot;
    return `${frame_start}-${frame_end} ${camera} ${moment ? moment.frame - x.start : ''} ${this.settled}`;
  }

  private placeOf({ shot, moment }: Wanted): string {
    return moment ? `${shot.shot.id} ${moment.name}` : shot.shot.id;
  }

  /** The picture of a shot, or of a moment in it, as far as there is one; a missing one is asked for. */
  get(shot: FilmShot, moment?: ThumbMoment): HTMLCanvasElement | null {
    const w: Wanted = { shot, moment };
    const place = this.placeOf(w);
    const t = this.thumbs.get(place);
    if (!t || t.key !== this.keyOf(w) || this.settled !== sceneRevisionOf(this.s).peek()) {
      this.wanted.set(place, w);
      this.later(this.settled < 0 ? 50 : AFTER_MS);
    }
    return t?.canvas ?? null;
  }

  /** The picture of an image of the project, once it is read. */
  image(id: string): ImageBitmap | null {
    const had = this.images.get(id);
    if (had !== undefined) return had;
    const info = this.s.doc.getImage(id);
    const bytes = this.s.doc.getImageBytes(id);
    // (a picture of a movie may still come)
    if (!bytes && id.startsWith('movie:')) return null;
    this.images.set(id, null);
    if (info && bytes)
      createImageBitmap(new Blob([bytes as BlobPart], { type: info.mime })).then(
        (b) => {
          this.images.set(id, b);
          this.revision.value++;
        },
        () => undefined,
      );
    return null;
  }

  /** What a clip shows so many film frames after it begins, and how wide that is for its height. */
  clip(strip: StripData, at: number): { image: CanvasImageSource; aspect: number } | null {
    const c = strip.clip;
    const { doc } = this.s;
    if (c?.shot) {
      const shot = transportOf(this.s)
        .cut.peek()
        .film.shots.find((x) => x.shot.id === c.shot);
      const image = shot && this.get(shot);
      return image ? { image, aspect: image.width / image.height } : null;
    }
    const m = c?.movie ? doc.getMovie(c.movie) : null;
    if (!m) return null;
    const seconds = strip.offset + (at / doc.getScene().fps) * strip.speed;
    const n = moviePictureAt(m, seconds, c!.end);
    const image = n === null ? null : this.image(`movie:${m.id}:${n}`);
    return image ? { image, aspect: m.width / m.height } : null;
  }

  private later(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      // not while it plays: the picture and the sound need the computer
      if (this.s.view.filmPlaying.peek() || this.s.view.playing.peek()) return this.later(AFTER_MS);
      this.settled = sceneRevisionOf(this.s).peek();
      const list = [...this.wanted.values()];
      this.wanted = new Map();
      for (const x of list) this.draw(x);
    }, ms);
  }

  private draw(w: Wanted): void {
    const { shot: x, moment } = w;
    const id = this.placeOf(w);
    const key = this.keyOf(w);
    const old = this.thumbs.get(id);
    if (old?.key === key && (old.busy || old.canvas)) return;
    const t: Thumb = { key, canvas: old?.canvas ?? null, busy: true };
    this.thumbs.set(id, t);
    const r = this.s.doc.getRender();
    const width = Math.max(16, Math.round((this.height * r.resolution_x) / Math.max(1, r.resolution_y)));
    picturesOf(this.s)
      .pool.draw(
        {
          // past a transition, where the shot is itself
          frame: moment?.frame ?? x.start + Math.floor((x.length - x.hold) / 2),
          width: Math.min(Math.round((this.height * 8) / 3), width),
          height: this.height,
          quality: 'draft',
          bare: true,
        },
        URGENCY.THUMB,
      )
      .then(
        (p) => {
          t.busy = false;
          if (this.thumbs.get(id) !== t || !p.data) return;
          const c = document.createElement('canvas');
          c.width = p.width;
          c.height = p.height;
          c.getContext('2d')?.putImageData(
            new ImageData(p.data as Uint8ClampedArray<ArrayBuffer>, p.width, p.height),
            0,
            0,
          );
          t.canvas = c;
          this.revision.value++;
        },
        (e: unknown) => {
          t.busy = false;
          if (e instanceof Dropped) t.key = '';
        },
      );
  }
}

const all = new WeakMap<object, Map<number, ShotThumbs>>();

/** `large`: the pictures of the overview and the boards. */
export function thumbsOf(s: ProjectSession, large = false): ShotThumbs {
  const height = large ? LARGE : HEIGHT;
  let mine = all.get(s);
  if (!mine) all.set(s, (mine = new Map()));
  let t = mine.get(height);
  if (!t) mine.set(height, (t = new ShotThumbs(s, height)));
  return t;
}
