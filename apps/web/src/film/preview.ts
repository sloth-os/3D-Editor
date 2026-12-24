import { signal } from '@preact/signals';
import {
  changesScene,
  filmFramePlan,
  type FilmFramePlan,
  type FilmShot,
  type FilmTimeline,
} from '@3d-editor/core';
import type { ProjectSession } from '../project/session';
import { filmRevisionOf } from '../project/revisions';
import { cutOf } from '../playback/film';
import { transportOf } from '../playback/transport';
import { wholePicture } from './composer';
import { Dropped, URGENCY, type FramePool } from './frames/pool';
import type { Picture } from './frames/protocol';
import { picturesOf } from './pictures';

/*
 * The preview: pictures of the film drawn ahead in workers, for shots the viewport cannot draw as fast
 * as they play. Kept are the shots themselves, by shot and scene frame, so that a title, a sound or a cut
 * can change without a new picture; where shots are mixed or changed (a transition, a look over the edit)
 * the finished frame is kept.
 */

const WIDTH = 448;
const JPEG = 0.82;
/** A window of this many seconds from the playhead is filled first with every 4th frame, then the rest. */
const WINDOW_S = 6;
const STRIDES = [4, 2, 1] as const;
/** An older picture of the same shot stands in for one that is missing, this many frames long. */
const STANDS = 3;
/** Unpacked pictures ahead of the playhead. */
const AHEAD = 14;
const MAX_BYTES = 256 * 1024 * 1024;
/** Quiet time after a change of the scene. */
const AFTER_MS = 1200;

export interface PreviewPicture {
  image: ImageBitmap;
  /** Whether titles, subtitles and fades are in it. */
  whole: boolean;
}

/** What is kept for a frame of the film; null: its picture needs no renderer. */
export interface PreviewKey {
  key: string;
  whole: boolean;
}

/** A shot as far as its picture depends on it: not its range, name or notes. */
export function shotState(x: FilmShot): string {
  const { id, camera } = x.shot;
  return `${id} ${camera ?? ''}`;
}

export function previewKey(
  plan: FilmFramePlan,
  shots: ReadonlyMap<string, FilmShot>,
  whole: boolean,
): PreviewKey | null {
  if (!plan.shots.some((s) => s.source === 'SHOT')) return null;
  if (whole) return { key: `whole ${plan.key}`, whole };
  const s = plan.shots[0];
  const x = shots.get(s.shot);
  return { key: `${x ? shotState(x) : s.shot} ${Math.round(s.scene_frame * 100)}`, whole };
}

/** The order in which frames are drawn: from the playhead on and round, each window coarse first. */
export function* drawingOrder(from: number, a: number, b: number, window: number): Generator<number> {
  const n = b - a;
  if (n <= 0) return;
  const first = from >= a && from < b ? from - a : 0;
  for (let w = 0; w < n; w += window) {
    const end = Math.min(n, w + window);
    for (const stride of STRIDES)
      for (let i = w; i < end; i += stride)
        if (stride === STRIDES[0] || (i - w) % (stride * 2)) yield a + ((first + i) % n);
  }
}

export class FilmPreview {
  readonly on = signal(false);
  /** Goes up when a picture came or was thrown away. */
  readonly revision = signal(0);
  private readonly kept = new Map<string, Blob>();
  private bytes = 0;
  private readonly asked = new Map<string, AbortController>();
  private readonly failed = new Set<string>();
  private readonly open = new Map<string, ImageBitmap | 'OPENING'>();
  private keys: { film: FilmTimeline; revision: number; list: (PreviewKey | null | undefined)[] } | null =
    null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly stop: (() => void)[] = [];

  constructor(
    private readonly s: ProjectSession,
    /** Where drawing begins, and which frames are played. */
    private readonly place: () => { frame: number; range: readonly [number, number] | null },
    private readonly pool: Pick<FramePool, 'draw' | 'size'> = picturesOf(s).pool,
  ) {
    this.stop.push(
      s.doc.onChange((c) => {
        // a cut moves which frames of a shot are seen, and changes none of them
        const fields = c.fields.get('scene');
        const onlyCut =
          !c.changed.size && c.settings.size === 1 && !!fields && [...fields].every((f) => f === 'shots');
        if (!onlyCut && changesScene(c)) this.forget();
        else if (this.on.peek()) this.soon(150);
      }),
      this.on.subscribe((on) => {
        if (on) this.soon(0);
        else this.forget();
      }),
    );
  }

  /** The keys of all frames, made as they are asked for. */
  private keyOf(frame: number): PreviewKey | null {
    const { film } = cutOf(this.s).peek();
    const revision = filmRevisionOf(this.s).peek();
    if (this.keys?.film !== film || this.keys.revision !== revision)
      this.keys = { film, revision, list: new Array(film.length) };
    const { list } = this.keys;
    if (frame < 0 || frame >= film.length) return null;
    const had = list[frame];
    if (had !== undefined) return had;
    const { doc } = this.s;
    const plan = filmFramePlan(doc, frame, { subtitles: true, plain: true });
    this.shots ??= new Map();
    if (this.shotsOf !== film) {
      this.shotsOf = film;
      this.shots = new Map(film.shots.map((x) => [x.shot.id, x]));
    }
    return (list[frame] = previewKey(plan, this.shots, wholePicture(doc, plan)));
  }
  private shots: Map<string, FilmShot> | null = null;
  private shotsOf: FilmTimeline | null = null;

