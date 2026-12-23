import type { SpeechCue, Viseme } from '../../doc/film-types';
import type { Rng } from '../../generate/random';
import { curveAt, type Points } from '../dsp/control';
import type { Speaker } from './articulate';
import { PHONES, type Formants, type VowelName } from './phones';
import { emptyTracks, soundOfTract, TRACK_RATE } from './tract';

/*
 * What people say without words: a sigh, a laugh, a yawn, 'hm?'. Each is a row of puffs of breath, voiced
 * or not, with a melody and a mouth; the mouth's cues come from the same puffs.
 */

export const VOICE_NOISES = [
  'SIGH',
  'GASP',
  'LAUGH',
  'GIGGLE',
  'HUM',
  'CRY',
  'YAWN',
  'HM',
  'MHM',
  'AH',
  'OH',
  'GROAN',
  'EFFORT',
  'COUGH',
  'SCREAM',
] as const;
export type VoiceNoise = (typeof VOICE_NOISES)[number];

interface Puff {
  at: number;
  long: number;
  /** Semitones over the voice's pitch, along the puff (0…1). */
  pitch: Points;
  /** Level of the voice and of the breath at their highest. */
  voice: number;
  breath: number;
  /** The vowel the mouth has, and where it goes. */
  mouth: VowelName | 'M';
  to?: VowelName | 'M';
  /** How the level goes (0…1 along the puff); default: up quickly, dying away. */
  level?: Points;
  /** Tension: + pressed, − lax. */
  tense?: number;
  rough?: number;
  tremble?: number;
}

const FADING: Points = [
  [0, 0],
  [0.12, 1],
  [0.45, 0.8],
  [1, 0],
];
const BREATH_IN: Points = [
  [0, 0],
  [0.65, 1],
  [0.88, 0.75],
  [1, 0],
];
const flat = (v: number): Points => [[0, v]];
const breathIn = (at: number, long: number, breath: number, mouth: VowelName = 'AH'): Puff => ({
  at,
  long,
  pitch: flat(0),
  voice: 0,
  breath,
  mouth,
  level: BREATH_IN,
});

