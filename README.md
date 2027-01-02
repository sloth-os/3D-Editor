# 3D Editor

A collaborative, offline-capable 3D editor for the web, modeled on Blender's workflow, naming and
keymap. It covers mesh, curve and text modeling, modifiers, constraints, armatures with IK and
skinning, shape keys, particles, simulations of rigid bodies, cloth, ropes and water, procedural and
image materials, a physical sky and mist, keyframe animation with clips, drivers and F-curve
modifiers, and two renderers: real-time WebGL rasterization and a CPU path tracer that runs on
Web Workers in the browser or in render processes on the server. On top of it stands everything an
animated short needs: script, shots, characters that act and speak, sets, effects, the look of the
picture, sound, the cut and the finished file.

The editor is an installable PWA that works offline and saves to your browser or to WebDAV. Every
change syncs live to all devices that have the project open. AI agents can build, animate and
render whole scenes through the MCP endpoint, and the browser and server report telemetry so the
editor can be improved from real usage.

> **Scope, honestly.** Blender is the product of three decades of work. This project implements a
> broad subset of its modeling, rigging, animation, simulation and rendering features (listed area
> by area in [docs/features.md](docs/features.md)) on an architecture where every action is an
> operator in one registry: about 550 operators, shared by menus, hotkeys, the JavaScript console
> and MCP agents. Several areas are simpler than in Blender: there is no Edit Mode for curves in the
> viewport, bones have XYZ Euler rotations, fire and smoke are sprites, and the path tracer runs on
> CPUs only. Not implemented: geometry and shader node editors, the compositor, Grease Pencil,
> volumes of fluid and smoke, hair simulation, motion tracking, Python scripting and add-ons.

## Highlights

- **Blender-style interface** – 3D viewport with header menus, toolbar (T), sidebar (N) and
  navigation gizmo; outliner with rows for modifiers, constraints, particle systems and rigid
  bodies; a Properties editor with Blender's tabs (Render, Output, Scene, World, Object, Modifiers,
  Particles, Physics, Object Constraints, Object Data, Material); timeline, dope sheet, graph
  editor, clips, the edit, UV editor, info log and JavaScript console; twelve workspaces that follow
  the way a film is made, from Story to Deliver; Blender's keymap (G/R/S with axis constraints and
  numeric input, Tab, Shift+A, Ctrl+P, Shift+Ctrl+C, I, F12, numpad views…), F3 operator search,
  _Adjust Last Operation_ and _Repeat Last_ (Shift+R).
- **Modeling** – mesh primitives and 21 procedural generators (terrain, rock, tree, bush, grass,
  building, stairs, fence, column, arch, table, chair, gear, spring, wheel, pipe…); Edit Mode
  with vertex/edge/face selection and mesh tools (extrude, inset, bevel, loop cut, subdivide,
  bridge, spin, merge, dissolve, symmetrize, separate…); Bezier, NURBS and poly curves with bevel,
  extrusion, fill and bevel objects; text objects with a built-in font; 35 modifier types,
  including Subdivision Surface, Boolean, Bevel, Array, Mirror, Screw, Solidify, Shrinkwrap,
  Curve and Armature; sculpt and vertex paint modes; UV projections.
- **Rigging and constraints** – armatures with bone chains, IK with pole targets, bone
  constraints, automatic (bone heat) and envelope weights, vertex groups, the Armature modifier
  with linear or dual-quaternion skinning, and shape keys; 16 object constraint types (Track To,
  Child Of, Follow Path, Copy and Limit constraints…) evaluated in dependency order, where
  constraints on a dependency cycle are skipped and reported.
- **Particles, instancing and physics** – collection instances; particle systems that scatter
  objects or collections over a surface (vertex group density, minimum distance, random size and
  rotation), drawn and rendered as instances; rigid bodies (active, passive or animated; seven
  collision shapes) with a cached, deterministic simulation that can be baked to keyframes.
- **Look development** – Principled-style materials (base color, metallic, roughness, IOR,
  transmission, emission, alpha, coat, sheen, normal maps) with image textures or procedural
  textures (noise, Voronoi, checker, gradient, wave, brick, marble, wood, magic) on six channels,
  and 33 material presets; point, sun, spot and area lights in Blender's units, with area light
  shapes; cameras with depth of field (rendered by the path tracer and in film pictures); a studio
  environment, an analytic sky with seven presets, and mist.
