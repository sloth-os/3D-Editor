import type { Rng } from '../../generate/random';
import { controlOf, curve, drift } from '../dsp/control';
import { beats, moments, takes, uneven } from '../dsp/grains';
import { Body, thud } from '../dsp/modes';
import type { Stage } from '../dsp/stage';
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
import { creaking } from './things';
import { bubble } from './steps';

/*
 * Water, wind and rain. Water sounds by the bubbles it closes over (each a small tone that rises) and by
 * its spray; wind by what stands in its way; rain by what it falls on.
 */

/** Bubbles of many sizes, small ones more often, each as loud as its size. */
const bubbles = (rng: Rng, many: number, small: number, large: number, rise = 0.14): Wave[] =>
  takes(rng, many, (r) => {
    const x = r.next() ** 1.6;
    return bubble(r, small * (large / small) ** x, rise).loud(-9 + 9 * x);
  });

/** A drop that falls into water: a tick, then the bubble it takes down with it. */
function plink(rng: Rng, size: number): Wave {
  const w = new Wave(0.4);
  w.add(new Wave(0.004).white(rng).high(2500).percuss(0.0003, 0.003).loud(-14));
  w.add(bubble(rng, ratio(0.0012, 0.0042, size), 0.32).loud(0), rng.range(0.012, 0.03));
  if (rng.chance(0.6)) w.add(bubble(rng, ratio(0.0009, 0.002, size), 0.2).loud(-7), rng.range(0.05, 0.1));
  return w.loud(0);
}

/** Fine spray and drops thrown up at `at`, coming down again. */
function spray(stage: Stage, rng: Rng, at: number, long: number, size: number, gain: number): void {
  stage.wide(
    (side) => {
      const w = new Wave(long)
        .white(rng.fork(side))
        .high(ratio(1700, 420, size))
        .low(ratio(9500, 6500, size));
      const rough = drift(w.length, rng.fork(3 + side), 30);
      for (let i = 0; i < w.length; i++) w.data[i] *= 0.65 + 0.35 * rough[i];
      return w
        .shape([
          [0, 0],
          [0.012, 1],
          [long * 0.22, 0.6],
          [long * 0.55, 0.28],
          [long, 0],
        ])
        .loud(-3);
    },
    at,
    gain,
  );
}

const drip = defineSound({
  id: 'sfx.drip',
  label: 'Drip',
  group: 'Water',
  about:
    'Drops that fall into water or on a hard floor: a leaking tap, a cave. One drop, or a row of them that goes round.',
  words: 'drop leak tap faucet cave plop water',
  params: {
    into: kind(['WATER', 'SINK', 'STONE'], 'WATER', 'What it falls on'),
    drops: count(1, 40, 'How many drops'),
    every: seconds(0.9, 0.05, 6, 'Seconds between drops'),
    cave: share(0, 'Echo of a cave'),
  },
  channels: (p) => (p.cave > 0 ? 2 : 1),
  loops: (p) => p.drops > 1,
  seconds: (p) => (p.drops > 1 ? p.drops * p.every : 0.6 + 2.6 * p.cave),
  level: () => -31,
  make(stage, p, rng) {
    const pan = p.cave > 0 ? 0.4 : 0;
    const ats = p.drops > 1 ? beats(rng, stage.seconds, p.every, 0.16) : [0];
    const plate = new Body(
      rng.fork(1),
      p.into === 'SINK'
        ? { material: 'metal', size: 0.4, damped: 0.8 }
        : { material: 'stone', size: 0.1, damped: 0.4 },
    );
    for (const at of ats) {
      const g = rng.range(0.7, 1);
      if (p.into === 'WATER') stage.add(plink(rng, rng.range(0.3, 1)), at, g, rng.spread(pan));
      else {
        stage.add(plate.hit(rng, 0.25, 0.15).loud(-3), at, g, rng.spread(pan));
        stage.add(new Wave(0.03).white(rng).high(1800).low(7000).percuss(0.0005, 0.025).loud(-5), at, g);
        stage.add(plink(rng, 0.1).loud(-9), at + 0.004, g);
      }
    }
    if (p.cave > 0) stage.room('cave', 0.9 * p.cave, 1 - 0.4 * p.cave);
  },
});

