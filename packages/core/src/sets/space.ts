import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { SceneRaycaster, type RaycastTarget, type SceneHit } from '../generate/spatial';
import { evaluateScene } from '../eval/evaluate';
import { collectionMembers } from '../instancing/collections';
import type { MeshData } from '../mesh/types';
import { readSet, SET_PROPS_KEYS } from './write';

/*
 * What the sets of a film put in the way of cameras and people: the meshes of their collections and the
 * copies of everything tall, as the scene is evaluated, for rays (docs/film-sets.md, "Filming in a set").
 * A face one sees through stops no ray, nor does one drawn from its front alone that is met from behind:
 * the wall of a room with the camera outside it.
 *
 * Pieces the desk knows by their role (landmarks, props, actors) are left to it (desk/layout.ts).
 */

/** Copies lower than this are ground cover: grass, flowers, pebbles (m). */
export const GROUND_COVER_M = 0.9;
/** How high a camera stays above ground and water, and how near it may come to anything else (m). */
export const CAMERA_ABOVE_M = 0.25;
export const CAMERA_ROOM_M = 0.1;
/** What is nearer to the lens than this can spoil a picture (m); farther, it belongs to it. */
export const FOREGROUND_M = 3;
/** The most a step takes feet up (m). */
const STEP_M = 0.45;
/** How far rays look for what lies round a point (m): farther than any set reaches. */
const REACH_M = 2000;
/** The most surfaces a ray passes through: panes, walls seen from behind. */
const PASSES = 48;
/** A surface feet stand on is at least this much level (the up share of its normal). */
const STANDABLE = 0.55;

/** Where a foot touches the ground round its middle (m). */
const FOOT = [
  [0, 0],
  [0.07, 0.05],
  [-0.07, 0.05],
  [0.07, -0.05],
  [-0.07, -0.05],
] as const;

const WATER = /\b(water|sea|ocean|lake|pond|river|pool|stream|lagoon|creek|brook|canal)\b/i;
const GROUND =
  /\b(ground|floor|terrain|street|road|path|paving|pavement|lawn|sand|beach|field|deck|snow|dirt|yard)\b/i;

type PartKind = 'GROUND' | 'WATER' | 'SOLID';

/** A piece of a set in findings: the object and what to call it. */
export interface SetPieceRef {
  owner: string;
  label: string;
}

/** A piece and the room it takes, along the axes of the world. */
export interface SetPiece extends SetPieceRef {
  min: Vec3;
  max: Vec3;
}

interface Part extends SetPieceRef {
  kind: PartKind;
  /** By material slot: 1 seen through, 2 drawn from its front alone. */
  faces: Uint8Array;
}

/** Rays as SceneRaycaster casts them: one caster, or several as one. */
export type SolidCaster = Pick<SceneRaycaster, 'cast' | 'castAll'>;

/** Two casters as one: the nearest hit of both. */
export function joinCasters(a: SolidCaster, b: SolidCaster): SolidCaster {
  return {
    cast(origin, direction, maxDistance = Infinity, opts) {
      const p = a.cast(origin, direction, maxDistance, opts);
      return b.cast(origin, direction, p ? Math.min(maxDistance, p.distance) : maxDistance, opts) ?? p;
    },
    castAll(origin, direction, maxDistance = Infinity, maxHits = 64, opts) {
      const hits = [a, b].flatMap((c) => c.castAll(origin, direction, maxDistance, maxHits, opts));
      return hits.sort((x, y) => x.distance - y.distance).slice(0, maxHits);
    },
  };
}

type SkipTarget = (t: RaycastTarget) => boolean;

/** Rays that pass some targets. */
export const passing = (rays: SolidCaster, gone: SkipTarget): SolidCaster => {
  const without = (skip?: SkipTarget): SkipTarget => (skip ? (t) => gone(t) || skip(t) : gone);
  return {
    cast: (origin, direction, most, opts) =>
      rays.cast(origin, direction, most, { ...opts, skip: without(opts?.skip) }),
    castAll: (origin, direction, most, hits, opts) =>
      rays.castAll(origin, direction, most, hits, { ...opts, skip: without(opts?.skip) }),
  };
};

