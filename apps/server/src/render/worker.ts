import v8 from 'node:v8';
import { Worker } from 'node:worker_threads';
import { openProjectFile, releaseRenderBuffers, releaseTextures } from '@3d-editor/core';
import { readMoviesFrom } from '../film/movie-store';
import { MissingDocumentError, RenderEngine } from './engine';
import { lowerProcessPriority, preferOomKill, renderThreadNice } from './priority';
import type { ProcessMemory, WorkerErrorKind, WorkerRequest, WorkerResponse, WorkerResult } from './protocol';

/*
 * A render process (entry point `render-worker.js` of the production bundle; the sources run
 * through `worker-dev.mjs`), started by the render pool with `child_process.fork`. Handles one
 * request at a time, in order; see `protocol.ts`. When it runs out of memory only this process
 * ends: the pool answers its requests with an out-of-memory error and starts another one.
 */

/** How often the watchdog checks that the server is still running (ms). */
const WATCHDOG_INTERVAL_MS = 500;

const send = process.send?.bind(process);
if (!send)
  throw new Error('the render worker must run as a child process with an IPC channel (child_process.fork)');
process.title = '3d-editor-render';

// never outlive the server: its IPC channel closes when it stops, crashes or is killed
process.on('disconnect', () => process.exit(0));
if (!process.connected) process.exit(0);
// … but a busy process notices that only after its request: a watchdog thread checks every half
// second that the server is still its parent and ends this process at once when it is not (the
// server was killed or crashed; the system then adopts this process)
const watchdog = new Worker(
  `const { workerData } = require('node:worker_threads');
  setInterval(() => {
    if (process.ppid !== workerData.parent) process.kill(workerData.pid, 'SIGKILL');
  }, ${WATCHDOG_INTERVAL_MS});`,
  { eval: true, workerData: { parent: process.ppid, pid: process.pid } },
);
watchdog.on('error', (err) => console.warn(`render worker: watchdog failed: ${err.message}`));
watchdog.unref();

// below the server, which keeps serving editors, agents and health checks while every render
// process is busy; and the first the kernel ends when the machine runs out of memory (priority.ts)
const priority = renderThreadNice();
if (priority.problem) console.warn(`render worker: ${priority.problem}`);
lowerProcessPriority(priority.nice);
preferOomKill();

readMoviesFrom();
const engine = new RenderEngine();

// JIT warm-up before the process reports that it is ready (the pool waits for it, so the time it
// takes is not taken from a render's time limit)
try {
  engine.warmUp();
} catch (err) {
  console.warn(`render worker warm-up failed: ${err instanceof Error ? err.message : String(err)}`);
}

function post(msg: WorkerResponse): void {
  // fails only when the server is gone (the process then exits on 'disconnect')
  send!(msg, undefined, undefined, () => undefined);
}

/** What kind of failure `err` is, for the pool (allocation failures replace the process). */
function errorKind(err: unknown): WorkerErrorKind | undefined {
  if (err instanceof MissingDocumentError) return 'missing-doc';
  if (err instanceof RangeError && /allocation failed|out of memory/i.test(err.message))
    return 'out-of-memory';
  return undefined;
}

/** The test-only requests (see protocol.ts), with RENDER_WORKER_TEST_JOBS=1 only. */
function testJob(msg: Extract<WorkerRequest, { type: 'test-allocate' | 'test-busy' }>): WorkerResult {
  if (process.env.RENDER_WORKER_TEST_JOBS !== '1')
    throw new Error(
      `'${msg.type}' is a test request: render processes answer it only with RENDER_WORKER_TEST_JOBS=1`,
    );
  if (msg.type === 'test-allocate') new Uint8Array(msg.bytes);
  else for (const end = Date.now() + msg.ms; Date.now() < end;);
  return { ok: true };
}

/** What this process holds now (request `memory`). */
function processMemory(): ProcessMemory {
  const m = process.memoryUsage();
  return { rss: m.rss, heapUsed: m.heapUsed, external: m.external, arrayBuffers: m.arrayBuffers };
}

/** A garbage collection is due (see releaseBuffers). */
let collecting = false;

/**
 * Gives the memory of the renderer's pooled working buffers and of the textures it keeps back. The
 * buffers are held through WeakRefs only, so they would go with some later garbage collection,
 * which an idle process may not run for a long time; dropping them and collecting returns about
 * 140 MB at 720p, 300 MB at 1080p (the pool starts render processes with --expose-gc, and with a
 * glibc mmap threshold that unmaps them when they are freed). The collection runs once the messages
 * read with this one are handled: a buffer a render used in the same turn is kept alive until that
 * turn ends (WeakRef semantics), and a collection before would leave it.
 */
function releaseBuffers(): void {
  releaseRenderBuffers();
  releaseTextures();
  if (collecting) return;
  collecting = true;
  setImmediate(() => {
    collecting = false;
    (globalThis as { gc?: () => void }).gc?.();
  });
}

