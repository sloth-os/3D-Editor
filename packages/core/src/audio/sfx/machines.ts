import { z } from 'zod';
import type { Rng } from '../../generate/random';
import { controlOf, curve, curveAt, drift, type Points } from '../dsp/control';
import { moments, takes, uneven } from '../dsp/grains';
import { Body, thud } from '../dsp/modes';
import type { Stage } from '../dsp/stage';
import { Wave } from '../dsp/wave';
import { gust } from './air';
import { bedSeconds, count, defineSound, kind, lerp, ratio, seconds, share, type SoundGenerator } from './define';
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
  CAR: { cylinders: 4, rpm: [820, 3600], strokes: 4, uneven: 0.22, pulse: 3.4, pipe: 74, silencer: 520, rattle: -17, air: -13, whine: -20, loud: 0 },
  OLD_CAR: { cylinders: 4, rpm: [620, 2300], strokes: 4, uneven: 0.65, pulse: 4.4, pipe: 92, silencer: 900, rattle: -8, air: -15, whine: -15, loud: 1 },
  TRUCK: { cylinders: 6, rpm: [600, 1900], strokes: 4, uneven: 0.3, pulse: 5, pipe: 52, silencer: 480, rattle: -7, air: -10, whine: -17, loud: 3 },
  MOTORBIKE: { cylinders: 2, rpm: [950, 4600], strokes: 4, uneven: 0.75, pulse: 4, pipe: 118, silencer: 1300, rattle: -13, air: -15, whine: -24, loud: 2 },
  SCOOTER: { cylinders: 1, rpm: [1900, 5600], strokes: 2, uneven: 0.2, pulse: 2.2, pipe: 310, silencer: 2400, rattle: -13, air: -18, whine: -22, loud: -1 },
  TRACTOR: { cylinders: 2, rpm: [420, 1100], strokes: 4, uneven: 0.45, pulse: 6.5, pipe: 88, silencer: 850, rattle: -8, air: -17, whine: -20, loud: 2 },
  RACER: { cylinders: 8, rpm: [2600, 13500], strokes: 4, uneven: 0.12, pulse: 1.3, pipe: 230, silencer: 5200, rattle: -20, air: -12, whine: -14, loud: 4 },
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
    return w.add(new Wave(long * 4).white(r).low(2600).percuss(long * 0.3, long * 4), 0, 0.16);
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
  out.sweep(open, 0.7, 'low').thin(28).drive(1.7).loud(0);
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
  gears.sine(teeth, 0.6).sine(teeth.map((v) => v * 1.7), 0.4, 0.2).sine(teeth.map((v) => v * 2), 0.25);
  return out.add(gears.high(300).loud(m.whine));
}

const VEHICLE_ACTIONS = ['IDLE', 'DRIVE', 'START', 'REV', 'ACCELERATE', 'PASS', 'STOP'] as const;

