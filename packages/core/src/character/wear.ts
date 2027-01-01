import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { SIDES, sideSign } from '../desk/characters/rig';
import { ShapeField } from './field';
import { chance, ease, Scalp, type HairHold, type HatRoom } from './hair-lock';
import { outsideHead } from './clothes';
import { loftOf, massOf, type BodyShape } from './shape';
import { CLOTHES_SLOT, type ClothesItem } from './spec';
import { surfaceOf, type Surface } from './surface';
import { addButton, addGrid, addPanel, addStrip, Drape, evenLine } from './trims';

/*
 * What is worn over the clothes and on the head: scarves, capes, aprons, bags, hats, glasses. Each is a
 * surface of its own whose vertices say what they hang on: a chain of bones, else the bone given with it
 * or the body under it.
 */

export interface Worn {
  surface: Surface;
  /** What swings with chains (character/chains.ts); the rest hangs on `bone`, or goes with the body under it. */
  holds: HairHold[];
  bone: 'head' | 'chest' | null;
  /** Bones whose share of the cloth below is taken over from `bone`: the cape rises with a shoulder. */
  lies?: readonly string[];
  colors?: number[];
}

const MAIN = 0;
const TRIM = 1;
const SECOND = 2;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const add = (a: Readonly<Vec3>, b: Readonly<Vec3>, k: number): Vec3 => [
  a[0] + b[0] * k,
  a[1] + b[1] * k,
  a[2] + b[2] * k,
];
const sub = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** The body as things lie on it: its outermost clothes, else its skin. */
export function outline(
  shape: BodyShape,
  worn: readonly { field: ShapeField; trunk?: ShapeField }[],
  cell: number,
): Drape {
  if (worn.length) {
    const f = new ShapeField();
    const trunk = new ShapeField();
    const put = (to: ShapeField, from: ShapeField) => {
      const { min, max } = from.bounds(0);
      to.add({ value: from.value, min, max }, 0);
    };
    for (const g of worn) {
      put(f, g.field);
      put(trunk, g.trunk ?? g.field);
    }
    return new Drape(f, cell, trunk);
  }
  const trunk = new ShapeField().add(loftOf(shape.torso), 0);
  if (shape.belly) trunk.add(massOf(shape.belly), shape.belly.k);
  for (const S of SIDES) trunk.add(loftOf(shape.slope[S]), shape.seam.neck);
  const f = new ShapeField().add(loftOf(shape.torso), 0);
  if (shape.belly) f.add(massOf(shape.belly), shape.belly.k);
  for (const S of SIDES) f.add(loftOf(shape.slope[S]), shape.seam.neck);
  for (const S of SIDES) f.add(loftOf(shape.arm[S]), shape.seam.arm);
  return new Drape(f, cell, trunk);
}

// ------------------------------------------------------------------ scarf

/** A long cloth along a line, thick and soft, with folds along it; `turn` 0…1 along it gives the way it faces. */
function ribbon(
  w: Worn,
  line: readonly { p: Vec3; up: Vec3 }[],
  closed: boolean,
  o: {
    wide: (t: number) => number;
    thick: number;
    folds: number;
    phase: number;
    mat: (t: number) => number;
    hold: (t: number) => HairHold;
  },
): void {
  const n = line.length - 1;
  const section: [number, number][] = [];
  const across = 9;
  for (let j = 0; j < across; j++) {
    section.push([-Math.cos((Math.PI * j) / (across - 1)), 1]);
  }
  for (let j = across - 2; j > 0; j -= 2) section.push([-Math.cos((Math.PI * j) / (across - 1)), -1]);
  const rows = line.map(({ p, up }, i) => {
    const t = i / n;
    const [a, b] = closed ? [(i + n - 1) % n, (i + 1) % n] : [Math.max(0, i - 1), Math.min(n, i + 1)];
    const dir = normalize3(sub(line[b].p, line[a].p));
    const side = normalize3(cross3(dir, up));
    const out = cross3(side, dir);
    const width = o.wide(t);
    return section.map(([x, y]): Vec3 => {
      const round = Math.sqrt(Math.max(0, 1 - 0.97 * x ** 4));
      const fold = 1 + 0.28 * Math.cos(o.folds * Math.PI * x + o.phase + 1.5 * Math.sin(2 * Math.PI * t));
      const h = y > 0 ? 0.5 * o.thick * round * fold : -0.5 * o.thick * round;
      return add(add(p, side, x * width), out, h);
    });
  });
  addGrid(w.surface, rows, (i) => o.mat((i + 0.5) / n), true, !closed);
  for (let i = 0; i <= n; i++) for (let j = 0; j < section.length; j++) w.holds.push(o.hold(i / n));
}

