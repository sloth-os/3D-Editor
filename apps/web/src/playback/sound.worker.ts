/// <reference lib="webworker" />
import type { SoundRequest } from './protocol';
import { serveSound } from './sound-engine';

/* Sound worker entry point (bundled by Vite as a separate module worker, see sound-thread.ts). */

const scope = self as unknown as DedicatedWorkerGlobalScope;
const serve = serveSound((response, transfer) => scope.postMessage(response, transfer));
scope.onmessage = (e: MessageEvent<SoundRequest>) => serve(e.data);
