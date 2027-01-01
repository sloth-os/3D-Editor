import { decodedMeshBytes } from '../../mesh/memory';
import type { ImportReader, ImportSize } from '../import-size';
import { isTga } from '../tga';
import { childOf, childrenOf, countOf, FbxError, parseFbx, type FbxFile, type FbxNode } from './container';
import { sceneOf } from './scene';

/*
 * What importing an FBX file builds, counted from the lengths of its lists without unpacking them
 * (operators/memory.ts importEstimate): never less than import.ts makes.
 */

/** More records than this are not read for a count alone: such a file is judged by its size. */
const MAX_COUNTED_NODES = 1_000_000;
/** Bytes of memory a record of the file takes while it is read. */
const NODE_BYTES = 260;
/** Keys a curve of few keys may become where its bends are followed frame by frame. */
const FEW_KEYS = 48;

export interface FbxImportSize extends ImportSize {
  /** Bytes the file's own records and its text take while it is read. */
  readBytes: number;
}

/** Null when the file is none that is read (its import then says so), or too large to be counted. */
export function fbxImportSize(file: ImportReader): FbxImportSize | null {
  const data = file.read(0, file.byteLength);
  let read: FbxFile;
  try {
    read = parseFbx(data, MAX_COUNTED_NODES);
  } catch (err) {
    if (err instanceof FbxError) return null;
    throw err;
  }
  const s = sceneOf(read);
  const out: FbxImportSize = {
    meshes: 0,
    decodedBytes: 0,
    storedBytes: 0,
    faces: 0,
    largestCorners: 0,
    morphVertices: 0,
    keyframes: 0,
    skinWeights: 0,
    objects: 1,
    materials: 0,
    cameras: 0,
    lights: 0,
    jsonChars: 0,
    imageBytes: 0,
    fileImageBytes: 0,
    readBytes: file.byteLength,
  };
  let nodes = 0;
  const walk = (list: readonly FbxNode[]) => {
    nodes += list.length;
    for (const n of list) if (n.children.length) walk(n.children);
  };
  walk(read.nodes);
  out.readBytes += NODE_BYTES * nodes;

  const keysOf = (n: number): number => Math.max(FEW_KEYS, Math.ceil(1.5 * n));
  for (const o of s.objects.values()) {
    if (o.kind === 'Material') out.materials++;
    else if (o.kind === 'AnimationCurve') out.keyframes += keysOf(countOf(childOf(o.node, 'KeyTime')));
    else if (o.kind === 'Video') {
      for (const v of childOf(o.node, 'Content')?.values ?? []) {
        if (typeof v === 'string') out.fileImageBytes += Math.ceil((v.length * 3) / 4);
        if (!(v instanceof Uint8Array)) continue;
        out.fileImageBytes += v.length;
        // (made into a PNG file from its pixels)
        if (isTga(v)) out.readBytes += 9 * (v[12] | (v[13] << 8)) * (v[14] | (v[15] << 8));
      }
    } else if (o.kind === 'Model') {
      if (!/^Limb/.test(o.sub)) out.objects++;
      for (const { object: a } of s.under(o.id)) {
        if (a.kind === 'NodeAttribute' && a.sub === 'Camera') out.cameras++;
        else if (a.kind === 'NodeAttribute' && a.sub === 'Light') out.lights++;
        if (a.kind !== 'Geometry' || a.sub === 'Shape') continue;
        const vertices = Math.ceil(countOf(childOf(a.node, 'Vertices')) / 3);
        const corners = countOf(childOf(a.node, 'PolygonVertexIndex'));
        const faces = Math.ceil(corners / 3);
        out.meshes++;
        out.faces += faces;
        out.largestCorners = Math.max(out.largestCorners, corners);
        out.decodedBytes += decodedMeshBytes({
          vertices,
          faces,
          corners,
          uvs: childOf(a.node, 'LayerElementUV') !== undefined,
          colors: childOf(a.node, 'LayerElementColor') !== undefined,
        });
        out.storedBytes += decodedMeshBytes({ vertices, faces, corners, uvs: true, colors: false });
        for (const { object: d } of s.under(a.id))
          for (const { object: part } of s.under(d.id)) {
            if (part.sub === 'Cluster') out.skinWeights += vertices;
            else if (part.sub === 'BlendShapeChannel')
              out.morphVertices += vertices * s.under(part.id).filter((l) => l.object.sub === 'Shape').length;
          }
      }
    }
  }
  // before 7 a take holds its curves itself
  const curves = (list: readonly FbxNode[]) => {
    for (const n of list) {
      if (n.name === 'Key') out.keyframes += keysOf(countOf(n) / 3);
      curves(n.children);
    }
  };
  curves(childrenOf(s.takes, 'Take'));
  out.imageBytes = out.fileImageBytes;
  return out;
}
