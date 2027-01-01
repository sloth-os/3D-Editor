import { type MeshPaint, type PaintPixels, type SurfaceAtlas, type Vec3 } from '@3d-editor/core';

/*
 * The painting as a flat picture under the UV map: the colour of each face's material with the paint over
 * it. While a brush moves only the rows it touched are drawn anew.
 */

let curve: Uint8ClampedArray | null = null;
/** 16-bit linear light to a byte as screens show it. */
function screenByte(x: number): number {
  if (!curve) {
    curve = new Uint8ClampedArray(4097);
    for (let i = 0; i <= 4096; i++) {
      const v = i / 4096;
      curve[i] = 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
    }
  }
  return curve[x >= 1 ? 4096 : Math.round(x * 4096)];
}

export class PaintPicture {
  readonly canvas = document.createElement('canvas');
  private image: ImageData | null = null;
  private of: MeshPaint | null = null;

  /** `below`: the colour of every face without paint, linear. */
  show(paint: MeshPaint, below: (face: number) => Readonly<Vec3>): void {
    if (this.of === paint) return;
    this.of = paint;
    this.below = below;
    const { size } = paint;
    this.canvas.width = this.canvas.height = size;
    this.image = new ImageData(size, size);
    this.draw(paint.pixels(), paint.atlas(), null);
  }
  private below: (face: number) => Readonly<Vec3> = () => [0.8, 0.8, 0.8];

  /** Texels that a brush changed (places in the atlas's lists), or all. */
  draw(p: PaintPixels, atlas: SurfaceAtlas, index: Int32Array | null): void {
    const { image } = this;
    const g = this.canvas.getContext('2d');
    if (!image || !g || atlas.size !== image.width) return;
    const { data, width } = image;
    let [low, high] = [width, -1];
    const n = index ? index.length : atlas.texels.length;
    for (let i = 0; i < n; i++) {
      const k = index ? index[i] : i;
      const t = atlas.texels[k];
      const c = this.below(atlas.face[atlas.tri[k]]);
      for (let d = 0; d < 3; d++)
        data[t * 4 + d] = screenByte((c[d] * p.keep[t * 3 + d] + p.add[t * 3 + d]) / 65535);
      data[t * 4 + 3] = 255;
      const y = Math.floor(t / width);
      if (y < low) low = y;
      if (y > high) high = y;
    }
    if (high >= low) g.putImageData(image, 0, 0, 0, low, width, high - low + 1);
  }
}
