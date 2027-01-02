import type { SceneDoc } from '../doc/scene-doc';
import { SOUND_BUSES, type SoundBus } from '../doc/film-types';
import {
  MOST_BOOST_DB,
  createFilmMixer,
  filmSample,
  type FilmMixerOptions,
  type MixMeasurement,
  type SoundDecoder,
} from '../audio/mixer';
import { LIMIT_CELL } from '../audio/dsp/limit';
import { LoudnessMeter, SILENT_LUFS, type LoudnessReport } from '../audio/loudness';
import { outdatedDesign } from '../audio/picture/design';
import { SOUND_RATE } from '../audio/pcm';
import { PowerSpectrum, spectrumRows } from '../audio/spectrum';
import type { RenderedImage } from '../render';
import { flatPicture } from './compose';
import type { FilmFinding, FilmSeverity } from './checks';
import { drawLabel, fillRect, fitLabel } from './label';
import { playedSounds } from './other-cuts';
import { filmShotAt, filmStrips, filmTimecode, type FilmStrip, type FilmTimeline } from './timeline';

/*
 * A stretch of the film's sound for somebody who cannot hear it: how loud it is, each bus and every line
 * against what lies under it, where nothing sounds, and a picture of it all under the film's shots. What
 * is measured is the finished mix, as it is exported.
 */

/** What only listening finds. */
export const FILM_HEARD_SEVERITY = {
  line_buried: 'warning',
  line_uneven: 'info',
  sound_silent: 'info',
  sound_loudness: 'warning',
  sound_limited: 'warning',
  sound_clipped: 'warning',
  sound_unused: 'info',
  sound_outdated: 'info',
} as const satisfies Record<string, FilmSeverity>;
export type FilmHeardCode = keyof typeof FILM_HEARD_SEVERITY;

/** Longest stretch listened to at once (s). */
export const MAX_LISTEN_SECONDS = 600;

export interface ListenOptions {
  /** Film frames: from the first up to but without the last (default: the whole film). */
  from?: number;
  to?: number;
  /** Only these buses are heard; the others are measured all the same. */
  buses?: readonly SoundBus[];
  /** Reads compressed sound files. */
  decode?: SoundDecoder;
  /** What an earlier listening to the same document measured (`measurement`). */
  measured?: MixMeasurement;
  /** Keeps the sounds the film is made of for the next one who mixes it. */
  keep?: FilmMixerOptions['keep'];
  /** The share of the film whose level is found, and what was found. */
  onProgress?: (share: number) => void;
  onMeasured?: (m: MixMeasurement) => void;
  /** Awaited now and then: lets a server breathe, or stops the work by throwing. */
  pause?: () => Promise<void>;
  /** Takes what is heard, block by block from the stretch's first sample on. */
  onBlock?: (block: [Float32Array, Float32Array], start: number) => void | Promise<void>;
  /** Width of the picture (default 1568; 0: none). */
  width?: number;
}

/** A line somebody says, measured where its words are. */
export interface HeardSpeech {
  strip: string;
  shot: string | null;
  speaker: string;
  text: string;
  /** Film frame it begins at, and seconds it takes. */
  frame: number;
  timecode: string;
  seconds: number;
  /** Loudness of the words (LUFS), and of everything else while they are said; null: nothing. */
  loudness: number | null;
  rest: number | null;
  /** How far the line stands above the rest (dB); null when nothing else sounds. */
  above: number | null;
}

export interface FilmListening {
  /** Film frames, `to` the first one not heard. */
  from: number;
  to: number;
  seconds: number;
  /** Whether that is the whole film: only then its loudness says something about the film. */
  whole: boolean;
  /** Loudness of the stretch: null where nothing sounds. */
  loudness: Omit<LoudnessReport, 'seconds'> | null;
  /** What the film's mix aims at, and what was done to get there. */
  target: number;
  gain_db: number;
  limited_db: number;
  /** Loudness of every bus that sounds (LUFS). */
  buses: Partial<Record<SoundBus, number>>;
  lines: HeardSpeech[];
  /** Stretches of at least 1.5 s in which nothing sounds, in film frames. */
  silences: { from: number; to: number; timecode: string; seconds: number }[];
  /** The loudest 0.4 seconds of the stretch. */
  loudest: { frame: number; timecode: string; loudness: number } | null;
  findings: FilmFinding[];
  /** Sounds of the project no strip plays. */
  unused: string[];
  /** What could not be played. */
  problems: string[];
  /** For the next listening to the same document. */
  measurement: MixMeasurement | null;
  image: RenderedImage | null;
}

