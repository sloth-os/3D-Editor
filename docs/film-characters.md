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

A scene that is blocked with mannequins already is cast afterwards, one actor at a time:

```json
{ "op": "character.dress", "params": { "actor": "Adult", "preset": "tom" } }
```

The actor keeps its object, its keys, its walks and looks, what it holds and rides, and every shot
that names it.

## Operators

| Operator             | What it does                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `character.create`   | Makes a character from a preset, from fields of its own, or from both                    |
| `character.dress`    | Turns an actor that is in the scene already into a character; its animation stays        |
| `character.update`   | Changes single fields of a character; ids, keys and materials changed by hand stay       |
| `character.hands`    | Gives one or both hands a shape, keyed at a frame or as the unkeyed pose                 |
| `character.describe` | One character in full, or (without a character) all of them, the mannequins, the presets |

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
| `eyes`    | brown                       | `color` of the iris                                                                 |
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

## How a character fits the desk

- **Bones.** The armature has the 22 bones of the desk's mannequins under the same names, then the
  bones of the fingers (`index.1.L` to `index.3.L`), then helpers.
- **Helpers.** `deltoid`, `elbow`, `buttock` and `knee` follow half of the turn of their joint with
  a Copy Rotation constraint, which keeps the limbs round when they bend. They need no keys, and the
  desk never sets any on them or on bones added by hand.
- **Poses fit the body.** Arms hang clear of a broad trunk; folded arms, a hug, carrying, hands on
  the hips and hands in the lap are solved to the chest, the waist and the thighs the character has.
- **Parts.** The skin, the head, the eyes, the brows, the hair and every garment are meshes of their
  own, children of the armature. The skin under clothes is left out.
- **Copies.** `object.duplicate` of a character with its parts gives a second one, independent of
  the first.
- **Briefs.** `desk.update_from_brief` gives mannequins and store figures new looks and leaves
  characters alone: `character.dress` and `character.update` change those.

The spec is stored with the armature (its custom property `film_character`), every part names itself
in `character_part`. The same spec always gives the same meshes.

## Cost

At `detail` 1 a character has about 25,000 vertices (0: about 13,000, 2: about 50,000), takes one to
three seconds to build and 10 to 15 milliseconds a frame to pose and bind.

## Limits

- The face is plain: it has no expressions, blinks or speech, and the eyes do not turn. The head
  turns with `desk.actor_look_at`.
- Hair is one short cut or none.
- Clothes follow the body; they do not swing. A long top bends with the thigh when the character
  sits, and a short sleeve shows a sharp crease under an arm that is stretched forward.
- Hands hold one prop each; a prop held by two hands follows the hand it was given to.
- Characters are people. Animals stay the desk's own.
