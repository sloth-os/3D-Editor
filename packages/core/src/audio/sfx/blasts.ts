import type { Rng } from '../../generate/random';
import { curve, drift, type Points } from '../dsp/control';
import { moments, takes, uneven } from '../dsp/grains';
import { Body, thud } from '../dsp/modes';
import type { Stage } from '../dsp/stage';
import { Wave } from '../dsp/wave';
import { count, defineSound, kind, lerp, ratio, seconds, share, type SoundGenerator } from './define';

/*
 * What blows up and what burns. An explosion is a crack, a push, a ball of fire that goes duller as it
 * cools, what rains down, and the country that answers; from afar only the low part of it arrives.
 */

/** A cloud of fire: loud noise whose bright tones die first. */
function fireball(rng: Rng, long: number, bright: number, dull: number): Wave {
  const w = new Wave(long).pink(rng, 1).brown(rng, 0.8);
  const rough = drift(w.length, rng, 17);
  for (let i = 0; i < w.length; i++) w.data[i] *= 0.75 + 0.25 * rough[i];
  return w
    .sweep(
      curve(
        w.length,
        [
          [0, bright],
          [long * 0.08, bright * 0.55],
          [long * 0.35, dull * 2.2],
          [long, dull],
        ],
        'ratio',
      ),
      0.6,
      'low',
    )
    .shape(
      [
        [0, 0],
        [0.004, 1],
        [long * 0.12, 0.8],
        [long * 0.4, 0.42],
        [long, 0],
      ],
      1.9,
    );
}

const explosion = defineSound({
  id: 'sfx.explosion',
  label: 'Explosion',
  group: 'Blasts and fire',
  about:
    'Something blows up: a small bang, a cannon, a big blast with debris, or a cartoon bomb. The accent is the bang.',
  words: 'bomb blast boom bang cannon dynamite detonation gun shot burst',
  params: {
    kind: kind(
      ['BLAST', 'CANNON', 'BANG', 'CARTOON'],
      'BLAST',
      'BLAST: fire and debris; CANNON: a hard shot; BANG: a cracker; CARTOON: a round bomb with a fuse before it',
    ),
    size: share(0.6, '0 a cracker … 1 a mountain'),
    distance: share(0.15, '0 right here … 1 beyond the hills'),
    debris: share(0.5, 'How much rains down after a BLAST or CARTOON bomb'),
  },
  channels: 2,
  seconds: (p) =>
    (p.kind === 'BANG' ? 1.2 : p.kind === 'CANNON' ? 2.6 : lerp(2.6, 6, p.size)) +
    1.2 * p.distance +
    (p.kind === 'CARTOON' ? 1 : 0),
  level: (p) => lerp(p.kind === 'BANG' ? -16 : lerp(-13, -10, p.size), -23, p.distance),
  make(stage, p, rng) {
    const at = p.kind === 'CARTOON' ? 1 : 0;
    const size = p.kind === 'BANG' ? p.size * 0.3 : p.size;
    if (at) {
      const fuse = new Wave(0.98).white(rng).high(3000).low(10000);
      const spit = drift(fuse.length, rng, 60);
      for (let i = 0; i < fuse.length; i++) fuse.data[i] *= 0.35 + 0.65 * Math.max(0, spit[i]);
      stage.add(
        fuse
          .shape([
            [0, 0],
            [0.05, 0.8],
            [0.9, 1],
            [0.98, 0],
          ])
          .loud(-15),
      );
    }
    const long = p.kind === 'BANG' ? 0.35 : p.kind === 'CANNON' ? 1 : lerp(1.4, 4.2, size);
    // the crack comes first and only near by
    const crack = new Wave(0.09).white(rng).high(700).percuss(0.0003, 0.07).drive(3);
    stage.add(crack.loud(-3), at, 1 - 0.95 * p.distance);
    stage.wide(
      (side) => fireball(rng.fork(1 + side), long, ratio(9000, 5200, size), ratio(300, 95, size)).loud(0),
      at,
    );
    stage.add(thud(rng, ratio(92, 36, size), lerp(0.25, 0.9, size), 0.8).loud(2), at);
    if (p.kind === 'BLAST') {
      // the fire draws breath and bursts once more
      stage.wide(
        (side) => fireball(rng.fork(5 + side), long * 0.8, 1900, 90).loud(-6),
        at + 0.09 + 0.12 * size,
      );
      stage.add(thud(rng, 48, 0.5, 0.4).loud(-5), at + 0.13 + 0.12 * size);
    }
    if (p.kind === 'CARTOON') {
      const spring = new Wave(0.5);
      const f = curve(
        spring.length,
        [
          [0, 520],
          [0.5, 170],
        ],
        'ratio',
      );
      const wobble = f.map((v, i) => v * (1 + 0.09 * Math.sin((2 * Math.PI * 13 * i) / 48000)));
      stage.add(spring.fm(wobble, 1.5, 1.2, 1).percuss(0.01, 0.5).loud(-13), at + 0.4);
    }
    if (p.debris > 0 && (p.kind === 'BLAST' || p.kind === 'CARTOON')) {
      const bits = takes(rng.fork(9), 10, (r, i) =>
        new Body(r, {
          material: (['stone', 'wood', 'stone', 'metal'] as const)[i % 4],
          size: 0.05 + 0.3 * r.next(),
          damped: 0.6,
        })
          .hit(r, 0.5, 0.05)
          .loud(0),
      );
      const from = at + 0.5 + 0.5 * size;
      const span = Math.max(0.5, stage.seconds - from - 0.9);
      for (const s of moments(
        rng,
        span,
        (t) => 46 * p.debris * (1 - t / span) * Math.min(1, t / 0.3),
        46 * p.debris,
      ))
        stage.add(
          rng.pick(bits),
          from + s,
          uneven(rng, 2.5) * 0.24 * (1 - 0.6 * p.distance),
          rng.spread(0.9),
        );
      const dirt = new Wave(span).white(rng).band(1500, 0.5);
      const fall = drift(dirt.length, rng, 11);
      for (let i = 0; i < dirt.length; i++) dirt.data[i] *= 0.6 + 0.4 * fall[i];
      stage.add(
        dirt
          .shape([
            [0, 0],
            [span * 0.25, 1],
            [span, 0],
          ])
          .loud(-21 + 5 * p.debris),
        from,
      );
    }
    if (p.distance > 0) {
      const cut = ratio(12000, 260, p.distance);
      stage.each((w) => w.low(cut).low(cut * 1.6));
    }
    stage.room('outdoors', 0.45 + 0.8 * p.distance, 1 - 0.4 * p.distance);
    return at;
  },
});