const engine = defineSound({
  id: 'sfx.engine',
  label: 'Engine',
  group: 'Machines and vehicles',
  about: 'A vehicle with an engine: it stands and runs, drives, is started, revved, pulls away, passes by or is switched off.',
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
        rpm: [[0, slow], [t * 0.12, slow], [t * 0.32, fast * 0.8], [t * 0.42, fast * 0.72], [t * 0.75, slow * 1.05], [t, slow]],
        load: [[0, 0.1], [t * 0.12, 0.1], [t * 0.2, 1], [t * 0.36, 0.9], [t * 0.42, 0.1], [t, 0.1]],
      },
      ACCELERATE: { rpm: gears(slow, cruise, t), load: [[0, 0.2], [t * 0.08, 0.95], [t * 0.8, 0.9], [t, 0.6]] },
      START: { rpm: [[0, slow * 0.35], [t * 0.2, slow * 0.35], [t * 0.27, slow * 2.1], [t * 0.5, slow * 1.15], [t, slow]], load: [[0, 0], [t * 0.2, 0.1], [t * 0.26, 0.9], [t * 0.5, 0.2], [t, 0.1]] },
      STOP: { rpm: [[0, slow], [t * 0.35, slow], [t * 0.62, slow * 0.25], [t, slow * 0.2]], load: [[0, 0.1]] },
    };
    const path = paths[p.action];
    const rpm = controlOf(n, (i) => at(path.rpm, i) * (1 + (p.action === 'IDLE' ? 0.025 : 0.012) * hunt[i % n]));
    const w = motor(rng.fork(2), m, rpm, (i) => at(path.load, i), loop);
    const spin = rpm.map((v) => v);
    if (p.action === 'DRIVE' || p.action === 'PASS' || p.action === 'ACCELERATE') {
      // tyres and wind
      const road = stage.wave().pink(rng).low(ratio(500, 1500, p.speed)).high(90);
      const lump = drift(n, rng, 7, loop);
      for (let i = 0; i < n; i++) road.data[i] *= 0.85 + 0.15 * lump[i];
      if (p.action === 'ACCELERATE') road.shape([[0, 0], [t, 1]], 1);
      w.add(road.loud(lerp(-16, -3, p.speed)));
    }
    if (p.action === 'START') {
      // the starter turns the engine over until it catches
      const crank = new Wave(t * 0.24);
      const turns = curve(crank.length, [[0, 60], [t * 0.05, 150], [t * 0.2, 170], [t * 0.24, 230]]);
      crank.saw(turns, 0.4).saw(turns.map((v) => v * 6.02), 0.25).band(900, 0.5);
      const beat = drift(crank.length, rng, 9);
      for (let i = 0; i < crank.length; i++)
        crank.data[i] *= 0.6 + 0.25 * Math.sin((2 * Math.PI * 7.5 * i) / 48000) + 0.15 * beat[i];
      w.shape([[0, 0], [t * 0.2, 0.05], [t * 0.255, 1], [t, 0.62]], 1);
      stage.add(crank.fade(0.01, 0.05).loud(-4));
      stage.add(w);
      stage.room('outdoors', 0.12);
      return t * 0.24;
    }
    if (p.action === 'STOP') {
      w.shape([[0, 1], [t * 0.36, 0.9], [t * 0.62, 0.25], [t * 0.7, 0], [t, 0]], 1);
      stage.add(w);
      const body = new Body(rng.fork(5), { material: 'metal', size: 0.8, damped: 0.8 });
      stage.add(body.hit(rng, 0.4, 0.3).loud(-13), t * 0.64);
      // hot metal ticks as it cools
      const tick = new Body(rng.fork(6), { material: 'metal', size: 0.05, damped: 0.8 });
      for (const s of moments(rng, t * 0.3, 3)) stage.add(tick.hit(rng, 0.4).loud(-26), t * 0.7 + s, uneven(rng, 1.5));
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
    if (p.action === 'ACCELERATE') stage.each((x) => x.shape([[0, 0.35], [t * 0.1, 0.8], [t * 0.5, 1], [t * 0.85, 0.75], [t, 0.4]], 1));
    void spin;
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
      stage.add(hits[k].copy().loud(db), (i + x + rng.spread(0.006)) * beat, rng.range(0.7, 1), k < 2 ? -0.35 : 0.35),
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
    action: kind(['ROLL', 'PASS'], 'ROLL', 'ROLL goes on and can be looped; the accent of PASS is the moment the engine is nearest'),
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
    const roll = bed.wave().brown(rng).low(ratio(140, 420, p.speed)).high(32);
    const sway = drift(n, rng, 1.3, loop);
    for (let i = 0; i < n; i++) roll.data[i] *= 0.8 + 0.2 * sway[i];
    bed.add(roll.loud(-3));
    bed.add(bed.wave().pink(rng).band(ratio(900, 2300, p.speed), 0.7).loud(lerp(-20, -10, p.speed)));
    railClacks(bed, rng.fork(3), beat, turns, -2);
    if (p.kind === 'STEAM') {
      // four strokes a turn of the wheels, the first a little stronger
      const chuffs = turns * 4 * (p.speed > 0.6 ? 2 : 1);
      const every = t / chuffs;
      for (let i = 0; i < chuffs; i++) {
        const long = Math.min(0.42, every * 1.05);
        const w = new Wave(long).pink(rng);
        w.sweep(curve(w.length, [[0, 1700], [long * 0.25, 900], [long, 420]], 'ratio'), 0.55)
          .shape([[0, 0], [Math.min(0.018, long * 0.1), 1], [long * 0.35, 0.5], [long, 0]], 1.7)
          .loud(2);
        bed.add(w, i * every, (i % 4 === 0 ? 1 : 0.78) * rng.range(0.85, 1.05));
        bed.add(thud(rng, 72, Math.min(0.12, long), 0.4).loud(-4), i * every, i % 4 === 0 ? 1 : 0.8);
      }
      const hiss = bed.wave().white(rng).high(2600).low(9000);
      const leak = drift(n, rng, 0.8, loop);
      for (let i = 0; i < n; i++) hiss.data[i] *= 0.55 + 0.45 * leak[i];
      bed.add(hiss.loud(-15));
    } else if (p.kind === 'DIESEL') {
      const m: Motor = { ...MOTORS.TRUCK, cylinders: 12, rpm: [350, 900], pulse: 6, pipe: 44, silencer: 420, whine: -13 };
      const rpm = new Float32Array(n).fill(lerp(420, 860, p.speed));
      bed.add(motor(rng.fork(4), m, rpm, () => 0.7, loop).loud(0));
    } else {
      const f = controlOf(n, (i) => ratio(300, 880, p.speed) * (1 + 0.004 * sway[i % n]));
      const hum = bed.wave().sine(f, 0.6).sine(f.map((v) => v * 2), 0.3).sine(f.map((v) => v * 3.02), 0.2).saw(100, 0.12);
      bed.add(hum.loud(-9));
    }
    if (p.action === 'PASS') {
      const speed = lerp(9, 48, p.speed);
      const w = (bed as Stage2).left;
      stage.pass(w, { speed, near: 6, at: t * 0.42 });
      // the wagons that follow
      const tail = w.copy().shape([[0, 0], [t * 0.36, 0.2], [t * 0.5, 0.85], [t * 0.75, 0.7], [t * 0.92, 0], [t, 0]], 1);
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

export const MACHINE_SOUNDS: readonly SoundGenerator[] = [engine, train];
void bubble;
void creaking;
void gust;
void count;
void z;
void bedSeconds;
