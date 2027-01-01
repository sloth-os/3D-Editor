import type { SceneDoc } from '../doc/scene-doc';
import type { DatablockKind } from '../doc/types';
import type { PaintRecord } from '../paint/mesh-paint';
import type { PaintStroke } from '../paint/stroke';

/** Adds a datablock from its stored fields (SceneDoc.readRecord), the strokes of a painted mesh with it. */
export function addBlock(
  doc: SceneDoc,
  kind: DatablockKind,
  id: string,
  record: Readonly<Record<string, unknown>>,
): void {
  const { paint_strokes: strokes, ...fields } = record;
  doc.addRecord(kind, id, { ...fields, name: String(fields.name ?? '') });
  // several people may paint one mesh at once: its strokes lie in a list of their own kind
  const paint = kind === 'meshes' && fields.paint ? doc.getMeshPaint(id) : null;
  if (!paint) return;
  doc.setMeshPaint(id, paint.record);
  if (Array.isArray(strokes) && strokes.length) doc.addPaintStrokes(id, strokes as PaintStroke[]);
}

/** Makes a datablock's stored fields `record`; whether anything of it was different. */
export function replaceBlock(
  doc: SceneDoc,
  kind: DatablockKind,
  id: string,
  record: Readonly<Record<string, unknown>>,
): boolean {
  const { paint_strokes: strokes, ...fields } = record;
  const { paint_strokes: had, ...now } = doc.readRecord(kind, id)!;
  const painted = JSON.stringify(strokes ?? []) !== JSON.stringify(had ?? []);
  if (sameFields(now, fields) && !painted) return false;
  // (the strokes are a list of their own kind: they are put back once the painting is there)
  const paint = kind === 'meshes' && fields.paint ? (fields.paint as PaintRecord) : null;
  if (kind === 'meshes' && had) doc.setMeshPaint(id, null);
  doc.replaceRecord(kind, id, fields);
  if (paint) {
    doc.setMeshPaint(id, paint);
    if (Array.isArray(strokes) && strokes.length) doc.addPaintStrokes(id, strokes as PaintStroke[]);
  }
  return true;
}

/** The bytes a datablock is made of, by the field they are in. */
const BYTES: Readonly<Partial<Record<DatablockKind, string>>> = {
  images: 'data',
  sounds: 'data',
  fonts: 'data',
};

/** Kinds that are stored once, however many things use them. */
export const SHARED_KINDS: readonly DatablockKind[] = ['images', 'sounds', 'fonts', 'movies', 'actions'];

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** Finds datablocks of a document that hold the same as one of another. */
export class Same {
  private readonly bySize = new Map<string, string[]>();
  constructor(private readonly doc: SceneDoc) {}

  find(kind: DatablockKind, record: Readonly<Record<string, unknown>>): string | null {
    const field = BYTES[kind];
    const bytes = field ? record[field] : null;
    if (field && !(bytes instanceof Uint8Array)) return this.plain(kind, record);
    if (!field) return this.plain(kind, record);
    if (!this.bySize.has(kind)) {
      this.bySize.set(kind, []);
      for (const [id, y] of this.doc.map(kind).entries()) {
        const b = y.get(field);
        if (!(b instanceof Uint8Array)) continue;
        const k = `${kind}:${b.length}`;
        this.bySize.set(k, [...(this.bySize.get(k) ?? []), id]);
      }
    }
    const near = this.bySize.get(`${kind}:${(bytes as Uint8Array).length}`) ?? [];
    return (
      near.find((id) =>
        sameBytes(this.doc.map(kind).get(id)!.get(field) as Uint8Array, bytes as Uint8Array),
      ) ?? null
    );
  }

  /** Clips and recipes: the same name and the same content. */
  private plain(kind: DatablockKind, record: Readonly<Record<string, unknown>>): string | null {
    for (const [id, y] of this.doc.map(kind).entries())
      if (y.get('name') === record.name && sameFields(this.doc.readRecord(kind, id)!, record)) return id;
    return null;
  }
}

/** Whether two values of stored fields are the same; a field that is undefined counts as absent. */
export function sameFields(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Uint8Array && b instanceof Uint8Array) return sameBytes(a, b);
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return (
    ka.length === kb.length &&
    ka.every((k) => sameFields((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}
