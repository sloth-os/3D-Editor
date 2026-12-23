import { z } from 'zod';
import type { Rng } from '../../generate/random';
import { controlOf, curve, curveAt, drift, type Points } from '../dsp/control';
import { moments, takes, uneven } from '../dsp/grains';
import { Body, thud } from '../dsp/modes';
import type { Stage } from '../dsp/stage';
import { Wave } from '../dsp/wave';
import { gust } from './air';
import { count, defineSound, kind, lerp, ratio, seconds, share, type SoundGenerator } from './define';
import { bubble } from './steps';
import { creaking } from './things';

/*
 * Engines, trains, ships, flying machines and their horns. An engine is a row of explosions: each
 * cylinder has its own, a little different from the others, and the exhaust pipe answers them.
 */

interface Motor {
  cylinders: number;
  /** Turns a minute standing still and at full speed. */
  rpm: readonly [number, number];
  /** Strokes per explosion in one cylinder: 4 (most) or 2 (scooters). */
  strokes: 2 | 4;
  /** How different the cylinders are, 0…1, and how unevenly they fire. */
  uneven: number;
  /** Length of one explosion (ms), pitch of the pipe (Hz), what the silencer lets through (Hz). */
  pulse: number;
  pipe: number;
  silencer: number;
  /** Loudness of the rattle of its parts, of the air it draws, of the tones of its gears (dB). */
  rattle: number;
  air: number;
  whine: number;
  loud: number;
}

const MOTORS = {
  CAR: {
    cylinders: 4,
    rpm: [820, 3600],
    strokes: 4,
    uneven: 0.22,
    pulse: 3.4,
    pipe: 74,
    silencer: 520,
    rattle: -17,
    air: -13,
    whine: -20,
    loud: 0,
  },
  OLD_CAR: {
    cylinders: 4,
    rpm: [620, 2300],
    strokes: 4,
    uneven: 0.65,
    pulse: 4.4,
    pipe: 92,
    silencer: 900,
    rattle: -8,
    air: -15,
    whine: -15,
    loud: 1,
  },
  TRUCK: {
    cylinders: 6,
    rpm: [600, 1900],
    strokes: 4,
    uneven: 0.3,
    pulse: 5,
    pipe: 52,
    silencer: 480,
    rattle: -7,
    air: -10,
    whine: -17,
    loud: 3,
  },
  MOTORBIKE: {
    cylinders: 2,
    rpm: [950, 4600],
    strokes: 4,
    uneven: 0.75,
    pulse: 4,
    pipe: 118,
    silencer: 1300,
    rattle: -13,
    air: -15,
    whine: -24,
    loud: 2,
  },
  SCOOTER: {
    cylinders: 1,
    rpm: [1900, 5600],
    strokes: 2,
    uneven: 0.2,
    pulse: 2.2,
    pipe: 310,
    silencer: 2400,
    rattle: -13,
    air: -18,
    whine: -22,
    loud: -1,
  },
  TRACTOR: {
    cylinders: 2,
    rpm: [420, 1100],
    strokes: 4,
    uneven: 0.45,
    pulse: 6.5,
    pipe: 88,
    silencer: 850,
    rattle: -8,
    air: -17,
    whine: -20,
    loud: 2,
  },
  RACER: {
    cylinders: 8,
    rpm: [2600, 13500],
    strokes: 4,
    uneven: 0.12,
    pulse: 1.3,
    pipe: 230,
    silencer: 5200,
    rattle: -20,
    air: -12,
    whine: -14,
    loud: 4,
  },
} as const satisfies Record<string, Motor>;
const MOTOR_KINDS = Object.keys(MOTORS) as [keyof typeof MOTORS, ...(keyof typeof MOTORS)[]];

/**
 * An engine whose turns a minute follow `rpm` (one value per sample), `load` 0…1 is how hard it works. In
 * a loop the turns are fitted to a whole number of working cycles.
 */
function motor(rng: Rng, m: Motor, rpm: Float32Array, load: (i: number) => number, loop: boolean): Wave {
  const n = rpm.length;
  const out = new Wave(new Float32Array(n), loop);
  const rattle = new Wave(new Float32Array(n), loop);
  // cycles: every cylinder has fired once
  let total = 0;
  for (let i = 0; i < n; i++) total += rpm[i];
  const cycle = m.strokes / 2;
  total /= 60 * 48000 * cycle;
  const fit = loop ? Math.max(1, Math.round(total)) / total : 1;
  const forms = takes(rng.fork(1), m.cylinders, (r) => {
    const long = (m.pulse / 1000) * r.range(0.9, 1.12);
    const w = new Wave(long * 9);
    const tau = long * 48000;
    for (let i = 0; i < w.length; i++) {
      const x = i / tau;
      // the gas rushes out and pulls some of it back
      w.data[i] = x * Math.exp(1 - 2.6 * x) * 2.6 - 0.42 * x * x * Math.exp(1.2 - 1.7 * x);
    }
    return w.add(
      new Wave(long * 4)
        .white(r)
        .low(2600)
        .percuss(long * 0.3, long * 4),
      0,
      0.16,
    );
  });
  const height = forms.map(() => 1 - m.uneven * rng.next() * 0.6);
  const late = forms.map(() => (m.uneven * rng.spread(0.5) * 0.35) / m.cylinders);
  const ticks = takes(rng.fork(2), 5, (r) =>
    new Body(r, { material: 'metal', size: 0.14, damped: 0.9 }).hit(r, 0.5, 0.02).loud(0),
  );
  let phase = 0;
  let next = 0;
  for (let i = 0; i < n; i++) {
    const slot = next % m.cylinders;
    if (phase >= next / m.cylinders + late[slot]) {
      const g = height[slot] * (1 + rng.spread(0.05 + 0.12 * m.uneven)) * (0.55 + 0.45 * load(i));
      out.add(forms[slot], i / 48000, g);
      if (rng.chance(0.75)) rattle.add(rng.pick(ticks), i / 48000 + rng.range(0, 0.002), rng.range(0.3, 1));
      next++;
    }
    phase += (rpm[i] * fit) / (60 * 48000 * cycle);
  }
  const dry = out.copy();
  out.pipe(m.pipe, -0.62, 1500).add(dry, 0, 0.5);
  const open = controlOf(n, (i) => m.silencer * (0.7 + 1.1 * load(Math.min(n - 1, i))));
  // what the exhaust does not swallow: the bark that small loudspeakers show too
  const bark = dry
    .high(420)
    .low(m.silencer * 4)
    .drive(1.5)
    .loud(-8);
  out.sweep(open, 0.7, 'low').thin(45).lowShelf(150, -8).drive(1.7).add(bark).loud(0);
  // the air beats with the explosions
  const air = new Wave(new Float32Array(n), loop).white(rng).band(900, 0.4);
  const beat = out.copy();
  for (let i = 0, e = 0; i < n; i++) {
    e += 0.006 * (Math.abs(beat.data[i]) - e);
    beat.data[i] = e;
  }
  out.add(air.times(beat).loud(m.air));
  out.add(rattle.high(900).loud(m.rattle));
  const gears = new Wave(new Float32Array(n), loop);
  const teeth = rpm.map((v) => (v / 60) * 23);
  gears
    .sine(teeth, 0.6)
    .sine(
      teeth.map((v) => v * 1.7),
      0.4,
      0.2,
    )
    .sine(
      teeth.map((v) => v * 2),
      0.25,
    );
  return out.add(gears.high(300).loud(m.whine));
}

