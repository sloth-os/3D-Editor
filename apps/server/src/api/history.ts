import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { strictArgObject } from '@3d-editor/core';
import type { BackPatch } from '../history/service';
import { isCancelled } from '../render';
import type { ServerServices } from '../services';
import { ProjectMemoryError } from '../sync/project-memory';
import type { Room } from '../sync/room';
import type { RoomManager } from '../sync/room-manager';
import { badRequest, sendRestError } from './errors';
import { openRoomOr404 } from './projects';

/*
 * REST routes of the versions of a project (docs/storage-and-sync.md "Versions"), the same service as the tool
 * project_history:
 *   GET    /api/projects/:id/history?limit=&query=               the states, newest first
 *   POST   /api/projects/:id/history {name, who?}                keeps the project as it is
 *   PATCH  /api/projects/:id/history/:state {name|null}          names a state
 *   DELETE /api/projects/:id/history/:state                      removes it
 *   GET    /api/projects/:id/history/:state/compare[?with=]      what is otherwise now, or in a later state
 *   POST   /api/projects/:id/history/:state/open {name?}         a project of its own
 *   POST   /api/projects/:id/history/:state/restore {approved?, who?, patch?}
 *   POST   /api/projects/:id/history/:state/take {things?, shots?, who?, patch?}
 * With `patch: true` the last two change nothing: they answer with what is to be written (core readPatch), which the
 * browser writes into its own document, so that Ctrl+Z takes it back.
 */

const params = z.object({ id: z.string().min(1), state: z.string().min(1).max(200) });
const ref = z.string().trim().min(1).max(200);
const who = z.string().trim().min(1).max(80).optional();
const listQuery = strictArgObject({
  limit: z.coerce.number().int().min(1).max(2000).default(200),
  query: z.string().max(200).optional(),
  token: z.string().optional(),
});
const compareQuery = strictArgObject({ with: ref.optional(), token: z.string().optional() });
const saveBody = strictArgObject({ name: ref, who });
const nameBody = strictArgObject({ name: ref.nullable() });
const openBody = strictArgObject({ name: ref.optional() });
const restoreBody = strictArgObject({
  approved: z.boolean().optional(),
  who,
  patch: z.boolean().default(false),
});
const takeBody = strictArgObject({
  things: z.array(z.string().trim().min(1).max(400)).min(1).max(50).optional(),
  shots: z.array(ref).min(1).max(100).optional(),
  who,
  patch: z.boolean().default(false),
});

const sendPatch = (reply: FastifyReply, r: BackPatch): FastifyReply =>
  reply
    .header('content-type', 'application/octet-stream')
    .header('cache-control', 'no-store')
    .send(Buffer.from(r.patch.buffer, r.patch.byteOffset, r.patch.byteLength));

export function registerHistoryRoutes(
  app: FastifyInstance,
  services: ServerServices,
  rooms: RoomManager,
): void {
  const { history } = services;

  const answer = async <T>(
    request: FastifyRequest,
    reply: FastifyReply,
    schema: z.ZodType<T>,
    given: unknown,
    what: string,
    job: (room: Room, state: string, args: T, signal: AbortSignal) => Promise<unknown>,
  ): Promise<unknown> => {
    const p = params.partial({ state: true }).parse(request.params);
    const args = schema.safeParse(given ?? {});
    if (!args.success) return badRequest(reply, args.error);
    const room = await openRoomOr404(rooms, p.id, reply);
    if (!room) return reply;
    const abort = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) abort.abort();
    });
    try {
      return await job(room, p.state ?? '', args.data, abort.signal);
    } catch (err) {
      if (isCancelled(err)) return reply.code(499).send({ error: `${what}: cancelled` });
      if (err instanceof ProjectMemoryError)
        return reply.code(507).send({ error: err.message, code: 'OUT_OF_MEMORY' });
      return sendRestError(reply, err, what);
    }
  };

  const base = '/api/projects/:id/history';
  app.get(base, (q, reply) =>
    answer(q, reply, listQuery, q.query, 'reading the versions', (room, _s, a) => history.list(room.id, a)),
  );
  app.post(base, (q, reply) =>
    answer(q, reply, saveBody, q.body, 'keeping a version', (room, _s, a) => history.save(room, a)),
  );
  app.patch(`${base}/:state`, (q, reply) =>
    answer(q, reply, nameBody, q.body, 'naming a version', (room, s, a) =>
      history.rename(room.id, s, a.name),
    ),
  );
  app.delete(`${base}/:state`, (q, reply) =>
    answer(q, reply, z.unknown(), {}, 'removing a version', (room, s) => history.remove(room.id, s)),
  );
  app.get(`${base}/:state/compare`, (q, reply) =>
    answer(q, reply, compareQuery, q.query, 'comparing versions', (room, s, a, signal) =>
      history.compare(room, s, a.with, signal),
    ),
  );
  app.post(`${base}/:state/open`, (q, reply) =>
    answer(q, reply, openBody, q.body, 'opening a version', async (room, s, a, signal) => {
      const r = await history.open(room.id, s, a.name, signal);
      return reply.code(201).send({ id: r.room.id, name: r.room.scene.name, state: r.state });
    }),
  );
  app.post(`${base}/:state/restore`, (q, reply) =>
    answer(q, reply, restoreBody, q.body, 'restoring a version', async (room, s, a, signal) => {
      const what = { restore: { approved: a.approved } };
      return a.patch
        ? sendPatch(reply, await history.goBackPatch(room, s, what, { who: a.who, signal }))
        : history.goBackHere(room, s, what, { who: a.who, signal });
    }),
  );
  app.post(`${base}/:state/take`, (q, reply) =>
    answer(q, reply, takeBody, q.body, 'taking from a version', async (room, s, a, signal) => {
      const what = { take: { things: a.things, shots: a.shots } };
      return a.patch
        ? sendPatch(reply, await history.goBackPatch(room, s, what, { who: a.who, signal }))
        : history.goBackHere(room, s, what, { who: a.who, signal });
    }),
  );
}
