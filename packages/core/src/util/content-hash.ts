/*
 * A 128-bit hash of contents (MurmurHash3 x86_128 over 32-bit words): names what a picture was drawn
 * from, so that it can be found again. Fast, the same on every machine; not for secrets. Every piece is
 * preceded by its kind and length, so that pieces cannot run into each other.
 */

const C1 = 0x239b961b;
const C2 = 0xab0e9789;
const C3 = 0x38b34ae5;
const C4 = 0xa1e38b93;

const rotl = (x: number, r: number): number => (x << r) | (x >>> (32 - r));

const mix = (h: number): number => {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return h ^ (h >>> 16);
};

const hex = (v: number): string => (v >>> 0).toString(16).padStart(8, '0');

/** What `value` hashes: JSON values, arrays of numbers of every kind, and objects of these. */
export type Hashable = unknown;

export class ContentHash {
  private h1 = 0;
  private h2 = 0;
  private h3 = 0;
  private h4 = 0;
  private words = 0;
  /** Words waiting for a block of four. */
  private readonly rest = new Uint32Array(4);
  private waiting = 0;

  private block(k1: number, k2: number, k3: number, k4: number): void {
    let { h1, h2, h3, h4 } = this;
    h1 ^= Math.imul(rotl(Math.imul(k1, C1), 15), C2);
    h1 = (Math.imul(rotl(h1, 19) + h2, 5) + 0x561ccd1b) | 0;
    h2 ^= Math.imul(rotl(Math.imul(k2, C2), 16), C3);
    h2 = (Math.imul(rotl(h2, 17) + h3, 5) + 0x0bcaa747) | 0;
    h3 ^= Math.imul(rotl(Math.imul(k3, C3), 17), C4);
    h3 = (Math.imul(rotl(h3, 15) + h4, 5) + 0x96cd1c35) | 0;
    h4 ^= Math.imul(rotl(Math.imul(k4, C4), 18), C1);
    h4 = (Math.imul(rotl(h4, 13) + h1, 5) + 0x32ac3b17) | 0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
    this.h4 = h4;
  }

  /** Adds one 32-bit word. */
  word(v: number): this {
    this.words++;
    this.rest[this.waiting++] = v;
    if (this.waiting === 4) {
      this.waiting = 0;
      this.block(this.rest[0], this.rest[1], this.rest[2], this.rest[3]);
    }
    return this;
  }

  private bulk(w: Uint32Array): void {
    let i = 0;
    while (this.waiting && i < w.length) this.word(w[i++]);
    const end = i + ((w.length - i) & ~3);
    this.words += end - i;
    for (; i < end; i += 4) this.block(w[i], w[i + 1], w[i + 2], w[i + 3]);
    while (i < w.length) this.word(w[i++]);
  }

  /** Adds numbers with all their bits. */
  numbers(v: ArrayLike<number>): this {
    this.word(0x6e000000).word(v.length);
    const f = v instanceof Float64Array ? v : Float64Array.from(v);
    // 0 and -0 are one number
    if (f !== v) for (let i = 0; i < f.length; i++) f[i] += 0;
    this.bulk(new Uint32Array(f.buffer, f.byteOffset, f.length * 2));
    return this;
  }

  bytes(v: Uint8Array): this {
    this.word(0x62000000).word(v.byteLength);
    const whole = v.byteLength & ~3;
    const w =
      v.byteOffset % 4 === 0
        ? new Uint32Array(v.buffer, v.byteOffset, whole / 4)
        : new Uint32Array(v.slice(0, whole).buffer);
    this.bulk(w);
    let last = 0;
    for (let i = whole; i < v.byteLength; i++) last = (last << 8) | v[i];
    return this.word(last);
  }

  text(v: string): this {
    this.word(0x74000000).word(v.length);
    let i = 0;
    for (; i + 1 < v.length; i += 2) this.word(v.charCodeAt(i) | (v.charCodeAt(i + 1) << 16));
    if (i < v.length) this.word(v.charCodeAt(i));
    return this;
  }

  /**
   * Adds a value with all it holds, the keys of objects in order; `undefined` fields are as if they were
   * not there. `replace` may give another value for a string (the content of what it names).
   */
  value(v: Hashable, replace?: (s: string) => string | null): this {
    if (v === null || v === undefined) return this.word(0x30000000);
    switch (typeof v) {
      case 'number': {
        // a whole number and the same with a fraction part are told apart by their bits
        ONE[0] = v + 0;
        return this.word(0x31000000).word(ONE_BITS[0]).word(ONE_BITS[1]);
      }
      case 'string':
        return this.text(replace?.(v) ?? v);
      case 'boolean':
        return this.word(v ? 0x32000001 : 0x32000000);
      case 'object':
        break;
      default:
        return this.word(0x33000000);
    }
    if (v instanceof Uint8Array) return this.bytes(v);
    if (ArrayBuffer.isView(v)) return this.numbers(v as unknown as ArrayLike<number>);
    if (Array.isArray(v)) {
      if (v.length > 8 && typeof v[0] === 'number' && v.every((x) => typeof x === 'number'))
        return this.numbers(v as number[]);
      this.word(0x34000000).word(v.length);
      for (const x of v) this.value(x, replace);
      return this;
    }
    if (v instanceof Map) {
      this.word(0x35000000).word(v.size);
      for (const [k, x] of v) this.value(k, replace).value(x, replace);
      return this;
    }
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined && typeof o[k] !== 'function')
      .sort();
    this.word(0x36000000).word(keys.length);
    for (const k of keys) this.text(k).value(o[k], replace);
    return this;
  }

  /** The hash so far, 32 hexadecimal digits. */
  digest(): string {
    let { h1, h2, h3, h4 } = this;
    const [k1, k2, k3] = this.rest;
    if (this.waiting > 2) h3 ^= Math.imul(rotl(Math.imul(k3, C3), 17), C4);
    if (this.waiting > 1) h2 ^= Math.imul(rotl(Math.imul(k2, C2), 16), C3);
    if (this.waiting > 0) h1 ^= Math.imul(rotl(Math.imul(k1, C1), 15), C2);
    h1 ^= this.words;
    h2 ^= this.words;
    h3 ^= this.words;
    h4 ^= this.words;
    h1 = (h1 + h2 + h3 + h4) | 0;
    h2 = (h2 + h1) | 0;
    h3 = (h3 + h1) | 0;
    h4 = (h4 + h1) | 0;
    h1 = mix(h1);
    h2 = mix(h2);
    h3 = mix(h3);
    h4 = mix(h4);
    h1 = (h1 + h2 + h3 + h4) | 0;
    return hex(h1) + hex(h2 + h1) + hex(h3 + h1) + hex(h4 + h1);
  }
}

const ONE = new Float64Array(1);
const ONE_BITS = new Uint32Array(ONE.buffer);
