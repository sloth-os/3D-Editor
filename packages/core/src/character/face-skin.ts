import type { Vec3 } from '../math/types';
import { SIDES } from '../desk/characters/rig';
import { coatBase, coatPaint, earCoat, headCoat, type CoatTone } from './creature';
import type { FaceMesh } from './face';
import type { FaceMeasures, LidOpening } from './face-measures';
import type { CharacterDesign } from './spec';
import type { SkinWeights } from './weights';

/*
 * What the skin of the head is bound to, and its colouring: lids that turn just as far as closing asks
 * of each place on their edge, a jaw that takes the lower lip and the chin along, and red where blood
 * is near the skin.
 */

const ease = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Turn of the lids' bones (radians about X) at which the eye is shut: upper down, lower up. */
export function lidTurns(l: LidOpening): { upper: number; lower: number } {
  return { upper: l.upper - l.closed, lower: l.lower - l.closed };
}

/** Weight with which a place turns by `want` when its bone turns by `full` and the skin is blended straight. */
function share(want: number, full: number): number {
  const t = Math.min(Math.abs(want / full), 1);
  if (t <= 0) return 0;
  const a = t * Math.abs(full);
  const tan = Math.tan(a);
  const [s, c] = [Math.sin(Math.abs(full)), Math.cos(full)];
  // tan(a) = w s / (1 − w + w c)
  return Math.min(1, tan / (s + tan * (1 - c)));
}

/** How far the jaw takes the skin at `p` along. */
export function jawShare(m: FaceMeasures, p: Readonly<Vec3>): number {
  const { H } = m;
  const down = ease(m.mouth.z + 0.055 * H, m.mouth.z - 0.055 * H, p[2]);
  const front = ease(0.0 * H, -0.2 * H, p[1]);
  // an animal's throat is thick: it begins further forward and higher
  const [lo, hi] = m.ears ? [-0.02, 0.09] : [-0.1, -0.01];
  const neck = ease(m.chin + lo * H, m.chin + hi * H, p[2] - 0.35 * (p[1] + 0.2 * H));
  return down * front * neck;
}

/** How far past the line on which they meet the upper lids go, so that a glance up leaves no gap. */
export const LID_OVER = 7 * (Math.PI / 180);

/** The shape keys that lay the skin of a shut lid smoothly on its ball: blended straight, it would fold. */
export const LID_KEYS = { L: 'lidShutLeft', R: 'lidShutRight' } as const;
/** The same for lids torn open, by LID_WIDE. */
export const LID_WIDE_KEYS = { L: 'lidWideLeft', R: 'lidWideRight' } as const;
export const LID_WIDE = 20 * (Math.PI / 180);

/** How much of an eye's glance up or down each lid follows. */
export const LID_FOLLOWS = { upper: 0.55, lower: 0.35 } as const;

