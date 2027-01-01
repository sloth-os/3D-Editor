import { describe, expect, it } from 'vitest';
import { SceneDoc, SceneEvaluator, createCube, createUVSphere, renderSceneSoftware } from '../src';
import type { ProbeFace } from '../src/render/env-light';
import { mirrorField, sampleMirror } from '../src/render/film-mirror';

/*
 * What shiny things mirror in the pictures of the film (render/film-mirror.ts): the reflection probe knows how
 * far away the things it sees are, so a place mirrors what lies in its own mirror direction.
 */

type Vec = [number, number, number];
/** What a probe sees in a direction: how far away (in lengths of the direction) and its colour; or nothing. */
type World = (from: Vec, dir: Vec) => { t: number; rgb: Vec } | null;

const SIDES: [Vec, Vec][] = [
  [
    [1, 0, 0],
    [0, 0, 1],
  ],
  [
    [-1, 0, 0],
    [0, 0, 1],
  ],
  [
    [0, 1, 0],
    [0, 0, 1],
  ],
  [
    [0, -1, 0],
    [0, 0, 1],
  ],
  [
    [0, 0, 1],
    [0, 1, 0],
  ],
  [
    [0, 0, -1],
    [0, 1, 0],
  ],
];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** The six pictures a probe at `at` takes of a world. */
function facesOf(at: Vec, world: World, size = 64): ProbeFace[] {
  return SIDES.map(([forward, up]) => {
    const right = cross(forward, up);
    const color = new Float32Array(size * size * 3);
    const cov = new Float32Array(size * size);
    const inverseDepth = new Float32Array(size * size);
    for (let j = 0; j < size; j++)
      for (let i = 0; i < size; i++) {
        const x = ((i + 0.5) / size) * 2 - 1;
        const y = 1 - ((j + 0.5) / size) * 2;
        const hit = world(at, [0, 1, 2].map((k) => forward[k] + x * right[k] + y * up[k]) as Vec);
        const p = j * size + i;
        if (!hit) continue;
        cov[p] = 1;
        inverseDepth[p] = 1 / hit.t;
        color.set(hit.rgb, p * 3);
      }
    return { size, color, cov, inverseDepth, right, up, forward };
  });
}

const SKY: Vec = [0, 0, 1];
const sky = (_x: number, _y: number, _z: number, out: Float64Array) => out.set(SKY);

/** What a place mirrors in a direction. */
function mirrored(field: ReturnType<typeof mirrorField>, p: Vec, dir: Vec, roughness = 0.05): number[] {
  const l = Math.hypot(...dir);
  const out = new Float64Array(3);
  sampleMirror(field, p[0], p[1], p[2], dir[0] / l, dir[1] / l, dir[2] / l, roughness, out);
  return [...out];
}

/** A room 4 m wide, 12 m long and 3 m high around (0, 0, 1.5); its colour tells the place: red x, green y. */
const HALL: Vec = [2, 6, 1.5];
const hall: World = (from, dir) => {
  let t = Infinity;
  for (let k = 0; k < 3; k++) {
    const c = k === 2 ? 1.5 : 0;
    if (dir[k]) t = Math.min(t, (c + Math.sign(dir[k]) * HALL[k] - from[k]) / dir[k]);
  }
  const at = [0, 1, 2].map((k) => from[k] + t * dir[k]);
  return { t, rgb: [(at[0] + 2) / 4, (at[1] + 6) / 12, 0] };
};

/** A lawn 1.5 m under the probe, and a red hut straight ahead (2 m wide, 2 m high, 3 m away). */
const lawn: World = (from, dir) => {
  const hits: { t: number; rgb: Vec }[] = [];
  if (dir[2] < 0) hits.push({ t: -from[2] / dir[2], rgb: [0, 0.4, 0] });
  if (dir[1] > 0) {
    const t = (3 - from[1]) / dir[1];
    const x = from[0] + t * dir[0];
    const z = from[2] + t * dir[2];
    if (t > 0 && Math.abs(x) < 1 && z > 0 && z < 2) hits.push({ t, rgb: [1, 0, 0] });
  }
  return hits.sort((a, b) => a.t - b.t)[0] ?? null;
};

