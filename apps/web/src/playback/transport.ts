import { batch, effect, signal, untracked, type Signal } from '@preact/signals';
import {
  filmSample,
  type FilmFinding,
  type SoundBus,
  filmFrameOfScene,
  filmPictureAt,
  type FilmShot,
  type FilmTimeline,
  type FilmView,
  type MixMeasurement,
  type PcmSound,
  type SoundRecipe,
} from '@3d-editor/core';
import { readStorage, writeStorage } from '../app/safe-storage';
import type { ProjectSession } from '../project/session';
import { filmRevisionOf } from '../project/revisions';
import { shotCovers, shotPin } from '../viewport/follow-shots';
import { stopSequence } from '../ui/director/playback';
import { cutOf } from './film';
import { decodeSoundFile, SoundPlayer, type SoundPlayerOptions, type SoundProgram } from './sound-player';
import { SoundThread, type SoundWorkerFactory } from './sound-thread';
import { METER_STEP, type MixBlock, type Peaks } from './protocol';

/*
 * The film's transport (docs/film-interface.md, "Playing the film"): the film frame shown, playing it at
 * speeds and in loops, and its sound; and the film's sound to the timeline of the scene when that plays.
 * One for each open project. While the viewport shows the film (`view.filmView`), the scene's current
 * frame follows the film, and the film follows whoever else moves the scene's frame.
 */

const VOLUME_KEY = '3d-editor:film-volume';
/** Columns a second of the waveforms. */
export const PEAK_RATE = 60;
/** Mixed blocks whose levels are kept for the meters. */
const METERS_KEPT = 48;
/** Quiet time after an edit before the film's loudness is measured again. */
const MEASURE_AFTER_MS = 700;
/** Speeds J and L go through. */
const SHUTTLE = [1, 2, 4, 8];

type Session = Pick<ProjectSession, 'doc' | 'state' | 'view' | 'revision'> &
  Partial<Pick<ProjectSession, 'filmRevision' | 'sceneRevision'>>;

export interface TransportOptions extends SoundPlayerOptions {
  worker?: SoundWorkerFactory;
  /** Asks for the next animation frame. */
  frame?: (cb: (now: number) => void) => number;
  cancel?: (id: number) => void;
}

interface FilmRun {
  from: number;
  direction: 1 | -1;
  /** Where it plays round, or to: film frames, the end left out. */
  range: readonly [number, number];
  loop: boolean;
}

export class Transport {
  /** The film frame shown (a whole one). */
  readonly frame: Signal<number> = signal(0);
  readonly playing: Signal<boolean>;
  /** −8 … 8: how fast it plays, backwards when negative. */
  readonly speed = signal(1);
  /** The range set with In and Out: film frames, the end left out. */
  readonly range = signal<readonly [number, number] | null>(null);
  readonly loop = signal(false);
  readonly volume = signal(1);
  readonly muted = signal(false);
  /** Goes up when a waveform came. */
  readonly peaksRevision = signal(0);
  /** What the mixer could not play. */
  readonly problems = signal<readonly string[]>([]);
  /** The loudness of the film as last measured. */
  readonly levels = signal<MixMeasurement['levels'] | null>(null);
  /** Buses this person listens to alone; none: to all. */
  readonly solo = signal<ReadonlySet<SoundBus>>(new Set());
  private readonly meters: { start: number; count: number; levels: MixBlock['levels'] }[] = [];
  /** Strips that are not heard while somebody speaks them into a microphone, by id: only for this listener. */
  readonly without = signal<readonly string[]>([]);
  readonly player: SoundPlayer;

  private readonly mixing: SoundThread;
  private readonly measuring: SoundThread;
  private run: FilmRun | null = null;
  private raf = 0;
  private looking = false;
  /** The scene frame this transport set last. */
  private set = NaN;
  /** The timeline of the scene as it plays with the film's sound. */
  private scene: { from: number; clock: number } | null = null;
  private measureTimer: ReturnType<typeof setTimeout> | null = null;
  private measured = -1;
  private readonly peakCache = new Map<string, Peaks | null | 'asked'>();
  private readonly disposers: (() => void)[] = [];
  private readonly now: () => number;
  private readonly nextFrame: (cb: (now: number) => void) => number;
  private readonly cancelFrame: (id: number) => void;

