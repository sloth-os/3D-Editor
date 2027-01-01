import { z } from 'zod';
import type { Rng } from '../../generate/random';
import { controlOf, curve, drift, type Points } from '../dsp/control';
import { moments, takes, uneven } from '../dsp/grains';
import { Body, thud } from '../dsp/modes';
import type { Stage } from '../dsp/stage';
import { throat, type Formant } from '../dsp/throat';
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
import { squelch } from './steps';

/*
 * People: many at once (a crowd is made of voices whose words nobody can make out), and what one body
 * does without speaking: breath, heart, mouth. Spoken lines are the voice generators' work.
 */

/** Vowels: their first three resonances for a grown man; others are scaled. */
const VOWELS = {
  a: [740, 1180, 2600],
  e: [500, 1850, 2550],
  i: [290, 2250, 2900],
  o: [430, 850, 2500],
  u: [320, 760, 2400],
  // the plain sound between them
  x: [520, 1430, 2500],
} as const;
type Vowel = keyof typeof VOWELS;

interface Person {
  pitch: number;
  /** Length of the throat: 1 a man, 0.87 a woman, 0.72 a child. */
  size: number;
  rough: number;
}

const person = (rng: Rng, children = 0): Person => {
  if (rng.chance(children)) return { pitch: rng.range(260, 350), size: rng.range(0.68, 0.78), rough: 0.2 };
  return rng.chance(0.5)
    ? { pitch: rng.range(95, 140), size: rng.range(0.95, 1.06), rough: rng.range(0.2, 0.45) }
    : { pitch: rng.range(180, 240), size: rng.range(0.83, 0.92), rough: rng.range(0.15, 0.3) };
};

/** Formants that move through vowels at given times. */
function through(who: Person, vowels: readonly (readonly [number, Vowel])[]): Formant[] {
  return [0, 1, 2].map((k) => ({
    at: vowels.map(([t, v]) => [t, VOWELS[v][k] / who.size] as const),
    width: [90, 130, 210][k] / who.size,
    level: [1, 0.7, 0.35][k],
  }));
}

/** A piece of talk without words: syllables with a melody that falls, and the noises between them. */
function mumble(rng: Rng, who: Person, long: number, lively: number, top: number): Wave {
  const vowels: [number, Vowel][] = [];
  const level: [number, number][] = [[0, 0]];
  const pitch: [number, number][] = [];
  const noises: [number, number][] = [];
  for (let t = 0; t < long - 0.1;) {
    const s = rng.range(0.11, 0.24);
    const strong = rng.chance(0.35);
    vowels.push([t + s * 0.3, rng.pick(['a', 'e', 'i', 'o', 'u', 'x', 'x'] as const)]);
    level.push([t + s * 0.35, strong ? 1 : 0.62], [t + s * 0.85, 0.12]);
    pitch.push([
      t + s * 0.4,
      who.pitch *
        (1.12 - (0.25 * t) / long + (strong ? 0.28 * lively : 0) + rng.spread(0.07 + 0.12 * lively)),
    ]);
    if (rng.chance(0.4)) noises.push([t + s * 0.9, rng.range(0.03, 0.09)]);
    t += s;
  }
  level.push([long, 0]);
  const w = throat(rng, {
    seconds: long,
    pitch,
    formants: through(who, vowels),
    level,
    tilt: -8,
    rough: who.rough,
    breath: 0.06,
    top,
  }).loud(0);
  for (const [at, s] of noises)
    w.add(
      new Wave(s)
        .white(rng)
        .band(rng.range(2600, 5600), 1)
        .fade(s * 0.4)
        .loud(-17),
      at,
    );
  return w;
}

/** A bed of talk: people near and far, a few of whom could almost be understood. */
export function crowdTalk(
  stage: Stage,
  rng: Rng,
  many: number,
  lively: number,
  children: number,
  db: number,
): void {
  const people = Math.round(ratio(3, 17, many));
  for (let s = 0; s < people; s++) {
    const r = rng.fork(s + 1);
    const who = person(r, children);
    const far = s < 2 ? 0.35 : r.range(0.4, 1);
    const cut = ratio(4200, 1100, far);
    // three pieces said again and again in another order
    const said = takes(r, 3, (q) => mumble(q, who, q.range(0.8, 2.4), lively, cut * 1.7).low(cut));
    const pan = r.spread(0.95);
    const g = 10 ** ((db - 12 * far) / 20);
    for (let t = r.range(0, 3); t < stage.seconds;) {
      const w = r.pick(said);
      stage.add(w, t, g * r.range(0.6, 1), pan);
      t += w.seconds + r.range(0.3, lerp(4, 1.6, many));
    }
  }
}

