import type { Rng } from '../../generate/random';
import { SOUND_RATE } from '../pcm';
import { controlOf, curve, drift, type Points } from '../dsp/control';
import { moments, takes, uneven } from '../dsp/grains';
import { Body } from '../dsp/modes';
import type { Stage } from '../dsp/stage';
import { throat, type Formant, type Throat } from '../dsp/throat';
import { Wave } from '../dsp/wave';
import {
  bedSeconds,
  count,
  defineSound,
  kind,
  lerp,
  ratio,
  seconds,
  share,
  type SoundGenerator,
} from './define';

/*
 * Animals. Mammals, crows and gulls are throats (dsp/throat.ts); songbirds whistle: one or two clean
 * tones that glide; insects are wings and combs, tones that beat.
 */

// ------------------------------------------------------------------------------------ birds

/** A whistled note: its pitch over time (shares of its length, Hz), length and how it swells. */
function whistle(
  rng: Rng,
  long: number,
  pitch: Points,
  o: { trill?: [number, number]; reed?: number; noise?: number } = {},
): Wave {
  const w = new Wave(long);
  const n = w.length;
  const wander = drift(n, rng, 20);
  const [rate, depth] = o.trill ?? [0, 0];
  const at = curve(
    n,
    pitch.map(([t, f]) => [t * long, f] as const),
    'smooth',
  );
  const f = at.map(
    (v, i) =>
      v * (1 + 0.004 * wander[i] + (rate ? depth * Math.sin((2 * Math.PI * rate * i) / SOUND_RATE) : 0)),
  );
  w.sine(f, 1).sine(
    f.map((v) => v * 2),
    0.05 + 0.5 * (o.reed ?? 0),
  );
  if (o.reed)
    w.sine(
      f.map((v) => v * 3),
      0.35 * o.reed,
    );
  if (o.noise)
    w.add(
      new Wave(long)
        .white(rng)
        .sweep(f, 8)
        .gain(6 * o.noise),
    );
  return w.shape(
    [
      [0, 0],
      [Math.min(0.012, long * 0.2), 0.9],
      [long * 0.55, 1],
      [long, 0],
    ],
    1.5,
  );
}

type Song = (rng: Rng) => { at: number; wave: Wave; gain: number }[];

/** Notes one after the other. */
const line = (notes: readonly { wait?: number; wave: Wave; gain?: number }[]) => {
  let at = 0;
  return notes.map(({ wait = 0, wave, gain = 1 }) => {
    at += wait;
    const note = { at, wave, gain };
    at += wave.seconds;
    return note;
  });
};

const caw = (
  rng: Rng,
  long: number,
  pitch: Points,
  formants: readonly Formant[],
  more: Partial<Throat> = {},
): Wave =>
  throat(rng, {
    seconds: long,
    pitch,
    formants,
    level: [
      [0, 0],
      [long * 0.12, 1],
      [long * 0.65, 0.85],
      [long, 0],
    ],
    ...more,
  });

const woodpecks = <T>(all: number, make: (i: number, all: number) => T): T[] =>
  Array.from({ length: all }, (_, i) => make(i, all));

