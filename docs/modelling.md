# Modelling by hand

Props, sets and characters come from parameters ([film-sets.md](film-sets.md),
[film-characters.md](film-characters.md)). This page is about the other way: shaping a mesh with the
tools of Edit Mode, by hand or by operators. They carry Blender's names and parameters where Blender
has the tool.

- [How the tools work](#how-the-tools-work)
- [By hand](#by-hand): in the browser, with a mouse or a finger
- [An example: an arched window](#an-example-an-arched-window)
- [Cutting](#cutting), [Sliding](#sliding), [Opening](#opening), [Building](#building),
  [Shaping](#shaping), [LoopTools](#looptools)
- [Selecting](#selecting)
- [Modifiers for modelling](#modifiers-for-modelling)
- [Notes from practice](#notes-from-practice)

## How the tools work

A tool works on the selection of the mesh that is in Edit Mode, or, in MCP, of the `object` of
`edit_mesh`. Places, directions and distances are in **world space**, in metres, whatever the scale
and the rotation of the object; the tables say where it is otherwise. One call is one undo step.

What every tool keeps:

- **The surface stays closed.** A face beside a cut takes the new corners into its outline, so there
  are no cracks and no corners that lie on the edge of a neighbour. Quads stay quads where the cut
  allows it, and no face has a hole: a closed line inside a face is joined to its outline by two
  short edges.
- **The texture stays in its place.** New corners get their UV from the edge or the face they lie
  in.
- **Materials, shading, seams, sharp edges, creases and vertex colours** go to the parts.
- **Weights and shape keys** follow: a new vertex takes the mean of those it lies between, so a
  sleeve that is cut bends as before. This holds for Loop Cut, Subdivide, Bevel and Separate as
  well. A shape key keeps its distance to a vertex that a tool moves.

What cannot be done is refused with the reason, and the mesh stays as it was. Answers count the
elements and what is selected, tools that move say how many vertices went and how far
(`moved_vertices`, `farthest` in metres), and `warnings` names what was left out.

## By hand

Tab, or the mode list, begins Edit Mode for the active mesh. The tools that are guided in the
viewport show what they would make while the hand moves: the preview is the result of the operator
itself, and nothing is stored before it is kept. Keeping it is one operator and one undo step; its
panel opens in the lower left corner, and every number can still be changed there.

| Tool                         | Key                | In the toolbar | What the hand does                                          | More keys                                      |
| ---------------------------- | ------------------ | -------------- | ----------------------------------------------------------- | ---------------------------------------------- |
| Knife                        | K                  | yes            | clicks points of a line on the surface                      | below                                          |
| Knife, chosen faces          | Shift + K          |                | the same; only chosen faces are cut                         |                                                |
| Bisect                       |                    | yes            | drags a line across the view, then its ends or its middle   | F fill, X which side goes, Ctrl steps of 15°   |
| Loop Cut                     | Ctrl + R           | yes            | points at an edge, clicks, slides the loop                  | wheel: how many                                |
| Edge Slide                   | G, G               | yes            | goes along the edges beside the chosen ones                 | E even, F flip, C stop at the next edges       |
| Vertex Slide                 | Shift + V, or G, G |                | goes towards a neighbour, each vertex along its own edge    | E even, C stop at the next vertex              |
| Extrude                      |                    | yes            | goes along the normals                                      | E even                                         |
| Inset                        | I                  | yes            | moves away from where it began: the width                   | H height, I each face by itself                |
| Bevel                        | Ctrl + B           | yes            | the same                                                    | wheel: segments, P profile, C clamp, V corners |
| Rip                          | V                  |                | pulls the open side; where it stands before says which side |                                                |
| Shrink/Fatten                | Alt + S            |                | goes along the normals, in or out                           | E even                                         |
| To Sphere                    | Shift + Alt + S    |                | to the right: from 0 to 1                                   |                                                |
| Edge Crease                  | Shift + E          |                | the same                                                    |                                                |
| Push/Pull, Offset Edge Loops |                    |                | menus **Mesh > Transform** and **Edge**                     |                                                |

For all of them:

- **A click or Enter keeps it, Esc or the right button gives it up.** The bar at the lower edge has
  the same as buttons, and the switches that the keys turn.
- **A number** typed while the hand moves is the value; Backspace takes a digit away. The bar takes
  numbers too.
- **Shift** goes slowly, **Ctrl** in steps.
- Slides draw the way of their edges, and a dot where they are.
- The view can be turned, moved and zoomed meanwhile, with the middle button, the wheel where it
  counts nothing, or the keys of the views.
- What a tool refuses stands beside it, and it goes on when the hand does.

**With a finger** the tools are in the toolbar and the menus. A tap sets a point of the knife or
takes the edge of a loop cut; a drag changes the value and can be let go as often as needed;
**Keep** or **Cut** ends it. Two fingers move and zoom the view. With the knife one finger beside its
points turns the view.

### Knife

| To                               | Mouse and keys                                         | Touch               |
| -------------------------------- | ------------------------------------------------------ | ------------------- |
| Set a point                      | click; it holds on to a corner or an edge that is near | tap                 |
| Hold on to the middle of an edge | Ctrl                                                   | **Middle**          |
| Hold on to nothing               | Shift                                                  |                     |
| Lines in steps of 45°            | C, as seen in the picture                              | **45°**             |
| Cut what is hidden too           | Z                                                      | **Through**         |
| Move a point                     | drag it                                                | drag it             |
| Take the last point back         | Backspace, or Ctrl + Z                                 | **Back**            |
| Close the line                   | double click, or click the first point                 | tap the first point |
| Cut, give up                     | Enter, Esc                                             | **Cut**, **Cancel** |

Blue is the line, red are the places where it crosses edges: they become vertices. A part that is
dashed cuts nothing, because it ends inside a face; go on to an edge, or close the line. The view
may be turned between two points to go round a corner: each part is cut as it was seen when its
second point was set (`eyes` of `mesh.knife_cut`).

### Example: a door in a wall, by hand

1. Add a cube, scale it to a wall, apply the scale (Ctrl + A), press Tab and numpad 1 for the front.
2. K. Click on the lower edge, go up with C on so that the side is upright, set the points of the
   arch, come down with C again and click on the lower edge. Enter.
3. 3 for faces, click the face inside, I and a small way: the frame. Enter.
4. Alt + E, **Extrude along Normals**, and a way inwards: the door stands back in its frame.
5. 2 for edges, Alt + click the rim, Ctrl + B, a small way, the wheel twice up: a round edge that
   catches the light.

### Menus and other keys

- **Mesh** holds everything; **Vertex** (Ctrl + V), **Edge** (Ctrl + E), **Face** (Ctrl + F) and
  **Extrude** (Alt + E) open under the pointer as well, and the right button opens the one that fits
  the kind of selection. They hold the tools of this page that need no hand: Grid Fill, Bridge, Rip,
  Connect, LoopTools, Symmetrize, Knife Project with the other chosen object. These begin with the
  values of their operator and are adjusted in the panel afterwards.
- **Select** has Similar (Shift + G), Linked, Shortest Path, Loops, Every Nth, Sharp Edges, Side of
  an Axis, Faces by Sides.
- J connects the chosen vertices, F makes an edge or a face, M merges, Y splits, P separates.

## An example: an arched window

A hole through a wall with a chamfered rim. The knife draws the arch, seen along `direction`, and
`through` cuts the back as well; the faces inside are bridged to the reveal.

```json
[
  {
    "op": "mesh.primitive_cube_add",
    "params": { "name": "Wall", "size": 1, "location": [0, 0, 1.5], "scale": [3, 0.4, 3] }
  },
  { "op": "object.transform_apply", "params": { "location": true, "rotation": true, "scale": true } },
  { "op": "object.mode_set", "params": { "mode": "EDIT" } },
  { "op": "mesh.select_mode", "params": { "type": "EDGE" } },
  {
    "op": "mesh.knife_cut",
    "params": {
      "points": [
        [-0.5, 0, 1],
        [-0.5, 0, 1.9],
        [-0.433, 0, 2.15],
        [-0.25, 0, 2.333],
        [0, 0, 2.4],
        [0.25, 0, 2.333],
        [0.433, 0, 2.15],
        [0.5, 0, 1.9],
        [0.5, 0, 1]
      ],
      "cyclic": true,
      "direction": [0, 1, 0],
      "through": true
    }
  },
  { "op": "mesh.loop_to_region" },
  { "op": "mesh.bridge_edge_loops" },
  { "op": "mesh.select_box", "params": { "min": [-0.6, -0.21, 0.9], "max": [0.6, -0.19, 2.5] } },
  { "op": "mesh.bevel", "params": { "offset": 0.06 } },
  { "op": "object.mode_set", "params": { "mode": "OBJECT" } },
  { "op": "object.shade_auto_smooth", "params": { "angle": 0.6 } }
]
```

`batch` runs such a list as one undo step. Mouldings are the same idea, before the bridge: select
the inner face, then `mesh.extrude_region_move` and `mesh.inset` in turns, inwards and outwards.

## Cutting

| Tool                     | Parameters                                                                         | What it does                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mesh.bisect`            | `plane_co`, `plane_no`, `use_fill`, `clear_inner`, `clear_outer`, `threshold`      | Cuts the selected faces, or all, with a plane. Clears the side behind (`clear_inner`) or before it; `use_fill` closes the opening, also a ring (a pipe) and several openings; when no side is cleared it leaves a wall inside, with a warning. Vertices nearer than `threshold` are on the plane                                                                                              |
| `mesh.knife_cut`         | `points`, `cyclic`, `eye`, `eyes`, `direction`, `through`, `only_selected`, `snap` | Cuts along a line of points. Seen from the point `eye` or along `direction` it cuts what is seen first, with `through` everything behind it too. Without either the points lie on the surface and the line runs straight over it, round edges as well. Points nearer than `snap` to a corner or an edge go to it. `eyes` gives one eye for each point, for a line drawn while the view turned |
| `mesh.knife_project`     | `cutter`, `eye`, `direction`, `cut_through`                                        | Cuts with the outline of another object: a circle, a text, the outline of a body                                                                                                                                                                                                                                                                                                              |
| `mesh.vert_connect`      |                                                                                    | Joins the selected corners of each face                                                                                                                                                                                                                                                                                                                                                       |
| `mesh.vert_connect_path` | `verts`                                                                            | Joins two vertices, or several in their order, straight across the faces between them (J)                                                                                                                                                                                                                                                                                                     |
| `mesh.loopcut`           | `edge`, `number_cuts`, `smoothness`, `factor`                                      | Loops across a ring of quads                                                                                                                                                                                                                                                                                                                                                                  |
| `mesh.subdivide`         | `number_cuts`, `smoothness`                                                        | Divides the selected edges and faces                                                                                                                                                                                                                                                                                                                                                          |
| `mesh.poke`              | `offset`, `use_relative_offset`, `center_mode`                                     | A fan of triangles around the middle of each face                                                                                                                                                                                                                                                                                                                                             |

A cut is selected afterwards (in vertex and edge mode): `mesh.loop_to_region` turns a closed one
into the faces inside. A plane that misses the mesh is refused with the place of the mesh; a line
that divides nothing (one point, points beside the mesh, both ends inside a face) likewise. A cut
along edges that are there, or the same cut twice, changes nothing.

## Sliding

| Tool                           | Parameters                                                  | What it does                                                                                                                                                                                                                                              |
| ------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transform.edge_slide`         | `value`, `use_even`, `flipped`, `use_clamp`, `correct_uv`   | Moves edges and loops over the faces beside them (G G). `value` −1 … 1 is the share of the way to the next edges; the answer says which way positive goes. `use_even` keeps one distance to the neighbouring loop, `flipped` to the one on the other side |
| `transform.vert_slide`         | `value`, `direction`, `use_even`, `use_clamp`, `correct_uv` | Moves each vertex along the edge that points most along `direction`                                                                                                                                                                                       |
| `mesh.offset_edge_loops_slide` | `value`, `distance`                                         | Adds a loop on both sides of the selected edges: at a share of the way, or at a `distance` in metres. With a Subdivision Surface this is how an edge stays sharp                                                                                          |

With `correct_uv` (the default) the texture stays where it is in the room while the edges move over
it. `use_clamp` stops at the next edge.

## Opening

| Tool                  | Parameters      | What it does                                                                                                                                                                                        |
| --------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mesh.rip_move`       | `value`, `side` | Opens the surface along the selected edges and moves the border on one side (V): cracks, lips, slits. `side` is the direction of the side that comes loose                                          |
| `mesh.edge_split`     |                 | Both sides of the selected edges get borders of their own in the same place                                                                                                                         |
| `mesh.split`          |                 | Loosens the selected faces from the rest, in place                                                                                                                                                  |
| `mesh.separate`       | `type`          | Makes the selection, each material or each loose part an object of its own, with its weights, shape keys and modifiers: a lid that fits its pot is a bisect, a box around the upper faces, and this |
| `mesh.delete`         | `type`          | Removes `VERT`, `EDGE`, `FACE`, `EDGE_FACE` or `ONLY_FACE`                                                                                                                                          |
| `mesh.dissolve_verts` |                 | Removes vertices, the faces around them become one                                                                                                                                                  |
| `mesh.dissolve_edges` | `use_verts`     | Removes edges, the faces beside them become one                                                                                                                                                     |
| `mesh.dissolve_faces` | `use_verts`     | Makes one face of each connected group                                                                                                                                                              |

## Building

| Tool                                                                               | Parameters                                                                       | What it does                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mesh.extrude_region_move`                                                         | `value`                                                                          | Pulls the selected region out. A sheet that stands alone gets walls and no bottom: close it with `mesh.fill_grid`                                                                                                                                                     |
| `mesh.extrude_region_shrink_fatten`                                                | `value`, `use_even_offset`                                                       | The same along the normals (object units)                                                                                                                                                                                                                             |
| `mesh.extrude_faces_move`, `mesh.extrude_edges_move`, `mesh.extrude_vertices_move` | `value`                                                                          | Each face by itself along its normal; edges into faces; vertices into edges                                                                                                                                                                                           |
| `mesh.inset`                                                                       | `thickness`, `depth`, `use_individual`, `use_even_offset`                        | A frame inside the outline of the region, or of each face (object units). For a ledge that stands out, extrude by 0 and scale the new faces up                                                                                                                        |
| `mesh.bevel`                                                                       | `offset`, `offset_type`, `segments`, `profile`, `affect`, `clamp_overlap`        | Breaks or rounds edges or corners (object units)                                                                                                                                                                                                                      |
| `mesh.fill_grid`                                                                   | `span`, `offset`, `use_interp_simple`                                            | A grid of quads in a closed loop with an even number of vertices, or between two open chains. The corners of a loop are found where it turns most; `span` and `offset` set them. The surface follows all sides, or runs straight between two with `use_interp_simple` |
| `mesh.fill`                                                                        | `use_beauty`                                                                     | Triangles in the selected loops                                                                                                                                                                                                                                       |
| `mesh.edge_face_add`                                                               |                                                                                  | An edge or a face from the selected vertices                                                                                                                                                                                                                          |
| `mesh.bridge_edge_loops`                                                           | `number_cuts`, `twist_offset`                                                    | A band of faces between two loops, or between two faces, which it removes                                                                                                                                                                                             |
| `mesh.convex_hull`                                                                 | `delete_unused`, `join_triangles`                                                | The tight skin around the selected vertices: stones, simple bodies for physics. Faces that lie on it already stay, with their texture                                                                                                                                 |
| `mesh.spin`                                                                        | `steps`, `angle`, `center`, `axis`, `dupli`, `use_auto_merge`, `use_normal_flip` | Turns the selection about an axis like a lathe                                                                                                                                                                                                                        |
| `mesh.solidify`                                                                    | `thickness`                                                                      | Gives a sheet a thickness (object units)                                                                                                                                                                                                                              |
| `mesh.symmetrize`                                                                  | `direction`, `threshold`                                                         | Makes one half the mirror image of the other; a half that is closed in the middle is opened there. With a selection both sides have to be selected                                                                                                                    |
| `mesh.duplicate_move`                                                              | `value`                                                                          | A copy of the selection, moved                                                                                                                                                                                                                                        |
| `mesh.merge`, `mesh.remove_doubles`                                                | `type`; `threshold`                                                              | Vertices in one; those that lie close together                                                                                                                                                                                                                        |
| `mesh.quads_convert_to_tris`, `mesh.tris_convert_to_quads`                         | `quad_method`, `ngon_method`; `face_threshold`, `shape_threshold`                | Triangles from faces and back                                                                                                                                                                                                                                         |
| `mesh.flip_normals`, `mesh.normals_make_consistent`                                | `only_clnors`; `inside`                                                          | Which way faces look                                                                                                                                                                                                                                                  |

## Shaping

| Tool                                                         | Parameters                                              | What it does                                                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `transform.translate`                                        | `value`, `orient_type`                                  | Moves                                                                                                    |
| `transform.rotate`                                           | `value`, `orient_axis`, `orient_type`, `axis`, `center` | Turns, in radians                                                                                        |
| `transform.resize`                                           | `value`, `orient_type`, `center`                        | Scales                                                                                                   |
| `transform.shrink_fatten`                                    | `value`, `use_even_offset`                              | Along the normals (Alt+S): a dent, a thicker rim. `use_even_offset` moves all faces by the same distance |
| `transform.push_pull`                                        | `value`, `center`                                       | Away from the middle or to it, all equally far                                                           |
| `transform.tosphere`                                         | `value`, `radius`, `center`                             | Towards a ball (Shift+Alt+S)                                                                             |
| `transform.shear`                                            | `value`, `orient_axis`, `orient_axis_ortho`, `center`   | Leans: metres along the first axis for each metre along the other                                        |
| `transform.bend`                                             | `angle`, `along`, `toward`                              | Into an arc; the start stays, the middle line keeps its length. A bar needs loops across to bend         |
| `transform.vertex_random`                                    | `offset`, `uniform`, `normal`, `seed`                   | At random: worn edges, uneven plaster. The same `seed`, the same moves                                   |
| `mesh.vertices_smooth`                                       | `factor`, `repeat`, `xaxis`, `yaxis`, `zaxis`           | Smooths                                                                                                  |
| `transform.edge_crease`, `mesh.mark_sharp`, `mesh.mark_seam` | `value`; `clear`; `clear`                               | How sharp edges stay under a subdivision; edges of the shading; seams of the unwrap                      |

**Proportional editing**: all of `transform.*` that move vertices freely (from `transform.translate`
to `transform.vertex_random`) take `use_proportional_edit`, `proportional_size` (metres) and
`proportional_edit_falloff` (`SMOOTH`, `SPHERE`, `ROOT`, `SHARP`, `LINEAR`, `CONSTANT`): vertices
around the selection go along, less with the distance. Without them the setting of the editor (O)
counts. The spout of a jug is one vertex of the rim pulled out with a `proportional_size` of a few
centimetres.

## LoopTools

They work on the selected loops, closed or open; for a selected patch of faces on its border, and
the inside goes along. `influence` 0 … 1 is how much of the way the vertices go.

| Tool                     | Parameters                                  | What it does                                                                                                     |
| ------------------------ | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `mesh.looptools_circle`  | `radius`, `regular`, `flatten`, `influence` | Makes a loop a circle: the round hole in a wall is a few faces of a grid, made a circle, then bridged or deleted |
| `mesh.looptools_flatten` | `normal`, `influence`                       | Brings vertices into their best plane, or into one with a given normal                                           |
| `mesh.looptools_relax`   | `iterations`, `influence`                   | Smooths a loop along itself without making it smaller                                                            |
| `mesh.looptools_space`   | `influence`                                 | Spreads vertices evenly along a loop                                                                             |

## Selecting

| Tool                                                                  | Parameters                                          | What it selects                                                                                                      |
| --------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `mesh.select_mode`, `mesh.select_all`                                 | `type`, `use_expand`; `action`                      | Vertices, edges or faces; all, none, the others                                                                      |
| `mesh.select_box`                                                     | `min`, `max`, `action`, `by_center`                 | What lies in a box of the world, with all its vertices or by its middle; `action` `ADD` and `SUB` put boxes together |
| `mesh.select_axis`                                                    | `axis`, `sign`, `orientation`, `value`, `threshold` | One side of the selection along an axis, or, with `ALIGN`, the same height; with `value` from that place             |
| `mesh.select_elements`                                                | `verts`, `edges`, `faces`, `extend`, `deselect`     | By number (`get_mesh_data`)                                                                                          |
| `mesh.select_similar`                                                 | `type`, `compare`, `threshold`                      | What is like the selected: length, area, normal, material, sides, faces around …                                     |
| `mesh.shortest_path_select`                                           | `start`, `end`, `use_topology_distance`             | The way between two elements                                                                                         |
| `mesh.loop_select`, `mesh.edgering_select`                            | `edge`, `extend`, `deselect`, `toggle`              | The loop, or the ring, through an edge; without `edge` through every chosen one                                      |
| `mesh.region_to_loop`, `mesh.loop_to_region`                          | `select_bigger`                                     | The border of faces; the faces inside a loop, in every connected body by itself                                      |
| `mesh.select_nth`                                                     | `skip`, `nth`, `offset`                             | Every nth along loops or over faces: battlements, spokes, dashes                                                     |
| `mesh.edges_select_sharp`                                             | `sharpness`                                         | Edges with at least this angle (radians) between their faces                                                         |
| `mesh.faces_select_linked_flat`                                       | `sharpness`                                         | The flat part around the selected faces                                                                              |
| `mesh.select_face_by_sides`                                           | `number`, `type`, `extend`                          | Triangles, n-gons                                                                                                    |
| `mesh.select_by_normal`                                               | `direction`, `angle`, `extend`                      | Faces that look one way                                                                                              |
| `mesh.select_linked`, `mesh.select_more`, `mesh.select_less`          | `delimit`; `use_face_step`                          | What hangs together; one step more, one less                                                                         |
| `mesh.select_loose`, `mesh.select_non_manifold`, `mesh.select_random` | `extend`; `use_boundary`; `ratio`, `seed`           | Loose parts; borders and faulty places; some                                                                         |

## Modifiers for modelling

They leave the mesh as it is and are added with `object.modifier_add` (MCP: `add_modifier`);
`list_modifier_types` gives all parameters. The other modifiers are in
[features.md](features.md#modifiers).

In the browser they are in the Modifiers tab of the properties, under **Add Modifier**. Vertex
groups are chosen from a list there. The tab of a hook has a button that binds it where it is; with
vertices chosen in Edit Mode the tab of a skin gives them a radius of their own or makes one the
root; the tab of a remesh says how many quads fit along the longest side.

| Modifier            | Parameters                                                                                            | What it does                                                                                                                                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REMESH`            | `voxel_size`, `use_sharp`, `smooth_iterations`, `use_smooth_shade`                                    | One closed skin of even quads around parts that overlap: a creature out of balls, a handle that grows into its jug. The parts have to be closed. What is thinner than `voxel_size` gets lost. Texture maps do not survive: use textures with projection `BOX` |
| `SKIN`              | `radius`, `tip_radius`, `root`, `radii`, `curve_steps`, `blend`, `resolution`                         | A round body around the edges of the mesh, whose branches grow into each other: trees, roots, corals, figures from sticks. `radii` gives one radius per vertex                                                                                                |
| `HOOK`              | `object`, `vertex_group`, `strength`, `falloff_type`, `falloff_radius`                                | An object moves vertices, also with keys. `object.hook_add` in Edit Mode makes the empty, the vertex group and the modifier for the selection; `object.hook_reset` binds it anew where it is                                                                  |
| `CORRECTIVE_SMOOTH` | `iterations`, `factor`, `scale`, `smooth_type`, `vertex_group`, `use_only_smooth`, `use_pin_boundary` | After an Armature modifier: elbows and shoulders bend round and keep their volume, even with rough weights. Place it before a Subdivision Surface                                                                                                             |

## Notes from practice

- **Work in the kind of selection the next tool wants.** The knife and the bisect leave their line
  selected as edges: in face mode nothing of it is selected.
- **Deselect between two bisects.** With a selection only the selected faces are cut, and after the
  first cut that is its line: `mesh.select_all` with `DESELECT` makes the next one cut everything.
- **Give arches fewer points near their corners.** `mesh.inset` moves the sides of a face inwards;
  an edge shorter than the inset, next to a square corner, is used up and folds over.
- **Panels** of doors and furniture are bisects along the rails and stiles, then `mesh.inset` with
  `use_individual` and a `depth`, several times: moulding, groove, raised field.
- **A handle** is a face of the wall, extruded and turned in five or six steps, then bridged to the
  face where it arrives. A Subdivision Surface makes it round.
- **Bevel last.** Broken edges catch the light, and most props look finished only with them: 2 to 5
  mm on furniture, 1 to 2 cm on stone.
- Text, a logo or a leaf becomes an inlay with `mesh.knife_project` and an inset of the faces
  inside.

**Limits.** A face that is strongly folded, or a cut that would cross itself inside a very thin
face, leaves the face whole: `warnings` counts such faces. On warped quads a line drawn with a view
follows the surface that is seen; the place inside such a face is exact to its warp. There is no
lattice object, no Multiresolution and no dynamic topology.
