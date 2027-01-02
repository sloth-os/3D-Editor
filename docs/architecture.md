# Architecture

```
┌───────────────────────────────── Browser (PWA) ─────────────────────────────────┐
│  Preact UI ── operator registry ── SceneDoc (Yjs CRDT) ── SceneEvaluator        │
│  keymap, menus,     │                  │                      │                 │
│  F3, console     undo manager      y-indexeddb (always)    three.js viewport    │
│                  (own changes)     WebDAV merge-sync (opt)                      │
│                                    SyncProvider (WebSocket + BroadcastChannel)  │
│  render workers (Web Workers): path tracing, APNG/GIF encoding, thumbnails      │
│  telemetry ──────────────────┐                                                  │
└──────────────────────────────┼───────────────────┬──────────────────────────────┘
                               │ OTLP/JSON         │ binary Yjs protocol + RPC
┌──────────────────────────────▼───────────────────▼──────────────────────────────┐
│ Node server (Fastify): static PWA · /sync rooms (Yjs) · /mcp (AI agents)        │
│ /api (projects, export, render.png) · /dav WebDAV proxy · /otlp · /metrics      │
│ render processes (forked): path tracing, CPU rasterizer, encoders, export       │
│ persistence: memory | disk | WebDAV (CRDT merge, If-Match)                      │
└──────┬──────────────────────────────────────────────────────────────────────────┘
       ▼
  WebDAV server (Nextcloud, rclone, Apache…)       OTel Collector → Jaeger / Prometheus / Grafana
```

The same TypeScript core runs in the browser, in the browser's render workers, on the server and
in the server's render processes: the document model, the operators, scene evaluation, both
renderers and the importers/exporters are isomorphic (no DOM, no Node APIs).

## Packages

| Package         | Purpose                                                                                                                                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Isomorphic TypeScript: math, mesh kernel, document model, operators, modifiers, curves and text, constraints, armatures, instancing, physics, materials, animation, scene evaluation, generators, CPU rasterizer and path tracer, import/export, sync protocol, WebDAV client and project store |
| `apps/web`      | The PWA: Preact UI, three.js viewport, interaction, browser render workers, persistence, sync, telemetry, service worker, the embeddable desk page (`desk.html`)                                                                                                                                |
| `apps/server`   | Fastify server: hosts the PWA, real-time sync hub, MCP endpoint, REST API, render processes, WebDAV proxy, telemetry ingestion, Prometheus metrics                                                                                                                                              |
| `e2e`           | Playwright tests against the production builds, a real WebDAV server and real MCP clients                                                                                                                                                                                                       |
| `scripts`       | `mcp.mjs`, a small MCP client (CLI and module) used by the [example projects](../examples)                                                                                                                                                                                                      |

### Where each subsystem lives

| Subsystem                                                                                                                                                                             | Location                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Vectors, matrices, quaternions                                                                                                                                                        | `packages/core/src/math`                                      |
| Mesh kernel: topology, normals, triangulation, UV projections, sculpt and paint dabs, shape key blending, edit operations                                                             | `packages/core/src/mesh` (edit operations in `mesh/ops`)      |
| Document model: `SceneDoc`, datablock types and defaults                                                                                                                              | `packages/core/src/doc`                                       |
| Operator registry and all built-in operators                                                                                                                                          | `packages/core/src/operators`                                 |
| Modifier registry and the 35 modifier types                                                                                                                                           | `packages/core/src/modifiers`                                 |
| F-curves, F-curve modifiers, drivers and their expression language, animatable data paths                                                                                             | `packages/core/src/anim`                                      |
| Splines (Bezier, NURBS), curve-to-mesh (bevel, extrude, fill), built-in font, text layout, paths                                                                                      | `packages/core/src/curve`                                     |
| Constraint catalogue and schemas, solvers, dependency graph, baking                                                                                                                   | `packages/core/src/constraints`                               |
| Armatures: pose evaluation, IK (FABRIK), bone constraints, skinning, automatic weights                                                                                                | `packages/core/src/armature`                                  |
| Collection instances and particle systems: distribution, expansion, export items                                                                                                      | `packages/core/src/instancing`                                |
| Rigid bodies: shapes, broad and narrow phase, solver, simulation cache                                                                                                                | `packages/core/src/physics`                                   |
| Procedural textures, material presets, surface sampling, generated coordinates                                                                                                        | `packages/core/src/material`                                  |
| Per-frame state and scene evaluation (`FrameState`, `SceneEvaluator`)                                                                                                                 | `packages/core/src/eval`                                      |
| CPU rasterizer, sky, environment lighting, animation encoders (GIF, APNG, contact sheets)                                                                                             | `packages/core/src/render`                                    |
| Path tracer: scene compiler, BVH, BSDF, lights, integrator, film, denoiser, display                                                                                                   | `packages/core/src/render/pathtrace`                          |
| Procedural generators and spatial queries (ray casts, drops, distances)                                                                                                               | `packages/core/src/generate`                                  |
| glTF, OBJ, STL, PLY import and export, FBX import (`io/fbx`); procedural texture baking                                                                                               | `packages/core/src/io`                                        |
| Sync protocol, WebDAV client, project store                                                                                                                                           | `packages/core/src/sync`, `packages/core/src/storage`         |
| UI: layout, outliner, Properties tabs, dope sheet, timeline, dialogs                                                                                                                  | `apps/web/src/ui`                                             |
| Keymap, menus, UI-only operators, operator runner, RPC handler                                                                                                                        | `apps/web/src/editor`                                         |
| three.js viewport: scene mirroring, materials and procedural GLSL, sky and world environment, colour management, glass layers, sun shadow fitting, picking, modal transforms, brushes | `apps/web/src/viewport`                                       |
| Browser rendering: worker pool, progressive path tracing, animation rendering                                                                                                         | `apps/web/src/render`                                         |
| Project session, local index, WebDAV storage, sync provider, telemetry, PWA                                                                                                           | `apps/web/src/project`, `storage`, `sync`, `telemetry`, `pwa` |
| Server app, configuration, authentication                                                                                                                                             | `apps/server/src/app.ts`, `config.ts`, `auth.ts`              |
| Sync rooms, unique project names and persistence                                                                                                                                      | `apps/server/src/sync`, `apps/server/src/persistence`         |
| MCP tools, instructions, scene summaries, operator groups, editor commands, bounded undo histories                                                                                    | `apps/server/src/mcp`                                         |
| Render processes (renders and exports), their CPU priority, the server's memory checks                                                                                                | `apps/server/src/render`                                      |
| REST API, WebDAV proxy, observability                                                                                                                                                 | `apps/server/src/api`, `dav`, `observability`                 |
| Director's desk: shots and their timing, camera solver, plan fitting, the 180° line, camera moves, continuity checks, set builder, brief staging, SceneBlocking import and export     | `packages/core/src/desk`                                      |
| Actors: mannequin rigs, poses, gaits, locomotion, holding and riding, keypoints                                                                                                       | `packages/core/src/desk/characters`                           |
| Physics presets: start frames, drop, throw, push, bake, kites and balloons, vehicles                                                                                                  | `packages/core/src/desk/physics`                              |
| Library units: the unit file, extraction, insertion, updates, adoption, Make local                                                                                                    | `packages/core/src/desk/units`                                |
| Built-in model catalog, catalog search, store inserts, framing of the built-in thumbnails                                                                                             | `packages/core/src/store`                                     |
| Director workspace, Asset Browser, Export Video window, Follow Shots                                                                                                                  | `apps/web/src/ui/director`, `ui/assets`, `viewport`           |
| Embeddable desk: its page, the host protocol and bridge, the desk state, the staging worker, its export, library units, the Library tab                                               | `apps/web/src/embed`, `apps/server/src/desk-embed.ts`         |
| Video export of server and browser: parameters, plan, desk frames, passes, frame loop, manifest, estimates                                                                            | `packages/core/src/export`                                    |
| Browser video export: render workers, WebCodecs encoders, MP4/WebM muxing, files, memory plan                                                                                         | `apps/web/src/export`                                         |
| Built-in thumbnails in the browser: thumbnail workers, queue, IndexedDB cache                                                                                                         | `apps/web/src/assets/thumbnails`                              |
| Film ([film.md](film.md)): script, film time, the edit's strips, titles, checks, edit lists                                                                                           | `packages/core/src/film`                                      |
| Film: sounds, voices, music, the mix and its loudness                                                                                                                                 | `packages/core/src/audio`                                     |
| Film: animation clips, motion capture, retargeting                                                                                                                                    | `packages/core/src/clips`                                     |
| Film: characters with faces, hair and clothes, their expressions and speech                                                                                                           | `packages/core/src/character`                                 |
| Film: effects (particles, weather, cloth, water, fire, destruction, crowds)                                                                                                           | `packages/core/src/fx`                                        |
| Film: the finished picture of a shot, looks and grades                                                                                                                                | `packages/core/src/look`                                      |
| Film: sets, light rigs, times of day                                                                                                                                                  | `packages/core/src/sets`                                      |
| Film: images, painting, unwrapping, baking                                                                                                                                            | `packages/core/src/paint`                                     |
| Film: workspaces, panels, the time canvas ([film-interface.md](film-interface.md))                                                                                                    | `apps/web/src/ui/workspaces.ts`, `ui/time`                    |
| Video export jobs: queue, render processes, ffmpeg encoders, memory                                                                                                                   | `apps/server/src/video`                                       |
| Model store: providers, search, downloads, cache, thumbnails                                                                                                                          | `apps/server/src/store`                                       |

## Document model

Every project is one Yjs document (`SceneDoc` is a typed facade). Top-level maps hold the settings
(`meta`, `scene`, `render`, `world`), the datablocks (`objects`, `meshes`, `materials`, `lights`,
`cameras`, `images`, `collections`, `curves`, `armatures`) and the animation (`fcurves`, `drivers`).
Datablock fields are individual last-writer-wins registers, so two people changing different
properties of the same object merge without conflict. Mesh geometry is stored as one compact binary
blob per mesh (`mesh/codec.ts`), replaced atomically on each edit; shape keys and vertex groups are
stored next to it as binary arrays. Object-level lists (modifiers, constraints, particle systems,
the pose of an armature object, rigid body settings) are fields of the object, so concurrent edits
to the same list are last-writer-wins. The corrections of a pose name surfaces that are kept with
the meshes; each key also names the surface it replaced, and the mesh keeps both until the next
change, so whichever pose wins finds its surfaces. A project that is a film ([film.md](film.md))
also has `film` settings, a `script` (a text type, so typing merges), what the film adds to each
shot (`shot_film`, one register per shot and field) and the datablocks `sounds`, `fonts`, `strips`,
`actions` and `markers`; none of them is written before it is used.

Field names follow Blender's Python API (`location`, `rotation_euler`, `hide_viewport`,
`base_color`, `energy`, `lens`, `bevel_depth`, …) and the coordinate system is Blender's: Z up,
right handed, meters, Euler XYZ rotations in radians. Animation curves address their channel by
target, Blender data path and index (`pose.bones["Arm"].rotation_euler`, index 1).

Per-user state (selection, mode, current frame, 3D cursor, viewport camera) is _not_ stored in
the document; it is published through Yjs awareness for presence ("follow" another user's view,
see who selected what). MCP agents have the same per-user state on the server.

## Operators

All user actions are operators (`registry.run(ctx, id, params)`) with Blender-style ids such as
`mesh.primitive_cube_add`, `object.modifier_add`, `mesh.extrude_region_move` or
`transform.rotate`. The core registers about 550 of them (`createOperatorRegistry()` in
`packages/core/src/operators/index.ts`); the web app adds UI-only operators (view navigation,
dialogs, modal tools) with `uiOnly: true`. An operator:

- **validates its parameters strictly** with a zod schema: defaults are filled in, values are
  checked, and parameter names the schema does not declare are rejected at every nesting level
  with did-you-mean suggestions and the list of valid names (`INVALID_PARAMS`), so a misspelled key
  never silently falls back to a default. The JSON schemas generated for UIs and MCP are closed
  (`additionalProperties: false`);
- **polls** before running: a wrong mode or an empty selection fails with `POLL_FAILED` and a
  reason;
- **runs inside one Yjs transaction**, so it is exactly one undo step and one sync update for every
  device (read-only and selection operators set `undo: false` and run outside a transaction);
- **reports** info, warnings and errors (shown in the Info log, returned to agents) and returns a
  result object (created ids, measurements, counts);
- **is traced** by telemetry (`operator <id>` span with source, mode, status and duration).

The same registry serves menus, hotkeys, the F3 search, the redo panel ("Adjust Last Operation"),
the JavaScript console and MCP. MCP exposes it directly: `list_operators` lists every operator
except the UI-only and `render.*` ones, with JSON schemas (filterable by registry category or by
feature groups such as Curves, Rigging, Physics or Rendering, see
`apps/server/src/mcp/operator-groups.ts`), `run_operator` runs one, `batch` runs several in one
undo step, and `edit_mesh` runs `mesh.*` operators on an explicit vertex/edge/face selection. The
dedicated MCP tools (`add_object`, `set_material`, `add_modifier`, `insert_keyframe`, …) are thin
wrappers around the same operators. The `render.*` operators are refused through `run_operator`,
`batch` and `edit_mesh`, because they would render on the server's main thread; agents render
with `render_image` and `render_animation`, which use the render processes.

## Undo

Each replica has its own `Y.UndoManager` tracking only its own origin, so _undo never reverts
someone else's work_. MCP agents get their own undo history per project. Sessions that send the
same agent id (`x-mcp-agent-id` header or `?agent=`) share one history and one editor state, so a
CLI that opens a session per call can still undo its previous call; the history is kept for six
hours after the last session ends.

