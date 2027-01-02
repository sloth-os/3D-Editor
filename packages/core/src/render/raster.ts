import {
  STRAND_COUNTS,
  StrandCover,
  strandFade,
  strandGain,
  strandShare,
  withoutStrands,
} from './strand-cover';
import type { PaneShade } from './film-drops';
import type { GroundShade } from './film-ground';
import type { PrintShade } from './film-prints';
import { blow, type Breeze } from '../instancing/sway';
import type { Mat4, Vec3 } from '../math/types';
import { invert4, normalMatrix4 } from '../math/mat4';
import type { MeshData } from '../mesh/types';
import { meshBounds } from '../mesh/types';
import { buildRenderBuffers, type RenderBuffers } from '../mesh/render-buffers';
import { drawDepths, LEFT_OUT, ONE_SIDED } from './quick-depths';
import { PATTERN_STRIDE, rampPattern, samplePattern, type CompiledProcedural } from '../material/procedural';
import { bumpNormal, compiledCoord, type ProceduralSurface } from '../material/surface';
import { cloudsBefore, evalSkyIrradiance, sampleSkyModel, type SkyModel } from './sky';
import { mirroredIn, type WaterShade } from './water';
import {
  envBRDF,
  environmentIrradiance,
  sampleEnvironmentLighting,
  type EnvironmentLighting,
} from './env-light';
import type { RenderView } from './view';
import type { BounceField } from './film-bounce';
import type { SkyPlaces, SkyShade } from './film-sky-shade';
import { mistShare, type GroundMist } from './film-air';
import {
  FilmShader,
  keepsDiffuse,
  keepsGloss,
  LIT_STRIDE,
  highlightSpread,
  rimShare,
  strandDirections,
  TOON_AMBIENT,
  TOON_SHADE,
  UNKNOWN,
  type FilmSurface,
} from './film-shade';
import { sampleMirror, type MirrorField } from './film-mirror';
import { patternAt, type LampPattern } from './light-pattern';
import { shadowVisibility, type ShadowMap } from './shadows';
import {
  MapSampler,
  type MipLevel,
  type SurfaceMap,
  SRGB_TO_LINEAR,
  paintMaps,
  spreadRoughness,
  undeformedNormals,
  type SurfaceMaps,
} from './textures';

/*
 * Z-buffered triangle rasterizer with perspective-correct attribute interpolation.
 *
 * - Geometry is transformed per object, triangles are drawn front to back (cheap early depth
 *   rejection, every visible sample is shaded about once).
 * - Clipping happens in homogeneous clip space against the near plane and a guard band.
 * - Depth is stored as 1/w for perspective views (uniform relative precision, independent of the
 *   near plane) and as 1 − z_ndc for orthographic ones; larger is closer.
 * - Shading is forward, per sample (or with `msaa` once per output pixel and triangle, coverage
 *   and depth staying per sample); supersampling and resolve happen in the caller.
 * - Opt-in extras for the caller: shadow maps per light (`shadowMaps`), the ambient share of every
 *   sample for ambient occlusion (`ambientShare`) and the nearest covered sample of every output
 *   pixel (`pixels`: depth, normal, object) for AOV passes; a depth-only mode renders shadow maps.
 */

export const SHADE_MATERIAL = 0;
export const SHADE_SOLID = 1;
/**
 * Depth only (shadow maps): opaque and alpha-clipped surfaces write depth, nothing is shaded, glass
 * and alpha-blended surfaces are skipped (they cast no shadow).
 */
export const SHADE_DEPTH = 2;

/**
 * The nearest covered sample of every output pixel (`Rasterizer.pixels`): its depth key (as the
 * depth buffer's, 0 = nothing), world-space unit normal (3 per pixel) and object index.
 */
export interface PixelBuffers {
  width: number;
  height: number;
  key: Float32Array;
  normal: Float32Array;
  object: Uint32Array | null;
  /**
   * Which triangle of which drawn item each pixel shows (`Rasterizer.itemIndex`, 0 = nothing): with them
   * a surface that lets more light through than it stops (a window) is not what the pixel shows.
   */
  tri?: Uint32Array;
  item?: Uint32Array;
}

/**
 * Shading cache values per output pixel (msaa): rgb, transmittance rgb, ambient rgb, normal xyz and
 * the packed ambient share (-1 when not tracked).
 */
const SHADE_VALUES = 13;
/** Width (radians) the clouds before stars and a moon are seen with. */
const CLOUD_LOOK = 0.002;

/**
 * Packs a sample's ambient share (ambient radiance / its colour, per channel, 0..1) into 3 × 10 bits.
 */
function packAmbient(ar: number, ag: number, ab: number, r: number, g: number, b: number): number {
  const qr = r > 0 && ar > 0 ? (ar >= r ? 1023 : Math.round((ar / r) * 1023)) : 0;
  const qg = g > 0 && ag > 0 ? (ag >= g ? 1023 : Math.round((ag / g) * 1023)) : 0;
  const qb = b > 0 && ab > 0 ? (ab >= b ? 1023 : Math.round((ab / b) * 1023)) : 0;
  return qr | (qg << 10) | (qb << 20);
}

/** Per material-slot surface parameters (linear colors). */
export interface SurfaceMaterial {
  r: number;
  g: number;
  b: number;
  alpha: number;
  metallic: number;
  roughness: number;
  er: number;
  eg: number;
  eb: number;
  /**
   * 0 opaque, 1 alpha clip, 2 alpha blend (drawn after the opaque surfaces, sorted back to front,
   * each sample blended with what is behind it by `alpha`).
   */
  blend: number;
  threshold: number;
  cull: boolean;
  vertexColors: boolean;
  /** Base color texture (sRGB RGBA8, sampled bilinearly with repeat wrapping) and its UV transform. */
  tex: SampledTexture | null;
  texScale: [number, number];
  texOffset: [number, number];
  /**
   * Procedural texture channels (MATERIAL shading, see material/surface.ts). With a procedural
   * alpha channel `alpha` must exclude the material alpha (the texture replaces it).
   */
  procedural?: ProceduralSurface | null;
  /** Emission strength (multiplies a procedural emission colour). */
  emissionStrength?: number;
  /** A window pane drops run down (film-drops.ts). */
  pane?: boolean;
  /**
   * Principled transmission 0..1 (glass): replaces the diffuse part; the surface is drawn in the
   * blended pass and lets what is behind it through, tinted by the base colour and reduced by the
   * Fresnel reflection (no refraction).
   */
  transmission?: number;
  /** Index of refraction (dielectric Fresnel reflectance F0 = ((ior − 1) / (ior + 1))², default 1.5). */
  ior?: number;
  /** The texture only gives alpha (its colour is ignored: the clay look keeps alpha clipping). */
  alphaOnly?: boolean;
  /**
   * Image maps of the channels, filtered by mip levels (`SoftwareRenderOptions.materialMaps`); `tex` is
   * then null. They multiply the values above, like the path tracer's.
   */
  maps?: SurfaceMaps | null;
  /** Water shaded point by point (water.ts), in place of the values above. */
  water?: WaterShade | null;
  /** What only the film camera sees of the material (film-shade.ts; drawn with `Rasterizer.film`). */
  film?: FilmSurface | null;
  /** The painting of the mesh (`MeshData.paint`) lies over the base colour. */
  painted?: boolean;
  /** Ribbons with pictures of strands (strand-cover.ts): `maps.alpha` is how much of a place is hair. */
  strands?: boolean;
  /** It stands in the sky itself: the sky's clouds pass before it. */
  behindClouds?: boolean;
  /** Number of the material among those of the picture (1…255), for `Rasterizer.parts`. */
  number?: number;
}

/** Per-object state the shading of a deferred (transparent) triangle needs. */
interface ObjectState {
  invWorld: Mat4;
  texMin: Vec3;
  texSize: Vec3;
}

/** Procedural sky lighting: diffuse irradiance SH (E/π) and the sky for reflections, × scale. */
export interface SkyLighting {
  sh: Float64Array;
  model: SkyModel;
  scale: number;
}

export interface SampledTexture {
  width: number;
  height: number;
  /** RGBA8, sRGB encoded, top row first; with `encoding` as that says. */
  data: Uint8ClampedArray;
  /**
   * 'rgbe': linear red, green, blue with a shared exponent (io/radiance.ts). Only the picture of the
   * world is such a one (panorama.ts); no material is given it.
   */
  encoding?: 'rgbe';
}

/** The linear value of an sRGB byte. */
export function srgbByteToLinear(v: number): number {
  return SRGB_TO_LINEAR[v]!;
}

/** Light types in the packed light array. */
export const LIGHT_POINT = 0;
export const LIGHT_SPOT = 1;
export const LIGHT_AREA = 2;
export const LIGHT_SUN = 3;
/** Packed light record: kind, position xyz, direction xyz (where it points), rgb (color × intensity), spotCos, spotSmooth, radius². */
export const LIGHT_STRIDE = 13;

/**
 * Vertex record in screen space: sx, sy, depthKey, 1/w, normal xyz, world position xyz, rgba, uv,
 * undeformed object-space position xyz (GENERATED procedural coordinates, BOX projection), normal
 * xyz (BOX projection) and place on the painting uv.
 */
const VS = 24;
/** The outline of leaves on a triangle: a picture's share of surface per texel, and its coordinates at the corners. */
interface LeafCut {
  /** 0 … 255 per texel, top row first. */
  holes: Uint8Array;
  width: number;
  height: number;
  u: [number, number, number];
  /** Downwards from the top of the picture. */
  v: [number, number, number];
  /** What counts as surface. */
  least: number;
}

const coverages = new WeakMap<MipLevel, Uint8Array>();
/** The green channel of a level alone: a quarter of the memory to walk over. */
function coverageOf(level: MipLevel): Uint8Array {
  let out = coverages.get(level);
  if (!out) {
    out = new Uint8Array(level.width * level.height);
    for (let i = 0; i < out.length; i++) out[i] = level.data[i * 4 + 1];
    coverages.set(level, out);
  }
  return out;
}

/** Whose hair (item + 1), its depth key, normal, colour, light and the share of that from all sides. */
const HAIR_VALUES = 14;
/** How far over the hair its light is asked for (m). */
const HAIR_LIFT = 0.008;
/** Ribbons of hair in shadow maps and on a first look: the share of them that is drawn there. */
const STRANDS_AS_LIGHT = 0.35;

/** The one picture that cuts a material out, where nothing else has a say in it. */
export function leafCut(m: SurfaceMaterial): SurfaceMap | null {
  const map = m.maps?.alpha;
  if (!map || map.box || map.strength !== 1 || m.maps!.base?.mip.weighted) return null;
  return m.tex || m.procedural || m.water || !(m.alpha > 0) ? null : map;
}

/** Least cosine between the eye and the normal of a leaf: below it the sky would glint on it as on a wet edge. */
const CARD_FACING = 0.55;
const GUARD = 64;
/** Solid depths reach a hair over the edges of a triangle: no gaps along shared ones. */
const SOLID_EDGE = -1e-7;
/** The first pass of a picture stays a hair behind and inside of what is shaded after it. */
const FIRST_BEHIND = 1 - 1e-6;
/** A depth between this and 1 times that of a sample is the sample's own, from the first pass. */
const DRAWN_FIRST = 1 - 1.5e-6;
const FIRST_EDGE = 1e-7;
/**
 * Cached procedural values per output pixel: base rgb, alpha factor, metallic, roughness, emission
 * rgb, bumped normal xyz (NaN until computed), bump height.
 */
const PROC_VALUES = 13;
const INV_PI = 1 / Math.PI;
/** Surfaces smoother than this mirror places, not the light of a part of the sky. */
const MIRRORS = 0.3;
/**
 * Soft particles drawn between the see-through triangles (render/sprites.ts): what lies farther than a
 * distance is asked for before a triangle at that distance is drawn over part of the samples.
 */
export interface SeeThroughLayer {
  /** Draws everything farther than `z` (view depth) over the samples x0…x1, y0…y1 at least. */
  upTo(z: number, x0: number, y0: number, x1: number, y1: number): void;
  /** Draws the rest. */
  finish(): void;
}

/** Stand-in for buffers a rasterizer does not have (keeps the hot loops' types fixed). */
const NO_FLOATS = new Float32Array(0);
/** Angular radius of a sun lamp's disc for its highlight (Blender's default sun angle 0.526°). */
const SUN_ANGULAR_RADIUS = 0.00459;
/** Meshes with more triangles are drawn from a coarse proxy by helper renders (`lodCells`). */
export const LOD_MIN_TRIANGLES = 20000;

/**
 * Triangles iterated by `Rasterizer.drawMesh` (every rasterizer) since the counter was last set
 * to 0: a cheap, deterministic measure of rasterization work for tests and profiling.
 */
export const rasterStats = { triangles: 0 };

export class Rasterizer {
  readonly color: Float32Array;
  readonly cov: Float32Array;
  readonly depth: Float32Array;
  /** Ambient (world) radiance. */
  ambient: [number, number, number] = [0, 0, 0];
  lights: Float64Array = new Float64Array(0);
  lightCount = 0;
  /** Per light, how strongly it shows in highlights (null: all as they are). */
  glints: Float64Array | null = null;
  /** Per light, what it shines through (light-pattern.ts); null: nothing stands in any light. */
  patterns: readonly (LampPattern | null)[] | null = null;
  /** Per light, whether the object being drawn is not among those it lights (null: every light lights it). */
  unlit: Uint8Array | null = null;
  mode = SHADE_MATERIAL;
  /** Wireframe overlay: half line width in samples and color/opacity. */
  wireHalfWidth = 0;
  wireColor: [number, number, number, number] = [0, 0, 0, 0.6];
  /** Procedural sky lighting (environment SKY); replaces the uniform `ambient` when set. */
  sky: SkyLighting | null = null;
  /**
   * Image-based lighting of a STUDIO or IMAGE world (diffuse irradiance and prefiltered
   * reflections, see env-light.ts); replaces the uniform `ambient` when set.
   */
  env: EnvironmentLighting | null = null;
  /**
   * Reflection probe (the lit scene seen from the camera, see `probeLighting`): replaces the world
   * as the source of reflections when set, so metals and glossy surfaces reflect the lit room,
   * floor and objects around them (one bounce, like the path tracer's first reflection).
   */
  probe: EnvironmentLighting | null = null;
  /** The reflection probe of film pictures, which knows how far away what it sees is; used before `probe`. */
  mirror: MirrorField | null = null;
  /** World mist (MATERIAL shading): 1 − exp(−(density·depth)²) towards `mistColor`; 0 disables. */
  mistDensity = 0;
  mistColor: [number, number, number] = [0, 0, 0];
  /** Mist that lies on the ground (film-air.ts); null: as thick everywhere. */
  mistGround: GroundMist | null = null;
  /**
   * What every sample shows (`InkedScene.part`: number of the thing × 256 + number of its material), for
   * the lines of a drawn look; null: not kept.
   */
  parts: Uint32Array | null = null;
  /** Also keep them of blended surfaces that count as covering (`pixelsBlendAlpha`), over what lies behind. */
  partsBlended = false;
  /**
   * Samples per output pixel side (the caller's supersampling factor): procedural textures are
   * evaluated once per output pixel and triangle and shared by its samples (like MSAA shading).
   */
  shadingBlock = 1;
  /**
   * Render buffers per mesh, shared by the rasterizers of one render (the reflection probe faces,
   * linked duplicates and instances draw the same mesh several times) and, through a WeakMap,
   * between renders of unchanged meshes.
   */
  bufferCache: {
    get(mesh: MeshData): RenderBuffers | undefined;
    set(mesh: MeshData, rb: RenderBuffers): unknown;
  } | null = null;
  /**
   * World-space vertex positions and normals per world matrix (each drawn item has its own
   * matrix object), shared by the rasterizers of one render: the reflection probe's faces and its
   * depth pre-pass draw the same items as the main view. `og` caches the undeformed positions of
   * the render vertices (GENERATED texture coordinates) made from `ogSource` (the orco, or null).
   */
  worldCache: Map<Mat4, WorldVertices> | null = null;
  /**
   * Draw each mesh's triangles front to back (cheap early depth rejection). Small helper renders
   * (the reflection probe's 32 × 32 faces) skip the sort, which costs more than the overdraw
   * it saves on dense meshes.
   */
  sortTriangles = true;
  /**
   * Level of detail of small helper renders (the reflection probe's faces and its depth
   * pre-pass): meshes with more than `LOD_MIN_TRIANGLES` triangles are drawn from a proxy whose
   * vertices are clustered on a grid of `lodCells` cells along each axis of the mesh's bounds
   * (see `clusteredRenderBuffers`); 0 draws every mesh at full detail. A dense mesh would
   * otherwise cost each of these tiny, blurred images about as much as the main view.
   */
  lodCells = 0;
  /** Meshes with more triangles are drawn from their proxy. */
  lodLeast = LOD_MIN_TRIANGLES;
  /** With `SHADE_DEPTH`: fills triangles the quick way, which knows nothing but how near they are (a lamp's shadows). */
  quickDepths = false;
  /** Whoever draws has asked already whether a mesh is in the picture. */
  allInView = false;
  /**
   * With `SHADE_DEPTH`: a first pass over the depths of the solid triangles, for the pass that shades them
   * afterwards to leave out what is hidden. The depths lie a hair behind the surfaces and the triangles are
   * a hair narrower, so that every sample still gets its surface from that second pass.
   */
  depthsFirst = false;
  /** That pass has been drawn: it knows which samples lie on a leaf and not in a hole between leaves. */
  depthsDrawn = false;
  /** Bends the leaves of the next mesh in the wind (instancing/sway.ts); null: it stands still. */
  breeze: Breeze | null = null;
  /** The mesh being drawn has normals of its own: its cut-outs are leaves (see `cutOf`). */
  private leafy = false;
  private readonly cut: LeafCut = {
    ...{ holes: new Uint8Array(0), width: 0, height: 0, least: 0 },
    u: [0, 0, 0],
    v: [0, 0, 0],
  };
  /**
   * Skip back faces of every material (reflection probes: from a point inside or on a closed
   * object, its far side does not block the view of the surroundings).
   */
  cullBackFaces = false;
  /**
   * What light sees: also the backs of materials that show the camera only one side. (A wall left out for a
   * camera that stands behind it still keeps the sun out.)
   */
  asLight = false;
  /**
   * Shade once per output pixel (`shadingBlock` × `shadingBlock` samples) and triangle, like MSAA:
   * coverage, depth, alpha and the wireframe stay per sample, the shaded colour is shared by the
   * triangle's samples in the pixel (the first one covered is shaded).
   */
  msaa = false;
  /** Shadow maps of the packed lights, in the same order (null entries: no shadow). */
  shadowMaps: (ShadowMap | null)[] | null = null;
  /** Light that comes back from lit surfaces (film-bounce.ts), part of the ambient light. */
  bounce: BounceField | null = null;
  private readonly bounceTmp = new Float64Array(3);
  /** How much of the light of the sky arrives (film-sky-shade.ts); null: all of it everywhere. */
  skyShade: SkyShade | null = null;
  /** What the weather has left on what is drawn (film-ground.ts); null: nothing. */
  ground: GroundShade | null = null;
  /** The drops on window panes (film-drops.ts); null: none. */
  panes: PaneShade | null = null;
  /** The prints of feet (film-prints.ts); null: none. */
  prints: PrintShade | null = null;
  /** What is being drawn moves (movers.ts). */
  moves = false;
  /** Where the shade of the picture being drawn is worked out (null: at every pixel). */
  skyPlaces: SkyPlaces | null = null;
  /** How much of each colour of the light of the sky arrives at the point being shaded. */
  private readonly skyShare = new Float64Array(3);
  private readonly patternTmp = new Float64Array(3);
  /** The film camera's shading of skin, hair, cloth and the like, and steps of light (film-shade.ts). */
  film: FilmShader | null = null;
  /** What the material of the triangle being drawn asks of it. */
  private filmOf: FilmSurface | null = null;
  /** Direction of the strands at the triangle's corners (`strandAt`), and at the point being shaded. */
  private readonly strands = new Float64Array(9);
  private hasStrands = false;
  private strandX = 0;
  private strandY = 0;
  private strandZ = 1;
  /**
   * Per sample (opaque pass): the share of its colour that is ambient / environment light (diffuse
   * and reflected), packed 3 × 10 bits (see `packAmbient`), for ambient occlusion.
   */
  ambientShare: Uint32Array | null = null;
  /** The nearest covered sample of every output pixel (AOV passes); null: not tracked. */
  pixels: PixelBuffers | null = null;
  /** Blended samples at least this opaque count as covering their pixel in `pixels`. */
  pixelsBlendAlpha = 0.5;
  /** Object index `pixels.object` records for the surfaces of the next `drawMesh` calls. */
  objectIndex = 0;
  /** Number of the item being drawn, for `PixelBuffers.item`. */
  itemIndex = 0;
  /** Triangle being drawn (of its mesh's render buffers). */
  private triIndex = 0;
  /**
   * Transparent triangles (alpha blend, transmission) waiting for `flushTransparent`: VS numbers
   * per vertex, three vertices per triangle, with their material, facing, wire flags and object.
   */
  private tVerts = new Float64Array(VS * 3 * 64);
  private tCount = 0;
  private tInfo: {
    mat: SurfaceMaterial;
    back: boolean;
    wire: number;
    state: ObjectState | null;
    gx: number;
    gy: number;
    gz: number;
    obj: number;
    item: number;
    tri: number;
    unlit: Uint8Array | null;
    paint: SurfaceMaps | null;
    /** Of ribbons of hair: which way the strands run at the corners (film), and how much of the ribbon is there. */
    way: Float64Array | null;
    share: number;
  }[] = [];
  /** How much of the ribbon of hair being filled is there: the last of those drawn fade (`strandShare`). */
  private strandThere = 1;
  private readonly strandCover = new StrandCover();
  /** Of every output pixel, the light on the hair last worked out there (HAIR_VALUES each). */
  private hairs: Float32Array | null = null;
  /** Unit face normal (world, on the viewer's side) of the triangle being filled (shadow lookups). */
  private faceNx = 0;
  private faceNy = 0;
  private faceNz = 1;
  /** Corners of the triangle being filled: position and normal (world, on the viewer's side) of each. */
  private readonly corners = new Float64Array(18);
  private hasCorners = false;
  /** Where the smooth surface the triangle stands for lies at the shaded point, and its normal. */
  private readonly smoothAt = new Float64Array(6);
  /** Pixel or sample being shaded (shadow filter rotation). */
  private shadeX = 0;
  private shadeY = 0;
  /** Shading cache of `msaa` per output-pixel column: triangle serial, block row and values. */
  private shTri = new Int32Array(0);
  private shRow = new Int32Array(0);
  private shVal = new Float64Array(0);
  private shSerial = 0;
  /** Compute the ambient part of shaded colours (`outAR`..): set while `ambientShare` is. */
  private trackAmbient = false;
  private outAR = 0;
  private outAG = 0;
  private outAB = 0;
  /** Object state of the mesh being drawn (procedural texture coordinates). */
  private curState: ObjectState | null = null;
  /** Set while `flushTransparent` draws: blend instead of overwriting, no depth writes. */
  private blendPass = false;
  /** n·v of the last `shadeMaterial` call (glass Fresnel). */
  private outNdv = 1;
  /** Per output-pixel column: triangle serial, block row and cached procedural values. */
  private procTri = new Int32Array(0);
  private procRow = new Int32Array(0);
  private procVal = new Float64Array(0);
  private triSerial = 0;
  /** Pattern values of the distinct patterns of the current procedural material. */
  private patBuf = new Float64Array(PATTERN_STRIDE * 6);
  /** Current object: world → object matrix and GENERATED texture space (procedural textures). */
  private invWorld: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  private texMin: Vec3 = [0, 0, 0];
  private texSize: Vec3 = [1, 1, 1];
  /** Per-pixel material with procedural overrides (only the fields shadeMaterial reads). */
  private readonly pm: SurfaceMaterial = {
    r: 0,
    g: 0,
    b: 0,
    alpha: 1,
    metallic: 0,
    roughness: 0.5,
    er: 0,
    eg: 0,
    eb: 0,
    blend: 0,
    threshold: 0.5,
    cull: false,
    vertexColors: false,
    tex: null,
    texScale: [1, 1],
    texOffset: [0, 0],
  };
  private readonly groundMaterial: SurfaceMaterial = { ...this.pm };
  private readonly dropMaterial: SurfaceMaterial = { ...this.pm, roughness: 0.06 };
  private readonly pxv = new Float64Array(4);
  private readonly pc: Vec3 = [0, 0, 0];
  private readonly pcx: Vec3 = [0, 0, 0];
  private readonly pcy: Vec3 = [0, 0, 0];
  private readonly ppx: Vec3 = [0, 0, 0];
  private readonly ppy: Vec3 = [0, 0, 0];
  private readonly pn: Vec3 = [0, 0, 0];
  private readonly skyTmp = new Float64Array(3);
  private readonly skyTmp3 = new Float64Array(3);
  private readonly skyTmp2 = new Float64Array(3);
  private readonly cloudTmp = new Float64Array(4);
  private readonly brdfTmp = new Float64Array(2);
  /** Reads the image maps of `SurfaceMaterial.maps`. */
  private readonly mapSampler = new MapSampler({ world: 7, uv: 14, object: 16, normal: 19 });
  /** Reads the painting of the mesh being drawn. */
  private readonly paintSampler = new MapSampler({ world: 7, uv: 22, object: 16, normal: 19 });
  private paint: SurfaceMaps | null = null;
  private readonly scr = new Float64Array(VS * 16);
  private clipA = new Float64Array(VS * 16);
  private clipB = new Float64Array(VS * 16);
  private outR = 0;
  private outG = 0;
  private outB = 0;
  private texR = 1;
  private texG = 1;
  private texB = 1;
  private texA = 1;
  private readonly zMin: number;
  private readonly solidL: Float64Array;

