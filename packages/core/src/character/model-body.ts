import type { Vec3 } from '../math/types';
import { dot3, normalize3, transformPoint3 } from '../math/vec3';
import { SIDES, sideSign, vlen, vsub, type Side } from '../desk/characters/rig';
import {
  HUMANOID_DEFAULT_HEIGHTS,
  type HumanoidKind,
  type HumanoidMarks,
} from '../desk/characters/mannequin';
import { under, fingerPoints, type ModelLayout, type ModelRig } from './model-rig';
import { FIVE, fingerBone, type Finger, type FingerPlan } from './skeleton';

/*
 * What a figure from another program weighs and measures on the film's skeleton: which of the film's bones
 * each of its vertices hangs on, and then, standing straight, how thick it is everywhere. The film needs
 * the second to know where the chest is that arms are folded on, how wide the feet step and what a hand
 * closes round.
 */

/** What one of the model's bones hands its vertices to: a share for each of the film's, by their height. */
export type Shares = readonly (readonly [bone: string, share: (z: number) => number])[];

/** A bone of the model that stays one: hair, a skirt, a tail, a pouch on the belt. */
export interface ExtraBone {
  name: string;
  /** The model's bone it was. */
  from: string;
  /** The bone over it, by the film's name or that of another extra bone. */
  parent: string;
  /** The film's bone whose transform takes it from the model's pose to the straight one. */
  goes: string;
}

export interface ModelBones {
  shares: Map<string, Shares>;
  extra: ExtraBone[];
  /** Bones of the model that have no place of their own here and were laid to the next one. */
  merged: string[];
}

/** More bones of its own than this no model keeps: a face of four hundred joints acts through its shapes. */
const MOST_EXTRA = 120;

const HELPERS =
  /twist|roll|helper|nub|[_.:\s-]?end$|^ik|ik$|metacarpal|inhand|palm|correct|muscle|half|share|volume|bendy|tweak/i;

const whole = (bone: string): Shares => [[bone, () => 1]];
const ramp = (z: number, a: number, b: number) => Math.min(1, Math.max(0, (z - a) / Math.max(1e-6, b - a)));

/** Shares of a bone that lies `k` of the way from one of the film's bones to the next. */
const between = (a: string, b: string, k: number): Shares =>
  k <= 0.02
    ? whole(a)
    : k >= 0.98
      ? whole(b)
      : [
          [a, () => 1 - k],
          [b, () => k],
        ];

