import type { Rng } from '../../generate/random';
import { controlOf, drift } from '../dsp/control';
import { moments, takes, uneven } from '../dsp/grains';
import { Body } from '../dsp/modes';
import { Stage } from '../dsp/stage';
import { Wave } from '../dsp/wave';
import { ANIMAL_SOUNDS } from './animals';
import { bedSeconds, defineSound, kind, lerp, ratio, share, type SoundGenerator } from './define';
import { MACHINE_SOUNDS } from './machines';
import { PEOPLE_SOUNDS } from './people';
import { WATER_SOUNDS } from './water';

/*
 * Places: beds that lie under a scene so that it is never silent. Most are put together from the other
 * generators, set back as far as they are in life.
 */

const PARTS = new Map(
  [...WATER_SOUNDS, ...ANIMAL_SOUNDS, ...PEOPLE_SOUNDS, ...MACHINE_SOUNDS].map((g) => [g.id, g]),
);

interface Layer {
  /** Loudness of the layer (dB, against the others). */
  db: number;
  params?: Record<string, unknown>;
  /** Heard from afar or through a wall: what is above this (Hz) is gone. */
  low?: number;
}

/** A turn of another generator's sound under this one; one that ends is played once, at `at` seconds. */
function under(stage: Stage, rng: Rng, id: string, layer: Layer, at = 0, pan = 0): void {
  const g = PARTS.get(id)!;
  const params = g.params.parse(layer.params ?? {}) as Record<string, unknown>;
  const loops = g.loops(params);
  const own = new Stage(loops ? stage.seconds : g.seconds(params), true, loops);
  g.make(own, params, rng);
  const both = own.left.copy().add(own.right, 0, 1).gain(0.5);
  const now = both.top() > 0 ? both.copy().loud(0) : both;
  const k = both.top() > 0 ? (now.top() / both.top()) * 10 ** (layer.db / 20) : 0;
  const parts = own.waves.map((w) => {
    const x = new Wave(w.data, loops);
    return layer.low ? x.low(layer.low).low(layer.low * 1.4) : x;
  });
  const side = Math.max(-1, Math.min(1, pan));
  stage.pair(parts[0].gain(1 - Math.max(0, side) * 0.7), parts[1].gain(1 + Math.min(0, side) * 0.7), at, k);
}

/** The air of a place: what is left when everything is quiet. */
function air(stage: Stage, rng: Rng, low: number, high: number, db: number): void {
  const n = stage.length;
  const slow = drift(n, rng.fork(1), 0.3, true);
  stage.wide((side) => {
    const w = stage
      .wave()
      .pink(rng.fork(2 + side))
      .high(low)
      .low(high)
      .soften(high * 1.5);
    for (let i = 0; i < n; i++) w.data[i] *= 0.9 + 0.1 * slow[i];
    return w.loud(db);
  });
}

const ROOMTONES = ['ROOM', 'OFFICE', 'HALL', 'CELLAR', 'CAVE', 'SPACESHIP', 'CAR'] as const;

