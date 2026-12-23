import type { Mat4, Vec3 } from '../math/types';
import { encodeFloat32 } from '../mesh/shape-keys';
import { createMesh, type MeshData } from '../mesh/types';
import type { VertexGroupData } from '../doc/types';
import { SIDES } from '../desk/characters/rig';
import { surfaceNet } from '../generate/surface-nets';
import { TRIM, drawnIn, garmentOf, garmentSurface, showing, type Garment } from './clothes';
import { FOOT_SEAM, SHOE_TRIM, footSurface, shoeSurface } from './foot';
import { HAND_SEAM, handSurface } from './hand';
import {
  EYE_IRIS,
  EYE_PUPIL,
  EYE_WHITE,
  HEAD_LIPS,
  HEAD_SKIN,
  browSurface,
  eyeSurface,
  hairSurface,
  headSurface,
} from './head';
import { bodyField, bodyShape, loftOf, neckSeam, pastNeck, type BodyShape } from './shape';
import { CLOTHES_SLOT, type CharacterDesign } from './spec';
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
}

/** One mesh of a character, at rest. */
export interface CharacterPart {
  name: string;
  mesh: MeshData;
  groups: VertexGroupData[];
  /** Keys of its materials, by slot. */
  materials: string[];
  /** Bones its vertices follow, for a part that follows just one. */
  bones: string[];
}

export interface CharacterMeshes {
  shape: BodyShape;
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

const TITLES: Record<string, string> = {
  tshirt: 'T-shirt',
  longsleeve: 'Longsleeve',
  tank: 'Tank Top',
  trousers: 'Trousers',
  shorts: 'Shorts',
  sneakers: 'Sneakers',
  boots: 'Boots',
};

/** Vertex groups of weights, only of the bones that carry something. */
function groupsOf(w: SkinWeights): VertexGroupData[] {
  const n = w.index.length / 4;
  const dense = new Map<number, Float32Array>();
  for (let i = 0; i < w.index.length; i++) {
    const b = w.index[i];
    if (b < 0) continue;
    let g = dense.get(b);
    if (!g) dense.set(b, (g = new Float32Array(n)));
    g[i >> 2] = w.weight[i];
  }
  return [...dense]
    .sort((a, b) => a[0] - b[0])
    .map(([b, weights]) => ({ name: w.bones[b], weights: encodeFloat32(weights) }));
}

const vertexAt = (s: Surface, v: number): Vec3 => [
  s.positions[v * 3],
  s.positions[v * 3 + 1],
  s.positions[v * 3 + 2],
];

/** The skin of body, hands and feet as one surface, open at the neck. */
function skinSurface(shape: BodyShape, cells: (typeof CELLS)[number], shod: boolean): Surface {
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
    sewOn(s, handSurface(shape, S, cells.hand * L), past, 0.6 * cell);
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
    if (!materials.some((x) => x.key === key)) materials.push({ key, label, color, roughness });
    return key;
  };
  const add = (name: string, s: Surface, mats: string[], bind: WeightStyle | 'head' = 'skin'): Surface => {
    if (!s.faces.length) return s;
    let groups: VertexGroupData[];
    let rest: number[];
    if (bind === 'head') {
      rest = s.positions;
      groups = [{ name: 'head', weights: encodeFloat32(new Float32Array(rest.length / 3).fill(1)) }];
    } else {
      const w = field.weights(s.positions, bind);
      rest = toRest(s.positions, w, shape.skeleton.model as ReadonlyMap<string, Mat4>);
      groups = groupsOf(w);
    }
    // slots nothing uses are left out
    const used = [...new Set(s.materials)].sort((a, b) => a - b);
    parts.push({
      name,
      mesh: createMesh({
        positions: rest,
        faces: s.faces,
        faceMaterials: s.materials.map((x) => used.indexOf(x)),
        faceSmooth: s.faces.map(() => true),
      }),
      groups,
      materials: used.map((x) => mats[x]),
      bones: groups.map((g) => g.name),
    });
    return s;
  };

  // from the skin outwards: a top hangs over the trousers
  const worn = new Map(design.clothes.map((c) => [CLOTHES_SLOT[c.item], c]));
  const low = worn.get('bottom');
  const high = worn.get('top');
  const bottom = low ? garmentOf(shape, low.item) : null;
  const top = high ? garmentOf(shape, high.item, bottom ? [bottom] : []) : null;
  const garments = [bottom, top].filter((g): g is Garment => !!g);
  const feet = worn.get('feet');

  const skin = material('skin', 'Skin', design.skin, 0.55);
  let body = skinSurface(shape, cells, !!feet);
  const seam = pastNeck(shape);
  const edge = (loopAt(body, seam, 0.02 * cell) ?? []).map((v) => vertexAt(body, v));
  // far enough in that nobody sees its end in the mouth of a wide sleeve
  body = drawnIn(showing(body, garments, 0.055 * h), bodyField(shape), garments, 0.012 * h, 0.035 * h);
  add('Body', body, [skin]);

  const head = headSurface(shape, cells.head * H);
  const own = loopAt(head, seam, 0.6 * cells.head * H);
  if (own && edge.length) {
    // the edge of the body, taken over point by point
    const ring = edge;
    const first = mergeSurface(head, { positions: ring.flat(), faces: [], materials: [] });
    sewLoops(
      head,
      own,
      ring.map((_, i) => first + i),
      HEAD_SKIN,
    );
  }
  const lips = material('lips', 'Lips', shaded(design.skin, 0.42, [140, 40, 45]), 0.45);
  const slots: string[] = [];
  slots[HEAD_SKIN] = skin;
  slots[HEAD_LIPS] = lips;
  add('Head', head, slots);
  const eyes: string[] = [];
  eyes[EYE_WHITE] = material('eye_white', 'Eye White', '#f4f1ea', 0.18);
  eyes[EYE_IRIS] = material('iris', 'Iris', design.eyes.color, 0.15);
  eyes[EYE_PUPIL] = material('pupil', 'Pupil', '#0b0908', 0.1);
  add('Eyes', eyeSurface(shape), eyes, 'head');
  const hair = material('hair', 'Hair', design.hair.color, 0.62);
  add('Brows', browSurface(shape), [hair], 'head');
  const cap = hairSurface(shape, cells.hair * H);
  if (cap) add('Hair', cap, [hair], 'head');

  for (const c of design.clothes) {
    const slot = CLOTHES_SLOT[c.item];
    const title = TITLES[c.item];
    const cloth = material(c.item, title, c.color, slot === 'feet' ? 0.6 : 0.85);
    const trim =
      c.trim === c.color
        ? cloth
        : material(`${c.item}_trim`, `${title} Trim`, c.trim, slot === 'feet' ? 0.7 : 0.85);
    const mats: string[] = [cloth];
    mats[slot === 'feet' ? SHOE_TRIM : TRIM] = trim;
    if (slot === 'feet') {
      const both = surfaceOf([], []);
      for (const S of SIDES) mergeSurface(both, shoeSurface(shape, c.item, S, cells.shoe * h)!);
      add(title, both, mats, 'shoe');
      continue;
    }
    const g = slot === 'top' ? top! : bottom!;
    add(title, garmentSurface(shape, g, cell, slot === 'bottom' && top ? [top] : []), mats, g.bind);
  }
  return {
    shape,
    parts,
    materials,
    vertices: parts.reduce((a, p) => a + p.mesh.positions.length / 3, 0),
    faces: parts.reduce((a, p) => a + p.mesh.faces.length, 0),
  };
}
