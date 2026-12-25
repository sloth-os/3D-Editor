# Effects

Particles that play by themselves (weather, fire and smoke, sparks, magic, emitters of one's own),
wind, moving water with boats on it, cloth, ropes and soft things, and swarms of lights that act.
Code: `packages/core/src/fx`; the renderer's part is `packages/core/src/render/sprites.ts`, the
viewport's `apps/web/src/viewport/sprites.ts`; operators: `fx.*`.

Part of [making an animated film](film.md).

## What there is

An effect is an empty in the scene that carries **emitters**, and often a light that flickers with
it. `fx.add` makes one from a preset by name; it is then moved, keyframed, parented, hidden and
duplicated like any object. Nothing is simulated and nothing is stored per frame: where a particle
is follows from the settings, the seed and the frame alone. So a shot can start at frame 900 at
once, frames can be rendered in any order and on several machines, and the same scene always gives
the same picture.

Particles are drawn as soft sprites, squares that face the camera with a shape computed in them, or
as copies of objects. Smoke is lit by the lamps and the world, with a bright and a dark side; the
tongues of a fire add up their heat before it is coloured, so that a fire is one burning body; where
smoke meets the ground or a wall it fades instead of being cut off.

## A campfire in the rain

```jsonc
// fx.add: a fire in front of the hut, one and a half times as large
{ "preset": "campfire", "location": [2, -1, 0], "scale": 1.5 }
// fx.add: rain in every shot, slanted by the wind; it stays out of the hut by itself
{ "preset": "rain", "wind": [2, 0, 0], "intensity": 1.3 }
// fx.add: a torch in a hand, with its light
{ "preset": "torch", "object": "Rig", "bone": "hand.R" }
// fx.update: larger flames, everything else as it was
{ "effect": "Campfire", "emitters": { "Flames": { "size": 0.26 } } }
// fx.add: the barrel goes up at frame 120
{ "preset": "explosion", "location": [6, 3, 0], "frame": 120, "scale": 2 }
```

Then render a frame and look at it. `fx.describe` with `effect` and `frame` says how many particles
there are and which box in the world they fill, which helps to place the camera.

## Presets

ONCE happens at `frame` and is over by itself. ON runs always, or from `frame` for `length` frames.
AROUND fills the air around whichever camera looks. Sizes are at `scale` 1 and intensity 1.

| Preset           | Kind   | What it shows                                                                                                                                                          | Size                                                                  |
| ---------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `campfire`       | ON     | A fire of about a metre with thin smoke, flying sparks and a flickering light. Lay logs under it                                                                       | flames 1.1 m high, 0.5 m wide; smoke to 4 m                           |
| `fire`           | ON     | Flames over an area (`area`), or all over an object (`surface`): a burning roof, a line of fire, a wreck                                                               | flames 1.6 m high; smoke to 7 m                                       |
| `torch`          | ON     | The flame at the end of a torch; it trails behind when the torch moves. Attach it with `object` or `bone`                                                              | flame 0.4 m high                                                      |
| `candle`         | ON     | A small steady flame with a warm light. Put it on the wick (`object` with anchor TOP)                                                                                  | flame 4 cm high                                                       |
| `thruster`       | ON     | A jet of flame with a trail of smoke: rockets, jet packs. It shoots along `direction` (down by itself)                                                                 | jet 1.5 m long, 0.3 m wide                                            |
| `sparks`         | ON     | A spray of sparks that bounce: a grinder, a broken cable, two swords. `length` 3 makes one shower                                                                      | spray of 1.5 m                                                        |
| `explosion`      | ONCE   | Flash, fireball, dark smoke, sparks, flying debris with trails of smoke, a ring of dust on the ground and a flash of light                                             | fireball 3 m high; debris to 10 m; smoke to 7 m                       |
| `fireworks`      | ON     | Rockets that climb and burst into slowly falling stars, one after the other in three colours, each with its flash of light. Set `frame` and `length` or let them go on | bursts 26 m up and 18 m wide: keep the camera 40 m away, or use scale |
| `chimney_smoke`  | ON     | A soft column of smoke that bends with the `wind`                                                                                                                      | column 6 m high, 1.5 m wide at its end                                |
| `steam`          | ON     | White wisps that rise and vanish: a hot cup, a pot, a grate in the street (scale 4)                                                                                    | wisps 0.5 m high from an opening of 8 cm                              |
| `exhaust`        | ON     | Puffs from the pipe of a car or an old engine, blown out along `direction` (+Y by itself)                                                                              | plume 1.5 m long                                                      |
| `poof`           | ONCE   | A cartoon cloud with a few stars: something appears, vanishes or changes                                                                                               | cloud 1.6 m across                                                    |
| `footstep_dust`  | ONCE   | The small puff of a step or a jump on dry ground. Put it where the foot lands, at that frame                                                                           | puff 0.6 m wide                                                       |
| `impact_dust`    | ONCE   | Something heavy lands: a ring of dust, thrown sand and small stones                                                                                                    | ring 3 m wide                                                         |
| `splash`         | ONCE   | Something falls into water: a crown of water with fingers that throw off drops, a column after it, foam and rings. Put it at the surface                               | crown 0.7 m high and 1.3 m wide, drops to 1.2 m, rings 3.6 m wide     |
| `fountain`       | ON     | Jets of clear water that rise together, bend over and break into drops, with fine spray, foam and rings where they land. Wants a basin                                 | jet 1.8 m high, falls within 0.9 m                                    |
| `water_rings`    | ONCE   | A step, a drop, a fish, a stone thrown gently: rings that run out over the water, and a few drops. One for each step, at the surface, at that frame                    | rings 1.6 m wide, drops 0.25 m high                                   |
| `waterfall_mist` | ON     | The cloud of spray at the foot of a fall, as wide as `area`                                                                                                            | spray 2.5 m high                                                      |
| `bubbles`        | ON     | Soap bubbles that drift and shimmer; under water they rise faster (`scale` 0.5)                                                                                        | bubbles of 3 to 12 cm, rising 3 m                                     |
| `rain`           | AROUND | Steady rain with splashes on the ground and on roofs, none under them. `wind` slants it                                                                                | the air within 12 m of the camera                                     |
| `downpour`       | AROUND | Heavy rain, blown aslant, with spray over the ground                                                                                                                   | the air within 12 m of the camera                                     |
| `snow`           | AROUND | Quiet snowfall in large flakes, none under roofs. `wind` drives it                                                                                                     | the air within 9 m of the camera                                      |
| `blizzard`       | AROUND | Driving snow with drifting veils that hide the distance. It blows along `wind` (+X by itself)                                                                          | the air within 12 m of the camera                                     |
| `sand`           | AROUND | Sand and dust driven over the ground by a dry wind (+X by itself)                                                                                                      | the air within 12 m of the camera                                     |
| `dust_motes`     | AROUND | Specks that float in the light of a room or a forest; they are bright where light falls on them                                                                        | the air within 4 m of the camera                                      |
| `fog_wisps`      | AROUND | Low wisps of fog that creep over the ground: a moor at dawn, a graveyard, dry ice (color, scale 0.4)                                                                   | a layer 1 m deep within 15 m of the camera                            |
| `embers`         | AROUND | Glowing bits that drift through the whole scene: near a battle, a burning town, a forge                                                                                | the air within 7 m of the camera                                      |
| `fireflies`      | AROUND | Lights that wander over a meadow at night and go on and off                                                                                                            | the lowest 2 m within 10 m of the camera                              |
| `leaves`         | AROUND | Autumn leaves that turn over as they fall, and others that lie on the ground already                                                                                   | the air within 9 m of the camera                                      |
| `petals`         | AROUND | Blossom petals on a light wind, and some on the ground                                                                                                                 | the air within 8 m of the camera                                      |
| `speed_lines`    | AROUND | White lines that rush past: a chase, a dive, a charge. They come along `direction` (towards the camera by itself)                                                      | the air within 10 m of the camera                                     |
| `star_field`     | AROUND | A night sky of twinkling stars. Give the world a dark colour and no environment picture                                                                                | the whole sky                                                         |
| `magic_sparkles` | ON     | Glints that come and go around something, or all over it (`surface`): a spell, a treasure, a fairy                                                                     | a ball 1 m across                                                     |
| `magic_swirl`    | ON     | Ribbons of light that wind upwards around something, as tall as a person                                                                                               | a spiral 1.3 m wide and 2.2 m high                                    |
| `portal`         | ON     | A ring of fire and light with a swirling veil in it, as a door to elsewhere. It faces `direction` (−Y by itself)                                                       | a ring 2.2 m across; its middle is at the location                    |
| `confetti`       | ONCE   | Coloured paper shot up twice from one place; it flutters down and stays on the ground                                                                                  | shot 4 m high, falls within 3 m                                       |

## Operators

### `fx.add`

| Parameter   | Meaning                                                                                                                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preset`    | Which effect                                                                                                                                                                                         |
| `name`      | Name of the object that carries it                                                                                                                                                                   |
| `location`  | Where, world metres (default the origin; no meaning for AROUND). With `object`: metres from the anchor, along the object's axes                                                                      |
| `object`    | Object it is attached to and moves with (id or name): a torch, a car, a cup                                                                                                                          |
| `bone`      | With `object` an armature: the bone it is attached to, at its tail                                                                                                                                   |
| `anchor`    | With `object`: at its origin or on top of its mesh (AUTO: what suits, a chimney's top)                                                                                                               |
| `surface`   | With `object`: from its whole surface, also a moving character’s (fire, campfire, steam, magic_sparkles)                                                                                             |
| `camera`    | speed_lines: the camera they rush towards (default: the active one); or give `direction`                                                                                                             |
| `scale`     | Size: 3 is three times as large and slower, as large things are; 1 as described                                                                                                                      |
| `frame`     | Scene frame at which it starts or, for ONCE effects, happens (default: the current frame). null: effects ON and AROUND have always been running, so that smoke is in the air at once (their default) |
| `length`    | Frames it goes on for, from `frame` (null: without end). ONCE effects end by themselves                                                                                                              |
| `intensity` | How much of it: 0.3 a drizzle, 1 as described, 3 very dense. The size is `scale`                                                                                                                     |
| `color`     | Scene-linear rgb instead of its own colour: of the flames and their light, the smoke, the glints, the drops                                                                                          |
| `seed`      | Another seed, another variation                                                                                                                                                                      |
| `area`      | Width and depth in metres, for the presets that cover an area (fire, waterfall_mist)                                                                                                                 |
| `wind`      | Wind in m/s, world axes: [3, 0, 0] slants rain and bends smoke to +X; 10 is a storm                                                                                                                  |
| `light`     | Whether it brings its light along, if it has one (default true)                                                                                                                                      |
| `direction` | Where it points (thruster, exhaust, sparks, portal, speed_lines), world axes, or the object's when it is attached to one                                                                             |
| `set`       | Set it belongs to; see [the set of an effect](#the-set-of-an-effect)                                                                                                                                 |
| `scene`     | Number of the script scene it is seen in alone, or several; see [effects of one scene](#effects-of-one-scene)                                                                                        |
| `emitters`  | Single settings of its emitters by the emitter's name, over the preset's (fx.describe lists both), e.g. {"Flames": {"size": 0.3}}; null takes back what was changed; a new name adds an emitter      |

It returns the id of the effect, its place, size, first and last frame, the names of its emitters,
the most particles it has at once, its light, and warnings.

### `fx.update`

Changes an effect; what is not given stays. The emitters and the light are made again from the
preset, and what was changed of single emitters is laid over them. It takes `frame`, `length`,
`intensity`, `color`, `seed`, `area`, `wind`, `light`, `direction` and `emitters` as `fx.add` does,
and:

| Parameter  | Meaning                                              |
| ---------- | ---------------------------------------------------- |
| `effect`   | The effect: id or name of the object that carries it |
| `preset`   | Another effect in its place                          |
| `location` | New place, in the space of what it is attached to    |
| `scale`    | New size in the world                                |
| `set`      | Another set; null: none                              |
| `scene`    | Other scenes it is seen in alone; null: all          |

### `fx.remove`

Removes the effects `effects` (ids or names) with their lights, the animation of these and the
hidden pieces of stone; also cloths, ropes, swarms and moving waters. A still water that was
replaced and a thing that hung on a rope are seen again; an object that was made soft or cloth
stays, hard.

### `fx.describe`

Reads only. Without parameters it lists the presets and the effects of the scene; with `preset` the
settings of its emitters; with `effect`, or any object with emitters, how it is set and what is seen
of it at `frame`.

### `fx.emitter`

| Parameter  | Meaning                                                |
| ---------- | ------------------------------------------------------ |
| `object`   | Object that carries it: id or name                     |
| `emitter`  | Name of the emitter, new or existing                   |
| `settings` | Settings to change                                     |
| `reset`    | Start from the defaults instead of its settings so far |
| `remove`   | Remove the emitter                                     |

## Settings of an emitter

Lengths are metres, speeds metres per second, colours scene-linear. An emitter with a `scale` makes
everything larger, also its speeds, and slower by the square root, as large things are. A setting
that is a number can be keyframed on the object: the path is `particle_systems["Flames"].rate`; a
particle keeps the settings it was born with.

### Births

| Setting           | Meaning                                                                                      | Default |
| ----------------- | -------------------------------------------------------------------------------------------- | ------- |
| `rate`            | Particles born per second (with source.on TRAIL: per second of each particle it follows)     | `0`     |
| `bursts`          | Particles born all at once, on top of the rate: [{frame, count, repeat, every}]              | `[]`    |
| `frame_start`     | First scene frame of births; null: it has always been running (smoke is already in the air)  | `null`  |
| `frame_end`       | Frame at which births stop; null: never                                                      | `null`  |
| `lifetime`        | Seconds a particle lives. VIEW and SKY: seconds until it comes again elsewhere (0: it stays) | `2`     |
| `lifetime_random` | Share by which a life may be shorter                                                         | `0.3`   |
| `source`          | Born from the particles of another emitter (sparks behind a rocket, its burst) instead       | `null`  |
| `seed`            | Same seed and settings, same particles                                                       | `0`     |

### Place

| Setting     | Meaning                                                                                                                                                                                                                                                           | Default         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `emit_from` | Where they are born: POINT, BOX, SPHERE or DISC (in the XY plane) of size `extent`; SURFACE or VOLUME of the object's mesh; VIEW: everywhere in a box of size `extent` around whichever camera looks (weather); SKY: far away in the sky above the camera (stars) | `"POINT"`       |
| `extent`    | Half size (BOX) or radii (SPHERE, DISC) in x, y, z; VIEW: edges of the box                                                                                                                                                                                        | `[0.5,0.5,0.5]` |
| `fill`      | SPHERE, DISC: 1 = anywhere inside, 0 = on the outside only (a ring, a shell)                                                                                                                                                                                      | `1`             |
| `mesh_of`   | SURFACE, VOLUME: id or name of another object whose mesh is meant ('': the object's own)                                                                                                                                                                          | `""`            |
| `offset`    | Moves the place of birth, along the object's axes                                                                                                                                                                                                                 | `[0,0,0]`       |
| `arms`      | SPHERE, DISC: births come from this many points of the outside, evenly spaced (0: from all)                                                                                                                                                                       | `0`             |
| `arm_speed` | How fast these points go round (radians per second)                                                                                                                                                                                                               | `0`             |
| `count`     | VIEW, SKY: particles there at once                                                                                                                                                                                                                                | `500`           |
| `shelter`   | VIEW: none under roofs and indoors (whatever stands still covers)                                                                                                                                                                                                 | `false`         |
| `on_ground` | VIEW: they lie on the ground and on roofs, offset[2] above                                                                                                                                                                                                        | `false`         |

### Start and flight

| Setting            | Meaning                                                                                  | Default   |
| ------------------ | ---------------------------------------------------------------------------------------- | --------- |
| `velocity`         | Start velocity (m/s) along the object's axes; VIEW: how they drift                       | `[0,0,0]` |
| `spread`           | Half angle (radians) of the cone around `velocity`                                       | `0`       |
| `speed`            | Start speed (m/s) outwards: from the middle of the shape, off the surface                | `0`       |
| `speed_random`     | Share by which a particle may start slower                                               | `0.3`     |
| `inherit_velocity` | Share of the velocity of the emitter (or of the particle it is born from) it starts with | `0`       |
| `follow`           | The particles move along with the emitter instead of staying behind                      | `false`   |
| `gravity`          | Share of the scene's gravity; negative: it rises                                         | `0`       |
| `drag`             | How fast it takes the speed of the air (1/s)                                             | `0`       |
| `wind`             | Speed of the air (m/s, world axes); needs drag. VIEW: added to the drift                 | `[0,0,0]` |
| `turbulence`       | How fast eddies carry it aside (m/s)                                                     | `0`       |
| `turbulence_size`  | Size of the eddies (m)                                                                   | `1`       |
| `turbulence_speed` | How fast the eddies change (per second)                                                  | `0.3`     |
| `orbit`            | Turns around the object's Z axis (radians per second)                                    | `0`       |
| `pull`             | Drawn towards that axis, by this share per second (< 0: away)                            | `0`       |
| `sway`             | Swings from side to side by this many metres, as leaves do                               | `0`       |
| `sway_rate`        | Swings per second                                                                        | `0.5`     |

### Ground

| Setting    | Meaning                                                                                     | Default    |
| ---------- | ------------------------------------------------------------------------------------------- | ---------- |
| `collide`  | What it meets: PLANE, the height `ground`; SCENE, the top surfaces of whatever stands still | `"NONE"`   |
| `ground`   | PLANE: height of the ground (world z)                                                       | `0`        |
| `bounce`   | Share of its speed it keeps when it bounces                                                 | `0.4`      |
| `friction` | Share of its speed along the ground it loses there                                          | `0.3`      |
| `on_hit`   | BOUNCE (a few times, then it lies), STICK (lies at once) or DIE (is gone)                   | `"BOUNCE"` |

### Picture

| Setting             | Meaning                                                                                   | Default                 |
| ------------------- | ----------------------------------------------------------------------------------------- | ----------------------- |
| `draw`              | SPRITES (soft pictures of `shape`), OBJECTS (copies of `objects`) or NONE (only a source) | `"SPRITES"`             |
| `shape`             | What a sprite shows                                                                       | `"SOFT"`                |
| `size`              | Half width of a sprite (m); OBJECTS: factor on their size                                 | `0.05`                  |
| `size_random`       | Share by which a particle may be smaller                                                  | `0.4`                   |
| `size_over_life`    | Factors on the size, evenly spread over its life, e.g. [0.3, 1, 0]                        | `[1]`                   |
| `aspect`            | FLAME: height over width                                                                  | `1.6`                   |
| `stretch`           | SPARK, STREAK, DROP: seconds of its motion it is drawn over                               | `0.02`                  |
| `spin`              | Turns by up to this (radians per second), either way                                      | `0`                     |
| `flat`              | The sprites lie in the object's XY plane (rings) instead of facing the viewer             | `false`                 |
| `colors`            | Colours, scene-linear rgb: over its life, evenly spread, or one of them each (color_mode) | `[[1,1,1]]`             |
| `color_mode`        | LIFE: it goes through the colours; PICK: it keeps one                                     | `"LIFE"`                |
| `color_random`      | Share by which a particle may be darker                                                   | `0`                     |
| `opacity`           | Opacity at its strongest                                                                  | `1`                     |
| `opacity_over_life` | Factors on the opacity over its life, e.g. [0, 1, 0]                                      | `[0,1,1,0]`             |
| `ragged`            | SMOKE, MIST, FLAME: from smooth (0) to torn edges (1)                                     | `0.5`                   |
| `emission`          | Light it gives, as a factor on its colour                                                 | `0`                     |
| `heat_over_life`    | FLAME and glowing SMOKE: how hot it is over its life (0: no glow)                         | `[0]`                   |
| `heat_colors`       | Colours of heat from cold to hot, scene-linear rgb, before `emission`                     | dark red to pale yellow |
| `lit`               | How much the scene's lights shade it: 0 its own colour … 1                                | `1`                     |
| `blend`             | ALPHA covers what is behind it, ADD only adds light                                       | `"ALPHA"`               |
| `softness`          | Metres over which it fades where it meets a surface                                       | `0.1`                   |
| `twinkle`           | How much it blinks: 0 not … 1 goes out in between                                         | `0`                     |
| `twinkle_rate`      | Blinks per second                                                                         | `1`                     |

### Copies of objects

| Setting   | Meaning                                                                                   | Default |
| --------- | ----------------------------------------------------------------------------------------- | ------- |
| `objects` | OBJECTS: ids (or names) of objects or collections; each particle is a copy of one of them | `[]`    |
| `tumble`  | OBJECTS, LEAF, PETAL, PAPER: how fast it turns over (radians per second)                  | `0`     |
| `settle`  | OBJECTS: comes to lie flat on the ground (leaves, coins, paper)                           | `false` |

## Weather

Rain and snow fill the whole world, but only the box around the camera is drawn: its particles
repeat like tiles, and every camera gets the copies nearest to it. The number of particles is
therefore the same in a room and in a landscape, and two shots of one moment see the same drops. The
box fades at its edges, and drops right in front of the lens fade too.

What stands still in the scene keeps the rain out: roofs, awnings, trees, whole houses, along the
way the rain falls, also when wind slants it. Things that move do not (a car that drives through the
rain is rained into). Splashes and ripples lie on the ground, on the roofs and on the level of a
moving water; without a ground there are none.

## The set of an effect

A film has several sets, and they may stand at the same place of the scene; a shot shows only the
sets it plays in. What the `fx.*` operators add belongs to a set and is seen with it: a fire in the
hollow does not burn in the lamp room. Without being told, it belongs to

1. the set of the object it is attached to, lies on or is worn by,
2. else the set whose ground its place is on; where several stand there, the one that the shot at
   its `frame` plays in,
3. else none, and it is seen in every scene.

Rain, snow and the other AROUND effects fill whatever the camera looks at: with two sets or more
they belong to none until `set` names one, and a warning says so. `set` names another one, `null`
none; `fx.update` and `fx.cloth_update` move it later. What `fx.add`, `fx.cloth_add`, `fx.rope_add`
and `fx.swarm` return names the set.

### Effects of one scene

Two scenes of the script may play in one set: the island in the storm, and at dawn. `scene` of
`fx.add`, `fx.update` and `fx.swarm` keeps an effect to the scenes named, by their numbers:

```jsonc
// fx.add: the rain of scene 1 does not fall in the others
{ "preset": "downpour", "scene": "1" }
// fx.add: in two scenes, from its first frame on
{ "preset": "campfire", "location": [2, 0, 0], "scene": ["3", "5"] }
```

- It is seen, lights and casts shadows in the shots of these scenes alone. Without a shot (in the
  viewport of the 3D workspaces) everything is there.
- Without `set` it belongs to the set these scenes play in, to none when they play in several.
- What happens once begins where the first shot of the scene does, unless `frame` says when.

`film.scene {number, only}` does the same for any object, with all that hangs from it: a boat, a
lamp, a cloth, a moving water ([film.scene](film-editing.md#breakdown-cast-and-scenes)).

## Wind

One wind blows through the whole scene. Cloth, ropes, smoke, snow and leaves go with it, the plants
of sets sway in it, waters made afterwards run with it. It is an object, `Wind`, whose arrow is its
direction; its gusts travel with it over the scene, so that a gust reaches one flag after the other.

```jsonc
// fx.wind: a storm towards +X
{ "wind": "STORM", "heading": 0 }
// fx.wind: from frame 900 it dies down within four seconds, and so do the plants of the hollow
{ "wind": "CALM", "frame": 900, "over": 96, "sets": ["Hollow"] }
```

### `fx.wind`

| Parameter   | Meaning                                                                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wind`      | How strong it is; `speed` and `gusts` change it (CALM, BREEZE, WIND, STORM) (default BREEZE)                                                       |
| `heading`   | Where it blows to: degrees from +X towards +Y (90: +Y, 180: −X) (default 0)                                                                        |
| `rise`      | Degrees upwards (default 0)                                                                                                                        |
| `speed`     | Metres per second                                                                                                                                  |
| `gusts`     | 0 even … 1 it comes and goes                                                                                                                       |
| `gust_size` | Size of the gusts (m) (default 9)                                                                                                                  |
| `seed`      | Another number: another one of its kind (default 0)                                                                                                |
| `sets`      | Sets whose plants sway in it too: true all, false none, or their names (default true)                                                              |
| `frame`     | Frame from which it blows so (keyed); before it the wind stays as it was. For a storm in one scene and a calm in the next, name the `sets` of each |
| `over`      | With `frame`: frames in which it changes; 0 at once (a cut) (default 0)                                                                            |
| `field`     | Add a field at `location` in place of the wind of the scene (FORCE, VORTEX, TURBULENCE, DRAG, WIND)                                                |
| `location`  | With `field`: where it is                                                                                                                          |
| `strength`  | With `field`: push in m/s² (DRAG: 1/s, WIND: m/s); default 10 (DRAG 2)                                                                             |
| `reach`     | With `field`: metres to where it ends (0: endless) (default 5)                                                                                     |
| `parent`    | With `field`: object it goes along with                                                                                                            |
| `name`      | Name of the object                                                                                                                                 |
| `remove`    | Take the wind of the scene away (default false)                                                                                                    |

In code `windAt(doc, point, frame)` gives the wind (m/s) at a place and time, the same that moves
the cloth: hair, grass or a boat of one's own can follow it.

## Moving water

`fx.ocean_add` makes a sea, a lake, a pond or a river that moves. The waves are a sum of many
running waves, so any frame is worked out at once. They lie down towards a shore, and where they
break they leave foam. The water is dark where it is deep, light over shallow ground and through
thin crests; it mirrors the sky and what stands in it.

| Water    | What it is                                                                 |
| -------- | -------------------------------------------------------------------------- |
| `CALM`   | Long, low swell of 0.2 m, a little surf: a summer morning, a bay           |
| `BREEZE` | Waves of 0.6 m, a white crest here and there                               |
| `ROUGH`  | Waves of 1.8 m with white crests                                           |
| `STORM`  | Dark walls of water, 3.6 m from trough to crest, foam on every other crest |
| `LAKE`   | Small waves of 6 cm, no foam: a lake, a quiet harbour                      |
| `POND`   | Nearly a mirror                                                            |
| `RIVER`  | Water that streams, with small waves and flakes of foam at its banks       |

```jsonc
// fx.ocean_add: the still water of the island becomes a storm; the boat rides it
{ "kind": "STORM", "set": "Island", "floats": ["Rowing Boat"] }
// fx.ocean_add: a mesh that lies in a river bed streams towards +X
{ "kind": "RIVER", "surface": "River", "flow": [1.2, 0] }
// fx.add: a step into the pond
{ "preset": "water_rings", "location": [2, 1, 0], "frame": 48 }
```

A storm that grows: key `modifiers["Ocean"].height`, `.foam`, `.ripples` and `.surf` of the water.

### `fx.ocean_add`

| Parameter  | Meaning                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `kind`     | What water it is; the numbers below change it (CALM, BREEZE, ROUGH, STORM, LAKE, POND, RIVER) (default BREEZE) |
| `name`     | Name of the object                                                                                             |
| `set`      | Set (id of its collection or root, or its name) whose still water it replaces                                  |
| `surface`  | Object whose own surface becomes the water, with its outline (a flat, finely divided mesh)                     |
| `level`    | Height of the still water (default 0, or the set’s)                                                            |
| `location` | Middle of an open water, where it is finest (default: where things stand in it)                                |
| `focus`    | More places where it has to be fine: cameras, boats (names), e.g. a boat far out                               |
| `floats`   | Objects that ride it from now on (fx.float)                                                                    |
| `height`   | Height of the higher waves, trough to crest (m)                                                                |
| `length`   | From crest to crest of the main waves (m)                                                                      |
| `heading`  | Where the waves run to, degrees from +X towards +Y (90: +Y); default: with the wind if there is one            |
| `chop`     | 0 round … 1 sharp crests                                                                                       |
| `ripples`  | Small ripples: 0 glass … 1 a stiff wind                                                                        |
| `foam`     | White crests: 0 none … 1 everywhere                                                                            |
| `surf`     | Height of the surf that runs onto shores (m)                                                                   |
| `flow`     | Stream in m/s along x and y, for rivers and tides                                                              |
| `deep`     | Colour of the deep water, scene-linear rgb (dark: [0.006, 0.028, 0.04])                                        |
| `shallow`  | Colour over shallow ground and of light through crests, scene-linear                                           |
| `clarity`  | Depth at which the ground is no longer seen (m)                                                                |
| `speed`    | 1 as in nature; 0.7 makes the water look larger                                                                |
| `seed`     | Another number: another one of its kind                                                                        |

### `fx.ocean_update`

Changes a water; what is not given stays. It takes the numbers of `fx.ocean_add`, and:

| Parameter | Meaning                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------- |
| `water`   | The water (id or name); not needed when there is only one                                      |
| `kind`    | Make it another water; numbers given here stay (CALM, BREEZE, ROUGH, STORM, LAKE, POND, RIVER) |
| `refresh` | Look again for shores, rocks and posts (default false)                                         |
| `focus`   | Places where it has to be fine besides the shore                                               |

### `fx.float`

A boat goes where its keys take it; height, roll and pitch come from the waves under its hull.
Whoever stands or sits in it in a scene comes along ([On board](film-editing.md#on-board)), and so
does what is parented to it.

| Parameter | Meaning                                                                                 |
| --------- | --------------------------------------------------------------------------------------- |
| `objects` | What floats (ids or names; for a boat its root) (needed)                                |
| `water`   | The water; not needed when there is only one                                            |
| `length`  | Length of the hull (m), default measured                                                |
| `width`   | Width of the hull (m), default measured                                                 |
| `tilt`    | How far it follows the slope of the waves: 0 stays level, 0.85 (default), 1 like a leaf |
| `drift`   | How far the water carries it to and fro: 0 anchored fast … 1 free (default 0.35)        |
| `wake`    | Whether it leaves a wake where it moves (default true)                                  |
| `remove`  | Take it off the water again: it stands where its keys say (default false)               |

## Cloth

Cloth hangs from where it is held, lies on things, swings with who wears it and flies in the wind.
It is worked out in small steps from its first frame on. States are kept, so any frame is exact,
however it is reached: the first look at a late frame takes the time of the frames before it. For a
shot late in a long film give `start` a frame shortly before it.

| Preset       | What it is                                          |
| ------------ | --------------------------------------------------- |
| `FLAG`       | A flag on a pole                                    |
| `PENNANT`    | A flag with two tails                               |
| `BANNER`     | A banner that hangs from its top                    |
| `CURTAIN`    | A curtain in folds                                  |
| `TABLECLOTH` | A cloth over `on`                                   |
| `BLANKET`    | A blanket over `on`: a bed, a sofa, somebody asleep |
| `SAIL`       | A square sail on a yard                             |
| `JIB`        | A three-cornered sail on a mast                     |
| `LAUNDRY`    | Washing on a line                                   |
| `COAT`       | A wide coat for `wearer`                            |
| `CAPE`       | A cape for `wearer`                                 |
| `SKIRT`      | A skirt for `wearer`                                |
| `SCARF`      | A scarf for `wearer`                                |
| `CUSTOM`     | `object`, held where `pin` says                     |

```jsonc
// fx.cloth_add: a wide coat and a scarf; both follow every animation of the character
{ "preset": "COAT", "wearer": "Mira", "length": 0.75, "width": 0.3 }
{ "preset": "SCARF", "wearer": "Mira", "color": [0.7, 0.05, 0.04] }
// fx.cloth_add: washing between two posts
{ "preset": "LAUNDRY", "location": [0, 0, 2], "to": [4, 1, 2], "pieces": ["SHEET", "SHIRT", "TROUSERS"] }
// fx.cloth_add: a cloth over the table
{ "preset": "TABLECLOTH", "on": "Table", "fabric": "COTTON" }
```

When who wears it is put somewhere else from one frame to the next (a cut between two scenes), the
cloth goes along as it hangs.

### `fx.cloth_add`

| Parameter   | Meaning                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `preset`    | What it is (FLAG, PENNANT, BANNER, CURTAIN, TABLECLOTH, BLANKET, SAIL, JIB, LAUNDRY, COAT, CAPE, SKIRT, SCARF, CUSTOM) (needed)             |
| `name`      | Name of the object                                                                                                                          |
| `location`  | Where it is held: a flag the top of its pole, a curtain the middle of its rail, a jib the top of the mast, washing the left end of its line |
| `facing`    | Degrees it is turned about Z; at 0 its width runs along +X (default 0)                                                                      |
| `size`      | Width and height (lying cloths: depth) in metres; LAUNDRY: length of the line, any                                                          |
| `to`        | LAUNDRY: the other end of the line, in place of facing and size                                                                             |
| `pieces`    | LAUNDRY: what hangs there, from left to right                                                                                               |
| `pole`      | FLAG, PENNANT: add the pole down to the ground; LAUNDRY: the line; BANNER, SAIL: the rod on top (default true)                              |
| `on`        | TABLECLOTH, BLANKET: the object it is laid over                                                                                             |
| `round`     | TABLECLOTH: a round one (default false)                                                                                                     |
| `wearer`    | COAT, CAPE, SKIRT, SCARF: the character                                                                                                     |
| `length`    | Clothes: how long, 0 waist (cape: neck) … 1 ankles                                                                                          |
| `width`     | Clothes: how far the hem stands off the body (m)                                                                                            |
| `object`    | CUSTOM: mesh object that becomes cloth (finely divided)                                                                                     |
| `pin`       | CUSTOM: which side or corners are held (NONE, TOP, BOTTOM, TOP_AND_BOTTOM, LEFT, RIGHT, SIDES, TOP_CORNERS, CORNERS) (default TOP)          |
| `pin_group` | CUSTOM: vertex group with how firmly each point is held                                                                                     |
| `parent`    | What it goes along with: a boat, a mast (it stays where it is put)                                                                          |
| `set`       | Set it belongs to; see [the set of an effect](#the-set-of-an-effect)                                                                        |
| `touches`   | Objects it lies against besides: a mast, a sofa, a character                                                                                |
| `color`     | Colour, scene-linear rgb                                                                                                                    |
| `fineness`  | 2: faces half as large, four times the work (default 1)                                                                                     |
| `fabric`    | What it is made of: light and soft to heavy and stiff (SILK, COTTON, WOOL, CANVAS, LEATHER)                                                 |
| `weight`    | kg for a square metre                                                                                                                       |
| `stiffness` | Resistance to folding                                                                                                                       |
| `wind`      | How much of the wind it catches (default 1)                                                                                                 |
| `loose`     | Farthest any point goes from where it would be without simulation (m); 0: anywhere                                                          |
| `thickness` | Distance it keeps from other things (m)                                                                                                     |
| `floor`     | Height of a flat floor (world z); null: none                                                                                                |
| `self`      | Whether it keeps clear of itself (slower)                                                                                                   |
| `steps`     | Small steps a frame (default 12): more for fast action                                                                                      |
| `settle`    | Seconds it hangs before its first frame                                                                                                     |
| `start`     | Frame it starts at (default: the first of the scene). A shot late in a long film is reached sooner so                                       |

### `fx.cloth_update`

Changes a cloth, a rope or a soft body. It takes `fabric`, `weight`, `stiffness`, `wind`, `loose`,
`thickness`, `floor`, `self`, `steps`, `settle`, `start` and `set` as `fx.cloth_add` does, and:

| Parameter     | Meaning                                               |
| ------------- | ----------------------------------------------------- |
| `cloth`       | The cloth (id or name) (needed)                       |
| `touches`     | Objects it touches from now on                        |
| `not_touches` | Objects it passes through again                       |
| `wobble`      | Soft bodies: how often a second they swing to and fro |
| `squash`      | Soft bodies: how far they are pressed flat            |

## Ropes, chains and bridges

```jsonc
// fx.rope_add: a tyre on a rope from a branch, let go from 35 degrees at frame 1
{ "from": { "at": [0, 0, 3] }, "length": 1.8, "load": "Tyre", "load_kg": 8, "swing": 35 }
// fx.rope_add: a balloon in a hand
{ "kind": "BALLOON", "from": { "object": "Mira", "bone": "hand.R" }, "color": [0.8, 0.04, 0.03] }
// fx.rope_add: a bridge over the gorge
{ "kind": "BRIDGE", "from": { "at": [-4, 0, 6] }, "to": { "at": [4, 0, 6] }, "length": 8.3 }
```

### `fx.rope_add`

| Parameter       | Meaning                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| `kind`          | What it is: ROPE, CHAIN, STRING, BRIDGE (planks between ropes) or BALLOON (on a string) (default ROPE) |
| `name`          | Name of the object                                                                                     |
| `from`          | Where it is tied: the upper end, or a bridge’s near end (the middle of its planks) (needed)            |
| `to`            | The other end; absent: it hangs free. A bridge needs it                                                |
| `length`        | Metres; default: 5 % more than the way from `from` to `to`, 2 with a free end, a balloon 1.2           |
| `thickness`     | Metres across                                                                                          |
| `load`          | Object whose copy hangs on the free end, held at the middle of its top (it is hidden itself)           |
| `load_kg`       | How heavy the load is (default 2)                                                                      |
| `swing`         | Degrees it is let go from out of the plumb line, at `start`; free ends only (default 0)                |
| `swing_heading` | Direction of that swing, degrees from +X towards +Y (default 0)                                        |
| `width`         | BRIDGE: metres between its ropes (default 1.1)                                                         |
| `rail`          | BRIDGE: height of the hand ropes; 0: none (default 0.95)                                               |
| `plank`         | BRIDGE: depth of a plank (m) (default 0.24)                                                            |
| `touches`       | Objects it lies on or hangs against                                                                    |
| `floor`         | Height of a floor it lies on (world z)                                                                 |
| `color`         | Scene-linear rgb; of a balloon: the balloon                                                            |
| `wind`          | How much of the wind it catches (default 1)                                                            |
| `start`         | Frame it starts at (default: the first of the scene)                                                   |
| `set`           | Set it belongs to; see [the set of an effect](#the-set-of-an-effect)                                   |

`from` and `to` are places: `at` in world metres, or `object` with an optional `bone` that the end
is tied to and `at` as metres from it.

## Soft things

A soft thing is pressed flat where it lands, wobbles and goes back to its shape; what it loses in
height it gains in width. An object that is animated is let go at `start` with the speed it has:
throw it with two keys.

### `fx.soft_add`

| Parameter    | Meaning                                                                                                                                                                             |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `object`     | The mesh object (needed)                                                                                                                                                            |
| `kind`       | What it is made of: JELLY, RUBBER, CUSHION or BALLOON (default JELLY)                                                                                                               |
| `held`       | Side that goes where the object is moved to (BOTTOM: stands on it); NONE: falls freely (NONE, TOP, BOTTOM, TOP_AND_BOTTOM, LEFT, RIGHT, SIDES, TOP_CORNERS, CORNERS) (default NONE) |
| `held_share` | How much of its height that side is (default 0.12)                                                                                                                                  |
| `start`      | Frame it is let go at (default: the first of the scene)                                                                                                                             |
| `wobble`     | How often a second it swings to and fro: 2 slow and very soft, 10 hard                                                                                                              |
| `squash`     | How far it is pressed flat and drawn long                                                                                                                                           |
| `weight`     | kg for a square metre of its surface                                                                                                                                                |
| `gravity`    | Share of the scene’s gravity; below 0 it rises                                                                                                                                      |
| `floor`      | Height of the floor (world z); default: the ground of its set, or 0; null: none                                                                                                     |
| `touches`    | Objects it falls on and is pushed by                                                                                                                                                |

## A swarm of lights

Fireflies, sparks, spirits: many small lights that act as one creature. The swarm has a path, places
with frames. Each light goes the same way, a little later than the one before it, so a swarm on the
move is a ribbon, and one that arrives gathers light by light. At a place it takes a form:

| Form     | What it does                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------- |
| `REST`   | They sit in the grass, on the ground there; with `wake` they are dark and light up one after another |
| `CLOUD`  | They hover as a cloud that turns slowly                                                              |
| `RING`   | They go round it: round somebody                                                                     |
| `STREAM` | They pass it in a thin stream: a window, a door, a bend of the way                                   |
| `FILL`   | They fill a small ball: a lantern, a lens, an open hand                                              |

Lamps go along with them and light the grass, the face and the wall they pass.

```jsonc
// fx.swarm: they wake round Mira, rise round her, and wind up the tower into its lamp
{
  "count": 400,
  "path": [
    { "frame": 1, "object": "Mira", "form": "REST", "radius": 5, "wake": 24, "wake_over": 90 },
    { "frame": 190, "object": "Mira", "form": "RING", "until": 250 },
    { "frame": 400, "at": [-5, 5, 23.2], "form": "FILL", "radius": 0.6,
      "turns": 3.5, "round": "Lighthouse", "turn_radius": 4.6 }
  ]
}
// fx.swarm: a single firefly that lands on a hand
{ "count": 1, "path": [
  { "frame": 1, "at": [3, 0, 2], "form": "CLOUD" },
  { "frame": 60, "object": "Mira", "bone": "hand.R", "at": [0, 0, 0.05], "form": "FILL", "radius": 0 }
] }
```

The last light needs time from place to place as well: an `after` too short for the frames between
two places is raised, so that nobody has to hurry.

It returns for each place when the first and the last light are there, the metres of the way to it,
the speed and the length of the ribbon. The way is fixed when the swarm is made: after moving what
it goes round, call `fx.swarm` again with `swarm` and `path`.

### `fx.swarm`

| Parameter    | Meaning                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------ |
| `swarm`      | A swarm to change (id or name)                                                             |
| `name`       | Name of the object                                                                         |
| `path`       | Its places in the order of their frames                                                    |
| `count`      | How many (default 300); 1 is a single firefly                                              |
| `color`      | Scene-linear rgb (default a warm gold [1, 0.46, 0.07])                                     |
| `size`       | Half width of a light in metres (default 0.035; 0.1 and more for a picture from far away)  |
| `brightness` | How strongly each glows (default 6)                                                        |
| `width`      | Half width of the ribbon on its way (m, default 0.3)                                       |
| `wander`     | Metres each strays by itself (default 0.12)                                                |
| `blink`      | How much each goes on and off while they stay (default 0.6)                                |
| `pulse`      | Depth of the wave of brightness that runs through all of them (default 0.25)               |
| `seed`       | Another number: another one of its kind                                                    |
| `lamps`      | Point lights that go with it (default 1, a long ribbon 3; 0: it lights nothing)            |
| `watts`      | Power of these lamps together when all shine (default by its count: 1 for one, 54 for 300) |
| `shadows`    | Whether these lamps throw shadows (slower; default false)                                  |
| `set`        | Set it belongs to; see [the set of an effect](#the-set-of-an-effect)                       |
| `scene`      | Script scenes it is seen in alone; see [effects of one scene](#effects-of-one-scene)       |

The places of `path`:

| Parameter     | Meaning                                                                                                                                                                                                                                                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frame`       | Frame at which the first one is there (needed)                                                                                                                                                                                                                                                                                         |
| `at`          | Where (world metres); with `object`: metres from it, along the axes of the world                                                                                                                                                                                                                                                       |
| `object`      | Object or character it is at, where that is at `frame` (a character: CLOUD and RING are round its body)                                                                                                                                                                                                                                |
| `bone`        | With `object` a character: bone it is at, e.g. hand.R, head                                                                                                                                                                                                                                                                            |
| `form`        | REST: they sit in the grass over the ground there (radius 3 m); CLOUD: they hover as a cloud (radius 1.2 m); RING: they go round it: round somebody (radius 1.1 m); STREAM: they pass it: a window, a door, a bend of the way (radius 0.25 m); FILL: they fill a ball: a lantern, a lens, cupped hands (radius 0.35 m) (default CLOUD) |
| `radius`      | Radius of the form (m)                                                                                                                                                                                                                                                                                                                 |
| `height`      | Height of REST, CLOUD and RING (m)                                                                                                                                                                                                                                                                                                     |
| `after`       | Frames until the last one is there too: more makes a longer ribbon (default: a ribbon of a third of the way)                                                                                                                                                                                                                           |
| `until`       | Frame at which the first one flies on (default: in time for the next place, at a calm pace)                                                                                                                                                                                                                                            |
| `glow`        | Brightness there: 0 out, 1 as `brightness`                                                                                                                                                                                                                                                                                             |
| `wake`        | Frame at which the first one lights up; dark until then, wherever it is: a firefly that comes out of the night (default: they shine)                                                                                                                                                                                                   |
| `wake_over`   | Frames until all have woken (default 72)                                                                                                                                                                                                                                                                                               |
| `turns`       | Times they wind round `round` on their way here: 3 for a ribbon up a tower; negative: clockwise                                                                                                                                                                                                                                        |
| `round`       | With `turns`: upright axis they wind round, an object or [x, y]                                                                                                                                                                                                                                                                        |
| `turn_radius` | With `turns`: metres from that axis                                                                                                                                                                                                                                                                                                    |

## Limits

- An emitter has at most 100,000 particles at once and a scene 200,000. When there would be more,
  every emitter gives up the same share, and the evaluation and the operators say so.
- Sprites are seen in the engine RASTER and in the viewport, in Solid, Material Preview and Rendered
  shading. The path tracer does not draw them (it draws copies of objects and the light of an
  effect); `fx.add` warns when the scene renders with it. Clay renders and the depth, normal and
  object passes do not have them either.
- Sprites cast no shadows and are not seen in mirrors and through refracting glass. In the renderer
  they stand in the shadow of other things; in the viewport lamps light them there too, and glass is
  drawn behind them.
- They have no motion blur of their own: sparks, rain and drops are drawn as long as they move
  (`stretch`), which blurs them already; the rest is blurred by rendering several moments of a
  frame.
- Particles hit a plane or the top surfaces of what stands still (`collide`), not walls and not each
  other, and nothing pushes them but wind and eddies.
- On a character (`surface`) flames and glints are born on the skin as it is bent at that moment.

A frame costs more the more pixels its smoke covers. In the renderer at 1280 × 720, on one processor
of a busy machine, 2,000 puffs of smoke 100 pixels wide took between 0.3 and 0.6 s, an explosion ten
metres away 0.2 to 0.3 s and a campfire that fills half the height of the picture up to 0.3 s; rain
took less than 0.1 s.

Of water, cloth and swarms:

- Waves do not feel what floats on them but for its wake. Rain rings lie on the level of the water,
  so in high waves many are hidden by the crests.
- The bright patterns that waves throw on the ground under water are not drawn: the renderer has no
  light that a pattern shapes.
- Cloth touches the floor, the things in `touches` and, with `self`, itself. Another cloth or a soft
  body can be one of these things: the upper lies on the lower, which does not feel it.
- What moves very fast leaves cloth behind. A post 12 cm thick took a curtain along at 0.5 m a frame
  (12 m/s); from about 1 m a frame a part of the cloth stayed behind it, with `steps` 24 less of it.
- Three people in storm wind with a coat, a cape, a skirt and two scarves took 0.3 s a frame on a
  busy machine, and 6 to 8 s for the first.
- A sea that fills the picture added about 0.9 s to a frame of 1280 × 720 on a busy machine.
- What hangs on a rope is a copy of the mesh: a lamp inside of it stays behind.
- A soft body bends as a whole and dents where it touches; it does not tear.
- The lights of a swarm fly through walls: put a place with the form STREAM into the door.
