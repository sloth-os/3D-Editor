import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { PreconditionFailedError, type FileStore } from '@3d-editor/core';
import { z } from 'zod';
import { tooMany, within, without } from './thin';

/*
 * The states of a project in its folder (docs/storage-and-sync.md "Versions"): `history/index.json` with a line for
 * each, and a file for each. A file is either a whole document or what changed since a whole one; both are updates of
 * the document. Each file begins with its line, so that a line another server wrote over is found again. Several
 * servers write here: the index is only written over the one it was made from.
 */

const deflate = promisify(gzip);
const inflate = promisify(gunzip);

const line = z.object({
  id: z.string().regex(/^[\w-]{6,40}$/),
  /** When it was taken (ms). */
  time: z.number(),
  name: z.string().nullable(),
  /** 'auto', 'named', 'before <operator>', 'exported', 'published …', 'before restore', 'approved <shots>'. */
  why: z.string(),
  /** Who had worked on the project since the state before it. */
  who: z.array(z.string()),
  /** Bytes of its file. */
  bytes: z.number(),
  file: z.string().regex(/^[\w-]+\.gz$/),
  /** The whole state it is written as changes to; unset: it is a whole one. */
  base: z.string().optional(),
  /** The state vector of a whole one (base64): what the next ones are changes to. */
  sv: z.string().optional(),
  /** Names the contents: two states with the same mark are the same. */
  mark: z.string(),
  shots: z.number(),
  seconds: z.number(),
  objects: z.number(),
  /** Film exports made of it: the state stays when one of them is published. */
  exports: z.array(z.string()).optional(),
  /** Only there because others are changes to it. */
  hidden: z.boolean().optional(),
});
export type StateLine = z.infer<typeof line>;

const index = z.object({ version: z.literal(1), states: z.array(line) });

/** The states somebody can choose, newest first. */
export const shownStates = (lines: readonly StateLine[]): StateLine[] =>
  lines.filter((s) => !s.hidden).sort((a, b) => b.time - a.time);

export const newStateId = (): string => randomBytes(8).toString('hex');

/** The name of a state's file: when, and which. */
export const stateFile = (time: number, id: string): string =>
  `${new Date(time).toISOString().replace(/[-:]|\.\d+/g, '')}-${id}.gz`;

/** How often a write of the index is tried when others write it too. */
const TRIES = 8;
/** A file without a line that is younger than this is being written. */
const NEW_MS = 10 * 60_000;

export interface Changed {
  lines: StateLine[];
  /** Lines that went, for the log. */
  gone: StateLine[];
}

/** Puts a line and the document's bytes into a file. */
export async function packState(s: StateLine, update: Uint8Array): Promise<Uint8Array> {
  const head = Buffer.from(JSON.stringify(s));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  return deflate(Buffer.concat([size, head, update]), { level: 1 });
}

/** The document's bytes of a file, and its line. */
export async function unpackState(file: Uint8Array): Promise<{ line: unknown; update: Uint8Array }> {
  const all = await inflate(file);
  const at = 4 + all.readUInt32LE(0);
  return { line: JSON.parse(all.subarray(4, at).toString('utf8')), update: all.subarray(at) };
}

export class HistoryStore {
  constructor(
    private readonly fs: FileStore,
    /** The folder of a project. */
    private readonly folder: (project: string) => string,
  ) {}

  private dir(project: string): string {
    return `${this.folder(project).replace(/\/$/, '')}/history`;
  }

  private async readIndex(project: string): Promise<{ lines: StateLine[]; etag?: string; there: boolean }> {
    const file = await this.fs.read(`${this.dir(project)}/index.json`);
    if (!file) return { lines: [], there: false };
    const text = new TextDecoder().decode(file.data);
    let lines: StateLine[];
    try {
      lines = index.parse(JSON.parse(text)).states;
    } catch {
      // half written, or by another version: the files tell their lines
      lines = await this.found(project, new Set());
    }
    return { lines, etag: file.etag, there: true };
  }

  async lines(project: string): Promise<StateLine[]> {
    return (await this.readIndex(project)).lines;
  }

  /** The lines of files the index does not know. */
  private async found(project: string, known: ReadonlySet<string>): Promise<StateLine[]> {
    const out: StateLine[] = [];
    for (const f of await this.fs.list(this.dir(project))) {
      if (f.isDir || !f.name.endsWith('.gz') || known.has(f.name)) continue;
      try {
        const file = await this.fs.read(`${this.dir(project)}/${f.name}`, { etag: false });
        if (file) out.push({ ...line.parse((await unpackState(file.data)).line), bytes: file.data.length });
      } catch {
        // not one of ours, or cut off
      }
    }
    return out;
  }