/** Which bones of the film the bones of a model become (`face`: its eyes and its jaw by the film's names). */
export function modelBones(
  rig: ModelRig,
  lay: ModelLayout,
  face: Readonly<Record<string, string>> = {},
): ModelBones {
  const { joints: j } = lay;
  const lift = lay.bind.get('hips')![14];
  const shares = new Map<string, Shares>();
  const goes = new Map<string, string>();
  for (const [slot, bone] of rig.slots) {
    shares.set(bone, whole(slot));
    goes.set(bone, slot);
  }
  for (const [name, bone] of Object.entries(face)) {
    shares.set(bone, whole(name));
    goes.set(bone, 'head');
  }
  // a back of fewer bones than the film's is divided by height
  const T = j.neckZ - j.hipZ;
  const at = (z: number) => [z - lift - 0.09 * T, z - lift + 0.09 * T] as const;
  const hips = rig.slots.get('hips')!;
  const back = rig.slots.get('chest');
  if (lay.trunk === 'LOW' || lay.trunk === 'NONE') {
    const [a, b] = at(j.chestZ);
    const up = (z: number) => ramp(z, a, b);
    if (back) {
      shares.set(back, [
        ['spine', (z) => 1 - up(z)],
        ['chest', up],
      ]);
      goes.set(back, 'spine');
    } else {
      const [c, d] = at(j.spineZ);
      const low = (z: number) => ramp(z, c, d);
      shares.set(hips, [
        ['hips', (z) => 1 - low(z)],
        ['spine', (z) => low(z) - up(z) * low(z)],
        ['chest', (z) => up(z) * low(z)],
      ]);
    }
  } else if (lay.trunk === 'HIGH') {
    const [a, b] = at(j.spineZ);
    shares.set(hips, [
      ['hips', (z) => 1 - ramp(z, a, b)],
      ['spine', (z) => ramp(z, a, b)],
    ]);
  }
  // further bones of the back and the neck: between the film's two by where their joints lie
  const heights: [string, number][] = [
    ['hips', j.hipZ],
    ['spine', j.spineZ],
    ['chest', j.chestZ],
    ['neck', j.neckZ],
    ['head', j.headZ],
  ];
  for (let b = rig.bones.get(rig.slots.get('head')!); b && b.name !== hips;) {
    if (!shares.has(b.name)) {
      const z = b.head[2] + lift;
      const i = Math.max(0, Math.min(3, heights.findIndex(([, h]) => h > z) - 1));
      const [[low, za], [high, zb]] = [heights[i], heights[i + 1]];
      // (the chest's own joint is where the collar bones and the ribs are: over it all is chest)
      shares.set(b.name, low === 'chest' ? whole('chest') : between(low, high, ramp(z, za, zb)));
      goes.set(b.name, 'chest');
    }
    b = b.parent ? rig.bones.get(b.parent) : undefined;
  }

  // what lies between a forearm and the fingers is hand, also where there are three palms
  for (const S of SIDES)
    for (const { finger } of FIVE)
      for (let b = rig.bones.get(rig.slots.get(fingerBone(finger, 1, S)) ?? ''); b?.parent;) {
        b = rig.bones.get(b.parent);
        if (!b || shares.has(b.name)) break;
        shares.set(b.name, whole(`hand.${S}`));
        goes.set(b.name, `hand.${S}`);
      }

  // ---- the others: helpers go to the bone they help, the rest stay
  const weighs = new Map<string, number>();
  for (const s of rig.skins)
    for (const [name, w] of s.groups) {
      let n = 0;
      for (let v = 0; v < w.length; v++) if (w[v] > 0.01) n++;
      weighs.set(name, (weighs.get(name) ?? 0) + n);
    }
  const order = [...rig.bones.values()];
  const over = (name: string): string | null => {
    let b = rig.bones.get(name);
    for (let i = 0; b?.parent && i <= order.length; i++) {
      if (shares.has(b.parent)) return b.parent;
      b = rig.bones.get(b.parent);
    }
    return null;
  };
  const merged: string[] = [];
  const keep = new Set<string>();
  const rest = order.filter((b) => !shares.has(b.name) && over(b.name));
  for (const b of rest) {
    const below = [...under(rig.bones, b.name)];
    if (HELPERS.test(b.name) || !below.some((n) => weighs.get(n))) continue;
    // the last bones of fingers and toes are their ends
    if (/^(thumb|index|middle|ring|pinky|toe)\./.test(goes.get(over(b.name)!)!)) continue;
    keep.add(b.name);
  }
  // too many: those that hold least go first
  for (const b of [...keep].sort((a, c) => (weighs.get(a) ?? 0) - (weighs.get(c) ?? 0)))
    if (keep.size > MOST_EXTRA) keep.delete(b);
  const taken = new Set<string>([...FILM_BONES, ...Object.keys(face)]);
  const names = new Map<string, string>();
  const extra: ExtraBone[] = [];
  const settle = (name: string): void => {
    if (shares.has(name)) return;
    const parent = rig.bones.get(name)?.parent;
    if (parent) settle(parent);
    const up = parent && shares.has(parent) ? parent : null;
    if (!up) return;
    goes.set(name, goes.get(up)!);
    if (!keep.has(name)) {
      shares.set(name, shares.get(up)!);
      names.set(name, names.get(up) ?? goes.get(up)!);
      if (weighs.get(name)) merged.push(name);
      return;
    }
    let own = name;
    for (let i = 2; taken.has(own); i++) own = `${name}.${i}`;
    taken.add(own);
    names.set(name, own);
    shares.set(name, whole(own));
    extra.push({ name: own, from: name, parent: names.get(up) ?? goes.get(up)!, goes: goes.get(up)! });
  };
  for (const b of order) settle(b.name);
  // what the hips hang on is the body, where it holds some of it; what hangs elsewhere (a prop, controls)
  // stays with the figure's place
  const above = new Set<string>();
  for (
    let b = rig.bones.get(hips);
    b && !above.has(b.name);
    b = b.parent ? rig.bones.get(b.parent) : undefined
  )
    above.add(b.name);
  for (const b of order)
    if (!shares.has(b.name)) shares.set(b.name, whole(above.has(b.name) ? 'hips' : 'root'));
  return { shares, extra, merged };
}

