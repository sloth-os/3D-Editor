# Script, shots and the edit

The story side of a film: the screenplay and what it calls for, the shots made from it, what the
film adds to each shot, the strips of the edit with titles, credits and subtitles, review notes, and
the checks that say what is still missing or wrong. Code: `packages/core/src/film`; operators:
`film.*`.

Part of [making an animated film](film.md): what a film is made of, how film time runs and how a
frame of it is drawn stand there.

- [The script](#the-script): the format, how text becomes scenes, numbers, lengths
- [Breakdown, cast and scenes](#breakdown-cast-and-scenes)
- [Shots from the script](#shots-from-the-script): how a scene is covered, styles, cameras
- [What the film adds to a shot](#what-the-film-adds-to-a-shot): status, light, transitions
- [Strips](#strips): sounds, pictures and colours over the cut
- [Titles, credits and subtitles](#titles-credits-and-subtitles)
- [Markers and review notes](#markers-and-review-notes)
- [Checks](#checks): every finding with its code
- [A film from its script, step by step](#a-film-from-its-script-step-by-step)
- [Limits](#limits)

## The script

The script is one shared text in [Fountain](https://fountain.io/syntax/), the plain-text screenplay
format: what a line is follows from how it looks. Two people can type in it at once, so operators
change only the characters that differ.

```text
Title: The Paper Boat
Author: M. Lindqvist

EXT. HARBOUR - DAWN #1#

MILA (9) runs down the pier, a PAPER BOAT in her hands.

MILA
(without looking up)
It only has to get to my dad.

CUT TO:
```

`film.script_set` writes it:

| Parameter    | What it does                                                                 |
| ------------ | ---------------------------------------------------------------------------- |
| `text`       | The whole script; or what comes in place of `find` or of `from`…`to`         |
| `find`       | A piece of the script to replace by `text`; it must stand there exactly once |
| `all`        | With `find`: replace every occurrence                                        |
| `from`, `to` | Characters of the script to replace by `text` (`to` alone missing: insert)   |
| `append`     | Puts `text` at the end, after an empty line                                  |

It answers with the scenes, the length estimate, and which scenes changed. Shots hang on scene
_numbers_: when a scene that has shots loses its number or disappears, the answer names the shots.

`parseFountain(text)` and `writeFountain(script)` read and write the format: title page, scene
headings with numbers, action, characters with extensions and dual dialogue, dialogue,
parentheticals, lyrics, transitions, centred text, page breaks, sections, synopses, notes
(`[[ … ]]`), boneyards (`/* … */`) and emphasis. Nothing is lost: each piece keeps the exact text it
was read from, and writing a script that was only read gives it back character by character. A piece
a program made or changed (delete its `raw`) is written in standard form, with a forcing mark where
it would read as something else. `fountainSpans` gives a text's styles, `fountainPlain` takes the
marks off.

Any text can be read, in time proportional to its length. Where the rules of the format would turn
common slips into nonsense, the parser is lenient: a heading needs no empty line around it, a name
that is a character elsewhere starts a cue without one, `ANNA:` is the cue ANNA, and a note or a
boneyard that is never closed is plain text.

### Scenes

`scriptScenes(script)` gives the scenes:
`{number, heading, int_ext, place, area, time, characters, lines, action, beats, seconds, eighths, …}`.

- **Heading.** `INT. OTTO'S SHED - BACK ROOM - NIGHT` is inside, at the place OTTO'S SHED, in the
  area BACK ROOM, at NIGHT. Times of day are known in English, German, French and Spanish;
  CONTINUOUS, LATER and SAME take the hour of the scene before.
- **Numbers.** A number stands between `#` marks at the end of the heading. Scenes without one are
  counted on from the one before: a scene put between 4 and 5 is 4A. `film.script_breakdown` and
  `film.shots_from_script` write the numbers into the script, so that links stay when scenes are
  added or moved.
- **Characters** are those who speak, and those a scene names or introduces: `MILA (9)`,
  `A ROBOT looks up`.
- **Lines** `{speaker, text, parenthetical, extensions, dual, seconds}`: a cue is one line, or
  several where a parenthetical parts it.
- **Beats** are the sentences of the action: who does what, what kind of action it is (somebody
  looks, walks, handles something, shows a face, something bursts …), things and sounds in capitals,
  words that ask for a camera (`CLOSE ON`, `WIDE`, `POV`).
- **Length.** A line takes the time to say its syllables, with breaths at commas and between
  sentences, at the voice's words per minute; a sound that speaks it gives its real length. A beat
  takes as long as its kind of action needs, longer the more there is to see. `eighths` is the
  length on the printed page, in eighths of a page, as schedules count it.

## Breakdown, cast and scenes

`film.script_breakdown {scene?, apply?, number_scenes?}` lists what the script calls for: scenes
with place, time, characters and seconds, the cast with its lines and scenes, places, things and
sounds in capitals. `apply: true` also

- writes the scene numbers into headings that have none (`number_scenes: false` leaves them),
- takes title, author and logline from the title page where the film has none,
- adds each character to the film's cast, played by the actor object of the same name if there is
  one, with a colour and a voice of its own,
- makes a record for each scene, with the set whose name is that of the place.

What is there already stays as it is.

`film.role {name, actor?, voice?, color?, notes?, rename?, remove?}` adds or changes a character of
the cast. `rename` changes the name in the script too, in cues and in the action.

`film.scene {number, set?, mood?, palette?, world?, lights?, look?, notes?, clear?}` says what holds
for all shots of a scene: its set, its light, its look
([inheritance](film.md#the-film-in-a-project)).

`film.settings` holds the film: `title`, `logline`, `author`, `aspect` (2.39 or `'2.39:1'`, null for
the whole frame), `fade_in`, `fade_out`, `fade_color`, `fade_shape`, `tail`, `burn_subtitles`,
`sets` (the collections that are sets).

`film.describe {scene?, detail?}` tells the whole film as text and as data: scenes, shots with film
time and timecode, strips, sounds, lengths, and what is missing. It is the first thing to call on a
film one does not know.

## Shots from the script

`film.shots_from_script` proposes the shots of a scene as a director and an editor would cover it,
and makes them. The plan is a function of the script and the parameters alone.

| Parameter  | Default   | What it does                                                               |
| ---------- | --------- | -------------------------------------------------------------------------- |
| `scene`    | all       | A scene number, or a list of them                                          |
| `style`    | `CLASSIC` | How it is covered (below)                                                  |
| `pace`     | 1         | 2 cuts twice as fast, 0.5 half as fast; lines keep the time they need      |
| `cameras`  | `AUTO`    | `AUTO`: cameras where the actors are cast and stand in the scene; `NONE`   |
| `handles`  | 12        | Free frames of the scene's timeline between two script scenes              |
| `replace`  | false     | Takes a scene's shots out first, with their cameras and what hangs on them |
| `captions` | true      | A `SUPER:` of the script becomes a title on its shot                       |
| `apply`    | true      | false only tells the plan                                                  |

**What is planned.**

- A place that is new, or a new time of day, is established first: extremely wide outside, wide
  inside. Then the master: everybody who is there.
- Dialogue is cut by who speaks and who listens. It begins in the two-shot and goes closer as the
  scene goes on: over the shoulder, medium close, close. Short exchanges stay in one shot; a long
  line is cut at the end of a sentence to the one who listens. A voice from off (O.S., V.O.) lies
  over the listener or the place.
- Action is shown by what happens: a walk needs the whole figure, hands a medium shot, a face a
  close one. What somebody looks at follows the look. A thing in capitals gets an insert.
- After a run of tight shots the scene opens again; a scene ends on its last reaction.
- No two shots after another look the same: the size changes by at least a third, or the camera
  turns by at least 30°. All cameras of a scene stay on one side of the line between its two main
  characters (the 180° rule), so everybody keeps looking the same way.
- A shot lasts as long as what it shows needs: its line with a breath before and after, its action,
  and at least the time an eye needs for its size (about 1 s for a face, 2 for a figure, 3 for a
  place).

| Style      | Cutting                                                            |
| ---------- | ------------------------------------------------------------------ |
| `CLASSIC`  | The rules above                                                    |
| `LYRICAL`  | Few, long, wide shots that move slowly; hardly any inserts         |
| `DYNAMIC`  | Many short shots, close and low, the camera moves with the figures |
| `COMEDY`   | Two-shots and full figures held long enough to see the reaction    |
| `SUSPENSE` | Slow and close: faces, hands, things; the camera creeps in         |

**What is made.** The shots are named `4-010`, `4-020` … (room for shots in between), come into the
cut in the script's order, and are linked to their scene. In the scene's timeline a script scene
plays through without a break, its shots one after the other; between two script scenes lie
`handles` free frames. The answer gives each scene's film and scene frames, and for each shot what
it shows and which lines are heard in it from which frame: that is where the actors have to be and
to act.

Where the characters of a shot are cast (`film.role`), or an actor bears their name, and stand in
the scene, the shot gets a camera from the desk's solver
([director-desk.md](director-desk.md#concepts)). Otherwise it is planned: framing, angle, move, whom
it shows, and a description in its notes. Calling the operator again on such a scene gives the
planned shots their cameras; it never changes a shot that has one, nor removes one without
`replace: true`.

## What the film adds to a shot

`film.shot` changes what the film knows of one or several shots:

| Parameter                 | What it is                                                           |
| ------------------------- | -------------------------------------------------------------------- |
| `shot`                    | Id or name, or a list of them                                        |
| `scene`                   | Number of the script scene it belongs to                             |
| `status`                  | `PLANNED`, `BLOCKING`, `ANIMATION`, `LIGHTING`, `EFFECTS`, `FINAL`   |
| `lines`                   | The scene's lines heard in it, by number from 1, one after the other |
| `sets`                    | The sets it plays in, null for its scene's                           |
| `world`, `lights`, `look` | What it changes of the light and the look; given fields only         |
| `gap`                     | Empty film frames before it                                          |
| `speed`                   | Scene frames per film frame: 0.5 is slow motion                      |
| `hold`                    | Film frames it stays on its last frame                               |
| `board`                   | An image that stands for it until it is drawn                        |
| `clear`                   | Fields to set back                                                   |

`film.transition {shot, type, length, color, angle_deg, softness}` says how a shot begins from the
one before it: `CUT`, `DISSOLVE`, `DIP` (through a colour), `WIPE`, `PUSH`, `IRIS`, `WHIP`. It
answers with the length the shots allow and the scene frames each side has to spare; without any,
the transition shows a held frame.

`scriptLinePlaces(doc)` says where in the film each line of the script is heard. Shots made from the
script know it; for the others the lines are laid out over the shots of their scene in order.
Subtitles and spoken lines go by it.

## Strips

A strip lies over the cut: a sound, a title, a subtitle, an image, a flat colour, or a change of the
look. It counts from the film's start, or moves with a shot (`shot`): then it stays on its place
when the shots before it get longer. Times are film frames.

| Operator            | Parameters                                                                      |
| ------------------- | ------------------------------------------------------------------------------- |
| `film.strip_add`    | `type`, `frame_start`, `frame_length`, `shot`, `channel`, and the type's fields |
| `film.strip_update` | `strip` (or a list), any field, `clear`                                         |
| `film.strip_move`   | `strip` (or a list), `to` (film frame) or `by`, `shot`, `channel`               |
| `film.strip_split`  | `strip`, `frame` (film frame)                                                   |
| `film.strip_remove` | `strip` (or a list)                                                             |

| Type         | Fields                                                                          |
| ------------ | ------------------------------------------------------------------------------- |
| `SOUND`      | `sound`, `bus`, `gain_db`, `pan`, `offset`, `speed`, `loop`, `envelope`         |
| `TITLE`      | `text`, `style`                                                                 |
| `SUBTITLE`   | `text`, `speaker`, `style`                                                      |
| `IMAGE`      | `image`, `fit`, `scale`, `shift`                                                |
| `COLOR`      | `color`                                                                         |
| `ADJUSTMENT` | `look`                                                                          |
| all          | `name`, `fade_in`, `fade_out`, `mute`, `lock`; pictures also `opacity`, `blend` |

Without a `channel` a strip takes the lowest free one; pictures are drawn from the lowest channel
up. A new channel is free when no strip on it overlaps the new one. A split sound goes on where it
was cut: the second part's `offset`, level curve and fades are set so that nothing is heard of it.

## Titles, credits and subtitles

`film.title {preset, text, second?, shot?, frame?, length?, card?, style?}` makes a title strip:

| Preset        | What it is                                                                        |
| ------------- | --------------------------------------------------------------------------------- |
| `OPENING`     | The film's title over the first picture; `second` is a line under it (the author) |
| `CHAPTER`     | A chapter or act, with an optional second line                                    |
| `LOWER_THIRD` | A name and what it is, low on the left                                            |
| `CAPTION`     | Place or time, small and low on the left, letter by letter                        |
| `BIG_WORD`    | One word that fills the picture                                                   |
| `CARD`        | A text to read, over black or a picture                                           |
| `CREDIT`      | A single credit over the picture                                                  |
| `THE_END`     | The end, after the last shot                                                      |

- `length` left out is as long as the text takes to read, never less than two seconds.
- `card: true` makes room for it: the shot's `gap` grows, and the title stands on the empty frames.
- `style` changes any field of the style: `font`, `size` (the letters' em, a share of the picture's
  height), `color`, `align`, `x`, `y`, `tracking`, `leading`, `outline`, `shadow`, `background`,
  `animation`.

`layoutTitle(text, style, aspect)` measures and wraps a title; everything that draws, checks or
times titles uses it. The text wraps at 90 % of the width. `x` is its left edge, middle or right
edge by `align`; `y` 0 puts its top at the top of the picture, 1 its bottom at the bottom, 0.5 its
middle in the middle.

`film.credits {sections?, auto?, style?, length?, replace?}` makes the end credits in the film's
tail: a `ROLL` or `CARDS`. `auto` (on) takes the title and the author, the cast with its characters,
and the credits and licences of sounds, fonts, models and images; `sections` are put before them.

`film.subtitles {from, scene?, cues?, replace?, max_chars?, max_lines?, cps?}` makes subtitle
strips:

- `SCRIPT`: the lines of the script, at the frames they are heard;
- `SOUNDS`: what the film's dialogue strips say, by the times of their words;
- `CUES`: your own, `[{from, to, text, speaker?}]` in seconds.

They are broken at the ends of sentences and clauses into two lines of at most 42 characters, last
from 5/6 of a second to 7 seconds and long enough to read (17 characters a second where there is
room), leave two frames between them, and move with their shot. Two who speak at once share one
subtitle, each on a line that begins with a dash.

## Markers and review notes

`film.marker_set {marker?, name, frame, space, color}` names a frame of the film (`FILM`) or of the
scene (`SCENE`); `film.marker_remove` takes markers away.

`film.note_set {shot, note?, text, author, frame?, resolved?}` writes a note of a review to a shot,
on one of its frames or on all of it; with `note` it changes one, and `resolved: true` closes it.
`film.note_remove` deletes notes.

## Checks

`film.check {scene?, shots?, min_severity?}` (`filmChecks(doc)`) looks through the film and gives
findings `{code, severity, shot, strip, frame, message, fix}`, the worst first. An `error` shows in
the finished film as a fault; a `warning` probably does; an `info` says what is not done yet.

| Code                     | Severity | Found when                                                                       |
| ------------------------ | -------- | -------------------------------------------------------------------------------- |
| `no_script`              | info     | The film has shots but no script                                                 |
| `no_shots`               | warning  | The film has a script but no shots                                               |
| `scene_without_shots`    | warning  | No shot belongs to a scene                                                       |
| `scene_number_twice`     | warning  | Two scenes have the same number                                                  |
| `role_not_cast`          | info     | A character has no actor                                                         |
| `no_scene`               | info     | A shot belongs to no scene                                                       |
| `unknown_scene`          | warning  | A shot's scene is not in the script                                              |
| `no_camera`              | error    | A shot has no camera, or its camera is gone (planned shots: info)                |
| `not_final`              | info     | Shots are not finished, by status                                                |
| `set_missing`            | error    | A shot or scene names a set that is gone                                         |
| `image_missing`          | error    | A board or an image strip names an image that is gone                            |
| `sound_missing`          | error    | A sound strip has no sound                                                       |
| `font_missing`           | warning  | A title's font is gone: the built-in one is drawn                                |
| `shot_too_short`         | warning  | A shot is over before an eye has read it (by its size and what is in it)         |
| `shot_too_long`          | warning  | A shot is much longer than what happens in it                                    |
| `line_cut_off`           | warning  | A shot ends before the line in it is said                                        |
| `same_framing`           | warning  | Two planned shots after another show the same people from the same side and size |
| `jump_cut`               | warning  | Two shots after another change neither size nor angle enough                     |
| `line_crossed`           | warning  | A camera stands on the other side of the line of its scene                       |
| `transition_too_long`    | warning  | A transition does not fit its shots and is shortened                             |
| `transition_no_handles`  | info     | A transition holds a frame, because no free frames lie beside the shot           |
| `strip_lost`             | warning  | A strip's shot is not in the film                                                |
| `strip_empty`            | warning  | A strip has nothing to show or to play                                           |
| `strip_outside`          | warning  | A strip begins before the film or ends after it                                  |
| `strip_in_gap`           | info     | A subtitle or a look change lies over empty frames                               |
| `title_too_short`        | warning  | A title cannot be read in its time                                               |
| `title_outside`          | warning  | A title leaves the safe area (5 % from every edge)                               |
| `titles_overlap`         | warning  | Two texts lie on each other at the same time                                     |
| `subtitle_too_fast`      | warning  | More than 20 characters a second                                                 |
| `subtitle_too_long`      | warning  | A line of more than 42 characters, or more than two lines                        |
| `subtitle_length`        | warning  | Shorter than 5/6 of a second or longer than 7 seconds                            |
| `subtitles_overlap`      | warning  | Two subtitles at the same time                                                   |
| `dialogue_overlap`       | warning  | Two dialogue sounds play over each other                                         |
| `no_sound`               | warning  | The film is silent                                                               |
| `uncredited`             | warning  | A sound, font, model or image asks for a credit that no title gives              |
| `no_title`, `no_credits` | info     | No title strip at the start, none after the last shot                            |
| `length_off`             | info     | The film is much longer or shorter than the script reads                         |
| `notes_open`             | info     | Notes of a review are not resolved                                               |

The desk's own checks run too, scene by scene, and keep their codes
([director-desk.md](director-desk.md#concepts)): figures out of the frame, hidden or cut off,
cameras in walls, feet in the floor. What the desk says between shots of different script scenes is
left out: they play elsewhere.

## A film from its script, step by step

```json
[
  { "op": "film.script_set", "params": { "text": "Title: The Paper Boat\n…" } },
  { "op": "film.script_breakdown", "params": { "apply": true } },
  {
    "op": "desk.actor_add",
    "params": { "kind": "child", "name": "Mila", "location": [-0.6, 0, 0], "facing_deg": 90 }
  },
  {
    "op": "desk.actor_add",
    "params": { "kind": "elder", "name": "Otto", "location": [0.7, 0, 0], "facing_deg": -90 }
  },
  { "op": "film.role", "params": { "name": "MILA", "actor": "Mila" } },
  { "op": "film.role", "params": { "name": "OTTO", "actor": "Otto" } },
  { "op": "film.shots_from_script", "params": { "scene": "1" } },
  { "op": "film.title", "params": { "preset": "OPENING" } },
  { "op": "film.subtitles", "params": { "from": "SCRIPT" } },
  { "op": "film.credits", "params": {} },
  { "op": "film.check", "params": {} }
]
```

1. `film.script_breakdown` answers with the scenes, who is in them and how long they are.
2. `film.shots_from_script` answers with the shots of scene 1 and the scene frames of each: animate
   the actors there. The cameras are solved for where the actors stand at those frames; after moving
   them, `desk.shot_solve` places the cameras anew.
3. `film.describe` shows the film so far; `film.check` says what to do next.

## Limits

| What                      | Limit                      |
| ------------------------- | -------------------------- |
| Script                    | 1,000,000 characters       |
| Shots of a project        | 512                        |
| Strips                    | 2,000, on channels 1 to 64 |
| Text of a title           | 20,000 characters          |
| Cast                      | 200 roles                  |
| Markers                   | 2,000                      |
| Notes of a shot           | 200 of 2,000 characters    |
| Subtitle cues in one call | 2,000                      |

The word lists that tell a look from a walk are English. Scripts in other languages are read, parted
into scenes and timed; their action is covered by its length alone.
