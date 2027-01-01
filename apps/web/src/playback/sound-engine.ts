import {
  SOUND_BUSES,
  SceneDoc,
  atMostStereo,
  createFilmMixer,
  isWav,
  listenFilm,
  readWav,
  renderRecipe,
  soundPeaks,
  soundSamples,
  type FilmMixer,
  type MixMeasurement,
  type PcmSound,
  type SoundRecipe,
} from '@3d-editor/core';
import * as Y from 'yjs';
import {
  METER_STEP,
  type MixBlock,
  type Peaks,
  type PeaksWish,
  type SoundRequest,
  type SoundResponse,
} from './protocol';

/*
 * The work of a sound worker: the film's mix block by block for playing it, its loudness, and the
 * waveforms of its sounds. Made sounds and decoded files are kept by what they are made from, so an edit
 * of the film makes none of them again.
 */

/** Samples kept at most (4 bytes each): about eight minutes of stereo. */
const MAX_KEPT_SAMPLES = 48_000 * 2 * 60 * 8;

const samplesOf = (s: PcmSound): number => s.channels.reduce((n, c) => n + c.length, 0);

/** Sounds by a key, those used longest ago let go first. */
export class SoundShelf {
  private readonly kept = new Map<string, PcmSound>();
  private samples = 0;

  constructor(private readonly most = MAX_KEPT_SAMPLES) {}

  get(key: string, make: () => PcmSound): PcmSound {
    let s = this.kept.get(key);
    if (s) this.kept.delete(key);
    else {
      s = make();
      this.samples += samplesOf(s);
    }
    this.kept.set(key, s);
    for (const [k, old] of this.kept) {
      if (this.samples <= this.most || k === key) break;
      this.kept.delete(k);
      this.samples -= samplesOf(old);
    }
    return s;
  }
}

/** The highest sample in every METER_STEP samples of the given sides. */
export function meterLevels(...sides: Float32Array[]): Float32Array {
  const n = sides[0].length;
  const out = new Float32Array(Math.ceil(n / METER_STEP));
  for (const x of sides)
    for (let i = 0; i < n; i++) {
      const k = Math.floor(i / METER_STEP);
      const v = Math.abs(x[i]);
      if (v > out[k]) out[k] = v;
    }
  return out;
}

/** Decodes a compressed file: the page's work. */
export type PageDecoder = (bytes: Uint8Array, mime: string) => Promise<PcmSound>;

export class SoundEngine {
  private doc: SceneDoc | null = null;
  private key = '';
  /** Counts the documents that came: work for an older one stops. */
  private turn = 0;
  private mixer: { turn: number; without: string; ready: Promise<FilmMixer> } | null = null;
  private levels: MixMeasurement | null = null;
  private readonly made = new SoundShelf();
  private readonly files = new WeakMap<Uint8Array, Promise<PcmSound>>();

  constructor(
    private readonly decode: PageDecoder,
    /** Lets other messages in between: a long measurement must not hold them up. */
    private readonly breathe: () => Promise<void> = () => new Promise((r) => setTimeout(r, 0)),
  ) {}

  private readonly render = (r: SoundRecipe): PcmSound =>
    this.made.get(JSON.stringify([r.generator, r.seed, r.params]), () => renderRecipe(r));

  private readonly decodeOnce = (bytes: Uint8Array, mime: string): Promise<PcmSound> => {
    let p = this.files.get(bytes);
    if (!p) {
      p = this.decode(bytes, mime);
      this.files.set(bytes, p);
      p.catch(() => this.files.delete(bytes));
    }
    return p;
  };

  private document(): SceneDoc {
    if (!this.doc) throw new Error('No document yet');
    return this.doc;
  }

  private newMixer(without: readonly string[] = []): FilmMixer {
    return createFilmMixer(this.document(), { decode: this.decodeOnce, render: this.render, without });
  }

  /** The mixer of the document as it is, ready to play at the levels known so far. */
  private playing(without: readonly string[] = []): Promise<FilmMixer> {
    const left = without.join();
    if (this.mixer?.turn !== this.turn || this.mixer.without !== left) {
      const mixer = this.newMixer(without);
      const levels = this.levels;
      this.mixer = {
        turn: this.turn,
        without: left,
        // until this film is measured it plays at the gain of the one before the edit
        ready: mixer.prepare({ measure: false, gain_db: levels?.levels.gain_db ?? 0 }).then(() => mixer),
      };
    }
    return this.mixer.ready;
  }

  /** Work on the document as it is; null as soon as another one comes. */
  private async unlessChanged<T>(work: (pause: () => Promise<void>) => Promise<T>): Promise<T | null> {
    const { turn } = this;
    const stopped = Symbol('stopped');
    try {
      const result = await work(async () => {
        await this.breathe();
        if (this.turn !== turn) throw stopped;
      });
      return this.turn === turn ? result : null;
    } catch (e) {
      if (e === stopped) return null;
      throw e;
    }
  }