describe('what a place in a room mirrors', () => {
  const field = mirrorField([0, 0, 1.5], facesOf([0, 0, 1.5], hall), sky);

  it('is the place its own mirror ray meets, not the one the probe sees in that direction', () => {
    // from the floor near the far end across to the wall beside it: the probe sees the middle of that wall there
    for (const y of [-5, -3, 1, 4.5]) {
      const [x, along, blue] = mirrored(field, [-1, y, 0], [1, 0, 0.3]);
      expect(x).toBeCloseTo(1, 1);
      expect(along * 12 - 6).toBeCloseTo(y, 0);
      expect(blue).toBeLessThan(0.02);
    }
    // the end wall, from close by and from afar
    for (const y of [5, 0, -4]) {
      const [x, along] = mirrored(field, [1, y, 0], [0, 1, 0.12]);
      expect(along).toBeGreaterThan(0.95);
      expect(x * 4 - 2).toBeCloseTo(1, 0);
    }
  });

  it('is never the sky while the room is closed', () => {
    for (let i = 0; i < 400; i++) {
      const a = i * 2.4;
      const p: Vec = [1.9 * Math.sin(i), 5.9 * Math.cos(i * 1.7), 0.05 + (i % 29) / 10];
      const dir: Vec = [Math.cos(a), Math.sin(a), Math.sin(i * 0.7)];
      expect(mirrored(field, p, dir, (i % 10) / 10)[2]).toBeLessThan(0.02);
    }
  });

  it('changes smoothly along the floor, up to the corners', () => {
    for (const roughness of [0.05, 0.15, 0.3])
      for (const y of [-2, 3, 5]) {
        let last = mirrored(field, [-1.9, y, 0], [0.6, 1, 0.3], roughness);
        for (let x = -1.898; x < 1.9; x += 0.002) {
          const now = mirrored(field, [x, y, 0], [0.6, 1, 0.3], roughness);
          expect(Math.max(...now.map((v, c) => Math.abs(v - last[c])))).toBeLessThan(0.1);
          last = now;
        }
      }
  });
});

