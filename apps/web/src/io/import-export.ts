import {
  base64Encode,
  detectFormat,
  exportScene,
  fbxIsMotion,
  fbxPictures,
  modelFigures,
  type ExportFormat,
  type SceneDoc,
} from '@3d-editor/core';
import { openDialog, session, toast } from '../app/store';
import { isProjectFileName, libraryModule } from '../library/hook';
import { runResult } from '../editor/editor';
import { pageGuard } from '../editor/page-guard';
import { telemetry } from '../telemetry/telemetry';
import { mediaImport } from './media-hook';
import type { MediaTarget } from './media';

/** Lets the user pick files and brings them in through the operators of their kind (undoable). */
export async function importFromFilePicker(): Promise<void> {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = ['.glb,.gltf,.vrm,.fbx,.obj,.stl,.ply', ...mediaImport.accept.map((x) => `.${x}`)].join(',');
  input.onchange = () => {
    void importFiles([...(input.files ?? [])]);
  };
  input.click();
}

const IMPORT_OPS: Record<string, string> = {
  glb: 'import_scene.gltf',
  gltf: 'import_scene.gltf',
  fbx: 'import_scene.fbx',
  obj: 'import_scene.obj',
  stl: 'import_mesh.stl',
  ply: 'import_mesh.ply',
};

/**
 * Brings files in (a drop on the page, the file picker, files opened through the OS) through
 * the import operators only: what refuses them (their Object Mode check, a page that refuses every
 * change to the scene, such as the read-only embeddable desk) refuses the import, and says why.
 * Nothing writes the document past the operator. A file the page refuses is not even read. Models are
 * read here; pictures, sounds and the other kinds a film takes in io/media.ts, where the page has it.
 * An FBX file takes the pictures it names from the files that came with it; one that holds a skeleton's
 * motion and no mesh becomes a clip. Where films are made, the figures of a glTF file keep their skeletons.
 */
export async function importFiles(files: File[], target?: MediaTarget): Promise<void> {
  // a project file is no part of the open project: the library asks what to do with it
  const project = libraryModule.load && files.find((f) => isProjectFileName(f.name));
  if (project) openDialog('library', { view: 'open', file: project });
  files = files.filter((f) => f !== project);
  if (!session.value) return;
  if (mediaImport.load && !target?.as && files.length) {
    // films and numbered pictures go together, before each file is looked at on its own
    const movies = await import('./movies').catch(() => null);
    if (movies) files = await movies.importMovies(files, target?.frame);
  }
  // what the page refuses, said once for all the files it refuses it for
  const told = new Set<string>();
  // the models first: what they take with them is no file of its own
  const taken = new Set<File>();
  const isFbx = (f: File) => detectFormat(f.name) === 'fbx';
  for (const file of [...files.filter(isFbx), ...files.filter((f) => !isFbx(f))]) {
    if (taken.has(file)) continue;
    const fmt = detectFormat(file.name);
    if (!fmt && mediaImport.load) {
      const media = await mediaImport.load().catch(() => null);
      if (media) await media.importMedia(file, target);
      else toast(`${file.name} could not be read: the page lost its connection. Try again`, 'error');
      continue;
    }
    if (!fmt) {
      toast(`Unsupported file type: ${file.name}`, 'error');
      continue;
    }
    const op = IMPORT_OPS[fmt];
    const span = telemetry.startSpan(`import ${fmt}`, { 'file.format': fmt, 'file.size': file.size });
    try {
      const refused = pageGuard.refusal(op);
      if (refused !== null) {
        if (!told.has(refused)) toast(refused, 'error');
        told.add(refused);
        span.setError(refused);
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const name = file.name.replace(/\.[^.]+$/, '');
      const beside: Record<string, string> = {};
      if (fmt === 'fbx') {
        if (mediaImport.load && fbxIsMotion(bytes)) {
          const media = await mediaImport.load();
          await media.importMedia(file, { ...target, as: 'motion' });
          span.setOk();
          continue;
        }
        const last = (path: string) => path.split('/').pop()!.toLowerCase();
        const wanted = new Set(files.length > 1 ? fbxPictures(bytes).map(last) : []);
        for (const f of files)
          if (wanted.has(f.name.toLowerCase())) {
            taken.add(f);
            beside[f.name] = base64Encode(new Uint8Array(await f.arrayBuffer()));
          }
      }
      const res = runResult(
        op,
        {
          data_base64: base64Encode(bytes),
          name,
          ...(Object.keys(beside).length ? { files: beside } : {}),
          ...(mediaImport.load && IMPORT_OPS[fmt] === 'import_scene.gltf' ? { rigs: true } : {}),
        },
        'ui',
      );
      if (!res?.ok) {
        span.setError(res?.error ?? 'no project open');
        continue;
      }
      const figure = mediaImport.load && broughtFigure(session.value.doc, res.result);
      toast(`Imported ${file.name}${figure ? `: the Creator makes an actor of '${figure}'` : ''}`);
      span.setOk();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast(`Import failed: ${msg}`, 'error');
      span.setError(msg);
    } finally {
      span.end();
    }
  }
}

/** The name of a figure with a person's bones among what an import has brought. */
function broughtFigure(doc: SceneDoc, result: unknown): string | null {
  const objects = new Set((result as { objects?: string[] }).objects);
  // most of what a person needs is known by its name: else it may be a crane as well
  return modelFigures(doc).find((f) => objects.has(f.id) && f.lacks.length < 7)?.name ?? null;
}

export function downloadBytes(bytes: Uint8Array, filename: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function exportAndDownload(
  format: ExportFormat,
  opts: { selectedOnly: boolean; applyModifiers: boolean },
): void {
  const s = session.value;
  if (!s) return;
  const span = telemetry.startSpan(`export ${format}`, { 'file.format': format });
  try {
    const res = exportScene(s.doc, format, {
      objectIds: opts.selectedOnly ? s.state.selectedIds : undefined,
      applyModifiers: opts.applyModifiers,
      frame: s.state.frame,
    });
    const base = (s.doc.name || 'scene').replace(/[^\w.-]+/g, '_');
    downloadBytes(res.data, `${base}.${res.extension}`, res.mime);
    span.setAttribute('file.size', res.data.length).setOk();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    toast(`Export failed: ${msg}`, 'error');
    span.setError(msg);
  } finally {
    span.end();
  }
}
