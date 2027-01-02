import type { BoneData, ObjectData } from '../doc/types';
import type { Mat4, Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import type { SceneDoc } from '../doc/scene-doc';
import type { ArmaturePose } from '../armature/types';
import { identity4, invert4, multiply4 } from '../math/mat4';
import {
  add3,
  anyPerpendicular3,
  cross3,
  dot3,
  length3,
  normalize3,
  scale3,
  sub3,
  transformPoint3,
} from '../math/vec3';
import { SceneEvaluator } from '../eval/evaluate';
import { heldFrame } from '../eval/frame-state';
import { blendMatrices, invertRigid } from '../armature/bone-math';
import { limbsOfBones, ofALeg, onBone, onOneSide, SWINGS } from '../armature/limbs';
import { surfaceAt } from '../armature/surfaces';
import {
  boundBones,
  deformBones,
  denseToSkinWeights,
  skinPositions,
  type SkinWeights,
} from '../armature/skinning';
import { MeshCollider } from '../fx/cloth/collide';
import { computeVertexNormals } from '../mesh/normals';
import { decodeFloat32 } from '../mesh/shape-keys';
import { vertexAdjacency } from '../mesh/sculpt';
import { Bvh } from '../modifiers/bvh';
import { PosedSurface, trianglesOf, type SeenHow } from './surfaces';

/*
 * Cloth laid over what comes through it (docs/film-animation.md, "Surfaces"). A garment goes with the bones as its
 * weights say, and where a knee bends farther than the cloth over it, the knee comes through. Here the garment
 * starts on the figure as it is made, where nothing comes through, and is taken from there into the pose in small
 * steps: what presses against it pushes it along, and lengths of cloth that would be stretched pull their neighbours
 * after them. So every limb stays on the side of the cloth it is on.
 */

/** Of a body's height, as all that follow: how far from a bone cloth lies that hangs over it. */
const BEHIND = 0.15;
/** Cloth hangs over a bone when it looks away from it at least so much (cosine). */
const AWAY = 0.5;
/** Two sides of one piece of cloth are no farther apart. */
const FOLD = 0.018;
/** What is worn over a garment hides what lies no farther under it. */
const HIDES = 0.04;
/** So much of the first bone of a limb lies under the cloth of the trunk round its joint. */
const JOINT = 0.3;
/** How far beyond the end of a bone cloth still hangs over it. */
const BEYOND = 0.025;
/** How far a surface is looked for from outside, and from inside. */
const REACH = 0.02;
const INSIDE = 0.05;
/** What hangs over the cloth from outside is no farther from it than this, and a wall that looks away from it than that. */
const OVER = 0.1;
const WALL = 0.03;
/** What lies so deep under a surface as the figure is made belongs there. */
const MEANT = 0.008;
/** What stands out of the cloth by less is not told; nor is what few points tell of, in a fold or a seam. */
const SEEN = 0.0025;
const FEW = 4;
/** Something so near on the other side of what presses on the cloth presses on it too. */
const FOLDED = 0.012;
/** Cloth that would move by less stays. */
const STAYS = 0.0004;
/** Degrees a bone turns in one step, and how many steps there are at most. */
const TURN = 7;
const STEPS = 20;
/** Rounds of pulling and pushing in a step, every how many of them the body is looked for anew, and how quickly cloth
 * goes back to where its bones have it. */
const ROUNDS = 14;
const LOOK = 7;
/** How often what moves the cloth is evened out at last. */
const EVEN = 3;
const BACK = 0.06;
/** Smaller bones than this do not say how a garment lies: fingers, toes. */
const LEADS = 0.03;
/** A garment is laid anew when a bone has turned by so many degrees, at so many frames at most; then where what lies
 * between two of them lets something through, so that there are twice as many at most. */
const ANEW = 8;
const MOST_MOMENTS = 40;
/** Frames of a long stretch whose poses are compared to find those, and how many of them are looked at closely. */
const MOST_LOOKS = 600;
const MOST_LOOKED = 120;
/** Poses that are kept while a garment is laid. */
const KEPT = 130;
/** Round a place where something comes through the cloth moves freely, farther from it less and less. */
const ROUND = 0.1;
const FADES = 0.15;
/** A piece of its own so near to the rest of a garment goes with it. */
const PIECE = 0.03;
/** So many times the shapes of frames no farther apart than this are made to go over into each other. */
const GENTLY = 2;
/** An edge of the cloth so many times as long as it was, and by so much longer, is torn; what is left as it was for that
 *  comes and goes within so many frames, and is looked for so often. */
const TORN = 1.6;
const TORN_BY = 0.034;
const COMES = 12;
const MENDS = 3;
/** And so far round it, and less and less over so much more. */
const SPARED = 0.02;
const SPARED_FADES = 0.08;
const NEIGHBOURS = 3;
/** What it is to keep clear of counts as having moved as much when it went this far past the figure (share of its height). */
const PASSES = 0.02;
/** Where they have moved by no more than this share of that the garment lies as it did. */
const SAME = 0.05;

const vecAt = (a: ArrayLike<number>, v: number): Vec3 => [a[3 * v], a[3 * v + 1], a[3 * v + 2]];

/** A mesh of the figure as it is made, in the space of its armature, and how bones move it. */
interface Skinned {
  object: ObjectData;
  mesh: MeshData;
  rest: Float64Array;
  /** The bones in the order of the weights. */
  bones: string[];
  weights: SkinWeights;
  /** The bone that moves each vertex most. */
  most: (string | null)[];
}

/** What something stands out of the cloth by at a frame (m). */
export interface Through {
  frame: number;
  deep: number;
}

export interface Covered {
  /** For some frames how every vertex is to be moved at rest, besides what moves it already. */
  shapes: { frame: number; shifts: Float64Array }[];
  /** The frames that were looked at, and where something came through. */
  looked: number[];
  through: Through[];
  /** Some of the cloth was left as it was, because laying it would have torn it. */
  spared?: boolean;
}

/** The garment as it lies at a frame. */
interface Settled {
  frame: number;
  pose: ArmaturePose;
  /** How far the cloth lies from where its bones have it, in the space of the armature and at rest. */
  off: Float64Array;
  shifts: Float64Array;
}

/** A part of the body against which some of the cloth lies. */
interface Shell {
  collider: MeshCollider;
  /** Its points at an open edge: past them nothing tells inside from outside. */
  rim: Uint8Array;
  /** The vertices of the cloth, and how far each is to stay from it (NaN: it lies in it as it is made). */
  cloth: Uint32Array;
  clear: Float64Array;
  /** The edges of the cloth between them, by number, and how far the middle of each is to stay from it. */
  edges: Uint32Array;
  halfway: Float64Array;
}

/** A figure at a frame, in the space of its armature. */
interface Seen {
  pose: ArmaturePose;
  world: Mat4;
  garment: Float64Array;
  parts: Float64Array[];
  things: Shell[];
}

/** The cloth of a garment over the body of a figure. */
export class Cover {
  private readonly n: number;
  private readonly height: number;
  private readonly margin: number;
  private readonly garment: Skinned;
  private readonly parts: Skinned[];
  private readonly shells: Shell[] = [];
  private readonly edges: Uint32Array;
  private readonly long: Float64Array;
  private readonly how: SeenHow & { evaluator: SceneEvaluator };
  /** The bones that say how the garment lies: those that move it, and those of the body under it. */
  private readonly leading: readonly string[];
  private readonly everywhere: readonly number[];
  private readonly beside: readonly (readonly number[])[];
  /** The points of the cloth that lie behind more of it, or under what is worn over it (1). */
  private readonly unseen: Uint8Array;
  private readonly other = new Float64Array(9);
  private readonly seen = new Map<string, Seen>();
  private placed: readonly Float64Array[] | null = null;

  constructor(
    private readonly doc: SceneDoc,
    private readonly arm: ObjectData,
    garment: ObjectData,
    beneath: readonly ObjectData[],
    o: SeenHow & { margin?: number } = {},
  ) {
    this.how = { evaluator: o.evaluator ?? new SceneEvaluator(doc), preview: o.preview, shot: o.shot };
    const { bones } = doc.getArmature(arm.data!)!;
    const tall = bones.flatMap((b) => [b.head[2], b.tail[2]]);
    const height = (this.height = Math.max(0.05, Math.max(...tall) - Math.min(...tall)));
    this.margin = o.margin ?? 0.004 * height;
    this.garment = this.skinned(garment);
    const { rest, mesh } = this.garment;
    const n = (this.n = rest.length / 3);
    this.unseen = new Uint8Array(n);
    this.everywhere = Array.from({ length: n }, (_, v) => v);
    const beside = (this.beside = vertexAdjacency(mesh));

    const made = beneath
      .map((part) => this.solid(this.skinned(part)))
      .filter((part) => part.mesh.faces.length);
    const limbs = limbsOfBones(bones);
    const names = ['', ...new Set([...limbs.values()].filter((x) => x))].slice(0, 30);
    const limb = (bone: string | null): number => Math.max(0, names.indexOf(limbs.get(bone ?? '') ?? ''));
    const carries = new Set(made.flatMap((part) => part.most));
    const body = bones.filter((b) => carries.has(b.name) && !SWINGS.test(b.name));
    const moved = new Set([...this.garment.most, ...body.map((b) => b.name)]);
    this.leading = bones.flatMap((b) =>
      moved.has(b.name) && length3(sub3(b.tail, b.head)) >= LEADS * height ? b.name : [],
    );
    const own = this.garment.most.map(limb);
    const tris = trianglesOf(mesh);
    const itself = new Bvh(rest, tris, 3);
    // (figures are made even on both sides: a ray along the middle would run in a seam and meet nothing)
    const skew: Vec3 = [0.0007 * height, 0.0013 * height, 0.0009 * height];
    const meets = (p: Readonly<Vec3>, d: readonly number[], far: number) =>
      itself.raycast(p[0] + skew[0], p[1] + skew[1], p[2] + skew[2], d[0], d[1], d[2], 0, far);
    const between = (a: Readonly<Vec3>, b: Readonly<Vec3>, less = 0): boolean => {
      const d = sub3(b, a);
      const far = length3(d);
      return far - less > 1e-6 && !!meets(a, scale3(d, 1 / far), far - less);
    };

    // ---- which limbs are in one space with the trunk, as both legs under a skirt and the arms under a cape: those
    // over whose first bone hangs cloth that does not go with them, with a free way to the trunk. What lies further
    // out on them tells nothing: as figures are made the hands often hang in the skirt.
    const firsts = body.filter((b) => limb(b.name) && limbs.get(b.name) === b.name);
    const halfway = (b: BoneData): Vec3 => scale3([0, 1, 2].map((k) => b.head[k] + b.tail[k]) as Vec3, 0.5);
    /** Of eight ways off a bone: those on which cloth is met, and of them those with cloth of its own limb. */
    const cover = (b: BoneData): [number, number] => {
      const a = anyPerpendicular3(normalize3(sub3(b.tail, b.head)));
      const c = cross3(normalize3(sub3(b.tail, b.head)), a);
      const hits = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => {
        const [x, y] = [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)];
        const way = [0, 1, 2].map((k) => a[k] * x + c[k] * y);
        return meets(halfway(b), way, BEHIND * height) ?? [];
      });
      return [hits.length, hits.filter((h) => own[tris[3 * h.prim]] === limb(b.name)).length];
    };
    const middle = body.filter((b) => !limb(b.name) && !onOneSide(b.name));
    const together = firsts.reduce((set, b) => {
      const [all, its] = cover(b);
      if (all < 3) return set;
      const p = halfway(b);
      const ways = middle.map((t) => onBone(p, t.head, t.tail).at);
      const near = ways.reduce((q, r) => (length3(sub3(r, p)) < length3(sub3(q, p)) ? r : q), ways[0]);
      // (the cloth of a skirt may go with the legs)
      const other = ofALeg(b.name) && firsts.find((x) => x !== b && ofALeg(x.name));
      const one = its > all / 2 ? other && !between(p, halfway(other)) : near && !between(p, near);
      return one ? set | (1 << limb(b.name)) : set;
    }, 1);

    // ---- which of them lie behind each point of the cloth, with nothing of the garment between them
    const normals = computeVertexNormals({ ...mesh, positions: Array.from(rest) });
    const behind = new Uint32Array(n);
    const outwards = new Int8Array(n);
    for (let v = 0; v < n; v++) {
      const p = vecAt(rest, v);
      const normal = vecAt(normals, v);
      const found: { limb: number; far: number; cos: number }[] = [];
      for (const b of body) {
        // (a limb in a sleeve of its own lies under that sleeve, and under the cloth round the joint it begins at)
        const its = (1 << limb(b.name)) & (together | (1 << own[v]));
        if (!its && (own[v] || limbs.get(b.name) !== b.name)) continue;
        const { at, t, far } = onBone(p, b.head, b.tail);
        if (!its && t > JOINT) continue;
        const beyond = Math.max(-t, t - 1) * length3(sub3(b.tail, b.head));
        const from = sub3(p, at);
        if (far > BEHIND * height || beyond > BEYOND * height || far < 1e-6) continue;
        const cos = dot3(from, normal) / far;
        if (Math.abs(cos) < AWAY || between(at, p, FOLD * height)) continue;
        found.push({ limb: limb(b.name), far, cos });
      }
      // (which side is the inner one tells the limb the cloth goes with, or what is in one space with the trunk)
      if (!found.length) continue;
      const its = [
        found.filter((x) => x.limb === own[v]),
        found.filter((x) => together & (1 << x.limb)),
        found,
      ].find((list) => list.length)!;
      outwards[v] = its.reduce((a, b) => (b.far < a.far ? b : a)).cos > 0 ? 1 : -1;
      for (const x of found) if (x.cos * outwards[v] > 0) behind[v] |= 1 << x.limb;
    }
    // (an edge looks nowhere: it lies over what the cloth beside it lies over)
    for (let open = [...behind.keys()].filter((v) => behind[v]); open.length;) {
      const next: number[] = [];
      for (const v of open)
        for (const w of beside[v]) if (!behind[w]) next.push(((behind[w] = behind[v]), w));
      open = next;
    }

    // ---- where cloth is laid double, as round a collar or a cuff, only its outer wall is seen
    for (let v = 0; v < n; v++) {
      if (!outwards[v]) continue;
      const d = scale3(vecAt(normals, v), outwards[v]);
      const p = add3(vecAt(rest, v), scale3(d, 1e-4 * height));
      this.unseen[v] = itself.raycast(p[0], p[1], p[2], d[0], d[1], d[2], 0, FOLD * height) ? 1 : 0;
    }

    // ---- what lies rather over it than under it is worn over it, and hides it
    const inner = made.filter((part) => {
      const shell = new Bvh(part.rest, trianglesOf(part.mesh), 3);
      const hides: number[] = [];
      let [over, beneath] = [0, 0];
      for (let v = 0; v < n; v++) {
        if (!outwards[v]) continue;
        const d = scale3(vecAt(normals, v), outwards[v]);
        const p = vecAt(rest, v);
        const meets = (way: 1 | -1) =>
          shell.raycast(p[0], p[1], p[2], way * d[0], way * d[1], way * d[2], 0, 0.1 * height)?.t;
        const out = meets(1) ?? Infinity;
        const into = meets(-1) ?? Infinity;
        if (out < into) over++;
        else if (into < out) beneath++;
        if (out < HIDES * height) hides.push(v);
      }
      if (beneath >= over) return true;
      for (const v of hides) this.unseen[v] = 1;
      return false;
    });

    // ---- and of what lies under it every face by itself: a hood hangs over the coat it is worn under, a chin over the
    // collar; and where clothes lie on each other, often only the wall is left that looks away from the cloth
    /** What of the cloth is met from a place on a way, and whether from its inner side (1) or from outside (-1). */
    const cloth = (p: Readonly<Vec3>, d: Readonly<Vec3>, far: number): { t: number; side: number } | null => {
      const hit = itself.raycast(p[0], p[1], p[2], d[0], d[1], d[2], 1e-4 * height, far);
      if (!hit) return null;
      let out = 0;
      for (let k = 0; k < 3; k++) {
        const v = tris[3 * hit.prim + k];
        out += outwards[v] * dot3(vecAt(normals, v), d);
      }
      return { t: hit.t, side: Math.sign(out) };
    };
    this.parts = inner
      .map((part) => {
        const { mesh: m, rest: at } = part;
        const own = new Bvh(at, trianglesOf(m), 3);
        const under = (f: readonly number[]): boolean => {
          const middle = scale3(
            f.reduce<Vec3>((t, v) => add3(t, vecAt(at, v)), [0, 0, 0]),
            1 / f.length,
          );
          const way = normalize3(
            cross3(sub3(vecAt(at, f[1]), vecAt(at, f[0])), sub3(vecAt(at, f[2]), vecAt(at, f[0]))),
          );
          const back = scale3(way, -1);
          if (cloth(middle, way, OVER * height)?.side === -1) return false;
          const behindIt = cloth(middle, back, OVER * height);
          if (!behindIt) return true;
          if (behindIt.side === -1) return false;
          if (behindIt.t > WALL * height) return true;
          const wall = own.raycast(...middle, ...back, 1e-4 * height, behindIt.t);
          return wall !== null;
        };
        return { ...part, mesh: { ...m, faces: m.faces.filter(under) } };
      })
      .filter((part) => part.mesh.faces.length);

    // ---- the body as the cloth lies over it: a limb in a sleeve of its own, or all that is in one space; round the
    // joint between them what lies directly under it tells
    // (what swings presses on nothing)
    const limbOf = this.parts.map((part) =>
      part.most.map((bone) => (bone && SWINGS.test(bone) ? 0 : 1 << limb(bone))),
    );
    const whole = this.parts.map((part) => trianglesOf(part.mesh));
    const under = this.parts.map((part, i) => new Bvh(part.rest, whole[i], 3));
    const nearest = (p: Readonly<Vec3>): number => {
      let [far, found] = [Infinity, 0];
      under.forEach((bvh, i) => {
        const hit = bvh.closest(p[0], p[1], p[2]);
        if (hit && hit.dist2 < far) [far, found] = [hit.dist2, limbOf[i][whole[i][3 * hit.prim]]];
      });
      return found;
    };
    const sets = new Map<number, number[]>();
    for (let v = 0; v < n; v++) {
      if (!behind[v]) continue;
      let set = behind[v] & together ? behind[v] | together : behind[v];
      if (set & together && set & ~together) {
        const next = nearest(vecAt(rest, v));
        set = next & together ? together : (1 << own[v]) & together ? together | next : next;
      }
      const list = sets.get(set);
      if (list) list.push(v);
      else sets.set(set, [v]);
    }
    const ends: number[] = [];
    for (let v = 0; v < n; v++) for (const w of beside[v]) if (w > v) ends.push(v, w);
    this.edges = Uint32Array.from(ends);
    this.long = this.lengths(rest);
    for (const [set, cloth] of sets) {
      const collider = new MeshCollider(
        this.parts.map((part, i) => ({
          mesh: {
            ...part.mesh,
            positions: part.rest as unknown as number[],
            faces: part.mesh.faces.filter((f) => f.some((v) => limbOf[i][v] & set)),
          },
          matrix: identity4(),
        })),
        false,
      );
      if (collider.tris.length) this.shells.push(this.shell(collider, cloth));
    }
    const hit = new Float64Array(9);
    for (const shell of this.shells) {
      const clear = (p: Readonly<Vec3>, most: number): number => {
        const far = this.signed(shell, p, 0.05 * height, hit);
        return far === null ? most : far < -MEANT * height ? NaN : Math.min(most, far);
      };
      shell.clear = shell.clear.map((most, i) => clear(vecAt(rest, shell.cloth[i]), most));
      shell.halfway = shell.halfway.map((most, i) => clear(this.middle(rest, shell.edges[i]), most));
    }
  }

  /** The middle of an edge of the cloth. */
  private middle(at: ArrayLike<number>, edge: number): Vec3 {
    const [a, b] = [this.edges[2 * edge], this.edges[2 * edge + 1]];
    return scale3([0, 1, 2].map((k) => at[3 * a + k] + at[3 * b + k]) as Vec3, 0.5);
  }

  private shell(collider: MeshCollider, cloth: readonly number[]): Shell {
    collider.at(0);
    const among = new Uint8Array(this.n);
    for (const v of cloth) among[v] = 1;
    const edges: number[] = [];
    for (let e = 0; e < this.edges.length / 2; e++)
      if (among[this.edges[2 * e]] && among[this.edges[2 * e + 1]]) edges.push(e);
    return {
      collider,
      rim: rimOf(collider.tris, collider.now),
      cloth: Uint32Array.from(cloth),
      clear: new Float64Array(cloth.length).fill(this.margin),
      edges: Uint32Array.from(edges),
      halfway: new Float64Array(edges.length).fill(0.6 * this.margin),
    };
  }

  private skinned(object: ObjectData): Skinned {
    const { doc } = this;
    const mesh = doc.getMesh(object.data!)!;
    const to = multiply4(invert4(doc.worldMatrix(this.arm.id)), doc.worldMatrix(object.id));
    const n = mesh.positions.length / 3;
    const rest = new Float64Array(3 * n);
    for (let v = 0; v < n; v++) rest.set(transformPoint3(to, vecAt(mesh.positions, v)), 3 * v);
    const groups = new Map(doc.getVertexGroups(object.data!).map((g) => [g.name, decodeFloat32(g.weights)]));
    const bones = this.doc
      .getArmature(this.arm.data!)!
      .bones.filter((b) => b.use_deform && groups.get(b.name)?.length === n)
      .map((b) => b.name);
    const weights = denseToSkinWeights(
      bones.map((b) => groups.get(b)!),
      n,
    );
    const most = Array.from({ length: n }, (_, v) => {
      let best = -1;
      for (let i = weights.offsets[v]; i < weights.offsets[v + 1]; i++)
        if (best < 0 || weights.weights[i] > weights.weights[best]) best = i;
      return best < 0 ? null : bones[weights.bones[best]];
    });
    return { object, mesh, rest, bones, weights, most };
  }

  /** A mesh without its ribbons of hair and fur: cloth does not lie on them, and they do not hide it. */
  private solid(part: Skinned): Skinned {
    const { mesh, object } = part;
    const ribbons = object.material_slots.map((m) => !!m && this.doc.getMaterial(m)?.strands === true);
    if (!ribbons.includes(true)) return part;
    return {
      ...part,
      mesh: { ...mesh, faces: mesh.faces.filter((_, i) => !ribbons[mesh.faceMaterials[i] ?? 0]) },
    };
  }

  private lengths(at: ArrayLike<number>): Float64Array {
    const { edges } = this;
    return Float64Array.from({ length: edges.length / 2 }, (_, e) =>
      length3(sub3(vecAt(at, edges[2 * e]), vecAt(at, edges[2 * e + 1]))),
    );
  }

  /** Where a mesh of the figure lies in a pose, in the space of the armature. */
  private posed(s: Skinned, pose: ArmaturePose): Float64Array {
    const mod = s.object.modifiers.find((m) => m.type === 'ARMATURE');
    const bound = new Map(boundBones(pose, deformBones(pose), mod?.bind).map((b) => [b.name, b]));
    return Float64Array.from(
      skinPositions(
        s.rest,
        s.weights,
        s.bones.map((b) => bound.get(b)!),
        { preserveVolume: mod?.params.use_deform_preserve_volume === true },
      ),
    );
  }

  /** How far a place lies outside a shell (less than 0: under its surface); null: farther than it is looked for. */
  private signed(shell: Shell, p: Readonly<Vec3>, outside: number, hit: Float64Array): number | null {
    const { tris } = shell.collider;
    const t = shell.collider.closest(p[0], p[1], p[2], Math.max(outside, INSIDE * this.height), hit);
    if (t < 0) return null;
    if ([0, 1, 2].every((k) => hit[3 + k] < 1e-3 || shell.rim[tris[3 * t + k]])) return null;
    const d: Vec3 = [p[0] - hit[0], p[1] - hit[1], p[2] - hit[2]];
    const far = length3(d);
    if (d[0] * hit[6] + d[1] * hit[7] + d[2] * hit[8] < 0) return -far;
    if (far > outside) return null;
    if (far > 1e-6) for (let k = 0; k < 3; k++) hit[6 + k] = d[k] / far;
    return far;
  }

  /** Whether what presses on the cloth there is pressed on itself from the other side: in such a fold nothing is seen. */
  private pinched(shell: Shell, hit: Float64Array): boolean {
    const by = FOLDED * this.height;
    const beyond: Vec3 = [hit[0] + by * hit[6], hit[1] + by * hit[7], hit[2] + by * hit[8]];
    const far = this.signed(shell, beyond, 0, this.other);
    return far !== null && far < 0;
  }

  /** How deep something comes through the cloth (m), and the points of the cloth it comes through at. */
  private comesThrough(at: Float64Array, things: readonly Shell[]): { deep: number; spots: number[] } {
    const hit = new Float64Array(9);
    const spots: number[] = [];
    let most = 0;
    for (const shell of [...this.shells, ...things]) {
      const found: { v: number; deep: number }[] = [];
      shell.cloth.forEach((v, i) => {
        if (Number.isNaN(shell.clear[i]) || this.unseen[v]) return;
        const far = this.signed(shell, vecAt(at, v), 0, hit);
        if (far === null || far >= Math.min(0, shell.clear[i]) || this.pinched(shell, hit)) return;
        found.push({ v, deep: Math.min(0, shell.clear[i]) - far });
      });
      found.sort((a, b) => b.deep - a.deep);
      const deep = found[Math.min(FEW, 1 + Math.floor(this.n / 1000)) - 1]?.deep ?? 0;
      if (deep <= SEEN * this.height) continue;
      most = Math.max(most, deep);
      for (const x of found) if (x.deep > SEEN * this.height) spots.push(x.v);
    }
    return { deep: most, spots };
  }

  /** Lets the cloth come to rest over the body: `meant` is where its bones have it. `closely`: at a frame to be seen. */
  private settle(x: Float64Array, meant: Float64Array, shells: readonly Shell[], closely: boolean): void {
    const { edges, long, n, height } = this;
    const taut = this.lengths(meant);
    for (let e = 0; e < taut.length; e++) taut[e] = 1.02 * Math.max(taut[e], long[e]);
    const hit = new Float64Array(9);
    const near = new Uint8Array(n);
    /** Of each shell the points of the cloth that lie so far from it that it will not meet them here. */
    const away = shells.map((shell) => new Uint8Array(shell.cloth.length));
    /** Places on the surface with the way out of it: two points of the cloth, place, way, and how far to stay. */
    let contacts: number[] = [];
    const look = (between: boolean) => {
      contacts = [];
      shells.forEach((shell, s) => {
        near.fill(0);
        const meet = (a: number, b: number, p: Readonly<Vec3>, stay: number): boolean => {
          const far = this.signed(shell, p, 2 * REACH * height, hit);
          if (far !== null && far <= REACH * height && (far >= 0 || !this.pinched(shell, hit)))
            contacts.push(a, b, hit[0], hit[1], hit[2], hit[6], hit[7], hit[8], stay);
          return far !== null;
        };
        shell.cloth.forEach((v, i) => {
          if (away[s][i] || Number.isNaN(shell.clear[i])) return;
          if (meet(v, v, vecAt(x, v), shell.clear[i])) near[v] = 1;
          else away[s][i] = 1;
        });
        if (!between) return;
        // (between two of its points the cloth is as near)
        shell.edges.forEach((e, i) => {
          const [a, b] = [edges[2 * e], edges[2 * e + 1]];
          if ((near[a] || near[b]) && !Number.isNaN(shell.halfway[i]))
            meet(a, b, this.middle(x, e), shell.halfway[i]);
        });
      });
    };
    const push = () => {
      for (let c = 0; c < contacts.length; c += 9) {
        const [a, b] = [3 * contacts[c], 3 * contacts[c + 1]];
        let far = 0;
        for (let k = 0; k < 3; k++)
          far += (0.5 * (x[a + k] + x[b + k]) - contacts[c + 2 + k]) * contacts[c + 5 + k];
        const by = contacts[c + 8] - far;
        if (by <= 0) continue;
        for (let k = 0; k < 3; k++) {
          x[a + k] += by * contacts[c + 5 + k];
          if (b !== a) x[b + k] += by * contacts[c + 5 + k];
        }
      }
    };
    const rounds = closely ? 2 * ROUNDS : ROUNDS;
    for (let round = 0; round < rounds; round++) {
      if (round % LOOK === 0) look(closely && round >= ROUNDS);
      for (let i = 0; i < 3 * n; i++) x[i] += BACK * (meant[i] - x[i]);
      for (let q = 0; q < taut.length; q++) {
        const e = round & 1 ? taut.length - 1 - q : q;
        const [a, b] = [3 * edges[2 * e], 3 * edges[2 * e + 1]];
        const dx = x[a] - x[b];
        const dy = x[a + 1] - x[b + 1];
        const dz = x[a + 2] - x[b + 2];
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (l <= taut[e]) continue;
        const k = (0.4 * (l - taut[e])) / l;
        x[a] -= dx * k;
        x[a + 1] -= dy * k;
        x[a + 2] -= dz * k;
        x[b] += dx * k;
        x[b + 1] += dy * k;
        x[b + 2] += dz * k;
      }
      push();
    }
    if (!closely) return;
    for (let t = 0; t < EVEN; t++) {
      const off = x.map((v, i) => v - meant[i]);
      for (let v = 0; v < n; v++) {
        const beside = this.beside[v];
        if (!beside.length) continue;
        for (let k = 0; k < 3; k++) {
          let mean = 0;
          for (const w of beside) mean += off[3 * w + k];
          x[3 * v + k] = meant[3 * v + k] + 0.5 * off[3 * v + k] + (0.5 * mean) / beside.length;
        }
      }
    }
    look(true);
    push();
    push();
  }

  /** The figure, and things it is to keep clear of, at a frame. */
  private look(frame: number, things: readonly ObjectData[]): Seen {
    const key = [frame, ...things.map((x) => x.id)].join();
    const had = this.seen.get(key);
    if (had) return had;
    const { arm, garment } = this;
    const only = new Set(
      [arm, garment.object, ...this.parts.map((x) => x.object), ...things].map((x) => x.id),
    );
    const { evaluator, preview = null, shot } = this.how;
    const scene = evaluator.evaluate(frame, {
      forRender: true,
      only,
      noPhysics: true,
      preview,
      ...(shot ? { shot } : {}),
    });
    const { worldMatrix: world, pose } = scene.byId.get(arm.id)!;
    const inArm = invert4(world);
    const lies = (id: string, many?: number): Float64Array => {
      const ev = scene.byId.get(id);
      const at = ev?.mesh?.positions ?? [];
      const out = new Float64Array(many ?? at.length);
      if (!ev || at.length !== out.length) return out.fill(1e6);
      const to = multiply4(inArm, ev.worldMatrix);
      for (let v = 0; v < out.length / 3; v++) out.set(transformPoint3(to, vecAt(at, v)), 3 * v);
      return out;
    };
    const all = things.flatMap((o) => {
      const mesh = scene.byId.get(o.id)?.mesh;
      if (!mesh?.faces.length) return [];
      const at = { ...mesh, positions: lies(o.id) as unknown as number[] };
      return this.shell(new MeshCollider([{ mesh: at, matrix: identity4() }], false), this.everywhere);
    });
    const now: Seen = {
      pose: pose!,
      world,
      garment: lies(garment.object.id, garment.rest.length),
      parts: this.parts.map((part) => lies(part.object.id, part.rest.length)),
      things: all,
    };
    if (this.seen.size >= KEPT) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(key, now);
    return now;
  }

  /** How deep something comes through at a frame (m); 0: nothing does. */
  through(frame: number, things: readonly ObjectData[] = []): number {
    const seen = this.look(frame, things);
    this.place(seen.parts);
    return this.comesThrough(seen.garment, seen.things).deep;
  }

  /** How the figure stands at a frame, as far as the garment lies by it, with the things it is to keep clear of. */
  private stand(frame: number, things: readonly ObjectData[]): Stand {
    const { evaluator, preview = null } = this.how;
    const only = new Set([this.arm.id, ...things.map((x) => x.id)]);
    const { byId } = evaluator.evaluate(frame, { forRender: true, only, noPhysics: true, preview });
    const { pose, worldMatrix } = byId.get(this.arm.id)!;
    const inArm = invert4(worldMatrix);
    return {
      turned: this.leading.map((name) => ownWay(pose!, name)),
      beside: things.flatMap((x) => {
        const ev = byId.get(x.id);
        return ev?.mesh && inArm ? cornersIn(ev.mesh, multiply4(inArm, ev.worldMatrix)) : [];
      }),
    };
  }

  /** How far two stands are apart: by more than 1 the garment is to be laid anew. */
  private apart(a: Stand, b: Stand): number {
    const way = a.beside.reduce((most, p, i) => Math.max(most, length3(sub3(p, b.beside[i] ?? p))), 0);
    return Math.max(apart(a.turned, b.turned) / ANEW, way / (PASSES * this.height));
  }

  /** The frames round one of them in which something comes through without a stop, at most from one to another. */
  stretch(frame: number, from: number, until: number, things: readonly ObjectData[] = []): [number, number] {
    const to = (end: number): number => {
      const way = Math.sign(end - frame);
      if (!way) return frame;
      let last = frame;
      let [stand, through] = [this.stand(frame, things), true];
      for (let f = frame + 2 * way; way * (end - f) >= 0 && way * (f - last) <= 4; f += 2 * way) {
        const now = this.stand(f, things);
        if (this.apart(stand, now) > SAME) [stand, through] = [now, this.through(f, things) > 0];
        if (through) last = f;
      }
      if (way * (end - last) < 2) return end;
      return this.through(last + way, things) > 0 ? last + way : last;
    };
    return [to(from), to(until)];
  }

  /** How the figure stands at the frames from one to another, and at `also`. */
  private stands(from: number, until: number, also: readonly number[], things: readonly ObjectData[]) {
    const held = (f: number) => Math.min(until, Math.max(from, heldFrame(f, this.arm.anim_step)));
    const step = Math.max(1, Math.ceil((until - from) / MOST_LOOKS));
    const fixed = new Set(also.map(held));
    const all = new Set([...fixed, held(until)]);
    for (let f = from; f < until; f += step) all.add(held(f));
    const frames = [...all].sort((a, b) => a - b);
    const stands = new Map(frames.map((f) => [f, this.stand(f, things)]));
    const off = (a: number, b: number) => this.apart(stands.get(a)!, stands.get(b)!);
    /** Those at which it stands otherwise than at the one before: by so much, or by more where they would be too many. */
    return (by: number, most: number): number[] => {
      for (let much = by; ; much *= 1.4) {
        const out: number[] = [];
        for (const f of frames) {
          const last = out.at(-1);
          if (last === undefined || f === frames.at(-1) || fixed.has(f) || off(last, f) > much) out.push(f);
        }
        // (before the first of them and after the last one the garment lies as it does there)
        const spare = (f: number, beside: number | undefined) =>
          beside !== undefined && !fixed.has(f) && off(f, beside) <= SAME;
        if (spare(out[0], out[1])) out.shift();
        if (spare(out.at(-1)!, out.at(-2))) out.pop();
        if (out.length <= Math.max(most, fixed.size)) return out;
      }
    };
  }

  /**
   * How the garment has to lie at rest between two frames so that nothing of what is under it comes through, nor
   * `things` beside it: at the frames `also`, anew wherever the figure stands otherwise, and where what lies between
   * two shapes would let something through. Only round the places something comes through at is it moved at all.
   */
  lay(
    from: number,
    until: number,
    o: { also?: readonly number[]; things?: readonly ObjectData[] } = {},
  ): Covered {
    const things = o.things ?? [];
    const pick = this.stands(from, until, o.also ?? [], things);
    const looked = pick(SAME, MOST_LOOKED);
    const out: Covered = { shapes: [], looked, through: [] };
    const spots = new Set<number>();
    for (const frame of looked) {
      const seen = this.look(frame, things);
      this.place(seen.parts);
      const now = this.comesThrough(seen.garment, seen.things);
      if (now.deep) out.through.push({ frame, deep: now.deep });
      for (const v of now.spots) spots.add(v);
    }
    if (!spots.size) return out;
    const free = this.round(spots);

    const laid: Settled[] = [];
    for (const frame of pick(1, MOST_MOMENTS)) laid.push(this.settled(frame, laid.at(-1), things, free));
    const tried = new Set<number>();
    for (let i = 0; i + 1 < laid.length && laid.length < 2 * MOST_MOMENTS;) {
      let worst: Through | null = null;
      for (const frame of looked) {
        if (frame <= laid[i].frame || frame >= laid[i + 1].frame || tried.has(frame)) continue;
        const deep = this.throughShapes(frame, [laid[i], laid[i + 1]], things, 1);
        if (deep > (worst?.deep ?? 0)) worst = { frame, deep };
      }
      if (!worst) i++;
      else {
        tried.add(worst.frame);
        const more = this.settled(worst.frame, laid[i], things, free);
        if (this.throughShapes(worst.frame, [more], things, 1) < 0.7 * worst.deep)
          laid.splice(i + 1, 0, more);
      }
    }
    const shapes = gently(laid, 3 * this.n);
    const whole = this.whole(shapes, things);
    out.shapes = whole ?? shapes;
    if (whole) out.spared = true;
    return out;
  }

  /**
   * The shapes with the cloth left as its bones have it wherever laying would tear it: round a thin plate that cuts
   * through it, or where a limb has left it by the hem. That comes and goes within some frames, and along the cloth
   * over some centimetres. Null: nowhere.
   */
  private whole(shapes: Covered['shapes'], things: readonly ObjectData[]): Covered['shapes'] | null {
    let now = shapes;
    for (let round = 0; round < MENDS; round++) {
      const torn = now.map((s) => this.torn(s, things));
      if (!torn.some((spots) => spots.size)) return round ? now : null;
      const held = torn.map((spots) => (spots.size ? this.round(spots, SPARED, SPARED_FADES) : null));
      now = now.map(({ frame, shifts }) => {
        const free = new Float64Array(this.n).fill(1);
        held.forEach((by, i) => {
          const share = by && 1 - Math.abs(now[i].frame - frame) / COMES;
          if (share && share > 0) for (let v = 0; v < free.length; v++) free[v] *= 1 - share * by[v];
        });
        return { frame, shifts: shifts.map((v, i) => v * free[Math.floor(i / 3)]) };
      });
    }
    return now;
  }

  /** The points of the cloth at which a shape pulls it apart. */
  private torn({ frame, shifts }: Covered['shapes'][number], things: readonly ObjectData[]): Set<number> {
    const { edges, long, height } = this;
    const out = new Set<number>();
    const seen = this.look(frame, things);
    const at = this.laidAt(seen, shifts);
    const was = this.lengths(seen.garment);
    this.lengths(at).forEach((l, e) => {
      const before = Math.max(was[e], long[e]);
      if (l > TORN * before && l - before > TORN_BY * height) out.add(edges[2 * e]).add(edges[2 * e + 1]);
    });
    return out;
  }

  /** Where the cloth lies at a frame when it is moved so at rest. */
  private laidAt(seen: Seen, shifts: Float64Array): Float64Array {
    const { garment } = this;
    const rest = this.posed(garment, seen.pose);
    const moved = this.posed({ ...garment, rest: garment.rest.map((v, i) => v + shifts[i]) }, seen.pose);
    return seen.garment.map((v, i) => v + moved[i] - rest[i]);
  }

  /** Where something still comes through with the garment laid so; `weight`: how much of that is seen at a frame. */
  left(
    frames: readonly number[],
    shapes: Covered['shapes'],
    o: { things?: readonly ObjectData[]; weight?: (frame: number) => number } = {},
  ): Through[] {
    return frames.flatMap((frame) => {
      const deep = this.throughShapes(frame, shapes, o.things ?? [], o.weight?.(frame) ?? 1);
      return deep ? { frame, deep } : [];
    });
  }

  /** How deep something comes through at a frame when the garment is laid as shapes at some frames have it. */
  private throughShapes(
    frame: number,
    shapes: Covered['shapes'],
    things: readonly ObjectData[],
    weight: number,
  ): number {
    const seen = this.look(frame, things);
    this.place(seen.parts);
    const by = new Float64Array(3 * this.n);
    for (const { id, share } of surfaceAt(
      shapes.map((x, i) => ({ frame: x.frame, id: String(i) })),
      frame,
    ))
      shapes[Number(id)].shifts.forEach((v, i) => (by[i] += v * share * weight));
    return this.comesThrough(this.laidAt(seen, by), seen.things).deep;
  }

  /** The garment laid over the figure at a frame, from how it lay before (not at all: as the figure is made). */
  private settled(
    frame: number,
    before: Settled | undefined,
    things: readonly ObjectData[],
    free: Float64Array,
  ): Settled {
    const { doc, n, height, garment } = this;
    const seen = this.look(frame, things);
    const off = before ? before.off.slice() : new Float64Array(3 * n);
    const from = before?.pose ?? null;
    const steps = stepsBetween(from, seen.pose);
    const x = new Float64Array(3 * n);
    for (let k = 1; k <= steps; k++) {
      const end = k === steps;
      const between = end ? seen.pose : poseBetween(from, seen.pose, k / steps);
      const at = end ? seen.garment : this.posed(garment, between);
      this.place(end ? seen.parts : this.parts.map((part) => this.posed(part, between)));
      for (let i = 0; i < x.length; i++) x[i] = at[i] + off[i];
      this.settle(x, at, end ? [...this.shells, ...seen.things] : this.shells, end);
      for (let i = 0; i < x.length; i++) off[i] = x[i] - at[i];
    }
    const surface = new PosedSurface(doc, garment.object, frame, this.how);
    const shifts = new Float64Array(3 * n);
    const zero = transformPoint3(seen.world, [0, 0, 0]);
    for (let v = 0; v < n; v++) {
      const by = scale3(vecAt(off, v), free[v]);
      const far = length3(by);
      if (far <= STAYS * height) continue;
      const less = 1 - (STAYS * height) / far;
      shifts.set(scale3(surface.atRest(v, sub3(transformPoint3(seen.world, by), zero)), less), 3 * v);
    }
    return { frame, pose: seen.pose, off, shifts };
  }

  /** How freely each point of the cloth moves (0 … 1) round some of them, by the way along the cloth: in all so far
   *  from them, and less and less over some more. */
  private round(spots: ReadonlySet<number>, all = ROUND, fades = FADES): Float64Array {
    const { n, height, beside } = this;
    const { rest } = this.garment;
    const way = (a: number, b: number) => length3(sub3(vecAt(rest, a), vecAt(rest, b)));
    const end = (all + fades) * height;
    const far = new Float64Array(n).fill(Infinity);
    for (const v of spots) far[v] = 0;
    for (let open = [...spots]; open.length;) {
      const next = new Set<number>();
      for (const v of open)
        for (const w of beside[v]) {
          const now = far[v] + way(v, w);
          if (now < end && now < far[w]) {
            far[w] = now;
            next.add(w);
          }
        }
      open = [...next];
    }
    // (a button, a pocket: a piece of its own goes with the cloth it lies on)
    const pieces = this.pieces();
    const met = new Set([...pieces.keys()].flatMap((v) => (far[v] < Infinity ? pieces[v] : [])));
    const reached = [...far.keys()].filter((v) => far[v] < Infinity);
    for (let v = 0; v < n; v++) {
      if (met.has(pieces[v])) continue;
      let [near, at] = [PIECE * height, -1];
      for (const w of reached) {
        const d = way(v, w);
        if (d < near) [near, at] = [d, w];
      }
      if (at >= 0) far[v] = far[at] + near;
    }
    return far.map((d) => {
      const u = Math.min(1, Math.max(0, 1 - (d / height - all) / fades));
      return u * u * (3 - 2 * u);
    });
  }

  /** The piece of the mesh each point belongs to. */
  private pieces(): Int32Array {
    const out = new Int32Array(this.n).fill(-1);
    for (let v = 0; v < this.n; v++) {
      if (out[v] >= 0) continue;
      out[v] = v;
      for (let open = [v]; open.length;) {
        const next: number[] = [];
        for (const a of open) for (const b of this.beside[a]) if (out[b] < 0) next.push(((out[b] = v), b));
        open = next;
      }
    }
    return out;
  }

  private place(parts: readonly Float64Array[]): void {
    if (parts === this.placed) return;
    this.placed = parts;
    const all = new Float64Array(parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    for (const { collider } of this.shells) {
      collider.to = collider.from = all;
      collider.at(0);
    }
  }
}

