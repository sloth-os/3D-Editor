import type { Vec3 } from '../math/types';
import { cross3, dot3, normalize3 } from '../math/vec3';
import { SIDES, sideSign, type Side } from '../desk/characters/rig';
import { surfaceNet } from '../generate/surface-nets';
import { ShapeField, ellipsoidShape } from './field';
import type { HairHold } from './hair-lock';
import type { BodyMass, BodyShape } from './shape';
import { formOf, type EarForm, type SpeciesForm, type TailForm } from './species';
import type { CharacterDesign } from './spec';
import { mergeSurface, surfaceOf, type Surface } from './surface';

/*
 * What a creature has and a person has not: another skull with a muzzle, ears, a nose, whiskers, a
 * tail and a coat of several colours. The head's own mesh (face.ts) is wrapped round the skull made
 * here, so the lids, the lips and all that the expressions move come with it.
 */

const DEG = Math.PI / 180;
const ease = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** The skull, the cheeks and the muzzle of a creature. */
export function creatureSkull(form: SpeciesForm, H: number, chin: number, fat: number): BodyMass[] {
  const f = form.head;
  const at = (x: number, y: number, z: number): Vec3 => [x * H, y * H, chin + z * H];
  const size = (x: number, y: number, z: number): Vec3 => [x * H, y * H, z * H];
  const out: BodyMass[] = [
    { center: at(0, 0.03, 0.58), radii: size(f.skull, 0.42, 0.42), k: 0.05 * H },
    { center: at(0, -0.075, 0.33), radii: size(0.86 * f.skull + 0.1 * f.cheeks, 0.33, 0.3), k: 0.16 * H },
  ];
  for (const s of [1, -1]) {
    // full cheeks, lower and further back than a person's
    out.push({
      center: at(s * (0.6 * f.skull + 0.2 * f.cheeks), -0.15, 0.27),
      radii: size(0.1 + 0.55 * f.cheeks + 0.02 * fat, 0.17, 0.12 + 0.3 * f.cheeks),
      k: 0.12 * H,
    });
    out.push({ center: at(s * 0.15, -0.26, f.eye.z + 0.2), radii: size(0.17, 0.12, 0.075), k: 0.1 * H });
  }
  const m = f.muzzle;
  const deep = Math.max(0.1, 0.8 * m.w);
  // from the brow down to the nose, then the muzzle itself, the chin under it
  const root = at(0, -0.33, f.eye.z - 0.02 + 0.06 * m.bridge);
  const front = at(0, -(m.out - 0.7 * deep), m.z + 0.25 * m.tall);
  const n = 5;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const drop = (1 - m.bridge) * Math.sin(Math.PI * t) * 0.35;
    const p = [0, 1, 2].map((k) => mix(root[k], front[k], t)) as Vec3;
    p[1] += drop * 0.12 * H;
    p[2] -= drop * 0.2 * H;
    out.push({
      center: p,
      radii: size(m.w * mix(0.5, 0.86, t), deep * mix(0.7, 0.9, t), m.tall * mix(0.7, 0.82, t)),
      k: 0.075 * H,
    });
  }
  out.push({ center: at(0, -(m.out - deep), m.z), radii: size(m.w, deep, m.tall), k: 0.07 * H });
  // its sides, back to the cheeks
  out.push({
    center: at(0, -(0.55 * m.out), m.z - 0.02),
    radii: size(1.06 * m.w, 0.3 * m.out, 1.02 * m.tall),
    k: 0.1 * H,
  });
  if (f.pads > 0)
    for (const s of [1, -1])
      out.push({
        center: at(s * 0.46 * m.w, -(m.out - 0.62 * deep), m.z + 0.02),
        radii: size(
          m.w * (0.5 + 0.16 * f.pads),
          0.62 * deep + 0.012 * f.pads,
          m.tall * (0.62 + 0.1 * f.pads),
        ),
        k: 0.03 * H,
      });
  out.push({
    center: at(0, -(m.out - 1.45 * deep), f.mouth.z - 0.075),
    radii: size(0.72 * m.w, 0.92 * deep, 0.062),
    k: 0.06 * H,
  });
  return out;
}

