import { describe, expect, it } from 'vitest';
import { SET_KINDS, planSet, type SetKindDef, type SetRequest } from '../src/sets';
import { SET_MOST } from '../src/sets/costs';
import { SET_PROPS, buildProp, propKey } from '../src/sets/props';
import { SET_TOKENS } from '../src/sets/palette';
import { besideWall } from '../src/sets/planner';
import { LANTERN_FLAME } from '../src/sets/props/things';
import { roundSides, softBends } from '../src/sets/shape';
import { writeSet } from '../src/sets/write';
import { SceneDoc } from '../src/doc/scene-doc';
import type { WorldSettings } from '../src/doc/types';
import { cloudsBefore, prepareSky, sunDirection } from '../src/render/sky';
import type { SetPlan } from '../src/sets/types';
import { ALL_VARIANTS, floating, unsupported, inViews, onMarks, onWays } from './sets-helpers';

/*
 * The planner of the sets (docs/film-sets.md): the same input gives the same set; marks, paths and
 * camera spots stay free, nothing floats, and the budgets hold at the ends of every parameter.
 */

const KINDS = Object.values(SET_KINDS);

/** Faces a set stores: its surfaces and each different prop once. */
function storedFaces(plan: SetPlan): number {
  const props = new Map<string, number>();
  for (const p of [...plan.pieces, ...plan.scatters])
    props.set(propKey(p.model, p.params), buildProp(p.model, p.params).mesh.faces.length);
  return (
    plan.surfaces.reduce((n, s) => n + s.faces.length, 0) + [...props.values()].reduce((n, k) => n + k, 0)
  );
}

/** A kind's own parameters all at one end of their ranges. */
function extremes(kind: SetKindDef, high: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(kind.schema.shape)) {
    const inner = (field as unknown as { unwrap(): unknown }).unwrap() as {
      maxValue?: number;
      minValue?: number;
      def: { type: string };
    };
    if (inner.def.type === 'number') out[name] = high ? inner.maxValue : inner.minValue;
    if (inner.def.type === 'boolean') out[name] = high;
  }
  return out;
}

const numbers = (plan: SetPlan): number[] => [
  ...plan.surfaces.flatMap((s) => s.positions),
  ...plan.pieces.flatMap((p) => [...p.at, p.yaw]),
  ...plan.scatters.flatMap((s) => s.points),
  ...plan.spots.flatMap((s) => [...s.at, ...(s.look ?? [])]),
];

