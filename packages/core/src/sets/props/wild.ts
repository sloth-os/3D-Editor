import type { Vec2, Vec3 } from '../../math/types';
import { addIcoSphere, addLathe, addPrism, addTube, smoothstep } from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { Rng } from '../../generate/random';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc } from '../shape';
import { setFlame } from './castle';
import { choice, count, flag, metres, prop, seed, share, type SetPropDef } from './define';

/*
 * What stands in deserts and in the snow, in caves and on the floor of the sea.
 */

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- desert

/** A ribbed stem along a path, thinner at its round end. */
function ribbed(b: Shape, path: readonly Vec3[], r: number, ribs: number, mat: number): void {
  const n = ribs * 2;
  const rings: number[][] = [];
  const k = path.length;
  for (let i = 0; i < k; i++) {
    const p = path[i];
    const a = path[Math.max(0, i - 1)];
    const c = path[Math.min(k - 1, i + 1)];
    const d: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const l = Math.hypot(...d) || 1;
    const up: Vec3 = [d[0] / l, d[1] / l, d[2] / l];
    // two directions across the stem
    const side: Vec3 = Math.abs(up[2]) > 0.95 ? [1, 0, 0] : [up[1], -up[0], 0];
    const sl = Math.hypot(...side) || 1;
    const u: Vec3 = [side[0] / sl, side[1] / sl, side[2] / sl];
    const v: Vec3 = [up[1] * u[2] - up[2] * u[1], up[2] * u[0] - up[0] * u[2], up[0] * u[1] - up[1] * u[0]];
    const t = i / (k - 1);
    const q =
      r *
      (i === k - 1
        ? 0.32
        : i === k - 2
          ? 0.82
          : 0.86 + 0.14 * Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5));
    const ring: number[] = [];
    for (let j = 0; j < n; j++) {
      const e = (j / n) * TAU;
      const g = q * (j % 2 ? 0.8 : 1);
      b.tint(j % 2 ? 0.66 : 1);
      ring.push(
        b.vert([
          p[0] + (u[0] * Math.cos(e) + v[0] * Math.sin(e)) * g,
          p[1] + (u[1] * Math.cos(e) + v[1] * Math.sin(e)) * g,
          p[2] + (u[2] * Math.cos(e) + v[2] * Math.sin(e)) * g,
        ]),
      );
    }
    rings.push(ring);
  }
  b.tint(1);
  for (let i = 0; i + 1 < k; i++)
    for (let j = 0; j < n; j++)
      b.face([rings[i][j], rings[i][(j + 1) % n], rings[i + 1][(j + 1) % n], rings[i + 1][j]], mat, true);
  const tip = b.vert(path[k - 1]);
  for (let j = 0; j < n; j++) b.face([rings[k - 1][j], rings[k - 1][(j + 1) % n], tip], mat, true);
}

function buildCactus(o: {
  form: 'TALL' | 'BARREL' | 'PADS';
  height: number;
  arms: number;
  flowers: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6361);
  const [skin, flower] = [0, 1];
  const H = o.height;
  const bloom = (p: Vec3, s: number) => {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      b.face(
        [
          b.vert(p),
          b.vert([p[0] + Math.cos(a - 0.4) * s, p[1] + Math.sin(a - 0.4) * s, p[2] + s * 0.7]),
          b.vert([p[0] + Math.cos(a) * s * 1.5, p[1] + Math.sin(a) * s * 1.5, p[2] + s * 1.1]),
          b.vert([p[0] + Math.cos(a + 0.4) * s, p[1] + Math.sin(a + 0.4) * s, p[2] + s * 0.7]),
        ],
        flower,
        false,
      );
    }
  };
  if (o.form === 'TALL') {
    const r = H * 0.075;
    const stem = Array.from({ length: 9 }, (_, i): Vec3 => [
      Math.sin(i * 0.5) * H * 0.006,
      0,
      (H * i) / 8.3 - (i === 0 ? 0.05 : 0),
    ]);
    ribbed(b, [...stem, [0, 0, H]], r, 8, skin);
    for (let i = 0; i < o.arms; i++) {
      const a = (i % 2 ? Math.PI : 0) + rng.spread(0.55) + (i > 1 ? Math.PI / 2 : 0);
      const z = H * rng.range(0.32, 0.56);
      const out = r * 1.6 + H * rng.range(0.07, 0.11);
      const top = z + H * rng.range(0.2, 0.36);
      const c: Vec2 = [Math.cos(a), Math.sin(a)];
      const at = (d: number, h: number): Vec3 => [c[0] * d, c[1] * d, h];
      ribbed(
        b,
        [
          at(r * 0.5, z),
          at(out * 0.7, z + r * 0.1),
          at(out * 0.95, z + r * 0.75),
          at(out, z + r * 1.9),
          at(out, (z + top) / 2 + r),
          at(out, top - r * 0.4),
          at(out, top),
        ],
        r * 0.7,
        7,
        skin,
      );
      if (o.flowers) bloom(at(out, top), r * 0.28);
    }
    if (o.flowers)
      for (let i = 0; i < 3; i++)
        bloom([Math.cos(i * 2.1) * r * 0.4, Math.sin(i * 2.1) * r * 0.4, H - r * 0.1], r * 0.32);
  } else if (o.form === 'BARREL') {
    const n = 28;
    const R = H * 0.55;
    const rings = [0.02, 0.18, 0.4, 0.62, 0.82, 0.95, 1];
    const base: number[] = [];
    for (const t of rings) {
      const w = R * Math.sqrt(Math.max(0.02, 1 - (t * 1.9 - 0.9) ** 2 * 0.98));
      for (let j = 0; j < n; j++) {
        const a = (j / n) * TAU;
        b.tint(j % 2 ? 0.62 : 1);
        base.push(
          b.vert([Math.cos(a) * w * (j % 2 ? 0.86 : 1), Math.sin(a) * w * (j % 2 ? 0.86 : 1), H * t]),
        );
      }
    }
    b.tint(1);
    for (let i = 0; i + 1 < rings.length; i++)
      for (let j = 0; j < n; j++)
        b.face(
          [
            base[i * n + j],
            base[i * n + ((j + 1) % n)],
            base[(i + 1) * n + ((j + 1) % n)],
            base[(i + 1) * n + j],
          ],
          skin,
          true,
        );
    if (o.flowers)
      for (let i = 0; i < 5; i++)
        bloom([Math.cos(i * 1.26) * R * 0.22, Math.sin(i * 1.26) * R * 0.22, H * 0.98], H * 0.09);
  } else {
    // flat pads that grow from each other
    const pad = (p: Vec3, a: number, lean: number, s: number, deep: number): void => {
      const st = b.vertexCount;
      b.tint(rng.range(0.82, 1));
      addIcoSphere(b, [0, 0, s * 0.52], [s * 0.36, s * 0.09, s * 0.56], 2, { mat: skin, smooth: true });
      b.tint(1);
      const [ca, sa, cl, sl] = [Math.cos(a), Math.sin(a), Math.cos(lean), Math.sin(lean)];
      // lean about Y, then turned about Z
      b.move(st, [ca * cl, sa * cl, -sl, 0, -sa, ca, 0, 0, ca * sl, sa * sl, cl, 0, p[0], p[1], p[2], 1]);
      const top: Vec3 = [p[0] + ca * sl * s, p[1] + sa * sl * s, p[2] + cl * s];
      if (deep > 0)
        for (let i = 0; i < 2; i++)
          pad(
            [
              top[0] + ca * cl * (i ? 0.13 : -0.13) * s,
              top[1] + sa * cl * (i ? 0.13 : -0.13) * s,
              top[2] - s * 0.1,
            ],
            a + rng.spread(0.9),
            lean * 0.5 + (i ? 0.55 : -0.55) + rng.spread(0.2),
            s * rng.range(0.66, 0.8),
            deep - 1,
          );
      else if (o.flowers && rng.chance(0.6)) bloom(top, s * 0.1);
    };
    for (let i = 0; i < 3; i++)
      pad(
        [Math.cos(i * 2.1) * H * 0.1, Math.sin(i * 2.1) * H * 0.1, -0.03],
        i * 2.1 + rng.spread(0.4),
        0.25,
        H * 0.42,
        2,
      );
  }
  b.ground(0, 0.7, 0, H * 0.3);
  return b;
}

