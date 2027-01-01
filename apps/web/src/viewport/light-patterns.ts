import * as THREE from 'three';
import {
  lampPattern,
  sunPattern,
  type EvaluatedScene,
  type LampPattern,
  type MipTexture,
  type PatternTile,
} from '@3d-editor/core';

/*
 * What lamps shine through (LightData.pattern, WorldSettings.sun_pattern) in the WebGL renders: `patternAt`
 * of core's render/light-pattern.ts in GLSL, which reads the same tiles. The tiles of one channel lie in the
 * layers of one texture, church windows and pictures in those of another, so that a material needs two more
 * textures at most however many lamps have a pattern.
 *
 * A point or spot lamp carries the number of its pattern in its `decay` beside that of its figures
 * (light-links.ts), area lamps in an array of their own; suns are told by where they stand. Leaves, branches,
 * clouds and spots move by numbers alone; only water needs another tile for every frame. Programs are only
 * changed while the scene has such lamps.
 */

/** Lamps that can have a pattern at once; later ones shine freely. */
export const MOST_PATTERNS = 8;
/** Texels along a side of a layer. Smaller tiles lie in it several times over. */
const SIDE = 512;

const KINDS: Readonly<Record<LampPattern['kind'], number>> = {
  BLINDS: 1,
  BARS: 2,
  GRID: 3,
  WINDOW: 4,
  GLASS: 5,
  IMAGE: 5,
  LEAVES: 6,
  BRANCHES: 7,
  CLOUDS: 8,
  WATER: 9,
  STARS: 10,
  SPOTS: 10,
};
const WAYS: Readonly<Record<LampPattern['way'], number>> = { SUN: 0, AHEAD: 1, AROUND: 2 };

/** Axes and place of each lamp; beside them pieces a metre, strength, softness and kind + 16 × way. */
const frames = { value: new Float32Array(MOST_PATTERNS * 16) };
/** Turn (cosine, sine, angle), 1 / pieces; how far its layers have moved; the second layer; where its tiles lie. */
const numbers = { value: new Float32Array(MOST_PATTERNS * 16) };
/** Width of a tree's crown, width / height of a picture, texels of the first and the second tile. */
const more = { value: new Float32Array(MOST_PATTERNS * 4) };
/** Pattern numbers of the area lamps, in the order three.js lists them. */
const rectPatterns = { value: new Float32Array(64) };
const tiles: { value: THREE.DataArrayTexture | null } = { value: null };
const pictures: { value: THREE.DataArrayTexture | null } = { value: null };
let patterned = false;
let pictured = false;

