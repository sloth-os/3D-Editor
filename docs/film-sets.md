# Sets and light

Places built and dressed in one step, rigs of lights for a subject or a place, and times of day.
Code: `packages/core/src/sets`; operators: `set.*` and `light_rig.*`.

Part of [making an animated film](film.md).

## What a set is

A set is a place that can be filmed from many angles: a forest, a street, a room. `set.create` plans
it from a kind, a few parameters and a seed, and builds it. The same kind, parameters and seed
always give the same set.

- **A collection.** All objects of a set lie in its collection, sorted into sub-collections: ground,
  structures, dressing, scatter, backdrop. The collection is listed in `film.sets`, so that a shot
  shows only the sets its script scene plays in.
- **A root.** The objects hang from one empty at the set's middle: moving it moves the set. It keeps
  what the set was made from, the names of its places and the material of each colour.
- **Sides.** The audience stands at −Y and looks towards +Y. What the place is about (the cabin, the
  windmill, the end of the street) stands at the back, and a path leads there. Around the set, the
  ground goes on to the horizon with rows of trees or hills in layers of depth.
- **Marks and camera spots.** A mark is a free place on the ground where somebody can stand (`door`,
  `clearing`, `bench`), with the direction they face there. A camera spot is a place with a good
  view: wide, medium, low, reverse. Nothing stands on a mark, on a path, or between a camera spot
  and what it looks at.
- **Colours.** Every material of a set belongs to a token (`bark`, `roof`, `door`). A palette gives
  each token its colour, so a set has few colours and they go together.

Trees and stones near the marks, houses, furniture and other single things are objects that can be
moved. Masses (far trees, grass, flowers, pebbles) are instances: one mesh, drawn many times.

## Making a set

`set.create {kind: "MEADOW", variant: "WINDMILL", seed: 4, scene: "2"}` plans and builds one, enters
its collection in `film.sets` and makes it the set of script scene 2: the shots of that scene see it
and no other set. It is one step for undo.

