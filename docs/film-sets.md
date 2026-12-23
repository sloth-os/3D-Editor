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

| Parameter    | Values                                 | Default                    | Meaning                                                                       |
| ------------ | -------------------------------------- | -------------------------- | ----------------------------------------------------------------------------- |
| `kind`       | see [below](#kinds-of-sets)            | (needed)                   | What place it is                                                              |
| `variant`    | of the kind                            | its first                  | Which version of the kind                                                     |
| `seed`       | 0 … 1000000                            | 1                          | Another seed, another place of the same sort                                  |
| `size`       | metres, within the kind's limits       | the kind's                 | Width of the playing area                                                     |
| `season`     | `SPRING`, `SUMMER`, `AUTUMN`, `WINTER` | `SUMMER`, or the variant's | What grows, its colours, snow                                                 |
| `density`    | 0 … 2                                  | 1                          | How much grows, lies and stands about                                         |
| `age`        | 0 … 1                                  | the kind's                 | New and tidy, or old, worn, overgrown                                         |
| `mist`       | 0 … 1                                  | the kind's                 | Clear air to thick fog                                                        |
| `palette`    | see [colours](#colours)                | `NATURAL`                  | How the colours are graded together                                           |
| `colors`     | 1 to 8 colours `#rrggbb`               | none                       | Key colours every colour is drawn towards, in place of `palette`              |
| `params`     | an object                              | the variant's              | The kind's own parameters by name                                             |
| `name`       | text                                   | the kind's name            | Name of the set, its collection and its root                                  |
| `location`   | x, y, z                                | 0, 0, 0                    | Where its middle lies                                                         |
| `rotation_z` | radians                                | 0                          | Turns the set; its sun turns with it                                          |
| `cameras`    | true, false                            | true                       | Makes a camera at every camera spot                                           |
| `scene`      | number of a script scene               | none                       | The scene that plays in it                                                    |
| `world`      | `AUTO`, `PROJECT`, `SCENE`, `NONE`     | `AUTO`                     | Who gets its sky, sun and mist: the scene when one is named, else the project |

It returns the ids of the collection and the root, how many objects, faces and instances the set
has, its marks `{name, at, yaw, radius, note}` and its camera spots
`{name, at, look, lens, shot, note, camera}`. When the project has no camera yet, the first one of
the set becomes the scene's camera. A wrong name is refused with the names that exist, and nothing
changes.

Sets may lie on top of each other at the origin when each belongs to a scene: a shot sees only its
own. Without scenes, put them apart with `location`.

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
  them are there.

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
| `lamps`    | true, false                        | true       | Street lamps                                                                    |
| `market`   | true, false                        | false      | Market stalls on the square                                                     |
| `bunting`  | true, false                        | false      | Little flags across the street                                                  |
| `vehicles` | true, false                        | false      | Parked cars                                                                     |
| `evening`  | true, false                        | false      | Dusk: windows and lamps are lit                                                 |

### Interior (`INTERIOR`)

A furnished room with real windows, seen from its open side: living room, kitchen, bedroom,
classroom, shop, attic or workshop; small things on tables and shelves, daylight or lamplight. 3 to
18 m wide, 6.4 m unless told otherwise.

| Variant       | What it is                                                                              |
| ------------- | --------------------------------------------------------------------------------------- |
| `LIVING_ROOM` | sofa and armchair at the fireplace, bookshelves, a rug, pictures                        |
| `KITCHEN`     | cupboards with sink and cooker along the back wall, a laid table in the middle          |
| `BEDROOM`     | a bed under the window, wardrobe, night lamps, toys                                     |
| `CLASSROOM`   | rows of desks before the blackboard, tall windows, maps, a globe                        |
| `SHOP`        | an old general store: counter with a till, tall shelves of goods, barrels and sacks     |
| `ATTIC`       | under a gable roof: trunks, boxes, a rocking horse, a round window and one in the slope |
| `WORKSHOP`    | brick walls, a workbench under the tools, shelves, a bicycle in repair                  |

| Parameter      | Values                                              | Default    | Meaning                                                                              |
| -------------- | --------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------ |
| `depth`        | 2.5 … 16                                            | 5          | Depth of the room (m)                                                                |
| `height`       | 2.2 … 6                                             | 2.8        | Height of the room (to the ridge in an attic) (m)                                    |
| `walls`        | `PLAIN`, `WAINSCOT`, `WALLPAPER`, `BRICK`, `PLANKS` | `WAINSCOT` | Walls: painted, with a panelled lower part, papered in stripes, of brick, of boards  |
| `floor`        | `BOARDS`, `TILES`, `FLAGSTONES`                     | `BOARDS`   | Floor                                                                                |
| `ceiling`      | `FLAT`, `BEAMS`, `NONE`                             | `FLAT`     | Ceiling; NONE leaves the room open from above                                        |
| `front_wall`   | true, false                                         | true       | The wall towards the audience: seen from inside only, so cameras may stand behind it |
| `back_windows` | 0 … 4                                               | 2          | Windows in the back wall                                                             |
| `side_windows` | 0 … 5                                               | 2          | Windows in the side wall the sun comes through                                       |
| `curtains`     | `NONE`, `OPEN`, `HALF`                              | `OPEN`     | Curtains                                                                             |
| `fireplace`    | true, false                                         | false      | A fireplace                                                                          |
| `plants`       | 0 … 1                                               | 0.5        | How many plants in pots                                                              |
| `lamps`        | true, false                                         | true       | Lamps in the room; they burn in the evening                                          |
| `evening`      | true, false                                         | false      | Dusk outside, lamplight inside                                                       |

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

| Sort        | Models                                                                                                                                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PLANTS`    | `conifer`, `broadleaf`, `birch`, `palm`, `giant`, `bush`, `fern`, `broad_plant`, `grass`, `flowers`, `creeper`, `potted_plant`                                                                        |
| `GROUND`    | `rock`, `rock_group`, `pebbles`, `log`, `stump`, `mushrooms`, `litter`, `twigs`, `reeds`, `mound`                                                                                                     |
| `BUILDINGS` | `cabin`, `house`, `church`, `room_window`, `room_door`                                                                                                                                                |
| `STREET`    | `street_lamp`, `bench`, `barrel`, `crate`, `market_stall`, `well`, `fountain`, `picket_fence`, `stone_wall`, `hedge`, `flower_tub`, `cart`, `bicycle`, `car`, `line`, `signpost`, `post_box`, `sacks` |
| `COUNTRY`   | `cloud`, `stone_bridge`, `windmill`, `windmill_sails`, `hay`, `boat`, `jetty`, `beehives`, `footbridge`, `rail_fence`                                                                                 |
| `FURNITURE` | `table`, `chair`, `sofa`, `bed`, `cabinet`, `bookshelf`, `fireplace`, `blackboard`, `school_desk`, `counter`, `shop_shelf`, `workbench`, `trunk`, `rug`                                               |
| `KITCHEN`   | `kitchen_unit`, `stove`, `fridge`, `tableware`                                                                                                                                                        |
| `THINGS`    | `tool_board`, `ladder`, `boxes`, `rocking_horse`, `thing`, `picture`, `wall_clock`, `wall_shelf`                                                                                                      |
| `LAMPS`     | `lamp`                                                                                                                                                                                                |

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
| `colors`     | `{part: "#rrggbb"}`       | none                               | Colours of single parts; the parts are the catalogue's `slots`    |
| `name`       | text                      | the prop's                         | Name of the object                                                |

## The catalogue

`set.catalog` lists the kinds of sets, the palettes, the seasons and how many props there are of
each sort. It reads nothing from the project and changes nothing.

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
   cabin.
4. `film.shots_from_script` puts the characters of each scene on the marks of its set and makes the
   shots; `film.stage {scene: "1", places: [{who: "ANNA", mark: "landing_stage"}]}` says where
   somebody stands ([who stands where](film-editing.md#who-stands-where)).

## Limits

- A set stores at most 300,000 faces, at the largest size and density too. Usual sets have 15,000 (a
  room) to 215,000 (an old town). What repeats is instanced: up to 17,000 plants and stones.
- Planning and building take 0.2 seconds (a room) to 4 (a mountain valley), the largest valleys 8.
- Changing a set's parameters means making a new one: delete its collection and call `set.create`
  again with the same seed. What was moved by hand is not carried over.
- The numbers of a kind that do not go together are brought within what the props allow: a birch is
  at most 25 m high, whatever `tree_height` says.
- Windmill sails stand still. They are an object of their own: keyframe its rotation about Y.
- Rigs of lights and changing the time of day of a set that stands are not built yet: `evening` and
  `season` are chosen when the set is made.