/** Rock in layers: a table mountain, a tower or an arch of it. */
function buildButte(o: {
  width: number;
  depth: number;
  height: number;
  form: 'TABLE' | 'TOWER' | 'ARCH';
  detail: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6275);
  const noise = new GradientNoise(o.seed * 131 + 9);
  const [red, pale, dark] = [0, 1, 2];
  const H = o.height;
  const bands = Array.from({ length: 24 }, () => rng.next());
  const layer = (t: number): number => {
    const v = bands[Math.floor(Math.max(0, Math.min(0.999, t)) * 15)];
    return v < 0.24 ? pale : v > 0.82 ? dark : red;
  };
  const body = (cx: number, rx: number, ry: number, h: number, salt: number, talus: number) => {
    const n = o.detail ? 24 : 44;
    const m = o.detail ? 10 : 20;
    const base = b.vertexCount;
    for (let j = 0; j <= m; j++) {
      const t = j / m;
      // a slope of rubble at its foot, then steps of hard and soft rock
      const foot = talus * smoothstep(0.34, 0, t) ** 1.4;
      const ledge = 0.045 * ((Math.floor(t * 7) * 37) % 5) * 0.4;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        const crack = noise.fractal(c * 2.2 + salt, s * 2.2, t * 0.5, { octaves: 3 });
        const fine = Math.abs(noise.noise3(c * 7 + salt, s * 7, t * 0.8));
        const q = 1 + foot + 0.34 * crack - 0.1 * fine * (1 - foot) - ledge - 0.1 * t;
        const k = Math.pow(Math.abs(c), 0.75) * Math.sign(c);
        const l = Math.pow(Math.abs(s), 0.75) * Math.sign(s);
        b.tint(0.7 + 0.3 * smoothstep(-0.3, 0.35, crack - 0.35 * fine));
        b.vert([
          cx + k * rx * q,
          l * ry * q,
          h * t * (1 + (j === m ? 0.03 * noise.noise3(c * 3, s * 3, 9 + salt) : 0)),
        ]);
      }
    }
    for (let j = 0; j < m; j++)
      for (let i = 0; i < n; i++) {
        const [a, c] = [base + j * n + i, base + j * n + ((i + 1) % n)];
        b.face([a, c, c + n, a + n], j / m < 0.18 && talus > 0.2 ? red : layer((j + 0.5) / m), false);
      }
    b.tint(0.98);
    b.face(
      Array.from({ length: n }, (_, i) => base + m * n + i),
      pale,
      false,
    );
    b.tint(1);
  };
  if (o.form === 'TABLE') body(0, o.width / 2, o.depth / 2, H, 1, 0.75);
  else if (o.form === 'TOWER') {
    body(0, o.width * 0.3, o.depth * 0.3, H, 3, 0.9);
    addIcoSphere(b, [0, 0, H * 1.02], [o.width * 0.32, o.depth * 0.3, H * 0.09], 2, {
      mat: pale,
      smooth: false,
      displace: (d) => 1 + 0.2 * noise.noise3(d[0] * 2, d[1] * 2, d[2] * 2),
    });
  } else {
    // a span between two feet
    const w = o.width / 2;
    const n = o.detail ? 12 : 22;
    const m = o.detail ? 9 : 14;
    const base = b.vertexCount;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const a = Math.PI * (1 - t);
      const c: Vec3 = [Math.cos(a) * w * 0.8, 0, Math.sin(a) * H * 0.78];
      const thick =
        o.depth * (0.36 + 0.3 * Math.abs(Math.cos(a)) ** 2) * (1 + 0.25 * noise.noise3(t * 4, 1, 2));
      for (let j = 0; j < m; j++) {
        const e = (j / m) * TAU;
        const g = 1 + 0.32 * noise.fractal(t * 5 + 3, Math.cos(e) * 1.2, Math.sin(e) * 1.2, { octaves: 3 });
        const out = Math.cos(e) * thick * g;
        const p: Vec3 = [c[0] + Math.cos(a) * out, Math.sin(e) * thick * g * 0.95, c[2] + Math.sin(a) * out];
        b.tint(
          0.72 +
            0.28 * smoothstep(-0.9, 0.7, Math.cos(e) * Math.sin(a) + 0.35 * noise.noise3(p[0], p[1], p[2])),
        );
        b.vert([p[0], p[1], Math.max(-0.4, p[2])]);
      }
    }
    for (let i = 0; i < n; i++)
      for (let j = 0; j < m; j++) {
        const q = [
          base + i * m + j,
          base + i * m + ((j + 1) % m),
          base + (i + 1) * m + ((j + 1) % m),
          base + (i + 1) * m + j,
        ];
        const z = q.reduce((s, v) => s + b.position(v)[2], 0) / 4;
        b.face(q, layer(z / H), false);
      }
    b.tint(1);
    for (const q of [-1, 1]) body(q * w * 0.92, o.depth * 0.5, o.depth * 0.55, H * 0.2, 5 + q, 0.8);
  }
  b.ground(0, 0.82, 0, H * 0.2);
  return b;
}

function buildBones(o: { size: number; form: 'SKULL' | 'RIBS'; seed: number }): Shape {
  const b = new Shape();
  const [bone, dark] = [0, 1];
  const S = o.size;
  if (o.form === 'RIBS') {
    const n = 8;
    addTube(
      b,
      Array.from({ length: 10 }, (_, i): Vec3 => [
        0,
        (i / 9 - 0.5) * S,
        S * (0.33 + 0.05 * Math.sin(i * 0.5)),
      ]),
      (i) => S * (0.028 - 0.0018 * i),
      6,
      { mat: bone, smooth: true },
    );
    for (let i = 0; i < n; i++) {
      const y = (i / (n - 1) - 0.55) * S * 0.72;
      const k = 0.45 + 0.55 * Math.sin(((i + 1.4) / (n + 1.5)) * Math.PI);
      const gone = i === 1 || i === 5;
      for (const q of [-1, 1]) {
        if (gone && q > 0) continue;
        b.tint(0.85 + (0.15 * ((i * 3) % 4)) / 3);
        addTube(
          b,
          arc(0, 0.36, 0.34 * k, Math.PI / 2, -0.5, 7, 0.36).map(([x, z]): Vec3 => [
            q * x * S,
            y + 0.34 * S * x * x,
            Math.max(-0.02, z - 0.02) * S,
          ]),
          (j) => S * (0.018 - 0.0014 * j),
          5,
          { mat: bone, smooth: true },
        );
      }
    }
    b.tint(1);
    return b;
  }
  addIcoSphere(b, [0, 0.05 * S, 0.24 * S], [0.2 * S, 0.23 * S, 0.18 * S], 2, { mat: bone, smooth: true });
  addLathe(
    b,
    [
      [0.03 * S, 0],
      [0.09 * S, 0.02 * S],
      [0.12 * S, 0.3 * S],
      [0.1 * S, 0.42 * S],
    ],
    10,
    { mat: bone, smooth: true },
  );
  const v = b.vertexCount;
  for (let i = v - 40; i < v; i++) {
    const p = b.position(i);
    b.positions[i * 3] = p[0];
    b.positions[i * 3 + 1] = -0.52 * S + p[2];
    b.positions[i * 3 + 2] = 0.12 * S + p[1] * 0.75 + p[2] * 0.22;
  }
  for (const q of [-1, 1]) {
    addIcoSphere(b, [q * 0.13 * S, -0.13 * S, 0.27 * S], [0.055 * S, 0.05 * S, 0.055 * S], 1, { mat: dark });
    addIcoSphere(b, [q * 0.035 * S, -0.5 * S, 0.15 * S], [0.02 * S, 0.03 * S, 0.03 * S], 1, { mat: dark });
    addTube(
      b,
      [
        [q * 0.16 * S, 0.06 * S, 0.32 * S],
        [q * 0.36 * S, 0.04 * S, 0.36 * S],
        [q * 0.52 * S, 0, 0.5 * S],
        [q * 0.55 * S, -0.03 * S, 0.68 * S],
      ],
      (i) => (0.05 - i * 0.013) * S,
      7,
      { mat: bone, smooth: true },
    );
  }
  return b;
}

/** A tent of cloth on poles: a round one with a pointed roof, or a low one between two poles. */
function buildTent(o: { form: 'ROUND' | 'RIDGE'; size: number; open: boolean; seed: number }): Shape {
  const b = new Shape();
  const [cloth, band, pole, rope, inside] = [0, 1, 2, 3, 4];
  const R = o.size / 2;
  if (o.form === 'ROUND') {
    const n = 20;
    const wall = 1.5 + R * 0.12;
    const top = wall + R * 0.95;
    const gap = o.open ? 2 : 0;
    // the front lies at −Y between the first and the last column
    const at = (i: number, r: number, z: number): Vec3 => {
      const a = -Math.PI / 2 + (i / n) * TAU;
      const f = i % 2 ? 0.97 : 1;
      return [Math.cos(a) * r * f, Math.sin(a) * r * f, z];
    };
    for (let i = 0; i < n; i++) {
      const open = i < gap / 2 || i >= n - gap / 2;
      const mat = i % 2 ? band : cloth;
      const quad = (r0: number, z0: number, r1: number, z1: number, m: number) => {
        const v = [
          b.vert(at(i, r0, z0)),
          b.vert(at(i + 1, r0, z0)),
          b.vert(at(i + 1, r1, z1)),
          b.vert(at(i, r1, z1)),
        ];
        b.face(v, m, false);
        b.tint(0.55);
        b.face(
          [
            b.vert(at(i, r1 - 0.02, z1)),
            b.vert(at(i + 1, r1 - 0.02, z1)),
            b.vert(at(i + 1, r0 - 0.02, z0)),
            b.vert(at(i, r0 - 0.02, z0)),
          ],
          inside,
          false,
        );
        b.tint(1);
      };
      if (!open) quad(R, 0, R * 0.98, wall, mat);
      b.tint(0.95);
      quad(R * 1.09, wall - 0.14, R * 0.5, wall + (top - wall) * 0.42, mat);
      b.tint(1);
      quad(R * 0.5, wall + (top - wall) * 0.42, 0.05, top, mat);
    }
    addDrum(b, [0, 0, 0], 0.05, 0.05, top + 0.35, 7, { mat: pole });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + 0.2;
      const p: Vec3 = [Math.cos(a) * R * 1.09, Math.sin(a) * R * 1.09, wall - 0.14];
      if (o.open && Math.abs(a - TAU * 0.75) < 0.35) continue;
      const g: Vec3 = [Math.cos(a) * R * 1.55, Math.sin(a) * R * 1.55, 0.02];
      addTube(b, [p, g], 0.012, 4, { mat: rope });
      addBeam(
        b,
        [g[0], g[1], -0.05],
        [g[0] + Math.cos(a) * 0.06, g[1] + Math.sin(a) * 0.06, 0.2],
        0.04,
        0.04,
        { mat: pole },
      );
    }
    if (o.open)
      // the door cloths tied to the sides
      for (const q of [-1, 1])
        addTube(
          b,
          [
            [q * 0.31 * R, -R * 0.96, wall - 0.12],
            [q * 0.36 * R, -R * 0.95, wall * 0.55],
            [q * 0.33 * R, -R * 0.97, 0.05],
          ],
          (i) => [0.1, 0.05, 0.11][i],
          7,
          { mat: cloth, smooth: true },
        );
    return b;
  }
  const L = o.size * 0.62;
  const H = o.size * 0.52;
  const W = o.size * 0.42;
  const sag = (y: number, t: number): Vec3 => [
    W * (1 - t) * (1 - 0.08 * Math.sin(t * Math.PI)),
    y,
    H * t - (1 - (y / L) ** 2) * 0.1 * t,
  ];
  const m = 8;
  const k = 5;
  for (const q of [-1, 1])
    for (let i = 0; i < m; i++)
      for (let j = 0; j < k; j++) {
        const p = (u: number, v: number): Vec3 => {
          const c = sag(-L + (2 * L * u) / m, v / k);
          return [c[0] * q, c[1], c[2]];
        };
        const f = [p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)];
        b.tint(0.9 + 0.1 * Math.cos(i * 1.6));
        const v = f.map((c) => b.vert(c));
        b.face(q > 0 ? v : v.reverse(), j === 0 ? band : cloth, true);
        b.tint(0.5);
        const w = f.map((c) => b.vert([c[0] - q * 0.02, c[1], c[2] - 0.02]));
        b.face(q > 0 ? w.reverse() : w, inside, true);
      }
  b.tint(0.9);
  const back = [b.vert([-W, L - 0.02, 0]), b.vert([W, L - 0.02, 0]), b.vert([0, L - 0.02, H])];
  b.face(back.slice().reverse(), cloth, false);
  b.face([b.vert([-W, L - 0.04, 0]), b.vert([W, L - 0.04, 0]), b.vert([0, L - 0.04, H])], inside, false);
  if (!o.open)
    b.face([b.vert([-W, -L + 0.02, 0]), b.vert([W, -L + 0.02, 0]), b.vert([0, -L + 0.02, H])], cloth, false);
  else
    for (const q of [-1, 1]) {
      const v = [
        b.vert([q * W, -L + 0.02, 0]),
        b.vert([q * W * 0.52, -L + 0.12, 0]),
        b.vert([q * 0.02, -L + 0.02, H * 0.98]),
      ];
      b.face(q > 0 ? v.slice().reverse() : v, cloth, false);
      b.face(q > 0 ? v : v.slice().reverse(), cloth, false);
    }
  b.tint(1);
  for (const y of [-L, L]) {
    addDrum(b, [0, y, 0], 0.03, 0.03, H + 0.14, 6, { mat: pole });
    addTube(
      b,
      [
        [0, y, H + 0.05],
        [0, y + Math.sign(y) * H * 0.9, 0],
      ],
      0.01,
      4,
      { mat: rope },
    );
  }
  return b;
}

