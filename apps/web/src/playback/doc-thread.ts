import type { SceneDoc } from '@3d-editor/core';
import { DocumentSnapshot, resetThreadDocument } from '../render/pool';
import type { DocPayload } from '../render/protocol';

/*
 * A worker that keeps the project's document, as the page sees it: requests with promises, answers by
 * their number, the document sent as the difference to what the worker has. It starts with the first
 * request and again after a failure.
 */

export type Answer = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export interface WorkerLike<Response> {
  onmessage: ((e: MessageEvent<Response>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

/** Runs a worker's code on the page: `serve` is given the way back and answers the requests. */
export function pageWorker<Request, Response>(
  serve: (post: (r: Response) => void) => (r: Request) => void,
): WorkerLike<Response> {
  let open = true;
  const w: WorkerLike<Response> = {
    onmessage: null,
    onerror: null,
    postMessage: (msg) => setTimeout(() => open && handle(msg as Request), 0),
    terminate: () => (open = false),
  };
  const handle = serve((r) => {
    if (open) w.onmessage?.({ data: r } as MessageEvent<Response>);
  });
  return w;
}

type Body<T> = T extends { id: number } ? Omit<T, 'id'> : never;

export class DocThread<Request extends { id: number }, Other = never> {
  protected worker: WorkerLike<Answer | Other> | null = null;
  private readonly calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private next = 1;
  /** What of the document the worker has (DocumentSnapshot). */
  docKey: string | null = null;
  stateVector: Uint8Array | null = null;
  private sent: { doc: SceneDoc; revision: number } | null = null;

  constructor(
    private readonly create: () => WorkerLike<Answer | Other>,
    /** A message that answers nothing. */
    private readonly other?: (r: Other) => void,
  ) {}

  private start(): WorkerLike<Answer | Other> {
    if (this.worker) return this.worker;
    const w = this.create();
    w.onmessage = (e) => this.onMessage(e.data);
    w.onerror = (e) => {
      e.preventDefault?.();
      this.stop(new Error(`A worker failed: ${e.message || 'unknown error'}`));
    };
    return (this.worker = w);
  }

  ask<T>(wish: Body<Request>, transfer: Transferable[] = []): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      try {
        this.start().postMessage({ ...wish, id }, transfer);
      } catch (e) {
        this.calls.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** Brings the worker the document as it is at `revision` (once for each). */
  send(doc: SceneDoc, revision: number): void {
    if (this.sent?.doc === doc && this.sent.revision === revision) return;
    this.sent = { doc, revision };
    const payload: DocPayload = new DocumentSnapshot(doc).payload(this);
    this.ask({ type: 'doc', doc: payload } as unknown as Body<Request>).catch(() => {
      // it goes whole the next time
      resetThreadDocument(this);
      this.sent = null;
    });
  }

  private onMessage(r: Answer | Other): void {
    if (typeof (r as Answer).ok !== 'boolean') return this.other?.(r as Other);
    const a = r as Answer;
    const call = this.calls.get(a.id);
    this.calls.delete(a.id);
    if (a.ok) call?.resolve(a.result);
    else call?.reject(new Error(a.error));
  }

  /** Stops the worker; it starts again with the next request. */
  stop(why = new Error('The worker was stopped')): void {
    if (this.worker) {
      this.worker.onmessage = this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = null;
    this.sent = null;
    resetThreadDocument(this);
    const calls = [...this.calls.values()];
    this.calls.clear();
    for (const c of calls) c.reject(why);
  }
}
