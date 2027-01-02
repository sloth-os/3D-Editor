import { compose4, eulerFromRotation, multiply4, rotationFromEuler } from '../math/mat4';
import type { Vec2, Vec3 } from '../math/types';
import { rotationBetween } from '../armature/bone-math';
import { hash01, streamKey } from '../instancing/random';
import type { DressLayer, PlanGround } from './extras';
import type { BuildModel } from './own';
import { fitProp } from './props';
import { titleOf } from './planner';
import { PlanTouch, lowest } from './touch';
import type { SetPlan } from './types';

/*
 * What somebody strews by hand: a layer of a set that keeps every copy where the brush put it, with its turn and its
 * size (docs/film-sets.md, "Strewing by hand"). What lies on the set follows the set when that changes.
 */

/** How a thing stands: straight up; with the surface; on its side on the surface. */
export const STREW_STANDS = ['UPRIGHT', 'SURFACE', 'LYING'] as const;
export type StrewStand = (typeof STREW_STANDS)[number];

/** Copies one layer holds at most, and one stroke. */
export const STREW_MOST = 6000;
export const STROKE_MOST = 3000;

/** Numbers a copy is stored in: place (mm), normal (hundredths), turn (degrees), size (%), what and how. */
const NUMBERS = 9;

/** What a copy lies on: nothing of the set, its ground, or one of its things. */
type Rest = 0 | 1 | 2;

export interface StrewnCopy {
  /** In the set's own coordinates (m). */
  at: Vec3;
  normal: Vec3;
  turn_deg: number;
  size: number;
  /** Which of the layer's things. */
  item: number;
  stand: StrewStand;
  rest: Rest;
}

export function packCopies(copies: readonly StrewnCopy[]): number[] {
  const out: number[] = [];
  for (const c of copies) {
    for (const v of c.at) out.push(Math.round(v * 1e3));
    for (const v of c.normal) out.push(Math.round(v * 100));
    out.push(Math.round(c.turn_deg), Math.round(c.size * 100));
    out.push(c.item * 9 + STREW_STANDS.indexOf(c.stand) * 3 + c.rest);
  }
  return out;
}

export function unpackCopies(n: readonly number[]): StrewnCopy[] {
  const out: StrewnCopy[] = [];
  for (let i = 0; i + NUMBERS <= n.length; i += NUMBERS) {
    const how = n[i + 8];
    out.push({
      at: [n[i] / 1e3, n[i + 1] / 1e3, n[i + 2] / 1e3],
      normal: [n[i + 3] / 100, n[i + 4] / 100, n[i + 5] / 100],
      turn_deg: n[i + 6],
      size: n[i + 7] / 100,
      item: Math.floor(how / 9),
      stand: STREW_STANDS[Math.floor(how / 3) % 3],
      rest: (how % 3) as Rest,
    });
  }
  return out;
}

export const countCopies = (d: Pick<DressLayer, 'copies'>): number => (d.copies?.length ?? 0) / NUMBERS;

/** What there is to strew on in a plan. */
export class StrewnOn {
  private readonly ground: PlanGround;
  private touch: PlanTouch | null = null;

  constructor(
    private readonly plan: SetPlan,
    private readonly build: BuildModel,
    ground: PlanGround,
    private readonly copies: readonly Pick<StrewnCopy, 'at'>[],
  ) {
    this.ground = ground;
  }

  /** The things of the set about the copies; read when something lies on one of them. */
  private things(): PlanTouch {
    if (this.touch) return this.touch;
    const [lo, hi]: [Vec2, Vec2] = [
      [Infinity, Infinity],
      [-Infinity, -Infinity],
    ];
    for (const { at } of this.copies)
      for (const k of [0, 1]) {
        lo[k] = Math.min(lo[k], at[k]);
        hi[k] = Math.max(hi[k], at[k]);
      }
    this.touch = new PlanTouch(
      { surfaces: [], pieces: this.plan.pieces },
      this.build,
      [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2],
      [(hi[0] - lo[0]) / 2 + 0.2, (hi[1] - lo[1]) / 2 + 0.2],
    );
    return this.touch;
  }

  /** What of the set is right under a place. */
  restOf(at: Vec3, normal: Vec3): Rest {
    if (normal[2] < 0.3) return 0;
    const z = this.ground.at(at[0], at[1]);
    if (z !== null && Math.abs(z - at[2]) < 0.03) return 1;
    const on = this.things().under(at[0], at[1], at[2] + 0.02);
    return on !== null && on > at[2] - 0.02 ? 2 : 0;
  }

  /** The height of a copy on the set as it is now; null: there is nothing under it any more. */
  height(c: StrewnCopy): number | null {
    if (!c.rest) return c.at[2];
    const land = this.ground.at(c.at[0], c.at[1]);
    if (c.rest === 1) return land;
    const on = this.things().under(c.at[0], c.at[1], c.at[2] + 0.3);
    return on === null ? land : Math.max(on, land ?? -Infinity);
  }
}

