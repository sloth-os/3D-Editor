# Small Lights

An original animated short film of 2 minutes and 27 seconds, with voices, music and sound. An AI
agent made it from nothing, using **only the editor's MCP server**: `build.mjs` calls the same tools
that any external agent gets, above all `run_operator` with the film operators. Nothing was modelled
by hand, recorded, downloaded or imported but the script, which lies beside it.

![The hollow, when the lights rise](poster.jpg)

On a storm night the great lamp of a lighthouse dies while a boat is still out. Mira, eleven years
old, tries everything she can think of, and the wind blows out her last flame. In the dark one
firefly drifts past her face. She follows it to a hollow full of small lights, kneels and asks them
for help. They wind up the tower, fill the great lens, and a living golden beam brings her
grandfather home.

![One picture of every shot](contact_sheet.jpg)

The files in this folder:

- `script.fountain`: the screenplay, eight scenes.
- `build.mjs`: the whole film, from the empty project to the finished file.
- `poster.jpg` and `contact_sheet.jpg`: a frame of the film and one of every shot, as the export
  makes them (the sheet made smaller here).

The film itself (`small-lights.mp4`) is not kept here: the build writes it.

## Make it

From a clone of the repository, build and start the editor server (it listens on port 8080), then
run the build against it:

```bash
npm ci && npm run build && npm start
MCP_URL=http://127.0.0.1:8080/mcp node examples/small-lights/build.mjs [mode] [flags]
```

The modes:

- no mode: the film is built and checked, then exported as an MP4 with sound (1280 × 720), a poster
  and a contact sheet.
- `--build-only`: the film and the checks, no pictures. Watch it in the editor, or export it from
  the Deliver workspace.
- `--sheet-only`: the film, the checks and `contact_sheet.jpg`.

The flags: `--size 1080p`, `--quality draft|high`, `--out <dir>`, `--name <project name>`, `--keep`
(fail instead of deleting a project of that name), `--quiet`, and `--from <stage>` and
`--to <stage>` to run only some of the stages on the project as it stands.

Any tool error stops the build, and so does a finished film that does not pass its checks: the film
check finds no error, there are 34 shots, the loudness is −16 LUFS within half a decibel and the
true peak below −1 dBTP.

## How it is made

The stages of `build.mjs`, in the order a film is made in. What the operators do on their own is in
the [film documentation](../../docs/film.md); what the script says beside them is direction.

| Stage                           | What happens                                                                                                                                                                                | Operators                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| story                           | The screenplay is imported and broken down into scenes, places, a cast and things                                                                                                           | `film.settings`, `film.script_breakdown`                                    |
| cast                            | Mira in an oilskin coat far too large for her, and her grandfather                                                                                                                          | `character.create`                                                          |
| places                          | The same island three times, in the storm, at night and at dawn, the lamp room, the open sea                                                                                                | `set.create`, `film.scene`                                                  |
| shots                           | Every scene is planned into shots with cameras; the lines are spoken, and the shots take the length they need                                                                               | `film.shots_from_script`, `sound.speak_script`, `film.trim`                 |
| boat, fireflies                 | What moves by itself comes before the acting, because people look at it: the sea, the boat that floats on it, the first firefly                                                             | `fx.ocean_add`, `fx.swarm`, `insert_keyframe`                               |
| acting                          | The script is acted: walking, tapping the glass, shaking the lever, taking the hand lamp, kneeling, following the firefly with the eyes; the close shot of her hands gets the time it needs | `film.stage`, `film.perform`, `film.shot_time`                              |
| direct lamp room … dawn         | Where the planned camera is not yet the picture: 28 of them are placed by a face, a height and a lens                                                                                       | `film.camera`, `film.trim`, `film.shot`                                     |
| storm                           | Wind, waves and rain; lightning strikes the tower, and the beam stutters and dies                                                                                                           | `fx.wind`, `fx.add`, `fx.bolt`                                              |
| lamp room lights … last firefly | The flame that the wind takes, 460 lights that wake in the grass, a ribbon of 700 round the tower, the golden beam, one light in her palms that both follow with their eyes                 | `fx.swarm`, `object.light_add`, `light_rig.shot_light`, `character.look_at` |
| swing                           | Hair, scarf and coat have swung since the acting; where cuts and looks came after it, they follow the movement anew                                                                         | `anim.follow_through`                                                       |
| surfaces                        | Boards with their grain, rock, wet oilskin and knitted wool; rust under the gallery, moss at the foot of the tower, a name on the boat                                                      | `texture.dress`, `texture.decal`                                            |
| light, looks                    | Light that is set for every shot from where the scene's light comes from; night in teal and blue-grey, people in yellow and red, gold only for the small lights until the dawn takes it up  | `light_rig.auto`, `look.apply_preset`, `look.set`                           |
| title, credits                  | The first firefly settles as the dot of the i and dissolves into the lamp of the tower; at the end the picture closes round the last one                                                    | `film.title`, `film.transition`, `film.credits`, `film.subtitles`           |
| sound, music                    | Steps, waves, rain and thunder follow the picture; the storm runs through two scenes and stops before the first small light. The music box is the voice of the fireflies                    | `sound.design`, `sound.place`, `sound.score`, `sound.mix_settings`          |

## How long it takes

On a machine with four cores and no graphics card:

- The build takes seven to nine minutes, from the empty project to the mixed and checked film.
- The export of the 3,520 frames at 1280 × 720 in standard quality took three hours with three
  render processes (`RENDER_WORKERS=3`) beside other work on the machine; each of them wants about
  1.5 GB of memory. An export that is cut off goes on where it stopped when the server starts again.
- `small-lights.mp4` is 84 MB: H.264 at 24 frames a second with stereo sound at −16 LUFS, with
  subtitles beside it.

## What could be better

- When Mira gets up from the stool in shot 2-030, the seat cuts through the coat for a moment.
- In the film these pictures are from, hair and beards are made of solid locks, which a close-up
  such as shot 7-020 shows. Characters that are made now have strands.
- The hand lamp covers a part of Mira's face for a moment when she lifts it in shot 2-080.