  /**
   * `buffers` are zeroed sample buffers to draw into (reused between renders) instead of new ones;
   * a depth-only rasterizer (SHADE_DEPTH) may pass empty `color` and `cov` arrays.
   */
  constructor(
    readonly width: number,
    readonly height: number,
    readonly view: RenderView,
    buffers?: { color: Float32Array; cov: Float32Array; depth: Float32Array },
  ) {
    const n = width * height;
    if (buffers) {
      if (buffers.depth.length !== n) throw new Error('Rasterizer: depth buffer of the wrong size');
      this.color = buffers.color;
      this.cov = buffers.cov;
      this.depth = buffers.depth;
    } else {
      this.color = new Float32Array(n * 3);
      this.cov = new Float32Array(n);
      this.depth = new Float32Array(n);
    }
    this.zMin = view.ortho ? 0 : 1 / view.far;
    // SOLID studio lights fixed relative to the view (key, fill, rim): world-space direction + weight
    const toWorld = (x: number, y: number, z: number): number[] => {
      const l = Math.hypot(x, y, z);
      const v = view;
      return [
        (v.right[0] * x + v.up[0] * y - v.forward[0] * z) / l,
        (v.right[1] * x + v.up[1] * y - v.forward[1] * z) / l,
        (v.right[2] * x + v.up[2] * y - v.forward[2] * z) / l,
      ];
    };
    this.solidL = new Float64Array([
      ...toWorld(-0.4, 0.6, 0.7),
      0.44,
      ...toWorld(0.75, 0.1, 0.65),
      0.16,
      ...toWorld(0.1, 0.75, -0.65),
      0.14,
    ]);
  }

  /**
   * Draws a mesh object. `materials` is indexed by material slot; `fallback` is used for empty slots.
   * `texSpace` is the GENERATED texture space of procedural textures (default: the mesh bounds) and
   * `texSpace.orco` the undeformed position of every mesh vertex (xyz per vertex, see
   * material/orco.ts; default: the mesh positions), from which GENERATED coordinates are computed.
   */
  drawMesh(
    mesh: MeshData,
    world: Mat4,
    materials: SurfaceMaterial[],
    fallback: SurfaceMaterial,
    texSpace?: { min: Readonly<Vec3>; max: Readonly<Vec3>; orco?: ArrayLike<number> | null } | null,
  ): void {
    if (!mesh.faces.length || (!this.allInView && offscreen(this.view, mesh, world))) return;
    if (
      (this.quickDepths || this.depthsFirst) &&
      this.mode === SHADE_DEPTH &&
      this.drawnQuickly(mesh, world, materials, fallback)
    )
      return;
    drawing++;
    try {
      this.drawTriangles(`${drawing}:`, mesh, world, materials, fallback, texSpace);
    } finally {
      drawing--;
    }
  }

  /** The triangles of a mesh, or of its stand-in (`lodCells`). */
  private buffersOf(
    mesh: MeshData,
    world: Mat4,
    materials: readonly (SurfaceMaterial | null)[],
  ): RenderBuffers {
    let rb = this.bufferCache?.get(mesh);
    if (!rb) {
      rb = buildRenderBuffers(mesh);
      this.bufferCache?.set(mesh, rb);
    }
    // (coarse pictures and plain ones show hair as the locks under its strands)
    if (materials.some((m) => m?.strands) && (this.lodCells > 0 || !this.showsStrands(materials)))
      rb = withoutStrands(rb, materials);
    return this.lodCells > 0 && !(this.wireHalfWidth > 0) && rb.indices.length > 3 * this.lodLeast
      ? lodRenderBuffers(rb, rb.ownNormals ? this.crownCells(mesh, world) : this.lodCells)
      : rb;
  }

  private showsStrands(materials: readonly (SurfaceMaterial | null)[]): boolean {
    return (
      this.mode !== SHADE_SOLID &&
      !(this.wireHalfWidth > 0) &&
      materials.every((m) => !m?.strands || (!!m.maps?.alpha && !m.maps.alpha.box))
    );
  }

