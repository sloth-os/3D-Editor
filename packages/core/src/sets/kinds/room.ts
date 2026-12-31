import type { Vec2, Vec3 } from '../../math/types';
import { addBox, clampNum, smoothstep } from '../../generate/builder';
import { Shape, addBevelBox, addPanel } from '../shape';
import { buildProp, fitProp } from '../props';
import type { SetToken } from '../palette';
import { cameraRotation, footprint, type Planner } from '../planner';
import { rectsMeet, type Rect } from '../site';
import type { SetLayer, SetPiece, SetSurface } from '../types';

/*
 * A room: its shell (walls with openings, floor, ceiling) and the list of what stands in it. Every wall
 * is seen from inside only, so that a camera may stand behind it, and still keeps the sun out. Places
 * are given for a room whose sun comes in from the right; `mirror` −1 turns the whole room round.
 */

export type WallId = 'back' | 'sun' | 'shade' | 'front';
export const WALL_LOOKS = ['PLAIN', 'WAINSCOT', 'WALLPAPER', 'BRICK', 'PLANKS'] as const;
export type WallLook = (typeof WALL_LOOKS)[number];
export const FLOOR_LOOKS = ['BOARDS', 'TILES', 'FLAGSTONES'] as const;
export type FloorLook = (typeof FLOOR_LOOKS)[number];

/** An opening of a wall: along the wall, and its lower and upper edge there. */
interface Hole {
  u0: number;
  u1: number;
  lo: (u: number) => number;
  hi: (u: number) => number;
  round: boolean;
}

interface Wall {
  id: WallId;
  mid: Vec2;
  yaw: number;
  half: number;
  holes: Hole[];
  /** Height of its upper edge along it. */
  top: (u: number) => number;
}

interface Taken extends Rect {
  key: string;
  z0: number;
  z1: number;
}

/** A thing that was given a place. */
export interface Placed {
  key: string;
  piece: SetPiece;
  x: number;
  y: number;
  yaw: number;
  /** Its half size and height. */
  half: Vec2;
  height: number;
}

export interface PlaceOptions {
  z?: number;
  label?: string;
  layer?: SetLayer;
  tokens?: Record<string, string>;
  /** Things it may touch (a chair and its table). */
  with?: readonly string[];
  /** Does not take room (a rug). */
  flat?: boolean;
  scale?: number;
  tilt?: readonly [number, number];
  /** Where there is no room, it may stand up to this far away (m). */
  near?: number;
  /** May reach into the wall (the sill of a window). */
  sill?: boolean;
}

const SLOTS: readonly SetToken[] = [
  'wall',
  'wall_b',
  'trim',
  'ceiling',
  'floor',
  'floor_b',
  'timber',
  'tile',
  'brick',
  'mortar',
  'stone',
  'plank',
];
const slot = (t: SetToken): number => SLOTS.indexOf(t);

/** How far window frames lie behind the face of a wall (m). */
const REVEAL = 0.24;

/** The hallway behind a door: half as wide, where it begins behind the face of the wall, how deep and high (m). */
const HALL = { half: 1.1, from: 0.1, deep: 1.7, high: 2.35 } as const;

export class Room {
  readonly walls: Record<WallId, Wall>;
  readonly taken: Taken[] = [];

  constructor(
    readonly pl: Planner,
    /** Half width, half depth and height (m). */
    readonly w: number,
    readonly d: number,
    readonly h: number,
    readonly mirror: 1 | -1,
    /** Height of the knee walls of a room under a gable roof; null: a flat ceiling. */
    readonly knee: number | null = null,
  ) {
    const gable = (u: number) => (knee === null ? h : knee + (h - knee) * (1 - Math.min(1, Math.abs(u) / w)));
    const side = () => knee ?? h;
    const m = mirror;
    this.walls = {
      back: { id: 'back', mid: [0, d], yaw: 0, half: w, holes: [], top: gable },
      front: { id: 'front', mid: [0, -d], yaw: Math.PI, half: w, holes: [], top: gable },
      sun: { id: 'sun', mid: [m * w, 0], yaw: (-m * Math.PI) / 2, half: d, holes: [], top: side },
      shade: { id: 'shade', mid: [-m * w, 0], yaw: (m * Math.PI) / 2, half: d, holes: [], top: side },
    };
  }

  /** Where a place along a wall (x on the back and front walls, y on the sides) lies on its own axis. */
  private along(id: WallId, pos: number): number {
    if (id === 'back') return pos * this.mirror;
    if (id === 'front') return -pos * this.mirror;
    return (id === 'sun') === this.mirror > 0 ? -pos : pos;
  }

  /** The turn of something with its back to a wall, for a room that is not mirrored. */
  yawAt(id: WallId): number {
    return { back: 0, front: Math.PI, sun: -Math.PI / 2, shade: Math.PI / 2 }[id];
  }

  /** The place `out` metres before a wall, for a room that is not mirrored. */
  spotAt(id: WallId, pos: number, out: number): Vec2 {
    if (id === 'back') return [pos, this.d - out];
    if (id === 'front') return [pos, -this.d + out];
    return id === 'sun' ? [this.w - out, pos] : [-this.w + out, pos];
  }

  length(id: WallId): number {
    return this.walls[id].half * 2;
  }

  // ------------------------------------------------------------ what stands in it

  private blocked(r: Taken, except: readonly string[] = []): boolean {
    return this.taken.some(
      (t) => !except.includes(t.key) && t.z0 < r.z1 - 0.004 && r.z0 < t.z1 - 0.004 && rectsMeet(t, r),
    );
  }

  /** Keeps a part of the floor free up to a height; false when something stands there. */
  keep(key: string, x: number, y: number, half: Vec2, yaw = 0, z1 = 2, z0 = 0.03): boolean {
    const r: Taken = { key, at: [x * this.mirror, y], half, yaw: yaw * this.mirror, z0, z1 };
    if (this.blocked(r)) return false;
    this.taken.push(r);
    return true;
  }

