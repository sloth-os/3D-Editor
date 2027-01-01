import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { defaultWorldSettings, skyEquirect, type WorldSettings } from '@3d-editor/core';
import type { WorkerLike } from '../src/playback/doc-thread';
import { CloudSkies, hasClouds } from '../src/viewport/cloud-sky';
import { halfOf, serveSky, skyPicture, type SkyAnswer, type SkyRequest } from '../src/viewport/sky-work';

const world = (clouds: Partial<NonNullable<WorldSettings['clouds']>> = {}): WorldSettings => ({
  ...defaultWorldSettings(),
  environment: 'SKY',
  clouds: { kind: 'FAIR', amount: 0.5, seed: 1, ...clouds },
});

/** A worker that waits to be told what it has drawn. */
class Hand implements WorkerLike<SkyAnswer> {
  onmessage: ((e: MessageEvent<SkyAnswer>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  readonly asked: SkyRequest[] = [];
  gone = false;
  postMessage(msg: unknown): void {
    this.asked.push(msg as SkyRequest);
  }
  terminate(): void {
    this.gone = true;
  }
  /** Answers picture `at` of a request with one grey. */
  give(r: SkyRequest, at: number): void {
    const wish = r.pictures[at];
    const data = new Uint16Array(wish.width * wish.height * 4).fill(halfOf(0.5));
    this.onmessage?.({ data: { id: r.id, at, picture: { ...wish, data } } } as MessageEvent<SkyAnswer>);
  }
}

function skies() {
  const made: { dispose: ReturnType<typeof vi.fn> }[] = [];
  const pmrem = {
    fromEquirectangular: () => {
      const t = { texture: new THREE.Texture(), dispose: vi.fn() };
      made.push(t);
      return t;
    },
  } as unknown as THREE.PMREMGenerator;
  const hand = new Hand();
  const ready = vi.fn();
  return { hand, ready, made, sky: new CloudSkies(pmrem, ready, () => hand) };
}

const width = (t: THREE.Texture) => (t.image as { width: number }).width;

afterEach(() => vi.useRealTimers());

describe('half floats', () => {
  it('are the nearest to a light, and come back as three.js reads them', () => {
    for (const v of [0, 1e-7, 3e-5, 6.2e-5, 0.1, 0.5, 1, 1.0009, 3.14159, 1000, 65504]) {
      const back = THREE.DataUtils.fromHalfFloat(halfOf(v));
      expect(Math.abs(back - v)).toBeLessThanOrEqual(Math.max(3e-8, v * 0.0005));
    }
    expect(halfOf(-2)).toBe(0);
    expect(halfOf(NaN)).toBe(0);
    expect(THREE.DataUtils.fromHalfFloat(halfOf(1e9))).toBe(65504);
  });
});

describe('the sky worker', () => {
  it('draws what the core draws, the nadir first', () => {
    const w = world({ kind: 'TOWERS', amount: 0.8 });
    const p = skyPicture(w, { width: 32, height: 16, sun: false });
    const core = skyEquirect(w, 32, 16, { sun: false });
    for (const [x, y] of [
      [3, 1],
      [20, 7],
      [9, 14],
    ])
      for (let k = 0; k < 3; k++)
        expect(THREE.DataUtils.fromHalfFloat(p.data[((15 - y) * 32 + x) * 4 + k])).toBeCloseTo(
          core[(y * 32 + x) * 3 + k],
          2,
        );
  });

  it('answers picture after picture, and leaves a sky when another is wanted', async () => {
    const answers: SkyAnswer[] = [];
    const serve = serveSky((a) => answers.push(a));
    const pictures = [
      { width: 32, height: 16, sun: false },
      { width: 64, height: 32, sun: true },
    ];
    serve({ id: 1, world: world(), pictures });
    await vi.waitFor(() => expect(answers.length).toBe(2));
    expect(answers.map((a) => ('at' in a ? [a.id, a.at, a.picture.width] : a))).toEqual([
      [1, 0, 32],
      [1, 1, 64],
    ]);
    answers.length = 0;
    serve({ id: 2, world: world({ seed: 2 }), pictures });
    serve({ id: 3, world: world({ seed: 3 }), pictures });
    await vi.waitFor(() => expect(answers.filter((a) => a.id === 3).length).toBe(2));
    // (the first picture of the one before may have been done already)
    expect(answers.filter((a) => a.id === 2).length).toBeLessThanOrEqual(1);
  });
});

describe('skies with clouds in the viewport', () => {
  it('come coarse at first, then sharp, and nothing is asked for twice', () => {
    const { hand, ready, sky } = skies();
    expect(hasClouds(world())).toBe(true);
    expect(hasClouds(world({ amount: 0 }))).toBe(false);
    expect(hasClouds(defaultWorldSettings())).toBe(false);
    expect(sky.look(world(), 'blue')).toBe(null);
    expect(sky.look(world(), 'blue')).toBe(null);
    expect(hand.asked.length).toBe(1);
    const r = hand.asked[0];
    expect(r.pictures.map((p) => [p.width, p.sun])).toEqual([
      [256, false],
      [512, true],
      [2048, true],
    ]);
    hand.give(r, 0);
    expect(sky.look(world(), 'blue')).toBe(null);
    hand.give(r, 1);
    expect(width(sky.look(world(), 'blue')!.background)).toBe(512);
    hand.give(r, 2);
    expect(width(sky.look(world(), 'blue')!.background)).toBe(2048);
    expect(ready).toHaveBeenCalledTimes(3);
    expect(hand.asked.length).toBe(1);
  });

  it('show the last sky of the same colours while another is drawn, and keep the last four', () => {
    const { hand, made, sky } = skies();
    const all = (r: SkyRequest) => r.pictures.forEach((_, at) => hand.give(r, at));
    sky.look(world(), 'blue');
    all(hand.asked[0]);
    const first = sky.look(world(), 'blue')!;
    // the amount is dragged: the old clouds stay until the new ones are there
    expect(sky.look(world({ amount: 0.6 }), 'blue')).toEqual(first);
    // a late answer to what nobody wants any more changes nothing
    const late = hand.asked[1];
    expect(sky.look(world({ amount: 0.7 }), 'blue')).toEqual(first);
    hand.give(late, 1);
    expect(sky.look(world({ amount: 0.7 }), 'blue')).toEqual(first);
    // under other colours they are not
    expect(sky.look(world(), 'night')).toBe(null);
    for (let seed = 2; seed < 7; seed++) {
      sky.look(world({ seed }), 'blue');
      all(hand.asked.at(-1)!);
    }
    expect(made.filter((m) => m.dispose.mock.calls.length === 0).length).toBe(4);
    sky.dispose();
    expect(hand.gone).toBe(true);
    expect(made.every((m) => m.dispose.mock.calls.length === 1)).toBe(true);
  });

  it('are drawn again when the wind has moved them by what one can see', () => {
    const { hand, sky } = skies();
    const at = (time: number, speed = 6) => world({ speed, time });
    sky.look(at(0), 'blue');
    hand.asked[0].pictures.forEach((_, i) => hand.give(hand.asked[0], i));
    sky.look(at(5), 'blue');
    expect(hand.asked.length).toBe(1);
    sky.look(at(8), 'blue');
    expect(hand.asked[1].pictures.map((p) => p.width)).toEqual([2048]);
    sky.look(at(9), 'blue');
    expect(hand.asked.length).toBe(2);
    // a jump in time is worth a coarse one first
    sky.look(at(60), 'blue');
    expect(hand.asked[2].pictures.map((p) => p.width)).toEqual([512, 2048]);
  });

  it('stay bare without a worker, and wait for the clouds of a final picture', () => {
    const { hand, sky } = skies();
    sky.look(world(), 'blue');
    hand.onerror?.({ preventDefault: () => undefined, message: 'no' } as unknown as ErrorEvent);
    expect(hand.gone).toBe(true);
    expect(sky.look(world(), 'blue')).toBe(null);
    expect(hand.asked.length).toBe(1);
  });
});
