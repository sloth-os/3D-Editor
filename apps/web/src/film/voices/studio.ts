import { batch, computed, signal, type ReadonlySignal } from '@preact/signals';
import {
  base64Encode,
  dbToGain,
  METER_MARKS,
  mannerOfWords,
  NoTakeError,
  readyTake,
  SPOKEN_LEVEL,
  spokenKey,
  takeNotes,
  voiceLines,
  writeWav,
  type PcmSound,
  type ReadyTake,
  type SoundData,
  type VoiceLine,
} from '@3d-editor/core';
import { toast, workspace } from '../../app/store';
import { readStorage, writeStorage } from '../../app/safe-storage';
import { run } from '../../editor/editor';
import { transportOf } from '../../playback/transport';
import type { ProjectSession } from '../../project/session';
import { filmRevisionOf } from '../../project/revisions';
import { telemetry } from '../../telemetry/telemetry';
import { showMain } from '../../ui/panels';
import { MicError, microphones, openMicrophone, type MicDevice, type Microphone } from './microphone';

/*
 * The studio a voice is recorded in (docs/film-interface.md, "Recording the voices"): which line is spoken,
 * the microphone, the count before it while the picture runs up to the line, the recording, and the take that
 * is looked at before it is kept. The page (VoicesPage.tsx) only shows it.
 */

export type StudioState = 'IDLE' | 'OPENING' | 'COUNT' | 'RECORDING' | 'REVIEW';

/** A recording that is not kept yet. */
export interface Review {
  line: VoiceLine;
  recording: PcmSound;
  /** As the film would take it with these ends (seconds of the recording; null: as found). */
  ready: ReadyTake;
  from: number | null;
  to: number | null;
  notes: string[];
  /** Seconds the first word came after its place in the picture. */
  late: number;
}

export interface VoiceSettingsOfPage {
  /** Id of the microphone; '' the browser's choice. */
  device: string;
  /** Whether the film's other sounds are heard while somebody records: only with headphones. */
  hear: boolean;
  /** The recording stops by itself when the line has been said. */
  stop: boolean;
  /** A take keeps the moment it was spoken at against the picture, else it begins where the line does. */
  timing: boolean;
}

const SETTINGS_KEY = 'film.voices';
const DEFAULTS: VoiceSettingsOfPage = { device: '', hear: false, stop: true, timing: false };

/** Seconds the picture runs up to the line. */
export const COUNT_S = 3;
/** Seconds before the line from which the recording is kept: a breath, and the room to compare the voice with. */
const BEFORE_S = 0.8;
/** Seconds of silence after the line that stop the recording. */
const QUIET_S = 1.5;
/**
 * A page that hangs this long (s) twice, or four times as long at once, cannot play the picture and count as
 * well. (Once it may: the first picture is made ready.)
 */
const HANGS_S = 0.5;
/** The longest recording (s). */
const LONGEST_S = 90;

export const lineKey = (l: Pick<VoiceLine, 'scene' | 'line'>): string => `${l.scene}#${l.line}`;

