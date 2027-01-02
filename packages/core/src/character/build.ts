import type { Mat4, Vec3 } from '../math/types';
import { encodeFloat32 } from '../mesh/shape-keys';
import { createMesh, type MeshData } from '../mesh/types';
import type { MaterialData, VertexGroupData } from '../doc/types';
import { hexToLinear } from '../desk/characters/rig';
import { cross3, normalize3, transformPoint3 } from '../math/vec3';
import { SIDES, type Side } from '../desk/characters/rig';
import { surfaceNet } from '../generate/surface-nets';
import { MIXED, SECOND, TRIM, drawnIn, garmentOf, garmentSurface, showing, type Garment } from './clothes';
import { FOOT_SEAM, SHOE_TRIM, footSurface, shoeSurface } from './foot';
import { HAND_SEAM, handSurface } from './hand';
import { EYE_GLINT, EYE_IRIS, EYE_PUPIL, EYE_WHITE, eyeSurface } from './eyes';
import { HEAD_SLOTS, faceMesh, type FaceMesh, type HeadSlot } from './face';
import { faceShifts } from './face-keys';
import { bodyColors, faceColors, faceGroups, lidShifts } from './face-skin';
import { hairSurface } from './hair';
import { beardArea } from './beard';
import { alongChain, tailRoot } from './chains';
import { bodyCoat, coatBase, coatPaint, tailCoat, tailLine, tailSurface, type CoatTone } from './creature';
import { bodyFur, FUR_OF, headFur, strewFur, withFur, type Fur, type FurPlace } from './fur';
import { formOf } from './species';
import type { HairHold } from './hair-lock';
import { strandKindOf } from './hair-styles';
import type { StrandKind } from './strand-pictures';
import { bodyField, bodyShape, loftOf, neckSeam, pastNeck, type BodyShape } from './shape';
import { CLOTHES_SLOT, type CharacterDesign, type ClothesItem, type ClothesSlot } from './spec';
import { hatOf, wornSurface } from './wear';
import { loopAt, mergeSurface, sewLoops, sewOn, surfaceOf, trimSurface, type Surface } from './surface';
import { WeightField, toRest, type SkinWeights, type WeightStyle } from './weights';

/*
 * A character's meshes: skin, head, eyes, brows, hair and one mesh for every garment, each with the
 * weights that bind it to the bones. They depend on nothing but the design.
 */

/** One material of a character: its key among them, its name and its look. */
export interface CharacterMaterial {
  key: string;
  label: string;
  color: string;
  roughness: number;
  /** Light it gives off by itself (a glint in the eye). */
  glow?: number;
  /** It is the material of ribbons with strands: the kind of hair whose picture they bear. */
  strands?: StrandKind;
  /** What the film camera sees of it besides: light under the skin, wet eyes, the shine of hair. */
  film?: FilmLook;
}

type FilmLook = Partial<
  Pick<
    MaterialData,
    | 'subsurface_weight'
    | 'subsurface_radius'
    | 'subsurface_color'
    | 'coat_weight'
    | 'coat_roughness'
    | 'sheen_weight'
    | 'strand_shine'
  >
>;

/** Those of the parts of a body, by the key of the material. */
const BODY_LOOKS: Record<string, FilmLook> = {
  mouth: { coat_weight: 0.5, coat_roughness: 0.3, subsurface_weight: 0.5 },
  tongue: { coat_weight: 0.6, coat_roughness: 0.28, subsurface_weight: 0.5 },
  teeth: { coat_weight: 0.4, coat_roughness: 0.15 },
  nose: { coat_weight: 0.5, coat_roughness: 0.25 },
  eye_white: { coat_weight: 0.8, coat_roughness: 0.08, subsurface_weight: 0.3 },
  iris: { coat_weight: 1, coat_roughness: 0.06 },
  pupil: { coat_weight: 1, coat_roughness: 0.06 },
  hair: { strand_shine: 0.8 },
  hair_roots: { strand_shine: 0.4 },
  hair_strands: { strand_shine: 0.9 },
  beard_strands: { strand_shine: 0.5, sheen_weight: 0.2 },
  brow_strands: { strand_shine: 0.3 },
  lash_strands: { strand_shine: 0.2 },
  fur_strands: { strand_shine: 0.35, sheen_weight: 0.3 },
  brows: { strand_shine: 0.3 },
  beard: { strand_shine: 0.5, sheen_weight: 0.2 },
};
/** The fur of an animal has a soft rim; cloth a little of it. */
const FUR: FilmLook = { sheen_weight: 0.6, strand_shine: 0.15 };
const CLOTH: FilmLook = { sheen_weight: 0.35 };
/** What rain runs off, and polished leather. */
const OILED: FilmLook = { coat_weight: 0.5, coat_roughness: 0.28 };

/** One mesh of a character, at rest. */
export interface CharacterPart {
  name: string;
  mesh: MeshData;
  groups: VertexGroupData[];
  /** Keys of its materials, by slot. */
  materials: string[];
  /** Bones its vertices follow. */
  bones: string[];
  /** Shape keys: how far each vertex goes (x, y, z in metres), by name. */
  keys?: Map<string, Float32Array>;
}