/** How far a point is from the line between two others. */
function offSegment(p: Readonly<Vec3>, a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  const d = vsub(b, a);
  const k = Math.min(1, Math.max(0, dot3(vsub(p, a), d) / Math.max(1e-12, dot3(d, d))));
  return vlen(vsub(p, [a[0] + k * d[0], a[1] + k * d[1], a[2] + k * d[2]]));
}

/** The film's bone that carries most of what one of the model's bones carried at a height; null for no bone. */
export function boneAt(bones: ModelBones, name: string, z: number): string | null {
  const shares = bones.shares.get(name);
  if (!shares?.length) return null;
  return shares.reduce((a, b) => (b[1](z) > a[1](z) ? b : a))[0];
}

/** Names the film's own skeleton uses, which no bone of a model may take. */
const FILM_BONES: readonly string[] = [
  'root',
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'jaw',
  'breath',
  ...SIDES.flatMap((S) =>
    [
      ...['shoulder', 'upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot', 'toe', 'gaze', 'eye', 'ear'],
      ...['lid_upper', 'lid_lower', 'lid_mid', 'deltoid', 'elbow', 'buttock', 'knee'],
      ...FIVE.flatMap((f) => [1, 2, 3].map((i) => `${f.finger}.${i}`)),
    ].map((b) => `${b}.${S}`),
  ),
];

/**
 * The weights of a mesh of the model by the film's bones. What hangs on no bone in its file goes with the bone that is
 * nearest: it would stay behind when the figure leaves the pose it was modelled in.
 */
export function filmWeights(
  positions: ArrayLike<number>,
  groups: ReadonlyMap<string, Float32Array>,
  bones: ModelBones,
  rig: Pick<ModelRig, 'bones' | 'slots'>,
): Map<string, Float32Array> {
  const n = positions.length / 3;
  const out = new Map<string, Float32Array>();
  const of = (bone: string): Float32Array => {
    let to = out.get(bone);
    if (!to) out.set(bone, (to = new Float32Array(n)));
    return to;
  };
  const held = new Uint8Array(n);
  for (const [name, w] of groups)
    for (const [bone, share] of bones.shares.get(name) ?? []) {
      const to = of(bone);
      for (let v = 0; v < n; v++)
        if (w[v] > 0) {
          to[v] += w[v] * share(positions[3 * v + 2]);
          held[v] = 1;
        }
    }
  const own = [...rig.slots.values()].flatMap((b) => rig.bones.get(b) ?? []);
  for (let v = 0; v < n; v++) {
    if (held[v]) continue;
    const p: Vec3 = [positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]];
    let [best, far] = [own[0], Infinity];
    for (const b of own) {
      const d = offSegment(p, b.head, b.tail);
      if (d < far) [best, far] = [b, d];
    }
    for (const [bone, share] of bones.shares.get(best.name) ?? []) of(bone)[v] += share(p[2]);
  }
  for (const [bone, w] of out) if (!w.some((x) => x > 0)) out.delete(bone);
  return out;
}

