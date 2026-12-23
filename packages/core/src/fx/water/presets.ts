import type { OceanParams } from './settings';

/** Waters by name: what their waves, foam and colours are like. */
export interface WaterKind {
  label: string;
  description: string;
  params: Partial<OceanParams>;
}

const DEEP_SEA = { deep: [0.006, 0.028, 0.04], shallow: [0.05, 0.2, 0.19] } satisfies Partial<OceanParams>;

export const WATER_KINDS = {
  CALM: {
    label: 'Calm Sea',
    description: 'long, low swell of 0.2 m, a little surf: a summer morning, a bay',
    params: {
      ...DEEP_SEA,
      height: 0.2,
      length: 7,
      chop: 0.5,
      spread: 0.55,
      ripples: 0.32,
      foam: 0.06,
      surf: 0.16,
    },
  },
  BREEZE: {
    label: 'Sea in a Breeze',
    description: 'waves of 0.6 m, a white crest here and there',
    params: { ...DEEP_SEA, height: 0.6, length: 11, chop: 0.75, ripples: 0.5, foam: 0.28, surf: 0.4 },
  },
  ROUGH: {
    label: 'Rough Sea',
    description: 'waves of 1.8 m with white crests',
    params: { ...DEEP_SEA, height: 1.8, length: 26, chop: 0.9, ripples: 0.8, foam: 0.5, surf: 0.8 },
  },
  STORM: {
    label: 'Stormy Sea',
    description: 'dark walls of water, 3.6 m from trough to crest, foam on every other crest',
    params: {
      deep: [0.003, 0.013, 0.02],
      shallow: [0.03, 0.11, 0.115],
      height: 3.6,
      length: 40,
      chop: 1,
      spread: 0.45,
      ripples: 1,
      foam: 0.86,
      surf: 1.3,
    },
  },
  LAKE: {
    label: 'Lake',
    description: 'small waves of 6 cm, no foam: a lake, a quiet harbour',
    params: {
      deep: [0.006, 0.026, 0.03],
      shallow: [0.05, 0.13, 0.1],
      height: 0.06,
      length: 2.6,
      chop: 0.4,
      spread: 0.7,
      ripples: 0.3,
      foam: 0,
      surf: 0,
      clarity: 1.6,
      reach: 300,
    },
  },
  POND: {
    label: 'Pond',
    description: 'nearly a mirror',
    params: {
      deep: [0.008, 0.024, 0.02],
      shallow: [0.05, 0.1, 0.06],
      height: 0.012,
      length: 1.1,
      chop: 0.2,
      spread: 0.9,
      ripples: 0.09,
      foam: 0,
      surf: 0,
      clarity: 1,
      reach: 60,
    },
  },
  RIVER: {
    label: 'River',
    description: 'water that streams, with small waves and flakes of foam at its banks',
    params: {
      deep: [0.008, 0.03, 0.03],
      shallow: [0.05, 0.14, 0.11],
      height: 0.07,
      length: 1.8,
      chop: 0.6,
      spread: 0.8,
      ripples: 0.45,
      foam: 0.22,
      surf: 0,
      clarity: 0.8,
      reach: 200,
    },
  },
} as const satisfies Record<string, WaterKind>;

export type WaterKindName = keyof typeof WATER_KINDS;
export const WATER_KIND_NAMES = Object.keys(WATER_KINDS) as [WaterKindName, ...WaterKindName[]];