function buildCampfire(o: { radius: number; lit: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6361);
  const [rock, wood, coal, fire, hot] = [0, 1, 2, 3, 4];
  const R = o.radius;
  const n = Math.max(7, Math.round((TAU * R) / 0.26));
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + rng.spread(0.06);
    const r = 0.13 * rng.range(0.8, 1.2);
    b.tint(rng.range(0.7, 1));
    addIcoSphere(b, [Math.cos(a) * R, Math.sin(a) * R, r * 0.35], [r, r * 0.9, r * 0.75], 1, {
      mat: rock,
      smooth: false,
      displace: () => rng.range(0.86, 1.1),
    });
  }
  b.tint(0.5);
  addDrum(b, [0, 0, -0.02], R * 0.92, R * 0.8, 0.05, 14, { mat: coal });
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU + rng.spread(0.15);
    b.tint(rng.range(0.55, 1));
    addTube(
      b,
      [
        [Math.cos(a) * R * 0.82, Math.sin(a) * R * 0.82, 0.05],
        [Math.cos(a + 0.2) * R * 0.08, Math.sin(a + 0.2) * R * 0.08, R * 0.72],
      ],
      (j) => 0.045 - j * 0.012,
      6,
      { mat: j7(i) ? coal : wood },
    );
  }
  b.tint(1);
  if (o.lit) setFlame(b, [0, 0, 0.06], R * 1.9, [fire, hot]);
  return b;
}
const j7 = (i: number): boolean => i % 3 === 1;

/** A wooden post with a lantern on its arm, the arm towards −Y. */
function buildLanternPost(o: { height: number; snow: number; seed: number }): Shape {
  const b = new Shape();
  const [wood, iron, glass, snow] = [0, 1, 2, 3];
  const H = o.height;
  addBeam(b, [0, 0, -0.3], [0.01, 0, H + 0.12], 0.11, 0.11, { mat: wood });
  addBeam(b, [0, 0.1, H - 0.06], [0, -0.46, H - 0.02], 0.07, 0.08, { mat: wood });
  addBeam(b, [0, -0.02, H - 0.42], [0, -0.3, H - 0.08], 0.05, 0.05, { mat: wood });
  const [y, z] = [-0.38, H - 0.44];
  addTube(
    b,
    [
      [0, y, H - 0.04],
      [0, y, z + 0.3],
    ],
    0.008,
    4,
    { mat: iron },
  );
  addDrum(b, [0, y, z - 0.03], 0.09, 0.085, 0.03, 6, { mat: iron });
  addDrum(b, [0, y, z], 0.066, 0.075, 0.18, 6, { mat: glass });
  addDrum(b, [0, y, z + 0.18], 0.115, 0.03, 0.09, 6, { mat: iron });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    addBeam(
      b,
      [Math.cos(a) * 0.072, y + Math.sin(a) * 0.072, z],
      [Math.cos(a) * 0.082, y + Math.sin(a) * 0.082, z + 0.18],
      0.012,
      0.012,
      { mat: iron },
    );
  }
  if (o.snow > 0) {
    addIcoSphere(b, [0.01, 0, H + 0.12], [0.085, 0.085, 0.06], 2, { mat: snow, smooth: true });
    addIcoSphere(b, [0, -0.2, H + 0.02], [0.045, 0.2, 0.035], 2, { mat: snow, smooth: true });
    addIcoSphere(b, [0, y, z + 0.25], [0.085, 0.085, 0.045], 2, { mat: snow, smooth: true });
  }
  return b;
}

/** A block of cut stone with worn edges. */
function buildStoneBlock(o: { width: number; depth: number; height: number; seed: number }): Shape {
  const b = new Shape();
  const size = [o.width, o.depth, o.height];
  const [x, y, z] = size;
  addBevelBox(b, [-x / 2, -y / 2, 0], [x / 2, y / 2, z], Math.min(x, y, z) * 0.12, { mat: 0 });
  const rng = new Rng(o.seed, 0x7362);
  for (let v = 0; v < b.vertexCount; v++)
    for (let k = 0; k < 3; k++) b.positions[v * 3 + k] += rng.spread(0.022) * size[k];
  b.ground(0, 0.75, 0, z * 0.7);
  return b;
}

// ---------------------------------------------------------------- snow and ice

function buildSnowman(o: { height: number; seed: number }): Shape {
  const b = new Shape();
  const [snow, coal, carrot, cloth, wood] = [0, 1, 2, 3, 4];
  const k = o.height / 1.75;
  const n = new GradientNoise(o.seed * 7 + 3);
  const ball = (z: number, r: number) =>
    addIcoSphere(b, [0, 0, z], [r, r, r * 0.92], 3, {
      mat: snow,
      smooth: true,
      displace: (d) => 1 + 0.05 * n.noise3(d[0] * 2, d[1] * 2, d[2] * 2 + z),
    });
  ball(0.38, 0.48);
  ball(0.96, 0.35);
  ball(1.4, 0.24);
  const bead = (x: number, y: number, z: number, r: number) =>
    addIcoSphere(b, [x, y, z], [r, r, r], 1, { mat: coal });
  bead(-0.085, -0.215, 1.47, 0.028);
  bead(0.085, -0.215, 1.47, 0.028);
  for (let i = 0; i < 5; i++)
    bead((i - 2) * 0.045, -0.222 + Math.abs(i - 2) * 0.008, 1.32 + Math.abs(i - 2) * 0.014, 0.016);
  for (let i = 0; i < 3; i++) bead(0, -0.335 + i * 0.004 - (i === 1 ? 0.012 : 0), 0.84 + i * 0.12, 0.026);
  addTube(
    b,
    [
      [0, -0.2, 1.4],
      [0.01, -0.33, 1.395],
      [0.02, -0.45, 1.38],
    ],
    (i) => [0.035, 0.024, 0.004][i],
    7,
    { mat: carrot, smooth: true },
  );
  // scarf and hat
  addTube(
    b,
    arc(0, 0, 0.225, 0, TAU * (15 / 16), 15).map(([x, y]): Vec3 => [x, y, 1.2]),
    0.05,
    6,
    { mat: cloth, cyclic: true, smooth: true },
  );
  addBevelBox(b, [0.05, -0.31, 0.78], [0.17, -0.27, 1.2], 0.015, { mat: cloth });
  addDrum(b, [0, 0, 1.59], 0.29, 0.28, 0.025, 18, { mat: coal });
  addDrum(b, [0, 0, 1.61], 0.18, 0.19, 0.25, 18, { mat: coal, chamfer: 0.015 });
  addDrum(b, [0, 0, 1.62], 0.193, 0.193, 0.055, 18, { mat: cloth });
  for (const q of [-1, 1]) {
    addTube(
      b,
      [
        [q * 0.3, 0, 1.02],
        [q * 0.52, -0.05, 1.14],
        [q * 0.72, -0.1, 1.32],
      ],
      (i) => 0.018 - i * 0.004,
      5,
      { mat: wood },
    );
    addTube(
      b,
      [
        [q * 0.6, -0.07, 1.21],
        [q * 0.74, -0.04, 1.23],
      ],
      0.008,
      4,
      { mat: wood },
    );
  }
  b.place(0, [0, 0, 0], 0, k);
  return b;
}

