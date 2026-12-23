import type { Rng } from '../../generate/random';
import { controlOf, curve, type Points } from '../dsp/control';
import { beats, moments, takes, uneven } from '../dsp/grains';
import { Body, thud } from '../dsp/modes';
import { pluck } from '../dsp/string';
import { throat } from '../dsp/throat';
import { Wave } from '../dsp/wave';
import { count, defineSound, kind, lerp, ratio, seconds, share, type SoundGenerator } from './define';
import { bubble, squelch } from './steps';

/*
 * Sounds nobody ever heard in nature: springs, whistles, pops. They exaggerate a movement and must be
 * right on it, so all of them start at once.
 */

/** Semitones as a ratio of pitches. */
export const semitones = (n: number): number => 2 ** (n / 12);

const boing = defineSound({
  id: 'sfx.boing',
  label: 'Boing',
  group: 'Cartoon',
  about:
    'A spring, a rubber band or a cartoon jump: a character bounces, a nose is let go, a bed throws someone up.',
  words: 'spring bounce jump jaw harp rubber twang elastic mattress trampoline wobble',
  params: {
    kind: kind(['SPRING', 'RUBBER', 'JUMP'], 'SPRING', 'SPRING wobbles, RUBBER twangs, JUMP glides up'),
    size: share(0.45, '0 tiny and high … 1 huge and deep'),
    seconds: seconds(1.1, 0.15, 4),
    wobble: share(0.6, 'How strongly it wobbles'),
  },
  seconds: (p) => p.seconds,
  level: -20,
  make(stage, p, rng) {
    const t = p.seconds;
    const low = ratio(260, 72, p.size) * (1 + rng.spread(0.03));
    if (p.kind === 'RUBBER') {
      const path: Points = [
        [0, low * 2.1],
        [t * 0.08, low * 1.6],
        [t * 0.3, low * 1.75],
        [t, low * 1.35],
      ];
      const w = pluck(rng, { freq: path, seconds: t, t60: t * 0.9, bright: 0.75, damp: 0.35, at: 0.22 });
      // the band flaps: its level and colour go to and fro
      const flap = controlOf(
        w.length,
        (i) => 0.5 + 0.5 * Math.cos((2 * Math.PI * (11 - 3 * Math.min(1, i / w.length)) * i) / 48000),
      );
      const mouth = controlOf(w.length, (i) => 500 + 1500 * p.wobble * flap[Math.min(w.length - 1, i)] + 300);
      stage.add(w.copy().sweep(mouth, 2.2).loud(0));
      stage.add(w.loud(-6));
      stage.add(new Wave(0.02).white(rng).high(1500).percuss(0.0004, 0.012).loud(-14));
      return;
    }
    if (p.kind === 'JUMP') {
      const path: Points = [
        [0, low * 1.5],
        [t * 0.2, low * 2.1],
        [t * 0.75, low * 5.2],
        [t, low * 6.4],
      ];
      const n = new Wave(t).length;
      const pitch = curve(n, path, 'ratio');
      for (let i = 0; i < n; i++) pitch[i] *= 1 + 0.045 * p.wobble * Math.sin((2 * Math.PI * 15 * i) / 48000);
      const w = new Wave(t).pulse(pitch, 0.35, 0.5).saw(pitch, 0.4);
      const mouth = new Float32Array(n);
      for (let i = 0; i < n; i++) mouth[i] = Math.min(9000, pitch[i] * 3.4);
      stage.add(
        w.sweep(mouth, 1.6, 'low').shape(
          [
            [0, 0.4],
            [0.012, 1],
            [t * 0.6, 0.8],
            [t, 0],
          ],
          1.4,
        ),
      );
      stage.room('small', 0.15);
      return;
    }
    const n = new Wave(t).length;
    // the coils swing: fast at first, then slower and weaker
    const swing = new Float32Array(n);
    let turn = 0.25;
    for (let i = 0; i < n; i++) {
      const s = i / n;
      swing[i] = Math.sin(2 * Math.PI * turn) * Math.exp(-2.1 * s);
      turn += (13 - 6.5 * s) / 48000;
    }
    const pitch = curve(
      n,
      [
        [0, low * 0.82],
        [0.045, low],
        [t, low * 0.93],
      ],
      'ratio',
    );
    for (let i = 0; i < n; i++) pitch[i] *= 1 + 0.07 * p.wobble * swing[i];
    const colour = new Float32Array(n);
    for (let i = 0; i < n; i++) colour[i] = low * (6.2 + 4.4 * p.wobble * swing[i]);
    const reed = new Wave(t).pulse(pitch, 0.18, 0.7).saw(pitch, 0.5);
    const bright = reed.copy().sweep(colour, 4.5).loud(0);
    const body = reed
      .sweep(
        curve(n, [
          [0, low * 5],
          [t, low * 2.2],
        ]),
        0.9,
        'low',
      )
      .loud(-6);
    const out = bright.add(body);
    for (let i = 0; i < n; i++) out.data[i] *= 1 + 0.45 * p.wobble * swing[i];
    stage.add(out.percuss(0.004, t * 1.25));
    // coils that rattle
    const coil = new Body(rng.fork(3), { material: 'metal', size: 0.3, damped: 0.35 });
    stage.add(coil.hit(rng, 0.7, 0.05, t).loud(-15));
    stage.room('small', 0.2);
  },
});