- **Rendering** – Wireframe, Solid, Material Preview and Rendered viewport shading (WebGL). F12
  renders with WebGL or with the path tracer (Principled BSDF, next-event estimation with
  multiple importance sampling, depth of field, sky and environment lighting, a denoiser, AgX,
  Filmic, ACES and Khronos PBR Neutral view transforms) on a pool of Web Workers; Ctrl+F12 renders
  the frame range to an animated PNG or GIF. The WebGL renders use the path tracer's light units
  and view transforms, so a quick preview has the brightness and look of the final render. The
  server path traces in render processes of its own for MCP agents and the REST API.
- **Animation** – keyframes on object, bone, material, light, camera, world, shape key and curve
  properties; Bezier curves with handles to drag, linear and constant interpolation and easing;
  constant, linear and cyclic extrapolation; clips on tracks that blend; Pose Mode with a library of
  poses; follow-through, planted feet, recorded movement; scripted drivers in a sandboxed
  Python-like expression language; F-curve modifiers (Noise, Stepped, Generator, Limits, Envelope);
  camera turntables and visual-transform baking; timeline, dope sheet, graph editor and clips.
- **Scene tools** – measure, ray cast and scene statistics; align, distribute, set dimensions,
  look at, drop to ground, snap to surface, array placement and scatter on surface.
- **Files** – import and export glTF 2.0 (`.glb`/`.gltf`), OBJ, STL and PLY, import FBX with
  skeletons, blend shapes and takes. The glTF exporter writes the hierarchy, materials (procedural
  textures baked to images), cameras, lights, instances and the animation sampled per frame, with
  skins and morph targets.
  <!-- re-check: gltf-export (matched packages/core/src/io/gltf-export.ts on 2026-12-25) -->
- **Director's desk** – previs for AI video: a set with a sky sun, rigged mannequin actors (people
  and eleven animals) that walk, run, sit, gesture, hold props and ride, physics presets (drop,
  throw, push, bake), kites and balloons on strings in seeded wind, vehicles with turning wheels,
  and shots (a camera and a range of frames each) solved from a shot description (framing, angle,
  height, lens, planned screen layout), with 20 camera moves and continuity checks (the 180° line,
  subjects out of frame, jump cuts…); a Director workspace with a shot list, an inspector, an actor
  panel and a sequence strip. See [docs/director-desk.md](docs/director-desk.md).
- **Video export** – the shots (or a frame range) rendered with shadows and ambient occlusion: an
  H.264 sequence, one frame-exact clip per shot, posters, a contact sheet, depth, normal, mask,
  edge and pose passes, and a manifest with camera and subject tracks. Render › Export Video…
  exports on your device (render workers and WebCodecs in the browser, no server needed, offline
  too); the server exports with ffmpeg as background jobs (MCP, REST, and the window's second
  choice). See [docs/video-export.md](docs/video-export.md).
- **Animated films** – a short from the script to the file, all of it operators; one call makes a
  film of a minute to begin with (`film.quickstart`). A screenplay in Fountain, broken down into
  scenes, roles and lines; storyboards; a camera plan with everybody on their marks; 27 ready
  characters, people and creatures, and any other from a few numbers, with faces, hands, hair,
  clothes and a costume for each scene; figures from Mixamo, VRoid or Ready Player Me that act like
  them; 14 kinds of places in 60 variants with hours, weather and light that sets itself; 87 ready
  movements, 16 ways to walk and stand, motion capture from BVH and FBX files, and `film.perform`,
  which acts what the script says with voices, moving lips, gestures on the words that carry a line,
  and hair and coats that swing, and plays a line anew as it is told to; fire, rain, snow, clouds,
  sea, cloth, ropes, swarms, crowds, lightning and things that break; motion blur, focus, soft
  shadows, reflections, beams of light, ink lines and 22 finished looks; spoken lines, a score and
  sound effects made without any recording, or lines recorded from people, and a mix at the right
  loudness; an edit timeline that plays the film with its sound; the rhythm of the cut in numbers,
  and cut lists for other programs; checks that say what is wrong and what mends it. See
  [docs/film.md](docs/film.md).
