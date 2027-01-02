import type { Mat4, Vec3, Vec4 } from '../math/types';
import { normalize3 } from '../math/vec3';
import { identity4, invert4 } from '../math/mat4';
import type { SceneDoc } from '../doc/scene-doc';
import type { CameraData, MaterialData, WorldSettings } from '../doc/types';
import { createMesh, type MeshData } from '../mesh/types';
import { meshBounds } from '../mesh/types';
import { proceduralSurface, type ProceduralSurface } from '../material/surface';
import { evaluatedOrco } from '../material/orco';
import { waterOf } from '../fx/water/surface';
import { WaterShade, mirrorView } from './water';
import { MOST_CLOUD_BYTES } from './clouds';
import { prepareSky, sampleSkyModel, sampleSkyPixel, skyIrradianceSH, skySun, type SkyModel } from './sky';
import {
  environmentLighting,
  probeLighting,
  sampleEnvironmentBackground,
  sampleEnvironmentLighting,
  type ProbeFace,
} from './env-light';
import { buildRenderBuffers, type RenderBuffers } from '../mesh/render-buffers';
import { SceneEvaluator, type EvaluatedScene } from '../eval/evaluate';
import { evaluatedBounds } from '../io/common';
import { renderItems, type RenderItem } from '../eval/renderables';
import { ditherThreshold, linearToSrgb255, linearToSrgbByte, srgbToLinear } from './color';
import { encodePNG as encodePNGImpl } from './png';
import {
  LIGHT_AREA,
  LIGHT_POINT,
  LIGHT_SPOT,
  LIGHT_STRIDE,
  LIGHT_SUN,
  Rasterizer,
  SHADE_DEPTH,
  leafCut,
  offscreen,
  SHADE_MATERIAL,
  SHADE_SOLID,
  type PixelBuffers,
  type SurfaceMaterial,
  type WorldVertices,
} from './raster';
import {
  autoFrameView,
  defaultFovY,
  viewFromCamera,
  viewFromSpec,
  type Bounds,
  type RenderView,
} from './view';
import type { RenderEngine } from '../doc/types';
import { heldFloat32, pooledFloat32, pooledUint32 } from './buffers';
import { SpritePainter, spriteBufferBytes, visibleSprites, type AirLayer } from './sprites';
import {
  SPOT_SHADOW_MAP_SIZE,
  SUN_SHADOW_MAP_SIZE,
  buildSpotShadow,
  buildSunShadow,
  type DepthPass,
  type ShadowCaster,
  type ShadowMap,
} from './shadows';
import {
  BOUNCE_CELLS,
  BOUNCE_CELLS_DRAFT,
  BounceField,
  bouncePatches,
  shiningPatches,
  BOUNCE_WAYS,
  skyPatches,
  steadyBounds,
  PATCH,
  type SkyReturn,
  type BounceLight,
  type CoarsePass,
  type Shining,
} from './film-bounce';
import { Walls, wallBytes } from './film-walls';
import {
  SkyPlaces,
  SkyShade,
  skyShadeBytes,
  skyGlows,
  skyParts,
  type SkyCasters,
  type SkyMaps,
} from './film-sky-shade';
import { FilmShader, filmSurface, type Toon } from './film-shade';
import { drawInk, inkBytes, type InkLines } from './film-ink';
import { addBeams, airBytes, AIR_GRID, mistShare, mistToSky, type BeamLight } from './film-air';
import {
  filmShadowBytes,
  filmShadowSizes,
  lampShadow,
  spotShadow,
  same,
  sunShadow,
  MAX_SHADOW_LAMPS,
  type FilmDepthPass,
  type FilmLamp,
  type FilmShadow,
} from './film-shadows';
import { aoBufferBytes, ambientOcclusion, applyAmbientOcclusion, linearDepths } from './ao';
import { blurBufferBytes, blurFilm, type LensBlur } from './film-blur';
import { pixelMotion } from './film-motion';
import { PaneShade, isPane } from './film-drops';
import { PrintShade } from './film-prints';
import { groundSeenIn, leavesAnything } from './plain-ground';
import {
  GroundShade,
  groundMapBytes,
  isLand,
  landInView,
  rainMaps,
  snowSheet,
  type KeptMaps,
  type RainMap,
  type SnowSheet,
} from './film-ground';
import { mirrorField } from './film-mirror';
import { lampPattern, sunPattern, type LampPattern } from './light-pattern';
import { breezeOf, parentProps } from '../instancing/sway';
import { movers } from './movers';
import { drawLines, type ScreenLine } from './lines';
import { renderPathTracedImage, viewCameraData, viewTransformOf, type PathTraceProgress } from './pathtrace';
import { filmRowsToRGBA8 } from './pathtrace/display';
import {
  TextureCache,
  boxProjectionScale,
  leastOf,
  surfaceMaps,
  usesMaterialMaps,
  type MipTexture,
} from './textures';

/*
 * CPU software renderer used when no browser (WebGL) is available — e.g. MCP agents asking the
 * server for a picture of the scene. Z-buffered triangle rasterization with simple PBR-ish
 * shading from scene lights.
 *
 * Lighting follows Blender's units: point/spot lights emit W/(4π) W/sr with inverse-square
 * falloff (a 1000 W light 5 m away gives ≈3.2 W/m², i.e. a normally lit surface), sun strength is
 * irradiance in W/m², area lights are approximated by one-sided point emitters. The world
 * environment lights the scene like in the path tracer: STUDIO (the procedural photo studio) and
 * IMAGE (an equirectangular picture) as image-based lighting — irradiance plus reflections prefiltered
 * by roughness (env-light.ts), so metals reflect the studio —, × strength × environment_strength;
 * NONE as a uniform ambient of the world color × strength (plus a camera-relative studio rig when
 * there are no lamps either). A procedural sky (environment SKY) gives spherical-harmonic sky
 * irradiance plus sky reflections and its sun as a directional light. With
 * `show_environment_background` the studio, image or sky is the background; world mist fogs
 * surfaces (1 − exp(−(density·depth)²)).
 * Procedural texture slots are evaluated per sample (bump via neighbour-pixel differences).
 * PNG base color textures are sampled (other image formats fall back to the color factor); with
 * `materialMaps` every image map of a material is drawn, PNG or JPEG, filtered by mip levels.
 * Output: the scene exposure and view transform (AgX, Filmic, ACES, Neutral or Standard, exactly
 * like the path tracer's display conversion; SOLID shading is always Standard), Film > Transparent
 * leaves the background transparent. Transparent surfaces (blend_method BLEND,
 * transmission) are drawn after the opaque ones, sorted back to front and blended per sample
 * (glass lets the scene behind it through, tinted, with its reflections on top; no refraction).
 * Shadows, ambient occlusion, MSAA-style shading, passes and lines are opt-in (`SoftwareRenderOptions`).
 */

export { decodePNG } from './png';
export { autoFrameView, type RenderView } from './view';
export * from './aov';
export * from './plain-ground';
export { releaseRenderBuffers } from './buffers';
export {
  TextureCache,
  thrownPictures,
  type MipTexture,
  worldPictures,
  boxProjectionScale,
  slotMapping,
  decodedTextureBytes,
  estimateTextureBytes,
  releaseTextures,
  usesMaterialMaps,
} from './textures';
export {
  SUN_SHADOW_MAP_SIZE,
  SPOT_SHADOW_MAP_SIZE,
  SHADOW_DISTANCE_SCALE,
  fitSunShadow,
  type SunShadowExtent,
} from './shadows';
// the STUDIO / IMAGE world as the renderers see it (the web viewport lights WebGL renders with it)
export {
  environmentIrradiance,
  environmentLighting,
  sampleEnvironmentBackground,
  sampleEnvironmentLighting,
  type EnvironmentLighting,
  type EnvironmentSun,
} from './env-light';
export {
  LIGHT_PATTERNS,
  PATTERN_AT,
  lampPattern,
  patternAt,
  sunPattern,
  type LampPattern,
  type PatternTile,
} from './light-pattern';
export { panoramaPreview } from './panorama';
export { farthestFirst, fitWorldLight, visibleSprites } from './sprites';
export * from './sky';
export * from './animation';
export {
  PathTracer,
  pathTracerSettings,
  compileScene,
  preparePathTrace,
  renderPathTracedImage,
  filmToRGBA8,
  applyViewTransform,
  viewTransformOf,
  VIEW_TRANSFORMS,
  PathFilm,
  createPathTile,
  pathTileTransferables,
  denoiseFilm,
  viewCameraData,
  type CompiledScene,
  type PathTracerSettings,
  type PathTraceProgress,
  type PathTraceStats,
  type PathTile,
  type PreparedPathTrace,
  type DisplayBackground,
  type PathTraceRenderInput,
  type PathTraceRenderOptions,
  type PathTracedImage,
} from './pathtrace';

export interface SoftwareRenderOptions {
  width: number;
  height: number;
  /** Frame to evaluate (default: scene frame_start). */
  frame?: number;
  /** Camera object id (or name). Default: scene camera, or an automatic view framing all objects. */
  cameraId?: string;
  /** Explicit view (overrides camera). fovY in radians. */
  view?: { position: Vec3; target: Vec3; up?: Vec3; fovY?: number };
  /**
   * RGBA background in 0..1, display (sRGB) values, shown as given (no exposure or view transform;
   * default: the world, or nothing with Film > Transparent). Alpha < 1 gives a transparent PNG
   * background.
   */
  background?: Vec4;
  shading?: 'SOLID' | 'MATERIAL';
  /** Overlay wireframe edges. */
  wireframe?: boolean;
  /**
   * RASTER: supersampling factor for anti-aliasing (1, 2 or 4; default 2).
   * PATHTRACER: samples per pixel, but only when `engine: 'PATHTRACER'` is passed explicitly. When
   * the engine comes from the scene's render settings, `samples` keeps its anti-aliasing meaning
   * and the path tracer renders the render settings' `samples` (callers unaware of the engine pass
   * an anti-aliasing factor here, which must not turn into a 1–4 sample path trace).
   */
  samples?: number;
  /**
   * Render engine (default: the scene's render `engine`). PATHTRACER is a physically based CPU path
   * tracer (soft shadows, reflections, refraction, global illumination); it is used for MATERIAL
   * shading only (SOLID and the wireframe overlay always rasterize). Both engines apply the scene's
   * exposure and `view_transform` (AgX by default, like Blender; SOLID shading uses Standard).
   * RASTER is a preview: no shadows, and glossy reflections come from one small reflection probe
   * placed in front of what the image centre shows, looked up by direction only (no parallax), so
   * reflective surfaces far from that point reflect what the probe sees in that direction (a wide
   * smear of a nearby object across rippled water, a bright far end of a large glossy table): judge
   * reflections and lighting with PATHTRACER.
   */
  engine?: RenderEngine;
  /**
   * PATHTRACER: maximum bounces of any kind (diffuse, glossy, transmission), Blender's Total
   * (default: render settings `max_bounces`; 0 = direct light only).
   */
  max_bounces?: number;
  /** PATHTRACER: denoise the image (default: render settings `use_denoising`). */
  denoise?: boolean;
  /**
   * PATHTRACER: wall-clock budget in seconds for compiling, sampling and the estimated denoising
   * (0 / unset = none). One sample per pixel is always rendered, so huge images can take longer.
   */
  time_limit?: number;
  /** PATHTRACER: noise pattern seed (default 0; same seed and settings give the same image). */
  seed?: number;
  /** PATHTRACER: called after every progressive pass; return false to stop early. */
  onProgress?: (p: PathTraceProgress) => boolean | void;
  /**
   * Scene evaluator of `doc` to use (default: a new one). Passing the same evaluator for every
   * frame of an animation reuses its geometry and simulation caches.
   */
  evaluator?: SceneEvaluator;
  /**
   * Shot (id) of the film the scene is seen as: its sets, world and lights (`EvaluateOptions.shot`;
   * the caller names its camera). Default: the scene as it is.
   */
  shot?: string | null;
  // ------------------------------------------------------------------ RASTER quality (opt-in)
  // Every option below defaults to off and leaves the image exactly as without it.
  /**
   * RASTER: shadows of sun and spot lights (shadow maps; point and area lights
   * cast some with `filmLight` only). `true`
   * shadows every sun and spot light (the SKY world's sun included); `'scene'` follows the scene's
   * `render.use_shadows` and each light's `use_shadow` (the sky sun follows `use_shadows`). The
   * camera-relative studio rig never casts shadows. Default false.
   */
  shadows?: boolean | 'scene';
  /**
   * RASTER: screen-space ambient occlusion of the ambient / environment light. From 1600 × 900
   * output pixels on (`AO_HALF_RES_PIXELS`) it is computed on every other pixel of every other row
   * and upsampled at each pixel's own depth. Default false.
   */
  ao?: boolean;
  /**
   * RASTER with `ao`: how far (metres) ambient occlusion reaches. Default `defaultAoRadius` of the
   * drawn items: a quarter of their median size, 5–50 cm, from each item's rest shape and scale
   * (not its rotation or deformation, so it holds still while things turn and walk), but it does
   * follow what the scene holds: adding or hiding objects anywhere, in view or not, can change
   * it. Pass one value for every frame of a shot (as `shadowFit`) so the occlusion cannot change
   * within it.
   */
  aoRadius?: number;
  /**
   * RASTER: shade once per output pixel and triangle (coverage and depth stay per sample, MSAA
   * style) instead of once per sample: about 2× faster at `samples` 2 (measured on a 720p set of
   * 11k triangles), nearly the same image.
   */
  msaa?: boolean;
  /**
   * RASTER: how samples are averaged into a pixel. 'box' (default) averages linear values;
   * 'tonemap' weights each sample by 1 / (1 + luminance) first (less aliasing on bright edges).
   */
  resolve?: SoftwareResolve;
  /** RASTER: deterministic ordered dither before quantizing to 8 bits (less banding). */
  dither?: boolean;
  /**
   * RASTER: surface look. 'material' (default) renders the materials; 'clay' renders every surface
   * as the same matte mid grey under the scene's lights (no emission or textures; glass stays
   * clear, alpha-clipped and alpha-blended surfaces keep their alpha; the sky without its sun's disc); 'colour' renders them as the
   * clay does but each in its material's own base colour (a cast member's, a pine's green, the
   * water's blue: a previz read at a glance); 'solid' is the SOLID studio shading (like
   * `shading: 'SOLID'`).
   */
  look?: SoftwareLook;
  /**
   * RASTER with `shadows`: the light of the film camera at a quality. Point and area lights cast shadows
   * too, all of them as soft as their light is large and sharp at the contact, and nothing swims while the
   * camera moves (film-shadows.ts). `shadowFit` is not needed and does nothing then.
   */
  filmLight?: 'draft' | 'standard' | 'high';
  /** RASTER with `filmLight`: how much of the sky's light the things in its way keep off (0 to 1, default 1). */
  skyShade?: number;
  /**
   * RASTER with `filmLight`: the first and the last frame of the shot the picture belongs to, the same for all of
   * its pictures. What stands still between them is drawn into the sky's maps once (default: what never moves).
   */
  span?: readonly [number, number];
  /**
   * RASTER: world-space box the sun shadow map covers (else fitted to what the view shows). Pass
   * the same box for every frame of a shot so the map does not move (no shadow swimming).
   */
  shadowFit?: ShadowFitBox;
  /** RASTER: extra per-pixel passes returned in `RenderedImage.aovs` (not box filtered). */
  aovs?: SoftwareAovName[];
  /**
   * RASTER: world-space segments drawn as anti-aliased screen-space lines of at least `width_px`
   * pixels over the image (strings, tethers), hidden where opaque geometry is in front.
   */
  lines?: ScreenLine[];
  /**
   * RASTER: return the picture in scene-linear light (`RenderedImage.film`) instead of 8-bit pixels:
   * `data` is then empty, and exposure, view transform, `background`, `dither` and `lines` are not
   * applied. The film's look (look/) is made from it.
   */
  linear?: boolean;
  /**
   * RASTER with `linear`: scene frames at which the shutter opens and closes, around `frame`. What moves
   * meanwhile, or the camera past it, is smeared along its way (film-blur.ts). The scene is evaluated at
   * both, drawn once.
   */
  shutter?: readonly [number, number];
  /**
   * RASTER with `linear` and the pass `motion`: the scene frames between which it measures where there is no
   * `shutter`. The picture stays sharp.
   */
  ways?: readonly [number, number];
  /**
   * RASTER with `linear` and a perspective camera: what is out of the camera's focus (`dof_use`, its focus
   * distance or object, f-stop) is seen as discs of light (film-blur.ts).
   */
  lensBlur?: boolean;
  /**
   * RASTER with `filmLight`: draws in a few steps of light, from bright to dark (`steps` 2 to 8), instead of
   * shading smoothly (film-shade.ts).
   */
  toon?: Toon;
  /** RASTER with `filmLight`: ink lines around and inside the shapes (film-ink.ts). */
  ink?: InkLines;
  /**
   * RASTER with `filmLight` and `linear`: how much the mist and dust of the air throw back of the light of
   * suns and lamps with shadows (0…1): beams (film-air.ts).
   */
  beams?: number;
  /**
   * RASTER: draw every image map of the materials like the path tracer (base colour, metallic,
   * roughness, normal, emission, alpha; occlusion darkens the ambient light), from PNG and JPEG files, by
   * UV map or BOX projection, filtered by mip levels. Default: when a material's texture slot names its
   * `projection` (`texture.assign` writes it); without, only PNG base colours are drawn, unfiltered.
   */
  materialMaps?: boolean;
}