const PATTERN_GLSL = /* glsl */ `
#define PATTERNS ${MOST_PATTERNS}
uniform mat4 patternFrames[ PATTERNS ];
uniform mat4 patternNumbers[ PATTERNS ];
uniform vec4 patternMore[ PATTERNS ];
uniform highp sampler2DArray patternTiles;
#ifdef PATTERN_PICTURES
uniform highp sampler2DArray patternPictures;
#endif
#if NUM_RECT_AREA_LIGHTS > 0
uniform float rectPatterns[ NUM_RECT_AREA_LIGHTS ];
#endif
vec3 patternPlace;
float patternGrain;

float patternUpTo( float v, float from, float open ) {
  return floor( v ) * open + min( open, max( 0.0, fract( v ) - from ) );
}
float patternGaps( float at, float open, float w ) {
  float x = at + 0.5;
  float from = ( 1.0 - open ) / 2.0;
  w = max( w, 1e-3 );
  // (near 0, so that a far place keeps its digits)
  x -= floor( x );
  return max( 0.0, ( patternUpTo( x + w / 2.0, from, open ) - patternUpTo( x - w / 2.0, from, open ) ) / w );
}
float patternPanes( float x, float wide, int count, float frame, float bar, float w ) {
  float pane = ( wide - 2.0 * frame - float( count - 1 ) * bar ) / float( count );
  float stretch = max( 1e-4, w );
  float open = 0.0;
  for ( int k = 0; k < count; k ++ ) {
    float a = - wide / 2.0 + frame + float( k ) * ( pane + bar );
    open += max( 0.0, min( x + stretch / 2.0, a + pane ) - max( x - stretch / 2.0, a ) );
  }
  return min( 1.0, open / stretch );
}
// (at: in sides of the tile, which lies SIDE / size times along its layer)
float patternTile( vec2 tile, vec2 at, float wide ) {
  float size = tile.y;
  return textureLod( patternTiles, vec3( at * size / ${SIDE}.0, tile.x ), log2( max( 1e-6, wide * size ) ) ).r;
}
vec3 throughPattern( int n, vec3 place, float grain ) {
  mat4 f = patternFrames[ n ];
  mat4 q = patternNumbers[ n ];
  vec4 r = patternMore[ n ];
  float strength = f[ 1 ].w;
  float soft = f[ 2 ].w;
  int code = int( f[ 3 ].w + 0.5 );
  int way = code / 16;
  int kind = code - 16 * way;
  vec3 d = place - f[ 3 ].xyz;
  float a = dot( d, f[ 0 ].xyz );
  float b = dot( d, f[ 1 ].xyz );
  float ahead = - dot( d, f[ 2 ].xyz );
  float scale = f[ 0 ].w;
  float wide = grain * scale;
  if ( way == 1 ) {
    if ( ahead <= 1e-6 ) return vec3( 1.0 - strength );
    a /= ahead;
    b /= ahead;
    wide /= ahead;
  } else if ( way == 2 ) {
    float level = max( 1e-6, length( vec2( a, ahead ) ) );
    wide /= level;
    b = asinh( b / level );
    a = atan( a, ahead ) + q[ 0 ].z;
  }
  a *= scale;
  b *= scale;
  vec2 at = way == 2 ? vec2( a, b ) : vec2( a * q[ 0 ].x + b * q[ 0 ].y, b * q[ 0 ].x - a * q[ 0 ].y );
  float k = q[ 0 ].w;
  vec2 one = vec2( q[ 3 ].x, r.z );
  vec2 two = vec2( q[ 3 ].y, r.w );
  vec2 second = q[ 2 ].zw;
  float larger = length( second );
  vec3 through = vec3( 0.0 );
  if ( kind == 1 ) through = vec3( patternGaps( at.y, 0.56, soft * 0.9 + wide ) );
  else if ( kind == 2 ) through = vec3( patternGaps( at.x, 0.78, soft * 0.9 + wide ) );
  else if ( kind == 3 ) {
    float w = soft * 0.9 + wide;
    through = vec3( patternGaps( at.x, 0.84, w ) * patternGaps( at.y, 0.84, w ) );
  } else if ( kind == 4 ) {
    float w = soft * 0.3 + wide;
    through = vec3( patternPanes( at.x, 0.68, 2, 0.012, 0.035, w ) * patternPanes( at.y, 1.0, 3, 0.012, 0.03, w ) );
  }
  #ifdef PATTERN_PICTURES
  else if ( kind == 5 ) {
    vec2 uv = vec2( at.x / r.y + 0.5, 0.5 - at.y );
    if ( all( greaterThanEqual( uv, vec2( 0.0 ) ) ) && all( lessThanEqual( uv, vec2( 1.0 ) ) ) )
      through = textureLod( patternPictures, vec3( uv, one.x ), log2( max( 1e-6, ( soft + wide ) * ${SIDE}.0 ) ) ).rgb;
  }
  #endif
  else {
    vec2 m = q[ 1 ].xy;
    vec2 m2 = q[ 1 ].zw;
    vec2 m3 = q[ 2 ].xy;
    float near = patternTile( one, ( at + m ) * k, wide * k );
    vec2 turned = vec2( at.x * second.x - at.y * second.y, at.y * second.x + at.x * second.y );
    if ( kind == 6 ) {
      float far = patternTile( one, ( turned + m2 ) * k + vec2( 0.37, 0.61 ), ( wide + 0.12 ) * larger * k );
      float crown = patternTile( two, ( at + m3 ) / r.x, wide / r.x );
      float thin = smoothstep( 0.2, 0.8, crown );
      near = 1.0 - exp( - 1.9 * ( near * ( 0.3 + 0.9 * thin ) + 0.55 * far * thin * thin ) );
    } else if ( kind == 7 ) {
      float far = patternTile( one, ( turned + vec2( - 0.6, 0.7 ) * m ) * k + vec2( 0.43, 0.19 ), ( wide + 0.07 ) * larger * k );
      near *= 0.35 + 0.65 * far;
    } else if ( kind == 8 ) {
      vec2 drifted = at + m;
      vec2 other = vec2( drifted.x * second.x - drifted.y * second.y, drifted.y * second.x + drifted.x * second.y );
      float far = patternTile( one, other * k + vec2( 0.3, 0.7 ), wide * larger * k );
      float edge = 0.02 + 0.22 * soft;
      near = 1.0 - 0.86 * smoothstep( 0.54 - edge, 0.54 + edge, 0.56 * near + 0.44 * far );
    } else if ( kind == 9 )
      near = 0.62 * near + 0.38 * patternTile( one, turned * k + vec2( 0.41, 0.23 ), wide * larger * k );
    through = vec3( near );
  }
  return 1.0 + ( through - 1.0 ) * strength;
}
vec3 litThrough( float slot ) {
  return slot < 0.5 ? vec3( 1.0 ) : throughPattern( int( slot - 0.5 ), patternPlace, patternGrain );
}
vec3 sunThrough( vec3 direction ) {
  for ( int n = 0; n < PATTERNS; n ++ ) {
    float code = patternFrames[ n ][ 3 ].w;
    if ( code > 0.5 && code < 15.5 && dot( direction, ( viewMatrix * vec4( patternFrames[ n ][ 2 ].xyz, 0.0 ) ).xyz ) > 0.999999 )
      return throughPattern( n, patternPlace, patternGrain );
  }
  return vec3( 1.0 );
}
`;