/** A surface of an ear or a tail with what its vertices are: `t` from the root to the tip, `inner` in the hollow. */
interface Limb {
  surface: Surface;
  t: number[];
  inner: number[];
}

/** The line an ear follows from its root to its tip, and the way its hollow looks. */
export function earLine(
  e: EarForm,
  S: Side,
  H: number,
  chin: number,
  k: number,
): { points: Vec3[]; front: Vec3 } {
  const s = sideSign(S);
  const n = 12;
  const from: Vec3 = [s * e.x * H, e.y * H, chin + (e.z - 0.07) * H];
  const points: Vec3[] = [from];
  const L = (e.length + 0.07) * k * H;
  for (let i = 1; i <= n; i++) {
    const t = (i - 0.5) / n;
    let a = e.lean * DEG;
    let y = 0.1 * (1 - t);
    if (e.kind === 'hanging') {
      // out of the head, over an edge and down beside the cheek
      a = mix(e.lean, 176, ease(0.02, 0.42, t)) * DEG;
      y = -0.06;
    } else if (e.kind === 'long') a = (e.lean + 16 * t * t) * DEG;
    else if (e.kind === 'pointed') a = (e.lean - 10 * t) * DEG;
    else if (e.kind === 'horn') a = (e.lean + 34 * Math.sin(Math.PI * t) - 40 * t * t) * DEG;
    const p = points[i - 1];
    const d = normalize3([s * Math.sin(a), y, Math.cos(a)]);
    points.push([p[0] + (d[0] * L) / n, p[1] + (d[1] * L) / n, p[2] + (d[2] * L) / n]);
  }
  const turn = e.turn * DEG;
  return { points, front: [s * Math.sin(turn), -Math.cos(turn), 0] };
}

/**
 * How far ears and horns stand over the crown (m), as cameras leave room for them: the tips of long ears
 * may leave the picture before the face grows small in it.
 */
export function earsOver(shape: BodyShape): number {
  const { design, skeleton } = shape;
  const e = formOf(design.species)?.ear;
  if (!e || e.kind === 'hanging') return 0;
  const { H, chin } = skeleton.face;
  const { points } = earLine(e, 'L', H, chin, 1 + 0.3 * design.face.ears);
  const over = Math.max(0, points[points.length - 1][2] - design.height);
  return (e.kind === 'long' ? 0.6 : 0.9) * over;
}

/** Half the width of an ear along it. */
function earWidth(kind: EarForm['kind'], t: number): number {
  switch (kind) {
    case 'pointed':
      // narrow at its root, so that no corner stands off the head
      return (0.55 + 0.45 * ease(0, 0.24, t)) * (0.92 + 0.3 * t) * (1 - ease(0.1, 1.06, t) ** 0.9) ** 0.75;
    case 'round':
      return Math.sqrt(Math.max(0, 1 - ((t - 0.5) / 0.5) ** 2 * (t > 0.5 ? 1 : 0.86)));
    case 'long':
      return (0.62 + 0.42 * Math.sin(Math.PI * Math.min(1, t * 1.15))) * Math.sqrt(Math.max(0, 1 - t ** 7));
    case 'hanging':
      return (
        (0.6 + 0.5 * ease(0.15, 0.75, t)) *
        Math.sqrt(Math.max(0, 1 - ((t - 0.66) / 0.34) ** 2 * (t > 0.66 ? 1 : 0)))
      );
    case 'horn':
      return 1 - 0.86 * t ** 1.2;
  }
}