/** Lays a strewn layer: a scatter for each thing, every copy of it with a turn and a size of its own. */
export function layStrewn(plan: SetPlan, d: DressLayer, build: BuildModel, ground: PlanGround): void {
  const copies = unpackCopies(d.copies ?? []);
  const on = new StrewnOn(plan, build, ground, copies);
  (d.items ?? []).forEach((q, item) => {
    const params = fitProp(q.model, q.params ?? {});
    const { mesh, min, max } = build(q.model, params);
    const reach = Math.min(0.5, Math.max(max[0] - min[0], max[1] - min[1]) / 2);
    const lies: Vec3 = [-Math.PI / 2, 0, 0];
    // what is modelled a little over its foot comes down to it; roots stay in the ground
    const foot = Math.max(0, min[2]);
    const side = lowest(mesh, { yaw: 0, tilt: [lies[0], 0], scale: 1 });
    const points: number[] = [];
    const frames: number[] = [];
    for (const c of copies) {
      if (c.item !== item) continue;
      const z = on.height(c);
      if (z === null) continue;
      const steep = Math.max(0.35, c.normal[2]);
      const turn = rotationFromEuler([0, 0, (c.turn_deg * Math.PI) / 180]);
      const up = c.stand === 'UPRIGHT' ? null : rotationBetween([0, 0, 1], c.normal);
      const turned = up ? multiply4(up, turn) : turn;
      const m = c.stand === 'LYING' ? multiply4(turned, rotationFromEuler(lies)) : turned;
      // along the normal; what stands straight on a slope goes into it, so that no side of it is in the air
      const down = c.stand === 'LYING' ? side : foot;
      const into = up ? 0 : Math.min(0.25, 0.5 * reach * Math.sqrt(1 / steep ** 2 - 1));
      const n: Readonly<Vec3> = up ? c.normal : [0, 0, 1];
      const by = -(down + into) * c.size;
      points.push(...[c.at[0] + n[0] * by, c.at[1] + n[1] * by, z + n[2] * by].map(r4));
      frames.push(...eulerFromRotation(m).map(r4), c.size);
    }
    if (!points.length) return;
    plan.scatters.push({
      key: `${d.name}:${q.model}_${item + 1}`,
      label: `${titleOf(d.name.toLowerCase())} ${titleOf(q.model.replace(/^own:.*/, 'own'))} ${item + 1}`,
      layer: 'scatter',
      model: q.model,
      params,
      points,
      frames,
      size: 1,
      size_random: 0,
      seed: 1,
    });
  });
}

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/** The matrix of a copy as the picture has it, in the set's coordinates. */
export const copyMatrix = (points: readonly number[], frames: readonly number[], i: number) =>
  compose4(
    [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]],
    [frames[i * 4], frames[i * 4 + 1], frames[i * 4 + 2]],
    [frames[i * 4 + 3], frames[i * 4 + 3], frames[i * 4 + 3]],
  );

/** What is strewn by hand for the asking; `density`: of the whole width of the brush, a square metre. */
export const STREW_KINDS: Record<
  string,
  {
    label: string;
    stand: StrewStand;
    density: number;
    size: Vec2;
    items: { model: string; params: Record<string, unknown> }[];
  }