const crowd = defineSound({
  id: 'ambience.crowd',
  label: 'Crowd',
  group: 'People',
  about:
    'People talking, none of whom can be understood: a few in a room, a café with cups, a market, a playground, a stadium.',
  words:
    'murmur walla chatter people restaurant cafe bar market party audience children playground school talking',
  params: {
    place: kind(['ROOM', 'CAFE', 'MARKET', 'PLAYGROUND', 'STADIUM'], 'CAFE', 'Where they are'),
    many: share(0.5, '0 a handful … 1 hundreds'),
    lively: share(0.4, '0 hushed … 1 excited'),
    seconds: bedSeconds(24),
  },
  seconds: (p) => p.seconds,
  level: (p) => lerp(-37, -27, p.many * 0.6 + p.lively * 0.4) + (p.place === 'STADIUM' ? 4 : 0),
  make(stage, p, rng) {
    const n = stage.length;
    const kids = p.place === 'PLAYGROUND' ? 0.95 : p.place === 'MARKET' ? 0.15 : 0.04;
    crowdTalk(stage, rng.fork(1), p.many, p.lively, kids, 0);
    // the many behind them melt into a hum with the colour of voices
    const hum = (side: number) => {
      const r = rng.fork(40 + side);
      const w = stage.wave();
      for (const [f, q, g] of [
        [330, 1.1, 1],
        [620, 1.4, 0.8],
        [1250, 1.2, 0.35],
        [2500, 1, 0.12],
      ]) {
        const part = stage
          .wave()
          .pink(r)
          .band(f * (p.place === 'PLAYGROUND' ? 1.5 : 1), q);
        const beat = drift(n, r, 3.4, true);
        for (let i = 0; i < n; i++) part.data[i] *= g * (0.72 + 0.28 * beat[i]);
        w.add(part);
      }
      return w.loud(lerp(-20, p.place === 'STADIUM' ? 2 : -8, p.many));
    };
    stage.wide(hum);
    if (p.place === 'PLAYGROUND' || p.place === 'STADIUM' || p.place === 'MARKET') {
      const shouts = moments(rng, stage.seconds, lerp(0.15, 0.9, p.lively));
      for (const at of shouts) {
        const who = person(rng, kids);
        const long = rng.range(0.35, 0.9);
        const f = who.pitch * rng.range(1.5, 2.2);
        const w = throat(rng, {
          seconds: long,
          pitch: [
            [0, f * 0.85],
            [long * 0.4, f * 1.15],
            [long, f * 0.8],
          ],
          formants: through(who, [
            [0, rng.pick(['a', 'e', 'o'] as const)],
            [long, rng.pick(['a', 'i', 'o'] as const)],
          ]),
          level: [
            [0, 0],
            [long * 0.15, 1],
            [long * 0.7, 0.8],
            [long, 0],
          ],
          tilt: -5,
          rough: 0.4,
          breath: 0.08,
        });
        stage.add(w.low(3200).loud(-7), at, rng.range(0.3, 1), rng.spread(0.9));
      }
    }
    if (p.place === 'CAFE') {
      const things = takes(rng.fork(7), 8, (r, i) =>
        new Body(r, { material: i % 3 ? 'ceramic' : 'metal', size: r.range(0.08, 0.2), damped: 0.55 })
          .hit(r, 0.4, 0.03)
          .low(7000)
          .loud(0),
      );
      for (const at of moments(rng, stage.seconds, lerp(0.5, 2.2, p.many)))
        for (let k = 0; k < rng.int(1, 3); k++)
          stage.add(
            rng.pick(things),
            at + k * rng.range(0.05, 0.13),
            0.22 * uneven(rng, 1.8),
            rng.spread(0.9),
          );
    }
    stage.room(
      p.place === 'ROOM' || p.place === 'CAFE' ? 'room' : 'outdoors',
      p.place === 'STADIUM' ? 1 : 0.45,
    );
  },
});