- **Film export** – the whole film as one file with picture and sound: transitions, titles, mix and
  subtitles, made by the server (MCP, REST) or by the browser itself. The server keeps the pictures
  between exports, so a changed title or a new mix takes seconds. For editing, grading and
  compositing elsewhere: a ProRes master with timecode, and shots as OpenEXR layers (linear light,
  depth, normals, motion, Cryptomatte). See [docs/film-export.md](docs/film-export.md).
- **Model store** – 173 original procedural models (furniture, props, food, nature, buildings,
  street, sports, vehicles, people and animals) and, through the server, the Khronos glTF samples,
  Poly Haven, Sketchfab, Poly Pizza and your own JSON catalogs: searched lazily, downloaded and
  cached on insert, scaled to real size on the ground, with their licence recorded; an Asset
  Browser with drag and drop. See [docs/model-store.md](docs/model-store.md).
- **Library** – characters, whole sets, props, effects, light and looks kept for every project, with
  pictures and tags; things brought in from another project or a project file, and brought up to
  date later without losing their acting; a whole project as one file. See
  [docs/library.md](docs/library.md).
- **Staging from a brief** – a host's scene told in words (the cast, the props and the shots of the
  desk embed protocol's `SceneBrief`) staged as a project with its set, actors, props and solved
  cameras, brought up to later briefs while keeping hand edits, with per-shot results (frames, lens,
  move, blocking line, plan check, issues) for the host's prompts. See
  [docs/director-desk.md](docs/director-desk.md#staging-from-a-brief) and
  [docs/embedding.md](docs/embedding.md).
- **Embeddable desk** – `desk.html`, the Director workspace for another web application to frame
  (such as the AI video studio rideo): the host sends a brief over the desk embed protocol, the
  person stages and directs it, and **Send** renders every shot's reference clips in the browser
  and hands them to the host with the scene's state to keep. No server, no account, offline once
  loaded; each host's scenes kept apart in the browser; headers for cross-origin isolated hosts
  (`DESK_EMBED_ORIGINS`, `DESK_EMBED_COEP`). See [docs/embedding.md](docs/embedding.md).
- **Offline PWA** – installable, works without a network after the first visit.
- **Storage** – browser (IndexedDB) by default; WebDAV when configured (on the server or in the
  browser), with CRDT merge-saving so concurrent devices never overwrite each other.
- **Real-time collaboration** – every change syncs to all devices with the project open (Yjs
  CRDT over WebSockets, plus BroadcastChannel between tabs); presence avatars, remote selections,
  "follow" another user's view; per-user undo. The server keeps earlier versions of a project:
  compare, restore, or take single things back.
- **AI agents (MCP)** – a `/mcp` Streamable HTTP endpoint with 59 tools to manage projects, inspect
  scenes (`get_scene`, `get_object` and `get_mesh_data` report evaluated values and evaluation
  problems, `get_instances` where scattered instances are), run any operator (`run_operator`, or
  `batch` for many in one undo step), edit meshes, set materials, modifiers, keyframes and scene
  settings, import and export files, render images or animations (`render_image`, `render_animation`
  with contact sheets, GIF and APNG), export videos (`export_video`), make films (`film_overview`,
  `film_frames`, `film_listen`, `film_check`, `film_export`), insert store models
  (`store_search`, `store_add`), reuse what was made before (`library_list`, `library_add`,
  `library_save`, `library_remove`), stage a host's scene brief (`desk_stage_brief`,
  `desk_shot_results`) and hand the embedded desk its state (`desk_state_export`,
  `desk_state_import`), and drive the live editor UI. [`scripts/mcp.mjs`](scripts/mcp.mjs) is a small
  CLI and module client. See [docs/mcp.md](docs/mcp.md) and the
  [guide for AI agents](docs/agent-guide.md).
- **Observability** – browser and server OpenTelemetry traces/metrics/logs, Prometheus
  `/metrics`, structured logs, health checks, and a Grafana dashboard. See
  [docs/observability.md](docs/observability.md).

## Examples