export function lidShifts(
  face: FaceMesh,
  groups: ReadonlyMap<string, Float32Array>,
): Map<string, Float32Array> {
  const { info, measures: m, surface } = face;
  const out = new Map<string, Float32Array>();
  const turns = [
    { full: lidTurns(m.lids).upper + LID_OVER, keys: LID_KEYS },
    { full: -LID_WIDE, keys: LID_WIDE_KEYS },
  ];
  for (const { full, keys } of turns)
    for (const S of SIDES) {
      const d = new Float32Array(info.zone.length * 3);
      const upper = groups.get(`lid_upper.${S}`)!;
      const mid = groups.get(`lid_mid.${S}`)!;
      const c = m.eye[S];
      const at = (v: number): Vec3 => [0, 1, 2].map((k) => surface.positions[v * 3 + k] - c[k]) as Vec3;
      // the blend of the turns about X at a vertex, as a complex number over (y, z)
      const blend = (v: number): [number, number] => [
        1 - mid[v] - upper[v] + mid[v] * Math.cos(full / 2) + upper[v] * Math.cos(full),
        mid[v] * Math.sin(full / 2) + upper[v] * Math.sin(full),
      ];
      const rings = face.lids[S];
      const K = rings.length - 1;
      rings[K].forEach((edge, i) => {
        const w = ease(0.02, 0.3, info.half[edge]);
        if (!(w > 0)) return;
        const from = at(rings[0][i]);
        const [er, ei] = blend(edge);
        const e = at(edge);
        const to: Vec3 = [e[0], e[1] * er - e[2] * ei, e[1] * ei + e[2] * er];
        const [rf, rt] = [Math.hypot(...from), Math.hypot(...to)];
        const cos = (from[0] * to[0] + from[1] * to[1] + from[2] * to[2]) / (rf * rt);
        const angle = Math.acos(Math.min(1, Math.max(-1, cos)));
        for (let k = 1; k < K; k++) {
          const v = rings[k][i];
          const p = at(v);
          const [re, im] = blend(v);
          const now: Vec3 = [p[0], p[1] * re - p[2] * im, p[1] * im + p[2] * re];
          // evenly along the arc from the skin that stays to the edge, near the skin from where it lies
          const t = k / K;
          const [a, b] = [
            Math.sin((1 - t) * angle) / Math.sin(angle) / rf,
            Math.sin(t * angle) / Math.sin(angle) / rt,
          ];
          const r = rf + (rt - rf) * ease(0, 0.55, t);
          const g = ease(0, 0.75, t);
          const move = [0, 1, 2].map(
            (q) => ((from[q] * a + to[q] * b) * r * g + p[q] * (1 - g) - now[q]) * w,
          );
          const l = re * re + im * im;
          d[v * 3] = move[0];
          d[v * 3 + 1] = (move[1] * re + move[2] * im) / l;
          d[v * 3 + 2] = (move[2] * re - move[1] * im) / l;
        }
      });
      out.set(keys[S], d);
    }
  return out;
}

/** The dense weights of the head, by bone: `body` (neck and head) with the head's part given to lids and jaw. */
export function faceGroups(face: FaceMesh, body: SkinWeights): Map<string, Float32Array> {
  const n = face.info.zone.length;
  const out = new Map<string, Float32Array>();
  const add = (bone: string, v: number, w: number) => {
    if (!(w > 1e-4)) return;
    let g = out.get(bone);
    if (!g) out.set(bone, (g = new Float32Array(n)));
    g[v] += w;
  };
  const { info, measures: m, surface } = face;
  const turns = lidTurns(m.lids);
  for (let v = 0; v < n; v++) {
    const p: Vec3 = info.root[v] ?? [
      surface.positions[v * 3],
      surface.positions[v * 3 + 1],
      surface.positions[v * 3 + 2],
    ];
    let head = 0;
    const inside = info.zone[v] !== 'skin' && (info.zone[v] !== 'ear' || !!face.ears);
    if (inside) head = 1;
    else
      for (let k = v * 4; k < v * 4 + 4; k++) {
        const b = body.index[k];
        if (b < 0) continue;
        if (body.bones[b] === 'head') head += body.weight[k];
        else add(body.bones[b], v, body.weight[k]);
      }
    if (head <= 0) continue;
    const near = info.near[v];
    const half = info.half[v];
    switch (info.zone[v]) {
      case 'teeth_lower':
      case 'tongue':
        add('jaw', v, 1);
        continue;
      case 'ear': {
        // a creature's ear turns about its root
        const w = face.ears ? ease(0, 0.22, near) : 0;
        if (w > 0) add(`ear.${info.side[v]!}`, v, head * w);
        add('head', v, head * (1 - w));
        continue;
      }
      case 'teeth_upper':
      case 'brow':
        add('head', v, head);
        continue;
      case 'lid':
      case 'lash': {
        const S = info.side[v]!;
        const turn = info.turn[v];
        const up = turn > 0;
        const full = up ? turns.upper : turns.lower;
        const w = share(turn, full) * ease(0, up ? 0.8 : 1, near);
        // the upper lid turns far: its helper half-way keeps blended skin off the ball
        if (up) {
          const far = Math.max(0, 2 * w - 1);
          add(`lid_upper.${S}`, v, head * far);
          add(`lid_mid.${S}`, v, head * (2 * (w - far)));
          add('head', v, head * (1 - far - 2 * (w - far)));
        } else {
          add(`lid_lower.${S}`, v, head * w);
          add('head', v, head * (1 - w));
        }
        continue;
      }
      case 'lip':
      case 'bag': {
        const skin = jawShare(m, p);
        // an open mouth is an oval
        const round = (x: number) => 0.3 * ease(0, 0.6, x) + 0.7 * x;
        const own = half < 0 ? 0.5 + 0.5 * round(-half) : 0.5 * (1 - round(half));
        const w = skin + (own - skin) * ease(0.1, 0.9, near);
        add('jaw', v, head * w);
        add('head', v, head * (1 - w));
        continue;
      }
      default: {
        const w = jawShare(m, p);
        add('jaw', v, head * w);
        add('head', v, head * (1 - w));
      }
    }
  }
  // at most four bones a vertex: the lightest goes, taken off the others first so that nothing jumps
  const all = [...out.values()];
  for (let v = 0; v < n; v++) {
    const held = all.filter((g) => g[v] > 0).sort((a, b) => b[v] - a[v]);
    if (held.length <= 4) continue;
    const off = held[4][v];
    held.forEach((g) => (g[v] = Math.max(0, g[v] - off)));
    const total = held.reduce((t, g) => t + g[v], 0);
    held.forEach((g) => (g[v] /= total));
  }
  return out;
}

