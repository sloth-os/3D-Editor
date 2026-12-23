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