const splash = defineSound({
  id: 'sfx.splash',
  label: 'Splash',
  group: 'Water',
  about:
    'Something falls into water: a pebble, a person, a car. A slap, the hole that closes with a gulp, spray and drops.',
  words: 'water dive jump plunge fall pool pond puddle stone',
  params: {
    size: share(0.45, '0 a pebble … 0.5 a person … 1 a car'),
    spray: share(0.6, 'How much water is thrown up'),
  },
  channels: 2,
  seconds: (p) => lerp(0.9, 3.4, p.size),
  level: (p) => lerp(-26, -15, p.size),
  make(stage, p, rng) {
    const s = p.size;
    const slap = new Wave(0.09 + 0.14 * s)
      .white(rng)
      .low(ratio(5200, 2600, s))
      .high(ratio(500, 120, s));
    stage.add(slap.percuss(0.0012, 0.05 + 0.16 * s).loud(-3));
    if (s > 0.25) stage.add(thud(rng, ratio(140, 52, s), 0.1 + 0.25 * s, 0.3).loud(-3 + 3 * s));
    spray(stage, rng.fork(1), 0.004, stage.seconds * 0.6, s, 0.25 + 0.75 * p.spray);
    // the hole closes: large bubbles first, then a cloud of them comes up
    const shut = lerp(0.03, 0.26, s);
    const big = bubbles(rng.fork(2), 8, 0.003 * (1 + 3 * s), 0.008 + 0.03 * s, 0.3);
    for (let i = 0; i < 3 + 5 * s; i++)
      stage.add(rng.pick(big), shut + rng.range(0, 0.05 + 0.14 * s), rng.range(0.35, 0.9), rng.spread(0.3));
    const small = bubbles(rng.fork(3), 26, 0.0012, 0.003 + 0.009 * s);
    const span = stage.seconds * 0.7;
    const rate = lerp(26, 170, s);
    for (const at of moments(rng, span, (t) => rate * (1 - t / span) ** 2, rate))
      stage.add(rng.pick(small), shut + at, 0.35 * uneven(rng, 2), rng.spread(0.6));
    // what was thrown up comes down
    const back = lerp(0.16, 0.6, s);
    const down = stage.seconds - back - 0.15;
    const rain = 150 * p.spray * (0.35 + s);
    for (const at of moments(rng, down, (t) => rain * Math.min(1, t / 0.1) * (1 - t / down) ** 2, rain))
      stage.add(rng.pick(small), back + at, 0.22 * uneven(rng, 2), rng.spread(0.9));
    stage.room('outdoors', 0.12);
  },
});

const pour = defineSound({
  id: 'sfx.pour',
  label: 'Pouring',
  group: 'Water',
  about:
    'A liquid poured into a glass, a cup or a bucket: the note climbs as it fills. The accent is when it is full.',
  words: 'fill glass cup bucket tea coffee milk drink bottle water jug',
  params: {
    into: kind(['GLASS', 'CUP', 'BUCKET', 'BATH'], 'GLASS', 'What it runs into'),
    seconds: seconds(2.6, 0.5, 20),
    flow: share(0.5, '0 a trickle … 1 a gush'),
  },
  channels: 1,
  seconds: (p) => p.seconds + 0.6,
  level: (p) => lerp(-30, -24, p.flow),
  make(stage, p, rng) {
    const t = p.seconds;
    const [empty, full, q] = {
      GLASS: [620, 2600, 7],
      CUP: [480, 1500, 5],
      BUCKET: [170, 620, 4],
      BATH: [240, 420, 1.2],
    }[p.into];
    const n = new Wave(t + 0.1).length;
    const flow = drift(n, rng, 9);
    const jet = new Wave(t + 0.1).pink(rng);
    for (let i = 0; i < n; i++) jet.data[i] *= 0.7 + 0.3 * flow[i];
    // the air above the water is a pipe that gets shorter
    const tone = jet.copy().sweep(
      controlOf(n, (i) =>
        Math.min(9000, 1 / (1 / empty + (1 / full - 1 / empty) * Math.min(1, i / (t * 48000)))),
      ),
      q,
    );
    stage.add(
      tone
        .shape(
          [
            [0, 0],
            [0.05, 1],
            [t - 0.05, 1],
            [t + 0.08, 0],
          ],
          1,
        )
        .loud(0),
    );
    stage.add(
      jet
        .high(1100)
        .low(6500)
        .shape(
          [
            [0, 0],
            [0.05, 1],
            [t - 0.05, 0.8],
            [t + 0.08, 0],
          ],
          1,
        )
        .loud(-12),
    );
    const b = bubbles(rng.fork(1), 30, 0.0011, p.into === 'GLASS' || p.into === 'CUP' ? 0.004 : 0.011);
    for (const at of moments(rng, t, lerp(40, 150, p.flow)))
      stage.add(rng.pick(b), at + 0.04, 0.5 * uneven(rng, 2));
    for (const at of moments(rng, 0.4, 9)) stage.add(plink(rng, 0.4), t + at, 0.25);
    if (p.into === 'BATH') stage.room('room', 0.3);
    return t;
  },
});

