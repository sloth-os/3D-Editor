# Film export

The whole film as one file with picture and sound: every shot with its look, the transitions, the
titles and the credits, the mix, the subtitles. The editor server makes it as a background job with
its render processes and ffmpeg, and lays a poster, a contact sheet and other files beside it.

Contents: [film export and video export](#film-export-and-video-export) ·
[starting one](#starting-one) · [parameters](#parameters) · [files](#files) ·
[further work in other programs](#further-work-in-other-programs) ·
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
| `codec`           | `h264`                      | `h264`: MP4 with AAC; `vp9`: WebM with Opus; `prores`: a MOV [master](#a-master) with PCM sound                           |
| `video_quality`   | `good`                      | How finely the video is encoded: `small`, `good`, `best`                                                                  |
| `audio`           | on                          | The mix as sound track; off: no track                                                                                     |
| `audio_bitrate`   | 256                         | kbit/s, 64 to 512                                                                                                         |
| `range`           | the whole film              | `{from, to}` in film frames, both included, or `{shots: [...]}`: from the first to the last of them, by id or name        |
| `boards`          | `MISSING`                   | Storyboard panels: `NEVER`; `MISSING`: for shots without a camera, or a slate; `ALWAYS`: every panel there is             |
| `subtitles`       | `BURN`, or as the film says | [Subtitles](#subtitles): `NONE`, `FILES`, `SOFT`, `BURN`                                                                  |
| `files`           | `poster`, `contact_sheet`   | Also `mix`, `stems`, `shot_list`, `credits`                                                                               |
| `layers`          | none                        | `LIGHT`, `SHARP`, `DEPTH`, `NORMAL`, `MOTION`, `MATTES`: every shot again as [layers](#layers), for compositing           |
| `poster_frame`    | middle of the longest shot  | Film frame of the poster                                                                                                  |
| `reuse`           | on                          | Take [kept pictures](#pictures-that-are-kept); off: draw all of them again                                                |
| `label`           |                             | A name for the export                                                                                                     |

In a size of another shape than the film's, the picture is drawn for that size, and nothing is
squeezed: a flatter picture shows less above and below, a square one more, an upright one more above
and below and less at the sides. What `film.aspect` covers is covered there too.

`quality` decides how finely edges are drawn (rails, hair, rain: the samples every pixel is made of)
and how fine the shadows are; a draft has no motion blur either. A picture is made of 33 million
samples (7680 × 4320) at most, so `high` has fewer a pixel at the large sizes, where the pixels
themselves are small:

| Samples a pixel, memory | 720p       | 1080p      | 1440p     | 2160p     |
| ----------------------- | ---------- | ---------- | --------- | --------- |
| `draft`                 | 1, 0.1 GB  | 1, 0.2 GB  | 1, 0.4 GB | 1, 0.9 GB |
| `standard`              | 4, 0.4 GB  | 4, 0.8 GB  | 4, 1.4 GB | 4, 3.0 GB |
| `high`                  | 16, 0.6 GB | 16, 1.3 GB | 9, 1.8 GB | 4, 3.0 GB |

The memory is what every render process needs for the picture, beside the scene and some 0.25 GB of
its own: where there is less, fewer of them draw side by side, and an export for which not even one
fits says so.

## Files

`<title>` is the film's title in small letters and dashes, or `film`.

| Name                             | Asked for with  | Holds                                                                                             |
| -------------------------------- | --------------- | ------------------------------------------------------------------------------------------------- |
| `<title>.mp4`, `.webm`, `.mov`   |                 | The film: H.264, VP9 or ProRes in BT.709, a key frame at every cut; title and author              |
| `poster.png`, `poster.jpg`       | `poster`        | One frame                                                                                         |
| `contact-sheet.png`              | `contact_sheet` | One to three frames of every shot with name and timecode, 60 at most                              |
| `subtitles.srt`, `subtitles.vtt` | `subtitles`     | [Subtitles](#subtitles), unless there are none                                                    |
| `mix.wav`                        | `mix`           | The mix: 48 kHz, stereo, 24 bit                                                                   |
| `stem-<bus>.wav`                 | `stems`         | Each bus that sounds, at its level in the mix: they add up to it, but for its limiter             |
| `shots.csv`                      | `shot_list`     | A row per shot: number, name, scene, timecodes, frames, camera, transition, status, what it shows |
| `layers-<shot>.zip`              | `layers`        | An OpenEXR picture of every frame of the shot, and `shot.json` about them                         |
| `credits.txt`                    | `credits`       | Who made the film, its characters, and the makers and licences that are to be named               |

## Further work in other programs

A film is seldom finished in one program. Three things carry it on: the cut
([film.export_text](film-editing.md#files-for-other-programs)), a master, and the layers of shots.
It is a way out only: the edit takes still pictures and sounds, but no moving ones, so a shot that
was composited elsewhere is put into the film there, with the cut and the master.

### A master

`codec: "prores"` writes a MOV for editing and grading programs: every frame on its own, 10 bits a
colour, the mix as 24-bit PCM, and the timecode of the film, so that it falls into place beside the
cut. `video_quality` chooses the kind:

| `video_quality` | ProRes | A minute at 1080p, 24 frames a second, at most |
| --------------- | ------ | ---------------------------------------------- |
| `small`         | 422    | 0.95 GB                                        |
| `good`          | 422 HQ | 1.4 GB                                         |
| `best`          | 4444   | 2.1 GB                                         |

It holds the finished pictures, with look, titles and grain. They are made with 8 bits a colour and
dithered: that carries small corrections. Who wants to grade from the light itself takes the layer
`LIGHT`. Browsers do not play ProRes, so a master cannot be [published](#publishing). An ffmpeg
without `prores_ks` writes an MP4 instead, and the job says so in `warnings`.

### Layers

`layers` draws each shot of the export once more for a compositing program (Nuke, Fusion, After
Effects, Blender): one OpenEXR file per frame, in `layers-<shot>.zip`.

```json
{ "range": { "shots": ["2-080"] }, "layers": ["LIGHT", "DEPTH", "MATTES"] }
```

| Layer    | Channels                                | Holds                                                                                                                                                          | MB  |
| -------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| `LIGHT`  | `R`, `G`, `B`, `A` (half)               | The picture in linear light (Rec. 709), with motion blur and the blur of the lens, before exposure, look, grain and titles. Always there                       | 5   |
| `SHARP`  | `sharp.R`, `sharp.G`, `sharp.B` (half)  | The same without the two blurs                                                                                                                                 | 5   |
| `DEPTH`  | `Z` (float)                             | Metres from the plane of the camera; 10,000,000,000 where there is nothing                                                                                     | 4   |
| `NORMAL` | `N.X`, `N.Y`, `N.Z` (half)              | Where a surface faces, in the axes of the scene; 0, 0, 0 where there is nothing                                                                                | 2   |
| `MOTION` | `forward.u`, `forward.v` (half)         | How many pixels to the right and up a surface moves on the picture while the shutter is open                                                                   | 1   |
| `MATTES` | `CryptoObject…`, `CryptoAsset…` (float) | [Cryptomatte](https://github.com/Psyop/Cryptomatte): pick a thing and get its matte with soft edges; objects by name, and whole figures, props, sets by theirs | 1   |

The last column is what a layer takes in the file of a frame at 1920 × 1080 (two shots of a film,
measured). All six make about 18 MB a frame, 26 GB a minute, and drawing them takes as long as
drawing the film again: name the shots that need it in `range`. An export draws layers of 2,400
frames at most, takes no more of the disk than `EXPORT_MAX_MB` (20 GB; the job warns at once when
the layers will not fit), and stops when less than 2 GB are free. An archive has up to 4 GB; what
does not fit goes on in `layers-<shot>.2.zip`.

- **Blurs.** Depth, normals, motion and mattes have none: they show one moment, the middle of the
  open shutter, and fit `SHARP`. Composite with that, then blur the result by `MOTION` and `DEPTH`.
  In a film without motion blur, and in drafts, `MOTION` still counts the way of a shutter open for
  half a frame, or for `motion_blur_shutter` of the render settings.
- **Edges and the sky.** Where a pixel shows two things, depth, normals and motion are those of the
  nearer one, never a mean. `A` is 1 wherever the picture shows the world behind the scene. The
  matte of the sky, with soft edges, is what the mattes leave: 1 minus the sum of
  `CryptoObject00.g`, `CryptoObject00.a`, `CryptoObject01.g` and `CryptoObject01.a`.
- **Glass and air.** A pane counts in depth, normals and mattes from half its opacity up. Sprites
  (rain, sparks, fireflies), mist and beams of light are in the light only.
- **Numbers.** The first frame of a shot is 1001 as in other studios, `2-080.1001.exr`, also when
  only a part of the shot is exported. A shot in a transition has its frames of the transition too.
- **Shots without a camera**, which show a panel or a slate, have no layers.

`shot.json` in every archive says what belongs to the files: film, shot, rate and size, the layers,
the exposure and view transform the film applies to the light, and for each file the frame of the
film (`film_frame`) and of the scene (`scene_frame`), the lens (`lens_mm`, `sensor_mm`), its focus
and aperture where it blurs (`focus_m`, `f_stop`), and which part of a frame the shutter is open
(`shutter`, 0 without motion blur; `motion_shutter` for `MOTION`). The header of every file has the
same for programs that read it: `pinholeFocalLength`, `focus`, `aperture`, `shutterAngle`,
`framesPerSecond`, `chromaticities`, and the camera's matrices `worldToCamera` and `worldToNDC`.

The way back is [a shot finished elsewhere](film-editing.md#a-shot-finished-elsewhere): the files go
into a ZIP under the names they have and stand in for the drawn shot. With `shot.json` beside them
the film also knows what the shot showed when it was sent out (`shown`), and tells when that has
changed since.

### For a festival or a cinema

Every festival has a sheet that says what it takes. Read it before the film is made: an export
cannot change the picture rate, and a picture of another shape wants cameras that were placed for
it. What is chosen from is mostly a file like the MP4; what is shown is mostly a package for the
projector (DCP), which a laboratory, or the festival, makes from a master.

| What they ask for           | What to do                                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 24 pictures a second        | New projects have it. Another rate is set before the first key is                                                                                                                                                               |
| Flat (1.85) or Scope (2.39) | Set the size at the beginning, and cameras are placed for it: `set_scene_settings` with `resolution_x` 1998 and `resolution_y` 1080, or 2048 and 858. Later the export takes them as `width` and `height`                       |
| A master                    | `codec: "prores"`: 422 HQ, with the mix as 24-bit PCM at 48 kHz                                                                                                                                                                 |
| A sound for a large room    | `sound.mix_settings {"loudness": -27, "peak": -3}`, or what their sheet says. The -16 LUFS a film begins with are for the web, and too loud there                                                                               |
| Sound in 5.1                | A studio mixes it: give them `files: ["stems"]`, a file each for voices, music, effects and rooms                                                                                                                               |
| Subtitles of their own      | `subtitles: "FILES"` leaves the picture free of them                                                                                                                                                                            |
| Another language            | Keep it as another cut (`film.cut_save {"name": "Français"}`, `film.cut_use`). `film.export_text {"what": "SRT"}` gives the text to be translated, and `film.import_text {"what": "SUBTITLES", "text": …}` lays the translation |

What the editor does not make: the DCP itself, a mix for more than two loudspeakers, and subtitles
as a file for projectors.

## Pictures that are kept

A film is exported many times. The picture of a shot at a scene frame is kept on the server's disk
before titles, transitions and fades, twice: finished with its look, and as the light the renderer
drew, before any finish. The next export takes from there what it can:

- new titles, subtitles, sounds, transitions, fades, another order of the shots: no shot is drawn;
- another look (exposure, white balance, glow, lens, grade, grain, corrections): the kept light of
  every shot that has it is finished anew, at a few pictures a second instead of some seconds a
  picture, and gives the bytes that drawing it with that look gives;
- what of a look the renderer draws with the scene (`toon`, `outline`, `shafts`, `sky_shade`,
  `contact_shade`): its shots are drawn;
- a change in a shot: that shot is drawn;
- a frame that shows what another one shows, such as a held pose: it is drawn once;
- an export that stopped with its server goes on with what it had drawn.

`film_frames` keeps and finds the same pictures, so a look can be tried on single frames of a film
that is drawn already without waiting.

A picture is kept under a key made of everything it is drawn from: the scene as it is evaluated for
the shot at that frame (meshes, matrices, materials and the bytes of their images, lights, sprites,
the camera, the world), at every moment of a motion blur; the look; the size and quality; the
renderer's version. So it is found by what it shows, not by what was edited. An object that moves in
another shot, lies in another set or is hidden does not count. An object outside the camera's view
does, for its shadow may fall into it. So does a thing that begins to move at any time of the shot,
for all of its pictures: what stands still throws a wider shade from the sky than what moves
([film-look.md](film-look.md#shade-from-the-sky)). Moving grain differs from frame to frame, and a
held shot with grain is finished frame by frame; its place in the film does not count, only the
place in the shot.

Light is stored by its logarithm, in steps of 1/512 of a stop (0.14 %; a picture of 8 bits has steps
of about 1/40 of a stop in its middle), so a dark wall can be pulled up by three stops with twice
the contrast and differs nowhere by more than one step of 8 bits from the same wall drawn so. Every
picture is finished from light in these steps, also in the first export, in `film_frames` and in the
browser. With the light goes what a correction may ask for later: how far everything is, and which
things cover each pixel by how much ([film-look.md](film-look.md#corrections-with-a-place)). At 1280
× 720 the light of a picture takes 1 to 2 MB, the finished picture about 1 MB more: some 9 GB for
two and a half minutes that never stand still. Twice the pixels take about twice that.

The preview of the browser keeps light too: up to 512 MB in its own storage
(`3d-editor-film-light`), for the version of the editor that drew it, so that another look or
correction does not draw the frames anew, also after the page was loaded again. Making the film in
the browser keeps none.

| What            | How                                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where           | `<DATA_DIR>/film-cache/<project>`, one file per picture and one for its light; it can be deleted at any time                                                                                  |
| Sounds          | In `sounds` beside them, those made for the mix: 48 kHz, 4 bytes a sample; they count as pictures do                                                                                          |
| How much        | `FILM_CACHE_MB` (20480) for all projects; light is deleted first, then pictures, those used longest ago first, never during a film export; an export that fills all of it keeps no more light |
| Deleted project | Its pictures go within a quarter of an hour, or once no film is exported any more                                                                                                             |
| Off             | `FILM_CACHE_MB=0`                                                                                                                                                                             |
| Nearly full     | With less than 2 GB free on the disk no more pictures are kept, and the export says so                                                                                                        |
| New renderer    | A server with another renderer draws all pictures anew                                                                                                                                        |
| Damaged file    | Its picture is drawn again                                                                                                                                                                    |

`pictures` in the job's `film` counts them: `drawn`, `regraded` (finished with another look from
kept light), `kept` (found as they are) and `repeated` (frames that show the same as the frame
before them).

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
each part took in milliseconds: `plan`, `sound`, `picture`, `encode`, `layers`, `mux`, `check`,
`files`, and the sum over the render processes for `keys`, `drawing`, `grading` and
`drawing_layers`. Metrics, beside those of the video export: `film_pictures_total{source}` (`drawn`,
`regraded` or `kept`) and `film_picture_store_bytes`.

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

Another look, measured with two render processes at 1280 × 720 in `standard` on 4 cores that other
work kept busy too (load 10). Two shots of each of two scenes were exported, then again after the
look of both scenes had changed, and two of them once more with nothing changed:

|                             | Scene 2: 2 shots, 136 frames | Scene 8: 2 shots, 153 frames |
| --------------------------- | ---------------------------- | ---------------------------- |
| First export, drawn         | 18 min 26 s                  | 20 min 3 s                   |
| With another look, regraded | 2 min 42 s                   | 3 min 29 s                   |
| With nothing changed, kept  | 1 min 10 s                   |                              |

So a picture took 15 to 16 seconds of a process to draw and 2 to 3 to be given another look,
encoding, sound and file included. Ten of the regraded pictures, drawn afresh in another process,
were the same byte for byte. The light took 1.6 MB a picture and the finished picture 1.3 MB.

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
| The keys of a shot's picture and of its light                  | `packages/core/src/film/picture-key.ts`                                        |
| Light in 16 bits, with distances and things: `KeptLight`       | `packages/core/src/look/shot-light.ts`                                         |
| The light the browser's preview keeps                          | `apps/web/src/film/frames/light-store.ts`                                      |
| The kept pictures on disk and their clean-up                   | `apps/server/src/render/picture-store.ts`                                      |
| What a render process does: frames, the mix, the contact sheet | `apps/server/src/render/film.ts`                                               |
| Decoding of sound files                                        | `apps/server/src/video/sound-decode.ts`                                        |
| The run of an export                                           | `apps/server/src/video/film-exporter.ts`                                       |
| ffmpeg's command lines, the check                              | `apps/server/src/video/film-ffmpeg.ts`, `apps/server/src/video/film-check.ts`  |
| The film made in the browser                                   | `apps/web/src/film/deliver/browser-film.ts`, `apps/web/src/export/film-mux.ts` |
| Queue, status, resuming: `startFilm`                           | `apps/server/src/video/index.ts`                                               |

Whoever makes the picture of a shot depend on more of the project has two places to think of.
`pictureMoments` (`packages/core/src/look/picture.ts`) must name every scene frame a picture is
drawn from. What a look asks of the renderer goes through `drawnOptions` there, which is in the key
of the light. And what is not in the evaluated scene, the look or the options must go into the key;
`packages/core/test/film-picture-key.test.ts` changes every field of the scene's datablocks and
fails when a picture changes and its key does not.

A picture must also be the same whichever pictures its process drew before. The renderer keeps what
stands still for the next picture (the maps of the sky, what the sky shines on): only what the marks
of `skyCasters` (`packages/core/src/render/index.ts`) cover may go in, so plants without the wind
that bends them, in an order that no camera decides. `packages/core/test/look-sky-shade.test.ts`
draws the same frame alone and after others.

## Limits

- 100,000 frames at most in one export (69 minutes at 24 fps).
- 3840 × 2160 at most, in either direction.
- One stereo track at 48 kHz.
- In the browser the file is not checked, resumed or published, and it is encoded by the browser:
  its size and its last bit differ from the server's. It makes no masters and no layers.
- Layers are not kept for the next export, and an interrupted export draws them all again.
