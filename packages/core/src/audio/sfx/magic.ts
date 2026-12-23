import type { Rng } from '../../generate/random';
import { controlOf, curve, drift, type Points } from '../dsp/control';
import { moments, takes, uneven } from '../dsp/grains';
import { thud } from '../dsp/modes';
import type { Stage } from '../dsp/stage';
import { Wave } from '../dsp/wave';
import { gust } from './air';
import { glint, PENTATONIC, semitones } from './cartoon';
import { defineSound, kind, lerp, ratio, seconds, share, type SoundGenerator } from './define';

/*
 * Magic, screens and weapons of the future.
 */

/** Steps of a scale without a home: things that are strange. */
const STRANGE = [0, 2, 4, 6, 8, 10];

const scaleStep = (steps: readonly number[], k: number): number =>
  semitones(12 * Math.floor(k / steps.length) + steps[((k % steps.length) + steps.length) % steps.length]);

/** A cloud of small bells: `rate` a second at time t, `from` … `to` steps of the scale. */
function glitter(
  stage: Stage,
  rng: Rng,
  at: number,
  length: number,
  rate: (t: number) => number,
  most: number,
  steps: readonly number[],
  base: number,
  path: (t: number) => number,
  db: number,
): void {
  const cache = new Map<number, Wave[]>();
  for (const t of moments(rng, length, rate, most)) {
    const k = Math.round(path(t) + rng.spread(3.5));
    const f = base * scaleStep(steps, k);
    if (f > 9000 || f < 300) continue;
    let forms = cache.get(k);
    if (!forms)
      cache.set(
        k,
        (forms = takes(rng.fork(500 + k), 2, (r) =>
          glint(r, f * (1 + r.spread(0.003)), ratio(1.1, 0.35, (f - 300) / 9000)).loud(0),
        )),
      );
    stage.add(rng.pick(forms), at + t, 10 ** (db / 20) * (0.25 + 0.75 * uneven(rng, 1.4)), rng.spread(0.85));
  }
}

/** Voices without words: a soft chord whose tones drift against one another. */
function choir(rng: Rng, length: number, notes: readonly number[], shape: Points, bright = 1): Wave {
  const out = new Wave(length);
  for (const f of notes)
    for (let v = 0; v < 3; v++) {
      const wander = drift(out.length, rng, 0.8);
      const pitch = controlOf(
        out.length,
        (i) => f * (1 + 0.0035 * wander[Math.min(out.length - 1, i)] + 0.0025 * (v - 1)),
      );
      out.sine(pitch, 0.5, rng.next());
      out.sine(
        pitch.map((x) => x * 2),
        0.18 * bright,
        rng.next(),
      );
      out.sine(
        pitch.map((x) => x * 3),
        0.07 * bright,
        rng.next(),
      );
    }
  return out.shape(shape, 1.5);
}

const MAGIC_KINDS = ['SPARKLE', 'SPELL', 'POOF', 'TRANSFORM', 'CHARM', 'CURSE', 'PORTAL'] as const;