/** Samples mixed at a time. */
const BLOCK = 16384;
/** Samples of a loudness step (100 ms). */
const STEP = SOUND_RATE / 10;
/** Quieter than this is silence (LUFS of a step). */
const SILENCE = -62;
const SILENT_SECONDS = 1.5;
/** A line needs this much more than what lies under it to be understood without effort (dB). */
const CLEAR_DB = 6;
/** Lines further apart in loudness than this seem to come from different films (dB). */
const EVEN_DB = 8;
/** A moment the limiter pushes down further than this is heard to be squeezed (dB). */
const PUSHED_DB = 5;

const BUS_WORDS: Readonly<Record<SoundBus, string>> = {
  DIALOGUE: 'Speech',
  MUSIC: 'The music',
  EFFECTS: 'The effects',
  AMBIENCE: 'The ambience',
};

const lufs = (energy: number): number =>
  energy > 0 ? Math.max(SILENT_LUFS, -0.691 + 10 * Math.log10(energy)) : SILENT_LUFS;
const round = (v: number, digits = 1): number => Number(v.toFixed(digits));

/** Listens to a stretch of the film. */
export async function listenFilm(doc: SceneDoc, o: ListenOptions = {}): Promise<FilmListening> {
  const mixer = createFilmMixer(doc, { decode: o.decode, keep: o.keep });
  await mixer.prepare({
    pause: o.pause,
    onProgress: o.onProgress,
    ...(o.measured ? { measured: o.measured } : {}),
  });
  if (mixer.measurement) o.onMeasured?.(mixer.measurement);
  const { film } = mixer;
  const { fps } = film;
  const most = Math.floor(MAX_LISTEN_SECONDS * fps);
  const from = Math.max(0, Math.min(Math.max(0, film.length - 1), Math.round(o.from ?? 0)));
  const to = Math.min(film.length, from + most, Math.max(from + 1, Math.round(o.to ?? film.length)));
  const start = filmSample(from, fps);
  const samples = Math.max(0, filmSample(to, fps) - start);
  const heard = new Set(o.buses ?? SOUND_BUSES);

  const mixMeter = new LoudnessMeter(SOUND_RATE, 2);
  const restMeter = new Map(SOUND_BUSES.map((b) => [b, new LoudnessMeter(SOUND_RATE, 2)]));
  const width = o.width ?? 1568;
  const chart = width > 0 && samples > 0 ? new Chart(samples, width) : null;
  for (let at = 0, k = 1; at < samples; at += BLOCK, k++) {
    const n = Math.min(BLOCK, samples - at);
    const mix: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)];
    for (const bus of SOUND_BUSES) {
      const part = mixer.stemBlock(bus, start + at, n);
      restMeter.get(bus)!.add(part, n);
      if (heard.has(bus))
        for (const side of [0, 1]) for (let i = 0; i < n; i++) mix[side][i] += part[side][i];
      chart?.addBus(bus, part, at, n);
    }
    mixMeter.add(mix, n);
    chart?.addMix(mix, at, n);
    await o.onBlock?.(mix, at);
    if (k % 8 === 0) await o.pause?.();
  }

  const report = mixMeter.report();
  const steps = Math.floor(samples / STEP);
  const energy = new Map(SOUND_BUSES.map((b) => [b, restMeter.get(b)!.energies]));
  const frameAt = (step: number): number => Math.min(to - 1, from + Math.round((step / 10) * fps));
  const strips = filmStrips(doc, film).filter(
    (s) => s.strip.type === 'SOUND' && s.strip.sound && s.start < to && s.start + s.length > from,
  );

  const lines = spokenLines();
  const silences = quietStretches();
  const buses: FilmListening['buses'] = {};
  for (const [b, m] of restMeter) {
    const v = m.report().integrated;
    if (v > SILENT_LUFS) buses[b] = round(v);
  }
  const whole = from === 0 && to === film.length;
  const levels = mixer.levels;
  const out: FilmListening = {
    from,
    to,
    seconds: round((to - from) / fps, 2),
    whole,
    loudness:
      report.integrated > SILENT_LUFS
        ? {
            integrated: round(report.integrated),
            short_term: round(report.short_term),
            momentary: round(report.momentary),
            range: round(report.range),
            true_peak: round(report.true_peak),
          }
        : null,
    target: mixer.mix.loudness,
    gain_db: round(levels?.gain_db ?? 0),
    limited_db: round(levels?.limited_db ?? 0),
    buses,
    lines,
    silences,
    loudest: loudestMoment(),
    findings: [],
    unused: unusedSounds(),
    problems: [...mixer.problems],
    measurement: mixer.measurement,
    image: null,
  };
  out.findings = findings(out);
  if (chart)
    out.image = chart.draw({
      film,
      listening: out,
      energies: mixMeter.energies,
      buses,
      heard,
    });
  return out;

  /** Mean energy of the other buses, or of one, over steps. */
  function meanOf(list: readonly SoundBus[], at: readonly number[]): number {
    let sum = 0;
    for (const b of list) for (const i of at) sum += energy.get(b)![i] ?? 0;
    return at.length ? sum / at.length : 0;
  }

  function spokenLines(): HeardSpeech[] {
    const rest = SOUND_BUSES.filter((b) => b !== 'DIALOGUE');
    return strips
      .filter((s) => s.strip.bus === 'DIALOGUE')
      .map((s): HeardSpeech => {
        const speech = doc.getSound(s.strip.sound!)?.speech;
        const spans = speech?.words.length
          ? speech.words.map((w) => [placeIn(s, w.start), placeIn(s, w.end)] as const)
          : [[s.start, s.start + s.length] as const];
        const at = new Set<number>();
        for (const [a, b] of spans)
          for (
            let i = Math.max(0, Math.floor(((a - from) / fps) * 10));
            i < Math.min(steps, Math.ceil(((b - from) / fps) * 10));
            i++
          )
            at.add(i);
        const own = meanOf(['DIALOGUE'], [...at]);
        const under = meanOf(rest, [...at]);
        const begins = Math.max(0, Math.round(s.start));
        return {
          strip: s.strip.id,
          shot: s.strip.shot ?? filmShotAt(film, begins)?.shot.id ?? null,
          speaker: speech?.speaker ?? '',
          text: speech?.text ?? s.strip.name,
          frame: begins,
          timecode: filmTimecode(begins, fps),
          seconds: round(s.length / fps, 2),
          loudness: lufs(own) > SILENT_LUFS ? round(lufs(own)) : null,
          rest: lufs(under) > SILENT_LUFS ? round(lufs(under)) : null,
          above: own > 0 && lufs(under) > SILENT_LUFS ? round(10 * Math.log10(own / under)) : null,
        };
      })
      .sort((a, b) => a.frame - b.frame);
  }

  function quietStretches(): FilmListening['silences'] {
    const list: FilmListening['silences'] = [];
    const all = mixMeter.energies;
    for (let i = 0; i < steps;) {
      if (lufs(all[i]) >= SILENCE) {
        i++;
        continue;
      }
      let end = i;
      while (end < steps && lufs(all[end]) < SILENCE) end++;
      if ((end - i) / 10 >= SILENT_SECONDS)
        list.push({
          from: frameAt(i),
          to: end >= steps ? to : frameAt(end),
          timecode: filmTimecode(frameAt(i), fps),
          seconds: round((end - i) / 10),
        });
      i = end;
    }
    return list;
  }

  function loudestMoment(): FilmListening['loudest'] {
    const all = mixMeter.energies;
    let best = -1;
    let most = 0;
    for (let i = 0; i + 4 <= all.length; i++) {
      const e = (all[i] + all[i + 1] + all[i + 2] + all[i + 3]) / 4;
      if (e > most) [best, most] = [i, e];
    }
    if (best < 0 || lufs(most) <= SILENT_LUFS) return null;
    return { frame: frameAt(best), timecode: filmTimecode(frameAt(best), fps), loudness: round(lufs(most)) };
  }

  function findings(l: FilmListening): FilmFinding[] {
    const list: FilmFinding[] = [];
    const add = (
      code: FilmHeardCode,
      message: string,
      fix: string,
      at: Partial<Pick<FilmFinding, 'shot' | 'strip' | 'frame' | 'call'>> = {},
    ) =>
      list.push({
        code,
        severity: FILM_HEARD_SEVERITY[code],
        shot: null,
        strip: null,
        frame: null,
        message,
        fix,
        ...at,
      });
    const said = (x: HeardSpeech) => `${x.speaker ? `${x.speaker}: ` : ''}'${fitText(x.text, 40)}'`;
    for (const x of l.lines) {
      if (x.above === null || x.above >= CLEAR_DB) continue;
      const strip = strips.find((s) => s.strip.id === x.strip)!.strip;
      const more = Math.min(9, Math.ceil(CLEAR_DB + 1 - x.above));
      const under = SOUND_BUSES.filter((b) => b !== 'DIALOGUE' && loudUnder(b, x) > -14);
      add(
        'line_buried',
        `${said(x)} is ${x.above < 0 ? `${-x.above} dB quieter than` : `only ${x.above} dB louder than`} ${under.map((b) => b.toLowerCase()).join(' and ') || 'what sounds'} under it`,
        `Raise the line by ${more} dB, or turn down what lies under it there; more than ${CLEAR_DB} dB above the rest is understood without effort`,
        {
          strip: x.strip,
          shot: x.shot,
          frame: x.frame,
          call: {
            operator: 'film.strip_update',
            params: { strip: x.strip, gain_db: round(strip.gain_db + more) },
          },
        },
      );
    }
    const loud = l.lines.flatMap((x) => (x.loudness === null ? [] : [x.loudness])).sort((a, b) => a - b);
    const usual = loud[loud.length >> 1];
    if (loud.length > 2)
      for (const x of l.lines) {
        if (x.loudness === null || Math.abs(x.loudness - usual) <= EVEN_DB) continue;
        const strip = strips.find((s) => s.strip.id === x.strip)!.strip;
        const by = round((usual - x.loudness) * 0.6);
        add(
          'line_uneven',
          `${said(x)} is ${round(Math.abs(x.loudness - usual))} dB ${x.loudness < usual ? 'quieter' : 'louder'} than the film's lines usually are`,
          'Bring it nearer to the others, unless it is meant so',
          {
            strip: x.strip,
            shot: x.shot,
            frame: x.frame,
            call: {
              operator: 'film.strip_update',
              params: { strip: x.strip, gain_db: round(strip.gain_db + by) },
            },
          },
        );
      }
    if (heard.size === SOUND_BUSES.length && l.loudness) {
      const last = film.shots[film.shots.length - 1];
      const over = last ? last.start + last.length : film.length;
      for (const s of l.silences) {
        // what comes after the last picture may be silent
        const seconds = round((Math.min(s.to, over) - s.from) / fps);
        if (seconds < SILENT_SECONDS || !strips.length) continue;
        add(
          'sound_silent',
          `Nothing sounds for ${seconds} s from ${s.timecode} on`,
          'A place is never silent: lay one under the scene (sound.library {"group": "Places"} lists them, sound.place lays one)',
          { frame: s.from, shot: filmShotAt(film, s.from)?.shot.id ?? null },
        );
      }
      const away = round(l.loudness.integrated - l.target);
      const pushed = mostPushed();
      if (whole && Math.abs(away) > 1) {
        // the loudest of the buses first: it alone decides how loud the film is
        const [lead] = SOUND_BUSES.filter((b) => buses[b] !== undefined).sort(
          (a, b) => buses[b]! - buses[a]!,
        );
        const weak = l.gain_db >= MOST_BOOST_DB - 0.1;
        const level = (b: SoundBus) => Math.min(12, round(mixer.mix.gain_db[b] - away));
        add(
          'sound_loudness',
          `The film measures ${l.loudness.integrated} LUFS; ${l.target} is what it aims at`,
          away > 0
            ? 'Turn its loudest parts down'
            : weak
              ? `It is already raised by ${MOST_BOOST_DB} dB, the most there is: its sounds are too quiet. ${BUS_WORDS[lead]} is the loudest of it; the call raises all buses by what is missing, so they stay as they are to each other`
              : `Single loud moments hold it down${pushed ? `, most of all ${pushed.name} at ${pushed.timecode}` : ''}: turn them down`,
          away < 0 && weak
            ? {
                call: {
                  operator: 'sound.mix_settings',
                  params: Object.fromEntries(
                    SOUND_BUSES.filter((b) => buses[b] !== undefined).map((b) => [b.toLowerCase(), level(b)]),
                  ),
                },
              }
            : (pushed?.at ?? {}),
        );
      }
      if (l.limited_db > PUSHED_DB && pushed)
        add(
          'sound_limited',
          `${pushed.name} at ${pushed.timecode} is pushed down by ${l.limited_db} dB to stay under the highest peak`,
          'Turn it down: pushed that far it sounds dull',
          pushed.at,
        );
    }
    for (const c of mixer.clipped()) {
      const s = strips.find((x) => x.strip.sound === c.sound);
      if (s)
        add(
          'sound_clipped',
          `The file '${c.name}' was recorded too loud: ${round(c.seconds * 1000)} ms of it are cut off flat`,
          'It crackles there however quiet it is played: import it again from a cleaner recording',
          { strip: s.strip.id, shot: s.strip.shot, frame: Math.max(0, Math.round(s.start)) },
        );
    }
    if (whole && l.unused.length)
      add(
        'sound_unused',
        `${l.unused.length} sounds of the project are played nowhere: ${l.unused.slice(0, 4).join(', ')}${l.unused.length > 4 ? ' …' : ''}`,
        'They only make the project larger: sound.remove_unused takes them out',
        { call: { operator: 'sound.remove_unused', params: {} } },
      );
    if (whole && outdatedDesign(doc))
      add(
        'sound_outdated',
        'The cut has changed since the sound of the picture was made',
        'Make it again: what was changed by hand stays (sound.design)',
        { call: { operator: 'sound.design', params: {} } },
      );
    return list;
  }

  /** What is heard where the limiter takes most away: the strip that plays there with the most of a bus. */
  function mostPushed(): { name: string; timecode: string; at: Partial<FilmFinding> } | null {
    const limit = mixer.measurement?.limit;
    if (!limit?.length) return null;
    let cell = 0;
    for (let c = 1; c < limit.length; c++) if (limit[c] < limit[cell]) cell = c;
    const frame = Math.min(film.length - 1, Math.floor(((cell * LIMIT_CELL) / SOUND_RATE) * fps));
    if (limit[cell] >= 1 || frame < from || frame >= to) return null;
    const step = Math.floor(((frame - from) / fps) * 10);
    const near = [step - 1, step, step + 1, step + 2];
    const bus = [...SOUND_BUSES].sort((a, b) => meanOf([b], near) - meanOf([a], near))[0];
    // of several the one that began last: a hit is over what goes on under it
    const s = strips
      .filter((x) => x.strip.bus === bus && x.start <= frame + 1 && x.start + x.length > frame)
      .sort((a, b) => b.start - a.start)[0];
    return {
      name: s
        ? `'${fitText(s.strip.name || doc.getSound(s.strip.sound!)?.name || bus, 40)}'`
        : 'the loudest moment',
      timecode: filmTimecode(frame, fps),
      at: { frame, strip: s?.strip.id ?? null, shot: filmShotAt(film, frame)?.shot.id ?? null },
    };
  }

  function unusedSounds(): string[] {
    const used = playedSounds(doc);
    return doc.listSounds().flatMap((s) => (used.has(s.id) ? [] : [s.name]));
  }

  /** Loudness of a bus under a line, against the line (dB). */
  function loudUnder(b: SoundBus, x: HeardSpeech): number {
    const a = Math.max(0, Math.floor(((x.frame - from) / fps) * 10));
    const at = Array.from({ length: Math.max(1, Math.round(x.seconds * 10)) }, (_, i) => a + i);
    const e = meanOf([b], at);
    return e > 0 && x.loudness !== null ? lufs(e) - x.loudness : -Infinity;
  }

  /** Film frame of a second of a strip's sound. */
  function placeIn(s: FilmStrip, second: number): number {
    return s.start + ((second - s.strip.offset) / Math.max(0.01, s.strip.speed)) * fps;
  }
}

