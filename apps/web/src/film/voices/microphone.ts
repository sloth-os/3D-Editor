import { signal, type Signal } from '@preact/signals';
import { SOUND_RATE, type PcmSound } from '@3d-editor/core';

/*
 * The browser's microphone as a recorder of voices: uncompressed samples at the film's rate, without what
 * browsers do to a voice for telephoning (echo cancelling, noise suppression, automatic level: they colour
 * it). Nothing is sent anywhere: the samples stay in the page until a take is kept.
 */

export type MicTrouble = 'REFUSED' | 'DISMISSED' | 'SYSTEM' | 'NONE' | 'IN_USE' | 'NOT_SECURE' | 'FAILED';

/** What to do about each, in words. */
export const MIC_TROUBLE: Readonly<Record<MicTrouble, string>> = {
  REFUSED:
    'The browser does not let this page use the microphone. Press the sign beside the address (a lock or a microphone), allow the microphone, then press Record again.',
  DISMISSED:
    'The browser’s question was closed without an answer. Press Record again and allow the microphone.',
  SYSTEM:
    'The computer does not let the browser use the microphone. Allow it in the system’s privacy settings, then press Record again.',
  NONE: 'No microphone was found. Plug one in or switch it on, then press Record again. A recorded file can be dropped on the line instead.',
  IN_USE:
    'The microphone does not answer: another program may be using it. Close that program, or choose another microphone, then press Record again.',
  NOT_SECURE:
    'Browsers give the microphone only to pages with a secure address (https://, or this computer itself). A recorded file can be dropped on the line instead.',
  FAILED: 'The microphone could not be opened. Choose another one, or reload the page.',
};

export class MicError extends Error {
  constructor(
    readonly trouble: MicTrouble,
    /** What the browser said, for the log. */
    readonly said = '',
  ) {
    super(MIC_TROUBLE[trouble]);
  }
}

/** Which trouble an error of the browser is. */
export function troubleOf(e: unknown): MicTrouble {
  const { name = '', message = '' } = (e ?? {}) as { name?: string; message?: string };
  if (name === 'NotAllowedError')
    return /system/i.test(message) ? 'SYSTEM' : /dismiss/i.test(message) ? 'DISMISSED' : 'REFUSED';
  if (name === 'SecurityError') return 'NOT_SECURE';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError')
    return 'NONE';
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError') return 'IN_USE';
  return 'FAILED';
}

export interface MicDevice {
  id: string;
  label: string;
}

/** The microphones there are. Their names are known once the person has allowed one. */
export async function microphones(): Promise<MicDevice[]> {
  const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
  return all
    .filter((d) => d.kind === 'audioinput' && d.deviceId && d.label)
    .map((d) => ({ id: d.deviceId, label: d.label }));
}

/** A microphone that is open. Times are seconds of its own clock. */
export interface Microphone {
  readonly device: MicDevice;
  /** Highest sample of the last moments (0…1), falling slowly as the eye wants it. */
  readonly level: Signal<number>;
  /** It was unplugged or switched off. */
  readonly lost: Signal<boolean>;
  now(): number;
  /** Keeps what it hears from now on. */
  start(): void;
  /**
   * What it heard since `start` until now, and when that began. It waits for the last samples: a page that
   * was busy has not taken in yet what was said meanwhile.
   */
  stop(): Promise<{ sound: PcmSound; began: number }>;
  /** Every piece it hears, for who listens for silence. */
  onPiece: ((piece: Float32Array, at: number) => void) | null;
  close(): void;
}

/**
 * Passes on what comes in, in pieces of 1024 samples with the time of their first one. Asked for the end, it
 * passes on the piece it has begun and then says so.
 */
const CAPTURE = `
registerProcessor('capture', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(1024);
    this.n = 0;
    this.at = 0;
    this.port.onmessage = ({ data }) => {
      if (this.n) this.port.postMessage({ piece: this.piece.slice(0, this.n), at: this.at });
      this.n = 0;
      this.port.postMessage({ end: data });
    };
  }
  process([input]) {
    const x = input[0];
    if (!x) return true;
    if (!this.n) this.at = currentTime;
    // (a render quantum has 128 samples: a piece ends with one)
    this.piece.set(x, this.n);
    this.n += x.length;
    if (this.n >= 1024) {
      this.port.postMessage({ piece: this.piece, at: this.at }, [this.piece.buffer]);
      this.piece = new Float32Array(1024);
      this.n = 0;
    }
    return true;
  }
});`;

