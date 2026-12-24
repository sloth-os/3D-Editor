# Effects

Particles that play by themselves: weather, fire and smoke, sparks, water, magic, and emitters of
one's own. Code: `packages/core/src/fx`; the renderer's part is
`packages/core/src/render/sprites.ts`, the viewport's `apps/web/src/viewport/sprites.ts`; operators:
`fx.*`.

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

### `fx.remove`

Removes the effects `effects` (ids or names) with their lights, the animation of these and the
hidden pieces of stone.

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
rain is rained into). Splashes and ripples lie on the ground and on the roofs; without a ground
there are none.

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
