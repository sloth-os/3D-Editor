import { describe, expect, it } from 'vitest';
import { UndoManager } from 'yjs';
import {
  CHARACTER_PRESETS,
  SceneDoc,
  SceneEvaluator,
  base64Decode,
  createEditorState,
  createGrid,
  createOperatorRegistry,
  effectBounds,
  renderItems,
  type MeshData,
} from '../src';
import { CREATURES } from '../src/fx/crowd/creatures';
import { crowdBody } from '../src/fx/crowd/body';
import { CROWD_PARTS, crowdOf, skinned, unpackMatrices, type CrowdData } from '../src/fx/crowd/data';
import { CrowdPlaces } from '../src/fx/crowd/place';
import { arrange } from '../src/fx/crowd/arrange';

function setup() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp' as const,
    report: () => {},
  };
  const run = (id: string, p?: unknown) => reg.run<Record<string, any>>(ctx as never, id, p);
  const ok = (id: string, p?: unknown): Record<string, any> => {
    const r = run(id, p);
    if (!r.ok) throw new Error(r.error);
    return r.result!;
  };
  return { doc, run, ok };
}

const copies = (doc: SceneDoc, frame: number, ev = new SceneEvaluator(doc)) =>
  ev.evaluate(frame, { forRender: true }).instances;

const standing = (count: number, acts: { frame: number; loops: string[]; spread: number }[]): CrowdData => ({
  kind: 'CROWD',
  bodies: [],
  count,
  seed: 4,
  size: [1, 1],
  colors: [],
  move: {
    form: 'STANDING',
    places: Array.from({ length: count }, (_, i) => [i, 0, 0, 0]).flat(),
    acts,
  },
});

describe('flocks', () => {
  it('are the same at a frame whatever was looked at before, and with the same seed', () => {
    const a = setup();
    const b = setup();
    const p = { kind: 'CROWS', path: [[-20, 0, 6], [0, 4, 8], [20, 0, 6]], count: 30, frame: 1, seed: 7 }; // prettier-ignore
    a.ok('fx.crowd', p);
    b.ok('fx.crowd', p);
    const played = new SceneEvaluator(a.doc);
    for (const f of [1, 2, 30, 7.5]) played.evaluate(f, { forRender: true });
    const at = copies(a.doc, 40.25, played).map((i) => i.matrix);
    expect(at).toHaveLength(30);
    expect(copies(b.doc, 40.25).map((i) => i.matrix)).toEqual(at);
    b.ok('fx.crowd', { crowd: 'Crows', seed: 8 });
    expect(copies(b.doc, 40.25).map((i) => i.matrix)).not.toEqual(at);
  });

  it('fly without jumps, heads first, at about their speed', () => {
    const { doc, ok } = setup();
    for (const kind of Object.keys(CREATURES)) {
      const { crowd, speed } = ok('fx.crowd', { kind, at: [0, 0, 20], count: 20 });
      const ev = new SceneEvaluator(doc);
      const [a, b] = [copies(doc, 100, ev), copies(doc, 101, ev)];
      let ahead = 0;
      a.forEach((p, i) => {
        const d = [12, 13, 14].map((k) => b[i].matrix[k] - p.matrix[k]);
        expect(Math.hypot(...d) * 24, `${kind} ${i}`).toBeLessThan(speed * 2.5 + 1.5);
        // a body looks along -Y
        ahead -= d[0] * p.matrix[4] + d[1] * p.matrix[5] + d[2] * p.matrix[6];
      });
      expect(ahead, kind).toBeGreaterThan(0);
      ok('fx.remove', { effects: [crowd] });
    }
    expect(doc.listObjects()).toEqual([]);
  });

  it('share few meshes and come back to them', () => {
    const { doc, ok } = setup();
    ok('fx.crowd', { kind: 'GULLS', at: [0, 0, 5], count: 300 });
    const ev = new SceneEvaluator(doc);
    const scene = ev.evaluate(10, { forRender: true });
    expect(new Set(scene.instances.map((i) => i.sourceId)).size).toBeLessThan(33);
    const items = renderItems(scene, { forRender: true });
    expect(items).toHaveLength(300);
    expect(items.every((i) => i.particle)).toBe(true);
    const again = ev.evaluate(10, { forRender: true });
    expect(again.byId.get(again.instances[0].sourceId)!.mesh).toBe(
      scene.byId.get(scene.instances[0].sourceId)!.mesh,
    );
  });
});