/** How a RASTER render averages its samples into pixels (`SoftwareRenderOptions.resolve`). */
export type SoftwareResolve = 'box' | 'tonemap';
/** Surface look of a RASTER render (`SoftwareRenderOptions.look`). */
export type SoftwareLook = 'material' | 'clay' | 'colour' | 'solid';
/** Per-pixel passes a RASTER render can return (`SoftwareRenderOptions.aovs`). */
export type SoftwareAovName = 'depth' | 'normal' | 'object' | 'samples' | 'sharp' | 'motion';
/** World-space box a sun shadow map is fitted to (`SoftwareRenderOptions.shadowFit`). */
export interface ShadowFitBox {
  min: Vec3;
  max: Vec3;
}

/**
 * Per-pixel passes of a RASTER render (row-major, top row first, `width × height` pixels; one
 * value per pixel, three for `normal`). Not filtered: each pixel takes the nearest covered sample.
 * `samples` and `sharp` are buffers of the renderer's own, as `RenderedImage.film`.
 */
export interface RenderAovs {
  /** Linear distance from the camera plane (view depth, metres); Infinity where nothing is drawn. */
  depth?: Float32Array;
  /** View-space unit normal (x right, y up, z towards the camera); 0,0,0 where nothing is drawn. */
  normal?: Float32Array;
  /** Index into `objectTable` (0 = nothing drawn). */
  object?: Uint32Array;
  /** Object ids by index; entry 0 is '' (background). Instances map to their source object's id. */
  objectTable?: string[];
  /**
   * What every sample of the picture shows, as an index into `objectTable`: `side` × `side` samples a
   * pixel, in rows of `width × side`. Counted over a pixel they are mattes with the picture's own edges.
   */
  samples?: { side: number; object: Uint32Array };
  /** With `linear`: `RenderedImage.film` as it was before the blur of the shutter and of the lens. */
  sharp?: Float32Array;
  /**
   * How far what a pixel shows moves on the picture while the shutter is open: pixels to the right and
   * down, two values a pixel. Without a `shutter`: between `ways`, or 0.
   */
  motion?: Float32Array;
}

export interface RenderedImage {
  width: number;
  height: number;
  /** RGBA8 pixels, row-major, top row first (empty with `SoftwareRenderOptions.linear`). */
  data: Uint8ClampedArray;
  /**
   * RASTER with `linear`: the picture in scene-linear Rec. 709 before exposure, four values per pixel,
   * premultiplied by alpha (1 everywhere but with Film > Transparent). A buffer of the renderer's own:
   * the next render writes over it, so copy what must outlive it.
   */
  film?: Float32Array;
  /** RASTER: the passes asked for with `SoftwareRenderOptions.aovs`. */
  aovs?: RenderAovs;
  /**
   * RASTER with `aovs` or `lines`: the view the image was rendered with (project points onto it,
   * draw more `drawLines` over the passes).
   */
  view?: RenderView;
  /** RASTER with `aovs`: the camera's data at the frame (null: seen through a free view). */
  camera?: CameraData | null;
}

/**
 * Render buffers of the meshes drawn by the rasterizer, kept while a mesh is alive (meshes are
 * immutable: an evaluator reuses unchanged ones from render to render).
 */
const RENDER_BUFFERS = new WeakMap<MeshData, RenderBuffers>();

/** Largest output image (pixels) and supersampled buffer (samples) the renderer accepts. */
const MAX_PIXELS = 4096 * 4096;
const MAX_SAMPLES = 4096 * 4096;
/**
 * The same for pictures of the film, which are looked at large: 4 × 4 samples a pixel at 1080p, 3 × 3 at
 * 1440p, 2 × 2 at 2160p.
 */
const MAX_FILM_SAMPLES = 7680 * 4320;