const fitText = (text: string, most: number): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > most ? `${t.slice(0, most - 1).trimEnd()}…` : t;
};

// ---------------------------------------------------------------------------- the picture

/** Colours of the buses, display values. */
export const BUS_COLORS: Readonly<Record<SoundBus, readonly [number, number, number]>> = {
  DIALOGUE: [0.96, 0.78, 0.33],
  MUSIC: [0.7, 0.56, 0.95],
  EFFECTS: [0.95, 0.5, 0.33],
  AMBIENCE: [0.38, 0.74, 0.72],
};
const PAPER = [0.09, 0.095, 0.11];
const FIELD = [0.13, 0.135, 0.155];
const FAINT: readonly [number, number, number] = [0.55, 0.56, 0.6];
const LINE = [0.3, 0.31, 0.35];

const MARGIN = { left: 104, right: 10, top: 6, bottom: 6 };
const ROW = { time: 20, shots: 22, lane: 74, words: 20, level: 92, spectrum: 300, gap: 4 };
/** Samples looked at together: tells pitches from about 12 Hz apart. */
const WINDOW = 4096;
/** Windows a column takes the mean of, at most. */
const LOOKS = 3;
const LOW_HZ = 45;
const HIGH_HZ = 16000;
/**
 * Levels the colours of the spectrogram reach over (dB of a full-scale sine at 1 kHz). Sounds lose about
 * 3 dB with every octave: without that slope only the lows would be seen.
 */
