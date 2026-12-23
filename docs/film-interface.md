# The interface for making a film

The workspaces of a film's steps, the panels in them, and the time canvas on which keys, shots and
strips are moved. Code: `apps/web/src/ui` (workspaces, panels, `apps/web/src/ui/time`),
`packages/core/src/anim` (what the rows of a time editor are made from).

Part of [making an animated film](film.md).

## Workspaces

The tabs at the top follow the way a film is made, from left to right; on a phone they are a list. A
workspace chooses the tab the area under the viewport opens on, the panels in the right column and,
where it helps, how the viewport looks. Everything else stays where you put it.

| Workspace | For                                            | Below the viewport                     | Right column         | Entering it               |
| --------- | ---------------------------------------------- | -------------------------------------- | -------------------- | ------------------------- |
| Story     | The script and what it needs                   | Sequence, Timeline, Assets, Info       | Director (Shots)     |                           |
| Director  | Blocking: actors, cameras, shots               | every tab, opens on Sequence           | Director             |                           |
| Layout    | Building and placing                           | every tab, opens on the Timeline       | Properties           |                           |
| Modeling  | Shapes                                         | every tab, opens on the Timeline       | Properties           |                           |
| Shading   | Materials                                      | every tab, opens on the UV Editor      | Properties           | Material Preview          |
| Character | Bodies, faces, clothes, poses                  | Dope Sheet, Timeline, Assets, Info     | Properties, Director |                           |
| Animation | Keys and curves                                | every tab, opens on the Dope Sheet     | Properties           |                           |
| FX        | Particles, weather, simulations                | Timeline, Dope Sheet, Info             | Properties           |                           |
| Lighting  | Light and the look of the picture              | Timeline, Dope Sheet, Info             | Properties           | Rendered, camera view     |
| Edit      | The cut, sound, titles                         | Sequence, Timeline, Dope Sheet, Assets | Director (Shots)     | Camera view, Follow Shots |
| Deliver   | Checks and the finished file                   | Sequence, Info, Diagnostics            | Properties (Render)  | Camera view, Follow Shots |
| Scripting | The console and the log of what the editor did | every tab, opens on the Console        | Properties           |                           |

- What entering a workspace changes in the viewport is put back when you leave it for another one,
  except what you changed yourself in the meantime. Shading's Material Preview stays.
- The camera view is entered only when the scene has a camera.
- Tabs that do not fit scroll sideways; the active one is always scrolled into view.
- **On a phone** (760 pixels wide or less) the workspaces are a list in the top bar, and what a wide
  screen has in the right column, the Outliner and the workspace's panels, are tabs below the
  viewport. They open to about half the screen; drag the edge above them for another height.

`screen.workspace_set {name}` switches from a script or over MCP (`editor_command`).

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
with everything that belongs to them: their data, their materials and their bones.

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
(Shift adds, Ctrl takes away), click a row's name for all of its keys, press A for every key and Alt
+ A for none. With a finger: tap a key; hold it for half a second to add it to the selection, or
hold an empty place and drag to draw a box.

**Moving.** Drag a selected key: all selected keys move by whole frames and stop at the current
frame, at markers, at the ends of shots and at other keys when they come near; Ctrl (or ⌘) moves
them freely between frames. Alt + ← → moves them by a frame, with Shift by ten.

**Scaling.** Two or more selected frames have a bar over them, with a handle at each end. Drag a
handle to stretch or squeeze the time between the keys about the other end; drag the bar to move
them. The fields **From** and **To** in the header do the same with numbers.

Escape ends any drag without a change. A drag is one operator and one undo step when it is released,
nothing before.

| Operator                | Parameters                                                                   | What it does                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `anim.keyframes_move`   | `keys` [{`fcurve`, `frame`}], `delta`, `scale` (1), `pivot`, `round` (false) | Moves keys in time: scaled about `pivot` (their first frame unless given), then by `delta`; `round` puts them on whole frames |
| `anim.keyframes_remove` | `keys`                                                                       | Deletes them                                                                                                                  |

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

## While it plays

Playing draws the viewport and the current frame's line, nothing else: the panels rest on the frame
at which it began and show the current one when it stops, as Blender's do. Writing the script,
moving a strip, a note on a shot or a new marker never draws the 3D scene again, nor makes the
project's picture anew. Words typed into the script go into the project in batches, at a pause and
at the latest every few seconds, each one step of the undo.

## For those who build panels

### A workspace or a panel

`apps/web/src/ui/workspaces.ts` is the table above as data; the tabs, the phone's list and
`screen.workspace_set` read it. A panel joins it with one line in `apps/web/src/ui/film-panels.ts`:

```ts
registerPanel({
  id: 'script',
  label: 'Script',
  slot: 'right', // or 'bottom'
  workspaces: ['Story'], // where it is offered
  before: 'director', // its place among the workspace's panels: before this one; none: at the end
  load: () => import('./story/ScriptPanel').then((m) => m.ScriptPanel),
});
```

- The component gets `{ s }`, the open project's session. Its code is loaded when its tab is first
  opened, so that the first start of the editor stays small; while it loads the panel says so, and a
  failed load offers another try.
- `opens: true` makes it the tab its workspaces open on. `minHeight` is the least height of the
  bottom area while it shows. On a phone every panel is a bottom tab.
- The embedded director's desk loads neither `film-panels.ts` nor any of these panels, and must not:
  after its start it loads no code ([embedding.md](embedding.md)). What a panel shared with the desk
  gains is shown only where `isDeskRuntime()` is false.

### A time editor

`useTimeCanvas` (`apps/web/src/ui/time/use-time-canvas.ts`) gives a panel two canvases, one for what
it draws and one above it for what moves (the current frame, a box being drawn), sized to the
screen's pixels and painted at most once per animation frame. The panel says what to paint, what
lies under a point and what a drag of it does; the zooming, scrolling, pinching, scrubbing and
cancelling are done for it.

| Module           | What it holds                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `time-view.ts`   | The mapping of frames to pixels and back: `zoomAt`, `panBy`, `fitRange`, `ticks` in frames, seconds and timecode, `snapFrame` |
| `gesture.ts`     | A pure reducer from pointer events to `press`, `drag`, `commit`, `cancel`, `click`, `hold` and `pinch`                        |
| `time-canvas.ts` | The canvases, the merging of paints, the wheel, the gestures                                                                  |
| `paint.ts`       | The ruler, the shots and markers on it, keys, the current frame's line                                                        |
| `TimeSlider.tsx` | The ruler as a slider for keyboards and screen readers                                                                        |

Panels that show the same time (`scene` frames or `film` frames) give the same `time` and then share
their place in it.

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

- The Dope Sheet moves, scales and deletes keys. Values and handles are the Graph Editor's.
- Markers are shown on the rulers; they are made and named by the film's operators.
- Clips on an object's tracks ([film-animation.md](film-animation.md)) are not keys and have no row
  here.
