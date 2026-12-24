import type { Vec3 } from '../math/types';
import type { FaceInfo, FaceMesh } from './face';

/*
 * The shape keys of a face: for each movement of a muscle, how far every place on the face moves at
 * its full strength. Skin slides along the face's own surface instead of moving straight, so that a
 * smile goes round the cheek. Named after the blend shapes face capture uses, so that recorded faces
 * find them; brows are parted into left and right as well.
 */

const SIDED = [
  'mouthSmile',
  'mouthFrown',
  'mouthStretch',
  'mouthUpperUp',
  'mouthLowerDown',
  'cheekSquint',
  'noseSneer',
  'browDown',
  'browInnerUp',
  'browOuterUp',
] as const;
const SINGLE = [
  'mouthPucker',
  'mouthFunnel',
  'mouthPress',
  'mouthRollUpper',
  'mouthRollLower',
  'mouthShrugLower',
  'mouthLeft',
  'mouthRight',
  'cheekPuff',
  'tongueOut',
  'tongueUp',
] as const;

/** The names of the head's shape keys, in their order. */
export const FACE_KEYS: readonly string[] = [...SIDED.flatMap((k) => [`${k}Left`, `${k}Right`]), ...SINGLE];

const ease = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const bell = (x: number, r: number): number => Math.exp(-((x / r) * (x / r)));

/** Movement of a place: along the surface to the side and up, and straight out of the face. */
interface Move {
  x: number;
  z: number;
  /** Towards the front (metres). */
  out: number;
}

