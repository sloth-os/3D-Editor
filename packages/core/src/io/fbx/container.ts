import { Unzlib } from 'fflate';
import { latin1 } from '../bytes';

/*
 * The container of an FBX file, binary (6.1 to 7.7, 32-bit records, 64-bit ones from 7.5) or text: a tree of named
 * records with values. The file comes from anywhere: every size in it is checked against the bytes there are before
 * anything is made of it, depth and number of records are bounded, and long lists of numbers stay packed until they
 * are read, when they may give no more than the file says.
 */

/** A file that cannot be read, with a sentence for whoever sent it. */
export class FbxError extends Error {}

export type FbxNumbers = Float64Array | Int32Array | Uint8Array;
export type FbxValue = number | string | Uint8Array | FbxArray;

export interface FbxNode {
  name: string;
  values: FbxValue[];
  children: FbxNode[];
}

export interface FbxFile {
  /** 7400 for FBX 7.4. */
  version: number;
  binary: boolean;
  nodes: FbxNode[];
}

/** Records inside records: real files have less than fifteen. */
const MAX_DEPTH = 40;
export const MAX_FBX_NODES = 4_000_000;
/** Numbers one list may hold, and all lists of a file together. */
const MAX_LIST = 120_000_000;
const MAX_NUMBERS = 400_000_000;
/** Deflate gives at most this many bytes for one. */
const MAX_DEFLATE_RATIO = 1032;
const INFLATE_STEP = 1 << 16;

const SIZES: Readonly<Record<string, number>> = { d: 8, f: 4, l: 8, i: 4, b: 1, c: 1 };

/** A list of numbers of a binary file, unpacked when it is read. */
export class FbxArray {
  constructor(
    readonly type: string,
    readonly length: number,
    private readonly packed: Uint8Array,
    private readonly deflated: boolean,
    private readonly little: boolean,
  ) {}

  /** The bytes of the numbers, as they stand in the file. */
  private bytes(): Uint8Array {
    const size = this.length * SIZES[this.type];
    if (!this.deflated) return this.packed;
    const out = new Uint8Array(size);
    let n = 0;
    try {
      const z = new Unzlib((part) => {
        const fits = part.length > size - n ? part.subarray(0, size - n) : part;
        out.set(fits, n);
        n += fits.length;
      });
      const step = Math.max(1024, Math.min(INFLATE_STEP, size));
      for (let i = 0; i < this.packed.length && n < size; i += step)
        z.push(this.packed.subarray(i, i + step), i + step >= this.packed.length);
    } catch {
      throw new FbxError('The file is damaged: a packed list of numbers cannot be unpacked');
    }
    if (n < size) throw new FbxError('The file is damaged: a packed list of numbers is shorter than it says');
    return out;
  }

  read(): FbxNumbers {
    const b = this.bytes();
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const [n, le] = [this.length, this.little];
    switch (this.type) {
      case 'i': {
        const out = new Int32Array(n);
        for (let i = 0; i < n; i++) out[i] = v.getInt32(4 * i, le);
        return out;
      }
      case 'd': {
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) out[i] = v.getFloat64(8 * i, le);
        return out;
      }
      case 'f': {
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) out[i] = v.getFloat32(4 * i, le);
        return out;
      }
      case 'l': {
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) out[i] = long(v, 8 * i, le);
        return out;
      }
      default:
        return b.slice(0, n);
    }
  }

  /** The 32 bits of every number (weights of tangents are packed into the bits of a float). */
  bits(): Uint32Array {
    const b = this.bytes();
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out = new Uint32Array(SIZES[this.type] === 4 ? this.length : 0);
    for (let i = 0; i < out.length; i++) out[i] = v.getUint32(4 * i, this.little);
    return out;
  }
}

/** A 64-bit integer as a number: exact up to 2⁵³, which times and counts stay below. */
const long = (v: DataView, at: number, le: boolean): number =>
  v.getInt32(at + (le ? 4 : 0), le) * 4294967296 + v.getUint32(at + (le ? 0 : 4), le);

const MAGIC = 'Kaydara FBX Binary';

/** Whether these are the first bytes of an FBX file, binary or text. */
export function looksLikeFbx(data: Uint8Array): boolean {
  const start = latin1(data, 0, Math.min(data.length, 4096));
  if (start.startsWith(MAGIC)) return true;
  return (
    /^(?:ï»¿)?\s*;\s*FBX\s+\d+\.\d+/.test(start) || /^\s*(?:;[^\n]*\n\s*)*FBXHeaderExtension\s*:/.test(start)
  );
}

