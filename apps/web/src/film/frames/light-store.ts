import { lightFromBytes, lightToBytes, type KeptLight, type LightHead } from '@3d-editor/core';
import { IdbThumbnailCache, type ThumbnailCache } from '../../assets/thumbnails/cache';

/*
 * The light of the shots' pictures the preview has drawn, kept in the browser (docs/film-export.md, "Pictures that
 * are kept"): a change of a look alone is laid over it, also after a reload. The frame workers share it.
 */

export interface LightStore {
  get(key: string): Promise<KeptLight | null>;
  put(key: string, light: KeptLight): Promise<void>;
}

export const LIGHT_DB = '3d-editor-film-light';
/** Most bytes kept, for all projects of the browser: some 400 pictures of 1280 × 720. */
const MOST_BYTES = 512 * 1024 * 1024;
const MOST_ENTRIES = 4000;

async function through(bytes: Uint8Array, by: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(by);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A light as bytes: how long its head is, the head, and its packed body. */
export async function packLight(light: KeptLight): Promise<Uint8Array> {
  const { head, body } = lightToBytes(light);
  const text = new TextEncoder().encode(JSON.stringify(head));
  const packed = await through(body, new CompressionStream('deflate-raw'));
  const out = new Uint8Array(4 + text.length + packed.length);
  new DataView(out.buffer).setUint32(0, text.length);
  out.set(text, 4);
  out.set(packed, 4 + text.length);
  return out;
}

export async function unpackLight(bytes: Uint8Array): Promise<KeptLight> {
  const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n))) as LightHead;
  return lightFromBytes(head, await through(bytes.subarray(4 + n), new DecompressionStream('deflate-raw')));
}

/** Lights kept as packed bytes in a cache; one that cannot be read is drawn again. */
export function lightStore(cache: Pick<ThumbnailCache, 'get' | 'put'>): LightStore {
  return {
    async get(key) {
      try {
        const bytes = await cache.get(key);
        return bytes && (await unpackLight(bytes));
      } catch {
        return null;
      }
    },
    async put(key, light) {
      try {
        await cache.put(key, await packLight(light));
      } catch {
        // (a full disk: the picture is drawn again next time)
      }
    },
  };
}

/**
 * The store of this browser, null where it has none. `build` names the code that draws: another one may draw
 * otherwise, and what it kept is dropped.
 */
export function openLightStore(build: string): LightStore | null {
  if (typeof indexedDB === 'undefined' || typeof CompressionStream === 'undefined') return null;
  return lightStore(
    new IdbThumbnailCache({ name: LIGHT_DB, build, maxBytes: MOST_BYTES, maxEntries: MOST_ENTRIES }),
  );
}
