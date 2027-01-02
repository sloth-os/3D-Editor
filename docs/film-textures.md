# Textures and materials

Pictures in the project and on materials, a library of generated materials (wood, brick, wool, rust,
rock …), whole sets and characters dressed in them in one step, and decals: names, posters, dirt,
moss, rust, snow. Code: `packages/core/src/paint`; operators: `texture.*`.

Part of [making an animated film](film.md).

## Images

An image is a datablock of the project: a file as it was given, with its name and size. Materials,
the world, picture strips, storyboard panels and look-up tables name it by its id.

`decodeImage(bytes)` (`packages/core/src/paint/decode.ts`) turns a file into RGBA pixels with the
project's own code, so that the browser, its workers and the server see the same picture:

| Format | Read                                                                                                         | Refused                                         |
| ------ | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| PNG    | Every colour type and depth, palettes, transparency, interlacing (16 bits become 8)                          | —                                               |
| JPEG   | Baseline and progressive, grey and colour, any subsampling; turned upright (EXIF)                            | CMYK, 12 bits per channel, lossless, arithmetic |
| `.hdr` | Radiance RGBE, any orientation: for the light of the world, not for materials ([film-look.md](film-look.md)) | XYZE                                            |
| `.exr` | OpenEXR in scan lines, for the light of the world too; kept as `.hdr`                                        | Tiles, several parts, deep pixels, B44, DWA     |
| Others | —                                                                                                            | WebP, GIF, BMP, KTX2: save them as PNG or JPEG  |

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

## The library

`texture.generate` makes a finished material: its colour, its bumps, how rough and how metallic it
is, and where little light gets in. Nothing is downloaded; the pictures are computed from the
numbers, the same for the same numbers on every machine, and kept in the project as JPEG files. They
repeat without a seam, and what is dark or light over a whole repeat is evened out, so that one does
not see where they begin again.