function buildIgloo(o: { size: number; lit: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6967);
  const [snow, joint, dark] = [0, 1, 2];
  const R = o.size / 2;
  const door = { w: 0.42, h: 0.95 };
  const dome = (r: number, squash: number) => {
    const rows = 7;
    for (let j = 0; j < rows; j++) {
      const [t0, t1] = [(j / rows) * (Math.PI / 2), ((j + 1) / rows) * (Math.PI / 2)];
      const n = Math.max(5, Math.round((TAU * Math.cos((t0 + t1) / 2) * r) / 0.62));
      for (let i = 0; i < n; i++) {
        const s = (j % 2) * 0.5;
        const [a0, a1] = [((i + s) / n) * TAU, ((i + 1 + s) / n) * TAU];
        const p = (a: number, t: number, e: number): Vec3 => [
          Math.cos(a) * Math.cos(t) * (r + e),
          Math.sin(a) * Math.cos(t) * (r + e),
          Math.sin(t) * (r + e) * squash,
        ];
        b.tint(0.72);
        b.face(
          [b.vert(p(a0, t0, 0)), b.vert(p(a1, t0, 0)), b.vert(p(a1, t1, 0)), b.vert(p(a0, t1, 0))],
          joint,
          false,
        );
        b.tint(rng.range(0.9, 1));
        const [g, h] = [0.028 / Math.max(0.3, Math.cos(t0)), 0.022];
        const e = 0.05 + rng.range(0, 0.02);
        const q = [
          p(a0 + g / r, t0 + h / r, e),
          p(a1 - g / r, t0 + h / r, e),
          p(a1 - g / r, t1 - h / r, e),
          p(a0 + g / r, t1 - h / r, e),
        ].map((v) => b.vert(v));
        const l = [p(a0, t0, 0), p(a1, t0, 0), p(a1, t1, 0), p(a0, t1, 0)].map((v) => b.vert(v));
        b.face(q, snow, false);
        for (let k = 0; k < 4; k++) b.face([l[k], l[(k + 1) % 4], q[(k + 1) % 4], q[k]], snow, false);
      }
    }
  };
  dome(R, 0.86);
  // the entrance: a short vault
  const n = 9;
  const [y0, y1] = [-R - 0.85, -R * 0.82];
  const line = (r: number) => arc(0, 0, door.w + r, 0, Math.PI, n, door.h + r);
  const [inner, outer] = [line(0), line(0.2)];
  for (let k = 0; k < 3; k++) {
    const [a, e] = [y0 + ((y1 - y0) * k) / 3 + 0.01, y0 + ((y1 - y0) * (k + 1)) / 3 - 0.01];
    for (let i = 0; i < n; i++) {
      b.tint(rng.range(0.88, 1));
      const v = [outer[i], outer[i + 1]].flatMap(([x, z]) => [b.vert([x, a, z]), b.vert([x, e, z])]);
      b.face([v[0], v[1], v[3], v[2]], snow, false);
    }
  }
  for (let i = 0; i < n; i++) {
    b.tint(rng.range(0.86, 1));
    b.face(
      [
        [inner[i], y0],
        [outer[i], y0],
        [outer[i + 1], y0],
        [inner[i + 1], y0],
      ].map(([p, y]) => b.vert([(p as Vec2)[0], (y as number) + 0.01, (p as Vec2)[1]])),
      snow,
      false,
    );
    b.tint(0.6);
    b.face(
      [
        b.vert([inner[i + 1][0], y0, inner[i + 1][1]]),
        b.vert([inner[i + 1][0], y1, inner[i + 1][1]]),
        b.vert([inner[i][0], y1, inner[i][1]]),
        b.vert([inner[i][0], y0, inner[i][1]]),
      ],
      joint,
      false,
    );
  }
  b.tint(1);
  b.face(
    inner.map(([x, z]) => b.vert([x, y1 - 0.3, z])),
    dark,
    false,
  );
  return b;
}

function buildSledge(o: { length: number; load: boolean; seed: number }): Shape {
  const b = new Shape();
  const [wood, iron, sack, rope, fur] = [0, 1, 2, 3, 4];
  const L = o.length / 2;
  const W = 0.3;
  for (const q of [-1, 1]) {
    addTube(
      b,
      [
        [q * W, L, 0.04],
        [q * W, -L * 0.7, 0.04],
        [q * W, -L * 0.95, 0.1],
        [q * W, -L * 1.06, 0.24],
        [q * W, -L * 0.98, 0.38],
      ],
      0.022,
      6,
      { mat: iron, smooth: true },
    );
    addBevelBox(b, [q * W - 0.025, -L * 0.72, 0.05], [q * W + 0.025, L, 0.1], 0.008, { mat: wood });
    for (const y of [-0.6, 0, 0.65])
      addBevelBox(b, [q * W - 0.02, y * L - 0.03, 0.1], [q * W + 0.02, y * L + 0.03, 0.3], 0.005, {
        mat: wood,
      });
  }
  for (let i = 0; i < 5; i++) {
    const x = -W + 0.02 + (i * (2 * W - 0.04)) / 4;
    b.tint(0.86 + (i % 2) * 0.14);
    addBevelBox(b, [x - 0.055, -L * 0.82, 0.3], [x + 0.055, L * 0.95, 0.335], 0.008, { mat: wood });
  }
  b.tint(1);
  addTube(
    b,
    [
      [-W, -L * 0.98, 0.38],
      [0, -L * 1.5, 0.2],
      [W, -L * 0.98, 0.38],
    ],
    0.012,
    5,
    { mat: rope },
  );
  if (o.load) {
    addIcoSphere(b, [0, L * 0.3, 0.52], [0.27, 0.36, 0.24], 2, { mat: sack, smooth: true });
    addBevelBox(b, [-0.25, -L * 0.62, 0.335], [0.25, -L * 0.1, 0.62], 0.03, { mat: wood });
    addBevelBox(b, [-0.27, -L * 0.6, 0.62], [0.27, -L * 0.12, 0.68], 0.03, { mat: fur });
  }
  return b;
}

/** A floe or a berg of ice: cut planes, white above, blue at its foot. */
function buildIceberg(o: { width: number; height: number; seed: number }): Shape {
  const b = new Shape();
  const noise = new GradientNoise(o.seed * 41 + 11);
  const rng = new Rng(o.seed, 0x6963);
  const [ice, snow] = [0, 1];
  const n = 13;
  const peaks = Array.from({ length: 3 }, (_, i): [number, number, number, number] => [
    i ? rng.spread(0.24) * o.width : 0,
    i ? rng.spread(0.2) * o.width : 0,
    i ? rng.range(0.4, 0.75) : 1,
    rng.range(0.24, 0.34) * (i ? 0.8 : 1),
  ]);
  peaks.forEach(([x, y, h, r], k) => {
    const start = b.vertexCount;
    const rows = 5;
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + k;
        const t = j / rows;
        const q =
          o.width *
          r *
          (1.25 - 0.75 * t ** 1.3) *
          (1 + 0.45 * noise.noise3(Math.cos(a) * 1.4 + k * 3, Math.sin(a) * 1.4, t * 0.8));
        b.tint(0.62 + 0.38 * t);
        b.vert([
          x + Math.cos(a) * q * (j === rows ? 0.75 : 1),
          y + Math.sin(a) * q * (j === rows ? 0.75 : 1),
          o.height * h * t * (1 + (j === rows ? 0.22 * noise.noise3(Math.cos(a), Math.sin(a), 4 + k) : 0)) -
            (j ? 0 : 0.25),
        ]);
      }
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < n; i++) {
        const [p, q] = [start + j * n + i, start + j * n + ((i + 1) % n)];
        b.face([p, q, q + n], ice, false);
        b.face([p, q + n, p + n], ice, false);
      }
    b.tint(1);
    const c = b.vert([x, y, o.height * h * 1.05]);
    for (let i = 0; i < n; i++)
      b.face([start + rows * n + i, start + rows * n + ((i + 1) % n), c], snow, false);
  });
  return b;
}

// ---------------------------------------------------------------- caves

function buildDripstone(o: {
  height: number;
  radius: number;
  hang: boolean;
  joined: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const noise = new GradientNoise(o.seed * 57 + 1);
  const n = 12;
  const m = 12;
  const H = o.height;
  const base = b.vertexCount;
  for (let j = 0; j <= m; j++) {
    const t = j / m;
    const slim = o.joined ? 0.36 + 0.64 * (Math.abs(t - 0.52) * 2) ** 1.8 : (1 - t) ** 1.15 * 0.96 + 0.04;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const g =
        1 +
        0.28 * noise.fractal(Math.cos(a) * 1.3, Math.sin(a) * 1.3, t * H * 1.1, { octaves: 2 }) +
        0.09 * Math.sin(t * H * 6 + o.seed);
      const r = o.radius * slim * g * (j === 0 ? 1.25 : 1);
      b.tint(0.68 + 0.32 * smoothstep(-0.4, 0.4, g - 1 + 0.3 * Math.sin(t * H * 6 + o.seed)));
      b.vert([Math.cos(a) * r, Math.sin(a) * r, (o.hang ? -1 : 1) * (H * t - 0.1)]);
    }
  }
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const [p, q] = [base + j * n + i, base + j * n + ((i + 1) % n)];
      const f = [p, q, q + n, p + n];
      b.face(o.hang ? f.reverse() : f, j % 4 === 1 ? 1 : 0, true);
    }
  return b;
}

function buildCrystals(o: { size: number; count: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6372);
  const S = o.size;
  for (let i = 0; i < o.count; i++) {
    const a = rng.range(0, TAU);
    const lean = i === 0 ? 0.08 : rng.range(0.2, 0.75);
    const h = S * (i === 0 ? 1 : rng.range(0.35, 0.8));
    const r = h * rng.range(0.1, 0.15);
    const start = b.vertexCount;
    const n = 6;
    const ring = (z: number, k: number, s: number) => {
      b.tint(s);
      return Array.from({ length: n }, (_, j) =>
        b.vert([Math.cos((j / n) * TAU) * r * k, Math.sin((j / n) * TAU) * r * k, z]),
      );
    };
    const [p, q, t] = [ring(-0.1 * h, 0.8, 0.5), ring(h * 0.12, 1, 0.66), ring(h * 0.76, 0.95, 0.95)];
    b.tint(1);
    const tip = b.vert([r * 0.25, 0, h]);
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      b.face([p[j], p[k], q[k], q[j]], 0, false);
      b.face([q[j], q[k], t[k], t[j]], j % 3 === 0 ? 1 : 0, false);
      b.face([t[j], t[k], tip], j % 2 ? 1 : 0, false);
    }
    const d = i === 0 ? 0 : S * rng.range(0.06, 0.24);
    const [c, s, cl, sl] = [Math.cos(a), Math.sin(a), Math.cos(lean), Math.sin(lean)];
    b.move(start, [c * cl, s * cl, -sl, 0, -s, c, 0, 0, c * sl, s * sl, cl, 0, c * d, s * d, 0, 1]);
  }
  return b;
}