  constructor(
    readonly s: Session,
    opts: TransportOptions = {},
  ) {
    this.playing = s.view.filmPlaying;
    this.now = opts.now ?? (() => performance.now());
    this.nextFrame = opts.frame ?? ((cb) => requestAnimationFrame(cb));
    this.cancelFrame = opts.cancel ?? ((id) => cancelAnimationFrame(id));
    const decode = (bytes: Uint8Array) => decodeSoundFile(bytes);
    this.mixing = new SoundThread('film-sound', decode, opts.worker);
    this.measuring = new SoundThread('film-levels', decode, opts.worker);
    this.player = new SoundPlayer((start, count) => this.mix(start, count), opts);
    const v = Number(readStorage(VOLUME_KEY) ?? 1);
    if (v >= 0 && v <= 1) this.volume.value = v;
    this.follow();
  }

  get cut() {
    return cutOf(this.s);
  }

  get film(): FilmTimeline {
    return this.cut.peek().film;
  }

  private revision(): number {
    return filmRevisionOf(this.s).peek();
  }

  private async mix(start: number, count: number): Promise<MixBlock> {
    this.mixing.send(this.s.doc, this.revision());
    const solo = this.solo.peek();
    const b = await this.mixing.ask<MixBlock & { problems: string[] }>({
      type: 'mix',
      start,
      count,
      ...(solo.size ? { buses: [...solo] } : {}),
      ...(this.without.peek().length ? { without: [...this.without.peek()] } : {}),
    });
    this.meters.push({ start, levels: b.levels, count });
    if (this.meters.length > METERS_KEPT) this.meters.shift();
    if (b.problems.join() !== this.problems.peek().join()) this.problems.value = b.problems;
    return b;
  }

  // ---------------------------------------------------------------- what follows what

  private follow(): void {
    const { s } = this;
    const v = s.view;
    this.disposers.push(
      effect(() => {
        const gain = this.muted.value ? 0 : this.volume.value;
        this.player.setVolume(gain);
        writeStorage(VOLUME_KEY, String(this.volume.value));
      }),
      effect(() => {
        void this.solo.value;
        if (this.player.playing) this.player.renew();
      }),
      // the film was changed: the same frame of it, and the sound from now on
      effect(() => {
        const { film, sounds } = this.cut.value;
        untracked(() => {
          if (this.frame.peek() >= film.length) this.frame.value = Math.max(0, film.length - 1);
          if (v.filmView.peek()) this.show(this.frame.peek());
          if (this.player.playing) this.player.renew();
          if (sounds) this.measureSoon();
        });
      }),
      effect(() => {
        const on = v.filmView.value;
        untracked(() => (on ? this.enter() : this.leave()));
      }),
      // looking round with the mouse leaves the camera, and so the film
      effect(() => {
        if (!v.cameraView.value && v.filmView.peek()) v.filmView.value = false;
      }),
      // someone else moved the scene's frame
      effect(() => {
        const at = s.state.$frame.value;
        untracked(() => this.sceneMoved(at));
      }),
      effect(() => {
        const on = v.playing.value;
        untracked(() => (on ? this.startScene() : this.stopScene()));
      }),
    );
    if (typeof document !== 'undefined') {
      const hidden = () => {
        if (!document.hidden) return;
        this.pause();
        if (this.scene) v.playing.value = false;
      };
      const allow = () => this.player.allow();
      document.addEventListener('visibilitychange', hidden);
      window.addEventListener('pointerdown', allow, true);
      window.addEventListener('keydown', allow, true);
      this.disposers.push(() => {
        document.removeEventListener('visibilitychange', hidden);
        window.removeEventListener('pointerdown', allow, true);
        window.removeEventListener('keydown', allow, true);
      });
    }
  }

  private enter(): void {
    const { film } = this;
    if (!film.shots.length) {
      this.s.view.filmPicture.value = null;
      return;
    }
    const kept = filmPictureAt(film, this.frame.peek())?.view;
    // where the person was: the film frame that shows the scene's frame
    if (!kept || Math.round(kept.sceneFrame) !== this.s.state.frame)
      this.frame.value =
        this.frameOfScene(this.s.state.frame) ?? Math.min(this.frame.peek(), film.length - 1);
    this.show(this.frame.peek());
  }

  private leave(): void {
    this.pause();
    this.s.view.filmPicture.value = null;
    this.set = NaN;
  }

  /** The film frame that shows a scene frame: in the pinned shot, else in the first one with it. */
  frameOfScene(sceneFrame: number): number | null {
    const { film } = this;
    const pinned = film.shots.find((x) => x.shot.id === shotPin(this.s.view).peek());
    const at =
      pinned && shotCovers(pinned.shot, sceneFrame)
        ? filmFrameOfScene({ ...film, shots: [pinned] }, sceneFrame)
        : null;
    const f = at ?? filmFrameOfScene(film, sceneFrame);
    return f === null ? null : Math.round(f);
  }