  /** A crown needs no more cells than it has pixels (the far trees of a wood have few on the face of a probe). */
  private crownCells(mesh: MeshData, M: Mat4): number {
    const { eye, proj, ortho } = this.view;
    const box = ortho ? null : meshBounds(mesh);
    if (!box) return this.lodCells;
    const c = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2);
    const at = [0, 1, 2].map((k) => M[k] * c[0] + M[4 + k] * c[1] + M[8 + k] * c[2] + M[12 + k] - eye[k]);
    const r = (Math.hypot(M[0], M[1], M[2]) * Math.hypot(...box.max.map((v, k) => v - box.min[k]))) / 2;
    const far = Math.hypot(at[0], at[1], at[2]) - r;
    const cells = far > 0 ? (r * proj[5] * this.height) / far : Infinity;
    return Math.min(this.lodCells, Math.max(8, 2 ** Math.ceil(Math.log2(cells))));
  }

  /** What share of its ribbons of hair a mesh shows, by how large it is in the picture. */
  private strandShareOf(mesh: MeshData, M: Mat4): number {
    const { eye, proj, ortho } = this.view;
    const box = meshBounds(mesh);
    if (!box) return 1;
    const r = (Math.hypot(M[0], M[1], M[2]) * Math.hypot(...box.max.map((v, k) => v - box.min[k]))) / 2;
    let far = 1;
    if (!ortho) {
      const c = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2);
      const at = [0, 1, 2].map((k) => M[k] * c[0] + M[4 + k] * c[1] + M[8 + k] * c[2] + M[12 + k] - eye[k]);
      far = Math.hypot(at[0], at[1], at[2]) - r;
      if (!(far > 0)) return 1;
    }
    return strandShare((r * proj[5] * this.height) / Math.max(1, this.shadingBlock | 0) / far);
  }

  /** Draws the depths of a solid mesh without more (quick-depths.ts); false where that cannot be done. */
  private drawnQuickly(
    mesh: MeshData,
    world: Mat4,
    materials: SurfaceMaterial[],
    fallback: SurfaceMaterial,
  ): boolean {
    if (this.wireHalfWidth > 0 || this.breeze) return false;
    const rb = this.buffersOf(mesh, world, materials);
    const how: number[] = [];
    for (const g of rb.groups) {
      const mat = materials[g.materialIndex] ?? fallback;
      // (the holes of a cut-out are only known when it is shaded)
      if (mat.blend === 1 && !this.depthsFirst) return false;
      if (mat.blend === 1 && rb.ownNormals && leafCut(mat)) return false;
      const none = mat.blend !== 0 || (mat.transmission ?? 0) > 0;
      how.push(none ? LEFT_OUT : (mat.cull && !this.asLight) || this.cullBackFaces ? ONE_SIDED : 0);
    }
    const drawn = drawDepths(
      {
        view: this.view,
        width: this.width,
        height: this.height,
        depth: this.depth,
        zMin: this.zMin,
        behind: this.depthsFirst ? FIRST_BEHIND : 1,
        edge: this.depthsFirst ? FIRST_EDGE : SOLID_EDGE,
      },
      rb,
      world,
      how,
    );
    if (drawn) rasterStats.triangles += rb.indices.length / 3;
    return drawn;
  }

  /** Draws a mesh that is in the picture; `own` names the scratch arrays nobody else uses meanwhile. */
  private drawTriangles(
    own: string,
    mesh: MeshData,
    world: Mat4,
    materials: SurfaceMaterial[],
    fallback: SurfaceMaterial,
    texSpace?: { min: Readonly<Vec3>; max: Readonly<Vec3>; orco?: ArrayLike<number> | null } | null,
  ): void {
    const procedural = materials.some((m) => m?.procedural);
    const boxed = materials.some((m) => m?.maps?.box);
    const water = this.mode === SHADE_MATERIAL ? (fallback.water ?? null) : null;
    if (this.msaa && this.mode !== SHADE_DEPTH) {
      const cols = Math.ceil(this.width / Math.max(1, this.shadingBlock | 0)) + 1;
      if (this.shTri.length < cols) {
        this.shTri = new Int32Array(cols);
        this.shRow = new Int32Array(cols);
        this.shVal = new Float64Array(cols * SHADE_VALUES);
      }
    }
    if (procedural) {
      const cols = Math.ceil(this.width / Math.max(1, this.shadingBlock | 0)) + 1;
      if (this.procTri.length < cols) {
        this.procTri = new Int32Array(cols);
        this.procRow = new Int32Array(cols);
        this.procVal = new Float64Array(cols * PROC_VALUES);
      }
      this.invWorld = invert4(world);
      const ts = texSpace ?? meshBounds(mesh) ?? { min: [0, 0, 0], max: [1, 1, 1] };
      this.texMin = [0, 0, 0];
      this.texSize = [1, 1, 1];
      for (let k = 0; k < 3; k++) {
        this.texMin[k] = ts.min[k];
        this.texSize[k] = ts.max[k] - ts.min[k];
      }
    }
    this.curState = procedural
      ? { invWorld: this.invWorld, texMin: this.texMin, texSize: this.texSize }
      : null;
    const rb = this.buffersOf(mesh, world, materials);
    const nv = rb.positions.length / 3;
    const tris = rb.indices.length / 3;
    if (!tris) return;
    rasterStats.triangles += tris;
    const M = world;
    // mirroring transforms reverse the winding of world-space triangles
    const mirrored =
      M[0] * (M[5] * M[10] - M[6] * M[9]) -
        M[4] * (M[1] * M[10] - M[2] * M[9]) +
        M[8] * (M[1] * M[6] - M[2] * M[5]) <
      0;
    const VP = this.view.viewProj;
    // world-space positions and normals: computed once per item and render (probe faces too)
    let ws = this.worldCache?.get(world);
    if (!ws || ws.mesh !== mesh || ws.rb !== rb) {
      ws = { mesh, rb, ...worldVertices(rb, M) };
      this.worldCache?.set(world, ws);
    }
    const wp = this.breeze ? (ws.blown ??= this.blown(ws, M, materials)) : ws.wp;
    const wn = ws.wn;
    // undeformed object-space position per render vertex (GENERATED procedural coordinates; only
    // material shading reads them), shared by the rasterizers of one render like `ws`
    let og: Float64Array | null = null;
    // (depth passes evaluate procedural textures only for the alpha of alpha-clipped materials)
    if (
      (procedural || boxed || water) &&
      (this.mode === SHADE_MATERIAL ||
        (this.mode === SHADE_DEPTH &&
          materials.some((m) => (!!m?.procedural || !!m?.maps?.box) && m.blend === 1)))
    ) {
      const known = water ? water.rest : texSpace?.orco;
      const orco = known && known.length === mesh.positions.length ? known : null;
      if (ws.og && ws.ogSource === orco) og = ws.og;
      else {
        og = Float64Array.from(rb.positions);
        if (orco) {
          const src = rb.vertexSource;
          for (let i = 0; i < nv; i++) {
            const s = src[i] * 3;
            og[i * 3] = orco[s];
            og[i * 3 + 1] = orco[s + 1];
            og[i * 3 + 2] = orco[s + 2];
          }
        }
        ws.og = og;
        ws.ogSource = orco;
        ws.on = undefined;
      }
      if (boxed) ws.on ??= orco ? undeformedNormals(rb.indices, og) : rb.normals;
    }
    const on = boxed && og ? (ws.on ?? null) : null;
    const cl = scratchF64(own + 'cl', nv * 4);
    const oc = scratchU8(own + 'oc', nv);
    const gc = scratchU8(own + 'gc', nv);
    // screen position of every vertex in front of the near plane (as `loadScreen` computes it)
    const sx = scratchF64(own + 'sx', nv);
    const sy = scratchF64(own + 'sy', nv);
    const W = this.width;
    const H = this.height;
    for (let i = 0; i < nv; i++) {
      const wx = wp[i * 3];
      const wy = wp[i * 3 + 1];
      const wz = wp[i * 3 + 2];
      const cx = VP[0] * wx + VP[4] * wy + VP[8] * wz + VP[12];
      const cy = VP[1] * wx + VP[5] * wy + VP[9] * wz + VP[13];
      const cz = VP[2] * wx + VP[6] * wy + VP[10] * wz + VP[14];
      const cw = VP[3] * wx + VP[7] * wy + VP[11] * wz + VP[15];
      cl[i * 4] = cx;
      cl[i * 4 + 1] = cy;
      cl[i * 4 + 2] = cz;
      cl[i * 4 + 3] = cw;
      oc[i] =
        (cx < -cw ? 1 : 0) |
        (cx > cw ? 2 : 0) |
        (cy < -cw ? 4 : 0) |
        (cy > cw ? 8 : 0) |
        (cz < -cw ? 16 : 0) |
        (cz > cw ? 32 : 0);
      gc[i] =
        (cz < -cw ? 16 : 0) |
        (cx < -GUARD * cw || cx > GUARD * cw || cy < -GUARD * cw || cy > GUARD * cw ? 1 : 0);
      // (only read for vertices that need no clipping, which are in front of the eye: w > 0)
      const iw = 1 / cw;
      sx[i] = (cx * iw * 0.5 + 0.5) * W;
      sy[i] = (0.5 - cy * iw * 0.5) * H;
    }
    // material of every triangle (by its group)
    const groupMats: SurfaceMaterial[] = rb.groups.map((g) => materials[g.materialIndex] ?? fallback);
    const triGroup = scratchU32(own + 'triGroup', tris);
    rb.groups.forEach((g, gi) => triGroup.fill(gi, g.start / 3, (g.start + g.count) / 3));
    /** Of ribbons of hair, how many are drawn: of every group the first share of its triangles. */
    const strandy = rb.ownNormals === true && groupMats.some((m) => m.strands);
    const shown = strandy ? (this.asLight ? STRANDS_AS_LIGHT : this.strandShareOf(mesh, world)) : 1;
    this.strandCover.boost = strandGain(shown);
    const edges = this.wireHalfWidth > 0 ? wireEdgeFlags(mesh, rb) : null;
    const idx = rb.indices;
    const persp = !this.view.ortho;
    const order = scratchU32(own + 'order', tris);
    for (let t = 0; t < tris; t++) order[t] = t;
    if (this.sortTriangles) {
      // front-to-back order by nearest vertex
      const keys = scratchF64(own + 'keys', tris);
      for (let t = 0; t < tris; t++) {
        let k = -Infinity;
        for (let j = 0; j < 3; j++) {
          const v = idx[t * 3 + j];
          const w = cl[v * 4 + 3];
          const key = persp ? (w > 0 ? 1 / w : Infinity) : -cl[v * 4 + 2];
          if (key > k) k = key;
        }
        keys[t] = k;
      }
      order.sort((a, b) => keys[b] - keys[a]);
    }
    // (shadows of the film camera fall on the smooth surface the triangles stand for)
    const film = this.shadowMaps !== null && this.shadowMaps.some((m) => m?.film);
    this.hasCorners = film;
    let strands: Float64Array | null = null;
    if (this.film && materials.some((m) => m?.film?.strand)) {
      ws.strands ??= strandDirections(rb.indices, rb.uvs, wp);
      strands = ws.strands;
      this.strandX = M[8];
      this.strandY = M[9];
      this.strandZ = M[10];
    }
    this.hasStrands = !!strands;
    const colors = rb.colors;
    const uvs = rb.uvs;
    // (normals a mesh brings along are those of what its cards stand for: no side is the wrong one)
    const turns = !rb.ownNormals || strandy;
    this.leafy = rb.ownNormals === true;
    const spots = rb.paintUvs;
    this.paint =
      spots && this.mode === SHADE_MATERIAL && (fallback.painted || materials.some((m) => m?.painted))
        ? paintMaps(mesh.paint!.paint)
        : null;
    const eye = this.view.eye;
    const fwd = this.view.forward;
    for (let n = 0; n < tris; n++) {
      const t = order[n];
      const i0 = idx[t * 3];
      const i1 = idx[t * 3 + 1];
      const i2 = idx[t * 3 + 2];
      if (oc[i0] & oc[i1] & oc[i2]) continue;
      const clipped = gc[i0] | gc[i1] | gc[i2];
      if (!clipped) {
        // no pixel centre inside the triangle's bounding box: `fill` would draw nothing (the same
        // test, before the per-vertex setup: most triangles of dense meshes in small images, such
        // as the reflection probe's faces, cover no sample at all)
        const x0 = sx[i0];
        const x1 = sx[i1];
        const x2 = sx[i2];
        if (
          Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5)) >
          Math.min(W - 1, Math.floor(Math.max(x0, x1, x2) - 0.5))
        )
          continue;
        const y0 = sy[i0];
        const y1 = sy[i1];
        const y2 = sy[i2];
        if (
          Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5)) >
          Math.min(H - 1, Math.floor(Math.max(y0, y1, y2) - 0.5))
        )
          continue;
      }
      const mat = groupMats[triGroup[t]];
      const ribbon = strandy && mat.strands === true;
      if (ribbon) {
        const g = rb.groups[triGroup[t]];
        this.strandThere = strandFade((t - g.start / 3) / (g.count / 3), shown);
        if (!(this.strandThere > 0)) continue;
      }
      // facing from world-space geometry (robust for clipped triangles and mirrored objects)
      const ax = wp[i1 * 3] - wp[i0 * 3];
      const ay = wp[i1 * 3 + 1] - wp[i0 * 3 + 1];
      const az = wp[i1 * 3 + 2] - wp[i0 * 3 + 2];
      const bx = wp[i2 * 3] - wp[i0 * 3];
      const by = wp[i2 * 3 + 1] - wp[i0 * 3 + 1];
      const bz = wp[i2 * 3 + 2] - wp[i0 * 3 + 2];
      const fx = ay * bz - az * by;
      const fy = az * bx - ax * bz;
      const fz = ax * by - ay * bx;
      const facing = persp
        ? fx * (eye[0] - wp[i0 * 3]) + fy * (eye[1] - wp[i0 * 3 + 1]) + fz * (eye[2] - wp[i0 * 3 + 2])
        : -(fx * fwd[0] + fy * fwd[1] + fz * fwd[2]);
      const back = facing < 0 !== mirrored;
      if (back && ((mat.cull && !this.asLight) || this.cullBackFaces)) continue;
      // glass and alpha-blended surfaces cast no shadow
      if (this.mode === SHADE_DEPTH && (mat.blend === 2 || (mat.transmission ?? 0) > 0)) continue;
      // (a cut-out's holes are only known when it is shaded)
      if (this.depthsFirst && mat.blend === 1 && !(this.leafy && leafCut(mat))) continue;
      if (this.film || this.shadowMaps !== null || this.skyShade !== null) {
        // the face normal on the viewer's side (shadow lookups: normal offset, receiver plane; the
        // highlights of the film)
        const s = (facing < 0 ? -1 : 1) / (Math.sqrt(fx * fx + fy * fy + fz * fz) || 1);
        this.faceNx = fx * s;
        this.faceNy = fy * s;
        this.faceNz = fz * s;
        if (film) {
          const T = this.corners;
          const turn = back && turns && !ribbon ? -1 : 1;
          for (let k = 0; k < 3; k++) {
            const v = idx[t * 3 + k] * 3;
            T[k * 6] = wp[v];
            T[k * 6 + 1] = wp[v + 1];
            T[k * 6 + 2] = wp[v + 2];
            T[k * 6 + 3] = wn[v] * turn;
            T[k * 6 + 4] = wn[v + 1] * turn;
            T[k * 6 + 5] = wn[v + 2] * turn;
          }
        }
      }
      if (strands)
        for (let k = 0; k < 3; k++) {
          const v = idx[t * 3 + k] * 3;
          this.strands[k * 3] = strands[v];
          this.strands[k * 3 + 1] = strands[v + 1];
          this.strands[k * 3 + 2] = strands[v + 2];
        }
      const wire = edges ? edges[t] : 0;
      this.triIndex = t;
      // alpha-blended and transmissive surfaces wait for the sorted transparent pass
      const deferred = this.mode === SHADE_MATERIAL && (mat.blend === 2 || (mat.transmission ?? 0) > 0);
      // (ribbons of hair: what is thick is drawn now, and what is thin is blended over what lies behind it)
      const both = ribbon && this.mode === SHADE_MATERIAL;
      const turned = back && turns && !ribbon;
      if (!clipped) {
        this.loadScreen(0, i0, cl, wn, wp, colors, uvs, og, on);
        this.loadScreen(1, i1, cl, wn, wp, colors, uvs, og, on);
        this.loadScreen(2, i2, cl, wn, wp, colors, uvs, og, on);
        if (this.paint) placeOnPaint(this.scr, spots!, i0, i1, i2);
        if (deferred || both) this.defer(0, 1, 2, mat, turned, wire);
        if (!deferred) this.fill(0, 1, 2, mat, turned, wire);
      } else {
        const A = this.clipA;
        loadClip(A, 0, i0, cl, wn, wp, colors, uvs, og, on);
        loadClip(A, 1, i1, cl, wn, wp, colors, uvs, og, on);
        loadClip(A, 2, i2, cl, wn, wp, colors, uvs, og, on);
        if (this.paint) placeOnPaint(A, spots!, i0, i1, i2);
        const n2 = this.clipPolygon(3);
        for (let j = 0; j < n2; j++) this.projectClip(j);
        if (both) for (let j = 1; j + 1 < n2; j++) this.defer(0, j, j + 1, mat, false, 0);
        for (let j = 1; j + 1 < n2; j++)
          if (deferred) this.defer(0, j, j + 1, mat, turned, 0);
          else this.fill(0, j, j + 1, mat, turned, 0);
      }
    }
  }

  /** The places of a tree's vertices as the wind has them now. */
  private blown(ws: WorldVertices, M: Mat4, materials: readonly SurfaceMaterial[]): Float64Array {
    const { rb, wp } = ws;
    const tip = new Float32Array(wp.length / 3);
    for (const g of rb.groups) {
      const mat = materials[g.materialIndex];
      if (!rb.uvs || !mat || !leafCut(mat)) continue;
      // (the foot of every twig lies at the bottom of its picture)
      for (let o = g.start; o < g.start + g.count; o++) {
        const v = rb.indices[o];
        tip[v] = clamp01(rb.uvs[v * 2 + 1]);
      }
    }
    const out = wp.slice();
    blow(out, [M[12], M[13], M[14]], tip, this.breeze!);
    return out;
  }

  /** Stores the screen-space triangle in scratch slots a, b, c for the transparent pass. */
  private defer(a: number, b: number, c: number, mat: SurfaceMaterial, back: boolean, wire: number): void {
    const need = (this.tCount + 1) * VS * 3;
    if (need > this.tVerts.length) {
      const grown = new Float64Array(Math.max(need, this.tVerts.length * 2));
      grown.set(this.tVerts);
      this.tVerts = grown;
    }
    const o = this.tCount * VS * 3;
    const S = this.scr;
    this.tVerts.set(S.subarray(a * VS, a * VS + VS), o);
    this.tVerts.set(S.subarray(b * VS, b * VS + VS), o + VS);
    this.tVerts.set(S.subarray(c * VS, c * VS + VS), o + 2 * VS);
    this.tInfo.push({
      mat,
      back,
      wire,
      state: this.curState,
      gx: this.faceNx,
      gy: this.faceNy,
      gz: this.faceNz,
      obj: this.objectIndex,
      item: this.itemIndex,
      tri: this.triIndex,
      unlit: this.unlit,
      paint: this.paint,
      way: mat.strands && this.hasStrands ? this.strands.slice() : null,
      share: this.strandThere,
    });
    this.tCount++;
  }

  /**
   * Draws the transparent triangles collected by `drawMesh` (call after every mesh is drawn):
   * sorted far to near by their mean depth and blended over what is already in the buffers —
   * smooth alpha blending (BLEND) and see-through glass (transmission) instead of screen-door
   * dithering. They test against but do not write the depth buffer. `layer`: soft particles, drawn
   * between them by their distance.
   */
  flushTransparent(layer: SeeThroughLayer | null = null): void {
    const n = this.tCount;
    if (!n) {
      layer?.finish();
      return;
    }
    const V = this.tVerts;
    const keys = new Float64Array(n);
    for (let t = 0; t < n; t++) {
      const o = t * VS * 3;
      // depth keys: larger is closer (1/w, or 1 − z_ndc for orthographic views)
      keys[t] = V[o + 2] + V[o + VS + 2] + V[o + 2 * VS + 2];
    }
    const order = new Uint32Array(n);
    for (let t = 0; t < n; t++) order[t] = t;
    order.sort((a, b) => keys[a] - keys[b] || a - b);
    const S = this.scr;
    const saved = {
      invWorld: this.invWorld,
      texMin: this.texMin,
      texSize: this.texSize,
      obj: this.objectIndex,
    };
    this.blendPass = true;
    try {
      for (let k = 0; k < n; k++) {
        const t = order[k];
        const info = this.tInfo[t];
        S.set(V.subarray(t * VS * 3, (t + 1) * VS * 3), 0);
        if (layer) this.layerBehind(layer, keys[t] / 3);
        if (info.state) {
          this.invWorld = info.state.invWorld;
          this.texMin = info.state.texMin;
          this.texSize = info.state.texSize;
        }
        this.hasCorners = false;
        this.faceNx = info.gx;
        this.faceNy = info.gy;
        this.faceNz = info.gz;
        this.objectIndex = info.obj;
        this.itemIndex = info.item;
        this.triIndex = info.tri;
        this.unlit = info.unlit;
        this.paint = info.paint;
        if (info.mat.strands) {
          this.hasStrands = info.way !== null;
          if (info.way) this.strands.set(info.way);
          this.strandThere = info.share;
        }
        this.fill(0, 1, 2, info.mat, info.back, info.wire);
      }
    } finally {
      this.blendPass = false;
      this.invWorld = saved.invWorld;
      this.texMin = saved.texMin;
      this.texSize = saved.texSize;
      this.objectIndex = saved.obj;
      this.tCount = 0;
      this.tInfo = [];
    }
    layer?.finish();
  }

  /** Has `layer` draw what lies behind the triangle in slots 0…2, whose mean depth key is `key`. */
  private layerBehind(layer: SeeThroughLayer, key: number): void {
    const S = this.scr;
    const { near, far, ortho } = this.view;
    const z = ortho ? ((1 - key) * (far - near) + far + near) / 2 : 1 / key;
    layer.upTo(
      z,
      Math.max(0, Math.floor(Math.min(S[0], S[VS], S[2 * VS]))),
      Math.max(0, Math.floor(Math.min(S[1], S[VS + 1], S[2 * VS + 1]))),
      Math.min(this.width - 1, Math.ceil(Math.max(S[0], S[VS], S[2 * VS]))),
      Math.min(this.height - 1, Math.ceil(Math.max(S[1], S[VS + 1], S[2 * VS + 1]))),
    );
  }

  private loadScreen(
    slot: number,
    v: number,
    cl: Float64Array,
    wn: Float64Array,
    wp: Float64Array,
    colors: Float32Array | null,
    uvs: Float32Array | null,
    og: Float64Array | null,
    on: Float32Array | null,
  ): void {
    const S = this.scr;
    const o = slot * VS;
    const w = cl[v * 4 + 3];
    const iw = 1 / w;
    S[o] = (cl[v * 4] * iw * 0.5 + 0.5) * this.width;
    S[o + 1] = (0.5 - cl[v * 4 + 1] * iw * 0.5) * this.height;
    S[o + 2] = this.view.ortho ? 1 - cl[v * 4 + 2] * iw : iw;
    S[o + 3] = this.view.ortho ? 1 : iw;
    S[o + 4] = wn[v * 3];
    S[o + 5] = wn[v * 3 + 1];
    S[o + 6] = wn[v * 3 + 2];
    S[o + 7] = wp[v * 3];
    S[o + 8] = wp[v * 3 + 1];
    S[o + 9] = wp[v * 3 + 2];
    if (colors) {
      S[o + 10] = colors[v * 4];
      S[o + 11] = colors[v * 4 + 1];
      S[o + 12] = colors[v * 4 + 2];
      S[o + 13] = colors[v * 4 + 3];
    } else S[o + 10] = S[o + 11] = S[o + 12] = S[o + 13] = 1;
    S[o + 14] = uvs ? uvs[v * 2] : 0;
    S[o + 15] = uvs ? uvs[v * 2 + 1] : 0;
    if (og) {
      S[o + 16] = og[v * 3];
      S[o + 17] = og[v * 3 + 1];
      S[o + 18] = og[v * 3 + 2];
    }
    if (on) {
      S[o + 19] = on[v * 3];
      S[o + 20] = on[v * 3 + 1];
      S[o + 21] = on[v * 3 + 2];
    }
  }

  /** Sutherland–Hodgman against the near plane and the guard band; result in clipA. */
  private clipPolygon(n: number): number {
    // plane coefficients (x, y, z, w): z + w ≥ 0 (near), then guard band |x|, |y| ≤ G·w
    const planes = [
      [0, 0, 1, 1],
      [1, 0, 0, GUARD],
      [-1, 0, 0, GUARD],
      [0, 1, 0, GUARD],
      [0, -1, 0, GUARD],
    ];
    let src = this.clipA;
    let dst = this.clipB;
    for (const [a, b, c, d] of planes) {
      if (n < 3) break;
      let inside = 0;
      for (let i = 0; i < n; i++) {
        const o = i * VS;
        if (a * src[o] + b * src[o + 1] + c * src[o + 2] + d * src[o + 3] >= 0) inside++;
      }
      if (inside === n) continue;
      let m = 0;
      for (let i = 0; i < n; i++) {
        const oc = i * VS;
        const on = ((i + 1) % n) * VS;
        const dc = a * src[oc] + b * src[oc + 1] + c * src[oc + 2] + d * src[oc + 3];
        const dn = a * src[on] + b * src[on + 1] + c * src[on + 2] + d * src[on + 3];
        if (dc >= 0) {
          for (let k = 0; k < VS; k++) dst[m * VS + k] = src[oc + k];
          m++;
        }
        if (dc >= 0 !== dn >= 0) {
          const t = dc / (dc - dn);
          for (let k = 0; k < VS; k++) dst[m * VS + k] = src[oc + k] + (src[on + k] - src[oc + k]) * t;
          m++;
        }
      }
      const tmp = src;
      src = dst;
      dst = tmp;
      n = m;
    }
    if (src !== this.clipA) {
      this.clipB = this.clipA;
      this.clipA = src;
    }
    return n < 3 ? 0 : n;
  }

  private projectClip(slot: number): void {
    const C = this.clipA;
    const S = this.scr;
    const o = slot * VS;
    const iw = 1 / C[o + 3];
    S[o] = (C[o] * iw * 0.5 + 0.5) * this.width;
    S[o + 1] = (0.5 - C[o + 1] * iw * 0.5) * this.height;
    S[o + 2] = this.view.ortho ? 1 - C[o + 2] * iw : iw;
    S[o + 3] = this.view.ortho ? 1 : iw;
    for (let k = 4; k < VS; k++) S[o + k] = C[o + k];
  }

  /**
   * `fill` for the depths of a solid triangle (its corners at `oa` … in the scratch slots): each row from
   * edge to edge, the depth key in even steps. The film camera's shadow maps are large and drawn over many
   * times.
   */
  private fillDepth(
    oa: number,
    ob: number,
    oc: number,
    inv: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    const S = this.scr;
    const X = [S[oa], S[ob], S[oc]];
    const Y = [S[oa + 1], S[ob + 1], S[oc + 1]];
    const behind = this.depthsFirst ? FIRST_BEHIND : 1;
    const Z = [S[oa + 2] * behind, S[ob + 2] * behind, S[oc + 2] * behind];
    const edge = this.depthsFirst ? FIRST_EDGE : SOLID_EDGE;
    const depth = this.depth;
    const zMin = this.zMin;
    const W = this.width;
    // the edge functions: at the first pixel of the first row, per pixel and per row
    const e = [0, 0, 0];
    const ex = [0, 0, 0];
    const ey = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const i = (k + 1) % 3;
      const j = (k + 2) % 3;
      ex[k] = -(Y[j] - Y[i]) * inv;
      ey[k] = (X[j] - X[i]) * inv;
      e[k] = ey[k] * (minY + 0.5 - Y[i]) + ex[k] * (minX + 0.5 - X[i]);
    }
    const dz = ex[0] * Z[0] + ex[1] * Z[1] + ex[2] * Z[2];
    const checked = !(Z[0] >= zMin && Z[1] >= zMin && Z[2] >= zMin);
    for (let y = minY; y <= maxY; y++) {
      const n = y - minY;
      let from = 0;
      let to = maxX - minX;
      let z = 0;
      for (let k = 0; k < 3; k++) {
        const w = e[k] + ey[k] * n;
        z += w * Z[k];
        const d = ex[k];
        if (d > 0) {
          const x = Math.ceil((edge - w) / d);
          if (x > from) from = x;
        } else if (d < 0) {
          const x = Math.floor((edge - w) / d);
          if (x < to) to = x;
        } else if (w < edge) to = -1;
      }
      z += dz * from;
      for (let o = y * W + minX + from, end = y * W + minX + to; o <= end; o++, z += dz)
        if (z > depth[o] && !(checked && z < zMin)) depth[o] = z;
    }
  }

  /**
   * The outline of the leaves on a triangle: one mip level for all of it, by how many texels a sample covers, so
   * that the first pass over the depths and the one that shades find the same holes. Null where the surface is cut
   * out by more than one picture on the UV map.
   */
  private cutOf(mat: SurfaceMaterial, oa: number, ob: number, oc: number, area: number): LeafCut | null {
    const S = this.scr;
    const map = leafCut(mat);
    if (!map || (mat.vertexColors && !(S[oa + 13] === 1 && S[ob + 13] === 1 && S[oc + 13] === 1)))
      return null;
    const [L, top] = [this.cut, map.mip.levels[0]];
    for (let k = 0, o = oa; k < 3; k++, o = k === 1 ? ob : oc) {
      L.u[k] = map.a * S[o + 14] + map.b * S[o + 15] + map.ox;
      L.v[k] = 1 - (map.c * S[o + 14] + map.d * S[o + 15] + map.oy);
    }
    const on = Math.abs((L.u[1] - L.u[0]) * (L.v[2] - L.v[0]) - (L.u[2] - L.u[0]) * (L.v[1] - L.v[0]));
    const texels = (on * top.width * top.height) / Math.abs(area);
    const last = map.mip.levels.length - 1;
    const n = texels > 1 ? Math.min(last, Math.round(0.5 * Math.log2(texels))) : 0;
    const level = map.mip.levels[n];
    L.width = level.width;
    L.height = level.height;
    L.holes = coverageOf(level);
    L.least = (mat.threshold / mat.alpha) * 255;
    return L;
  }

  /** How much of the surface is there (0 … 255) at perspective-correct weights. */
  private cutAt(L: LeafCut, l0: number, l1: number, l2: number): number {
    const { width: w, height: h, holes: D } = L;
    const x = (l0 * L.u[0] + l1 * L.u[1] + l2 * L.u[2]) * w - 0.5;
    const y = (l0 * L.v[0] + l1 * L.v[1] + l2 * L.v[2]) * h - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const ax = x - x0;
    const xa = ((x0 % w) + w) % w;
    const xb = xa + 1 === w ? 0 : xa + 1;
    const top = (((y0 % h) + h) % h) * w;
    const low = top + w === w * h ? 0 : top + w;
    const up = D[top + xa] + (D[top + xb] - D[top + xa]) * ax;
    const down = D[low + xa] + (D[low + xb] - D[low + xa]) * ax;
    return up + (down - up) * (y - y0);
  }

  /**
   * `fillDepth` for a triangle with holes. Light takes the nearest texel; the first pass before the shading one
   * decides for it where there is leaf and where a hole.
   */
  private fillCut(
    L: LeafCut,
    oa: number,
    ob: number,
    oc: number,
    inv: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    const S = this.scr;
    const X = [S[oa], S[ob], S[oc]];
    const Y = [S[oa + 1], S[ob + 1], S[oc + 1]];
    const Q = [S[oa + 3], S[ob + 3], S[oc + 3]];
    const first = this.depthsFirst;
    const behind = first ? FIRST_BEHIND : 1;
    const edge = first ? FIRST_EDGE : SOLID_EDGE;
    const least = L.least;
    const { width: w, height: h, holes: D } = L;
    const { depth, zMin, width: W } = this;
    const ex = [0, 0, 0];
    const ey = [0, 0, 0];
    const e = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const i = (k + 1) % 3;
      const j = (k + 2) % 3;
      ex[k] = -(Y[j] - Y[i]) * inv;
      ey[k] = (X[j] - X[i]) * inv;
      e[k] = ey[k] * (minY + 0.5 - Y[i]) + ex[k] * (minX + 0.5 - X[i]);
    }
    const [U, V] = [L.u, L.v];
    const Z = [S[oa + 2] * behind, S[ob + 2] * behind, S[oc + 2] * behind];
    let dz = 0;
    let dq = 0;
    let du = 0;
    let dv = 0;
    for (let k = 0; k < 3; k++) {
      dz += ex[k] * Z[k];
      dq += ex[k] * Q[k];
      du += ex[k] * Q[k] * U[k];
      dv += ex[k] * Q[k] * V[k];
    }
    for (let y = minY; y <= maxY; y++) {
      const n = y - minY;
      let from = 0;
      let to = maxX - minX;
      let z = 0;
      let q = 0;
      let u = 0;
      let v = 0;
      for (let k = 0; k < 3; k++) {
        const g = e[k] + ey[k] * n;
        z += g * Z[k];
        q += g * Q[k];
        u += g * Q[k] * U[k];
        v += g * Q[k] * V[k];
        const d = ex[k];
        if (d > 0) {
          const x = Math.ceil((edge - g) / d);
          if (x > from) from = x;
        } else if (d < 0) {
          const x = Math.floor((edge - g) / d);
          if (x < to) to = x;
        } else if (g < edge) to = -1;
      }
      z += dz * from;
      q += dq * from;
      u += du * from;
      v += dv * from;
      const end = y * W + minX + to;
      for (let o = y * W + minX + from; o <= end; o++, z += dz, q += dq, u += du, v += dv) {
        if (!(z > depth[o]) || z < zMin) continue;
        const tx = (u / q) * w;
        const ty = (v / q) * h;
        if (first) {
          const x0 = Math.floor(tx - 0.5);
          const y0 = Math.floor(ty - 0.5);
          const ax = tx - 0.5 - x0;
          const xa = ((x0 % w) + w) % w;
          const xb = xa + 1 === w ? 0 : xa + 1;
          const top = (((y0 % h) + h) % h) * w;
          const low = top + w === w * h ? 0 : top + w;
          const up = D[top + xa] + (D[top + xb] - D[top + xa]) * ax;
          const down = D[low + xa] + (D[low + xb] - D[low + xa]) * ax;
          if (up + (down - up) * (ty - 0.5 - y0) < least) continue;
        } else {
          const xa = ((Math.floor(tx) % w) + w) % w;
          if (D[(((Math.floor(ty) % h) + h) % h) * w + xa] < least) continue;
        }
        depth[o] = z;
      }
    }
  }

  /** Rasterizes one screen-space triangle from scratch slots a, b, c. */
  private fill(a: number, b: number, c: number, mat: SurfaceMaterial, back: boolean, wire: number): void {
    const S = this.scr;
    const oa = a * VS;
    const ob = b * VS;
    const oc = c * VS;
    const x0 = S[oa];
    const y0 = S[oa + 1];
    const x1 = S[ob];
    const y1 = S[ob + 1];
    const x2 = S[oc];
    const y2 = S[oc + 1];
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (!(area > 1e-12 || area < -1e-12)) return;
    const W = this.width;
    const H = this.height;
    const minX = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5));
    const maxX = Math.min(W - 1, Math.floor(Math.max(x0, x1, x2) - 0.5));
    const minY = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5));
    const maxY = Math.min(H - 1, Math.floor(Math.max(y0, y1, y2) - 0.5));
    if (minX > maxX || minY > maxY) return;
    if ((this.quickDepths || this.depthsFirst) && this.mode === SHADE_DEPTH && mat.blend !== 1)
      return this.fillDepth(oa, ob, oc, 1 / area, minX, maxX, minY, maxY);
    const inv = 1 / area;
    const strandy = mat.strands === true;
    // (the light takes ribbons of hair as it takes leaves; the camera sees more of them)
    const seen = strandy && (this.depthsFirst || this.mode !== SHADE_DEPTH);
    const cut = this.leafy && mat.blend === 1 && !seen ? this.cutOf(mat, oa, ob, oc, area) : null;
    if (cut && this.mode === SHADE_DEPTH) return this.fillCut(cut, oa, ob, oc, inv, minX, maxX, minY, maxY);
    // normalized barycentric edge functions: w0 = E12 / area, ...
    const a0 = -(y2 - y1) * inv;
    const a1 = -(y0 - y2) * inv;
    const a2 = -(y1 - y0) * inv;
    const z0 = S[oa + 2];
    const z1 = S[ob + 2];
    const z2 = S[oc + 2];
    const q0 = S[oa + 3];
    const q1 = S[ob + 3];
    const q2 = S[oc + 3];
    // wireframe: distance (samples) to each real polygon edge = w_k · |area| / |edge|
    const absA = Math.abs(area);
    const d0 = wire & 2 ? absA / Math.hypot(x2 - x1, y2 - y1) : -1; // edge v1-v2 (opposite v0)
    const d1 = wire & 4 ? absA / Math.hypot(x0 - x2, y0 - y2) : -1; // edge v2-v0
    const d2 = wire & 1 ? absA / Math.hypot(x1 - x0, y1 - y0) : -1; // edge v0-v1
    const wireHalf = this.wireHalfWidth;
    const wc = this.wireColor;
    const flip = back ? -1 : 1;
    const zMin = this.zMin;
    const hair = seen ? this.strandCover : null;
    hair?.triangle(mat.maps!.alpha!, S, oa, ob, oc, a0, a1, a2, inv, this.strandThere);
    if (hair !== null && !this.blendPass && !hair.solid()) return;
    // barycentric increments per pixel row (neighbour pixels for the procedural bump)
    const b0 = (x2 - x1) * inv;
    const b1 = (x0 - x2) * inv;
    const b2 = (x1 - x0) * inv;
    this.filmOf = this.film ? (mat.film ?? null) : null;
    if (this.film) this.film.at.crown = this.leafy;
    if (this.film && this.mode === SHADE_MATERIAL) {
      let turn2 = 0;
      for (let k = 4; k < 7; k++) {
        const gx = a0 * S[oa + k] + a1 * S[ob + k] + a2 * S[oc + k];
        const gy = b0 * S[oa + k] + b1 * S[ob + k] + b2 * S[oc + k];
        turn2 += gx * gx + gy * gy;
      }
      this.film.at.spread = highlightSpread(turn2 * this.shadingBlock * this.shadingBlock);
    }
    if (this.film?.toon) {
      // how far the surface turns from one output pixel to the next
      const turn = (p: number, q: number) =>
        Math.abs(S[p + 4] - S[q + 4]) + Math.abs(S[p + 5] - S[q + 5]) + Math.abs(S[p + 6] - S[q + 6]);
      this.film.at.turn =
        (Math.max(turn(oa, ob), turn(oa, oc), turn(ob, oc)) * this.shadingBlock) / Math.sqrt(Math.abs(area));
    }
    const blend = mat.blend;
    const depthOnly = this.mode === SHADE_DEPTH;
    // depth passes read textures only for the alpha of alpha-clipped surfaces
    const textured = this.mode === SHADE_MATERIAL || (depthOnly && blend === 1);
    const tex = textured ? mat.tex : null;
    const proc = textured ? (mat.procedural ?? null) : null;
    const maps = textured ? (mat.maps ?? null) : null;
    const water = this.mode === SHADE_MATERIAL ? (mat.water ?? null) : null;
    const ms = this.mapSampler;
    let mapsReady = false;
    // (below 0: a face made after the painting, with no place on it)
    const paint = textured && !depthOnly && mat.painted && S[oa + 22] >= 0 ? this.paint : null;
    const ps = this.paintSampler;
    let paintReady = false;
    const serial = proc ? (this.triSerial = (this.triSerial + 1) | 0) : 0;
    const depth = this.depth;
    const color = this.color;
    const cov = this.cov;
    const blk = this.shadingBlock;
    // (the ribbons of a head that share a pixel share its light: working it out is what costs time)
    const hairCols = Math.ceil(W / Math.max(1, blk)) + 1;
    let hairs: Float32Array | null = null;
    let hairRest = 0;
    if (hair !== null && this.film && !depthOnly) {
      hairRest = hairCols * (Math.ceil(H / Math.max(1, blk)) + 1);
      const size = Math.ceil(hairRest * 1.25 + hairCols) * HAIR_VALUES;
      if (this.hairs?.length !== size) this.hairs = new Float32Array(size);
      hairs = this.hairs;
    }
    // msaa: one shaded colour per output pixel and triangle (see `msaa`)
    const msaa = this.msaa && !depthOnly;
    const shSerial = msaa ? (this.shSerial = (this.shSerial + 1) | 0) : 0;
    const shTri = this.shTri;
    const shRow = this.shRow;
    const sv = this.shVal;
    // the samples' alpha decides their coverage (clip, or blend in the transparent pass)
    const needAlpha = hair === null && (blend === 1 || (blend === 2 && this.blendPass));
    const amb = this.blendPass ? null : this.ambientShare;
    const parts = this.blendPass && !this.partsBlended && !strandy ? null : this.parts;
    const partOf = this.itemIndex * 256 + (mat.number ?? 0);
    const occluded = maps?.occlusion ?? null;
    this.trackAmbient = amb !== null || occluded !== null;
    const pix = this.pixels;
    const pixW = pix ? pix.width : 0;
    // (the opaque pass records each pixel's nearest sample inline: a call per sample costs more)
    const pixKey = pix ? pix.key : null;
    const pixNormal = pix ? pix.normal : NO_FLOATS;
    const pixObject = pix ? pix.object : null;
    const objIndex = this.objectIndex;
    const pixTri = pix?.tri ?? null;
    const pixItem = pix?.item ?? null;
    const triIndex = this.triIndex;
    const itemIndex = this.itemIndex;
    const shadowed = this.shadowMaps !== null || this.skyShade !== null;
    /** The first pass has found the samples that lie on this leaf. */
    const sifted = (cut !== null || hair !== null) && this.depthsDrawn && !this.blendPass;
    // top-left fill rule: a sample exactly on an edge shared by two triangles belongs to one of
    // them only (blended surfaces must not be drawn twice along their triangulation diagonals)
    const e0 = a0 > 0 || (a0 === 0 && b0 > 0) ? -1e-7 : 1e-7;
    const e1 = a1 > 0 || (a1 === 0 && b1 > 0) ? -1e-7 : 1e-7;
    const e2 = a2 > 0 || (a2 === 0 && b2 > 0) ? -1e-7 : 1e-7;
    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      const cx0 = minX + 0.5;
      let w0 = ((x2 - x1) * (cy - y1) - (y2 - y1) * (cx0 - x1)) * inv;
      let w1 = ((x0 - x2) * (cy - y2) - (y0 - y2) * (cx0 - x2)) * inv;
      let w2 = ((x1 - x0) * (cy - y0) - (y1 - y0) * (cx0 - x0)) * inv;
      let row = py * W + minX;
      // output pixel row of these samples (procedural and msaa caches, pixel buffers)
      const rowBlk = blk > 1 ? (py / blk) | 0 : py;
      const pixRow = rowBlk * pixW;
      let first = minX;
      let end = maxX;
      if (hair !== null) {
        // (ribbons are long and thin: only the part of the row that lies on this one)
        let from = 0;
        let to = maxX - minX;
        if (a0 > 0) from = Math.max(from, (e0 - w0) / a0);
        else if (a0 < 0) to = Math.min(to, (e0 - w0) / a0);
        if (a1 > 0) from = Math.max(from, (e1 - w1) / a1);
        else if (a1 < 0) to = Math.min(to, (e1 - w1) / a1);
        if (a2 > 0) from = Math.max(from, (e2 - w2) / a2);
        else if (a2 < 0) to = Math.min(to, (e2 - w2) / a2);
        if (!(from <= to + 1)) continue;
        const skip = Math.max(0, Math.floor(from) - 1);
        first += skip;
        end = Math.min(maxX, minX + Math.ceil(to) + 1);
        row += skip;
        w0 += a0 * skip;
        w1 += a1 * skip;
        w2 += a2 * skip;
      }
      for (let px = first; px <= end; px++, row++, w0 += a0, w1 += a1, w2 += a2) {
        if (w0 < e0 || w1 < e1 || w2 < e2) continue;
        const z = w0 * z0 + w1 * z1 + w2 * z2;
        if (z <= depth[row] || z < zMin || (sifted && depth[row] < z * DRAWN_FIRST)) continue;
        let hairy = 0;
        if (hair !== null) {
          hairy = hair.at(w0 * q0, w1 * q1, w2 * q2);
          // (the first pass stays a hair behind, as for everything solid)
          if (this.blendPass ? hairy >= 1 || hairy < 0.05 : hairy < 1) continue;
          if (depthOnly) {
            depth[row] = z * FIRST_BEHIND;
            continue;
          }
        }
        // output pixel column of this sample
        const slot = blk > 1 ? (px / blk) | 0 : px;
        const hit = msaa && shTri[slot] === shSerial && shRow[slot] === rowBlk;
        let l0 = 0;
        let l1 = 0;
        let l2 = 0;
        let cr = 1;
        let cg = 1;
        let cb = 1;
        let ca = 1;
        // procedural channels override the material values; they are evaluated once per output
        // pixel and triangle (cached per output-pixel column) and shared by its samples
        let sm = mat;
        let br = mat.r;
        let bg = mat.g;
        let bb = mat.b;
        const pv = this.procVal;
        let po = 0;
        // (a depth pass of an opaque surface, or a shaded colour from the msaa cache, needs none
        // of the interpolated attributes unless the sample's alpha decides its coverage)
        if (needAlpha || !(hit || depthOnly)) {
          // perspective-correct weights
          l0 = w0 * q0;
          l1 = w1 * q1;
          l2 = w2 * q2;
          const s = 1 / (l0 + l1 + l2);
          l0 *= s;
          l1 *= s;
          l2 *= s;
          if (mat.vertexColors) {
            cr = l0 * S[oa + 10] + l1 * S[ob + 10] + l2 * S[oc + 10];
            cg = l0 * S[oa + 11] + l1 * S[ob + 11] + l2 * S[oc + 11];
            cb = l0 * S[oa + 12] + l1 * S[ob + 12] + l2 * S[oc + 12];
            ca = l0 * S[oa + 13] + l1 * S[ob + 13] + l2 * S[oc + 13];
          }
          if (tex) {
            const u =
              (l0 * S[oa + 14] + l1 * S[ob + 14] + l2 * S[oc + 14]) * mat.texScale[0] + mat.texOffset[0];
            const v =
              (l0 * S[oa + 15] + l1 * S[ob + 15] + l2 * S[oc + 15]) * mat.texScale[1] + mat.texOffset[1];
            this.sample(tex, u, v);
            if (!mat.alphaOnly) {
              cr *= this.texR;
              cg *= this.texG;
              cb *= this.texB;
            }
            ca *= this.texA;
          }
          if (proc) {
            po = slot * PROC_VALUES;
            if (this.procTri[slot] !== serial || this.procRow[slot] !== rowBlk) {
              this.procTri[slot] = serial;
              this.procRow[slot] = rowBlk;
              this.shadeProcedural(proc, mat, l0, l1, l2, oa, ob, oc, po);
            }
            br = pv[po];
            bg = pv[po + 1];
            bb = pv[po + 2];
            ca *= pv[po + 3];
            const pm = this.pm;
            pm.metallic = pv[po + 4];
            pm.roughness = pv[po + 5];
            pm.er = pv[po + 6];
            pm.eg = pv[po + 7];
            pm.eb = pv[po + 8];
            // (glass stays glass: without these a transmissive material with a procedural texture
            // was shaded as an opaque diffuse surface)
            pm.transmission = mat.transmission;
            pm.ior = mat.ior;
            sm = pm;
          }
          if (maps) {
            if (!mapsReady) {
              mapsReady = true;
              ms.triangle(maps, S, oa, ob, oc, q0, q1, q2, a0, a1, a2, b0, b1, b2);
            }
            if (needAlpha && hair === null && (maps.base || maps.alpha)) {
              // (per sample: a cut-out's outline is as smooth as a triangle's)
              if (!cut) ca *= ms.opacity(l0, l1, l2);
              else if (!sifted && this.cutAt(cut, l0, l1, l2) < cut.least) continue;
            }
          }
        }
        // coverage: alpha clip (binary) or, in the transparent pass, alpha blending
        let a = 1;
        if (hair !== null) a = this.blendPass ? hairy : 1;
        else if (blend === 1) {
          if (mat.alpha * ca < mat.threshold) continue;
          if (
            mat.water?.dry(
              l0 * S[oa + 7] + l1 * S[ob + 7] + l2 * S[oc + 7],
              l0 * S[oa + 8] + l1 * S[ob + 8] + l2 * S[oc + 8],
              l0 * S[oa + 9] + l1 * S[ob + 9] + l2 * S[oc + 9],
            )
          )
            continue;
        } else if (blend === 2 && this.blendPass) {
          a = mat.alpha * ca;
          if (!(a > 1e-4)) continue;
          if (a > 1) a = 1;
        }
        if (!this.blendPass) depth[row] = z;
        if (depthOnly) continue;
        let r: number;
        let g: number;
        let b: number;
        // glass (transparent pass): the share of what is behind it that it lets through
        let tr = 0;
        let tg = 0;
        let tb = 0;
        // ambient / environment part of the colour (ambient occlusion)
        let ar = 0;
        let ag = 0;
        let ab = 0;
        // their packed share of the colour (see `packAmbient`), when known (cached)
        let packed = -1;
        let nx: number;
        let ny: number;
        let nz: number;
        if (hit) {
          const o = slot * SHADE_VALUES;
          r = sv[o];
          g = sv[o + 1];
          b = sv[o + 2];
          tr = sv[o + 3];
          tg = sv[o + 4];
          tb = sv[o + 5];
          ar = sv[o + 6];
          ag = sv[o + 7];
          ab = sv[o + 8];
          nx = sv[o + 9];
          ny = sv[o + 10];
          nz = sv[o + 11];
          packed = sv[o + 12];
        } else {
          nx = (l0 * S[oa + 4] + l1 * S[ob + 4] + l2 * S[oc + 4]) * flip;
          ny = (l0 * S[oa + 5] + l1 * S[ob + 5] + l2 * S[oc + 5]) * flip;
          nz = (l0 * S[oa + 6] + l1 * S[ob + 6] + l2 * S[oc + 6]) * flip;
          const nl = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
          nx *= nl;
          ny *= nl;
          nz *= nl;
          let wx = l0 * S[oa + 7] + l1 * S[ob + 7] + l2 * S[oc + 7];
          let wy = l0 * S[oa + 8] + l1 * S[ob + 8] + l2 * S[oc + 8];
          let wz = l0 * S[oa + 9] + l1 * S[ob + 9] + l2 * S[oc + 9];
          if (hairs !== null) {
            // (the light as it is just over the hair: ribbons that lie on each other do not darken one another)
            wx += HAIR_LIFT * nx;
            wy += HAIR_LIFT * ny;
            wz += HAIR_LIFT * nz;
          }
          if (proc?.normal && proc.bump !== 0) {
            if (pv[po + 9] === pv[po + 9]) {
              // bumped normal of this pixel's first sample (not NaN)
              nx = pv[po + 9];
              ny = pv[po + 10];
              nz = pv[po + 11];
            } else {
              // offsets to the neighbour pixels (like the shader's dFdx/dFdy), then Mikkelsen bump
              const pn = this.pn;
              pn[0] = nx;
              pn[1] = ny;
              pn[2] = nz;
              this.coordAt(proc.normal, l0, l1, l2, oa, ob, oc, this.pc);
              if (
                this.neighbour(
                  proc.normal,
                  w0 + a0,
                  w1 + a1,
                  w2 + a2,
                  q0,
                  q1,
                  q2,
                  oa,
                  ob,
                  oc,
                  wx,
                  wy,
                  wz,
                  0,
                ) &&
                this.neighbour(proc.normal, w0 + b0, w1 + b1, w2 + b2, q0, q1, q2, oa, ob, oc, wx, wy, wz, 1)
              ) {
                const h0 = pv[po + 12];
                bumpNormal(
                  proc.normal,
                  proc.bump,
                  this.pc,
                  this.pcx,
                  this.pcy,
                  this.ppx,
                  this.ppy,
                  pn,
                  pn,
                  h0,
                );
                nx = pn[0];
                ny = pn[1];
                nz = pn[2];
              }
              pv[po + 9] = nx;
              pv[po + 10] = ny;
              pv[po + 11] = nz;
            }
          }
          // the surface's own normal: what the passes and the ambient occlusion go by (a normal map's
          // grain would only make them noisy)
          const ux = nx;
          const uy = ny;
          const uz = nz;
          let open = 1;
          if (maps) {
            const pm = this.pm;
            if (sm !== pm) {
              pm.metallic = mat.metallic;
              pm.roughness = mat.roughness;
              pm.er = mat.er;
              pm.eg = mat.eg;
              pm.eb = mat.eb;
              pm.transmission = mat.transmission;
              pm.ior = mat.ior;
              sm = pm;
            }
            ms.at(l0, l1, l2, msaa ? blk : 1);
            if (maps.base) {
              const k = maps.base.strength;
              ms.read(maps.base);
              br *= 1 + (ms.r - 1) * k;
              bg *= 1 + (ms.g - 1) * k;
              bb *= 1 + (ms.b - 1) * k;
            }
            if (maps.metallic) {
              ms.read(maps.metallic);
              pm.metallic *= 1 + (ms.b - 1) * maps.metallic.strength;
            }
            if (maps.roughness) {
              ms.read(maps.roughness);
              pm.roughness *= 1 + (ms.g - 1) * maps.roughness.strength;
            }
            if (maps.emission) {
              const k = maps.emission.strength;
              ms.read(maps.emission);
              pm.er *= 1 + (ms.r - 1) * k;
              pm.eg *= 1 + (ms.g - 1) * k;
              pm.eb *= 1 + (ms.b - 1) * k;
            }
            if (occluded) {
              ms.read(occluded);
              open = 1 + (ms.r - 1) * occluded.strength;
            }
            if (maps.normal) {
              ms.bend(maps.normal, maps.normalStrength, nx, ny, nz);
              nx = ms.nx;
              ny = ms.ny;
              nz = ms.nz;
              pm.roughness = spreadRoughness(pm.roughness, ms.spread);
            }
          }
          if (paint) {
            if (!paintReady) {
              paintReady = true;
              ps.triangle(paint, S, oa, ob, oc, q0, q1, q2, a0, a1, a2, b0, b1, b2);
            }
            ps.at(l0, l1, l2, msaa ? blk : 1);
            ps.read(paint.base!);
            br *= cr * ps.r;
            bg *= cg * ps.g;
            bb *= cb * ps.b;
            cr = cg = cb = 1;
            ps.read(paint.emission!);
            br += ps.r;
            bg += ps.g;
            bb += ps.b;
          }
          if (water) {
            water.at(
              l0 * S[oa + 16] + l1 * S[ob + 16] + l2 * S[oc + 16],
              l0 * S[oa + 17] + l1 * S[ob + 17] + l2 * S[oc + 17],
              l0 * S[oa + 18] + l1 * S[ob + 18] + l2 * S[oc + 18],
              wx,
              wy,
              wz,
            );
            nx = water.nx;
            ny = water.ny;
            nz = water.nz;
            sm = water.material;
            br = sm.r;
            bg = sm.g;
            bb = sm.b;
            cr = cg = cb = 1;
          }
          if (shadowed) {
            // the shadow filter's rotation: per sample, or per pixel when shading per pixel
            this.shadeX = msaa ? slot : px;
            this.shadeY = msaa ? rowBlk : py;
          }
          if (this.hasStrands && this.filmOf !== null) {
            const T = this.strands;
            this.strandX = l0 * T[0] + l1 * T[3] + l2 * T[6];
            this.strandY = l0 * T[1] + l1 * T[4] + l2 * T[7];
            this.strandZ = l0 * T[2] + l1 * T[5] + l2 * T[8];
          }
          // (thin hairs take the light of the solid one behind them, or have one for two by two pixels)
          let lightAt = (rowBlk * hairCols + slot) * HAIR_VALUES;
          let known = -1;
          if (hairs !== null && this.mode === SHADE_MATERIAL) {
            known = this.hairLight(hairs, lightAt, z, nx, ny, nz);
            if (known < 0 && this.blendPass) {
              lightAt = (hairRest + (rowBlk >> 1) * ((hairCols + 1) >> 1) + (slot >> 1)) * HAIR_VALUES;
              known = this.hairLight(hairs, lightAt, z, nx, ny, nz);
            }
          }
          if (known >= 0) this.litAs(hairs!, known, br * cr, bg * cg, bb * cb);
          else if (this.mode === SHADE_SOLID) this.shadeSolid(mat, nx, ny, nz);
          else if (
            (this.ground !== null || this.prints !== null) &&
            !water &&
            !this.blendPass &&
            this.weathered(sm, ux, uy, uz, nx, ny, nz, wx, wy, wz, br * cr, bg * cg, bb * cb)
          ) {
            nx = ux;
            ny = uy;
            nz = uz;
          } else this.shadeMaterial(sm, nx, ny, nz, wx, wy, wz, br * cr, bg * cg, bb * cb);
          if (hairs !== null && known < 0)
            this.keepHairLight(hairs, lightAt, z, nx, ny, nz, br * cr, bg * cg, bb * cb);
          if (water) {
            // the way the water lies: what the passes go by, and no corners for ambient occlusion
            nx = ux;
            ny = uy;
            nz = uz;
            this.outAR = this.outAG = this.outAB = 0;
          }
          if (maps) {
            nx = ux;
            ny = uy;
            nz = uz;
            if (open < 1) {
              this.outR -= this.outAR * (1 - open);
              this.outG -= this.outAG * (1 - open);
              this.outB -= this.outAB * (1 - open);
              this.outAR *= open;
              this.outAG *= open;
              this.outAB *= open;
            }
          }
          r = this.outR;
          g = this.outG;
          b = this.outB;
          if (amb) {
            ar = this.outAR;
            ag = this.outAG;
            ab = this.outAB;
          }
          // glass (transparent pass): the share of what is behind it that it lets through, per
          // channel: base colour × (1 − Fresnel) × transmission
          const trans = mat.transmission ?? 0;
          if (this.blendPass && trans > 0 && this.mode === SHADE_MATERIAL) {
            const ior = mat.ior ?? 1.5;
            const f = (ior - 1) / (ior + 1);
            const f0 = f * f;
            const cv = 1 - (this.outNdv > 0 ? this.outNdv : 0);
            const cv2 = cv * cv;
            const k = trans * (1 - sm.metallic) * (1 - (f0 + (1 - f0) * cv2 * cv2 * cv));
            tr = k * Math.min(1, br * cr);
            tg = k * Math.min(1, bg * cg);
            tb = k * Math.min(1, bb * cb);
          }
          if (
            mat.pane &&
            this.panes !== null &&
            this.mode === SHADE_MATERIAL &&
            this.panes.at(wx, wy, wz, ux, uy, this.pixelAt(wx, wy, wz))
          ) {
            // a drop stands on the pane: it has the picture of what is behind it upside down
            const k = this.panes.cover;
            this.shadeDrop(this.panes, ux, uy, uz, wx, wy, wz, this.blendPass);
            if (this.blendPass) {
              // (so that the blending below gives a share k of the drop, whatever the pane lets through)
              const d = (k / a) * 0.8;
              const keep = 1 - k * 0.8;
              r = r * keep + this.outR * d;
              g = g * keep + this.outG * d;
              b = b * keep + this.outB * d;
              tr = (keep * (1 - a + a * tr) - 1 + a) / a;
              tg = (keep * (1 - a + a * tg) - 1 + a) / a;
              tb = (keep * (1 - a + a * tb) - 1 + a) / a;
            } else {
              r += (this.outR - r) * k * 0.7;
              g += (this.outG - g) * k * 0.7;
              b += (this.outB - b) * k * 0.7;
            }
          }
          if (this.mistDensity > 0 && this.mode === SHADE_MATERIAL) {
            // FogExp2 over the planar view depth (as three.js scene fog); the mist colour fills in
            // only for the part of the view that ends here, not for what glass lets through (that
            // is misted by its own depth, so the mist behind glass matches the mist around it)
            const e = this.view.eye;
            const f = this.view.forward;
            let k = this.mistDensity * ((wx - e[0]) * f[0] + (wy - e[1]) * f[1] + (wz - e[2]) * f[2]);
            if (this.mistGround !== null) k *= mistShare(this.mistGround, e[2], wz);
            const m = 1 - Math.exp(-k * k);
            const mc = this.mistColor;
            r += (mc[0] * (1 - tr) - r) * m;
            g += (mc[1] * (1 - tg) - g) * m;
            b += (mc[2] * (1 - tb) - b) * m;
            if (amb) {
              ar *= 1 - m;
              ag *= 1 - m;
              ab *= 1 - m;
            }
          }
          if (mat.behindClouds === true && this.sky !== null) {
            // it stands in the sky itself
            const e = this.view.eye;
            const x = wx - e[0];
            const y = wy - e[1];
            const z = wz - e[2];
            const l = Math.hypot(x, y, z) || 1;
            const c = this.cloudTmp;
            cloudsBefore(this.sky.model, x / l, y / l, z / l, CLOUD_LOOK, c);
            const k = this.sky.scale;
            r = r * c[3] + c[0] * k;
            g = g * c[3] + c[1] * k;
            b = b * c[3] + c[2] * k;
          }
          if (msaa) {
            const o = slot * SHADE_VALUES;
            sv[o] = r;
            sv[o + 1] = g;
            sv[o + 2] = b;
            sv[o + 3] = tr;
            sv[o + 4] = tg;
            sv[o + 5] = tb;
            sv[o + 6] = ar;
            sv[o + 7] = ag;
            sv[o + 8] = ab;
            sv[o + 9] = nx;
            sv[o + 10] = ny;
            sv[o + 11] = nz;
            if (amb) packed = packAmbient(ar, ag, ab, r, g, b);
            sv[o + 12] = packed;
            shTri[slot] = shSerial;
            shRow[slot] = rowBlk;
          }
        }
        if (wire) {
          let d = Infinity;
          if (d0 >= 0) d = w0 * d0;
          if (d1 >= 0 && w1 * d1 < d) d = w1 * d1;
          if (d2 >= 0 && w2 * d2 < d) d = w2 * d2;
          if (d < wireHalf) {
            const k = wc[3];
            r += (wc[0] - r) * k;
            g += (wc[1] - g) * k;
            b += (wc[2] - b) * k;
            ar *= 1 - k;
            ag *= 1 - k;
            ab *= 1 - k;
            packed = -1;
          }
        }
        if (this.blendPass) {
          // premultiplied "over": the covered fraction a shows this surface plus, through glass,
          // what is behind it (transmittance tr, tg, tb)
          const o3 = row * 3;
          color[o3] = a * r + color[o3] * (1 - a + a * tr);
          color[o3 + 1] = a * g + color[o3 + 1] * (1 - a + a * tg);
          color[o3 + 2] = a * b + color[o3 + 2] * (1 - a + a * tb);
          const opacity = a * (1 - (0.2126 * tr + 0.7152 * tg + 0.0722 * tb));
          cov[row] = opacity + cov[row] * (1 - opacity);
          if (pix && (hair !== null ? a >= STRAND_COUNTS : (pixTri ? opacity : a) >= this.pixelsBlendAlpha))
            this.coverPixel(pix, pixRow + slot, z, nx, ny, nz);
          if (parts !== null && opacity >= (hair !== null ? STRAND_COUNTS : this.pixelsBlendAlpha))
            parts[row] = partOf;
          continue;
        }
        color[row * 3] = r;
        color[row * 3 + 1] = g;
        color[row * 3 + 2] = b;
        cov[row] = 1;
        if (parts !== null) parts[row] = partOf;
        if (amb) amb[row] = packed >= 0 ? packed : packAmbient(ar, ag, ab, r, g, b);
        if (pixKey !== null) {
          // as `coverPixel`
          const p = pixRow + slot;
          if (z > pixKey[p]) {
            pixKey[p] = z;
            pixNormal[p * 3] = nx;
            pixNormal[p * 3 + 1] = ny;
            pixNormal[p * 3 + 2] = nz;
            if (pixObject !== null) pixObject[p] = objIndex;
            if (pixTri !== null && pixItem !== null) {
              pixTri[p] = triIndex;
              pixItem[p] = itemIndex;
            }
          }
        }
      }
    }
  }

  /** The place of the light another ribbon of the same head had at this pixel, near by and facing alike; −1: none. */
  private hairLight(L: Float32Array, o: number, z: number, nx: number, ny: number, nz: number): number {
    if (L[o] !== this.itemIndex + 1) return -1;
    const near = z / L[o + 1];
    if (near < 0.98 || near > 1.02 || nx * L[o + 2] + ny * L[o + 3] + nz * L[o + 4] < 0.9) return -1;
    return o;
  }

  private keepHairLight(
    L: Float32Array,
    o: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
  ): void {
    L[o] = this.itemIndex + 1;
    L[o + 1] = z;
    L[o + 2] = nx;
    L[o + 3] = ny;
    L[o + 4] = nz;
    L[o + 5] = r;
    L[o + 6] = g;
    L[o + 7] = b;
    L[o + 8] = this.outR;
    L[o + 9] = this.outG;
    L[o + 10] = this.outB;
    L[o + 11] = this.outAR;
    L[o + 12] = this.outAG;
    L[o + 13] = this.outAB;
  }

  /** A hair of another tone in the light kept at `o`. */
  private litAs(L: Float32Array, o: number, r: number, g: number, b: number): void {
    const kr = Math.min(1.8, Math.max(0.55, (r + 0.02) / (L[o + 5] + 0.02)));
    const kg = Math.min(1.8, Math.max(0.55, (g + 0.02) / (L[o + 6] + 0.02)));
    const kb = Math.min(1.8, Math.max(0.55, (b + 0.02) / (L[o + 7] + 0.02)));
    this.outR = L[o + 8] * kr;
    this.outG = L[o + 9] * kg;
    this.outB = L[o + 10] * kb;
    this.outAR = L[o + 11] * kr;
    this.outAG = L[o + 12] * kg;
    this.outAB = L[o + 13] * kb;
  }

  /**
   * Records a sample as its output pixel's nearest one when it is (the depth key only grows: over
   * all writes, the largest key is the one the depth buffer finally holds for some sample).
   */
  private coverPixel(pix: PixelBuffers, p: number, z: number, nx: number, ny: number, nz: number): void {
    if (!(z > pix.key[p])) return;
    pix.key[p] = z;
    pix.normal[p * 3] = nx;
    pix.normal[p * 3 + 1] = ny;
    pix.normal[p * 3 + 2] = nz;
    if (pix.object) pix.object[p] = this.objectIndex;
    if (pix.tri && pix.item) {
      pix.tri[p] = this.triIndex;
      pix.item[p] = this.itemIndex;
    }
  }

  /** Texture coordinate of a procedural channel at perspective-correct barycentrics l0..l2. */
  private coordAt(
    c: CompiledProcedural,
    l0: number,
    l1: number,
    l2: number,
    oa: number,
    ob: number,
    oc: number,
    out: Vec3,
  ): void {
    const S = this.scr;
    const u = l0 * S[oa + 14] + l1 * S[ob + 14] + l2 * S[oc + 14];
    const v = l0 * S[oa + 15] + l1 * S[ob + 15] + l2 * S[oc + 15];
    if (c.mapping === 2) {
      compiledCoord(2, 0, 0, 0, this.texMin, this.texSize, u, v, out);
      return;
    }
    if (c.mapping === 0) {
      // GENERATED: undeformed position (sticks to the surface under deformation)
      compiledCoord(
        0,
        l0 * S[oa + 16] + l1 * S[ob + 16] + l2 * S[oc + 16],
        l0 * S[oa + 17] + l1 * S[ob + 17] + l2 * S[oc + 17],
        l0 * S[oa + 18] + l1 * S[ob + 18] + l2 * S[oc + 18],
        this.texMin,
        this.texSize,
        u,
        v,
        out,
      );
      return;
    }
    const wx = l0 * S[oa + 7] + l1 * S[ob + 7] + l2 * S[oc + 7];
    const wy = l0 * S[oa + 8] + l1 * S[ob + 8] + l2 * S[oc + 8];
    const wz = l0 * S[oa + 9] + l1 * S[ob + 9] + l2 * S[oc + 9];
    const M = this.invWorld;
    compiledCoord(
      c.mapping,
      M[0] * wx + M[4] * wy + M[8] * wz + M[12],
      M[1] * wx + M[5] * wy + M[9] * wz + M[13],
      M[2] * wx + M[6] * wy + M[10] * wz + M[14],
      this.texMin,
      this.texSize,
      u,
      v,
      out,
    );
  }

  /**
   * Evaluates the procedural channels of a material at perspective-correct barycentrics l0..l2
   * into `procVal[o ..]` (see PROC_VALUES): every distinct pattern once, then each channel's ramp.
   */
  private shadeProcedural(
    p: ProceduralSurface,
    mat: SurfaceMaterial,
    l0: number,
    l1: number,
    l2: number,
    oa: number,
    ob: number,
    oc: number,
    o: number,
  ): void {
    const pat = this.patBuf;
    const pc = this.pc;
    for (let i = 0; i < p.patterns.length; i++) {
      const c = p.patterns[i];
      this.coordAt(c, l0, l1, l2, oa, ob, oc, pc);
      samplePattern(c, pc[0], pc[1], pc[2], pat, i * PATTERN_STRIDE);
    }
    const out = this.procVal;
    const v = this.pxv;
    const of = p.patternOf;
    let ca = 1;
    if (p.base_color) {
      rampPattern(p.base_color, pat, of.base_color * PATTERN_STRIDE, v);
      out[o] = v[0] > 0 ? v[0] : 0;
      out[o + 1] = v[1] > 0 ? v[1] : 0;
      out[o + 2] = v[2] > 0 ? v[2] : 0;
      ca *= clamp01(v[3]);
    } else {
      out[o] = mat.r;
      out[o + 1] = mat.g;
      out[o + 2] = mat.b;
    }
    if (p.alpha) {
      rampPattern(p.alpha, pat, of.alpha * PATTERN_STRIDE, v);
      ca *= clamp01(v[0]);
    }
    out[o + 3] = ca;
    if (p.metallic) {
      rampPattern(p.metallic, pat, of.metallic * PATTERN_STRIDE, v);
      out[o + 4] = clamp01(v[0]);
    } else out[o + 4] = mat.metallic;
    if (p.roughness) {
      rampPattern(p.roughness, pat, of.roughness * PATTERN_STRIDE, v);
      out[o + 5] = clamp01(v[0]);
    } else out[o + 5] = mat.roughness;
    if (p.emission) {
      rampPattern(p.emission, pat, of.emission * PATTERN_STRIDE, v);
      const es = mat.emissionStrength ?? 0;
      out[o + 6] = (v[0] > 0 ? v[0] : 0) * es;
      out[o + 7] = (v[1] > 0 ? v[1] : 0) * es;
      out[o + 8] = (v[2] > 0 ? v[2] : 0) * es;
    } else {
      out[o + 6] = mat.er;
      out[o + 7] = mat.eg;
      out[o + 8] = mat.eb;
    }
    // bumped normal: computed by the first shaded sample; the height at this point
    out[o + 9] = NaN;
    if (p.normal) {
      rampPattern(p.normal, pat, of.normal * PATTERN_STRIDE, v);
      out[o + 12] = v[0];
    }
  }

  /**
   * World-position and texture-coordinate offsets from the current pixel (world position wx..wz,
   * coordinate `pc`) to a neighbour with screen-linear barycentrics w0..w2 (`axis` 0 → x, 1 → y).
   * False when the neighbour lies beyond the triangle plane's horizon.
   */
  private neighbour(
    c: CompiledProcedural,
    w0: number,
    w1: number,
    w2: number,
    q0: number,
    q1: number,
    q2: number,
    oa: number,
    ob: number,
    oc: number,
    wx: number,
    wy: number,
    wz: number,
    axis: number,
  ): boolean {
    let l0 = w0 * q0;
    let l1 = w1 * q1;
    let l2 = w2 * q2;
    const sum = l0 + l1 + l2;
    if (!(sum > 1e-12)) return false;
    const s = 1 / sum;
    l0 *= s;
    l1 *= s;
    l2 *= s;
    const S = this.scr;
    const dp = axis ? this.ppy : this.ppx;
    const dc = axis ? this.pcy : this.pcx;
    dp[0] = l0 * S[oa + 7] + l1 * S[ob + 7] + l2 * S[oc + 7] - wx;
    dp[1] = l0 * S[oa + 8] + l1 * S[ob + 8] + l2 * S[oc + 8] - wy;
    dp[2] = l0 * S[oa + 9] + l1 * S[ob + 9] + l2 * S[oc + 9] - wz;
    this.coordAt(c, l0, l1, l2, oa, ob, oc, dc);
    const pc = this.pc;
    dc[0] -= pc[0];
    dc[1] -= pc[1];
    dc[2] -= pc[2];
    return true;
  }

  /** Bilinear, repeat-wrapped texture lookup in linear space (editor UVs have V up). */
  private sample(t: SampledTexture, u: number, v: number): void {
    const w = t.width;
    const h = t.height;
    const fx = u * w - 0.5;
    const fy = (1 - v) * h - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const ax = fx - x0;
    const ay = fy - y0;
    const xa = ((x0 % w) + w) % w;
    const ya = ((y0 % h) + h) % h;
    const xb = xa + 1 === w ? 0 : xa + 1;
    const yb = ya + 1 === h ? 0 : ya + 1;
    const d = t.data;
    const i00 = (ya * w + xa) * 4;
    const i10 = (ya * w + xb) * 4;
    const i01 = (yb * w + xa) * 4;
    const i11 = (yb * w + xb) * 4;
    const w00 = (1 - ax) * (1 - ay);
    const w10 = ax * (1 - ay);
    const w01 = (1 - ax) * ay;
    const w11 = ax * ay;
    const L = SRGB_TO_LINEAR;
    this.texR = L[d[i00]] * w00 + L[d[i10]] * w10 + L[d[i01]] * w01 + L[d[i11]] * w11;
    this.texG = L[d[i00 + 1]] * w00 + L[d[i10 + 1]] * w10 + L[d[i01 + 1]] * w01 + L[d[i11 + 1]] * w11;
    this.texB = L[d[i00 + 2]] * w00 + L[d[i10 + 2]] * w10 + L[d[i01 + 2]] * w01 + L[d[i11 + 2]] * w11;
    this.texA = (d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11) / 255;
  }

  /** Principled-ish shading: Lambert + normalized Blinn–Phong, world ambient and emission. */
  private shadeMaterial(
    m: SurfaceMaterial,
    nx: number,
    ny: number,
    nz: number,
    px: number,
    py: number,
    pz: number,
    br: number,
    bg: number,
    bb: number,
  ): void {
    let vx: number;
    let vy: number;
    let vz: number;
    if (this.view.ortho) {
      vx = -this.view.forward[0];
      vy = -this.view.forward[1];
      vz = -this.view.forward[2];
    } else {
      vx = this.view.eye[0] - px;
      vy = this.view.eye[1] - py;
      vz = this.view.eye[2] - pz;
      const l = 1 / (Math.sqrt(vx * vx + vy * vy + vz * vz) || 1);
      vx *= l;
      vy *= l;
      vz *= l;
    }
    if (this.blendPass && this.film !== null && m.alpha < GLOW_ALPHA && m.er + m.eg + m.eb > 1) {
      // a beam, a glow: light in the air has no surface to be lit
      this.outNdv = 1;
      this.outAR = this.outAG = this.outAB = 0;
      this.outR = m.er;
      this.outG = m.eg;
      this.outB = m.eb;
      return;
    }
    const met = m.metallic;
    // transmission (glass) replaces the diffuse part; the light it lets through is blended in by
    // the transparent pass
    const kd = (1 - met) * (1 - (m.transmission ?? 0));
    const dr = br * kd;
    const dg = bg * kd;
    const db = bb * kd;
    // dielectric reflectance from the IOR (0.04 at the default 1.5)
    const fi = m.ior !== undefined && m.ior > 0 ? (m.ior - 1) / (m.ior + 1) : 0.2;
    const fd = fi * fi;
    const f0r = fd * (1 - met) + br * met;
    const f0g = fd * (1 - met) + bg * met;
    const f0b = fd * (1 - met) + bb * met;
    let rough = m.roughness < 0.02 ? 0.02 : m.roughness > 1 ? 1 : m.roughness;
    const spread = this.film !== null && !m.water ? this.film.at.spread : 0;
    if (spread > 1e-3) rough = Math.sqrt(Math.sqrt(Math.min(1, rough ** 4 + spread)));
    const amb = this.ambient;
    let r: number;
    let g: number;
    let b: number;
    const sky = this.sky;
    const film = this.film;
    const skin = this.filmOf;
    const toon = film !== null && film.toon !== null;
    // the light around of a drawn look has less of a direction
    const flat = toon ? TOON_AMBIENT : 1;
    const facing = nx * vx + ny * vy + nz * vz;
    // (a leaf is never seen along its edge, whatever the normal of its crown says)
    const ndv = skin !== null && skin.card && this.leafy && facing < CARD_FACING ? CARD_FACING : facing;
    this.outNdv = ndv;
    // mirror direction
    const rx = 2 * ndv * nx - vx;
    const ry = 2 * ndv * ny - vy;
    const rz = 2 * ndv * nz - vz;
    const d = this.skyTmp;
    if (sky) {
      // diffuse: SH irradiance (the sun disc is a separate light)
      evalSkyIrradiance(sky.sh, nx * flat, ny * flat, nz * flat, d);
      r = sky.scale * d[0] * dr + m.er;
      g = sky.scale * d[1] * dg + m.eg;
      b = sky.scale * d[2] * db + m.eb;
    } else if (this.env) {
      // studio / image environment: SH irradiance
      environmentIrradiance(this.env, nx * flat, ny * flat, nz * flat, d);
      r = d[0] * dr + m.er;
      g = d[1] * dg + m.eg;
      b = d[2] * db + m.eb;
    } else {
      r = amb[0] * dr + m.er;
      g = amb[1] * dg + m.eg;
      b = amb[2] * db + m.eb;
    }
    const shade = this.skyShade;
    const back = this.bounceTmp;
    /** How much of what comes out of the mirror direction of a dull surface is light of the sky that arrives. */
    let open = 1;
    if (shade !== null) {
      const places = this.skyPlaces;
      // (the places lie on the solid surfaces behind what is blended over them)
      const sx = this.blendPass ? -1 : this.shadeX;
      // (leaves look where their crown looks)
      if (this.leafy && skin !== null && skin.card)
        shade.look(px, py, pz, nx, ny, nz, places, sx, this.shadeY, true);
      else if (this.filmOf?.hair) shade.amongHair(px, py, pz, nx, ny, nz, places);
      else shade.look(px, py, pz, this.faceNx, this.faceNy, this.faceNz, places, sx, this.shadeY);
      const part = this.skyShare;
      shade.light(nx, ny, nz, part);
      if (!sky && !this.env) d.set(amb);
      r = (r - m.er) * part[0] + m.er;
      g = (g - m.eg) * part[1] + m.eg;
      b = (b - m.eb) * part[2] + m.eb;
      for (let c = 0; c < 3; c++) d[c] *= part[c];
      if (rough > MIRRORS) open = shade.towards(this.faceNx, this.faceNy, this.faceNz, rx, ry, rz, rough);
    }
    if (this.bounce) {
      this.bounce.at(px, py, pz, nx, ny, nz, back);
      // (a probe has it in what it mirrors)
      const shine = this.probe ? 0 : 1;
      r += back[0] * (dr + f0r * shine);
      g += back[1] * (dg + f0g * shine);
      b += back[2] * (db + f0b * shine);
    }
    // the ambient / environment part (ambient occlusion darkens it): diffuse so far, reflections next
    const track = this.trackAmbient;
    if (track) {
      this.outAR = r - m.er;
      this.outAG = g - m.eg;
      this.outAB = b - m.eb;
    }
    const sp = this.skyTmp2;
    const probe = this.probe ?? this.env;
    if (m.water) this.shadeWater(m.water, rx, ry, rz, vx, vy, ndv, rough, px, py, pz, d);
    if (m.water) {
      r += this.waterTmp[0];
      g += this.waterTmp[1];
      b += this.waterTmp[2];
    } else if (probe) {
      // the radiance prefiltered for the roughness in the mirror direction (reflection probe: the
      // lit scene around the camera; else the studio / image) with the split-sum BRDF
      const ab = this.brdfTmp;
      envBRDF(rough, ndv, ab);
      if (this.mirror)
        sampleMirror(
          this.mirror,
          px,
          py,
          pz,
          rx,
          ry,
          rz,
          rough,
          sp,
          (Math.max(f0r, f0g, f0b) * ab[0] + ab[1]) * (this.blendPass ? m.alpha : 1),
        );
      else sampleEnvironmentLighting(probe, rx, ry, rz, rough, sp);
      if (open < 1) for (let c = 0; c < 3; c++) sp[c] = sp[c] * open + back[c] * (1 - open);
      if (m === this.groundMaterial && this.ground !== null && this.ground.water > 0.05)
        this.shadePuddle(px, py, rx, ry, rz, rough, sp);
      r += sp[0] * (f0r * ab[0] + ab[1]);
      g += sp[1] * (f0g * ab[0] + ab[1]);
      b += sp[2] * (f0b * ab[0] + ab[1]);
      if (track) {
        this.outAR += sp[0] * (f0r * ab[0] + ab[1]);
        this.outAG += sp[1] * (f0g * ab[0] + ab[1]);
        this.outAB += sp[2] * (f0b * ab[0] + ab[1]);
      }
    } else if (sky) {
      // the sky in the mirror direction, blurred towards the irradiance with roughness
      sampleSkyModel(sky.model, rx, ry, rz, false, sp);
      if (open < 1) for (let c = 0; c < 3; c++) sp[c] *= open;
      const k = sky.scale;
      const t = rough;
      r += k * (sp[0] + t * (d[0] - sp[0])) * f0r;
      g += k * (sp[1] + t * (d[1] - sp[1])) * f0g;
      b += k * (sp[2] + t * (d[2] - sp[2])) * f0b;
      if (track) {
        this.outAR += k * (sp[0] + t * (d[0] - sp[0])) * f0r;
        this.outAG += k * (sp[1] + t * (d[1] - sp[1])) * f0g;
        this.outAB += k * (sp[2] + t * (d[2] - sp[2])) * f0b;
      }
    } else {
      r += amb[0] * f0r * open;
      g += amb[1] * f0g * open;
      b += amb[2] * f0b * open;
      if (track) {
        this.outAR += amb[0] * f0r * open;
        this.outAG += amb[1] * f0g * open;
        this.outAB += amb[2] * f0b * open;
      }
    }
    const maps = this.shadowMaps;
    let onSmooth = false;
    const L = this.lights;
    // (a surface of the film camera: the lamps are gone over again, by what is noted of them here)
    let lit: Float64Array | null = null;
    let direct = INV_PI;
    let gloss = 1;
    if (film !== null && (toon || skin !== null)) {
      film.prepare(this.lightCount);
      lit = film.lit;
      for (let i = 0; i < this.lightCount; i++) lit[i * LIT_STRIDE + 3] = 0;
      if (skin !== null) {
        direct *= keepsDiffuse(skin);
        gloss = keepsGloss(skin);
      }
    }
    // GGX microfacet specular (the path tracer's principled BSDF): α = roughness², Smith
    // height-correlated visibility, Schlick Fresnel
    const alpha = rough * rough;
    const nv = ndv > 1e-4 ? ndv : 1e-4;
    if (film !== null) {
      const square = this.faceNx * vx + this.faceNy * vy + this.faceNz * vz;
      gloss *= film.at.rim = m.water ? 1 : rimShare(ndv, square);
    }
    const { unlit, glints, patterns } = this;
    /** Metres a pixel covers of the surface, for the patterns of lamps (0: not asked yet). */
    let grain = 0;
    for (let i = 0; i < this.lightCount; i++) {
      if (unlit !== null && unlit[i] === 1) continue;
      const o = i * LIGHT_STRIDE;
      const kind = L[o];
      let lx: number;
      let ly: number;
      let lz: number;
      let e: number;
      // lamp size: the direction of its point closest to the mirror ray (Karis 2013 "representative
      // point") and the lobe widened by its angular radius, renormalized — large lamps give large,
      // dimmer highlights in glossy surfaces and metals (as their reflections in the path tracer)
      let sx: number;
      let sy: number;
      let sz: number;
      let a2: number;
      // mirror ray outside the lamp's disc: its far GGX tail is that of a point lamp at the centre
      let outside = false;
      if (kind === LIGHT_SUN) {
        lx = -L[o + 4];
        ly = -L[o + 5];
        lz = -L[o + 6];
        e = 1;
        sx = lx;
        sy = ly;
        sz = lz;
        a2 = Math.min(1, alpha + SUN_ANGULAR_RADIUS);
      } else {
        lx = L[o + 1] - px;
        ly = L[o + 2] - py;
        lz = L[o + 3] - pz;
        const d2 = lx * lx + ly * ly + lz * lz;
        const dist = Math.sqrt(d2 || 1e-12);
        const rad = 2 * Math.sqrt(L[o + 12]);
        const t = lx * rx + ly * ry + lz * rz;
        let qx = t * rx - lx;
        let qy = t * ry - ly;
        let qz = t * rz - lz;
        const ql = Math.sqrt(qx * qx + qy * qy + qz * qz);
        outside = ql > rad && t > 0;
        const f = ql > rad ? rad / ql : 1;
        qx = lx + qx * f;
        qy = ly + qy * f;
        qz = lz + qz * f;
        const sl = 1 / (Math.sqrt(qx * qx + qy * qy + qz * qz) || 1);
        sx = qx * sl;
        sy = qy * sl;
        sz = qz * sl;
        a2 = Math.min(1, alpha + rad / (2 * dist));
        const il = 1 / dist;
        lx *= il;
        ly *= il;
        lz *= il;
        e = 1 / (d2 + L[o + 12]);
        if (kind === LIGHT_SPOT) {
          const c = -(lx * L[o + 4] + ly * L[o + 5] + lz * L[o + 6]);
          const cosHalf = L[o + 10];
          if (c <= cosHalf) continue;
          const smooth = L[o + 11];
          const t = c - cosHalf;
          if (smooth > 0 && t < smooth) {
            const u = t / smooth;
            e *= u * u * (3 - 2 * u);
          }
        } else if (kind === LIGHT_AREA) {
          const c = -(lx * L[o + 4] + ly * L[o + 5] + lz * L[o + 6]);
          if (c <= 0) continue;
          e *= c;
        }
      }
      const ndl = nx * lx + ny * ly + nz * lz;
      let lr = L[o + 7];
      let lg = L[o + 8];
      let lb = L[o + 9];
      const pattern = patterns === null ? null : patterns[i];
      if (pattern !== null && (ndl > 0 || lit !== null)) {
        if (!grain) grain = this.grainAt(px, py, pz, ndv);
        const t = this.patternTmp;
        patternAt(pattern, px, py, pz, grain, t);
        lr *= t[0];
        lg *= t[1];
        lb *= t[2];
      }
      if (lit !== null) {
        const q = i * LIT_STRIDE;
        lit[q] = lx;
        lit[q + 1] = ly;
        lit[q + 2] = lz;
        lit[q + 3] = e;
        lit[q + 4] = UNKNOWN;
        lit[q + 5] = lr;
        lit[q + 6] = lg;
        lit[q + 7] = lb;
      }
      if (ndl <= 0) continue;
      // the light's shadow map: how much of it reaches this point
      let vis = 1;
      if (maps !== null) {
        const map = maps[i];
        if (map && map.film) {
          if (e * ndl > map.film.dim) {
            const S = this.smoothAt;
            if (!onSmooth) {
              this.toSmooth(px, py, pz);
              onSmooth = true;
            }
            vis = map.film.visibility(S[0], S[1], S[2], S[3], S[4], S[5], nx, ny, nz);
            if (vis <= 0) continue;
          }
        } else if (map) {
          vis = shadowVisibility(
            map,
            px,
            py,
            pz,
            this.faceNx,
            this.faceNy,
            this.faceNz,
            nx,
            ny,
            nz,
            this.shadeX,
            this.shadeY,
          );
          if (vis <= 0) continue;
        }
      }
      if (lit !== null) {
        lit[i * LIT_STRIDE + 4] = vis;
        if (toon) continue;
      }
      let sr = 0;
      let sg = 0;
      let sb = 0;
      const nds = nx * sx + ny * sy + nz * sz;
      if (nds > 0) {
        let hx = sx + vx;
        let hy = sy + vy;
        let hz = sz + vz;
        const hl = 1 / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1);
        hx *= hl;
        hy *= hl;
        hz *= hl;
        const ndh = nx * hx + ny * hy + nz * hz;
        if (ndh > 0) {
          const aa = alpha * alpha;
          const den = ndh * ndh * (aa - 1) + 1;
          // D at the representative point with the lamp-size normalization (α / α')²: the flat,
          // energy-conserving highlight where the mirror ray hits the lamp; away from it the lobe's
          // tail towards the lamp centre (as for a point lamp) when that is brighter
          let D = (aa / (Math.PI * den * den)) * ((alpha / a2) * (alpha / a2));
          if (outside) {
            let cx = lx + vx;
            let cy = ly + vy;
            let cz = lz + vz;
            const cl = 1 / (Math.sqrt(cx * cx + cy * cy + cz * cz) || 1);
            cx *= cl;
            cy *= cl;
            cz *= cl;
            const ndc = nx * cx + ny * cy + nz * cz;
            if (ndc > 0) {
              const dc = ndc * ndc * (aa - 1) + 1;
              const tail = aa / (Math.PI * dc * dc);
              if (tail > D) D = tail;
            }
          }
          const gv = nds * Math.sqrt(nv * nv * (1 - aa) + aa);
          const gl = nv * Math.sqrt(nds * nds * (1 - aa) + aa);
          const V = 0.5 / (gv + gl);
          const vdh = Math.max(0, vx * hx + vy * hy + vz * hz);
          const fv = 1 - vdh;
          const fv2 = fv * fv;
          const fw = fv2 * fv2 * fv;
          // per unit irradiance on the surface (× nds / ndl: the lamp's cosine is applied below)
          const k = ((D * V * nds) / ndl) * (glints === null ? gloss : gloss * glints[i]);
          sr = (f0r + (1 - f0r) * fw) * k;
          sg = (f0g + (1 - f0g) * fw) * k;
          sb = (f0b + (1 - f0b) * fw) * k;
        }
      }
      // (× 1 when unshadowed: the same value as without shadows)
      const k = e * ndl * vis;
      r += lr * k * (dr * direct + sr);
      g += lg * k * (dg * direct + sg);
      b += lb * k * (db * direct + sb);
    }
    if (lit !== null) {
      const at = film!.at;
      at.nx = nx;
      at.ny = ny;
      at.nz = nz;
      at.vx = vx;
      at.vy = vy;
      at.vz = vz;
      at.px = px;
      at.py = py;
      at.pz = pz;
      at.ndv = ndv;
      at.dr = dr;
      at.dg = dg;
      at.db = db;
      at.f0r = f0r;
      at.f0g = f0g;
      at.f0b = f0b;
      at.rough = rough;
      this.shadeFilm(film!, skin, toon, rx, ry, rz, r, g, b);
      r = this.outR;
      g = this.outG;
      b = this.outB;
    }
    this.outR = r;
    this.outG = g;
    this.outB = b;
  }

  /**
   * `shadeMaterial` of a surface that is wet or snowed in; false, and nothing is shaded, where it is neither.
   * (ux, uy, uz) is the normal of the thing, (nx, ny, nz) that with the relief of its pictures, `open` what their
   * hollows let in of the light from all sides.
   */
  private weathered(
    m: SurfaceMaterial,
    ux: number,
    uy: number,
    uz: number,
    nx: number,
    ny: number,
    nz: number,
    px: number,
    py: number,
    pz: number,
    r: number,
    g: number,
    b: number,
  ): boolean {
    const G = this.ground;
    // (what glows is no surface to lie on: lit windows, signs, flames)
    if (m.er + m.eg + m.eb > 0.5) return false;
    const s = this.filmOf;
    const leaf = s !== null && s.card && this.leafy;
    const kind =
      s === null ? 'PLAIN' : leaf ? 'LEAF' : s.subsurface > 0 ? 'SKIN' : s.strand > 0 ? 'HAIR' : 'PLAIN';
    const pixel = this.pixelAt(px, py, pz);
    const covered =
      G !== null && G.at(px, py, pz, ux, uy, uz, nx, ny, nz, r, g, b, m.roughness, m.metallic, kind, pixel);
    const P = this.prints;
    let trodden = false;
    if (P !== null && !this.moves && uz > 0.5) {
      const e = this.view.eye;
      const f = this.view.forward;
      let [vx, vy, vz] = this.view.ortho ? f : [px - e[0], py - e[1], pz - e[2]];
      const d = 1 / (Math.sqrt(vx * vx + vy * vy + vz * vz) || 1);
      vx *= d;
      vy *= d;
      vz *= d;
      trodden = P.at(px, py, pz, ux, uy, uz, vx, vy, vz, pixel);
    }
    if (!covered && !trodden) return false;
    const pm = this.groundMaterial;
    pm.er = m.er;
    pm.eg = m.eg;
    pm.eb = m.eb;
    pm.transmission = m.transmission;
    pm.ior = m.ior;
    pm.alpha = m.alpha;
    pm.roughness = covered ? G.rough : m.roughness;
    pm.metallic = covered ? G.metallic : m.metallic;
    if (covered) {
      [nx, ny, nz] = [G.nx, G.ny, G.nz];
      [r, g, b] = [G.r, G.g, G.b];
      if (G.snow > 0.5 || G.water > 0.5) this.filmOf = null;
    }
    if (trodden) {
      nx -= P!.slopeX;
      ny -= P!.slopeY;
      const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= l;
      ny *= l;
      nz *= l;
      r *= P!.r;
      g *= P!.g;
      b *= P!.b;
      pm.roughness = Math.min(1, Math.max(0.05, pm.roughness + P!.rough));
    }
    this.shadeMaterial(pm, nx, ny, nz, px, py, pz, r, g, b);
    this.filmOf = s;
    return true;
  }

  /** The light of a drop on a pane, into `outR`, `outG`, `outB`; `through`: one sees through the pane. */
  private shadeDrop(
    D: PaneShade,
    ux: number,
    uy: number,
    uz: number,
    px: number,
    py: number,
    pz: number,
    through: boolean,
  ): void {
    const e = this.view.eye;
    let vx = px - e[0];
    let vy = py - e[1];
    let vz = pz - e[2];
    const l = 1 / (Math.sqrt(vx * vx + vy * vy + vz * vz) || 1);
    vx *= l;
    vy *= l;
    vz *= l;
    // the pane's own axes: along it and up, and out of it towards the eye
    const turn = ux < -1e-3 || (Math.abs(ux) <= 1e-3 && uy < 0) ? -1 : 1;
    const w = turn / Math.max(1e-6, Math.sqrt(ux * ux + uy * uy));
    const [tx, ty] = [-uy * w, ux * w];
    const out = ux * vx + uy * vy + uz * vz > 0 ? -1 : 1;
    const { across, up } = D;
    // a ray that goes in at the top comes out downwards: over the drop lies the ground, under it the sky
    const dx = vx - 1.25 * across * tx;
    const dy = vy - 1.25 * across * ty;
    const dz = vz - 1.25 * up;
    const n = 1 / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1);
    const sky = this.skyTmp3;
    const amb = this.ambient;
    if (this.sky) {
      sampleSkyModel(this.sky.model, dx * n, dy * n, Math.max(0.03, dz * n), false, sky);
      for (let c = 0; c < 3; c++) sky[c] *= this.sky.scale;
    } else if (this.env) sampleEnvironmentLighting(this.env, dx * n, dy * n, dz * n, 0.2, sky);
    else sky.set(amb);
    const low = Math.min(1, Math.max(0, 0.5 - dz * n * 1.3));
    const rim = across * across + up * up;
    const dark = (1 - 0.4 * rim * rim) * (through ? 0.95 : 0.6);
    const behind = [0, 1, 2].map((c) => (sky[c] + (amb[c] * 0.42 - sky[c]) * low) * dark);
    // and lamps and the sun glint on it
    const pm = this.dropMaterial;
    const bulge = 0.95;
    const [nx, ny, nz] = [
      ux * out + bulge * across * tx,
      uy * out + bulge * across * ty,
      uz * out + bulge * up,
    ];
    const m = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
    const film = this.filmOf;
    this.filmOf = null;
    this.shadeMaterial(pm, nx * m, ny * m, nz * m, px, py, pz, 0.004, 0.004, 0.004);
    this.filmOf = film;
    this.outR += behind[0];
    this.outG += behind[1];
    this.outB += behind[2];
  }

  /** Metres a pixel of the picture covers at a place. */
  private pixelAt(px: number, py: number, pz: number): number {
    const v = this.view;
    const w = v.ortho
      ? 1
      : (px - v.eye[0]) * v.forward[0] + (py - v.eye[1]) * v.forward[1] + (pz - v.eye[2]) * v.forward[2];
    return (2 * w * this.shadingBlock) / (v.proj[5] * this.height);
  }

  /** The same on a surface seen under the cosine `ndv`: between its width and its length there. */
  private grainAt(px: number, py: number, pz: number, ndv: number): number {
    return Math.max(1e-9, this.pixelAt(px, py, pz)) / Math.sqrt(Math.max(0.04, ndv));
  }

  /**
   * Adds to the plain shading (r, g, b) what the film camera sees of the surface `s` or draws in steps of
   * light, with the point in `film.at` and what `shadeMaterial` noted of the lamps; into outR, outG, outB.
   */
  private shadeFilm(
    film: FilmShader,
    s: FilmSurface | null,
    toon: boolean,
    rx: number,
    ry: number,
    rz: number,
    r: number,
    g: number,
    b: number,
  ): void {
    const at = film.at;
    if (s !== null) {
      // the light around, and what a coat mirrors of it
      const { around, mirrored } = film;
      const amb = this.ambient;
      const d = this.skyTmp;
      const k = this.sky ? this.sky.scale : 1;
      for (let c = 0; c < 3; c++) around[c] = this.sky || this.env || this.skyShade ? d[c] * k : amb[c];
      if (this.bounce) for (let c = 0; c < 3; c++) around[c] += this.bounceTmp[c];
      if (s.coat > 0) {
        const probe = this.probe ?? this.env;
        if (this.mirror && this.probe)
          sampleMirror(this.mirror, at.px, at.py, at.pz, rx, ry, rz, s.coatRoughness, mirrored);
        else if (probe) sampleEnvironmentLighting(probe, rx, ry, rz, s.coatRoughness, mirrored);
        else if (this.sky) {
          sampleSkyModel(this.sky.model, rx, ry, rz, false, mirrored);
          for (let c = 0; c < 3; c++) mirrored[c] *= k;
        } else for (let c = 0; c < 3; c++) mirrored[c] = amb[c];
        if (this.skyShade !== null && s.coatRoughness > MIRRORS) {
          const open = this.skyShade.towards(
            this.faceNx,
            this.faceNy,
            this.faceNz,
            rx,
            ry,
            rz,
            s.coatRoughness,
          );
          for (let c = 0; c < 3; c++) mirrored[c] *= open;
        }
      }
      if (s.strand > 0) {
        // along the surface
        const { nx, ny, nz } = at;
        let tx = this.strandX;
        let ty = this.strandY;
        let tz = this.strandZ;
        const n = tx * nx + ty * ny + tz * nz;
        tx -= n * nx;
        ty -= n * ny;
        tz -= n * nz;
        const l = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
        at.tx = tx / l;
        at.ty = ty / l;
        at.tz = tz / l;
      }
      at.pixel = this.pixelAt(at.px, at.py, at.pz);
    }
    film.shade(s, this.lights, LIGHT_STRIDE, this.lightCount, this.shadowMaps, this.glints);
    const add = film.out;
    const keep = add[6];
    if (toon) {
      // (everything the plain shading has worked out is light from all sides here)
      r *= TOON_SHADE[0];
      g *= TOON_SHADE[1];
      b *= TOON_SHADE[2];
    }
    this.outR = r * keep + add[0];
    this.outG = g * keep + add[1];
    this.outB = b * keep + add[2];
    if (this.trackAmbient) {
      this.outAR = this.outAR * keep + add[3];
      this.outAG = this.outAG * keep + add[4];
      this.outAB = this.outAB * keep + add[5];
    }
  }

  private readonly waterTmp = new Float64Array(3);
  private readonly mirrorTmp = new Float64Array(4);

  /** Puts what a puddle mirrors in the place of `sp`, as far as the point lies under its water. */
  private shadePuddle(
    px: number,
    py: number,
    rx: number,
    ry: number,
    rz: number,
    rough: number,
    sp: Float64Array,
  ): void {
    const { water, mirror, level } = this.ground!;
    if (!mirror) return;
    const z = Math.max(0.02, rz);
    const sky = this.skyTmp3;
    if (this.sky) {
      sampleSkyModel(this.sky.model, rx, ry, z, false, sky);
      for (let c = 0; c < 3; c++) sky[c] *= this.sky.scale;
    } else if (this.env) sampleEnvironmentLighting(this.env, rx, ry, z, rough, sky);
    else sky.set(this.ambient);
    const seen = this.mirrorTmp;
    mirroredIn(mirror, px, py, level, rx, ry, z, rough, seen);
    for (let c = 0; c < 3; c++) sp[c] += (sky[c] * (1 - seen[3]) + seen[c] - sp[c]) * water;
  }

  /**
   * What a water mirrors, and the light that shines through its crests, into `waterTmp`. (rx, ry, rz) is the
   * mirror direction, (vx, vy) the way to the eye, `around` the light from all sides that falls on it.
   */
  private shadeWater(
    w: WaterShade,
    rx: number,
    ry: number,
    rz: number,
    vx: number,
    vy: number,
    ndv: number,
    rough: number,
    px: number,
    py: number,
    pz: number,
    around: Float64Array,
  ): void {
    const out = this.waterTmp;
    const sp = this.skyTmp2;
    const amb = this.ambient;
    // a rough water mirrors the sky from higher up: the slopes that are seen lean towards the eye; and
    // what would mirror the water itself mirrors the sky just over the horizon
    let z = rz + rough * rough * 0.9;
    if (z < 0.02) z = 0.02 + (0.02 - z) * 0.25;
    const l = 1 / Math.sqrt(rx * rx + ry * ry + z * z);
    const kd = 1 - w.foam;
    if (this.env) sampleEnvironmentLighting(this.env, rx * l, ry * l, z * l, rough, sp);
    else if (this.sky) {
      const { model, scale } = this.sky;
      sampleSkyModel(model, rx * l, ry * l, z * l, false, sp);
      const t = rough * 0.7;
      for (let k = 0; k < 3; k++) sp[k] = scale * (sp[k] + t * (around[k] - sp[k]));
    } else for (let k = 0; k < 3; k++) sp[k] = amb[k];
    if (w.mirror) {
      const seen = this.mirrorTmp;
      w.mirrored(px, py, pz, rx * l, ry * l, z * l, rough, seen);
      for (let k = 0; k < 3; k++) sp[k] = sp[k] * (1 - seen[3]) + seen[k];
    }
    const ab = this.brdfTmp;
    envBRDF(rough, ndv, ab);
    const f = (0.0204 * ab[0] + ab[1]) * kd;
    out[0] = sp[0] * f;
    out[1] = sp[1] * f;
    out[2] = sp[2] * f;
    // light from behind a crest shines through its thin top
    if (w.thin > 0) {
      const s = w.surface.s.shallow;
      const L = this.lights;
      for (let i = 0; i < this.lightCount; i++) {
        const o = i * LIGHT_STRIDE;
        if (L[o] !== LIGHT_SUN) continue;
        const back = L[o + 4] * vx + L[o + 5] * vy;
        if (back <= 0) continue;
        const k = 0.35 * w.thin * back * back;
        out[0] += k * L[o + 7] * s[0];
        out[1] += k * L[o + 8] * s[1];
        out[2] += k * L[o + 9] * s[2];
      }
    }
  }

  /**
   * `smoothAt` for the point (px, py, pz) of the current triangle. A smooth surface made of flat triangles
   * bulges out over them; from the triangles themselves their neighbours would throw hard-edged shadows
   * on each other where the light grazes them. (The point is moved to the mean of its projections onto the
   * tangent planes at the corners, after Hanika's "Hacking the shadow terminator".)
   */
  private toSmooth(px: number, py: number, pz: number): void {
    const S = this.smoothAt;
    const T = this.corners;
    const fx = this.faceNx;
    const fy = this.faceNy;
    const fz = this.faceNz;
    S[0] = px;
    S[1] = py;
    S[2] = pz;
    S[3] = fx;
    S[4] = fy;
    S[5] = fz;
    if (!this.hasCorners) return;
    // share of each corner: the area of the triangle across from it
    let total = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let ox = 0;
    let oy = 0;
    let oz = 0;
    for (let k = 0; k < 3; k++) {
      const a = ((k + 1) % 3) * 6;
      const b = ((k + 2) % 3) * 6;
      const ax = T[a] - px;
      const ay = T[a + 1] - py;
      const az = T[a + 2] - pz;
      const bx = T[b] - px;
      const by = T[b + 1] - py;
      const bz = T[b + 2] - pz;
      const w = Math.abs((ay * bz - az * by) * fx + (az * bx - ax * bz) * fy + (ax * by - ay * bx) * fz);
      const o = k * 6;
      let cx = T[o + 3];
      let cy = T[o + 4];
      let cz = T[o + 5];
      // (a corner whose normal leans far away belongs to an edge, not to a round surface)
      if (cx * fx + cy * fy + cz * fz < 0.7) {
        cx = fx;
        cy = fy;
        cz = fz;
      }
      const d = (px - T[o]) * cx + (py - T[o + 1]) * cy + (pz - T[o + 2]) * cz;
      total += w;
      nx += cx * w;
      ny += cy * w;
      nz += cz * w;
      if (d < 0) {
        ox -= cx * d * w;
        oy -= cy * d * w;
        oz -= cz * d * w;
      }
    }
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(total > 0) || !(l > 0)) return;
    S[0] += ox / total;
    S[1] += oy / total;
    S[2] += oz / total;
    S[3] = nx / l;
    S[4] = ny / l;
    S[5] = nz / l;
  }

  /** Blender-like "Solid" studio shading: view-relative lights, hemisphere ambient, soft specular. */
  private shadeSolid(m: SurfaceMaterial, nx: number, ny: number, nz: number): void {
    const L = this.solidL;
    const up = this.view.up;
    const hemi = 0.2 + 0.12 * (nx * up[0] + ny * up[1] + nz * up[2]);
    let diff = hemi;
    for (let i = 0; i < 12; i += 4) {
      const d = nx * L[i] + ny * L[i + 1] + nz * L[i + 2];
      if (d > 0) diff += d * L[i + 3];
    }
    // specular highlight of the key light (view vector ≈ camera back direction)
    const f = this.view.forward;
    let hx = L[0] - f[0];
    let hy = L[1] - f[1];
    let hz = L[2] - f[2];
    const hl = 1 / (Math.hypot(hx, hy, hz) || 1);
    hx *= hl;
    hy *= hl;
    hz *= hl;
    const ndh = nx * hx + ny * hy + nz * hz;
    const spec = ndh > 0 ? 0.08 * Math.pow(ndh, 24) : 0;
    this.outR = m.r * diff + spec;
    this.outG = m.g * diff + spec;
    this.outB = m.b * diff + spec;
    if (this.trackAmbient) {
      // the hemisphere light is the ambient part (ambient occlusion darkens it)
      this.outAR = m.r * hemi;
      this.outAG = m.g * hemi;
      this.outAB = m.b * hemi;
    }
  }
}

