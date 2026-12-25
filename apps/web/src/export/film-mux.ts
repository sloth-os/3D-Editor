import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  EncodedPacket,
  EncodedVideoPacketSource,
  getFirstEncodableAudioCodec,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat,
  type AudioCodec,
  type StreamTargetChunk,
} from 'mediabunny';
import type { EncodedChunk } from './encode';
import { BT709_LIMITED } from './yuv';

/*
 * The file of a film made in the browser: one stream of pictures and one of sound (docs/film-export.md).
 * MP4 holds H.264 with AAC, or with Opus where the browser has no AAC encoder; WebM holds VP9 with Opus.
 * As in the export of shots (mux.ts) an MP4 begins with its index, for which a file on disk keeps room.
 */

export const FILM_SOUND = { rate: 48_000, channels: 2, bitrate: 192_000 } as const;
/** Samples of the shortest packet an encoder makes (Opus: 20 ms). */
const PACKET = 960;

/** The sound encoder this browser has for a container; null: none. */
export async function filmSoundCodec(container: 'mp4' | 'webm'): Promise<'aac' | 'opus' | null> {
  if (typeof AudioEncoder === 'undefined') return null;
  const wanted: AudioCodec[] = container === 'mp4' ? ['aac', 'opus'] : ['opus'];
  return (await getFirstEncodableAudioCodec(wanted, {
    numberOfChannels: FILM_SOUND.channels,
    sampleRate: FILM_SOUND.rate,
    bitrate: FILM_SOUND.bitrate,
  })) as 'aac' | 'opus' | null;
}

export interface FilmMuxerOptions {
  container: 'mp4' | 'webm';
  video: 'avc' | 'vp9';
  /** null: a film without sound. */
  audio: 'aac' | 'opus' | null;
  fps: number;
  frames: number;
  /** Samples of its sound (48 kHz). */
  samples: number;
  /** A file on disk written at positions, or null: the film is kept in memory. */
  file: WritableStream<StreamTargetChunk> | null;
}

export class FilmMuxer {
  private readonly output: Output;
  private readonly video: EncodedVideoPacketSource;
  private readonly audio: AudioSampleSource | null = null;
  private readonly target: BufferTarget | StreamTarget;
  private readonly started: Promise<void>;
  private packets = 0;
  private heard = 0;

  constructor(private readonly o: FilmMuxerOptions) {
    this.target = o.file ? new StreamTarget(o.file) : new BufferTarget();
    this.output = new Output({
      format:
        o.container === 'mp4'
          ? new Mp4OutputFormat({ fastStart: o.file ? 'reserve' : 'in-memory' })
          : new WebMOutputFormat(),
      target: this.target,
    });
    const reserve = o.container === 'mp4' && !!o.file;
    this.video = new EncodedVideoPacketSource(o.video);
    this.output.addVideoTrack(this.video, {
      frameRate: o.fps,
      ...(reserve ? { maximumPacketCount: o.frames } : {}),
    });
    if (o.audio) {
      this.audio = new AudioSampleSource({ codec: o.audio, bitrate: FILM_SOUND.bitrate });
      this.output.addAudioTrack(
        this.audio,
        reserve ? { maximumPacketCount: Math.ceil(o.samples / PACKET) + 16 } : {},
      );
    }
    this.started = this.output.start();
    this.started.catch(() => undefined);
  }

  /** An encoded picture, in the order of the film. */
  async picture(chunk: EncodedChunk, config: VideoDecoderConfig | null): Promise<void> {
    await this.started;
    const { fps } = this.o;
    if (!this.packets && !config)
      throw new Error('the video encoder gave no decoder configuration with its first chunk');
    await this.video.add(
      new EncodedPacket(chunk.data, chunk.key ? 'key' : 'delta', chunk.frame / fps, 1 / fps),
      this.packets++ ? undefined : { decoderConfig: { ...config!, colorSpace: { ...BT709_LIMITED } } },
    );
  }

  /** The next piece of the mix. */
  async sound(left: Float32Array, right: Float32Array): Promise<void> {
    if (!this.audio) return;
    await this.started;
    const data = new Float32Array(left.length * 2);
    data.set(left);
    data.set(right, left.length);
    const sample = new AudioSample({
      data,
      format: 'f32-planar',
      numberOfChannels: 2,
      sampleRate: FILM_SOUND.rate,
      timestamp: this.heard / FILM_SOUND.rate,
    });
    this.heard += left.length;
    try {
      await this.audio.add(sample);
    } finally {
      sample.close();
    }
  }

  /** Writes the end of the file; its bytes when it is kept in memory. */
  async finish(): Promise<Uint8Array | null> {
    if (this.packets !== this.o.frames) {
      await this.cancel();
      throw new Error(`the film got ${this.packets} of its ${this.o.frames} frames from the encoder`);
    }
    await this.output.finalize();
    if (!(this.target instanceof BufferTarget)) return null;
    if (!this.target.buffer) throw new Error('the film was not written');
    return new Uint8Array(this.target.buffer);
  }

  async cancel(): Promise<void> {
    if (this.output.state === 'finalized' || this.output.state === 'canceled') return;
    await this.output.cancel().catch(() => undefined);
  }
}
