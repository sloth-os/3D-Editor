import type { Vec3 } from '../math/types';
import type { ThrownParams } from './water/thrown';
import type { EmitterPatch, EmitterSettings } from './settings';

/*
 * The effects a film maker asks for by name: each a set of emitters that belong together (the tongues of
 * a fire, its smoke and its sparks), the light they give and the things they throw about. A preset is
 * written for its natural size and for full intensity 1; `scale` is the size of the object that carries
 * it (lengths × s, times × √s, fx/settings.ts), so nothing here depends on it but the frames of bursts.
 *
 * Whatever rises does so by buoyancy (negative gravity against drag), not by its start velocity, so that
 * a torch held aslant still burns upwards.
 */

/** ONCE: happens at a frame. ON: runs from a frame on, or always. AROUND: fills the air, wherever a camera is. */
export type EffectKind = 'ONCE' | 'ON' | 'AROUND';

/** What a preset is built from. */
export interface PresetInput {
  /** Frame at which it starts (ONCE: at which it happens); null: it has always been running. */
  frame: number | null;
  /** Frames it goes on for, null: without an end (ONCE: not used). */
  length: number | null;
  fps: number;
  /** Factor on its times (√scale), for the frames of what comes later than its start. */
  slow: number;
  /** 0.1 … 5: how much of it there is. */
  intensity: number;
  color: Vec3 | null;
  /** Width and depth (m) for presets with `area`. */
  area: [number, number];
  /** Height of the place it stands at (world z). */
  ground: number;
}

/** The light an effect gives. */
export interface EffectLight {
  color: Vec3;
  /** Watts at scale 1 (a larger effect gives scale² as many). */
  watts: number;
  /** Where it hangs, in the effect's own axes. */
  at: Vec3;
  /** Radius of its source (m). */
  radius: number;
  /** Flickers by about this share of its strength, with a change every so many seconds. */
  flicker?: { share: number; seconds: number };
  /** ONCE: its strength over time, [seconds, share of `watts`] each. */
  flash?: [number, number][];
  /** The flash comes again after this many seconds, for ever. */
  every?: number;
}

export interface EffectBuild {
  emitters: Record<string, EmitterPatch>;
  light?: EffectLight;
  /** Pieces of stone the emitters with `objects: [DEBRIS]` throw about, in this colour. */
  debris?: Vec3;
  /** Water in the air as a mesh (fx/water/thrown.ts), in this colour. */
  water?: { params: Partial<ThrownParams>; color: Vec3 };
}

export interface EffectPreset {
  label: string;
  description: string;
  kind: EffectKind;
  /** Size at scale 1 in words. */
  size: string;
  /** ONCE: seconds until nothing of it is left. */
  seconds?: number;
  /** Width and depth it covers unless told otherwise; absent: `area` changes nothing. */
  area?: [number, number];
  /** Where on an object it is attached: on top of it, or at its origin. */
  anchor: 'TOP' | 'ORIGIN';
  /** Which way its own Z axis points unless told otherwise; absent: up. */
  direction?: Vec3;
  /** The emitters that `surface` spreads over an object's surface. */
  surface?: readonly string[];
  build(p: PresetInput): EffectBuild;
}

/** Stands for the effect's own pieces of stone in `objects`. */
export const DEBRIS = '#debris';

const G = 9.81;
/** Gravity (share) at which something with `drag` rises (> 0) or sinks at `v` m/s in the end. */
const rise = (v: number, drag: number) => -(v * drag) / G;
const deg = (a: number) => (a * Math.PI) / 180;

const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const times = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
/** Water in the air, a little blue from the sky in it. */
const CLEAR_WATER: Vec3 = [0.72, 0.88, 0.95];
const WHITE: Vec3 = [1, 1, 1];
/** A colour as bright as it can be. */
const full = (c: Vec3): Vec3 => {
  const m = Math.max(c[0], c[1], c[2]);
  return m > 0 ? times(c, 1 / m) : [1, 1, 1];
};
/** Colours of heat of a fire of colour `c`, null: the usual orange (the emitters' default). */
const heat = (c: Vec3 | null): Pick<EmitterPatch, 'heat_colors'> => {
  if (!c) return {};
  const f = full(c);
  return {
    heat_colors: [
      times(f, 0.12),
      times(f, 0.4),
      times(f, 0.85),
      times(mix(f, WHITE, 0.25), 1.15),
      times(mix(f, WHITE, 0.7), 1.5),
    ],
  };
};
const FIRE_LIGHT: Vec3 = [1, 0.42, 0.12];
const sparkColours = (c: Vec3 | null): Vec3[] =>
  c
    ? [mix(full(c), WHITE, 0.25), full(c), times(full(c), 0.5)]
    : [
        [1, 0.45, 0.08],
        [1, 0.25, 0.02],
        [0.8, 0.08, 0.01],
      ];

/** When emitters that go on begin and end. */
const span = (p: PresetInput): Pick<EmitterPatch, 'frame_start' | 'frame_end'> => ({
  frame_start: p.frame,
  frame_end: p.frame !== null && p.length !== null ? p.frame + p.length : null,
});
/** One burst, `seconds` after the start. */
const burst = (p: PresetInput, count: number, seconds = 0): EmitterPatch['bursts'] => [
  {
    frame: (p.frame ?? 1) + seconds * p.fps * p.slow,
    count: Math.max(1, Math.round(count)),
    repeat: 1,
    every: 24,
  },
];
/** More of it is also a little larger: a size factor for an intensity. */
const more = (p: PresetInput, power = 0.25) => Math.pow(p.intensity, power);

/** Tongues of fire over a disc or box of half size (rx, ry), `tall` metres high. */
function flames(p: PresetInput, tall: number, rx: number, ry: number, rate: number): EmitterPatch {
  const k = tall / 1.1;
  const t = Math.sqrt(k);
  return {
    ...span(p),
    ...heat(p.color),
    rate: rate * Math.sqrt(p.intensity),
    lifetime: 0.95 * t,
    lifetime_random: 0.5,
    emit_from: 'DISC',
    extent: [rx, ry, 0.02 * k],
    velocity: [0, 0, 0.35 * t],
    spread: 0.3,
    speed_random: 0.6,
    inherit_velocity: 0.35,
    drag: 3 / t,
    gravity: rise(1.35 * t, 3 / t),
    turbulence: 0.35 * t,
    turbulence_size: 0.4 * k,
    turbulence_speed: 1.2 / t,
    shape: 'FLAME',
    size: 0.17 * k * more(p),
    size_random: 0.45,
    size_over_life: [0.65, 1, 0.7, 0.35, 0.12],
    aspect: 2.3,
    ragged: 0.75,
    opacity_over_life: [0, 1, 1, 0.8, 0],
    heat_over_life: [0.95, 0.9, 0.68, 0.4],
    emission: 2,
    lit: 0,
    softness: 0.08 * k,
    spin: 0.4 / t,
  };
}

/** A column of smoke that rises at `up` m/s, puffs `size` metres in radius when grown. */
function smoke(p: PresetInput, up: number, size: number, rate: number, life: number, c: Vec3): EmitterPatch {
  return {
    ...span(p),
    rate: rate * Math.sqrt(p.intensity),
    lifetime: life,
    lifetime_random: 0.25,
    velocity: [0, 0, up],
    spread: 0.2,
    drag: 0.8,
    gravity: rise(up, 0.8),
    turbulence: up * 0.22,
    turbulence_size: size * 3,
    turbulence_speed: 0.35,
    shape: 'SMOKE',
    size: size * more(p),
    size_over_life: [0.28, 0.55, 0.8, 1, 1.15],
    colors: [p.color ?? c],
    color_random: 0.25,
    opacity_over_life: [0, 1, 0.85, 0.5, 0.2, 0],
    ragged: 0.8,
    softness: size * 0.6,
    spin: 0.35,
  };
}

/** Glowing bits that fly up out of a fire. */
function embers(p: PresetInput, rate: number, up: number, r: number, size = 0.006): EmitterPatch {
  return {
    ...span(p),
    rate: rate * p.intensity,
    lifetime: 2.2,
    lifetime_random: 0.6,
    emit_from: 'DISC',
    extent: [r, r, 0.02],
    velocity: [0, 0, up],
    spread: 0.35,
    speed_random: 0.6,
    drag: 0.8,
    gravity: rise(up * 0.55, 0.8),
    turbulence: 0.5,
    turbulence_size: 0.6,
    turbulence_speed: 0.8,
    shape: 'SPARK',
    size,
    stretch: 0.03,
    colors: sparkColours(p.color).slice(1),
    opacity_over_life: [1, 1, 0.6, 0],
    emission: 6,
    lit: 0,
    blend: 'ADD',
    softness: 0.02,
  };
}

/** What all presets AROUND the viewer share. */
const around = (p: PresetInput, extent: Vec3, count: number): EmitterPatch => ({
  ...span(p),
  emit_from: 'VIEW',
  extent,
  count: Math.round(count * p.intensity),
  lifetime: 0,
  opacity_over_life: [1],
});