  /** Whether a place is free. */
  isFree(x: number, y: number, half: Vec2, yaw = 0, z1 = 2, z0 = 0.03): boolean {
    return !this.blocked({ key: '', at: [x * this.mirror, y], half, yaw: yaw * this.mirror, z0, z1 });
  }

  /** Puts a thing at x, y, or as near to it as `near` allows, when there is room for it; null when there is not. */
  place(
    key: string,
    model: string,
    params: Record<string, unknown>,
    x: number,
    y: number,
    yaw: number,
    o: PlaceOptions = {},
  ): Placed | null {
    const first = this.tryAt(key, model, params, x, y, yaw, o);
    if (first || !o.near) return first;
    const rings = Math.ceil(o.near / 0.12);
    for (let r = 1; r <= rings; r++)
      for (let i = 0; i < 6 + r * 2; i++) {
        const a = (Math.PI * 2 * i) / (6 + r * 2);
        const q = (o.near * r) / rings;
        const done = this.tryAt(key, model, params, x + Math.cos(a) * q, y + Math.sin(a) * q, yaw, o);
        if (done) return done;
      }
    return null;
  }

  private tryAt(
    key: string,
    model: string,
    params: Record<string, unknown>,
    x: number,
    y: number,
    yaw: number,
    o: PlaceOptions = {},
  ): Placed | null {
    const f = footprint(model, params);
    const k = o.scale ?? 1;
    const half: Vec2 = [f.half[0] * k, f.half[1] * k];
    const turn = yaw * this.mirror;
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const at: Vec2 = [x * this.mirror, y];
    const mid: Vec2 = [at[0] + (c * f.mid[0] - s * f.mid[1]) * k, at[1] + (s * f.mid[0] + c * f.mid[1]) * k];
    const z = o.z ?? 0;
    const min = buildProp(model, fitProp(model, params)).min[2] * k;
    const r: Taken = {
      key,
      at: mid,
      half: [Math.max(0.01, half[0] - 0.012), Math.max(0.01, half[1] - 0.012)],
      yaw: turn,
      z0: z + min + 0.01,
      z1: z + f.height * k,
    };
    if (!o.flat) {
      // inside the walls, and clear of everything else
      const ex = Math.abs(c) * r.half[0] + Math.abs(s) * r.half[1];
      const ey = Math.abs(s) * r.half[0] + Math.abs(c) * r.half[1];
      if (!o.sill && (Math.abs(mid[0]) + ex > this.w + 0.02 || Math.abs(mid[1]) + ey > this.d + 0.02))
        return null;
      if (r.z1 > this.ceilingAt(Math.abs(mid[0]) + ex) + 0.02) return null;
      if (this.blocked(r, o.with)) return null;
    }
    const piece = this.pl.put(key, model, params, at[0], at[1], {
      layer: o.layer ?? 'dressing',
      label: o.label,
      yaw: turn,
      z,
      tokens: o.tokens,
      scale: k,
      tilt: o.tilt,
    });
    r.key = piece.key;
    if (!o.flat) this.taken.push(r);
    return { key: piece.key, piece, x, y, yaw, half, height: f.height * k };
  }

  /** Free height over a place `x` metres from the middle. */
  ceilingAt(x: number): number {
    return this.knee === null ? this.h : this.knee + (this.h - this.knee) * (1 - clampNum(x / this.w, 0, 1));
  }

  /**
   * Puts a thing with its back to a wall, as near to `pos` along it as there is room; `slide` metres to
   * either side at most.
   */
  against(
    id: WallId,
    pos: number,
    key: string,
    model: string,
    params: Record<string, unknown>,
    o: PlaceOptions & { gap?: number; slide?: number; turn?: number } = {},
  ): Placed | null {
    const f = footprint(model, params);
    const k = o.scale ?? 1;
    const back = (f.mid[1] + f.half[1]) * k;
    const reach = this.length(id) / 2 - f.half[0] * k - 0.02;
    const slide = o.slide ?? 0.8;
    let out = back + (o.gap ?? 0.035);
    // under a slope: as far out as its height asks
    if (this.knee !== null && (id === 'sun' || id === 'shade')) {
      const top = (o.z ?? 0) + f.height * k + 0.04;
      out = Math.max(out, back + (this.w * (top - this.knee)) / (this.h - this.knee));
    }
    for (let i = 0; i <= Math.ceil(slide / 0.08) * 2; i++) {
      const p = pos + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.08;
      if (Math.abs(p) > reach) continue;
      const [x, y] = this.spotAt(id, p, out);
      const done = this.place(key, model, params, x, y, this.yawAt(id) + (o.turn ?? 0), o);
      if (done) return done;
    }
    return null;
  }

  private beams = false;

  /** Where a lamp near a place hangs from: the middle of the nearest beam, or the ceiling. */
  hook(x: number, y: number): Vec3 {
    if (!this.beams) return [x, y, this.h];
    if (Math.abs(y - 0.1 * this.d) < 0.1) return [x, y, this.h - 0.33];
    const n = this.joists;
    const i = clampNum(Math.floor(((x + this.w) / (2 * this.w)) * n), 0, n - 1);
    return [-this.w + (2 * this.w * (i + 0.5)) / n, y, this.h - 0.16];
  }

  /** How many beams carry the ceiling. */
  private get joists(): number {
    return Math.max(2, Math.round((2 * this.w) / 0.95));
  }

  /** Hangs a thing on a wall: its back lies on it. */
  hang(
    id: WallId,
    pos: number,
    z: number,
    key: string,
    model: string,
    params: Record<string, unknown>,
    o: PlaceOptions & { slide?: number } = {},
  ): Placed | null {
    return this.against(id, pos, key, model, params, { gap: 0.004, slide: 0, ...o, z });
  }