/** The puffs of each, for how strongly it comes (0…1). */
function puffsOf(noise: VoiceNoise, strength: number): Puff[] {
  const s = strength;
  switch (noise) {
    case 'SIGH':
      return [
        breathIn(0, 0.38 + 0.15 * s, 0.3 + 0.3 * s, 'AX'),
        {
          at: 0.48 + 0.15 * s,
          long: 0.75 + 0.6 * s,
          pitch: [
            [0, 1.5],
            [0.25, 0],
            [1, -6],
          ],
          voice: 0.28 + 0.3 * s,
          breath: 0.75,
          mouth: 'AH',
          to: 'AX',
          tense: -0.7,
        },
      ];
    case 'GASP':
      return [
        {
          ...breathIn(0, 0.34 - 0.06 * s, 1, 'AE'),
          level: [
            [0, 0],
            [0.2, 1],
            [0.75, 0.8],
            [1, 0],
          ],
        },
        // the breath is held, then a little of the voice comes
        {
          at: 0.46,
          long: 0.12 + 0.05 * s,
          pitch: [
            [0, 5],
            [1, 3],
          ],
          voice: 0.1 + 0.3 * s * s,
          breath: 0.35,
          mouth: 'AH',
          tense: -0.2,
        },
      ];
    case 'LAUGH':
    case 'GIGGLE': {
      const small = noise === 'GIGGLE';
      const count = Math.round((small ? 4 : 3) + 4 * s);
      const out = [breathIn(0, 0.2, small ? 0.3 : 0.5)];
      let at = 0.25;
      for (let i = 0; i < count; i++) {
        const x = i / Math.max(1, count - 1);
        const long = (small ? 0.085 : 0.115) * (i === count - 1 ? 1.6 : 1);
        const top = (small ? 6 : 4.5) + 2 * s - 7 * x + (i === 0 ? -1.5 : 0);
        out.push({
          at,
          long: long + 0.03,
          pitch: [
            [0, top + 1],
            [1, top - 1.5],
          ],
          voice: (small ? 0.55 : 0.95) * (1 - 0.6 * x) * (i === 0 ? 0.85 : 1),
          breath: 0.35,
          mouth: small ? 'IH' : 'AH',
          tense: small ? -0.1 : 0.15,
        });
        // the breath between two of them
        at += long;
        const gap = (small ? 0.06 : 0.085) * (1 + 0.5 * x);
        out.push({
          at,
          long: gap + 0.03,
          pitch: flat(top - 1),
          voice: 0,
          breath: 0.5 * (1 - 0.5 * x),
          mouth: small ? 'IH' : 'AH',
        });
        at += gap;
      }
      out.push({ ...breathIn(at + 0.05, 0.32, 0.45), pitch: flat(0) });
      return out;
    }
    case 'HUM': {
      const steps: readonly (readonly [number, number])[] = [
        [0, 0.32],
        [4, 0.3],
        [7, 0.5],
        [5, 0.28],
        [4, 0.3],
        [0, 0.75],
      ];
      let at = 0;
      return steps.slice(0, Math.round(3 + 3 * s)).map(([note, long], i, all) => {
        const p: Puff = {
          at,
          long: long + 0.035,
          pitch: [
            [0, note - (i ? 0.8 : 1.5)],
            [0.16, note],
            [1, note],
          ],
          voice: 0.75,
          breath: 0.04,
          mouth: 'M',
          tense: -0.2,
          tremble: 0.12,
          level: [
            [0, i ? 0.55 : 0],
            [0.18, 1],
            [0.75, 0.9],
            [1, i === all.length - 1 ? 0 : 0.5],
          ],
        };
        at += long;
        return p;
      });
    }
    case 'CRY': {
      const out: Puff[] = [];
      let at = 0;
      const sobs = Math.round(2 + 2 * s);
      for (let i = 0; i < sobs; i++) {
        // the breath comes in jerks
        for (const [d, long] of [
          [0, 0.13],
          [0.16, 0.11],
        ] as const)
          out.push({ ...breathIn(at + d, long, 0.55 + 0.3 * s, 'AX') });
        at += 0.33;
        const long = 0.55 + 0.35 * s - 0.08 * i;
        out.push({
          at,
          long,
          pitch: [
            [0, 5 + 3 * s - i],
            [0.2, 6.5 + 3 * s - i],
            [1, 0 - i],
          ],
          voice: 0.45 + 0.4 * s,
          breath: 0.45,
          mouth: i % 2 ? 'AX' : 'AH',
          to: 'UH',
          tense: -0.25,
          tremble: 0.8,
        });
        at += long + 0.1;
      }
      return out;
    }
    case 'YAWN':
      return [
        { ...breathIn(0, 1 + 0.5 * s, 0.4, 'AX'), to: 'AA' },
        {
          at: 1.02 + 0.5 * s,
          long: 1.1 + 0.8 * s,
          pitch: [
            [0, 1],
            [0.2, 3.5],
            [1, -7],
          ],
          voice: 0.5 + 0.2 * s,
          breath: 0.55,
          mouth: 'AA',
          to: 'UH',
          tense: -0.6,
          level: [
            [0, 0],
            [0.18, 1],
            [0.6, 0.7],
            [1, 0],
          ],
        },
      ];
    case 'HM':
      return [
        {
          at: 0,
          long: 0.42,
          pitch: [
            [0, -1],
            [0.35, -1.5],
            [1, 5 + 3 * s],
          ],
          voice: 0.75,
          breath: 0.08,
          mouth: 'M',
          level: [
            [0, 0],
            [0.15, 0.9],
            [0.8, 1],
            [1, 0],
          ],
        },
      ];
    case 'MHM':
      return [
        { at: 0, long: 0.2, pitch: flat(-1), voice: 0.7, breath: 0.05, mouth: 'M' },
        {
          at: 0.25,
          long: 0.32,
          pitch: [
            [0, 1],
            [0.3, 3 + 2 * s],
            [1, 0],
          ],
          voice: 0.9,
          breath: 0.2,
          mouth: 'M',
        },
      ];
    case 'AH':
      return [
        {
          at: 0,
          long: 0.36 + 0.22 * s,
          pitch: [
            [0, 2 + 3 * s],
            [0.25, 4 + 5 * s],
            [1, -2],
          ],
          voice: 1,
          breath: 0.18,
          mouth: 'AA',
          to: 'AH',
          tense: 0.35 * s,
        },
      ];
    case 'OH':
      return [
        {
          at: 0,
          long: 0.42 + 0.3 * s,
          pitch: [
            [0, 1],
            [0.3, 3 + 3 * s],
            [1, -4],
          ],
          voice: 0.9,
          breath: 0.2,
          mouth: 'OW',
          to: 'UW',
          tense: -0.1,
        },
      ];
    case 'GROAN':
      return [
        {
          at: 0,
          long: 0.8 + 0.7 * s,
          pitch: [
            [0, -3],
            [0.25, 0],
            [1, -7],
          ],
          voice: 0.8,
          breath: 0.15,
          mouth: 'UH',
          to: 'AX',
          tense: 0.4,
          rough: 0.45 + 0.3 * s,
          level: [
            [0, 0],
            [0.2, 1],
            [0.7, 0.75],
            [1, 0],
          ],
        },
      ];
    case 'EFFORT':
      return [
        {
          at: 0,
          long: 0.22 + 0.3 * s,
          pitch: [
            [0, 0],
            [0.4, 3 + 3 * s],
            [1, -2],
          ],
          voice: 0.85,
          breath: 0.15,
          mouth: 'M',
          to: 'UH',
          tense: 0.8,
          rough: 0.35,
        },
        { at: 0.24 + 0.3 * s, long: 0.3, pitch: flat(0), voice: 0, breath: 0.6, mouth: 'AH', level: FADING },
      ];
    case 'COUGH':
      return Array.from({ length: Math.round(1 + 2 * s) }, (_, i): Puff[] => [
        {
          at: i * 0.34,
          long: 0.09,
          pitch: flat(2 - i),
          voice: 0.55,
          breath: 1.5,
          mouth: 'AH',
          rough: 0.8,
          tense: 0.3,
          level: [
            [0, 0],
            [0.04, 1],
            [1, 0.25],
          ],
        },
        {
          at: i * 0.34 + 0.08,
          long: 0.17,
          pitch: flat(-2),
          voice: 0.12,
          breath: 0.7,
          mouth: 'AX',
          rough: 0.8,
          level: FADING,
        },
      ]).flat();
    case 'SCREAM':
      return [
        breathIn(0, 0.25, 0.6),
        {
          at: 0.28,
          long: 0.7 + 0.9 * s,
          pitch: [
            [0, 7],
            [0.12, 13 + 3 * s],
            [0.7, 13 + 2 * s],
            [1, 6],
          ],
          voice: 1,
          breath: 0.12,
          mouth: 'AA',
          tense: 0.9,
          rough: 0.15 + 0.25 * s,
          tremble: 0.35,
          level: [
            [0, 0],
            [0.06, 1],
            [0.8, 0.9],
            [1, 0],
          ],
        },
      ];
  }
}

