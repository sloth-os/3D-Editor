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
export { DECAL_PROP } from './decal-operators';
export { cutDecal, type DecalCut, type DecalMesh, type DecalSource } from './decal-shape';
export { DECAL_SHAPES, DECAL_STAINS, type DecalShape, type DecalStain } from './decal-pictures';
