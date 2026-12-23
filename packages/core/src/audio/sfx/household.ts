import type { Rng } from '../../generate/random';
import { curve, drift } from '../dsp/control';
import { beats, moments, takes, uneven } from '../dsp/grains';
import { Body, blow, ring, thud, type Mode } from '../dsp/modes';
import { Wave } from '../dsp/wave';
import { count, defineSound, kind, lerp, ratio, seconds, share, type SoundGenerator } from './define';
import { bubble, rustle } from './steps';

/*
 * What a house is full of: clocks, bells, telephones, keys that are typed on, paper, the kitchen.
 */

/** A bell's own tones over its hum: hum, prime, tierce, quint, nominal and above. */
const BELL = [0.5, 1, 1.183, 1.506, 2, 2.514, 2.662, 3.011, 4.166, 5.433, 6.796, 8.215];

/** A struck bell of pitch `freq` (its prime) that rings for `long` seconds. */
function bell(rng: Rng, freq: number, long: number, hard = 0.6): Wave {
  const modes: Mode[] = [];
  BELL.forEach((r, i) => {
    const t60 = long * [1, 0.75, 0.6, 0.35, 0.36, 0.22, 0.2, 0.17, 0.11, 0.08, 0.055, 0.04][i];
    const level = [
      0.5,
      0.75,
      0.6,
      0.35,
      0.9,
      0.35,
      0.35,
      0.3,
      0.3 * hard + 0.1,
      0.3 * hard,
      0.22 * hard,
      0.15 * hard,
    ][i];
    const f = freq * r * (1 + rng.spread(0.002));
    if (f > 15000) return;
    // cast bells beat: every tone is two that lie close together
    modes.push(
      { f, t60, level },
      { f: f * (1 + rng.range(0.0006, 0.002)), t60: t60 * 0.9, level: level * 0.6 },
    );
  });
  const w = new Wave(Math.min(14, long * 1.05));
  ring(w.data, modes, blow(0.0009 / (0.4 + hard), rng, 0.3), 1);
  return w.loud(0);
}

const clock = defineSound({
  id: 'sfx.clock',
  label: 'Clock',
  group: 'Household',
  about: 'A clock that ticks and tocks: a pocket watch, a kitchen clock, a grandfather clock. It goes round.',
  words: 'tick tock time watch pendulum waiting',
  params: {
    kind: kind(['WATCH', 'KITCHEN', 'GRANDFATHER'], 'KITCHEN', 'Which clock'),
    ticks: count(16, 240, 'Ticks and tocks'),
  },
  loops: true,
  seconds: (p) => Math.max(2, p.ticks * { WATCH: 0.2, KITCHEN: 0.5, GRANDFATHER: 1 }[p.kind]),
  level: (p) => ({ WATCH: -43, KITCHEN: -38, GRANDFATHER: -33 })[p.kind],
  make(stage, p, rng) {
    const step = { WATCH: 0.2, KITCHEN: 0.5, GRANDFATHER: 1 }[p.kind];
    const n = Math.round(stage.seconds / step);
    const big = p.kind === 'GRANDFATHER';
    const wheel = new Body(rng.fork(1), {
      material: 'metal',
      size: p.kind === 'WATCH' ? 0 : 0.05,
      damped: 0.9,
    });
    const box = new Body(rng.fork(2), {
      material: big ? 'wood' : 'plastic',
      size: big ? 0.55 : 0.2,
      hollow: big ? 0.9 : 0.4,
      damped: 0.4,
    });
    const strike = (tock: boolean) =>
      takes(rng.fork(tock ? 3 : 4), 4, (r) => {
        // the lock, the drop, the lock again: three clicks within hundredths of a second
        const w = new Wave(big ? 0.35 : 0.12);
        for (const [at, g] of [
          [0, 0.5],
          [0.009, 1],
          [0.021, 0.45],
        ])
          w.add(wheel.hit(r, 0.5, 0.01), at * (big ? 1.6 : 1), g * r.range(0.8, 1));
        w.add(box.hit(r, 0.4, big ? 0.25 : 0.1).loud(p.kind === 'WATCH' ? -16 : -5), 0.009);
        return (tock ? w.faster(big ? 0.84 : 0.9) : w).loud(0);
      });
    const ticks = strike(false);
    const tocks = strike(true);
    for (let i = 0; i < n; i++)
      stage.add(
        rng.pick(i % 2 ? tocks : ticks),
        i * step + (i % 2 ? 0.012 * step : 0),
        rng.range(0.9, 1) * (i % 2 ? 0.85 : 1),
      );
    stage.room(big ? 'hall' : 'room', p.kind === 'WATCH' ? 0 : 0.14);
  },
});

const BELLS = ['CHURCH', 'TOWER_CLOCK', 'HAND', 'SHOP', 'DOORBELL', 'SCHOOL', 'GONG', 'COW', 'DESK'] as const;