  /** Stands a small thing on top of another at `x`, `y` of its own axes. */
  on(
    under: Placed | null,
    x: number,
    y: number,
    z: number,
    key: string,
    model: string,
    params: Record<string, unknown>,
    yaw = 0,
    o: PlaceOptions = {},
  ): Placed | null {
    if (!under) return null;
    const [c, s] = [Math.cos(under.yaw), Math.sin(under.yaw)];
    return this.place(key, model, params, under.x + c * x - s * y, under.y + s * x + c * y, under.yaw + yaw, {
      z,
      ...o,
      with: [under.key, ...(o.with ?? [])],
    });
  }

  /** Whether nothing stands in the way between two points of the room (not mirrored). */
  sees(a: Readonly<Vec3>, b: Readonly<Vec3>, except: readonly string[] = []): boolean {
    const n = 24;
    for (let i = 0; i <= n * 0.9; i++) {
      const t = i / n;
      const z = a[2] + (b[2] - a[2]) * t;
      const p: Taken = {
        key: '',
        at: [(a[0] + (b[0] - a[0]) * t) * this.mirror, a[1] + (b[1] - a[1]) * t],
        half: [0.13, 0.13],
        yaw: 0,
        z0: z - 0.13,
        z1: z + 0.13,
      };
      if (
        this.taken.some(
          (q) =>
            !q.key.startsWith('keep:') &&
            !except.includes(q.key) &&
            q.z0 < p.z1 &&
            p.z0 < q.z1 &&
            rectsMeet(q, p),
        )
      )
        return false;
    }
    return true;
  }

  /** Walls with a window light that throws shadows. */
  private readonly lit = new Set<WallId>();

  // ------------------------------------------------------------ openings

  /** A window: the hole, its frame, room in front of it, and the light that falls in. */
  window(
    id: WallId,
    pos: number,
    o: {
      width: number;
      height: number;
      sill: number;
      panes?: Vec2;
      round?: boolean;
      curtains: 'NONE' | 'OPEN' | 'HALF';
      light: { energy: number; color: string } | null;
      seed: number;
    },
  ): void {
    const wall = this.walls[id];
    const u = this.along(id, pos);
    const r = o.width / 2;
    const H = o.round ? o.width : o.height;
    const cz = o.sill + r;
    wall.holes.push(
      o.round
        ? {
            u0: u - r,
            u1: u + r,
            lo: (v) => cz - Math.sqrt(Math.max(0, r * r - (v - u) ** 2)),
            hi: (v) => cz + Math.sqrt(Math.max(0, r * r - (v - u) ** 2)),
            round: true,
          }
        : { u0: u - r, u1: u + r, lo: () => o.sill, hi: () => o.sill + H, round: false },
    );
    const [x, y] = this.spotAt(id, pos, 0);
    const yaw = this.yawAt(id) * this.mirror;
    const params = {
      width: o.width,
      height: H,
      panes: o.panes ?? [Math.max(2, Math.round(o.width / 0.32) & ~1), Math.max(2, Math.round(H / 0.42))],
      curtains: o.round ? 'NONE' : o.curtains,
      round: o.round ?? false,
      seed: o.seed,
    };
    const piece = this.pl.put('window', 'room_window', params, x * this.mirror, y, {
      layer: 'structures',
      yaw,
      z: o.sill,
    });
    const hung = o.curtains !== 'NONE' && !o.round;
    const zone = (from: number, to: number, z0: number, z1: number): void => {
      const [kx, ky] = this.spotAt(id, pos + (from + to) / 2, 0.065);
      this.taken.push({
        key: piece.key,
        at: [kx * this.mirror, ky],
        half: [(to - from) / 2, 0.065],
        yaw,
        z0,
        z1,
      });
    };
    zone(-r - 0.12, r + 0.12, o.sill - 0.07, o.sill + H + (hung ? 0.24 : 0.09));
    // the curtains hang lower than the sill
    if (hung)
      for (const s of [-1, 1])
        zone(
          Math.min(s * r * 0.5, s * (r + 0.33)),
          Math.max(s * r * 0.5, s * (r + 0.33)),
          o.sill - 0.37,
          o.sill + H + 0.24,
        );
    if (o.light) {
      const [lx, ly] = this.spotAt(id, pos, 0.12);
      const [tx, ty] = this.spotAt(id, pos, 2.6);
      const from: Vec3 = [lx * this.mirror, ly, o.sill + H * 0.55];
      this.pl.lamp({
        key: 'window_light',
        label: 'Window Light',
        type: 'AREA',
        at: from,
        rotation: cameraRotation(from, [tx * this.mirror, ty, o.sill + H * 0.55 - 1]),
        energy: o.light.energy * o.width * H,
        color: o.light.color,
        size: Math.min(o.width, H) * 0.9,
        // one window of a wall throws the soft shadows of all: each such light costs time in every frame
        ...(this.lit.has(id) ? { shadow: false } : {}),
      });
      this.lit.add(id);
    }
  }

  /** A door: the hole, the leaf, and room to open it. */
  door(id: WallId, pos: number, o: { width: number; height: number; style: 'PANEL' | 'PLANK' }): void {
    const u = this.along(id, pos);
    this.walls[id].holes.push({
      u0: u - o.width / 2,
      u1: u + o.width / 2,
      lo: () => 0,
      hi: () => o.height,
      round: false,
    });
    const yaw = this.yawAt(id) * this.mirror;
    const [x, y] = this.spotAt(id, pos, 0);
    if (id !== 'front') {
      const at: Vec2 = [x * this.mirror, y];
      const put = (key: string, label: string, model: string, params: object, by: Vec2): void => {
        const [px, py] = [
          at[0] + by[0] * Math.cos(yaw) - by[1] * Math.sin(yaw),
          at[1] + by[0] * Math.sin(yaw) + by[1] * Math.cos(yaw),
        ];
        const all = { width: o.width, height: o.height, style: o.style, ...params };
        this.pl.put(key, model, all, px, py, { label, layer: 'structures', yaw, z: 0 });
      };
      put('door_frame', 'Door Frame', 'room_door', { leaf: false }, [0, 0]);
      // a hair of air to its frame, else it would scrape
      put('door', 'Door', 'room_door_leaf', { width: o.width - 0.01 }, [-o.width / 2 + 0.005, 0.03]);
      this.hallway(id, u);
    } else this.frontDoor = { u, width: o.width, height: o.height, style: o.style };
    const [kx, ky] = this.spotAt(id, pos, 0.5);
    this.taken.push({
      key: 'keep:door',
      at: [kx * this.mirror, ky],
      half: [o.width / 2 + 0.1, 0.5],
      yaw,
      z0: 0.03,
      z1: o.height + 0.1,
    });
  }

