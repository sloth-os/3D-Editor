export * from './assign';
export * from './decode';
export { encodeJPEG } from './jpeg-encode';
export { TEXTURE_KINDS, TEXTURE_LIBRARY, type TextureKind } from './library';
export type { Recipe as TextureRecipe } from './recipe';
export {
  makeTextureSet,
  type TextureSetImages,
  type TextureSetOptions,
  type TextureStyle,
} from './texture-set';
export { pieceCoordinates, type PieceLay, type PieceOptions } from './piece-uv';
export { SET_DRESSING, dressingByName, type Dressing } from './dress';
export {
  PAINT_BLENDS,
  blankPaint,
  bleedPaint,
  bleedPaint,
  blendTexel,
  copyPaint,
  paintPictures,
  type FlatBlend,
  type PaintBlend,
  type PaintPictures,
  type PaintPixels,
} from './pixels';
export {
  STROKE_POINT,
  drawStroke,
  layOn,
  packStrokePoints,
  strokeCoverage,
  type Coverage,
  type PaintStroke,
  type StrokePoint,
} from './stroke';
export { facesInsideOut, flatUVs, nearestOnSurface, surfaceAtlas, type SurfaceAtlas } from './surface';
export { MeshPaint, type PaintOnMesh, type PaintRecord } from './mesh-paint';
export { maskOf, type Mask } from './masks';
export { surfaceField, type FieldKind, type FieldOptions } from './bake';
export { MAX_BAKE_PATHS, MAX_BAKE_RAYS } from './bake-operators';
export { followSurface, scatterDabs } from './paint-operators';
export { DECAL_PROP } from './decal-operators';
export { cutDecal, type DecalCut, type DecalMesh, type DecalSource } from './decal-shape';
export { DECAL_SHAPES, DECAL_STAINS, type DecalShape, type DecalStain } from './decal-pictures';
