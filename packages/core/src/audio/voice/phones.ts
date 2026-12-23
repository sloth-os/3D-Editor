import type { Viseme } from '../../doc/film-types';

/*
 * The sounds of speech: how long each lasts, where the resonances of the mouth lie while it is made, what
 * the breath hisses like, and which shape the lips have. Values are a grown man's (vocal tract of 17.5 cm);
 * other voices scale them (tract.ts).
 *
 * Resonances of the vowels after Peterson and Barney (1952), lengths after Klatt's rules (1979), and where
 * vowels bend to next to a consonant by locus equations (Sussman 1991): F2 there = slope · F2 of the
 * vowel + base.
 */

export const VOWELS = [
  'IY', // see
  'IH', // sit
  'EY', // say
  'EH', // set
  'AE', // sat
  'AA', // father, hot
  'AO', // saw
  'OW', // so
  'UH', // book
  'UW', // too
  'AH', // cut
  'ER', // bird
  'AY', // my
  'AW', // now
  'OY', // boy
  'AX', // a-bout
  'IX', // roses
] as const;
export const CONSONANTS = [
  'P',
  'B',
  'T',
  'D',
  'K',
  'G',
  'CH', // chin
  'JH', // gin
  'F',
  'V',
  'TH', // thin
  'DH', // then
  'S',
  'Z',
  'SH', // shin
  'ZH', // vision
  'HH',
  'M',
  'N',
  'NG', // sing
  'L',
  'R',
  'W',
  'Y',
  'DX', // the t of water, a touch of the tongue
] as const;
/** The vowels. */
export type VowelName = (typeof VOWELS)[number];
export type PhoneName = (typeof VOWELS)[number] | (typeof CONSONANTS)[number];

/** F1, F2 and F3 in Hz. */
export type Formants = readonly [number, number, number];

interface Base {
  /** Seconds it lasts in a stressed, final syllable, and the least it can be squeezed to. */
  long: number;
  least: number;
  viseme: Viseme;
}

export interface Vowel extends Base {
  type: 'VOWEL';
  at: Formants;
  /** Where a gliding vowel goes, and the mouth's shape there. */
  to?: Formants;
  toViseme?: Viseme;
}

/** What a consonant does to the voice: STOP closes the mouth, SMOOTH lets the voice through (l r w y). */
export type ConsonantKind = 'STOP' | 'AFFRICATE' | 'FRICATIVE' | 'NASAL' | 'SMOOTH' | 'BREATH' | 'TAP';

/** A band of hiss: Hz, width in Hz, level in dB. */
export type Band = readonly [number, number, number];

export interface Consonant extends Base {
  type: 'CONSONANT';
  kind: ConsonantKind;
  voiced: boolean;
  /** The resonances while it is held; smooth consonants and nasals have them for themselves. */
  at?: Formants;
  /** F1 next to it. */
  f1: number;
  /** F2 next to it: slope and base over the vowel's F2; behind front vowels k and g have others. */
  f2: readonly [number, number];
  f2Front?: readonly [number, number];
  /** F3 next to it, and how far it is drawn there from the vowel's (0…1). */
  f3: readonly [number, number];
  /** Behind it F2 and F3 meet: Hz between them. */
  pinch?: number;
  /** Seconds the vowel needs to come out of it. */
  glide: number;
  /** The hiss: its bands and its level under a stressed vowel (dB). */
  hiss?: { bands: readonly Band[]; db: number; high: number };
}

export type Phone = Vowel | Consonant;

const vowel = (
  long: number,
  least: number,
  viseme: Viseme,
  at: Formants,
  to?: Formants,
  toViseme?: Viseme,
): Vowel => ({ type: 'VOWEL', long: long / 1000, least: least / 1000, viseme, at, to, toViseme });

const consonant = (
  kind: ConsonantKind,
  voiced: boolean,
  long: number,
  least: number,
  viseme: Viseme,
  c: Omit<Consonant, 'type' | 'kind' | 'voiced' | 'long' | 'least' | 'viseme'>,
): Consonant => ({
  type: 'CONSONANT',
  kind,
  voiced,
  long: long / 1000,
  least: least / 1000,
  viseme,
  ...c,
});