/** A frame of props that carries the roof of a mine, along X. */
function buildMineFrame(o: {
  width: number;
  height: number;
  lantern: boolean;
  lit: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6d66);
  const [wood, iron, glass] = [0, 1, 2];
  const w = o.width / 2;
  for (const q of [-1, 1]) {
    b.tint(rng.range(0.82, 1));
    addBeam(b, [q * (w + 0.1), 0, -0.05], [q * w, 0, o.height], 0.24, 0.24, { mat: wood });
    addBeam(b, [q * w, 0, o.height - 0.75], [q * (w - 0.65), 0, o.height - 0.05], 0.15, 0.15, { mat: wood });
  }
  b.tint(0.92);
  addBeam(b, [-w - 0.3, 0, o.height + 0.12], [w + 0.3, 0, o.height + 0.12], 0.28, 0.26, { mat: wood });
  for (let i = 0; i < 5; i++) {
    b.tint(rng.range(0.7, 1));
    const x = -w + ((i + 0.5) * o.width) / 5;
    addBevelBox(b, [x - 0.14, -0.75, o.height + 0.26], [x + 0.14, 0.75, o.height + 0.31], 0.01, {
      mat: wood,
    });
  }
  b.tint(1);
  if (o.lantern) {
    const z = o.height - 0.75;
    addTube(
      b,
      [
        [0, 0, o.height],
        [0, 0, z + 0.36],
      ],
      0.012,
      4,
      { mat: iron },
    );
    addDrum(b, [0, 0, z], 0.09, 0.09, 0.03, 8, { mat: iron });
    addDrum(b, [0, 0, z + 0.03], 0.07, 0.07, 0.17, 8, { mat: glass });
    addLathe(
      b,
      [
        [0.1, z + 0.2],
        [0.03, z + 0.3],
        [0, z + 0.36],
      ],
      8,
      { mat: iron },
    );
  }
  return b;
}

/** Rails on sleepers along Y, from the origin to both sides. */
function buildRails(o: { length: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7261);
  const n = Math.max(2, Math.round(o.length / 0.62));
  for (let i = 0; i < n; i++) {
    const y = -o.length / 2 + ((i + 0.5) * o.length) / n;
    b.tint(rng.range(0.7, 1));
    addBevelBox(
      b,
      [-0.55 + rng.spread(0.04), y - 0.09, -0.04],
      [0.55 + rng.spread(0.04), y + 0.09, 0.06],
      0.015,
      { mat: 0 },
    );
  }
  b.tint(1);
  for (const q of [-1, 1]) {
    addBevelBox(b, [q * 0.36 - 0.05, -o.length / 2, 0.06], [q * 0.36 + 0.05, o.length / 2, 0.075], 0.004, {
      mat: 1,
    });
    addBevelBox(b, [q * 0.36 - 0.02, -o.length / 2, 0.07], [q * 0.36 + 0.02, o.length / 2, 0.15], 0.008, {
      mat: 1,
    });
  }
  return b;
}

function buildMineCart(o: { load: 'ORE' | 'CRYSTAL' | 'NONE'; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6d63);
  const [wood, iron, ore, gem] = [0, 1, 2, 3];
  const wall = (y0: number, y1: number, x0: number, x1: number) => {
    for (let i = 0; i < 3; i++) {
      b.tint(rng.range(0.78, 1));
      const [z0, z1] = [0.42 + i * 0.2, 0.42 + (i + 1) * 0.2 - 0.012];
      const lean = (z: number) => 0.84 + 0.22 * ((z - 0.42) / 0.6);
      addPrism(
        b,
        [
          [x0 * lean(z0), y0 * lean(z0)],
          [x1 * lean(z0), y1 * lean(z0)],
          [x1 * lean(z0) * 0.92, y1 * lean(z0) * 0.94],
          [x0 * lean(z0) * 0.92, y0 * lean(z0) * 0.94],
        ],
        z0,
        z1,
        { mat: wood },
      );
    }
    b.tint(1);
  };
  const [w, l] = [0.52, 0.8];
  wall(-l, -l, -w, w);
  wall(-l, l, w, w);
  wall(l, l, w, -w);
  wall(l, -l, -w, -w);
  addBevelBox(b, [-w * 0.84, -l * 0.84, 0.36], [w * 0.84, l * 0.84, 0.43], 0.01, { mat: wood });
  for (const x of [-1, 1])
    for (const y of [-1, 1]) {
      addBeam(b, [x * w * 0.86, y * l * 0.86, 0.38], [x * w * 1.08, y * l * 1.08, 1.05], 0.06, 0.06, {
        mat: iron,
      });
      const s = b.vertexCount;
      addDrum(b, [0, 0, -0.035], 0.17, 0.17, 0.07, 14, { mat: iron, chamfer: 0.01 });
      addDrum(b, [0, 0, -0.06], 0.05, 0.05, 0.12, 8, { mat: iron });
      b.move(s, [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, x * 0.36, y * 0.42, 0.32, 1]);
    }
  for (const q of [-1, 1])
    addBeam(b, [-0.36, q * 0.42, 0.32], [0.36, q * 0.42, 0.32], 0.05, 0.05, { mat: iron });
  if (o.load !== 'NONE')
    for (let i = 0; i < 16; i++) {
      const r = rng.range(0.12, 0.2);
      b.tint(rng.range(0.75, 1));
      addIcoSphere(
        b,
        [rng.spread(0.36), rng.spread(0.62), 0.92 + rng.range(0, 0.16)],
        [r, r * 0.9, r * 0.8],
        1,
        {
          mat: o.load === 'CRYSTAL' && i % 3 === 0 ? gem : ore,
          smooth: false,
          displace: () => rng.range(0.8, 1.15),
        },
      );
    }
  b.tint(1);
  return b;
}

// ---------------------------------------------------------------- the floor of the sea

function buildCoral(o: {
  form: 'BRANCH' | 'FAN' | 'BRAIN' | 'TUBES' | 'TABLE';
  size: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x636c);
  const S = o.size;
  if (o.form === 'BRANCH') {
    const grow = (p: Vec3, a: number, up: number, l: number, r: number, deep: number): void => {
      const e: Vec3 = [
        p[0] + Math.cos(a) * Math.cos(up) * l,
        p[1] + Math.sin(a) * Math.cos(up) * l,
        p[2] + Math.sin(up) * l,
      ];
      const m: Vec3 = [
        (p[0] + e[0]) / 2 + rng.spread(0.06) * l,
        (p[1] + e[1]) / 2 + rng.spread(0.06) * l,
        (p[2] + e[2]) / 2 - 0.05 * l,
      ];
      b.tint(0.62 + 0.38 * Math.min(1, e[2] / S));
      addTube(b, [p, m, e], (i) => r * [1, 0.86, deep ? 0.76 : 0.55][i], 6, {
        mat: deep ? 0 : 1,
        smooth: true,
      });
      if (deep)
        for (let i = 0; i < (deep > 2 ? 3 : 2); i++)
          grow(
            e,
            a + (i - 0.5) * rng.range(1, 1.9) + rng.spread(0.4),
            Math.min(1.4, up + rng.range(-0.25, 0.4)),
            l * rng.range(0.6, 0.85),
            r * 0.74,
            deep - 1,
          );
    };
    for (let i = 0; i < 4; i++)
      grow(
        [Math.cos(i * 1.6) * S * 0.05, Math.sin(i * 1.6) * S * 0.05, -0.02],
        i * 1.6 + rng.spread(0.3),
        0.95,
        S * 0.32,
        S * 0.055,
        3,
      );
  } else if (o.form === 'FAN') {
    // a net of veins in one plane
    const n = 9;
    for (let i = 0; i < n; i++) {
      const a = 0.28 + ((Math.PI - 0.56) * i) / (n - 1);
      const l = S * (0.72 + 0.28 * Math.sin(a)) * rng.range(0.88, 1.05);
      const path = Array.from({ length: 6 }, (_, j): Vec3 => {
        const t = j / 5;
        return [Math.cos(a) * l * t * (0.6 + 0.4 * t), 0.06 * S * Math.sin(t * 3 + i), Math.sin(a) * l * t];
      });
      b.tint(0.85);
      addTube(b, path, (j) => S * (0.026 - j * 0.0036), 5, { mat: 0 });
      if (i) {
        const a1 = 0.28 + ((Math.PI - 0.56) * (i - 1)) / (n - 1);
        for (let j = 1; j < 6; j++) {
          const p = (e: number, t: number): Vec3 => [
            Math.cos(e) * S * 0.92 * t * (0.6 + 0.4 * t),
            0.05 * S * Math.sin(t * 3 + i),
            Math.sin(e) * S * 0.92 * t,
          ];
          addTube(
            b,
            [p(a1, (j + 0.4) / 5.6), p((a + a1) / 2, (j + 0.75) / 5.6), p(a, (j + 0.4) / 5.6)],
            S * 0.009,
            4,
            { mat: 1 },
          );
        }
      }
    }
  } else if (o.form === 'BRAIN') {
    const noise = new GradientNoise(o.seed * 13);
    addIcoSphere(b, [0, 0, S * 0.1], [S * 0.5, S * 0.46, S * 0.38], 4, {
      mat: 0,
      smooth: true,
      displace: (d) => 1 + 0.045 * Math.sin(14 * noise.noise3(d[0] * 1.7, d[1] * 1.7, d[2] * 1.7)),
    });
    b.paint(0, (p) => {
      const d = Math.hypot(p[0] / S / 0.5, p[1] / S / 0.46, (p[2] / S - 0.1) / 0.38);
      return 0.55 + 0.45 * smoothstep(0.96, 1.04, d);
    });
  } else if (o.form === 'TUBES') {
    for (let i = 0; i < 7; i++) {
      const a = rng.range(0, TAU);
      const d = i ? S * rng.range(0.08, 0.26) : 0;
      const h = S * (i ? rng.range(0.35, 0.85) : 1);
      const r = S * rng.range(0.06, 0.1);
      const s = b.vertexCount;
      b.tint(rng.range(0.85, 1));
      addLathe(
        b,
        [
          [r * 0.6, -0.03],
          [r * 0.75, h * 0.3],
          [r, h * 0.85],
          [r * 1.12, h],
          [r * 0.85, h],
          [r * 0.7, h * 0.8],
          [0, h * 0.7],
        ],
        10,
        { mat: 0, smooth: true },
      );
      b.paint(s, (p) => (p[2] < h * 0.82 && Math.hypot(p[0], p[1]) < r * 0.72 && p[2] > h * 0.6 ? 0.35 : 1));
      b.place(s, [Math.cos(a) * d, Math.sin(a) * d, 0], a);
    }
  } else {
    for (let i = 0; i < 3; i++) {
      const s = b.vertexCount;
      const [r, z] = [S * [0.5, 0.36, 0.28][i], S * [0.42, 0.62, 0.28][i]];
      addLathe(
        b,
        [
          [S * 0.07, 0],
          [S * 0.05, z * 0.6],
          [r * 0.55, z * 0.92],
          [r, z],
          [r * 0.98, z + S * 0.03],
          [r * 0.4, z + S * 0.01],
          [0, z - S * 0.02],
        ],
        16,
        { mat: 0, smooth: true },
      );
      b.place(s, [[0, 0.22, -0.26][i] * S, [0, 0.12, 0.1][i] * S, 0], i);
    }
    b.paint(0, (p) => 0.68 + 0.32 * smoothstep(0, S * 0.4, p[2]));
  }
  b.tint(1);
  return b;
}

