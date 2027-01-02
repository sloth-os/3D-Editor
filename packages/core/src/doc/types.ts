import type { Mat4, Vec2, Vec3, Vec4 } from '../math/types';
import type {
  ActionData,
  FilmSettings,
  FontData,
  MarkerData,
  MovieData,
  MovingPicture,
  NlaTrackData,
  ShotFilmData,
  SoundData,
  StripData,
} from './film-types';

export * from './film-types';

/*
 * Document datablock types. Field names intentionally mirror Blender's RNA/Python API
 * (snake_case, e.g. `rotation_euler`, `hide_viewport`, `base_color`) so that scripts and AI
 * agents (via MCP) can use familiar property paths.
 *
 * All datablocks are stored in the shared Yjs document; every field is an independent
 * last-writer-wins register, so concurrent edits to different fields merge cleanly.
 */

export const SCHEMA_VERSION = 1;
export const ROOT_COLLECTION_ID = 'root';

/** Object types. FONT is a text object (Blender's name); CURVE and FONT use curve data. */
export type ObjectType = 'MESH' | 'EMPTY' | 'CAMERA' | 'LIGHT' | 'CURVE' | 'FONT' | 'ARMATURE';
export type EmptyDisplayType =
  'PLAIN_AXES' | 'ARROWS' | 'SINGLE_ARROW' | 'CIRCLE' | 'CUBE' | 'SPHERE' | 'CONE';
export type DisplayType = 'TEXTURED' | 'SOLID' | 'WIRE' | 'BOUNDS';

export interface ModifierData {
  id: string;
  name: string;
  /** Blender modifier type identifier, e.g. 'SUBSURF', 'MIRROR', 'ARRAY', 'BOOLEAN'. */
  type: string;
  show_viewport: boolean;
  show_render: boolean;
  show_in_editmode: boolean;
  show_expanded: boolean;
  /** Type-specific parameters (validated by the modifier's schema). */
  params: Record<string, unknown>;
  /**
   * Of an Armature modifier whose mesh is stored as it was bound, in another pose than the bones' rest: for a bone
   * the rigid transform (column-major, armature space) that takes what it holds from there to the rest. A bone that
   * is not listed goes with the one above it.
   */
  bind?: Record<string, Mat4>;
}

export interface ObjectData {
  id: string;
  name: string;
  type: ObjectType;
  parent: string | null;
  collection: string;
  location: Vec3;
  rotation_euler: Vec3;
  scale: Vec3;
  /** Id of the object data block (mesh, camera or light), null for empties. */
  data: string | null;
  material_slots: (string | null)[];
  modifiers: ModifierData[];
  hide_viewport: boolean;
  hide_render: boolean;
  hide_select: boolean;
  display_type: DisplayType;
  show_wire: boolean;
  show_in_front: boolean;
  /** Object color (used by solid shading "Object" color mode). */
  color: Vec4;
  empty_display_type: EmptyDisplayType;
  empty_display_size: number;
  custom_props: Record<string, string | number | boolean>;
  /** 'BONE' parents the object to `parent_bone` of the parent armature (rigid, follows the bone). */
  parent_type: 'OBJECT' | 'BONE';
  parent_bone: string;
  /** Object constraints, evaluated in order after parenting and animation. */
  constraints: ConstraintData[];
  /** Empties can instance a collection (Blender "Collection Instance"). */
  instance_type: 'NONE' | 'COLLECTION';
  instance_collection: string | null;
  /** Particle systems scattering object/collection instances over this mesh. */
  particle_systems: ParticleSystemData[];
  /** Armature objects: per-bone pose transforms (bone local space), `pose.bones["Bone"]`. */
  pose: { bones: Record<string, PoseBone>; pins?: PosePin[]; fixes?: PoseFix[] };
  /** Rigid body physics settings (null = not simulated). */
  rigid_body: RigidBodyData | null;
  /**
   * Tracks of animation clips playing on this object (anim/nla.ts), below its own keyframes: a
   * channel the object's F-curves key is theirs. Absent: none.
   */
  nla_tracks?: NlaTrackData[];
  /**
   * Frames each of its poses is held: 2 animates it "on twos", as drawn and stop-motion films do (its
   * own keys, clips and pose; what it is parented to still moves every frame). Absent or 1: every frame.
   */
  anim_step?: number;
  /**
   * Off: it is seen but throws no shadows (Blender's ray visibility "Shadow"), as the clouds of a set's
   * sky. Absent: on.
   */
  visible_shadow?: boolean;
  /** On: it stands in the sky itself, as stars and a moon do, and the clouds of the sky pass before it. Absent: off. */
  behind_clouds?: boolean;
  /** Force field that this object exerts on particles, cloth and hair (physics/fields.ts); absent: none. */
  force_field?: ForceFieldData | null;
  /** The water it floats on, which moves it up and down (fx/water/float.ts); absent: it stands still. */
  float?: FloatData | null;
  /** The effect this object carries: how it was asked for, and what belongs to it (fx/effects.ts). */
  effect?: EffectRecord | null;
  /**
   * Of a mesh an armature moves: how corrections of that armature move places of it (FixKey.surfaces), by their ids
   * (armature/surfaces.ts packSurface). Absent: none.
   */
  surfaces?: Record<string, string>;
  /** A swarm of small lights with its way through the scene (fx/swarm.ts SwarmData); absent: none. */
  swarm?: Record<string, unknown> | null;
  /** A crowd or a flock, or a body its members are copies of (fx/crowd/data.ts CrowdData, CrowdBody); absent: none. */
  crowd?: Record<string, unknown> | null;
}