const DEFAULT_SURFACE: SurfaceMaterial = {
  r: 0.8,
  g: 0.8,
  b: 0.8,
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

function surfaceFromMaterial(
  m: MaterialData | null,
  vertexColors: boolean,
  textures?: TextureCache,
  on?: { hasUV: boolean; boxScale: () => Vec3 },
): SurfaceMaterial {
  if (!m) return { ...DEFAULT_SURFACE, vertexColors };
  // procedural slots (MATERIAL shading) override the image of their slot and the material value
  const procedural = textures ? proceduralSurface(m) : null;
  const slot = m.textures?.base_color ?? null;
  const tex = textures && !on && slot && !slot.procedural ? textures.get(slot.image) : null;
  const transmission = Math.min(1, Math.max(0, m.transmission ?? 0));
  const matAlpha = procedural?.alpha ? 1 : (m.alpha ?? 1);
  const alpha = Math.min(1, Math.max(0, (m.base_color[3] ?? 1) * matAlpha));
  const varying = !!(procedural?.alpha || procedural?.base_color);
  // OPAQUE ignores alpha (like the path tracer and Eevee); BLEND blends smoothly in the sorted
  // transparent pass, where glass (transmission) also lets the background through
  const clip = m.blend_method === 'CLIP';
  const maps =
    textures && on ? surfaceMaps(m, textures, on, clip ? 1 : m.blend_method === 'BLEND' ? 2 : 0) : null;
  const seeThrough = alpha < 1 || varying || !!maps?.alpha || !!maps?.base?.mip.weighted;
  const blend = clip ? 1 : m.blend_method === 'BLEND' && seeThrough ? 2 : 0;
  const es = Math.max(0, m.emission_strength ?? 0);
  return {
    r: Math.max(0, m.base_color[0]),
    g: Math.max(0, m.base_color[1]),
    b: Math.max(0, m.base_color[2]),
    alpha,
    metallic: Math.min(1, Math.max(0, m.metallic)),
    roughness: Math.min(1, Math.max(0, m.roughness)),
    er: Math.max(0, m.emission_color[0]) * es,
    eg: Math.max(0, m.emission_color[1]) * es,
    eb: Math.max(0, m.emission_color[2]) * es,
    blend,
    threshold: m.alpha_threshold ?? 0.5,
    cull: !!m.use_backface_culling,
    vertexColors,
    tex,
    texScale: tex && slot?.scale ? [slot.scale[0], slot.scale[1]] : [1, 1],
    texOffset: tex && slot?.offset ? [slot.offset[0], slot.offset[1]] : [0, 0],
    procedural,
    emissionStrength: es,
    transmission,
    ior: Number.isFinite(m.ior) ? Math.max(1, m.ior) : 1.5,
    maps,
    film: textures ? filmSurface(m) : null,
    ...(m.strands && clip ? { strands: true } : {}),
  };
}

/** Base colour (linear) and roughness of the clay look, and of its water (dark and smoother). */
const CLAY_ALBEDO = 0.5;
const CLAY_ROUGHNESS = 0.85;
const CLAY_WATER_ALBEDO = 0.16;
const CLAY_WATER_ROUGHNESS = 0.2;
const CLAY_WATER = {
  r: CLAY_WATER_ALBEDO,
  g: CLAY_WATER_ALBEDO,
  b: CLAY_WATER_ALBEDO,
  roughness: CLAY_WATER_ROUGHNESS,
  vertexColors: false,
};

/**
 * Whether the clay look shows a material as water: smooth, non-metallic, clear-less and blue (the
 * desk's water landmarks, the store's lakes and seas), so a stream reads in a grey world.
 */
export function clayWater(m: MaterialData | null): boolean {
  if (!m || m.metallic > 0.2 || (m.transmission ?? 0) > 0 || m.roughness > 0.2) return false;
  const [r, g, b] = m.base_color;
  return b > 0.15 && b > r * 1.4 && b > g * 1.05;
}

/**
 * A material in the clay look: uniform matte light grey (water a darker, smoother grey: clayWater),
 * no emission, textures or vertex colours; alpha clipping and blending keep their alpha (textures and
 * procedural alpha included) and glass stays clear glass.
 */
export function claySurface(m: MaterialData | null, textures: TextureCache): SurfaceMaterial {
  const s = surfaceFromMaterial(m, false, textures);
  const glass = (s.transmission ?? 0) > 0;
  const water = !glass && clayWater(m);
  const grey = glass ? 1 : water ? CLAY_WATER_ALBEDO : CLAY_ALBEDO;
  return {
    ...s,
    r: grey,
    g: grey,
    b: grey,
    metallic: 0,
    roughness: glass ? s.roughness : water ? CLAY_WATER_ROUGHNESS : CLAY_ROUGHNESS,
    er: 0,
    eg: 0,
    eb: 0,
    emissionStrength: 0,
    vertexColors: false,
    tex: s.blend !== 0 ? s.tex : null,
    alphaOnly: true,
    procedural: s.procedural?.alpha ? alphaOnlyProcedural(s.procedural) : null,
  };
}

/**
 * A material in the colour look: the clay's (matte, no emission, textures or vertex colours; glass
 * clear; water smoother) in its own base colour, so each thing reads by one plain colour.
 */
export function colourSurface(m: MaterialData | null, textures: TextureCache): SurfaceMaterial {
  const s = claySurface(m, textures);
  if (!m || (s.transmission ?? 0) > 0) return s;
  const [r, g, b] = baseColourOf(m, textures);
  return { ...s, r, g, b };
}

/**
 * The one colour a material reads as: its base colour, times its base colour image's mean (an imported
 * model's texture over a white factor); a procedural base colour, its ramp's middle.
 */
function baseColourOf(m: MaterialData, textures: TextureCache): Vec3 {
  const slot = m.textures.base_color;
  const [r, g, b] = m.base_color;
  if (slot?.procedural) {
    const { color_a: a, color_b: c } = slot.procedural;
    return [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2];
  }
  const mean = slot?.image ? textures.mean(slot.image) : null;
  return mean ? [r * mean[0], g * mean[1], b * mean[2]] : [r, g, b];
}

/** The alpha channel of a procedural surface alone (its other channels give way to the clay). */
function alphaOnlyProcedural(p: ProceduralSurface): ProceduralSurface {
  const patternOf = { ...p.patternOf };
  for (const k of Object.keys(patternOf) as (keyof typeof patternOf)[]) patternOf[k] = -1;
  patternOf.alpha = 0;
  return {
    ...p,
    base_color: null,
    metallic: null,
    roughness: null,
    normal: null,
    emission: null,
    bump: 0,
    patterns: [p.patterns[p.patternOf.alpha]],
    patternOf,
  };
}

/** The view of a software render (`renderSceneSoftware`'s camera precedence; exported for parallel renders). */
export function resolveView(
  doc: SceneDoc,
  scene: EvaluatedScene,
  opts: SoftwareRenderOptions,
  aspect: number,
  bounds: Bounds | null,
): RenderView {
  if (opts.view) {
    const v = opts.view;
    return viewFromSpec(
      { position: v.position, target: v.target, up: v.up ?? [0, 0, 1], fovY: v.fovY ?? defaultFovY(aspect) },
      aspect,
      bounds,
    );
  }
  if (opts.cameraId) {
    const o = doc.resolveObject(opts.cameraId);
    const ev = o ? scene.byId.get(o.id) : undefined;
    if (!ev || ev.type !== 'CAMERA' || !ev.camera) throw new Error(`Camera '${opts.cameraId}' not found`);
    return viewFromCamera(ev.camera, ev.worldMatrix, aspect);
  }
  const cam = scene.activeCamera;
  if (cam && cam.type === 'CAMERA' && cam.camera) return viewFromCamera(cam.camera, cam.worldMatrix, aspect);
  return viewFromSpec(autoFrameView(bounds, aspect), aspect, bounds);
}

/**
 * Packs scene lights for the shader; without lamps, without environment lighting (`envLit`: a
 * sky, studio or image world) and without other light (`otherLight`: emissive surfaces or a bright
 * world colour) a camera-relative studio rig — exactly when the path tracer adds one.
 */
function buildLights(
  scene: EvaluatedScene,
  view: RenderView,
  skyLight: number[] | null = null,
  envLit = false,
  otherLight = false,
  skyCaster: LightCaster | null = null,
  film = false,
  picture: (image: string) => MipTexture | null = () => null,
): {
  data: Float64Array;
  count: number;
  studio: boolean;
  casters: (LightCaster | null)[];
  /** What each shines through (light-pattern.ts); null: nothing stands in any light. */
  patterns: (LampPattern | null)[] | null;
  /** For the lamps that light certain objects only: which (null: all). */
  only: (readonly string[] | null)[];
  /** How much the air shows of each (LightData.beam). */
  beams: number[];
  /** How strongly each shows in highlights (LightData.specular_factor); null: all as they are. */
  glints: Float64Array | null;
} {
  const out: number[] = [];
  const beams: number[] = [];
  const glints: number[] = [];
  const only: (readonly string[] | null)[] = [];
  const patterns: (LampPattern | null)[] = [];
  // per packed light: how it casts shadows (`SoftwareRenderOptions.shadows`), or null
  const casters: (LightCaster | null)[] = [];
  // a procedural sky lights the scene itself (its sun, when up): no studio rig
  if (skyLight) {
    out.push(...skyLight);
    if (skyLight.length) {
      casters.push(skyCaster);
      only.push(null);
      patterns.push(sunPattern(scene.world, [-skyLight[4], -skyLight[5], -skyLight[6]], picture));
      beams.push(0);
      glints.push(1);
    }
  }
  for (const o of scene.objects) {
    if (o.type !== 'LIGHT' || !o.light || !o.renderVisible) continue;
    const l = o.light;
    const M = o.worldMatrix;
    const dir = normalize3([-M[8], -M[9], -M[10]]);
    const energy = Math.max(0, l.energy);
    const kind =
      l.type === 'SUN'
        ? LIGHT_SUN
        : l.type === 'SPOT'
          ? LIGHT_SPOT
          : l.type === 'AREA'
            ? LIGHT_AREA
            : LIGHT_POINT;
    const intensity =
      kind === LIGHT_SUN ? energy : kind === LIGHT_AREA ? energy / Math.PI : energy / (4 * Math.PI);
    const cosHalf = Math.cos(Math.min(Math.PI, Math.max(0, l.spot_size)) / 2);
    const radius = Math.max(0.01, l.type === 'AREA' ? l.size / 2 : l.shadow_soft_size);
    only.push(l.only?.length ? l.only : null);
    patterns.push(lampPattern(l, M, picture));
    beams.push(kind === LIGHT_SUN ? 0 : Math.min(1, Math.max(0, l.beam ?? 0)));
    glints.push(Math.min(1, Math.max(0, l.specular_factor ?? 1)));
    out.push(
      kind,
      M[12],
      M[13],
      M[14],
      dir[0],
      dir[1],
      dir[2],
      Math.max(0, l.color[0]) * intensity,
      Math.max(0, l.color[1]) * intensity,
      Math.max(0, l.color[2]) * intensity,
      cosHalf,
      (1 - cosHalf) * Math.min(1, Math.max(0, l.spot_blend)),
      radius * radius * 0.25,
    );
    if (film && kind !== LIGHT_SUN) {
      const axis = (k: number) => normalize3([M[k], M[k + 1], M[k + 2]]);
      casters.push({
        kind: kind === LIGHT_SPOT ? 'film spot' : 'lamp',
        lamp: {
          position: [M[12], M[13], M[14]],
          right: axis(0),
          up: axis(4),
          back: axis(8),
          radius: Math.max(0, l.type === 'AREA' ? l.size / 2 : l.shadow_soft_size),
          power:
            Math.max(0, l.color[0], l.color[1], l.color[2]) *
            intensity *
            Math.pow(2, scene.render.exposure ?? 0),
        },
        angle: l.spot_size,
        use: l.use_shadow,
      });
      continue;
    }
    casters.push(
      kind === LIGHT_SUN
        ? {
            kind: 'sun',
            toLight: [-dir[0], -dir[1], -dir[2]],
            angularRadius: Math.max(0, l.angle ?? DEFAULT_SUN_ANGLE) / 2,
            use: l.use_shadow,
          }
        : kind === LIGHT_SPOT
          ? {
              kind: 'spot',
              position: [M[12], M[13], M[14]],
              direction: dir,
              spotSize: l.spot_size,
              radius: Math.max(0, l.shadow_soft_size),
              use: l.use_shadow,
            }
          : null,
    );
  }
  if (out.length || skyLight || envLit || otherLight)
    return {
      data: new Float64Array(out),
      count: out.length / LIGHT_STRIDE,
      studio: false,
      casters,
      only,
      patterns: patterns.some((p) => p) ? patterns : null,
      beams,
      glints: glints.some((g) => g < 1) ? new Float64Array(glints) : null,
    };
  // studio rig: key, fill and rim suns fixed relative to the camera (view-space directions → world)
  const rig: [number, number, number, number][] = [
    [-0.45, 0.6, 0.65, 2.0],
    [0.75, 0.05, 0.6, 0.5],
    [0.15, 0.7, -0.7, 1.0],
  ];
  for (const [x, y, z, e] of rig) {
    const toLight = normalize3([
      view.right[0] * x + view.up[0] * y - view.forward[0] * z,
      view.right[1] * x + view.up[1] * y - view.forward[1] * z,
      view.right[2] * x + view.up[2] * y - view.forward[2] * z,
    ]);
    out.push(LIGHT_SUN, 0, 0, 0, -toLight[0], -toLight[1], -toLight[2], e, e, e, 0, 0, 0);
  }
  // (the camera-relative rig never casts shadows)
  const none = rig.map(() => null);
  return {
    data: new Float64Array(out),
    count: rig.length,
    studio: true,
    casters: none,
    only: none,
    patterns: null,
    beams: rig.map(() => 0),
    glints: null,
  };
}

/**
 * For the lamps with a list of the objects they light: which lamps pass an object by, asked with its id. Whatever
 * hangs from a listed object is lit with it. Null for an object that every lamp lights.
 */
function linkedLights(
  scene: EvaluatedScene,
  only: readonly (readonly string[] | null)[],
): (id: string) => Uint8Array | null {
  const known = new Map<string, Uint8Array | null>();
  return (id) => {
    let away = known.get(id);
    if (away !== undefined) return away;
    const line = new Set<string>();
    for (let cur: string | null = id; cur && !line.has(cur); cur = scene.byId.get(cur)?.data.parent ?? null)
      line.add(cur);
    away = Uint8Array.from(only, (ids) => (ids && !ids.some((x) => line.has(x)) ? 1 : 0));
    if (!away.includes(1)) away = null;
    known.set(id, away);
    return away;
  };
}

/** A packed light's shadow caster and whether the light's own `use_shadow` is on. */
type LightCaster = (ShadowCaster | FilmCaster) & { use: boolean };

/** A lamp that casts the shadows of the film camera. */
type FilmCaster = { kind: 'lamp' | 'film spot'; lamp: FilmLamp; angle: number };

/** Blender's default sun angle (angular diameter, 0.526°) for SUN lamps without one. */
const DEFAULT_SUN_ANGLE = (0.526 * Math.PI) / 180;

/**
 * Renders the scene on the CPU. Camera: `opts.view`, else `opts.cameraId`, else the scene camera,
 * else an automatic 3/4 view framing every visible mesh. Returns RGBA8 pixels (top row first).
 */
export function renderSceneSoftware(doc: SceneDoc, opts: SoftwareRenderOptions): RenderedImage {
  const width = Math.round(opts.width);
  const height = Math.round(opts.height);
  if (!(width >= 1 && height >= 1)) throw new Error('Render width and height must be at least 1');
  if (width * height > MAX_PIXELS)
    throw new Error(`Render size ${width}×${height} exceeds the ${MAX_PIXELS} pixel limit`);
  const k = supersampling(width, height, opts);
  const frame = opts.frame ?? doc.getScene().frame_start;
  const scene = (opts.evaluator ?? new SceneEvaluator(doc)).evaluate(frame, {
    forRender: true,
    shot: opts.shot,
  });
  const aspect = width / height;
  const meshes = renderItems(scene, { forRender: true }).filter((o) => o.mesh.faces.length > 0);
  // the size of the scene, for shadows and the like: without the flying particles of effects, whose
  // comings and goings must change nothing but themselves
  // (nor open water, which reaches to the horizon)
  const lasting = meshes.some((o) => o.particle || waterOf(o.mesh))
    ? meshes.filter((o) => !o.particle && !waterOf(o.mesh))
    : meshes;
  const bounds = evaluatedBounds(lasting.length ? lasting : meshes);
  const view = resolveView(
    doc,
    scene,
    opts,
    aspect,
    meshes.some((o) => waterOf(o.mesh)) ? evaluatedBounds(meshes.filter((o) => !o.particle)) : bounds,
  );
  if (
    (opts.engine ?? doc.getRender().engine) === 'PATHTRACER' &&
    opts.shading !== 'SOLID' &&
    !opts.wireframe
  ) {
    const pt = renderPathTracedImage({
      scene,
      items: meshes,
      view,
      camera: viewCameraData(doc, scene, opts),
      width,
      height,
      images: new TextureCache(doc),
      orco: (o) => evaluatedOrco(doc, scene, o.object, true),
      boxScale: (o) => boxProjectionScale(doc, o.object),
      // a sample count only from callers that picked the path tracer themselves (see `samples`)
      options: opts.engine === 'PATHTRACER' ? opts : { ...opts, samples: undefined },
    });
    return { width: pt.width, height: pt.height, data: pt.data };
  }
  const W = width * k;
  const H = height * k;
  const look = opts.look ?? 'material';
  const solid = opts.shading === 'SOLID' || look === 'solid';
  const clay = !solid && look === 'clay';
  const colour = !solid && look === 'colour';
  const aovNames = new Set(opts.aovs ?? []);
  const linear = !!opts.linear;
  const lines = !linear && opts.lines?.length ? opts.lines : null;
  // the sample buffers are reused from render to render (buffers.ts)
  const r = new Rasterizer(W, H, view, {
    color: pooledFloat32('main:color', W * H * 3),
    cov: pooledFloat32('main:cov', W * H),
    depth: pooledFloat32('main:depth', W * H),
  });
  r.shadingBlock = k;
  r.msaa = !!opts.msaa;
  r.mode = solid ? SHADE_SOLID : SHADE_MATERIAL;
  const world = scene.world;
  const ws = Math.max(0, world.strength ?? 1);
  // procedural sky (environment SKY): radiance × strength × environment_strength, like the path tracer
  const sky = !solid && world.environment === 'SKY' ? skySetup(world, ws) : null;
  const materialMaps = opts.materialMaps ?? usesMaterialMaps(doc);
  const asFilm = !!opts.filmLight && !solid && !clay && !colour;
  if (asFilm) r.film = new FilmShader(opts.toon ?? null);
  const ink = asFilm && opts.ink && opts.ink.width > 0 ? opts.ink : null;
  const textures = new TextureCache(doc, { jpeg: materialMaps });
  // studio / image world (like the path tracer): image-based lighting instead of the flat ambient
  const env =
    !solid && (world.environment === 'STUDIO' || world.environment === 'IMAGE')
      ? environmentLighting(
          world,
          world.environment === 'IMAGE' ? textures.panorama(world.environment_image) : null,
        )
      : null;
  // the sun of the sky, or of the picture that stands for it
  const sun =
    sky ?? (env?.sun ? sunOfWorld(env.sun.direction, env.sun.irradiance, env.sun.angularRadius) : null);
  // emissive surfaces or a bright world light the scene themselves (no studio rig, like the path
  // tracer, which samples emitters as lights; the clay look has no emission)
  const lumW = 0.2126 * world.color[0] + 0.7152 * world.color[1] + 0.0722 * world.color[2];
  const otherLight =
    lumW * ws >= 0.1 ||
    (!clay &&
      lasting.some((o) =>
        o.materials.some(
          (m) =>
            !!m &&
            (m.emission_strength ?? 0) > 0 &&
            (m.emission_color.some((c) => c > 0) || !!m.textures?.emission?.procedural),
        ),
      ));
  const lights = solid
    ? null
    : buildLights(
        scene,
        view,
        sun?.sunLight ?? null,
        !!env,
        otherLight,
        sun?.sunCaster ?? null,
        !!opts.filmLight,
        (image) => textures.thrown(image),
      );
  /** Shadow maps of the packed lights (built below, before anything is shaded). */
  let shadowMaps: (ShadowMap | null)[] | null = null;
  /** Light that lit surfaces give back (`filmLight`). */
  let bounce: BounceField | null = null;
  /** How much of the light of the sky arrives (`filmLight`). */
  let skyShade: SkyShade | null = null;
  /** What the weather has left on the surfaces (`filmLight`). */
  let ground: GroundShade | null = null;
  const drops = asFilm ? world.ground?.panes : undefined;
  const wetPanes = drops?.objects ? new Set(drops.objects) : null;
  /** Whether rain runs down the panes of an object: all, or those of what it hangs from. */
  const rained = (id: string): boolean => {
    if (!drops) return false;
    for (let cur: string | null = id, k = 0; wetPanes && k < 64; k++) {
      if (!cur) return false;
      if (wetPanes.has(cur)) return true;
      cur = scene.byId.get(cur)?.data.parent ?? null;
    }
    return true;
  };
  if (drops) r.panes = new PaneShade(drops);
  const prints = asFilm ? world.ground?.prints : undefined;
  if (prints) r.prints = new PrintShade(prints, world.ground?.snowing);
  /** World lighting of a rasterizer (the main view and the reflection probe faces). */
  const light = (ras: Rasterizer) => {
    if (!lights) return;
    ras.lights = lights.data;
    ras.lightCount = lights.count;
    ras.glints = lights.glints;
    ras.patterns = lights.patterns;
    ras.shadowMaps = shadowMaps;
    ras.bounce = bounce;
    ras.skyShade = skyShade;
    ras.ground = ground;
    for (let i = 0; ras.prints && i < lights.count; i++) {
      const [kind, , , , x, y, z] = lights.data.slice(i * LIGHT_STRIDE, (i + 1) * LIGHT_STRIDE);
      if (kind === LIGHT_SUN && z < 0) ras.prints.sun ??= [-x, -y, -z];
    }
    const boost = lights.studio ? 0.03 : 0;
    ras.ambient = env
      ? [0, 0, 0]
      : [world.color[0] * ws + boost, world.color[1] * ws + boost, world.color[2] * ws + boost];
    if (sky) ras.sky = { sh: sky.sh, model: sky.model, scale: sky.scale };
    else if (env) ras.env = env;
  };
  light(r);
  if (!solid) {
    const mist = world.mist_density;
    if (typeof mist === 'number' && mist > 0 && Number.isFinite(mist)) {
      r.mistDensity = mist;
      const mc = world.mist_color ?? [0, 0, 0];
      r.mistColor = [Math.max(0, mc[0] || 0), Math.max(0, mc[1] || 0), Math.max(0, mc[2] || 0)];
      const height = world.mist_height;
      if (typeof height === 'number' && height > 0 && Number.isFinite(height))
        r.mistGround = { base: Number.isFinite(world.mist_base) ? world.mist_base! : 0, height };
    }
  }
  if (opts.wireframe) {
    r.wireHalfWidth = 0.6 * k;
    r.wireColor = solid ? [0, 0, 0, 0.55] : [0.005, 0.005, 0.005, 0.6];
  }
  // nearest objects first: cheap early depth rejection for the ones behind
  const dist = (o: RenderItem) => {
    const m = o.worldMatrix;
    const e = view.eye;
    return view.ortho
      ? (m[12] - e[0]) * view.forward[0] + (m[13] - e[1]) * view.forward[1] + (m[14] - e[2]) * view.forward[2]
      : Math.hypot(m[12] - e[0], m[13] - e[1], m[14] - e[2]);
  };
  meshes.sort((a, b) => dist(a) - dist(b));
  // the object pass's table: object ids (instances: their source object), sorted; 0 = nothing
  const objectTable =
    aovNames.has('object') || aovNames.has('samples')
      ? ['', ...[...new Set(meshes.map((o) => o.object.id))].sort()]
      : null;
  const objectIndex = new Map(objectTable?.map((id, i) => [id, i]) ?? []);
  // materials and GENERATED texture spaces once per item (shared by the probe faces and the view)
  const texSpaces = new Map<MeshData, Bounds | null>();
  const unlitBy = lights?.only.some((ids) => ids) ? linkedLights(scene, lights.only) : null;
  const draws = meshes.map((o, n) => {
    const mesh = o.mesh!;
    const hasColors = !!mesh.colors && mesh.colors.length === (mesh.positions.length / 3) * 4;
    let mats: SurfaceMaterial[];
    let fallback: SurfaceMaterial;
    if (solid) {
      const c = o.data.color ?? [1, 1, 1, 1];
      fallback = {
        ...DEFAULT_SURFACE,
        r: 0.8 * Math.max(0, c[0]),
        g: 0.8 * Math.max(0, c[1]),
        b: 0.8 * Math.max(0, c[2]),
      };
      mats = [];
    } else if (clay) {
      mats = o.materials.map((m) => claySurface(m, textures));
      fallback = claySurface(null, textures);
    } else if (colour) {
      mats = o.materials.map((m) => colourSurface(m, textures));
      fallback = colourSurface(null, textures);
    } else {
      const on = materialMaps
        ? {
            hasUV: !!mesh.uvs,
            boxScale: () => boxProjectionScale(doc, o.object),
          }
        : undefined;
      mats = o.materials.map((m) => surfaceFromMaterial(m, hasColors, textures, on));
      fallback = surfaceFromMaterial(null, hasColors);
      if (drops && rained(o.object.id)) o.materials.forEach((m, i) => (mats[i].pane = isPane(m?.name)));
      if (mesh.paint) for (const m of [...mats, fallback]) m.painted = true;
      if (o.behind_clouds && sky?.model.clouds) for (const m of [...mats, fallback]) m.behindClouds = true;
    }
    let texSpace: { min: Vec3; max: Vec3; orco: ArrayLike<number> | null } | null = null;
    if (mats.some((m) => m.procedural || m.maps?.box)) {
      // GENERATED texture space: bounds of the base (pre-modifier) mesh; coordinates from the
      // undeformed positions (orco) so textures stick to deformed surfaces
      const ts = texSpaceOf(o.object.baseMesh ?? mesh, texSpaces);
      const orco = mats.some((m) => m.procedural?.usesGenerated || m.maps?.box)
        ? evaluatedOrco(doc, scene, o.object, true)
        : null;
      if (ts) texSpace = { min: ts.min, max: ts.max, orco };
    }
    const objIndex = objectIndex.get(o.object.id) ?? 0;
    const wet = solid ? null : waterOf(mesh);
    if (wet && clay) fallback = { ...fallback, ...CLAY_WATER };
    else if (wet && colour) {
      const s = wet.surface.s;
      const [r, g, b] = [0, 1, 2].map((k) => (s.deep[k] + s.shallow[k]) / 2);
      fallback = { ...fallback, r, g, b, vertexColors: false };
    } else if (wet) {
      // (a boat keeps the water out of its inside: holes, as in a cut-out)
      const holes = wet.surface.hulls.length > 0;
      fallback = {
        ...fallback,
        alpha: 1,
        threshold: 0.5,
        blend: holes ? 1 : 0,
        vertexColors: false,
        tex: null,
        procedural: null,
        maps: null,
      };
      fallback.water = new WaterShade(wet.surface, wet.rest, o.worldMatrix, view, height, fallback);
      fallback.water.material.water = fallback.water;
    }
    if (wet) mats = [];
    const unlit = unlitBy ? unlitBy(o.object.id) : null;
    // (open water lets the light through)
    const casts = !wet && !o.no_shadow;
    const breeze = asFilm ? breezeOf(o, parentProps(scene, o), scene.frame / scene.scene.fps) : null;
    return {
      o,
      mesh,
      mats,
      fallback,
      texSpace,
      objIndex,
      itemIndex: n + 1,
      wet: !!wet,
      casts,
      unlit,
      breeze,
      sheet: false,
    };
  });
  if (ink) {
    // (more than 255 materials: some share a number, and no line runs between those)
    const numbers = new Map<MaterialData | null, number>();
    for (const d of draws)
      d.mats.forEach((m, i) => {
        const of = d.o.materials[i];
        if (!numbers.has(of)) numbers.set(of, 1 + (numbers.size % 255));
        m.number = numbers.get(of);
      });
  }
  const wantSamples = aovNames.has('samples');
  if (ink || wantSamples) r.parts = pooledUint32('main:parts', W * H);
  r.partsBlended = wantSamples;
  // world-space vertices per item, shared by the main view, the shadow maps and the probe's faces
  const worldCache = new Map<Mat4, WorldVertices>();
  const drawItem = (ras: Rasterizer, d: (typeof draws)[number]) => {
    ras.objectIndex = d.objIndex;
    ras.itemIndex = d.itemIndex;
    ras.unlit = d.unlit;
    ras.moves = moving.has(d.o);
    if (ground) {
      ground.moves = ras.moves;
      ground.blanket = d.sheet;
    }
    if (d.texSpace) ras.drawMesh(d.mesh, d.o.worldMatrix, d.mats, d.fallback, d.texSpace);
    else ras.drawMesh(d.mesh, d.o.worldMatrix, d.mats, d.fallback);
  };
  const drawOpaque = (ras: Rasterizer) => {
    ras.bufferCache = RENDER_BUFFERS;
    ras.worldCache = worldCache;
    for (const d of draws) {
      // (leaves move for the camera alone)
      ras.breeze = ras === r ? d.breeze : null;
      drawItem(ras, d);
    }
    ras.breeze = null;
  };
  const drawAll = (ras: Rasterizer) => {
    drawOpaque(ras);
    // alpha-blended and glass surfaces last, back to front
    ras.flushTransparent();
  };
  /** What does not stand still while the shot runs. */
  const moves = asFilm ? movers(doc, opts.span) : () => false;
  const moving = new Set<RenderItem>(draws.flatMap(({ o }) => (moves(o) ? [o] : [])));
  const weather =
    asFilm && world.ground && (!!world.ground.people || groundSeenIn(world.ground)) ? world.ground : null;
  let rainMap: RainMap | null = null;
  let onLand = (_: (typeof draws)[number]): boolean => false;
  if (weather && bounds) {
    const things = draws
      .filter((d) => d.casts && !moving.has(d.o) && !d.o.particle)
      .flatMap((d) => {
        const matrix = d.o.upright ?? d.o.worldMatrix;
        const b = itemBounds(d.mesh, matrix);
        if (!b) return [];
        const box: Vec3 = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
        const ball = [
          ...[0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2),
          Math.hypot(box[0], box[1], box[2]) / 2,
        ] as [number, number, number, number];
        return [{ d, mesh: d.mesh, matrix, ball, box, plant: !!d.o.upright || isCrown(d) }];
      })
      // (always in the same order, whatever the camera stands nearest to)
      .sort((a, b) => (a.d.o.id < b.d.o.id ? -1 : a.d.o.id > b.d.o.id ? 1 : 0));
    let kept = RAIN_MAPS.get(doc);
    if (!kept) RAIN_MAPS.set(doc, (kept = new Map()));
    const draw = (v: RenderView, size: number, which: readonly number[], keys: Float32Array) => {
      const ras = new Rasterizer(size, size, v, { color: NO_SAMPLES, cov: NO_SAMPLES, depth: keys });
      ras.mode = SHADE_DEPTH;
      ras.sortTriangles = false;
      ras.quickDepths = true;
      ras.allInView = true;
      // (−1 before them: painted skies, of which only what looks up counts)
      ras.cullBackFaces = which[0] === -1;
      ras.asLight = !ras.cullBackFaces;
      ras.bufferCache = RENDER_BUFFERS;
      ras.worldCache = worldCache;
      for (const n of which) if (n >= 0) drawItem(ras, uprightOf(things[n].d));
    };
    const maps = rainMaps(view, bounds, things, draw, kept);
    rainMap = maps[0];
    const lands = new Set(things.filter(isLand).map((t) => t.d));
    onLand = (d) => lands.has(d);
    ground = new GroundShade(weather, maps);
    r.ground = ground;
    // the snow on the land is a surface of its own: it covers what is small, and feet stand in it
    const land = things.find(isLand)?.d;
    const old = SHEETS.get(doc);
    const sheet =
      old && old.map === maps[0] && old.snow === weather.snow
        ? old
        : { map: maps[0], snow: weather.snow, mesh: sheetMesh(snowSheet(maps[0], weather.snow)) };
    SHEETS.set(doc, sheet);
    if (sheet.mesh && land)
      draws.push({
        ...land,
        o: {
          ...land.o,
          id: `${land.o.id}:snow`,
          mesh: sheet.mesh,
          worldMatrix: identity4(),
          upright: undefined,
        },
        mesh: sheet.mesh,
        mats: [],
        fallback: { ...DEFAULT_SURFACE },
        texSpace: null,
        itemIndex: draws.length + 1,
        casts: false,
        breeze: null,
        sheet: true,
      });
  }
  /** Surface colours under an even white light, without the lamps' own glowing parts. */
  /**
   * What stands still, for what is kept for the next picture: plants upright, as the marks of `skyCasters` have
   * them, whatever wind is in them, and always in the same order, for of two faces in one plane the first is seen.
   */
  let standing: typeof draws | null = null;
  const inOrder = () =>
    (standing ??= draws
      .filter((d) => !moving.has(d.o))
      .map((d) => (d.o.upright ? { ...d, o: { ...d.o, worldMatrix: d.o.upright } } : d))
      .sort((a, b) => (a.o.id < b.o.id ? -1 : a.o.id > b.o.id ? 1 : 0)));
  const coarse =
    (lamp: Vec3 | null, steady = false): CoarsePass =>
    (v, w, h) => {
      const ras = new Rasterizer(w, h, v);
      ras.mode = SHADE_MATERIAL;
      ras.sortTriangles = false;
      ras.lodCells = PROBE_LOD_CELLS;
      ras.ambient = [1, 1, 1];
      ras.asLight = true;
      ras.bufferCache = RENDER_BUFFERS;
      ras.worldCache = worldCache;
      const key = new Float32Array(w * h);
      const normal = new Float32Array(w * h * 3);
      ras.pixels = { width: w, height: h, key, normal, object: null };
      // (snow throws light back; wet ground less of it)
      ras.ground = ground;
      for (const d of steady ? inOrder() : draws)
        if (!d.wet && !d.sheet && !(lamp && d.mats.some(glows))) drawItem(ras, d);
      return { key, normal, color: ras.color };
    };
  const shadowMode = opts.shadows ?? false;
  /** How much of the shade from the sky is taken: none where nothing throws shadows. */
  const shadeOf =
    asFilm && !lights?.studio && shadowMode === 'scene' && scene.render.use_shadows !== false
      ? Math.min(1, Math.max(0, opts.skyShade ?? 1))
      : 0;
  // shadow maps of the suns (the sky's included) and spot lights (`shadows`; never the studio rig)
  /** What gives light back (film-bounce.ts). */
  let patches: Float64Array = new Float64Array(0);
  let walls: Walls | null = null;
  const coarseSky = opts.filmLight === 'draft' ? 2 : 1;
  const bounceCells = opts.filmLight === 'draft' ? BOUNCE_CELLS_DRAFT : BOUNCE_CELLS;
  if (
    lights &&
    !lights.studio &&
    (shadowMode === true || (shadowMode === 'scene' && scene.render.use_shadows !== false))
  ) {
    const depthPass =
      (role: string): DepthPass =>
      (v, w, h) => {
        const ras = new Rasterizer(w, h, v, {
          color: NO_SAMPLES,
          cov: NO_SAMPLES,
          depth: pooledFloat32(role, w * h),
        });
        ras.mode = SHADE_DEPTH;
        ras.sortTriangles = false;
        ras.bufferCache = RENDER_BUFFERS;
        ras.worldCache = worldCache;
        for (const d of draws) if (d.casts) drawItem(ras, d);
        return ras.depth;
      };
    /** The depths a lamp of the film sees, without its own glowing parts: bulbs, shades, flames. */
    const lampPass =
      (i: number): FilmDepthPass =>
      (role, lamp) => {
        let asked: RenderView | null = null;
        let found: typeof draws = [];
        const casting = (v: RenderView) => {
          if (asked === v) return found;
          asked = v;
          return (found = draws.filter(
            (d) =>
              d.casts &&
              // (a lamp that lights certain objects only draws their own shadows on them, not those of the set)
              d.unlit?.[i] !== 1 &&
              !offscreen(v, d.mesh, d.o.worldMatrix) &&
              !(lamp && d.mats.some(glows) && holds(itemBounds(d.mesh, d.o.worldMatrix), lamp)),
          ));
        };
        const draw = (v: RenderView, w: number, h: number) => {
          const ras = new Rasterizer(w, h, v, {
            color: NO_SAMPLES,
            cov: NO_SAMPLES,
            depth: pooledFloat32(`film shadow:${role}`, w * h),
          });
          ras.mode = SHADE_DEPTH;
          ras.sortTriangles = false;
          ras.quickDepths = true;
          ras.allInView = true;
          ras.asLight = true;
          ras.bufferCache = RENDER_BUFFERS;
          ras.worldCache = worldCache;
          const all = casting(v);
          // (woods: the sun's map keeps the trees, and what moves is drawn over them)
          const trees = !lamp && all.some(isCrown);
          if (!trees) {
            for (const d of all) drawItem(ras, d);
            return ras.depth;
          }
          let maps = STILL_SHADE.get(doc);
          if (!maps) STILL_SHADE.set(doc, (maps = new Map()));
          const what: unknown[] = [...v.viewProj, v.near, v.far];
          const rest: typeof draws = [];
          const still = all.filter((d) => {
            // (a bush is seen upright, as the light of the sky sees it)
            const marks =
              moving.has(d.o) || (d.o.upright && !isCrown(d)) ? null : shadeMarks(d.mats, d.fallback);
            if (marks) what.push(d.mesh, ...(d.o.upright ?? d.o.worldMatrix), ...marks);
            else rest.push(d);
            return !!marks;
          });
          const old = maps.get(role);
          if (old?.keys.length === w * h && same(old.what, what)) ras.depth.set(old.keys);
          else {
            for (const d of still) drawItem(ras, uprightOf(d));
            maps.set(role, { what, keys: ras.depth.slice() });
          }
          for (const d of rest) drawItem(ras, d);
          return ras.depth;
        };
        return Object.assign(draw, {
          held: (texels: number) => heldFloat32(`film shadow:${role}`, texels),
          what: (v: RenderView) => {
            const what: unknown[] = [...v.viewProj, v.near, v.far];
            for (const d of casting(v)) {
              // (holes cut by a texture would have to be compared too)
              if (d.mats.some((m) => m?.blend === 1) || d.fallback.blend === 1) return null;
              what.push(d.mesh, ...d.o.worldMatrix, d.mats.length);
              for (const m of [...d.mats, d.fallback])
                what.push(m?.blend === 2 || (m?.transmission ?? 0) > 0);
            }
            return what;
          },
        });
      };
    const lamps = lights.casters.filter((c) => c?.kind === 'lamp' && (c.use || shadowMode === true));
    const sizes = filmShadowSizes(opts.filmLight ?? 'standard', lamps.length);
    let boxes: Bounds[] | null = null;
    // (grass that sways at the edge of a wood does not turn all its maps into others)
    const lit = bounds && draws.some(isCrown) ? steadyBounds(bounds, true) : bounds;
    const maps = lights.casters.map((c, i) => {
      if (!c || (shadowMode === 'scene' && !c.use)) return null;
      if (c.kind === 'lamp')
        return lamps.indexOf(c) < MAX_SHADOW_LAMPS
          ? filmMap(lampShadow(c.lamp, sizes.side, lampPass(i), String(i)))
          : null;
      if (c.kind === 'film spot')
        return filmMap(spotShadow(c.lamp, c.angle, sizes.spot, lampPass(i), String(i)));
      if (c.kind === 'sun' && opts.filmLight)
        return bounds
          ? filmMap(sunShadow(c.toLight, c.angularRadius, view, lit!, sizes.sun, lampPass(i), String(i)))
          : null;
      if (c.kind === 'sun') {
        boxes ??= draws
          .map((d) => (d.o.particle || d.wet ? null : itemBounds(d.mesh, d.o.worldMatrix)))
          .filter((b): b is Bounds => !!b);
        return buildSunShadow(c, view, boxes, opts.shadowFit ?? null, depthPass(`shadow:${i}`));
      }
      return c.kind === 'spot' ? buildSpotShadow(c, bounds, depthPass(`shadow:${i}`)) : null;
    });
    if (maps.some((m) => m)) shadowMaps = maps;
    r.shadowMaps = shadowMaps;
    if (opts.filmLight && bounds && shadowMaps) {
      const packed = lights.data;
      const casting = lights.casters.flatMap((c, i): BounceLight[] => {
        if (!c || !maps[i] || lights.only[i]) return [];
        const o = i * LIGHT_STRIDE;
        const color: Vec3 = [packed[o + 7], packed[o + 8], packed[o + 9]];
        const pattern = lights.patterns?.[i] ?? null;
        if (c.kind === 'sun') return [{ kind: 'sun', toLight: c.toLight, color, pattern }];
        if (c.kind === 'spot') return [];
        if (c.kind === 'lamp')
          return [{ kind: packed[o] === LIGHT_AREA ? 'area' : 'point', lamp: c.lamp, color, pattern }];
        const [cosHalf, smooth] = [packed[o + 10], packed[o + 11]];
        return [{ kind: 'spot', lamp: c.lamp, color, pattern, angle: c.angle, cosHalf, smooth }];
      });
      patches = bouncePatches(
        casting,
        view,
        bounds,
        Math.pow(2, scene.render.exposure ?? 0),
        coarse,
        !(shadeOf > 0),
      );
    }
  }
  if (shadeOf > 0 && bounds) {
    const casters: SkyCasters = skyCasters(doc, draws, moving, (v, size, which, keys) => {
      const ras = new Rasterizer(size, size, v, { color: NO_SAMPLES, cov: NO_SAMPLES, depth: keys });
      ras.mode = SHADE_DEPTH;
      ras.sortTriangles = false;
      ras.quickDepths = true;
      ras.allInView = true;
      ras.asLight = true;
      ras.lodLeast = SKY_LOD_LEAST;
      ras.bufferCache = RENDER_BUFFERS;
      ras.worldCache = worldCache;
      // (a stand-in may be as coarse as the map, and no coarser)
      const texel = 2 / (v.proj[0] * size);
      for (const n of which) {
        const cells = Math.ceil((2 * casters.balls[n * 4 + 3]) / texel);
        ras.lodCells = cells <= SKY_LOD_CELLS ? Math.max(8, 2 ** Math.ceil(Math.log2(cells))) : 0;
        const d = draws[n];
        drawItem(ras, uprightOf(d));
      }
    });
    const amb = r.ambient;
    const calm = sky?.model.clouds
      ? { ...sky.model, clouds: { ...sky.model.clouds, shift: null } }
      : sky?.model;
    const parts = skyParts((x, y, z, out) => {
      if (calm) {
        sampleSkyModel(calm, x, y, z, false, out, 0.02);
        for (let c = 0; c < 3; c++) out[c] *= sky!.scale;
      } else if (env) sampleEnvironmentLighting(env, x, y, z, 0.4, out);
      else out.set(amb);
    });
    let maps = SKY_MAPS.get(doc);
    if (!maps) SKY_MAPS.set(doc, (maps = new Map()));
    skyShade = new SkyShade(parts, view, bounds, casters, maps, shadeOf, coarseSky);
    r.skyShade = skyShade;
    // the light the sky gives back, and the walls that stop all light that comes back: of what stands still
    const before = SKY_PATCHES.get(doc);
    // (rain and snow change what stands in them)
    const left = weather ? JSON.stringify([weather.wet, weather.puddles, weather.snow]) : '';
    const what = [left, ...standingAs(doc, inOrder())];
    const same = before?.what.length === what.length && before.what.every((v, i) => v === what[i]);
    const glowing = skyGlows(parts);
    const around = steadyBounds(bounds);
    const drawn = skyPatches(glowing, view, around, coarse(null, true), same ? before.seen : null);
    const given = drawn
      ? {
          ...drawn,
          what,
          walls: new Walls(
            drawn.middles,
            glowing.map((g) => g.toLight),
            around,
            (v, size) => {
              const keys = new Float32Array(size * size);
              const seen = ({ o, mesh }: (typeof draws)[number]) =>
                !offscreen(v, mesh, o.upright ?? o.worldMatrix);
              const which = draws.flatMap((d, i) =>
                casters.balls[i * 4 + 3] > WALL && !moving.has(d.o) && seen(d) ? [i] : [],
              );
              casters.draw(v, size, which, keys);
              return keys;
            },
          ),
        }
      : before!;
    SKY_PATCHES.set(doc, given);
    walls = given.walls;
    skyShade.colour = given.colour;
    let back = given.patches;
    if (shadeOf < 1) back = back.map((v, i) => (i % PATCH > 5 && i % PATCH < 9 ? v * shadeOf : v));
    bounce = BounceField.from(FIELDS.get(doc), back, view.eye, bounceCells, walls, given.colour);
    FIELDS.set(doc, bounce);
  }
  if (shadeOf > 0 && lights && !clay) {
    const more = shiningPatches(shiningThings(draws, lights), view.eye);
    if (more.length) {
      const all = new Float64Array(patches.length + more.length);
      all.set(patches);
      all.set(
        more.map((v, i) => (i % PATCH > 5 && i % PATCH < 9 ? v * shadeOf : v)),
        patches.length,
      );
      patches = all;
    }
  }
  if (patches.length) bounce = new BounceField(patches, view.eye, bounceCells, walls, bounce?.colour, bounce);
  r.bounce = bounce;
  // the nearest sample of every output pixel: AOV passes, ambient occlusion and line occlusion
  const shutter = linear && !solid && opts.shutter && opts.shutter[1] > opts.shutter[0] ? opts.shutter : null;
  const measured = linear && !solid && aovNames.has('motion') ? opts.ways : undefined;
  const ways = shutter ?? (measured && measured[1] > measured[0] ? measured : null);
  const lens = linear && !solid && opts.lensBlur ? lensBlurOf(doc, scene, opts, view, height) : null;
  const shafts = linear && asFilm && opts.beams && opts.beams > 0 ? opts.beams : 0;
  const beams = shafts > 0 || (linear && asFilm && !!lights?.beams.some((b) => b > 0));
  const pixels: PixelBuffers | null =
    aovNames.size || opts.ao || lines || shutter || lens || ink || beams
      ? {
          width,
          height,
          key: pooledFloat32('pixels:key', width * height),
          normal: pooledFloat32('pixels:normal', width * height * 3),
          object: aovNames.has('object') ? pooledUint32('pixels:object', width * height) : null,
          ...((ways || lens) && {
            tri: pooledUint32('pixels:tri', width * height),
            item: pooledUint32('pixels:item', width * height),
          }),
        }
      : null;
  r.pixels = pixels;
  if (opts.ao) r.ambientShare = pooledUint32('main:ambient', W * H);
  // reflections of the lit scene in metals and glossy surfaces: a probe rendered in front of
  // what the camera looks at
  const probeAt =
    !solid && ((ground && weather!.wet > 0) || draws.some((d) => !d.o.particle && d.mats.some(reflective)))
      ? probePosition(view, bounds, drawAll, !!opts.filmLight)
      : null;
  if (probeAt) {
    const faces = probeFaces(probeAt, bounds, light, drawAll, opts.filmLight ? PROBE_FACE_FILM : PROBE_FACE);
    const background = (x: number, y: number, z: number, out: Float64Array) => {
      if (sky) {
        sampleSkyModel(sky.model, x, y, z, false, out);
        out[0] *= sky.scale;
        out[1] *= sky.scale;
        out[2] *= sky.scale;
      } else if (env) sampleEnvironmentLighting(env, x, y, z, 0, out);
      else {
        out[0] = world.color[0] * ws;
        out[1] = world.color[1] * ws;
        out[2] = world.color[2] * ws;
      }
    };
    if (opts.filmLight) {
      r.mirror = mirrorField(probeAt, faces, background);
      r.probe = r.mirror.seen;
      skyShade?.mirroredFrom(...probeAt);
    } else r.probe = probeLighting(faces, background);
  }
  // the scene upside down in every water that is not too rough to show it, and in the puddles of the land
  if (!view.ortho) {
    const upsideDown = (level: number, most: number, without: (d: (typeof draws)[number]) => boolean) => {
      const below = mirrorView(view, level);
      const w = Math.max(16, Math.round(Math.min(width * (most / 1280), most)));
      const h = Math.max(9, Math.round((w * height) / width));
      const seen = draws.filter((e) => !e.wet && !without(e));
      const ras = new Rasterizer(w, h, below);
      ras.mode = SHADE_MATERIAL;
      ras.sortTriangles = false;
      ras.probe = r.probe;
      ras.bufferCache = RENDER_BUFFERS;
      ras.worldCache = worldCache;
      ras.mistDensity = r.mistDensity;
      ras.mistColor = r.mistColor;
      ras.mistGround = r.mistGround;
      light(ras);
      if (skyShade) {
        ras.mode = SHADE_DEPTH;
        ras.depthsFirst = true;
        for (const e of seen) drawItem(ras, e);
        ras.mode = SHADE_MATERIAL;
        ras.depthsFirst = false;
        ras.depthsDrawn = true;
        ras.skyPlaces = new SkyPlaces(below, w, h, 1, ras.depth, coarseSky);
      }
      for (const e of seen) drawItem(ras, e);
      ras.flushTransparent();
      return {
        width: w,
        height: h,
        color: ras.color,
        cov: ras.cov,
        key: ras.depth,
        viewProj: below.viewProj,
      };
    };
    for (const d of draws) {
      const water = d.fallback.water;
      if (!water || water.surface.s.height > MIRROR_WAVES || !(d.o.worldMatrix[10] > 0)) continue;
      const level = d.o.worldMatrix[14];
      if (view.eye[2] > level) water.mirror = upsideDown(level, 640, () => false);
    }
    const level = ground && weather!.puddles > 0 ? landInView(rainMap!, view) : null;
    if (level !== null && view.eye[2] > level) {
      // (the land itself lies now over, now under that height)
      ground!.mirror = upsideDown(level, 512, (d) => d.sheet || onLand(d));
      ground!.level = level;
    }
  }
  if (opts.filmLight && !solid && !(r.wireHalfWidth > 0)) {
    // the light of the film is dear: what is hidden is not worked out
    const mode = r.mode;
    r.mode = SHADE_DEPTH;
    r.depthsFirst = true;
    r.sortTriangles = false;
    drawOpaque(r);
    r.mode = mode;
    r.depthsFirst = false;
    r.depthsDrawn = true;
    if (skyShade && r.msaa) r.skyPlaces = new SkyPlaces(view, width, height, k, r.depth, coarseSky);
  }
  drawOpaque(r);
  // how far the opaque surface each pixel shows lies (once for ambient occlusion and lines; lines
  // are hidden by opaque surfaces only: seen through glass)
  const opaqueDepth =
    pixels && (r.ambientShare || lines)
      ? linearDepths(pixels.key, view, pooledFloat32('pixels:depth', width * height))
      : null;
  if (pixels && opaqueDepth && r.ambientShare) {
    // ambient occlusion of the opaque surfaces, before the transparent ones are blended over them
    const radius =
      typeof opts.aoRadius === 'number' && opts.aoRadius > 0 && Number.isFinite(opts.aoRadius)
        ? opts.aoRadius
        : opts.filmLight
          ? FILM_AO_RADIUS
          : defaultAoRadius(lasting);
    const ao = ambientOcclusion(pixels, view, radius, opaqueDepth);
    applyAmbientOcclusion(r.color, r.ambientShare, ao, W, H, k);
    r.ambientShare = null;
  }
  if (ink && r.parts && pixels) {
    const quiet = new Uint8Array(draws.length + 1);
    for (const d of draws) quiet[d.itemIndex] = d.o.particle ? 2 : d.wet ? 1 : 0;
    const { mistDensity, mistGround } = r;
    drawInk(
      {
        width: W,
        height: H,
        block: k,
        color: r.color,
        cov: r.cov,
        depth: r.depth,
        part: r.parts,
        normal: pixels.normal,
        quiet,
        view,
        clear:
          mistDensity > 0
            ? (z) => {
                const q =
                  mistDensity *
                  z *
                  (mistGround ? mistShare(mistGround, view.eye[2], mistGround.base + 1) : 1);
                return Math.exp(-q * q);
              }
            : null,
      },
      ink,
    );
    if (!wantSamples) r.parts = null;
  }
  // the see-through surfaces and the effects' soft particles between them, back to front
  const particles = !solid && !clay && scene.sprites.length ? visibleSprites(scene) : null;
  // (a film camera's blur takes those before the scene for themselves, by their own distances)
  const air: AirLayer | null =
    particles && (shutter || lens)
      ? {
          film: pooledFloat32('air:film', width * height * 4),
          near: pooledFloat32('air:near', width * height),
          weight: pooledFloat32('air:weight', width * height),
        }
      : null;
  r.flushTransparent(particles ? new SpritePainter(r, particles, air) : null);

  // ---------------------------------------------------------------- resolve (box filter, display)
  const exposure = Math.pow(2, scene.render.exposure ?? 0);
  // the scene's view transform, like the path tracer and the browser's Rendered view (SOLID
  // shading keeps Standard, like the viewport's Solid mode)
  const vt = solid ? 'STANDARD' : viewTransformOf(scene.render.view_transform);
  // Film > Transparent (like the path tracer): nothing behind the surfaces, alpha = their coverage
  const background = linear ? undefined : opts.background;
  const transparent = !background && !!scene.render.film_transparent;
  // an explicit background: display values, composited behind the surfaces as they are (no
  // exposure, no view transform)
  const explicit: [number, number, number, number] | null = background
    ? [clamp01(background[0]), clamp01(background[1]), clamp01(background[2]), clamp01(background[3] ?? 1)]
    : null;
  // the world behind uncovered samples (scene-linear, before exposure)
  const bg: [number, number, number] = [world.color[0] * ws, world.color[1] * ws, world.color[2] * ws];
  // the procedural sky / studio / image as background, per pixel along the camera ray
  const seesSky = !!(sky || env) && !background && !transparent && world.show_environment_background;
  // (mist on the ground hides the horizon behind it; mist that is as thick everywhere leaves the sky alone)
  const hazy = r.mistGround && !background && !transparent && !view.ortho ? r.mistGround : null;
  const skyBg = seesSky || hazy ? pixelRays(view, width, height) : null;
  const skyPx = [0, 0, 0];
  const envPx = new Float64Array(3);
  /** The world behind pixel (x, y) into `bg` (sky, studio or image background). */
  const sampleBackground = (x: number, y: number) => {
    if (!skyBg) return;
    const d = skyBg.dir(x, y);
    if (!seesSky) for (let c = 0; c < 3; c++) bg[c] = world.color[c] * ws;
    else if (sky) {
      // a previz's look (clay, colour) draws the sky without its sun's disc: a blazing blob in the frame
      // reads as a light in the scene ("the sun is in frame")
      if (clay || colour) sampleSkyModel(sky.model, d[0], d[1], d[2], false, skyPx);
      else sampleSkyPixel(sky.model, d[0], d[1], d[2], skyBg.pixelRadius, skyPx);
      bg[0] = skyPx[0] * sky.scale;
      bg[1] = skyPx[1] * sky.scale;
      bg[2] = skyPx[2] * sky.scale;
    } else if (env) {
      // the full-resolution world (not the prefiltered lighting maps)
      sampleEnvironmentBackground(env, d[0], d[1], d[2], envPx);
      bg[0] = envPx[0];
      bg[1] = envPx[1];
      bg[2] = envPx[2];
    }
    if (hazy) {
      const q = r.mistDensity * mistToSky(hazy, view.eye[2], d[2]);
      const m = 1 - Math.exp(-q * q);
      for (let c = 0; c < 3; c++) bg[c] += (r.mistColor[c] - bg[c]) * m;
    }
  };
  // Standard keeps the exact sRGB conversion and linear compositing of an explicit background; the
  // other view transforms go through a linear film, a row at a time (no image-sized film), and the
  // path tracer's display conversion
  // (`linear`: an image-sized film is the result, and nothing is converted)
  const standard = vt === 'STANDARD' && !linear;
  const film = standard ? null : pooledFloat32('film', width * (linear ? height : 1) * 4);
  const out = new Uint8ClampedArray(linear ? 0 : width * height * 4);
  const explicitLin = explicit
    ? [srgbToLinear(explicit[0]), srgbToLinear(explicit[1]), srgbToLinear(explicit[2]), explicit[3]]
    : null;
  const inv = 1 / (k * k);
  const color = r.color;
  const cov = r.cov;
  const tonemap = opts.resolve === 'tonemap';
  const dither = !!opts.dither;
  // what lies behind the uncovered part: the world (alpha 1), or nothing
  const behind = !explicit && !transparent;
  for (let y = 0; y < height; y++) {
    /** Where row `y` starts in the film. */
    const filmRow = linear ? y * width * 4 : 0;
    for (let x = 0; x < width; x++) {
      let cr = 0;
      let cg = 0;
      let cb = 0;
      let cv = 0;
      if (tonemap) {
        // a pixel whose samples all hold one opaque colour (msaa interiors) needs no weights
        const s0 = y * k * W + x * k;
        cr = color[s0 * 3];
        cg = color[s0 * 3 + 1];
        cb = color[s0 * 3 + 2];
        cv = 1;
        let uniform = true;
        for (let sy = 0; sy < k && uniform; sy++) {
          let s = (y * k + sy) * W + x * k;
          for (let sx = 0; sx < k; sx++, s++)
            if (cov[s] !== 1 || color[s * 3] !== cr || color[s * 3 + 1] !== cg || color[s * 3 + 2] !== cb) {
              uniform = false;
              break;
            }
        }
        if (!uniform) {
          // each sample weighted by 1 / (1 + luminance) of its exposed colour (over the world when
          // the world shows): a bright sample can no longer dominate its pixel, so bright edges
          // alias less (the weights are undone by the average of the weighted samples). The
          // weights choose the colour only: with nothing behind (Film > Transparent, an explicit
          // background) alpha stays the samples' plain coverage, as in the box resolve
          cr = 0;
          cg = 0;
          cb = 0;
          cv = 0;
          let cover = 0;
          for (let sy = 0; sy < k; sy++) {
            let s = (y * k + sy) * W + x * k;
            for (let sx = 0; sx < k; sx++, s++) cover += cov[s];
          }
          if (behind && cover < k * k) sampleBackground(x, y);
          let wsum = 0;
          for (let sy = 0; sy < k; sy++) {
            let s = (y * k + sy) * W + x * k;
            for (let sx = 0; sx < k; sx++, s++) {
              let a = cov[s];
              let sr = color[s * 3];
              let sg = color[s * 3 + 1];
              let sb = color[s * 3 + 2];
              if (behind) {
                sr += bg[0] * (1 - a);
                sg += bg[1] * (1 - a);
                sb += bg[2] * (1 - a);
                a = 1;
              }
              const w = 1 / (1 + Math.max(0, 0.2126 * sr + 0.7152 * sg + 0.0722 * sb) * exposure);
              cr += sr * w;
              cg += sg * w;
              cb += sb * w;
              cv += a * w;
              wsum += w;
            }
          }
          if (behind) {
            const iw = 1 / wsum;
            cr *= iw;
            cg *= iw;
            cb *= iw;
            cv = 1;
          } else {
            // the covered samples' weighted colour (Σ c·w / Σ a·w, c premultiplied by a), times
            // their plain coverage: premultiplied by the coverage the box resolve gives
            const a = cover * inv;
            const s = cv > 0 ? a / cv : 0;
            cr *= s;
            cg *= s;
            cb *= s;
            cv = a;
          }
        }
      } else {
        for (let sy = 0; sy < k; sy++) {
          let s = (y * k + sy) * W + x * k;
          for (let sx = 0; sx < k; sx++, s++) {
            cr += color[s * 3];
            cg += color[s * 3 + 1];
            cb += color[s * 3 + 2];
            cv += cov[s];
          }
        }
        cv *= inv;
        cr *= inv;
        cg *= inv;
        cb *= inv;
        if (cv < 1) sampleBackground(x, y);
      }
      if (film) {
        const f = filmRow + x * 4;
        film[f] = cr + (behind ? bg[0] * (1 - cv) : 0);
        film[f + 1] = cg + (behind ? bg[1] * (1 - cv) : 0);
        film[f + 2] = cb + (behind ? bg[2] * (1 - cv) : 0);
        film[f + 3] = behind ? 1 : cv;
        continue;
      }
      const o = (y * width + x) * 4;
      let rest = 0;
      let br = 0;
      let bgG = 0;
      let bb = 0;
      if (explicitLin) {
        rest = (1 - cv) * explicitLin[3];
        br = explicitLin[0];
        bgG = explicitLin[1];
        bb = explicitLin[2];
      } else if (behind) {
        rest = 1 - cv;
        br = bg[0] * exposure;
        bgG = bg[1] * exposure;
        bb = bg[2] * exposure;
      }
      const a = cv + rest;
      if (a > 0) {
        const ia = 1 / a;
        if (dither) {
          // (as `ditherByte`: the clamped array clamps to 0..255)
          const t = ditherThreshold(x, y);
          out[o] = Math.floor(linearToSrgb255((cr * exposure + br * rest) * ia) + t);
          out[o + 1] = Math.floor(linearToSrgb255((cg * exposure + bgG * rest) * ia) + t);
          out[o + 2] = Math.floor(linearToSrgb255((cb * exposure + bb * rest) * ia) + t);
        } else {
          out[o] = linearToSrgbByte((cr * exposure + br * rest) * ia);
          out[o + 1] = linearToSrgbByte((cg * exposure + bgG * rest) * ia);
          out[o + 2] = linearToSrgbByte((cb * exposure + bb * rest) * ia);
        }
      }
      out[o + 3] = Math.round(a * 255);
    }
    if (film && !linear) filmRowsToRGBA8(film, width, y, 1, out, exposure, vt, explicit, dither);
  }
  const data = out;
  if (film && pixels && beams && lights) {
    const from = lights.casters.flatMap((c, i): BeamLight[] => {
      const map = shadowMaps?.[i];
      if (!c || !map?.film || !(lights.beams[i] > 0 || (shafts > 0 && !lights.only[i]))) return [];
      const L = lights.data.subarray(i * LIGHT_STRIDE, (i + 1) * LIGHT_STRIDE);
      const kind = (['lamp', 'spot', 'area', 'sun'] as const)[L[0]];
      return [
        {
          kind,
          position: [L[1], L[2], L[3]],
          direction: [L[4], L[5], L[6]],
          color: [L[7], L[8], L[9]],
          cosHalf: L[10],
          rim: L[11],
          size2: L[12],
          lens: 2 * Math.sqrt(L[12]),
          map,
          pattern: lights.patterns?.[i] ?? null,
          strength: shafts,
          own: lights.beams[i],
        },
      ];
    });
    addBeams(
      film,
      linearDepths(pixels.key, view, pooledFloat32('air:depth', width * height)),
      width,
      height,
      view,
      from,
      { density: r.mistDensity, ground: r.mistGround, exposure },
      opts.filmLight!,
    );
  }
  const sharp =
    film && linear && aovNames.has('sharp') ? pooledFloat32('film:sharp', width * height * 4) : null;
  if (sharp && film) {
    sharp.set(film);
    if (air) overFilm(sharp, air.film);
  }
  const motion = aovNames.has('motion') ? new Float32Array(width * height * 2) : null;
  if (film && pixels && (ways || lens)) {
    const depth = linearDepths(pixels.key, view, pooledFloat32('blur:depth', width * height));
    // the scene when the shutter opens and when it closes
    const end = (at: number) => {
      const s = (opts.evaluator ?? new SceneEvaluator(doc)).evaluate(at, {
        forRender: true,
        shot: opts.shot,
      });
      const items = renderItems(s, { forRender: true });
      return { view: resolveView(doc, s, opts, aspect, bounds), items: new Map(items.map((o) => [o.id, o])) };
    };
    const arrives = !!ways && ways[1] === frame;
    const ends = ways && shutterEnds(frame, ways).map(end);
    const moving = draws.map((d) => ({ item: d.o, vertices: worldCache.get(d.o.worldMatrix) }));
    const motionOf = (role: string, far: Float32Array, pix: PixelBuffers | null) =>
      ends && pixelMotion(role, width, height, far, view, ends[0], ends[1], pix, moving, arrives);
    let airDepth: Float32Array | null = null;
    if (air) {
      airDepth = air.near;
      for (let i = 0; i < airDepth.length; i++)
        airDepth[i] = air.weight[i] > 0 ? air.weight[i] / airDepth[i] : Infinity;
    }
    const base = { film, depth, motion: motionOf('', depth, pixels) };
    if (motion && base.motion)
      for (let i = 0; i < motion.length; i++) {
        const o = (i >> 1) * 4 + (i & 1);
        motion[i] = base.motion[o + 2] - base.motion[o];
      }
    if (!shutter) base.motion = null;
    const loose = air &&
      airDepth && { film: air.film, depth: airDepth, motion: shutter && motionOf('air ', airDepth, null) };
    if (lens || base.motion || loose) blurFilm(base, loose, width, height, lens);
  }
  const image: RenderedImage = { width, height, data };
  if (linear) image.film = film!.subarray(0, width * height * 4);
  if (lines && opaqueDepth) drawLines(data, width, height, lines, view, { depth: opaqueDepth });
  if (pixels && aovNames.size) {
    const aovs = (image.aovs = renderAovs(pixels, view, aovNames, objectTable));
    if (r.parts && wantSamples) {
      const shown = Uint32Array.of(0, ...draws.map((d) => d.objIndex));
      const object = r.parts;
      for (let i = 0; i < object.length; i++) object[i] = shown[object[i] >>> 8];
      aovs.samples = { side: k, object };
    }
    if (sharp) aovs.sharp = sharp;
    if (motion) aovs.motion = motion;
  }
  if (opts.aovs) image.camera = viewCameraData(doc, scene, opts);
  if (opts.aovs || lines) image.view = view;
  return image;
}

/** Whether a mesh bears leaves: its cards have normals of their own (and are no hair). */
const isCrown = (d: { mesh: MeshData; mats: readonly (SurfaceMaterial | null)[] }): boolean =>
  !!d.mesh.normals && !d.mats.some((m) => m?.strands);

/** What is smaller than this (half its size, metres) lets the light that comes back pass. */
const WALL = 0.6;

/** Most grid cells per axis of the coarse stand-ins for dense meshes in the maps of the sky. */
const SKY_LOD_CELLS = 128;
/** Meshes with more triangles have such stand-ins. */
const SKY_LOD_LEAST = 1500;

/** The maps of the sky of a document's last picture. */
const SKY_MAPS = new WeakMap<SceneDoc, SkyMaps>();
/** A thing that bends in the wind as it stands without. */
const uprightOf = <T extends { o: RenderItem }>(d: T): T =>
  d.o.upright ? { ...d, o: { ...d.o, worldMatrix: d.o.upright } } : d;

/** What the sun's maps saw of the things that stand still, and what those were. */
const STILL_SHADE = new WeakMap<SceneDoc, Map<string, { what: unknown[]; keys: Float32Array }>>();

/** What decides how the materials of a thing stop light; null: more than can be told here. */
function shadeMarks(mats: readonly (SurfaceMaterial | null)[], fallback: SurfaceMaterial): unknown[] | null {
  const marks: unknown[] = [mats.length];
  for (const m of [...mats, fallback]) {
    marks.push(m?.blend === 2 || (m?.transmission ?? 0) > 0);
    if (m?.blend !== 1) continue;
    const cut = leafCut(m);
    if (!cut) return null;
    marks.push(cut.mip, cut.a, cut.b, cut.c, cut.d, cut.ox, cut.oy, m.alpha, m.threshold, m.vertexColors);
  }
  return marks;
}

/** The light that came back in a document's last picture. */
const FIELDS = new WeakMap<SceneDoc, BounceField>();

/** What the sky shone on in a document's last picture, and what stood there then (`standingAs`). */
const SKY_PATCHES = new WeakMap<SceneDoc, SkyReturn & { what: unknown[]; walls: Walls }>();

/**
 * Everything of the things that stand still which the light they give back depends on: their shapes and places, and
 * their surfaces too, which the marks of `skyCasters` leave out; also things that throw no shadow.
 */
function standingAs(
  doc: SceneDoc,
  things: readonly { o: RenderItem; mesh: MeshData; casts: boolean; wet?: unknown }[],
): unknown[] {
  const surfaces = new Map<object, unknown[]>();
  const what: unknown[] = [];
  for (const { o, mesh, casts, wet } of things) {
    what.push(o.id, mesh, casts, !!wet, !!o.particle, ...o.worldMatrix);
    for (const m of o.materials) {
      if (!m) {
        what.push(null);
        continue;
      }
      let own = surfaces.get(m);
      if (!own) {
        const pictures = Object.values(m.textures ?? {}).map((t) => t?.image && doc.getImageBytes(t.image));
        surfaces.set(m, (own = [JSON.stringify(m), ...pictures]));
      }
      what.push(...own);
    }
  }
  return what;
}

/** The maps of what keeps the rain off, of a document's last picture. */
const RAIN_MAPS = new WeakMap<SceneDoc, KeptMaps>();

/** The snow on the land of a document's last picture. */
const SHEETS = new WeakMap<SceneDoc, { map: RainMap; snow: number; mesh: MeshData | null }>();

function sheetMesh(s: SnowSheet | null): MeshData | null {
  if (!s) return null;
  const mesh = createMesh(s);
  mesh.faceSmooth = s.faces.map(() => true);
  return mesh;
}

/** What a thing was when it was drawn last, and the mark it got then. */
interface Marked {
  mesh: MeshData;
  matrix: readonly number[];
  /** What of its materials lets light through: which slots, and the pictures of those with holes. */
  lets: readonly unknown[];
  mark: number;
}
const MARKS = new WeakMap<SceneDoc, Map<string, Marked>>();
let lastMark = 0;

/** What throws shade from the sky: everything that throws shadows, without what flies about in effects. */
function skyCasters(
  doc: SceneDoc,
  draws: readonly {
    o: RenderItem;
    mesh: MeshData;
    casts: boolean;
    mats: readonly SurfaceMaterial[];
    fallback: SurfaceMaterial;
  }[],
  moving: ReadonlySet<RenderItem>,
  draw: SkyCasters['draw'],
): SkyCasters {
  const balls = new Float64Array(draws.length * 4);
  const marks = new Float64Array(draws.length);
  const before = MARKS.get(doc);
  const now = new Map<string, Marked>();
  draws.forEach(({ o, mesh, casts, mats, fallback }, n) => {
    const matrix = o.upright ?? o.worldMatrix;
    const b = casts && !o.particle ? itemBounds(mesh, matrix) : null;
    if (!b) {
      balls[n * 4 + 3] = -1;
      return;
    }
    let r = 0;
    for (let j = 0; j < 3; j++) {
      balls[n * 4 + j] = (b.min[j] + b.max[j]) / 2;
      r += ((b.max[j] - b.min[j]) / 2) ** 2;
    }
    balls[n * 4 + 3] = Math.sqrt(r);
    const lets = [...mats, fallback].flatMap((m, i): unknown[] => {
      const clear = m?.blend === 2 || (m?.transmission ?? 0) > 0;
      const of = o.materials[i];
      if (m?.blend !== 1 || clear || !of) return [clear];
      const { alpha, alpha_threshold, textures } = of;
      const pictures = Object.values(textures ?? {}).map((t) => t?.image && doc.getImageBytes(t.image));
      return [clear, JSON.stringify([alpha, alpha_threshold, textures]), ...pictures];
    });
    const old = before?.get(o.id);
    const same =
      old &&
      old.mesh === mesh &&
      old.matrix.every((v, i) => v === matrix[i]) &&
      old.lets.length === lets.length &&
      old.lets.every((v, i) => v === lets[i]);
    const marked = same ? old : { mesh, matrix: [...matrix], lets, mark: ++lastMark };
    now.set(o.id, marked);
    marks[n] = marked.mark;
  });
  MARKS.set(doc, now);
  const moves = Uint8Array.from(draws, ({ o }) => (moving.has(o) ? 1 : 0));
  return { count: draws.length, balls, marks, moves, draw };
}

/** Part of a frame before a moment at which what jumps there is still at its old place. */
const JUST_BEFORE = 1 / 512;

/**
 * The moments whose scenes tell a picture drawn at `frame` how things move while its shutter is open. One
 * that closes at the frame itself looks back: what jumps there is still at its old place.
 */
export function shutterEnds(frame: number, [opens, closes]: readonly [number, number]): [number, number] {
  return [opens, closes === frame ? closes - JUST_BEFORE : closes];
}

/** The discs of what is out of focus as the camera of a render sees them; null when all is sharp. */
function lensBlurOf(
  doc: SceneDoc,
  scene: EvaluatedScene,
  opts: SoftwareRenderOptions,
  view: RenderView,
  height: number,
): LensBlur | null {
  if (opts.view || view.ortho) return null;
  const at = opts.cameraId ? doc.resolveObject(opts.cameraId)?.id : scene.activeCamera?.id;
  const cam = at ? scene.byId.get(at)?.camera : null;
  if (!cam?.dof_use || !(cam.dof_aperture_fstop > 0) || !(cam.lens > 0)) return null;
  const focus = Math.max(1e-3, Number.isFinite(cam.dof_focus_distance) ? cam.dof_focus_distance : 10);
  // the radius of the opening in metres, seen on the film from a metre away
  const scale = ((0.5 * cam.lens * 1e-3) / cam.dof_aperture_fstop) * Math.abs(view.proj[5]) * 0.5 * height;
  return { scale, focus };
}

/** What `estimateRenderBufferBytes` reads of a render's options. */
export type RenderBufferOptions = Pick<
  SoftwareRenderOptions,
  | 'width'
  | 'height'
  | 'samples'
  | 'shading'
  | 'look'
  | 'shadows'
  | 'ao'
  | 'aovs'
  | 'lines'
  | 'linear'
  | 'shutter'
  | 'ways'
  | 'lensBlur'
  | 'filmLight'
  | 'skyShade'
  | 'ink'
  | 'beams'
>;

/** Bytes of a sun's shadow map (its longer side 2048 texels) and of a spot light's. */
const SUN_MAP_BYTES = SUN_SHADOW_MAP_SIZE * SUN_SHADOW_MAP_SIZE * 4;
const SPOT_MAP_BYTES = SPOT_SHADOW_MAP_SIZE * SPOT_SHADOW_MAP_SIZE * 4;

/**
 * Upper bound of the memory outside the JavaScript heap (typed-array buffers) that a RASTER
 * `renderSceneSoftware` with these options holds when it returns: the working buffers it keeps for
 * the next render (buffers.ts, one per role; `releaseRenderBuffers` frees them) and the image and
 * passes it returns. Exact but for a sun's shadow map, fitted to the view up to 2048 texels on its
 * longer side and counted as 2048 × 2048 (a spot light's is 1024 × 1024). Not counted: buffers that
 * renders with other options left pooled under other roles, the meshes' render buffers and
 * world-space vertices (about proportional to the triangles drawn), the textures it decodes and
 * keeps for the next render (`estimateTextureBytes`) and a few small helper renders.
 * With `doc`, the shadow maps follow its suns, spot lights and SKY world and the display film its
 * view transform; without, one sun map and a film row are counted (the desk's SKY sun and AgX). The
 * layers of effects' soft particles are counted for a `doc` that has emitters, and the clouds of its sky.
 * Measured on the desk bench scene with 2 × 2 samples, shadows, ambient occlusion, lines and the
 * three passes: 150 MiB at 1280 × 720, 311 MiB at 1920 × 1080 (264 MiB without lines and passes)
 * and 637 MiB at 3840 × 2160, where `MAX_SAMPLES` leaves 1 sample per pixel.
 */
export function estimateRenderBufferBytes(opts: RenderBufferOptions, doc?: SceneDoc): number {
  const width = Math.round(opts.width);
  const height = Math.round(opts.height);
  if (!(width >= 1 && height >= 1)) return 0;
  const k = supersampling(width, height, opts);
  const n = width * height;
  const samples = n * k * k;
  const solid = opts.shading === 'SOLID' || opts.look === 'solid';
  const aovs = new Set(opts.aovs ?? []);
  const lines = !!opts.lines?.length;
  const ao = !!opts.ao;
  // samples: colour, coverage, depth; the ambient share of each with ambient occlusion
  let bytes = samples * (12 + 4 + 4) + (ao ? samples * 4 : 0);
  // every pixel's nearest sample: depth key, normal, object index
  if (aovs.size || ao || lines) bytes += n * (4 + 12) + (aovs.has('object') ? n * 4 : 0);
  // the opaque surfaces' distances; the occlusion's working buffers
  if (ao || lines) bytes += n * 4;
  if (ao) bytes += aoBufferBytes(width, height);
  // one row of display film for view transforms other than Standard
  const vt = solid ? 'STANDARD' : doc ? viewTransformOf(doc.getRender().view_transform) : 'AGX';
  if (opts.linear) bytes += n * 16;
  else if (vt !== 'STANDARD') bytes += width * 16;
  if (!solid) bytes += shadowMapBytes(opts.shadows ?? false, doc, opts.filmLight);
  const shaded = opts.filmLight && opts.shadows === 'scene' && (opts.skyShade ?? 1) > 0;
  if (!solid && shaded && doc?.getRender().use_shadows !== false)
    bytes += skyShadeBytes(width, height, opts.filmLight === 'draft' ? 2 : 1) + wallBytes(BOUNCE_WAYS);
  // the map of a sky with clouds (clouds/index.ts), as large as it may get
  const world = doc?.getWorld();
  if (!solid && world?.environment === 'SKY' && world.clouds) bytes += MOST_CLOUD_BYTES;
  // wet ground and snow: the maps of what stands under the sky (film-ground.ts)
  const grounds = doc && [world, ...Object.values(doc.getFilm().scenes).map((x) => x.world)];
  if (opts.filmLight && !solid && grounds?.some((w) => w?.ground && leavesAnything(w.ground)))
    bytes += groundMapBytes();
  if (!solid && opts.look !== 'clay' && doc) bytes += spriteBufferBytes(doc, width, height);
  const ways = opts.shutter || (aovs.has('motion') && opts.ways);
  if (opts.linear && !solid && (ways || opts.lensBlur)) {
    const sprites = doc ? spriteBufferBytes(doc, width, height) > 0 : false;
    // the triangle and item of every pixel (and its normal and depth key), its distance
    bytes += n * 4 * 3 + (aovs.size || ao || lines ? 0 : n * 16) + (sprites ? n * 24 : 0);
    bytes += blurBufferBytes(width, height, !!ways, sprites);
  }
  if (opts.filmLight && !solid && opts.ink) {
    // what every sample shows, the edges and the lines; the pixels' depth keys and normals
    bytes += samples * 4 + inkBytes(width, height, k) + (aovs.size || ao || lines ? 0 : n * 16);
  } else if (aovs.has('samples')) bytes += samples * 4;
  if (opts.filmLight && !solid && opts.linear && opts.beams) {
    const step = Math.max(1, Math.round((AIR_GRID[opts.filmLight] * height) / 720));
    bytes += n * 4 + airBytes(width, height, step) + (aovs.size || ao || lines || opts.ink ? 0 : n * 16);
  }
  // returned: the RGBA8 image (`linear`: the film, counted above) and the passes
  if (!opts.linear) bytes += n * 4;
  if (aovs.has('depth')) bytes += n * 4;
  if (aovs.has('normal')) bytes += n * 12;
  if (aovs.has('object')) bytes += n * 4;
  if (aovs.has('sharp') && opts.linear) bytes += n * 16;
  if (aovs.has('motion')) bytes += n * 8;
  return bytes;
}

/** Bytes of the shadow maps a render with `shadows` builds (at most; see `estimateRenderBufferBytes`). */
function shadowMapBytes(
  shadows: boolean | 'scene',
  doc: SceneDoc | undefined,
  film: SoftwareRenderOptions['filmLight'],
): number {
  if (!shadows) return 0;
  if (film) return filmShadowMapBytes(shadows, doc, film);
  if (!doc) return SUN_MAP_BYTES;
  const scene = shadows === 'scene';
  if (scene && doc.getRender().use_shadows === false) return 0;
  let bytes = doc.getWorld().environment === 'SKY' ? SUN_MAP_BYTES : 0;
  for (const o of doc.listObjects()) {
    if (o.type !== 'LIGHT' || !o.data || o.hide_render) continue;
    const light = doc.getLight(o.data);
    if (!light || (scene && !light.use_shadow)) continue;
    if (light.type === 'SUN') bytes += SUN_MAP_BYTES;
    else if (light.type === 'SPOT') bytes += SPOT_MAP_BYTES;
  }
  return bytes;
}

/** `shadowMapBytes` for the light of the film camera: as if every map were asked for. */
function filmShadowMapBytes(
  shadows: boolean | 'scene',
  doc: SceneDoc | undefined,
  film: 'draft' | 'standard' | 'high',
): number {
  if (!doc) return filmShadowBytes('SUN', filmShadowSizes(film, 0));
  if (shadows === 'scene' && doc.getRender().use_shadows === false) return 0;
  const kinds = doc.listObjects().flatMap((o) => {
    if (o.type !== 'LIGHT' || !o.data || o.hide_render) return [];
    const light = doc.getLight(o.data);
    return light && (shadows !== 'scene' || light.use_shadow) ? [light.type] : [];
  });
  const lamps = kinds.filter((k) => k === 'POINT' || k === 'AREA');
  const sizes = filmShadowSizes(film, lamps.length);
  const seen = [...kinds.filter((k) => k === 'SUN' || k === 'SPOT'), ...lamps.slice(0, MAX_SHADOW_LAMPS)];
  if (doc.getWorld().environment === 'SKY') seen.push('SUN');
  const lit = seen.reduce((sum, k) => sum + filmShadowBytes(k, sizes), 0);
  // (where trees stand, the maps of the sun and of spots are kept once more without what moves)
  const trees = doc
    .listObjects()
    .some(
      (o) =>
        o.type === 'MESH' &&
        !!o.data &&
        !!doc.getMesh(o.data)?.normals &&
        !o.material_slots.some((m) => m && doc.getMaterial(m)?.strands),
    );
  const again = trees ? seen.filter((k) => k === 'SUN' || k === 'SPOT') : [];
  return lit + again.reduce((sum, k) => sum + filmShadowBytes(k, sizes), 0);
}

/**
 * Samples per pixel side of a RASTER render: `samples` as 1, 2 or 4, in a picture of the film (`filmLight`) as
 * 3 too; less when the buffer would be too large.
 */
export function supersampling(
  width: number,
  height: number,
  { samples = 2, filmLight }: Pick<SoftwareRenderOptions, 'samples' | 'filmLight'>,
): number {
  const most = filmLight ? MAX_FILM_SAMPLES : MAX_SAMPLES;
  const sides = filmLight ? [4, 3, 2] : [4, 2];
  return sides.find((k) => k <= samples && width * height * k * k <= most) ?? 1;
}

/** The place of a shadow map for shadows of the film camera. */
const filmMap = (film: FilmShadow) => ({ film }) as ShadowMap;

/** Whether a surface gives light of its own. */
const glows = (m: SurfaceMaterial) => m.er > 0 || m.eg > 0 || m.eb > 0;

/** Whether a point lies in a box or close around it (a quarter of its size, 5 cm). */
function holds(b: Bounds | null, p: Vec3): boolean {
  if (!b) return false;
  for (let k = 0; k < 3; k++) {
    const room = 0.25 * (b.max[k] - b.min[k]) + 0.05;
    if (p[k] < b.min[k] - room || p[k] > b.max[k] + room) return false;
  }
  return true;
}

/** How near a lamp stands to what shines when it gives the light of it (metres, beside its box). */
const ITS_LAMP = 0.5;

/** What shines by itself and has no lamp that does so for it: sets put one into every bulb, flame and lantern. */
function shiningThings(
  draws: readonly { o: RenderItem; mesh: MeshData; mats: readonly SurfaceMaterial[]; wet: boolean }[],
  lights: ReturnType<typeof buildLights>,
): Shining[] {
  const out: Shining[] = [];
  const own = (b: Bounds): boolean => {
    for (let i = 0; i < lights.casters.length; i++) {
      const p = lights.data.subarray(i * LIGHT_STRIDE, (i + 1) * LIGHT_STRIDE);
      if (p[0] === LIGHT_SUN || lights.only[i]) continue;
      if ([0, 1, 2].every((k) => p[1 + k] > b.min[k] - ITS_LAMP && p[1 + k] < b.max[k] + ITS_LAMP))
        return true;
    }
    return false;
  };
  for (const { o, mesh, mats, wet } of draws) {
    if (wet || o.particle || !mats.some(glows)) continue;
    const box = itemBounds(mesh, o.worldMatrix);
    if (!box || own(box)) continue;
    let rb = RENDER_BUFFERS.get(mesh);
    if (!rb) RENDER_BUFFERS.set(mesh, (rb = buildRenderBuffers(mesh)));
    const M = o.worldMatrix;
    let positions: Float64Array | null = null;
    for (const g of rb.groups) {
      const m = mats[g.materialIndex];
      if (!m || !glows(m)) continue;
      positions ??= worldPositions(rb.positions, M);
      const radiance: Vec3 = [m.er, m.eg, m.eb];
      const map = m.maps?.emission;
      if (map) {
        // (the mean colour of its picture)
        const { levels, table } = map.mip;
        const { data } = levels[levels.length - 1];
        for (let k = 0; k < 3; k++) {
          let sum = 0;
          for (let i = k; i < data.length; i += 4) sum += table[data[i]];
          radiance[k] *= 1 + ((4 * sum) / data.length - 1) * map.strength;
        }
      }
      const through = m.blend === 2 ? m.alpha : 1;
      const turn =
        M[0] * (M[5] * M[10] - M[6] * M[9]) -
          M[4] * (M[1] * M[10] - M[2] * M[9]) +
          M[8] * (M[1] * M[6] - M[2] * M[5]) <
        0
          ? -1
          : 1;
      out.push({
        positions,
        indices: rb.indices,
        from: g.start,
        to: g.start + g.count,
        turn,
        radiance: radiance.map((v) => v * through) as Vec3,
      });
    }
  }
  return out;
}

function worldPositions(p: Float32Array, M: Mat4): Float64Array {
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++)
      out[i + k] = M[k] * p[i] + M[4 + k] * p[i + 1] + M[8 + k] * p[i + 2] + M[12 + k];
  return out;
}

