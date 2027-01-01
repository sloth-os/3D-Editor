import { rememberBegun, type MeshData, type Vec3 } from '@3d-editor/core';
import type { ReadyAnswer, ReadyRequest } from './ready.worker';

/** Reckons the first painting of a mesh in a worker, so that `beginPaint` has it at once; false when it failed. */
export function readyToPaint(
  mesh: MeshData,
  scale: Vec3,
  size: number,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./ready.worker.ts', import.meta.url), { type: 'module' });
    const done = (ok: boolean) => {
      worker.terminate();
      resolve(ok);
    };
    signal.addEventListener('abort', () => done(false), { once: true });
    worker.onerror = () => done(false);
    worker.onmessage = (e: MessageEvent<ReadyAnswer>) => {
      if ('error' in e.data) return done(false);
      rememberBegun(mesh, e.data.record);
      done(true);
    };
    const { paint: _, ...plain } = mesh;
    worker.postMessage({ mesh: plain, scale, size } satisfies ReadyRequest);
  });
}