/**
 * Height of what somebody near height `z` stands on at a place: ground, a floor, a bridge, a stair, not more
 * than a step above; null when nothing carries them.
 */
export function footingOn(
  rays: SolidCaster,
  x: number,
  y: number,
  z: number,
  skip?: SkipTarget,
): number | null {
  let best: number | null = null;
  // a foot covers the gaps between planks
  for (const [dx, dy] of FOOT) {
    const hit = rays.cast([x + dx, y + dy, z + STEP_M], [0, 0, -1], REACH_M, { skip });
    if (!hit?.front || hit.normal[2] < STANDABLE) continue;
    if (best === null || hit.point[2] > best) best = hit.point[2];
  }
  return best;
}

/**
 * What is in the room of somebody `height` tall whose feet are at `at`, within `radius` round them, from over
 * a step to the crown of the head; null when there is room.
 */
export function bodyHit(
  rays: SolidCaster,
  at: Readonly<Vec3>,
  height: number,
  radius: number,
  skip?: SkipTarget,
): SceneHit | null {
  const [x, y, z] = at;
  const low = z + Math.min(0.3, 0.25 * height);
  const up = rays.cast([x, y, low], [0, 0, 1], z + height + 0.05 - low, { skip });
  if (up) return up;
  const down = rays.cast([x, y, z + height], [0, 0, -1], z + height - low, { skip });
  if (down) return down;
  for (const share of [0.28, 0.55, 0.9])
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const hit = rays.cast([x, y, z + share * height], [Math.cos(a), Math.sin(a), 0], radius, { skip });
      if (hit) return hit;
    }
  return null;
}

/** Directions evenly round a point. */
const AROUND: readonly Vec3[] = [
  ...[-1, 1].flatMap((s): Vec3[] => [
    [s, 0, 0],
    [0, s, 0],
    [0, 0, s],
  ]),
  ...[-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z): Vec3 => [x, y, z]))),
];

/** What the sets of a frame put in the way. */
export class SetSpace implements SolidCaster {
  constructor(
    /** The piece each target of a ray belongs to. */
    readonly owners: ReadonlyMap<string, Part>,
    private readonly all: SolidCaster,
    private readonly ground: SolidCaster,
    /** A height above everything, where rays down start. */
    private readonly top: number,
    /** What the rays meet, by its id. */
    private readonly targets: ReadonlyMap<string, RaycastTarget>,
    /** The rooms among the sets: as broad and deep as the floor, from there to the ceiling. */
    private readonly rooms: readonly SetPiece[],
  ) {}

  /** Whether there is a room among the sets. */
  get indoors(): boolean {
    return this.rooms.length > 0;
  }

  /** Whether a point is in one of the rooms, or with `hallways` in what lies behind their doors. */
  inRoom(p: Readonly<Vec3>, hallways = false): boolean {
    return this.rooms.some(
      (r) => (hallways || !HALLWAY.test(r.label)) && p.every((v, i) => v >= r.min[i] && v <= r.max[i]),
    );
  }

  /** The single pieces (no copies of a wood) whose label a test accepts. */
  pieces(is: (label: string) => boolean): SetPiece[] {
    const out: SetPiece[] = [];
    for (const [id, p] of this.owners) {
      const t = p.kind === 'SOLID' && is(p.label) ? this.targets.get(id) : undefined;
      if (t && !t.instancer) out.push({ owner: p.owner, label: p.label, ...boxOf(t) });
    }
    return out;
  }

