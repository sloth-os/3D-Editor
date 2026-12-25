# Making an animated film

The editor makes whole animated shorts, from the script to a video file with sound: script and
scenes, shots and cameras, sets and light, characters that act and speak, effects, the look of the
picture, the edit with titles and subtitles, the mix, and the finished file. One project holds one
film. Every step is an operator, so a person in the interface, a script in the console and an AI
agent over [MCP](mcp.md) do the same things with the same undo.

This page is the way through and the plan behind it. Each department has a page of its own:

| Page                                     | What it covers                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| [film-editing.md](film-editing.md)       | Script, scenes, shots, boards, the edit, titles, subtitles, edit lists, checks |
| [film-animation.md](film-animation.md)   | Curves and handles, clips and the NLA, poses, motion capture, follow-through   |
| [film-characters.md](film-characters.md) | Film characters: bodies, faces, hair, clothes, expressions, speech             |
| [film-sets.md](film-sets.md)             | Sets, dressing, light rigs, time of day                                        |
| [film-textures.md](film-textures.md)     | Images, painting, unwrapping, baking, material layers                          |
| [film-effects.md](film-effects.md)       | Particles, weather, wind, cloth, water, fire and smoke, destruction, crowds    |
| [film-look.md](film-look.md)             | The film renderer: blur, focus, shadows, glow, grade, grain, drawn looks       |
| [film-sound.md](film-sound.md)           | Sounds, voices, music, the mix, loudness, lip-sync cues                        |
| [film-export.md](film-export.md)         | The finished file: picture, sound, subtitles, its check, kept pictures         |
| [film-interface.md](film-interface.md)   | Workspaces, the Timeline and the Dope Sheet, panels for builders               |

