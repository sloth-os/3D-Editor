import type { MaterialData } from '../doc/types';
import type { FilmShadow } from './film-shadows';
import type { ShadowMap } from './shadows';

/*
 * What the film camera sees on a surface beyond the plain shading of the rasterizer (raster.ts): light
 * that goes a little way under the skin, light through leaves and paper, a clear coat, the soft rim of
 * cloth, the shine along strands of hair, and the steps of light of a drawn look.
 *
 * The rasterizer works out for every lamp where it is, how strong it is and how much of it arrives, and
 * leaves these numbers in `lit`; `shade` goes over the lamps once more and adds what they do here. Only
 * materials that ask for something pay for it.
 */

/**
 * Numbers of a lamp in `FilmShader.lit`: the unit direction to it, its strength, the share that arrives, and
 * its light per channel (with what its pattern lets through).
 */
export const LIT_STRIDE = 8;
/** Kind of a sun in the packed list of lamps (raster.ts LIGHT_SUN). */
const SUN = 3;
/** The share of a lamp that was not looked up: the surface is turned away from it. */
export const UNKNOWN = -1;
const INV_PI = 1 / Math.PI;

/** How far light goes under a surface that does not say so (metres). */
export const SUBSURFACE_RADIUS = 0.01;
/** What comes out again of the light under a skin: mostly red. */
export const SUBSURFACE_COLOR: readonly [number, number, number] = [1, 0.36, 0.22];

/** What a material asks of the film camera's shading (linear colours). */
export interface FilmSurface {
  subsurface: number;
  radius: number;
  sr: number;
  sg: number;
  sb: number;
  /** Light from behind; its colour is the surface's own when `through` is null. */
  translucency: number;
  through: readonly [number, number, number] | null;
  coat: number;
  coatRoughness: number;
  sheen: number;
  hr: number;
  hg: number;
  hb: number;
  strand: number;
  /** Ribbons of hair: a head before the light glows at its edge. */
  hair: boolean;
  /** Leaves cut out of cards: the cards have normals of the crown, which may turn away from the eye. */
  card: boolean;
}

/** How deep light goes into a crown (metres), and how far round its edge. */
const CROWN_REACH = 0.9;
const CROWN_WRAP = 0.3;

/** How deep light goes into hair (metres), and how far round its edge. */
const HAIR_REACH = 0.014;
const HAIR_WRAP = 0.35;
const HAIR_TAP = 0.009;

const share = (x: number | undefined) => (typeof x === 'number' && x > 0 ? Math.min(1, x) : 0);

/** The film camera's part of a material; null when it asks for nothing. */
export function filmSurface(m: MaterialData): FilmSurface | null {
  const subsurface = share(m.subsurface_weight) * (1 - share(m.metallic)) * (1 - share(m.transmission));
  const translucency = share(m.translucency) * (1 - share(m.transmission));
  const coat = share(m.coat_weight);
  const sheen = share(m.sheen_weight);
  const strand = share(m.strand_shine);
  if (!(subsurface || translucency || coat || sheen || strand)) return null;
  const radius = m.subsurface_radius ?? SUBSURFACE_RADIUS;
  const c = m.subsurface_color ?? SUBSURFACE_COLOR;
  const t = m.sheen_tint ?? [1, 1, 1];
  return {
    subsurface,
    radius: radius > 0 ? radius : SUBSURFACE_RADIUS,
    sr: share(c[0]),
    sg: share(c[1]),
    sb: share(c[2]),
    translucency,
    through: translucency && m.subsurface_color ? m.subsurface_color : null,
    coat,
    coatRoughness: share(m.coat_roughness),
    sheen,
    hr: Math.max(0, t[0]),
    hg: Math.max(0, t[1]),
    hb: Math.max(0, t[2]),
    strand,
    hair: strand > 0 && m.strands === true,
    card: translucency > 0 && !!m.textures?.alpha?.image,
  };
}

/** The steps of light of a drawn look. */
export interface Toon {
  steps: number;
  softness: number;
}

/** 0 at `a`, 1 at `b` (which may be the smaller one), softly between. */
const smooth = (a: number, b: number, x: number): number => {
  const s = (x - a) / (b - a);
  const t = s > 0 ? (s < 1 ? s : 1) : 0;
  return t * t * (3 - 2 * t);
};