  /**
   * How much of a picture (0 … 1) shows what is not in the room its subject at `target` is in: a camera that
   * stands before the open side of a room sees past its walls. `ray`: the direction at x and y in −1 … 1 of
   * the frame. 0 for a subject in no room.
   */
  outside(
    eye: Readonly<Vec3>,
    target: Readonly<Vec3>,
    ray: (x: number, y: number) => Readonly<Vec3>,
  ): number {
    const room = this.rooms.find((r) => target.every((v, i) => v > r.min[i] - 0.3 && v < r.max[i] + 0.3));
    if (!room) return 0;
    const [nx, ny] = [16, 9];
    let n = 0;
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < ny; j++) {
        // the edges of the picture count too
        if (!meetsBox(room, eye, ray((i / (nx - 1)) * 2 - 1, (j / (ny - 1)) * 2 - 1))) n++;
      }
    return n / (nx * ny);
  }

  /** Whether the sets have a ground of their own. */
  get hasGround(): boolean {
    for (const p of this.owners.values()) if (p.kind === 'GROUND') return true;
    return false;
  }

  private passes(hit: SceneHit): boolean {
    const part = this.owners.get(hit.target.id);
    if (!part) return true;
    if (part.kind === 'WATER') return true;
    const slot = hit.target.mesh.faceMaterials[hit.face] ?? 0;
    const f = part.faces.length ? part.faces[Math.min(Math.max(0, slot), part.faces.length - 1)] : 0;
    return f === 1 || (f === 2 && !hit.front);
  }

  /** The first surface in the way along a ray (as SceneRaycaster.cast). */
  cast(
    origin: Readonly<Vec3>,
    direction: Readonly<Vec3>,
    maxDistance = Infinity,
    opts: { minDistance?: number; skip?: (t: RaycastTarget) => boolean } = {},
  ): SceneHit | null {
    let from = opts.minDistance ?? 0;
    for (let k = 0; k < PASSES; k++) {
      const hit = this.all.cast(origin, direction, maxDistance, { minDistance: from, skip: opts.skip });
      if (!hit || !this.passes(hit)) return hit;
      from = hit.distance + 1e-6 * Math.max(1, hit.distance);
    }
    return null;
  }

  /** Every surface in the way along a ray, nearest first. */
  castAll(
    origin: Readonly<Vec3>,
    direction: Readonly<Vec3>,
    maxDistance = Infinity,
    maxHits = 64,
    opts: { skip?: (t: RaycastTarget) => boolean } = {},
  ): SceneHit[] {
    return this.all
      .castAll(origin, direction, maxDistance, maxHits + PASSES, opts)
      .filter((h) => !this.passes(h))
      .slice(0, maxHits);
  }

  /** Height of the ground (with `water`, of water above it too) at a place; null: the set has none there. */
  groundAt(x: number, y: number, water = false): number | null {
    let from = 0;
    for (let k = 0; k < PASSES; k++) {
      const hit = this.ground.cast([x, y, this.top], [0, 0, -1], REACH_M, { minDistance: from });
      if (!hit) return null;
      const part = this.owners.get(hit.target.id)!;
      if (part.kind === 'GROUND' ? Math.abs(hit.normal[2]) > 0.05 : water) return hit.point[2];
      from = hit.distance + 1e-6 * Math.max(1, hit.distance);
    }
    return null;
  }

  /** {@link footingOn} the sets. */
  footing(x: number, y: number, z: number): number | null {
    return footingOn(this, x, y, z);
  }

  /** The piece that takes the room of somebody `height` tall at `at`, within `radius` round them (bodyHit). */
  bodyIn(at: Readonly<Vec3>, height: number, radius: number): SetPieceRef | null {
    const hit = bodyHit(this, at, height, radius);
    return hit && this.ref(hit);
  }

  /**
   * What a camera at `p` cannot stand in: a piece round it, one it all but touches, or the ground it would
   * be under or hardly over; null in the open. `skip` leaves out pieces a camera does not see.
   */
  cameraIn(p: Readonly<Vec3>, skip?: (t: RaycastTarget) => boolean): SetPieceRef | null {
    const over = this.ground.cast(p, [0, 0, 1], REACH_M);
    const under = this.ground.cast(p, [0, 0, -1], REACH_M);
    // below the ground, or below a floor with nothing under it
    if (over && (!over.front || !under)) return this.ref(over);
    if (under && under.distance < CAMERA_ABOVE_M) return this.ref(under);
    const held = new Map<string, number>();
    for (const d of AROUND) {
      const hit = this.cast(p, d, REACH_M, { skip });
      if (!hit) continue;
      if (hit.distance < CAMERA_ROOM_M) return this.ref(hit);
      if (hit.front) continue;
      const owner = this.owners.get(hit.target.id)!.owner;
      held.set(owner, (held.get(owner) ?? 0) + 1);
      // most of what is seen from there is the inside of one thing
      if (held.get(owner)! >= AROUND.length * 0.6) return this.ref(hit);
    }
    return null;
  }

  /**
   * How much of a picture (0 … 1) pieces before its subject cover: a branch before the lens, the corner of
   * a house. `far` is how far away the subject is, `ray` the direction at x and y in −1 … 1 of the frame.
   * The ground covers nothing, nor does what `skip` leaves out.
   */
  cover(
    eye: Readonly<Vec3>,
    ray: (x: number, y: number) => Readonly<Vec3>,
    far: number,
    skip?: (t: RaycastTarget) => boolean,
  ): number {
    const near = Math.min(FOREGROUND_M, 0.45 * far);
    const [nx, ny] = [9, 6];
    let n = 0;
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < ny; j++) {
        const d = ray(((i + 0.5) / nx) * 2 - 1, ((j + 0.5) / ny) * 2 - 1);
        const hit = this.cast(eye, d, near, { skip });
        if (hit && this.owners.get(hit.target.id)!.kind === 'SOLID') n++;
      }
    return n / (nx * ny);
  }

  private ref(hit: SceneHit): SetPieceRef {
    const { owner, label } = this.owners.get(hit.target.id)!;
    return { owner, label };
  }
}

