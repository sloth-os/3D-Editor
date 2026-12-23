import { FontError, type OutlineSource, type Pen } from './pen';

/* The outlines of an OpenType font's CFF table: Type 2 charstrings, with subroutines and CID fonts. */

/** Operators and numbers one letter may run through, and how deep its subroutines may call. */
const MAX_STEPS = 200_000;
const MAX_CALLS = 10;

interface Index {
  count: number;
  /** Bytes of entry `i`. */
  get(i: number): Uint8Array;
  end: number;
}

function readIndex(t: DataView, at: number): Index {
  const count = t.getUint16(at);
  if (!count) return { count: 0, get: () => new Uint8Array(0), end: at + 2 };
  const size = t.getUint8(at + 2);
  if (size < 1 || size > 4) throw new FontError('its outlines are damaged');
  const offset = (i: number): number => {
    let v = 0;
    for (let k = 0; k < size; k++) v = v * 256 + t.getUint8(at + 3 + i * size + k);
    return v;
  };
  const base = at + 3 + (count + 1) * size - 1;
  return {
    count,
    get: (i) => {
      const [a, b] = [offset(i), offset(i + 1)];
      if (a < 1 || b < a || base + b > t.byteLength) throw new FontError('its outlines are damaged');
      return new Uint8Array(t.buffer, t.byteOffset + base + a, b - a);
    },
    end: base + offset(count),
  };
}

/** The numbers of a dictionary by operator (12 x as 1200 + x). */
function readDict(b: Uint8Array): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let stack: number[] = [];
  for (let i = 0; i < b.length;) {
    const v = b[i++];
    if (v <= 21) {
      out.set(v === 12 ? 1200 + b[i++] : v, stack);
      stack = [];
    } else if (v === 28) {
      stack.push((((b[i] << 8) | b[i + 1]) << 16) >> 16);
      i += 2;
    } else if (v === 29) {
      stack.push((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
      i += 4;
    } else if (v === 30) {
      let s = '';
      for (let end = false; !end && i < b.length && s.length < 40;) {
        const x = b[i++];
        for (const n of [x >> 4, x & 15]) {
          if (n === 15) {
            end = true;
            break;
          }
          s += n < 10 ? n : n === 10 ? '.' : n === 11 ? 'E' : n === 12 ? 'E-' : n === 14 ? '-' : '';
        }
      }
      stack.push(Number(s) || 0);
    } else if (v >= 32 && v <= 246) stack.push(v - 139);
    else if (v >= 247 && v <= 250) stack.push((v - 247) * 256 + b[i++] + 108);
    else if (v >= 251 && v <= 254) stack.push(-(v - 251) * 256 - b[i++] - 108);
    if (stack.length > 513) throw new FontError('its outlines are damaged');
  }
  return out;
}

const bias = (n: number): number => (n < 1240 ? 107 : n < 33900 ? 1131 : 32768);

export function cffOutlines(t: DataView): OutlineSource {
  const names = readIndex(t, t.getUint8(2));
  const tops = readIndex(t, names.end);
  const strings = readIndex(t, tops.end);
  const globals = readIndex(t, strings.end);
  const top = readDict(tops.get(0));
  const chars = readIndex(t, top.get(17)?.[0] ?? 0);

  const bytes = (at: number, n: number): Uint8Array => {
    if (at < 0 || n < 0 || at + n > t.byteLength) throw new FontError('its outlines are damaged');
    return new Uint8Array(t.buffer, t.byteOffset + at, n);
  };
  const localsOf = (dict: Map<number, number[]>): Index | null => {
    const p = dict.get(18);
    if (!p || p.length < 2) return null;
    const subs = readDict(bytes(p[1], p[0])).get(19)?.[0];
    return subs ? readIndex(t, p[1] + subs) : null;
  };
  let locals: (glyph: number) => Index | null;
  const fdArray = top.get(1236)?.[0];
  const fdSelect = top.get(1237)?.[0];
  if (fdArray && fdSelect) {
    const list = readIndex(t, fdArray);
    const subs = Array.from({ length: Math.min(256, list.count) }, (_, i) => localsOf(readDict(list.get(i))));
    const format = t.getUint8(fdSelect);
    locals = (g) => {
      if (format === 0) return subs[t.getUint8(fdSelect + 1 + g)] ?? null;
      let [lo, hi] = [0, t.getUint16(fdSelect + 1) - 1];
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (t.getUint16(fdSelect + 3 + mid * 3) <= g) lo = mid;
        else hi = mid - 1;
      }
      return subs[t.getUint8(fdSelect + 5 + lo * 3)] ?? null;
    };
  } else {
    const one = localsOf(top);
    locals = () => one;
  }
  return (glyph, pen) => {
    if (glyph < chars.count) runCharstring(chars.get(glyph), globals, locals(glyph), pen);
  };
}