/** What each bird says: one phrase. */
const SONGS = {
  SPARROW: (r) =>
    line(
      Array.from({ length: r.int(2, 5) }, () => {
        const f = r.range(3300, 4300);
        return {
          wait: r.range(0.09, 0.22),
          wave: whistle(
            r,
            r.range(0.06, 0.11),
            [
              [0, f],
              [0.35, f * 1.35],
              [1, f * 0.8],
            ],
            { reed: 0.5, noise: 0.15 },
          ),
          gain: r.range(0.6, 1),
        };
      }),
    ),
  BLACKBIRD: (r) => {
    // slow fluted notes, then a hurried scratchy end
    const scale = [1720, 1930, 2170, 2300, 2580, 2900];
    const flute = Array.from({ length: r.int(3, 6) }, () => {
      const f = r.pick(scale);
      const g = r.chance(0.5) ? r.pick(scale) : f;
      return {
        wait: r.range(0.01, 0.07),
        wave: whistle(
          r,
          r.range(0.12, 0.3),
          [
            [0, f * 0.97],
            [0.2, f],
            [0.6, f],
            [1, g],
          ],
          r.chance(0.25) ? { trill: [26, 0.04] } : {},
        ),
        gain: r.range(0.75, 1),
      };
    });
    const end = Array.from({ length: r.int(4, 8) }, () => {
      const f = r.range(3800, 6800);
      return {
        wait: 0.012,
        wave: whistle(
          r,
          r.range(0.03, 0.07),
          [
            [0, f],
            [1, f * r.range(0.6, 1.4)],
          ],
          { reed: 0.3, noise: 0.2 },
        ),
        gain: r.range(0.12, 0.35),
      };
    });
    return line([...flute, ...end]);
  },
  ROBIN: (r) =>
    line(
      Array.from({ length: r.int(6, 12) }, (_, i) => {
        const f = r.range(2600, 6200);
        return {
          wait: r.range(0.01, 0.06),
          wave: whistle(
            r,
            r.range(0.05, i % 3 ? 0.13 : 0.26),
            [
              [0, f],
              [0.5, f * r.range(0.75, 1.3)],
              [1, f * r.range(0.7, 1.2)],
            ],
            r.chance(0.3) ? { trill: [r.range(28, 45), 0.09] } : {},
          ),
          gain: r.range(0.35, 1),
        };
      }),
    ),
  TIT: (r) => {
    const f = r.range(4100, 4700);
    return line(
      Array.from({ length: r.int(3, 6) * 2 }, (_, i) => ({
        wait: i % 2 ? 0.02 : 0.07,
        wave: whistle(
          r,
          i % 2 ? 0.12 : 0.09,
          i % 2
            ? [
                [0, f * 0.76],
                [1, f * 0.75],
              ]
            : [
                [0, f],
                [1, f * 0.99],
              ],
          { reed: 0.1 },
        ),
      })),
    );
  },
  CUCKOO: (r) => {
    const f = r.range(660, 700);
    const call = (hz: number, long: number) =>
      whistle(
        r,
        long,
        [
          [0, hz * 0.96],
          [0.15, hz],
          [1, hz * 0.985],
        ],
        { noise: 0.02 },
      );
    return line([{ wave: call(f, 0.17) }, { wait: 0.17, wave: call(f * 0.794, 0.27), gain: 0.85 }]);
  },
  DOVE: (r) => {
    const f = r.range(440, 500);
    const coo = (long: number, top: number, wait: number, gain = 1) => ({
      wait,
      gain,
      wave: whistle(
        r,
        long,
        [
          [0, f * 0.9],
          [0.4, f * top],
          [1, f * 0.88],
        ],
        { trill: [19, 0.018], noise: 0.05 },
      ),
    });
    return line([coo(0.22, 1, 0, 0.7), coo(0.62, 1.12, 0.08), coo(0.4, 1.02, 0.12, 0.8)]);
  },
  CROW: (r) =>
    line(
      Array.from({ length: r.int(2, 3) }, () => {
        const f = r.range(480, 560);
        const long = r.range(0.24, 0.36);
        return {
          wait: r.range(0.12, 0.25),
          wave: caw(
            r,
            long,
            [
              [0, f * 0.85],
              [long * 0.3, f],
              [long, f * 0.78],
            ],
            [
              { at: 1250, width: 520, level: 1 },
              { at: 2300, width: 800, level: 0.55 },
              { at: 3900, width: 1500, level: 0.25 },
            ],
            { rough: 0.95, breath: 0.45, tilt: -3, trill: [72, 0.02, 0.45] },
          ),
        };
      }),
    ),
  SEAGULL: (r) =>
    line(
      Array.from({ length: r.int(3, 6) }, (_, i) => {
        const f = r.range(900, 1050) * (1 - 0.03 * i);
        const long = i === 0 ? 0.62 : r.range(0.24, 0.34);
        return {
          wait: 0.07,
          gain: 1 - 0.08 * i,
          wave: caw(
            r,
            long,
            [
              [0, f * 0.72],
              [long * 0.25, f * 1.25],
              [long * 0.6, f * 1.1],
              [long, f * 0.7],
            ],
            [
              { at: 1900, width: 700, level: 1 },
              { at: 3300, width: 900, level: 0.7 },
            ],
            { rough: 0.35, breath: 0.1, tilt: -4 },
          ),
        };
      }),
    ),
  DUCK: (r) =>
    line(
      Array.from({ length: r.int(2, 5) }, (_, i) => {
        const f = r.range(255, 300);
        const long = r.range(0.13, 0.2);
        return {
          wait: r.range(0.05, 0.1),
          gain: 1 - 0.1 * i,
          wave: caw(
            r,
            long,
            [
              [0, f * 1.15],
              [long, f * 0.85],
            ],
            [
              { at: 1150, width: 350, level: 1 },
              { at: 2350, width: 500, level: 0.8 },
              { at: 3500, width: 900, level: 0.3 },
            ],
            { rough: 0.6, breath: 0.12, tilt: -2.5 },
          ),
        };
      }),
    ),
  WOODPECKER: (r) => {
    const trunk = new Body(r.fork(1), { material: 'wood', size: 0.35, hollow: 0.7, damped: 0.5 });
    return woodpecks(r.int(11, 17), (i, all) => ({
      at: 0.055 * i * (1 - 0.012 * i),
      wave: trunk.hit(r, 0.6, 0.02).loud(0),
      gain: (0.6 + 0.4 * Math.sin((Math.PI * i) / all)) * r.range(0.85, 1),
    }));
  },
  CHICK: (r) =>
    line(
      Array.from({ length: r.int(3, 7) }, () => {
        const f = r.range(3300, 4100);
        return {
          wait: r.range(0.08, 0.2),
          gain: r.range(0.6, 1),
          wave: whistle(
            r,
            r.range(0.07, 0.12),
            [
              [0, f * 1.2],
              [0.4, f * 1.05],
              [1, f * 0.72],
            ],
            { reed: 0.12 },
          ),
        };
      }),
    ),
  HEN: (r) => {
    const cluck = (long: number, f: number, gain: number, wait: number) => ({
      wait,
      gain,
      wave: caw(
        r,
        long,
        [
          [0, f * 0.8],
          [long * 0.4, f * 1.15],
          [long, f * 0.85],
        ],
        [
          { at: 1050, width: 420, level: 1 },
          { at: 2100, width: 650, level: 0.5 },
        ],
        { rough: 0.45, breath: 0.14, tilt: -5 },
      ),
    });
    const notes = Array.from({ length: r.int(2, 5) }, () =>
      cluck(r.range(0.05, 0.09), r.range(330, 420), r.range(0.5, 0.8), r.range(0.12, 0.26)),
    );
    if (r.chance(0.6)) notes.push(cluck(0.42, 560, 1, 0.1));
    return line(notes);
  },
  ROOSTER: (r) => {
    // cock-a-doodle-doo
    const f = r.range(520, 600);
    const mouth: Formant[] = [
      {
        at: [
          [0, 900],
          [0.3, 1500],
          [1.4, 1150],
        ],
        width: 480,
        level: 1,
      },
      { at: 2650, width: 700, level: 0.75 },
      { at: 3900, width: 1000, level: 0.35 },
    ];
    const cry = (long: number, points: Points) =>
      caw(r, long, points, mouth, { rough: 0.4, breath: 0.1, tilt: -4 });
    return line([
      {
        wave: cry(0.17, [
          [0, f * 0.8],
          [0.17, f * 1.15],
        ]),
        gain: 0.7,
      },
      {
        wait: 0.05,
        wave: cry(0.15, [
          [0, f * 1.2],
          [0.15, f * 1.3],
        ]),
        gain: 0.8,
      },
      {
        wait: 0.03,
        wave: cry(0.32, [
          [0, f * 1.3],
          [0.12, f * 1.75],
          [0.32, f * 1.5],
        ]),
      },
      {
        wait: 0.03,
        wave: cry(0.95, [
          [0, f * 1.4],
          [0.16, f * 1.62],
          [0.5, f * 1.45],
          [0.95, f * 0.85],
        ]),
      },
    ]);
  },
} as const satisfies Record<string, Song>;
const BIRDS = Object.keys(SONGS) as [keyof typeof SONGS, ...(keyof typeof SONGS)[]];

const phraseEnd = (notes: ReturnType<Song>): number =>
  Math.max(0, ...notes.map((x) => x.at + x.wave.seconds));

/** A phrase as one wave. */
function sing(rng: Rng, bird: keyof typeof SONGS): Wave {
  const notes = SONGS[bird](rng);
  const w = new Wave(phraseEnd(notes) + 0.02);
  for (const { at, wave, gain } of notes) w.add(wave, at, gain);
  return w.loud(0);
}

const bird = defineSound({
  id: 'sfx.bird',
  label: 'Bird',
  group: 'Animals',
  about:
    'One bird near by: sparrow, blackbird, robin, tit, cuckoo, dove, crow, seagull, duck, woodpecker, chick, hen or rooster.',
  words: 'chirp tweet song call caw quack cluck crow cock chicken pigeon gull peck',
  params: {
    kind: kind(BIRDS, 'BLACKBIRD', 'Which bird'),
    phrases: count(1, 8, 'How often it says its phrase, with pauses'),
    size: share(0.5, '0 small and high … 1 large and low'),
  },
  seconds: (p) => p.phrases * 2.3 + (p.phrases - 1) * 0.8,
  level: (p) =>
    ['CROW', 'SEAGULL', 'ROOSTER'].includes(p.kind)
      ? -20
      : ['DUCK', 'HEN', 'WOODPECKER'].includes(p.kind)
        ? -23
        : -26,
  make(stage, p, rng) {
    let at = 0;
    const faster = ratio(1.45, 0.69, p.size);
    for (let i = 0; i < p.phrases; i++) {
      const w = sing(rng.fork(i), p.kind);
      const said = p.size === 0.5 ? w : w.faster(faster);
      stage.add(said, at, rng.range(0.85, 1));
      at += Math.min(2.2, said.seconds) + rng.range(0.35, 0.9);
    }
    stage.room('outdoors', 0.22);
  },
});