/** Empty colour and coverage buffers of depth-only rasterizers (shadow maps). */
const NO_SAMPLES = new Float32Array(0);

/** World-space bounds of a mesh under a matrix (the exact box around its transformed bounds). */
function itemBounds(mesh: MeshData, M: Mat4): Bounds | null {
  const b = meshBounds(mesh);
  if (!b) return null;
  const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const h = [(b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2];
  const min: Vec3 = [0, 0, 0];
  const max: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const mid = M[i] * c[0] + M[4 + i] * c[1] + M[8 + i] * c[2] + M[12 + i];
    const r = Math.abs(M[i]) * h[0] + Math.abs(M[4 + i]) * h[1] + Math.abs(M[8 + i]) * h[2];
    min[i] = mid - r;
    max[i] = mid + r;
  }
  return Number.isFinite(min[0] + min[1] + min[2] + max[0] + max[1] + max[2]) ? { min, max } : null;
}

/** Share of the median item size that ambient occlusion reaches, and its bounds in metres. */
const AO_RADIUS_SHARE = 0.25;
const AO_RADIUS_MIN = 0.05;
/** Its reach in pictures of the film (metres), where larger things shade the light of the sky by themselves. */
const FILM_AO_RADIUS = 0.3;
const AO_RADIUS_MAX = 0.5;

