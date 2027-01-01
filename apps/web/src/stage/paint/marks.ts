/*
 * Small pictures of what the masks and bakes do: a block with a groove, a rim and a ball on it, lit from
 * the upper left, with the mark laid on by the same words as the operators have: hollows, edges, what looks
 * up, the lower part, patches.
 */

export type MarkKind =
  'ALL' | 'DUST' | 'DIRT' | 'HOLLOWS' | 'EDGES' | 'PATCHES' | 'GRADIENT' | 'SHADE' | 'LIGHT' | 'COLOR';

const W = 60;
const H = 46;

/** Height of the thing at a place, −1 beside it. */
function height(x: number, y: number): number {
  const ball = 81 - (x - 30) ** 2 - (y - 13) ** 2;
  const inBlock = x >= 8 && x <= 52 && y >= 19 && y <= 42;
  let h = -1;
  if (inBlock) {
    const rim = Math.min(x - 8, 52 - x, y - 19, 42 - y);
    h = 5 + Math.min(3, rim * 0.9);
    const groove = Math.min(Math.abs(y - 31), Math.abs(x - 22) + (y < 31 ? 9 : 0));
    if (groove < 2.4 && rim > 2) h -= 3.2 - groove;
  }
  return ball > 0 ? Math.max(h, 4 + Math.sqrt(ball)) : h;
}

const noise = (x: number, y: number) => {
  const at = (i: number, j: number) => {
    const n = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
    return n - Math.floor(n);
  };
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [x - i, y - j].map((t) => t * t * (3 - 2 * t));
  const row = (k: number) => at(i, j + k) * (1 - u) + at(i + 1, j + k) * u;
  return row(0) * (1 - v) + row(1) * v;
};

const cut = (x: number) => Math.min(1, Math.max(0, x));

export function drawMark(canvas: HTMLCanvasElement, kind: MarkKind, colour: string, second: string): void {
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return;
  const img = g.createImageData(W, H);
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [a, b] = [rgb(colour), rgb(second)];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const h = height(x, y);
      if (h < 0) continue;
      const dx = height(x + 1, y) - height(x - 1, y);
      const dy = height(x, y + 1) - height(x, y - 1);
      const l = Math.hypot(dx, dy, 2);
      let near = 0;
      for (let j = -3; j <= 3; j += 1.5)
        for (let i = -3; i <= 3; i += 1.5) near += Math.max(height(x + i, y + j), 0);
      const bend = near / 25 - h;
      const rough = noise(x / 5, y / 5) * 0.6 + noise(x / 2.2, y / 2.2) * 0.4;
      const m = {
        ALL: 1,
        DUST: cut((-dy / l) * 1.6 + 0.1) * cut(rough * 2),
        DIRT: cut((y - 27) / 12 + (rough - 0.5) * 1.6),
        HOLLOWS: cut(bend * 0.9) * cut(rough * 2.2),
        EDGES: cut(-bend * 0.7 - 0.25) * cut(rough * 2.4),
        PATCHES: cut((rough - 0.5) * 6),
        GRADIENT: 1,
        SHADE: cut(bend * 0.5),
        LIGHT: 0,
        COLOR: 1,
      }[kind];
      let ink = a;
      if (kind === 'GRADIENT') ink = a.map((c, k) => c + (b[k] - c) * cut(1 - (y - 4) / 38));
      if (kind === 'SHADE') ink = [40, 30, 26];
      if (kind === 'COLOR') ink = [200 - x * 2, 90 + y * 2, 80 + x * 2];
      const lit = 0.55 + 0.5 * cut((-dx * 0.6 - dy * 0.8 + 1.1) / l);
      const o = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) {
        const base = 176 + (ink[k] - 176) * m;
        const warm = kind === 'LIGHT' ? [1.18, 0.98, 0.72][k] * (0.35 + 1.1 * (lit - 0.5)) + 0.25 : 1;
        img.data[o + k] = base * lit * warm;
      }
      img.data[o + 3] = 255;
    }
  g.putImageData(img, 0, 0);
}
