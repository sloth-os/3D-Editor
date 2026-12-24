import type { PcmSound } from '@3d-editor/core';
import { DocThread, pageWorker, type Answer, type WorkerLike } from './doc-thread';
import type { DecodeRequest, SoundRequest, SoundResponse } from './protocol';
import { serveSound } from './sound-engine';

/*
 * A sound worker as the page sees it. Compressed files are decoded by the page for it. Where Web Workers
 * cannot start, its code runs on the page.
 */

export type SoundWorkerFactory = (name: string) => WorkerLike<Answer | DecodeRequest>;

/** The worker's code on the page. */
export const pageSoundWorker: SoundWorkerFactory = () =>
  pageWorker<SoundRequest, SoundResponse>((post) => serveSound((r) => post(r)));

export const soundWorker: SoundWorkerFactory = (name) =>
  typeof Worker === 'function'
    ? new Worker(new URL('./sound.worker.ts', import.meta.url), { type: 'module', name })
    : pageSoundWorker(name);

export class SoundThread extends DocThread<SoundRequest, DecodeRequest> {
  constructor(
    name: string,
    decode: (bytes: Uint8Array, mime: string) => Promise<PcmSound>,
    factory: SoundWorkerFactory = soundWorker,
  ) {
    super(
      () => factory(name),
      ({ file, bytes, mime }) => {
        const answer = (channels: Float32Array[], rate: number, error?: string) =>
          this.worker?.postMessage(
            { id: 0, type: 'decoded', file, rate, channels, ...(error === undefined ? {} : { error }) },
            channels.map((c) => c.buffer),
          );
        decode(bytes, mime).then(
          (s) => answer(s.channels, s.rate),
          (e: unknown) => answer([], 0, e instanceof Error ? e.message : String(e)),
        );
      },
    );
  }
}