/** Extents (x, y, z) of meshes' own bounds, kept while a mesh is alive (meshes are immutable). */
const MESH_EXTENTS = new WeakMap<MeshData, Vec3 | null>();

function meshExtents(mesh: MeshData): Vec3 | null {
  let e = MESH_EXTENTS.get(mesh);
  if (e === undefined) {
    const b = meshBounds(mesh);
    e = b ? [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]] : null;
    MESH_EXTENTS.set(mesh, e);
  }
  return e;
}

/**
 * The reach of ambient occlusion `renderSceneSoftware` uses when `aoRadius` is not given: a
 * quarter of the median size of the items drawn (renderable meshes and instances), between 5 and
 * 50 cm — contact shadows of human-scale sets, finer ones on a tabletop. An item's size is the
 * diagonal of its rest shape's own bounds (the mesh before modifiers) stretched by its world
 * scale: turning, moving or deforming things never changes it, adding, hiding or scaling them does.
 */
export function defaultAoRadius(items: readonly RenderItem[]): number {
  const sizes: number[] = [];
  for (const o of items) {
    const e = meshExtents(o.object.baseMesh ?? o.mesh);
    if (!e) continue;
    const M = o.worldMatrix;
    // the length of each local axis in the world (rotation-free scale)
    const sx = Math.hypot(M[0], M[1], M[2]);
    const sy = Math.hypot(M[4], M[5], M[6]);
    const sz = Math.hypot(M[8], M[9], M[10]);
    const s = Math.hypot(e[0] * sx, e[1] * sy, e[2] * sz);
    if (s > 0 && Number.isFinite(s)) sizes.push(s);
  }
  if (!sizes.length) return AO_RADIUS_MAX;
  sizes.sort((a, b) => a - b);
  return Math.min(AO_RADIUS_MAX, Math.max(AO_RADIUS_MIN, sizes[sizes.length >> 1] * AO_RADIUS_SHARE));
}

