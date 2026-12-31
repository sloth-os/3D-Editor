import { RADIANCE_MIME } from '@3d-editor/core';

/*
 * The way in for files that are no models (pictures, sounds, fonts, scripts …). The editor's entry sets
 * it (ui/film-panels.ts); the embedded desk leaves it empty: it takes models only and loads no code
 * after its start.
 */
export const mediaImport: {
  /** What the file picker offers besides models, as its `accept` attribute has it. */
  accept: readonly string[];
  load: (() => Promise<typeof import('./media')>) | null;
} = { accept: [], load: null };

/** The extensions the editor takes besides those of models; what is done with each: io/media.ts. */
export const MEDIA_EXTENSIONS = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp'],
  panorama: ['hdr', 'exr'],
  sound: ['wav', 'mp3', 'ogg', 'oga', 'opus', 'flac', 'm4a', 'aac', 'weba'],
  font: ['ttf', 'otf', 'ttc', 'woff'],
  script: ['fountain', 'txt'],
  subtitles: ['srt', 'vtt'],
  motion: ['bvh'],
  lut: ['cube'],
} as const;

/** Whether a picture looks like that of a whole place: with the full range of light, or twice as wide as high. */
export const isPanorama = (i: { mime?: string; width?: number; height?: number }): boolean =>
  i.mime === RADIANCE_MIME || (!!i.width && !!i.height && Math.abs(i.width / i.height - 2) < 0.05);