/** How an object rides the waves of a water: its own place and keys say where on the water it is. */
export interface FloatData {
  /** Object with the modifier OCEAN. */
  water: string;
  /** Size of the hull (m): waves shorter than it pass underneath. */
  length: number;
  width: number;
  /** Which of its axes the length lies along. */
  along: 'X' | 'Y';
  /** How far it follows the slope of the waves (0…1.5), and how far the water carries it to and fro (0…1). */
  tilt: number;
  drift: number;
}

/** An effect made from a preset (fx/presets.ts), kept so that it can be changed and made again. */
export interface EffectRecord {
  preset: string;
  /** What it was made with (fx/effects.ts EffectOptions). */
  options: Record<string, unknown>;
  /** Settings of its emitters changed by hand, by the emitter's name. */
  emitters: Record<string, Record<string, unknown>>;
  /** Object ids of its light and of the pieces it throws about: children of the object. */
  light: string | null;
  pieces: string[];
}

export const FORCE_FIELD_TYPES = ['WIND', 'FORCE', 'VORTEX', 'TURBULENCE', 'DRAG'] as const;
export type ForceFieldType = (typeof FORCE_FIELD_TYPES)[number];

/**
 * A force field (Blender's object.field), acting from the object's origin: WIND blows along its local
 * +Z, FORCE pushes away from it (negative strength pulls), VORTEX turns about its Z axis, TURBULENCE
 * stirs by noise and DRAG slows things down.
 */
export interface ForceFieldData {
  type: ForceFieldType;
  /** Newtons on a kilogram (m/s²); WIND: the wind's speed in m/s; DRAG: 1/s. */
  strength: number;
  /** Metres from the origin where it has fallen to nothing (0 = no limit). */
  distance_max: number;
  /** Power of its fall-off with the distance (0 = none). */
  falloff_power: number;
  /** Size of the swirls of TURBULENCE (m), and how fast they change (Hz). */
  size: number;
  flow: number;
  /** Gusts: how much WIND varies over time (0…1). */
  noise: number;
  seed: number;
}

export type ConstraintType =
  | 'TRACK_TO'
  | 'DAMPED_TRACK'
  | 'LOCKED_TRACK'
  | 'COPY_LOCATION'
  | 'COPY_ROTATION'
  | 'COPY_SCALE'
  | 'COPY_TRANSFORMS'
  | 'LIMIT_LOCATION'
  | 'LIMIT_ROTATION'
  | 'LIMIT_SCALE'
  | 'LIMIT_DISTANCE'
  | 'CHILD_OF'
  | 'FOLLOW_PATH'
  | 'CLAMP_TO'
  | 'FLOOR'
  | 'PIVOT'
  /** Inverse kinematics (pose bones only). */
  | 'IK';

export interface ConstraintData {
  id: string;
  name: string;
  type: ConstraintType;
  /** Disabled when true (Blender `mute`). */
  mute: boolean;
  /** 0..1 blend between the unconstrained and the constrained result. */
  influence: number;
  /** Target object id (or null). */
  target: string | null;
  /** Target bone name when the target is an armature ('' = none). */
  subtarget: string;
  show_expanded: boolean;
  /** Type-specific parameters (validated by the constraint's schema). */
  params: Record<string, unknown>;
}

export interface ParticleSystemData {
  id: string;
  name: string;
  show_viewport: boolean;
  show_render: boolean;
  /** Distribution / instancing settings (validated by the particle system schema). */
  settings: Record<string, unknown>;
  /**
   * EMITTER: its particles are born, fly and die (fx/settings.ts), by the settings in `emitter`; it
   * scatters nothing (`settings.instance_type` NONE). Absent: a scatter over the object's surface.
   */
  type?: 'EMITTER';
  /** Settings of an EMITTER that differ from its defaults (fx/settings.ts EmitterSettings). */
  emitter?: Record<string, unknown>;
}

/**
 * A contact that lasts (docs/film-animation.md, "Contacts"): a part of a body that stays at a place for some frames,
 * whatever keys and clips have the body do meanwhile. Solved after them (armature/pins.ts). The places are kept in
 * the space of what the part is pinned to, so that they go along with it.
 */
export interface PosePin {
  id: string;
  /** `hips`, `hand.L`, `foot.R` …: the bone; `elbow.L`, `knee.R`: the joint between its two bones. */
  part: string;
  /** What it is pinned to: an object, a bone of an armature object, or the world (both null). */
  object: string | null;
  bone: string | null;
  place: Vec3;
  /** How the part is turned there (Euler angles in that space); null: as the pose turns it. */
  turn: Vec3 | null;
  /** What of the part is at the place, in the space of its bone. */
  point: Vec3;
  /** Scene frames between which it is there, and how many it takes to get there and to be let go. */
  from: number;
  until: number;
  ease_in: number;
  ease_out: number;
  /** How far hips and back come along when the limb is too short, 0 … 1 (1 when absent). */
  give?: number;
  /** Rotations of the bones below the part meanwhile: how the fingers lie. */
  below?: Record<string, Vec3>;
}

/** What a correction adds to one bone: in the bone's own axes, on top of what it shows. */
export interface BoneFix {
  /** Metres along the axes of the bone's rest, as its location. */
  move?: Vec3;
  /** A turn as its axis times its angle (radians). */
  turn?: Vec3;
  /** Factors of its size. */
  size?: Vec3;
}