const bells = defineSound({
  id: 'sfx.bell',
  label: 'Bell',
  group: 'Household',
  about:
    'Bells: a church, a tower clock that strikes the hour, a hand bell, the bell of a shop door, a doorbell, a school bell, a gong, a cowbell, a reception desk bell.',
  words: 'ring ding dong church tower hour doorbell chime shop gong school sleigh reception',
  params: {
    kind: kind(BELLS, 'CHURCH', 'Which bell'),
    times: count(3, 12, 'Strokes; the hour for TOWER_CLOCK'),
    size: share(0.5, '0 small and high … 1 large and low'),
  },
  channels: 2,
  seconds: (p) =>
    p.times *
      {
        CHURCH: 1.7,
        TOWER_CLOCK: 2.4,
        HAND: 0.24,
        SHOP: 0.13,
        DOORBELL: 0.75,
        SCHOOL: 0.6,
        GONG: 3,
        COW: 0.5,
        DESK: 0.5,
      }[p.kind] +
    {
      CHURCH: 6,
      TOWER_CLOCK: 6,
      HAND: 1.2,
      SHOP: 1.6,
      DOORBELL: 2.2,
      SCHOOL: 0.8,
      GONG: 5,
      COW: 0.6,
      DESK: 2,
    }[p.kind],
  level: (p) =>
    ({
      CHURCH: -18,
      TOWER_CLOCK: -18,
      HAND: -21,
      SHOP: -25,
      DOORBELL: -21,
      SCHOOL: -17,
      GONG: -17,
      COW: -24,
      DESK: -24,
    })[p.kind],
  make(stage, p, rng) {
    const deep = ratio(1.6, 0.63, p.size);
    if (p.kind === 'CHURCH' || p.kind === 'TOWER_CLOCK') {
      const f = 330 * deep;
      const second = p.kind === 'CHURCH' && p.times > 3;
      for (let i = 0; i < p.times; i++) {
        const pitch = second && i % 2 ? f * 1.189 : f;
        stage.add(
          bell(rng.fork(second && i % 2 ? 2 : 1), pitch, 9 * (330 / f) ** 0.4, 0.9),
          i * (p.kind === 'CHURCH' ? 1.7 : 2.4) + rng.spread(0.03) + 0.04,
          rng.range(0.85, 1),
          second ? (i % 2 ? 0.2 : -0.2) : 0,
        );
      }
      stage.room('outdoors', 0.6);
      return;
    }
    if (p.kind === 'GONG') {
      for (let i = 0; i < p.times; i++) {
        const long = 5;
        const modes: Mode[] = [];
        for (let k = 0; k < 42; k++) {
          const r = 1 + k * 0.37 + rng.spread(0.12);
          modes.push({
            f: 92 * deep * r,
            t60: long * (0.9 / (1 + 0.09 * k)),
            level: rng.range(0.4, 1) / (1 + 0.05 * k),
          });
        }
        const w = new Wave(long);
        ring(w.data, modes, blow(0.006, rng, 0.2), 1);
        // the metal wakes up slowly: the high tones swell after the blow
        const shimmer = w
          .copy()
          .high(900)
          .shape(
            [
              [0, 0.1],
              [0.5, 1],
              [2, 0.5],
              [long, 0],
            ],
            1,
          );
        w.low(700)
          .add(shimmer.loud(-2))
          .add(thud(rng, 70 * deep, 0.3, 0.2).loud(-6));
        stage.add(w.loud(0), i * 3, rng.range(0.85, 1));
      }
      stage.room('hall', 0.35);
      return;
    }
    if (p.kind === 'SCHOOL') {
      const cup = new Body(rng.fork(1), { material: 'metal', size: 0.12 + 0.2 * p.size });
      const long = p.times * 0.6;
      for (let t = 0; t < long; t += 1 / 23)
        stage.add(cup.hit(rng, 0.7, 0, 0.8).high(700).loud(0), t + rng.spread(0.002), rng.range(0.6, 1));
      stage.room('hall', 0.4);
      return;
    }
    if (p.kind === 'DOORBELL') {
      const f = 660 * deep;
      for (let i = 0; i < p.times; i++) {
        const g = i % 2 ? f * 0.7937 : f;
        const w = new Wave(2);
        ring(
          w.data,
          [
            { f: g, t60: 1.7, level: 1 },
            { f: g * 2.76, t60: 0.7, level: 0.35 },
            { f: g * 5.4, t60: 0.25, level: 0.2 },
          ],
          blow(0.0015),
          1,
        );
        stage.add(w.loud(0), i * 0.75);
        stage.add(
          new Body(rng.fork(3), { material: 'plastic', size: 0.2, damped: 0.8 }).hit(rng, 0.4).loud(-17),
          i * 0.75,
        );
      }
      stage.room('room', 0.3);
      return;
    }
    if (p.kind === 'COW') {
      const tin = new Body(rng.fork(1), {
        material: 'metal',
        size: 0.28 + 0.2 * p.size,
        damped: 0.62,
        hollow: 0.5,
      });
      for (const at of beats(rng, p.times * 0.5, 0.5, 0.7)) {
        stage.add(tin.hit(rng, 0.6, 0.03).loud(0), at, rng.range(0.4, 1), rng.spread(0.1));
        if (rng.chance(0.5))
          stage.add(tin.hit(rng, 0.4, 0.03).loud(-5), at + rng.range(0.09, 0.2), rng.range(0.4, 1));
      }
      stage.room('outdoors', 0.2);
      return;
    }
    const f = { HAND: 2100, SHOP: 3300, DESK: 3500 }[p.kind] * deep;
    const every = { HAND: 0.24, SHOP: 0.13, DESK: 0.5 }[p.kind];
    for (let i = 0; i < p.times; i++) {
      const g = p.kind === 'SHOP' ? 0.75 ** i : 1;
      stage.add(
        bell(rng.fork(1), f, p.kind === 'HAND' ? 1.1 : 1.9, 0.9)
          .high(600)
          .loud(0),
        i * every * rng.range(0.92, 1.08),
        g * rng.range(0.7, 1),
        rng.spread(0.12),
      );
    }
    stage.room('room', 0.2);
  },
});

