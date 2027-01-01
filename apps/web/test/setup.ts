import 'fake-indexeddb/auto';
import { afterAll, vi } from 'vitest';

// happy-dom lacks a few browser APIs used by the editor
if (!('matchMedia' in globalThis)) {
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
}
(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = 'test';

// panels load when they are first shown: what a file's last test began to load comes to its end before
// the environment goes, or its next import would fail there and with it the whole run
afterAll(() => vi.dynamicImportSettled());