const magic = defineSound({
  id: 'sfx.magic',
  label: 'Magic',
  group: 'Magic and screens',
  about:
    'Glitter in the air, a spell that is cast, a puff of smoke, a change of shape, something healed or cursed, a door to elsewhere. The accent is the moment it takes effect.',
  words:
    'spell wand fairy dust sparkle poof vanish teleport transform heal curse portal wizard witch enchant',
  params: {
    kind: kind(
      MAGIC_KINDS,
      'SPELL',
      'SPARKLE: glitter; SPELL: gathers and strikes; POOF: vanishes; TRANSFORM: swirls up to a new shape; CHARM: warm; CURSE: dark; PORTAL: goes on and can be looped',
    ),
    seconds: seconds(
      1.6,
      0.3,
      20,
      'Length without its echo; for PORTAL one turn of the loop (at least 4 are good)',
    ),
    pitch: share(0.5, '0 low … 1 high'),
  },
  channels: 2,
  loops: (p) => p.kind === 'PORTAL',
  seconds: (p) => (p.kind === 'PORTAL' ? p.seconds : p.seconds + (p.kind === 'POOF' ? 0.8 : 1.6)),
  level: (p) =>
    ({ SPARKLE: -26, SPELL: -20, POOF: -20, TRANSFORM: -21, CHARM: -24, CURSE: -20, PORTAL: -24 })[p.kind],
  make(stage, p, rng) {
    const t = p.seconds;
    const base = ratio(330, 660, p.pitch);
    switch (p.kind) {
      case 'SPARKLE':
        glitter(
          stage,
          rng,
          0,
          t,
          (s) => 26 * Math.sin(Math.PI * Math.min(1, s / t + 0.18)) + 3,
          30,
          PENTATONIC,
          base * 2,
          (s) => 9 + 4 * Math.sin((5 * s) / t),
          0,
        );
        stage.wide((side) => gust(rng.fork(side), t, 4500, 9000, 0.4, 0.7).loud(-15));
        stage.room('plate', 0.5);
        return t * 0.35;
      case 'SPELL': {
        // it gathers for two thirds of the time and strikes
        const hit = t * 0.62;
        stage.wide((side) => gust(rng.fork(1 + side), hit * 1.12, 240, 2300, 0.88, 1.6).loud(-3));
        const rise = curve(
          new Wave(hit).length,
          [
            [0, base * 0.5],
            [hit, base * 2],
          ],
          'ratio',
        );
        const tone = new Wave(hit).fm(rise, 1.5, 1.6, 0.5).sine(
          rise.map((f) => f * 1.498),
          0.35,
        );
        stage.add(
          tone
            .shape(
              [
                [0, 0],
                [hit * 0.92, 1],
                [hit, 0.1],
              ],
              2,
            )
            .loud(-9),
        );
        glitter(
          stage,
          rng,
          hit * 0.25,
          hit * 0.75,
          (s) => 6 + (60 * s) / hit,
          60,
          PENTATONIC,
          base,
          (s) => (14 * s) / hit,
          -9,
        );
        stage.add(thud(rng, 82, 0.2, 0.6).loud(-2), hit);
        stage.wide(
          (side) =>
            new Wave(0.6)
              .white(rng.fork(7 + side))
              .high(900)
              .percuss(0.001, 0.4)
              .loud(-5),
          hit,
        );
        stage.add(
          choir(
            rng,
            1.3,
            [base, base * 1.5, base * 2.25],
            [
              [0, 0],
              [0.03, 1],
              [1.3, 0],
            ],
          ).loud(-7),
          hit,
        );
        glitter(
          stage,
          rng,
          hit,
          t - hit + 0.7,
          (s) => 34 * Math.exp(-2.6 * s),
          34,
          PENTATONIC,
          base * 2,
          (s) => 12 - 6 * s,
          -7,
        );
        stage.room('hall', 0.35);
        return hit;
      }
      case 'POOF': {
        stage.add(thud(rng, 96, 0.16, 0.5).loud(-1));
        stage.wide((side) => {
          const w = new Wave(t).white(rng.fork(1 + side));
          return w
            .sweep(
              curve(
                w.length,
                [
                  [0, 5200],
                  [t * 0.12, 2300],
                  [t, 380],
                ],
                'ratio',
              ),
              0.7,
              'low',
            )
            .shape(
              [
                [0, 0],
                [0.006, 1],
                [t * 0.25, 0.55],
                [t, 0],
              ],
              1.8,
            )
            .loud(0);
        });
        glitter(
          stage,
          rng,
          0.05,
          t * 0.8,
          (s) => 30 * Math.exp((-3 * s) / t),
          30,
          PENTATONIC,
          base * 2,
          () => 9,
          -9,
        );
        stage.room('room', 0.35);
        return 0;
      }
      case 'TRANSFORM': {
        const hit = t * 0.86;
        const n = new Wave(t).length;
        // a swirl that turns faster and faster
        let turn = 0;
        const swirl = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          turn += (3 + (11 * i) / n) / 48000;
          swirl[i] = Math.sin(2 * Math.PI * turn);
        }
        const pitch = curve(
          n,
          [
            [0, base * 0.75],
            [hit, base * 3],
            [t, base * 3],
          ],
          'ratio',
        );
        for (let i = 0; i < n; i++) pitch[i] *= 1 + 0.05 * swirl[i];
        const lead = new Wave(t)
          .sine(pitch, 0.6)
          .sine(
            pitch.map((f) => f * 1.5),
            0.3,
          )
          .sine(
            pitch.map((f) => f * 2.01),
            0.3,
          );
        stage.move(
          lead
            .shape(
              [
                [0, 0],
                [hit, 1],
                [t, 0],
              ],
              1.5,
            )
            .loud(-3),
          1,
          swirl.map((v) => 0.75 * v),
        );
        const air = new Wave(t).pink(rng).sweep(
          pitch.map((f) => f * 2.2),
          2.2,
        );
        stage.move(
          air
            .shape(
              [
                [0, 0],
                [hit, 1],
                [t, 0],
              ],
              1.8,
            )
            .loud(-4),
          1,
          swirl.map((v) => -0.75 * v),
        );
        glitter(
          stage,
          rng,
          0,
          hit,
          (s) => 8 + (50 * s) / hit,
          58,
          PENTATONIC,
          base,
          (s) => (15 * s) / hit,
          -10,
        );
        stage.add(
          choir(
            rng,
            1.4,
            [base, base * 1.26, base * 1.5, base * 2],
            [
              [0, 0],
              [0.02, 1],
              [1.4, 0],
            ],
          ).loud(-3),
          hit,
        );
        glitter(
          stage,
          rng,
          hit,
          0.9,
          (s) => 40 * Math.exp(-3 * s),
          40,
          PENTATONIC,
          base * 2,
          (s) => 13 - 5 * s,
          -7,
        );
        stage.room('hall', 0.35);
        return hit;
      }
      case 'CHARM': {
        const chord = [0, 4, 7, 12, 16, 19, 24];
        chord.forEach((k, i) => {
          const f = base * semitones(k);
          stage.add(
            glint(rng, f, 1.5).loud(-3 - i * 0.4),
            (i * t * 0.55) / chord.length,
            1,
            lerp(-0.5, 0.5, i / 6),
          );
        });
        stage.wide(() =>
          choir(
            rng,
            t + 1.2,
            [base * 0.5, base * 0.75, base, base * 1.26],
            [
              [0, 0],
              [t * 0.55, 1],
              [t + 1.2, 0],
            ],
            0.6,
          ).loud(-4),
        );
        glitter(
          stage,
          rng,
          t * 0.3,
          t * 0.9,
          () => 10,
          10,
          PENTATONIC,
          base * 2,
          (s) => 8 + 4 * s,
          -13,
        );
        stage.room('hall', 0.4);
        return t * 0.5;
      }
      case 'CURSE': {
        const hit = t * 0.6;
        const low = base * 0.22;
        const n = new Wave(t + 0.8).length;
        const fall = curve(
          n,
          [
            [0, low * 1.6],
            [hit, low * 1.25],
            [t + 0.8, low],
          ],
          'ratio',
        );
        const growl = drift(n, rng, 19);
        const body = new Wave(t + 0.8)
          .saw(fall, 0.5)
          .saw(
            fall.map((f) => f * 1.0595),
            0.4,
          )
          .saw(
            fall.map((f) => f * 1.414),
            0.25,
          );
        for (let i = 0; i < n; i++) body.data[i] *= 0.65 + 0.35 * growl[i];
        body
          .sweep(
            curve(
              n,
              [
                [0, 180],
                [hit, 1500],
                [t + 0.8, 160],
              ],
              'ratio',
            ),
            1.4,
            'low',
          )
          .shape(
            [
              [0, 0],
              [hit, 1],
              [t + 0.8, 0],
            ],
            1.4,
          );
        stage.add(body.loud(-1));
        stage.wide((side) => {
          const w = new Wave(t).white(rng.fork(1 + side));
          return w
            .sweep(
              curve(
                w.length,
                [
                  [0, 3000],
                  [hit, 500],
                  [t, 1400],
                ],
                'ratio',
              ),
              3,
            )
            .shape(
              [
                [0, 0],
                [hit, 1],
                [t, 0],
              ],
              1.6,
            )
            .loud(-7);
        });
        stage.add(thud(rng, 52, 0.35, 0.5).loud(-1), hit);
        glitter(
          stage,
          rng,
          hit * 0.4,
          t * 0.8,
          () => 12,
          12,
          STRANGE,
          base * 1.4,
          (s) => 9 - (8 * s) / t,
          -13,
        );
        stage.room('cave', 0.4);
        return hit;
      }
      case 'PORTAL': {
        const low = base * 0.18;
        for (const [r, g] of [
          [1, 1],
          [1.5, 0.7],
          [2.02, 0.5],
          [3.01, 0.3],
        ]) {
          const wander = drift(stage.length, rng, 0.5, true);
          const pitch = controlOf(stage.length, (i) => low * r * (1 + 0.008 * wander[i % stage.length]));
          stage.wide(() =>
            stage
              .wave()
              .saw(pitch, 0.5 * g, rng.next())
              .low(700),
          );
        }
        const turns = Math.max(2, Math.round(t * 0.8));
        const go = controlOf(
          stage.length,
          (i) => 0.5 + 0.5 * Math.sin((2 * Math.PI * turns * i) / stage.length),
        );
        const swirl = stage
          .wave()
          .pink(rng)
          .sweep(
            go.map((v) => ratio(300, 2600, v)),
            3,
          )
          .loud(-3);
        stage.move(
          swirl,
          1,
          controlOf(stage.length, (i) => 0.8 * Math.sin((2 * Math.PI * turns * i) / stage.length)),
        );
        stage.each((w) => w.loud(0));
        glitter(
          stage,
          rng,
          0,
          t,
          () => 7,
          7,
          STRANGE,
          base * 1.5,
          () => 7,
          -15,
        );
        stage.room('hall', 0.35);
      }
    }
  },
});