/** An ear as a shell folded towards its hollow, or a horn. */
function earSurface(e: EarForm, S: Side, H: number, chin: number, k: number, detail: 0 | 1 | 2) {
  const { points, front } = earLine(e, S, H, chin, k);
  const n = [12, 18, 26][detail];
  const around = [14, 20, 28][detail];
  const s = sideSign(S);
  const W = e.width * k * H;
  const horn = e.kind === 'horn';
  const thick = horn ? 1 : { pointed: 0.2, round: 0.24, long: 0.26, hanging: 0.2, horn: 1 }[e.kind];
  const out: Limb & { rim: number[] } = { surface: surfaceOf([], []), t: [], inner: [], rim: [] };
  const P = out.surface.positions;
  const at = (t: number): Vec3 => {
    const x = Math.min(points.length - 1.0001, t * (points.length - 1));
    const i = Math.floor(x);
    return [0, 1, 2].map((q) => mix(points[i][q], points[i + 1][q], x - i)) as Vec3;
  };
  const rows: number[][] = [];
  for (let i = 0; i <= n; i++) {
    // closer together towards the tip
    const t = 1 - (1 - i / n) ** (e.kind === 'pointed' || horn ? 1.35 : 1.9);
    const c = at(t);
    const [a, b] = [at(Math.max(0, t - 0.06)), at(Math.min(1, t + 0.06))];
    const dir = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    let f = front;
    if (e.kind === 'hanging') {
      // the hollow looks to the head where it hangs: the back of the ear is what is seen
      const turn = ease(0.1, 0.5, t);
      f = normalize3([mix(-s * 0.2, -s * 0.95, turn), mix(-0.6, -0.3, turn), mix(-0.8, -0.1, turn)]);
    }
    const l = dot3(f, dir);
    const fw = normalize3([f[0] - l * dir[0], f[1] - l * dir[1], f[2] - l * dir[2]]);
    const side = cross3(dir, fw);
    const w = W * Math.max(0.012, earWidth(e.kind, t));
    const hollow = horn || e.kind === 'hanging' ? 0 : ease(0, 0.16, t) * (1 - ease(0.8, 1, t));
    const d = (horn ? w : Math.min(w, thick * W * (1 - 0.45 * t))) * 1;
    const row: number[] = [];
    for (let q = 0; q < around; q++) {
      const g = (2 * Math.PI * q) / around;
      const u = Math.cos(g);
      const v = Math.sin(g);
      // the edges come forward, the front between them sinks in
      const cup = horn ? 0 : 0.42 * w * u * u * (e.kind === 'hanging' ? 0.3 : 1);
      const dent = v > 0 ? 1 - 1.15 * hollow * (1 - u * u) : 1;
      const o = cup + v * d * (horn ? 1 : Math.sqrt(0.18 + 0.82 * (1 - u * u))) * dent - hollow * 0.18 * W;
      row.push(P.length / 3);
      P.push(...([0, 1, 2].map((x) => c[x] + side[x] * u * w + fw[x] * o) as Vec3));
      out.t.push(t);
      out.inner.push(v > 0 ? hollow * (1 - ease(0.62, 0.86, Math.abs(u))) : 0);
      out.rim.push(ease(0.6, 0.9, Math.abs(u)));
    }
    rows.push(row);
  }
  const put = (f: number[]) => {
    out.surface.faces.push(f);
    out.surface.materials.push(0);
  };
  for (let i = 0; i < n; i++)
    for (let q = 0; q < around; q++) {
      const r = (q + 1) % around;
      put([rows[i][q], rows[i][r], rows[i + 1][r], rows[i + 1][q]]);
    }
  put([...rows[0]].reverse());
  put([...rows[n]]);
  return out;
}

export interface CreatureEars {
  surface: Surface;
  side: Side[];
  /** From the root to the tip, 0…1. */
  along: number[];
  /** How far a vertex lies in the hollow, 0…1. */
  inner: number[];
  /** How near it is to the edge, 0…1. */
  rim: number[];
  holds: HairHold[];
}