const VEHICLE_ACTIONS = ['IDLE', 'DRIVE', 'START', 'REV', 'ACCELERATE', 'PASS', 'STOP'] as const;

const engine = defineSound({
  id: 'sfx.engine',
  label: 'Engine',
  group: 'Machines and vehicles',
  about:
    'A vehicle with an engine: it stands and runs, drives, is started, revved, pulls away, passes by or is switched off.',
  words: 'car truck motorbike motorcycle scooter moped tractor racing drive motor vehicle traffic start idle',
  params: {
    vehicle: kind(MOTOR_KINDS, 'CAR', 'What drives'),
    action: kind(
      VEHICLE_ACTIONS,
      'DRIVE',
      'IDLE and DRIVE go on and can be looped; START, REV, ACCELERATE, PASS and STOP happen once. The accent of PASS is the moment it is nearest, of START the moment the engine catches',
    ),
    seconds: seconds(6, 1, 40),
    speed: share(0.45, 'For DRIVE, ACCELERATE and PASS: 0 walking pace … 1 as fast as it can'),
  },
  channels: 2,
  loops: (p) => p.action === 'IDLE' || p.action === 'DRIVE',
  seconds: (p) => p.seconds,
  level: (p) => {
    const by = { IDLE: -27, DRIVE: -23, START: -21, REV: -19, ACCELERATE: -19, PASS: -18, STOP: -24 };
    return by[p.action] + MOTORS[p.vehicle].loud;
  },
  make(stage, p, rng) {
    const m: Motor = MOTORS[p.vehicle];
    const t = p.seconds;
    const n = stage.length;
    const [slow, fast] = m.rpm;
    const cruise = ratio(slow * 1.35, fast, p.speed);
    const loop = p.action === 'IDLE' || p.action === 'DRIVE';
    const hunt = drift(n, rng.fork(1), p.action === 'IDLE' ? 0.9 : 0.5, loop);
    const at = (points: Points, i: number) => curveAt(points, i / 48000, 'smooth');
    const paths: Record<(typeof VEHICLE_ACTIONS)[number], { rpm: Points; load: Points }> = {
      IDLE: { rpm: [[0, slow]], load: [[0, 0.1]] },
      DRIVE: { rpm: [[0, cruise]], load: [[0, 0.35 + 0.4 * p.speed]] },
      PASS: { rpm: [[0, cruise]], load: [[0, 0.5 + 0.4 * p.speed]] },
      REV: {
        rpm: [
          [0, slow],
          [t * 0.12, slow],
          [t * 0.32, fast * 0.8],
          [t * 0.42, fast * 0.72],
          [t * 0.75, slow * 1.05],
          [t, slow],
        ],
        load: [
          [0, 0.1],
          [t * 0.12, 0.1],
          [t * 0.2, 1],
          [t * 0.36, 0.9],
          [t * 0.42, 0.1],
          [t, 0.1],
        ],
      },
      ACCELERATE: {
        rpm: gears(slow, cruise, t),
        load: [
          [0, 0.2],
          [t * 0.08, 0.95],
          [t * 0.8, 0.9],
          [t, 0.6],
        ],
      },
      START: {
        rpm: [
          [0, slow * 0.35],
          [t * 0.2, slow * 0.35],
          [t * 0.27, slow * 2.1],
          [t * 0.5, slow * 1.15],
          [t, slow],
        ],
        load: [
          [0, 0],
          [t * 0.2, 0.1],
          [t * 0.26, 0.9],
          [t * 0.5, 0.2],
          [t, 0.1],
        ],
      },
      STOP: {
        rpm: [
          [0, slow],
          [t * 0.35, slow],
          [t * 0.62, slow * 0.25],
          [t, slow * 0.2],
        ],
        load: [[0, 0.1]],
      },
    };
    const path = paths[p.action];
    const rpm = controlOf(
      n,
      (i) => at(path.rpm, i) * (1 + (p.action === 'IDLE' ? 0.025 : 0.012) * hunt[i % n]),
    );
    const w = motor(rng.fork(2), m, rpm, (i) => at(path.load, i), loop);
    if (p.action === 'DRIVE' || p.action === 'PASS' || p.action === 'ACCELERATE') {
      // tyres and wind
      const road = stage
        .wave()
        .pink(rng)
        .low(ratio(500, 1500, p.speed))
        .high(90);
      const lump = drift(n, rng, 7, loop);
      for (let i = 0; i < n; i++) road.data[i] *= 0.85 + 0.15 * lump[i];
      if (p.action === 'ACCELERATE')
        road.shape(
          [
            [0, 0],
            [t, 1],
          ],
          1,
        );
      w.add(road.loud(lerp(-16, -3, p.speed)));
    }
    if (p.action === 'START') {
      // the starter turns the engine over until it catches
      const crank = new Wave(t * 0.24);
      const turns = curve(crank.length, [
        [0, 60],
        [t * 0.05, 150],
        [t * 0.2, 170],
        [t * 0.24, 230],
      ]);
      crank
        .saw(turns, 0.4)
        .saw(
          turns.map((v) => v * 6.02),
          0.25,
        )
        .band(900, 0.5);
      const beat = drift(crank.length, rng, 9);
      for (let i = 0; i < crank.length; i++)
        crank.data[i] *= 0.6 + 0.25 * Math.sin((2 * Math.PI * 7.5 * i) / 48000) + 0.15 * beat[i];
      w.shape(
        [
          [0, 0],
          [t * 0.2, 0.05],
          [t * 0.255, 1],
          [t, 0.62],
        ],
        1,
      );
      stage.add(crank.fade(0.01, 0.05).loud(-4));
      stage.add(w);
      stage.room('outdoors', 0.12);
      return t * 0.24;
    }
    if (p.action === 'STOP') {
      w.shape(
        [
          [0, 1],
          [t * 0.36, 0.9],
          [t * 0.62, 0.25],
          [t * 0.7, 0],
          [t, 0],
        ],
        1,
      );
      stage.add(w);
      const body = new Body(rng.fork(5), { material: 'metal', size: 0.8, damped: 0.8 });
      stage.add(body.hit(rng, 0.4, 0.3).loud(-13), t * 0.64);
      // hot metal ticks as it cools
      const tick = new Body(rng.fork(6), { material: 'metal', size: 0.05, damped: 0.8 });
      for (const s of moments(rng, t * 0.3, 3))
        stage.add(tick.hit(rng, 0.4).loud(-26), t * 0.7 + s, uneven(rng, 1.5));
      stage.room('outdoors', 0.12);
      return t * 0.36;
    }
    if (p.action === 'PASS') {
      stage.pass(w, { speed: lerp(6, 42, p.speed), near: 5, at: t * 0.5 });
      stage.each((x) => x.fade(Math.min(0.6, t * 0.15)));
      stage.room('outdoors', 0.15);
      return t * 0.5;
    }
    // a little wider than a point: the second ear hears the other side of the car
    stage.wide((side) => (side ? w.copy().peak(600, -2.5, 0.8) : w.copy().peak(1500, -2.5, 0.8)));
    if (p.action === 'ACCELERATE')
      stage.each((x) =>
        x.shape(
          [
            [0, 0.35],
            [t * 0.1, 0.8],
            [t * 0.5, 1],
            [t * 0.85, 0.75],
            [t, 0.4],
          ],
          1,
        ),
      );
  },
});