/** Tones of a signal: [seconds, pitch, length, level], its colour, and its loudness. */
type Beep = readonly [number, number, number, number];
const BLIPS: Readonly<
  Record<string, { notes: readonly Beep[]; wave: 'SOFT' | 'GLASS' | 'BUZZ' | 'TICK'; loud: number }>
> = {
  TICK: { notes: [[0, 1900, 0.018, 1]], wave: 'TICK', loud: -33 },
  TYPE: { notes: [[0, 1350, 0.022, 1]], wave: 'TICK', loud: -33 },
  SELECT: {
    notes: [
      [0, 880, 0.06, 1],
      [0.045, 1318, 0.09, 0.9],
    ],
    wave: 'SOFT',
    loud: -27,
  },
  CONFIRM: {
    notes: [
      [0, 784, 0.1, 0.8],
      [0.08, 1175, 0.12, 0.9],
      [0.16, 1568, 0.26, 1],
    ],
    wave: 'GLASS',
    loud: -25,
  },
  CANCEL: {
    notes: [
      [0, 988, 0.09, 1],
      [0.085, 659, 0.16, 0.9],
    ],
    wave: 'SOFT',
    loud: -26,
  },
  ERROR: {
    notes: [
      [0, 233, 0.13, 1],
      [0.17, 233, 0.24, 1],
    ],
    wave: 'BUZZ',
    loud: -23,
  },
  NOTIFY: {
    notes: [
      [0, 1047, 0.5, 1],
      [0.13, 1397, 0.75, 0.9],
    ],
    wave: 'GLASS',
    loud: -25,
  },
  OPEN: {
    notes: [
      [0, 523, 0.07, 0.7],
      [0.05, 784, 0.08, 0.85],
      [0.1, 1047, 0.16, 1],
    ],
    wave: 'SOFT',
    loud: -27,
  },
  CLOSE: {
    notes: [
      [0, 1047, 0.07, 1],
      [0.05, 784, 0.08, 0.85],
      [0.1, 523, 0.16, 0.7],
    ],
    wave: 'SOFT',
    loud: -27,
  },
  SCAN: {
    notes: [
      [0, 1760, 0.05, 1],
      [0.12, 1760, 0.05, 0.8],
      [0.24, 1760, 0.05, 0.9],
      [0.36, 2349, 0.16, 1],
    ],
    wave: 'SOFT',
    loud: -28,
  },
  COUNTDOWN: {
    notes: [
      [0, 880, 0.12, 1],
      [1, 880, 0.12, 1],
      [2, 880, 0.12, 1],
      [3, 1760, 0.6, 1],
    ],
    wave: 'SOFT',
    loud: -23,
  },
};
const BLIP_KINDS = [
  'TICK',
  'TYPE',
  'SELECT',
  'CONFIRM',
  'CANCEL',
  'ERROR',
  'NOTIFY',
  'OPEN',
  'CLOSE',
  'SCAN',
  'COUNTDOWN',
] as const;

