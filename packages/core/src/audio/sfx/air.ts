import { z } from 'zod';
import type { Rng } from '../../generate/random';
import { curve, drift } from '../dsp/control';
import { Body, thud } from '../dsp/modes';
import type { Stage } from '../dsp/stage';
import { Wave } from '../dsp/wave';
import { count, defineSound, kind, lerp, ratio, seconds, share, type SoundGenerator } from './define';

/*
 * Air that is moved: things that fly past, blades and sticks, wings. The pitch of the air goes with the
 * speed and against the width of what moves (Strouhal: f = 0.2 · speed / width).
 */

const DIRECTIONS = ['NONE', 'LEFT_TO_RIGHT', 'RIGHT_TO_LEFT'] as const;
const direction = kind(DIRECTIONS, 'NONE', 'Where it goes in the picture; NONE stays in the middle');

/** Puts a pass on the stage: from one side to the other, or in the middle. */
function across(
  stage: Stage,
  make: (side: number) => Wave,
  way: (typeof DIRECTIONS)[number],
  top: number,
): void {
  if (way === 'NONE') {
    stage.wide(make);
    return;
  }
  const w = make(0);
  const sign = way === 'LEFT_TO_RIGHT' ? 1 : -1;
  const pan = curve(
    w.length,
    [
      [0, -0.9 * sign],
      [top * 0.55, -0.55 * sign],
      [top, 0],
      [top + (w.seconds - top) * 0.45, 0.55 * sign],
      [w.seconds, 0.9 * sign],
    ],
    'linear',
  );
  stage.move(w, 1, pan);
}

const whoosh = defineSound({
  id: 'sfx.whoosh',
  label: 'Whoosh',
  group: 'Whooshes',
  about:
    'Air of something fast that goes by, a move of the camera, a title that flies in. The accent is its loudest moment, when it is nearest.',
  words: 'swoosh pass by fly transition title fast wind camera swipe',
  params: {
    size: share(0.5, '0 a ball … 0.5 a person … 1 a truck or a dragon'),
    seconds: seconds(0.8, 0.1, 8),
    peak: share(0.45, 'Where in its length it is loudest: 0.2 bursts out, 0.8 rushes up'),
    tone: share(0.2, '0 plain air … 1 it whistles'),
    direction,
  },
  channels: 2,
  seconds: (p) => p.seconds,
  level: (p) => -23 + 5 * p.size,
  make(stage, p, rng) {
    const length = p.seconds;
    const top = Math.max(0.03, length * Math.min(0.95, Math.max(0.05, p.peak)));
    // short ones are faster, and higher
    const fast = Math.min(1.7, Math.max(0.6, (0.8 / length) ** 0.35));
    const high = ratio(2100, 330, p.size) * fast;
    const flutter = drift(new Wave(length).length, rng.fork(7), 24);
    const make = (side: number) => {
      const r = rng.fork(1 + side);
      const n = new Wave(length).length;
      const path = curve(n, [
        [0, high * 0.22],
        [top * 0.6, high * 0.5],
        [top, high],
        [top + (length - top) * 0.4, high * 0.5],
        [length, high * 0.2],
      ]);
      const body = new Wave(length).pink(r).sweep(path, 0.75 + 5 * p.tone);
      const upper = curve(n, [
        [0, high],
        [top, Math.min(9000, high * 4.2)],
        [length, high * 0.9],
      ]);
      const air = new Wave(length).white(r).sweep(upper, 0.6);
      for (let i = 0; i < n; i++) body.data[i] *= 1 - 0.32 * (0.5 + 0.5 * flutter[i]);
      const out = body
        .shape(
          [
            [0, 0],
            [top * 0.5, 0.42],
            [top, 1],
            [top + (length - top) * 0.35, 0.5],
            [length, 0],
          ],
          1.7,
        )
        .loud(0);
      out.add(
        air
          .shape(
            [
              [0, 0],
              [top * 0.7, 0.35],
              [top, 1],
              [top + (length - top) * 0.3, 0.35],
              [length, 0],
            ],
            2.4,
          )
          .loud(-8),
      );
      if (p.size > 0.35)
        out.add(
          new Wave(length)
            .brown(r)
            .high(38)
            .low(150)
            .shape(
              [
                [0, 0],
                [top, 1],
                [length, 0],
              ],
              2,
            )
            .loud(lerp(-18, -3, (p.size - 0.35) / 0.65)),
        );
      return out;
    };
    across(stage, make, p.direction, top);
    return top;
  },
});