const linear = (hex: string): Vec3 =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Vec3;

/** What makes skin of a colour redder, as factors on its linear red, green and blue: less on dark skin. */
export function flush(skin: string): Vec3 {
  const [r, g, b] = linear(skin);
  const light = 0.3 * r + 0.6 * g + 0.1 * b;
  const k = ease(0.03, 0.4, light);
  return [1.04, 0.74 - 0.2 * k, 0.72 - 0.2 * k];
}

const beardShade = ({ beard }: FaceMesh, v: number): Vec3 => {
  const i = 4 * (v - beard!.first);
  return [beard!.colors[i], beard!.colors[i + 1], beard!.colors[i + 2]];
};

/** Vertex colours of the head over its materials (linear RGBA). */
export function faceColors(
  face: FaceMesh,
  design: CharacterDesign,
  beard: (p: Readonly<Vec3>) => number = () => 0,
): number[] {
  const { info, measures: m, surface } = face;
  const { H, chin } = m;
  const red = flush(design.skin);
  const skin = linear(design.skin);
  const lip = linear(design.face.lip_color).map((x, i) => x / Math.max(0.004, skin[i])) as Vec3;
  // the shade of a beard on the skin: thin hair on it, or the roots of thick hair
  const ratio = linear(design.hair.beard_color).map((x, i) => (0.75 * x) / Math.max(0.004, skin[i])) as Vec3;
  const bright = Math.max(...ratio);
  // light hair makes the skin paler, never another colour than the two
  const grown = (design.hair.beard === 'stubble' ? 0.5 : 0.85) * (bright > 1.25 ? 0.45 : 1);
  const roots = ratio.map((x) => x * Math.min(1, 1.25 / bright)) as Vec3;
  const blush = design.face.blush;
  const animal = design.species !== 'person';
  const tone = headCoat(design, H, chin);
  const paint = coatPaint(design);
  const spot = (p: Vec3, c: Vec3, r: Vec3): number =>
    Math.exp(-(((p[0] - c[0]) / r[0]) ** 2) - ((p[1] - c[1]) / r[1]) ** 2 - ((p[2] - c[2]) / r[2]) ** 2);
  const lipPaint = linear(design.face.lip_color).map(
    (x, i) => x / Math.max(0.002, linear(coatBase(design))[i]),
  ) as Vec3;
  const out: number[] = [];
  const at = (x: number, y: number, z: number): Vec3 => [x * H, y * H, z * H];
  for (let v = 0; v < info.zone.length; v++) {
    const p: Vec3 = [surface.positions[v * 3], surface.positions[v * 3 + 1], surface.positions[v * 3 + 2]];
    const zone = info.zone[v];
    let c: Vec3 = [1, 1, 1];
    if (animal && (zone === 'skin' || zone === 'lid' || zone === 'lip' || zone === 'ear')) {
      const t = tone(p);
      if (zone === 'ear') {
        const i = v - face.ears!.first;
        const e = earCoat(design, face.ears!.along[i], face.ears!.inner[i]);
        c = paint(e);
      } else {
        for (const S of SIDES)
          t.inner = Math.max(
            t.inner,
            0.9 *
              blush *
              spot(p, [m.eye[S][0] * 1.32, -0.36 * H, m.eye[S][2] - 0.2 * H], at(0.09, 0.2, 0.06)),
          );
        c = paint(t);
        if (zone === 'lid') c = c.map((x) => x * (1 - 0.14 * ease(0.3, 0.95, info.near[v]))) as Vec3;
        const l = info.lip[v];
        if (l > 0) {
          const k = 0.8 * ease(0.6, 1.2, l);
          const dark = 1 - 0.85 * Math.max(0, l - 1);
          c = c.map((x, j) => (x + (Math.min(lipPaint[j], x) - x) * k) * dark) as Vec3;
        }
      }
    } else if (zone === 'skin' || zone === 'lid' || zone === 'lip' || zone === 'ear') {
      let a = 0;
      if (zone === 'ear') a = 0.35 + 0.35 * blush;
      else {
        for (const S of SIDES)
          a +=
            (0.18 + 0.75 * blush) *
            spot(p, [m.eye[S][0] * 1.32, -0.36 * H, chin + 0.265 * H], at(0.1, 0.2, 0.075));
        a += (0.18 + 0.55 * blush) * spot(p, m.nose, at(0.07 * m.noseK, 0.09, 0.06 * m.noseK));
        a += 0.14 * spot(p, [0, -0.38 * H, chin + 0.03 * H], at(0.09, 0.12, 0.06));
        if (zone === 'lid') a += 0.25 * ease(0.2, 0.9, info.near[v]);
      }
      a = Math.min(1, a);
      c = red.map((x) => 1 + (x - 1) * a) as Vec3;
      const hair = zone === 'ear' ? 0 : grown * beard(p) * (1 - Math.min(1, info.lip[v]));
      if (hair > 0) c = c.map((x, i) => x + (Math.min(1.6, roots[i]) - x) * hair) as Vec3;
      const l = info.lip[v];
      if (l > 0) {
        // over 1: into the shade between the lips
        const k = Math.min(1, l);
        const dark = 1 - 0.85 * Math.max(0, l - 1);
        c = c.map((x, i) => (x + (lip[i] - x) * k) * dark) as Vec3;
      }
    } else if (zone === 'teeth_upper' || zone === 'teeth_lower') {
      // darker towards the back of the mouth
      const k = 1 - 0.3 * ease(0.03 * H, 0.14 * H, p[1] - face.front(0, m.mouth.z));
      c = [k, k, k];
    } else if (zone === 'bag') {
      const k = 1 - 0.8 * ease(0.02 * H, 0.14 * H, p[1] - face.front(p[0], m.mouth.z));
      c = [k, k, k];
    }
    if (face.strands && v >= face.strands.first) {
      const o = 4 * (v - face.strands.first);
      if (o < face.strands.colors.length) c = face.strands.colors.slice(o, o + 3) as Vec3;
    } else if (zone === 'beard') c = beardShade(face, v);
    out.push(c[0], c[1], c[2], 1);
  }
  return out;
}

/** Vertex colours of the body: redder knuckles, elbows, knees, heels and toes. `at` gives how red a place is (0…1). */
export function bodyColors(
  positions: readonly number[],
  design: CharacterDesign,
  at: (p: Vec3) => number,
  coat: ((p: Readonly<Vec3>) => CoatTone) | null = null,
): number[] {
  const red = flush(design.skin);
  const out: number[] = [];
  if (coat) {
    const paint = coatPaint(design);
    for (let v = 0; v < positions.length; v += 3)
      out.push(...paint(coat([positions[v], positions[v + 1], positions[v + 2]])), 1);
    return out;
  }
  for (let v = 0; v < positions.length; v += 3) {
    const a = Math.min(1, at([positions[v], positions[v + 1], positions[v + 2]]));
    out.push(...red.map((x) => 1 + (x - 1) * a), 1);
  }
  return out;
}