/** Turns a minute while the gears are changed: up, and down a step each time. */
function gears(slow: number, fast: number, t: number): Points {
  const steps = Math.max(1, Math.min(4, Math.round(t / 2)));
  const out: [number, number][] = [[0, slow * 1.2]];
  for (let g = 0; g < steps; g++) {
    const a = (t * g) / steps;
    const b = (t * (g + 1)) / steps;
    if (g) out.push([a + 0.12 * (b - a), fast * (0.56 + 0.07 * g)]);
    out.push([b, fast * (0.86 + (0.14 * (g + 1)) / steps)]);
  }
  return out;
}

const TRAINS = ['STEAM', 'DIESEL', 'ELECTRIC'] as const;

/** Wheels over the joints of the rails: two axles, a pause, two axles. */
function railClacks(stage: Stage, rng: Rng, beat: number, turns: number, db: number): void {
  const wheel = new Body(rng.fork(1), { material: 'metal', size: 0.62, damped: 0.86 });
  const hits = [0, 1, 2, 3].map(() => {
    const w = wheel.hit(rng, 0.8, 0.05).loud(-5);
    return w.add(thud(rng, 88, 0.09, 0.6).loud(-1));
  });
  for (let i = 0; i < turns; i++)
    [0, 0.135, 0.62, 0.755].forEach((x, k) =>
      stage.add(
        hits[k].copy().loud(db),
        (i + x + rng.spread(0.006)) * beat,
        rng.range(0.7, 1),
        k < 2 ? -0.35 : 0.35,
      ),
    );
}

const train = defineSound({
  id: 'sfx.train',
  label: 'Train',
  group: 'Machines and vehicles',
  about: 'A train on its rails: steam, diesel or electric. It rolls (loops), or comes and passes by.',
  words: 'railway locomotive steam engine rails subway metro tram wagon clack',
  params: {
    kind: kind(TRAINS, 'STEAM', 'What pulls it'),
    action: kind(
      ['ROLL', 'PASS'],
      'ROLL',
      'ROLL goes on and can be looped; the accent of PASS is the moment the engine is nearest',
    ),
    seconds: seconds(10, 2, 60),
    speed: share(0.5, '0 leaves the station … 1 express'),
  },
  channels: 2,
  loops: (p) => p.action === 'ROLL',
  seconds: (p) => p.seconds,
  level: (p) => (p.action === 'PASS' ? -16 : -21),
  make(stage, p, rng) {
    const t = p.seconds;
    const n = stage.length;
    const loop = p.action === 'ROLL';
    const bed = p.action === 'PASS' ? new Stage2(t, loop) : stage;
    const turns = Math.max(1, Math.round(t / ratio(2.6, 0.78, p.speed)));
    const beat = t / turns;
    // the rumble of the wheels
    const roll = bed
      .wave()
      .brown(rng)
      .low(ratio(140, 420, p.speed))
      .high(32);
    const sway = drift(n, rng, 1.3, loop);
    for (let i = 0; i < n; i++) roll.data[i] *= 0.8 + 0.2 * sway[i];
    bed.add(roll.loud(-3));
    bed.add(
      bed
        .wave()
        .pink(rng)
        .band(ratio(900, 2300, p.speed), 0.7)
        .loud(lerp(-20, -10, p.speed)),
    );
    railClacks(bed, rng.fork(3), beat, turns, -2);
    if (p.kind === 'STEAM') {
      // four strokes a turn of the wheels, the first a little stronger
      const chuffs = turns * 4 * (p.speed > 0.6 ? 2 : 1);
      const every = t / chuffs;
      for (let i = 0; i < chuffs; i++) {
        const long = Math.min(0.42, every * 1.05);
        const w = new Wave(long).pink(rng);
        w.sweep(
          curve(
            w.length,
            [
              [0, 1700],
              [long * 0.25, 900],
              [long, 420],
            ],
            'ratio',
          ),
          0.55,
        )
          .shape(
            [
              [0, 0],
              [Math.min(0.018, long * 0.1), 1],
              [long * 0.35, 0.5],
              [long, 0],
            ],
            1.7,
          )
          .loud(2);
        bed.add(w, i * every, (i % 4 === 0 ? 1 : 0.78) * rng.range(0.85, 1.05));
        bed.add(thud(rng, 72, Math.min(0.12, long), 0.4).loud(-4), i * every, i % 4 === 0 ? 1 : 0.8);
      }
      const hiss = bed.wave().white(rng).high(2600).low(9000);
      const leak = drift(n, rng, 0.8, loop);
      for (let i = 0; i < n; i++) hiss.data[i] *= 0.55 + 0.45 * leak[i];
      bed.add(hiss.loud(-15));
    } else if (p.kind === 'DIESEL') {
      const m: Motor = {
        ...MOTORS.TRUCK,
        cylinders: 12,
        rpm: [350, 900],
        pulse: 6,
        pipe: 44,
        silencer: 420,
        whine: -13,
      };
      const rpm = new Float32Array(n).fill(lerp(420, 860, p.speed));
      bed.add(motor(rng.fork(4), m, rpm, () => 0.7, loop).loud(0));
    } else {
      const f = controlOf(n, (i) => ratio(300, 880, p.speed) * (1 + 0.004 * sway[i % n]));
      const hum = bed
        .wave()
        .sine(f, 0.6)
        .sine(
          f.map((v) => v * 2),
          0.3,
        )
        .sine(
          f.map((v) => v * 3.02),
          0.2,
        )
        .saw(100, 0.12);
      bed.add(hum.loud(-9));
    }
    if (p.action === 'PASS') {
      const speed = lerp(9, 48, p.speed);
      const w = (bed as Stage2).left;
      stage.pass(w, { speed, near: 6, at: t * 0.42 });
      // the wagons that follow
      const tail = w.copy().shape(
        [
          [0, 0],
          [t * 0.36, 0.2],
          [t * 0.5, 0.85],
          [t * 0.75, 0.7],
          [t * 0.92, 0],
          [t, 0],
        ],
        1,
      );
      stage.wide((side) => (side ? tail.copy().peak(700, -3) : tail.copy()));
      stage.each((x) => x.fade(Math.min(1, t * 0.15)));
      stage.room('outdoors', 0.2);
      return t * 0.42;
    }
    return 0;
  },
});

/** A stage beside the stage: something is put together in mono and then moved past. */
class Stage2 {
  readonly left: Wave;
  constructor(
    seconds: number,
    readonly loop: boolean,
  ) {
    this.left = new Wave(new Wave(seconds).data, loop);
  }
  wave(): Wave {
    return new Wave(new Float32Array(this.left.length), this.loop);
  }
  add(w: Wave, at = 0, gain = 1): this {
    this.left.add(w, at, gain);
    return this;
  }
}

const BOATS = ['ROWING', 'SAIL', 'MOTOR', 'SHIP'] as const;

