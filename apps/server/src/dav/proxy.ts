import http, { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { redactUrl } from '../auth';
import type { WebDAVSettings } from '../config';
import type { Log } from '../observability/log';
import { errorMessage } from '../observability/tracing';
import { requestBase, requestBases } from '../request-base';
import { addVary } from '../vary';
import { rewriteIfHeader } from './if-header';
import {
  DAV_PREFIX,
  parseUpstream,
  rewriteDestination,
  rewriteMultistatus,
  toLocalHref,
  upstreamUrlFor,
  type DavUpstream,
} from './rewrite';

/** WebDAV methods Fastify does not know by default. */
export const WEBDAV_EXTRA_METHODS = [
  'PROPFIND',
  'PROPPATCH',
  'MKCOL',
  'MOVE',
  'COPY',
  'LOCK',
  'UNLOCK',
] as const;
const PROXIED_METHODS = ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', ...WEBDAV_EXTRA_METHODS];

/**
 * Request headers forwarded upstream as sent: none of them names a resource by URL or carries the
 * editor's token (`Lock-Token` holds a state token the WebDAV server issued; `If-Match` and
 * `If-None-Match` hold entity tags, `If-Range` an entity tag or a date). Everything else is
 * dropped, the client's cookies and credentials included (its `Authorization`: the WebDAV server
 * gets the server's own, WEBDAV_USERNAME and WEBDAV_PASSWORD), but for the two headers that name
 * resources by URL in the editor's namespace, which are mapped into the WebDAV server's:
 * `Destination` (rewrite.ts rewriteDestination) and the resource tags of `If` (if-header.ts
 * rewriteIfHeader). A token the client sends in the query (`?token=`, any spelling) is left out of
 * the URL, the Destination and the If header's resource tags sent upstream (rewrite.ts
 * upstreamUrlFor).
 */
const FORWARD_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'content-length',
  'content-language',
  'depth',
  'overwrite',
  'if-match',
  'if-none-match',
  'if-modified-since',
  'if-unmodified-since',
  'if-range',
  'range',
  'lock-token',
  'timeout',
  'translate',
];

/** Response headers passed back to the browser. */
const FORWARD_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'cache-control',
  'expires',
  'dav',
  'allow',
  'lock-token',
  'ms-author-via',
];

/**
 * Headers of every answer of the proxy, in place of any the WebDAV server sends: what it stores is
 * never active content on the editor's origin. A document (an uploaded .html or .svg opened in a
 * tab) gets a sandbox of its own, with no scripts and no access to the editor's storage, and is
 * never sniffed as another type. The editor reads WebDAV with fetch, which they leave alone.
 */
const PROXY_RESPONSE_HEADERS = {
  'content-security-policy': 'sandbox',
  'x-content-type-options': 'nosniff',
} as const;

/** Largest multistatus body buffered for href rewriting. */
const MAX_REWRITE_BYTES = 32 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 60_000;

/** Registers the extra WebDAV HTTP methods (must run before routes are added). */
export function registerWebDAVMethods(app: FastifyInstance): void {
  for (const method of WEBDAV_EXTRA_METHODS) {
    if (!app.supportedMethods.includes(method)) app.addHttpMethod(method, { hasBody: true });
  }
}

function sendUpstream(
  url: URL,
  method: string,
  headers: OutgoingHttpHeaders,
  body: Readable | null,
  clientClosed: Promise<void>,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(url, { method, headers, timeout: UPSTREAM_TIMEOUT_MS }, resolve);
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('upstream WebDAV server timed out')));
    void clientClosed.then(() => req.destroy());
    if (body) pipeline(body, req).catch((err) => req.destroy(err));
    else req.end();
  });
}

async function readBody(res: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('upstream response too large');
    chunks.push(chunk as Buffer);
  }
  let buf = Buffer.concat(chunks);
  const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
  if (enc === 'gzip' || enc === 'x-gzip') buf = zlib.gunzipSync(buf);
  else if (enc === 'deflate') buf = zlib.inflateSync(buf);
  else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
  return buf;
}

function upstreamHeaders(incoming: IncomingHttpHeaders, settings: WebDAVSettings): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const name of FORWARD_REQUEST_HEADERS) {
    const v = incoming[name];
    if (v !== undefined) out[name] = v;
  }
  out['user-agent'] = '3d-editor-server (webdav proxy)';
  if (settings.username !== undefined) {
    out.authorization = `Basic ${Buffer.from(`${settings.username}:${settings.password ?? ''}`, 'utf8').toString('base64')}`;
  }
  return out;
}

function isXml(contentType: string | undefined): boolean {
  return !!contentType && /[/+]xml\b/i.test(contentType);
}

/**
 * Same-origin WebDAV access for browsers: `/dav/*` is forwarded to WEBDAV_URL with the server's
 * credentials, never the client's (the query, a Destination and the resource tags of an If header
 * lose their `token` pairs). Paths, and the paths of Destinations and of If resource tags, are
 * confined to the upstream base URL (never an open proxy): a path segment that does not decode, or
 * decodes to `.` or `..` (also before a `;`: `..;`) or to a name with `/`, `\`, an ASCII control
 * character (U+0000-U+001F) or DEL in it (`..%2f`, `.%09.`), is refused, and the URL sent upstream,
 * decoded with its dot segments resolved, is the base or under it (rewrite.ts). C1 controls
 * (U+0080-U+009F, which a header carries as raw bytes 0x80-0x9F) are characters of a name like any
 * other and go upstream percent-encoded (`%C2%80`-`%C2%9F`). URLs in `Destination`, the resource
 * tags of `If`, `Location`, `Content-Location` and the XML the WebDAV server answers WebDAV methods
 * with (multistatus, lock discovery, error conditions; never a GET's body, a stored file) are
 * translated between the two namespaces: the hrefs given out are under the request's base path
 * (`/3d/dav/...`, so that clients behind a reverse proxy can follow them), and a Destination or an If
 * resource tag is accepted with or without it (docs/subpath.md). A Destination outside is refused
 * with 502, and so is an If header with a resource tag outside, the answer naming the first such tag
 * (a token in its query redacted); an If header outside the grammar of if-header.ts (RFC 4918's,
 * narrowed to what WebDAV servers' own parsers read alike), with 400. Every answer carries
 * PROXY_RESPONSE_HEADERS and `Vary: X-Forwarded-Prefix` (with the WebDAV server's Vary), since the
 * hrefs, Location and messages depend on that header.
 */