The server bounds every agent's history (`apps/server/src/mcp/history.ts`). A `Y.UndoManager`
keeps everything a tracked change deleted so that undo can restore it, and Yjs never
garbage-collects such items, so an agent that kept replacing large meshes used to make the
server's replica (and the saved project) grow with its whole edit history. Each agent now keeps at
most `MCP_UNDO_STEPS` steps (default 100) and `MCP_UNDO_MEMORY_MB` of replaced or deleted data
(default 64 MB) per project, the newest step always included. That budget counts each replaced
value with 167 bytes more than its own (`BUDGET_BYTES_PER_ITEM`): a save takes 1,000 bytes for each
besides six times the bytes, so a history within its budget adds at most six times it to a save,
also when it keeps many small values (64 MB of moved locations alone held 441,505 of them, a save
of about 805 MB; now 210,000, about 383 MB). Dropped steps, data created and deleted again within
one step, and everything a history held when it ends (its session or agent id expired, the project
was deleted or unloaded) are garbage-collected; when the last history of a document ends, so is
every item still kept in it.

The values one client writes to one key one after another (an agent moving an object, renaming
vertex groups, adding shape keys; mesh data is binary and never merges) are items that Yjs merges
into one once they are deleted, and the merged item stays kept while any part of it is. The history
therefore clears `keep` and collects in the same transaction, before Yjs merges at its end. Before
it did, a dropped value merged with a kept one stayed: 200 writes of 5,000 numbers to one key, a
step each, with 10 steps kept, left an encoded document of 3,998,618 bytes (about 20,050 without
a history); it now holds 220,140 bytes, the value and the ten it replaced. An agent that renamed a
vertex group of a grid of 251,001 vertices back and forth (101 groups, which every rename writes
again: 97 MB per step) added 97 MB to the saved project with every rename, and the server passed 3.8
GB of resident memory at the eighth; now the project stays at 209 MB over 20 renames and the server
peaked at 1,432–1,442 MB in three runs (default heap, disk persistence). What the histories keep
counts in the server's memory checks, and in a save of the project, which carries it (see [Server
render processes](#server-render-processes)).

Undo and redo restore deleted items as copies and link each original to its copy; undoing a step
follows these links to delete the latest copies of what it created, and redoing one to restore into
the latest copy of a deleted parent. A deleted object (a nested map) is collected with everything
below it, which leaves bare placeholders without links there, so the history keeps a deleted object
whose fields have such links, their values collected, while a step of any agent that can follow a
link into it is kept. No later step can, so it is collected once those steps are dropped, applied or
cleared. The search for those steps visits at most 100,000 items of the live steps, newest steps
first (10–30 ms measured); past that, the oldest steps count as reaching it. An agent that deleted
1,000 linked cubes and undid it, six times, kept 6,021 deleted objects until the step that created
the cubes was dropped, then none: the encoded document went from 4,691 to 1,298 KB and the heap
from 88–93 to 64–69 MB in four runs (the history before kept them until the last history of the
document ended). The memory checks count them at 280 bytes for each item they keep,
the object and each of its fields (225–274 bytes measured after full garbage collections, over
rounds of deleting 400 and 1,000 cubes and undoing it: 6.8–8.2 KB per cube).

## Scene evaluation

`SceneEvaluator.evaluate(frame)` (`packages/core/src/eval/evaluate.ts`) turns the document into
an `EvaluatedScene`: per object the evaluated datablock, local and world matrices, visibility,
evaluated geometry, wire lines, curve data, pose, light/camera data, materials and the errors of
its constraints and modifiers; plus the instances, the world, render and scene settings, the
active camera and a list of non-fatal problems (drivers, poses, curves, instancing, physics). The
viewport, both renderers, the exporters, the MCP scene summaries and the scene-tool operators all
read the scene through it. One evaluator lives in every project session, render worker and server
render process, and keeps its caches between calls. The MCP inspection tools keep two per document
(render and viewport settings) and reuse the 16 most recent evaluations (by frame and settings)
until the document changes, fewer where they would take more of the server's heap than it keeps for
them (`apps/server/src/mcp/eval-cache.ts`; see Scene evaluations in the server's process below).

In short, per frame: animation clips → F-curves → drivers → parenting → armature poses →
constraints (in dependency order) → rigid body overrides, then shape keys → curves and text →
modifier stacks → instancing. The rigid body simulation itself is stepped before everything else,
because its passive and animated bodies need the unsimulated transforms. The steps, in order:

1. **Rigid body simulation** (when the rigid body world is enabled and has bodies):
   `RigidBodySimulator` (`packages/core/src/physics`) steps the simulation from the world's start
   frame up to the requested frame and caches every simulated frame. Passive and animated bodies
   follow their unsimulated transforms (a `FrameState` without physics). The cache is shared per
   document and invalidated only when an input of the simulation changes.
2. **Frame state** (`eval/frame-state.ts`), computed lazily per datablock and memoised:
   - **animation clips** (`anim/nla.ts`): the strips on an object's `nla_tracks` play their actions,
     from the lowest track up, on the object and its data;
   - **F-curves**: keyframes (Bezier, linear or constant), extrapolation and F-curve modifiers
     (`anim/fcurve.ts`, `anim/fmodifiers.ts`) are applied to objects, materials, lights, cameras,
     the world, shape key values and curve data;
   - **drivers** (`anim/drivers.ts`) then override their channels; a driver that reads a datablock
     still being resolved (for example its own object) sees the F-curve values;
   - **world matrices**, per object on demand: an object-level **dependency graph**
     (`constraints/depgraph.ts`: parents, bone parents and constraint targets) orders the
     evaluation so dependencies come first without deep recursion, and finds dependency cycles.
     The local matrix is composed from the animated transform and multiplied by the parent's world
     matrix (for bone parents, the posed bone's tail). A rigid body driven by the simulation takes
     its simulated matrix; otherwise the **constraint stack** is solved (`constraints/solve.ts`),
     skipping and reporting constraints that lie on a cycle;
   - **armature poses** (`armature/pose.ts`) are evaluated bone by bone on demand: rest pose, pose
     channels, then bone constraints and IK (`armature/ik.ts`, FABRIK with pole targets). Bones are
     evaluated individually so an object parented to a bone, or a constraint targeting a bone, can
     be resolved while another bone of the same armature is still being evaluated;
   - **curve paths** for Follow Path, Clamp To and the Curve modifier.
3. **Geometry**, per mesh, curve and text object, again dependency-aware (a Boolean operand or an
   Armature modifier's armature is evaluated first):
   - **curves and text** become a surface through `curve/to-mesh.ts` (bevel, bevel object,
     extrusion, fill, caps, the built-in font); a curve without a surface feeds its wire to the
     modifier stack;
   - **shape keys** are blended into mesh positions (not while the mesh is in Edit Mode);
   - **modifier stacks** (`modifiers/`) run with the modifiers enabled for the viewport, render or
     Edit Mode, with access to other objects' evaluated meshes and matrices, armature poses and
     curve paths. Results are cached under a content key (base geometry version, modifier
     parameters, signatures of everything the stack reads, the frame for time-dependent
     modifiers), so unchanged objects are not recomputed.
4. **Cameras** with a depth-of-field focus object get the focus distance of that frame.
5. **Instancing** (`instancing/expand.ts`): collection instances and particle systems expand into
   instance matrices referencing source objects (content-keyed caches; at most 200,000 instances).

Asked for a shot of the film (`EvaluateOptions.shot`), the evaluation leaves out the sets the shot
does not play in and applies its world and lights (`eval/shot-scene.ts`); without it the scene is
seen as it is. What is left out keeps its place, but its geometry is computed only where something
that is seen needs it: a modifier that reads it, or a collection instance, a scatter, an emitter or
a crowd that draws copies of it (`eval/copied.ts`). Scatters and collection instances that are left
out are not expanded either. A film with five islands and their seas costs one island a frame.

Operators that need the scene at another frame (`scene.measure` with `frame`,
`anim.bake_transforms`) evaluate those frames without changing the current one.

## Rendering

### Viewport

The viewport (`apps/web/src/viewport`) mirrors the evaluated scene into three.js: meshes with
their evaluated geometry, `InstancedMesh`es for instances, line helpers for curves, empties, lights,
cameras and bones. Materials are built from the Principled fields, with procedural textures
compiled to GLSL (`procedural-glsl.ts`, the same functions the CPU renderers use). Shading modes:
Wireframe, Solid, Material Preview (a studio HDRI, whatever the world) and Rendered (scene lights
with shadow maps, the world's environment, procedural sky or colour, mist, the render view
transform and exposure).

Rendered shading and the browser's final renders (F12, Render Animation, MCP renders) are made to
look like the core renderers: lamps get the intensities the CPU rasterizer and the path tracer use
(Blender's watts and W/m², `scene-objects.ts`); exposure and the view transform are applied by an
output pass with the core's curves (`view-transform.ts`) instead of three.js tone mapping; STUDIO
and IMAGE worlds are sampled from the core's environment and lit with image-based lighting
(`world-env.ts`), the sun of an `.hdr` picture as a light with shadows like that of the sky; a scene without any light gets the core renderers' camera-relative studio rig.
Glass is drawn from a picture of what lies behind it (`transmission.ts`), in levels so that glass
seen through glass shows (up to three levels, one above about a million drawn triangles), with the
refraction offset scaled to the object's size. A sun's shadow map is fitted to what the camera
sees before every render (`sun-shadow.ts`). Final renders evaluate the document as it is, at the
requested frame, for rendering: objects visible in renders (`hide_render`), modifiers, curves and
particles with their render settings.

### Renderers

There are two render engines (`render.engine`):

- **RASTER**: in the browser, WebGL with the Rendered look; on the server (and in tools without a
  browser), the CPU rasterizer in `packages/core/src/render` (Z-buffered triangles, Blender light
  units, studio/image/sky lighting with prefiltered reflections, procedural textures, sorted
  transparency, the view transform and exposure, Film > Transparent; no shadows, except in the
  pictures of a film, see [film-look.md](film-look.md#camera-and-light)). Glossy surfaces
  also reflect the lit scene through one 32 px cube-map probe placed in front of what the image
  centre shows and looked up by direction only (no parallax); meshes over 20,000 triangles are
  drawn into it from coarse stand-ins. Neither rasterizer lights surfaces with emissive meshes.
  The CPU rasterizer can also return the picture in scene-linear light (`linear`), from which the
  film's look is made ([film-look.md](film-look.md)).
- **PATHTRACER**: the CPU path tracer in `packages/core/src/render/pathtrace`. `preparePathTrace`
  evaluates the scene and compiles it (one BVH per distinct mesh plus a top-level BVH over the
  instances, compiled materials, lamps and emissive triangles as light sources, an importance
  table for the environment, the camera);
  `PathTracer.renderRows` renders bands of rows for a range of sample indices into tiles; a
  `PathFilm` accumulates color, emission, albedo, normal, depth and a luminance moment for the
  variance estimate; `denoiseFilm` filters the result and `filmToRGBA8` applies the view transform
  and exposure. Samples are pure functions of
  pixel, sample index and seed, so without a time limit an image is identical however the work is
  split across threads. Rendering is progressive (passes of 1, 2, 4, 8, then 16 samples per pixel)
  and can stop at a time limit after at least one sample per pixel. Shadow rays treat glass and
  alpha-transparent surfaces as thin sheets that tint and dim the light, so lamps inside glass light
  their surroundings; glass reached from a diffuse or glossy vertex is thin-walled for that path
  too, so glass casts no caustics (mirrors do, blurred by Filter Glossy), while the camera,
  mirrors and smooth glass still see refraction (`integrator.ts`). Mist follows the camera path
  through glass and transparent layers.

`renderSceneSoftware` (`render/index.ts`) dispatches between the two for headless callers, and
`renderAnimation` (`render/animation.ts`) renders frame ranges into GIF, APNG, PNG sequences or
labeled contact sheets.

### Browser render workers

F12 with the path tracer and Ctrl+F12 run on a pool of Web Workers (`apps/web/src/render`): one per
core (`navigator.hardwareConcurrency`, at most 8), started on first use and stopped after 90
seconds without work; where workers cannot start, an in-process stand-in runs the same code between
event loop turns. The first worker receives the document as a Yjs state update (later renders send
only the difference), evaluates the scene at the render's frame with the render settings and
compiles it. The other workers get a copy of the compiled scene, one after the other, and join as
soon as they have it; the last one gets the main thread's copy itself (its buffers transferred), so
only the first worker holds the document and the evaluated scene. Every worker renders bands of
rows handed out pass by pass (`schedule.ts`). The main thread adds the tiles to one film and
refreshes the preview row by row; at the end a worker denoises and tone maps the mean film.

The tab's memory decides how many workers a render uses (`memory.ts`): the JavaScript heap, whose
limit the page and its workers share (Chrome's `performance.memory`), and a budget of half the
device memory the browser reports (at most 4 GB), next to what the path traced renders and browser
video exports running in the tab hold, and the files of finished browser exports it keeps in memory
until they are released. Only the workers an estimate of the document leaves room for start with the
render, more once the first worker reports the compiled scene; the render window shows "(memory)"
after the thread count when the memory allows fewer threads than the pool has. A render that does
not fit one worker is refused with the reason instead of ending the tab (V8 ends the whole tab when
a worker runs out of heap): before any worker starts, when the estimate shows it (the document at
the render's frame, with its animated and driven values); else on the first worker, before a
modifier that would not fit runs, counted from its real input (`guard.ts`: the edges a Bevel limited
by angle bevels, for one), or once the scene is evaluated, before it is compiled. After a render,
the workers that adopted copies of the compiled scene are stopped when the copies take an eighth of
the budget or more, and those a refused render started are stopped at once, unless another path
traced render runs in the tab.

A RASTER render (F12, Ctrl+F12, or an RPC request for the WebGL rasterizer) evaluates the scene with
the render settings on the page itself, with an evaluator of its own next to the viewport's
(`ViewportEngine.evaluateFinal`). The geometry it builds and keeps (curve and text surfaces,
modifier and shape key results; meshes as stored are the page's already) must fit the part of the
heap limit a render may fill, less the page's own heap and what the path traced renders and browser
video exports running in the tab hold. The page's own heap, here and in the plan of a path traced
render, is estimated from its scene, as Chrome holds it (measured: 12 MiB for a new project, 31 to
34 KB per object, 84 to 89 bytes per triangle of its meshes and of the geometry its viewport
evaluation builds; counted with a quarter more), not read from Chrome's `usedJSHeapSize`, which
counts the page's ArrayBuffers too (631 MiB for a page whose heap held 262 MiB). The RASTER render
is checked like the first worker of a path traced render, and refused with the reason when it does
not fit: before the evaluation, from the document at the frame it renders (120 bytes of heap per
triangle built; Chrome took 88 to 94), and during it, before each modifier, from its real input
(`RasterEvaluationGuard`). A render that builds nothing beyond what the page holds (no curve or text
surface, modifier or shape key result, no particle or collection instances) is not refused, whatever
the estimate of the page says (measured with V8's old space limited to 400 MB: a page of four grids
of 1,036,800 triangles each, estimated at 0.449 GB while its heap held 345 MiB after a garbage
collection, rendered from F12 in 7.8 s, where it was refused before). The geometry an earlier final
render kept goes first when it and the new one would not fit together, or when a modifier does not
fit next to it: the scene is then evaluated once more without it. A path traced render counts that
geometry as part of the page's heap; this check leaves it out, and a path tracing refusal suggests
the RASTER engine only where this check passes. The MCP `render_image` with `renderer: auto` renders
on the server when the editor refuses.

Animation frames are rendered one after the other (path traced on the workers, or rasterized with
WebGL) and streamed to an APNG or GIF encoder on a worker, so the main thread keeps no frames.
Canceling keeps the samples or frames finished so far. The editor's RPC handler path traces on these
workers when a request asks for `engine: PATHTRACER`: the server's MCP `render_image` sends such
requests with `renderer: browser` (with `renderer: auto` it path traces on the server and sends only
raster renders to browsers).

### Thumbnail workers

The Asset Browser renders the thumbnails of the built-in models in the browser
(`apps/web/src/assets/thumbnails`), with core's `renderBuiltinThumbnailPng`
(`packages/core/src/store/thumbnail.ts`), the code the server's store renders them with, so a model
is the same PNG wherever it is made. One module worker renders them, two from four cores up, one
thumbnail at a time each; they start on first use and stop after 30 seconds without work or when the
page goes away. A queue on the page puts the cards in view first and drops a card's request when it
scrolls away before its turn. The PNGs are kept in an IndexedDB database of their own under the
build of the worker (the hash in its file name), the model, its parameters and the size, within
16 MiB, the least recently used going first. [model-store.md](model-store.md#thumbnails) has the
details and measurements.

### Server render processes

Server-side rendering (`apps/server/src/render`) serves the MCP tools `render_image`,
`render_animation` and `export_scene`, `GET /api/projects/:id/render.png` and the REST export, off
the event loop:

- **Processes.** A `RenderPool` of child processes (`child_process.fork`, advanced serialization)
  running `dist/render-worker.js` (shipped next to `dist/main.js`; from the sources,
  `worker-dev.mjs` runs `worker.ts` through tsx). `RENDER_WORKERS` sets the number of processes for
  long renders (default: the CPU cores, at most 8); one more is started on demand for quick raster
  renders. They start lazily, warm up before taking work, drop their document caches after two idle
  minutes and stop after ten. They never outlive the server: it stops them when it shuts down
  (`main.ts`), they exit when its IPC channel closes, and a watchdog thread in each process
  (`worker.ts`) ends a busy one when the server was killed or crashed: it checks every half second
  that the server is still its parent; in tests it fired 34–88 ms after the server's death and the
  system took the process down 1.2–2.1 s later. On Linux every thread of a render process runs at a
  lower CPU priority (nice 10, `RENDER_WORKER_NICE`; `priority.ts`): render processes still use
  every core the server leaves idle, but the server (HTTP, sync rooms, MCP, health checks) and its
  garbage collector get a core as soon as they have work, which keeps `/healthz` answering quickly
  under combined render load. Measured against the worker threads they replace (round 9, from the
  bundles, interleaved on a busy machine, identical images): a render process (its watchdog
  included) started in 488–1191 ms (median 532 ms, 12 starts), a worker thread in 684–1449 ms
  (median 841 ms); a domino-cascade thumbnail took 358–517 ms (the first one, with the start,
  1352–1902 ms), the 1280 × 720 raster still 5395–6222 ms (worker threads 5808–6405 ms), and the
  path-traced still and the GIF the same time within the noise of the machine. After those renders
  the server and its five render processes used 1060–1101 MB of memory (RSS), where the server with
  its worker threads used 704–728 MB: each process has its own Node runtime and heap (148–204 MB
  each here, about 13 MB of it the watchdog thread).
- **Out of memory.** Each render process has its own JavaScript heap: Node's default (2096 MB on a
  machine with 16 GB of memory) or `RENDER_WORKER_MEMORY_MB`. A render or export that needs more
  ends only its render process: the request it was working on fails with a
  `RenderOutOfMemoryError` within the time the process takes to die, the server logs
  `render process ran out of memory`, and the next render starts a new process. The error starts
  with `out of memory: ` whatever ended the process:
  `the render process ran out of its … MB JavaScript heap`,
  `the render process could not allocate memory (…)` or
  `the render process was killed (SIGKILL), most likely by the system because the machine ran out of memory`,
  each followed by
  `; the server keeps running and starts a new render process for the next render` (in
  single-thread mode, below: `this render was not started: …`). The MCP tools put
  `Rendering failed: `, `Rendering the animation failed: ` or `Export failed: ` before it, add what
  the tool can do instead (`OUT_OF_MEMORY_ADVICE`, `ANIMATION_OUT_OF_MEMORY_ADVICE`,
  `EXPORT_OUT_OF_MEMORY_ADVICE` in `mcp/rendering.ts`) and the JSON `{"code": "OUT_OF_MEMORY"}` on
  the next line; the REST `render.png` and export answer 507 with
  `{"error": "render failed: out of memory: …", "code": "OUT_OF_MEMORY"}` (`export failed: …` for
  the export). Requests of another long render that were waiting behind it in the same process
  (two long renders share the processes) fail with a `shared` error that starts with
  `interrupted: ` and says this render was not the cause and can run again, without the advice
  about the scene (REST: 503 with code `INTERRUPTED` and `Retry-After: 1`); a render reports its
  own failure when it has one (`primaryRenderError`). A process that
  crashes otherwise names the error it died of (the `TypeError: …` line Node prints, not its
  version banner). Renders do not run in worker threads because Node aborts the whole process when
  a worker's heap allocation fails in some paths (V8's fatal "JavaScript heap out of memory"),
  whatever the worker's resource limits: one render of a grid of 2 million triangles took the
  server down that way. A render process killed with SIGKILL (the kernel's out-of-memory killer) is
  reported the same way; render processes raise their `oom_score_adj` to 1000, so the kernel ends
  them before the server. Since round 9 a SOLID raster render of 1280 × 720 of a grid of 2,000,012
  triangles takes 4.4–5.0 s in a new render process and 1.7–2.2 s in a warm one, which peaks at
  1133–1206 MB of memory (RSS); 4,000,012 triangles take 2.9–3.5 s warm and peak at 1871–2002 MB,
  and at 2345–2553 MB in a process that rendered the 2 million triangles before (a process keeps
  the documents of its last three renders until two idle minutes drop them; rounds 9 and 10, from
  the bundle, peak RSS per render in five sessions). Their render buffers no longer take a string
  key and small arrays per corner: before, the 2 million triangles needed 21.7 s and 2.8 GB of heap
  for them alone.
- **Single-thread mode.** With `RENDER_WORKERS=0`, or after three render processes failed to start,
  a single "thread" runs the same engine on the server's main thread between event loop turns, in
  the server's own heap, where running out of memory stops the server. There a render or export is
  refused with a `RenderOutOfMemoryError` before it starts when its estimated heap need does not fit
  into the free heap with the reserve left over (below: a quarter of the heap, at least 256 MB).
  The estimate
  (`memory.ts`) needs no evaluation: 320 bytes per triangle of the meshes shown in renders, from
  their stored counts (307 measured for a raster or path-traced render of a grid of 980,000
  triangles, decoded mesh included), plus the peak heap of their modifiers (the estimates below)
  or the render of their result at the same 320 bytes per triangle, whichever is larger; curves,
  text and instances are not counted. A grid of 2,000,012 triangles with one level of Subdivision
  Surface for renders is refused in 0.3 s (about 3,281 MB); the modifier check below also applies
  there.
- **Leasing.** Long renders (path-traced stills, animations) lease all render processes, a video
  export as many as its memory allows (`video/memory.ts`); up to two of them share the processes,
  which alternate between their tasks, and further ones wait in order. The pool starts only the
  processes the waiting long renders lease (an export the memory allows one process starts one,
  not `RENDER_WORKERS`).
  Quick raster renders lease one free process (the extra process or an idle one) and never wait for
  long renders; so do exports (MCP `export_scene` and the REST export), since a glTF export samples
  the animation frame by frame and bakes procedural textures, which takes seconds for large
  scenes. At most two path-traced stills hold a film at a time.
- **Documents.** The project's Yjs state goes to a render process as an update only when the
  process does not have that version yet (requests name the version; each process caches up to
  three documents together with their `SceneEvaluator`, the pool mirrors that cache, and a process
  that dropped a document gets the request again with its state), so geometry, instancing and
  simulation caches survive between renders. A state larger than 8 MB goes in parts of 8 MB, each
  sent once the one before was written to the IPC channel (`DOC_PART_BYTES` in `pool.ts`); the
  render process puts them together. Sent whole, the channel's serializer copied the state into one
  message in the server's memory outside its JavaScript heap, for every render process at once.
  What remains is the encoding of the state (`Renderer.docRef`, Yjs `encodeStateAsUpdate`): after
  each change, the next render encodes the whole state, which takes about three times its size
  outside the heap at the peak, and keeps it until the first garbage collection after the render's
  requests (it is held weakly, for the next render of that version). Sending eight stored grids of
  1,000,000 faces (a state of 511 MB) to a render process takes 1,478 MB of the server's memory
  outside its heap at the peak and 1,031 MB more RSS (before: 1,982 MB and 1,496 MB); two grids of
  250,000 faces sent to four render processes 88 MB (before: 160 MB). In scenes with an unbaked
  rigid-body simulation, one
  process simulates and the resulting matrices (up to 16 MB per document) are shared with the
  others, so the simulation is not repeated per process.
- **Path-traced stills** are split into bands of rows over sample ranges (tasks of about 25,000
  samples, at least three bands per process and pass); the main thread accumulates the tiles in
  one film, then a render process denoises it and encodes the PNG. **Animations** render frames in
  parallel, one per process; a path-traced animation with fewer frames than processes renders its
  frames one after the other, each in bands on all processes. Limits: 2048 × 1280 pixels for path
  tracing, 4096 × 4096 for raster images; requests report progress notifications and can be
  canceled.
- **Routing.** `render_image` with `renderer: auto` sends RASTER renders to a browser editor that
  has the project open (over the sync connection's RPC channel, so they use WebGL), and path traces
  on the server; without a browser, RASTER uses the CPU rasterizer. With `renderer: browser` both
  engines run in the editor, PATHTRACER on its render workers. `render_animation` and `render.png`
  always render on the server. Files from `render_animation {store: true}` are kept for an hour
  (at most 256 MiB) and served from `/api/projects/:id/renders/…`.
- **The server's own process.** The MCP inspection tools (`get_scene`, `get_object`,
  `get_mesh_data`) and the operators evaluate scenes in the server's process, in its heap (Node's
  default: 2096 MB on a machine with 16 GB of memory); renders and exports run in render processes
  and do not add to it. Loading the server's render module installs a memory check for every
  modifier evaluated there (core `eval/memory.ts`, `setGeometryMemoryCheck`; render processes run
  without it): each modifier's peak heap is estimated from its input and parameters before it runs,
  per face of its result (Subdivision Surface 700 bytes, Array 400, Mirror 1500 with merging,
  Solidify 1100, Wireframe 600, Triangulate 550) or of its input (Bevel 2800, Edge Split 2600,
  Smooth 1600, Weld 700, deform modifiers 400–600, Decimate 6500), measured on grids, and a
  modifier that does not fit into the free heap with the reserve left over is skipped with the
  error
  `skipped on the server: this Subdivision Surface would need about … MB of JavaScript heap for a result of about … faces …`
  (scene summaries list it with the RENDER evaluation's problems, and `get_mesh_data` of evaluated
  geometry lists it in `modifier_errors`; Apply fails with it). A Bevel
  limited by angle is counted on its real input right before it runs: the edges whose faces meet at
  more than its angle and the corners where they meet, in typed arrays (core `bevelCount`, which
  browser render workers use for the same check, `apps/web/src/render/guard.ts`), and 1,700 bytes per
  face it adds; it used to count no added face at all. The faces of each edge are found by binary
  searches among the corners of its two vertices, sorted once: the count scanned every corner of a
  vertex for each of its edges, and took 20 s for two cones of 20,000 triangles around one vertex
  each on the server's main thread before the Bevel ran; now two cones of 40,000 take 134 ms, with
  the same counts as before on 1,308 meshes and parameters. A torus of 16,384 faces beveled by an angle of
  0.01 rad in 10 segments (about 1,561,088 faces, 2,548 MB estimated) is skipped, and `get_scene`
  answers. The estimates made before an evaluation (Convert and Apply, the exports, the render check
  of single-thread mode) leave out the modifiers the evaluation skips, by the evaluator's rule (core
  `modifierRuns`: hidden in the viewport or in renders, or disabled by their type as in Blender, a
  Bevel of width 0, a Boolean whose object is not a mesh …; Apply counts the modifier it applies
  also when the viewport hides it, as it applies it, and the scene evaluation it runs first), and
  count those edges on the object's mesh, decoded if the decode check lets it,
  else every edge as if `limit_method` were NONE; so they do on a mesh with shape keys that are not
  muted, which deform it before its modifiers: a flat grid of 3,600 faces that a shape key folds
  into a zigzag has no edge sharper than the angle, and its Bevel made 17,406 faces (estimated
  93,721 faces now; counted on the flat mesh before, 3,600). A 125 × 125 grid with Subdivision Surface
  levels 4 (4,000,000 faces, about 2,670 MB estimated, 2.4 GB measured) used to stop the server
  from one `get_scene`; now `get_scene` answers in 1.8 s (server 363 MB RSS) and
  `object.modifier_apply` fails with that error. A grid of 2,000,012 triangles with a default
  Subdivision Surface: `get_scene` in 6.7 s, the server at 952 MB.
- **The reserve.** Every check in the server's process keeps a quarter of its heap free for the rest
  of the server, at least 256 MB (`serverHeapReserve` in the server's `render/memory.ts`: 524 MB of
  Node's default 2,096 MB heap). The heap in use counts garbage, so before a check refuses it runs a
  full garbage collection and measures again: at most one a second, or one per four times the last
  one's duration when that is longer, and none for a request larger than the heap less the reserve
  (`collectGarbage`). V8 ends a process (`FATAL ERROR: Ineffective mark-compacts near heap limit`)
  when four full collections in a row leave its old generation at 80% of its limit or more while the
  program ran less than 40% of the time between them. With 256 MB kept, decoded meshes filled Node's
  default heap to 88%, and one forced collection per refusal ended the server after six refusals in
  a row: during the first `get_scene` of a project of seven stored grids of 1,000,000 faces and
  twenty of 40,000 faces, or when an agent asked `get_object` again and again about a grid that was
  not loaded. Now that `get_scene` answers in 7.8 s (10 meshes not loaded; 1.2 and 1.7 s the next
  times; three forced collections in all, after which 1,565 MB of the heap were in use, 76% of the
  old generation's limit), and eight `get_object` calls about a mesh that was not loaded answer in
  4–17 ms each.
- **Operators in the server's process.** Before an operator runs there (MCP tools, the REST API),
  the registry asks the server's check (core `operators/memory.ts`, `setOperatorMemoryCheck`) with
  the operator's estimated peak heap, from its parameters and the size of its input: in Edit Mode
  32 MB plus 3,800 bytes per face of the edited mesh (1,000 for transforms, 2,600 for selections,
  5,500 for extrudes and Inset, 10,500 for Bevel: their edge structures are keyed by strings), plus
  1,000–3,500 bytes per face the operator adds (Subdivide and Loop Cut 3,400) and the added faces
  decoded (Spin also 400 bytes per copy of a selected vertex in each step); a primitive in Object
  Mode 32 MB plus 400 bytes per face and its faces decoded; a generator (`object.generate_*`) 32 MB
  plus 1,100 bytes per face it builds and its faces decoded, the faces counted from its parameters
  as the generator builds them (`operators/memory-generators.ts`: a default tree is 19,446 faces,
  about 57 MB; a test checks the counts against generators run with random parameters); an export
  run in the process (`export_scene.*` and `export_mesh.*` through `run_operator` or `batch`, which
  build the file in the heap and return it in base64) 32 MB plus 300 (GLB) to 1,800 (OBJ) bytes per
  face it writes, every particle and collection instance (written as a mesh of its own, counted from
  the particle systems and instanced collections, nested ones included, at most 200,000 instances,
  `operators/memory-instances.ts`) with 2,000 bytes more per instance, curves and text by their
  surfaces, on top of what the export's new evaluation of the whole scene keeps decoded (modifier
  results, curve and text surfaces); entering Edit Mode (also MCP `edit_mesh`, which does it
  without the registry) 32 MB plus 600 bytes per face. Operators that give each selected object a
  mesh of its own count every object, linked duplicates included: Join (the joined mesh holds a copy
  of each), Apply Transform and Set Origin (each linked duplicate gets a copy first), Convert (a new
  evaluation of the whole scene, then for every object its geometry, a copy and the stored mesh;
  curves and text by their surfaces, below); `object.array_place` and `object.scatter_on_surface`
  with `linked: false` count the meshes their copies add. The numbers are the peak heap of
  `--trace-gc`, garbage included, on grids of growing size, rounded up; the operators that cannot
  multiply geometry, or are bounded by limits of their own, are listed with the reason
  (`UNESTIMATED_OPERATORS`, a test keeps the list complete). An operator that does not fit into
  the free heap with the reserve left over fails with code `OUT_OF_MEMORY` and
  `not run on the server: it would need about … MB of JavaScript heap for a mesh of about … faces, and the server's process has … MB of its … MB heap free and keeps … MB of it for its other work. Lower … to run it on the server (a browser editor runs it in its own memory)`
  (`for … meshes of about … faces in all`, and `… and … new objects` or `for … new objects` where
  it adds those). The refusal of an import (`import_*` operators, MCP `import_model`) ends with how
  to run it in a browser editor that has the project open:
  `(a browser editor runs it in its own memory: editor_command {command: 'run_operator', params: {operator: 'import_scene.gltf', params: {data_base64}}})`
  (`import_mesh.stl`, `import_mesh.ply` or `import_scene.obj` for those files). Every object an
  operator adds counts too: each is a Yjs map of its 31 fields, about 10 KB of heap whatever its
  geometry (9,400–10,200 bytes kept, measured with `--trace-gc` on runs that added 2,000 to 40,000
  objects). The estimates count 18,000 bytes at the peak and 11,000 kept per object, more for its
  datablock (at the peak and kept: a mesh 5,000 and 3,000, a material 9,000 and 7,500, a light
  6,000 and 5,000, a camera 5,500, a curve or text 13,000 and 12,000, an armature 5,000 and 4,000)
  and 3 and 2 bytes per character of its JSON beyond 600 (modifiers, constraints and the like) and
  of its datablock's JSON beyond what the datablock's bytes cover (1,000 characters of a curve or
  text, 400 of a material or an armature, 300 of a light or a camera: the splines of a curve, the
  bones of an armature), copies included (core `operators/memory-objects.ts`). What a project
  keeps is counted the same way, the JSON from up to 32 objects and datablocks of each kind spread
  over the project and scaled to all of them. Separate (by loose parts counted with a union-find over the faces
  in typed arrays, by material from the face materials), Duplicate, `object.array_place`,
  `object.scatter_on_surface` and `object.scatter_add` (linked or not), Make Instances Real (every
  particle and collection instance), the add and primitive operators, the generators, Convert with
  `keep_original` and the imports count the objects they add. Separating 200,000 loose quads by
  loose parts used to end a server with the default heap; now it fails in 0.23 s, a glTF file of
  200,000 nodes in 1.1 s, and `object.array_place {linked: true, count: 10000}` runs in about a
  second on a new project (1.07–1.25 s measured on a busy machine), the server at 328 MB RSS at
  most until it saves the project. The peaks of operators adding 10,000 to 100,000 objects (linked
  duplicates, layouts, glTF nodes, made-real instances, scattered copies) stayed below their
  estimates; the closest, 80,000 linked duplicates, peaked at 1,173 MB in three runs on a heap of
  3,000 MB and at 1,308 MB at most on one of 3,500 MB (round 11's verification), estimated
  1,407 MB (1,025 MB with the 13,000 bytes per object counted before). Operators that write
  keyframes count them (core `operators/memory-keyframes.ts`): 180 bytes per keyframe at the peak
  and 120 kept, 1,200 per F-curve written (3,500 for a bake), 180 per keyframe of an F-curve they
  rewrite (`anim.keyframes_insert_many` 200 and 400: 100,000 keyframes between the 100,000 of a
  curve peaked at 64–73.8 MiB with a listener on the document's updates, as the server has,
  estimated 89 MiB); `anim.bake_transforms` also 1,000 bytes per object
  and frame it samples, and `rigidbody.bake_to_keyframes` 128 MB and 1,200 bytes per body and frame
  for the simulation it steps. A bake samples every frame with a frame state that copies every
  object, F-curve and driver of the document (100 bytes per keyframe, 1,500 per object and 1,000 per
  driver kept while the frame is sampled); the copies pile up as garbage until V8 collects them, and
  are counted for every frame, at most four times what the heap keeps meanwhile (the document, one
  frame's copies and 64 MB of the process's own). A bake replaces the keyframes its channels hold in
  its range: only those beyond them count as added, and the rigid body frames it simulates count
  with what the project keeps (its cache holds them). Bakes of 100 objects over 3,000 frames
  (2.7 million keyframes) peaked at 332–430 MB, estimated 1,045 MB; one object baked over 300
  frames in a document of 270,000 keyframes peaked at 393–399 MB, estimated 522 MB (33 MB without
  the frame states), and 100 objects baked again over the same 1,000 frames at 915 MB, estimated
  1,458 MB (that re-bake took 412 s: the copies cost about 0.35 µs per keyframe of the document per
  frame, which no check bounds). One of 500 objects over 5,000 frames used to end a server with the
  default heap during the operator, one of 100 objects over 10,000 frames in the save after it. Duplicate counts
  the animation it copies (130 bytes per keyframe and 3,000 per driver at the peak, kept like the
  rest), and its refusal names the objects when they take most of it. Operators that write the
  vertex groups or shape keys of a mesh (`object.parent_set` and `object.parent_to` with
  ARMATURE_NAME, ARMATURE_ENVELOPE or ARMATURE_AUTO, `object.vertex_group_*`,
  `object.shape_key_*`, a bone rename, which renames the groups of the meshes the armature deforms,
  `object.join`, which merges the groups and keys of the joined meshes by name and writes each one
  for every vertex of the joined mesh, and `object.transform_apply` and `object.origin_set`, which
  give the copy they make of a linked duplicate's mesh its groups and keys and write the keys again,
  moved with the vertices) count them (core `operators/memory-layers.ts`): the document keeps all
  groups (or keys) of a mesh as one value, so every write copies, encodes and stores all of them
  again, and the server's process copies the transaction's update twice more. Parenting a mesh of a
  million vertices to an armature of 150 deforming bones with ARMATURE_NAME writes 600 MB of weights
  and took a server past 3.8 GB of resident memory within 3.4 s. They count 7 bytes per byte of the
  groups and keys they write, the more of a mesh's before and after the write (5.0–5.2
  measured as resident memory on 59–97 MiB, 5.4–6.3 on 35 MiB, 6.2–6.4 for a join of 65 MiB and
  5.8–6.2 for Apply Scale's copies and moved keys of 16–43 MiB, their meshes included), 64 per
  vertex, the decoded mesh where they read it (parenting, and adding a shape key, setting its
  positions or removing one with `apply_mix`), and the bone weights of parenting: 160 bytes per
  vertex with ARMATURE_ENVELOPE, 2,000 with ARMATURE_AUTO (its bone heat, up to 1,373 measured); the
  groups and keys they add count with what the project keeps. A refusal for the free heap names what
  they write (`vertex groups`, `shape keys`, or `vertex groups and shape keys` when a join, an Apply
  or a Set Origin writes both):
  `not run on the server: it would need about … MB of JavaScript heap to write about … MB of vertex groups and shape keys, and …`.
  Every operator without an
  estimate is listed by id with the reason it cannot add much (`UNESTIMATED_OPERATORS`), and every
  parameter of those that counts something with the reason it stays small
  (`BOUNDED_GROWTH_PARAMETERS`); a test fails for one that is not. One that adds geometry,
  objects, keyframes or images also fails when the project would then need more than half of the
  heap less the reserve (786 MB with the default heap): its meshes decoded, its objects,
  datablocks and keyframes (120 bytes each, 600 per F-curve, 1,000 per driver), its images (their
  bytes), counted from the document's maps without reading them, and what a save of the project
  takes for a moment, three times what its objects, datablocks and keyframes keep, five times
  its images (3.0–4.0 measured) and six times its vertex groups and shape keys (the second save, to
  a disk store, of projects holding 97 MiB of vertex groups and 61 MiB of shape keys peaked at 4.5
  and 4.7 times their bytes); the messages' save clause then adds
  `, 6 times its vertex groups and shape keys`. With
  disk or WebDAV persistence the server saves a project after every change, and a save (core
  `storage/project-store.ts`) decodes the whole stored state in the heap about three times: linked
  cubes needed 30.9 KB more per object for it (10,000 of them; 31.6 KB for 20,000, 2.9 times what
  they keep), keyframes about 260 bytes each (270,000 of them, 2.2 times), meshes almost nothing
  (they are read in place: 0.3 MB for four grids of 250,000 faces); a save of 40,000 linked cubes
  completed with a heap of 1,537 MB at the least. The limit counted only what objects keep before
  (about 75,000 objects with the default heap), and saves of 70,000 linked cubes ended a server with
  the default heap; it now holds about 6.6 million triangles of grids with UVs at 124 bytes each, or
  about 18,700 objects at 44,000 bytes each (11,000 kept, 33,000 more while the project is saved),
  counted the same with memory persistence:
  `not run on the server: the project's meshes, objects, keyframes and images would then take about … MB of memory with … new objects (now … MB with … objects), and a save of it about … MB more for a moment (3 times what its objects, datablocks and keyframes take, 5 times its images): … MB in all, more than the … MB the server's process keeps for one project (half of its … MB heap less the … MB it keeps for its other work). Lower …, or delete objects and meshes the project no longer needs`
  (`with … new keyframes` for keyframe operators).
  A project already past that limit (grown in browser editors, or with a heap made smaller) has
  nothing of the operator to lower:
  `not run on the server: the project's meshes, objects, keyframes and images already take about … MB of memory with … objects, and a save of it about … MB more for a moment (3 times what its objects, datablocks and keyframes take, 5 times its images): … MB in all, more than the … MB the server's process keeps for one project (…), and this operator would add to them. Delete objects and meshes the project no longer needs`.
  A project's rigid body cache (below) counts with what it keeps; the message then says
  `the project's meshes, objects, keyframes, images and rigid body cache`, gives its share in
  `(now … MB with … objects, … MB of it its rigid body cache)` and ends with
  `, or free its rigid body cache (rigidbody.cache_free)`.
  What the agents' undo histories keep in a project (see [Undo](#undo): replaced or deleted data,
  at most `MCP_UNDO_MEMORY_MB` per agent and project and always its newest step, freed when the
  agent's session or agent id ends, and deleted objects kept for undo's links, 280 bytes per item)
  counts with what it keeps, and a save of it six times its bytes and 1,000 bytes for each
  replaced value it keeps (the second saves of projects whose histories kept 53 MB of vertex
  groups, 53 MB of shape keys and 63 MB of meshes peaked at 3.1, 3.1 and 5.7 times those bytes of
  resident memory; 100,000 and 200,000 replaced locations at 1,084–1,171 and 1,116–1,685 bytes of
  heap each, varying with when the save's garbage collections run; the objects that two and five
  deletions of 1,000 cubes and undoing them left at 877 and 1,082 bytes of heap per item). From 1 MB
  the message gives its share,
  `(now … MB with … objects, … MB of it kept by agents' undo histories)`, after the rigid body
  cache's; its save clause adds
  `, 6 times what agents' undo histories keep and 1,000 bytes for each replaced value they keep`
  whenever they keep something, and an operator's refusal ends with when it is freed:
  `. What agents' undo histories keep (the objects an agent deletes too) is freed when the agent's session ends (for an agent id, 6 hours after its last session, or earlier when the server keeps more than 200 agent ids and this one is the least recently used without a session) or its step is dropped: the oldest steps are, beyond MCP_UNDO_STEPS steps or MCP_UNDO_MEMORY_MB of what they keep, at that agent's next step`.
  The open projects share one heap: what all of them keep and the largest save among them are held
  against the heap less the reserve and the cached evaluations (1,310 MB with the default heap,
  `maxOpenProjectsBytes`), and an operator that would take them past it fails with
  `not run on the server: the open projects' meshes, objects, keyframes and images would then take about … MB of memory, and the largest save among them about … MB more for a moment: … MB in all, more than the … MB the server's process keeps for all open projects (its … MB heap less the … MB it keeps for its other work and the … MB of cached scene evaluations). Other open projects take … MB of it: '…' (…) … MB, …. Lower …, or delete objects and meshes the projects no longer need (a project nobody has open, no editor and no MCP session, is unloaded after ROOM_IDLE_TTL_SECONDS, default 3600 s)`.
  With rigid body caches open it says `the open projects' meshes, objects, keyframes, images and
rigid body caches`, names a project's cache as `'…' (…) … MB (… MB of it its rigid body cache)`
  and ends with `, or free their rigid body caches (rigidbody.cache_free)`.
  The server tracks the rooms its operators and evaluations run on; `projectGrowthRefusal` answers
  the same for a change that does not come from an operator. Re-measured with the default heap and
  disk persistence (round 11 let 8 projects of 15,000 linked cubes in, and every round of saves
  stalled `/healthz` for up to 9.5 s or past its 10 s timeout, `get_project` for 24–29 s): five
  projects filled to 15,000 cubes and the last three were refused at their first 5,000 (1,314 MB
  of 1,310 MB), naming the others; in two runs of four rounds of a change in each project, their
  saves stalled `/healthz` for up to 8.2 and 8.4 s (polled every second through each run: 23 and 17
  of about 220 polls took over 1 s, none failed), `get_project` answered in 0.13 s at most, and the server stayed at
  1,911 MB RSS at most in the samples of those runs (its high-water mark was 1,962 MB in a later run
  of three rounds and 1,970 MB in one of four). Saves of
  different projects still run at the same time while the check counts one: with a heap of
  2,144 MB (`--max-old-space-size=2096`) a sixth project took 5,001 cubes, and a change in each of
  the six stalled `/healthz` for 4–9.5 s (twice past its 10 s timeout).
  These two refusals of an import give no browser advice: a browser editor that imported the file
  would make the project as large, and the server would then hold it too. With the default heap and
  disk persistence, `object.array_place {linked: true}` of 10,000 and then 8,000 cubes ran in 1.2
  and 2.1 s, and 1,000 more were refused (17,999 objects, 799 MB in all); saving the project after
  each change and answering `get_scene` and `get_object` at frames 2 to 17, the server used
  1,425 MB RSS at most and answered `/healthz` within 1.8 s.
  An operator in Edit Mode (`edit_mesh`, and `run_operator` or `batch` with a selection in mode
  `EDIT`) is checked before Edit Mode is entered and its selection built, from the stored counts of
  the mesh and the size of the selection (the elements listed, or all of them), and again in Edit
  Mode. `edit_mesh mesh.subdivide {number_cuts: 1}` on a grid of 1,000,000 faces used to end the
  server after about 67 s, and then failed after 5.4 s, the time Edit Mode and the selection of the
  million faces took; now `mesh.subdivide {number_cuts: 2}` and an extrude of all its faces fail in
  5–13 ms through each of the three tools, the server at 681 MB of memory (RSS) at most. MCP
  `import_model` asks the same check before the import starts: a binary STL by the triangles its
  header declares (700 bytes each, 406–527 measured, and the mesh decoded); a glTF file (GLB or
  `.gltf`) by its JSON (core `io/import-size.ts`), where every glTF mesh a node of the imported
  scene uses is decoded into a mesh of its own, also where meshes share accessors: the vertices of
  each mesh's POSITION accessors and its triangles, 2.5 times their decoded size (up to 2.04
  measured beyond the other terms) and 100 bytes per corner of the largest mesh, 60 bytes per morph
  target vertex, 250 per keyframe (morph target weights included), the images its materials use
  (in buffer views or data URIs: 6 bytes per byte; the decoded file, the importer's copy, the
  document's, the update and the room's sync frame of it peaked at 5.0 times the images' bytes with
  the server's listeners on GLBs with an image of 20 to 60 MB, estimated 1.31–1.52 times that;
  round 12's 4 bytes per byte was 9% short at 60 MB) and 1.5
  per byte of its other images, which the decoded file holds (two unused images of 20 MB took
  40 MB more at the peak: 120 MB measured, 172 MB estimated), its
  nodes as objects and 3 bytes per character of its JSON (estimates 1.18–2.5 times the peaks
  measured in round 12, 1.18 for 8 meshes sharing a grid of 300 × 300 quads); a PLY file by its
  elements, read as the importer reads them and bounded by the bytes after the header (a header
  that declares more vertices than the file holds fails with the importer's
  `PLY data is truncated`); OBJ and ASCII STL files by their size at the peak (26 bytes per byte of
  the file, 3–25 measured), their meshes by the vertices and faces the importer makes of them (STL
  vertices welded as it welds them, a distinct count within about 1%; an OBJ's vertices per object,
  which gets a copy of every vertex its faces, lines and points use, also where objects share one
  list of `v` lines), and an OBJ's objects by its `o` and `g` lines. The meshes an import adds are
  counted as the project counts them afterwards,
  with a UV layer. Round 10 estimated glTF files by their size, and a GLB of 40 meshes that all use
  the accessors of one grid of 600 × 600 quads ended the server; a GLB of 8 such meshes of a 300 ×
  300 grid (3.1 MB) peaked at 386 MB in round 12 and is estimated at 455 MB (381 MB in round 11, at
  its peak): a new server with a heap of 640 MB, run from the sources, had 627 MB of its 688 MB heap
  free, kept 256 MB of it and refused the file in 0.14 s (round 11); a server with more free heap
  imports it, and a browser editor imports it with the advised `editor_command` in 6.7 s. With
  six grids of 1,000,000 faces decoded, importing a binary STL of 980,000 triangles (49 MB) fails in
  0.25 s with
  `Import failed: not run on the server: it would need about 843 MB of JavaScript heap …` and code
  `OUT_OF_MEMORY`; on a server with nothing else open it runs in 8.7 s (940 MB RSS at most). Joining
  40 linked duplicates of a grid of 250,000 faces used to end the server after 20.7 s, and an OBJ
  export of 5,000 particle instances of a sphere of 1,280 faces after 42 s; now the join fails in
  11 ms (the project's meshes would take 2,366 MB) and the export in 28 ms (6,400,001 faces,
  11,028 MB estimated), the server at 353 MB and 183 MB (RSS) at most. Browser editors and render
  processes run operators without a check.
- **Stored meshes in the server's process.** The open projects keep their meshes decoded
  (`SceneDoc.getMesh`: 24 bytes per vertex, 72 per face and 8 per corner, with UVs 56 more per face
  and 16 per corner, core `mesh/memory.ts`), and their shape keys as stored, counted at 16 bytes
  per vertex and key with the project's meshes (15.3–15.4 measured on a grid of 150 × 150 quads
  with 16 and 32 keys; an import counts its morph targets the same), and the weights of their
  vertex groups as stored (4 bytes per vertex and group, read in place: an armature bound with
  automatic weights has a group per deforming bone). Decoding one asks the server's check first; a mesh
  that does not fit into the free heap with the reserve left over is not loaded:
  `this mesh of … triangles was not loaded on the server: decoding it needs about … MB of JavaScript heap, …`.
  `get_scene` then lists its stored counts with that reason (`not_loaded`, and among the problems),
  operators on it fail with code `OUT_OF_MEMORY`, other tools with the reason and that code.
  `object.convert` refuses objects whose geometry did not evaluate fully (a modifier that failed or
  was skipped, a curve or text surface that was not built), like Apply (Blender: "Modifier is
  disabled or returned error, skipping apply"), instead of baking the geometry without them.
- **Curve and text surfaces in the server's process.** The server's evaluation asks the same check
  before it builds the surface of a curve or text object (core `eval/memory.ts`
  `estimateCurveSurface`): 32 MB plus 1,000 bytes per point its splines (or the outlines of its
  glyphs) are sampled into and 520 bytes per vertex of the surface swept along them (bevel,
  extrusion) and of 2D fills, counted from the splines' points and resolution, the bevel profile
  and the text's glyphs without building anything, at most the 3,000,000 swept vertices a curve
  gets (`curve/to-mesh.ts`); text at least 64,000 bytes per character with a glyph. Convert counts
  the 32 MB once for all the curves and texts it converts (300 texts: 125 MB estimated, 9,729 MB
  before; the conversion peaked at 27.7 MB). Peaks measured
  with `--trace-gc` per vertex: 260–300 bytes on smooth sweeps of 0.8 to 2.9 million vertices,
  up to 463 where every sample is a sharp corner; per sample 860–870 on wires of 100,000 and
  250,000 samples. A surface that does not fit into the free heap with the reserve left over is not
  built, nor its wire:
  `skipped on the server: this curve surface would need about … MB of JavaScript heap for a result of about … faces, … Lower resolution_u, bevel_resolution or the number of spline points to evaluate it on the server (a browser editor evaluates it itself)`
  (text: `this text surface`, `Lower the length of the text or resolution_u …`). `get_scene` lists
  it among the problems, Convert refuses the object. Three curves of 2,863,684 surface vertices
  each used to end the server from `get_scene` (and converting one of them did too); now the first
  is built (2.9 s, the server at 1,071 MB RSS), the others are skipped (1,497 MB estimated each,
  1,342 MB free), and Convert fails in 0.3 s (6,986 MB estimated).
- **Rigid body simulations in the server's process.** A simulation keeps the pose of every
  simulated body for every frame it steps, and the matrix of every animated body (core
  `physics/memory.ts`: 1,200 bytes per frame, 56 per simulated and 128 per animated body and frame;
  one body simulated to frame 20,000 kept 5.5 MB of heap, 100 bodies to frame 2,000 2.1 MB of heap
  and 10.7 MB of ArrayBuffers). The frames stay in the document's cache until the simulation's
  inputs change, `rigidbody.cache_free` frees them or the project is unloaded (core
  `physics/rigid-body.ts` `rigidBodyCacheBytes`), and most of them are ArrayBuffers outside the
  JavaScript heap, which V8's heap statistics leave out. The server simulates in its own process for
  its inspection tools, the bake operators and renders without render processes. It counts every
  project's cache with what the project keeps, for the limit per project and for the open projects
  (above, whose messages then name the caches), and holds the part outside the heap against the free
  heap of every check (`freeHeapBytes`; its messages then say
  `the server's process has … MB of its … MB heap free, less the … MB its cached rigid body simulations hold outside it, and keeps … MB of it for its other work`).
  Before a simulation steps, the frames it still has to simulate are checked the same way. Frames
  that would take its project past what the server keeps for one are not stepped:
  `not simulated on the server: simulating … rigid bodies to frame … keeps … more frames of their poses, about … MB, and the project's meshes, objects, keyframes, images and rigid body cache would then take about … MB of memory (now … MB with … objects), and a save of it about … MB more for a moment (3 times what its objects, datablocks and keyframes take, 5 times its images): … MB in all, more than the … MB the server's process keeps for one project (half of its … MB heap less the … MB it keeps for its other work). Lower the rigid body world's frame range (rigidbody.world_set frame_end) or the number of rigid bodies to simulate it on the server (a browser editor simulates it itself), or delete objects and meshes the project no longer needs`
  (`(now … MB with … objects, … MB of it its rigid body cache)` when it holds frames already, and
  the share of the agents' undo histories as above); nor
  frames that would take the open projects past what it keeps for all of them:
  `not simulated on the server: simulating … rigid bodies to frame … keeps … more frames of their poses, about … MB, and the open projects' meshes, objects, keyframes, images and rigid body caches would then take about … MB of memory, and the largest save among them about … MB more for a moment: … MB in all, more than the … MB the server's process keeps for all open projects (…). Other open projects take … MB of it: '…' (…) … MB (… MB of it its rigid body cache), …. Lower the rigid body world's frame range (rigidbody.world_set frame_end) or the number of rigid bodies to simulate it on the server (a browser editor simulates it itself), or delete objects and meshes the projects no longer need (a project nobody has open, no editor and no MCP session, is unloaded after ROOM_IDLE_TTL_SECONDS, default 3600 s), or free their rigid body caches (rigidbody.cache_free)`
  (the last advice only when another project holds a cache: the frames a project's own cache
  holds are the first it needs); nor frames that do not fit into the free heap with the reserve left
  over:
  `not simulated on the server: simulating … rigid bodies to frame … keeps … more frames of their poses, about … MB, and the server's process has … MB of its … MB heap free and keeps … MB of it for its other work. Lower the rigid body world's frame range (rigidbody.world_set frame_end) or the number of rigid bodies to simulate it on the server (a browser editor simulates it itself)`.
  An evaluation reports it as the rigid body world's problem (`get_scene` lists it, the bodies stay
  at their unsimulated transforms), an operator fails with it and code `OUT_OF_MEMORY`. The check
  used to hold only the frames still to simulate against the free heap, which the frames cached
  outside the heap did not lessen, so projects simulated one after another took the server's memory
  past its heap. Measured with a bundle of the server: with the default heap, 1,024 bodies to frame
  20,000 are refused in 0.13 s (1,117 MB of frames, 1,162 MB for the project) and the server stays
  at 183 MB RSS; of three projects of 600 bodies to frame 20,000 the first is simulated in 36 s (the
  server from 172 to 839 MB RSS, 664 MB estimated) and the other two are refused, naming the first
  project's 671 MB; with a heap of 1,072 MB, of three projects of 306 bodies the first is simulated
  in 16 s (167 to 508 MB RSS, 350 MB estimated), the others are refused, and the second is simulated
  once `rigidbody.cache_free` freed the first one's cache (554 MB RSS at most).
- **Snapshots in the server's process.** REST `GET /api/projects/:id/snapshot` copies every mesh
  and serializes the copy to one JSON string in the server's heap: 1.93 times the meshes' decoded
  size at the peak (a grid of 640,000 faces; 2.95 times when the meshes were not decoded yet). The
  server estimates the copy plus at most 307 characters of JSON per face of a grid (230 measured)
  and the base64 of shape keys, vertex groups and images; when that bound is over the 512 MB a
  JavaScript string can hold, it counts the characters of the meshes' values instead (0.55–0.64 s
  for a grid of 1,000,000 faces with UVs, within 30 characters of the JSON), and stops counting at
  the first part of a mesh (positions, faces, UVs …) that takes the count past that limit, so the
  time no longer grows with the number of meshes. It answers 507 with code `OUT_OF_MEMORY` when the
  copy and the JSON do not fit into the free heap with the reserve left over, or when the JSON is
  longer than a string can be:
  `snapshot failed: not built on the server: it would need about … MB of JavaScript heap (a copy of the meshes and up to … MB of JSON), …`
  or `… the snapshot would be more than the 512 MB of JSON a JavaScript string can hold. …`.
  Three grids of 291,600 faces used to end a server with a 640 MB heap; now the snapshot is
  refused in 0.1 s and the server keeps answering.
- **Scene evaluations in the server's process.** The inspection tools (`get_scene`, `get_object`,
  `get_mesh_data`, `get_instances`) keep the evaluations they make, by frame and settings, until the
  document changes (`apps/server/src/mcp/eval-cache.ts`): at most 16 per project, and those of all
  projects together within a third of what the server keeps for one project
  (`evaluationCacheBytes`, 262 MB of the default heap); the least recently used go first, and a
  closed project's leave with it. An evaluation keeps about 1,500 bytes per object whatever its
  geometry (1,504–1,563 measured on 10,000 to 30,000 cubes, curves and texts; 2,239–2,244 for lights
  and cameras, 3,738 for an object with four modifiers, 3,434 for an armature of one bone), the
  instances of particle systems that move (298 bytes per instance and frame measured; still ones
  share theirs between frames) and the meshes its modifiers and shape keys make. The cache counts
  1,600 bytes per object and 3 more per character of the objects' JSON beyond 600 (light, camera
  and armature datablocks included, from up to 64 objects spread over the project) and 800 per bone
  (core `sceneEvaluationBytes`), 320 bytes per instance and the meshes by their decoded size, each
  once however many evaluations hold it. Before an evaluation that is not cached the server asks
  the same check as everywhere else for its peak, three times what it keeps and 1,000 bytes more
  per object (4.0–9.7 KB per object measured), when that peak is 32 MB or more (about 5,800
  objects; the instances a scene expands, at most 200,000 and about 75 MB at the peak, are counted
  once evaluated). Smaller ones run unchecked, as every evaluation did before: they cannot run the
  heap out on their own, and the free heap a check reads counts garbage until a collection runs (at
  most one a second), so that checked, the frames of a scene of two objects asked for in a row were
  refused while the garbage of the frames before filled the heap. When the
  peak does not fit into the free heap with the reserve left over, the server drops every cached
  evaluation, collects garbage and measures again, and an evaluation that still does not fit is
  not run:
  `get_object failed: not evaluated on the server: evaluating the scene's … objects would need about … MB of JavaScript heap, and the server's process has … MB of its … MB heap free and keeps … MB of it for its other work. Delete objects the project no longer needs (a browser editor that has the project open evaluates it in its own memory)`
  with code `OUT_OF_MEMORY` (likewise for the other tools). All 16 evaluations were kept before,
  whatever they held: `get_object` on an emitter of 200,000 moving instances ended a server with a
  640 MB heap at the 9th frame asked about. Now, with disk persistence, a server with a 1 GB heap
  answers `get_scene` and `get_object` about 9,000 linked cubes (one `object.array_place` of 9,000;
  the limit per project refused 1,000 more) at frames 2 to 17 in 0.43–0.72 s each, at 583 MB RSS
  at most, and one with the default heap about 17,999 cubes at frames 2 to 17 in 1.1–1.7 s each
  (each evaluation holds up the server meanwhile), at 1,425 MB RSS at most. `get_object` grouped the objects by the datablocks they use by copying the
  list of a datablock's users for each user, which took seconds for thousands of linked duplicates;
  now it adds to the lists, and takes 1.7–2.1 s for 30,000 linked cubes instead of 6.8–7.2 s.

## Director's desk

The desk's data lives in the scene document like everything else: `scene.shots` (the cut, in
order) and `scene.desk` (set size, main pair, aspect, the video model's take limits), read and
written only through `packages/core/src/desk/shots.ts`, which sanitizes them against the document
(cameras and subjects that no longer exist are dropped) and caches the result by the document's
change token; a test forbids reading them anywhere else. Actors, props, cameras and strings are
ordinary objects marked with custom properties (`desk_role`, `desk_actor`, `desk_shot`,
`store_id` …). Every desk feature is an operator (`operators/desk-shots.ts`, `desk-actors.ts`,
`desk-motion.ts`, `store.ts`) with a memory estimate (`operators/memory-desk.ts`), so the
browser, the console and agents share them, with undo. `cameraForFrame` picks the camera of the
first enabled shot that covers a frame; the evaluator itself knows nothing of shots, and the
viewport's Follow Shots, F12 and the server's `camera: 'shots'` renders and video exports call it.
Rigid bodies gained a start frame (`start_frame`, `initial_*_velocity`, `inherit_velocity`): before
it a body follows its animation, parent or constraints, and from it it is simulated with the
velocity it had.

## Video export

Two exporters write the same files from the same code. `packages/core/src/export` holds what
they share, free of Node and the DOM: the parameters and presets (one zod schema for the MCP tool,
the REST body and the browser), the plan (shots, size, frames, padding), the desk frame
(`renderDeskFrame`: beauty and passes from one RASTER evaluation, the subject boxes and camera of
the metadata), the render document of a snapshot (`createExportRenderDocument`,
`measureDeskShot`, `simulateRigidBodies`, `renderExportFrame`), the passes and their palette, the
ordered frame loop (`renderInOrder`: frames rendered ahead on every thread within a count and a
byte cap, written in order, a thread's death handled), the manifest and the memory estimates. Its
errors carry the codes `INVALID_PARAMS` and `NOT_FOUND`, which each exporter maps to its own.

- **The server** (`apps/server/src/video`, [server](#server)) leases render processes, which run
  `renderExportFrame` on the snapshot, and pipes each stream's raw frames into an ffmpeg process.
- **The browser** (`apps/web/src/export`) runs the same functions in module Web Workers
  (`export.worker.ts`; one per core that the tab's memory holds, at most 8), each holding the
  snapshot (a Yjs update applied once). The first worker plans, measures the shots, simulates
  the rigid bodies once per segment for every worker, and makes the contact sheet and the
  manifest; every worker converts its frames for the page (I420 in BT.709 limited range for
  video, PNG for the lossless passes, posters, stills and tiles). The page (`engine.ts`) runs
  `renderInOrder` over the workers, encodes each stream with one WebCodecs `VideoEncoder`
  (`encode.ts`; key frames at every shot start), muxes the chunks with mediabunny into the
  sequence and the clip of their shot without encoding again (`mux.ts`), and writes the files to
  the Origin Private File System or memory with their SHA-256 (`store.ts`). The Export Video window
  uses it by default and the server as a second choice ([video-export.md](video-export.md)).

## Embeddable desk

`desk.html` is the web app's second page (a second Vite input; [embedding.md](embedding.md)): the
Director workspace for another application's frame. Its entry, `apps/web/src/embed/main.tsx`,
shares the editor's modules but none of its start-up: `data-runtime="desk"` on the page's root
element (`app/runtime.ts`) tells the shared modules before any of them runs, so the preferences
are the desk's own (never `3d-editor:prefs:v1`), and nothing asks for `/api/config` or starts
telemetry, RPC, live sync, WebDAV or the server probe. The pieces, each tested on its own:

- `protocol.ts`: the zod schemas of every message of the frozen protocol, checked against the
  contract's fixtures; `bridge.ts`: `hello`, the one `connect` from the parent, then the port;
  `controller.ts`: what the desk answers and when (states after edits, progress, Send, Done).
- `workspace.ts`: a `ProjectSession` per host origin and scene (IndexedDB, or memory where the
  browser blocks storage), opened by the merge rule of `state.ts` (the desk state's container and
  lineage, which are core's `desk/state.ts`: the server's `desk_state_export` and
  `desk_state_import` pack and unpack with it synchronously with fflate, the page with
  `CompressionStream` and `DecompressionStream` where it has them). `staging-engine.ts` runs
  core's `stageBrief`, `updateFromBrief`, `shotResults` and the checks on a document made from a
  snapshot, in `stage.worker.ts`, and answers with a Yjs diff that the page applies (`staging.ts`
  is the worker's client).
- `export.ts`: one run of the browser export engine per shot (preset `reference`), its files
  renamed for the host and checked for the shot's frames; `guards.ts`: the operators the desk
  hides, and in a read-only open every operator that changes the scene, refused in the
  registry's poll and told to the editor's UI through `editor/page-guard.ts` (menus grey them
  out, a slider drag writes no live value, a dropped model file is refused unread; the editor
  refuses nothing there), and the keys of the chrome it hides, which its keymap ignores.
- `units.ts`: [library units](#library-units) in the desk, on only after an open with
  `options.units`. It reads `open.units` entry by entry (each file's SHA-256 checked) and hands the
  files the open holds to the staging worker with each staging and update (transferred), where
  core places and updates the units. The worker also makes a unit of the scene for Save to library
  with its thumbnail (`unit-extract`, read only; the thumbnail shows the unit alone in colour, the
  material look rather than the clay of the model store's thumbnails), links the scene to a
  version the host saved (`unit-adopt`) and cuts an instance's link (`unit-local`), the last two
  answered with a Yjs diff. Each save sent from a slot stays in the scene document, one record per
  save, until the host refuses that save or the scene takes a unit of the slot in (core
  `recordPublish`), so that the Update shots of a brief that pins one of them after the desk
  stopped waiting adopts the scene's own objects (`adoptLinkedPublishes`) rather than adding a
  copy. `units.ts` also gives `state.units` from the scene's record, the
  Library tab's rows (`libraryRows`) and what Save to library can save (`saveTargets`).
  `LibraryTab.tsx` and `SaveToLibraryDialog.tsx` are their UI: a tab the desk adds to the editor's
  bottom area (`ExtraBottomTab` in `ui/App.tsx`; the editor adds none) and a modal dialog over the
  desk. While it or the Send check is open (`deskModals` in `DeskApp.tsx`) the desk blocks the
  editor's keymap (`installKeymap`'s `blocked`; the editor passes none) and keeps the keyboard
  focus in the window (`useModalFocus`).
  A desk state's container is version 1, or 2 once the scene holds library units, so a desk from
  before units refuses that state rather than drop instances it cannot keep.

The server, the Vite dev and preview servers and the PWA's service worker share
`apps/server/src/desk-embed.ts` (no imports): `DESK_EMBED_COEP` and `DESK_EMBED_ORIGINS` become the
page's COEP, CORP and CSP `frame-ancestors` and the built files' COEP and CORP, and `/desk` maps
to `desk.html`, never to the editor's `index.html` (`/desk/` and `/desk.html/` are the editor's,
as any other path). These paths, and those below, are paths from the base path the editor is served
under ([serving under a subpath](subpath.md)): under the base `/3d` the desk is at `/3d/desk.html`
and `/3d/desk`. The PWA's service worker (`apps/web/src/pwa/sw.ts`: Workbox's precaching and
routing, the desk's rules in `sw-desk.ts`) precaches `desk.html` and answers it (also at `/desk`,
with any query) with the precached copy and the server's current headers when the server answers
within 4 s, else with the headers it was last served with, so a browser never freezes the
deployment's settings; a worker script it serves without a COEP gets `require-corp`, and a new
version refuses the editor's Update while a desk page is open and tells the editor, which says why
(`update-waits.ts`). The build drops the web app manifest's link from `desk.html`.

## Library units

A library unit is a set, a prop or a figure saved from a scene so that other scenes can use it
(`packages/core/src/desk/units`; the host's library and the protocol are in
[embedding.md](embedding.md)). A unit file is the desk's container (`desk/container`: the magic
`3DUNIT\r\n`, a version and a codec byte, a canonical JSON header, the payload) around a body
gzipped deterministically: a manifest of every datablock's stored fields under the unit's source
ids, and a blob table holding each distinct byte array (meshes, shape keys, weights, images) once.
The same content gives the same bytes in Node, the page and the staging worker; `header.digest`
is the body's SHA-256 and the protocol pins the file's. Reading is bounded: at most 32 MiB of
file, 64 KiB of header and 128 MiB of body, unpacked in 4 KiB slices into one buffer of exactly
the declared size, every reference checked to stay inside the unit before anything is inserted.
Decoding is the gate, so what decodes inserts: a manifest nested deeper than 64, a number that is
not finite, a key `__proto__`, `constructor` or `prototype`, a reference to an id only
`Object.prototype` has, or a figure whose body is not the actor its header names (role, kind,
height within 5 mm, rig) is refused as damaged. The custom props the scene owns (`unit_*`,
`desk_element_id` and the rest that `ownership.ts` lists) are left out of every part as it goes
in, so no part is a second instance, and an insert works out every record before it writes one,
so one that fails leaves the scene as it was.

An instance is a root object with `unit_*` custom props: the library item, its version, the file's
SHA-256, the body digest, the kind, the key, the name, `unit_parts` (each source id's scene id and a
16-digit stamp of the fields the unit owns), `unit_drivers` (each driver the unit gave, by its
target's source id, path and index, with its stamp) and, for an instance whose parts took ids of a
later generation (below), `unit_gen`. glTF node extras and `get_object` give the two tables as how
many entries they hold (`unit_parts_count`, `unit_drivers_count`, about 56 bytes a part saved).
Insertion derives every id from the instance key and the source id (`deriveUnitId`), so two replicas
inserting the same unit agree. Taking an instance out removes all of it (`remove.ts`): its objects
and the datablocks its part table lists that nothing left in the scene uses, so a unit placed in the
slot again finds its ids free. A datablock at a derived id that nothing uses counts as free and goes
in the insert's transaction. A part the scene still uses keeps its id when its instance goes (the
person gave its material to an object of their own, or moved one of its objects out from under it),
so a slot's ids come in generations (`derivePartId`): generation 0 is `deriveUnitId(key, sourceId)`,
generation n hashes the key as `<key>#<n>`, which no key can be, and an insert takes the first of
the 65 generations (0 to 64) whose ids are all free and keeps it in `unit_gen`. The root's id is the
same in every generation, so shots, holds and the set's root keep finding it; only an object of the
scene's own at the root's id, or a part whose ids are taken in every generation, refuses the insert
(`UNIT_ID_TAKEN`). The choice depends on the document alone, so replicas agree. An insert that takes
the place of what was there (a library set over the words' set, a prop's new look) removes the old
objects in its own transaction, and a staging or an update puts each slot in on its own: a unit that
does not go in (the scene in its way, a body that does not read) leaves its slot as it was or staged
from the words, with its reason in the record, and the other slots, the shots and the rest of an
update go on; one the scene was in the way of is pending `unavailable`, tried again at the next open
or update. A library set that does not go in changes no set for the shots' cameras, and the record
keeps the set digest of the set the scene has, not the plan's (so a later brief is told from that
set), as it does through an update that does not act on the set (no slot acting, `BriefDiff.set`
false); its report row names the set's root only while a set instance stands there or the set was
made local. A library prop that does not go in, in an update that stages the prop again only for
its slot (`BriefDiff.props.bySlot`: the words give no reason to), leaves the prop as the desk has it,
keys, hold or flight and string (buildProp's `fallback` false); in one that stages it again for its
own reasons (the words', a flight over shots staged again, or a holder whose actor the update
stages anew), or for a prop the desk removed, the prop is staged as without the unit. A library set
slot that goes in changes the set for an update's cameras only when it places, replaces or takes
out a set, or its version changes a part or a driver (`updateUnit`'s report, which names the parts
and the drivers it wrote or removed: not one with the same content, or whose changes all fall on
parts and drivers edited or deleted in the scene, which stay as the scene has them, or on drivers
of parts deleted there, which drove nothing: a version that drops one removes it unnamed). A prop's
version whose root is another type of object than the instance's (a set's root is always an empty,
a figure's an armature) is no update in place: it takes the instance's place in the insert's
transaction, as another item does; an instance the scene changed so that no version
fits it (its root's type changed by other means) leaves the slot pending `unavailable`. What the
person put on a set or a prop whose look goes (objects of their own below its root or its parts, not
its look: remove.ts `oldLook`), for another item, a version of another type, a library set in place
of the words' set, or the words' set or prop back when the pin is dropped, stays in the same
transaction (insertUnit's `keep`, removeObjectTrees' `keep`): `hangKept` hangs it from what takes
the look's place (the new root, the words' ground or prop) where it is in the world, or leaves it
where it was, under its parent of the moment, when the new root's uneven scale would change it
there, and a warning names it. Its keys are in its parent's space: where the new parent is the old
one moved and scaled along its axes, `keepMotion` rewrites its location and scale keys so that it
moves as it did; otherwise (a keyed turn under a root scaled unevenly, keys under a modifier that
changes values, a driven channel) they stay as they are and the warning says that its keyed motion
now follows the new root. Places are read at rest (`restWorld`: an object hung from a bone sits at
the bone's tail in the armature's rest position, which `SceneDoc.worldMatrix` leaves out), with what
moved each one on its own above it (`moversOf`: keys, drivers, constraints, an active rigid body, or
the pose of the bones it hung from); one whose mover went and that nothing above it moves alike now
is named as no longer following it, unless the staging moves what takes the piece's place as it
moved the piece (`restaged`: a prop held or flown again as the old one was, by the same holder,
which the import reads from the holder the old prop records and the flight or holds it carries
before it goes, and from the plan for the new one, when the old prop's own transform channels carry
no keys of the person's: its motion record (`RIDEO_PROPS.motion`) keeps a digest of the keys the
staging wrote there (`ownKeysDigest`), read before an update's ripple shifts them; an actor built
anew on its marks). One that followed a bone through the pieces that went (a hat on a mannequin's
head part) hangs from the same bone of the new root when the root is that armature or takes its
place. One skewed by an uneven scale above it, which no parent holds, keeps its origin and is named
as changing shape. A flight's string or tail of the desk's own (rideo/import.ts `tetherPartsOf`)
hung there stays like the rest. A brief update takes out the string and tail of a flight it flies
again only when it stages the props (`dropTether`, naming what the person hung on them), and any
step of the update that keeps what the person put on a piece it builds anew, takes out or gives a
new look can keep such a string first: an actor's new look, the library set placed or taken out,
the set built or lit again, a landmark or a prop built anew or dropped, a cast member's actor or a
shot's camera that goes, a prop whose element goes, and `dropTether` itself (another flight's
string hung on the one it takes out). Each of them holds back the warnings naming a string or tail
(insertUnit's and `hangKept`'s `unnamed` and `later`, handed down as `HeldBack` through set.ts
`buildSet` and `lightSet` and rideo/import.ts `buildLandmark`, `buildProp`, `hangOnGround` and
`dropTether`), and the update writes them once the props are staged, in the same words after the
step's own prefix (remove.ts `heldWith`), naming only the ones still there (`laterWarnings`): it
names no string or tail it takes out as kept or as staying. The same steps keep
what the person put on what staging and updates build anew or
take out without a library unit (`keptPlaces`, then `hangKept`): a words' prop or landmark built
anew or dropped, the words' ground, walls and sun built again (`buildSet` and `lightSet`, which name
nothing when a piece comes back with its name and place), a cast member's actor or a shot's camera
an update drops, a kite's string flown again, an actor a rideo re-import builds anew, and an old
look's parts when a figure or the mannequin takes their place (insertUnit's `replace`,
`restyleActor`); what goes with nothing in its place hangs from the set's ground, or from the scene
when there is none. A shot's camera hung from (or under) such a piece is held on a re-import as a
blocked camera is (rideo/import.ts `cameraHold`): it stays on what it hangs from while that stands
still through the shot, scaled evenly, not mirrored and shown; otherwise it is taken off it, at
scale 1, where it stands at the shot's first frame, and placed where the clip's blocking has it. An
update holds so only a camera it solves, and solves it again (`updateCameraHold`): one still as
staged in a shot it solves (a re-import records one it placed in its parent's space so), and one the
person only hung from or under a piece the update built anew or staged again that now moves in the
shot otherwise than it did (`hungMotion`, read before any piece is built anew and after, compared
from the shot's first frame by `sameMotion`), which it takes off only when what it hangs from moves
in the shot. To tell one only hung, beside a camera's motion digest its motion record keeps an `own`
one (`cameraOwnDigest`: the digest without its hang, that is its parent and the channel values a
hang with Keep Transform rewrites, so of its keys, its data's, its constraints and what hangs below
it), which a hang leaves as recorded (`cameraOwnAsStaged`). A camera recorded without it, as older
desks recorded, is never taken for one only hung: it is solved only as one still as staged in a shot
the update solves, and is otherwise kept as one set by hand (below) for each shot of it the update
does not solve, also while still as staged; but an update records anew the camera of each of the
brief's shots that it solves or that is still as staged, `own` digest included, so a later update
can take such a camera for one only hung. Any other camera keeps its hang as `hangKept` leaves it;
one set by hand is never solved: its keys change only as the ripple changes every curve's keys
(`timeline.ts`), as `retimeCameraRange` fits its move to a new length of its shot and, for one hung
straight from a piece that goes or is built anew, as `keepMotion` rewrites the keys of anything the
person put on such a piece (`hangKept`); a warning says to check its framing when what it hangs from
was built anew, staged again or no longer moves as it did. Camera data that a camera set by hand
shares with another shot's camera changes as the update solves that camera or fits its move: the
lens, keyed or as a plain value (`CameraKeys`), the focus distance's keys and the depth of field
(`applyCameraMove`). The update solves that camera only while the shared data is as staged (an edit
of its settings or keys makes that camera count as set by hand too; a driver put on it does not, as
`motionDigest` leaves drivers out), and the data's other settings, its sensor among them, stay as
they are. The warning that an update took a camera off and solved it again (`updateCameraHold`) and
the one that it kept a camera set by hand because what it hangs from was built anew, staged again or
no longer moves as it did both name its parent as `hungFromName` does, against what the person hung
it from (`cameraParents`, read before any piece is built anew): the same object by its name, or
`'Mira' (now 'Mira Jones')` when renamed; another object alone while an object with the old one's id
is still in the scene; otherwise `'kite' (built anew as 'balloon')`, or `'Set Ground' (built anew)`
when what was built has the old name. That set-by-hand warning also names another object alone when
that object was there before the update (the set's ground, or the root of a look or instance whose
part went); the ones that keep a camera as set by hand because its shot's cast, camera plan or frame
size changed, or the scene's set did, name no parent. An update replaces the parts the scene left untouched in place, ids kept, so shots, holds and
F-curves keep resolving; it keeps parts edited or deleted in the scene, adds new parts at ids of the
instance's generation (or of the next free one) and removes dropped untouched ones that nothing
staying uses (a record that stays refers to it, such as another object, a camera's focus or a part
the update keeps, or a key, driver, shot or the scene camera names it; then it stays with what it
uses), and treats the unit's drivers the same way by their own table: a driver the new version drops
together with the part it drives goes with that part, or stays on it when the part stays, and what
it reads stays too. `unitStatus` names the parts and the drivers the scene edited or deleted.
Extraction carries an instance's generation in its link plan, so linking the saved unit (adoption)
keeps it; Make local drops it with the other `unit_*` props. What an update writes is stamped as
written: a reference to a part that is not in the scene is cut, and the part still reads as left as
it was. Linking a saved set (adoption) stamps the scene's set root, also one made local before: the
root a new set would take is that one. A unit's driver writes only the unit's own datablocks (it may
read the world or the scene), and drivers count toward the 20,000 records. Scene-owned fields
(names, the collection and rigid body of every object, the root's placement, pose and constraints,
the scene's `desk_*` props) never count as edits, and a unit holds no rigid body: a drop preset that
makes a library set's ground the floor edits nothing of the set. Measured on the sample brief:

| Unit                            | File      | Body      | Objects |
| ------------------------------- | --------- | --------- | ------- |
| set staged from the brief alone | 1.9 KiB   | 3.8 KiB   | 3       |
| that set and 20 built-in models | 198.8 KiB | 772.4 KiB | 49      |
| figure: a child                 | 23.9 KiB  | 130.7 KiB | 22      |
| figure: a dog                   | 26.5 KiB  | 156.9 KiB | 21      |
| prop: the red kite              | 3.3 KiB   | 12.6 KiB  | 9       |
| prop: a park bench              | 3.4 KiB   | 8.6 KiB   | 2       |
| prop: a house                   | 10.8 KiB  | 47.9 KiB  | 2       |

The desk state (the gzipped Yjs update) grows by about what the units hold: with 2 shots from
118.7 KiB staged to 326.8 KiB with the dressed set inserted and 342.5 KiB with both cast members
replaced by figures; with 24 shots and 4 cast from 658.9 KiB to 867.5 KiB and 879.9 KiB.
Extraction takes 24–117 ms, decoding the dressed set 51 ms and inserting it 11–17 ms.

## Server

- **Sync rooms** (`apps/server/src/sync`): one room per open project holds a server-side replica of
  the Yjs document and relays the binary Yjs protocol and awareness between WebSocket clients
  (`/sync/:projectId`). Rooms load from and save to the persistence backend (debounced,
  `PERSIST_DEBOUNCE_MS`) and unload after `ROOM_IDLE_TTL_SECONDS` without clients. Rooms also carry
  RPC requests from the server to browser editors (`render`, `ui`). Project names are unique on a
  server, ignoring letter case: MCP `create_project` / `rename_project` and REST `POST` / `PATCH`
  check them one request at a time (`project-names.ts`). Projects that browser editors create
  (locally, then synced) and renames in the editor's Scene tab are not checked.
- **MCP** (`apps/server/src/mcp`): a Streamable HTTP endpoint. Every MCP session is an agent that
  edits the room's replica through the same operator registry, with its own transaction origin,
  undo history (bounded, see [Undo](#undo)), editor state and presence (shown as "AI agent" in
  the editors). Tool arguments are checked strictly (`strict-args.ts`), and so are the commands
  and parameter names of `editor_command` before they reach an editor (`editor-commands.ts`).
  Scene summaries (`scene-summary.ts`) report evaluated values next to stored ones. See
  [mcp.md](mcp.md).
- **REST API** (`apps/server/src/api`): project listing and management, snapshots, exports,
  `render.png` and stored renders, video exports, the model store, `/api/config`, `/healthz`,
  `/readyz`, `/metrics`. Service failures answer `{error, code}`
  (`api/errors.ts`).
- **Video export** (`apps/server/src/video`): background jobs, one rendering at a time (first
  come, first served, at most `EXPORT_MAX_QUEUED` waiting), each on a snapshot of the project
  taken when it was asked for and stored next to its `job.json` in `EXPORT_DIR`. A job measures
  each shot (depth range, shadow box, ambient occlusion reach), decides from the memory available
  how many render processes it leases (`video/memory.ts`), renders segments of at most 200 frames
  (beauty and passes from one RASTER evaluation per frame, core's `export/desk-frame.ts`), writes
  the frames in order into one ffmpeg process per stream, cuts the clips by stream copy at the
  keyframes forced at every shot start, and writes posters, the contact sheet and `manifest.json`
  ([video-export.md](video-export.md), [video export](#video-export) below).
- **Model store** (`apps/server/src/store`): provider adapters (built-in, Khronos, Poly Haven,
  Sketchfab, Poly Pizza, JSON catalogs) searched in parallel and merged with an opaque cursor;
  lazily fetched indexes cached for 24 hours; downloads through a guarded fetch (public hosts
  only), checked and kept in a least-recently-used disk cache; inserts run the core operators
  `store.add` and `store.insert_files` in the project ([model-store.md](model-store.md)).
- **Brief tools** (`apps/server/src/mcp/brief-tools.ts`): `desk_stage_brief` and `desk_shot_results`
  give agents what the embedded desk does in the browser with a host's scene brief: they run the
  core operators `desk.stage_brief`, `desk.update_from_brief` and `desk.shot_results`
  (`packages/core/src/desk/brief`, pure, so the same code runs in a web worker) in the agent's
  project, each change one undo step. A host's server may pass its own blocking with the brief
  (`desk/brief/blocking.ts`: marks per shot and walks; every camera is still solved), and a staging
  writes a new lineage. The server talks to no host: a brief comes in as a tool argument, and the
  references go out through `export_video`
  ([director-desk.md](director-desk.md#staging-from-a-brief), [embedding.md](embedding.md)).
- **Desk state tools** (`apps/server/src/mcp/state-tools.ts`): `desk_state_export` packs a project
  staged from a brief into the embedded desk's state (core's `desk/state.ts`, synchronously with
  fflate), so that the desk opens the staging that rendered a host's clips, and
  `desk_state_import` reads a state the desk sent and makes the project of a given name hold its
  document, replacing one of the same scene (`RoomManager.createProject` with `update`, under the
  project names' lock) ([embedding.md](embedding.md#server-calls)). States travel as base64, within
  the endpoint's 100 MiB body limit.
  Upgrading from a server with the retired rideo bridge: nothing reads `DATA_DIR/rideo-previs` (its
  previs jobs) or `DATA_DIR/rideo-push` (what it pushed to each clip) any more, and both can be
  deleted by hand; the server deletes neither. Exports of that time may keep a `push` block in their
  `job.json`, which `export_status` and `list_exports` leave out (`video/jobs.ts`).
- **Serving under a subpath** (`apps/server/src/base-path.ts`, `request-base.ts`,
  `request-target.ts`; [subpath.md](subpath.md)): a request's base, the one the server writes into
  its pages and links, is its `X-Forwarded-Prefix` when usable, else `BASE_PATH`; the header's base
  may start with one of the server's own paths (an editor at the root behind a proxy at `/api/`),
  `BASE_PATH` may not. Before anything routes a request, its target is put in origin form (an
  absolute-form target by its path, no fragment, percent-encoded unreserved characters decoded:
  `request-target.ts` `originForm`, a module without imports, which `apps/web/vite.config.ts` loads
  too). A request that carries `X-Forwarded-Prefix` with any value that is not blank came through a
  proxy that stripped the prefix and is routed as it came; one without it loses `BASE_PATH` when its
  path starts with it. Nothing else is removed: the header's value, which clients can send, never
  moves a route, and no prefix is removed twice. HTTP requests are rewritten in Fastify's
  `rewriteUrl`, WebSocket upgrades in an `upgrade` listener that runs before the sync server's.
  Routes, hooks and the sync server see paths from the server's root, requests without the prefix
  keep working, the logs give the URL as sent, and `BASE_PATH` without its slash (from a request
  without the header) is redirected to it with its slash (308). A request with the header whose
  path still starts with `BASE_PATH`, or with the header's base when that is none of the server's
  own paths, reaches no route, and the server says so at warn at most once in 10 minutes (with a
  header base that starts with one of the server's own paths, only `BASE_PATH` counts). The auth
  hook checks a request against the scope of the route that serves it (`auth.ts` `routedPath`), not
  against the spelling of its path.
  Header values are read in time linear in their length, and a base longer than 256 characters is
  refused (`BASE_PATH`) or ignored (the header). The two pages, `index.html` and `desk.html`, are
  written per request with the request's `<base href>` (`static.ts`), and the links that leave the
  server carry the base: those of MCP results (`mcp/tool-kit.ts` `baseUrl`, with the scheme and
  host of `X-Forwarded-Proto` and `X-Forwarded-Host`, else of the `Host` header, else none: paths
  under the base) and the WebDAV proxy's `href`s and `Location`. REST answers give paths from the
  root.

## Persistence & sync

See [storage-and-sync.md](storage-and-sync.md). In code: `FileStore`
(`packages/core/src/storage/filestore.ts`) is implemented by `MemoryFileStore`, the server's
`DiskFileStore` (`apps/server/src/persistence/disk.ts`) and `WebDAVClient`
(`packages/core/src/storage/webdav.ts`). A store reports an ETag only together with the content it
belongs to, and `atomicConditionalWrites` says whether it checks `If-Match` in the same step as the
write (memory and disk do, WebDAV servers do not all). `ProjectFileStore.syncDocument` merges and
writes; on WebDAV it also checks the ETag right before writing (no request between the check and the
write) and reads its write back. Server rooms (`apps/server/src/sync/room.ts`) save debounced,
refresh every 60 s while editors are connected, and when they wrote to WebDAV read storage again in
the next refresh, before eviction (a room whose read fails is not evicted) and at shutdown. Browsers
sync open projects with WebDAV in `apps/web/src/storage/webdav.ts`. A project another writer deleted
is written again only with unsaved changes: `syncDocument` creates a missing document only with
`create` (rooms pass whether they have unsaved changes; browsers whether their copy holds insertions
beyond the state vector of what they synced, which `syncRecords` keeps in localStorage together with
the deletions made in the browser, or the person saved), never once storage held all of the local
document (a deletion right after its write), and its writes never create a folder that is gone
(`createFolders` is false); its result's `stored` tells browsers what they synced, also when the
deletion came right after. `RoomManager` reads storage again before it opens a room nobody uses,
closes a room whose project was deleted elsewhere once nobody uses it, and remembers the deletion
for an hour, as it does for its own deletions, unless storage holds the project again; requests wait
5 s at most for these reads, and not for a read of the same room or project that another request
stopped waiting for while it goes on (`openReadWaitMs`, `Room.storageLate`; MCP get_project's own
check, `readBeforeAnswer`, follows the same rule). A `WebDAVClient` request fails after `timeoutMs`
(30 s on the server) also when the answer's body stops coming, with an error that names the request
and the timeout. `RoomManager.exists` throws `StorageUnavailableError` when storage fails to tell
whether a project that is not loaded exists (it used to answer no), unless the id is also the name
of a loaded project: then storage that fails, or does not answer within 5 s, makes it answer no, so
that MCP tools, which ask about a reference as an id first (`AgentSession.resolveProjectId`), find
that project by its name; `AgentSession.findProject` then compares the name with the projects this
server has loaded and those in storage together (`RoomManager.namesOf` of a listing of
`listForName` in `apps/server/src/mcp/project-storage.ts`: one listing at a time that lookups share,
waited for 5 s at most in all with the check of the id when a loaded project has the name), and
with the loaded projects alone (`RoomManager.loadedNamed`) when the listing fails or does not answer
in time; when the last listing took longer than that, with the last one that listed storage (made
within `SLOW_LISTING_MAX_AGE_MS`, 60 s) at once while a new one goes on, and with it again at the
5 s deadline when a loaded project has the name and the new one has not answered (`named` with
`slowAgeMs`). The listing, `RoomManager.listNames`, lists the projects folder once and reads the
`project.json` of a stored project that the server has not loaded only when it is new, when the
listing reports another ETag or modification time for its folder (where it reports neither: another
`FileStore.etag` of the `project.json`), `STORED_NAME_MAX_AGE_MS` (60 s) after it read it last, or
at every lookup while it found no name (`storedNames`, dropped when a room closes;
`RoomManager.listProjects` gives it the names it reads, `refreshStoredNames`). A lookup that did not
compare every project says so in its error, or in the note that `collectProjectNotes` gives the tool
call, which `tools.ts` adds to the result as `project_note` (and `delete_project` then deletes
nothing). `ProjectFileStore.listProjects` throws `IncompleteListingError`, with the projects it read
(`listed`) and the ids it could not read (`unread`), when reading some `project.json` files fails;
`RoomManager.listProjects` lists the projects it read, so their names stay taken
(`apps/server/src/sync/project-names.ts`). `RoomManager.deleteProject` deletes the stored files
between the room's saves (`Room.deleteFromStorage`: the room writes nothing once storage deleted the
project) and closes the room only then; when storage fails to delete it, the room goes on serving.
It waits for the project's earlier reads and writes of storage (a load, the room's queue of reads
and writes) 5 s at most in all, and not at all while a read that a request stopped waiting for goes
on (`Room.storageLate`); when they have not finished, it deletes nothing. It runs one deletion of a
project at a time, and loads of the project wait for it; a failed deletion is logged once, and REST
`DELETE` answers 503 with `{error}`. On SIGTERM and SIGINT `apps/server/src/main.ts` runs the
shutdown of `apps/server/src/shutdown.ts` (`stopOnSignals`, whose listeners stay for the whole
shutdown, so that a second signal is logged and ignored instead of ending the process at once),
which exits `SHUTDOWN_TIMEOUT_SECONDS` (9 s) after the signal at the latest and names the projects
it finds unsaved then (`RoomManager.unsaved`), and stops the render processes before it exits
(`closeSharedRenderer`). Its exit (`exitWithoutWaitingForLogs`,
`apps/server/src/observability/logger.ts`) writes what the logger holds once and does not let pino
flush at exit: that flush retried for ever once the reader of stdout had closed the pipe (sonic-boom
4.2), and the process never ended. `RoomManager.close` waits 2 s less for storage, half below 4 s
(`setShutdownWait`; `shutdownWaitMs`, 7 s by default) and logs the projects that stayed unsaved
(`Room.hasUnsavedChanges`). The sync server closes connections to a deleted project with code 4404
(`PROJECT_DELETED_CLOSE_CODE`, `packages/core/src/sync/protocol.ts`), after which the browser's
`SyncProvider` (`apps/web/src/sync/provider.ts`) no longer reconnects by itself (status `deleted`,
which the status bar shows as `Deleted on server`); with WebDAV through the server, `ProjectSession`
connects it again once a WebDAV sync finds the project stored there again. `Room.handleMessage`
measures what a sync step 2 or update adds before it applies it
(`apps/server/src/sync/update-size.ts` `measureUpdate`, a walk of the Yjs update that resolves what
it refers to in the room's document, in the terms of core `operators/memory-objects.ts`; its index
of the update's structs keeps clock ranges, never one entry per clock unit) and asks
`projectGrowthRefusal` (`apps/server/src/render/memory.ts`) when it adds anything; changes it
refuses are not applied, the connection gets a control error with code `OUT_OF_MEMORY` and is
closed with 4507 (`OUT_OF_MEMORY_CLOSE_CODE`), after which the browser's `SyncProvider` does not
reconnect by itself either (status `refused`, `Too large for server`) until Save (`reconnect`).
With WebDAV through the server, a browser's WebDAV sync writes the project's document there only
once the server answered a ping sent after the state the write stores (`SyncProvider.serverHolds`,
`ProjectSession.guardServerStorage`), and after a refusal of its changes nothing until then, also
in a page loaded again (`refusedOnServer`, in localStorage): refused changes reach neither the
server's storage nor the other browsers. A room's saves and refreshes ask the same of a stored
state another writer stored (`Room.guarded`; `StoredChangesRefusedError`), and `RoomManager.load`
loads a stored project only when `loadNeed` (`apps/server/src/sync/project-memory.ts`) fits into
the free heap less the reserve (`ProjectMemoryError`, which the sync server answers with that error
and close code). Rooms are counted among the open projects of the memory checks (`trackOpenRoom`).
Save (Ctrl+S) shows what `WebDAVSync.save` reports. A room of a project that has a `project.json`
and no document writes no name into its new document (a new name item could win over a browser's
rename when the two merge); its scene (`RoomScene`) has the stored name, and so does a browser's
(`SessionScene`), which takes it from the server or WebDAV (`ProjectSession.storedName`) until the
document has a name.

## Observability

See [observability.md](observability.md).