/** Lets the front of the ribs rise with the breath, as on the film's own figures (weights.ts). */
export function shareBreath(
  weights: Map<string, Float32Array>,
  straight: ArrayLike<number>,
  m: Pick<HumanoidMarks, 'neckBase' | 'chestZ'>,
  h: number,
): void {
  const chest = weights.get('chest');
  if (!chest) return;
  const breath = new Float32Array(chest.length);
  const long = m.neckBase - m.chestZ;
  let any = false;
  for (let v = 0; v < chest.length; v++) {
    if (!(chest[v] > 0)) continue;
    const up = (straight[3 * v + 2] - m.chestZ - 0.5 * long) / (0.8 * long);
    const front = ramp(-straight[3 * v + 1], -0.03 * h, 0.06 * h);
    const share = 0.95 * front * front * (3 - 2 * front) * Math.max(0, 1 - up * up) ** 2;
    if (!(share > 0.01)) continue;
    breath[v] = chest[v] * share;
    chest[v] *= 1 - share;
    any = true;
  }
  if (any) weights.set('breath', breath);
}

/** The transform of any of the film's or the model's own bones to the straight pose. */
export function bindOf(lay: ModelLayout, bones: ModelBones): (bone: string) => readonly number[] {
  const goes = new Map(bones.extra.map((x) => [x.name, x.goes]));
  return (bone) =>
    lay.bind.get(goes.get(bone) ?? bone) ?? lay.bind.get(nearestOf(bone)) ?? lay.bind.get('hips')!;
}
const nearestOf = (bone: string): string => {
  const side = /\.([LR])$/.exec(bone)?.[1];
  return side && /^(thumb|index|middle|ring|pinky)\./.test(bone) ? `hand.${side}` : 'head';
};

/** A mesh of the model as it stands straight, and the film's bone each vertex hangs on most. */
export interface StraightSkin {
  positions: Float64Array;
  main: string[];
}

export function straighten(
  positions: ArrayLike<number>,
  weights: ReadonlyMap<string, Float32Array>,
  bind: (bone: string) => readonly number[],
): StraightSkin {
  const n = positions.length / 3;
  const out = new Float64Array(3 * n);
  const sum = new Float64Array(n);
  const most = new Float32Array(n);
  const main = new Array<string>(n).fill('');
  for (const [bone, w] of weights) {
    const m = bind(bone);
    for (let v = 0; v < n; v++) {
      const k = w[v];
      if (!(k > 0)) continue;
      const [x, y, z] = [positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]];
      for (let c = 0; c < 3; c++) out[3 * v + c] += k * (m[c] * x + m[4 + c] * y + m[8 + c] * z + m[12 + c]);
      sum[v] += k;
      if (k > most[v]) {
        most[v] = k;
        main[v] = bone;
      }
    }
  }
  for (let v = 0; v < n; v++)
    for (let c = 0; c < 3; c++) out[3 * v + c] = sum[v] > 0 ? out[3 * v + c] / sum[v] : positions[3 * v + c];
  return { positions: out, main };
}

// ------------------------------------------------------------------ the measures of the straight figure

/** What the film keeps of a model's body: numbers enough to build its `BodyShape` from. */
export interface ModelBody {
  kind: HumanoidKind;
  height: number;
  marks: HumanoidMarks;
  /** How far behind the hip joints the joints of the back, the neck, the head and the shoulders lie. */
  back: ModelLayout['joints']['back'];
  collar: Vec3;
  fingers: FingerPlan[];
  /** Half-widths and reaches to front and back: [t, w, f, b]. */
  torso: Row[];
  neck: Row[];
  arm: Row[];
  leg: Row[];
  face: ModelFace;
}
export type Row = [t: number, w: number, f: number, b: number];

/** Places of a model's face (m, straight figure, its left side). */
export interface ModelFace {
  eye: Vec3;
  eyeR: number;
  nose: Vec3;
  mouth: Vec3;
  ear: Vec3;
  /** The joint of its jaw, where it has a bone for it. */
  jaw?: Vec3;
}

/** The value `share` of the way through sorted numbers. */
function quantile(list: number[], share: number): number {
  if (!list.length) return NaN;
  list.sort((a, b) => a - b);
  return list[Math.min(list.length - 1, Math.max(0, Math.round(share * (list.length - 1))))];
}