  /** What lies behind a door: some steps of a hallway, to come from and to go to. */
  private hallway(id: WallId, u: number): void {
    const b = new Shape();
    const [x0, x1, y0, y1, h] = [u - HALL.half, u + HALL.half, HALL.from, HALL.from + HALL.deep, HALL.high];
    const side = (points: Vec3[], token: SetToken, shade: number): void => {
      b.tint(shade);
      const start = b.vertexCount;
      for (const p of points) b.vert(p);
      b.face(
        points.map((_p, i) => start + i),
        slot(token),
        false,
      );
    };
    side([[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]], 'floor', 0.8); // prettier-ignore
    side([[x0, y1, 0], [x1, y1, 0], [x1, y1, h], [x0, y1, h]], 'wall', 0.8); // prettier-ignore
    side([[x0, y0, 0], [x0, y1, 0], [x0, y1, h], [x0, y0, h]], 'wall', 0.72); // prettier-ignore
    side([[x1, y1, 0], [x1, y0, 0], [x1, y0, h], [x1, y1, h]], 'wall', 0.72); // prettier-ignore
    side([[x0, y1, h], [x1, y1, h], [x1, y0, h], [x0, y0, h]], 'ceiling', 0.7); // prettier-ignore
    b.place(0, [this.walls[id].mid[0], this.walls[id].mid[1], 0], this.walls[id].yaw);
    this.add(b, SLOTS, { key: 'hallway', label: 'Hallway' });
  }

  private frontDoor: { u: number; width: number; height: number; style: 'PANEL' | 'PLANK' } | null = null;

  // ------------------------------------------------------------ the shell

  /** Adds walls, floor and ceiling to the plan. */
  shell(o: {
    walls: WallLook;
    floor: FloorLook;
    ceiling: 'FLAT' | 'BEAMS' | 'NONE';
    front: boolean;
    /** Height of the panels of a wainscot. */
    dado: number;
    /** Tiles on the back wall: from, to along it, from, to in height. */
    tiles?: readonly [number, number, number, number];
    /** What hangs on the front wall: model, parameters, place along it (x), height. */
    hangings?: readonly { model: string; params: Record<string, unknown>; pos: number; z: number }[];
    age: number;
  }): void {
    this.floor(o.floor, o.age);
    for (const id of ['back', 'sun', 'shade'] as const) {
      const b = new Shape();
      this.wall(b, this.walls[id], o, id === 'back' ? o.tiles : undefined);
      this.add(b, SLOTS, {
        key: `wall_${id}`,
        label: `${{ back: 'Back', sun: 'Window', shade: 'Inner' }[id]} Wall`,
      });
    }
    if (o.front) {
      const b = new Shape();
      const wall = this.walls.front;
      const slots: string[] = [...SLOTS];
      this.wall(b, wall, o);
      const merge = (model: string, params: Record<string, unknown>, u: number, z: number): void => {
        const made = buildProp(model, fitProp(model, params));
        const start = b.vertexCount;
        const p = made.mesh.positions;
        const c = made.mesh.colors!;
        for (let i = 0; i < p.length / 3; i++) {
          b.tint(c[i * 4], c[i * 4 + 1], c[i * 4 + 2]);
          b.vert([p[i * 3] + u, p[i * 3 + 1], p[i * 3 + 2] + z]);
        }
        const map = made.slots.map((t) => {
          const k = slots.indexOf(t);
          return k >= 0 ? k : slots.push(t) - 1;
        });
        made.mesh.faces.forEach((f, i) =>
          b.face(
            f.map((v) => v + start),
            map[made.mesh.faceMaterials[i]],
            false,
          ),
        );
        b.place(start, [wall.mid[0], wall.mid[1], 0], wall.yaw);
      };
      if (this.frontDoor)
        merge(
          'room_door',
          { width: this.frontDoor.width, height: this.frontDoor.height, style: this.frontDoor.style },
          this.frontDoor.u,
          0,
        );
      for (const g of o.hangings ?? []) merge(g.model, g.params, this.along('front', g.pos), g.z);
      // nothing of it may be seen from outside: only what faces into the room stays
      this.add(b, slots, { key: 'wall_front', label: 'Front Wall', keep: (n) => n[1] > 0.8 });
    }
    this.beams = o.ceiling === 'BEAMS' && this.knee === null;
    if (o.ceiling !== 'NONE') this.ceiling(o.ceiling === 'BEAMS', o.age);
  }