/** The AOV passes asked for, from the nearest sample of every pixel (see `RenderAovs`). */
function renderAovs(
  pixels: PixelBuffers,
  view: RenderView,
  names: ReadonlySet<SoftwareAovName>,
  objectTable: string[] | null,
): RenderAovs {
  const aovs: RenderAovs = {};
  if (names.has('depth')) aovs.depth = linearDepths(pixels.key, view);
  if (names.has('normal')) {
    const n = pixels.key.length;
    const out = new Float32Array(n * 3);
    const R = view.right;
    const U = view.up;
    const F = view.forward;
    const src = pixels.normal;
    for (let i = 0; i < n; i++) {
      if (!(pixels.key[i] > 0)) continue;
      const x = src[i * 3];
      const y = src[i * 3 + 1];
      const z = src[i * 3 + 2];
      // view space: x right, y up, z towards the camera
      const vx = x * R[0] + y * R[1] + z * R[2];
      const vy = x * U[0] + y * U[1] + z * U[2];
      const vz = -(x * F[0] + y * F[1] + z * F[2]);
      const l = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
      out[i * 3] = vx / l;
      out[i * 3 + 1] = vy / l;
      out[i * 3 + 2] = vz / l;
    }
    aovs.normal = out;
  }
  if (names.has('object') && pixels.object) aovs.object = Uint32Array.from(pixels.object);
  if (objectTable) aovs.objectTable = objectTable;
  return aovs;
}

