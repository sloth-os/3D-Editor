import { signal } from '@preact/signals';
import type { RenderedImage } from '@3d-editor/core';
import { Dropped, URGENCY, type FramePool } from '../frames/pool';

/*
 * Frames that show more than one shot at once, as a split screen does. The viewport draws a single camera, so the
 * renderer's workers draw them, one after the other and always the frame that is wanted now; the one before stands
 * meanwhile. Playing ahead (film/preview.ts) keeps them, and then they run smoothly.
 */
export class InsideFrames {
  private now: { key: string; image: RenderedImage } | null = null;
  /** Whether the picture that shows is not yet that of the frame. */
  readonly drawing = signal(false);
  private busy = false;
  private wanted: { key: string; frame: number; width: number; height: number } | null = null;

  constructor(
    private readonly pool: Pick<FramePool, 'draw'>,
    private readonly come: () => void,
  ) {}

  /** The picture of a frame, or the last one there was while it is drawn. */
  get(key: string, frame: number, width: number, height: number): RenderedImage | null {
    if (this.now?.key !== key) {
      this.wanted = { key, frame, width, height };
      this.next();
    } else this.wanted = null;
    this.drawing.value = this.now?.key !== key;
    return this.now?.image ?? null;
  }

  private next(): void {
    const w = this.wanted;
    if (this.busy || !w) return;
    this.wanted = null;
    this.busy = true;
    const { key, frame, width, height } = w;
    this.pool
      .draw({ frame, width, height, quality: 'draft' }, URGENCY.THUMB)
      .then(
        (p) => {
          if (p.data)
            this.now = { key, image: { width: p.width, height: p.height, data: p.data } as RenderedImage };
        },
        (e: unknown) => {
          // (what cannot be drawn is not asked for again and again)
          if (!(e instanceof Dropped) && this.now) this.now = { key, image: this.now.image };
        },
      )
      .finally(() => {
        this.busy = false;
        this.come();
        this.next();
      });
  }

  /** Another frame is shown, which needs none of this. */
  leave(): void {
    this.wanted = null;
    this.drawing.value = false;
  }
}