/** A correction as it was set at one frame. */
export interface FixKey {
  frame: number;
  bones: Record<string, BoneFix>;
  /**
   * What it does to the surfaces of meshes the armature moves: ids, each kept with its mesh (ObjectData.surfaces). The
   * first of a mesh counts; after it comes what it took the place of, for when the two are changed apart.
   */
  surfaces?: string[];
  /**
   * How its bones were turned there without it (Euler angles), and those nearest to its surfaces: by that it is seen
   * when the motion is another one.
   */
  over?: Record<string, Vec3>;
}

/**
 * A correction on top of finished motion (docs/film-animation.md, "Corrections"): what some bones are turned and moved
 * by for some frames, whatever keys, clips and constraints have them do. Put on after those (armature/fixes.ts) and
 * before pins.
 */
export interface PoseFix {
  id: string;
  /** No two of an armature have the same. */
  name: string;
  /** Scene frames between which it holds in full, and how many it takes to come and to go. */
  from: number;
  until: number;
  ease_in: number;
  ease_out: number;
  /** How much of it counts (1 when absent). */
  amount?: number;
  mute?: boolean;
  /** At least one, in the order of their frames. */
  keys: FixKey[];
}

export interface PoseBone {
  location: Vec3;
  rotation_euler: Vec3;
  scale: Vec3;
  /** Bone constraints (e.g. IK), evaluated in armature space during pose evaluation. */
  constraints?: ConstraintData[];
  /**
   * IK settings (Blender pose bone properties, set with pose.ik_settings_set). lock_ik_*: IK
   * chains may not rotate the bone about its local X / Y / Z axis (Y runs along the bone).
   */
  lock_ik_x?: boolean;
  lock_ik_y?: boolean;
  lock_ik_z?: boolean;
  /** IK limits: keep the rotation about local X / Y / Z (relative to the rest pose) in [ik_min_*, ik_max_*]. */
  use_ik_limit_x?: boolean;
  use_ik_limit_y?: boolean;
  use_ik_limit_z?: boolean;
  /** Radians, -π … 0. */
  ik_min_x?: number;
  ik_min_y?: number;
  ik_min_z?: number;
  /** Radians, 0 … π. */
  ik_max_x?: number;
  ik_max_y?: number;
  ik_max_z?: number;
  /** IK resistance to rotating about local X / Y / Z, 0 … 0.99. */
  ik_stiffness_x?: number;
  ik_stiffness_y?: number;
  ik_stiffness_z?: number;
}

export type CollisionShape = 'BOX' | 'SPHERE' | 'CAPSULE' | 'CYLINDER' | 'CONE' | 'CONVEX_HULL' | 'MESH';

export interface RigidBodyData {
  /** ACTIVE bodies are simulated; PASSIVE bodies are static (or animated) colliders. */
  type: 'ACTIVE' | 'PASSIVE';
  enabled: boolean;
  /** Passive bodies follow their animation instead of the simulation. */
  kinematic: boolean;
  mass: number;
  friction: number;
  restitution: number;
  collision_shape: CollisionShape;
  collision_margin: number;
  linear_damping: number;
  angular_damping: number;
  /**
   * Frame at which an ACTIVE body starts to be simulated (null = the rigid body world's
   * frame_start): before it the body follows its animated / parented / constrained transform, as
   * an Animated (kinematic) body does (a held or thrown prop). An integer within ±1e6.
   */
  start_frame: number | null;
  /** Velocity (m/s, world space) the body gets when its simulation starts, each component ±1000. */
  initial_linear_velocity: Vec3;
  /** Angular velocity (rad/s, world space) the body gets when its simulation starts, each ±1000. */
  initial_angular_velocity: Vec3;
  /**
   * Whether the body also keeps the velocity its animated transform had at start_frame (a prop
   * released from a moving hand), added to the initial velocities.
   */
  inherit_velocity: boolean;
}

export type SplineType = 'POLY' | 'BEZIER' | 'NURBS';
export type HandleType = 'AUTO' | 'VECTOR' | 'ALIGNED' | 'FREE';

export interface SplinePoint {
  co: Vec3;
  /** Bezier handles (null for POLY/NURBS points, or AUTO handles computed on evaluation). */
  handle_left: Vec3 | null;
  handle_right: Vec3 | null;
  handle_left_type: HandleType;
  handle_right_type: HandleType;
  /** Bevel/taper radius multiplier. */
  radius: number;
  /** Twist around the curve tangent (radians). */
  tilt: number;
  /** NURBS weight. */
  weight: number;
}

export interface Spline {
  type: SplineType;
  points: SplinePoint[];
  use_cyclic_u: boolean;
  /** Per-spline resolution (0 = use the curve's resolution_u). */
  resolution_u: number;
  order_u: number;
  use_endpoint_u: boolean;
  use_smooth: boolean;
  material_index: number;
}

export type CurveFillMode = 'FULL' | 'BACK' | 'FRONT' | 'HALF' | 'NONE' | 'BOTH';
export type TextAlignX = 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFY' | 'FLUSH';
export type TextAlignY = 'TOP_BASELINE' | 'TOP' | 'CENTER' | 'BOTTOM' | 'BOTTOM_BASELINE';

/**
 * Curve datablock, used by CURVE objects and (with the text fields) FONT objects, like
 * Blender's Curve / TextCurve.
 */