function clamp01(v: number): number {
  return v > 0 ? (v < 1 ? v : 1) : 0;
}

/** World-space positions and unit normals of a mesh's render vertices under matrix M. */
/** Level-of-detail proxies per render buffers and grid size (kept while the buffers live). */
const LOD_CACHE = new WeakMap<RenderBuffers, Map<number, RenderBuffers>>();

/** The level-of-detail proxy of `rb` for `cells` grid cells per axis (cached). */
function lodRenderBuffers(rb: RenderBuffers, cells: number): RenderBuffers {
  let byCells = LOD_CACHE.get(rb);
  if (!byCells) LOD_CACHE.set(rb, (byCells = new Map()));
  let out = byCells.get(cells);
  if (!out)
    byCells.set(cells, (out = rb.ownNormals ? thinnedCards(rb, cells) : clusteredRenderBuffers(rb, cells)));
  return out;
}

/** Triangles of a card at most: what hangs together and has more is wood, and stays as it is. */
const CARD_TRIANGLES = 8;
/** One card stands for so many at most: a crown of fewer would have holes of its own. */
const MOST_CARDS = 6;
/** The same for images it is no more than 16 pixels high on. */
const MOST_CARDS_SMALL = 14;

/**
 * A coarse version of a crown of cut-out cards for small images: every so many cards one, as much larger about
 * its middle as it takes to cover what the others did. (Welding neighbours, as `clusteredRenderBuffers` does,
 * would mix up which leaves each card shows.) `cells`: as there, for about as many triangles.
 */