/** Both ears of a creature; they turn about `ear.S` and swing with the chains `ear_tip.S`. */
export function creatureEars(design: CharacterDesign, H: number, chin: number): CreatureEars | null {
  const e = formOf(design.species)?.ear;
  if (!e) return null;
  const k = 1 + 0.3 * design.face.ears;
  const out: CreatureEars = {
    surface: surfaceOf([], []),
    side: [],
    along: [],
    inner: [],
    rim: [],
    holds: [],
  };
  const swing = earSwing(e);
  for (const S of SIDES) {
    const ear = earSurface(e, S, H, chin, k, design.detail);
    mergeSurface(out.surface, ear.surface);
    ear.t.forEach((t, i) => {
      out.side.push(S);
      out.along.push(t);
      out.inner.push(ear.inner[i]);
      out.rim.push(ear.rim[i]);
      const share = swing ? ease(swing[0], swing[1], t) : 0;
      out.holds.push(share > 0 ? [{ name: `ear_tip.${S}`, share }] : null);
    });
  }
  return out;
}

/** From where to where along an ear its tip begins to swing; null for ears that stand stiff. */
export function earSwing(e: EarForm): [number, number] | null {
  return { pointed: [0.35, 0.8], round: null, long: [0.12, 0.5], hanging: [0.05, 0.4], horn: null }[
    e.kind
  ] as [number, number] | null;
}

/** The line of a tail, from its root in the back. */
export function tailLine(t: TailForm, from: Readonly<Vec3>, h: number, n = 12): Vec3[] {
  const out: Vec3[] = [[from[0], from[1], from[2]]];
  for (let i = 1; i <= n; i++) {
    const a = mix(t.up[0], t.up[1], ease(0.05, 0.95, (i - 0.5) / n)) * DEG;
    const p = out[i - 1];
    const step = (t.length * h) / n;
    out.push([p[0], p[1] + Math.sin(a) * step, p[2] - Math.cos(a) * step]);
  }
  return out;
}

export interface CreatureTail {
  surface: Surface;
  /** From the root to the tip, and the angle round it. */
  along: number[];
  round: number[];
}

