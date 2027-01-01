import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PROJECT_FILE_EXTENSION, PROJECT_FILE_MIME, THING_KINDS, strictArgObject } from '@3d-editor/core';
import { PROJECT_FILE_LIMIT } from '../library/service';
import { isCancelled } from '../render';
import type { ServerServices } from '../services';
import { ProjectMemoryError } from '../sync/project-memory';
import { ProjectNameTakenError } from '../sync/project-names';
import type { RoomManager } from '../sync/room-manager';
import type { Room } from '../sync/room';
import { badRequest, sendRestError } from './errors';
import { nameTaken, openRoomOr404, safeFileName } from './projects';

/*
 * REST routes of the library and of project files (docs/library.md), the same service as the library_* tools:
 *   GET    /api/projects/:id/things?kinds=&query=&limit=        what the project offers
 *   GET    /api/projects/:id/file[?things=a,b][&motion=1][&picture=0]   the project, or some of its things, as a .3dproject
 *   POST   /api/projects/file[?name=]                           a new project from such a file (the body as it is)
 *   GET    /api/library?query=&kind=&limit=                     the items of the library
 *   POST   /api/library {project, thing, name?, tags?, replace?}   keeps a thing of a project
 *   GET    /api/library/:item          PATCH {name?, tags?}     DELETE
 *   GET    /api/library/:item/file     GET /api/library/:item/picture
 * The browser brings things in itself, with the operators library.append and library.update on the file it gets
 * here, so that Ctrl+Z takes them away again.
 */

const projectParams = z.object({ id: z.string().min(1) });
const itemParams = z.object({ item: z.string().min(1).max(400) });
const flag = z.enum(['1', 'true', '0', 'false']).transform((v) => v === '1' || v === 'true');
/** 'a,b', or the parameter given several times (names with a comma in them). */
const names = z
  .union([z.string(), z.array(z.string())])
  .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean));

const thingsQuery = strictArgObject({
  kinds: names.pipe(z.array(z.enum(THING_KINDS))).optional(),
  query: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(500),
  token: z.string().optional(),
});
const fileQuery = strictArgObject({
  things: names.pipe(z.array(z.string().max(400)).min(1).max(100)).optional(),
  motion: flag.optional(),
  /** '0': without the picture of the first thing, which may take ten seconds to draw. */
  picture: flag.default(true),
  token: z.string().optional(),
});
const openQuery = strictArgObject({
  name: z.string().trim().min(1).max(200).optional(),
  token: z.string().optional(),
});
const listQuery = strictArgObject({
  query: z.string().max(200).optional(),
  kind: z.enum(THING_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(200),
  token: z.string().optional(),
});
const tags = z.array(z.string().max(60)).max(30);
const saveBody = strictArgObject({
  project: z.string().min(1),
  thing: z.string().trim().min(1).max(400),
  name: z.string().trim().min(1).max(200).optional(),
  tags: tags.optional(),
  replace: z.boolean().optional(),
});
const changeBody = strictArgObject({
  name: z.string().trim().min(1).max(200).optional(),
  tags: tags.optional(),
});

const buffer = (b: Uint8Array): Buffer => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

/** Aborts when the client goes away before its answer was sent. */
function gone(reply: FastifyReply): AbortSignal {
  const abort = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) abort.abort();
  });
  return abort.signal;
}

/** Warnings as a header, which is bytes: names in other scripts travel encoded. Those that do not fit are left out. */
export function warningsHeader(warnings: readonly string[], most = 4000): string {
  const fit = [...warnings];
  const text = () => encodeURIComponent(JSON.stringify(fit));
  while (fit.length && text().length > most) fit.pop();
  return text();
}

function sendProjectFile(reply: FastifyReply, name: string, file: Uint8Array): FastifyReply {
  return reply
    .header('content-type', PROJECT_FILE_MIME)
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-disposition',
      `attachment; filename="${safeFileName(name, PROJECT_FILE_EXTENSION.slice(1))}"`,
    )
    .header('cache-control', 'no-store')
    .send(buffer(file));
}