/** Lays a premultiplied film over an opaque one. */
function overFilm(film: Float32Array, over: Float32Array): void {
  for (let i = 0; i < film.length; i += 4) {
    const rest = 1 - over[i + 3];
    if (rest === 1) continue;
    for (let c = 0; c < 3; c++) film[i + c] = over[i + c] + film[i + c] * rest;
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Whether a surface shows noticeable reflections of its surroundings (metallic or glossy). */
function reflective(m: SurfaceMaterial): boolean {
  return (
    m.metallic > 0.05 ||
    m.roughness * leastOf(m.maps?.roughness) < 0.3 ||
    !!m.procedural?.metallic ||
    !!m.procedural?.roughness
  );
}

/** Size (pixels) of a reflection probe cube face. */
const PROBE_FACE = 32;
/** The same of the film camera, whose mirror rays are followed (film-mirror.ts). */
const PROBE_FACE_FILM = 64;
/** Waters with higher waves (m) mirror the sky and the lamps, not the things around them. */
const MIRROR_WAVES = 2.2;
/**
 * Grid cells per axis of the coarse proxies that the reflection probe's faces and its depth
 * pre-pass draw instead of dense meshes (`Rasterizer.lodCells`): about one cell per face pixel
 * for an object that fills a face, so the tiny, blurred probe looks the same while a mesh of
 * hundreds of thousands of triangles no longer costs every probe pass as much as the main view.
 */
const PROBE_LOD_CELLS = 32;
/** Cube faces of the reflection probe: viewing direction and image up. */
const PROBE_DIRS: [Vec3, Vec3][] = [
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

/** Size (pixels, width) of the depth pre-pass that places the reflection probe. */
const PROBE_PREPASS = 48;

/**
 * Where the reflection probe goes: on the line of sight through the image centre, a tenth of the
 * way from the first surface it meets back towards the camera (the median depth of the central
 * pixels of a small pre-render), so the probe sees the surroundings much like the objects the
 * camera looks at; the centre of the scene bounds when the centre of the image shows no geometry.
 * Null without geometry.
 *
 * `amid` (the film camera): not farther away than a third of what the image shows is, so that a street or a
 * sea that runs to the horizon in the centre is mirrored from where most of it is seen.
 */
function probePosition(
  view: RenderView,
  bounds: Bounds | null,
  draw: (r: Rasterizer) => void,
  amid: boolean,
): Vec3 | null {
  if (!bounds) return null;
  const aspect = Math.abs(view.proj[5] / (view.proj[0] || 1)) || 1;
  const w = PROBE_PREPASS;
  const h = Math.max(4, Math.min(256, Math.round(w / aspect)));
  const pre = new Rasterizer(w, h, view);
  pre.mode = SHADE_SOLID;
  pre.sortTriangles = false;
  pre.lodCells = PROBE_LOD_CELLS;
  draw(pre);
  const depths: number[] = [];
  const cx = w >> 1;
  const cy = h >> 1;
  for (let y = cy - 2; y <= cy + 2; y++)
    for (let x = cx - 2; x <= cx + 2; x++) if (pre.cov[y * w + x] > 0) depths.push(pre.depth[y * w + x]);
  const shown = amid ? pre.depth.filter((_, i) => pre.cov[i] > 0).sort((a, b) => b - a) : null;
  if (!depths.length && !shown?.length)
    return [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    ];
  depths.sort((a, b) => a - b);
  // (larger keys are nearer)
  const centre = depths.length ? depths[depths.length >> 1] : -Infinity;
  const key = shown ? Math.max(centre, shown[Math.floor(shown.length / 3)]) : centre;
  // depth keys: 1/w (perspective), 1 − z_ndc (orthographic)
  const n = view.near;
  const f = view.far;
  const dist = view.ortho ? ((1 - key) * (f - n) + f + n) / 2 : 1 / key;
  const t = dist * 0.9;
  return [
    view.eye[0] + view.forward[0] * t,
    view.eye[1] + view.forward[1] * t,
    view.eye[2] + view.forward[2] * t,
  ];
}

/**
 * The pictures of a reflection probe at `at`: the scene rendered with its direct lighting into the six
 * faces of a small cube map (`light` sets up a rasterizer's lighting, `draw` draws every item; back faces
 * are culled, so a probe on or in an object sees past it). `probeLighting` (env-light.ts) resamples and
 * prefilters them by roughness, with the world where a direction shows nothing. Reflections then show
 * the lit floor, walls and objects around — what a metal or glossy surface mostly reflects in the
 * path tracer — instead of only the world.
 */
function probeFaces(
  at: Vec3,
  bounds: Bounds | null,
  light: (r: Rasterizer) => void,
  draw: (r: Rasterizer) => void,
  size: number,
): ProbeFace[] {
  const eye = at;
  return PROBE_DIRS.map(([dir, up]) => {
    const fv = viewFromSpec(
      { position: eye, target: [eye[0] + dir[0], eye[1] + dir[1], eye[2] + dir[2]], up, fovY: Math.PI / 2 },
      1,
      bounds,
    );
    const ras = new Rasterizer(size, size, fv);
    ras.mode = SHADE_MATERIAL;
    ras.cullBackFaces = true;
    ras.sortTriangles = false;
    ras.lodCells = PROBE_LOD_CELLS;
    light(ras);
    draw(ras);
    return {
      size,
      color: ras.color,
      cov: ras.cov,
      right: fv.right,
      up: fv.up,
      forward: fv.forward,
      // the depth keys of a perspective view
      inverseDepth: ras.depth,
    };
  });
}

/** Procedural sky of a SKY world: model, diffuse SH, scale and its sun as a packed SUN light. */
function skySetup(
  world: WorldSettings,
  strength: number,
): { model: SkyModel; sh: Float64Array; scale: number; sunLight: number[]; sunCaster: LightCaster } {
  const es = world.environment_strength;
  const scale = strength * (typeof es === 'number' && Number.isFinite(es) ? Math.max(0, es) : 1);
  const sun = skySun(world);
  const e = sun.irradiance;
  const { sunLight, sunCaster } = sunOfWorld(
    sun.direction,
    [e[0] * scale, e[1] * scale, e[2] * scale],
    sun.angularRadius,
  );
  return {
    model: prepareSky(world),
    sh: skyIrradianceSH(world),
    scale,
    sunLight: sun.visible && scale > 0 ? sunLight : [],
    sunCaster,
  };
}

/**
 * The sun of the world as a packed SUN light. It is the key light of outdoor scenes: it casts shadows like
 * a SUN lamp (it has no use_shadow of its own: `shadows: 'scene'` follows the render setting alone).
 */
function sunOfWorld(
  d: Readonly<Vec3>,
  e: Readonly<Vec3>,
  angularRadius: number,
): { sunLight: number[]; sunCaster: LightCaster } {
  return {
    sunLight: [LIGHT_SUN, 0, 0, 0, -d[0], -d[1], -d[2], e[0], e[1], e[2], 0, 0, 0],
    sunCaster: { kind: 'sun', toLight: [d[0], d[1], d[2]], angularRadius, use: true },
  };
}

/** GENERATED texture space (bounds) of a base mesh, cached per mesh for one render. */
function texSpaceOf(mesh: MeshData, cache: Map<MeshData, Bounds | null>): Bounds | null {
  let b = cache.get(mesh);
  if (b === undefined) cache.set(mesh, (b = meshBounds(mesh)));
  return b;
}

/** World-space unit ray directions through output pixel centres, and the angular pixel radius. */
function pixelRays(
  view: RenderView,
  width: number,
  height: number,
): { dir: (x: number, y: number) => Vec3; pixelRadius: number } {
  const M = invert4(view.viewProj);
  const unproject = (nx: number, ny: number, nz: number): Vec3 => {
    const x = M[0] * nx + M[4] * ny + M[8] * nz + M[12];
    const y = M[1] * nx + M[5] * ny + M[9] * nz + M[13];
    const z = M[2] * nx + M[6] * ny + M[10] * nz + M[14];
    const w = M[3] * nx + M[7] * ny + M[11] * nz + M[15];
    return [x / w, y / w, z / w];
  };
  const dir = (px: number, py: number): Vec3 => {
    const nx = ((px + 0.5) / width) * 2 - 1;
    const ny = 1 - ((py + 0.5) / height) * 2;
    const a = unproject(nx, ny, -1);
    const b = unproject(nx, ny, 1);
    const d = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    return Number.isFinite(d[0]) ? d : view.forward;
  };
  const c = dir(width / 2, height / 2);
  const n = dir(width / 2 + 1, height / 2);
  const dot = Math.min(1, c[0] * n[0] + c[1] * n[1] + c[2] * n[2]);
  return { dir, pixelRadius: view.ortho ? 0 : Math.acos(dot) / 2 };
}

/** Encodes RGBA pixels as a PNG file. */
export function encodePNG(img: RenderedImage): Uint8Array {
  return encodePNGImpl(img);
}