/** A tail round a line: a tube, thickest where the form says, round at its end. */
export function tailSurface(
  form: TailForm,
  points: readonly Vec3[],
  h: number,
  detail: 0 | 1 | 2,
): CreatureTail {
  const n = [14, 26, 40][detail];
  const around = [10, 16, 22][detail];
  const out: CreatureTail = { surface: surfaceOf([], []), along: [], round: [] };
  const P = out.surface.positions;
  const at = (t: number): Vec3 => {
    const x = Math.min(points.length - 1.0001, Math.max(0, t) * (points.length - 1));
    const i = Math.floor(x);
    // through the points without corners
    const [p0, p1, p2, p3] = [-1, 0, 1, 2].map(
      (q) => points[Math.min(points.length - 1, Math.max(0, i + q))],
    );
    const u = x - i;
    return [0, 1, 2].map(
      (k) =>
        0.5 *
        (2 * p1[k] +
          (p2[k] - p0[k]) * u +
          (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u * u +
          (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * u * u * u),
    ) as Vec3;
  };
  const bushy = form.r[1] > 0.05;
  const radius = (t: number): number => {
    const [a, b, c] = form.r;
    const r = t < 0.55 ? mix(a, b, ease(0, 0.55, t)) : mix(b, c, ease(0.55, 1, t));
    const end = bushy ? 0.4 : Math.min(0.3, (1.3 * c) / form.length);
    const x = Math.max(0, (t - 1 + end) / end);
    return r * h * (bushy ? Math.sqrt(Math.max(0, 1 - x ** 1.6)) : Math.sqrt(Math.max(0, 1 - x * x)));
  };
  const rows: number[][] = [];
  for (let i = 0; i <= n; i++) {
    const t = 1 - (1 - i / n) ** 1.7;
    const c = at(t);
    const [a, b] = [at(t - 0.03), at(Math.min(1, t + 0.03))];
    const dir = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const side: Vec3 = Math.abs(dir[0]) > 0.95 ? [0, 1, 0] : [1, 0, 0];
    const up = normalize3(cross3(side, dir));
    const across = cross3(dir, up);
    const r = Math.max(0.0006 * h, radius(t));
    const row: number[] = [];
    for (let q = 0; q < around; q++) {
      const g = (2 * Math.PI * q) / around;
      row.push(P.length / 3);
      P.push(...([0, 1, 2].map((x) => c[x] + across[x] * Math.cos(g) * r + up[x] * Math.sin(g) * r) as Vec3));
      out.along.push(t);
      out.round.push(g);
    }
    rows.push(row);
  }
  const put = (f: number[]) => {
    out.surface.faces.push(f);
    out.surface.materials.push(0);
  };
  for (let i = 0; i < n; i++)
    for (let q = 0; q < around; q++) {
      const r = (q + 1) % around;
      put([rows[i][q], rows[i][r], rows[i + 1][r], rows[i + 1][q]]);
    }
  put([...rows[0]].reverse());
  put([...rows[n]]);
  return out;
}

/** The nose of an animal, sitting on the front of its muzzle at height `z`: a soft triangle with nostrils. */
export function noseSurface(
  form: SpeciesForm,
  H: number,
  chin: number,
  front: (x: number, z: number) => number,
  detail: 0 | 1 | 2,
  size: number,
): Surface | null {
  const n = form.head.nose;
  if (!n) return null;
  const k = 1 + 0.3 * size;
  const [w, tall] = [n.w * H * k, n.tall * H * k];
  const z = chin + n.z * H;
  // it leans with the muzzle, forwards at the top less than at the bottom
  const y0 = front(0, z);
  const lean = Math.max(
    -0.7,
    Math.min(0.7, (front(0, z + 0.6 * tall) - front(0, z - 0.6 * tall)) / (1.2 * tall)),
  );
  const y = (dz: number, out: number) => y0 + 0.7 * lean * dz - out;
  const f = new ShapeField();
  for (const s of [1, -1])
    f.add(
      ellipsoidShape(
        [s * 0.48 * w, y(0.18 * tall, 0.1 * w), z + 0.18 * tall],
        [0.56 * w, 0.5 * w, 0.82 * tall],
      ),
      0.6 * w,
    );
  f.add(
    ellipsoidShape([0, y(-0.5 * tall, 0.02 * w), z - 0.5 * tall], [0.42 * w, 0.4 * w, 0.62 * tall]),
    0.5 * w,
  );
  if (detail > 0)
    for (const s of [1, -1])
      f.cut(
        ellipsoidShape(
          [s * 0.52 * w, y(-0.2 * tall, 0.55 * w), z - 0.2 * tall],
          [0.17 * w, 0.22 * w, 0.24 * tall],
        ),
        0.09 * w,
      );
  const cell = [0.24, 0.15, 0.1][detail] * w;
  const { min, max } = f.bounds(2 * cell);
  const net = surfaceNet(f, { min, max, cell });
  return surfaceOf(net.positions, net.quads);
}

/** A thin tapering thread through points. */
function thread(points: readonly Vec3[], r: number, around: number): Surface {
  const s = surfaceOf([], []);
  const n = points.length - 1;
  const rows = points.map((p, i) => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(n, i + 1)]];
    const d = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const u = normalize3(cross3(d, Math.abs(d[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]));
    const v = cross3(d, u);
    const w = r * (1 - 0.8 * (i / n));
    return Array.from({ length: around }, (_, q) => {
      const g = (2 * Math.PI * q) / around;
      s.positions.push(
        ...([0, 1, 2].map((k) => p[k] + (u[k] * Math.cos(g) + v[k] * Math.sin(g)) * w) as Vec3),
      );
      return s.positions.length / 3 - 1;
    });
  });
  const put = (f: number[]) => {
    s.faces.push(f);
    s.materials.push(0);
  };
  for (let i = 0; i < n; i++)
    for (let q = 0; q < around; q++) {
      const t = (q + 1) % around;
      put([rows[i][q], rows[i][t], rows[i + 1][t], rows[i + 1][q]]);
    }
  put([...rows[0]].reverse());
  put([...rows[n]]);
  return s;
}

