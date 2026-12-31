import { z } from 'zod';
import { BOARD_MODES } from '../film/frame';
import { FILM_LAYERS } from '../look/layers';
import { FILM_QUALITIES } from '../look/picture';
import { exportSize, MAX_EXPORT_HEIGHT, MAX_EXPORT_WIDTH } from './params';
import { strictArgObject } from './strict';

/*
 * The parameters of a film export: the whole film as one file with picture and sound (docs/film-export.md).
 * Apart from the video export (params.ts), whose parameters, files and manifest hosts build on.
 */

/** Sizes by name. The numbered ones keep the shape of the project's picture. */
export const FILM_SIZES = ['720p', '1080p', '1440p', '2160p', 'square', 'vertical'] as const;
export type FilmSize = (typeof FILM_SIZES)[number];

/** Of the file: to watch (MP4, WebM), or a master for further work (MOV). */
export const FILM_CODECS = ['h264', 'vp9', 'prores'] as const;
export type FilmCodec = (typeof FILM_CODECS)[number];

/** How finely the video is encoded: `small` for sending around, `best` for festivals and further work. */
export const FILM_VIDEO_QUALITIES = ['small', 'good', 'best'] as const;
export type FilmVideoQuality = (typeof FILM_VIDEO_QUALITIES)[number];

export const FILM_SUBTITLE_MODES = ['NONE', 'FILES', 'SOFT', 'BURN'] as const;
export type FilmSubtitleMode = (typeof FILM_SUBTITLE_MODES)[number];

/** Files that can be written beside the film. */
export const FILM_FILES = ['poster', 'contact_sheet', 'mix', 'stems', 'shot_list', 'credits'] as const;
export type FilmFileName = (typeof FILM_FILES)[number];

const side = (max: number, what: string) =>
  z
    .number()
    .int()
    .min(16)
    .max(max)
    .multipleOf(2)
    .optional()
    .describe(`${what} in pixels, even; alone it keeps the shape of the picture; wins over size`);

export const filmExportParamsShape = {
  size: z
    .enum(FILM_SIZES)
    .optional()
    .describe(
      "720p, 1080p, 1440p, 2160p: the picture's shorter side, in the project's shape; square: 1080 × 1080; vertical: 1080 × 1920 (default: the render resolution)",
    ),
  width: side(MAX_EXPORT_WIDTH, 'Width'),
  height: side(MAX_EXPORT_WIDTH, 'Height'),
  quality: z
    .enum(FILM_QUALITIES)
    .default('standard')
    .describe('How well the shots are drawn: draft for a first look, standard, high (slower)'),
  codec: z
    .enum(FILM_CODECS)
    .default('h264')
    .describe(
      'h264: MP4 with AAC sound; vp9: WebM with Opus; prores: a MOV master with PCM sound for editing and grading programs (large)',
    ),
  video_quality: z
    .enum(FILM_VIDEO_QUALITIES)
    .default('good')
    .describe(
      'How finely the video is encoded: small, good, best (a larger file); prores: 422, 422 HQ, 4444',
    ),
  audio: z
    .boolean()
    .default(true)
    .describe('With the mix of the film; a film without sounds gets a silent track. False: no track'),
  audio_bitrate: z
    .number()
    .int()
    .min(64)
    .max(512)
    .default(256)
    .describe('Bitrate of the sound track in kbit/s'),
  range: strictArgObject({
    from: z.number().int().min(0).optional().describe('First film frame (default: the first)'),
    to: z.number().int().min(0).optional().describe('Last film frame, inclusive (default: the last)'),
    shots: z
      .array(z.string().min(1))
      .min(1)
      .max(512)
      .optional()
      .describe('Instead of frames: from the first to the last of these shots (ids or names)'),
  })
    .optional()
    .describe('A part of the film (default: all of it)'),
  boards: z
    .enum(BOARD_MODES)
    .default('MISSING')
    .describe(
      'Storyboard panels: NEVER; MISSING: shots without a camera show theirs, or a slate with their name; ALWAYS: every shot that has one, an animatic',
    ),
  subtitles: z
    .enum(FILM_SUBTITLE_MODES)
    .optional()
    .describe(
      'FILES: .srt and .vtt beside the film; SOFT: also a track in it that viewers switch on; BURN: drawn into the picture (and as files); NONE (default: BURN when the film burns its subtitles, else FILES)',
    ),
  files: z
    .array(z.enum(FILM_FILES))
    .max(FILM_FILES.length)
    .default(['poster', 'contact_sheet'])
    .describe(
      'What to write beside the film: poster (PNG and JPEG), contact_sheet, mix (WAV), stems (a WAV of each bus), shot_list (CSV), credits (text)',
    ),
  layers: z
    .array(z.enum(FILM_LAYERS))
    .max(FILM_LAYERS.length)
    .default([])
    .describe(
      'Also every shot as OpenEXR pictures for compositing, a ZIP per shot: LIGHT (linear light, always there), SHARP (without the blurs), DEPTH, NORMAL, MOTION, MATTES (Cryptomatte). Draws each shot once more: name the shots that need it in range',
    ),
  poster_frame: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Film frame of the poster (default: from the middle of the longest shot)'),
  reuse: z
    .boolean()
    .default(true)
    .describe('Take pictures kept from earlier exports where nothing they show has changed'),
  label: z.string().max(200).optional().describe('A name for the export'),
};