const FLOCKS = {
  GARDEN: ['SPARROW', 'BLACKBIRD', 'TIT', 'ROBIN'],
  FOREST: ['BLACKBIRD', 'ROBIN', 'TIT', 'CUCKOO', 'DOVE', 'WOODPECKER'],
  HARBOUR: ['SEAGULL', 'SEAGULL', 'SPARROW'],
  FARM: ['SPARROW', 'HEN', 'HEN', 'DUCK', 'CHICK', 'DOVE'],
  CROWS: ['CROW'],
} as const satisfies Record<string, readonly (keyof typeof SONGS)[]>;

/** Birds near and far, each at its own place and answering at its own pace. */
export function flock(stage: Stage, rng: Rng, place: keyof typeof FLOCKS, busy: number, db: number): void {
  const singers = Math.round(lerp(3, 11, busy));
  const kinds = FLOCKS[place];
  for (let s = 0; s < singers; s++) {
    const r = rng.fork(s + 1);
    const name = kinds[s % kinds.length];
    const far = s < 2 ? 0.25 : r.range(0.3, 1);
    const pan = r.spread(0.95);
    const pace =
      lerp(7.5, 3.6, busy) * r.range(0.8, 1.5) * (name === 'WOODPECKER' || name === 'DOVE' ? 2 : 1);
    const voices = takes(r.fork(9), 3, (q) => {
      const w = sing(q, name).faster(r.fork(4).range(0.92, 1.08));
      return w.low(ratio(12000, 2600, far)).thin(120);
    });
    const loudness = 10 ** ((db - 13 * far - (name === 'DOVE' || name === 'CUCKOO' ? 3 : 0)) / 20);
    for (const at of moments(r, stage.seconds, 1 / pace))
      stage.add(r.pick(voices), at, loudness * r.range(0.6, 1), pan);
  }
}

const birds = defineSound({
  id: 'ambience.birds',
  label: 'Birds all around',
  group: 'Animals',
  about: 'Many birds near and far: in a garden, a forest, at a harbour, on a farm, or a gathering of crows.',
  words: 'birdsong dawn morning chorus spring garden forest park gulls',
  params: {
    place: kind(['GARDEN', 'FOREST', 'HARBOUR', 'FARM', 'CROWS'], 'GARDEN', 'Where'),
    busy: share(0.5, '0 one now and then … 1 the dawn chorus'),
    seconds: bedSeconds(30),
  },
  seconds: (p) => p.seconds,
  level: (p) => lerp(-38, -31, p.busy),
  make(stage, p, rng) {
    flock(stage, rng, p.place, p.busy, 0);
    stage.room('outdoors', 0.5);
    stage.wide((side) =>
      stage
        .wave()
        .pink(rng.fork(70 + side))
        .low(900)
        .high(150)
        .loud(-25),
    );
  },
});

const owl = defineSound({
  id: 'sfx.owl',
  label: 'Owl',
  group: 'Animals',
  about: 'An owl in the night: a long hoot, a pause, a trembling answer; or a barn owl’s screech.',
  words: 'hoot night screech bird spooky',
  params: {
    kind: kind(['HOOT', 'SCREECH'], 'HOOT', 'What it says'),
    far: share(0.4, '0 on the next branch … 1 across the wood'),
  },
  channels: 2,
  seconds: (p) => (p.kind === 'HOOT' ? 4.4 : 2),
  level: (p) => lerp(p.kind === 'HOOT' ? -25 : -22, -32, p.far),
  make(stage, p, rng) {
    if (p.kind === 'HOOT') {
      const f = rng.range(370, 410);
      stage.add(
        whistle(
          rng,
          0.62,
          [
            [0, f * 0.9],
            [0.3, f * 1.04],
            [1, f * 0.96],
          ],
          { noise: 0.05 },
        ),
        0,
      );
      stage.add(
        whistle(
          rng,
          0.14,
          [
            [0, f * 0.93],
            [1, f * 0.95],
          ],
          { noise: 0.05 },
        ),
        1.7,
        0.45,
      );
      stage.add(
        whistle(
          rng,
          1.25,
          [
            [0, f * 0.95],
            [0.3, f * 1.05],
            [1, f * 0.88],
          ],
          { trill: [7.5, 0.028], noise: 0.06 },
        ).shape(
          [
            [0, 0.5],
            [0.4, 1],
            [1.25, 0.6],
          ],
          1,
        ),
        1.98,
        0.95,
      );
    } else
      stage.add(
        caw(
          rng,
          1.3,
          [
            [0, 1500],
            [0.4, 2100],
            [1.3, 1750],
          ],
          [
            { at: 2600, width: 1400, level: 1 },
            { at: 5200, width: 2600, level: 0.6 },
          ],
          { rough: 1, breath: 1.4, tilt: -4, trill: [58, 0.03, 0.3] },
        ).loud(0),
      );
    stage.each((w) => w.low(ratio(9000, 1400, p.far)));
    stage.room('outdoors', 0.4 + 0.8 * p.far);
  },
});

// ------------------------------------------------------------------------------------ insects, frogs

