import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MOVIE_USES } from '../film/movies';
import { MAX_MOVIE_UPLOAD } from '../film/movie-import';
import type { ServerServices } from '../services';
import type { RoomManager } from '../sync/room-manager';
import { badRequest, sendRestError } from './errors';
import { openRoomOr404 } from './projects';

/*
 * REST routes of moving pictures (docs/storage-and-sync.md "Moving pictures"):
 *   POST /api/projects/:id/movies               a film file or a ZIP of numbered pictures: taken apart, and the calls
 *                                               that bring it into the project, for the browser to run with its own undo
 *   GET  /api/projects/:id/movies/:files/:name  a file of one: a picture, a small copy, its light
 * The body of the first is the file itself; it goes to the disk as it comes.
 */

const importQuery = z.strictObject({
  as: z.enum(MOVIE_USES).optional(),
  name: z.string().max(200).optional(),
  fps: z.coerce.number().min(0.1).max(240).optional(),
  look: z.enum(['DONE', 'APPLY']).optional(),
  sound: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
const fileParams = z.object({ id: z.string().min(1), files: z.string(), name: z.string() });
const TYPES: Readonly<Record<string, string>> = { jpg: 'image/jpeg', png: 'image/png', exr: 'image/x-exr' };

export async function registerMovieRoutes(
  app: FastifyInstance,
  { movies }: ServerServices,
  rooms: RoomManager,
): Promise<void> {
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    // (the file is not read into memory: the route writes it down)
    scope.addContentTypeParser('*', (_request, body, done) => done(null, body));
    scope.post('/api/projects/:id/movies', { bodyLimit: MAX_MOVIE_UPLOAD }, async (request, reply) => {
      const q = importQuery.safeParse(request.query ?? {});
      if (!q.success) return badRequest(reply, q.error);
      const body = request.body as Readable | undefined;
      if (!body || typeof body.pipe !== 'function')
        return badRequest(reply, 'the body must be a film file or a ZIP archive of numbered pictures');
      const room = await openRoomOr404(rooms, (request.params as { id: string }).id, reply);
      if (!room) return reply;
      const gone = new AbortController();
      reply.raw.once('close', () => gone.abort());
      try {
        return await movies.import(room, await movies.receive(body), q.data, gone.signal);
      } catch (err) {
        return sendRestError(reply, err, 'bringing in the moving picture');
      }
    });
  });

  app.get('/api/projects/:id/movies/:files/:name', async (request, reply) => {
    const { files, name } = fileParams.parse(request.params);
    const file = movies.store.file(files, name);
    const s = file ? await stat(file).catch(() => null) : null;
    if (!file || !s?.isFile()) return reply.code(404).send({ error: 'there is no such picture' });
    // what a name stands for never changes: it is made of the contents
    return reply
      .header('content-type', TYPES[name.slice(-3)])
      .header('content-length', s.size)
      .header('cache-control', 'private, max-age=31536000, immutable')
      .send(createReadStream(file));
  });
}
