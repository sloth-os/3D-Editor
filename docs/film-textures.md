# Textures and materials

Images in the project, painting on models, laying out UV maps, baking, layered materials. Code:
`packages/core/src/paint`; operators: `texture.*`.

Part of [making an animated film](film.md).

## Images

An image is a datablock of the project: a file as it was given, with its name and size. Materials,
the world, picture strips, storyboard panels and look-up tables name it by its id.

`decodeImage(bytes)` (`packages/core/src/paint/decode.ts`) turns a file into RGBA pixels with the
project's own code, so that the browser, its workers and the server see the same picture:

| Format | Read                                                                                | Refused                                         |
| ------ | ----------------------------------------------------------------------------------- | ----------------------------------------------- |
| PNG    | Every colour type and depth, palettes, transparency, interlacing (16 bits become 8) | —                                               |
| JPEG   | Baseline and progressive, grey and colour, any subsampling; turned upright (EXIF)   | CMYK, 12 bits per channel, lossless, arithmetic |
| Others | —                                                                                   | WebP, GIF, BMP, KTX2: save them as PNG or JPEG  |

JPEG pictures decode to the same bytes as in browsers and most programs (libjpeg's integer
arithmetic). `decodeImage` gives null for what it refuses; `readImagePixels` throws an error that
says why. A picture may have 8192 × 8192 pixels. A damaged file cannot make the decoder hang or
allocate more than its length accounts for.

## Images on materials

A material's channel takes an image with `texture.assign`. The picture multiplies the material's own
value, which the operator therefore sets to 1 (white) unless told to keep it:

| Channel      | Reads of the picture            | Effect                                                                |
| ------------ | ------------------------------- | --------------------------------------------------------------------- |
| `base_color` | Colour (sRGB), alpha            | × base colour; its alpha × alpha                                      |
| `roughness`  | Green                           | × roughness                                                           |
| `metallic`   | Blue                            | × metallic                                                            |
| `normal`     | Tangent-space normals, green up | Bends the surface's normal by `normal_strength` × the slot's strength |
| `emission`   | Colour (sRGB)                   | × emission colour and `emission_strength`                             |
| `alpha`      | Green                           | × alpha; `blend_method` CLIP cuts out, BLEND blends                   |
| `occlusion`  | Red                             | Darkens ambient light and its reflections, not lamps or the sun       |

One picture may pack several: occlusion in red, roughness in green, metallic in blue (as glTF does).
The path tracer leaves occlusion maps out, since its rays find out for themselves how much light
arrives. A procedural texture in a channel takes precedence over an image.

**Laying it on.** With projection `UV` the picture follows the mesh's UV map. Projection `BOX` needs
none: the picture is thrown on the object from the front, the side and above, in metres, and each
part of the surface takes the side it faces; `blend` says how softly the sides run into each other.
The coordinates are the undeformed position times the object's own scale, so the picture sticks to a
character that bends and to an object that moves, a wall made of a stretched cube shows the same
grain as the beam beside it, and an animated scale stretches the picture with the object. `rotation`
turns the picture counter-clockwise, `scale` counts its repeats, `offset` shifts it.

| Field of a slot | Default  | Meaning                                                        |
| --------------- | -------- | -------------------------------------------------------------- |
| `image`         |          | The image                                                      |
| `projection`    | `UV`     | `UV` or `BOX`                                                  |
| `scale`         | `[1, 1]` | Repeats per UV unit, or with BOX per metre                     |
| `rotation`      | 0        | Radians, counter-clockwise on the surface                      |
| `offset`        | `[0, 0]` | In parts of the picture                                        |
| `strength`      | 1        | How much of the picture counts, 0 … 1; for a normal map 0 … 10 |
| `blend`         | 0.25     | BOX: softness from side to side, 0 … 1                         |

## How the film draws them

The film's rasterizer reads all channels (`materialMaps`, which `look/picture.ts` sets); code:
`packages/core/src/render/textures.ts`.

- **Filtering.** Each image is reduced to mip levels: colours in linear light, weighted by their
  alpha; normal maps as directions, with the bumps that average away turned into roughness, so that
  far water and gravel shine broadly and do not sparkle; cut-outs so that they keep their area, and
  leaves do not thin out with distance. A pixel reads up to eight places along the longer side of
  what it covers on the surface: a floor running to the horizon neither crawls nor goes soft.
- **Cut-outs** are smooth at their edges (tested per sample) and cut out of the shadows too.
- **Decoded once.** Pixels and mip levels are kept from frame to frame, up to 512 MB; what one frame
  needs is never dropped for it. A picture takes 4 bytes per pixel, and a third more for its mip
  levels: 5.6 MB at 1024 × 1024, 22 MB at 2048 × 2048. Exports count them (`estimateTextureBytes`)
  when they decide how many frames to render side by side, and let go of them at their end.

Stills of `render_image` and the previews draw the same as soon as a material of the project names a
slot's projection, which `texture.assign` always writes. In projects without one, the plain
rasterizer goes on drawing PNG base colours only, and their pictures stay as they were.

**Limits.** Textures that fill the picture add about a quarter to the time of a film frame, and
layers of cut-out cards (a bush, grass) more, since each layer is looked up. The interactive
viewport shows BOX pictures by the UV map and leaves out a slot's rotation, strength and occlusion:
a rendered still shows how they lie. Blended materials cast no shadow in the rasterizer.

## Operators

| Operator               | Parameters                                                                                                                                                                            | Does                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `texture.image_import` | `data_base64`, `name`                                                                                                                                                                 | Brings in a PNG or JPEG file (32 MB at most); the same file is kept once |
| `texture.assign`       | `image`, `channel` (one or a list), `material` or `object` + `slot`, `projection`, `size` (metres) or `scale`, `rotation`, `offset`, `strength`, `blend`, `keep_value`, `single_user` | Puts an image on a material                                              |
| `texture.remove`       | `channel` (default: all), `material` or `object` + `slot`                                                                                                                             | Takes images off a material                                              |
| `texture.describe`     | `material` or `object` (default: the whole project)                                                                                                                                   | Lists images and slots, and what keeps a picture from showing            |

A brick wall two metres wide in the picture, on a wall without a UV map, with bumps:

```js
const color = ops('texture.image_import', { name: 'Bricks', data_base64: bricksJpeg });
const bumps = ops('texture.image_import', { name: 'Bricks normal', data_base64: bricksNormalPng });
ops('texture.assign', { object: 'Wall', image: color.image, projection: 'BOX', size: 2 });
ops('texture.assign', {
  object: 'Wall',
  image: bumps.image,
  channel: 'normal',
  projection: 'BOX',
  size: 2,
  strength: 1.5,
});
```

## glTF

Images laid by UV are exported with their scale, offset and rotation, normal and occlusion maps with
their strength. glTF has no BOX projection and no strength for other channels: the export leaves
such an image out, or at full strength, and says so in its warnings.