describe('what a place in the open mirrors', () => {
  const field = mirrorField([0, 0, 1.5], facesOf([0, 0, 1.5], lawn), sky);

  it('is the hut from the lawn before it, and the sky from a lake far behind it', () => {
    // a mirror on the lawn before the hut
    expect(mirrored(field, [0, 1.5, 0], [0, 1, 0.5])[0]).toBeGreaterThan(0.8);
    // out on the lake the same direction shows nothing but the sky, though the probe sees the hut there
    for (const y of [40, 300]) {
      const [red, , blue] = mirrored(field, [0, y, -1], [0, 1, 0.15]);
      expect(red).toBeLessThan(0.02);
      expect(blue).toBeGreaterThan(0.95);
    }
    for (const roughness of [0.05, 0.3, 0.6, 0.9])
      expect(mirrored(field, [8, 90, 0], [0.1, 1, 0.3], roughness)[0]).toBeLessThan(0.02);
  });

  it('is the sky far out at sea, also right beside the outline of someone next to the probe', () => {
    // a wall 0.6 m wide and 1.8 m high, 1.2 m ahead of the probe, and the sea a long way below and behind it
    const near: World = (from, dir) => {
      const t = (1.2 - from[1]) / dir[1];
      const x = from[0] + t * dir[0];
      const z = from[2] + t * dir[2];
      if (dir[1] > 0 && Math.abs(x) < 0.3 && Math.abs(z - 1.5) < 0.9) return { t, rgb: [1, 0, 0] };
      return dir[2] < 0 ? { t: -(from[2] + 1) / dir[2], rgb: [0, 0.4, 0] } : null;
    };
    const beside = mirrorField([0, 0, 1.5], facesOf([0, 0, 1.5], near), sky);
    for (const far of [20, 45, 100])
      for (let turn = -0.6; turn <= 0.6; turn += 0.004) {
        const p: Vec = [far * Math.sin(turn), far * Math.cos(turn), -1];
        // (as a camera a little to the side of the probe sees it in still water)
        const dir: Vec = [p[0] + 0.8, p[1] + 0.3, 2.7];
        const [red, green, blue] = mirrored(beside, p, dir, 0.03);
        expect(red, `${far} m away, ${turn.toFixed(3)} rad`).toBeLessThan(0.1);
        expect(blue + green).toBeGreaterThan(0.85);
      }
  });

  it('is the beam over the sea up to the tower that stands before it, and does not break off beside it', () => {
    // a tower 60 m away, and the light it throws: bright air without a distance of its own
    const coast: World = (from, dir) => {
      if (dir[2] < 0) return { t: -from[2] / dir[2], rgb: [0, 0, 0.1] };
      const t = (60 - from[1]) / dir[1];
      const tower = dir[1] > 0 && Math.abs(from[0] + t * dir[0]) < 4 && from[2] + t * dir[2] < 30;
      if (tower) return { t, rgb: [0, 1, 0] };
      const high = Math.atan2(dir[2], Math.hypot(dir[0], dir[1]));
      return dir[1] > 0 && high > 0.1 && high < 0.6 ? { t: Infinity, rgb: [1, 0, 0] } : null;
    };
    const field = mirrorField([0, 0, 2.2], facesOf([0, 0, 2.2], coast), sky);
    for (const roughness of [0.08, 0.15, 0.25]) {
      // from the left up to where the probe sees the tower; its image lies further right from this place
      const reds = Array.from({ length: 141 }, (_, i) => {
        const a = ((i - 140) / 4) * (Math.PI / 180);
        return mirrored(field, [-6, 14, 0], [Math.sin(a), Math.cos(a), 0.35], roughness)[0];
      });
      expect(Math.max(...reds.slice(1).map((red, i) => Math.abs(red - reds[i])))).toBeLessThan(0.2);
      for (const red of reds.slice(0, 100)) expect(red).toBeGreaterThan(0.75);
    }
  });

  it('does not change suddenly at the outlines of the hut', () => {
    for (const roughness of [0.1, 0.25, 0.5]) {
      let last = mirrored(field, [-3, 1, 0], [0, 1, 0.5], roughness);
      let most = 0;
      for (let x = -2.998; x < 3; x += 0.002) {
        const now = mirrored(field, [x, 1, 0], [0, 1, 0.5], roughness);
        most = Math.max(most, Math.abs(now[0] - last[0]));
        last = now;
      }
      expect(most).toBeLessThan(0.12);
    }
  });
});