export interface CurveData {
  id: string;
  name: string;
  dimensions: '2D' | '3D';
  splines: Spline[];
  resolution_u: number;
  render_resolution_u: number;
  bevel_mode: 'ROUND' | 'OBJECT';
  bevel_depth: number;
  bevel_resolution: number;
  /** Optional curve object whose shape is used as the bevel profile (bevel_mode OBJECT). */
  bevel_object: string | null;
  /** Fraction of the curve to build the bevel along (0..1), for "growing" animations. */
  bevel_factor_start: number;
  bevel_factor_end: number;
  extrude: number;
  offset: number;
  fill_mode: CurveFillMode;
  use_fill_caps: boolean;
  twist_mode: 'Z_UP' | 'MINIMUM' | 'TANGENT';
  /** Follow Path: number of frames to traverse the path, and the current evaluation time. */
  path_duration: number;
  eval_time: number;
  use_path: boolean;
  /** Text (FONT objects) */
  body: string;
  font: string;
  size: number;
  space_line: number;
  space_word: number;
  space_character: number;
  shear: number;
  align_x: TextAlignX;
  align_y: TextAlignY;
  offset_x: number;
  offset_y: number;
}

export interface BoneData {
  name: string;
  parent: string | null;
  /** Rest pose in armature space. The bone's Y axis points from head to tail. */
  head: Vec3;
  tail: Vec3;
  roll: number;
  use_connect: boolean;
  use_deform: boolean;
  envelope_distance: number;
  envelope_weight: number;
  head_radius: number;
  tail_radius: number;
}

export interface ArmatureData {
  id: string;
  name: string;
  bones: BoneData[];
  display_type: 'OCTAHEDRAL' | 'STICK' | 'BBONE' | 'ENVELOPE' | 'WIRE';
  show_names: boolean;
  show_axes: boolean;
  /** REST shows the rest pose (pose transforms ignored). */
  pose_position: 'POSE' | 'REST';
}

/** Mesh shape key (morph target). Positions are absolute, vertex count must match the mesh. */
export interface ShapeKeyData {
  name: string;
  value: number;
  slider_min: number;
  slider_max: number;
  mute: boolean;
  /** Name of the key this one is relative to ('' = the basis / mesh itself). */
  relative_key: string;
  /** Float32 xyz positions (little endian). */
  data: Uint8Array;
}

/** Named per-vertex weights (Blender vertex group). Vertex count must match the mesh. */
export interface VertexGroupData {
  name: string;
  /** Float32 weights (little endian), one per vertex, 0..1. */
  weights: Uint8Array;
}

/** A painting in a snapshot: its map, base picture and strokes. */
export interface MeshPaintSnapshot {
  size: number;
  scale: Vec3;
  uvs_base64: string;
  base_base64?: string;
  strokes: (Omit<import('../paint/stroke').PaintStroke, 'points'> & { points_base64: string })[];
}

export interface MeshBlock {
  id: string;
  name: string;
}

export type LightType = 'POINT' | 'SUN' | 'SPOT' | 'AREA';
export type AreaShape = 'SQUARE' | 'RECTANGLE' | 'DISK' | 'ELLIPSE';

export const LIGHT_PATTERN_KINDS = [
  'LEAVES',
  'BRANCHES',
  'BLINDS',
  'BARS',
  'GRID',
  'WINDOW',
  'GLASS',
  'WATER',
  'CLOUDS',
  'STARS',
  'SPOTS',
  'IMAGE',
] as const;
export type LightPatternKind = (typeof LIGHT_PATTERN_KINDS)[number];

/** What a lamp shines through: its light falls in spots, stripes or as a picture (render/light-pattern.ts). */
export interface LightPattern {
  kind: LightPatternKind;
  /** IMAGE: id of a picture of the project. */
  image?: string | null;
  /** How large one piece of it falls (metres): at any place for a sun, 3 m away from every other lamp. */
  size: number;
  /** 0 sharp … 1 hardly more than a change of light and shade. */
  softness: number;
  /** Share of the light that it shapes (0 … 1). */
  strength: number;
  /** How fast it moves: 0 it stands still, 1 as in life. */
  speed: number;
  /** Turned about the way of the light (radians). */
  turn: number;
  seed: number;
  /** Seconds it has moved for: what the evaluation of a frame says, never stored. */
  time?: number;
}

export interface LightData {
  id: string;
  name: string;
  type: LightType;
  color: Vec3;
  /** Power in watts (point/spot/area) or irradiance strength in W/m² (sun). */
  energy: number;
  use_shadow: boolean;
  shadow_soft_size: number;
  spot_size: number;
  spot_blend: number;
  shape: AreaShape;
  size: number;
  size_y: number;
  /**
   * SUN: angular diameter of the sun disc in radians (Blender SunLight.angle, default 0.526°);
   * larger values give softer sun shadows in the path tracer.
   */
  angle?: number;
  /**
   * Ids of the objects it lights, with everything that hangs from them (absent: all). For the pictures of
   * the film: a fill or an edge of light on a figure leaves the set alone. Viewport and path tracer light all.
   */
  only?: string[];
  /**
   * How much the air shows of its light, in pictures of the film (0…1): the beam of a lighthouse or a torch,
   * the glow around a lantern, whatever the look's `shafts` say. Only with `use_shadow`. Absent: 0.
   */
  beam?: number;
  /**
   * How strongly it shows as a highlight on smooth surfaces (0…1). A large lamp that only fills would else lie
   * as a pale disc on still water. Rendered pictures; viewport and path tracer show it as it is. Absent: 1.
   */
  specular_factor?: number;
  /** What stands in its light: leaves, blinds, moving water, a picture. Absent or null: nothing. */
  pattern?: LightPattern | null;
  /**
   * It shines in the mean colour of a moving picture: what a television throws into the room. Its own
   * colour and power are those for a white picture.
   */
  shows?: MovingPicture | null;
}

export type CameraType = 'PERSP' | 'ORTHO';
export type SensorFit = 'AUTO' | 'HORIZONTAL' | 'VERTICAL';

