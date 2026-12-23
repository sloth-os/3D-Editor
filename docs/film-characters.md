# Film characters

People for a film: a body with proportions of its own, hands with fingers, a face, hair and clothes,
described in a few fields and built from them. A character is an actor of the
[director's desk](director-desk.md): it is posed, walks, looks, holds and rides with the desk's own
operators, and shots, checks and the export treat it like the mannequin it can take the place of.
Code: `packages/core/src/character`; operators: `character.*`.

Part of [making an animated film](film.md).

## Quick start

```json
{ "op": "character.create", "params": { "preset": "mila", "location": [0, 0, 0] } }
{ "op": "desk.actor_pose", "params": { "actor": "Mila", "pose": "wave", "frame": 24, "hold_frames": 20 } }
{ "op": "desk.actor_move", "params": { "actor": "Mila", "points": [[2, -3, 0]], "frame_start": 60 } }
```

Then the face, from the whole to the detail: signs of life under everything, what it feels, where it
looks, what it says.

```json
{ "op": "character.idle", "params": { "character": "Mila", "from": 1, "to": 240 } }
{ "op": "character.expression", "params": { "character": "Mila", "expression": "joy", "frame": 20 } }
{ "op": "character.look_at", "params": { "character": "Mila", "target": "Tom", "from": 30 } }
{ "op": "character.lipsync", "params": { "character": "Mila", "sound": "Mila 01", "frame": 48 } }
{ "op": "character.expression", "params": { "character": "Mila", "expression": "surprise", "frame": 110, "in": 3 } }
```

A scene that is blocked with mannequins already is cast afterwards, one actor at a time:

```json
{ "op": "character.dress", "params": { "actor": "Adult", "preset": "tom" } }
```

The actor keeps its object, its keys, its walks and looks, what it holds and rides, and every shot
that names it.

## Operators

| Operator               | What it does                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| `character.create`     | Makes a character from a preset, from fields of its own, or from both                    |
| `character.dress`      | Turns an actor that is in the scene already into a character; its animation stays        |
| `character.update`     | Changes single fields of a character; ids, keys and materials changed by hand stay       |
| `character.hands`      | Gives one or both hands a shape, keyed at a frame or as the unkeyed pose                 |
| `character.expression` | Gives the face an expression from a frame on                                             |
| `character.face_key`   | Sets single controls of the face at a frame                                              |
| `character.look_at`    | Eyes, lids and head turn to an object, a character, a place or the camera                |
| `character.blink`      | Blinks at frames of your choice, a wink, a long closing of the eyes                      |
| `character.idle`       | Blinks, darts of the eyes, breath and sway over a stretch of frames                      |
| `character.lipsync`    | Moves the mouth to a sound's cues, to a strip of the film or to a text                   |
| `character.face_clear` | Takes the animation of the face away, all of it or some                                  |
| `character.describe`   | One character in full, or (without a character) all of them, the mannequins, the presets |

Each is one undo step and works in Object Mode. `character.create` takes the fields below and:

| Parameter    | Default       | Meaning                                               |
| ------------ | ------------- | ----------------------------------------------------- |
| `preset`     | none          | A person to start from; the other fields change it    |
| `name`       | the preset's  | Name of the character; its parts are named after it   |
| `location`   | the 3D cursor | Where the feet stand                                  |
| `facing_deg` | 0             | Heading about +Z: 0 faces the front (−Y), 90 faces +X |
| `pose`       | `stand`       | Pose of the desk to start in                          |

`character.dress` takes `actor`, `preset` and the fields. Without a `height` the actor keeps the one
it has, so that its steps still fit; a character of another age (a child for a grown-up) brings its
own, and the answer then warns that walks made before slide and should be made again.

## What a character is made from

Every field is optional and may be changed later. `character.describe` returns the fields as they
were given (`spec`) and with every open one filled in (`resolved`).

| Field     | Default                     | Meaning                                                                             |
| --------- | --------------------------- | ----------------------------------------------------------------------------------- |
| `kind`    | `adult`                     | `adult`, `man`, `woman`, `child`, `toddler`, `elder`: the proportions to start from |
| `height`  | the kind's                  | Metres to the top of the head without hair, 0.4 to 3                                |
| `build`   | the kind's                  | Proportions, see below                                                              |
| `skin`    | a light brown               | Skin colour, `#rrggbb` like all colours                                             |
| `hair`    | `cap`, brown                | `style` (`cap` or `none`) and `color`, which the brows take too                     |
| `eyes`    | the kind's                  | Colour, size and shape of the eyes, see below                                       |
| `face`    | the kind's                  | Shape of the head, nose, mouth and brows, see below                                 |
| `clothes` | T-shirt, trousers, sneakers | What is worn: a list of `item`, `color` and `trim`                                  |
| `detail`  | 1                           | Fineness of the meshes: 0 for crowds, 1, 2 for close-ups                            |

### Build

| Field       | Range     | Meaning                                                                       |
| ----------- | --------- | ----------------------------------------------------------------------------- |
| `heads`     | 2.4 … 8   | Height in heads: about 3 for a small child, 4.9 for a grown-up, 7.5 realistic |
| `weight`    | −1 … 1    | Thin to heavy                                                                 |
| `muscle`    | 0 … 1     | Broader chest, thicker arms and legs                                          |
| `shoulders` | −1 … 1    | Narrow to broad                                                               |
| `waist`     | −1 … 1    | Slim to wide                                                                  |
| `hips`      | −1 … 1    | Narrow to wide                                                                |
| `bust`      | 0 … 1     | Flat to full                                                                  |
| `belly`     | 0 … 1     | Flat to round                                                                 |
| `legs`      | −1 … 1    | Short to long, at the same height                                             |
| `arms`      | −1 … 1    | Short to long                                                                 |
| `neck`      | −1 … 1    | Short to long                                                                 |
| `hands`     | 0.7 … 1.6 | Size of the hands                                                             |
| `feet`      | 0.7 … 1.6 | Size of the feet and shoes                                                    |
| `fingers`   | 3 or 4    | Fingers besides the thumb; 3 is the classic cartoon hand                      |

A head larger than the kind's own shortens the legs and the trunk alike, so that the trunk is never
shorter than the arms need.

### Face and eyes

Dials go from −1 to 1, with 0 the shape's own.

| Field of `face`         | Values                                                           | Meaning                                          |
| ----------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| `shape`                 | `oval`, `round`, `square`, `heart`, `long`, `jowly`              | Shape of the head                                |
| `jaw`, `chin`, `cheeks` | −1 … 1                                                           | Narrow to broad, small to strong, hollow to full |
| `nose`                  | `button`, `snub`, `round`, `straight`, `long`, `broad`, `hooked` | Kind of nose                                     |
| `nose_size`, `ears`     | −1 … 1                                                           | Small to large                                   |
| `mouth`                 | −1 … 1                                                           | Narrow to wide                                   |
| `lips`                  | 0 … 1                                                            | Thin to full                                     |
| `lip_color`             | a colour                                                         | Default: from the skin                           |
| `brows`                 | `soft`, `straight`, `arched`, `bushy`, `round`                   | Shape of the brows                               |
| `brow_size`             | −1 … 1                                                           | Thin to thick                                    |
| `blush`                 | 0 … 1                                                            | Red of the cheeks and nose                       |

| Field of `eyes` | Values   | Meaning                     |
| --------------- | -------- | --------------------------- |
| `color`         | a colour | The iris                    |
| `size`          | −1 … 1   | Small to large              |
| `spacing`       | −1 … 1   | Close together to far apart |
| `tilt`          | −1 … 1   | Outer corners down to up    |
| `lids`          | −1 … 1   | Wide open to heavy          |
| `lashes`        | 0 … 1    | Length of the lashes        |

### Clothes

One item for each part of the body; what is left out is bare.

| Part | Items                          | `trim` colours             |
| ---- | ------------------------------ | -------------------------- |
| Top  | `tshirt`, `longsleeve`, `tank` | Collar, armholes of a tank |
| Legs | `trousers`, `shorts`           | Waistband                  |
| Feet | `sneakers`, `boots`            | Sole, laces, toe cap       |

### Presets

`ben`, `amara`, `tom`, `mila`, `jun`, `otto`, `walter` and `kara` are eight people of different ages
and builds. Fields given beside a preset change it: `{"preset": "tom", "build": {"legs": 0.3}}`.

## Hands

`character.hands` knows the shapes `relaxed`, `open`, `spread`, `flat`, `soft`, `fist`, `grip`,
`point`, `two`, `thumbs_up` and `pinch`.

| Parameter      | Default         | Meaning                                       |
| -------------- | --------------- | --------------------------------------------- |
| `shape`        | required        | The shape                                     |
| `side`         | `both`          | `left`, `right` or `both`                     |
| `amount`       | 1               | 0 relaxed … 1 the whole shape                 |
| `frame`        | not keyed       | Frame at which the shape is reached           |
| `blend_frames` | 5               | Frames it takes to get there                  |
| `hold_frames`  | to the next key | Frames it is held before the keys that follow |

The desk's poses bring hand shapes of their own: `point` points, `run` makes fists, `sit` lays the
hands flat on the thighs. Shape the hands after posing. A hand that takes a prop with
`desk.actor_hold` closes round it by itself, as far as the prop is thick, and opens when it lets go;
a wide flat prop lies on the open hand. While a hand holds something, `character.hands` does not
show on it, and says so.

## Acting with the face

What a face does is a list of events the character keeps: expressions, keyed controls, blinks, lines
of speech, stretches of idling. After each of these operators the curves of the face are made anew
from the whole list. So the layers work together: a line said while laughing still closes the lips
for an m, a blink closes the eyes from wherever the lids are, and speech gives the mouth back to the
expression under it. `character.describe` lists the events with the names of all expressions and
controls.

### Expressions

`neutral`, `joy`, `laugh`, `content`, `sad`, `crying`, `anger`, `rage`, `fear`, `terror`,
`surprise`, `wonder`, `disgust`, `doubt`, `smug`, `tired`, `sleepy`, `asleep`, `yawn`, `love`,
`kiss`, `pain`, `thinking`, `determined`, `embarrassed`, `proud`, `bored`, `shy`, `mischief`,
`relief`, `confused` and `dizzy`.

| Parameter    | Default                   | Meaning                                                   |
| ------------ | ------------------------- | --------------------------------------------------------- |
| `expression` | required                  | One of the names above; `neutral` takes the last one back |
| `amount`     | 1                         | 0.4 a hint, 1 plain, 1.3 overdone                         |
| `frame`      | the current frame         | Scene frame it begins at                                  |
| `in`         | a quarter second          | Frames it takes to come in; 0 to 3 for a shock            |
| `hold`       | until the next expression | Frames it is held                                         |
| `out`        | 0.4 seconds               | Frames it takes to go after `hold`                        |

Brows and eyes come a frame before the mouth, and the face goes a little too far before it settles.
An expression at the frame of another one replaces it.

### Controls

`character.face_key` sets controls directly, for what no expression has:

```json
{
  "op": "character.face_key",
  "params": { "character": "Mila", "controls": { "browRaise.L": 1 }, "frame": 40 }
}
```

The value is there at the frame; the face leaves what it did `blend_frames` before (a quarter
second). A key holds until the next key of the control or the next expression. Controls of both
sides take one with `.L` or `.R`, the character's own left and right.

| Part         | Controls                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Mouth        | `smile`, `frown`, `stretch`, `upperLip`, `lowerLip` (each side); `mouthO`, `pucker`, `press`, `lipsIn`, `biteLip`, `pout`, `mouthSide` |
| Jaw          | `jawOpen`, `jawSide`, `jawOut`, `tongueOut`, `tongueUp`                                                                                |
| Brows        | `browRaise`, `browSad`, `browOuter`, `browAngry` (each side)                                                                           |
| Lids         | `blink`, `wide`, `squint`, `smileEyes`, `lidDrop`, `lidAngle` (each side)                                                              |
| Eyes         | `eyesX` (−1 the character's right … 1 its left), `eyesY` (−1 down … 1 up)                                                              |
| Cheeks, nose | `cheekRaise`, `sneer` (each side), `puff`                                                                                              |

### Looks

`character.look_at` takes one of `target` (an object or a character, whose face it then looks at),
`point` and `camera: true` (the camera that films at `from`); with none of them the character looks
ahead again.

| Parameter | Default            | Meaning                               |
| --------- | ------------------ | ------------------------------------- |
| `from`    | the current frame  | Frame at which the eyes start         |
| `to`      | none               | Frame at which it looks ahead again   |
| `eyes`    | true               | Turn the eyes                         |
| `head`    | true               | Turn the head too; false for a glance |
| `blink`   | with eyes and head | Blink on the way                      |

The eyes jump in 2 frames, the head starts 2 to 3 frames after them and takes 8, and the lids go
with the eyes. The look follows a target that moves. Eyes turn 36° to the side and 26° up or down at
the most; the rest is the head's. A look at a place makes an empty there, which can be moved and
keyed.

### Blinks and idling

`character.blink` takes `frame` or `frames` (the frames at which the eyes are shut), `shut` (frames
they stay so), `slow` (2 to 3 is sleepy) and `side` (`left` or `right` winks).

`character.idle` keeps a character from standing still like a doll, under all else it does:

| Parameter    | Default       | Meaning                                              |
| ------------ | ------------- | ---------------------------------------------------- |
| `from`, `to` | the scene's   | The stretch, at most 43,200 frames a call            |
| `seed`       | from the name | Another number, other times; the same gives the same |
| `blinks`     | 15            | Blinks a minute: 8 calm, 30 nervous                  |
| `darts`      | 1             | Size of the eyes' small jumps, 0 to 3                |
| `breath`     | 1             | Depth of the breath: 2 to 3 is out of breath         |
| `sway`       | 1             | Sway of head and back; 0 leaves them alone           |

The sway is noise on the curves of spine, chest, neck, shoulders and head, on top of their keys.
Another idle over the same frames replaces the first.

### Speech

`character.lipsync` takes what is said from one of three places:

| Parameter | Meaning                                                                                    |
| --------- | ------------------------------------------------------------------------------------------ |
| `sound`   | A sound with mouth cues, by name or id; it starts at the scene frame `frame`               |
| `strip`   | A sound strip of the film: each cue goes on the picture it is heard over, also across cuts |
| `text`    | The words, for a voice that is not recorded yet; `seconds` sets how long they take         |
| `lead`    | Frames the mouth is ahead of the sound (default 1.5 at 24 frames a second)                 |
| `brows`   | How much the brows lift with stressed words (default 1, 0 not at all)                      |

Mouth shapes are at least two frames apart. Those that shut the lips (m, b, p, f, v) are never left
out and win over every expression. Lips round before a rounded vowel. Speech over the frames of
other speech replaces it. Rounded text of any alphabet moves the mouth; letters other than Latin
ones get simple shapes.

### Curves

The events become keys on the shape keys of the mesh `<name>.Head` (named like the blend shapes of
face capture: `mouthSmileLeft`, `browInnerUpRight`, `mouthFunnel`, …) and on the bones `lid_upper`,
`lid_lower`, `eye` (each side), `jaw` and `breath` of the armature. They can be seen and edited like
any other curve. A curve whose keys were changed by hand is left as it is from then on, and the
operators say so; deleting its keys gives it back to the events. The events are stored in the custom
property `film_face` of the armature.

## How a character fits the desk

- **Bones.** The armature has the 22 bones of the desk's mannequins under the same names, then the
  bones of the fingers (`index.1.L` to `index.3.L`), then helpers, and the bones of the face: `gaze`
  and `eye`, `lid_upper`, `lid_mid` and `lid_lower` on each side, `jaw`, and `breath` in the chest.
- **Helpers.** `deltoid`, `elbow`, `buttock` and `knee` follow half of the turn of their joint with
  a Copy Rotation constraint, which keeps the limbs round when they bend. They need no keys, and the
  desk never sets any on them or on bones added by hand.
- **Poses fit the body.** Arms hang clear of a broad trunk; folded arms, a hug, carrying, hands on
  the hips and hands in the lap are solved to the chest, the waist and the thighs the character has.
- **Parts.** The skin, the head (with brows, lashes, lips, teeth and tongue), the eyes, the hair and
  every garment are meshes of their own, children of the armature. The skin under clothes is left
  out.
- **Copies.** `object.duplicate` of a character with its parts gives a second one, independent of
  the first.
- **Briefs.** `desk.update_from_brief` gives mannequins and store figures new looks and leaves
  characters alone: `character.dress` and `character.update` change those.

The spec is stored with the armature (its custom property `film_character`), every part names itself
in `character_part`. The same spec always gives the same meshes.

## Cost

At `detail` 1 a character has about 29,000 vertices (0: about 15,000, 2: about 55,000), takes two to
three seconds to build and 10 to 20 milliseconds a frame to pose, shape and bind. The shape keys of
its head are 2.6 megabytes of the saved project (0: 1.4, 2: 4.6).

## Limits

- The skin has no wrinkles, and tears, sweat and beards are not part of the face.
- The skin over the eyes follows keyed eyes exactly; under a look far up it can show a small fold in
  an extreme close-up.
- Cues made from a `text` know letters, not pronunciation. Sounds with cues of their own are better.
- `desk.actor_look_at` turns the head without the eyes.
- Hair is one short cut or none.
- Clothes follow the body; they do not swing. A long top bends with the thigh when the character
  sits, and a short sleeve shows a sharp crease under an arm that is stretched forward.
- Hands hold one prop each; a prop held by two hands follows the hand it was given to.
- Characters are people. Animals stay the desk's own.
