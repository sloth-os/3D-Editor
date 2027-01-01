import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { strictArgObject } from '@3d-editor/core';
import { filmCheckShape, filmFramesShape, filmOverviewShape, lookRequest } from '../film/params';
import type { CallOptions } from '../film/service';
import type { ServerServices } from '../services';
import type { Room } from '../sync/room';
import type { RoomManager } from '../sync/room-manager';
import { badRequest, sendRestError } from './errors';
import { openRoomOr404, outOfMemoryReply, sendOutOfMemory } from './projects';

/*
 * REST routes of the film of a project, the same answers as the MCP tools (film/service.ts):
 *   GET /api/projects/:id/film         how far it is, the film as a table, the next step (film_overview)
 *   GET /api/projects/:id/film/check   what is missing or wrong (film_check)
 *   GET /api/projects/:id/film/sheet   pictures of it on one sheet: an image (film_frames)
 * Query parameters are the arguments of the tools: lists with commas (?scenes=1,2), switches as true or
 * false. Exports of the film are in api/video-exports.ts.
 */

const projectParams = z.object({ id: z.string().min(1) });
const { contact_sheet: _, ...sheetShape } = filmFramesShape;
const overviewQuery = strictArgObject(filmOverviewShape);
const checkQuery = strictArgObject(filmCheckShape);
const sheetQuery = strictArgObject(sheetShape);

const LISTS = new Set(['scenes', 'shots', 'frames']);
const NUMBERS = new Set(['per_shot', 'every', 'skip', 'limit', 'columns', 'width']);
/** Frames may be numbers or times ('0:12.5'). */
const TIMES = new Set(['frames', 'from', 'to']);

/** A query string as the arguments of a tool: '1,2' is a list, 'true' a switch, '12' a number. */
export function queryArgs(query: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries((query ?? {}) as Record<string, unknown>)) {
    const values = (Array.isArray(raw) ? raw : [raw]).map(String);
    const one = (v: string): unknown => {
      if (TIMES.has(key)) return /^\d+$/.test(v) ? Number(v) : v;
      if (NUMBERS.has(key)) return v.trim() === '' ? v : Number(v);
      return v === 'true' ? true : v === 'false' ? false : v;
    };
    out[key] = LISTS.has(key)
      ? values
          .flatMap((v) => v.split(','))
          .map((v) => v.trim())
          .filter(Boolean)
          .map((v) => (TIMES.has(key) ? one(v) : v))
      : one(values[values.length - 1]);
  }
  return out;
}

export function registerFilmRoutes(app: FastifyInstance, services: ServerServices, rooms: RoomManager): void {
  /** Runs a call on an open project; it ends when the client goes away. */
  const answer = async <T>(
    request: FastifyRequest,
    reply: FastifyReply,
    query: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: z.ZodError } },
    what: string,
    job: (project: Room, args: T, call: CallOptions) => Promise<unknown>,
  ): Promise<unknown> => {
    const { id } = projectParams.parse(request.params);
    const args = query.safeParse(queryArgs(request.query));
    if (!args.success) return badRequest(reply, args.error);
    const room = await openRoomOr404(rooms, id, reply);
    if (!room) return reply;
    const abort = new AbortController();
    reply.raw.once('close', () => abort.abort());
    try {
      return await job(room, args.data, { signal: abort.signal });
    } catch (err) {
      const full = outOfMemoryReply(err, 'render');
      return full ? sendOutOfMemory(reply, full) : sendRestError(reply, err, what);
    }
  };

  app.get('/api/projects/:id/film', (request, reply) =>
    answer(request, reply, overviewQuery, 'reading the film', (p, a, call) =>
      services.film.overview(p, a, call),
    ),
  );

  app.get('/api/projects/:id/film/check', (request, reply) =>
    answer(request, reply, checkQuery, 'checking the film', (p, a, call) => services.film.check(p, a, call)),
  );

  app.get('/api/projects/:id/film/sheet', (request, reply) =>
    answer(request, reply, sheetQuery, 'drawing the film', async (p, a, call) => {
      const of = a.state ? { id: p.id, scene: (await services.history.scene(p.id, a.state)).scene } : p;
      const seen = await services.film.look(of, { ...lookRequest(of.scene, a), sheet: true }, call);
      const [image] = seen.images;
      return reply
        .header('content-type', image.mime)
        .header('cache-control', 'no-store')
        .header('x-film-pictures', `${a.skip + 1}-${a.skip + seen.looks.length}/${seen.of}`)
        .send(Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength));
    }),
  );
}
