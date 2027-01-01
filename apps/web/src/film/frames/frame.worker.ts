/// <reference lib="webworker" />
import type { FrameRequest } from './protocol';
import { serveFrames } from './engine';
import { openLightStore } from './light-store';

/* Frame worker entry point (bundled by Vite as a separate module worker, see pool.ts). */

const scope = self as unknown as DedicatedWorkerGlobalScope;
// the name of the bundle changes with what is in it; in development it does not, and nothing is kept
const kept = import.meta.env.DEV ? null : openLightStore(import.meta.url);
const serve = serveFrames((answer, transfer) => scope.postMessage(answer, transfer), kept);
scope.onmessage = (e: MessageEvent<FrameRequest>) => void serve(e.data);