const FIRES = ['CANDLE', 'FIREPLACE', 'CAMPFIRE', 'BLAZE', 'TORCH', 'IGNITE'] as const;

const fire = defineSound({
  id: 'sfx.fire',
  label: 'Fire',
  group: 'Blasts and fire',
  about:
    'Fire that crackles, pops and flutters: a candle, a fireplace, a campfire, a torch, a house in flames; or something that catches fire (IGNITE).',
  words: 'flame burning crackle campfire fireplace torch match blaze ignite embers',
  params: {
    kind: kind(FIRES, 'CAMPFIRE', 'What burns. IGNITE happens once, the others go round'),
    seconds: seconds(14, 1, 60, 'Length in seconds; one turn when it goes round'),
    crackle: share(0.5, 'How much the wood crackles and pops'),
  },
  channels: 2,
  loops: (p) => p.kind !== 'IGNITE',
  seconds: (p) => (p.kind === 'IGNITE' ? Math.min(4, p.seconds) : p.seconds),
  level: (p) => ({ CANDLE: -44, FIREPLACE: -33, CAMPFIRE: -30, BLAZE: -20, TORCH: -28, IGNITE: -21 })[p.kind],
  make(stage, p, rng) {
    const n = stage.length;
    const t = stage.seconds;
    const loop = stage.loop;
    const once = p.kind === 'IGNITE';
    const big = { CANDLE: 0, FIREPLACE: 0.4, CAMPFIRE: 0.5, BLAZE: 1, TORCH: 0.45, IGNITE: 0.6 }[p.kind];
    // the flames beat the air
    const flames = (side: number) => {
      const r = rng.fork(20 + side);
      const w = stage
        .wave()
        .pink(r)
        .low(ratio(900, 1500, big))
        .high(ratio(180, 45, big))
        .add(
          stage
            .wave()
            .brown(r)
            .low(ratio(320, 170, big))
            .high(40),
          0,
          1.2,
        );
      const beat = drift(n, r, p.kind === 'TORCH' ? 7 : 5, loop);
      const slow = drift(n, rng.fork(30), 0.7, loop);
      for (let i = 0; i < n; i++) w.data[i] *= (0.6 + 0.28 * beat[i] + 0.2 * slow[i]) ** 2;
      return w;
    };
    stage.wide((side) => {
      const w = flames(side);
      if (once)
        w.shape(
          [
            [0, 0],
            [t * 0.09, 1],
            [t * 0.2, 0.62],
            [t * 0.7, 0.4],
            [t, 0],
          ],
          1.6,
        );
      return w.loud(p.kind === 'BLAZE' || once ? 0 : p.kind === 'TORCH' ? -1 : -5);
    });
    if (once) {
      const scratch = new Wave(t * 0.16).white(rng).band(4200, 0.8);
      stage.add(
        scratch
          .shape([
            [0, 0],
            [t * 0.02, 1],
            [t * 0.16, 0],
          ])
          .loud(-6),
      );
    }
    // wet air in the wood bursts: dry clicks, in flurries
    const clicks = takes(rng.fork(3), 26, (r) => {
      const w = new Wave(0.03).white(r).band(ratio(1400, 6500, r.next()), r.range(0.8, 3));
      return w.percuss(0.0002, r.range(0.003, 0.016)).loud(0);
    });
    const pops = takes(rng.fork(4), 9, (r) => {
      const body = new Body(r, { material: 'wood', size: r.range(0.05, 0.4), damped: 0.6, hollow: 0.3 });
      const w = body.hit(r, 0.9);
      return w.add(new Wave(0.05).white(r).high(1200).percuss(0.0003, 0.04).loud(-1)).loud(0);
    });
    const busy = drift(n, rng.fork(5), 0.9, loop);
    const most = p.crackle * ratio(9, 80, big);
    const after = once ? t * 0.18 : 0;
    const crackle = moments(
      rng,
      t,
      (s) => (s < after ? 0 : most * Math.max(0.04, busy[Math.min(n - 1, Math.floor(s * 48000))]) ** 1.3),
      most,
    );
    for (const at of crackle) stage.add(rng.pick(clicks), at, 0.42 * uneven(rng, 3.5), rng.spread(0.6));
    for (const at of moments(rng, t, p.crackle * ratio(0.25, 3, big)))
      if (at > after) stage.add(rng.pick(pops), at, 0.5 * uneven(rng, 2), rng.spread(0.5));
    if (p.kind === 'BLAZE') {
      const beam = new Body(rng.fork(6), { material: 'wood', size: 0.85, damped: 0.4 });
      for (const at of moments(rng, t, 0.22))
        stage.add(beam.hit(rng, 0.8, 0.2).loud(-2), at, rng.range(0.4, 1), rng.spread(0.7));
    }
    if (p.kind === 'FIREPLACE') stage.room('room', 0.14);
    return once ? t * 0.09 : 0;
  },
});

