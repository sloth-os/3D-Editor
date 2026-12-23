# Animating

Keyframes, handles and easing, clips and the tracks that play them, poses and a pose library, motion
capture, retargeting, and motion that follows by itself. Code: `packages/core/src/clips` and
`packages/core/src/anim`; operators: `action.*`, `nla.*`, `mocap.*` and the animation tools of
`anim.*` and `pose.*`.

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
  values.
- Bones of a clip that a rig does not have do nothing; the tool that places the strip names them.
- Materials have no clips: their curves stay on the material.
- Other tools read clips as they read keys: rigid bodies pushed by a clip, desk bakes, the layout
  checks, inserted and deleted scene time, renamed bones, glTF export (sampled) and the scene
  summary (`clips`). Library units carry no animation.

## For other parts of the program

`packages/core/src/clips` exports, besides the operators:

| Function                                            | Gives                                                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `actionFromFCurves(doc, object, from, to, options)` | A clip of the object's own keys, exact. Data only: `doc.addAction(clip)` stores it               |
| `bakeAction(doc, object, from, to, options)`        | A clip of what the object shows, one value a frame                                               |
| `mirrorAction`, `reverseAction`, `scaleAction`      | A clip changed as a whole                                                                        |
| `placeStrip(doc, object, action, options)`          | Puts a clip on an object as `nla.strip_add` does, and says what to warn about                    |
| `pushDownKeys(doc, object, options)`                | The object's keys as a clip on a track                                                           |
| `clipMotions(doc, match)`                           | What strips move, and between which frames: for whoever goes through the F-curves to find motion |
| `hiddenChannels(doc, object)`                       | The keys that hide strips                                                                        |