function buildKelp(o: { height: number; blades: number; detail: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6b65);
  const H = o.height;
  for (let k = 0; k < o.blades; k++) {
    const a = rng.range(0, TAU);
    const d = k ? rng.range(0.05, 0.12) * H * 0.6 : 0;
    const h = H * rng.range(0.7, 1);
    const n = o.detail ? 7 : 12;
    const lean = rng.range(0.04, 0.1) * h;
    const ph = rng.range(0, 6);
    const at = (t: number): Vec3 => [
      Math.cos(a) * (d + lean * t * t) + Math.sin(t * 7 + ph) * h * 0.022,
      Math.sin(a) * (d + lean * t * t) + Math.cos(t * 6 + ph) * h * 0.022,
      h * t,
    ];
    b.tint(0.7);
    addTube(
      b,
      Array.from({ length: n + 1 }, (_, i) => at(i / n)),
      0.012 + h * 0.002,
      4,
      { mat: 1 },
    );
    for (let i = 1; i < n * 2; i++) {
      const t = i / (n * 2);
      const p = at(t);
      const e = i * 2.4 + ph;
      const l = Math.min(h, 4 + h * 0.3) * (0.17 + 0.07 * Math.sin(t * Math.PI)) * (1.05 - t * 0.5);
      const w = l * 0.2;
      const [c, s] = [Math.cos(e), Math.sin(e)];
      const q = (u: number, v: number): Vec3 => [
        p[0] + c * l * u - s * w * v,
        p[1] + s * l * u + c * w * v,
        p[2] + l * (0.75 * u - 0.55 * u * u),
      ];
      b.tint(0.55 + 0.45 * t);
      const v = [q(0, 0), q(0.4, -1), q(1, 0), q(0.4, 1)].map((x) => b.vert(x));
      b.face(v, 0, true);
      b.face(v.slice().reverse(), 0, true);
    }
  }
  b.tint(1);
  return b;
}

function buildShell(o: { form: 'STAR' | 'CONCH' | 'CLAM'; size: number; seed: number }): Shape {
  const b = new Shape();
  const S = o.size;
  if (o.form === 'STAR') {
    const n = 5;
    const c = b.vert([0, 0, S * 0.13]);
    const f = b.vertexCount;
    for (let i = 0; i < n * 2; i++) {
      const a = (i / (n * 2)) * TAU;
      const r = i % 2 ? S * 0.17 : S * 0.5;
      b.tint(i % 2 ? 0.8 : 1);
      b.vert([Math.cos(a) * r, Math.sin(a) * r, i % 2 ? S * 0.05 : S * 0.02]);
    }
    for (let i = 0; i < n * 2; i++) b.face([c, f + i, f + ((i + 1) % (n * 2))], 0, false);
    b.tint(1);
    for (let i = 0; i < n; i++)
      for (let k = 1; k < 4; k++) {
        const a = (i / n) * TAU;
        const r = S * 0.1 * k;
        addIcoSphere(
          b,
          [Math.cos(a) * r, Math.sin(a) * r, S * (0.13 - 0.027 * k)],
          [S * 0.022, S * 0.022, S * 0.02],
          1,
          { mat: 1 },
        );
      }
  } else if (o.form === 'CLAM') {
    for (const q of [0, 1]) {
      const s = b.vertexCount;
      const n = 11;
      const hinge = b.vert([0, S * 0.36, 0]);
      const ids: number[][] = [];
      for (let j = 1; j <= 5; j++)
        ids.push(
          Array.from({ length: n * 2 + 1 }, (_, i) => {
            const a = -0.12 * Math.PI + (i / (n * 2)) * 1.24 * Math.PI;
            const r = S * 0.5 * (j / 5) * (i % 2 && j > 1 ? 0.93 : 1);
            b.tint(i % 2 ? 0.72 : 1);
            return b.vert([
              -Math.cos(a) * r,
              S * 0.36 - Math.sin(a) * r * 1.35 - 0.02,
              Math.sin((j / 5) * Math.PI * 0.75) * S * 0.18,
            ]);
          }),
        );
      for (let i = 0; i < n * 2; i++) {
        b.face([hinge, ids[0][i], ids[0][i + 1]], 0, true);
        b.face([ids[0][i + 1], ids[0][i], hinge], 1, true);
        for (let j = 0; j < 4; j++) {
          b.face([ids[j][i], ids[j + 1][i], ids[j + 1][i + 1], ids[j][i + 1]], 0, true);
          b.face([ids[j][i + 1], ids[j + 1][i + 1], ids[j + 1][i], ids[j][i]], 1, true);
        }
      }
      const e = q ? 0.6 : 0;
      const [c, d] = [Math.cos(e), Math.sin(e)];
      b.move(
        s,
        q
          ? [1, 0, 0, 0, 0, c, -d, 0, 0, d, c, 0, 0, S * 0.36 * (1 - c), S * (0.14 + 0.36 * d), 1]
          : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -0.7, 0, 0, 0, S * 0.13, 1],
      );
    }
    b.tint(1);
    addIcoSphere(b, [0, -S * 0.05, S * 0.17], [S * 0.07, S * 0.07, S * 0.07], 2, { mat: 1, smooth: true });
  } else {
    const n = 40;
    const path = Array.from({ length: n + 1 }, (_, i): Vec3 => {
      const t = i / n;
      const a = t * TAU * 3.4;
      const r = S * 0.24 * (1 - t) ** 1.2;
      return [Math.cos(a) * r, (t - 0.35) * S * 0.9, S * 0.24 + Math.sin(a) * r];
    });
    addTube(b, path, (i) => S * (0.2 * (1 - i / n) ** 1.1 + 0.008), 9, { mat: 0, smooth: true });
    b.paint(0, (p, i) => 0.78 + 0.22 * Math.sin(i * 0.7 + p[1]));
  }
  return b;
}

/** A wooden ship that lies on the bottom, broken open: keel along Y, bow at −Y, leaning to one side. */
function buildWreck(o: { length: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7772);
  const [plank, rib, moss, iron, rope] = [0, 1, 2, 3, 4];
  const L = o.length;
  const [B, D] = [L * 0.15, L * 0.19];
  const half = (t: number): number =>
    B *
    Math.max(
      0.03,
      Math.sin(Math.min(1, (t + 0.04) * 1.55) * Math.PI * 0.5) ** 0.8 * (1 - 0.35 * smoothstep(0.75, 1, t)),
    );
  const sheer = (t: number): number => D * (1 + 0.5 * (t - 0.52) ** 2 * 3.2);
  const at = (t: number, u: number, q: number, e = 0): Vec3 => {
    // u 0 at the keel, 1 at the rail
    const w = half(t) + e;
    const a = u * Math.PI * 0.5;
    return [
      q * w * Math.sin(a) ** 0.62,
      (t - 0.5) * L - (t < 0.1 ? (0.1 - t) * L * 0.6 * u : 0),
      sheer(t) * (1 - Math.cos(a) ** 0.85) - e * (1 - u),
    ];
  };
  const rows = 9;
  const cols = 26;
  const hole = new GradientNoise(o.seed * 19 + 4);
  for (const q of [-1, 1])
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const [t0, t1] = [i / cols, (i + 1) / cols];
        const [u0, u1] = [j / rows + 0.006, (j + 1) / rows - 0.006];
        const m = (t0 + t1) / 2;
        // broken amidships and here and there
        const gone =
          0.5 * hole.fractal(m * 5, j * 0.45, q * 2, { octaves: 2 }) +
          0.85 * Math.exp(-(((m - 0.55) / 0.085) ** 2)) * (0.3 + 0.7 * (j / rows)) +
          (j > 6 ? 0.12 : 0);
        if (gone > 0.33) continue;
        b.tint(rng.range(0.62, 1));
        const mat = rng.next() < 0.14 + 0.2 * (j / rows) ? moss : plank;
        const f = [at(t0, u0, q, 0.05), at(t1, u0, q, 0.05), at(t1, u1, q, 0.05), at(t0, u1, q, 0.05)];
        const v = f.map((p) => b.vert(p));
        b.face(q > 0 ? v : v.slice().reverse(), mat, false);
        b.tint(0.5);
        const w = [at(t0, u0, q, 0), at(t1, u0, q, 0), at(t1, u1, q, 0), at(t0, u1, q, 0)].map((p) =>
          b.vert(p),
        );
        b.face(q > 0 ? w.slice().reverse() : w, plank, false);
      }
  b.tint(0.85);
  for (let i = 1; i < 15; i++) {
    const t = i / 15;
    for (const q of [-1, 1]) {
      const h = Math.abs(t - 0.55) < 0.1 ? rng.range(0.45, 0.8) : 1.04;
      addTube(
        b,
        Array.from({ length: 7 }, (_, k) => at(t, (k / 6) * h, q, -0.05)),
        L * 0.007,
        5,
        { mat: rib },
      );
    }
  }
  addBeam(b, at(0.02, 0, 1), at(0.98, 0, 1), L * 0.018, L * 0.022, { mat: rib });
  addBeam(b, [0, -L * 0.52, 0], [0, -L * 0.63, sheer(0) * 1.12], L * 0.02, L * 0.03, { mat: rib });
  // deck fore and aft, a broken mast, the bowsprit
  for (const [a, e] of [
    [0.08, 0.4],
    [0.7, 0.97],
  ])
    for (let i = 0; i < 10; i++) {
      const t = a + ((e - a) * i) / 10;
      if (rng.chance(0.2)) continue;
      const w = half(t + 0.01) * 0.94;
      b.tint(rng.range(0.66, 0.95));
      const z = sheer(t) * 0.84;
      addBevelBox(b, [-w, (t - 0.5) * L, z], [w, (t - 0.5) * L + ((e - a) * L) / 10 - 0.03, z + 0.06], 0.01, {
        mat: rng.chance(0.25) ? moss : plank,
      });
    }
  b.tint(0.9);
  const m: Vec3 = [0, (0.3 - 0.5) * L, 0];
  addTube(
    b,
    [m, [0.3, m[1] + 0.2, L * 0.2], [0.9, m[1] + 0.5, L * 0.42]],
    (i) => L * (0.014 - 0.002 * i),
    9,
    { mat: rib },
  );
  addBeam(b, [-B * 0.9, m[1] + 0.4, L * 0.31], [B * 1.5, m[1] + 0.2, L * 0.35], L * 0.009, L * 0.009, {
    mat: rib,
  });
  addTube(
    b,
    [
      [0.55, m[1] + 0.35, L * 0.3],
      [-B * 0.7, m[1] - L * 0.1, sheer(0.2) * 1.02],
    ],
    0.02,
    4,
    { mat: rope },
  );
  addTube(
    b,
    [
      [0.6, m[1] + 0.35, L * 0.33],
      [B * 0.8, m[1] + L * 0.16, sheer(0.45)],
    ],
    0.02,
    4,
    { mat: rope },
  );
  addTube(
    b,
    [
      [0, -L * 0.58, sheer(0) * 1],
      [0, -L * 0.8, sheer(0) * 1.4],
    ],
    (i) => L * (0.011 - 0.004 * i),
    7,
    { mat: rib },
  );
  for (const q of [-1, 1])
    addDrum(b, [q * B * 0.62, -L * 0.44, sheer(0.06) * 0.62], 0.09, 0.09, 0.05, 8, { mat: iron });
  b.tint(1);
  // leaning, a little sunk into the sand
  const lean = 0.3;
  b.move(0, [
    Math.cos(lean),
    0,
    -Math.sin(lean),
    0,
    0,
    1,
    0,
    0,
    Math.sin(lean),
    0,
    Math.cos(lean),
    0,
    0,
    0,
    -D * 0.12 + B * 0.18,
    1,
  ]);
  return b;
}