describe('kinds of sets', () => {
  it('have 8 to 15 parameters of their own, each described, and three variants or more', () => {
    for (const k of Object.values(SET_KINDS)) {
      const names = Object.keys(k.schema.shape);
      expect(names.length, k.id).toBeGreaterThanOrEqual(8);
      expect(names.length, k.id).toBeLessThanOrEqual(15);
      for (const n of names) {
        const field = k.schema.shape[n] as unknown as { description?: string };
        expect(field.description, `${k.id}.${n}`).toBeTruthy();
      }
      expect(Object.keys(k.variants).length, k.id).toBeGreaterThanOrEqual(3);
      for (const [id, v] of Object.entries(k.variants)) {
        expect(v.note, `${k.id} ${id}`).toBeTruthy();
        expect(k.schema.safeParse(v.params ?? {}).success, `${k.id} ${id}`).toBe(true);
      }
    }
  });

  it.each(KINDS)('$id gives the same set for the same seed and another one for another', (k) => {
    const plan = (seed: number) => JSON.stringify(planSet({ kind: k.id, seed, size: k.size[0] }));
    const a = plan(4);
    expect(plan(4) === a).toBe(true);
    expect(plan(5) === a).toBe(false);
  });

  it.each(ALL_VARIANTS)(
    '$kind $variant keeps marks, paths and views free and stands on its ground',
    ({ kind, variant }) => {
      // as it comes, and as small as it gets, where everything is close together
      for (const [seed, size] of [[7], [1, SET_KINDS[kind].size[0]]]) {
        const plan = planSet({ kind, variant, seed, ...(size ? { size } : {}) });
        const marks = plan.spots.filter((s) => s.kind === 'mark');
        const cameras = plan.spots.filter((s) => s.kind === 'camera');
        expect(marks.length).toBeGreaterThanOrEqual(2);
        for (const name of ['wide', 'medium', 'low', 'reverse'])
          expect(cameras.map((s) => s.name)).toContain(name);
        expect(new Set(plan.spots.map((s) => s.name)).size).toBe(plan.spots.length);
        expect(onMarks(plan)).toEqual([]);
        // a bridge carries the path; what a square is built round stands in the middle of its street
        expect(
          onWays(plan).filter((s) => !/^(bridge on path|(fountain|well|tree|bench)\S* on street)$/.test(s)),
        ).toEqual([]);
        // signs of the shops hang over the street, before the church far behind them
        expect(inViews(plan).filter((s) => !(kind === 'VILLAGE_STREET' && s.startsWith('house')))).toEqual(
          [],
        );
        expect(kind === 'INTERIOR' ? unsupported(plan) : floating(plan)).toEqual([]);
        expect(storedFaces(plan)).toBeLessThan(300_000);
      }
    },
  );

  it('says what covers the land: faces of rock, sand and earth have slots of their own', () => {
    const ground = (kind: string, more: Partial<SetRequest> = {}) => {
      const plan = planSet({ kind, seed: 4, ...more });
      const s = plan.surfaces.find((q) => q.key === 'ground')!;
      const share = (slot: string, of = (_: number) => true) => {
        const faces = s.face_slots.filter((_, i) => of(i));
        return faces.filter((i) => s.slots[i] === slot).length / faces.length;
      };
      return { plan, s, share };
    };
    const { plan, s, share } = ground('COAST', { variant: 'LIGHTHOUSE_ISLAND' });
    expect(s.slots).toEqual(
      expect.arrayContaining(['ground', 'ground_stone', 'ground_sand', 'ground_earth']),
    );
    expect(s.face_slots).toHaveLength(s.faces.length);
    // the colour is in the vertices: every slot has the same one
    for (const slot of s.slots) expect(plan.palette[slot]).toBe(plan.palette.ground);
    const up = (i: number): number => {
      const [a, b, c] = s.faces[i].map((v) => s.positions.slice(v * 3, v * 3 + 3));
      const [u, v] = [b.map((x, k) => x - a[k]), c.map((x, k) => x - a[k])];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      return n[2] / Math.hypot(...n);
    };
    const dry = (i: number) => s.faces[i].every((v) => s.positions[v * 3 + 2] > 3);
    // a cliff is rock, what lies level above the sea is not
    expect(share('ground_stone', (i) => dry(i) && up(i) < 0.6)).toBeGreaterThan(0.9);
    expect(share('ground_stone', (i) => dry(i) && up(i) > 0.97)).toBeLessThan(0.1);
    // what the open ground is made of anyway is no cover, and snow lies on paths too
    expect(ground('DESERT').s.slots).not.toContain('ground_sand');
    // wet sand is sand
    const beach = ground('COAST', { variant: 'BEACH' });
    const shore = (i: number) => {
      const z = beach.s.faces[i].map((v) => beach.s.positions[v * 3 + 2]);
      return Math.min(...z) > -0.2 && Math.max(...z) < 0.4;
    };
    expect(beach.share('ground_earth', shore)).toBeLessThan(0.05);
    expect(ground('CAVE').s.slots).not.toContain('ground_stone');
    expect(ground('FOREST', { season: 'WINTER' }).s.slots).not.toContain('ground_earth');
    expect(ground('FOREST').share('ground_earth')).toBeGreaterThan(0.01);
  }, 60_000);

  it.each(
    KINDS.flatMap((k) => [true, false].map((high) => ({ id: k.id, end: high ? 'most' : 'least', high }))),
  )(
    '$id with the $end of everything is finite and within its budget',
    ({ id, high }) => {
      const k = SET_KINDS[id];
      const variants = Object.keys(k.variants);
      const plan = planSet({
        kind: id,
        variant: variants[high ? 0 : variants.length - 1],
        seed: 5,
        size: k.size[high ? 1 : 0],
        density: high ? 2 : 0,
        age: high ? 1 : 0,
        params: extremes(k, high),
      });
      expect(numbers(plan).every(Number.isFinite)).toBe(true);
      const w = writeSet(SceneDoc.create({ empty: true }), plan, { name: 'Set', cameras: true });
      const most = SET_MOST[id];
      expect(w.faces).toBeLessThan(Math.min(most.faces, 300_000));
      expect(w.objects.length).toBeLessThan(most.objects);
      expect(w.instances).toBeLessThanOrEqual(most.instances);
      // the largest valley takes 8 s to plan on an idle machine
    },
    120_000,
  );

  it.each(Object.keys(SET_KINDS.INTERIOR.variants))(
    'a large %s with all it can hold stays within the budget of rooms',
    (variant) => {
      const plan = planSet({
        kind: 'INTERIOR',
        variant,
        seed: 5,
        size: SET_KINDS.INTERIOR.size[1],
        density: 2,
        age: 1,
      });
      const w = writeSet(SceneDoc.create({ empty: true }), plan, { name: 'Set', cameras: true });
      expect(w.faces).toBeLessThan(SET_MOST.INTERIOR.faces);
      expect(w.objects.length).toBeLessThan(SET_MOST.INTERIOR.objects);
    },
  );

  it.each(KINDS)('$id plans in each of its seasons', (k) => {
    for (const season of k.seasons) {
      const plan = planSet({ kind: k.id, season, size: k.size[0] });
      expect(plan.params.season).toBe(season);
      expect(plan.pieces.length, season).toBeGreaterThan(5);
    }
  });
});