function scarf(shape: BodyShape, d: Drape): Worn {
  const w: Worn = { surface: surfaceOf([], []), holds: [], bone: null };
  const { h } = shape;
  const m = shape.skeleton.marks;
  const neck = shape.neck.sections[0].w;
  // ---- twice round the neck: it lies on the shoulders, the upper turn slipped over the lower
  const turns: [number, number, number, number, number][] = [
    // out from the neck, width, thickness, height over what it lies on, tilt
    [0.031, 0.026, 0.02, 0.003, 0.1],
    [0.0185, 0.0245, 0.02, 0.0185, -0.2],
  ];
  turns.forEach(([out, wide, thick, over, tilt], k) => {
    const n = 40;
    const line = Array.from({ length: n + 1 }, (_, i) => {
      const deg = (360 * i) / n;
      const a = (deg * Math.PI) / 180;
      const e: Vec3 = [Math.sin(a), -Math.cos(a), 0];
      const r = neck * 1.12 + (out + 0.006 * Math.cos(a - 0.6 * (1 - 2 * k))) * h;
      const q = d.top(e[0] * r, e[1] * r + 0.004 * h, m.neckBase + 0.07 * h);
      // it does not slip down the back
      q[2] = Math.max(q[2], m.neckBase - 0.03 * h);
      // steep where it leans on the neck, flat on the shoulders
      const n0 = d.normal(q);
      const up = normalize3([n0[0] + e[0] * 0.75, n0[1] + e[1] * 0.75, Math.max(0.35, n0[2])]);
      const lift = (over + 0.5 * thick) * h + 0.007 * h * tilt * Math.sin(a) * 2;
      return { p: add(q, up, lift), up };
    });
    ribbon(w, line, true, {
      wide: (t) => wide * h * (1 + 0.1 * Math.sin(2 * Math.PI * (t * 2 + 0.3 * k))),
      thick: thick * h,
      folds: 2.4,
      phase: 1.1 * k,
      mat: () => MAIN,
      hold: () => null,
    });
  });
  // ---- two ends: one in front, one over the shoulder to the back
  for (const tail of scarfTails(shape)) {
    const chain = shape.skeleton.chains.find((c) => c.name === tail.chain)!;
    const long = tail.length * h;
    const n = 16;
    const back = tail.back;
    const zTop = m.neckBase + (back ? 0.02 : 0.004) * h;
    const line = Array.from({ length: n + 1 }, (_, i) => {
      const t = i / n;
      const x = lerp(tail.x, tail.to, t) * h;
      const q = d.front(x, zTop - long * t, back);
      const s = back ? 1 : -1;
      const nrm = d.normal(q);
      const up = normalize3([0.4 * nrm[0], nrm[1] + s * 0.8, 0.25 * nrm[2]]);
      const off = (0.0075 + 0.0045 * ease(0.1, 0.3, t) + 0.0035 * Math.sin(7 * t + tail.x * 40) * t) * h;
      // hangs straight from the fullest place on
      return { p: add(q, up, off), up };
    });
    let far = line[0].p[1];
    for (const k of line) {
      far = back ? Math.max(far - 0.0016 * h, k.p[1]) : Math.min(far + 0.0016 * h, k.p[1]);
      k.p[1] = far;
    }
    const hold = (t: number): HairHold => [{ name: chain.name, share: ease(0, 0.2, t) }];
    ribbon(w, line, false, {
      wide: (t) => (0.0235 + 0.0045 * ease(0, 0.5, t)) * h,
      thick: 0.0125 * h,
      folds: 2,
      phase: back ? 0.6 : 0,
      mat: (t) => (t > 0.8 && t < 0.88 ? TRIM : MAIN),
      hold,
    });
    // the fringe
    const end = line[n];
    const dir = normalize3(sub(end.p, line[n - 1].p));
    const side = normalize3(cross3(dir, end.up));
    for (let i = 0; i < 7; i++) {
      const x = (-1 + (2 * (i + 0.5)) / 7) * 0.0255 * h;
      const long1 = (0.017 + 0.004 * chance(7, i + (back ? 20 : 0))) * h;
      const c = add(end.p, side, x);
      const rows = [0, 0.5, 1].map((t) => {
        const p = add(add(c, dir, -0.003 * h + long1 * t), side, 0.05 * x * t);
        const r = 0.0036 * h * (1 - 0.55 * t);
        return Array.from({ length: 5 }, (_, j) => {
          const a = (2 * Math.PI * j) / 5;
          return add(add(p, side, Math.cos(a) * r), end.up, Math.sin(a) * r);
        });
      });
      addGrid(w.surface, rows, MAIN, true, true);
      for (let j = 0; j < 15; j++) w.holds.push([{ name: chain.name, share: 1 }]);
    }
  }
  return w;
}

/** The hanging ends of a scarf (heights): where they start, where they end, how long they are. */
export function scarfTails(shape: { design: BodyShape['design'] }) {
  const c = shape.design.clothes.find((x) => x.item === 'scarf');
  const k = 1 + 0.5 * (c?.length ?? 0);
  return [
    { chain: 'scarf_front', x: 0.034, to: 0.046, length: 0.2 * k, back: false },
    { chain: 'scarf_back', x: -0.036, to: -0.05, length: 0.235 * k, back: true },
  ];
}

// ------------------------------------------------------------------ cape, apron, bag