export interface CameraData {
  id: string;
  name: string;
  type: CameraType;
  /** Focal length in millimeters. */
  lens: number;
  sensor_width: number;
  sensor_fit: SensorFit;
  clip_start: number;
  clip_end: number;
  ortho_scale: number;
  shift_x: number;
  shift_y: number;
  dof_use: boolean;
  dof_focus_distance: number;
  dof_aperture_fstop: number;
  /**
   * Depth of field: id of the object kept in focus (Blender dof.focus_object). When it exists the
   * evaluated focus distance is its origin's depth along the camera's view axis, and
   * dof_focus_distance is ignored.
   */
  dof_focus_object?: string | null;
}

export type ProceduralType =
  'NOISE' | 'VORONOI' | 'CHECKER' | 'GRADIENT' | 'WAVE' | 'BRICK' | 'MARBLE' | 'WOOD' | 'MAGIC';

/** Procedural texture (shader-node-like), evaluated identically on CPU and GPU. */
export interface ProceduralTexture {
  type: ProceduralType;
  /** Texture coordinates: GENERATED (bounding box 0..1), OBJECT (object space) or UV. */
  mapping: 'GENERATED' | 'OBJECT' | 'UV';
  scale: number;
  detail: number;
  roughness: number;
  distortion: number;
  /** Color ramp: factor 0 → color_a, 1 → color_b (scalar channels use the red component). */
  color_a: Vec4;
  color_b: Vec4;
  /** Ramp remap: factor values below ramp_low map to 0, above ramp_high to 1. */
  ramp_low: number;
  ramp_high: number;
  seed: number;
  /** Type-specific options (e.g. brick mortar_size, wave_type). */
  params: Record<string, number | string>;
}

export interface TextureSlot {
  /** Image datablock id ('' when the slot is procedural). */
  image: string;
  scale: Vec2;
  offset: Vec2;
  /** When set, the slot uses this procedural texture instead of the image. */
  procedural?: ProceduralTexture | null;
  /** Turns the picture counter-clockwise on the surface (radians, default 0), about the coordinates' origin. */
  rotation?: number;
  /**
   * Where the image's coordinates come from: the mesh's UV map (default), or BOX: from the three axes of
   * the object (undeformed position × the object's own scale, so `scale` counts repeats per metre).
   */
  projection?: 'UV' | 'BOX';
  /** BOX: how softly the three sides run into each other, 0 (a hard edge) … 1 (default 0.25). */
  blend?: number;
  /** How much of the image counts, 0 (the plain value) … 1 (default); a normal map's bumps up to 10. */
  strength?: number;
  /** A moving picture takes the place of `image`, by the scene frame (doc/moving.ts). */
  moving?: MovingPicture | null;
}

export type MaterialTextureChannel =
  'base_color' | 'metallic' | 'roughness' | 'normal' | 'emission' | 'alpha';
/** What an image may drive: the channels, and how much ambient light reaches the surface (red; images only). */
export type MaterialMapChannel = MaterialTextureChannel | 'occlusion';
export type BlendMethod = 'OPAQUE' | 'CLIP' | 'BLEND';

/** Principled-BSDF style physically based material. Colors are linear RGB(A). */
export interface MaterialData {
  id: string;
  name: string;
  base_color: Vec4;
  metallic: number;
  roughness: number;
  ior: number;
  transmission: number;
  emission_color: Vec3;
  emission_strength: number;
  alpha: number;
  blend_method: BlendMethod;
  alpha_threshold: number;
  coat_weight: number;
  coat_roughness: number;
  sheen_weight: number;
  sheen_tint: Vec3;
  normal_strength: number;
  use_backface_culling: boolean;
  textures: Partial<Record<MaterialMapChannel, TextureSlot | null>>;
  // what only the pictures of the film show (render/film-shade.ts); absent: nothing of it
  /** Light that goes under the surface and comes out beside it: skin, wax (0…1). */
  subsurface_weight?: number;
  /** How far it goes, in metres (default 0.01). */
  subsurface_radius?: number;
  /**
   * How far each colour goes against that (linear; default a skin's red); with `translucency`, the
   * colour of the light that shines through (default the base colour).
   */
  subsurface_color?: Vec3;
  /** Light from behind that shines through something thin: leaves, paper, curtains (0…1). */
  translucency?: number;
  /** The two shines along strands, as hair has (0…1); they run along v of the UV map, else down the object. */
  strand_shine?: number;
  /**
   * Ribbons with a picture of strands (character/strand-cards.ts): hair thinner than a pixel is drawn paler, not
   * left out, and fewer ribbons are drawn the smaller the thing is in the picture.
   */
  strands?: boolean;
}

export interface ImageData {
  id: string;
  name: string;
  mime: string;
  width: number;
  height: number;
}

export interface CollectionData {
  id: string;
  name: string;
  parent: string | null;
  hide_viewport: boolean;
  hide_render: boolean;
  color_tag: string;
  /** Origin of the collection when instanced by an empty (Blender instance_offset). */
  instance_offset: Vec3;
}

export type ViewTransform = 'STANDARD' | 'AGX' | 'FILMIC' | 'ACES' | 'NEUTRAL';
export type RenderEngine = 'RASTER' | 'PATHTRACER';

export interface RenderSettings {
  engine: RenderEngine;
  resolution_x: number;
  resolution_y: number;
  resolution_percentage: number;
  samples: number;
  film_transparent: boolean;
  view_transform: ViewTransform;
  exposure: number;
  use_shadows: boolean;
  use_ambient_occlusion: boolean;
  use_bloom: boolean;
  /** Path tracer: maximum light bounces and denoising. */
  max_bounces: number;
  use_denoising: boolean;
  /**
   * Motion blur of the film's pictures (absent: on, but for drafts): the shutter opens at the frame and
   * stays open for `motion_blur_shutter` of it (default 0.5, the 180° shutter of film).
   * `motion_blur_steps`: moments a renderer that samples the time takes (default 8); the film's own
   * follows every point along its way and takes none.
   */
  use_motion_blur?: boolean;
  motion_blur_shutter?: number;
  motion_blur_steps?: number;
}

