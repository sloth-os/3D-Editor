import { describe, expect, it } from 'vitest';
import {
  bisect,
  buildTopology,
  connectVertexPath,
  connectVertices,
  createCube,
  createCylinder,
  createGrid,
  createIcoSphere,
  createMesh,
  createPlane,
  createTorus,
  createUVSphere,
  edgeKey,
  emptySelection,
  faceNormal,
  isClosedManifold,
  knifeCut,
  outlineOf,
  selectionFromFaces,
  traceKnife,
  vertexCount,
  type MeshData,
  type Vec3,
} from '../src';
import { seededRandom } from '../src/mesh/ops/util';
import { meanValueWeights, splitPolygon, type P2 } from '../src/mesh/ops/planar';
import {
  expectSound,
  textureError,
  totalArea,
  vertsOf,
  volumeOf,
  withPlainTexture,
} from './modelling-fixture';

const none = emptySelection();
const boundary = (m: MeshData): number => buildTopology(m).edgeFaces.filter((f) => f.length === 1).length;
const square: P2[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

describe('dividing a polygon', () => {
  it('splits where lines cross and drops dead ends', () => {
    const cross = splitPolygon([...square], 4, [
      [0, 2],
      [1, 3],
    ])!;
    expect(cross.loops).toHaveLength(4);
    expect(cross.added).toHaveLength(1);
    const dead = splitPolygon([...square, [0.5, 0.5]], 4, [[0, 4]])!;
    expect(dead.loops).toEqual([[0, 1, 2, 3]]);
    expect(dead.dropped).toBe(1);
  });

  it('joins a closed line inside to the outline by two edges, also rings in rings', () => {
    const ring = (r: number, n: number): P2[] =>
      Array.from({ length: n }, (_, i) => [
        0.5 + r * Math.cos((6.283 * i) / n),
        0.5 + r * Math.sin((6.283 * i) / n),
      ]);
    const closed = (from: number, n: number): [number, number][] =>
      Array.from({ length: n }, (_, i) => [from + i, from + ((i + 1) % n)]);
    const one = splitPolygon([...square, ...ring(0.3, 12)], 4, closed(4, 12))!;
    expect(one.loops).toHaveLength(3);
    for (const l of one.loops) expect(new Set(l).size).toBe(l.length);
    const two = splitPolygon([...square, ...ring(0.4, 9), ...ring(0.2, 7)], 4, [
      ...closed(4, 9),
      ...closed(13, 7),
    ])!;
    expect(two.loops).toHaveLength(5);
    const touching = splitPolygon([...square, [0.4, 0.2], [0.2, 0.4]], 4, [
      [0, 4],
      [4, 5],
      [5, 0],
    ])!;
    expect(touching.loops).toHaveLength(3);
    for (const l of touching.loops) expect(new Set(l).size).toBe(l.length);
  });

  it('has weights that give back straight maps, also in a concave polygon', () => {
    const L: P2[] = [
      [0, 0],
      [2, 0],
      [2, 1],
      [1, 1],
      [1, 2],
      [0, 2],
    ];
    for (const p of [
      [0.5, 0.5],
      [1.5, 0.2],
      [0.3, 1.7],
      [1, 0],
    ] as P2[]) {
      const w = meanValueWeights(L, p);
      expect(w.reduce((s, x) => s + x)).toBeCloseTo(1, 12);
      expect(L.reduce((s, q, i) => s + q[0] * w[i], 0)).toBeCloseTo(p[0], 10);
      expect(L.reduce((s, q, i) => s + q[1] * w[i], 0)).toBeCloseTo(p[1], 10);
    }
  });
});

describe('bisect', () => {
  it('cuts a cube in two halves of quads and keeps it closed', () => {
    const src = withPlainTexture(createCube());
    const r = bisect(src, none, { co: [0.2, 0, 0], no: [1, 0, 0] });
    expectSound(r.mesh, true);
    expect(r.cut).toBe(4);
    expect(r.mesh.faces).toHaveLength(10);
    expect(r.mesh.faces.every((f) => f.length === 4)).toBe(true);
    expect(totalArea(r.mesh)).toBeCloseTo(24, 10);
    expect(textureError(r.mesh)).toBeLessThan(1e-12);
    expect(r.selection.edges.size).toBe(4);
    expect(vertexCount(src)).toBe(8);
  });

  it('clears a side and closes the opening', () => {
    for (const side of ['clearInner', 'clearOuter'] as const) {
      const r = bisect(createCube(), none, { co: [0.5, 0, 0], no: [1, 0, 0], fill: true, [side]: true });
      expectSound(r.mesh, true);
      expect(volumeOf(r.mesh)).toBeCloseTo(side === 'clearInner' ? 2 : 6, 10);
      expect(r.closed).toBe(1);
      const n = faceNormal(r.mesh, [...r.selection.faces][0]);
      expect(n[0]).toBeCloseTo(side === 'clearInner' ? -1 : 1, 10);
    }
  });

  it('closes a pipe with a ring of quads, and a thick wall with two openings', () => {
    const torus = createTorus({ major_segments: 24, minor_segments: 8 });
    const flat = bisect(torus, none, { co: [0, 0, 0.05], no: [0, 0, 1], fill: true, clearOuter: true });
    expectSound(flat.mesh, true);
    expect(flat.closed).toBe(1);
    expect([...flat.selection.faces].every((f) => flat.mesh.faces[f].length === 4)).toBe(true);
    const upright = bisect(torus, none, { co: [0.03, 0, 0], no: [1, 0, 0], fill: true, clearInner: true });
    expectSound(upright.mesh, true);
    expect(upright.closed).toBe(2);
    // a square plate with a round hole: the numbers of corners differ
    const hole = knifeCut(createPlane({ size: 4 }), [circleLine(1, 13, 0)], { direction: [0, 0, -1] });
    expect(hole.mesh.faces).toHaveLength(3);
  });

  it('meets corners and edges that lie in the plane without doubling them', () => {
    const grid = createGrid({ x_subdivisions: 4, y_subdivisions: 4, size: 2 });
    const along = bisect(grid, none, { co: [0, 0, 0], no: [1, 0, 0] });
    expect(along.mesh.faces).toHaveLength(16);
    expect(along.selection.edges.size).toBe(4);
    const diagonal = bisect(grid, none, { co: [0, 0, 0], no: [1, 1, 0] });
    expect(diagonal.mesh.faces).toHaveLength(20);
    expect(vertexCount(diagonal.mesh)).toBe(vertexCount(grid));
    const twice = bisect(diagonal.mesh, none, { co: [0, 0, 0], no: [1, 1, 0] });
    expect(twice.mesh.faces).toHaveLength(20);
  });

  it('cuts only what is selected, and neighbours take the new corners', () => {
    const grid = createGrid({ x_subdivisions: 3, y_subdivisions: 3, size: 3 });
    const r = bisect(grid, selectionFromFaces(grid, [4]), { co: [0.1, 0, 0], no: [1, 0, 0] });
    expect(r.cut).toBe(1);
    expect(r.mesh.faces.filter((f) => f.length === 5)).toHaveLength(2);
    expectSound(r.mesh, false);
    expect(boundary(r.mesh)).toBe(boundary(grid));
  });

  it('keeps seams, creases, materials, shading and wires', () => {
    const m = createCube();
    const k = edgeKey(m.faces[0][0], m.faces[0][1]);
    for (let v = 0; v < 8; v++) m.positions[v * 3] += 0.001 * v;
    m.edgeAttrs[k] = { seam: true, crease: 0.5 };
    m.faceMaterials = [0, 1, 2, 3, 4, 5];
    m.faceSmooth = m.faceSmooth.map(() => true);
    const [a, b] = k.split(',').map((v) => vertsOf(m)[Number(v)]);
    const no: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const r = bisect(m, none, { co: [0, 0, 0], no });
    expect(Object.values(r.mesh.edgeAttrs)).toEqual([
      { seam: true, crease: 0.5 },
      { seam: true, crease: 0.5 },
    ]);
    expect(r.mesh.faceSmooth.every(Boolean)).toBe(true);
    expect(new Set(r.mesh.faceMaterials).size).toBe(6);
    const wire = createMesh({ positions: [0, 0, 0, 2, 0, 0], looseEdges: [0, 1] });
    const w = bisect(wire, none, { co: [0.5, 0, 0], no: [1, 0, 0], clearOuter: true });
    expect(vertsOf(w.mesh)).toEqual([
      [0, 0, 0],
      [0.5, 0, 0],
    ]);
  });

  it('refuses planes that miss and says where the mesh is', () => {
    const cube = createCube();
    expect(() => bisect(cube, none, { co: [3, 0, 0], no: [1, 0, 0] })).toThrow(/ends 2 behind/);
    expect(() => bisect(cube, none, { co: [3, 0, 0], no: [1, 0, 0], clearInner: true })).toThrow(
      /whole mesh/,
    );
    expect(() => bisect(cube, none, { co: [0, 0, 0], no: [0, 0, 0] })).toThrow(/zero/);
  });
});

function circleLine(r: number, n: number, z: number, x = 0, y = 0) {
  const points = Array.from({ length: n }, (_, i): Vec3 => {
    const a = (Math.PI * 2 * i) / n + 0.1;
    return [x + r * Math.cos(a), y + r * Math.sin(a), z];
  });
  return { points, cyclic: true };
}

describe('knife', () => {
  it('cuts from edge to edge, seen from a point, along a direction and over the surface', () => {
    const cube = withPlainTexture(createCube());
    const line = {
      points: [
        [-1, -0.3, 1],
        [1, 0.4, 1],
      ] as Vec3[],
    };
    for (const view of [{}, { eye: [0, 0, 9] as Vec3 }, { direction: [0, 0, -1] as Vec3 }]) {
      const r = knifeCut(cube, [line], view);
      expect(r.cut, JSON.stringify(view)).toBe(1);
      expect(r.mesh.faces).toHaveLength(7);
      expectSound(r.mesh, true);
      expect(textureError(r.mesh)).toBeLessThan(1e-12);
      expect(r.selection.edges.size).toBe(1);
    }
  });

  it('cuts what is seen, or all of it with `through`', () => {
    const cube = createCube();
    const line = {
      points: [
        [-3, 0.2, 5],
        [3, 0.2, 5],
      ] as Vec3[],
    };
    const seen = knifeCut(cube, [line], { direction: [0, 0, -1] });
    expect(seen.cut).toBe(1);
    const all = knifeCut(cube, [line], { direction: [0, 0, -1], through: true });
    expect(all.cut).toBe(4);
    expectSound(all.mesh, true);
    const tilted = knifeCut(
      cube,
      [
        {
          points: [
            [-3, 0.2, 1],
            [3, 0.2, 1],
          ],
        },
      ],
      { eye: [0, -6, 6] },
    );
    expect(tilted.cut).toBe(1);
    expectSound(tilted.mesh, true);
  });

  it('goes over an edge without a view, and round a corner of a cube', () => {
    const r = knifeCut(createCube(), [
      {
        points: [
          [-1, 0.1, -1],
          [-1, 0.1, 1],
          [1, 0.1, 1],
        ],
      },
    ]);
    expect(r.cut).toBe(2);
    expectSound(r.mesh, true);
    const over = knifeCut(createCube(), [
      {
        points: [
          [0.5, -0.4, 1],
          [1, 0, 0.5],
          [0.5, 0.4, 1],
        ],
        cyclic: true,
      },
    ]);
    expect(over.lost).toBe(0);
    expectSound(over.mesh, true);
    expect(over.mesh.faces.length).toBeGreaterThan(7);
  });

  it('closes a line inside one face, and cuts a circle over many', () => {
    const one = knifeCut(withPlainTexture(createCube()), [circleLine(0.5, 16, 1)], { direction: [0, 0, -1] });
    expect(one.mesh.faces).toHaveLength(8);
    expectSound(one.mesh, true);
    expect(textureError(one.mesh)).toBeLessThan(1e-12);
    const grid = withPlainTexture(createGrid({ x_subdivisions: 10, y_subdivisions: 10, size: 2 }));
    const many = knifeCut(grid, [circleLine(0.52, 24, 0, 0.03, 0.01)]);
    expect(many.dead_ends).toBe(0);
    expect(many.whole).toBe(0);
    expectSound(many.mesh, false);
    expect(totalArea(many.mesh)).toBeCloseTo(4, 10);
    expect(textureError(many.mesh)).toBeLessThan(1e-12);
  });

  it('snaps to corners and edges near a point', () => {
    const plane = createPlane();
    const r = knifeCut(
      plane,
      [
        {
          points: [
            [-0.995, -0.996, 0],
            [0.99, 0.995, 0],
          ],
        },
      ],
      { direction: [0, 0, -1] },
    );
    expect(vertexCount(r.mesh)).toBe(4);
    expect(r.mesh.faces.map((f) => f.length)).toEqual([3, 3]);
    const off = knifeCut(
      plane,
      [
        {
          points: [
            [-0.9, -1, 0],
            [0.9, 1, 0],
          ],
        },
      ],
      { direction: [0, 0, -1], snap: 0.15 },
    );
    expect(vertexCount(off.mesh)).toBe(4);
  });

  it('refuses lines that divide nothing', () => {
    const cube = createCube();
    expect(() => knifeCut(cube, [{ points: [[0, 0, 1]] }])).toThrow(/two points/);
    expect(() =>
      knifeCut(cube, [
        {
          points: [
            [0, 0, 1],
            [0, 0, 1],
          ],
        },
      ]),
    ).toThrow(/two points/);
    expect(() =>
      knifeCut(cube, [
        {
          points: [
            [0, 0, 1],
            [0.5, 0, 1],
          ],
        },
      ]),
    ).toThrow(/inside a face/);
    expect(() =>
      knifeCut(
        cube,
        [
          {
            points: [
              [5, 5, 5],
              [6, 5, 5],
            ],
          },
        ],
        { direction: [0, 0, -1] },
      ),
    ).toThrow(/not pass/);
    const again = knifeCut(cube, [
      {
        points: [
          [-1, 0, 1],
          [1, 0, 1],
        ],
      },
    ]);
    const twice = knifeCut(again.mesh, [
      {
        points: [
          [-1, 0, 1],
          [1, 0, 1],
        ],
      },
    ]);
    expect(twice.mesh.faces).toEqual(again.mesh.faces);
  });

  it('finds the line quickly enough to follow the mouse', () => {
    const m = createGrid({ x_subdivisions: 142, y_subdivisions: 142, size: 2 });
    const line = [
      {
        points: [
          [-0.9, -0.8, 0],
          [0.7, 0.9, 0],
          [0.8, -0.7, 0],
        ] as Vec3[],
      },
    ];
    traceKnife(m, line, { eye: [0, 0, 4] });
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      traceKnife(m, line, { eye: [0, 0, 4] });
      best = Math.min(best, performance.now() - t);
    }
    expect(best).toBeLessThan(60);
  });

  it('has the outline of a cutter', () => {
    const lines = outlineOf(createCube(), [0, 0, -1]);
    expect(lines).toHaveLength(1);
    expect(lines[0].cyclic).toBe(true);
    expect(outlineOf(createPlane(), [0, 0, -1])[0].points).toHaveLength(4);
  });
});

