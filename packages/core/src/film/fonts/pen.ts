/** Why a font file cannot be read, in words. */
export class FontError extends Error {}

/** Points one letter may have when its curves are parted. */
const MAX_POINTS = 60_000;

/** Draws glyph `glyph` of a file with a pen. */
export type OutlineSource = (glyph: number, pen: Pen) => void;

/** Takes the moves, lines and curves of a letter and gives closed outlines of straight pieces. */
export class Pen {
  private readonly out: Float64Array[] = [];
  private points: number[] = [];
  private total = 0;
  private x = 0;
  private y = 0;

  /** `tolerance`: how far a straight piece may be off its curve, in the face's units. */
  constructor(private readonly tolerance: number) {}

  private put(x: number, y: number): void {
    if (++this.total > MAX_POINTS) throw new FontError('one of its letters has too many points');
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new FontError('one of its letters is damaged');
    this.points.push(x, y);
    this.x = x;
    this.y = y;
  }

  move(x: number, y: number): void {
    this.close();
    this.put(x, y);
  }

  line(x: number, y: number): void {
    if (x !== this.x || y !== this.y) this.put(x, y);
  }

  private pieces(bend: number): number {
    return Math.min(64, Math.max(1, Math.ceil(Math.sqrt(bend / this.tolerance))));
  }

  quad(cx: number, cy: number, x: number, y: number): void {
    const [x0, y0] = [this.x, this.y];
    const dx = x0 - 2 * cx + x;
    const dy = y0 - 2 * cy + y;
    const n = this.pieces(Math.sqrt(dx * dx + dy * dy) / 4);
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const u = 1 - t;
      this.put(u * u * x0 + 2 * u * t * cx + t * t * x, u * u * y0 + 2 * u * t * cy + t * t * y);
    }
    this.line(x, y);
  }

  cubic(ax: number, ay: number, bx: number, by: number, x: number, y: number): void {
    const [x0, y0] = [this.x, this.y];
    const d1 = (x0 - 2 * ax + bx) ** 2 + (y0 - 2 * ay + by) ** 2;
    const d2 = (ax - 2 * bx + x) ** 2 + (ay - 2 * by + y) ** 2;
    const n = this.pieces(Math.sqrt(Math.max(d1, d2)) * 0.75);
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const u = 1 - t;
      const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      this.put(p * x0 + q * ax + r * bx + s * x, p * y0 + q * ay + r * by + s * y);
    }
    this.line(x, y);
  }

  close(): void {
    if (this.points.length >= 6) this.out.push(Float64Array.from(this.points));
    this.points = [];
  }

  done(): Float64Array[] {
    this.close();
    return this.out;
  }
}