/** Seconds before the first puff, and after the last. */
const BEFORE = 0.03;
const AFTER = 0.12;

const spanOf = (puffs: readonly Puff[]): number =>
  Math.round((BEFORE + AFTER + Math.max(...puffs.map((p) => p.at + p.long))) * 1000) / 1000;

export const noiseSeconds = (noise: VoiceNoise, strength: number): number => spanOf(puffsOf(noise, strength));

const HUMMED: Formants = [480, 1150, 2200];
const shapeOf = (m: VowelName | 'M', end = false): Formants => {
  if (m === 'M') return HUMMED;
  const v = PHONES[m];
  return (end && 'to' in v ? v.to : undefined) ?? v.at ?? HUMMED;
};

/** The mouth while it is heard. */
export function noiseCues(noise: VoiceNoise, strength: number): SpeechCue[] {
  const out: SpeechCue[] = [{ time: 0, viseme: 'REST', strength: 0 }];
  const add = (time: number, viseme: Viseme, much: number) => {
    const last = out[out.length - 1];
    const s = Math.round(much * 1000) / 1000;
    if (last.viseme === viseme && Math.abs(last.strength - s) < 0.05) return;
    out.push({ time: Math.round(time * 1000) / 1000, viseme, strength: s });
  };
  const seen = (m: VowelName | 'M'): Viseme => (m === 'M' ? 'MBP' : PHONES[m].viseme);
  let end = 0;
  for (const p of puffsOf(noise, strength)) {
    const at = BEFORE + p.at;
    if (at - end > 0.14) add(end, 'REST', 0);
    const open = p.mouth === 'M' ? 0.5 : p.voice ? 0.35 + 0.6 * p.voice : 0.15 + 0.4 * Math.min(1, p.breath);
    // a yawn opens slowly and wide
    if (noise === 'YAWN' && !p.voice) {
      add(at, 'AI', 0.3);
      add(at + p.long * 0.4, 'AI', 0.7);
      add(at + p.long * 0.75, 'AI', 1);
    } else add(at, seen(p.mouth), noise === 'YAWN' || noise === 'SCREAM' ? 1 : open);
    if (p.to && p.voice) add(at + p.long * 0.6, seen(p.to), open * 0.6);
    end = at + p.long;
  }
  add(end - 0.02, 'REST', 0);
  return out;
}