// how vowels bend next to the places where consonants are made
const LIPS = { f1: 240, f2: [0.86, 110], f3: [2250, 0.55], glide: 0.045 } as const;
const TEETH = { f1: 280, f2: [0.62, 540], f3: [2550, 0.5], glide: 0.05 } as const;
const RIDGE = { f1: 250, f2: [0.45, 1000], f3: [2650, 0.6], glide: 0.055 } as const;
const PALATE = { f1: 260, f2: [0.38, 1230], f3: [2550, 0.6], glide: 0.06 } as const;
const BACK = {
  f1: 230,
  f2: [0.95, 280],
  f2Front: [0.36, 1510],
  f3: [2350, 0.75],
  pinch: 480,
  glide: 0.06,
} as const;

const HISS_S: readonly Band[] = [
  [5100, 1600, 0],
  [7500, 3000, 1],
  [10800, 4000, -5],
];
const HISS_SH: readonly Band[] = [
  [2700, 600, 0],
  [3700, 1200, 0],
  [5600, 2600, -8],
];

/** Every phone. Lengths in the table are milliseconds. */
export const PHONES: Readonly<Record<PhoneName, Phone>> = {
  IY: vowel(155, 55, 'E', [285, 2220, 2950], [270, 2300, 3010]),
  IH: vowel(135, 40, 'E', [420, 1900, 2540], [450, 1760, 2520]),
  EY: vowel(185, 70, 'E', [480, 1870, 2520], [320, 2210, 2750]),
  EH: vowel(150, 65, 'E', [530, 1840, 2480], [560, 1740, 2470]),
  AE: vowel(220, 80, 'AI', [650, 1740, 2430], [680, 1640, 2420]),
  AA: vowel(230, 95, 'AI', [735, 1130, 2440]),
  AO: vowel(230, 90, 'O', [610, 940, 2430]),
  OW: vowel(215, 80, 'O', [510, 1120, 2370], [390, 900, 2290], 'U'),
  UH: vowel(150, 60, 'U', [450, 1190, 2300], [470, 1270, 2320]),
  UW: vowel(205, 70, 'U', [325, 1300, 2260], [310, 1080, 2230]),
  AH: vowel(140, 60, 'AI', [650, 1260, 2420]),
  ER: vowel(185, 80, 'U', [490, 1360, 1760], [460, 1340, 1700]),
  AY: vowel(245, 120, 'AI', [720, 1210, 2480], [380, 1980, 2560], 'E'),
  AW: vowel(255, 110, 'AI', [710, 1260, 2450], [420, 900, 2300], 'O'),
  OY: vowel(275, 130, 'O', [540, 860, 2400], [370, 1930, 2520], 'E'),
  AX: vowel(95, 42, 'AI', [555, 1390, 2450]),
  IX: vowel(90, 38, 'E', [410, 1780, 2520]),

  P: consonant('STOP', false, 90, 45, 'MBP', {
    ...LIPS,
    hiss: {
      bands: [
        [900, 1400, 0],
        [2400, 3000, -8],
      ],
      db: -19,
      high: 300,
    },
  }),
  B: consonant('STOP', true, 80, 45, 'MBP', {
    ...LIPS,
    hiss: {
      bands: [
        [700, 1000, 0],
        [2200, 3000, -10],
      ],
      db: -23,
      high: 200,
    },
  }),
  T: consonant('STOP', false, 75, 40, 'ETC', {
    ...RIDGE,
    hiss: {
      bands: [
        [4900, 2000, 0],
        [7000, 3000, 1],
      ],
      db: -11,
      high: 2800,
    },
  }),
  D: consonant('STOP', true, 70, 40, 'ETC', {
    ...RIDGE,
    hiss: {
      bands: [
        [4600, 2200, 0],
        [6800, 3000, 0],
      ],
      db: -18,
      high: 2600,
    },
  }),
  // the bands of k and g follow the vowel (speak.ts)
  K: consonant('STOP', false, 80, 45, 'ETC', {
    ...BACK,
    hiss: {
      bands: [
        [1800, 500, 0],
        [3900, 1800, -13],
      ],
      db: -8,
      high: 700,
    },
  }),
  G: consonant('STOP', true, 75, 40, 'ETC', {
    ...BACK,
    hiss: {
      bands: [
        [1800, 600, 0],
        [3700, 1800, -14],
      ],
      db: -13,
      high: 600,
    },
  }),
  CH: consonant('AFFRICATE', false, 130, 85, 'U', {
    ...PALATE,
    hiss: { bands: HISS_SH, db: -16, high: 1500 },
  }),
  JH: consonant('AFFRICATE', true, 105, 70, 'U', {
    ...PALATE,
    hiss: { bands: HISS_SH, db: -19, high: 1500 },
  }),
  F: consonant('FRICATIVE', false, 100, 65, 'FV', {
    ...LIPS,
    f1: 300,
    f2: [0.76, 270],
    hiss: {
      bands: [
        [1800, 2500, -5],
        [7000, 7000, -2],
      ],
      db: -26,
      high: 900,
    },
  }),
  V: consonant('FRICATIVE', true, 62, 38, 'FV', {
    ...LIPS,
    f1: 270,
    f2: [0.76, 270],
    hiss: { bands: [[6500, 7000, 0]], db: -34, high: 900 },
  }),
  TH: consonant('FRICATIVE', false, 90, 60, 'L', {
    ...TEETH,
    hiss: {
      bands: [
        [6500, 5500, 0],
        [1600, 1500, -8],
      ],
      db: -26,
      high: 1200,
    },
  }),
  DH: consonant('FRICATIVE', true, 52, 28, 'L', {
    ...TEETH,
    hiss: { bands: [[4000, 5000, 0]], db: -42, high: 900 },
  }),
  S: consonant('FRICATIVE', false, 108, 62, 'ETC', {
    ...RIDGE,
    hiss: { bands: HISS_S, db: -13, high: 3800 },
  }),
  Z: consonant('FRICATIVE', true, 78, 45, 'ETC', { ...RIDGE, hiss: { bands: HISS_S, db: -17, high: 3800 } }),
  SH: consonant('FRICATIVE', false, 112, 75, 'U', {
    ...PALATE,
    hiss: { bands: HISS_SH, db: -15, high: 1700 },
  }),
  ZH: consonant('FRICATIVE', true, 72, 45, 'U', {
    ...PALATE,
    hiss: { bands: HISS_SH, db: -15, high: 1500 },
  }),
  HH: consonant('BREATH', false, 70, 28, 'REST', { f1: 450, f2: [1, 0], f3: [2500, 0], glide: 0.03 }),
  M: consonant('NASAL', true, 72, 48, 'MBP', { ...LIPS, f1: 400, at: [480, 1150, 2200] }),
  N: consonant('NASAL', true, 62, 38, 'ETC', { ...RIDGE, f1: 400, at: [480, 1550, 2550] }),
  NG: consonant('NASAL', true, 88, 55, 'ETC', { ...BACK, f1: 400, at: [480, 1900, 2500] }),
  L: consonant('SMOOTH', true, 72, 45, 'L', {
    at: [340, 1150, 2750],
    f1: 390,
    f2: [0.5, 560],
    f3: [2700, 0.5],
    glide: 0.05,
  }),
  R: consonant('SMOOTH', true, 72, 40, 'U', {
    at: [340, 1150, 1700],
    f1: 390,
    f2: [0.4, 700],
    f3: [1780, 0.8],
    glide: 0.08,
  }),
  W: consonant('SMOOTH', true, 75, 50, 'U', {
    at: [300, 720, 2250],
    f1: 330,
    f2: [0.38, 480],
    f3: [2200, 0.5],
    glide: 0.085,
  }),
  Y: consonant('SMOOTH', true, 72, 42, 'E', {
    at: [270, 2250, 3000],
    f1: 310,
    f2: [0.4, 1330],
    f3: [2850, 0.6],
    glide: 0.085,
  }),
  DX: consonant('TAP', true, 26, 22, 'ETC', { ...RIDGE, f1: 330 }),
};

export const isPhone = (name: string): name is PhoneName => Object.hasOwn(PHONES, name);
export const isVowel = (name: PhoneName): boolean => PHONES[name].type === 'VOWEL';