/** Whiskers and the line from the nose to the mouth, each with the place of the skin it moves with. */
export function whiskers(
  form: SpeciesForm,
  H: number,
  chin: number,
  front: (x: number, z: number) => number,
  detail: 0 | 1 | 2,
): { surface: Surface; root: Vec3 | null }[] {
  const f = form.head;
  const out: { surface: Surface; root: Vec3 | null }[] = [];
  const on = (x: number, z: number, o = 0): Vec3 => [x * H, front(x * H, chin + z * H) - o * H, chin + z * H];
  if (f.nose) {
    // each piece moves with the lip it lies on
    const top = f.nose.z - 0.8 * f.nose.tall;
    const low = f.mouth.z + 0.032;
    const pts = Array.from({ length: 6 }, (_, i) => on(0, mix(top, low, i / 5), 0.001));
    if (top > low) out.push({ surface: thread(pts, 0.0085 * H, 6), root: null });
  }
  if (f.whiskers > 0 && detail > 0)
    for (const s of [1, -1])
      for (const [i, a] of [14, 0, -15].entries()) {
        const root = on(s * (0.72 * f.muzzle.w), f.muzzle.z + 0.028 - 0.028 * i, 0);
        const L = f.whiskers * H * (i === 1 ? 1.08 : 1);
        const pts = Array.from({ length: 9 }, (_, q): Vec3 => {
          const t = q / 8;
          const c = Math.cos(a * DEG);
          return [
            root[0] + s * L * t * c * 0.96,
            root[1] + L * (0.34 * t * t - 0.1 * t),
            root[2] + L * (Math.sin(a * DEG) * t - 0.16 * t * t),
          ];
        });
        out.push({ surface: thread(pts, 0.0036 * H, 5), root });
      }
  return out;
}

/** The colours of a coat at a place: how much of the second colour, of the dark one and of the inner one. */
export interface CoatTone {
  second: number;
  dark: number;
  inner: number;
}
const TONE = (): CoatTone => ({ second: 0, dark: 0, inner: 0 });