const crickets = defineSound({
  id: 'ambience.crickets',
  label: 'Crickets and cicadas',
  group: 'Animals',
  about: 'Insects of a summer: crickets at night, cicadas in the heat, grasshoppers in a meadow.',
  words: 'insects summer night cicada grasshopper meadow chirp heat',
  params: {
    kind: kind(['CRICKETS', 'CICADAS', 'GRASSHOPPERS'], 'CRICKETS', 'Which insects'),
    many: share(0.5, '0 a single one … 1 the whole meadow'),
    seconds: bedSeconds(20),
  },
  seconds: (p) => p.seconds,
  level: (p) => lerp(-41, -33, p.many),
  make(stage, p, rng) {
    const t = stage.seconds;
    const n = stage.length;
    const singers = Math.round(lerp(1, 12, p.many));
    for (let s = 0; s < singers; s++) {
      const r = rng.fork(s + 1);
      const pan = s ? r.spread(1) : 0.25;
      const far = s ? r.range(0.25, 1) : 0;
      const g = 10 ** ((-14 * far) / 20);
      if (p.kind === 'CICADAS') {
        // a buzz of clicks that swells for seconds
        const f = r.range(4200, 6200);
        const beat = Math.round(r.range(130, 210) * t) / t;
        const swell = drift(n, r, 0.22, true);
        const w = stage
          .wave()
          .white(r, 0.35)
          .sine(f, 0.7)
          .sine(f * 1.31, 0.35, 0.3);
        w.band(f, 2.2);
        for (let i = 0; i < n; i++) {
          const x = (beat * i) / SOUND_RATE;
          w.data[i] *= (0.35 + 0.65 * Math.exp(-5 * (x - Math.floor(x)))) * (0.45 + 0.55 * swell[i]);
        }
        stage.add(w.loud(0), 0, g, pan);
        continue;
      }
      const hopper = p.kind === 'GRASSHOPPERS';
      const f = hopper ? r.range(6000, 8500) : r.range(4000, 5100);
      // one chirp: a few strokes of the wings
      const strokes = hopper ? r.int(12, 24) : r.int(3, 4);
      const stroke = hopper ? 0.019 : r.range(0.019, 0.024);
      const calls = takes(r, 3, (q) => {
        const w = new Wave(strokes * stroke * 1.25 + 0.02);
        for (let k = 0; k < strokes; k++) {
          const one = new Wave(stroke * 0.85);
          if (hopper) one.white(q).band(f, 1.6);
          else
            one
              .sine(
                curve(one.length, [
                  [0, f * 1.01],
                  [stroke, f * 0.985],
                ]),
                1,
              )
              .sine(f * 2, 0.06);
          const x = strokes > 1 ? k / (strokes - 1) : 0;
          w.add(
            one
              .shape(
                [
                  [0, 0],
                  [stroke * 0.3, 1],
                  [stroke * 0.85, 0],
                ],
                1,
              )
              .loud(0),
            k * stroke * 1.25,
            0.55 + 0.45 * Math.sin(Math.PI * (0.25 + 0.6 * x)),
          );
        }
        return w.loud(0);
      });
      const every = t / Math.max(1, Math.round(t / (hopper ? r.range(1.1, 2.4) : r.range(0.42, 0.75))));
      const from = r.next() * every;
      const rest = drift(256, r, 0, true);
      for (let i = 0; i * every < t - 1e-6; i++) {
        // it falls silent now and then
        if (s && rest[(i * 7) % 256] > 0.75) continue;
        stage.add(r.pick(calls), from + i * every + r.spread(0.012), g * r.range(0.85, 1), pan);
      }
    }
    stage.room('outdoors', 0.25);
  },
});

/** One croak. */
function croak(rng: Rng, size: number): Wave {
  const f = ratio(210, 62, size);
  const long = lerp(0.16, 0.5, size) * rng.range(0.85, 1.15);
  const pulses = rng.range(38, 52) * lerp(1.3, 0.8, size);
  return throat(rng, {
    seconds: long,
    pitch: [
      [0, f * 0.9],
      [long * 0.6, f * 1.1],
      [long, f],
    ],
    formants: [
      {
        at: [
          [0, ratio(1000, 330, size)],
          [long, ratio(1500, 520, size)],
        ],
        width: 240,
        level: 1,
      },
      { at: ratio(2700, 1250, size), width: 420, level: 0.55 },
    ],
    level: [
      [0, 0],
      [long * 0.2, 0.8],
      [long * 0.75, 1],
      [long, 0],
    ],
    tilt: -3,
    rough: 0.5,
    breath: 0.06,
    trill: [pulses, 0.02, 0.8],
  }).loud(0);
}

const frog = defineSound({
  id: 'sfx.frog',
  label: 'Frog',
  group: 'Animals',
  about: 'A frog or a toad near by, from a tree frog to a fat bullfrog.',
  words: 'croak ribbit toad pond swamp',
  params: { croaks: count(2, 8, 'How often it croaks'), size: share(0.5, '0 a tree frog … 1 a bullfrog') },
  seconds: (p) => p.croaks * 0.75,
  level: () => -24,
  make(stage, p, rng) {
    for (let i = 0; i < p.croaks; i++) {
      stage.add(croak(rng, p.size), i * 0.7 + rng.range(0, 0.05), rng.range(0.8, 1));
      if (p.size < 0.7)
        stage.add(
          croak(rng, Math.max(0, p.size - 0.2)).faster(1.2),
          i * 0.7 + 0.24 + rng.range(0, 0.03),
          0.75,
        );
    }
    stage.room('outdoors', 0.2);
  },
});

const frogs = defineSound({
  id: 'ambience.frogs',
  label: 'Frog pond',
  group: 'Animals',
  about: 'A pond full of frogs in the evening, in waves of croaking.',
  words: 'pond swamp marsh toads croaking night evening',
  params: { many: share(0.5, '0 a few … 1 hundreds'), seconds: bedSeconds(24) },
  seconds: (p) => p.seconds,
  level: (p) => lerp(-37, -30, p.many),
  make(stage, p, rng) {
    const swell = drift(stage.length, rng.fork(50), 0.25, true);
    const singers = Math.round(lerp(4, 14, p.many));
    for (let s = 0; s < singers; s++) {
      const r = rng.fork(s + 1);
      const size = r.next();
      const set = takes(r, 3, (q) => croak(q, size));
      const far = s ? r.next() : 0;
      const pan = r.spread(1);
      const rate = r.range(0.6, 1.7);
      for (const at of moments(
        r,
        stage.seconds,
        (x) =>
          rate *
          (0.25 + 0.75 * Math.max(0, 0.5 + swell[Math.min(stage.length - 1, Math.floor(x * SOUND_RATE))])),
        rate,
      ))
        stage.add(r.pick(set), at, 10 ** ((-13 * far) / 20) * r.range(0.6, 1), pan);
    }
    stage.wide((side) =>
      stage
        .wave()
        .pink(rng.fork(60 + side))
        .low(600)
        .high(90)
        .loud(-14),
    );
    stage.room('outdoors', 0.45);
  },
});