const bubbling = defineSound({
  id: 'sfx.bubbles',
  label: 'Bubbles',
  group: 'Water',
  about:
    'Bubbles: rising from a diver, boiling in a pot, thick in a swamp or a witch’s cauldron, or one big glug.',
  words: 'underwater boil potion cauldron swamp mud aquarium glug diver gurgle',
  params: {
    kind: kind(
      ['RISING', 'BOILING', 'CAULDRON', 'GLUG'],
      'RISING',
      'What bubbles. GLUG happens once, the others go round',
    ),
    seconds: seconds(6, 0.5, 40),
    amount: share(0.5, '0 now and then … 1 wild'),
  },
  channels: 2,
  loops: (p) => p.kind !== 'GLUG',
  seconds: (p) => p.seconds,
  level: (p) => ({ RISING: -27, BOILING: -29, CAULDRON: -25, GLUG: -23 })[p.kind],
  make(stage, p, rng) {
    const t = p.seconds;
    const thick = p.kind === 'CAULDRON';
    const [small, large] = p.kind === 'BOILING' ? [0.002, 0.012] : thick ? [0.006, 0.034] : [0.0022, 0.014];
    const set = bubbles(rng.fork(1), 44, small, large, thick ? 0.4 : 0.22);
    if (p.kind === 'GLUG') {
      const glugs = Math.max(1, Math.round(t * lerp(2.5, 6, p.amount)));
      for (let i = 0; i < glugs; i++) {
        const at = ((i + rng.range(0, 0.25)) * t * 0.85) / glugs;
        stage.add(bubble(rng, rng.range(0.013, 0.02), 0.55).loud(0), at, rng.range(0.7, 1), rng.spread(0.15));
        for (let k = 0; k < 3; k++)
          stage.add(rng.pick(set), at + rng.range(0.03, 0.12), 0.35, rng.spread(0.3));
      }
      return;
    }
    const rate = thick ? lerp(4, 22, p.amount) : lerp(12, 110, p.amount);
    // they come in clusters
    const flock = drift(stage.length, rng, 1.7, true);
    for (const at of moments(
      rng,
      t,
      (s) =>
        rate *
        (0.35 + 0.65 * Math.max(0, 0.5 + 0.7 * flock[Math.min(stage.length - 1, Math.floor(s * 48000))])),
      rate,
    ))
      stage.add(rng.pick(set), at, uneven(rng, 1.6), rng.spread(0.7));
    if (p.kind === 'BOILING') {
      const seethe = stage.wave().pink(rng).band(900, 0.5);
      for (let i = 0; i < seethe.length; i++) seethe.data[i] *= 0.7 + 0.3 * flock[i];
      stage.add(seethe.loud(-6));
    } else if (thick) {
      stage.add(stage.wave().brown(rng).low(220).high(45).loud(-8));
      stage.room('room', 0.3);
    } else {
      stage.each((w) => w.low(3200));
      stage.wide((side) =>
        stage
          .wave()
          .brown(rng.fork(side + 7))
          .low(260)
          .high(40)
          .loud(-9),
      );
    }
  },
});