const room = defineSound({
  id: 'ambience.room',
  label: 'Room tone',
  group: 'Places',
  about:
    'The silence of a place indoors, so that dialogue does not stand in a hole: a living room, an office, a hall, a cellar, a cave with drops, a spaceship’s cabin, the inside of a car.',
  words: 'interior indoors quiet silence house kitchen bedroom school dungeon cabin room tone',
  params: { kind: kind(ROOMTONES, 'ROOM', 'Which place'), seconds: bedSeconds(24) },
  seconds: (p) => p.seconds,
  level: (p) =>
    ({ ROOM: -49, OFFICE: -43, HALL: -45, CELLAR: -45, CAVE: -40, SPACESHIP: -36, CAR: -35 })[p.kind],
  make(stage, p, rng) {
    const n = stage.length;
    const t = p.seconds;
    const hum = (f: number, db: number) =>
      stage.add(
        stage
          .wave()
          .sine(f, 0.7)
          .sine(f * 2, 0.4, 0.3)
          .sine(f * 3, 0.15)
          .loud(db),
      );
    if (p.kind === 'ROOM') {
      air(stage, rng, 55, 1600, 0);
      hum(100, -13);
      const board = new Body(rng.fork(5), { material: 'wood', size: 0.6, damped: 0.6 });
      for (const at of moments(rng, t, 0.06))
        stage.add(board.hit(rng, 0.3, 0.4).loud(-5), at, rng.range(0.3, 1), rng.spread(0.7));
    } else if (p.kind === 'OFFICE') {
      air(stage, rng, 90, 3200, 0);
      hum(100, -9);
      under(stage, rng.fork(3), 'ambience.crowd', {
        db: -11,
        params: { place: 'ROOM', many: 0.25, lively: 0.15, seconds: t },
        low: 700,
      });
    } else if (p.kind === 'HALL') {
      air(stage, rng, 45, 1100, 0);
      const drone = stage.wave().brown(rng).low(160).high(35);
      stage.add(drone.loud(-3));
      const thing = new Body(rng.fork(5), { material: 'wood', size: 0.5, damped: 0.3 });
      for (const at of moments(rng, t, 0.09))
        stage.add(thing.hit(rng, 0.4, 0.3).loud(-4), at, rng.range(0.2, 0.8), rng.spread(0.8));
      stage.room('church', 0.5);
    } else if (p.kind === 'CELLAR') {
      air(stage, rng, 40, 700, 0);
      hum(50, -8);
      under(stage, rng.fork(4), 'sfx.drip', {
        db: -7,
        params: {
          drops: Math.max(1, Math.min(40, Math.round(t / 3.7))),
          every: Math.min(6, t / Math.max(1, Math.round(t / 3.7))),
          cave: 0.3,
        },
      });
    } else if (p.kind === 'CAVE') {
      air(stage, rng, 60, 900, -4);
      const breath = stage
        .wave()
        .pink(rng.fork(9))
        .sweep(
          controlOf(n, (i) => 210 + 60 * Math.sin((2 * Math.PI * i * Math.max(1, Math.round(t / 9))) / n)),
          3,
        );
      stage.add(breath.loud(-3));
      const every = t / Math.max(1, Math.round(t / 1.9));
      under(stage, rng.fork(4), 'sfx.drip', {
        db: 2,
        params: { drops: Math.max(1, Math.round(t / every)), every, cave: 0.9 },
      });
    } else if (p.kind === 'SPACESHIP') {
      air(stage, rng, 70, 1500, 0);
      const beat = drift(n, rng.fork(6), 0.25, true);
      for (const [f, db, pan] of [
        [55, 0, 0],
        [82.6, -4, -0.4],
        [110.4, -7, 0.4],
        [331, -21, 0.2],
        [664, -27, -0.3],
      ]) {
        const w = stage.wave().sine(f, 1);
        for (let i = 0; i < n; i++) w.data[i] *= 0.85 + 0.15 * beat[i] * (pan < 0 ? -1 : 1);
        stage.add(w.loud(db), 0, 1, pan);
      }
      for (const at of moments(rng, t, 0.16))
        stage.add(
          new Wave(0.12)
            .sine(rng.pick([990, 1320, 1760]), 1)
            .percuss(0.004, 0.11)
            .loud(-16),
          at,
          rng.range(0.4, 1),
          rng.spread(0.7),
        );
    } else {
      stage.wide((side) =>
        stage
          .wave()
          .brown(rng.fork(side + 2))
          .low(260)
          .high(38)
          .loud(0),
      );
      const road = drift(n, rng.fork(8), 6, true);
      stage.wide((side) => {
        const w = stage
          .wave()
          .pink(rng.fork(side + 12))
          .band(750, 0.4);
        for (let i = 0; i < n; i++) w.data[i] *= 0.85 + 0.15 * road[i];
        return w.loud(-7);
      });
      under(stage, rng.fork(3), 'sfx.engine', {
        db: -8,
        params: { action: 'DRIVE', seconds: Math.min(40, t) },
        low: 330,
      });
    }
  },
});

