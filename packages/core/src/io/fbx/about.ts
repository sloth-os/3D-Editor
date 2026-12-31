import { childOf, FbxError, parseFbx, textOf } from './container';
import { sceneOf, type FbxScene } from './scene';

/* What an FBX file is, without importing it: what lies beside it, and whether it holds more than a motion. */

function read(data: Uint8Array): FbxScene | null {
  try {
    return sceneOf(parseFbx(data));
  } catch (err) {
    if (err instanceof FbxError) return null;
    throw err;
  }
}

/** The pictures a file names without holding them: by their paths from it, or by name alone. */
export function fbxPictures(data: Uint8Array): string[] {
  const s = read(data);
  const out = new Set<string>();
  const last = (path: string) => path.split(/[\\/]/).pop()!.toLowerCase();
  const inside = new Set<string>();
  for (const o of s?.objects.values() ?? []) {
    if (o.kind !== 'Video' && o.kind !== 'Texture') continue;
    const videos = o.kind === 'Video' ? [o] : s!.under(o.id).map((l) => l.object);
    const held = videos.some((v) =>
      (childOf(v.node, 'Content')?.values ?? []).some(
        (c) => (c instanceof Uint8Array || typeof c === 'string') && c.length > 16,
      ),
    );
    const name = ['RelativeFilename', 'RelativeFileName', 'FileName', 'Filename']
      .map((k) => textOf(childOf(o.node, k)))
      .find((n) => n.trim());
    if (!name) continue;
    if (held) {
      inside.add(last(name));
      continue;
    }
    const path = name.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    out.add(/^\/|^[a-z]+:|(^|\/)\.\.(\/|$)/i.test(path) ? path.split('/').pop()! : path);
  }
  return [...out].filter((n) => n && !inside.has(last(n)));
}

/** Whether a file is a motion and nothing else: a skeleton without a single mesh, as animation libraries give them. */
export function fbxIsMotion(data: Uint8Array): boolean {
  const all = [...(read(data)?.objects.values() ?? [])];
  return (
    all.some((o) => o.kind === 'Model' && /^Limb/.test(o.sub)) &&
    all.some((o) => o.kind === 'AnimationCurveNode' || o.kind === 'Model') &&
    !all.some((o) => o.kind === 'Geometry' && o.sub !== 'Shape')
  );
}