const pop = defineSound({
  id: 'sfx.pop',
  label: 'Pop',
  group: 'Cartoon',
  about: 'A bubble bursts, a cork flies out, lips smack: things that appear, vanish or are pulled apart.',
  words: 'cork bubble burst appear plop bottle champagne mouth balloon',
  params: {
    kind: kind(['BUBBLE', 'CORK', 'MOUTH', 'BALLOON'], 'BUBBLE', 'What pops'),
    size: share(0.4, '0 tiny … 1 huge'),
  },
  seconds: (p) => (p.kind === 'BALLOON' ? 0.7 : 0.35),
  level: (p) => ({ BUBBLE: -24, CORK: -20, MOUTH: -24, BALLOON: -15 })[p.kind],
  make(stage, p, rng) {
    const click = (hz: number, db: number, long = 0.012) =>
      stage.add(new Wave(long * 1.5).white(rng).band(hz, 0.7).percuss(0.0002, long).loud(db));
    if (p.kind === 'BALLOON') {
      stage.add(new Wave(0.12).white(rng).percuss(0.0001, 0.05).drive(4).loud(0));
      stage.add(thud(rng, ratio(240, 95, p.size), 0.08, 0.9).loud(-1));
      stage.add(new Wave(0.05).white(rng).high(2500).percuss(0.0001, 0.03).loud(-5));
      stage.room('room', 0.35);
      return;
    }
    const low = {
      BUBBLE: ratio(760, 210, p.size),
      CORK: ratio(620, 240, p.size),
      MOUTH: ratio(900, 420, p.size),
    }[p.kind];
    const t = { BUBBLE: 0.075, CORK: 0.11, MOUTH: 0.07 }[p.kind] * lerp(0.75, 1.5, p.size);
    const pitch = curve(
      new Wave(t).length,
      [
        [0, low],
        [t * 0.45, low * (p.kind === 'CORK' ? 1.35 : 2.3)],
        [t, low * (p.kind === 'CORK' ? 1.5 : 3.1)],
      ],
      'ratio',
    );
    const tone = new Wave(t).sine(pitch).sine(
      pitch.map((f) => f * 2.02),
      0.25,
    );
    stage.add(tone.percuss(p.kind === 'BUBBLE' ? 0.004 : 0.0015, t * 1.1).loud(0));
    if (p.kind === 'CORK') {
      click(1900, -5, 0.014);
      stage.add(thud(rng, low * 0.45, 0.05, 0.7).loud(-6));
      // the gas that follows
      stage.add(
        new Wave(0.24)
          .white(rng)
          .high(3000)
          .low(9000)
          .shape([
            [0, 0],
            [0.02, 0.8],
            [0.24, 0],
          ])
          .loud(-17),
        0.012,
      );
    } else click(p.kind === 'MOUTH' ? 1500 : 3200, p.kind === 'MOUTH' ? -7 : -13, 0.006);
    stage.room('small', 0.25);
  },
});

