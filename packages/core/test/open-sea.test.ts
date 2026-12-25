import { describe, expect, it } from 'vitest';
import { buildProp, fitProp } from '../src/sets/props';
import { planSet, type SetRequest } from '../src/sets/plan';
import { setup } from './light-helpers';

/* The boat on the open sea, parts of pieces with a name, and borders of rock (docs/film-sets.md). */

const sea = (seed: number, params = {}): SetRequest => ({ kind: 'COAST', variant: 'OPEN_SEA', seed, params });

describe('the open sea', () => {
  it('has a boat with marks aboard, an island far behind and nothing else to stand on', () => {
    for (const seed of [1, 2, 7]) {
      const plan = planSet(sea(seed, { light: 'NIGHT' }));
      const aboard = plan.spots.filter((s) => s.on === 'boat').map((s) => s.name);
      expect(aboard).toEqual(expect.arrayContaining(['helm', 'boat_bench', 'bow']));
      expect(plan.pieces.find((p) => p.model === 'lighthouse')!.at[1]).toBeGreaterThan(100);
      expect(plan.waters).toHaveLength(1);
      expect(plan.surfaces.some((s) => s.key === 'ground')).toBe(false);
    }
  });

  it('puts people into the boat, whoever steers at its wheel, and never on the water', () => {
    const { run } = setup();
    run('film.script_set', {
      text: 'EXT. OPEN SEA - NIGHT\n\nOtto steers the boat. Mira sits on the bench.\n\nOTTO\nHold on!\n\nMIRA\nAye!\n',
    });
    run('desk.actor_add', { name: 'Otto', kind: 'man', location: [0, 0, 0] });
    run('desk.actor_add', { name: 'Mira', kind: 'woman', location: [1, 0, 0] });
    run('film.script_breakdown', { apply: true });
    run('set.create', { kind: 'COAST', variant: 'OPEN_SEA', name: 'Sea', scene: '1', seed: 4 });
    const r = run('film.stage', { scene: '1' });
    const place = (who: string) => r.places.find((p: { who: string }) => p.who === who);
    expect(place('OTTO').mark).toBe('helm');
    expect(place('MIRA').mark).toBe('boat_bench');
    for (const p of r.places) expect(Math.hypot(p.at[0], p.at[1])).toBeLessThan(2.2);
  });
});

describe('parts with a name', () => {
  it('lie on the piece they belong to', () => {
    for (const [request, label] of [
      [{ kind: 'VILLAGE_STREET' }, 'Church Clock'],
      [{ kind: 'SNOWFIELD' }, 'Cabin Window'],
      [{ kind: 'MOUNTAIN_VALLEY' }, 'Cabin Door'],
      [{ kind: 'COAST' }, 'Cottage Window'],
    ] as const) {
      const plan = planSet(request);
      const part = plan.parts.find((p) => p.label === label);
      expect(part, label).toBeDefined();
      expect(part!.radius).toBeGreaterThan(0.2);
      expect(part!.radius).toBeLessThan(2);
      const near = plan.pieces.filter((p) => ['church', 'cabin', 'cottage'].includes(p.key));
      expect(
        Math.min(...near.map((p) => Math.hypot(p.at[0] - part!.at[0], p.at[1] - part!.at[1]))),
      ).toBeLessThan(10);
    }
  });
});

describe('the ground', () => {
  it('has no single cells of rock in the grass', () => {
    const ground = planSet({ kind: 'COAST', seed: 4 }).surfaces.find((s) => s.key === 'ground')!;
    const flat = ground.flat!;
    expect(flat).toHaveLength(ground.faces.length);
    const at = new Map<string, number[]>();
    ground.faces.forEach((f, i) =>
      f.forEach((v, k) => {
        const w = f[(k + 1) % f.length];
        const key = v < w ? `${v}/${w}` : `${w}/${v}`;
        at.set(key, [...(at.get(key) ?? []), i]);
      }),
    );
    const beside: number[][] = flat.map(() => []);
    for (const [i, j] of at.values())
      if (j !== undefined && flat[i] && flat[j]) {
        beside[i].push(j);
        beside[j].push(i);
      }
    // the patches of rock: faces that hang together along edges, two of them to a cell
    const seen = new Set<number>();
    const patches: number[] = [];
    flat.forEach((rock, i) => {
      if (!rock || seen.has(i)) return;
      const patch = [i];
      seen.add(i);
      for (const f of patch)
        for (const g of beside[f])
          if (!seen.has(g)) {
            seen.add(g);
            patch.push(g);
          }
      patches.push(patch.length);
    });
    expect(patches.length).toBeGreaterThan(0);
    expect(Math.min(...patches)).toBeGreaterThan(8);
  });
});

describe('houses', () => {
  it('have their shutters before the timber of the wall, never in one plane with it', () => {
    const { mesh, slots } = buildProp(
      'house',
      fitProp('house', { wall: 'TIMBER', floors: 2, shutters: true, seed: 1 }),
    );
    const front = (token: string) => {
      const out = new Set<number>();
      mesh.faces.forEach((f, i) => {
        if (slots[mesh.faceMaterials?.[i] ?? 0] !== token) return;
        const p = f.map((v) => [0, 1, 2].map((k) => mesh.positions[3 * v + k]));
        const ys = p.map((q) => q[1]);
        if (Math.max(...ys) - Math.min(...ys) > 1e-6) return;
        // the backs are inside the wall: only what looks to the street can flicker
        const turn = p.reduce((sum, a, k) => {
          const c = p[(k + 1) % p.length];
          return sum + a[2] * c[0] - c[2] * a[0];
        }, 0);
        if (turn < 0) out.add(Math.round(ys[0] * 1e4));
      });
      return out;
    };
    const timber = front('timber');
    const shutters = front('shutter');
    expect(timber.size).toBeGreaterThan(0);
    expect(shutters.size).toBeGreaterThan(0);
    for (const y of shutters) expect(timber.has(y)).toBe(false);
  });
});