/** Whether a ray from `p` along `d` passes through a box. */
function meetsBox(b: Pick<SetPiece, 'min' | 'max'>, p: Readonly<Vec3>, d: Readonly<Vec3>): boolean {
  let [near, far] = [0, Infinity];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (p[i] < b.min[i] || p[i] > b.max[i]) return false;
      continue;
    }
    const [a, c] = [(b.min[i] - p[i]) / d[i], (b.max[i] - p[i]) / d[i]];
    near = Math.max(near, Math.min(a, c));
    far = Math.min(far, Math.max(a, c));
  }
  return near <= far;
}

const boxes = new WeakMap<RaycastTarget, Pick<SetPiece, 'min' | 'max'>>();

/** The room the mesh of a target takes, along the axes of the world. */
function boxOf(t: RaycastTarget): Pick<SetPiece, 'min' | 'max'> {
  const was = boxes.get(t);
  if (was) return was;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const p = t.mesh.positions;
  for (let k = 0; k + 2 < p.length; k += 3) {
    const q = transformPoint3(t.matrix, [p[k], p[k + 1], p[k + 2]]);
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], q[i]);
      max[i] = Math.max(max[i], q[i]);
    }
  }
  const box = { min, max };
  boxes.set(t, box);
  return box;
}

/** The collections of the film that are sets and still there. */
export const filmSetIds = (doc: SceneDoc): string[] =>
  doc.getFilm().sets.filter((id) => !!doc.getCollection(id));

/** Whether a project is a film: it has a script, or sets. */
export const isFilm = (doc: SceneDoc): boolean => filmSetIds(doc).length > 0 || doc.getScript().trim() !== '';

/** The pieces of some sets, read once: what stands still, and what moves, to be placed at each frame. */
export class SetPieces {
  private readonly all: SceneRaycaster;
  private readonly ground: SceneRaycaster;
  private readonly top: number;
  private readonly still: SetSpace;
  private readonly targets: ReadonlyMap<string, RaycastTarget>;

  constructor(
    still: readonly RaycastTarget[],
    private readonly moving: readonly RaycastTarget[],
    private readonly parts: ReadonlyMap<string, Part>,
    private readonly rooms: readonly SetPiece[],
  ) {
    this.all = new SceneRaycaster(still);
    this.ground = new SceneRaycaster(this.grounds(still));
    this.top = topOf(this.all);
    this.targets = byId(still);
    this.still = new SetSpace(parts, this.all, this.ground, this.top, this.targets, rooms);
  }

