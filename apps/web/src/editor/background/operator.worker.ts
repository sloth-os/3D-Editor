/// <reference lib="webworker" />
import { serveOperators } from './engine';
import type { OperatorRequest } from './protocol';

/* Operator worker entry point (bundled by Vite as a separate module worker, see run.ts). */

const scope = self as unknown as DedicatedWorkerGlobalScope;
const serve = serveOperators((answer, transfer) => scope.postMessage(answer, transfer));
scope.onmessage = (e: MessageEvent<OperatorRequest>) => serve(e.data);
