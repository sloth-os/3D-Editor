/// <reference lib="webworker" />
import type { StudioRequest } from './protocol';
import { serveStudio } from './engine';

/* Studio worker entry point (bundled by Vite as a separate module worker, see studio.ts). */

const scope = self as unknown as DedicatedWorkerGlobalScope;
const serve = serveStudio((answer, transfer) => scope.postMessage(answer, transfer));
scope.onmessage = (e: MessageEvent<StudioRequest>) => serve(e.data);