  /** The space at a frame; `world` gives the matrices of the objects there. */
  at(world: (id: string) => Mat4): SetSpace {
    if (!this.moving.length) return this.still;
    const targets = this.moving.map((t) => ({ ...t, matrix: world(t.objectId) }));
    const all = new SceneRaycaster(targets);
    return new SetSpace(
      this.parts,
      joinCasters(this.all, all),
      joinCasters(this.ground, new SceneRaycaster(this.grounds(targets))),
      Math.max(this.top, topOf(all)),
      new Map([...this.targets, ...byId(targets)]),
      this.rooms,
    );
  }

  private grounds(targets: readonly RaycastTarget[]): RaycastTarget[] {
    return targets.filter((t) => this.parts.get(t.id)!.kind !== 'SOLID');
  }
}

const byId = (targets: readonly RaycastTarget[]): Map<string, RaycastTarget> =>
  new Map(targets.map((t) => [t.id, t]));

const topOf = (rays: SceneRaycaster): number => {
  const high = rays.bounds().max[2];
  return Number.isFinite(high) ? high + 1 : 1;
};

/**
 * Reads what the sets `sets` (collections) put in the way, as the scene is at `frame`; null: nothing.
 * `moves` tells the objects that do not stand still, `without` names those that are not there.
 */
export function readSetPieces(
  doc: SceneDoc,
  sets: readonly string[],
  frame: number,
  how: { moves?: (id: string) => boolean; without?: ReadonlySet<string> } = {},
): SetPieces | null {
  const { moves = () => false, without } = how;
  const members = new Map<string, ObjectData>();
  for (const id of sets)
    for (const o of collectionMembers(doc, id)) if (!without?.has(o.id)) members.set(o.id, o);
  if (!members.size) return null;
  const known = new Map<string, boolean>();
  /** Whether the desk knows the object, or it hangs from one the desk knows, or from a skeleton. */
  const deskOwn = (id: string): boolean => {
    const was = known.get(id);
    if (was !== undefined) return was;
    known.set(id, false);
    const o = members.get(id) ?? doc.getObject(id);
    const own =
      !!o &&
      (o.type === 'ARMATURE' ||
        !!o.custom_props.desk_role ||
        !!o.custom_props.desk_actor ||
        (!!o.parent && deskOwn(o.parent)));
    known.set(id, own);
    return own;
  };
  const still: RaycastTarget[] = [];
  const moving: RaycastTarget[] = [];
  const parts = new Map<string, Part>();
  const ev = evaluateScene(doc, frame, { noPhysics: true });
  for (const o of ev.objects) {
    if (!o.mesh?.faces.length || !o.renderVisible || !members.has(o.id) || deskOwn(o.id)) continue;
    const target = { id: o.id, objectId: o.id, instancer: null, mesh: o.mesh, matrix: o.worldMatrix };
    (moves(o.id) ? moving : still).push(target);
    parts.set(o.id, { owner: o.id, label: o.name, kind: kindOf(o.data), faces: facesOf(doc, o.data) });
  }
  const tall = new Map<MeshData, number>();
  for (const i of ev.instances) {
    if (i.particle || !members.has(i.ownerId) || deskOwn(i.ownerId)) continue;
    const from = ev.byId.get(i.sourceId);
    if (!from?.mesh?.faces.length) continue;
    let high = tall.get(from.mesh);
    if (high === undefined) tall.set(from.mesh, (high = heightOf(from.mesh)));
    if (high * Math.hypot(i.matrix[8], i.matrix[9], i.matrix[10]) < GROUND_COVER_M) continue;
    still.push({ id: i.id, objectId: i.sourceId, instancer: i.ownerId, mesh: from.mesh, matrix: i.matrix });
    parts.set(i.id, {
      owner: i.ownerId,
      label: ev.byId.get(i.ownerId)?.name ?? from.name,
      kind: 'SOLID',
      faces: facesOf(doc, from.data),
    });
  }
  return parts.size ? new SetPieces(still, moving, parts, roomsOf(doc, sets, still, parts)) : null;
}

