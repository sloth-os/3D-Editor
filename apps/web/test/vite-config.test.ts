// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  createServer,
  preview,
  type Connect,
  type Plugin,
  type PreviewServer,
  type ViteDevServer,
} from 'vite';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { VITE_SERVER_ROUTES } from '../../server/src/desk-embed';
import config from '../vite.config';

/*
 * The dev and preview servers' middleware of vite.config.ts (deskEmbedHeaders; docs/embedding.md
 * "Development", docs/subpath.md "The web app"), run on requests as connect hands them to it: the
 * editor's page with the root's <base href> where the editor server's fallback answers it (in dev
 * at /desk/ and /desk.html/ and at a path Vite would read as another, in preview also at every
 * other page the browser opens at a path that names no built file), a 404 for a file Vite may not
 * serve, a 403 for a path with an empty or dot segment and a 404 for any other method than GET and
 * HEAD outside the proxied routes, as the server answers them, and everything else left to Vite.
 * And the dev and preview servers Vite starts with this config, where Vite's CORS middleware
 * answers an OPTIONS to a path before that middleware sees it, the asterisk form `OPTIONS *`
 * reaches no middleware (404, with a '#' too), in dev Vite answers a path or absolute-form target
 * with '#' with 400 before any middleware, whatever its method but CONNECT, and a WebSocket upgrade
 * reaches no middleware either: Vite's proxy takes one to /sync, the one proxied route that takes
 * upgrades, to the editor server, with a '#' too. desk-embed.test.ts beside the server's tests holds the decisions themselves (viteDeskRoute).
 */

/** The plugin of vite.config.ts with the middleware. */
const plugin = (config.plugins as unknown[])
  .flat(Infinity)
  .find((p): p is Plugin => (p as Plugin | null)?.name === 'desk-embed-headers')!;

/**
 * What the middleware did with one request: the answer it ended and whether it passed the request
 * on, both kept until the request is done with (a request it answers must never reach Vite too).
 */
interface Outcome {
  /** Passed on to Vite (next()), with the request's url as the middleware left it. */
  next?: { url: string; error?: unknown };
  status?: number;
  headers: Record<string, string | number>;
  body?: string;
}

/** Runs the middleware on one request. */
function run(
  middleware: Connect.NextHandleFunction,
  method: string,
  url: string,
  accept?: string,
): Promise<Outcome> {
  return new Promise((done) => {
    const outcome: Outcome = { headers: {} };
    const finish = () => setImmediate(() => done(outcome));
    const req = { method, url, originalUrl: url, headers: accept === undefined ? {} : { accept } };
    const res = {
      statusCode: 200,
      setHeader: (name: string, value: string | number) => void (outcome.headers[name.toLowerCase()] = value),
      end: (body?: string) => {
        outcome.status = res.statusCode;
        outcome.body = body;
        finish();
      },
    };
    middleware(req as never, res as never, (error?: unknown) => {
      outcome.next = { url: req.url, error };
      finish();
    });
  });
}

/** Chromium's Accept of a page it opens, and of a script a page loads. */
const PAGE = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
const FILE = '*/*';

/**
 * Paths with an empty or dot segment, also spelled `%2e` or with a backslash, which the server
 * answers with 403 (a GET or HEAD) or 404, and Vite would read as another path: `//desk.html` as the
 * desk page without its headers, `/api/../desk.html` sent through the proxy as /desk.html.
 */
const NOT_CANONICAL = [
  '//desk.html',
  '//desk.html?embed=1',
  '///desk.html',
  '/desk.html//',
  '/desk//',
  '//',
  '///',
  '/./x',
  '/./desk.html',
  '/x/../y',
  '/x/../desk.html',
  '/%2e/desk.html',
  '/x/%2e%2e/desk.html',
  '/x%5c..%5cdesk.html',
  '/api/../desk.html',
  '/api//config',
  '/assets/../desk.html',
  '/src/../desk.html',
  'http://localhost:4173//desk.html',
];