const boat = defineSound({
  id: 'sfx.boat',
  label: 'Boat',
  group: 'Machines and vehicles',
  about:
    'On board or beside a boat: oars that creak and dip, a sailing boat with its ropes and lapping water, an outboard motor, a big ship.',
  words: 'ship rowing oars sail sailing motorboat ferry steamer hull water lapping harbour',
  params: {
    kind: kind(BOATS, 'ROWING', 'What boat'),
    seconds: seconds(12, 3, 60, 'Length in seconds of one turn; it goes round without a seam'),
    speed: share(0.4, '0 hardly moves … 1 full speed'),
  },
  channels: 2,
  loops: true,
  seconds: (p) => p.seconds,
  level: (p) => ({ ROWING: -27, SAIL: -28, MOTOR: -21, SHIP: -22 })[p.kind],
  make(stage, p, rng) {
    const n = stage.length;
    const t = stage.seconds;
    const drops = takes(rng.fork(1), 24, (r) => bubble(r, 0.0016 * 4 ** r.next(), 0.15).loud(0));
    // water along the hull
    const lap = (db: number, rate: number) => {
      stage.wide((side) => {
        const w = stage
          .wave()
          .pink(rng.fork(10 + side))
          .band(lerp(420, 900, p.speed), 0.5);
        const swell = drift(n, rng.fork(20), lerp(0.5, 1.4, p.speed), true);
        for (let i = 0; i < n; i++) w.data[i] *= (0.35 + 0.65 * Math.max(0, 0.5 + 0.6 * swell[i])) ** 2;
        return w.loud(db);
      });
      for (const at of moments(rng, t, rate))
        stage.add(rng.pick(drops), at, uneven(rng, 2) * 10 ** ((db + 4) / 20), rng.spread(0.8));
    };
    if (p.kind === 'ROWING') {
      lap(-14, 14);
      const strokes = Math.max(1, Math.round(t / lerp(3.6, 1.7, p.speed)));
      const every = t / strokes;
      for (let i = 0; i < strokes; i++)
        for (const side of [-1, 1]) {
          const at = i * every + rng.range(0, 0.05);
          // the blade goes in, pulls, comes out dripping
          const pull = new Wave(every * 0.42).pink(rng);
          pull
            .sweep(
              curve(
                pull.length,
                [
                  [0, 700],
                  [every * 0.12, 420],
                  [every * 0.42, 900],
                ],
                'smooth',
              ),
              0.7,
            )
            .shape([
              [0, 0],
              [0.03, 1],
              [every * 0.12, 0.55],
              [every * 0.3, 0.7],
              [every * 0.42, 0],
            ]);
          stage.add(pull.loud(-3), at + every * 0.2, rng.range(0.7, 1), side * 0.55);
          for (let k = 0; k < 9; k++)
            stage.add(
              rng.pick(drops),
              at + every * 0.2 + rng.range(0, 0.15),
              0.55 * uneven(rng, 2),
              side * 0.55,
            );
          for (let k = 0; k < 7; k++)
            stage.add(
              rng.pick(drops),
              at + every * (0.62 + 0.35 * rng.next() ** 1.5),
              0.3 * uneven(rng, 1.5),
              side * 0.6,
            );
          stage.add(
            creaking(rng, 'WOOD', every * 0.36, 0.8).loud(-7),
            at + every * 0.22,
            rng.range(0.6, 1),
            side * 0.35,
          );
          stage.add(
            new Body(rng.fork(3), { material: 'wood', size: 0.35, damped: 0.8 }).hit(rng, 0.5, 0.35).loud(-9),
            at + every * 0.17,
            1,
            side * 0.35,
          );
        }
      return;
    }
    if (p.kind === 'SAIL') {
      lap(-3, 26);
      const wind = stage.wave().pink(rng).band(520, 0.6);
      const gusts = drift(n, rng, 0.4, true);
      for (let i = 0; i < n; i++) wind.data[i] *= (0.6 + 0.4 * gusts[i]) ** 2;
      stage.add(wind.loud(-9), 0, 1, 0.1);
      for (const at of moments(rng, t, 0.45))
        stage.add(
          creaking(rng, rng.chance(0.6) ? 'ROPE' : 'WOOD', rng.range(0.5, 1.3), 0.7).loud(-8),
          at,
          rng.range(0.4, 1),
          rng.spread(0.6),
        );
      const flap = moments(rng, t, 0.5);
      for (const at of flap)
        for (let k = 0; k < rng.int(1, 4); k++)
          stage.add(
            new Wave(0.14).pink(rng).low(1300).high(90).percuss(0.006, 0.12).loud(-9),
            at + k * rng.range(0.09, 0.16),
            rng.range(0.3, 1),
            0.3,
          );
      return;
    }
    const big = p.kind === 'SHIP';
    const m: Motor = big
      ? {
          ...MOTORS.TRUCK,
          cylinders: 8,
          rpm: [140, 330],
          pulse: 9,
          pipe: 38,
          silencer: 380,
          rattle: -14,
          whine: -22,
        }
      : {
          ...MOTORS.SCOOTER,
          cylinders: 2,
          rpm: [1100, 4800],
          uneven: 0.35,
          pipe: 190,
          silencer: 1100,
          rattle: -16,
        };
    const chop = drift(n, rng, big ? 0.2 : 1.6, true);
    const rpm = controlOf(n, (i) => ratio(m.rpm[0], m.rpm[1], p.speed) * (1 + 0.03 * chop[i % n]));
    const w = motor(rng.fork(4), m, rpm, () => 0.35 + 0.5 * p.speed, true);
    if (!big) for (let i = 0; i < n; i++) w.data[i] *= 0.8 + 0.2 * chop[i];
    stage.add(w.loud(0));
    lap(big ? -3 : -4, big ? 12 : 30);
    if (big) stage.room('hall', 0.1);
  },
});

const AIRCRAFT = ['PROPELLER', 'JET', 'HELICOPTER', 'BALLOON'] as const;