/**
 * Light of 0…1 in steps: dark below the first, and bright from well before the surface faces the lamp. The
 * edges are at least `least` wide, a pixel of the picture, or they would be jagged.
 */
export function toonLight({ steps, softness }: Toon, x: number, least = 0): number {
  const n = Math.max(1, Math.round(steps) - 1);
  const gap = 0.6 / n;
  const w = Math.min(0.5 * gap, Math.max(least, 0.006 + 0.5 * softness * Math.min(gap, 0.3)));
  let sum = 0;
  for (let k = 0; k < n; k++) {
    // (the first edge stays on the lit side of zero: past it there is no light to be soft with)
    const at = 0.1 + k * gap;
    sum += smooth(Math.max(0, at - w), at + w, x);
  }
  return sum / n;
}

/** Share of the light from all sides that keeps its direction in a drawn look: flat, but not without form. */
export const TOON_AMBIENT = 0.35;
/** The shadow side of a drawn look is a little cooler. */
export const TOON_SHADE: readonly [number, number, number] = [0.9, 0.97, 1.12];

/** Width of the velvet lobe (the path tracer's, pathtrace/bsdf.ts). */
const SHEEN_POWER = 2;

function sheenLobe(ndh: number, ndl: number, ndv: number): number {
  const s2 = 1 - ndh * ndh;
  const D = ((2 + SHEEN_POWER) * (s2 > 0 ? Math.pow(s2, SHEEN_POWER / 2) : 0)) / (2 * Math.PI);
  return D / (4 * (ndl + ndv - ndl * ndv) + 1e-4);
}

/** How much a velvet surface gives back of the light from all sides, by how squarely it is seen. */
const sheenAlbedo = (ndv: number): number => {
  const x = 1 - (ndv > 0 ? (ndv < 1 ? ndv : 1) : 0);
  return 0.06 + 0.34 * x * x * x;
};

/** Microfacets (GGX) times visibility for roughness squared `a`. */
function glossLobe(ndh: number, ndl: number, ndv: number, a: number): number {
  const aa = a * a;
  const d = ndh * ndh * (aa - 1) + 1;
  const D = aa / (Math.PI * d * d);
  const gv = ndl * Math.sqrt(ndv * ndv * (1 - aa) + aa);
  const gl = ndv * Math.sqrt(ndl * ndl * (1 - aa) + aa);
  return (D * 0.5) / (gv + gl + 1e-5);
}

const schlick = (f0: number, c: number): number => {
  const x = c < 1 ? 1 - c : 0;
  const x2 = x * x;
  return f0 + (1 - f0) * x2 * x2 * x;
};

/** Brightest highlight of a coat: a lamp in an eye glints, it does not burn a hole into the picture. */
const MOST_GLOSS = 12;
/** Narrowest highlight (roughness squared), which holds still from frame to frame. */
const LEAST_GLOSS = 0.02;

/**
 * How much of a lamp's highlight counts where a smooth normal turns away from the viewer (`ndv`) on a face that is
 * seen by `square` (1 head on … 0 edge on). A round thing of a few faces shows its rim on a strip many times too
 * broad: a grazing glint, a hairline on the round thing itself, would shine from half a face.
 */
export function rimShare(ndv: number, square: number): number {
  if (ndv >= square || ndv >= 0.4) return 1;
  if (ndv <= 0) return 0;
  const share = ndv / square;
  return share + (1 - share) * smooth(0.15, 0.4, ndv);
}

/** Most that is added to the width of a highlight (roughness to the fourth power). */
const MOST_SPREAD = 0.18;

/**
 * What a highlight gets wider by (added to roughness to the fourth power) where the normal turns within an output
 * pixel; `turn2` is the square of its change from pixel to pixel, along both sides. The lobe then covers what
 * the pixel covers: small round things shine steadily and do not glitter from frame to frame (Tokuyoshi and
 * Kaplanyan 2019, "Improved Geometric Specular Antialiasing").
 */
export const highlightSpread = (turn2: number): number => Math.min(MOST_SPREAD, 0.5 * turn2);