const STREAMS = ['BROOK', 'RIVER', 'WATERFALL', 'FOUNTAIN', 'GUTTER'] as const;

const stream = defineSound({
  id: 'ambience.stream',
  label: 'Running water',
  group: 'Water',
  about: 'Water that runs: a brook over stones, a broad river, a waterfall, a fountain, a gutter after rain.',
  words: 'brook creek river waterfall fountain gutter flowing babbling water bed',
  params: {
    kind: kind(STREAMS, 'BROOK', 'What runs'),
    seconds: bedSeconds(20),
  },
  seconds: (p) => p.seconds,
  level: (p) => ({ BROOK: -31, RIVER: -30, WATERFALL: -23, FOUNTAIN: -30, GUTTER: -31 })[p.kind],
  make(stage, p, rng) {
    const n = stage.length;
    const s = {
      BROOK: { rate: 130, small: 0.0016, large: 0.009, bed: -3, low: 350, high: 6000 },
      RIVER: { rate: 70, small: 0.003, large: 0.02, bed: 0, low: 90, high: 1300 },
      WATERFALL: { rate: 60, small: 0.002, large: 0.012, bed: 3, low: 70, high: 7000 },
      FOUNTAIN: { rate: 170, small: 0.0012, large: 0.005, bed: -5, low: 700, high: 6500 },
      GUTTER: { rate: 150, small: 0.0013, large: 0.0055, bed: -10, low: 500, high: 3600 },
    }[p.kind];
    const slow = drift(n, rng.fork(1), 0.5, true);
    stage.wide((side) => {
      const r = rng.fork(2 + side);
      const w = stage.wave().pink(r).high(s.low).low(s.high);
      const own = drift(n, r, 3.5, true);
      for (let i = 0; i < n; i++) w.data[i] *= 0.82 + 0.1 * own[i] + 0.08 * slow[i];
      return w.loud(s.bed);
    });
    // a few places where it falls over a stone, each with its own bubbles
    for (let k = 0; k < 5; k++) {
      const r = rng.fork(10 + k);
      const pan = -0.8 + 0.4 * k + r.spread(0.15);
      const set = bubbles(r, 24, s.small * r.range(0.8, 1.4), s.large * r.range(0.6, 1));
      const flow = drift(n, r, 1.8, true);
      const most = s.rate / 2.5;
      for (const at of moments(
        r,
        stage.seconds,
        (t) => most * (0.35 + 0.65 * Math.max(0, 0.4 + flow[Math.min(n - 1, Math.floor(t * 48000))])),
        most,
      ))
        stage.add(r.pick(set), at, 0.75 * uneven(r, 1.7), pan);
    }
    if (p.kind === 'GUTTER') stage.room('small', 0.3);
  },
});