const ALARMS = [
  'CLOCK_BELL',
  'DIGITAL',
  'POLICE',
  'AMBULANCE',
  'AIR_RAID',
  'SHIP',
  'FIRE_BELL',
  'CAR',
] as const;

const alarm = defineSound({
  id: 'sfx.alarm',
  label: 'Alarm and siren',
  group: 'Household',
  about:
    'Alarms that go round: an alarm clock with two bells, a digital one, police and ambulance sirens, an air-raid siren, a spaceship’s or ship’s alert, a fire bell, a car alarm.',
  words: 'siren warning alert police ambulance fire emergency wake up clock red alert spaceship',
  params: {
    kind: kind(ALARMS, 'CLOCK_BELL', 'Which alarm'),
    seconds: seconds(4, 1, 40, 'Length in seconds of one turn; it goes round without a seam'),
  },
  channels: 1,
  loops: true,
  seconds: (p) => p.seconds,
  level: (p) =>
    ({
      CLOCK_BELL: -18,
      DIGITAL: -21,
      POLICE: -17,
      AMBULANCE: -17,
      AIR_RAID: -16,
      SHIP: -17,
      FIRE_BELL: -17,
      CAR: -18,
    })[p.kind],
  make(stage, p, rng) {
    const t = p.seconds;
    const n = stage.length;
    const turns = (sec: number) => Math.max(1, Math.round(t / sec));
    if (p.kind === 'CLOCK_BELL' || p.kind === 'FIRE_BELL') {
      const fire = p.kind === 'FIRE_BELL';
      const cups = [0, 1].map(
        (k) => new Body(rng.fork(k + 1), { material: 'metal', size: fire ? 0.35 : 0.1 + 0.03 * k }),
      );
      const hits = turns(fire ? 1 / 14 : 1 / 26);
      const strokes = cups.map((c) =>
        takes(rng.fork(7), 3, (r) =>
          c
            .hit(r, 0.8, 0, 0.7)
            .high(fire ? 400 : 1200)
            .loud(0),
        ),
      );
      for (let i = 0; i < hits; i++) stage.add(rng.pick(strokes[i % 2]), (i * t) / hits, rng.range(0.7, 1));
      if (!fire) stage.add(stage.wave().white(rng).band(420, 1).loud(-22));
      return;
    }
    if (p.kind === 'DIGITAL') {
      const rounds = turns(1);
      const beep = new Wave(0.075).pulse(2048, 0.5, 0.3).sine(2048, 0.7).low(7000).fade(0.002, 0.004).loud(0);
      for (let i = 0; i < rounds; i++)
        for (let k = 0; k < 4; k++) stage.add(beep, ((i + k * 0.125) * t) / rounds);
      return;
    }
    // sirens: one pitch path, a horn that shouts in the middle tones
    const cycle = { POLICE: 0.9, AMBULANCE: 1.2, AIR_RAID: 8, SHIP: 1.1, CAR: 0.5 }[p.kind];
    const rounds = turns(cycle);
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * rounds) / n;
      const u = x - Math.floor(x);
      const tri = 1 - Math.abs(2 * u - 1);
      const eased = tri * tri * (3 - 2 * tri);
      f[i] =
        p.kind === 'POLICE'
          ? 620 * (1550 / 620) ** eased
          : p.kind === 'AMBULANCE'
            ? u < 0.5
              ? 960
              : 770
            : p.kind === 'AIR_RAID'
              ? 180 * (440 / 180) ** (eased ** 0.6)
              : p.kind === 'SHIP'
                ? 330 + 270 * u
                : 900 + 900 * tri;
    }
    const w = stage.wave().saw(f, 0.6);
    if (p.kind === 'AIR_RAID')
      w.saw(
        f.map((v) => v * 1.2),
        0.5,
        0.3,
      );
    w.peak(1700, 8, 0.9)
      .high(p.kind === 'AIR_RAID' ? 180 : 480)
      .low(4600)
      .drive(1.8);
    if (p.kind === 'SHIP')
      for (let i = 0; i < n; i++) {
        const x = (i * rounds) / n;
        const u = x - Math.floor(x);
        w.data[i] *= u < 0.72 ? Math.min(1, u / 0.02, (0.72 - u) / 0.03) : 0;
      }
    stage.add(w.loud(0));
    if (p.kind === 'SHIP') stage.room('hall', 0.25);
  },
});