const DARK_DB = -88;
const BRIGHT_DB = -18;
const SLOPE_DB = 3;
/** Loudness shown (LUFS). */
const LEVELS = [-54, -6] as const;

/** From dark to bright, evenly spaced: black, blue, violet, orange, pale yellow. */
const HEAT: readonly (readonly [number, number, number])[] = [
  [0.035, 0.035, 0.06],
  [0.11, 0.09, 0.3],
  [0.35, 0.1, 0.48],
  [0.66, 0.18, 0.43],
  [0.92, 0.38, 0.25],
  [0.99, 0.68, 0.25],
  [1, 0.97, 0.74],
];

function heat(share: number): [number, number, number] {
  const x = Math.min(0.99999, Math.max(0, share)) * (HEAT.length - 1);
  const i = Math.floor(x);
  const t = x - i;
  return [0, 1, 2].map((c) => HEAT[i][c] + (HEAT[i + 1][c] - HEAT[i][c]) * t) as [number, number, number];
}

/** Gathers what the picture shows while the sound goes by, so that a long stretch is never held whole. */
class Chart {
  private readonly columns: number;
  private readonly waves = new Map<SoundBus, { min: Float32Array; max: Float32Array; sum: Float64Array }>();
  private readonly spectrum = new PowerSpectrum(WINDOW);
  private readonly rows: Float64Array;
  /** Power by row, the highest pitch first, for every column. */
  private readonly power: Float32Array;
  /** First samples of the windows, in order, and how many belong to a column. */
  private readonly looks: number;
  private next = 0;
  /** The mix's two sides as one: the last window's worth before the block, and the block. */
  private readonly tail = new Float32Array(WINDOW + BLOCK);
  private readonly bins: Float64Array;

