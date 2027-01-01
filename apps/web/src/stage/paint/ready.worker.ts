/// <reference lib="webworker" />
import { beginPaint, type MeshData, type PaintRecord, type Vec3 } from '@3d-editor/core';

/* Unwraps a mesh for its painting beside the page: it takes seconds for a head or a coat. */

export interface ReadyRequest {
  mesh: MeshData;
  scale: Vec3;
  size: number;
}
export type ReadyAnswer = { record: PaintRecord } | { error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (e: MessageEvent<ReadyRequest>) => {
  const { mesh, scale, size } = e.data;
  let answer: ReadyAnswer;
  try {
    answer = { record: beginPaint(mesh, scale, size) };
  } catch (err) {
    answer = { error: err instanceof Error ? err.message : String(err) };
  }
  scope.postMessage(answer);
};