/**
 * Shapes of neighbouring frames that come and go less suddenly: each point also goes half of the way its neighbours in
 * time have it, where that is farther. Never less than it has to.
 */
function gently(shapes: Covered['shapes'], size: number): Covered['shapes'] {
  let now = shapes.map((s) => s.shifts);
  for (let round = 0; round < GENTLY; round++)
    now = now.map((own, i) => {
      const beside = [i - 1, i + 1].filter(
        (k) => shapes[k] && Math.abs(shapes[k].frame - shapes[i].frame) <= NEIGHBOURS,
      );
      if (beside.length < 2) return own;
      const out = own.slice();
      for (let v = 0; v < size; v += 3) {
        const [x, y, z] = [0, 1, 2].map((k) => (now[beside[0]][v + k] + now[beside[1]][v + k]) / 2);
        const far = Math.hypot(x, y, z);
        const more = far && (far - (x * own[v] + y * own[v + 1] + z * own[v + 2]) / far) / (2 * far);
        if (more <= 0) continue;
        out[v] += x * more;
        out[v + 1] += y * more;
        out[v + 2] += z * more;
      }
      return out;
    });
  return shapes.map(({ frame }, i) => ({ frame, shifts: now[i] }));
}

/** Of some shapes one: each point as far as in the one that moves it farthest, in the direction of all of them. */
export function farthest(shapes: readonly (Float64Array | null)[]): Float64Array | null {
  const all = shapes.filter((s) => s !== null);
  if (!all.length) return null;
  const out = new Float64Array(all[0].length);
  for (let v = 0; v < out.length; v += 3) {
    let most = 0;
    for (const s of all) {
      const l = Math.hypot(s[v], s[v + 1], s[v + 2]);
      most = Math.max(most, l);
      for (let k = 0; k < 3; k++) out[v + k] += s[v + k] * l;
    }
    const l = Math.hypot(out[v], out[v + 1], out[v + 2]);
    for (let k = 0; k < 3; k++) out[v + k] *= l > 1e-12 ? most / l : 0;
  }
  return out;
}

