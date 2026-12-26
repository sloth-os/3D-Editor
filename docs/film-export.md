# Film export

The whole film as one file with picture and sound: every shot with its look, the transitions, the
titles and the credits, the mix, the subtitles. The editor server makes it as a background job with
its render processes and ffmpeg, and lays a poster, a contact sheet and other files beside it.

Contents: [film export and video export](#film-export-and-video-export) ·
[starting one](#starting-one) · [parameters](#parameters) · [files](#files) ·
[pictures that are kept](#pictures-that-are-kept) · [sound](#sound) · [subtitles](#subtitles) ·
[the check of the file](#the-check-of-the-file) · [jobs](#jobs) · [publishing](#publishing) ·
[speed](#speed) · [without a server](#without-a-server) · [code](#code) · [limits](#limits)

## Film export and video export

|          | Film export (this page)                                | [Video export](video-export.md)                    |
| -------- | ------------------------------------------------------ | -------------------------------------------------- |
| For      | Watching: the finished film, or a part of it           | Reference clips for video models and hosts         |
| Frames   | Film frames: gaps, speeds, transitions, titles, look   | The scene frames of each shot, one after the other |
| Sound    | The mix                                                | None                                               |
| Files    | One film; poster, contact sheet, mix, subtitles, texts | Sequence, a clip per shot, passes, manifest        |
| Pictures | Kept between exports                                   | Drawn anew each time                               |

Both are jobs of the same queue with the same status, files and clean-up. Nothing of the video
export depends on the film.

## Starting one

`POST /api/projects/:id/film-exports` with the [parameters](#parameters) as JSON answers 202 with
the job. `{}` is a good request: the film as it is, at the project's size. Agents start one with the
MCP tool [`film_export`](mcp.md#film), which takes the same parameters.

```json
{ "size": "1080p", "subtitles": "SOFT", "files": ["poster", "contact_sheet", "mix"] }
```

From there on it is a job like those of the video export:

| Route                                                 | Answers                                                   |
| ----------------------------------------------------- | --------------------------------------------------------- |
| `GET /api/projects/:id/video-exports`                 | All exports of the project; those of the film have `film` |
| `GET /api/projects/:id/video-exports/:export?wait=20` | The job, at its next change or after `wait` seconds       |
| `GET …/video-exports/:export/files/<name>`            | A file (`Range`, `ETag`)                                  |
| `POST …/video-exports/:export/publish`                | [Publishes](#publishing) it, or takes it back             |
| `DELETE …/video-exports/:export`                      | Cancels it and deletes its files                          |

Wrong parameters answer 400, an unknown project or shot 404, a full queue 429, a server without
ffmpeg 503, each with a `code`.

## Parameters

An unknown parameter is refused with what it may have meant. The frame rate is not one of them: a
film has the rate of its scene, on which every key and every sound lies.

| Parameter         | Default                     | Meaning                                                                                                                   |
| ----------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `size`            | the project's               | `720p`, `1080p`, `1440p`, `2160p`: the shorter side, in the project's shape; `square` 1080 × 1080; `vertical` 1080 × 1920 |
| `width`, `height` |                             | Pixels, even; one alone keeps the shape; they win over `size`                                                             |
| `quality`         | `standard`                  | How well shots are drawn: `draft`, `standard`, `high`                                                                     |
| `codec`           | `h264`                      | `h264`: MP4 with AAC; `vp9`: WebM with Opus                                                                               |
| `video_quality`   | `good`                      | How finely the video is encoded: `small`, `good`, `best`                                                                  |
| `audio`           | on                          | The mix as sound track; off: no track                                                                                     |
| `audio_bitrate`   | 256                         | kbit/s, 64 to 512                                                                                                         |
| `range`           | the whole film              | `{from, to}` in film frames, both included, or `{shots: [...]}`: from the first to the last of them, by id or name        |
| `boards`          | `MISSING`                   | Storyboard panels: `NEVER`; `MISSING`: for shots without a camera, or a slate; `ALWAYS`: every panel there is             |
| `subtitles`       | `BURN`, or as the film says | [Subtitles](#subtitles): `NONE`, `FILES`, `SOFT`, `BURN`                                                                  |
| `files`           | `poster`, `contact_sheet`   | Also `mix`, `stems`, `shot_list`, `credits`                                                                               |
| `poster_frame`    | middle of the longest shot  | Film frame of the poster                                                                                                  |
| `reuse`           | on                          | Take [kept pictures](#pictures-that-are-kept); off: draw all of them again                                                |
| `label`           |                             | A name for the export                                                                                                     |

In a size of another shape than the film's, the picture is drawn for that size: the cameras see more
or less at the sides, nothing is squeezed. What `film.aspect` covers is covered there too.

## Files

`<title>` is the film's title in small letters and dashes, or `film`.

| Name                             | Asked for with  | Holds                                                                                             |
| -------------------------------- | --------------- | ------------------------------------------------------------------------------------------------- |
| `<title>.mp4` or `<title>.webm`  |                 | The film: H.264 or VP9 in BT.709, a key frame at every cut; title and author                      |
| `poster.png`, `poster.jpg`       | `poster`        | One frame                                                                                         |
| `contact-sheet.png`              | `contact_sheet` | One to three frames of every shot with name and timecode, 60 at most                              |
| `subtitles.srt`, `subtitles.vtt` | `subtitles`     | [Subtitles](#subtitles), unless there are none                                                    |
| `mix.wav`                        | `mix`           | The mix: 48 kHz, stereo, 24 bit                                                                   |
| `stem-<bus>.wav`                 | `stems`         | Each bus that sounds, at its level in the mix: they add up to it, but for its limiter             |
| `shots.csv`                      | `shot_list`     | A row per shot: number, name, scene, timecodes, frames, camera, transition, status, what it shows |
| `credits.txt`                    | `credits`       | Who made the film, its characters, and the makers and licences that are to be named               |

## Pictures that are kept

A film is exported many times. The picture of a shot at a scene frame, finished with its look but
before titles, transitions and fades, is kept on the server's disk without loss. The next export
takes it from there:

- new titles, subtitles, sounds, transitions, fades, another order of the shots: no shot is drawn;
- a change in a shot: that shot is drawn;
- a frame that shows what another one shows, such as a held pose: it is drawn once;
- an export that stopped with its server goes on with what it had drawn.

A picture is kept under a key made of everything it is drawn from: the scene as it is evaluated for
the shot at that frame (meshes, matrices, materials and the bytes of their images, lights, sprites,
the camera, the world), at every moment of a motion blur; the look; the size and quality; the
renderer's version. So it is found by what it shows, not by what was edited. An object that moves in
another shot, lies in another set or is hidden does not count. An object outside the camera's view
does, for its shadow may fall into it. Moving grain differs from frame to frame, and a held shot
with grain is drawn frame by frame; its place in the film does not count, only the place in the
shot.

| What            | How                                                                                                            |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| Where           | `<DATA_DIR>/film-cache/<project>`, one file per picture; it can be deleted at any time                         |
| How much        | `FILM_CACHE_MB` (20480) for all projects; those used longest ago are deleted first, never during a film export |
| Deleted project | Its pictures go within a quarter of an hour, or once no film is exported any more                              |
| Off             | `FILM_CACHE_MB=0`                                                                                              |
| Nearly full     | With less than 2 GB free on the disk no more pictures are kept, and the export says so                         |
| New renderer    | A server with another renderer draws all pictures anew                                                         |
| Damaged file    | Its picture is drawn again                                                                                     |

`pictures` in the job's `film` counts them: `drawn`, `kept` (found) and `repeated` (frames that show
the same as the frame before them).

## Sound

The mix is made first, from the same timeline as the picture, and is what `mixFilm` makes everywhere
([film-sound.md](film-sound.md#the-mix)): buses, ducking, the loudness the film asks for, a limiter.
Loudness is always that of the whole film, so a part sounds as it does in the film.

- Film frame _k_ begins at sample `round(k · 48000 / fps)`. The track begins with the first frame of
  the file and ends with its last one, to the sample.
- A film without sounds gets a silent track, because some players and platforms refuse a video
  without one. `audio: false` leaves it out.
- MP3, Ogg, FLAC, M4A and other files are decoded with ffmpeg: told what the file is by its first
  bytes, allowed to open nothing but that file, at most an hour of sound and two minutes of work. A
  sound that cannot be read is left out with a warning.
- Sound is put beside the picture without encoding the picture again.

`sound` in the job's `film`: `loudness` (LUFS; null: silent) and the `target`, loudness `range`,
true `peak`, `gain_db` the mix was raised by, `limited_db` the limiter took off at most, and the
loudness of each bus.

## Subtitles

| `subtitles` | In the picture | In the file                   | Beside it                        |
| ----------- | -------------- | ----------------------------- | -------------------------------- |
| `NONE`      | no             | no                            | no                               |
| `FILES`     | no             | no                            | `subtitles.srt`, `subtitles.vtt` |
| `SOFT`      | no             | a track viewers can switch on | both                             |
| `BURN`      | yes            | no                            | both                             |

Without the parameter it is `BURN` where the film burns its subtitles (`burn_subtitles`), else
`FILES`. Times count from the first frame of the file. The WebVTT file names the speakers.

## The check of the file

When the film is written, it is decoded once and measured, so that a fault is found before someone
watches it, and so that an agent that cannot watch it knows what it made. `check` in the job's
`film` holds:

| Field                         | Meaning                                                                     |
| ----------------------------- | --------------------------------------------------------------------------- |
| `frames`, `duration_s`        | What is in the file                                                         |
| `video`, `audio`, `subtitles` | Its tracks, as ffmpeg names them                                            |
| `loudness`, `peak`            | Of the encoded sound (LUFS, dBTP)                                           |
| `black`                       | Stretches of 0.4 seconds and more that are black though a shot shows        |
| `still`                       | Stretches of 1.5 seconds and more where nothing moves though the shot plays |
| `findings`                    | All of it that should be looked at, in words, with timecodes and shots      |

Findings do not fail the export. Shots without a camera, which show a panel or a slate, are named in
the job's `warnings`. Fades, gaps and storyboard panels are not reported; a shot meant to be still
is, and can be left.

## Jobs

The job is that of the video export ([jobs](video-export.md#jobs)): one runs at a time, others wait,
finished ones are deleted after `EXPORT_TTL_HOURS`. The export shows the project as it was when it
was asked for, and it outlives the project: after `delete_project` it runs on, and its files stay
until `cancel_export {delete_files: true}` or the time above. How many render processes it uses is
decided as described [there](video-export.md#memory). Its `film` field holds what is the film's own:
`params`, `title`, `from`, `to`, `frames`, `fps`, `width`, `height`, `duration_s`, `shots`,
`pictures`, `sound`, `check`.

A film export that is interrupted by the end of the server, or by its crash, waits and goes on at
the next start, up to five times (counted in `resumed`); other exports fail then.

Logs: `video export queued`, `started` and `done` with the job, the project, `film` and the time
each part took in milliseconds: `plan`, `sound`, `picture`, `encode`, `mux`, `check`, `files`, and
the sum over the render processes for `keys` and `drawing`. Metrics, beside those of the video
export: `film_pictures_total{source}` (`drawn` or `kept`) and `film_picture_store_bytes`.

## Publishing

Exports are deleted after a while, and the oldest go first when they take up too much room. A film
that is to stay is published: it keeps its files until it is taken back.

`POST /api/projects/:id/video-exports/:export/publish`, or the MCP tool
[`film_publish`](mcp.md#film), takes these fields, all of them optional:

| Field     | Default           | Meaning                                                          |
| --------- | ----------------- | ---------------------------------------------------------------- |
| `publish` | true              | false takes the film back: it is an export like the others again |
| `name`    | the film's title  | What it is called; published films of one name are its versions  |
| `version` | the next free one | A number from 1                                                  |
| `note`    | none              | What is new in this version, or whom it is for                   |

The answer is the job with `published`: `{name, version, note, at}`. Only a finished export can be
published, one at a time under a name and version. Publishing it again changes name or note and
keeps the time. A project holds 20 published films at most. A published film is not deleted, not
even by request: `DELETE` answers 409 until it has been taken back. When the project is deleted, its
published films become exports like the others, and go when their time is over.

A published film is not shown to anybody new: its files stay where they were, behind the same
address and the same access as the project.

## Speed

A film of 52 seconds (1,247 frames, 16 shots in a mountain valley of 10,000 plants and stones, two
characters, falling snow, so that hardly two frames are the same) at 1280 × 720 in `standard`
quality, on 4 cores that other work kept busy at the same time (load 17):

|                            | First export | Second export |
| -------------------------- | ------------ | ------------- |
| Pictures of shots drawn    | 1,047        | 0             |
| Pictures of shots found    | 0            | 1,047         |
| Whole export               | 52 min       | 2 min 12 s    |
| Mix                        | 6.6 s        | 1.9 s         |
| Pictures and encoding      | 52 min       | 2 min         |
| File, check, poster, sheet | 10 s         | 10 s          |
| Drawing, all processes     | 11 s each    |               |
| Keys, all processes        | 0.34 s each  | 0.26 s each   |

The render processes have a low priority (`RENDER_WORKER_NICE`), so other work slows them first: in
a process of normal priority a key of this film took 0.05 to 0.07 seconds on the same busy machine.
Half of it or more is the evaluation of the scene, which the drawing then need not do again. The
kept pictures took 1.07 GB, about 1 MB each.

A plain film, 12.5 seconds at 640 × 360 in `draft` with four shots that hold still for the most
part, took 44 seconds, and 13 the second time: of its 300 frames 100 pictures were drawn. That is
the way to try an edit. Whoever changes the cut, the titles or the sound of a film that is drawn
already waits for the second column.

## Without a server

The browser makes the film itself (**In this browser** in the panel Export,
[film-interface.md](film-interface.md#making-the-file)). It draws the same frames: the same plan
(`planFilmExport`), the same function (`renderFilmFrame`), the same bytes before the encoder. The
mix is the same too.

|            | Browser                                                                                               |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| MP4        | H.264 with AAC, or with Opus where the browser has no encoder for AAC                                 |
| WebM       | VP9 with Opus                                                                                         |
| No encoder | The other format is taken, and the film says so                                                       |
| Files      | Subtitles, poster, mix, shot list, credits; stems and the contact sheet need the server               |
| Subtitles  | Burned in or as files; `SOFT` gives files                                                             |
| Speed      | All processors but one draw; pictures are not kept between exports                                    |
| Where      | On the disk of the browser (its private file system), in memory without one; until the page is closed |

It works on a copy of the project, so editing goes on. Cancelling deletes what was written.

## Code

| What                                                           | Where                                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Parameters, sizes                                              | `packages/core/src/export/film-params.ts`                                      |
| Plan: frames, samples, shots, errors                           | `packages/core/src/export/film-plan.ts`                                        |
| Subtitle files, shot list, credits                             | `packages/core/src/export/film-files.ts`                                       |
| A frame of the film; its hook for kept pictures `shotPicture`  | `packages/core/src/film/frame.ts`                                              |
| The key of a shot's picture                                    | `packages/core/src/film/picture-key.ts`                                        |
| The kept pictures on disk and their clean-up                   | `apps/server/src/render/picture-store.ts`                                      |
| What a render process does: frames, the mix, the contact sheet | `apps/server/src/render/film.ts`                                               |
| Decoding of sound files                                        | `apps/server/src/video/sound-decode.ts`                                        |
| The run of an export                                           | `apps/server/src/video/film-exporter.ts`                                       |
| ffmpeg's command lines, the check                              | `apps/server/src/video/film-ffmpeg.ts`, `apps/server/src/video/film-check.ts`  |
| The film made in the browser                                   | `apps/web/src/film/deliver/browser-film.ts`, `apps/web/src/export/film-mux.ts` |
| Queue, status, resuming: `startFilm`                           | `apps/server/src/video/index.ts`                                               |

Whoever makes the picture of a shot depend on more of the project has two places to think of.
`pictureMoments` (`packages/core/src/look/picture.ts`) must name every scene frame a picture is
drawn from. And what is not in the evaluated scene, the look or the options must go into the key;
`packages/core/test/film-picture-key.test.ts` changes every field of the scene's datablocks and
fails when a picture changes and its key does not.

## Limits

- 100,000 frames at most in one export (69 minutes at 24 fps).
- 3840 × 2160 at most, in either direction.
- One stereo track at 48 kHz.
- In the browser the file is not checked, resumed or published, and it is encoded by the browser:
  its size and its last bit differ from the server's.
- Edit lists for other programs are not among the files.