  async handle(req: SoundRequest): Promise<{ result: unknown; transfer: Transferable[] }> {
    switch (req.type) {
      case 'doc': {
        if (req.doc.kind === 'full' || req.doc.key !== this.key || !this.doc) {
          if (req.doc.kind !== 'full') throw new Error('The document is needed whole');
          this.doc = SceneDoc.fromUpdate(req.doc.update);
          this.key = req.doc.key;
        } else Y.applyUpdate(this.doc.ydoc, req.doc.update);
        this.turn++;
        return { result: null, transfer: [] };
      }
      case 'mix': {
        const mixer = await this.playing(req.without);
        let [left, right] = mixer.mixBlock(req.start, req.count);
        const levels: MixBlock['levels'] = {};
        if (req.buses) [left, right] = [new Float32Array(req.count), new Float32Array(req.count)];
        for (const bus of SOUND_BUSES) {
          const stem = mixer.stemBlock(bus, req.start, req.count);
          const heard = meterLevels(...stem);
          if (heard.some((v) => v > 0)) levels[bus] = heard;
          if (req.buses?.includes(bus))
            for (let i = 0; i < req.count; i++) {
              left[i] += stem[0][i];
              right[i] += stem[1][i];
            }
        }
        levels.LEFT = meterLevels(left);
        levels.RIGHT = meterLevels(right);
        const result: MixBlock & { problems: string[] } = {
          start: req.start,
          left,
          right,
          levels,
          problems: mixer.problems,
        };
        return { result, transfer: [left.buffer, right.buffer] };
      }
      case 'measure': {
        const mixer = this.newMixer();
        const result = await this.unlessChanged(async (pause) => {
          await mixer.prepare({ pause });
          return mixer.measurement;
        });
        return { result, transfer: [] };
      }
      case 'listen': {
        const result = await this.unlessChanged(async (pause) => {
          const heard = await listenFilm(this.document(), { decode: this.decodeOnce, pause, width: 0 });
          return heard.findings;
        });
        return { result, transfer: [] };
      }
      case 'levels': {
        this.levels = req.levels;
        if (req.levels && this.mixer?.turn === this.turn) (await this.mixer.ready).use(req.levels);
        return { result: null, transfer: [] };
      }
      case 'peaks': {
        const result = await this.peaks(req.wish);
        return { result, transfer: result ? [result.top.buffer, result.body.buffer] : [] };
      }
      case 'sound': {
        const { rate, channels } = atMostStereo(this.render(req.recipe));
        const result: PcmSound = { rate, channels: channels.map((c) => c.slice()) };
        return { result, transfer: result.channels.map((c) => c.buffer) };
      }
      case 'decoded':
        return { result: null, transfer: [] };
    }
  }

  private async peaks({ sound: id, rate }: PeaksWish): Promise<Peaks | null> {
    const doc = this.document();
    const data = doc.getSound(id);
    if (!data) return null;
    let pcm: PcmSound;
    if (data.source === 'RECIPE') {
      if (!data.recipe) return null;
      pcm = this.render(data.recipe);
    } else {
      const bytes = doc.getSoundBytes(id);
      if (!bytes?.length) return null;
      pcm = isWav(bytes) ? readWav(bytes) : atMostStereo(await this.decodeOnce(bytes, data.mime));
    }
    const count = Math.min(200_000, Math.max(1, Math.ceil((soundSamples(pcm) / pcm.rate) * rate)));
    const p = soundPeaks(pcm, count, 0, count / rate);
    const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
    return {
      rate,
      top: Uint8Array.from(p.max, (v, i) => byte(Math.max(v, -p.min[i]))),
      body: Uint8Array.from(p.rms, byte),
    };
  }
}

/** Serves the requests that come through `post` and `onmessage` of a worker (or of its stand-in). */
export function serveSound(
  post: (r: SoundResponse, transfer: Transferable[]) => void,
): (r: SoundRequest) => void {
  const files = new Map<number, { resolve(s: PcmSound): void; reject(e: Error): void }>();
  let next = 1;
  const engine = new SoundEngine(
    (bytes, mime) =>
      new Promise((resolve, reject) => {
        const file = next++;
        files.set(file, { resolve, reject });
        post({ type: 'decode', file, bytes, mime }, []);
      }),
  );
  return (req) => {
    if (req.type === 'decoded') {
      const f = files.get(req.file);
      files.delete(req.file);
      if (req.error !== undefined) f?.reject(new Error(req.error));
      else f?.resolve({ rate: req.rate, channels: req.channels });
      return;
    }
    engine.handle(req).then(
      ({ result, transfer }) => post({ id: req.id, ok: true, result }, transfer),
      (e: unknown) => post({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) }, []),
    );
  };
}