/** Small fish that swim the same way (towards −Y), as one object. */
function buildFishSchool(o: { count: number; radius: number; fish: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6673);
  const at: Vec3[] = [];
  for (let i = 0; i < o.count; i++) {
    const u = rng.unitVector();
    const r = o.radius * Math.cbrt(rng.next());
    const s = o.fish * rng.range(0.75, 1.15);
    const c: Vec3 = [u[0] * r * 0.8, u[1] * r * 1.35, u[2] * r * 0.5];
    if (at.some((q) => Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]) < o.fish * 0.6)) continue;
    at.push(c);
    const v = b.vertexCount;
    const bend = rng.spread(0.12) * s;
    const ring = (y: number, w: number, h: number, x: number): number[] => {
      const out: number[] = [];
      for (const [dx, dz, k] of [
        [0, 1, 0.75],
        [1, 0.1, 1],
        [0, -1, 1.0],
        [-1, 0.1, 1],
      ]) {
        b.tint(k);
        out.push(b.vert([x + dx * w * s, y * s, dz * h * s]));
      }
      return out;
    };
    const rings = [
      ring(-0.5, 0.015, 0.02, 0),
      ring(-0.3, 0.07, 0.12, 0),
      ring(-0.02, 0.09, 0.17, 0),
      ring(0.28, 0.04, 0.07, bend * 0.5),
    ];
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 4; k++)
        b.face(
          [rings[j][k], rings[j + 1][k], rings[j + 1][(k + 1) % 4], rings[j][(k + 1) % 4]],
          k < 2 && j ? 0 : k === 3 || k === 0 ? 0 : 1,
          true,
        );
    b.tint(0.9);
    const tail = [
      b.vert([bend * 0.5, 0.26 * s, 0]),
      b.vert([bend, 0.5 * s, 0.16 * s]),
      b.vert([bend * 0.8, 0.42 * s, 0]),
      b.vert([bend, 0.5 * s, -0.16 * s]),
    ];
    b.face(tail, 0, false);
    b.face(tail.slice().reverse(), 0, false);
    const fin = [
      b.vert([0, -0.15 * s, 0.15 * s]),
      b.vert([0, 0.12 * s, 0.13 * s]),
      b.vert([0, 0.1 * s, 0.24 * s]),
    ];
    b.face(fin, 0, false);
    b.face(fin.slice().reverse(), 0, false);
    const yaw = rng.spread(0.25);
    b.place(v, c, yaw);
  }
  b.tint(1);
  return b;
}

/** A jellyfish that glows, its bell at the top, arms and threads below; the origin in its middle. */
function buildJellyfish(o: { size: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6a66);
  const S = o.size;
  const n = 18;
  const bell: Vec2[] = [
    [0.5, 0],
    [0.52, 0.08],
    [0.47, 0.24],
    [0.34, 0.38],
    [0.18, 0.45],
    [0, 0.47],
  ];
  const ring = bell.map(([r, z], j) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * TAU;
      b.fade(j < 2 ? 0.9 : 0.62);
      b.tint(i % 3 ? 0.86 : 1);
      return b.vert([
        Math.cos(a) * r * S * (j ? 1 : 0.94 + 0.08 * (i % 2)),
        Math.sin(a) * r * S * (j ? 1 : 0.94 + 0.08 * (i % 2)),
        z * S,
      ]);
    }),
  );
  for (let j = 0; j + 1 < ring.length; j++)
    for (let i = 0; i < n; i++)
      b.face(
        j + 2 === ring.length
          ? [ring[j][i], ring[j][(i + 1) % n], ring[j + 1][0]]
          : [ring[j][i], ring[j][(i + 1) % n], ring[j + 1][(i + 1) % n], ring[j + 1][i]],
        0,
        true,
      );
  b.tint(1);
  b.fade(0.9);
  addIcoSphere(b, [0, 0, 0.18 * S], [0.2 * S, 0.2 * S, 0.14 * S], 2, { mat: 1, smooth: true });
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU;
    const [r, l, w] = i % 2 ? [0.42, 1.5, 0.008] : [0.14, 1, 0.035];
    const ph = rng.range(0, 6);
    b.fade(0.8);
    addTube(
      b,
      Array.from({ length: 8 }, (_, j): Vec3 => {
        const t = j / 7;
        return [
          (Math.cos(a) * r * (1 - 0.3 * t) + 0.05 * Math.sin(t * 6 + ph)) * S,
          (Math.sin(a) * r * (1 - 0.3 * t) + 0.05 * Math.cos(t * 5 + ph)) * S,
          (0.05 - l * t) * S,
        ];
      }),
      (j) => S * w * (1 - 0.1 * j),
      5,
      { mat: i % 2 ? 0 : 1, smooth: true },
    );
  }
  b.fade(1);
  return b;
}

/** Bubbles that rise from z = 0. */
function buildBubbles(o: { height: number; count: number; size: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6275);
  for (let i = 0; i < o.count; i++) {
    const t = i / o.count;
    const r = o.size * rng.range(0.35, 1) * (0.5 + 0.5 * t);
    const d = o.height * 0.09 * (0.3 + t);
    addIcoSphere(
      b,
      [
        Math.sin(t * 9 + o.seed) * d + rng.spread(d * 0.5),
        Math.cos(t * 7) * d * 0.6 + rng.spread(d * 0.5),
        t * o.height,
      ],
      [r, r, r * 0.88],
      2,
      { mat: 0, smooth: true },
    );
  }
  return b;
}

/** Shafts of light that fall from the surface: at the top z = 0, downwards. */
function buildSunRays(o: {
  length: number;
  spread: number;
  count: number;
  lean: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7372);
  for (let i = 0; i < o.count; i++) {
    const x = ((i + rng.range(0.2, 0.8)) / o.count - 0.5) * o.spread;
    const y = rng.spread(0.25) * o.spread;
    const w = rng.range(0.25, 0.8) * (o.spread / o.count) * 0.8;
    const l = o.length * rng.range(0.6, 1);
    const n = 8;
    const fade = [0, 0.75, 0.6, 0.28, 0];
    const base = b.vertexCount;
    fade.forEach((f, j) => {
      const t = j / 4;
      b.fade(f);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * TAU;
        const r = w * (0.5 + 0.9 * t);
        b.vert([x + o.lean * l * t + Math.cos(a) * r, y + Math.sin(a) * r * 0.5, -l * t]);
      }
    });
    for (let j = 0; j < 4; j++)
      for (let k = 0; k < n; k++)
        b.face(
          [
            base + j * n + k,
            base + (j + 1) * n + k,
            base + (j + 1) * n + ((k + 1) % n),
            base + j * n + ((k + 1) % n),
          ],
          0,
          true,
        );
  }
  b.fade(1);
  return b;
}