/** Longest wait for the last samples (ms): a microphone that is gone may not answer. */
const LAST_MS = 2000;

/** Falls by this much a piece (21 ms): 26 dB a second. */
const FALL = 10 ** (-0.55 / 20);

/** Opens a microphone (null: the browser's own choice); asks the person for leave when it must. */
export async function openMicrophone(id: string | null): Promise<Microphone> {
  if (!navigator.mediaDevices?.getUserMedia)
    throw new MicError(window.isSecureContext ? 'NONE' : 'NOT_SECURE');
  let stream: MediaStream;
  const wanted = (exact: string | null): MediaStreamConstraints => ({
    audio: {
      ...(exact ? { deviceId: { exact } } : {}),
      channelCount: { ideal: 1 },
      sampleRate: { ideal: SOUND_RATE },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });
  try {
    stream = await navigator.mediaDevices.getUserMedia(wanted(id)).catch((e: unknown) => {
      // the one chosen last time is not there today
      if (id && troubleOf(e) === 'NONE') return navigator.mediaDevices.getUserMedia(wanted(null));
      throw e;
    });
  } catch (e) {
    throw new MicError(troubleOf(e), String(e));
  }
  const [track] = stream.getAudioTracks();
  const drop = () => {
    for (const t of stream.getTracks()) t.stop();
  };
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext({ sampleRate: SOUND_RATE, latencyHint: 'interactive' });
    await ctx.resume();
    const code = URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' }));
    try {
      await ctx.audioWorklet.addModule(code);
    } finally {
      URL.revokeObjectURL(code);
    }
    const node = new AudioWorkletNode(ctx, 'capture', {
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    ctx.createMediaStreamSource(stream).connect(node);
    // (it puts nothing out; connected, every browser runs it)
    node.connect(ctx.destination);
    return opened(ctx, node, track, drop);
  } catch (e) {
    drop();
    void ctx?.close().catch(() => undefined);
    throw new MicError('FAILED', String(e));
  }
}

function opened(
  ctx: AudioContext,
  node: AudioWorkletNode,
  track: MediaStreamTrack,
  drop: () => void,
): Microphone {
  let kept: { pieces: Float32Array[]; began: number } | null = null;
  const ends = new Map<number, () => void>();
  let asked = 0;
  let top = 0;
  let shown = 0;
  const mic: Microphone = {
    device: { id: track.getSettings().deviceId ?? '', label: track.label || 'Microphone' },
    level: signal(0),
    lost: signal(false),
    onPiece: null,
    now: () => ctx.currentTime,
    start() {
      kept = { pieces: [], began: ctx.currentTime };
    },
    async stop() {
      const mine = kept ?? { pieces: [], began: ctx.currentTime };
      const id = ++asked;
      await new Promise<void>((done) => {
        const late = setTimeout(done, LAST_MS);
        ends.set(id, () => {
          clearTimeout(late);
          done();
        });
        node.port.postMessage(id);
      });
      ends.delete(id);
      if (kept === mine) kept = null;
      const x = new Float32Array(mine.pieces.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of mine.pieces) {
        x.set(p, at);
        at += p.length;
      }
      return { sound: { rate: ctx.sampleRate, channels: [x] }, began: mine.began };
    },
    close() {
      track.onended = null;
      node.port.onmessage = null;
      for (const done of ends.values()) done();
      drop();
      void ctx.close().catch(() => undefined);
    },
  };
  node.port.onmessage = ({ data }: MessageEvent<{ piece: Float32Array; at: number } | { end: number }>) => {
    if ('end' in data) return ends.get(data.end)?.();
    if (kept) {
      if (!kept.pieces.length) kept.began = data.at;
      kept.pieces.push(data.piece);
    }
    let most = 0;
    for (const v of data.piece) most = Math.max(most, Math.abs(v));
    top = Math.max(most, top * FALL);
    // the eye takes in about 25 levels a second
    if (++shown % 2 === 0) mic.level.value = top;
    mic.onPiece?.(data.piece, data.at);
  };
  track.onended = () => {
    mic.level.value = 0;
    mic.lost.value = true;
  };
  return mic;
}
