import {
  changesScene,
  followStrips,
  renewSwings,
  staleSwings,
  type DocChanges,
  type SceneDoc,
} from '@3d-editor/core';

/** How long nothing may change before hair and coats are made to fit what was changed (ms). */
const REST_MS = 1000;
/** How long one piece of the work may take (ms): between two of them the browser draws and listens. */
const PIECE_MS = 8;

/**
 * Keeps what swings on figures fitting their movement: a second after the last change made here it looks which
 * clips follow another movement by now, and makes those anew. Nobody has to take that back, so it is no step of
 * its own for Undo: undoing the change to the movement makes the clips anew once more. What others change, their
 * own browsers see to.
 */
export class SwingKeeper {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly off: () => void;
  /** Goes up with every change: work that began before one is thrown away. */
  private changes = 0;
  private closed = false;
  /** Its own changes: not followed by Undo, nor by itself. */
  readonly origin = { type: 'swing' };

  constructor(
    private readonly doc: SceneDoc,
    /** True while nothing may be written, as when the film plays. */
    private readonly busy: () => boolean = () => false,
  ) {
    this.off = doc.onChange((c) => this.note(c));
  }

  dispose(): void {
    this.closed = true;
    this.changes++;
    clearTimeout(this.timer);
    this.off();
  }

  private note(c: DocChanges): void {
    if (c.origin === this.origin || !changesScene(c)) return;
    this.changes++;
    if (c.local) this.later();
    // what was under way has been cut off by somebody else's change: it begins again
    else if (this.timer !== undefined) this.later();
  }

  private later(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.look(), REST_MS);
  }

  private async look(): Promise<void> {
    if (this.busy()) return this.later();
    if (followStrips(this.doc).length) {
      const began = this.changes;
      const stale = await this.run(staleSwings(this.doc), began);
      if (!stale) return;
      if (stale.length && !(await this.run(renewSwings(this.doc, stale, { inPlace: true }), began))) return;
    }
    this.timer = undefined;
  }

  /** Does some work in pieces; null when something was changed meanwhile. */
  private async run<T>(steps: Generator<void, T>, began: number): Promise<T | null> {
    for (;;) {
      const until = performance.now() + PIECE_MS;
      do {
        const r = this.doc.transact(() => steps.next(), this.origin);
        if (r.done) return r.value;
      } while (performance.now() < until);
      await new Promise<void>((r) => setTimeout(r, 0));
      if (this.closed || this.changes !== began) return null;
    }
  }
}