  private add(
    b: Shape,
    slots: readonly string[],
    o: { key: string; label: string; layer?: SetLayer; keep?: (n: Vec3) => boolean; two_sided?: boolean },
  ): void {
    const faces: number[][] = [];
    const mats: number[] = [];
    b.faces.forEach((f, i) => {
      if (o.keep) {
        const n: Vec3 = [0, 0, 0];
        for (let k = 0; k < f.length; k++) {
          const p = b.position(f[k]);
          const q = b.position(f[(k + 1) % f.length]);
          n[0] += (p[1] - q[1]) * (p[2] + q[2]);
          n[1] += (p[2] - q[2]) * (p[0] + q[0]);
          n[2] += (p[0] - q[0]) * (p[1] + q[1]);
        }
        const l = Math.hypot(...n) || 1;
        if (!o.keep([n[0] / l, n[1] / l, n[2] / l])) return;
      }
      faces.push([...f]);
      mats.push(b.faceMats[i]);
    });
    // slots and points that are used
    const used = [...new Set(mats)].sort((x, y) => x - y);
    const index = new Map<number, number>();
    const positions: number[] = [];
    const shades: number[] = [];
    for (const f of faces)
      for (let k = 0; k < f.length; k++) {
        let v = index.get(f[k]);
        if (v === undefined) {
          v = positions.length / 3;
          index.set(f[k], v);
          positions.push(...b.position(f[k]).map((q) => Math.round(q * 1e5) / 1e5));
          for (let c = 0; c < 3; c++) shades.push(clampNum(b.shades[f[k] * 4 + c], 0, 1));
        }
        f[k] = v;
      }
    const s: SetSurface = {
      key: this.pl.key(o.key),
      label: o.label,
      layer: o.layer ?? 'structures',
      positions,
      faces,
      face_slots: mats.map((m) => used.indexOf(m)),
      slots: used.map((m) => slots[m]),
      shades,
      smooth: false,
      one_sided: !o.two_sided,
    };
    this.pl.surfaces.push(s);
  }