const fireworks = defineSound({
  id: 'sfx.firework',
  label: 'Firework',
  group: 'Blasts and fire',
  about: 'Rockets that whistle up, burst and crackle over a crowd’s heads. The accent is the first burst.',
  words: 'rocket party new year celebration sparks bang display',
  params: {
    count: count(1, 12, 'How many rockets'),
    seconds: seconds(4, 2.5, 30, 'Length in seconds of the whole'),
    whistle: share(0.6, 'How much they whistle on the way up'),
    crackle: share(0.5, 'How much the stars crackle after the burst'),
    distance: share(0.4, '0 overhead … 1 across the city'),
  },
  channels: 2,
  seconds: (p) => Math.max(p.seconds, 3),
  level: (p) => lerp(-14, -23, p.distance),
  make(stage, p, rng) {
    const t = stage.seconds;
    const spark = takes(rng.fork(1), 12, (r) =>
      new Wave(0.025).white(r).high(2600).percuss(0.0002, r.range(0.006, 0.02)).loud(0),
    );
    const span = Math.max(0, t - 2.9);
    const one = (at: number, big: number, pan: number, i: number) => {
      const r = rng.fork(10 + i);
      const up = 0.95;
      if (p.whistle > 0) {
        const w = new Wave(up);
        const wave = drift(w.length, r, 18);
        const f = curve(
          w.length,
          [
            [0, 1300],
            [0.35, 2500 * r.range(0.85, 1.2)],
            [up, 1700],
          ],
          'smooth',
        ).map((v, k) => v * (1 + 0.02 * wave[k]));
        w.sine(f, 0.7)
          .sine(
            f.map((v) => v * 2),
            0.1,
          )
          .add(new Wave(up).white(r).band(2600, 0.7).loud(-14));
        stage.add(
          w
            .shape([
              [0, 0],
              [0.12, 0.8],
              [0.7, 0.5],
              [up, 0],
            ])
            .loud(-15),
          at,
          p.whistle,
          pan * 0.6,
        );
      }
      const bang = at + up + 0.05;
      stage.wide(() => fireball(r, 0.9, 5200, 130).loud(0), bang, big);
      stage.add(thud(r, 58, 0.45, 0.8).loud(1), bang, big, pan);
      stage.add(
        new Wave(0.05).white(r).high(900).percuss(0.0003, 0.045).drive(2).loud(-6),
        bang,
        big * (1 - 0.8 * p.distance),
        pan,
      );
      const rate = 170 * p.crackle;
      for (const s of moments(r, 1.3, (x) => rate * Math.min(1, x / 0.35) * (1 - x / 1.3), rate))
        stage.add(
          r.pick(spark),
          bang + 0.25 + s,
          0.3 * big * uneven(r, 2),
          Math.max(-1, Math.min(1, pan + r.spread(0.6))),
        );
      return bang;
    };
    const first = one(0, 1, rng.spread(0.3), 0);
    for (let i = 1; i < p.count; i++)
      one(
        Math.min(span, (span * (i + rng.spread(0.35))) / Math.max(1, p.count - 1)),
        rng.range(0.55, 1),
        rng.spread(0.8),
        i,
      );
    const cut = ratio(14000, 1100, p.distance);
    stage.each((w) => w.low(cut));
    stage.room('outdoors', 0.5 + 0.6 * p.distance);
    return first;
  },
});