const applause = defineSound({
  id: 'sfx.applause',
  label: 'Applause',
  group: 'People',
  about:
    'Clapping hands, from three polite people to a full house; it swells and dies away, or goes on in a loop.',
  words: 'clap clapping audience theatre concert bravo ovation',
  params: {
    seconds: seconds(5, 1, 40),
    many: share(0.6, '0 three people … 1 a full hall'),
    goes_on: kind(['ONCE', 'LOOP'], 'ONCE', 'ONCE swells and dies away; LOOP goes round'),
  },
  channels: 2,
  loops: (p) => p.goes_on === 'LOOP',
  seconds: (p) => p.seconds,
  level: (p) => lerp(-26, -18, p.many),
  make(stage, p, rng) {
    const t = p.seconds;
    const loop = stage.loop;
    const hands = Math.round(ratio(3, 90, p.many));
    const fall = Math.min(2.5, t * 0.45);
    for (let h = 0; h < hands; h++) {
      const r = rng.fork(h + 1);
      const far = h < 3 ? 0 : r.next();
      const f = r.range(750, 2100);
      const claps = takes(r, 2, (q) => {
        const w = new Wave(0.05)
          .white(q)
          .band(f * q.range(0.9, 1.1), 1.1)
          .percuss(0.0006, 0.035);
        w.add(new Wave(0.03).white(q).high(2500).percuss(0.0003, 0.012).loud(-8)).add(
          new Wave(0.05)
            .white(q)
            .band(f * 0.4, 1.5)
            .percuss(0.001, 0.045)
            .loud(-9),
        );
        return w.low(ratio(9000, 2600, far)).loud(0);
      });
      const every = r.range(0.2, 0.31);
      const from = loop ? r.next() * every : r.next() ** 2 * Math.min(1.2, t * 0.3);
      const until = loop ? t : t - 0.1 - fall * r.next() ** 0.7;
      const n = loop ? Math.max(1, Math.round(t / every)) : Math.max(1, Math.floor((until - from) / every));
      const step = loop ? t / n : every;
      const pan = r.spread(0.95);
      for (let i = 0; i < n; i++)
        stage.add(
          r.pick(claps),
          from + i * step + r.spread(0.018),
          10 ** ((-10 * far) / 20) * r.range(0.6, 1) * (loop || i < n - 3 ? 1 : 0.5),
          pan,
        );
    }
    stage.room(p.many > 0.4 ? 'hall' : 'room', 0.2);
  },
});

const REACTIONS = ['CHEER', 'LAUGH', 'GASP', 'AWW', 'BOO', 'OOH'] as const;