const aircraft = defineSound({
  id: 'sfx.aircraft',
  label: 'Aircraft',
  group: 'Machines and vehicles',
  about:
    'Flying machines: a small propeller plane, a jet, a helicopter, a hot-air balloon with its burner. They fly along (loops) or pass over.',
  words: 'plane airplane aeroplane propeller jet helicopter balloon flying machine fly flight',
  params: {
    kind: kind(AIRCRAFT, 'PROPELLER', 'What flies'),
    action: kind(
      ['FLY', 'PASS'],
      'FLY',
      'FLY goes on and can be looped; the accent of PASS is the moment it is nearest',
    ),
    seconds: seconds(10, 2, 60),
    speed: share(0.5, '0 slow and calm … 1 full power'),
    inside: z.boolean().default(false).describe('Heard from the cabin: dull and close'),
  },
  channels: 2,
  loops: (p) => p.action === 'FLY',
  seconds: (p) => p.seconds,
  level: (p) => (p.action === 'PASS' ? -17 : -22),
  make(stage, p, rng) {
    const t = p.seconds;
    const loop = p.action === 'FLY';
    const bed = new Stage2(t, loop);
    const n = stage.length;
    const slow = drift(n, rng, 0.35, loop);
    const air = (low: number, high: number, db: number) => {
      const w = bed.wave().pink(rng).high(low).low(high);
      for (let i = 0; i < n; i++) w.data[i] *= 0.85 + 0.15 * slow[i];
      bed.add(w.loud(db));
    };
    if (p.kind === 'PROPELLER') {
      const m: Motor = {
        ...MOTORS.OLD_CAR,
        cylinders: 5,
        rpm: [1100, 2500],
        uneven: 0.35,
        pipe: 84,
        silencer: 1500,
        rattle: -14,
        air: -10,
      };
      const rpm = controlOf(n, (i) => ratio(1200, 2450, p.speed) * (1 + 0.012 * slow[i % n]));
      bed.add(motor(rng.fork(1), m, rpm, () => 0.8, loop).loud(-1));
      // two blades slap the air
      const blades = bed
        .wave()
        .saw(
          rpm.map((v) => v / 30),
          0.7,
        )
        .high(110)
        .low(1500)
        .drive(2);
      bed.add(blades.loud(-3));
      air(200, 3000, -8);
    } else if (p.kind === 'JET') {
      air(60, ratio(700, 2600, p.speed), 0);
      const roar = bed.wave().brown(rng).low(240).high(40);
      bed.add(roar.loud(-3));
      const f = controlOf(n, (i) => ratio(1500, 3400, p.speed) * (1 + 0.004 * slow[i % n]));
      bed.add(
        bed
          .wave()
          .sine(f, 0.6)
          .sine(
            f.map((v) => v * 1.483),
            0.35,
          )
          .sine(
            f.map((v) => v * 2.01),
            0.2,
          )
          .loud(-17),
      );
      const rough = bed.wave().white(rng).band(3200, 0.5);
      const crackle = drift(n, rng, 45, loop);
      for (let i = 0; i < n; i++) rough.data[i] *= Math.max(0, crackle[i]) ** 2;
      bed.add(rough.loud(-14));
    } else if (p.kind === 'HELICOPTER') {
      const chops = Math.max(1, Math.round(t * lerp(8.5, 12, p.speed)));
      const every = t / chops;
      const slaps = takes(rng.fork(2), 5, (r) => {
        const w = new Wave(every * 1.3)
          .pink(r)
          .low(1100)
          .high(55)
          .percuss(0.012, every * 1.25);
        return w.add(thud(r, 66, 0.1, 0.5).loud(1)).loud(1);
      });
      for (let i = 0; i < chops; i++) bed.add(slaps[i % 5], i * every, i % 2 ? 0.86 : 1);
      const f = 1180 * (0.9 + 0.2 * p.speed);
      bed.add(
        bed
          .wave()
          .sine(f, 0.5)
          .sine(f * 1.507, 0.3)
          .sine(f * 2, 0.2)
          .loud(-19),
      );
      air(300, 4000, -7);
    } else {
      // silence in the sky, a creaking basket, and the burner
      air(150, 900, -14);
      const blasts = Math.max(1, Math.round(t / 6));
      const every = t / blasts;
      for (let i = 0; i < blasts; i++) {
        const long = Math.min(every * 0.6, rng.range(1.6, 2.8) * (0.7 + p.speed));
        const w = new Wave(long).pink(rng).high(130).low(3800);
        const flutter = drift(w.length, rng, 24);
        for (let k = 0; k < w.length; k++) w.data[k] *= 0.8 + 0.2 * flutter[k];
        w.shape([
          [0, 0],
          [0.05, 1],
          [long * 0.85, 0.85],
          [long, 0],
        ]);
        bed.add(w.loud(1), (i + 0.25) * every, rng.range(0.8, 1));
      }
      for (const at of moments(rng, t, 0.3))
        bed.add(creaking(rng, 'ROPE', rng.range(0.4, 0.9), 1.1).loud(-14), at);
    }
    const w = bed.left;
    if (p.inside) w.low(650).lowShelf(180, 4).thin(40);
    if (!loop) {
      const speed = { PROPELLER: 38, JET: 120, HELICOPTER: 30, BALLOON: 4 }[p.kind] * lerp(0.6, 1.4, p.speed);
      stage.pass(w, { speed, near: p.kind === 'JET' ? 70 : 22, at: t * 0.5, bend: 0.8 });
      stage.each((x) => x.fade(Math.min(1.2, t * 0.2)));
      stage.room('outdoors', 0.2);
      return t * 0.5;
    }
    stage.wide((side) => (side ? w.copy().peak(900, -3, 0.8) : w.copy().peak(400, -3, 0.8)));
    if (p.inside) stage.room('small', 0.3);
  },
});

const rocket = defineSound({
  id: 'sfx.rocket',
  label: 'Rocket',
  group: 'Machines and vehicles',
  about:
    'A rocket: the ignition and the lift-off that shakes everything and fades into the sky, or the steady burn of a thruster in flight.',
  words: 'spaceship launch lift-off thruster booster space ship take-off burn jetpack',
  params: {
    action: kind(
      ['LAUNCH', 'BURN'],
      'LAUNCH',
      'BURN goes on and can be looped; the accent of LAUNCH is the moment the engines catch',
    ),
    seconds: seconds(9, 2, 40),
    size: share(0.7, '0 a firework or a jetpack … 1 a moon rocket'),
  },
  channels: 2,
  loops: (p) => p.action === 'BURN',
  seconds: (p) => p.seconds,
  level: (p) => (p.action === 'LAUNCH' ? -13 : -20),
  make(stage, p, rng) {
    const t = p.seconds;
    const n = stage.length;
    const loop = p.action === 'BURN';
    const low = ratio(260, 60, p.size);
    const roar = (side: number) => {
      const r = rng.fork(side);
      const w = stage
        .wave()
        .pink(r)
        .low(ratio(4200, 1500, p.size))
        .high(low * 0.6);
      const shake = drift(n, rng.fork(5), 13, loop);
      const slow = drift(n, r, 1.6, loop);
      for (let i = 0; i < n; i++) w.data[i] *= 0.7 + 0.18 * shake[i] + 0.12 * slow[i];
      w.loud(0);
      w.add(
        stage
          .wave()
          .brown(rng.fork(7))
          .low(low * 2.6)
          .high(28)
          .loud(1),
      );
      // the tearing crackle of a jet faster than sound
      const tear = stage.wave().dust(r, 420).low(3500).high(500);
      const burst = drift(n, r, 9, loop);
      for (let i = 0; i < n; i++) tear.data[i] *= Math.max(0, burst[i]);
      return w.add(tear.loud(-7)).drive(1.6);
    };
    if (loop) {
      stage.wide(roar);
      return;
    }
    const go = t * 0.1;
    stage.wide((side) => {
      const w = roar(side).sweep(
        curve(
          n,
          [
            [0, 900],
            [go, 9000],
            [t * 0.45, 6000],
            [t, 260],
          ],
          'ratio',
        ),
        0.6,
        'low',
      );
      return w.shape(
        [
          [0, 0],
          [go * 0.8, 0.12],
          [go, 1],
          [t * 0.18, 0.82],
          [t * 0.4, 0.95],
          [t * 0.7, 0.5],
          [t, 0],
        ],
        1.8,
      );
    });
    const spark = new Wave(go * 1.1)
      .white(rng)
      .high(1800)
      .low(7000)
      .shape([
        [0, 0],
        [go * 0.3, 0.5],
        [go, 1],
        [go * 1.1, 0],
      ]);
    stage.add(spark.loud(-14));
    stage.add(thud(rng, ratio(95, 42, p.size), 0.7, 0.8).loud(0), go);
    stage.room('outdoors', 0.35);
    return go;
  },
});

const HORNS = ['CAR', 'TRUCK', 'TRAIN', 'STEAM_WHISTLE', 'SHIP', 'BICYCLE', 'BULB'] as const;

