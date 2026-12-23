import { afterEach, describe, expect, it, vi } from 'vitest';
import { SceneDoc, createFilmMixer, createOperatorRegistry } from '@3d-editor/core';
import { filmKey } from '../src/playback/keys';
import { SoundPlayer, type SoundProgram } from '../src/playback/sound-player';
import { pageSoundWorker } from '../src/playback/sound-thread';
import { transportOf, type Transport } from '../src/playback/transport';
import { shotPin } from '../src/viewport/follow-shots';
import { filmSession } from './film-session';

/* Playing the film with its sound (docs/film-interface.md, "How the film plays"). */

const RATE = 48_000;

/** An audio device whose clock the test moves; it keeps what is scheduled. */
class FakeAudio {
  currentTime = 5;
  state = 'running';
  outputLatency = 0;
  baseLatency = 0;
  destination = {};
  onstatechange: (() => void) | null = null;
  readonly played: { when: number; offset: number; rate: number; left: Float32Array; stopped?: number }[] =
    [];
  resume = vi.fn(async () => undefined);
  close = vi.fn(async () => undefined);
  createGain() {
    return { gain: { value: 1, setTargetAtTime: vi.fn() }, connect: vi.fn() };
  }
  createBuffer(_n: number, length: number) {
    const channels = [new Float32Array(length), new Float32Array(length)];
    return { channels, copyToChannel: (x: Float32Array, i: number) => channels[i].set(x) };
  }
  createBufferSource() {
    const { played } = this;
    const node = {
      buffer: null as { channels: Float32Array[] } | null,
      playbackRate: { value: 1 },
      onended: null,
      connect: vi.fn(),
      at: null as (typeof played)[number] | null,
      start(when = 0, offset = 0) {
        node.at = { when, offset, rate: node.playbackRate.value, left: node.buffer!.channels[0] };
        played.push(node.at);
      },
      stop(t: number) {
        if (node.at) node.at.stopped = t;
      },
    };
    return node;
  }
}

/** A ramp that says at every sample which film sample it is. */
const ramp = async (start: number, count: number) => {
  const left = Float32Array.from({ length: count }, (_, i) => start + i);
  return { left, right: left.slice() };
};
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const straight = (over: Partial<SoundProgram> = {}): SoundProgram => ({
  fps: 24,
  speed: 1,
  direction: 1,
  at: (p) => ({ film: 10 + p, frames: 1000 }),
  ...over,
});

afterEach(() => vi.useRealTimers());