const sea = defineSound({
  id: 'ambience.sea',
  label: 'Sea',
  group: 'Water',
  about: 'Waves that roll in, break and run back over the beach, over rocks, or the open sea around a ship.',
  words: 'ocean waves beach surf shore coast tide seaside',
  params: {
    kind: kind(['BEACH', 'ROCKS', 'OPEN'], 'BEACH', 'What the waves meet'),
    size: share(0.4, '0 a calm bay … 1 a storm'),
    seconds: bedSeconds(32),
  },
  seconds: (p) => p.seconds,
  level: (p) => lerp(-32, -23, p.size),
  make(stage, p, rng) {
    const n = stage.length;
    const t = p.seconds;
    const slow = drift(n, rng.fork(1), 0.3, true);
    stage.wide((side) => {
      const r = rng.fork(2 + side);
      const w = stage
        .wave()
        .pink(r)
        .low(ratio(500, 900, p.size))
        .high(60)
        .add(stage.wave().brown(r).low(190).high(35), 0, 0.8);
      for (let i = 0; i < n; i++) w.data[i] *= 0.8 + 0.2 * slow[i];
      return w.loud(p.kind === 'OPEN' ? -2 : -9);
    });
    const every = lerp(5.2, 8.5, p.size) * (p.kind === 'OPEN' ? 0.6 : 1);
    const waves = beats(rng, t, every, 0.4);
    waves.forEach((at, i) => {
      const r = rng.fork(100 + i);
      const g = r.range(0.55, 1);
      const pan = r.spread(0.45);
      const rise = every * r.range(0.24, 0.34);
      const fall = every * r.range(0.75, 1);
      const long = rise + fall;
      stage.wide(
        (side) => {
          const q = r.fork(side);
          const w = new Wave(long).pink(q);
          const foam = drift(w.length, q, 12);
          for (let k = 0; k < w.length; k++) w.data[k] *= 0.8 + 0.2 * foam[k];
          // it darkens as it comes, breaks bright, and hisses away over the sand
          w.sweep(
            curve(
              w.length,
              p.kind === 'OPEN'
                ? [
                    [0, 300],
                    [rise, 900],
                    [long, 280],
                  ]
                : [
                    [0, 260],
                    [rise * 0.8, 700],
                    [rise * 1.08, ratio(2600, 4200, p.size)],
                    [rise + fall * 0.4, 1900],
                    [long, 3000],
                  ],
              'ratio',
            ),
            0.55,
            'low',
          );
          if (p.kind !== 'OPEN') w.lowShelf(200, 2);
          return w
            .shape(
              [
                [0, 0],
                [rise * 0.7, 0.42],
                [rise, 1],
                [rise + fall * 0.22, 0.66],
                [rise + fall * 0.6, 0.3],
                [long, 0],
              ],
              1.8,
            )
            .loud(0)
            .gain(1 + (side ? pan : -pan) * 0.45);
        },
        at,
        g,
      );
      if (p.kind === 'OPEN') return;
      const back = new Wave(fall).white(r).high(2600).low(9000);
      stage.add(
        back
          .shape([
            [0, 0],
            [fall * 0.35, 1],
            [fall, 0],
          ])
          .loud(-14),
        at + rise * 1.1,
        g,
        -pan,
      );
      if (p.kind === 'ROCKS') {
        stage.add(thud(r, 62, 0.4, 0.3).loud(-3), at + rise, g, pan);
        spray(stage, r.fork(5), at + rise, 1.3, 0.8, 0.5 * g);
      }
      const set = bubbles(r.fork(6), 14, 0.0014, 0.006);
      for (const s of moments(r, fall * 0.8, (x) => 40 * (1 - x / fall), 40))
        stage.add(r.pick(set), at + rise + s, 0.13 * uneven(r, 2), r.spread(0.9));
    });
  },
});

// ------------------------------------------------------------------------------------ weather

const WINDS = ['OPEN', 'LEAVES', 'GRASS', 'HOWL', 'SNOW', 'DESERT'] as const;