  /** One wall in its own axes (x along it, y = 0 its face, the room at −y), then turned into its place. */
  private wall(
    b: Shape,
    wall: Wall,
    o: { walls: WallLook; dado: number; age: number; ceiling: string },
    tiles?: readonly [number, number, number, number],
  ): void {
    const start = b.vertexCount;
    const rng = this.pl.rng(0x776c + wall.id.length * 17 + wall.id.charCodeAt(0));
    const L = wall.half;
    const holes = wall.holes;
    const dado = o.walls === 'WAINSCOT' ? o.dado : 0;
    const look = o.walls;
    // columns: at the openings, and at the stripes, boards or every half metre
    const cuts = new Set<number>([-L, L, 0]);
    for (const q of holes) {
      cuts.add(q.u0).add(q.u1);
      if (q.round)
        for (let i = 1; i < 14; i++)
          cuts.add((q.u0 + q.u1) / 2 - ((q.u1 - q.u0) / 2) * Math.cos((Math.PI * i) / 14));
    }
    const gaps = new Set<number>();
    if (look === 'WALLPAPER') for (let u = -L + 0.09; u < L; u += 0.09) cuts.add(u);
    else if (look === 'PLANKS') {
      let u = -L;
      while (u < L - 0.1) {
        u += rng.range(0.13, 0.2);
        if (u > L - 0.05) break;
        cuts.add(u).add(u + 0.009);
        gaps.add(u);
      }
    } else for (let u = -L + 0.45; u < L - 0.2; u += 0.45) cuts.add(u);
    const us = [...cuts].sort((x, y) => x - y).filter((u, i, a) => i === 0 || u - a[i - 1] > 1e-6);
    const peak = Math.max(wall.top(-L), wall.top(0), wall.top(L));
    const zs = new Set<number>([0, peak]);
    for (const q of holes) if (!q.round) zs.add(q.lo(q.u0)).add(q.hi(q.u0));
    for (let z = 0.4; z < peak - 0.15; z += 0.4) zs.add(z);
    const levels = [...zs].sort((x, y) => x - y).filter((z, i, a) => i === 0 || z - a[i - 1] > 1e-6);
    // the light that gathers in a room: darker in the corners, under the ceiling and over the floor
    const corner = (u: number, z: number): number => {
      const e = Math.min(L - Math.abs(u), 1.2);
      const t = Math.max(0, wall.top(u) - z);
      return (
        (0.74 + 0.26 * smoothstep(0, 1.1, e)) *
        (0.78 + 0.22 * smoothstep(0, 0.9, t)) *
        (0.84 + 0.16 * smoothstep(0, 0.7, z)) *
        (1 - 0.06 * o.age * (1 - smoothstep(0, 1.3, z)))
      );
    };
    const quad = (p: Vec2[], y: number, mat: number, shade: number): void => {
      const pts = p.filter(
        (q, i) => Math.hypot(q[0] - p[(i + 1) % p.length][0], q[1] - p[(i + 1) % p.length][1]) > 1e-6,
      );
      if (pts.length < 3) return;
      b.face(
        pts.map(([u, z]) => {
          b.tint(corner(u, z) * shade);
          return b.vert([u, y, z]);
        }),
        mat,
        false,
      );
    };
    const main = look === 'BRICK' ? slot('mortar') : look === 'PLANKS' ? slot('plank') : slot('wall');
    for (let i = 0; i + 1 < us.length; i++) {
      const [a, c] = [us[i], us[i + 1]];
      const m = (a + c) / 2;
      const hs = holes.filter((q) => m > q.u0 && m < q.u1).sort((x, y) => x.lo(m) - y.lo(m));
      const shade = gaps.has(a)
        ? 0.4
        : look === 'PLANKS'
          ? rng.range(0.8, 1)
          : look === 'WALLPAPER' && Math.floor((m + L) / 0.09) % 2
            ? 0.9
            : 1;
      // free stretches of the column between its openings
      let lo = (_: number): number => 0;
      for (let k = 0; k <= hs.length; k++) {
        const hi = k < hs.length ? hs[k].lo : wall.top;
        for (let j = 0; j + 1 < levels.length; j++) {
          const [z0, z1] = [levels[j], levels[j + 1]];
          const f = (u: number, z: number): number => clampNum(z, lo(u), Math.max(lo(u), hi(u)));
          quad(
            [
              [a, f(a, z0)],
              [c, f(c, z0)],
              [c, f(c, z1)],
              [a, f(a, z1)],
            ],
            0,
            main,
            shade,
          );
        }
        if (k < hs.length) lo = hs[k].hi;
      }
    }
    const cover = (u0: number, u1: number, z0: number, z1: number): boolean =>
      holes.some(
        (q) => q.u0 < u1 && q.u1 > u0 && q.lo((q.u0 + q.u1) / 2) < z1 && q.hi((q.u0 + q.u1) / 2) > z0,
      );
    if (look === 'BRICK') {
      const row = 0.086;
      for (let r = 0; r * row < peak; r++) {
        const z0 = r * row + 0.005;
        const z1 = (r + 1) * row - 0.005;
        for (let u = -L - (r % 2 ? 0.13 : 0); u < L; u += 0.26) {
          const u0 = Math.max(-L, u + 0.005);
          const u1 = Math.min(L, u + 0.255);
          if (u1 - u0 < 0.02) continue;
          const t = Math.min(wall.top(u0), wall.top(u1));
          if (z0 > t) continue;
          // cut at the openings
          let parts: [number, number][] = [[u0, u1]];
          for (const q of holes) {
            if (
              q.round
                ? Math.hypot(
                    (q.u0 + q.u1) / 2 - (u0 + u1) / 2,
                    q.lo((q.u0 + q.u1) / 2) + (q.u1 - q.u0) / 2 - z0,
                  ) >
                  (q.u1 - q.u0) / 2 + 0.1
                : q.lo(q.u0) >= z1 || q.hi(q.u0) <= z0
            )
              continue;
            parts = parts.flatMap(([x, y]): [number, number][] =>
              y <= q.u0 || x >= q.u1
                ? [[x, y]]
                : (
                    [
                      [x, Math.min(y, q.u0)],
                      [Math.max(x, q.u1), y],
                    ] as [number, number][]
                  ).filter(([g, e]) => e - g > 0.01),
            );
          }
          const sh = rng.range(0.7, 1);
          for (const [x, y] of parts)
            quad(
              [
                [x, z0],
                [y, z0],
                [y, Math.min(z1, t)],
                [x, Math.min(z1, t)],
              ],
              -0.006,
              slot('brick'),
              sh,
            );
        }
      }
    }
    if (tiles) {
      const [t0, t1, z0, z1] = tiles;
      const e = 0.12;
      const n = Math.round((t1 - t0) / e);
      const rows = Math.round((z1 - z0) / e);
      for (let r = 0; r < rows; r++)
        for (let i = 0; i < n; i++) {
          const u = t0 + i * e;
          const z = z0 + r * e;
          if (cover(u, u + e, z, z + e)) continue;
          quad(
            [
              [u, z],
              [u + e, z],
              [u + e, z + e],
              [u, z + e],
            ],
            -0.004,
            slot('mortar'),
            0.72,
          );
          quad(
            [
              [u + 0.003, z + 0.003],
              [u + e - 0.003, z + 0.003],
              [u + e - 0.003, z + e - 0.003],
              [u + 0.003, z + e - 0.003],
            ],
            -0.009,
            slot((r + i) % 7 === 3 && r % 2 ? 'wall_b' : 'tile'),
            rng.range(0.93, 1),
          );
        }
    }
    // the reveals of the openings
    for (const q of holes) {
      const deep = q.lo((q.u0 + q.u1) / 2) < 0.01 ? 0.1 : REVEAL;
      const line: Vec2[] = [];
      if (q.round)
        for (let i = 0; i < 28; i++)
          line.push([
            (q.u0 + q.u1) / 2 + (Math.cos((Math.PI * i) / 14) * (q.u1 - q.u0)) / 2,
            q.lo((q.u0 + q.u1) / 2) + ((q.u1 - q.u0) / 2) * (1 + Math.sin((Math.PI * i) / 14)),
          ]);
      else line.push([q.u0, q.lo(q.u0)], [q.u1, q.lo(q.u0)], [q.u1, q.hi(q.u0)], [q.u0, q.hi(q.u0)]);
      for (let i = 0; i < line.length; i++) {
        const [p, r] = [line[i], line[(i + 1) % line.length]];
        b.tint(0.92);
        const v = [b.vert([p[0], 0, p[1]]), b.vert([r[0], 0, r[1]])];
        b.tint(0.8);
        b.face(
          [v[1], v[0], b.vert([p[0], deep, p[1]]), b.vert([r[0], deep, r[1]])],
          look === 'PLANKS' ? slot('plank') : slot('wall'),
          false,
        );
      }
    }
    /** Stretches of the wall between openings that reach below `z`. */
    const free = (z: number, margin: number): [number, number][] => {
      let parts: [number, number][] = [[-L, L]];
      for (const q of holes)
        if (q.lo((q.u0 + q.u1) / 2) < z)
          parts = parts.flatMap(([x, y]): [number, number][] =>
            y <= q.u0 - margin || x >= q.u1 + margin
              ? [[x, y]]
              : (
                  [
                    [x, q.u0 - margin],
                    [q.u1 + margin, y],
                  ] as [number, number][]
                ).filter(([g, e]) => e - g > 0.04),
          );
      return parts;
    };
    if (dado > 0) {
      for (const [x0, x1] of free(dado, 0.088)) {
        const n = Math.max(1, Math.round((x1 - x0) / 0.62));
        const flat = b.vertexCount;
        b.tint(0.86);
        addBox(b, [x0, -0.012, 0], [x1, 0, dado], { mat: slot('wall_b') });
        for (let i = 0; i < n; i++) {
          const a = x0 + ((x1 - x0) * i) / n;
          const c = x0 + ((x1 - x0) * (i + 1)) / n;
          if (c - a < 0.22) continue;
          b.tint(1);
          addBevelBox(b, [a + 0.07, -0.024, 0.2], [c - 0.07, -0.01, dado - 0.09], 0.011, {
            mat: slot('wall_b'),
          });
        }
        b.tint(1);
        addBevelBox(b, [x0, -0.042, dado - 0.02], [x1, 0, dado + 0.022], 0.009, { mat: slot('wall_b') });
        b.paint(flat, (p) => corner(p[0], p[2]) * 0.2 + 0.8);
      }
    }
    if (look !== 'BRICK') {
      const h = 0.11;
      for (const [x0, x1] of free(h, 0.088)) {
        b.tint(0.92);
        addBevelBox(b, [x0, dado > 0 ? -0.03 : -0.02, 0], [x1, 0, h], 0.006, {
          mat: slot(look === 'PLANKS' ? 'timber' : dado > 0 ? 'wall_b' : 'trim'),
        });
      }
      if (this.knee === null && look !== 'PLANKS' && o.ceiling !== 'BEAMS') {
        // a moulding under the ceiling
        b.tint(0.95);
        const s = b.vertexCount;
        addPanel(
          b,
          [
            [0, 0],
            [0, -0.1],
            [0.018, -0.1],
            [0.03, -0.055],
            [0.075, -0.018],
            [0.075, 0],
          ],
          -L,
          L,
          { mat: slot('trim') },
        );
        // drawn along Y: turned to run along the wall, from its face into the room
        for (let i = s; i < b.vertexCount; i++) {
          const p = b.position(i);
          b.positions[i * 3] = p[1];
          b.positions[i * 3 + 1] = -p[0];
          b.positions[i * 3 + 2] = p[2] + this.h;
        }
      }
    }
    b.place(start, [wall.mid[0], wall.mid[1], 0], wall.yaw);
    b.tint(1);
  }