  private sceneMoved(at: number): void {
    const { s } = this;
    if (s.view.filmView.peek() && at !== this.set && !s.view.filmHeld) {
      const f = this.frameOfScene(at);
      if (f === null) {
        // a frame the film does not have: the scene itself is shown
        this.pause();
        s.view.filmPicture.value = null;
      } else {
        this.frame.value = f;
        this.show(f);
        if (this.run) this.play({ from: f });
      }
    }
    // the timeline was moved while it plays: its sound goes on from there
    if (this.scene && this.player.playing) {
      const due = this.sceneFrameAt(this.player.position());
      const n = this.sceneRange()[1] - this.sceneRange()[0] + 1;
      const off = Math.abs(at - due) % n;
      if (Math.min(off, n - off) > this.fps() * 0.25) this.startScene();
    }
  }

  // ---------------------------------------------------------------- the picture

  private fps(): number {
    return this.film.fps;
  }

  /**
   * Shows a film frame: the scene, its shot and the pictures over it. While one looks round in the scene only that
   * goes along: its frame, and the places of the shot.
   */
  private show(frame: number): void {
    const { s, film } = this;
    if (!film.length) {
      s.view.filmPicture.value = null;
      return;
    }
    const f = Math.min(film.length - 1, Math.max(0, Math.floor(frame)));
    const picture = filmPictureAt(film, f);
    batch(() => {
      this.frame.value = f;
      const shown = s.view.filmView.peek();
      const view = picture?.view ?? picture?.mix?.to ?? null;
      if (view) {
        shotPin(s.view).value = view.shot.shot.id;
        this.set = Math.round(view.sceneFrame);
        if (shown) {
          s.view.followShots.value = true;
          s.view.cameraView.value = true;
        }
        if (s.state.frame !== this.set) s.state.frame = this.set;
      }
      if (shown) s.view.filmPicture.value = picture && { ...picture, frame: f };
    });
  }

  /** Shows a frame of a shot that is being trimmed, without moving the film; null: the film again. */
  look(view: FilmView | null): void {
    const { filmPicture, filmView } = this.s.view;
    if (!filmView.peek() || !filmPicture.peek()) return;
    if (view) filmPicture.value = { frame: this.frame.peek(), view, mix: null, edge: true };
    else if (this.looking) this.show(this.frame.peek());
    this.looking = !!view;
  }

  /** Lets a sound be heard by itself: one of the generators, before it is laid into the film. */
  async listen(recipe: SoundRecipe): Promise<number> {
    this.pause();
    const p = await this.measuring.ask<PcmSound>({ type: 'sound', recipe });
    this.player.playOnce(p.channels, p.rate);
    return p.channels[0].length / p.rate;
  }

  /** The levels (highest samples, 1: full scale) at a film frame, as far as it was mixed for playing. */
  levelsAt(frame: number): MixBlock['levels'] | null {
    const at = filmSample(frame, this.fps());
    for (let i = this.meters.length - 1; i >= 0; i--) {
      const m = this.meters[i];
      if (at < m.start || at >= m.start + m.count) continue;
      const k = Math.floor((at - m.start) / METER_STEP);
      return Object.fromEntries(Object.entries(m.levels).map(([bus, v]) => [bus, v.subarray(k, k + 1)]));
    }
    return null;
  }

  /** What is heard to be wrong in the whole film (core `listenFilm`); null when it changed meanwhile. */
  listenThrough(): Promise<FilmFinding[] | null> {
    this.measuring.send(this.s.doc, this.revision());
    return this.measuring.ask<FilmFinding[] | null>({ type: 'listen' });
  }

  /** Moves to a film frame; playing goes on from there. */
  seek(frame: number): void {
    const f = Math.min(Math.max(0, this.film.length - 1), Math.max(0, Math.round(frame)));
    this.show(f);
    if (this.run) this.play({ from: f });
  }

  /** Moves by hand over the ruler: the frame with a short piece of its sound. */
  scrub(frame: number): void {
    const before = this.frame.peek();
    this.seek(frame);
    if (!this.run && this.frame.peek() !== before && this.cut.peek().sounds)
      this.player.scrub(this.frame.peek(), this.fps());
  }

