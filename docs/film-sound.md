# Sound

Sound effects, ambience, voices and music made from recipes, imported sound, where sounds play in
the edit, the mix and its loudness, and the mouth shapes of speech. Code: `packages/core/src/audio`;
operators: `sound.*`.

Part of [making an animated film](film.md).

A film needs no recordings and no outside service: a generator makes a sound from a **recipe** (its
id, parameters and a seed), a few bytes in the project that give the same samples on every machine.
Files a user brings play next to them. Everything is mixed at 48 kHz in stereo.

Contents: [sounds](#sounds) · [the library](#the-library) · [imported files](#imported-files) ·
[placing sounds](#placing-sounds) · [the mix](#the-mix) · [loudness](#loudness) ·
[operators](#operators) · [worked example](#worked-example) · [limits](#limits)

## Sounds

A sound is a datablock (`SoundData`): a recipe, or a file whose bytes are in the project. It knows
its length, its channels and, for a spoken line, its words and mouth shapes. The same sound can play
in many strips.

A recipe is `{generator, params, seed}`. The parameters are checked against the generator's schema
and filled up with its defaults. Another seed is another take of the same thing: a second footstep,
a second bark. `renderRecipe` (`packages/core/src/audio/generators.ts`) makes the samples and keeps
the last ones used.

What every generator holds to:

- **Loudness by kind.** Sounds come out as loud as they should be next to a spoken line: an
  explosion near full scale, a door below it, a cloth rustle far below. A strip at 0 dB therefore
  sits about right, and `gain_db` is taste. No sample is above −3 dBFS.
- **Clean ends.** A sound starts within a millisecond of its first sample (a step lands on the frame
  it is placed on), its tail dies away, and it has no offset and no click.
- **Loops without a seam.** Rain, sea, a crowd, an engine that runs: their end leads into their
  start, so a strip with `loop` lasts as long as it needs to.
- **An accent.** The moment a sound is about, in seconds from its start: the slam of a door that
  creaks first, the peak of a whoosh, the splash after the fall. `sound.place` can put the accent on
  a frame instead of the start.

## The library

`sound.library` lists the generators with their parameters, limits and defaults, and finds them by
words ("wooden door creak"). Every parameter has a default. Shares run from 0 to 1, `seconds` is the
length, and choices are written in capitals: `{"surface": "GRAVEL", "gait": "RUN"}`.

**Footsteps and movement**

| Generator       | Makes     | Choices                                                                                                                                                                                             | Also                      |
| --------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `sfx.footsteps` | Footsteps | `surface` wood, stone, tile, carpet, gravel, grass, leaves, snow, sand, mud, water, metal; `shoe` barefoot, sneaker, shoe, boot, heels, paws, hooves; `gait` walk, run, sneak, stomp, land, shuffle | `steps`, `pace`, `weight` |
| `sfx.cloth`     | Cloth     | `fabric` cotton, silk, coat, jacket, leather; `move` rustle, swish, flap                                                                                                                            | `seconds`, `energy`       |
| `sfx.body_fall` | Body fall | `surface` wood, stone, tile, carpet, gravel, grass, leaves, snow, sand, mud, water, metal                                                                                                           | `weight`, `force`         |

**Doors, switches and tools**

| Generator    | Makes              | Choices                                                                           | Also                      |
| ------------ | ------------------ | --------------------------------------------------------------------------------- | ------------------------- |
| `sfx.door`   | Door               | `kind` wood, heavy, metal, glass, car, cupboard, gate; `action` open, close, slam | `creak`, `seconds`        |
| `sfx.creak`  | Creak              | `material` wood, metal, rope                                                      | `seconds`, `pitch`        |
| `sfx.knock`  | Knock              | `on` wood, metal, glass; `with` knuckles, fist, hammer                            | `knocks`, `pace`, `force` |
| `sfx.switch` | Switch             | `kind` light, button, toggle, lever, lock, camera, mouse                          | -                         |
| `sfx.jingle` | Jingle and clatter | `kind` keys, coins, chain, cutlery, dishes, glasses                               | `seconds`, `energy`       |

**Impacts and breaking**

| Generator         | Makes          | Choices                                                      | Also                                           |
| ----------------- | -------------- | ------------------------------------------------------------ | ---------------------------------------------- |
| `sfx.impact`      | Impact         | `material` wood, metal, glass, ceramic, stone, plastic, soft | `size`, `force`, `hollow`, `damped`, `bounces` |
| `sfx.glass_break` | Breaking glass | `kind` window, bottle, glass                                 | `size`, `fall`                                 |
| `sfx.debris`      | Falling debris | `material` stone, wood, metal, glass, ceramic                | `amount`, `size`, `seconds`                    |
| `sfx.scrape`      | Scrape         | `material` wood, stone, metal, plastic, ceramic              | `size`, `seconds`, `pressure`                  |

**Whooshes**

| Generator    | Makes  | Choices                                                                                | Also                              |
| ------------ | ------ | -------------------------------------------------------------------------------------- | --------------------------------- |
| `sfx.whoosh` | Whoosh | `direction` none, left to right, right to left                                         | `size`, `seconds`, `peak`, `tone` |
| `sfx.swish`  | Swish  | `kind` hand, stick, sword, rope, arrow; `direction` none, left to right, right to left | `seconds`, `force`                |
| `sfx.wings`  | Wings  | -                                                                                      | `size`, `flaps`, `pace`           |

**Cartoon**

| Generator           | Makes         | Choices                             | Also                                   |
| ------------------- | ------------- | ----------------------------------- | -------------------------------------- |
| `sfx.boing`         | Boing         | `kind` spring, rubber, jump         | `size`, `seconds`, `wobble`            |
| `sfx.pop`           | Pop           | `kind` bubble, cork, mouth, balloon | `size`                                 |
| `sfx.slide_whistle` | Slide whistle | `way` up, down, up down, down up    | `seconds`, `pitch`, `range`, `vibrato` |
| `sfx.zip`           | Zip           | `kind` dash, zipper; `way` up, down | `seconds`, `pitch`                     |
| `sfx.twinkle`       | Twinkle       | `way` up, down, mixed               | `notes`, `pace`, `pitch`               |
| `sfx.squeak`        | Squeak        | `kind` toy, shoe, mouse, wipe       | `count`, `pitch`                       |
| `sfx.splat`         | Splat         | -                                   | `size`, `wet`                          |
| `sfx.bonk`          | Cartoon hit   | `kind` head, pan, slap, punch, bop  | `force`, `size`                        |
| `sfx.scamper`       | Scamper       | -                                   | `seconds`, `pace`, `pitch`             |

**Magic and screens**

| Generator   | Makes            | Choices                                                                                 | Also               |
| ----------- | ---------------- | --------------------------------------------------------------------------------------- | ------------------ |
| `sfx.magic` | Magic            | `kind` sparkle, spell, poof, transform, charm, curse, portal                            | `seconds`, `pitch` |
| `sfx.blip`  | Screen sound     | `kind` tick, type, select, confirm, cancel, error, notify, open, close, scan, countdown | `pitch`            |
| `sfx.laser` | Laser and energy | `kind` shot, beam, charge, zap                                                          | `size`, `seconds`  |

**Machines and vehicles**

| Generator      | Makes    | Choices                                                                                                                     | Also                         |
| -------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `sfx.engine`   | Engine   | `vehicle` car, old car, truck, motorbike, scooter, tractor, racer; `action` idle, drive, start, rev, accelerate, pass, stop | `seconds`, `speed`           |
| `sfx.train`    | Train    | `kind` steam, diesel, electric; `action` roll, pass                                                                         | `seconds`, `speed`           |
| `sfx.boat`     | Boat     | `kind` rowing, sail, motor, ship                                                                                            | `seconds`, `speed`           |
| `sfx.aircraft` | Aircraft | `kind` propeller, jet, helicopter, balloon; `action` fly, pass                                                              | `seconds`, `speed`, `inside` |
| `sfx.rocket`   | Rocket   | `action` launch, burn                                                                                                       | `seconds`, `size`            |
| `sfx.horn`     | Horn     | `kind` car, truck, train, steam whistle, ship, bicycle, bulb                                                                | `times`, `seconds`           |
| `sfx.machine`  | Machine  | `kind` hum, fan, washer, drill, saw, clockwork, factory, computer, contraption                                              | `seconds`, `speed`           |
| `sfx.robot`    | Robot    | `kind` arm, step, turn, power up, power down, beeps                                                                         | `seconds`, `size`            |

**Blasts and fire**

| Generator       | Makes     | Choices                                                  | Also                                                 |
| --------------- | --------- | -------------------------------------------------------- | ---------------------------------------------------- |
| `sfx.explosion` | Explosion | `kind` blast, cannon, bang, cartoon                      | `size`, `distance`, `debris`                         |
| `sfx.fire`      | Fire      | `kind` candle, fireplace, campfire, blaze, torch, ignite | `seconds`, `crackle`                                 |
| `sfx.firework`  | Firework  | -                                                        | `count`, `seconds`, `whistle`, `crackle`, `distance` |

**Water**

| Generator         | Makes         | Choices                                          | Also                     |
| ----------------- | ------------- | ------------------------------------------------ | ------------------------ |
| `sfx.drip`        | Drip          | `into` water, sink, stone                        | `drops`, `every`, `cave` |
| `sfx.splash`      | Splash        | -                                                | `size`, `spray`          |
| `sfx.pour`        | Pouring       | `into` glass, cup, bucket, bath                  | `seconds`, `flow`        |
| `sfx.bubbles`     | Bubbles       | `kind` rising, boiling, cauldron, glug           | `seconds`, `amount`      |
| `ambience.stream` | Running water | `kind` brook, river, waterfall, fountain, gutter | `seconds`                |
| `ambience.sea`    | Sea           | `kind` beach, rocks, open                        | `size`, `seconds`        |

**Weather**

| Generator       | Makes   | Choices                                                      | Also                           |
| --------------- | ------- | ------------------------------------------------------------ | ------------------------------ |
| `sfx.thunder`   | Thunder | -                                                            | `distance`, `seconds`          |
| `ambience.wind` | Wind    | `kind` open, leaves, grass, howl, snow, desert               | `strength`, `gusts`, `seconds` |
| `ambience.rain` | Rain    | `on` open, roof, tin roof, leaves, window, umbrella, puddles | `amount`, `seconds`            |

**Animals**

| Generator           | Makes                | Choices                                                                                                   | Also                      |
| ------------------- | -------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------- |
| `sfx.bird`          | Bird                 | `kind` sparrow, blackbird, robin, tit, cuckoo, dove, crow, seagull, duck, woodpecker, chick, hen, rooster | `phrases`, `size`         |
| `ambience.birds`    | Birds all around     | `place` garden, forest, harbour, farm, crows                                                              | `busy`, `seconds`         |
| `sfx.owl`           | Owl                  | `kind` hoot, screech                                                                                      | `far`                     |
| `ambience.crickets` | Crickets and cicadas | `kind` crickets, cicadas, grasshoppers                                                                    | `many`, `seconds`         |
| `sfx.frog`          | Frog                 | -                                                                                                         | `croaks`, `size`          |
| `ambience.frogs`    | Frog pond            | -                                                                                                         | `many`, `seconds`         |
| `sfx.insect`        | Flying insect        | `kind` bee, fly, mosquito, dragonfly, swarm; `action` hover, pass                                         | `seconds`                 |
| `sfx.dog`           | Dog                  | `kind` bark, yap, growl, whine, howl, pant                                                                | `times`, `size`           |
| `sfx.cat`           | Cat                  | `kind` meow, mew, purr, hiss, yowl                                                                        | `seconds`, `size`         |
| `sfx.horse`         | Horse                | `kind` neigh, nicker, snort                                                                               | `size`                    |
| `sfx.farm_animal`   | Farm animal          | `kind` cow, sheep, goat, pig, donkey                                                                      | `times`, `size`           |
| `sfx.creature`      | Creature             | `kind` roar, growl, grunt, squeal, purr, chatter, sniff                                                   | `size`, `mood`, `seconds` |

**People**

| Generator            | Makes               | Choices                                                          | Also                          |
| -------------------- | ------------------- | ---------------------------------------------------------------- | ----------------------------- |
| `ambience.crowd`     | Crowd               | `place` room, cafe, market, playground, stadium                  | `many`, `lively`, `seconds`   |
| `sfx.applause`       | Applause            | `goes_on` once, loop                                             | `seconds`, `many`             |
| `sfx.crowd_reaction` | Audience reaction   | `kind` cheer, laugh, gasp, aww, boo, ooh                         | `many`, `seconds`, `children` |
| `sfx.breath`         | Breath              | `kind` calm, panting, afraid, sleep, snore                       | `breaths`, `size`             |
| `sfx.heartbeat`      | Heartbeat           | -                                                                | `beats`, `rate`, `thump`      |
| `sfx.mouth`          | Eating and drinking | `kind` chew, crunch, sip, gulp, kiss, hiccup, sneeze, spit, lick | `times`, `size`               |

**Household**

| Generator     | Makes              | Choices                                                                       | Also                |
| ------------- | ------------------ | ----------------------------------------------------------------------------- | ------------------- |
| `sfx.clock`   | Clock              | `kind` watch, kitchen, grandfather                                            | `ticks`             |
| `sfx.bell`    | Bell               | `kind` church, tower clock, hand, shop, doorbell, school, gong, cow, desk     | `times`, `size`     |
| `sfx.alarm`   | Alarm and siren    | `kind` clock bell, digital, police, ambulance, air raid, ship, fire bell, car | `seconds`           |
| `sfx.phone`   | Telephone          | `kind` old, mobile, vibrate, ringback, busy, dial, pick up, hang up           | `rings`             |
| `sfx.typing`  | Typing and writing | `kind` keyboard, typewriter, pencil, chalk, touch                             | `seconds`, `speed`  |
| `sfx.paper`   | Paper              | `kind` page, crumple, tear, unfold, book shut, shuffle                        | `seconds`, `stiff`  |
| `sfx.kitchen` | Kitchen            | `kind` sizzle, chop, stir, whisk, kettle, toaster                             | `seconds`, `energy` |

**Places**

| Generator             | Makes           | Choices                                                     | Also                                    |
| --------------------- | --------------- | ----------------------------------------------------------- | --------------------------------------- |
| `ambience.room`       | Room tone       | `kind` room, office, hall, cellar, cave, spaceship, car     | `seconds`                               |
| `ambience.city`       | City            | `kind` distant, street, night street, harbour, station      | `busy`, `seconds`                       |
| `ambience.nature`     | Out in the open | `kind` forest, night, meadow, farm, jungle, swamp, mountain | `life`, `wind`, `seconds`               |
| `ambience.underwater` | Under water     | -                                                           | `depth`, `bubbles`, `whales`, `seconds` |
| `ambience.drone`      | Drone           | `kind` space, eerie, warm, tense, dream                     | `pitch`, `motion`, `seconds`            |

## Imported files

`sound.import` stores a file's bytes in the project. WAV files are read in the core: 8 to 32 bit
whole numbers, 32 and 64 bit floats, any rate and number of channels. For MP3, Ogg, Opus, FLAC, M4A,
AAC and WebM the caller says how long the file lasts, and the bytes are decoded by the browser or
the server when the film is played or exported.

`credit` names the author, the source and the licence. A file has the level its maker gave it:
`sound.place` measures a WAV file and sets the strip's `gain_db` so that it sits where the made
sounds of its bus are, unless `gain_db` is given.

| Bus        | Level a WAV file is brought to | Measured as             |
| ---------- | ------------------------------ | ----------------------- |
| `DIALOGUE` | -20 LUFS                       | mean of the whole file  |
| `MUSIC`    | -25 LUFS                       | mean of the whole file  |
| `EFFECTS`  | -19 LUFS                       | its loudest 0.4 seconds |
| `AMBIENCE` | -34 LUFS                       | mean of the whole file  |

## Placing sounds

A sound plays where a strip of type `SOUND` says so. Its place is in film frames, from the start of
the film, or from the start of the shot it belongs to: then it moves with the shot when the edit
changes. Frames may have fractions. A strip starts on the exact sample of its frame, also at 23.976
and 29.97 frames per second.

`sound.place` makes the strip and, from a `generator`, the sound:

- **Where.** `frame` or `time` (of the film or of the `shot`), or `scene_frame`: the frame of the
  scene's timeline that a keyframe has. The shot that shows it is found.
- **What falls on it.** `align` `ACCENT` puts the slam, the bang or the peak of the whoosh on the
  frame, and what leads to it before.
- **Many at once.** `frames` places the sound at each of up to 200 frames. A generator then gives up
  to six takes that change, so that no two neighbours are the same.
- **Ambience** goes round to the end of its shot, or of the film, and fades in and out over half a
  second.
- **Channels.** The lowest channel that is free there and holds only strips of the same bus.

## The mix

`createFilmMixer(doc, {decode})` plays the strips of a film. `prepare()` makes and decodes the
sounds and measures the film; `mixBlock(start, count)` then gives any stretch of it, in any order,
always with the same samples. `mixFilm(doc, {decode, stems})` gives the whole film, a sound for each
bus and the report. With `onBlock` it hands the film on piece by piece and keeps none of it.

For every strip, in this order: `offset` and `speed`, `loop`, `gain_db` with its `envelope`, fades,
`pan`, the bus, the bus's level, ducking, the gain of the film, the limiter.

- **Pan.** A mono sound keeps its power from left to right. A stereo sound that is panned folds the
  far side in and loses nothing.
- **Fades** have equal power, so two sounds that cross over do not dip. A strip cut in the middle of
  a sound comes and goes within 4 ms and does not click.
- **Ducking.** Music goes down by `duck_db` of the film's mix, ambience by half of it, while
  somebody speaks: 0.35 s ahead of the word, back within 0.9 s, and not up between two words. A line
  with words is followed by its words, a recording by its energy.
- **What cannot be played** (a file without a decoder, a missing generator) is left out and named in
  `problems`; the rest plays.

## Loudness

The film is measured by ITU-R BS.1770 (integrated loudness with its gates, loudness range by EBU
Tech 3342, true peak between the samples). One gain brings it to `loudness` of the mix settings, -16
LUFS to begin with, and a limiter that looks ahead keeps the true peak below `peak`, -1 dB. The
limiter aims 0.5 dB lower, because the standard's own peak filter reads sharp peaks too low.

A film is raised by at most 8 dB: the sounds already have the level of their kind, and a film of
steps in an empty hall is meant to be quiet. Its report then shows a loudness below the target.

The report has `integrated`, `short_term`, `momentary` (the loudest 3 s and 0.4 s), `range`,
`true_peak`, the gain (`gain_db`), the loudness `before` it, and the most the limiter took away
(`limited_db`). More than about 6 dB there means that one sound is far too loud for the rest.

## Operators

| Operator              | Does                                                                               |
| --------------------- | ---------------------------------------------------------------------------------- |
| `sound.library`       | Lists and searches the generators; changes nothing                                 |
| `sound.generate`      | Makes a sound without placing it, or changes the recipe of one everywhere it plays |
| `sound.import`        | Stores a sound file                                                                |
| `sound.place`         | Puts a sound into the film, making it first if a generator is given                |
| `sound.remove_unused` | Removes the sounds no strip plays                                                  |

`sound.library`

| Parameter   | Default             | Meaning                                               |
| ----------- | ------------------- | ----------------------------------------------------- |
| `search`    |                     | Words for what is needed, the best fit first          |
| `group`     |                     | Only this group                                       |
| `generator` |                     | One generator by its id                               |
| `details`   | on up to 12 of them | With parameters, limits, defaults, length and its bus |

`sound.generate`

| Parameter   | Default         | Meaning                                                     |
| ----------- | --------------- | ----------------------------------------------------------- |
| `generator` | required        | Id of the generator                                         |
| `params`    | the generator's | Its parameters; one it does not have is refused             |
| `seed`      | 1               | Another seed is another take                                |
| `name`      | the generator's | Name of the sound                                           |
| `sound`     |                 | An existing made sound to change; every strip of it changes |

It returns the length, whether the sound loops, its loudness and `accent_seconds`. The same recipe
is stored once.

`sound.import`

| Parameter                 | Default  | Meaning                                     |
| ------------------------- | -------- | ------------------------------------------- |
| `data_base64`             | required | The file                                    |
| `name`, `credit`          |          | Name; author, source and licence            |
| `seconds`                 |          | Its length; required for everything but WAV |
| `sample_rate`, `channels` | 48000, 2 | What it has, for everything but WAV         |

`sound.place`

| Parameter                                | Default            | Meaning                                                  |
| ---------------------------------------- | ------------------ | -------------------------------------------------------- |
| `sound`                                  |                    | A sound of the project (id or name), or:                 |
| `generator`, `params`, `seed`            |                    | A sound to make                                          |
| `shot`                                   |                    | Id, name or number; frames count from its start          |
| `frame`, `time`, `scene_frame`, `frames` | frame 0            | Where, one of them                                       |
| `align`                                  | `START`            | `START`, `ACCENT` or `END` of the sound on that frame    |
| `bus`                                    | the generator's    | `DIALOGUE`, `MUSIC`, `EFFECTS`, `AMBIENCE`               |
| `channel`                                | the lowest free    | Track                                                    |
| `gain_db`                                | 0; WAV: by its bus | -60 to 24                                                |
| `pan`                                    | 0                  | -1 left to 1 right                                       |
| `length`                                 | to its end         | Film frames; what loops lasts to the end of shot or film |
| `loop`                                   | ambience           | Also other loops that are asked to last longer           |
| `fade_in`, `fade_out`                    | 0; ambience: 0.5 s | Film frames                                              |
| `offset`, `speed`                        | 0, 1               | Seconds skipped; playback rate with its pitch, 0.1 to 8  |
| `name`                                   | the sound's        | Name of the strip                                        |

It returns the strips with their channel, film frame, timecode and length, and warns of a sound that
the film is too short for.

`sound.remove_unused` takes `files` (on): off, it leaves imported files alone.

## Worked example

Two shots at 24 frames per second: Hall (scene frames 1 to 120) and Garden (121 to 240). Somebody
walks through the hall, the door slams on frame 80, and outside birds sing.

```json
[
  { "op": "sound.place", "generator": "ambience.room", "params": { "kind": "HALL" }, "shot": "Hall" },
  {
    "op": "sound.place",
    "generator": "sfx.footsteps",
    "params": { "surface": "WOOD", "steps": 1 },
    "shot": "Hall",
    "frames": [4, 17, 30, 43, 56]
  },
  {
    "op": "sound.place",
    "generator": "sfx.door",
    "params": { "action": "SLAM" },
    "scene_frame": 80,
    "align": "ACCENT",
    "pan": 0.3
  },
  { "op": "sound.place", "generator": "ambience.birds", "shot": "Garden" }
]
```

The hall lies on channel 1 for 120 frames. The steps take channels 2 and 3 in turn, because the end
of each still sounds when the next begins. The door starts on film frame 70.6, so that it falls shut
on 79 (scene frame 80 is the 80th frame, and film frames count from 0). The birds lie on channel 1
from frame 120. Mixed, the film has -19.7 LUFS: nobody speaks, and it is raised by the 8 dB it can
be.

## Limits

- Generators are synthesis, not recordings: machines, weather, impacts, cartoon and magic sounds are
  close to what they name, animals and crowds are stylised.
- A bed of ambience is made for at most 60 seconds and goes round from there; the default lengths
  are long enough that the return is not noticed.
- Making the sounds takes far longer than mixing them. Most need a tenth of their length or less;
  crowds, cities and jungles up to half of it, once: the last 96 MB of made sounds are kept.
- An imported file has at most 48 MB.
- Six-channel files are folded to stereo, and the film is stereo.
- `speed` changes the pitch with the length.