export interface ShadePoint {
  nx: number;
  ny: number;
  nz: number;
  vx: number;
  vy: number;
  vz: number;
  px: number;
  py: number;
  pz: number;
  ndv: number;
  /** Share of the highlights of lamps that counts ({@link rimShare}). */
  rim: number;
  /** What highlights and reflections get wider by ({@link highlightSpread}). */
  spread: number;
  /** Diffuse colour, reflectance seen head on, roughness. */
  dr: number;
  dg: number;
  db: number;
  f0r: number;
  f0g: number;
  f0b: number;
  rough: number;
  /** Direction of the strands (unit, along the surface). */
  tx: number;
  ty: number;
  tz: number;
  /** Size of an output pixel at the point (metres). */
  pixel: number;
  /** How far the normal turns from a pixel to the next (steps of light only). */
  turn: number;
  /** On a leaf of a crown whose normals are those of the crown. */
  crown: boolean;
}

export class FilmShader {
  /** What the rasterizer knows of every lamp at the point (`LIT_STRIDE` each). */
  lit = new Float64Array(0);
  readonly at: ShadePoint = {
    nx: 0,
    ny: 0,
    nz: 1,
    vx: 0,
    vy: 0,
    vz: 1,
    px: 0,
    py: 0,
    pz: 0,
    ndv: 1,
    rim: 1,
    spread: 0,
    dr: 0,
    dg: 0,
    db: 0,
    f0r: 0,
    f0g: 0,
    f0b: 0,
    rough: 0.5,
    tx: 0,
    ty: 0,
    tz: 1,
    pixel: 0,
    turn: 0,
    crown: false,
  };
  /** Light of all sides on the point (radiance), and what a coat mirrors. */
  readonly around = new Float64Array(3);
  readonly mirrored = new Float64Array(3);
  /** Added light (rgb), the part of it that comes from all sides (rgb), the share of the plain shading kept. */
  readonly out = new Float64Array(7);
  private readonly through = new Float64Array(3);

  constructor(readonly toon: Toon | null) {}

  /** Room for the numbers of `lamps` lamps. */
  prepare(lamps: number): void {
    if (this.lit.length < lamps * LIT_STRIDE) this.lit = new Float64Array(lamps * LIT_STRIDE);
  }

  /**
   * Into `through`: the share of a lamp's light, per channel, that gets through whatever lies before the
   * point, by how thick that is. Skin a few millimetres thick lets some red through, a head none.
   */
  private seep(film: FilmShadow, s: FilmSurface, lx: number, ly: number, lz: number): void {
    const { px, py, pz, pixel } = this.at;
    const out = this.through;
    out[0] = out[1] = out[2] = 0;
    // a few places across the way of the light: the map is coarse against an ear
    const r = s.radius;
    const taps = pixel < r ? 5 : 1;
    let ux = -ly;
    let uy = lx;
    const ul = Math.sqrt(ux * ux + uy * uy);
    if (ul > 1e-3) {
      ux /= ul;
      uy /= ul;
    } else {
      ux = 1;
      uy = 0;
    }
    const wx = -lz * uy;
    const wy = lz * ux;
    const wz = lx * uy - ly * ux;
    const step = 0.5 * r;
    for (let i = 0; i < taps; i++) {
      const a = i === 1 ? step : i === 2 ? -step : 0;
      const b = i === 3 ? step : i === 4 ? -step : 0;
      const t = film.ahead(px + ux * a + wx * b, py + uy * a + wy * b, pz + wz * b);
      if (t > 8 * r) continue;
      out[0] += Math.exp(-t / (r * s.sr + 1e-6));
      out[1] += Math.exp(-t / (r * s.sg + 1e-6));
      out[2] += Math.exp(-t / (r * s.sb + 1e-6));
    }
    out[0] /= taps;
    out[1] /= taps;
    out[2] /= taps;
  }

