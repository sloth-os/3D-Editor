import { signal } from '@preact/signals';
import { SOUND_RATE, filmSample } from '@3d-editor/core';

/*
 * Plays the film's mix and says what time it is. The mix comes in blocks from a worker, about a second
 * ahead, and each block is scheduled at its exact sample; while it is heard, the audio device is the clock
 * and the picture follows it, dropping frames when it has to. Before the first block is there, without
 * sound, and where the browser does not let a page sound without a click, the page's own clock runs; the
 * change from one to the other never jumps.
 *
 * Positions `p` count the frames played since the start, whatever the direction and the speed.
 */

/** What is heard from a position on. */
export interface SoundSpan {
  /** The film frame at its beginning (null: nothing is heard). */
  film: number | null;
  /** Frames for which it goes on without a jump. */
  frames: number;
}

export interface SoundProgram {
  fps: number;
  /** Frames a second, as a factor of fps (> 0). */
  speed: number;
  /** −1: the film runs backwards. */
  direction: 1 | -1;
  /** What is heard from position `p`; null: it is over. */
  at(p: number): SoundSpan | null;
}

/** Gives the mix of film samples `start` … `start + count` (48 kHz). */
export type MixSource = (
  start: number,
  count: number,
) => Promise<{ left: Float32Array; right: Float32Array }>;

/** Seconds of sound made ahead, and in a block. */
const AHEAD = 1;
const BLOCK = 0.25;
/** Blocks asked for at a time. */
const IN_FLIGHT = 4;
/** Seconds a sound takes to stop, so that it does not click. */
const FADE = 0.006;
/** Milliseconds the picture waits at most for the first sound. */
const HOLD = 400;
/** Seconds between scheduling the first block and hearing it. */
const LEAD = 0.01;
/** Seconds of a grain while the film is scrubbed. */
const GRAIN = 0.09;

interface Run {
  program: SoundProgram;
  /** Page clock (ms) at position 0. */
  began: number;
  /**
   * Until when (page clock, ms) the picture waits for the first sound, so that nothing of a word at a cut
   * is lost; 0: it does not wait.
   */
  held: number;
  /** Once something is scheduled: the audio time at which position `p` is heard. */
  anchor: { time: number; p: number } | null;
  /** The next position to make, and the film sample there while a span goes on. */
  next: number;
  span: { end: number; film: number | null; sample: number } | null;
  /** Blocks asked for and not there yet. */
  waiting: number;
  over: boolean;
  gain: GainNode | null;
  sources: Set<AudioBufferSourceNode>;
}

export interface SoundPlayerOptions {
  context?: () => AudioContext | null;
  now?: () => number;
}

const newContext = (): AudioContext | null => {
  try {
    return typeof AudioContext === 'function'
      ? new AudioContext({ sampleRate: SOUND_RATE, latencyHint: 'interactive' })
      : null;
  } catch {
    return null;
  }
};

export class SoundPlayer {
  /** The browser wants a click or a key before the page may sound. */
  readonly blocked = signal(false);
  private ctx: AudioContext | null = null;
  private tried = false;
  private out: GainNode | null = null;
  private volume = 1;
  private run: Run | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private grain: { busy: boolean; wanted: number | null } = { busy: false, wanted: null };
  private readonly now: () => number;
  private readonly makeContext: () => AudioContext | null;

  constructor(
    private readonly mix: MixSource,
    opts: SoundPlayerOptions = {},
  ) {
    this.now = opts.now ?? (() => performance.now());
    this.makeContext = opts.context ?? newContext;
  }