const city = defineSound({
  id: 'ambience.city',
  label: 'City',
  group: 'Places',
  about:
    'A city: a distant hum, a busy street with cars that pass, a quiet street at night, a harbour, a railway station.',
  words: 'traffic street urban town road cars harbour port station downtown',
  params: {
    kind: kind(['DISTANT', 'STREET', 'NIGHT_STREET', 'HARBOUR', 'STATION'], 'STREET', 'Which part of it'),
    busy: share(0.5, '0 early Sunday … 1 rush hour'),
    seconds: bedSeconds(32),
  },
  seconds: (p) => p.seconds,
  level: (p) =>
    ({ DISTANT: -40, STREET: -30, NIGHT_STREET: -40, HARBOUR: -33, STATION: -30 })[p.kind] +
    lerp(-3, 3, p.busy),
  make(stage, p, rng) {
    const t = p.seconds;
    const n = stage.length;
    const swell = drift(n, rng.fork(1), 0.25, true);
    stage.wide((side) => {
      const w = stage
        .wave()
        .pink(rng.fork(2 + side))
        .low(p.kind === 'STREET' ? 900 : 480)
        .high(45)
        .add(
          stage
            .wave()
            .brown(rng.fork(5 + side))
            .low(180)
            .high(35),
          0,
          0.7,
        );
      for (let i = 0; i < n; i++) w.data[i] *= 0.82 + 0.18 * swell[i];
      return w.loud(p.kind === 'DISTANT' ? 0 : -5);
    });
    const cars = (rate: number, far: number, db: number) => {
      for (const at of moments(rng, t, rate)) {
        const long = rng.range(4, 7);
        under(
          stage,
          rng.fork(Math.round(at * 100)),
          'sfx.engine',
          {
            db: db + rng.range(-6, 0),
            params: {
              vehicle: rng.pick(['CAR', 'CAR', 'CAR', 'TRUCK', 'SCOOTER']),
              action: 'PASS',
              speed: rng.range(0.25, 0.5),
              seconds: long,
            },
            low: far,
          },
          at,
          rng.spread(0.6),
        );
      }
    };
    const horns = (
      rate: number,
      sorts: readonly string[],
      db: number,
      low: number,
      long: readonly [number, number],
    ) => {
      for (const at of moments(rng, t, rate))
        under(
          stage,
          rng.fork(900 + Math.round(at * 100)),
          'sfx.horn',
          {
            db: db + rng.range(-7, 0),
            params: { kind: rng.pick(sorts), times: rng.int(1, 2), seconds: rng.range(long[0], long[1]) },
            low,
          },
          at,
          rng.spread(0.9),
        );
    };
    if (p.kind === 'STREET') {
      cars(lerp(0.12, 0.42, p.busy), 5000, 2);
      horns(0.05 + 0.06 * p.busy, ['CAR'], -9, 2200, [0.15, 0.5]);
      under(stage, rng.fork(6), 'ambience.crowd', {
        db: -13,
        params: { place: 'MARKET', many: 0.3, lively: 0.1, seconds: t },
        low: 2500,
      });
    } else if (p.kind === 'DISTANT') {
      horns(0.05, ['CAR', 'TRUCK'], -14, 1100, [0.2, 0.7]);
      cars(0.1, 700, -8);
    } else if (p.kind === 'NIGHT_STREET') {
      cars(0.05 + 0.07 * p.busy, 1800, -1);
      under(stage, rng.fork(7), 'sfx.machine', { db: -14, params: { kind: 'HUM', seconds: t } });
      if (rng.chance(0.7))
        under(
          stage,
          rng.fork(8),
          'sfx.dog',
          { db: -10, params: { times: 3 }, low: 1300 },
          rng.range(0, t),
          rng.spread(0.9),
        );
    } else if (p.kind === 'HARBOUR') {
      under(stage, rng.fork(6), 'ambience.sea', { db: -3, params: { kind: 'OPEN', size: 0.15, seconds: t } });
      under(stage, rng.fork(7), 'ambience.birds', {
        db: -5,
        params: { place: 'HARBOUR', busy: 0.3 * p.busy + 0.1, seconds: t },
      });
      horns(0.05, ['SHIP'], -5, 700, [1.4, 2.6]);
    } else {
      under(stage, rng.fork(6), 'ambience.crowd', {
        db: 0,
        params: { place: 'MARKET', many: lerp(0.3, 0.9, p.busy), lively: 0.3, seconds: t },
      });
      under(
        stage,
        rng.fork(7),
        'sfx.train',
        {
          db: -3,
          params: { kind: 'ELECTRIC', action: 'PASS', speed: 0.15, seconds: Math.min(14, t * 0.7) },
          low: 2000,
        },
        rng.range(0, t),
        0.4,
      );
      horns(0.05, ['TRAIN'], -10, 1500, [0.4, 0.9]);
      stage.room('hall', 0.6);
    }
  },
});