const PHONES = ['OLD', 'MOBILE', 'VIBRATE', 'RINGBACK', 'BUSY', 'DIAL', 'PICK_UP', 'HANG_UP'] as const;

const phone = defineSound({
  id: 'sfx.phone',
  label: 'Telephone',
  group: 'Household',
  about:
    'Telephones: an old bell, a mobile’s melody, vibration on a table, the tones in the receiver, dialling, picking up and hanging up.',
  words: 'telephone ring ringing mobile cell call vibrate buzz dial busy receiver',
  params: {
    kind: kind(PHONES, 'OLD', 'What it does'),
    rings: count(2, 12, 'Rings, digits or tones'),
  },
  channels: 1,
  seconds: (p) =>
    ({ OLD: 3, MOBILE: 2.2, VIBRATE: 1.6, RINGBACK: 3, BUSY: 0.8, DIAL: 0.2, PICK_UP: 0, HANG_UP: 0 })[
      p.kind
    ] *
      p.rings +
    0.6,
  level: (p) =>
    ({
      OLD: -19,
      MOBILE: -23,
      VIBRATE: -29,
      RINGBACK: -30,
      BUSY: -30,
      DIAL: -28,
      PICK_UP: -28,
      HANG_UP: -26,
    })[p.kind],
  make(stage, p, rng) {
    if (p.kind === 'OLD') {
      const cups = [0, 1].map((k) => new Body(rng.fork(k + 1), { material: 'metal', size: 0.16 + 0.04 * k }));
      const box = new Body(rng.fork(3), { material: 'plastic', size: 0.4, hollow: 0.5 });
      const strokes = cups.map((c) => takes(rng.fork(5), 3, (r) => c.hit(r, 0.7, 0, 1.4).high(600).loud(0)));
      for (let i = 0; i < p.rings; i++)
        for (const half of [0, 0.62])
          for (let k = 0; k < 11; k++) {
            const at = i * 3 + half + k * 0.0385;
            stage.add(rng.pick(strokes[k % 2]), at, rng.range(0.7, 1));
            if (k % 3 === 0) stage.add(box.hit(rng, 0.4).loud(-20), at);
          }
      stage.room('room', 0.16);
      return;
    }
    if (p.kind === 'MOBILE') {
      // a melody of its own for every seed
      const r = rng.fork(9);
      const scale = [0, 2, 4, 7, 9, 12, 14, 16];
      let at = r.int(2, 5);
      const notes = Array.from({ length: 8 }, (_, i) => {
        at = Math.max(0, Math.min(7, at + r.pick([-2, -1, 1, 1, 2])));
        return i === 7 ? 12 : scale[at];
      });
      for (let i = 0; i < p.rings; i++)
        notes.forEach((k, j) => {
          if (j % 4 === 3 && j < 7 && r.chance(0.3)) return;
          const f = 784 * 2 ** (k / 12);
          const w = new Wave(0.5);
          ring(
            w.data,
            [
              { f, t60: 0.5, level: 1 },
              { f: f * 3.93, t60: 0.16, level: 0.35 },
              { f: f * 9.2, t60: 0.05, level: 0.15 },
            ],
            blow(0.0008),
            1,
          );
          stage.add(w.loud(0), i * 2.2 + j * 0.17);
        });
      stage.each((w) => w.high(420).low(9000));
      stage.room('small', 0.12);
      return;
    }
    if (p.kind === 'VIBRATE') {
      const table = new Body(rng.fork(1), { material: 'wood', size: 0.5, damped: 0.5 });
      const modes = table.modes.map((m) => ({ ...m, level: m.level * 0.02 }));
      for (let i = 0; i < p.rings; i++) {
        const w = new Wave(0.85);
        const f = curve(w.length, [
          [0, 90],
          [0.08, 158],
          [0.78, 162],
          [0.85, 80],
        ]);
        w.pulse(f, 0.2, 0.6).sine(f, 0.6);
        const rattle = drift(w.length, rng, 26);
        for (let k = 0; k < w.length; k++) w.data[k] *= 0.8 + 0.2 * rattle[k];
        const force = w.copy().data;
        ring(w.data, modes, force, 1);
        stage.add(w.low(2600).fade(0.02, 0.05).loud(0), i * 1.6);
      }
      return;
    }
    if (p.kind === 'PICK_UP' || p.kind === 'HANG_UP') {
      const up = p.kind === 'PICK_UP';
      const shell = new Body(rng.fork(1), { material: 'plastic', size: 0.3, damped: 0.7, hollow: 0.4 });
      const hook = new Body(rng.fork(2), { material: 'metal', size: 0.12, damped: 0.8 });
      stage.add(shell.hit(rng, up ? 0.4 : 0.8).loud(up ? -5 : 0), 0);
      stage.add(hook.hit(rng, 0.5).loud(-6), up ? 0.05 : 0.025);
      stage.add(shell.hit(rng, 0.4).loud(up ? -2 : -7), up ? 0.16 : 0.09);
      stage.room('room', 0.12);
      return;
    }
    // tones as they sound in a receiver
    const pad = [697, 770, 852, 941];
    const col = [1209, 1336, 1477];
    for (let i = 0; i < p.rings; i++) {
      if (p.kind === 'DIAL')
        stage.add(
          new Wave(0.11).sine(rng.pick(pad), 0.5).sine(rng.pick(col), 0.5).fade(0.004).loud(0),
          i * 0.2,
        );
      else {
        const ringing = p.kind === 'RINGBACK';
        stage.add(
          new Wave(ringing ? 1.2 : 0.4)
            .sine(425, 0.6)
            .sine(ringing ? 440 : 425, 0.3)
            .fade(0.008)
            .loud(0),
          i * (ringing ? 3 : 0.8),
        );
      }
    }
    stage.each((w) => w.high(330).low(3200).drive(1.4));
  },
});

