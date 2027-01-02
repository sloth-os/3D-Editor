import type { SceneDoc } from '../doc/scene-doc';
import type { MovieData, ShotPlate } from '../doc/types';
import { decodeOpenEXR } from '../io/openexr-read';
import { finishFilm, lookMovesWithFilm } from '../look/finish';
import { lookLut } from '../look/lut';
import { displayOptions, finalLook } from '../look/picture';
import { shownParts, shownChange, type ShownChange } from './shown';
import { placeCorrections } from './correction-place';
import type { FilmImage } from './compose';
import type { FilmShot } from './timeline';

/*
 * The plate of a shot: pictures that were finished in another program and stand in place of the drawn ones
 * (docs/film-editing.md "A shot finished elsewhere"). Titles, subtitles, transitions and the sound go over it as over a
 * drawn shot. Its first picture is tied to the shot's first scene frame (ShotPlate.from), so it stays in step when the
 * shot is trimmed or split, and every film frame finds its picture by itself.
 */

/** The number of the picture a shot's plate shows at film frame `frame`, seen at `sceneFrame`; not yet bounded. */
export function plateNumber(s: FilmShot, plate: ShotPlate, sceneFrame: number, frame: number): number {
  // in its hold the scene stands still, but the finished pictures may go on
  const held = s.hold ? Math.max(0, Math.floor(frame - s.start) - (s.length - s.hold) + 1) : 0;
  const at = (sceneFrame - Math.round(s.shot.frame_start)) / plate.step;
  return Math.floor(plate.from + at + Math.min(held, s.hold) + 0.5 + 1e-6);
}

/** The movie of a shot's plate and the picture it shows, the nearest one there is. */
export function plateOf(
  doc: SceneDoc,
  s: FilmShot,
  sceneFrame: number,
  frame: number,
): { plate: ShotPlate; movie: MovieData; picture: number } | null {
  const { plate } = s.film;
  const movie = plate && doc.getMovie(plate.movie);
  if (!plate || !movie || movie.frames < 1) return null;
  const n = plateNumber(s, plate, sceneFrame, frame);
  return { plate, movie, picture: Math.min(movie.frames - 1, Math.max(0, n)) };
}

/** Film frames of a shot for which its plate has no picture of their own. */
export function plateShort(s: FilmShot, plate: ShotPlate, movie: Pick<MovieData, 'frames'>): number {
  let short = 0;
  const played = s.length - s.hold;
  for (let i = 0; i < s.length; i++) {
    const scene = Math.min(
      Math.round(s.shot.frame_end),
      Math.round(s.shot.frame_start) + Math.min(i, played - 1) * s.speed,
    );
    const n = plateNumber(s, plate, scene, s.start + i);
    if (n < 0 || n >= movie.frames) short++;
  }
  return short;
}

/** Whether the picture of a plate is another one at every film frame, by the grain of the look it goes through. */
export const plateMoves = (doc: SceneDoc, shot: string, plate: ShotPlate): boolean =>
  plate.look === 'APPLY' && lookMovesWithFilm(finalLook(doc, shot));

/** What of a shot is other than when its pictures went out; null: nothing, or it is not known. */
export function plateStale(doc: SceneDoc, s: FilmShot): ShownChange | null {
  const was = s.film.plate?.shown;
  if (!was?.length) return null;
  const c = shownChange(was, shownParts(doc, s.shot));
  return c.changed.length || c.gone.length || c.fresh.length ? c : null;
}