const reaction = defineSound({
  id: 'sfx.crowd_reaction',
  label: 'Audience reaction',
  group: 'People',
  about: 'What an audience does together: cheers, laughs, gasps, says aww, ooh or boo.',
  words: 'cheer laugh laughter gasp boo aww wow ooh crowd audience hooray',
  params: {
    kind: kind(REACTIONS, 'CHEER', 'What they do'),
    many: share(0.6, '0 a few friends … 1 a stadium'),
    seconds: seconds(2.6, 0.6, 12),
    children: share(0.2, 'How many of them are children'),
  },
  channels: 2,
  seconds: (p) => p.seconds + 0.5,
  level: (p) => lerp(p.kind === 'GASP' ? -30 : -24, p.kind === 'GASP' ? -23 : -16, p.many),
  make(stage, p, rng) {
    const t = p.seconds;
    const people = Math.round(ratio(4, 34, p.many));
    for (let s = 0; s < people; s++) {
      const r = rng.fork(s + 1);
      const who = person(r, p.children);
      const far = s < 3 ? 0.1 : r.next();
      const pan = r.spread(0.95);
      const g = 10 ** ((-10 * far) / 20) * r.range(0.7, 1);
      const cut = ratio(7000, 2400, far);
      const late = r.next() ** 2 * Math.min(0.5, t * 0.2);
      const say = (
        from: Vowel,
        to: Vowel,
        pitch: Points,
        long: number,
        more: { breath?: number; rough?: number; tilt?: number } = {},
      ) =>
        throat(r, {
          seconds: long,
          pitch: pitch.map(([x, v]) => [x * long, v * who.pitch] as const),
          formants: through(who, [
            [0, from],
            [long * 0.45, to],
            [long, to],
          ]),
          level: [
            [0, 0],
            [long * 0.12, 0.9],
            [long * 0.6, 1],
            [long, 0],
          ],
          tilt: more.tilt ?? -6,
          rough: more.rough ?? who.rough + 0.1,
          breath: more.breath ?? 0.08,
          top: cut * 1.8,
        })
          .low(cut)
          .loud(0);
      if (p.kind === 'LAUGH') {
        // ha-ha-ha: the breath runs out, the pitch and the strength fall
        const beats = Math.round((t * r.range(0.5, 0.95)) / 0.19);
        const every = r.range(0.165, 0.215);
        const high = r.range(1.3, 1.9);
        const vowel = r.pick(['a', 'a', 'e', 'x', 'i'] as const);
        for (let i = 0; i < beats; i++) {
          const x = i / Math.max(1, beats);
          const h = high * (1.1 - 0.4 * x);
          const ha = say(
            vowel,
            vowel,
            [
              [0, h * 1.1],
              [1, h * 0.88],
            ],
            0.12,
            { breath: 0.35 },
          );
          stage.add(ha, late + i * every + r.spread(0.012), g * (1 - 0.75 * x) * r.range(0.7, 1), pan);
        }
        continue;
      }
      if (p.kind === 'GASP') {
        const long = r.range(0.35, 0.6);
        const w = new Wave(long).white(r);
        const mouth = w
          .copy()
          .band(1150 / who.size, 1.6)
          .add(w.copy().band(2700 / who.size, 1.8), 0, 0.8)
          .add(w.high(4200), 0, 0.25);
        stage.add(
          mouth
            .shape([
              [0, 0],
              [long * 0.65, 1],
              [long, 0],
            ])
            .low(cut * 1.5)
            .loud(0),
          late * 0.5,
          g,
          pan,
        );
        continue;
      }
      const long = t * r.range(0.6, 1) - late * 0.5;
      const h = r.range(0.9, 1.1);
      const w =
        p.kind === 'AWW'
          ? say(
              'a',
              'o',
              [
                [0, 1.5 * h],
                [0.25, 1.65 * h],
                [1, 1.02 * h],
              ],
              Math.min(long, 1.8),
            )
          : p.kind === 'BOO'
            ? say(
                'u',
                'u',
                [
                  [0, 1.15 * h],
                  [0.3, 1.2 * h],
                  [1, 0.9 * h],
                ],
                long,
                { tilt: -8 },
              )
            : p.kind === 'OOH'
              ? say(
                  'u',
                  'o',
                  [
                    [0, 1.2 * h],
                    [0.35, 1.9 * h],
                    [1, 1.2 * h],
                  ],
                  Math.min(long, 1.7),
                  { tilt: -9 },
                )
              : say(
                  r.pick(['e', 'a', 'i'] as const),
                  r.pick(['a', 'e', 'o'] as const),
                  [
                    [0, 1.6 * h],
                    [0.25, 2.5 * h],
                    [0.7, 2.2 * h],
                    [1, 1.5 * h],
                  ],
                  long,
                  { rough: 0.5, breath: 0.15, tilt: -4 },
                );
      stage.add(w, late, g, pan);
      if (p.kind === 'CHEER' && r.chance(0.12) && far < 0.6) {
        const f = r.range(1900, 2600);
        const fw = new Wave(0.55);
        fw.sine(
          curve(
            fw.length,
            [
              [0, f * 0.8],
              [0.16, f * 1.25],
              [0.24, f * 0.9],
              [0.55, f * 1.35],
            ],
            'smooth',
          ),
          1,
        );
        stage.add(
          fw
            .shape([
              [0, 0],
              [0.05, 1],
              [0.2, 0.6],
              [0.28, 1],
              [0.55, 0],
            ])
            .loud(-9),
          late + r.range(0, t * 0.6),
          g,
          pan,
        );
      }
    }
    if (p.kind === 'CHEER' && p.many > 0.3) {
      // the roar of all the others
      stage.wide((side) => {
        const r = rng.fork(90 + side);
        const w = new Wave(t).pink(r).band(950, 0.7).add(new Wave(t).pink(r).band(2300, 0.8), 0, 0.5);
        const beat = drift(w.length, r, 8);
        for (let i = 0; i < w.length; i++) w.data[i] *= 0.8 + 0.2 * beat[i];
        return w
          .shape([
            [0, 0],
            [t * 0.2, 1],
            [t * 0.6, 0.8],
            [t, 0],
          ])
          .loud(lerp(-6, 8, p.many));
      });
    }
    stage.room(p.many > 0.7 ? 'hall' : 'room', 0.22);
  },
});

// ------------------------------------------------------------------------------------ one body

