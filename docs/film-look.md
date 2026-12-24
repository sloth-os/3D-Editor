# The look of the picture

How the film renderer draws a shot and finishes it: light, glow, grade, grain and drawn looks, for
the film, a script scene or one shot. Code: `packages/core/src/look` and `packages/core/src/render`;
operators: `look.*`.

Part of [making an animated film](film.md).

## What a look is

A look is a set of numbers (`LookSettings` in `packages/core/src/doc/film-types.ts`): exposure,
white balance, bloom, grade, grain and so on. The film has a whole one. A script scene and a shot
may say some of the fields themselves; the nearest one that says something wins, field by field:
shot, then scene, then film. A film whose look is neutral shows exactly what the renderer gives.

A look finishes the picture; it does not light the scene. A night look on a scene lit by the noon
sun is a dark, blue noon. Light the scene first, then choose the look.

## Operators

| Operator              | Main parameters                                                         | What it does                                                                                         |
| --------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `look.apply_preset`   | `preset`, `target`, `id`, `amount`                                      | One of the finished looks below; replaces the whole look kept there                                  |
| `look.set`            | `target`, `id`, any field of a look, `clear`                            | Sets single fields, or takes them back (`clear: ["all"]` takes all)                                  |
| `look.describe`       | `target`, `id`, `presets`                                               | The look in words and numbers, and whether each part comes from the film, the scene or the shot      |
| `look.match`          | `shot`, `reference_shot`, `frame`, `reference_frame`, `parts`, `amount` | Makes a shot look like another; writes the difference into the shot's look                           |
| `look.exposure_check` | `shots` (at most 8), `from`, `frame`                                    | Brightness, black and burnt-out area, brightness of the faces, and what to do about what is wrong    |
| `look.lut_import`     | `cube`, `name`, `size`, `target`, `id`, `amount`                        | Reads a `.cube` table (1D, 3D or both) into an image, and puts it into a look when `target` is given |
| `look.lut_export`     | `image`, or `target` and `id`; `size`                                   | A stored table, or the grade of a look, as `.cube` text                                              |

`target` is `film` (the default), `scene` with the number of the script scene as `id`, or `shot`
with the shot's id or name. Setting the look of the film warns when a scene or a shot has a word of
its own on the same fields, since those keep it.

## Finished looks

At `amount` 0.5 every strength is half; colours, radii and drawing steps stay.

| Preset          | What it does and when to use it                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `neutral`       | The picture as it is lit, without any finish: to work on, or to start a look of your own from.                                                  |
| `storybook`     | Warm light, rich but soft colours, a gentle glow: the safe choice for children's films and cosy scenes.                                         |
| `sunny`         | Bright, clear and colourful with a light glow: comedies, adventures by day, the everyday look of a family film.                                 |
| `golden_hour`   | Low, honey-coloured sun: farewells, first kisses, homecomings; best with a sun near the horizon.                                                |
| `cool_dawn`     | Pale blue-pink morning before the sun: quiet beginnings, loneliness, fresh air.                                                                 |
| `moonlit_night` | Dark, blue and quiet, windows and lamps glow: for scenes lit as night. To make a night of a day scene, take two stops off the exposure as well. |
| `noir`          | Hard black and white with deep corners and grain: detectives, alleys, rain, a secret told.                                                      |
| `faded_print`   | A snapshot from an old album: milky blacks, yellowed whites, soft grain; memories and flashbacks.                                               |
| `pastel`        | Light, airy, candy-soft colours without hard shadows: comedies, toys, spring, dreams of childhood.                                              |
| `autumn`        | Amber and rust, greens turned to olive: harvest, walks through leaves, a story that is coming to its end.                                       |
| `underwater`    | Blue-green water light with soft glowing highlights; add mist to the scene for depth.                                                           |
| `desert_heat`   | Bleached, dusty and hot, the sky drained of its blue: deserts, droughts, a road without shade.                                                  |
| `neon_night`    | Cyan shadows, magenta lights, strong glow: cities at night, arcades, chases; wants bright coloured lights.                                      |
| `dream`         | Everything glows and floats, colours pale: dreams, visions, heaven, falling in love.                                                            |
| `horror`        | Sick green-grey, dark edges, restless grain: cellars, empty corridors, the thing behind the door.                                               |
| `bleach_bypass` | Hard contrast with half the colour, silvery highlights: war, hunger, hard decisions.                                                            |
| `teal_orange`   | Teal shadows against warm skin: adventures, action, trailers; makes people stand out.                                                           |
| `black_white`   | Clean, silvery grey with open shadows: classic stories, portraits, the past told calmly.                                                        |
| `winter`        | Clear, cold and bright with blue shadows: snow, ice, frosty mornings, the far north.                                                            |
| `film_stock`    | Photographic film: creamy whites, a little halation and fine grain; takes the digital edge off any scene.                                       |
| `watercolor`    | Pale washes in few steps of light with thin brown lines: picture books, fables, gentle humour.                                                  |
| `ink`           | Clear black lines around flat, bright colours: comics, cartoons, gags, action.                                                                  |