/** Thunder: a crack when it is near, then peals from along the whole flash, the far parts late and dull. */
function peals(stage: Stage, rng: Rng, distance: number, long: number): void {
  const points: Points = [
    [0, ratio(7000, 420, distance)],
    [long * 0.2, ratio(2400, 300, distance)],
    [long, 90],
  ];
  stage.wide((side) => {
    const r = rng.fork(1 + side);
    const w = stage.wave().pink(r, 1).brown(r, 1.1);
    const hits = rng.fork(9);
    const n = Math.round(lerp(9, 6, distance));
    const height = new Float32Array(w.length);
    for (let k = 0; k < n; k++) {
      const from = k === 0 ? 0 : long * 0.75 * hits.next() ** 1.4;
      const g = k === 0 ? 1 - 0.55 * distance : hits.range(0.25, 0.85) * (1 - from / long);
      const rise = Math.round(48000 * (k === 0 ? lerp(0.004, 0.35, distance) : hits.range(0.04, 0.3)));
      const fall = long * hits.range(0.14, 0.4) * 48000;
      const at = Math.round(from * 48000);
      for (let i = at; i < w.length; i++) {
        const x = i - at;
        height[i] += g * (x < rise ? x / rise : Math.exp(-(x - rise) / (fall * 0.45)));
      }
    }
    const roll = drift(w.length, rng.fork(8), 6);
    for (let i = 0; i < w.length; i++) w.data[i] *= height[i] * (0.72 + 0.28 * roll[i]);
    return w.sweep(curve(w.length, points, 'ratio'), 0.6, 'low').loud(0);
  });
}

const thunder = defineSound({
  id: 'sfx.thunder',
  label: 'Thunder',
  group: 'Weather',
  about: 'Thunder after a flash: a tearing crack near by, or a long low roll from far away.',
  words: 'thunderstorm storm lightning bolt crack rumble weather',
  params: {
    distance: share(0.4, '0 it strikes here … 1 a storm on the horizon'),
    seconds: seconds(7, 2, 20),
  },
  channels: 2,
  seconds: (p) => p.seconds,
  level: (p) => lerp(-12, -26, p.distance),
  make(stage, p, rng) {
    const near = Math.max(0, 1 - p.distance * 2.5);
    if (near > 0) {
      // the air tears along the flash
      const tear = new Wave(0.42).white(rng);
      const rip = drift(tear.length, rng, 75);
      for (let i = 0; i < tear.length; i++) tear.data[i] *= Math.max(0, 0.2 + rip[i]) ** 2;
      tear
        .high(500)
        .shape(
          [
            [0, 0],
            [0.12, 0.5],
            [0.16, 1],
            [0.42, 0],
          ],
          1.5,
        )
        .drive(2.5);
      stage.add(tear.loud(-1), 0, near, 0.1);
      stage.add(thud(rng, 44, 0.8, 0.8).loud(2), 0.13, near);
    }
    peals(stage, rng.fork(2), p.distance, p.seconds * 0.95);
    stage.room('outdoors', 0.6);
    return near > 0 ? 0.14 : 0;
  },
});

export const BLAST_SOUNDS: readonly SoundGenerator[] = [explosion, fire, fireworks, thunder];