export type EnvironmentType = 'NONE' | 'STUDIO' | 'SKY' | 'IMAGE';

export interface WorldSettings {
  color: Vec3;
  strength: number;
  environment: EnvironmentType;
  environment_image: string | null;
  /** false: the sun of an .hdr picture lights softly with the rest of it, not as a lamp with shadows. */
  environment_sun?: boolean;
  environment_rotation: number;
  environment_strength: number;
  show_environment_background: boolean;
  /** Procedural sky (environment 'SKY'): linear colors, sun direction in radians. */
  sky_zenith_color: Vec3;
  sky_horizon_color: Vec3;
  sky_ground_color: Vec3;
  sun_elevation: number;
  sun_rotation: number;
  sun_intensity: number;
  sun_size: number;
  sun_color: Vec3;
  /** Distance fog (Blender mist): 0 disables. */
  mist_density: number;
  mist_color: Vec3;
  /**
   * Mist that lies on the ground, in pictures of the film and the desk: over `mist_base` (world height,
   * default 0) it thins out to a third in every `mist_height` metres. Absent: as thick everywhere.
   */
  mist_height?: number;
  mist_base?: number;
  /** Clouds in the procedural sky. Absent: a clear one. */
  clouds?: SkyClouds | null;
  /** What the sun of the world shines through: water above the sea floor, leaves, clouds. Absent: nothing. */
  sun_pattern?: LightPattern | null;
  /** How wet and how snowed in the places under the open sky are (pictures of the film). Absent: as they were built. */
  ground?: GroundState | null;
}

/** What weather has left on a place, each 0 to 1. */
export interface GroundCover {
  /** How wet what stands under the open sky is. */
  wet: number;
  /** How much of its level places water stands on. */
  puddles: number;
  /** How much snow lies. */
  snow: number;
}

/** The same at a scene frame. */
export interface GroundKey extends GroundCover {
  frame: number;
}

/** What rain and snow do to a world (eval/ground.ts). */
export interface GroundState extends GroundCover {
  /** How it changes, by frame; the values above then count for nothing. Absent: it stays as it is. */
  keys?: GroundKey[];
  /** The rain and the snow of the scene wet it and cover it by themselves. */
  falls?: boolean;
  /** How wet people are wherever they are: who comes in from the rain. Absent: as the sky over them has it. */
  people?: number;
  /** Drops on window panes. */
  panes?: PaneDrops;
  /** Prints of feet. */
  prints?: PrintTrail[];
  /** Set when a frame is drawn: how hard it rains and snows then, and the seconds that have gone by. */
  rain?: number;
  snowing?: number;
  time?: number;
}

export const PRINT_GROUNDS = ['SNOW', 'SAND', 'MUD'] as const;
export type PrintGround = (typeof PRINT_GROUNDS)[number];
export type PrintShape = 'SHOE' | 'BARE' | 'PAW' | 'HOOF';

/** The prints somebody leaves behind (render/film-prints.ts). */
export interface PrintTrail {
  /** The object of the character. */
  who: string;
  shape: PrintShape;
  on: PrintGround;
  /** Seconds after which a print is gone; absent: falling snow alone fills them. */
  fades?: number;
  /**
   * Each step: the scene frame at which the foot is down (in an evaluated world the seconds since, 0 where nothing
   * fills them), its heel (x, y, z), where it points to (radians about Z from +X), its length, its side (1 left,
   * −1 right) and how hard it presses, 1 a grown-up's walk.
   */
  steps: number[][];
}

/** Beads and runs of water on window panes (render/film-drops.ts). */
export interface PaneDrops {
  /** 0 to 1. */
  amount: number;
  seed: number;
  /** Scene frame of the first drop; absent: they have been there for long. */
  from?: number;
  /** The objects whose panes have them; absent: all. */
  objects?: string[];
  /** Seconds since the first drop; set when a frame is drawn. */
  seconds?: number;
}

export const CLOUD_KINDS = ['FAIR', 'TOWERS', 'BANKS', 'HIGH', 'OVERCAST', 'STORM'] as const;
export type CloudKind = (typeof CLOUD_KINDS)[number];

/** The clouds of a sky (render/clouds): the same numbers give the same sky everywhere. */
export interface SkyClouds {
  kind: CloudKind;
  /** How much of the sky they cover, 0..1. */
  amount: number;
  seed: number;
  /** How large they are, 1 as their kind is. */
  size?: number;
  /** The wind they drift with: metres a second, and where it blows to (radians about Z from +X). */
  speed?: number;
  heading?: number;
  /** Seconds they have drifted; set when a frame is drawn. */
  time?: number;
}

export interface SceneSettings {
  name: string;
  /** Active camera object id. */
  camera: string | null;
  frame_start: number;
  frame_end: number;
  fps: number;
  unit_system: 'METRIC' | 'IMPERIAL' | 'NONE';
  unit_scale_length: number;
  /** Physics */
  use_gravity: boolean;
  gravity: Vec3;
  rigidbody_world: RigidBodyWorld;
  /**
   * Director's desk: the shots of the cut, in cut order. Read and write them only through
   * desk/shots.ts (getShots / setShots), which sanitizes them against the document; the whole array
   * is one last-writer-wins value.
   */
  shots: ShotData[];
  /** Director's desk settings (desk/shots.ts getDeskSettings / setDeskSettings). */
  desk: DeskSettings;
  /**
   * What the scene was staged from when a host's SceneBrief staged it (desk/brief record.ts reads and
   * writes it: the host's scene id, the brief's hash, its shots, cast and elements); absent otherwise.
   */
  brief?: unknown;
}