describe('a low sun', () => {
  it('looks over the mountains into the land of the snow, and is large', () => {
    for (const seed of [1, 2, 3, 4])
      for (const variant of ['POLAR_CAMP', 'CABIN']) {
        const plan = planSet({ kind: 'SNOWFIELD', variant, seed, params: { light: 'DUSK' } });
        const sun = sunDirection(plan.world as WorldSettings);
        const high = sun[2] / Math.hypot(sun[0], sun[1]);
        const { positions } = plan.surfaces.find((q) => q.key === 'mountains')!;
        const tops: number[] = [];
        for (let i = 0; i < positions.length; i += 3) {
          const [x, y, z] = positions.slice(i, i + 3);
          const far = x * sun[0] + y * sun[1];
          // as wide as the sun, seen from the middle of the set
          if (far > 0 && Math.abs(x * sun[1] - y * sun[0]) < 0.04 * far)
            tops.push((z - 1.6) / Math.hypot(x, y));
        }
        expect(tops.length).toBeGreaterThan(10);
        expect(Math.max(...tops), `${variant} ${seed}`).toBeLessThan(high);
        const noon = planSet({ kind: 'SNOWFIELD', variant, seed, params: { light: 'DAY' } });
        expect(plan.world.sun_size! / noon.world.sun_size!).toBeGreaterThan(3);
        // the hour does not move the mountains
        expect(noon.surfaces.find((q) => q.key === 'mountains')!.positions).toEqual(positions);
      }
  });
});