const slideWhistle = defineSound({
  id: 'sfx.slide_whistle',
  label: 'Slide whistle',
  group: 'Cartoon',
  about: 'A whistle that slides: something falls from high up, climbs, or is pulled out of a hat.',
  words: 'fall drop rise swanee glide slip',
  params: {
    way: kind(['UP', 'DOWN', 'UP_DOWN', 'DOWN_UP'], 'DOWN', 'Where the pitch goes'),
    seconds: seconds(1.2, 0.15, 8),
    pitch: share(0.5, '0 low … 1 high'),
    range: share(0.6, 'How far it slides: 0 three semitones … 1 two octaves'),
    vibrato: share(0.3, 'How much the tone shakes'),
  },
  seconds: (p) => p.seconds + 0.25,
  level: -22,
  make(stage, p, rng) {
    const t = p.seconds;
    const middle = ratio(620, 1350, p.pitch);
    const half = semitones(lerp(1.5, 12, p.range));
    const lo = middle / half;
    const hi = middle * half;
    const points: Points = {
      UP: [
        [0, lo],
        [t * 0.12, lo * 1.03],
        [t, hi],
      ] as Points,
      DOWN: [
        [0, hi],
        [t * 0.12, hi * 0.985],
        [t, lo],
      ] as Points,
      UP_DOWN: [
        [0, lo],
        [t * 0.46, hi],
        [t * 0.56, hi],
        [t, lo],
      ] as Points,
      DOWN_UP: [
        [0, hi],
        [t * 0.46, lo],
        [t * 0.56, lo],
        [t, hi],
      ] as Points,
    }[p.way];
    const n = new Wave(t).length;
    const pitch = curve(n, points, 'ratio');
    let turn = 0;
    for (let i = 0; i < n; i++) {
      const s = i / n;
      turn += (5.6 + 0.8 * s) / 48000;
      pitch[i] *= 1 + 0.03 * p.vibrato * Math.min(1, i / 9600) * Math.sin(2 * Math.PI * turn);
    }
    const tone = new Wave(t)
      .sine(pitch)
      .sine(
        pitch.map((f) => f * 2),
        0.11,
      )
      .sine(
        pitch.map((f) => f * 3),
        0.05,
      );
    const breath = new Wave(t).white(rng).sweep(pitch, 9);
    const blow = new Wave(t).white(rng).high(1800).low(7000);
    const points2: Points = [
      [0, 0],
      [Math.min(0.03, t * 0.1), 1],
      [t * 0.85, 0.85],
      [t, 0],
    ];
    stage.add(tone.shape(points2, 1.2).loud(0));
    stage.add(breath.shape(points2, 1.2).loud(-15));
    stage.add(blow.shape(points2, 1.2).loud(-25));
    stage.room('room', 0.25);
    return p.way === 'UP_DOWN' || p.way === 'DOWN_UP' ? t * 0.5 : t * 0.97;
  },
});