/** A puff of dust thrown outwards along the ground. */
const dust = (
  p: PresetInput,
  count: number,
  r: number,
  speed: number,
  size: number,
  life: number,
): EmitterPatch => ({
  bursts: burst(p, count),
  lifetime: life,
  lifetime_random: 0.35,
  emit_from: 'DISC',
  extent: [r, r, size * 0.3],
  offset: [0, 0, size * 0.35],
  fill: 0.6,
  velocity: [0, 0, speed * 0.22],
  spread: 0.5,
  speed,
  speed_random: 0.55,
  drag: 5,
  gravity: rise(0.1, 5),
  turbulence: 0.12,
  turbulence_size: size * 4,
  shape: 'SMOKE',
  size: size * more(p),
  size_over_life: [0.35, 0.8, 1, 1.15],
  colors: [p.color ?? [0.56, 0.46, 0.34]],
  color_random: 0.15,
  opacity: 0.6,
  opacity_over_life: [0.7, 1, 0.55, 0.2, 0],
  ragged: 0.75,
  softness: size * 0.8,
  spin: 0.8,
});

const AUTUMN: Vec3[] = [
  [0.62, 0.16, 0.02],
  [0.75, 0.32, 0.03],
  [0.5, 0.07, 0.02],
  [0.66, 0.45, 0.06],
  [0.33, 0.15, 0.04],
];
const PARTY: Vec3[] = [
  [0.95, 0.09, 0.12],
  [0.98, 0.62, 0.04],
  [0.08, 0.45, 0.95],
  [0.1, 0.72, 0.25],
  [0.8, 0.12, 0.72],
  [0.95, 0.95, 0.9],
];
/** Shades of a colour, or the usual ones. */
const shades = (c: Vec3 | null, usual: Vec3[]): Vec3[] =>
  c ? [c, times(c, 0.7), mix(c, WHITE, 0.25), times(c, 0.85)] : usual;