const nature = defineSound({
  id: 'ambience.nature',
  label: 'Out in the open',
  group: 'Places',
  about:
    'A whole place outdoors by the hour: a forest by day, a wood at night, a meadow in summer, a farmyard, a jungle, a swamp, a mountain top.',
  words:
    'forest woods night meadow field farm jungle swamp mountain countryside garden park outdoors evening',
  params: {
    kind: kind(
      ['FOREST', 'NIGHT', 'MEADOW', 'FARM', 'JUNGLE', 'SWAMP', 'MOUNTAIN'],
      'FOREST',
      'Where, and when',
    ),
    life: share(0.5, '0 hardly an animal … 1 full of them'),
    wind: share(0.3, 'How much wind there is'),
    seconds: bedSeconds(36),
  },
  seconds: (p) => p.seconds,
  level: (p) =>
    ({ FOREST: -36, NIGHT: -39, MEADOW: -38, FARM: -36, JUNGLE: -33, SWAMP: -35, MOUNTAIN: -36 })[p.kind] +
    5 * p.wind,
  make(stage, p, rng) {
    const t = p.seconds;
    const s = { seconds: t };
    const life = (db: number) => db + lerp(-6, 2, p.life);
    const wind = (sort: string, db: number) =>
      under(stage, rng.fork(1), 'ambience.wind', {
        db: db + lerp(-9, 6, p.wind),
        params: { kind: sort, strength: 0.15 + 0.6 * p.wind, ...s },
      });
    const now = (rate: number, f: (at: number, r: Rng) => void) =>
      moments(rng, t, rate * (0.3 + 1.4 * p.life)).forEach((at, i) => f(at, rng.fork(500 + i)));
    if (p.kind === 'FOREST') {
      wind('LEAVES', -4);
      under(stage, rng.fork(2), 'ambience.birds', {
        db: life(0),
        params: { place: 'FOREST', busy: 0.15 + 0.7 * p.life, ...s },
      });
      const twig = takes(rng.fork(3), 4, (r) =>
        new Body(r, { material: 'wood', size: 0.08, damped: 0.75 }).hit(r, 0.7).loud(0),
      );
      for (const at of moments(rng, t, 0.12))
        stage.add(rng.pick(twig), at, 0.12 * uneven(rng, 1.4), rng.spread(0.9));
    } else if (p.kind === 'NIGHT') {
      wind('LEAVES', -8);
      under(stage, rng.fork(2), 'ambience.crickets', {
        db: life(0),
        params: { many: 0.15 + 0.6 * p.life, ...s },
      });
      now(0.05, (at, r) =>
        under(stage, r, 'sfx.owl', { db: -5, params: { far: r.range(0.5, 1) } }, at, r.spread(0.9)),
      );
      now(0.03, (at, r) =>
        under(stage, r, 'sfx.dog', { db: -14, params: { times: r.int(2, 4) }, low: 900 }, at, r.spread(0.9)),
      );
    } else if (p.kind === 'MEADOW') {
      wind('GRASS', -4);
      under(stage, rng.fork(2), 'ambience.crickets', {
        db: life(-3),
        params: { kind: 'GRASSHOPPERS', many: 0.5 * p.life + 0.2, ...s },
      });
      under(stage, rng.fork(3), 'ambience.birds', { db: life(-6), params: { busy: 0.2, ...s } });
      now(0.09, (at, r) =>
        under(
          stage,
          r,
          'sfx.insect',
          {
            db: -9,
            params: { kind: r.pick(['BEE', 'FLY', 'BEE']), action: 'PASS', seconds: r.range(1.6, 3) },
          },
          at,
        ),
      );
    } else if (p.kind === 'FARM') {
      wind('OPEN', -6);
      under(stage, rng.fork(2), 'ambience.birds', {
        db: life(-2),
        params: { place: 'FARM', busy: 0.2 + 0.6 * p.life, ...s },
      });
      now(0.11, (at, r) =>
        under(
          stage,
          r,
          'sfx.farm_animal',
          {
            db: r.range(-9, -3),
            params: { kind: r.pick(['COW', 'SHEEP', 'SHEEP', 'PIG', 'GOAT']), size: r.range(0.4, 0.9) },
            low: r.range(900, 3500),
          },
          at,
          r.spread(0.9),
        ),
      );
      if (p.life > 0.3)
        under(
          stage,
          rng.fork(4),
          'sfx.bird',
          { db: -5, params: { kind: 'ROOSTER' }, low: 2400 },
          rng.range(0, t),
          rng.spread(0.7),
        );
    } else if (p.kind === 'JUNGLE') {
      wind('LEAVES', -9);
      under(stage, rng.fork(2), 'ambience.crickets', {
        db: life(-1),
        params: { kind: 'CICADAS', many: 0.6, ...s },
      });
      under(stage, rng.fork(3), 'ambience.birds', {
        db: life(0),
        params: { place: 'FOREST', busy: 0.5 + 0.4 * p.life, ...s },
      });
      under(stage, rng.fork(4), 'ambience.frogs', { db: life(-7), params: { many: 0.4, ...s } });
      now(0.13, (at, r) =>
        under(
          stage,
          r,
          'sfx.creature',
          {
            db: r.range(-9, -3),
            params: {
              kind: r.pick(['CHATTER', 'SQUEAL', 'CHATTER']),
              size: r.range(0.1, 0.4),
              mood: 0.3,
              seconds: r.range(0.5, 1.6),
            },
            low: 3500,
          },
          at,
          r.spread(0.95),
        ),
      );
      stage.room('outdoors', 0.4);
    } else if (p.kind === 'SWAMP') {
      wind('GRASS', -9);
      under(stage, rng.fork(2), 'ambience.frogs', {
        db: life(0),
        params: { many: 0.2 + 0.7 * p.life, ...s },
      });
      under(stage, rng.fork(3), 'ambience.crickets', { db: life(-5), params: { many: 0.5, ...s } });
      under(stage, rng.fork(4), 'sfx.bubbles', {
        db: -8,
        params: { kind: 'CAULDRON', amount: 0.15, seconds: Math.min(40, t) },
      });
    } else {
      wind('OPEN', 1);
      wind('HOWL', -9);
      now(0.06, (at, r) =>
        under(stage, r, 'sfx.bird', { db: -10, params: { kind: 'CROW' }, low: 1700 }, at, r.spread(0.9)),
      );
    }
  },
});