describe('connect', () => {
  it('joins corners of a face and vertices far apart', () => {
    const plane = createPlane();
    const two = connectVertices(plane, new Set([plane.faces[0][0], plane.faces[0][2]]));
    expect(two.mesh.faces.map((f) => f.length)).toEqual([3, 3]);
    expect(() => connectVertices(plane, new Set([plane.faces[0][0], plane.faces[0][1]]))).toThrow(
      /neighbours/,
    );
    const grid = withPlainTexture(createGrid({ x_subdivisions: 5, y_subdivisions: 5, size: 2 }));
    const path = connectVertexPath(grid, [0, 35 - 6]);
    expectSound(path.mesh, false);
    expect(textureError(path.mesh)).toBeLessThan(1e-12);
    expect(path.cut).toBeGreaterThan(4);
    const sphere = createUVSphere({ segments: 16, ring_count: 8 });
    const over = connectVertexPath(sphere, [3, 60]);
    expectSound(over.mesh, true);
    expect(() => connectVertexPath(grid, [0, 1])).toThrow(/already/);
  });
});

describe('many cuts', () => {
  it('leaves closed bodies closed after a hundred random cuts', () => {
    const bodies: [string, MeshData][] = [
      ['sphere', createUVSphere({ segments: 16, ring_count: 10 })],
      ['balls', createIcoSphere({ subdivisions: 2 })],
      ['torus', createTorus({ major_segments: 20, minor_segments: 8 })],
      ['cylinder', createCylinder({ vertices: 12 })],
      ['cube', createCube()],
    ];
    for (const [name, body] of bodies) {
      const rnd = seededRandom(7);
      const at = (): Vec3 => [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1];
      let m = withPlainTexture(body);
      const area = totalArea(m);
      let whole = 0;
      for (let i = 0; i < 25; i++) {
        const c = at();
        const r = bisect(m, none, { co: [c[0] * 0.4, c[1] * 0.4, c[2] * 0.2], no: at() });
        whole += r.whole;
        m = r.mesh;
        if (m.faces.length > 1500) m = withPlainTexture(body);
        const n = at();
        const u = at();
        const w = at();
        const pts = [n, u, w].map((p): Vec3 => [p[0] * 3, p[1] * 3, p[2] * 3]);
        try {
          const k = knifeCut(m, [{ points: pts, cyclic: rnd() > 0.5 }], {
            direction: at(),
            through: rnd() > 0.5,
          });
          whole += k.whole;
          m = k.mesh;
        } catch (e) {
          expect((e as Error).message).toMatch(/does not pass|inside a face/);
        }
        expectSound(m, isClosedManifold(body), `${name} after cut ${i}`);
        expect(totalArea(m) / area, `${name} area after cut ${i}`).toBeCloseTo(1, 3);
        expect(textureError(m), `${name} texture after cut ${i}`).toBeLessThan(1e-6);
      }
      expect(whole, name).toBeLessThan(6);
    }
  });
});
