# The look of the picture

How the film renderer draws a shot and finishes it: light, glow, grade, grain and drawn looks, for
the film, a script scene or one shot. Code: `packages/core/src/look` and `packages/core/src/render`;
operators: `look.*`.

Part of [making an animated film](film.md).

## What a look is

A look is a set of numbers (`LookSettings` in `packages/core/src/doc/film-types.ts`): exposure,
white balance, bloom, grade, grain and so on. The film has a whole one. A script scene and a shot
may say some of the fields themselves; the nearest one that says something wins, field by field:
shot, then scene, then film. Only [corrections](#corrections-with-a-place), which change a part of
the picture, add up. A film whose look is neutral shows exactly what the renderer gives.

A look finishes the picture; it does not light the scene. A night look on a scene lit by the noon
sun is a dark, blue noon. Light the scene first, then choose the look.

## Operators

| Operator                 | Main parameters                                                                                                                                    | What it does                                                                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `look.apply_preset`      | `preset`, `target`, `id`, `amount`                                                                                                                 | One of the finished looks below; replaces the whole look kept there, not its corrections                                                                      |
| `look.set`               | `target`, `id`, any field of a look, `clear`                                                                                                       | Sets single fields, or takes them back (`clear: ["all"]` takes all, corrections too)                                                                          |
| `look.correction_set`    | `target`, `id`, `name`, `who`, `depth`, `shape`, `colour`, `not`, `exposure` and the other changes, `amount`, `frame`, `key`, `from`, `to`, `fade` | Changes the light in one part of the picture (see "Corrections with a place")                                                                                 |
| `look.correction_remove` | `target`, `id`, `name`                                                                                                                             | Takes one of them away, or all                                                                                                                                |
| `look.describe`          | `target`, `id`, `presets`                                                                                                                          | The look in words and numbers, whether each part comes from the film, the scene or the shot, and for a shot what makes its frames slow and what has no effect |
| `look.match`             | `shot`, `reference_shot`, `frame`, `reference_frame`, `parts`, `amount`                                                                            | Makes a shot look like another; writes the difference into the shot's look                                                                                    |
| `look.exposure_check`    | `shots` (at most 8), `from`, `frame`                                                                                                               | Brightness, black and burnt-out area, brightness of the faces, and what to do about what is wrong                                                             |
| `look.lut_import`        | `cube`, `name`, `size`, `target`, `id`, `amount`                                                                                                   | Reads a `.cube` table (1D, 3D or both) into an image, and puts it into a look when `target` is given                                                          |
| `look.lut_export`        | `image`, or `target` and `id`; `size`                                                                                                              | A stored table, or the grade of a look, as `.cube` text                                                                                                       |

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
| `golden_hour`   | Low, honey-coloured sun with shafts in the air: farewells, first kisses, homecomings; best with a sun near the horizon.                         |
| `cool_dawn`     | Pale blue-pink morning before the sun: quiet beginnings, loneliness, fresh air.                                                                 |
| `moonlit_night` | Dark, blue and quiet, windows and lamps glow: for scenes lit as night. To make a night of a day scene, take two stops off the exposure as well. |
| `noir`          | Hard black and white with deep corners and grain: detectives, alleys, rain, a secret told.                                                      |
| `faded_print`   | A snapshot from an old album: milky blacks, yellowed whites, soft grain; memories and flashbacks.                                               |
| `pastel`        | Light, airy, candy-soft colours without hard shadows: comedies, toys, spring, dreams of childhood.                                              |
| `autumn`        | Amber and rust, greens turned to olive: harvest, walks through leaves, a story that is coming to its end.                                       |
| `underwater`    | Blue-green water light with soft glowing highlights; add mist to the scene for depth.                                                           |
| `desert_heat`   | Bleached, dusty and hot, the sky drained of its blue: deserts, droughts, a road without shade.                                                  |
| `neon_night`    | Cyan shadows, magenta lights, strong glow: cities at night, arcades, chases; wants bright coloured lights.                                      |
| `dream`         | Everything glows and floats, the air is full of light, colours pale: dreams, visions, heaven, falling in love.                                  |
| `horror`        | Sick green-grey, dark edges, restless grain: cellars, empty corridors, the thing behind the door.                                               |
| `bleach_bypass` | Hard contrast with half the colour, silvery highlights: war, hunger, hard decisions.                                                            |
| `teal_orange`   | Teal shadows against warm skin: adventures, action, trailers; makes people stand out.                                                           |
| `black_white`   | Clean, silvery grey with open shadows: classic stories, portraits, the past told calmly.                                                        |
| `winter`        | Clear, cold and bright with blue shadows: snow, ice, frosty mornings, the far north.                                                            |
| `film_stock`    | Photographic film: creamy whites, a little halation and fine grain; takes the digital edge off any scene.                                       |
| `watercolor`    | Pale washes in few steps of light with thin brown lines: picture books, fables, gentle humour.                                                  |
| `ink`           | Clear black lines around flat, bright colours: comics, cartoons, gags, action.                                                                  |

## The finish, step by step

Before the first step the corrections with a place change the light of parts of the picture.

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

`toon`, `outline` and `shafts` belong to a look too, but they need the scene and not only its
picture: the renderer draws them before the finish (see "Drawn looks" and "Air"). So do `sky_shade`
and `contact_shade`. A change of these draws a film's pictures again; a change of anything else is
laid over light that is kept ([film-export.md](film-export.md#pictures-that-are-kept)).

## Corrections with a place

A correction changes the light in one part of a finished shot, as a colourist does: the face a
little up, the wall behind it down and cooler, the sky alone. It needs no lamp and no new drawing:
it is worked out on the kept light of the picture
([film-export.md](film-export.md#pictures-that-are-kept)), so an export with other corrections takes
minutes. A scene that is lit wrongly is still better lit anew.

A look holds a list of them (`corrections`), each with a `name`, a place, what it changes and an
`amount` (0 switches it off and keeps it). Those of the film, the scene and the shot all count, one
after the other; one with the name of another above it takes its place. So a scene can take its
walls down in all shots, and one shot leave that out with `amount: 0`.

**The place** is one of these or several at once, each of which narrows it down. `not` names those
that count the other way round: `who: "Mira", not: ["who"]` is everything but Mira.

| Part     | What it is                                                                                                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `who`    | People, things, sets, collections, by name, with all that hangs from them (`Mira`, `Mira.Head`), with the soft edges they have in the picture. Roles of the film may be named too |
| `depth`  | From and to so many metres before the camera, with `soft` metres of edge. Without `to` the sky belongs to it                                                                      |
| `shape`  | A soft ellipse, rectangle or outline of up to 64 corners. Place and size are shares of the picture from the left and the top                                                      |
| `colour` | A range of `hue`, `saturation` and `brightness`, as the picture shows them before its look: the red of a coat, all that is bright                                                 |

A shape with `follow` goes with a face (a figure is followed by its face) or a thing, and grows and
shrinks with its distance. Left without place and size it lies round the face; given some at a
`frame`, it keeps that place beside the face in all others. Or it has keys: `key: true` sets it at
`frame` only, and between its keys it moves evenly. Without either it stands.

**The changes**: `exposure` in stops, `temperature`, `tint`, `contrast` about middle grey,
`saturation`, factors of red, green and blue for the `shadows`, `midtones` and `highlights`, `blur`
(a radius in pixels of a picture 1080 lines high; what is outside does not run into it) and
`sharpen`. In the soft edge of a shape half of it is half the stops, so an even run is seen and no
rim. `from`, `to` and `fade` let it come and go within the shot.

The operator answers how much of the picture the correction takes, how bright that is with and
without it, and where the shape lies at `frame`; `measure: false` leaves the small drawing for that
out. A face a little up before a wall that steps back, and the wall for the whole scene:

```json
{"op": "look.correction_set", "params": {"id": "2-050", "name": "Face", "who": ["Mira.Head", "Mira.Eyes"], "shape": {"follow": "Mira"}, "exposure": 0.6}}
{"op": "look.correction_set", "params": {"target": "scene", "id": "2", "name": "Room", "who": ["Mira", "Ole"], "not": ["who"], "exposure": -0.8, "saturation": 0.8}}
{"op": "look.correction_set", "params": {"id": "3-010", "name": "Sky", "depth": {"from": 300}, "temperature": -0.3}}
```

An **adjustment strip** has a look too, and its corrections (`target: "strip"`) lie over the cut
with all that is in it. A finished picture knows no people and no distances, so these take shapes
that do not follow and ranges of colour only; for the rest the shots of it have to be corrected.

Things behind glass belong to the glass, and a picture's outermost blur by motion or focus to what
is sharp there: where such an edge is as bright as what is beside it, the change may run a few
pixels over. Mirrors show what they show; who is seen in them belongs to the mirror.

## Camera and light

All of this happens in pictures of the film by itself. They come from the software renderer, in the
browser's film workspaces, in `film_frames`, in the checks and in the export alike. The viewport,
desk previews and the path tracer do not show it; the path tracer (`engine: "PATHTRACER"`) never
draws a film, it is there to compare single pictures with.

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

An object with `visible_shadow: false` is seen and lit but throws no shadows itself, like Blender's
ray visibility "Shadow":
`data.set_property {kind: "objects", target: "Branch", values: {visible_shadow: false}}`, or **Casts
Shadows** in the Object tab of the browser. Use it for what stands in the light of a face but
belongs in the picture. The stars and moons of the sets are made so. It counts for every renderer,
and for copies when their source or what copies them has it.

### Clouds

The procedural sky (`world.sky_set`) has clouds: `world.clouds_set {kind: "TOWERS", amount: 0.5}`.
Their light is that of its sun and sky, so they glow at dawn, turn dark before a storm and stand
before the stars at night. Sets bring their own
([Hours and weather](film-sets.md#hours-and-weather)).

| Kind       | What stands in the sky                                        |
| ---------- | ------------------------------------------------------------- |
| `FAIR`     | Small white heaps with flat feet, as on a summer day          |
| `TOWERS`   | Heaps piled high, with thin streaks above them                |
| `BANKS`    | Long flat ones in rows, good for dawn and dusk                |
| `HIGH`     | Thin streaks only, drawn out by the wind                      |
| `OVERCAST` | A grey lid, closed from `amount` 0.5 on                       |
| `STORM`    | A dark lid with heavy clouds under it, closed at every amount |

- `amount` says how many there are, `size` how large, `seed` which. The operator answers with the
  share of the sky they hide (`cover`) and how much of the sun's disc comes through (`sun`).
- They drift with `speed` (metres a second) towards `heading`: 6 is hardly seen, 30 drives before a
  storm, 300 and more is a time lapse. Where they stand follows from the time of the scene, so any
  frame can be drawn by itself.
- `scene: "3"` gives one scene of the script clouds of its own.
- They are kilometres away. Nothing flies through them or behind them, the camera's own way does not
  shift them, and they throw no shadows: how strongly the sun shines on the ground is
  `sun_intensity` alone, also when a cloud passes before it. For what people walk through there are
  the effects `fog_bank`, `fog_wisps` and `cloud` ([film-effects.md](film-effects.md)).
- Something that stands in the sky behind them (a painted moon, stars of your own) has
  `behind_clouds: true`
  (`data.set_property {kind: "objects", target: "Moon", values: {behind_clouds: true}}`).
- The sky of a shot is drawn once and then kept: about a second for its first picture, next to
  nothing for the others. In the browser a worker draws it, coarse at first: a second or two after a
  change the sky shows them.

### Wet ground and snow

A scene's world says how wet and how snowed in its place is (`world.ground_set`, and all of it with
`set.weather`: [film-sets.md](film-sets.md#weather)). The film's pictures draw it pixel by pixel:

- **Under the open sky only.** Two depth maps from above tell what each place has over its head, one
  fine and near, one coarse and far. Under eaves, awnings and trees it is dry, with a soft edge.
- **Wet** things get darker the more they drink (stone, earth, plaster and cloth much, metal and
  skin hardly), and shine. Walls dry and darken in streaks, the ground in patches; what falls
  springs up at the foot of a wall. Hair and clothes of people get wet too.
- **Puddles** fill what lies lowest: the water stands level over the height of the ground, so the
  tops of cobbles look out at the edge. They mirror houses, lamps and sky, drawn a second time from
  below the ground in half the size, and drops draw rings on them.
- **Snow** lies on what looks up and not too steep, in patches when there is little of it. On the
  ground and on roofs it is a sheet of its own, up to 9 cm high, which fills joints and steps, and
  glitters. Hair and shoulders get a little while it snows.

The path tracer and the browser's viewport show a simple form: darker, smoother, white from above.
There are no puddles with an edge in them and no sheet. The path tracer looks for a roof over every
place; the viewport does not, and lays snow under roofs too. Plain renders (`render.image` without a
film look) leave it out.

### Light from a picture of a place

A round picture of a place (an equirectangular panorama, twice as wide as high) lights a scene as
that place would and stands behind it. Lamps and the sun are thousands of times brighter than what a
PNG or JPEG file can say, so pictures for lighting ("HDRI") are Radiance files (`.hdr`) or OpenEXR
files (`.exr`). They keep the brightness of everything in them.

- `world.environment_set {data_base64}` brings one in and lights the world with it; `image` names
  one that is in the project. `media_import` takes `.hdr` and `.exr` files to the same operator, and
  in the browser the World tab has **Picture (HDRI)** with a file button. An `.exr` is kept in the
  project as an `.hdr`. PNG and JPEG panoramas work too; they light evenly, for want of a sun.
- `sun_rotation` turns the picture until its sun stands where it is wanted, counted like that of
  `world.sky_set`; `rotation` turns it by hand. `strength` makes it brighter or darker. The answer
  says where the sun is, how strong it is and how much light arrives on level ground, so that two
  pictures can be made alike.
- **The sun of the picture shines as a lamp, with shadows.** It is the brightest place of such a
  file, if that is small and brings a good part of the light: it is taken out of the soft light of
  the sky and lights the scene with the strength, colour, direction and size it has in the picture.
  `sun: false` leaves it in the soft light, without shadows. The path tracer samples the picture
  itself, sun included, and needs no such lamp.
- A picture whose light comes from large soft sources (an overcast sky, a studio with soft boxes, a
  room with windows) has no such sun, and lights softly from where it is bright.

A scene or a shot can have a picture of its own: `film.scene` and `film.shot` with
`world: {environment: "IMAGE", environment_image}`, and there `environment_rotation`,
`environment_strength` and `environment_sun` for how it lies, how bright it is and whether its sun
is a lamp. The picture stays in the project as it was given, made smaller when it is wider than
`max_width` (4096 pixels): 2048 × 1024 pixels (some 6 MB) are plenty for light and for a background
that is out of focus; 4096 × 2048 look clean behind a wide shot.

### Shade from the sky

The light of the sky, of a panorama and of a plain world colour comes from all sides, and what
stands in its way keeps it off: it is darker under a table, between houses, below trees, under an
umbrella and where boots stand on a pier. A room by day gets the sky through its windows and doors
and from nowhere else; glass and other see-through things let it in. Two fields of a look set it,
with `look.set` or in the group **Light** of the Look panel:

| Field           | Values              | What it does                                                                              |
| --------------- | ------------------- | ----------------------------------------------------------------------------------------- |
| `sky_shade`     | 0 to 1, default 1   | How much of the sky's light is kept off: 1 as in life, 0 none, the sky is then everywhere |
| `contact_shade` | 0 to 2, default 0.3 | How far the small shade in folds and where things touch reaches, in metres; 0 is none     |

- A barn is dark by itself when its walls and roof are closed: leave the door open and the light
  falls in from there. When it is too dark for the story, put a lamp in the door or the window, or
  open the exposure of the scene (`exposure`), rather than lower `sky_shade`, which lights every
  corner alike.
- A room that is still bright has lights of its own that throw no shadows (`use_shadow: false`), or
  a wall is missing. Walls that are left out of the camera's view (`use_backface_culling`) count as
  walls for all light.
- Feet that seem to float: see whether the sole stands above the ground (`film.check` names it),
  then whether a fill light without shadows is stronger than the key. `contact_shade` above 0.5
  draws dirty rims.
- What is smaller than a few centimetres near the camera, and than half a metre some 50 m away,
  throws no shade from the sky. People, and things that move while the shot runs, throw it up to
  some 25 m from the camera. Particles throw none, and nor does `visible_shadow: false`.
- It costs a third to a half more time for a frame, most in meadows and woods; the first frame of a
  shot costs more, since what stands still is kept for the next ones.

### Light that comes back

What a lamp, the sun or the sky shines on gives some light back in its own colour: a red carpet
warms the ceiling, a sunlit road fills the shade of the houses. Walls stop it. What shines by itself
lights its surroundings in the same way: a television the face before it, a neon sign the wall,
embers the hearth, a paper lamp the table, with the mean colour of its picture when it has one. It
is soft light without shadows; for a sharp one put a lamp there. Things that have a lamp within half
a metre light nothing themselves, since that lamp does it. There is nothing to set; `sky_shade: 0`
takes away the light from the sky and from what shines, as it takes away the shade.

### Reflections

Water, wet stone, polished floors, glass and metal mirror what stands around them, in the right
place: a lamp shows below itself in the wet street, a wall rises out of its own reflection, and the
sea far out mirrors the sky and not the red door the camera looks at, nor the lamp in the room from
whose window one sees it. The rougher a material (`roughness`), the softer the mirrored picture;
from about 0.7 on a surface shows only the colour of the light around it. There is nothing to set.

Glass lets through what stands behind it, tinted by its colour, and mirrors what stands before it.
It throws no shadow: sun, lamps and sky shine through a window as if it were open. It does not bend
the picture behind it, and a bottle throws no bright spots on the table: only the path tracer bends
light.

### Highlights

Small round things shine steadily: where a surface turns much within one pixel, its highlight gets
as much wider and dimmer. A window bar, a rivet or a strand of hair in a wide shot has a calm edge
of light, without a row of bright dots along it and without glitter from frame to frame. There is
nothing to set.

### Skin, eyes, hair, cloth and leaves

Five values of a material, all optional, show only in pictures of the film. Characters, leaves,
petals and curtains of the sets bring them along; `material.update` sets them for anything else.

| Material value      | For                         | What it does                                                                                    |
| ------------------- | --------------------------- | ----------------------------------------------------------------------------------------------- |
| `subsurface_weight` | skin 0.5, wax 0.8           | Light goes under the surface: the edge of the light is soft and reddish, thin parts (ears) glow |
| `subsurface_radius` | metres, 0.01 unless given   | How far that light goes; for leaves, how thick a crown still lets light through                 |
| `subsurface_color`  | a skin's red unless given   | How far each colour goes; with `translucency` the colour of the light that comes through        |
| `translucency`      | leaves 0.6, curtains, paper | Light from behind shines through                                                                |
| `strand_shine`      | hair, fur, silk 0.6 to 1    | Two shines across the strands, a pale and a coloured one; strands run along v of the UV map     |

`coat_weight` with `coat_roughness` (eyes, wet or lacquered things) and `sheen_weight` with
`sheen_tint` (velvet, wool, felt) are drawn in pictures of the film as well: a clear coat mirrors
the lamps as a catch light and the surroundings at its edge, cloth gets a soft bright rim.

### Drawn looks

`toon` draws light in that many steps, from 2 (light and shade) to 8. `toon_softness` 0 cuts them
hard, 1 lets them run into each other. The shade is a little cooler, highlights are single clear
spots, and the side of a figure towards a lamp gets a bright edge. Colours, textures, shadows and
the light that comes back stay.

`outline` draws ink lines around whatever stands before something farther away, in pixels of a
picture 1080 lines high, `outline_color` is their linear colour, and `outline_inner` (0 to 1) the
strength of the lines inside a shape: folds, creases, borders of materials. A drawing leaves things
out, and so do they: lines get thinner with the distance, pale in mist, and fade where they would
lie side by side, as in grass or on far roofs. Grooves narrower than a pixel get hardly any. Dark
ink only ever darkens; a bright `outline_color` works as chalk on a dark scene. Water, glass, smoke
and particles have no lines.

The presets `watercolor` and `ink` use both. Steps and lines work with every other look, too.

### Air

`shafts` (0 to 1) lets the air show the light on its way: beams through a window, between trees,
around a lamp in the fog, cut off by whatever stands in them.

- They come from the sun (of the sky, or a SUN light) and from lamps that cast shadows. Lights with
  `use_shadow: false`, and those that light only a figure, throw none.
- Mist (`world.mist_set`) makes them thicker. Without any, dust near the camera still shows them: in
  a dark room clearly, in the open hardly. Where the sun shines on all the air there is, nothing is
  added, so an open view keeps its colours.
- The air is brighter towards the light. For strong beams put the sun in front of the camera or
  beside it, behind trees or a window, and let the background be dark.
- What a light shines through ([light through a pattern](film-sets.md#light-through-a-pattern)) cuts
  its beam into shafts: leaves, blinds, the coloured glass of a church.
- 0.3 is a touch of dust in a room, 0.6 a forest in the morning, 1 a church window.

`beam` of a single light (`light.properties_set`, 0 to 1) does it for this lamp alone, whatever the
look says, and holds a spot light's beam together over some 60 m as a lens does: the lighthouse, a
torch, a car. It starts as wide as the lamp's `shadow_soft_size`. A point light gets a glow.

A large light that only fills a place would lie on still water, a polished floor or a glossy car as
a pale disc, though nobody sees the lamp: `specular_factor: 0` (`light.properties_set`) keeps it out
of the highlights. The filling lights of the sets have it.

Mist can lie on the ground: `world.mist_set` with `height` (metres in which it thins out to a third)
and `base` (the height up to which it is thick). 2 m is a meadow at dawn, 40 m a valley.

## Matching and checking

`look.match` renders both shots 160 pixels wide, compares brightness, contrast, strength of colour
and the lean of the pale surfaces, and moves `exposure`, `temperature`, `tint`, `contrast` and
`saturation` as far as that helps. `parts` limits what it may move. Two shots never show the same
things, so it stops short of forcing equal numbers, and shots that match already stay as they are.
When the light is still off by more than 5 % it warns. Use it within one scene; a day and a night
shot should differ.

`look.exposure_check` reports these findings, each with a way out: `TOO_DARK`, `TOO_BRIGHT`, `PALE`
(more than 68 % bright on average: sunshine that washes the colours out), `CRUSHED` (more than 40 %
black), `CLIPPED` (more than 6 % white), `FLAT`, `FACE_DARK`, `FACE_BRIGHT`. Faces are found by the
`head` bone of figures with a skeleton, when they are turned to the camera and not hidden.

## An example

A warm film with a cold flashback in its scene 4, whose shot 4B came out too dark:

```json
{"op": "look.apply_preset", "params": {"preset": "storybook"}}
{"op": "look.apply_preset", "params": {"preset": "faded_print", "target": "scene", "id": "4", "amount": 0.8}}
{"op": "look.exposure_check", "params": {"shots": ["4A", "4B"]}}
{"op": "look.match", "params": {"shot": "4B", "reference_shot": "4A"}}
{"op": "look.describe", "params": {"target": "shot", "id": "4B"}}
```

A morning in the forest: ground mist, beams between the trees, and a drawn look for the dream:

```json
{"op": "world.mist_set", "params": {"density": 0.02, "height": 4}}
{"op": "look.set", "params": {"target": "scene", "id": "2", "shafts": 0.6}}
{"op": "look.apply_preset", "params": {"preset": "ink", "target": "shot", "id": "2C"}}
```

A lighthouse whose lens throws its beam into the night:

```json
{
  "op": "light.properties_set",
  "params": { "object": "Lens", "energy": 2500, "spot_size": 0.12, "shadow_soft_size": 0.4, "beam": 1 }
}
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
  frames of the shot, which the shutter never leaves and between which a thing moves or stands still
  (by itself: those the shot runs over).
- `decodeRadiance(bytes)` (`io/radiance.ts`) reads `.hdr` files and `encodeRadiance` writes them;
  `decodeOpenEXR` (`io/openexr-read.ts`) and `encodeOpenEXR` (`io/openexr.ts`) do so for `.exr`, and
  `radianceFromOpenEXR` makes the one of the other; `render/panorama.ts` samples a round picture of
  either kind and finds its sun (`panoramaSun`).
- `renderSceneSoftware` draws these only when asked: `shutter`, `lensBlur` and `filmLight`. Without
  them its pictures are the same, byte for byte, as without this chapter.
- `render/film-blur.ts` spreads the light of every pixel along its way and over its disc, from back
  to front; `render/film-motion.ts` finds the ways; `render/film-shadows.ts` keeps the shadow maps;
  `render/film-sky-shade.ts` looks from every place into 20 parts of the sky, through a map of what
  stands nearest in each (`SkyShade`); `render/film-bounce.ts` has the light that comes back from
  lamps, sky and shining things, `render/film-walls.ts` the walls that stop it;
  `render/film-mirror.ts` follows mirror rays through what a reflection probe near the middle of the
  picture sees and how far away that is. None of them uses chance. What stands still while the shot
  runs (`render/movers.ts`) is kept from frame to frame, and the picture is the same without it.
- Leaves cut out of pictures (meshes with normals of their own) have ways of their own there: a
  first pass over the samples finds what is leaf and what is a hole, `SkyShade` looks once for a
  small piece of a crown, the sun's map keeps the trees apart from what moves, and light from behind
  goes on from leaf to leaf (`CROWN_REACH`). In small maps one larger card stands for several
  (`thinnedCards`).
- `render/film-shade.ts` holds what skin, coats, cloth, hair and steps of light add to the plain
  shading of the rasterizer, `render/film-ink.ts` lays the lines over the samples of a picture
  (`drawInk`), `render/film-air.ts` follows rays through the air (`addBeams`) and knows the mist on
  the ground. The options are `toon`, `ink` and `beams`, with `filmLight` only.
- `shotEffort(doc, shotId, look)` is the `effort` that `look.describe` gives for a shot: what makes
  its frames slow, and which settings have no effect.
- `renderShotLight(entry, shot, sceneFrame, options)` draws the light of a shot's picture in numbers
  of 16 bits (`KeptLight`, with `keep` also distances and things), and `finishShotLight` lays the
  look of the shot over it: together they are `renderShotPicture`. `lightToBytes` and
  `lightFromBytes` write and read it.
- `finishFilm(film, width, height, look, options)` finishes a scene-linear picture. `planFinish`
  gives the numbers and tables of each step for drawing on a graphics card.
- `gradePicture(image, look, amount, filmFrame, { lut })` lays a look over a finished picture in
  place, as adjustment strips do. Its light part works on light worked out from the display values,
  so what was burnt out stays white. `lookLut(doc, look)` gives the table a look names in `lut`.
- `mixLooks(a, b, t)` is the look between two looks.
- `look/corrections.ts` has the corrections: `cleanCorrection`, `stackCorrections` (film, scene and
  shot), `correctLight(film, light, placed, seen)`, which changes a film in place, and
  `correctionMask`, which says where one of them is.
  `placeCorrections(doc, look, shot, frame, aspect)` (`film/correction-place.ts`) turns those of a
  look into what they are in one picture: names of objects, and areas at the place of what they
  follow. That goes into the key of the picture.

## Limits and cost

- The viewport, desk pictures and the path tracer show none of the film's values of materials and no
  steps, lines or beams; ground mist (`mist_height`) shows in pictures of the film and the desk.
- OpenEXR files are read if they have one part in scan lines, unpacked or packed with RLE, ZIP, PIZ
  or PXR24, as libraries offer them; tiles, several parts, deep pixels and the packings B44 and DWA
  are refused in words. Of the layers in a file `R`, `G` and `B` or those of `Combined` are taken. A
  picture has one sun at most; other strong lamps in it light softly. It lies infinitely far away:
  nothing in it can be walked up to, and the ground of the scene is not the ground of the picture.
- Beams are followed through every sixth pixel (every fourth in `high`) and stay soft; a bar thinner
  than some 3 cm at a few metres throws no shadow into them. They are not seen in mirrors.
- Drawn pictures are more restless in motion: with a slowly moving camera in a paved street, the
  look `ink` changed about twice as much from frame to frame as the neutral look. Fine lines and
  hard steps crawl where edges are close together.
- See-through things that shine by themselves (a painted beam, a glow with an opacity under 0.35)
  get no light from lamps.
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
- Light that comes back does so once; the rest is estimated. Close to a bright wall, within a hand
  or two, it is weaker than in life. Walls are known in steps of 13 cm up to 8 m around the camera
  and of 60 cm up to 40 m: a seam of light can show where a thin tent meets the ground, and people
  and other moving things do not stop it.
- The sky is looked at in 20 directions. Measured against the path tracer, the floor under a table
  in the open gets 38 % of the light beside it instead of 53 %, and in a dim room with one small
  window what faces the window is a quarter too dark and what faces away from it two to three times
  too light.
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

Frames of a short film with characters, sets and lamps at `standard`, 1280 × 720, the least of four
measurements each, on a machine that was fully busy with other work:

| Frame                                   | Neutral look | `shafts` | `outline` | `toon` |
| --------------------------------------- | ------------ | -------- | --------- | ------ |
| Lighthouse on its island, night         | 5.5          | 5.0      | 4.3       | 4.7    |
| Its lamp from near, with a painted beam | 4.8          | 4.3      | 4.1       | 4.3    |
| Lamp room, a person before the lens     | 6.0          | 6.3      | 6.3       | 6.9    |
| Face in profile, a lantern, wide panes  | 6.5          | 6.3      | 6.3       | 6.9    |

The noise is as large as the differences, so the table says only that none of the three is a large
part of a frame. The most seen in any measurement was about a fifth for beams and a sixth for lines
or steps of light. The shadow maps of lamps are kept from frame to frame as long as neither the lamp
nor anything it shines on moves; grass in the wind and waves have them drawn again. `look.describe`
says for a shot what makes it slow.