  constructor(
    private readonly samples: number,
    private readonly width: number,
  ) {
    this.columns = Math.max(64, Math.floor(width) - MARGIN.left - MARGIN.right);
    for (const b of SOUND_BUSES)
      this.waves.set(b, {
        min: new Float32Array(this.columns),
        max: new Float32Array(this.columns),
        sum: new Float64Array(this.columns),
      });
    this.rows = spectrumRows(ROW.spectrum, LOW_HZ, HIGH_HZ);
    this.power = new Float32Array(this.columns * ROW.spectrum);
    this.looks = Math.max(1, Math.min(LOOKS, Math.round(samples / this.columns / (WINDOW / 2))));
    this.bins = new Float64Array(this.spectrum.bins);
  }

  addBus(bus: SoundBus, part: readonly Float32Array[], at: number, n: number): void {
    const w = this.waves.get(bus)!;
    const k = this.columns / this.samples;
    for (let i = 0; i < n; i++) {
      const c = Math.min(this.columns - 1, Math.floor((at + i) * k));
      for (const side of part) {
        const v = side[i];
        if (v < w.min[c]) w.min[c] = v;
        if (v > w.max[c]) w.max[c] = v;
        w.sum[c] += v * v;
      }
    }
  }

  addMix(mix: readonly Float32Array[], at: number, n: number): void {
    const { tail } = this;
    for (let i = 0; i < n; i++) tail[WINDOW + i] = (mix[0][i] + mix[1][i]) / 2;
    // windows are centred on their place in the column; the last ones reach over the end
    const last = at + n >= this.samples;
    if (last) tail.fill(0, WINDOW + n);
    const total = this.columns * this.looks;
    for (; this.next < total; this.next++) {
      const middle = ((this.next + 0.5) * this.samples) / total;
      const first = Math.round(middle - WINDOW / 2);
      if (!last && first + WINDOW > at + n) break;
      this.spectrum.add(tail, first - at + WINDOW, this.bins);
      if (this.next % this.looks === this.looks - 1) this.keep(Math.floor(this.next / this.looks));
    }
    tail.copyWithin(0, n, n + WINDOW);
  }