export function thinnedCards(rb: RenderBuffers, cells: number): RenderBuffers {
  const I = rb.indices;
  const most = cells <= 16 ? MOST_CARDS_SMALL : MOST_CARDS;
  const each = Math.min(
    most,
    Math.ceil(I.length / 3 / Math.max(cells <= 16 ? 100 : 300, (cells * cells) / 3)),
  );
  if (each <= 1) return rb;
  const grow = Math.sqrt(each);
  const positions = rb.positions.slice();
  const indices = new Uint32Array(I.length);
  const triFace = new Uint32Array(rb.triFace.length);
  const groups: RenderBuffers['groups'] = [];
  const mine = new Int32Array(positions.length / 3).fill(-1);
  let w = 0;
  let card = 0;
  for (const g of rb.groups) {
    const start = w;
    const end = g.start + g.count;
    for (let o = g.start; o < end; card++) {
      // the triangles that follow each other and share corners
      let to = o;
      let own = 0;
      const at = [0, 0, 0];
      while (to < end && (to === o || [0, 1, 2].some((k) => mine[I[to + k]] === card))) {
        for (let k = 0; k < 3; k++) {
          const v = I[to + k];
          if (mine[v] === card) continue;
          mine[v] = card;
          own++;
          for (let c = 0; c < 3; c++) at[c] += rb.positions[v * 3 + c];
        }
        to += 3;
      }
      const small = (to - o) / 3 <= CARD_TRIANGLES;
      if (!small || card % each === 0) {
        for (let k = o; k < to; k++, w++) {
          indices[w] = I[k];
          if (w % 3 === 0) triFace[w / 3] = rb.triFace[k / 3];
        }
        if (small)
          for (const v of new Set(I.subarray(o, to)))
            for (let c = 0; c < 3; c++) {
              const mid = at[c] / own;
              positions[v * 3 + c] = mid + (rb.positions[v * 3 + c] - mid) * grow;
            }
      }
      o = to;
    }
    if (w > start) groups.push({ start, count: w - start, materialIndex: g.materialIndex });
  }
  return { ...rb, positions, indices: indices.slice(0, w), triFace: triFace.slice(0, w / 3), groups };
}

