/*
 * The scopes of the look panel, painted from the finished pixels of a picture: a waveform (brightness from
 * bottom to top at each place from left to right), a parade of the three channels, a vectorscope (hue as
 * the angle, strength of colour as the distance from the middle) and a histogram.
 */

export const SCOPES = ['WAVEFORM', 'PARADE', 'VECTOR', 'HISTOGRAM'] as const;
export type Scope = (typeof SCOPES)[number];

interface Pixels {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

/** How many pixels of each column have each value: `width` × 256 counts, value 0 first. */
export function waveform(p: Pixels, channel: 0 | 1 | 2 | 'luma', width: number): Uint32Array {
  const out = new Uint32Array(width * 256);
  for (let y = 0; y < p.height; y++)
    for (let x = 0; x < p.width; x++) {
      const i = (y * p.width + x) * 4;
      const v =
        channel === 'luma'
          ? Math.round(0.2126 * p.data[i] + 0.7152 * p.data[i + 1] + 0.0722 * p.data[i + 2])
          : p.data[i + channel];
      out[Math.floor((x * width) / p.width) * 256 + v]++;
    }
  return out;
}

/** Blue-difference and red-difference of a colour (Rec. 709), −0.5 … 0.5. */
export const chroma = (r: number, g: number, b: number): [number, number] => {
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [(b - y) / 1.8556 / 255, (r - y) / 1.5748 / 255];
};

const GRID = 'rgba(255,255,255,0.14)';

function lines(g: CanvasRenderingContext2D, w: number, h: number): void {
  g.strokeStyle = GRID;
  g.lineWidth = 1;
  g.beginPath();
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    const y = Math.round((1 - v) * (h - 1)) + 0.5;
    g.moveTo(0, y);
    g.lineTo(w, y);
  }
  g.stroke();
}

/** Lays counts over the canvas as light: the more pixels, the brighter. */
function glow(
  g: CanvasRenderingContext2D,
  w: number,
  h: number,
  paint: (px: Uint8ClampedArray) => void,
): void {
  const image = g.getImageData(0, 0, w, h);
  paint(image.data);
  g.putImageData(image, 0, 0);
}

const TINTS = [
  [255, 92, 84],
  [96, 226, 110],
  [96, 140, 255],
] as const;

export function paintScope(g: CanvasRenderingContext2D, scope: Scope, p: Pixels): void {
  const { width: w, height: h } = g.canvas;
  g.fillStyle = '#101010';
  g.fillRect(0, 0, w, h);
  if (scope === 'VECTOR') return vector(g, w, h, p);
  lines(g, w, h);
  if (scope === 'HISTOGRAM') return histogram(g, w, h, p);
  const parts: (0 | 1 | 2 | 'luma')[] = scope === 'PARADE' ? [0, 1, 2] : ['luma'];
  const each = Math.floor(w / parts.length);
  // what a column of the picture weighs together: a scope is as bright for a small picture as for a large one
  const gain = (9 * each) / (p.width * p.height);
  glow(g, w, h, (px) =>
    parts.forEach((channel, n) => {
      const counts = waveform(p, channel, each);
      const tint = channel === 'luma' ? ([190, 214, 200] as const) : TINTS[channel];
      for (let x = 0; x < each; x++)
        for (let v = 0; v < 256; v++) {
          const c = counts[x * 256 + v];
          if (!c) continue;
          const at = (Math.round((1 - v / 255) * (h - 1)) * w + n * each + x) * 4;
          const k = Math.min(1, 0.05 + c * gain);
          for (let i = 0; i < 3; i++) px[at + i] = Math.min(255, px[at + i] + tint[i] * k);
        }
    }),
  );
}

function vector(g: CanvasRenderingContext2D, w: number, h: number, p: Pixels): void {
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) / 2 - 2;
  g.strokeStyle = GRID;
  g.beginPath();
  g.arc(cx, cy, r, 0, 7);
  g.moveTo(cx - r, cy);
  g.lineTo(cx + r, cy);
  g.moveTo(cx, cy - r);
  g.lineTo(cx, cy + r);
  g.stroke();
  // the hue of skin, whoever's it is, lies about this line
  g.strokeStyle = 'rgba(255,190,140,0.55)';
  g.beginPath();
  g.moveTo(cx, cy);
  g.lineTo(cx + Math.cos((123 * Math.PI) / 180) * r, cy - Math.sin((123 * Math.PI) / 180) * r);
  g.stroke();
  g.font = '9px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const [name, rgb] of [
    ['R', [255, 0, 0]],
    ['Y', [255, 255, 0]],
    ['G', [0, 255, 0]],
    ['C', [0, 255, 255]],
    ['B', [0, 0, 255]],
    ['M', [255, 0, 255]],
  ] as const) {
    const [u, v] = chroma(rgb[0], rgb[1], rgb[2]);
    const d = Math.hypot(u, v);
    g.fillStyle = `rgba(${rgb.join(',')},0.85)`;
    g.fillText(name, cx + (u / d) * (r - 7), cy - (v / d) * (r - 7));
  }
  // twice as large as the colours could go: finished pictures stay near the middle
  const scale = r * 2 * 1.8;
  const step = Math.max(1, Math.floor((p.width * p.height) / 60_000));
  glow(g, w, h, (px) => {
    for (let i = 0; i < p.width * p.height; i += step) {
      const [cr, cg, cb] = [p.data[i * 4], p.data[i * 4 + 1], p.data[i * 4 + 2]];
      const [u, v] = chroma(cr, cg, cb);
      const x = Math.round(cx + u * scale);
      const y = Math.round(cy - v * scale);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const at = (y * w + x) * 4;
      px[at] = Math.min(255, px[at] + 14 + cr * 0.12);
      px[at + 1] = Math.min(255, px[at + 1] + 14 + cg * 0.12);
      px[at + 2] = Math.min(255, px[at + 2] + 14 + cb * 0.12);
    }
  });
}

function histogram(g: CanvasRenderingContext2D, w: number, h: number, p: Pixels): void {
  const counts = [0, 1, 2].map(() => new Uint32Array(256));
  for (let i = 0; i < p.width * p.height; i++) for (let c = 0; c < 3; c++) counts[c][p.data[i * 4 + c]]++;
  // the ends hold what is burnt out or black: they must not flatten the rest
  const top = Math.max(1, ...counts.flatMap((c) => [...c.subarray(2, 253)]));
  g.globalCompositeOperation = 'lighter';
  counts.forEach((c, n) => {
    g.fillStyle = `rgba(${TINTS[n].join(',')},0.62)`;
    g.beginPath();
    g.moveTo(0, h);
    for (let v = 0; v < 256; v++) g.lineTo((v / 255) * w, h - Math.min(1, Math.sqrt(c[v] / top)) * (h - 2));
    g.lineTo(w, h);
    g.fill();
  });
  g.globalCompositeOperation = 'source-over';
}
