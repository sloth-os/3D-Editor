import type { ShotData } from '../../doc/types';
import type { EvaluatedScene } from '../../eval/evaluate';
import type { ExportRenderDocument } from '../../export/document';
import { projectToScreen, viewDepth, type Projection } from '../../export/screen';
import { finishFilm } from '../../look/finish';
import { lookLut } from '../../look/lut';
import { pictureStats, type PictureStats } from '../../look/measure';
import { displayOptions, finalLook, renderShotLinear } from '../../look/picture';
import { completeLook } from '../../look/settings';
import { multiply4 } from '../../math/mat4';
import type { Vec3 } from '../../math/types';
import { transformPoint3 } from '../../math/vec3';
import { luminance } from './rigs';

/*
 * What light does to the faces of a shot, measured on a small picture of it: how bright they are when the picture is
 * finished, how far the two sides of a face are apart, how they stand against what is behind them. On the pixels
 * of a face more light can be tried without rendering again: a face is near enough to matt, and its normals and
 * colour are known.
 */

const WIDTH = 200;

/** A face in the small picture. */
export interface MeasuredFace {
  actor: string;
  /** Height of the head as a share of the picture's. */
  size: number;
  /** Its pixels, their normals (world) and the colour of their surface (linear). */
  pixels: Uint32Array;
  normals: Float32Array;
  albedo: Float32Array;
  /** How light the skin is: the luminance of half of the face's surface is less. */
  skin: number;
  /** Pixels round the head that belong to somebody or something else. */
  around: Uint32Array;
}

/** Light tried on a face: from where (unit vector) and how much (linear RGB irradiance, W/m²). */
export interface TrialLight {
  towards: Vec3;
  color: Vec3;
}

export interface FaceLight {
  /** Mean brightness in the finished picture (0 … 1). */
  brightness: number;
  /** The brighter side against the darker one, as light (1 = the same). */
  ratio: number;
  /** Which side of the picture its light comes from: −1 left … 1 right. */
  side: number;
  /** Brightness of what is round the head. */
  around: number;
  /** Lean of the light on it: above 0 warm, below 0 cool. */
  warmth: number;
}

export class ShotLightProbe {
  readonly width: number;
  readonly height: number;
  readonly faces: MeasuredFace[];
  /** Everything the shot shows, evaluated at the frame. */
  readonly scene: EvaluatedScene;
  private readonly film: Float32Array;
  private readonly right: Vec3;
  /** Finishes light as the shot is finished: any number of pixels, what spreads between pixels left out. */
  private readonly show: (film: Float32Array, width: number, height: number) => Uint8ClampedArray;

  constructor(
    entry: ExportRenderDocument,
    shot: Pick<ShotData, 'id' | 'camera'>,
    frame: number,
    actors: readonly string[],
  ) {
    const { doc } = entry;
    const { resolution_x: rx, resolution_y: ry } = doc.getRender();
    const aspect = doc.getFilm().aspect ?? (rx > 0 && ry > 0 ? rx / ry : 16 / 9);
    this.width = WIDTH;
    this.height = Math.max(16, Math.min(640, Math.round(WIDTH / aspect)));
    const image = renderShotLinear(entry, shot, frame, {
      width: this.width,
      height: this.height,
      quality: 'draft',
      plain: true,
      aovs: ['depth', 'normal', 'object'],
    });
    this.film = image.film!.slice();
    this.scene = entry.evaluator.evaluate(frame, { forRender: true, shot: shot.id });
    const V = image.view!.view;
    this.right = [V[0], V[4], V[8]];
    const look = { ...finalLook(doc, shot.id) };
    const own = {
      ...completeLook(look),
      sharpen: 0,
      distortion: 0,
      aberration: 0,
      bloom: 0,
      halation: 0,
      diffusion: 0,
      vignette: 0,
    };
    const opts = { ...displayOptions(doc), plain: true, lut: lookLut(doc, own) };
    this.show = (f, w, h) => finishFilm(f, w, h, own, opts);
    this.faces = actors.flatMap((id) => this.find(id, image) ?? []);
  }