  /**
   * Changes the lines of a project: `change` gets what is stored now, and is asked again when somebody else wrote
   * meanwhile. Null: nothing is written.
   */
  async change(project: string, change: (lines: StateLine[]) => StateLine[] | null): Promise<Changed | null> {
    const path = `${this.dir(project)}/index.json`;
    for (let tries = 0; ; tries++) {
      const was = await this.readIndex(project);
      const next = change(was.lines);
      if (!next) return null;
      next.sort((a, b) => a.time - b.time);
      const data = new TextEncoder().encode(JSON.stringify({ version: 1, states: next }, null, 1));
      try {
        await this.fs.write(path, data, {
          contentType: 'application/json',
          ...(was.there ? (was.etag ? { ifMatch: was.etag } : {}) : { ifNoneMatch: '*' as const }),
        });
        // storage that does not check conditions: another writer may have had the last word
        if (!this.fs.atomicConditionalWrites) {
          const now = new Set((await this.readIndex(project)).lines.map((s) => s.id));
          const had = new Set(was.lines.map((s) => s.id));
          if (tries < TRIES && next.some((s) => !now.has(s.id) && !had.has(s.id))) continue;
        }
      } catch (err) {
        if (err instanceof PreconditionFailedError && tries < TRIES) {
          await new Promise((r) => setTimeout(r, 20 * (tries + 1) * Math.random()));
          continue;
        }
        throw err;
      }
      const left = new Set(next.map((s) => s.id));
      const gone = was.lines.filter((s) => !left.has(s.id));
      for (const s of gone) await this.fs.remove(`${this.dir(project)}/${s.file}`).catch(() => undefined);
      return { lines: next, gone };
    }
  }

  /**
   * Keeps a state: its file first, then its line, and lets go of what is too much. Null: the newest state is the same.
   */
  async add(
    project: string,
    s: StateLine,
    data: Uint8Array,
    limit: number,
    now: number,
  ): Promise<Changed | null> {
    const dir = this.dir(project);
    const path = `${dir}/${s.file}`;
    await this.fs.write(path, data, { ifNoneMatch: '*', contentType: 'application/octet-stream' });
    const done = await this.change(project, (lines) => {
      const newest = shownStates(lines)[0];
      // another server kept the same moment
      if (newest && newest.mark === s.mark && s.why === 'auto') return null;
      const all = [...lines, s];
      const left = within(without(all, tooMany(all, now)), limit);
      // (one that does not fit is not kept: the others are worth more than it)
      return left.some((x) => x.id === s.id) ? left : lines;
    });
    if (!done?.lines.some((x) => x.id === s.id)) {
      await this.fs.remove(path).catch(() => undefined);
      return done && { ...done, gone: [...done.gone, s] };
    }
    return done;
  }

  /** Files of a state in the order they are applied in. */
  async files(project: string, s: StateLine, lines: readonly StateLine[]): Promise<Uint8Array[]> {
    const base = s.base ? lines.find((x) => x.id === s.base) : null;
    if (s.base && !base) throw new Error(`what state ${s.id} is written as changes to is gone`);
    return Promise.all(
      [...(base ? [base] : []), s].map(async (x) => {
        const file = await this.fs.read(`${this.dir(project)}/${x.file}`, { etag: false });
        if (!file) throw new Error(`the file of state ${x.id} is gone`);
        return file.data;
      }),
    );
  }

  /** Gives files without a line their line again (another server wrote over it), once they are not new any more. */
  async mend(project: string, now: number): Promise<StateLine[]> {
    const { lines, there } = await this.readIndex(project);
    if (!there) return [];
    const known = new Set(lines.map((s) => s.file));
    const names = (await this.fs.list(this.dir(project))).filter(
      (f) => !f.isDir && f.name.endsWith('.gz') && !known.has(f.name),
    );
    if (!names.length) return [];
    const lost = (await this.found(project, known)).filter((s) => now - s.time > NEW_MS);
    const ids = new Set(lost.map((s) => s.id));
    const whole = new Set([...lines, ...lost].filter((s) => !s.base).map((s) => s.id));
    const back = lost.filter((s) => !s.base || whole.has(s.base));
    if (!back.length) return [];
    await this.change(project, (now) => [
      ...now.filter((s) => !ids.has(s.id)),
      ...back.map((s) => now.find((x) => x.id === s.id) ?? s),
    ]);
    return back;
  }

  remove(project: string): Promise<void> {
    return this.fs.remove(this.dir(project));
  }
}