const filmExportParamsObject = strictArgObject(filmExportParamsShape);

/** The parameters of a film export, closed: an unknown one is refused with what it may have meant. */
export const filmExportParamsSchema = filmExportParamsObject.superRefine((p, ctx) => {
  const r = p.range;
  if (r?.shots && (r.from !== undefined || r.to !== undefined))
    ctx.addIssue({ code: 'custom', path: ['range'], message: 'give either shots or from and to, not both' });
});

/** Parameters as a caller gives them. */
export type FilmExportInput = z.input<typeof filmExportParamsObject>;
export type FilmExportParams = z.output<typeof filmExportParamsObject>;

const LINES: Partial<Record<FilmSize, number>> = {
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160,
};

/** The size of the film's file in pixels, even: `width` and `height`, else `size`, else the project's. */
export function filmExportSize(
  render: { resolution_x: number; resolution_y: number; resolution_percentage: number },
  p: Pick<FilmExportParams, 'size' | 'width' | 'height'>,
): { width: number; height: number } {
  if (p.width || p.height) return fit(exportSizeFree(render, p.width, p.height));
  if (p.size === 'square') return { width: 1080, height: 1080 };
  if (p.size === 'vertical') return { width: 1080, height: 1920 };
  const lines = p.size && LINES[p.size];
  if (!lines) return fit(exportSizeFree(render));
  const upright = render.resolution_y > render.resolution_x;
  return fit(exportSizeFree(render, upright ? lines : undefined, upright ? undefined : lines));
}

/** As `exportSize`, for upright pictures too: 2160 × 3840 is as large as 3840 × 2160. */
function exportSizeFree(
  render: Parameters<typeof exportSize>[0],
  width?: number,
  height?: number,
): { width: number; height: number } {
  const w = width ?? (height ? (height * render.resolution_x) / render.resolution_y : render.resolution_x);
  const h = height ?? (width ? (width * render.resolution_y) / render.resolution_x : render.resolution_y);
  if (h <= w) return exportSize(render, width, height);
  const r = exportSize(
    { ...render, resolution_x: render.resolution_y, resolution_y: render.resolution_x },
    height,
    width,
  );
  return { width: r.height, height: r.width };
}

/** Inside the largest picture that is exported, in either direction. */
function fit(s: { width: number; height: number }): { width: number; height: number } {
  const [long, short] = [Math.max(s.width, s.height), Math.min(s.width, s.height)];
  const k = Math.min(1, MAX_EXPORT_WIDTH / long, MAX_EXPORT_HEIGHT / short);
  if (k === 1) return s;
  const even = (v: number) => Math.max(2, 2 * Math.round((v * k) / 2));
  return { width: even(s.width), height: even(s.height) };
}