/** How far the floor of a room reaches under its walls (kinds/room.ts). */
const FLOOR_UNDER_WALLS_M = 0.12;

const SHELL = /\b(?:floor|wall|ceiling|roof)$/i;

/** What lies behind the door of a room (kinds/room.ts), and how far it reaches into the wall between (m). */
const HALLWAY = /\bhallway(?: \d+)?$/i;
const HALL_REACH_M = 0.25;
const reaching = (b: Pick<SetPiece, 'min' | 'max'>, by: number): Pick<SetPiece, 'min' | 'max'> => ({
  min: [b.min[0] - by, b.min[1] - by, b.min[2]],
  max: [b.max[0] + by, b.max[1] + by, b.max[2]],
});

/** The rooms among some sets: from their floors to their ceilings. */
function roomsOf(
  doc: SceneDoc,
  sets: readonly string[],
  targets: readonly RaycastTarget[],
  parts: ReadonlyMap<string, Part>,
): SetPiece[] {
  return sets.flatMap((set) => {
    if (readSet(doc, set)?.info.kind !== 'INTERIOR') return [];
    const mine = new Set(collectionMembers(doc, set).map((o) => o.id));
    const shell = targets.filter((t) => mine.has(t.id) && SHELL.test(parts.get(t.id)!.label));
    if (!shell.length) return [];
    const all = shell.map(boxOf);
    // walls are thick and have ledges outside: the room is as broad and deep as its floor between them
    const floors = shell.filter((t) => /floor$/i.test(parts.get(t.id)!.label)).map(boxOf);
    const over = (pick: 'min' | 'max', of: (...v: number[]) => number, walls: number): Vec3 =>
      [0, 1, 2].map((i) =>
        i < 2 && floors.length
          ? of(...floors.map((b) => b[pick][i])) + walls
          : of(...all.map((b) => b[pick][i])),
      ) as Vec3;
    const [min, max] = [
      over('min', Math.min, FLOOR_UNDER_WALLS_M),
      over('max', Math.max, -FLOOR_UNDER_WALLS_M),
    ];
    const halls = targets.filter((t) => mine.has(t.id) && HALLWAY.test(parts.get(t.id)!.label)).map(boxOf);
    return [
      { owner: set, label: 'Room', min, max },
      ...halls.map((b) => ({ owner: set, label: 'Hallway', ...reaching(b, HALL_REACH_M) })),
    ];
  });
}

function kindOf(o: ObjectData): PartKind {
  const key = o.custom_props[SET_PROPS_KEYS.key];
  // single things of a set stand on its ground; the surfaces made for it are named for what they are
  if (typeof key === 'string' && o.custom_props[SET_PROPS_KEYS.placed] !== undefined) return 'SOLID';
  const name = `${typeof key === 'string' ? key.replace(/_/g, ' ') : ''} ${o.name}`;
  if (WATER.test(name)) return 'WATER';
  return GROUND.test(name) ? 'GROUND' : 'SOLID';
}

function facesOf(doc: SceneDoc, o: ObjectData): Uint8Array {
  return Uint8Array.from(o.material_slots ?? [], (id) => {
    const m = id ? doc.getMaterial(id) : null;
    if (!m) return 0;
    if (m.transmission > 0.5 || (m.blend_method !== 'OPAQUE' && m.alpha < 0.5)) return 1;
    return m.use_backface_culling ? 2 : 0;
  });
}

function heightOf(mesh: MeshData): number {
  let [lo, hi] = [Infinity, -Infinity];
  for (let k = 2; k < mesh.positions.length; k += 3) {
    lo = Math.min(lo, mesh.positions[k]);
    hi = Math.max(hi, mesh.positions[k]);
  }
  return hi > lo ? hi - lo : 0;
}
