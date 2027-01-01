import {
  SOUND_BUSES,
  type FilmMix,
  type SoundBus,
  type SoundData,
  type SoundRecipe,
  type SoundRoom,
  type StripData,
} from '../doc/film-types';
import type { SceneDoc } from '../doc/scene-doc';
import { fpsRational } from '../export/timing';
import { filmShotAt, filmStrips, filmTimeline, type FilmStrip, type FilmTimeline } from '../film/timeline';
import { LIMIT_AFTER, LIMIT_BEFORE, LIMIT_CELL, limitGains } from './dsp/limit';
import { findSoundGenerator, readSoundParams, recipeKey, renderRecipe } from './generators';
import {
  dbToGain,
  gainToDb,
  integratedLoudness,
  LoudnessMeter,
  PEAK_HISTORY,
  truePeakOf,
  type LoudnessReport,
} from './loudness';
import { loudestOf } from './dsp/level';
import { atMostStereo, SOUND_RATE, soundSamples, type PcmSound } from './pcm';
import { readAt } from './resample';
import { inSpace, spaceKey, spaceOf, tailSeconds, type SoundSpace } from './space';
import { isWav, readWav } from './wav';

/*
 * The mix: every sound strip of the edit at its place, on its bus, music and ambience lower while
 * somebody speaks, the whole at one loudness with its peaks held.
 *
 * Any stretch of the film can be asked for at any time (playback jumps, an export goes through it, a
 * test asks backwards): the film is made in chunks that begin at multiples of CHUNK samples, and a chunk
 * depends on the document alone. Levels are worked out at the borders of cells of 32 samples and run
 * straight in between.
 *
 * Loudness needs the whole film once: `prepare` mixes it, keeps one energy per 100 ms and one peak per
 * cell, and finds the gain at which the limited film has the loudness asked for. The limiter's level for
 * every cell follows from those peaks, so that it too is the same whatever is asked first.
 */

/** Samples made at a time, a whole number of the limiter's cells. */
const CHUNK = 4096;
const CELL = LIMIT_CELL;
/** Chunks kept, so that small blocks do not make the same chunk again and again. */
const KEPT = 6;
/** Samples of silence a source may be away from the place asked for before it is let go (20 s). */
const NEAR = 20 * SOUND_RATE;
/** How long a sound that is cut open or cut off takes to come and go, so that it does not click. */
const EDGE = 0.004 * SOUND_RATE;
/** The film is raised by at most this much (dB): a film of whispers and wind stays quiet. */
export const MOST_BOOST_DB = 8;
/** What the limiter's work may add to that gain, so that a loudness out of reach is not forced (dB). */
const MOST_PUSH_DB = 3;
/**
 * Kept free below the peak asked for: the filter of BS.1770 looks at four points a sample and reads
 * sharp peaks a few tenths of a dB too low, which a stricter meter would find.
 */
const PEAK_MARGIN = dbToGain(-0.5);

/** Seconds the music takes to go down before a word, to stay after it, and to come back. */
export const DUCK_TIMES = { down: 0.35, hold: 0.25, up: 0.9 } as const;
/** Share of FilmMix.duck_db each bus goes down by: a place that vanishes behind every word is noticed. */
export const DUCK_SHARE: Readonly<Record<SoundBus, number>> = {
  DIALOGUE: 0,
  MUSIC: 1,
  EFFECTS: 0,
  AMBIENCE: 0.5,
};

/** A line quieter than this in its loudest 0.4 s (LUFS) has the others go further down, by what it lacks. */
const SPOKEN_ALOUD = -18;
/** … but by no more than this (dB). */
const MOST_DEEPER_DB = 9;
/** One as quiet as this (LUFS) is no line but a silence. */
const SPOKEN_NOT = -50;

/** Reads a compressed sound file: the browser's or the server's work. */
export type SoundDecoder = (bytes: Uint8Array, mime: string) => Promise<PcmSound>;

export interface FilmMixerOptions {
  /** For files that are no WAV; without it they are left out and named in `problems`. */
  decode?: SoundDecoder;
  /** Only these buses (default: all that are not muted). They keep the level they have in the whole. */
  buses?: readonly SoundBus[];
  /** Strips that are left out, by id: the line somebody speaks into a microphone while the rest is heard. */
  without?: readonly string[];
  /** Makes the sound of a recipe (default: renderRecipe): a host that keeps made sounds gives one it has. */
  render?: (recipe: SoundRecipe) => PcmSound;
  /**
   * Keeps what recipes make, dry and in their rooms, beyond this mixer: gives the sound of `key` if it has it,
   * else the one `make` makes. Equal keys are equal samples, in this version of the generators.
   */
  keep?: (key: string, make: () => PcmSound) => PcmSound;
}

