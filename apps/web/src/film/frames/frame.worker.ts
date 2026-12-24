/// <reference lib="webworker" />
import type { FrameRequest } from './protocol';
import { serveFrames } from './engine';

/* Frame worker entry point (bundled by Vite as a separate module worker, see pool.ts). */

const scope = self as unknown as DedicatedWorkerGlobalScope;
const serve = serveFrames((answer, transfer) => scope.postMessage(answer, transfer));
scope.onmessage = (e: MessageEvent<FrameRequest>) => void serve(e.data);