const horn = defineSound({
  id: 'sfx.horn',
  label: 'Horn',
  group: 'Machines and vehicles',
  about:
    'Horns and whistles of vehicles: a car, a truck, a train, a steam whistle, a ship, a bicycle bell, an old rubber bulb horn.',
  words: 'honk beep toot whistle foghorn bicycle bell klaxon steamboat locomotive warning',
  params: {
    kind: kind(HORNS, 'CAR', 'Whose horn'),
    times: count(1, 6, 'How many times it sounds'),
    seconds: seconds(0.6, 0.1, 6, 'Length of one call in seconds (a bell or a bulb horn has its own)'),
  },
  channels: 2,
  seconds: (p) =>
    p.times * (callLength(p) + 0.14) +
    { CAR: 0.5, TRUCK: 0.8, TRAIN: 1.6, STEAM_WHISTLE: 1.6, SHIP: 2.6, BICYCLE: 1.2, BULB: 0.4 }[p.kind],
  level: (p) =>
    ({ CAR: -16, TRUCK: -14, TRAIN: -14, STEAM_WHISTLE: -15, SHIP: -14, BICYCLE: -21, BULB: -18 })[p.kind],
  make(stage, p, rng) {
    const long = callLength(p);
    const reeds: Partial<
      Record<(typeof HORNS)[number], { tones: number[]; body: [number, number, number][]; rise: number }>
    > = {
      CAR: {
        tones: [415, 523],
        body: [
          [1900, 9, 1.1],
          [3100, 5, 1.4],
        ],
        rise: 0.012,
      },
      TRUCK: {
        tones: [185, 233, 277],
        body: [
          [900, 8, 0.9],
          [2100, 5, 1.2],
        ],
        rise: 0.05,
      },
      TRAIN: {
        tones: [255, 311, 370, 440],
        body: [
          [800, 7, 0.8],
          [1700, 6, 1],
        ],
        rise: 0.09,
      },
      SHIP: {
        tones: [82, 110, 123.5],
        body: [
          [260, 7, 0.8],
          [700, 6, 0.9],
        ],
        rise: 0.22,
      },
    };
    const blowAt = (at: number, i: number) => {
      const r = rng.fork(i + 1);
      const reed = reeds[p.kind];
      if (reed) {
        const w = new Wave(long + 0.12);
        const breath = drift(w.length, r, 5);
        for (const f of reed.tones) {
          const pitch = controlOf(w.length, (k) => {
            const s = k / 48000;
            const start = 1 - 0.05 * Math.exp(-s / reed.rise);
            const end = s > long ? 1 - 0.35 * (s - long) : 1;
            return f * start * end * (1 + 0.0025 * breath[Math.min(w.length - 1, k)]);
          });
          w.saw(pitch, 0.5, r.next()).pulse(
            pitch.map((v) => v * 1.003),
            0.3,
            0.3,
            r.next(),
          );
        }
        for (const [f, db, q] of reed.body) w.peak(f, db, q);
        w.low(p.kind === 'SHIP' ? 1500 : 5200)
          .high(reed.tones[0] * 0.8)
          .drive(1.8);
        w.add(new Wave(long + 0.12).white(r).band(reed.body[1][0], 0.5).loud(-22), 0);
        stage.add(
          w
            .shape(
              [
                [0, 0],
                [reed.rise, 1],
                [long, 0.94],
                [long + 0.1, 0],
              ],
              1,
            )
            .loud(0),
          at,
        );
        return;
      }
      if (p.kind === 'STEAM_WHISTLE') {
        const n = new Wave(long + 0.25).length;
        const over = curve(
          n,
          [
            [0, 0.86],
            [0.12, 1],
            [long, 1.004],
            [long + 0.25, 0.8],
          ],
          'smooth',
        );
        const flutter = drift(n, r, 16);
        const w = new Wave(long + 0.25);
        [523, 622, 784, 932].forEach((f, k) => {
          const pitch = over.map((v, j) => v * f * (1 + 0.004 * flutter[j]));
          w.sine(pitch, 0.5, r.next())
            .sine(
              pitch.map((v) => v * 2.003),
              0.16 - 0.02 * k,
            )
            .sine(
              pitch.map((v) => v * 3.01),
              0.06,
            );
          // steam goes through each pipe
          w.add(new Wave(n / 48000).white(r).band(f, 14).loud(-16));
        });
        for (let k = 0; k < n; k++) w.data[k] *= 0.88 + 0.12 * flutter[k];
        w.loud(0).add(new Wave(n / 48000).white(r).high(2200).low(9000).loud(-13));
        stage.add(
          w.shape(
            [
              [0, 0],
              [0.09, 0.9],
              [long * 0.5, 1],
              [long, 0.95],
              [long + 0.25, 0],
            ],
            1.4,
          ),
          at,
        );
        return;
      }
      if (p.kind === 'BICYCLE') {
        // the thumb lever turns a wheel of small hammers: trr-ring
        const cup = new Body(rng.fork(99), { material: 'metal', size: 0.05 });
        for (let k = 0; k < 13; k++)
          stage.add(
            cup.hit(r, 0.6, 0, 1.1).high(1500).loud(0),
            at + (k < 7 ? k * 0.021 : 0.2 + (k - 7) * 0.026),
            r.range(0.4, 1) * (k < 7 ? 0.8 : 1),
            -0.1,
          );
        return;
      }
      const w = new Wave(0.46);
      const pitch = curve(
        w.length,
        [
          [0, 250],
          [0.05, 330],
          [0.16, 318],
          [0.24, 270],
          [0.27, 380],
          [0.38, 340],
          [0.46, 260],
        ],
        'smooth',
      );
      w.pulse(pitch, 0.22, 0.6)
        .saw(pitch, 0.4)
        .peak(950, 14, 1.6)
        .peak(1700, 8, 2)
        .low(3600)
        .high(240)
        .drive(2);
      stage.add(
        w
          .shape(
            [
              [0, 0],
              [0.02, 1],
              [0.17, 0.8],
              [0.235, 0.05],
              [0.27, 0.6],
              [0.36, 0.4],
              [0.46, 0],
            ],
            1,
          )
          .loud(0),
        at,
      );
    };
    for (let i = 0; i < p.times; i++) blowAt(i * (long + 0.14), i);
    stage.room('outdoors', p.kind === 'BICYCLE' || p.kind === 'BULB' ? 0.12 : 0.4);
  },
});

const callLength = (p: { kind: (typeof HORNS)[number]; seconds: number }): number =>
  p.kind === 'BICYCLE' ? 0.5 : p.kind === 'BULB' ? 0.46 : p.seconds;

const MACHINES = [
  'HUM',
  'FAN',
  'WASHER',
  'DRILL',
  'SAW',
  'CLOCKWORK',
  'FACTORY',
  'COMPUTER',
  'CONTRAPTION',
] as const;