const underwater = defineSound({
  id: 'ambience.underwater',
  label: 'Under water',
  group: 'Places',
  about:
    'Below the surface: a deep soft roar, currents that move, bubbles that rise; whales call now and then if wanted.',
  words: 'diving ocean deep submarine whale fish aquarium sea bottom',
  params: {
    depth: share(0.5, '0 just below the waves … 1 the deep sea'),
    bubbles: share(0.4, 'How many bubbles rise'),
    whales: share(0, 'How often a whale calls'),
    seconds: bedSeconds(30),
  },
  seconds: (p) => p.seconds,
  level: () => -34,
  make(stage, p, rng) {
    const n = stage.length;
    const t = p.seconds;
    stage.wide((side) => {
      const r = rng.fork(1 + side);
      const way = drift(n, r, 0.35, true);
      const w = stage
        .wave()
        .pink(r)
        .sweep(
          controlOf(n, (i) => ratio(420, 150, p.depth) * (1 + 0.45 * way[i % n])),
          0.6,
          'low',
        )
        .high(28);
      for (let i = 0; i < n; i++) w.data[i] *= 0.8 + 0.2 * way[i];
      return w.loud(0);
    });
    const surge = stage
      .wave()
      .pink(rng.fork(5))
      .band(ratio(620, 300, p.depth), 1.1);
    const swell = drift(n, rng.fork(6), 0.5, true);
    for (let i = 0; i < n; i++) surge.data[i] *= Math.max(0, 0.4 + 0.7 * swell[i]) ** 2;
    stage.add(surge.loud(-6), 0, 1, 0.15);
    if (p.bubbles > 0)
      under(stage, rng.fork(7), 'sfx.bubbles', {
        db: lerp(-16, -4, p.bubbles),
        params: { amount: 0.1 + 0.5 * p.bubbles, seconds: Math.min(40, t) },
        low: 2200,
      });
    if (p.whales > 0)
      moments(rng, t, 0.16 * p.whales).forEach((at, i) => {
        const r = rng.fork(100 + i);
        const long = r.range(1.4, 3.2);
        const w = new Wave(long);
        const f = r.range(170, 420);
        const [a, b, c] = [r.range(0.6, 1.1), r.range(1, 2.1), r.range(0.7, 1.6)];
        const pitch = controlOf(w.length, (k) => {
          const x = Math.min(1, k / w.length);
          return f * (a * (1 - x) ** 2 + 2 * b * x * (1 - x) + c * x * x) * (1 + 0.008 * Math.sin(k / 1400));
        });
        w.sine(pitch, 0.8)
          .sine(
            pitch.map((v) => v * 2),
            0.25,
          )
          .sine(
            pitch.map((v) => v * 3),
            0.1,
          )
          .fade(long * 0.25, long * 0.4);
        stage.add(w.loud(-2), at, r.range(0.4, 1), r.spread(0.8));
      });
    stage.room('cave', 0.35);
    stage.each((w) => w.low(ratio(3200, 1100, p.depth)));
  },
});

