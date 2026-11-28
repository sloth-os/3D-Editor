import { mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rewriteRequestUrl } from '../../src/request-base';
import { registerStatic } from '../../src/static';
import { makeTempDir } from '../helpers/app';

/*
 * The server's answers at the build's folders (static.ts, docs/subpath.md): fastify-static sends
 * the build's files as the folder holds them when the request comes, so that a folder of the build,
 * without its slash (`/icons`, `/assets`) as with it, gets what every other path that names no
 * built file gets: the editor's page for a GET or HEAD, with the request's `<base href>`, and 404
 * under `/assets/`. Never the empty 200 fastify-static answers a folder without its slash with (it
 * calls reply.callNotFound() for a folder without returning it, and Fastify logs "Reply was already
 * sent"), and never a stale view of the build: a build replaced while the server runs is served as
 * it is then, with no restart.
 */

const INDEX_HTML = '<!doctype html><html><head><title>3D Editor</title></head><body></body></html>';
const DESK_HTML = "<!doctype html><html><head><title>3D director's desk</title></head></html>";
const ICON = '<svg xmlns="http://www.w3.org/2000/svg"/>';
const SCRIPT = 'console.log(1)';
const PAGE = 'text/html; charset=utf-8';
const IMMUTABLE = 'public, max-age=31536000, immutable';

let dir: string;
/** A build: the two pages, the service worker, a file in `icons/` and one in `assets/`. */
let build: string;
/**
 * The same build through links, as e2e/tests/desk-partition.spec.ts serves it, and two links to
 * its own folder: a loop the file server follows as it follows any link, and nothing walks at start.
 */
let linked: string;

/** The files of a build (see `build`), written into `folder`; `script` names the main chunk. */
async function writeBuild(folder: string, script = 'app-1a2b3c.js'): Promise<void> {
  await mkdir(path.join(folder, 'icons'), { recursive: true });
  await mkdir(path.join(folder, 'assets'), { recursive: true });
  await writeFile(path.join(folder, 'index.html'), indexNaming(script));
  await writeFile(path.join(folder, 'desk.html'), DESK_HTML);
  await writeFile(path.join(folder, 'sw.js'), SCRIPT);
  await writeFile(path.join(folder, 'icons', 'icon.svg'), ICON);
  await writeFile(path.join(folder, 'assets', script), SCRIPT);
}

/** The editor's page as a build writes it, naming its main chunk `assets/<script>`. */
function indexNaming(script: string): string {
  return INDEX_HTML.replace('</head>', `<script type="module" src="./assets/${script}"></script></head>`);
}

let builds = 0;
/** A build of its own, for a test that changes it while the server runs. */
async function freshBuild(): Promise<string> {
  const folder = path.join(dir, `fresh-${++builds}`);
  await writeBuild(folder);
  return folder;
}