/**
 * A coarse version of `rb` for small images (vertex clustering): the vertices are grouped by
 * their cell in a grid of `cells` cells along each axis of their bounds (every axis divided
 * evenly, so thin parts keep their thickness), each group becomes one vertex at the mean position
 * with the mean normal (and the uv, colour and source vertex of its first member), and the
 * triangles are remapped to these vertices; those with two corners in one cell vanish. Material
 * groups keep their order. At most `cells`³ vertices remain, about 2 · 6 · `cells`² triangles
 * for a closed surface.
 */
export function clusteredRenderBuffers(rb: RenderBuffers, cells: number): RenderBuffers {
  const P = rb.positions;
  const N = rb.normals;
  const nv = P.length / 3;
  const n = Math.max(1, Math.min(256, Math.floor(cells) || 1));
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < nv; i++) {
    const x = P[i * 3];
    const y = P[i * 3 + 1];
    const z = P[i * 3 + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const kx = maxX > minX ? n / (maxX - minX) : 0;
  const ky = maxY > minY ? n / (maxY - minY) : 0;
  const kz = maxZ > minZ ? n / (maxZ - minZ) : 0;
  const slot = new Int32Array(n * n * n).fill(-1);
  const cluster = new Int32Array(nv);
  const first: number[] = [];
  for (let i = 0; i < nv; i++) {
    const ix = Math.min(n - 1, Math.floor((P[i * 3] - minX) * kx));
    const iy = Math.min(n - 1, Math.floor((P[i * 3 + 1] - minY) * ky));
    const iz = Math.min(n - 1, Math.floor((P[i * 3 + 2] - minZ) * kz));
    const key = (ix * n + iy) * n + iz;
    let c = slot[key];
    if (c < 0) {
      c = slot[key] = first.length;
      first.push(i);
    }
    cluster[i] = c;
  }
  const m = first.length;
  const sum = new Float64Array(m * 6);
  const count = new Uint32Array(m);
  for (let i = 0; i < nv; i++) {
    const o = cluster[i] * 6;
    sum[o] += P[i * 3];
    sum[o + 1] += P[i * 3 + 1];
    sum[o + 2] += P[i * 3 + 2];
    sum[o + 3] += N[i * 3];
    sum[o + 4] += N[i * 3 + 1];
    sum[o + 5] += N[i * 3 + 2];
    count[cluster[i]]++;
  }
  const positions = new Float32Array(m * 3);
  const normals = new Float32Array(m * 3);
  const vertexSource = new Uint32Array(m);
  const srcUv = rb.uvs;
  const srcColor = rb.colors;
  const srcPaint = rb.paintUvs;
  const uvs = srcUv ? new Float32Array(m * 2) : null;
  const paintUvs = srcPaint ? new Float32Array(m * 2) : null;
  const colors = srcColor ? new Float32Array(m * 4) : null;
  for (let c = 0; c < m; c++) {
    const f = first[c];
    const o = c * 6;
    positions[c * 3] = sum[o] / count[c];
    positions[c * 3 + 1] = sum[o + 1] / count[c];
    positions[c * 3 + 2] = sum[o + 2] / count[c];
    let nx = sum[o + 3];
    let ny = sum[o + 4];
    let nz = sum[o + 5];
    let l = Math.hypot(nx, ny, nz);
    if (!(l > 1e-9)) {
      // opposite normals cancelled (both sides of a thin wall): keep the first member's
      nx = N[f * 3];
      ny = N[f * 3 + 1];
      nz = N[f * 3 + 2];
      l = Math.hypot(nx, ny, nz) || 1;
    }
    normals[c * 3] = nx / l;
    normals[c * 3 + 1] = ny / l;
    normals[c * 3 + 2] = nz / l;
    vertexSource[c] = rb.vertexSource[f];
    if (uvs && srcUv) {
      uvs[c * 2] = srcUv[f * 2];
      uvs[c * 2 + 1] = srcUv[f * 2 + 1];
    }
    if (paintUvs && srcPaint) {
      paintUvs[c * 2] = srcPaint[f * 2];
      paintUvs[c * 2 + 1] = srcPaint[f * 2 + 1];
    }
    if (colors && srcColor) for (let k = 0; k < 4; k++) colors[c * 4 + k] = srcColor[f * 4 + k];
  }
  const I = rb.indices;
  const indices = new Uint32Array(I.length);
  const triFace = new Uint32Array(I.length / 3);
  const groups: RenderBuffers['groups'] = [];
  let w = 0;
  for (const g of rb.groups) {
    const start = w;
    for (let o = g.start; o < g.start + g.count; o += 3) {
      const a = cluster[I[o]];
      const b = cluster[I[o + 1]];
      const c = cluster[I[o + 2]];
      if (a === b || b === c || a === c) continue;
      indices[w] = a;
      indices[w + 1] = b;
      indices[w + 2] = c;
      triFace[w / 3] = rb.triFace[o / 3];
      w += 3;
    }
    if (w > start) groups.push({ start, count: w - start, materialIndex: g.materialIndex });
  }
  return {
    positions,
    normals,
    uvs,
    ...(paintUvs ? { paintUvs } : {}),
    colors,
    indices: indices.slice(0, w),
    groups,
    triFace: triFace.slice(0, w / 3),
    vertexSource,
  };
}

/** See-through things thinner than this that shine by themselves are light, not surfaces (film pictures). */
const GLOW_ALPHA = 0.35;

/** Whole-object frustum rejection from the transformed bounding box. */
export function offscreen(view: RenderView, mesh: MeshData, M: Mat4): boolean {
  const bb = meshBounds(mesh);
  if (!bb) return true;
  const VP = view.viewProj;
  // a ball around the box settles most cases: it lies inside of every plane, or outside of one
  const hx = (bb.max[0] - bb.min[0]) / 2;
  const hy = (bb.max[1] - bb.min[1]) / 2;
  const hz = (bb.max[2] - bb.min[2]) / 2;
  const x0 = bb.min[0] + hx;
  const y0 = bb.min[1] + hy;
  const z0 = bb.min[2] + hz;
  const X = M[0] * x0 + M[4] * y0 + M[8] * z0 + M[12];
  const Y = M[1] * x0 + M[5] * y0 + M[9] * z0 + M[13];
  const Z = M[2] * x0 + M[6] * y0 + M[10] * z0 + M[14];
  const size =
    hx * Math.sqrt(M[0] * M[0] + M[1] * M[1] + M[2] * M[2]) +
    hy * Math.sqrt(M[4] * M[4] + M[5] * M[5] + M[6] * M[6]) +
    hz * Math.sqrt(M[8] * M[8] + M[9] * M[9] + M[10] * M[10]);
  let inside = true;
  for (let k = 0; k < 6; k++) {
    const row = k >> 1;
    const s = k & 1 ? -1 : 1;
    const a = VP[3] + s * VP[row];
    const b = VP[7] + s * VP[4 + row];
    const c = VP[11] + s * VP[8 + row];
    const d = VP[15] + s * VP[12 + row];
    const off = a * X + b * Y + c * Z + d;
    const reach = size * Math.sqrt(a * a + b * b + c * c);
    if (off < -reach) return true;
    if (off < reach) inside = false;
  }
  if (inside) return false;
  let all = 63;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? bb.max[0] : bb.min[0];
    const y = i & 2 ? bb.max[1] : bb.min[1];
    const z = i & 4 ? bb.max[2] : bb.min[2];
    const wx = M[0] * x + M[4] * y + M[8] * z + M[12];
    const wy = M[1] * x + M[5] * y + M[9] * z + M[13];
    const wz = M[2] * x + M[6] * y + M[10] * z + M[14];
    const cx = VP[0] * wx + VP[4] * wy + VP[8] * wz + VP[12];
    const cy = VP[1] * wx + VP[5] * wy + VP[9] * wz + VP[13];
    const cz = VP[2] * wx + VP[6] * wy + VP[10] * wz + VP[14];
    const cw = VP[3] * wx + VP[7] * wy + VP[11] * wz + VP[15];
    all &=
      (cx < -cw ? 1 : 0) |
      (cx > cw ? 2 : 0) |
      (cy < -cw ? 4 : 0) |
      (cy > cw ? 8 : 0) |
      (cz < -cw ? 16 : 0) |
      (cz > cw ? 32 : 0);
    if (!all) return false;
  }
  return all !== 0;
}