describe('what a crowd does', () => {
  const loops = new Map([
    ['idle', { seconds: 4 }],
    ['cheer', { seconds: 2 }],
  ]);
  const at = (c: CrowdData, frame: number) => new CrowdPlaces(c, [{ loops }], 24).members(frame);

  it('begins for each at its own time and goes over from what was before', () => {
    const c = standing(60, [
      { frame: 1, loops: ['idle'], spread: 0 },
      { frame: 50, loops: ['cheer'], spread: 40 },
    ]);
    const cheering = (f: number) => at(c, f).filter((m) => m.loop === 'cheer').length;
    expect(cheering(49)).toBe(0);
    expect(cheering(65)).toBeGreaterThan(5);
    expect(cheering(65)).toBeLessThan(60);
    expect(cheering(100)).toBe(60);
    const going = at(c, 60).filter((m) => m.from);
    expect(going.length).toBeGreaterThan(0);
    for (const m of going) expect(m.from!.left).toBeGreaterThan(0);
    expect(at(c, 110).some((m) => m.from)).toBe(false);
  });

  it('runs through it as a wave', () => {
    const c = standing(40, [{ frame: 1, loops: ['idle'], spread: 0 }]);
    if (c.move.form !== 'STANDING') throw new Error();
    c.move.acts.push({ frame: 10, loops: ['cheer'], spread: 0, from: [0, 0, 0], speed: 10 });
    const m = at(c, 10 + 48);
    // two seconds at 10 m/s
    expect(m[5].loop).toBe('cheer');
    expect(m[19].loop).toBe('cheer');
    expect(m[25].loop).toBe('idle');
  });

  it('is walked in lanes: nobody runs into anybody', () => {
    const way = Array.from({ length: 61 }, (_, i) => [i * 0.5, Math.sin(i / 12) * 3, 0]).flat();
    const c: CrowdData = {
      ...standing(48, []),
      move: { form: 'WALKING', way, closed: false, width: 4, speed: 1.3, loop: 'walk', against: 0.4 },
    };
    const places = new CrowdPlaces(c, [{ loops: new Map([['walk', { seconds: 1, stride: 1.3 }]]) }], 24);
    let ways = 0;
    for (const f of [1, 100, 333]) {
      const m = places.members(f);
      for (let i = 0; i < m.length; i++)
        for (let j = 0; j < i; j++) {
          const d = Math.hypot(...[12, 13].map((k) => m[i].matrix[k] - m[j].matrix[k]));
          expect(d, `${i} and ${j} at ${f}`).toBeGreaterThan(0.33);
        }
      ways = new Set(m.map((x) => Math.sign(x.matrix[4]))).size;
    }
    expect(ways).toBe(2);
  });
});

describe('arrange', () => {
  const o = { size: [12, 9] as [number, number], gap: 0.75, seed: 2, rows: 5, rise: 0, depth: 0.9 };
  it('keeps people apart and off what is not free', () => {
    for (const how of ['SCATTER', 'GROUPS', 'ROWS', 'RING'] as const) {
      const spots = arrange(how, { ...o, count: 40, free: (x, y) => Math.hypot(x - 2, y - 1) > 1 });
      expect(spots.length, how).toBeGreaterThan(20);
      for (const [i, a] of spots.entries()) {
        expect(Math.hypot(a.x - 2, a.y - 1), how).toBeGreaterThan(0.9);
        for (const b of spots.slice(0, i)) expect(Math.hypot(a.x - b.x, a.y - b.y), how).toBeGreaterThan(0.3);
      }
    }
  });
});

describe('the bodies of a crowd', () => {
  it('raise their arms without pulling the hip along, and keep iris and pupil', () => {
    const { mesh, body } = crowdBody(
      CHARACTER_PRESETS.grandpa.spec,
      [{ name: 'cheer', clip: 'cheer', seated: true }],
      1,
    );
    const skin = base64Decode(body.skin);
    const [loop] = body.loops;
    const matrices = unpackMatrices(loop.data);
    const long = (m: MeshData, a: number, b: number) =>
      Math.hypot(...[0, 1, 2].map((i) => m.positions[a * 3 + i] - m.positions[b * 3 + i]));
    let worst = 0;
    for (let step = 0; step < loop.steps; step++) {
      const from = step * body.bones * 12;
      const bent = skinned(mesh, skin, matrices.subarray(from, from + body.bones * 12), null);
      for (const f of mesh.faces)
        f.forEach((v, k) => {
          const w = f[(k + 1) % f.length];
          worst = Math.max(worst, long(bent, v, w) - long(mesh, v, w));
        });
    }
    // (a cuff that hangs on the hip is pulled out by half a metre and more, an armpit by less than this)
    expect(worst).toBeLessThan(0.3);
    // white, blue, black and a glint: colours of their own, not one mixed from all
    const eyes = new Set<string>();
    base64Decode(body.parts).forEach((part, v) => {
      if (CROWD_PARTS[part] !== 'OTHER') return;
      const color = mesh.colors!.slice(v * 4, v * 4 + 3);
      eyes.add(color.map((c) => c.toFixed(2)).join());
    });
    expect(eyes.size).toBeGreaterThanOrEqual(4);
  });
});