describe('the sound player', () => {
  const player = (audio: FakeAudio, now: () => number, mix = ramp) =>
    new SoundPlayer(mix, { context: () => audio as unknown as AudioContext, now });

  it('schedules blocks without a gap about a second ahead, and lets the device lead', async () => {
    vi.useFakeTimers();
    const audio = new FakeAudio();
    const p = player(audio, () => 0);
    p.start(straight());
    await settle();
    vi.advanceTimersByTime(100);
    await settle();
    const { played } = audio;
    expect(played.length).toBeGreaterThanOrEqual(4);
    // film frame 10 is sample 20000; the sound that is heard now belongs to the frame shown now
    const first = played[0];
    const at = (when: number, sample: number) => when - (sample - first.left[0]) / RATE;
    for (const b of played) expect(at(b.when, b.left[0])).toBeCloseTo(first.when, 4);
    for (let i = 1; i < played.length; i++)
      expect(played[i].left[0]).toBe(played[i - 1].left[0] + played[i - 1].left.length);
    audio.currentTime += 0.5;
    const heard = first.left[0] + (audio.currentTime - first.when) * RATE;
    expect(10 + p.position()).toBeCloseTo(heard / 2000, 2);
    p.stop();
    expect(played.every((b) => b.stopped !== undefined)).toBe(true);
  });

  it('runs by the clock of the page until the browser lets it sound, then goes on without a jump', async () => {
    vi.useFakeTimers();
    let now = 1000;
    const audio = new FakeAudio();
    audio.state = 'suspended';
    const p = player(audio, () => now);
    p.start(straight());
    expect(p.blocked.value).toBe(true);
    now += 2000;
    expect(p.position()).toBeCloseTo(48);
    audio.state = 'running';
    audio.onstatechange!();
    expect(p.blocked.value).toBe(false);
    expect(p.position()).toBeCloseTo(48);
    vi.advanceTimersByTime(100);
    await settle();
    expect(p.position()).toBeCloseTo(48);
    // what is made now is of the frames to come, not of those that went by unheard
    expect(audio.played[0].left[0]).toBeGreaterThanOrEqual((10 + 48) * 2000);
    p.stop();
  });

  it('jumps in the sound exactly where the film goes round, and turns it round backwards', async () => {
    vi.useFakeTimers();
    const audio = new FakeAudio();
    const p = player(audio, () => 0);
    p.start(straight({ at: (x) => ({ film: 100 + (x % 5), frames: 5 - (x % 5) }) }));
    await settle();
    const [a, b] = audio.played;
    expect([a.left[0], a.left.length]).toEqual([200_000, 10_000]);
    expect(b.left[0]).toBe(200_000);
    expect(b.when - a.when).toBeCloseTo(5 / 24, 5);
    p.stop();
    audio.played.length = 0;
    p.start(straight({ direction: -1, speed: 2, at: (x) => ({ film: 50 - x, frames: 50 - x }) }));
    await settle();
    const back = audio.played[0];
    expect(back.rate).toBe(2);
    expect(back.left[0]).toBe(100_000 - 1);
    expect(back.left[1]).toBe(100_000 - 2);
    p.stop();
  });

  it('plays short grains while the film is scrubbed, the last place wins', async () => {
    vi.useFakeTimers();
    const audio = new FakeAudio();
    const asked: number[] = [];
    const p = player(
      audio,
      () => 0,
      (start, n) => (asked.push(start), ramp(start, n)),
    );
    p.scrub(3, 24);
    p.scrub(4, 24);
    p.scrub(9, 24);
    await settle();
    await vi.advanceTimersByTimeAsync(200);
    expect(asked).toEqual([6000, 18_000]);
    expect(audio.played).toHaveLength(2);
  });
});

/** Three shots of 24 frames: A at 1, B at 101, C at 49 of the scene. */
function film() {
  const doc = SceneDoc.create();
  doc.updateScene({ fps: 24, frame_start: 1, frame_end: 130 });
  const s = filmSession(doc);
  const registry = createOperatorRegistry();
  const run = (id: string, params: object) => {
    const ctx = { doc, state: s.state, origin: doc.origin, source: 'ui', report: () => undefined };
    const r = registry.run(ctx as never, id, params as Record<string, unknown>);
    if (!r.ok) throw new Error(JSON.stringify(r));
  };
  for (const [name, at] of [
    ['A', 1],
    ['B', 101],
    ['C', 49],
  ] as const)
    run('desk.shot_add', { name, frame_start: at, frame_end: at + 23 });
  return { doc, s, run };
}

function playing(more: { sound?: boolean } = {}) {
  const f = film();
  if (more.sound) f.run('sound.place', { generator: 'sfx.bell', frame: 24 });
  let now = 0;
  let due: ((t: number) => void) | null = null;
  const audio = new FakeAudio();
  const t: Transport = transportOf(f.s, {
    worker: pageSoundWorker,
    context: () => audio as unknown as AudioContext,
    now: () => now,
    frame: (cb) => ((due = cb), 1),
    cancel: () => (due = null),
  });
  /** Lets `seconds` pass on both clocks. */
  const wait = (seconds: number) => {
    now += seconds * 1000;
    audio.currentTime += seconds;
    const cb = due;
    due = null;
    cb?.(now);
  };
  return { ...f, t, audio, wait };
}