function handle(msg: WorkerRequest): WorkerResult | Promise<WorkerResult> {
  switch (msg.type) {
    case 'prepare':
      return engine.prepare(msg.job, msg.doc, msg.options);
    case 'rows':
      return engine.rows(msg.job, msg.y0, msg.y1, msg.sampleStart, msg.sampleCount);
    case 'image':
      return engine.image(msg.doc, msg.options, msg.png);
    case 'finish':
      return engine.finish(msg.film, msg.options);
    case 'encode':
      return engine.encode(msg.frames, msg.options);
    case 'apng-add':
      return engine.apngAdd(msg.job, msg.frame, msg.init);
    case 'apng-finish':
      return engine.apngFinish(msg.job);
    case 'auto-view':
      return engine.autoView(msg.doc, msg.frames, msg.aspect, msg.camera, msg.budgetMs);
    case 'export':
      return engine.exportFile(msg.doc, msg.format, msg.options);
    case 'simulate':
      return engine.simulate(msg.doc, msg.frames);
    case 'film-frame':
      return engine.filmFrame(msg.doc, msg);
    case 'film-layers':
      return engine.filmLayers(msg.doc, msg);
    case 'film-sound':
      return engine.filmSound(msg.doc, msg);
    case 'film-sheet':
      return engine.filmSheet(msg.frames, msg.labels, msg.options);
    case 'library':
      return engine.library(msg.doc, msg.work);
    case 'history':
      return engine.history(msg.doc, msg.work);
    case 'history-state':
      return engine.history(null, msg.work);
    case 'project-open':
      return openProjectFile(msg.file);
    case 'film-ask':
      return engine.filmAsk(msg.doc, msg.question);
    case 'desk-shot':
      return engine.deskShot(msg.doc, msg.options);
    case 'ping':
      return { ok: true };
    case 'memory':
      return processMemory();
    case 'test-allocate':
    case 'test-busy':
      return testJob(msg);
    case 'release':
    case 'clear':
    case 'release-buffers':
    case 'doc-part':
      throw new Error(`'${msg.type}' has no answer`);
  }
}

/** A document state on its way in parts (see `doc-part` in protocol.ts), or why it could not be kept. */
let incoming: {
  key: string;
  version: number;
  bytes: Uint8Array | null;
  received: number;
  error?: string;
} | null = null;

/** Keeps a part of a document state; the request that needs the state comes after its last part. */
function receivePart(msg: Extract<WorkerRequest, { type: 'doc-part' }>): void {
  if (!incoming || incoming.key !== msg.key || incoming.version !== msg.version || msg.offset === 0) {
    incoming = { key: msg.key, version: msg.version, bytes: null, received: 0 };
    try {
      incoming.bytes = new Uint8Array(msg.total);
    } catch (err) {
      // answered with the request that needs the state (an out-of-memory error)
      incoming.error = err instanceof Error ? err.message : String(err);
    }
  }
  if (!incoming.bytes) return;
  incoming.bytes.set(msg.bytes, msg.offset);
  incoming.received += msg.bytes.byteLength;
}

/** The request with the state its parts brought (`doc` without `update` after `doc-part` messages). */
function withParts(msg: WorkerRequest): WorkerRequest {
  if (!('doc' in msg) || msg.doc.update || !incoming) return msg;
  const parts = incoming;
  if (parts.key !== msg.doc.key || parts.version !== msg.doc.version) return msg;
  incoming = null;
  if (parts.error) throw new RangeError(`Array buffer allocation failed: ${parts.error}`);
  if (!parts.bytes || parts.received !== parts.bytes.byteLength) return msg;
  return { ...msg, doc: { ...msg.doc, update: parts.bytes } } as WorkerRequest;
}

/** Messages that came while a request that takes turns with the event loop (film-sound, film-ask) is at work. */
let waiting: WorkerRequest[] | null = null;

function receive(msg: WorkerRequest): void {
  if (waiting) {
    waiting.push(msg);
    return;
  }
  if (msg.type === 'doc-part') {
    receivePart(msg);
    return;
  }
  if (msg.type === 'release') {
    engine.release(msg.job);
    return;
  }
  if (msg.type === 'clear') {
    engine.clearDocuments();
    // an idle process gives the memory of its documents and render buffers back
    releaseBuffers();
    return;
  }
  if (msg.type === 'release-buffers') {
    releaseBuffers();
    return;
  }
  const fail = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    const kind = errorKind(err);
    post({ type: 'error', id: msg.id, message, ...(kind ? { kind } : {}) });
  };
  const done = (result: WorkerResult) => post({ type: 'result', id: msg.id, result });
  try {
    const result = handle(withParts(msg));
    if (!(result instanceof Promise)) return done(result);
    waiting = [];
    void result.then(done, fail).then(() => {
      const held = waiting ?? [];
      waiting = null;
      for (const m of held) receive(m);
    });
  } catch (err) {
    fail(err);
  }
}

process.on('message', receive);

post({
  type: 'ready',
  pid: process.pid,
  heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / (1024 * 1024)),
});
