import type { LightPattern } from '../../doc/types';
import type { Vec3 } from '../../math/types';
import { LIGHT_PATTERNS } from '../../render/light-pattern';
import { hexLinear } from '../palette';
import { cameraRotation } from '../planner';

/*
 * Light rigs as data: where the lamps of a portrait, a campfire or a stage stand round a figure, how large they
 * are and what each gives. Angles and distances are measured on the figure (its face, its height), strengths by
 * the light that arrives, not by the lamp: a face is lit the same from one metre and from five, a child like a
 * giant. `layRig` turns a rig into lamps for one figure and one camera; nothing here knows the document.
 */

export const RIG_ROLES = ['KEY', 'FILL', 'RIM', 'EYE', 'ACCENT', 'BACKGROUND'] as const;
export type RigRole = (typeof RIG_ROLES)[number];

/** Uneven burning of a flame or a tube: how far it goes (share), and seconds from one flare to the next. */
export interface Flicker {
  share: number;
  seconds: number;
}

export interface RigLamp {
  key: string;
  label: string;
  role: RigRole;
  /** Degrees round the figure, from the camera's side (or from its face) towards the key side. */
  around: number;
  /** What `around` counts from: the camera (default) or the way the face looks. */
  from?: 'CAMERA' | 'FACE';
  /** Degrees above the face; below 0 it shines from beneath. */
  up: number;
  /** Metres from the face, for a figure of 1.7 m: a lamp keeps the same place beside a taller one. */
  away: number;
  /** Width of an area lamp, radius of a point lamp (same measure): the larger, the softer. */
  size: number;
  /** Light on a face turned to it, against that of a key light by day (1). */
  level: number;
  /** Kelvin (1000 … 20000), or '#rrggbb'. */
  color: number | string;
  type?: 'AREA' | 'POINT' | 'SPOT';
  /** Full angle of a spot (degrees). */
  cone?: number;
  /** Lights the figure alone and leaves the set as it is. */
  figure_only?: boolean;
  shadow?: boolean;
  flicker?: Flicker;
  /** What it shines at: the face (0, default), or lower, in metres of a 1.7 m figure. */
  aim?: number;
  /** So far beside the face its axis goes, towards the key side (same measure): which pane lights the face. */
  aside?: number;
  /** What it shines through (render/light-pattern.ts); what is not said is as usual for the kind. */
  pattern?: Pick<LightPattern, 'kind'> & Partial<Omit<LightPattern, 'kind' | 'time' | 'image'>>;
}

export interface LightRig {
  id: string;
  label: string;
  description: string;
  lamps: readonly RigLamp[];
  /** How bright the face stands in the finished picture (0 … 1) when the rig alone lights it. */
  face: number;
}

/** Light on a face turned to a key light of level 1, as irradiance (W/m²): a face in soft daylight. */
export const KEY_IRRADIANCE = 2.6;
/** Height of the figure the measures of the rigs are given for (m). */
const RIG_STATURE = 1.7;

const eye = (level = 0.1, color: number | string = 5600): RigLamp => ({
  key: 'eye',
  label: 'Eye Light',
  role: 'EYE',
  around: 6,
  up: 12,
  away: 1.6,
  size: 0.16,
  level,
  color,
  figure_only: true,
  shadow: false,
});
const fill = (level: number, color: number | string, more: Partial<RigLamp> = {}): RigLamp => ({
  key: 'fill',
  label: 'Fill',
  role: 'FILL',
  around: -48,
  up: 8,
  away: 3,
  size: 2.4,
  level,
  color,
  figure_only: true,
  shadow: false,
  ...more,
});
const rim = (level: number, color: number | string, more: Partial<RigLamp> = {}): RigLamp => ({
  key: 'rim',
  label: 'Rim',
  role: 'RIM',
  around: -145,
  up: 34,
  away: 2.4,
  size: 0.5,
  level,
  color,
  figure_only: true,
  shadow: true,
  ...more,
});
const key = (level: number, color: number | string, more: Partial<RigLamp> = {}): RigLamp => ({
  key: 'key',
  label: 'Key',
  role: 'KEY',
  around: 45,
  up: 35,
  away: 2.2,
  size: 1,
  level,
  color,
  figure_only: true,
  shadow: true,
  ...more,
});