  private floor(look: FloorLook, age: number): void {
    const b = new Shape();
    const rng = this.pl.rng(0x666c);
    const [w, d] = [this.w + 0.12, this.d + 0.12];
    b.tint(look === 'BOARDS' ? 0.32 : 0.6);
    b.face(
      [b.vert([-w, -d, -0.008]), b.vert([w, -d, -0.008]), b.vert([w, d, -0.008]), b.vert([-w, d, -0.008])],
      slot(look === 'BOARDS' ? 'floor' : 'mortar'),
      false,
    );
    const edge = (x: number, y: number): number =>
      0.7 + 0.3 * smoothstep(0, 0.7, Math.min(this.w - Math.abs(x), this.d - Math.abs(y)));
    const quad = (x0: number, y0: number, x1: number, y1: number, mat: number, shade: number): void => {
      b.face(
        [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ].map(([x, y]) => {
          b.tint(clampNum(edge(x, y) * shade, 0, 1));
          return b.vert([x, y, 0]);
        }),
        mat,
        false,
      );
    };
    if (look === 'BOARDS') {
      const n = Math.round((2 * w) / 0.17);
      const bw = (2 * w) / n;
      for (let i = 0; i < n; i++) {
        let y = -d - rng.range(0, 1.5);
        while (y < d) {
          const l = rng.range(1.5, 2.8);
          const y0 = Math.max(-d, y);
          const y1 = Math.min(d, y + l);
          y += l;
          if (y1 - y0 < 0.02) continue;
          const shade = rng.range(0.76 - 0.12 * age, 1);
          // cut every 0.7 m so that the shade by the walls stays by the walls
          const m = Math.max(1, Math.round((y1 - y0) / 0.7));
          for (let k = 0; k < m; k++)
            quad(
              -w + i * bw + 0.003,
              y0 + ((y1 - y0) * k) / m + (k ? 0 : 0.002),
              -w + (i + 1) * bw - 0.003,
              y0 + ((y1 - y0) * (k + 1)) / m - (k === m - 1 ? 0.002 : 0),
              slot('floor'),
              shade,
            );
        }
      }
    } else if (look === 'TILES') {
      const e = 0.36;
      const nx = Math.ceil(w / e);
      const ny = Math.ceil(d / e);
      for (let j = -ny; j < ny; j++)
        for (let i = -nx; i < nx; i++) {
          const [x0, y0] = [Math.max(-w, i * e + 0.003), Math.max(-d, j * e + 0.003)];
          const [x1, y1] = [Math.min(w, (i + 1) * e - 0.003), Math.min(d, (j + 1) * e - 0.003)];
          if (x1 - x0 < 0.01 || y1 - y0 < 0.01) continue;
          quad(x0, y0, x1, y1, slot((i + j) & 1 ? 'floor_b' : 'floor'), rng.range(0.9, 1));
        }
    } else {
      let y = -d;
      while (y < d) {
        const h = rng.range(0.42, 0.7);
        let x = -w - rng.range(0, 0.4);
        while (x < w) {
          const l = rng.range(0.45, 0.95);
          if (x + l > -w)
            quad(
              Math.max(-w, x + 0.007),
              y + 0.007,
              Math.min(w, x + l - 0.007),
              Math.min(d, y + h - 0.007),
              slot('stone'),
              rng.range(0.7, 0.98),
            );
          x += l;
        }
        y += h;
      }
    }
    this.add(b, SLOTS, { key: 'floor', label: 'Floor', layer: 'ground', two_sided: true });
  }

