import { base64Encode, isWav, lineOfFileName, writeWav, type VoiceLine } from '@3d-editor/core';
import { toast } from '../../app/store';
import { decodeSoundFile } from '../../playback/sound-player';
import type { ProjectSession } from '../../project/session';
import { runTogether } from '../edit/actions';

/*
 * Voices that were recorded elsewhere: a file dropped on a line, or many at once, a folder of them too, that
 * find their lines by their names. They become takes just as what is recorded here does.
 */

const SOUND = /\.(wav|mp3|ogg|oga|opus|flac|m4a|aac|aif|aiff|weba|webm)$/i;
export const isSoundFile = (f: Pick<File, 'name' | 'type'>): boolean =>
  SOUND.test(f.name) || /^audio\//.test(f.type);

/** The files of a drop, those in its folders too. */
export async function droppedFiles(data: DataTransfer): Promise<File[]> {
  const entries = [...data.items].flatMap((i) => i.webkitGetAsEntry?.() ?? []);
  if (!entries.length) return [...data.files];
  const out: File[] = [];
  const read = async (e: FileSystemEntry): Promise<void> => {
    if (e.isFile) {
      out.push(await new Promise<File>((ok, no) => (e as FileSystemFileEntry).file(ok, no)));
      return;
    }
    const reader = (e as FileSystemDirectoryEntry).createReader();
    // (a reader answers with a hundred at a time)
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (!some.length) return;
      for (const x of some) await read(x);
    }
  };
  for (const e of entries) await read(e);
  return out;
}

/** A sound file as a WAV file, whatever the browser can play. */
async function asWav(file: File): Promise<Uint8Array> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return isWav(bytes) ? bytes : writeWav(await decodeSoundFile(bytes), 'S24');
}

/** Which file goes to which line; a single one dropped on a line is meant for it, whatever its name. */
export function sortFiles<F extends Pick<File, 'name'>>(
  files: readonly F[],
  lines: readonly VoiceLine[],
  onto: VoiceLine | null,
): { found: { file: F; line: VoiceLine }[]; lost: F[] } {
  const found: { file: F; line: VoiceLine }[] = [];
  const lost: F[] = [];
  const alone = files.length === 1 ? onto : null;
  for (const file of files) {
    const line = alone ?? lineOfFileName(file.name, lines);
    if (line) found.push({ file, line });
    else lost.push(file);
  }
  return { found, lost };
}

/** Lays files onto their lines, all in one step to undo. Says what became of them. */
export async function takeFiles(
  s: ProjectSession,
  files: readonly File[],
  lines: readonly VoiceLine[],
  onto: VoiceLine | null,
): Promise<number> {
  const sounds = files
    .filter(isSoundFile)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!sounds.length) {
    toast('There is no sound file among them (WAV, MP3, Ogg, FLAC, M4A)', 'warning');
    return 0;
  }
  const { found, lost } = sortFiles(sounds, lines, onto);
  const ops: [string, Record<string, unknown>][] = [];
  const unread: string[] = [];
  for (const { file, line } of found)
    try {
      ops.push([
        'sound.take',
        { scene: line.scene, line: line.line, data_base64: base64Encode(await asWav(file)) },
      ]);
    } catch {
      unread.push(file.name);
    }
  const done = ops.length ? runTogether(s, ops) : null;
  if (ops.length && !done) return 0;
  const names = (list: readonly string[]) =>
    `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
  if (done)
    toast(
      done.length === 1 ? 'The file is a take of its line' : `${done.length} files are takes of their lines`,
      'success',
    );
  if (unread.length) toast(`The browser cannot read ${names(unread)}: save it as WAV`, 'warning');
  if (lost.length)
    toast(
      `No line found for ${names(lost.map((f) => f.name))}. Name files by scene and line, like “03-02 BEN.wav”, or drop one on its line`,
      'warning',
    );
  return done?.length ?? 0;
}