const typing = defineSound({
  id: 'sfx.typing',
  label: 'Typing and writing',
  group: 'Household',
  about:
    'Someone writes: on a computer keyboard, a typewriter with its bell, with a pencil or a chalk, or taps on glass.',
  words: 'keyboard typewriter computer keys office pencil pen chalk write writing scribble tap touch screen',
  params: {
    kind: kind(['KEYBOARD', 'TYPEWRITER', 'PENCIL', 'CHALK', 'TOUCH'], 'KEYBOARD', 'With what'),
    seconds: seconds(4, 0.3, 40),
    speed: share(0.5, '0 one finger … 1 in a hurry'),
  },
  channels: 1,
  seconds: (p) => p.seconds,
  level: (p) => ({ KEYBOARD: -31, TYPEWRITER: -23, PENCIL: -36, CHALK: -30, TOUCH: -37 })[p.kind],
  make(stage, p, rng) {
    const t = p.seconds;
    if (p.kind === 'PENCIL' || p.kind === 'CHALK') {
      const chalk = p.kind === 'CHALK';
      const board = new Body(rng.fork(1), { material: chalk ? 'stone' : 'wood', size: 0.6, damped: 0.8 });
      for (let at = 0.02; at < t - 0.15;) {
        const long = Math.min(t - at - 0.05, rng.range(0.07, 0.24) * lerp(1.5, 0.7, p.speed));
        if (long <= 0.03) break;
        const w = new Wave(long).white(rng);
        const f = rng.range(2200, 4400) * (chalk ? 0.75 : 1);
        w.sweep(
          curve(
            w.length,
            [
              [0, f * 0.8],
              [long * 0.5, f * rng.range(1, 1.4)],
              [long, f * 0.7],
            ],
            'smooth',
          ),
          chalk ? 1.2 : 0.7,
        );
        const grain = drift(w.length, rng, 170);
        for (let k = 0; k < w.length; k++) w.data[k] *= 0.6 + 0.4 * grain[k];
        stage.add(
          w
            .shape(
              [
                [0, 0],
                [long * 0.25, 1],
                [long, 0],
              ],
              1.4,
            )
            .loud(0),
          at,
          rng.range(0.4, 1),
        );
        if (chalk || rng.chance(0.3))
          stage.add(board.hit(rng, 0.4, 0.05).loud(chalk ? -5 : -10), at, rng.range(0.5, 1));
        at += long + (rng.chance(0.18) ? rng.range(0.15, 0.4) : rng.range(0.01, 0.06));
      }
      stage.room('room', 0.1);
      return;
    }
    const old = p.kind === 'TYPEWRITER';
    const keys = takes(rng.fork(1), 9, (r, i) => {
      const w = new Wave(old ? 0.3 : 0.12);
      if (p.kind === 'TOUCH')
        return w.add(new Body(r, { material: 'glass', size: 0.6, damped: 0.96 }).hit(r, 0.3, 0.35)).loud(0);
      if (old) {
        const type = new Body(r.fork(1), { material: 'metal', size: 0.2, damped: 0.78 });
        w.add(new Body(r.fork(2), { material: 'metal', size: 0.08, damped: 0.85 }).hit(r, 0.4).loud(-8));
        w.add(type.hit(r, 0.9).loud(0), 0.03).add(thud(r, 190, 0.05, 0.6).loud(-4), 0.03);
        return w
          .add(
            new Body(r.fork(3), { material: 'metal', size: 0.1, damped: 0.85 }).hit(r, 0.4).loud(-11),
            0.085,
          )
          .loud(0);
      }
      // down, and up again; the space bar is larger
      const cap = new Body(r, { material: 'plastic', size: i === 0 ? 0.35 : 0.08, damped: 0.55 });
      w.add(cap.hit(r, 0.6, 0.02).loud(0)).add(cap.hit(r, 0.3).loud(-9), r.range(0.05, 0.075));
      return w.add(new Wave(0.02).white(r).band(3300, 0.8).percuss(0.0004, 0.014).loud(-7)).loud(0);
    });
    const every = ratio(0.36, 0.095, p.speed) * (old ? 1.25 : 1);
    let line = 0;
    for (let at = 0; at === 0 || at < t - (old ? 0.3 : 0.12);) {
      const space = rng.chance(0.17);
      stage.add(space ? keys[0] : rng.pick(keys), at, rng.range(0.6, 1));
      at += every * rng.range(0.55, 1.5) + (space && rng.chance(0.25) ? rng.range(0.15, 0.6) : 0);
      if (old && ++line >= 26 && at < t - 1.6) {
        // the end of the line: the bell, and the carriage goes back
        stage.add(
          new Body(rng.fork(8), { material: 'metal', size: 0.07 }).hit(rng, 0.6, 0, 1).high(1500).loud(-3),
          at,
        );
        const teeth = new Body(rng.fork(9), { material: 'metal', size: 0.08, damped: 0.86 });
        for (let k = 0; k < 24; k++)
          stage.add(teeth.hit(rng, 0.4).loud(-9), at + 0.35 + k * 0.016, rng.range(0.6, 1));
        stage.add(thud(rng, 130, 0.09, 0.7).loud(0), at + 0.76);
        at += 1.05;
        line = 0;
      }
    }
    stage.room('room', 0.1);
  },
});