/** What is asked of an OpenEXR file here: its colours, of the picture or of the layer that holds it. */
function colours(names: readonly string[]): { r: string; g: string; b: string; a: string | null } | null {
  const has = new Set(names);
  const layers = names.filter((n) => /(^|\.)R$/.test(n)).map((n) => n.slice(0, -1));
  const of = [
    '',
    ...layers.sort(
      (a, b) => Number(/combined|beauty|rgba/i.test(b)) - Number(/combined|beauty|rgba/i.test(a)),
    ),
  ];
  const at = of.find((l) => has.has(`${l}R`) && has.has(`${l}G`) && has.has(`${l}B`));
  if (at !== undefined)
    return { r: `${at}R`, g: `${at}G`, b: `${at}B`, a: has.has(`${at}A`) ? `${at}A` : null };
  return has.has('Y') ? { r: 'Y', g: 'Y', b: 'Y', a: has.has('A') ? 'A' : null } : null;
}

/** An OpenEXR picture's light as a film of `width` × `height` (four values a pixel, over black). */
export function lightOfEXR(bytes: Uint8Array, width: number, height: number): Float32Array {
  const info = decodeOpenEXR(bytes, { want: (n) => /(^|\.)[RGBA]$|^Y$/.test(n) });
  const c = colours(Object.keys(info.channels));
  if (!c) throw new Error('the OpenEXR file has no colours (R, G, B)');
  const planes = [c.r, c.g, c.b].map((n) => info.channels[n]);
  const out = new Float32Array(width * height * 4);
  const [w, h] = [info.width, info.height];
  const safe = (v: number): number => (v > 0 ? Math.min(v, 65504) : 0);
  if (w === width && h === height) {
    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      for (let k = 0; k < 3; k++) out[p + k] = safe(planes[k][i]);
      out[p + 3] = 1;
    }
    return out;
  }
  // a box of the pixels it covers, or between four of them: the picture fills the frame
  const X = boxes(w, width);
  const Y = boxes(h, height);
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++, p += 4) {
      let [r, g, b] = [0, 0, 0];
      for (const [sy, wy] of Y[y])
        for (const [sx, wx] of X[x]) {
          const i = sy * w + sx;
          const s = wx * wy;
          r += safe(planes[0][i]) * s;
          g += safe(planes[1][i]) * s;
          b += safe(planes[2][i]) * s;
        }
      out[p] = r;
      out[p + 1] = g;
      out[p + 2] = b;
      out[p + 3] = 1;
    }
  return out;
}

/** For each of `to` pixels the ones of a row of `from` it shows, with their shares. */
function boxes(from: number, to: number): [number, number][][] {
  const k = from / to;
  return Array.from({ length: to }, (_, i) => {
    const out: [number, number][] = [];
    if (k <= 1) {
      const c = (i + 0.5) * k - 0.5;
      const a = Math.floor(c);
      const f = c - a;
      out.push([Math.max(0, a), 1 - f], [Math.min(from - 1, a + 1), f]);
      return out;
    }
    for (let s = Math.floor(i * k); s < Math.min(from, Math.ceil((i + 1) * k)); s++)
      out.push([s, Math.max(0, Math.min(s + 1, (i + 1) * k) - Math.max(s, i * k)) / k]);
    return out;
  });
}

/** The light of a plate's picture through the look of its shot: what the shot's own pictures go through. */
export function finishPlate(
  doc: SceneDoc,
  s: FilmShot,
  light: Uint8Array,
  sceneFrame: number,
  o: { width: number; height: number; filmFrame: number; plain?: boolean },
): FilmImage {
  const { width, height } = o;
  const look = finalLook(doc, s.shot.id);
  const film = lightOfEXR(light, width, height);
  // what is tied to somebody or to a distance needs the scene, which is not drawn here
  const flat = look.corrections?.filter((c) => !c.where.who && !c.where.depth);
  const kept = { width, height, rgb: new Uint16Array(0), alpha: null, depth: null, things: null };
  return {
    width,
    height,
    data: finishFilm(film, width, height, look, {
      filmFrame: o.filmFrame,
      lut: lookLut(doc, look),
      plain: o.plain,
      ...displayOptions(doc),
      ...(flat?.length && {
        corrected: {
          light: kept,
          list: placeCorrections(doc, { corrections: flat }, s.shot, sceneFrame, width / height),
        },
      }),
    }),
  };
}
