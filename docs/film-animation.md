# Animating

Keyframes, handles and easing, clips and the tracks that play them, a library of acting for people
and animals, hands that reach, people who touch, poses, motion capture, and motion that follows by
itself. Code: `packages/core/src/clips` and `packages/core/src/anim`; operators: `action.*`,
`nla.*`, `mocap.*` and the animation tools of `anim.*` and `pose.*`.

Part of [making an animated film](film.md).

## What moves an object at a frame

What an object shows at a frame is put together in this order; each step changes what the one before
it gave:

1. The values stored in the project (the pose the object was left in).
2. The strips of its tracks, from the lowest track up. A strip plays a **clip**: an action, which is
   a piece of animation kept apart from any object.
3. The object's own keys (its F-curves). A curve has a value at every frame, so a channel with a key
   of its own is the key's at all times: it **hides every strip on that channel**. Tools say so when
   it happens; [Keys over strips](#keys-over-strips) says what to do about it.
4. Its drivers, then parents and constraints.
5. Of an armature: its corrections ([Corrections](#corrections)), which lie on top of all that for
   the frames they are for.
6. Of a person: what is pinned ([Contacts](#contacts)). Hands, feet and hips that are to stay where
   they are go there, and arms, legs and back follow.

An object with `anim_step` 2 or 3 holds each of its poses for two or three frames: steps 2 and 3 are
taken at the held frame.

## Choosing channels

A channel is one number of one property, `location` index 2 for the height. Every tool on this page
that takes `channels` takes a list of these:

| Entry                                 | Stands for                                                          |
| ------------------------------------- | ------------------------------------------------------------------- |
| `transform`                           | The object's own location, rotation and scale                       |
| `location`, `rotation_euler`, `scale` | One of them                                                         |
| `pose`                                | All bones of an armature                                            |
| a bone's name                         | That bone's location, rotation and scale                            |
| `props`                               | The object's custom properties, such as a character's face controls |
| `data`                                | Its light, camera, curve or shape keys                              |
| a data path                           | `modifiers["Wave"].height`, `pose.bones["head"].rotation_euler`     |

`:0`, `:1` or `:2` after an entry that is one property takes that index alone: `location:2`. An
entry that fits nothing is refused, with the names that would.

## Keys

| Operator                  | Main parameters                                                                                                       | What it does                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anim.keyframes_edit`     | `keys` (`curve`, `frame`, then what changes: `to_frame`, `value`, `interpolation` …, or `remove`), `object`, `action` | Moves keys in time and value, adds and removes them, sets interpolation, easing, handles and the numbers of the easing equations, for many curves in one step. A key added without a value leaves the curve as it is. With `action` it edits the keys of a clip                                                                                          |
| `anim.interpolation_type` | `type`, `easing`, `handles`, `objects`, `channels`, `from`, `to`                                                      | Sets how the keys of objects lead to the next one: all of them, or those of some channels in a range                                                                                                                                                                                                                                                     |
| `anim.keys_copy`          | `object`, `from`, `to`, `frame`, `to_objects`, `channels`, `mirror`, `reverse`, `times`, `offset`                     | Copies a range of keys to another frame, to other objects or both; mirrored left to right, backwards, several times over, or going on from the value that is there                                                                                                                                                                                       |
| `pose.copy`               | `object`, `frame`, `to_frame`, `to_objects`, `bones`, `mirror`, `blend`                                               | Copies the pose an armature shows at a frame and keys it at another, on another armature, on the other side of the body, or mixed by a share with the pose that is there. A bone with no key up to there is keyed at the pose before it too, so that it leaves that pose rather than standing in the copy from the start; `anim.keys_copy` does the same |
| `anim.tween`              | `objects`, `frame`, `bias`, `channels`                                                                                | Keys a pose between the pose before and the pose after: `bias` 0.5 is the middle, 0.8 favours the coming pose, −0.1 or 1.1 goes beyond (anticipation, overshoot). Rotations turn the short way, all three angles together                                                                                                                                |
| `anim.keys_retime`        | `objects`, `from`, `to`, `scale` or `new_from` and `new_to`, `ripple`, `channels`                                     | Stretches, squeezes or moves a stretch of time: an object, its bones and its strips together, so that feet stay planted. `ripple` moves everything after it as well                                                                                                                                                                                      |
| `anim.loop`               | `objects` or `action`, `from`, `to`, `channels`, `blend`                                                              | Closes the gap between the end and the start, makes the speed the same on both sides of the seam and lets the curves repeat                                                                                                                                                                                                                              |
| `anim.step`               | `objects`, `step`                                                                                                     | Animates on twos (2), threes (3) … or on every frame (1)                                                                                                                                                                                                                                                                                                 |
| `anim.noise`              | `objects`, `preset`, `strength`, `speed`, `channels`, `from`, `to`, `fade_in`, `fade_out`, `seed`                     | Shakes, trembles, sways or flickers any channel for a time. Strength 0 takes a shake away again                                                                                                                                                                                                                                                          |

A `curve` is named `<type>:<id>:<path>:<index>`, as every tool that lists curves returns it, with
the object's name or id: `object:Ball:location:2`. With `object` the short form `location:2` is
enough.

**Handles.** A BEZIER key without handles gets them by itself: flat at peaks, valleys and ends,
along its neighbours elsewhere (AUTO_CLAMPED), so that a curve never passes the values it was given.
AUTO does the same but may pass them; VECTOR points straight at the neighbour; FREE and ALIGNED are
where `handle_left` and `handle_right` say, [frames, value] from the key. Handles given without a
type make the key FREE. The other interpolations are equations: SINE, QUAD, CUBIC, QUART, QUINT,
EXPO, CIRC for soft to hard easing, BACK for anticipation and overshoot (`back`: how far), BOUNCE,
ELASTIC (`amplitude`, `period`); `easing` says at which end they act.

**Mirroring** swaps the bones named `.L` and `.R` (and an animal's `.FL` with `.FR`, `.BL` with
`.BR`) and turns their rotations and locations over at the middle of the body. It is exact for rigs
whose rest pose is symmetrical, which all built-in ones are. The object's own location and heading
stay as they are.

**Shakes.** Presets, with the frequency they have at `speed` 1 and their size at `strength` 1:

| Preset       | On                           | Like                                                         |
| ------------ | ---------------------------- | ------------------------------------------------------------ |
| `handheld`   | Location, rotation           | A camera on a shoulder: slow drift with small corrections    |
| `rumble`     | Location, rotation           | A running engine, a train: quick and small                   |
| `earthquake` | Location, rotation           | Hard jolts, several a second                                 |
| `impact`     | Location, rotation           | A blow that dies away over the range: a door, an explosion   |
| `tremble`    | Rotation (bones)             | Cold, fear, strain                                           |
| `alive`      | Rotation (spine, neck, head) | The small unrest of a body that stands or sits still         |
| `sway`       | Rotation                     | A tree, a hanging lamp, a boat at the quay                   |
| `float`      | Location, rotation           | A thing adrift in water or in space                          |
| `flicker`    | Light energy                 | A flame, a bad tube: a share of the light's present strength |

At strength 1 `handheld` wanders by about half a centimetre and a quarter of a degree, `rumble` by 2
mm, `earthquake` by 2 cm and half a degree with jolts of 5 cm, `alive` turns the head by one or two
degrees, `sway` by four. On channels named in `channels` that a preset does not know (a lens, a
scale, a face control) it is a share of their value.

A shake never changes keys: it is a NOISE modifier with a range on the channel's curve, the same at
every playback for the same `seed`. Shaking the same range again replaces it. On channels that
strips play it becomes a clip of its own on a track named `Shake <preset>`, which adds to them.

## Clips

An action holds channels as an object's curves are, or, from bakes and motion capture, one value a
frame. It has a range (`frame_start` to `frame_end`), a note whether its end leads back into its
start (`loop`), the rig it was made for (`humanoid`, `quadruped`, another rig's name, or none), tags
and a description. Any number of objects may play it at any time, speed and strength.

| Operator             | Main parameters                                                           | What it does                                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `action.create_from` | `object`, `from`, `to`, `name`, `channels`, `bake`, `loop`, `tags`        | Makes a clip of what an object does in a range. The clip starts at frame 1. `bake` samples what the object shows, strips and drivers included, instead of taking its own keys |
| `action.add`         | `name`, `channels` (`bone`, `path`, `index`, `keys` or `samples`), `loop` | Makes a clip from numbers. A key's `value` may be a whole vector                                                                                                              |
| `action.update`      | `action`, `name`, `channels`, `remove_channels`, `from`, `to`, `loop` …   | Changes a clip; every object playing it changes with it                                                                                                                       |
| `action.duplicate`   | `action`, `name`, `mirror`, `reverse`, `scale`, `channels`                | A copy, also mirrored, backwards, faster or slower, or of some channels only                                                                                                  |
| `action.remove`      | `actions`, `remove_strips`                                                | Removes clips; one that strips play only with `remove_strips`                                                                                                                 |
| `action.list`        | `tag`, `rig`, `search`                                                    | The clips, with length, tags and who plays them                                                                                                                               |
| `action.describe`    | `action`, `keys`                                                          | One clip: its channels and their ranges, its length, how well its seam closes                                                                                                 |

On an armature a clip takes the **pose only** unless `channels` says otherwise. Where a character
stands and faces is the object's own location and heading, and stays in its keys: a walk's feet are
planted by both together, so two walks mixed as strips would slide.

## The motion library

Ready clips of acting. A clip says what the body does, not which joint turns how far: where the hips
go, what the feet stand on, what the hands touch, how back and head follow. `action.apply` solves it
for the body the figure has, so the same `sit_down` fits a tall man, a child, a heavy figure and the
desk's mannequins, and a hand laid on the chin arrives at the chin.

| Operator         | What it does                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `action.library` | Lists the clips: what each shows, seconds and frames, how it begins and ends, verbs, tags, and the frames at which it is heard |
| `action.apply`   | Has a person or an animal on four legs act a clip from a frame on                                                              |

`action.library` takes `who` (`person` or `animal`), `search` (words that must all be found), `verb`
(a verb of a script in any form, `sat down`, `begs`; the best clip first) and `group`.

| Group      | Clips for people (in brackets: how the figure must be when it begins, if not standing)                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idle`     | `idle`, `idle_shift`, `look_around`, `sit_idle` (sit), `kneel_idle` (kneel), `sleep` (lie), `float_idle`                                                                                       |
| `talk`     | `talk`, `talk_excited`, `talk_firm`, `listen`, `whisper`, `phone`                                                                                                                              |
| `gesture`  | `wave`, `point`, `nod`, `shake_head`, `shrug`, `think`, `open_hands`, `clap`, `bow`, `beckon`, `halt`                                                                                          |
| `feeling`  | `laugh`, `cry`, `scared`, `cheer`, `plead`, `wonder`, `stop_shy`, `raise_head`, `facepalm`, `stretch`, `shiver`, `stomp`                                                                       |
| `reaction` | `startle`, `jump_up` (sit), `hear_turn`, `fall`                                                                                                                                                |
| `stance`   | `sit_down`, `stand_up` (sit), `kneel`, `rise` (kneel), `lie_down`, `wake_up` (lie), `stand_from_ground` (ground, after `fall`)                                                                 |
| `action`   | `pick_up`, `put_down`, `hug`, `push`, `pull`, `read`, `eat`, `stir_pot`, `drink`, `type` (sit), `tap_glass`, `shake_lever`, `lift_lamp`, `signal_lamp`, `turn_wheel`, `throw`, `catch`, `kick` |
| `move`     | `sneak`, `run_stop`, `jump`, `climb`                                                                                                                                                           |
| `dance`    | `dance`, `dance_twist`                                                                                                                                                                         |

Clips for animals on four legs; all of them fit every one of the desk, from the cat and the small
dog to cow, deer, bear and horse: `stand_idle`, `graze`, `sniff`, `wag`, `shake_dry`, `sit`,
`scratch` (sit), `lie`, `sleep` (lie), `get_up` (lie), `hop_up`, `play_bow`, `paw_ground`, `call`
(barks, neighs), `look_up`, `rear`.

| Parameter of `action.apply` | Default          | Meaning                                                                                                                                                                                                                           |
| --------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `actor`                     |                  | A mannequin of the desk, a film character, or an animal                                                                                                                                                                           |
| `clip`                      |                  | Id of the clip. An unknown one is refused with the clips that come near                                                                                                                                                           |
| `frame`                     | current          | Where it begins                                                                                                                                                                                                                   |
| `speed`                     | 1                | 2: twice as fast                                                                                                                                                                                                                  |
| `repeat`, `until`           | once             | Loops: rounds, or the frame they go on to                                                                                                                                                                                         |
| `hold`                      | 0                | Frames to stay longer at the clip's height, breathing on: `point`, `think`, `hug`, `lift_lamp`, `signal_lamp`, `plead`, `wonder`, `open_hands`, `raise_head`, `bow`, `halt`, `facepalm`, `whisper`; animals `play_bow`, `look_up` |
| `layer`                     | `auto`           | `upper`: back, head and arms over what the legs do; `lower`: hips and legs under what the arms do; `full`; `auto`: `upper` for a gesture when the figure walks or sits, else `full`                                               |
| `mirror`                    | false            | Left and right exchanged                                                                                                                                                                                                          |
| `blend_in`, `blend_out`     | a quarter second | Frames from the pose there is into the clip and back. A foot that has to go elsewhere is lifted, not dragged                                                                                                                      |
| `as`                        | `keys`           | `keys` on the figure, or a `strip` on its tracks (people only)                                                                                                                                                                    |
| `strength`                  | 1                | Size of what back, head and hips do                                                                                                                                                                                               |
| `face`                      | true             | The face acts too, on characters that have one                                                                                                                                                                                    |
| `seat`                      | knee height      | Height of the seat in metres, for clips that sit                                                                                                                                                                                  |
| `travel`                    | the clip's       | Metres to go, for `run_stop`, `sneak`, `push`, `jump` and `startle`                                                                                                                                                               |

- A gesture gives the figure back to what it did before. Clips of the group `stance` stay in the
  pose they end in, and so do `plead`, `fall`, `pick_up`, `put_down`, `catch`, `hear_turn` and
  `raise_head`; the next clip blends from there. The face goes back with the last round of a loop.
- Hands that lie on the head (`phone`, `facepalm`, `think`, `whisper`) stay there when a look is
  added: the eyes turn, the head waits for the hand.
- A clip that goes somewhere carries the figure: its location gets keys, and `stands_at` tells where
  it ends. `sit_down` moves it back onto the seat.
- `hits` are the frames at which something is heard: a clap, a landing, a knock on the glass.
- For parts of the program: `clipsForVerb('begged')` gives the clips for a word of a script, and
  each clip is plain data in `packages/core/src/clips/library`.

### Example: a scene of two

| Step                        | Call                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| Lena sits down and waits    | `action.apply {actor: "Lena", clip: "sit_down", frame: 1}`, then `sit_idle` from 54, `until: 140` |
| Tom knocks on the glass     | `action.apply {actor: "Tom", clip: "tap_glass", frame: 100}`; its `hits` place the sound          |
| She starts up               | `action.apply {actor: "Lena", clip: "jump_up", frame: 140}`                                       |
| He waves while he walks off | `desk.actor_move`, then `action.apply {actor: "Tom", clip: "wave"}`: only the upper body          |

## Walks and stances

How somebody goes and stands tells who they are and how they feel. A manner is a **style**, or a mix
of up to three (`["old", "sad"]`), with an amount: 0.5 is a hint, 1 is plain to see, 1.5 overdone.

| Style    | What one sees                                                                            |
| -------- | ---------------------------------------------------------------------------------------- |
| `old`    | Short steps on bent knees, the back round, the head forward, feet wide and hardly lifted |
| `child`  | Quick and springy, arms flying out, the head bobbing along                               |
| `tired`  | Drags along: the weight falls onto each leg, arms dangle, the head hangs forward         |
| `sad`    | Slow, folded in on itself: face to the ground, arms that hardly swing                    |
| `proud`  | Chest out, chin up, long unhurried steps                                                 |
| `angry`  | Hard long steps, the head down between raised shoulders, bent arms that punch            |
| `happy`  | A spring in every step, chin up, loose swinging arms                                     |
| `sneaky` | High careful steps on the toes with bent knees, hands held before the chest              |
| `limp`   | The right leg hurts: quickly off it, the body dipping over it                            |
| `drunk`  | Goes in waves: feet anywhere, the body swaying after them, arms out for balance          |
| `heavy`  | Rolls from one wide-set foot to the other, leaning back against the weight in front      |
| `march`  | In step: knees up, straight arms, back and head like a post                              |
| `skip`   | A hop on every step: one knee up, the body off the ground                                |
| `light`  | One foot before the other on the balls of the feet, narrow and upright like a dancer     |
| `cold`   | Small quick steps, arms wrapped round the body, chin in the collar                       |
| `afraid` | Small steps ready to run back, drawn back and down, hands up before the chest            |

It comes from three places, each over the one before:

1. **Habit.** A film character has one (`habit` of its [spec](film-characters.md#habit)): an elder
   walks like an old man and a child like a child in every scene, without a word about it.
2. **Mood and stance.** What [`character.stance`](#stances) or a scene that is
   [acted](film-editing.md#acting-the-script) gives them from a frame on.
3. **The walk itself.** `style` and `style_amount` of `desk.actor_move` and `anim.drive`.
   `style_amount: 0` is the plain walk, without the habit too.

Without a speed the style says how fast they go: an old man takes twice as long for the same way as
an angry one. With `speed_mps` or `frame_end` the steps fit that. Feet stand where they are put with
every style, on slopes, round bends, setting off and stopping. Two people with the same style do not
step alike: what is uneven comes from the name. Running takes the styles too; `skip` is a walk.
Mannequins of the desk have no habit and walk plainly unless a style is given. Animals have none.

```json
{
  "op": "desk.actor_move",
  "params": {
    "actor": "Grandpa",
    "points": [[0, -6, 0]],
    "frame_start": 1,
    "style": "sad",
    "style_amount": 0.8
  }
}
```

**A clip as a gait.** `gait` of both operators also takes the name of a clip or of a figure here
that walks: a walk recorded with `mocap.import`, say. One round of it, from a landing of the left
foot to the next, is read as the numbers of a gait, and the steps are laid along the path: longer or
shorter by the speed, round bends and uphill, whoever goes. The body goes as in the clip; fingers do
not. A take of a walk on a treadmill will do. What takes no steps ahead is refused, and a `style`
beside it.

```json
{
  "op": "desk.actor_move",
  "params": { "actor": "Mira", "points": [[2, -4, 0]], "frame_start": 1, "gait": "take 7" }
}
```

### Feet on stairs and hills

In a film every step is set on what the set has there: `desk.actor_move`, `film.perform` and
whatever walks somebody up to a thing, a door or a partner look it up. On the desk, and in a film
without sets, a walk goes over the line it was given.

| On                  | What happens                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stairs, up and down | A foot on every tread, all of the sole on it, in its middle where there is room. Treads shorter than a shoe carry the ball, the heel hangs over         |
| A kerb, one step    | The foot comes down before it or on it, never half on the edge, and is lifted over it                                                                   |
| A hill              | The sole lies on the slope, as far as an ankle bends: 20 degrees up, 30 down. Steeper than that the toes or the heel carry                              |
| Cobbles, planks     | The sole lies on the stones, not in the gaps                                                                                                            |
| The body            | Goes as high as both feet on average, the one in the air on its way from one to the other, and as much lower as the leg behind needs to reach its place |

- On stairs a step is one tread, so the way takes longer than over level ground; `film.perform`
  reckons with that. Where `frame_end` or the script leaves too little time for it, they take two
  treads at a time.
- Who stands still on a slope or with one foot higher than the other has the soles on it too, after
  a walk and while `film.perform` has them wait. Put there by hand, `anim.ground` does it.
- The points of `desk.actor_move` keep their heights: give those of the ground, at least where a
  stair begins and ends. What is more than a step (0.32 m) above the line is not looked for.
- Animals set their paws and hooves at the height that is there. They climb no stairs tread by
  tread.
- Ladders are not climbed rung by rung: use `anim.pin` for hands and feet.

### Stances

`character.stance` is how somebody stands and sits from a frame on: the same styles without steps,
in shoulders, back, head, hanging arms and knees; on a chair they slump, sit upright or on its edge.

| Parameter   | Default  | Meaning                                                                                           |
| ----------- | -------- | ------------------------------------------------------------------------------------------------- |
| `character` |          | Who, a film character or a mannequin                                                              |
| `mood`      |          | A feeling in the words of `character.expression`: `sad`, `proud`, `fear` …; some stay in the face |
| `style`     |          | Instead of a mood: a style, or up to three                                                        |
| `amount`    | 1        | 0: a plain stance, without the habit                                                              |
| `frame`     | current  | Frame it begins at                                                                                |
| `blend`     | a second | Frames it takes to come in                                                                        |
| `until`     | it stays | Frame from which they stand by their habit again                                                  |

- It lies under what they do: gestures, looks, breathing and speech that are there stay, and what is
  applied later goes over it. Hands that have hold of something stay where they are.
- Walks that are there keep the manner they were made in; the answer names them (`walks`). Give
  `desk.actor_move` the style and make them again. A walk made later ends in the stance that holds
  by then, so nobody straightens up where it stops.
- The feet stay where they are; the knees give (`knees_give_cm`).
- Waiting has the manner too: an old man shifts his weight seldom and slowly, a child cannot stand
  still, somebody cold does not rest. Two side by side do not sway together.

For parts of the program: `habitOf(meta)`, `walkMix(meta, style, amount)`,
`gaitNamed(doc, actor, gait)`, `setStance`, `stancesOf` and `postureNumbers`; each style is plain
data in `desk/characters/gait-styles.ts`, as factors on and additions to the numbers of the plain
walk.

## Strokes on words

What hands do with what is said. A stroke is data (`packages/core/src/clips/speech/strokes.ts`):
where the hand gets ready, where it is on the word, how it stays and goes back, and what head, chest
and shoulders do along with it. Places are by the body's own measure, so that a child and a giant do
the same. `film.perform` chooses them ([hands that speak](film-editing.md#acting-the-script)); these
are their names.

| One hand       | What is seen                                                                           |
| -------------- | -------------------------------------------------------------------------------------- |
| `open_palm`    | Opens one hand to the other and lays the word on it.                                   |
| `weigh`        | One hand, palm up, weighs something: up, and down on the word.                         |
| `count`        | Holds up as many fingers as it is.                                                     |
| `pinch`        | Thumb and forefinger take one small thing out of the air.                              |
| `push_away`    | The flat hand keeps something off.                                                     |
| `wave_off`     | The back of the hand throws it aside.                                                  |
| `point_at`     | The forefinger shows who or what is meant.                                             |
| `palm_at`      | The open hand shows who or what is meant.                                              |
| `here`         | Shows the place, or the moment, right before them.                                     |
| `there`        | The arm goes out to the side: away, over there, for a long time.                       |
| `self`         | The hand goes to the heart: me, I mean it.                                             |
| `to_mouth`     | The fingers go to the lips.                                                            |
| `to_chin`      | Thinks with the fingers at the chin.                                                   |
| `to_neck`      | Rubs the back of the neck: ill at ease, or tired.                                      |
| `through_hair` | The hand goes over the head from the forehead back.                                    |
| `forehead`     | The fingers go to the temple or the forehead: I should have known.                     |
| `flat_down`    | The flat hand comes down on the word: on the table when there is one, else on the air. |
| `chop`         | The edge of the hand cuts the word out.                                                |
| `fist_beat`    | The fist beats the word.                                                               |
| `finger_beat`  | The hand hardly leaves its place: the fingers lift and fall with the word.             |
| `adjust`       | Pulls the clothes straight that were straight.                                         |

| Both hands      | What is seen                                                 |
| --------------- | ------------------------------------------------------------ |
| `palms_up`      | Both hands open: what else, tell me.                         |
| `shrug`         | Shoulders and palms go up a little and fall: I do not know.  |
| `spread_wide`   | Both arms open wide: all of it, everybody, the whole of it.  |
| `fist_palm`     | The fist falls into the other hand.                          |
| `push_both`     | Both flat hands stop it.                                     |
| `arms_crossed`  | Folds the arms and keeps them so.                            |
| `hands_on_hips` | Plants both hands on the hips.                               |
| `hands_behind`  | Puts both hands behind the back.                             |
| `clasp`         | One hand lies in the other before the body, or on the table. |
| `wring`         | The hands work on each other.                                |
| `hold_on`       | Both hands take hold of the edge before them.                |
| `rub_arm`       | One hand holds and rubs the other arm.                       |

| Head and chest | What is seen                                                |
| -------------- | ----------------------------------------------------------- |
| `nod`          | One short nod.                                              |
| `nod_slow`     | The head goes down slowly, stays, and comes up: understood. |
| `head_beat`    | The head goes along with the word, no more.                 |
| `shake`        | The head goes from side to side: no.                        |
| `tilt`         | The head leans to one side and stays there.                 |
| `chin_up`      | The chin goes up: I heard that.                             |
| `look_off`     | The face goes down and aside for a moment.                  |
| `lean_in`      | The trunk goes forward to the other, and the chin with it.  |
| `lean_back`    | The trunk goes back from the other.                         |
| `breath`       | Breathes in before they answer: chest and shoulders rise.   |
| `shift`        | The trunk goes over to the other side.                      |

- The strokes of a line become one clip (`speechClip`) over what the body does: a hand with nothing
  to do lies where it lay, and one that has two things to do goes from one to the other.
- `strokeInWords('slams the table')` finds the stroke that words mean.
- **Limits:** hands know the table before them, their own trunk and head, and keep away from whoever
  stands close. They do not know single things on the table once they move, nor a railing. A stroke
  by who walks is smaller, not in step. Hips and feet stay as the pose under it has them.

## Hands that reach

`anim.reach` brings a hand to a thing, a point or somebody while the figure goes on with what it
does; `reach` of `action.apply` does the same for the hands of a clip while they have hold of
something (`contacts` in `action.library`). A hand that takes hold of a lantern, a bucket or a bag
goes to its handle.

| Parameter             | Default        | Meaning                                                                                                                            |
| --------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `object`              |                | The thing. The hand goes along when it moves                                                                                       |
| `who`, `part`, `side` |                | Somebody instead of a thing, and where the hand goes on them (the nearer shoulder)                                                 |
| `point`               |                | A place in the world, or with `object` in the object's own space                                                                   |
| `at`                  | `near`         | Part of the thing as the actor sees it. `near`: where the hand comes to; levers and handles near their free end                    |
| `lean`                | 1              | How far back and knees help an arm that is too short. 0: only the arm                                                              |
| `go_there`            | false          | Walk first to where it is easily in reach                                                                                          |
| `hand`                | `auto`         | The hand on the side of the thing, `left`, `right`, `both`. In a clip: which of its hands goes there                               |
| `frame`, `until`      | current        | `anim.reach`: the hand is there, and lets go (0.6 s later)                                                                         |
| `come`, `go`          | by distance    | `anim.reach`: frames for the way there and back                                                                                    |
| `touch`               | `auto`         | `anim.reach`: grips what a hand can close round, else lies flat on it; `palm`; `fingertips` presses or points                      |
| `shape`, `look`       | what fits, 0.7 | `anim.reach`: shape of the fingers; how far the head turns to the thing                                                            |
| `pin`                 | in films       | What rests there is pinned ([Contacts](#contacts)) and stays whatever is changed later                                             |
| `turn`                | 62             | `action.apply`, `turn_wheel`: degrees the wheel goes over to each side. A wheel with keys of its own takes the hands along instead |

The answer has, for each hand, how many metres were missing. When something was, `stand_at` and
`stand_facing_deg` say where to stand; `go_there: true` goes there by itself.

### Two people

`action.together {who: [first, second], what, frame}` has two people do something with each other.
The first walks up, the second turns to them, both stop at the distance their bodies ask for, and
each hand goes to where the other really is.

| `what`         | What happens                                                                            |
| -------------- | --------------------------------------------------------------------------------------- |
| `hug`          | Arms round each other. A grown-up kneels down to a child (`kneel`: `auto`, `yes`, `no`) |
| `shoulder`     | The first lays a hand on the other's shoulder                                           |
| `arm_around`   | The first stands beside the other and lays an arm round them                            |
| `hand_in_hand` | Side by side. The hands stay joined while both walk side by side                        |
| `handshake`    | They shake hands                                                                        |
| `high_five`    | The hands meet at a height both reach                                                   |
| `give`         | The `object` the first one holds goes into the other's hand                             |

`approach: "none"` leaves both where they are, `until` says how long they hold. The answer tells
where both stand, its `pins` (hands that rest on the other are pinned to them, by default in films),
`touch_start` and `touch_end` (for sounds and looks), and what a hand was short.

### Contacts

What a reach writes is right for the movement there is. Move the hips by 4 cm afterwards and the
palms swim 4 cm over the table. A **pin** is a contact that lasts: for so many frames this hand is
on that place, whatever keys, clips and polish do to the body. It is solved after them at every
frame, in every picture and every export.

`anim.pin {actor, parts, from, until}` holds parts where they are at `from`:

| Parameter             | Default         | Meaning                                                                                                          |
| --------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------- |
| `parts`               |                 | `hand.L`, `hand.R`, `foot.L`, `foot.R`, `elbow.L`, `elbow.R`, `knee.L`, `knee.R`, `hips`; several at once        |
| `object`              | the world       | The thing it is held to. The part goes along when that moves: a table that is pushed, a broom, a boat            |
| `who`, `bone`         |                 | Somebody instead of a thing, and where on them (`chest`)                                                         |
| `from`, `until`       | now, shot's end | The frames in which it is there                                                                                  |
| `ease_in`, `ease_out` | 5               | Frames to get there before `from`, and to leave after `until`                                                    |
| `at`, `point`         | `from`          | Another frame to take the place from, or the place itself: in the world, with `object` in the object's own space |
| `turn`                | `keep`          | `keep` turned as it is, `flat` palm down or sole level, `free` held at a point only: a foot that rolls           |
| `give`                | 1               | How far hips and back come along when the limb is too short. 0: only the limb                                    |
| `shape`               |                 | Fingers meanwhile, such as `grip`                                                                                |

- A limb is never stretched. Hips and back give way by up to about a third of a limb; what is still
  missing is in the answer (`misses_m`, `misses_frames`), and `film.check {motion: true}` finds it
  ([`pin_missed`](film-editing.md#checks)). Feet that are not pinned stay while the hips give way.
- A part is at one place at a time: a new pin ends an older one of the same part where it begins.
- Nothing can hang on itself. A hand cannot be pinned to the lantern it carries, nor two hands to
  each other: pin the one who follows to the one who leads. Such a pin is refused with the way
  round.
- **A thing in both hands**: `desk.actor_hold` gives it to one hand, and `both_hands: true` pins the
  other one to it. For a certain place on it use `anim.reach {hand, object, point, pin: true}` once
  it is held. The thing follows the first hand, the second follows the thing.
- **Written by themselves** in the project of a film, with `pin` elsewhere: by `anim.reach`,
  `action.apply` with `reach`, `action.together` and `film.perform` for hands that rest on what they
  touch (a hand that pats, claps or slides is left alone), by `anim.ground` and `mocap.retarget` for
  the feet that stand. `action.apply {pin: true}` holds seat and feet where a clip ends, until the
  shot does. Clips written as strips get none unless asked: a strip that is moved would leave them
  behind.
- `anim.pin_list` shows them and how far each stays short, `anim.pin_update` changes when they hold,
  where and on what, `anim.pin_remove` takes them out. They are chosen by name (`hand.L@30`), part
  or frame.

What becomes of a pin when something else changes:

| Change                                                     | The pin                                                                        |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| The thing is moved, keyed, pushed by a dolly, renamed      | Goes along with it                                                             |
| `set.update`                                               | Stays: things keep their identity. Of a thing that goes, see the next line     |
| The thing is removed                                       | Holds nothing any more; `film.check` says `pin_lost`                           |
| `film.shot_time`, `film.trim`, other changes of scene time | Moves with the keys; what lies in frames that are cut goes                     |
| A walk (`desk.actor_move`), a turn (`desk.actor_face`)     | Feet, knees, hips and hands on what does not come along let go as it begins    |
| The hand takes the thing (`desk.actor_hold`)               | Ends there: the thing is in the hand now                                       |
| `film.perform` does the scene anew                         | Pins in the scene's frames are made anew                                       |
| The figure is duplicated, or taken into another project    | Comes along when it holds on to the figure itself or the world of that project |
| `nla.bake`, `action.create_from {bake: true}`, glTF export | Baked: the clip has the limbs where the pin had them                           |

### Doors

`action.door {actor, door, frame}` has somebody walk to a door, lay the hand on it beside its free
edge, take it along as far as the arm goes and let it swing on. The door is any object that hangs on
its own Z axis: the prop `door_leaf`, the `Tower Door` of a coast, a gate with its origin at the
hinge. `to: "closed"` closes it, `swing: "pull"` opens it towards the actor, who stands aside,
`angle` (80°), `hand`, `seconds` (1.7) and `go_there` (true) do what they say. `behind_it` in the
answer is a place on the other side to walk on to with `desk.actor_move`.

## Poses

The pose library has two shelves: poses a figure of the film knows by itself (bodies: `stand`,
`sit`, `kneel`, `wave` …; hands: `fist`, `point`, `thumbs_up` …), and poses saved in the project. A
saved pose is a clip of one frame with the tag `pose`, so the Pose panel of the browser shows the
same ones, and `action.remove` takes one out again.

| Operator             | Main parameters                                                                                                           | What it does                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `pose.library`       | `object`, `search`                                                                                                        | Lists the saved poses, and with `object` those the figure knows by itself     |
| `pose.library_save`  | `object`, `name`, `frame`, `part` or `bones`, `tags`, `description`, `replace`                                            | Keeps the pose the figure shows. Where it stands and its heading are left out |
| `pose.library_apply` | `object`, `pose`, `frame`, `amount` (1), `mirror`, `part` or `bones`, `blend_frames` (6), `hold_frames` (0), `clip_frame` | Keys a pose: a saved one, one the figure knows, or a frame of any clip        |

- `part` is `all`, `upper`, `lower`, `head`, `arms`, `left_arm`, `right_arm`, `hands`, `left_hand`
  or `right_hand`. It is known by the names of the bones; a skeleton with other names takes `bones`.
- `amount` 0.5 goes halfway from the pose there is, 1.5 exaggerates.
- On a figure of another size, distances (how far the hips come down) go by the size.
- The keys of the chosen bones between the start of `blend_frames` and the end of `hold_frames` are
  replaced; the keys after go on from the pose.
- Chains that hang (`follow`: hair, coat, tail) are not saved, unless `bones` names them.

A boy sits on the ground and lifts a thumb:
`pose.library_apply {object: "Jun", pose: "sit_ground", frame: 20, blend_frames: 14}`, then
`{object: "Jun", pose: "thumbs_up", part: "right_hand", frame: 40}` and
`{object: "Jun", pose: "wave", part: "right_arm", frame: 40}`.

## Motion capture

A recording becomes a clip with `mocap.import`, and a figure does it with `mocap.retarget`. The clip
keeps the skeleton it was recorded on, so it fits no figure of the film directly: `nla.strip_add`
says so.

### Reading a file

`mocap.import {data, name}` takes a BVH file as text or an FBX file in base64, of which it takes the
motion alone, whatever else is in it. Over MCP, `media_import` brings a file in by its address, in
base64 or as text (kind `motion`); in the browser it is dropped on the window (an FBX file that
holds a figure too comes in whole, see [Rigs from elsewhere](#rigs-from-elsewhere)).

| Parameter      | Default              | Meaning                                                                           |
| -------------- | -------------------- | --------------------------------------------------------------------------------- |
| `data`         |                      | The text of a BVH file, or an FBX file in base64, at most 64 MB                   |
| `take`         | the first that moves | FBX files with several takes: a name, or a number from 1. `file.takes` lists them |
| `name`         | `Take`               | Name of the clip                                                                  |
| `start`, `end` | the whole            | Seconds of the take that are wanted                                               |
| `person`       | 1                    | Which one, in a file with several                                                 |
| `height_m`     | the file's           | Height of the person. Where the file's own can be none in any usual unit, 1.75    |
| `up`           | seen from it         | `Y` or `Z` (FBX files say it themselves)                                          |
| `rest`         | what stands up       | The pose turns are measured from: the `SKELETON`'s, or the `FIRST_FRAME`          |
| `armature`     | false                | Also add the skeleton as an armature that plays the take                          |

The take stands upright, faces −Y, is in metres and has the frame rate of the project. A first frame
that only shows the skeleton with its arms out is left out. The answer lists which bone was
recognised as what, fingers too; names of the usual programs are known: Mixamo and MotionBuilder
(`mixamorig:LeftUpLeg`, `LeftUpLeg`), 3ds Max Biped (`Bip01 L Thigh`, `Bip01 L Finger0`), Character
Creator (`CC_Base_L_Thigh`), Unreal (`thigh_l`), and `LeftHip`, `J_Bip_L_UpperLeg`, `lThigh`,
`thigh.L`. The name of the performer before them (`Skeleton 001_LeftUpLeg`) does not matter.

### Putting it on a figure

| Parameter               | Default           | Meaning                                                                                   |
| ----------------------- | ----------------- | ----------------------------------------------------------------------------------------- |
| `source`                |                   | A clip, an armature or actor of the scene, or a clip of the motion library                |
| `actor`                 |                   | An actor, a character, or any armature with a human skeleton                              |
| `frame`                 | current           | Where it begins                                                                           |
| `from`, `to`            | the whole         | The part wanted: frames of the clip, or of the scene for an armature                      |
| `layer`                 | `full`            | `upper`: back, head and arms over what hips and legs do                                   |
| `mirror`                | false             | Left and right exchanged                                                                  |
| `speed`                 | 1                 | 2: twice as fast                                                                          |
| `in_place`              | false             | Stay on the spot                                                                          |
| `loop`                  | false             | Repeat the stretch that repeats best, or `from` … `to` when both are given, made seamless |
| `repeat`, `until`       | 2 rounds          | Loops: rounds (a strip: 1), or the frame they go on to                                    |
| `as`                    | `keys`            | `keys`: few, to be edited; `strip`: a clip on the figure's tracks                         |
| `smooth`                | 0                 | Frames on both sides over which trembling is evened out; 1 to 3 for a shaky recording     |
| `hold_feet`             | true              | Standing feet are held still and set on the ground                                        |
| `blend_in`, `blend_out` | quarter second, 0 | Frames from the pose before, and back                                                     |
| `source_map`, `map`     |                   | Which bone is which, for names that are not recognised: `{"thigh.L": "Bone_07"}`          |

- Every limb points where the recorded one points, whatever the rest pose and the lengths of the
  bones. The way goes by the ratio of the legs, so a child takes smaller steps in the same time.
- The motion begins where the figure stands, the way it faces. `stands_at` tells where it ends,
  `steps` at which frames a foot comes down (for the sound of steps), `feet` how far feet slid or
  sank in the source before they were held.
- Hands stay out of the head, trunk and thighs of the figure when it is thicker than the recorded
  person.
- `no_motion_for` names what the source did not move, mostly the fingers: `pose.library_apply` with
  a shape of the hand closes them. The face acts by its own operators.
- Library clips go onto imported skeletons as well: `source: "wave"`, `actor` the armature. `"walk"`
  and `"run"` go straight ahead.

### Example: a recorded walk

| Step                              | Call                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| Bring the file in                 | `media_import {url, kind: "motion", name: "Walk 3"}`                                              |
| Mara walks it on, until frame 200 | `mocap.retarget {source: "Walk 3", actor: "Mara", frame: 1, loop: true, until: 200, smooth: 1}`   |
| She waves on the way              | `action.apply {actor: "Mara", clip: "wave", frame: 60, layer: "upper"}`                           |
| Her son does the same, mirrored   | `mocap.retarget {source: "Walk 3", actor: "Pim", frame: 9, loop: true, until: 200, mirror: true}` |

### Rigs from elsewhere

`import_scene.gltf` and the MCP tool `import_model` bring in a glTF file with its skeletons when
`rigs` is true. Without it a skinned mesh stands still as it is stored.

- Skins that share joints become one armature in the world, in metres; the meshes get vertex groups
  and an Armature modifier, and what hangs on a joint hangs on its bone.
- Each animation that moves the skeleton is a clip of the project. The first one plays; put another
  one on with `nla.strip_add`. The answer has `armatures` and `clips`.
- A figure with a human skeleton can then do what the film's own can:
  `mocap.retarget {source: "wave", actor: "Robot"}`, and Mara can do its clip:
  `{source: "Run", actor: "Mara"}`.
- Bones turn about their own length and rest as their joints are bound; between keys that are far
  apart turns get keys in between. Curved keys (`CUBICSPLINE`) are joined by straight lines.
- A skeleton that is called no more than `Armature`, `Character` or `mixamorig:Hips` in its file
  gets the name of the file when it is the only one there.
- It is no actor of the desk yet: `action.apply`, `anim.reach` and the face operators know it once
  `character.from_model` has made a character of it
  ([Characters from other programs](film-characters.md#characters-from-other-programs)).

FBX files (`import_scene.fbx`, `import_model`, a drop on the window) always bring their skeletons,
without being asked: Mixamo, MotionBuilder, Maya, 3ds Max, Blender and game engines write them.

- Read are versions 6.1 to 7.7, binary and text. Everything comes in metres and Z up, whatever unit
  and axes the file has; no object keeps a turn or a scale of its own for it.
- Bones keep their names and rest as the mesh was bound to them; the pose the file stands in is
  their pose. Blend shapes become shape keys, a shape in between one of its own (`Smile 50%`,
  `Smile`).
- Every take is a clip, its layers put together: bones, blend shapes, objects, focal lengths, and
  what is seen. The first take plays; objects without a skeleton get it as keyframes. It is sampled
  at the frame rate of the project and thinned to keys between straight lines, within a fifth of a
  millimetre and a twentieth of a degree or so.
- Materials come with colours, roughness, metal, glow, transparency, normal maps and their pictures,
  from inside the file or beside it: `import_model {url, files: {"skin.png": "https://…"}}`, or
  dropped together with the file. PNG, JPEG, WebP and TGA pictures are shown.
- A file with a skeleton and no mesh, as animation libraries give them, becomes a clip when it is
  dropped on the window. `mocap.import` takes the motion of any other.

### Example: a dancer from a library

| Step                    | Call                                                        |
| ----------------------- | ----------------------------------------------------------- |
| The dancer herself      | `import_model {url: "https://…/samba.fbx"}`                 |
| Only her dance          | `media_import {url: "https://…/samba.fbx", name: "Samba"}`  |
| Mara dances it          | `mocap.retarget {source: "Samba", actor: "Mara", frame: 1}` |
| A second take of a file | `mocap.import {data, take: "Turn", name: "Turn"}`           |

### Limits of FBX files

- Writing FBX, NURBS surfaces and patches, constraints of other programs and point caches in files
  of their own are not there; the import says what it left out. Such curved surfaces come as
  empties.
- A bone holds no shear: where a stretched bone has turned children and does not hand its stretch on
  (segment scale compensation), the children are near, not exact.
- Skins that mix linear and dual quaternion weights bend as linear ones. Only the first UV map
  comes; colours of corners are averaged at the vertex; bump height maps and glossiness pictures are
  left out, with a warning; keys on materials too.
- PSD, TIFF and DDS pictures are not shown: give the PNG made of one under the name the file has for
  it (`files: {"skin.psd": …}`).

### Limits of motion capture

- Of files, BVH and FBX are read; C3D, TRC and AMC are not.
- On the desk the ground is taken as flat, at the height the figure stands on. In a film held feet
  are set on what the set has there, [as in a walk](#feet-on-stairs-and-hills), and the hips go
  along: a walk recorded on a floor goes up a stair or a hill. Its steps stay as long as they were
  recorded, so they meet treads by chance, and with `as: "strip"` they stay as recorded.
- What the recorded person touched is not known. Bring the hand to the thing with `anim.reach`, or
  the seat to the figure. A child with a large head and short arms does not get a hand in front of
  its eyes.
- A clip holds 200,000 values: with 25 joints about 100 seconds at 24 frames. `start` and `end`
  bring in longer takes by parts.
- Animals are not recognised by themselves.

## Skeletons and weights by hand

What Edit Mode and Weight Paint do by hand, operators do in one step each: `armature.*` changes the
skeleton at rest, `object.vertex_group_*` says how much each bone moves each vertex of a skin.

### Bones

| Operator              | Main parameters                                                                       | What it does                                                                       |
| --------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `object.armature_add` | `preset: HUMAN`, `inside` or `height`, `arms: A`                                      | adds a skeleton: one bone, or a whole human one as tall as a mesh and in its place |
| `armature.bones_set`  | `bones: [{bone, name, head, tail, roll, align_roll, parent, connect, deform}]`, `add` | changes many bones at once; with `add` a whole skeleton in one call                |
| `armature.extrude`    | `bone`, `end`, `by` or `points`, `name`, `connect`, `mirror`                          | grows a bone, or a chain of them, out of an end; `mirror` makes the pair           |
| `armature.subdivide`  | `bones`, `cuts`, `weights`                                                            | divides bones into pieces and shares out their weights along the bone              |
| `armature.symmetrize` | `from: LEFT`, `bones`, `constraints`                                                  | makes the bones of the other side mirror images, with their constraints and limits |
| `armature.dissolve`   | `bones`, `weights`                                                                    | takes bones out without a gap; the bone before reaches on and takes the weights    |
| `armature.roll_set`   | `bones`, one of `roll`, `by`, `towards`, `like`                                       | turns bones about their own length, so that joints bend about the axis one expects |

- The head of a connected bone and the tail of its parent are one joint: it is given once and both
  move. When both are given and lie apart, the connection goes (`loosened`).
- A bone that is laid in another direction turns by the shortest way and does not twist.
- Keys, clips on tracks, drivers, constraints, chains that swing, weights and objects that hang on a
  bone follow its new name. Two bones may swap their names in one call.
- Keys turn a bone about its axes at rest. When those change, the answer warns with the names of the
  bones that have keys.
- A divided bone poses its skin as before: the first piece keeps name and keys, the others are at
  rest. IK chains that count their bones count on.
- Sides are read from names: `Arm.L`, `arm_l.001`, `LeftHand`, `L-foot`.
- Film characters are built from their description: `character.update` and `character.dress` make
  their skeletons anew, without what was changed here.

### Weights

| Operator                       | Main parameters                                                                                                                      | What it does                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `object.vertex_group_stroke`   | `bone` or `group`, `points: [{co, place or vertex, radius, strength}]`, `weight`, `radius`, `blend`, `normalize`, `locked`, `mirror` | paints with a brush: `MIX`, `ADD`, `SUBTRACT`, `SMOOTH`                            |
| `object.vertex_group_smooth`   | `groups`, `indices`, `factor`, `iterations`                                                                                          | evens weights out with their neighbours, all bones together                        |
| `object.vertex_group_mirror`   | `from: LEFT`, `reach`                                                                                                                | copies one side of a skin to the other; the two need not match vertex by vertex    |
| `object.vertex_group_limit`    | `limit`, `threshold`, `normalize`                                                                                                    | at most so many bones per vertex (4 for games and glTF)                            |
| `object.vertex_group_describe` | –                                                                                                                                    | each group with its vertices and mean, vertices held by no bone, sums that are off |

The brush works on the mesh as it is posed at the current frame: bend the elbow, then paint the
crease where it is seen. It reaches vertices within `radius` metres of its way that face it. The
other bones of a vertex share what is left, so that all add up to 1; `locked` ones keep theirs.

A shoulder that collapses, step by step:

```json
{ "op": "object.vertex_group_describe", "params": { "object": "Coat" } }
{ "op": "pose.bone_transform_set", "params": { "object": "Rig", "bone": "Arm.L", "rotation_euler": [0, 0, 1.2] } }
{ "op": "object.vertex_group_stroke", "params": { "object": "Coat", "bone": "Arm.L", "blend": "SMOOTH",
  "radius": 0.12, "points": [{ "place": [0.5, 0.6] }, { "place": [0.6, 0.5] }] } }
{ "op": "object.vertex_group_mirror", "params": { "object": "Coat", "from": "LEFT" } }
```

### For previews

Pure functions of `packages/core/src/armature` that a viewport calls while something is dragged:

| Function                                                                        | Gives                                                                            |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `boneJoints(bones)`                                                             | the joints to draw and pick, each with the ends of bones that lie in it          |
| `mapBoneEnds(bones, ends, map)`, `moveBoneEnds(bones, moves)`                   | the bones with ends moved, connected ones along                                  |
| `extrudeBone`, `subdivideBone`, `symmetrizeBones`, `dissolveBones`, `rollBones` | the bones as the operators then write them                                       |
| `weightCoverage(positions, normals, dabs, hardness, scale)`                     | how much a brush takes hold of each vertex                                       |
| `strokeWeights`, `smoothWeights`, `shareRest`                                   | the weights after it, and those of the other bones                               |
| `weightColours(weights, all)`, `skinColours(groups)`                            | colours per vertex: one bone from blue to red (grey: held by none), or all bones |

## Life

| Operator              | Main parameters                                                                                                                | What it does                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anim.jump`           | `actor`, `to`, `height` (0.35 m), `frame`, `turn`, `face`                                                                      | A person jumps to a point, also up onto something or down: gathers, flies as long as gravity asks for the height, lands in the knees                                  |
| `anim.ground`         | `actor`, `from`, `to`, `ground`, `hold`, `slide` (0.9 m/s), `ease` (4)                                                         | Finds where each foot stands, holds it there and lifts it out of the ground; the knee follows. In a film on the stairs, slopes and boxes of its set, without `ground` |
| `anim.follow_through` | `object`, `scenes`, `outdated`, `chains`, `bones`, `stiffness`, `damping`, `gravity`, `wind`, `limit`, `collide`, `from`, `to` | What hangs on a figure swings after it                                                                                                                                |
| `anim.overlap`        | `object`, `bones`, `delay` (2), `first`, `from`, `to`                                                                          | The keys of each bone of a list come a little after those of the bone before it                                                                                       |
| `anim.motion`         | `object`, `preset`, `frame`, `length`, `amount`, `times`, `squash`, `decay`, `axis`, `to`, `path`                              | A ready movement with weight for a prop                                                                                                                               |

### Follow-through

Hair, scarves, coats, capes, beards, ears and tails swing by themselves in a film: `film.perform`
writes it last, for everybody in a scene who has such chains (the program's characters and figures
from other programs alike). `anim.follow_through` does the same by hand.

Every bone of a chain has a damped spring at its tip that pulls it to where the pose has it. When
the figure starts, the chain stays behind; when it stops, the chain swings past and settles. Chains
slide off the body, off the ground under it, off the seat it sits on and off whoever stands close.
Where a scene begins, and wherever somebody jumps to another place, they begin settled. The result
is one sampled clip for each scene on the track `Follow-through`, on top of the others, which
`nla.track_update` mutes: who wants a stiff figure does that.

| Call                                                            | What swings                                                                                         |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `film.perform {swing}`                                          | Everybody who acts, in each scene; `swing: false` takes it out                                      |
| `anim.follow_through {scenes: ["3", "4"]}`                      | The same again, without acting anew; `object` names only some                                       |
| `anim.follow_through {outdated: true}`                          | Only what no longer fits the movement, each as it was asked for                                     |
| `anim.follow_through {object, from, to, stiffness, damping, …}` | One or more armatures between two frames, on your terms; the clips of scenes leave these frames out |

The answer names for each chain how far its tip goes from the pose (`tips`: `widest_deg`, `away_cm`,
`at_frame`) and the frames where it begins anew (`begins_anew_at`).

| Parameter   | Default                          | Meaning                                                                                                                                                                             |
| ----------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stiffness` | by the name                      | Swings a second: hair and tails 1.5, coat hems 2, ears 2.5, antennas 3                                                                                                              |
| `damping`   | by the name                      | 0.15 swings long, 0.5 heavy cloth, 1 does not swing                                                                                                                                 |
| `gravity`   | 0.5                              | How much a chain hangs down when the figure bends. Upright, it hangs as built                                                                                                       |
| `wind`      | `SCENE` with `scenes`, else none | World direction and strength, m/s, in gusts that run along the chain. `SCENE`: what blows there: `fx.wind`, else the wind of the set, else a light breeze outdoors; indoors nothing |
| `limit`     | 45                               | Most degrees a bone leaves its pose                                                                                                                                                 |
| `collide`   | true                             | Chains stay out of bodies, the ground and the seat (actors and characters)                                                                                                          |

Which bones are chains: the ones named in `bones` (from root to tip); or the custom property
`follow` of the armature object, a JSON list of `{"name", "bones": [], "stiffness", "damping"}`
(and, if wanted, `limit`: the most degrees the bones of this chain leave their pose, for stiff
cloth); or bones named for what they are (tail, ear, hair, pony, braid, cape, cloak, scarf, coat,
skirt, hem, belly, antenna, feather, strap, trunk). `chains` picks some of them by name.

**When the movement changes.** Each clip knows where the bones were that its chains hang on. When
they go elsewhere now, by a key, a clip, a hold, another timing of the shots or another wind, it is
out of date; a change that moves nothing is none. It also knows the chains themselves: another
haircut, or a coat of another cut, makes it out of date, but not what somebody is given to wear in
other scenes. Then

- `film.check` says `swing_outdated` with the call that mends it, and `swing_missing` of somebody
  who acts in a scene and swings in none;
- the browser makes the clip anew when nothing has been changed for a second. That is no step of its
  own for Undo: taking back the change to the movement makes it anew once more;
- an export makes it anew **for the film it writes only**, in its own copy of the project, and says
  so in its `warnings`. It never writes into the project: somebody may be working in it.

### Order of work

Each of these reads what is there when it runs, so what comes later in this table has to run again
after a change to what comes before it. `film.perform` does all of it in this order by itself.

| Step                  | Calls                                                                 | Made stale by                                                                          | How you see it                                                            |
| --------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 1. Timing             | `film.shot_time`, `film.trim`, `anim.keys_retime`, `nla.strip_update` | The script, spoken lines                                                               | `acting_outdated`, `places_outdated`                                      |
| 2. Walks, clips, keys | `film.perform`, `action.apply`, `pose.*`, `mocap.retarget`            | Timing that did not take the keys along (`film.shot_time` does)                        | `acting_outdated`                                                         |
| 3. Hands that reach   | `anim.reach`, `action.together`, `action.door`                        | Any change to the body's movement, or to the thing; not where a [pin](#contacts) holds | `acting_fault`, `hand_off_thing`, `pin_missed`                            |
| 4. Feet               | `anim.ground`                                                         | Any change to hips, legs or timing                                                     | `foot_slides`, `foot_sinks`, `foot_floats`                                |
| 5. What swings        | `anim.follow_through`                                                 | Any change to what the body does, to timing, to the wind                               | `swing_outdated`; mended by itself in the browser and in an exported film |

`film.check {motion: true}` watches the result frame by frame and finds what the last column names
for steps 3 to 5, and joints that snap, arms in bodies and people like statues besides
([Checks](film-editing.md#checks)). Ask for it once the step before is done: each finding holds the
call that mends it.

### Motion for props

| Preset     | Movement                                                    | `amount` (default)        | `times` |
| ---------- | ----------------------------------------------------------- | ------------------------- | ------- |
| `bounce`   | Bounces on the spot, each time lower (`decay` 0.55)         | metres high (1)           | 4       |
| `hop`      | Hops to `to`, squashing before and after                    | metres high (0.4)         | 3       |
| `drop`     | Falls from above to where it stands, and settles            | metres high (2)           | 3       |
| `wobble`   | Rocks over the edges of its foot and comes to rest          | degrees (14)              | 4       |
| `pendulum` | Swings about its origin, as fast as its length asks         | degrees (25)              | 3       |
| `float`    | Rises and sinks softly; a loop                              | metres up and down (0.12) | 2       |
| `spin`     | Turns about `axis` (up)                                     | degrees a turn (360)      | 1       |
| `shake`    | Trembles and dies down                                      | metres (0.03)             | 12      |
| `pop_in`   | Appears from nothing with a jolt past its size              | of its size (0.18)        |         |
| `pop_out`  | Swells a little and is gone                                 | of its size (0.15)        |         |
| `roll`     | Rolls to `to` or along the curve `path`, turning as it goes | of the true turning (1)   |         |
| `spring`   | Squashes, stretches and settles                             | of its height (0.3)       | 4       |

Flights follow gravity unless `length` stretches them. Squash and stretch keep the volume and the
foot on the ground; `squash: 0` is stone. The movement is laid on where the object is at `frame` and
replaces its keys on location, rotation and scale in that range. `hits` are the frames at which it
lands.

### Limits of the library

- Without `reach`, the hands of `pick_up`, `push` or `turn_wheel` go to places in front of the body,
  not to things ([Hands that reach](#hands-that-reach)).
- The clip `hug` is one person's half of a hug. For two people take `action.together`.
- Clips of animals fit the kinds the desk builds (horse, pony, dog); birds are not built, so there
  are no clips to peck and flap.
- Chains bump into thick parts of bodies, the ground and the seat, not into walls or things. A
  figure from another program that is no character (`character.from_model`) has no body to bump
  into.

## Tracks and strips

| Operator           | Main parameters                                                                                                                                                                            | What it does                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nla.strip_add`    | `object`, `action`, `frame`, `track`, `repeat` or `until`, `scale`, `action_from`, `action_to`, `blend_type`, `influence`, `blend_in`, `blend_out`, `extrapolation`, `reverse`, `own_keys` | Plays a clip on an object from a frame on                                                                                                                                                                            |
| `nla.strip_update` | `object`, `strip`, `frame`, and the same settings                                                                                                                                          | Changes how a strip plays; it keeps its start unless `frame` gives another                                                                                                                                           |
| `nla.strip_move`   | `object`, `strips`, `delta` or `frame`, `track` or `new_track`                                                                                                                             | Moves strips in time, to another track, or to a new one on top                                                                                                                                                       |
| `nla.strip_split`  | `object`, `strip`, `frame`, `keep`                                                                                                                                                         | Cuts a strip in two; `keep` LEFT or RIGHT trims it instead                                                                                                                                                           |
| `nla.strip_remove` | `object`, `strips`, `remove_empty`                                                                                                                                                         | Removes strips, and tracks this leaves empty; the clips stay in the project                                                                                                                                          |
| `nla.track_add`    | `object`, `name`, `index`                                                                                                                                                                  | An empty track, on top unless `index` says otherwise                                                                                                                                                                 |
| `nla.track_update` | `object`, `track`, `name`, `mute`, `solo`, `index`                                                                                                                                         | Renames, mutes, solos or moves a track                                                                                                                                                                               |
| `nla.track_remove` | `object`, `track`                                                                                                                                                                          | Removes a track with its strips                                                                                                                                                                                      |
| `nla.push_down`    | `object`, `name`, `channels`, `index`                                                                                                                                                      | Turns the object's own keys into a clip on a new track. On top (the default) nothing changes in the picture, but strips may now go over it; `index` 0 puts it below all tracks, and strips the keys were hiding show |
| `nla.bake`         | `object`, `from`, `to`, `channels`, `into`, `tolerance`, `tracks`                                                                                                                          | Writes what strips and keys give together into plain keys (`KEYS`, as few as `tolerance` allows) or into one sampled clip (`CLIP`)                                                                                   |
| `nla.describe`     | `object`, `frame`                                                                                                                                                                          | The tracks and strips of an object, what plays at a frame, and which channels its own keys hide                                                                                                                      |

- **How long.** A strip plays its part of the action `repeat` times at `scale` times the length;
  `until` counts the repeats that reach a frame.
- **On top of what is there.** REPLACE takes over the channels the clip has and leaves the others: a
  wave made of arm channels goes over a walk. ADD adds its values to those below; COMBINE does too,
  but multiplies scales.
- **Fading.** `blend_in` and `blend_out` are frames over which the strip gains and loses its
  influence. On one track a strip fades in from the pose the strip before it ends in; without a
  strip before it, from what the tracks below show. A strip added right after another gets a fade of
  a quarter of a second when their poses differ, unless `blend_in` is given.
- **Size.** A clip remembers how high the hips of its rig were; on a larger or smaller rig the
  locations of its bones (the drop of a squat) are scaled by the ratio.
- **Before and after.** HOLD keeps the first and the last pose, HOLD_FORWARD only the last, NOTHING
  shows the tracks below. A new strip holds on the lowest track and shows what is below on the
  others.
- **Tracks.** Without `track` a strip goes on the top track when there is room for it, else on a new
  one above. Strips of one track may overlap to fade into each other, but not lie in one another.

### Keys over strips

A key on the object itself hides the strips on its channel at every frame, also far from the key.
The tools report it, and `nla.describe` lists the channels. Three ways out:

- `nla.push_down` with `index` 0 turns the keys into a clip below the strips. `own_keys` PUSH_DOWN
  of `nla.strip_add` does it for the channels of the new strip.
- `own_keys` REMOVE deletes the keys of those channels.
- `nla.bake` goes the other way: it makes keys of the strips.

**To correct a take without losing it** (motion capture, a clip of the library), do not key the bone
as it is: the take would be gone on that bone for the whole film. Lay a
[correction](#corrections) over it. Where every frame is to be done by hand, make keys of that bone
first: `nla.bake {object, from, to, channels: ["forearm.R"], into: "KEYS"}` over the whole take. It
moves as before, and its keys can be changed one by one.

## Corrections

The take is right, but the shoulders are too high all through the shot, and in frames 112 to 116 an
elbow goes through the coat. A **correction** is what lies on top of finished motion, whatever it is
made of: acting, motion capture, clips, keys, looks. It holds only the difference, for the frames it
is for, and comes and goes softly. What lies under it stays as it is and can still be changed.

`anim.fix` makes one, or changes the one with that name:

| Parameter             | Default         | Meaning                                                                                                         |
| --------------------- | --------------- | --------------------------------------------------------------------------------------------------------------- |
| `object`              |                 | The character, or any other armature                                                                            |
| `name`                | what it moves   | A name that is there already changes that correction                                                            |
| `frame`               | the current one | The frame it is set at, where you look at it                                                                    |
| `from`, `until`       | the shot        | The frames in which it holds in full. Without shots: half a second to both sides of `frame`                     |
| `ease_in`, `ease_out` | 5; 0 at a cut   | Frames to come before `from`, and to go after `until`                                                           |
| `move`                |                 | {part: [x, y, z]} in metres from where it is, in the figure's own space: x to its left, y backwards, z up       |
| `stay`                | the feet        | Hands and feet that stay where they are while `move` shifts hips or back                                        |
| `turn`                |                 | {bone: [x, y, z]} in degrees about the bone's own axes: x bends, y twists (it runs along the bone), z tilts     |
| `bones`               |                 | {bone: {`location`, `rotation_euler`, `scale`}} as they are to be seen, in the numbers of `pose.transforms_set` |
| `amount`              | 1               | How much of it counts, 0 to 2. 0.5 is half of it                                                                |
| `throughout`          | no              | Of a correction set at several frames: changes all of them by as much, not only `frame`                         |

`move` takes hands, feet, hips and every other bone by its tip (`shoulder.L`, `head`), and the
joints `elbow.L`, `elbow.R`, `knee.L`, `knee.R`. A hand or foot takes its limb along. An elbow or a
knee swings round the line from shoulder to hand or hip to foot: both ends stay where they are, and
it goes as far that way as its circle lets it. What came short of where it was to go is told.

```json
[
  { "op": "anim.fix", "params": { "object": "Grandpa", "name": "Shoulders down", "frame": 100,
    "move": { "shoulder.L": [0, 0, -0.03], "shoulder.R": [0, 0, -0.03] } } },
  { "op": "anim.fix", "params": { "object": "Grandpa", "name": "Elbow out of the coat", "frame": 114,
    "from": 112, "until": 116, "move": { "elbow.L": [0.05, 0, 0] } } }
]
```

- **Several frames.** The same call with the same name at another frame sets it there too: between
  the two it goes over from one to the other, before the first and after the last it stays. What was
  set before stays as it is; `throughout` changes that as well. With nothing but `object`, `name`
  and `frame` it is set there as it is, to be changed from there on.
- **Several corrections** of one bone add up. Each is moved, weakened and thrown away by itself.
- **Looks and pins.** A head that looks at somebody goes on looking, and its correction lies over
  that: lower the chin and it stays lower while the eyes follow. A pin comes last: with the hand
  pinned to the table, lowered shoulders bend the elbow and leave the hand.
- **Keys under it.** A pose that is keyed by `pose.transforms_set` or `pose.copy` at a frame where a
  correction holds is keyed without it, so that what you ask for is what is seen.

`anim.fix_list` shows the corrections of a figure, a shot or the film: their frames, strength, bones
and shots. `anim.fix_update {object, fixes, …}` changes their frames (`from`, `until`, or `shift`
for both), how they come and go (`ease_in`, `ease_out`), how much of them counts (`amount`, `mute`)
and the name of one (`rename`). `anim.fix_remove {object, fixes, bones, parts, frame}` takes them
out: whole, for some bones or meshes, or what was set at one frame. The
[Pose panel](film-interface.md#corrections) of the browser does the same by hand.

What becomes of a correction when something else changes:

| Change                                                     | The correction                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `film.shot_time`, `film.trim`, other changes of scene time | Moves with the keys; what lies in frames that are cut goes                                 |
| `film.perform`, `film.take_use`, another clip under it     | Stays on top. Where the motion under it is another one now, `film.check` says `fix_astray` |
| `character.update`, `library.update`, another height       | Stays: it is kept by the names of the bones, and a surface by the places on the garment    |
| A bone is renamed                                          | Goes along                                                                                 |
| A shot is taken back from an older version                 | Is as it was in that shot, cut at its ends; what lies on other shots stays                 |
| `nla.bake`                                                 | Stays on top of the keys that are made: nothing looks different                            |
| `action.create_from {bake: true}`, glTF export             | Is in the clip: what is seen is what is taken along. glTF has surfaces as morph targets    |
| The figure is duplicated                                   | The copy has it too                                                                        |
| The figure is taken into another project                   | Stays behind, as its keys do, unless its motion is taken along                             |

Afterwards hair and coats are due again ([Order of work](#order-of-work)).

### Surfaces

The pose is right, and still a knee comes through the coat of somebody who kneels down, or a sleeve
goes thin at the elbow. `anim.fix_surface` corrects the surface of one of a figure's meshes for some
frames and leaves the pose alone. It is a correction like the others: with a name, frames and an
amount, in the same list, changed and taken out by the same operators. One correction may hold bones
and surfaces.

**Laid over what comes through.** With `cover` a garment is laid over the body, over what is worn
under it, and over the things in `clear_of`. Without `from` and `until` it holds as long as
something comes through round that frame, to the ends of the shot at most.

```json
[
  { "op": "anim.fix_surface", "params": { "object": "Mira", "part": "Raincoat", "frame": 60,
    "cover": true, "name": "Coat over the knee" } },
  { "op": "anim.fix_surface", "params": { "object": "Mira", "part": "Raincoat", "frame": 210,
    "cover": true, "clear_of": ["Stool"], "name": "Coat on the stool" } }
]
```

The garment starts on the figure as it is made, where nothing comes through, and goes from there
into the pose in small steps, so that every limb stays on its side of the cloth. It is laid anew
wherever a bone has turned by eight degrees, and wherever what lies between two such frames would
let something through. Only the cloth round the places where that happens is moved. What is worn
under it counts only where it lies under it: the hood of a hoodie hangs over a coat. Where laying
would tear the cloth, as round the thin seat of a stool that cuts through it, or where a leg has
left a long skirt by the hem, it stays as the motion has it. A thing that has the figure inside it
and looks outwards, as a room made of one cube, is left out. The answer says at how many frames
something came through and how deep, and where some of it still does.

**Worked on by hand.** `at` names places, and there the surface is moved, pushed or evened out:

```json
[
  { "op": "anim.fix_surface", "params": { "object": "Mira", "part": "Sweater", "frame": 114,
    "from": 112, "until": 116, "at": ["elbow.L"], "push": 0.008, "name": "Fuller sleeve" } },
  { "op": "anim.fix_surface", "params": { "object": "Mira", "part": "Sweater", "frame": 114,
    "at": ["elbow.L"], "smooth": 0.6, "name": "Fuller sleeve" } }
]
```

| Parameter                | Default             | Meaning                                                                                                      |
| ------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------ |
| `object`, `part`         |                     | The figure, and which of its meshes: `Raincoat`, `Trousers`, `Body` … A call without it names them           |
| `name` … `throughout`    | as of `anim.fix`    | `name`, `frame`, `from`, `until`, `ease_in`, `ease_out`, `amount`, `throughout`                              |
| `cover`                  | no                  | Lays the garment over what comes through it                                                                  |
| `clear_of`               |                     | With `cover`: up to 16 things it keeps clear of too                                                          |
| `margin`                 | 0.4 % of the height | With `cover`: how far it stays from what it lies over, in metres                                             |
| `at`                     |                     | Places: joints (`knee.L`), bones (their middle) or points in the world                                       |
| `offset`                 |                     | From the joints and bones named, in metres in the figure's own space: [0, -0.06, 0] is in front              |
| `radius`                 | 6 % of the height   | How far round each place, along the surface                                                                  |
| `move`, `push`, `smooth` |                     | Metres in the figure's own space; metres outwards, less than 0 inwards; 0 to 1. All three may be in one call |

- **A push goes outwards** along the surface. Both sides of a hem go the same way, and buttons,
  pockets and cuffs go along with the cloth they lie on.
- **The same name again** goes on with what is there: a push adds to the one before, and at another
  frame the surface is set there too and goes over from one to the other. With `cover` the garment
  is laid anew; work by hand in that correction goes with it, which the answer says. Under another
  name it is laid over that.
- **`throughout`** with `cover` takes one shape for all of the frames. It suits somebody who sits or
  stands; over legs that run it cannot fit every frame, and says so.
- **Clothes of a scene.** What is worn in the shot is what is laid, over what is worn there. An
  outfit given later, or called something else, keeps what was corrected. A garment that is taken
  away takes it along, and the answer names the corrections that went with it.
- **A mesh changed by hand** keeps its corrections too: a vertex moved or added goes as those beside
  it do. Garments that are joined keep theirs, and with the armature's modifier they are baked in.
- **Two at one figure.** When one corrects a surface while another changes something else of the
  figure's pose, the later of the two changes counts, as everywhere. At worst the surface is as it
  was before, not gone. The same holds for an undo after somebody else was at work.
- **What it takes.** A coat of 7,000 points over somebody kneeling down is laid in about ten
  seconds, over somebody who runs for a second in twenty. A push takes a fraction of one. A surface
  holds 12,000 places at most at one frame, those of a figure 120,000 together.

## Example: a wave while standing

A woman stands, breathing; from frame 24 she waves three times with her right arm and lowers it
again. The forearm and the hand come a little after the upper arm, so their keys lie later and
repeat (`CYCLIC`) to fill the round.

```json
{ "id": "desk.actor_add", "params": { "kind": "woman", "name": "Anna" } }
{ "id": "anim.noise", "params": { "objects": ["Anna"], "preset": "alive" } }
{ "id": "action.add", "params": {
  "name": "wave", "rig": "humanoid", "from": 1, "to": 13, "loop": true, "tags": ["gesture"],
  "channels": [
    { "bone": "upper_arm.R", "path": "rotation_euler", "keys": [
      { "frame": 1, "value": [-0.35, 0.7, 1.75] },
      { "frame": 7, "value": [-0.35, 0.7, 1.95] },
      { "frame": 13, "value": [-0.35, 0.7, 1.75] }] },
    { "bone": "forearm.R", "path": "rotation_euler", "extrapolation": "CYCLIC", "keys": [
      { "frame": 2, "value": [-1.5, 0, 0] },
      { "frame": 8, "value": [-0.75, 0, 0] },
      { "frame": 14, "value": [-1.5, 0, 0] }] },
    { "bone": "hand.R", "path": "rotation_euler", "extrapolation": "CYCLIC", "keys": [
      { "frame": 4, "value": [-0.25, 0, 0] },
      { "frame": 10, "value": [0.25, 0, 0] },
      { "frame": 16, "value": [-0.25, 0, 0] }] }
  ] } }
{ "id": "nla.strip_add", "params": {
  "object": "Anna", "action": "wave", "frame": 24, "repeat": 3, "blend_in": 8, "blend_out": 10 } }
```

The same strip on a walking actor needs `"own_keys": "PUSH_DOWN"`: the walk's keys become a clip
below it, and the legs go on while the arm waves. `action.duplicate` with `mirror` gives the wave of
the left arm; `anim.keys_retime` then slows the walk and the wave together.

## Limits

- Handles of keys, clips and strips are exact at fractions of frames too; `bake` and samples are
  exact at whole frames and straight between them.
- Keys on frames that an object on twos or threes does not show are never seen exactly.
- An action holds at most 1,000 channels and 200,000 keys, a track 500 strips, an object 100 tracks;
  `nla.bake` takes at most 20,000 frames at once.
- A pose reached with constraints (a hand held by IK) is not in a clip: a clip holds the bones' own
  values. What a [pin](#contacts) holds is.
- Pins are for people: hands, feet, elbows, knees and hips. Animals and rigs without the desk's
  bones have none.
- Corrections do not keep a hand out of a wall: they show what somebody set, at the frames it was
  set at, and go over softly between them. An armature has at most 200, each set at 200 frames at
  most. A garment that was [laid over](#surfaces) a movement is not laid anew when that changes:
  `film.check` says `fix_astray`, and the same call again lays it.
- Cloth is laid over the body, not over itself: a sleeve may still cut into the coat under it. It is
  not simulated either; for a skirt that flies there is the modifier `CLOTH`
  ([film-effects.md](film-effects.md)).
- Bones of a clip that a rig does not have do nothing; the tool that places the strip names them.
- Materials have no clips: their curves stay on the material.
- Other tools read clips as they read keys: rigid bodies pushed by a clip, desk bakes, the layout
  checks, inserted and deleted scene time, renamed bones, glTF export (sampled) and the scene
  summary (`clips`). Library units carry no animation.

## For other parts of the program

`packages/core/src/clips` exports, besides the operators:

| Function                                                     | Gives                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `actionFromFCurves(doc, object, from, to, options)`          | A clip of the object's own keys, exact. Data only: `doc.addAction(clip)` stores it               |
| `bakeAction(doc, object, from, to, options)`                 | A clip of what the object shows, one value a frame                                               |
| `mirrorAction`, `reverseAction`, `scaleAction`               | A clip changed as a whole                                                                        |
| `placeStrip(doc, object, action, options)`                   | Puts a clip on an object as `nla.strip_add` does, and says what to warn about                    |
| `pushDownKeys(doc, object, options)`                         | The object's keys as a clip on a track                                                           |
| `clipMotions(doc, match)`                                    | What strips move, and between which frames: for whoever goes through the F-curves to find motion |
| `applyClip(doc, actor, clip, options)`                       | Acts a clip of the library, as `action.apply` does                                               |
| `speechClip`, `strokeOf`, `strokeInWords`                    | Strokes at their seconds as one clip; a stroke by its name, or by words for it                   |
| `clipsForVerb`, `searchClips`, `libraryClip`                 | Clips by a verb, by words, by id; `animalClip` … for animals                                     |
| `followThrough`, `groundFeet`, `applyMotion`                 | The operators of 'Life' as functions                                                             |
| `filmGround(doc, frame)`, `treadUnder`                       | What is under the feet in the sets of a film; where a sole stands on it                          |
| `reachWithHand`, `applyClipAt`, `goToReach`                  | `anim.reach`, `action.apply` with `reach`, and the walk to where a thing is in reach             |
| `addPins`, `pinContacts`, `pinsOf`, `movedPins`, `pinMisses` | Pins as data: made, made of contacts that rest, read, moved in time, measured                    |
| `layFix`, `setHere`, `fixesOf`, `setFixes`, `movedFixes`     | Corrections as data: made of what is to be seen, set at a frame, read, stored, moved in time     |
| `poseLayers(doc, object, frame)`                             | What is seen of each bone, and what the motion under the corrections gives it                    |
| `withoutFixes(...ids)`, `offsetsAt`, `strayOf`               | What a frame shows without them; what they add; whether the motion is still the one they fit     |
| `Cover`, `PosedSurface`, `SurfaceBrush` (by their paths)     | A garment laid over what comes through it; a mesh as it is posed, to work on; a brush for it     |
| `actTogether`, `openDoor`                                    | `action.together` and `action.door`                                                              |
| `bonesOfPart(armature, part)`                                | The bones of a hand, an arm, the upper body …                                                    |
| `slotsOf(bones, map)`                                        | Which bone of a skeleton is which part of a body                                                 |
| `importFile(doc, 'glb', data, {rigs: true})`                 | A glTF file with its skeletons and their clips                                                   |
| `importFile(doc, 'fbx', data, {files})`                      | An FBX file with its skeletons, shapes and takes                                                 |
| `fbxPictures(data)`, `fbxIsMotion(data)`                     | The pictures an FBX file names but does not hold; whether it is a motion without a figure        |
| `parseBvh`, `takeOfBvh`, `retargetMotion`                    | The steps of `mocap.import` and `mocap.retarget`                                                 |
| `hiddenChannels(doc, object)`                                | The keys that hide strips                                                                        |