const breath = defineSound({
  id: 'sfx.breath',
  label: 'Breath',
  group: 'People',
  about: 'Breathing without a voice: calm, out of breath, trembling with fear, asleep, or snoring.',
  words: 'breathing panting exhale inhale sleep snore pant tired scared',
  params: {
    kind: kind(['CALM', 'PANTING', 'AFRAID', 'SLEEP', 'SNORE'], 'CALM', 'How'),
    breaths: count(2, 20, 'Breaths, each in and out'),
    size: share(0.5, '0 a child … 1 a giant'),
  },
  loops: true,
  seconds: (p) =>
    p.breaths *
    ({ CALM: 3.4, PANTING: 0.85, AFRAID: 1.5, SLEEP: 4.4, SNORE: 4.2 }[p.kind] * lerp(0.8, 1.35, p.size)),
  level: (p) => ({ CALM: -38, PANTING: -30, AFRAID: -34, SLEEP: -41, SNORE: -29 })[p.kind],
  make(stage, p, rng) {
    const every = stage.seconds / p.breaths;
    const m = ratio(1.35, 0.7, p.size);
    const air = (long: number, inwards: boolean, r: Rng) => {
      const w = new Wave(long).white(r);
      // the mouth is wider open when it breathes out
      const [a, b] = inwards ? [1450, 3100] : [820, 1900];
      const out = w
        .copy()
        .band(a * m, 1.5)
        .add(w.copy().band(b * m, 2), 0, 0.55)
        .add(w.high(3800 * m), 0, inwards ? 0.22 : 0.1);
      const live = drift(out.length, r, p.kind === 'AFRAID' ? 11 : 6);
      const deep = p.kind === 'AFRAID' ? 0.45 : 0.15;
      for (let i = 0; i < out.length; i++) out.data[i] *= 1 - deep + deep * live[i];
      return out.shape(
        inwards
          ? [
              [0, 0],
              [long * 0.6, 1],
              [long, 0],
            ]
          : [
              [0, 0],
              [long * 0.2, 1],
              [long * 0.55, 0.5],
              [long, 0],
            ],
      );
    };
    for (let i = 0; i < p.breaths; i++) {
      const r = rng.fork(i + 1);
      const at = i * every + r.range(0, 0.05) * every;
      if (p.kind === 'SNORE') {
        const long = every * 0.36;
        const w = throat(r, {
          seconds: long,
          pitch: [
            [0, 62 * m],
            [long * 0.6, 78 * m],
            [long, 60 * m],
          ],
          formants: [
            { at: 480 * m, width: 260, level: 1 },
            { at: 1250 * m, width: 420, level: 0.6 },
            { at: 2400 * m, width: 800, level: 0.3 },
          ],
          level: [
            [0, 0],
            [long * 0.3, 0.7],
            [long * 0.8, 1],
            [long, 0],
          ],
          tilt: -2.5,
          rough: 1,
          breath: 0.7,
          trill: [24, 0.04, 0.6],
        });
        stage.add(w.loud(0), at, r.range(0.8, 1));
        stage.add(air(every * 0.38, false, r).loud(-11), at + every * 0.48, r.range(0.7, 1));
        continue;
      }
      const inn = every * (p.kind === 'SLEEP' ? 0.36 : 0.4);
      stage.add(air(inn, true, r).loud(p.kind === 'SLEEP' ? -5 : -2), at, r.range(0.8, 1));
      stage.add(
        air(every * (p.kind === 'PANTING' ? 0.5 : 0.48), false, r).loud(0),
        at + inn * 1.05,
        r.range(0.85, 1),
      );
    }
  },
});

const heartbeat = defineSound({
  id: 'sfx.heartbeat',
  label: 'Heartbeat',
  group: 'People',
  about: 'A heart from inside: lub-dub. Slow for calm, fast for fear.',
  words: 'heart pulse tension fear love thump',
  params: {
    beats: count(8, 80, 'How many beats'),
    rate: z.number().min(40).max(190).default(72).describe('Beats a minute'),
    thump: share(0.5, '0 soft … 1 pounding'),
  },
  loops: true,
  seconds: (p) => (p.beats * 60) / p.rate,
  level: (p) => lerp(-31, -23, p.thump),
  make(stage, p, rng) {
    const every = 60 / p.rate;
    const beat = (r: Rng, hz: number, long: number, g: number) =>
      thud(r, hz, long, 0.15 + 0.5 * p.thump)
        .low(ratio(190, 420, p.thump))
        .loud(g);
    for (let i = 0; i < p.beats; i++) {
      const at = i * every + rng.range(0, 0.012);
      stage.add(beat(rng, 52, 0.15, 0), at, rng.range(0.9, 1));
      stage.add(beat(rng, 68, 0.1, -4), at + Math.min(0.32, every * 0.36), rng.range(0.85, 1));
    }
    stage.room('small', 0.15);
  },
});