const round = (x: number) => Math.round(x * 1e4) / 1e4;
const roundAll = <T>(x: T): T =>
  (typeof x === 'number'
    ? round(x)
    : Array.isArray(x)
      ? x.map(roundAll)
      : x && typeof x === 'object'
        ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, roundAll(v)]))
        : x) as T;

export interface MeasureInput {
  rig: ModelRig;
  lay: ModelLayout;
  skins: readonly StraightSkin[];
  kind?: HumanoidKind;
  /** The joints of its eyes and its jaw where it has bones for them (straight figure). */
  eyes?: Partial<Record<Side, Vec3>>;
  jaw?: Vec3;
}

/** Measures a straight figure. */
export function measureModel({ rig, lay, skins, kind: given, eyes, jaw }: MeasureInput): ModelBody {
  const { joints: j } = lay;
  const each = (test: (bone: string) => boolean, f: (x: number, y: number, z: number) => void) => {
    for (const s of skins)
      for (let v = 0; v < s.main.length; v++)
        if (s.main[v] && test(s.main[v]))
          f(s.positions[3 * v], s.positions[3 * v + 1], s.positions[3 * v + 2]);
  };
  const HEAD = /^(head|jaw|eye\.[LR])$/;

  // ---- how tall, where the chin is
  let top = -Infinity;
  each(
    (b) => HEAD.test(b),
    (_x, _y, z) => {
      if (z > top) top = z;
    },
  );
  const neckLen = j.headZ - j.neckZ;
  if (!(top > j.headZ + 0.3 * neckLen)) top = j.headZ + 0.165 * j.headZ;
  const height = top;
  const guess = (top - j.headZ) / 0.78;
  const eyeZ = SIDES.map((S) => eyes?.[S]?.[2]).filter((z) => z !== undefined);
  const brow = eyeZ.length ? Math.min(...eyeZ) - 0.02 * guess : j.headZ + 0.55 * (top - j.headZ);
  const profile = profileOf(each, HEAD, j.headZ, top, height, brow);
  const chin = Math.min(top - 0.72 * guess, Math.max(top - 1.22 * guess, profile?.chin ?? top - guess));
  const headH = top - chin;
  const kind = given ?? kindOf(height);

  // ---- hands and feet
  const fingers = FIVE.map((f) => fingerOf(rig, lay, f, each, j.hand));
  const [heel, toe] = footOf(each, j.ankleZ, height);
  const toeJoint = SIDES.map((S) => rig.slots.get(`toe.${S}`)).every(Boolean)
    ? SIDES.reduce((sum, S) => {
        const m = lay.bind.get(`foot.${S}`)!;
        return sum + transformPoint3(m, rig.bones.get(rig.slots.get(`toe.${S}`)!)!.head)[1] / 2;
      }, 0)
    : NaN;
  const ballY = toeJoint < 0.3 * toe && toeJoint > 0.9 * toe ? toeJoint : 0.68 * toe;
  // (the heel and the toe of a foot reach a little over what the marks say: foot.ts)
  const heelY = heel / 1.2;
  const marks: HumanoidMarks = {
    headH,
    chin,
    neckTop: j.headZ,
    neckBase: j.neckZ,
    hipZ: j.hipZ,
    spineZ: j.spineZ,
    chestZ: j.chestZ,
    shZ: j.shZ,
    elbowZ: j.elbowZ,
    wristZ: j.wristZ,
    tipZ: j.wristZ - j.hand,
    kneeZ: j.kneeZ,
    ankleZ: j.ankleZ,
    T: j.neckZ - j.hipZ,
    shX: j.shX,
    hipX: j.hipX,
    heelY,
    ballY,
    toeY: (toe + 0.25 * ballY + 0.06 * heelY) / 1.31,
  };

  // ---- how thick
  const h = height;
  const slices = (
    bones: (b: string) => boolean,
    places: readonly (readonly [t: number, z: number])[],
    axis: (S: Side) => readonly [x: number, y: number],
    usual: readonly (readonly [w: number, f: number, b: number])[],
    pair: boolean,
  ): Row[] => {
    const found = places.map(() => ({ w: [] as number[], f: [] as number[], b: [] as number[] }));
    const near = 0.022 * h;
    each(bones, (x, y, z) => {
      const S: Side = x >= 0 ? 'L' : 'R';
      const [ax, ay] = axis(S);
      const side = pair ? sideSign(S) * (x - ax) : Math.abs(x);
      places.forEach(([, pz], i) => {
        if (Math.abs(z - pz) > near) return;
        found[i].w.push(Math.abs(side));
        found[i].f.push(ay - y);
        found[i].b.push(y - ay);
      });
    });
    return places.map(([t], i): Row => {
      const [w, f, b] = usual[i].map((x) => x * h);
      const g = found[i];
      const has = g.w.length >= 8;
      const pick = (list: number[], u: number) =>
        has ? Math.min(2.4 * u, Math.max(0.45 * u, quantile(list, 0.94))) : u;
      return [t, pick(g.w, w), pick(g.f, f), pick(g.b, b)];
    });
  };
  const { hipZ, chestZ: _c, neckBase, T, shZ } = marks;
  const z0 = hipZ - 0.05 * h;
  const z1 = neckBase + 0.012 * h;
  const TRUNK: [number, [number, number, number]][] = [
    [z0, [0.066, 0.042, 0.056]],
    [hipZ - 0.004 * h, [0.086, 0.053, 0.069]],
    [hipZ + 0.18 * T, [0.083, 0.054, 0.061]],
    [hipZ + 0.38 * T, [0.07, 0.051, 0.048]],
    [hipZ + 0.58 * T, [0.077, 0.057, 0.054]],
    [hipZ + 0.78 * T, [0.084, 0.06, 0.061]],
    [Math.min(shZ + 0.004 * h, neckBase - 0.002 * h), [0.072, 0.044, 0.058]],
    [z1, [0.036, 0.032, 0.04]],
  ];
  const torso = slices(
    (b) => /^(hips|spine|chest|neck|shoulder\.[LR])$/.test(b),
    TRUNK.map(([z]) => [(z - z0) / (z1 - z0), z] as const),
    () => [0, 0],
    TRUNK.map(([, u]) => u),
    false,
  );
  const neckY = j.back.neck;
  const neck = slices(
    (b) => b === 'neck' || b === 'head',
    [0, 0.35, 0.8].map((t) => [t, neckBase + t * (marks.neckTop - neckBase)] as const),
    () => [0, neckY],
    [
      [0.032, 0.029, 0.033],
      [0.0285, 0.0285, 0.03],
      [0.029, 0.0285, 0.03],
    ],
    false,
  );
  neck[2][0] = 1;
  const armLen = shZ - marks.wristZ;
  const elbow = (shZ - marks.elbowZ) / armLen;
  const ARM: [number, [number, number, number]][] = [
    [0.02, [0.0275, 0.029, 0.029]],
    [0.16, [0.0285, 0.03, 0.03]],
    [0.36, [0.0245, 0.0262, 0.0262]],
    [elbow, [0.0202, 0.0206, 0.0206]],
    [Math.min(0.8, elbow + 0.15), [0.0202, 0.0222, 0.0222]],
    [0.88, [0.0142, 0.0174, 0.0174]],
    [0.99, [0.0118, 0.0152, 0.0152]],
  ];
  const arm = slices(
    (b) => /^(upper_arm|forearm|hand)\./.test(b),
    ARM.map(([t]) => [t, shZ - t * armLen] as const),
    (S) => [sideSign(S) * marks.shX, j.back.arm],
    ARM.map(([, u]) => u),
    true,
  );
  const legLen = hipZ - marks.ankleZ;
  const knee = (hipZ - marks.kneeZ) / legLen;
  const LEG: [number, [number, number, number]][] = [
    [0, [0.046, 0.048, 0.054]],
    [0.14, [0.0485, 0.051, 0.053]],
    [0.32, [0.043, 0.0455, 0.045]],
    [knee - 0.02, [0.0322, 0.0345, 0.0315]],
    [knee + 0.06, [0.0305, 0.032, 0.032]],
    [0.7, [0.0312, 0.028, 0.0375]],
    [0.88, [0.0232, 0.0225, 0.0265]],
    [1, [0.0212, 0.022, 0.0245]],
  ];
  const leg = slices(
    (b) => /^(thigh|shin)\./.test(b),
    LEG.map(([t]) => [t, hipZ - t * legLen] as const),
    (S) => [sideSign(S) * marks.hipX, 0],
    LEG.map(([, u]) => u),
    true,
  );

  // ---- the face
  const H = headH;
  const nose: Vec3 = profile?.nose ?? [0, j.back.head - 0.45 * H, chin + 0.3 * H];
  const own = SIDES.map((S) => eyes?.[S] && ([Math.abs(eyes[S][0]), eyes[S][1], eyes[S][2]] as Vec3)).filter(
    (e): e is Vec3 => !!e,
  );
  const eye: Vec3 = own.length
    ? ([0, 1, 2].map((c) => own.reduce((a, e) => a + e[c], 0) / own.length) as Vec3)
    : [0.155 * H, nose[1] + 0.2 * H, chin + 0.48 * H];
  const wide: number[] = [];
  each(
    (b) => HEAD.test(b),
    (x, y, z) => {
      if (Math.abs(z - eye[2]) < 0.06 * H && Math.abs(y - j.back.head) < 0.25 * H) wide.push(Math.abs(x));
    },
  );
  const face: ModelFace = {
    eye,
    eyeR: 0.06 * H,
    nose,
    mouth: [0, nose[1] + 0.06 * H, nose[2] - 0.13 * H],
    ear: [
      Math.min(0.55 * H, Math.max(0.28 * H, quantile(wide, 0.96) || 0.36 * H)),
      j.back.head,
      eye[2] - 0.04 * H,
    ],
    ...(jaw ? { jaw } : {}),
  };
  return roundAll({
    kind,
    height,
    marks,
    back: j.back,
    collar: j.collar,
    fingers,
    torso,
    neck,
    arm,
    leg,
    face,
  });
}