const machine = defineSound({
  id: 'sfx.machine',
  label: 'Machine',
  group: 'Machines and vehicles',
  about:
    'Something that runs: an electric hum, a fan, a washing machine, a drill, a circular saw, clockwork, a factory hall, a big thinking computer, an inventor’s contraption that puffs, clanks and whirrs.',
  words:
    'motor appliance fridge generator gears conveyor factory workshop invention gadget vacuum lift elevator tool',
  params: {
    kind: kind(MACHINES, 'CONTRAPTION', 'What runs'),
    seconds: seconds(8, 2, 60, 'Length in seconds of one turn; it goes round without a seam'),
    speed: share(0.5, '0 slow … 1 fast'),
  },
  channels: 2,
  loops: true,
  seconds: (p) => p.seconds,
  level: (p) =>
    ({
      HUM: -34,
      FAN: -31,
      WASHER: -28,
      DRILL: -20,
      SAW: -19,
      CLOCKWORK: -28,
      FACTORY: -23,
      COMPUTER: -30,
      CONTRAPTION: -23,
    })[p.kind],
  make(stage, p, rng) {
    const n = stage.length;
    const t = p.seconds;
    const slow = drift(n, rng.fork(1), 0.6, true);
    const every = (sec: number) => t / Math.max(1, Math.round(t / sec));
    const beat = (sec: number, f: (at: number, i: number) => void) => {
      const e = every(sec);
      for (let i = 0; i * e < t - 1e-6; i++) f(i * e, i);
    };
    const mains = (db: number, pan = 0) =>
      stage.add(
        stage
          .wave()
          .sine(100, 0.8)
          .sine(200, 0.4, 0.2)
          .sine(300, 0.22)
          .sine(400, 0.1, 0.5)
          .sine(600, 0.06)
          .loud(db),
        0,
        1,
        pan,
      );
    const turning = (hz: number, db: number, tones: readonly [number, number][]) => {
      const f = controlOf(n, (i) => hz * (1 + 0.006 * slow[i % n]));
      const w = stage.wave();
      for (const [r, level] of tones)
        w.sine(
          f.map((v) => v * r),
          level,
          rng.next(),
        );
      stage.add(w.loud(db));
    };
    const air = (low: number, high: number, db: number, flutter = 0) =>
      stage.wide((side) => {
        const w = stage
          .wave()
          .pink(rng.fork(30 + side))
          .high(low)
          .low(high);
        const f = flutter ? Math.round(flutter * t) / t : 0;
        for (let i = 0; i < n; i++)
          w.data[i] *=
            0.88 + 0.06 * slow[i] + (f ? 0.18 * Math.sin((2 * Math.PI * f * i) / 48000 + side) : 0);
        return w.loud(db);
      });
    const gear = new Body(rng.fork(2), { material: 'metal', size: 0.16, damped: 0.82 });
    const heavy = new Body(rng.fork(3), { material: 'metal', size: 0.7, damped: 0.7 });
    const s = p.speed;
    if (p.kind === 'HUM') {
      mains(0);
      air(200, 2400, -13);
    } else if (p.kind === 'FAN') {
      air(140, ratio(1100, 3200, s), 0, ratio(4, 13, s));
      turning(ratio(38, 120, s), -9, [
        [1, 0.6],
        [2, 0.5],
        [3, 0.4],
        [6, 0.15],
      ]);
    } else if (p.kind === 'WASHER') {
      const turn = ratio(1.5, 0.75, s);
      beat(turn, (at) => {
        const slosh = new Wave(turn * 1.1).pink(rng).sweep(
          curve(
            new Wave(turn * 1.1).length,
            [
              [0, 260],
              [turn * 0.5, 850],
              [turn * 1.1, 240],
            ],
            'smooth',
          ),
          0.8,
        );
        stage.add(
          slosh
            .shape([
              [0, 0],
              [turn * 0.45, 1],
              [turn * 1.1, 0],
            ])
            .loud(0),
          at,
          rng.range(0.8, 1),
          0.2,
        );
        stage.add(
          new Wave(0.2)
            .add(heavy.hit(rng, 0.4, 0.6))
            .low(500)
            .loud(-5),
          at + turn * 0.6,
          rng.range(0.6, 1),
          -0.2,
        );
      });
      turning(142, -4, [
        [1, 0.7],
        [2, 0.3],
        [2.98, 0.2],
        [7, 0.1],
      ]);
      mains(-9);
    } else if (p.kind === 'DRILL' || p.kind === 'SAW') {
      const saw = p.kind === 'SAW';
      const hz = saw ? ratio(300, 520, s) : ratio(180, 380, s);
      const f = controlOf(n, (i) => hz * (1 + 0.025 * slow[i % n]));
      const w = stage
        .wave()
        .saw(f, 0.5)
        .saw(
          f.map((v) => v * 1.51),
          0.3,
        )
        .pulse(
          f.map((v) => v * 3),
          0.3,
          0.2,
        );
      w.peak(saw ? 3400 : 1900, 9, 0.9)
        .low(saw ? 9000 : 6000)
        .high(220)
        .drive(1.6);
      const bite = drift(n, rng, 24, true);
      for (let i = 0; i < n; i++) w.data[i] *= 0.82 + 0.18 * bite[i];
      stage.add(w.loud(0));
      const chew = stage
        .wave()
        .white(rng)
        .band(saw ? 4200 : 2300, 0.6);
      for (let i = 0; i < n; i++) chew.data[i] *= 0.6 + 0.4 * bite[i];
      stage.add(chew.loud(saw ? -5 : -9));
    } else if (p.kind === 'CLOCKWORK') {
      const tick = ratio(0.25, 0.08, s);
      const small = new Body(rng.fork(5), { material: 'metal', size: 0.05, damped: 0.88 });
      beat(tick, (at, i) =>
        stage.add(
          (i % 4 === 0 ? gear : small).hit(rng, 0.5, 0.02).loud(-1),
          at,
          (i % 2 ? 0.6 : 1) * rng.range(0.85, 1),
          i % 2 ? 0.25 : -0.25,
        ),
      );
      beat(tick / 3, (at) =>
        stage.add(small.hit(rng, 0.3).loud(-13), at + rng.range(0, 0.004), rng.range(0.4, 1), 0.1),
      );
      turning(ratio(60, 150, s), -18, [
        [1, 0.5],
        [4.1, 0.3],
      ]);
    } else if (p.kind === 'FACTORY') {
      const press = ratio(2.6, 1.1, s);
      beat(press, (at) => {
        stage.add(thud(rng, 62, 0.28, 0.7).loud(0), at, 1, -0.3);
        stage.add(heavy.hit(rng, 0.8).loud(-4), at + 0.01, rng.range(0.7, 1), -0.3);
        stage.add(
          new Wave(0.55)
            .white(rng)
            .high(2400)
            .low(8500)
            .shape([
              [0, 0],
              [0.03, 1],
              [0.2, 0.5],
              [0.55, 0],
            ])
            .loud(-10),
          at + press * 0.42,
          1,
          -0.4,
        );
      });
      beat(press / 3, (at, i) =>
        stage.add(gear.hit(rng, 0.6).loud(-8), at + press * 0.1, i % 3 ? 0.7 : 1, 0.45),
      );
      turning(ratio(70, 140, s), -7, [
        [1, 0.6],
        [2, 0.5],
        [3.03, 0.3],
        [5, 0.2],
        [8.1, 0.1],
      ]);
      air(90, 1700, -6);
      stage.room('hall', 0.5);
    } else if (p.kind === 'COMPUTER') {
      mains(-10);
      air(300, 3400, -4);
      const scale = [0, 2, 4, 7, 9, 12, 14, 16];
      for (const at of moments(rng, t, lerp(3, 11, s))) {
        const f = 880 * 2 ** (rng.pick(scale) / 12) * (rng.chance(0.3) ? 2 : 1);
        stage.add(
          new Wave(0.09)
            .sine(f, 0.6)
            .sine(f * 2, 0.15)
            .percuss(0.004, rng.range(0.03, 0.09))
            .loud(-10),
          (Math.round(at * 16) / 16) % t,
          rng.range(0.3, 1),
          rng.spread(0.7),
        );
      }
      for (const at of moments(rng, t, 1.2))
        stage.add(gear.hit(rng, 0.25, 0.1).loud(-14), at, uneven(rng, 1.4), rng.spread(0.5));
    } else {
      // a round of eight beats in which every part of it has its turn
      const e = ratio(0.34, 0.13, s);
      const round = every(e * 8);
      const step = round / 8;
      const parts = rng.fork(8);
      const springy = new Wave(0.3)
        .sine(
          curve(
            14400,
            [
              [0, 420],
              [0.3, 760],
            ],
            'ratio',
          ),
          0.7,
        )
        .sine(
          curve(
            14400,
            [
              [0, 1260],
              [0.3, 2100],
            ],
            'ratio',
          ),
          0.2,
        )
        .percuss(0.004, 0.28);
      for (let k = 0; k < 24; k++) springy.data[k] *= k / 24;
      const wood = new Body(parts.fork(1), { material: 'wood', size: 0.2, damped: 0.4 });
      const tin = new Body(parts.fork(2), { material: 'metal', size: 0.3, hollow: 0.5, damped: 0.55 });
      beat(round, (at) => {
        for (const k of [0, 4]) stage.add(thud(rng, 78, 0.16, 0.5).loud(-1), at + k * step, 1, 0);
        for (const k of [2, 6])
          stage.add(
            gust(rng, step * 1.3, 500, 1500, 0.25, 0.7).loud(-3),
            at + k * step,
            rng.range(0.8, 1),
            -0.45,
          );
        for (const k of [1, 3, 5, 7])
          stage.add(wood.hit(rng, 0.6).loud(-5), at + k * step, rng.range(0.7, 1), 0.35);
        for (const k of [3, 3.5])
          stage.add(tin.hit(rng, 0.7).loud(-5), at + k * step, rng.range(0.6, 1), -0.2);
        stage.add(springy.copy().loud(-9), at + 7 * step, rng.range(0.7, 1), 0.5);
        for (let k = 0; k < 16; k++)
          stage.add(gear.hit(rng, 0.4, 0.05).loud(-13), at + (k * step) / 2, rng.range(0.5, 1), 0.1);
      });
      turning(ratio(90, 210, s), -12, [
        [1, 0.5],
        [2.01, 0.3],
        [5.02, 0.2],
        [9.1, 0.12],
      ]);
      stage.room('room', 0.25);
    }
  },
});