const MOUTH = ['CHEW', 'CRUNCH', 'SIP', 'GULP', 'KISS', 'HICCUP', 'SNEEZE', 'SPIT', 'LICK'] as const;

const mouth = defineSound({
  id: 'sfx.mouth',
  label: 'Eating and drinking',
  group: 'People',
  about: 'Mouth noises: chewing, a crunchy bite, a sip, a gulp, a kiss, a hiccup, a sneeze, a lick.',
  words: 'eat bite munch crunch drink swallow slurp smack kiss hiccup sneeze achoo food apple',
  params: {
    kind: kind(MOUTH, 'CRUNCH', 'What the mouth does'),
    times: count(3, 20, 'How often'),
    size: share(0.45, '0 a mouse … 1 a giant'),
  },
  seconds: (p) =>
    p.times *
      ({
        CHEW: 0.42,
        CRUNCH: 0.36,
        SIP: 0.8,
        GULP: 0.55,
        KISS: 0.6,
        HICCUP: 1.1,
        SNEEZE: 1.5,
        SPIT: 0.5,
        LICK: 0.4,
      }[p.kind] *
        lerp(0.75, 1.4, p.size)) +
    0.2,
  level: (p) =>
    ({
      CHEW: -30,
      CRUNCH: -25,
      SIP: -31,
      GULP: -27,
      KISS: -28,
      HICCUP: -22,
      SNEEZE: -18,
      SPIT: -26,
      LICK: -31,
    })[p.kind],
  make(stage, p, rng) {
    const every = (stage.seconds - 0.2) / p.times;
    const m = ratio(1.7, 0.65, p.size);
    const who: Person = { pitch: 170 * m, size: 0.95 / m ** 0.6, rough: 0.3 };
    for (let i = 0; i < p.times; i++) {
      const r = rng.fork(i + 1);
      const at = i * every;
      const g = r.range(0.75, 1);
      if (p.kind === 'CRUNCH') {
        // a bite is a flurry of small breaks, the later ones softer
        const first = i === 0;
        const span = every * (first ? 0.6 : 0.45);
        for (const s of moments(r, span, (x) => 330 * (1 - x / span), 330))
          stage.add(
            new Wave(0.014)
              .white(r)
              .band(r.range(900, 4200) * m, 1.4)
              .percuss(0.0002, 0.012)
              .loud(0),
            at + s,
            uneven(r, 2.2) * g * (first ? 1 : 0.6),
          );
        stage.add(
          squelch(r, span)
            .low(1400 * m)
            .loud(first ? -14 : -9),
          at + 0.03,
          g,
        );
      } else if (p.kind === 'CHEW') {
        stage.add(
          squelch(r, every * 0.55)
            .band(900 * m, 0.4)
            .loud(0),
          at,
          g,
        );
        stage.add(
          new Wave(0.02)
            .sine(420 * m, 1)
            .percuss(0.001, 0.018)
            .loud(-10),
          at + every * 0.58,
          g,
        );
      } else if (p.kind === 'SIP') {
        const long = every * 0.6;
        const w = new Wave(long).white(r);
        const suck = drift(w.length, r, 34);
        for (let k = 0; k < w.length; k++) w.data[k] *= Math.max(0, 0.4 + 0.8 * suck[k]);
        w.sweep(
          curve(
            w.length,
            [
              [0, 1500 * m],
              [long * 0.7, 3300 * m],
              [long, 4200 * m],
            ],
            'smooth',
          ),
          2.2,
        );
        stage.add(
          w
            .shape([
              [0, 0],
              [long * 0.3, 1],
              [long * 0.9, 0.8],
              [long, 0],
            ])
            .loud(0),
          at,
          g,
        );
      } else if (p.kind === 'GULP') {
        const w = new Wave(0.16);
        w.sine(
          curve(
            w.length,
            [
              [0, 210 * m],
              [0.05, 330 * m],
              [0.09, 190 * m],
              [0.16, 460 * m],
            ],
            'smooth',
          ),
          1,
        ).percuss(0.008, 0.2);
        stage.add(w.loud(0), at + 0.05, g);
        stage.add(
          new Wave(0.05)
            .white(r)
            .band(1300 * m, 1.5)
            .percuss(0.002, 0.04)
            .loud(-9),
          at + 0.02,
          g,
        );
      } else if (p.kind === 'KISS') {
        const long = 0.11;
        const w = new Wave(long).white(r).sweep(
          curve(
            new Wave(long).length,
            [
              [0, 1900 * m],
              [long, 3700 * m],
            ],
            'smooth',
          ),
          5,
        );
        stage.add(
          w
            .shape([
              [0, 0],
              [long * 0.85, 1],
              [long, 0],
            ])
            .loud(-3),
          at + 0.02,
          g,
        );
        stage.add(
          new Wave(0.02)
            .white(r)
            .band(1700 * m, 2)
            .percuss(0.0003, 0.018)
            .loud(0),
          at + 0.02 + long,
          g,
        );
      } else if (p.kind === 'HICCUP') {
        const w = throat(r, {
          seconds: 0.13,
          pitch: [
            [0, who.pitch * 1.4],
            [0.13, who.pitch * 2.6],
          ],
          formants: through(who, [
            [0, 'x'],
            [0.13, 'i'],
          ]),
          level: [
            [0, 0],
            [0.02, 1],
            [0.11, 0.9],
            [0.13, 0],
          ],
          tilt: -5,
          breath: 0.2,
        });
        stage.add(w.loud(0), at + r.range(0, 0.15) * every, g);
      } else if (p.kind === 'SNEEZE') {
        // ah … ah … CHOO
        const ah = (long: number, h: number) =>
          throat(r, {
            seconds: long,
            pitch: [
              [0, who.pitch * h],
              [long, who.pitch * h * 1.35],
            ],
            formants: through(who, [
              [0, 'x'],
              [long, 'a'],
            ]),
            level: [
              [0, 0],
              [long * 0.7, 1],
              [long, 0],
            ],
            tilt: -9,
            breath: 0.8,
          });
        stage.add(ah(0.22, 1.1).loud(-12), at);
        stage.add(ah(0.3, 1.3).loud(-9), at + every * 0.27);
        const chew = new Wave(0.2)
          .white(r)
          .band(3300 * m, 0.8)
          .shape([
            [0, 0],
            [0.015, 1],
            [0.08, 0.6],
            [0.2, 0],
          ]);
        stage.add(chew.loud(0), at + every * 0.58);
        stage.add(
          throat(r, {
            seconds: 0.28,
            pitch: [
              [0, who.pitch * 2.1],
              [0.28, who.pitch * 1.1],
            ],
            formants: through(who, [
              [0, 'i'],
              [0.1, 'u'],
              [0.28, 'u'],
            ]),
            level: [
              [0, 0],
              [0.03, 1],
              [0.28, 0],
            ],
            tilt: -5,
            breath: 0.35,
          }).loud(-1),
          at + every * 0.58 + 0.05,
        );
      } else if (p.kind === 'SPIT') {
        stage.add(
          new Wave(0.1)
            .white(r)
            .band(2300 * m, 0.7)
            .shape([
              [0, 0],
              [0.004, 1],
              [0.03, 0.4],
              [0.1, 0],
            ])
            .loud(0),
          at,
          g,
        );
        stage.add(squelch(r, 0.07).loud(-8), at + 0.24, g);
      } else {
        stage.add(
          squelch(r, every * 0.6)
            .high(500)
            .loud(0)
            .shape([
              [0, 0],
              [every * 0.35, 1],
              [every * 0.6, 0],
            ]),
          at,
          g,
        );
      }
    }
  },
});

