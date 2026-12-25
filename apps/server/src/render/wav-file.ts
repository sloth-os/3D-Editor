import { open } from 'node:fs/promises';
import { SOUND_RATE, wavHeader, wavSamples, type WavFormat } from '@3d-editor/core';

/** A stereo WAV file written block by block; its header says how long it is once it is closed. */
export class WavFile {
  private constructor(
    readonly path: string,
    private readonly format: WavFormat,
    private readonly file: Awaited<ReturnType<typeof open>>,
    private samples: number,
  ) {}

  private at = 0;
  private closed = false;

  /** `samples`: how many there will be, when that is known. */
  static async create(path: string, format: WavFormat, samples = 0): Promise<WavFile> {
    const file = await open(path, 'w');
    await file.write(wavHeader(format, SOUND_RATE, 2, samples));
    return new WavFile(path, format, file, samples);
  }

  async write(block: [Float32Array, Float32Array], start: number, n: number): Promise<void> {
    await this.file.write(wavSamples(block, this.format, this.at, start, n));
    this.at += n;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.at !== this.samples) {
        const header = wavHeader(this.format, SOUND_RATE, 2, this.at);
        await this.file.write(header, 0, header.length, 0);
      }
    } finally {
      await this.file.close();
    }
  }
}
