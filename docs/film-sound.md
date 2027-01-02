# Sound

Sound effects, ambience, voices and music made from recipes, imported sound, where sounds play in
the edit, the mix and its loudness, and the mouth shapes of speech. Code: `packages/core/src/audio`;
operators: `sound.*`.

Part of [making an animated film](film.md).

A film needs no recordings and no outside service: a generator makes a sound from a **recipe** (its
id, parameters and a seed), a few bytes in the project that give the same samples every time. Sines
and powers are those of the JavaScript engine: Node and Chromium agree to the last bit, another
browser may differ in it. Files a user brings play next to them. Everything is mixed at 48 kHz in
stereo.

Contents: [sounds](#sounds) · [the library](#the-library) · [voices](#voices) · [music](#music) ·
[imported files](#imported-files) · [placing sounds](#placing-sounds) · [the mix](#the-mix) ·
[loudness](#loudness) · [operators](#operators) · [worked example](#worked-example) ·
[limits](#limits)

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

| Generator           | Makes                    | Choices                                                                                                                                                                                             | Also                      |
| ------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `sfx.footsteps`     | Footsteps                | `surface` wood, stone, tile, carpet, gravel, grass, leaves, snow, sand, mud, water, metal; `shoe` barefoot, sneaker, shoe, boot, heels, paws, hooves; `gait` walk, run, sneak, stomp, land, shuffle | `steps`, `pace`, `weight` |
| `sfx.cloth`         | Cloth                    | `fabric` cotton, silk, coat, jacket, leather; `move` rustle, swish, flap                                                                                                                            | `seconds`, `energy`       |
| `sfx.steps_in_time` | Steps at given moments   | `surface`, `shoe` as in `sfx.footsteps`; `steps`: up to 400 of `{at, gait, force, foot}`, seconds up to 60                                                                                          | `weight`                  |
| `sfx.crowd_steps`   | Walking crowd            | `surface`, `shoe` as in `sfx.footsteps`; `gait` walk, run, march (in step); goes round                                                                                                              | `many`, `weight`          |
| `sfx.moves_in_time` | Clothes at given moments | `fabric` as in `sfx.cloth`; `moves`: up to 200 of `{at, seconds, energy}`                                                                                                                           |                           |
| `sfx.body_fall`     | Body fall                | `surface` wood, stone, tile, carpet, gravel, grass, leaves, snow, sand, mud, water, metal                                                                                                           | `weight`, `force`         |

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
| `sfx.whistle`        | Whistling           | `kind` call, tune, pea (a referee)                               | `times`, `pitch`              |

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

## Voices

Two generators speak: `voice.speech` says a line, `voice.sound` makes what has no words. A line goes
from text to words, to speech sounds, to their lengths and melody, and then through a model of the
throat and mouth. Its words and mouth shapes come from the same times and are stored with the sound
(`SoundData.speech`): `film.subtitles`, the ducking of the music and `character.lipsync` read them.

**`voice.speech`: a spoken line**

| Parameter    | Default        | Range or choices                                                     | Meaning                                                    |
| ------------ | -------------- | -------------------------------------------------------------------- | ---------------------------------------------------------- |
| `text`       | "Hello there." | up to 1500 letters                                                   | What is said, in English                                   |
| `style`      | `SPEECH`       | `SPEECH`, `BABBLE`                                                   | The words, or a made-up tongue with the text's rhythm      |
| `pitch`      | 150            | 50 to 600 Hz                                                         | About 115 a man, 200 a woman, 250 a child                  |
| `size`       | 1              | 0.4 to 1.6                                                           | Of throat and mouth: 1 a man, 0.88 a woman, 0.8 a child    |
| `breath`     | 0.15           | 0 to 1                                                               | Clear to breathy                                           |
| `rough`      | 0              | 0 to 1                                                               | Smooth to hoarse                                           |
| `rate`       | 160            | 60 to 400                                                            | Words a minute                                             |
| `expression` | 0.5            | 0 to 1                                                               | How far the melody moves                                   |
| `feeling`    | `NEUTRAL`      | neutral, happy, excited, sad, angry, afraid, tender, pleading, tired | Changes melody, pace, breath and tension                   |
| `strength`   | 0.6            | 0 to 1                                                               | How strongly it is felt                                    |
| `delivery`   | `NORMAL`       | `NORMAL`, `SOFT`, `WHISPER`, `SHOUT`                                 | A whisper has no tone at all, a shout is higher and harder |
| `tongue`     | 1              | 1 to 9999                                                            | Which made-up tongue `BABBLE` speaks                       |

Punctuation makes the pauses and the melody (`? ! , … — ;`), `*this word*` is stressed, and what
stands in brackets is not said. Numbers, times, money and common abbreviations are written out.

**`voice.sound`: without words**

| Parameter                          | Default     | Meaning                                                                                  |
| ---------------------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| `kind`                             | `SIGH`      | sigh, gasp, laugh, giggle, hum, cry, yawn, hm, mhm, ah, oh, groan, effort, cough, scream |
| `pitch`, `size`, `breath`, `rough` | as in lines | The voice                                                                                |
| `strength`                         | 0.5         | How much of it: longer, higher, more of them                                             |

**Ready voices** for `sound.speak`: `GIRL`, `BOY`, `SMALL_CHILD`, `WOMAN`, `WARM_WOMAN`,
`OLD_WOMAN`, `MAN`, `DEEP_MAN`, `OLD_MAN`, `NARRATOR`, `GIANT`, `TINY`, `CREATURE`. A role of the
cast has its own (`film.role`), and an old role is a little hoarse (`rough` 0.4).

A line of ordinary speech has -18 LUFS in its loudest 0.4 seconds, a whisper 6 dB less, a shout 3 dB
more.

## Recorded voices

A film maker's own voice, or an actor's, says a line in place of the made one. In the browser the
Voices page records it against the picture
([film-interface.md](film-interface.md#recording-the-voices)); an agent sends a file with
`sound.take {scene, line}` or `media_import {scene, line}`.

`sound.lines` lists the lines of the script in the order of the film: who says what, how (the
script's brackets), where it is heard, how long its picture lasts, its takes, and what says it now:
`NOTHING`, the made `VOICE`, or a recorded `TAKE`.

`sound.take` makes a take of a recording. It is a WAV file of any rate and depth, with any amount of
silence around the line:

1. **The line is found in it**: what is louder than the room it was recorded in. A key or a chair
   alone at an end does not count. 0.06 s before the first sound and 0.16 s after the last one are
   heard, and 0.6 s more on both sides are kept, so that the ends can be set wider later.
2. **Rumble** below 65 Hz is taken away. A file with one silent side is taken as mono.
3. **Its loudness** is brought to that of the made voices: the loudest 0.4 seconds have -18 LUFS, a
   whisper by the script's brackets -24, a soft line -21, a shout -15. At most 36 dB are added, and
   peaks are held at -1.4 dB.
4. **Its words and mouth shapes** are found as `sound.align` finds them. Lines in another alphabet
   have their words spread by their letters.
5. **It is stored** as a sound of the project with one channel of 16 bit at 48 kHz: 96 kB for a
   second. `SoundData.take` knows its line, its number, its ends and where its words lie.
6. **The line's strip plays it**, its first word where that of the line was, to within a frame. The
   strip stays the same one, with its level, room and channel; a line without a strip gets one where
   the script has it. The mouth of whoever says it and the line's subtitles are laid anew. `shift`
   has it come earlier or later than the line did.

The answer has the numbers a person at a microphone would want: seconds, what was added to the
level, how far the voice is above the room, how well the words fit, how much longer the line is than
its picture. A recording without a voice is refused; one that crackles, is far too quiet, or stands
in a loud room is taken with a warning. When the line has another length than before, the answer
says that `film.perform` would fit gestures and answers to it. No shot is made longer by itself:
`film.shot_time` does it.

Every call adds a take. `sound.take_set` chooses one, or `MADE`: the made voice again; it moves the
ends (`from`, `to`, in seconds of the take's sound, the words stay where they are) and the line in
the film (`move_by`), sets its level, or removes a take. When the take that is heard is removed, the
newest other one is heard, else the made voice. A line can be recorded before its scene has shots:
the last take is heard as soon as `sound.speak_script` finds it a place.

Takes belong to a line by its words, so they stay with it when scenes are moved. When a line is
reworded, its takes stay with its place, and `sound.lines` tells what each says instead.
`sound.speak_script` leaves lines with a take alone, also with `again`, and `sound.remove_unused`
takes them away only with `takes`.

A file finds its line by its name: `03-02 BEN what are you.wav`, `s3_l2.wav`,
`scene 3 line 2 take 4.wav`, or the first words of the line, when only one line has them.

## Music

`music.score` composes a piece and plays it on its own instruments: piano, harp, guitar, music box,
celesta, marimba, strings, cello, flute, clarinet, horn, choir, basses, drums and more. It is
written, not looped: a motif of a few notes is stated, answered, varied and brought back, over
chords whose voices move by small steps. On a strong beat the melody has a tone of the chord.
Accents, changes of mood and the last chord are laid out first, on their exact seconds, and whole
beats are fitted between them. Four phrases are a wave: it begins with few, grows, is strongest in
the third, and at its end the melody is left alone for half a bar. Two films of one mood differ by
their `theme` in motif, key, pace (up to 8 %) and in who begins with the melody.

| Parameter  | Default   | Range or choices                                                                               | Meaning                                                              |
| ---------- | --------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `mood`     | `TENDER`  | the moods below                                                                                | What it feels like                                                   |
| `seconds`  | 30        | 3 to 300                                                                                       | Length; the last chord dies away at its end                          |
| `energy`   | -1        | 0 to 1, or -1                                                                                  | Hardly there to everybody; -1: as the mood does                      |
| `tempo`    | 0         | 0 to 220                                                                                       | Beats a minute, met within a tenth; 0: the mood's, by the theme      |
| `key`      | `AUTO`    | `C`, `Db`, `D` … `B`                                                                           | Its tonic; `AUTO`: by the theme                                      |
| `density`  | 0.5       | 0 to 1                                                                                         | Few notes to many                                                    |
| `players`  | `MOOD`    | `MOOD`, `PIANO`, `MUSIC_BOX`, `STRINGS`, `SMALL`, `FULL`                                       | Who plays; `SMALL` is without brass, choir and large drums           |
| `lead`     | `MOOD`    | piano, harp, guitar, music box, celesta, marimba, strings, cello, flute, clarinet, horn, choir | Who has the melody                                                   |
| `theme`    | 1         | 1 to 9999                                                                                      | Number of the motif: the same number is the same motif in every mood |
| `hits`     | none      | up to 60 seconds of the piece                                                                  | An accent falls exactly there                                        |
| `sections` | none      | up to 40 of `{at, mood, energy, lead, key}`                                                    | Changes of mood; `SILENCE` stops the music until the next one        |
| `ending`   | `RESOLVE` | `RESOLVE`, `OPEN`, `CUT`                                                                       | Comes home, asks, or breaks off                                      |

Moods: `TENDER`, `PLAYFUL`, `ADVENTUROUS`, `MYSTERIOUS`, `SAD`, `TENSE`, `TRIUMPHANT`, `EERIE`,
`DREAMY`, `COMIC`, `BUSY`, `PASTORAL`, `LULLABY`, `CHASE`, `WONDER`, `ENDING`. Each is a row of data
(`packages/core/src/audio/music/moods.ts`): tempo, metre, scale, chords, who plays what from which
energy on.

`music.sting` is a single moment.

| Parameter | Default  | Range or choices                                                         | Meaning                                                   |
| --------- | -------- | ------------------------------------------------------------------------ | --------------------------------------------------------- |
| `kind`    | `REVEAL` | hit, riser, reveal, magic, suspense, sad, comic, success, fail, question | What it says                                              |
| `key`     | `D`      | `C` … `B`                                                                | Its tonic: that of the score around it                    |
| `energy`  | 0.6      | 0 to 1                                                                   | Soft to everybody                                         |
| `lead`    | 1.2      | 0.3 to 12                                                                | Seconds a riser, reveal or magic takes to its main moment |
| `tail`    | 3        | 0.6 to 12                                                                | Seconds it rings on after it                              |

The main moment is the sound's accent: `sound.place` with `align` `ACCENT` puts the top of a riser
on a cut.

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

## Sound to picture

`sound.design` gives a film its sound in one call, all but the voices and the music. It reads the
picture as it is evaluated, so walks, clips, keys, physics and cuts all count, whoever made them,
and writes ordinary strips. What it makes, by `parts`:

| Part      | What is heard                                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PLACES`  | A bed of up to five layers under every scene: its place, hour, season and weather, and what of it comes through the walls of a room. Single sounds now and then (a gull, a creak, an owl) where nobody speaks |
| `STEPS`   | The feet of everybody who is seen: when a foot stops on the ground, on what it stands, walking, running, stamping, shuffling or landing, harder when faster                                                   |
| `CLOTHES` | Coats, jackets, cotton, where arms and bodies move                                                                                                                                                            |
| `TOUCHES` | What `film.perform` had people do with their hands and bodies: taps on glass, levers, things taken and put down, knees, sitting down, laughs and gasps in the voice of the role                               |
| `EFFECTS` | Effects that are seen: fire, torches, splashes, fountains, explosions, fireworks, magic, lightning, electricity, what breaks, burns away or appears, crowds that talk, walk, cheer and clap, flocks of birds  |
| `IMPACTS` | Things that hit something, from physics, keys or a bounce, by their size, speed and material; a whoosh for what flies past the camera                                                                         |
| `SCRIPT`  | What the action names: a horn, a knock, a door, a telephone, thunder, animals, a car. "Far off" makes it quiet, dull and wide                                                                                 |

- **Place and weather** come from the set of the scene, its heading and action, and the effects in
  it. Rain, wind and thunder begin with the sentence in which they begin ("Rain begins to fall") and
  end with the one in which they stop ("The wind dies down"); "The storm is over" is a calm. Weather
  nobody mentions any more goes on more softly in the next scene of the same night, unless its words
  or its set tell otherwise. The sea that is outside in one scene is heard through the walls in the
  next.
- **Ground** is found under the foot: the material of the set there (rock, sand, turf, a path of
  earth), then the set's kind, then the place. Grass and earth in heavy rain are mud. **Shoes** and
  cloth are those somebody wears in that shot (bare feet in pyjamas, a coat in the storm), the
  weight comes from the figure.
- **Distance and direction** are those from the camera of the shot. Level, side and high tones
  follow while somebody walks. What the script names is never pushed far down.
- **Thunder** follows its flash by three seconds for each kilometre between the bolt and the camera,
  and is a crack near by and a roll far away. Several bolts that strike in one moment are one clap.
  What the script names and the picture shows ("lightning strikes the tower") is heard once: where
  it is seen. Thunder that comes now and then waits for the one the script names, and keeps clear of
  it and of what is said.
- **What the script names** is heard at its sentence: some seventy phrases, from "the kettle
  whistles" to "waves crash". "Far off" makes it quiet and dull, "outside" has it come through the
  window of a room, and "no dog barks" or "the phone stops ringing" make no sound. Birds, a fire, a
  clock go on for some seconds. A telephone stops when somebody picks it up. Whoever whistles stops
  before the next line.
- **Cuts.** The beds of two scenes overlap by a quarter of a second on either side of the cut and
  cross over; a transition gets its whole length. Steps belong to their shot and move with it.
- **Rooms.** Every scene gets the room its place has (`room` of the scene), in which its voices and
  effects are heard.

**Making it again** after a change of picture or cut replaces the strips it made. A strip that was
changed by hand since, or removed, stays as it is and is listed in `kept`; `again` makes it anew.
What was chosen in `sound.foley` (ground, shoes, level), in `sound.ambience` (place, weather, level,
overlap) and in `levels` is kept in the film and counts every time. A sound that was placed any
other way is never touched.

Steps and clothes of one person in one shot are one strip each (`sfx.steps_in_time`,
`sfx.moves_in_time`), with the moments in the recipe.

`sound.foley` makes only what bodies and things do, for some people, scenes or shots, and
`sound.ambience` only the beds. `lead` and `lag` of a bed let a scene be heard before its picture
begins or after it is over.

## Rooms and distance

A sound strip has three optional fields for the space it is in:

- `room`: `{type, amount}`. Types are `SMALL_ROOM`, `ROOM`, `HALL`, `CHURCH`, `CAVE`, `OUTDOORS`,
  `UNDERWATER`, `NEXT_DOOR` (through a wall), `PHONE` and `RADIO`. Without the field, dialogue and
  effects have the room of their shot's scene; `null` is dry. The echo rings on after the strip.
- `lowpass`: nothing above this frequency (Hz) is heard; for what is far away or behind something.
- `pan_curve`: `[frame, pan]` from the strip's start, in place of `pan`.

`sound.space` writes them, sets the room of whole scenes, and has a strip `follow` an object: its
distance and direction from the camera then set level, side and high tones through every shot the
strip lies under.

## The mix

`createFilmMixer(doc, {decode})` plays the strips of a film. `prepare()` makes and decodes the
sounds and measures the film; `mixBlock(start, count)` then gives any stretch of it, in any order,
always with the same samples. `mixFilm(doc, {decode, stems})` gives the whole film, a sound for each
bus and the report. With `onBlock` it hands the film on piece by piece and keeps none of it.

For every strip, in this order: its space (`room`, `lowpass`), `offset` and `speed`, `loop`,
`gain_db` with its `envelope`, fades, `pan`, the bus, the bus's level, ducking, the gain of the
film, the limiter.

- **Pan.** A mono sound keeps its power from left to right. A stereo sound that is panned folds the
  far side in and loses nothing.
- **Fades** have equal power, so two sounds that cross over do not dip. A strip cut in the middle of
  a sound comes and goes within 4 ms and does not click.
- **Ducking.** Music goes down by `duck_db` of the film's mix, ambience by half of it, while
  somebody speaks: 0.35 s ahead of the word, back within 0.9 s, and not up between two words. A line
  with words is followed by its words, a recording by its energy. Under a line that is quieter than
  ordinary speech, a whisper or one turned down, they go down further by what it lacks, 9 dB at
  most.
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
(`limited_db`). More than about 5 dB there means that one sound is far too loud for the rest.

## Listening

`listenFilm(doc, {from?, to?, buses?, decode?, measured?, width?, onBlock?, pause?})` is for
somebody who cannot hear the film. It mixes a stretch of it (film frames, at most 600 seconds) as it
is exported and answers with

- `loudness` of the stretch, of every bus in `buses`, the `target`, and `gain_db` and `limited_db`:
  what was done to get there,
- `lines`: everything that is said, with the frame, the loudness of the words, of everything else
  under them (`rest`) and how far the words stand `above` it in dB; 6 dB and more are understood
  without effort, 15 dB are a comfortable distance,
- `silences`: stretches of at least 1.5 seconds without any sound, and `loudest`, the loudest 0.4
  seconds,
- `unused`: sounds of the project no strip plays,
- `findings` as [the checks](film-editing.md#checks) have them, and `problems` with what could not
  be played,
- `image`: the shots, the wave of every bus in its colour, the lines, the spectrum from 45 Hz to 16
  kHz and the loudness along the film.

`buses` lets only some of them be heard, the others are measured all the same. `onBlock` takes the
samples, for a file to listen to. `measured` is the `measurement` of an earlier listening to the
same document and saves measuring the whole film again; `onMeasured` gets it before the stretch is
heard. `keep` takes and gives the sounds recipes make, dry and in their rooms.

A film far from its loudness says why: where it is raised by 8 dB, the most there is, and still too
quiet, the finding's `call` raises all buses by what is missing; where a loud moment holds it down,
it names the strip.

On the server `film_listen` and exports keep the sounds they make beside
[the kept pictures](film-export.md#pictures-that-are-kept) of the project, so the sounds of a film
are made once, and after a change only the changed ones. A film of a minute and a half takes about
15 seconds the first time and 3 to 6 after that. Where the first time takes longer than 40 seconds,
`film_listen` answers with `ready`, the share it has come to, and `more`: the same call goes on from
there.

## Operators

| Operator              | Does                                                                               |
| --------------------- | ---------------------------------------------------------------------------------- |
| `sound.library`       | Lists and searches the generators; changes nothing                                 |
| `sound.generate`      | Makes a sound without placing it, or changes the recipe of one everywhere it plays |
| `sound.import`        | Stores a sound file                                                                |
| `sound.place`         | Puts a sound into the film, making it first if a generator is given                |
| `sound.speak`         | Has one line, or a sigh or laugh, spoken and puts it into the film                 |
| `sound.speak_script`  | Speaks the lines of the script, each in its shot                                   |
| `sound.align`         | Finds words and mouth shapes in a recorded line                                    |
| `sound.lines`         | Lists the lines of the script with their voices and takes; changes nothing         |
| `sound.take`          | Makes a recording the voice of a line of the script                                |
| `sound.take_set`      | Chooses, cuts, moves or removes a take, or takes the made voice back               |
| `sound.score`         | Composes the music for a stretch of the film from its cut                          |
| `sound.design`        | Gives the film the sound of its picture: places, steps, touches, effects           |
| `sound.foley`         | Steps, clothes, touches and hits of some people, scenes or shots                   |
| `sound.ambience`      | The beds of scenes, with another place, weather, level or overlap                  |
| `sound.space`         | The room, distance and direction of strips, the room of scenes                     |
| `sound.mix_settings`  | Loudness, levels of the buses, ducking                                             |
| `sound.remove_unused` | Removes the sounds no strip plays, in the film or a cut put aside                  |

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

`sound.speak`

| Parameter                           | Default                              | Meaning                                                                                 |
| ----------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------- |
| `text` or `noise`                   |                                      | The words, or a `kind` of `voice.sound`                                                 |
| `role`                              |                                      | Role of the cast that says it                                                           |
| `voice`                             | the role's                           | A ready voice by name, or settings; with a role they hold for this line only            |
| `emotion`, `strength`               | `NEUTRAL`, 0.6                       | The feeling and how strong it is                                                        |
| `delivery`                          | `NORMAL`                             | `NORMAL`, `SOFT`, `WHISPER`, `SHOUT`                                                    |
| `seconds`                           | as it is spoken                      | The line lasts this long, up to twice as fast or slow                                   |
| `shot`                              |                                      | Id, name or number; frames count from its start                                         |
| `frame`, `time`, `scene_frame`      | frame 0                              | Where its first word begins, one of them                                                |
| `after`, `pause`                    | 0.35 s                               | Instead of a frame: this long after another strip; negative falls into the other's word |
| `place`                             | on                                   | Off: only makes the sound                                                               |
| `seed`                              | 1                                    | Another take, with the words at the same times                                          |
| `gain_db`, `pan`, `channel`, `name` | 0, 0, lowest free, speaker and words | As in `sound.place`                                                                     |

It returns the strip, the film frames of every word, and warns when two people are heard at once or
the line is longer than its shot or the film.

`sound.speak_script`

| Parameter       | Default | Meaning                                                                           |
| --------------- | ------- | --------------------------------------------------------------------------------- |
| `scene`, `role` | all     | Only this scene, only this role                                                   |
| `again`         | off     | Also speaks lines that are spoken already, and replaces their strips              |
| `emotions`      | none    | How single lines are said; otherwise the script's brackets say it: `(whispering)` |
| `gap`           | 0.2     | Least seconds between two lines; a line still spoken moves the next one back      |
| `seed`          | 1       | Another take                                                                      |

An entry of `emotions` is `{scene, line, emotion, strength, delivery}`, with the lines of a scene
counted from 1, as in `film.shot`. It says where every line landed (`film_frame`, `timecode`,
`frames`) and how far one was moved. At most 400 lines are spoken in one call. The script is timed
by the same voices, so in shots that `film.shots_from_script` made each line fits as it is; a voice
changed since can make one longer or shorter. `film.perform` after it moves mouths, hands and eyes
to the sound. A line that was written after its scene got shots lies in none of them: the answer
warns of it, and [`film.conform`](film-editing.md#a-scene-that-is-rewritten) gives it a place.

What stands in brackets round a line says where it comes from, and its strip is heard so:

| In the script, after the name or before the words  | Heard                                      |
| -------------------------------------------------- | ------------------------------------------ |
| `BEN (ON THE PHONE)`, `(on the telephone)`         | `PHONE`                                    |
| `BEN (ON RADIO)`, `(over the intercom)`, `(on TV)` | `RADIO`                                    |
| `BEN (THROUGH THE DOOR)`, `(from the next room)`   | `NEXT_DOOR`                                |
| `(from afar)`, `(in the distance)`                 | dull, 3 dB down, with the echo of the open |
| `BEN (O.S.)` with `(shouting)` in an `EXT.` scene  | the same, half as far                      |
| `BEN (V.O.)`, `NARRATOR`                           | in no room                                 |

`room` and `lowpass` in the answer tell it; `sound.space` changes it. A line spoken `again` keeps
the level, room and pan its strip was given. So does a line that reads otherwise since it was
spoken: its new voice takes the place of the one with the old words, which `instead_of` tells.

`sound.align`

| Parameter | Default  | Meaning                                       |
| --------- | -------- | --------------------------------------------- |
| `sound`   | required | The recording: an imported WAV file           |
| `text`    | required | What is said in it, word for word, in English |
| `speaker` |          | The role's name                               |

It goes by loudness and brightness, not by understanding. `fit` says how well the text suits the
recording; a wrong text also gives a middling value, so it is a hint only.

`sound.lines` takes `scene`, `role` and `voice`, a list of `NOTHING`, `VOICE` and `TAKE`; without
them it lists every line, at most 400.

`sound.take`

| Parameter              | Default  | Meaning                                                                       |
| ---------------------- | -------- | ----------------------------------------------------------------------------- |
| `scene`, `line`        | required | The scene's number, and which of its lines, from 1                            |
| `data_base64`, `sound` | required | One of them: a WAV file, or one of the project (it stays, the take is a copy) |
| `from`, `to`           | found    | Seconds of the recording that are heard                                       |
| `shift`                | 0        | Seconds the first word comes later than the line has it                       |
| `level`                | `VOICES` | `VOICES`: as loud as the made voices; `AS_IT_IS`                              |
| `high_pass`            | on       | Takes the rumble below a voice away                                           |
| `use`                  | on       | Off: the take is kept, the line sounds as before                              |
| `credit`               |          | Who speaks, for the credits                                                   |

`sound.take_set`

| Parameter       | Default       | Meaning                                                     |
| --------------- | ------------- | ----------------------------------------------------------- |
| `scene`, `line` | required      | The line                                                    |
| `take`          | the one heard | Its number, or `MADE`; given alone it is chosen             |
| `use`           | on            | Off: `take` is cut without being chosen                     |
| `from`, `to`    |               | Seconds of the take's sound between which it is heard       |
| `move_by`       |               | Seconds the line comes later in the film, negative: earlier |
| `gain_db`       |               | Level of the line                                           |
| `remove`        | off           | Removes the take                                            |

`sound.score`

| Parameter                                                                | Default          | Meaning                                                                                                        |
| ------------------------------------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `mood`                                                                   | by the scenes    | Its mood where nothing else is said                                                                            |
| `from_shot`, `to_shot`                                                   | the whole film   | The stretch; to the last shot includes the credits                                                             |
| `by_scene`                                                               | on               | The mood changes with the script's scenes, see below                                                           |
| `sections`                                                               | none             | `{shot, offset, mood, energy, lead, key}`: changes of mood by shot, `offset` in seconds                        |
| `hits_on_cuts`                                                           | `NONE`           | Shots whose first frame gets an accent, or `SCENES`, or `ALL`                                                  |
| `markers`                                                                | none             | Names of film markers that get an accent                                                                       |
| `energy`, `tempo`, `key`, `density`, `players`, `lead`, `ending`, `seed` | as `music.score` | As in `music.score`                                                                                            |
| `theme`                                                                  | the film's       | Number of the motif: that of the score the film has, else one by its title, so that two films do not share one |
| `gain_db`                                                                | -3               | That of the score it replaces; -3 leaves room for what is said                                                 |
| `replace`                                                                | on               | Takes away the earlier scores that lie mostly in this stretch                                                  |
| `name`                                                                   | "Score"          | Name of the sound and its strip                                                                                |

It returns the sections, the accents and the last chord with their film frames, and the `theme`.

With `by_scene` a scene has the mood its `mood` in `film.scene` names. Where it has none, and no
`mood` is given here, its mood is read from what happens in it (thunder, a chase, tears, birds in
the sun); `moods_by_the_script` says what was read, and from which words. A scene whose words say
too little goes on with the mood before it, and is `TENDER` before the first.

`sound.design`

| Parameter | Default        | Meaning                                                         |
| --------- | -------------- | --------------------------------------------------------------- |
| `scene`   | the whole film | Only these scenes of the script                                 |
| `parts`   | all            | What is made, see [Sound to picture](#sound-to-picture)         |
| `levels`  |                | dB added to parts, `{"CLOTHES": -6}`; kept                      |
| `rooms`   | on             | Gives every scene the room its place has; one set by hand stays |
| `again`   | off            | Also what was changed or removed by hand is made anew           |
| `detail`  | off            | Names every sound; otherwise the first 40 of a scene            |

It returns for every scene its room, the layers of its bed, how many strips each part has and the
sounds with film frame and timecode, and `strips`, `replaced`, `steps`, `kept`, `warnings`.

`sound.foley`

| Parameter         | Default | Meaning                                                                                |
| ----------------- | ------- | -------------------------------------------------------------------------------------- |
| `who`             | `all`   | Figures by name, role or id                                                            |
| `scene`, `shot`   |         | Only there                                                                             |
| `parts`           | all     | `STEPS`, `CLOTHES`, `TOUCHES`, `IMPACTS` (without `things` only when `who` is `all`)   |
| `surface`         |         | The ground, as in `sfx.footsteps`; `null`: what is under the feet again                |
| `shoes`           |         | `BAREFOOT`, `SNEAKER`, `SHOE`, `BOOT`, `HEELS`, `PAWS`, `HOOVES`; `null`: the figure's |
| `level`           |         | dB added to steps and clothes                                                          |
| `things`          |         | Only the hits of these objects                                                         |
| `again`, `detail` | off     | As in `sound.design`                                                                   |

`sound.ambience`: every choice is kept for `scene` (without it: for all scenes); `null` forgets it.

| Parameter              | Default        | Meaning                                                   |
| ---------------------- | -------------- | --------------------------------------------------------- |
| `scene`                | the whole film | Which scenes                                              |
| `place`                | from the film  | Words for the place: "forest", "harbour", "kitchen"       |
| `inside`, `night`      | from the film  | A room or the open, night or day                          |
| `rain`, `wind`, `snow` | from the film  | 0 to 1                                                    |
| `thunder`              | from the film  | Thunder now and then                                      |
| `level`                | 0              | dB added to the bed                                       |
| `lead`, `lag`          | 0.25           | Seconds it is heard before the scene's picture, and after |
| `spots`                | on             | Single sounds now and then                                |
| `reset`                | off            | Forgets the earlier choices for these scenes first        |
| `room`                 | on             | Gives the scene the room of the place                     |
| `again`                | off            | As in `sound.design`                                      |

`sound.space`

| Parameter | Default | Meaning                                                                          |
| --------- | ------- | -------------------------------------------------------------------------------- |
| `strip`   |         | Strips; or                                                                       |
| `scene`   |         | scenes whose room is set                                                         |
| `room`    |         | A type of room, `NONE` for dry, `SCENE`: a strip has the room of its scene again |
| `amount`  | 0.4     | How much of the room is heard                                                    |
| `lowpass` |         | Hz; `null`: open                                                                 |
| `follow`  |         | The object the sound comes from; `null`: the middle, one level                   |

`sound.mix_settings` takes `loudness` (LUFS), `peak` (dBTP), `dialogue`, `music`, `effects`,
`ambience` (dB of the buses), `mute` (buses left out) and `ducking` (dB). Only what is given
changes; it returns all of them.

`sound.remove_unused` takes `files` (on): off, it leaves imported files alone; and `takes` (off):
on, recorded takes that are not chosen go too.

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

A film with voices and a score: four shots at 24 frames per second, Storm (120 frames), Door (144),
Sea (72) and Light (120), and a script in which Mila says "(whispering) Please. Help me bring him
home." in scene 1 (Storm and Door) and Old Tom "(shouting) Hold on!" in scene 2 (Sea and Light).

```json
[
  {
    "op": "film.role",
    "name": "MILA",
    "voice": { "pitch": 245, "size": 0.83, "breath": 0.25 }
  },
  { "op": "film.role", "name": "OLD TOM", "voice": { "pitch": 94, "size": 1.04, "rough": 0.5 } },
  { "op": "sound.speak_script" },
  {
    "op": "sound.score",
    "theme": 2,
    "key": "D",
    "sections": [
      { "shot": "Storm", "mood": "TENSE" },
      { "shot": "Sea", "offset": -2, "mood": "SILENCE" },
      { "shot": "Sea", "mood": "CHASE" },
      { "shot": "Light", "mood": "WONDER", "lead": "MUSIC_BOX" }
    ],
    "hits_on_cuts": ["Sea", "Light"]
  }
]
```

Mila's line lands on film frame 61 and lasts 67 frames, whispered; the shout lands on frame 264, the
first of Sea. The score is one piece of 19 seconds: it stops on frame 216, comes back with an accent
on 264, changes with another on 336, and its last chord falls on 408 and dies away on the last frame
of the film. `character.lipsync` with a line's strip then moves the mouth.

The sound of the picture for a film with a script, sets and acting, brought to television's
loudness, with the storm heard a second before it is seen:

```json
[
  { "op": "sound.speak_script" },
  { "op": "sound.design" },
  { "op": "sound.ambience", "scene": 1, "lead": 1, "wind": 0.9 },
  { "op": "sound.foley", "who": "MILA", "scene": 2, "shoes": "BAREFOOT", "level": -3 },
  { "op": "sound.score", "by_scene": true },
  { "op": "sound.mix_settings", "loudness": -23 }
]
```

## Limits

- Generators are synthesis, not recordings: machines, weather, impacts, cartoon and magic sounds are
  close to what they name, animals and crowds are stylised.
- A bed of ambience is made for at most 60 seconds and goes round from there; the default lengths
  are long enough that the return is not noticed.
- Making the sounds takes far longer than mixing them. Most need a tenth of their length or less;
  drones, crowds, cities and jungles, which are many sounds in one, up to a quarter of it, once: the
  last 96 MB of made sounds are kept.
- The voices are synthetic, and single words can be lost; deep, shouted and whispered voices are the
  hardest to understand. Put the words in the subtitles too. A leading part deserves a recording
  (`sound.import`, then `sound.align`).
- Speech is English. For any other language there is `BABBLE`, or a recording.
- `sound.align` takes WAV files of at most a minute, one speaker, little noise. On clean speech half
  of the shapes lie within 11 ms and nine of ten within 45 ms; next to an audible breath one can be
  half a second off.
- A piece of music has at most 300 seconds and takes a tenth of its length or less to make, a full
  orchestra a quarter.
- An imported file has at most 48 MB.
- Six-channel files are folded to stereo, and the film is stereo.
- `speed` changes the pitch with the length.
- `sound.design` looks at every frame in which somebody moves: 100 seconds of film with two people
  take about 15 seconds. Work scene by scene in a long film.
- Steps are heard of people within 90 m of the camera and seen in the shot's scene; what happens
  behind the camera sounds too. Hands are heard where `film.perform` had them touch something, not
  for poses made by hand.
- Physics is heard as one sound for each hit, at most 24 for a thing and shot; rolling and sliding
  make none. The script is read for about seventy English phrases, and words in capitals are looked
  up in the library.
- A film with beds, steps and rooms throughout has more samples than are kept: measuring it and
  mixing it make its sounds once each, together about two thirds of its length on a busy machine.
