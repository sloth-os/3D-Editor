/// <reference lib="webworker" />
import { serveLibrary, type LibraryRequest } from './protocol';

/* Library worker entry point (bundled by Vite as a separate module worker, see thread.ts). */

const scope = self as unknown as DedicatedWorkerGlobalScope;
const serve = serveLibrary((answer, transfer) => scope.postMessage(answer, transfer));
scope.onmessage = (e: MessageEvent<LibraryRequest>) => serve(e.data);