const bee = defineSound({
  id: 'sfx.insect',
  label: 'Flying insect',
  group: 'Animals',
  about: 'A bee, a fly, a mosquito, a dragonfly or a whole swarm: it hovers (loops), or flies past the ear.',
  words: 'bee fly mosquito bumblebee swarm hive buzz wasp dragonfly',
  params: {
    kind: kind(['BEE', 'FLY', 'MOSQUITO', 'DRAGONFLY', 'SWARM'], 'BEE', 'What flies'),
    action: kind(
      ['HOVER', 'PASS'],
      'HOVER',
      'HOVER goes on and can be looped; the accent of PASS is the moment it is nearest',
    ),
    seconds: seconds(5, 0.6, 40),
  },
  channels: 2,
  loops: (p) => p.action === 'HOVER',
  seconds: (p) => p.seconds,
  level: (p) => (p.kind === 'MOSQUITO' ? -36 : p.kind === 'SWARM' ? -26 : -31),
  make(stage, p, rng) {
    const n = stage.length;
    const loop = stage.loop;
    const wings = { BEE: 215, FLY: 185, MOSQUITO: 560, DRAGONFLY: 42, SWARM: 225 }[p.kind];
    const one = (r: Rng) => {
      const turn = drift(n, r, 1.6, loop);
      const quick = drift(n, r, 11, loop);
      const own = r.range(0.9, 1.12);
      const f = controlOf(n, (i) => wings * own * (1 + 0.12 * turn[i % n] + 0.02 * quick[i % n]));
      const w = stage.wave().saw(f, 0.6, r.next()).pulse(f, 0.3, 0.3, r.next());
      if (p.kind === 'DRAGONFLY')
        w.add(stage.wave().white(r).band(2600, 0.6).times(stage.wave().saw(f, 1).data).gain(1.5));
      w.peak(wings * 4.5, 7, 1.2)
        .low(wings * 16)
        .high(wings * 0.9);
      for (let i = 0; i < n; i++) w.data[i] *= 0.7 + 0.25 * turn[i] + 0.12 * quick[i];
      return w.loud(0);
    };
    if (p.action === 'PASS') {
      const w = one(rng.fork(1));
      stage.pass(w, { speed: rng.chance(0.5) ? 3.2 : -3.2, near: 0.35, at: p.seconds * 0.5, bend: 1.5 });
      stage.each((x) => x.fade(p.seconds * 0.12));
      return p.seconds * 0.5;
    }
    const all = p.kind === 'SWARM' ? 14 : 1;
    for (let s = 0; s < all; s++) {
      const r = rng.fork(s + 1);
      const way = drift(n, r, 0.55, loop);
      const near = drift(n, r, 0.7, loop);
      stage.move(
        one(r),
        controlOf(n, (i) => 0.65 + 0.35 * near[i % n]),
        controlOf(n, (i) => 0.75 * way[i % n]),
      );
    }
    return 0;
  },
});

// ------------------------------------------------------------------------------------ four legs

const DOGS = ['BARK', 'YAP', 'GROWL', 'WHINE', 'HOWL', 'PANT'] as const;

const dog = defineSound({
  id: 'sfx.dog',
  label: 'Dog',
  group: 'Animals',
  about: 'A dog barks, yaps, growls, whines, howls or pants; from a lap dog to a hound.',
  words: 'bark woof puppy wolf howl hound growl pant',
  params: {
    kind: kind(DOGS, 'BARK', 'What it does'),
    times: count(2, 12, 'Barks, yaps, whines or breaths'),
    size: share(0.5, '0 a puppy … 1 a hound'),
  },
  seconds: (p) =>
    ({ BARK: 0.46, YAP: 0.3, GROWL: 1.5, WHINE: 0.8, HOWL: 2.9, PANT: 0.42 })[p.kind] * p.times + 0.4,
  level: (p) => ({ BARK: -17, YAP: -20, GROWL: -24, WHINE: -26, HOWL: -20, PANT: -33 })[p.kind],
  make(stage, p, rng) {
    // a larger dog: lower voice, longer mouth
    const f0 = ratio(560, 210, p.size);
    const mouth = ratio(1.5, 0.78, p.size);
    const each = (stage.seconds - 0.4) / p.times;
    for (let i = 0; i < p.times; i++) {
      const r = rng.fork(i + 1);
      const at = i * each + r.range(0, 0.12) * each;
      const f = f0 * r.range(0.93, 1.07);
      let w: Wave;
      if (p.kind === 'BARK' || p.kind === 'YAP') {
        const yap = p.kind === 'YAP';
        const long = (yap ? 0.12 : 0.2) * r.range(0.9, 1.15) * lerp(0.85, 1.2, p.size);
        const g = f * (yap ? 1.5 : 1);
        w = throat(r, {
          seconds: long,
          pitch: [
            [0, g * 0.75],
            [long * 0.28, g * 1.35],
            [long, g * 0.7],
          ],
          formants: [
            {
              at: [
                [0, 480 * mouth],
                [long * 0.3, 1050 * mouth],
                [long, 560 * mouth],
              ],
              width: 260,
              level: 1,
            },
            {
              at: [
                [0, 1150 * mouth],
                [long * 0.3, 1750 * mouth],
                [long, 1100 * mouth],
              ],
              width: 380,
              level: 0.8,
            },
            { at: 2900 * mouth, width: 700, level: 0.4 },
          ],
          level: [
            [0, 0],
            [long * 0.1, 0.9],
            [long * 0.35, 1],
            [long * 0.7, 0.4],
            [long, 0],
          ],
          tilt: -5,
          rough: 0.75,
          breath: [
            [0, 0.7],
            [long * 0.2, 0.25],
            [long, 0.8],
          ],
        });
        w.add(
          new Wave(0.03)
            .white(r)
            .band(900 * mouth, 0.6)
            .percuss(0.001, 0.025)
            .loud(-22),
        );
      } else if (p.kind === 'GROWL') {
        const long = each * 0.92;
        w = throat(r, {
          seconds: long,
          pitch: [
            [0, f * 0.3],
            [long * 0.5, f * 0.37],
            [long, f * 0.28],
          ],
          formants: [
            { at: 420 * mouth, width: 260, level: 1 },
            { at: 1150 * mouth, width: 420, level: 0.6 },
            { at: 2300 * mouth, width: 700, level: 0.25 },
          ],
          level: [
            [0, 0],
            [long * 0.2, 0.8],
            [long * 0.7, 1],
            [long, 0],
          ],
          tilt: -3,
          rough: 1,
          breath: 0.45,
          trill: [27, 0.03, 0.6],
        });
      } else if (p.kind === 'WHINE') {
        const long = each * r.range(0.6, 0.85);
        w = throat(r, {
          seconds: long,
          pitch: [
            [0, f * 2],
            [long * 0.3, f * 2.8],
            [long, f * 1.9],
          ],
          formants: [{ at: 1500 * mouth, width: 900, level: 1 }],
          level: [
            [0, 0],
            [long * 0.25, 0.9],
            [long * 0.6, 0.6],
            [long, 0],
          ],
          tilt: -12,
          rough: 0.35,
          breath: 0.05,
          trill: [9, 0.03, 0.2],
        });
      } else if (p.kind === 'HOWL') {
        const long = each * 0.93;
        w = throat(r, {
          seconds: long,
          pitch: [
            [0, f * 0.9],
            [long * 0.18, f * 1.75],
            [long * 0.6, f * 1.68],
            [long, f * 1.05],
          ],
          formants: [
            {
              at: [
                [0, 520 * mouth],
                [long * 0.2, 760 * mouth],
                [long, 470 * mouth],
              ],
              width: 220,
              level: 1,
            },
            { at: 1300 * mouth, width: 420, level: 0.3 },
          ],
          level: [
            [0, 0],
            [long * 0.12, 0.8],
            [long * 0.5, 1],
            [long * 0.8, 0.7],
            [long, 0],
          ],
          tilt: -9,
          rough: 0.2,
          breath: 0.05,
          trill: [5, 0.008, 0.05],
        });
      } else {
        const long = each * 0.92;
        const out = i % 2 === 0;
        w = new Wave(long)
          .white(r)
          .band((out ? 1500 : 2300) * mouth, 0.8)
          .shape([
            [0, 0],
            [long * 0.35, 1],
            [long, 0],
          ]);
        w.add(
          new Wave(long)
            .white(r)
            .band((out ? 3400 : 4600) * mouth, 1)
            .shape([
              [0, 0],
              [long * 0.35, 1],
              [long, 0],
            ]),
          0,
          0.5,
        );
      }
      stage.add(w.loud(0), at, r.range(0.82, 1));
    }
    if (p.kind === 'HOWL') stage.room('outdoors', 0.8);
    else stage.room('outdoors', 0.12);
  },
});