const zip = defineSound({
  id: 'sfx.zip',
  label: 'Zip',
  group: 'Cartoon',
  about: 'Somebody is off in no time, or a zipper is pulled.',
  words: 'zoom dash run off speed zipper bag jacket tent fast exit',
  params: {
    kind: kind(['DASH', 'ZIPPER'], 'DASH', 'DASH: a figure shoots off; ZIPPER: the teeth of a zip'),
    seconds: seconds(0.35, 0.08, 3),
    pitch: share(0.5, '0 large … 1 small'),
    way: kind(['UP', 'DOWN'], 'UP', 'UP: off, or closed; DOWN: it arrives, or opens'),
  },
  seconds: (p) => p.seconds + 0.25,
  level: (p) => (p.kind === 'DASH' ? -20 : -26),
  make(stage, p, rng) {
    const t = p.seconds;
    const up = p.way === 'UP';
    const path = (a: number, b: number): Points =>
      up
        ? [
            [0, a],
            [t, b],
          ]
        : [
            [0, b],
            [t, a],
          ];
    if (p.kind === 'ZIPPER') {
      const w = new Wave(t);
      const rate = curve(
        w.length,
        up
          ? [
              [0, 70],
              [t * 0.7, 230],
              [t, 170],
            ]
          : [
              [0, 90],
              [t * 0.6, 260],
              [t, 200],
            ],
      );
      const teeth = takes(rng.fork(2), 9, (r) =>
        new Body(r, { material: 'metal', size: 0.02, damped: 0.93 }).hit(r, r.range(0.4, 0.9)).level(),
      );
      for (let i = 0, phase = 1; i < w.length; i++) {
        phase += rate[i] / 48000;
        if (phase < 1) continue;
        phase -= 1 + rng.spread(0.12);
        w.add(rng.pick(teeth), i / 48000, rng.range(0.55, 1));
      }
      const cloth = new Wave(t)
        .white(rng)
        .sweep(curve(w.length, path(1700 + 700 * p.pitch, 4200 + 2200 * p.pitch), 'ratio'), 1.4);
      stage.add(w.loud(0));
      stage.add(cloth.loud(-5));
      stage.each((x) =>
        x.shape(
          [
            [0, 0.5],
            [t * 0.3, 1],
            [t, 0.8],
            [t + 0.02, 0],
            [t + 0.25, 0],
          ],
          1,
        ),
      );
      return t * 0.9;
    }
    const low = ratio(170, 420, p.pitch);
    const pitch = curve(new Wave(t).length, path(low, low * 9), 'ratio');
    const tone = new Wave(t).saw(pitch, 0.5).pulse(
      pitch.map((f) => f * 1.006),
      0.3,
      0.4,
    );
    const mouth = pitch.map((f) => Math.min(11000, f * 3));
    const shape: Points = up
      ? [
          [0, 0.2],
          [t * 0.25, 0.85],
          [t * 0.7, 1],
          [t, 0],
        ]
      : [
          [0, 0],
          [t * 0.3, 1],
          [t * 0.75, 0.85],
          [t, 0],
        ];
    stage.add(tone.sweep(mouth, 1.3, 'low').shape(shape, 1.5).loud(0));
    const air = new Wave(t).white(rng).sweep(curve(mouth.length, path(500, 5200), 'ratio'), 0.8);
    stage.add(air.shape(shape, 1.8).loud(-4));
    if (up) stage.add(new Wave(0.02).white(rng).band(900, 0.8).percuss(0.0005, 0.014).loud(-10));
    stage.room('small', 0.25);
    return up ? 0 : t * 0.8;
  },
});

/** A tone of a small glass bar: clear, with two tones above it that die at once. */
export function glint(rng: Rng, freq: number, t60: number): Wave {
  const w = new Wave(t60 * 1.05);
  w.sine(freq, 1);
  w.percuss(0.0012, t60);
  const upper = new Wave(t60 * 0.4).sine(freq * 2.756, 0.34).percuss(0.0008, t60 * 0.36);
  const top = new Wave(t60 * 0.2)
    .sine(freq * 5.404, freq * 5.4 < 18000 ? 0.16 : 0)
    .percuss(0.0005, t60 * 0.18);
  w.add(upper).add(top);
  return w.add(new Wave(0.004).white(rng).high(4000).percuss(0.0003, 0.003), 0, 0.05);
}

/** Steps of the major pentatonic scale: any of them sound well together. */
export const PENTATONIC = [0, 2, 4, 7, 9];

const twinkle = defineSound({
  id: 'sfx.twinkle',
  label: 'Twinkle',
  group: 'Cartoon',
  about: 'Small bright bells one after the other: a star, a clean tooth, an idea, a wish.',
  words: 'star sparkle chime idea bell shine glitter clean wish celesta',
  params: {
    notes: count(6, 60, 'How many bells'),
    way: kind(['UP', 'DOWN', 'MIXED'], 'UP', 'Where the melody goes'),
    pace: share(0.6, '0 one after the other … 1 a glissando'),
    pitch: share(0.5, '0 warm … 1 very high'),
  },
  channels: 2,
  seconds: (p) => p.notes * ratio(0.3, 0.035, p.pace) + 1.6,
  level: -25,
  make(stage, p, rng) {
    const base = ratio(740, 1650, p.pitch);
    const gap = ratio(0.3, 0.035, p.pace);
    const span = Math.min(14, p.notes);
    for (let i = 0; i < p.notes; i++) {
      const step =
        p.way === 'UP'
          ? (i * span) / p.notes
          : p.way === 'DOWN'
            ? span - 1 - (i * span) / p.notes
            : rng.int(0, 11);
      const k = Math.floor(step);
      const f = base * semitones(12 * Math.floor(k / 5) + PENTATONIC[k % 5]);
      if (f > 9500) continue;
      const w = glint(rng, f * (1 + rng.spread(0.0012)), ratio(1.5, 0.75, (f - 700) / 9000));
      stage.add(
        w,
        i * gap * (1 + rng.spread(0.04)),
        rng.range(0.55, 1) * (p.way === 'UP' ? 0.75 + (0.35 * i) / p.notes : 1),
        rng.spread(0.6),
      );
    }
    stage.room('plate', 0.35);
  },
});