describe('fx.crowd', () => {
  it('makes people, changes them, shares their bodies and leaves nothing behind', () => {
    const { doc, run, ok } = setup();
    const hill = createGrid({ x_subdivisions: 8, y_subdivisions: 8, size: 30 });
    for (let i = 0; i < hill.positions.length; i += 3) hill.positions[i + 2] = hill.positions[i] * 0.1;
    doc.addObject({ type: 'MESH', name: 'Hill', data: doc.addMesh('Hill', hill) });
    const r = ok('fx.crowd', { at: [2, 0, 0], count: 24, variants: 1, ground: 'Hill', acts: [{ frame: 20, do: 'CLAP' }] }); // prettier-ignore
    expect(r).toMatchObject({ kind: 'PEOPLE', does: 'STANDS', count: 24 });
    expect(r.acts.map((a: any) => a.frame)).toEqual([1, 20]);
    expect(r.bodies).toHaveLength(1);
    expect(r.bodies[0].faces).toBeLessThan(6500);
    const people = copies(doc, 5);
    expect(people).toHaveLength(24);
    for (const i of people) expect(i.matrix[14]).toBeCloseTo(i.matrix[12] * 0.1, 1);
    const scene = new SceneEvaluator(doc).evaluate(5, { forRender: true });
    expect(effectBounds(scene, r.crowd)!.max[2]).toBeGreaterThan(1.5);
    // the body itself is not in the picture
    expect(renderItems(scene, { forRender: true })).toHaveLength(25);
    // hands meet in front of the body: the shape of the frame is not the shape at rest
    const shape = (f: number) => {
      const s = new SceneEvaluator(doc).evaluate(f, { forRender: true });
      return s.byId.get(s.instances[0].sourceId)!.mesh!.positions;
    };
    expect(shape(60)).not.toEqual(shape(5));

    // another number of the same people: the bodies are taken again
    const objects = doc.listObjects().length;
    const more = ok('fx.crowd', { crowd: r.crowd, count: 30 });
    expect(more).toMatchObject({ crowd: r.crowd, count: 30, acts: r.acts });
    ok('fx.crowd', { at: [0, 9, 0], count: 6, variants: 1, acts: [{ frame: 20, do: 'CLAP' }], name: 'Late' });
    expect(doc.listObjects()).toHaveLength(objects + 1);
    expect(ok('fx.describe', {}).effects.map((e: any) => e.preset)).toEqual(['fx.crowd', 'fx.crowd']);
    ok('fx.remove', { effects: [r.crowd] });
    expect(copies(doc, 5)).toHaveLength(6);
    const undo = new UndoManager(doc.ydoc, {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    } as never);
    ok('fx.remove', { effects: ['Late'] });
    expect(doc.listObjects().map((o) => o.name)).toEqual(['Hill']);
    undo.undo();
    expect(undo.canUndo()).toBe(false);
    expect(crowdOf(doc.findObjectByName('Late'))).not.toBeNull();

    const wrong: [unknown, RegExp][] = [
      [{ count: 5 }, /where/],
      [{ at: [0, 0, 0], acts: [{ frame: 1, do: 'sit_down' }] }, /standing/],
      [{ at: [0, 0, 0], acts: [{ frame: 1, do: 'fly' }] }, /cannot do 'fly'/],
      [{ at: [0, 0, 0], seated: true }, /ROWS/],
      [{ kind: 'BATS', at: [0, 0, 0], acts: [{ frame: 1, do: 'CLAP' }] }, /people/],
      [{ path: [[0, 0, 0], [9, 0, 0]], speed: 5 }, /2\.2/], // prettier-ignore
      [{ at: [0, 0, 0], characters: ['nobody'] }, /no character 'nobody'/],
    ];
    for (const [p, why] of wrong) {
      const x = run('fx.crowd', p);
      expect(x.ok ? '' : x.error).toMatch(why);
    }
  }, 60_000);
});
