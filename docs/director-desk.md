# The director's desk

The director's desk turns the editor into a previs tool for AI video: you build a scene once (a
set, actors that walk, run, sit and ride, props from the [model store](model-store.md), physics),
cut it into shots (a camera and a range of scene frames each), let the solver place the cameras
from a shot description, check continuity across the cuts, and render every shot as a
frame-exact reference clip with the [video export](video-export.md). Its first consumer is the AI
video studio rideo, which embeds the desk in its storyboard: [embedding.md](embedding.md) is the
contract between a host and the desk (the host's scene brief in, the staged shots' reference clips
and results out), and [Staging from a brief](#staging-from-a-brief) says what the desk makes of a
brief.

AI video models are good at texture and light and bad at what a 3D scene gets right for free:
props and the sun stay on their side from cut to cut, the camera keeps to one side of the 180°
line, a kite on a string pulls against the wind instead of floating like a balloon, a rider sits
on the horse. The desk stages that once, in metres, and hands the model a reference video (and a
blocking line that says the same thing) for each shot.

Contents:

- [Concepts](#concepts): set, actors, props, shots, cut order and coverage, camera solver,
  camera moves, continuity checks, physics presets, kites and balloons, vehicles
- [Staging from a brief](#staging-from-a-brief): what a host's brief becomes, later briefs, the
  results per shot, and the [SceneBlocking v1](#sceneblocking-v1) format underneath
- [The agreement principle](#the-agreement-principle)
- [In the editor](#in-the-editor): the Director workspace, the Asset Browser, Export Video, and
  the embedded desk's [Library tab](#the-library-tab) and [Save to library](#save-to-library)
- [Over MCP](#over-mcp): the operators and their parameters, and a
  [worked example](#worked-example-a-kite-on-a-hill)
- [Coordinates](#coordinates)
- [Limits and known gaps](#limits-and-known-gaps)

## Concepts

Everything the desk does is an operator in the editor's registry (`desk.*` and `store.*`, 30
operators): menus and panels in the browser, `run_operator` and `batch` for MCP agents, one undo
step per call. The shots and the desk settings are part of the scene document, so they sync live
to every editor and agent that has the project open.

### The set

`desk.set_build` builds the set: a ground plane of `width` × `depth` metres (default 12 × 10,
centred on the origin) whose colour comes from what the ground is (`ground`: grass, sand, road,
wooden floor …, each with its colour), a SKY world whose sun stands at `sun_azimuth_deg` and
`sun_elevation_deg` (default 135° and 40°; a brief's time of day sets them), and with
`interior: true` four 3.2 m walls facing into the room (their backs are culled, so a camera outside
the room sees in). The sky sun is the one key light; with `sky: false` the world is the STUDIO
environment and one SUN lamp shines from the same direction. Building the set again replaces what it
built before, and the materials and lights only it used.

Landmarks (a barn, a lake, trees) are store models or plain objects; the solver pushes cameras out
of solid ones and lets them stand over water (`desk_shape: 'water'`, a store model's water part,
or a label whose head noun is lake, sea, river …).

### Actors

`desk.actor_add {kind, name?, color?, height_m?, location?, facing_deg?, pose?, in_water?}` adds a
rigged mannequin: an ARMATURE with fixed bone names and one low-poly mesh part per bone in the
actor's colour, with darker joints, a light visor and a dark nose that stands out from the face, so
the facing reads in every frame, in profile too (a previz's reviewer read a profile turned left as
facing right). `in_water: true` makes it a swimmer or a wader: it belongs in the water at every
frame (see the checks).

| Kind                             | Default height                      | Notes                                                                                                                                                                       |
| -------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `adult`, `man`, `woman`          | 1.7, 1.76, 1.64 m (top of the head) | humanoid bones `root`, `hips`, `spine`, `chest`, `neck`, `head`, `shoulder.L/R`, `upper_arm.L/R`, `forearm.L/R`, `hand.L/R`, `thigh.L/R`, `shin.L/R`, `foot.L/R`, `toe.L/R` |
| `child`, `toddler`, `elder`      | 1.2, 0.9, 1.65 m                    | a child has a larger head; an elder stoops slightly                                                                                                                         |
| `horse`, `pony`, `donkey`, `cow` | 1.6, 1.2, 1.1, 1.4 m (withers)      | quadruped bones plus a `saddle` bone: the four mounts                                                                                                                       |
| `dog`, `small_dog`, `cat`        | 0.55, 0.3, 0.25 m                   | quadruped bones `root`, `hips`, `spine`, `chest`, `neck`, `head`, `tail.1`–`tail.3`, `upper_leg` / `lower_leg` / `foot` × `.FL/.FR/.BL/.BR`                                 |
| `sheep`, `pig`, `deer`, `bear`   | 0.75, 0.65, 1.0, 1.05 m             |                                                                                                                                                                             |
| `duck`, `bird`                   | –                                   | not built yet: refused with the list of the built kinds                                                                                                                     |

Colours default to the cast palette in order (#ff8a3d, #3d8bff, #3dbe6b, #a35bff, #f2c230,
#ff5fa2, #2ec4c4, #e5484d). An actor is about 3,300–4,100 triangles.

- **Poses** (`desk.actor_pose {actor, pose, frame?, blend_frames=6, hold_frames?, layer='auto'}`):
  the ten of SceneBlocking v1 (`stand`, `walk`, `run`, `sit`, `crouch`, `kneel`, `lie`, `reach`,
  `point`, `wave`) plus `idle`, `talk`, `arms_crossed`, `hands_on_hips`, `carry`, `throw`, `kick`,
  `jump` (a hop on the spot: upright, the legs near straight with the toes pointed, the head level,
  the arms hanging at the sides, a bounce rather than a cheer; round 29's C1·S2 read the knees
  tucked and the arms bent forward as "pitched forward with one arm swung out", round 65's the hips
  and knees bent 20° and 40° under a head tipped up as "torso leaned back, muzzle tipped up, knees
  folded behind him"), `look_up`, `ride`, `sit_ground`, `hug` (both arms
  round something in front of the chest), `offer_hand` (the right hand held out low, to help
  someone up), `stumble` (a trip caught off
  balance: pitched forward about 30° over a near-straight leading leg, the hips near standing
  height, the trailing leg bent low behind, its foot just off the ground, the arms thrown out in
  front: a brace against what it falls on; swung up to the hips at 36°, it read as "a horizontal
  dive, not a grounded brace", rounds 52 and 53's C2·S1; a fall is its own `sit_ground` or
  `kneel`) and `point_up` (a point raised 30° above the shoulder line, the chin lifted with it: up a
  trail, at a summit; rideo's `point`); animals `stand`, `walk`, `trot`, `gallop`, `sit`, `lie`,
  `eat` and `look_up`. The gestures (reach, point, wave, talk, arms_crossed, hands_on_hips, carry,
  look_up, hug, offer_hand, point_up) move only the upper body when the actor sits, kneels,
  crouches, lies, rides or walks at that frame (`layer: 'auto'`; `'full'` always keys the whole
  body, `'upper'` never the legs). A gesture that moves the back takes it over a crouch (or a
  half-crouch) as the crouch bends it, turned as the gesture turns it from standing, so the lean
  stays under an offered paw (round 43's C2·S5: Rosie's back upright over her crouch, read as
  sitting on air); over the other stances it is the gesture's. A pose stays until the next one:
  `hold_frames` only adds a key where the hold ends, so key `stand` or `idle` after a gesture to
  end it.
- **Walking**
  (`desk.actor_move {actor, points, frame_start, speed_mps? | frame_end?, gait='auto', face_path=true, end_pose?, style?, style_amount?, in_water?}`):
  the armature object's location and heading are keyed along the path, and a gait is keyed for every
  cycle with the stride matching the speed, so the feet do not slide (planted feet drift 1–2 cm).
  Walk 1.3 m/s and run 3.5 m/s by default; animals walk, trot and gallop. Turns sharper than 135°
  split the path, with a stepped turn on the spot. The result gives the arrival frame and the length
  walked (corners rounded). `in_water: true` marks the frames of the move as a swim or a wade (the
  actor belongs in the water from `frame_start` to its end), `false` marks them as on land again.
  People take a manner with `style` (`old`, `sad`, `march` …) and `style_amount`, see
  [walks and stances](film-animation.md#walks-and-stances); mannequins walk plainly without one.
  `gait` also takes the name of a clip to go by.
- **Facing and looking**: `desk.actor_face {actor, facing_deg | target, frame, turn_frames=8}` turns
  the body (stepping round on the spot; turning whole off its feet, and over frames a pose keys its
  legs in, such as a rise from a crouch, whose keys steps would overwrite: round 43's C2·S6, Rosie
  turning to Sammy as she stood from a half-crouch, her hips at standing height over legs still
  bent for two seconds);
  `desk.actor_look_at {actor, target | null, frame, blend_frames=6}` turns the head toward an
  object, `null` looks ahead again.
- **Holding** (`desk.actor_hold {actor, prop, hand='right', frame, release_frame?}`): the prop
  glides into the hand over the 6 frames before `frame` (a CHILD_OF constraint on the hand bone
  whose influence is keyed 0 → 1) and the arm takes a carrying posture. At `release_frame` its
  visual transform is keyed; a prop with a rigid body falls or flies from there, one without stays
  where it was let go. With `hang: true` the hand closes round the handle on top of the prop, which
  hangs upright from it however the hand turns: a lantern goes before the body, a bucket or a bag
  beside the leg. In a project of a film that is so for everything whose name has a handle
  (lantern, hand lamp, bucket, basket, bag, suitcase, toolbox, kettle …) unless `hang` says no.
  What stands on a stick (umbrella, broom, rake, spear, flag, paddle, torch …) is held the same way
  by its stick: a long one so that it nearly touches the ground, an umbrella low, over the head.
- **Riding** (`desk.actor_mount {rider, mount, frame, dismount_frame?}`): a humanoid sits in the
  `ride` pose on the `saddle` bone of a horse, pony, donkey or cow, with the legs round the
  barrel.

Locomotion moves the armature object, never the `root` bone, so an actor's object transform is
where it stands: the camera solver, the checks, the subject tracks of the export and the
SceneBlocking export all read it.

### Props and the model store

`store.add {model, name?, location?, rotation_deg?, height_m? | width_m? | depth_m? | scale?, color?, params?}`
adds one of the 173 built-in procedural models at its real size: an EMPTY root with named parts, the
origin at the base centre, the front facing −Y. People and animals in the catalog are actors.
External models (Khronos samples, Poly Haven, Sketchfab, Poly Pizza, your own JSON catalogs) come
through the server's `store_add` tool or the Asset Browser and are normalized the same way, with
their licence and attribution recorded on the root. See [model-store.md](model-store.md).

### Shots, cut order and coverage

A shot is a camera over a range of scene frames, with what it should show:

| Field                                   | Meaning                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `name`, `enabled`                       | a disabled shot stays in the list but is left out of the cut                                                                   |
| `camera`                                | a CAMERA object (`desk.shot_add` makes one named after the shot when none is given)                                            |
| `frame_start`, `frame_end`              | scene frames, inclusive; the clip of the shot has `frame_end − frame_start + 1` frames                                         |
| `framing`, `angle`, `height`, `lens_mm` | the shot description the solver works from (below)                                                                             |
| `move`                                  | the camera move over the shot (one of the 20 moves below)                                                                      |
| `subjects`, `layout`                    | the actors and props it shows (the first leads), and the planned screen layout: who is left, centre or right, facing which way |
| `continuity`                            | `cut`, or `continuous` when the action carries on from the shot before                                                         |
| `pre_roll`                              | frames before `frame_start` that are animated and simulated but never exported                                                 |
| `notes`, `external`                     | free text (2000 characters), and the host's scene and shot it came from (a brief's or a SceneBlocking clip's)                  |

The **cut order** is the order of the list (`desk.shot_move` reorders it). Shots may overlap in
scene time: two cameras on the same action are **coverage**, and the cut decides which one the
film shows. `desk.shot_add` without a range puts the new shot after the last one (`duration_s`,
default 5 s at the scene's fps) and extends the scene's frame range. Two shots on the same camera
may not overlap (the second is refused, naming both); give each angle its own camera.

The desk settings (staging a brief or a SceneBlocking writes them) hold the set size, the main pair
of the 180° line (default: the two actors who share the most shots), the aspect the shots were
solved for (default: the render resolution's) and the video model's shortest and longest take: shots
outside them get a `duration_clamped` warning, and an export with `match_model_duration` pads or
trims the clips.

### The camera solver

`desk.shot_solve {shots?, enforce_line=true, fit_plan=true, keep_lens=false, only_missing=false}`
(and `desk.shot_add` / `desk.shot_update` when the description changes) places each camera the
way the solver of rideo's former desk did, the one SceneBlocking v1 documents were blocked with:
positions match its within 1.5 mm in the tests, and a camera only stands back from that position
when it would lose a subject during the shot.

| Framing            | Coverage (m) | Default lens (mm) | Look-at height |
| ------------------ | ------------ | ----------------- | -------------- |
| `extreme_wide`     | 10           | 18                | 0.5            |
| `wide`             | 4.2          | 24                | 0.5            |
| `full`             | 2.05         | 35                | 0.52           |
| `medium`           | 1.25         | 35                | 0.72           |
| `medium_close`     | 0.85         | 50                | 0.8            |
| `close_up`         | 0.45         | 85                | 0.92           |
| `extreme_close_up` | 0.22         | 100               | 0.93           |
| `over_shoulder`    | 1.1          | 50                | 0.88           |
| `pov`              | 2.5          | 28                | 0.9            |
| `insert`           | 0.35         | 85                | 0.55           |

- **Full**: the desk's own framing (rideo's stop at `wide`): the whole figure, about 0.2 m under
  its feet and over its head; a brief's words name it. A camera that stands back from a `full`
  shot reads as one until it reads as a `wide`, and a `medium` one as a `medium` until then.
- **Lens and sensor**: a 36 mm wide sensor (`sensor_fit: HORIZONTAL`); `lens_mm` 8–800 overrides
  the framing's lens.
- **Angle** around the subjects: `front`, `three_quarter_left` / `three_quarter_right` (±35°; ±50°
  for a lone subject in a host's previz: at 35° the hiking film's review read a three-quarter as
  "front-on to lens"), `profile_left` / `profile_right` (±90°), `back`, `over_shoulder`, `pov`.
  **Height**: `eye`, `low`, `high` (1.2 m above the head), `overhead` (4 m above the head). A
  brief's shot is `low` where its camera's words (its description's first sentence) stand the
  camera low: at knee, shin, ankle, ground or floor height or level, a low angle, a camera dropped
  or set low (`words.ts lowCameraAsked`; not a paw or a hand held at knee height, nor one refused:
  "never a low angle"). A wide otherwise stands its camera at 1.5 m at least (round 72's C2·S7:
  "tracking follow … dropped to knee height", "The camera also reads at standing height, not the
  planned knee height").
- **The plan** (`layout`): the solver keeps the camera whose view puts each subject on its planned
  side, facing the planned way (it tries front, both three-quarters, both profiles, back and both
  shoulders; an over-the-shoulder's near one, its chest and eyes past the frame's edge, is in it by
  the shoulder the picture shows: its words cut its head out, below), at the shot's first frame or
  at its last (a plan says how a shot looks once its moves
  are done as often as how it starts); `plan_mismatch` when none agrees, by the bodies' facings nor
  by where the faces look (a head turned with a look: square to the line between its ears, on the
  side a person's face points, so a neck and head turned together past a right angle from the
  body read that far round: round 54's C2·S2, Sammy's look back 130° round read as 50° round the
  other way), its misses said as at the later of the two where both disagree as far (the shot held
  once its moves are done: round 54's C2·S4, Sammy braced from the shot before at its first frame,
  seated turned to Rosie by its last, said to face "camera right", read so throughout); and when
  one it puts left or right of frame stands on the other side at the shot's first frame or its last
  though the plan agrees at the other: it crosses the frame (the hiking film's round 26: Rosie,
  planned at the right "from the first frame", walked in from the left to her mark there); and
  when a set piece its words (the shot's notes) put behind its subjects (it fills or is in the
  background or backdrop, "Pine wall and open sky fill the background"; it stands behind them; the
  background shows it; not one they stand the camera at, "from the fern-bank side") shows nowhere
  behind them at its first frame (`checks.ts backgroundsMissing`): the camera looks off the set
  (round 26: "S4 has no pine wall and no trail to point at"). The plan wins over the line (but in a
  host's previz, below).
- **The 180° line**: cameras that crossed the line of the main pair are mirrored to its side (orbits
  are exempt). A pair that swap sides within a shot, as its camera stood at its start (one walks
  past the other), move the line with them: the cuts after it keep the side they ended on
  (`line.ts lineCarried`), and `line_crossed` checks each cut against that side. A cut kept across
  the line (its camera on the other side at its first frame: a walk across the line filmed from the
  audience's side, a plan that wins over the line) is flagged, and shows the pair the other way
  round all the same: the cuts after it keep the side it showed, so the cut into it is the only jump
  (the hiking film's round 26: the shots after Sammy's walk past Rosie, seen from the meadow, turned
  back to the first side and mirrored the trail sign). An orbit carries nothing over.
- **In frame over the whole shot**: a camera is fitted over the shot's frames, not only its first,
  standing back at most about one framing step (twice its framing's distance, 2.4 times for `wide`,
  4 times for `extreme_wide`, never for `over_shoulder` and `pov`); a shot that names no angle may
  take a side angle that keeps its subjects at its framing. Animals are framed by their body length,
  flying props do not set the camera height, and `tracking_follow` and `steadicam_walk` follow the
  group. The result names each shot that stands back far enough to read as another framing
  (`widened`, `effective_framing`), loses a subject (`out_of_frame`) or gives up its plan
  (`gave_up`).
- **Seeing past bystanders**: a camera through which an actor the shot does not frame hides a
  subject (its eyes, or its body below them) steps up to 20° aside or 1 m up to see past them. In a
  host's previz the shot's own actors count too: one whose eyes another of them hides at the first,
  middle or last frame (one walking up in front of another).
  Subjects still hidden are listed in the result (`occluded`, with the frames and who hides them),
  and a warning (`occluded_subject`) suggests restaging, adding the bystander to the subjects or
  another angle or height; `desk.check` runs the same test through the camera as keyed. A rider's
  mount does not hide her, nor she it.

In a film (a project with a script, or with sets: `film.sets`) the solver also:

- looks past the pieces of the shot's sets, not only past what the desk put there: round the subject
  on its side of the line, higher and lower, and nearer with a wider lens (`desk/free-view.ts`). The
  result says where it went (`freed: {turned_deg, risen_m, nearer, move}`, `move` the part of the
  camera move there is room for) or that no view near its own sees its subjects (`blocked`);
- frames people as large as they are standing, however they sit or lie (`SolveSpec.stature`): a
  seated face is as large in a close-up as a standing one;
- keeps heads whole (`desk/heads.ts`: how large a head is with its hair): those the shot is of with
  as much room at either side, and who sits beside them whole or not there, for which it turns on
  the spot or takes a little longer a lens (`desk/whole-heads.ts`).

`desk.shot_add` with `from_view: {position, target, lens_mm}` places the camera at a view (the
viewport's, in the editor) instead of solving it.

### Camera moves

`move` on a shot (or `desk.camera_move {camera | shot, move, frame_start?, frame_end?, amount?}`)
keys the move over the shot's range; `amount` scales the library's distance or angle (1 by
default):

| Move                                | What is keyed                                                                      |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| `locked_off`                        | nothing                                                                            |
| `push_in`, `pull_out`               | 35 % of the distance toward or away from the subject, eased                        |
| `dolly_left`, `dolly_right`         | 1.5 m sideways, eased (a camera mirrored over the line keeps the screen direction) |
| `crane_up`, `crane_down`            | 2 m up or down, eased                                                              |
| `pan_left`, `pan_right`             | 30° of rotation only                                                               |
| `tilt_up`, `tilt_down`              | 15° of rotation only                                                               |
| `orbit_left`, `orbit_right`         | 30° round the target, at least 8 keys on the arc                                   |
| `whip_pan`                          | a 90° turn over 6 frames in the middle of the shot                                 |
| `handheld`                          | a NOISE F-curve modifier (3 cm, 0.012 rad), seeded by the shot                     |
| `steadicam_walk`, `tracking_follow` | follows the subjects, a key on every frame (steadicam with a 1.2 cm bob at 1.8 Hz) |
| `dolly_zoom`                        | the lens against the distance, keeping the subject's size                          |
| `drone_flyover`                     | a high arc that rises at least 4 m                                                 |
| `rack_focus`                        | depth of field on, focus from the nearest subject to the farthest, middle third    |

A camera keeps its roll (a dutch angle) through its moves, and a move on a camera that another
shot also uses keeps that shot's first and last view. In a [film](film-editing.md) a move is slower
and the camera rests before and after it
([shots from the script](film-editing.md#shots-from-the-script)); `frame_start` and `frame_end` of
`desk.camera_move` say when it moves in any project, and the camera holds outside of them. Several
moves one after the other, and a focus that goes to anybody at any moment or word, are
[marks of the camera](film-editing.md#several-pictures-in-one-shot) in a film.

### Continuity checks

`desk.check {shots?}` changes nothing and returns `{issues, lines, layouts, summary}`:

| Severity | Codes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| error    | `line_crossed`, `subject_out_of_frame` (at the shot's first, middle and last frame; a pan's or tilt's first and last), `camera_inside` (in a piece's geometry, not its box: over a deck or under a crown is not; water exempt), `missing_camera`, `tether_detached` (a kite's string left over 5 cm from its anchor), `walks_on_water` (an actor standing on water in the picture), `stands_inside` (an actor's body in a set piece: sunk into a footbridge's deck, standing in a rock), `subject_blocked` (a subject a set piece, a landmark or a prop hides from the camera) |
| warning  | `plan_mismatch`, `screen_direction`, `jump_cut`, `absent_in_frame`, `subject_hidden`, `subject_revealed` (brought in by a pan or tilt), `occluded_subject`, `body_in_water` (a physics body in water it does not float on), `actors_overlap` (< 0.35 m), `subjects_merged` (one figure in front of another in the picture), `off_ground` (an actor over or under the ground of a film's set), `outside_set`, `empty_shot`, `duration_clamped`                                                                                                                                  |
| info     | `physics_unbaked`, `shot_gap`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Objects put away by a hide key (scaled to nothing: `after: 'hide'` of `desk.tether_fly`, the actors
and props a staging hides in the shots they are not in) are nowhere at the frames they are hidden: a
subject hidden at a frame the check samples is `subject_hidden`, not `subject_out_of_frame`, a
hidden bystander is never `absent_in_frame` and hides nobody, and the solver frames the subjects
shown at each frame. `occluded_subject` is a subject hidden behind an actor the shot does not frame
(see above); `subjects_merged` is two it frames whose figures merge in its picture at its first,
middle or last frame (the frames a previz review reads): one 0.5 m or more behind the other with
less than a quarter of the narrower one's width across the frame between them, or at one depth one
covering half of the other (two side by side, shoulder to shoulder, are not), not over a shoulder
nor two in one place (`actors_overlap`);
its message says how far to move the nearer one across the frame, in rideo's x and z, to leave a
figure's width between them (round 42's C1·S5 and S7: Sammy's walks blocked to end in front of Rosie
as the camera off to one side saw them, "a visible band of grass between their silhouettes in every
frame" asked). A pan or a tilt turns away from its subjects by design, so only its first frame must
frame them; one it brings into the frame by its last frame instead is `subject_revealed`, and one in
the frame at neither is `subject_out_of_frame`. One its shot's words take out of the frame past a
side (`words.ts frameExits`, read from the shot's notes: "fully OUT of frame past the right edge on
the final frame") is out of it past that side by design once in it at the first frame, not
`subject_out_of_frame` (see the walk out of frame below). A rider and the mount she sits on move as
one: they are never the pair of the 180° line where she rides, and cross the frame once, as the
mount (`screen_direction`). One seated at a shot's start or end crosses the frame only on its feet,
from the first frame it stands to the last: a rise moves the chest from over the seat to over the
feet (round 37's C2·S6: Sammy, helped up off the pine's root, a third of a metre toward Rosie,
"crosses the frame the other way" than his walk on in C2·S7).

`subject_blocked` reads the same geometry: at a frame the shot samples where a subject is in the
picture, every sight line from the camera to its head, chest and hips meets a set piece, a landmark
or a prop short of the subject (but for its last quarter metre: what touches it hides nothing, and
what it holds is left out), from a camera that is not in a piece (camera_inside reports that one). A
pine between the camera and a child, the deck of a footbridge between a camera under it and the
child on it; an actor in the way is occluded_subject's. A brief's staging turns its cameras until
each subject is seen (Cameras see past set pieces).

An over-the-shoulder whose camera disagrees with its plan says what stands in the way of a camera
over the near one's shoulder, in its `plan_mismatch`: the set piece hiding the far one (else the
near one) from where a composed over-the-shoulder stands behind the near one, on the side of the
pair the shot's camera stands ("the Wooden Trail Sign stands between Sammy and Rosie, in the way of
a camera over Sammy's shoulder (move it, or them, so nothing stands between them)"). A camera
stepped in past it loses the near one: round 30's C1·S3, the trail sign's post between Sammy and
Rosie, "no shoulder-owner: Sammy's head is out of frame", which the blocking, told only that Sammy
was out of frame, kept.
It says too where its near one stands too near its far one to read as a shoulder: the camera,
standing back for the far one (all of one who settles in the shot: `solver.ts shoulderKept`), so far
behind the near one that the far one stands less than 1.4 times as far from it, the two of them
much the same size in the frame. It names how far apart they stand and where the near one would
stand, toward the camera from the far one, for the far one to stand 1.8 times as far from it ("Rosie
stands 0.45 m from Sammy, the camera 2.2 m behind Rosie, so Rosie shows nearly as large as Sammy,
not as a shoulder: stand Rosie about 1.1 m from Sammy toward the camera, about (x 0.35, z 1.31)";
round 46's C2·S4: "Not an over-shoulder — Rosie is a full figure at centre").

A host's shot's `plan_mismatch` (a brief's staging, read by its blocking model; rideo's own blocking
keeps rideo's sentences) also says how far to turn each of its planned cast (two at most) whose body
faces otherwise than planned through its camera at the shot's first frame and who holds its heading
(within 20°) and its mark (within 0.3 m) over the shot: the turn of its `facingDeg` that squares it
to the lens on the planned side (left, right: a profile), toward the lens (camera) or away from it
("Rosie faces right through it with Rosie's facingDeg about 121° higher"). A turn, not a heading, so
it holds whatever the desk turned the mark by (two who face each other open to the audience). None
for one of two who face each other across the set (within 60°, their line nearer across it than down
it: the camera keeps their eyeline; round 31's C3·S1, Rosie, opened toward a wide's lens, would have
been turned 75° away from Sammy), unless the other walks over the shot (more than 0.3 m: a walk
faces its path, and the desk opens no pair with a walker; round 67's C1·S5, Sammy walking past Rosie
on the near line toward her side of the frame, kept her square to the lens, told nothing), nor for
one held to the set (seated, or a set piece's surface within 0.5 m of its chest: a trip braced on
bark, a hug), whose body turned would leave what it holds (round 68's C2·S2: told in round 67 to
turn Sammy's braced body 170°, the blocking turned him off the trunk, "Look-back brace has no trunk
to brace against"), in a shot over a shoulder (its camera stands by the pair), or with a planned one
out of frame (a camera not where the plan's is). Two who face each other down the set, one behind
the other, are told: the desk opens no such pair, the near one's back to a lens on the audience's
side (round 52's C1·S2, Sammy 1.3 m in front of Rosie facing her, "facing right" and Rosie
"three-quarters left" asked: "Sammy back to camera, Rosie frontal"). Round 31's C1·S5: Rosie,
planned "in TRUE RIGHT profile", blocked at −21° toward where Sammy's walk starts, told only "Rosie
faces camera left, not right" through two re-blockings, and kept there.

A shot whose words keep one of its cast to a step or on its mark (`checks.ts stepsKept`: "one step
only", "one step, no travel across frame", "One clear step: leading boot lands …" (a step of one of
a few kinds: clear, small, careful, …, ending its words or followed by "only" or a stop, a colon
too; round 49's C3·S3, "One clear step: …", blocked as a 1.9 m walk toward the lens the check never
read), a step its words measure, whatever follows it, "one boot-length step frame right onto the
flush far gravel" (a boot's, a foot's, a stride's or a pace's length; round 59's C3·S7, "One
boot-length step only: …", blocked as a 0.8 m walk, "S7 travels far more than one boot-length"),
a half-step (half a step or pace: half a step's travel, more than words that keep it on its mark;
round 70's C3·S2, "Without travelling across the frame, she puts her leading boot down on the far
gravel a half-step to her right", kept on her mark, "Rosie never steps off the deck"),
"no travel", "stays planted", "both boots planted", "neither figure changes position"; not one that
never walks somewhere, "never walks to centre", nor one kept from travelling only toward or away
from the camera, "no travel toward the lens" (round 59's C3·S3, "total travel one boot-length, no
travel toward the lens", kept Rosie on the last boards her step was to leave, "Rosie never leaves
the deck in S3"); kept on it "for the rest of the shot",
after a step; the one of its cast the words' sentence (no stop inside a number, "at 0.58", ending
it) names last before them as its subject, not right after a word making it an object (at, to,
toward, beside, watching, tracking, …), and those
named with it, "Sammy and Rosie", else all of them; round 50's C1·S7, "head only tracking Sammy … —
she never walks to centre", kept Sammy from his two strides) has a `plan_mismatch` when that one's
feet go further from where they start, over the shot, than a step (40 % of its height on its feet)
for each step it may take and one and a half more: "Rosie travels 1.5 m in shot 'Shot 3', though its
words keep Rosie to one step (…): end the walk within a step of where it starts" (rounds 28 to 30's
C3·S3: "one step, no travel across frame", blocked as a 1.5 m walk across the frame and kept through
every re-blocking, the checks saying nothing of it).

A shot where one of its cast hugs nothing within reach (a mark or a beat posed `hug` with nothing
ahead of its chest within its arms' reach, nor a piece its beat turns or looks to a step or two off:
`contact.ts closeHugs`, kept in the brief's record) has a `plan_mismatch` naming the nearest set
piece one could hold (at least 1 m high and at most 1.2 m across its narrower side, within 3 m of
the mark) and where to stand at its bark facing it: "Sammy hugs nothing in shot 'Shot 4': its
blocking poses Sammy hugging, but nothing stands within reach of Sammy's mark; the trail pine
stands 1.0 m from it: stand Sammy at its bark, about (x 1.25, z -0.05), facingDeg 115, or pose
Sammy otherwise" (round 46's C2·S4: Sammy's hug of the pine carried on from C2·S2, re-marked 1.2 m
off it beside Rosie and staged upright hugging the air, "Opens upright, not braced", the blocking
told only that the camera disagreed with the plan).

So does one where one of its cast sits on nothing (a mark or a beat posed `sit` that
`contact.ts closeSits` finds no seat for within a metre of its hips, kept in the brief's record),
naming the nearest set piece of seat height beyond that (from 0.15 m up to 0.2 m over where its hips
rest, not a bush), how far it stands from where the hips are and where it stands, and where to stand
it: "Sammy sits on nothing in shot 'Shot 4': its blocking poses Sammy sitting, but no seat stands
within reach of Sammy's mark; the root seat stands 5.6 m from where Sammy sits, at (x -4.40, z
-3.40): stand it under Sammy, about (x 0.10, z 0.20), or pose Sammy sit_ground" (round 70's C2·S4 to
S6: the blocking moved the root seat to a far corner of the set, its words keeping it out of C2·S3's
frame, and Sammy sat on air three shots running, "Sammy sits on air", the staging's warning never
reaching the blocking).

A shot whose one walker (one that moves more than 0.1 m: a step counts, which the step limit may
keep a walk to) ends its walk on another surface than its words set it on ("on the far gravel",
"onto the flush far gravel": the words after on or onto up to the first that follows the name, each
of them but a few that name no thing (flush, same, top, flat, open, clear, …) a word of one set
piece's or prop's label; words of a deck, "on the LAST BOARDS", the deck, boards or planks of the
one footbridge or pier the set has, unless they set a part of one on it, "her trailing boot on the
last board") has a `plan_mismatch`. The walker's words are those after its name in a sentence, or in
one naming none of the cast before them that names the walker or none of the cast ("Sammy walks
onto the far gravel while Rosie waits on the deck": the far gravel), and of all the surfaces they
name, the one named last, a walk's words running as it goes: "both boots on the near gravel …
settles until both feet are flat on the deck" names the deck (round 60's C3·S4, where the near
gravel the shot opens on was taken for where the walk ends, Sammy's walk kept to a step 1.7 m short
of the footbridge, "the first step onto the deck never happens"), "starts with both boots on the
last boards … onto the far gravel" the far gravel; a name more than one label has names none. The
`plan_mismatch` says what it ends on (the top under its feet at the shot's last frame,
`stand.ts standTop`) and how much further along its walk that surface's top begins (2 m at most):
"Sammy ends the walk in shot 'Shot 7' on the Wooden Footbridge, though its words set Sammy on the
far gravel bank, whose top it reaches about 0.30 m further on, at (x 1.84, z 0.70)" (round 48's
C3·S7: "One step only … Sammy sets his leading boot flat on the far gravel", his walk kept to a step
on the deck, "Sammy never reaches the far bank"). When the shot's words keep that walk to a step
(`checks.ts stepsKept`), which no longer walk in the blocking gets past, the message says where to
start it instead, the whole step moved on as far as that surface's top is and a step more: "Mira
ends the walk in shot 'Shot 1' on the footbridge, though its words set Mira on the far gravel bank,
whose top it reaches about 1.25 m further on, at (x 3.26, z 0.00); its words keep the walk to one
step ("one boot-length step frame right onto the far gravel"), so start it 1.40 m further on, at
about (x 2.90, z 0.00), for it to end at about (x 3.41, z 0.00)" (told only where the gravel's top
begins, a blocking walking further on is kept to the same step). A walk that ends on that surface
but within a boot (0.15 m) of its edge, the point that far back along the walk on another, ends with
a boot on each and has one too, with how far on to end it for both boots to stand on it: "Sammy ends
the walk in shot 'Shot 7' with a boot on the edge of the far gravel bank, the other on the Wooden
Footbridge, though its words set Sammy on the far gravel bank: end it about 0.10 m further on, at
about (x 0.23, z 0.70), both boots on it" (round 60's C3·S7: kept to a step ending 8 cm past the
deck's end, "still standing on the last boards with the deck rail behind his legs"), or, kept to a
step, where to start it. One of a shot's cast who stands (moves no more than that)
on another surface than the words of a sentence naming it set it on (not a part of it: "her front
boot on the far gravel") has one too, when that surface's top is within 2.5 m of its feet: what it
stands on, how high, and where to stand, a step past that surface's edge where it is nearest off an
end of what it stands on (along its longer side: off a footbridge or a pier), else round it: "Sammy
stands in shot 'Shot 1' on the Wooden Footbridge, 0.81 m up, though its words set Sammy on the near
gravel bank, whose top begins about 1.80 m away: stand Sammy at about (x -4.35, z 0.70)" (round 56's
C3·S1: "Sammy frame LEFT on the NEAR GRAVEL, clearly off the deck", marked inside the end of the 6 m
deck, "Sammy is on the deck, not on the near gravel"). When that surface is a piece of the host's
blocking and the one its words set on it ends the walk or stands on the ground, the message says how
to move the piece instead (never a footbridge or a pier, which crosses the water or meets it): as
far as that surface's top is and a step more, back toward where the walk ends or toward where it
stands, and where the piece's middle comes to: "Mira ends the walk in shot 'Shot 1' on the ground,
though its words set Mira on the far gravel bank, whose top it reaches about 1.30 m further on, at
(x 4.90, z 0.00); or move the far gravel bank, a piece of the blocking, 1.45 m back toward where
Mira ends the walk: its middle at about (x 4.75, z 0.00)". A walk its words keep to a step goes no
further, and a bank the blocking laid for a longer footbridge than the desk builds stands off its
end (round 57's far gravel bank, laid 1.56 m past the end of the footbridge once its words built it
2.7 m long).

`stands_inside` reads the set pieces' geometry, not their boxes (`stand.ts` `bodyInside`): an actor
is in a piece when one of its tops crosses most of five upright lines through the actor's feet (the
point and four around it) between 10 cm above them and its head's height (sunk into a footbridge's
deck, a table or a rock lower than it), or when it holds the actor's hips or chest all round (a
trunk, a rock taller than it, a wall); the room under a tree's crown and a footbridge's deck under
someone stood on it are not in it, nor is the seat of one who sits: with its hips lower over its
soles than 42 % of its height (sitting, crouching, kneeling, lying: `DeskScene.seat`), a top from 20
% of its height under its hips up to them is what it sits on (round 23: Sammy, seated on the pine's
root, "stands inside" it). A prop the actor holds, a rider, an actor renders do not draw and one put
away by a hide key are left alone. It looks at the shot's samples where the actor is in the picture.

In a film ([film-sets.md](film-sets.md#filming-in-a-set)) the sets of the shot count as pieces for
`camera_inside`, `subject_blocked` and `stands_inside`. `off_ground` is an actor over or under what
the set carries it on: not one who jumps, rides or sits, nor a bird in the air. Who has a place in
the shot's scene (`film.stage`) is never `absent_in_frame`, nor is one a piece of the set hides; and
who sits on the ground before somebody seen from the chest up is not `subjects_merged` with them.

Water is the water part of a store model (the lake's, the sea's, a fountain's, a trough's, a
well's), a mesh whose `desk_shape` is `water` (the water landmarks of a staging), and a landmark,
prop or set piece whose label names water ("the pond"), a SceneBlocking's boxes and cylinders too
(its blue "river" box); a mesh renders do not draw (its own `hide_render`) is none. Its footprint is
its own polygons that face up (a box of water's top), never a box around them, so the lake's sandy
shore is dry ground. `walks_on_water` looks at every actor in the picture every 6 frames (and finds
the first and last frame of each stretch to the frame), and at every frame between two of them near
water, so a dash across a ditch is seen: the actor's mark (its origin, where its feet are) over
water whose surface is within 15 cm of it. A rider is left to her mount and a rower to the boat that
carries her (an actor parented to anything but a plain empty, or held to it by a constraint); an
actor renders do not draw, one put away by a hide key, one whose lowest point clears the water by 10
cm (a jump) and one on a bridge or a pier deck over the water are not on it. A swimmer or a wader
belongs in the water: `desk.actor_add {in_water: true}` marks every frame of an actor,
`desk.actor_move {in_water: true}` the frames of a move (`false` takes them out again), and a
SceneBlocking import marks the shots in which an actor stands in its water; the check leaves an
actor alone at the frames its `desk_in_water` names (`true`, or spans such as `'..12, 30..40'`).
`body_in_water` looks at the bodies physics moves (baked keys on every frame, a rigid body the bake
will simulate every 6 frames): the middle of the body over water, its bottom at or under the
surface, until the frame `desk.physics_bake` let it float from (its `desk_floats`).

`lines` gives each shot's blocking line, a sentence a host can put into its prompts (in the
sentence format of SceneBlocking v1), e.g. "Blocking: Ada is left of frame, facing right. Light: the
sun is ahead of the camera, behind the scene." The export's manifest and the shot results carry the
same line, from the same staging as the clips. One whose face, by itself, reads another way than
its body (a head turned with a look: to the camera, three-quarters to a side, to a side or away) is
said with it: "Sammy is right of frame, facing right, the head turned to the camera" (round 56's
C2·S2: the line said only "facing right" of Sammy, braced on the pine with his head turned back
over his shoulder, and the review read his face "frame RIGHT into the trunk"). The moves sentence
says a head that ends the shot facing another way than it starts and than its body ends:
"Sammy's head turns to the camera."

### Physics presets

The presets give props rigid bodies that start at a frame, and fit the rigid body world to the
frames the bodies need:

- `desk.physics_setup {objects, kind='active', shape?, mass?, friction?, restitution?, ground=true}`:
  `active` (falls and collides), `passive` (a floor, a wall) or `animated` (follows its keys and
  pushes active bodies); SPHERE for balls (by name or store tag), BOX for other bodies, MESH for
  passive ones; a passive ground at z = 0 when none is under them.
- `desk.physics_drop {objects, frame, height?}`,
  `desk.physics_throw {object, target, frame, flight_s=1, spin?}` (the launch velocity that lands it
  on a point or an object after `flight_s`),
  `desk.physics_push {object, direction, speed_mps, frame}`.
- `desk.physics_bake {frame_start?, frame_end?, objects?, water='float'}`: keys the simulation and
  removes the rigid bodies and the hold constraints of held props, so renders and exports need no
  simulation (at most 2,000,000 body frames per bake). A store model's body moves the model's root,
  so the model stays one object. Bodies that reach water float there (below); `water: 'ignore'` keys
  the simulation as it is.

A body with a start frame follows its keys, its parent or the hand that holds it until then
(kinematic), and is simulated from there with the velocity it had (plus any launch velocity): a
ball thrown from a hand leaves at the hand's speed.

Water is no collider of the simulation: a ball rolls over a lake as over the ground. The bake
follows each body instead, and from the frame its middle comes over water with its bottom at the
surface (or reaching it by the next frame) it keys the body floating: the impact leaves it at most 2
m/s, which dies away with a time constant of 0.7 s, so it drifts at most 1.4 m on from where it
touches the water and stops at the water's edge; its centre settles a quarter of its radius under
the surface, but never deeper than half the height its top stands above it, so the top of a frisbee
or a book stays out of the water, and bobs up to 1.5 cm (less for a flat body) at half a hertz; its
spin dies down, and a flat body (its thinnest side at most half its largest) turns to lie flat on
the water. A body denser than water (the rigid body's mass over the volume of its collision shape)
sinks to two radii under the surface in about a second instead. The frame it reached the water is
kept in its custom property `desk_floats`, the result lists it in `floats` (the frame, the water,
whether it sinks), and a bake to the simulation's end keys a floating body until 3 s after that
frame. The same keys come out of the same scene every time.

`desk.physics_throw`, `desk.physics_drop` and `desk.physics_push` warn when the body reaches water
in the simulation (it lands in it, or rolls or bounces into it after coming down on dry ground),
`desk.actor_move` where a path crosses water (the metres along the path and about when; not for a
move made in the water), and `desk.actor_add` and `store.add` (people and animals) where an actor is
put down on water; their advice names a bridge's deck for a path and `in_water` for a swimmer or a
wader.

### Kites and balloons

`desk.tether_fly {flyer, anchor, anchor_bone?, length_m, wind_dir_deg, wind_mps, frame_start, frame_end, launch_frames?, tail=true, string=true, seed?, after='hold'}`
flies a kite or a balloon on a string tied to an anchor, usually an actor's hand
(`anchor_bone: 'hand.R'`), in seeded wind with gusts and lulls. The string is never longer than
`length_m` and the kite never goes below the ground; a kite flies at about 55° above the anchor in
6 m/s of wind (53–55° over three seeds), lower and less steadily in light wind (33–45° in 3 m/s),
and dips in the lulls. It rises over `launch_frames` (default: the string paid out at 2.5 m/s, at
least 2 s; 0 starts already flying). The string is an object of its own (`desk_role: 'string'`),
drawn by the video export as a line at least 2 px wide, so it never vanishes at a distance. After
`frame_end`, `after` decides: `hold` leaves the kite where the flight ends, `hide` hides kite, tail
and string, and `land` brings a kite down to lie on the ground downwind (1.6 times as long as a
stone dropped from its height takes, at least 1.5 s). A kite can fly again: each flight keys only
its own frames and reuses the string and the tail, one flown over an earlier flight replaces it from
its `frame_start` on, and between two flights kite, string and tail stay as the earlier one left
them. The flight keys the string where the anchor is at each of its frames, so fly the kite after
the anchor's own moves: an anchor walked, posed, mounted or handed a prop afterwards leaves the
string behind. `desk.check` reports a string more than 5 cm from its anchor (`tether_detached`),
and `desk.actor_move`, `desk.actor_pose`, `desk.actor_face`, `desk.actor_hold` and
`desk.actor_mount` warn when they leave one behind; `desk.tether_fly` again with the same options
ties it back on.

### Vehicles

The catalog's vehicles (sedan, hatchback, SUV, pickup truck, van, bus, bicycle, motorcycle, rowboat,
sailboat) share a rig: an EMPTY root, `body`, `wheel.FL/FR/BL/BR` turning about their hub and
`steer.FL/FR` pivots, and `saddle` empties for riders.
`desk.vehicle_drive {vehicle, points, frame_start, speed_mps | frame_end}` drives one along a smooth
path with an eased speed: each wheel turns with its own travel (no slip), and the front wheels steer
into the turns (at most 35°, 120°/s).

## Staging from a brief

A host that embeds the desk ([embedding.md](embedding.md)) describes a scene in words, not in
metres: a `SceneBrief` with the frame rate and size, the set (its description, whether it is an
interior, the time of day), the cast, the elements (the location and the props) and the shots, each
with its duration, description, action, cast, framing, movement words, planned layout and
continuity, and no positions. `stageBrief(doc, brief)` (in `@3d-editor/core`; the operator
`desk.stage_brief`, and `desk_stage_brief` over MCP) stages it in a project without shots, as one
undo step, and runs in a web worker as well as on the server:

- **Frames**: the scene takes the brief's fps and size. Each brief shot becomes a shot of
  `max(1, round(durationSec × fps))` frames, in brief order from the scene's first frame, back to
  back except before a cut where a rider gets on or off a mount between two shots: that cut gets a
  pre-roll gap before it (`pre_roll_frames` of `desk.stage_brief`, default 12, at most 1000), where
  the change is animated. Each is named `Shot N` (its index + 1), with the brief's description and
  action as its notes, and with the host's ids
  (`external: {source: 'host', clip: <scene id>, shot: <shot id>, index}`), so the results name the
  host's shots.
- **The cast**: an actor for every cast member a shot casts (its `castIds`, and those its planned
  layout names besides); a member in no shot is left out, with a warning. Its kind is the hint when
  the hint names a kind the desk builds ("child", "dog", "golden retriever"), a person read from the
  words when the hint says "person", else read from the name and description (age and gender words;
  an animal that rides, or holds a prop it does not carry in its mouth, is a person). A description
  that opens with rideo's identity line, `Name: <age> <gender>, <build>; <marks>; wearing …`, gives
  the person's age and gender (`Bo: 6 male` a child, `Tom: 72 male` an elder,
  `Ana: early 30s female` a woman; 3 and under a toddler, 12 and under a child, 65 and over an
  elder). The line runs to its first sentence end (see [Briefs](#limits-and-known-gaps) for where
  a sentence ends): a period inside a number (`1.85 m`), after a title (`Dr.`, `Mrs.`, `St.`) or
  an initial (`Dr. Okafor`, `St. Ives`, `J. Smith`) unless a capitalised sentence opener follows,
  or after an abbreviation no capital follows (`approx. 160 cm`, `e.g. a scar`) does
  not end it. An age may be written out: `early twenties`, `30-ish`, `thirty-something`,
  `18 months` (a toddler); early, mid and late put an age 2, 5 and 8 years into its decade, so
  `late sixties` or `late 60s` is an elder (teens, and words such as "elderly", are not read as an
  age but as age words). A line whose first item ends with a gender word (male, female, man,
  woman, boy, girl, non-binary) is a person's whatever its age says, unless the line names an
  animal as what the member is before its first `;`, as its age, ethnicity or build
  (`Pip: 3 male, golden retriever, small`, `Kit: kitten female`, `Rex: young male, beagle`): then
  it is that animal. An animal word there is a feature of a person instead before a body part or a
  look ("bull neck", "doe eyes", "horse face", "pony tail"), or after "as a" or "like a" ("strong as
  an ox", "as strong as a big old bull", "thick-necked as a bull", "built like a bear"), but not
  "as" after a word that gives a role: a past participle, any ending in "-ed" and the common
  irregular ones, after a hyphen too ("retired as a race horse", "driven as a carriage horse",
  "hand-reared as a foal", "bottle-fed as a lamb"), unless it says what the member has or is like
  ("thick-necked", "quick-witted"), a form of work, use, breed, train, serve, act, double, live,
  run, compete, perform or volunteer ("worked as a plough horse", "doubles as a gun dog"), or
  "home", "life", "up", "out", "away", "over", "years" or "family" ("brought home as a puppy",
  "began life as a race horse", "given away as a puppy"). Another word between the role word and
  "as" makes a likeness ("used mainly as a pack horse"), and an animal named only in a likeness is
  not one ("Babe: 4 male, blue, strong as an ox" is a person unless the sentence after the line
  names the ox). "Bear", "bull", "ox" or "gorilla" before a build word is a person's build when the
  line's outfit names a garment only a person wears (a shirt, a suit, jeans, a jersey, a cassock,
  shoes and others, next to an animal's gear too: "White, bear build; wearing a flannel shirt",
  "Irish, bear build; wearing a black cassock and a white clerical collar"); otherwise it names the
  animal whatever the ethnicity and marks say ("brown, hulking bear build", "Hereford, massive bull
  build", "White, bear build; beard", "Black, old bear build; wearing a faded circus collar"), as
  "sturdy pony build" names a pony;
  before another animal word the later is the animal ("cattle dog" is a dog), unless it is the
  young, the sex or a breed word ("Shetland pony mare", "bear cub"), or the first is a breed of dog:
  the first breed of a cross names it ("golden retriever-poodle mix" is a retriever, not a small
  dog). In the first item only the age can name the animal (`puppy male`). Animal words among its
  marks ("bull neck", "doe eyes", "a parrot on his shoulder") or in the name ("Wolf") do not make a
  person an animal, unless the sentence after the line names the animal ("A curious white duck.").
  An animal word that says what a member has or resembles is not what it is: a possessive ("crow's
  feet"), one before "-like" ("a crow-like old woman") or before a hyphened "-ed" word
  ("bull-necked", "doe-eyed"), "a bear of a man", as before "tattoo", "costume" or "ears".
  An animal the desk has no figure for stands in as the built kind nearest its size, with a warning:
  birds and small animals as a `cat`, foxes and wolves as a `dog`, goats as a `sheep`, big cats as a
  `bear`, big grazers as a `cow`, camels and zebras as a `horse`. `heightM` sets its height (an
  animal's is the top of its figure, as in [SceneBlocking v1](#sceneblocking-v1): its withers come
  out lower). Each stands where the first shot that plans it puts it (left −1.2 m, centre 0, right
  +1.2 m, a second one on a side 1.2 m behind the first, facing as planned for a front camera), the
  others in a row at the front, and is hidden in the shots that do not cast it.
- **Props**: an element of kind `prop` is the built-in model its name names (else a 0.4 m cube in
  the colour a colour word of its name or first sentence gives), one of kind `other` only when its
  name names a built-in model (a style is not staged, with a warning), and `location` elements are
  words for the set. A prop a shot's words give to a cast member ("Mira runs with the kite") is in
  that member's right hand in the shots they are in, and put away in the others; a held kite or
  balloon flies on its string over those shots instead. Any other prop stands 0.7 m beside the first
  cast member of the first shot that lists it, on a side clear of the others. A built-in model is
  built at its own size, unless nobody holds it and its words say how long it is: its element's
  description, or a sentence of the set's or a location's words whose subject is the prop ("The
  Wooden Footbridge is …", by its name or the name's last word), giving a count of metres, steps,
  strides or paces and then "long" ("3 m long", "two metres long", "its deck only a few slow panda
  steps long": "a couple of" two, "a few" three, "several" four, at most three words between the
  count and the steps; a step 0.4 of the height of the cast's tallest member on two legs, as the
  step checks measure one). The model is then scaled whole so that its longer side on the ground is
  that long (`words.ts lengthSaid`). A footbridge is never shorter than the stream, creek or river
  of the set that runs under it and its banks: the water's width and 0.6 m at each end. Round 57's
  footbridge was the model's 6.12 m, though the scene's words make its deck "only a few slow panda
  steps long", so Sammy on the near gravel and Rosie on its last boards stood 6 m apart, and the
  two-shot whose words ask each to fill half the frame's height came out as a wide ("Two-shot
  renders as a wide, figures far too small"); it is now built 2.7 m long, over the 1.5 m stream. A
  built-in model with a handrail (the footbridge's `rail_height`, 0.95 m over its deck) is built
  with it as high on the cast as on an adult of 1.7 m: its tallest member on two legs's height over
  1.7 m times the model's own, never under 0.3 m, the model's own height for a cast with a member
  1.7 m or taller, or none on two legs, whatever the model is scaled by, but within the heights the
  model takes (`rideo/import.ts railParams`, for a brief's staging and its updates alike). Round
  49's footbridge rail at 0.95 m stood at the 1.2 m pandas' shoulders, "near handrail bars across
  Sammy's whole body" from any side, and is built at 0.67 m, their hips (the element's own words: "a
  top rail and one lower rail on short posts"); on the bridge built 2.7 m long, the 1.5 m the model
  takes at most comes to 0.66 m.
- **The set**: an interior when the brief says so, else when the words of the set and the locations
  name a room before any outdoor place ("inside", "flat", "bar", "cafe", "factory" or "museum" with
  an outdoor place right after it says where that place is, as in "deep inside the forest" or "the
  cafe terrace", but a room's name always names a room, and an outdoor word that names a building is
  not the place: "the kitchen of the lake house", "inside the park's cafe"; boats, ships, yachts,
  sheds, tents, caravans and other shelters are buildings: "inside the river boat", "inside the
  garden shed"), or when "inside" or "indoors" opens a clause after outdoor words, on its own or of
  a room or a building ("a cabin in the woods, inside by the fire", not "the garden, inside the
  gate"); a deck (a boat's or a house's) is outdoors, unless "below deck", but a deck of cards
  (between "of" and "cards" at most one word of any kind, then up to three that describe cards: "a
  deck of his cards", "a deck of worn old playing cards", "a deck of Bicycle playing cards"; "on the
  deck of the ship cards are dealt" and "on the deck of the galleon sailors play cards" are the
  ship's), a tape, cassette, DJ or skateboard deck and a deck chair are not; its ground from the
  first ground word they name (grass, sand, snow, ice, wood, carpet, dirt, stone), else a wooden
  floor inside and plain ground outside; the sun from the time of day (below). Open water that the
  set or a location names (a puddle, pond, pool, fountain, stream, brook, creek, canal, river, lake,
  lagoon, loch, reservoir, bay, harbour, sea or ocean; not after "no" or "without") is a water
  landmark of its size (a pond 5 × 4 m, a lake 20 × 10 m, a river a strip 30 m long and 6 m wide,
  the sea one 80 × 30 m) on the side its clause gives it (on the left, on the right, in front,
  behind), behind the cast when it gives none, and 1.5 m clear of the cast and the standing props,
  so nobody starts out on it. A stream, a creek or a river with a footbridge among the standing
  props runs under the bridge instead, across its span (along z, through its middle), where along
  the span it keeps clearest of whoever stands off the deck, 0.6 m in from each end (its banks). The
  set is at least 12 × 10 m and grows to hold everything with a 2 m margin (at most 200 m).
- **Cameras**: the brief's framing, else the one its description's first sentence (else its
  action's) names first ("Wide establishing frame" a `wide`, "close-up", "over the shoulder" …; not
  one it says the shot is not, "not a wide"), else `medium`; a `medium` whose words name a full shot
  ("Medium full at eye height", "full-figure medium") or ask for the feet inside the frame ("from
  the dirt below her boots", "framed from boots to a head's width above", "from both pairs of boots
  on the dirt to a head's width above", "both pairs of boots inside frame", "clearly visible
  footfall") is a `full` (rideo's framings stop at `wide`). The brief's `move`, else the one its
  movement words amount to (`dolly_in` a `push_in`, `tracking` a `tracking_follow`, a `pan` or an
  `orbit` the way its words turn, `steadicam` a `steadicam_walk` …; words the desk does not know are
  a locked-off camera, with a warning); its `lensMm`, else the framing's. Every camera is solved
  from them and fitted to the shot's planned layout without enforcing the line, as [the agreement
  principle](#the-agreement-principle) has it: the plan wins.
- **Checks**: `desk.check` runs on the staged shots. The report gives, per brief shot, the desk
  shot, its frames and camera, the cast staged (with the kind and why), the props (with who holds
  them), the issues with the host's shot ids, and the warnings: what the desk read differently from
  the brief, or could not stage as it says. Fix the check's errors (`line_crossed`,
  `subject_out_of_frame`, `camera_inside`, `missing_camera`, `tether_detached`, `walks_on_water`,
  `stands_inside`, `subject_blocked`) and `plan_mismatch` before a host's references are exported:
  the staging is the desk's guess at what the words mean, and `desk_shot_results` lists what is left
  per shot.

| `timeOfDay`   | Sun azimuth | Sun elevation |
| ------------- | ----------- | ------------- |
| `dawn`        | 95°         | 4°            |
| `morning`     | 120°        | 25°           |
| `noon`        | 175°        | 68°           |
| `afternoon`   | 225°        | 40°           |
| `golden_hour` | 255°        | 10°           |
| `dusk`        | 268°        | 3°            |
| `night`       | 200°        | 35° (a moon)  |
| none          | 135°        | 40°           |

The azimuth is the one `desk.set_build` takes (0 in front of the set, 90 to its right, 180 behind
it): the day runs from the right of the set over its back to its left, so a front camera sees the
morning light come from its right and the evening light from its left.

`briefRecord(doc)` says what a project was staged from (the host's scene id and the brief's hash).
The record lives in the document (the scene settings' `brief`), so it travels with the desk state a
host stores. `briefChanges(doc, brief)` lists how a later brief differs from the one staged, as far
as an update acts on it: as the contract's `BriefChanges` (shots added; staged shots removed; shots
retimed, whose frame count changed, by a new duration or a new frame rate, to a length the desk shot
does not have already; shots recast; cast members added that a shot casts, and removed ones whose
actor is staged), and in `other` (the desk's own, left out when empty) what else an update acts on:
the frame rate and size, the set, the props, shots with a new camera plan, shots of the desk with
new words or numbers, cast members with an actor renamed (not one the desk gave the new name
already) or of another kind or height. A shot removed in the desk counts only when the brief changes
its length, cast or camera plan (an update stages it again). It is null exactly when an update would
change nothing of the staging and refuse no library pin the record does not refuse already; such an
update gives only the warnings every update of the brief repeats (how the desk reads the brief, a
shot whose length was changed in the desk, a cast member kept as the kind staged), so a desk that
offers the update on a non-null value offers it whenever it does something. A lens and move the host
gives back as the desk staged them (copied from the shot results) are no change.
`briefChanges(doc, brief, {units})` counts the library pins whose unit the desk holds ([library
units](#library-units); headers are enough): what an update does with them is named in `other` only,
in the desk's words ("the set from the library", "a new version of the library set", "another
library set", "the set from the words (no library set)", "1 cast member from the library", "2 cast
members with a new library figure", "1 cast member back to a mannequin", "1 prop from the library",
"1 prop with a new library version", "1 prop back to the words"); the contract's lists never carry a
pin. A pin whose unit the desk does not hold is no change. One whose unit it holds but cannot use is
a change until an update has recorded it refused ("a library set that cannot be used", "1 cast
member with a library figure that cannot be used", "1 prop with a library version that cannot be
used"): the update keeps what the slot has and warns why, and the pin is not tried again.

`shotResults(doc, {shots?})` (`desk.shot_results`, and `desk_shot_results` over MCP) is what the
desk tells a host about each staged shot besides its files, in brief order: its frames and duration,
the staged camera's lens (an integer 8–800 mm) and move, the blocking line through its camera at its
first frame, who walks where (`moves`, null when nobody moves), whether the camera shows the planned
layout (`planAgrees`, null without a plan) and its checks (errors and warnings). An export adds the
reference clips and stills. Besides `desk.check`'s, the checks hold a `plan_mismatch` for each of
the shot's cast who stands more than a tenth of the frame's width from where the shot's words put
it across the frame ("Rosie holds centre-right at 0.62", "settles boots-planted at 0.68": a share of
the width from the left border, `words.ts frameSharesOf`, kept in the brief's record; or a part of
the way across, "about one third across", "two-thirds of the way across", "halfway across", not a
size, "a third of frame height", nor a turn, "three-quarters right": round 52's C2·S3, "Rosie stops
at LEFT OF CENTRE (about one third across)", stopped at three-quarters, "no look room"; or a third
of the frame one stands at or reaches, "at the right third" 0.67, "at the left third" 0.33, "at the
one-third mark" 0.33, not one that fills it, "the trunk fills the right third"): at the
shot's first frame, or at its last where the words say it ends there (it settles, stops, arrives or
ends at it). Its description and its action both: the action says where a walk ends ("Then two
short strides frame right, settling at the right third": round 72's C2·S3, Rosie's 0.35 m walk
from the left third read as no end, "Rosie's two strides to the right third never happen"); in a
shot of one of the cast, its sentences that name nobody are that one's too. It names the mark that
would put it there as far from the camera, or for one who walks there the walk's end as far from the
camera as the walk starts, so the walk crosses the frame (round 43's C1·S5: Sammy's walk, filmed
from S2's camera off to one side, went from 0.25 to 0.90 of the frame and grew as it came at the
lens, "walks toward camera, not parallel"). They hold one too for each prop the shot does not frame
that shows in it at its first, middle or last frame where its words keep props out of the frame (as
they keep them out of a single, below: "No post or trunk in any border"), and for each set piece or
prop they keep out by name ("no root or boulder in frame": `words.ts keptOutNames`, a word of its
label naming it, a boulder a rock or a stone too, a trunk a tree or a pine, water a stream;
rounds 45 to 47's C2·S3, the pine's root behind Rosie, "Root and boulder still in Rosie's frame";
or that hold a word its words list out of the frame, "hero root, boulder and trunk out of frame",
"so the hero root, boulder and trunk are entirely OUT of frame": `words.ts keptOutListed`, that
word alone, a background pine no trunk; round 53's C2·S3, read as keeping props out only, the
pine's root in the right of Rosie's frame; `desk-shots.ts keptOutOf`),
naming where the prop and the camera stand: no camera of the shot's
framing clears a prop that stands between it and the cast (round
43's C1·S3: an over-the-shoulder behind Sammy, the trail sign between him and Rosie, "framed
through the signpost, not over Sammy's shoulder"). And one where the shot's words give its figures
a share of the frame's height (`words.ts figureShare`, kept in the brief's record) but two of its
cast stand further apart across the frame than a frame that close shows, with a body's room either
side, naming how far apart they stand and within how much they would fit, or what share of the
frame's height shows them as they stand: no camera shows them that large (round 44's C3·S1: Sammy
and Rosie at the two ends of the footbridge, 6.3 m apart, the words asking each at least half the
frame's height, "Establishing is a wide, not the planned medium"; round 54's, told only how near
to stand, Sammy moved from the near gravel onto the deck his words keep him off).
One where the shot's words keep its pair at one size in the frame (the same scale, size or figure
height, of the picture or a head: `words.ts sameSizeAsked`, kept in the brief's record) and one of
the two shows more than 8 % larger than the other at a frame its review reads, its height over its
depth along the camera's axis, naming which, by how much, how tall and how far from the camera
each stands, and how far nearer the camera the other would stand to show as large, and where
(round 54's C3·S8: Sammy 1.2 m tall and Rosie 1.1 m at one depth, "Sammy's head is markedly
larger than Rosie's and sits about a third of a head-height above hers").
One where the shot's words keep one of its cast at most a share of another's height in the frame
(no more, larger or taller than, at most, less than a half, a third, three-quarters, a percentage
or a decimal of the other's height, size or scale: `words.ts sizesAtMost`, the one the last of
the others its sentence names before them, not as an owner; kept in the brief's record) and it
shows more than that share and 4 % of the other's at a frame its review reads, naming at what
share, how tall and how far from the camera each stands, and how much further from the camera it
would stand to show at the share, on the camera's line through its feet so it keeps its place
across the frame, and where (rounds 53 to 55's C1·S1: "Rosie on the far grass line … reading no
more than three-quarters of Sammy's height", staged on his line at nine-tenths of it).
One too for each of its cast who walks where the shot's words keep its walks at one size in the
frame ("parallel to the sensor", "at constant scale": `words.ts steadyWalkAsked`, kept in the
brief's record) and ends more than a sixth of its start's depth in the frame (along the camera's
axis) nearer the camera or further from it, naming how far and the walk's end as deep as it starts,
where it ends across the frame: the share check alone says nothing of a walk at the lens that ends
near its share (round 45's C1·S5: Sammy's strides "parallel to the sensor at constant scale" came
from 3.8 to 2.6 m off S2's camera, "Sammy walks toward camera … instead of parallel to the
sensor"). And one where the shot's words stand its camera where another shot's stands
(`words.ts cameraMatchOf`, kept in the brief's record), its camera still, and the desk turned it
off where that one looks to keep one of its cast in frame (as it does for one further out than
three quarters of that frame's half-width where the review reads it): who, where across that
frame, and the mark (or the walk's end) that would hold it there, at its words' share or just
inside, as far from the camera (round 45's C1·S7: Sammy's strides ending past S2's frame, the
camera turned off it with the post at 0.31 for 0.43, "S7 … is not on S2/S5's camera"). And one for
a shot of two of the cast whose words keep a number of body or head widths of air between them
("only HALF a body-width of clear air between silhouettes", "heads exactly ONE head-width apart":
`words.ts pairGap`, kept in the brief's record; not a margin, a headroom or a thing between) when,
where its review reads them, more than half a width more or less shows (their chests or their heads
apart across the camera's view, less a body's width, about a quarter of their height, or a head's,
about a seventh): how many show, and how far to move the one further from the frame's middle toward
or away from the other across the frame (round 45's C2·S7, walked 0.9 m apart, "roughly two
body-widths of clear air", and C3·S8, its heads 2.4 widths apart, "split by dead space"). Toward
the other, no nearer than 0.35 m feet to feet, with 2 cm to spare, where nearer they would stand
in one place (`actors_overlap`), and saying so; nothing when they stand as near already (round 47's
C3·S8: two pandas 0.6 m apart, their heads turned open to the lens 2.6 widths apart, told to close
0.27 m, to 0.33 m).
And one for a shot whose plan sets two of the cast on the two sides of its frame facing the same
side (left or right), when the two walk one walk abreast (further apart across it than along it at
its first frame), whatever its camera does: beside them one hides the other, and ahead of them they
walk at it (a camera that follows two walking abreast leads them from ahead). It says
how far to walk the one the plan puts on the side they face ahead of the other, on the other's line,
half their height apart or as far as they stand, so that a camera beside them sees them cross the
frame side by side (round 70's C2·S7: "Rosie left-of-centre and Sammy right-of-centre at exactly the
same camera depth … both in clean three-quarter profile toward frame right", blocked abreast and led
from 25° off straight ahead: "Closing walk goes toward the lens, not left to right").

The checks measured on the floor, whatever camera stages the shot, also say the move as data: the
issue's `fix` (`results.ts ShotIssueFix`) names the host's cast id and shifts its blocking in the
shot by `dx` and `dz` (m, rideo's x and z), all of it (`all`: its mark, and where its walk ends),
its walk's start alone (`start`) or its end alone (`end`); moved so, it stands where the message
says. The air between a pair moves the one further from the frame's middle (`all`), or, when only
one of them is held to the set (seated on a piece, or its chest within 0.5 m of a piece that reaches
its chest and that it does not stand on: a trip braced on a pine's bark), the other (round 61's
C2·S1: Sammy, his trip braced on the pine, moved 0.41 m back for the air between the pair, and with
him, his marks standing where his walk ended, his brace and his seat on the root in the shots after:
"the brace pose changes across the S1→S2 cut", "she is a body-length from the trunk but Sammy is not
there"); two standing in one place at
the shot's first frame (`actors_overlap`, its message then saying the move too) move the one further
from the frame's middle (or the one not held to the set) away from the other along the line between
them, to a hand's width (0.1 m) more than 0.35 m feet to feet, the start of its walk where it walks
(`start`), else its mark (`all`) (round 60's C2·S1: Rosie following Sammy up the trail, his walk
started 0.2 m behind his mark, 0.34 m from her, "the pair overlap at the start of the trip", the
blocking told only that they stand in the same place); the surface one stands on moves
it there (`all`); a walk short of the surface its words end it on, or ending on its edge, is ended
there (`end`), or, kept to a step, moved on whole (`all`); two walking abreast whose plan crosses
them side by side move the one it puts ahead onto the other's line, its walk with it (`all`). A host
may make the move itself, for its blocking to answer the
check whatever its model makes of the words (the hiking film's round 59: three of its scenes'
re-blockings, each told the checks, left as many or more of them: 2, 2, 3; 5, 5, 5; 6, 7, 7).

`desk.stage_brief` (and so `desk_stage_brief`) writes a new lineage into the document's meta
(`desk_lineage`, core's `desk/state.ts`) in the same undo step, as the embedded desk does when it
stages a brief: a [desk state](embedding.md#the-desk-state) made from the project names its staging
by it, so that a desk that opens the state replaces a browser's copy of another staging of the scene
instead of merging two unrelated histories. An update keeps the lineage.
`stageBrief(doc, brief, {lineage})` writes the one given.

### A host's blocking

A host that plans its own blocking (rideo's server, whose planning step places its cast per shot)
gives it with the brief: `stageBrief(doc, brief, {blocking})`, `desk.stage_brief {brief, blocking}`,
or `desk_stage_brief {brief, blocking}` over MCP. The cast then stands on the host's marks instead
of the opening marks planned from the layouts, and walks where they say. Nothing else changes: the
kinds, heights and colours are the brief's, the props and the set are planned as without it (a prop
stands where the blocking pins it, else beside its first cast member where that member stands in the
first shot that lists it, and the set grows to hold every mark and every walk's end, up to 200 m a
side), and every camera is solved from its shot's framing and fitted to its planned layout: a
blocking names no camera.

```ts
BriefBlocking = {
  // set pieces: objects the story needs that the brief's set has not (optional)
  pieces: [{ id, label, model?, shape = 'box', x, z, width, depth, height, rotationDeg = 0 }],
  // opening marks (optional per member)
  actors: { [castId]: { x, z, facingDeg = 0, pose = 'stand' } },
  // marks per shot; toX/toZ: a walk over the shot; beats: its moments
  shots: {
    [shotId]: {
      [castId]: {
        x, z, facingDeg = 0, pose = 'stand', toX = null, toZ = null, arriveSec?,
        beats: [{ atSec, pose?, facingDeg?, faceTo?, lookAt? }] = [],
      },
    },
  },
  // where props nobody holds stand, by element id (optional per prop)
  props: { [elementId]: { x, z, rotationDeg? } },
}
```

- **Coordinates** are SceneBlocking's ([Coordinates](#coordinates)): metres from −500 to 500, y up,
  x to the right, z toward the audience; `facingDeg` (−3600 to 3600) 0 looks at the audience, 90 to
  the right.
- **Props** (`props`): where a prop nobody holds stands, and how far it is turned about its foot
  (`rotationDeg`, as a landmark's: as a heading turns, from the front toward the right; a
  `trail_sign`'s plank points along heading 90 + `rotationDeg`). A host that blocked round a staging
  of the brief without its blocking (rideo's: its model saw the props there) pins each such prop
  where that staging put it, so the prop stays under the marks blocked onto it: a footbridge's deck.
  A pin for an element the brief does not have is refused; a held prop goes with its holder whatever
  its pin. `desk.export_rideo_blocking` gives each prop's `rotationDeg` and the built-in `model` it
  is (null: a box), so a host knows which way a sign points.
- **The opening mark** of a member is its `actors` mark, else its mark in the first shot (in brief
  order) that gives one, else the one the layouts plan (as without a blocking). A member stands on
  it in the shots that do not cast it (where it is hidden) and in a shot that casts it without a
  mark.
- **A shot's mark** stands for that shot: its actor is keyed on it at the shot's first frame
  (SceneBlocking's `markFor`). A member a shot casts with no mark there stands on its opening mark,
  so a host gives every cast member a mark in every shot that casts it: one left out jumps back to
  its opening mark at that shot's cut.
- **Walks**: `toX` and `toZ` (both or neither) are where the member walks over the shot, arriving at
  its last frame (a run for `run`; an animal gallops for `run` and `gallop` and trots for `trot`).
  The next shot continues the walk when its mark is where the walk ended; a mark elsewhere is a
  jump. Where marks jump at a cut (more than 0.25 m, or a turn of more than 45° by someone who stood
  still), the cut gets the pre-roll before it (`pre_roll_frames`, default 12), where the jump
  happens out of the clips.
- **Poses**: SceneBlocking's ten (`stand`, `walk`, `run`, `sit`, `crouch`, `kneel`, `lie`, `reach`,
  `point`, `wave`) and the desk's own: a person's `idle`, `talk`, `arms_crossed`, `hands_on_hips`,
  `carry`, `throw`, `kick`, `jump`, `look_up`, `ride`, `sit_ground`, `hug`, `offer_hand`, `stumble`,
  `half_crouch`, `point_up`, `check` and `freeze`, an animal's `trot`, `gallop`, `eat` and
  `look_up`. A `crouch` in a shot whose words make it a half one ("drops into a half-crouch", "a
  half squat": `words.ts halfCrouched`) is a `half_crouch`: the hips well above the knees (the
  thighs 40° off upright), the shins near upright over flat feet and the back leant over them as far
  as keeps the weight there, the neck over the feet (the head at about 0.85 of the standing height),
  lowered as a crouch is (round 42's C2·S5: the deep crouch "reads as kneeling, not a grounded
  half-crouch"; round 45's, its thighs then near level, "a deep squat that reads as sitting on
  nothing rather than the planned high half-crouch with shins vertical"; round 60's, leant 18° with
  the neck 0.09 m ahead of the hips and the feet 0.28 m ahead, "Rosie air-sits … she reads as
  sitting on an invisible chair"; rideo's blocking reads it back as a `crouch`). One whose shot's
  words check its stride (a stride or step checked, a stop or freeze mid-stride, the front boot
  lifted or light: `words.ts strideCheckers`, the last of the cast its sentence names before them)
  stands in a `check`: the front boot a stride ahead and lifted, toe up, the weight back on the rear
  one, a mark that stands and the beats that stand it, a mark posed to walk that goes nowhere (a
  stride held: round 67's C2·S1, Rosie blocked to `walk` with no walk, "still in a walking pose, not
  weight-back with the front boot lifted"), and one who walks from its arrival on, its walk's own
  stand there included (rounds 53 and 55's C2·S1: "Rosie checks her stride … rear boot weighted,
  front boot lifted, weight back … never feet together", stood with her boots together, "a dead
  stand"; rideo's blocking reads it back as a `stand`). One whose shot's words freeze it in fear (in
  one sentence, a fear freeze named, "holds an unmistakable fear freeze", "holds the freeze",
  "frozen with fear", "cowering", or two of a chin buried or tucked, shoulders hunched or lifted,
  elbows out, none refused: `words.ts fearFrozen`, the last of the cast its sentence names before
  them) stands in a `freeze` as it would in a `check`, a stride checked included: the chin down on
  the chest, the shoulders drawn up toward the ears, the arms held stiff, out and back from the
  sides with the hands low (not folded across the belly: round 66's C3·S1, "hands resting near his
  hips … He reads as waiting, not scared"), the knees bent and the weight back on the rear boot, the
  front one light (rounds 40 to 64's C3·S1: "chin buried hard onto the chest, shoulders hunched
  toward the ears, elbows out and back, weight on the rear foot", stood neutral, "Fear freeze not
  staged in the opening image"; C3·S2's close-up, "Close-up carries no fear pose"; rideo's blocking
  reads it back as a `stand`). An offered hand or a reach (`offer_hand`, `reach`)
  in a shot whose words hold a contact to its end (a clasp, a grip, a hold, joined paws or hands,
  contact, held, kept or staying to, until or through the end, the final or last frame or beat, or
  the middle and final frames, or never separating, parting, breaking or letting go: "Contact holds
  unchanged to the final beat", "the joined paws never separate", `words.ts contactHeld`) is not let
  go by a later beat that stands its member again in the stance it was offered from: that beat keeps
  its turn and its look, not its pose (round 61's C2·S5: Rosie kneeling, her paw offered from 0.4 s
  and let go by a kneel at 1 s, "The offered paw and the clasp never happen"; round 65's, "the
  joined paws hold in clear air between their chests through middle and final frames", a kneel at
  1.1 s: "The clasp never closes"). A shot of two of the cast, neither walking, whose words join
  their paws or hands from its first frame (`words.ts claspedFromFrameOne`: paws or hands already
  clasped, joined, locked or linked, joined or clasped paws, one's paw closed, clasped, resting,
  held or tucked in another's palm, paw or hand, hand in hand, paw in paw, holding hands, in a
  sentence with frame one, the first or opening frame or already; not refused, "not yet joined",
  "never hand in hand") opens on the clasp: each of them that offers a hand or reaches for one later
  in the shot does so from its first moment, over the stance it holds there (a kneel, a seat), and
  where neither does, the one holding it offers its hand from then, which the other takes (the one
  the words name holding it, "in Rosie's palm", else the last of them named before the words of its
  palm, "Rosie … an open palm-up paw", `words.ts claspHolder`; else the first of them its words
  name): round 69's C2·S5, "Frame one: paws already clasped in clear air between their chests",
  blocked kneeling and seated with no hand held out, "The clasp of paws never happens"; its C2·S6,
  "Frame one identical to C2·S5 last: … his left paw closed in her right paw", the hands offered and
  reached for 1.8 s in. Each is keyed at its mark as a
  whole-body pose, as the import keys SceneBlocking's; one the member's kind does not take becomes
  the nearest one it does (a person trots as a walk, gallops as a run and eats crouching; an animal
  sits for `sit_ground` and `ride` and stands for a person's gestures, `jump`, `kick` and `throw`).
  `ride` is a pose only: who rides whom is read from the shots' words, or from a person whose mark
  is within 0.6 m of a horse's or pony's (a ride, with a warning when the words do not say so), so a
  host keeps marks that are not a ride at least 0.6 m apart.
- **Set pieces** (`pieces`, at most 32) are objects the host's story needs that the brief's set has
  not: the pine a child hugs, the root she trips on, the trail sign. Each is a landmark of the set
  (its id `p:<id>`, apart from the set's own `l<n>`): the built-in model `model` names (the model
  store's id: `pine_tree`, `tall_pine`, `tree_root`, `log`, `footbridge`, `signpost` …), else the
  one its label names, else a box (`shape`: `box`, `cylinder` or `wall`) of its size, centred on x,
  z and turned `rotationDeg`. The set grows to hold them. They are solid as any landmark: cameras
  are pushed out of them and see past them, and the checks find an actor in them.
  `desk.export_rideo_blocking` writes each landmark's `model`, so a re-import builds the same. A
  natural model (a tree, a bush, a rock) whose box is more than twice as elongated as the model's
  own footprint is built as a row of it along the long side (a 6.5 m fern bank of bushes), never one
  bush stretched 6.5 m; built things (a wall, a fence, a deck) stretch to their box. A tree squeezed
  narrower than its kind grows at its height (a pine 0.8 m wide and 6 m tall) is built at its
  natural proportions for that height, and a model built round its own origin (a tree's trunk, a
  tree root's thick end, a post's foot) stands with that origin on the piece's mark rather than its
  footprint's centre, so a hug or a look aimed at the mark finds the trunk. A flat natural piece (a
  gravel bank: a rock under 0.35 m high and more than three times as wide) is built twice as high
  and sunk by its height into the ground, its top where asked: an outcrop, not a slab laid on the
  ground.
- **Beats** (a shot mark's `beats`, at most six) are the moments of its shot, `atSec` after its
  first frame and before its end: a new pose (keyed over 6 frames, the pose the member's kind
  takes), a turn (`facingDeg`, or `faceTo` a target by id: toward where it is then, over 8 frames)
  and a look (`lookAt` one of them: the head and neck track it, over 6 frames, a person's neck half
  the way and the crown kept up, so a look far round from a body pitched forward turns the face
  without rolling the head over: round 54's C2·S2, Sammy braced on the pine, his chest pitched 47°
  forward, looking back over his shoulder 130° round, his head turned the shortest way there and
  his crown tipped 68° toward the trunk, "the head turn back to Rosie never reads"; `null` looks
  ahead again). A turn ends at its beat and never starts before its shot does: one at or near the
  first frame turns in the shot's pre-roll, else on the cut, not over the shot before's last frames
  (round 45's C2·S3: Rosie, held in profile to the cut, turned to C2·S4's first facing over
  C2·S3's last 8 frames, "ends with her back to the lens").
  A member that walks in the shot faces its path while it walks but may look; a turn comes
  at or after its walk's arrival (`arriveSec`), one before it is refused (round 41's C3·S3: Rosie's
  pivot after her one step, left out with every walker's turn, "Rosie never pivots to face frame
  left"). A look at a target more than 100° round from where the member faces turns its body to the
  target too, over 8 frames, by the side facing the audience when it turns round (past 150°): one
  called from behind turns round, not her head alone (a look that turns no further than the head's
  80° looks with the head), when its beat turns it no other way and it is on its feet and free (a
  stand, idle, talk, look_up, point, wave, arms_crossed, hands_on_hips or carry, after its walk
  arrives; not seated, holding on or hugging), and the look holds: a glance that a look elsewhere
  (or ahead) ends within 0.6 s turns the head alone (round 29's C3·S8: Rosie's 0.15 s glance at the
  pines behind her turned her round, "Rosie ends turned away"), and so does a look of one whose
  shot's words turn its head back over its shoulder (`words.ts shoulderLookers`: "her head already
  turned partway back over her shoulder toward frame right", "head rotated back over the LEFT
  shoulder" (round 72's C2·S2, unread, looked round the shoulder away from the lens: "we see the
  back of the skull"), not a camera's "over the right shoulder of Sammy"; round 67's C3·S7: Rosie's
  0.8 s look at the mountain top behind her turned her round, "Rosie turns her back to the scene")
  or keep its looks to the head (`words.ts headOnlyLooks`: a head-only look or glance, "following
  him with her head only", "head only tracking Sammy", "his head alone", "turning only her head",
  "without turning her body"; not "her head only slightly lowered", nor a head only seen, "head only
  visible above the rail", but "only her head turns a little to the right" (round 72's C3·S7, read
  as none: Rosie turned round to the mountain top behind her, "Rosie's whole body turns away at
  mid-shot"); the member named last before them in their sentence, not one they look at, all where
  it names them together, else a shot's only one: round 69's C3·S7, "She finishes a small head-only
  glance right toward the mountain top … her body staying three-quarter frame left and her face
  readable to the lens", the 0.8 s look turned her round, "Rosie's reaction is played with her back
  to the lens"). A thing that lies more than 60°
  below the eyes is underfoot, never behind: the member looks down at a point ahead of its feet, at
  that thing's height and as far ahead as it is below the eyes (45° down: the chin lowered, not
  buried), and does not turn (round 33's C3·S5: Sammy on the footbridge's crown, the stream's middle
  0.17 m behind his heels and 1.9 m down, turned round to it: "the crown freeze is played with his
  back to camera"). A look behind that the body does not
  turn to (a hugger's, a walker's, one seated or holding on, a glance, one whose words keep it over
  the shoulder or to the head, or one whose beat turns it another way) goes over the shoulder on the
  target's side: the head tracks a point 90° round from where the member faces, as far off as the
  target and at its height (one straight behind, within 3°: over the shoulder on the audience's
  side), not the target itself, which turned the head the shortest way round about whatever axis
  that was (round 30's C2·S2: Sammy, leaned into the pine he hugs and looking back at Rosie 172°
  round, dipped his head toward the bark and turned it 11°, "the head is still turned into the
  trunk"). A turn holds to the shot's end (the next shot's marks would turn it back before the cut),
  over the settling steps a walk is keyed with after it arrives too (round 22: turned as she
  arrived, back on her path a few frames on). A beat posed as the pose before it keeps that one on:
  it is not keyed again, only turned and looked with (round 22: Sammy's hug, held into a look back,
  keyed again over his arms alone, his legs back in the stumble the cut's key held). A pose holds to
  the next pose's blend, else to the shot's end: what was keyed there gives way (a walk's settling
  steps after it arrives would stand a stumble or a fall up again); held a frame at least, its blend
  never reaching back past the pose before it (a pose keyed with no hold takes over the next key
  that held the pose before it, however far on: a stand 3 frames after a jump, and Sammy's arms rose
  through the next two shots to the jump's); one at the shot's last frame is never seen, and not
  keyed. The shot's next cut keys its marks again, so a beat lasts to the end of its shot at most; a
  look too: it ends at the next shot's first frame, the
  head ahead again, unless that shot's first look is at the same target, held through the cut
  (Sammy, who looked up at the trail sign in the first shot, still had his head turned back to it
  over his shoulder three shots on); a look at a shot's first frame is there at the cut, the frame a
  previz review reads first, and so is one within 0.2 s of it (blocked a beat after the cut: round
  66's C1·S6, Rosie's look at Sammy, off screen, at 0.1 s, "In the first frame her muzzle points
  frame RIGHT, toward the pines, and only turns left later"), and the turn round of a look behind
  at the first frame (in the shot's pre-roll, else at once), where a later one blends in from its
  beat (round 23: Rosie's look at Sammy blended in after the cut, "she starts in profile facing
  frame RIGHT"). A head the shot's
  action turns ("the head swings", "her face snaps", "turns his head": `words.ts headTurners`, the
  last of its cast named before those words in their sentence, else its one) turns after the cut:
  that one's first look, when it is at the shot's first frame, comes 0.3 s on (a fifth of the
  shot at most), its pose and turn left at the cut, so the review's first frame shows the head
  before the turn (`stage.ts turnedHeads`; round 56's C2·S2: "In the first second the head swings
  a full 90 degrees back over his LEFT shoulder", Sammy's look already over his shoulder at the
  cut, "The head turn never happens"). The look before
  such a cut holds to the frame before it: a look switched at once takes the others off from their
  values on the frame before, not from the ones the cut already gave them, which keyed the look
  before off on that frame and faded one blended in during the shot out over the rest of it
  (round 43's C2·S1 and C2·S3: Sammy's look at the pine he trips on and Rosie's held look up at
  him faded out before their shots ended). A look moved onto another point over a shot's frames
  (an eyeline cheated off the lens or opened to it, below) holds as the look it replaces did: one
  switched on at the cut stays on, never ramped toward what that look has on the shot's last
  frame (round 43's C3·S7: Rosie's look, off on the shot's last frame, turned her face opened to
  the camera back to her profile across the whole shot). A target no shot
  casts at the beat's frame (put away: rideo draws a shot with its own cast only, and the import
  parks the others on their opening marks, shrunk to a point) is where it was last seen: where it
  stood at the end of the latest earlier shot that shows it, else at the start of the next; a look
  at it tracks a look point at its eyes there and a turn faces there (Rosie, calling after Sammy who
  had walked off, turned round to where he stood at the scene's start; a look at one put away bowed
  the head to the floor). A beat that cannot be keyed is a warning, never a failure of the staging.
  A target is another cast member, a set piece, an element of the brief (the prop or the landmark
  staged for it: the trail sign) or a landmark of the set by its id (`l1`: the water its words give,
  as `desk.export_rideo_blocking` lists it). A look at another cast member tracks its head (the
  look's bone subtarget `head`), not the feet its origin stands on; a look at a thing tracks a look
  point at the middle of its bounds (a pine's crown, a sign's board, a stream's surface), not its
  base.
- **Standing on the set**: a brief's staging stands each mark, and each walk frame by frame, on the
  flat top under it: a footbridge's deck, a pier, a flat rock or block up to 1.4 m high (`stand.ts`
  `standTop`: the first face a ray down from 1.6 m meets, seen from above and flat, over a foot's
  footprint, so a rail, the crown of a log or the inside of a tree's crown is not one, and the gaps
  between a deck's planks are no hole: a footprint two of whose points fall in one, or on a plank's
  edge, looks again 4 cm over each way; one spot in five on the hiking film's footbridge read as the
  floor, and Sammy, stood inside the deck, was moved off the bridge into the stream). A foot at a
  top's edge, its centre and the two points of one side on that top and even, stands on it too
  (round 70's C3·S3: a step along Sammy's facing ended 2 cm past where four points meet the deck,
  and he stood on the floor inside it, "sunk through the deck, standing in the stream"). A seated
  mark keeps the floor (its pose sets its height), and a prop someone holds is never stood on (one
  nobody holds is: a footbridge the brief names). Without it (an import of SceneBlocking), every
  mark is on the floor.
- **Cameras see past set pieces**: a brief's staging turns a framed camera whose view, start or move
  a set piece, a landmark or a prop blocks (by its geometry, but for the last half metre to its
  target; or one of its subjects: its eyes, its chest or the body between them, by 8 sight lines
  evenly from chest to eyes, so a handrail too thin for one line to meet counts; in a host's previz
  also a medium's body down to the hips and a full figure's or a wider shot's down to the knees, by
  6 more, and its shoulders either side of the chest: a footbridge's rail across the belly or a post
  beside the chest blocks too, turned or raised first to a place that sees its bodies so, else to
  one that sees their faces and chests) around its target by 15°, 30° or 45° either way, nearest
  first and on its side of the line, to the first angle where nothing does
  (`SolveOptions.clearView`); none clear (a long straight piece across the view, a fence's top rail
  across the body, that no turn sees past), it rises 0.4, 0.8 or 1.2 m at its own angle, its target
  kept, looking down over it (`SolveOptions.rise`); none clear keeps the first. A shot whose words
  keep its pair at one depth (`words.ts sameDepthAsked`: the same distance from the lens, depth,
  scale, size or figure height; `SolveSpec.level`) rises first and turns after, as a turn puts one
  of them nearer the lens (round 31's C3·S7: "at the SAME depth and scale", turned 30° off the
  footbridge's near rail, "he is clearly smaller/deeper than Rosie"), and so does one whose words
  keep a rail below the feet (`words.ts railBelowFeet`; `SolveSpec.raise`), as a turn off a
  footbridge's near rail runs down its deck (round 50's C3·S3: "perpendicular to the deck, lens high
  and tilted down 22° so the near rail projects below her boots", turned onto the bridge's axis,
  "S3 abandons the shared station and flips the axis"). An arched
  footbridge's handrail is turned from: toward an end of the bridge it runs lower. Points of view
  and over-the-shoulder cameras stand where their rules put them, and an import of SceneBlocking
  solves its cameras as rideo's solver did (the goldens of `desk-solver.test.ts`).
- **Solved after the beats** (a host's blocking): its cameras are solved as the import solves them,
  quietly, then again once its beats, its marks freed from the pieces they stand in and its hugs'
  and hands' contacts are keyed, so that a camera frames what those do (a sit, a trip, an arm held
  out, a turn round, a hug's step to its trunk), not where a body stood before them (round 20: an
  over-the-shoulder aimed where Sammy stood hugging the pine, in the shot he sits down in); the
  staging's checks are the second's, and its warnings.
- **Composition** (a host's blocking: its previz): the cameras keep each person's whole head, an
  arm held out (a point, a reach, an offered hand: where the bounds reach well beyond the chest)
  and a hand, to its fingertips, raised over 55 % of its height or held out a fifth of it from the
  chest (a talk's open palm, an offered hand held low: round 27, "The 'slow down' gesture is cropped
  out of frame")
  inside the frame at the shot's first, middle and last frames, so through the end of a push-in,
  backing off within the framing's limit (`SolveSpec.compose`); a medium, medium close or close-up
  whose description frames it chest-up ("Chest-up medium close": `words.ts chestUp`) covers 0.62 m
  of a 1.7 m figure aimed at 86 % of its height (`solver.ts CHEST_UP`; rideo's medium close, 0.85 m
  at 80 %, reads waist-up: round 26, "framing is waist-up, not chest-up"); a medium, full or wide
  whose description sizes its figures in the frame ("both figures at least two-thirds of frame
  height", "at about half frame height": `words.ts figureShare`) covers that much more than a
  figure, centred on it (two-thirds: 2.55 m of a 1.7 m figure), and frames whole none of the set
  pieces its words name, whose crowns pulled it back (round 43's C2·S1: "both figures at least
  two-thirds of frame height … no sky band", framed at 40 to 45 % under a broad band of sky over
  the hero pine); a wide or extreme wide its words tighten ("Tight wide at panda eye height":
  `words.ts tightWide`; not a "tight shot", a close-up) covers three quarters of its framing's
  frame (`solver.ts TIGHT_SHARE`; rounds 45 and 46's C2·S1, a wide's size, "both figures sit small
  in the lower centre of a very wide frame"); a single (one of the cast
  among its subjects, not over a shoulder) whose words keep props out of the frame ("no prop
  anywhere in frame", "outside the right and top borders", "outside every border"), or keep set
  pieces or props out by name or list them out of it (as its results read them, above: round 62's
  C2·S3, "so the hero root, boulder and trunk are entirely OUT of frame", the pine's root and the
  rock beside it left in the right of Rosie's frame, "Hero geometry still fills Rosie's reverse"),
  and whose camera
  stays still is, once panned to its planned side (below), swung round where it looks, at its
  height and distance, 15°, 30°, 45° or 60° either way, nearest first, to where none of those
  it does not frame shows (no sight line over the part of the frame a prop's bounds cover, 8 by 8,
  meets it first at its first frame: a sliver of a post at the frame's edge shows, the corners of a
  footbridge's bounds in the air beside it do not), its subjects still in frame and seen past every
  set piece, its plan agreeing still where it agreed, else left where it stood (`orbitSingles`;
  rounds 27, 37 and 38's C1·S4, "post, plank and trail pad are outside every border", the trail
  sign's post filling the right of frame; round 40's, panned to its third, "a brown vertical post
  edge is visible at the right border"); a single its plan puts left or right of frame, moving
  less than
  0.4 m over the shot and short of that third where its review reads it (or one its camera follows,
  `tracking_follow` or `steadicam_walk`, short of it at the first frame, which the follow keeps:
  rounds 30 to 33's C2·S3, Rosie's tracked steps, "ends LEFT OF CENTRE … with generous look room",
  held in the middle), is panned where its camera stands until its chest is 38 % out to that side,
  else just past the third, while every subject
  stays in frame and, where its words keep props out ("no prop anywhere in frame", "outside the
  right and top borders"), no more of a prop it does not frame shows (`placeSingles`; round 26:
  "Rosie holds CENTRE-RIGHT", framed in the middle); a single whose words put its one actor at a
  share of the frame's width, from its left border, in the clause that names it ("Rosie holds
  centre-right at 0.62", or "one third across"; not a length or a time: `words.ts frameShareOf`),
  is panned there first,
  on the same terms, as far as the third its plan puts it in (round 42's C1·S6: planned in the
  centre and framed in the middle); turned where it stands, it sees its subjects as it did, and the
  line of its aim, at nobody, may meet a set piece (round 32's C3·S6, "Rosie sits centre, not in the
  right third": her pan was refused for its aim meeting the footbridge's handrail, which the words
  put at frame left); a shot of two or more of the cast whose words put some of them at shares of
  the frame's width (`words.ts frameSharesOf`, as the shot results read them: where one stands at
  the first frame and ends at the last; a moving camera's first frame only), or things beside them
  (a share before any of the cast is named in its sentence, "post shaft at frame 0.45":
  `words.ts thingSharesOf`, the nearest word before it that names one prop or set piece, by its
  name, its model's id or synonyms, or a part of it, a sign's post or plank, a tree's trunk, a
  bridge's deck or rail; a prop read at its origin, a signpost's shaft), and whose chests (and
  things) stand more than 0.1 (projected, on average) from there is panned where its camera stands,
  at most 25°, until they miss them as far on one side as on the other, else by three quarters, half
  or a quarter of that, kept only when that brings them 0.05 nearer on average, every subject stays
  in frame, every chest of its cast stays within 0.8 of the middle where the review reads it (or no
  further out than it was) and, where its words keep props out, no more of a prop shows
  (`placeGroups`; over-the-shoulders and points of view stand where they must; round 49's C1·S1,
  "sign centre, Sammy 0.28, Rosie 0.70", staged with Sammy at 0.18 and Rosie at 0.51, "the right
  third of the frame is empty pine"; round 48's 24 mm master, Sammy at 0.11 for 0.30 and the trail
  sign's post at 0.26 for 0.45, panned until they stand at 0.25 and 0.39, Rosie from 0.72 to 0.85
  for 0.72, her mark wider of his than the words); a still one that, panned, still misses them by
  more than 0.1 on average then stands where it meets them (`standGroups`, once the cameras matched
  to others stand: not one a match stands, its words or another's standing it where another stands):
  of the spots round the middle of those points, 60° either way of its bearing from there and 0.6 to
  1.6 times as far as it stood, at its height, its lens and the height it looks at, each panned to
  meet them, the one missing them least (of those within 0.01, the one moved least), when that
  brings them 0.05 nearer on average, on the side of the line it stood on, in no piece, every
  subject in frame and no more of its cast's crowns and feet out of it where the review reads them,
  every chest within 0.8 (or no further out than it was), still seeing its subjects past the set, no
  more props shown where its words keep them out, no jump cut into or out of it that it did not
  make, and none of its cast standing 0.5 m nearer the audience than another but further from the
  lens than that one, past 0.25 m, by more than it stood (summed over each such pair: round 63's
  C1·S1, Sammy on the near line 0.4 m further from the lens than Rosie on the far line already,
  stood 2 m further from a spot round to their side, "S1 depth reversed and Sammy frontal to lens";
  `desk-shots.ts depthReversal`) (a camera round to one side meets the shares
  too, the far one then nearer, one in close, their feet out of its bottom: round 52's C1·S1, "Sammy
  on the near grass line at 0.28 … Rosie … at 0.68", the sign "centred at 0.50", 40 mm, solved 3.1 m
  from both of them, Sammy at 0.12 and Rosie at 0.88: "both figures on the borders", "Rosie reads at
  roughly Sammy's height"; stood 2.6 m round to the left, Sammy at 0.27, the post at 0.50 and Rosie
  at 0.68, Rosie smaller behind the post). It tries 30 spots in full, of those a glance does not
  rule out (across the line, in a piece, a depth order turned round, a jump cut it did not make:
  `spotsToTry`), so those use up none of the tries (round 60's C1·S1: of the spots meeting the
  shares best, 55 round to its right stood Rosie the nearer the lens and 42 in front made a jump cut
  with the wide after it, the first it could take the 98th, past the 30 it tried: it stood where it
  was, "both pandas pinned to the borders"; tried so, it stands in front, nearer them than the wide,
  Sammy at 0.30, Rosie at 0.66 and smaller); a camera its words stand where another shot's
  stands (the exact, same or identical position, camera or set-up of shot N, or at, to or from shot
  N's position, set-up, placement, slot or camera, a word or two before it, "at S2's exact position
  and height", "Lock S7 to S2's slot"; not the same side of the axis, nor a possessive without
  such a word: `words.ts cameraMatchOf`; round 37's C1·S5, "at S2's exact position and height",
  solved afresh, "S5 is not at S2's camera slot") takes that camera's pose, else its position and
  lens looking as near where it looks as keeps its subjects in frame: a quarter, half, three
  quarters or all the way to where its own looked (`matchCameras`; rounds 26 and 27: "locked at
  the EXACT meadow-side
  position, height and lens of S2", "S7 is not the S2 camera"; round 32, looking where its own
  looked once Sammy walked out of S2's frame: "In S2 the post sits at ~0.55 frame width; in S7 it
  sits at ~0.32"); of those aims, a still one takes the nearest that holds its cast's chests
  within 0.75 of the half-width where the review reads them, a wide's figure a body width inside
  the edge, else the one that holds them nearest the middle (round 33's C1·S7: Sammy kept in S2's
  frame by a hair, his chest at 0.91, "ends with Sammy clipped at the right border"); still shots
  whose words each stand them where another of them stands (one place, none of them standing only
  where its own solve put it), where the pose the first of them takes frames some of their casts
  badly (a crown without the head's room, 88 % of the half-height up, a chest further out than 0.75,
  or in a full figure or wider the feet below the bottom, at the frames each one's review reads; or
  one of their cast its words put across the frame more than a tenth of its width from there at its
  first or last frame, as the shot results read it: round 63's C1·S2, S5 and S7 at one station,
  "Sammy … at 0.28 … Rosie … at 0.62", Sammy at 0.13 and Rosie at 0.79 in all three),
  stand back from it along the floor, looking where it looked at its height and lens, a tenth of its
  distance there at a time to twice it, at the first that frames them all (else the one framing them
  best, when better), standing in no piece and, solved for a clear view, still seeing each one's
  subjects past the set (round 52's C1·S2, S5 and S7, each naming another, stood at S5's own camera,
  S2's hop on S5's opening mark 1.5 m from its 24 mm lens: "Sammy's head is cut off by the top
  border in all three frames"; another of their own poses, S2's, solved from the side for its plan,
  walked S5's and S7's strides at the lens), and the cuts after it that it leaves across the line it
  carries now are mirrored back over it, a single
  panned again where its words or plan put it (round 42's C1·S6: C1·S5 stood at S2's camera across
  the line from where its own solve had it, Rosie's single left on the side S5's own camera had,
  "crossed the line between Sammy and Rosie"); a still camera whose words keep a line of one of
  its cast below another's feet in the picture (`words.ts belowLinesOf`: one of the cast's, or a
  pronoun's for the last of them its sentence names, crown, head, eyes, chin, neck, shoulders,
  chest, waist, hips or knees, its line, below, beneath or under another's boots, feet or paws: "so
  his shoulder line stays below Rosie's boots line", the shoulders 82 % of its height up) is raised
  with the station it shares, its own and those its words or theirs stand where it stands, once
  they stand there (`raiseBelow`): moved up the vertical arc round where the first of them looks,
  at its distance and azimuth, 2.5° at a time to 40° above it, each still looking where it looked,
  to the first height where every such line shows 2 % of the half-height under the other's feet at
  the frames the review reads (its strip's first, middle and last, and those the plan is judged
  at) wherever both stand in the frame, no camera there losing a subject it framed nor, solved for
  a clear view, one it saw past the set; else it stays where it stood (the one behind nearer the
  lens, or a piece across it: round 51's C1·S5, "on a near line two body depths closer to camera …
  so his shoulder line stays below Rosie's boots line", Sammy walking across Rosie at the meadow
  station 1.1 m up, "Sammy and Rosie merge in S5's middle frame"; there, any height that parts them
  brings the trail sign's plank down across Rosie's head); a close-up's
  head may
  touch the frame's top, its sides keep a margin; a framing that shows the whole figure (full,
  wide, extreme
  wide; a medium whose words ask for the feet is a full shot) keeps the feet too, 4 % of the frame's
  height above its bottom (round 24: "boots cropped at the bottom border", "the plan asked for a
  hand's width of dirt below both boots"); and a prop it frames, up to 3 m tall, whole: the corners
  of its bounds 5 % inside the frame's sides and top and 2.5 % above its bottom (round 24: "the post
  runs off the top edge of all three frames", "the post is clipped by the left border"). A wide or
  extreme wide shot also frames what is staged for the shot's elements, after its cast: the props
  nobody holds (the sign at the trailhead, a footbridge), then the landmarks an element names
  (`ImportUnits.frameElements`): the place it establishes; so does a shot of any framing whose words
  ask for one of its elements' props whole (`words.ts askedWhole`: "the ENTIRE sign — post top and
  blank plank — sits at frame centre", "the whole Wooden Trail Sign": its name's last word after
  entire, whole, full or complete; or a part of it so, "the whole plank inside frame": a sign's
  post, shaft or plank, a tree's trunk, a bridge's deck or rail; round 53's C1·S1, its plank cut by
  the top border, "No sky headroom above the sign in the establish"; not where the rest of its
  clause puts it below the cast's boots, feet or paws, "the whole near rail sits below both figures'
  boots", a tilt the rail keeps to, `railBelowFeet`: round 60's C3·S4 and S7, framed round the whole
  2.7 m footbridge for it, their cameras 1.9 and 1.8 times as far back as a full figure's, "framed
  as a wide", "both figures small and far apart"), and a full shot, or wider,
  whose words place one at a side of
  the frame (`words.ts placedInFrame`: its name's last word, or a word it begins, "signpost", then
  within eight words of its sentence at, inside or on the left or right border, edge, side or
  third, or frame left or right: "The signpost holds a fixed position at the left border"; rounds
  26 to 35, C1·S5, a medium-wide framed on its cast alone: "Signpost missing from S5 entirely"). A
  medium's words place what it frames in part ("the post's upper section … inside the LEFT
  border"), which framing it whole would not keep, but where they pull its camera back for it
  (`words.ts pulledBackFor`: a camera pulled, stepped, eased, swung or widened back, out or wide, so
  or until the thing, or a part of it, then within eight words at, inside or on a side of the frame:
  "meadow-side camera swung left and pulled back so the post's upper shaft and the near end of the
  blank plank sit clearly inside the LEFT border"; rounds 68 and 69's C1·S6, framed on Rosie alone,
  "S6 has no sign in frame") it frames it whole, as they ask. A push-in pushes no further than its
  people keep their room
  (`moves.ts pushRoom`): of 100, 80, 60, 45 or 30 % of the push, the most that keeps each one's top
  (the head, or an arm raised over it) under 88 % of the frame's half-height and the shoulders
  within 92 % of its half-width at the shot's middle and last frames, or as far up and out as its
  first frame has them where that is further: a push takes none of the room its start gave away
  (round 25: "the push eats the margins", "his raised paw … within a hair of the top border";
  round 41's C3·S2, its first frame's crown at 88 %, pushed the whole way untilted, "in the end
  frame it is cut off"), tilted up as it pushes when that keeps them so: its end aimed higher by
  the least of 4, 8, 12, 16, 20 or 25 % of its tallest one's height that does, the shoulders'
  joints (8 % of the
  height above the chest) kept above the frame's bottom (round 29's C3·S2, "ends tight on the head
  and shoulders": straight on, the room of the head let it push 7 % of the way, "S2's push-in never
  happens"; round 32's, its chin tucked: the mid-chest kept in frame stopped it 60 % of the way,
  "Head size is essentially unchanged"). A push or pull its words make
  shallow (`words.ts moveAmount`: a shallow, slight, subtle, gentle or small push, pull or dolly in
  or out half the move library's, a very or extremely shallow one a quarter, or one said to be so,
  "the pull-out is very shallow", or one that barely, hardly or scarcely moves, "the pull-out is
  barely a move", or that barely pushes or pulls, "locked or barely pulling"; not a slow dolly,
  which is slow, not short) goes that far, a
  push-in's amounts above scaled to it (round 30's C2·S6: "the very shallow pull-out keeps both
  figures at least half the frame height", pulled out the library's third on top of a jump cut's
  pull-back, "Pull-out goes too far"; round 33's, "barely a move", pulled out in full; round 35's,
  "locked or barely pulling", pulled out 1.5 times to a wide). A dolly
  left or right goes no further than keeps its people
  in frame and no faster than one who walks its way (`moves.ts dollyRoom`): of 100, 80, 60, 45, 30
  or 15 % of the move library's 1.5 m, the most that keeps each one's chest and shoulders within
  92 % of the frame's half-width at the shot's middle and last frames, when its first frame keeps
  them so, with nobody whose chest goes 0.3 m or more its way fallen back in the frame by more
  than 10 % of its half-width (round 32's C1·S5, "ends on an empty frame — both pandas walk out of
  the shot": the full dolly past a 0.7 m walk and one who stood). A brief without a blocking is
  solved as it always was. A cut between two shots of the
  same subjects that would be a jump cut (`jump_cut`: the camera turned less than 30°, a similar
  size) turns the later camera round its subjects by 35°, 50° or 65° either way, nearest first, to
  the first turn that is none, on the side of the line its camera stood on (a walk across the line
  filmed from the audience's side stays there: the cuts after it keep that side), seeing its
  subjects (as whole as the camera did) and agreeing with its plan when it did (judged as its refit
  to the plan is: where its review reads it, by the chests and faces); else to the first such turn
  that keeps the planned subjects in
  the frame in the plan's order across it and, when it agreed, their planned facings (a
  three-quarter for a profile: a jump cut reads worse than a facing a little off the plan, but not
  than one walked straight down a footbridge's deck at the lens, round 22's Sammy on its crown, nor
  than a face lost: two facing each other in profile keep their angle, every turn taking one's face
  from the lens); else the cut changes size, not angle: the later camera is pulled back half again
  along its line to its target, else to its subjects' feet (the sight lines to them kept, over a
  rail before them), no lower than it stood, when it still sees them as it did, stands in no piece,
  keeps them in the plan's order and agrees with the plan when it did, and its warning says it was
  pulled back off a jump cut (round 23: Sammy on the footbridge's deck twice, every turn putting a
  rail across him or his face to the lens, "S4 to S5 is a jump cut on the same subject"). A shot
  whose words open it on the last frame of the shot before ("First frame identical to C2·S5's
  last": `words.ts opensOnLastOf`) is staged continuing it (`continuity: 'continuous'`, whatever
  the brief's, `plan.ts shotContinuity`; an update that adds or replans it too), so its cut is
  neither turned nor pulled back nor reported as a jump cut (round 46's C2·S6, pulled back half
  again off C2·S5 as no turn cleared the pine: "S6 opens much wider from a different height"), and,
  when the shot before stands still, its camera stands where that one's stands (`matchCameras`, as
  if its words stood it there), its own move made from there (round 60's C2·S6, its pull-out solved
  afresh round the pair from behind the pine: "Foreground trunk cuts through Sammy for the whole
  shot", "the camera has moved behind a tree"). Nor
  is a cut out of a push-in or a pull-out turned or pulled back: the shot before ends where its
  move takes it, keyed once the cameras stand, so the cut judged before then is not the one the
  checks judge (round 47's C2·S6 pull-out into C2·S7's walk: S7 pulled back half again to the size
  the pull ends at, a jump cut still, its pair small in the frame).
  The pieces a wide or extreme wide shot's words name (every word of a piece's label in one
  sentence of its description or action: "a tall pine" names the piece "tall pine"; round 46's
  C2·S1, "uphill frame right. Hero pine frame right", named the 5.5 m "uphill pine" behind the pair
  and framed it whole) are framed with its elements'
  (`ImportUnits.frameAlso`), but for where its description's first clause stands the camera (what
  follows "from" in it: "Wide at eye height from the fern bank, …" frames no fern bank) and a side
  of the set its words film from, anywhere in them ("from the fern-bank side", "fern-bank side,",
  "on the meadow side": round 66's C2·S7, "tracking follow from the fern-bank side but swung 40°
  further up-trail", framed the bank with the pair, the follow carrying the camera two thirds as
  far as they walked, the pair a fifth of the frame high, "Closing pair tiny, at the right edge").
  An
  over-the-shoulder shot stays one: refitting it to its plan tries its two shoulders only, never a
  flat two-shot, even one that agrees with the plan; and a shot framed over the shoulder with two
  actors is one whatever angle it names (a review's fix that named it a right profile had put the
  camera straight behind the near one's head, the far one hidden). Its camera stands 1.05 m back and
  0.65 m beside the near subject (instead of 0.55 and 0.32), so the near one covers about a third of
  the frame (nearly half before), the far one in the middle (then on its third, below), looking at
  the far one where it is on average over the shot (its first, middle and last frames: one who sits
  down in it is not left at the bottom of the frame), and at one who settles in it (its eyes over
  its mark 15 % of its height lower at one of them: one who sits, kneels or crouches) halfway
  between its lowest feet (a tenth of its height below its mark: a seated one's feet are ahead of
  it) and its highest head, its settle whole in the frame (round 22: "the settle onto the root is
  entirely out of frame"); at a lens longer than 50 mm that much further back and beside, by the
  lens over 50 mm (up to 2.5 times), so the near one is the same share of the frame (at 85 mm from
  1.05 m back the frame held a corner of its shoulder, its chest below the frame and its head beside
  it); from there it steps back the way it stands from the near subject, 0.1 m at a time up to 1.5
  m, while the near one covers more than 34 % of the frame's width (a long lens, a short far
  subject) or the far one's settle, from its lowest feet to its highest head, reaches past 94 % of
  the frame's half-height (round 24: Sammy, standing at the trunk at the first frame and seated on
  the root by the middle, his head above the frame at the first and "the seated figure's boots cut
  off" at the others), then rises 0.1 m at a time up to 0.6 m while the top of the near one's head,
  in the frame's width, stands above 88 % of the frame's half-height (one standing over one seated:
  her head was cut off). Then, unless its turn toward a near one that would be a sliver (below) has
  put it there already, it puts the far one on the third away from the near shoulder (the classic
  over-the-shoulder, and rideo's plans for one: round 29's C2·S4, "Sammy at frame RIGHT", looked at
  in the middle, "Sammy sits centre, not frame right"): turned toward the near one until the far
  one's chest stands at 40 % of the frame's half-width (past rideo's third), and on as that turn
  below brings in more of a near one that would be a sliver, from where it stands or, as the turn
  brings the near one into the frame, stepped in behind the near one (to 90, 80, 70 or 60 % of how
  far behind it it stands) and further beside it (0.1 m at a time up to 0.6 m), each place raised
  0.1 m at a time up to 0.6 m for the near one's head: of the places where the near one covers at
  most 34 % of the frame's width, the top of its head and a settling far one's span no further out
  than from where it stood (its head under 88 % of the frame's half-height all the same when it
  stood beside the frame there: turned in, it comes into the frame; round 38's C1·S3, a 70 mm over
  Sammy's shoulder, "Sammy's back of head is cut by the top border … no margin above the ear"), the
  one where the near one covers most, then the least step and rise; with none, it looks at the far
  one's eyes as above. Where its plan puts the far one in the centre (`SolveSpec.farCentre`, from
  the plan's side for the second of its cast: rounds 46 and 47's C1·S3, "Rosie centre at 0.52", put
  at 0.70 from 38° off Sammy's back, "Sammy faces right, not away"), it looks at the far one there,
  not stepped round to its third, turned toward the near one 2° at a time (16° at most) while the
  near one's head stands beyond 80 % of the frame's half-width, the far one's chest within a quarter
  of it: its back to the lens, its head a hand's width in. When a set piece blocks it
  (a pine between the camera and its near subject), it steps in toward the near shoulder (0.8 m
  back and 0.5 m beside, then 0.55 and 0.32), else stands as far back, 0.85 or 0.45 m beside, there
  only turned to the third; when none is clear it stays. Refitted to its plan,
  a host's previz camera stays on its side of the line (the line the cut into the shot keeps): a
  single whose plan faces it the way only the far side shows (she faces left as she walks right) is
  left disagreeing rather than mirroring the scene, and a single is not refitted to a view within
  15° of the line either way, down it, the one it faces off the frame behind the lens or behind it
  (round 50's C3·S3: Rosie's step off the footbridge refitted to a front view from the bridge's
  axis, "S3 abandons the shared station and flips the axis"; two it frames may stand in depth on the
  line, as a master's pair one behind the other, and over-the-shoulders and points of view look down
  it); nor does it take a camera that sees its subjects
  less well than its own (their faces and chests past every set piece, and their bodies whole when
  its own sees them so: a refit to the plan's facing behind a footbridge's rail reads worse than a
  facing a little off it, but one a set piece blocks is raised over it 0.4, 0.8 or 1.2 m, looking
  down, when that sees them (but an over-the-shoulder): a side view of one on a footbridge's deck
  over its near rail, not one down the deck); nor one at its subjects' backs, unless the shot names
  that angle or its plan faces one of them away (round 20: "never her back to camera"); and a shot
  whose subjects travel (below) keeps the camera across their path unless a refit agrees with its
  plan outright (one who walked off a footbridge and turned back at its end was refitted to a view
  down the deck, her back to it). A host's previz is judged where its review reads it, at 15 % and
  85 % of the shot (a look still turning at its first frame, a turn still to come at its last; and
  seen past its set pieces at either: one who walks off a footbridge, once off it), by the chest and
  the face together (the middle of where the body faces and where the face looks), one whose face is
  turned more than 110° from the lens facing away (a back three-quarter): Sammy, three-quarters to
  the lens and looking down at the stream to his right, was filmed in profile, the back of his head
  to the lens, and Rosie, turned back to Sammy at the end of her walk, in a back three-quarter that
  counted as facing left; by the face alone, a face turned 40° on a chest square to the lens read as
  a three-quarter (round 22: Rosie "front-on to lens, not in right profile"). A face is read square
  to the line between the ears, on the body's side, so a head bowed to the floor still looks ahead
  (round 22: Sammy, his head lowered to a footbridge's boards, read as facing back down the deck,
  and a camera from the far bank as agreeing with him). It ranks its cameras by their subjects'
  facings before their sides, so a refit that still disagrees with the plan replaces the shot's own
  camera only when fewer of its subjects face otherwise than planned (Rosie, two steps up the trail
  in profile, held centred by a following camera though her plan has her left, was refitted to a
  front view she walked at, which put her on her third). Its cameras follow a previz's grammar too:
  a shot whose subjects travel at least 0.45 m, a stride (on average over those who move, from its
  first frame to its last: one walking past another who waits travels the walk's way) is filmed
  across their path, whatever angle it names but its back (across the path is the side of one who
  faces where it walks), so they cross the frame at one size rather than walk into the lens or away
  from it, on the scene's side of the line unless the path crosses the line (two walking abreast),
  else the side the audience sees the set from; two walking abreast (the first two of its subjects
  further apart across their path than along it, also where a solve has no line: a refit to the
  plan) that a following camera (`tracking_follow`, `steadicam_walk`) films are led instead, from
  ahead of them and 25° round to that side, side by side at the size the camera keeps (from beside
  them one hides the other), and two in single file never (round 70's C2·S7, stood in single file as
  its check asked, was refitted to the lead that solves without the line gave any two: "Closing walk
  goes toward the lens"); a
  shot where someone hugs (a mark posed `hug` that does not walk, or one a beat poses so: its facing
  once that beat has turned it, the camera, solved at the shot's first frame, turned round as far as
  the hugger turns by then) and that frames no other of the cast takes the profile angle on the
  audience's side, the hugger whole against what it hugs and its near arm round it (from its front
  the trunk hides the hugger, even turned until its head shows past it; from behind, the arms read
  as hanging), and keeps that angle, not turned to the line's side, mirrored to it, refitted to its
  plan nor turned off a jump cut (one that frames more of the cast is solved round the line between
  two of them, where a profile looks along that line from behind one, so it is left to its plan:
  round 46's C2·S1, Sammy hugging the pine a stride ahead of Rosie, "back to lens"); so does
  a shot whose words ask for a profile of its subjects (`words.ts profileAsked`: "in clean profile
  from her RIGHT side", "TRUE RIGHT profile"; not a three-quarter, near or half profile, nor one the
  words refuse), not framed over a shoulder, that frames one of the cast, facing across the set at
  its first frame: the audience's side's profile of it (round 23: Rosie, asked in clean right
  profile, refitted to a three-quarter front by her plan's sides, "frontal to camera"; one that
  frames more is left to its plan, as a hug's: a profile round their line looks along it, and the
  desk turned them to face as planned through it, off their blocked facings), but a face's profile
  ("so the face is in clean left-facing profile": `words.ts faceProfileAsked`) where that face
  looks back over the shoulder, more than 75° round from the chest, is left to its plan too: the
  body's profile films that face at the lens (round 62's C2·S2: Sammy
  braced on the pine facing frame right, his look back at Rosie 96° round, "Look-back is a head to
  the lens, not a left-facing profile"; refitted, a camera raised round toward his front sees his
  face to frame left past the trunk); a shot where
  one of the line's pair is put away keeps the line through where that one last stood on the set
  (the end of the latest earlier shot that shows it, else where it first stands after: line.ts
  keptLinePoints), so one alone on the far bank keeps the side the scene's two-shots set; a camera
  with a set piece standing within 4 m right behind a subject's head (the trail sign's post out of
  it) steps 0.3 or 0.6 m sideways, keeping its target, to the first place clear of it that still
  sees its subjects; and an over-the-shoulder whose near subject covers less than 22 % of the frame
  turns toward it, 2° at a time up to 16°, while the far subject's eyes stay within 0.6 of the
  frame's half-width; an over-the-shoulder whose words keep its near head whole in the frame
  (`words.ts nearHeadWhole`: "the entire back of Sammy's head and his right shoulder are inside the
  left quarter", "whole head inside frame") stands back from the near subject, as for one that
  covers too much of the frame, 0.1 m at a time to 1.5 m, until the top of that head keeps 88 % of
  the frame's half-height and its side 0.8 of its half-width, and steps no nearer it for the far
  one's third (rounds 61 to 63's C1·S3 at 70 mm: Sammy's head cut by the frame's top and left,
  "Over-shoulder foreground head still cropped"); an over-the-shoulder whose words cut its near head
  out of the frame (`words.ts nearHeadCut`: "her head out of frame", "his head cropped out of the
  frame", "only her shoulder and a sliver of cheek"; not refused, "never lets her head out of
  frame") stands close behind and beside the near shoulder (0.55 m back and 0.32 m beside for a 1.7
  m figure), level with its shoulders, toward the far one and tilted down as far as the top of the
  far one's head over the shot (its highest, where it settles) stays within 80 % of the frame's
  half-height above the middle, or to the middle of the far one from head to feet where it all fits,
  so long as the near chin stands past the frame's top: the near head cut by the tilt, the far one
  as whole as the frame holds; only where no such tilt cuts the near head is it lowered, 2 cm at a
  time (to 60 % of the near one's height), the tilt taken again at each; and it steps back the way
  it stands from the near one, 0.1 m at a time to 1.5 m, while that one covers more than 34 %
  of the frame's width and its head is still cut there (rounds 66 to 69's C2·S4: "lens 0.4 m behind
  Rosie's right shoulder, her head out of frame", stood back 2.1 m until her shoulder was the
  frame's edge, "S4 is a back-view two-shot, not a true over-shoulder"; round 71's, lowered under
  her chin and looking at Sammy's eyes: "Rosie's blue back and arm fill the left 40% … Sammy
  occupies about a third of frame height … the right half is blank sky", the frame cutting him at
  the waist, "the sit-down beat is not staged or visible"); and a shot whose words tilt its camera
  (`words.ts cameraTilt`: "tilted down
  15°", "tilted down slightly" 6°, "tilted down" alone 10° ("tilted down enough that pines and bank
  fill the background": round 26's C3·S2, its sky band kept), "a high angle" 20°, "tilted down far
  enough" or "steeply" 25°, "tilted up 10°"; a head's tilt is none; "no sky band", the sky in a list
  no part of which enters the frame ("no part of the bridge, rail, water or sky enters frame"), the
  sky falling or kept outside the frame ("all water and all sky fall outside the frame"), unless
  the words stand the camera at an eye or chest height (not above it: "a head above his eye height")
  and tilt it no way, the horizon above the frame's top: half the frame's height and 2° more (round
  65's C3·S2 and C3·S5, their words heard as no tilt: "Sky and water still in the re-angled
  close-up"); "tilted
  down no more than 15°" at most so) is moved on the vertical arc round its target, at its distance
  and azimuth, to look down so (−30° to 60°, at least 0.3 m above its subjects' floor), kept only
  while every subject it framed stays in frame and, solved for a clear view, it still sees them;
  else, looking further down, it is tilted where it stands (its aim lowered, so what it sees past
  is kept) as far as keeps each head and foot it framed in the frame and each crown with the room
  it had above it, under 88 % of the frame's half-height or no higher than it stood (round 27:
  C3·S1's establisher kept its sky band, raising it put the footbridge's near rail across Rosie;
  round 41's C3·S4, a full figure tilted halfway where it stood, its crown taken from 84 % to 95 %:
  "Head cropped in every frame"); over a shoulder or a
  point of view it stands where it must (round 24, scene 3: "above rail height,
  tilted down 15° so no sky band", staged at eye level: "S4 is at eye level, not raised and tilted
  down", "Establisher keeps a sky band"). A shot whose words keep a rail below its feet
  (`words.ts railBelowFeet`: a rail or handrail below, beneath or under the boots or feet, "so the
  entire near rail projects below Sammy's boots", "the rail sits below both figures' boots") tilts
  further down that arc where a piece hides the foot, ankle or shin of one it frames (2, 10 and 20 %
  of the way up to the chest) at its review's frames: 5° at a time, no more than 10° past the
  words' tilt (and up to 60° and the words' limit), the first that hides none of them while its
  subjects stay in frame and seen, else as the words tilt it (round 32's C3·S5: tilted the 35° its
  words asked, "the near rail's top bar runs straight across Sammy's shins", clear at 40°). Further
  down, its figures are seen from above (round 37's C3·S7: 15° asked, solved at 41° for a clear
  view over the near rail and tilted on to 51° to clear it of the lifted boot, "a near top-down
  view; both faces are crowns").
- **A walk's arrival** (`arriveSec`, a shot mark's, only with a walk and inside its shot): the walk
  reaches its end then, before the shot's last frame, and the member holds there after (stops dead
  at the crown of a footbridge and stays). A beat at or after the arrival that poses it to walk or
  run stands it there instead (`steps.ts stoppedWalks`): held, a walk's pose is a stride frozen
  mid-step (round 37's C2·S1: Rosie, arrived at 1.55 s and posed to walk then, "holds a normal
  mid-stride walking pose in all three frames … no weighted-back stop"). One before it keys no
  pose (`beats.ts applyBeats`): the walk's gait keys the legs as it goes, and a walk's pose keyed
  over them held one stride and slid it along the walk (round 65's C1·S5 and C1·S7: Sammy, set off
  from a stand and posed to walk 0.2 s and 0.05 s in, slid through both walks with his boots 0.52 m
  apart from the first frame, "S7 does not pick up where S5 ended"); the pose before it holds to
  there.
- **Hugs touch** (a shot mark posed `hug` that does not walk, or one whose beat poses it so, read
  once the beat has turned it: round 22's Sammy, braced against the pine in a stumble and hugging it
  from a beat, half a metre short of its bark; one that walks, from a beat after its walk arrives):
  the desk casts a ray from the hugger's chest along its facing and moves it, for the whole shot,
  until its chest is a body's depth (9 % of its height) from the first surface within 1.2 m: a
  pine's bark, not its box (`contact.ts`). No further than its body stays out of every piece (a root
  at the trunk's foot stops it short); stopped further short than a lean in from its feet closes
  (and more than 0.1 m), standing, it steps round what it hugs, 20° to 80° either way (nearest
  first), to the first spot a body's depth from its surface where its body is in nothing, facing its
  middle until the next beat turns or poses it (round 44's C2·S2: the rock it was to sit on in S4
  stood between Sammy and the pine, "a full arm's length of clear air sits between his chest and
  the bark"); with nothing within reach, one whose hug's beat turns or looks to a set piece within
  2.5 m steps up to it so (round 44's C2·S4: Sammy's mark 1.6 m from the pine, "S4 opens upright
  with an arm out, not in S2's end pose"). Stopped short still, it leans in what is left from its
  feet for the
  shot (about its own left–right axis, at most 20°, from upright: not on top of a lean the shot
  before left, round 30's C2·S2, leant 20° on C2·S1's 15°, its hands off the bark), its chest at the
  bark; a hug of nothing is a warning. A hug whose shot's words lean it in (`words.ts leanedIn`:
  "torso leaned in about 20 degrees", "leaning into the bark", "torso pitched forward until chest
  and BOTH paws meet the bark", "torso pitched until chest and BOTH paws are flat on the bark":
  round 41's C2·S1, staged upright, "No pitched torso"; a lean without a number 15°; not "leans
  back", "never leaning in")
  leans in so from its feet (at most 20°), its feet stood back as far as the lean brings its chest
  forward, its chest still at the bark (round 29's C2·S2: staged upright, "no 20-degree lean"). A
  hug from a shot's first frame on the mark its cast member hugged the same piece from to end its
  last shot (within 5 cm, whatever shots without it came between) leans in at least as far as it
  ended there (round 45's C2·S4: Sammy's hug on from C2·S2's, leant 15° there by its words and 8°
  here by the root, "C2·S4 opens upright, not in the pose C2·S2 ended on"). One
  that walks to its hug walks the further by a share growing to all of the move at the hug, and
  leans from the hug on; its walk faces its path, so, its hug looking at a piece (not turned by its
  beat) within 60° of that, it turns to face the piece over the 8 frames to the hug and holds it to
  the shot's end (round 30's C2·S1: Sammy's walk to the pine, a stumble and a hug as he arrived,
  staged upright, a hand out to the bark: "the trip never happens").
- **Two who face each other open to the audience** (`open.ts`, the stage's cheat): in a shot not
  over a shoulder, two marks that neither walk nor hug, on their feet (standing, or a gesture over
  it), side by side as the audience sees them (their line within 45° of across the set) and each
  facing the other within 30°, are each turned 25° toward the audience (rideo's heading 0), so a
  camera from the audience's side sees both faces three-quarters, not two profiles nose to nose
  (round 22: "the figures are in pure profile nose-to-nose, so neither face reads to camera"); 40°
  where the shot's words open the faces to the camera (`words.ts opensToCamera`: "his face
  three-quarter OPEN TO CAMERA", "cheated open to the lens", "three-quarters to camera", a head
  turned back toward the lens, a face three-quarter open, both eyes readable; not a side of the
  lens, "three-quarters toward lens-LEFT", "open toward frame left"; round 55's C3·S2: "HEAD
  rotated back toward the lens so the face is three-quarter OPEN with both eyes readable", the look
  at Rosie off-screen turning it away, "the push ends on the back of Sammy's head"), each face then
  50° off a lens square to the pair,
  a three-quarter still on its side for the plan (round 30's C3·S8: opened 25°, "two profiles",
  "both faces three-quarter OPEN TO CAMERA" asked). A beat that turns one standing to another of the
  cast across the set (`faceTo`), or a look that turns one round to one behind it there (past 100°),
  turns it so opened too, as far as its shot opens (round 23: Rosie, turned round on the far bank to
  Sammy in profile, "ends S3 facing away from Sammy"). Still facing each other's way, they agree
  with a plan that faces them left and right. Their looks at each other open with them: each head
  tracks a point 40° round from the other's eyes toward the audience, so the faces read
  three-quarters rather than turning back to two profiles (round 24, C3·S8: the bodies opened, the
  heads on each other, "both figures are near-profile facing each other rather than three-quarter
  open to camera"). Once the cameras are solved, one of the two whose hands reach for nothing
  (no `reach` or `offer_hand`) that the opening brought within 35° of its shot's lens (a camera
  off to its side of the set: it reads front-on, not on its side) turns back, over the whole shot,
  toward the heading its blocking gave it, to 40° off the lens and no further than that heading,
  its body and its opened looks alike (`beats.ts keepOpenedOffLens`; round 32's C3·S1: Rosie,
  blocked 36° off a wide's lens looking at Sammy, opened to 5° off it: "Rosie faces camera rather
  than back over her shoulder at Sammy"). A look of theirs then still within 35° of the lens (the
  face opened 15° further than the body) turns back to 40° off it, toward the other, no further
  round than the other's eyes, whether or not its body turned (round 62's C1·S2: Rosie's body
  turned back 40° off the lens, her look at Sammy 25° off it, "Rosie faces the lens in the wide
  instead of three-quarters left").
- **Facing the plan** (`beats.ts faceThePlan`): once the cameras are solved, one of a host's planned
  cast who keeps its mark and its heading through its shot (within 0.3 m and 20°), stands with its
  hands free (no `offer_hand`, nor a `reach` someone in the shot offers a hand to take; not walking,
  seated, kneeling, lying or hugging; a crouch or a hop on the spot turns: round 52's C1·S2, "ONE
  small weighted hop on the spot", Sammy's back to the lens; a `reach` nobody takes turns and is
  held out again toward what it looks at from the body turned, as after a three-quarter turn: round
  67's C1·S7, Rosie's palm-up paw held out at Sammy, "Rosie frontal again in S7") and is not one of
  a pair facing each other across the set (open.ts opens those; one behind the other, the near one's
  back to the audience, turns: round 52's C1·S2, Sammy in front of Rosie facing her, "Sammy back to
  camera, Rosie frontal"; so does one whom the other only walks toward, its walk facing its path:
  round 67's C1·S5, Sammy walking past Rosie, "Rosie faces the lens through the walk"), but faces
  otherwise than the shot's plan through its camera at its first frame, turns over the whole shot to
  face as planned: on the planned side for `left` and `right`, square to the lens where the shot's
  words ask for a profile (`words.ts profileAsked`), else 45° off it, a three-quarter (round 38's
  C3·S5: "body three-quarter to frame RIGHT … never profile", turned to a dead profile, "the
  explicit 'never profile' is violated"), and no further round than 30° past side-on to the audience
  (round 40's C3·S5: through a camera down the deck from its far end, frame right lay upstream,
  Sammy turned to it, "we see Sammy's back", 40° past; round 68's C1·S4, a camera 69° round to
  Sammy's right, his three-quarter right 24° past, held at 10° and left facing the lens: "S4 faces
  the lens and points across his own body"), toward it for `camera`, away for `away`; kept only
  where the plan then agrees, by the body or by the face, in a shot not framed over a shoulder with
  every planned one in frame. `plan_mismatch` tells the blocking the same turn, and through eight
  rounds it did not take it (rounds 26 to 33, C1·S5: "Rosie planted ... in TRUE RIGHT profile", her
  heading between −59° and 26°; round 33, "her chest and both shoulders are square to the lens");
  her looks stay on whom she looks at.
- **The far one over a shoulder** (`beats.ts faceOverShoulder`): once the cameras are solved, the
  one a host's over-the-shoulder shot looks at past the near one's shoulder (a planned subject
  facing left or right, not away), in frame at its first frame, who keeps its mark until its first
  turn in the shot (within 0.3 m) and stands with its hands free until then, but faces within 35°
  of the lens, turns until that turn, else over the whole shot, to face 45° off the lens on its
  planned side, a beat's later turn kept as blocked (round 35's C2·S4: Sammy facing the lens until
  he turns to sit at 1.4 s, "Sammy faces the lens at the open instead of 45 degrees off it"), kept
  only where the plan then agrees, by the body or by the face; its looks stay on the near one.
  Facing the near one, it faces a camera just past the near one's shoulder (round 35's C1·S3:
  Rosie, blocked facing Sammy 14° off the lens behind his shoulder, asked "three-quarters toward
  lens-LEFT and Sammy's near eye — never chest to lens": "Her shoulders and hips read
  chest-to-camera with only the head turned left"). Facing the plan (above) leaves an
  over-the-shoulder alone: its pair faces each other. One that sits in the shot (its mark or a beat
  posed `sit`), keeps its mark and is turned by no beat, facing within 35° of the near one (the
  near one's plan facing away), is turned so in the blocking, before the staging
  (`open.ts seatedOverShoulder`): 45° off the line to the near one, the lens taken to stand behind
  that one's shoulder, toward its planned side of a frame looking from the near one to it. Its
  seat is then found for the body turned and kept so into a next shot it sits on in; turned
  through the solved camera, a seated body would leave its seat (round 37's C2·S4: Sammy, blocked
  facing Rosie and sitting down on the root at 1.65 s, left square to the lens, "Sammy faces the
  lens; spine not against the bark").
- **Three-quarter turns** (`open.ts threeQuarterBeats`, `beats.ts faceThreeQuarters`): one whose
  shot's words turn it three-quarters toward a side of the frame (a rotation, turn, pivot or swivel
  then three-quarter or three-quarters, then frame left or right: "both rotate three-quarters to
  face up-trail frame right"; not a stance, "body three-quarter to frame RIGHT", nor "turned
  three-quarters right") ends the turn three-quarters to the camera. Its last beat facing within
  30° of a profile to that side opens 45° toward the audience before the staging, so what its hands
  hold is reached from the body turned (round 35's C2·S6: the pair, hands joined, turned to
  profiles up the trail, "the pair are still square to each other"); one its blocking turns
  nowhere (no beat faces, turns to or looks at anything) is given the turn at its last beat, or as
  its walk arrives when that is later (0.4 s before its shot's end at the latest), unless its walk
  or its mark faces within 30° of it already (round 39's C3·S3: "She then pivots her whole body to
  three-quarter facing frame LEFT", blocked with no turn, "the pivot to three-quarter frame left
  never happens"). Once the cameras are solved,
  one that ends the shot facing that side more than 55° off the lens, or within 35° of the lens (the
  plan's facing the camera: round 62's C2·S6, Sammy, opened to 45° and so 26° off a lens 19° round,
  "Sammy ends facing the lens, not up-trail"), or
  facing the other side but not away from the lens (90° off it at most), its hands free (its last
  pose no `reach` or `offer_hand`), turns from the start of its last turn in the shot to the cut
  until it faces 45° off the lens on that side: a turn round to one behind is opened toward the
  audience, and a camera off to one side sees it near a profile (round 35's C3·S3: Rosie, turned
  round to Sammy out of the shot, her body 67° off the lens, her face opened to 40°, "she ends
  facing out of the scene"); a turn opened toward a lens square to the set, seen by one off to its
  other side, ends near that one (round 45's C2·S6: the pair opened to 45°, 18° off the lens toward
  frame left, "The turn up-trail ends front-on to the lens"). A hand held on through the turn (an
  offered hand held through the rise after it) is reached again from the bodies turned. The one is
  the cast member named last before the turn in its sentence, all of them where the sentence names
  them together ("both"), else a shot's only one.
- **Talk with the hands down** (`hands.ts`): in a shot whose words keep the hands down (paws, hands
  or arms at the sides, at, against or on the thighs or legs, or hanging, held or staying low, down
  or motionless: "both paws hanging low and motionless at his sides"; round 69's C3·S4, "both paws
  staying flat against his thighs, and speaks", talked with a forearm out over the rail, "Fear pose
  reads as reaching, not freezing"; not "arms still wrapped") and lift none (a forearm lifting, a
  paw or hand raised, a palm up or open, none the words refuse: round 26's Rosie "starts with both
  paws low" and then "only her forearm lifting, paw open palm-up at chest height" kept her talk), a
  mark posed `talk` stands and a beat's `talk` is left out, the beat kept for its turn or look, so
  no forearm rises as it speaks (round 23: Sammy, his paws to hang still, "grips the rail post" with
  his talking hand); and in one whose
  words raise its point (an arm, a paw or a point rising, upward, overhead or above the shoulder or
  head, or pointing up: "a rising diagonal about 30 degrees ABOVE the shoulder line"), a `point` is
  a `point_up` (round 23: "Point is flat and lands on the sign instead of up the trail"); and one
  whose words lift only its forearm, the elbow kept at the body (an elbow pinned, tucked, kept,
  held, softly or slightly bent or that stays bent: round 70's C3·S8, "her near elbow softly bent
  and her open palm offered low at hip height", reached straight-armed, "Low offered palm becomes
  two outstretched arms"; only a forearm, a palm or paw softly, gently or lightly offered or held
  up: round 68's C3·S8, "one palm softly offered toward him", reached with the arm locked straight,
  "The offered paw reads as a stiff point across a gap"; a palm-up or open-palmed paw or hand at
  chest height: round 69's C1·S7, "palm-up paw held at chest height as S6 left it", reached with the
  arm straight out, "Rosie's arm pose breaks between S6 and S7"; not "elbows out", nor a bent elbow
  or a palm up at chest height in a sentence that holds the arm out, extended, outward or away from
  the body: round 55's C3·S6, "extends one open paw outward toward off-screen LEFT at waist height,
  palm up, elbow bent, the hand held a clear head's width away from her body", gestured with the
  forearm, "folded flat across her belly"), gestures with it: its `reach` or
  `point` is a `talk`, the forearm raised and the paw open palm-up at chest height, and so is its
  `offer_hand` when nobody else stands in the shot to take it, or its words keep it clear of them
  (`words.ts offerKeptClear`: nobody takes it). The one is the cast member named
  last before those words in their sentence, else a shot's only one (round 33's C1·S6: "right
  elbow pinned to her ribs and only her forearm lifting", her reach "a straight-arm point", the
  same as Sammy's; round 34's, blocked holding a hand out: "a straight forward reach").
- **A hugger's look at what it hugs** (`beats.ts cheekLookPoint`): goes level into it at the
  hugger's eye height, not to the middle of its bounds (a pine's crown 2.75 m up, the head thrown
  back); where its shot's words lay a cheek on it (`words.ts cheekLaid`: a left or right cheek, or
  one, on, against, to or flat on something; none the words refuse, "No cheek on the bark"; not
  one lifted off it), turned 45° from it away from that cheek, the left cheek's to the right, the
  audience's way for a cheek they do not name, so the head lies on its side on that cheek (round
  35's C2·S2: Sammy hugging the pine, "chest and LEFT CHEEK flat on the bark", his head thrown back
  at the crown: "The chest and cheek are held off the wood by a visible gap").
- **Heads lowered** (`beats.ts`): in a shot whose words lower the head (a head lowered, bowed,
  dropped or down, a chin tucked, buried, pressed or sunk or to the chest: rounds 40 to 64's C3·S2,
  "chin buried against the chest", the head level on its look at the water, "Close-up carries no
  fear pose"; one who lowers or bows the head, a look or the
  eyes down at something, not down a trail or a path; none the words refuse: "never looking
  down"), a look at a thing, not at one of the cast, that would dip the head less than 45° tracks
  the floor one eye height ahead of the looker's feet toward the thing instead, so the head bows
  (round 24: Sammy, "head clearly lowered to the water", looking at the stream's middle four
  metres off, "his chin is level and his snout points horizontally"). A look at one of the cast
  lifts the head to it ("then looks up at Pip"), unless the words keep the head down through it (a
  head or chin that stays, is kept or held down, only the eyes lifting or moving, the eyes only
  lifting, no lifting of the head: `words.ts headKeptDown`): then it too tracks the floor ahead
  toward that one, there or where it was last seen (round 26: Sammy, "only his eyes lift toward
  off-screen right while the head stays down", his head raised level at the cut, "the fear
  silhouette is lost"; round 55's: "Last half-second: eyes only lift toward off-screen right").
- **A look up lifts the chin**: a beat posed `look_up` whose look is less than 20° above the
  looker's eyes (one of the cast level with it, there or where it was last seen; a thing's look
  point) tracks a point straight above that target at 20° up instead (`beats.ts upLookPoint`), so
  the chin lifts toward it (round 25: Rosie's look up at Sammy at the trunk, "her head is level
  and her gaze is straight ahead"). A target that high already is looked at as it is.
- **An over-the-shoulder eyeline is cheated off the lens** (`beats.ts cheatShoulderLooks`, once
  the cameras are solved again): in a shot framed over the shoulder with two of the cast, the far
  one's look at the near one's head is moved, over the shot's frames, to a point beside that head
  25° round from it about the far one's eyes, on the side away from the camera, so the far face
  turns three-quarters past the near shoulder rather than into the lens (round 26: "Sammy looks
  straight down the lens", "Rosie addresses the lens, not Sammy's near eye"; the camera behind the
  near shoulder stands only about 14° off that eyeline). Its other looks, and the shots before and
  after it, are as they were.
- **A look back over the shoulder goes 90° round from where the looker ends, at one nearly straight
  behind over the shoulder the camera sees** (`beats.ts turnShoulderLooksToLens`, once the cameras
  are solved again and the bodies turned for their plans): in a shot not framed over a shoulder, a
  look over the shoulder (above) goes 90° round from where the looker faces, from its eyes there, on
  its side, as far off and as high: made before a hug or a trip stepped the looker in to what it
  holds, its point stood further round from where it ends (round 54: a hug stepped to its post
  looking back 114° round; C2·S2, Sammy's trip 0.39 m to the pine, 130°). One at one who stands
  within 30° of straight behind goes round the shoulder the camera sees, either way round being as
  near and only the camera's side showing the face (round 43's C2·S2: Sammy, pitched into the trunk
  with the camera 92° to his right, looked back at Rosie 167° round over his left shoulder, the back
  of his head to the lens: "the 90-degree head turn never happens"), and so does one of the cast its
  shot's words keep over the shoulder (`words.ts shoulderLookers`), wherever the one it looks at
  stands: the words tell what the camera shows (round 67's C3·S7: Rosie, kept from turning round to
  the mountain top 140° round on the side away from the lens, looked over that shoulder with the
  back of her head to the camera; "her head already turned partway back over her shoulder toward
  frame right"). Any of them whose 90° round
  would bring the face within 25° of the lens on its side goes 25° past the lens toward the one
  looked at, within 125° (a person's neck turns half the way, the head its 80°), else 25° short of
  it (round 54's C2·S2: stopped short of the lens, his face would have turned frame right, away from
  Rosie), wherever the one looked at stands (one 120° round, the lens 93° round on its side, looked
  3° off it).
- **A walk its words take out of the frame goes out of it** (`exits.ts walkOutOfFrame`, once the
  cameras are solved again): in a shot whose camera holds still over it (a follow keeps its walker
  in frame) and whose next shot does not carry the walker on (`continuous`), one its words take out
  of the frame past a side (`words.ts frameExits`: fully out of frame past the left or right edge;
  exits, leaves or clears frame left or right; exits, leaves or walks, strides, steps or runs out
  to the left or right; clears the right edge; not refused, "never leaves frame"; the last of the
  cast its sentence names before them, else the one) who walks (its feet 0.3 m or more over the
  shot) and whose near edge (0.13 of its height across the frame from its chest) the frame the
  review reads last (the shot's last but one) still shows short of 0.05 past that side's border
  has its location keys over the shot stretched about where it stands at the first frame, at the
  least stretch that takes it there, at most twice as long and no faster over the frames it walks
  than a brisk walk (0.9 of its height a second): the blocking ends the walk on the set, where it
  cannot see the frame (rounds 66 and 67's C2·S3: Rosie's "three easy strides frame right so she is
  fully OUT of frame past the right edge on the final frame" ended at 0.9 across a locked medium,
  "Rosie never clears the right edge").
- **A look its words keep off the lens at one out of the shot stays three-quarters off it**
  (`beats.ts keepLooksOffLens`, once the cameras are solved again and after the faces opened to
  the camera): in a shot not over a shoulder whose words keep the faces off the lens
  (`words.ts lensRefused`: "never frontal and never to lens", "eyes off the lens"), a look of one of
  its cast at one of the cast the shot does not show (where that one was last seen; not a look over
  the shoulder, which turns round its own way) that turns the face nearer the lens than 35° is
  moved, over the shot's frames, to a point turned round the looker's head to 40° off the lens on
  the side it was on (the side the body faces, for one within 10° of the lens), as far off and as
  high; a reach of its held out toward what it looks at is reached again (round 67's C1·S6: Rosie,
  alone in profile, looking at Sammy off frame left 25° off the lens, "her chest and muzzle have
  swung toward camera, so the palm-up 'slow down' is played to the lens, not to Sammy").
- **A face its words open to the camera turns to it** (`beats.ts openLooksToCamera`, once the
  cameras are solved again): in a shot not over a shoulder whose words open the faces to the camera
  (`words.ts opensToCamera`), a look at a thing, or at one of the cast out of the shot, that turns
  the looker's face more than 25° (and at most 110°, or further round where the body faces within
  55° of the lens on the look's side, so the face opens with a body turned three-quarters to it
  rather than back over its shoulder: round 36's C3·S3, Rosie's look back at Sammy 128° off the
  lens, "her back three-quarter to the lens"; or where opening it turns the head no more than 70°
  from the body on the look's side, a body in profile opening its face over its shoulder: round
  44's C3·S4, Sammy side-on, his look at the stream 126° off the lens, "Sammy in pure profile …
  face closed to camera"), or that turns it within 10° of the lens, toward the side the body faces
  (round 44's C3·S5: Sammy's look at Rosie off-screen 5° off the lens, eyes into it), off the lens
  is moved, over the shot's frames, to a point turned round the looker's head to 25° off the lens
  (from it, for one that near), as far off and as high as what
  it looks at, so the face reads three-quarters with both eyes and a lowered head stays lowered
  (round 31, C3·S2: Sammy alone, "his FACE rotated three-quarter open to camera so both eyes
  read", his look at the stream 62° off the lens, "three-quarter AWAY, not open to camera"). A look
  at a thing the shot frames keeps its eyeline; one at another of the cast in the shot opens
  further, to 20° off the lens, the bodies left as they were, on their sides for the plan (their
  plan agrees by the body). Those angles are what the review's model reads as three-quarters open:
  round 42's C3·S8 at 33° and C3·S6 at 41°, "both faces are in profile toward each other", "head in
  near-profile"; asked only which way each face points at the review's size, it read a quarter of
  the faces at 32° and half at 40° as profiles, none at 20° and 25°, and some at 10° as frontal: two
  who face each other open as a pair, their opened look points moved round (rounds 32 and 33, C3·S8:
  faces 45° to 50° off a lens square to the pair, "both heads are in profile (eye bands pointing at
  each other), not three-quarter open to camera"; the bodies opened 50°, 40° off that lens, no
  camera agreed with the plan), and one who walks up to the other, never opened, has its look turned
  (round 33's C3·S7: "both figures are in near-profile facing each other"). Under a camera above the
  head, any of its looks, at a thing the shot frames too, looks no further than 30° below the lens
  (never above level for that): its point raised on the same bearing, so a lowered head does not
  turn its crown to the lens (round 35, C3·S4 and S5: Sammy, "head lowered" to the stream 45° below
  his eyes under a camera 35° to 46° above them, his face 87° to 98° off the lens, "we read the top
  and back of his head"), and a head that low still turns far enough to open (round 44's C3·S4 and
  S5: lowered 45° below it, the head turned no nearer the lens than 41° to 44°, "a closed profile";
  30° below, 31° to 34°). In such a shot (not over a shoulder) a beat that gives a look up
  (`lookAt: null`) looks at a point 10 m straight ahead of where the member then faces, at its eyes'
  height (`beats.ts facedLookPoint`), held to the next look or the next cut, so the face opens with
  the rest: looking ahead, the head went where the body faced (round 43's C3·S8: both faces "rotated
  three-quarter OPEN to the downstream camera so neither goes to profile" asked, the pair blocked
  looking ahead, their bodies 43° off the lens, "both figures are in profile facing each other").
- **Sits rest on a seat** (a mark posed `sit` that does not walk, or one a beat poses so, where its
  hips come lowest before a beat stands it up: a sit blends in as a turn's steps settle): with
  nothing at seat height under its hips (round 22: Sammy "sits on air" beside the pine's root, its
  top 0.43 m up a third of a metre off), it moves to the nearest spot round them (0.1 to 0.4 m, in
  16 directions) where a top stands under them that runs on 0.1 m past it, from 5 cm below where the
  body rests (7 % of its height under its hips) to 0.2 m above it, raised onto it (its feet off the
  ground, never sunk into it), the hips halfway along that 0.1 m; a top is no near-upright face (its
  normal at least 0.15 up), as a trunk's side or its flared foot is (round 38's C2·S4: Sammy seated
  on the pine's foot, his hips at the bark beside its root, "Sammy sits on air, not on the root"):
  for the whole shot, or, sitting
  down from a beat, sliding there as the sit comes in (`contact.ts closeSits`). Its seated feet
  stay out of the set: no top over a foot from 5 cm above its sole up to the hips (a root's ridge
  under the legs), and its body seated there is in nothing (`stand.ts bodyInside`: not a root's top
  inside the trunk it leaves). With no such seat near as it faces, it looks further (0.5 to 1 m) and
  turns (30°, 60° or 90° either way) for the seat least moved to and turned to (a right angle costs
  as much as 0.3 m, facing away from the audience 5 cm more): on a root's ridge it sits across it,
  its feet on the ground beside it, not along it (round 25: Sammy two-thirds of a metre in front
  of the pine's root, "the seat reads as air"). That seat is its sit's alone: a beat that stands it
  up stands it over its seated feet, in front of the seat, facing as its blocking has it; the
  others of the shot facing where it sat turn to face it there, and where it stands up (an offered
  hand still toward it), until a beat of theirs turns them a way of their own (round 26: Rosie
  turning up the trail on the last second, the way Sammy had sat, was turned to him instead). One
  seated on into the next shot from the same mark keeps the seat it sat
  on, facing as it did (the shot's own search could find another down the root), and stands up
  over its feet there whatever the shot's keys held its mark to (round 31's C2·S6: a turn keyed on
  the blocking's own mark took Sammy's rise 0.33 m past his feet toward Rosie, "he steps frame-left
  rather than rising vertically"). One whose mark is on its seat stands up over its feet too, not
  at the mark with its legs in the seat (round 36's C2·S6: Sammy risen inside the pine's root, "his
  standing shins and boots occupy the same space as the diagonal root"). None within reach is a
  warning.
- **Eyelines the words aim** (`eyes.ts`, as the blocking is read): in a shot whose words aim one of
  its cast's eyes at another by name (an eyeline, eyes or gaze to, toward, at, after or on them:
  "eyeline off-screen left to Sammy", "eyes off frame right after Sammy"; not "eyes level with
  Sammy's near eye"; `words.ts eyelinesOf`, the looker the last of the shot's cast named before it
  in its sentence, else its only other one), each of the looker's beats that looks ahead (`lookAt`
  null) looks at that one instead, and a mark of it with no look at all looks at that one from the
  shot's first moment. One the shot does not cast is looked at where it was last seen, and a look
  the words open to the camera turns out toward the lens as any does (round 45's C3·S3 and C3·S6,
  "eyeline off-screen left to Sammy", and C1·S6, "eyes off frame right after Sammy", each blocked
  looking ahead, the face then opened to the lens: "eyeline goes to the lens"). Where the words
  give the side of the frame the eyeline goes off to ("off frame right", "off-screen left", "frame
  left": `words.ts eyelineSideOf`) and the one looked at, not in the shot, was last seen across the
  frame on the other side of the looker's head, the look goes, once the camera is solved, to that
  point mirrored across the camera's view through the head: as far off, as deep and as high, on the
  words' side (`beats.ts sideEyelines`; round 48's C1·S6, Rosie looking at where Sammy's walk ended
  on her left, "Rosie turns the wrong way").
- **Trips held to the end** (`held.ts`): one whose shot's words hold the action to its end ("HOLD
  to the final frame"; a hold of it, the brace, the pitch or the pose to the last or final frame or
  the end, not one of a look, a head or a paw), or keep its body where it is (its hips, boots,
  feet, legs or body, alone or in a list with its knees, paws or hands, that do not or never move,
  shift or budge: round 66's C2·S2, "Hips, boots and paws do not move", blocked with a sit on the
  ground 1.9 s in, "He sits down at the end of S2, then is braced standing again in S4", a
  critical), in a shot whose words set nobody down (no fall,
  sprawl, tumble, sit, kneel, crouch, nor a landing on the knees or the rump; a boot's, a foot's or
  a paw's landing sets nobody down: round 69's C2·S1, "leading boot about to land on the root … hold
  to the final frame", let go to a sit on the ground 2.6 s in, "Trip ends in a crumple, not the
  braced hello"), keeps its trip on its
  feet: a beat's pose after its stumble is left out, the beat kept for its turn or its look, so the
  stumble is its shot's last pose and lands (below). A pose that sets it down (`sit`, `sit_ground`,
  `kneel`, `crouch`, `lie`) ends the trip in a collapse (rounds 34 and 35, C2·S1: the trip blocked
  with a sit on the ground a second after it, "Trip ends in a collapse on the ground, not a standing
  brace"); any other stands it up, a gesture too, keyed as the whole body on one standing still
  (round 45's: a hug of the pine a quarter of a second after the trip, "The trip is not staged —
  Sammy stands upright at the trunk"). It is left out as the blocking is read, before a gesture is
  carried on lowered (below), so the next shot does not open in the stance it left out (round 45's
  C2·S2: the hug carried on from the sit on the ground left out of C2·S1, the feet a sixth of a
  metre in the ground). The one is the cast member named last before the hold in its sentence, else
  a shot's only one.
- **Trips braced on what their words name** (`held.ts bracedTrips`, after those held to the end):
  one whose shot's words set its paws or hands on the bark, a trunk or a piece ("chest and BOTH paws
  flat on the bark", "both hands pressed against the rail", "hips and paws braced to the bark":
  `words.ts bracedOn`, the word after on or against, or after braced, pressed, pinned or flat to or
  into, round 68's C2·S2 read as no brace and left turned off the trunk; the cast member named last
  before them in their sentence, else a shot's only one) faces the nearest piece of the blocking
  they name within 1.5 m of its mark (for the bark, a trunk or a tree, one whose model or label is a
  tree's and at least 1 m high, not the root at its foot), from its stumble on while the stumble
  holds: those beats' turns and stumbles face it (`faceTo`), their looks kept, and a mark that
  stumbles where it stands faces it too, so the trip lands on it (below) and a look at one of the
  cast behind it goes over the shoulder the camera sees. Rounds 58 and 59's C2·S2: "chest and BOTH
  paws flat on the bark … head already swung a full 90 degrees back over his LEFT shoulder", blocked
  as a stumble facing Rosie, away from the pine, after the desk's plan check asked the body to face
  left: "The brace has no contact — Sammy reaches into empty air", "Pose flips between the trip and
  its hold"; restaged, Sammy braces on the pine and looks back over his shoulder toward the lens
  (his face 116° round from his chest, as far as it goes).
- **Shots opened on the last frame of the shot before** (`steps.ts continuedStarts`, as the blocking
  is read, before gestures are carried on): in a shot whose words open it on the last frame of the
  shot before it (`words.ts opensOnLastOf`: "First frame identical to C2·S5's last"), each of the
  cast in both whose mark starts more than 5 cm from where the shot before left it starts there, its
  walk's end kept, so the stance it ended in carries on too (round 71's C2·S6, "First frame
  identical to C2·S5's last … Rosie frame left in a grounded kneel", her mark blocked 0.41 m from
  where C2·S5 left her kneeling, posed to offer a hand on her feet: "First frame does not match S5's
  last — Rosie is already standing").
- **Gestures carried on lowered** (`steps.ts carriedStances`, as the blocking is read): a mark posed
  a gesture (a reach, an offered hand, a point: the upper body alone) where its cast member ended
  the shot before lowered (its last stance there, after its walk: `sit`, `sit_ground`, `kneel`,
  `crouch`) on the same mark (within 5 cm) is posed that stance, the gesture over it from the shot's
  first moment. A mark's pose is its whole body (never layered over the one before), so such a
  gesture stood one lowered up across the cut (round 40's C2·S6: Sammy seated on the root and Rosie
  crouched by him at C2·S5's end, posed to reach and to offer a hand at C2·S6's start, "S6 opens
  standing — the rise never happens"); the shot before's own carried stance counts, so a stance
  carries over gesture after gesture (round 68's C2·S4 to C2·S6: Sammy seated at C2·S4's end, posed
  to reach at C2·S5's start and again at C2·S6's, seated through C2·S5 and standing at C2·S6's first
  frame, "Sammy is already standing at the first frame of S6").
- **Kneels from words** (`steps.ts kneltStances`, as the blocking is read, before gestures are
  carried on): one whose shot's words kneel it (down on one knee, kneels or kneeling, knelt, drops
  to a knee, none refused: `words.ts kneelers`, the last of the cast its sentence names before
  them) and whose mark does not walk kneels: a mark on its feet (`stand`, `idle`) is posed `kneel`,
  one posed a gesture (a reach, an offered hand; not a hug) is posed `kneel` with the gesture over
  it from the shot's first moment; its later beats are its own (rounds 61 to 64's C2·S5: "Rosie …
  down on ONE KNEE — rear knee on dirt … an open palm-up paw held in clear air at his seated chest
  height", blocked to offer her hand on her feet: "Rosie stands instead of kneeling").
- **Walks kept to a step** (`steps.ts`): one whose shot's words keep it to a step or on its mark
  (`checks.ts stepsKept`, as its check reads them) and whose walk there goes further than that check
  lets it (a step, 40 % of its height, for each step it may take and one and a half more; its height
  its brief's, else an adult's) walks one step from where it starts toward where it was going, at
  its pace, arriving as much sooner, the beats it had at its arrival (within 0.05 s: the stop's
  pose, turn or look) with it (`steps.ts arrivedAt`: held between them, a walk's pose is a stride
  frozen mid-step); kept on its mark, it stands there, the walk left out (round 37's C3·S3: "one
  step, no more than half a body width of screen travel", blocked as a 1.3 m walk across the deck
  through three re-blockings, "S3 is still a walk, not a step-off and turn"). Words that cap the
  travel too ("no more than half a body width of screen travel", "no more than one boot length of
  travel": `steps.ts travelKept`; a body's width 22 % of its height, a boot's length 15 %, a head's
  width 13 %, a stride or step 40 %) keep that walk to the cap where it is shorter (round 39's
  C3·S3: kept to a 0.44 m stride, "she travels roughly two body widths (well past the
  half-body-width limit)"). A walk that goes nowhere (its end within 5 cm of its mark, no walk to
  the import) whose words keep it to a step steps one toward where its next walk goes (a later
  shot's, from within 0.3 m of its mark, standing there in the shots between), else along its
  facing, as far as a step and the cap let it, arriving when it was blocked to; kept on its mark, it
  stands there (rounds 63 to 65's C3·S4: "One step only, no more than one boot-length of travel …
  lowers the lifted boot onto the first board", blocked as a walk ending on its mark, held as a
  frozen stride: "Sammy never steps onto the deck"). The shots after a walk that went nowhere, so
  stepped, that stood where its walk ended stand where it ends now, on to the first that walks, as a
  host's own moves carry a moved end (round 70's C3·S4 opened on S3's mark, its step undone at the
  cut: "Sammy's crossing progress resets between shots"; that step, along a facing turned
  three-quarters to the lens, had ended by the near rail, where C3·S5 walked on along the deck). A
  walk kept short keeps the shots after it where they were blocked: its end is where their words put
  the walker (round 71's C3·S2, Rosie's walk to the far bank kept to a half-step, would have carried
  her back onto the deck for the S5, S7 and S8 whose words stand her on the far gravel). The surface
  check (`results.ts surfaceIssues`) then tells a step that ends short of the surface its words name
  how far on to start it.
- **Walks set off from a stand** (`steps.ts stoodStarts`, after those kept to a step): one whose
  shot's words open it standing (starts or opens with both boots together, planted or flat, opens
  boots-planted, opens halted or still, both boots on a surface at frame one, both boots on the same
  board, plank, stone or spot (round 70's C3·S6, "both boots still on the same warm brown board with
  his leading boot already tipping up at the heel", opened mid-stride, "a full stride across two
  boards"), no stride: `words.ts opensStanding`, the last of the cast its sentence names before
  them, else the shot's one) and
  whose mark walks is posed to stand, so the walk's gait sets off from its stance at the shot's
  first frame; its walk keeps its gait (round 65's C3·S3: "Rosie STARTS with both boots together on
  the last boards … no stride", blocked as a walk, the first frame a stride: "Rosie starts
  mid-stride on the deck, not on the S1 mark"). A walk its words open mid-stride keeps its pose
  (round 65's C2·S1: "Frame one: Sammy mid-stride").
- **Walks their words time** (`steps.ts timedWalks`, after those kept to a step): one whose shot's
  words time its walk or step (`checks.ts arrivalSaid`: in, within, over or during the first or
  opening second, half-second, two, three, four or N seconds, or half, third or quarter of the
  shot; by mid-shot, the shot's middle or halfway point, or N seconds; after words of a walk or a
  step in its sentence, a step, a pace, a stride, a walk, a trot, a crossing, a landing, a settling,
  a planting, an arrival; that one the sentence's subject as `stepsKept` reads it, or none of the
  cast named; the latest such inside the shot) arrives then where it would arrive later (its
  `arriveSec`, else at the shot's end), the beats at its arrival with it, no sooner than 0.9 of its
  height a second carries it there (a brisk walk, 1.5 m/s for an adult of 1.7 m) nor than 0.2 s,
  and holds there after (round 51's
  C1·S7: "Rosie lifts one boot clear of the grass and steps a short pace to frame right in the
  first second (0.48→0.52), plants with a visible settle, then holds", blocked as a 0.4 m walk over
  the whole 4 s shot, "Rosie walks the whole of S7 instead of one short pace").
- **Walks kept in a station's frame** (`stage.ts framedWalks`, after those its words time): in a
  still shot whose words stand its camera where another still shot's stands
  (`words.ts cameraMatchOf`), a walk that starts inside 0.75 of that camera's half-width and whose
  walker's chest, at the shot's last frame, stands further out ends inside it: along its own path
  and at its own pace (arriving as much sooner, the beats at its arrival with it), where the shot's
  words or notes put that one across the frame (`words.ts frameSharesOf`, its end share, "settles
  boots-planted at 0.82") while that frame holds it there, else 0.70 of the half-width out; shorter
  than 0.15 m it is left out, the walker standing where it starts. Its walker's marks in the shots
  after it that stood where it ended (within 5 cm) stand where it ends now, to the first that walks
  off from there; a warning says so. The brief is staged aside first, with its walks as blocked, to
  see where that camera stands (only when such a shot walks anyone). Else the camera is turned off
  where the other looks to hold the walker (`matchCameras`): round 51's C1·S7, "locked at the exact
  meadow-side position, height and lens of S2 and S5", Sammy's two strides past S2's frame, the
  camera turned 12° and still clipping him: "S7 does not pick up where S5 ended, on a different
  camera" (a critical, as in rounds 43, 45 and 46), "Sammy clipped by the right border at S7's end";
  restaged, S7 opens on S5's last frame and Sammy settles at 0.82.
- **Walks that end clear of the others** (`stage.ts clearedWalks`, after those kept in a station's
  frame): in a still shot not framed over a shoulder, a walk that would end with its walker in front
  of another of the cast, or behind one, in the shot's picture (`checks.ts figuresMerge`, as
  `subjects_merged` reads them: one 0.5 m or more deeper than the other with less than a quarter of
  the narrower figure's width between them, at the shot's last frame through its camera, the two on
  one level and not in one place) ends sooner, along its own path and at its own pace, where half
  the narrower figure's width still shows between them; shorter than 0.15 m it is left out, the
  walker standing where it starts. Not a walk that starts so (ending it sooner parts nothing), nor
  one whose walker hugs, reaches for or offers a hand to the other. Its walker's marks in the shots
  after it that stood where it ended stand where it ends now; a warning says so. The brief staged
  aside (as for the station's frame) shows where the camera stands, whenever a shot of two or more
  of the cast walks anyone: round 53's C1·S5, "settles boots-planted at 0.58 — short of Rosie's
  screen position — with a visible band of grass between the silhouettes in every frame", Sammy's
  walk on the near line ending in front of Rosie as the meadow station sees them, and S7 opening
  there; restaged, his walk ends 0.51 m of its 1.01 along, at 0.49 across the frame with Rosie at
  0.58, and S7 opens there.
- **Trips land** (a beat posed `stumble`, the last pose of its shot, looking at a set piece or a
  prop; or a mark posed `stumble` with no pose of its own after, a trip from its shot's first frame
  falling against what its beats turn it to: round 68's C2·S2, the brace on from C2·S1's trip
  blocked as a stumble where the walk ended, with turns and looks alone, stood 0.45 m back from the
  pine C2·S1 landed on, "Look-back brace has no trunk to brace against"): the hands it throws out (6
  frames after the beat) find the first surface ahead along its facing within 0.9 m, read from the
  chest's depth; with nothing there, what it looks at is brought straight ahead of its chest by
  moving it aside (0.6 m at most; it is not turned to it, which would put its back to the audience),
  and the actor moves along its facing, forward or back, until its chest is a body's depth from it,
  as a hug's (else, the chest meeting nothing, until the nearer hand is a hand's thickness from it),
  no further than its body stays out of every piece and its legs, as the stumble holds them and
  leant in as below, cross none where they come clear within 0.3 m of that (as freeLegs reads them:
  else freeLegs backs it off what it falls against, its chest left short; round 38's C2·S1, the
  leading boot in the pine's foot, Sammy moved 0.2 m back, "still visible air between chest/paws and
  the trunk"); legs that cross a piece all that way (a root along its path) are left to freeLegs, it
  kept at its body's bound (round 39's C2·S1: backed 0.9 m off the pine, behind Rosie, the scene's
  line turned over), what that keeps it short of leant in from its feet from the trip on (15° at
  most), on top of a lean its shot's words ask (`words.ts leanedIn`, as a hug's, 20° at most: "torso
  pitches forward until chest and BOTH paws are flat on the bark", "torso pitched ~30 degrees"; its
  feet stood back as far as that lean brings its chest forward, so its chest still meets the bark:
  round 63's C2·S1, landed chest to the pine upright, its arms out, "The trip never happens — no
  root contact, no brace"), from where the stumble is first held (the shot's start for a mark that
  stumbles from it, its stumble beat a repeat: a brace carried on from the shot before), its
  trailing thigh brought forward as far so that leg keeps its angle and its boot the ground (leant
  whole, the leg swung back with it: round 55's C2·S1 and S2, the trailing toe 7 cm up, "both legs
  hang in the air behind him, boots clear of the dirt"), and it rises as far as the lean sinks its
  soles under where they stood (leant about the point between its feet, a stride's leading boot goes
  down into the floor ahead of it: round 66's C2·S1, Sammy leant 35° with that sole 15 cm in the
  dirt, "Sammy's mark is inside the ground during the brace", a critical): a walk to the trip by a
  share growing from the shot's start to the trip (its path bent toward what it falls against), one
  standing for its whole shot (`contact.ts closeTrips`; round 22: "the trip never lands on the
  trunk", Sammy's hands thrown out beside the pine a quarter of a metre off his path; round 24: "a
  clear gap between his chest and the bark … it reads as reaching for the tree, not slamming into
  it"). Its hands brace on it (`reach.ts`): each on the first surface ahead of its shoulder, a
  little below it, a hand's thickness off, the elbows bent. Nothing within reach is a warning. A
  shot that opens on a stumble (a trip carried over its cut) braces, from its first frame, the hands
  its pose throws into what is ahead, on it (round 38's C2·S2, opening "pitched into the trunk
  exactly as C2·S1 ended" with its hands through the pine).
- **Legs stand clear of the set** (`contact.ts freeLegs`, after the sits): one whose legs (hip to
  knee to ankle to toe), or the lines between its knees and between its ankles (a root a hand wide
  between them: round 55's C2·S1 and S2, along Sammy's walk to the pine he tripped into, over his
  knees, "the root passes under Sammy's hips and both legs hang in the air behind him"), cross a
  piece's surface more than 3 cm over the floor it stands on, at the shot's first, middle or last
  frame or a beat's once in (not seated: the seat has its feet; not the deck it or a foot stands
  on), moves off it: one holding or falling against something (a hug, a
  trip) swung round it, still facing it (10° to 60° either way), a walk to it bending over its last
  half second before its legs first cross; else, or when no swing clears them (its legs in what it
  holds itself: it stands too close), moved along the floor (0.1 to 0.5 m, 16 directions). Of the
  moves that clear its legs and keep its body out of every piece, the one whose knees, ankles and
  toes the shot's camera sees most, then the least, then to the audience's side (round 25: Sammy
  hugging the pine on its root's ridge, "his boots are buried in the root"; swung the other way, the
  root hid them). One that carries on into the next shot from the same mark keeps its move. One who
  walks holding nothing is moved along the floor with those who walk with it (the same walk, from
  near its mark, as `freeMarks` reads them: two abreast), on their feet and holding nothing, by the
  move that clears them all, their hidden points counted too, so their walk keeps them as far apart
  as blocked; alone when none does (round 64's C2·S7: Rosie and Sammy walking abreast 0.6 m apart
  from the trail pine's root, each moved off it alone, 0.4 m and 0.15 m two ways, 1 m apart: "The
  payoff is not side by side — Sammy still leads by 2.6 body-widths"). None that clears is a
  warning.
- **Hands hold on** (`reach.ts`, after the hugs close): a `hug` wraps both hands round what it
  holds, each 105° round from the front, else as far round as both arms reach (in 15° steps, 45° at
  least: a trunk wider than a child's arms take is held round its front, elbows bent, not arms held
  straight out at it), a little above the chest (the arms near level, the elbows
  out), a hand's thickness off the trunk (its width measured at the chest by rays beside it) or off
  the chest of the cast member it hugs; an `offer_hand` toward a cast member in front of it within
  1.3 m is taken by that member's nearer hand while it reaches (`reach`, `offer_hand`) and as it
  rises holding on after (a `stand` or `idle` right after its reach: one helped up stands, the hands
  held; they parted on the rise), the one offering it holding on as it rises too (a `stand` or
  `idle` right after its offer: round 42's C2·S6, Rosie and Sammy blocked to stand at once, "both
  stand with arms at their sides — the joined paws are gone"), or all along when it never does in
  the shot, poses held one after another being one hold (a reach, then a reach again with a
  turn); risen, either lets go (6 frames before) at its first beat after the rise that turns it (a
  heading, or to another) or looks away (at nothing, or at another): round 55's C2·S6, both blocked
  to stand facing up the trail a second before the end, held on, "both figures are still square to
  each other … with paws still between them". The one offering reaches first for the point halfway
  between their chests (as high as halfway between their hands), then each in turn for where
  the other's hand got, so the hands meet wherever both arms reach (a child's is shorter), both
  elbows bent, in the air between them (round 66's C2·S5: met halfway between the hands, 18 cm in
  front of his chest with her arm near straight, "The clasp lands at lap height with a straight
  arm"), no lower than the chest of a taker who sits, kneels or crouches (its stance, under a reach:
  round 33's C2·S5, "open palm-up paw at his seated CHEST height", met halfway to his paw on his
  knee, "the joined paws sit at Sammy's knee/thigh level"), and solved again every 4 frames when
  either of them moves more than 5 cm in the contact or its pose
  moves the hand that far (one helped up rises and steps, the hands held). A reach within 6 frames
  of its shot's first frame holds from that frame, solved again as it blends in, so hands held over
  a cut stay held (round 31's C2·S6: Sammy's reach at 0.1 s, the hands joined at C2·S5's end 16 cm
  apart at C2·S6's first frame, "the clasp is also not joined at the first frame"). The
  arm the taker's pose holds out (a `reach`, an `offer_hand`) that does not take the hand, since it
  takes it with its nearer one, hangs at its side as it stands. An `offer_hand` in a shot whose
  words keep it clear of whom it is offered to is taken by nobody (`words.ts offerKeptClear`: the
  hand, palm or paw a head-, hand- or body-width clear of them or of clear space from them, within
  60 characters of its sentence: round 70's C3·S8, "her open palm offered low at hip height toward
  him, a head-width clear of his silhouette", taken, "two outstretched arms and a hand-hold"; "the
  silhouettes never touch", hands that never meet, an offer not yet taken; round 64's C3·S7, "the
  open palm held a full head-width clear of his silhouette. The silhouettes never touch or
  overlap", taken all along, Sammy's arm held out to it from the deck: "Offered palm meets Sammy's
  hand — silhouettes touch"), nor is a `reach` there taken by one. A `reach` nobody in the shot
  offers a hand to, or an `offer_hand` nobody takes (its words not keeping it close in), is held out
  toward what its head looks at once the pose is in: swung round the shoulder at the height and
  reach the pose holds the hand, as far as 70° out to its own side or 20° across the body (round
  55's C3·S6: Rosie's open paw "outward toward off-screen LEFT" to Sammy, posed straight ahead of
  her, at the lens, "the offered paw does not read as an offer"). In a shot whose words raise an
  arm an angle above the shoulder line (`words.ts armRiseOf`: "about 30 degrees ABOVE the shoulder
  line"; one they hold under, "no more than 20 degrees above the shoulder line", 5° under it), such
  a reach or offer, and a `point` or `point_up`, holds its hand that far above the shoulder at the
  reach its pose holds it, with or without a look to swing it to (round 56's C1·S4: Sammy's reach
  for "one shallow rising diagonal no more than 20 degrees above the shoulder line" held flat and
  a little down, "the point aims downward"). Each arm is solved by forward
  kinematics (the upper arm's three angles and the elbow's, from the pose's own) and keyed over the
  frames the contact lasts, to the next pose's blend, else the shot's end; a hand more than 8 cm
  short is a warning. One on its feet holding a hand out (an `offer_hand` or a `reach`, its pose or
  a beat's) whom its shot's words lean in by name (`words.ts leanedInBy`: the last of the cast named
  before the lean's words in their sentence, "Rosie leans in close with bent elbow") leans in so
  from its feet first, as a hug leans (`contact.ts leanReaches`, at most 20°), its hand reached from
  there (round 29's C2·S5: staged bolt upright, "a long straight-armed reach"). One standing who
  holds a hand out (`offer_hand`, its mark's or a beat's) to one seated or lowered in front of it
  (within 60° of its facing, chests within 1.3 m) steps in toward that one first, for the shot
  (`contact.ts stepToSeated`, after the seats are found): until their chests are 40 % of their
  mean height apart, its chest no nearer than that to where the seated one stands up (over its
  seated feet), its toes a hand's breadth from that one's feet, its body in no piece. The seat a
  sitter is moved to takes it further off than its blocking had it (round 37's C2·S5 and S6:
  Sammy seated on the pine's root 0.55 m behind his mark and Rosie left on hers, "Hand-up played as
  two straight arms across a wide gap"; stepped in, her chest is 0.59 m from his, 0.89 before, and
  0.45 m when he stands). Its keys either side of the shot's edges are kept, so a shot it carries
  on into without a key of its own steps by its own measure. One that rises from a seat ends its
  shot no nearer another of its cast than that, chest to chest (`contact.ts keepRisenApart`): it
  stands up so much further back as it rises, as far as its body stays in no piece, and the other,
  standing still in the shot, steps back the rest as it rises (round 41's blocking restaged, C2·S6:
  Sammy seated on the root from C2·S5 stood up over his feet as they lay later in the shot than
  Rosie's step in measured them, 0.23 m from her, their bodies merged). In a shot whose words keep
  a hand close in (an elbow pinned or tucked, an upper arm against the ribs or side, a hand within a
  hand-width of the ribs, only the forearm raised: `words.ts forearmPinned`), a `talk` and an
  `offer_hand` nobody takes hold the right arm so, posed (not reached for: a hand reached for
  beside the ribs came with the elbow out sideways): the upper arm at the side, 10° forward and
  out, the elbow bent 115°, the forearm up to the chest, the palm turned up (rounds 37 to 40's
  C1·S6, Rosie's "slow down", "elbow pinned … ONLY the forearm rotating up", posed to talk, "it
  reads as an offering/reaching gesture"). A tree to hug, lean on or sit against is best the
  `tall_pine` model: a pine's crown starts at 15 % of its height and hides a hug, a tall pine's
  trunk is bare to 42 % of it.
- **Out of what they stand in**: a host's mark whose body is in a piece at its shot's first frame
  (`stands_inside`: a gravel bank, a root, a rock; a sitter's seat is not what it is in) moves, for
  the whole shot, to the nearest spot round it where it is not (rings of 0.2 to 1.2 m in eight
  directions), half a body's width clear of the piece (`contact.ts freeMarks`); none within reach is
  a warning. Those who walk with it (the same walk, to within 0.3 m each way, from within 1.5 m of
  its mark: two abreast) move with it, by the nearest move that frees them all, so their walk keeps
  them as far apart as blocked; it moves alone when none does (round 64's C2·S7: Rosie and Sammy
  walking abreast 0.6 m apart, Rosie marked in the trail pine moved out of it alone, 1 m apart, "The
  payoff is not side by side — Sammy still leads by 2.6 body-widths").
- **Checked** as a whole and against the brief: an unknown shot or cast id, a mark for a member the
  shot neither casts nor lays out, a coordinate out of range, an unknown pose or half a walk's
  target are refused (`INVALID_PARAMS`, naming the first five problems:
  `invalid blocking: shots.sht_1.chr_9: no cast member 'chr_9'`), and so are more than 16 opening
  marks, 200 shots or 16 marks in a shot (the brief's limits), a beat at or past its shot's end,
  aimed at nobody the brief casts and no set piece (or at its own member), giving nothing, or
  turning a member that walks in its shot, and set pieces that share an id or take a cast member's,
  or name a model the store has not (or an animal's). Unknown fields are left out, and an opening
  mark of a member in no shot too (that member is not staged).
- **Only a staging** takes a blocking: a project staged from the scene already (an update) refuses
  one ("stage the blocking in a new project"). The report adds
  `blocking: {actors, shots, marks, walks, beats, pieces}`, what it gave the staging. Its warnings
  and the checks' issues (`walks_on_water`, `stands_inside`, `subject_blocked`,
  `subject_out_of_frame`, `line_crossed`, `plan_mismatch` …) come back as with any staging, and
  `desk_shot_results` tells where everyone stands through each camera and who walks where.

Underneath, the import gets a SceneBlocking in state `ready`: the opening marks as its actors (the
brief's heights and colours win over theirs), each shot's marks without a camera (`camera: null`,
which the import solves), and the desk poses its JSON cannot carry (each mark carries the nearest of
SceneBlocking's ten) through a hook of its own. Without a blocking a brief stages exactly as it did
(the golden fingerprints of `desk-brief-golden.test.ts`).

### Library units

A brief may pin library units ([embedding.md](embedding.md#library-units)): the set (`set.unit`, a
set unit), a cast member (a figure) and an element of kind `prop` or `other` (a prop); a pin on a
location is ignored, with a warning (the place's set is `set.unit`).
`stageBrief(doc, brief, {units})` and `updateFromBrief(doc, brief, {units})` take the units the desk
holds for the pins: `unitSourceOf(files, problems)` reads the header of each file the host sent
(their SHA-256 checked by the caller) at once and decodes a body only to place it. Without `units`
every pin is staged from the words. Per slot:

- **The set** is put in before the cast as the scene's place: an instance with key `set` whose root
  (an empty at the origin) carries `desk_role` `set`, the scene, its ground's name and its planning
  facts. No ground, wall, landmark or water of the words is built; the set is lit (the sun or sky of
  the time of day) and the desk takes its stage (its width and depth, 2–200 m) and interior. A mark
  of the words within 0.3 m of one of its pieces (its landmarks but the ground and the lights) moves
  to the nearest free spot on rings 0.3 m apart (out to 3 m, starting toward the audience, inside
  the stage), and a standing prop's spot keeps clear of them too: when the set is first placed only
  (a later version or another set moves nobody).
- **A figure** is its cast member's actor (key `cast:<castId>`): its kind, height and colour are the
  figure's (a kind or height in the brief that differs is no change, with a warning), on the desk's
  rig for its kind, so it stands, walks, poses and holds as a mannequin of that kind would. While
  the figure is not placed, its member stands in as a mannequin of the brief's `kind` at the brief's
  `heightM` taken as the desk height, not converted (the host sends the figure's own height: an
  animal's withers), so that the figure fits the stand-in when its file comes.
- **A prop** is its element's prop (key `el:<elementId>`) at the spot the words give it, its base on
  the ground, at the unit's own size; it is held, hidden and flown as the words' prop would be.

A pin whose unit is not held, or cannot be used, is staged from the words, with a warning, and the
record says why: `pending` (not sent, not the pinned file, the budget spent, a failed read) is tried
again at the next open, `refused` (unreadable, too new, too large, of another kind, a figure the
desk does not build or whose bones are not its kind's, a set whose ground is off height 0, a unit
that can never fit a staging) only when the brief pins another version ([when a unit is not
used](embedding.md#when-a-unit-is-not-used)). The units one staging takes are counted in slot order
(the set, the cast, the elements): 48 MiB of files and 160 MiB unpacked (a version pinned in several
slots is one file and one decoded body, and the scene's copy of it in each slot that places it, with
byte arrays the file shares counted at every reference); a slot past that waits, `pending`
`unavailable`, for the next open. The report's `units` has a row per pin: its slot (`set`,
`cast:<castId>`, `el:<elementId>`), `ref`, `version`, the object (the set's root, the actor, the
prop) and `staged` `unit` (the slot holds that version) or `words` with `why` (a reason above, or
`local`). The record keeps each pin with what was staged for it; a brief without pins records
nothing more, so it stages, records and reports exactly as before.

`pinsWanted(doc, brief)` lists the pins whose slot an update would place, update or replace if the
unit were held (not those the scene holds, made local, or refused at that version): the files a desk
keeps for a later Update shots. `pinsRefused(doc, brief, units)` lists, with why, the pins whose
unit the desk holds but cannot use and that the record does not refuse yet (an Update shots records
them `refused`). `adoptPublished(doc, brief, {slot, link, pin, linked, header})` makes the scene's
published objects an instance of the version the host saved (no id changes; the caller chooses the
transaction's origin); only when `linked` does the slot's record take the pin (`staged` `unit`, and
for a set the record's set is the unit's), so that the next brief, which pins it, is no change.
`stateUnitRows(doc)` is the desk state's `units`. An exported blocking
(`desk.export_rideo_blocking`) writes no landmark of a library set's pieces (a warning says how
many), also once the set is made local (its pieces stay the set's while the record says the slot
holds the unit), and takes a linked set's ground name from its root, so importing it again keeps
the set and adds no copies.

### Updating from a later brief

`updateFromBrief(doc, brief)` (`desk.update_from_brief`; `desk_stage_brief` on a project staged from
the same scene) brings a staging up to a later brief of the same scene, as one undo step. It acts on
how the brief differs from the one staged before (the record), not on how the desk differs from the
brief, so what was done by hand stays: a shot the brief did not change keeps its camera and its
actors' marks, poses and keys, whatever was done to them in the desk, and its length when it was
made shorter or longer there (with a warning); one removed in the desk stays removed until the
brief changes its length, cast or camera plan. Time is edited as an editor's ripple edit does, in
frames no other shot covers, so the shots after an edit keep their staging, only earlier or later,
and no other shot's keys are cut:

- a shot the brief no longer has goes, with its camera (unless another shot uses it) and those of
  its frames no other shot covers;
- a shot whose frame count the brief changed (its duration, or the frame rate) grows at its end over
  free frames and the shots that overlap its end, or shrinks by its own frames only, its camera's
  move fitted to its new length;
- a new shot comes after the brief's shot before it (first when it leads: the scene's and the rigid
  body world's frame ranges then start with it), in time and in the cut (in the shot list right
  after that shot, or right before the brief's shot after it when it leads), its camera solved and
  fitted to its plan, the cast not in it hidden; the scene's frame range grows to hold a shot the
  update puts or lengthens past its end (a range shortened in the desk stays so for the shots it
  left out); a rider that a shot it stages, or whose words or cast change, puts on a mount is
  not seated by an update: it stands beside the mount, with a warning (`desk.actor_mount` seats it,
  and staging the brief in a new project mounts it as staging does);
- a recast shot shows its new cast and hides the rest, and is solved again, as is a shot whose
  camera plan changed (framing, movement, lens, move, layout, continuity) and every shot when the
  size changed;
- a camera set by hand in the desk is never solved again: the update keeps it, and its keys change
  only as a ripple changes every curve's keys (below), as a new length of its shot fits its move
  (above) and, for one hung straight from a piece the update builds anew or takes out, as the keys
  of what the person put on such a piece change (below); camera data it shares with another shot's
  camera changes as the update solves that camera or fits its move (the lens, keyed or as a plain
  value, the focus distance's keys and the depth of field; the update solves that camera only while
  the shared data is as staged, as an edit of its settings or keys makes that camera count as set
  by hand too, though not a driver put on it, which what the desk records of a camera leaves out;
  the data's other settings, its sensor among them, stay as they are); it warns when its shot's
  cast, camera plan or frame size changes or a library set changes the scene's set (a set placed,
  replaced or taken out, or a version that changes a part or a driver of it: not one with the same
  content, or whose changes all fall on parts and drivers edited or deleted in the desk or on
  drivers of parts deleted there, nor a set that does not go in), and, for one hung from or under
  another object, when what it hangs from was built anew or staged again or no longer moves in the
  shot as it did:
  `Shot 1: its camera was set by hand in the desk and is kept; what it hangs from, 'Red kite' (built anew as 'Red balloon'), no longer moves as it did, so check its framing (solve it again with desk.shot_solve)`;
- a shot's camera the person only hung from, or under, another object (its keys and its lens's, its
  settings, constraints and what hangs below it as staging left them: a hang only sets its parent
  and where it stands) keeps its hang unless the update solves it. The update solves it when what it
  hangs from, or what is above that, is a piece the update built anew or staged again that now moves
  in the shot, and otherwise than it did, and what the desk recorded of it tells that it was only
  hung (a record an older desk made cannot tell, nor can a missing one: such a camera is kept as one
  set by hand, above, for each shot of it the update does not solve; and an update records one still
  as staged anew, so that a later update can tell): left there it would ride a motion no one framed.
  It is solved so also when its shot's cast, camera plan or frame size changes or a library set
  changes the scene's set (above), and then the warning that it is kept as set by hand
  (above) does not name it: the one below, that the update took it off and solved it again, does.
  When it is not solved, such a change makes it count as set by hand (kept, with the warning above).
  A camera the update solves (that one, or a hung one still as staged in a shot it solves, as a
  rideo re-import leaves a camera it placed in its parent's space) stays on what it hangs from while
  that stands still through the shot, scaled evenly, not mirrored and shown (the solve keys it in
  that space); off one that moves in the shot, is scaled unevenly, skewed or mirrored, or is hidden
  by its scale there, it is taken off, at scale 1, where it stands at the shot's first frame, and
  solved again, and a warning names what the person hung it from and why:
  `Shot 1: its camera hung from 'Red kite' (built anew as 'Red balloon'), which moves during the shot; the update took it off 'Red balloon' and solved it again`.
  One taken off that other shots use too (the brief's or the desk's own) is solved again for each
  of them, as their keys on it were in the space of what it hung from as well: none of them keeps
  the warning that it is kept as set by hand, and the one warning names them all
  (`…; the update took it off 'Red balloon' and solved it again, also for Shot 2, which uses the same camera`).
  A camera the update does not solve stays on what it hangs from, or on the piece built in its place
  where it was in the world at rest (as what the person put on a piece built anew, below). Solved
  or not, the camera, or the object of the person's it hangs under, is also named as no longer
  following the animation of what went when what takes the piece's place does not move alike (the
  rule for what the person put on a piece built anew, below), as when another holder now flies the
  prop it hung from (`Red balloon: 'Shot 1' no longer follows the animation of 'Red kite'`);
- cast members the brief drops go; new ones stand on a free spot of the front row, shown in their
  shots; one the brief renames is renamed, also one whose name was made unique (`Guard.001` beside
  another `Guard`: the record keeps the name the desk gave each actor), while one the desk renamed
  keeps the desk's name, with a warning; one whose kind or height the brief changes stays the actor
  staged, with a warning;
- props whose element went go and new ones are placed; a held prop whose holder or holder's shots
  changed, or one the desk still has whose holder the update stages anew (an actor removed in the
  desk, staged again for a shot the brief recasts or the update stages again), is held (or flown)
  again; the set is built again when its plan changed;
- what the person put on a piece the update builds anew or takes out (objects of their own below a
  prop the words describe anew or drop, a landmark, the ground, a wall or the sun lamp, a cast
  member or a shot's camera that goes, a kite's string flown again) stays, in the same undo step:
  hung from the piece built in its place, or from the set's ground when nothing takes its place,
  where it was in the world at rest (from a bone's tail for one hung from a bone), and the warnings
  name it (`'pond' goes; 'Duck' stays where it is, on the words' ground`); nothing is named for a
  piece built again as it was. A kite's own string or tail among what stays (also on an actor or a
  library set that takes a new look, or on another flight's string that goes) is named once the
  props are staged, and only when it is still there: the update takes out the string and tail of a
  flight it flies again, and names none of those as kept. Its keyed motion is kept where
  the change of parent is a move and a scale along the parent's axes, and otherwise a warning says
  that it now follows the new parent.
  One that followed the animation of what went (its keys, drivers, constraints, physics or the
  bones it hung from: an actor's walk, a camera's move, a kite's flight) keeps its place at rest
  and is named as no longer following it (`'Hat' no longer follows the animation of 'Pip'`),
  unless what takes the piece's place moves alike: a prop built anew is held or flown again as the
  old one was, by the same holder, an actor a rideo re-import builds anew walks its marks again, and
  what hung from a bone of the old actor or look hangs from the same bone of the new one. So what
  followed a prop described anew that no one holds any more, that another holds, or that its holder
  carries where the old one flew is named, as is what followed one the person keyed by hand, whose
  keys go with it (`'Ribbon' no longer follows the animation of 'Red kite'`). One turned on a piece
  scaled unevenly was skewed by it, which no channels keep on another parent: it keeps its origin,
  and a warning says it changes shape;
- notes the desk did not edit follow the brief's words, and the desk's own shot names (`Shot 3`)
  follow the brief's order;
- library pins act per slot ([library units](#library-units)): a set unit placed takes the place of
  the words' set (its ground, walls and landmarks go), a new version of the same item updates the
  instance (its root and the parts not edited in the desk keep their ids), another item replaces it,
  and no pin brings the words' set back; what the person put on the set that goes stays, on the set
  that takes its place, and the warnings name it; when the slot changes the scene's set (a version
  with the same content, or whose changes all fall on parts and drivers edited or deleted in the
  desk, which stay as the desk has them, or on drivers of parts deleted there, which drove nothing
  and go unnamed when the version drops them, is no set change for the cameras), the cameras
  still as staged are then solved again (one set by hand is kept, with a warning). Every version
  that goes in lights the set again, also one that changes none of it: the sky's sun is set again,
  or the 'Set Sun' lamp built anew, which undoes light edits made in the desk. A figure restyles its
  member's actor in place (the same armature, keys, holds and shots) when its kind and height
  (within 5 mm) are the actor's; another
  kind or height is refused and the actor kept (stage the brief in a new project to rebuild it), and
  no pin brings back the mannequin of the actor's kind and height. A prop unit replaces the
  element's prop or updates it to a new version (its root id stays), and no pin brings the words'
  prop back. A unit not held changes nothing (the words, or the version placed, stay), a slot made
  local stays local, and a refused pin is not tried again. A unit the scene is in the way of does
  not go in and leaves its slot as it was, the rest of the update applied: a set's slot keeps the
  scene's set, which the record keeps too, also through later updates that do not act on the set,
  so a later brief is told from the set the scene has (its report row names the set's root only
  while a set instance stands there or the set was made local); a prop's slot keeps the prop the
  desk has (its keys, its hold or flight and its string, and a camera on it) when nothing else
  stages the prop again (its element or holder changed in the brief, a flight over shots staged
  again, a holder the update stages anew), and otherwise, or when the desk removed the prop, stages
  it as without the unit (the version placed before, or the words' prop), as the warning says.

A ripple moves everything keyed after the edit: F-curve keys (where frames are cut or inserted, a
curve keeps the values it had on both sides of the edit, so an actor a later shot hides stays shown
in the shot before it), F-curve modifier ranges (one wholly inside cut frames goes, as does a shot),
the shots, the scene's and the rigid body world's frame ranges, rigid body start frames, tether
flights, the frames actors spend in water and those bodies float from; a driver that reads `frame`
is left as it is, with a warning. An update keeps the cut order (the shot list's) of the shots the
desk keeps, also an order the person gave them in the desk (`desk.shot_move`), and warns when the
brief now orders them otherwise than it did and the desk does not: stage the brief in a new project
to follow a new order. It refuses a project not staged from a brief, or staged from another scene.

### SceneBlocking v1

Underneath, `stageBrief` stages through the import of SceneBlocking v1, the JSON blocking document
of rideo's former 3D desk: the set, each cast member's mark per shot (metres, y up, z toward the
audience: see [Coordinates](#coordinates)), walk targets, cameras, props and landmarks. The desk
keeps it as an interchange format for agents that hold such documents: `desk.import_rideo_blocking`
stages one (marks and walks, riders on their mounts, props in hands, kites and balloons on strings,
blocked cameras kept as they are, the others solved: a shot's `camera` may be null, marks without a
blocked camera), and `desk.export_rideo_blocking` writes the scene back as one (every shot with its
camera: a shot without one is left out of its shots). Their ids follow the brief's pattern (letters,
digits and `_ . : -`, up to 100 characters) and their lists the brief's limits (16 cast members, 64
props and landmarks). A brief never needs them.

## The agreement principle

When a shot's description, its blocking line and its camera view disagree, the frames a video model
makes follow none of them (rideo's failure analysis of its own takes found so). So everything the
desk hands a host agrees with what the host tells its model:

1. Each shot's planned layout (who is left, centre or right, facing which way) is respected:
   cameras are fitted to it, and `plan_mismatch` (`planAgrees: false` in the results) says when no
   camera can be.
2. A shot's results come from the same staging as its clips: the blocking line and the moves a host
   prompts describe what the reference shows.
3. The camera move in the results (`camera.move`) is the one the clips show, so the move a host
   prompts is the move of the reference.
4. Nothing reaches a host's model unasked: a host gets `camera` references (the depth pass) unless
   it asks for `motion` or `pose` ones, the most conservative choice while their effect is not
   measured (see the [limits](#limits-and-known-gaps)).

## In the editor

**Director workspace** (the workspace tabs at the top): the right column holds the Director panel
with three tabs, and the bottom area opens on the Sequence tab.

- **Shots**: the shot list in cut order (name, length, framing, camera, frames, issue count) with
  Add from view, duplicate, delete (the camera made for the shot goes too), up, down, look through,
  Solve, Solve all and Check; Check lists the issues, and clicking one selects its shot and
  objects. Below it the shot inspector edits every field (one undo step each) and shows the
  blocking line of the last check.
- **Actor**: the selected actor's kind, colour and height; Pose (at the current frame), Walk or Run
  to the 3D cursor (animals Walk, Trot, Gallop), Look at, Face 3D cursor; with no actor selected,
  an Add button per built kind (also in Add › Actor).
- **Assets**: the Asset Browser, also a bottom tab of its own: search, a provider select with each
  provider's state, category chips, lazily loaded thumbnails, licence badges, Add, and drag and
  drop onto the viewport (onto what is under the mouse, else the ground at z = 0, else the 3D
  cursor). External models are downloaded through the server and inserted in the browser with
  `store.insert_files`, so Ctrl+Z undoes them.
- **Sequence** (bottom tab): one block per shot, proportional to its length, with timecode and a
  playhead; click or drag to scrub, ←/→ and Shift+←/→ step, Home/End jump, Space plays the cut
  through the shot cameras.
- **View › Follow Shots** makes the viewport's camera view, F12 and Render Animation look through
  the camera of the shot at the current frame (`view3d.toggle_follow_shots`); **View › Camera
  Guides** draws the rule-of-thirds lines and a 93 % action-safe frame
  (`view3d.toggle_camera_guides`). Both also sit in the viewport header in camera view and in the
  Director workspace.
- On a phone (760 px wide or less) a Shots bottom tab hosts the Director panel.

**Render › Export Video…** (Ctrl+Shift+F12) opens the Export Video window: the shots (all, a
selection, or a frame range), the size (the scene's output size, 1280 × 720, 1920 × 1080,
854 × 480, 720 × 1280, 1080 × 1080 or custom), quality, look, passes, codec and outputs, an
estimate of the frames and length, then progress (frame N of T, frames/s, time left, the current
shot) with Cancel, download links (and Download all as one ZIP), a preview and the recent server
exports. It exports on this device (render workers and WebCodecs, no server needed); where the
server has ffmpeg (`features.videoExport` in `/api/config`) and holds the project, Export On
offers it too. A browser that cannot export (no secure page, no WebCodecs H.264 encoder) is told
why. See [video-export.md](video-export.md).

**Embedded in a host** (`desk.html`): the same Director workspace, focused, in another web
application's frame. The host's brief is staged in the browser (in a worker), the person directs
it, **Update shots** brings the staging up to a later brief as one undo step, and **Send to …**
renders every shot's reference clips in the browser and hands them to the host, which also keeps
the scene's state; Done and Close end the session. What the staging and each Update shots warn of
(the person's objects kept where a piece was built anew, for one) the desk's notice counts and
lists for the person. Opened on its own, the page offers a sample scene. See
[embedding.md](embedding.md). A host that keeps a library of 3D pieces adds the
[Library tab](#the-library-tab).

### The Library tab

After an open whose host turned [library units](embedding.md#library-units) on (`options.units`),
the embedded desk has a **Library** bottom tab; on a phone it opens the bottom area as the Shots
tab does. A host from before library units, or an open without them, gets the desk as before: no
tab, nothing saved, no units in its states. Under **From the library** the tab lists one row per
library unit the scene holds or its brief pins, in slot order (the set, the cast, the elements,
then instances of no slot): the unit's name (else the slot's), its kind (set, figure or prop), the
version, and its status in words:

| The row says                                                       | When                                                                                                  |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| up to date                                                         | The slot holds an instance of the version its pin names                                               |
| 3 parts edited here                                                | It does, with three of its parts (or drivers it gave parts still there) edited or deleted in the desk |
| v3 is here: Update shots places it                                 | The brief pins a version the slot does not hold, and the host sent its file                           |
| the brief pins v3: Update shots brings it in                       | The same over the version the slot holds: Update shots updates or replaces it                         |
| waiting: its file was not sent; staged from the words              | The pin waits (`pending`, with its reason): tried again at the next open                              |
| the brief pins v3: waiting for its file; v2 stays                  | The same over the version the slot holds, which stays                                                 |
| refused: it was made by a newer desk; staged from the words        | The pin cannot be used (`refused`, with its reason) until the brief pins another version              |
| the brief pins v3: refused (it was made by a newer desk); v2 stays | The same over the version the slot holds, which stays                                                 |
| made local: it stays as it is                                      | The slot was made local                                                                               |

A pinned version whose file the host sent but the staging cannot use (a newer desk's, one that does
not read, a figure that does not fit the actor) shows refused, with why, as soon as the scene opens,
not as one Update shots brings in; the Update shots the banner offers then records it so.

**Linked instances.** A unit that staging or Update shots places, or that the host links after a
save, is an _instance_ of the library's `ref@version`: its objects are the scene's own, which the
person moves, poses, re-colours or deletes as any others, and each remembers what the version made
it, so the row counts the parts edited or deleted here and an update knows what to keep. The
host's state says per slot which version the scene holds and how (`state.units`).

**Make local** (on a row with an instance; not in a read-only open) keeps the instance's objects as
plain objects of the scene, no longer linked to the library, as one undo step (Ctrl+Z links them
again). The slot stays local: no later brief, version or Update shots places a unit there again,
and the host's state says so (`staged` `unit` with `local` true, and the `ref@version` it was made
local from), so the host need not send that slot's file again.

**What an update keeps and replaces.** Nothing moves until the person runs **Update shots** (one
undo step). For a new version of the item a slot holds, the instance is updated in place:

- a part left as the version made it takes the new version's shape and look and keeps its id, so
  shots, holds, constraints and keys still find it; what the scene owns stays (names, the
  collection and physics of every part, the instance's placement, constraints, hiding and pose);
- a part edited in the desk keeps the edit (with a warning when the new version changed it too),
  and a part deleted in the desk stays deleted;
- a part only the new version has is added; one it drops goes when it was left as it was and
  nothing that stays uses it (keys, drivers, shots, the scene's camera, a camera's focus, another
  object or a part the update keeps), else it stays with what it uses;
- the drivers the unit gave follow the same rules: one left as it was takes the new version or goes
  with it, one edited in the desk is kept (with a warning when the new version changed it too), one
  deleted in the desk stays deleted; one the new version drops together with a part the scene keeps
  stays on that part, the scene's own from then on, and so does what it reads;
- a new version with the same content changes no part, only the version the instance names.

Another item pinned to the slot replaces the instance: its objects, edits and all, give way to the
new unit's, at the set's place or the prop's spot. So does a prop's new version whose root is
another type of object than the instance's (an empty in one version, a mesh in the next), which no
update turns into the other: a warning says so (naming the scene's object when the scene changed the
instance's root). What the person put on a set or a prop that another item or such a version
replaces (objects of their own below its root or its parts) stays, hung from the new root where it
is in the world, and the warnings name it; one that the new root's uneven scale would change there
stays where it was, no longer on the set or the prop, and a warning says so. An animated one keeps
its keyed motion: where the new root is the old parent moved and scaled along its axes, its keys are
rewritten in the same step so that it moves as it did, and otherwise a warning says that its keyed
motion now follows the new root (a keyed turn under a root scaled unevenly, keys under a value
modifier, a driven channel). One that followed the animation of a part that goes (a kite's tail
fluttering, a part keyed or driven) keeps its place at rest and is named as no longer following it;
the root's own motion it keeps where the staging moves the new root as it moved the old one (a prop
held or flown again). A figure, a new version or another item, restyles its member's actor
in place (the same armature, keys, holds and shots) when its kind and height are the actor's, and is
refused otherwise. A brief that drops the pin brings back the words' set, the mannequin or the
words' prop, and what the person put on the library set or prop stays the same way, on the words'
ground or the words' prop; so does what they put on the words' set when a library set first takes
its place. A new look in place of an old one (a figure or a library prop where the words built the
mannequin or the prop, the mannequin again where a figure was) takes away only the old look: what
the person put on the actor or the prop in the desk stays where it is, and the update's warnings
name it; what they put on a part of the old look (a hat on the mannequin's head) hangs from the bone
that part hung from where it was at rest, so it follows the head as before, or from the root, named
as no longer following it, when the new rig has no such bone. A slot made local takes none of it;
[Updating from a later brief](#updating-from-a-later-brief) says the rest.

#### Save to library

**Save to library…** in the tab opens a dialog over the desk. It is off, with the reason shown,
when the host takes no units saved from this open (`publish` false), while a save or Update shots
runs, and when nothing in the scene can be saved. The dialog has:

- **What**: the set, each actor by its cast member's name, each prop; first the selected actor or
  prop, else the set.
- **Name** (1–120 characters; the instance's, the place's, the cast member's or the prop's name to
  start with) and **Description** (at most 2000).
- **Save as a new version of Harbor v3**, ticked, when the target is an instance of a library unit
  (also right after a save the host linked: chosen again, its target is an instance of what was
  saved). A new version is saved under its item's name, which the host keeps: Name shows it and
  cannot be changed, and Description is the new version's note. Unticked, it is a new item under
  the name typed, and the scene keeps the version it holds. For a target that is no instance it is
  a new item, which the host links (and the scene adopts) when the slot pins nothing.
- The unit as it would be saved, made in the staging worker without changing the scene: its
  thumbnail, its objects, triangles, size and dimensions (a figure's kind and height), and its
  warnings; a unit that cannot be made says why, and Save stays off.

Save sends it to the host (`unit-publish`); the dialog shows the progress (making the unit,
waiting for the host with the seconds counted, linking the scene), then what came of it:

- "Saved 'Harbor' v3 to rideo; linked to the scene's place" (or to the actor or prop it came
  from): the host linked it, and the scene adopts it at once (not an undo step, and Ctrl+Z does not
  go back past it): the slot's pieces are an instance of that version, the tab shows it up to date,
  and the next state pins it;
- "Saved 'Harbor' v1 to rideo; not linked: …", with the host's reason: saved in the library, and
  the scene stays as it is. From a read-only open, which may save too, the host saves it but does
  not link it and says why: "Saved 'Harbor' v1 to rideo; not linked: the scene is read-only" from
  rideo. "not linked here" shows only when a host links it all the same: the scene stays as it is;
- "Not saved: …", with the host's reason whatever code it answers with (refused, a conflict with a
  newer version, too large, unavailable …), or the desk's (a name or a unit it cannot send);
- "Not known whether rideo saved 'Harbor': it did not answer in time. Look in its library before
  saving again." when the host did not answer in time (or the desk closed first, or the answer was
  not valid), and only then: the host may have saved it, and linked it, all the same. An answer that
  comes later is not applied; a link the host made comes with its next brief, and Update shots then
  makes the scene's own pieces (or actor, or prop) the instance of that version, with no copy of
  them beside them (where they are gone, it puts the unit in).

Closing the dialog while the host saves lets the save go on: the tab says how far it is and how it
ended. One save runs at a time, and Update shots is off while one links the scene; a link the host
answers while Update shots runs is made once the update has ended. The dialog is modal: it takes
the keyboard focus, Tab goes round its own controls, Space and Enter press its buttons, and no key
of the editor (Ctrl+Z, Space, the arrows) acts on the scene behind it; Escape closes it, but not the
Escape that ends an IME composition in the Name or Description. Closed, it gives the focus back to
Save to library….

## Over MCP

Agents reach every desk operator with `run_operator` / `batch`
(`list_operators {category: "Director"}` lists them with their JSON schemas; the groups Actors and
Model Store narrow it), and the server adds tools for what runs in the background, talks to other
servers or takes a host's brief: `export_video`, `export_status`, `cancel_export`, `list_exports`,
`store_search`, `store_add`, `desk_stage_brief` and `desk_shot_results`, and the embedded desk's
state: `desk_state_export` and `desk_state_import`. `render_image` and
`render_animation` take `camera: 'shots'` to look through the shot cameras.

| Operator                     | Parameters (defaults)                                                                                                                                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `desk.set_build`             | `width` (12), `depth` (10), `ground` ('grass'), `interior` (false), `sun_azimuth_deg` (135), `sun_elevation_deg` (40), `sky` (true)                                                                                        |
| `desk.actor_add`             | `kind`, `name`, `color`, `height_m`, `location` (3D cursor), `facing_deg` (0), `pose` (stand), `in_water` (false)                                                                                                          |
| `desk.actor_pose`            | `actor`, `pose`, `frame` (current), `blend_frames` (6), `hold_frames`, `layer` ('auto')                                                                                                                                    |
| `desk.actor_move`            | `actor`, `points`, `frame_start`, `speed_mps` or `frame_end`, `gait` ('auto'), `face_path` (true), `end_pose`, `in_water` (as it was)                                                                                      |
| `desk.actor_face`            | `actor`, `facing_deg` or `target`, `frame`, `turn_frames` (8)                                                                                                                                                              |
| `desk.actor_look_at`         | `actor`, `target` (or null), `frame`, `blend_frames` (6)                                                                                                                                                                   |
| `desk.actor_hold`            | `actor`, `prop`, `hand` ('right'), `frame`, `release_frame`, `hang`                                                                                                                                                        |
| `desk.actor_mount`           | `rider`, `mount`, `frame`, `dismount_frame`                                                                                                                                                                                |
| `desk.shot_add`              | `name`, `camera`, `frame_start`, `frame_end`, `duration_s` (5), `framing`, `angle`, `height`, `move`, `lens_mm`, `subjects`, `layout`, `notes`, `continuity` ('cut'), `pre_roll` (0), `solve` (true), `from_view`, `index` |
| `desk.shot_update`           | `shot` and any field of `desk.shot_add`, `enabled`, `resolve` (null clears framing, angle, height, move, lens_mm or camera)                                                                                                |
| `desk.shot_remove`           | `shots`, `delete_cameras` (false)                                                                                                                                                                                          |
| `desk.shot_move`             | `shot`, `index`                                                                                                                                                                                                            |
| `desk.shot_solve`            | `shots` (all), `enforce_line` (true), `fit_plan` (true), `keep_lens` (false), `only_missing` (false)                                                                                                                       |
| `desk.camera_move`           | `camera` or `shot`, `move`, `frame_start`, `frame_end`, `amount` (1)                                                                                                                                                       |
| `desk.check`                 | `shots` (all enabled)                                                                                                                                                                                                      |
| `desk.physics_setup`         | `objects`, `kind` ('active'), `shape`, `mass`, `friction`, `restitution`, `ground` (true)                                                                                                                                  |
| `desk.physics_drop`          | `objects`, `frame`, `height` (0)                                                                                                                                                                                           |
| `desk.physics_throw`         | `object`, `target`, `frame`, `flight_s` (1), `spin`                                                                                                                                                                        |
| `desk.physics_push`          | `object`, `direction`, `speed_mps`, `frame`                                                                                                                                                                                |
| `desk.physics_bake`          | `frame_start`, `frame_end`, `objects` (every simulated body), `water` ('float')                                                                                                                                            |
| `desk.tether_fly`            | `flyer`, `anchor`, `anchor_bone`, `length_m`, `wind_dir_deg`, `wind_mps`, `frame_start`, `frame_end`, `launch_frames`, `tail` (true), `string` (true), `seed`, `after` ('hold')                                            |
| `desk.vehicle_drive`         | `vehicle`, `points`, `frame_start`, `speed_mps` or `frame_end`                                                                                                                                                             |
| `desk.import_rideo_blocking` | `blocking`, `shots`, `characters`, `elements`, `settings`, `model_limits`, `state`, `cast_overrides`, `project`, `clip`, `pre_roll_frames` (12), `update` (true)                                                           |
| `desk.export_rideo_blocking` | none: returns the scene as a SceneBlocking v1 document                                                                                                                                                                     |
| `desk.stage_brief`           | `brief` (a SceneBrief), `pre_roll_frames` (12), `blocking` (a host's blocking: [A host's blocking](#a-hosts-blocking)); writes a new lineage                                                                               |
| `desk.update_from_brief`     | `brief` (a later SceneBrief of the same scene)                                                                                                                                                                             |
| `desk.shot_results`          | `shots` (every staged shot, by the host's ids): read-only, returns `{shots}`                                                                                                                                               |
| `store.add`                  | `model`, `name`, `location`, `rotation_deg`, `height_m`, `width_m`, `depth_m`, `scale`, `color`, `params`                                                                                                                  |
| `store.search`               | `query`, `category`, `limit` (20), `offset` (0)                                                                                                                                                                            |
| `store.insert_files`         | `entry`, `format`, `files` (base64 by path), `main`, `location`, `rotation_deg`, `height_m`, `width_m`, `depth_m`, `name`                                                                                                  |

Objects are named by id or exact name. Operators that add things return ids and names; results
and warnings are in each call's `result` and `reports`. An agent staging a host's brief calls
`desk_stage_brief` (with the host's `blocking` when it has one) and `desk_shot_results`, which run
`desk.stage_brief`, `desk.update_from_brief` and `desk.shot_results`, then exports with
`export_video {preset: 'reference'}`, and hands the staging to the embedded desk with
`desk_state_export` ([embedding.md](embedding.md#server-calls)).

### Worked example: a kite on a hill

Two actors, a kite on a string held by the child, six shots, solve, check and a draft export,
with [`scripts/mcp.mjs`](../scripts/mcp.mjs) (run from the repository root with `MCP_URL` set):

```js
import { connect } from './scripts/mcp.mjs';

const mcp = await connect();
const project = 'Kite Hill';
const op = (operator, params) => mcp.call('run_operator', { project, operator, params });

await mcp.call('create_project', { name: project, empty: true });
await mcp.call('set_scene_settings', { project, fps: 24, resolution_x: 1280, resolution_y: 720 });

// the set: a grass field, the sun behind the scene on the right (the default 135°/40°)
await op('desk.set_build', { width: 40, depth: 40, ground: 'grass' });

// two actors facing each other 3 m apart (facing 90: toward +X; -90: toward -X)
await op('desk.actor_add', { kind: 'woman', name: 'Ada', location: [-1.5, 0, 0], facing_deg: 90 });
await op('desk.actor_add', { kind: 'child', name: 'Ben', location: [1.5, 0, 0], facing_deg: -90 });

// a spool in Ben's right hand and a kite on 15 m of string tied to that hand; the wind blows
// toward +Y (180), so a front camera sees the kite behind the pair
await op('store.add', { model: 'kite_spool', name: 'Spool', location: [1.8, 0, 0] });
await op('desk.actor_hold', { actor: 'Ben', prop: 'Spool', hand: 'right', frame: 1 });
await op('store.add', { model: 'diamond_kite', name: 'Kite', location: [1.5, 2, 0] });
await op('desk.tether_fly', {
  flyer: 'Kite', anchor: 'Ben', anchor_bone: 'hand.R', length_m: 15,
  wind_dir_deg: 180, wind_mps: 6, frame_start: 1, frame_end: 720, launch_frames: 96, after: 'hold',
});

// Ada walks up to Ben and waves; a pose holds until the next key, so she lowers her arm after
await op('desk.actor_move', { actor: 'Ada', points: [[-1.5, 0, 0], [-0.7, 0, 0]], frame_start: 60 });
await op('desk.actor_pose', { actor: 'Ada', pose: 'wave', frame: 150, hold_frames: 24 });
await op('desk.actor_pose', { actor: 'Ada', pose: 'stand', frame: 186 });
// Ben looks up at the kite while the kite shot (S4, frames 361-480) plays, then back at Ada
await op('desk.actor_look_at', { actor: 'Ben', target: 'Kite', frame: 370 });
await op('desk.actor_look_at', { actor: 'Ben', target: null, frame: 470 });

// six shots of 5 s each, in cut order, two of them with a planned layout
const shots = [
  { name: 'S1 Wide', framing: 'extreme_wide', subjects: ['Ada', 'Ben', 'Kite'] },
  { name: 'S2 Ada', framing: 'medium_close', subjects: ['Ada'],
    layout: [{ subject: 'Ada', side: 'left', facing: 'right' }] },
  { name: 'S3 Ben', framing: 'medium_close', subjects: ['Ben'],
    layout: [{ subject: 'Ben', side: 'right', facing: 'left' }] },
  { name: 'S4 Kite', framing: 'wide', height: 'low', subjects: ['Kite'] },
  { name: 'S5 Over Ada', framing: 'over_shoulder', subjects: ['Ada', 'Ben'] },
  { name: 'S6 Orbit', framing: 'medium', subjects: ['Ada', 'Ben'], move: 'orbit_left' },
];
for (const shot of shots) await op('desk.shot_add', { ...shot, duration_s: 5 });

await op('desk.shot_solve', {});
const { result: check } = await op('desk.check', {});
console.log(check.issues, check.lines);

// a draft export with the depth and pose passes
const job = await mcp.call('export_video', {
  project, quality: 'draft', width: 640, height: 360, passes: ['beauty', 'depth', 'pose'],
});
let status;
do status = await mcp.call('export_status', { export: job.export, wait_s: 50 });
while (!['done', 'failed', 'cancelled'].includes(status.status));
console.log(status.status, status.files.map((f) => f.url));
await mcp.close();
```

What it gives, measured in three runs on a 4-core machine shared with other work (load 0.4–4):

- Building the scene and the six shots takes 1.2–1.3 s. `desk.check` finds no issue, and its lines
  read like "Blocking: Ada is left of frame, facing right. Light: the sun is ahead of the camera,
  behind the scene." (S2) and "Blocking: Ben is in the centre, facing the camera, Ada's shoulder in
  the left foreground. …" (S5).
- The kite rises to the end of its string in 4 s; after the launch its bridle stays at a mean
  elevation of 54° above Ben's hand (`mean_elevation_deg` in the result of `desk.tether_fly`).
- The export renders 720 frames at 640 × 360 in 65–80 s (9–11 frames/s on 4 render processes) and
  writes `sequence.mp4`, six frame-exact clips per pass (`shot-01-s1-wide.mp4`,
  `shot-01-s1-wide.depth.mp4`, `shot-01-s1-wide.pose.mp4` …), a poster per shot, a contact sheet and
  `manifest.json`.

## Coordinates

- The editor: metres, **Z up**, right-handed, the ground at z = 0, **the front faces −Y** (a
  camera "in front" of the set looks toward +Y). Rotations are Euler XYZ in radians; the desk's
  angles are degrees about +Z: `facing_deg` 0 faces the front (−Y), 90 faces +X, −90 faces −X.
- SceneBlocking v1: metres, y up, x right, z toward the audience. **SceneBlocking (x, y, z) →
  editor (x, −z, y)**, and its `facingDeg` is the editor's `facing_deg` (0 toward the audience, 90
  to the right).
- Heights: a SceneBlocking's or a brief's `heightM` is the top of the figure, the desk's `height_m`
  a person's height but an animal's withers: staging, import and export convert an animal's (a pony
  drawn 1.3 m tall has its withers about 0.98 m up), a person's is the same number. A brief's member
  that pins a library figure is the exception: its `heightM` is the figure's desk height, as is.
- The sun: a SceneBlocking's azimuth and elevation are the same numbers in `desk.set_build`
  (`sun_azimuth_deg`: 0 in front of the set, 90 to its right, 180 behind it). The SKY world gets
  `sun_rotation = rad(azimuth) + π` and `sun_elevation = rad(elevation)`.
- Wind: `wind_dir_deg` is where the wind blows toward, with the same angles (0 toward −Y).
- Cameras look down their −Z axis with +Y up, no roll unless a move keeps one.

## Limits and known gaps

- **Kinds**: `duck` and `bird` are not built; `desk.actor_add` refuses them with the list of the
  built kinds (a brief's birds stand in as cats). There is no stirrup pose, so children on big
  mounts sit with their legs splayed over the barrel, and short-necked animals (dogs, cats, sheep,
  pigs, bears) cannot graze from the ground.
- **Hiding is by scale**: `hide_render` cannot be keyed, so a kite after `after: 'hide'`, and the
  actors and props a staging hides in shots they are not in, are scaled to 1e-8 of the scale
  they are shown at for those frames. They are sub-pixel in every render, but still objects of the
  scene (the video export draws nothing of them in any pass, and its subject tracks say `hidden`).
  `desk.check` and the solver tell a hidden object by its size (under a micrometre across), so a
  store model in very large units shown a few centimetres across is not hidden; the export reads
  the world scale alone, and takes such a model shown at under 1e-7 of its units for hidden.
- **Holding**: there is no reach before a grab: the prop glides into the hand over 6 frames. A
  released prop without a rigid body stays where it was let go.
- **Clipping**: the checks look for bodies, not limbs, and at some frames only. `stands_inside`
  reads a shot's first, middle and last frames (`shotSamples`), along upright lines through the
  feet and round the hips and chest; `actors_overlap` reads the feet at the shot's first frame.
  An arm through a trunk, legs through another actor's, or a walk through a rock or another
  walker between the samples goes unreported (the hiking film's previz reviews: "the far arm
  passes through the bark", "legs inside Sammy's"). A walk goes straight between its points:
  opening marks keep clear of set pieces, but nothing routes a path round them or round other
  actors. Actors are keyed, not simulated: the rigid body world moves props only, and has no
  joints for a ragdoll.
- **Gaits** key about 17 keys per channel per cycle on the legs (fewer keys let planted feet slide),
  so long walks make long F-curves.
- **Tethers**: the string is straight, without sag; kite and tail collide with the ground at z = 0
  only, not with terrain or props. A flight flown before a later one already keyed leaves that one
  as it was flown: it starts where the kite was then, so fly the later flights again.
- **Physics**: balls are recognized by name or store tag (other round objects need
  `shape: 'SPHERE'`); there is no rolling resistance (the presets give balls an angular damping of
  0.9, a ball with Blender's default 0.1 rolls on). A body carried by a rotating, non-uniformly
  scaled parent is sheared before its release and cannot be baked exactly.
- **Water**: it is no collider: until the bake makes a body float, the simulation (and a
  `water: 'ignore'` bake) rolls it over a lake as over the ground. A floating body drifts on its
  own: it passes through what stands in the water (a pier's posts, a boat) and stops at the edge of
  the water it came into. `body_in_water` reads a body the simulation moves (not baked yet) every 6
  frames, so a bounce off the water between two of them goes unreported; a baked body is read on
  every frame. `walks_on_water` reads an actor's mark, not its feet: an animal whose middle is on
  the shore while its front legs are in the water is not on it. An actor is not checked at the
  frames it belongs in the water, wherever it stands then (one added with `in_water: true` never),
  and a boat is neither an actor nor a body: what it carries stands on it, and it floats only as it
  is keyed.
- **Vehicles** follow the path's height only: no terrain, suspension or slip, and the wheels slide
  sideways a little on tight curves.
- **Cameras**: the solids cameras are pushed out of are the stored meshes (modifiers ignored), and
  what the shot shows of a film's sets ([film-sets.md](film-sets.md#filming-in-a-set)); moves do not
  avoid solids along their path. An actor outside the shot that hides a subject is seen past or
  reported (`occluded`), but a prop, a rock or a building may block the view without a warning. A
  wide frame that holds a long walk can leave the subjects small, and the plan is judged at the
  shot's first frame. Depth of field is a camera setting, so a `rack_focus` shot's focus reaches
  other shots on the same camera.
- **Briefs**: the kinds of the cast, who rides whom, who holds what and where the water lies are
  read from English words only, without following pronouns across sentences ("Mira walks in. She
  grabs the kite." gives the kite to nobody). Sentences are split in the text's own case, at ".",
  "!", "?", ";" or a line break, but not at a period inside a number, after an abbreviation no
  capital follows (`approx.`, `e.g.`; "in", "no", "max" and a few more only beside a number, as in
  `6 ft 2 in.` or `No. 5`), or after a title written with a capital or an initial (`Dr. Okafor`,
  `St. Ives`, `J. A. Smith`) unless the next word opens a sentence and is written with a capital
  ("He", "The", "Then"), so "Exit at Gate C. Pip barks." and "Tom runs along Elm St. in the rain."
  stay one sentence, but "Dr. An arrives." is two. A brief places nobody, so the cast starts on the
  planned sides or in a row and moves only as it is staged afterwards (`desk.actor_move` …). An
  update keeps hand edits of unchanged shots and the desk's cut order but does not follow a new
  order of the brief, and a recast or replanned shot's camera is solved again unless it was set by
  hand. Staging a brief took 0.1–0.4 s for 2 shots and 2 cast members, 1.3 s for 20 shots and 6,
  8 s for 60 and 12, and 34 s for 200 and 12 (a 4-core machine shared with other work);
  `shotResults` and an update each took about 40 % of that. Most of it is the camera solve and the
  checks, which measure every actor of the scene in every shot: stage long scenes in a worker and
  show progress.
- **Library units**: a set's pieces do not block the camera solver, and no check says an actor
  stands inside one; marks keep clear of them only when the set is first placed, so a later version
  or another set moves no actor or prop staged before. An update does not rebuild an actor for a
  figure of another kind or height (it keeps the actor and refuses the figure).
- **SceneBlocking import**: the kind of each character and who rides whom are read from English
  text only; hand-made keys on imported actors and props are replaced on re-import (user objects,
  shots, physics and materials are kept, and what the person put on an actor, prop or landmark
  built anew or dropped stays as an update keeps it), and the re-import's warnings name the actors,
  props, landmarks and shot cameras changed in the desk since the last import. A blocked shot
  camera the person hung from another object stays on it, placed in its space where the blocking
  has the camera, when that object stands still through the shot, scaled evenly and shown; one
  hung from something that moves in the shot (a kite, an actor), is scaled unevenly, skewed or
  mirrored, or is hidden by its scale there (an actor not in the shot), is taken off it, at scale
  1, to stand where the blocking has it, and a warning names what the person hung it from and why
  (`hung from 'kite' (built anew as 'balloon'), which moves during the shot`). Importing a long
  clip takes seconds (about 5 s for 20 shots with 6 actors when it was measured).
- **Real video models**: whether the references improve a model's takes is not measured yet. A host
  should compare takes with and without them on its own scenes (the kite flights, riders on their
  mounts, and shot and reverse by water that motivated the desk), with the same seeds and blind
  scoring, before asking for `motion` or `pose` references by default.