  /** Throws the pictures away: the scene looks different now. */
  forget(): void {
    for (const c of this.asked.values()) c.abort();
    this.asked.clear();
    this.failed.clear();
    this.kept.clear();
    this.bytes = 0;
    for (const b of this.open.values()) if (b !== 'OPENING') b.close();
    this.open.clear();
    this.revision.value++;
    if (this.on.peek()) this.soon(AFTER_MS);
  }

  /** Draws on from where the film stands now. */
  soon(ms = 0): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.pump();
    }, ms);
  }

  private pump(): void {
    if (!this.on.peek()) return;
    const { film } = cutOf(this.s).peek();
    const { frame, range } = this.place();
    const [a, b] = range ? [range[0], Math.min(film.length, range[1])] : [0, film.length];
    const window = Math.round(WINDOW_S * film.fps);
    // with no room for more, only what is played next takes the place of what is oldest
    let left = this.bytes > MAX_BYTES ? window : Infinity;
    for (const f of drawingOrder(frame, a, b, window)) {
      if (this.asked.size >= this.pool.size || left-- <= 0) return;
      const k = this.keyOf(f);
      if (k && !this.kept.has(k.key) && !this.asked.has(k.key) && !this.failed.has(k.key)) this.ask(f, k);
    }
  }

  private ask(frame: number, k: PreviewKey): void {
    const r = this.s.doc.getRender();
    const width = WIDTH;
    const height = Math.max(2, Math.round((WIDTH * r.resolution_y) / Math.max(1, r.resolution_x) / 2) * 2);
    const c = new AbortController();
    this.asked.set(k.key, c);
    const done = () => {
      if (this.asked.get(k.key) !== c) return false;
      this.asked.delete(k.key);
      return true;
    };
    this.pool
      .draw(
        {
          frame,
          width,
          height,
          quality: 'draft',
          jpeg: JPEG,
          ...(k.whole ? { plain: true } : { bare: true }),
        },
        URGENCY.AHEAD,
        c.signal,
      )
      .then(
        (p: Picture) => {
          if (!done() || !p.blob) return;
          this.kept.set(k.key, p.blob);
          this.bytes += p.blob.size;
          for (const [key, old] of this.kept) {
            if (this.bytes <= MAX_BYTES * 1.02) break;
            this.kept.delete(key);
            this.bytes -= old.size;
          }
          this.revision.value++;
          this.pump();
        },
        (e: unknown) => {
          if (!done()) return;
          if (!(e instanceof Dropped)) this.failed.add(k.key);
          this.soon(200);
        },
      );
  }

  /** The kept frame that stands for `frame`: itself, or one shortly before it in the same shot. */
  private stands(frame: number): PreviewKey | null {
    for (let f = frame; f >= Math.max(0, frame - STANDS); f--) {
      const k = this.keyOf(f);
      if (!k) return null;
      if (f !== frame && (k.whole || this.keyOf(frame)?.whole)) return null;
      if (this.kept.has(k.key)) return f === frame || this.sameShot(f, frame) ? k : null;
    }
    return null;
  }

  private sameShot(a: number, b: number): boolean {
    const x = cutOf(this.s)
      .peek()
      .film.shots.find((s) => a >= s.start && a < s.start + s.length);
    return !!x && b < x.start + x.length;
  }

  /** Whether a frame is played from what is kept. */
  has(frame: number): boolean {
    return this.on.peek() && this.stands(frame) !== null;
  }

  /**
   * The picture of a frame while the film plays, and those after it are unpacked. 'WAIT': there is one,
   * it is not unpacked yet; null: there is none.
   */
  picture(frame: number, direction: 1 | -1 = 1): PreviewPicture | 'WAIT' | null {
    if (!this.on.peek()) return null;
    const mine = this.stands(frame);
    const wanted = new Set<string>();
    if (mine) wanted.add(mine.key);
    for (let i = 1; i <= AHEAD; i++) {
      const k = this.stands(frame + direction * i);
      if (k) wanted.add(k.key);
    }
    for (const [key, b] of this.open)
      if (!wanted.has(key) && b !== 'OPENING') {
        b.close();
        this.open.delete(key);
      }
    for (const key of wanted) if (!this.open.has(key)) this.unpack(key);
    if (!mine) return null;
    const image = this.open.get(mine.key);
    return image && image !== 'OPENING' ? { image, whole: mine.whole } : 'WAIT';
  }

  private unpack(key: string): void {
    const blob = this.kept.get(key);
    if (!blob) return;
    this.open.set(key, 'OPENING');
    createImageBitmap(blob).then(
      (b) => {
        if (this.open.get(key) !== 'OPENING' || this.kept.get(key) !== blob) return b.close();
        this.open.set(key, b);
      },
      () => this.open.delete(key),
    );
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.on.value = false;
    for (const f of this.stop) f();
    this.forget();
  }
}

const all = new WeakMap<object, FilmPreview>();

export function previewOf(s: ProjectSession): FilmPreview {
  let p = all.get(s);
  if (!p) {
    const t = transportOf(s);
    p = new FilmPreview(s, () => ({ frame: t.frame.peek(), range: t.range.peek() }));
    all.set(s, p);
  }
  return p;
}

export function dropPreview(s: object): void {
  all.get(s)?.dispose();
  all.delete(s);
}