const squeak = defineSound({
  id: 'sfx.squeak',
  label: 'Squeak',
  group: 'Cartoon',
  about: 'A rubber toy that is squeezed, a wet shoe, a mouse, a finger on a window.',
  words: 'toy rubber duck mouse shoe sneaker wipe window finger clown nose',
  params: {
    kind: kind(['TOY', 'SHOE', 'MOUSE', 'WIPE'], 'TOY', 'What squeaks'),
    count: count(1, 30, 'How often'),
    pitch: share(0.5, '0 low … 1 high'),
  },
  seconds: (p) => p.count * { TOY: 0.42, SHOE: 0.45, MOUSE: 0.17, WIPE: 0.5 }[p.kind] + 0.2,
  level: (p) => ({ TOY: -21, SHOE: -25, MOUSE: -28, WIPE: -24 })[p.kind],
  make(stage, p, rng) {
    const up = ratio(0.7, 1.45, p.pitch);
    const gap = { TOY: 0.42, SHOE: 0.45, MOUSE: 0.17, WIPE: 0.5 }[p.kind];
    for (let i = 0; i < p.count; i++) {
      const at = i * gap * (i ? 1 + rng.spread(0.05) : 1);
      const f = up * rng.range(0.95, 1.06);
      if (p.kind === 'TOY') {
        // squeezed: high and loud; let go: lower, through the same small pipe
        const voice = (time: number, points: Points, db: number, t: number) =>
          stage.add(
            throat(rng, {
              seconds: time,
              pitch: points,
              formants: [
                { at: 1500 * f, width: 420, level: 1 },
                { at: 3200 * f, width: 700, level: 0.8 },
                { at: 5200, width: 1400, level: 0.35 },
              ],
              level: [
                [0, 0],
                [time * 0.12, 1],
                [time * 0.7, 0.8],
                [time, 0],
              ],
              tilt: -5,
              breath: 0.12,
              rough: 0.25,
            }).loud(db),
            t,
          );
        voice(
          0.17,
          [
            [0, 620 * f],
            [0.05, 1060 * f],
            [0.12, 1130 * f],
            [0.17, 880 * f],
          ],
          0,
          at,
        );
        voice(
          0.11,
          [
            [0, 700 * f],
            [0.05, 760 * f],
            [0.11, 560 * f],
          ],
          -9,
          at + 0.215,
        );
      } else if (p.kind === 'MOUSE') {
        const t = rng.range(0.045, 0.085);
        const top = 5200 * f * rng.range(0.9, 1.2);
        const pitch = curve(
          new Wave(t).length,
          [
            [0, top * 0.72],
            [t * 0.4, top],
            [t, top * 0.68],
          ],
          'smooth',
        );
        stage.add(
          new Wave(t)
            .sine(pitch)
            .sine(
              pitch.map((v) => v * 2),
              0.18,
            )
            .shape(
              [
                [0, 0],
                [t * 0.3, 1],
                [t, 0],
              ],
              1.5,
            )
            .loud(0),
          at,
          rng.range(0.6, 1),
        );
      } else {
        const t = p.kind === 'SHOE' ? rng.range(0.07, 0.15) : 0.32;
        const low = (p.kind === 'SHOE' ? 980 : 720) * f;
        const path: Points =
          p.kind === 'SHOE'
            ? [
                [0, low],
                [t * 0.7, low * 1.5],
                [t, low * 1.7],
              ]
            : [
                [0, low],
                [t * 0.4, low * 1.9],
                [t * 0.7, low * 1.6],
                [t, low * 2.5],
              ];
        const n = new Wave(t).length;
        const pitch = curve(n, path, 'smooth');
        for (let k = 0; k < n; k++) pitch[k] *= 1 + 0.02 * Math.sin((2 * Math.PI * 90 * k) / 48000);
        const w = new Wave(t).saw(pitch, 0.6).sweep(
          pitch.map((v) => v * 2.6),
          1.8,
          'low',
        );
        w.add(
          new Wave(t).white(rng).sweep(
            pitch.map((v) => v * 2),
            2,
          ),
          0,
          0.25,
        );
        stage.add(
          w
            .shape(
              [
                [0, 0],
                [0.012, 0.8],
                [t * 0.75, 1],
                [t, 0],
              ],
              1.4,
            )
            .loud(0),
          at,
        );
      }
    }
    stage.room('small', 0.25);
  },
});