/** What stands before the fragment lighting: the place that is lit, and the metres a pixel covers there. */
const PLACE_GLSL = /* glsl */ `
patternPlace = ( vec4( - vViewPosition - viewMatrix[ 3 ].xyz, 0.0 ) * viewMatrix ).xyz;
patternGrain = sqrt( length( dFdx( vViewPosition ) ) * length( dFdy( vViewPosition ) ) );
`;

/** The fragment lighting of three.js with the patterns looked at; null when it no longer has these lines. */
export function patternedLights(chunk: string): string | null {
  let out = chunk;
  for (const [from, more] of [
    [
      'getPointLightInfo( pointLight, geometryPosition, directLight );',
      'directLight.color *= litThrough( floor( pointLights[ i ].decay / 512.0 ) );',
    ],
    [
      'getSpotLightInfo( spotLight, geometryPosition, directLight );',
      'directLight.color *= litThrough( floor( spotLights[ i ].decay / 512.0 ) );',
    ],
    [
      'getDirectionalLightInfo( directionalLight, directLight );',
      'directLight.color *= sunThrough( directLight.direction );',
    ],
    ['rectAreaLight = rectAreaLights[ i ];', 'rectAreaLight.color *= litThrough( rectPatterns[ i ] );'],
  ]) {
    if (!out.includes(from)) return null;
    out = out.replace(from, `${from}\n${more}`);
  }
  return PLACE_GLSL + out;
}

/** What a program that looks at patterns declares, and its uniforms. */
export function patternProgram(uniforms: Record<string, THREE.IUniform>): string {
  Object.assign(uniforms, {
    patternFrames: frames,
    patternNumbers: numbers,
    patternMore: more,
    patternTiles: tiles,
    rectPatterns,
    ...(pictured && { patternPictures: pictures }),
  });
  return `${pictured ? '#define PATTERN_PICTURES\n' : ''}${PATTERN_GLSL}`;
}

/** What programs look at: '' no pattern, else whether there are pictures among them. */
export const patternKey = (): string => (patterned ? (pictured ? '|patterns+' : '|patterns') : '');

/** Layers of a texture that are given to things and kept for them as long as there is room. */
class Layers<T extends object> {
  private readonly held: (T | null)[] = [];
  private readonly used: number[] = [];
  private round = 0;

  constructor(
    private readonly target: { value: THREE.DataArrayTexture | null },
    private readonly make: (data: Uint16Array | Uint8Array | null, depth: number) => THREE.DataArrayTexture,
    private readonly write: (thing: T, data: Uint16Array | Uint8Array, at: number) => void,
    private readonly perLayer: number,
  ) {}

  /** The layers of `wanted`, written where they were not yet. */
  take(wanted: ReadonlySet<T>): Map<T, number> {
    this.round++;
    const out = new Map<T, number>();
    this.held.forEach((t, i) => {
      if (!t || !wanted.has(t)) return;
      out.set(t, i);
      this.used[i] = this.round;
    });
    const fresh = [...wanted].filter((t) => !out.has(t));
    if (!fresh.length) return out;
    const free = this.held.map((_, i) => i).filter((i) => this.used[i] !== this.round);
    free.sort((a, b) => this.used[a] - this.used[b]);
    if (free.length < fresh.length || !this.target.value) {
      let depth = Math.max(4, this.held.length);
      while (depth < wanted.size) depth *= 2;
      const old = this.target.value;
      const next = this.make(old ? (old.image.data as Uint16Array) : null, depth);
      old?.dispose();
      this.target.value = next;
      for (let i = this.held.length; i < depth; i++) {
        this.held[i] = null;
        this.used[i] = 0;
        free.push(i);
      }
    }
    const texture = this.target.value!;
    const data = texture.image.data as Uint16Array | Uint8Array;
    for (const t of fresh) {
      const i = free.shift()!;
      this.held[i] = t;
      this.used[i] = this.round;
      this.write(t, data, i * this.perLayer);
      // (a texture that is not on the GPU yet goes there whole)
      if (texture.userData.sent) texture.addLayerUpdate(i);
      out.set(t, i);
    }
    texture.needsUpdate = true;
    return out;
  }