/** Moves of every key at a vertex. */
function moveOf(key: string, face: FaceMesh, info: FaceInfo, v: number, p: Readonly<Vec3>): Move | null {
  const m = face.measures;
  const { H, chin } = m;
  const M = m.mouth;
  const zone = info.zone[v];
  const side = key.endsWith('Left') ? 1 : key.endsWith('Right') ? -1 : 0;
  const base =
    side && !key.startsWith('mouthLeft') && !key.startsWith('mouthRight')
      ? key.replace(/(Left|Right)$/, '')
      : key;
  if (zone === 'tongue') {
    const tip = 1 - info.near[v];
    if (base === 'tongueOut')
      return { x: 0, z: H * (0.012 * tip - 0.05 * tip ** 5), out: 0.19 * H * tip ** 0.8 };
    if (base === 'tongueUp') return { x: 0, z: 0.055 * H * tip ** 1.6, out: 0.008 * H * tip };
    return null;
  }
  if (base === 'tongueOut' || base === 'tongueUp') return null;
  // the lower teeth make way for a lip drawn in,
  if (zone === 'teeth_lower' && base === 'mouthRollLower') return { x: 0, z: -0.03 * H, out: -0.03 * H };
  if (zone === 'ear' || zone === 'lash' || zone === 'teeth_upper' || zone === 'teeth_lower') return null;
  // the lids turn with their bones: the skin pushed against them stops there
  const calm = zone === 'lid' ? 1 - ease(0.25, 0.85, info.near[v]) : 1;
  if (calm <= 0) return null;
  const mouth = zone === 'lip' || zone === 'bag';
  const s = side || 1;
  const t = (s * p[0]) / M.half;
  const dz = p[2] - M.z;
  /** +1 on the upper lip and above, −1 on the lower one and below. */
  const half = mouth
    ? Math.min(1, Math.max(-1, 1.6 * info.half[v]))
    : Math.min(1, Math.max(-1, dz / (0.03 * H)));
  const up = Math.max(0, half);
  const down = Math.max(0, -half);
  /** Weight of the corner of one side: grows along the lips, fades in the cheek. */
  const corner = t <= 0 ? 0 : t < 1 ? t * t * (1.6 - 0.6 * t * t) : bell((t - 1) * M.half, 0.12 * H);
  /** How far a lip moves up or down along the mouth: most in the middle, nothing past the corners. */
  const across = Math.abs(t) < 1 ? 1 - 0.7 * t * t : 0.3 * bell((Math.abs(t) - 1) * M.half, 0.05 * H);
  const tall = (above: number, below: number) => bell(dz, (dz > 0 ? above : below) * H);
  const middle = (r: number) => bell(p[0], r * M.half);
  const front = ease(0.02 * H, -0.12 * H, p[1]);
  const spot = (x: number, z: number, rx: number, rz: number) =>
    front * bell(p[0] - x * H, rx * H) * bell(p[2] - chin - z * H, rz * H);
  const ex = Math.abs(m.eye.L[0]) / H;
  const cheekZ = (m.eye.L[2] - chin) / H - 0.17;
  let out: Move;
  switch (base) {
    case 'mouthSmile': {
      const w = corner * tall(0.11, 0.1) * front;
      const apple = spot(s * ex * 1.2, cheekZ + 0.02, 0.1, 0.075);
      const tuck = bell(t - 1.12, 0.2) * tall(0.045, 0.045);
      // the middle of the lips tightens a little against the teeth
      const flat = middle(0.7) * tall(0.05, 0.05);
      out = {
        x: s * H * (0.052 * w + 0.012 * apple),
        z: H * (0.066 * w + 0.022 * apple - 0.007 * flat),
        out: H * (0.026 * apple - 0.012 * tuck - 0.004 * flat),
      };
      break;
    }
    case 'mouthFrown': {
      const w = corner * tall(0.09, 0.11) * front;
      out = {
        x: s * H * 0.006 * w,
        z: H * (-0.066 * w + 0.008 * middle(0.6) * tall(0.05, 0.06)),
        out: H * (0.008 * middle(0.7) * bell(dz + 0.04 * H, 0.04 * H) - 0.008 * w),
      };
      break;
    }
    case 'mouthStretch': {
      const w = corner * tall(0.09, 0.09) * front;
      out = { x: s * H * 0.06 * w, z: -0.016 * H * w, out: -0.006 * H * w };
      break;
    }
    case 'mouthUpperUp': {
      const w = ease(-0.6, 0.6, t) * across * up * (dz > 0.02 * H ? tall(0.085, 1) : 1) * front;
      out = { x: 0, z: 0.06 * H * w, out: 0.006 * H * w };
      break;
    }
    case 'mouthLowerDown': {
      const w = ease(-0.6, 0.6, t) * across * down * (dz < -0.03 * H ? tall(1, 0.09) : 1) * front;
      out = { x: 0, z: -0.05 * H * w, out: 0.008 * H * w };
      break;
    }
    case 'cheekSquint': {
      const w = spot(s * ex * 1.12, cheekZ + 0.055, 0.115, 0.06);
      out = { x: 0, z: 0.036 * H * w, out: 0.022 * H * w };
      break;
    }
    case 'noseSneer': {
      const nz = (m.nose[2] - chin) / H;
      const w = spot(s * 0.052, nz + 0.01, 0.045, 0.055);
      const lip = bell(t - 0.5, 0.35) * up * tall(0.1, 1) * front;
      const root = spot(s * 0.05, nz + 0.14, 0.05, 0.05);
      out = {
        x: -s * 0.004 * H * w,
        z: H * (0.026 * w + 0.03 * lip - 0.012 * root),
        out: H * (0.012 * w + 0.012 * root),
      };
      break;
    }
    case 'browDown':
    case 'browInnerUp':
    case 'browOuterUp': {
      const a = (s * p[0] - ex * H) / (0.115 * H);
      const line = m.eye.L[2] + m.brow;
      const near =
        zone === 'brow'
          ? s * p[0] > 0
            ? 1
            : 0
          : 0.62 *
            front *
            bell(p[2] - line, (p[2] > line ? 0.11 : 0.1) * H) *
            ease(-0.03 * H, 0.03 * H, s * p[0]) *
            ease(2.3, 1.1, a);
      if (base === 'browDown') {
        const inner = 1 - ease(-1.1, 0.75, a);
        out = {
          x: -s * 0.024 * H * inner * near,
          z: -H * (0.054 * inner + 0.01 - 0.012 * ease(0.2, 1, a)) * near,
          out: 0.012 * H * inner * near,
        };
      } else if (base === 'browInnerUp') {
        const inner = 1 - ease(-1.05, 0.5, a);
        out = {
          x: -s * 0.012 * H * inner * near,
          z: H * (0.075 * inner - 0.012 * ease(0.2, 1, a)) * near,
          out: 0,
        };
      } else {
        const outer = ease(-1.2, 0.1, a) * (1 - 0.35 * ease(0.5, 1.1, a));
        out = { x: 0, z: 0.07 * H * outer * near, out: 0 };
      }
      break;
    }
    case 'mouthPucker':
    case 'mouthFunnel': {
      const T = Math.abs(p[0]) / M.half;
      const g = (T < 1 ? 1 : bell((T - 1) * M.half, 0.09 * H)) * tall(0.085, 0.085) * front;
      const nose = middle(0.75) * tall(0.055, 0.06);
      out =
        base === 'mouthPucker'
          ? {
              x: -p[0] * 0.55 * g,
              z: dz * 0.3 * nose - M.curve * T ** 1.8 * Math.min(1, g) * (T < 1 ? 1 : 0.6),
              out: 0.052 * H * nose,
            }
          : {
              x: -p[0] * 0.4 * g,
              z:
                H * (0.026 * up - 0.034 * down) * middle(0.95) * tall(0.07, 0.08) -
                M.curve * T ** 1.8 * Math.min(1, g) * (T < 1 ? 1 : 0.6),
              out: 0.034 * H * nose,
            };
      break;
    }
    case 'mouthPress': {
      const w = mouth ? ease(0.35, 1, info.near[v]) : 0;
      out = {
        x: 0.03 * p[0] * w,
        z: -0.5 * (dz - M.curve * Math.abs(t) ** 1.8) * w,
        out: -0.014 * H * w * middle(1.1),
      };
      break;
    }
    case 'mouthRollUpper': {
      const w = mouth ? up * ease(0.4, 1, info.near[v]) * middle(1.1) : 0;
      out = { x: 0, z: -0.45 * Math.max(0, dz) * w, out: -0.022 * H * w };
      break;
    }
    case 'mouthRollLower': {
      const w = mouth ? down * ease(0.4, 1, info.near[v]) * middle(1.1) : 0;
      out = { x: 0, z: (0.014 * H - 0.35 * Math.min(0, dz)) * w, out: -0.026 * H * w };
      break;
    }
    case 'mouthShrugLower': {
      const w = middle(1.1) * front;
      out = {
        x: 0,
        z: H * (0.03 * down * tall(1, 0.1) + 0.02 * up * tall(0.07, 1)) * w,
        out: H * (0.02 * down * bell(dz + 0.02 * H, 0.05 * H)) * w,
      };
      break;
    }
    case 'mouthLeft':
    case 'mouthRight': {
      const way = base === 'mouthLeft' ? 1 : -1;
      const w = bell(p[0] - way * 0.04 * H, 0.24 * H) * tall(0.1, 0.12) * front;
      const u = Math.max(-1, Math.min(1, (way * p[0]) / M.half));
      out = { x: way * 0.075 * H * w, z: 0.022 * H * u * w, out: 0 };
      break;
    }
    case 'cheekPuff': {
      const l = spot(0.235, 0.2, 0.105, 0.095);
      const r = spot(-0.235, 0.2, 0.105, 0.095);
      const tight = mouth ? -0.08 * p[0] : 0;
      out = {
        x: 0.055 * H * (l - r) + tight,
        z: 0,
        out: 0.05 * H * (l + r) + 0.01 * H * middle(1) * tall(0.06, 0.06),
      };
      break;
    }
    default:
      return null;
  }
  return { x: out.x * calm, z: out.z * calm, out: out.out * calm };
}