function cape(shape: BodyShape, d: Drape, trunk: Drape): Worn {
  const w: Worn = {
    surface: surfaceOf([], []),
    holds: [],
    bone: 'chest',
    lies: ['shoulder.L', 'shoulder.R'],
  };
  const { h } = shape;
  const m = shape.skeleton.marks;
  const neck = shape.neck.sections[0].w + 0.024 * h;
  const c = shape.design.clothes.find((x) => x.item === 'cape');
  const low = lerp(m.kneeZ, m.ankleZ, 0.35 + 0.55 * (c?.length ?? 0));
  const [nu, nv] = [32, 22];
  const outer: Vec3[][] = [];
  const lies = 0.16;
  // how far the trunk stands out at the back, height by height
  const behind = Array.from({ length: nv + 1 }, (_, j) => {
    const z = lerp(m.shZ, low, Math.max(0, (j / nv - lies) / (1 - lies)));
    return Math.max(...[0, 0.045].map((x) => trunk.front(x * h, z, true)[1])) + 0.026 * h;
  });
  for (let j = 1; j <= nv; j++) behind[j] = Math.max(behind[j], behind[j - 1] - 0.004 * h);
  for (let j = 0; j <= nv; j++) {
    const v = j / nv;
    outer.push(
      Array.from({ length: nu + 1 }, (_, i): Vec3 => {
        const deg = lerp(52, 308, i / nu);
        const a = (deg * Math.PI) / 180;
        const e: Vec3 = [Math.sin(a), -Math.cos(a), 0];
        // it lies on the shoulders …
        const on = Math.min(1, v / lies);
        const side = m.shX + 0.034 * h;
        const deep = e[1] > 0 ? 0.066 * h : 0.05 * h;
        const x = lerp(neck, side, on) * e[0];
        const y = 0.004 * h + lerp(neck, deep, on) * e[1];
        const inner = Math.min(Math.abs(x), m.shX - 0.004 * h) * Math.sign(x);
        const lie = d.top(inner, y, m.neckBase + 0.08 * h);
        const edge: Vec3 = [x, y, Math.max(lie[2], m.shZ - 0.005 * h) + (0.012 - 0.007 * on ** 3) * h];
        if (v <= lies) return edge;
        // … and falls from their edge, beside the arms and behind the back, in folds that open downwards
        const w = (v - lies) / (1 - lies);
        const fold =
          (0.018 * Math.cos((deg - 180) * 0.21) + 0.006 * Math.cos((deg - 180) * 0.47)) *
          ease(0.02, 0.8, w) *
          h;
        const out = (1 + 0.2 * w) * (side + 0.02 * h * ease(0, 0.12, w)) + fold;
        const back = behind[j] + 0.035 * h * w + fold;
        const yy = e[1] > 0 ? lerp(0.02 * h, back, Math.min(1, 1.5 * e[1])) : lerp(0.02 * h, 0.028 * h, w);
        const p: Vec3 = [e[0] * out, lerp(y, yy, ease(0, 0.4, w)), lerp(edge[2], low, w)];
        // clear of the shoulder blades
        if (e[1] > 0.3) p[1] += Math.max(0, 0.012 * h - trunk.field.value(p[0], p[1], p[2]));
        return p;
      }),
    );
  }
  const inner: Vec3[][] = outer.map((r) => [...r]);
  // two sides with a little between them
  const at = (rows: Vec3[][], i: number, j: number) =>
    rows[Math.min(nv, Math.max(0, j))][Math.min(nu, Math.max(0, i))];
  const thin = 0.0028 * h;
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      const n = normalize3(
        cross3(sub(at(outer, i, j + 1), at(outer, i, j - 1)), sub(at(outer, i + 1, j), at(outer, i - 1, j))),
      );
      inner[j][i] = add(outer[j][i], n, thin);
    }
  const rows = outer.map((r, j) => [...r, ...[...inner[j]].reverse()]);
  addGrid(w.surface, rows, (_i, j) => (j <= nu ? MAIN : TRIM), true);
  const last = nv * (2 * nu + 2);
  for (let i = 0; i < nu; i++) {
    w.surface.faces.push([last + i, last + 2 * nu + 1 - i, last + 2 * nu - i, last + i + 1]);
    w.surface.materials.push(MAIN);
  }
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i < 2 * nu + 2; i++) {
      const u = (i <= nu ? i : 2 * nu + 1 - i) / nu;
      const share = ease(0.14, 0.32, j / nv);
      const left = Math.max(0, 1 - 2.2 * u);
      const right = Math.max(0, 2.2 * u - 1.2);
      w.holds.push(
        share > 0
          ? [
              { name: 'cape_side.L', share: share * left },
              { name: 'cape_side.R', share: share * right },
              { name: 'cape_back', share: share * (1 - left - right) },
            ]
          : null,
      );
    }
  // the clasp
  for (const x of [-1, 1]) {
    const p = d.top(x * neck * Math.sin(0.75), -0.8 * neck * Math.cos(0.75), m.neckBase + 0.08 * h);
    const from = w.surface.positions.length;
    addButton(w.surface, d, p, 0.009 * h, SECOND, 0.008 * h);
    for (let v = from; v < w.surface.positions.length; v += 3) w.holds.push(null);
  }
  return w;
}