describe('a storm', () => {
  it('closes the sky before the sun; by day there are gaps, and no clouds where none are wanted', () => {
    const world = (light: string, clouds = 0.4) =>
      planSet({ kind: 'COAST', variant: 'LIGHTHOUSE_ISLAND', params: { light, clouds } })
        .world as WorldSettings;
    /** The share of the sun that comes through the clouds. */
    const sunOf = (w: WorldSettings) => {
      const c = new Float64Array(4);
      const sun = sunDirection(w);
      cloudsBefore(prepareSky(w), sun[0], sun[1], sun[2], 0.006, c);
      return c[3];
    };
    for (const light of ['STORM', 'OVERCAST']) {
      const w = world(light);
      expect(w.clouds!.kind).toBe(light);
      expect(sunOf(w), light).toBeLessThan(0.1);
      // they move with the wind, in a storm faster
      expect(w.clouds!.speed).toBe(light === 'STORM' ? 28 : 6);
    }
    expect(['FAIR', 'TOWERS', 'BANKS', 'HIGH']).toContain(world('DAY').clouds!.kind);
    expect(world('DAY').clouds!.amount).toBeCloseTo(0.4);
    const none = planSet({ kind: 'DESERT', params: { light: 'STORM', clouds: 0 } });
    expect(none.world.clouds ?? null).toBe(null);
    // no set builds clouds of pieces
    expect(none.pieces.filter((q) => q.model === 'cloud')).toEqual([]);
  });
});

describe('street lamps beside houses', () => {
  it('shine as told in the open, and more softly close to a wall, never with less than a third', () => {
    expect(besideWall(320, 3)).toBe(320);
    expect(besideWall(320, 0.5)).toBe(141);
    expect(besideWall(320, 0)).toBe(107);
    expect(besideWall(320, -0.2)).toBe(107);
  });

  it('spare the walls of a narrow old street', () => {
    const lamps = (variant: string) =>
      planSet({ kind: 'VILLAGE_STREET', variant, params: { evening: true } })
        .lamps.filter((l) => l.label.startsWith('Lamp Light'))
        .map((l) => l.energy);
    const old = lamps('OLD_TOWN');
    expect(old.length).toBeGreaterThan(2);
    expect(Math.min(...old)).toBeLessThan(200);
    // the one that stands free on the square
    expect(Math.max(...old)).toBe(320);
    // houses with room between them
    expect(new Set(lamps('PAINTED'))).toEqual(new Set([320]));
  });
});