/** What measuring a film found: another mixer of the same document can go on with it. */
export interface MixMeasurement {
  levels: MixLevels;
  /** The limiter's level at the start of every cell. */
  limit: Float32Array | null;
}

export interface PrepareOptions {
  /**
   * False leaves loudness and limiter out: the film can be heard at once, at `gain_db`. The peaks are then
   * only bent below full scale.
   */
  measure?: boolean;
  /** The gain to use without measuring (dB), e.g. the one found before a small change. */
  gain_db?: number;
  /** Levels another mixer of the same document has measured (`measurement`): nothing is measured again. */
  measured?: MixMeasurement;
  onProgress?: (share: number) => void;
  /** Awaited every few seconds of film: lets a page or a server breathe. */
  pause?: () => Promise<void>;
}

/** What `prepare` found out. */
export interface MixLevels {
  /** Gain of the whole mix (dB). */
  gain_db: number;
  /** Loudness of the mix before the gain (LUFS). */
  before: number;
  /** The most the limiter takes away anywhere (dB ≥ 0). */
  limited_db: number;
}

/** A strip as the mixer plays it. */
interface Voice {
  strip: StripData;
  sound: SoundData;
  /** What it is heard through (null: nothing). */
  space: SoundSpace | null;
  /** First film sample, and the one after the last. */
  from: number;
  to: number;
  /** Samples of the source per film sample, and where it begins in the source. */
  step: number;
  begin: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  /** Whether it starts or stops in the middle of the sound. */
  openCut: boolean;
  endCut: boolean;
  /** Its envelope in film samples from its start, and where it is over the strip. */
  envelope: readonly (readonly [number, number])[];
  pans: readonly (readonly [number, number])[];
}

interface Chunk {
  /** Left and right of every bus, before gain and limiter. */
  buses: Record<SoundBus, [Float32Array, Float32Array] | null>;
}

/** Decoded files by their bytes: a project's bytes never change in place. */
const decodedFiles = new WeakMap<Uint8Array, PcmSound>();

/** First sample of a film frame (may be fractional or negative), exact at NTSC rates. */
export function filmSample(frame: number, fps: number): number {
  const { num, den } = fpsRational(fps);
  return Math.round((frame * SOUND_RATE * den) / num);
}

export class FilmMixer {
  /** The film as it was when the mixer was made; after a change of the document make another one. */
  readonly film: FilmTimeline;
  readonly mix: FilmMix;
  /** Samples of the whole film. */
  readonly length: number;
  /** What could not be played, in words. */
  readonly problems: string[] = [];
  /** What `prepare` found; null before it. */
  levels: MixLevels | null = null;

  private readonly strips: FilmStrip[];
  private readonly rooms: ReadonlyMap<string, SoundRoom | null>;
  private readonly sounds = new Map<string, { data: SoundData; bytes: Uint8Array | null }>();
  private readonly files = new Map<string, PcmSound>();
  private readonly sources = new Map<string, PcmSound>();
  /** Whether a sound was made since the last pause: that can take seconds. */
  private busy = false;
  private voices: Voice[] = [];
  /** Stretches of the film in which somebody speaks: [first sample, last sample, dB it is too quiet by]. */
  private spoken: [number, number, number][] = [];
  private readonly chunks = new Map<number, Chunk>();
  private readonly wanted: ReadonlySet<SoundBus>;
  /** The limiter's level at the start of every cell. */
  private limit: Float32Array | null = null;
  private gain = 1;

  constructor(
    doc: SceneDoc,
    private readonly opts: FilmMixerOptions = {},
  ) {
    this.film = filmTimeline(doc);
    this.mix = doc.getFilm().mix;
    this.length = Math.max(0, filmSample(this.film.length, this.film.fps));
    this.strips = filmStrips(doc, this.film).filter(
      (s) => s.strip.type === 'SOUND' && s.strip.sound && !opts.without?.includes(s.strip.id),
    );
    for (const { strip } of this.strips) {
      const id = strip.sound!;
      if (this.sounds.has(id)) continue;
      const data = doc.getSound(id);
      if (data) this.sounds.set(id, { data, bytes: data.source === 'FILE' ? doc.getSoundBytes(id) : null });
    }
    const { scenes } = doc.getFilm();
    this.rooms = new Map(this.film.shots.map((s) => [s.shot.id, scenes[s.film.scene]?.room ?? null]));
    this.wanted = new Set(opts.buses ?? SOUND_BUSES);
  }