export async function registerDavProxy(
  app: FastifyInstance,
  settings: WebDAVSettings,
  log: Log,
): Promise<void> {
  const upstream: DavUpstream = parseUpstream(settings.url);

  const handler = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.headers(PROXY_RESPONSE_HEADERS);
    // the hrefs, Location and messages given out depend on the request's base (X-Forwarded-Prefix)
    addVary(reply, 'X-Forwarded-Prefix');
    const target = upstreamUrlFor(upstream, request.url);
    if (!target) return reply.code(400).send({ error: 'invalid WebDAV path' });
    const method = request.method;
    const headers = upstreamHeaders(request.headers, settings);
    // the base path of the hrefs given out (docs/subpath.md)
    const base = requestBase(request);
    // the answer to a Destination or If resource tag outside (a tag named as sent, a token in its
    // query redacted)
    const outside = (what: string) => ({ error: `${what} must be inside ${base}${DAV_PREFIX}/` });
    const destination = request.headers.destination;
    if (typeof destination === 'string') {
      const mapped = rewriteDestination(upstream, destination, requestBases(request));
      // RFC 4918: a destination on another server is refused with 502.
      if (!mapped) return reply.code(502).send(outside('Destination'));
      headers.destination = mapped;
    }
    // the resource tags of If name resources as a Destination does (several If lines, which Node
    // joins with `, `, are no If header the grammar allows)
    const ifHeader = request.headers.if;
    if (ifHeader !== undefined) {
      const text = Array.isArray(ifHeader) ? ifHeader.join(', ') : ifHeader;
      const mapped = rewriteIfHeader(upstream, text, requestBases(request));
      if ('refused' in mapped) {
        if (mapped.refused === 'outside')
          return reply.code(502).send(outside(`If header resource tag <${redactUrl(mapped.tag)}>`));
        return reply.code(400).send({ error: 'invalid If header' });
      }
      headers.if = mapped.header;
    }
    const body =
      request.body instanceof Readable && method !== 'GET' && method !== 'HEAD' ? request.body : null;
    // Resolves when the browser goes away before the response was sent (aborts the upstream call).
    const clientClosed = new Promise<void>((resolve) => {
      reply.raw.once('close', () => {
        if (!reply.raw.writableFinished) resolve();
      });
    });

    let res: IncomingMessage;
    try {
      res = await sendUpstream(target, method, headers, body, clientClosed);
    } catch (err) {
      log.warn({ err: errorMessage(err), method, url: target.pathname }, 'WebDAV upstream request failed');
      return reply.code(502).send({ error: `WebDAV server unreachable: ${errorMessage(err)}` });
    }
    const status = res.statusCode ?? 502;
    if (status === 401 || status === 407) {
      res.resume();
      log.warn({ status }, 'WebDAV upstream rejected the server credentials');
      return reply.code(502).send({
        error: 'the WebDAV server rejected the configured credentials (WEBDAV_USERNAME / WEBDAV_PASSWORD)',
      });
    }
    reply.code(status);
    for (const name of FORWARD_RESPONSE_HEADERS) {
      const v = res.headers[name];
      if (v !== undefined) reply.header(name, v);
    }
    const upstreamVary = res.headers.vary;
    if (upstreamVary) addVary(reply, upstreamVary);
    for (const name of ['location', 'content-location']) {
      const v = res.headers[name];
      if (typeof v !== 'string') continue;
      reply.header(name, toLocalHref(upstream, v, base) ?? v);
    }

    const contentType = res.headers['content-type'];
    // the XML a WebDAV method is answered with names resources by URL (a multistatus, the lockroot
    // of a LOCK, the hrefs of an error condition such as lock-token-submitted); a GET's body is a
    // stored file, sent as it is
    const ownXml = method !== 'GET' && method !== 'HEAD' && status !== 204 && status !== 304;
    if (ownXml && isXml(contentType)) {
      let xml: string;
      try {
        xml = (await readBody(res, MAX_REWRITE_BYTES)).toString('utf8');
      } catch (err) {
        return reply.code(502).send({ error: `invalid WebDAV response: ${errorMessage(err)}` });
      }
      reply.removeHeader('content-length');
      reply.removeHeader('content-encoding');
      return reply.send(rewriteMultistatus(xml, upstream, base));
    }
    if (method === 'HEAD' || status === 204 || status === 304) {
      res.resume();
      return reply.send();
    }
    return reply.send(res);
  };

  await app.register(async (scope) => {
    // Bodies are streamed to the upstream server untouched (no parsing, no size limit here).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_request, payload, done) => done(null, payload));
    for (const url of [DAV_PREFIX, `${DAV_PREFIX}/*`]) {
      scope.route({ method: PROXIED_METHODS, url, handler });
    }
  });
}