/** World-space vertices of one drawn item (see `Rasterizer.worldCache`). */
export interface WorldVertices {
  mesh: MeshData;
  /** The render buffers drawn (the mesh's, or their level-of-detail proxy). */
  rb: RenderBuffers;
  wp: Float64Array;
  wn: Float64Array;
  /** `wp` in the wind (`Rasterizer.breeze`). */
  blown?: Float64Array;
  /** Directions of the strands of hair (film-shade.ts). */
  strands?: Float64Array | null;
  og?: Float64Array;
  ogSource?: ArrayLike<number> | null;
  /** Undeformed normals of the render vertices (BOX projection), made from `og`. */
  on?: Float32Array;
}

function worldVertices(rb: RenderBuffers, M: Mat4): { wp: Float64Array; wn: Float64Array } {
  const nv = rb.positions.length / 3;
  const NM = normalMatrix4(M);
  const wp = new Float64Array(nv * 3);
  const wn = new Float64Array(nv * 3);
  const P = rb.positions;
  const Nr = rb.normals;
  for (let i = 0; i < nv; i++) {
    const x = P[i * 3];
    const y = P[i * 3 + 1];
    const z = P[i * 3 + 2];
    wp[i * 3] = M[0] * x + M[4] * y + M[8] * z + M[12];
    wp[i * 3 + 1] = M[1] * x + M[5] * y + M[9] * z + M[13];
    wp[i * 3 + 2] = M[2] * x + M[6] * y + M[10] * z + M[14];
    const a = Nr[i * 3];
    const b = Nr[i * 3 + 1];
    const c = Nr[i * 3 + 2];
    let nx = NM[0] * a + NM[4] * b + NM[8] * c;
    let ny = NM[1] * a + NM[5] * b + NM[9] * c;
    let nz = NM[2] * a + NM[6] * b + NM[10] * c;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    wn[i * 3] = nx;
    wn[i * 3 + 1] = ny;
    wn[i * 3 + 2] = nz;
  }
  return { wp, wn };
}