const splat = defineSound({
  id: 'sfx.splat',
  label: 'Splat',
  group: 'Cartoon',
  about: 'Something soft and wet lands: a pie in a face, a tomato, slime, mud.',
  words: 'pie tomato slime mud wet squish gooey food throw',
  params: {
    size: share(0.45, '0 a berry … 1 a wedding cake'),
    wet: share(0.6, '0 dough … 1 it drips'),
  },
  seconds: (p) => 0.8 + 0.6 * p.wet,
  level: (p) => -20 + 5 * (p.size - 0.45),
  make(stage, p, rng) {
    stage.add(thud(rng, ratio(210, 78, p.size), 0.06 + 0.07 * p.size, 0.5).loud(-3));
    const slap = new Wave(0.14)
      .white(rng)
      .band(ratio(1500, 620, p.size), 0.55)
      .percuss(0.0007, 0.075);
    stage.add(slap.loud(0));
    stage.add(squelch(rng, 0.16 + 0.16 * p.size).loud(-3), 0.012);
    // it slides down and drips
    for (const t of moments(rng, 0.35 + 0.6 * p.wet, 6 + 34 * p.wet))
      stage.add(
        bubble(rng, 0.0022 + 0.008 * rng.next() ** 2, 0.08).loud(-14),
        0.07 + t,
        uneven(rng, 1.6) * (1 - 0.7 * t),
      );
    stage.room('small', 0.2);
  },
});