function apron(shape: BodyShape, d: Drape): Worn {
  const w: Worn = { surface: surfaceOf([], []), holds: [], bone: null };
  const s = w.surface;
  const { h } = shape;
  const m = shape.skeleton.marks;
  const low = m.kneeZ + 0.1 * (m.hipZ - m.kneeZ);
  const waist = m.hipZ + 0.34 * m.T;
  const high = m.hipZ + 0.76 * m.T;
  const front = (deg: number, z: number) => d.around(deg, z);
  addPanel(s, d, (u, v) => front(u * lerp(62, 74, (1 - v) / 2), lerp(low, waist, (v + 1) / 2)), {
    nu: 18,
    nv: 16,
    thick: 0.0042 * h,
    mat: MAIN,
    round: 0.12,
  });
  addPanel(
    s,
    d,
    (u, v) => d.front(u * lerp(0.062, 0.046, (v + 1) / 2) * h, lerp(waist - 0.01 * h, high, (v + 1) / 2)),
    { nu: 10, nv: 8, thick: 0.0042 * h, mat: MAIN, round: 0.14 },
  );
  addPanel(s, d, (u, v) => front(u * 24, m.hipZ - 0.012 * h + v * 0.03 * h), {
    nu: 8,
    nv: 5,
    thick: 0.0075 * h,
    mat: MAIN,
    round: 0.16,
  });
  const belt = Array.from({ length: 41 }, (_, i) => d.around(i * 9, waist));
  addStrip(s, d, belt, 0.0085 * h, 0.0062 * h, TRIM);
  // the bow at the back
  for (const x of [-1, 1]) {
    const c = d.around(180, waist);
    const loop = Array.from({ length: 13 }, (_, i): Vec3 => {
      const a = (2 * Math.PI * i) / 12;
      return [
        c[0] + x * (0.021 - 0.02 * Math.cos(a)) * h,
        c[1] + 0.007 * h,
        c[2] + 0.0125 * Math.sin(a) * h + 0.002 * h,
      ];
    });
    const rows = loop.map((p, i) => {
      const dir = normalize3(sub(loop[Math.min(12, i + 1)], loop[Math.max(0, i - 1)]));
      const side: Vec3 = [0, 1, 0];
      const up = cross3(dir, side);
      return [
        [-1, 0.5],
        [1, 0.5],
        [1, -0.5],
        [-1, -0.5],
      ].map(([a, b]) => add(add(p, side, a * 0.006 * h), up, b * 0.004 * h));
    });
    addGrid(s, rows, TRIM, true);
  }
  const by = shape.neck.sections[0].w / h + 0.022;
  for (const x of [-1, 1]) {
    const line = [
      ...Array.from({ length: 7 }, (_, i) =>
        d.front(x * lerp(0.041, by, i / 6) * h, lerp(high - 0.008 * h, m.shZ - 0.012 * h, i / 6)),
      ),
      ...[0.02, 0.004, -0.012, -0.028].map((y) => d.top(x * by * h, -y * h, m.shZ + 0.08 * h)),
      ...Array.from({ length: 9 }, (_, i) =>
        d.front(x * lerp(by, 0.012, (i + 1) / 9) * h, lerp(m.shZ - 0.018 * h, waist, (i + 1) / 9), true),
      ),
    ];
    addStrip(s, d, evenLine(line, 34), 0.0072 * h, 0.0045 * h, TRIM);
  }
  for (let v = 0; v < s.positions.length / 3; v++) w.holds.push(null);
  return w;
}

function backpack(shape: BodyShape, d: Drape): Worn {
  const w: Worn = { surface: surfaceOf([], []), holds: [], bone: 'chest' };
  const s = w.surface;
  const { h } = shape;
  const m = shape.skeleton.marks;
  const [z0, z1] = [m.hipZ + 0.16 * m.T, m.shZ + 0.012 * h];
  const zc = (z0 + z1) / 2;
  const half = (z1 - z0) / 2;
  const wide = 0.074 * h;
  /** A soft box on the back: superellipse sections from below to above. */
  const box = (c: Vec3, r: Vec3, mat: number, n = 3.2) => {
    const [nu, nv] = [26, 14];
    const sgn = (x: number, p: number) => Math.sign(x) * Math.abs(x) ** p;
    const rows = Array.from({ length: nv + 1 }, (_, j) => {
      const b = -Math.PI / 2 + (Math.PI * (j + 0.02)) / (nv + 0.04);
      return Array.from({ length: nu }, (_, i): Vec3 => {
        const a = (-2 * Math.PI * i) / nu;
        return [
          c[0] + r[0] * sgn(Math.cos(b), 2 / n) * sgn(Math.cos(a), 2 / n),
          c[1] + r[1] * sgn(Math.cos(b), 2 / n) * sgn(Math.sin(a), 2 / n),
          c[2] + r[2] * sgn(Math.sin(b), 2 / n),
        ];
      });
    });
    addGrid(s, rows.reverse(), mat, true, true);
  };
  const y = d.front(0, m.hipZ + 0.6 * m.T, true)[1] + 0.028 * h;
  box([0, y, zc], [wide, 0.036 * h, half], MAIN);
  box([0, y + 0.032 * h, zc - 0.32 * half], [0.76 * wide, 0.021 * h, 0.5 * half], MAIN);
  // beside the neck, but never past the shoulder
  const by = Math.min(Math.max(0.048 * h, shape.neck.sections[0].w + 0.024 * h), 0.8 * m.shX);
  // the lid
  box([0, y + 0.006 * h, z1 - 0.16 * half], [1.05 * wide, 0.043 * h, 0.27 * half], TRIM, 2.7);
  for (const x of [-1, 1]) {
    const line = [
      ...Array.from({ length: 12 }, (_, i) => {
        const t = i / 11;
        const deg = lerp(104, 30, ease(0, 0.7, t));
        return d.around(x * deg, lerp(m.hipZ + 0.3 * m.T, m.shZ - 0.02 * h, t));
      }),
      ...[0.026, 0.012, -0.002, -0.016, -0.03].map((q) => d.top(x * by, -q * h, m.shZ + 0.08 * h)),
    ];
    addStrip(s, d, evenLine(line, 26), 0.0115 * h, 0.0055 * h, TRIM);
  }
  for (let v = 0; v < s.positions.length / 3; v++) w.holds.push(null);
  return w;
}

