import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData, ShotPlate } from '../doc/types';
import { movieOf } from './clip-fields';
import { refuse } from './params';
import { plateShort, plateStale } from './plates';
import { shownParts } from './shown';
import type { FilmShot } from './timeline';

/* What film.shot is told of finished pictures, and what it answers of them. */

export const plateParam = z
  .strictObject({
    movie: z.string().min(1).max(200).describe('The moving picture, name or id (media_import brings it in)'),
    from: z
      .number()
      .min(-100_000)
      .max(100_000)
      .optional()
      .describe("Which of its pictures, from 0, the shot's first frame shows (default 0)"),
    look: z
      .enum(['DONE', 'APPLY'])
      .optional()
      .describe(
        "DONE (default): it is finished. APPLY: its scene-linear light (OpenEXR) goes through the shot's look first",
      ),
    shown: z
      .array(z.tuple([z.string().max(200), z.string().max(400), z.string().max(200)]))
      .max(5000)
      .optional()
      .describe(
        'What the shot showed when its layers went out, as shot.json of their archive has it (default: now)',
      ),
  })
  .describe(
    'Pictures finished in another program, shown instead of drawing the shot; titles, transitions and sound go over them. ' +
      'null: it is drawn again',
  );

export function plateFor(
  doc: SceneDoc,
  s: ShotData,
  p: z.infer<typeof plateParam>,
  old: ShotPlate | null | undefined,
): ShotPlate {
  const movie = movieOf(doc, p.movie);
  const same = old?.movie === movie ? old : null;
  const look = p.look ?? same?.look ?? 'DONE';
  const m = doc.getMovie(movie)!;
  if (look === 'APPLY' && !m.light)
    refuse(
      `'${m.name}' has no scene-linear light to put through the look: bring it in as OpenEXR, or use DONE`,
    );
  return {
    movie,
    from: p.from ?? same?.from ?? 0,
    step: same?.step ?? (doc.getShotFilm(s.id).speed || 1),
    look,
    shown: p.shown ?? shownParts(doc, s),
  };
}

/** What is said of a shot's plate. */
export function plateTold(doc: SceneDoc, s: FilmShot): Record<string, unknown> {
  const { shown: _shown, ...plate } = s.film.plate!;
  const m = doc.getMovie(plate.movie);
  const stale = plateStale(doc, s);
  return {
    ...plate,
    name: m?.name ?? null,
    pictures: m?.frames ?? 0,
    missing: m ? plateShort(s, s.film.plate!, m) : s.length,
    ...(stale && { changed_since: [...stale.changed, ...stale.gone, ...stale.fresh].slice(0, 20) }),
  };
}