const paper = defineSound({
  id: 'sfx.paper',
  label: 'Paper',
  group: 'Household',
  about: 'Paper: a page is turned, a sheet crumpled, torn, unfolded; a book falls shut; cards are shuffled.',
  words: 'page book turn crumple tear rip map letter envelope unfold newspaper cards',
  params: {
    kind: kind(['PAGE', 'CRUMPLE', 'TEAR', 'UNFOLD', 'BOOK_SHUT', 'SHUFFLE'], 'PAGE', 'What happens to it'),
    seconds: seconds(0.9, 0.2, 8),
    stiff: share(0.4, '0 tissue … 1 cardboard'),
  },
  channels: 1,
  seconds: (p) => p.seconds + (p.kind === 'BOOK_SHUT' ? 0.4 : 0),
  level: (p) => ({ PAGE: -32, CRUMPLE: -27, TEAR: -25, UNFOLD: -30, BOOK_SHUT: -23, SHUFFLE: -30 })[p.kind],
  make(stage, p, rng) {
    const t = p.seconds;
    const tone = ratio(1.35, 0.6, p.stiff);
    // paper buckles: every fold that snaps over is a click with a little of the sheet's own sound
    const snaps = takes(rng.fork(1), 24, (r) => {
      const w = new Wave(0.03)
        .white(r)
        .band(r.range(1300, 6500) * tone, r.range(0.8, 2))
        .percuss(0.0002, r.range(0.004, 0.022));
      return w.loud(0);
    });
    const crackle = (from: number, span: number, rate: number, g: number, swell: (x: number) => number) => {
      for (const s of moments(rng, span, (x) => rate * swell(x / span), rate))
        stage.add(rng.pick(snaps), from + s, g * uneven(rng, 2.6));
    };
    const sweep = (from: number, long: number, a: number, b: number, db: number) => {
      const w = new Wave(long).white(rng);
      const rough = drift(w.length, rng, 60);
      for (let i = 0; i < w.length; i++) w.data[i] *= 0.65 + 0.35 * rough[i];
      w.sweep(
        curve(
          w.length,
          [
            [0, a * tone],
            [long * 0.6, b * tone],
            [long, a * tone],
          ],
          'smooth',
        ),
        0.7,
      );
      stage.add(
        w
          .shape([
            [0, 0],
            [long * 0.55, 1],
            [long, 0],
          ])
          .loud(db),
        from,
      );
    };
    if (p.kind === 'PAGE') {
      sweep(0, t * 0.8, 1500, 4200, 0);
      crackle(0, t, 45, 0.5, (x) => Math.sin(Math.PI * x));
      stage.add(
        new Wave(0.09)
          .white(rng)
          .band(700 * tone, 0.6)
          .percuss(0.004, 0.08)
          .loud(-5),
        t * 0.74,
      );
    } else if (p.kind === 'CRUMPLE') {
      crackle(0, t, 330, 1, (x) =>
        Math.max(0.06, Math.sin(Math.PI * Math.min(1, x * 1.15)) * (0.55 + 0.45 * Math.sin(x * 21))),
      );
      sweep(0, t, 1800, 3400, -13);
    } else if (p.kind === 'TEAR') {
      const w = new Wave(t).white(rng);
      const rate = curve(w.length, [
        [0, 90],
        [t * 0.7, 230],
        [t, 330],
      ]);
      let next = 0;
      let hold = 0;
      let phase = 0;
      for (let i = 0; i < w.length; i++) {
        phase += rate[i] / 48000;
        if (phase >= next) {
          next += rng.range(0.4, 1.6);
          hold = uneven(rng, 1.3);
        }
        w.data[i] *= hold;
        hold *= 0.9975;
      }
      w.sweep(
        curve(w.length, [
          [0, 1800 * tone],
          [t, 3900 * tone],
        ]),
        0.55,
      );
      stage.add(
        w
          .shape([
            [0, 0],
            [0.03, 0.9],
            [t * 0.8, 1],
            [t, 0],
          ])
          .loud(0),
      );
    } else if (p.kind === 'UNFOLD') {
      const folds = Math.max(2, Math.round(t / 0.35));
      for (let i = 0; i < folds; i++) {
        const at = (i * t) / folds;
        sweep(at, (t / folds) * 0.8, 1400, 3300, -2);
        crackle(at, (t / folds) * 0.7, 160, 0.9, (x) => 1 - x);
      }
    } else if (p.kind === 'BOOK_SHUT') {
      sweep(0, t * 0.5, 900, 2600, -11);
      stage.add(thud(rng, 118, 0.1, 0.5).loud(0), t * 0.5);
      stage.add(new Wave(0.1).white(rng).band(900, 0.4).percuss(0.001, 0.08).loud(-2), t * 0.5);
      stage.add(rustle(rng, 'COTTON', 0.25, 0.4).loud(-15), t * 0.52);
      stage.room('room', 0.15);
      return t * 0.5;
    } else {
      const cards = Math.max(6, Math.round(t * 34));
      for (let i = 0; i < cards; i++)
        stage.add(
          rng.pick(snaps),
          ((i + rng.spread(0.3)) * t * 0.72) / cards,
          0.35 + 0.5 * Math.sin((Math.PI * i) / cards),
        );
      sweep(t * 0.72, t * 0.28, 1400, 2600, -5);
    }
    stage.room('room', 0.1);
    return 0;
  },
});