Each project in [`examples/`](examples) – a short film with sound and five scenes – was built from
scratch by an AI agent working only through the MCP server, with the same tools any external agent
gets. The build is reproducible: run against a server, an example's `build.mjs` deletes and
recreates its project, builds the whole scene and writes its renders next to itself (`--export-only`
writes the glTF export `scene.glb` instead; each script's header lists its modes). Building a scene
is quick; the path-traced renders take most of the time. The [examples index](examples/README.md)
describes what each project shows, which editor features and MCP tools it uses, and how to rebuild
it.

```bash
npm start &                                   # or any running server
MCP_URL=http://127.0.0.1:8080/mcp node examples/lighthouse-cove/build.mjs
```

| Picture                                                                                                                                                                 | Project                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a href="examples/small-lights/poster.jpg"><img src="examples/small-lights/poster.jpg" alt="Small Lights: a girl among fireflies at night" width="360"></a>             | **Small Lights** – an animated short film of 2 minutes and 27 seconds, from its screenplay to the MP4: characters who act and speak, six places, 34 shots, sea, storm and fireflies, light and looks, sound design, a composed score and a mix. [README](examples/small-lights/README.md) · [build.mjs](examples/small-lights/build.mjs)                                  |
| <a href="examples/lighthouse-cove/render.png"><img src="examples/lighthouse-cove/render.png" alt="Lighthouse Cove: island with a lighthouse at dusk" width="360"></a>   | **Lighthouse Cove** – a rocky island at dusk: sculpted terrain, a lighthouse whose beams are turned by a driver, a generated cottage, a curve-swept path, scattered trees, rocks and grass, sky and mist. [README](examples/lighthouse-cove/README.md) · [build.mjs](examples/lighthouse-cove/build.mjs)                                                                  |
| <a href="examples/clockwork-orrery/render.png"><img src="examples/clockwork-orrery/render.png" alt="Clockwork Orrery: brass orrery on a marble plinth" width="360"></a> | **Clockwork Orrery** – a brass orrery whose planets and meshing gear train are all turned by drivers from one keyframed master channel, with a moon riding a Follow Path constraint, in a seamless loop. [README](examples/clockwork-orrery/README.md) · [build.mjs](examples/clockwork-orrery/build.mjs)                                                                 |
| <a href="examples/robot-workcell/render.png"><img src="examples/robot-workcell/render.png" alt="Robot Workcell: palletizing robot cell" width="360"></a>                | **Robot Workcell** – a palletizing robot: an armature rig with a three-bone IK chain (per-bone IK locks and limits) and bone-parented parts, a gripper shape key, a crate carried by an animated Child Of constraint, and a conveyor and pallets built with Array modifiers. [README](examples/robot-workcell/README.md) · [build.mjs](examples/robot-workcell/build.mjs) |
| <a href="examples/domino-cascade/render.png"><img src="examples/domino-cascade/render.png" alt="Domino Cascade: marble chute and dominoes" width="360"></a>             | **Domino Cascade** – rigid-body physics: a glass marble rolls down a chute swept from a bevel-object curve and topples 60 dominoes; the script checks the simulation, then bakes it to keyframes. [README](examples/domino-cascade/README.md) · [build.mjs](examples/domino-cascade/build.mjs)                                                                            |
| <a href="examples/product-shot/render.png"><img src="examples/product-shot/render.png" alt="Product Shot: perfume bottle on a marble plinth" width="360"></a>           | **Product Shot** – a perfume bottle revolved from curve profiles with the Screw modifier, a curve and text label, material presets, four area lights and a spot, depth of field and a turntable animation. [README](examples/product-shot/README.md) · [build.mjs](examples/product-shot/build.mjs)                                                                       |

## Quick start

### Docker

```bash
docker run -d -p 8080:8080 -v editor-data:/data ghcr.io/sloth-os/3d-editor:latest
```

Open http://localhost:8080. To serve it under a path of another site (`https://example.com/3d/`)
behind Caddy, nginx or Apache httpd, see [serving under a subpath](docs/subpath.md). Images are
published for `linux/amd64`, `linux/arm64` and `linux/arm/v7`. The image stores projects on disk in
`/data` and includes ffmpeg for the server's video exports, which adds about 130 MB to it (Alpine's
ffmpeg and about 100 libraries). An image without them builds with
`docker build --build-arg WITH_FFMPEG=0 .`; its `/api/config` then reports
`features.videoExport: false` and the server refuses exports with `FFMPEG_UNAVAILABLE` (browsers
still export on their device).

[`docker-compose.yml`](docker-compose.yml) adds an optional WebDAV server and an observability
stack (OpenTelemetry Collector, Jaeger, Prometheus, Grafana). To store projects in the bundled
WebDAV server, uncomment the `WEBDAV_*` variables of the `editor` service; to send telemetry to
the bundled collector, set `OTEL_EXPORTER_OTLP_ENDPOINT`:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318 \
  docker compose --profile webdav --profile observability up -d