function savedSettings(): VoiceSettingsOfPage {
  try {
    const v: unknown = JSON.parse(readStorage(SETTINGS_KEY) ?? '{}');
    return v && typeof v === 'object' ? { ...DEFAULTS, ...v } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

/** Listens for somebody speaking and for the silence after it. */
export class Hearing {
  private room = 0;
  private pieces = 0;
  private loud = 0;
  private last = -Infinity;
  /** Until when it has listened: later than that a busy page knows nothing yet. */
  private until = -Infinity;
  /** Whether somebody has spoken since `from`. */
  spoke = false;

  constructor(private from: number) {}

  setStart(at: number): void {
    this.from = at;
  }

  hear(piece: Float32Array, at: number): void {
    this.until = at;
    let e = 0;
    for (const v of piece) e += v * v;
    const level = Math.sqrt(e / piece.length);
    if (at < this.from - 0.3) {
      // the room while nobody speaks: its mean, slowly
      this.pieces++;
      this.room += (level - this.room) / Math.min(30, this.pieces);
      return;
    }
    if (level > Math.max(this.room * dbToGain(9), dbToGain(-48))) {
      this.last = at;
      if (++this.loud >= 5) this.spoke = true;
    }
  }

  /** Seconds since the last word; 0 while nobody has spoken yet. */
  quiet(): number {
    return this.spoke ? this.until - this.last : 0;
  }
}

export interface StudioHost {
  open: (device: string | null) => Promise<Microphone>;
  devices: () => Promise<MicDevice[]>;
}

export class Studio {
  readonly state = signal<StudioState>('IDLE');
  /** The line that is shown. */
  readonly at = signal<string | null>(null);
  /** Only this speaker's lines are gone through; '': everybody's. */
  readonly who = signal('');
  /** What does not work, in words the person can act on. */
  readonly trouble = signal<string | null>(null);
  readonly mic = signal<Microphone | null>(null);
  readonly devices = signal<MicDevice[]>([]);
  readonly settings = signal(savedSettings());
  /** The picture stands still while somebody records: asked for, or because this device draws it too slowly. */
  readonly still = signal(false);
  /** It was the device. */
  readonly tooSlow = signal(false);
  readonly review = signal<Review | null>(null);
  /** The last recording that was not kept: thrown away by mistake it can be fetched back. */
  readonly dropped = signal<Review | null>(null);
  /** Seconds until the line begins (negative: since it did), while somebody records. */
  readonly clock = signal(0);
  /** All lines of the script with their voices. */
  readonly told: ReadonlySignal<{ lines: VoiceLine[]; lost: SoundData[] }>;
  readonly lines: ReadonlySignal<VoiceLine[]>;
  readonly line: ReadonlySignal<VoiceLine | null>;

  private follow: ReturnType<typeof setInterval> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private take: {
    line: VoiceLine;
    /** Time of the microphone's clock at which the line begins; null: not known yet. */
    begins: number | null;
    hearing: Hearing;
    restore: () => void;
  } | null = null;
  private turn = 0;
  /** The recording whose last samples are awaited. */
  private ending: object | null = null;

  constructor(
    readonly s: ProjectSession,
    private readonly host: StudioHost = { open: openMicrophone, devices: microphones },
  ) {
    const revision = filmRevisionOf(s);
    this.told = computed(() => {
      void revision.value;
      return voiceLines(s.doc, { film: transportOf(s).cut.value.film });
    });
    this.lines = computed(() => {
      const who = this.who.value;
      return this.told.value.lines.filter((l) => !who || l.speaker === who);
    });
    this.line = computed(() => {
      const list = this.lines.value;
      return list.find((l) => lineKey(l) === this.at.value) ?? list[0] ?? null;
    });
  }

  set(patch: Partial<VoiceSettingsOfPage>): void {
    const device = this.settings.peek().device;
    this.settings.value = { ...this.settings.peek(), ...patch };
    writeStorage(SETTINGS_KEY, JSON.stringify(this.settings.peek()));
    if (patch.device !== undefined && patch.device !== device && this.mic.peek()) {
      this.closeMic();
      void this.listen();
    }
  }

  get busy(): boolean {
    const s = this.state.peek();
    return s === 'OPENING' || s === 'COUNT' || s === 'RECORDING';
  }

  // ---------------------------------------------------------------- the lines

  choose(l: Pick<VoiceLine, 'scene' | 'line'>): void {
    if (this.busy) return;
    this.discard();
    this.trouble.value = null;
    this.at.value = lineKey(l);
    this.show();
  }

  step(by: 1 | -1): void {
    const list = this.lines.peek();
    const i = list.findIndex((l) => l === this.line.peek());
    const next = list[i + by];
    if (next) this.choose(next);
  }

  /** The next line without a take, from this one on and round. */
  next(): void {
    const list = this.lines.peek();
    const i = list.findIndex((l) => l === this.line.peek());
    const open = [...list.slice(i + 1), ...list.slice(0, Math.max(0, i))].find((l) => l.voice !== 'TAKE');
    if (open) this.choose(open);
    else
      toast(
        this.who.peek() ? `${this.who.peek()} has a take for every line` : 'Every line has a take',
        'info',
      );
  }

  /** Film frame at which the first word of a line belongs. */
  private wordAt(l: VoiceLine): number | null {
    return l.strip?.speech ?? l.place?.start ?? null;
  }

  /** Shows the picture the line begins with. */
  show(): void {
    const l = this.line.peek();
    const at = l && this.wordAt(l);
    if (at === null || this.busy) return;
    const t = transportOf(this.s);
    t.pause();
    if (!this.s.view.filmView.peek()) this.s.view.filmView.value = true;
    t.seek(at);
  }

  /** Plays the line with its picture, a moment before and after it. */
  play(l = this.line.peek()): void {
    const at = l && this.wordAt(l);
    if (!l || at === null || this.busy) return;
    const t = transportOf(this.s);
    if (t.playing.peek()) return t.pause();
    const { fps, length } = t.film;
    const end = l.strip ? l.strip.start + l.strip.length : at + (l.place?.length ?? fps);
    this.playing(Math.max(0, at - fps), Math.min(length, end + fps * 0.8));
  }

  private playing(from: number, to: number): void {
    const t = transportOf(this.s);
    const { range, loop } = t;
    const before = [range.peek(), loop.peek()] as const;
    batch(() => {
      range.value = [Math.floor(from), Math.ceil(to)];
      loop.value = false;
    });
    t.play({ from: Math.floor(from), speed: 1 });
    // (the range is read when it starts to play)
    batch(() => {
      range.value = before[0];
      loop.value = before[1];
    });
  }

  // ---------------------------------------------------------------- the microphone

  /** Opens the microphone without recording: the meter shows whether it hears somebody. */
  async listen(): Promise<boolean> {
    if (this.mic.peek()) return true;
    const turn = ++this.turn;
    this.state.value = 'OPENING';
    this.trouble.value = null;
    try {
      const mic = await this.host.open(this.settings.peek().device || null);
      if (turn !== this.turn) {
        mic.close();
        return false;
      }
      mic.onPiece = (piece, at) => this.take?.hearing.hear(piece, at);
      const stop = mic.lost.subscribe((lost) => {
        if (!lost) return;
        queueMicrotask(() => {
          stop();
          void this.unplugged();
        });
      });
      this.mic.value = mic;
      this.state.value = this.review.peek() ? 'REVIEW' : 'IDLE';
      this.devices.value = await this.host.devices();
      return true;
    } catch (e) {
      if (turn === this.turn) {
        this.state.value = this.review.peek() ? 'REVIEW' : 'IDLE';
        this.trouble.value = e instanceof MicError ? e.message : new MicError('FAILED').message;
        const why = e instanceof MicError ? `${e.trouble} ${e.said}` : String(e);
        telemetry.log('WARN', `microphone not opened: ${why}`);
      }
      return false;
    }
  }

  closeMic(): void {
    this.turn++;
    this.mic.peek()?.close();
    this.mic.value = null;
    if (this.state.peek() === 'OPENING') this.state.value = 'IDLE';
  }

  private async unplugged(): Promise<void> {
    const mic = this.mic.peek();
    const recording = this.state.peek() === 'RECORDING';
    if (recording)
      await this.stop('The microphone was disconnected while it recorded: this is what it had heard.');
    else this.cancel();
    if (this.mic.peek() !== mic) return;
    this.closeMic();
    if (!this.review.peek())
      this.trouble.value = 'The microphone was disconnected. Plug it in and press Record again.';
  }

  // ---------------------------------------------------------------- recording

  /** Counts three while the picture runs up to the line, then records it. */
  async record(): Promise<void> {
    const line = this.line.peek();
    if (!line || this.busy) return;
    this.discard();
    this.trouble.value = null;
    transportOf(this.s).pause();
    if (!(await this.listen())) return;
    const mic = this.mic.peek();
    if (!mic || this.busy) return;
    const { hear } = this.settings.peek();
    const t = transportOf(this.s);
    const { fps, length } = t.film;
    const at = this.wordAt(line);
    const shows = at !== null && length > 0;
    const word = at ?? 0;
    let runs = shows && !this.still.peek();
    if (shows && !runs) this.show();
    const muted = t.muted.peek();
    if (!hear) t.muted.value = true;
    t.without.value = line.strip ? [line.strip.id] : [];
    this.take = {
      line,
      begins: null,
      hearing: new Hearing(mic.now() + COUNT_S),
      restore: () => {
        t.pause();
        t.muted.value = muted;
        t.without.value = [];
      },
    };
    const take = this.take;
    batch(() => {
      this.clock.value = COUNT_S;
      this.state.value = 'COUNT';
    });
    const pressed = mic.now();
    mic.start();
    let from = 0;
    let rolling = false;
    let before = pressed;
    let hung = 0;
    // a line at the very beginning of the film has no picture to run up to it: it waits for its turn
    const roll = runs ? Math.min(COUNT_S, word / fps) : 0;
    const tick = () => {
      if (this.take !== take) return;
      const now = mic.now();
      const gap = now - before;
      before = now;
      if (gap > HANGS_S) hung += gap > 4 * HANGS_S ? 2 : 1;
      if (runs && rolling && hung >= 2 && this.state.peek() === 'COUNT') {
        // whoever is to speak needs the count more than a picture that comes too late: counted again without it
        runs = false;
        t.pause();
        t.seek(word);
        batch(() => {
          this.still.value = true;
          this.tooSlow.value = true;
        });
        // (the picture it stands at is drawn meanwhile)
        take.begins = now + COUNT_S + Math.min(3, gap);
        take.hearing.setStart(take.begins);
      }
      if (runs && !rolling && now - pressed >= COUNT_S - roll) {
        rolling = true;
        from = Math.floor(word - roll * fps);
        const until = line.until
          ? (line.strip?.start ?? line.place!.start) + line.until.shot
          : word + 2 * fps;
        const said = word + (line.strip?.length ?? line.place?.length ?? fps);
        this.playing(from, Math.min(length, Math.max(until, said) + fps));
      }
      if (take.begins === null) {
        if (!runs) take.begins = pressed + COUNT_S;
        else if (rolling && t.playing.peek()) {
          // (the first picture may wait for its sound: only what has moved tells the time)
          const p = t.player.position();
          if (p > 0) take.begins = now + (word - from - p) / fps;
        }
        if (take.begins !== null) take.hearing.setStart(take.begins);
      }
      const left = (take.begins ?? pressed + COUNT_S) - now;
      this.clock.value = left;
      if (left <= 0 && this.state.peek() === 'COUNT') this.state.value = 'RECORDING';
      if (this.state.peek() !== 'RECORDING') return;
      const { stop } = this.settings.peek();
      if (stop && take.hearing.quiet() > QUIET_S) void this.stop();
      else if (-left > LONGEST_S)
        void this.stop(`A recording has at most ${LONGEST_S} seconds: it was stopped.`);
      else if (stop && !take.hearing.spoke && -left > Math.max(8, 2 * lineSeconds(line, fps) + 5))
        void this.stop();
    };
    this.timer = setInterval(tick, 40);
    tick();
  }

  private end(): Promise<{ sound: PcmSound; began: number }> | null {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const got = this.take ? (this.mic.peek()?.stop() ?? null) : null;
    this.take?.restore();
    this.take = null;
    return got;
  }

  /** Stops without a take. */
  cancel(why: string | null = null): void {
    void this.end();
    this.ending = null;
    if (this.state.peek() === 'OPENING') this.turn++;
    this.state.value = 'IDLE';
    this.show();
    if (why) this.trouble.value = why;
  }

  /** Ends the recording and makes a take of it; `why`: it was not the person who ended it. */
  async stop(why: string | null = null): Promise<void> {
    if (this.ending) return;
    const { take } = this;
    if (this.state.peek() === 'COUNT' || !take) return this.cancel(why);
    if (this.state.peek() !== 'RECORDING') return;
    this.ending = take;
    const got = await this.end();
    // (thrown away meanwhile)
    if (this.ending !== take) return;
    this.ending = null;
    if (!got) return this.cancel(why);
    const { sound, began } = got;
    const begins = (take.begins ?? began) - began;
    const cut = Math.max(0, begins - BEFORE_S);
    const recording = {
      rate: sound.rate,
      channels: sound.channels.map((c) => c.slice(Math.round(cut * sound.rate))),
    };
    this.look(take.line, recording, begins - cut, why);
  }

  /** Shows a recording before it is kept; `begins`: the second at which the line's place is. */
  private look(line: VoiceLine, recording: PcmSound, begins: number, why: string | null): void {
    const span = telemetry.startSpan('film.take', {
      'take.seconds': recording.channels[0].length / recording.rate,
    });
    try {
      const ready = readyTake(recording, optionsOf(line));
      this.review.value = {
        line,
        recording,
        ready,
        from: null,
        to: null,
        notes: [...(why ? [why] : []), ...takeNotes(ready)],
        late: ready.cut + ready.said[0] - begins,
      };
      this.state.value = 'REVIEW';
      this.show();
      span.setOk().end();
    } catch (e) {
      span.setError(e instanceof Error ? e.message : String(e)).end();
      this.state.value = 'IDLE';
      this.show();
      this.trouble.value =
        e instanceof NoTakeError
          ? [why, e.message].filter(Boolean).join(' ')
          : 'The recording could not be read.';
      if (!(e instanceof NoTakeError)) throw e;
    }
  }

  /** Sets the ends of the recording that is looked at, in seconds of it. */
  cut(from: number, to: number): void {
    const r = this.review.peek();
    if (!r) return;
    try {
      const ready = readyTake(r.recording, { ...optionsOf(r.line), from, to });
      this.review.value = { ...r, ready, from, to, notes: takeNotes(ready) };
    } catch (e) {
      if (!(e instanceof NoTakeError)) throw e;
    }
  }

  /** Lets the recording that is looked at be heard by itself. */
  hear(): void {
    const r = this.review.peek();
    if (r) this.listenTo(r.ready.sound, r.ready.from, r.ready.to);
  }

  /** Plays the recording that is looked at with the picture, in place of what says the line now. */
  watch(): void {
    const r = this.review.peek();
    const word = r && this.wordAt(r.line);
    if (!r || word === null) return this.hear();
    const t = transportOf(this.s);
    if (t.playing.peek()) return t.pause();
    const { fps, length } = t.film;
    const { sound, said, from, to } = r.ready;
    const late = this.settings.peek().timing ? r.late : 0;
    const begins = word + (late - (said[0] - from)) * fps;
    const start = Math.floor(Math.max(0, begins - 0.7 * fps));
    t.without.value = r.line.strip ? [r.line.strip.id] : [];
    this.playing(start, Math.min(length, begins + (to - from + 0.7) * fps));
    let heard = false;
    this.follow = setInterval(() => {
      if (!t.playing.peek()) {
        t.player.playOnce();
        return this.unfollow();
      }
      const at = (start + t.player.position() - begins) / fps;
      if (heard || at < 0) return;
      heard = true;
      this.sounds(sound, from + at, to);
    }, 15);
  }

  private unfollow(): void {
    if (!this.follow) return;
    clearInterval(this.follow);
    this.follow = null;
    transportOf(this.s).without.value = [];
  }

  listenTo(sound: PcmSound, from: number, to: number): void {
    transportOf(this.s).pause();
    this.unfollow();
    this.sounds(sound, from, to);
  }

  private sounds(sound: PcmSound, from: number, to: number): void {
    transportOf(this.s).player.playOnce(
      sound.channels.map((c) => c.slice(Math.round(from * sound.rate), Math.round(to * sound.rate))),
      sound.rate,
    );
  }

  /**
   * Where a line is now: the script may have been written on since it was recorded. The same words of the same
   * speaker, the nearest ones first; else the line in its place, when that speaker still says it.
   */
  private whereNow(line: VoiceLine): VoiceLine | null {
    const { lines } = this.told.peek();
    const was = lines.findIndex((l) => lineKey(l) === lineKey(line));
    const spoken = spokenKey(line.speaker, line.text);
    const far = (l: VoiceLine) => (l.scene === line.scene ? Math.abs(l.line - line.line) : 1e6);
    const [same] = lines
      .filter((l) => spokenKey(l.speaker, l.text) === spoken)
      .sort((a, b) => far(a) - far(b));
    return same ?? (lines[was]?.speaker === line.speaker ? lines[was] : null);
  }

  /** Lays the recording onto its line: one step to undo. */
  keep(): boolean {
    const r = this.review.peek();
    if (!r) return false;
    const line = this.whereNow(r.line);
    if (!line) {
      this.trouble.value = `${r.line.speaker} does not say “${r.line.text}” in the script any more.`;
      return false;
    }
    const { timing } = this.settings.peek();
    const ok = run('sound.take', {
      scene: line.scene,
      line: line.line,
      data_base64: base64Encode(writeWav(r.recording, 'S24')),
      ...(r.from === null ? {} : { from: r.from }),
      ...(r.to === null ? {} : { to: r.to }),
      ...(timing ? { shift: Math.round(Math.max(-10, Math.min(10, r.late)) * 1000) / 1000 } : {}),
    });
    if (ok) {
      this.discard();
      this.dropped.value = null;
      this.at.value = lineKey(line);
    }
    return ok;
  }

  bringBack(): void {
    const r = this.dropped.peek();
    if (!r || this.busy) return;
    batch(() => {
      this.dropped.value = null;
      this.review.value = r;
      this.state.value = 'REVIEW';
    });
  }

  discard(): void {
    const r = this.review.peek();
    if (!r) return;
    this.dropped.value = r;
    if (this.follow) transportOf(this.s).pause();
    this.unfollow();
    transportOf(this.s).player.playOnce();
    this.review.value = null;
    if (this.state.peek() === 'REVIEW') this.state.value = 'IDLE';
  }

  /** The page was hidden: browsers slow it down, and a recording would get holes. */
  hidden(): void {
    if (this.state.peek() === 'COUNT') this.cancel('The page was hidden, so nothing was recorded.');
    else if (this.state.peek() === 'RECORDING')
      void this.stop('The page was hidden while it recorded: this is what was heard until then.');
  }

  /** The page is left: nothing records on, and the microphone's light goes out. */
  leave(): void {
    if (this.busy) this.cancel();
    this.closeMic();
  }
}

const lineSeconds = (l: VoiceLine, fps: number): number =>
  (l.strip?.length ?? l.place?.length ?? 3 * fps) / Math.max(1, fps);

/** How a line is made ready: as sound.take does it. */
const optionsOf = (l: VoiceLine) => ({ text: l.text, level: SPOKEN_LEVEL[mannerOfWords(l.how).delivery] });

/** Where a level lies on the meter, 0…1: from −60 dB to full scale. */
export const onMeter = (peak: number): number =>
  Math.max(0, Math.min(1, 1 + (20 * Math.log10(Math.max(1e-6, peak))) / 60));

/** What the meter says of a voice in words. */
export const meterWord = (peak: number): 'quiet' | 'good' | 'loud' =>
  peak >= METER_MARKS.loud ? 'loud' : peak >= METER_MARKS.quiet ? 'good' : 'quiet';

const studios = new WeakMap<object, Studio>();

/** The studio of an open project. */
export function studioOf(s: ProjectSession, host?: StudioHost): Studio {
  let t = studios.get(s.view);
  if (!t) studios.set(s.view, (t = new Studio(s, host)));
  return t;
}

/** Opens the Voices page at a line: that a strip says, or the first one of a scene. */
export function openVoices(s: ProjectSession, at: { strip?: string; scene?: string | null } = {}): void {
  const studio = studioOf(s);
  const { lines } = studio.told.peek();
  const line =
    lines.find((l) => at.strip !== undefined && l.strip?.id === at.strip) ??
    lines.find((l) => at.scene != null && l.scene === at.scene);
  if (line) {
    studio.who.value = '';
    studio.at.value = lineKey(line);
  }
  workspace.value = 'Story';
  showMain('Story', 'voices');
}