/** The coat of a head, by the place alone (character space). */
export function headCoat(design: CharacterDesign, H: number, chin: number): (p: Readonly<Vec3>) => CoatTone {
  const form = formOf(design.species);
  if (!form) return TONE;
  const f = form.head;
  const m = f.muzzle;
  const pattern = design.coat.pattern;
  const [w, tall] = [m.w, m.tall];
  return (p) => {
    const sx = p[0] / H;
    const x = Math.abs(sx);
    const y = p[1] / H;
    const z = (p[2] - chin) / H;
    const out = TONE();
    const front = ease(-0.05, -0.22, y);
    if (pattern === 'plain') return out;
    if (pattern === 'spots') {
      out.second = front * ease(1.1, 0.95, Math.hypot(x / 0.36, (z - 0.2) / 0.17));
      const spots: [number, number, number, number][] = [
        [0.16, -0.12, 0.93, 0.09],
        [-0.1, 0.05, 0.98, 0.055],
        [-0.27, -0.2, 0.8, 0.065],
        [0.36, 0.05, 0.62, 0.075],
        [-0.38, 0.12, 0.5, 0.09],
        [0.2, 0.36, 0.72, 0.11],
        [-0.12, 0.41, 0.52, 0.11],
        [0.3, 0.3, 0.42, 0.085],
        [-0.28, 0.32, 0.76, 0.08],
      ];
      for (const [a, b, c, r] of spots)
        out.dark = Math.max(out.dark, ease(r + 0.03, r - 0.025, Math.hypot(sx - a, y - b, z - c)));
      return out;
    }
    // the muzzle, the lips and the chin are pale
    const rim = Math.hypot(x / (w + 0.045), (z - m.z + 0.03) / (tall + (z > m.z ? 0.045 : 0.1)));
    let pale = ease(1.1, 0.95, rim);
    if (z < m.z) pale = Math.max(pale, ease(w + 0.09, w + 0.04, x) * ease(0.3, 0.2, z));
    // the coat's own colour again before the neck, but for a throat that runs into the chest
    if (pattern !== 'mask') pale *= ease(0, 0.09, z);
    if (pattern === 'mask') {
      // white from the mouth out over the cheeks, up to a line under the eyes
      const line = 0.245 + 0.62 * Math.max(0, x - 0.07) - 0.5 * Math.max(0, x - 0.3);
      pale = ease(line + 0.018, line - 0.018, z);
    }
    if (pattern === 'patches') {
      const blaze = 0.03 + 0.045 * ease(0.55, 0.3, z);
      pale = Math.max(pale, ease(blaze + 0.02, blaze - 0.01, x) * ease(1.0, 0.86, z));
      const eye = Math.hypot((sx - f.eye.x - 0.03) / 0.21, (z - f.eye.z - 0.03) / 0.25, (y + 0.3) / 0.35);
      out.dark = ease(1.08, 0.94, eye) * (1 - pale);
    }
    if (pattern === 'tabby') {
      const stripe = (d: number, half: number) => ease(half + 0.011, half - 0.006, d);
      const top = ease(0.66, 0.75, z) * front;
      const taper = 0.02 * ease(0.66, 0.8, z);
      out.dark =
        Math.max(stripe(x, taper), stripe(Math.abs(x - 0.085 - 0.1 * (z - 0.75)), 0.85 * taper)) * top;
      const back = ease(-0.08, 0.02, y);
      const bands = Math.abs(((z * 6.2 + 0.3) % 1) - 0.5);
      out.dark = Math.max(out.dark, back * ease(0.17, 0.11, bands) * ease(0.12, 0.2, x) * ease(0.1, 0.2, z));
      const cheek = Math.min(Math.abs(z - 0.35 - 0.25 * (x - 0.38)), Math.abs(z - 0.25 - 0.2 * (x - 0.38)));
      out.dark = Math.max(
        out.dark,
        stripe(cheek, 0.014 * ease(0.3, 0.36, x)) * ease(0.3, 0.33, x) * ease(-0.32, -0.2, y) * (1 - back),
      );
    }
    // a throat of another colour is as wide as the chest's
    const side = pattern === 'mask' && z < 0.1 ? Math.max(front, ease(0, -0.06, y)) : front;
    out.second = Math.max(out.second, side * pale);
    return out;
  };
}

/** The coat of the body in the modelling pose; places in heights of the body. */
export function bodyCoat(
  design: CharacterDesign,
  at: {
    h: number;
    hipZ: number;
    chestZ: number;
    /** How far a place is down an arm or a leg: 0 above the wrist or ankle … 1 at them. */
    mitten: (p: Readonly<Vec3>) => { hand: number; foot: number };
  },
): (p: Readonly<Vec3>) => CoatTone {
  const form = formOf(design.species);
  if (!form) return TONE;
  const { pattern } = design.coat;
  const { h } = at;
  return (p) => {
    const out = TONE();
    if (pattern === 'plain') return out;
    const x = Math.abs(p[0]) / h;
    const y = p[1] / h;
    const mid = (at.hipZ + at.chestZ) / 2;
    const tall = 0.62 * (at.chestZ - at.hipZ) + 0.06 * h;
    const { hand, foot } = at.mitten(p);
    const up = pattern === 'mask' && p[2] > mid;
    if (p[2] > at.hipZ - 0.08 * h)
      out.second =
        ease(1.08, 0.94, Math.hypot(x / 0.085, (p[2] - mid) / (up ? 3 * tall : tall))) * ease(0, -0.02, y);
    if (design.species === 'fox') out.dark = Math.max(hand, foot);
    if (design.species === 'cat' || design.species === 'dog') out.second = Math.max(out.second, hand, foot);
    if (pattern === 'tabby') {
      const bands = Math.abs((((p[2] / h) * 13) % 1) - 0.5);
      out.dark = ease(0.17, 0.1, bands) * ease(0.0, 0.02, Math.max(y, x - 0.085)) * (1 - out.second);
    }
    if (pattern === 'patches') {
      const spot = Math.hypot((p[0] / h + 0.05) / 0.07, (p[2] / h - 0.42) / 0.075, (y - 0.06) / 0.07);
      out.dark = ease(1.1, 0.92, spot) * (1 - out.second);
    }
    if (pattern === 'spots')
      for (const [a, b, c, r] of [
        [0.12, 0.06, 0.4, 0.035],
        [-0.1, 0.09, 0.32, 0.03],
        [-0.15, 0, 0.44, 0.028],
        [0.05, 0.12, 0.25, 0.034],
      ])
        out.dark = Math.max(
          out.dark,
          ease(r + 0.01, r - 0.005, Math.hypot(p[0] / h - a, y - b, p[2] / h - c)),
        );
    return out;
  };
}