  dispose(): void {
    this.target.value?.dispose();
    this.target.value = null;
    this.held.length = this.used.length = 0;
  }
}

function layered(
  data: Uint16Array | Uint8Array,
  depth: number,
  set: (t: THREE.DataArrayTexture) => void,
): THREE.DataArrayTexture {
  const t = new THREE.DataArrayTexture(data as Uint8Array<ArrayBuffer>, SIDE, SIDE, depth);
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  set(t);
  t.onUpdate = () => (t.userData.sent = true);
  return t;
}

const tileLayers = new Layers<PatternTile>(
  tiles,
  (old, depth) => {
    const data = new Uint16Array(SIDE * SIDE * depth);
    if (old) data.set(old as Uint16Array);
    return layered(data, depth, (t) => {
      t.format = THREE.RedFormat;
      t.type = THREE.HalfFloatType;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
    });
  },
  (tile, data, at) => {
    const n = tile.size;
    const from = tile.levels[0];
    const row = new Uint16Array(SIDE);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) row[x] = THREE.DataUtils.toHalfFloat(from[y * n + x]);
      for (let x = n; x < SIDE; x += n) row.copyWithin(x, 0, n);
      for (let again = y; again < SIDE; again += n) (data as Uint16Array).set(row, at + again * SIDE);
    }
  },
  SIDE * SIDE,
);

/** Linear light → the byte a picture stores for it. */
const srgbByte = (v: number): number =>
  Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055));

const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** An image as a lamp throws it: SIDE × SIDE, dark where it is see-through, its first row on top. */
export interface ThrownPicture {
  rgba: Uint8Array;
  width: number;
  height: number;
}

const pictureLayers = new Layers<PatternTile | ThrownPicture>(
  pictures,
  (old, depth) => {
    const data = new Uint8Array(SIDE * SIDE * 4 * depth);
    if (old) data.set(old as Uint8Array);
    return layered(data, depth, (t) => {
      t.format = THREE.RGBAFormat;
      t.type = THREE.UnsignedByteType;
      t.colorSpace = THREE.SRGBColorSpace;
    });
  },
  (shown, data, at) => {
    if ('rgba' in shown) return data.set(shown.rgba, at);
    // (a church window is drawn as large as a layer)
    const from = shown.levels[0];
    for (let i = 0; i < SIDE * SIDE; i++) {
      for (let c = 0; c < 3; c++) data[at + i * 4 + c] = srgbByte(from[i * 3 + c]);
      data[at + i * 4 + 3] = 255;
    }
  },
  SIDE * SIDE * 4,
);

/** Byte of a colour that shines through `a` / 255 of what it is: [a × 256 + byte]. */
let weakened: Uint8Array | null = null;
function weakenedBytes(): Uint8Array {
  if (!weakened) {
    weakened = new Uint8Array(65536);
    for (let a = 0; a < 256; a++)
      for (let v = 0; v < 256; v++) weakened[a * 256 + v] = srgbByte((linear(v / 255) * a) / 255);
  }
  return weakened;
}

const thrown = new WeakMap<object, ThrownPicture>();

/** An image the browser has decoded upside down (materials.ts TextureCache), ready to be thrown. */
export function thrownPicture(
  image: CanvasImageSource & { width: number; height: number },
): ThrownPicture | null {
  const had = thrown.get(image);
  if (had) return had;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIDE;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) return null;
  c.imageSmoothingQuality = 'high';
  c.setTransform(1, 0, 0, -1, 0, SIDE);
  c.drawImage(image, 0, 0, SIDE, SIDE);
  const rgba = Uint8Array.from(c.getImageData(0, 0, SIDE, SIDE).data);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 255) continue;
    const byte = weakenedBytes();
    for (let k = 0; k < 3; k++) rgba[i + k] = byte[a * 256 + rgba[i + k]];
    rgba[i + 3] = 255;
  }
  const p = { rgba, width: image.width, height: image.height };
  thrown.set(image, p);
  return p;
}

/** As much of a picture as core asks for to lay it: its shape. */
const shapeOf = (p: ThrownPicture): MipTexture => ({
  use: 'colour',
  levels: [{ width: p.width, height: p.height, data: new Uint8ClampedArray(0), pixels: new Uint32Array(0) }],
  table: new Float32Array(256),
  weighted: false,
});