  /** The start of the shot before or after the frame. */
  toCut(direction: 1 | -1): void {
    const at = this.frame.peek();
    const starts = [...this.film.shots.map((x) => x.start), Math.max(0, this.film.length - 1)];
    const to = direction > 0 ? starts.find((x) => x > at) : starts.filter((x) => x < at).pop();
    this.seek(to ?? (direction > 0 ? this.film.length - 1 : 0));
  }

  shotNow(): FilmShot | null {
    const frame = this.frame.peek();
    return (
      filmPictureAt(this.film, frame)?.view?.shot ??
      // (in the middle of a dip nothing of a shot is seen, and one is there)
      this.film.shots.find((x) => frame >= x.start && frame < x.start + x.length) ??
      null
    );
  }

  // ---------------------------------------------------------------- playing the film

  /** Plays the film from a frame on, at `speed` (negative: backwards). */
  play(o: { from?: number; speed?: number } = {}): void {
    const { film, s } = this;
    if (!film.length) return;
    // (showing the film can move it to the scene's frame)
    let from = o.from ?? this.frame.peek();
    stopSequence();
    s.view.playing.value = false;
    if (!s.view.filmView.peek()) s.view.filmView.value = true;
    const speed = o.speed ?? this.speed.peek();
    const direction = speed < 0 ? -1 : 1;
    const loop = this.loop.peek();
    const r = this.range.peek();
    const whole = [0, film.length] as const;
    const range =
      r && r[1] > r[0] && r[0] < film.length ? ([r[0], Math.min(film.length, r[1])] as const) : whole;
    const inside = from >= range[0] && from < range[1];
    // from the end, or from outside the range: from its beginning
    if (loop || r ? !inside : false) from = direction > 0 ? range[0] : range[1] - 1;
    if (o.from === undefined && !loop) {
      if (direction > 0 && from >= range[1] - 1) from = range[0];
      if (direction < 0 && from <= range[0]) from = range[1] - 1;
    }
    this.speed.value = speed;
    this.run = { from, direction, range, loop };
    this.player.start(this.program(this.run, Math.abs(speed)), this.cut.peek().sounds, this.now());
    this.playing.value = true;
    this.show(from);
    if (this.raf) this.cancelFrame(this.raf);
    this.raf = this.nextFrame(this.tick);
  }

  private program(run: FilmRun, speed: number): SoundProgram {
    const { from, direction, range, loop } = run;
    const n = range[1] - range[0];
    return {
      fps: this.fps(),
      speed,
      direction,
      at(p) {
        // backwards a frame is left at its beginning, so the first one is played from its end
        const edge = direction > 0 ? from : from + 1;
        const left = direction > 0 ? range[1] - edge : edge - range[0];
        if (p < left) return { film: edge + direction * p, frames: left - p };
        if (!loop) return null;
        const q = (p - left) % n;
        return { film: direction > 0 ? range[0] + q : range[1] - q, frames: n - q };
      },
    };
  }

  private readonly tick = (now: number): void => {
    this.raf = 0;
    const { run } = this;
    if (!run) return;
    const p = this.player.position(Math.max(now, 0));
    const [a, b] = run.range;
    let f = run.from + run.direction * Math.floor(p + 1e-6);
    if (f >= b || f < a) {
      if (!run.loop) {
        this.pause();
        this.show(run.direction > 0 ? b - 1 : a);
        return;
      }
      const n = b - a;
      f = a + ((((f - a) % n) + n) % n);
    }
    if (f !== this.frame.peek()) this.show(f);
    this.raf = this.nextFrame(this.tick);
  };

  pause(): void {
    if (this.raf) this.cancelFrame(this.raf);
    this.raf = 0;
    if (!this.run) return;
    this.run = null;
    this.player.stop();
    this.playing.value = false;
  }

  toggle(playing = !this.playing.peek()): void {
    if (!playing) this.pause();
    else if (!this.run) this.play({ speed: 1 });
  }

  /** J and L: plays backwards or forwards, faster with every press; the other way first slows down. */
  shuttle(direction: 1 | -1): void {
    const now = this.run ? this.speed.peek() : 0;
    const i = SHUTTLE.indexOf(Math.abs(now));
    if (!now) return this.play({ speed: direction });
    if (Math.sign(now) === direction)
      return this.play({
        from: this.frame.peek(),
        speed: direction * SHUTTLE[Math.min(SHUTTLE.length - 1, i + 1)],
      });
    this.play({ from: this.frame.peek(), speed: i > 0 ? -direction * SHUTTLE[i - 1] : direction });
  }