const DEFS = {
  // ------------------------------------------------------------------ fire
  campfire: {
    label: 'Campfire',
    description:
      'A fire of about a metre with thin smoke, flying sparks and a flickering light. Lay logs under it.',
    kind: 'ON',
    size: 'flames 1.1 m high, 0.5 m wide; smoke to 4 m',
    anchor: 'TOP',
    surface: ['Flames'],
    build: (p) => ({
      emitters: {
        Flames: { ...flames(p, 1.1, 0.24, 0.24, 62), pull: 1.3 },
        Smoke: {
          ...smoke(p, 0.8, 0.36, 12, 3.6, [0.12, 0.11, 0.1]),
          emit_from: 'DISC',
          extent: [0.15, 0.15, 0.02],
          offset: [0, 0, 0.95],
          opacity: 0.12,
        },
        Sparks: embers(p, 10, 1.6, 0.18),
      },
      light: {
        color: p.color ?? FIRE_LIGHT,
        watts: 60,
        at: [0, 0, 0.6],
        radius: 0.25,
        flicker: { share: 0.3, seconds: 0.11 },
      },
    }),
  },
  fire: {
    label: 'Fire',
    description:
      'Flames over an area (`area`), or all over an object (`surface`): a burning roof, a line of fire, a wreck.',
    kind: 'ON',
    size: 'flames 1.6 m high; smoke to 7 m',
    area: [1.5, 1.5],
    anchor: 'ORIGIN',
    surface: ['Flames', 'Smoke', 'Sparks'],
    build: (p) => {
      const [w, d] = p.area;
      const m2 = Math.max(0.2, w * d);
      const f = flames(p, 1.6, w / 2, d / 2, Math.min(2500, 34 * Math.max(1, m2)));
      const s = smoke(p, 1.4, 0.75, Math.min(120, 7 + 2.6 * m2), 4.5, [0.05, 0.045, 0.04]);
      return {
        emitters: {
          Flames: { ...f, emit_from: 'BOX' },
          Smoke: {
            ...s,
            emit_from: 'BOX',
            extent: [w * 0.45, d * 0.45, 0.05],
            offset: [0, 0, 1.1],
            opacity: 0.3,
          },
          Sparks: {
            ...embers(p, Math.min(400, 9 * m2 + 5), 2.4, 1, 0.008),
            emit_from: 'BOX',
            extent: [w / 2, d / 2, 0.05],
          },
        },
        light: {
          color: p.color ?? FIRE_LIGHT,
          watts: 110 * Math.min(12, Math.max(1, Math.sqrt(m2))),
          at: [0, 0, 1],
          radius: Math.max(0.3, Math.sqrt(m2) / 3),
          flicker: { share: 0.25, seconds: 0.14 },
        },
      };
    },
  },
  torch: {
    label: 'Torch',
    description:
      'The flame at the end of a torch; it trails behind when the torch moves. Attach it with `object` or `bone`.',
    kind: 'ON',
    size: 'flame 0.4 m high',
    anchor: 'TOP',
    build: (p) => ({
      emitters: {
        Flames: { ...flames(p, 0.42, 0.045, 0.045, 95), pull: 1.5, inherit_velocity: 0.8 },
        Smoke: { ...smoke(p, 0.7, 0.13, 10, 1.6, [0.08, 0.07, 0.06]), offset: [0, 0, 0.3], opacity: 0.1 },
        Sparks: embers(p, 4, 0.9, 0.04, 0.003),
      },
      light: {
        color: p.color ?? FIRE_LIGHT,
        watts: 28,
        at: [0, 0, 0.22],
        radius: 0.08,
        flicker: { share: 0.3, seconds: 0.09 },
      },
    }),
  },
  candle: {
    label: 'Candle flame',
    description: 'A small steady flame with a warm light. Put it on the wick (`object` with anchor TOP).',
    kind: 'ON',
    size: 'flame 4 cm high',
    anchor: 'TOP',
    build: (p) => ({
      emitters: {
        // a few tongues that ride on the wick and hardly move
        Flame: {
          ...span(p),
          ...heat(p.color),
          rate: 26,
          lifetime: 0.3,
          lifetime_random: 0.2,
          follow: true,
          offset: [0, 0, 0.004],
          velocity: [0, 0, 0.012],
          turbulence: 0.006,
          turbulence_size: 0.03,
          turbulence_speed: 1.5,
          shape: 'FLAME',
          size: 0.0072 * more(p),
          size_random: 0.15,
          size_over_life: [0.9, 1, 0.9],
          aspect: 3.1,
          ragged: 0.12,
          opacity_over_life: [0, 1, 1, 0],
          heat_over_life: [0.62],
          emission: 2.4,
          lit: 0,
          softness: 0.002,
        },
      },
      light: {
        color: p.color ?? [1, 0.5, 0.18],
        watts: 1.3,
        at: [0, 0, 0.075],
        radius: 0.02,
        flicker: { share: 0.12, seconds: 0.22 },
      },
    }),
  },
  thruster: {
    label: 'Thruster',
    description:
      'A jet of flame with a trail of smoke: rockets, jet packs. It shoots along `direction` (down by itself).',
    kind: 'ON',
    size: 'jet 1.5 m long, 0.3 m wide',
    anchor: 'ORIGIN',
    direction: [0, 0, -1],
    build: (p) => ({
      emitters: {
        Jet: {
          ...span(p),
          ...heat(p.color),
          rate: 190,
          lifetime: 0.2,
          lifetime_random: 0.35,
          follow: true,
          emit_from: 'DISC',
          extent: [0.05, 0.05, 0.01],
          velocity: [0, 0, 8],
          spread: 0.05,
          shape: 'FLAME',
          size: 0.13 * more(p),
          size_over_life: [0.7, 1, 0.8, 0.3],
          aspect: 2.6,
          ragged: 0.5,
          opacity_over_life: [0.9, 1, 0.8, 0],
          heat_over_life: [1, 0.85, 0.5, 0.2],
          emission: 3.2,
          lit: 0,
          softness: 0.1,
        },
        Smoke: {
          ...smoke(p, 0.1, 0.55, 46, 3.2, [0.6, 0.58, 0.56]),
          offset: [0, 0, 1.1],
          velocity: [0, 0, 5],
          drag: 2.4,
          gravity: rise(0.25, 2.4),
          opacity: 0.32,
        },
        Sparks: { ...embers(p, 40, 7, 0.05), gravity: 0.15, lifetime: 0.7, spread: 0.12 },
      },
      light: {
        color: p.color ?? [1, 0.5, 0.2],
        watts: 160,
        at: [0, 0, 0.5],
        radius: 0.2,
        flicker: { share: 0.25, seconds: 0.06 },
      },
    }),
  },
  sparks: {
    label: 'Sparks',
    description:
      'A spray of sparks that bounce: a grinder, a broken cable, two swords. `length` 3 makes one shower.',
    kind: 'ON',
    size: 'spray of 1.5 m',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Sparks: {
          ...span(p),
          rate: 420 * p.intensity,
          lifetime: 1,
          lifetime_random: 0.7,
          velocity: [0, 0, 5],
          spread: deg(48),
          speed_random: 0.75,
          gravity: 1,
          drag: 0.6,
          collide: 'SCENE',
          bounce: 0.35,
          friction: 0.25,
          shape: 'SPARK',
          size: 0.0045,
          stretch: 0.032,
          colors: p.color
            ? sparkColours(p.color)
            : [
                [1, 0.72, 0.3],
                [1, 0.4, 0.06],
                [1, 0.16, 0.01],
              ],
          opacity_over_life: [1, 1, 0.8, 0],
          emission: 9,
          lit: 0,
          blend: 'ADD',
          softness: 0.01,
        },
        Glow: {
          ...span(p),
          rate: 24,
          lifetime: 0.12,
          follow: true,
          size: 0.11,
          size_random: 0.6,
          colors: [p.color ? full(p.color) : [1, 0.62, 0.25]],
          opacity: 0.8,
          opacity_over_life: [1, 0],
          emission: 5,
          lit: 0,
          blend: 'ADD',
        },
      },
      light: {
        color: p.color ?? [1, 0.6, 0.25],
        watts: 40,
        at: [0, 0, 0.1],
        radius: 0.05,
        flicker: { share: 0.9, seconds: 0.05 },
      },
    }),
  },
  explosion: {
    label: 'Explosion',
    description:
      'Flash, fireball, dark smoke, sparks, flying debris with trails of smoke, a ring of dust on the ground and a ' +
      'flash of light.',
    kind: 'ONCE',
    size: 'fireball 3 m high; debris to 10 m; smoke to 7 m',
    seconds: 7.2,
    anchor: 'ORIGIN',
    build: (p) => {
      const n = p.intensity;
      const big = more(p, 0.33);
      return {
        debris: [0.09, 0.075, 0.06],
        emitters: {
          Flash: {
            bursts: burst(p, 1),
            lifetime: 0.16,
            lifetime_random: 0,
            offset: [0, 0, 0.9],
            size: 5.5 * big,
            size_random: 0,
            size_over_life: [0.55, 1, 1.1],
            colors: [p.color ? mix(full(p.color), WHITE, 0.6) : [1, 0.8, 0.5]],
            opacity: 0.9,
            opacity_over_life: [1, 0.5, 0],
            emission: 3,
            lit: 0,
            blend: 'ADD',
            softness: 1,
          },
          Fireball: {
            ...heat(p.color),
            bursts: burst(p, 60 * Math.sqrt(n)),
            lifetime: 1.15,
            lifetime_random: 0.45,
            emit_from: 'SPHERE',
            extent: [0.3, 0.3, 0.25],
            offset: [0, 0, 0.5],
            velocity: [0, 0, 3.4],
            spread: 0.4,
            speed: 6.5 * big,
            speed_random: 0.75,
            drag: 4,
            gravity: rise(1.1, 4),
            turbulence: 0.35,
            turbulence_size: 1.2,
            shape: 'SMOKE',
            size: 0.95 * big,
            size_random: 0.5,
            size_over_life: [0.35, 0.8, 1, 1.12],
            colors: [
              [0.03, 0.025, 0.02],
              [0.045, 0.04, 0.035],
            ],
            opacity: 0.92,
            opacity_over_life: [1, 1, 0.9, 0.5, 0],
            ragged: 0.85,
            heat_over_life: [1.35, 1.12, 0.86, 0.55, 0.25, 0],
            emission: 3,
            softness: 0.6,
            spin: 1,
          },
          Smoke: {
            bursts: burst(p, 46 * Math.sqrt(n), 0.1),
            lifetime: 4.6,
            lifetime_random: 0.4,
            emit_from: 'SPHERE',
            extent: [0.9, 0.9, 0.7],
            offset: [0, 0, 1.1],
            velocity: [0, 0, 2.6],
            spread: 0.6,
            speed: 2.6 * big,
            speed_random: 0.7,
            drag: 1.7,
            gravity: rise(0.75, 1.7),
            turbulence: 0.35,
            turbulence_size: 2.2,
            shape: 'SMOKE',
            size: 1.35 * big,
            size_random: 0.45,
            size_over_life: [0.4, 0.75, 1, 1.15, 1.3],
            colors: [
              [0.05, 0.043, 0.037],
              [0.12, 0.11, 0.1],
            ],
            color_random: 0.3,
            opacity: 0.6,
            opacity_over_life: [0, 0.8, 1, 0.7, 0.35, 0],
            ragged: 0.85,
            softness: 0.8,
            spin: 0.35,
          },
          Sparks: {
            bursts: burst(p, 190 * n),
            lifetime: 1.7,
            lifetime_random: 0.6,
            offset: [0, 0, 0.4],
            emit_from: 'SPHERE',
            extent: [0.2, 0.2, 0.2],
            velocity: [0, 0, 5],
            spread: 0.6,
            speed: 11,
            speed_random: 0.7,
            gravity: 0.8,
            drag: 0.9,
            collide: 'SCENE',
            shape: 'SPARK',
            size: 0.014,
            stretch: 0.032,
            colors: sparkColours(p.color),
            opacity_over_life: [1, 1, 0.7, 0],
            emission: 9,
            lit: 0,
            blend: 'ADD',
            softness: 0.02,
          },
          Debris: {
            bursts: burst(p, 26 * n),
            lifetime: 6,
            lifetime_random: 0.1,
            offset: [0, 0, 0.3],
            emit_from: 'SPHERE',
            extent: [0.25, 0.25, 0.1],
            velocity: [0, 0, 5.5],
            spread: 0.7,
            speed: 5.5,
            speed_random: 0.6,
            gravity: 1,
            collide: 'SCENE',
            bounce: 0.3,
            friction: 0.45,
            draw: 'OBJECTS',
            objects: [DEBRIS],
            size: 1,
            size_random: 0.75,
            size_over_life: [1, 1, 1, 1, 1, 1, 1, 0],
            tumble: 9,
          },
          Trails: {
            source: { system: 'Debris', on: 'TRAIL', count: 1 },
            rate: 30,
            lifetime: 1.3,
            turbulence: 0.15,
            shape: 'SMOKE',
            size: 0.19,
            size_over_life: [0.4, 0.8, 1, 1.2],
            colors: [[0.13, 0.115, 0.1]],
            opacity: 0.22,
            opacity_over_life: [0.5, 1, 0.5, 0.2, 0],
            ragged: 0.7,
            softness: 0.2,
          },
          Dust: {
            ...dust({ ...p, color: null }, 34 * Math.sqrt(n), 0.8, 13 * big, 0.95, 2.4),
            opacity: 0.34,
          },
          Ring: {
            bursts: burst(p, 1),
            lifetime: 0.45,
            lifetime_random: 0,
            offset: [0, 0, 0.06],
            shape: 'RING',
            flat: true,
            size: 6.5 * big,
            size_random: 0,
            size_over_life: [0.1, 0.55, 0.82, 1],
            colors: [[0.85, 0.75, 0.6]],
            opacity: 0.35,
            opacity_over_life: [1, 0.6, 0],
            softness: 0.05,
          },
        },
        light: {
          color: p.color ?? [1, 0.55, 0.2],
          watts: 5200 * Math.min(3, n),
          at: [0, 0, 1.6],
          radius: 0.8,
          flash: [
            [-0.05, 0],
            [0.02, 1],
            [0.12, 0.6],
            [0.4, 0.22],
            [0.9, 0.05],
            [1.4, 0],
          ],
        },
      };
    },
  },
  fireworks: {
    label: 'Fireworks',
    description:
      'Rockets that climb and burst into slowly falling stars, one after the other in three colours, each with its ' +
      'flash of light. Set `frame` and `length` or let them go on.',
    kind: 'ON',
    size: 'bursts 26 m up and 18 m wide: keep the camera 40 m away, or use scale',
    anchor: 'ORIGIN',
    build: (p) => {
      const first = p.frame ?? 1;
      const gap = Math.max(6, (0.85 * p.fps * p.slow) / Math.min(3, p.intensity));
      const climb = 1.35;
      const colours: [string, Vec3, Vec3][] = p.color
        ? [
            ['A', full(p.color), mix(full(p.color), WHITE, 0.5)],
            ['B', times(full(p.color), 0.8), full(p.color)],
            ['C', mix(full(p.color), WHITE, 0.45), full(p.color)],
          ]
        : [
            ['A', [1, 0.55, 0.12], [1, 0.85, 0.5]],
            ['B', [1, 0.08, 0.16], [1, 0.3, 0.75]],
            ['C', [0.1, 0.45, 1], [0.35, 1, 0.85]],
          ];
      const emitters: Record<string, EmitterPatch> = {};
      const round = p.length === null ? 9999 : Math.max(1, Math.ceil(p.length / (gap * 3)));
      colours.forEach(([name, c, bright], i) => {
        emitters[`Rockets ${name}`] = {
          bursts: [{ frame: first + i * gap, count: 1, repeat: round, every: gap * 3 }],
          lifetime: climb,
          lifetime_random: 0,
          emit_from: 'DISC',
          extent: [1.5, 1.5, 0],
          velocity: [0, 0, 26],
          spread: 0.2,
          speed_random: 0.14,
          gravity: 0.7,
          shape: 'SPARK',
          size: 0.07,
          colors: [[1, 0.75, 0.4]],
          opacity_over_life: [1, 1, 0.7],
          emission: 6,
          lit: 0,
          blend: 'ADD',
        };
        emitters[`Tails ${name}`] = {
          source: { system: `Rockets ${name}`, on: 'TRAIL', count: 1 },
          rate: 90,
          lifetime: 0.7,
          inherit_velocity: 0.06,
          velocity: [0, 0, 0.6],
          spread: 3.1,
          gravity: 0.2,
          drag: 1,
          shape: 'SPARK',
          size: 0.03,
          colors: [
            [1, 0.6, 0.2],
            [1, 0.2, 0.02],
          ],
          opacity_over_life: [0.9, 0.5, 0],
          emission: 3,
          lit: 0,
          blend: 'ADD',
        };
        emitters[`Stars ${name}`] = {
          source: {
            system: `Rockets ${name}`,
            on: 'DEATH',
            count: Math.round(240 * Math.min(4, p.intensity)),
          },
          lifetime: 2.3,
          lifetime_random: 0.35,
          emit_from: 'SPHERE',
          extent: [0.05, 0.05, 0.05],
          fill: 0,
          speed: i === 1 ? 14 : 17,
          speed_random: i === 2 ? 0.55 : 0.16,
          drag: 1.7,
          gravity: 0.32,
          shape: 'SPARK',
          size: 0.09,
          stretch: 0.2,
          colors: [mix(bright, WHITE, 0.3), c, c, times(c, 0.6)],
          opacity_over_life: [1, 1, 0.9, 0.6, 0],
          emission: 4,
          lit: 0,
          blend: 'ADD',
          twinkle: 0.5,
          twinkle_rate: 9,
        };
      });
      const between = (gap * 3) / p.fps / p.slow;
      return {
        emitters,
        light: {
          color: p.color ? full(p.color) : [1, 0.62, 0.5],
          watts: 30000,
          at: [0, 0, 27],
          radius: 3,
          flash: [0, 1, 2].flatMap((i): [number, number][] => {
            const t = climb + (i * between) / 3;
            return [
              [t - 0.04, i ? 0.02 : 0],
              [t + 0.04, 1],
              [t + 0.35, 0.35],
              [t + 0.8, 0.02],
            ];
          }),
          ...(p.length === null && { every: between }),
        },
      };
    },
  },
  // ------------------------------------------------------------------ smoke and steam
  chimney_smoke: {
    label: 'Chimney smoke',
    description: 'A soft column of smoke that bends with the `wind`.',
    kind: 'ON',
    size: 'column 6 m high, 1.5 m wide at its end',
    anchor: 'TOP',
    build: (p) => ({
      emitters: {
        Smoke: {
          ...smoke(p, 0.85, 0.85, 17, 7.5, [0.5, 0.49, 0.48]),
          emit_from: 'DISC',
          extent: [0.09, 0.09, 0.01],
          size_over_life: [0.16, 0.42, 0.68, 0.88, 1.05],
          opacity: 0.36,
        },
      },
    }),
  },
  cloud: {
    label: 'Cloud',
    description:
      'A white heap of cloud with a flat, darker base that slowly boils; it can be flown past and through, ' +
      'and drifts with keys on its location (scale 1: 10 m long; a real one 5 and more; intensity: how thick it is).',
    kind: 'ON',
    size: '10 m long, 6 m deep, 4 m high from its base',
    anchor: 'ORIGIN',
    build: (p) => {
      const puffs = (count: number, seconds: number): EmitterPatch => ({
        ...span(p),
        rate: (count / seconds) * p.intensity,
        lifetime: seconds,
        lifetime_random: 0.3,
        shape: 'SMOKE',
        follow: true,
        speed: 0.03,
        spin: 0.02,
        opacity_over_life: [0, 1, 1, 1, 0],
        color_random: 0.05,
        ragged: 0.75,
        softness: 1.2,
      });
      const c = p.color ?? ([0.97, 0.97, 0.98] as Vec3);
      return {
        emitters: {
          Base: {
            ...puffs(34, 40),
            emit_from: 'BOX',
            extent: [3.7, 1.9, 0.06],
            offset: [0, 0, 0.8],
            size: 1.05,
            // (the shade side takes the blue of the sky)
            colors: [[c[0] * 0.55, c[1] * 0.59, c[2] * 0.66]],
            opacity: 0.8,
          },
          Heap: {
            ...puffs(30, 34),
            emit_from: 'SPHERE',
            extent: [2.9, 1.5, 0.75],
            offset: [0.2, 0, 1.85],
            size: 1.35,
            colors: [c],
            opacity: 0.85,
          },
          Crown: {
            ...puffs(16, 30),
            emit_from: 'SPHERE',
            extent: [1.3, 0.9, 0.7],
            offset: [-0.6, 0, 2.7],
            size: 1.05,
            colors: [c],
            opacity: 0.85,
          },
        },
      };
    },
  },
  fog_bank: {
    label: 'Fog bank',
    description:
      'A wall of fog, thick enough to hide in: a ship comes out of it, a valley fills. `wind` tears it off to ' +
      'one side; keys on its location let it roll in (scale 3 and more for a landscape).',
    kind: 'ON',
    size: '12 m wide, 5 m deep, 3 m high',
    anchor: 'ORIGIN',
    build: (p) => {
      const wisps = (count: number, seconds: number): EmitterPatch => ({
        ...span(p),
        rate: (count / seconds) * p.intensity,
        lifetime: seconds,
        lifetime_random: 0.3,
        emit_from: 'BOX',
        follow: true,
        velocity: [0, 0, 0.02],
        // (so that a wind drives it)
        drag: 1,
        speed: 0.12,
        turbulence: 0.12,
        turbulence_size: 4,
        turbulence_speed: 0.2,
        shape: 'MIST',
        spin: 0.05,
        colors: [p.color ?? [0.82, 0.86, 0.91]],
        opacity_over_life: [0, 1, 1, 0],
        softness: 2.2,
      });
      return {
        emitters: {
          Low: {
            ...wisps(70, 16),
            extent: [5.2, 2, 0.35],
            offset: [0, 0, 0.7],
            size: 1.9,
            opacity: 0.42,
            ragged: 0.6,
          },
          Top: {
            ...wisps(34, 12),
            extent: [4.4, 1.5, 0.5],
            offset: [0, 0, 1.7],
            size: 1.5,
            opacity: 0.24,
            ragged: 0.9,
          },
        },
      };
    },
  },
  steam: {
    label: 'Steam',
    description: 'White wisps that rise and vanish: a hot cup, a pot, a grate in the street (scale 4).',
    kind: 'ON',
    size: 'wisps 0.5 m high from an opening of 8 cm',
    anchor: 'TOP',
    surface: ['Steam'],
    build: (p) => ({
      emitters: {
        Steam: {
          ...span(p),
          rate: 17 * p.intensity,
          lifetime: 1.7,
          emit_from: 'DISC',
          extent: [0.035, 0.035, 0.002],
          velocity: [0, 0, 0.14],
          spread: 0.2,
          drag: 2,
          gravity: rise(0.27, 2),
          turbulence: 0.07,
          turbulence_size: 0.14,
          turbulence_speed: 0.6,
          shape: 'MIST',
          size: 0.082 * more(p),
          size_over_life: [0.4, 0.8, 1, 1.25],
          colors: [p.color ?? [0.95, 0.96, 1]],
          opacity: 0.34,
          opacity_over_life: [0, 1, 0.7, 0.3, 0],
          ragged: 0.85,
          softness: 0.03,
          spin: 0.7,
        },
      },
    }),
  },
  exhaust: {
    label: 'Exhaust',
    description: 'Puffs from the pipe of a car or an old engine, blown out along `direction` (+Y by itself).',
    kind: 'ON',
    size: 'plume 1.5 m long',
    anchor: 'ORIGIN',
    direction: [0, 1, 0.08],
    build: (p) => ({
      emitters: {
        Exhaust: {
          ...smoke(p, 0.1, 0.24, 26, 1.7, [0.34, 0.34, 0.36]),
          extent: [0.02, 0.02, 0.02],
          velocity: [0, 0, 2.3],
          spread: 0.12,
          inherit_velocity: 0.25,
          drag: 2.2,
          gravity: rise(0.22, 2.2),
          size_over_life: [0.18, 0.55, 0.85, 1.1],
          opacity: 0.24,
          collide: 'SCENE',
          bounce: 0,
        },
      },
    }),
  },
  poof: {
    label: 'Poof',
    description: 'A cartoon cloud with a few stars: something appears, vanishes or changes.',
    kind: 'ONCE',
    size: 'cloud 1.6 m across',
    seconds: 1.6,
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Cloud: {
          bursts: burst(p, 40 * p.intensity),
          lifetime: 0.95,
          lifetime_random: 0.4,
          emit_from: 'SPHERE',
          extent: [0.25, 0.25, 0.35],
          speed: 2.9,
          speed_random: 0.65,
          drag: 5,
          gravity: rise(0.35, 5),
          shape: 'SMOKE',
          size: 0.42 * more(p),
          size_random: 0.45,
          size_over_life: [0.45, 1, 1.05, 0.95, 0.8],
          colors: [p.color ?? [0.92, 0.92, 0.95]],
          opacity: 0.95,
          opacity_over_life: [1, 1, 0.9, 0.5, 0],
          ragged: 0.45,
          softness: 0.15,
          spin: 1,
        },
        Stars: {
          bursts: burst(p, 14 * p.intensity),
          lifetime: 0.9,
          speed: 4.6,
          speed_random: 0.5,
          drag: 2.6,
          gravity: 0.15,
          shape: 'STAR',
          size: 0.14,
          size_over_life: [0.4, 1, 0.6, 0],
          colors: [p.color ? full(p.color) : [1, 0.8, 0.3]],
          opacity_over_life: [1],
          emission: 3,
          lit: 0,
          blend: 'ADD',
        },
      },
    }),
  },
  footstep_dust: {
    label: 'Footstep dust',
    description:
      'The small puff of a step or a jump on dry ground. Put it where the foot lands, at that frame.',
    kind: 'ONCE',
    size: 'puff 0.6 m wide',
    seconds: 1.1,
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: { Dust: { ...dust(p, 18 * p.intensity, 0.07, 1.5, 0.15, 1.1), opacity: 0.55 } },
    }),
  },
  impact_dust: {
    label: 'Impact dust',
    description: 'Something heavy lands: a ring of dust, thrown sand and small stones.',
    kind: 'ONCE',
    size: 'ring 3 m wide',
    seconds: 2.6,
    anchor: 'ORIGIN',
    build: (p) => ({
      debris: p.color ? times(p.color, 0.5) : [0.2, 0.16, 0.12],
      emitters: {
        Dust: dust(p, 60 * Math.sqrt(p.intensity), 0.35, 7.5, 0.5, 2),
        Sand: {
          bursts: burst(p, 130 * p.intensity),
          lifetime: 0.9,
          emit_from: 'DISC',
          extent: [0.4, 0.4, 0.02],
          velocity: [0, 0, 3.2],
          spread: 0.5,
          speed: 2,
          speed_random: 0.7,
          gravity: 1,
          drag: 0.6,
          collide: 'SCENE',
          on_hit: 'DIE',
          shape: 'FLAKE',
          size: 0.012,
          size_random: 0.7,
          colors: [p.color ?? [0.36, 0.29, 0.21]],
          color_random: 0.4,
          opacity_over_life: [1],
          softness: 0.01,
        },
        Stones: {
          bursts: burst(p, 12 * p.intensity),
          lifetime: 2.6,
          lifetime_random: 0,
          emit_from: 'DISC',
          extent: [0.4, 0.4, 0.02],
          velocity: [0, 0, 2.6],
          spread: 0.4,
          speed: 1.8,
          speed_random: 0.6,
          gravity: 1,
          collide: 'SCENE',
          bounce: 0.3,
          friction: 0.4,
          draw: 'OBJECTS',
          objects: [DEBRIS],
          size: 0.32,
          size_random: 0.7,
          size_over_life: [1, 1, 1, 1, 1, 0],
          tumble: 8,
        },
      },
    }),
  },
  // ------------------------------------------------------------------ water
  splash: {
    label: 'Splash',
    description:
      'Something falls into water: a crown of water with fingers that throw off drops, a column that shoots up ' +
      'after it, foam and rings on the surface. Put it at the surface.',
    kind: 'ONCE',
    size: 'crown 0.7 m high and 1.3 m wide, drops to 1.2 m, rings 3.6 m wide',
    seconds: 3,
    anchor: 'ORIGIN',
    build: (p) => ({
      water: { params: { kind: 'CROWN', frame: p.frame ?? 1 }, color: p.color ?? CLEAR_WATER },
      emitters: {
        Droplets: {
          bursts: burst(p, 260 * p.intensity),
          lifetime: 1.3,
          lifetime_random: 0.1,
          emit_from: 'DISC',
          extent: [0.3, 0.3, 0.02],
          fill: 0.12,
          velocity: [0, 0, 3.7],
          spread: 0.14,
          speed: 1.35,
          speed_random: 0.6,
          gravity: 1,
          drag: 0.3,
          collide: 'PLANE',
          ground: p.ground,
          on_hit: 'DIE',
          shape: 'DROP',
          size: 0.0065,
          size_random: 0.8,
          stretch: 0.02,
          colors: [p.color ? mix(p.color, WHITE, 0.6) : [0.9, 0.96, 1]],
          opacity: 0.75,
          opacity_over_life: [1],
          softness: 0.02,
        },
        Spray: {
          bursts: burst(p, 26 * Math.sqrt(p.intensity)),
          lifetime: 0.9,
          emit_from: 'DISC',
          extent: [0.42, 0.42, 0.04],
          fill: 0.3,
          velocity: [0, 0, 1.7],
          spread: 0.3,
          speed: 0.9,
          drag: 2.2,
          gravity: 0.3,
          shape: 'MIST',
          size: 0.3,
          size_over_life: [0.3, 1, 1.4],
          colors: [p.color ? mix(p.color, WHITE, 0.7) : [0.94, 0.98, 1]],
          opacity: 0.2,
          opacity_over_life: [0.5, 1, 0.4, 0],
          ragged: 0.95,
          softness: 0.2,
          spin: 0.8,
        },
        Foam: {
          bursts: burst(p, 46 * Math.sqrt(p.intensity)),
          lifetime: 2.6,
          lifetime_random: 0.35,
          emit_from: 'DISC',
          extent: [0.4, 0.4, 0],
          fill: 0.5,
          speed: 0.55,
          drag: 2.2,
          offset: [0, 0, 0.014],
          shape: 'MIST',
          flat: true,
          size: 0.2,
          size_random: 0.5,
          size_over_life: [0.4, 1, 1.25],
          colors: [p.color ? mix(p.color, WHITE, 0.7) : [0.95, 0.98, 1]],
          opacity: 0.55,
          opacity_over_life: [0, 1, 0.7, 0.3, 0],
          ragged: 1,
          softness: 0.02,
        },
        Rings: {
          bursts: [{ frame: p.frame ?? 1, count: 1, repeat: 5, every: Math.max(1, 0.26 * p.fps * p.slow) }],
          lifetime: 2,
          lifetime_random: 0,
          offset: [0, 0, 0.012],
          shape: 'RING',
          flat: true,
          size: 1.8,
          size_random: 0.12,
          size_over_life: [0.12, 0.42, 0.72, 1],
          colors: [p.color ? mix(p.color, WHITE, 0.5) : [0.9, 0.96, 1]],
          opacity: 0.3,
          opacity_over_life: [0.6, 0.8, 0.3, 0],
          softness: 0.02,
        },
      },
    }),
  },
  fountain: {
    label: 'Fountain',
    description:
      'Jets of clear water that rise together, bend over and break into pieces and drops, with fine spray, and ' +
      'foam and rings where they land. Wants a basin.',
    kind: 'ON',
    size: 'jet 1.8 m high, falls within 0.9 m',
    anchor: 'ORIGIN',
    build: (p) => ({
      water: { params: { kind: 'FOUNTAIN', frame: p.frame }, color: p.color ?? CLEAR_WATER },
      emitters: {
        Droplets: {
          ...span(p),
          rate: 420 * p.intensity,
          lifetime: 1.35,
          lifetime_random: 0,
          extent: [0.02, 0.02, 0.02],
          emit_from: 'DISC',
          velocity: [0, 0, 5.75],
          spread: 0.14,
          speed_random: 0.12,
          gravity: 1,
          collide: 'PLANE',
          ground: p.ground,
          on_hit: 'DIE',
          shape: 'DROP',
          size: 0.0055,
          size_random: 0.7,
          stretch: 0.03,
          colors: [p.color ? mix(p.color, WHITE, 0.6) : [0.92, 0.97, 1]],
          opacity: 0.6,
          opacity_over_life: [0, 0.6, 1, 1],
          softness: 0.02,
        },
        Spray: {
          ...span(p),
          rate: 30 * Math.sqrt(p.intensity),
          lifetime: 1.3,
          velocity: [0, 0, 5.4],
          spread: 0.1,
          gravity: 0.85,
          drag: 0.4,
          shape: 'MIST',
          size: 0.2,
          size_over_life: [0.2, 0.6, 1.2],
          colors: [p.color ? mix(p.color, WHITE, 0.7) : [0.95, 0.98, 1]],
          opacity: 0.14,
          opacity_over_life: [0.3, 1, 0.6, 0],
          ragged: 0.9,
          softness: 0.1,
          spin: 1,
        },
        // where the water lands
        Drips: {
          ...span(p),
          rate: 60 * p.intensity,
          lifetime: 1.35,
          lifetime_random: 0,
          velocity: [0, 0, 5.75],
          spread: 0.11,
          speed_random: 0.07,
          gravity: 1,
          collide: 'PLANE',
          ground: p.ground,
          on_hit: 'DIE',
          draw: 'NONE',
        },
        Rings: {
          source: { system: 'Drips', on: 'HIT', count: 1 },
          lifetime: 0.8,
          offset: [0, 0, 0.012],
          shape: 'RING',
          flat: true,
          size: 0.16,
          size_random: 0.5,
          size_over_life: [0.15, 0.7, 1],
          colors: [[0.9, 0.96, 1]],
          opacity: 0.4,
          opacity_over_life: [1, 0.4, 0],
          softness: 0.02,
        },
        Foam: {
          source: { system: 'Drips', on: 'HIT', count: 1 },
          lifetime: 1.3,
          lifetime_random: 0.4,
          offset: [0, 0, 0.01],
          speed: 0.18,
          drag: 1,
          shape: 'MIST',
          flat: true,
          size: 0.13,
          size_random: 0.5,
          size_over_life: [0.4, 1, 1.4],
          colors: [p.color ? mix(p.color, WHITE, 0.7) : [0.96, 0.99, 1]],
          opacity: 0.5,
          opacity_over_life: [0, 1, 0.6, 0],
          ragged: 1,
          softness: 0.02,
        },
      },
    }),
  },
  water_rings: {
    label: 'Rings on water',
    description:
      'A step, a drop, a fish, a stone thrown gently: rings that run out over the water, and a few drops. One for ' +
      'each step, at the surface, at that frame.',
    kind: 'ONCE',
    size: 'rings 1.6 m wide, drops 0.25 m high',
    seconds: 2.6,
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Rings: {
          bursts: [{ frame: p.frame ?? 1, count: 1, repeat: 4, every: Math.max(1, 0.24 * p.fps * p.slow) }],
          lifetime: 1.8,
          lifetime_random: 0,
          offset: [0, 0, 0.012],
          shape: 'RING',
          flat: true,
          size: 0.8,
          size_random: 0.15,
          size_over_life: [0.08, 0.45, 0.75, 1],
          colors: [p.color ? mix(p.color, WHITE, 0.5) : [0.86, 0.94, 1]],
          opacity: Math.min(1, 0.32 * p.intensity),
          opacity_over_life: [0.5, 0.9, 0.35, 0],
          softness: 0.02,
        },
        Drops: {
          bursts: burst(p, 16 * p.intensity),
          lifetime: 0.7,
          lifetime_random: 0.1,
          emit_from: 'DISC',
          extent: [0.05, 0.05, 0.01],
          velocity: [0, 0, 1.6],
          spread: 0.3,
          speed: 0.5,
          speed_random: 0.6,
          gravity: 1,
          collide: 'PLANE',
          ground: p.ground,
          on_hit: 'DIE',
          shape: 'DROP',
          size: 0.006,
          size_random: 0.7,
          stretch: 0.02,
          colors: [p.color ? mix(p.color, WHITE, 0.6) : [0.9, 0.96, 1]],
          opacity: 0.75,
          opacity_over_life: [1],
          softness: 0.02,
        },
      },
    }),
  },
  waterfall_mist: {
    label: 'Waterfall mist',
    description: 'The cloud of spray at the foot of a fall, as wide as `area`.',
    kind: 'ON',
    size: 'spray 2.5 m high',
    area: [4, 1.5],
    anchor: 'ORIGIN',
    build: (p) => {
      const [w, d] = p.area;
      const m2 = Math.max(1, w * d);
      return {
        emitters: {
          Mist: {
            ...span(p),
            rate: Math.min(90, 5 * m2) * Math.sqrt(p.intensity),
            lifetime: 3,
            emit_from: 'BOX',
            extent: [w / 2, d / 2, 0.15],
            velocity: [0, 0, 1.6],
            spread: 0.8,
            drag: 1.3,
            gravity: rise(0.4, 1.3),
            turbulence: 0.35,
            turbulence_size: 2,
            shape: 'MIST',
            size: 1.05 * more(p),
            size_over_life: [0.45, 0.8, 1, 1.3],
            colors: [p.color ?? [0.94, 0.97, 1]],
            opacity: 0.3,
            opacity_over_life: [0, 1, 0.7, 0.3, 0],
            ragged: 0.75,
            softness: 0.6,
            spin: 0.4,
          },
          Drops: {
            ...span(p),
            rate: Math.min(2500, 90 * m2) * p.intensity,
            lifetime: 0.9,
            emit_from: 'BOX',
            extent: [w / 2, d / 2, 0.05],
            velocity: [0, 0, 3.2],
            spread: 0.7,
            speed_random: 0.7,
            gravity: 1,
            shape: 'DROP',
            size: 0.013,
            stretch: 0.012,
            colors: [p.color ?? [0.9, 0.96, 1]],
            opacity: 0.6,
            opacity_over_life: [1, 1, 0],
            softness: 0.05,
            size_random: 0.8,
          },
        },
      };
    },
  },
  bubbles: {
    label: 'Bubbles',
    description: 'Soap bubbles that drift and shimmer; under water they rise faster (`scale` 0.5).',
    kind: 'ON',
    size: 'bubbles of 3 to 12 cm, rising 3 m',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Bubbles: {
          ...span(p),
          rate: 9 * p.intensity,
          lifetime: 5.5,
          lifetime_random: 0.5,
          emit_from: 'DISC',
          extent: [0.3, 0.3, 0.1],
          velocity: [0, 0, 0.8],
          spread: 0.6,
          drag: 1.5,
          gravity: rise(0.5, 1.5),
          turbulence: 0.16,
          turbulence_size: 1,
          sway: 0.03,
          sway_rate: 0.8,
          shape: 'BUBBLE',
          size: 0.06,
          size_random: 0.72,
          size_over_life: [0.2, 1, 1, 1, 1, 1, 1, 1],
          colors: [p.color ?? [1.5, 1.6, 1.7]],
          opacity: 0.9,
          opacity_over_life: [0.6, 1, 1, 1, 1, 1, 1, 0],
          lit: 0.8,
          softness: 0.02,
        },
      },
    }),
  },
  // ------------------------------------------------------------------ weather and air
  rain: {
    label: 'Rain',
    description: 'Steady rain with splashes on the ground and on roofs, none under them. `wind` slants it.',
    kind: 'AROUND',
    size: 'the air within 12 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Drops: {
          ...around(p, [24, 24, 16], 6500),
          velocity: [0, 0, -9],
          spread: 0.02,
          speed_random: 0.25,
          shelter: true,
          shape: 'STREAK',
          size: 0.0052,
          size_random: 0.5,
          stretch: 0.04,
          colors: [times(p.color ?? [0.8, 0.88, 1], 2.4)],
          opacity: 0.6,
          softness: 0.05,
        },
        Splashes: {
          ...around(p, [15, 15, 0.01], 520),
          on_ground: true,
          offset: [0, 0, 0.008],
          lifetime: 0.34,
          lifetime_random: 0.4,
          shape: 'RING',
          size: 0.05,
          size_random: 0.6,
          size_over_life: [0.15, 0.75, 1],
          colors: [times(p.color ?? [0.8, 0.88, 1], 1.6)],
          opacity: 0.45,
          opacity_over_life: [1, 0.5, 0],
          softness: 0.02,
        },
      },
    }),
  },
  downpour: {
    label: 'Downpour',
    description: 'Heavy rain, blown aslant, with spray over the ground.',
    kind: 'AROUND',
    size: 'the air within 12 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Drops: {
          ...around(p, [24, 24, 16], 13000),
          velocity: [1.8, 0.5, -11],
          spread: 0.03,
          speed_random: 0.25,
          shelter: true,
          shape: 'STREAK',
          size: 0.005,
          size_random: 0.5,
          stretch: 0.045,
          colors: [times(p.color ?? [0.8, 0.88, 1], 2.4)],
          opacity: 0.6,
          softness: 0.05,
        },
        Splashes: {
          ...around(p, [15, 15, 0.01], 1500),
          on_ground: true,
          offset: [0, 0, 0.008],
          lifetime: 0.3,
          lifetime_random: 0.4,
          shape: 'RING',
          size: 0.075,
          size_random: 0.6,
          size_over_life: [0.15, 0.75, 1],
          colors: [times(p.color ?? [0.8, 0.88, 1], 1.6)],
          opacity: 0.5,
          opacity_over_life: [1, 0.5, 0],
          softness: 0.02,
        },
        Spray: {
          ...around(p, [26, 26, 0.3], 90),
          on_ground: true,
          velocity: [1.2, 0.3, 0],
          lifetime: 1.6,
          offset: [0, 0, 0.15],
          shape: 'MIST',
          size: 1.2,
          size_over_life: [0.6, 1, 1.3],
          colors: [p.color ?? [0.8, 0.86, 0.95]],
          opacity: 0.16,
          opacity_over_life: [0, 1, 0],
          ragged: 0.8,
          softness: 2.5,
        },
      },
    }),
  },
  snow: {
    label: 'Snow',
    description: 'Quiet snowfall in large flakes, none under roofs. `wind` drives it.',
    kind: 'AROUND',
    size: 'the air within 9 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Flakes: {
          ...around(p, [18, 18, 11], 6500),
          velocity: [0, 0, -1.05],
          speed_random: 0.45,
          spread: 0.15,
          turbulence: 0.3,
          turbulence_size: 3,
          turbulence_speed: 0.12,
          sway: 0.12,
          sway_rate: 0.35,
          shelter: true,
          shape: 'FLAKE',
          size: 0.019,
          size_random: 0.65,
          colors: [times(p.color ?? [0.96, 0.98, 1], 1.35)],
          opacity: 0.95,
          softness: 0.04,
        },
      },
    }),
  },
  blizzard: {
    label: 'Blizzard',
    description:
      'Driving snow with drifting veils that hide the distance. It blows along `wind` (+X by itself).',
    kind: 'AROUND',
    size: 'the air within 12 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Flakes: {
          ...around(p, [24, 24, 12], 15000),
          velocity: [8.5, 1, -1.7],
          speed_random: 0.4,
          spread: 0.12,
          turbulence: 1.5,
          turbulence_size: 4,
          turbulence_speed: 0.4,
          shelter: true,
          shape: 'FLAKE',
          size: 0.021,
          size_random: 0.65,
          colors: [times(p.color ?? [0.95, 0.97, 1], 1.3)],
          opacity: 0.9,
          softness: 0.05,
        },
        Veils: {
          ...around(p, [44, 44, 12], 150),
          velocity: [7, 0.8, -0.3],
          lifetime: 3.5,
          shelter: true,
          shape: 'MIST',
          size: 4.2,
          size_random: 0.4,
          colors: [p.color ?? [0.9, 0.94, 1]],
          opacity: 0.32,
          opacity_over_life: [0, 1, 1, 0],
          ragged: 0.85,
          softness: 4,
          spin: 0.2,
        },
      },
    }),
  },
  sand: {
    label: 'Blowing sand',
    description: 'Sand and dust driven over the ground by a dry wind (+X by itself).',
    kind: 'AROUND',
    size: 'the air within 12 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Grains: {
          ...around(p, [22, 22, 3], 4200),
          on_ground: true,
          velocity: [9, 1, 0],
          speed_random: 0.5,
          offset: [0, 0, 0.02],
          extent: [22, 22, 2.2],
          shape: 'STREAK',
          size: 0.0035,
          stretch: 0.03,
          colors: [times(p.color ?? [0.7, 0.5, 0.3], 1.4)],
          opacity: 0.5,
          softness: 0.05,
        },
        Clouds: {
          ...around(p, [44, 44, 2], 130),
          on_ground: true,
          velocity: [6, 0.6, 0],
          lifetime: 4,
          offset: [0, 0, 0.3],
          shape: 'MIST',
          size: 2.4,
          size_random: 0.5,
          colors: [p.color ?? [0.62, 0.45, 0.28]],
          opacity: 0.3,
          opacity_over_life: [0, 1, 1, 0],
          ragged: 0.8,
          softness: 3.5,
          spin: 0.2,
        },
      },
    }),
  },
  dust_motes: {
    label: 'Dust motes',
    description:
      'Specks that float in the light of a room or a forest; they are bright where light falls on them.',
    kind: 'AROUND',
    size: 'the air within 4 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Motes: {
          ...around(p, [8, 8, 5], 520),
          velocity: [0.015, 0.01, -0.012],
          turbulence: 0.05,
          turbulence_size: 1.4,
          turbulence_speed: 0.07,
          shape: 'SOFT',
          size: 0.0075,
          size_random: 0.7,
          colors: [times(p.color ?? [1, 0.94, 0.82], 3)],
          opacity: 0.75,
          softness: 0.02,
          twinkle: 0.6,
          twinkle_rate: 0.25,
        },
      },
    }),
  },
  fog_wisps: {
    label: 'Fog wisps',
    description:
      'Low wisps of fog that creep over the ground: a moor at dawn, a graveyard, dry ice (color, scale 0.4).',
    kind: 'AROUND',
    size: 'a layer 1 m deep within 15 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Wisps: {
          ...around(p, [32, 32, 0.6], 210),
          on_ground: true,
          velocity: [0.28, 0.1, 0],
          speed_random: 0.6,
          lifetime: 11,
          offset: [0, 0, 0.1],
          shape: 'MIST',
          size: 1.9,
          size_random: 0.55,
          colors: [p.color ?? [0.85, 0.89, 0.95]],
          opacity: 0.2,
          opacity_over_life: [0, 1, 1, 0],
          ragged: 0.8,
          softness: 3.5,
          spin: 0.08,
        },
      },
    }),
  },
  embers: {
    label: 'Embers in the air',
    description: 'Glowing bits that drift through the whole scene: near a battle, a burning town, a forge.',
    kind: 'AROUND',
    size: 'the air within 7 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Embers: {
          ...around(p, [14, 14, 9], 520),
          velocity: [0.5, 0.1, 0.75],
          speed_random: 0.6,
          spread: 0.6,
          lifetime: 4.5,
          turbulence: 0.7,
          turbulence_size: 2,
          turbulence_speed: 0.3,
          shelter: false,
          shape: 'SPARK',
          size: 0.0085,
          size_random: 0.6,
          stretch: 0.03,
          colors: p.color ? [full(p.color)] : [[1, 0.36, 0.05]],
          opacity_over_life: [0, 1, 1, 0.7, 0],
          emission: 7,
          lit: 0,
          blend: 'ADD',
          softness: 0.02,
          twinkle: 0.6,
          twinkle_rate: 2,
        },
      },
    }),
  },
  fireflies: {
    label: 'Fireflies',
    description: 'Lights that wander over a meadow at night and go on and off.',
    kind: 'AROUND',
    size: 'the lowest 2 m within 10 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Fireflies: {
          ...around(p, [20, 20, 1.9], 130),
          on_ground: true,
          offset: [0, 0, 0.25],
          turbulence: 0.4,
          turbulence_size: 2.5,
          turbulence_speed: 0.12,
          sway: 0.25,
          sway_rate: 0.12,
          shape: 'SOFT',
          size: 0.075,
          size_random: 0.4,
          colors: [p.color ? full(p.color) : [0.62, 1, 0.16]],
          emission: 5,
          lit: 0,
          blend: 'ADD',
          softness: 0.03,
          twinkle: 1,
          twinkle_rate: 0.32,
        },
      },
    }),
  },
  leaves: {
    label: 'Falling leaves',
    description: 'Autumn leaves that turn over as they fall, and others that lie on the ground already.',
    kind: 'AROUND',
    size: 'the air within 9 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Leaves: {
          ...around(p, [18, 18, 9], 1100),
          velocity: [0.5, 0.1, -0.9],
          speed_random: 0.45,
          spread: 0.3,
          turbulence: 0.35,
          turbulence_size: 3,
          turbulence_speed: 0.15,
          sway: 0.35,
          sway_rate: 0.45,
          tumble: 3.2,
          shelter: true,
          shape: 'LEAF',
          size: 0.07,
          size_random: 0.4,
          colors: shades(p.color, AUTUMN),
          color_mode: 'PICK',
          color_random: 0.3,
          softness: 0.01,
        },
        'On the ground': {
          ...around(p, [22, 22, 0.012], 3200),
          on_ground: true,
          offset: [0, 0, 0.006],
          flat: true,
          shape: 'LEAF',
          size: 0.07,
          size_random: 0.4,
          colors: shades(p.color, AUTUMN).map((c) => times(c, 0.75)),
          color_mode: 'PICK',
          color_random: 0.45,
          softness: 0.002,
        },
      },
    }),
  },
  petals: {
    label: 'Falling petals',
    description: 'Blossom petals on a light wind, and some on the ground.',
    kind: 'AROUND',
    size: 'the air within 8 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Petals: {
          ...around(p, [16, 16, 8], 2200),
          velocity: [0.7, 0.2, -0.65],
          speed_random: 0.5,
          spread: 0.3,
          turbulence: 0.35,
          turbulence_size: 2.5,
          turbulence_speed: 0.2,
          sway: 0.2,
          sway_rate: 0.5,
          tumble: 3.5,
          shelter: true,
          shape: 'PETAL',
          size: 0.034,
          size_random: 0.35,
          colors: shades(p.color, [
            [1, 0.4, 0.55],
            [1, 0.62, 0.72],
            [0.9, 0.25, 0.42],
          ]),
          color_mode: 'PICK',
          color_random: 0.12,
          softness: 0.01,
        },
        'On the ground': {
          ...around(p, [18, 18, 0.01], 4500),
          on_ground: true,
          offset: [0, 0, 0.005],
          flat: true,
          shape: 'PETAL',
          size: 0.034,
          size_random: 0.35,
          colors: shades(p.color, [
            [0.95, 0.4, 0.54],
            [0.98, 0.62, 0.7],
          ]),
          color_mode: 'PICK',
          color_random: 0.25,
          softness: 0.002,
        },
      },
    }),
  },
  speed_lines: {
    label: 'Speed lines',
    description:
      'White lines that rush past: a chase, a dive, a charge. They come along `direction` (towards the camera by itself).',
    kind: 'AROUND',
    size: 'the air within 10 m of the camera',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Lines: {
          ...around(p, [20, 20, 20], 900),
          velocity: [0, 45, 0],
          speed_random: 0.4,
          shape: 'STREAK',
          size: 0.015,
          size_random: 0.7,
          stretch: 0.075,
          colors: [p.color ?? [1, 1, 1]],
          opacity: 0.55,
          emission: 1.1,
          lit: 0,
          softness: 0.1,
        },
      },
    }),
  },
  star_field: {
    label: 'Star field',
    description: 'A night sky of twinkling stars. Give the world a dark colour and no environment picture.',
    kind: 'AROUND',
    size: 'the whole sky',
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Small: {
          ...around(p, [500, 500, 500], 1500),
          emit_from: 'SKY',
          shape: 'SOFT',
          size: 0.75,
          size_random: 0.6,
          colors: p.color
            ? shades(full(p.color), [])
            : [
                [1, 1, 1],
                [0.75, 0.85, 1],
                [1, 0.88, 0.72],
              ],
          color_mode: 'PICK',
          color_random: 0.75,
          emission: 1.6,
          lit: 0,
          blend: 'ADD',
          twinkle: 0.45,
          twinkle_rate: 0.7,
        },
        Bright: {
          ...around(p, [500, 500, 500], 70),
          emit_from: 'SKY',
          shape: 'STAR',
          size: 4.2,
          size_random: 0.65,
          colors: p.color
            ? [mix(full(p.color), WHITE, 0.4)]
            : [
                [1, 1, 1],
                [0.7, 0.82, 1],
                [1, 0.82, 0.62],
              ],
          color_mode: 'PICK',
          emission: 2.2,
          lit: 0,
          blend: 'ADD',
          twinkle: 0.5,
          twinkle_rate: 0.9,
        },
      },
    }),
  },
  // ------------------------------------------------------------------ magic and joy
  magic_sparkles: {
    label: 'Magic sparkles',
    description:
      'Glints that come and go around something, or all over it (`surface`): a spell, a treasure, a fairy.',
    kind: 'ON',
    size: 'a ball 1 m across',
    anchor: 'ORIGIN',
    surface: ['Glints', 'Glitter'],
    build: (p) => {
      const c = p.color ? full(p.color) : ([1, 0.78, 0.3] as Vec3);
      return {
        emitters: {
          Glints: {
            ...span(p),
            rate: 20 * p.intensity,
            lifetime: 0.85,
            lifetime_random: 0.5,
            emit_from: 'SPHERE',
            extent: [0.5, 0.5, 0.5],
            fill: 0.5,
            inherit_velocity: 0.1,
            velocity: [0, 0, 0.12],
            spread: 1.2,
            shape: 'STAR',
            size: 0.115,
            size_random: 0.7,
            size_over_life: [0, 1, 0.35, 0.8, 0],
            colors: [mix(c, WHITE, 0.4), c],
            opacity_over_life: [1],
            emission: 4,
            lit: 0,
            blend: 'ADD',
            softness: 0.02,
          },
          Glitter: {
            ...span(p),
            rate: 85 * p.intensity,
            lifetime: 1.3,
            lifetime_random: 0.6,
            emit_from: 'SPHERE',
            extent: [0.5, 0.5, 0.5],
            fill: 0.8,
            inherit_velocity: 0.15,
            velocity: [0, 0, 0.1],
            spread: 3,
            gravity: 0.03,
            shape: 'SOFT',
            size: 0.02,
            size_random: 0.7,
            colors: [mix(c, WHITE, 0.3), c],
            opacity_over_life: [0, 1, 0.8, 0],
            emission: 5,
            lit: 0,
            blend: 'ADD',
            softness: 0.02,
            twinkle: 0.7,
            twinkle_rate: 4,
          },
        },
        light: { color: c, watts: 14, at: [0, 0, 0], radius: 0.4, flicker: { share: 0.2, seconds: 0.3 } },
      };
    },
  },
  magic_swirl: {
    label: 'Magic swirl',
    description: 'Ribbons of light that wind upwards around something, as tall as a person.',
    kind: 'ON',
    size: 'a spiral 1.3 m wide and 2.2 m high',
    anchor: 'ORIGIN',
    build: (p) => {
      const c = p.color ? full(p.color) : ([0.3, 0.55, 1] as Vec3);
      const ribbon: EmitterPatch = {
        ...span(p),
        rate: 520 * Math.sqrt(p.intensity),
        lifetime: 1.9,
        lifetime_random: 0.05,
        follow: true,
        emit_from: 'DISC',
        extent: [0.65, 0.65, 0.01],
        arms: 2,
        arm_speed: 4.6,
        velocity: [0, 0, 1.2],
        speed_random: 0.015,
        pull: 0.25,
        shape: 'SOFT',
        size: 0.055,
        size_random: 0.35,
        size_over_life: [0.5, 1, 0.9, 0.3],
        colors: [mix(c, WHITE, 0.45), c, times(c, 0.7)],
        opacity: 0.65,
        opacity_over_life: [0, 1, 0.9, 0.5, 0],
        emission: 3,
        lit: 0,
        blend: 'ADD',
        softness: 0.03,
      };
      return {
        emitters: {
          Ribbons: ribbon,
          Glitter: {
            ...ribbon,
            rate: 80 * p.intensity,
            speed_random: 0.3,
            spread: 0.35,
            lifetime: 1.6,
            size: 0.022,
            opacity: 1,
            emission: 5,
            twinkle: 0.8,
            twinkle_rate: 5,
          },
          Glints: {
            ...ribbon,
            rate: 12 * p.intensity,
            shape: 'STAR',
            speed_random: 0.3,
            size: 0.12,
            size_over_life: [0, 1, 0.4, 0.9, 0],
            opacity: 1,
            emission: 3.5,
          },
        },
        light: { color: c, watts: 26, at: [0, 0, 1], radius: 0.5, flicker: { share: 0.15, seconds: 0.35 } },
      };
    },
  },
  portal: {
    label: 'Portal',
    description:
      'A ring of fire and light with a swirling veil in it, as a door to elsewhere. It faces `direction` (−Y by itself).',
    kind: 'ON',
    size: 'a ring 2.2 m across; its middle is at the location',
    anchor: 'ORIGIN',
    direction: [0, -1, 0],
    build: (p) => {
      const c = p.color ? full(p.color) : ([0.25, 0.5, 1] as Vec3);
      const ring: EmitterPatch = {
        ...span(p),
        follow: true,
        emit_from: 'DISC',
        extent: [1.05, 1.05, 0.03],
        fill: 0,
        orbit: 2.2,
        lit: 0,
        softness: 0.05,
      };
      return {
        emitters: {
          Veil: {
            ...ring,
            rate: 16,
            fill: 1,
            extent: [0.75, 0.75, 0.02],
            lifetime: 2.6,
            orbit: 1.1,
            shape: 'MIST',
            size: 0.62,
            size_over_life: [0.7, 1, 0.9],
            colors: [times(c, 0.55), times(c, 0.16)],
            opacity: 0.5,
            opacity_over_life: [0, 1, 1, 0],
            ragged: 0.95,
            emission: 0.8,
            spin: 1.2,
          },
          // arms of light that are drawn from the ring to the middle
          Swirl: {
            ...ring,
            rate: 620,
            arms: 5,
            arm_speed: 0.9,
            lifetime: 2.3,
            lifetime_random: 0.08,
            orbit: 1.9,
            pull: 1.05,
            shape: 'SOFT',
            size: 0.1,
            size_random: 0.6,
            size_over_life: [1, 0.85, 0.6, 0.35],
            colors: [c, c, mix(c, WHITE, 0.35), mix(c, WHITE, 0.7)],
            opacity: 0.32,
            opacity_over_life: [0, 1, 0.9, 0.8, 0],
            emission: 1.6,
            blend: 'ADD',
          },
          Ring: {
            ...ring,
            rate: 900 * Math.sqrt(p.intensity),
            lifetime: 0.6,
            shape: 'SOFT',
            size: 0.12,
            size_random: 0.6,
            size_over_life: [0.6, 1, 0.4],
            colors: [mix(c, WHITE, 0.35), c, times(c, 0.6)],
            opacity: 0.4,
            opacity_over_life: [0, 1, 0],
            emission: 2,
            blend: 'ADD',
            speed: 0.1,
          },
          Sparks: {
            ...ring,
            rate: 170 * p.intensity,
            lifetime: 0.75,
            lifetime_random: 0.6,
            orbit: 3.6,
            speed: 0.9,
            speed_random: 0.9,
            shape: 'SPARK',
            size: 0.0075,
            stretch: 0.04,
            colors: [mix(c, WHITE, 0.5), c],
            opacity_over_life: [1, 1, 0],
            emission: 7,
            blend: 'ADD',
          },
        },
        light: { color: c, watts: 90, at: [0, 0, 0.5], radius: 0.8, flicker: { share: 0.18, seconds: 0.2 } },
      };
    },
  },
  confetti: {
    label: 'Confetti',
    description: 'Coloured paper shot up twice from one place; it flutters down and stays on the ground.',
    kind: 'ONCE',
    size: 'shot 4 m high, falls within 3 m',
    seconds: 9.5,
    anchor: 'ORIGIN',
    build: (p) => ({
      emitters: {
        Paper: {
          bursts: [...(burst(p, 320 * p.intensity) ?? []), ...(burst(p, 240 * p.intensity, 0.3) ?? [])],
          lifetime: 9,
          lifetime_random: 0.15,
          velocity: [0, 0, 15.5],
          spread: deg(27),
          speed_random: 0.72,
          gravity: 0.32,
          drag: 2.7,
          turbulence: 0.22,
          turbulence_size: 1.6,
          sway: 0.1,
          sway_rate: 0.9,
          tumble: 8,
          collide: 'SCENE',
          on_hit: 'STICK',
          shape: 'PAPER',
          size: 0.045,
          size_random: 0.35,
          colors: shades(p.color, PARTY),
          color_mode: 'PICK',
          opacity_over_life: [1, 1, 1, 1, 1, 1, 1, 0],
          softness: 0.002,
        },
      },
    }),
  },
} satisfies Record<string, EffectPreset>;

export type EffectPresetName = keyof typeof DEFS;

/** The effects of `fx.add` by name. */
export const EFFECT_PRESETS: Readonly<Record<EffectPresetName, EffectPreset>> = DEFS;
export const EFFECT_PRESET_NAMES = Object.keys(DEFS) as [EffectPresetName, ...EffectPresetName[]];

/** A setting of the emitters as the presets write them. */
export type EffectEmitters = Record<string, Partial<EmitterSettings>>;