The [director's desk](director-desk.md) stays what it is: the place where shots are blocked with
actors, cameras and moves. A film starts from its shots.

## The film in a project

The cut is the scene's shot list ([director-desk.md](director-desk.md)): the enabled shots, in their
order, each a range of the scene's timeline seen by one camera. Everything else a film needs lies
beside it and is absent from a project that is no film:

| What           | Where                                         | Holds                                                                                                                                          |
| -------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Film settings  | `film` (`getFilm`, `updateFilm`)              | Title, cast, the film's look, its sets, opening and closing fades, tail, mix levels, script scenes                                             |
| Script         | `script` (`getScript`, `setScript`)           | A screenplay in [Fountain](https://fountain.io/syntax/); two people can type in it at once                                                     |
| Shot film data | `shot_film` (`getShotFilm`, `updateShotFilm`) | By shot id: script scene and what it wants of the shot (`plan`), status, sets, world, lights, look, transition, gap, speed, hold, board, notes |
| Sounds         | `sounds`                                      | An audio file (its bytes are in the project), or a recipe a generator makes it from                                                            |
| Fonts          | `fonts`                                       | A font file for titles                                                                                                                         |
| Strips         | `strips`                                      | The edit over the cut: sounds, titles, subtitles, images, colours, look changes                                                                |
| Actions        | `actions`, and `nla_tracks` of objects        | Animation clips, and the tracks that play them                                                                                                 |
| Markers        | `markers`                                     | Named frames of the scene or of the film                                                                                                       |

Types: `packages/core/src/doc/film-types.ts`; what a record without a field reads:
`packages/core/src/doc/film-defaults.ts`. A shot's film data is kept apart from the shot so that
shots a host stages and reads back never change shape.

**Inheritance.** What a shot shows of the scene and how it looks comes from the film, then from the
shot's script scene, then from the shot; the last one that says something wins, field by field. A
change of a scene's light therefore reaches all of its shots but those with their own. Nothing of it
is written into the scene: an evaluation asked for a shot sees it that way (`EvaluateOptions.shot`,
`packages/core/src/eval/shot-scene.ts`).

**Sets.** Several sets live in one project as collections named in `film.sets`. A shot shows the
sets it plays in: its own, or that of its script scene. What is in no set is in every shot; the
shots of a scene that has no set yet show nothing of the sets other scenes have for themselves.

## Film time

A _film frame_ counts the frames of the film from 0 at the scene's frame rate; a _scene frame_ is a
frame of the scene's timeline. `packages/core/src/film/timeline.ts` maps one to the other, and
everything that plays, draws, mixes or writes the film reads it from there:

- The shots follow one another. `gap` frames before a shot are empty: a title card, a pause. After
  the last shot the film goes on for `film.tail` frames: the end credits.
- `speed` retimes a shot: 0.5 is slow motion and makes it twice as long in the film. `hold` keeps
  its last frame on screen for so many frames more.
- A transition is centred on the cut and never changes the film's length: a dissolve of 24 frames
  mixes the last 12 frames before the cut with the first 12 after it. What a shot lacks comes from
  the scene frames around its range that no other shot plays in (its handles); where there are none,
  it holds the last frame it has, because the marks of the next shot must not show in this one.
- A transition across a gap, or on the first shot, goes through nothing: its first half ends the
  shot before the gap, its second begins the shot after it.
- Strips count from the film's start, or from a shot they move with.

Shots that are to dissolve into each other are best laid out in the scene with some free frames
between them.

## A frame of the film

`renderFilmFrame` draws any film frame alone and in any order, the same in the browser's workers and
in the server's render processes:

1. The timeline says which shot shows, at which scene frame, or which two in a transition.
2. Each shot's picture is evaluated for the shot (its sets, world and lights), drawn by the film
   renderer in scene-linear light, with motion and lens blur, and finished with its look
   (`renderShotPicture`). A shot that is not done yet can show its board instead (an animatic).
3. The transition mixes the two pictures. A shot can also end by itself, before empty frames, a cut
   or the end of the film: into a colour, or with an iris that closes on a face.
4. The film's opening and closing fades take the picture to their colour. They end here, so that
   titles can stand over black and credits over the tail.
5. Strips are drawn over it from the lowest channel up; an adjustment strip changes what is under
   it.
6. The frame shape (`film.aspect`) covers what lies outside it, and subtitles come last.

The mix reads the same timeline: film frame _k_ begins at sample `round(k · 48000 / fps)`, never at
a sum of rounded lengths, so picture and sound cannot drift.

## How the code is laid out

Each department is a folder of `packages/core/src` with its operators in `operators.ts`, what they
cost in `costs.ts` (every operator has a memory estimate or a reason why it needs none,
`packages/core/src/operators/memory-base.ts`), and its public functions in `index.ts`.

| Folder       | Operators           | Gives the others                                                               |
| ------------ | ------------------- | ------------------------------------------------------------------------------ |
| `film/`      | `film.*`            | `filmTimeline`, `filmPictureAt`, `filmStrips`, `renderFilmFrame`, `filmChecks` |
| `audio/`     | `sound.*`           | `renderRecipe`, `mixFilm`, `createFilmMixer`, `measureLoudness`, `soundPeaks`  |
| `clips/`     | `action.*`, `nla.*` | `actionFromFCurves`, `bakeAction`                                              |
| `character/` | `character.*`       | `createCharacter`, `FACE_CONTROLS`, `visemeControls`, `speechCues`             |
| `fx/`        | `fx.*`              | `EFFECT_PRESETS`, the sprites of an evaluated scene                            |
| `look/`      | `look.*`            | `renderShotPicture`, `finalLook`, `LOOK_PRESETS`                               |
| `sets/`      | `set.*`             | `SET_KINDS`, `SET_PROPS`, `planSet`, `readSet`                                 |
| `paint/`     | `texture.*`         | `decodeImage`, `readImagePixels`                                               |

### Rules

1. **Any frame, any order, any machine.** What a frame shows is a function of the document, the
   frame (which may be fractional) and seeds. No running random generator, no state left from the
   frame before; what must be simulated steps from a fixed start on a fixed grid and is cached.
2. **An existing project's pictures do not change.** The film renderer's abilities are opt-in
   options of the renderer; new fields of existing records are optional, are absent from
   `packages/core/src/doc/defaults.ts`, and are read as `value ?? default`.
3. **Evaluating never writes the document**, and never writes into what the evaluator hands out.
4. **`scene.shots` and `scene.desk` are read and written by `packages/core/src/desk/shots.ts`
   alone.** A shot's film data never goes into the shot.
5. **Operators do the work**, once: the interface, the console and MCP call them. An operator is one
   undo step, says what it did, and refuses with a sentence that says what to do instead.
6. **No Node and no browser in `packages/core`.** What needs a host (decoding a compressed sound,
   encoding a video) is handed in as a function.
7. **Everything original.** Built-in characters, sets, sounds and music are made by the project's
   own code; what comes from elsewhere keeps its author and licence and is listed in the credits.