const DRONES = ['SPACE', 'EERIE', 'WARM', 'TENSE', 'DREAM'] as const;

const drone = defineSound({
  id: 'ambience.drone',
  label: 'Drone',
  group: 'Places',
  about:
    'A tone that hangs in the air and moves slowly: the emptiness of space, an eerie house, a warm glow, tension, a dream. Not music, but it carries a scene.',
  words: 'space cosmos sci-fi horror eerie haunted tension suspense dream pad atmosphere mystery',
  params: {
    kind: kind(DRONES, 'SPACE', 'Which feeling'),
    pitch: share(0.4, '0 very low … 1 higher'),
    motion: share(0.4, '0 stands still … 1 always changing'),
    seconds: bedSeconds(36),
  },
  seconds: (p) => p.seconds,
  level: (p) => ({ SPACE: -32, EERIE: -33, WARM: -33, TENSE: -31, DREAM: -33 })[p.kind],
  make(stage, p, rng) {
    const n = stage.length;
    const root = ratio(38, 88, p.pitch);
    const chord = {
      SPACE: [1, 1.5, 2, 3, 4.5, 6],
      EERIE: [1, 1.414, 2, 2.52, 4.24, 5.66, 7.1],
      WARM: [1, 2, 2.52, 3, 4, 5.04, 6],
      TENSE: [1, 1.059, 2, 2.119, 3, 3.18],
      DREAM: [2, 3, 3.78, 5.04, 6, 7.56, 8.98],
    }[p.kind];
    chord.forEach((r, k) => {
      const q = rng.fork(10 + k);
      const near = drift(n, q, lerp(0.05, 0.22, p.motion), true);
      const way = drift(n, q, 0.12, true);
      const shake = drift(n, q, 0.6, true);
      for (const side of [-1, 1]) {
        // two voices a hair apart beat against each other
        const f = controlOf(n, (i) => root * r * (1 + side * 0.0016 + 0.0022 * shake[i % n]));
        const w = stage.wave();
        if (p.kind === 'SPACE' || p.kind === 'TENSE')
          w.saw(f, 0.5, q.next())
            .low(root * r * 3.2, 0.9)
            .add(stage.wave().sine(f, 0.8, q.next()));
        else
          w.sine(f, 0.9, q.next())
            .sine(
              f.map((v) => v * 2),
              0.22,
              q.next(),
            )
            .sine(
              f.map((v) => v * 3),
              0.08,
              q.next(),
            );
        const level = controlOf(n, (i) => Math.max(0, 0.55 + 0.45 * near[i % n] * (0.4 + p.motion)) ** 1.6);
        stage.move(
          w.loud(-1.7 * k),
          level,
          controlOf(n, (i) => Math.max(-1, Math.min(1, side * 0.45 + 0.4 * way[i % n]))),
        );
      }
    });
    const hiss = stage
      .wave()
      .pink(rng.fork(3))
      .sweep(
        controlOf(
          n,
          (i) => 700 + 380 * Math.sin((2 * Math.PI * i * Math.max(1, Math.round(p.seconds / 12))) / n),
        ),
        2.2,
      );
    stage.add(hiss.loud(p.kind === 'EERIE' ? -11 : -17), 0, 1, -0.2);
    if (p.kind === 'SPACE' || p.kind === 'EERIE')
      stage.wide((side) =>
        stage
          .wave()
          .brown(rng.fork(5 + side))
          .low(110)
          .high(28)
          .loud(-6),
      );
    if (p.kind === 'TENSE') {
      const beats = Math.max(1, Math.round(p.seconds / 1.6));
      for (let i = 0; i < beats; i++)
        stage.add(new Wave(0.5).sine(root, 1).percuss(0.02, 0.45).loud(-5), (i * p.seconds) / beats);
    }
    stage.room('church', 0.7, 0.8);
  },
});

export const PLACE_SOUNDS: readonly SoundGenerator[] = [room, city, nature, underwater, drone];
