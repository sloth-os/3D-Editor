/*
 * The picture of the film as the viewport shows it, for a page that lies over the viewport and wants to show
 * it too: whoever draws the film (FilmView) says how, whoever shows it asks.
 */

/** Draws what the film shows now into a canvas of any size; false: nothing is there yet. */
export type FilmPainter = (c: CanvasRenderingContext2D, width: number, height: number) => boolean;

const painters = new WeakMap<object, FilmPainter>();

/** Sets who draws the film of an open project; the answer takes it back. */
export function showsFilm(view: object, painter: FilmPainter): () => void {
  painters.set(view, painter);
  return () => {
    if (painters.get(view) === painter) painters.delete(view);
  };
}

export const filmPainter = (view: object): FilmPainter | null => painters.get(view) ?? null;