/** The numbers of one pattern, as the programs read them. */
function write(i: number, p: LampPattern, layers: readonly number[]): void {
  const picture = p.picture?.levels[0];
  const [f, n, m] = [frames.value, numbers.value, more.value];
  f.set([...p.x, p.scale, ...p.y, p.strength, ...p.z], i * 16);
  // (a church window is soft in its tile, a picture is softened where it falls)
  f[i * 16 + 11] = p.kind === 'IMAGE' ? p.soft * 0.5 : p.kind === 'GLASS' ? 0 : p.soft;
  f.set([...p.o, KINDS[p.kind] + 16 * WAYS[p.way]], i * 16 + 12);
  n.fill(0, i * 16, (i + 1) * 16);
  n.set([p.cos, p.sin, p.turn, p.tiles.length ? 1 / p.tiles[0].pieces : 1], i * 16);
  n.set(p.moved.slice(0, 6), i * 16 + 4);
  n.set(p.second, i * 16 + 10);
  n.set(layers, i * 16 + 12);
  m.set(
    [p.crown, picture ? picture.width / picture.height : 1, p.tiles[0]?.size ?? 1, p.tiles[1]?.size ?? 1],
    i * 4,
  );
}

export interface LampPatterns {
  /** Number of a lamp's pattern (1 …), 0 for none. */
  slot(id: string): number;
  any: boolean;
  /** Programs look at other things than before: the materials have to be built anew. */
  rebuild: boolean;
}

/**
 * Reads the patterns of an evaluated scene and tells the programs. `picture` gives an image once it is
 * decoded, `coarse` is for a view that plays, `shown` false for a shading without lamps.
 */
export function syncPatterns(
  ev: Pick<EvaluatedScene, 'objects' | 'world'>,
  o: {
    shown: boolean;
    coarse: boolean;
    sun: readonly number[] | null;
    picture: (image: string) => ThrownPicture | null;
  },
): LampPatterns {
  const made: LampPattern[] = [];
  const slots = new Map<string, number>();
  const images = new Map<MipTexture, ThrownPicture>();
  const picture = (image: string): MipTexture | null => {
    const p = o.picture(image);
    if (!p) return null;
    const shape = shapeOf(p);
    images.set(shape, p);
    return shape;
  };
  if (o.shown) {
    const sun = o.sun && sunPattern(ev.world, o.sun, picture, o.coarse);
    if (sun) made.push(sun);
    for (const { id, light, visible, worldMatrix } of ev.objects) {
      if (!light?.pattern || !visible || made.length >= MOST_PATTERNS) continue;
      const p = lampPattern(light, worldMatrix, picture, o.coarse);
      if (p) slots.set(id, made.push(p));
    }
  }
  const single = (p: LampPattern) => p.kind === 'GLASS' || p.kind === 'IMAGE';
  const shownBy = (p: LampPattern) => (p.picture ? images.get(p.picture)! : p.tiles[0]);
  const plain = new Set(made.filter((p) => !single(p)).flatMap((p) => p.tiles));
  const colours = new Set(made.filter(single).map(shownBy));
  const at = plain.size ? tileLayers.take(plain) : new Map<PatternTile, number>();
  const inColour = colours.size ? pictureLayers.take(colours) : new Map<object, number>();
  for (let i = 0; i < MOST_PATTERNS; i++) {
    const p = made[i];
    if (p) write(i, p, single(p) ? [inColour.get(shownBy(p))!] : p.tiles.map((t) => at.get(t)!));
    else frames.value.fill(0, i * 16, (i + 1) * 16);
  }
  // (a sampler that is declared needs a texture of its kind)
  if (made.length && !tiles.value) tileLayers.take(new Set([EMPTY]));
  const before = patternKey();
  patterned = made.length > 0;
  pictured = colours.size > 0;
  return { slot: (id) => slots.get(id) ?? 0, any: patterned, rebuild: patternKey() !== before };
}

const EMPTY: PatternTile = { size: 1, channels: 1, pieces: 1, levels: [new Float32Array([1])] };

/** Tells the programs the patterns of the area lamps, in the order three.js finds them in the scene. */
export function listRectPatterns(scene: THREE.Object3D, slot: (light: THREE.Light) => number): void {
  let i = 0;
  scene.traverseVisible((l) => {
    if (l instanceof THREE.RectAreaLight && i < rectPatterns.value.length) rectPatterns.value[i++] = slot(l);
  });
}

/** Frees what lies on the GPU for patterns. */
export function disposePatterns(): void {
  tileLayers.dispose();
  pictureLayers.dispose();
}