const KITCHEN = ['SIZZLE', 'CHOP', 'STIR', 'WHISK', 'KETTLE', 'TOASTER'] as const;

const kitchen = defineSound({
  id: 'sfx.kitchen',
  label: 'Kitchen',
  group: 'Household',
  about:
    'Cooking: something sizzles in a pan, a knife chops, a spoon stirs a cup, a whisk beats, a kettle comes to the whistle, a toaster pops. (Water: sfx.pour, sfx.bubbles; dishes: sfx.jingle.)',
  words: 'cook cooking fry frying pan knife vegetables spoon tea kettle whistle toaster toast baking',
  params: {
    kind: kind(
      KITCHEN,
      'SIZZLE',
      'What is done. SIZZLE, CHOP, STIR and WHISK go round; the accent of KETTLE is the whistle, of TOASTER the pop',
    ),
    seconds: seconds(5, 0.6, 40),
    energy: share(0.5, '0 gently … 1 wildly'),
  },
  channels: 1,
  loops: (p) => p.kind !== 'KETTLE' && p.kind !== 'TOASTER',
  seconds: (p) => p.seconds,
  level: (p) => ({ SIZZLE: -31, CHOP: -27, STIR: -31, WHISK: -28, KETTLE: -21, TOASTER: -23 })[p.kind],
  make(stage, p, rng) {
    const t = p.seconds;
    const n = stage.length;
    const every = (sec: number) => t / Math.max(1, Math.round(t / sec));
    if (p.kind === 'SIZZLE') {
      const w = stage.wave().white(rng).band(6200, 0.45).high(1500);
      const live = drift(n, rng, 14, true);
      const slow = drift(n, rng, 0.8, true);
      for (let i = 0; i < n; i++) w.data[i] *= 0.7 + 0.16 * live[i] + 0.14 * slow[i];
      stage.add(w.loud(0));
      const spits = takes(rng.fork(1), 14, (r) =>
        new Wave(0.02).white(r).band(r.range(1800, 6000), 1.6).percuss(0.0002, r.range(0.003, 0.014)).loud(0),
      );
      for (const at of moments(rng, t, lerp(12, 60, p.energy)))
        stage.add(rng.pick(spits), at, 0.8 * uneven(rng, 2.6));
      return 0;
    }
    if (p.kind === 'CHOP') {
      const board = new Body(rng.fork(1), { material: 'wood', size: 0.4, damped: 0.6 });
      const e = every(ratio(0.42, 0.13, p.energy));
      for (let i = 0; i * e < t - 1e-6; i++) {
        const at = i * e + rng.range(0, 0.02);
        stage.add(
          new Wave(0.05).white(rng).band(3200, 0.8).percuss(0.002, 0.035).loud(-7),
          at,
          rng.range(0.5, 1),
        );
        stage.add(board.hit(rng, 0.6, 0.05).loud(0), at + 0.022, rng.range(0.7, 1));
      }
      return 0;
    }
    if (p.kind === 'STIR' || p.kind === 'WHISK') {
      const whisk = p.kind === 'WHISK';
      const cup = new Body(rng.fork(1), {
        material: whisk ? 'metal' : 'ceramic',
        size: whisk ? 0.3 : 0.12,
        damped: whisk ? 0.72 : 0.55,
      });
      const e = every(whisk ? ratio(0.3, 0.13, p.energy) : ratio(0.62, 0.3, p.energy));
      for (let i = 0; i * e < t - 1e-6; i++) {
        const at = i * e;
        for (const x of whisk ? [0, 0.12, 0.5, 0.6] : [0, 0.42, 0.7])
          stage.add(cup.hit(rng, 0.35, 0.02).loud(0), at + (x + rng.range(0, 0.06)) * e, rng.range(0.25, 1));
        const swirl = new Wave(e * 1.2).white(rng).sweep(
          curve(
            new Wave(e * 1.2).length,
            [
              [0, 500],
              [e * 0.6, 1400],
              [e * 1.2, 500],
            ],
            'smooth',
          ),
          0.8,
        );
        stage.add(
          swirl
            .shape([
              [0, 0],
              [e * 0.6, 1],
              [e * 1.2, 0],
            ])
            .loud(-9),
          at,
        );
        if (rng.chance(0.4))
          stage.add(bubble(rng, rng.range(0.002, 0.005), 0.2).loud(-13), at + rng.next() * e);
      }
      return 0;
    }
    if (p.kind === 'KETTLE') {
      const go = t * 0.5;
      const w = new Wave(t).pink(rng).low(1800).high(120);
      stage.add(
        w
          .shape([
            [0, 0.35],
            [go, 0.8],
            [t * 0.9, 1],
            [t, 0],
          ])
          .loud(-9),
      );
      const f = curve(
        n,
        [
          [0, 900],
          [go, 1500],
          [go + t * 0.12, 2350],
          [t * 0.92, 2480],
          [t, 1700],
        ],
        'smooth',
      );
      const shake = drift(n, rng, 13);
      const g = f.map((v, i) => v * (1 + 0.006 * shake[i]));
      const whistle = new Wave(t)
        .sine(g, 1)
        .sine(
          g.map((v) => v * 2),
          0.16,
        )
        .sine(
          g.map((v) => v * 1.498),
          0.22,
        )
        .add(new Wave(t).white(rng).high(2500).loud(-13));
      stage.add(
        whistle
          .shape(
            [
              [0, 0],
              [go * 0.9, 0],
              [go + t * 0.14, 0.9],
              [t * 0.9, 1],
              [t, 0],
            ],
            1.6,
          )
          .loud(0),
      );
      return go + t * 0.12;
    }
    const at = t * 0.55;
    const tin = new Body(rng.fork(1), { material: 'metal', size: 0.4, damped: 0.68, hollow: 0.4 });
    for (let k = 0; k * 0.11 < at; k++)
      stage.add(
        new Body(rng.fork(2), { material: 'metal', size: 0.03, damped: 0.9 }).hit(rng, 0.3).loud(-20),
        k * 0.11,
      );
    stage.add(tin.hit(rng, 0.8).loud(0), at);
    const spring = new Wave(0.35);
    spring.sine(
      curve(spring.length, [
        [0, 620],
        [0.35, 540],
      ]).map((v, i) => v * (1 + 0.05 * Math.sin(i * 0.0052))),
      1,
    );
    stage.add(spring.percuss(0.001, 0.32).loud(-9), at + 0.004);
    stage.add(tin.hit(rng, 0.4, 0.1).loud(-9), at + 0.13);
    stage.room('room', 0.14);
    return at;
  },
});

export const HOUSEHOLD_SOUNDS: readonly SoundGenerator[] = [
  clock,
  bells,
  alarm,
  phone,
  typing,
  paper,
  kitchen,
];