type Each = (test: (bone: string) => boolean, f: (x: number, y: number, z: number) => void) => void;

/**
 * The line of a face from the side: its foremost point between brow and mouth, and where the chin turns in (null:
 * nowhere, as on a robot's).
 */
function profileOf(
  each: Each,
  head: RegExp,
  from: number,
  top: number,
  h: number,
  brow: number,
): { nose: Vec3; chin: number | null } | null {
  const step = 0.004 * h;
  const low = from - 0.06 * h;
  const n = Math.ceil((top - low) / step) + 1;
  const front = new Float64Array(n).fill(Infinity);
  each(
    (b) => head.test(b) || b === 'neck',
    (x, y, z) => {
      if (Math.abs(x) > 0.014 * h) return;
      const i = Math.round((z - low) / step);
      if (i >= 0 && i < n && y < front[i]) front[i] = y;
    },
  );
  // empty rows between two that are known
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(front[i])) continue;
    for (let k = last + 1; last >= 0 && k < i; k++)
      front[k] = front[last] + ((front[i] - front[last]) * (k - last)) / (i - last);
    last = i;
  }
  const at = (z: number) => Math.min(n - 1, Math.max(0, Math.round((z - low) / step)));
  let nose = -1;
  const H = top - from;
  for (let i = at(from + 0.02 * H); i <= at(brow); i++)
    if (Number.isFinite(front[i]) && (nose < 0 || front[i] < front[nose])) nose = i;
  if (nose < 0) return null;
  const neck = Math.max(...[...front].slice(0, nose).filter(Number.isFinite), front[nose]);
  // from the lips down until the profile has gone half-way back to the throat
  const lips = Math.max(0, nose - Math.round((0.12 * H) / step));
  const limit = front[lips] + 0.5 * (neck - front[lips]);
  let i = lips;
  while (i > 0 && Number.isFinite(front[i - 1]) && front[i - 1] < limit) i--;
  if (neck - front[lips] < 0.02 * h || i === 0)
    return { nose: [0, front[nose], low + nose * step], chin: null };
  return { nose: [0, front[nose], low + nose * step], chin: low + i * step };
}