const blip = defineSound({
  id: 'sfx.blip',
  label: 'Screen sound',
  group: 'Magic and screens',
  about:
    'What a computer, a phone or a control panel says: a tick, a choice, yes, no, a message, a scan, a countdown (one a second).',
  words: 'ui interface button click beep menu computer app notification confirm error message robot',
  params: {
    kind: kind(BLIP_KINDS, 'SELECT', 'Which one'),
    pitch: share(0.5, '0 an octave lower … 1 an octave higher'),
  },
  seconds: (p) => Math.max(...BLIPS[p.kind].notes.map(([at, , t]) => at + t * 1.6)) + 0.25,
  level: (p) => BLIPS[p.kind].loud,
  make(stage, p, rng) {
    const { notes, wave } = BLIPS[p.kind];
    const up = ratio(0.5, 2, p.pitch);
    for (const [at, hz, t, level] of notes) {
      const f = hz * up;
      if (wave === 'GLASS') stage.add(glint(rng, f, t * 1.6), at, level);
      else if (wave === 'TICK') {
        stage.add(
          new Wave(t * 2)
            .sine(f)
            .sine(f * 2.7, 0.3)
            .percuss(0.0006, t * 1.4),
          at,
          level,
        );
        stage.add(new Wave(0.004).white(rng).high(2500).percuss(0.0002, 0.003), at, 0.4);
      } else if (wave === 'BUZZ')
        stage.add(
          new Wave(t)
            .pulse(f, 0.5, 0.5)
            .pulse(f * 1.007, 0.5, 0.5)
            .low(1700)
            .fade(0.006, 0.03),
          at,
          level,
        );
      else
        stage.add(
          new Wave(t * 1.5)
            .sine(f)
            .sine(f * 2, 0.2)
            .sine(f * 3, 0.07)
            .percuss(0.004, t * 1.5),
          at,
          level,
        );
    }
    stage.room('small', 0.2);
    return p.kind === 'COUNTDOWN' ? 3 : 0;
  },
});

