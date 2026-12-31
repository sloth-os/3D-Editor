import type { Vec3 } from '../math/types';

export type ExportFormat = 'gltf' | 'glb' | 'obj' | 'stl' | 'ply';
export type ImportFormat = 'gltf' | 'glb' | 'fbx' | 'obj' | 'stl' | 'ply';

export interface ExportOptions {
  /** Export only these object ids (default: all visible objects). Names are accepted as well. */
  objectIds?: string[];
  /** Apply modifier stacks (default true). */
  applyModifiers?: boolean;
  /** Frame used for evaluation (default scene frame_start). */
  frame?: number;
  /**
   * glTF: size in pixels (64–4096) of the square images procedural textures are baked into. Default:
   * per mesh, about 64 texels per metre of its surface (512–2048 px; a UV-mapped bake shared by
   * several meshes is sized for the largest), within a budget for the whole export.
   */
  bakeResolution?: number;
}

export interface ExportResult {
  data: Uint8Array;
  mime: string;
  extension: string;
  /** Non-fatal issues (e.g. features the format cannot represent). */
  warnings?: string[];
}

export interface ImportOptions {
  /** Base name for created objects when the file has none. */
  name?: string;
  /** Offset applied to imported root objects (world space, Z-up). */
  location?: Vec3;
  /**
   * Companion files referenced by the main file (OBJ `mtllib` + textures, external glTF buffers and
   * images, the pictures of an FBX file), keyed by their relative path or file name.
   */
  files?: Record<string, Uint8Array>;
  /**
   * glTF: skins become armatures with vertex groups on their meshes, and every animation that moves them a clip, the
   * first of which plays. Without it a skinned mesh stands as stored, its joints as empties. (FBX files always bring
   * theirs.)
   */
  rigs?: boolean;
}

export interface ImportResult {
  /** Ids of created objects. */
  objects: string[];
  warnings: string[];
  /** Armatures made of skins, and the clips of the file's animations (names); only with `rigs`. */
  armatures?: string[];
  clips?: string[];
}