/** What kind of person the desk takes a figure of this height for. */
export function kindOf(height: number): HumanoidKind {
  if (height < (HUMANOID_DEFAULT_HEIGHTS.toddler + HUMANOID_DEFAULT_HEIGHTS.child) / 2) return 'toddler';
  return height < (HUMANOID_DEFAULT_HEIGHTS.child + HUMANOID_DEFAULT_HEIGHTS.woman) / 2 ? 'child' : 'adult';
}

/** Where a straight foot begins and ends along Y. */
function footOf(each: Each, ankleZ: number, h: number): [heel: number, toe: number] {
  const ys: number[] = [];
  each(
    (b) => /^(foot|toe)\./.test(b),
    (_x, y, z) => {
      if (z < 1.1 * ankleZ + 0.01 * h) ys.push(y);
    },
  );
  const usual: [number, number] = [0.036 * h, -0.13 * h];
  if (ys.length < 8) return usual;
  const heel = quantile(ys, 0.995);
  const toe = quantile(ys, 0.005);
  return [Math.min(0.09 * h, Math.max(0.012 * h, heel)), Math.max(-0.26 * h, Math.min(-0.07 * h, toe))];
}

/** A finger's measures in the hand's frame: the model's own where it has the finger, else the usual ones. */
function fingerOf(rig: ModelRig, lay: ModelLayout, usual: FingerPlan, each: Each, hand: number): FingerPlan {
  const found: { base: Vec3; lengths: number[] }[] = [];
  for (const S of SIDES) {
    const p = fingerPoints(rig, usual.finger, S);
    if (!p) continue;
    const f = lay.hands[S];
    const d = vsub(p[0], f.wrist);
    found.push({
      base: [dot3(d, f.along) / hand, dot3(d, f.across) / hand, dot3(d, f.palm) / hand],
      lengths: p.slice(1).map((q, i) => vlen(vsub(q, p[i])) / hand),
    });
  }
  if (!found.length) return { ...usual };
  const mean = (f: (x: (typeof found)[number]) => number) =>
    found.reduce((a, x) => a + f(x), 0) / found.length;
  const lengths = [0, 1, 2].map((i) =>
    found.every((x) => x.lengths[i] > 0)
      ? Math.min(
          0.6,
          Math.max(
            0.03,
            mean((x) => x.lengths[i]),
          ),
        )
      : usual.lengths[i] * 0.5,
  ) as Vec3;
  return {
    ...usual,
    base: [0, 1, 2].map((c) => mean((x) => x.base[c])) as Vec3,
    lengths,
    radius: radiusOf(rig, usual, each, hand),
  };
}