const bonk = defineSound({
  id: 'sfx.bonk',
  label: 'Cartoon hit',
  group: 'Cartoon',
  about: 'Hits that do not hurt: a hollow head, a frying pan, a slap, a punch, a tap on the nose.',
  words: 'hit head pan slap punch knock comic coconut fight smack bop',
  params: {
    kind: kind(
      ['HEAD', 'PAN', 'SLAP', 'PUNCH', 'BOP'],
      'HEAD',
      'HEAD: a hollow knock; PAN: a clang that wobbles; BOP: a soft tap',
    ),
    force: share(0.6, '0 a tap … 1 knocked out'),
    size: share(0.5, '0 small and high … 1 large and deep'),
  },
  seconds: (p) => (p.kind === 'PAN' ? 1.8 : 0.5),
  level: (p) => -19 + 7 * (p.force - 0.6) - (p.kind === 'BOP' ? 4 : 0),
  make(stage, p, rng) {
    if (p.kind === 'PAN') {
      const pan = new Body(rng.fork(1), { material: 'metal', size: lerp(0.3, 0.65, p.size), damped: 0.12 });
      const w = pan.hit(rng, 0.6 + 0.4 * p.force, 0.02, 1.8);
      // the pan shakes: its tone goes to and fro
      const n = w.length;
      for (let i = 0; i < n; i++) {
        const t = i / 48000;
        w.data[i] *= 1 + 0.4 * Math.exp(-2.4 * t) * Math.sin(2 * Math.PI * 8.5 * t);
      }
      stage.add(w.loud(0));
      stage.add(thud(rng, 150, 0.06, 0.8).loud(-9));
    } else if (p.kind === 'HEAD') {
      const f = ratio(880, 330, p.size);
      const t = 0.13;
      const pitch = curve(
        new Wave(t).length,
        [
          [0, f * 1.35],
          [0.012, f * 1.05],
          [t, f],
        ],
        'ratio',
      );
      stage.add(
        new Wave(t)
          .sine(pitch)
          .sine(
            pitch.map((v) => v * 1.51),
            0.4,
          )
          .sine(
            pitch.map((v) => v * 2.74),
            0.16,
          )
          .percuss(0.0007, 0.12)
          .loud(0),
      );
      stage.add(new Wave(0.02).white(rng).band(2100, 0.8).percuss(0.0002, 0.01).loud(-7));
      stage.add(thud(rng, f * 0.33, 0.05, 0.4).loud(-9));
    } else if (p.kind === 'SLAP') {
      stage.add(
        new Wave(0.08)
          .white(rng)
          .band(ratio(2100, 1050, p.size), 0.5)
          .percuss(0.0003, 0.045)
          .drive(3)
          .loud(0),
      );
      stage.add(new Wave(0.02).white(rng).high(3500).percuss(0.0002, 0.012).loud(-6));
      stage.add(thud(rng, 185, 0.045, 0.5).loud(-9));
    } else if (p.kind === 'PUNCH') {
      stage.add(
        thud(rng, ratio(130, 62, p.size), 0.1, 0.9)
          .drive(2)
          .loud(0),
      );
      stage.add(new Wave(0.09).white(rng).band(750, 0.5).percuss(0.0008, 0.06).drive(3).loud(-3));
      stage.add(new Wave(0.03).white(rng).high(2400).percuss(0.0003, 0.018).loud(-11));
    } else {
      const f = ratio(720, 300, p.size);
      const pitch = curve(
        new Wave(0.09).length,
        [
          [0, f * 0.8],
          [0.03, f * 1.25],
          [0.09, f * 1.1],
        ],
        'ratio',
      );
      stage.add(
        new Wave(0.09)
          .sine(pitch)
          .sine(
            pitch.map((v) => v * 2),
            0.2,
          )
          .percuss(0.003, 0.09)
          .loud(0),
      );
      stage.add(new Wave(0.02).white(rng).low(1400).percuss(0.0008, 0.015).loud(-9));
    }
    stage.room('small', 0.25);
  },
});

const scamper = defineSound({
  id: 'sfx.scamper',
  label: 'Scamper',
  group: 'Cartoon',
  about:
    'Tiny feet at full speed, like fingers on small drums: a character that runs on the spot and shoots off.',
  words: 'run feet bongo tiptoe hurry legs fast chase',
  params: {
    seconds: seconds(1, 0.2, 8),
    pace: share(0.6, '0 busy … 1 a blur'),
    pitch: share(0.5, '0 low … 1 high'),
  },
  seconds: (p) => p.seconds + 0.25,
  level: -23,
  make(stage, p, rng) {
    const drums = [1, 1.27, 0.9, 1.34].map((r, i) => {
      const f = ratio(170, 420, p.pitch) * r;
      const t = 0.09;
      const pitch = curve(
        new Wave(t).length,
        [
          [0, f * 1.7],
          [0.014, f * 1.08],
          [t, f],
        ],
        'ratio',
      );
      const w = new Wave(t)
        .sine(pitch)
        .sine(
          pitch.map((v) => v * 1.59),
          0.35,
        )
        .percuss(0.0008, 0.085)
        .loud(0);
      return w.add(
        new Wave(0.012)
          .white(rng.fork(i))
          .band(1700 * r, 0.8)
          .percuss(0.0003, 0.008)
          .loud(-6),
      );
    });
    const every = ratio(0.105, 0.045, p.pace);
    beats(rng, p.seconds, every, 0.12).forEach((t, i) =>
      stage.add(drums[i % 4], Math.max(0, t), rng.range(0.7, 1) * (i % 4 === 0 ? 1 : 0.8)),
    );
    stage.room('small', 0.2);
  },
});

export const CARTOON_SOUNDS: readonly SoundGenerator[] = [
  boing,
  pop,
  slideWhistle,
  zip,
  twinkle,
  squeak,
  splat,
  bonk,
  scamper,
];