  private find(actor: string, image: ReturnType<typeof renderShotLinear>): MeasuredFace | null {
    const { width: w, height: h, scene } = this;
    const { depth, normal, object, objectTable } = image.aovs!;
    const view = image.view!;
    const V = view.view;
    const mine = new Set([actor]);
    // (parents come before or after their children: until nothing is added)
    for (let more = true; more;) {
      more = false;
      for (const o of scene.objects)
        if (o.data.parent && mine.has(o.data.parent) && !mine.has(o.id)) more = !!mine.add(o.id);
    }
    const rigged = scene.objects.find((o) => mine.has(o.id) && o.pose?.bones.has('head'));
    const head = rigged?.pose!.bones.get('head');
    if (!rigged || !head) return null;
    const p: Projection = {
      viewProj: view.viewProj,
      view: V,
      ortho: view.ortho,
      near: view.near,
      width: w,
      height: h,
    };
    const world = multiply4(rigged.worldMatrix, head.matrix);
    const middle = transformPoint3(world, [0, head.length * 0.45, 0]);
    const top = transformPoint3(world, [0, head.length, 0]);
    const front = transformPoint3(world, [0, head.length * 0.45, head.length]);
    const long = Math.hypot(top[0] - middle[0], top[1] - middle[1], top[2] - middle[2]) / 0.55;
    if (viewDepth(p, middle) - viewDepth(p, front) < -long * 0.25) return null;
    const at = projectToScreen(p, middle);
    const edge = projectToScreen(p, [
      middle[0] + V[1] * long * 0.5,
      middle[1] + V[5] * long * 0.5,
      middle[2] + V[9] * long * 0.5,
    ]);
    if (!at || !edge) return null;
    const radius = Math.abs(edge.y - at.y);
    if (radius < 1.2) return null;
    const pixels: number[] = [];
    const around: number[] = [];
    const normals: number[] = [];
    const albedo: number[] = [];
    const R2 = radius * 2.1;
    for (let y = Math.max(0, Math.floor(at.y - R2)); y <= Math.min(h - 1, at.y + R2); y++)
      for (let x = Math.max(0, Math.floor(at.x - R2)); x <= Math.min(w - 1, at.x + R2); x++) {
        const d = Math.hypot(x + 0.5 - at.x, y + 0.5 - at.y);
        if (d > R2) continue;
        const i = y * w + x;
        const id = objectTable![object![i]];
        if (!mine.has(id)) {
          if (d > radius && y < at.y + radius) around.push(i);
          continue;
        }
        if (d > radius * 0.72 || Math.abs(depth![i] - at.depth) > long) continue;
        const m = scene.byId.get(id)?.materials[0];
        const c = m?.base_color;
        // hair is no face
        if (!c || luminance([c[0], c[1], c[2]]) < 0.03) continue;
        pixels.push(i);
        albedo.push(c[0], c[1], c[2]);
        const [a, b, e] = [normal![i * 3], normal![i * 3 + 1], normal![i * 3 + 2]];
        normals.push(
          V[0] * a + V[1] * b + V[2] * e,
          V[4] * a + V[5] * b + V[6] * e,
          V[8] * a + V[9] * b + V[10] * e,
        );
      }
    if (pixels.length < 4) return null;
    const tones = pixels
      .map((_, k) => luminance([albedo[k * 3], albedo[k * 3 + 1], albedo[k * 3 + 2]]))
      .sort((x, y) => x - y);
    return {
      actor,
      size: (2 * radius) / h,
      pixels: Uint32Array.from(pixels),
      normals: Float32Array.from(normals),
      albedo: Float32Array.from(albedo),
      skin: tones[tones.length >> 1],
      around: Uint32Array.from(around),
    };
  }

  /** How the whole picture stands. */
  stats(): PictureStats {
    const { width, height } = this;
    return pictureStats({ width, height, data: this.show(this.film.slice(), width, height) });
  }

