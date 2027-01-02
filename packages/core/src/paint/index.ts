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
  blendTexel,
  byteTable,
  bleedTargets,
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
  unpackStrokePoints,
  type Coverage,
  type PaintStroke,
  type StrokePoint,
} from './stroke';
export { LivePainting, RestFinder, liftBrush, type DrawnStroke, type StrokeStyle } from './live-stroke';
export { SurfaceRays, type SurfaceHit } from './surface-rays';
export {
  facesInsideOut,
  flatUVs,
  nearestOnSurface,
  nearestWeights,
  surfaceAtlas,
  type SurfaceAtlas,
} from './surface';
export {
  MAX_KEPT_STROKES,
  MeshPaint,
  beginPaint,
  begunPaint,
  paintSizeFor,
  relayPaint,
  rememberBegun,
  rememberDrawn,
  sameFaces,
  type PaintOnMesh,
  type PaintRecord,
} from './mesh-paint';
export { maskOf, type Mask } from './masks';
export { surfaceField, type FieldKind, type FieldOptions } from './bake';
export { MAX_BAKE_PATHS, MAX_BAKE_RAYS, surfaceColourAt } from './bake-operators';
export { MAX_STROKE_POINTS, followSurface, scatterDabs } from './paint-operators';
export { DECAL_PROP } from './decal-operators';
export { facesWithoutRibbons } from './uv-operators';
export { cutDecal, type DecalCut, type DecalMesh, type DecalSource } from './decal-shape';
export { DECAL_SHAPES, DECAL_STAINS, type DecalShape, type DecalStain } from './decal-pictures';
export {
  BOUGH,
  LEAF_CELLS,
  LEAF_KINDS,
  LEAF_PARTS,
  LEAF_SEASONS,
  LEAF_SPECIES,
  makeLeafPicture,
  type LeafPicture,
  type LeafPictureOptions,
  type LeafSeason,
  type LeafSpecies,
} from './leaves';