/** The points at open edges of a surface; points at one place are one. */
function rimOf(tris: ArrayLike<number>, at: ArrayLike<number>): Uint8Array {
  const n = at.length / 3;
  const places = new Map<string, number>();
  const one = new Uint32Array(n);
  for (let v = 0; v < n; v++) {
    const key = `${Math.round(at[3 * v] * 1e5)},${Math.round(at[3 * v + 1] * 1e5)},${Math.round(at[3 * v + 2] * 1e5)}`;
    const first = places.get(key);
    if (first === undefined) places.set(key, v);
    one[v] = first ?? v;
  }
  const edges = new Map<number, number>();
  const each = (run: (key: number, a: number, b: number) => void) => {
    for (let t = 0; t < tris.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const a = one[tris[t + k]];
        const b = one[tris[t + ((k + 1) % 3)]];
        if (a !== b) run(Math.min(a, b) * n + Math.max(a, b), a, b);
      }
  };
  each((key) => edges.set(key, (edges.get(key) ?? 0) + 1));
  const rim = new Uint8Array(n);
  each((key, a, b) => {
    if (edges.get(key) === 1) rim[a] = rim[b] = 1;
  });
  return rim.map((_, v) => rim[one[v]]);
}

/** A bone's place in the one above it, as far from how it is made there as it is. */
const ownWay = (pose: ArmaturePose, name: string): Mat4 => {
  const b = pose.bones.get(name)!;
  const up = b.parent ? pose.bones.get(b.parent) : undefined;
  const made = up ? multiply4(invertRigid(up.rest), b.rest) : b.rest;
  const now = up ? multiply4(invert4(up.matrix), b.matrix) : b.matrix;
  return multiply4(invert4(made), now);
};