const wind = defineSound({
  id: 'ambience.wind',
  label: 'Wind',
  group: 'Weather',
  about:
    'Wind that comes and goes: over open land, in leaves, in grass, howling round a house, in a snowstorm, in a desert.',
  words: 'breeze gust storm leaves trees blizzard howling air hill mountain',
  params: {
    kind: kind(WINDS, 'LEAVES', 'What it blows through'),
    strength: share(0.4, '0 a breath … 1 a storm'),
    gusts: share(0.5, '0 steady … 1 it comes in blows'),
    seconds: bedSeconds(28),
  },
  seconds: (p) => p.seconds,
  level: (p) => lerp(-38, -22, p.strength),
  make(stage, p, rng) {
    const n = stage.length;
    const t = p.seconds;
    const a = drift(n, rng.fork(1), lerp(0.16, 0.4, p.strength), true);
    const b = drift(n, rng.fork(2), lerp(0.7, 1.5, p.strength), true);
    /** How hard it blows, about 0.15 … 1. */
    const force = controlOf(n, (i) => {
      const k = i % n;
      return Math.max(0.08, 0.55 + p.gusts * (0.36 * a[k] + 0.13 * b[k]));
    });
    const strong = ratio(0.6, 1.8, p.strength);
    stage.wide((side) => {
      const r = rng.fork(3 + side);
      const w = stage.wave().pink(r);
      const own = drift(n, r, 0.5, true);
      const f = controlOf(n, (i) => ratio(170, 760, force[i % n]) * strong * (1 + 0.18 * own[i % n]));
      w.sweep(f, 0.75).thin(70);
      for (let i = 0; i < n; i++) w.data[i] *= force[i] ** 1.7;
      return w.loud(p.kind === 'LEAVES' || p.kind === 'GRASS' ? -6 : 0);
    });
    if (p.kind === 'LEAVES' || p.kind === 'GRASS') {
      const leaves = p.kind === 'LEAVES';
      stage.wide((side) => {
        const r = rng.fork(7 + side);
        const w = stage
          .wave()
          .white(r)
          .high(leaves ? 1500 : 2600)
          .low(leaves ? 7500 : 9500);
        const shiver = drift(n, r, leaves ? 17 : 11, true);
        const own = drift(n, r, 0.8, true);
        for (let i = 0; i < n; i++)
          w.data[i] *= force[i] ** 2.2 * (0.7 + 0.3 * shiver[i]) * (0.8 + 0.2 * own[i]);
        return w.loud(0);
      });
      // single leaves that touch
      const ticks = takes(rng.fork(9), 16, (r) =>
        new Wave(0.03).white(r).band(r.range(2200, 6500), 1.2).percuss(0.001, 0.025).loud(0),
      );
      const most = leaves ? 60 * (0.4 + p.strength) : 30;
      for (const at of moments(
        rng,
        t,
        (s) => most * force[Math.min(n - 1, Math.floor(s * 48000))] ** 2,
        most,
      ))
        stage.add(rng.pick(ticks), at, 0.1 * uneven(rng, 2), rng.spread(0.9));
      if (leaves && p.strength > 0.6)
        for (const at of moments(rng, t, 0.25))
          stage.add(
            creaking(rng, 'WOOD', rng.range(0.4, 1), 0.6).loud(-10),
            at,
            rng.range(0.3, 1),
            rng.spread(0.6),
          );
    }
    if (p.kind === 'HOWL') {
      // cracks and corners whistle, each at its own pitch, only when it blows hard enough
      [1, 1.34, 1.9].forEach((r, k) => {
        const own = drift(n, rng.fork(20 + k), 0.45, true);
        const f = controlOf(n, (i) => 330 * r * (0.72 + 0.5 * force[i % n]) * (1 + 0.05 * own[i % n]));
        const w = stage
          .wave()
          .white(rng.fork(30 + k))
          .sweep(f, 26);
        for (let i = 0; i < n; i++) w.data[i] *= Math.max(0, force[i] - 0.3) ** 1.6 * (0.6 + 0.4 * own[i]);
        stage.add(w.loud(-3 - 3 * k), 0, 1, [-0.4, 0.5, 0.1][k]);
      });
    }
    if (p.kind === 'SNOW' || p.kind === 'DESERT') {
      const w = stage
        .wave()
        .white(rng.fork(40))
        .band(p.kind === 'SNOW' ? 3400 : 5200, 0.6);
      const hiss = drift(n, rng.fork(41), 2.4, true);
      for (let i = 0; i < n; i++) w.data[i] *= force[i] ** 2.4 * (0.6 + 0.4 * hiss[i]);
      stage.add(w.loud(-13), 0, 1, 0.15);
    }
  },
});

const RAINS = ['OPEN', 'ROOF', 'TIN_ROOF', 'LEAVES', 'WINDOW', 'UMBRELLA', 'PUDDLES'] as const;