export const WILD_PROPS: SetPropDef[] = [
  prop({
    id: 'cactus',
    name: 'Cactus',
    category: 'PLANTS',
    description: 'Tall cactus with arms, a round one, or one of flat pads',
    params: {
      form: choice(['TALL', 'BARREL', 'PADS'] as const, 'TALL', 'Which'),
      height: metres(0.15, 9, 3, 'Height'),
      arms: count(0, 5, 2, 'Arms of a tall one'),
      flowers: flag(false, 'In flower'),
      seed: seed(),
    },
    slots: ['cactus', 'blossom'],
    crease: 1.2,
    build: buildCactus,
  }),
  prop({
    id: 'butte',
    name: 'Table Rock',
    category: 'GROUND',
    description: 'Red rock in layers: a table mountain, a tower, or an arch along X',
    params: {
      width: metres(1, 200, 14, 'Width'),
      depth: metres(1, 160, 9, 'Depth'),
      height: metres(0.8, 90, 8, 'Height'),
      form: choice(['TABLE', 'TOWER', 'ARCH'] as const, 'TABLE', 'Which'),
      detail: count(0, 1, 0, '0 for close up, 1 for the distance'),
      seed: seed(),
    },
    slots: ['mesa', 'mesa_b', 'mesa_c'],
    build: buildButte,
  }),
  prop({
    id: 'bones',
    name: 'Bones',
    category: 'THINGS',
    description: 'Horned skull, or the ribs of a big animal that stand in the sand',
    params: {
      form: choice(['SKULL', 'RIBS'] as const, 'SKULL', 'Which'),
      size: metres(0.2, 8, 0.7, 'Length'),
      seed: seed(),
    },
    slots: ['linen', 'black'],
    crease: 1.2,
    build: buildBones,
  }),
  prop({
    id: 'tent',
    name: 'Tent',
    category: 'BUILDINGS',
    description:
      'Round tent with a pointed roof one can walk into, or a small one between two poles; its door at −Y',
    params: {
      form: choice(['ROUND', 'RIDGE'] as const, 'ROUND', 'Which'),
      size: metres(1.2, 12, 4, 'Diameter, or length'),
      open: flag(true, 'Its door is open'),
      seed: seed(),
    },
    slots: ['cloth_b', 'cloth', 'wood', 'rope', 'fabric_b'],
    build: buildTent,
  }),
  prop({
    id: 'campfire',
    name: 'Camp Fire',
    category: 'LAMPS',
    description: 'Ring of stones with logs that burn',
    params: { radius: metres(0.2, 2, 0.5, 'Radius of the ring'), lit: flag(true, 'It burns'), seed: seed() },
    slots: ['rock', 'timber', 'black', 'ember', 'lamp'],
    build: buildCampfire,
  }),
  prop({
    id: 'lantern_post',
    name: 'Lantern on a Post',
    category: 'LAMPS',
    description: 'Post of wood with a lantern on its arm (towards −Y)',
    params: {
      height: metres(0.8, 4, 2.1, 'Height'),
      lit: flag(false, 'It burns'),
      snow: share(0, 'Snow on it'),
      seed: seed(),
    },
    slots: ['timber', 'iron', 'lamp', 'snow'],
    recolor: (p): Record<string, string> => (p.lit ? {} : { lamp: 'bulb' }),
    build: buildLanternPost,
  }),
  prop({
    id: 'stone_block',
    name: 'Block of Stone',
    category: 'GROUND',
    description: 'Worn block of cut stone, as it lies in ruins',
    params: {
      width: metres(0.1, 6, 1, 'Width'),
      depth: metres(0.1, 6, 0.6, 'Depth'),
      height: metres(0.1, 4, 0.5, 'Height'),
      seed: seed(),
    },
    slots: ['stone'],
    build: buildStoneBlock,
  }),
  prop({
    id: 'snowman',
    name: 'Snowman',
    category: 'THINGS',
    description: 'Snowman with hat, scarf, carrot and arms of twigs',
    params: { height: metres(0.4, 4, 1.7, 'Height'), seed: seed() },
    slots: ['snow', 'black', 'oilskin', 'cloth', 'timber'],
    crease: 1.2,
    build: buildSnowman,
  }),
  prop({
    id: 'igloo',
    name: 'Igloo',
    category: 'BUILDINGS',
    description: 'House of blocks of snow with a short passage at −Y',
    params: { size: metres(1.8, 8, 3.4, 'Diameter'), lit: flag(false, 'Light inside'), seed: seed() },
    slots: ['snow', 'ice', 'black'],
    recolor: (p): Record<string, string> => (p.lit ? { black: 'pane' } : {}),
    build: buildIgloo,
  }),
  prop({
    id: 'sledge',
    name: 'Sledge',
    category: 'THINGS',
    description: 'Wooden sledge along Y, its front at −Y; one can sit on it (0.34 m)',
    params: {
      length: metres(0.6, 3, 1.3, 'Length'),
      load: flag(false, 'With a sack and a box'),
      seed: seed(),
    },
    slots: ['wood', 'steel', 'cork', 'rope', 'cloth'],
    places: (p) =>
      p.load
        ? []
        : [{ name: 'sledge', at: [0, 0.1, 0.34], yaw: 0, radius: 0, note: 'on the sledge (0.34 m high)' }],
    build: buildSledge,
  }),
  prop({
    id: 'iceberg',
    name: 'Ice',
    category: 'GROUND',
    description: 'Block or berg of blue ice with snow on top',
    params: { width: metres(0.4, 60, 3, 'Width'), height: metres(0.2, 40, 2, 'Height'), seed: seed() },
    slots: ['ice', 'snow'],
    build: buildIceberg,
  }),
  prop({
    id: 'dripstone',
    name: 'Dripstone',
    category: 'GROUND',
    description:
      'Stone that grew from drops: from the floor up, from the roof (z = 0) down, or a pillar from both',
    params: {
      height: metres(0.1, 16, 1.6, 'Height'),
      radius: metres(0.04, 3, 0.35, 'Radius of its foot'),
      hang: flag(false, 'It hangs from the roof'),
      joined: flag(false, 'A pillar, thick at both ends'),
      seed: seed(),
    },
    slots: ['cave', 'cave_b'],
    crease: 1.4,
    build: buildDripstone,
  }),
  prop({
    id: 'crystals',
    name: 'Crystals',
    category: 'GROUND',
    description: 'Cluster of crystals that glow a little',
    params: {
      size: metres(0.1, 6, 0.9, 'Height of the longest'),
      count: count(1, 16, 7, 'How many'),
      seed: seed(),
    },
    slots: ['crystal', 'crystal_b'],
    build: buildCrystals,
  }),
  prop({
    id: 'mine_frame',
    name: 'Mine Frame',
    category: 'BUILDINGS',
    description: 'Two props and a beam that carry the roof of a passage, along X, with a lantern',
    params: {
      width: metres(1.2, 8, 3, 'Free width'),
      height: metres(1.8, 7, 2.7, 'Free height'),
      lantern: flag(true, 'With a lantern'),
      lit: flag(true, 'The lantern burns'),
      seed: seed(),
    },
    slots: ['timber', 'iron', 'lamp'],
    recolor: (p): Record<string, string> => (p.lit ? {} : { lamp: 'bulb' }),
    build: buildMineFrame,
  }),
  prop({
    id: 'rails',
    name: 'Mine Rails',
    category: 'STREET',
    description: 'Narrow rails on sleepers, straight along Y',
    params: { length: metres(0.6, 14, 4, 'Length'), seed: seed() },
    slots: ['timber', 'iron'],
    build: buildRails,
  }),
  prop({
    id: 'mine_cart',
    name: 'Mine Cart',
    category: 'STREET',
    description: 'Tub of boards on four wheels for the mine rails, 1.1 m high',
    params: { load: choice(['ORE', 'CRYSTAL', 'NONE'] as const, 'ORE', 'What lies in it'), seed: seed() },
    slots: ['wood', 'iron', 'rock', 'crystal'],
    build: buildMineCart,
  }),
  prop({
    id: 'coral',
    name: 'Coral',
    category: 'SEA',
    description: 'Coral of one of five forms',
    params: {
      form: choice(['BRANCH', 'FAN', 'BRAIN', 'TUBES', 'TABLE'] as const, 'BRANCH', 'Its form'),
      size: metres(0.1, 5, 0.9, 'Size'),
      seed: seed(),
    },
    slots: ['coral', 'coral_b'],
    crease: 1.2,
    build: buildCoral,
  }),
  prop({
    id: 'kelp',
    name: 'Kelp',
    category: 'SEA',
    description: 'Long stems of seaweed with leaves that rise from the sea floor',
    params: {
      height: metres(0.2, 14, 3, 'Height'),
      blades: count(1, 8, 3, 'Stems'),
      detail: count(0, 1, 0, '0 for close up, 1 for the distance'),
      seed: seed(),
    },
    slots: ['kelp', 'kelp_b'],
    crease: 1.4,
    sway: 0.24,
    build: buildKelp,
  }),
  prop({
    id: 'seashell',
    name: 'Shell or Starfish',
    category: 'SEA',
    description: 'Starfish, spiral shell, or an open clam with a pearl',
    params: {
      form: choice(['STAR', 'CONCH', 'CLAM'] as const, 'STAR', 'Which'),
      size: metres(0.05, 3, 0.25, 'Size'),
      seed: seed(),
    },
    slots: ['coral_b', 'linen'],
    crease: 1.2,
    build: buildShell,
  }),
  prop({
    id: 'wreck',
    name: 'Shipwreck',
    category: 'SEA',
    description: 'Wooden ship on the sea floor, broken open amidships; keel along Y, bow at −Y',
    params: { length: metres(4, 40, 16, 'Length'), seed: seed() },
    slots: ['plank', 'timber', 'moss', 'rust', 'rope'],
    build: buildWreck,
  }),
  prop({
    id: 'fish_school',
    name: 'School of Fish',
    category: 'SEA',
    description: 'Many small fish that swim the same way (−Y) as one object to move about',
    params: {
      count: count(3, 160, 40, 'How many'),
      radius: metres(0.3, 8, 1.6, 'Size of the school'),
      fish: metres(0.05, 1.2, 0.26, 'Length of a fish'),
      seed: seed(),
    },
    slots: ['fish', 'fish_b'],
    crease: 1.4,
    build: buildFishSchool,
  }),
  prop({
    id: 'jellyfish',
    name: 'Jellyfish',
    category: 'SEA',
    description: 'Jellyfish that glows softly, its bell at the top; one object to move about',
    params: { size: metres(0.1, 6, 0.8, 'Width of its bell'), seed: seed() },
    slots: ['jelly', 'jelly_b'],
    crease: 1.6,
    build: buildJellyfish,
  }),
  prop({
    id: 'bubbles',
    name: 'Bubbles',
    category: 'SEA',
    description: 'A string of bubbles that rises from its origin',
    params: {
      height: metres(0.3, 12, 3, 'Height of the string'),
      count: count(2, 60, 16, 'How many'),
      size: metres(0.01, 0.4, 0.06, 'Radius of the largest'),
      seed: seed(),
    },
    slots: ['bubble'],
    crease: 1.6,
    build: buildBubbles,
  }),
  prop({
    id: 'sun_rays',
    name: 'Rays of Light',
    category: 'LAMPS',
    description: 'Soft shafts of light that fall from z = 0 downwards, through water or a hole in a roof',
    params: {
      length: metres(1, 40, 8, 'Length'),
      spread: metres(0.3, 40, 5, 'Width over which they fall'),
      count: count(1, 14, 5, 'How many'),
      lean: z11('How far they lean to +X, as a share of their length'),
      seed: seed(),
    },
    slots: ['shaft'],
    crease: 3,
    build: buildSunRays,
  }),
];

function z11(text: string) {
  return share(0.2, text);
}