export interface CharacterMeshes {
  shape: BodyShape;
  face: FaceMesh;
  parts: CharacterPart[];
  materials: CharacterMaterial[];
  vertices: number;
  faces: number;
}

/** Cell sizes by detail: of body and clothes (heights), of hands (hand lengths), of head and shoes. */
const CELLS = [
  { body: 0.0165, hand: 0.05, head: 0.042, hair: 0.05, shoe: 0.0085 },
  { body: 0.0112, hand: 0.034, head: 0.027, hair: 0.036, shoe: 0.0056 },
  { body: 0.0078, hand: 0.026, head: 0.019, hair: 0.026, shoe: 0.0042 },
] as const;

/** Darker by `k` for a shade of the same colour ('#rrggbb'). */
function shaded(hex: string, k: number, towards: readonly [number, number, number] = [0, 0, 0]): string {
  const c = [1, 3, 5].map((i, j) => {
    const x = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(x + (towards[j] - x) * k);
  });
  return `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** `t` of the way from one colour to another. */
const blended = (a: string, b: string, t: number): string =>
  shaded(a, t, [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16)) as [number, number, number]);

const ones = (n: number): Float32Array => new Float32Array(n).fill(1);

const TITLES: Partial<Record<ClothesItem, string>> = {
  tshirt: 'T-shirt',
  tank: 'Tank Top',
  sou_wester: "Sou'wester",
  space_helmet: 'Space Helmet',
  wellies: 'Rubber Boots',
};
/** The name of an item as people read it. */
const clothesTitle = (item: ClothesItem): string =>
  TITLES[item] ?? item.charAt(0).toUpperCase() + item.slice(1);

/** Roughness of what is not made of cloth. */
const SHINE: Partial<Record<ClothesItem, number>> = {
  sneakers: 0.6,
  boots: 0.55,
  wellies: 0.32,
  raincoat: 0.38,
  sou_wester: 0.38,
  glasses: 0.35,
  backpack: 0.7,
  helmet: 0.34,
  space_helmet: 0.3,
};

/** Vertex groups of weights, only of the bones that carry something. */
function groupsOf(w: SkinWeights): [string, Float32Array][] {
  const n = w.index.length / 4;
  const dense = new Map<number, Float32Array>();
  for (let i = 0; i < w.index.length; i++) {
    const b = w.index[i];
    if (b < 0) continue;
    let g = dense.get(b);
    if (!g) dense.set(b, (g = new Float32Array(n)));
    g[i >> 2] = w.weight[i];
  }
  return [...dense].sort((a, b) => a[0] - b[0]).map(([b, weights]) => [w.bones[b], weights]);
}

/** The weights of what hangs on `base` and swings with chains of bones, as far as each vertex is held by them. */
function swingGroups(
  shape: BodyShape,
  positions: readonly number[],
  holds: readonly HairHold[],
  base: string,
): [string, Float32Array][] {
  const n = positions.length / 3;
  const out = new Map<string, Float32Array>([[base, new Float32Array(n).fill(1)]]);
  const chains = new Map(shape.skeleton.chains.map((c) => [c.name, c]));
  const rest = out.get(base)!;
  holds.forEach((hold, v) => {
    for (const { name, share } of hold ?? []) {
      const c = chains.get(name);
      if (!c || !(share > 1e-3)) continue;
      const w = alongChain(c.points, [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]);
      w.forEach((x, i) => {
        if (!(x > 1e-3)) return;
        let g = out.get(c.bones[i]);
        if (!g) out.set(c.bones[i], (g = new Float32Array(n)));
        g[v] += x * share;
        rest[v] -= x * share;
      });
    }
    rest[v] = Math.max(0, rest[v]);
  });
  return [...out];
}

/** Gives the vertices from `first` on, as far as they are held by chains, from the bones they have to those. */
function hangOn(
  shape: BodyShape,
  groups: Map<string, Float32Array>,
  positions: readonly number[],
  first: number,
  holds: readonly HairHold[],
): void {
  const swing = swingGroups(shape, positions.slice(3 * first, 3 * (first + holds.length)), holds, '');
  const keep = swing.find(([b]) => b === '')![1];
  for (const g of groups.values()) keep.forEach((k, i) => (g[first + i] *= k));
  for (const [bone, w] of swing) {
    if (!bone) continue;
    const g = groups.get(bone) ?? new Float32Array(positions.length / 3);
    w.forEach((x, i) => (g[first + i] += x));
    groups.set(bone, g);
  }
}

const vertexAt = (s: Surface, v: number): Vec3 => [
  s.positions[v * 3],
  s.positions[v * 3 + 1],
  s.positions[v * 3 + 2],
];

/** Brows: the hair's colour, darker and warmer; under fair or white hair still seen on the skin. */
function browColour(hair: string, skin: string): string {
  const light = (hex: string) =>
    [1, 3, 5].reduce((a, i, j) => a + parseInt(hex.slice(i, i + 2), 16) * [0.3, 0.6, 0.1][j], 0);
  const near = light(hair) > light(skin) - 30 && light(hair) < 215;
  return shaded(hair, near ? 0.42 : light(hair) > 200 ? 0.12 : 0.25, [70, 30, 18]);
}

/** A part as it is put together, before it is a mesh. */
interface Built {
  s: Surface;
  mats: string[];
  rest: number[];
  weights: readonly (readonly [string, Float32Array])[];
  colors: number[];
  uv?: number[];
  normals?: number[];
  keys?: Map<string, Float32Array>;
}

/** Takes the ribbons (faces of the slots `of`) off a part that none of its keys moves by more than `least` metres. */
function splitStill(b: Built, of: ReadonlySet<number>, least: number): [Built, Built | null] {
  const n = b.rest.length / 3;
  const moved = new Uint8Array(n);
  for (const d of b.keys!.values())
    for (let v = 0; v < n; v++)
      if (Math.abs(d[v * 3]) + Math.abs(d[v * 3 + 1]) + Math.abs(d[v * 3 + 2]) > least) moved[v] = 1;
  // the faces of a ribbon follow each other, and each shares an edge with the one before it
  const off = new Uint8Array(b.s.faces.length);
  const { faces, materials } = b.s;
  for (let i = 0; i < faces.length;) {
    if (!of.has(materials[i])) {
      i++;
      continue;
    }
    let end = i + 1;
    while (end < faces.length && of.has(materials[end]) && faces[end][0] === faces[end - 1][3]) end++;
    if (!faces.slice(i, end).some((f) => f.some((v) => moved[v]))) off.fill(1, i, end);
    i = end;
  }
  if (!off.some((x) => x)) return [b, null];
  const gone = new Uint8Array(n);
  faces.forEach((f, i) => off[i] && f.forEach((v) => (gone[v] = 1)));
  const half = (want: 0 | 1): Built => {
    const kept: number[] = [];
    const to = new Int32Array(n).fill(-1);
    for (let v = 0; v < n; v++) if (gone[v] === want) to[v] = kept.push(v) - 1;
    const pick = (x: ArrayLike<number>, size: number): number[] =>
      kept.flatMap((v) => Array.from({ length: size }, (_, d) => x[v * size + d]));
    return {
      s: {
        positions: pick(b.s.positions, 3),
        faces: faces.filter((_, i) => off[i] === want).map((f) => f.map((v) => to[v])),
        materials: materials.filter((_, i) => off[i] === want),
      },
      mats: b.mats,
      rest: pick(b.rest, 3),
      weights: b.weights
        .map(([name, w]) => [name, Float32Array.from(pick(w, 1))] as const)
        .filter(([, w]) => !want || w.some((x) => x > 0)),
      colors: pick(b.colors, 4),
      ...(b.uv && { uv: pick(b.uv, 2) }),
      ...(b.normals && { normals: pick(b.normals, 3) }),
      ...(!want && { keys: new Map([...b.keys!].map(([k, d]) => [k, Float32Array.from(pick(d, 3))])) }),
    };
  };
  return [half(0), half(1)];
}

/** Of the three vertices `v` of a triangle, the place with the shares `k` of them. */
const blend3 = (P: readonly number[], v: readonly number[], k: readonly number[]): Vec3 =>
  [0, 1, 2].map((d) => k[0] * P[v[0] * 3 + d] + k[1] * P[v[1] * 3 + d] + k[2] * P[v[2] * 3 + d]) as Vec3;

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** UV map and normals of a head with ribbons of strands: nothing but those and the beard has any. */
function strandMaps({ strands: k, beard, surface }: FaceMesh): [] | [number[], number[]] {
  if (!k) return [];
  const n = surface.positions.length / 3;
  const uv = new Array<number>(2 * n).fill(0);
  const normals = new Array<number>(3 * n).fill(0);
  k.along.forEach((x, i) => (uv[2 * k.first + i] = x));
  k.normals.forEach((x, i) => (normals[3 * k.first + i] = x));
  if (beard) k.beardAlong.forEach((x, i) => (uv[2 * beard.first + i] = x));
  return [uv, normals];
}

/** How red the skin of the body is at a place in the modelling pose: over the bones of the joints, at the fingertips. */
function redness(shape: BodyShape): (p: Readonly<Vec3>) => number {
  const { h, skeleton: sk } = shape;
  const spots: { c: Vec3; r: number; k: number }[] = [];
  const spot = (bone: string, k: number, r: number, shift: Vec3 = [0, 0, 0]) => {
    const b = [...sk.bones].find((x) => x.name === bone);
    if (!b) return;
    const c = transformPoint3(sk.model.get(bone)!, b.head);
    spots.push({ c: [c[0] + shift[0] * h, c[1] + shift[1] * h, c[2] + shift[2] * h], r: r * h, k });
  };
  for (const S of SIDES) {
    spot(`forearm.${S}`, 0.5, 0.022, [0, 0.016, 0]);
    spot(`shin.${S}`, 0.5, 0.03, [0, -0.028, 0]);
    for (const f of ['index', 'middle', 'ring', 'pinky']) {
      spot(`${f}.1.${S}`, 0.4, 0.009);
      spot(`${f}.2.${S}`, 0.35, 0.006);
      spot(`${f}.3.${S}`, 0.4, 0.008);
    }
    spot(`toe.${S}`, 0.4, 0.03);
  }
  return (p) => {
    let a = 0;
    for (const { c, r, k } of spots) {
      const d = ((p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2) / (r * r);
      if (d < 6) a += k * Math.exp(-d);
    }
    return a;
  };
}

/** The coat of a creature's body, with its paws. */
function coatOf(shape: BodyShape): (p: Readonly<Vec3>) => CoatTone {
  const m = shape.skeleton.marks;
  const past = ({ axis }: BodyShape['arm']['L'], p: Readonly<Vec3>, from: number, to: number): number => {
    const d = [0, 1, 2].map((k) => axis.to[k] - axis.from[k]);
    const l = Math.hypot(d[0], d[1], d[2]);
    const t = [0, 1, 2].reduce((a, k) => a + ((p[k] - axis.from[k]) * d[k]) / l, 0) / l;
    const x = Math.min(1, Math.max(0, (t - from) / (to - from)));
    return x * x * (3 - 2 * x);
  };
  /** How far a place lies beside the line of a limb. */
  const off = ({ axis }: BodyShape['arm']['L'], p: Readonly<Vec3>): number => {
    const d = normalize3([0, 1, 2].map((k) => axis.to[k] - axis.from[k]) as Vec3);
    const v = [0, 1, 2].map((k) => p[k] - axis.from[k]) as Vec3;
    return Math.hypot(...cross3(v, d));
  };
  return bodyCoat(shape.design, {
    h: shape.h,
    hipZ: m.hipZ,
    chestZ: m.chestZ,
    mitten: (p) => {
      const S: Side = p[0] >= 0 ? 'L' : 'R';
      const down = p[2] < m.hipZ - 0.1 * shape.h && Math.abs(p[0]) < 3.2 * m.hipX;
      return down
        ? { hand: 0, foot: past(shape.leg[S], p, 0.62, 0.7) }
        : { hand: off(shape.arm[S], p) < 0.075 * shape.h ? past(shape.arm[S], p, 0.66, 0.74) : 0, foot: 0 };
    },
  });
}

/** Leaves every vertex its four strongest bones, the most a game engine or a glTF file takes; in place. */
function strongestFour(groups: readonly (readonly [string, Float32Array])[]): void {
  if (groups.length < 5) return;
  for (let v = 0; v < groups[0][1].length; v++) {
    const held: Float32Array[] = [];
    for (const [, w] of groups) if (w[v] > 0) held.push(w);
    if (held.length < 5) continue;
    held.sort((a, b) => b[v] - a[v]);
    let all = 0;
    held.forEach((w, i) => (i < 4 ? (all += w[v]) : (w[v] = 0)));
    for (const w of held.slice(0, 4)) w[v] /= all;
  }
}

/** The skin of body, hands and feet as one surface, open at the neck. */
function skinSurface(
  shape: BodyShape,
  cells: (typeof CELLS)[number],
  shod: boolean,
  gloved = false,
): Surface {
  const h = shape.h;
  const cell = cells.body * h;
  const f = bodyField(shape);
  const { min, max } = f.bounds(2 * cell);
  const m = shape.skeleton.marks;
  const neck = pastNeck(shape);
  max[2] = Math.max(neckSeam(shape), m.shZ + shape.arm.L.sections[0].w) + 3 * cell;
  const net = surfaceNet(f, { min, max, cell });
  let s = trimSurface(surfaceOf(net.positions, net.quads), (p) => -neck(p));
  for (const S of SIDES) {
    const { from, to } = shape.arm[S].axis;
    const L = shape.skeleton.hands[S].length;
    const len = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const arm = loftOf(shape.arm[S]).value;
    // how far past the seam, on the arm only (the plane of the cut meets the thigh too)
    const past = (p: Readonly<Vec3>) =>
      Math.min(
        ((p[0] - from[0]) * (to[0] - from[0]) + (p[2] - from[2]) * (to[2] - from[2])) / len -
          (len - HAND_SEAM * L),
        0.03 * h - arm(p[0], p[1], p[2]),
      );
    s = trimSurface(s, (p) => -past(p) - 0.45 * cell);
    const hand = handSurface(shape, S, cells.hand * L);
    if (gloved) hand.materials.fill(1);
    sewOn(s, hand, past, 0.6 * cell);
    if (shod) continue;
    const leg = shape.leg[S].axis;
    const long = Math.hypot(leg.to[0] - leg.from[0], leg.to[2] - leg.from[2]);
    const down = (p: Readonly<Vec3>) =>
      p[0] >= 0 === (S === 'L')
        ? ((p[0] - leg.from[0]) * (leg.to[0] - leg.from[0]) +
            (p[2] - leg.from[2]) * (leg.to[2] - leg.from[2])) /
            long -
          (m.hipZ - m.ankleZ - FOOT_SEAM * h)
        : -1;
    s = trimSurface(s, (p) => -down(p) - 0.45 * cell);
    sewOn(s, footSurface(shape, S, 0.4 * cell), down, 0.6 * cell);
  }
  return s;
}

/** Everything a design is made of: its meshes, weighted, and its materials. */
export function characterMeshes(design: CharacterDesign): CharacterMeshes {
  const shape = bodyShape(design);
  const cells = CELLS[design.detail];
  const h = design.height;
  const H = shape.skeleton.marks.headH;
  const cell = cells.body * h;
  const field = new WeightField(shape);
  const parts: CharacterPart[] = [];
  const materials: CharacterMaterial[] = [];
  const material = (key: string, label: string, color: string, roughness: number): string => {
    if (!materials.some((x) => x.key === key))
      materials.push({ key, label, color, roughness, ...(BODY_LOOKS[key] && { film: BODY_LOOKS[key] }) });
    return key;
  };
  const strandsOf = (key: string, label: string, color: string, kind: StrandKind): string => {
    material(key, label, color, 0.5);
    materials.find((x) => x.key === key)!.strands = kind;
    return key;
  };
  const put = (
    name: string,
    s: Surface,
    mats: string[],
    rest: number[],
    weights: readonly (readonly [string, Float32Array])[],
    colors: number[] | null = null,
    uv: number[] | null = null,
    normals?: number[],
  ): void => {
    strongestFour(weights);
    // slots nothing uses are left out
    const used = [...new Set(s.materials)].sort((a, b) => a - b);
    parts.push({
      name,
      mesh: createMesh({
        positions: rest,
        faces: s.faces,
        faceMaterials: s.materials.map((x) => used.indexOf(x)),
        faceSmooth: s.faces.map(() => true),
        colors,
        uvs: uv && s.faces.map((f) => f.flatMap((v) => [uv[v * 2], uv[v * 2 + 1]])),
        ...(normals && { normals: normals.map((x) => Math.round(x * 127) / 127) }),
      }),
      groups: weights.map(([bone, w]) => ({ name: bone, weights: encodeFloat32(w) })),
      materials: used.map((x) => mats[x]),
      bones: weights.map(([bone]) => bone),
    });
  };
  const add = (
    name: string,
    s: Surface,
    mats: string[],
    bind: WeightStyle = 'skin',
    colors: number[] | null = null,
  ): void => {
    if (!s.faces.length) return;
    const w = field.weights(s.positions, bind);
    put(
      name,
      s,
      mats,
      toRest(s.positions, w, shape.skeleton.model as ReadonlyMap<string, Mat4>),
      groupsOf(w),
      colors,
    );
  };

  // from the skin outwards, each over what is under it
  const garments: Garment[] = [];
  const cutOf = new Map<string, Garment>();
  for (const c of design.clothes) {
    const g = garmentOf(shape, c.item, garments, c);
    if (!g) continue;
    garments.push(g);
    cutOf.set(c.item, g);
  }
  const has = (slot: ClothesSlot) => design.clothes.find((c) => CLOTHES_SLOT[c.item] === slot);
  const feet = has('feet');
  const gloved = has('hands');
  const headgear = hatOf(shape);
  /** What hair and beards lie on. */
  const around = garments.map((g) => ({ field: g.field, gap: 0.004 * h }));

  const form = formOf(design.species);
  const skin = form
    ? material('skin', 'Coat', coatBase(design), 0.8)
    : material('skin', 'Skin', design.skin, 0.55);
  // (light goes as deep under every skin: a small person glows more)
  const lightness = Math.min(1, Math.max(...hexToLinear(design.skin).slice(0, 3)) / 0.6);
  materials[0].film = form
    ? FUR
    : {
        // (a dark skin takes up what would come out of it again, and shines more)
        subsurface_weight: 0.3 + 0.3 * lightness,
        subsurface_radius: 0.009,
        subsurface_color: [1, 0.44, 0.3],
        ...(lightness < 0.5 && { coat_weight: 0.25 * (1 - lightness), coat_roughness: 0.45 }),
      };
  let body = skinSurface(shape, cells, !!feet, !!gloved);
  const seam = pastNeck(shape);
  const edge = (loopAt(body, seam, 0.02 * cell) ?? []).map((v) => vertexAt(body, v));
  // far enough in that nobody sees its end in the mouth of a wide sleeve
  body = drawnIn(showing(body, garments, 0.055 * h), bodyField(shape), garments, 0.012 * h, 0.035 * h);
  const hands = gloved ? material('gloves', 'Gloves', gloved.color, 0.8) : skin;
  const tone = form && coatOf(shape);
  const bodyTint = bodyColors(body.positions, design, redness(shape), tone);
  /** The ribbons of a coat of fur, and how they are put on a part: after the skin, in a slot of their own. */
  const furry = form && design.hair.look === 'STRANDS' ? FUR_OF[design.species as keyof typeof FUR_OF] : 0;
  const furSlot = () => strandsOf('fur_strands', 'Fur Strands', coatBase(design), 'STRAIGHT');
  /**
   * The fur clothes leave room for at a place: none that lifts inside of them, where it may be seen between straps,
   * and shorter near their edges.
   */
  const trimmed = (fur: FurPlace | null, p: Readonly<Vec3>, k = furry): FurPlace | null => {
    if (!fur) return null;
    const d = garments.reduce((a, g) => Math.min(a, g.field.value(p[0], p[1], p[2])), h);
    const room = smooth(0, 0.03 * h, d);
    const long = fur.long * k * (0.55 + 0.45 * room);
    return { way: fur.way, long, rise: Math.min(fur.rise * k, 0.006 * h + 0.1 * h * room) };
  };
  const furred = (b: Built, fur: Fur): Built => {
    const n = b.rest.length / 3;
    const own = fur.hair;
    const pad = (x: readonly number[] | undefined, size: number) =>
      x ? [...x] : new Array<number>(size * n).fill(0);
    return {
      s: {
        positions: [...b.s.positions, ...own.surface.positions],
        faces: [...b.s.faces, ...own.surface.faces.map((f) => f.map((v) => v + n))],
        materials: [...b.s.materials, ...own.surface.materials.map(() => b.mats.length)],
      },
      mats: [...b.mats, furSlot()],
      rest: [...b.rest, ...own.surface.positions],
      weights: b.weights.map(([name, w]) => [name, withFur(w, 1, fur)]),
      colors: [...b.colors, ...own.colors],
      uv: [...pad(b.uv, 2), ...own.along],
      normals: [...pad(b.normals, 3), ...own.normals],
      ...(b.keys && { keys: new Map([...b.keys].map(([k, d]) => [k, withFur(d, 3, fur)])) }),
    };
  };
  const putBuilt = (name: string, b: Built): void => {
    put(name, b.s, b.mats, b.rest, b.weights, b.colors, b.uv ?? null, b.normals);
    if (b.keys) parts[parts.length - 1].keys = b.keys;
  };
  if (!furry) add('Body', body, [skin, hands], 'skin', bodyTint);
  else {
    const w = field.weights(body.positions, 'skin');
    const rest = toRest(body.positions, w, shape.skeleton.model as ReadonlyMap<string, Mat4>);
    const groups = groupsOf(w);
    const lie = bodyFur(shape.skeleton.bones, h);
    const throatZ = shape.skeleton.marks.shZ;
    const fur = strewFur(
      { positions: rest, faces: body.faces, materials: body.materials, colors: bodyTint },
      0,
      design.seed + 211,
      3.4,
      [1400, 2800, 4400][design.detail],
      (v, k) => {
        const p = blend3(body.positions, v, k);
        const held = groups.map(
          ([b, g]) => [b, g[v[0]] * k[0] + g[v[1]] * k[1] + g[v[2]] * k[2]] as [string, number],
        );
        return trimmed(
          lie(
            held.filter((x) => x[1] > 0.01),
            tone!(p).second,
            smooth(throatZ - 0.05 * h, throatZ + 0.04 * h, p[2]),
          ),
          p,
        );
      },
    );
    putBuilt('Body', furred({ s: body, mats: [skin, hands], rest, weights: groups, colors: bodyTint }, fur));
  }

  // ---- the head: one mesh with all that the face moves
  const face = faceMesh(shape, cells.head * H, around);
  const head = face.surface;
  if (edge.length) {
    // the edge of the body, taken over point by point
    const first = mergeSurface(head, { positions: edge.flat(), faces: [], materials: [] });
    for (const list of Object.values(face.info) as unknown[][])
      for (let i = 0; i < edge.length; i++)
        list.push(
          list === face.info.zone ? 'skin' : list === face.info.side || list === face.info.root ? null : 0,
        );
    sewLoops(
      head,
      face.neck,
      edge.map((_, i) => first + i),
      HEAD_SLOTS.indexOf('skin'),
    );
  }
  // under white hair too the lashes draw the line of the eye
  const dark = shaded(design.hair.color, 0.85, [30, 16, 12]);
  const slots: Record<HeadSlot, string> = {
    skin,
    brows: material('brows', 'Brows', browColour(design.hair.color, design.skin), 0.7),
    lashes: material('lashes', 'Lashes', dark, 0.6),
    mouth: material('mouth', 'Mouth', '#7c2226', 0.6),
    teeth: material('teeth', 'Teeth', '#fffaf0', 0.25),
    tongue: material('tongue', 'Tongue', '#d0626a', 0.4),
    nose: material('nose', 'Nose', design.coat.nose, 0.32),
    whiskers: material('whiskers', 'Whiskers', '#f4f0ea', 0.5),
    beard: material('beard', 'Beard', design.hair.beard_color, 0.55),
    ...(face.strands
      ? {
          beard_strands: strandsOf('beard_strands', 'Beard Strands', design.hair.beard_color, 'WAVY'),
          brow_strands: strandsOf(
            'brow_strands',
            'Brow Strands',
            browColour(design.hair.color, design.skin),
            'STRAIGHT',
          ),
          lash_strands: strandsOf('lash_strands', 'Lash Strands', dark, 'STRAIGHT'),
        }
      : { beard_strands: '', brow_strands: '', lash_strands: '' }),
  };
  const groups = faceGroups(face, field.weights(head.positions));
  if (face.ears) hangOn(shape, groups, head.positions, face.ears.first, face.ears.holds);
  if (face.beard) hangOn(shape, groups, head.positions, face.beard.first, face.beard.holds);
  if (face.strands) hangOn(shape, groups, head.positions, face.strands.first, face.strands.holds);
  const headTint = faceColors(face, design, beardArea(shape));
  const headMats = HEAD_SLOTS.map((k) => slots[k]);
  const keys = new Map([...faceShifts(face), ...lidShifts(face, groups)]);
  const [headUV, headNormals] = strandMaps(face);
  let built: Built = {
    s: head,
    mats: headMats,
    rest: head.positions,
    weights: [...groups],
    colors: headTint,
    uv: headUV,
    normals: headNormals,
    keys,
  };
  if (furry) {
    const m = face.measures;
    const { zone, side } = face.info;
    const fur = strewFur(
      { positions: head.positions, faces: head.faces, materials: head.materials, colors: headTint },
      HEAD_SLOTS.indexOf('skin'),
      design.seed + 223,
      3.2,
      [1400, 2600, 4000][design.detail],
      (v, k, n) => {
        if (v.some((q) => zone[q] !== 'skin' && zone[q] !== 'ear' && zone[q] !== 'lid')) return null;
        const p = blend3(head.positions, v, k);
        const S = side[v[0]];
        if (zone[v[0]] === 'ear' && face.ears && m.ears && S) {
          // (the hollow stays bare; so does the back of an ear that stands, as light comes through it in patches)
          const of = (x: readonly number[]) =>
            v.reduce((a, q, i) => a + k[i] * (x[q - face.ears!.first] ?? 0), 0);
          if (of(face.ears.inner) > 0.35 || design.species === 'monster') return null;
          if (design.species !== 'dog' && of(face.ears.rim) < 0.5) return null;
          const [a, b] = [m.ears.root[S], m.ears.tip[S]];
          const way = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
          return trimmed({ long: 0.05 * H, rise: 0.008 * H, way }, p);
        }
        const fur = headFur(p, n, {
          H,
          chin: m.chin,
          nose: m.nose,
          eyes: [m.eye.L, m.eye.R],
          eyeR: m.lidR,
          mouth: m.mouth,
        });
        return trimmed(fur, p);
      },
    );
    built = furred(built, fur);
  }
  // what no movement of the face reaches is a part of its own: shape keys are stored for every vertex
  const ribbons = new Set(
    ['beard_strands', 'fur_strands'].map((k) => built.mats.indexOf(k)).filter((i) => i >= 0),
  );
  const [acting, still] = face.strands ? splitStill(built, ribbons, 0.01 * H) : [built, null];
  putBuilt('Head', acting);
  if (still) putBuilt(form ? 'Fur' : 'Beard', still);
  const eyes: string[] = [];
  eyes[EYE_WHITE] = material('eye_white', 'Eye White', '#f7f4ee', 0.22);
  eyes[EYE_IRIS] = material('iris', 'Iris', design.eyes.color, 0.22);
  eyes[EYE_PUPIL] = material('pupil', 'Pupil', '#0b0908', 0.16);
  eyes[EYE_GLINT] = material('glint', 'Glint', '#ffffff', 0.3);
  materials.find((x) => x.key === 'glint')!.glow = 0.75;
  // a little light of their own: the lips' shade would make them grey
  materials.find((x) => x.key === 'teeth')!.glow = 0.1;
  const eye = eyeSurface(face.measures, design.detail);
  const bone = (name: string, on: (s: Side | null) => boolean): [string, Float32Array] => [
    name,
    Float32Array.from(eye.side, (x) => (on(x) ? 1 : 0)),
  ];
  put(
    'Eyes',
    eye.surface,
    eyes,
    eye.surface.positions,
    [bone('eye.L', (x) => x === 'L'), bone('eye.R', (x) => x === 'R'), bone('head', (x) => x === null)],
    eye.colors,
  );
  if (form?.tail) {
    const line = tailLine(form.tail, tailRoot(design, shape.skeleton.marks), h);
    const tail = tailSurface(form.tail, line, h, design.detail);
    const tone = tailCoat(design);
    const paint = coatPaint(design);
    const weights = swingGroups(
      shape,
      tail.surface.positions,
      tail.along.map((t) => [{ name: 'tail_swing', share: Math.min(1, Math.max(0, 8 * t)) }]),
      'hips',
    );
    const tint = tail.along.flatMap((t, i) => [...paint(tone(t, tail.round[i])), 1]);
    const at = tail.surface.positions;
    if (!furry) put('Tail', tail.surface, [skin], at, weights, tint);
    else {
      const fur = strewFur({ ...tail.surface, colors: tint }, 0, design.seed + 227, 3.6, 1100, (v, k) => {
        const t = v.reduce((a, q, i) => a + k[i] * tail.along[q], 0);
        const i = Math.min(line.length - 2, Math.floor(t * (line.length - 1)));
        const [a, b] = [line[i], line[i + 1]];
        const long = h * (0.018 + 0.03 * t) * (design.species === 'mouse' ? 0.35 : 1);
        const way = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
        const p = blend3(at, v, k);
        // (none through the seat of trousers)
        if (garments.some((g) => g.field.value(p[0], p[1], p[2]) < -0.004 * h)) return null;
        return trimmed({ long, rise: 0.42 * long, way }, p);
      });
      putBuilt('Tail', furred({ s: tail.surface, mats: [skin], rest: at, weights, colors: tint }, fur));
    }
  }
  // (under ribbons a finer mass of hair would not be seen)
  const fine = design.hair.look === 'STRANDS' ? Math.max(cells.hair, CELLS[1].hair) : cells.hair;
  const hair = hairSurface(shape, fine * H, { clothes: around, hat: headgear?.room ?? undefined });
  if (hair)
    put(
      'Hair',
      hair.surface,
      [
        material('hair', 'Hair', design.hair.color, 0.5),
        material('hair_tie', 'Hair Tie', design.hair.tie, 0.7),
        material(
          'hair_roots',
          'Hair Roots',
          hair.shaved ? blended(design.hair.color, design.skin, 0.4) : design.hair.color,
          0.9,
        ),
        hair.ribbons
          ? strandsOf('hair_strands', 'Hair Strands', design.hair.color, strandKindOf(design.hair.style))
          : '',
      ],
      hair.surface.positions,
      swingGroups(shape, hair.surface.positions, hair.holds, 'head'),
      hair.colors,
      hair.along,
      hair.normals,
    );

  for (const c of design.clothes) {
    const slot = CLOTHES_SLOT[c.item];
    if (slot === 'hands') continue;
    const title = clothesTitle(c.item);
    const rough = SHINE[c.item] ?? 0.85;
    const cloth = material(c.item, title, c.color, rough);
    const trim = c.trim === c.color ? cloth : material(`${c.item}_trim`, `${title} Trim`, c.trim, rough);
    const second = () => material(`${c.item}_pattern`, `${title} Pattern`, c.pattern_color, rough);
    const mats: string[] = [cloth];
    mats[slot === 'feet' ? SHOE_TRIM : TRIM] = trim;
    if (slot === 'feet') {
      const both = surfaceOf([], []);
      for (const S of SIDES) mergeSurface(both, shoeSurface(shape, c.item, S, cells.shoe * h)!);
      add(title, both, mats, 'shoe');
      continue;
    }
    const g = cutOf.get(c.item);
    if (g) {
      if (c.pattern !== 'plain') {
        mats[SECOND] = second();
        if (c.pattern === 'checks')
          mats[MIXED] = material(
            `${c.item}_mixed`,
            `${title} Mixed`,
            blended(c.color, c.pattern_color, 0.5),
            rough,
          );
      }
      const pattern = c.pattern === 'plain' ? null : { kind: c.pattern, width: c.pattern_size };
      const over = garments.slice(garments.indexOf(g) + 1);
      add(title, garmentSurface(shape, g, cell, over, pattern), mats, g.bind);
      continue;
    }
    const w = slot === 'head' && headgear ? headgear.worn : wornSurface(shape, c.item, garments, cell);
    if (!w || !w.surface.faces.length) continue;
    mats[2] = trim;
    const skirted = garments.some((x) => x.bind === 'skirt');
    const base = w.bone ? null : field.weights(w.surface.positions, skirted ? 'skirt' : 'cloth');
    const groups = base ? new Map(groupsOf(base)) : new Map([[w.bone!, ones(w.holds.length)]]);
    if (!base && w.lies) {
      const main = groups.get(w.bone!)!;
      for (const [bone, part] of groupsOf(field.weights(w.surface.positions, 'cloth')))
        if (w.lies.includes(bone)) {
          groups.set(bone, part);
          part.forEach((x, v) => (main[v] = Math.max(0, main[v] - x)));
        }
    }
    hangOn(shape, groups, w.surface.positions, 0, w.holds);
    const rest = base
      ? toRest(w.surface.positions, base, shape.skeleton.model as ReadonlyMap<string, Mat4>)
      : w.surface.positions;
    put(title, w.surface, mats, rest, [...groups]);
  }
  for (const m of materials) m.film ??= m.roughness >= 0.7 ? CLOTH : m.roughness < 0.6 ? OILED : undefined;
  const seen = new Set(parts.flatMap((p) => p.materials));
  return {
    shape,
    face,
    parts,
    materials: materials.filter((m) => seen.has(m.key)),
    vertices: parts.reduce((a, p) => a + p.mesh.positions.length / 3, 0),
    faces: parts.reduce((a, p) => a + p.mesh.faces.length, 0),
  };
}
