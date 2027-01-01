import { signal, type Signal } from '@preact/signals';
import {
  finalLook,
  correctionMask,
  correctionView,
  displayOptions,
  filmOfLight,
  finishFilm,
  lookLut,
  placeCorrections,
  shotLook,
  type DocChanges,
  type KeptLight,
  type LookSettings,
  type SceneDoc,
} from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import { Dropped, URGENCY } from '../../film/frames/pool';
import { picturesOf } from '../../film/pictures';
import { followedShot, shotPin, shotsOf } from '../../viewport/follow-shots';

/*
 * The light of a shot at a frame, drawn once by the renderer of the film and finished here as often as
 * looks are tried on it: the thumbnails of the finished looks, the picture that follows a slider, the
 * scopes. It is drawn anew when something else than the look has changed.
 */

/** Which shot and frame a look is judged at; the scene's own camera when no shot covers the frame. */
export interface ShotPlace {
  id: string;
  name: string;
  camera: string | null;
  frame: number;
  /** Script scene ('' = none). */
  scene: string;
}

/** The shot at the current frame, null without a camera to look through. */
export function placeNow(s: ProjectSession, frame: number): ShotPlace | null {
  const { doc } = s;
  const shot = followedShot(doc, frame, shotPin(s.view).value);
  if (shot)
    return {
      id: shot.id,
      name: shot.name,
      camera: shot.camera ?? doc.getScene().camera,
      frame,
      scene: doc.getShotFilm(shot.id).scene,
    };
  const camera = doc.getScene().camera;
  return camera ? { id: '', name: '', camera, frame, scene: '' } : null;
}

/** The middle of a shot by its id. */
export function placeOfShot(doc: SceneDoc, id: string): ShotPlace | null {
  const shot = shotsOf(doc).find((x) => x.id === id);
  if (!shot) return null;
  return {
    id,
    name: shot.name,
    camera: shot.camera ?? doc.getScene().camera,
    frame: Math.round((shot.frame_start + shot.frame_end) / 2),
    scene: doc.getShotFilm(id).scene,
  };
}

/** Whether a change is one of looks alone. */
export function onlyLooks(c: DocChanges): boolean {
  for (const kind of c.settings) {
    if (kind === 'meta') continue;
    if (kind !== 'film') return false;
    for (const f of c.fields.get('film') ?? ['?']) if (f !== 'look' && f !== 'scenes.look') return false;
  }
  for (const [kind, ids] of c.changed) {
    // the film's own things are not in the light of a shot
    if (kind === 'sounds' || kind === 'strips' || kind === 'markers' || kind === 'fonts') continue;
    if (kind !== 'shot_film') return false;
    for (const id of ids) if (!id.endsWith(':look')) return false;
  }
  return true;
}

export interface ShotLightPicture {
  place: ShotPlace;
  width: number;
  height: number;
  /** Scene-linear light, premultiplied, four floats a pixel. */
  film: Float32Array;
  /** What it was made from, with the distances and things that corrections ask for. */
  light: KeptLight;
}

/** Draws the light of the places it is asked for, the last one asked for first. */
export class ShotLightSource {
  readonly picture: Signal<ShotLightPicture | null> = signal(null);
  readonly drawing = signal(false);
  readonly failed = signal('');
  /** Goes up when a picture is out of date. */
  readonly stale = signal(0);
  private wanted: AbortController | null = null;
  private key = '';
  private readonly off: () => void;

  constructor(
    private readonly s: ProjectSession,
    private readonly width = 384,
  ) {
    this.off = s.doc.onChange((c) => {
      if (!onlyLooks(c)) this.stale.value++;
    });
  }

  want(place: ShotPlace | null): void {
    const { resolution_x, resolution_y } = this.s.doc.getRender();
    const height = Math.max(16, Math.round((this.width * resolution_y) / Math.max(1, resolution_x)));
    const key = place ? `${place.id} ${place.camera} ${place.frame} ${height} ${this.stale.peek()}` : '';
    if (key === this.key) return;
    this.key = key;
    this.wanted?.abort();
    this.wanted = null;
    if (!place) {
      this.picture.value = null;
      this.drawing.value = false;
      return;
    }
    const wanted = (this.wanted = new AbortController());
    this.drawing.value = true;
    picturesOf(this.s)
      .pool.draw(
        {
          frame: 0,
          width: this.width,
          height,
          quality: 'standard',
          light: { shot: place.id, camera: place.camera, frame: place.frame },
        },
        URGENCY.EXACT,
        wanted.signal,
      )
      .then(
        (p) => {
          if (wanted.signal.aborted || !p.light) return;
          const { width, height, light } = p;
          const film = filmOfLight(light, new Float32Array(width * height * 4));
          this.failed.value = '';
          this.picture.value = { place, width, height, film, light };
          this.drawing.value = false;
        },
        (e: Error) => {
          if (wanted.signal.aborted || e instanceof Dropped) return;
          this.failed.value = e.message;
          this.drawing.value = false;
        },
      );
  }

  dispose(): void {
    this.off();
    this.wanted?.abort();
  }
}

/** The look a place is finished with, with what is being tried over it. */
export function lookAt(doc: SceneDoc, place: ShotPlace, tried: Partial<LookSettings> | null): LookSettings {
  const own = place.id ? finalLook(doc, place.id) : shotLook(doc.getFilm(), null);
  return tried ? { ...own, ...tried } : own;
}

/** A picture's light finished with a look, with its corrections where the whole light is there: display pixels. */
export function finished(
  doc: SceneDoc,
  p: Pick<ShotLightPicture, 'film' | 'width' | 'height'> & Partial<Pick<ShotLightPicture, 'light' | 'place'>>,
  look: Partial<LookSettings>,
  filmFrame = 1,
): Uint8ClampedArray {
  const { light, place } = p;
  return finishFilm(new Float32Array(p.film), p.width, p.height, look, {
    ...displayOptions(doc),
    lut: lookLut(doc, look as LookSettings),
    filmFrame,
    ...(light &&
      place &&
      look.corrections && {
        corrected: { light, list: placeCorrections(doc, look, place, place.frame, p.width / p.height) },
      }),
  });
}

/** Lays red over a picture where one of its look's corrections is. */
export function reddened(
  doc: SceneDoc,
  p: ShotLightPicture,
  look: LookSettings,
  name: string,
  data: Uint8ClampedArray,
): void {
  const c = placeCorrections(doc, look, p.place, p.place.frame, p.width / p.height).find(
    (x) => x.name === name,
  );
  if (!c) return;
  const mask = correctionMask(c, new Float32Array(p.film), p.light, correctionView(doc, look));
  for (let i = 0, q = 0; i < mask.length; i++, q += 4) {
    const m = mask[i] * 0.55;
    data[q] += (255 - data[q]) * m;
    data[q + 1] *= 1 - m;
    data[q + 2] *= 1 - m;
  }
}

/** The same light at a fraction of the size, for thumbnails. */
export function smaller(
  p: ShotLightPicture,
  by: number,
): Pick<ShotLightPicture, 'film' | 'width' | 'height'> {
  const width = Math.floor(p.width / by);
  const height = Math.floor(p.height / by);
  const film = new Float32Array(width * height * 4);
  const k = 1 / (by * by);
  for (let y = 0; y < height * by; y++)
    for (let x = 0; x < width * by; x++) {
      const from = (y * p.width + x) * 4;
      const to = (Math.floor(y / by) * width + Math.floor(x / by)) * 4;
      for (let c = 0; c < 4; c++) film[to + c] += p.film[from + c] * k;
    }
  return { film, width, height };
}