  /**
   * What the lamps of the packed list `L` and the light around do to a surface `s` here, into `out`. The
   * plain shading has left out its diffuse light by `keepsDiffuse(s)`, and with steps of light all lamps.
   */
  shade(
    s: FilmSurface | null,
    L: Float64Array,
    stride: number,
    count: number,
    maps: (ShadowMap | null)[] | null,
    glints: Float64Array | null = null,
  ): void {
    const p = this.at;
    const out = this.out;
    out.fill(0);
    out[6] = 1;
    const { nx, ny, nz, vx, vy, vz, dr, dg, db, tx, ty, tz } = p;
    const ndv = p.ndv > 1e-3 ? p.ndv : 1e-3;
    const { toon, lit, around } = this;
    const sub = s ? s.subsurface : 0;
    const thin = s ? s.translucency : 0;
    const coat = s ? s.coat : 0;
    const sheen = s ? s.sheen : 0;
    const strand = s ? s.strand : 0;
    const cw = coat ? Math.max(LEAST_GLOSS, s!.coatRoughness * s!.coatRoughness) : 0;
    const th = s?.through;
    const tr = th ? th[0] : dr;
    const tg = th ? th[1] : dg;
    const tb = th ? th[2] : db;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < count; i++) {
      const o = i * LIT_STRIDE;
      const e = lit[o + 3];
      if (!(e > 0)) continue;
      const lx = lit[o];
      const ly = lit[o + 1];
      const lz = lit[o + 2];
      const vis = lit[o + 4];
      const glint = glints === null ? 1 : glints[i];
      const ndl = nx * lx + ny * ly + nz * lz;
      const er = lit[o + 5] * e;
      const eg = lit[o + 6] * e;
      const eb = lit[o + 7] * e;
      const seen = vis > 0 ? vis : 0;
      let hx = lx + vx;
      let hy = ly + vy;
      let hz = lz + vz;
      const hl = 1 / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1);
      hx *= hl;
      hy *= hl;
      hz *= hl;
      const ndh = nx * hx + ny * hy + nz * hz;
      const crown = p.crown && s !== null && s.card;
      if (thin > 0 && ndl < (crown ? CROWN_WRAP : 0)) {
        // from behind: through a leaf, not through the wood behind it. In a crown it goes from leaf to leaf, so
        // that the rim of a tree before the sun glows
        const film = maps?.[i]?.film;
        const t = film ? film.ahead(p.px, p.py, p.pz) : 0;
        const reach = crown ? Math.max(CROWN_REACH, s!.radius) : s!.radius;
        const back = crown ? (CROWN_WRAP - ndl) / (1 + CROWN_WRAP) : -ndl;
        let k = film ? Math.exp(-t / reach) * back * thin * INV_PI : 0;
        if (toon) k = toonLight(toon, k * Math.PI) * thin * INV_PI;
        r += er * k * tr;
        g += eg * k * tg;
        b += eb * k * tb;
      }
      if (toon) {
        if (ndl <= 0) continue;
        const x = sub > 0 ? (ndl + 0.12) / 1.12 : ndl;
        // (a shadow keeps a narrow half-shadow: its edge is as smooth as the maps make it)
        const step =
          toonLight(toon, x, 0.6 * p.turn) * smooth(0.3, 0.7, seen) * 0.85 * INV_PI * (1 - 0.5 * thin);
        r += er * dr * step;
        g += eg * dg * step;
        b += eb * db * step;
        if (seen <= 0) continue;
        const soft = 0.004 + 0.05 * toon.softness + 0.5 * p.turn;
        // one clear highlight, as wide as the surface is rough
        const rough = coat > 0.3 ? s!.coatRoughness : strand > 0 ? 0.6 : p.rough;
        const shine = coat > 0.3 ? coat : (1 - rough) * (1 - rough);
        if (shine > 0.08) {
          const width = 0.02 + 0.3 * rough * rough;
          const k = smooth(1 - width - 0.4 * soft, 1 - width + 0.4 * soft, ndh) * seen * shine * 0.5 * glint;
          const f = coat > 0.3 ? 0.5 : 0;
          r += er * k * (0.2 + p.f0r + f);
          g += eg * k * (0.2 + p.f0g + f);
          b += eb * k * (0.2 + p.f0b + f);
        }
        // a lit edge on the side of the lamp
        const edge =
          smooth(0.68 - soft, 0.7 + soft, 1 - ndv) * smooth(0.05, 0.25, ndl) * seen * 0.22 * INV_PI;
        r += er * edge * (dr + 0.15);
        g += eg * edge * (dg + 0.15);
        b += eb * edge * (db + 0.15);
        continue;
      }
      if (sub > 0 && ndl > -0.95) {
        const q = this.through;
        const film = maps?.[i]?.film ?? null;
        // past the edge of the light the skin is lit from beside: by what falls on a place just over it
        const beside = smooth(0.25, 0, ndl);
        let near = seen;
        if (film === null) near = 1;
        else if (beside > 0) {
          const up = s!.radius;
          const v = film.visibility(p.px + nx * up, p.py + ny * up, p.pz + nz * up, lx, ly, lz, lx, ly, lz);
          near = seen + (v - seen) * beside;
        }
        // and what is thin glows against the lamp
        const lean = film !== null && ndl < -0.05 ? -ndl * smooth(-0.05, -0.4, ndl) : 0;
        if (lean > 0) this.seep(film!, s!, lx, ly, lz);
        // what is half in the shadow is redder: the red goes further
        const soft = near > 0 && near < 1 ? Math.sqrt(near) - near : 0;
        const k = sub * INV_PI;
        for (let c = 0; c < 3; c++) {
          const col = c === 0 ? s!.sr : c === 1 ? s!.sg : s!.sb;
          const w = 0.45 * col;
          const d = (ndl + w) / (1 + w);
          const v = near + soft * 0.5 * col;
          const lightHere = (d > 0 ? d * v : 0) + (lean > 0 ? 0.5 * lean * q[c] : 0);
          const add = k * lightHere;
          if (c === 0) r += er * dr * add;
          else if (c === 1) g += eg * dg * add;
          else b += eb * db * add;
        }
      }
      if (strand > 0 && s!.hair && ndl < HAIR_WRAP) {
        // light from behind comes through the outermost hairs, most of it straight on, in their own colour
        const film = maps?.[i]?.film;
        // (a few places across the way of the light: the steps of its map would show)
        let thin = 0;
        if (film) {
          const [ux, uy, uz] = Math.abs(lz) < 0.9 ? [-ly, lx, 0] : [0, -lz, ly];
          const ul = HAIR_TAP / (Math.hypot(ux, uy, uz) || 1);
          const [wx, wy, wz] = [ly * uz - lz * uy, lz * ux - lx * uz, lx * uy - ly * ux];
          for (let q = 0; q < 5; q++) {
            const a = ul * (q === 1 ? 1 : q === 2 ? -1 : 0);
            const c = ul * (q === 3 ? 1 : q === 4 ? -1 : 0);
            const t = film.ahead(p.px + ux * a + wx * c, p.py + uy * a + wy * c, p.pz + uz * a + wz * c);
            if (t < 6 * HAIR_REACH) thin += 0.2 * Math.exp(-t / HAIR_REACH);
          }
        }
        if (thin > 0) {
          const ahead = -(vx * lx + vy * ly + vz * lz);
          const on = ahead > 0 ? ahead * ahead * ahead : 0;
          // (short fur lies on a skin that lets no light through: less comes of it than of hair that hangs free)
          const k = thin * Math.min(1, strand / 0.8) ** 1.5 * smooth(HAIR_WRAP, -0.4, ndl) * INV_PI;
          r += er * k * (0.4 * dr + 1.1 * on * Math.sqrt(dr) * (0.25 + dr));
          g += eg * k * (0.4 * dg + 1.1 * on * Math.sqrt(dg) * (0.25 + dg));
          b += eb * k * (0.4 * db + 1.1 * on * Math.sqrt(db) * (0.25 + db));
        }
      }
      if (strand > 0) {
        // two shines, as hair has: a pale one towards the tip, a wider one in its own colour towards the root
        const around1 = seen * smooth(-0.15, 0.55, ndl);
        if (around1 > 0) {
          const th = tx * hx + ty * hy + tz * hz;
          const a = th - 0.1 * ndh;
          const c = th + 0.16 * ndh;
          const sa = 1 - a * a;
          const sc = 1 - c * c;
          const pale = sa > 0 ? Math.pow(sa, 46) : 0;
          const own = sc > 0 ? Math.pow(sc, 9) : 0;
          const k = strand * around1 * INV_PI;
          const f = 0.05 + 0.2 * schlick(0, vx * hx + vy * hy + vz * hz);
          r += er * k * (pale * f * 1.5 + own * (0.5 * dr + 0.004));
          g += eg * k * (pale * f * 1.5 + own * (0.5 * dg + 0.003));
          b += eb * k * (pale * f * 1.5 + own * (0.5 * db + 0.003));
        }
      }
      if (ndl <= 0 || seen <= 0) continue;
      if (sheen > 0) {
        const k = sheen * sheenLobe(ndh, ndl, ndv) * ndl * seen;
        r += er * k * s!.hr;
        g += eg * k * s!.hg;
        b += eb * k * s!.hb;
      }
      if (coat > 0 && ndh > 0) {
        // as wide as the lamp looks from here
        const lamp = L[i * stride] === SUN ? 0.005 : Math.sqrt(L[i * stride + 12] * e) * 0.7;
        const a = Math.min(1, cw + lamp);
        const f = schlick(0.04, vx * hx + vy * hy + vz * hz);
        const k = coat * Math.min(MOST_GLOSS, f * glossLobe(ndh, ndl, ndv, a)) * p.rim * ndl * seen * glint;
        r += er * k;
        g += eg * k;
        b += eb * k;
      }
    }
    // the light around
    let ar = 0;
    let ag = 0;
    let ab = 0;
    if (coat > 0) {
      const f = coat * schlick(0.04, ndv) * (1 - 0.6 * s!.coatRoughness);
      ar += this.mirrored[0] * f;
      ag += this.mirrored[1] * f;
      ab += this.mirrored[2] * f;
      out[6] *= 1 - f;
    }
    if (sheen > 0) {
      const k = sheen * sheenAlbedo(ndv);
      ar += around[0] * k * s!.hr;
      ag += around[1] * k * s!.hg;
      ab += around[2] * k * s!.hb;
      out[6] *= 1 - k * Math.min(1, Math.max(s!.hr, s!.hg, s!.hb));
    }
    if (thin > 0) {
      const k = 0.35 * thin;
      ar += around[0] * k * tr;
      ag += around[1] * k * tg;
      ab += around[2] * k * tb;
    }
    if (strand > 0) {
      const k = 0.35 * strand * sheenAlbedo(ndv);
      ar += around[0] * k;
      ag += around[1] * k;
      ab += around[2] * k;
    }
    out[0] = r + ar;
    out[1] = g + ag;
    out[2] = b + ab;
    out[3] = ar;
    out[4] = ag;
    out[5] = ab;
  }
}