/** A pose between how a figure is made (or `from`) and another. */
function poseBetween(from: ArmaturePose | null, to: ArmaturePose, t: number): ArmaturePose {
  const bones = new Map(to.bones);
  for (const name of to.order) {
    const b = to.bones.get(name)!;
    const up = b.parent ? bones.get(b.parent) : undefined;
    const made = up ? multiply4(invertRigid(up.rest), b.rest) : b.rest;
    const way = blendMatrices(from ? ownWay(from, name) : identity4(), ownWay(to, name), t);
    const own = multiply4(made, way);
    bones.set(name, { ...b, matrix: up ? multiply4(up.matrix, own) : own });
  }
  return { ...to, bones };
}

interface Stand {
  /** How the bones that lead the garment are turned in those above them. */
  turned: Mat4[];
  /** The corners of the things beside the figure, in its space. */
  beside: Vec3[];
}

/** The corners of the box round a mesh, in another space. */
function cornersIn(mesh: MeshData, m: Mat4): Vec3[] {
  const [low, high]: [Vec3, Vec3] = [
    [Infinity, Infinity, Infinity],
    [-Infinity, -Infinity, -Infinity],
  ];
  mesh.positions.forEach((x, i) => {
    low[i % 3] = Math.min(low[i % 3], x);
    high[i % 3] = Math.max(high[i % 3], x);
  });
  return mesh.positions.length
    ? [0, 1, 2, 3, 4, 5, 6, 7].map((c) =>
        transformPoint3(m, [0, 1, 2].map((k) => (c & (1 << k) ? high[k] : low[k])) as Vec3),
      )
    : [];
}

/** By how many degrees two sets of turns are apart at most. */
function apart(from: readonly Mat4[], to: readonly Mat4[]): number {
  let most = 0;
  from.forEach((a, i) => {
    const b = to[i];
    const cos =
      (dot3([a[0], a[1], a[2]], [b[0], b[1], b[2]]) +
        dot3([a[4], a[5], a[6]], [b[4], b[5], b[6]]) +
        dot3([a[8], a[9], a[10]], [b[8], b[9], b[10]]) -
        1) /
      2;
    most = Math.max(most, Math.acos(Math.min(1, Math.max(-1, cos))));
  });
  return (most * 180) / Math.PI;
}

/** In how many steps a figure goes from one pose to another. */
function stepsBetween(from: ArmaturePose | null, to: ArmaturePose): number {
  const way = (pose: ArmaturePose | null) =>
    to.order.map((name) => (pose ? ownWay(pose, name) : identity4()));
  return Math.min(STEPS, Math.max(1, Math.ceil(apart(way(from), way(to)) / TURN)));
}
