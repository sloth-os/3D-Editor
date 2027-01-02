# The interface for making a film

The workspaces of a film's steps, the panels in them, and the time canvas on which keys, shots and
strips are moved. Code: `apps/web/src/ui` (workspaces, panels, `apps/web/src/ui/time`),
`packages/core/src/anim` (what the rows of a time editor are made from), `apps/web/src/stage` (the
panels for characters, faces, sets, effects, light and the look, and Pose Mode).

Part of [making an animated film](film.md).

## Workspaces

The tabs at the top follow the way a film is made, from left to right; on a phone they are a list. A
workspace chooses the tab the area under the viewport opens on, the panels in the right column and,
where it helps, how the viewport looks. Everything else stays where you put it.

| Workspace | For                                            | Below the viewport                                             | Right column                                                   | Entering it                          |
| --------- | ---------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------ |
| Story     | The script and what it needs                   | Sequence, Timeline, Assets, Media, Info                        | **Scene**, Steps, Director (Shots)                             |                                      |
| Director  | Blocking: actors, cameras, shots               | every tab, opens on Sequence                                   | Director                                                       |                                      |
| Layout    | Building and placing                           | every tab, opens on the Timeline                               | Sets, **Properties**                                           |                                      |
| Modeling  | Shapes                                         | every tab, opens on the Timeline                               | Properties                                                     |                                      |
| Shading   | Materials                                      | every tab, opens on the UV Editor                              | Surfaces, **Properties**, Paint                                | Material Preview                     |
| Character | Bodies, faces, clothes, poses                  | Dope Sheet, Graph Editor, Clips, Timeline, Assets, Info        | Properties, Director, Creator, Face, **Pose**, Motion, Weights |                                      |
| Animation | Keys and curves                                | every tab, opens on the Dope Sheet                             | Properties, Face, **Pose**, Motion                             |                                      |
| FX        | Particles, weather, simulations                | Timeline, Dope Sheet, Info                                     | **Effects**, Properties                                        |                                      |
| Lighting  | Light and the look of the picture              | Timeline, Dope Sheet, Media, Info                              | **Look**, Light, Properties                                    | Rendered, the shot's camera and look |
| Edit      | The cut, sound, titles                         | **Edit**, Mixer, Timeline, Sequence, Assets, Dope Sheet, Media | **Clip**, Steps, Director (Shots), Review                      | The film                             |
| Deliver   | Checks and the finished file                   | **Edit**, Sequence, Info, Diagnostics                          | **Export**, Review, Properties (Render), Steps                 | The film                             |
| Scripting | The console and the log of what the editor did | every tab, opens on the Console                                | Properties                                                     |                                      |

Three workspaces have pages that stand in place of the viewport, on tabs above it:

| Workspace | In place of the viewport                                                                   |
| --------- | ------------------------------------------------------------------------------------------ |
| Story     | **[Script](#the-script)**, [Boards](#the-boards), [Voices](#recording-the-voices), 3D View |
| Edit      | **Picture**, [Overview](#the-overview)                                                     |
| Deliver   | **Picture**, [Finished Films](#finished-films), [Overview](#the-overview)                  |

- What entering a workspace changes in the viewport is put back when you leave it for another one,
  except what you changed yourself in the meantime. Shading's Material Preview stays.
- The camera view is entered only when the scene has a camera.
- **Tools** stands in the right column of Story, Layout, Character, FX, Lighting, Edit and Deliver.
  **Media** is a tab below the viewport in Story, Shading, Lighting and Edit.
- Tabs that do not fit scroll sideways; the active one is always scrolled into view.
- **On a phone** (760 pixels wide or less) the workspaces are a list in the top bar, and what a wide
  screen has in the right column, the Outliner and the workspace's panels, are tabs below the
  viewport. They open to about half the screen; drag the edge above them for another height.

`screen.workspace_set {name}` switches from a script or over MCP (`editor_command`).

## A new film

**New Film…**, on the first page and in the File menu, makes a whole film of a story in one go
(`film.quickstart`): four ready stories, or **My own story**, which begins with an empty script.

- **Make** says how far it goes: the film with places, people, cameras, acting, light and sound; the
  shots alone; or the script. Style of cutting, look and textures on everything are chosen with it.
- It is made in a project of its own, in the background; the card at the lower edge says what it is
  at. Then the Edit workspace shows the film, and everything in it can be changed by hand.
- **Make the film…** on the script page does the same with the script that stands there. What the
  project has already stays: a role that has an actor keeps it, a scene with a set keeps that.

### Steps

**Steps**, in the right column of Story, Edit and Deliver, and **Steps of a Film** in the Help menu,
say how far the film is and what comes next: the script, the people, the places, the shots, the
voices, the acting, the light and so on, in the order that works, each with what it has and what it
lacks. What the film has nothing for, such as voices where nobody speaks, is left out.

- **Next** stands at the first step the editor can go on with. One that only you can do, such as a
  thing in somebody's hand that no library has, keeps no other waiting.
- The name of a step opens the place where it is done by hand.
- **Make it** lets the editor do the step for the whole film, in the background, each operator of it
  one step of the undo; what is there already stays. Where it has to know something first, such as
  the title, it opens the form.

An agent is told the same by `film_overview`.

## What takes long

Building a place, making shots of a script, acting, light for a whole film, textures for a whole set
and the like run in the background. The card at the lower edge names the operator and the part it is
at, and **Stop** gives it up: nothing has changed then. You can go on working meanwhile; what the
operator made is joined with what you changed, as one step of the undo. One such operator runs at a
time. The operator window, the panels and the menus all do it this way; a script in the Console
waits for its operators.

## Every operator by hand

What an agent does with an operator, a person can do too, without code: all operators have a form.

**F3** searches them. The best fit comes first, and before anything is typed the operators used
last. Enter runs the one chosen; one that needs settings opens its form instead. Shift+Enter, or
**…** at the end of the line, opens the form of any operator.

The **operator window** holds the form. It can be moved, and the viewport stays usable behind it, so
that an object can be selected while the form waits.

- An orange dot marks what has to be given. Everything else shows its default, or "Auto".
- A long form shows the usual settings first; type a word to find one among the others.
- Settings that name something of the project are lists to choose from: objects, characters, bones,
  shots, sounds, pictures, fonts, materials, collections, scenes of the script. The arrow beside the
  list takes what is selected in the viewport, the cross beside a location the place of the 3D
  cursor, the arrow beside a frame the current one.
- Lists have **Add** and a cross for each entry. Presets with a picture are shown as tiles.
- When the operator cannot run, the window says why, in words, and at which setting.
- **Run** (Ctrl+Enter) does it and tells what came of it. Change a setting then and the result
  changes in place, as one step of the undo, for as long as nothing else was done. Opened again, the
  form goes on with the same run.

### Tools

The panel **Tools** has the operators of the workspace's step, with the settings one sets by hand
most and names from the craft; **All settings…** opens the operator window with the rest. What is
selected in the viewport is filled in. Rows whose operator the editor does not have are left out.

| Workspace | Groups                                |
| --------- | ------------------------------------- |
| Story     | Script to shots, Voices, Look it over |
| Layout    | Sets, Characters                      |
| Character | Characters, Faces and hands, Acting   |
| FX        | Effects, Cloth, water, ropes          |
| Lighting  | Look, Light and sky, Textures         |
| Edit      | Titles, Sound and music, Voices       |
| Deliver   | Look it over                          |

### An example: a campfire at the 3D cursor

1. Open **FX**. Under **Effects** open **Add an effect**; **Preset** is Campfire.
2. Press the cross beside **Location**: the fire is to burn at the 3D cursor. Press **Add**.
3. Set **Intensity** to 1.5: the same fire burns higher. Ctrl+Z takes it away as one step.

## Bringing files in

Drop files anywhere on the page, or use **File**, **Import…**; several at once are fine.

| Files                                | Become                                               | Largest | Operator                |
| ------------------------------------ | ---------------------------------------------------- | ------- | ----------------------- |
| .glb .gltf .vrm .fbx .obj .stl .ply  | objects of the scene, figures with their skeletons   |         | `import_scene.gltf` …   |
| .png .jpg .webp .gif .avif .bmp      | a picture for surfaces, the sky and the edit         | 32 MB   | `texture.image_import`  |
| .hdr .exr                            | the light of the world: a round picture of a place   | 128 MB  | `world.environment_set` |
| .wav .mp3 .ogg .opus .flac .m4a .aac | a sound                                              | 48 MB   | `sound.import`          |
| .ttf .otf .ttc .woff                 | a typeface for titles                                | 32 MB   | `film.font_import`      |
| .fountain .txt                       | the film's script, in place of the one before        | 4 MB    | `film.script_set`       |
| .srt .vtt                            | the film's subtitles, in place of those before       | 4 MB    | `film.subtitles`        |
| .cube                                | a look-up table for the look                         | 12 MB   | `look.lut_import`       |
| .mp4 .mov .m4v .webm, a moving .gif  | [a moving picture](#moving-pictures), with its sound | 8 GB    | `film.movie_add`        |
| .zip, five numbered pictures or more | a moving picture, or finished shots                  | 8 GB    | `film.movie_add`        |

- A figure with a skeleton keeps it, its blend shapes and its clips; the Creator makes an actor of
  it ([figures from other programs](#figures-from-other-programs)). An FBX file with motion and no
  mesh becomes a clip.
- On the edit timeline a sound or a picture lands at the frame under the pointer; the file and its
  strip are one step of the undo. Pictures stand three seconds.
- PNG and upright JPEG files are kept as they are. Other pictures, and photographs that were taken
  with the camera turned, are made into PNG; of a moving WebP or PNG its first picture is taken.
- A .txt file is a script when it has a scene heading ("INT. KITCHEN - DAY"). Texts may be UTF-8,
  UTF-16 or what older Windows programs write.
- Subtitles lie over the shots: the film needs one before them. Styles and positions of the file are
  left out.
- A file that is too large, empty or of a kind the editor does not take is refused with a sentence
  that says what to do. WOFF2 fonts are not read: use the font's .ttf, .otf or .woff file.

### Moving pictures

The server takes a film apart into its pictures, so it has to be within reach; the page brings the
result into the project as one undo step, with the sound as a sound of its own. Dropped on the edit
timeline, the film lies there as a clip with its sound under it.

Numbered pictures, dropped together or in a ZIP archive, open a window first. It asks what they are:

- **A moving picture**: its name, and how many pictures a second it has. The film's own rate is set.
- **Finished shots**: each row of pictures goes back to the shot it is named after
  ([a shot finished elsewhere](film-editing.md#a-shot-finished-elsewhere)). Under **Look** you say
  whether they are finished, or light that still goes through the look of the shot.

| Where                          | What it does                                                        |
| ------------------------------ | ------------------------------------------------------------------- |
| **Media**, **Moving**          | Lists them; move the pointer over one to go through it              |
| **To film**                    | Lays it at the playhead as a clip                                   |
| **On a screen**                | Shows it on a thing of the scene: a television, a telephone, a wall |
| **Add**, **Moving picture**    | The same from the edit timeline, or another shot inside of this one |
| **Add**, **Split screen…**     | Two to four shots side by side                                      |
| **Clip**, **Finished picture** | Gives a shot its finished pictures, and the drawn shot back         |

A shot with finished pictures has a small blue frame on its clip. The frame turns orange, with an
exclamation mark, when the shot was changed after they went out; **Clip** says what changed.
**They still fit** settles it, **Draw the shot** shows the scene again.

The page plays small copies, at most 640 pixels wide; exact frames and the finished film take the
full pictures. A frame that shows several shots at once cannot be drawn by the viewport, which has
one camera: the film's renderer draws it beside, and the viewport says so until it is there. The
same goes for finished pictures in light, which the look of the shot goes over; while they play,
their small copies show without it. **Preview** draws a whole stretch ahead and plays it smoothly.

## The media browser

**Media** shows the pictures, moving pictures, sounds and fonts the project carries, each with a
preview, its size or length, and what uses it (point at it for the whole list). Click a sound to
hear it, a name to change it. **To film** lays a sound or a picture at the playhead, **On surface**
puts a picture on a material, **New title** makes a title in the font. What is used cannot be
removed; **Remove unused** takes out everything else of the kinds shown and says how much smaller
the project becomes. The undo brings it back.

Scripts and agents do the same with `film.media {kind?, unused?}` and
`film.media_set {item, name?, credit?, remove?}`.

## Time

The Timeline and the Dope Sheet are drawn on the same time canvas and share their place in time:
zoom into a shot in one, and the other shows it too. So do the panels of later film steps.

| To                     | Mouse                                        | Touch                        | Keys                             |
| ---------------------- | -------------------------------------------- | ---------------------------- | -------------------------------- |
| Move the current frame | drag on the ruler                            | drag on the ruler            | ← →, on the ruler also Home, End |
| Zoom at the pointer    | Ctrl + wheel, or pinch on a trackpad         | pinch                        | + and −                          |
| Move along the time    | Shift + wheel, wheel sideways, middle button | drag with one or two fingers |                                  |
| Scroll the rows        | wheel, middle button                         | drag with one finger         |                                  |
| See the whole range    | double click on the ruler                    | double tap on the ruler      | Home                             |

In the Timeline, which has no rows, the wheel alone zooms. While the animation plays and the current
frame leaves the picture, the view turns the page.

The ruler counts in frames, in seconds or in timecode; the button at the right of the header changes
it (kept for this browser). It shows the scene's frame range, the shots of the cut with their names,
and the markers: those of the scene, and those of the film (a beat of the music) at the scene frame
that shows them. A double click on a shot's name fits the view to the shot.

## Timeline

Playback, the current frame, auto keying and the frame range, and the keys of the selected objects
with everything that belongs to them: their data, their materials and their bones. The [pins](#pins)
of chosen figures lie as bars under the keys.

## Dope Sheet

One row for each animated thing, so that a movement can be retimed as a whole or key by key.

| Row                 | Holds                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| Summary             | Every key below it: moving one there moves a whole pose, whatever it is made of                  |
| Object              | Everything that belongs to the object                                                            |
| Transform           | Location, rotation, scale, colour, visibility                                                    |
| Bone                | One row for each animated bone, in the order of the armature, closed at first                    |
| Modifiers and so on | Modifiers, constraints, particle systems, the force field, custom properties (a face's controls) |
| Data                | Shape keys, the light, the camera, the curve                                                     |
| Material            | One for each material of the object                                                              |
| World               | The world, with Only Selected off                                                                |

A purple mark on a row means that a driver sets it (its keys do nothing); a muted curve is dimmed. A
row shows a key where any of its channels has one; where keys lie closer than they can be drawn they
become a bar.

**Selecting.** Click a key (Shift adds it or takes it out), drag over an empty place to draw a box
(Shift adds, Ctrl takes away), click a row's name for all of its keys, press A for every key and
Alt+A for none. With a finger: tap a key; hold it for half a second to add it to the selection, or
hold an empty place and drag to draw a box.

**Moving.** Drag a selected key: all selected keys move by whole frames and stop at the current
frame, at markers, at the ends of shots and at other keys when they come near; Ctrl (or ⌘) moves
them freely between frames. Alt + ← → moves them by a frame, with Shift by ten.

**Scaling.** Two or more selected frames have a bar over them, with a handle at each end. Drag a
handle to stretch or squeeze the time between the keys about the other end; drag the bar to move
them. The fields **From** and **To** in the header do the same with numbers.

Escape ends any drag without a change. A drag is one operator and one undo step when it is released,
nothing before.

| Operator                | Parameters                                                                                     | What it does                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `anim.keyframes_move`   | `keys` [{`fcurve`, `frame`}], `delta`, `scale` (1), `pivot`, `round` (false)                   | Moves keys in time: scaled about `pivot` (their first frame unless given), then by `delta`; `round` puts them on whole frames |
| `anim.keyframes_remove` | `keys`                                                                                         | Deletes them                                                                                                                  |
| `anim.keyframes_edit`   | `keys` [{`curve`, `frame`, `interpolation`}] and more ([film-animation.md](film-animation.md)) | How the chosen keys lead to the next one: the buttons Linear, Bezier, Constant                                                |

Keys that come to lie on a key which is not moved replace it. Moved keys that land on the same frame
become one with their mean value. Handles set by hand stretch with the time.

### An example: a wave that is too slow

1. Select the actor and open the Animation workspace. In the Dope Sheet, open the row of the actor;
   its bones are listed below it.
2. Hold Shift and click the names of the upper arm, the forearm and the hand: all of their keys are
   selected.
3. Drag the right handle of the bar over the keys to the left until **To** reads the frame at which
   the hand should rest. The wave plays faster, from the same first frame.
4. Look at it in the shot: double click the shot's name on the ruler, then press Space.

The same from a script or over MCP:

```js
const keys = doc
  .listFCurves(actorId)
  .filter((c) => /bones\["(UpperArm|Forearm|Hand)\.R"\]/.test(c.path))
  .flatMap((c) => c.keyframes.map((k) => ({ fcurve: core.fcurveKey(c), frame: k.frame })));
ops('anim.keyframes_move', { keys, scale: 0.7, round: true });
```

## Pose Mode

The Character and Animation workspaces open on the panel **Pose**. Click any part of a character,
then **Pose** (Ctrl + Tab in the viewport): its bones show over the picture, drawn as limbs, circles
for hands, feet and hips, and pins for fingers.

| To                    | Mouse                                              | Touch                       | Keys                                                                       |
| --------------------- | -------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------- |
| Choose a bone         | click the bone or that part of the body            | tap it                      | A all, Alt + A none, Ctrl + I the others, \[ and \] parent and child       |
| Choose several        | Shift + click, or a box                            | the figure in the panel     | Shift + M the other side                                                   |
| Move, turn, scale     | drag a bone; the gizmo of the tool Rotate or Scale | choose a bone, then drag it | G, R, S; then X, Y or Z for the bone's axis, again the world's, again none |
| Give an exact value   |                                                    | the panel                   | a number while it moves, then Enter                                        |
| Key the pose          | **Key pose**                                       | **Key pose**                | I; Alt + I deletes the keys at this frame                                  |
| Copy, paste, mirrored | the buttons under **Keys**                         | the buttons under **Keys**  | Ctrl + C, Ctrl + V, Ctrl + Shift + V                                       |
| Back to rest          | the menu **Pose**                                  | the menu **Pose**           | Alt + G location, Alt + R rotation, Alt + S scale                          |
| Leave without change  | right click while it moves                         |                             | Escape while it moves; Tab leaves Pose Mode                                |

- **Hands and feet** lead their limb: drag a hand and the elbow follows, turned the way it was; the
  hand keeps its own direction. What is chosen as a hand counts for its arm when it is keyed, copied
  or mixed.
- **The hips** move the body while the feet stay where they stand. **Stays in place** says which
  hands and feet do.
- **Other bones** are led by their tip; the wheel makes the chain that follows longer or shorter.
- **Auto key** stores every change as a key at the current frame. Without it, a pose without keys is
  only stored, and one with keys is keyed where they are. A bone keyed for the first time also gets
  a key at the pose before, so that it leaves that one.
- Whatever moves is one step of the undo, however many bones take part, and what the viewport shows
  during a drag is what is stored.

**Between poses** is the slider of the in-between: at 50 % the pose at the current frame is halfway
between the key before and the key after, at 80 % closer to the next; beyond the ends it goes past
them.

**Pose library** holds the poses the character knows, and the shapes of its hands, as small
pictures. A click takes a pose; dragging sideways on a card mixes it in by as much as the hand goes.
With bones chosen only those take it: a waving arm over a sitting body. **Save** keeps the pose of
now under a name, as a clip of one frame with the tag `pose`, in this project.

### Pins

A hand on a table, a foot on a step, the seat on a chair: what is to stay in place through the
picture is pinned ([film-animation.md](film-animation.md), "Contacts"). In the panel **Pose**, under
**Stays in place**:

1. Bring the hand there, and go to the frame at which it gets there.
2. **Pin it here**. It holds from this frame to the end of the shot (without shots: for two
   seconds). **Held to** names a thing near by instead of the place: the pin goes along with that.
3. Go to the last frame and press **Until …**.

Every pin stands in the list with its first and last frame as numbers to type or to drag; its name
goes to it, the cross lets go. The switches above the list are for posing only: what stays while the
hips move.

| To                     | Timeline, and under the figure in the Graph Editor | Viewport, in Pose Mode                                 |
| ---------------------- | -------------------------------------------------- | ------------------------------------------------------ |
| Choose a pin           | click its bar                                      | click the head of its mark; with a finger tap it       |
| Hold at another time   | drag the bar, or Left and Right                    |                                                        |
| Hold longer or shorter | drag an end, or Shift with Left and Right          |                                                        |
| Hold at another place  |                                                    | drag the mark, with X, Y, Z or a number while it moves |
| Let go                 | Delete, or the cross beside its name               |                                                        |

Left is blue, right is red, the hips are yellow. The bars belong to the chosen figures; the viewport
shows marks for the pins that hold at the current frame. Each drag is one `anim.pin_update` when it
ends.

### Corrections

A take of motion capture, a walk, a scene that was acted: the motion is right, but the shoulders are
too high, or an elbow goes through the coat for five frames. Keys would hide the clip on that bone
for the whole film. A correction lies **on top** instead, for the frames it is for, and leaves the
motion as it is ([film-animation.md](film-animation.md), "Corrections").

The button **On top**, beside **Auto key** in the panel **Pose**, says where a change of the pose
goes. It is on by itself when a clip moves the chosen bones; press it to decide otherwise. While it
is on, everything that changes the pose lays or changes a correction: a drag, the gizmo, a pose of
the library, **Paste**, **Between poses**.

1. Go to the frame where it shows, choose the bones, drag them where they should be.
2. The panel **Corrections** has a new one in its list, named after what was held. It holds through
   the shot, without shots for half a second to both sides. For five frames in which an elbow comes
   through choose **A moment** first, or drag its bar shorter.
3. Play. What else you change now goes into the same correction, at all its frames; **Into** names
   another one, or a new one.

| To                           | Panel **Corrections**                                               | Timeline, and under the figure in the Graph Editor |
| ---------------------------- | ------------------------------------------------------------------- | -------------------------------------------------- |
| Choose one                   | click its name                                                      | click its bar                                      |
| Hold at other frames         | its first and last frame, to type or to drag                        | drag the bar or an end of it, Left, Right, Shift   |
| Come and go more softly      | **Comes, goes**, in frames                                          |                                                    |
| See it weaker, or stronger   | **Amount**; the viewport shows it while you drag                    |                                                    |
| See the motion without it    | the eye                                                             |                                                    |
| Make it change in its course | **Set here**, then change the pose: a diamond in the bar            |                                                    |
| Take back what it does       | the cross: all of it. **Rest** (Alt + R, G, S): of the chosen bones |                                                    |

With **On top**, I is **Set here**: from then on the frames that are set keep what they have, and a
change is for the current frame alone. Alt + I takes what was set at this frame away again. The
motion under a correction can be changed at any time, also by acting the scene anew; when it is
quite another one at the frames that were set, the panel says so, and the checks of the film do.

#### Surfaces by hand

The pose is right, and still a knee comes through the coat of somebody who kneels down. The part
**Surface of** in the panel **Corrections** corrects the surface of one of the figure's meshes for
some frames ([film-animation.md](film-animation.md#surfaces), "Surfaces"). It begins with the
garment that is worn over the others; choose another part in the list.

- **Lay over the body** lays it over what comes through it, at all frames round this one where
  something does. **and things beside it** keeps it clear of the things next to the figure too, as
  the stool somebody sits on. It takes a few seconds, and the line at the foot of the window shows
  how far it is; the brushes wait until it is done. Pressed again it lays the garment anew, after
  the motion was changed. Where a brush has been at work on it the garment is laid over that, in a
  correction of its own.
- **Brush** works on it in the viewport, and what you see while drawing is what the film shows:

| Brush                    | Keys | What a stroke does                                                       |
| ------------------------ | ---- | ------------------------------------------------------------------------ |
| **Push**                 | P    | pushes the surface out; with Ctrl, or the other end of a pen, in         |
| **Grab**                 | G    | takes it along with the pointer                                          |
| **Smooth**               | O    | evens it out, as a crease or a sharp edge; so does Shift with the others |
| **Size**, **strength**   |      | F and Shift + F over the viewport, or in the panel; [ and ] for the size |
| Put the brush down again | Esc  | the bones can be chosen and dragged again                                |

A stroke goes where a change of the pose would go: into the correction that **Into** names, for as
long as it holds, or for **A moment** only. It is undone like everything else. With **Set here** a
surface can have another shape at another frame, and goes over from one to the other. What is folded
in at a hem, buttons, pockets and cuffs go along with the cloth they lie on; of a head of hair every
lock in the ring does. Where something else stands before the surface, and beside the figure, a drag
turns the view, as without a brush.

**Seen in the viewport** switches on the ghosts of the poses before (blue) and after (orange), by
keys or by frames, and the paths of the chosen bones or objects with a dot for each frame: dots
close together are slow. **On twos** holds each pose for two frames
([film-animation.md](film-animation.md)).

## Texture Paint

A brush on the surface itself, whatever pose it is in. Click a mesh, then choose **Texture Paint**
in the list of modes over the viewport, or **Paint** in the panel **Paint** of the Shading
workspace. The viewport changes to Material Preview while the mode is on, because colours are only
seen there, and goes back when you leave it.

The first time a mesh is painted its surface is unwrapped; that takes up to some seconds for a head
or a coat, and the bar says so. The ring lies on the surface where the brush will paint; the thinner
ring inside is the part that is fully covered.

| To                         | Mouse or pen                                   | Touch             | Keys                            |
| -------------------------- | ---------------------------------------------- | ----------------- | ------------------------------- |
| Paint                      | drag over the surface                          | one finger        | B takes the brush               |
| Turn, move, zoom the view  | the middle button, the wheel; drag beside it   | two fingers       |                                 |
| Change the size            | the slider **Size**                            | the slider        | F, move sideways, click; [ or ] |
| Change the strength        | the slider **Strength**                        | the slider        | Shift + F                       |
| Erase                      | the eraser; the other end of the pen           | the eraser        | E; Ctrl while painting          |
| Even colours out           | the drop                                       | the drop          | Shift while painting            |
| Drag colours along         | the wave                                       | the wave          |                                 |
| Take a colour              | the pipette, then the surface                  | the pipette       | S over the colour               |
| Go back to the last colour | the round button beside the colour             | the round button  | X                               |
| Fill                       | the bucket: a piece, a material, or everything | the bucket        | K                               |
| Paint both sides           | the mirror                                     | the mirror        | M                               |
| Leave                      | the list of modes                              | the list of modes | Tab                             |

- A stroke is one step of the undo. What is seen while the brush moves is what is stored, and what
  the film shows. Undoing it takes back only its own pixels, however large the picture is.
- **Another mesh** under the brush becomes the active one: a whole character can be painted part by
  part without leaving the mode.
- **A second finger** says that the first was not meant to paint: what it has drawn is taken back
  and the view moves. After a pen has touched the screen, fingers only move the view.
- **Pen pressure** changes the size, the strength, or both; the panel has the switches.
- **Colours** holds the colours of the project, those painted with first, then those of the
  materials.
- Going over a place again with Soften or Smear changes it further. With the other brushes a stroke
  covers a place once, as strongly as the strongest touch, however often it crosses itself.

The panel **Paint** has what the bar leaves out: Mix, Darken or Lighten, a grain like chalk, what
the bucket takes, and two rows of small pictures. **Lay on** covers a part of the mesh without a
brush, in the colour in use and as strongly as the brush: what looks up, the lower edge, hollows,
edges, patches, or a gradient to the previous colour (`texture.paint_fill`,
`texture.paint_gradient`). **Bake** writes shade, grime, wear or the light of the scene into the
painting (`texture.bake`), in the background. What painting means and its operators:
[film-textures.md](film-textures.md#painting).

## Weight Paint

Which bones a skin follows, painted on the figure as it stands. The mode is in the mode list for a
mesh that follows a skeleton; the Character workspace has the **Weights** panel beside it.

The mesh shows the weights of one bone: dark blue 0, green a half, red 1, grey what no bone holds at
all. The skeleton is drawn over it, the bone being painted in orange.

| To                           | Mouse and pen                                       | Touch                  | Keys       |
| ---------------------------- | --------------------------------------------------- | ---------------------- | ---------- |
| Take a bone                  | the list in the bar or the panel; the bone tool     | the same; tap the bone | S under it |
| Paint, add, subtract, smooth | the tools; Ctrl takes away, Shift smooths           | the tools              | B, A, D, O |
| Set size and strength        | the sliders                                         | the sliders            | F, Shift+F |
| Paint both sides at once     | **Mirror X**: Arm.L here is Arm.R there             | the same               | M          |
| Reach through the limb       | **Through**: also what lies behind                  | the same               | T          |
| Let the other bones share    | **Sum 1**: the weights of each vertex stay 1        | the same               | N          |
| Bend the bone while painting | **Bend** turns it; the letter says about which axis | the same               |            |
| Put it straight again        | click the value, or **Straight**                    | the same               | Alt+R      |

- Beside the brush stand the number of the vertex under it and its weights, the largest first; while
  the brush is down only the weight of the bone being painted.
- The bend is only shown: the pose of the figure stays what it was. The skin follows when the brush
  is lifted.
- The Weights panel lists the bones with the number of vertices each holds. A lock keeps a bone's
  weights as they are while others are painted. It also smooths a whole skin, copies one side to the
  other, keeps the four strongest bones of each vertex, makes the sums 1, and binds a mesh that has
  no weights yet.
- A stroke is one `object.vertex_group_stroke` and one undo step, vertex for vertex what was shown.

## Mesh Edit Mode

Props and sets by hand: knife, bisect, loop cut, slides, inset, bevel, rip and the others follow the
mouse or a finger and show their result before it is stored. Tools, keys, menus and an example are
in [modelling.md](modelling.md#by-hand).

## Armature Edit Mode

Bones by hand, at rest: joints are taken hold of and dragged. Tab begins and ends it for a skeleton,
or **Edit Skeleton** in the mode list. While it is on, the figure is shown at rest; its pose and its
keys stay as they are.

The left side of the body is drawn blue, the right red, the middle yellow, the active bone orange. A
dashed line leads from a bone to a parent it does not touch.

| To                        | Mouse                                                | Touch                       | Keys                                                      |
| ------------------------- | ---------------------------------------------------- | --------------------------- | --------------------------------------------------------- |
| Choose a joint or a bone  | click it; Shift + click or a box for several         | tap it                      | A all, Alt + A none, L the chain, \[ and \] parent, child |
| Move, turn, scale         | drag it; the gizmo of the tools                      | drag a joint, a chosen bone | G, R, S; then X, Y or Z, again for the bone's own axis    |
| Grow a new bone           | the tool with the plus, then drag out of a joint     | the same                    | E, then click                                             |
| Give an exact value       |                                                      |                             | a number while it moves, then Enter                       |
| Snap, go slowly           | Ctrl: to a joint near the pointer, or by 5 cm; Shift |                             |                                                           |
| Copy, divide, delete      | the menu **Bones**, the bar                          | the bar                     | Shift + D; the menu; X, or Ctrl + X to close the gap      |
| Turn about its own length | **Roll** in the bar                                  | the same                    | Ctrl + R                                                  |
| Hang on another bone      | **Parent** and **Joined** in the bar                 | the same                    | Ctrl + P on the active bone, Alt + P on none              |
| Do the same on both sides | **Mirror X**                                         | the same                    | M                                                         |
| Show all names            | the button with letters                              | the same                    | N                                                         |

- Where bones are joined, the tip of one and the head of the next are one joint and move together.
- **Mirror X** is on by itself when the skeleton has bones named for a side (Arm.L, Arm.R): what is
  done to one is done to the other, names too. A bone that grows sideways out of the middle becomes
  a pair.
- The red X axis of the active bone is the one an elbow or a knee should bend about. **Roll** turns
  it; the menu also turns the blue Z axis to the view, to the front, or up.
- **Left to Right** makes the right side the mirror image of the left.
- The Data tab of the properties opens beside it, with every bone, its name, its parent and its
  numbers.
- Every gesture is one operator (`armature.bones_set` for most) and one undo step, and stores what
  the drag showed.

### An example: from nothing to a walking figure

1. Select the mesh of a body that stands upright, its arms down or out. **Add › Human Skeleton**
   puts bones from the hips to the toes into it, as tall as the body, in its place.
2. Press Tab. Drag the joints to the middle of the knees, elbows and wrists of the mesh; the other
   side goes along. Tab again.
3. In the Character workspace select the mesh and press **Bind** in the **Weights** panel. Weight
   Paint corrects where the skin follows the wrong bone.
4. Select the skeleton. The **Motion** panel shows **Moves**: take **Walk** and press the button. It
   walks from the current frame on, with its feet planted, in keys that can be changed.

A skeleton of another build is drawn the same way from **Add › Armature**, which is one bone. Moves
are offered for every skeleton whose hips, thighs and shins can be told by their names.

## UV Editor

The map of the active mesh: how its surface lies flat in the picture. It is the tab the Shading
workspace opens on. A click on the map begins Edit Mode; what is chosen on the map is chosen in the
viewport and the other way round.

| To                       | Mouse                                         | Touch                  | Keys                                      |
| ------------------------ | --------------------------------------------- | ---------------------- | ----------------------------------------- |
| Choose an island, a face | click; **Islands** or **Faces** says which    | tap                    | L the island under the pointer            |
| Choose several           | Shift + click, a box, Shift + box             | **UV** › Select All    | A all, Alt + A none                       |
| Move                     | drag what is chosen                           | drag it                | G                                         |
| Turn, scale              | the round handle; the corners                 | the handles            | R, S                                      |
| Give an exact value      |                                               |                        | X or Y for one axis, a number, then Enter |
| Snap, go slowly          | Ctrl, Shift while dragging                    |                        |                                           |
| Move and zoom the map    | the middle or right button; the wheel         | one finger beside; two | Home shows all of it                      |
| Unwrap, pack             | the buttons                                   | the buttons            | U, P                                      |
| Mark or clear seams      | choose edges in the viewport, then the button | the same               |                                           |

- **Unwrap** cuts along the marked seams, or by itself where none are marked (`uv.unwrap`). Seams
  are red, in the viewport and on the map.
- **Squares** draws a chessboard on the model through the map: where the squares are drawn out, a
  picture will be. Each part of the map has a colour of its own.
- **Stretch** colours the map: green fits, blue faces have too few pixels for their size, red ones
  too many.
- Faces that are moved without the rest of their island are cut off from it.
- **In Texture Paint** the tab shows the painting on the map it is painted on, and the brush works
  there as on the model. Its size there is one on the surface, so it reaches over the edge of an
  island to what lies beside it on the model.

## Graph Editor

The curves of what is selected, over the same time as the Timeline; in Pose Mode those of the chosen
bones. At the left are the channels with their colours: a click chooses one, the eye hides it, the
lock keeps it from changes. Under a figure stand its [pins](#pins), as bars over the time the graph
shows.

| To                                | Mouse                                                       | Keys                            |
| --------------------------------- | ----------------------------------------------------------- | ------------------------------- |
| Choose keys                       | click, Shift + click, a box                                 | A all, Alt + A none             |
| Move them                         | drag one; Shift keeps to one direction, Ctrl off the frames | Alt + arrows, with Shift by ten |
| Bend a curve                      | drag a handle of a chosen key                               |                                 |
| Scale keys in time or value       | an edge of the frame around two or more chosen keys         |                                 |
| Add a key                         | double click, or Ctrl + click, on a curve                   |                                 |
| Zoom the values                   | wheel, or drag, on the scale at the right                   |                                 |
| Zoom the time                     | Ctrl + wheel                                                | + and −                         |
| See everything, or the chosen     | double click on the ruler                                   | Home                            |
| Compare large and small movements | **Normalize**                                               | N                               |
| Delete keys                       | **Delete**                                                  | X                               |

The header sets how the chosen keys lead to the next (constant, linear, Bézier, and the curves that
overshoot, bounce or swing), at which end they ease, how their handles behave, and what a curve does
before its first and after its last key: hold, run on, or repeat. One chosen key shows its frame and
its value to type. A curve with modifiers (a shake) is drawn thin as it is without them, and as it
plays.

The viewport follows every drag; the drag is one `anim.keyframes_edit` when it ends.

## Clips

The tab **Clips** is the editor of the tracks of [film-animation.md](film-animation.md): under each
object its own keys, below them its tracks, the one that wins at the top.

| To                       | Mouse                                                                            | Touch                                               | Keys                         |
| ------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------- |
| Place a clip             | drag it from the panel Motion onto a track, or onto the name's row for a new one | tap it in the panel: it starts at the current frame |                              |
| Choose a strip           | click, Shift + click                                                             | tap                                                 |                              |
| Move it                  | drag it, also to another track                                                   | drag the chosen strip                               | Alt + ← →, with Shift by ten |
| Trim or repeat it        | drag its end: shorter cuts, longer plays it again                                | drag an end of the chosen strip                     |                              |
| Play it slower or faster | Shift + drag an end                                                              | **Speed** in the settings                           |                              |
| Fade it in or out        | drag the dots at its upper corners                                               | drag the dots                                       |                              |
| Cut it                   | **Cut**, at the current frame                                                    | **Cut**                                             | K                            |
| Mute it, take it away    | **Settings**, **Delete**                                                         | **Settings**, **Delete**                            | M, X                         |

Dragged strips stop at the current frame, at markers, shots and other strips; Ctrl moves them
freely. Where one would lie on another it turns red, and letting go changes nothing. **M** and **S**
beside a track mute it or play it alone; a double click on its name renames it.

**Keys hide clips.** Keys of an object win over its tracks at every frame, also outside of their own
range. Strips under them are striped, and a line above the tracks says so: **Put them below** turns
the keys into a clip on the lowest track. A clip placed by hand does this by itself, so that it
always shows. **Keys to clip** puts them on top; **Clips to keys** writes everything as plain keys
and mutes the tracks.

## Motion

The panel **Motion** of the Character and Animation workspaces.

**Clips** shows the clips of the project, each moving on the figure of the selected character. A
click plays one on what is selected from the current frame on. **Save clip** keeps the motion
between two frames as a new one, clips and keys together.

**Moves** is there for a skeleton made by hand: a walk, a run, or a clip of the motion library,
fitted to its size and build (`mocap.retarget`).

**Record** turns what a hand does into keys while the film plays:

| Button           | For         | How                                                                                                                                                                                                                                                 |
| ---------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Move by hand     | any object  | Take hold of it in the viewport: the film starts, the object follows along the ground or in the plane of the picture, letting go ends the take                                                                                                      |
| Carry the camera | a camera    | After a count of three: drag to look, W A S D to walk, Q and E down and up, Shift faster, Alt slower, the wheel for the pace, G along the ground. With two thumbs: the left half of the picture walks, the right half looks. A gamepad: both sticks |
| Walk it          | a character | After the count: W A S D or the arrows, a finger as a stick, or a gamepad; Shift runs. Its steps are planted when the take is stored                                                                                                                |

While a character is walked the view goes along with it, unless it looks through the camera.

A take begins at the current frame and ends with **Done**, Enter, or the end of the scene; Escape
throws it away. **Film speed** plays the film slower while recording; **Smoothing** is over how many
frames the tremble of the hand is taken out. The take replaces the keys in its range and is one step
of the undo.

**Change motion** holds the operators that treat motion as a whole, as forms: shake and sway
(`anim.noise`), on twos (`anim.step`), repeat (`anim.loop`), slower or faster (`anim.keys_retime`),
copy to another time (`anim.keys_copy`), everything to keys (`nla.bake`).

## Operators of posing and recording

| Operator                 | Parameters                                                                                                     | What it does                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pose.transforms_set`    | `object`, `bones` {name: {`location`, `rotation_euler`, `scale`}}, `keyframe`, `frame`                         | Poses many bones in one step                                                         |
| `anim.record`            | `object`, `from`, `channels` [{`path`, `index`, `target`, `samples`, `tolerance`}], `smooth` (2), `detail` (1) | Turns one value a frame into few keys, the tremble smoothed out                      |
| `anim.drive`             | `actor`, `from`, `path` [[x, y] a frame], `gait` (auto)                                                        | Walks an actor along a steered way, with planted steps, standing where the way rests |
| `anim.extrapolation_set` | `curves` or `objects` or a target, `type`                                                                      | What curves do before their first and after their last key                           |

### An example: a wave during a walk

1. In the Animation workspace select the actor and press **Walk it** in the panel Motion. After the
   count hold W for three seconds, then press Enter. Play: it walks where you led it.
2. Go to the frame at which it should wave. Click the actor, then **Pose**; tap an upper arm.
3. In the **Pose library** click **Wave**: only the arm takes it. **Key pose** (I). Two seconds
   later take **Stand** for the arm and key it.
4. Open the Graph Editor, choose the keys of the forearm and set **Interpolation** to Back: the arm
   swings a little past the pose before it rests.

The first step from a script, a walk of two seconds:

```js
const path = Array.from({ length: 49 }, (_, i) => [0, (-1.3 * i) / 24]);
ops('anim.drive', { actor: 'Mara', from: 1, path });
```

## Making a character

The **Creator** of the Character workspace makes a person or an animal of
[film characters](film-characters.md) and changes one that stands in the scene. The picture on top
is drawn by the film's own renderer, stays while the panel is scrolled, and turns when it is
dragged; under it are the whole figure, the bust or the face, and an expression to try.

| Part             | What it has                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------- |
| Whom             | **New character**, or one of the scene; **Back** takes a step of the draft back          |
| What it has on   | Which of its [outfits](#outfits) you see and change                                      |
| Begin with       | Everybody the library has, and **By chance**: anybody, or only body, face, hair, clothes |
| Body             | Kind or species, height, skin or coat, build                                             |
| Face             | Shape, nose, mouth, the eyes' size and colour, brows, freckles, make-up                  |
| Hair and beard   | Cut, colour, streaks                                                                     |
| Clothes          | One item for each part of the body, with its colours; another item keeps the colours     |
| Put in the scene | Its name, and where: the free marks of the set the shot plays in, else the 3D cursor     |

**Change** writes what differs to the character of the scene (`character.update`): its poses, keys
and place stay. **Play** puts a film character in the place of a mannequin of the Director
(`character.dress`), which keeps its blocking. **As a new one** begins another character from it.

### Outfits

Beside its usual clothes somebody can have other [outfits](film-characters.md#outfits). **Another
outfit…** makes one: choose one of the list, such as pyjamas or rain gear, or type what it is to be,
`a red coat and boots`. Single garments go over what the picture shows at that moment, so a coat
typed while you look at the pyjamas is worn over them.

With an outfit chosen, **Clothes** and **Hair and beard** change that outfit alone, and say so in
their titles; body, face and a beard are those of the person in all of them. A new outfit is there
once **Change** has written it. Another name for it is known at once in the scenes that have it
worn. **Put it on** has it on in the 3D view while you work; what a shot of the film shows is chosen
with its scene ([What they wear](#what-they-wear)).

### Figures from other programs

A figure that was modelled and rigged elsewhere and brought in as a file (glTF, VRM, FBX) stands
under **Whom** as "not an actor yet". Choose it there or in the scene:

| Row             | What it is for                                                                              |
| --------------- | ------------------------------------------------------------------------------------------- |
| Name            | What the script and the shots call it                                                       |
| Kind            | Whose postures it has; **By its height** decides between grown-up, child and toddler        |
| Height          | In metres; it begins with the height the figure came with                                   |
| Plays           | **Somebody new**, or an actor of the scene, whose keys, walks and shots it takes over       |
| Stands          | Where somebody new stands: where it is, a free mark of the set, or the 3D cursor            |
| Bones not found | Only when their names say nothing: which of its bones is the hips, the left thigh and so on |

**Make it an actor** gives it the film's skeleton (`character.from_model`;
[what that does](film-characters.md#characters-from-other-programs)). From then on it walks, acts
and talks like everybody else. The Creator shows it with what its face can do and what it lacks. How
it looks is changed on its materials and meshes; **Play it by one of the film's own** opens the
tiles and dials for somebody else in its place.

When somebody else deletes a figure while its card is open, the card gives way to a new character,
and a picture still to be drawn of it is left out.

## The face

The **Face** panel (Character, Animation) shows the face of the selected character at the current
frame.

- **Take hold of it.** The rings on the picture are dragged: the corners of the mouth up for a smile
  and down for a frown, the brows, the lids, the cheeks, the jaw, the point between the eyes for
  where they look. **Both sides** moves the two halves together. **Key** stores the face at the
  current frame (`character.face_key`), **Let go** forgets it.
- **Expressions** are pictures of this face. A click puts one on at the current frame
  (`character.expression`) with the **Strength** below.
- **Eyes, life and lines**: look at a character, a thing or the camera; blink, wink, sleepy lids;
  **Alive** for the shot or the whole film (small movements, blinks, breath); **Speak** moves the
  lips to a line of the sound.
- **Every control** has a slider, by the part of the face.
- **What it does** lists the events on this face. A click goes to one, the cross takes it out.

A figure from another program shows its own face, and only the rings, the sliders and the
expressions its blend shapes and bones can do. One without any is not in the list.

## Building a set

The panel **Sets** of the Layout workspace.

1. **Where** has the kinds of [sets](film-sets.md) as pictures. The large picture shows the set as
   it will be; **Another one** gives another place of the same sort, **View** goes through its
   camera spots.
2. **What it is like**: variant, season, light, palette, size, how full and how old it is, mist, and
   what only this kind has.
3. **Build it** makes it (`set.create`), for the script scene at the current frame when there is
   one. The viewport then stands where the picture was taken from. Later the same fields and
   **Change the set** build it anew (`set.update`).

The places of a film stand in one scene, often at the same spot. The viewport shows those of the
shot at the current frame, with its hour and its lamps, and all of them when you work on an object
of another place, or press **All sets** in its header. A film nobody has looked round in yet is seen
from its first camera.

**Marks and cameras** lists the spots a set offers, and the viewport shows them: a ring with a
pointer for a mark, a small camera for a camera spot. **Here** puts the selected character on a
mark, turned as it faces; **Cursor** sends the 3D cursor there; **Look** looks through a camera at
the spot, made when the set has none there.

**Things to put in it** has the props with pictures: a click puts one at the 3D cursor, dragged into
the viewport it stands where it is dropped. **More** holds the operators for dressing an area,
paths, the ground and colours as forms, and **Your own model in its place**: a lamp, a door or a
bench made here takes the place of the set's, in this set or in every set of the film
([film-sets.md](film-sets.md)).

### Strewing by hand

**Strew by hand** in the Sets panel is a brush for small things: leaves, flowers, grass, stones,
mushrooms, twigs, shells, papers, confetti, crumbs, or **Your choice**, which takes models of this
film (a thing of the library once it is brought in) and props of the catalogue. Width, how many,
smallest and largest size, the turn from and to, and how they stand are set there; the bar over the
viewport has what one changes between strokes.

| To                 | Mouse                            | Finger or pen                           |
| ------------------ | -------------------------------- | --------------------------------------- |
| Strew              | Drag over floors, tables, ground | Drag                                    |
| Take away          | Ctrl and drag, or the eraser (E) | The eraser of the bar, or the pen's own |
| Change the width   | `[` and `]`, or the bar          | The bar                                 |
| Move the view      | Middle button, as always         | Two fingers                             |
| Put the brush away | Escape, or the tick of the bar   | The tick of the bar                     |

While the brush is down, a dot with a stem shows where each thing will lie. Lifting it puts them
there: one stroke is one step for undo. They belong to the set that was under the brush, else to the
one of the panel, and go into the layer named there ([film-sets.md](film-sets.md#strewing-by-hand)).

### The magnet

The magnet in the header of the viewport (Shift+Tab, or Ctrl while something moves) holds to
**steps**, **surfaces**, **corners** or **edges**. On the last three, what is moved, duplicated or
dropped into the viewport is put down on what is under the pointer, with its foot: its origin where
that is at its lower end, else the middle of its underside. Corners and edges are taken within about
two dozen pixels of the pointer; farther from them it is the surface.

- **Turn** lets it stand upright on a slope and out from a wall.
- **Attach** makes it a child of what it is put down on: when the table moves, the cup goes along.
- With X, Y or Z it goes only that way, as far as the surface is.
- With a finger, drag the middle of the handle of the Move tool.
- In Edit Mode the corner nearest to the pointer is put down, also on a corner of the same mesh.

The line at the bottom says what it stands on. Several things move together, and the active one is
put down. Behind it is `object.stand_on`.

## Surfaces

The panel **Surfaces** of the Shading workspace says what things are made of
([film-textures.md](film-textures.md)). **Style** and **Wear** at the top go for all of it.

- **Made of** has the materials of the library with small pictures: wood, walls and roofs, ground,
  cloth, metal. Choose one and press the button, or click it twice: the chosen object is made of it
  (`texture.generate`), in true size and without a UV map. With several materials on the object,
  **In place of** says which one it takes over.
- **A whole place** gives every material of a set, or of everything, what suits it: boards on
  floors, plaster on walls, knitting on sweaters (`texture.dress`). The colours stay.
- **Marks and wear** puts letters, shapes, cracks, stains, moss or snow on a surface
  (`texture.decal`). Letters, shapes and stains go where you click next (Escape gives it up); what
  rises from the ground or lies on top goes on the chosen object.

## Effects and wind

The panel **Effects** of the FX workspace shows every effect of [the effects](film-effects.md) as a
picture that runs under the pointer. **Where** says where a click puts it: the 3D cursor, a mark of
the set, or on the selected object, with which it goes along. Dragged into the viewport it burns
where it is dropped. One that happens once, such as an explosion, begins at the current frame.

**In the scene** lists the effects of the project; the chosen one has its amount, size, colour,
begin and end. **Wind** sets calm, breeze, wind or storm, its direction and its gusts for all that
moves in it (`fx.wind`), and draws it into the viewport as arrows: longer and warmer is faster.

## Look

The panel **Look** of the Lighting workspace grades the picture
([the look of the picture](film-look.md)). On top is the shot at the current frame as the film's
renderer makes it; its light is drawn once, and every change of the look is seen at once.

- **Film, Scene, Shot** is whose look is changed. A field that a scene or the shot says itself has a
  badge; a click on it goes back to what comes from above.
- **Finished looks** are pictures of this very shot. **Amount** mixes one with the shot without it.
- **Compare** puts the picture before beside the one after, with an edge to drag, or another shot;
  **Match** changes this shot until the two go together (`look.match`).
- The **scope** shows brightness from left to right (waveform), the same for red, green and blue
  (parade), the colours round a circle (vectorscope), or how much there is of each value.
- **Colour wheels** for shadows, middle tones and lights; double click resets one. Below them are
  exposure and colour, film grain, glow, lens and the look-up table as sliders.
- **Parts of the picture** are [corrections](film-look.md#corrections-with-a-place): a face
  brighter, everything but the people darker, an area, what is far away, a colour. **Add** lists
  what the shot offers. Each has a switch; a click on its name opens what it changes. **Show in red
  where it is** lays red over the picture on top; its area is dragged there, and sized by the point
  at its corner (arrow keys, with Shift for the size). **Goes with** ties the area to a face; **Set
  at this frame** lets it move from one frame to another. One marked **Above** is the film's or the
  scene's: a change goes for this shot alone.
- **Check the exposure** measures the shot and says what is too dark, too bright or hard to read.

## Light

The panel **Light** of the Lighting workspace, for the film, the scene or the shot.

- **Hour and weather**: fifteen skies from dawn to snow light (`set.time_of_day`). For an hour of a
  scene's or a shot's own, the sun is dragged on a dial seen from above: the middle is overhead, the
  rim the horizon; the arrow keys move it by 5°. **Mist** and **Brightness** are beside it. The
  button below goes back to the hour of the scene or the set.
- **Light on people**: the light rigs shown on the face of the character they are for. A click lays
  one (`light_rig.add`). **Light scene … by itself** measures every shot of the scene and adds to
  each face what it lacks (`light_rig.auto`).
- **Rigs that burn here** has strength, warmth and side of each, and a bin.
- **Lamps in this shot** lists the other lamps, the sun and the strongest first: on or off, a factor
  and a colour, for this shot alone (`light_rig.shot_light`). A badge says whether the scene or the
  shot changed it; a click on **Shot** takes that back.

What these panels do needs no form of the last operation: it is changed in the panel itself.

The sky of the project itself is in the World tab of the Properties, with the environment **Sky**:
its colours and its sun, and under **Clouds** their kind, amount, size and seed, and the wind that
carries them ([Clouds](film-look.md#clouds)). Every change is seen in Rendered shading; clouds take
a second or two to draw and come coarse at first.

**Shines Through**, in the Object Data tab of a lamp and, for the sun of the sky, in the World tab,
puts something into the light: leaves, blinds, the bars of a cell, a window, moving water, a picture
of the project ([Light through a pattern](film-sets.md#light-through-a-pattern)). Its size,
softness, strength and turn are dragged while the spots and stripes move in Rendered shading; turn
the lamp itself to lay a window or a picture where it belongs.

## Flying through the scene

Shift and the key under Escape over the viewport, or **View › Fly**. The view is carried like a
camera in the hand; when it looks through a camera, that camera is carried.

| To                         | Mouse and keys                               | Touch                                   |
| -------------------------- | -------------------------------------------- | --------------------------------------- |
| Move                       | W A S D or the arrows, ahead where one looks | a thumb on the left half of the picture |
| Go down, up                | Q, E                                         | the arrows in the bar                   |
| Look                       | the mouse                                    | a thumb on the right half               |
| Go faster, slower          | the wheel sets the pace, Shift, Alt          | + and − in the bar                      |
| Keep to the ground         | G: at the height of the eyes, 1.65 m         | **Ground**                              |
| Record the way of a camera | R                                            | **Record**                              |
| Stay there                 | a click, Enter                               | **Stay**                                |
| Go back to where one was   | Escape, a right click                        | **Back**                                |

- The pace is shown in metres a second and kept for the next flight.
- On the ground one walks on whatever is shown there and climbs steps up to half a metre; under
  nothing the ground is at height 0.
- A camera is stored when one stays: one undo step, keyed at the frame where its place or its
  direction has keys already. A flight straightens a camera that is tilted sideways.
- **Record** begins a take where the camera is, with the keys that are held: the film plays and the
  way becomes keys, as under [Motion](#motion). The wheel, G, Shift and Alt go on working. A click
  or Enter ends the take, Escape throws it away.
- A gamepad flies too: the sticks move and look, the shoulder buttons go down and up.

## What the viewport shows of the film

In Rendered shading, looking through the camera of a shot, the viewport finishes its picture as the
film does: exposure and white balance, glow, vignette, the view transform and the grade with its
look-up table, computed with the same numbers. Lamps that light one figure alone light nothing else
there, a scene and a shot show their own hour and lamps, and sea, wind and effects move as in the
film. What stays different:

| In the film                                      | In the viewport                                         |
| ------------------------------------------------ | ------------------------------------------------------- |
| Soft shadows and light that is thrown back       | Shadow maps, and an even light from the sky             |
| Mirrors and water show what is round them        | They show the sky, and what lies behind glass and water |
| Stars and moons of a set stand behind the clouds | They stand before them                                  |
| Every light can shine through a pattern          | The first eight that have one do                        |
| Patterns fall on smoke, rain and other sprites   | On things and people only                               |
| Beams of lamps and shafts of sun in the air      | Left out                                                |
| Depth of field, motion blur                      | Sharp                                                   |
| Lens fringes and bending, sharpening, grain      | Left out                                                |
| Corrections of parts of the picture              | Left out                                                |
| Ink lines and the grain of a painted look        | Left out                                                |

The preview of the film (**The film** in the viewport's bar, and the picture of the Look panel) is
drawn by the film's renderer and has all of it.

## The script

Story opens on the script: a page to type a screenplay on, in Fountain
([film-editing.md](film-editing.md)). Each line stands where its kind belongs while it is typed: a
name in the middle, what is said under it, a heading at the edge.

| Key               | What it does                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Enter             | Goes to what comes next: after a name to what is said, after everything else to a new paragraph                                            |
| Shift+Enter       | A new line within the paragraph                                                                                                            |
| Tab               | In an empty line: a name, then a transition, then a heading. In a line: action or name; in what somebody says: how it is said, in brackets |
| ↑ ↓, Enter or Tab | Choose what is proposed; Escape closes the list                                                                                            |
| Ctrl+B, I, U      | Marks chosen words bold, italic, underlined                                                                                                |
| Ctrl+Z            | Takes back what was typed since the last pause                                                                                             |

- A line that begins with INT. or EXT. becomes a heading by itself. Its places are proposed from the
  script, then the hours; for a name first whoever spoke before the last one, since people answer
  each other.
- The list above the page says what the line at the caret is and changes it. Beside it stand the
  pages and the minutes the script takes.
- The **scenes** stand at the left with the light of their hour (or the colours they were given),
  their length and their shots. A click goes there.
- What two people type at the same time is merged; the caret stays at its words.
- **Open…** reads a Fountain file, **Save as file** writes one.
- **Make the film…** makes everything of it at once ([A new film](#a-new-film)); **Shots from the
  script…** makes the shots of the scene the caret is in.

### Directing a line

A strip over the page says how the line at the caret is to be played, or, with the caret in a
heading or in the action, the whole scene
([Directing the acting](film-editing.md#acting-the-script)):

- **Energy** from 0 to 2: how much there is of everything; 1 is as the line has it.
- **Hands**: by the words of the line, still, or one stroke, with the word it falls on.
- **Looks**: as it comes, away, down, up, or at somebody.
- **Pause**: seconds of silence before the line. What follows comes later at once, with its sound.
- **Take**: as meant, smaller or bigger, each with other hands. A click acts the scene with it, for
  this line alone when the caret is in one.
- **Act it** acts the scene again as it was directed, while the page goes on.

What a line was told stands over its words on the page, in blue, whoever told it. It is no part of
the script and is not saved with the file. A face, a posture, a direction in words, and one about a
sentence of the action or a time are given with the operators `film.perform` and `film.direction`.

### What the shots do not have yet

When a scene has shots, the page marks what was written since, as the revised pages of a screenplay
do: an asterisk in the right margin beside each line and each paragraph that is new, reads otherwise
or stands elsewhere, and a dash where something is gone. Rest the pointer on a line to read what the
shots still have. The list of scenes says which ones were rewritten.

The panel **Scene** lists the same changes under **Rewritten since its shots**; a click on one goes
to its words, or to its shot when it is gone. **What it does to them** tells for each change what
becomes of the shots, and changes nothing. **Fit the shots** does it
([A scene that is rewritten](film-editing.md#a-scene-that-is-rewritten)): shots whose lines stay
keep their camera, light and acting. With **Then speak and act it** the new lines are spoken, the
scene is acted and its subtitles are laid again, as far as the film has them; with **Take out shots
nothing is left of** those go too. All of it is one step of the undo.

### The scene and its cast

The panel **Scene** beside the script says what the chosen scene needs to become film: its set (or
builds one), its mood, and the steps in their order with a tick for what is done: which shots show
it, its lines spoken, its people acting. Its shots stand below; a click shows one in the film.

**Cast** has a line for each role: the colour of its lines, who plays it, its voice, and a button
that says a line of the script with that voice. Names of the script that are no roles yet are added
with one click.

### What they wear

**What they wear** in the same panel has a line for each character of the scene: the usual clothes,
an outfit they have, or another one of the list, made when it is chosen. Words do it too:
`striped pyjamas`, `a red coat`, `without her hat` ([Costumes](film-editing.md#costumes)).

- Where the script has somebody in other clothes than the film does, its sentence stands below, with
  **Put on** beside it.
- **+** has them wear something else from one of the shots on, to the end of the scene or to where
  that changes again. Such shots stand in a line of their own; a click on their names shows the
  first, and the cross has them as in the rest of the scene.

An outfit that has to be made first takes a few seconds in the background, one that is there shows
at once.

## Recording the voices

The **Voices** page of the Story workspace has the lines of the script in the order of the film.
Each can be spoken by a person, against its picture, in place of the voice the film makes. The
script page opens it with **Record voices**, a line's strip in the edit timeline with **Speak it
yourself**.

The circle before a line tells what says it: empty is nobody yet, half a circle the made voice,
green a recording. The list above it shows one speaker's lines only, which is what an actor wants.
**Next open line** goes to the next one without a recording.

**Record** asks the browser for the microphone, then counts three while the picture runs up to the
line. The words stand large under the picture; the bar above them is the time the picture has, with
a mark where the next line begins. The recording stops by a key, by the button, or by itself 1.5
seconds after the last word. What was recorded is shown before it is kept, and can be heard. Nothing
leaves the browser until **Keep** makes a take of it, as one step to undo.

| Key      | Does                                                             |
| -------- | ---------------------------------------------------------------- |
| R        | Counts three and records                                         |
| Space    | Stops the recording; else plays it, or the line with its picture |
| P        | Plays the recording that is looked at with the picture           |
| Enter    | Stops the recording; keeps the one that is looked at             |
| Escape   | Stops without a take; throws away the one that is looked at      |
| Up, Down | The line before, the next line                                   |
| N        | The next line without a recording                                |

- **Check microphone** opens it without recording. The meter reads Quiet below -30 dB, Good level,
  and Too loud above -3 dB, where a recording begins to crackle. The microphone is taken as it is,
  without the browser's echo cancelling, noise suppression and automatic level.
- **Recording settings**: which microphone; whether the picture plays meanwhile (on a device that
  draws it too slowly for that, it stands at the line by itself, and the count begins again);
  whether the film's other voices and sounds are heard meanwhile (only with headphones: a
  loudspeaker would be recorded too); whether it stops by itself; and whether a take keeps the
  moment it was spoken at. Without that its first word falls where the line begins in the script's
  timing, however late it was spoken.
- A take is cut to its words, freed of rumble and brought to the loudness of the other voices; the
  mouth and the subtitles follow it ([film-sound.md](film-sound.md#recorded-voices)).
- **Takes**: a line can have many. Press one to hear it in the film; press **Made voice** to go
  back. Drag the two ends of the waveform, or move them with the arrow keys by 0.02 s (Shift: 0.2
  s). The row below moves the line against the picture by one or five frames.
- When a line is longer than its picture, the page says by how much. **Make the shot longer** gives
  the shot that time; left alone, the voice goes on over what follows.
- **Files** recorded elsewhere are dropped on a line. Many at once, or a folder, find their lines by
  their names, like `03-02 BEN.wav`: scene 3, line 2. The page names the ones it has no line for.
- When the microphone is refused, missing or used by another program, the page says what to do about
  it. When it is pulled out, or the page is hidden while it records, what was heard until then is
  shown and can still be kept. A recording without a voice in it is not taken.
- On a phone there is one line to a page, with the buttons at the bottom; **Lines** opens the list.

Browsers give the microphone only to pages with a secure address: `https://`, or `localhost`.

## The boards

A card for each shot in the order of the film: a picture, what happens, what is said, how long it
lasts. **Cards from the script** makes them before anything is built, each with a sketch of who is
in it, how large, and how they and the camera move; **Sketch … empty cards** gives one to cards
without a picture (`film.board`). A shot without a camera shows its board in the film too, with its
lines and its sound: the first cut is made of drawings, and each is replaced by its shot when that
has a camera.

- Drag a card to where it belongs, or move it with the arrows. The number is its length in seconds;
  what follows moves along.
- Click the picture to draw on it: pen (P; a pen's pressure is its width), marker (M) for shades,
  eraser (E), three widths, six colours, Ctrl+Z. **Over the shot's picture** puts what the camera
  sees under the drawing, to draw over it what should change. **Keep the drawing** stores it as an
  image of the project, as one step of the undo.
- **Pictures** shows what the cameras see where there are drawings as well.
- The strip above the cards has the colours of the film over its time.

## Playing the film

The button **Film** over the viewport shows the film instead of the scene: each frame through the
camera, with the sets, the world and the lights of its shot, and with titles, subtitles, images,
fades, transitions and black bars over it, drawn by the code that draws the finished film. The
workspaces Edit and Deliver turn it on. [Looking round](#another-picture) leaves it.

| To                                | In the viewport or over the edit timeline                     |
| --------------------------------- | ------------------------------------------------------------- |
| Play, stop                        | Space, or a click on the picture                              |
| Play backwards, stop, forwards    | J, K, L; J or L again plays at twice, four and eight times    |
| Go by a frame, by ten             | ← →, with Shift (over the edit timeline: with nothing chosen) |
| Go to the cut before or after     | ↑ ↓                                                           |
| Go to the beginning or the end    | Home, End                                                     |
| Play only a part                  | I and O set In and Out at the playhead; the cross clears them |
| Play round and round              | the button with the arrows                                    |
| Set a marker, also while it plays | M over the edit timeline                                      |

**Sound leads.** What is heard is the mix of the finished film, made a second ahead in a worker, and
the picture follows the clock of the sound: when a shot is too much for the computer it drops
pictures and stays in time. Browsers let a page sound only after a click or a key; until then the
film plays silently and says so. Moving the playhead plays a short piece of the sound there. The
Timeline of the scene plays with the film's sound too, taken from the shot that shows the frame.

**Exact frame**, at the lower right of the picture, draws the resting frame as the export will: soft
shadows, bounced light, blur and the look.

**Preview** is for shots that do not play smoothly. Workers draw the pictures ahead at a small size,
from the playhead on, first every fourth and then those between; the green line on the ruler shows
which are ready, and playing uses them. They are kept when titles, sounds or the cut change, and
drawn anew when the scene does. With In and Out set, only that part is drawn.

### Another picture

**Look round**, at the lower right of the resting picture, leaves the film where its camera stands,
to look for a better picture of the same moment. So does a drag with the middle mouse button. The
frame of the film lies over the view, and what is beside it is dimmed; sets, light and look stay
those of the shot.

| To                                   | Mouse and keys                                   | Touch                          |
| ------------------------------------ | ------------------------------------------------ | ------------------------------ |
| Go round whom the shot is of         | drag                                             | one finger                     |
| Turn on the spot                     | drag with the right button, or **Turn** and drag | **Turn**, one finger           |
| Move to the side, up and down        | drag with Shift                                  | two fingers                    |
| Go closer, go back                   | the wheel                                        | two fingers, apart or together |
| Take another lens                    | the number beside **Turn**                       | the same                       |
| Have the camera there at this moment | **Mark here**, Enter                             | **Mark here**                  |
| Go back to the film                  | **Back**, Escape                                 | **Back**                       |

- **Mark here** makes the picture a [mark of the shot's camera](#the-marks-of-a-camera). Where the
  camera has a mark already, that one gets the picture.
- The playhead can be moved meanwhile: the scene goes along, the view stays where it is.
- One can [fly](#flying-through-the-scene) to another place. A shot that is added now begins with
  what lies in the frame.
- The scene keeps the view it had: it is there again when the film is left otherwise.

## The edit timeline

The tab **Edit** shows the whole film: subtitles, titles and pictures at the top (what is higher
covers what is lower), the shots with their pictures in the middle, the sounds with their waveforms
under them. It counts film frames; the button at the right of its header changes to seconds or
timecode.

| To                                   | Mouse                                                                           | Keys                   |
| ------------------------------------ | ------------------------------------------------------------------------------- | ---------------------- |
| Choose                               | click; with Shift several; a box from an empty place                            | A all strips           |
| Move strips, also to another channel | drag                                                                            | Alt + ← → a frame      |
| Trim a strip                         | drag an end                                                                     |                        |
| Fade in, fade out                    | drag the round handle at its upper edge                                         |                        |
| Set the level of a sound             | drag the line in it; with Ctrl sets a point on the line, a point can be dragged |                        |
| Trim a shot                          | drag an end: what follows moves along                                           |                        |
| Move only the cut                    | drag it with Shift: one shot gives the frames to the other                      |                        |
| Show another part of the action      | drag inside the shot with Ctrl: it stays as long as it is                       |                        |
| Put a shot elsewhere                 | drag it by its middle                                                           |                        |
| Let a shot end by itself             | **Ends** in the menu of the right button: a fade, a circle that closes          |                        |
| Make a transition longer or shorter  | drag an end of its yellow mark                                                  |                        |
| Make a gap longer or shorter         | drag in the gap                                                                 |                        |
| Mark what the camera shows           | **Camera mark** under **Add**, or in the menu of the shot                       | Shift + M              |
| Move a mark of the camera            | drag its diamond: its way goes along                                            |                        |
| Let it set off earlier or later      | drag the beginning of the line before the diamond                               |                        |
| Fade the film in and out             | drag the round handles on the first and the last shot                           |                        |
| Move a marker                        | drag it on the ruler                                                            |                        |
| Cut at the playhead                  | the scissors: the chosen strips, or the shot                                    | S                      |
| Copy, paste at the playhead, double  | the menu of the right button                                                    | Ctrl + C, V; Shift + D |
| Delete                               | the bin                                                                         | X, Delete              |
| See the whole film, a clip           | the button at the right; a double click on it                                   | F                      |

- While an end of a shot is dragged the viewport shows the picture at that end.
- Ends and strips stop at cuts, at other strips, at markers and at the playhead when they come near.
  Ctrl, or the magnet in the header, lets them go freely.
- A strip that belongs to a shot moves with it when shots before it change; the dashed line shows
  which. Dropped on another shot it belongs to that one.
- **M** beside a row mutes everything on it.
- **Add** makes shots, titles in ready styles, the subtitles of the script, credits, sounds, images,
  flat colours, looks over the edit and markers at the playhead. **Sound…** searches the sounds the
  editor can make and plays them before one is laid in; **Sound file…**, or a file dropped on the
  timeline, imports one.
- The button with the name of the cut (**Main**) lists the [other cuts](film-editing.md#other-cuts)
  over the same scene. **New Cut from This One…** puts this one aside and goes on with a copy; a
  click on another name brings that one into the film. **Remove** takes one away.
- The right button, or a finger held down, opens the menu of what is there: transitions, speed,
  holds, mute, lock, level points.
- Each drag is one operator ([film-editing.md](film-editing.md)) and one undo step when it is
  released; Escape gives it up.

**With a finger** a tap chooses; what is chosen can then be dragged, by its middle or its ends.
Anywhere else the finger moves the view, and two fingers zoom.

The panel **Clip** holds every value of what is chosen: text, letters and place of a title, level,
pan and bus of a sound, source, place and window of a clip, camera, speed, hold, gap, transition and
status of a shot; a change goes to all chosen strips. **Time in it** gives a shot time where nobody
moves or speaks, or takes it out there; its frames alone show more or less of the same. **How it
ends** lets a shot go into a colour by itself: as a fade, a wipe, or a circle that closes, in the
middle or on somebody it follows. With nothing chosen it shows the settings of the film: title,
picture size, bars, frame rate, fades and subtitles. **Approved**, for a shot or several, settles
the cut or all of it: from then on whatever would change that is refused and says who approved it
([film-editing.md](film-editing.md#approved-shots)). A tick on the clip shows it, a thin one when
the cut alone is approved.

### The marks of a camera

The camera of a shot can go from picture to picture
([film-editing.md](film-editing.md#several-pictures-in-one-shot)). Each is a diamond under the
shot's name, where the camera is there; the line before it is the way to it. A click on a diamond
goes there and chooses it, X takes it out.

The panel **Clip** lists them under **Camera**: a small picture of each, when the camera sets off
for it and is there, and what is new at it. A shot without marks says there how to begin. Below the
list are the settings of the chosen mark:

| Field                   | What it says                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| Sets off, Is there      | When the camera leaves the mark before it, and when it has come to this one                      |
| At the words            | The mark goes by words of a line, or of something done in the shot, and moves with them          |
| Before                  | Whom the camera stands before, or a camera place of the set                                      |
| Shows, Round them, Lens | How much of them, from which side, and through which lens                                        |
| Looks at, Sharp on      | Somebody, a thing or a place other than whom it stands before                                    |
| Once there              | It stands still, turns with them, or goes along with them                                        |
| More                    | Height, distance, where in the picture they are, and whether the way goes straight or round them |

- What a mark does not say it has from the one before it: such a value is paler. The cross beside a
  value takes it back.
- **From this view** gives the mark the picture one has [looked round](#another-picture) for.
- When a shot is cut in two, each half has the marks it shows, counted from its own beginning.
- **Lay again** has the camera go to its marks anew, where people stand and walk by now. The panel
  says when somebody has moved the camera by hand since.
- Each change is one `film.camera_mark` ([film-editing.md](film-editing.md#one-mark-at-a-time)) and
  one undo step.

## The mixer

**Mixer**, the tab beside the edit timeline, has a strip for each kind of sound: dialogue, effects,
ambience, music.

- The **fader** sets the level of all of them together; letting go is one step of the undo, a double
  click brings it back to 0 dB. **M** leaves them out of the film. **S** lets only you hear them
  alone (Shift: several); the film stays as it is.
- The **meters** show the highest sample of what is heard, up at once and down slowly, yellow from
  −9 dB, red near the end of the scale.
- Below each strip stands what makes its sounds: speaking the script, steps and touches, the echo of
  rooms, the sound of places, a score. **Sounds…** under effects and ambience searches the sounds of
  that strip, plays them and lays one at the playhead.
- **The film**: how loud the whole is brought to (web −16 LUFS, television −23 …), its highest peak,
  and how far music goes down while somebody speaks. Below stands what came of it.

These are the settings of `sound.mix_settings` ([film-sound.md](film-sound.md)); the export has the
same mix.

## Notes and checks

**Review** in the right column of Edit and Deliver has two lists.

**Notes**: write what should change at the frame that shows, or for the whole shot (Ctrl+Enter adds
it). **Draw on the picture** lays lines over it, in four colours; they show again whenever that
frame rests. **For whom** takes a name or a department; empty it is for whoever takes it. The time
of a note goes there and opens it for an answer: **Answer** says something to it, **Done** that what
it asks for is done. Then it waits for a look of who decides: the tick settles it, **Still to do**
gives it back. The list shows what is open; above it one chooses what is to do, done, settled or for
somebody. Open notes stand as dots on the ruler of the edit timeline. Everybody who works on the
project sees them, on a phone too, and agents do in the pictures they look at.

**Checks** looks through the film for what is missing or wrong (`film.check`): shots without a
camera, words that stand too short, lines nobody speaks, people out of place. The worst come first.
The time goes there; **Do it** does what helps. Then everybody is watched as they move, frame by
frame: feet that slide, joints that snap, an arm in a body, people like statues. Last its sound is
listened through: silence, clipping, voices the music covers. What is found so far stands there
meanwhile; who mends something of it before the end has the film looked through once more. **As
meant…** asks why you want something as it is; from then on nobody who works on the film is told of
it until it changes. What is meant so stands folded at the end of the list, with its reason; **Tell
it again** there takes that back. When an approved shot looks different because of something else, a
lamp or a coat, the list says what it is; **Approve it again** takes the shot as it is now.

### The overview

**Overview** in place of the viewport shows a picture of every shot at once, as large as the slider
says. **Grey** leaves out the colours: does the light alone say where to look? Above it lie the
colours of the film over its time. A click on a shot goes there; a red number is its open notes, a
green tick an approval.

**Rhythm** shows how the film is cut (`film.pacing`): a bar for each shot, as high as it is long,
the mean length as a line over them, and in words which kind of film cuts like that. Below stands
what an editor would look at again, with the frame it is at; **Do it** changes it.

## Making the file

The panel **Export** of the workspace Deliver makes the film's file on the server
([film-export.md](film-export.md)): **Draft** to check the cut, **Web**, **Cinema**, **Phone**,
**Master** for editing and grading in other programs, or each setting by itself. With In and Out
set, **Range** exports that part alone. The panel shows how far it is and how long it still takes;
then the film can be watched and its files (subtitles, poster, contact sheet) downloaded, and what
the check of the file found is said in words. Earlier exports stay in the list.

**Layers for compositing** adds the shots as OpenEXR pictures: the light, depth, normals, motion and
a matte of every object ([layers](film-export.md#layers)). They are large: export a part. Masters
and layers are made by the server only, and browsers do not play a master.

**In this browser** makes the film on your own computer, without a server
([film-export.md](film-export.md#without-a-server)). The page has to stay open, but one can go on
working: the film shows the project as it was. Download it: it is gone when the page is closed.
Without a server that exports video the panel says why, and this is its button.

**For other programs** saves the film as the text of a file (`film.export_text`): cut lists (EDL,
OpenTimelineIO, Final Cut Pro XML) that speak of the film's file or of a file for each shot, shot
list, breakdown, script, subtitles and credits.

### Finished films

**Finished Films** in place of the viewport has every film the server made, with a player, its
contact sheet, its files and what the check found.

- **Publish…** gives one a name, a version and a note, and keeps it; the others are deleted after a
  while. Versions of one name stand together, the newest first. **Take back** ends it.
- **Go to this moment** opens the frame that shows in the editor, to change it or to write a note.

### An example: the first cut of a scene

1. Open **Edit**. **Add**, then **Shot**, three times: each new shot follows the last one. In
   **Clip** give each its camera.
2. Drag the end of the first shot to the left until its last picture is the right one: the viewport
   shows it.
3. Right click the second shot, **Transition in**, **Dissolve**; pull its yellow mark wider.
4. **Add**, **Title**, **Opening title**, and type the name of the film in **Clip**.
5. **Add**, **Sound…**, type "rain", listen, click its name. Pull the round handle at its beginning
   to fade it in, and the line in it down until the voices are clear.
6. Press Home, then Space.

## While it plays

Playing draws the viewport and the current frame's line, nothing else: the panels rest on the frame
at which it began and show the current one when it stops, as Blender's do. Writing the script,
moving a strip, a note on a shot or a new marker never draws the 3D scene again, nor makes the
project's picture anew. Words typed into the script go into the project in batches, at a pause and
at the latest every few seconds, each one step of the undo.

## For those who build panels

### A panel

One line in `apps/web/src/ui/film-panels.ts` adds a panel to the workspaces it names:

```ts
registerPanel({
  id: 'script',
  label: 'Script',
  slot: 'right', // the right column; 'bottom': a tab under the viewport; 'main': in its place
  workspaces: ['Story'], // where it is offered
  before: 'director', // the tab it stands before; without it: at the end
  opens: true, // its workspaces open on it; without it, on their own first panel
  load: () => import('./story/ScriptPanel').then((m) => m.ScriptPanel),
});
```

The panel is a component that gets the open project's session. Words typed here reach the project in
batches:

```tsx
export function ScriptPanel({ s }: PanelProps) {
  void filmRevisionOf(s).value; // renders when the film changes, not with every object moved
  const field = useTextDraft(s.doc.getScript(), (text) => run('film.script_set', { text }, 'ui'));
  return <textarea class="script" aria-label="Script" {...field.props} />;
}
```

- Its code is loaded when its tab is first opened, so that the first start of the editor stays
  small; while it loads the panel says so, and a failed load offers another try. A panel that throws
  says what happened and leaves the rest of the editor alone.
- With `slot: 'right'` it stands under the Outliner; two or more panels there are tabs
  (`right-tab-<id>`). With `slot: 'main'` it stands in place of the viewport, on a tab above it
  (`main-tab-<id>`; `before: 'viewport'` puts it before that of the viewport);
  `showMain(workspace, id)` opens it, `null` the viewport. On a phone every other panel is a tab
  below the viewport (`bottom-tab-<id>`).
- A component that reads any signal is rendered for its own signals and for changed properties only,
  not with its parent. Read the counter ([What changed](#what-changed)) in every component that
  shows something of the document, or hand the values down as properties.
- The embedded director's desk loads neither `film-panels.ts` nor any of these panels, and must not:
  after its start it loads no code ([embedding.md](embedding.md)). What a component shared with the
  desk gains is shown only where `isDeskRuntime()` is false.

### A panel of operators

A panel made of operators needs no fields of its own: a table says which operators, which of their
parameters and in what words. `OperatorPanel` draws the forms, fills in what is selected, runs them,
tells the result and changes it in place.

```tsx
const RAIN: OperatorGroup[] = [
  {
    title: 'Weather',
    rows: [
      {
        id: 'fx.add', // the operator; a row is left out while the editor does not have it
        title: 'Let it rain',
        preset: { preset: 'rain' }, // always given, not shown
        only: ['intensity', 'area'], // in this order; without it: all
        labels: { intensity: 'How hard', area: 'Over' },
        units: { area: 'm' },
        start: () => ({ intensity: 1.5 }), // what the form begins with
        verb: 'Rain',
      },
    ],
  },
];

export function WeatherPanel({ s }: PanelProps) {
  return <OperatorPanel s={s} id="weather" groups={RAIN} />;
}
```

- `choices` gives a parameter a list of the panel's own, `key` tells two rows of one operator apart.
- `openOperator(id, params)` opens the operator window from anywhere, with some of the form filled.
- `registerPresetPreview((operator, param, value) => picture | null)` draws what a preset looks
  like: every form with that parameter shows its values as tiles.
- A parameter that names something of the project becomes a list by its name (`actor`, `shot`,
  `sound`, `material` …): `apps/web/src/ui/operators/param-refs.ts` has the table.
- `SchemaForm` takes `field` to draw a parameter another way, and `wrap` to put something around a
  row.
- A further kind of file is one row of `MEDIA` in `apps/web/src/io/media.ts`, and its extensions in
  `media-hook.ts`.

### A tab below the viewport, and a workspace

The same line with `slot: 'bottom'` makes a tab in the area under the viewport. `minHeight` is the
least height of that area while the tab shows, in pixels:

```ts
registerPanel({
  id: 'graph',
  label: 'Graph Editor',
  slot: 'bottom',
  workspaces: ['Animation', 'Character'],
  before: 'uv',
  minHeight: 300,
  load: () => import('./graph/GraphEditor').then((m) => m.GraphEditor),
});
```

The workspaces themselves are the table `WORKSPACES` in `apps/web/src/ui/workspaces.ts`; the tabs at
the top, the phone's list and `screen.workspace_set` read it. A new one is its name in
`WORKSPACE_IDS`, at its place in the order, and its entry:

```ts
Deliver: {
  hint: 'Checks and the finished film', // the tooltip of its tab
  bottom: 'sequence', // the tab it opens on, unless a registered panel `opens`
  tabs: ['sequence', 'info', 'diagnostics'], // without it: every tab
  minBottom: 200, // the least height of the area under the viewport
  side: ['properties'],
  enter: { cameraView: true, followShots: true, propertiesTab: 'render' },
},
```

What `enter` sets is put back when the workspace is left. The table under [Workspaces](#workspaces)
and `apps/web/test/film-workspaces.test.tsx` follow a change here.

### A time editor

`useTimeCanvas` (`apps/web/src/ui/time/use-time-canvas.ts`) gives a panel two canvases, one for what
it draws and one above it for what moves (the current frame, a box being drawn), sized to the
screen's pixels and painted at most once per animation frame. The panel says what to paint, what
lies under a point and what a drag of it does; zooming, scrolling, pinching, turning the page at the
edges and cancelling are done for it.

| Module               | What it holds                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `time-view.ts`       | The mapping of frames to pixels and back: `zoomAt`, `panBy`, `fitRange`, `ticks` in frames, seconds and timecode, `snapFrame` |
| `gesture.ts`         | A pure reducer from pointer events to `press`, `drag`, `commit`, `cancel`, `click`, `hold` and `pinch`                        |
| `time-canvas.ts`     | The canvases, the merging of paints, the wheel, the gestures; `TimeCanvasSpec`: everything a panel can say                    |
| `paint.ts`           | The ruler, the shots and markers on it, keys, the current frame's line                                                        |
| `ruler-marks.ts`     | `sceneMarks(doc)`: the shots and markers for a ruler that counts the scene's frames                                           |
| `TimeCanvasView.tsx` | The elements: `TimeCanvasView`, `TimeSlider` (the ruler for keyboards and screen readers), `TimeUnitButton`                   |

An editor that shows the scene's markers and drags them (it runs as a test:
`apps/web/test/film-interface-examples.test.tsx`):

```tsx
function MarkerEditor({ s }: PanelProps) {
  const changed = filmRevisionOf(s).value;
  void sceneRevisionOf(s).value; // the frame range
  const scene = s.doc.getScene();
  const range = { start: scene.frame_start, end: scene.frame_end };
  const count = { unit: timeUnit.value, fps: scene.fps, origin: scene.frame_start };
  const markers = useMemo(() => s.doc.listMarkers().filter((k) => k.space === 'SCENE'), [s, changed]);
  const top = rulerHeight(NO_MARKS);
  const scrub = (p: { frame: number }) => (s.state.frame = Math.round(p.frame));
  // what is dragged is drawn from here, and stored on release
  const live = useMemo(() => ({ id: '', frame: 0 }), []);
  const frameOf = (k: { id: string; frame: number }) => (k.id === live.id ? live.frame : k.frame);

  const refs = useTimeCanvas(
    {
      view: timeViewOf(s, 'scene'), // or 'film': editors of one time share their place in it
      range,
      zooms: true,
      top,
      paint(g, m) {
        paintGround(g, m, count);
        paintRuler(g, m, count, NO_MARKS);
        const frames = markers.map(frameOf).sort((a, b) => a - b);
        paintKeys(g, m, frames, m.top + 20, TIME_COLORS.key);
      },
      paintOver: (g, m) => paintPlayhead(g, m, s.state.$frame.peek(), count),
      press: (p) => p.rowY < 0 && scrub(p),
      drag(from, m) {
        if (from.rowY < 0) return { move: scrub, commit: () => undefined };
        const near = nearest(
          markers.map((k) => k.frame).sort((a, b) => a - b),
          from.frame,
          7 / m.view.ppf,
        );
        const marker = markers.find((k) => k.frame === near);
        if (!marker) return null; // a finger then moves the view
        const end = () => {
          live.id = '';
          refs.canvas.current?.invalidate();
        };
        return {
          move(p, now) {
            live.id = marker.id;
            live.frame = snapFrame(p.frame, [s.state.frame], now.view.ppf).frame;
            refs.canvas.current?.invalidate();
          },
          commit() {
            run('film.marker_set', { marker: marker.id, frame: live.frame }, 'ui');
            end();
          },
          cancel: end,
        };
      },
    },
    () => ({ frame: s.state.$frame.value, playing: s.view.playing.value }),
  );
  return (
    <TimeCanvasView refs={refs} testId="marker-editor" label="Markers over time">
      <TimeSlider
        frame={() => shownFrame(s)}
        range={range}
        count={count}
        height={top}
        onFrame={(f) => (s.state.frame = f)}
      />
    </TimeCanvasView>
  );
}
```

- Editors that show the same time (`'scene'` or `'film'` frames) take the same `timeViewOf(s, …)`
  and then share their zoom and place in it.
- `paint` reads what the component's last rendering found; a drag keeps what it changes outside the
  document, calls `invalidate()` and paints it, and stores it with **one** operator in `commit`.
  After `cancel` nothing may have changed. A drag without `cancel` (the scrubbing) ignores Escape.
- The current frame is read with `peek()` in `paintOver`: playing paints that canvas alone. Do not
  read `s.state.$frame.value` in a component that draws an editor.
- Rows: `rows: { height, scroll }` with the height of all rows in pixels; a point's `rowY` counts
  from the first row, whatever is scrolled out. The wheel then scrolls, and zooms with Ctrl.
- `wheel` sees the wheel first, for an axis of the panel's own (the values of a curve).
- Buttons and fields put over the canvas as children of `TimeCanvasView` work as anywhere.
- What a finger does differently: `p.touch` is true, a drag begins after 8 pixels, a drag that
  returns `null` moves the view, `hold` comes after half a second and the drag after it says `held`.

### Playing, and pictures of the film

| To                                                     | Use                                                                                                                                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Play, seek, scrub, read the film frame                 | `transportOf(s)` (`apps/web/src/playback/transport.ts`): `frame`, `playing`, `range`, `play({from, speed})`, `seek`, `scrub`, `toCut`, `listen(recipe)`, `peaks(sound)`, `levels` |
| The film and its strips, laid out once for each change | `cutOf(s)` (`apps/web/src/playback/film.ts`)                                                                                                                                      |
| A picture of a film frame, drawn in a worker           | `picturesOf(s).pool.draw({frame, width, height, quality}, urgency, signal)`                                                                                                       |
| A shot's little picture                                | `thumbsOf(s).get(shot)`                                                                                                                                                           |
| Whether a frame is drawn ahead                         | `previewOf(s).has(frame)`                                                                                                                                                         |
| The levels of the buses at a frame, for meters         | `transportOf(s).levelsAt(frame)`; `solo` holds the buses this person hears alone                                                                                                  |
| The script with its scenes, cast and shots             | `storyOf(s).told` (`apps/web/src/film/story/state.ts`); `openScene(s, number)` shows a scene                                                                                      |
| The exports of the film                                | `filmJobsOf(s.id)` (server), `localFilmsOf(s)` (made in this browser)                                                                                                             |
| What is chosen in the edit                             | `editStateOf(s).chosen`; `runTogether(s, ops)` runs several operators as one undo step                                                                                            |

`frame` changes with every frame played: read it with `peek()` in what draws an editor.

### Rows

`channelsOf(doc, ids)` (`packages/core/src/anim/channels.ts`) lists what is animated on objects as a
tree of groups and channels, each channel with its curve, its driver and a name to show. It reads
the document's own values: treat them as read-only.

### What changed

A session has three counters that components subscribe to. Read the narrowest one that covers what
the component shows:

| Counter         | Goes up with                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------- |
| `revision`      | every change of the document                                                                                     |
| `sceneRevision` | changes the 3D scene can show: objects, meshes, materials, curves, the world, the look, a shot's sets and lights |
| `filmRevision`  | changes of the film: script, shots, strips, sounds, markers, what the film adds to a shot, the frame rate        |

`changesScene` and `changesFilm` (`packages/core/src/doc/changes.ts`) decide it from what a change
names. A panel that shows a value at the current frame reads the frame with `shownFrame(s)`
(`apps/web/src/editor/shown-frame.ts`), which rests while the animation plays.

`useTextDraft` (`apps/web/src/ui/text-draft.ts`) keeps what is typed into a long text field and
commits it in batches; changes others make to the text meanwhile are merged into it.

## Limits

- The script page marks what its shots do not have yet, but has no revisions or coloured pages of
  its own: **Save as file** keeps a draft.
- Boards are drawn on one layer. Cards are dragged with a mouse; on a touch screen the arrows move
  them.
- The microphone records lines of the script, one microphone at a time. Other sounds are recorded
  elsewhere and brought in as files. Nothing takes noise or echo of a room out of a recording, and
  the delay of a microphone is not measured: with **Keep the moment I spoke at**, a wireless one may
  want a frame or two earlier.
- Only one operator that takes long runs at a time, and a stopped one begins again from the start.
  When it is done, a large change is taken over in one piece: the page may stand still for a few
  seconds then.
- The magnet holds moves, not rotations or scales. Copies (grass, leaves) are no surface for it.
- Every stroke of the brush that strews plans the set anew: in a large one that takes a quarter of a
  second. It has one width for a pen, however hard it presses.
- Texture Paint changes the base colour; roughness and relief come from materials and bakes. Two
  people may paint the same mesh, but a stroke is seen by the other one when it ends.
- The pictures of characters, sets and effects are drawn in the browser: on a slow computer the
  first of a set takes some seconds.
- Of motion capture files, BVH and FBX are read (`mocap.import`; docs/film-animation.md). An FBX
  file dropped with its pictures takes them along; one without a mesh becomes a clip.
- The media browser hears one sound at a time, whole; it does not cut sounds or pictures.
- Films and numbered pictures need the editor's server: a page without one refuses them and says so.
  Offline, pictures that were not shown before are grey cards.
- The viewport shows films on things of the scene. Another shot on a screen is drawn by the film's
  renderer only: in **Exact frame**, in the preview and in the finished film. In the viewport that
  screen is a plain grey blue.
- A setting that takes values of several quite different shapes is a text field for JSON; it says
  when what is typed cannot be read yet.
- The Dope Sheet moves, scales and deletes keys. Values and handles are the Graph Editor's.
- Markers are shown on the rulers; they are made, moved and named in the edit timeline.
- The edit timeline moves strips and shots; shots chosen together can be deleted together, not
  dragged.
- At the speeds of J and L the sound is higher, as on a tape. A change of a sound is heard within
  about a second.
- Loudness is measured again after a change of the sound: for some seconds the film plays at the
  gain it had.
- The preview keeps 256 MB of pictures, some ten minutes of film; past that the oldest go. One
  change of the scene makes all of them anew.
- Clips on an object's tracks are not keys: the Clip editor shows them, the Dope Sheet does not.
- Pose Mode poses one character at a time. Bones that only follow others by a constraint cannot be
  taken hold of: they show where they are led.
- Ghosts are drawn after the hand rests, not during a drag. With many characters in a scene only the
  active one has them.
- A recorded camera or object that has constraints or drivers keeps them: they go on over the keys.
  While a character is walked by hand its legs are a first idea; the planted steps come with the
  stored take, and a turn on the spot may make it arrive a little later than the hand did.
- The poses of the library that a project saves are clips of that project and travel with it.