function runCharstring(code: Uint8Array, globals: Index, locals: Index | null, pen: Pen): void {
  const st: number[] = [];
  const store: number[] = [];
  let [x, y] = [0, 0];
  let hints = 0;
  let steps = 0;
  let open = false;
  /** Whether the width before the first operator is out of the way. */
  let started = false;

  const line = (dx: number, dy: number): void => pen.line((x += dx), (y += dy));
  const curve = (a: number, b: number, c: number, d: number, e: number, f: number): void => {
    const [x1, y1] = [x + a, y + b];
    const [x2, y2] = [x1 + c, y1 + d];
    x = x2 + e;
    y = y2 + f;
    pen.cubic(x1, y1, x2, y2, x, y);
  };
  const width = (n: number): void => {
    if (!started && st.length > n) st.shift();
    started = true;
  };
  const stems = (): void => {
    if (!started && st.length % 2) st.shift();
    started = true;
    hints += st.length >> 1;
    st.length = 0;
  };
  const move = (dx: number, dy: number): void => {
    if (open) pen.close();
    open = true;
    pen.move((x += dx), (y += dy));
    st.length = 0;
  };

  const run = (b: Uint8Array, depth: number): boolean => {
    if (depth > MAX_CALLS) throw new FontError('one of its letters calls itself');
    for (let i = 0; i < b.length;) {
      if (++steps > MAX_STEPS) throw new FontError('one of its letters never ends');
      const v = b[i++];
      if (v >= 32 || v === 28) {
        if (v === 28) {
          st.push((((b[i] << 8) | b[i + 1]) << 16) >> 16);
          i += 2;
        } else if (v <= 246) st.push(v - 139);
        else if (v <= 250) st.push((v - 247) * 256 + b[i++] + 108);
        else if (v <= 254) st.push(-(v - 251) * 256 - b[i++] - 108);
        else {
          st.push(((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) / 65536);
          i += 4;
        }
        if (st.length > 513) throw new FontError('one of its letters is damaged');
        continue;
      }
      switch (v) {
        case 1:
        case 3:
        case 18:
        case 23:
          stems();
          break;
        case 19:
        case 20:
          stems();
          i += (hints + 7) >> 3;
          break;
        case 21:
          width(2);
          move(st[0] ?? 0, st[1] ?? 0);
          break;
        case 22:
          width(1);
          move(st[0] ?? 0, 0);
          break;
        case 4:
          width(1);
          move(0, st[0] ?? 0);
          break;
        case 5:
          for (let k = 0; k + 1 < st.length; k += 2) line(st[k], st[k + 1]);
          st.length = 0;
          break;
        case 6:
        case 7:
          for (let k = 0; k < st.length; k++)
            if ((v === 6) === (k % 2 === 0)) line(st[k], 0);
            else line(0, st[k]);
          st.length = 0;
          break;
        case 8:
        case 24: {
          let k = 0;
          for (; k + 5 < st.length; k += 6)
            curve(st[k], st[k + 1], st[k + 2], st[k + 3], st[k + 4], st[k + 5]);
          if (v === 24 && k + 1 < st.length) line(st[k], st[k + 1]);
          st.length = 0;
          break;
        }
        case 25: {
          let k = 0;
          for (; k + 7 < st.length; k += 2) line(st[k], st[k + 1]);
          if (k + 5 < st.length) curve(st[k], st[k + 1], st[k + 2], st[k + 3], st[k + 4], st[k + 5]);
          st.length = 0;
          break;
        }
        case 26: {
          let k = st.length % 4 ? 1 : 0;
          let dx = k ? st[0] : 0;
          for (; k + 3 < st.length; k += 4) {
            curve(dx, st[k], st[k + 1], st[k + 2], 0, st[k + 3]);
            dx = 0;
          }
          st.length = 0;
          break;
        }
        case 27: {
          let k = st.length % 4 ? 1 : 0;
          let dy = k ? st[0] : 0;
          for (; k + 3 < st.length; k += 4) {
            curve(st[k], dy, st[k + 1], st[k + 2], st[k + 3], 0);
            dy = 0;
          }
          st.length = 0;
          break;
        }
        case 30:
        case 31: {
          let across = v === 31;
          for (let k = 0; k + 3 < st.length; k += 4) {
            const last = st.length - k === 5 ? st[k + 4] : 0;
            if (across) curve(st[k], 0, st[k + 1], st[k + 2], last, st[k + 3]);
            else curve(0, st[k], st[k + 1], st[k + 2], st[k + 3], last);
            across = !across;
          }
          st.length = 0;
          break;
        }
        case 10:
        case 29: {
          const from = v === 29 ? globals : locals;
          const n = (st.pop() ?? 0) + bias(from?.count ?? 0);
          if (!from || !(n >= 0 && n < from.count)) throw new FontError('one of its letters is damaged');
          if (run(from.get(n), depth + 1)) return true;
          break;
        }
        case 11:
          return false;
        case 14:
          if (open) pen.close();
          return true;
        case 12:
          escape(b[i++]);
          break;
        default:
          st.length = 0;
      }
    }
    return false;
  };

  const escape = (op: number): void => {
    const pop = (): number => st.pop() ?? 0;
    switch (op) {
      case 35:
        curve(st[0], st[1], st[2], st[3], st[4], st[5]);
        curve(st[6], st[7], st[8], st[9], st[10], st[11]);
        st.length = 0;
        return;
      case 34:
        curve(st[0], 0, st[1], st[2], st[3], 0);
        curve(st[4], 0, st[5], -st[2], st[6], 0);
        st.length = 0;
        return;
      case 36: {
        const back = -(st[1] + st[3] + st[7]);
        curve(st[0], st[1], st[2], st[3], st[4], 0);
        curve(st[5], 0, st[6], st[7], st[8], back);
        st.length = 0;
        return;
      }
      case 37: {
        const dx = st[0] + st[2] + st[4] + st[6] + st[8];
        const dy = st[1] + st[3] + st[5] + st[7] + st[9];
        const flat = Math.abs(dx) > Math.abs(dy);
        curve(st[0], st[1], st[2], st[3], st[4], st[5]);
        curve(st[6], st[7], st[8], st[9], flat ? st[10] : -dx, flat ? -dy : st[10]);
        st.length = 0;
        return;
      }
      // sums, seldom used
      case 9:
        st.push(Math.abs(pop()));
        return;
      case 10:
        st.push(pop() + pop());
        return;
      case 11: {
        const b = pop();
        st.push(pop() - b);
        return;
      }
      case 12: {
        const b = pop();
        st.push(pop() / (b || 1));
        return;
      }
      case 14:
        st.push(-pop());
        return;
      case 18:
        pop();
        return;
      case 20: {
        const at = pop();
        const value = pop();
        if (at >= 0 && at < 32) store[at] = value;
        return;
      }
      case 21:
        st.push(store[pop()] ?? 0);
        return;
      case 24:
        st.push(pop() * pop());
        return;
      case 27: {
        const a = pop();
        st.push(a, a);
        return;
      }
      case 28: {
        const [b, a] = [pop(), pop()];
        st.push(b, a);
        return;
      }
      default:
        st.length = 0;
    }
  };
  run(code, 0);
}