  private ceiling(beams: boolean, age: number): void {
    const b = new Shape();
    const rng = this.pl.rng(0x6365);
    const [w, d, h] = [this.w, this.d, this.h];
    if (this.knee === null) {
      const nx = Math.max(4, Math.round(w / 0.4));
      const ny = Math.max(4, Math.round(d / 0.4));
      const grid: number[][] = [];
      for (let j = 0; j <= ny; j++) {
        const row: number[] = [];
        for (let i = 0; i <= nx; i++) {
          const [x, y] = [-w + (2 * w * i) / nx, -d + (2 * d * j) / ny];
          b.tint(0.76 + 0.24 * smoothstep(0, 1.1, Math.min(w - Math.abs(x), d - Math.abs(y))));
          row.push(b.vert([x, y, h]));
        }
        grid.push(row);
      }
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++)
          b.face([grid[j][i], grid[j + 1][i], grid[j + 1][i + 1], grid[j][i + 1]], slot('ceiling'), false);
      if (beams) {
        const n = this.joists;
        for (let i = 0; i < n; i++) {
          const x = -w + (2 * w * (i + 0.5)) / n;
          b.tint(rng.range(0.8, 1));
          addBevelBox(b, [x - 0.075, -d, h - 0.16], [x + 0.075, d, h], 0.014, { mat: slot('timber') });
        }
        b.tint(0.9);
        addBevelBox(b, [-w, 0.1 * d - 0.1, h - 0.33], [w, 0.1 * d + 0.1, h - 0.155], 0.016, {
          mat: slot('timber'),
        });
      }
    } else {
      // under the roof: boards from the knee walls to the ridge, with rafters, ties and a window in the slope
      const k = this.knee;
      const run = Math.hypot(w, h - k);
      const sky = this.skylight;
      const rows = Math.round(run / 0.21);
      for (const side of [-1, 1]) {
        const P = (t: number, y: number, off = 0): Vec3 => [
          side * (w * (1 - t) - (off * (h - k)) / run),
          y,
          k + (h - k) * t - (off * w) / run,
        ];
        const face = (t0: number, t1: number, y0: number, y1: number, shade: number, mat: number): void => {
          const v = [P(t0, y0), P(t1, y0), P(t1, y1), P(t0, y1)].map((p) => {
            b.tint(
              shade *
                (0.7 + 0.3 * smoothstep(0, 0.9, d - Math.abs(p[1]))) *
                (0.76 + 0.24 * smoothstep(0, 0.6, h - p[2])),
            );
            return b.vert(p);
          });
          b.face(side > 0 ? v : v.reverse(), mat, false);
        };
        const open = sky && side === this.mirror ? sky : null;
        for (let r = 0; r < rows; r++) {
          const [t0, t1] = [r / rows, (r + 1) / rows];
          const shade = rng.range(0.74 - 0.1 * age, 1);
          const cuts = [-d, ...(open ? [open.y0, open.y1] : []), d];
          for (let q = 0; q + 1 < cuts.length; q++) {
            if (open && q === 1 && t1 > open.t0 + 1e-6 && t0 < open.t1 - 1e-6) continue;
            const m = Math.max(1, Math.round((cuts[q + 1] - cuts[q]) / 0.6));
            for (let i = 0; i < m; i++) {
              const [y0, y1] = [
                cuts[q] + ((cuts[q + 1] - cuts[q]) * i) / m,
                cuts[q] + ((cuts[q + 1] - cuts[q]) * (i + 1)) / m,
              ];
              face(t0, t1 - 0.006 / run, y0, y1, shade, slot('plank'));
              face(t1 - 0.006 / run, t1, y0, y1, 0.35, slot('plank'));
            }
          }
        }
        const n = Math.max(2, Math.round((2 * d) / 1.05));
        for (let i = 0; i <= n; i++) {
          const y = clampNum(-d + (2 * d * i) / n, -d + 0.06, d - 0.06);
          if (open && y > open.y0 - 0.06 && y < open.y1 + 0.06) continue;
          this.beam(b, P(0, y, 0.06), P(1, y, 0.06), 0.1, 0.13, rng.range(0.78, 1));
        }
        if (open) {
          // its frame
          for (const y of [open.y0, open.y1])
            this.beam(b, P(open.t0, y, 0.02), P(open.t1, y, 0.02), 0.07, 0.12, 1, 'trim');
          for (const t of [open.t0, open.t1])
            this.beam(b, P(t, open.y0, 0.02), P(t, open.y1, 0.02), 0.07, 0.12, 1, 'trim');
          this.beam(
            b,
            P((open.t0 + open.t1) / 2, open.y0, 0),
            P((open.t0 + open.t1) / 2, open.y1, 0),
            0.03,
            0.04,
            1,
            'trim',
          );
        }
      }
      this.beam(b, [0, -d, h - 0.1], [0, d, h - 0.1], 0.13, 0.2, 0.9);
      const ties = Math.max(1, Math.round((2 * d) / 2.4));
      const tz = k + (h - k) * 0.66;
      for (let i = 0; i < ties; i++) {
        const y = -d + (2 * d * (i + 0.5)) / ties;
        this.beam(b, [-w * 0.34, y, tz], [w * 0.34, y, tz], 0.12, 0.15, 0.85);
      }
    }
    this.add(b, SLOTS, {
      key: 'ceiling',
      label: this.knee === null ? 'Ceiling' : 'Roof',
      keep: this.knee === null ? (n) => n[2] < 0.35 : undefined,
    });
  }

  private beam(
    b: Shape,
    a: Vec3,
    c: Vec3,
    w: number,
    h: number,
    shade: number,
    mat: SetToken = 'timber',
  ): void {
    b.tint(shade);
    const l = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    const s = b.vertexCount;
    addBevelBox(b, [-w / 2, 0, -h / 2], [w / 2, l, h / 2], 0.012, { mat: slot(mat) });
    const f: Vec3 = [(c[0] - a[0]) / l, (c[1] - a[1]) / l, (c[2] - a[2]) / l];
    const flat = Math.hypot(f[0], f[1]) || 1;
    const x: Vec3 = [f[1] / flat, -f[0] / flat, 0];
    const u: Vec3 = [x[1] * f[2] - x[2] * f[1], x[2] * f[0] - x[0] * f[2], x[0] * f[1] - x[1] * f[0]];
    b.move(s, [x[0], x[1], x[2], 0, f[0], f[1], f[2], 0, u[0], u[1], u[2], 0, a[0], a[1], a[2], 1]);
  }

  /** The window in the slope of a roof: along the ridge, and up the slope (shares). */
  skylight: { y0: number; y1: number; t0: number; t1: number } | null = null;
}