/*
 * Director's desk (shots, cameras and their planned screen layout). The enums mirror rideo's
 * lowercase strings; each list is the source of its union type, so the two never disagree.
 */

/** Shot framing (rideo `camera.framing`). */
export const DESK_FRAMINGS = [
  'extreme_wide',
  'wide',
  // the whole figure, head to toe with a margin under the feet (a "full shot", "medium full")
  'full',
  'medium',
  'medium_close',
  'close_up',
  'extreme_close_up',
  'over_shoulder',
  'pov',
  'insert',
] as const;
export type DeskFraming = (typeof DESK_FRAMINGS)[number];

/** Camera angle around the subjects (rideo CameraSpec `angle`). */
export const DESK_ANGLES = [
  'front',
  'three_quarter_left',
  'three_quarter_right',
  'profile_left',
  'profile_right',
  'back',
  'over_shoulder',
  'pov',
] as const;
export type DeskAngle = (typeof DESK_ANGLES)[number];

/** Camera height (rideo CameraSpec `height`). */
export const DESK_HEIGHTS = ['eye', 'low', 'high', 'overhead'] as const;
export type DeskHeight = (typeof DESK_HEIGHTS)[number];

/** Camera moves: rideo's move library ids (`camera.move`). */
export const DESK_MOVES = [
  'locked_off',
  'push_in',
  'pull_out',
  'dolly_left',
  'dolly_right',
  'pan_left',
  'pan_right',
  'tilt_up',
  'tilt_down',
  'tracking_follow',
  'steadicam_walk',
  'orbit_left',
  'orbit_right',
  'crane_up',
  'crane_down',
  'whip_pan',
  'handheld',
  'dolly_zoom',
  'drone_flyover',
  'rack_focus',
] as const;
export type DeskMove = (typeof DESK_MOVES)[number];

/** Where a subject is on screen (frame thirds). */
export const DESK_SIDES = ['left', 'centre', 'right'] as const;
export type DeskSide = (typeof DESK_SIDES)[number];

/** Which way a subject faces on screen. */
export const DESK_FACINGS = ['left', 'right', 'camera', 'away'] as const;
export type DeskFacing = (typeof DESK_FACINGS)[number];

/** How a shot follows the shot before it in the cut. */
export const DESK_CONTINUITIES = ['cut', 'continuous'] as const;
export type DeskContinuity = (typeof DESK_CONTINUITIES)[number];

/** One subject's planned place on screen (rideo PlannedPlacement); `subject` is an object id. */
export interface DeskLayoutEntry {
  subject: string;
  side: DeskSide;
  facing: DeskFacing;
}

/**
 * Where a shot came from outside the editor, so that results name the shot as its source does:
 * 'host', a shot of an embedding host's SceneBrief (desk/brief stageBrief: `clip` the host's scene id,
 * `shot` its shot id, `index` its index); 'rideo', a shot of a SceneBlocking v1 clip
 * (desk.import_rideo_blocking, and projects stored before briefs existed: `project` and `clip` the
 * clip's).
 */
export const SHOT_EXTERNAL_SOURCES = ['host', 'rideo'] as const;
export type ShotExternalSource = (typeof SHOT_EXTERNAL_SOURCES)[number];

export interface ShotExternalRef {
  source: ShotExternalSource;
  project: string | null;
  clip: string | null;
  shot: string | null;
  index: number | null;
}

/** One shot of the cut: a camera over a range of scene frames, with what it should show. */
export interface ShotData {
  /** 16 base62 characters, like object ids. */
  id: string;
  /** At most 64 characters. */
  name: string;
  /** Disabled shots are skipped by the cut (sequence timing, exports, cameraForFrame). */
  enabled: boolean;
  /** CAMERA object id (null: none yet). */
  camera: string | null;
  /** Scene frames, inclusive; frame_end ≥ frame_start. */
  frame_start: number;
  frame_end: number;
  /** At most 2000 characters. */
  notes: string;
  framing: DeskFraming | null;
  angle: DeskAngle | null;
  height: DeskHeight | null;
  move: DeskMove | null;
  /** Lens focal length the shot asks for, 8–800 mm (null: the framing's default). */
  lens_mm: number | null;
  /** Object ids of the shot's subjects (at most 16). */
  subjects: string[];
  /** Planned screen layout (at most 16 entries, one per subject); [] = none. */
  layout: DeskLayoutEntry[];
  /** 'continuous': the action continues from the previous shot (no jump of marks between them). */
  continuity: DeskContinuity;
  /** Frames before frame_start that are simulated / animated but never exported (≥ 0). */
  pre_roll: number;
  external: ShotExternalRef | null;
}

/** Director's desk settings of a scene. */
export interface DeskSettings {
  /** Size of the set in metres (0 = unknown). */
  set_width: number;
  set_depth: number;
  interior: boolean;
  /** The two actors (object ids) whose line of action is the 180° line (null = chosen automatically). */
  main_pair: [string, string] | null;
  /** Width / height the shots were solved for (null = the render resolution's). */
  aspect: number | null;
  /** Longest / shortest take the video model makes, seconds (rideo's clamp; null = no clamp). */
  max_shot_s: number | null;
  min_shot_s: number | null;
}