/** Where every vertex of the head goes at the full strength of each key (metres from its place). */
export function faceShifts(face: FaceMesh): Map<string, Float32Array> {
  const { positions } = face.surface;
  const n = positions.length / 3;
  const out = new Map<string, Float32Array>();
  const least = 1e-5 * face.measures.H;
  for (const key of FACE_KEYS) {
    const d = new Float32Array(n * 3);
    for (let v = 0; v < n; v++) {
      // hair moves with the skin it grows in
      const p: Vec3 = face.info.root[v] ?? [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      if (p[1] > 0.12 * face.measures.H && face.info.zone[v] !== 'tongue') continue;
      const m = moveOf(key, face, face.info, v, p);
      if (!m || Math.abs(m.x) + Math.abs(m.z) + Math.abs(m.out) < least) continue;
      if (face.measures.ears && face.info.zone[v] === 'skin') {
        // the throat under a muzzle stays: seen from the front it lies behind another place
        const hidden = ease(0.01 * face.measures.H, 0.1 * face.measures.H, p[1] - face.front(p[0], p[2]));
        for (const k of ['x', 'z', 'out'] as const) m[k] *= 1 - hidden;
      }
      let y = 0;
      if (face.info.zone[v] !== 'tongue') {
        y = face.front(p[0] + m.x, p[2] + m.z) - face.front(p[0], p[2]);
        const most = 1.4 * Math.hypot(m.x, m.z);
        y = Math.min(most, Math.max(-most, y));
      }
      d[v * 3] = m.x;
      d[v * 3 + 1] = y - m.out;
      d[v * 3 + 2] = m.z;
    }
    out.set(key, d);
  }
  return out;
}