const cat = defineSound({
  id: 'sfx.cat',
  label: 'Cat',
  group: 'Animals',
  about: 'A cat meows, purrs (loops), hisses, chirps, or wails at another cat.',
  words: 'meow miaow purr hiss kitten yowl mew',
  params: {
    kind: kind(['MEOW', 'MEW', 'PURR', 'HISS', 'YOWL'], 'MEOW', 'What it does'),
    seconds: seconds(0.9, 0.25, 20, 'Length in seconds (a purr goes round)'),
    size: share(0.45, '0 a kitten … 1 a fat tomcat'),
  },
  loops: (p) => p.kind === 'PURR',
  seconds: (p) => (p.kind === 'PURR' ? Math.max(2.4, p.seconds) : p.seconds + 0.12),
  level: (p) => ({ MEOW: -21, MEW: -25, PURR: -35, HISS: -23, YOWL: -19 })[p.kind],
  make(stage, p, rng) {
    const mouth = ratio(1.4, 0.82, p.size);
    const f = ratio(880, 430, p.size);
    const t = p.seconds;
    if (p.kind === 'PURR') {
      // about 25 beats a second, louder breathing out than in
      const breaths = Math.max(1, Math.round(stage.seconds / 1.9));
      const every = stage.seconds / breaths;
      const beats = Math.round((every / 2) * 26);
      const set = takes(rng, 7, (r) => {
        const w = new Wave(0.05)
          .white(r)
          .band(r.range(260, 420) * mouth, 1.1)
          .percuss(0.003, 0.045);
        return w
          .add(
            new Wave(0.05)
              .white(r)
              .band(1500 * mouth, 0.7)
              .percuss(0.002, 0.03)
              .loud(-11),
          )
          .add(new Wave(0.05).sine(118, 0.6).percuss(0.004, 0.045).loud(-17))
          .loud(0);
      });
      for (let b = 0; b < breaths; b++)
        for (const half of [0, 1])
          for (let k = 0; k < beats; k++) {
            const x = (k + 0.5) / beats;
            const at = (b + half * 0.5) * every + (x * every) / 2;
            stage.add(
              rng.pick(set),
              at + rng.range(0, 0.003),
              (half ? 0.6 : 1) * Math.sin(Math.PI * x) ** 0.6 * rng.range(0.8, 1),
            );
          }
      return;
    }
    if (p.kind === 'HISS') {
      const w = new Wave(t)
        .white(rng)
        .high(1400)
        .peak(3600 * mouth, 9, 0.8)
        .peak(7000, 5, 1);
      const spit = drift(w.length, rng, 26);
      for (let i = 0; i < w.length; i++) w.data[i] *= 0.8 + 0.2 * spit[i];
      stage.add(
        w
          .shape([
            [0, 0],
            [0.03, 1],
            [t * 0.6, 0.6],
            [t, 0],
          ])
          .loud(0),
      );
      return;
    }
    const yowl = p.kind === 'YOWL';
    const mew = p.kind === 'MEW';
    // m – i – a – o – w: the mouth opens and closes again
    const w = throat(rng, {
      seconds: t,
      pitch: yowl
        ? [
            [0, f * 0.8],
            [t * 0.3, f * 1.1],
            [t * 0.55, f * 0.95],
            [t * 0.8, f * 1.2],
            [t, f * 0.7],
          ]
        : mew
          ? [
              [0, f * 1.2],
              [t * 0.35, f * 1.45],
              [t, f * 1.15],
            ]
          : [
              [0, f * 0.88],
              [t * 0.28, f * 1.14],
              [t * 0.6, f],
              [t, f * 0.72],
            ],
      formants: [
        {
          at: [
            [0, 380 * mouth],
            [t * 0.2, 560 * mouth],
            [t * 0.45, 1080 * mouth],
            [t * 0.75, 780 * mouth],
            [t, 430 * mouth],
          ],
          width: 230,
          level: 1,
        },
        {
          at: [
            [0, 1500 * mouth],
            [t * 0.2, 2500 * mouth],
            [t * 0.45, 1900 * mouth],
            [t * 0.8, 1150 * mouth],
            [t, 900 * mouth],
          ],
          width: 330,
          level: 0.8,
        },
        { at: 3500 * mouth, width: 700, level: 0.4 },
      ],
      level: [
        [0, 0],
        [t * 0.12, 0.55],
        [t * 0.35, 1],
        [t * 0.7, 0.75],
        [t, 0],
      ],
      tilt: yowl ? -4 : -6.5,
      rough: yowl ? 0.6 : 0.22,
      breath: 0.06,
      trill: yowl ? [6, 0.03, 0.2] : undefined,
    });
    stage.add(w.loud(0));
    stage.room('room', 0.1);
  },
});

const horse = defineSound({
  id: 'sfx.horse',
  label: 'Horse',
  group: 'Animals',
  about: 'A horse neighs, nickers softly or snorts. (Its hooves are sfx.footsteps with shoe HOOVES.)',
  words: 'neigh whinny snort pony nicker stable',
  params: {
    kind: kind(['NEIGH', 'NICKER', 'SNORT'], 'NEIGH', 'What it does'),
    size: share(0.6, '0 a pony … 1 a draught horse'),
  },
  seconds: (p) => ({ NEIGH: 2.3, NICKER: 1.1, SNORT: 0.9 })[p.kind],
  level: (p) => ({ NEIGH: -18, NICKER: -26, SNORT: -23 })[p.kind],
  make(stage, p, rng) {
    const m = ratio(1.3, 0.85, p.size);
    if (p.kind === 'SNORT') {
      // lips that flap in the breath
      const w = new Wave(0.75)
        .white(rng)
        .low(3400 * m)
        .high(180);
      const f = curve(w.length, [
        [0, 17],
        [0.2, 27],
        [0.75, 13],
      ]);
      const flap = new Wave(0.75).saw(f, 1);
      const rough = drift(w.length, rng, 50);
      for (let i = 0; i < w.length; i++)
        w.data[i] *= Math.max(0, 0.42 - 0.55 * flap.data[i] + 0.25 * rough[i]);
      w.peak(620 * m, 9, 0.9).peak(1900 * m, 5, 1);
      stage.add(
        w
          .shape([
            [0, 0],
            [0.04, 1],
            [0.35, 0.7],
            [0.75, 0],
          ])
          .loud(0),
      );
      stage.room('outdoors', 0.12);
      return;
    }
    const neigh = p.kind === 'NEIGH';
    const t = neigh ? 2.05 : 0.95;
    const w = throat(rng, {
      seconds: t,
      pitch: neigh
        ? [
            [0, 700 * m],
            [0.18, 1350 * m],
            [0.7, 1050 * m],
            [1.4, 640 * m],
            [t, 330 * m],
          ]
        : [
            [0, 120 * m],
            [0.3, 165 * m],
            [t, 105 * m],
          ],
      formants: [
        {
          at: [
            [0, 900 * m],
            [t * 0.3, 1500 * m],
            [t, 700 * m],
          ],
          width: 420,
          level: 1,
        },
        {
          at: [
            [0, 2100 * m],
            [t * 0.3, 2900 * m],
            [t, 1900 * m],
          ],
          width: 600,
          level: 0.7,
        },
        { at: 420 * m, width: 200, level: neigh ? 0.3 : 1.2 },
      ],
      level: [
        [0, 0],
        [t * 0.07, 0.9],
        [t * 0.4, 1],
        [t * 0.75, 0.6],
        [t, 0],
      ],
      tilt: neigh ? -5 : -5,
      rough: 0.5,
      breath: neigh
        ? [
            [0, 0.1],
            [t * 0.6, 0.15],
            [t, 0.7],
          ]
        : 0.2,
      // it shakes: that is what makes a neigh
      trill: neigh ? [11.5, 0.055, 0.55] : [17, 0.05, 0.8],
    });
    stage.add(w.loud(0));
    stage.room('outdoors', 0.25);
  },
});