export interface RigidBodyWorld {
  enabled: boolean;
  frame_start: number;
  frame_end: number;
  substeps_per_frame: number;
  solver_iterations: number;
  time_scale: number;
}

/** Interpolations that ease between two keys by a formula (Blender's easing equations). */
export const EASING_INTERPOLATIONS = [
  'SINE',
  'QUAD',
  'CUBIC',
  'QUART',
  'QUINT',
  'EXPO',
  'CIRC',
  'BACK',
  'BOUNCE',
  'ELASTIC',
] as const;
export type EasingInterpolation = (typeof EASING_INTERPOLATIONS)[number];
export type Interpolation = 'CONSTANT' | 'LINEAR' | 'BEZIER' | EasingInterpolation;
export type Easing = 'AUTO' | 'EASE_IN' | 'EASE_OUT' | 'EASE_IN_OUT';

export const KEYFRAME_HANDLE_TYPES = ['AUTO_CLAMPED', 'AUTO', 'VECTOR', 'ALIGNED', 'FREE'] as const;
/**
 * How a key's Bezier handle is placed: AUTO_CLAMPED (the default) smooth without overshooting, AUTO
 * smooth, VECTOR towards the neighbouring key, ALIGNED in line with the key's other handle, FREE
 * where it was put.
 */
export type KeyframeHandleType = (typeof KEYFRAME_HANDLE_TYPES)[number];

export interface Keyframe {
  frame: number;
  value: number;
  interpolation: Interpolation;
  easing?: Easing;
  /** Bezier handles; absent: AUTO_CLAMPED. */
  handle_left_type?: KeyframeHandleType;
  handle_right_type?: KeyframeHandleType;
  /** Where an ALIGNED or FREE handle is, from the key: [frames, value] (the left one's frames ≤ 0). */
  handle_left?: [number, number];
  handle_right?: [number, number];
  /** BACK: how far it overshoots (default 1.70158); ELASTIC: height and period of its swings. */
  back?: number;
  amplitude?: number;
  period?: number;
}

/** 'mesh' targets shape key values, 'curve' targets curve/text data. */
export type AnimTargetType =
  'object' | 'material' | 'light' | 'camera' | 'world' | 'scene' | 'mesh' | 'curve';

/** An animation curve for one scalar channel (`path` + `index`) of one datablock. */
export interface FCurve {
  target_type: AnimTargetType;
  target_id: string;
  /** Property path on the target, e.g. 'location', 'rotation_euler', 'energy', 'base_color'. */
  path: string;
  /** Array index for vector properties (0 for scalars). */
  index: number;
  keyframes: Keyframe[];
  /** CYCLIC repeats the keyed range forever (like a Cycles F-modifier). */
  extrapolation: 'CONSTANT' | 'LINEAR' | 'CYCLIC';
  mute: boolean;
  /** F-curve modifiers applied after keyframe evaluation, in order. */
  modifiers?: FModifierData[];
}

export type FModifierType = 'NOISE' | 'STEPPED' | 'GENERATOR' | 'LIMITS' | 'ENVELOPE';

/** F-curve modifier (Blender FModifier): procedural change of an animation curve's value. */
export interface FModifierData {
  type: FModifierType;
  mute?: boolean;
  /** Type-specific parameters (Blender names, e.g. NOISE scale/strength/phase/offset/depth). */
  params: Record<string, number | boolean | string>;
}

export interface DriverVariable {
  name: string;
  target_type: AnimTargetType;
  target_id: string;
  path: string;
  index: number;
}

/**
 * Driver: sets an object property from an expression of other properties (and `frame`).
 * Evaluated after animation, before constraints.
 */
export interface DriverData {
  target_type: AnimTargetType;
  target_id: string;
  path: string;
  index: number;
  expression: string;
  variables: DriverVariable[];
  mute: boolean;
}

export interface ProjectMeta {
  schema_version: number;
  name: string;
  created_at: string;
  /** Free-form app version that created the document. */
  generator: string;
}

/** Plain JSON snapshot of a whole document (for export, debugging and tests). */
export interface SceneSnapshot {
  meta: ProjectMeta;
  scene: SceneSettings;
  render: RenderSettings;
  world: WorldSettings;
  objects: ObjectData[];
  meshes: (MeshBlock & {
    mesh: import('../mesh/types').MeshData;
    shape_keys?: (Omit<ShapeKeyData, 'data'> & { data_base64: string })[];
    vertex_groups?: { name: string; weights_base64: string }[];
    /** What is painted on it (paint/mesh-paint.ts). */
    paint?: MeshPaintSnapshot;
  })[];
  materials: MaterialData[];
  lights: LightData[];
  cameras: CameraData[];
  images: (ImageData & { data_base64: string })[];
  collections: CollectionData[];
  fcurves: FCurve[];
  curves?: CurveData[];
  armatures?: ArmatureData[];
  drivers?: DriverData[];
  /** The film's parts (absent in a project that has none). */
  film?: FilmSettings;
  script?: string;
  sounds?: (SoundData & { data_base64?: string })[];
  fonts?: (FontData & { data_base64: string })[];
  movies?: MovieData[];
  strips?: StripData[];
  actions?: ActionData[];
  markers?: MarkerData[];
  /** What the film adds to each shot, by shot id. */
  shot_film?: Record<string, ShotFilmData>;
}

export type DatablockKind =
  | 'objects'
  | 'meshes'
  | 'materials'
  | 'lights'
  | 'cameras'
  | 'images'
  | 'collections'
  | 'curves'
  | 'armatures'
  | 'sounds'
  | 'fonts'
  | 'movies'
  | 'strips'
  | 'actions'
  | 'markers';