## The finish, step by step

1. **Lens**: `distortion` and `aberration` (colour fringes) move the picture about.
2. **Light**: `exposure` in stops, on top of the render settings, and white balance (`temperature`,
   `tint`).
3. **Glow**: `bloom` around what is brighter than `bloom_threshold`, `halation` (a narrow red-orange
   glow, as film has), `diffusion` (a mist filter over everything). A white surface in full light is
   1; lamps, fire and the sun are above it.
4. **Vignette**: the corners lose up to three stops.
5. The scene's **view transform** (`AGX`, `FILMIC` …) turns light into display values.
6. **Grade**: `lift`, `gamma`, `gain` per channel, `contrast` about middle grey, `saturation`,
   `vibrance` (spares skin and what is colourful already), toning of shadows and highlights, `fade`,
   a table (`lut`), `sharpen`. Contrast, lift and gain bend into black and white instead of
   clipping.
7. **Grain**, strongest in the midtones, another one at every film frame; then dither and bytes.

Sizes are shares of the picture's height, or pixels of a picture 1080 lines high: a small preview
shows the same glow and grain as the final picture. The same film frame always gets the same grain,
on every machine and in any order.

`toon`, `outline` and `shafts` are kept with a look and set by the presets `watercolor` and `ink`,
but the renderer does not draw them yet; those presets show only their colours.

## Camera and light

All of this happens in pictures of the film by itself. The viewport, desk previews and the path
tracer do not show it.

### Motion blur

The shutter opens at the frame and stays open for half of it (180°). Whatever moves meanwhile, or
the camera past it, is smeared along its way: rigid things, skinned figures, shape keys. A thing
that is keyed to jump jumps cleanly. The last frame of a shot looks back instead of ahead, so a cut
never shows a mixture of two shots.

| Render setting        | Default                      | Meaning                                                    |
| --------------------- | ---------------------------- | ---------------------------------------------------------- |
| `use_motion_blur`     | on for `standard` and `high` | `false` turns it off, `true` turns it on for drafts too    |
| `motion_blur_shutter` | 0.5                          | Part of a frame the shutter is open, 0 to 1                |
| `motion_blur_steps`   | 8                            | Not used here: the blur follows every point, in one render |

They are set with `data.set_property`, kind `render`.

### Depth of field

A camera with `dof_use` blurs what is out of focus, before and behind it: `dof_focus_distance` or
`dof_focus_object`, and `dof_aperture_fstop` (small numbers blur more). Small lights far behind the
focus become round, even discs. A keyed focus distance is followed, so the camera move `rack_focus`
pulls the focus as one would expect. Set them with `camera.properties_set`.

### Shadows

Every kind of light casts them. `shadow_soft_size` (point, spot), the size of an area light and the
`angle` of a sun make them soft: sharp where a thing touches the ground, wider with the distance.
They hold still while the camera moves, from table-top scenes to whole landscapes. The glowing parts
around a lamp (its bulb, shade or flame) do not block its own light.

`use_shadow: false` on a light leaves out its shadow and the light it would give back. Use it for a
pure fill light. `use_shadows: false` in the render settings does so for all lights.

### Light that comes back

What a lamp or the sun shines on gives some light back in its own colour: a red carpet warms the
ceiling, a sunlit road fills the shade of the houses. There is nothing to set.

### Reflections

Water, wet stone, polished floors, glass and metal mirror what stands around them, in the right
place: a lamp shows below itself in the wet street, a wall rises out of its own reflection, and the
sea far out mirrors the sky and not the red door the camera looks at. The rougher a material
(`roughness`), the softer the mirrored picture; from about 0.7 on a surface shows only the colour of
the light around it. There is nothing to set.

## Matching and checking

`look.match` renders both shots 160 pixels wide, compares brightness, contrast, strength of colour
and the lean of the pale surfaces, and moves `exposure`, `temperature`, `tint`, `contrast` and
`saturation` as far as that helps. `parts` limits what it may move. Two shots never show the same
things, so it stops short of forcing equal numbers, and shots that match already stay as they are.
When the light is still off by more than 5 % it warns. Use it within one scene; a day and a night
shot should differ.

`look.exposure_check` reports these findings, each with a way out: `TOO_DARK`, `TOO_BRIGHT`,
`CRUSHED` (more than 40 % black), `CLIPPED` (more than 6 % white), `FLAT`, `FACE_DARK`,
`FACE_BRIGHT`. Faces are found by the `head` bone of figures with a skeleton, when they are turned
to the camera and not hidden.

## An example

A warm film with a cold flashback in its scene 4, whose shot 4B came out too dark:

```json
{"op": "look.apply_preset", "params": {"preset": "storybook"}}
{"op": "look.apply_preset", "params": {"preset": "faded_print", "target": "scene", "id": "4", "amount": 0.8}}
{"op": "look.exposure_check", "params": {"shots": ["4A", "4B"]}}
{"op": "look.match", "params": {"shot": "4B", "reference_shot": "4A"}}
{"op": "look.describe", "params": {"target": "shot", "id": "4B"}}
```

A hand lamp at night, with the focus on the face and a slightly longer shutter:

```json
{"op": "light.properties_set", "params": {"object": "Hand lamp", "energy": 18, "shadow_soft_size": 0.06}}
{"op": "camera.properties_set", "params": {"object": "Close", "dof_use": true, "dof_focus_object": "Mia", "dof_aperture_fstop": 1.4}}
{"op": "data.set_property", "params": {"kind": "render", "values": {"motion_blur_shutter": 0.6}}}
```

## In code

- `renderShotPicture(entry, shot, sceneFrame, options)` draws a shot with its look. `plain` leaves
  the grain and the blur of the camera out; `filmFrame` is what the grain goes by; `range` are the
  frames of the shot, which the shutter never leaves.
- `renderSceneSoftware` draws these only when asked: `shutter`, `lensBlur` and `filmLight`. Without
  them its pictures are the same, byte for byte, as without this chapter.
- `render/film-blur.ts` spreads the light of every pixel along its way and over its disc, from back
  to front; `render/film-motion.ts` finds the ways; `render/film-shadows.ts` keeps the shadow maps;
  `render/film-bounce.ts` the light that comes back; `render/film-mirror.ts` follows mirror rays
  through what a reflection probe near the middle of the picture sees and how far away that is. None
  of them uses chance or an earlier frame.
- `finishFilm(film, width, height, look, options)` finishes a scene-linear picture. `planFinish`
  gives the numbers and tables of each step for drawing on a graphics card.
- `gradePicture(image, look, amount, filmFrame, { lut })` lays a look over a finished picture in
  place, as adjustment strips do. Its light part works on light worked out from the display values,
  so what was burnt out stays white. `lookLut(doc, look)` gives the table a look names in `lut`.
- `mixLooks(a, b, t)` is the look between two looks.

## Limits and cost

- A table is an image of n × n by n pixels, n from 2 to 64, 8 bits a channel; larger `.cube` files
  are resampled to 64 steps, the text may be 12 million characters long.
- Exported grades hold no light, lens or grain and no sharpening: those are not a matter of one
  colour.
- Shadows of moving things are not blurred. Soft particles (sparks, rain, smoke) are smeared by the
  camera's movement only; fast ones are drawn as streaks already.
- What is hidden behind a blurred thing is guessed from its surroundings.
- A blur reaches at most 40 % of the picture's width along a way, and a disc has a radius of at most
  4.5 % of its height.
- Up to 24 point and area lights cast shadows, in the order of the document. With more than three,
  and again with more than eight, their maps get smaller.
- Light that comes back does so once; the rest is estimated. It passes through walls, so a bright
  room can faintly light the one next to it. Glowing materials light nothing: put a lamp in them.
- Mirrored pictures are small: they are read from six pictures of 64 × 64 pixels, taken from one
  place. What cannot be seen from there is replaced by the sky, in a room by its mean colours; thin
  things far away are missing. A clean mirror that fills the picture needs the path tracer.
- Blur needs the scene at two more moments. Physics between whole frames is simulated once per
  process.
- The finish takes about 0.2 to 0.4 s for a frame of 1280 × 720 on one thread.

Processor seconds for a frame of 1280 × 720, neutral look, one thread. They were measured on a
machine busy with other work: a quiet one is faster, and differences below about half a second are
noise.

| Scene and quality                      | Without | With everything |
| -------------------------------------- | ------- | --------------- |
| Lamp-lit room, `draft`                 | 0.6     | 1.6             |
| Lamp-lit room, `standard`              | 1.4     | 2.9             |
| Lamp-lit room, `high`                  | 2.9     | 5.5             |
| Meadow at night, lens blur, `draft`    | 1.3     | 3.9             |
| Meadow at night, lens blur, `standard` | 2.0     | 5.3             |
| Meadow at night, lens blur, `high`     | 4.8     | 9.3             |
| Sunlit street, `draft`                 | 1.4     | 3.0             |
| Sunlit street, `standard`              | 2.5     | 4.5             |
| Sunlit street, `high`                  | 4.8     | 7.6             |
| Campfire in the rain, `draft`          | 1.2     | 1.6             |
| Campfire in the rain, `standard`       | 2.3     | 2.4             |

At `standard`, shadows and the light that comes back take 1.3 to 2.6 s of it in the first three
scenes, the light that comes back being the smaller part (up to about 1 s), motion blur up to about
0.9 s, and lens blur up to about 1 s. A quick draft leaves out shadows with `use_shadows: false`.