/*
 * Scratch arrays of `drawMesh`, reused between calls (grown as needed): a dense mesh drawn by the
 * main view and the reflection probe's faces would otherwise allocate tens of megabytes per draw.
 * One set suffices, and one more for each mesh that is drawn in the middle of another: the first surface
 * that asks for a lamp's shadows has them drawn, also when it is one the water mirrors.
 */
const scratch = new Map<string, Float64Array | Uint8Array | Uint32Array>();
/** How many meshes are being drawn at this moment, each in the middle of the one before. */
let drawing = 0;

function scratchF64(name: string, n: number): Float64Array {
  let a = scratch.get(name) as Float64Array | undefined;
  if (!a || a.length < n) scratch.set(name, (a = new Float64Array(Math.max(n, 1024))));
  return a;
}

function scratchU8(name: string, n: number): Uint8Array {
  let a = scratch.get(name) as Uint8Array | undefined;
  if (!a || a.length < n) scratch.set(name, (a = new Uint8Array(Math.max(n, 1024))));
  return a;
}

function scratchU32(name: string, n: number): Uint32Array {
  let a = scratch.get(name) as Uint32Array | undefined;
  if (!a || a.length < n) scratch.set(name, (a = new Uint32Array(Math.max(n, 1024))));
  return a.length === n ? a : a.subarray(0, n);
}

function loadClip(
  A: Float64Array,
  slot: number,
  v: number,
  cl: Float64Array,
  wn: Float64Array,
  wp: Float64Array,
  colors: Float32Array | null,
  uvs: Float32Array | null,
  og: Float64Array | null,
  on: Float32Array | null,
): void {
  const o = slot * VS;
  A[o] = cl[v * 4];
  A[o + 1] = cl[v * 4 + 1];
  A[o + 2] = cl[v * 4 + 2];
  A[o + 3] = cl[v * 4 + 3];
  A[o + 4] = wn[v * 3];
  A[o + 5] = wn[v * 3 + 1];
  A[o + 6] = wn[v * 3 + 2];
  A[o + 7] = wp[v * 3];
  A[o + 8] = wp[v * 3 + 1];
  A[o + 9] = wp[v * 3 + 2];
  if (colors) {
    A[o + 10] = colors[v * 4];
    A[o + 11] = colors[v * 4 + 1];
    A[o + 12] = colors[v * 4 + 2];
    A[o + 13] = colors[v * 4 + 3];
  } else A[o + 10] = A[o + 11] = A[o + 12] = A[o + 13] = 1;
  A[o + 14] = uvs ? uvs[v * 2] : 0;
  A[o + 15] = uvs ? uvs[v * 2 + 1] : 0;
  if (og) {
    A[o + 16] = og[v * 3];
    A[o + 17] = og[v * 3 + 1];
    A[o + 18] = og[v * 3 + 2];
  }
  if (on) {
    A[o + 19] = on[v * 3];
    A[o + 20] = on[v * 3 + 1];
    A[o + 21] = on[v * 3 + 2];
  }
}

/** Puts the places on the painting into the first three vertex records. */
function placeOnPaint(S: Float64Array, uv: Float32Array, i0: number, i1: number, i2: number): void {
  S[22] = uv[i0 * 2];
  S[23] = uv[i0 * 2 + 1];
  S[VS + 22] = uv[i1 * 2];
  S[VS + 23] = uv[i1 * 2 + 1];
  S[2 * VS + 22] = uv[i2 * 2];
  S[2 * VS + 23] = uv[i2 * 2 + 1];
}

/**
 * For every render triangle, bit k is set when its edge (v_k, v_k+1) is a real polygon edge (not a
 * triangulation diagonal), so the wireframe overlay shows the polygon structure.
 */
function wireEdgeFlags(mesh: MeshData, rb: RenderBuffers): Uint8Array {
  const tris = rb.indices.length / 3;
  const out = new Uint8Array(tris);
  for (let t = 0; t < tris; t++) {
    const face = mesh.faces[rb.triFace[t]];
    const n = face.length;
    if (n === 3) {
      out[t] = 7;
      continue;
    }
    let bits = 0;
    for (let k = 0; k < 3; k++) {
      const ia = face.indexOf(rb.vertexSource[rb.indices[t * 3 + k]]);
      const ib = face.indexOf(rb.vertexSource[rb.indices[t * 3 + ((k + 1) % 3)]]);
      if (ia >= 0 && ib >= 0 && (ib === (ia + 1) % n || ia === (ib + 1) % n)) bits |= 1 << k;
    }
    out[t] = bits;
  }
  return out;
}