| Parameter    | Values                                                        | Default                                           | Meaning                                                                       |
| ------------ | ------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------- |
| `kind`       | see [below](#kinds-of-sets)                                   | (needed)                                          | What place it is                                                              |
| `variant`    | of the kind                                                   | its first                                         | Which version of the kind                                                     |
| `seed`       | 0 … 1000000                                                   | 1                                                 | Another seed, another place of the same sort                                  |
| `size`       | metres, within the kind's limits                              | the kind's                                        | Width of the playing area                                                     |
| `season`     | `SPRING`, `SUMMER`, `AUTUMN`, `WINTER`                        | `SUMMER`, or the variant's                        | What grows, its colours, snow                                                 |
| `density`    | 0 … 2                                                         | 1                                                 | How much grows, lies and stands about                                         |
| `age`        | 0 … 1                                                         | the kind's                                        | New and tidy, or old, worn, overgrown                                         |
| `light`      | `DAY`, `GOLDEN`, `DAWN`, `DUSK`, `NIGHT`, `OVERCAST`, `STORM` | what the heading of `scene` says, else the kind's | The hour or the weather                                                       |
| `mist`       | 0 … 1                                                         | the kind's                                        | Clear air to thick fog                                                        |
| `palette`    | see [colours](#colours)                                       | `NATURAL`                                         | How the colours are graded together                                           |
| `colors`     | 1 to 8 colours `#rrggbb`                                      | none                                              | Key colours every colour is drawn towards, in place of `palette`              |
| `params`     | an object                                                     | the variant's                                     | The kind's own parameters by name                                             |
| `name`       | text                                                          | the kind's name                                   | Name of the set, its collection and its root                                  |
| `location`   | x, y, z                                                       | 0, 0, 0                                           | Where its middle lies                                                         |
| `rotation_z` | radians                                                       | 0                                                 | Turns the set; its sun turns with it                                          |
| `wind`       | 0 … 1                                                         | 0.3; 0.9 in a storm                               | How strongly grass, flowers and leaves sway                                   |
| `leaves`     | `PICTURES`, `STROKES`                                         | `PICTURES`; in a drawn look `STROKES`             | How trees, bushes, ivy and ferns are made: see [leaves](#leaves)              |
| `cameras`    | true, false                                                   | true                                              | Makes a camera at every camera spot                                           |
| `scene`      | number of a script scene                                      | none                                              | The scene that plays in it                                                    |
| `world`      | `AUTO`, `PROJECT`, `SCENE`, `NONE`                            | `AUTO`                                            | Who gets its sky, sun and mist: the scene when one is named, else the project |

It returns the ids of the collection and the root, how many objects, faces and instances the set
has, its marks `{name, at, yaw, radius, note}` and its camera spots
`{name, at, look, lens, shot, note, camera}`. A mark in a boat or on another thing that moves names
that object as `on`: parent who stands there to it. `waters` lists open water as
`{object, name, level}`, so that a [moving sea](film-effects.md) can take its place. When the
project has no camera yet, the first one of the set becomes the scene's camera. A wrong name is
refused with the names that exist, and nothing changes.

Parts of a larger thing that a script speaks of have a name of their own: an empty shown as a sphere
round them. The lighthouse island has one, `Lamp`: "Close on the dark lamp" shows the top of the
tower, and who looks up at the lamp looks there.

Sets may lie on top of each other at the origin when each belongs to a scene: a shot sees only its
own. Without scenes, put them apart with `location`.

With `scene`, the script lights the place: `EXT. LIGHTHOUSE ISLAND - STORM NIGHT` is a storm,
`INT. KITCHEN - EVENING` has its lamps lit and dusk in the window. `light` says it otherwise. A
place that is seen at several hours is made once: its other scenes play in the same set
(`film.scene {number: "4", set: "Harbour"}`) and get
[hours of their own](#one-set-at-several-hours).

## Changing a set

A set keeps what it was planned from. The operators below plan it again with something changed and
write only what differs: objects keep their ids, pieces somebody moved stay where they are (`kept`
names them), pieces somebody deleted stay away (`left_out`), colours and lamps somebody changed stay
changed. Each is one step for undo.

### Another version of the same place

`set.update {set: "Meadow", season: "AUTUMN"}` changes what is named and leaves the rest. Another
`seed` is a variation, another `palette` another style.

| Parameter                                  | Values             | Default     | Meaning                                                                    |
| ------------------------------------------ | ------------------ | ----------- | -------------------------------------------------------------------------- |
| `set`                                      | id or name         | (needed)    | The set                                                                    |
| `seed`                                     | 0 … 1000000        | as it is    | Another seed: a variation of the same place                                |
| `variant`                                  | of the kind        | as it is    | Another variant; its defaults come with it                                 |
| `size`, `season`, `density`, `age`, `mist` | as in `set.create` | as they are | What all kinds take                                                        |
| `palette`, `colors`                        | as in `set.create` | as they are | Another style                                                              |
| `leaves`                                   | as in `set.create` | as they are | How its plants are made                                                    |
| `params`                                   | an object          | {}          | The kind's own parameters that change                                      |
| `wind`                                     | 0 … 1              | as it is    | How strongly plants sway                                                   |
| `wind_yaw`                                 | radians            | as it is    | Where the wind blows to, from +X towards +Y                                |
| `reset`                                    | true, false        | false       | Puts pieces back that somebody moved and brings back what somebody deleted |
| `world`                                    | true, false        | true        | Also gives the scenes that play in it (else the project) its new sky       |

### Dressing in layers

`set.dress {set: "Forest", theme: "MUSHROOMS", spot: "clearing", radius: 4}` strews things over a
place, along a line or on top of something. They keep off paths, marks, camera views and each other.
Every run is a layer with a name: the same name lays it anew, `remove` takes it away, and
`set.update` lays it again on the changed ground.

| Parameter         | Values                          | Default                 | Meaning                                                                                        |
| ----------------- | ------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| `set`             | id or name                      | (needed)                | The set                                                                                        |
| `theme`           | see below                       | one of the two          | What is strewn                                                                                 |
| `model`, `params` | a prop and its parameters       | one of the two          | In place of a theme: one prop of the catalogue                                                 |
| `things`          | names, up to 20                 |                         | In place of a theme: several things in turn, the film's own objects and collections among them |
| `words`           | text                            |                         | In place of a theme: how the place looks (below)                                               |
| `order`           | 0 … 1                           | 0.5                     | What people leave behind: 1 everything in its place, 0 as it fell                              |
| `layer`           | text                            | the theme's name        | Name of the layer                                                                              |
| `remove`          | true, false                     | false                   | Takes the layer away                                                                           |
| `where`           | `GROUND`, `ALONG`, `ON`, `ROOM` | by the other parameters | Over a place; beside a path or a line; on top of an object; `ROOM`: as people leave things     |
| `spot`, `at`      | name of a mark; x, y            | the whole playing area  | `GROUND`: about this place                                                                     |
| `radius`          | 0.3 … 100                       | 3                       | `GROUND`: how far about it (m)                                                                 |
| `way`, `points`   | key of a path; 2 to 64 points   | the first path          | `ALONG`: which line                                                                            |
| `offset`          | -30 … 30                        | beside the path         | `ALONG`: how far to the left of the line (m)                                                   |
| `object`          | id, key or name                 | (needed for `ON`)       | `ON`: the table, shelf or wall                                                                 |
| `spacing`         | 0.1 … 30                        | the theme's             | Distance between two things (m)                                                                |
| `density`         | 0 … 2                           | 1                       | How much of it                                                                                 |
| `max_slope`       | 0 … 5                           | 0.7                     | Steepest ground it lies on (rise over run)                                                     |
| `heights`         | lowest, highest                 | all                     | Heights it lies on (m, in the set)                                                             |
| `clear`           | 0 … 20                          | 0.2                     | Free distance to paths and roads (m)                                                           |
| `size`            | 0.2 … 5                         | 1                       | Size of the things                                                                             |
| `seed`            | 0 … 1000000                     | 1                       | Another arrangement                                                                            |
| `scene`           | a number, or several            | always                  | Scenes the layer is there in alone: the lanterns of a feast                                    |

| Theme        | What it is                                                                             | Where                   |
| ------------ | -------------------------------------------------------------------------------------- | ----------------------- |
| `FLOWERS`    | daisies, bells and poppies in patches                                                  | `GROUND`, `ALONG`       |
| `TALL_GRASS` | grass that reaches to the hips                                                         | `GROUND`, `ALONG`       |
| `LEAVES`     | fallen leaves, thicker in hollows and along walls                                      | `GROUND`, `ALONG`       |
| `STONES`     | stones of all sizes                                                                    | `GROUND`, `ALONG`       |
| `BUSHES`     | bushes and ferns                                                                       | `GROUND`, `ALONG`       |
| `TREES`      | broad trees and birches                                                                | `GROUND`, `ALONG`       |
| `PINES`      | firs and pines                                                                         | `GROUND`, `ALONG`       |
| `MUSHROOMS`  | mushrooms in rings and groups                                                          | `GROUND`, `ALONG`       |
| `CARGO`      | crates, barrels and sacks                                                              | `GROUND`, `ALONG`       |
| `TOYS`       | blocks, a teddy bear, a drum of pencils, cushions on the floor                         | `GROUND`, `ON`          |
| `TEA`        | a teapot, cups, bread and a vase on a table                                            | `ON`                    |
| `DESK`       | books, papers, pencils, a globe, an open book on a table                               | `ON`                    |
| `CANDLES`    | candles and lanterns                                                                   | `ON`, `GROUND`, `ALONG` |
| `FENCE`      | a wooden fence                                                                         | `ALONG`                 |
| `HEDGE`      | a clipped hedge                                                                        | `ALONG`                 |
| `IVY`        | ivy that climbs a wall: the line runs along the face of the wall, which is on its left | `ALONG`                 |
| `WALL`       | a low wall of field stones                                                             | `ALONG`                 |
| `LAMPS`      | street lamps                                                                           | `ALONG`                 |
| `BENCHES`    | benches and tubs of flowers                                                            | `ALONG`                 |

#### As people live there

These themes go over a whole place at once: on its tables and cupboards, on chairs and beds, beside
the door, along the walls and on the floor. `ROOM` is where they go unless `object` names one table
or `spot` and `at` one place.

| Theme     | What it is                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------- |
| `MEAL`    | a table laid before a meal: a place for every chair, glasses, bread, a pot                     |
| `DISHES`  | after a meal: eaten plates in the place of the laid ones, glasses, crumbs, a stack by the sink |
| `PAPERS`  | papers in piles, over the edge of the desk, on the floor, crumpled                             |
| `LAUNDRY` | a basket, folded clothes on the bed, then a trail of shirts and socks                          |
| `CABLES`  | a coil, a strip of sockets, lines across the floor                                             |
| `SHOES`   | shoes and boots by the door, in a row or kicked off                                            |
| `TOOLS`   | tools on the bench and on the floor, nails                                                     |
| `BOOKS`   | books in piles along the walls and on every table, one face down                               |
| `CHILD`   | a child's floor: blocks, a teddy bear, cars, crayons and drawings                              |
| `PARTY`   | a cake, gifts, paper cups, balloons; then hats and confetti on the floor                       |
| `MOVING`  | packed boxes along the walls, open ones between                                                |
| `NEGLECT` | sheets over the furniture (what stood on it is packed away), empty bottles, old papers         |

`density` says how much there is and `order` how it lies. In perfect order things stand straight on
tables and there is next to nothing on the floor. With less of it stacks lean, glasses lie, cups
stand at the edge, papers bend over it, and chairs are pushed back; below 0.3 one or two lie on the
floor. A chair that is a place of the staging (`seat_chair`) stays where it is.

Each thing lies on something level that carries all of it, and in nobody's room: no cup in the air,
none half in the wood. Marks stay free of all that is higher than a sheet of paper, and so does the
sight of the camera spots.

`words` reads how a place looks and lays a layer for each thing it names, in the amount and the
order said: `set.dress {words: "dirty dishes everywhere, a few shoes by the door"}`. Where a text
only says that it is a mess, or that it is after the argument, what lies about suits the room:
dishes and papers in a kitchen, clothes, shoes and books in a bedroom, tools and cables in a
workshop. `set.create` with `scene` reads the heading and the first paragraph of the scene the same
way for rooms, and returns what it took as `dressed`; `words: false` leaves the room as it is
planned. It knows English words; in other languages give `theme`.

Example, one kitchen in three scenes: made for scene 1 with its laid table, lived in from scene 2
on, and after the argument in scene 7.

1. `set.create {kind: "INTERIOR", variant: "KITCHEN", scene: "1"}`
2. `set.dress {set: "Kitchen", theme: "DISHES", order: 0.6, scene: ["2", "3"], layer: "lived_in"}`
3. `set.dress {set: "Kitchen", theme: "DISHES", order: 0, scene: "7", layer: "argument"}`

The things themselves are the props `clutter` (42 kinds, each from neat to messy) and `dust_sheet`;
`set.prop` puts one where it is wanted.

It returns `placed`, how many things there are, and `things`, the single objects among them with
their ids.

### Strewing by hand

`set.strew {set: "Forest", kind: "LEAVES", points: [[1, 2, 0], [1.2, 2.1, 0]]}` puts a copy exactly
on each point. It is what the brush of the Sets panel does
([film-interface.md](film-interface.md#strewing-by-hand)); to cover a place or a path without
choosing points, `set.dress` is shorter.

| Parameter        | Values                        | Default        | Meaning                                                                                      |
| ---------------- | ----------------------------- | -------------- | -------------------------------------------------------------------------------------------- |
| `set`            | id or name                    | (needed)       | The set                                                                                      |
| `kind`           | see below                     | one of the two | What is strewn: a few models that go together                                                |
| `things`         | names, up to 20               | one of the two | In its place: objects and collections of the film, props of the catalogue, in turn           |
| `points`         | 1 to 3000                     | (needed)       | Where, in the scene: x, y, z on a surface, and the direction it faces after them where known |
| `stand`          | `UPRIGHT`, `SURFACE`, `LYING` | the kind's     | Straight up, turned with the surface, or on its side                                         |
| `size`           | smallest, largest (0.05 … 20) | the kind's     | 1 is as it was modelled; for `things` 0.85 to 1.15                                           |
| `turn_deg`       | from, to (-360 … 360)         | -180, 180      | Turn about its upright                                                                       |
| `seed`           | 0 … 1000000                   | 1              | Other sizes and turns                                                                        |
| `layer`          | text                          | `strewn`       | The layer they go into, after those it has                                                   |
| `erase`,`radius` | true, false; 0.005 … 100      | false, 0.25    | Takes away what was strewn so near to the points (m), in every strewn layer or the one named |

| Kind           | What it is                                  | Stands    | The brush: a square metre |
| -------------- | ------------------------------------------- | --------- | ------------------------- |
| `LEAVES`       | fallen leaves, one at a time                | `SURFACE` | 30                        |
| `LEAVES_THICK` | leaves in drifts                            | `SURFACE` | 9                         |
| `FLOWERS`      | daisies, bells, poppies and spikes in tufts | `UPRIGHT` | 5                         |
| `GRASS`        | tufts of grass                              | `UPRIGHT` | 7                         |
| `STONES`       | small stones                                | `SURFACE` | 8                         |
| `MUSHROOMS`    | mushrooms in twos                           | `UPRIGHT` | 3                         |
| `TWIGS`        | twigs                                       | `SURFACE` | 4                         |
| `SHELLS`       | starfish, conches, clams                    | `SURFACE` | 3                         |
| `PAPERS`       | sheets of paper and crumpled ones           | `SURFACE` | 5                         |
| `CONFETTI`     | confetti                                    | `SURFACE` | 6                         |
| `CRUMBS`       | crumbs                                      | `SURFACE` | 10                        |

The copies are instances of one mesh for each model: three hundred leaves are four scatters, not
three hundred objects. They are a layer of the set like those of `set.dress`: it can be listed in
the `dressing` of an hour, `set.dress {layer: "strewn", remove: true}` takes it away as a whole, and
`set.update` lays it again. What was strewn on the ground then lies on the ground as it has become;
what was strewn on a table follows the table's height, and falls to the floor when the table is
gone. On walls and ceilings it stays where it was put.

It returns `strewn` (this time), `copies` (in the layer), the `layers` and the faces of the set.

### The film's own models in the place of others

`set.swap {what: "street_lamp", by: "Our Lamp", film: true}` puts a lamp that was modelled here in
the place of every street lamp of the film: in the sets there are, at every hour, and in those still
to be made. Each piece keeps its place, its key and its name, so that scripts, marks and cameras
find it as before. All copies share one mesh: fourteen lamps cost one.

What the catalogue knows about a model is looked for in the own one:

- **Foot and front.** It stands on the same place, as high as what stood there, its front where the
  old one's was. What hangs on a wall or from a ceiling goes on hanging there, and what stands at a
  wall keeps its back to it.
- **Light.** The lamp of the set burns on, where the own model has a lamp of its own, else in the
  middle of what glows there. What glows is dark by day where the catalogue's lamp was.
- **Hinge.** A door fills its frame and turns about its left edge: `action.door` opens it.
- **Seat.** Who sat on the old one sits at the height of the broadest level of the new one. `seat`
  says another.
- **What stands on it** goes to its own top, and the layers of `set.dress` that lay on it too.

| Parameter     | Values                            | Default       | Meaning                                                                                                      |
| ------------- | --------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------ |
| `what`        | text, or several                  | (needed)      | A model (`bench`), one choice of it (`lamp/FLOOR`, `tableware/CUP`), or pieces of a set (`door`, `key:sofa`) |
| `params`      | an object                         | {}            | Only those of the model with these parameters                                                                |
| `by`          | id or name                        | (needed)      | An object with all that hangs from it, or a collection                                                       |
| `set`, `film` | id or name; true, false           | one of them   | Where: one set, or all of them                                                                               |
| `fit`         | `HEIGHT`, `WIDTH`, `BOX`, `AS_IS` | `HEIGHT`      | As high as what stood there, as wide, both, or as it is modelled. Doors: `BOX`                               |
| `size`        | 0.01 … 100                        | 1             | That much larger than `fit` makes it                                                                         |
| `place`       | `AUTO`, `MIDDLE`, `BACK`, `FRONT` | `AUTO`        | Which side of it stays where that of the old one was                                                         |
| `front`       | `-Y`, `+X`, `+Y`, `-X`            | `-Y`          | Where its front looks as it is modelled                                                                      |
| `turn_deg`    | -360 … 360                        | 0             | Turned from where the old one looked                                                                         |
| `seat`        | 0.05 … 5                          | found         | Height of its seat as modelled (m)                                                                           |
| `light_at`    | x, y, z                           | found         | Where its light is, from the middle of its foot (m, as modelled)                                             |
| `keep_light`  | true, false                       | true          | false: the light goes with the old lamp                                                                      |
| `keep_source` | true, false                       | false         | What was taken stays visible where it stands                                                                 |
| `name`        | text                              | its name here | What the own model is called                                                                                 |
| `remove`      | true, false                       | false         | Brings the catalogue's back; in a set, also where the film says otherwise                                    |
| `renew`       | true, false                       | false         | Takes models that were changed again, in every set that shows them                                           |

What is said of a set goes before what is said of the film, and a single piece before its model. It
returns the `models` with their size and light, for each set how many `pieces` there are and the
smallest and largest size they are `shown_at`, what is `hidden`, and `warnings`: a model that
reaches into its neighbour, or that was not made in metres. `set.describe` tells what is swapped.

The sets show a likeness of the model, taken with its modifiers as one mesh and kept as a hidden
object in the collection `Own Models`. After a change to the model, `set.swap {renew: true}` takes
it again (`film.check` says `own_model_outdated`); `set.update` does so by itself. A thing of the
[library](library.md) is brought in first (`library_add`) and then named in `by`; a set that goes
into another project takes its own models along.

### Paths, streams and hills

`set.ground {set: "Meadow", kind: "PATH", points: [[-12, -8], [-2, 1], [6, 9]]}` shapes the ground
of an outdoor set. What stands there is lifted with the ground, marks and cameras too; grass and
small things in the way of a path go. A big thing in the way is named in a warning.

The land knows what covers it: rock on what is steep, sand at the water, earth on a path. Each has a
material of its own in the colour of the ground, so that a [texture](film-textures.md) and a
[footstep](film-sound.md) fit the place.

| Parameter | Values                                    | Default                    | Meaning                                                                  |
| --------- | ----------------------------------------- | -------------------------- | ------------------------------------------------------------------------ |
| `set`     | id or name                                | (needed)                   | The set                                                                  |
| `kind`    | `PATH`, `ROAD`, `STREAM`, `HILL`, `LEVEL` | (needed)                   | Worn ground, a bed with water, a rise (below 0: a hollow), an even place |
| `points`  | 1 to 64 points                            | (needed)                   | The line of a way, or the middle of a hill or an even place              |
| `spot`    | name of a mark                            | none                       | In place of `points`: about this mark                                    |
| `width`   | 0.4 … 80                                  | 1.4, 3.6, 2, 10, 6 by kind | Width of the way or diameter of the place (m)                            |
| `height`  | -12 … 20                                  | 0, 0, 0.7, 1.5, 0 by kind  | Height over the middle, or depth of the stream (m)                       |
| `name`    | text                                      | the kind                   | The same name does the work anew                                         |
| `remove`  | true, false                               | false                      | Undoes the work of that name                                             |

### Hours and weather

`set.sky {set: "Harbour", light: "NIGHT", moon: true}` gives a set that stands another sky. Lamps
and windows burn when it is dark, and the scenes that play in the set get its sun, colours and mist.

| Parameter         | Values                                                        | Default                               | Meaning                                                             |
| ----------------- | ------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------- |
| `set`             | id or name                                                    | (needed)                              | The set                                                             |
| `light`           | `DAY`, `GOLDEN`, `DAWN`, `DUSK`, `NIGHT`, `OVERCAST`, `STORM` | `DAY`                                 | The hour or the weather                                             |
| `sun_azimuth`     | -360 … 360                                                    | to the right; the moon behind the set | Where sun or moon stand: 0 in front, 90 right, 180 behind (degrees) |
| `sun_elevation`   | 1 … 89                                                        | by `light`                            | How high it stands (degrees)                                        |
| `mist`            | 0 … 1                                                         | 0.1                                   | Clear air to thick fog                                              |
| `clouds`          | 0 … 1                                                         | 0.4                                   | How many clouds                                                     |
| `cloud_kind`      | `FAIR`, `TOWERS`, `BANKS`, `HIGH`, `OVERCAST`, `STORM`        | by `light` and the seed               | Which kind of clouds                                                |
| `stars`, `aurora` | 0 … 1                                                         | some at night, 0                      | Stars and northern lights                                           |
| `moon`            | true, false                                                   | at night                              | A moon in the sky                                                   |
| `wind`            | 0 … 1                                                         | as it is; 0.9 in a storm              | How strongly plants sway                                            |
| `world`           | true, false                                                   | true                                  | Gives the scenes that play in the set (else the project) its sky    |
| `remove`          | true, false                                                   | false                                 | Back to the sky the set was planned with                            |

The clouds belong to the sky itself ([Clouds](film-look.md#clouds)): the light of the hour falls on
them, they drift with the wind, and the sea mirrors them. `cloud_kind` chooses which: small white
heaps, high towers, long banks, thin streaks, a grey lid or a storm; left out, the hour and the seed
of the set do. `OVERCAST` and `STORM` close the sky before the sun, and `clouds: 0` leaves it bare.
Clouds throw no shadows, and neither do stars, moon and northern lights (`visible_shadow` off, see
[Shadows](film-look.md#shadows)), which stand behind them.

A sun below 16° is drawn 2.4° large, as it feels near the horizon. "She looks at the sun" shows it
over the land from where she stands; in a wood or a street something may stand before it. The
mountains of a snowfield have a saddle there, so that morning and evening light reach the snow.

Kinds with a parameter `light` can be made with it at once. Caves, the sea floor, space and the
stage bring their own light: `set.sky` refuses them and names the parameters that change it.

### Wind

Grass, flowers, ferns, reeds, bushes, kelp and the leaves of trees lean and sway. How far a plant
leans follows from its place and the time alone, so any frame can be drawn by itself. The set's root
carries the strength; `set.update {set, wind: 0}` holds everything still.

Trees with [leaves of pictures](#leaves) that stand by themselves move at three speeds: the crown
leans with the gusts, the boughs rise and sink, the leaves flutter. In a light air (0.3) that is a
centimetre or two, in a storm a hand's breadth. It is seen in film pictures; the viewport shows
these trees still, and their shadows on the ground do not stir.

### The open sea

`COAST` with the variant `OPEN_SEA` is a fishing boat alone on the water, the lighthouse island
small behind it. Its marks `helm`, `boat_bench` and `bow` and the cameras aboard belong to the boat.
`fx.ocean_add {kind: "ROUGH", set, floats: ["Fishing Boat"]}` puts it on a
[moving sea](film-effects.md#moving-water): boat, people and cameras aboard ride the waves together.

### Lamps go with their pieces

The light of a hand lamp, a street lamp, a lantern on a boat or a campfire hangs from the piece it
burns in, as its child. It goes along when somebody takes the lamp in the hand, when the boat rolls
on the waves and when the piece is moved by hand. Light that belongs to no single piece (a window, a
shop, the great lamp of the tower) hangs from the set.

### Parts with a name

Some parts of large pieces have a name of their own, so that people can look at them and cameras
find them: the lamp of the lighthouse, `Church Clock`, `Cabin Window`, `Cabin Door`,
`Cottage Window`, `Cottage Door`. The planet over a place in space is called `Earth`, `Moon` or
`Planet`, by its kind.

## Reading a set

`set.describe` without parameters gives a line for every set: ids, name, kind, variant, seed, the
scenes that play in it, the names of its marks and camera spots. It also lists the collections of
`film.sets` that somebody built by hand.

| Parameter | Values                                    | Default  | Meaning                                                                                               |
| --------- | ----------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `set`     | id of its collection or root, or its name | all sets | Everything about one set: parameters, colours by token, marks and camera spots where the set lies now |
| `objects` | true, false                               | false    | Also its single objects: id, key, name, layer, place                                                  |

## Filming in a set

Everything a shot shows of its sets is solid for cameras and people: for the solver of the desk and
of `film.shots_from_script`, for `film.stage`, and for the checks (`camera_inside`,
`subject_blocked`, `stands_inside`, `off_ground`). It holds for every collection in `film.sets`,
built by `set.create` or by hand.

- **In the way** are meshes, and instances of things at least 0.9 m high: trees and bushes, not
  grass and pebbles. Glass and other surfaces one sees through are not in the way.
- **Trimmed for the lens.** What a set scatters is left out of a shot where it stands before a face,
  up to 2.5 m high: reeds and bushes hide nobody
  ([plants before the lens](film-editing.md#plants-before-the-lens)).
- **Ground.** The ground, the floor and the paths of a set carry feet, on slopes too. A camera stays
  at least 0.25 m above them, and above water.
- **Walls from behind.** The walls of a room are seen from inside only. A camera may stand behind
  one and look in; then it is turned, or brought nearer, until its picture shows nothing but the
  room.
- **Marks and camera spots.** `film.stage` puts people at the marks and at the things of a set,
  which it knows by their names; shots that establish a place are taken from its camera spots
  ([who stands where](film-editing.md#who-stands-where)). A room has a mark `door` for who comes in.
- **Only in its own shots.** A set is there at the frames of the shots that show it. Sets that lie
  on top of each other at the origin do not disturb each other, and at frames no shot covers, all of
  them are there. To work on one alone, go to a frame of a shot that shows it.

## One set at several hours

A film comes back to its places: the same island in the storm, at night and at dawn. It needs one
set for them.

`set.time_of_day {time: "NIGHT", id: "3"}` gives film scene 3 an hour of its own. Sun, sky, mist and
the look of the scene change; when it is dark lamps burn, windows are lit, stars and a moon stand in
the sky, and a lighthouse burns. The set stays as it is, and so do the other scenes that play in it.
`set.time_of_day {time: "SCRIPT"}` gives every scene the hour its heading names
(`EXT. ISLAND - NIGHT`), where that is not the hour of its set; `light_rig.auto` does this first by
itself.

| Time          | What it is                                                                     |
| ------------- | ------------------------------------------------------------------------------ |
| `DAWN`        | Before and with the first sun: pink low, blue above, mist, no hard shadow      |
| `SUNRISE`     | The first sun over the horizon: long shadows, gold against a cool sky          |
| `MORNING`     | Clear and fresh: a sun at a third of its height, light still cool in the shade |
| `NOON`        | High, white sun, short hard shadows, deep blue sky                             |
| `AFTERNOON`   | The warm, slanting light of the day                                            |
| `GOLDEN_HOUR` | Low golden sun: everything glows and throws long shadows                       |
| `SUNSET`      | The sun on the horizon, orange and red, the land already in the shade          |
| `DUSK`        | After sunset: a last glow, the first lamps and windows                         |
| `BLUE_HOUR`   | The sun is gone, the sky a deep even blue, every lamp a jewel                  |
| `NIGHT`       | A blue night with stars and a moon: dark, but everything can be read           |
| `FULL_MOON`   | Bright moonlight with clear shadows, silver edges                              |
| `OVERCAST`    | An even grey sky, hardly a shadow, quiet colours                               |
| `STORM`       | Dark, driving clouds, a cold light without a direction, lamps on               |
| `FOG`         | Thick, bright fog: what is near stands out, the rest dissolves                 |
| `SNOW_LIGHT`  | A white sky over snow: bright from above and below, bluish shade               |

| Parameter       | Values                                 | Default | Meaning                                                                                                                                                                        |
| --------------- | -------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `time`          | see above, `SCRIPT`                    |         | The hour or weather; light_rig.describe tells what each is. SCRIPT gives scenes the hour of their headings, wherever that is not the hour of their set. Needed unless `remove` |
| `target`        | `project`, `scene`, `shot`             |         | What gets it; default: what `id` names, else the project with its sets                                                                                                         |
| `id`            | one or a list                          |         | Number of a scene, name or id of a shot, or a list of them                                                                                                                     |
| `set`           | text                                   |         | The set (collection id or name); default: that of the scene, for a project all its sets                                                                                        |
| `sun_azimuth`   | -360 … 360                             |         | Where sun or moon stand in the set (degrees): 0 in front of it, 90 to its right, 180 behind it                                                                                 |
| `sun_elevation` | 1 … 89                                 |         | How high it stands (degrees)                                                                                                                                                   |
| `mist`          | 0 … 1                                  |         | Mist besides that of the hour: 0 none … 1 thick                                                                                                                                |
| `brightness`    | 0.1 … 5                                |         | Factor of the light of sun and sky                                                                                                                                             |
| `season`        | `SPRING`, `SUMMER`, `AUTUMN`, `WINTER` |         | Scenes and shots: the season there ([another season, another year](#another-season-another-year))                                                                              |
| `age`           | 0 … 1                                  |         | Scenes and shots: 0 new and tidy, 1 old and overgrown                                                                                                                          |
| `density`       | 0 … 2                                  |         | Scenes and shots: how much grows, lies and stands about there                                                                                                                  |
| `dressing`      | true, false, names                     |         | Scenes and shots: the layers of `set.dress` that are there; true all, false none                                                                                               |
| `params`        | an object                              |         | Scenes and shots: parameters of the set’s kind that differ then, such as calmer waves                                                                                          |
| `remove`        | true, false                            | false   | Take the hour of a scene or shot away: it plays at that of its set                                                                                                             |

- **A project** gets the hour for good: its sets are planned anew for it. The look stays as it is.
- **A scene or a shot** keeps what differs in its record: `world`, `lights`, `objects` (pieces that
  look different then, such as a house with lit windows) and `materials`. Scenes with the same hour
  share these pieces. They are hidden in the project and shown by the scenes that need them.
- **It goes on fitting.** When the set changes, the hour is laid again. A lamp or colour of the
  scene that somebody has set by hand is kept. With `remove` the scene plays at the hour of its set,
  and what no scene needs any more is deleted.
- **The wind** is that of the set at every hour; `set.update {wind}` changes it.

### Another season, another year

`set.time_of_day {season: "WINTER", id: "4"}` lets one scene play in the winter of the same place:
trees are bare, snow lies on roofs and walls, flowers are gone. `age` and `density` make it the
place of years ago or of years to come, `dressing` takes layers of `set.dress` away there. With a
`time` they come together; without one the scene keeps the hour it has. An hour that is given later
leaves the season as it is, and `remove` takes both away.

What the seasons have in common stands there once. The scene keeps what differs: hidden pieces,
other leaves and colours, other plants, the objects that only this season has. A garden of 102
objects needs one more in spring or autumn and 85 in winter (houses and walls with their snow).
Planning it takes 4 to 6 seconds. What somebody has moved or deleted stays so in every season, and a
colour somebody has given stays too.

`set.dress {scene: "5"}` keeps a layer of dressing to a scene, or to several: lanterns and tables of
a feast, mud and planks after the flood. The other scenes of the place do not have it.

One garden through the year, as one picture that changes:

```json
[
  ["set.time_of_day", { "season": "SUMMER", "id": "1" }],
  ["set.time_of_day", { "season": "WINTER", "id": "2" }],
  ["set.weather", { "kind": "SNOWED_IN", "scene": "2" }],
  ["film.camera", { "shot": "2-010", "as": "1-010" }],
  ["film.transition", { "shot": "2-010", "type": "DISSOLVE", "length": 48 }]
]
```

## Weather

`set.weather {kind: "RAIN", scene: "3"}` makes it rain on the place of film scene 3: drops fall, the
street gets wet, puddles stand on it, the light is that of a grey day and the sky is shut. One call
takes the place of five: `fx.add`, `world.ground_set`, `set.time_of_day`, `world.clouds_set` and the
keys that let it begin. The set itself stays as it is, and so do the other scenes in it.

| Kind         | What falls                   | What lies                               | Light and clouds              |
| ------------ | ---------------------------- | --------------------------------------- | ----------------------------- |
| `RAIN`       | rain, from 0.7 on a downpour | wet, puddles that fill                  | grey, from 0.85 on a storm    |
| `AFTER_RAIN` |                              | wet, puddles; dries from `from` to `to` | the scene's, banks of clouds  |
| `SNOW`       | snow, from 0.8 on a blizzard | snow that settles                       | snow light under a grey lid   |
| `SNOWED_IN`  |                              | deep snow                               | the scene's, thin high clouds |
| `THAW`       |                              | wet, and snow that goes back in patches | the scene's, banks of clouds  |
| `DRY`        |                              | nothing                                 | as they were before           |
| `SCRIPT`     |                              | what the words of each scene tell of    |                               |

| Parameter | Values               | Default | Meaning                                                                                                 |
| --------- | -------------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `kind`    | see above            |         | The weather                                                                                             |
| `scene`   | a number, or several |         | Scenes of the script; default: the project, which gets what falls and lies (SCRIPT: every scene)        |
| `amount`  | 0.1 … 1              | 0.6     | How much: 0.2 a drizzle or a dusting, 0.6 as one knows it, 1 a downpour or deep snow                    |
| `from`    | frame                |         | It begins here; default: it has been so for long when the scene begins                                  |
| `to`      | frame                |         | Rain or snowfall ends here; what dries and thaws is through with it                                     |
| `light`   | true, false          | true    | Gives the scene the light and the clouds that go with it. A scene that plays in the dark keeps its hour |
| `effect`  | true, false          | true    | RAIN and SNOW: whether drops and flakes are seen; false: the place gets wet all the same                |

Another call replaces the weather of a scene, `DRY` takes it back: the effect goes, the hour and the
clouds are those of before, unless somebody has given the scene another hour since. `SCRIPT` reads
the same words as the sound does ("rain falls", "the rain has stopped"): a scene in which the rain
begins gets wet from the shot that tells of it. It leaves rooms and approved shots alone.

`world.ground_set` writes the numbers alone, for a scene or the project:

| Parameter | Values      | Default   | Meaning                                                                                             |
| --------- | ----------- | --------- | --------------------------------------------------------------------------------------------------- |
| `scene`   | a number    |           | Scene of the script; default: the world of the project                                              |
| `wet`     | 0 … 1       | unchanged | 0.3 damp, 1 soaked: darker by what the material drinks, with a shine                                |
| `puddles` | 0 … 1       | unchanged | How much level ground puddles take, at 1 about half                                                 |
| `snow`    | 0 … 1       | unchanged | 0.3 in joints and hollows, 0.6 a thin cover, 1 everything                                           |
| `people`  | 0 … 1       | unchanged | How wet people are wherever they are: who has come in from the rain. 0: as the sky over them has it |
| `falls`   | true, false | unchanged | Whether the rain and the snow of the scene wet and cover it by themselves; `fx.add` turns it on     |
| `at`      | frame       |           | Keys the numbers at this frame, so that they change                                                 |
| `seconds` | 0 … 36000   | 0         | With `at`: the change begins there and takes this long                                              |
| `remove`  | true, false | false     | Take all of it away                                                                                 |

- **By itself.** Rain wets a place in some 3 seconds, puddles take half a minute, snow settles in
  half a minute. After the rain it dries in 4 minutes, its puddles in 15. What it is like at a frame
  follows from the frame alone. Rain that begins with the scene has fallen for long before it.
- **Dry places** are under roofs, awnings and trees, and in rooms. A cave, the sea bed and space get
  no weather; `set.weather` refuses them.
- **Keys go with the film**: when `film.trim` makes a shot longer, they move.

A street that gets wet under the eyes of the audience, and dries:

```json
[
  ["set.weather", { "kind": "RAIN", "scene": "3", "amount": 0.9, "from": 412, "to": 530 }],
  ["world.ground_set", { "scene": "3", "people": 0.8 }]
]
```

[What the pictures draw](film-look.md#wet-ground-and-snow) is told with the look.

## Light

### Light that comes by itself

`light_rig.auto` lights the people of every scene in one step. It looks at each shot in a small
picture, finds what lights the scene (sun, moon, a window, a lamp, a fire) and keeps the key on the
side of it in all the shots, so that a cut never turns the light round. Then it adds to each face
what it lacks for the hour and the `mood` of the scene:

- a **key** on the side of the source, in its colour, when the face is too dark or too flat;
- a **fill** when half of the face is lost;
- a **rim** when hair or shoulders are as dark as what is behind them; behind somebody in shiny
  clothes (a raincoat, leather) it is a large lamp that glints little, so that they gleam and do not
  burn white (the ready rigs do the same);
- an **eye light**, small and near the camera, so that the eyes live at night too.

In a cave, under water, in space and on a stage there is no hour. Where such a place colours its
people blue or green, each face gets a warm key besides, so that skin looks like skin.

A face in good light gets nothing, and one seen from behind only its edge. The lamps light their
figure alone, go along with it and burn in the shots they are made for.

Skin keeps its own tone. Dark skin gets up to a good stop more light than light skin, so that the
face can be read, and still stands darker in the picture: lifted to the brightness of light skin it
would lose its colour, and hair and clothes with it. Edge and eye light are the same for everybody.

| Parameter    | Values      | Default | Meaning                                                                                                                                                          |
| ------------ | ----------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scene`      | text        |         | Scenes by number; default: every scene of the film                                                                                                               |
| `brightness` | 0.4 … 1.8   | 1       | Factor of how bright faces are brought to stand; 1 is usual for the hour                                                                                         |
| `contrast`   | -1 … 1      | 0       | −1 soft and flat … 1 deep shadows; the mood of the scene counts besides                                                                                          |
| `replace`    | true, false | false   | Lay rigs anew too whose lamps somebody has changed                                                                                                               |
| `hours`      | true, false | true    | First give scenes the hour of their headings when their set is made for another (set.time_of_day SCRIPT); scenes that have an hour or a sky of their own keep it |
| `exposure`   | true, false | true    | Take the exposure of scenes down that come out pale in bright light, by at most one stop                                                                         |

A scene in bright sun can come out pale. Before anybody is lit, its exposure goes down until the
picture is no more than 58 % bright on average, by one stop at most and for all its shots alike. An
exposure somebody has set with `look.set` stays, and dark scenes are not touched. The result names
the `stops` and the brightness before and after.

It returns, for each scene, where the light comes from and why, and for each person of each shot
`did` (in words) with the brightness of the face before and after. Run it after staging and cameras,
and again when these change: it replaces its own lamps and keeps a rig one of whose lamps somebody
has changed. A scene remembers what its light was laid for: when its set, hour, mood, shots or
acting are others, `film_overview` proposes to lay it again.

### Rigs

`light_rig.add {rig: "CANDLE", subject: "Anna", shot: "2-040"}` lays one light by hand. Its
strengths follow from the size of the figure and the distances, so a face is lit the same whether
the figure is a child or a giant, the lamp near or far.

| Rig             | What it is for                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| `THREE_POINT`   | Key from the front and one side, soft fill from the other, an edge from behind: reads in any shot      |
| `SOFT_PORTRAIT` | One large, near source and a lot of fill: tender, young, without hard shadows                          |
| `REMBRANDT`     | A high key far to the side of the face leaves a triangle of light on the dark cheek: grave, thoughtful |
| `BUTTERFLY`     | Key straight before the face and high, a reflector under the chin: glamour, a star, a hero shot        |
| `SPLIT`         | Key from right beside the face: one half lit, one half dark. Conflict, a secret, two minds             |
| `RIM`           | Only edges, from behind on both sides: a figure drawn by light, the moment before it is seen           |
| `SILHOUETTE`    | A bright, soft light behind the figure and none before it: a dark shape                                |
| `HIGH_KEY`      | Bright from everywhere, hardly a shadow: comedy, a happy morning, an advertisement                     |
| `LOW_KEY`       | One hard, narrow light and darkness: thriller, night, danger                                           |
| `WINDOW`        | The large, soft light of a window on one side, and what the room gives back                            |
| `CANDLE`        | One flame, near and a little low, that breathes                                                        |
| `CAMPFIRE`      | Fire on the ground before the figure, restless, and the cold night behind                              |
| `STREET_LAMP`   | A pool of light from a lamp on a pole, the rest of the street dark                                     |
| `MOONLIGHT`     | The night as a colour: a cool key from behind and the side, blue fill                                  |
| `NEON`          | Two coloured signs, one on each side: magenta against cyan                                             |
| `UNDERLIGHT`    | From below: a torch under the chin, a glowing chest, a ghost story                                     |
| `FLASHLIGHT`    | A narrow beam straight into the face from beside the camera                                            |
| `CAR_INTERIOR`  | The glow of the instruments from below, street light sweeping over                                     |
| `STAGE_SPOT`    | A hard follow spot from the front and above, coloured edges from behind                                |
| `UNDERWATER`    | Light from the surface that moves like water, blue-green from everywhere                               |
| `BLINDS`        | Hard light between the slats of a blind, stripes over face and wall: a detective, a secret, film noir  |
| `DAPPLED`       | Sun that falls through leaves in round spots and moves with the wind: a summer day, a first meeting    |
| `NIGHT_WINDOW`  | Moonlight through a window throws its panes over figure and wall: a child awake, a house asleep        |
| `STAINED_GLASS` | The colours of a church window over figure and floor: awe, a wedding, a last farewell                  |
| `DANCE_FLOOR`   | The wandering spots of a mirror ball between pink and blue light: a party, a school dance              |

| Parameter     | Values                  | Default  | Meaning                                                                                               |
| ------------- | ----------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `rig`         | see above               | (needed) | Which rig; light_rig.describe lists them with what they are for                                       |
| `subject`     | text                    | (needed) | The character it lights (name or id)                                                                  |
| `shot`        | one or a list           |          | The shots it burns in (names or ids); the sides are chosen for the camera of the first                |
| `scene`       | text                    |          | The film scenes it burns in, by number. Without shot and scene it burns everywhere                    |
| `camera`      | text                    |          | Camera (name or id) the sides are chosen for; default: that of the shot, else of the scene            |
| `frame`       | a frame                 |          | Frame at which it is laid; default: middle of the shot, else now                                      |
| `side`        | `AUTO`, `LEFT`, `RIGHT` | `AUTO`   | Side of the picture the key light stands on; AUTO: the cheek that is turned from the camera           |
| `intensity`   | 0 … 20                  | 1        | Factor of the strength of all its lamps                                                               |
| `warmth`      | -1 … 1                  | 0        | −1 cooler (blue) … 1 warmer (orange)                                                                  |
| `distance`    | 0.2 … 10                | 1        | Factor of the distances: farther is harder, and falls off less over the set; the face stays as bright |
| `figure_only` | true, false             |          | Its lamps light the figure alone (true) or the set as well (false); default: as the rig has it        |
| `follow`      | true, false             | true     | Its lamps go along with the figure                                                                    |
| `name`        | text                    |          | Name of the rig; default: figure and rig                                                              |

`light_rig.update {name, …}` changes a rig: `rig`, `shot`, `scene`, `frame`, `side`, `intensity`,
`warmth`, `distance`, `figure_only`, `follow`. What is not given stays. `light_rig.remove` takes
rigs away: by `name`, all of a `scene`, all of a `shot`, or `all`. `light_rig.describe` lists the
rigs and times there are, and those of the project with their lamps.

A rig is an empty that follows its figure, with its lamps as children: they can be moved, coloured
and keyed like any lamp. The last six shine through a pattern (below), which falls on the place
behind the figure as well: give them a wall or a floor to fall on.

### A lamp in one shot

`light_rig.shot_light {shot: "3-020", light: "Pier Lamp", gain: 0.4}` turns a lamp down in one shot
and leaves it as it is in the others.

| Parameter | Values        | Default  | Meaning                                                                                   |
| --------- | ------------- | -------- | ----------------------------------------------------------------------------------------- |
| `shot`    | one or a list |          | Shots by name or id                                                                       |
| `scene`   | text          |          | Scenes by number                                                                          |
| `light`   | one or a list | (needed) | Lamps by name or id; a rig's name means all its lamps, 'ALL' every lamp but those of rigs |
| `mute`    | true, false   |          | Off (true) or on (false)                                                                  |
| `gain`    | 0 … 100       |          | Factor of its strength; 1 leaves it as it is                                              |
| `color`   | one or a list |          | Its colour here: '#rrggbb' or [red, green, blue] in 0…1                                   |

### Light through a pattern

`light.pattern_set {object: "Lamp", kind: "BLINDS"}` lets a light shine through something nobody has
to build. It falls in stripes, spots or as a picture on people, on things and on the air between
them, and tells what is outside the frame: a tree, a cell, a street with a window.

| Kind       | What it throws                                                                   | One piece                 | Usual size (m) | Moves |
| ---------- | -------------------------------------------------------------------------------- | ------------------------- | -------------- | ----- |
| `LEAVES`   | Round spots of sun between the leaves of a tree                                  | a spot of light           | 0.35           | yes   |
| `BRANCHES` | The shadow of bare branches: moonlight on a bedroom wall                         | the reach of a branch     | 1.2            | yes   |
| `BLINDS`   | Stripes of light between slats: an office at night                               | a slat with its gap       | 0.14           |       |
| `BARS`     | Upright bars: a cell, a fence, a stair rail                                      | a bar with its gap        | 0.35           |       |
| `GRID`     | Bars both ways: a lattice, a wire fence, a factory window                        | a mesh                    | 0.3            |       |
| `WINDOW`   | One window of two by three panes                                                 | the height of the window  | 2              |       |
| `GLASS`    | A church window: coloured glass in lead, with a rose above                       | the height of the window  | 3              |       |
| `WATER`    | The net of light that waves throw on the ground under them, or on a ceiling      | a mesh of the net         | 0.6            | yes   |
| `CLOUDS`   | Shadows of clouds that pass over the land (for a sun)                            | a cloud                   | 60             | yes   |
| `STARS`    | Small stars: the night light of a nursery                                        | the way from star to star | 0.5            |       |
| `SPOTS`    | Rows of spots that wander: a mirror ball                                         | the way from spot to spot | 0.5            | yes   |
| `IMAGE`    | A picture of the project, as a projector throws it; dark where it is see-through | the height of the picture | 2              |       |

| Parameter  | Values         | Default  | Meaning                                                                                    |
| ---------- | -------------- | -------- | ------------------------------------------------------------------------------------------ |
| `object`   | text           |          | The light, by name or id; default: the selected lights                                     |
| `objects`  | a list         |          | Several lights                                                                             |
| `sky_sun`  | true, false    | false    | The sun of the procedural sky instead of a light                                           |
| `scene`    | text           |          | With `sky_sun`: number of a scene, the sun of its own sky; default: the sky of the project |
| `kind`     | see above      | (needed) | What stands in the light; a light that has a pattern keeps its kind                        |
| `image`    | text           |          | Name or id of the picture that `IMAGE` throws (PNG or JPEG)                                |
| `size`     | 0.01 … 2000    | by kind  | How large one piece falls (m)                                                              |
| `softness` | 0 … 1          | by kind  | 0 sharp edges … 1 hardly more than a change of light and shade                             |
| `strength` | 0 … 1          | 1        | Share of the light it shapes; 0.6 leaves some light in its dark parts                      |
| `speed`    | 0 … 20         | by kind  | 0 stands still, 1 as in life, 3 in a storm                                                 |
| `turn`     | radians        | 0        | Turned about the way of the light: `BLINDS` with 1.57 stand upright                        |
| `seed`     | a whole number | 1        | Another number, other leaves                                                               |
| `remove`   | true, false    | false    | Take it away: the light shines freely again                                                |

- For a sun, a piece is as large as `size` wherever it falls. For every other light this holds 3 m
  away from it, and it grows with the way as a shadow does: twice as large at 6 m.
- A window or a picture stands once, around the middle of the light. Turn the light to move it. All
  other kinds go on for ever, around a point light to all sides.
- It takes light away. The answer says how much arrives in the mean (`lets_through`): raise `energy`
  to have as much light as before.
- A beam (`beam`, `shafts`) is cut into sheets and shafts by it, and coloured by a church window.
- Keys go to `pattern.strength`, `pattern.size` and `pattern.turn` of the light, and to
  `sun_pattern.strength` and its siblings of the world.
- A set brings its own where it has one: `UNDERWATER` lies under the moving net of its waves. What
  somebody puts before the sun of a scene stays when its set or its hour changes.
- In the browser, **Shines Through** in the Object Data tab of a lamp, or in the World tab for the
  sun of the sky, does the same by hand. Rendered shading shows it where the film has it, for the
  first eight lights that have a pattern.

`light.pattern_set {sky_sun: true, scene: "3", kind: "LEAVES"}` puts a wood above a whole scene;
`{sky_sun: true, kind: "CLOUDS"}` lets cloud shadows pass over the hills.

### Is the light good?

`light_rig.report {scene: "3"}` measures instead of guessing. For each face it gives the brightness
(`face_pct`, 25 to 60 is usual by day, 20 to 40 at night), the lit side against the dark one
(`ratio`, 2 is soft, 8 is hard), the side of the picture and the height the light comes from, how
bright it is behind the face, and whether the light is warm or cool.

| Warning                                | What helps                                                        |
| -------------------------------------- | ----------------------------------------------------------------- |
| too dark to read, burns out            | `light_rig.auto {scene}`, or `intensity` of the rig               |
| as bright as what is behind it         | a rig with a rim, another background, mist                        |
| flat                                   | a key from one side: `THREE_POINT`, `REMBRANDT`                   |
| half of the face is lost               | more fill: `SOFT_PORTRAIT`, or wanted (`SPLIT`, `LOW_KEY`)        |
| the key comes from the other side than | the same `side` for both, or `light_rig.auto` for the whole scene |

| Parameter | Values        | Default | Meaning                                           |
| --------- | ------------- | ------- | ------------------------------------------------- |
| `shot`    | one or a list |         | Shots by name or id; default: all, from `from` on |
| `scene`   | text          |         | All shots of this scene                           |
| `from`    | 0 …           | 0       | Number of the shot to begin with (0 is the first) |

## Kinds of sets

`set.catalog {kind: "FOREST"}` returns these tables as data, with what each variant changes.

### Forest (`FOREST`)

A forest with a clearing, a winding path, a stream and a cabin at the end of the path; trees in
layers that fade into the mist. 18 to 90 m wide, 40 m unless told otherwise.

| Variant  | What it is                                           |
| -------- | ---------------------------------------------------- |
| `PINE`   | spruces and pines over ferns and moss                |
| `BIRCH`  | bright birches over grass and flowers                |
| `AUTUMN` | old broadleaf trees in autumn colours, fallen leaves |
| `JUNGLE` | giants with lianas, palms, plants with big leaves    |

| Parameter     | Values             | Default  | Meaning                             |
| ------------- | ------------------ | -------- | ----------------------------------- |
| `path`        | 0 … 4              | 1.5      | Width of the path; 0: none (m)      |
| `clearing`    | 0 … 20             | 5.5      | Radius of the clearing; 0: none (m) |
| `stream`      | 0 … 6              | 1.8      | Width of the stream; 0: none (m)    |
| `cabin`       | true, false        | true     | A log cabin at the end of the path  |
| `relief`      | 0 … 1              | 0.45     | How hilly the ground is             |
| `tree_height` | 3 … 30             | 12       | Height of the grown trees (m)       |
| `undergrowth` | 0 … 1              | 0.6      | Ferns, bushes, grass and flowers    |
| `rocks`       | 0 … 1              | 0.4      | Boulders and stones                 |
| `deadwood`    | 0 … 1              | 0.4      | Fallen logs, stumps, twigs          |
| `lights_on`   | true, false        | true     | Light in the windows of the cabin   |
| `crossing`    | `BRIDGE`, `STONES` | `BRIDGE` | How the path crosses the stream     |
| `clouds`      | 0 … 1              | 0.35     | How many clouds stand in the sky    |

### Village Street (`VILLAGE_STREET`)

A winding street between old houses and shops that leads to a square with a fountain and a church;
street lamps, benches, flowers, trees and hills behind the roofs. 30 to 90 m wide, 46 m unless told
otherwise.

| Variant    | What it is                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------- |
| `OLD_TOWN` | timber-framed and plastered houses close together, cobbles                                   |
| `COTTAGES` | low stone cottages with thatched roofs behind garden walls and hedges, an earth lane, a well |
| `PAINTED`  | wooden houses painted in strong colours, picket fences, gravel                               |

| Parameter  | Values                             | Default    | Meaning                                                                         |
| ---------- | ---------------------------------- | ---------- | ------------------------------------------------------------------------------- |
| `street`   | 2.5 … 9                            | 4.8        | Width of the street (m)                                                         |
| `winding`  | 0 … 1                              | 0.5        | How much the street winds                                                       |
| `slope`    | 0 … 1                              | 0.4        | How much it climbs towards the square                                           |
| `paving`   | `COBBLES`, `GRAVEL`, `EARTH`       | `COBBLES`  | What the street is paved with                                                   |
| `square`   | 0 … 14                             | 8          | Radius of the square at its end; 0: none (m)                                    |
| `centre`   | `FOUNTAIN`, `WELL`, `TREE`, `NONE` | `FOUNTAIN` | What stands on the square                                                       |
| `church`   | true, false                        | true       | A church with its tower behind the square                                       |
| `gardens`  | 0 … 6                              | 0          | Depth of the front gardens with their fences; 0: houses stand at the street (m) |
| `shops`    | 0 … 1                              | 0.5        | Share of the houses that are shops                                              |
| `lamps`    | true, false                        | true       | Street lamps; one close to a house shines more softly, to spare its wall        |
| `market`   | true, false                        | false      | Market stalls on the square                                                     |
| `bunting`  | true, false                        | false      | Little flags across the street                                                  |
| `vehicles` | true, false                        | false      | Parked cars                                                                     |
| `evening`  | true, false                        | false      | Dusk: windows and lamps are lit                                                 |
| `clouds`   | 0 … 1                              | 0.35       | How many clouds stand in the sky                                                |

### Interior (`INTERIOR`)

A furnished room with real windows, seen from its open side: living room, kitchen, bedroom,
classroom, shop, attic, workshop or the lamp room of a lighthouse; small things on tables and
shelves, daylight or lamplight. 3 to 18 m wide, 6.4 m unless told otherwise.

| Variant       | What it is                                                                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LIVING_ROOM` | sofa and armchair at the fireplace, bookshelves, a rug, pictures                                                                                     |
| `KITCHEN`     | cupboards with sink and cooker along the back wall, a laid table in the middle                                                                       |
| `BEDROOM`     | a bed under the window, wardrobe, night lamps, toys                                                                                                  |
| `CLASSROOM`   | rows of desks before the blackboard, tall windows, maps, a globe                                                                                     |
| `SHOP`        | an old general store: counter with a till, tall shelves of goods, barrels and sacks                                                                  |
| `ATTIC`       | under a gable roof: trunks, boxes, a rocking horse, a round window and one in the slope                                                              |
| `LAMP_ROOM`   | the round room at the top of a lighthouse: glass on all sides, the great lens in the middle, a lever, a hand lamp on a shelf, a hatch, the sea below |
| `WORKSHOP`    | brick walls, a workbench under the tools, shelves, a bicycle in repair                                                                               |

| Parameter      | Values                                                        | Default    | Meaning                                                                                                        |
| -------------- | ------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------- |
| `depth`        | 2.5 … 16                                                      | 5          | Depth of the room (m)                                                                                          |
| `height`       | 2.2 … 6                                                       | 2.8        | Height of the room (to the ridge in an attic) (m)                                                              |
| `walls`        | `PLAIN`, `WAINSCOT`, `WALLPAPER`, `BRICK`, `PLANKS`           | `WAINSCOT` | Walls: painted, with a panelled lower part, papered in stripes, of brick, of boards                            |
| `floor`        | `BOARDS`, `TILES`, `FLAGSTONES`                               | `BOARDS`   | Floor                                                                                                          |
| `ceiling`      | `FLAT`, `BEAMS`, `NONE`                                       | `FLAT`     | Ceiling; NONE leaves the room open from above                                                                  |
| `front_wall`   | true, false                                                   | true       | The wall towards the audience: seen from inside only, so cameras may stand behind it                           |
| `back_windows` | 0 … 4                                                         | 2          | Windows in the back wall                                                                                       |
| `side_windows` | 0 … 5                                                         | 2          | Windows in the side wall the sun comes through                                                                 |
| `curtains`     | `NONE`, `OPEN`, `HALF`                                        | `OPEN`     | Curtains                                                                                                       |
| `fireplace`    | true, false                                                   | false      | A fireplace                                                                                                    |
| `plants`       | 0 … 1                                                         | 0.5        | How many plants in pots                                                                                        |
| `lamps`        | true, false                                                   | true       | Lamps in the room; they burn in the evening                                                                    |
| `evening`      | true, false                                                   | false      | Dusk outside, lamplight inside                                                                                 |
| `light`        | `DAY`, `GOLDEN`, `DAWN`, `DUSK`, `NIGHT`, `OVERCAST`, `STORM` | `DAY`      | Light: a clear day, a low golden sun, the pink before sunrise, dusk, a moonlit night, a grey sky, a dark storm |
| `great_lamp`   | true, false                                                   | false      | The great lamp of a lamp room burns                                                                            |

### Meadow (`MEADOW`)

Rolling grassland under a wide sky: an old tree or a windmill on a hill, a path, fences, flowers, a
pond or rolls of hay; hills with hedgerows and a farm behind. 36 to 140 m wide, 60 m unless told
otherwise.

| Variant     | What it is                                                               |
| ----------- | ------------------------------------------------------------------------ |
| `LONE_TREE` | an old oak on the hill with a bench under it, a path along a rail fence  |
| `WINDMILL`  | a white windmill over a field of poppies                                 |
| `BLOSSOM`   | spring: a tree in blossom, a pond with reeds, beehives, a dry stone wall |
| `HAYFIELD`  | mown in the late summer sun: rolls of hay, long shadows                  |

| Parameter     | Values                              | Default | Meaning                                                                         |
| ------------- | ----------------------------------- | ------- | ------------------------------------------------------------------------------- |
| `hills`       | 0 … 1                               | 0.5     | How high the land rolls                                                         |
| `tree`        | `OAK`, `BLOSSOM`, `BIRCHES`, `NONE` | `OAK`   | The tree on the hill (beside the windmill, if there is one)                     |
| `tree_height` | 3 … 24                              | 13      | Height of the tree (m)                                                          |
| `windmill`    | true, false                         | false   | A windmill on the hill; its sails are an object of their own that turns about Y |
| `path`        | 0 … 3                               | 1.3     | Width of the path; 0: none (m)                                                  |
| `fence`       | `RAIL`, `STONE`, `PICKET`, `NONE`   | `RAIL`  | The fence across the meadow                                                     |
| `grass`       | 0.08 … 0.9                          | 0.3     | Height of the grass (m)                                                         |
| `flowers`     | 0 … 1                               | 0.45    | How many flowers                                                                |
| `pond`        | 0 … 9                               | 0       | Radius of a pond; 0: none (m)                                                   |
| `hay`         | 0 … 24                              | 0       | Rolls of hay on the meadow                                                      |
| `clouds`      | 0 … 1                               | 0.5     | How many clouds stand in the sky                                                |
| `farm`        | true, false                         | true    | A small farm on a hill in the distance                                          |
| `evening`     | true, false                         | false   | Low, golden sun and long shadows                                                |

### Mountain Valley (`MOUNTAIN_VALLEY`)

The floor of a valley between wooded slopes under snowy peaks: a river with a bridge or a lake with
a boat, a path, a log cabin, boulders and alpine flowers. 50 to 200 m wide, 90 m unless told
otherwise.

| Variant     | What it is                                                                     |
| ----------- | ------------------------------------------------------------------------------ |
| `RIVER`     | a river winds through the meadow, a path crosses it on an old stone bridge     |
| `LAKE`      | a still lake with a landing stage and a rowing boat, a cabin at its shore      |
| `HIGH_PASS` | high up in the autumn: rock, boulders, dry grass, a plank bridge over a stream |

| Parameter   | Values                  | Default | Meaning                                         |
| ----------- | ----------------------- | ------- | ----------------------------------------------- |
| `water`     | `RIVER`, `LAKE`, `NONE` | `RIVER` | What lies in the valley                         |
| `river`     | 1.5 … 14                | 5       | Width of the river (m)                          |
| `lake`      | 6 … 40                  | 17      | Radius of the lake (m)                          |
| `bridge`    | `STONE`, `WOOD`, `NONE` | `STONE` | How the path crosses the river                  |
| `path`      | 0 … 4                   | 1.7     | Width of the path; 0: none (m)                  |
| `slopes`    | 0 … 1                   | 0.5     | How high and steep the sides of the valley rise |
| `peaks`     | 20 … 220                | 92      | Height of the mountains behind (m)              |
| `snow_line` | 0 … 1                   | 0.55    | Snow lies above this share of the height        |
| `cabin`     | true, false             | true    | A log cabin on the meadow                       |
| `woods`     | 0 … 1                   | 0.6     | How thick conifers stand on the slopes          |
| `boulders`  | 0 … 1                   | 0.5     | How many boulders lie about                     |
| `flowers`   | 0 … 1                   | 0.35    | How many flowers grow on the meadow             |
| `clouds`    | 0 … 1                   | 0.4     | How many clouds stand in the sky                |
| `evening`   | true, false             | false   | Low, golden sun and light in the windows        |

### Coast (`COAST`)

A place at the sea: a rocky island with a lighthouse, a pier and a hollow of tall grass; a harbour
with painted houses and boats; a beach with dunes, driftwood and surf; or a fishing boat alone on
the open sea. 36 to 130 m wide, 60 m unless told otherwise.

| Variant             | What it is                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `LIGHTHOUSE_ISLAND` | a lighthouse on its rock in the sea, a pier in a cove, behind the tower a sheltered hollow of tall grass           |
| `HARBOUR`           | a long wooden pier before a quay with painted houses, boats, nets and crates, the lighthouse on its headland       |
| `BEACH`             | dunes with grass, wide sand with driftwood, the open sea behind                                                    |
| `OPEN_SEA`          | a fishing boat alone on the open sea with its helm, bench and bow, far behind it the island with its burning light |

| Parameter | Values                                                        | Default | Meaning                                                                                                        |
| --------- | ------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `light`   | `DAY`, `GOLDEN`, `DAWN`, `DUSK`, `NIGHT`, `OVERCAST`, `STORM` | `DAY`   | Light: a clear day, a low golden sun, the pink before sunrise, dusk, a moonlit night, a grey sky, a dark storm |
| `waves`   | 0 … 1                                                         | 0.22    | How rough the sea is: 0 a mirror, 1 a storm                                                                    |
| `height`  | 1 … 14                                                        | 6.5     | Height of the rock, the quay’s hill or the dunes (m)                                                           |
| `tower`   | 0 … 30                                                        | 15      | Height of the lighthouse; 0: none (m)                                                                          |
| `beam`    | true, false                                                   | false   | The light of the tower burns and throws its beam over the sea                                                  |
| `cottage` | true, false                                                   | true    | The keeper’s cottage beside the tower (island)                                                                 |
| `pier`    | 0 … 40                                                        | 15      | Length of the pier; 0: none (m)                                                                                |
| `boats`   | 0 … 6                                                         | 1       | Boats at the pier, at the quay or on the sand                                                                  |
| `grass`   | 0.3 … 2                                                       | 1.05    | Height of the tall grass (m)                                                                                   |
| `rocks`   | 0 … 1                                                         | 0.6     | Rocks along the shore                                                                                          |
| `houses`  | 0 … 9                                                         | 6       | Houses at the harbour, or huts on the beach                                                                    |
| `trees`   | `NONE`, `PINES`, `PALMS`                                      | `NONE`  | Trees at the shore                                                                                             |
| `clouds`  | 0 … 1                                                         | 0.4     | How many clouds stand in the sky                                                                               |
| `aurora`  | 0 … 1                                                         | 0       | Northern lights over a night sea                                                                               |

### City Street (`CITY_STREET`)

A street of a big town: houses of brick, stone and glass with shops, signs, fire escapes, parked
cars, trees, a crossing with traffic lights, a tower at its end. 28 to 110 m wide, 42 m unless told
otherwise.

| Variant       | What it is                                                              |
| ------------- | ----------------------------------------------------------------------- |
| `OLD_QUARTER` | brick and stone, fire escapes, shops with awnings, trees at the kerb    |
| `DOWNTOWN`    | wide, high and new: glass towers, few trees, a tower over all           |
| `NEON`        | night after the rain: signs of coloured light over a wet, narrow street |
| `SIDE_STREET` | low houses with stoops of stone, many trees, quiet; no crossing         |

| Parameter  | Values                                                        | Default | Meaning                                                                                                        |
| ---------- | ------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `light`    | `DAY`, `GOLDEN`, `DAWN`, `DUSK`, `NIGHT`, `OVERCAST`, `STORM` | `DAY`   | Light: a clear day, a low golden sun, the pink before sunrise, dusk, a moonlit night, a grey sky, a dark storm |
| `street`   | 6 … 18                                                        | 9       | Width of the roadway (m)                                                                                       |
| `pavement` | 2 … 7                                                         | 3.4     | Width of the pavements (m)                                                                                     |
| `floors`   | 2 … 16                                                        | 5       | Floors of most houses                                                                                          |
| `glass`    | 0 … 1                                                         | 0.15    | Share of towers of glass and concrete among houses of brick and stone                                          |
| `shops`    | 0 … 1                                                         | 0.75    | How many houses have a shop                                                                                    |
| `signs`    | 0 … 1                                                         | 0.5     | How many signs hang at the houses, bright when it is dark; billboards from 0.6 on                              |
| `cars`     | 0 … 1                                                         | 0.5     | How many cars are parked at the kerb                                                                           |
| `trees`    | 0 … 1                                                         | 0.5     | How many trees stand in the pavement                                                                           |
| `crossing` | true, false                                                   | true    | Another street crosses it, with traffic lights and white stripes                                               |
| `escapes`  | true, false                                                   | true    | Iron stairs before the houses of brick                                                                         |
| `wet`      | 0 … 1                                                         | 0       | Rain has fallen: dark, shining roadway and puddles                                                             |
| `tower`    | 0 … 40                                                        | 24      | Floors of the tower at the end of the street; 0: none                                                          |
| `clouds`   | 0 … 1                                                         | 0.45    | How many clouds stand in the sky                                                                               |

### Castle (`CASTLE`)

A castle of cut stone: its court with well, stalls and stairs to the great door, the castle on a
hill above the road, a ruin with trees between broken arches, or the hall with columns, banners and
a throne. 22 to 120 m wide, 44 m unless told otherwise.

| Variant       | What it is                                                                                |
| ------------- | ----------------------------------------------------------------------------------------- |
| `COURTYARD`   | inside the walls: the main building, a great tower, a well, carts and stalls              |
| `ON_THE_HILL` | from the road: walls and towers on a hill, a path that climbs to the gate                 |
| `RUIN`        | long abandoned: broken walls and arches, fallen columns, birches, moss and high grass     |
| `GREAT_HALL`  | the hall: two rows of columns, tall windows with shafts of light, long tables, the throne |

| Parameter   | Values                                                        | Default | Meaning                                                                                                        |
| ----------- | ------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `light`     | `DAY`, `GOLDEN`, `DAWN`, `DUSK`, `NIGHT`, `OVERCAST`, `STORM` | `DAY`   | Light: a clear day, a low golden sun, the pink before sunrise, dusk, a moonlit night, a grey sky, a dark storm |
| `place`     | `COURT`, `ROAD`, `HALL`                                       | `COURT` | Where the scene plays: in the court, on the road before the gate, or in the hall                               |
| `walls`     | 3 … 11                                                        | 5.4     | Height of the walls (m)                                                                                        |
| `towers`    | 1 … 5                                                         | 4       | How many towers                                                                                                |
| `tower`     | 6 … 30                                                        | 15      | Height of the great tower beside the main building; in the hall the height of its columns is a third of it (m) |
| `roofs`     | true, false                                                   | true    | Pointed roofs on the towers, or open platforms                                                                 |
| `ruin`      | 0 … 1                                                         | 0       | How much of it has fallen                                                                                      |
| `hill`      | 0 … 24                                                        | 9       | Height of the hill it stands on, seen from the road (m)                                                        |
| `banners`   | 0 … 1                                                         | 0.6     | How many banners and pennants                                                                                  |
| `torches`   | true, false                                                   | true    | Torches and fire baskets; they burn when it is dark                                                            |
| `yard`      | 0 … 1                                                         | 0.6     | How much stands about in the court: carts, barrels, stalls, hay                                                |
| `trees`     | 0 … 1                                                         | 0.35    | How many trees grow in it and before it                                                                        |
| `grass`     | 0.05 … 0.8                                                    | 0.22    | Height of the grass (m)                                                                                        |
| `mountains` | 0 … 1                                                         | 0.5     | How high the mountains behind it are                                                                           |
| `clouds`    | 0 … 1                                                         | 0.45    | How many clouds stand in the sky                                                                               |

### Snowfield (`SNOWFIELD`)

Open land in deep snow with a trodden path: a cabin at the edge of a fir wood, a camp on the ice
under northern lights, or a pass between peaks. 18 to 120 m wide, 40 m unless told otherwise.

| Variant       | What it is                                                                          |
| ------------- | ----------------------------------------------------------------------------------- |
| `CABIN`       | a cabin with smoke, a fence, a snowman, firs with snow on them                      |
| `POLAR_CAMP`  | night on the ice: an igloo, a sledge, blocks of blue ice, stars and northern lights |
| `PASS`        | high up: steep snow, rocks, a tent, peaks all around in the light of the morning    |
| `FROZEN_LAKE` | a lake of ice between firs at dusk, no house near                                   |

| Parameter   | Values                                                        | Default | Meaning                                                                                                        |
| ----------- | ------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `light`     | `DAY`, `GOLDEN`, `DAWN`, `DUSK`, `NIGHT`, `OVERCAST`, `STORM` | `DAY`   | Light: a clear day, a low golden sun, the pink before sunrise, dusk, a moonlit night, a grey sky, a dark storm |
| `home`      | `CABIN`, `IGLOO`, `TENT`, `NONE`                              | `CABIN` | Where somebody lives: a cabin with smoke and light, an igloo, a tent, or nobody                                |
| `snowman`   | true, false                                                   | true    | A snowman beside the path                                                                                      |
| `drifts`    | 0 … 1                                                         | 0.5     | Height of the drifts of snow, up to 1.6 m                                                                      |
| `slope`     | 0 … 1                                                         | 0.3     | How much the land rises to the back and to one side                                                            |
| `trees`     | 0 … 1                                                         | 0.55    | How many firs stand at the sides                                                                               |
| `snow_on`   | 0 … 1                                                         | 0.8     | How much snow lies on trees and roofs                                                                          |
| `lake`      | 0 … 14                                                        | 0       | Half length of a frozen lake; 0: none (m)                                                                      |
| `ice`       | 0 … 1                                                         | 0       | Blocks of blue ice, up to a field of them                                                                      |
| `rocks`     | 0 … 1                                                         | 0.35    | Rocks that look out of the snow                                                                                |
| `mountains` | 0 … 1                                                         | 0.65    | How high the mountains behind are                                                                              |
| `aurora`    | 0 … 1                                                         | 0       | Northern lights                                                                                                |
| `lamps`     | 0 … 5                                                         | 2       | Lanterns on posts along the path                                                                               |
| `clouds`    | 0 … 1                                                         | 0.35    | How many clouds stand in the sky                                                                               |

### Desert (`DESERT`)

Dry land under a wide sky: red table rocks and cactus, a sea of dunes, the ruin of a temple in the
sand, or an oasis with palms and tents. 22 to 160 m wide, 48 m unless told otherwise.

| Variant     | What it is                                                       |
| ----------- | ---------------------------------------------------------------- |
| `RED_ROCKS` | a track between tall cactus, table rocks and towers of red stone |
| `DUNES`     | nothing but sand in long waves, footprints of the wind, a skull  |
| `OASIS`     | a pond with palms and reeds, round tents and a fire              |
| `TEMPLE`    | columns, arches and a figure half in the sand                    |

| Parameter | Values                                                        | Default | Meaning                                                                                                        |
| --------- | ------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `light`   | `DAY`, `GOLDEN`, `DAWN`, `DUSK`, `NIGHT`, `OVERCAST`, `STORM` | `DAY`   | Light: a clear day, a low golden sun, the pink before sunrise, dusk, a moonlit night, a grey sky, a dark storm |
| `dunes`   | 0 … 1                                                         | 0.5     | Height of the dunes, up to 7 m behind the place                                                                |
| `mesas`   | 0 … 9                                                         | 4       | Red table rocks and towers behind the place                                                                    |
| `arch`    | true, false                                                   | false   | An arch of rock beside the track                                                                               |
| `cactus`  | 0 … 1                                                         | 0.6     | How many cactus and dry bushes grow                                                                            |
| `oasis`   | 0 … 11                                                        | 0       | Half length of a pond with palms and reeds; 0: none (m)                                                        |
| `palms`   | 0 … 24                                                        | 0       | Palms, at the pond or beside the track                                                                         |
| `tents`   | 0 … 5                                                         | 0       | Round tents of a caravan, a fire before them                                                                   |
| `ruins`   | 0 … 1                                                         | 0       | Columns, arches and a figure of an old temple                                                                  |
| `bones`   | true, false                                                   | true    | Bones in the sand                                                                                              |
| `rocks`   | 0 … 1                                                         | 0.45    | How many rocks lie about                                                                                       |
| `track`   | true, false                                                   | true    | A track with old ruts                                                                                          |
| `clouds`  | 0 … 1                                                         | 0.2     | How many clouds stand in the sky                                                                               |

### Cave (`CAVE`)

A hall under the ground: glowing crystals about a pool, a shaft of daylight on a green island, a
mine with rails and lanterns, or a shelter with a fire near the mouth. 12 to 70 m wide, 26 m unless
told otherwise.

| Variant        | What it is                                                    |
| -------------- | ------------------------------------------------------------- |
| `CRYSTAL_HALL` | crystals glow about a still pool, pillars and hanging stones  |
| `LIGHT_SHAFT`  | the day falls through a hole in the roof on grass and flowers |
| `MINE`         | frames of timber, rails, a cart with ore, lanterns            |
| `SHELTER`      | a low cave with a fire, the evening before its mouth          |

| Parameter    | Values                             | Default | Meaning                                                                       |
| ------------ | ---------------------------------- | ------- | ----------------------------------------------------------------------------- |
| `height`     | 3.2 … 24                           | 9       | Height of the hall (m)                                                        |
| `shaft`      | 0 … 1                              | 0       | Daylight that falls through a hole in the roof, on grass and flowers below it |
| `crystals`   | 0 … 1                              | 0.7     | Crystals that glow, and the light they give                                   |
| `dripstones` | 0 … 1                              | 0.6     | Stones that grow from the floor and hang from the roof                        |
| `columns`    | 0 … 1                              | 0.5     | Pillars from floor to roof                                                    |
| `pond`       | 0 … 9                              | 4.2     | Half length of a pool; 0: none (m)                                            |
| `mouth`      | true, false                        | false   | The mouth of the cave at the back, with the day before it                     |
| `mine`       | true, false                        | false   | Frames of timber, rails and a cart, with lanterns                             |
| `fire`       | true, false                        | false   | A fire with stones to sit on                                                  |
| `glow`       | `BLUE`, `VIOLET`, `GREEN`, `AMBER` | `BLUE`  | Colour of the crystals and of their light                                     |
| `brightness` | 0 … 1                              | 0.5     | How bright the dark is: light that is there without a source                  |
| `moss`       | 0 … 1                              | 0.25    | Moss on the rock                                                              |
| `rocks`      | 0 … 1                              | 0.5     | How many rocks lie on the floor                                               |

### Under Water (`UNDERWATER`)

The floor of the sea in blue light: a reef with corals and fish, a forest of kelp, a shipwreck in
the sand, or the dark deep with jellyfish that glow. 16 to 100 m wide, 36 m unless told otherwise.

| Variant       | What it is                                                     |
| ------------- | -------------------------------------------------------------- |
| `REEF`        | corals of all colours about a sandy way, an arch of rock, fish |
| `KELP_FOREST` | tall kelp that sways, green light between the stems            |
| `WRECK`       | a wooden ship lies broken in the sand                          |
| `DEEP`        | nearly dark: jellyfish and corals that glow                    |

| Parameter     | Values                                 | Default | Meaning                                                          |
| ------------- | -------------------------------------- | ------- | ---------------------------------------------------------------- |
| `depth`       | 0 … 1                                  | 0.3     | How deep: 0 just under the surface, bright turquoise; 1 the dark |
| `water`       | `BLUE`, `TURQUOISE`, `GREEN`, `VIOLET` | `BLUE`  | Colour of the water                                              |
| `corals`      | 0 … 1                                  | 0.75    | How many corals                                                  |
| `kelp`        | 0 … 1                                  | 0.25    | How much seaweed, up to a forest of it                           |
| `kelp_height` | 0.5 … 12                               | 3.4     | Height of the seaweed (m)                                        |
| `rocks`       | 0 … 1                                  | 0.55    | How many rocks, some of them high                                |
| `arch`        | true, false                            | true    | An arch of rock to swim through                                  |
| `wreck`       | true, false                            | false   | A wooden ship on the ground, broken open                         |
| `fish`        | 0 … 9                                  | 4       | Schools of fish                                                  |
| `jellyfish`   | 0 … 24                                 | 0       | Jellyfish that glow                                              |
| `shells`      | 0 … 1                                  | 0.5     | Shells and starfish on the sand                                  |
| `rays`        | 0 … 1                                  | 0.7     | Shafts of light from the surface, and its moving net on the sand |
| `bubbles`     | true, false                            | true    | Strings of bubbles                                               |

### Space (`SPACE`)

Places between the stars: a moon base with a rocket, a red planet, a small rock among asteroids, the
bridge of a ship before its window, a laboratory on board. 6 to 120 m wide, 40 m unless told
otherwise.

| Variant      | What it is                                                                       |
| ------------ | -------------------------------------------------------------------------------- |
| `MOON_BASE`  | domes, a rocket, a rover on grey ground, the Earth in a black sky                |
| `RED_PLANET` | red dust, towers of rock, a hazy sky, a dome and a rover                         |
| `ASTEROID`   | a small rock one can walk around, others float about it, a planet with rings     |
| `BRIDGE`     | the bridge of a ship: consoles, seats, stars and a planet before the wide window |
| `LABORATORY` | on board: tanks with plants, a table, screens, a round window                    |

| Parameter     | Values                                          | Default   | Meaning                                                                                                     |
| ------------- | ----------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| `place`       | `SURFACE`, `ASTEROID`, `BRIDGE`, `LAB`          | `SURFACE` | Where the scene plays: on open ground, on a small rock in space, on the bridge of a ship, in its laboratory |
| `soil`        | `GREY`, `RED`, `ICE`, `VIOLET`                  | `GREY`    | What the ground is made of                                                                                  |
| `air`         | 0 … 1                                           | 0         | Air that hides the stars and hazes what is far: 0 a moon, 1 a dusty planet                                  |
| `planet`      | `EARTH`, `GAS`, `RINGED`, `ROCK`, `ICE`, `NONE` | `EARTH`   | The planet that stands in the sky                                                                           |
| `planet_size` | 0 … 1                                           | 0.4       | How large it stands there                                                                                   |
| `stars`       | 0 … 1                                           | 0.85      | How many stars                                                                                              |
| `craters`     | 0 … 1                                           | 0.6       | Craters on the ground                                                                                       |
| `rocks`       | 0 … 1                                           | 0.5       | Rocks; towers of rock where there is air                                                                    |
| `asteroids`   | 0 … 1                                           | 0         | Rocks that float in the sky                                                                                 |
| `rocket`      | true, false                                     | true      | A rocket with its ladder down                                                                               |
| `domes`       | 0 … 4                                           | 2         | Domes to live in                                                                                            |
| `vehicles`    | true, false                                     | true      | A rover and a radio dish                                                                                    |
| `consoles`    | 0 … 6                                           | 4         | Consoles on board                                                                                           |
| `lights`      | `WHITE`, `BLUE`, `RED`, `AMBER`                 | `BLUE`    | Colour of the lights on board                                                                               |

### Stage (`STAGE`)

A theatre stage with a red curtain, painted backdrop and flats, a concert stage under coloured
light, or a photo studio with a seamless sweep for titles and for showing one thing. 5 to 30 m wide,
11 m unless told otherwise.

| Variant          | What it is                                                                         |
| ---------------- | ---------------------------------------------------------------------------------- |
| `THEATRE`        | red curtain, painted sky, hills and trees of board, clouds on strings              |
| `CLOSED_CURTAIN` | before the closed curtain, one spot of light: for openings and titles              |
| `STARRY_NIGHT`   | a night of paint and paper: moon and stars on strings, waves of board              |
| `CONCERT`        | a truss with lamps in all colours, loudspeakers, a microphone, drums               |
| `STUDIO`         | a seamless sweep in one colour with soft light: titles, credits, one thing on show |

| Parameter    | Values                                                     | Default   | Meaning                                                                                          |
| ------------ | ---------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `place`      | `THEATRE`, `CONCERT`, `STUDIO`                             | `THEATRE` | A theatre with a curtain, a concert stage under a truss, or a photo studio with a seamless sweep |
| `curtain`    | 0 … 1                                                      | 0.85      | How far the curtain is open: 0 closed, 1 drawn to the sides                                      |
| `backdrop`   | `SKY`, `SUNSET`, `NIGHT`, `FOREST`, `TOWN`, `SEA`, `PLAIN` | `SKY`     | What is painted at the back; in a studio only its colours count                                  |
| `flats`      | 0 … 12                                                     | 6         | Cut-outs of painted board on the stage, that go with the backdrop                                |
| `hung`       | 0 … 10                                                     | 3         | Clouds, stars or a moon on strings                                                               |
| `floor`      | `BOARDS`, `BLACK`, `CHECK`                                 | `BOARDS`  | The floor of the stage                                                                           |
| `height`     | 3 … 12                                                     | 5.4       | Height of the opening (m)                                                                        |
| `lamps`      | 0 … 14                                                     | 6         | Lamps that hang over the stage                                                                   |
| `spot`       | 0 … 1                                                      | 0.7       | A spot of light on the middle of the stage                                                       |
| `colored`    | `WARM`, `WHITE`, `BLUE`, `PINK`, `SHOW`                    | `WARM`    | Colour of the light; SHOW: every lamp another                                                    |
| `footlights` | true, false                                                | true      | Lamps along the edge of the stage                                                                |
| `seats`      | 0 … 8                                                      | 4         | Rows of seats before the stage, seen from the stage                                              |
| `music`      | true, false                                                | false     | Loudspeakers, a microphone and drums                                                             |

## Colours

Every material of a set belongs to a token. A palette grades all of them together; `colors` draws
them towards colours of your own, strong ones like doors, flowers and roofs further than the ground.
What glows (lit windows, lamps, embers) keeps its colour.

| Palette     | What it does                                     |
| ----------- | ------------------------------------------------ |
| `NATURAL`   | the colours of the place                         |
| `STORYBOOK` | fuller colours, warm lights and blue-green darks |
| `PASTEL`    | light and soft, little contrast                  |
| `MUTED`     | greyed, for sober or sad scenes                  |
| `GOLDEN`    | everything leans to amber                        |
| `COLD`      | everything leans to blue                         |
| `CANDY`     | bright and playful                               |

`set.describe {set}` returns the colour of each token. To change one afterwards, change its
material: it is named after the set and the token (`Meadow Roof Tiles`).

## Props

`set.prop {model: "barrel", set: "Forest", location: [2, -3]}` adds one thing. Props are built in
metres, stand on their foot and face the audience.

What burns or glows (a torch, a camp fire, a lantern, lamps, neon, crystals) brings its own lamp,
which lights what is about it and is moved, copied and deleted with the prop: `light` sets its
watts, and `light: 0` leaves it out. What hangs on a wall (`torch`, `picture`, `wall_clock`,
`wall_shelf`, `tool_board`, `banner`, `neon_sign`) goes to the nearest wall of the set at its usual
height when `location` has only x and y, or with a `spot`. When no wall is near, a warning says so.

| Sort        | Models                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PLANTS`    | `tall_grass`, `conifer`, `broadleaf`, `birch`, `palm`, `giant`, `bush`, `fern`, `broad_plant`, `grass`, `flowers`, `creeper`, `cactus`, `potted_plant`                                                                                                                                                                                   |
| `GROUND`    | `rock`, `rock_group`, `pebbles`, `log`, `stump`, `mushrooms`, `litter`, `twigs`, `reeds`, `mound`, `butte`, `stone_block`, `iceberg`, `dripstone`, `crystals`, `crater`                                                                                                                                                                  |
| `BUILDINGS` | `cabin`, `house`, `church`, `city_building`, `castle_wall`, `castle_tower`, `gatehouse`, `keep`, `lean_to`, `column`, `arch`, `tent`, `igloo`, `mine_frame`, `room_window`, `room_door`                                                                                                                                                  |
| `STREET`    | `street_lamp`, `bench`, `barrel`, `crate`, `market_stall`, `well`, `fountain`, `picket_fence`, `stone_wall`, `hedge`, `flower_tub`, `cart`, `bicycle`, `car`, `line`, `signpost`, `post_box`, `sacks`, `neon_sign`, `billboard`, `traffic_light`, `city_lamp`, `hydrant`, `litter_bin`, `phone_box`, `bus_shelter`, `rails`, `mine_cart` |
| `COUNTRY`   | `cloud`, `stone_bridge`, `windmill`, `windmill_sails`, `hay`, `boat`, `jetty`, `beehives`, `footbridge`, `rail_fence`                                                                                                                                                                                                                    |
| `SEA`       | `lighthouse`, `door_leaf`, `light_beam`, `great_lens`, `lever`, `pier`, `fishing_boat`, `buoy`, `lobster_pots`, `net_rack`, `driftwood`, `beach_hut`, `telescope`, `rope_coil`, `parasol`, `sandcastle`, `quay`, `bollard`, `anchor`, `life_ring`, `coral`, `kelp`, `seashell`, `wreck`, `fish_school`, `jellyfish`, `bubbles`           |
| `FURNITURE` | `throne`, `table`, `chair`, `sofa`, `bed`, `cabinet`, `bookshelf`, `fireplace`, `blackboard`, `school_desk`, `counter`, `shop_shelf`, `workbench`, `trunk`, `rug`, `dust_sheet`                                                                                                                                                          |
| `KITCHEN`   | `kitchen_unit`, `stove`, `fridge`, `tableware`                                                                                                                                                                                                                                                                                           |
| `THINGS`    | `banner`, `statue`, `bones`, `snowman`, `sledge`, `tool_board`, `ladder`, `boxes`, `rocking_horse`, `thing`, `clutter`, `picture`, `wall_clock`, `wall_shelf`                                                                                                                                                                            |
| `LAMPS`     | `torch`, `brazier`, `campfire`, `lantern_post`, `sun_rays`, `lamp`                                                                                                                                                                                                                                                                       |
| `SPACE`     | `rocket`, `habitat`, `rover`, `dish`, `console`, `pilot_seat`, `lab_tank`                                                                                                                                                                                                                                                                |
| `STAGE`     | `stage_flat`, `stage_lamp`, `truss`, `speaker`, `microphone`, `theatre_seats`                                                                                                                                                                                                                                                            |
| `SKY`       | `planet`                                                                                                                                                                                                                                                                                                                                 |

| Parameter    | Values                    | Default                            | Meaning                                                           |
| ------------ | ------------------------- | ---------------------------------- | ----------------------------------------------------------------- |
| `model`      | see above                 | (needed)                           | Which prop                                                        |
| `params`     | an object                 | the prop's                         | Its own parameters by name: `set.catalog {model}` lists them      |
| `set`        | id or name of a set       | none                               | The set it belongs to: it takes its colours and moves with it     |
| `spot`       | name of a mark of the set | none                               | Stands there and faces the way the mark does                      |
| `location`   | x, y or x, y, z           | the 3D cursor; in a set its middle | Where it stands; with x and y alone it stands on the set's ground |
| `rotation_z` | radians                   | 0                                  | Turn; at 0 its front faces −Y                                     |
| `scale`      | 0.01 … 100                | 1                                  | 1 is the right size                                               |
| `palette`    | as for sets               | `NATURAL`                          | How its colours are graded, outside a set                         |
| `leaves`     | `PICTURES`, `STROKES`     | as its set; `PICTURES`             | How a plant is made: see [leaves](#leaves)                        |
| `light`      | 0 … 100000                | usual for the prop                 | Watts of the lamp of what burns; 0: none                          |
| `colors`     | `{part: "#rrggbb"}`       | none                               | Colours of single parts; the parts are the catalogue's `slots`    |
| `name`       | text                      | the prop's                         | Name of the object                                                |

## Leaves

Trees, bushes, hedges, ivy, ferns, palms and reeds bear leaves in one of two ways:

- `PICTURES`: twigs drawn leaf by leaf ([film-textures.md](film-textures.md), "Leaves") on bent
  cards that grow out of the boughs. Leaves are 6 to 12 cm long, the sky is seen between them, their
  shadows have holes, and light from behind shines through them. This is the default.
- `STROKES`: broad strokes of a brush, as in a painted background. This is the default of a film
  whose look is drawn (`look.set {toon: 2}` and more), and what every set has that was made without
  `leaves`: such a set changes only when `set.update {set, leaves: "PICTURES"}` says so.

What grows where follows from the plant, its colour and the place: firs in the `conifer`, birch
twigs on the `birch`, oak, beech and maple in woods and meadows, maple and chestnut in the street,
olive leaves on trees with flat crowns, blossom on trees in the colour `blossom`. The parameter
`twigs` of a plant names another: `set.prop {model: "broadleaf", params: {twigs: "WILLOW"}}`. The
colour is that of the set's token (`leaf`, `leaf_b`, `needle`), so palettes and hours grade leaves
as they grade everything else.

The season of the set draws them: young and light in spring, turned in autumn, bare twigs with the
last dry leaves in winter (the beech keeps many), snow along the upper sides of boughs and twigs.
Evergreens stay as they are.

A tree is built in one of three ways. All of them draw the same leaves, so that one tree does not
differ in kind from the next:

| `detail` | Where                                                                       | Faces of a tree |
| -------- | --------------------------------------------------------------------------- | --------------- |
| 0        | the 8 trees nearest to a camera spot or a mark, up to 15 m away; `set.prop` | up to 20,000    |
| 1        | all others on the playing area                                              | up to 3,000     |
| 2        | what the set has in its background                                          | up to 300       |

The set decides this once, by its own camera spots: a tree never changes between two frames or two
shots. For a camera that goes close to another tree, put one there with `set.prop`: it is always
built the finest way. Trees under 3 m always have all their boughs.

Grass, flowers and fallen leaves are single blades, petals and leaves in both ways: close to the
lens they hold better than any picture.

With the sun behind a tree its rim glows: light goes from leaf to leaf and comes out on this side,
less the deeper the crown is. What a leaf gets of the sky is that of its piece of the crown, so
leaves that stir do not flicker.

What leaves of pictures cost, next to strokes, measured at 1280 × 720 in standard quality (the
processor's time for each further picture of a shot, mean of the spots `wide` and `medium`, each
measured twice; single measurements differ by a tenth, and `wide` in winter takes a third longer):

| Set                      | Faces             | Strokes | Pictures |        |
| ------------------------ | ----------------- | ------- | -------- | ------ |
| `FOREST`, summer         | 54,200 → 58,700   | 6.6 s   | 7.7 s    | × 1.16 |
| `FOREST`, autumn         | 54,200 → 58,700   | 6.3 s   | 7.5 s    | × 1.18 |
| `FOREST`, winter         | 52,300 → 65,200   | 4.9 s   | 6.3 s    | × 1.29 |
| `FOREST` `BIRCH`, spring | 87,900 → 78,200   | 7.3 s   | 7.6 s    | × 1.04 |
| `MEADOW`                 | 40,700 → 45,300   | 6.3 s   | 6.6 s    | × 1.06 |
| `CITY_STREET`            | 110,000 → 129,900 | 4.4 s   | 5.0 s    | × 1.13 |
| `VILLAGE_STREET`         | 191,800 → 208,200 | 6.0 s   | 6.2 s    | × 1.04 |
| `CASTLE`                 | 82,400 → 83,500   | 5.0 s   | 4.9 s    | × 0.98 |

They take up to 170 MB more memory in a picture, and a project grows by up to 2 MB for the pictures.
The first picture of a shot takes longer than the next ones, up to twice as long as with strokes:
the shade of all trees is drawn once and then kept.

`texture.dress` leaves the pictures of leaves alone and lists them in `had_pictures`.

Ivy on a wall:
`set.dress {set: "Castle", theme: "IVY", where: "ALONG", points: [[-16.5, -14], [-16.5, 3]]}`. The
line runs along the face of the wall with the wall on its left. One plant alone is
`set.prop {model: "creeper", params: {width: 3, height: 2.5}}`.

## The catalogue

`set.catalog` lists the kinds of sets, the palettes, the seasons and how many props there are of
each sort, and the themes of `set.dress`. It reads nothing from the project and changes nothing.

| Parameter  | Values          | Default | Meaning                                                              |
| ---------- | --------------- | ------- | -------------------------------------------------------------------- |
| `kind`     | a kind of set   | none    | Its variants, sizes, seasons and parameters with limits and defaults |
| `model`    | a prop          | none    | Its parameters and parts                                             |
| `props`    | true, false     | false   | Also the list of all props                                           |
| `category` | a sort of props | none    | The props of this sort with their parameters                         |

## An example

A one-minute film plays at a mountain lake by day and in the cabin there in the evening.

1. `set.create {kind: "MOUNTAIN_VALLEY", variant: "LAKE", seed: 2, scene: "1", palette: "GOLDEN"}`
   makes the lake. It returns the marks `door`, `landing_stage`, `meadow` and `path`, and cameras
   for `wide`, `medium`, `low`, `reverse` and `high`.
2. `set.create {kind: "INTERIOR", scene: "2", params: {walls: "PLANKS", evening: true}}` makes its
   living room.
3. `set.prop {model: "barrel", set: "Mountain Valley", spot: "door"}` puts a barrel before the
   cabin, and `set.dress {set: "Mountain Valley", theme: "FLOWERS", spot: "meadow", radius: 6}`
   flowers into the meadow.
4. `set.sky {set: "Mountain Valley", light: "GOLDEN", clouds: 0.6}` lowers the sun. Scene 3 plays at
   the lake by night: `film.scene {number: "3", set: "Mountain Valley"}`, then
   `set.time_of_day {time: "FULL_MOON", id: "3"}`.
5. `film.shots_from_script` puts the characters of each scene on the marks of its set and makes the
   shots; `film.stage {scene: "1", places: [{who: "ANNA", mark: "landing_stage"}]}` says where
   somebody stands ([who stands where](film-editing.md#who-stands-where)).
6. `light_rig.auto` lights everybody in every shot. `light_rig.report` names what is left to mend,
   and `light_rig.add {rig: "CAMPFIRE", subject: "Anna", scene: "3"}` lights her by her fire.

## Limits

- A set stores at most 300,000 faces, at the largest size and density too. Usual sets have 15,000 (a
  room) to 215,000 (an old town). What repeats is instanced: up to 17,000 plants and stones.
- Planning and building take 0.2 seconds (a room) to 4 (a mountain valley), the largest valleys 7.
  Each operator that changes a set plans all of it again and takes as long.
- What sways is placed anew at every frame that is drawn. A frame of a meadow takes about a tenth
  longer than without wind (3.9 against 3.5 seconds at 960 × 540), one of a forest no longer.
- A strewn layer holds 6000 copies, one stroke 3000. Copies lie where they were put in the set: they
  do not go along with a thing that is moved by hand afterwards.
- What people leave behind is laid on level tops between 0.35 and 1.35 m high and on the floor. It
  hangs on no chair and lies in no cupboard, drawer or sink. Cloth is modelled as it lies and does
  not follow what is under it.
- `set.swap` changes pieces, not parts of them: the door of a house in a street belongs to the
  house. `set.swap {what: "house"}` takes another house. What is painted on the faces of an own
  model stays behind; materials and their pictures come along. An own model has at most 200,000
  faces.
- `set.ground` works on land. A street, a square or a river that belongs to the kind stays where the
  kind puts it; its parameters move it.
- The numbers of a kind that do not go together are brought within what the props allow: a birch is
  at most 25 m high, whatever `tree_height` says.
- Windmill sails, the great lens, boats, fish, jellyfish, rover, rocket and mine cart stand still.
  They are objects of their own: animate them.
- Snow is a sheet: nobody sinks into it, and the crowns of trees keep their leaves. Snow that lies
  does not melt by itself; key it with `world.ground_set {at, seconds}`, or take `THAW`.
- Puddles mirror one level of ground in a picture, the one before the camera; on terraces higher or
  lower they mirror the sky.
- To open the curtain of the stage in a shot, make the set with `curtain: 0` and animate the objects
  `Left Curtain` and `Right Curtain`: scale X from 1 to 0.25 while X moves outwards by 0.75 × (half
  the size of the set + 0.3 m), so that the outer edges stay where they hang.
- Lamps that light certain figures alone do so in the film picture (drafts and finals of shots). The
  view one works in and the path tracer let them light everything near them.
- Lamps of rigs are never seen themselves. A candle or a lantern in the picture is a prop.
- `light_rig.auto` takes one to two seconds for a shot. It lights people and animals of the
  character and desk operators, not things.