/** How thick a finger is at its root and its tip (hand lengths). */
function radiusOf(rig: ModelRig, usual: FingerPlan, _each: Each, hand: number): [number, number] {
  const far: [number[], number[]] = [[], []];
  for (const S of SIDES)
    for (const [k, i] of [
      [0, 1],
      [1, 3],
    ] as const) {
      const name = rig.slots.get(fingerBone(usual.finger as Finger, i, S));
      const b = name && rig.bones.get(name);
      if (!b) continue;
      const d = normalize3(vsub(b.tail, b.head));
      for (const s of rig.skins) {
        const w = s.groups.get(b.name);
        if (!w) continue;
        for (let v = 0; v < w.length; v++) {
          if (w[v] < 0.6) continue;
          const p = vsub([s.positions[3 * v], s.positions[3 * v + 1], s.positions[3 * v + 2]], b.head);
          const along = dot3(p, d);
          if (along < 0) continue;
          far[k].push(Math.sqrt(Math.max(0, dot3(p, p) - along * along)) / hand);
        }
      }
    }
  return [0, 1].map((k) =>
    far[k].length >= 6
      ? Math.min(1.9 * usual.radius[k], Math.max(0.6 * usual.radius[k], quantile(far[k], 0.6)))
      : usual.radius[k],
  ) as [number, number];
}