const rain = defineSound({
  id: 'ambience.rain',
  label: 'Rain',
  group: 'Weather',
  about:
    'Rain by what it falls on: open ground, a roof from inside, a tin roof, leaves, a window pane, an umbrella, puddles.',
  words: 'drizzle shower downpour storm drops wet weather',
  params: {
    on: kind(RAINS, 'OPEN', 'What it falls on'),
    amount: share(0.5, '0 a drizzle … 1 a downpour'),
    seconds: bedSeconds(20),
  },
  seconds: (p) => p.seconds,
  level: (p) => lerp(-37, -24, p.amount),
  make(stage, p, rng) {
    const n = stage.length;
    const t = p.seconds;
    const s = {
      OPEN: { low: 500, high: 8500, bed: 0, drops: -12, rate: 50 },
      ROOF: { low: 160, high: 1500, bed: -2, drops: -8, rate: 45 },
      TIN_ROOF: { low: 400, high: 6000, bed: -5, drops: -4, rate: 70 },
      LEAVES: { low: 700, high: 6500, bed: -3, drops: -6, rate: 80 },
      WINDOW: { low: 250, high: 2600, bed: -4, drops: -4, rate: 40 },
      UMBRELLA: { low: 300, high: 7000, bed: -7, drops: -3, rate: 60 },
      PUDDLES: { low: 600, high: 8000, bed: -3, drops: -6, rate: 60 },
    }[p.on];
    const slow = drift(n, rng.fork(1), 0.35, true);
    stage.wide((side) => {
      const r = rng.fork(2 + side);
      // thousands of drops far off are noise
      const w = stage
        .wave()
        .white(r, 0.5)
        .pink(r, 1)
        .high(s.low)
        .low(ratio(s.high * 0.65, s.high, p.amount))
        .soften(9000);
      for (let i = 0; i < n; i++) w.data[i] *= 0.92 + 0.08 * slow[i];
      return w.loud(s.bed + lerp(-5, 2, p.amount));
    });
    if (p.on === 'OPEN' || p.on === 'PUDDLES')
      stage.wide((side) =>
        stage
          .wave()
          .brown(rng.fork(50 + side))
          .low(320)
          .high(60)
          .loud(s.bed - 9),
      );
    const drops = takes(rng.fork(4), 40, (r) => {
      const big = r.next() ** 1.5;
      if (p.on === 'PUDDLES' || (p.on === 'OPEN' && r.chance(0.35))) return plink(r, big * 0.8).loud(0);
      if (p.on === 'TIN_ROOF')
        return new Body(r, { material: 'metal', size: r.range(0.35, 0.8), damped: 0.84 })
          .hit(r, 0.35 + 0.4 * big, 0.1)
          .loud(0);
      if (p.on === 'ROOF')
        return new Body(r, { material: 'wood', size: r.range(0.3, 0.7), damped: 0.6 })
          .hit(r, 0.3 + 0.3 * big, 0.45)
          .loud(0);
      if (p.on === 'WINDOW') {
        const pane = new Body(r, { material: 'glass', size: r.range(0.5, 0.8), damped: 0.93 }).hit(
          r,
          0.4,
          0.14,
        );
        return pane.add(new Wave(0.02).white(r).high(1500).percuss(0.0005, 0.018).loud(-4)).loud(0);
      }
      const w = new Wave(0.05)
        .white(r)
        .band(p.on === 'UMBRELLA' ? r.range(700, 1900) : r.range(1500, 5000), 0.9)
        .percuss(0.0006, r.range(0.012, 0.04));
      if (p.on === 'UMBRELLA')
        w.add(new Wave(0.05).sine(r.range(180, 320), 0.4).percuss(0.001, 0.045).loud(-4));
      return w.loud(0);
    });
    const rate = s.rate * ratio(0.35, 3.2, p.amount);
    const g = 10 ** (s.drops / 20);
    for (const at of moments(rng, t, rate))
      stage.add(rng.pick(drops), at, g * uneven(rng, 2.6), rng.spread(0.95));
    if (p.on === 'ROOF' || p.on === 'WINDOW') stage.room('room', 0.25);
  },
});

export const WATER_SOUNDS: readonly SoundGenerator[] = [
  drip,
  splash,
  pour,
  bubbling,
  stream,
  sea,
  wind,
  rain,
];