/** `most`: more records than this are refused. */
export function parseFbx(data: Uint8Array, most = MAX_FBX_NODES): FbxFile {
  if (latin1(data, 0, MAGIC.length) === MAGIC) return parseBinary(data, most);
  if (!looksLikeFbx(data)) throw new FbxError('This is no FBX file');
  return new TextParser(data, most).file();
}

function supported(version: number): void {
  if (version >= 6000 && version < 8000) return;
  if (version < 1000 || version > 9999) throw new FbxError(CUT);
  const said = `${Math.floor(version / 1000)}.${Math.floor((version % 1000) / 100)}`;
  throw new FbxError(
    `The file is of FBX version ${said}; versions 6.1 to 7.7 are read. Save it as FBX 2011 or later`,
  );
}

// ---------------------------------------------------------------- binary

const CUT = 'The file is cut off or damaged';

function parseBinary(data: Uint8Array, most: number): FbxFile {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 27) throw new FbxError(CUT);
  const le = data[22] !== 1;
  const version = view.getUint32(23, le);
  supported(version);
  const wide = version >= 7500;
  const header = wide ? 25 : 13;
  let count = 0;
  let numbers = 0;
  const size = (at: number): number => {
    if (!wide) return view.getUint32(at, le);
    const v = long(view, at, le);
    return v < 0 ? Infinity : v;
  };

  const value = (at: number, end: number): { value: FbxValue; next: number } => {
    const type = String.fromCharCode(data[at++]);
    const need = (n: number) => {
      if (at + n > end) throw new FbxError(CUT);
    };
    switch (type) {
      case 'C':
      case 'B':
      case 'Z':
        need(1);
        // a truth value, or a letter as the keys of versions before 7 have
        return { value: data[at] > 32 ? String.fromCharCode(data[at]) : data[at], next: at + 1 };
      case 'Y':
        need(2);
        return { value: view.getInt16(at, le), next: at + 2 };
      case 'I':
        need(4);
        return { value: view.getInt32(at, le), next: at + 4 };
      case 'F':
        need(4);
        return { value: view.getFloat32(at, le), next: at + 4 };
      case 'D':
        need(8);
        return { value: view.getFloat64(at, le), next: at + 8 };
      case 'L': {
        need(8);
        const v = long(view, at, le);
        // (ids beyond 2⁵³ are told apart by their text)
        return { value: Number.isSafeInteger(v) ? v : String(view.getBigInt64(at, le)), next: at + 8 };
      }
      case 'S':
      case 'R': {
        need(4);
        const n = view.getUint32(at, le);
        at += 4;
        need(n);
        const bytes = data.subarray(at, at + n);
        return { value: type === 'S' ? text(bytes) : bytes, next: at + n };
      }
      default: {
        const each = SIZES[type];
        if (!each) throw new FbxError(`${CUT}: a value of unknown kind`);
        need(12);
        const n = view.getUint32(at, le);
        const encoding = view.getUint32(at + 4, le);
        const packed = view.getUint32(at + 8, le);
        at += 12;
        const long = encoding ? packed : n * each;
        need(long);
        if (encoding && n * each > (packed + 64) * MAX_DEFLATE_RATIO)
          throw new FbxError(`${CUT}: a list says it holds more than its bytes can`);
        numbers += n;
        if (n > MAX_LIST || numbers > MAX_NUMBERS)
          throw new FbxError('The file holds more numbers than fit here: reduce its meshes or its animation');
        const list = new FbxArray(type, n, data.subarray(at, at + long), encoding !== 0, le);
        return { value: list, next: at + long };
      }
    }
  };

  /** The record at `at`; null for the empty one that ends a list. */
  const record = (at: number, end: number, depth: number): { node: FbxNode; next: number } | null => {
    if (at + header > end) throw new FbxError(CUT);
    const [step, name] = [wide ? 8 : 4, header - 1];
    const stop = size(at);
    if (stop === 0) return null;
    const values = size(at + step);
    const listed = size(at + 2 * step);
    const n = data[at + name];
    let p = at + header + n;
    if (stop > end || stop < p || p + listed > stop || values > listed) throw new FbxError(CUT);
    if (++count > most) throw new FbxError('The file has too many parts to be read');
    if (depth > MAX_DEPTH) throw new FbxError(`${CUT}: its parts are nested too deeply`);
    const node: FbxNode = { name: latin1(data, at + header, p), values: [], children: [] };
    const after = p + listed;
    for (let i = 0; i < values && p < after; i++) {
      const v = value(p, after);
      node.values.push(v.value);
      p = v.next;
    }
    p = after;
    while (p < stop) {
      const child = record(p, stop, depth + 1);
      if (!child) break;
      node.children.push(child.node);
      p = child.next;
    }
    return { node, next: stop };
  };

  const nodes: FbxNode[] = [];
  let at = 27;
  while (at + header <= data.length) {
    const r = record(at, data.length, 0);
    if (!r) break;
    nodes.push(r.node);
    at = r.next;
  }
  if (!nodes.length) throw new FbxError('The file holds nothing');
  if (!nodes.some((n) => n.name === 'Objects') && at >= data.length) throw new FbxError(CUT);
  return { version, binary: true, nodes };
}