  /** A face with more light on it; `alone`: with that light and no other. */
  face(f: MeasuredFace, more: readonly TrialLight[] = [], alone = false): FaceLight {
    const n0 = f.pixels.length;
    const film = new Float32Array((n0 + f.around.length) * 4);
    [...f.pixels, ...f.around].forEach((i, k) => {
      const share = alone && k < n0 ? 0 : 1;
      for (let q = 0; q < 3; q++) film[k * 4 + q] = this.film[i * 4 + q] * share;
      film[k * 4 + 3] = 1;
    });
    const lit = new Float32Array(f.pixels.length);
    let across = 0;
    let sum = 0;
    let [red, blue] = [0, 0];
    f.pixels.forEach((_, k) => {
      const i = k * 4;
      const n: Vec3 = [f.normals[k * 3], f.normals[k * 3 + 1], f.normals[k * 3 + 2]];
      for (const l of more) {
        const c = Math.max(0, n[0] * l.towards[0] + n[1] * l.towards[1] + n[2] * l.towards[2]) / Math.PI;
        if (!c) continue;
        for (let q = 0; q < 3; q++) film[i + q] += c * l.color[q] * f.albedo[k * 3 + q];
      }
      const a = luminance([f.albedo[k * 3], f.albedo[k * 3 + 1], f.albedo[k * 3 + 2]]);
      lit[k] = luminance([film[i], film[i + 1], film[i + 2]]) / Math.max(0.02, a);
      red += film[i] / Math.max(0.02, f.albedo[k * 3]);
      blue += film[i + 2] / Math.max(0.02, f.albedo[k * 3 + 2]);
      sum += lit[k];
      across += lit[k] * (n[0] * this.right[0] + n[1] * this.right[1] + n[2] * this.right[2]);
    });
    const sorted = lit.slice().sort();
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    const data = this.show(film, n0 + f.around.length, 1);
    const mean = (from: number, to: number): number => {
      let s = 0;
      for (let i = from; i < to; i++)
        s += (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255;
      return to > from ? s / (to - from) : 0;
    };
    return {
      brightness: mean(0, n0),
      ratio: at(0.85) / Math.max(1e-5, at(0.15)),
      side: Math.max(-1, Math.min(1, (3 * across) / Math.max(1e-6, sum))),
      around: mean(n0, n0 + f.around.length),
      warmth: (red - blue) / Math.max(1e-6, red + blue),
    };
  }

  /** Where most of the light on a face comes from (unit vector), and how clearly (0: from everywhere … 1). */
  from(f: MeasuredFace): { towards: Vec3; clear: number } {
    const n = f.pixels.length;
    // light = base + slope · normal, by least squares
    const M = Array.from({ length: 4 }, () => new Float64Array(5));
    let mean = 0;
    for (let k = 0; k < n; k++) {
      const i = f.pixels[k] * 4;
      const a = luminance([f.albedo[k * 3], f.albedo[k * 3 + 1], f.albedo[k * 3 + 2]]);
      const e = luminance([this.film[i], this.film[i + 1], this.film[i + 2]]) / Math.max(0.02, a);
      mean += e / n;
      const row = [1, f.normals[k * 3], f.normals[k * 3 + 1], f.normals[k * 3 + 2]];
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) M[r][c] += row[r] * row[c];
        M[r][4] += row[r] * e;
      }
    }
    for (let r = 0; r < 4; r++) M[r][r] += 1e-3 * n;
    for (let r = 0; r < 4; r++)
      for (let q = 0; q < 4; q++) {
        if (q === r) continue;
        const k = M[q][r] / M[r][r];
        for (let c = r; c < 5; c++) M[q][c] -= k * M[r][c];
      }
    const s: Vec3 = [M[1][4] / M[1][1], M[2][4] / M[2][2], M[3][4] / M[3][3]];
    const l = Math.hypot(...s);
    return {
      towards: l > 1e-9 ? [s[0] / l, s[1] / l, s[2] / l] : [0, 0, 1],
      clear: Math.min(1, l / Math.max(1e-6, mean)),
    };
  }
}
