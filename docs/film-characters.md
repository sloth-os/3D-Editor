# Film characters

People and creatures for a film: a body with proportions of its own, hands with fingers, a face that
acts, hair and clothes, described in a few fields and built from them. A character is an actor of
the [director's desk](director-desk.md): it is posed, walks, looks, holds and rides with the desk's
own operators, and shots, checks and the export treat it like the mannequin it can take the place
of. Code: `packages/core/src/character`; operators: `character.*`.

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
| `character.random`     | Makes a person left to chance, for passers-by and crowds                                 |
| `character.from_model` | Makes a character of a figure that was modelled and rigged in another program            |
| `character.dress`      | Turns an actor that is in the scene already into a character; its animation stays        |
| `character.update`     | Changes single fields of a character; ids, keys and materials changed by hand stay       |
| `character.outfit`     | Gives it another outfit beside its usual clothes, from words or piece by piece           |
| `character.hands`      | Gives one or both hands a shape, keyed at a frame or as the unkeyed pose                 |
| `character.expression` | Gives the face an expression from a frame on                                             |
| `character.face_key`   | Sets single controls of the face at a frame                                              |
| `character.look_at`    | Eyes, lids and head turn to an object, a character, a place or the camera                |
| `character.blink`      | Blinks at frames of your choice, a wink, a long closing of the eyes                      |
| `character.tears`      | Lets tears run down the cheeks                                                           |
| `character.idle`       | Blinks, darts of the eyes, breath and sway over a stretch of frames                      |
| `character.lipsync`    | Moves the mouth to a sound's cues, to a strip of the film or to a text                   |
| `character.face_clear` | Takes the animation of the face away, all of it or some                                  |
| `character.describe`   | One character in full, or (without a character) all of them, the mannequins, the presets |

Each is one undo step and works in Object Mode. `character.create` takes the fields below and:

| Parameter    | Default       | Meaning                                                          |
| ------------ | ------------- | ---------------------------------------------------------------- |
| `preset`     | none          | Somebody of the cast to start from; the other fields change them |
| `about`      | none          | Who it is in words, see [In words](#in-words)                    |
| `name`       | the preset's  | Name of the character; its parts are named after it              |
| `location`   | the 3D cursor | Where the feet stand                                             |
| `facing_deg` | 0             | Heading about +Z: 0 faces the front (−Y), 90 faces +X            |
| `pose`       | `stand`       | Pose of the desk to start in                                     |

### In words

`about` takes what a script says of somebody, and `film_overview` sends it for every role:

```json
{ "op": "character.create", "params": { "name": "Bo", "about": "60, a bearded man in a thick grey coat" } }
```

| Read from it | Words, for example                                                                          |
| ------------ | ------------------------------------------------------------------------------------------- |
| Age          | `11`, `a girl`, `an old man`; from 55 on the hair is grey unless it is said to be otherwise |
| Build        | `tall`, `small`, `thin`, `stout`, `strong`; `pale` and `dark-skinned`                       |
| Hair         | `red-haired`, `blonde`, `long white hair`, `a grey bun`, `braids`, `curly`, `bald`          |
| Beard        | `bearded`, `a long white beard`, `a moustache`, `unshaven`                                  |
| Clothes      | Every item of the table [Clothes](#clothes), `cardigan`, `jeans`, `rucksack` and their like |
| Their look   | Colours before the item, `striped`, `checked`, `spotted`, `long`, `thick`, `too large`      |
| Creature     | `a small green creature`, `an old fox`, `a bear`; the colour is that of its coat            |
| Trade        | `baker`, `sailor`, `fisherman`, `gardener`, `knight`, `astronaut`, `detective`, `musician`  |

What the words leave open (skin, face, the other clothes) is left to chance by the name, so two
people of whom a script says nothing do not look alike, and the same name always gives the same
person; each `seed` gives another one whom the words fit. Hats, scarves and glasses are only put on
when the words have them. A `preset` beside it gives what is left open instead, and every other
field counts over the words. The answer's `wears` says what was read.

`character.dress` takes `actor`, `preset` and the fields. Without a `height` the actor keeps the one
it has, so that its steps still fit; a character of another age (a child for a grown-up) brings its
own, and the answer then warns that walks made before slide and should be made again.

`character.random` takes `seed`, `kind`, `detail` and the last four of these. The same seed and kind
always give the same person, every other seed somebody else: build, face, hair and an outfit whose
colours go together. The answer holds the `spec`, to go on with in `character.update` or
`character.create`.

```json
{ "op": "character.random", "params": { "seed": 12, "kind": "elder", "detail": 0, "location": [3, 6, 0] } }
```

## What a character is made from

Every field is optional and may be changed later. `character.describe` returns the fields as they
were given (`spec`) and with every open one filled in (`resolved`).

| Field     | Default                     | Meaning                                                                             |
| --------- | --------------------------- | ----------------------------------------------------------------------------------- |
| `species` | `person`                    | A person or a creature, see [Creatures](#creatures)                                 |
| `coat`    | the species'                | Colours and pattern of a creature's fur                                             |
| `kind`    | `adult`                     | `adult`, `man`, `woman`, `child`, `toddler`, `elder`: the proportions to start from |
| `height`  | the kind's                  | Metres to the top of the head without hair, 0.4 to 3                                |
| `build`   | the kind's                  | Proportions, see below                                                              |
| `skin`    | a light brown               | Skin colour, `#rrggbb` like all colours                                             |
| `hair`    | the kind's                  | Cut, colour, length, volume and beard, see [Hair](#hair-and-beards)                 |
| `eyes`    | the kind's                  | Colour, size and shape of the eyes, see below                                       |
| `face`    | the kind's                  | Shape of the head, nose, mouth and brows, see below                                 |
| `clothes` | T-shirt, trousers, sneakers | What is worn, see [Clothes](#clothes)                                               |
| `outfits` | none                        | Other outfits by their names, see [Outfits](#outfits)                               |
| `habit`   | by kind and build           | How they walk and stand in every scene, see [Habit](#habit)                         |
| `detail`  | 1                           | Fineness of the meshes: 0 for crowds, 1, 2 for close-ups                            |
| `seed`    | 0                           | Seed of what is left to chance: how the locks fall                                  |

### Habit

| Field    | Default           | Meaning                                                                           |
| -------- | ----------------- | --------------------------------------------------------------------------------- |
| `walk`   | by kind and build | A [style](film-animation.md#walks-and-stances), or up to three: `["old", "limp"]` |
| `stance` | as they walk      | The same for standing and sitting                                                 |
| `amount` | 1                 | 0.5 a hint, 1.5 overdone, 0 like anybody                                          |

Left out, an `elder` walks `old` (0.7), a `child` and a `toddler` walk `child` (0.6), and who is
very heavy walks `heavy`.
`character.update {"character": "Grandpa", "habit": {"walk": ["old", "proud"]}}` changes it; walks
and stances that are made already stay until they are made again.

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

### Hair and beards

Hair is built from locks with volume. On each lock lie ribbons that bear a picture of some fifteen
to forty single hairs: dark at the roots, lighter at the tips, which part, with a few hairs that
leave the lock. The brows take its colour.

| Field of `hair` | Values                                                                                                                                                                      |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `style`         | `side_part`, `short`, `tousled`, `bob`, `fringe`, `long`, `ponytail`, `bun`, `curls`, `afro`, `braids`, `undercut`, `spiky`, `combed_back`, `wreath` (a bald crown), `none` |
| `color`         | Hair and brows                                                                                                                                                              |
| `length`        | −1 … 1, shorter to longer within the style                                                                                                                                  |
| `volume`        | −1 … 1, lying close to full                                                                                                                                                 |
| `beard`         | `none`, `stubble`, `moustache`, `goatee`, `short`, `full`, `long`                                                                                                           |
| `beard_color`   | Default: the hair                                                                                                                                                           |
| `tie`           | Bands of a ponytail, a bun or braids                                                                                                                                        |
| `look`          | `STRANDS` or `SCULPTED`, see below                                                                                                                                          |

| `look` is  | The hair is drawn as                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `STRANDS`  | Single hairs: hair, beard, brows, lashes and fur. New characters have them                     |
| `SCULPTED` | Smooth locks alone. New characters of a film with a drawn look (`toon` of 2 or more) have them |

The look is written into the character when it is made and stays: who was made before there were
strands keeps smooth locks until `character.update` asks for the other.

```json
{ "op": "character.update", "params": { "character": "Mira", "hair": { "look": "STRANDS" } } }
```

A hair that is thinner than a pixel is drawn paler, not thinner, so that it never flickers. The
smaller a head is in the picture, the fewer of its ribbons are drawn, and the last of them fade. Far
away, in lights that come back from walls and in plain shading the locks show alone. Light from
behind comes through the outermost hairs and glows round the head.

A beard is short ribbons that are rooted in the skin and lie as hair grows there: down and out on
the cheeks, forward at the chin, aside under the nose. `stubble` is fine short hairs. All of it
moves with the lips and the jaw and leaves the lower lip free. Brows are single hairs that follow
every control of the brows, lashes stand in groups on the edge of the lid.

Creatures have fur: ribbons strewn over the skin in the colours the coat has there, long at the
cheeks and the throat, short on hands and feet, none on the nose, round the eyes, on fingers, on
toes and in the ears. It lies away from the nose, down the body and along the limbs, and gets short
and flat where clothes begin. The fur of a head is made for the usual clothes and stays in every
outfit, as the face does. Crowds have neither strands nor fur.

Under a hat the hair is pressed flat and what stands above it is left out.

### Clothes

One item for each part of the body; what is left out is bare. Items lie over each other in the order
of the table: a coat over a sweater, a cape over the coat.

| Part  | Items                                                                      | `trim` colours             |
| ----- | -------------------------------------------------------------------------- | -------------------------- |
| Legs  | `trousers`, `shorts`, `skirt`, `dungarees`                                 | Waistband, buttons         |
| Top   | `tshirt`, `longsleeve`, `tank`, `shirt`, `sweater`, `hoodie`, `dress`      | Collar, cuffs, belt, cords |
| Over  | `jacket`, `coat`, `raincoat`                                               | Buttons, collar            |
| Apron | `apron`                                                                    | Strings                    |
| Feet  | `sneakers`, `boots`, `wellies`                                             | Sole, laces, toe cap       |
| Hands | `gloves`                                                                   |                            |
| Back  | `backpack`                                                                 | Lid and straps             |
| Cape  | `cape`                                                                     | Lining and clasps          |
| Neck  | `scarf`                                                                    | Bands and fringe           |
| Eyes  | `glasses`                                                                  |                            |
| Head  | `cap`, `beanie`, `hat`, `headband`, `sou_wester`, `helmet`, `space_helmet` | Band, brim, crest, ring    |

| Field           | Default              | Meaning                                                             |
| --------------- | -------------------- | ------------------------------------------------------------------- |
| `item`          | required             | What it is                                                          |
| `color`, `trim` | the item's           | Its colours                                                         |
| `pattern`       | `plain`              | `stripes`, `checks` or `dots` on tops, coats, skirts and trousers   |
| `pattern_color` | the trim, else white | Second colour of the pattern                                        |
| `pattern_size`  | 1/45 of the height   | Width of a stripe or a check, or the way from dot to dot, in metres |
| `fit`           | 0                    | −1 tight … 1 far too large                                          |
| `length`        | 0                    | −1 shorter … 1 longer                                               |

Patterns are cut into the cloth as faces of a second material; no textures are needed, and the
colours are changed like any other.

**A hat comes off in the middle of a scene** with two keys on its mesh, `<name>.Beanie`; glasses, a
backpack and a scarf too. What is taken off is no thing yet: who holds it in the hand afterwards
holds a second one.

```json
{
  "op": "anim.keyframes_insert_many",
  "params": {
    "target_type": "object",
    "target": "Ann.Beanie",
    "path": "hide_render",
    "frames": [1, 40],
    "values": [0, 1],
    "interpolation": "CONSTANT"
  }
}
```

Not so a coat or a sweater: what lies under it is cut away and would show a hole. A figure without
its coat is the same one in another [outfit](#outfits).

### Outfits

A character has its usual clothes and up to twelve outfits beside them: pyjamas for the night, a
coat for the storm. It stays one person, with one face that keeps its expressions and its speech,
one skeleton with its walks and poses, one name for scripts, cameras and looks. What comes out the
same in two outfits (the face, mostly the hair, the boots worn with both) is there once; what
differs is a part for each: `Mila.Coat (storm)` hangs beside `Mila.T-shirt`, and only what is worn
is seen. Hiding the character (H) hides it in whatever it wears, and revealing it (Alt+H) brings
back no other clothes than those.

**Where which one is worn** say the scenes and the shots of the film: `film.costume`
([Costumes](film-editing.md#costumes)). It makes outfits from the words of the script by itself, so
`character.outfit` is for making them piece by piece, changing and looking at them:

```json
[
  { "op": "character.create", "params": { "preset": "mila", "name": "Mila" } },
  {
    "op": "character.outfit",
    "params": { "character": "Mila", "name": "night", "words": "striped pyjamas" }
  },
  {
    "op": "character.outfit",
    "params": { "character": "Mila", "words": "a red coat and boots", "over": "night" }
  },
  {
    "op": "character.outfit",
    "params": {
      "character": "Mila",
      "name": "party",
      "clothes": [
        { "item": "dress", "color": "#c8322d" },
        { "item": "sneakers", "color": "#ffffff" }
      ],
      "hair": { "style": "braids" },
      "show": true
    }
  }
]
```

| Parameter | Meaning                                                                                       |
| --------- | --------------------------------------------------------------------------------------------- |
| `name`    | What scenes call the outfit, without it its words. The name of one it has changes that one    |
| `words`   | The outfit as a script says it, see below                                                     |
| `over`    | What single garments go over, with its hair: an outfit by its name, else the usual clothes    |
| `clothes` | Instead of words: everything that is worn, items of the table [Clothes](#clothes)             |
| `hair`    | What is other about the hair in this outfit: a cut, a length, a colour                        |
| `show`    | Have it on in the scene itself too, to see it there; `{name: "usual", show: true}` takes back |
| `rename`  | Another name for the outfit `name`, in scenes and shots too                                   |
| `remove`  | Take the outfit `name` away: where it was worn it is the usual clothes again                  |

With `character` alone it answers what there is to wear, and in which scenes and shots.

`character.create`, `character.dress` and `character.update` take outfits too, by their names:
`"outfits": {"night": {"clothes": [{"item": "dress"}]}, "party": null}` changes or adds one and
takes the other away. Those that are not named stay. Names are told apart by their letters, of any
script, not by capitals: `Night` is `night`. An outfit that is worn in an
[approved shot](film-editing.md#approved-shots) cannot be taken away; the answer says in which one.

**Words.** Some outfits there is a word for. Colours, patterns and cloth said before it are taken
over (`blue striped pyjamas`, `a black suit`), the rest goes by the person: a dress or a suit for
`best clothes`, colours that differ from one to the next.

| Words                                         | What is worn                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| `pyjamas`                                     | A striped top with long sleeves and trousers, bare feet                      |
| `nightgown`                                   | A long, light dress, bare feet                                               |
| `dressing gown`                               | A wide coat over a light top and trousers, bare feet                         |
| `swimsuit`, `swimming trunks`                 | A tank top and shorts of one colour, bare feet                               |
| `winter clothes`                              | Coat, sweater, trousers, boots; scarf, beanie and gloves of one colour       |
| `rain gear`                                   | Raincoat, sou'wester and wellies over what is worn as a rule                 |
| `party dress`, `best clothes`, `suit`         | A dress with light shoes, or jacket, shirt and trousers                      |
| `summer clothes`, `sports clothes`            | T-shirt and shorts with light shoes                                          |
| `tracksuit`                                   | Hoodie and trousers of one colour with light shoes                           |
| `work clothes`                                | Dungarees over a T-shirt, boots, gloves                                      |
| `school uniform`                              | Jacket and shirt with a skirt, trousers or shorts                            |
| `space suit`, `armour`                        | Those of the presets `astronaut` and `knight`, with the helmet               |
| `a knight`, `a sailor` …                      | The clothes of a trade, as in [In words](#in-words)                          |
| `a red coat and boots`                        | Single garments, over what is worn and in place of what covers the same part |
| `without her hat`, `barefoot`, `in his socks` | What is worn, without that                                                   |
| `with her hair in braids`                     | What is worn, with another cut                                               |

What the wardrobe has nothing for (a crown, a mask, a tie) is told in the warnings; such things are
made and held or parented like any prop.

**The person** is the same in all of them: `character.update` with `skin`, `face`, `build` or `hair`
changes every outfit, with `clothes` the usual one. Each further outfit takes as long to build as
the figure itself, and makes the project larger by what is other in it: about half a figure.

### Work by hand

The parts of a character are meshes like any other. A nose can be sculpted, a shirt painted, the
weights round a shoulder smoothed, an expression added as a shape key, a brooch hung on a coat. When
the character is changed afterwards (another nose, more weight, one more outfit), that work stays:

- A part that comes out as it was made before is not touched. A painted shirt is the same one after
  another haircut, a coat the same one when its outfit gets another name.
- A part that is made anew has what was done by hand at the same place of the new mesh: how far it
  was sculpted, its colours, its weights, its shape keys. So it goes with a garment onto a taller or
  a heavier body. Where the new mesh lies somewhere else altogether, as long hair does in place of
  short hair, nothing is taken over.
- Its material, its modifiers and what hangs on it stay, and it stays hidden if it was. Keys on a
  coat's tails or a braid go along to the bones that have taken the place of theirs.
- What cannot go along is told in `warnings`: seams, material slots and shading of single faces
  where a part has other faces now, and a whole mesh whose vertices were added or deleted by hand.

### Creatures

`species` makes a creature that stands on two legs on a person's bones: it walks, sits, holds,
talks, wears clothes and feels with the same operators, poses and clips as a person, and every
expression works on its face.

Another `dog`, `cat` or `bear` is the animal on four legs that `desk.actor_add` makes. A DOG in a
script becomes that one (`film.script_breakdown`); it barks, sniffs and sits with the animal clips
of [the library](film-animation.md#the-motion-library), and its face does not speak. Somebody who
talks, holds things or wears clothes is a creature: make it with
`character.create {name: "Rex", species: "dog"}` and cast it with
`film.role {name: "DOG", actor: "Rex"}`.

| Species   | What it is like                                           |
| --------- | --------------------------------------------------------- |
| `cat`     | Ginger tabby, white paws, whiskers, long tail             |
| `dog`     | Hanging ears, a dark patch round one eye, white blaze     |
| `fox`     | White cheeks and throat, dark legs, tall ears, bushy tail |
| `bear`    | 1.7 m, heavy, round ears, pale muzzle and belly           |
| `rabbit`  | Long ears, front teeth, large feet                        |
| `mouse`   | 0.85 m, very large round ears, front teeth, thin tail     |
| `monster` | Small and round, horns, fangs, spots                      |

`skin` is the main colour of the coat. `coat` holds `second` (muzzle, belly), `dark` (stripes,
patches), `inner` (hollow of the ears), `nose` and `pattern` (`plain`, `pale`, `tabby`, `patches`,
`mask`, `spots`). A species brings its own height, build, eyes and brows; `build`, `face` and `eyes`
change them as they do a person's, `face.ears` the size of its ears. `kind` still tells the age its
postures have. Clothes are left out unless the spec names some.

```json
{
  "op": "character.create",
  "params": {
    "name": "Snow",
    "species": "fox",
    "skin": "#eef1f4",
    "coat": { "dark": "#8b98a6", "second": "#ffffff" },
    "clothes": [{ "item": "scarf", "color": "#3a5f9e" }]
  }
}
```

### What swings

Hair that hangs, a beard, the ears of an animal and its tail, a scarf, a coat, a skirt and a cape
have chains of bones. The armature lists them in its custom property `follow`, and `film.perform`
lets them swing after the body, scene by scene; outside a script `anim.follow_through {object}` does
([follow-through](film-animation.md#follow-through)). Without it they keep their shape and go with
the body; a skirt and a long coat then still lie down on the lap of somebody who sits. A coat over a
dress swings with it as one.

### Presets

| Presets                                                   | Who                                                             |
| --------------------------------------------------------- | --------------------------------------------------------------- |
| `ben`, `amara`, `tom`, `kara`                             | Grown-ups in plain clothes                                      |
| `mila`, `jun`, `otto`, `walter`                           | Two children, a toddler, an old man                             |
| `mira`, `grandpa`                                         | A girl in a yellow oilskin, an old fisherman with a white beard |
| `baker`, `sailor`, `gardener`, `astronaut`, `knight`      | People by their work                                            |
| `musician`, `detective`, `pupil`, `grandmother`, `keeper` |                                                                 |
| `finn`, `bruno`, `hazel`, `tabs`, `pip`, `rusty`, `grum`  | Fox, bear, rabbit, cat, mouse, dog and monster                  |

Fields given beside a preset change it: `{"preset": "tom", "build": {"legs": 0.3}}`. A list of
`clothes` replaces the preset's as a whole.

## Characters from other programs

A figure modelled and rigged elsewhere plays in the film as well. Bring its file in with its
skeleton (`import_model {rigs: true}` for glTF and VRM, any FBX; see
[Rigs from elsewhere](film-animation.md#rigs-from-elsewhere)) and make an actor of it:

```json
{ "op": "character.from_model", "params": { "model": "Ana", "height": 1.68 } }
{ "op": "desk.actor_move", "params": { "actor": "Ana", "points": [[2, -3, 0]], "frame_start": 24 } }
{ "op": "character.lipsync", "params": { "character": "Ana", "text": "There you are!", "frame": 60 } }
```

From then on it walks, sits, looks, holds, plays clips, is played from the script and talks with the
same operators as the film's own characters. Its meshes, materials and textures stay as they came;
its skeleton is the film's now, and its blend shapes are those the film's faces act with. The answer
says how tall it is, which bones of its own it kept, and what its face can and cannot do. In the
browser the Creator asks the same
([Figures from other programs](film-interface.md#figures-from-other-programs)).

| Parameter                | Default             | Meaning                                                                                  |
| ------------------------ | ------------------- | ---------------------------------------------------------------------------------------- |
| `model`                  | required            | The armature that was imported, or one of its meshes                                     |
| `actor`                  | a new actor         | An actor of the scene that becomes this model and keeps its keys, walks, holds and shots |
| `name`                   | the model's         | Name of the character                                                                    |
| `kind`                   | by its height       | `adult`, `man`, `woman`, `child`, `toddler` or `elder`: the postures it has              |
| `height`                 | the model's         | Height in metres; with `actor` it gets that of the actor                                 |
| `bones`                  | found by their name | Bones that have names nobody can guess: `{"hips": "Root_M", "hand.L": "Wrist_L"}`        |
| `face`                   | found by their name | The same for blend shapes: `{"blink.L": "shape_07", "jawOpen": "shape_12"}`              |
| `location`, `facing_deg` | where it stands     | Where its feet stand, and its heading                                                    |
| `pose`                   | `stand`             | Pose of the desk to start in                                                             |
| `habit`                  | by its kind         | How it walks and stands, see [Habit](#habit); `character.update` changes it later        |

**The body.** The figure has to be a person's: hips, head, and on both sides thigh, shin, foot,
upper arm, forearm and hand. Bones are known by the names of Mixamo, Ready Player Me, VRM and VRoid,
3ds Max Biped, Character Creator, Unreal, Unity, Blender and motion capture files; when one is
missing the operator says which, and `bones` names it. The film's own skeleton is then laid through
the joints of the model, whatever pose it was bound in (arms straight out, arms down), and each bone
keeps how far its flesh is from there. Bones that only twist a limb go into that limb; bones of
hair, skirts, ears and tails stay and [swing](#what-swings); others stay under their names. Fingers
a model does not have are not moved. A figure that is mirrored or stretched in the scene becomes
what it looks like there, with its left hand on its left; what hangs on no bone in its file goes
with the bone that is nearest. An animal, or a thing with joints, is no character: it is moved by
its own clips and by keys on its bones.

**The face.** Blend shapes become the [controls](#controls) of the face. Known are the 52 of ARKit,
the mouth shapes of speech (Oculus, VRM, VRoid), and the names of Mixamo, Character Creator and
Ready Player Me. Shapes for both sides at once are divided in the middle, a whole brow into its
inner and outer half, and what the jaw does in the shape of a sound is left to the jaw. Teeth, beard
and lashes that have shapes of their own follow the head. Jaw and eyes move with their bones where
there are some, else with the shapes that do the same; eyes without bones do not follow what a
character looks at, its head does. Shapes of which nothing is made stay under their names. What a
face lacks it does not do, and the answer lists it (`lacks`): a figure without any blend shapes and
without a jaw turns its head and its eyes, and its mouth stays shut when it talks. An expression of
which a face shows next to nothing is answered with a warning: let the body say it
(`character.stance`, a clip).

**Its clips.** Animations that came with the file stay clips of the project and go onto any figure:
`mocap.retarget {source: "Run", actor: "Ana"}`.

`character.update` is for characters of the film's own making: how a model looks is changed on its
materials and meshes. `character.dress` takes the model away and puts one of them in its place.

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
a wide flat prop lies on the open hand, a lantern, a bucket or a bag hangs upright by its handle,
and an umbrella, a broom or a flag is held by its stick (`hang`). A clip about something in the hand
(`drink`, `phone`, `read`, `eat`) moves the hand that holds it: the cup goes to the mouth. While a
hand holds something, `character.hands` does not show on it, and says so.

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

| Parameter | Default            | Meaning                                                                                                  |
| --------- | ------------------ | -------------------------------------------------------------------------------------------------------- |
| `from`    | the current frame  | Frame at which the eyes start                                                                            |
| `to`      | none               | Frame at which it looks ahead again                                                                      |
| `eyes`    | true               | Turn the eyes                                                                                            |
| `head`    | true               | Turn the head too: true all the way, a number (0 to 1) the share of the way it takes, false for a glance |
| `blink`   | with eyes and head | Blink on the way                                                                                         |

The eyes jump in 2 frames, the head starts 2 to 3 frames after them and takes 8, and the lids go
with the eyes. The look follows a target that moves, and of a swarm of lights its lamp. Eyes turn
36° to the side and 26° up or down at the most; the rest is the head's, which stops 110° round from
the chest: what lies farther behind needs a turn of the body (`desk.actor_face`), and the result
says so. While a hand is on the head (a phone, a face in the hands) the eyes look and the head stays
with the hand. `head: 0.75` is how people look at what is not worth a turn: the eyes go farther than
the face; high up it keeps the chin down. A look at a place makes an empty there, which can be moved
and keyed.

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

### Tears

```json
{ "op": "character.tears", "params": { "character": "Mila", "amount": 0.4, "from": 110, "to": 260 } }
```

A drop wells up under the eye for a second, runs down the cheek in spurts in two or three seconds
and leaves a wet line, which dries in five.

| Parameter    | Default                           | Meaning                                                                   |
| ------------ | --------------------------------- | ------------------------------------------------------------------------- |
| `amount`     | 0.4                               | 0.1 a single tear now and then, 1 one after another, 0 takes them away    |
| `side`       | `BOTH`                            | `LEFT` or `RIGHT`: one eye only, the character's own side                 |
| `from`, `to` | the current frame, without an end | Scene frames of the first and of the last that wells up; that one runs on |
| `seed`       | 1                                 | Another number, other times                                               |

- The drops and lines are the object `<name>.Tears` with a `TEARS` modifier and a material of its
  own. Their way is stored as places on the mesh of the face, so they stay on the skin whatever the
  face does, in every picture and in the viewport. The frame alone says where they are.
- Another call replaces them; a character that is changed (`character.update`) keeps them on its new
  cheeks. A mesh of the head that was edited by hand needs another call.
- They come without a feeling: `character.expression` with `sad` or `crying` makes the face.
- A figure from another program weeps too when its head is where a person's is; otherwise the
  operator refuses.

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

**A recorded face** comes in as the blend shapes of an FBX file: its take plays on the figure of
that file, which `character.from_model` makes an actor of the film. No operator puts a face recorded
by itself, as a table of ARKit values, onto another figure; `character.expression`,
`character.lipsync` and keys on the shape keys above are the ways there.

## How a character fits the desk

- **Bones.** The armature has the 22 bones of the desk's mannequins under the same names, then the
  bones of the fingers (`index.1.L` to `index.3.L`), then helpers, and the bones of the face: `gaze`
  and `eye`, `lid_upper`, `lid_mid` and `lid_lower` on each side, `jaw`, and `breath` in the chest;
  last the chains of what swings (`hair_side.1.L`, `tail_swing.1`, `scarf_…`).
- **Helpers.** `deltoid`, `elbow`, `buttock` and `knee` follow half of the turn of their joint with
  a Copy Rotation constraint, which keeps the limbs round when they bend. They need no keys, and the
  desk never sets any on them or on bones added by hand.
- **Poses fit the body.** Arms hang clear of a broad trunk; folded arms, a hug, carrying, hands on
  the hips and hands in the lap are solved to the chest, the waist and the thighs the character has.
- **Parts.** The skin, the head (with brows, lashes, lips, teeth and tongue), the eyes, the hair and
  every garment are meshes of their own, children of the armature. The skin under clothes is left
  out.
- **In one set only.** A character plays in every scene of the film. To have one that belongs to a
  single place (a shopkeeper, a double far out in a boat), select it and move it to the collection
  of the set with `object.move_to_collection`: its parts go along, and only the shots of that set
  show it. For cameras and checks of all other shots it is not there either.
- **Copies and goodbyes.** `object.duplicate` of a character (its armature selected) copies body,
  clothes and hair along and gives a second one, independent of the first. `object.delete` takes
  them all away. Who looked at it then has constraints without a target: they do nothing, the
  picture reports them as errors, and a new `character.look_at` takes their place.
- **Briefs.** `desk.update_from_brief` gives mannequins and store figures new looks and leaves
  characters alone: `character.dress` and `character.update` change those.

The spec is stored with the armature (its custom property `film_character`), every part names itself
in `character_part`. The same spec always gives the same meshes.

## Cost

At `detail` 1 a dressed character with strands has 34,000 to 78,000 vertices (0: 22,000 to 61,000,
2: 53,000 to 110,000; creatures with fur have the most) and takes two to five seconds to build. With
sculpted hair it has 23,000 to 45,000 (0: 11,000 to 25,000, 2: 42,000 to 80,000). Dots cost the
most: up to 30,000 faces on a long coat. Posing, shaping and binding takes about 5 milliseconds a
frame for each character that moves, 60 for twelve of them. The shape keys of the head are 3.4
megabytes of the saved project (0: 2.2, 2: 5.4), with a full beard or fur up to 9; sculpted 2.6 (0:
1.4, 2: 4.6). Use `detail` 0 for crowds and whoever stays small in the picture.

Strands cost a film picture about a quarter more time in a close-up, up to four tenths with two
heads close to the camera, and about a tenth in a medium shot of two. In an empty scene, where
nothing else is drawn, it is up to six tenths. Ten characters with strands take 390 megabytes of
memory in the open project, with sculpted hair 230; the saved project has 136 instead of 78.

## Limits

- The skin has no wrinkles; tears and sweat are not part of the face.
- The skin over the eyes follows keyed eyes exactly; under a look far up it can show a small fold in
  an extreme close-up.
- Cues made from a `text` know letters, not pronunciation. Sounds with cues of their own are better.
- `desk.actor_look_at` turns the head without the eyes.
- Fur is the same length on every creature of a kind; no dial changes it. Collars, pompons and the
  desk's four-legged animals have none.
- From behind in flat light fur on a smooth back shows as soft spots more than as single hairs.
- A short sleeve shows a sharp crease under an arm that is stretched forward.
- What swings is made for the movement there is; after a change `film.check` says `swing_outdated`.
- Whiskers throw thin shadows on the face in hard light.
- Hands hold one prop each. A prop in both hands follows the one it was given to; the other is
  pinned to it (`desk.actor_hold` with `both_hands`, [Contacts](film-animation.md#contacts)).
- A cape and long hair lie on the ground and on a seat only once they swing (`film.perform`,
  `anim.follow_through`); walls and things they go through. Long skirts keep their round form when
  somebody crouches or lies.
- A knee can come through a coat or a skirt when somebody kneels or runs. `anim.fix_surface` with
  `cover` lays the cloth over it for those frames ([Surfaces](film-animation.md#surfaces)).
- Creatures stand upright. Animals that go on four legs stay the desk's own, without acting faces.