const strict = new TextDecoder('utf-8', { fatal: true });

/** Text of a file: UTF-8, or what older programs wrote in the letters of one country. */
function text(bytes: Uint8Array): string {
  if (bytes.length < 64) {
    let plain = true;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] > 126) plain = false;
    if (plain) return String.fromCharCode(...bytes);
  }
  try {
    return strict.decode(bytes);
  } catch {
    return latin1(bytes);
  }
}

// ---------------------------------------------------------------- text

const [QUOTE, COMMA, COLON, OPEN, CLOSE, STAR, SEMI, NL] = [34, 44, 58, 123, 125, 42, 59, 10];
const isBlank = (c: number): boolean => c === 32 || c === 9 || c === 13 || c === 10 || c === 0;
const ends = (c: number): boolean =>
  isBlank(c) || c === COMMA || c === OPEN || c === CLOSE || c === SEMI || c === QUOTE;

/** Numbers as they come: a list that grows without boxing them. */
class Numbers {
  private list = new Float64Array(16);
  length = 0;
  push(v: number): void {
    if (this.length === this.list.length) {
      const more = new Float64Array(this.list.length * 2);
      more.set(this.list);
      this.list = more;
    }
    this.list[this.length++] = v;
  }
  done(): Float64Array {
    return this.list.slice(0, this.length);
  }
}

/** Numbers of a text file, with the face of the binary ones. */
class FbxTextArray extends FbxArray {
  constructor(private readonly numbers: Float64Array) {
    super('d', numbers.length, new Uint8Array(0), false, true);
  }
  override read(): FbxNumbers {
    return this.numbers;
  }
  override bits(): Uint32Array {
    // (text files have the bits as a whole number)
    const out = new Uint32Array(Float32Array.from(this.numbers).buffer);
    this.numbers.forEach((v, i) => {
      if (v >= 1 && Number.isInteger(v)) out[i] = v;
    });
    return out;
  }
}