  /** The context, made and woken; it runs once the browser allows it. */
  private wake(): AudioContext | null {
    if (!this.ctx && !this.tried) {
      this.tried = true;
      const ctx = (this.ctx = this.makeContext());
      if (ctx) {
        this.out = ctx.createGain();
        this.out.gain.value = this.volume;
        this.out.connect(ctx.destination);
        ctx.onstatechange = () => this.onState();
      }
    }
    const { ctx } = this;
    if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => undefined);
    return ctx;
  }

  private onState(): void {
    this.blocked.value = !!this.run && this.ctx?.state !== 'running';
  }

  /** A click or a key came: a film that plays without sound is heard from now on. */
  allow(): void {
    if (this.blocked.peek()) this.wake();
  }

  /** Volume, 0…1 (0: silent; the clock stays the audio device's). */
  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx && this.out) this.out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.01);
  }

  get playing(): boolean {
    return !!this.run;
  }

  /** The audio time of the sample that is heard now. */
  private heard(ctx: AudioContext): number {
    const late = ctx.outputLatency || ctx.baseLatency || 0;
    return ctx.currentTime - (late < 0.5 ? late : 0);
  }

  /** Starts a program at position 0; `sound` false: nothing of it is heard, only the clock runs. */
  start(program: SoundProgram, sound = true, began = this.now()): void {
    this.stop();
    const run: Run = {
      program,
      began,
      held: 0,
      anchor: null,
      next: 0,
      span: null,
      waiting: 0,
      over: !sound,
      gain: null,
      sources: new Set(),
    };
    this.run = run;
    if (!sound) return;
    const ctx = this.wake();
    if (!ctx) return;
    if (ctx.state === 'running') run.held = began + HOLD;
    this.onState();
    this.timer = setInterval(() => this.pump(), 100);
    this.pump();
  }

  /** Frames played since the start. */
  position(now = this.now()): number {
    const r = this.run;
    if (!r) return 0;
    const rate = r.program.fps * r.program.speed;
    if (r.anchor && this.ctx?.state === 'running')
      return Math.max(0, r.anchor.p + (this.heard(this.ctx) - r.anchor.time) * rate);
    if (r.held) {
      if (now < r.held) return 0;
      // no sound came: the picture goes on without it
      r.began = r.held;
      r.held = 0;
    }
    return Math.max(0, ((now - r.began) / 1000) * rate);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const r = this.run;
    this.run = null;
    this.blocked.value = false;
    if (r) this.silence(r);
  }

  /** Lets go of what is scheduled: after a change of the film it is made anew from the next moment on. */
  renew(): void {
    const r = this.run;
    if (!r || r.over || !this.ctx || !r.anchor) return;
    const p = this.position();
    const old = { ...r, sources: new Set(r.sources) };
    r.sources.clear();
    r.gain = null;
    r.next = p + 0.12 * r.program.fps * r.program.speed;
    r.span = null;
    // the old sound goes on until the new one is there
    const at = r.anchor.time + (r.next - r.anchor.p) / (r.program.fps * r.program.speed);
    this.silence(old, Math.max(0, at + this.late() - this.ctx.currentTime));
    this.run = { ...r };
    this.pump();
  }

  private late(): number {
    return this.ctx ? this.ctx.currentTime - this.heard(this.ctx) : 0;
  }

  private silence(r: Run, after = 0): void {
    const { ctx } = this;
    if (!ctx || !r.gain) return;
    const t = ctx.currentTime + after;
    r.gain.gain.setTargetAtTime(0, t, FADE / 3);
    for (const s of r.sources)
      try {
        s.stop(t + FADE * 2);
      } catch {
        /* it never began */
      }
  }

  /** Asks for the blocks that are due, and schedules them as they come. */
  private pump(): void {
    const r = this.run;
    const { ctx } = this;
    if (!r || !ctx || r.over) return;
    if (ctx.state !== 'running') {
      // the page's clock runs on: what is made now would be old by the time it may sound
      r.next = this.position();
      r.span = null;
      r.anchor = null;
      return;
    }
    if (!r.anchor && !r.held && r.waiting === 0)
      r.next = Math.max(r.next, this.position() + 0.02 * r.program.fps * r.program.speed);
    const { program } = r;
    const rate = program.fps * program.speed;
    // blocks that came too late are left out
    const now = this.position();
    if (r.next < now - 0.5 * rate) {
      r.next = now;
      r.span = null;
    }
    while (r.waiting < IN_FLIGHT && r.next < now + AHEAD * rate) {
      if (!r.span || r.next >= r.span.end - 1e-6) {
        const s = program.at(r.next);
        if (!s) {
          r.over = true;
          return;
        }
        r.span = {
          end: r.next + Math.max(1e-3, s.frames),
          film: s.film,
          sample: s.film === null ? 0 : filmSample(s.film, program.fps),
        };
      }
      const { span } = r;
      const p = r.next;
      const frames = Math.min(BLOCK * rate, span.end - p);
      r.next = p + frames;
      if (span.film === null) {
        // nothing to wait for
        if (r.held && p === 0) this.release(r);
        continue;
      }
      const count = Math.max(1, filmSample(p + frames, program.fps) - filmSample(p, program.fps));
      const start = program.direction > 0 ? span.sample : span.sample - count;
      span.sample += program.direction * count;
      r.waiting++;
      this.mix(start, count).then(
        (b) => {
          r.waiting--;
          if (this.run === r) this.schedule(r, p, b);
        },
        () => {
          r.waiting--;
        },
      );
    }
  }

  /** The picture starts now. */
  private release(r: Run): void {
    r.began = this.now();
    r.held = 0;
  }

  private schedule(r: Run, p: number, b: { left: Float32Array; right: Float32Array }): void {
    const { ctx } = this;
    if (!ctx || ctx.state !== 'running') return;
    const { program } = r;
    const rate = program.fps * program.speed;
    // (the clock's change from the page to the audio device: both say the same now)
    if (!r.anchor && r.held) {
      r.anchor = { p, time: this.heard(ctx) + LEAD };
      r.held = 0;
    }
    r.anchor ??= { p: this.position(), time: this.heard(ctx) };
    if (!r.gain) {
      r.gain = ctx.createGain();
      r.gain.connect(this.out!);
    }
    const when = r.anchor.time + (p - r.anchor.p) / rate + this.late();
    const length = b.left.length / SOUND_RATE / program.speed;
    const missed = ctx.currentTime + 0.003 - when;
    if (missed >= length) return;
    if (program.direction < 0) {
      b.left.reverse();
      b.right.reverse();
    }
    const buffer = ctx.createBuffer(2, b.left.length, SOUND_RATE);
    buffer.copyToChannel(b.left as Float32Array<ArrayBuffer>, 0);
    buffer.copyToChannel(b.right as Float32Array<ArrayBuffer>, 1);
    const s = ctx.createBufferSource();
    s.buffer = buffer;
    s.playbackRate.value = program.speed;
    s.connect(r.gain);
    s.onended = () => r.sources.delete(s);
    r.sources.add(s);
    if (missed > 0) s.start(0, missed * program.speed);
    else s.start(when);
  }

  private once: AudioBufferSourceNode | null = null;
  /** Plays a sound by itself, in place of the one that played so before; without channels: stops it. */
  playOnce(channels: readonly Float32Array[] = [], rate = SOUND_RATE): void {
    try {
      this.once?.stop();
    } catch {
      /* it is over */
    }
    this.once = null;
    const ctx = this.wake();
    if (!ctx || !channels.length || !channels[0].length) return;
    const buffer = ctx.createBuffer(channels.length, channels[0].length, rate);
    channels.forEach((c, i) => buffer.copyToChannel(c as Float32Array<ArrayBuffer>, i));
    const s = ctx.createBufferSource();
    s.buffer = buffer;
    s.connect(this.out!);
    s.start();
    this.once = s;
  }

  /** A short piece of the film at a frame, while it is scrubbed; the last place asked for wins. */
  scrub(film: number, fps: number): void {
    if (this.run || !this.volume || this.wake()?.state !== 'running') return;
    this.grain.wanted = filmSample(film, fps);
    if (!this.grain.busy) void this.playGrain();
  }

  private async playGrain(): Promise<void> {
    const { ctx, grain } = this;
    if (!ctx || grain.wanted === null) return;
    grain.busy = true;
    const at = grain.wanted;
    grain.wanted = null;
    try {
      const n = Math.round(GRAIN * SOUND_RATE);
      const b = await this.mix(at, n);
      if (this.run) return;
      const buffer = ctx.createBuffer(2, n, SOUND_RATE);
      const edge = n * 0.25;
      for (const [side, x] of [b.left, b.right].entries()) {
        for (let i = 0; i < edge; i++) {
          const g = Math.sin((Math.PI / 2) * (i / edge));
          x[i] *= g;
          x[n - 1 - i] *= g;
        }
        buffer.copyToChannel(x as Float32Array<ArrayBuffer>, side);
      }
      const s = ctx.createBufferSource();
      s.buffer = buffer;
      s.connect(this.out!);
      s.start();
      // the next one overlaps its end
      await new Promise((r) => setTimeout(r, GRAIN * 700));
    } catch {
      /* no sound for this place */
    } finally {
      grain.busy = false;
      if (grain.wanted !== null && !this.run) void this.playGrain();
    }
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}

/** Decodes a sound file at the mix's rate, as every browser can for the formats it plays. */
export async function decodeSoundFile(
  bytes: Uint8Array,
): Promise<{ rate: number; channels: Float32Array[] }> {
  if (typeof OfflineAudioContext !== 'function') throw new Error('this browser cannot decode sound files');
  const ctx = new OfflineAudioContext(2, 1, SOUND_RATE);
  const b = await ctx.decodeAudioData(bytes.slice().buffer);
  return {
    rate: b.sampleRate,
    channels: Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, i) => b.getChannelData(i).slice()),
  };
}