  /** Puts the mean of the windows of a column into its rows. */
  private keep(column: number): void {
    const { bins, rows } = this;
    const per = SOUND_RATE / WINDOW;
    for (let r = 0; r < ROW.spectrum; r++) {
      const a = rows[r + 1] / per;
      const b = rows[r] / per;
      const lo = Math.ceil(a);
      const hi = Math.floor(b);
      let p = 0;
      if (hi >= lo) for (let i = lo; i <= hi; i++) p = Math.max(p, bins[i]);
      else {
        const m = (a + b) / 2;
        const i = Math.floor(m);
        p = bins[i] + (bins[i + 1] - bins[i]) * (m - i);
      }
      this.power[r * this.columns + column] = p / this.looks;
    }
    bins.fill(0);
  }

  draw(o: {
    film: FilmTimeline;
    listening: FilmListening;
    energies: readonly number[];
    buses: Partial<Record<SoundBus, number>>;
    heard: ReadonlySet<SoundBus>;
  }): RenderedImage {
    const { film, listening: l } = o;
    const { fps } = film;
    const lanes = SOUND_BUSES.filter((b) => o.buses[b] !== undefined);
    const words = l.lines.length > 0;
    let y = MARGIN.top;
    const row = (h: number): number => {
      const at = y;
      y += h + ROW.gap;
      return at;
    };
    const top = {
      time: row(ROW.time),
      shots: row(ROW.shots),
      words: words ? row(ROW.words) : 0,
      lanes: lanes.map((b) => [b, row(ROW.lane)] as const),
      level: row(ROW.level),
      spectrum: row(ROW.spectrum),
    };
    const height = y - ROW.gap + MARGIN.bottom;
    const image = flatPicture(this.columns + MARGIN.left + MARGIN.right, height, PAPER);
    const W = this.columns;
    const X = MARGIN.left;
    const xOf = (frame: number): number => X + ((frame - l.from) / Math.max(1, l.to - l.from)) * W;
    const side = (text: string, at: number, h: number, color = FAINT) =>
      drawLabel(image, text, { x: 0, y: at, w: X - 8, h }, { align: 'RIGHT', color });

    // time
    const seconds = (l.to - l.from) / fps;
    const every = [0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => (W * s) / seconds >= 90) ?? 120;
    side('time', top.time, ROW.time);
    for (let s = Math.ceil(l.from / fps / every) * every; s * fps < l.to; s += every) {
      const x = xOf(s * fps);
      fillRect(image, { x, y: top.time + ROW.time - 5, w: 1, h: 5 }, FAINT);
      const text = `${Math.floor(s / 60)}:${(s % 60).toFixed(every < 1 ? 1 : 0).padStart(every < 1 ? 4 : 2, '0')}`;
      if (x + 60 < X + W) drawLabel(image, text, { x: Math.round(x) + 2, y: top.time, w: 60, h: ROW.time });
    }

    // shots
    side('shot', top.shots, ROW.shots);
    const cuts: number[] = [];
    film.shots.forEach((s, i) => {
      if (s.start >= l.to || s.start + s.length <= l.from) return;
      const x0 = Math.max(X, Math.round(xOf(s.start)));
      const x1 = Math.min(X + W, Math.round(xOf(s.start + s.length)));
      fillRect(
        image,
        { x: x0, y: top.shots, w: x1 - x0, h: ROW.shots },
        i % 2 ? [0.22, 0.24, 0.3] : [0.29, 0.31, 0.38],
      );
      if (s.start > l.from) cuts.push(x0);
      // a narrow one keeps the end of its name, which tells it from its neighbours
      const room = x1 - x0 - 4;
      const name = [s.shot.name, s.shot.name.split(/[-_ ]/).pop()!].find(
        (t) => t && fitLabel(t, room, ROW.shots, 0.62) === t,
      );
      if (name)
        drawLabel(image, name, { x: x0 + 2, y: top.shots, w: x1 - x0 - 2, h: ROW.shots }, { size: 0.62 });
    });

    // what is said
    if (words) {
      side('lines', top.words, ROW.words);
      l.lines.forEach((x, i) => {
        const x0 = Math.max(X, Math.round(xOf(x.frame)));
        const x1 = Math.min(X + W, Math.round(xOf(x.frame + x.seconds * fps)));
        if (x1 <= x0) return;
        const buried = x.above !== null && x.above < CLEAR_DB;
        fillRect(
          image,
          { x: x0, y: top.words, w: x1 - x0, h: ROW.words },
          buried ? [0.75, 0.2, 0.18] : [0.4, 0.33, 0.14],
        );
        const next = l.lines[i + 1];
        const room = Math.min(X + W, next ? xOf(next.frame) : X + W) - x0 - 4;
        const text = fitLabel(`${x.speaker ? `${x.speaker}: ` : ''}${x.text}`, room, ROW.words, 0.62);
        if (text && room > 24)
          drawLabel(
            image,
            text,
            { x: x0 + 2, y: top.words, w: Math.floor(room), h: ROW.words },
            { size: 0.62 },
          );
      });
    }

    // the buses: what is quiet is drawn larger than it is, or it would not be seen
    const tall = (v: number): number => Math.sign(v) * Math.sqrt(Math.min(1, Math.abs(v)));
    const per = this.samples / W;
    for (const [b, at] of top.lanes) {
      const color = BUS_COLORS[b];
      const dim = o.heard.has(b) ? 1 : 0.4;
      fillRect(image, { x: X, y: at, w: W, h: ROW.lane }, FIELD);
      const mid = at + ROW.lane / 2;
      const half = ROW.lane / 2 - 1;
      const w = this.waves.get(b)!;
      for (let c = 0; c < W; c++) {
        const hi = tall(w.max[c]) * half;
        const lo = tall(w.min[c]) * half;
        const body = tall(Math.sqrt(w.sum[c] / per / 2)) * half;
        if (hi - lo >= 0.5) {
          fillRect(image, { x: X + c, y: mid - hi, w: 1, h: Math.max(1, hi - lo) }, color, 0.5 * dim);
          fillRect(image, { x: X + c, y: mid - body, w: 1, h: Math.max(1, 2 * body) }, color, dim);
        }
      }
      fillRect(image, { x: X, y: Math.floor(mid), w: W, h: 1 }, color, 0.35 * dim);
      side(b.toLowerCase(), at + ROW.lane / 2 - 20, 20, [color[0], color[1], color[2]]);
      side(`${o.buses[b]} LUFS`, at + ROW.lane / 2, 18);
    }

    // how loud it is
    const loud = (v: number): number =>
      top.level +
      ROW.level * (1 - (Math.min(LEVELS[1], Math.max(LEVELS[0], v)) - LEVELS[0]) / (LEVELS[1] - LEVELS[0]));
    fillRect(image, { x: X, y: top.level, w: W, h: ROW.level }, FIELD);
    for (const v of [-48, -36, -24, -12]) {
      fillRect(image, { x: X, y: loud(v), w: W, h: 1 }, LINE);
      if (v < -12) side(`${v}`, Math.round(loud(v)) - 8, 16);
    }
    const e = o.energies;
    let before = -1;
    for (let c = 0; c < W; c++) {
      const mid = ((c + 0.5) * per) / STEP;
      const i = Math.max(0, Math.min(e.length - 1, Math.floor(mid)));
      const near = [i - 1, i, i + 1, i + 2].map((j) => e[Math.max(0, Math.min(e.length - 1, j))] ?? 0);
      const v = lufs(near.reduce((a, b) => a + b, 0) / 4);
      const at = Math.round(loud(v));
      fillRect(image, { x: X + c, y: at, w: 1, h: top.level + ROW.level - at }, [0.45, 0.62, 0.86], 0.35);
      const a = before < 0 ? at : Math.min(before, at);
      const b = before < 0 ? at : Math.max(before, at);
      fillRect(image, { x: X + c, y: a, w: 1, h: b - a + 2 }, [0.62, 0.8, 1]);
      before = at;
    }
    for (let x = X; x < X + W; x += 12)
      fillRect(image, { x, y: loud(l.target), w: Math.min(7, X + W - x), h: 1 }, [0.5, 0.95, 0.55]);
    side('loudness', top.level - 2, 18, [0.62, 0.8, 1]);

    // what it is made of
    const table = Array.from({ length: 256 }, (_, i) => heat(i / 255).map((v) => Math.round(v * 255)));
    for (let r = 0; r < ROW.spectrum; r++) {
      const tilt = SLOPE_DB * Math.log2(this.rows[r] / 1000);
      for (let c = 0; c < W; c++) {
        const db = 10 * Math.log10(this.power[r * W + c] + 1e-12) + tilt;
        const color =
          table[Math.max(0, Math.min(255, Math.round((255 * (db - DARK_DB)) / (BRIGHT_DB - DARK_DB))))];
        image.data.set(color, ((top.spectrum + r) * image.width + X + c) * 4);
      }
    }
    for (const [hz, name] of [
      [100, '100 Hz'],
      [300, '300'],
      [1000, '1 kHz'],
      [3000, '3 kHz'],
      [10000, '10 kHz'],
    ] as const) {
      const at = top.spectrum + (ROW.spectrum * Math.log(HIGH_HZ / hz)) / Math.log(HIGH_HZ / LOW_HZ);
      fillRect(image, { x: X, y: at, w: W, h: 1 }, [1, 1, 1], 0.12);
      side(name, Math.round(at) - 9, 18);
    }
    const down = top.spectrum + ROW.spectrum - top.shots;
    for (const x of cuts) fillRect(image, { x, y: top.shots, w: 1, h: down }, [1, 1, 1], 0.28);
    return image;
  }
}
