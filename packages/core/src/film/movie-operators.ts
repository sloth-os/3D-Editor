import { z } from 'zod';
import { MAX_MOVIE_FRAMES } from '../doc/moving';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { base64Decode } from '../util/json';
import { blockOf, refuse } from './params';

/*
 * The records of moving pictures (doc/moving.ts). Their files are taken apart and stored by whoever has them: the
 * server (media_import) or the browser; film.media lists them, names them, writes their credit and takes them out.
 */

const add = defineOperator({
  id: 'film.movie_add',
  label: 'Add Moving Picture',
  description:
    'Writes down a moving picture whose single pictures lie beside the project already. Nobody calls it by hand: media_import ' +
    'and the browser take a film or numbered pictures apart and call it.',
  category: 'Film',
  schema: z.object({
    name: z.string().trim().min(1).max(200).describe('What it is called'),
    files: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .describe('The folder of its pictures: 32 hexadecimal digits'),
    frames: z.number().int().min(1).max(MAX_MOVIE_FRAMES).describe('How many pictures'),
    fps: z.number().min(0.1).max(240).describe('Pictures a second'),
    width: z.number().int().min(1).max(8192),
    height: z.number().int().min(1).max(8192),
    alpha: z.boolean().default(false).describe('Parts of its pictures are clear'),
    type: z.enum(['JPEG', 'PNG']).describe('What the files of its pictures are'),
    light: z.boolean().default(false).describe('Beside each lies its scene-linear light as OpenEXR'),
    means: z
      .string()
      .max(MAX_MOVIE_FRAMES * 4 + 4)
      .describe('Mean colour of every picture: three sRGB bytes each, as base64'),
    bytes: z.number().min(0).max(1e13).default(0).describe('Bytes of its files'),
    sound: z.string().max(200).optional().describe('The sound that came with it (name or id)'),
    credit: z.string().max(2000).default('').describe('Maker, source and licence, for the credits'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    if (base64Decode(p.means).length !== p.frames * 3)
      refuse('means must have three bytes for every picture');
    const { light, sound, ...m } = p;
    const id = doc.addMovie({
      ...m,
      ...(light && { light }),
      ...(sound !== undefined && {
        sound: blockOf(doc.listSounds(), sound, 'Sound', 'sound.import takes files'),
      }),
    });
    const made = doc.getMovie(id)!;
    return {
      movie: id,
      name: made.name,
      frames: made.frames,
      fps: made.fps,
      seconds: made.frames / made.fps,
      width: made.width,
      height: made.height,
      ...(made.sound ? { sound: made.sound } : {}),
    };
  },
});

const update = defineOperator({
  id: 'film.movie_update',
  label: 'Change Moving Picture',
  description:
    'Names a moving picture, says at how many pictures a second it was made (numbered pictures do not know), or whose it ' +
    'is for the credits. film.media_set takes it out.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    movie: z.string().min(1).max(200).describe('The moving picture, name or id'),
    name: z.string().trim().min(1).max(200).optional().describe('Its new name'),
    fps: z.number().min(0.1).max(240).optional().describe('Pictures a second'),
    credit: z.string().max(2000).optional().describe('Maker, source and licence, for the credits'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const id = blockOf(doc.listMovies(), p.movie, 'Moving picture', 'film.media lists them');
    const { movie: _m, ...patch } = p;
    if (Object.values(patch).every((v) => v === undefined))
      refuse('Nothing to change: give name, fps or credit');
    doc.updateMovie(id, patch);
    const m = doc.getMovie(id)!;
    return { movie: id, name: m.name, frames: m.frames, fps: m.fps, seconds: m.frames / m.fps };
  },
});

export function registerMovieOperators(reg: OperatorRegistry): void {
  reg.register(add);
  reg.register(update);
}
