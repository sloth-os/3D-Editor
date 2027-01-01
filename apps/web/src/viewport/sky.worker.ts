/// <reference lib="webworker" />
import { serveSky, type SkyRequest } from './sky-work';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const serve = serveSky((a, transfer) => scope.postMessage(a, transfer));
scope.onmessage = (e: MessageEvent<SkyRequest>) => serve(e.data);