  // ---------------------------------------------------------------- the scene's timeline with sound

  private sceneRange(): readonly [number, number] {
    const [a, b] = this.cut.peek().range;
    return [a, Math.max(a, b)];
  }

  private sceneFrameAt(p: number): number {
    const [a, b] = this.sceneRange();
    const n = b - a + 1;
    const from = this.scene?.from ?? a;
    const f = Math.floor(from + p + 1e-6);
    return f > b ? a + ((f - a) % n) : f;
  }

  /** The timeline of the scene plays: with the film's sound where a shot shows the frame. */
  private startScene(): void {
    const { s } = this;
    this.stopScene();
    this.pause();
    if (!this.cut.peek().sounds || !this.film.shots.length) return;
    const from = s.state.frame;
    this.scene = { from, clock: this.now() };
    const pin = shotPin(s.view).peek();
    const [a, b] = this.sceneRange();
    const n = b - a + 1;
    const { shots } = this.film;
    this.player.start(
      {
        fps: this.fps(),
        speed: 1,
        direction: 1,
        at: (p) => {
          const f = from + p;
          const at = f >= b + 1 ? a + ((f - a) % n) : f;
          const here = shots.filter((x) => shotCovers(x.shot, at));
          const shot = here.find((x) => x.shot.id === pin) ?? here[0];
          const until = at >= a ? b + 1 : a;
          if (!shot) {
            const next = shots.map((x) => x.shot.frame_start).filter((x) => x > at);
            return { film: null, frames: Math.min(until, ...next) - at };
          }
          // a shot in slow or fast motion: its sound keeps the pace of the film, not of the scene
          return {
            film: shot.speed === 1 ? shot.start + at - shot.shot.frame_start : null,
            frames: Math.min(until, shot.shot.frame_end + 1) - at,
          };
        },
      },
      true,
      this.scene.clock,
    );
    const { clock } = this.scene;
    s.view.playClock = (now) => clock + (this.player.position(now) / this.fps()) * 1000;
  }

  private stopScene(): void {
    if (!this.scene) return;
    this.scene = null;
    this.s.view.playClock = null;
    this.player.stop();
  }

  // ---------------------------------------------------------------- loudness, waveforms

  private measureSoon(): void {
    if (this.measureTimer) clearTimeout(this.measureTimer);
    this.measureTimer = setTimeout(() => void this.measure(), MEASURE_AFTER_MS);
  }

  private async measure(): Promise<void> {
    this.measureTimer = null;
    const revision = this.revision();
    if (this.measured === revision) return;
    try {
      this.measuring.send(this.s.doc, revision);
      const m = await this.measuring.ask<MixMeasurement | null>({ type: 'measure' });
      if (!m || revision !== this.revision()) return;
      this.measured = revision;
      this.levels.value = m.levels;
      this.mixing.send(this.s.doc, revision);
      await this.mixing.ask({ type: 'levels', levels: m });
    } catch {
      /* it plays at the gain it has */
    }
  }

  /** The waveform of a sound: null while it is being made (`peaksRevision` goes up when it came). */
  peaks(sound: string): Peaks | null {
    const data = this.s.doc.getSound(sound);
    if (!data) return null;
    const key =
      data.source === 'RECIPE' && data.recipe
        ? JSON.stringify([data.recipe.generator, data.recipe.seed, data.recipe.params])
        : `${sound}:${data.duration}`;
    const hit = this.peakCache.get(key);
    if (hit !== undefined) return hit === 'asked' ? null : hit;
    this.peakCache.set(key, 'asked');
    this.measuring.send(this.s.doc, this.revision());
    this.measuring.ask<Peaks | null>({ type: 'peaks', wish: { sound, rate: PEAK_RATE } }).then(
      (p) => {
        this.peakCache.set(key, p);
        this.peaksRevision.value++;
      },
      () => this.peakCache.set(key, null),
    );
    return null;
  }

  dispose(): void {
    this.pause();
    this.stopScene();
    if (this.measureTimer) clearTimeout(this.measureTimer);
    for (const d of this.disposers) d();
    this.player.dispose();
    this.mixing.stop();
    this.measuring.stop();
    transports.delete(this.s);
  }
}

const transports = new WeakMap<Session, Transport>();

/** The transport of an open project; `attachTransport` lets it go. */
export function transportOf(s: Session, opts?: TransportOptions): Transport {
  let t = transports.get(s);
  if (!t) transports.set(s, (t = new Transport(s, opts)));
  return t;
}