/** The samples of a noise at SOUND_RATE, not yet levelled. */
export function makeNoise(noise: VoiceNoise, strength: number, who: Speaker, rng: Rng): Float32Array {
  const puffs = puffsOf(noise, strength);
  const t = emptyTracks(spanOf(puffs));
  const n = t.pitch.length;
  const scale = 1 / who.size;
  const wave = rng.next();
  const varied = puffs.map(() => ({ level: 1 + rng.spread(0.1), pitch: rng.spread(0.5) }));
  let mouth = shapeOf(puffs[0].mouth);
  let pitch = who.pitch;
  let rough = who.rough;
  for (const p of puffs) rough = Math.max(rough, Math.min(1, who.rough + (p.rough ?? 0)));
  for (let k = 0; k < n; k++) {
    const time = k / TRACK_RATE - BEFORE;
    let voice = 0;
    let breath = 0;
    let shut = 0;
    let rd = 1.2;
    puffs.forEach((p, i) => {
      const x = (time - p.at) / p.long;
      if (x < 0 || x > 1) return;
      const e = curveAt(p.level ?? FADING, x, 'smooth') * varied[i].level;
      const a = shapeOf(p.mouth);
      const b = p.to ? shapeOf(p.to, true) : shapeOf(p.mouth, p.voice > 0);
      const way = Math.min(1, Math.max(0, (x - 0.25) / 0.7));
      mouth = [a[0] + (b[0] - a[0]) * way, a[1] + (b[1] - a[1]) * way, a[2] + (b[2] - a[2]) * way];
      const shake = (p.tremble ?? 0) * Math.sin(2 * Math.PI * (6.2 * time + wave));
      pitch = who.pitch * 2 ** ((curveAt(p.pitch, x, 'smooth') + varied[i].pitch + shake) / 12);
      voice = Math.max(voice, p.voice * e * (1 + 0.25 * shake));
      breath = Math.max(breath, p.breath * e * (0.7 + 0.6 * who.breath));
      if (p.mouth === 'M' && way < (p.to ? 0.5 : 2)) shut = 1;
      rd = 0.8 + 1.1 * who.breath - 0.7 * (p.tense ?? 0) + 0.6 * (1 - e);
    });
    t.voice[k] = voice;
    t.breath[k] = breath;
    t.pitch[k] = Math.max(45, Math.min(1100, pitch));
    t.f1[k] = Math.max(mouth[0] * scale, t.pitch[k] * 1.04);
    t.f2[k] = mouth[1] * scale;
    t.f3[k] = mouth[2] * scale;
    t.nose[k] = shut ? 0.45 : 0;
    t.damped[k] = shut ? 0.3 : 0;
    t.b1[k] = shut ? 130 : 80;
    t.rd[k] = Math.max(0.35, Math.min(2.6, rd));
  }
  for (const track of [t.f1, t.f2, t.f3, t.nose, t.damped, t.b1]) glide(track, 0.03);
  return soundOfTract(t, [], { size: who.size, rough, unsteady: 1 + 0.6 * rough }, rng.fork(2));
}

/** A mouth takes time to move. */
function glide(x: Float32Array, seconds: number): void {
  const k = 1 - Math.exp(-1 / (seconds * TRACK_RATE));
  let v = x[0];
  for (let i = 0; i < x.length; i++) x[i] = v += k * (x[i] - v);
}