const ROBOT = ['ARM', 'STEP', 'TURN', 'POWER_UP', 'POWER_DOWN', 'BEEPS'] as const;

const robot = defineSound({
  id: 'sfx.robot',
  label: 'Robot',
  group: 'Machines and vehicles',
  about:
    'What a robot does: its arm moves, it takes a step, turns its head, wakes up, shuts down, or says something in beeps.',
  words: 'servo motor android droid mechanical move beeps talk hydraulic power up down',
  params: {
    kind: kind(
      ROBOT,
      'ARM',
      'What it does. The accent of STEP is the foot on the ground, of ARM and TURN the stop',
    ),
    seconds: seconds(0.8, 0.15, 8),
    size: share(0.35, '0 a toy … 1 a giant'),
  },
  seconds: (p) => p.seconds + (p.kind === 'STEP' ? 0.5 : 0.25),
  level: (p) => (p.kind === 'STEP' ? lerp(-22, -14, p.size) : lerp(-25, -20, p.size)),
  make(stage, p, rng) {
    const t = p.seconds;
    const pitch = ratio(1.7, 0.42, p.size);
    const servo = (from: number, to: number, long: number, db: number, at = 0) => {
      const w = new Wave(long);
      const f = curve(
        w.length,
        [
          [0, from * 0.4],
          [Math.min(0.07, long * 0.25), from],
          [long * 0.85, to],
          [long, to * 0.5],
        ],
        'smooth',
      );
      const rough = drift(w.length, rng, 40);
      const g = f.map((v, i) => v * pitch * (1 + 0.012 * rough[i]));
      w.saw(g, 0.4)
        .pulse(
          g.map((v) => v * 2.02),
          0.3,
          0.25,
        )
        .sine(
          g.map((v) => v * 5.1),
          0.18,
        );
      w.peak(1500 * pitch, 8, 1)
        .low(5200)
        .high(200 * pitch);
      w.add(
        new Wave(long)
          .white(rng)
          .band(3000 * pitch, 0.7)
          .loud(-34),
      );
      stage.add(w.fade(Math.min(0.02, long * 0.2), Math.min(0.03, long * 0.2)).loud(db), at);
    };
    const clack = new Body(rng.fork(1), {
      material: 'metal',
      size: 0.15 + 0.6 * p.size,
      damped: 0.75,
      hollow: 0.3,
    });
    if (p.kind === 'ARM' || p.kind === 'TURN') {
      if (p.kind === 'ARM') servo(260, 420, t, 0);
      else {
        servo(330, 300, t * 0.55, 0);
        servo(280, 380, t * 0.4, -3, t * 0.6);
      }
      stage.add(clack.hit(rng, 0.4).loud(-5), t * 0.99);
      return t;
    }
    if (p.kind === 'STEP') {
      const at = t * 0.7;
      servo(220, 360, at, -7);
      stage.add(clack.hit(rng, 0.8).loud(-2), at);
      stage.add(thud(rng, ratio(120, 42, p.size), lerp(0.12, 0.35, p.size), 0.5).loud(0), at);
      stage.add(
        new Wave(0.3)
          .white(rng)
          .high(2600)
          .low(8000)
          .shape([
            [0, 0],
            [0.02, 1],
            [0.3, 0],
          ])
          .loud(-15),
        at + 0.06,
      );
      stage.room('room', 0.12);
      return at;
    }
    if (p.kind === 'BEEPS') {
      let at = 0;
      while (at < t - 0.05) {
        const long = Math.min(t - at, rng.pick([0.06, 0.08, 0.12, 0.2]));
        const w = new Wave(long);
        const a = 700 * pitch * 2 ** (rng.int(0, 17) / 12);
        const b = rng.chance(0.4) ? a * 2 ** (rng.int(-9, 9) / 12) : a;
        const f = curve(
          w.length,
          [
            [0, a],
            [long, b],
          ],
          'ratio',
        );
        w.fm(f, rng.pick([1, 2, 3]), rng.range(0.2, 1.4), 0.6).pulse(f, 0.5, 0.12);
        stage.add(w.low(6500).fade(0.006, 0.012).loud(0), at, rng.range(0.75, 1));
        at += long + (rng.chance(0.25) ? 0.09 : 0.015);
      }
      stage.room('small', 0.2);
      return 0;
    }
    const up = p.kind === 'POWER_UP';
    const n = new Wave(t).length;
    const f = curve(
      n,
      up
        ? [
            [0, 45],
            [t * 0.8, 520],
            [t, 560],
          ]
        : [
            [0, 520],
            [t * 0.25, 400],
            [t, 32],
          ],
      'ratio',
    );
    const g = f.map((v) => v * pitch);
    const w = new Wave(t)
      .saw(g, 0.35)
      .saw(
        g.map((v) => v * 1.007),
        0.35,
      )
      .sine(
        g.map((v) => v * 3),
        0.3,
      );
    w.sweep(
      f.map((v) => 300 + v * 5),
      1,
      'low',
    );
    stage.add(
      w
        .shape(
          up
            ? [
                [0, 0],
                [t * 0.7, 1],
                [t, 0],
              ]
            : [
                [0, 0],
                [0.03, 1],
                [t * 0.5, 0.7],
                [t, 0],
              ],
          1,
        )
        .loud(0),
    );
    if (up) {
      [0, 7, 12].forEach((k, i) =>
        stage.add(
          new Wave(0.25)
            .sine(660 * 2 ** (k / 12), 0.6)
            .sine(1320 * 2 ** (k / 12), 0.2)
            .percuss(0.005, 0.24)
            .loud(-3),
          t * 0.82 + i * 0.07,
        ),
      );
    } else stage.add(clack.hit(rng, 0.4).loud(-8), t * 0.93);
    stage.room('small', 0.2);
    return up ? t * 0.82 : 0;
  },
});

export const MACHINE_SOUNDS: readonly SoundGenerator[] = [
  engine,
  train,
  boat,
  aircraft,
  rocket,
  horn,
  machine,
  robot,
];