const laser = defineSound({
  id: 'sfx.laser',
  label: 'Laser and energy',
  group: 'Magic and screens',
  about: 'A shot of a ray gun, a beam that stays on (loops), a weapon that charges, an electric arc.',
  words: 'ray gun blaster shoot beam charge zap electricity spark energy space force field shock',
  params: {
    kind: kind(
      ['SHOT', 'BEAM', 'CHARGE', 'ZAP'],
      'SHOT',
      'SHOT and ZAP happen, CHARGE rises to its accent, BEAM can be looped',
    ),
    size: share(0.4, '0 a toy … 1 a ship’s cannon'),
    seconds: seconds(0.45, 0.1, 10, 'Length without its echo; a loop for BEAM needs at least 2'),
  },
  loops: (p) => p.kind === 'BEAM',
  seconds: (p) => (p.kind === 'BEAM' ? Math.max(1, p.seconds) : p.seconds + 0.5),
  level: (p) => -20 + 5 * (p.size - 0.4) - (p.kind === 'BEAM' ? 3 : 0),
  make(stage, p, rng) {
    const t = p.seconds;
    const low = ratio(420, 70, p.size);
    if (p.kind === 'BEAM') {
      const wobble = drift(stage.length, rng, 5, true);
      const f = controlOf(stage.length, (i) => low * 1.2 * (1 + 0.012 * wobble[i % stage.length]));
      const w = stage
        .wave()
        .saw(f, 0.5)
        .saw(
          f.map((v) => v * 1.01),
          0.5,
          0.3,
        )
        .saw(
          f.map((v) => v * 1.503),
          0.3,
          0.6,
        );
      const beat = Math.round(27 * stage.seconds);
      w.times(
        controlOf(stage.length, (i) => 0.75 + 0.25 * Math.sin((2 * Math.PI * beat * i) / stage.length)),
      );
      w.sweep(
        f.map((v) => Math.min(9000, v * 9)),
        1.6,
        'low',
      );
      stage.add(w.loud(0)).add(
        stage
          .wave()
          .white(rng)
          .band(Math.min(8000, low * 22), 1.2)
          .loud(-11),
      );
      return;
    }
    if (p.kind === 'CHARGE') {
      const n = new Wave(t).length;
      const f = curve(
        n,
        [
          [0, low * 0.8],
          [t * 0.95, low * 9],
          [t, low * 9.4],
        ],
        'ratio',
      );
      let turn = 0;
      const beat = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        turn += (6 + (34 * i) / n) / 48000;
        beat[i] = 0.7 + 0.3 * Math.sin(2 * Math.PI * turn);
      }
      const w = new Wave(t)
        .saw(f, 0.4)
        .sine(
          f.map((v) => v * 2.01),
          0.5,
        )
        .times(beat)
        .sweep(
          f.map((v) => Math.min(10000, v * 4)),
          1.2,
          'low',
        );
      stage.add(
        w
          .shape(
            [
              [0, 0.05],
              [t * 0.95, 1],
              [t, 0],
            ],
            1.4,
          )
          .loud(0),
      );
      stage.add(
        new Wave(t)
          .white(rng)
          .sweep(
            f.map((v) => Math.min(11000, v * 5)),
            2,
          )
          .shape(
            [
              [0, 0],
              [t * 0.95, 1],
              [t, 0],
            ],
            2,
          )
          .loud(-9),
      );
      stage.room('room', 0.25);
      return t * 0.95;
    }
    if (p.kind === 'ZAP') {
      // the arc breaks and strikes again, a hundred times a second and more
      const w = new Wave(t);
      const n = w.length;
      const strength = drift(n, rng, 17);
      for (let at = 0; at < n;) {
        const g = Math.max(0, 0.45 + 0.75 * strength[at]) * rng.range(0.5, 1);
        const long = Math.min(n - at, rng.int(30, 260));
        for (let k = 0; k < long; k++) w.data[at + k] += g * (rng.next() * 2 - 1) * Math.exp((-5 * k) / long);
        at += Math.round(48000 / rng.range(90, 240));
      }
      const hum = new Wave(t).saw(100, 0.5).saw(200.7, 0.3).drive(3).band(900, 0.5);
      hum.times(controlOf(n, (i) => Math.max(0, 0.4 + 0.8 * strength[Math.min(n - 1, i)])));
      stage.add(w.high(700).peak(3400, 5, 0.8).loud(0).fade(0.001, 0.05));
      stage.add(hum.loud(-7).fade(0.002, 0.05));
      stage.add(new Wave(0.03).white(rng).percuss(0.0001, 0.02).drive(3).loud(-4));
      stage.room('room', 0.25);
      return 0;
    }
    const n = new Wave(t).length;
    const f = curve(
      n,
      [
        [0, low * 11],
        [t * 0.12, low * 5.2],
        [t * 0.45, low * 1.9],
        [t, low],
      ],
      'ratio',
    );
    const w = new Wave(t).saw(f, 0.5).pulse(
      f.map((v) => v * 1.008),
      0.4,
      0.4,
    );
    w.fm(
      f.map((v) => v * 0.5),
      3,
      2.2,
      0.5,
    );
    stage.add(
      w
        .sweep(
          f.map((v) => Math.min(12000, v * 5)),
          1.1,
          'low',
        )
        .percuss(0.0015, t * 1.15)
        .loud(0),
    );
    stage.add(new Wave(0.05).white(rng).high(1500).percuss(0.0002, 0.03).loud(-6));
    stage.add(thud(rng, ratio(190, 62, p.size), 0.1, 0.8).loud(lerp(-16, -3, p.size)));
    stage.room('outdoors', 0.35);
    return 0;
  },
});

export const MAGIC_SOUNDS: readonly SoundGenerator[] = [magic, blip, laser];