describe('props of the sets', () => {
  it('build at their defaults and at both ends of their numbers, with a palette token for every part', () => {
    for (const d of SET_PROPS.values()) {
      expect(d.description, d.id).toBeTruthy();
      for (const slot of d.slots) expect(Object.keys(SET_TOKENS), d.id).toContain(slot);
      for (const params of [{}, ...[true, false].map((high) => propExtremes(d.schema, high))]) {
        const b = buildProp(d.id, params);
        expect(b.mesh.faces.length, d.id).toBeGreaterThan(0);
        expect(b.mesh.faces.length, d.id).toBeLessThan(30_000);
        expect(b.mesh.positions.every(Number.isFinite), `${d.id} ${JSON.stringify(params)}`).toBe(true);
        expect(
          b.mesh.faceMaterials.every((m) => m >= 0 && m < b.slots.length),
          d.id,
        ).toBe(true);
        const n = b.mesh.positions.length / 3;
        expect(
          b.mesh.faces.every((f) => f.length >= 3 && f.every((v) => v >= 0 && v < n)),
          d.id,
        ).toBe(true);
      }
    }
  });

  it('give clouds a round outline, which stands alone before the sky', () => {
    for (let seed = 1; seed <= 4; seed++) {
      const { mesh } = buildProp('cloud', { size: 10, seed });
      const p = mesh.positions;
      const apart = (a: number, b: number) =>
        Math.hypot(...[0, 1, 2].map((i) => p[a * 3 + i] - p[b * 3 + i]));
      const longest = Math.max(
        ...mesh.faces.flatMap((f) => f.map((v, i) => apart(v, f[(i + 1) % f.length]))),
      );
      // straight pieces of 1.4 m (a seventh of the cloud) made it a polygon
      expect(longest, `seed ${seed}`).toBeLessThan(0.95);
    }
  });

  it('are turned round: jars, mugs and lanterns have no corners up close, and an edge stays an edge', () => {
    expect(roundSides(0.055)).toBeGreaterThanOrEqual(22);
    expect(roundSides(0.004)).toBeLessThan(10);
    // a gentle bend becomes three points on a curve, a lid's edge stays one
    expect(
      softBends([
        [0, 0],
        [0.1, 0],
        [0.12, 0.1],
        [0.1, 0.2],
      ]),
    ).toHaveLength(6);
    for (const [model, item] of [
      ['tableware', 'JAR'],
      ['tableware', 'BOTTLE'],
      ['tableware', 'MUG'],
      ['thing', 'LANTERN'],
    ]) {
      const { mesh, max } = buildProp(model, { item });
      const p = mesh.positions;
      // straight pieces around the widest place: under a sixth of the radius
      const radius = Math.max(...Array.from({ length: p.length / 3 }, (_, v) => p[v * 3 + 1]));
      const level = Array.from({ length: p.length / 3 }, (_, v) => v).filter(
        (v) => p[v * 3 + 1] > radius * 0.999,
      );
      const z = p[level[0] * 3 + 2];
      const ring = mesh.faces.flatMap((f) =>
        f.flatMap((v, i) => {
          const w = f[(i + 1) % f.length];
          const flat = Math.abs(p[v * 3 + 2] - z) < 1e-6 && Math.abs(p[w * 3 + 2] - z) < 1e-6;
          const far = Math.min(Math.hypot(p[v * 3], p[v * 3 + 1]), Math.hypot(p[w * 3], p[w * 3 + 1]));
          return flat && far > radius * 0.98
            ? [Math.hypot(p[v * 3] - p[w * 3], p[v * 3 + 1] - p[w * 3 + 1])]
            : [];
        }),
      );
      expect(ring.length, item).toBeGreaterThan(20);
      expect(Math.max(...ring), item).toBeLessThan(radius * 0.33);
      expect(max[2], item).toBeGreaterThan(0.05);
    }
  });

  it('hold the flame of a lantern where its light is, in a glass one sees through', () => {
    const { mesh, slots } = buildProp('thing', { item: 'LANTERN' });
    const [flame, glass] = ['lamp', 'lamp_glass'].map((s) => slots.indexOf(s as (typeof slots)[number]));
    const heights = (slot: number) =>
      mesh.faces.flatMap((f, i) =>
        mesh.faceMaterials[i] === slot ? f.map((v) => mesh.positions[v * 3 + 2]) : [],
      );
    expect(Math.min(...heights(flame))).toBeLessThan(LANTERN_FLAME);
    expect(Math.max(...heights(flame))).toBeGreaterThan(LANTERN_FLAME);
    expect(Math.min(...heights(glass))).toBeLessThan(Math.min(...heights(flame)));
    expect(Math.max(...heights(glass))).toBeGreaterThan(Math.max(...heights(flame)));
    expect(SET_TOKENS.lamp_glass.alpha ?? 1).toBeLessThan(0.5);
    const plan = planSet({ kind: 'INTERIOR', variant: 'LAMP_ROOM' });
    const lamp = plan.pieces.find((q) => q.key === 'hand_lamp')!;
    const light = plan.lamps.find((l) => l.key === 'hand_lamp_light')!;
    expect(Math.hypot(light.at[0] - lamp.at[0], light.at[1] - lamp.at[1])).toBeLessThan(0.01);
    expect(light.at[2] - lamp.at[2]).toBeCloseTo(LANTERN_FLAME * 1.15, 2);
  });

  it('build the same mesh again', () => {
    for (const d of SET_PROPS.values()) {
      const parsed = d.schema.parse({});
      const a = d.build(parsed).finish({ crease: d.crease, uv: d.uv });
      const b = d.build(d.schema.parse({})).finish({ crease: d.crease, uv: d.uv });
      expect(a.positions.length, d.id).toBe(b.positions.length);
      expect(
        a.positions.every((v, i) => v === b.positions[i]),
        d.id,
      ).toBe(true);
    }
  });
});

function propExtremes(schema: SetKindDef['schema'], high: boolean): Record<string, unknown> {
  return extremes({ schema } as SetKindDef, high);
}