```

### From source

Requires Node.js ≥ 22.12.

```bash
npm ci
npm run build          # the PWA, the server bundle and its render worker
npm start              # http://localhost:8080
```

Development (hot reload; the Vite dev server proxies API/sync/MCP to the Node server):

```bash
npm run dev:server     # terminal 1, port 8080
npm run dev            # terminal 2, http://localhost:5173
```

## Configuration (server environment variables)

| Variable                                           | Default                                                                                             | Description                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT` / `HOST`                                    | `8080` / `0.0.0.0`                                                                                  | Listen address                                                                                                                                                                                                                                                                                                                                                        |
| `BASE_PATH`                                        | the root                                                                                            | The path the editor is served under (`/3d`, at most 256 characters), removed from the paths of requests that carry no `X-Forwarded-Prefix` (a proxy that strips the prefix sends that header, one that keeps it must not); a proxy that keeps the prefix needs it, and it is safe with either; requests without the prefix still work; see [subpath](docs/subpath.md) |
| `PUBLIC_DIR`                                       | the built web app                                                                                   | Directory with the PWA build, read when each request comes: a new build placed there is served without a restart, once the server has started with a build there (one started without one serves the API only until it is restarted)                                                                                                                                  |
| `DATA_DIR`                                         | `./data` (`/data` in Docker)                                                                        | Disk persistence location; setting it selects disk persistence                                                                                                                                                                                                                                                                                                        |
| `SYNC_PERSISTENCE`                                 | `webdav` if `WEBDAV_URL` is set, else `disk` if `DATA_DIR` is set (always in Docker), else `memory` | Where live projects are persisted: `memory` (lost on restart), `disk`, `webdav`; logged at startup and shown by the MCP `get_project` tool                                                                                                                                                                                                                            |
| `PERSIST_DEBOUNCE_MS`                              | `1500`                                                                                              | Delay before a changed project is saved. While edits keep coming, a save still happens at the latest 10× this delay (at least 5 s) after the first unsaved change: 15 s by default                                                                                                                                                                                    |
| `ROOM_IDLE_TTL_SECONDS`                            | `3600`                                                                                              | Unload idle projects after this time                                                                                                                                                                                                                                                                                                                                  |
| `SHUTDOWN_TIMEOUT_SECONDS`                         | `9`                                                                                                 | Longest a shutdown (SIGTERM, SIGINT) takes before the server exits, naming unsaved projects; saves get 2 s less (half below 4 s). Set it below the stop timeout: Docker's 10 s (`docker stop -t`), Kubernetes' `terminationGracePeriodSeconds` (30 s)                                                                                                                 |
| `WEBDAV_URL`, `WEBDAV_USERNAME`, `WEBDAV_PASSWORD` | –                                                                                                   | Server-side WebDAV storage                                                                                                                                                                                                                                                                                                                                            |
| `WEBDAV_BASE_PATH`                                 | `/3d-editor`                                                                                        | Folder for projects on WebDAV                                                                                                                                                                                                                                                                                                                                         |
| `WEBDAV_PROXY`                                     | `true` when WebDAV is set                                                                           | Expose `/dav` so browsers store projects in WebDAV without CORS or credentials                                                                                                                                                                                                                                                                                        |
| `AUTH_TOKEN`                                       | –                                                                                                   | Require `Authorization: Bearer <token>` (or `?token=`) on `/api`, `/sync`, `/dav`, `/mcp` and `/otlp`: on the routes that serve them, whatever the encoding of the request path; the `/dav` proxy passes neither on to the WebDAV server (it leaves `token` pairs out of a request's query, a `Destination`'s and those of the resource tags of an `If` header)       |
| `MCP_ENABLED`, `MCP_TOKEN`                         | `true`, –                                                                                           | MCP endpoint toggle, and a token accepted on the `/mcp` route only, whatever the encoding of the request path (in addition to `AUTH_TOKEN`)                                                                                                                                                                                                                           |
| `MCP_UNDO_STEPS`                                   | `100`                                                                                               | Undo steps kept for each MCP agent (session or agent id) in each project (1–10000); older steps are dropped and what they kept is freed                                                                                                                                                                                                                               |
| `MCP_UNDO_MEMORY_MB`                               | `64`                                                                                                | Replaced or deleted data each MCP agent's undo history keeps per project, in MB (167 bytes more per value); older steps are dropped beyond it, never the newest. It counts in the project's memory limit and is freed when the session or agent id ends                                                                                                               |
| `RENDER_WORKERS`                                   | CPU cores, at most 8                                                                                | Render processes for server-side path tracing, animation renders and exports (one more starts on demand for quick raster renders and exports); `0` renders in the server's own process. Each keeps its own copy of the scene, so this also bounds memory                                                                                                              |
| `RENDER_WORKER_NICE`                               | `10`                                                                                                | CPU priority (nice value 0–19) of the render processes on Linux, so the server's own process (HTTP, sync, MCP, health checks) and its garbage collector get the CPU first; `0` keeps the server's priority. No effect on macOS or Windows                                                                                                                             |
| `RENDER_WORKER_MEMORY_MB`                          | Node's default (2096 MB with 16 GB of memory)                                                       | JavaScript heap limit of each render process in MB (at least 64). A render or export that needs more fails with code `OUT_OF_MEMORY` (REST: status 507); the server keeps running and starts a new render process for the next one                                                                                                                                    |
| `FFMPEG_PATH`                                      | `ffmpeg`                                                                                            | The ffmpeg program of video exports: a name on the `PATH` or a file path. Without it the server has no video export                                                                                                                                                                                                                                                   |
| `EXPORT_DIR`                                       | `<DATA_DIR>/exports`                                                                                | Where video exports are written                                                                                                                                                                                                                                                                                                                                       |
| `EXPORT_MAX_MB`, `EXPORT_TTL_HOURS`                | `20480`, `168`                                                                                      | Disk space all video exports may take, in MB, and how many hours finished exports are kept                                                                                                                                                                                                                                                                            |
| `HISTORY`                                          | `true`                                                                                              | `false` (or `off`) keeps no earlier versions of projects (docs/storage-and-sync.md "Versions")                                                                                                                                                                                                                                                                        |
| `HISTORY_MB`                                       | `1024`                                                                                              | Most megabytes of earlier versions kept of each project; the oldest unnamed ones go first                                                                                                                                                                                                                                                                             |
| `EXPORT_MAX_QUEUED`                                | `8`                                                                                                 | Video exports that may wait to start; more are refused with code `QUEUE_FULL`                                                                                                                                                                                                                                                                                         |
| `FILM_CACHE_MB`                                    | `20480`                                                                                             | Disk space the pictures of films kept between [film exports](docs/film-export.md#pictures-that-are-kept) may take, in MB; those used longest ago are deleted first, `0` keeps none                                                                                                                                                                                    |
| `MOVIES_MB`                                        | `20480`                                                                                             | Disk space the [moving pictures](docs/storage-and-sync.md#moving-pictures) brought into films may take, in MB; more are refused with code `MOVIES_FULL`, `0` takes none in                                                                                                                                                                                            |
| `STORE_PROVIDERS`                                  | `builtin,khronos,polyhaven,sketchfab,polypizza` (and `catalog` with catalog URLs)                   | Model store providers, in search order                                                                                                                                                                                                                                                                                                                                |
| `SKETCHFAB_TOKEN`, `POLYPIZZA_API_KEY`             | –                                                                                                   | Keys of the Sketchfab (needed for downloads) and Poly Pizza model store providers                                                                                                                                                                                                                                                                                     |
| `STORE_CATALOG_URLS`                               | –                                                                                                   | Comma-separated URLs of JSON model catalogs (the `catalog` provider)                                                                                                                                                                                                                                                                                                  |
| `MODEL_CACHE_DIR`, `MODEL_CACHE_MAX_MB`            | `<DATA_DIR>/model-cache`, `2048`                                                                    | Cache of downloaded store models and thumbnails, and its size in MB (the least recently used are dropped first)                                                                                                                                                                                                                                                       |
| `STORE_FETCH_TIMEOUT_MS`                           | `20000`                                                                                             | Timeout of each request to a model store provider                                                                                                                                                                                                                                                                                                                     |
| `NODE_USE_ENV_PROXY`                               | –                                                                                                   | `1` behind a proxy (Node.js 22.21 or later, as in the Docker image): every outgoing request (model store, WebDAV, OTLP) then goes through `HTTP_PROXY` / `HTTPS_PROXY`; list hosts to reach directly (`WEBDAV_URL`, the OTLP collector) in `NO_PROXY`                                                                                                                 |
| `TELEMETRY_ENABLED`                                | `true`                                                                                              | Accept browser telemetry at `/otlp/v1/*`                                                                                                                                                                                                                                                                                                                              |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                      | –                                                                                                   | Export server and browser telemetry to an OTLP/HTTP collector                                                                                                                                                                                                                                                                                                         |
| `OTEL_EXPORTER_OTLP_HEADERS`                       | –                                                                                                   | Extra headers for OTLP requests (`key1=value1,key2=value2`)                                                                                                                                                                                                                                                                                                           |
| `OTEL_SERVICE_NAME`                                | `3d-editor-server`                                                                                  | Service name of the server's telemetry                                                                                                                                                                                                                                                                                                                                |
| `LOG_LEVEL`                                        | `info`                                                                                              | pino log level (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`)                                                                                                                                                                                                                                                                                         |
| `CORS_ORIGINS`                                     | –                                                                                                   | Comma-separated origins (or `*`) allowed to call the server from other sites                                                                                                                                                                                                                                                                                          |
| `DESK_EMBED_ORIGINS`                               | `*`                                                                                                 | Comma-separated origins that may frame the embeddable desk (`desk.html`): its `frame-ancestors`; `*` any site, also `https://*.example.com`, `'self'`, `'none'`; a value that cannot be an origin (a path, an IPv6 address) stops the server at startup                                                                                                               |
| `DESK_EMBED_COEP`                                  | `require-corp`                                                                                      | `Cross-Origin-Embedder-Policy` of the desk page and the built scripts: `require-corp`, `credentialless` or `off` (see [embedding](docs/embedding.md))                                                                                                                                                                                                                 |
| `APP_VERSION`                                      | the package version                                                                                 | Version reported by `/healthz` and in logs; also part of the key of the server's built-in model thumbnail cache, so a server of another version renders those thumbnails again ([model store](docs/model-store.md#thumbnails))                                                                                                                                        |

Client tools read their own variables: `scripts/mcp.mjs` uses `MCP_URL` (default
`http://127.0.0.1:8080/mcp`), `MCP_TOKEN` and `MCP_AGENT_ID` (the undo history it shares between
calls), and the Vite dev server proxies to `EDITOR_SERVER_URL` (default `http://127.0.0.1:8080`).

## Testing

```bash
npm run test:unit         # core, web and server unit tests (Vitest)
npm run test:coverage     # the same with coverage
npm run test:integration  # server + real WebSocket clients + real MCP client + real WebDAV server
npm run test:e2e          # Playwright: 89 tests in 24 specs; production builds (`npm run build` first), Chromium, WebDAV, MCP
npm run test:all          # unit, integration and e2e
npm run lint && npm run format:check && npm run typecheck
```

CI runs lint, the format check, the type check and the unit tests with coverage, the integration
tests, and the e2e tests against a production build on pushes to `main`, on every pull request and
on manual runs; the Docker workflow builds and smoke-tests the image and publishes multi-arch
images to GHCR on `main` and version tags.

## Documentation

- [Feature matrix vs. Blender](docs/features.md)
- [Modelling by hand](docs/modelling.md): the tools of Edit Mode and their parameters, with an example
- [Architecture](docs/architecture.md)
- [Storage, offline and sync](docs/storage-and-sync.md)
- [Things from other projects, and a library of your own](docs/library.md)
- [MCP / AI agents](docs/mcp.md)
- [Building projects through MCP: a guide for AI agents](docs/agent-guide.md)
- [The director's desk](docs/director-desk.md), [video export](docs/video-export.md),
  [model store](docs/model-store.md) and [embedding the desk](docs/embedding.md)
- [Making an animated film](docs/film.md): [the edit](docs/film-editing.md),
  [animation](docs/film-animation.md), [characters](docs/film-characters.md),
  [sets and light](docs/film-sets.md), [textures](docs/film-textures.md),
  [effects](docs/film-effects.md), [the look](docs/film-look.md), [sound](docs/film-sound.md),
  [the finished file](docs/film-export.md) and [the interface](docs/film-interface.md)
- [Serving under a subpath](docs/subpath.md) behind a reverse proxy
- [Observability](docs/observability.md)
- [Example projects](examples/README.md)

## License

GPL-3.0-only — see [LICENSE](LICENSE).