beforeAll(async () => {
  dir = await makeTempDir('3d-editor-static-');
  build = path.join(dir, 'build');
  await writeBuild(build);
  linked = path.join(dir, 'linked');
  await mkdir(linked);
  for (const entry of ['index.html', 'desk.html', 'sw.js', 'icons', 'assets'])
    await symlink(path.join(build, entry), path.join(linked, entry));
  await symlink('.', path.join(linked, 'loop'));
  await symlink('.', path.join(linked, 'loop2'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Served {
  app: FastifyInstance;
  /** The messages the server logged at warn and above. */
  warnings: string[];
}

/** The static routes of `publicDir` behind the server's URL rewrite, with BASE_PATH `basePath`. */
async function serve(publicDir: string, basePath = ''): Promise<Served> {
  const warnings: string[] = [];
  const app = Fastify({
    logger: {
      level: 'warn',
      stream: { write: (line: string) => void warnings.push(String(JSON.parse(line).msg)) },
    },
    rewriteUrl: (req) => rewriteRequestUrl(req, basePath),
  });
  expect(await registerStatic(app, publicDir)).toBe(true);
  await app.ready();
  return { app, warnings };
}

/** What an answer was: its status, type, length (Content-Length) and body. */
interface Answer {
  status: number;
  type: unknown;
  length: number;
  body: string;
}

/** Asks for `url` with GET and HEAD, as a page the browser opens and as a fetch (any type). */
async function eachRead({ app }: Served, url: string, check: (got: Answer, what: string) => void) {
  for (const method of ['GET', 'HEAD'] as const)
    for (const accept of ['text/html,application/xhtml+xml,*/*;q=0.8', '*/*']) {
      const res = await app.inject({ method, url, headers: { accept } });
      const got = {
        status: res.statusCode,
        type: res.headers['content-type'],
        length: Number(res.headers['content-length']),
        body: res.body,
      };
      check(got, `${method} ${url} (${accept})`);
    }
}

/** The editor's page with `<base href="${base}">` (for a HEAD, its type and length). */
function expectPage(base: string) {
  return (got: Answer, what: string) => {
    expect(got.status, what).toBe(200);
    expect(got.type, what).toBe(PAGE);
    expect(got.length, what).toBeGreaterThan(0);
    if (!what.startsWith('GET')) return;
    expect(got.body, what).toContain(`<base href="${base}" />`);
    expect(got.body, what).toContain('<title>3D Editor</title>');
  };
}

/** 404 with the path as the client sent it. */
function expectNotFound(pathname: string) {
  return (got: Answer, what: string) => {
    expect(got.status, what).toBe(404);
    if (what.startsWith('GET'))
      expect(JSON.parse(got.body), what).toEqual({ error: `not found: ${pathname}` });
  };
}

/** A file of the build from the file server, as it is in the folder (for a HEAD, its type). */
function expectFile(type: RegExp, body: string) {
  return (got: Answer, what: string) => {
    expect(got.status, what).toBe(200);
    expect(got.type, what).toMatch(type);
    if (what.startsWith('GET')) expect(got.body, what).toBe(body);
  };
}

function expectNoLateReply({ warnings }: Served) {
  expect(warnings.filter((m) => m.includes('Reply was already sent'))).toEqual([]);
}

/** The headers a built file is sent with that its path decides, and whether it has its validators. */
async function fileHeaders({ app }: Served, url: string) {
  const res = await app.inject({ method: 'GET', url });
  const h = res.headers;
  return {
    status: res.statusCode,
    type: h['content-type'],
    cacheControl: h['cache-control'],
    coep: h['cross-origin-embedder-policy'],
    corp: h['cross-origin-resource-policy'],
    csp: h['content-security-policy'],
    validators: typeof h.etag === 'string' && typeof h['last-modified'] === 'string',
  };
}

describe('the server at the folders of the build (registerStatic)', () => {
  it("answers a folder of the build without its slash as with it, as every path that names no built file: the editor's page for a GET or HEAD, 404 under /assets/", async () => {
    const s = await serve(build);
    try {
      for (const url of ['/icons', '/icons/', '/assets', '/icons?x=1', '/x/y'])
        await eachRead(s, url, expectPage('/'));
      await eachRead(s, '/assets/', expectNotFound('/assets/'));
      expectNoLateReply(s);
    } finally {
      await s.app.close();
    }
  });

  it('answers them the same under BASE_PATH, with its base', async () => {
    const s = await serve(build, '/3d');
    try {
      for (const url of ['/3d/icons', '/3d/icons/', '/3d/assets', '/3d/x/y'])
        await eachRead(s, url, expectPage('/3d/'));
      await eachRead(s, '/3d/assets/', expectNotFound('/3d/assets/'));
      expectNoLateReply(s);
    } finally {
      await s.app.close();
    }
  });

  it("sends the build's files from the file server, with their types and cache policy, also through linked folders", async () => {
    for (const [publicDir, base] of [
      [build, ''],
      [build, '/3d'],
      [linked, ''],
    ] as const) {
      const s = await serve(publicDir, base);
      try {
        const icon = await s.app.inject({ method: 'GET', url: `${base}/icons/icon.svg` });
        expect(icon.statusCode, `${publicDir} ${base}`).toBe(200);
        expect(icon.headers['content-type'], `${publicDir} ${base}`).toMatch(/^image\/svg\+xml/);
        expect(icon.body).toBe(ICON);
        const script = await s.app.inject({ method: 'GET', url: `${base}/assets/app-1a2b3c.js` });
        expect(script.statusCode, `${publicDir} ${base}`).toBe(200);
        expect(script.headers['cache-control']).toBe(IMMUTABLE);
        expect(script.body).toBe(SCRIPT);
        const sw = await s.app.inject({ method: 'HEAD', url: `${base}/sw.js` });
        expect(sw.statusCode, `${publicDir} ${base}`).toBe(200);
        expect(sw.headers['cache-control']).toBe('no-cache');
        expect(sw.headers['content-type']).toMatch(/javascript/);
        expectNoLateReply(s);
      } finally {
        await s.app.close();
      }
    }
  });

  it("answers the folders of a build served through links as those of the build, also through links to its own folder, and never sends a page's file there", async () => {
    // nothing walks the build when the server starts: two links to its own folder hold up nothing
    const s = await serve(linked);
    try {
      for (const url of ['/icons', '/icons/', '/assets', '/loop', '/loop/', '/loop/loop2', '/loop/loop2/'])
        await eachRead(s, url, expectPage('/'));
      await eachRead(s, '/assets/', expectNotFound('/assets/'));
      // the file server follows the links as it follows any: the files are those of the build
      await eachRead(s, '/loop/icons/icon.svg', expectFile(/^image\/svg\+xml/, ICON));
      await eachRead(s, '/loop/loop2/sw.js', expectFile(/javascript/, SCRIPT));
      // a page's file is never sent as it is, wherever it is found: the desk page without its
      // headers, or a page without its base
      for (const url of ['/loop/desk.html', '/loop/index.html', '/loop/loop2/desk.html'])
        await eachRead(s, url, expectPage('/'));
      expectNoLateReply(s);
    } finally {
      await s.app.close();
    }
  });

  it('answers a path the file server cannot look up with its 403, and one that does not decode with 400, never with a page', async () => {
    const s = await serve(build);
    try {
      for (const url of [
        // a segment longer than a file name may be (255 bytes on Linux), in letters or in é
        `/${'a'.repeat(256)}`,
        `/${'%C3%A9'.repeat(128)}`,
        `/assets/${'a'.repeat(300)}`,
        // more than 4,096 bytes in all
        `/x/${'a/'.repeat(2100)}`,
        // a NUL byte
        '/x%00y',
        '/assets/x%00y',
      ])
        await eachRead(s, url, (got, what) => {
          expect(got.status, what.slice(0, 80)).toBe(403);
          expect(got.type, what.slice(0, 80)).not.toBe(PAGE);
        });
      for (const url of ['/%ff', '/%E0%A4%A'])
        await eachRead(s, url, (got, what) => {
          expect(got.status, what).toBe(400);
          expect(got.type, what).not.toBe(PAGE);
        });
      expectNoLateReply(s);
    } finally {
      await s.app.close();
    }
  });
});

describe('the server while its build changes (registerStatic)', () => {
  it('sends a file added to the build after the server started, with the headers of the files the build had', async () => {
    const folder = await freshBuild();
    const s = await serve(folder);
    try {
      await writeFile(path.join(folder, 'assets', 'chunk-4d5e6f.js'), 'console.log(2)');
      await writeFile(path.join(folder, 'icons', 'new.svg'), ICON);
      await writeFile(path.join(folder, 'manifest.webmanifest'), '{}');
      await eachRead(s, '/assets/chunk-4d5e6f.js', expectFile(/javascript/, 'console.log(2)'));
      await eachRead(s, '/icons/new.svg', expectFile(/^image\/svg\+xml/, ICON));
      await eachRead(s, '/manifest.webmanifest', expectFile(/^application\/manifest\+json/, '{}'));
      // the headers its path decides (cache policy, the desk's COEP and CORP on assets/) and its
      // validators (ETag, Last-Modified), as for the files the build had when the server started
      expect(await fileHeaders(s, '/assets/chunk-4d5e6f.js')).toEqual(
        await fileHeaders(s, '/assets/app-1a2b3c.js'),
      );
      expect(await fileHeaders(s, '/icons/new.svg')).toEqual(await fileHeaders(s, '/icons/icon.svg'));
      expect(await fileHeaders(s, '/assets/chunk-4d5e6f.js')).toMatchObject({
        cacheControl: IMMUTABLE,
        coep: 'require-corp',
        corp: 'cross-origin',
        validators: true,
      });
      expect(await fileHeaders(s, '/icons/new.svg')).toMatchObject({
        cacheControl: 'no-cache',
        coep: undefined,
        validators: true,
      });
      expectNoLateReply(s);
    } finally {
      await s.app.close();
    }
  });

  it('answers a file removed from the build after the server started as a path that names no file', async () => {
    const folder = await freshBuild();
    const s = await serve(folder);
    try {
      await eachRead(s, '/assets/app-1a2b3c.js', expectFile(/javascript/, SCRIPT));
      await rm(path.join(folder, 'assets', 'app-1a2b3c.js'));
      await rm(path.join(folder, 'icons', 'icon.svg'));
      await eachRead(s, '/assets/app-1a2b3c.js', expectNotFound('/assets/app-1a2b3c.js'));
      await eachRead(s, '/icons/icon.svg', expectPage('/'));
      expectNoLateReply(s);
    } finally {
      await s.app.close();
    }
  });

  it("answers a folder made in the build after the server started as any folder of the build, also one made in place of a file: the editor's page, 404 under /assets/", async () => {
    const folder = await freshBuild();
    const s = await serve(folder);
    try {
      await eachRead(s, '/icons/icon.svg', expectFile(/^image\/svg\+xml/, ICON));
      await mkdir(path.join(folder, 'later'));
      await mkdir(path.join(folder, 'assets', 'later'));
      await rm(path.join(folder, 'icons', 'icon.svg'));
      await mkdir(path.join(folder, 'icons', 'icon.svg'));
      for (const url of ['/later', '/later/', '/icons/icon.svg', '/icons/icon.svg/'])
        await eachRead(s, url, expectPage('/'));
      for (const url of ['/assets/later', '/assets/later/']) await eachRead(s, url, expectNotFound(url));
      expectNoLateReply(s);
    } finally {
      await s.app.close();
    }
  });

  it('serves a build replaced while the server runs as it then is: the page names the new chunks, and they are served', async () => {
    const folder = await freshBuild();
    const s = await serve(folder);
    try {
      const before = await s.app.inject({ method: 'GET', url: '/' });
      expect(before.body).toContain('./assets/app-1a2b3c.js');
      // a new build in the same folder: index.html rewritten to name its new main chunk, the old
      // chunk gone
      await writeFile(path.join(folder, 'assets', 'app-9z8y7x.js'), 'console.log(3)');
      await writeFile(path.join(folder, 'index.html.tmp'), indexNaming('app-9z8y7x.js'));
      await rename(path.join(folder, 'index.html.tmp'), path.join(folder, 'index.html'));
      await rm(path.join(folder, 'assets', 'app-1a2b3c.js'));
      const after = await s.app.inject({ method: 'GET', url: '/' });
      expect(after.statusCode).toBe(200);
      expect(after.body).toContain('./assets/app-9z8y7x.js');
      expect(after.body).not.toContain('app-1a2b3c');
      expect(after.headers.etag).not.toBe(before.headers.etag);
      await eachRead(s, '/assets/app-9z8y7x.js', expectFile(/javascript/, 'console.log(3)'));
      expect(await fileHeaders(s, '/assets/app-9z8y7x.js')).toMatchObject({
        cacheControl: IMMUTABLE,
        validators: true,
      });
      await eachRead(s, '/assets/app-1a2b3c.js', expectNotFound('/assets/app-1a2b3c.js'));
      expectNoLateReply(s);
    } finally {
      await s.app.close();
    }
  });
});