> = {
  LEAVES: {
    label: 'Leaves',
    stand: 'SURFACE',
    density: 30,
    size: [0.7, 1.3],
    items: [1, 2, 3, 4].map((seed) => ({
      model: 'litter',
      params: { radius: 0.05, count: 1, size: 0.11, seed },
    })),
  },
  LEAVES_THICK: {
    label: 'Leaves in drifts',
    stand: 'SURFACE',
    density: 9,
    size: [0.7, 1.2],
    items: [1, 2, 3].map((seed) => ({
      model: 'litter',
      params: { radius: 0.35, count: 16, size: 0.1, seed },
    })),
  },
  FLOWERS: {
    label: 'Flowers',
    stand: 'UPRIGHT',
    density: 5,
    size: [0.7, 1.2],
    items: ['DAISY', 'BELL', 'POPPY', 'SPIKE'].map((form, i) => ({
      model: 'flowers',
      params: { form, count: 3, radius: 0.12, height: 0.28, seed: i + 1 },
    })),
  },
  GRASS: {
    label: 'Grass',
    stand: 'UPRIGHT',
    density: 7,
    size: [0.7, 1.3],
    items: [1, 2, 3].map((seed) => ({
      model: 'grass',
      params: { radius: 0.2, height: 0.3, blades: 22, seed },
    })),
  },
  STONES: {
    label: 'Small stones',
    stand: 'SURFACE',
    density: 8,
    size: [0.5, 1.5],
    items: [1, 2, 3].map((seed) => ({ model: 'rock', params: { size: [0.12, 0.1, 0.07], seed } })),
  },
  MUSHROOMS: {
    label: 'Mushrooms',
    stand: 'UPRIGHT',
    density: 3,
    size: [0.6, 1.3],
    items: [1, 2, 3].map((seed) => ({ model: 'mushrooms', params: { size: 0.12, count: 2, seed } })),
  },
  TWIGS: {
    label: 'Twigs',
    stand: 'SURFACE',
    density: 4,
    size: [0.6, 1.2],
    items: [1, 2, 3].map((seed) => ({ model: 'twigs', params: { radius: 0.2, count: 2, seed } })),
  },
  SHELLS: {
    label: 'Shells',
    stand: 'SURFACE',
    density: 3,
    size: [0.5, 1.4],
    items: ['STAR', 'CONCH', 'CLAM'].map((form) => ({ model: 'seashell', params: { form, size: 0.09 } })),
  },
  PAPERS: {
    label: 'Papers',
    stand: 'SURFACE',
    density: 5,
    size: [1, 1],
    items: [
      ...[1, 2, 3].map((seed) => ({ model: 'clutter', params: { item: 'PAPER', mess: 0.5, seed } })),
      { model: 'clutter', params: { item: 'PAPER_BALL', seed: 1 } },
    ],
  },
  CONFETTI: {
    label: 'Confetti',
    stand: 'SURFACE',
    density: 6,
    size: [0.5, 1],
    items: [1, 2, 3].map((seed) => ({ model: 'clutter', params: { item: 'CONFETTI', seed } })),
  },
  CRUMBS: {
    label: 'Crumbs',
    stand: 'SURFACE',
    density: 10,
    size: [0.5, 1],
    items: [1, 2].map((seed) => ({ model: 'clutter', params: { item: 'CRUMBS', seed } })),
  },
};

// ---------------------------------------------------------------- the brush

/** A place of a surface, and the direction it faces. */
export interface StrewPlace {
  at: Vec3;
  normal: Vec3;
}

/** The first surface on a way, no farther than `far` (m); null: none. */
export type StrewCast = (from: Vec3, direction: Vec3, far: number) => StrewPlace | null;

/**
 * One stroke of the brush. It covers what it goes over evenly and once, however slowly and however often it goes
 * there: the places are settled before, one in each cell of a grid, and the brush takes up those under it.
 */
export class StrewStroke {
  /** Heights at which a cell is taken: a table and the floor under it are two places. */
  private readonly taken = new Map<string, number[]>();
  private readonly key: number;

  constructor(
    /** Things a square metre. */
    private readonly density: number,
    seed: number,
    private readonly cast: StrewCast,
  ) {
    this.key = streamKey(seed, 0x5b7a);
  }

  /** What comes to lie under the brush when it is set down here; `radius` in metres. */
  dab({ at, normal: n }: StrewPlace, radius: number): StrewPlace[] {
    const out: StrewPlace[] = [];
    if (!(this.density > 0) || !(radius > 0)) return out;
    const size = [0, 1, 2].map((k) => Math.abs(n[k]));
    const up = size[2] >= size[0] && size[2] >= size[1] ? 2 : size[0] >= size[1] ? 0 : 1;
    const [i, j] = [
      [1, 2],
      [0, 2],
      [0, 1],
    ][up];
    const cell = Math.max(1 / Math.sqrt(this.density), radius / 40);
    const over = radius * 0.6 + 0.15;
    const index = (v: number): number => Math.floor(v / cell);
    for (let a = index(at[i] - radius); a <= index(at[i] + radius); a++)
      for (let b = index(at[j] - radius); b <= index(at[j] + radius); b++) {
        const id = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ up) >>> 0;
        const [du, dv] = [
          (a + hash01(this.key, id, 0)) * cell - at[i],
          (b + hash01(this.key, id, 1)) * cell - at[j],
        ];
        // in the plane the brush lies in
        const dw = -(n[i] * du + n[j] * dv) / n[up];
        if (Math.hypot(du, dv, dw) > radius) continue;
        const from: Vec3 = [...at];
        from[i] += du;
        from[j] += dv;
        from[up] += dw;
        for (let k = 0; k < 3; k++) from[k] += n[k] * over;
        const hit = this.cast(from, [-n[0], -n[1], -n[2]], over * 2);
        if (!hit || hit.normal[0] * n[0] + hit.normal[1] * n[1] + hit.normal[2] * n[2] < 0.35) continue;
        const key = `${up} ${a} ${b}`;
        const there = this.taken.get(key) ?? [];
        if (there.some((h) => Math.abs(h - hit.at[up]) < 0.3)) continue;
        this.taken.set(key, [...there, hit.at[up]]);
        out.push(hit);
      }
    return out;
  }
}
