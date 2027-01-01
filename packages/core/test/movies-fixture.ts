import { base64Encode, encodePNG, type MovieData } from '../src';
import type { FilmEditor } from './film-script-fixture';

/** The colour of picture `n` of a made moving picture: its number can be read from it. */
export const pictureColour = (n: number): [number, number, number] => [(n % 16) * 16, (n >> 4) * 16, 200];
/** The number of the picture a pixel was taken from. */
export const pictureNumber = (c: readonly number[]): number =>
  Math.round(c[0] / 16) + Math.round(c[1] / 16) * 16;

/** A moving picture of flat colours, made when they are asked for. */
export function addMovie(
  e: FilmEditor,
  frames: number,
  o: Partial<Pick<MovieData, 'name' | 'fps' | 'light'>> = {},
): string {
  const [w, h] = [32, 18];
  const means = new Uint8Array(frames * 3);
  for (let n = 0; n < frames; n++) means.set(pictureColour(n), n * 3);
  const { movie } = e.ok('film.movie_add', {
    name: 'Comp',
    files: 'ab'.repeat(16),
    frames,
    fps: 24,
    width: w,
    height: h,
    type: 'PNG',
    means: base64Encode(means),
    ...o,
  });
  e.doc.movieFiles = (_m, n, file) => {
    if (file === 'LIGHT') return null;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([...pictureColour(n), 255], i * 4);
    return encodePNG({ width: w, height: h, data });
  };
  return movie;
}