export async function registerLibraryRoutes(
  app: FastifyInstance,
  services: ServerServices,
  rooms: RoomManager,
): Promise<void> {
  const { library } = services;

  const failed = (reply: FastifyReply, err: unknown, what: string): FastifyReply => {
    if (isCancelled(err)) return reply.code(499).send({ error: `${what}: cancelled` });
    if (err instanceof ProjectNameTakenError) return nameTaken(reply, err);
    if (err instanceof ProjectMemoryError)
      return reply.code(507).send({ error: err.message, code: 'OUT_OF_MEMORY' });
    return sendRestError(reply, err, what);
  };

  /** Runs `job` on an open project. */
  const onProject = async (
    request: FastifyRequest,
    reply: FastifyReply,
    what: string,
    job: (room: Room, signal: AbortSignal) => Promise<unknown>,
  ): Promise<unknown> => {
    const { id } = projectParams.parse(request.params);
    const room = await openRoomOr404(rooms, id, reply);
    if (!room) return reply;
    try {
      return await job(room, gone(reply));
    } catch (err) {
      return failed(reply, err, what);
    }
  };

  app.get('/api/projects/:id/things', async (request, reply) => {
    const q = thingsQuery.safeParse(request.query ?? {});
    if (!q.success) return badRequest(reply, q.error);
    return onProject(request, reply, 'listing the things', (room, signal) =>
      library.things(room, q.data, signal),
    );
  });

  app.get('/api/projects/:id/file', async (request, reply) => {
    const q = fileQuery.safeParse(request.query ?? {});
    if (!q.success) return badRequest(reply, q.error);
    const { things, motion, picture } = q.data;
    return onProject(request, reply, 'saving the project file', async (room, signal) => {
      if (!things) return sendProjectFile(reply, room.scene.name, await library.pack(room, signal));
      const t = await library.take(room, { things, motion, picture }, signal);
      if (t.warnings.length) reply.header('x-warnings', warningsHeader(t.warnings));
      return sendProjectFile(reply, t.things.length === 1 ? t.things[0].name : room.scene.name, t.file);
    });
  });

  // a project file comes as it is, whatever type the browser gives it
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: PROJECT_FILE_LIMIT },
      (_request, body, done) => done(null, body),
    );
    scope.post('/api/projects/file', { bodyLimit: PROJECT_FILE_LIMIT }, async (request, reply) => {
      const q = openQuery.safeParse(request.query ?? {});
      if (!q.success) return badRequest(reply, q.error);
      const body = request.body;
      if (!Buffer.isBuffer(body) || !body.length)
        return badRequest(reply, `the body must be a project file (${PROJECT_FILE_EXTENSION})`);
      try {
        const room = await library.open(body, q.data.name, gone(reply));
        return await reply.code(201).send({ id: room.id, name: room.scene.name });
      } catch (err) {
        return failed(reply, err, 'opening the project file');
      }
    });
  });

  app.get('/api/library', async (request, reply) => {
    const q = listQuery.safeParse(request.query ?? {});
    if (!q.success) return badRequest(reply, q.error);
    try {
      return await library.list(q.data);
    } catch (err) {
      return failed(reply, err, 'listing the library');
    }
  });

  app.post('/api/library', async (request, reply) => {
    const body = saveBody.safeParse(request.body ?? {});
    if (!body.success) return badRequest(reply, body.error);
    const { project, ...o } = body.data;
    const room = await openRoomOr404(rooms, project, reply);
    if (!room) return reply;
    try {
      const { item, warnings } = await library.save(room, o, gone(reply));
      return await reply.code(item.revision > 1 ? 200 : 201).send({ item, warnings });
    } catch (err) {
      return failed(reply, err, 'saving to the library');
    }
  });

  const onItem = async (
    request: FastifyRequest,
    reply: FastifyReply,
    what: string,
    job: (item: string) => Promise<unknown>,
  ): Promise<unknown> => {
    const p = itemParams.safeParse(request.params);
    if (!p.success) return badRequest(reply, p.error);
    try {
      return await job(p.data.item);
    } catch (err) {
      return failed(reply, err, what);
    }
  };

  app.get('/api/library/:item', (request, reply) =>
    onItem(request, reply, 'library item', (ref) => library.item(ref)),
  );

  app.get('/api/library/:item/file', (request, reply) =>
    onItem(request, reply, 'library file', async (ref) => {
      const item = await library.item(ref);
      return sendProjectFile(reply, item.name, await library.file(item.id));
    }),
  );

  app.get('/api/library/:item/picture', (request, reply) =>
    onItem(request, reply, 'library picture', async (ref) => {
      const item = await library.item(ref);
      const etag = `"${item.id}-${item.revision}"`;
      reply.header('cache-control', 'private, no-cache').header('etag', etag);
      if (request.headers['if-none-match'] === etag) return reply.code(304).send();
      const picture = item.picture ? await library.picture(item.id) : null;
      if (!picture)
        return reply.code(404).send({ error: `'${item.name}' has no picture`, code: 'NOT_FOUND' });
      return reply
        .header('content-type', 'image/png')
        .header('x-content-type-options', 'nosniff')
        .send(buffer(picture));
    }),
  );

  app.patch('/api/library/:item', async (request, reply) => {
    const body = changeBody.safeParse(request.body ?? {});
    if (!body.success) return badRequest(reply, body.error);
    return onItem(request, reply, 'library item', (ref) => library.change(ref, body.data));
  });

  app.delete('/api/library/:item', (request, reply) =>
    onItem(request, reply, 'library item', async (ref) => {
      await library.remove(ref);
      return reply.code(204).send();
    }),
  );
}
