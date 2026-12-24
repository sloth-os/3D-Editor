import { expect } from 'vitest';
import type { MeshData } from '../src/index';

/** Every face names vertices the mesh has, and every place is a number. */
export function validateMesh(m: MeshData): void {
  const n = m.positions.length / 3;
  expect(m.positions.every(Number.isFinite)).toBe(true);
  expect(m.faces.every((f) => f.every((v) => v >= 0 && v < n))).toBe(true);
}