// ------------------------------------------------------------------ on the head

/** A hat: its surface and the room it leaves the hair. */
export interface Hat {
  worn: Worn;
  /** Null: room for any hair. */
  room: HatRoom | null;
}

interface CrownCut {
  /** Height of its lower edge over the chin by the angle from the front (head heights): front, side, back. */
  edge: readonly [number, number, number] | ((deg: number) => number);
  /** Room between it and the skull at the edge, in the middle and at the top. */
  room: readonly [number, number, number];
  ribs?: number;
}

/** The crown of a hat as rings of points from the edge to the top; `edgeAt` gives the height of its edge. */
function crown(shape: BodyShape, cut: CrownCut, columns: number, rows: number) {
  const { H, chin } = shape.skeleton.face;
  const scalp = new Scalp(shape);
  const f = new ShapeField();
  for (const b of shape.skull.slice(0, 2)) f.add(massOf(b), b.k);
  const c: Vec3 = [0, 0.03 * H, chin + 0.62 * H];
  const edgeAt = (deg: number): number => {
    if (typeof cut.edge === 'function') return cut.edge(deg);
    const d = Math.abs(((((deg + 180) % 360) + 360) % 360) - 180);
    const [a, b, e] = cut.edge;
    return d < 90 ? lerp(a, b, ease(0, 90, d)) : lerp(b, e, ease(90, 180, d));
  };
  const skull = (deg: number, up: number): { p: Vec3; n: Vec3 } => {
    const [a, e] = [(deg * Math.PI) / 180, up];
    const n: Vec3 = [Math.cos(e) * Math.sin(a), -Math.cos(e) * Math.cos(a), Math.sin(e)];
    let t = 0.8 * H;
    for (let i = 0; i < 30; i++) {
      const v = f.value(c[0] + n[0] * t, c[1] + n[1] * t, c[2] + n[2] * t);
      if (Math.abs(v) < 1e-4 * H) break;
      t -= 0.9 * v;
    }
    return { p: add(c, n, t), n };
  };
  const ring = (j: number): Vec3[] =>
    Array.from({ length: columns }, (_, i) => {
      const deg = (360 * i) / columns;
      const z = edgeAt(deg) - 0.62;
      const up0 = Math.atan2(z, 0.42);
      const t = j / rows;
      const up = lerp(up0, Math.PI / 2, t);
      const { p, n } = skull(deg, up);
      const [r0, r1, r2] = cut.room;
      const room = t < 0.5 ? lerp(r0, r1, ease(0, 0.5, t)) : lerp(r1, r2, ease(0.5, 1, t));
      const rib = cut.ribs && i % 2 ? cut.ribs * (1 - ease(0.8, 1, t)) : 0;
      // the temples stand out from the skull: hair has its room there too
      const q = add(p, n, (room - rib) * H);
      const least = Math.min(room, 0.036) * H;
      for (let k = 0; k < 3; k++) {
        const short = least - scalp.over(q);
        if (short < 1e-4 * H) break;
        for (let d = 0; d < 3; d++) q[d] += n[d] * short;
      }
      return q;
    });
  return { rings: Array.from({ length: rows + 1 }, (_, j) => ring(j)), edgeAt, skull, H, chin };
}

/** Closes the last ring of a crown, a point at the top, with a fan. */
function lay(
  w: Worn,
  rings: readonly Vec3[][],
  mat: number | ((i: number, j: number) => number),
  top = true,
): void {
  const s = w.surface;
  const n = rings[0].length;
  const list = top ? rings.slice(0, -1) : rings;
  // rings run from the edge up: turned over so that the outside is outside
  const first = addGrid(
    s,
    list.map((r) => [...r].reverse()).reverse(),
    (i, j) => (typeof mat === 'number' ? mat : mat(list.length - 2 - i, n - 1 - j)),
    true,
  );
  if (top) {
    const c = rings[rings.length - 1].reduce<Vec3>((a, p) => add(a, p, 1 / n), [0, 0, 0]);
    s.positions.push(...c);
    const v = s.positions.length / 3 - 1;
    for (let j = 0; j < n; j++) {
      s.faces.push([v, first + j, first + ((j + 1) % n)]);
      s.materials.push(typeof mat === 'number' ? mat : mat(list.length - 1, n - 1 - j));
    }
  }
}