describe('the transport', () => {
  it('shows the film through its shots: the scene frame, the shot, its picture', () => {
    const { t, s } = playing();
    s.view.filmView.value = true;
    expect(s.view.filmPicture.value).toMatchObject({ frame: 0, view: { sceneFrame: 1 } });
    t.seek(30);
    expect([t.frame.value, s.state.frame]).toEqual([30, 107]);
    expect(shotPin(s.view).value).toBe(t.film.shots[1].shot.id);
    expect(s.view.cameraView.value).toBe(true);
    t.toCut(1);
    expect(t.frame.value).toBe(48);
    t.toCut(-1);
    t.toCut(-1);
    expect(t.frame.value).toBe(0);
    // someone moves the scene's frame: the film goes there; to a frame it does not have: the scene is seen
    s.state.frame = 52;
    expect(t.frame.value).toBe(51);
    s.state.frame = 40;
    expect(s.view.filmPicture.value).toBeNull();
    s.state.frame = 101;
    expect(s.view.filmPicture.value?.frame).toBe(24);
    // turning the view leaves the film
    s.view.cameraView.value = false;
    expect(s.view.filmView.value).toBe(false);
    expect(s.view.filmPicture.value).toBeNull();
    t.dispose();
  });

  it('plays to the end and stops there, dropping frames when it is late', () => {
    const { t, s, wait } = playing();
    t.play();
    expect([s.view.filmView.value, s.view.filmPlaying.value]).toEqual([true, true]);
    wait(0.5);
    expect(t.frame.value).toBe(12);
    wait(1);
    expect([t.frame.value, s.state.frame]).toEqual([36, 113]);
    wait(9);
    expect([t.frame.value, s.view.filmPlaying.value]).toEqual([71, false]);
    // from the end it starts anew
    t.toggle();
    expect(t.frame.value).toBe(0);
    t.dispose();
  });

  it('goes round in a range, and backwards and faster with J and L', () => {
    const { t, wait } = playing();
    t.range.value = [10, 20];
    t.loop.value = true;
    t.seek(12);
    t.play();
    wait(0.5);
    expect(t.frame.value).toBe(14);
    t.pause();
    t.range.value = null;
    t.loop.value = false;
    t.seek(40);
    const key = (k: string) => filmKey(t, { key: k, shiftKey: false });
    key('l');
    key('l');
    expect(t.speed.value).toBe(2);
    wait(0.25);
    expect(t.frame.value).toBe(52);
    key('j');
    expect(t.speed.value).toBe(1);
    key('j');
    expect(t.speed.value).toBe(-1);
    wait(0.5);
    expect(t.frame.value).toBe(40);
    key('k');
    expect(t.playing.value).toBe(false);
    expect(key('q')).toBe(false);
    key('ArrowRight');
    expect(t.frame.value).toBe(41);
    t.dispose();
  });

  it('plays what is exported: the blocks are those of the mix', async () => {
    const { t, doc, audio } = playing({ sound: true });
    t.seek(20);
    t.play();
    await vi.waitFor(() => expect(audio.played.length).toBeGreaterThanOrEqual(2), 10_000);
    const mixer = createFilmMixer(doc);
    await mixer.prepare({ measure: false });
    const whole = mixer.mixBlock(0, 40 * 2000)[0];
    const first = audio.played[0].left;
    // where the block lies in the film: by its place in the whole mix
    const start = 20 * 2000;
    let off = -1;
    for (let k = start; k < start + 6000 && off < 0; k += 1) {
      let same = true;
      for (let i = 0; i < first.length && same; i += 37) same = Math.abs(whole[k + i] - first[i]) < 1e-5;
      if (same) off = k;
    }
    expect(off).toBe(start);
    t.dispose();
  }, 30_000);

  it('gives the timeline of the scene the sound of the shot that shows the frame', async () => {
    const { t, s, audio, wait } = playing({ sound: true });
    s.state.frame = 101;
    s.view.playing.value = true;
    await vi.waitFor(() => expect(audio.played.length).toBeGreaterThan(0), 10_000);
    const clock = s.view.playClock!;
    wait(0.1);
    const a = clock(0);
    wait(1);
    expect(clock(0) - a).toBeCloseTo(1000, 0);
    s.view.playing.value = false;
    expect(s.view.playClock).toBeNull();
    expect(t.player.playing).toBe(false);
    t.dispose();
  }, 30_000);

  it('makes waveforms once for each sound', async () => {
    const { t, doc } = playing({ sound: true });
    const id = doc.listSounds()[0].id;
    expect(t.peaks(id)).toBeNull();
    await vi.waitFor(() => expect(t.peaksRevision.value).toBe(1), 10_000);
    const p = t.peaks(id)!;
    expect(p.top.length).toBe(Math.ceil(doc.getSound(id)!.duration * p.rate));
    expect(Math.max(...p.top)).toBeGreaterThan(60);
    expect(p.body.every((v, i) => v <= p.top[i])).toBe(true);
    t.dispose();
  }, 30_000);
});