describe('what a place outside of a room mirrors', () => {
  /** A room 5 × 5 × 3 m with windows on all sides from 0.8 to 2.3 m, high above the sea, and a lamp in it. */
  const LAMP: Vec = [1.7, 0.3, 1.1];
  const GLARE: Vec = [40, 20, 6];
  const DROP = 20;
  const tower: World = (from, dir) => {
    const hits: { t: number; rgb: Vec }[] = [];
    for (let k = 0; k < 3; k++) {
      if (!dir[k]) continue;
      const wall = k === 2 ? (dir[k] > 0 ? 3 : 0) : Math.sign(dir[k]) * 2.5;
      const t = (wall - from[k]) / dir[k];
      const at = [0, 1, 2].map((c) => from[c] + t * dir[c]);
      const inside = at.every((x, c) => c === k || (c === 2 ? x >= 0 && x <= 3 : Math.abs(x) <= 2.5));
      if (!inside || (k < 2 && at[2] > 0.8 && at[2] < 2.3 && Math.abs(at[1 - k]) % 1.2 > 0.05)) continue;
      // lit by the lamp, the more the nearer
      const near = 0.3 / (0.02 + (at[0] - LAMP[0]) ** 2 + (at[1] - LAMP[1]) ** 2 + (at[2] - LAMP[2]) ** 2);
      hits.push({ t, rgb: [near, near * 0.5, 0] });
    }
    const box = [0, 1, 2].map((k) => [
      (LAMP[k] - 0.06 - from[k]) / dir[k],
      (LAMP[k] + 0.06 - from[k]) / dir[k],
    ]);
    const enter = Math.max(...box.map((e) => Math.min(...e)));
    if (enter > 0 && enter < Math.min(...box.map((e) => Math.max(...e)))) hits.push({ t: enter, rgb: GLARE });
    if (dir[2] < 0) hits.push({ t: -(from[2] + DROP) / dir[2], rgb: [0, 0.05, 0.1] });
    return hits.sort((a, b) => a.t - b.t)[0] ?? null;
  };
  const eye: Vec = [0.6, -0.4, 1.5];
  // close to the lamp, as when the camera looks at it
  const field = mirrorField([1.55, 0.2, 1.15], facesOf([1.55, 0.2, 1.15], tower), sky);

  it('is the sky for the sea under the windows, wherever one looks, and none of the lamp in the room', () => {
    for (const far of [70, 160, 900])
      for (let turn = 0; turn < 2 * Math.PI; turn += 0.01)
        for (const roughness of [0.05, 0.15, 0.35, 0.9]) {
          const p: Vec = [far * Math.cos(turn), far * Math.sin(turn), -DROP];
          const dir: Vec = [p[0] - eye[0], p[1] - eye[1], eye[2] + DROP];
          const [red, green, blue] = mirrored(field, p, dir, roughness);
          const where = `${far} m away, ${turn.toFixed(2)} rad, roughness ${roughness}`;
          expect(red, where).toBeLessThan(0.03);
          // (the flatter one looks and the duller the surface, the more of the dark sea around it, up to half)
          expect(blue + green, where).toBeGreaterThan(far < 100 && roughness < 0.1 ? 0.95 : 0.55);
        }
  });

  it('does not lay the glare next to the lamp over the far side of the room', () => {
    for (const roughness of [0.6, 0.8, 1])
      for (const p of [
        [-2.4, 0, 1],
        [-1, -2.4, 0.5],
        [-1, 1, 0.01],
      ] as Vec[]) {
        const [red] = mirrored(field, p, [1, 0.2, 0.3], roughness);
        // (the walls there: 0.3 / 17 to 0.3 / 2)
        expect(red).toBeLessThan(0.3);
      }
    // but right beside it the lamp shows
    expect(mirrored(field, [1.6, 0.05, 1.1], [0.35, 1, 0], 0.4)[0]).toBeGreaterThan(5);
  });
});