function hat(shape: BodyShape, item: ClothesItem): Hat {
  const w: Worn = { surface: surfaceOf([], []), holds: [], bone: 'head' };
  const s = w.surface;
  const none = () => s.positions.forEach((_, v) => v % 3 || w.holds.push(null));
  if (item === 'space_helmet') {
    globe(w, shape);
    none();
    return { worn: w, room: null };
  }
  if (item === 'helmet') {
    const edge = helmet(w, shape);
    none();
    return { worn: w, room: roomUnder(shape, edge, 0.03) };
  }
  const fine = [24, 36, 56][shape.design.detail];
  const cuts: Partial<Record<ClothesItem, CrownCut>> = {
    beanie: { edge: [0.79, 0.62, 0.42], room: [0.036, 0.085, 0.075], ribs: 0.02 },
    cap: { edge: [0.79, 0.66, 0.5], room: [0.034, 0.045, 0.055] },
    hat: { edge: [0.8, 0.68, 0.55], room: [0.036, 0.06, 0.14] },
    sou_wester: { edge: [0.82, 0.66, 0.44], room: [0.036, 0.05, 0.075] },
  };
  const cut = cuts[item]!;
  const columns = item === 'beanie' ? 2 * Math.round(fine * 0.9) : 2 * Math.round(fine / 2);
  const c = crown(shape, cut, columns, 10);
  const { H } = c;
  const ringAt = (k: number, out: number, up: number): Vec3[] =>
    c.rings[k].map((p, i) => {
      const a = (2 * Math.PI * i) / columns;
      return [p[0] + Math.sin(a) * out * H, p[1] - Math.cos(a) * out * H, p[2] + up * H];
    });
  if (item === 'beanie') {
    lay(w, c.rings, MAIN);
    // the brim rolled up, knitted in ribs like the rest
    const { edgeAt, skull } = c;
    const profile: [number, number][] = [
      [0.035, 0.012],
      [0.05, -0.004],
      [0.075, 0.002],
      [0.092, 0.03],
      [0.094, 0.075],
      [0.088, 0.125],
      [0.072, 0.146],
      [0.04, 0.14],
      [0.02, 0.1],
    ];
    const rows = profile.map(([out, up], k) =>
      Array.from({ length: columns }, (_, i) => {
        const deg = (360 * i) / columns;
        const z = edgeAt(deg) - 0.62 + up;
        const { p, n } = skull(deg, Math.atan2(z, 0.42));
        return add(p, n, (out - (i % 2 && k > 1 && k < 7 ? 0.022 : 0)) * H);
      }),
    );
    lay(w, rows, TRIM, false);
  } else {
    lay(w, c.rings, MAIN);
    // the sweat band, folded in
    lay(w, [ringAt(0, -0.02, 0.05), ringAt(0, -0.012, 0), ringAt(0, 0, 0)], MAIN, false);
    const brim = (
      reach: (deg: number) => number,
      drop: (deg: number) => number,
      thick: number,
      mat: number,
    ) => {
      const rows = [0, 0.35, 0.7, 0.96, 1, 0.96, 0.7, 0.35, 0].map((t, k) =>
        c.rings[0].map((p, i): Vec3 => {
          const deg = (360 * i) / columns;
          const a = (deg * Math.PI) / 180;
          const out = reach(deg) * t * H;
          const under = k > 4 ? 1 : k === 4 ? 0.5 : 0;
          return [
            p[0] + Math.sin(a) * out,
            p[1] - Math.cos(a) * out,
            p[2] + (0.004 - under * thick) * H - drop(deg) * t ** 1.5 * H,
          ];
        }),
      );
      lay(w, rows.reverse(), mat, false);
    };
    const turn = (deg: number) => Math.abs(((((deg + 180) % 360) + 360) % 360) - 180);
    if (item === 'cap') {
      brim(
        (d) => 0.27 * ease(74, 18, turn(d)) + 0.001,
        (d) => 0.05 + 0.05 * ease(10, 60, turn(d)),
        0.02,
        TRIM,
      );
      addKnob(w, c.rings, 0.03 * H, TRIM);
    } else if (item === 'hat') {
      brim(
        () => 0.21,
        (d) => 0.03 * Math.cos((2 * d * Math.PI) / 180) + 0.02,
        0.022,
        MAIN,
      );
      lay(
        w,
        [ringAt(0, 0.008, 0.012), ringAt(1, 0.014, 0), ringAt(2, 0.012, -0.02), ringAt(2, -0.01, -0.02)],
        TRIM,
        false,
      );
    } else {
      brim(
        (d) => 0.13 + 0.17 * ease(70, 170, turn(d)),
        (d) => 0.05 + 0.13 * ease(50, 170, turn(d)),
        0.018,
        MAIN,
      );
    }
  }
  none();
  // no hair between a brim and the forehead
  return { worn: w, room: roomUnder(shape, c.edgeAt, item === 'beanie' ? 0.015 : 0.05) };
}

/** Under a hat whose edge is at `edge`: the hair is flat from `lower` head heights below it on. */
function roomUnder(shape: BodyShape, edge: (deg: number) => number, lower: number): HatRoom {
  const { H, chin } = shape.skeleton.face;
  return {
    room: 0.018 * H,
    under: (p) => p[2] - chin - (edge((Math.atan2(p[0], -(p[1] - 0.03 * H)) * 180) / Math.PI) - lower) * H,
  };
}