const FARM = {
  COW: {
    t: 1.9,
    f: 128,
    pitch: [
      [0, 0.86],
      [0.25, 1.05],
      [0.65, 1.12],
      [1, 0.8],
    ],
    a: [
      [0, 260],
      [0.22, 340],
      [0.45, 620],
      [0.85, 560],
      [1, 380],
    ],
    b: [
      [0, 750],
      [0.3, 900],
      [0.5, 1150],
      [1, 900],
    ],
    c: 2500,
    tilt: -7.5,
    rough: 0.35,
    trill: [0, 0, 0],
  },
  SHEEP: {
    t: 0.95,
    f: 265,
    pitch: [
      [0, 0.95],
      [0.2, 1.08],
      [1, 0.88],
    ],
    a: [
      [0, 420],
      [0.15, 720],
      [1, 640],
    ],
    b: [
      [0, 1400],
      [0.2, 1750],
      [1, 1600],
    ],
    c: 2700,
    tilt: -3.5,
    rough: 0.35,
    trill: [8.5, 0.035, 0.5],
  },
  GOAT: {
    t: 0.8,
    f: 390,
    pitch: [
      [0, 0.9],
      [0.2, 1.12],
      [1, 0.85],
    ],
    a: [
      [0, 520],
      [0.15, 850],
      [1, 760],
    ],
    b: [
      [0, 1600],
      [0.2, 2000],
      [1, 1800],
    ],
    c: 3200,
    tilt: -3,
    rough: 0.4,
    trill: [11, 0.05, 0.62],
  },
  PIG: {
    t: 0.42,
    f: 95,
    pitch: [
      [0, 0.8],
      [0.4, 1.15],
      [1, 0.85],
    ],
    a: [
      [0, 420],
      [0.5, 640],
      [1, 420],
    ],
    b: [
      [0, 1150],
      [0.5, 1500],
      [1, 1200],
    ],
    c: 2600,
    tilt: -2.5,
    rough: 1,
    trill: [31, 0.05, 0.75],
  },
  DONKEY: {
    t: 0.85,
    f: 330,
    pitch: [
      [0, 0.8],
      [0.4, 1.2],
      [1, 1],
    ],
    a: [
      [0, 700],
      [0.5, 1050],
      [1, 900],
    ],
    b: [
      [0, 1500],
      [1, 1700],
    ],
    c: 2900,
    tilt: -2.5,
    rough: 0.9,
    trill: [24, 0.03, 0.35],
  },
} as const;
const FARM_KINDS = Object.keys(FARM) as [keyof typeof FARM, ...(keyof typeof FARM)[]];

const farm = defineSound({
  id: 'sfx.farm_animal',
  label: 'Farm animal',
  group: 'Animals',
  about:
    'A cow moos, a sheep or a goat bleats, a pig grunts, a donkey brays. (Hens, ducks and roosters are sfx.bird.)',
  words: 'cow moo sheep baa lamb goat pig oink grunt donkey hee-haw bleat cattle barn',
  params: {
    kind: kind(FARM_KINDS, 'COW', 'Which animal'),
    times: count(1, 8, 'How often'),
    size: share(0.6, '0 a calf or a lamb … 1 full grown and heavy'),
  },
  seconds: (p) => p.times * (FARM[p.kind].t * (p.kind === 'DONKEY' ? 2 : 1) + 0.25) + 0.25,
  level: (p) => ({ COW: -19, SHEEP: -20, GOAT: -20, PIG: -23, DONKEY: -17 })[p.kind],
  make(stage, p, rng) {
    const s = FARM[p.kind];
    const m = ratio(1.55, 0.82, p.size);
    const at = (points: Points, t: number, k: number): Points =>
      points.map(([x, v]) => [x * t, v * k] as const);
    const each = (stage.seconds - 0.25) / p.times;
    for (let i = 0; i < p.times; i++) {
      const r = rng.fork(i + 1);
      const voice = (t: number, f: number, more: Partial<Throat> = {}) =>
        throat(r, {
          seconds: t,
          pitch: at(s.pitch, t, f * r.range(0.95, 1.05)),
          formants: [
            { at: at(s.a, t, m ** 0.6), width: 190, level: 1 },
            { at: at(s.b, t, m ** 0.6), width: 320, level: 0.7 },
            { at: s.c * m ** 0.5, width: 700, level: 0.35 },
          ],
          level: [
            [0, 0],
            [t * 0.1, 0.75],
            [t * 0.4, 1],
            [t * 0.8, 0.8],
            [t, 0],
          ],
          tilt: s.tilt,
          rough: s.rough,
          breath: 0.12,
          trill: s.trill,
          ...more,
        }).loud(0);
      const t = s.t * r.range(0.9, 1.08);
      if (p.kind === 'DONKEY') {
        // hee (breathing in, high and thin) – haw (out, low and loud)
        stage.add(voice(t * 0.75, s.f * 2.1 * m, { breath: 0.6, tilt: -5 }), i * each, 0.6);
        stage.add(voice(t, s.f * m, { breath: 0.2 }), i * each + t * 0.85, 1);
      } else stage.add(voice(t, s.f * m), i * each + r.range(0, 0.08), r.range(0.85, 1));
    }
    stage.room('outdoors', 0.22);
  },
});

const CREATURE = ['ROAR', 'GROWL', 'GRUNT', 'SQUEAL', 'PURR', 'CHATTER', 'SNIFF'] as const;