const root = mkdtempSync(join(tmpdir(), 'vite-config-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
// the app's index.html: the page the dev server makes, and in preview a file outside the build
const source = '<!doctype html>\n<html>\n  <head>\n    <meta charset="UTF-8" />\n  </head>\n</html>\n';
writeFileSync(join(root, 'index.html'), source);

/** Expects the middleware to answer every path of NOT_CANONICAL as the server does. */
async function expectServerAnswersForNotCanonical(middleware: Connect.NextHandleFunction) {
  for (const url of NOT_CANONICAL) {
    for (const [method, accept] of [
      ['GET', PAGE],
      ['GET', FILE],
      ['HEAD', PAGE],
    ] as const) {
      const got = await run(middleware, method, url, accept);
      expect(got, `${method} ${url}`).toMatchObject({
        status: 403,
        body: method === 'HEAD' ? undefined : expect.stringMatching(/^forbidden: /),
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
      expect(got.next, `${method} ${url}`).toBeUndefined();
      expect(got.headers['content-security-policy'], `${method} ${url}`).toBeUndefined();
    }
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const got = await run(middleware, method, url, PAGE);
      expect(got, `${method} ${url}`).toMatchObject({
        status: 404,
        body: expect.stringMatching(/^not found: /),
      });
      expect(got.next, `${method} ${url}`).toBeUndefined();
    }
  }
}

/**
 * Expects any other method than GET and HEAD to get 404 outside the proxied routes, as on the server
 * (an OPTIONS to a path never reaches the middleware on Vite's servers: their CORS middleware
 * answers it first, as the servers' own tests below show).
 */
async function expectServerAnswersForWrites(middleware: Connect.NextHandleFunction) {
  for (const url of ['/', '/x/y', '/index.html', '/desk.html', '/desk', '/desk/', '/assets/main-1a2b.js'])
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const got = await run(middleware, method, url, PAGE);
      expect(got, `${method} ${url}`).toMatchObject({ status: 404, body: `not found: ${url}\n` });
      expect(got.next, `${method} ${url}`).toBeUndefined();
    }
  // the proxied routes take every method
  for (const url of ['/api/projects', '/dav/3d-editor/x.json', '/mcp', '/otlp/v1/traces'])
    expect(await run(middleware, 'POST', url, FILE), url).toMatchObject({ next: { url } });
}

describe("the preview server's middleware", () => {
  // a build: relative URLs, as `npm run build` writes them
  const built =
    '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <script type="module" src="./assets/main-1a2b.js"></script>\n  </head>\n  <body><div id="app"></div></body>\n</html>\n';
  mkdirSync(join(root, 'dist/assets'), { recursive: true });
  mkdirSync(join(root, 'dist/icons'));
  writeFileSync(join(root, 'dist/index.html'), built);
  writeFileSync(join(root, 'dist/desk.html'), '<!doctype html><title>desk</title>');
  writeFileSync(join(root, 'dist/sw.js'), '// sw');
  writeFileSync(join(root, 'dist/assets/main-1a2b.js'), '// main');
  writeFileSync(join(root, 'dist/icons/icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  let middleware!: Connect.NextHandleFunction;
  (plugin.configurePreviewServer as (server: PreviewServer) => void)({
    middlewares: { use: (fn: Connect.NextHandleFunction) => (middleware = fn) },
    config: { root, build: { outDir: 'dist' } },
  } as unknown as PreviewServer);
  const page = built.replace('<head>', '<head>\n    <base href="/" />');

  it('answers every page the browser opens at a path that names no built file with the built page and <base href="/">', async () => {
    for (const url of [
      '/x/y',
      '/x/y?project=p1',
      '/desk/',
      '/desk.html/',
      '/desk/x',
      '/icons/',
      '/index.html/',
    ]) {
      const got = await run(middleware, 'GET', url, PAGE);
      expect(got, url).toMatchObject({ status: 200, body: page });
      expect(got.headers, url).toMatchObject({
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-cache',
        'content-length': Buffer.byteLength(page),
      });
    }
    // a HEAD: the page's headers without its body
    expect(await run(middleware, 'HEAD', '/x/y', PAGE)).toMatchObject({
      status: 200,
      body: undefined,
      headers: { 'content-length': Buffer.byteLength(page) },
    });
    // /desk/ and /desk.html/ whatever the Accept, as the server answers them
    for (const url of ['/desk/', '/desk.html/'])
      expect(await run(middleware, 'GET', url, FILE), url).toMatchObject({ status: 200, body: page });
  });

  it('reads a path as naming no built file when it names a folder of the build, a file outside the build once decoded, has an empty or dot segment once decoded, or does not decode: the page for a page the browser opens, 404 otherwise, never passed on', async () => {
    // /icons is a folder of the build; /..%2findex.html is the index.html beside the build (in
    // root) once its %2F is decoded, as Vite's file server decodes it; /%2fdesk.html and
    // /.%2fdesk.html are the desk page once decoded (//desk.html, /./desk.html), which Vite would
    // serve without its headers; /%E0%A4%A does not decode
    for (const url of ['/icons', '/..%2findex.html', '/%2fdesk.html', '/.%2fdesk.html', '/%E0%A4%A']) {
      const opened = await run(middleware, 'GET', url, PAGE);
      expect(opened, url).toMatchObject({ status: 200, body: page });
      expect(opened.next, url).toBeUndefined();
      const loaded = await run(middleware, 'GET', url, FILE);
      expect(loaded, url).toMatchObject({ status: 404, body: `not found: ${url}\n` });
      expect(loaded.next, url).toBeUndefined();
    }
  });

  it('answers a file the build does not have with 404, never with a page', async () => {
    for (const [url, accept] of [
      ['/x/assets/main-1a2b.js', FILE],
      ['/x/y', FILE],
      ['/missing.png', 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'],
      ['/assets/missing-1a2b.js', FILE],
      ['/assets/missing-1a2b.js', PAGE],
      ['/x/y', undefined],
    ] as const) {
      const got = await run(middleware, 'GET', url, accept);
      expect(got, url).toMatchObject({ status: 404, body: `not found: ${url}\n` });
      expect(got.headers['content-type'], url).toBe('text/plain; charset=utf-8');
      expect(got.next, url).toBeUndefined();
    }
  });

  it('answers a path with an empty or dot segment as the server does (403, any other method 404), never as the path Vite would read', async () => {
    await expectServerAnswersForNotCanonical(middleware);
  });

  it('answers any other method than GET and HEAD with 404 outside the proxied routes, as the server does', async () => {
    await expectServerAnswersForWrites(middleware);
  });

  it('leaves the built files, the root, the desk and the proxied routes to Vite, with their headers', async () => {
    for (const url of [
      '/',
      '/?project=p1',
      '/index.html',
      '/sw.js',
      '/assets/main-1a2b.js',
      '/icons/icon.svg',
    ])
      for (const accept of [PAGE, FILE])
        expect(await run(middleware, 'GET', url, accept), url).toMatchObject({ next: { url } });
    expect((await run(middleware, 'GET', '/assets/main-1a2b.js', FILE)).headers).toMatchObject({
      'cross-origin-resource-policy': 'cross-origin',
    });
    expect(await run(middleware, 'GET', '/desk.html?embed=1', PAGE)).toMatchObject({
      next: { url: '/desk.html?embed=1' },
      headers: { 'content-security-policy': 'frame-ancestors *' },
    });
    expect(await run(middleware, 'GET', '/desk?embed=1', PAGE)).toMatchObject({
      next: { url: '/desk.html?embed=1' },
    });
    for (const url of ['/api/config', '/sync/p1', '/mcp', '/dav/x', '/otlp/v1/traces'])
      expect(await run(middleware, 'GET', url, PAGE), url).toMatchObject({ next: { url }, headers: {} });
  });

  it('reads the request target as the server does and hands it to Vite in that form: an absolute-form target by its path, percent-encoded letters and digits decoded', async () => {
    const desk = {
      'content-security-policy': 'frame-ancestors *',
      'cross-origin-resource-policy': 'cross-origin',
    };
    // Vite itself serves the editor's page for an absolute-form target of the desk page
    for (const [url, passed] of [
      ['http://localhost:4173/desk.html', '/desk.html'],
      ['http://localhost:4173/desk.html?embed=1', '/desk.html?embed=1'],
      ['http://localhost:4173/desk?embed=1', '/desk.html?embed=1'],
      ['/%64esk', '/desk.html'],
      ['/%64esk.html', '/desk.html'],
      ['/desk%2ehtml', '/desk.html'],
    ])
      expect(await run(middleware, 'GET', url, PAGE), url).toMatchObject({
        next: { url: passed },
        headers: desk,
      });
    for (const [url, passed] of [
      ['http://localhost:4173/', '/'],
      ['http://localhost:4173/sw.js', '/sw.js'],
      ['http://localhost:4173/assets/main-1a2b.js?v=1', '/assets/main-1a2b.js?v=1'],
      ['/%69ndex.html', '/index.html'],
    ])
      expect(await run(middleware, 'GET', url, FILE), url).toMatchObject({ next: { url: passed } });
    expect(await run(middleware, 'GET', 'http://localhost:4173/x/y', PAGE)).toMatchObject({
      status: 200,
      body: page,
    });
  });
});

describe("the dev server's middleware", () => {
  const transformIndexHtml = vi.fn(async (_url: string, html: string) =>
    html.replace('</head>', '<script type="module" src="/@vite/client"></script></head>'),
  );
  let middleware!: Connect.NextHandleFunction;
  (plugin.configureServer as (server: ViteDevServer) => void)({
    middlewares: { use: (fn: Connect.NextHandleFunction) => (middleware = fn) },
    config: { root, build: { outDir: 'dist' } },
    transformIndexHtml,
  } as unknown as ViteDevServer);
  const page = source
    .replace('<head>', '<head>\n    <base href="/" />')
    .replace('</head>', '<script type="module" src="/@vite/client"></script></head>');

  it('answers /desk/ and /desk.html/ with the page Vite makes of index.html and <base href="/">', async () => {
    for (const url of ['/desk/', '/desk.html/?project=p1']) {
      transformIndexHtml.mockClear();
      const got = await run(middleware, 'GET', url, PAGE);
      expect(transformIndexHtml, url).toHaveBeenCalledExactlyOnceWith('/index.html', source, url);
      expect(got, url).toMatchObject({
        status: 200,
        body: page,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    expect(await run(middleware, 'HEAD', '/desk/', FILE)).toMatchObject({ status: 200, body: undefined });
  });

  it('leaves every other path Vite may serve to it: its own page at deeper paths, also with a trailing slash, the desk with its headers, the modules', async () => {
    for (const url of ['/', '/x/y', '/x/', '/x/y/', '/3d/', '/index.html', '/src/main.tsx', '/api/config'])
      expect(await run(middleware, 'GET', url, PAGE), url).toMatchObject({ next: { url } });
    expect(await run(middleware, 'GET', '/desk', PAGE)).toMatchObject({
      next: { url: '/desk.html' },
      headers: { 'content-security-policy': 'frame-ancestors *' },
    });
    expect((await run(middleware, 'GET', '/src/main.tsx', FILE)).headers).toMatchObject({
      'cross-origin-resource-policy': 'cross-origin',
    });
  });

  it("leaves Vite's own URLs to it with the asset headers: its client, the modules and workers, the pre-bundled dependencies, the files under /@fs/", async () => {
    for (const url of [
      '/@vite/client',
      '/src/main.tsx',
      '/src/embed/stage.worker.ts?worker_file&type=module',
      '/node_modules/.vite/deps/preact.js?v=1a2b3c4d',
      `/@fs${root}/src/x.ts`,
      '/@id/__x00__virtual:pwa-register',
    ])
      expect(await run(middleware, 'GET', url, FILE), url).toMatchObject({
        next: { url },
        headers: { 'cross-origin-resource-policy': 'cross-origin' },
      });
  });

  it("answers a path Vite would read as another (a decoded %2F, an HTML file other than the app's two pages, a path in the build's folder, one that does not decode) as one that names no file, never passed on", async () => {
    for (const url of [
      '/x%2f..%2fdesk',
      '/%2fdesk.html',
      // the desk page once decoded (//desk, /./desk), as Vite serves /desk: by its empty or dot
      // segment, being no HTML file
      '/%2fdesk',
      '/.%2fdesk',
      '/dist/desk',
      '/dist/desk.html',
      '/%E0%A4%A.html',
      '/%E0%A4%A',
    ]) {
      const opened = await run(middleware, 'GET', url, PAGE);
      expect(opened, url).toMatchObject({ status: 200, body: page });
      expect(opened.next, url).toBeUndefined();
      const loaded = await run(middleware, 'GET', url, FILE);
      expect(loaded, url).toMatchObject({ status: 404, body: `not found: ${url}\n` });
      expect(loaded.next, url).toBeUndefined();
    }
    // an HTML file under /@fs/ (Vite would serve it as a page): 404, without the page headers
    for (const accept of [PAGE, FILE]) {
      const got = await run(middleware, 'GET', `/@fs${root}/desk.html`, accept);
      expect(got).toMatchObject({ status: 404, headers: { 'cross-origin-resource-policy': 'cross-origin' } });
      expect(got.headers['content-security-policy']).toBeUndefined();
      expect(got.next).toBeUndefined();
    }
  });

  it('answers a path with an empty or dot segment as the server does (403, any other method 404), never as the path Vite would read', async () => {
    await expectServerAnswersForNotCanonical(middleware);
    for (const url of [`/@fs/${root}/desk.html`, `/@fs${root}/./desk.html`, `/@fs${root}/src/../desk.html`])
      expect(await run(middleware, 'GET', url, PAGE), url).toMatchObject({ status: 403 });
  });

  it('answers any other method than GET and HEAD with 404 outside the proxied routes, as the server does', async () => {
    await expectServerAnswersForWrites(middleware);
  });

  it('passes an error making the page on to Vite', async () => {
    transformIndexHtml.mockRejectedValueOnce(new Error('broken index.html'));
    const got = await run(middleware, 'GET', '/desk/', PAGE);
    expect((got.next?.error as Error).message).toBe('broken index.html');
  });
});

describe('the dev and preview servers Vite starts with vite.config.ts', () => {
  const configFile = fileURLToPath(new URL('../vite.config.ts', import.meta.url));

  /** One request to 127.0.0.1:port, as a client sends it (no proxy, no agent), and its whole answer. */
  const send = (port: number, method: string, path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status?: number; headers: http.IncomingHttpHeaders; body: string }>((done, fail) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => done({ status: res.statusCode, headers: res.headers, body }));
      });
      req.on('error', fail);
      req.end();
    });

  /**
   * An OPTIONS to a path gets 204 with no body from Vite's CORS middleware, which answers it before
   * the middleware of this config and the proxy, at every path (an absolute-form target's too), with
   * or without a preflight's headers; the asterisk form `OPTIONS *` names no path, and connect runs
   * no middleware for it: 404, also with a '#' (`OPTIONS *#`). In dev a path or absolute-form target
   * with '#' gets 400 with no body, whatever its method but CONNECT (Node closes that one
   * unanswered): Vite answers it before any middleware (in
   * preview, an OPTIONS with one gets 204). Any other method but GET and HEAD reaches the
   * middleware, which answers it with 404 outside the proxied routes (docs/embedding.md
   * "Development").
   */
  async function expectOptionsAndOtherMethods(port: number, dev: boolean) {
    const preflight = { origin: 'https://host.example', 'access-control-request-method': 'PUT' };
    for (const path of [
      '/',
      '/x/y',
      '/desk.html',
      '/desk',
      '/assets/main-1a2b.js',
      '/src/main.tsx',
      '//desk.html',
      '/%2fdesk.html',
      '/api/config',
      '/dav/x',
      `http://127.0.0.1:${port}/desk.html`,
    ])
      for (const headers of [{}, preflight]) {
        const got = await send(port, 'OPTIONS', path, headers);
        expect(got, `OPTIONS ${path}`).toMatchObject({
          status: 204,
          body: '',
          headers: {
            'content-length': '0',
            'access-control-allow-methods': 'GET,HEAD,PUT,PATCH,POST,DELETE',
          },
        });
      }
    for (const target of ['*', '*#'])
      for (const headers of [{}, preflight])
        expect(await send(port, 'OPTIONS', target, headers), `OPTIONS ${target}`).toMatchObject({
          status: 404,
        });
    for (const path of ['/x#frag', '/desk.html#frag', `http://127.0.0.1:${port}/x#frag`]) {
      if (!dev) {
        const got = await send(port, 'OPTIONS', path);
        expect(got, `OPTIONS ${path}`).toMatchObject({ status: 204, body: '' });
        continue;
      }
      for (const method of ['OPTIONS', 'GET', 'HEAD', 'POST'])
        expect(await send(port, method, path), `${method} ${path}`).toMatchObject({
          status: 400,
          body: '',
        });
    }
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH'])
      for (const path of ['/', '/x/y', '/desk.html'])
        expect(await send(port, method, path), `${method} ${path}`).toMatchObject({
          status: 404,
          body: `not found: ${path}\n`,
        });
  }

  /** The dev server `npm run dev` starts, on a free port of 127.0.0.1. */
  const devServer = () =>
    createServer({
      configFile,
      root: dirname(configFile),
      logLevel: 'silent',
      cacheDir: join(root, 'vite-cache'),
      // nothing pre-bundled, watched or pushed: only the middlewares and the proxy answer here
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { host: '127.0.0.1', port: 0, ws: false, watch: null },
    });

  /**
   * A WebSocket upgrade to 127.0.0.1:port at `path`: the status of the answer, or 'no answer' when
   * none comes within 10 s (an upgrade no server listener takes is left open).
   */
  const upgrade = (port: number, path: string) =>
    new Promise<number | undefined | 'no answer'>((done, fail) => {
      const headers = {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      };
      const req = http.request({ host: '127.0.0.1', port, path, headers, agent: false });
      req.setTimeout(10_000, () => {
        req.destroy();
        done('no answer');
      });
      req.on('upgrade', (res: http.IncomingMessage, socket: Duplex) => {
        socket.destroy();
        done(res.statusCode);
      });
      req.on('response', (res) => {
        res.resume();
        done(res.statusCode);
      });
      req.on('error', fail);
      req.end();
    });

  it("npm run dev: answers an OPTIONS to a path with 204, the proxied routes too, OPTIONS * with 404 (with a '#' too), a path or absolute-form target with '#' with 400 whatever its method, and any other method but GET and HEAD with 404 outside the proxied routes", async () => {
    const server = await devServer();
    try {
      await server.listen();
      await expectOptionsAndOtherMethods((server.httpServer!.address() as AddressInfo).port, true);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("npm run dev: takes a WebSocket upgrade to /sync, the proxied route that takes upgrades, to the editor server, with a '#' too, as no middleware sees it", async () => {
    // a stand-in editor server: it answers an upgrade with 101 and keeps the URL it got
    const got: string[] = [];
    const editor = http.createServer((_req, res) => res.writeHead(500).end());
    editor.on('upgrade', (req: http.IncomingMessage, socket: Duplex) => {
      got.push(req.url ?? '');
      socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    });
    await new Promise<void>((done) => editor.listen(0, '127.0.0.1', done));
    // vite.config.ts reads the editor server's URL when Vite loads it
    const before = process.env.EDITOR_SERVER_URL;
    process.env.EDITOR_SERVER_URL = `http://127.0.0.1:${(editor.address() as AddressInfo).port}`;
    let server: ViteDevServer | undefined;
    try {
      server = await devServer();
      await server.listen();
      const port = (server.httpServer!.address() as AddressInfo).port;
      for (const path of ['/sync/abc', '/sync/abc#x']) expect(await upgrade(port, path), path).toBe(101);
      expect(got).toEqual(['/sync/abc', '/sync/abc']);
      // the same target without the upgrade gets Vite's 400
      expect(await send(port, 'GET', '/sync/abc#x')).toMatchObject({ status: 400, body: '' });
    } finally {
      if (before === undefined) delete process.env.EDITOR_SERVER_URL;
      else process.env.EDITOR_SERVER_URL = before;
      await server?.close();
      editor.closeAllConnections();
      await new Promise((done) => editor.close(done));
    }
  }, 60_000);

  it("npm run preview: answers an OPTIONS to a path with 204, the proxied routes too and with '#', OPTIONS * with 404 (with a '#' too), and any other method but GET and HEAD with 404 outside the proxied routes", async () => {
    const server = await preview({
      configFile,
      root: dirname(configFile),
      logLevel: 'silent',
      preview: { host: '127.0.0.1', port: 0 },
    });
    try {
      await expectOptionsAndOtherMethods((server.httpServer.address() as AddressInfo).port, false);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe('the proxy', () => {
  it('sends the routes the middleware leaves to it, and no other, to the editor server', () => {
    expect(Object.keys(config.server?.proxy ?? {}).sort()).toEqual([...VITE_SERVER_ROUTES].sort());
  });
});