/** A knight's helmet, open at the face, with a crest. */
function helmet(w: Worn, shape: BodyShape): (deg: number) => number {
  const edge = (deg: number): number => {
    const d = Math.abs(((((deg + 180) % 360) + 360) % 360) - 180);
    // over the brows, down beside the cheeks, round to the nape
    return lerp(0.83, 0.1, ease(43, 58, d)) + 0.08 * ease(100, 180, d);
  };
  const { H } = shape.skeleton.face;
  const columns = 2 * [24, 36, 56][shape.design.detail];
  const c = crown(shape, { edge, room: [0.1, 0.15, 0.08] }, columns, 14);
  lay(w, c.rings, MAIN);
  const push = (out: number, up: number): Vec3[] =>
    Array.from({ length: columns }, (_, i) => {
      const deg = (360 * i) / columns;
      const z = edge(deg) - 0.62 + up;
      const { p, n } = c.skull(deg, Math.atan2(z, 0.42));
      return add(p, n, (0.1 + out) * H);
    });
  lay(
    w,
    [push(-0.03, 0.012), push(-0.02, -0.02), push(0.02, -0.018), push(0.03, 0.025), push(0.012, 0.05)],
    TRIM,
    false,
  );
  // the crest from the brow to the nape
  const n = 22;
  const rows = Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const up = lerp(38, 172, t) * (Math.PI / 180);
    const { p, n: out } = c.skull(up < Math.PI / 2 ? 0 : 180, up < Math.PI / 2 ? up : Math.PI - up);
    const high = (0.1 + 0.2 * Math.sin(Math.PI * Math.min(1, t * 1.25)) ** 0.8 * (1 - 0.3 * t)) * H;
    const foot = add(p, out, 0.075 * H);
    return [
      [-1, 0],
      [-1.1, 0.5],
      [-0.6, 0.95],
      [0, 1.03],
      [0.6, 0.95],
      [1.1, 0.5],
      [1, 0],
    ].map(([x, k]): Vec3 => {
      const q = add(foot, out, k * high * (1 + (i % 2 ? 0.05 : 0)));
      return [x * 0.045 * H, q[1], q[2]];
    });
  });
  addGrid(w.surface, rows, TRIM, false, true);
  return edge;
}

/** A space helmet: a globe with an opening for the face and a thick rim. */
function globe(w: Worn, shape: BodyShape): void {
  const { H, chin } = shape.skeleton.face;
  const c: Vec3 = [0, 0.05 * H, chin + 0.47 * H];
  const r = 0.74 * H;
  const [nu, nv] = [2 * [20, 28, 40][shape.design.detail], [10, 16, 22][shape.design.detail]];
  const at = (deg: number, i: number, k: number): Vec3 => {
    const [a, b] = [(deg * Math.PI) / 180, (2 * Math.PI * i) / nu];
    const [s, x] = [Math.sin(a) * r * k, Math.cos(a) * r * k];
    // the opening looks a little up and is wider than high
    return [
      c[0] + s * Math.sin(b),
      c[1] - x,
      c[2] + s * Math.cos(b) * lerp(0.86, 1, ease(50, 100, deg)) + 0.02 * H,
    ];
  };
  const ring = (deg: number, k: number) => Array.from({ length: nu }, (_, i) => at(deg, i, k));
  const rows = Array.from({ length: nv }, (_, j) => ring(lerp(50, 177, j / (nv - 1)), 1));
  addGrid(w.surface, rows, MAIN, true);
  w.surface.faces.push(rows[0].map((_, i) => nv * nu - 1 - i));
  w.surface.materials.push(MAIN);
  // the inside, seen past the face
  addGrid(
    w.surface,
    [150, 120, 90, 70, 50].map((d) => ring(d, 0.94)),
    TRIM,
    true,
  );
  addGrid(
    w.surface,
    [ring(50, 0.94), ring(46.5, 0.97), ring(46.5, 1.03), ring(50, 1.05), ring(54, 1.03), ring(54.5, 1.0)],
    TRIM,
    true,
  );
  // a lamp at each side
  for (const x of [-1, 1]) {
    const p: Vec3 = [x * r * 0.98, c[1], c[2] + 0.1 * H];
    const rows = [0.02, 0.6, 1, 1, 0.8].map((k, j) =>
      Array.from({ length: 14 }, (_, i): Vec3 => {
        const a = (-2 * Math.PI * i * x) / 14;
        return [
          p[0] + x * [0.08, 0.08, 0.06, -0.02, -0.06][j] * H,
          p[1] + Math.cos(a) * k * 0.12 * H,
          p[2] + Math.sin(a) * k * 0.12 * H,
        ];
      }),
    );
    addGrid(w.surface, rows, TRIM, true, true);
  }
}

function addKnob(w: Worn, rings: readonly Vec3[][], r: number, mat: number): void {
  const n = rings[0].length;
  const c = rings[rings.length - 1].reduce<Vec3>((a, p) => add(a, p, 1 / n), [0, 0, 0]);
  const rows = [0.02, 0.35, 0.7, 0.98].map((t) =>
    Array.from({ length: 10 }, (_, i): Vec3 => {
      const [a, b] = [(-2 * Math.PI * i) / 10, (t * Math.PI) / 2];
      return [
        c[0] + Math.cos(a) * Math.sin(b) * r,
        c[1] + Math.sin(a) * Math.sin(b) * r,
        c[2] + 0.55 * Math.cos(b) * r,
      ];
    }),
  );
  addGrid(
    w.surface,
    rows.map((x) => [...x].reverse()),
    mat,
    true,
    true,
  );
}

