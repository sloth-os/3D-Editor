import { strFromU8 } from 'fflate';

/*
 * The directory at the end of a project file (file.ts), for who only wants to know how large its document is.
 */

/** The entry of a project file with the document. */
export const DOCUMENT_ENTRY = 'document.ybin';

/** The most bytes from the end of a project file its directory begins in: three entries, no comments. */
export const DIRECTORY_BYTES = 1024;

/** How large the document of a project file is, read from the end of the file; 0 when it does not say. */
export function documentBytes(tail: Uint8Array): number {
  const v = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let i = 0; i + 46 <= tail.length; i++) {
    if (v.getUint32(i, true) !== 0x02014b50) continue;
    const length = v.getUint16(i + 28, true);
    if (strFromU8(tail.subarray(i + 46, i + 46 + length)) === DOCUMENT_ENTRY)
      return v.getUint32(i + 24, true);
  }
  return 0;
}
