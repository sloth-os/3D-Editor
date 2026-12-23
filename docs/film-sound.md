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
and filled up with its defaults. Another seed is another take of the same thing: a second footstep, a
second bark. `renderRecipe` (`packages/core/src/audio/generators.ts`) makes the samples and keeps the
last ones used.

What every generator holds to:

- **Loudness by kind.** Sounds come out as loud as they should be next to a spoken line: an explosion
  near full scale, a door below it, a cloth rustle far below. A strip at 0 dB therefore sits about
  right, and `gain_db` is taste. No sample is above −3 dBFS.
- **Clean ends.** A sound starts within a millisecond of its first sample (a step lands on the frame
  it is placed on), its tail dies away, and it has no offset and no click.
- **Loops without a seam.** Rain, sea, a crowd, an engine that runs: their end leads into their start,
  so a strip with `loop` lasts as long as it needs to.
- **An accent.** The moment a sound is about, in seconds from its start: the slam of a door that
  creaks first, the peak of a whoosh, the splash after the fall. `sound.place` can put the accent on a
  frame instead of the start.