/** Share of the plain diffuse light a surface keeps: the rest is laid on by `FilmShader.shade`. */
export const keepsDiffuse = (s: FilmSurface): number => (1 - s.subsurface) * (1 - 0.5 * s.translucency);
/** Share of its plain highlight. */
export const keepsGloss = (s: FilmSurface): number => 1 - 0.85 * s.strand;

/**
 * Per vertex of a mesh, the direction its strands run in over the surface (unit, world space): along v of
 * its UV map. Null without a map: then they run down the object.
 */
export function strandDirections(
  indices: ArrayLike<number>,
  uvs: ArrayLike<number> | null,
  positions: Float64Array,
): Float64Array | null {
  if (!uvs) return null;
  const out = new Float64Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    const u1 = uvs[b * 2] - uvs[a * 2];
    const v1 = uvs[b * 2 + 1] - uvs[a * 2 + 1];
    const u2 = uvs[c * 2] - uvs[a * 2];
    const v2 = uvs[c * 2 + 1] - uvs[a * 2 + 1];
    const det = u1 * v2 - u2 * v1;
    if (!(Math.abs(det) > 1e-12)) continue;
    const s = det > 0 ? 1 : -1;
    for (let k = 0; k < 3; k++) {
      const p = positions[a * 3 + k];
      const d = s * (u1 * (positions[c * 3 + k] - p) - u2 * (positions[b * 3 + k] - p));
      out[a * 3 + k] += d;
      out[b * 3 + k] += d;
      out[c * 3 + k] += d;
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i], out[i + 1], out[i + 2]);
    if (l > 0) for (let k = 0; k < 3; k++) out[i + k] /= l;
    else out[i + 2] = 1;
  }
  return out;
}