function glasses(shape: BodyShape): Worn {
  const w: Worn = { surface: surfaceOf([], []), holds: [], bone: 'head' };
  const s = w.surface;
  const m = shape.skeleton.face;
  const { H } = m;
  const tube = (line: readonly Vec3[], r: number, closed: boolean) => {
    const n = line.length;
    const rows = line.map((p, i) => {
      const [a, b] = closed
        ? [line[(i + n - 1) % n], line[(i + 1) % n]]
        : [line[Math.max(0, i - 1)], line[Math.min(n - 1, i + 1)]];
      const dir = normalize3(sub(b, a));
      const side = normalize3(cross3(dir, Math.abs(dir[1]) > 0.8 ? [0, 0, 1] : [0, 1, 0]));
      const up = cross3(side, dir);
      return Array.from({ length: 6 }, (_, j) => {
        const t = (2 * Math.PI * j) / 6;
        return add(add(p, side, Math.cos(t) * r), up, Math.sin(t) * r);
      });
    });
    if (closed) rows.push(rows[0]);
    addGrid(s, rows, MAIN, true, !closed);
  };
  const y = m.eye.L[1] - 1.42 * m.eyeR;
  const [rx, rz] = [1.22 * m.eyeR, 1.12 * m.eyeR];
  for (const S of SIDES) {
    const e = m.eye[S];
    const x = sideSign(S);
    const cx = e[0] + x * 0.06 * m.eyeR;
    const ring = Array.from({ length: 28 }, (_, i): Vec3 => {
      const a = (2 * Math.PI * i) / 28;
      const c = Math.cos(a);
      // the frame follows the face to the side
      return [
        cx + rx * c,
        y + 0.1 * m.eyeR * Math.max(0, x * c) ** 2 * 3,
        e[2] - 0.05 * m.eyeR + rz * Math.sin(a),
      ];
    });
    tube(ring, 0.0125 * H, true);
    const ear = m.ear[S];
    const from: Vec3 = [cx + x * rx, y + 0.3 * m.eyeR, e[2] + 0.12 * m.eyeR];
    tube(
      [
        from,
        [x * 0.435 * H, lerp(from[1], ear[1], 0.45), lerp(from[2], ear[2] + 0.07 * H, 0.4)],
        [x * 0.43 * H, ear[1] - 0.02 * H, ear[2] + 0.085 * H],
        [x * 0.415 * H, ear[1] + 0.07 * H, ear[2] + 0.03 * H],
      ],
      0.0095 * H,
      false,
    );
  }
  const inner = m.eye.L[0] + 0.06 * m.eyeR - rx;
  tube(
    [-1, -0.5, 0, 0.5, 1].map((t): Vec3 => [t * inner, y, m.eye.L[2] + (0.05 + 0.14 * (1 - t * t)) * m.eyeR]),
    0.011 * H,
    false,
  );
  for (let v = 0; v < s.positions.length / 3; v++) w.holds.push(null);
  return w;
}

/** A band round the head, over the hair. */
function headband(shape: BodyShape): Worn {
  const w: Worn = { surface: surfaceOf([], []), holds: [], bone: 'head' };
  const n = 48;
  const scalp = new Scalp(shape);
  const { H } = scalp;
  const rows = Array.from({ length: n + 1 }, (_, i) => {
    // an arc from ear to ear over the top
    const t = -108 + (216 * i) / n;
    const a = (t * Math.PI) / 180;
    const dir: Vec3 = [Math.sin(a), -0.16, Math.cos(a)];
    let r = 0.9 * H;
    const o: Vec3 = [0, 0.02 * H, scalp.chin + 0.6 * H];
    for (let k = 0; k < 20; k++) r -= 0.8 * scalp.over(add(o, normalize3(dir), r));
    const p = add(o, normalize3(dir), r + 0.115 * H);
    const up = normalize3(dir);
    const side: Vec3 = [0, 1, 0];
    return [
      [-1, 0],
      [-0.8, 1],
      [0.8, 1],
      [1, 0],
      [0.7, -0.8],
      [-0.7, -0.8],
    ].map(([x, z]) => add(add(p, side, -x * 0.034 * H), up, z * 0.014 * H));
  });
  addGrid(w.surface, rows, MAIN, true, true);
  for (let v = 0; v < w.surface.positions.length / 3; v++) w.holds.push(null);
  return w;
}

/** The hat among what is worn, or null. */
export function hatOf(shape: BodyShape): Hat | null {
  const c = shape.design.clothes.find((x) => CLOTHES_SLOT[x.item] === 'head' && x.item !== 'headband');
  return c ? hat(shape, c.item) : null;
}

function clearOfHead(shape: BodyShape, w: Worn): Worn {
  const { surface, kept } = outsideHead(shape, w.surface);
  return { ...w, surface, holds: kept.map((v) => w.holds[v]) };
}

/** The surface of an item that is no garment, over what is worn under it; null for garments and shoes. */
export function wornSurface(
  shape: BodyShape,
  item: ClothesItem,
  under: readonly { field: ShapeField; trunk: ShapeField }[],
  cell: number,
): Worn | null {
  const trunks = under.map((g) => ({ field: g.trunk }));
  switch (item) {
    case 'scarf':
      return clearOfHead(shape, scarf(shape, outline(shape, under, cell)));
    case 'cape':
      return cape(shape, outline(shape, under, cell), outline(shape, trunks, cell));
    case 'apron':
      return apron(shape, outline(shape, trunks, cell));
    case 'backpack':
      return backpack(shape, outline(shape, trunks, cell));
    case 'glasses':
      return glasses(shape);
    case 'headband':
      return headband(shape);
    default:
      return null;
  }
}