const creature = defineSound({
  id: 'sfx.creature',
  label: 'Creature',
  group: 'Animals',
  about:
    'A creature that does not exist, by its size: a dragon’s roar, a monster’s growl, a small beast’s squeal, chatter and purr, a sniffing nose.',
  words: 'monster dragon beast dinosaur roar alien mouse squirrel critter goblin troll lion bear',
  params: {
    kind: kind(CREATURE, 'ROAR', 'What it does'),
    size: share(0.7, '0 a mouse … 0.5 a dog … 1 a dragon'),
    mood: share(0.5, '0 friendly … 1 furious'),
    seconds: seconds(1.6, 0.2, 8),
  },
  channels: 2,
  seconds: (p) => p.seconds + lerp(0.1, 0.9, p.size),
  level: (p) =>
    p.kind === 'SNIFF' ? -30 : p.kind === 'PURR' ? -28 : lerp(-26, p.kind === 'ROAR' ? -12 : -18, p.size),
  make(stage, p, rng) {
    const t = p.seconds;
    const f0 = ratio(1300, 48, p.size);
    const m = ratio(3.4, 0.42, p.size);
    const rough = lerp(0.35, 1, p.mood);
    const voice = (
      o: {
        t: number;
        pitch: Points;
        open: Points;
        level?: Points;
        breath?: number;
        trill?: readonly [number, number, number];
        tilt?: number;
      },
      r: Rng,
    ) =>
      throat(r, {
        seconds: o.t,
        pitch: o.pitch.map(([x, v]) => [x * o.t, v * f0] as const),
        formants: [
          { at: o.open.map(([x, v]) => [x * o.t, (380 + 700 * v) * m] as const), width: 300 * m, level: 1 },
          {
            at: o.open.map(([x, v]) => [x * o.t, (1150 + 550 * v) * m] as const),
            width: 420 * m,
            level: 0.75,
          },
          { at: 3000 * m, width: 900 * m, level: 0.4 },
        ],
        level: (
          o.level ?? [
            [0, 0],
            [0.12, 0.85],
            [0.4, 1],
            [0.75, 0.75],
            [1, 0],
          ]
        ).map(([x, v]) => [x * o.t, v] as const),
        tilt: o.tilt ?? lerp(-6, -3, p.mood),
        rough,
        breath: o.breath ?? 0.3,
        trill: o.trill,
      }).loud(0);
    if (p.kind === 'ROAR' || p.kind === 'GROWL' || p.kind === 'GRUNT') {
      const roar = p.kind === 'ROAR';
      const long = p.kind === 'GRUNT' ? Math.min(t, 0.5) : t;
      const beat = ratio(60, 21, p.size);
      const main = voice(
        {
          t: long,
          pitch: roar
            ? [
                [0, 0.8],
                [0.25, 1.5],
                [0.6, 1.3],
                [1, 0.7],
              ]
            : [
                [0, 0.9],
                [0.5, 1.1],
                [1, 0.8],
              ],
          open: roar
            ? [
                [0, 0],
                [0.25, 1],
                [0.7, 0.8],
                [1, 0.1],
              ]
            : [
                [0, 0.05],
                [0.5, 0.25],
                [1, 0],
              ],
          trill: [beat, 0.03, roar ? 0.35 : 0.65],
          breath: roar ? 0.6 : 0.4,
        },
        rng.fork(1),
      );
      stage.add(main);
      // a second throat below and a scream above make it larger than any animal
      if (p.size > 0.35) {
        stage.add(main.faster(0.62).fade(0.02, 0.1).loud(-3), 0.01, 1, -0.25);
        if (roar)
          stage.add(
            voice(
              {
                t: long * 0.9,
                pitch: [
                  [0, 3],
                  [0.3, 5.2],
                  [1, 2.4],
                ],
                open: [
                  [0, 0.5],
                  [0.4, 1],
                  [1, 0.3],
                ],
                breath: 0.8,
              },
              rng.fork(2),
            ).loud(-9),
            0.03,
            p.mood * 1.4,
            0.3,
          );
      }
      stage.each((w) => w.drive(1 + 1.2 * p.mood));
      stage.room(p.size > 0.6 ? 'hall' : 'outdoors', 0.12 + 0.25 * p.size);
      return;
    }
    if (p.kind === 'SNIFF') {
      const n = Math.max(1, Math.round(t / 0.28));
      for (let i = 0; i < n; i++) {
        const long = rng.range(0.1, 0.18);
        const w = new Wave(long)
          .white(rng)
          .band(1500 * m ** 0.6, 0.9)
          .add(new Wave(long).white(rng).band(3900 * m ** 0.5, 1.2), 0, 0.6);
        stage.add(
          w
            .shape([
              [0, 0],
              [long * 0.6, 1],
              [long, 0],
            ])
            .loud(0),
          (i * t) / n,
          rng.range(0.7, 1),
          rng.spread(0.15),
        );
      }
      return;
    }
    if (p.kind === 'PURR') {
      stage.add(
        voice(
          {
            t,
            pitch: [
              [0, 0.7],
              [0.5, 0.85],
              [1, 0.7],
            ],
            open: [
              [0, 0.05],
              [0.5, 0.2],
              [1, 0],
            ],
            trill: [ratio(34, 17, p.size), 0.04, 0.85],
            breath: 0.25,
            tilt: -8,
          },
          rng,
        ),
      );
      return;
    }
    if (p.kind === 'SQUEAL') {
      stage.add(
        voice(
          {
            t,
            pitch: [
              [0, 1.2],
              [0.2, 2.3],
              [0.6, 2],
              [1, 1.1],
            ],
            open: [
              [0, 0.3],
              [0.3, 1],
              [1, 0.4],
            ],
            breath: 0.12,
            trill: [14, 0.05 * p.mood, 0.1],
          },
          rng,
        ),
      );
      stage.room('room', 0.12);
      return;
    }
    // chatter: short syllables that go up and down like talk
    for (let at = 0; at < t - 0.06;) {
      const long = Math.min(t - at, rng.range(0.06, 0.16));
      const a = rng.range(0.9, 1.9);
      stage.add(
        voice(
          {
            t: long,
            pitch: [
              [0, a],
              [0.4, a * rng.range(1, 1.4)],
              [1, a * rng.range(0.7, 1.1)],
            ],
            open: [
              [0, 0.1],
              [0.4, rng.next()],
              [1, 0.1],
            ],
            breath: 0.1,
          },
          rng.fork(Math.round(at * 1000)),
        ),
        at,
        uneven(rng, 0.7),
        rng.spread(0.1),
      );
      at += long + (rng.chance(0.22) ? rng.range(0.12, 0.25) : 0.02);
    }
    stage.room('room', 0.12);
  },
});

export const ANIMAL_SOUNDS: readonly SoundGenerator[] = [
  bird,
  birds,
  owl,
  crickets,
  frog,
  frogs,
  bee,
  dog,
  cat,
  horse,
  farm,
  creature,
];
