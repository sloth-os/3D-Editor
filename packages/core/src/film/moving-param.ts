import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import { MOVING_ENDS, type MovingPicture } from '../doc/types';
import { movieOf } from './clip-fields';
import { filmFrame, refuse, shotOf } from './params';

/** A moving picture, or a shot of the film, where a surface shows it. */
export const movingParam = z
  .strictObject({
    movie: z.string().max(200).optional().describe('A moving picture of the project (name or id)'),
    shot: z.string().max(200).optional().describe('Instead, a shot of the film, seen through its own camera'),
    start: filmFrame('The scene frame at which it begins').default(1),
    offset: z.number().min(0).max(100_000).default(0).describe('Seconds left out at its beginning'),
    speed: z.number().min(0.05).max(20).default(1).describe('How fast it runs'),
    end: z.enum(MOVING_ENDS).default('LOOP').describe('What shows after its last picture'),
  })
  .describe(
    'Instead of image: a moving picture, by the scene frame. For things with a screen film.screen does it, with a lamp',
  );

export function movingOf(doc: SceneDoc, p: z.infer<typeof movingParam>): MovingPicture {
  const { movie, shot, ...when } = p;
  if ((movie === undefined) === (shot === undefined)) refuse('moving: give either movie or shot');
  return {
    ...(movie === undefined ? { shot: shotOf(doc, shot!).id } : { movie: movieOf(doc, movie) }),
    ...when,
  };
}
