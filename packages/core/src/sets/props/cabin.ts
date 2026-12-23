import type { Vec3 } from '../../math/types';
import { addBox, addTube, smoothstep } from '../../generate/builder';
import { Rng } from '../../generate/random';
import { Shape, addBeam, addBevelBox, offset } from '../shape';
import {
  BUILDING_SLOTS,
  S,
  addChimney,
  addDoor,
  addFacade,
  addGableRoof,
  addLantern,
  addStoneCourses,
  addWindow,
  addWoodpile,
  type Opening,
} from './building';
import { flag, metres, prop, seed, share, type SetPropDef } from './define';

/*
 * Log cabin: crossed logs on a stone footing, the gable with its porch to the front, a shingle roof and
 * a stone chimney at the side.
 */

export interface CabinOptions {
  width: number;
  depth: number;
  /** Depth of the porch before the front wall (m). */
  porch: number;
  snow: number;
  age: number;
  lit: boolean;
  seed: number;
}

const LOG = 0.25;

export function buildCabin(o: CabinOptions): Shape {
  const rng = new Rng(o.seed, 0x6361);
  const b = new Shape();
  const W = o.width;
  const D = o.depth;
  const base = 0.42;
  const rows = 9;
  const H = base + rows * LOG;
  const pitch = 0.72;
  const profile = { kind: 'LOGS', row: LOG } as const;
  const ridge = H + (W / 2) * Math.tan(pitch);
  const yb = o.porch / 2; // the body stands back so that house and porch are centred together
  const wall = (L: number, at: Vec3, yaw: number, openings: Opening[], top?: (x: number) => number): void => {
    const start = b.vertexCount;
    addFacade(b, {
      x0: -L / 2,
      x1: L / 2,
      z0: 0,
      z1: top ? ridge - base : H - base,
      openings,
      reveal: 0.16,
      mat: S.wall,
      revealMat: S.trim,
      profile,
      rng: rng.fork(yaw * 10 + 1),
      foot: 0.7,
      top,
    });
    b.place(start, at, yaw);
  };
  const doorX = W * 0.2;
  const door: Opening = { x: doorX, z: 0, w: 0.96, h: 2.02 };
  const win: Opening = { x: -W * 0.2, z: 0.72, w: 1.25, h: 1.05 };
  const side: Opening = { x: 0, z: 0.75, w: 1.05, h: 1 };
  const hearth = rng.chance(0.5) ? 1 : -1;
  const gable = (x: number) => H - base + (W / 2 - Math.abs(x)) * Math.tan(pitch) + 0.02;
  // the footing
  addStoneCourses(b, {
    half: [W / 2 + 0.08, D / 2 + 0.08],
    z0: -0.25,
    z1: base,
    row: 0.33,
    rng: rng.fork(2),
    jut: 0.05,
    block: 0.6,
  });
  offset(b, 0, [0, yb, 0]);
  b.paint(0, (p) => 0.62 + 0.38 * smoothstep(-0.1, 0.4, p[2]));
  const body = b.vertexCount;
  wall(W, [0, -D / 2, base], 0, [door, win], gable);
  wall(W, [0, D / 2, base], Math.PI, [], gable);
  for (const sx of [-1, 1]) wall(D, [(sx * W) / 2, 0, base], (sx * Math.PI) / 2, sx === hearth ? [] : [side]);
  // the crossed ends of the logs at the corners, every other row higher
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (let r = 0; r < rows; r++) {
        const s = rng.range(0.78, 1);
        for (const along of [0, 1]) {
          const z = base + (r + 0.5) * LOG + (along ? LOG * 0.02 : 0);
          // the upper logs end before they would come out through the roof
          const room = along ? 1 : (H - z - LOG * 0.5) / Math.tan(pitch) - 0.05;
          const out = Math.max(0.02, Math.min(0.2 + rng.range(0, 0.07), room));
          const x = (sx * W) / 2;
          const y = (sy * D) / 2;
          const from: Vec3 = along ? [x, y - sy * 0.14, z] : [x - sx * 0.14, y, z];
          const to: Vec3 = along ? [x, y + sy * out, z] : [x + sx * out, y, z];
          b.tint(s);
          addTube(b, [from, to], LOG * 0.47, 8, { mat: S.wall, capMat: S.cut, smooth: true });
        }
      }
  b.tint(1);
  const unit = (at: Vec3, yaw: number, f: () => void) => {
    const start = b.vertexCount;
    f();
    b.place(start, at, yaw);
  };
  unit([win.x, -D / 2 - 0.05, base + win.z], 0, () =>
    addWindow(b, {
      w: win.w,
      h: win.h,
      lit: o.lit,
      panes: [3, 2],
      recess: 0.16,
      shutters: false,
      curtains: true,
      snow: o.snow > 0,
      rng,
      detail: 0,
    }),
  );
  unit([door.x, -D / 2 - 0.05, base], 0, () =>
    addDoor(b, { w: door.w, h: door.h, style: 'PLANK', lit: o.lit, recess: 0.16, rng, detail: 0 }),
  );
  unit([-hearth * (W / 2 + 0.05), 0, base + side.z], (-hearth * Math.PI) / 2, () =>
    addWindow(b, {
      w: side.w,
      h: side.h,
      lit: o.lit,
      panes: [2, 2],
      recess: 0.16,
      shutters: true,
      flowers: o.snow <= 0,
      snow: o.snow > 0,
      rng,
      detail: 0,
    }),
  );
  // a small light under the gable
  unit([0, -D / 2 - 0.07, H + 0.42], 0, () => {
    addWindow(b, { w: 0.62, h: 0.6, lit: o.lit, panes: [2, 2], recess: 0.03, casing: 0.08, rng, detail: 0 });
  });
  offset(b, body, [0, yb, 0]);
  // ------------------------------------------------ porch
  const y0 = -D / 2 + yb - o.porch;
  const y1 = -D / 2 + yb;
  const n = Math.round(W / 0.19);
  for (let i = 0; i < n; i++) {
    b.tint(rng.range(0.74, 1));
    addBox(
      b,
      [-W / 2 + (W * i) / n + 0.005, y0 - 0.05 - 0.02 * rng.next(), base - 0.07],
      [-W / 2 + (W * (i + 1)) / n - 0.005, y1, base],
      { mat: S.plank },
    );
  }
  b.tint(0.5);
  addBox(b, [-W / 2 + 0.06, y0 + 0.02, 0.02], [W / 2 - 0.06, y0 + 0.06, base - 0.07], { mat: S.timber });
  addBox(b, [-W / 2 + 0.06, y0 + 0.02, 0.02], [-W / 2 + 0.1, y1, base - 0.07], { mat: S.timber });
  addBox(b, [W / 2 - 0.1, y0 + 0.02, 0.02], [W / 2 - 0.06, y1, base - 0.07], { mat: S.timber });
  b.tint(1);
  // posts carry a beam under the roof; the roof runs out over them
  const postAt = [-W / 2 + 0.14, -0.35, W / 2 - 0.14];
  const beamZ = H - 0.16;
  for (const x of postAt) {
    b.tint(rng.range(0.85, 1));
    const st = b.vertexCount;
    addTube(
      b,
      [
        [x, y0 + 0.14, base],
        [x, y0 + 0.14, beamZ],
      ],
      0.085,
      8,
      { mat: S.timber, smooth: true, caps: false },
    );
    b.ground(st, 0.7, base, base + 0.6);
    for (const s of [-1, 1])
      if (Math.abs(x + s * 0.5) < W / 2 - 0.1)
        addBeam(b, [x, y0 + 0.14, beamZ - 0.52], [x + s * 0.44, y0 + 0.14, beamZ - 0.02], 0.08, 0.08, {
          mat: S.timber,
        });
  }
  addTube(
    b,
    [
      [-W / 2 - 0.02, y0 + 0.14, beamZ + 0.02],
      [W / 2 + 0.02, y0 + 0.14, beamZ + 0.02],
    ],
    0.1,
    8,
    { mat: S.timber, capMat: S.cut, smooth: true },
  );
  for (const x of [-W / 2 + 0.1, W / 2 - 0.1])
    addTube(
      b,
      [
        [x, y0 - 0.12, H - 0.08],
        [x, y1 + 0.1, H - 0.08],
      ],
      0.085,
      8,
      { mat: S.timber, capMat: S.cut, smooth: true },
    );
  // railing on both sides of the steps
  const rail = (xa: number, xb: number) => {
    b.tint(0.95);
    addBeam(b, [xa, y0 + 0.14, base + 0.82], [xb, y0 + 0.14, base + 0.82], 0.08, 0.06, { mat: S.timber });
    addBeam(b, [xa, y0 + 0.14, base + 0.14], [xb, y0 + 0.14, base + 0.14], 0.06, 0.05, { mat: S.timber });
    const k = Math.max(1, Math.round(Math.abs(xb - xa) / 0.2));
    for (let i = 1; i < k; i++) {
      const x = xa + ((xb - xa) * i) / k;
      b.tint(rng.range(0.8, 1));
      addBox(b, [x - 0.02, y0 + 0.12, base + 0.14], [x + 0.02, y0 + 0.16, base + 0.8], { mat: S.timber });
    }
  };
  rail(postAt[0], postAt[1]);
  // steps before the door
  for (let i = 0; i < 2; i++) {
    b.tint(0.88 + 0.08 * i);
    const z = (base * (i + 1)) / 3;
    addBevelBox(
      b,
      [doorX - 0.66, y0 - 0.32 * (2 - i) - 0.04, i === 0 ? -0.1 : z - 0.1],
      [doorX + 0.66, y0 - 0.32 * (1 - i) + 0.02, z],
      0.012,
      { mat: S.plank },
    );
  }
  addLantern(b, [doorX + 0.74, y1 - 0.09, base + 1.72], 1.1);
  addWoodpile(b, [-W / 2 + 0.9, y1 - 0.42, base], { length: 1.25, height: 0.62, rng: rng.fork(5) });
  // a bench under the window
  b.tint(0.95);
  addBevelBox(b, [win.x + 0.05, y1 - 0.52, base + 0.4], [win.x + 1.3, y1 - 0.16, base + 0.46], 0.012, {
    mat: S.plank,
  });
  for (const x of [win.x + 0.18, win.x + 1.14])
    addBox(b, [x, y1 - 0.48, base], [x + 0.07, y1 - 0.2, base + 0.4], { mat: S.timber });
  // ------------------------------------------------ roof: the ridge runs to the front
  const roof = b.vertexCount;
  const len = D + o.porch + 0.95;
  addGableRoof(b, {
    length: len,
    half: W / 2,
    eaves: 0.5,
    z: H,
    pitch,
    style: 'SHINGLE',
    age: o.age,
    snow: o.snow,
    rng: rng.fork(7),
    detail: 0,
  });
  // rafters under the overhang
  const tan = Math.tan(pitch);
  for (const side of [-1, 1])
    for (let i = 0; i <= 8; i++) {
      const x = -len / 2 + 0.14 + ((len - 0.28) * i) / 8;
      b.tint(0.78);
      addBeam(
        b,
        [x, side * (W / 2 + 0.42), H - 0.42 * tan - 0.12],
        [x, side * 0.06, ridge - 0.16],
        0.075,
        0.1,
        { mat: S.timber },
      );
    }
  b.place(roof, [0, 0, 0], Math.PI / 2);
  // ------------------------------------------------ chimney at the side without a window
  const stack = b.vertexCount;
  addStoneCourses(b, {
    half: [0.42, 0.62],
    z0: -0.2,
    z1: H - 0.35,
    row: 0.26,
    rng: rng.fork(9),
    jut: 0.06,
    block: 0.46,
    taper: 0.12,
  });
  b.tint(0.7);
  addBox(b, [-0.36, -0.55, -0.2], [0.36, 0.55, H - 0.36], { mat: S.stone });
  addChimney(b, [0, 0, H - 0.4], {
    half: [0.32, 0.38],
    top: ridge + 0.55,
    rng: rng.fork(11),
    snow: o.snow,
    detail: 0,
  });
  offset(b, stack, [hearth * (W / 2 + 0.3), yb + D * 0.12, 0]);
  return b;
}

/** Slots of a cabin: the building's, with logs for walls and shingles on the roof. */
export const CABIN_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'cabin',
    name: 'Log Cabin',
    category: 'BUILDINGS',
    description:
      'Cabin of crossed logs on a stone footing, a porch with railing, bench and woodpile, shingle roof, stone chimney',
    params: {
      width: metres(4, 9, 5.6, 'Width of the front'),
      depth: metres(3, 10, 4.4, 'Depth without the porch'),
      porch: metres(1, 3, 1.5, 'Depth of the porch'),
      snow: share(0, 'Snow on the roof'),
      age: share(0.4, 'How worn it is'),
      lit: flag(true, 'Light in the windows'),
      seed: seed(),
    },
    slots: BUILDING_SLOTS.map((t) =>
      t === 'plaster' ? 'log' : t === 'roof' ? 'shingle' : t === 'trim' ? 'wood_c' : t,
    ),
    crease: 0.6,
    build: buildCabin,
  }),
];