const rig = (id: string, label: string, description: string, face: number, lamps: RigLamp[]): LightRig => ({
  id,
  label,
  description,
  lamps,
  face,
});

const RIGS: readonly LightRig[] = [
  rig(
    'THREE_POINT',
    'Three Point',
    'Key from the front and one side, soft fill from the other, an edge from behind: reads in any shot',
    0.52,
    [key(1, 5000), fill(0.3, 6800), rim(1.1, 6000), eye()],
  ),
  rig(
    'SOFT_PORTRAIT',
    'Soft Portrait',
    'One large, near source and a lot of fill: tender, young, without hard shadows',
    0.56,
    [
      key(0.9, 4800, { around: 34, up: 28, away: 1.8, size: 2.2 }),
      fill(0.45, 5600),
      rim(0.6, 5600, { size: 1.2 }),
      eye(0.12),
    ],
  ),
  rig(
    'REMBRANDT',
    'Rembrandt',
    'A high key far to the side of the face leaves a triangle of light on the dark cheek: grave, thoughtful',
    0.42,
    [
      key(1, 4200, { from: 'FACE', around: 52, up: 46, size: 0.6 }),
      fill(0.12, 5600),
      rim(0.7, 5200),
      eye(0.06),
    ],
  ),
  rig(
    'BUTTERFLY',
    'Butterfly',
    'Key straight before the face and high, a reflector under the chin: glamour, a star, a hero shot',
    0.56,
    [
      key(1.05, 5200, { from: 'FACE', around: 0, up: 48, size: 0.9 }),
      fill(0.35, 5200, { from: 'FACE', around: 0, up: -35, away: 1.4, size: 1 }),
      rim(1, 6000, { around: 165 }),
      eye(0.08),
    ],
  ),
  rig(
    'SPLIT',
    'Split',
    'Key from right beside the face: one half lit, one half dark. Conflict, a secret, two minds',
    0.34,
    [key(1.1, 4600, { from: 'FACE', around: 88, up: 12, size: 0.5 }), fill(0.05, 7000), eye(0.05)],
  ),
  rig(
    'RIM',
    'Rim',
    'Only edges, from behind on both sides: a figure drawn by light, the moment before it is seen',
    0.16,
    [
      rim(2.2, 5600, { key: 'rim', around: 140, up: 30 }),
      rim(1.4, 7500, { key: 'rim_b', label: 'Rim B', around: -140, up: 24 }),
      fill(0.09, 7000, { around: 0 }),
      eye(0.05),
    ],
  ),
  rig(
    'SILHOUETTE',
    'Silhouette',
    'A bright, soft light behind the figure and none before it: a dark shape',
    0.06,
    [
      {
        key: 'glow',
        label: 'Backlight',
        role: 'BACKGROUND',
        around: 180,
        up: 14,
        away: 3.4,
        size: 2.6,
        level: 2.4,
        color: 5200,
        shadow: true,
      },
    ],
  ),
  rig(
    'HIGH_KEY',
    'High Key',
    'Bright from everywhere, hardly a shadow: comedy, a happy morning, an advertisement',
    0.64,
    [
      key(0.95, 5600, { around: 28, up: 30, size: 2.4 }),
      fill(0.7, 5800, { around: -32 }),
      rim(0.8, 5800, { size: 1.6 }),
      eye(0.12),
    ],
  ),
  rig('LOW_KEY', 'Low Key', 'One hard, narrow light and darkness: thriller, night, danger', 0.3, [
    key(1, 4300, { around: 66, up: 38, size: 0.35 }),
    rim(0.9, 6800, { around: -150 }),
    eye(0.05),
  ]),
  rig(
    'WINDOW',
    'Window',
    'The large, soft light of a window on one side, and what the room gives back',
    0.48,
    [
      key(1, 6300, { around: 62, up: 18, away: 2.6, size: 1.9, figure_only: false }),
      fill(0.2, 4600),
      rim(0.35, 6500, { around: 150, up: 20, size: 1.2 }),
      eye(0.08),
    ],
  ),
  rig('CANDLE', 'Candle', 'One flame, near and a little low, that breathes', 0.38, [
    key(0.95, 1900, {
      type: 'POINT',
      around: 26,
      up: -14,
      away: 0.75,
      size: 0.05,
      figure_only: false,
      flicker: { share: 0.12, seconds: 0.35 },
    }),
    fill(0.06, 9000),
    rim(0.28, 9000),
  ]),
  rig(
    'CAMPFIRE',
    'Campfire',
    'Fire on the ground before the figure, restless, and the cold night behind',
    0.42,
    [
      key(1, 2000, {
        type: 'POINT',
        around: 22,
        up: -38,
        away: 1.5,
        size: 0.3,
        figure_only: false,
        flicker: { share: 0.2, seconds: 0.28 },
      }),
      fill(0.1, 2600, { around: -30, up: -6 }),
      rim(0.6, 9500),
      eye(0.06, 2200),
    ],
  ),
  rig(
    'STREET_LAMP',
    'Street Lamp',
    'A pool of light from a lamp on a pole, the rest of the street dark',
    0.36,
    [
      key(1.1, 2700, {
        type: 'SPOT',
        around: 28,
        up: 66,
        away: 3.2,
        size: 0.14,
        cone: 70,
        figure_only: false,
        aim: 0.5,
      }),
      fill(0.12, 8500),
      rim(0.5, 3200, { around: -155, up: 50 }),
      eye(0.06, 3000),
    ],
  ),
  rig(
    'MOONLIGHT',
    'Moonlight',
    'The night as a colour: a cool key from behind and the side, blue fill',
    0.32,
    [
      key(0.62, '#a9c6ff', { around: 72, up: 42, away: 3, size: 0.9 }),
      fill(0.2, '#6f95d8'),
      rim(1.2, '#cfe0ff', { around: -148 }),
      eye(0.07, 8000),
    ],
  ),
  rig('NEON', 'Neon', 'Two coloured signs, one on each side: magenta against cyan', 0.42, [
    key(0.85, '#ff4d9e', { around: 58, up: 12, away: 1.6, size: 1.1, figure_only: false }),
    fill(0.5, '#35c8ff', { around: -68, up: 10, away: 1.8, size: 1.1, figure_only: false }),
    rim(0.8, '#8a6bff'),
    eye(0.08),
  ]),
  rig(
    'UNDERLIGHT',
    'Underlight',
    'From below: a torch under the chin, a glowing chest, a ghost story',
    0.36,
    [
      key(1, 3000, {
        type: 'POINT',
        from: 'FACE',
        around: 8,
        up: -58,
        away: 0.9,
        size: 0.08,
        figure_only: false,
      }),
      fill(0.05, 8000),
      rim(0.5, 8000),
    ],
  ),
  rig('FLASHLIGHT', 'Flashlight', 'A narrow beam straight into the face from beside the camera', 0.6, [
    key(1.5, 6500, {
      type: 'SPOT',
      around: 12,
      up: 2,
      away: 3.2,
      size: 0.05,
      cone: 26,
      figure_only: false,
    }),
    rim(0.3, 8500),
  ]),
  rig(
    'CAR_INTERIOR',
    'Car at Night',
    'The glow of the instruments from below, street light sweeping over',
    0.32,
    [
      key(0.7, 3000, { around: 55, up: 38, away: 1.6, size: 0.6, flicker: { share: 0.4, seconds: 2.2 } }),
      fill(0.24, '#59c6c0', { from: 'FACE', around: 0, up: -40, away: 0.9, size: 0.5 }),
      rim(0.6, 9000, { up: 20 }),
      eye(0.06),
    ],
  ),
  rig(
    'STAGE_SPOT',
    'Stage Spot',
    'A hard follow spot from the front and above, coloured edges from behind',
    0.62,
    [
      key(1.5, 5200, {
        type: 'SPOT',
        around: 14,
        up: 40,
        away: 7,
        size: 0.12,
        cone: 20,
        figure_only: false,
        aim: 0.7,
      }),
      rim(1.1, '#5a8cff', { around: 138, up: 45, away: 3 }),
      rim(1.1, '#ff5a8c', { key: 'rim_b', label: 'Rim B', around: -138, up: 45, away: 3 }),
      eye(0.08),
    ],
  ),
  rig(
    'UNDERWATER',
    'Under Water',
    'Light from the surface that moves like water, blue-green from everywhere',
    0.4,
    [
      key(1.15, '#a8f0e4', {
        type: 'SPOT',
        around: 24,
        up: 52,
        away: 3.4,
        size: 0.06,
        cone: 84,
        figure_only: false,
        aim: 0.5,
        pattern: { kind: 'WATER', size: 0.34, strength: 0.9 },
      }),
      fill(0.35, '#2f8fb0', { up: -10 }),
      rim(0.7, '#7fe0ff', { up: 55 }),
      eye(0.08, 7500),
    ],
  ),
  rig(
    'BLINDS',
    'Through Blinds',
    'Hard light between the slats of a blind, stripes over face and wall: a detective, a secret, film noir',
    0.34,
    [
      key(1.5, 4300, {
        type: 'SPOT',
        around: 46,
        up: 20,
        away: 3,
        size: 0.03,
        cone: 52,
        figure_only: false,
        pattern: { kind: 'BLINDS', size: 0.21 },
      }),
      fill(0.1, 7500),
      rim(0.8, 6800),
      eye(0.05),
    ],
  ),
  rig(
    'DAPPLED',
    'Under a Tree',
    'Sun that falls through leaves in round spots and moves with the wind: a summer day, a first meeting',
    0.5,
    [
      key(1.7, 5000, {
        type: 'SPOT',
        around: 38,
        up: 40,
        away: 4,
        size: 0.06,
        cone: 76,
        figure_only: false,
        aim: 0.5,
        pattern: { kind: 'LEAVES', size: 0.15, softness: 0.2, seed: 7 },
      }),
      fill(0.2, 6800),
      rim(0.6, 5200),
      eye(0.08),
    ],
  ),
  rig(
    'NIGHT_WINDOW',
    'Window at Night',
    'Moonlight through a window throws its panes over figure and wall: a child awake, a house asleep',
    0.3,
    [
      key(1.35, '#a9c6ff', {
        type: 'SPOT',
        around: 52,
        up: 26,
        away: 3.6,
        size: 0.05,
        cone: 50,
        figure_only: false,
        aim: 0.25,
        aside: 0.33,
        pattern: { kind: 'WINDOW', size: 1.9 },
      }),
      fill(0.14, '#6f95d8'),
      rim(0.7, '#cfe0ff'),
      eye(0.06, 8000),
    ],
  ),
  rig(
    'STAINED_GLASS',
    'Church Window',
    'The colours of a church window over figure and floor: awe, a wedding, a last farewell',
    0.42,
    [
      key(2.6, 5600, {
        type: 'SPOT',
        around: 42,
        up: 38,
        away: 4,
        size: 0.05,
        cone: 56,
        figure_only: false,
        aim: -0.3,
        aside: 0.36,
        pattern: { kind: 'GLASS', size: 2.6 },
      }),
      fill(0.22, 4200),
      rim(0.6, 5600),
      eye(0.07),
    ],
  ),
  rig(
    'DANCE_FLOOR',
    'Dance Floor',
    'The wandering spots of a mirror ball between pink and blue light: a party, a school dance',
    0.44,
    [
      key(0.8, '#ff6fc0', { around: 52, up: 26, size: 0.8, figure_only: false }),
      fill(0.45, '#4fb4ff', { around: -58, up: 18, figure_only: false }),
      rim(1, '#9a7bff'),
      {
        key: 'ball',
        label: 'Mirror Ball',
        role: 'ACCENT',
        around: 20,
        up: 62,
        away: 2.2,
        size: 0.03,
        level: 1.2,
        color: 6500,
        type: 'POINT',
        figure_only: false,
        pattern: { kind: 'SPOTS', size: 0.55 },
      },
      eye(0.07),
    ],
  ),
];