/** Seconds of one whistle with the quiet after it. */
const WHISTLES = { CALL: 1, TUNE: 3.1, PEA: 0.9 } as const;
/** Steps of a major scale without its half tones: whatever follows what, it is a tune. */
const TUNE_STEPS = [0, 2, 4, 7, 9, 12];

const whistle = defineSound({
  id: 'sfx.whistle',
  label: 'Whistling',
  group: 'People',
  about:
    'Somebody whistles: a call for a dog or a friend, a little tune that is another one for each seed, or a whistle with a pea as a referee blows it. (Trains and ships: sfx.horn.)',
  words: 'whistle whistles whistling lips tune call dog referee police coach pea attention',
  params: {
    kind: kind(
      ['CALL', 'TUNE', 'PEA'],
      'CALL',
      'CALL: two tones with the lips; TUNE: a phrase; PEA: a referee',
    ),
    times: count(1, 8, 'How often'),
    pitch: share(0.5, '0 low … 1 high'),
  },
  channels: 1,
  seconds: (p) => p.times * WHISTLES[p.kind],
  level: (p) => ({ CALL: -22, TUNE: -24, PEA: -19 })[p.kind],
  make(stage, p, rng) {
    const every = WHISTLES[p.kind];
    const base = ratio(1050, 1750, p.pitch) * (1 + rng.spread(0.05));
    for (let k = 0; k < p.times; k++) {
      const at = k * every;
      if (p.kind === 'PEA') {
        const t = every * 0.72;
        const n = new Wave(t).length;
        const tone = ratio(2500, 3300, p.pitch) * (1 + rng.spread(0.01));
        // the pea goes round and closes the hole some forty times a second
        const rate = rng.range(36, 44);
        const shut = controlOf(n, (i) => 0.5 + 0.5 * Math.sin((2 * Math.PI * rate * i) / 48000));
        const pitch = new Float32Array(n);
        for (let i = 0; i < n; i++) pitch[i] = tone * (1 + 0.035 * shut[i]);
        const ends: Points = [
          [0, 0],
          [0.02, 1],
          [t - 0.05, 0.9],
          [t, 0],
        ];
        const w = new Wave(t).sine(pitch).sine(
          pitch.map((f) => f * 1.09),
          0.5,
        );
        for (let i = 0; i < n; i++) w.data[i] *= 0.35 + 0.65 * shut[i];
        stage.add(w.shape(ends, 1).loud(0), at);
        stage.add(new Wave(t).white(rng).sweep(pitch, 3).shape(ends, 1).loud(-16), at);
        continue;
      }
      /** Notes: [start, seconds, pitch at its start, pitch held, pitch at its end]. */
      const notes: [number, number, number, number, number][] = [];
      if (p.kind === 'CALL') {
        notes.push([0, 0.26, 0.8, 1, 0.84], [0.31, 0.42, 0.72, 0.95, 1.45]);
      } else {
        const beat = rng.range(0.19, 0.22);
        let step = rng.int(1, 3);
        let t = 0;
        const rhythm = rng.pick([
          [1, 1, 2, 1, 1, 2, 1, 1, 3],
          [2, 1, 1, 2, 2, 1, 1, 3],
          [1, 2, 1, 2, 1, 1, 2, 3],
        ]);
        for (const [n, long] of rhythm.entries()) {
          // it ends where it is at home
          if (n === rhythm.length - 1) step = step > 3 ? 5 : step > 1 ? 3 : 0;
          const f = 2 ** ((TUNE_STEPS[step] - 5) / 12);
          notes.push([t, long * beat * 0.92, f * 0.95, f, f * 0.99]);
          t += long * beat;
          // turns back at the lowest and the highest note
          const to = step + rng.pick([-2, -1, 1, 1, 2]);
          step = to < 0 ? 1 : to >= TUNE_STEPS.length ? TUNE_STEPS.length - 2 : to;
        }
      }
      for (const [from, t, a, b, c] of notes) {
        const n = new Wave(t).length;
        const pitch = curve(
          n,
          [
            [0, base * a],
            [Math.min(0.06, t * 0.3), base * b],
            [t * 0.6, base * b],
            [t, base * c],
          ],
          'ratio',
        );
        const shake = rng.range(5, 6.4);
        for (let i = 0; i < n; i++)
          pitch[i] *= 1 + 0.008 * Math.min(1, i / 12000) * Math.sin((2 * Math.PI * shake * i) / 48000);
        const ends: Points = [
          [0, 0],
          [0.025, 1],
          [t * 0.75, 0.85],
          [t, 0],
        ];
        const tone = new Wave(t).sine(pitch).sine(
          pitch.map((f) => f * 2),
          0.06,
        );
        stage.add(tone.shape(ends, 1.2).loud(0), at + from);
        // the air between the lips
        stage.add(new Wave(t).white(rng).sweep(pitch, 6).shape(ends, 1.2).loud(-19), at + from);
      }
    }
    stage.room('small', 0.12);
  },
});

export const PEOPLE_SOUNDS: readonly SoundGenerator[] = [
  crowd,
  applause,
  reaction,
  breath,
  heartbeat,
  mouth,
  whistle,
];