| Kind            | Repeat | Colours (`colors`, in this order)   | For                                                                                                           |
| --------------- | ------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `WOOD`          | 1.2 m  | wood, dark grain                    | The sawn face of one board: beams, furniture, handles, boards that are modelled one by one                    |
| `PLANKS`        | 2.4 m  | wood, dark grain                    | Boards side by side with nails: floors, walls, decks, piers, doors; boards run across (rotation π/2: upright) |
| `PAINTED_WOOD`  | 1.6 m  | paint, bare wood, under-coat        | Boards under old paint that chips at the edges and along the grain: boats, fences, doors, shutters, signs     |
| `BARK`          | 1.5 m  | ridges, furrows, moss               | Furrowed bark; the furrows run along the trunk                                                                |
| `SHINGLES`      | 2 m    | shingle, dark, moss                 | Split shingles in overlapping rows, for roofs and gables                                                      |
| `THATCH`        | 1.8 m  | straw, shade                        | Straw or reed in layers, for roofs                                                                            |
| `PAPER`         | 0.6 m  | paper, stain                        | Paper and card with fibres and faint creases                                                                  |
| `BRICK`         | 2 m    | brick, mortar, burnt bricks         | A brick wall in running bond with mortar                                                                      |
| `CUT_STONE`     | 3.2 m  | stone, joints, lichen               | Large cut blocks in rows of different height: castles, bridges, quays, churches                               |
| `RUBBLE_WALL`   | 2.6 m  | stones, mortar, moss                | A wall of field stones of all sizes: cottages, garden walls, cellars, harbour walls                           |
| `COBBLES`       | 2 m    | stones, joints, grass in the joints | Rounded paving stones with sand and grass between them                                                        |
| `STONE`         | 1.8 m  | stone, stains, lichen               | The plain face of one stone: for blocks, steps and statues that are modelled one by one                       |
| `ROCK`          | 4 m    | rock, cracks, light veins           | Raw rock with ledges and cracks: cliffs, boulders, caves; with little roughness it is wet                     |
| `PLASTER`       | 3 m    | plaster, stains                     | Lime plaster put on by hand: house walls, rooms, whitewash; with wear it is stained and cracked               |
| `CONCRETE`      | 3 m    | concrete, stains                    | Cast concrete with pores, stains and the joints of its boards                                                 |
| `ROOF_TILES`    | 2 m    | tile, shade, moss                   | Clay tiles with round ends in overlapping rows                                                                |
| `TILES`         | 1.2 m  | tiles, joints, second colour        | Square glazed tiles with light joints: kitchens, baths, floors in two colours                                 |
| `MARBLE`        | 2.4 m  | marble, veins, clouds               | Polished marble with veins                                                                                    |
| `GRASS`         | 3 m    | grass, deep, dry                    | A meadow seen from above, blades over one another; blades that stand up are modelled                          |
| `FOREST_FLOOR`  | 2.4 m  | leaves, earth, moss, bright leaves  | Fallen leaves, needles and twigs on dark earth                                                                |
| `SOIL`          | 2.4 m  | earth, damp, pebbles                | Earth with clods and small stones: fields, paths, banks                                                       |
| `GRAVEL`        | 1.6 m  | pebbles, between, warm pebbles      | Loose pebbles of many greys: drives, beaches, river banks                                                     |
| `SAND`          | 3 m    | sand, hollows                       | Sand with the ripples of the wind                                                                             |
| `SNOW`          | 4 m    | snow, hollows                       | Fresh snow, softly blown, with blue in its hollows                                                            |
| `ASPHALT`       | 3 m    | asphalt, grit, cracks               | Road surface with grit, patches and cracks                                                                    |
| `WATER`         | 4 m    | water, crests                       | Small waves for ponds, harbours, puddles: bumps above all, for a smooth or see-through material               |
| `LINEN`         | 0.3 m  | cloth, between the threads, worn    | A plain weave with uneven threads: shirts, sheets, curtains, sails, sacks; large enough to be seen            |
| `TWILL`         | 0.3 m  | cloth, between the threads, worn    | Diagonal ribs: denim, work trousers, wool coats, upholstery                                                   |
| `KNIT`          | 0.24 m | wool, between the stitches, fluff   | Plain stitches of thick wool: sweaters, scarves, caps, blankets                                               |
| `LEATHER`       | 0.4 m  | leather, creases, worn              | Grained leather with creases, lighter where it is worn                                                        |
| `OILSKIN`       | 0.7 m  | oilskin, creases                    | Waxed or rubbered cloth with soft creases and a wet sheen: rain coats, tarpaulins, boots                      |
| `FUR`           | 0.5 m  | fur, under, tips                    | Short fur that lies down the body; hairs that stand up are modelled                                           |
| `BRUSHED_METAL` | 0.8 m  | metal, stains                       | Fine lines along the metal: steel, aluminium, brass fittings                                                  |
| `OLD_METAL`     | 0.9 m  | metal, tarnish, patina              | Cast or hammered metal, dark in the hollows and bright where hands touch it: brass, copper, iron, bells       |
| `PAINTED_METAL` | 2 m    | paint, rust, primer                 | Thick paint on iron with chips and rust that runs down: ships, railings, doors, machines, towers              |
| `RUST`          | 1.2 m  | rust, dark scale, fresh rust        | Iron rusted through: orange bloom, dark scale, pits                                                           |

- `style`: `PAINTED` (default) lays the colours on with brush strokes, simplified and warm, for
  drawn and storybook looks; `NATURAL` keeps to photographs.
- `colors`: with the first alone the others follow it, except those that are what they are: rust,
  moss, bare wood under paint. `texture.describe` with `library: true` lists kinds and colours.
- `wear`: 0 new … 1 old: chipped paint, rust, lichen, stains, cracks, worn threads.
- `size`: metres of one repeat (default: its true size, as in the table).
- `resolution`: 1024 (default) is right for things that fill the picture; 512 for small things and
  for looking around; 2048 for a close-up of a large repeat.

**How it lies.** `lay: AUTO` chooses. Most kinds are thrown on by `BOX` (above) and need nothing of
the mesh. Two lays give the mesh a UV map in metres, made from its shape:

| Lay     | Kinds                                          | Lies                                                                                                                                                       |
| ------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GRAIN` | Wood, bark, brushed metal                      | Along the longest side of every connected part of the mesh, each part elsewhere in the picture: the boards of a pier made as one mesh are different boards |
| `LEVEL` | Bricks, stones in rows, tiles, shingles, roofs | In level rows whatever the wall turns to, round a tower without a seam in the middle of a stone, up the slope of a roof                                    |

A mesh that has a UV map of its own keeps it; such objects get BOX.

## Leaves

`texture.generate {kind: 'LEAVES', species, season}` makes twigs: real outlines with veins and
stalks, leaf over leaf with the shade one throws on the next, in several tones, cut out of a clear
picture. In autumn leaves turn at different speeds, some are spotted or eaten. They go on cards:
planes with a UV map. The crowns, hedges, ivy and ferns of the sets wear them by themselves
([film-sets.md](film-sets.md), "Leaves").

`species`: `OAK`, `BIRCH`, `MAPLE`, `WILLOW`, `BEECH`, `CHESTNUT`, `FIR`, `PINE`, `IVY`, `FERN`,
`GRASS`, `REED`, `OLIVE`, `BLOSSOM`. `season`: `SPRING`, `SUMMER`, `AUTUMN`, `WINTER` (the last
leaves; firs, pines, ivy and olives stay green all year).

A picture is twice as wide as high and holds three cut-outs, each with its foot at the middle of the
lower edge:

| `part`   | u          | Shows                                                                |
| -------- | ---------- | -------------------------------------------------------------------- |
| `TWIG`   | 0 – 0.25   | One twig, twice as high as wide                                      |
| `TWIG_B` | 0.25 – 0.5 | Another one                                                          |
| `BOUGH`  | 0.5 – 1    | A bough with many twigs; its leaves are as large, so it is 2.3 times |
| `ALL`    | 0 – 1      | The whole picture, for a mesh whose UV map picks the cut-outs itself |

The result gives the metres that each cut-out stands for (`cells[].metres`, its height) and the
share of it that is covered. Colours outside the outline are those of the leaves beside it, so that
no dark or light seam shows; with distance a cut-out keeps the area it covers. Four files: colour,
outline, bumps, shine; 1024 × 512 pixels at `resolution: 1024`, about 0.4 MB.

In a set they cost little: a picture of a wood takes about a fifth longer than with painted strokes,
one of a street about a tenth ([film-sets.md](film-sets.md), "Leaves", has the table). The browser's
viewport shows them with their holes, but without the wind and the light that shines through.

## Dressing sets and characters

`texture.dress` gives every material of a [film set](film-sets.md), a
[character](film-characters.md), a collection or named objects the kind that suits it: by what the
material stands for in the set (beams, plaster, cliffs), by the garment (knitting for sweaters,
scarves and caps, oilskin for rain coats, twill for trousers), or by the words of its name ("Old
Brick", "Copper Pipe"). The answer lists what got which kind and what stayed plain; name those in
`materials`, with a kind, or with null for none.

The pictures of `texture.dress` are nearly white and multiply the colour the material has. Palettes,
hours of the day and `character.update` go on working, and materials of different colours share the
same files. Kinds with several colours of their own (chipped paint, brick) are made for the
material's colour. Glass, water, lights, skin, eyes and hair are left alone, and so is what has
pictures already, unless `replace: true`.

Land gets what it is made of. The ground of a set is grass, fallen leaves, sand, snow or stone by
its kind and season, and where rock, sand, a path or turf covers it, those faces have a material of
their own ("Ground Rock", "Ground Sand", "Ground Earth", "Ground Turf") with a picture of their own.
The colours run through from one to the other.

Dress a set when it stands; `set.update` keeps the pictures, and gives boards it makes anew their
grain. One call is one undo step.

## Decals

`texture.decal` puts a picture on part of a surface: a thin skin cut out of the surface itself, a
child of the object. It needs no UV map, follows every bump, moves along, and on a character it
takes over the weights of the cloth below and bends with it. `object.delete` takes it off again.

| `mark`                                                        | Goes                                             | What it is                                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `TEXT`                                                        | On a place                                       | Letters in paint: `text` (several lines), `font` (`SANS`, `ROUNDED` or an imported one)      |
| `IMAGE`                                                       | On a place                                       | An image of the project: a poster, a label; clear parts stay clear                           |
| `STRIPE`, `CIRCLE`, `RING`, `STAR`, `HEART`, `ARROW`, `CROSS` | On a place                                       | Shapes in paint; an arrow points to the right                                                |
| `SOOT`, `STAIN`, `SPLASH`, `CRACK`, `SCRATCHES`               | On a place                                       | The black above a fire, a dried stain, a splash with drops, a crack that branches, scratches |
| `GRIME`, `DAMP`, `MOSS`                                       | Up from the lower edge, all round (`LOWER_EDGE`) | Splashed dirt, a wet wall foot, moss                                                         |
| `RUST_RUNS`                                                   | Down from the upper edge (`UPPER_EDGE`)          | Rust that rain has washed down                                                               |
| `SNOW`, `DUST`, `LEAVES`                                      | On all that looks up (`TOP`)                     | A layer that thins out where it gets steep; at `amount` 1 it covers                          |

- **The place** is a `side` of the object (its own axes: FRONT is −Y, a character's face) and a
  `place` on it from [−1, −1] (lower left) to [1, 1]; or a point `at` in the world, of which the
  nearest surface is taken. `rotation` turns it, `size` is its height or [width, height] in metres.
- **Edges**: `size` is how far the dirt rises or the rust runs, `level` the height in the world
  where it begins, where that is not the end of the object: rust under a gallery begins at the
  gallery.
- `amount` says how much there is, `wear` how much of letters and shapes has come off, `opacity` how
  clear the whole is. `only: "Plaster"` keeps it to faces with such a material.
- `on` may be a list, a collection or a whole set: `{ on: "Village", mark: "SNOW" }`.
- Decals lie over one another in the order they were made. The bumps of a surface textured by BOX
  show through them. In Solid shading they are not drawn.

## Unwrapping

`uv.unwrap` gives a mesh a UV map by cutting its surface open and laying it flat, as a tailor would:

- It is cut along the seams marked with `mesh.mark_seam`. Where none are marked it finds its own:
  along sharp edges, then along the cheapest path wherever a piece is closed, a tube or too much
  stretched: at the back (+Y), underneath, in creases, not across a face.
- Every piece is flattened by a least-squares conformal map, which keeps the angles, and relaxed
  until its sizes are close to the true ones. A piece that would lie on itself is divided where it
  is narrow: a sleeve from its coat, a hand from its arm.
- Flat neighbours unfold together again: a box becomes one cross.
- The islands stand upright, all with the same texels per metre of the surface as it is seen (with
  the object's scale), and are packed by their true outlines into the unit square, the largest
  first.
- Ribbons of hair, brows, lashes and fur keep their places, for their pictures of strands run along
  them by this map. Name their `faces` to lay them out as well.

| Surface                                   | Islands | Stretch: mean, worst 5 % |
| ----------------------------------------- | ------- | ------------------------ |
| A box                                     | 1       | 1.00, 1.00               |
| A bottle                                  | 1       | 1.16, 1.4                |
| A ball                                    | 2       | 1.18, 1.4                |
| The head of a film character (6000 faces) | 20      | 1.18, 1.4                |
| A rain coat with pockets and buttons      | 33      | 1.11, 1.4                |

It takes one to five seconds for the meshes of a character and refuses more than 200 000 faces.
Small separate parts (nails, planks, rails) are islands of their own: a lighthouse with its railing
has 3000, and wants a picture of 2048 or more. `method: PROJECT` is the simple projection by
direction.

A new UV map moves pictures laid by UV; those laid by BOX stay, and so does [paint](#painting),
which keeps a map of its own.

## Painting

What is painted on a mesh lies over the colour that its material shows there, before the light: over
a plain colour, a texture, vertex colours. Film pictures, the path tracer and the viewport draw it
alike. It belongs to the mesh, moves and bends with it, and goes along with a copy.

No UV map is needed. A painting has a map of its own: the mesh's, where that has one place for every
place of the surface, else one that is [unwrapped](#unwrapping) for it when painting begins. The
mesh's own map stays as it is. When the mesh is modelled further, faces keep their paint; new ones
that lie on the old surface take what was there, others are bare until the next stroke lays the
painting out anew.

A texel holds what it does to the colour below, for red, green and blue:
`shown = below × keep + add`. Covering paint keeps nothing, a tint keeps a share, light adds.

- **Strokes** (`texture.paint_stroke`) run through points: places in the world (`co`), on the map
  (`uv`), or as seen from a side (`place`, [across, up] from −1 to 1). Distances are metres on the
  surface at rest: a stroke runs over seams and round corners, follows the surface between its
  points, and touches only what faces the brush. A posed character is painted where the hand points
  and keeps it in every pose. `MIX` covers, `MULTIPLY` tints and lets the picture below show,
  `LIGHTEN` lays light on, `ERASE` takes off, `SOFTEN` blurs, `SMEAR` drags along. `scatter` strews
  dabs: freckles, spatter, petals. `SOFTEN` and `SMEAR` work dab by dab along the way: where it
  crosses itself they work twice. The brush of the viewport
  ([film-interface.md](film-interface.md#texture-paint)) gives its points as `rest` and `normal`,
  places on the surface at rest that are joined as they are; `radius` 0 lifts it between two pieces
  of the way.
- **Fills** (`texture.paint_fill`) go over the whole mesh or the part that `where` describes. All
  conditions of one mask must hold, any mask of a list is enough:

| Wanted                    | `where`                                                  | with                                 |
| ------------------------- | -------------------------------------------------------- | ------------------------------------ |
| Dirt along the lower edge | `{ below: 0.3, noise: 0.5 }`                             | dark brown, `MULTIPLY`, `amount` 0.7 |
| Worn corners              | `{ edges: 2, noise: 0.5 }`                               | the bare wood or metal               |
| Moss in the joints        | `{ hollows: 2, noise: 0.5 }`                             | green                                |
| Dust, sun bleaching       | `{ facing: "UP" }`                                       | light grey, `amount` 0.4             |
| Rosier cheeks             | `{ near: { place: [0.45, -0.1], radius: 0.05 } }`, twice | rose, `MULTIPLY`, `amount` 0.4       |
| One material, one face    | `{ material: "wool" }`, `{ faces: [3, 4] }`              |                                      |

- **Gradients** (`texture.paint_gradient`) go from one colour to another along a direction, through
  the same masks.

Every call is one step to undo. The document keeps strokes as data (32 bytes a point) over a
picture, and draws them into it when there are more than 48; two people can paint one mesh at the
same time. The strokes are reckoned with `+ − × ÷` and square roots only, so that every program gets
the same pixels. `hollows` and `edges` look round with rays (a second or two for a mesh, once).

A painting is 1024 pixels a side (2048 for things over 2.5 m, as a choice also 256 or 512):
`texels_per_metre` in every result says how fine that is. A freckle of 2 mm on a head wants 2048.
`texture.paint_describe` tells what is there, `texture.paint_clear` takes all off.

## Baking

`texture.bake` writes what a surface has, or what arrives at it, into its painting (`to: "PAINT"`)
or into a new image on its UV map (`to: "IMAGE"`). Rays are cast on the mesh at rest for the first
three, on the scene of the current frame for the others.

| `what`      | It is                                                                   | As paint                                     |
| ----------- | ----------------------------------------------------------------------- | -------------------------------------------- |
| `OCCLUSION` | shade where little sky is seen; `with` names what stands beside it      | multiplied with a warm near-black, at 0.75   |
| `HOLLOWS`   | how deep a place lies in a narrow corner                                | the same                                     |
| `EDGES`     | outer edges and corners                                                 | lightened with white, at 0.35                |
| `COLOR`     | the colours with pictures and paint; with `from` those of finer objects | laid over (only with `from`)                 |
| `LIGHT`     | the light of lamps, sky and other surfaces, the brightest place 1       | multiplied, at 0.6                           |
| `NORMAL`    | the bumps of its materials; with `from` the relief of finer objects     | not possible: an image for the `normal` slot |

Occlusion multiplied into a prop makes its simple shapes look rich: parts sit on each other, ledges
carry shade that no lamp has to make. Bake it last, after the painting; `color` tints it and
`amount` says how strong. Light that is baked stays where it is when the object or the lamps move,
so it suits things that stand still.

`EDGES` leaves out the lines where one part sticks in another: nothing wears there. A part that is
wound inside out (a closed one that is thin or smaller than 1.5 m) is taken from its outer side, by
brushes and masks too; a room, which is seen from within, stays as it is.

For a relief, a detailed and a simple object lie in the same place; `reach` is how far apart their
surfaces may be. Texels that find nothing take over what is beside them, and a warning says how many
there were. The image is laid with `texture.assign` (channel `normal`).

An image needs a UV map with one place for every place of the surface. A mesh whose map is not like
that is unwrapped, unless its materials lay pictures by the map: then the operator refuses, and
`PAINT`, which has a map of its own, serves. Colours run 6 texels past the edges of the islands, and
what lies between them is filled, so that no seam shows from far away.

The work is bounded: 40 million rays, for `LIGHT` 8 million paths. Shade and light are measured on a
smaller map (at most 1024 and 512 texels a side) when it would be more, and too many `samples` are
refused. On one core `OCCLUSION` takes 2 to 20 seconds and `LIGHT` up to a minute.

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

The 3D viewport and the browser's own renders lay the pictures the same way, by BOX, turned, at
their strength, with occlusion (`apps/web/src/viewport/slot-glsl.ts`), in Material Preview and
Rendered shading. Their filter is the graphics card's: what lies flat towards the horizon is softer
there.

**Limits.** Textures that fill the picture add about a quarter to the time of a film frame, and
layers of cut-out cards (a bush, grass) more, since each layer is looked up. Blended materials cast
no shadow in the rasterizer. In the browser a cut-out that is laid by BOX or turned casts the shadow
of its whole surface. A set of the library takes one to three seconds to compute at 1024, a whole
film set 10 to 40, and 0.1 to 0.7 MB in the project; a dressed set 7 to 10 MB. Bumps are drawn, not
built: outlines stay smooth, so stones at the edge of a wall and cobbles seen from the ground want
real shapes. A decal has at most 120 000 faces, one call 200 000; on a mesh deformed by other
modifiers than bones it is cut from the shape at that moment and does not follow later changes.
Paint has colour only: no shine, no bumps, and no clear places. It is at most 2048 pixels a side; a
hero seen from very near is better parted into meshes (head, coat, boots), each with a painting of
its own. Two objects joined keep the paint of the active one. The plain clay, colour and Solid looks
show none.

## Operators

| Operator                 | Parameters                                                                                                                                                                                    | Does                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `texture.image_import`   | `data_base64`, `name`                                                                                                                                                                         | Brings in a PNG, JPEG, `.hdr` or `.exr` file (32 MB at most); the same file is kept once |
| `texture.generate`       | `kind`, `species` + `season` + `part` (`LEAVES`), `material` or `object` + `slot`, `single_user`, `style`, `colors`, `wear`, `size`, `lay`, `rotation`, `bumps`, `seed`, `resolution`, `name` | Makes a material of the library and puts it on; without a target only its images         |
| `texture.dress`          | `on`, `style`, `materials`, `wear`, `strength`, `bumps`, `scale`, `seed`, `resolution`, `replace`                                                                                             | Gives every material of a set, a character or objects what suits it                      |
| `texture.decal`          | `on`, `mark`, `text`, `font`, `image`, `side` + `place` or `at` + `normal`, `size`, `rotation`, `color`, `amount`, `wear`, `opacity`, `where`, `level`, `only`, `seed`, `name`                | Puts letters, a picture, dirt, rust, moss or snow on a surface                           |
| `texture.assign`         | `image`, `channel` (one or a list), `material` or `object` + `slot`, `projection`, `size` (metres) or `scale`, `rotation`, `offset`, `strength`, `blend`, `keep_value`, `single_user`         | Puts an image on a material                                                              |
| `texture.remove`         | `channel` (default: all), `material` or `object` + `slot`                                                                                                                                     | Takes images off a material                                                              |
| `texture.paint_stroke`   | `object`, `points` (`co`, `uv`, `place` or `rest` with `normal`; `radius`, `strength`), `color`, `blend`, `hardness`, `grain`, `cell`, `dots`, `scatter`, `mirror`, `size`                    | A brush stroke, a dab, strewn dabs                                                       |
| `texture.paint_fill`     | `object`, `color`, `amount`, `blend`, `where`, `size`                                                                                                                                         | Paints all of a mesh or what a mask describes                                            |
| `texture.paint_gradient` | `object`, `from`, `to`, `direction`, `start`, `end`, `amount`, `blend`, `where`                                                                                                               | Paints from one colour to another                                                        |
| `texture.paint_clear`    | `object`                                                                                                                                                                                      | Takes all paint off                                                                      |
| `texture.bake`           | `object`, `what`, `to`, `size`, `samples`, `amount`, `color`, `reach`, `from`, `with`, `name`                                                                                                 | Bakes shade, edges, colours, light or relief into the painting or an image               |
| `texture.paint_describe` | `object`                                                                                                                                                                                      | Size, share covered, mean colour, strokes                                                |
| `uv.unwrap`              | `object`, `faces`, `method`, `seams` (`AUTO`, `MARKED`), `stretch`, `margin`, `rotate`                                                                                                        | Cuts a mesh open and lays it flat                                                        |
| `uv.pack_islands`        | `object`, `faces`, `margin`, `rotate`, `even`                                                                                                                                                 | Packs the islands of a UV map anew, with equal texels per metre                          |
| `uv.transform`           | `object`, `islands` or `faces`, `move`, `rotate`, `scale`, `mirror`, `pivot`, `each`                                                                                                          | Moves, turns, scales or mirrors parts of a UV map                                        |
| `uv.describe`            | `object`, `size`, `faces_listed`                                                                                                                                                              | Lists islands, stretch, overlaps, texels per metre                                       |
| `texture.describe`       | `material` or `object` (default: the whole project), `library`                                                                                                                                | Lists images and slots, and what keeps a picture from showing                            |

### A lighthouse on the coast

The set, dressed, with rust under the gallery, moss at its foot, a name on the boat, and a girl in
oilskin:

```js
ops('set.create', { kind: 'COAST', name: 'Cove' });
ops('texture.dress', { on: 'Cove' });
ops('texture.decal', { on: 'Lighthouse', mark: 'RUST_RUNS', level: 21.1, size: 3.2, amount: 0.7 });
ops('texture.decal', { on: 'Lighthouse', mark: 'MOSS', size: 0.9 });
ops('texture.decal', {
  ...{ on: 'Fishing Boat', mark: 'TEXT', text: 'Marie' },
  ...{ side: 'RIGHT', place: [-0.4, -0.4], size: 0.42, wear: 0.25 },
});
ops('character.create', { name: 'Ida', clothes: [{ item: 'raincoat', color: '#e0b020' }] });
ops('texture.dress', { on: 'Ida' });
// a door of her own: chipped blue paint, boards upright
ops('texture.generate', { object: 'Shed Door', kind: 'PAINTED_WOOD', colors: ['#3f6b7a'], wear: 0.6 });
```

### A picture of one's own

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
their strength. glTF has no strength for other channels: the export writes such an image at full
strength and says so in its warnings.

glTF has no projection by `BOX` and no paint. A mesh that needs either is exported with its whole
look baked: the colours, roughness, metallic, bumps and glow of all its materials in the same
pictures, on a UV map with one place for every place of the surface (the painting's, the mesh's own
when it is like that, else a new one). Copies of a mesh share them. The pictures have about 256
texels a metre and at least the size of the painting; those of a file stay within 12.6 million
texels, a large set gets smaller ones, down to 128 a side. `bake_resolution` sets the size of all.
Occlusion maps are left out. A warning says how many meshes were exported that way.