class TextParser {
  private at = 0;
  private count = 0;
  constructor(
    private readonly data: Uint8Array,
    private readonly most: number,
  ) {
    if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) this.at = 3;
  }

  file(): FbxFile {
    const nodes = this.records(0);
    const start = /;\s*FBX\s+(\d+)\.(\d+)/.exec(latin1(this.data, 0, 1024));
    const said = nodes
      .find((n) => n.name === 'FBXHeaderExtension')
      ?.children.find((n) => n.name === 'FBXVersion')?.values[0];
    const version =
      typeof said === 'number' ? said : start ? Number(start[1]) * 1000 + Number(start[2]) * 100 : 0;
    supported(version);
    if (!nodes.some((n) => n.name === 'Objects')) throw new FbxError(CUT);
    return { version, binary: false, nodes };
  }

  /** The next byte that is no blank and no comment, or -1. */
  private next(): number {
    const { data } = this;
    for (;;) {
      while (this.at < data.length && isBlank(data[this.at])) this.at++;
      if (this.at >= data.length) return -1;
      if (data[this.at] !== SEMI) return data[this.at];
      while (this.at < data.length && data[this.at] !== NL) this.at++;
    }
  }

  /** `Name:` at this place: its end, or -1. */
  private nameEnd(): number {
    const { data } = this;
    let i = this.at;
    while (i < data.length && !ends(data[i]) && data[i] !== COLON) i++;
    return i > this.at && data[i] === COLON ? i : -1;
  }

  private records(depth: number): FbxNode[] {
    const out: FbxNode[] = [];
    if (depth > MAX_DEPTH) throw new FbxError(`${CUT}: its parts are nested too deeply`);
    for (;;) {
      const c = this.next();
      if (c === -1) {
        if (depth) throw new FbxError(CUT);
        return out;
      }
      if (c === CLOSE) {
        if (!depth) throw new FbxError(`${CUT}: a bracket too many`);
        this.at++;
        return out;
      }
      const end = this.nameEnd();
      if (end < 0) throw new FbxError(`${CUT}: near byte ${this.at} no name of a part is found`);
      if (++this.count > this.most) throw new FbxError('The file has too many parts to be read');
      const node: FbxNode = { name: latin1(this.data, this.at, end), values: [], children: [] };
      this.at = end + 1;
      this.values(node);
      if (this.next() === OPEN) {
        this.at++;
        node.children = this.records(depth + 1);
        // `Vertices: *24 { a: 1,2,… }` is a list of numbers
        const [a] = node.children;
        if (typeof node.values[0] === 'string' && node.values[0].startsWith('*'))
          node.values = a?.name === 'a' && a.values[0] instanceof FbxArray ? a.values : [asArray(a)];
        if (node.values[0] instanceof FbxArray && a?.name === 'a') node.children = [];
      }
      out.push(node);
    }
  }

  private values(node: FbxNode): void {
    const { data } = this;
    let numbers: Numbers | null = null;
    /** A value stood before: what follows needs a comma. */
    let after = false;
    for (;;) {
      const c = this.next();
      if (c === -1 || c === OPEN || c === CLOSE) break;
      if (c === COMMA) {
        this.at++;
        after = false;
        continue;
      }
      if (after) break;
      if (this.nameEnd() >= 0) break;
      if (c === QUOTE) {
        const start = ++this.at;
        while (this.at < data.length && data[this.at] !== QUOTE) this.at++;
        if (this.at >= data.length) throw new FbxError(CUT);
        if (numbers) node.values.push(...numbers.done());
        numbers = null;
        node.values.push(
          text(data.subarray(start, this.at++))
            .replace(/&quot;/g, '"')
            .replace(/&lf;/g, '\n')
            .replace(/&cr;/g, '\r'),
        );
      } else {
        const start = this.at;
        while (this.at < data.length && !ends(data[this.at])) this.at++;
        if (this.at === start) throw new FbxError(CUT);
        const word = latin1(data, start, Math.min(this.at, start + 64));
        const v = c === STAR ? NaN : Number(word);
        if (Number.isNaN(v) && !/^[-+]?(nan|inf|\d\.#)/i.test(word)) {
          if (numbers) node.values.push(...numbers.done());
          numbers = null;
          node.values.push(word);
        } else if (Math.abs(v) > Number.MAX_SAFE_INTEGER && /^-?\d+$/.test(word)) node.values.push(word);
        else {
          const known = Number.isFinite(v) ? v : 0;
          if (numbers) numbers.push(known);
          else {
            node.values.push(known);
            // a long list goes on as numbers alone
            if (node.values.length === 33 && node.values.every((x) => typeof x === 'number')) {
              numbers = new Numbers();
              for (const x of node.values as number[]) numbers.push(x);
              node.values = [];
            }
          }
        }
      }
      after = true;
    }
    if (numbers) node.values = [new FbxTextArray(numbers.done())];
    else if (node.name === 'a') node.values = [asArray(node)];
  }
}

const asArray = (n: FbxNode | undefined): FbxArray =>
  new FbxTextArray(Float64Array.from(n?.values.filter((v): v is number => typeof v === 'number') ?? []));

// ---------------------------------------------------------------- reading a tree

export const childOf = (n: FbxNode | undefined, name: string): FbxNode | undefined =>
  n?.children.find((c) => c.name === name);

export const childrenOf = (n: FbxNode | undefined, name: string): FbxNode[] =>
  n?.children.filter((c) => c.name === name) ?? [];

/** The numbers of a record: a packed list, or values one by one as versions before 7 write them. */
export function numbersOf(n: FbxNode | undefined): FbxNumbers {
  if (!n) return new Float64Array(0);
  const [a] = n.values;
  if (a instanceof FbxArray) return a.read();
  return Float64Array.from(n.values.filter((v): v is number => typeof v === 'number'));
}

/** How many numbers a record holds, without unpacking them. */
export const countOf = (n: FbxNode | undefined): number =>
  !n
    ? 0
    : n.values[0] instanceof FbxArray
      ? n.values[0].length
      : n.values.reduce<number>((k, v) => k + (typeof v === 'number' ? 1 : 0), 0);

export const textOf = (n: FbxNode | undefined, i = 0): string => {
  const v = n?.values[i];
  return typeof v === 'string' ? v : '';
};

export const numberOf = (n: FbxNode | undefined, fallback = 0): number => {
  const v = n?.values[0];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
};