/** The coat of an ear by the place along it and in its hollow. */
export function earCoat(design: CharacterDesign, along: number, inner: number): CoatTone {
  const out = TONE();
  out.inner = inner;
  const e = formOf(design.species)?.ear;
  if (design.species === 'fox') out.dark = ease(0.5, 0.62, along) * (1 - inner);
  else if (design.species === 'dog') out.dark = 1 - inner;
  else if (e?.kind === 'horn') {
    out.inner = 1;
    // rings of a horn
    out.second = 0;
    out.dark = 0.25 * ease(0.2, 0.05, Math.abs(((along * 5) % 1) - 0.5));
  }
  return out;
}

/** The coat of a tail by the place along and round it. */
export function tailCoat(design: CharacterDesign): (t: number, round: number) => CoatTone {
  const { species } = design;
  const { pattern } = design.coat;
  return (t, g) => {
    const out = TONE();
    // locks of the two colours reach into each other
    const jag = 0.045 * Math.abs((((g * 5) / (2 * Math.PI)) % 1) - 0.5) * 2;
    if (species === 'fox') out.second = ease(0.66 + jag, 0.7 + jag, t);
    else if (species === 'mouse') out.inner = ease(0, 0.08, t);
    else if (species === 'dog') out.second = pattern === 'patches' ? ease(0.6 + jag, 0.66 + jag, t) : 0;
    else if (species === 'rabbit') out.second = 1;
    else if (pattern === 'tabby') {
      const b = Math.abs(((t * 6) % 1) - 0.5);
      out.dark = Math.max(ease(0.2, 0.13, b), ease(0.86, 0.9, t));
    }
    return out;
  };
}

const linear = (hex: string): Vec3 =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Vec3;

/** The colour of a coat's material: the lightest of its colours, which the vertex colours darken. */
export function coatBase(design: CharacterDesign): string {
  const { coat, skin } = design;
  const all = [skin, coat.second, coat.inner, coat.dark];
  const c = [1, 3, 5].map((i) => Math.max(...all.map((x) => parseInt(x.slice(i, i + 2), 16))));
  return `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** Factors on the coat's material for a tone (linear). */
export function coatPaint(design: CharacterDesign): (t: CoatTone) => Vec3 {
  const base = linear(coatBase(design));
  const of = (hex: string) => linear(hex).map((x, i) => x / Math.max(0.002, base[i])) as Vec3;
  const { coat } = design;
  const main = of(design.skin);
  const layers: [keyof CoatTone, Vec3][] = [
    ['dark', of(coat.dark)],
    ['second', of(coat.second)],
    ['inner', of(coat.inner)],
  ];
  return (t) => {
    let c = main;
    for (const [k, x] of layers) if (t[k] > 0) c = c.map((v, i) => mix(v, x[i], Math.min(1, t[k]))) as Vec3;
    return c;
  };
}
