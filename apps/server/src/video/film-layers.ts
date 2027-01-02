import path from 'node:path';
import { crc32 } from 'node:zlib';
import {
  getShots,
  shownParts,
  type FilmExportPlan,
  type FilmLayer,
  type FilmLayerFrame,
  type FilmLayerShot,
  type LayerCamera,
  type SceneDoc,
  type ShownPart,
} from '@3d-editor/core';
import type { FilmLayersResult } from '../render/film';
import type { ExportFile } from './index';
import { ZipFile } from './zip-file';

/*
 * The archives of a film's layers (docs/film-export.md "Further work in other programs"): the pictures of a
 * shot as OpenEXR files, and what belongs to each in shot.json.
 */

/** A picture, and the frames of the shot that show it (several in a row while it is held). */
export interface LayerPicture {
  shot: FilmLayerShot;
  frames: FilmLayerFrame[];
}

/** The pictures to draw, shot by shot. */
export function layerPictures(shots: readonly FilmLayerShot[]): LayerPicture[] {
  return shots.flatMap((shot) => {
    const out: LayerPicture[] = [];
    for (const f of shot.frames) {
      const last = out[out.length - 1]?.frames;
      if (last?.[0].scene_frame === f.scene_frame) last.push(f);
      else out.push({ shot, frames: [f] });
    }
    return out;
  });
}

/** Room shot.json takes in an archive for every frame, and for the rest of it. */
const ABOUT_FRAME = 400;
const ABOUT_SHOT = 4096;
/** And for every part of what the shot shows. */
const ABOUT_PART = 200;

interface Archive {
  shot: FilmLayerShot;
  part: number;
  name: string;
  zip: ZipFile;
  /** What the shot shows now: by this the film sees later whether its finished pictures are still of it. */
  shown: ShownPart[];
  frames: (LayerCamera & { file: string; film_frame: number; scene_frame: number })[];
}

/** Writes pictures, which come shot by shot, into an archive for each shot, and another when one is full. */
export class LayerArchives {
  private open: Archive | null = null;

  constructor(
    private readonly dir: string,
    private readonly doc: SceneDoc,
    private readonly plan: Pick<FilmExportPlan, 'fps' | 'width' | 'height'>,
    private readonly layers: readonly FilmLayer[],
    /** An archive is finished. */
    private readonly onFile: (
      name: string,
      file: Pick<ExportFile, 'kind' | 'shot' | 'frames'>,
    ) => Promise<void>,
    /** Bytes an archive may have. */
    private readonly limit?: number,
  ) {}

  async add({ shot, frames }: LayerPicture, picture: FilmLayersResult): Promise<void> {
    const { data, crc, camera } = picture;
    for (const f of frames) {
      const about =
        ABOUT_SHOT +
        ABOUT_PART * (this.open?.shown.length ?? 0) +
        ABOUT_FRAME * ((this.open?.frames.length ?? 0) + 1);
      const full = this.open?.shot === shot && !this.open.zip.fits(data.length + about);
      const part = full ? this.open!.part + 1 : 1;
      if (full || this.open?.shot !== shot) {
        await this.finish();
        const name = `layers-${shot.file}${part > 1 ? `.${part}` : ''}.zip`;
        this.open = {
          shot,
          part,
          name,
          zip: await ZipFile.create(path.join(this.dir, name), new Date(), this.limit),
          shown: this.shownIn(shot.id),
          frames: [],
        };
      }
      const file = `${shot.file}.${f.number}.exr`;
      await this.open!.zip.add(file, data, crc);
      this.open!.frames.push({ file, film_frame: f.frame, scene_frame: f.scene_frame, ...camera });
    }
  }

  private shownIn(id: string): ShownPart[] {
    const shot = getShots(this.doc).find((s) => s.id === id);
    return shot ? shownParts(this.doc, shot) : [];
  }

  /** Closes the last archive. */
  async finish(): Promise<void> {
    const { open } = this;
    if (!open) return;
    const { exposure, view_transform } = this.doc.getRender();
    const about = {
      film: this.doc.getFilm().title,
      shot: open.shot.name,
      shot_id: open.shot.id,
      fps: this.plan.fps,
      width: this.plan.width,
      height: this.plan.height,
      layers: this.layers,
      light: 'linear, primaries of Rec. 709, white D65',
      // what the film does to it before its look
      exposure_stops: exposure ?? 0,
      view_transform,
      frames: open.frames,
      shown: open.shown,
    };
    const text = new TextEncoder().encode(`${JSON.stringify(about, null, 1)}\n`);
    await open.zip.add('shot.json', text, crc32(text));
    await open.zip.close();
    this.open = null;
    await this.onFile(open.name, { kind: 'layers', shot: open.shot.id, frames: open.frames.length });
  }

  /** Leaves an archive as it is, for the export was stopped. */
  async leave(): Promise<void> {
    await this.open?.zip.leave();
  }
}