const swish = defineSound({
  id: 'sfx.swish',
  label: 'Swish',
  group: 'Whooshes',
  about:
    'A quick stroke through the air: a hand, a stick, a sword, a rope, an arrow. For fights, tennis, wands and fast gestures.',
  words: 'swing sword blade stick arrow rope whip punch racket slash fight hand',
  params: {
    kind: kind(
      ['HAND', 'STICK', 'SWORD', 'ROPE', 'ARROW'],
      'STICK',
      'What moves; SWORD rings a little, ARROW flutters past',
    ),
    seconds: seconds(0.3, 0.08, 1.5),
    force: share(0.6, '0 playful … 1 with full strength'),
    direction,
  },
  channels: 2,
  seconds: (p) => p.seconds + (p.kind === 'SWORD' ? 0.9 : 0.12),
  level: (p) => -25 + 7 * (p.force - 0.6),
  make(stage, p, rng) {
    const t = p.seconds;
    const top = t * (p.kind === 'ARROW' ? 0.35 : 0.5);
    const set = {
      HAND: { hz: 620, q: 1.1, air: -9 },
      STICK: { hz: 1250, q: 3.2, air: -10 },
      SWORD: { hz: 2300, q: 2.4, air: -5 },
      ROPE: { hz: 520, q: 4, air: -9 },
      ARROW: { hz: 1900, q: 1.6, air: -6 },
    }[p.kind];
    const high = set.hz * (0.75 + 0.45 * p.force);
    const make = (side: number) => {
      const r = rng.fork(1 + side);
      const w = new Wave(t).white(r).sweep(
        curve(
          new Wave(t).length,
          [
            [0, high * 0.3],
            [top, high],
            [t, high * 0.35],
          ],
          'smooth',
        ),
        set.q,
      );
      const out = w
        .shape(
          [
            [0, 0],
            [top, 1],
            [t, 0],
          ],
          2.6,
        )
        .loud(0);
      const air = new Wave(t)
        .white(r)
        .high(high * 1.6)
        .low(11000)
        .shape(
          [
            [0, 0],
            [top, 1],
            [t, 0],
          ],
          3.5,
        );
      out.add(air.loud(set.air));
      if (p.kind === 'ARROW') {
        // the shaft shakes behind its point
        const beat = new Wave(t).sine(88);
        for (let i = 0; i < out.length; i++) out.data[i] *= 0.7 + 0.3 * beat.data[i];
      }
      return out;
    };
    across(stage, make, p.direction, top);
    if (p.kind === 'SWORD') {
      const blade = new Body(rng.fork(5), { material: 'metal', size: 0.02, damped: 0.2 });
      stage.add(blade.hit(rng, 0.3, 0.02, 0.9).high(3000).percuss(0.02, 1.1).loud(-11), top * 0.8);
    }
    return top;
  },
});

const wings = defineSound({
  id: 'sfx.wings',
  label: 'Wings',
  group: 'Whooshes',
  about: 'Wing beats: a bird that takes off, a large bird, a dragon.',
  words: 'flap bird fly feathers dragon bat pigeon take off',
  params: {
    size: share(0.35, '0 a sparrow … 0.4 a pigeon … 0.7 an eagle … 1 a dragon'),
    flaps: count(6, 200, 'How many beats'),
    pace: z
      .number()
      .min(0)
      .max(40)
      .default(0)
      .describe('Beats a second; 0: as the size has it (14 for a sparrow, 1 for a dragon)'),
  },
  channels: 2,
  seconds: (p) => p.flaps / (p.pace || ratio(14, 1, p.size)) + 0.2,
  level: (p) => -29 + 10 * p.size,
  make(stage, p, rng) {
    const pace = p.pace || ratio(14, 1, p.size);
    const beat = 1 / pace;
    for (let i = 0; i < p.flaps; i++) {
      const at = i * beat * (1 + rng.spread(0.01));
      const g = rng.range(0.75, 1) * (i === 0 ? 0.8 : 1);
      const down = Math.min(0.62, beat * 0.62);
      const push = new Wave(down)
        .pink(rng)
        .sweep(
          curve(new Wave(down).length, [
            [0, ratio(500, 110, p.size)],
            [down * 0.45, ratio(1500, 420, p.size)],
            [down, ratio(400, 90, p.size)],
          ]),
          0.8,
        )
        .shape(
          [
            [0, 0],
            [down * 0.42, 1],
            [down, 0],
          ],
          2,
        );
      const feathers = new Wave(down)
        .white(rng)
        .high(ratio(3500, 1400, p.size))
        .low(9000);
      const comb = drift(feathers.length, rng, 60);
      for (let k = 0; k < feathers.length; k++) feathers.data[k] *= 0.4 + 0.6 * Math.abs(comb[k]);
      feathers.shape(
        [
          [0, 0],
          [down * 0.55, 1],
          [down, 0],
        ],
        2.4,
      );
      stage.wide((side) => (side ? push.copy().gain(0.92) : push).copy().loud(0), at, g);
      stage.wide((side) => (side ? feathers.copy().gain(0.9) : feathers).copy().loud(-9), at, g);
      if (p.size > 0.45)
        stage.add(
          thud(rng, ratio(150, 48, p.size), 0.1 + 0.12 * p.size, 0.2).loud(lerp(-14, 0, p.size)),
          at + down * 0.36,
          g,
        );
      const up = beat * 0.3;
      stage.add(
        new Wave(up)
          .pink(rng)
          .band(ratio(1300, 330, p.size), 0.8)
          .shape(
            [
              [0, 0],
              [up * 0.5, 1],
              [up, 0],
            ],
            2,
          )
          .loud(-13),
        at + down * 1.05,
        g,
      );
    }
  },
});

export const AIR_SOUNDS: readonly SoundGenerator[] = [whoosh, swish, wings];

/** Air that swells and is gone: for spells, vehicles and other sounds that carry a whoosh inside. */
export function gust(rng: Rng, length: number, low: number, high: number, peak: number, q = 0.9): Wave {
  const top = length * peak;
  return new Wave(length)
    .pink(rng)
    .sweep(
      curve(
        new Wave(length).length,
        [
          [0, low],
          [top, high],
          [length, low],
        ],
        'smooth',
      ),
      q,
    )
    .shape(
      [
        [0, 0],
        [top, 1],
        [length, 0],
      ],
      1.8,
    );
}
