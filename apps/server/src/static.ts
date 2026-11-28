import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from 'fastify';
import fastifyStatic from '@fastify/static';
import { pathnameOf } from './auth';
import { isReservedPath, withBaseHref } from './base-path';
import {
  DEFAULT_DESK_EMBED,
  deskHeadersFor,
  deskPageHeaders,
  isDeskPagePath,
  type DeskEmbedSettings,
} from './desk-embed';
import { requestBase } from './request-base';
import { addVary } from './vary';

/** The server's own paths (base-path.ts): they never fall back to the editor's page. */
export { RESERVED_PREFIXES, isReservedPath } from './base-path';

/**
 * Cache policy for a file relative to the public root (posix separators): content-hashed build
 * output under assets/ is immutable; everything else (index.html, sw.js, registerSW.js,
 * workbox-*.js, manifest.webmanifest, icons) must be revalidated so updates reach clients.
 */
export function cacheControlFor(relativePath: string): string {
  return relativePath.replace(/^\/+/, '').startsWith('assets/')
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';
}

/** The pages the server writes per request with the request's `<base href>`. */
type PageFile = 'index.html' | 'desk.html';
const PAGE_FILES: readonly string[] = ['index.html', 'desk.html'] satisfies PageFile[];

/**
 * Whether fastify-static may look for a path in the build itself (its allowedPath, given the decoded
 * path): never a page, at the top or in a folder (through a linked folder, `/x/desk.html` would be
 * the desk page without its headers; the pages are written per request, sendPage), and never the
 * root or a path with a trailing slash, which name no file. The file server looks at the folder
 * when the request comes: it sends a file it finds there, and a path that names no file (none
 * there, or a folder, such as `/icons`) falls to the not-found handler (answeredOnce).
 */
function servedAsFile(pathname: string): boolean {
  const rel = pathname.replace(/^\/+/, '');
  if (rel === '' || rel.endsWith('/')) return false;
  return !PAGE_FILES.includes(rel.slice(rel.lastIndexOf('/') + 1));
}

/**
 * The file server's route (fastify-static's wildcard route), answering with the reply itself once
 * its own handler is done, so that Fastify waits for the answer that handler started. fastify-static
 * answers a path that names a folder without its slash (`/icons`) by calling reply.callNotFound()
 * without returning it: its handler settles while the not-found handler still reads the page, and
 * Fastify would send the route's own answer, an empty 200, before the page (then log "Reply was
 * already sent"). The reply is a thenable that settles once an answer is sent: returned, it holds
 * the route until the not-found handler's answer is out. Every other answer is sent by the time the
 * handler is done, and the reply settles at once.
 */
function answeredOnce(handler: RouteHandlerMethod): RouteHandlerMethod {
  return async function (this: FastifyInstance, request, reply) {
    await handler.call(this, request, reply);
    return reply;
  };
}

/** Whether an If-None-Match header names `etag` (weak comparison, as for GET). */
function notModified(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === '*' || tag === etag);
}

/**
 * Serves the PWA from `publicDir` with SPA fallback (unknown GET routes outside the API get the
 * editor's page). fastify-static sends the build's files as the folder holds them when the request
 * comes, so a build replaced while the server runs is served at once; every other GET or HEAD
 * outside the server's own paths and `/assets/`, a path that names no file of the build and a
 * folder of the build (`/icons`, `/icons/`) alike, gets the editor's page (/desk the desk's). A
 * path the file server cannot look up gets its 403 instead (a segment longer than the file system
 * allows, 255 bytes on Linux, in a folder that exists; a path longer than the system allows once
 * joined to publicDir, 4,095 bytes in all on Linux; a NUL byte), and one that does not decode the
 * router's 400. A server started without a build in publicDir serves the API only until it is
 * restarted (registerStatic looks for index.html once). The two pages, the editor's index.html (at /, /index.html and every path
 * that falls back to it) and the embeddable desk's desk.html (at /desk.html and /desk), are written
 * per request with the request's `<base href>` (docs/subpath.md), with Cache-Control no-cache and
 * Vary: X-Forwarded-Prefix; fastify-static never sends them as they are. The desk page and the
 * built assets get the desk's headers (desk-embed.ts: COEP, CORP, CSP frame-ancestors; never
 * X-Frame-Options). Returns false when there is nothing to serve (API-only mode).
 */
export async function registerStatic(
  app: FastifyInstance,
  publicDir: string | null,
  desk: DeskEmbedSettings = DEFAULT_DESK_EMBED,
): Promise<boolean> {
  const hasIndex = !!publicDir && existsSync(path.join(publicDir, 'index.html'));
  // the path as the client sent it, base included
  const notFound = (request: FastifyRequest, reply: FastifyReply) =>
    reply.code(404).send({ error: `not found: ${pathnameOf(request.originalUrl)}` });

  if (!hasIndex || !publicDir) {
    app.setNotFoundHandler(notFound);
    return false;
  }
  const root = path.resolve(publicDir);
  // fastify-static's route, for GET and HEAD at /*, answering once (answeredOnce) from the start
  let registering = true;
  let fileServerRoutes = 0;
  app.addHook('onRoute', (route) => {
    if (!registering || route.url !== '/*') return;
    route.handler = answeredOnce(route.handler as RouteHandlerMethod);
    fileServerRoutes++;
  });
  await app.register(fastifyStatic, {
    root,
    prefix: '/',
    wildcard: true,
    index: false,
    allowedPath: servedAsFile,
    cacheControl: false,
    etag: true,
    lastModified: true,
    setHeaders(reply, file) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      reply.header('cache-control', cacheControlFor(rel));
      reply.headers(deskHeadersFor(rel, desk));
    },
  });
  registering = false;
  if (fileServerRoutes === 0) throw new Error('@fastify/static registered no route at /*');

  /** A page with the request's `<base href>`, or 404 when the build has no such page. */
  const sendPage = async (
    request: FastifyRequest,
    reply: FastifyReply,
    file: PageFile,
    headers: Record<string, string>,
  ) => {
    let html: string;
    try {
      html = await readFile(path.join(root, file), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return notFound(request, reply);
      throw err;
    }
    const page = withBaseHref(html, requestBase(request));
    const etag = `"${createHash('sha256').update(page).digest('base64url').slice(0, 27)}"`;
    reply.headers({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache',
      etag,
      ...headers,
    });
    // the page depends on X-Forwarded-Prefix: a shared cache keys it on the header
    addVary(reply, 'X-Forwarded-Prefix');
    if (notModified(request.headers['if-none-match'], etag)) return reply.code(304).send();
    return reply.send(page);
  };

  app.setNotFoundHandler((request, reply) => {
    const pathname = pathnameOf(request.url);
    const isPage = request.method === 'GET' || request.method === 'HEAD';
    if (!isPage || isReservedPath(pathname) || pathname.startsWith('/assets/'))
      return notFound(request, reply);
    // the desk's clean URL (/desk): the desk page, never the editor's index.html
    if (isDeskPagePath(pathname)) return sendPage(request, reply, 'desk.html', deskPageHeaders(desk));
    return sendPage(request, reply, 'index.html', {});
  });
  return true;
}