  /** Loads the sounds, lays out the strips and finds the level of the whole. */
  async prepare(opts: PrepareOptions = {}): Promise<MixLevels> {
    await this.load();
    this.layOut();
    this.limit = null;
    this.gain = dbToGain(opts.gain_db ?? 0);
    this.levels = { gain_db: opts.gain_db ?? 0, before: -70, limited_db: 0 };
    if (opts.measured) this.use(opts.measured);
    else if (opts.measure !== false && this.voices.length) await this.measure(opts);
    opts.onProgress?.(1);
    return this.levels;
  }

  /** What `prepare` measured, for another mixer of the same document. */
  get measurement(): MixMeasurement | null {
    return this.levels && { levels: this.levels, limit: this.limit };
  }

  /** Takes over levels measured elsewhere for the same document; the film can already be playing. */
  use(m: MixMeasurement): void {
    this.levels = m.levels;
    this.limit = m.limit;
    this.gain = dbToGain(m.levels.gain_db);
  }

  private async load(): Promise<void> {
    this.problems.length = 0;
    for (const [id, { data, bytes }] of this.sounds) {
      if (data.source === 'RECIPE') {
        if (!data.recipe || !findSoundGenerator(data.recipe.generator))
          this.problems.push(
            `"${data.name}" has no generator this version knows (${data.recipe?.generator ?? 'none'})`,
          );
        continue;
      }
      if (this.files.has(id)) continue;
      if (!bytes?.length) {
        this.problems.push(`"${data.name}" has no file in the project`);
        continue;
      }
      try {
        let pcm = decodedFiles.get(bytes);
        if (!pcm) {
          if (isWav(bytes)) pcm = readWav(bytes);
          else if (this.opts.decode) pcm = atMostStereo(await this.opts.decode(bytes, data.mime));
          else {
            this.problems.push(`"${data.name}" is ${data.mime || 'a file'} that cannot be decoded here`);
            continue;
          }
          decodedFiles.set(bytes, pcm);
        }
        this.files.set(id, pcm);
      } catch (e) {
        this.problems.push(`"${data.name}" cannot be read: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  /** Files that were recorded too loud: the seconds of them that are flat at the top of the scale. */
  clipped(): { sound: string; name: string; seconds: number }[] {
    return [...this.files].flatMap(([id, pcm]) => {
      const flat = Math.max(...pcm.channels.map(flatSamples)) / pcm.rate;
      return flat > 0 ? [{ sound: id, name: this.sounds.get(id)!.data.name, seconds: flat }] : [];
    });
  }

  private known(data: SoundData): boolean {
    return data.source === 'RECIPE'
      ? !!data.recipe && !!findSoundGenerator(data.recipe.generator)
      : this.files.has(data.id);
  }

  /**
   * The samples of a sound, as it is heard in a space; those of recipes and of spaces are made when they are
   * first heard.
   */
  private source(data: SoundData, space: SoundSpace | null = null, loop = false): PcmSound {
    if (data.source === 'FILE' && !space) return this.files.get(data.id)!;
    const key = sourceKey(data, space, loop);
    let s = this.sources.get(key);
    if (!s) {
      const { recipe } = data;
      const make = () =>
        space ? inSpace(this.source(data), space, loop) : (this.opts.render ?? renderRecipe)(recipe!);
      s =
        recipe && this.opts.keep
          ? this.opts.keep(
              `${recipeKey(recipe)}${space ? ` ${spaceKey(space)}` : ''}${loop ? ' loop' : ''}`,
              make,
            )
          : make();
      this.sources.set(key, s);
      this.busy = true;
    }
    return s;
  }

  private layOut(): void {
    this.voices = [];
    this.spoken = [];
    this.chunks.clear();
    const fps = this.film.fps;
    for (const { strip, start, length } of this.strips) {
      const sound = this.sounds.get(strip.sound!)?.data;
      if (!sound || !this.known(sound)) continue;
      if (this.mix.mute.includes(strip.bus)) continue;
      const file = this.files.get(sound.id);
      const rate = file?.rate ?? SOUND_RATE;
      const speed = Math.max(0.01, strip.speed);
      // a recipe's length is known without making it
      const samples = file ? soundSamples(file) : Math.round(sound.duration * SOUND_RATE);
      const step = (rate * speed) / SOUND_RATE;
      const begin = step === 1 ? Math.round(strip.offset * rate) : strip.offset * rate;
      const from = filmSample(start, fps);
      const over = strip.loop ? Infinity : from + Math.max(0, Math.ceil((samples - begin) / step));
      const space = spaceOf(strip, this.roomAt(strip, start));
      const tail = strip.fade_out > 0 ? 0 : Math.round(tailSeconds(space) * rate) / step;
      const ends = over + tail;
      let asked = strip.frame_length > 0 ? filmSample(start + length, fps) : Infinity;
      // a strip as long as its sound does not cut off the room it sounds in
      if (tail && asked >= over - SOUND_RATE / fps) asked = Infinity;
      const to = Math.min(this.length, asked, ends);
      if (to <= Math.max(0, from)) continue;
      this.voices.push({
        strip,
        sound,
        space,
        from,
        to,
        step,
        begin,
        gain: dbToGain(strip.gain_db + this.mix.gain_db[strip.bus]),
        fadeIn: filmSample(Math.max(0, strip.fade_in), fps),
        fadeOut: filmSample(Math.max(0, strip.fade_out), fps),
        openCut: begin > 0 || from < 0,
        endCut: to < ends,
        envelope: strip.envelope.map(([f, db]) => [filmSample(f, fps), db] as const),
        pans: (strip.pan_curve ?? []).map(([f, pan]) => [filmSample(f, fps), pan] as const),
      });
      if (strip.bus === 'DIALOGUE') this.spoken.push(...this.wordsOf(this.voices[this.voices.length - 1]));
    }
    this.spoken.sort((a, b) => a[0] - b[0]);
    // the music does not come up between two words
    const joined: [number, number, number][] = [];
    const gap = (DUCK_TIMES.down + DUCK_TIMES.hold + DUCK_TIMES.up * 0.7) * SOUND_RATE;
    for (const [a, b, quiet] of this.spoken) {
      const last = joined[joined.length - 1];
      if (last && a - last[1] < gap) {
        last[1] = Math.max(last[1], b);
        last[2] = Math.max(last[2], quiet);
      } else joined.push([a, b, quiet]);
    }
    this.spoken = joined;
  }

  /** The room of the scene a strip is in: of its shot's, else of the shot it begins in. */
  private roomAt(strip: StripData, start: number): SoundRoom | null {
    const shot = strip.shot ?? filmShotAt(this.film, Math.max(0, Math.floor(start)))?.shot.id;
    return (shot && this.rooms.get(shot)) || null;
  }

  /** When a line is heard in the film: by its words, else by where the sound is loud. */
  private wordsOf(v: Voice): [number, number, number][] {
    const words = v.sound.speech?.words ?? [];
    const rate = this.files.get(v.sound.id)?.rate ?? SOUND_RATE;
    const place = (seconds: number) => v.from + (seconds * rate - v.begin) / v.step;
    const level = v.strip.gain_db + this.levelOf(v.sound);
    const quiet = level > SPOKEN_NOT ? Math.max(0, Math.min(MOST_DEEPER_DB, SPOKEN_ALOUD - level)) : 0;
    const spans = words.length
      ? words.map((w) => [w.start, w.end] as const)
      : loudSpans(this.source(v.sound));
    return spans
      .map(([a, b]): [number, number, number] => [
        Math.max(v.from, place(a)),
        Math.min(v.to, place(b)),
        quiet,
      ])
      .filter(([a, b]) => b > a);
  }

  /** How loud a line is at its loudest (LUFS). */
  private levelOf(sound: SoundData): number {
    const g = sound.recipe && findSoundGenerator(sound.recipe.generator);
    if (g) return g.level(readSoundParams(g, sound.recipe!.params));
    return loudestOf(this.source(sound).channels[0]);
  }

  /** How many dB a bus goes down at a film sample, for all that is said. */
  private duckAt(bus: SoundBus, sample: number): number {
    const share = DUCK_SHARE[bus];
    const usual = this.mix.duck_db * share;
    const list = this.spoken;
    let lo = 0;
    let hi = list.length;
    // the first stretch that ends after this moment, its coming back included
    const back = (DUCK_TIMES.hold + DUCK_TIMES.up) * SOUND_RATE;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid][1] + back <= sample) lo = mid + 1;
      else hi = mid;
    }
    let most = 0;
    const ease = (x: number) => x * x * (3 - 2 * x);
    for (let i = lo; i < list.length && i < lo + 2; i++) {
      const [a, b, quiet] = list[i];
      const before = (sample - (a - DUCK_TIMES.down * SOUND_RATE)) / (DUCK_TIMES.down * SOUND_RATE);
      const after = (b + back - sample) / (DUCK_TIMES.up * SOUND_RATE);
      const v = Math.min(1, before, after);
      if (v > 0) most = Math.max(most, ease(v) * (usual + quiet * Math.sqrt(share)));
    }
    return most;
  }

  /** Level of a strip at a film sample. */
  private levelAt(v: Voice, sample: number): number {
    const t = sample - v.from;
    const left = v.to - sample;
    let g = v.gain;
    if (v.envelope.length) g *= dbToGain(along(v.envelope, t));
    // the same power while one strip fades into another
    if (v.fadeIn > 0 && t < v.fadeIn) g *= Math.sin((Math.PI / 2) * Math.max(0, t / v.fadeIn));
    if (v.fadeOut > 0 && left < v.fadeOut) g *= Math.sin((Math.PI / 2) * Math.max(0, left / v.fadeOut));
    if (v.openCut && t < EDGE) g *= Math.max(0, t / EDGE);
    if (v.endCut && left < EDGE) g *= Math.max(0, left / EDGE);
    if (DUCK_SHARE[v.strip.bus] && this.mix.duck_db > 0 && this.spoken.length)
      g *= dbToGain(-this.duckAt(v.strip.bus, sample));
    return g;
  }

  /** Adds a strip to a chunk that starts at `at`. */
  private play(v: Voice, at: number, out: [Float32Array, Float32Array]): void {
    const a = Math.max(at, v.from, 0);
    const b = Math.min(at + CHUNK, v.to);
    if (b <= a) return;
    const src = this.source(v.sound, v.space, v.strip.loop).channels;
    const n = b - a;
    const pos = v.begin + (a - v.from) * v.step;
    const read = src.slice(0, 2).map((c) => {
      const x = new Float32Array(n);
      readAt(c, pos, v.step, x, 0, n, v.strip.loop);
      return x;
    });
    const [l, r] = out;
    const mono = read.length === 1;
    const { pans } = v;
    const [ll, lr, rl, rr] = panGains(v.strip.pan, mono);
    const p = read[0];
    const q = read[mono ? 0 : 1];
    for (let c = Math.floor(a / CELL); c * CELL < b; c++) {
      const g0 = this.levelAt(v, c * CELL);
      const slope = (this.levelAt(v, (c + 1) * CELL) - g0) / CELL;
      const end = Math.min(b, (c + 1) * CELL);
      if (pans.length) {
        // over a cell (0.7 ms) a pan hardly moves: it goes there straight
        const here = panGains(along(pans, c * CELL - v.from), mono);
        const then = panGains(along(pans, (c + 1) * CELL - v.from), mono);
        for (let s = Math.max(a, c * CELL); s < end; s++) {
          const k = (s - c * CELL) / CELL;
          const g = g0 + slope * (s - c * CELL);
          const u = p[s - a] * g;
          const w = q[s - a] * g;
          l[s - at] += u * (here[0] + (then[0] - here[0]) * k) + w * (here[1] + (then[1] - here[1]) * k);
          r[s - at] += u * (here[2] + (then[2] - here[2]) * k) + w * (here[3] + (then[3] - here[3]) * k);
        }
        continue;
      }
      for (let s = Math.max(a, c * CELL); s < end; s++) {
        const g = g0 + slope * (s - c * CELL);
        const u = p[s - a] * g;
        const w = q[s - a] * g;
        l[s - at] += u * ll + w * lr;
        r[s - at] += u * rl + w * rr;
      }
    }
  }

  private chunk(index: number): Chunk {
    const known = this.chunks.get(index);
    if (known) return known;
    const at = index * CHUNK;
    const buses: Chunk['buses'] = { DIALOGUE: null, MUSIC: null, EFFECTS: null, AMBIENCE: null };
    for (const v of this.voices) {
      if (v.to <= at || v.from >= at + CHUNK) continue;
      const bus = (buses[v.strip.bus] ??= [new Float32Array(CHUNK), new Float32Array(CHUNK)]);
      this.play(v, at, bus);
    }
    // the film ends on silence, not on a click
    if (at + CHUNK > this.length - EDGE)
      for (const bus of Object.values(buses))
        for (const x of bus ?? [])
          for (let i = Math.max(0, Math.floor(this.length - EDGE - at)); i < CHUNK; i++)
            x[i] *= Math.max(0, (this.length - at - i) / EDGE);
    const made: Chunk = { buses };
    this.chunks.set(index, made);
    if (this.chunks.size > KEPT) this.chunks.delete(this.chunks.keys().next().value!);
    this.letGo(at);
    return made;
  }

  /** Lets go of the samples of recipes no strip near `at` plays. */
  private letGo(at: number): void {
    if (!this.sources.size) return;
    const near = new Set<string>();
    for (const v of this.voices)
      if (v.from < at + NEAR && v.to > at - NEAR) {
        near.add(sourceKey(v.sound, null, false));
        near.add(sourceKey(v.sound, v.space, v.strip.loop));
      }
    for (const id of [...this.sources.keys()]) if (!near.has(id)) this.sources.delete(id);
  }

  private async measure(opts: PrepareOptions): Promise<void> {
    const cells = Math.ceil(this.length / CELL);
    const peaks = new Float32Array(LIMIT_BEFORE + cells + LIMIT_AFTER);
    const meter = new LoudnessMeter(SOUND_RATE, 2);
    // peaks that stay below the ceiling at any gain need not be known exactly
    const ceiling = dbToGain(Math.min(0, this.mix.peak)) * PEAK_MARGIN;
    const floor = ceiling / dbToGain(MOST_BOOST_DB + MOST_PUSH_DB);
    const sides = [0, 1].map(() => new Float32Array(PEAK_HISTORY + CHUNK));
    const count = Math.ceil(this.length / CHUNK);
    for (let k = 0; k < count; k++) {
      const { buses } = this.chunk(k);
      for (const side of [0, 1]) {
        const x = sides[side];
        x.copyWithin(0, CHUNK);
        x.fill(0, PEAK_HISTORY);
        for (const bus of Object.values(buses))
          if (bus) for (let i = 0; i < CHUNK; i++) x[PEAK_HISTORY + i] += bus[side][i];
        for (let c = 0; c < CHUNK / CELL; c++) {
          const at = PEAK_HISTORY + c * CELL;
          const p = truePeakOf(x, at, at + CELL, floor);
          const i = LIMIT_BEFORE + (k * CHUNK) / CELL + c;
          if (p > floor && i < peaks.length && p > peaks[i]) peaks[i] = p;
        }
      }
      meter.add(
        sides.map((x) => x.subarray(PEAK_HISTORY)),
        Math.min(CHUNK, this.length - k * CHUNK),
      );
      if (k % 64 === 63 || this.busy) {
        this.busy = false;
        opts.onProgress?.(k / count);
        await opts.pause?.();
      }
    }
    // a peak between two samples belongs to the cells on both sides of it
    for (let i = peaks.length - 1; i > 0; i--) peaks[i - 1] = Math.max(peaks[i - 1], peaks[i] * 0.999);
    const before = meter.report().integrated;
    if (before <= -70) return;
    const target = this.mix.loudness;
    const energies = meter.energies;
    const perStep = SOUND_RATE / 10 / CELL;
    const wish = Math.min(MOST_BOOST_DB, target - before);
    let gain = wish;
    let limit = this.limits(peaks, cells, gain, ceiling);
    // the limiter takes loudness away: raise the film by as much again
    for (let pass = 0; pass < 5 && energies.length >= 4; pass++) {
      const after = energies.map((e, i) => {
        let sum = 0;
        for (let c = 0; c < perStep; c++) sum += limit[Math.min(cells, i * perStep + c)] ** 2;
        return (e * sum * dbToGain(gain) ** 2) / perStep;
      });
      const next = Math.min(wish + MOST_PUSH_DB, MOST_BOOST_DB, gain + target - integratedLoudness(after));
      if (Math.abs(next - gain) < 0.02) break;
      gain = next;
      limit = this.limits(peaks, cells, gain, ceiling);
    }
    this.gain = dbToGain(gain);
    this.limit = limit;
    let least = 1;
    for (const v of limit) if (v < least) least = v;
    this.levels = { gain_db: gain, before, limited_db: -gainToDb(least) + 0 };
  }

  private limits(peaks: Float32Array, cells: number, gainDb: number, ceiling: number): Float32Array {
    return limitGains(peaks, cells, ceiling / dbToGain(gainDb));
  }

  private finish(start: number, n: number, buses: readonly SoundBus[]): [Float32Array, Float32Array] {
    if (!this.levels) throw new Error('Call prepare() before mixing');
    const out: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)];
    const from = Math.max(0, start);
    const to = Math.min(this.length, start + n);
    for (let k = Math.floor(from / CHUNK); k * CHUNK < to && from < to; k++) {
      const { buses: made } = this.chunk(k);
      const a = Math.max(from, k * CHUNK);
      const b = Math.min(to, (k + 1) * CHUNK);
      for (const bus of buses) {
        const x = made[bus];
        if (!x) continue;
        for (const side of [0, 1]) {
          const y = out[side];
          const z = x[side];
          for (let s = a; s < b; s++) y[s - start] += z[s - k * CHUNK];
        }
      }
    }
    const limit = this.limit;
    const last = limit ? limit.length - 1 : 0;
    for (let i = from - start; i < to - start; i++) {
      let g = this.gain;
      if (limit) {
        const c = Math.floor((start + i) / CELL);
        const l0 = limit[Math.min(last, c)];
        g *= l0 + ((limit[Math.min(last, c + 1)] - l0) * (start + i - c * CELL)) / CELL;
      }
      out[0][i] *= g;
      out[1][i] *= g;
    }
    return out;
  }

  /**
   * `n` samples of the finished mix from film sample `start` on, left and right. Outside the film there is
   * silence. The same samples whatever was asked before.
   */
  mixBlock(start: number, n: number): [Float32Array, Float32Array] {
    const out = this.finish(start, n, [...this.wanted]);
    // without the limiter only the worst is prevented
    if (!this.limit) for (const x of out) for (let i = 0; i < n; i++) x[i] = Math.max(-1, Math.min(1, x[i]));
    return out;
  }

  /** The same stretch of one bus, at the level it has in the mix: the stems add up to it. */
  stemBlock(bus: SoundBus, start: number, n: number): [Float32Array, Float32Array] {
    return this.finish(start, n, [bus]);
  }
}

const sourceKey = (data: SoundData, space: SoundSpace | null, loop: boolean): string =>
  space ? `${data.id} ${spaceKey(space)}${loop ? ' loop' : ''}` : data.id;

/** The value of a curve of [sample, value] points at a sample, straight between them. */
function along(points: readonly (readonly [number, number])[], t: number): number {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++)
    if (t < points[i][0]) {
      const [a, x] = points[i - 1];
      const [b, y] = points[i];
      return x + ((y - x) * (t - a)) / Math.max(1, b - a);
    }
  return points[points.length - 1][1];
}

/**
 * What each side gets of the left and the right channel. A mono sound keeps its power wherever it is; of a
 * stereo sound one side moves over to the other.
 */
function panGains(at: number, mono: boolean): [number, number, number, number] {
  const pan = Math.max(-1, Math.min(1, at));
  const x = ((pan + 1) * Math.PI) / 4;
  if (mono) return [Math.cos(x), 0, Math.sin(x), 0];
  return pan < 0 ? [1, -pan * Math.SQRT1_2, 0, 1 + pan] : [1 - pan, 0, pan * Math.SQRT1_2, 1];
}

/** Stretches in which a sound is loud, in seconds: where a line without word times is spoken. */
function loudSpans(sound: PcmSound): [number, number][] {
  const hop = Math.round(sound.rate / 40);
  const n = Math.ceil(soundSamples(sound) / hop);
  const level = new Float32Array(n);
  let most = 0;
  for (let k = 0; k < n; k++) {
    let sum = 0;
    for (const c of sound.channels)
      for (let i = k * hop; i < Math.min(c.length, (k + 1) * hop); i++) sum += c[i] * c[i];
    level[k] = Math.sqrt(sum / hop / sound.channels.length);
    most = Math.max(most, level[k]);
  }
  const out: [number, number][] = [];
  const enough = Math.max(most * 0.06, 1e-4);
  for (let k = 0; k < n; k++) {
    if (level[k] < enough) continue;
    const last = out[out.length - 1];
    const [a, b] = [(k * hop) / sound.rate, ((k + 1) * hop) / sound.rate];
    if (last && a - last[1] < 0.3) last[1] = b;
    else out.push([a, b]);
  }
  return out;
}

/** A mixer for the film as the document has it now. */
export const createFilmMixer = (doc: SceneDoc, opts: FilmMixerOptions = {}): FilmMixer =>
  new FilmMixer(doc, opts);

export interface MixFilmOptions extends FilmMixerOptions, Pick<PrepareOptions, 'onProgress' | 'pause'> {
  /** Also every bus on its own. */
  stems?: boolean;
  /**
   * Takes the mix block by block, in order, instead of getting it whole: a long film is then never in
   * memory at once. `stems` holds the buses' blocks when they are asked for.
   */
  onBlock?: (
    block: [Float32Array, Float32Array],
    start: number,
    stems: Partial<Record<SoundBus, [Float32Array, Float32Array]>>,
  ) => void | Promise<void>;
}

export interface MixedFilm {
  /** The whole mix, 48 kHz stereo; null when `onBlock` took it. */
  sound: PcmSound | null;
  stems: Partial<Record<SoundBus, PcmSound>>;
  samples: number;
  report: LoudnessReport & MixLevels;
  /** Loudness of every bus that sounds (LUFS). */
  buses: Partial<Record<SoundBus, number>>;
  problems: string[];
}

/** Samples given to `onBlock` at a time (about a third of a second). */
const BLOCK = 4 * CHUNK;

/** Mixes the whole film and measures the result. */
export async function mixFilm(doc: SceneDoc, opts: MixFilmOptions = {}): Promise<MixedFilm> {
  const mixer = createFilmMixer(doc, opts);
  const levels = await mixer.prepare({
    onProgress: opts.onProgress && ((share) => opts.onProgress!(share * 0.5)),
    pause: opts.pause,
  });
  const buses = [...new Set(opts.buses ?? SOUND_BUSES)];
  const meter = new LoudnessMeter(SOUND_RATE, 2);
  const meters = new Map(buses.map((b) => [b, new LoudnessMeter(SOUND_RATE, 2)]));
  const whole = (): PcmSound => ({
    rate: SOUND_RATE,
    channels: [new Float32Array(mixer.length), new Float32Array(mixer.length)],
  });
  const sound = opts.onBlock ? null : whole();
  const stems: MixedFilm['stems'] = {};
  if (opts.stems && !opts.onBlock) for (const b of buses) stems[b] = whole();
  for (let at = 0, k = 1; at < mixer.length; at += BLOCK, k++) {
    const n = Math.min(BLOCK, mixer.length - at);
    const block = mixer.mixBlock(at, n);
    meter.add(block, n);
    const parts: Partial<Record<SoundBus, [Float32Array, Float32Array]>> = {};
    for (const b of buses) {
      const part = mixer.stemBlock(b, at, n);
      meters.get(b)!.add(part, n);
      if (opts.stems) parts[b] = part;
      stems[b]?.channels.forEach((c, side) => c.set(part[side], at));
    }
    sound?.channels.forEach((c, side) => c.set(block[side], at));
    await opts.onBlock?.(block, at, parts);
    if (k % 16 === 0) {
      opts.onProgress?.(0.5 + (0.5 * at) / mixer.length);
      await opts.pause?.();
    }
  }
  opts.onProgress?.(1);
  const loudness: MixedFilm['buses'] = {};
  for (const [b, m] of meters) {
    const v = m.report().integrated;
    if (v > -70) loudness[b] = v;
  }
  return {
    sound,
    stems,
    samples: mixer.length,
    report: { ...meter.report(), ...levels },
    buses: loudness,
    problems: mixer.problems,
  };
}

/** Samples in runs of at least three at the top of the scale: what a clipped wave looks like. */
function flatSamples(x: Float32Array): number {
  let all = 0;
  let run = 0;
  for (let i = 0; i <= x.length; i++) {
    if (i < x.length && Math.abs(x[i]) >= 0.999 && (run === 0 || x[i] === x[i - 1])) run++;
    else {
      if (run >= 3) all += run;
      run = 0;
    }
  }
  return all;
}