/** The rigs by id. */
export const LIGHT_RIGS: Readonly<Record<string, LightRig>> = Object.fromEntries(RIGS.map((r) => [r.id, r]));

/** Linear colour of a black body at `kelvin`, of luminance 1 (fit by Tanner Helland's curves, made linear). */
export function kelvinColor(kelvin: number): Vec3 {
  const t = Math.min(200, Math.max(10, kelvin / 100));
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g =
    t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const lin = (v: number): number => {
    const c = Math.min(255, Math.max(0, v)) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return evenLight([lin(r), lin(g), lin(b)]);
}

export const luminance = (c: Readonly<Vec3>): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** Strongest channel of a lamp's colour: more, and a saturated light burns out before it looks bright. */
const MOST_CHANNEL = 2.4;

/** A colour of light made as bright as white light, as far as its strongest channel allows. */
export function evenLight(c: Readonly<Vec3>): Vec3 {
  const k = Math.min(1 / Math.max(1e-6, luminance(c)), MOST_CHANNEL / Math.max(1e-6, c[0], c[1], c[2]));
  return [c[0] * k, c[1] * k, c[2] * k];
}

/** Colour of a rig's lamp, `warmth` −1 (bluer) … 1 (more orange). */
export function lampColor(color: number | string, warmth = 0): Vec3 {
  const c = typeof color === 'number' ? kelvinColor(color) : evenLight(hexLinear(color));
  if (!warmth) return c;
  const t = warmth > 0 ? kelvinColor(6500 - 4100 * warmth) : kelvinColor(6500 - 9000 * warmth);
  const w = kelvinColor(6500);
  return evenLight([(c[0] * t[0]) / w[0], (c[1] * t[1]) / w[1], (c[2] * t[2]) / w[2]]);
}

/** Watts of a lamp that gives `irradiance` (W/m²) at `distance` metres, straight before it. */
export function wattsFor(
  type: 'AREA' | 'POINT' | 'SPOT',
  irradiance: number,
  distance: number,
  size: number,
): number {
  const d2 = distance * distance + (type === 'AREA' ? size * size * 0.0625 : size * size * 0.25);
  return irradiance * d2 * (type === 'AREA' ? Math.PI : 4 * Math.PI);
}

/** The figure a rig is laid round. Angles are those of the plane (radians, 0: +X, counter-clockwise). */
export interface RigSubject {
  /** Its face. */
  face: Vec3;
  /** Height standing (m). */
  stature: number;
  /** Which way its face looks. */
  facing: number;
  /** From it to the camera; null: no camera, the rig stands before the face. */
  camera: number | null;
}

export interface RigOptions {
  /** Which side the key stands on, seen in the picture: 1 right, −1 left. */
  side: 1 | -1;
  /** Factor of all its lamps. */
  intensity: number;
  /** −1 cooler … 1 warmer. */
  warmth: number;
  /** Factor of its distances (the light stays the same, its softness and spill change). */
  distance: number;
  /** Lets every lamp light the figure alone, or the set as well; null: as the rig has it. */
  figure_only: boolean | null;
}

/** A lamp of a rig in the world. */
export interface LaidLamp {
  key: string;
  label: string;
  role: RigRole;
  type: 'AREA' | 'POINT' | 'SPOT';
  at: Vec3;
  rotation: Vec3;
  color: Vec3;
  energy: number;
  /** Light it gives on a face turned to it (W/m²). */
  irradiance: number;
  /** Where it stands, seen from the face. */
  towards: Vec3;
  size: number;
  cone?: number;
  figure_only: boolean;
  shadow: boolean;
  flicker?: Flicker;
  pattern?: LightPattern;
}

const DEG = Math.PI / 180;

/** Unit vector at `around` radians in the plane and `up` radians above it. */
export const direction = (around: number, up: number): Vec3 => [
  Math.cos(around) * Math.cos(up),
  Math.sin(around) * Math.cos(up),
  Math.sin(up),
];

/**
 * The lamps of a rig round a figure. `room(face, towards, distance)` may answer that there is less room in a
 * direction (a wall): the lamp then stands nearer and gives the same light.
 */
export function layRig(
  lamps: readonly RigLamp[],
  s: RigSubject,
  o: RigOptions,
  room: (from: Vec3, towards: Vec3, distance: number) => number = (_f, _t, d) => d,
): LaidLamp[] {
  const k = s.stature / RIG_STATURE;
  return lamps.map((l) => {
    const from = l.from === 'FACE' || s.camera === null ? s.facing : s.camera;
    const towards = direction(from + o.side * l.around * DEG, l.up * DEG);
    const only = o.figure_only ?? !!l.figure_only;
    const wish = Math.max(0.3, l.away * k * o.distance);
    // a lamp that lights the figure alone needs no free line: nothing of the set shades it
    const away = only ? wish : Math.max(0.3, Math.min(wish, room(s.face, towards, wish)));
    const type = l.type ?? 'AREA';
    const size = l.size * k;
    const irradiance = l.level * o.intensity * KEY_IRRADIANCE;
    const at: Vec3 = [0, 1, 2].map((i) => s.face[i] + towards[i] * away) as Vec3;
    const past = (l.aside ?? 0) * k * o.side;
    const aim: Vec3 = [
      s.face[0] - Math.sin(from + o.side * l.around * DEG) * past,
      s.face[1] + Math.cos(from + o.side * l.around * DEG) * past,
      s.face[2] - (l.aim ?? 0) * k,
    ];
    return {
      key: l.key,
      label: l.label,
      role: l.role,
      type,
      at,
      rotation: cameraRotation(at, aim),
      color: lampColor(l.color, o.warmth),
      energy: wattsFor(type, irradiance, away, size),
      irradiance,
      towards,
      size,
      ...(l.cone ? { cone: l.cone } : {}),
      figure_only: only,
      shadow: l.shadow !== false,
      ...(l.flicker ? { flicker: l.flicker } : {}),
      ...(l.pattern ? { pattern: patternOf(l.pattern, k) } : {}),
    };
  });
}

/** What a lamp of a rig shines through, for a figure `k` times as tall. */
function patternOf(p: NonNullable<RigLamp['pattern']>, k: number): LightPattern {
  const all = { strength: 1, turn: 0, seed: 1, ...LIGHT_PATTERNS[p.kind].usual, ...p };
  return { ...all, size: Math.round(all.size * k * 1e4) / 1e4 };
}

/** Difference of two angles, −π … π. */
export function turnBetween(from: number, to: number): number {
  const d = (to - from) % (2 * Math.PI);
  return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
}

/**
 * The key side that shapes a face best: the far side, seen from the camera (the cheek that is turned away is lit,
 * the near one falls into the shade). A face that looks into the lens is lit from the picture's left.
 */
export function farSide(facing: number, camera: number | null): 1 | -1 {
  if (camera === null) return -1;
  const d = turnBetween(camera, facing);
  return Math.abs(d) < 0.1 ? -1 : d > 0 ? 1 : -1;
}