describe('pictures of the film', () => {
  const W = 160;
  const H = 90;
  type Color = [number, number, number];
  const mat = (rgb: Color, more = {}) => ({
    base_color: [...rgb, 1] as [number, number, number, number],
    roughness: 0.9,
    ...more,
  });
  const box = (doc: SceneDoc, scale: Vec, location: Vec, m: ReturnType<typeof mat>) =>
    doc.addObject({
      type: 'MESH',
      name: 'Box',
      data: doc.addMesh('Box', createCube({ size: 1 })),
      location,
      scale,
      material_slots: [doc.addMaterial(m)],
    });
  const lamp = (doc: SceneDoc, location: Vec, energy: number) =>
    doc.addObject({
      type: 'LIGHT',
      name: 'Lamp',
      data: doc.addLight({ type: 'POINT', energy, shadow_soft_size: 0.1 }),
      location,
    });
  const picture = (doc: SceneDoc, position: Vec, target: Vec, film = true) =>
    renderSceneSoftware(doc, {
      width: W,
      height: H,
      view: { position, target, fovY: 0.8 },
      evaluator: new SceneEvaluator(doc),
      engine: 'RASTER',
      samples: 1,
      shadows: 'scene',
      resolve: 'tonemap',
      ...(film && { filmLight: 'draft' as const }),
    }).data;
  /** Mean colour of a part of a picture, in shares of its sides. */
  const mean = (data: ArrayLike<number>, x0: number, y0: number, x1: number, y1: number) => {
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = Math.round(y0 * H); y < y1 * H; y++)
      for (let x = Math.round(x0 * W); x < x1 * W; x++, n++)
        for (let c = 0; c < 3; c++) sum[c] += data[(y * W + x) * 4 + c];
    return sum.map((v) => v / n);
  };

  it('do not show a lit red wall in the lake behind it', () => {
    const doc = SceneDoc.create({ empty: true });
    doc.updateWorld({ environment: 'NONE', color: [0.04, 0.07, 0.16], strength: 1 });
    box(doc, [400, 400, 0.1], [0, 203, -0.45], mat([0.02, 0.05, 0.08], { roughness: 0.1 }));
    box(doc, [30, 10, 0.6], [0, -2, -0.3], mat([0.2, 0.3, 0.12]));
    box(doc, [2, 1.5, 2.4], [0, 0, 1.2], mat([0.8, 0.08, 0.05]));
    lamp(doc, [0, -2, 2.4], 120);
    const lake = (film: boolean) =>
      mean(picture(doc, [0, -6, 1.7], [0, 0, 1.3], film), 0.02, 0.5, 0.25, 0.58);
    const [red, , blue] = lake(true);
    expect(blue).toBeGreaterThan(red * 1.5);
    // (a picture that is not of the film keeps the plain probe)
    const plain = lake(false);
    expect(plain[0]).toBeGreaterThan(plain[2]);
  });

  /** A polished floor between two walls, with a ball on it. */
  function gallery(ball: Vec, metallic = 0) {
    const doc = SceneDoc.create({ empty: true });
    doc.updateWorld({ environment: 'NONE', color: [0, 0, 0], strength: 1 });
    box(doc, [14, 30, 0.1], [0, 6, -0.05], mat([0.12, 0.1, 0.09], { roughness: 0.15 }));
    box(doc, [14, 0.1, 4], [0, 21, 2], mat([0.7, 0.6, 0.4]));
    box(doc, [14, 0.1, 4], [0, -9, 2], mat([0.3, 0.3, 0.7]));
    box(doc, [0.1, 30, 4], [7, 6, 2], mat([0.7, 0.05, 0.05]));
    box(doc, [0.1, 30, 4], [-7, 6, 2], mat([0.05, 0.6, 0.05]));
    box(doc, [14, 30, 0.1], [0, 6, 4.05], mat([0.6, 0.6, 0.6]));
    lamp(doc, [-2, 4, 3.4], 350);
    lamp(doc, [2, 12, 3.4], 350);
    doc.addObject({
      type: 'MESH',
      name: 'Ball',
      data: doc.addMesh('Ball', createUVSphere({ segments: 32, ring_count: 16, radius: 0.5 })),
      location: ball,
      material_slots: [doc.addMaterial(mat([0.9, 0.9, 0.9], { metallic, roughness: 0.05 }))],
    });
    return doc;
  }

  it('keep their reflections while something passes through the middle', () => {
    const at = (x: number) => picture(gallery([x, 1, 0.5]), [0.3, -5, 1.6], [0.2, 1, 0.75]);
    const [before, during] = [at(-1.4), at(0.2)];
    let sum = 0;
    let n = 0;
    for (let y = Math.round(H * 0.8); y < H; y++)
      for (let x = 0; x < W * 4; x++, n++) sum += Math.abs(during[y * W * 4 + x] - before[y * W * 4 + x]);
    expect(sum / n).toBeLessThan(1);
  });

  it('show the walls in a chrome ball as bright as they are, one on each side', () => {
    const data = picture(gallery([0, 1, 1], 1), [0, -2, 1], [0, 1, 1]);
    const [left, right] = [mean(data, 0.405, 0.45, 0.43, 0.55), mean(data, 0.57, 0.45, 0.595, 0.55)];
    expect(left[1]).toBeGreaterThan(left[0] * 1.5);
    expect(right[0]).toBeGreaterThan(right[1] * 1.5);
  });
});
