# Script, shots and the edit

The story side of a film: the screenplay and what it calls for, the shots made from it, what the
film adds to each shot, the strips of the edit with titles, credits and subtitles, review notes, and
the checks that say what is still missing or wrong. Code: `packages/core/src/film`; operators:
`film.*`.

Part of [making an animated film](film.md): what a film is made of, how film time runs and how a
frame of it is drawn stand there.

- [The script](#the-script): the format, how text becomes scenes, numbers, lengths
- [Breakdown, cast and scenes](#breakdown-cast-and-scenes)
- [Who stands where](#who-stands-where): the characters of a scene on the marks of its set
- [Shots from the script](#shots-from-the-script): how a scene is covered, styles, cameras
- [Acting the script](#acting-the-script): the characters do and say what is written
- [What the film adds to a shot](#what-the-film-adds-to-a-shot): status, light, transitions, trims
- [The time of the film](#the-time-of-the-film): longer and shorter, the rhythm, another order
- [Storyboards](#storyboards): a film to look at before anything is built
- [Strips](#strips): sounds, pictures and colours over the cut
- [Titles, credits and subtitles](#titles-credits-and-subtitles)
- [Markers and review notes](#markers-and-review-notes)
- [Checks](#checks): every finding with its code
- [What to do next](#what-to-do-next): the steps of a film, and everything ready-made it can use
- [Files for other programs](#files-for-other-programs): cut lists, subtitles, tables, and back
- [A film to begin with](#a-film-to-begin-with): `film.quickstart`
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

A script that comes back from the writer's own program does not have the numbers the film wrote into
its headings. Its scenes are then laid beside those of the script before, by their words and
headings: one that is the same scene gets its number back, wherever it stands now
(`numbers_given_back`), and one that was not there gets a number of its own between its neighbours
(`new_scenes`: `A1` before 1, `1A` after it). A number that shots still have is given to no other
scene, unless nothing of the whole script is as it was: then it is another story, numbered from 1.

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
  `A ROBOT looks up`. What follows a name where it first comes describes them: after
  `TOVE, 8, a girl in a red scarf, crosses the square.` the breakdown knows her age and what she
  wears, and offers the character that comes closest.
- **Lines** `{speaker, text, parenthetical, extensions, dual, seconds}`: a cue is one line, or
  several where a parenthetical parts it.
- **Beats** are the sentences of the action: who does what, what kind of action it is (somebody
  looks, walks, handles something, shows a face, something bursts …), things and sounds in capitals,
  words that ask for a camera (`CLOSE ON`, `WIDE`, `POV`). A verb the reader does not know is judged
  by the word after it (`Mira waters the plants`: work of the hands); what somebody's eyes or hands
  do, they do; `it` is what the sentence before tells of. Short, plain sentences in the present are
  read best.
- **Length.** A line takes as long as its role's voice needs for it ([sound](film-sound.md#voices)),
  whispered or shouted as its parenthetical says, so shots made from the script have room for what
  is said in them. A sound that says it gives its real length; what the voices cannot read (another
  alphabet) is timed by its syllables and breaths, at the voice's words per minute. A beat takes as
  long as its kind of action needs, longer the more there is to see. `eighths` is the length on the
  printed page, in eighths of a page, as schedules count it.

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
the cast. `voice` is one of the [ready voices](film-sound.md#voices) by its name (`"GIRL"`), or
settings of which only those given change (`{"rate": 110}`), with `like` those of a ready voice
(`{"like": "OLD_MAN", "rough": 0.6}`). `rename` changes the name in the script too, in cues and in
the action.

Who has no actor yet is brought in with the calls of [the step `cast`](#what-to-do-next). They make
people as the script tells of them where they come in:
`NORA (34), a baker in a red dress and a straw hat,` is a woman of that age in those clothes,
`MOSS, a small green creature,` a green monster. Whether a man or a woman is meant is taken from he
or she, from words such as `mother`, else from the first name. What is not told is left to chance,
by the name: the same script gives the same people, and no two of them have the same hair or the
same main colour of clothes. `character.update` or a preset changes them.

`film.scene {number, set?, only?, not_only?, hide?, show?, mood?, palette?, world?, lights?, look?, notes?, clear?}`
says what holds for all shots of a scene: its set, its light, its look
([inheritance](film.md#the-film-in-a-project)). A scene that gets a set gets the sky, sun and mist
of that set with it, unless somebody has given it others; `world` changes single values of them.

Where several scenes share a set, `only` names the things that are there in this scene alone: the
boat that lies on the beach in the last one. What hangs from them goes with them. A thing may be
kept to several scenes, one call each; `not_only` takes it back, and a thing kept to no scene is
seen wherever its set is. The planner looks for the things of a scene among those that are there.
(It stands in the custom property `film_scenes` of the object: `"2, 5"`.)

`hide` takes things of the set out of all shots of the scene, `show` puts them back
([what the film adds to a shot](#what-the-film-adds-to-a-shot)).

### Costumes

Nobody wears the same through a whole story. `film.costume {scene | shots, who, wears}` says what
people have on in a scene of the script, or from one shot of it to another:

```json
[
  { "op": "film.costume", "params": { "scene": "2", "who": "MILA", "wears": "striped pyjamas" } },
  {
    "op": "film.costume",
    "params": { "shots": ["2-040", "2-050"], "who": "MILA", "wears": "red coat, boots" }
  },
  {
    "op": "film.costume",
    "params": { "scene": ["5", "6"], "who": ["MILA", "OTTO"], "wears": "winter clothes" }
  }
]
```

`wears` is the name of an [outfit](film-characters.md#outfits) somebody has, or words of a script,
from which one is made for who has none like it yet. `usual` are the clothes they wear as a rule.
Single garments go over what is worn there: in a scene over the usual clothes, in a shot over those
of its scene, so Mila has her coat over the pyjamas above; `"usual, red coat"` has her in her usual
clothes and the coat. `null` says nothing any more: a shot then shows what its scene says, a scene
the usual clothes. Everything else of the people stays as it is, their walks, faces and lines, and
the cameras.

**From the script.** `film.script_breakdown` tells in `costumes` what the script has people wear:

- `MILA (8), in her nightgown, sits on the bed.` `They all wear winter clothes.` `Otto, barefoot,`:
  worn from the beginning of the scene.
- `Mila puts on her red coat.` `Otto takes off his hat.` `Mila gets dressed.`: worn from the shot
  after the one in which that happens. The change itself is not acted out: it lies in the cut.
- What somebody has on stays on in the next scene while it plays at the same time of day, or says
  none. At another hour, on another day, in a flashback or a dream they wear the usual clothes until
  the script says something else. `MORNING` after any other hour is the next day.

[The steps](#what-to-do-next) `cast` and `shots` have the calls for what the film does not show yet,
`film.quickstart` makes them, and `film.check` says `costume_missing`. It says so too where somebody
is to wear an outfit they no longer have, and is seen in the usual clothes. Once somebody has said
what is worn in a scene or a shot, `usual` too, that counts. The clothes an introduction tells of
(`OTTO (70), a sailor in a blue sweater,`) are the usual ones, but for those of the night, the beach
or the snow, which belong to the scene that speaks of them.

Not understood: a garment that goes from one to another (`puts his coat around her`), and clothes
that are only spoken of in the dialogue.

### The film's settings

`film.settings` holds the film: `title`, `logline`, `author`, `aspect` (2.39 or `'2.39:1'`, null for
the whole frame), `fade_in`, `fade_out`, `fade_color`, `fade_shape`, `tail`, `burn_subtitles`,
`sets` (the collections that are sets).

`film.describe {scene?, detail?}` tells the whole film as text and as data: scenes, shots with film
time and timecode, strips, sounds, lengths, and what is missing. It is the first thing to call on a
film one does not know. The text is a table: a line for every shot with its film frame, timecode,
name, length, framing and movement, what it is to show and who says what in it, and then what lies
over the shots.

## Who stands where

`film.stage` puts the characters of a script scene into its set: where each stands, sits or lies
when the scene begins, and whom they face. `film.shots_from_script` does the same for characters
nobody has placed yet, before it looks for cameras.

| Parameter  | Default | What it does                                                               |
| ---------- | ------- | -------------------------------------------------------------------------- |
| `scene`    |         | Number of the script scene                                                 |
| `places`   | none    | Places given by hand, one for each character named (below)                 |
| `mark`     | by rule | The mark of the set everybody else gathers at                              |
| `distance` | by rule | Metres between two who stand together                                      |
| `keep`     | true    | Who has a place in this scene keeps it; false finds everybody a new one    |
| `clear`    | false   | Forgets the places of the scene and takes the keys out that came from them |
| `apply`    | true    | false only tells who would stand where                                     |

A place given by hand is `{who, mark?, at?, beside?, facing?, pose?, from?}`:

- `who` is a name of the cast.
- `mark` is a mark of the set, `at` a point `[x, y]` of the scene (or `[x, y, z]`; without z the
  feet are on the ground), `beside` another character: one of the three.
- `facing` is in degrees (0 towards −Y, where a set is open to the audience, 90 towards +X), or the
  name of a character, a mark or a thing, or a point.
- `pose` is a pose of the desk (`stand`, `sit`, `kneel` …).
- `from` says how many seconds after the scene's beginning they come in; they are away until then.

**Marks.** `set.create` gives its sets marks. In a set built by hand every empty called `Mark …` is
one, its front (−Y) the way somebody there looks; with the word "seat" in its name one sits on it.

The others are placed by what the action says and by the room there is:

- **At a mark.** "Anna sets the lantern on the bench" puts her at the mark `bench`, turned to the
  bench; "sits in the armchair" on that seat. Several who are at one mark stand round it. What
  somebody walks to, looks at or leaves is not where they begin.
- **On the way.** Who walks somewhere begins a few steps from there, on ground they can walk; who is
  met waits for them. "Walks up the pier" leads along it: they begin on the side of its other end.
  Two who go to each other come from two sides. Who throws something to another stands 3.2 m off.
  Who takes a thing with the first thing they do begins at an arm's length from it.
- **Steering.** Who steers, or turns the wheel, before they go anywhere is at the helm of the boat
  from the start.
- **At a thing.** Where no mark is meant, a thing of the set is found by its name: "hides behind the
  crates", "stands by the lamp", "sits on the log". Of several called alike the one nearest to where
  the scene plays is taken.
- **Together.** The others gather at the mark the heading names (`EXT. VILLAGE - CHURCH DOOR`), else
  at the one with the most room; who talks with somebody stays in their hearing. Two face each other
  across the picture, as far apart as people talk (about 1.2 m, less with a child), both turned a
  little towards the audience. More stand in a half circle that is open towards it, the two who talk
  most at its ends.
- **Sitting and lying.** Who sits down does so on a seat, next to the others who share it, else on
  the edge of something of the right height nearby (a step, a rim, a log), else on the ground. Who
  sleeps lies on the bed or the sofa.
- **Coming in.** Who enters does so at the door, with the first shot that shows them; until then
  they are away. When that shot moves, they come with it.
- **Room.** Nobody stands in a thing, in a wall or in somebody else, nor out in the garden when the
  scene is in the room. Feet are on the ground, on a slope too.
- **Seen.** Where the set has a wide camera place that shows where the scene plays, nobody hides
  another or is hidden in its picture. That camera is the audience people turn to when it stands far
  from the set's front.
- **Off stage.** Who is in the cast but not in this scene is put away for it, and comes back in the
  next scene they are in. In a scene with nobody in it, everybody who has a place in another scene
  is away. Who is animated in the scene already, or was put on a free place of it by hand, is left
  alone (`left` in the answer).

Places belong to the scene (`film.scenes[number].staging`) and are keyed as a cut in the free frames
before its first shot: a dissolve finds everybody at their places, and what somebody does in one
scene does not run into the next, whichever is animated first. A scene without shots has no frames
yet; its places wait for them. `film.shots_from_script` keys them anew where the shots are then, and
trimming a shot keeps them good; after other changes of the shots or the cast `film.check` finds
`places_outdated`, and `film.stage` with the scene's number keys them anew. The answer says who
stands where, and why.

### On board

A boat on the waves, a cart that is pulled, a lift, a carousel: whoever stands on something that
goes somewhere goes along with it. Nothing has to be said for that. A thing carries people when it,
or what it hangs from, has keys of its place, floats (`fx.float`), is driven or held by a
constraint, and has marks of the set on it or somebody standing on it.

- **It lies still for them.** Where people stand and what they do on it is worked out as if the
  thing lay where it was built: a walk over the deck is a walk over the deck, whatever the sea does.
  The constraint `Aboard <thing>` on the character brings them along. It counts as long as they are
  on the thing: who steps ashore stays there, who comes on board leaves with it.
- **Points are those of the picture.** `at` in `film.stage` is where somebody stands when the scene
  begins, on the boat as it lies then. The answer names what carries whom (`aboard`).
- **The world goes about them.** When everybody of a scene is on the same thing and it travels or
  turns, they look and turn to where the shore is by then, not to where it was.
- **When it changes.** New keys of the boat need nothing: everybody comes along. When it only begins
  to go after the scene was staged, `fx.float` and `fx.ocean_add` with `floats` tie who is on it;
  after other keys `film.check` finds `left_behind`, and `film.stage` with the scene's number ties
  them.
- **By hand.** Who is parented to the thing, or held to it by a constraint of your own, is left as
  they are.
- **What they take** from it into their hands leaves its table and goes with the hand; what they put
  down on it goes with it again.

Cameras go along, too: one that is on the boat rocks with it and sees the horizon lean; one beside
it that shows its people whole or closer keeps up with it, but stays level; one that looks at the
boat from farther off stays where it is and sees it go, unless it would lose them before the shot
ends. `film.camera` does the same for the places you give it and takes `aboard` to say otherwise.
Moves of such a camera, `desk.camera_move` included, are moves over the deck.

From there [the acting](#acting-the-script) goes on, or your own animation: `desk.actor_move` with
`frame_start` in a shot's frames. After moving somebody by hand,
`film.shots_from_script {"scene": "1", "cameras": "AGAIN"}` solves the cameras anew.

## Shots from the script

`film.shots_from_script` proposes the shots of a scene as a director and an editor would cover it,
and makes them. The plan is a function of the script and the parameters alone.

| Parameter  | Default   | What it does                                                                   |
| ---------- | --------- | ------------------------------------------------------------------------------ |
| `scene`    | all       | A scene number, or a list of them                                              |
| `style`    | `CLASSIC` | How it is covered (below)                                                      |
| `pace`     | 1         | 2 cuts twice as fast, 0.5 half as fast; lines keep the time they need          |
| `cameras`  | `AUTO`    | `AUTO`: for shots without one; `AGAIN`: anew for all; `NONE`: plan only        |
| `handles`  | 12        | Free frames of the scene's timeline between two script scenes                  |
| `replace`  | false     | Takes a scene's shots [out](#shots-that-go) first, with their cameras          |
| `captions` | true      | A `SUPER:` of the script becomes a title on its shot                           |
| `stage`    | `AUTO`    | `AUTO`: with the cameras, [places](#who-stands-where) for who has none; `NONE` |
| `apply`    | true      | false only tells the plan                                                      |

**What is planned.**

- A place that is new, or a new time of day, is established first: extremely wide outside, wide
  inside. Then the master: everybody who is there.
- Dialogue is cut by who speaks and who listens. It begins in the two-shot and goes closer as the
  scene goes on: over the shoulder, medium close, close. Short exchanges stay in one shot; a long
  line is cut at the end of a sentence to the one who listens. A voice from off (O.S., V.O.) lies
  over the listener or the place.
- Action is shown by what happens: a walk needs the whole figure, hands a medium shot, a face a
  close one. Who does something together is seen together. What somebody looks at follows the look:
  a small thing close, a building or something far away with the eyes of who looks. What happens to
  a thing somebody holds, close to somebody (`past her face`) or between two is seen with them. A
  thing in capitals gets an insert, as large as the thing is. Of "something scratches at the door"
  the picture shows the door.
- A word of the script finds the thing that bears it in its name: 'Firefly on the Rock' is a
  firefly. Of several the one that was made for this scene alone comes first, then one of its set.
- After a run of tight shots the scene opens again; a scene ends on its last reaction.
- No two shots after another look the same: the size changes by at least a third, or the camera
  turns by at least 30°. All cameras of a scene stay on one side of the line between its two main
  characters (the 180° rule), so everybody keeps looking the same way. Between people at different
  places (one in the lamp room, one out at sea) there is no such line, and a picture from so far
  away that people are dots in it (less than a twentieth of its height) has no side of it.
- Nobody is seen before the script has them come in; then the picture is cut to them.
  `comes down the pier` or `runs over the sand` is an entrance too when it is the first the scene
  tells of them and others were there before. When one gives another something, throws it to them or
  takes it from them, both are in the picture.
- A `SUPER:` lies on the picture of the sentence it stands with, one that stands first on the
  picture that opens the scene. Several after one another go to one picture each; what is left over
  at the end shares the last one, one under the other.
- A shot lasts as long as what it shows needs: its line with a breath before and after, its action,
  a title to be read, and at least the time an eye needs for its size (about 1 s for a face, 2 for a
  figure, 3 for a place). Where characters play the roles and there is a place to play in, the
  action is walked through first ([Acting the script](#acting-the-script)) and the scene cut by the
  time it takes: a shot is not over before a thrown ball is caught, somebody sits, or is most of the
  way there. `apply: false` tells the lengths by the words alone.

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
it shows and which lines are heard in it from which frame. `film.perform` has the characters act on
these frames.

Where the characters of a shot are cast (`film.role`), or an actor bears their name, and stand in
the scene, the shot gets a camera from the desk's solver
([director-desk.md](director-desk.md#concepts)). A thing is found by its object's name (`PAPER BOAT`
is `Paper Boat`), or by what the pieces of the sets are also called ('the fire' is the fireplace):
it is framed whole, a little round its corner, from the side the scene is filmed from. An empty
shown as a sphere or a cube names a part of something larger, as sets do for the lamp of a
lighthouse. An effect (`fx.add`) is framed by what is seen of it, a fire by its flames. What is
larger than any picture (a beam of light, the sea) is shown from the camera spot of the set that
shows where it comes from. What somebody sees far away that no object stands for (the horizon) is a
view from their eyes, the way they look or past the others, where it is open there; in a room it is
the view out of the window, up to which they go. The sky, the moon or the first snow are seen the
way somebody looks up: past the roofs and the tree tops.

A picture of one person alone sees as much of their face as it can, from its first frame to its
last. Who walks is seen to come, from ahead and a little to the side, and the camera goes with them
where it has room; who walks off and turns back to speak is seen from where they turn to. The 180°
line holds while somebody walks towards the other or away from them. A way that leads elsewhere is a
line of its own, filmed from the side the scene is seen from.

In a [set](film-sets.md#filming-in-a-set) the cameras are placed as a crew would:

- Shots that establish the place take one of the set's own views (its camera spots): the wide one
  first, another one each time the film comes back. When somebody does something in such a shot,
  only a view that shows them well will do, else it is a wide shot of them.
- A camera stands in the open, above the ground, and sees faces past houses, trees and furniture. It
  turns round its subject until it does, on its side of the line and not behind the face, or rises.
- Where the set is too narrow, it comes closer and takes a wider lens, so that the size of the shot
  stays: not below 18 mm, 28 mm for faces.
- A move goes only as far as it has room, and no faster than a film's: the moves of the
  [library](director-desk.md#camera-moves) are made to be read at a glance. Here a push-in comes
  nearer by a seventh of the way in a shot of up to five seconds and by a third in one of twelve; a
  camera turns, pans, tilts, slides and rises at a pace the eye goes along with.
- It does not set off with the cut and stop at the next one: in a shot of more than three seconds it
  rests for half a second before and after a move. A push-in waits for the line it goes in on, the
  last one of whom the shot is of, and holds once that is said.
- Nobody who does not belong into the picture stands right before the lens or with the head cut off
  beside the subject, and it does not show what lies past the open side of a room. Those who do
  belong into it stand beside each other, not one before the other, as long as the shot lasts, and
  no post or rail crosses a face.
- Heads are in a picture whole, hair and all, or not at all. In a picture of several the camera aims
  where there is as much room beside the one at the left as beside the one at the right, as the lens
  sees them. Beside somebody alone half the face of their neighbour at the edge would be seen before
  everything else: there the camera turns a little, or takes a slightly longer lens, until the
  neighbour is in the picture or out of it, and leaves room where a face looks.
- People are framed as large as they stand: a face is as large in a close-up when they sit. Who lies
  is filmed from the side.
- What somebody sees is filmed from their eyes, if they see it from where they are; else the thing
  is shown itself. Over a shoulder is filmed up to 6 m.
- A shot of an effect that is all around (rain, fireflies) shows the place from another of its
  views. So does a shot of a thing nobody has made: it names the thing in `missing`, and
  `film.check` tells it as `missing_thing`.
- Where nothing helps, the shot says `blocked: true`, and `film.check` what stands in the way.

Where the people are missing, or a thing in a scene without a set, the shot is planned: framing,
angle, move, whom it shows, and a description in its notes; the answer says in `no_camera` why.
Calling the operator again on such a scene gives the planned shots their cameras, and the shots of
things that have come their own pictures. Any other shot keeps its camera unless `cameras: "AGAIN"`
asks for new ones, and none is removed without `replace: true`. Where the people acted for the shots
that go, what `film.perform` had them do is taken back with them, but for what was changed by hand;
`acting_to_do` names these scenes: call it again.

The plan is kept in the shot (`shot_film` → `plan`): `purpose`, `who`, `what`, `text`, and `lines`
with the frames they are heard at. Subtitles, checks and the description of the film read it.

## A scene that is rewritten

Scripts change while a film is made. The shots keep which lines and which action they show, in the
words the script had then. `film.conform` lays them beside the script of today and brings the scene
up to date: a shot whose lines stay keeps its camera, its light, its sounds and whatever else was
done to it by hand. Without `apply` it only tells what changed and what it would do.

| Parameter | Default       | What it does                                                                                       |
| --------- | ------------- | -------------------------------------------------------------------------------------------------- |
| `scene`   | the rewritten | A scene number, or a list of them                                                                  |
| `apply`   | false         | true does what the answer tells                                                                    |
| `style`   | as it was cut | How new shots are planned, as in [`film.shots_from_script`](#shots-from-the-script)                |
| `pace`    | as it was cut | 2 cuts new action twice as fast                                                                    |
| `remove`  | false         | Takes [shots of which nothing is left out of the film](#shots-that-go)                             |
| `finish`  | false         | Also runs the calls of `next`: speaks the new lines, has the scene acted, lays the subtitles again |

Lines and sentences of the action are found by their words, and a line also by who says it at its
place. Each of them is one of these:

| `is`       | What it is                          | What becomes of it                                                                                                                                               |
| ---------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KEPT`     | Word for word the same              | Nothing                                                                                                                                                          |
| `REWORDED` | Other words in its place            | Its shot gets the time the new words need, or gives back what they leave where nothing moves. The voice, the subtitles and the mouth of the old words go         |
| `NEW`      | No shot has it                      | It goes into the shot before or after it, if that shows who speaks or acts and does not get too long, else it gets shots of its own between them                 |
| `GONE`     | The script does not have it anymore | Its voice, subtitles and mouth go, and its time where nothing else moves. A shot of which nothing is left is named in `left_over`; it goes only with `remove`    |
| `MOVED`    | The same words elsewhere            | It is only told: [`film.reorder`](#the-time-of-the-film) puts its shot where it belongs now, or `film.shots_from_script {"replace": true}` covers the scene anew |

- New shots are covered like the rest of the scene and fitted to their neighbours: their camera
  stays on the same side of the line, nobody is seen twice in a row at nearly the same size, and
  where both neighbours have the same light, hour or look of their own, they have it too. They are
  named between them (`4-025`).
- A long take that shows everybody takes new lines in, however long it gets. One that does not show
  who speaks is parted there, and the new shot goes between its halves. A camera with
  [marks of its own](#several-pictures-in-one-shot) is not parted: the answer names it in
  `not_done`, for you to give it a mark or to part it where you want it.
- A silent picture of somebody who listens takes the line they are given there.
- A line over two pictures that gets so short that its words end in the first leaves the second one
  over. A new shot that gets a wider picture than planned, to look other than the one beside it, is
  on for the time an eye needs for that.
- Everybody who was in the scene keeps their place and their poses in every shot there was, also
  when a shot is put before the first one. Only who is new to it is [placed](#who-stands-where), and
  in the other scenes of the film only they are put away. Somebody new who comes in does so from
  where the scene has them come from, wherever their object stood.
- Who is acted anew may stand elsewhere, and somebody new belongs into a wide picture: with `finish`
  `cameras_anew` names the shots nobody rewrote whose cameras `film.perform` placed by that. A
  camera that was set by hand stays.
- A `SUPER:` counts like a sentence: its title gets the new words, comes onto the picture it stands
  with in the script, or goes. When new shots come between it and its picture it moves to the first
  of them with whatever you set on it, and the answer tells it as `MOVED`. One you laid over another
  picture stays there. A film whose titles were all taken out gets none.
- Time goes in and out as with [`film.shot_time`](#the-time-of-the-film): what comes after moves
  along and stays as it was. A camera that moves all through a shot does so over its new length.
  A shot that shows some frames of its neighbour too (up to a second) gives them up when new shots
  come between the two; the answer tells it.
- [Approved shots](#approved-shots) keep their length: what is new goes beside them, and what cannot
  is named in `not_done`. While a shot of the scene is approved with `ALL` its people are not acted
  anew: the answer says so and names the shot, and everything else is done.
- A line that a person recorded keeps its take, and its time, until there is another one; the answer
  says so.

```json
{ "op": "film.conform", "params": { "scene": 4 } }
```

When hardly anything of what the shots show is in the scene any more, it is another scene that has
got its number. `film.check` and `film.conform` say so, no call is proposed that would fit the shots
to it, and `film.conform` with `apply` does it only when the scene is named. Of two scenes with the
same number none is conformed: give all but the one the shots were made for another number.

Without `scene` the answer also tells where the film is another one than the script though the lines
and actions are the same: `other_order` has the `film.reorder` calls that put the scenes into the
order of the script (a flashback told earlier on purpose stays as it is), `scenes_gone` the shots of
scenes the script does not have any more, `changed_headings` the scenes whose shots were made for
another place or hour. That heading is kept from the moment it is changed in the script until
`film.conform` has told it with `apply`, or until the scene is covered anew.

How long somebody walks or reaches is known when it is acted out, so a scene can get some seconds
longer than is told without `apply`: `may_take_longer` names the sentences.

`next` in the answer has the calls that finish the scene: `sound.speak_script` for the lines that
have no voice, `film.perform` (what was acted by hand stays), `film.subtitles` if the film has some.
`film.check` tells `line_without_shot` for lines nobody hears and `scene_rewritten` for the rest.

## Acting the script

`film.perform` has the characters of a scene do and say what the script says, on the frames its
shots give them. It needs shots (`film.shots_from_script`) and characters that play the roles. All
it makes are keys on the characters and the things they use, to be changed like any others.

| Parameter | Default | What it does                                                                          |
| --------- | ------- | ------------------------------------------------------------------------------------- |
| `scene`   | all     | A scene number, or a list; without it every scene that has shots                      |
| `who`     | all     | Only these people act; the others stay as they are                                    |
| `replace` | false   | true: also who was animated or changed by hand there acts anew, and loses that        |
| `cameras` | `AUTO`  | `AUTO`: places the scene's cameras anew that stand as the program put them; see below |
| `swing`   | true    | Hair, scarves, coats and tails swing after them, last; false takes that out           |
| `apply`   | true    | false only tells what they would do                                                   |

**What a sentence makes them do.**

| The script says                                                                                          | What happens                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `walks to the window`, `runs over to Ben`                                                                | A way round what stands there, at the pace of the verb and of the legs; they stop before a thing or a person                                                                                                                                                                                                                 |
| `crosses the square`, `walks across the yard`                                                            | From one side of the place to the other, through the view of it; they stand on the near side when the scene begins                                                                                                                                                                                                           |
| `stops`, `pauses`, `stays`                                                                               | They stand where the way has brought them, and breathe                                                                                                                                                                                                                                                                       |
| `comes in`, `leaves`, `runs out into the yard`, `comes down the pier`                                    | They come from outside the picture or by the door, and are gone when the picture has let them go                                                                                                                                                                                                                             |
| `follows the firefly`, `runs after the ball`                                                             | Some steps behind it for as long as it goes, with the eyes on it, and on past the cut; `steps out and follows it` is one way without a stop. It must have its way before: keys, or an effect                                                                                                                                 |
| `steps back from the fire`, `paces`                                                                      | A step or two with the face to it; to and fro while nothing else is asked of them                                                                                                                                                                                                                                            |
| `sits down on the bench beside her`                                                                      | Turned from the seat, hips on it, next to who sits there; without a seat on an edge nearby, else on the ground                                                                                                                                                                                                               |
| `kneels`, `lies down`, `gets up`                                                                         | The movement from one to the other. Who has to walk or to pick something up gets up first                                                                                                                                                                                                                                    |
| `jumps up`, `wakes` as the first thing told                                                              | They begin on a seat, or in a bed, near what they do next                                                                                                                                                                                                                                                                    |
| `looks at the tower`, `turns to him`                                                                     | Eyes and head; the body too when it is beside or behind them. At a window they look out of it. `looks at the lamp, then at her`, `looks from the boat to the shore`: one after the other                                                                                                                                     |
| `picks up the lamp`, `holds the lamp`                                                                    | They go to it, bend for what lies low, and it goes with the hand; who holds it from the start has it from the start. What has a handle (a lantern, a bucket, a bag) hangs upright from the hand                                                                                                                              |
| `lifts the lamp`, `holds it up`                                                                          | Off its place into the hand, and then up; `lifts it high` holds a lamp over the head as a sign and swings it; what is in the hand already goes up from there. It stays up until what comes next has happened, and they look past it                                                                                          |
| `gives her the lamp`, `takes it from him`                                                                | Both hands go out, and it changes hands                                                                                                                                                                                                                                                                                      |
| `taps the glass`, `shakes the lever`, `turns the wheel`, `touches the door`                              | The hands go to the thing itself: fingertips on the pane, a fist round the lever, hands along with the wheel while the eyes look ahead; the back bends as far as it must                                                                                                                                                     |
| `throws the ball to Ben`, `Ben catches it`                                                               | It leaves the hand, flies as things fall and lands in the other hand; "misses it" lets it come down on the ground                                                                                                                                                                                                            |
| `puts the lamp on the bench`                                                                             | Down on the top of the bench, or on the ground before them                                                                                                                                                                                                                                                                   |
| `opens the door and comes in`, `closes the gate`                                                         | A hand opens it by the handle, they go through, and it stays open until somebody closes it. Who comes in stands behind it before; who comes in or goes out by a door that is shut opens it first. The door has to turn on its hinge: those of a room set do, elsewhere hang a `door_leaf` or a `room_door_leaf` (`set.prop`) |
| `hugs him`, `Anna and Ben shake hands`, `high-fives`, `puts an arm around her`, `a hand on his shoulder` | Whoever begins it walks to the other, and both do it with the hands where the other's body is ([together](film-animation.md)); a grown-up kneels to hug a child; after a hug one steps back. Somebody who sits is only reached for                                                                                           |
| `takes her hand`, `touches his arm`                                                                      | They go close enough for it                                                                                                                                                                                                                                                                                                  |
| `stirs the pot`, `eats the soup`, `reads`, `types`                                                       | Work goes on until they do or say something else                                                                                                                                                                                                                                                                             |
| `smiles`, `in tears`, `(angry)`                                                                          | An expression, from there until the shot is over or another feeling comes                                                                                                                                                                                                                                                    |
| `waves`, `laughs`, `points at the tower` …                                                               | The movement of the [motion library](film-animation.md#the-motion-library) for the verb, fitted to how they are held                                                                                                                                                                                                         |

**In what manner.** How they go comes from the verb, from what is said beside it and in brackets
before a line, from how they feel, and from who they are. The
[styles](film-animation.md#walks-and-stances) of all of these come together in the walk, and the
last three in how they stand, sit, talk and wait.

| The script says                                                                     | They go                               |
| ----------------------------------------------------------------------------------- | ------------------------------------- |
| `trudges`, `slogs`, `shambles`, `dragging his feet`                                 | tired                                 |
| `plods`, `lumbers`, `waddles`, `heavily`, `with a heavy bag`                        | heavy                                 |
| `limps`, `hobbles`, `with a bad leg`, `(limping)`                                   | limping; who hobbles is old too       |
| `shuffles`, `totters`, `stiffly`, `stooped`, `with a stick`                         | old                                   |
| `marches`, `like a soldier`                                                         | marching                              |
| `storms out`, `stomps to the door`                                                  | angry                                 |
| `strides`, `struts`, `swaggers`, `saunters`, `chin up`, `head held high`            | proud, the last but one only a little |
| `sneaks`, `creeps`, `prowls`, `slinks`, `tiptoes`, `stealthily`; `quietly` (a hint) | sneaky                                |
| `skips`, `prances`, `bounces`, `with a spring in her step`                          | skipping; happy                       |
| `staggers`, `lurches`, `stumbles`, `drunk`, `unsteadily`                            | drunk                                 |
| `lightly`, `gracefully`, `nimbly`                                                   | light                                 |
| `shivering`, `freezing`                                                             | cold, standing too after `shivers`    |
| `flees`, `scurries`; `cowers`, `trembles`                                           | afraid                                |
| `head down`, `with slumped shoulders`                                               | sad                                   |

- **Feelings** go into the body as they go into the face: sad, angry, proud, tired, afraid, happy.
  From the word on, over about a second, until another one or the end of the scene.
- **The scene's mood** (`film.scene {"mood": "sad and quiet"}`) gives everybody in it a little of
  it.
- **Habit:** Grandpa walks like Grandpa. By habit and feeling they also go slower or faster than the
  verb has it, and the scene is given the time.
- **By hand wins:** a `character.stance` that holds in the scene is kept in place of what the script
  says of feelings; a walk with a `style` of your own is a change by hand like any other, left alone
  unless `replace` is true.

**What nobody has to write.** Who speaks looks at whoever they speak to, moves the mouth (by the
sound of the line when its strip has one, else by its letters) and the hands. Who listens turns to
them a moment later. Everybody looks up when somebody comes in or does something, and looks at a
thing the script shows; eyes go along with what moves. The head takes three quarters of the way to
what they look at and the eyes the rest, and whoever turns to somebody to say something is there
with the first word. They start at a bang. In between they breathe, blink, shift their weight. Where
a figure has no face, the face is left out.

**Hands that speak.** A line gets few strokes, on the words that carry it: short movements that get
ready, strike, stay a moment and go back ([strokes](film-animation.md#strokes-on-words)). The hand
is there when the stressed vowel of its word sounds, to the frame, also when the sound is another.

- **On which word:** the last accent of a phrase, a denial, a number, a word with `*stars*` or in
  CAPITALS. A line of a few words has none, a calm one of four seconds one, a long angry one three
  or four.
- **Which one:** by what the word says: a number is counted on the fingers; `you` gets an open hand,
  in anger a finger; `never`, `nobody`, `stop` push something away; `I`, `me` go to the chest; "I
  don't know" shrugs; a question opens the palms; `here`, `there`, `all`, `only` have their own. Who
  looks at the door as they name it shows it. Otherwise by the feeling the line is said in.
- **How large:** by the feeling, by what stands in brackets (`quietly` half, `whispers` hardly,
  `shouts` more), by the marks (`!`) and by who it is: one talks with the hands, another does not.
- **Nobody is a twin:** the same person does a thing again after three other lines of theirs at the
  earliest, and who answers never does it with the stroke they were given. A stroke that was asked
  for is not done in the lines around it, so that it tells where it is meant.
- **What the hands do besides comes first.** Who holds a lamp speaks with the other hand; who waves,
  opens a door or hugs does that. Who sits at a table has the hands on it, beside the plate, and the
  flat hand comes down on the wood, which is heard. No hand goes through the table, the body, or
  into whoever stands close.
- **Who listens** is still for long stretches. A nod comes only where a phrase ends, half of them
  slow, and seldom from who is being scolded. Now and then the head tilts, the face turns away, the
  weight goes over, arms close for the length of a line, and often a breath comes before the answer.

What is not done: hands do not go round single things on the table that are moved later; who stands
with the back right at a worktop has the hands in it, as that is where they were staged; and nobody
strokes in step with a walk.

It is the same each time a scene is acted again. The answer of `film.perform` tells each stroke with
its word and its frame: `flat hand down on 'cold.' (right hand, frame 250)`.

**Directing the acting.** `film.perform {direct}` tells the people of a scene how to play it, in
numbers or in words, and acts it so:

```json
{
  "op": "film.perform",
  "params": {
    "scene": "2",
    "direct": [
      {
        "line": 11,
        "pause_before": 1.5,
        "note": "smaller; still until the word never; then the flat hand on the table"
      },
      { "line": "the soup went cold", "hands": { "stroke": "point_at", "word": "cold" }, "look": "door" },
      { "line": 4, "who": "Otto", "hands": "still", "look": "down" },
      { "who": "Mila", "from": 20, "to": 35, "posture": "tired", "energy": 0.6 }
    ]
  }
}
```

A direction is about a `line` or a `beat` (a sentence of the action), by its number from 1 or some
of its words; about a time (`from`, `to`, in seconds from the beginning of the scene); or, without
any of these, about the whole scene. Without `who` it is for whoever says the line or does the
action; with the name of somebody else it says how that one listens.

| Field          | What it does                                                                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `energy`       | 0 hardly a thing, 1 as the line has it, 2 twice that: how many strokes, how large, how quick                                                                                                         |
| `hands`        | `still`; or a [stroke](film-animation.md#strokes-on-words), a clip, or words for one (`slams the table`), with the `word` it falls on and the `hand`. What is named is all the hands do in that line |
| `pause_before` | Seconds of silence before the line. The line, its sound, its lips and all that comes after move along, like with `film.shot_time`; changed or taken back, the time goes out again                    |
| `tempo`        | How fast hands and head go, 0.5 to 2. How fast a line is said is the voice's (`sound.speak`)                                                                                                         |
| `look`         | A name, `away`, `down`, `up`, or a thing of the set, for all of the time; afterwards the eyes go on where they would be                                                                              |
| `posture`      | How somebody holds themselves: a manner of walking (`tired`, `proud`, `old` …) or `hunched`, `chin up`                                                                                               |
| `face`         | An expression of the face                                                                                                                                                                            |
| `note`         | The direction in words. What it says of the above is read, and comes under what is given beside it; the answer tells how it was understood                                                           |

What is narrower counts: a line over a time, a time over the scene, and a direction over the script.
The script says the same in parentheses, `(quietly)`, `(without moving)`, `(slams the table)`,
`(looking away)`, and in its action: where the library has no movement for a sentence, a stroke that
is called so does it ("Tom slams the table").

The directions stay with the scene. Acting it anew, making its shots anew and
[rewriting it](#a-scene-that-is-rewritten) keep them; a line that was reworded keeps its own as long
as half of its words are there, and a direction whose line is gone is told in `not_acted`. One for a
time goes along with its moment when time comes in or goes out before it, by rewriting,
`film.shot_time` or `film.trim`; its seconds count from where the scene begins then. A second one
for the same line and person changes only what it names. `film.direction {scene}` lists them with
their ids, with what the script has in parentheses; `remove: ["d2"]` or `"ALL"` takes them back, and
`film.perform` then acts the scene without. Where nothing is seen before a line, at the very
beginning of a scene, there is no place for a pause: the answer says so.

**Takes.** `film.perform {scene, takes: 3}` tells besides how three takes of the acting differ:
which strokes on which words, and the frames to look at. Take 2 is smaller and slower, take 3 bigger
and quicker, each with other strokes; directions hold in all three. `film.take_use {scene, take: 2}`
makes one count, `{scene, line: 7, take: 3}` for one line alone, and acts the scene with it. A take
is not stored: it is the same every time it is made. So whoever was keyed by hand in between keeps
that, as always, and has no takes.

**Time.** What a sentence tells begins with the shot that shows it, and the next thing somebody does
begins when they are done with the one before. Nobody runs because a shot is short, and nobody
sprints to make up for lost time: who sets off late is there late. Where the picture is cut as they
set off, only the end of a long way is walked. When something still comes a second late or more, the
answer names it in `late`, with the shot it is in: make that shot longer, or the shots anew with
`film.shots_from_script {"scene": "2", "replace": true}`.

**What it cannot act.** The answer says so in `not_acted`, with the sentence and why: a thing nobody
has made, a verb the library has no movement for, something that should move or change by itself and
does nothing yet: "The gate opens", "The beam flickers and dies", "The wind blows the candle out",
"Lights wake in the grass". That is the list of what is left to do by hand: key its place, its light
or its colour at that time, or make an [effect](film-effects.md) called so, and act the scene again;
what has its keys is no longer told of. How things are is not in it: a road climbs, smoke rises from
a chimney, a sign swings in the wind. What people look after or follow comes first: make the
[swarm](film-effects.md#a-swarm-of-lights) or the keys of the ball, then `film.perform`; and again
when its way has changed.

**Again, and by hand.** Acting a scene again takes its own keys out first and makes them anew, in
this scene only: other scenes and what was animated between them stay. Who has other animation in
the scene, or whose keys were changed by hand since, is left alone (`left_as_they_are`) until
`replace: true` says otherwise. When shots or script change, or a line is heard at another time than
before, `film.check` finds `acting_outdated`: `film.perform` again puts it right. What went wrong or
could not be acted stays in the film too: `film.check` says it as `acting_fault` and `not_acted`.

**Cameras.** When people walk, a camera that was placed for where they stood is wrong. `AUTO` places
those of the scene's cameras anew that still stand as the program put them; one that was moved by
hand stays. `AGAIN` places all planned shots of the scene anew, `KEEP` none. A camera goes with who
walks where it has a way, sees the face of who turns, and stands where the shot has what it is
about, over its whole length.

## The camera by hand

The planner frames what the script says; a director says where the camera stands. `film.camera` puts
the camera of a shot there, in the words of a set:

| Parameter  | What it is                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------ |
| `shot`     | Id or name of the shot                                                                           |
| `who`      | Somebody of the cast, or a thing by its name, that the camera is put before                      |
| `framing`  | How much of them the picture shows; the distance follows from it and the lens                    |
| `distance` | Metres from them, instead of `framing`; the picture is aimed at what it holds from there         |
| `side_deg` | How far round them: 0 before their face, 90 at their left hand, -90 at their right, 180 behind   |
| `height`   | Metres over the floor they are on; without it as high as what it looks at                        |
| `spot`     | Or a camera place of the shot's set by its name                                                  |
| `at`       | Or a point                                                                                       |
| `as`       | Or the picture of another shot, where that one ends: one place in two seasons, with a dissolve   |
| `look`     | What it looks at: somebody (their face), a thing, a mark of the set, a point                     |
| `x`, `y`   | Where that lies in the picture, from -1 (left, bottom) to 1; without `look` the face of `who`    |
| `lens_mm`  | Focal length on 36 mm film                                                                       |
| `move`     | How it moves from there over the shot, null for none; `amount`: how much, 1 all of the library's |
| `focus`    | What stays sharp: somebody (their eyes), a thing, a point, metres; null: everything              |
| `f_stop`   | How much the rest blurs: 1.4 much, 16 hardly                                                     |
| `when`     | When in the shot `who` and `look` are measured: 0 its first frame, 1 its last, 0.5 without it    |
| `aboard`   | A thing the camera goes along with ([On board](#on-board)); null: it stays where it is           |

```json
[
  {
    "op": "film.camera",
    "params": {
      "shot": "4-030",
      "who": "Mila",
      "framing": "medium_close",
      "side_deg": 30,
      "lens_mm": 85,
      "focus": "Mila",
      "f_stop": 1.8
    }
  },
  {
    "op": "film.camera",
    "params": {
      "shot": "4-050",
      "at": [2.4, -3.1, 0.4],
      "look": "Lighthouse",
      "x": 0.33,
      "lens_mm": 24,
      "move": "crane_up"
    }
  }
]
```

On something that goes somewhere, or close to somebody who is on it, the camera goes along with it
without being told; the answer says so (`aboard`). With `aboard` given, the points of `at`, `look`
and `focus` are those on the thing as it was built, whatever it does in the shot.

Without a place the camera stays where it is, and only what is given changes: `{shot, lens_mm: 85}`
goes closer by the lens, `{shot, focus: "Otto"}` pulls the focus to Otto, and `{shot, x: -0.2}`
turns it until what was in the middle lies a little to the left. The way it goes over the shot stays
as it is, also one that was keyed by hand, unless `look`, `move` or `amount` ask for another. The
focus follows whom it is on for the whole shot, whatever the two of them do.

It answers what the picture then shows at the first and at the last frame of the shot: who is in it,
`size` (the share of its height they would take standing), where the eyes are (`eyes`, in the same
measure as `x` and `y`), how far the face is turned from the lens (`face_deg`), and what stands
before them (`hidden_by`). A warning says when the camera stands in something, when something right
before the lens covers the picture, or when a side of it cuts through somebody's head, and then how
far to turn. As much of the move is made as the shot has time and room for, unless `amount` says how
much, with a rest before and after it, as in the shots from the script. To hold for longer, or to
set off at a certain word, give the camera [marks](#several-pictures-in-one-shot).

A camera that goes along with somebody (`tracking_follow`, `steadicam_walk`) has the picture asked
for through the whole shot: put before `who`, it keeps that distance and side; from a point or a
place of the set it starts there.

A camera placed so counts as placed by hand: `film.perform` and `film.shots_from_script` leave it
where it is, also when people then walk elsewhere. `film.perform {cameras: "AGAIN"}` places all
cameras of a scene anew.

### Several pictures in one shot

An operator gets marks: hold on the two of them, push in on "You knew?", go to the hand on the
table, turn with Otto when he walks to the window. `marks` says them, two to twelve, from the
picture the shot begins with:

```json
{
  "op": "film.camera",
  "params": {
    "shot": "4-030",
    "marks": [
      { "who": "Mila", "framing": "medium", "side_deg": 35, "lens_mm": 40, "focus": "Mila" },
      { "on": "You knew", "framing": "close_up", "travel": 2.5 },
      { "on": "lays the key", "look": "Key" },
      { "time": 9, "look": "Otto", "then": "TURN" },
      { "time": 12, "lands": true, "who": "Otto", "framing": "medium_close", "side_deg": -40 }
    ]
  }
}
```

| Field of a mark                                                  | What it is                                                                                                                 |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `time`                                                           | When the camera sets off for it: seconds of the film from the beginning of the shot                                        |
| `on`                                                             | Or the words at which it does: of a line heard in the shot, or of an action in it                                          |
| `lands`                                                          | `true`: the camera is there at that moment, and sets off before                                                            |
| `travel`                                                         | Seconds on the way; without it as long as an operator would take for the way, the turn and the zoom                        |
| `who`, `framing`, `distance`, `side_deg`, `height`, `spot`, `at` | Where the camera is then, as above                                                                                         |
| `look`, `x`, `y`, `lens_mm`, `focus`                             | What it looks at, where that lies in the picture, the lens, what is sharp, as above                                        |
| `path`                                                           | `ARC` goes round whom both marks are on, `STRAIGHT` does not; without it whichever is free, round them for more than 25°   |
| `then`                                                           | Once it is there: `STAY` stands still, `TURN` turns with whom it looks at (so without it), `FOLLOW` goes along beside them |

What a mark does not say stays as it was at the mark before.
`{"on": "You knew", "framing": "close_up"}` goes closer to the same person from the same side;
`{"time": 4, "look": "Otto"}` turns where the camera stands; `{"time": 4, "focus": "Otto"}` only
pulls the focus; `{"time": 4, "lens_mm": 85}` zooms. Once a mark has a focus, the focus goes to whom
a later mark looks at. Whom the camera is put before (`who`) it frames as `framing` asks, also when
`look` names them: so a mark says that the camera looks at them again after one that looked
elsewhere.

- The camera sets off gently and comes to rest gently, and it waits at a mark until the next one
  calls. Where the next one calls before it is there, it goes through the mark without stopping.
- Marks without `time` and `on` are spread over the time between the others, or over the shot, with
  half a second of rest at both ends when the shot is longer than three seconds.
- The focus goes from one to the other as evenly as the camera does, also when the first is out of
  the picture by then. Whoever is not before the lens cannot be sharp: what the camera looks at is
  sharp instead, and a warning says so.
- Whom it looks at stays where they are in the picture while it moves: the aim is blended in the
  picture, not in the room. Small stirs of a body do not move the camera.
- `move: "handheld"` lets the whole shot breathe, `aboard` ties all of its marks to a boat or a
  cart, `f_stop` is that of the whole shot. Any other move is a mark of its own.

The answer tells for each mark when the camera sets off and when it is there, whom the picture shows
then, how large, and what hides them; warnings say where the way goes through a wall or through
somebody, where somebody walks through the camera while it stands, and where it goes or turns faster
than anybody can follow. The keys it writes are as few as show the same picture, so the curves can
be changed by hand in the Graph Editor.

The marks are kept with the shot. Trims, splits and `film.shot_time` move them along. A shot has
those its part of the way shows, and they are counted from there: the second half of a split begins
with the mark the camera is at or comes from, and that is its mark 1. What a trim cuts off comes
back with a trim that lets it out again. `film.perform` lays them anew where the people are now.
Where somebody has moved since, or words come at another time, `film.check` says `marks_outdated`,
and `{shot, marks: "AGAIN"}` lays them by what is there now. A camera that somebody has changed by
hand is left alone by all of them, until it is asked to go through its marks `AGAIN`. One call with
a new place, `{shot, who: "Otto"}`, replaces them by a camera with one picture.

### One mark at a time

`film.camera_mark` changes one of the marks of a shot, puts another in, or takes one out. The others
stay where they are in time:

```json
[
  { "op": "film.camera_mark", "params": { "shot": "4-030", "mark": 2, "framing": "medium_close" } },
  { "op": "film.camera_mark", "params": { "shot": "4-030", "mark": 4, "time": 9.5, "travel": 1.5 } },
  { "op": "film.camera_mark", "params": { "shot": "4-030", "on": "You knew", "look": "Otto" } },
  { "op": "film.camera_mark", "params": { "shot": "4-030", "mark": 3, "remove": true } }
]
```

| Field            | What it does                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `mark`           | Which one: 1 is the picture the shot begins with. Without it the moment says it, `time` or `on`                    |
| fields of a mark | What is new of it, from the table above; what the call does not say stays                                          |
| `clear`          | Words it no longer says, `["framing"]`: there it is again as the mark before it                                    |
| `from_view`      | The picture as a view shows it, `{position, target, lens_mm}`, instead of `who`, `spot`, `at`, `look`, `x` and `y` |
| `remove`         | `true`: takes that mark out                                                                                        |

- A moment at which the camera already comes to a mark, or sets off for one, means that mark. At any
  other a new one is put in, and the way to the next begins after it.
- **What is put in or taken out changes only itself.** The marks after it show what they showed:
  what one of them had from a mark that is no longer before it, it says itself from then on. What is
  said anew in a mark goes on to those after it that do not say otherwise, as in a list of `marks`.
- With `from_view` the camera stands where the view was. Whom the view shows, the largest and the
  nearest to its middle, the camera looks at, and they keep that place in the picture when they
  move. With nobody in it, it looks at the point.
- A size or a side without `who` (`framing`, `distance`, `side_deg`, `height`) is round whom the
  camera looks at there, from where it stands: `{mark: 2, framing: "close_up"}` goes closer from the
  same side.
- A mark stays between its neighbours. Where there is less time than half of what an operator takes,
  the way takes what it needs, and a camera that has no time to be at the mark before goes on
  through it.
- A camera without marks gets its first one from what it shows as the shot begins. One that moves
  gets two, the pictures it begins and ends with; one that goes along with somebody goes on doing
  so.
- The last mark cannot be taken out: `{shot, who: "Otto"}` in `film.camera` gives the shot a camera
  with one picture.

The answer is that of `film.camera` with `marks`: every mark of the shot, when the camera sets off
for it, when it is there, and what it shows. In the browser the same is done with the diamonds of
the edit timeline and the list in the panel Clip
([The marks of a camera](film-interface.md#the-marks-of-a-camera)).

### Plants before the lens

On a location somebody trims what grows between the lens and the actors. Here a shot does it by
itself: what a set has scattered over its ground (grass, ferns, reeds, flowers, stones) is left out
of a shot where it stands before the face or the breast of those the shot is of, or where the lens
stands in it. Everything else stays: the grass at the sides of the picture, at their feet and behind
them, and trees, which are too tall to be trimmed; one of those before a face is named in
`hidden_by`.

What is left out is the same from the first frame of the shot to the last, along the whole way of
the camera and of the people, so nothing comes or goes in the picture. The set keeps its plants: the
other shots show them, and people walk round what they always walked round.

A shot that is meant to look through the reeds says so: `film.shot {shot, through_plants: true}`.

## What the film adds to a shot

`film.shot` changes what the film knows of one or several shots:

| Parameter                 | What it is                                                                      |
| ------------------------- | ------------------------------------------------------------------------------- |
| `shot`                    | Id or name, or a list of them                                                   |
| `scene`                   | Number of the script scene it belongs to                                        |
| `status`                  | `PLANNED`, `BLOCKING`, `ANIMATION`, `LIGHTING`, `EFFECTS`, `FINAL`              |
| `lines`                   | The scene's lines heard in it, by number from 1, one after the other            |
| `sets`                    | The sets it plays in, null for its scene's                                      |
| `world`, `lights`, `look` | What it changes of the light and the look; given fields only                    |
| `hide`, `show`            | Things it is shown without, and things it shows again                           |
| `through_plants`          | Whether plants stay that stand before a face ([above](#plants-before-the-lens)) |
| `gap`                     | Empty film frames before it                                                     |
| `speed`                   | Scene frames per film frame: 0.5 is slow motion                                 |
| `hold`                    | Film frames it stays on its last frame                                          |
| `board`                   | An image that stands for it until it is drawn                                   |
| `clear`                   | Fields to set back                                                              |

A shot may show another place than its scene: what somebody sees far off, what goes on elsewhere at
the same time. `film.shot {shot: "2-060", sets: ["Sea in the Storm"]}` cuts from the lamp room to
the sea. The people of the scene are then not in it, but for the subjects of the shot; in a `pov`
shot the first subject is who looks, and is not seen either.

A studio takes out a wall where the camera has to stand, or the post that stands before the lens.
`film.shot {shot: "6-020", hide: ["Window Bars"]}` does that for one shot, with what hangs from the
thing; `film.scene {number, hide}` for all shots of a scene. Things are named as the script names
them, and those of the shot's own set are meant first. Cameras stand and look through what is gone,
and the checks know it too; people do not walk through it.

`film.transition` says how a shot begins from the one before it, and how it ends:

| Parameter   | Default                                   | What it is                                                                  |
| ----------- | ----------------------------------------- | --------------------------------------------------------------------------- |
| `shot`      |                                           | Id or name, or a list of them                                               |
| `type`      | `DISSOLVE`                                | `CUT`, `DISSOLVE`, `DIP` (through a colour), `WIPE`, `PUSH`, `IRIS`, `WHIP` |
| `end`       | false                                     | The shot ends with it; how it begins stays as it is                         |
| `length`    | 1 s; `WHIP` 1/3 s; `IRIS` at an end 1.5 s | Film frames, half of them on each side of the cut; at an end all its own    |
| `color`     | black                                     | What a `DIP` goes through, and what lies in a gap and after an end          |
| `angle_deg` | 0                                         | Direction of `WIPE`, `PUSH` and `WHIP`: 0 to the right, 90 up               |
| `softness`  | 0.1                                       | Width of the soft edge of `WIPE` and `IRIS`                                 |
| `center`    | the middle                                | Where an `IRIS` opens or closes (below)                                     |

It answers with the length the shots allow and the scene frames each side has to spare; without any,
the transition shows a held frame.

With `end: true` the last frames of the shot go into `color` by themselves: before empty frames (the
`gap` of the next shot), at the end of the film, or right before a hard cut. `DISSOLVE` is then a
fade to the colour, `IRIS` a circle that closes. The colour stays until the next shot begins; the
film's own `fade_out` gives way to it. A transition the next shot begins with goes before it when
nothing lies between the two shots: `film.check` says so.

`center` is a place in the picture, `[x, y]` in shares from the left and from the top, or somebody
or something by name. That is followed through the shot's camera, an actor by the face, an effect by
what it shows: `film.transition {shot: "2-070", end: true, type: "IRIS", center: "TABS"}` closes on
the cat. The answer says where in the picture that is (`closes_at`, `opens_at`), with a warning when
it is not seen there.

### Trimming and splitting shots

| Operator          | Parameters                                                                       | What it does                                                                  |
| ----------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `film.trim`       | `shot`, `start_by`, `end_by` (film frames), `mode`                               | Moves the ends of a shot; the action and the camera moves stay where they are |
| `film.shot_split` | `frame` (film frame), or `on` (words), or `shot` with `time` (s into it); `name` | Cuts the shot there in two, which play on as if there were no cut             |

**Cutting to the listener.** The line goes on, and the picture shows whom it is said to. Cut the
shot at the word where the other face is to be seen, and again at the word where one goes back; then
put the camera of the middle part before the one who listens:

```json
[
  { "op": "film.shot_split", "params": { "on": "And every summer", "name": "1-030 listens" } },
  { "op": "film.shot_split", "params": { "on": "with my own hand", "name": "1-030 goes on" } },
  {
    "op": "film.camera",
    "params": { "shot": "1-030 listens", "who": "Mila", "framing": "close_up", "side_deg": 20 }
  }
]
```

The middle part gets a camera of its own; the parts beside it keep theirs. The sound lies over the
cuts and stays as it is, and each part knows the words that are heard in it, so subtitles and acting
stay right. `on` finds words that are heard, or a sentence of the action (`"lays the key"`); when
several shots have them, `shot` says which.

**Hearing somebody before one sees them, or after.** `film.trim {shot, end_by: -14, mode: "ROLL"}`
cuts to the next shot 14 frames earlier, and the line goes on under it. With `start_by: 14` on the
shot of the answer one hears her say it first and sees her then.

A trim is one of three kinds. `RIPPLE`: the shot gets longer or shorter, and what follows moves
along. `ROLL`: only the cut moves, and the neighbour gives or takes the frames. `SLIP`: the shot
stays as long as it is and shows the action `start_by` frames later. Lines, effects and subtitles
tied to the shot stay with the action. The answer says by how many frames the ends really moved
(`counted_in`: film frames, which are not scene frames at another `speed` than 1), and a warning
when the shot now shows scene frames another shot shows too. The scene's places and acting stay
good: a trim or a split does not make them outdated, and a scene that begins earlier than its places
were keyed has them keyed before its new beginning. A line that goes on over a split is known to
both halves, each with the words that are heard in it, and so is a sentence of the action.

### Shots that go

`desk.shot_remove`, `film.conform` with `remove` and `film.shots_from_script` with `replace` take
shots out of the film. What belongs to their pictures goes with them: voices, steps, subtitles,
titles that stand on them. What only hangs on them passes to the shot that is there then, and keeps
its moment of the film that is left:

- what lasts over other shots too, for a second or half of its length (a voice or a step: half of
  it). The sound of a room gets shorter by what is gone; music plays on as long as it is;
- the title and the fade or transition the film begins with, and those of a scene that begins with
  the shot; the credits, The End and the fade at the end.

The answers name both: `removed_strips` and `passed_on` of `desk.shot_remove`, `went_with_shots` of
`film.conform`, without `apply` too. Where the shot that is there then has a transition of its own,
or is approved, it keeps how it begins and ends. With `film.shots_from_script` the new shots take
over what hung on the old ones.

`scriptLinePlaces(doc)` says where in the film each line of the script belongs. Shots made from the
script know it; for the others the lines are laid out over the shots of their scene in order.
Subtitles and spoken lines go by it. `heardLines(doc, scene)` says where the sounds that say them
really lie: the acting goes by those.

## The time of the film

| Operator         | Parameters                                                   | What it does                                      |
| ---------------- | ------------------------------------------------------------ | ------------------------------------------------- |
| `film.shot_time` | `shot` or `scene`, `seconds` or `by`, `at` (s into the shot) | A shot or a scene lasts longer or shorter         |
| `film.pacing`    | `scene` (numbers)                                            | The rhythm of the cut in numbers, with what to do |
| `film.reorder`   | `shots` or `scene`, `before` or `after` (a shot, or a scene) | Shots or a scene go to another place of the cut   |

**Time itself.** A trim shows more or less of what is there. `film.shot_time` changes how long
things take: time goes in, or is taken out, where nobody moves or speaks, and everything after it in
the scene moves along: keys, clips, faces, effects, places, lines, sounds, markers. So a hold gets
longer and a gesture keeps its pace. What moves all through the shot (its camera, a walk, a mill) is
spread over the new length. For a scene the change is shared by its shots.

The answer says where time went in (`waits_at_frame`) or out (`taken_out`), what was spread, and
which sounds or music should be made again. A line is never cut: a shot in which somebody speaks all
the time cannot get shorter, and the operator says so. A line that is heard on over the cut can be
given the end of its picture: `at` the end of the shot, time goes in while it is spoken.

**The rhythm.** `film.pacing` answers with the number of shots, mean, median, shortest and longest
shot, cuts a minute and `variety` (0: all of one length; a lively short has about 0.7), for the film
and each scene; a `curve` of the mean length along the film; and which kind of film cuts like this:

| `pace`    | Mean length of a shot | Like                                   |
| --------- | --------------------- | -------------------------------------- |
| `TRAILER` | up to 1.9 s           | a game trailer                         |
| `LIVELY`  | up to 3.6 s           | an animated comedy short               |
| `CALM`    | up to 8 s             | a story told quietly                   |
| `LYRICAL` | longer                | a wordless animated film of long takes |

`hints` say what an editor would look at again, most with the call that changes it (`do`): five or
more shots in a row of one length (`even_beat`), a shot that lasts long after it is read
(`long_and_empty`), a film all in one length (`one_length`), a film that is cut fastest at its
beginning (`no_build`).

**Another order.** `film.reorder` moves shots in the film alone. Scene time and script stay as they
are, and lines, sounds and titles tied to the shots go along. What lies under several shots, the
music and the sound of a room, was made for the old order: `to_do` in the answer names it, with the
operator that makes it anew.

## Storyboards

A board is a picture that stands for a shot until it has a camera, so the film can be watched, timed
and heard from the first day. `film.board` makes it:

| Parameter   | What it is                                                                           |
| ----------- | ------------------------------------------------------------------------------------ |
| `shot`      | Name or id, or a list. Default: every shot that has neither a camera nor a board     |
| `draw`      | Your own drawing: a list of things, one over the other (below)                       |
| `from_view` | What the shot's camera sees now, `at` a share of the shot; `pencil: false`: as it is |
| `image`     | An image of the project (`texture.image_import` brings one in); null takes it away   |

With none of `draw`, `from_view` and `image` the board is drawn from what is known of the shot: who
is in it, how large by its framing, what they do in the script, where the camera and the people move
(arrows), and the place as a room or a horizon, dark at night. So a script becomes an animatic in
three calls: `film.script_set`, `film.shots_from_script` with `cameras: NONE`, `film.board`.

| `draw`   | Fields                                                      |
| -------- | ----------------------------------------------------------- |
| `FIGURE` | `at` (the feet), `height`, `pose`, `facing`, `name`, `tone` |
| `ARROW`  | `from`, `to`, `width`                                       |
| `LINE`   | `points`, `width`, `closed`, `fill`, `tone`                 |
| `TONE`   | `area` (x0, y0, x1, y1), `tone`                             |
| `TEXT`   | `at`, `text`, `size`, `align`                               |

Places are shares of the picture from the left and from the top, tones go from 0 (paper) to 1
(black). Poses: `stand`, `walk`, `run`, `sit`, `crouch`, `lie`, `point`, `wave`, `talk`, `carry`. A
figure with its feet at `[0.5, 1.6]` and a height of 1.5 shows from the chest up.

The boards of a finished film still play with `boards: ALWAYS`
([below](#the-picture-of-a-film-frame)): the plan next to what became of it. An image strip with
`motion` pushes in on a board or drifts over it ([images](#images-and-look-changes)).

## Strips

A strip lies over the cut: a sound, a title, a subtitle, an image, a flat colour, or a change of the
look. It counts from the film's start, or moves with a shot (`shot`): then it stays on its place
when the shots before it get longer. Times are film frames.

| Operator            | Parameters                                                                        |
| ------------------- | --------------------------------------------------------------------------------- |
| `film.strip_add`    | `type`, `frame_start`, `frame_length`, `shot`, `channel`, and the type's fields   |
| `film.strip_update` | `strip` (or a list), any field, `clear`                                           |
| `film.strip_move`   | `strip` (or a list), `to` (film frame) or `by`, `shot`, `channel` or `channel_by` |
| `film.strip_copy`   | `strip` (or a list), `to` (film frame) or `by`                                    |
| `film.strip_split`  | `strip`, `frame` (film frame)                                                     |
| `film.strip_remove` | `strip` (or a list)                                                               |

| Type         | Fields                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `SOUND`      | `sound`, `bus`, `gain_db`, `pan`, `offset`, `speed`, `loop`, `envelope`                        |
| `TITLE`      | `text`, `style`                                                                                |
| `SUBTITLE`   | `text`, `speaker`, `style`                                                                     |
| `IMAGE`      | `image`, `fit`, `scale`, `shift`                                                               |
| `CLIP`       | `movie` or `source_shot`, `offset`, `speed`, `loop`, `fit`, `scale`, `shift`, `window`, `keys` |
| `COLOR`      | `color`                                                                                        |
| `ADJUSTMENT` | `look`                                                                                         |
| all          | `name`, `fade_in`, `fade_out`, `mute`, `lock`; pictures also `opacity`, `blend`                |

Without a `channel` a strip takes the lowest one where its frames are free. Sounds, titles,
subtitles and other pictures each get tracks of their own as long as there are any. Pictures are
drawn from the lowest channel up.

`film.strip_move` with `shot` ties strips to a shot without moving them in the film: a name or id,
`'AT'` for the shot they stand on, null for none. Several strips keep their distances. A split sound
goes on where it was cut: the second part's `offset`, level curve and fades are set so that nothing
is heard of it. A locked strip refuses every change but `film.strip_update {"lock": false}`.

## Titles, credits and subtitles

`film.title {preset, text?, second?, shot?, frame?, length?, card?, style?, channel?}` makes a title
strip, sized for the shape of the film:

| Preset        | What it is                                                                 |
| ------------- | -------------------------------------------------------------------------- |
| `OPENING`     | The film's title and author over the first picture, or `text` and `second` |
| `CHAPTER`     | A chapter or act, with an optional second line                             |
| `LOWER_THIRD` | A name and what it is, low on the left                                     |
| `CAPTION`     | Place or time, small and low on the left, letter by letter                 |
| `BIG_WORD`    | One word that fills the picture                                            |
| `CARD`        | A text to read, over black or a picture                                    |
| `CREDIT`      | A single credit over the picture                                           |
| `THE_END`     | The end, after the last shot and before the credits                        |

- `length` left out is as long as the text takes to read, and at least what suits the preset (4 s
  for an opening title, 1.5 s for one big word). A title on a shot ends with that shot, where the
  shot is long enough to read it.
- In the text, a line that begins with `{0.5}` is half the size (any factor from 0.05 to 8), one
  with `{2 ROUNDED}` twice the size and in that built-in face, and a tab parts a line into two
  columns that meet in the middle: a role and a name. A smaller line all in capitals is a label
  (`VOICES`): its letters stand further apart.
- `card: true` makes room for it: the shot's `gap` grows, and the title stands on the empty frames.
- `style` changes any field of the style: `font`, `size` (the letters' em, a share of the picture's
  height), `color`, `align`, `x`, `y`, `tracking`, `leading`, `outline`, `shadow`, `background`,
  `animation`.

A title's `animation`:

| Animation | How it comes                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------- |
| `NONE`    | It stands there; `fade_in` and `fade_out` of the strip still work, as with all others              |
| `FADE`    | With the strip's fades                                                                             |
| `RISE`    | Its lines come up one after the other while they fade in, in the frames of `fade_in`               |
| `TYPE`    | Letter by letter, 16 a second, and never for more than 55 % of its time                            |
| `TRACK`   | Its letters part slowly while it stands                                                            |
| `ROLL`    | Up through the picture, from below it until it is out at the top, by the same whole pixels a frame |

`layoutTitle(text, style, picture, face)` measures and wraps a title; everything that draws, checks
or times titles uses it. `picture` is the frame with the part of it the film takes
(`filmFrameShape(doc)`), or a number, its width / height. `x` is its left edge, middle or right edge
by `align`; `y` 0 puts its top at the top of the picture, 1 its bottom at the bottom, 0.5 its middle
in the middle. The text wraps where it would come closer than 5 % to an edge, into lines of about
the same length. Where the film's `aspect` leaves bars beside the picture, presets, credits (also in
two columns) and subtitles stay off them.

### Typefaces

`style.font` names a built-in face or a font of the project:

- `null` or `"SANS"`: the light sans serif, for what is read: captions, credits, subtitles;
- `"ROUNDED"`: a heavy, round title face, for the names of films, chapters and people;
- a font brought in with `film.font_import {data_base64, name?, credit?}`: TrueType and OpenType
  outlines, collections (their first font) and WOFF 1, up to 32 MB, with their own widths and pair
  kerning. WOFF 2 is refused. `credit` is what the file says of its maker and licence, unless given;
  `film.credits` names it. Letters a font lacks are lent by the built-in sans serif, and the answer
  lists them (`missing_letters`). `film.font_remove {font}` takes fonts out; their titles go back to
  the built-in face.

`film.media {kind?, unused?}` lists the pictures, sounds and fonts the project carries, with their
sizes and what uses each; `film.media_set {item, name?, credit?, remove?}` renames one, writes its
credit or takes it out. What is used stays; `film.media_set {remove: true}` takes out everything
that nothing uses.

Not read: hinting, ligatures, variable fonts beyond their default, colour fonts, scripts that join
or reorder letters (Arabic, Devanagari) and writing from right to left.

`film.credits` makes the end credits after the last shot, and the film's `tail` as long as they
need:

| Parameter     | Default          | What it does                                                          |
| ------------- | ---------------- | --------------------------------------------------------------------- |
| `sections`    | none             | Your own: `[{heading?, entries: [{role?, names}]}]`; they come first  |
| `auto`        | true             | Adds the author, the characters, and what others made                 |
| `style`       | by length        | `ROLL` (more than 12 lines) moves up, `CARDS` stand one after another |
| `title`       | the film's title | What stands on top of a roll; `''` = nothing                          |
| `title_style` |                  | Fields of the style                                                   |
| `length`      | a pace to read   | Film frames in all                                                    |
| `replace`     | true             | Takes out the credits made before                                     |

`auto` names the sounds and fonts whose `credit` is set and the models whose source names an author
or a licence that asks for it.

`film.subtitles {from?, scene?, cues?, replace?, names?, max_chars?, max_lines?, cps?, style?}`
makes subtitle strips:

- `SCRIPT` (default): the lines of the script, at the frames they are heard; `names: true` puts the
  speaker's name before a line from off;
- `SOUNDS`: what the film's dialogue strips say, by the times of their words;
- `CUES`: your own, `[{from, to, text, speaker?}]` in seconds.

They are broken at the ends of sentences and clauses into two lines of at most 42 characters (fewer
in an upright picture, as many as it has room for), last from 5/6 of a second to 7 seconds and long
enough to read (17 characters a second where there is room), leave two frames between them, and move
with their shot. Two who speak at once share one subtitle, each on a line that begins with a dash.
`readSubtitles(text)` reads a SubRip or WebVTT file into cues `{from, to, text, speaker}` in
milliseconds, for `from: "CUES"` (which takes seconds).

`film.settings {"burn_subtitles": true}` draws them into the picture.

## Images and look changes

`film.strip_add {type: "IMAGE", image, fit?, scale?, shift?, motion?, opacity?, blend?}` lays an
image of the project over the picture, inside the film's shape. `fit` is `CONTAIN` (whole), `COVER`
(fills it) or `STRETCH`; `scale` and `shift` move it from there, `shift` in shares of the frame's
height, right and up. `motion: {scale?, shift?}` is where a slow move over the whole strip ends:
`{"scale": 1.12}` pushes in on a storyboard, `{"shift": [0.1, 0]}` drifts over a landscape (with a
`scale` that leaves no edge free). It sets off and arrives softly.

`COLOR` lays a flat colour, `ADJUSTMENT` changes the look of all that is under it by `look`, as far
as its `opacity` and fades go. `blend` is `OVER`, `ADD`, `MULTIPLY` or `SCREEN`. Strips are drawn
from the lowest channel up; the bars of the film's shape cover them, subtitles come last.

## Moving pictures

A film shot with a phone, an animation of another program or a row of numbered pictures becomes a
moving picture of the project. It serves as the finished picture of a shot, as a clip over the cut
or on a screen that stands in the scene. `media_import` brings it in ([mcp.md](mcp.md)), and
`film.media {"kind": "MOVIE"}` lists what is there.

| File                                      | Becomes                                                   |
| ----------------------------------------- | --------------------------------------------------------- |
| MP4, MOV, WebM, GIF                       | A moving picture, and its sound as a sound of the project |
| MOV with ProRes 4444, WebM with alpha     | The same with clear parts                                 |
| ZIP of numbered `.png` or `.jpg` pictures | A moving picture at the film's rate, or at `fps`          |
| ZIP of numbered `.exr` pictures           | The same, and its scene-linear light beside it            |

The project holds only what a moving picture is called, how many pictures it has, its rate and the
mean colour of each: 5,000 pictures take less than 100 KB. The pictures themselves are files on the
server ([storage-and-sync.md](storage-and-sync.md#moving-pictures)). A frame of the film shows the
picture whose time it is, counted from the beginning: a clip of 29.97 pictures a second stays in
step with its sound in a film of 24 for as long as it lasts.

| Operator            | What it does                                                                     |
| ------------------- | -------------------------------------------------------------------------------- |
| `film.movie_add`    | Names a moving picture whose files lie on the server; imports end in it          |
| `film.movie_update` | `name`, `fps` or `credit`; another `fps` changes how long it lasts               |
| `film.media_set`    | `{"remove": [...]}` takes it out of the project, unless something still shows it |

Without its files, in a project that was carried to another server by itself, a moving picture is a
grey card that says so, and `film.check` finds `movie_missing`.

### Clips over the cut

`film.strip_add {type: "CLIP"}` lays a moving picture (`movie`), or another shot of the film through
its own camera (`source_shot`), over the shots. `with_sound` lays the sound that came with it at the
same place. Trimming its beginning or splitting it leaves every frame showing what it showed.

`window` cuts it to a shape: `RECTANGLE`, `ELLIPSE`, or `LINE`, the side of a line. `x`, `y`,
`width` and `height` are shares of the picture, `angle` is in degrees, `soft` the width of a soft
edge, and `line` with `line_color` draws the edge. `keys` are places it goes through, softly:
`[{"frame": 0, "x": 1.1}, {"frame": 12, "x": 0.5}]`; `frame` counts from the strip's beginning, and
`scale`, `shift`, `turn`, `opacity` and the numbers of the window may change.

### A split screen

`film.split_screen {left, right}` shows two shots beside each other, as for a telephone call. Each
half is laid so that whom it is about stands in its middle.

| Parameter               | Default        | What it does                                                   |
| ----------------------- | -------------- | -------------------------------------------------------------- |
| `left`, `right`         |                | The two shots                                                  |
| `shape`                 | `VERTICAL`     | `SLANTED`: a leaning line; `ROUND`: the right shot in a circle |
| `from`, `to`            | the first shot | Film frames from and to which both are there                   |
| `come`                  | 0              | Frames in which the line comes in                              |
| `wipe`, `wipe_frames`   | `NONE`         | Who goes out at the end, the line sliding over them            |
| `left_who`, `right_who` | by the shot    | Whom a half shows                                              |
| `line`, `line_color`    | thin, white    | The line between them                                          |
| `sound`                 | true           | Sounds of a shot that is not in the cut by itself are laid too |

```json
{ "left": "2-020", "right": "3-020", "come": 12, "wipe": "LEFT", "wipe_frames": 14 }
```

It makes two `CLIP` strips, which can be changed like any others.

### On a screen

`film.screen {object, movie}` or `{object, shot}` shows a moving picture, or another shot of this
film, on a television, a laptop, a telephone, a monitor or the wall of a cinema. It finds the glass
by its material, called something with "screen" or "display"; `material` names another one, and a
flat sheet needs none. A lamp of the size of the screen shines into the room in the mean colour of
what shows, frame by frame.

| Parameter         | Default | What it does                                                            |
| ----------------- | ------- | ----------------------------------------------------------------------- |
| `start`           | 1       | Scene frame at which it begins                                          |
| `offset`, `speed` | 0, 1    | Seconds left out at its beginning; how fast it runs                     |
| `end`             | `LOOP`  | After its last picture: again, `HOLD` stays on it, or the screen is off |
| `fit`             | `COVER` | `CONTAIN` shows all of it, `STRETCH` fills the glass                    |
| `turn`            | 0       | 90, 180 or 270 degrees, for a telephone held upright                    |
| `brightness`      | 1       | How bright white is on it                                               |
| `light`           | 1       | How much it lights the room: 5 to 15 to be seen beside other lamps      |
| `off`             | false   | Takes picture and lamp away                                             |

A shot that has the screen in its own picture is refused: it would show itself. On any other surface
`texture.assign {"moving": {"movie": "Waves"}}` lays one, without a lamp.

## A shot finished elsewhere

A shot can go out to a compositing program and come back as its finished picture:

1. `film_export` with `layers` writes it as OpenEXR files ([film-export.md](film-export.md#layers)).
2. The other program changes them and keeps their names, `2-080.1001.exr` and on.
3. `media_import {"as": "SHOTS"}` with a ZIP of them gives every shot the pictures of its name.

From then on the film shows these in place of the drawn shot; titles, transitions, sounds and the
film's shape lie over them as before. Pictures that hold light (`.exr`) go through the look of the
shot (`look: "APPLY"`): sent back unchanged they look as the drawn shot does. Finished ones (`.png`,
or `look: "DONE"`) are shown as they are. The answer names shots that got none and pictures that
belong to no shot.

`film.shot {"shot": "2-080", "plate": {"movie": "Comp", "from": 0}}` does the same with a moving
picture that is in the project, and `{"plate": null}` goes back to the drawn shot. When the scene of
such a shot changes, `film.check` says `plate_stale`: send it out again. When the cut shows more
frames than there are, it says `plate_short`, and the last picture stays.

## Markers and review notes

`film.marker_set {marker?, name, frame, space?, color?}` names a frame of the film (`space` `FILM`,
the default) or of the scene (`SCENE`), and answers with the shot and the timecode it stands at;
with `marker` it changes one. `film.marker_remove {marker}` takes one or several away.

`film.note_set {shot, note?, text, author?, for?, frame?, resolved?, drawing?}` writes a note of a
review to a shot, on one of its film frames (0 = its first) or on all of it; with `note` (its id) it
changes one. `for` says whom it is for, in words: a name, `light`. `drawing` lays lines over the
picture of its frame: up to 60 `{color, width, points}`, the points as x, y, x, y … in shares of the
picture from its upper left corner. `film.note_remove {shot, notes?}` deletes the notes named, or
without `notes` those that are settled.

A note goes round between who decides and who works:

| A note is | By                                     | Then                                                                 |
| --------- | -------------------------------------- | -------------------------------------------------------------------- |
| to do     | `film.note_set` writes it              | `film.note_answer {shot, note, text, author}` asks back              |
| done      | `film.note_answer {…, done: true}`     | it waits for a look; `done: false` with a text says what still lacks |
| settled   | `film.note_set {note, resolved: true}` | `resolved: false` opens it again, to do once more                    |

`noteState(note)` says which (`TO_DO`, `DONE`, `SETTLED`). Another text or drawing makes a note that
was done one to do. It holds up to 50 answers.

`filmNotes(timeline)` gives all of them in the order of the film, the open ones numbered;
`film.describe` lists these, those to do before those that are done, with their answers and where on
the picture something was drawn (`drawn {lines, box, where}`). `renderFilmFrame` with `notes: true`
lays the lines and numbers of the open notes over the frame they stand at, and
`filmLooks(doc, {notes: true})` picks these frames; `TO_DO` and `DONE` in place of `true` mean those
alone.

### Approved shots

A shot that is as it should be is approved, and stays so while the work goes on around it.
`film.approve {shots | scene, what?, by?, note?}` keeps who says so and when; without shots or scene
it is every shot of the film. `what` is `ALL`, or `TIMING` while only the cut is settled and light
and surfaces are still to come.

```json
{ "op": "film.approve", "params": { "shots": ["2-030", "2-040"], "by": "Ana" } }
```

Two things happen then:

- **Whatever is told to change the shot refuses** and says who approved it: with `TIMING` its
  frames, speed, hold, gap, transitions and its place among the others that are approved; with `ALL`
  also its camera, its staging and acting, its own light, hour, sets and look. Nothing is written
  then, also not into the other shots of the same call. What goes through a whole scene or film
  (`film.perform`, `light_rig.auto`, `desk.shot_solve`, each without naming it) leaves approved
  shots as they are and says so. Shots before it may get longer: it comes later then, and is the
  same.
- **What changes it from outside is told.** A lamp, a wall, a coat or the look of the whole film
  belong to other shots too, so they can be changed; `film.check` then finds `approved_changed` and
  names what is another one in the picture: "changed: Window light, the look; gone: Lantern; new:
  Crate". Approve the shot again when it is fine so, or take the change back.

What a shot shows is looked at in five moments of it, from its first frame to its last: the camera,
the look, the sky, every person, every set, every other lamp and thing. Names make no difference,
nor does what happens in other shots. Sounds, titles and notes are not part of an approval.
`remove: true` takes it back.

### Other cuts

Another order, a shorter version, an ending that somebody doubts: a cut is put aside under a name,
and another one tried over the same scene.

| Operator          | Parameters            | What it does                                                    |
| ----------------- | --------------------- | --------------------------------------------------------------- |
| `film.cut_save`   | `name`, `replace?`    | Puts a copy of the cut aside                                    |
| `film.cut_use`    | `name`, `present_as?` | Makes a cut the one in the film; the present one is put aside   |
| `film.cut_remove` | `name`                | Removes a cut that was put aside                                |
| `film.cuts`       |                       | The cut in the film and those put aside, with shots and seconds |

```json
{ "op": "film.cut_save", "params": { "name": "Short" } }
{ "op": "film.cut_use", "params": { "name": "Short" } }
{ "op": "desk.shot_remove", "params": { "shots": ["2-030"] } }
{ "op": "film.cut_use", "params": { "name": "Main" } }
```

The cut in the film is called `Main` until `present_as` gives it another name. Nothing is written
over: using a cut puts the present one aside first, under its own name. When two people take two
cuts into use in the same moment, one is in the film afterwards and the other one is aside; look
through the one in the film then, as strips of both may lie in it.

- **A cut holds** the shots, their speed, holds, gaps, transitions, looks, plans and notes, the
  strips (sounds, titles, subtitles), and the markers. Approvals belong to the cut they were given
  in: they go aside and come back with it.
- **All cuts share** the scene: cameras, people, acting, lamps, sets, sounds, script, and the
  settings of the film. A camera that is moved in one cut is moved in all, and one that a cut put
  aside sees through stays when its shot leaves the film.
- **What only a cut put aside uses** is in use: its sounds, pictures, panels and typefaces stay when
  `sound.remove_unused`, `sound.design`, `film.board` or `film.media_set` take out what nothing
  plays or shows any more, and `film.media` names the cut (`cut Short`).
- **Time** that `film.shot_time` gives the scene or takes from it goes into the cuts that are put
  aside as well: their shots show the same acting as before. An approved shot that gets another
  length by it is not approved any more. Other changes of scene time (`desk.brief_update`) move the
  cut in the film alone.
- At most 20 cuts are put aside. Each takes about 100 KB in the project for a film of 34 shots, and
  they go along when it is duplicated. Restoring [a version](storage-and-sync.md#versions) keeps
  those put aside since, with the cameras, sounds and pictures only they use, in the time the scene
  has then. The answer names shots and people they lose by it, and a cut whose name the one in the
  film has is called `Main (later)`.

What is made, looked at and exported is the cut in the film. In the browser the cuts are a menu over
the edit timeline ([film-interface.md](film-interface.md#the-edit-timeline)).

## Checks

`film.check {scene?, shots?, min_severity?, continuity?, motion?, accepted?}` (`filmChecks(doc)`)
looks through the film and gives findings
`{code, severity, shot, strip, frame, message, fix, call?}`, the worst first. An `error` shows in
the finished film as a fault; a `warning` probably does; an `info` says what is not done yet. `fix`
says in words what to do. `call` is there where nobody has to decide anything first:
`{operator, params}` that mends it, ready to be sent as it is, such as a longer strip for a subtitle
that is gone too fast. `continuity: false` leaves out the desk's checks, which read the scene at
every shot. `checkReport(doc, findings)` counts findings and gives each the name of its shot, its
timecode and a line of text, as the operator answers them.

No finding holds anything up: a film is exported and published as it is, errors and all. What is
meant to be as it is can be [accepted](#findings-that-are-meant-so); then no check tells it again.

| Code                     | Severity | Found when                                                                       |
| ------------------------ | -------- | -------------------------------------------------------------------------------- |
| `no_script`              | info     | The film has shots but no script                                                 |
| `no_shots`               | warning  | The film has a script but no shots                                               |
| `scene_without_shots`    | warning  | No shot belongs to a scene                                                       |
| `line_without_shot`      | warning  | Nobody hears a line that was written after its scene got shots: none has it      |
| `scene_rewritten`        | warning  | A scene's script has changed otherwise since its shots were made                 |
| `scene_number_twice`     | warning  | Two scenes have the same number                                                  |
| `role_not_cast`          | info     | A character has no actor                                                         |
| `no_scene`               | info     | A shot belongs to no scene                                                       |
| `unknown_scene`          | warning  | A shot's scene is not in the script                                              |
| `no_camera`              | error    | A shot has no camera, or its camera is gone (planned shots: info)                |
| `missing_thing`          | warning  | A shot is to show a thing nobody has made: it shows the place                    |
| `not_final`              | info     | Shots are not finished, by status                                                |
| `set_missing`            | error    | A shot or scene names a set that is gone                                         |
| `scene_without_set`      | info     | A scene has shots but no set, while other scenes have theirs                     |
| `places_outdated`        | warning  | Shots or cast of a scene changed after its characters' places were keyed         |
| `nobody_acts`            | info     | A scene has shots of its characters, but none of them moves yet                  |
| `acting_outdated`        | warning  | Shots, script, cast or spoken lines of a scene changed after it was acted        |
| `acting_fault`           | warning  | Acting did not come out as told: a hand stays short of what it takes             |
| `not_acted`              | info     | What the script says and nobody could do: there is no such thing                 |
| `own_model_outdated`     | warning  | A model of the film's own was changed after the sets took it (`set.swap`)        |
| `costume_missing`        | warning  | Somebody wears something else than the script says, see [Costumes](#costumes)    |
| `swing_outdated`         | warning  | What swings on somebody follows a movement that has been changed since           |
| `swing_missing`          | info     | Somebody acts whose hair, scarf or coat hangs stiffly                            |
| `fix_astray`             | warning  | A [correction](film-animation.md#corrections) lies on another movement now       |
| `left_behind`            | warning  | Somebody stands on something that goes somewhere without them                    |
| `marks_outdated`         | warning  | A camera goes through [marks](#several-pictures-in-one-shot) that fit no more    |
| `head_cut`               | warning  | A side of the picture cuts through the head of somebody who stays there          |
| `image_missing`          | error    | A board or an image strip names an image that is gone                            |
| `movie_missing`          | error    | A [moving picture](#moving-pictures) is gone, or its files are not here          |
| `plate_stale`            | warning  | A shot [finished elsewhere](#a-shot-finished-elsewhere) has changed since        |
| `plate_short`            | warning  | The finished picture of a shot has fewer frames than the cut shows               |
| `sound_missing`          | error    | A sound strip has no sound                                                       |
| `font_missing`           | warning  | A title's font is gone: the built-in one is drawn                                |
| `shot_too_short`         | warning  | A shot is over before an eye has read it (by its size and what is in it)         |
| `shot_too_long`          | warning  | A shot is much longer than what happens in it                                    |
| `line_cut_off`           | warning  | A line is not said when its shot ends, and does not go on under the next one     |
| `same_framing`           | warning  | Two planned shots after another show the same people from the same side and size |
| `transition_too_long`    | warning  | A transition does not fit its shots and is shortened, or does not show           |
| `transition_no_handles`  | info     | A transition holds a frame, because no free frames lie beside the shot           |
| `enters_or_leaves`       | info     | Somebody comes into a shot, or goes out of it, and is seen for most of it        |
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
| `uncredited`             | warning  | A sound, font or model asks for a credit that no title gives                     |
| `no_title`, `no_credits` | info     | No title strip at the start, none after the last shot                            |
| `length_off`             | info     | The film is much longer or shorter than the script reads                         |
| `notes_open`             | info     | Notes of a review are not resolved                                               |
| `approved_changed`       | warning  | Something has changed an [approved shot](#approved-shots) from outside           |

`motion: true` also watches the people of every shot, frame by frame, as the shot shows them: what
no still picture tells. It is off unless asked for, because it takes about a second for 4 s of film;
ask once, when everybody acts. Each finding says who, where, how much and when, in scene frames, and
the worst of a kind stands for the others of somebody in a shot.

| Code                | Severity | Found when                                                                                                                          |
| ------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `foot_slides`       | warning  | A foot goes more than 2 cm over the ground while it carries, 4 cm beside one that stands, or turns 40° lying flat                   |
| `foot_sinks`        | warning  | A foot that stands is more than 3 cm in the ground, a step or a floor                                                               |
| `foot_floats`       | warning  | Both feet are more than 3.5 cm over the ground for longer than a jump lasts (0.7 s)                                                 |
| `joint_snaps`       | warning  | A joint turns faster than 1250° a second (neck and back 700°), or all at once between two frames in which it rests                  |
| `limb_through_body` | warning  | A forearm or a hand is more than 3 cm in a trunk or a head, somebody's own or another's                                             |
| `hand_off_thing`    | warning  | A thing leaps more than 6 cm to the hand that takes it or away from the one that lets go, or flies to one that does not come for it |
| `pin_missed`        | warning  | A hand, a foot or the seat stays more than 1 cm short of where it is pinned ([contacts](film-animation.md#contacts))                |
| `pin_lost`          | warning  | A part is pinned to something that is not in the project any more                                                                   |
| `jumps_in_shot`     | error    | Somebody is somewhere else from one frame to the next, in the middle of a shot                                                      |
| `stands_frozen`     | warning  | Nobody in the picture moves at all for 1.5 s, not even breathing                                                                    |

The measures are for somebody of 1.7 m and go with the size. Left out are people smaller than a
tenth of the picture, feet that are out of it or behind something, the feet of who sits, kneels or
lies, and a boat's own way under those aboard. Movement on twos is measured as it is held. The check
reads and never writes; `anim.ground`, `character.idle` and the other calls it names do the mending.

The desk's own checks run too, scene by scene, and keep their codes and severities
([director-desk.md](director-desk.md#concepts)): cameras on the other side of the line
(`line_crossed`), cuts that jump (`jump_cut`), figures out of the frame, hidden or cut off, cameras
in walls (`camera_inside`), somebody in a thing (`stands_inside`), in the ground or over it
(`off_ground`). What the desk says between shots of different script scenes is left out: they play
elsewhere.

Two more ways to look through a film take longer and are asked for on their own. They give findings
of the same form:

- `seenFindings(entry, shot, frame?)` draws a small picture of a shot (its middle, unless a film
  frame is given) and measures it. A dim picture is a night as long as something in it is lit; what
  counts is whether faces can be read and whether dark and light still have drawing in them.
- `listenFilm(doc, {from?, to?, …})` mixes the film and hears it
  ([listening](film-sound.md#listening)).

| Code              | Severity | Found when                                                            |
| ----------------- | -------- | --------------------------------------------------------------------- |
| `picture_dark`    | warning  | Almost all of a shot is dark, and nothing in it is lit                |
| `picture_bright`  | warning  | Almost all of it is bright                                            |
| `picture_pale`    | info     | Bright all over: its colours are washed out                           |
| `picture_burnt`   | warning  | Large parts are plain white                                           |
| `picture_crushed` | info     | Large parts are plain black                                           |
| `picture_flat`    | info     | Neither dark nor light: fog                                           |
| `face_dark`       | warning  | A face that is seen large enough is too dark to be read               |
| `face_bright`     | warning  | A face is burnt out                                                   |
| `line_buried`     | warning  | A spoken line stands less than 6 dB above everything else             |
| `line_uneven`     | info     | A line is more than 8 dB louder or quieter than the lines usually are |
| `sound_silent`    | info     | Nothing at all sounds for a while                                     |
| `sound_loudness`  | warning  | The whole film is far from the loudness its mix aims at               |
| `sound_limited`   | warning  | A sound is so loud that the limiter presses it down by 5 dB or more   |
| `sound_clipped`   | warning  | A sound file was recorded too loud and is cut off flat                |
| `sound_unused`    | info     | Sounds of the project are played nowhere                              |
| `sound_outdated`  | info     | The cut has changed since `sound.design` made its strips              |

### Findings that are meant so

A line is crossed on purpose, because she loses her footing. A take lasts forty seconds, because
nothing may interrupt it. `film.finding_accept {code, why, shot?, strip?, scene?, by?}` accepts what
a check finds: no check tells it any more, neither `film.check` nor the one with pictures and sound
([film_check](mcp.md)) nor the browser's Review. Without a place it accepts every finding of this
code in the film. A finding of the picture, the sound or the movement is named by its `message`, as
`says`.

```json
{
  "op": "film.finding_accept",
  "params": { "code": "line_crossed", "shot": "2-030", "why": "She loses her footing here" }
}
```

What was said and why is kept with the shot, or with the film where there is no shot. The finding is
told again as soon as it says something else: other people on the line, another shot before the cut,
a measure that has changed by more than a tenth, such as a take of 14 s that lasts 20 s now.
`film.check` always says how many findings are accepted, and `accepted: true` lists them after the
others, with their reasons. `remove: true` has them told again.

## What to do next

`filmSteps(doc, {breakdown?, findings?})` says how far a film is: the steps of making one in the
order that works, each `{id, label, state, about, calls}`. `state` is `done`, `partly`, `open`,
`optional` (nothing lacks it) or `none` (this film has nothing for it); `about` says what is there
and what is missing; `calls` go on with it and can be sent as they are. What somebody has to say
first stands in angle brackets (`<title>`). `nextFilmStep(steps)` is the first one that is not done.

| Step        | What it looks at                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `settings`  | Title and shape of the film                                                                     |
| `script`    | Whether there is one, its scenes and lines                                                      |
| `breakdown` | Roles and scenes of the script kept in the film                                                 |
| `cast`      | Roles that nobody plays yet, with a character for each; who wears something else in a scene     |
| `sets`      | Scenes without a place; scenes at one place share a set                                         |
| `things`    | What stands there (`sits on a log`), what goes into hands (a lantern); made if it is ready-made |
| `shots`     | Scenes without shots, shots without a camera, clothes put on or taken off within a scene        |
| `voices`    | Lines of the script nobody has spoken                                                           |
| `acting`    | Scenes in which nobody moves                                                                    |
| `effects`   | Rain, fire, fireflies, lightning, a crowd, gulls …, in the scenes that speak of them            |
| `surfaces`  | Sets and people in plain colours; `texture.dress` gives them boards, stone, wool                |
| `light`     | Scenes whose hour is not the script's, people nobody has lit                                    |
| `look`      | Whether the film has a look                                                                     |
| `titles`    | Title and credits                                                                               |
| `music`     | Whether there is a score, and whether it lasts as long as the film                              |
| `ambience`  | Scenes whose place and weather cannot be heard                                                  |
| `sounds`    | What the script writes in capitals or as a sound                                                |
| `subtitles` | Spoken lines without a subtitle                                                                 |
| `check`     | What `film.check` finds, with the calls that mend it                                            |

Following the calls step by step makes a whole film from a script: a draft in which everything is
there, to be looked at and made better.

`filmLibrary({search?, kind?, limit?})` finds everything ready-made by plain words: "waves", "it
rains", "spooky", "sits down". An entry is `{kind, id, about, use}`; `use` is the call that brings
it in, with what it still needs in angle brackets (`<character>`, `<shot>`). It covers movements and
faces, characters, voices, props and places, surfaces, letters and dirt on them, effects, crowds and
flocks, lightning, things that break or dissolve, moving water, wind, cloth, ropes, soft things,
sounds and music, looks, framings, camera moves, transitions and titles; under `setting` it knows
which operator sets motion blur, depth of field, soft shadows, haze, slow motion or a held picture.
Without `search` it tells the kinds and how many there are of each.

## The picture of a film frame

`packages/core` draws any frame of the film, alone and in any order, the same bytes in the browser
and on the server (docs/film.md "A frame of the film"):

```ts
renderFilmFrame(entry: ExportRenderDocument, frame: number, opts: FilmFrameOptions): RenderedImage
filmFramePlan(doc, frame, opts?): { frame, key, shots, strips }
filmFrameKey(doc, frame, opts?): string
estimateFilmFrameBytes(doc, { width, height, quality? }): number
renderFilmOverlay(doc, frame, { width, height, … }): { image, exact } | null
```

`frame` counts film frames from 0 (`filmTimeline(doc).length` of them) and may be fractional;
outside the film the picture is black. `FilmFrameOptions`:

| Option            | Default               | What it does                                              |
| ----------------- | --------------------- | --------------------------------------------------------- |
| `width`, `height` |                       | Size in pixels. Titles break the same way at every size   |
| `quality`         | `standard`            | How well the shots are drawn                              |
| `boards`          | `MISSING`             | Which shots show a storyboard instead (below)             |
| `strips`          | true                  | False leaves out titles, images, colours and look changes |
| `subtitles`       | film `burn_subtitles` | Whether subtitles are drawn                               |
| `plain`           | false                 | Without motion blur, lens blur and grain                  |

- **Boards**: with `MISSING` a shot without a camera shows its storyboard, or a card with its name,
  length and text; with `ALWAYS` every shot that has a board shows it; with `NEVER` none does.
- **The plan** says what a frame needs before it is drawn: `shots` is a list of
  `{shot, name, scene_frame, source}`, empty in a gap or under a colour that covers all, two in a
  transition. Only those with `source: "SHOT"` evaluate the scene (at `scene_frame`: simulate
  physics up to there first); `BOARD` and `SLATE` cost next to nothing.
- **The key** is the same for frames with the same picture, in one document and with the same
  options: gaps, cards, storyboards, shots that are held. An exporter draws one of them. Pass the
  options of the render that change the picture (`boards`, `strips`, `subtitles`, `plain`) to plan
  and key too.
- **Memory**: `estimateFilmFrameBytes` is what one render thread needs besides the document and what
  the evaluator keeps. Decoded images (up to 192 MB) and finished titles (up to 64 MB) stay with the
  document between frames and are counted.
- **The overlay** is for a viewport that draws the shot itself: straight RGBA with the film's fades,
  colours, images, titles, bars and subtitles, letter for letter as in the finished picture. Null
  when nothing lies over the shot; `exact` is false when the frame has what cannot be laid over (a
  look change, a blend other than `OVER`, an iris). Transitions and ends of shots are not in it.

`film.transition` types: `DISSOLVE`; `DIP` through `color`; `WIPE` along `angle_deg` with a soft
edge; `PUSH` moves both pictures; `IRIS` opens a circle; `WHIP` pans past several pictures' widths.
All but the dissolve set off and arrive softly; `PUSH` and `WHIP` are blurred by their speed.

### The whole film at a glance

- `filmContactSheet(entry, {columns?, per_shot?, shots?, frames?, width?, labels?, grey?, quality?, boards?, …})`
  is one picture with frames of every shot, their names and timecodes under them; `grey` shows
  whether the pictures read by light and dark alone. To draw the frames elsewhere:
  `filmSheetFrames(doc, {per_shot?, shots?, frames?})` lists them,
  `layFilmSheet(pictures, frames, options)` lays them out.
- `filmLooks(doc, {scenes?, shots?, per_shot?, frames?, range?})` chooses pictures to look at and
  says of each what it was made to show: its shot and scene, the seconds into the shot, framing and
  movement, what is to be seen in the script's words, who is in it and who is speaking, what lies
  over it. `lookLine(look, n)` is that in one line. Whoever judges a picture needs it beside the
  picture.
- `readFilmTime(time, fps)` turns a time as people write it into a film frame: seconds (`72.5`),
  `'1:12.5'`, or a timecode with frames (`'00:01:12:05'`).
- `colorScript(entry, {width?, height?})` answers `{image, shots}`: a band in film time with a small
  picture of every shot over its few main colours, stacked as they lie in the picture; `shots` has
  the colours as data (`{color, share, height}`). Shots that are not made yet have none.

## Files for other programs

`film.export_text {what}` answers `{name, what, text}`: the text of a file, to be saved under that
name.

| `what`                       | What it is                                                           |
| ---------------------------- | -------------------------------------------------------------------- |
| `FOUNTAIN`                   | The script                                                           |
| `SRT`, `VTT`                 | The subtitles; VTT names who speaks                                  |
| `EDL`                        | The cut as CMX 3600, which every editing program reads               |
| `OTIO`                       | The cut as OpenTimelineIO; `sounds: true` adds every sound as a clip |
| `FCPXML`                     | The cut for Final Cut Pro and DaVinci Resolve                        |
| `SHOT_LIST`, `SHOT_LIST_CSV` | The shots as a table to read (Markdown), or for a spreadsheet        |
| `BREAKDOWN`, `BREAKDOWN_CSV` | Scenes and cast with what they need                                  |
| `CREDITS`                    | Who and what has to be named                                         |

A cut list speaks of picture files. With `media: FILM` that is the whole film as one file
([film-export.md](film-export.md)), and every shot is a piece of it: the cuts are known to the other
program, and transitions and titles are in the picture. With `media: SHOTS` every shot is a file of
its own; `file` names them, `{shot}` in it stands for the name of the shot. `start` is the timecode
of the first frame (01:00:00:00). `drop_frame: true` counts as a clock at 29.97 and 59.94 frames a
second.

`film.import_text {text, what, remove_missing}` reads a script, subtitles (SRT, VTT), or a cut that
came from here as EDL or OTIO and was changed elsewhere: the order of the shots, their beginnings
and ends, pauses between them, a shot cut in two. The shots, their scenes and their cameras stay
what they are; what the cut asks for is done with `film.reorder`, `film.trim`, `film.shot_split` and
`film.shot {gap}`. Shots the cut has no more are kept unless `remove_missing` is true. Clips of
other films, effects and transitions of the other program are passed over, and the answer names
them.

## A film to begin with

`film.quickstart` makes a film that plays, with everything in it: cast, sets, effects, shots with
cameras, voices, acting, light, a look, title and credits, subtitles, music and sounds. It calls the
operators of [the steps](#what-to-do-next) one after the other, and all it makes can be changed.

| Parameter                    | What it is                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| `template`                   | A ready story (below)                                                                         |
| `script`                     | Or your own script                                                                            |
| `title`, `author`, `logline` | For the settings, the title and the credits                                                   |
| `style`, `look`              | How it is cut (`film.shots_from_script`), and a look of `look.apply_preset`                   |
| `to`                         | `SCRIPT`, `SHOTS` (people, places and cameras) or `FILM` (all of it)                          |
| `surfaces`                   | Wood, stone and cloth on sets and people in place of plain colours; it takes about 10 s a set |
| `replace`                    | Puts the story in the place of the film there is; without it that is refused                  |

| `template`  | Story                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------ |
| `cosy`      | A Light for Grum: a small monster is afraid of the dark, and a boy looks at it with him    |
| `adventure` | The Toll: a knight who fears bridges meets a fox who wants a true story for the way across |
| `space`     | Something Green: on day four hundred of a lonely flight something begins to grow           |
| `mystery`   | The Stolen Song: a musician has lost his song, and a detective finds who sings it now      |

They last about a minute each. Called without a story, it goes on with the film there is: first
`{template: "cosy", to: "SCRIPT"}`, change the lines, then `{}`. Everything together takes a minute
or two. The answer has the length, scenes, cast and [steps](#what-to-do-next), and `made_by`: every
call it made, to learn from or to make again with other values. Of a whole film `movement` tells
what watching everybody move finds ([Checks](#checks), `motion`). Scenes in bright sun are exposed a
little less, so that colours stay full. For a scene whose place no set is known for it takes a
meadow and says so.

## A film from its script, step by step

What `film.quickstart` does at once, by hand and with a choice at each step. The film: a girl sends
a paper boat to her father, and an old man helps it on its way.

```json
[
  {
    "op": "film.script_set",
    "params": {
      "text": "Title: The Paper Boat\nAuthor: M. Lindqvist\n\nEXT. HARBOUR - MORNING\n\nMILA (9) walks to the water with a PAPER BOAT.\n\nOTTO (70) sits on a bench.\n\nOTTO\nThat is a small ship for a big sea.\n\nMILA\nIt only has to get to my dad.\n\nOtto stands up. He looks at the sea.\n\nOTTO\n(warm)\nThen it needs a good wind.\n\nMila smiles.\n"
    }
  },
  { "op": "film.script_breakdown", "params": { "apply": true } },
  { "op": "character.create", "params": { "preset": "mila", "name": "Mila" } },
  { "op": "character.create", "params": { "preset": "walter", "name": "Otto", "location": [1.5, 0, 0] } },
  { "op": "film.role", "params": { "name": "MILA", "voice": "GIRL" } },
  { "op": "film.role", "params": { "name": "OTTO", "voice": "OLD_MAN" } },
  { "op": "set.create", "params": { "kind": "COAST", "variant": "HARBOUR", "scene": "1" } },
  { "op": "film.shots_from_script", "params": { "scene": "1", "style": "CLASSIC" } },
  { "op": "sound.speak_script", "params": {} },
  { "op": "film.perform", "params": {} },
  { "op": "light_rig.auto", "params": {} },
  { "op": "look.apply_preset", "params": { "preset": "storybook", "target": "film" } },
  { "op": "look.set", "params": { "target": "film", "exposure": -0.5 } }
]
```

1. `film.script_breakdown` answers with the scenes, who is in them and how long they are.
2. The set takes the hour of the heading; its marks are where Mila and Otto stand, sit and walk.
3. `film.shots_from_script` answers with the shots of the scene, their scene frames and cameras.
4. `sound.speak_script` says the lines, and the shots get as long as those need. `film.perform` has
   Mila and Otto act them, places the cameras by where they are now, and says in `not_acted` what is
   left to animate by hand.
5. The look is a storybook, a little darker than it comes: this scene lies in bright sun.

Then the edit. The first shot is called `1-010`, `<last>` stands for the name of the last one:

```json
[
  { "op": "film.pacing", "params": {} },
  { "op": "film.shot_time", "params": { "shot": "1-010", "by": 1.5 } },
  { "op": "film.title", "params": { "preset": "OPENING", "shot": "1-010" } },
  { "op": "film.shot", "params": { "shot": "<last>", "hold": 12 } },
  {
    "op": "film.transition",
    "params": { "shot": "<last>", "end": true, "type": "IRIS", "center": "MILA" }
  },
  { "op": "film.credits", "params": {} },
  { "op": "film.subtitles", "params": { "from": "SCRIPT" } },
  { "op": "sound.score", "params": {} },
  { "op": "sound.ambience", "params": {} },
  { "op": "sound.foley", "params": {} },
  { "op": "film.check", "params": {} },
  { "op": "film.export_text", "params": { "what": "SHOT_LIST" } }
]
```

6. `film.pacing` tells where the cut stands still. `film.shot_time` gives the first picture the time
   its title needs; everything after it moves along, voices and faces too.
7. The film closes on Mila's smile: half a second held, then the circle.
8. Music, ambience and steps come last, for they follow the lengths of the shots.
9. `film.check` says what is missing or wrong, each with the call that mends it. `film.describe`
   shows the whole film as text at any time, `filmContactSheet` as pictures.

## Limits

| What                      | Limit                                                   |
| ------------------------- | ------------------------------------------------------- |
| Script                    | 1,000,000 characters                                    |
| Shots of a project        | 512                                                     |
| Strips                    | 2,000, on channels 1 to 64                              |
| Text of a title           | 20,000 characters                                       |
| Font file                 | 32 MB                                                   |
| Contact sheet             | 400 pictures                                            |
| Cast                      | 200 roles                                               |
| A moving picture          | 14,400 pictures (10 minutes at 24), 4,096 pixels a side |
| Shots on screens in shots | 3 deep; the innermost screen stays dark                 |
| Markers                   | 2,000                                                   |
| Notes of a shot           | 200 of 2,000 characters                                 |
| Subtitle cues in one call | 2,000                                                   |
| Things in a drawn board   | 60                                                      |
| Boards from cameras       | 40 in one call                                          |
| Text of a file read       | 20,000,000 characters                                   |

An EDL has no names for sounds, titles and colours, and no program reads the cameras: a cut list
brings the cut, not the film. FCPXML is written only, not read.

The word lists that tell a look from a walk are English. Scripts in other languages are read, parted
into scenes and timed; their action is covered by its length alone, and only their lines are acted.
