import type { Vec3, Vec4 } from '../math/types';
import type { DeskFraming, FModifierData, Keyframe, SkyClouds, WorldSettings } from './types';

/*
 * What a film has besides its scene and its shots (docs/film.md): the script, sounds, the strips of
 * the edit, animation clips (actions) and the tracks that play them, markers, the film's look and
 * what each shot changes of it.
 *
 * The cut itself stays the scene's shots (SceneSettings.shots, desk/shots.ts): nothing here repeats
 * it. What a film adds to a shot is kept apart from it, by the shot's id (ShotFilmData), so the shots
 * a host stages and reads back (desk/brief) never change shape.
 *
 * Times: a *scene frame* is a frame of the timeline; a *film frame* counts the frames of the cut from
 * 0 (the first frame of the first enabled shot), at the scene's frame rate.
 */

// ---------------------------------------------------------------------------- sounds

/** What a sound is in the mix: levels, ducking and stems go by it. */
export const SOUND_BUSES = ['DIALOGUE', 'MUSIC', 'EFFECTS', 'AMBIENCE'] as const;
export type SoundBus = (typeof SOUND_BUSES)[number];

/** How a sound is made when it has no file: a generator of audio/ with its parameters. */
export interface SoundRecipe {
  /** Generator id, e.g. 'sfx.footsteps', 'music.score', 'voice.speech' (audio/generators.ts). */
  generator: string;
  params: Record<string, unknown>;
  seed: number;
}

/** The mouth shapes of speech (visemes), as film characters have them (docs/film-characters.md). */
export const VISEMES = [
  'REST', // closed, relaxed
  'MBP', // m b p
  'AI', // a i (open)
  'E', // e
  'O', // o
  'U', // u oo w q
  'FV', // f v
  'L', // l th
  'ETC', // c d g k n r s t y z
] as const;
export type Viseme = (typeof VISEMES)[number];

/** One mouth shape of a line, from `time` (seconds from the sound's start) to the next cue. */
export interface SpeechCue {
  time: number;
  viseme: Viseme;
  /** How far the mouth goes into the shape, 0…1. */
  strength: number;
}

/** A word of a line, for subtitles and captions. */
export interface SpeechWord {
  text: string;
  start: number;
  end: number;
}

/** What is said in a sound. */
export interface SpeechData {
  /** The character's name as the script has it ('' = narrator). */
  speaker: string;
  text: string;
  cues: SpeechCue[];
  words: SpeechWord[];
}

/** Rooms a sound can be heard in, and what it can come through (audio/space.ts). */
export const SOUND_ROOMS = [
  'SMALL_ROOM',
  'ROOM',
  'HALL',
  'CHURCH',
  'CAVE',
  'OUTDOORS',
  'UNDERWATER',
  'NEXT_DOOR',
  'PHONE',
  'RADIO',
] as const;
export type SoundRoomType = (typeof SOUND_ROOMS)[number];

export interface SoundRoom {
  type: SoundRoomType;
  /** 0 nothing of it … 1 all: far from the microphone, or only through the telephone. */
  amount: number;
}

/** A sound datablock: an encoded audio file (its bytes: SceneDoc.getSoundBytes), or a recipe. */
export interface SoundData {
  id: string;
  name: string;
  source: 'FILE' | 'RECIPE';
  /** MIME type of the file ('' for a recipe). */
  mime: string;
  recipe: SoundRecipe | null;
  /** Seconds. */
  duration: number;
  sample_rate: number;
  channels: number;
  speech: SpeechData | null;
  /** Where the file comes from and its licence (listed by the film's credits). */
  credit: string;
  /** A recording of a line of the script (audio/voice/lines.ts); absent: none. */
  take?: SoundTake;
}

/** A recorded take of a line of the script. */
export interface SoundTake {
  /** The number of the line's scene, and its place among the scene's lines, from 1, when it was recorded. */
  scene: string;
  line: number;
  /** Take 1, 2, 3 … of the line. */
  number: number;
  /** Seconds of the sound that are heard: its ends; what lies outside is kept to set them wider. */
  from: number;
  to: number;
  /** Seconds at which the first word begins and the last one ends. */
  said: [number, number];
  /** The recording was louder than the microphone's input takes. */
  clipped?: boolean;
}

/**
 * A typeface for titles and text objects: a font file (TrueType or OpenType outlines, also in a WOFF 1
 * file; its bytes: SceneDoc.getFontBytes).
 */
export interface FontData {
  id: string;
  name: string;
  family: string;
  /** 'Regular', 'Bold Italic' … as the file says. */
  style: string;
  mime: string;
  /** Its author and licence (listed by the film's credits). */
  credit: string;
}

// ---------------------------------------------------------------------------- moving pictures

/**
 * A moving picture: pictures one after the other at their own rate. They lie beside the project, not in it
 * (doc/moving.ts): a file each, numbered from 0, in a folder named by what is in them.
 */
export interface MovieData {
  id: string;
  name: string;
  /** The folder of its pictures: 32 hexadecimal digits. */
  files: string;
  frames: number;
  /** Pictures a second, as the file had them (29.97 is 30000 / 1001). */
  fps: number;
  width: number;
  height: number;
  /** Parts of its pictures are clear. */
  alpha: boolean;
  /** What a picture's file is. */
  type: 'JPEG' | 'PNG';
  /** Beside each of them lies its scene-linear light as OpenEXR (absent: none). */
  light?: boolean;
  /** Mean colour of each picture: three sRGB bytes, packed as base64. What lamps in its colour shine with. */
  means: string;
  /** Bytes of its files. */
  bytes: number;
  /** The sound that came with it (a datablock of its own). */
  sound?: string | null;
  /** Where it comes from and its licence (listed by the film's credits). */
  credit: string;
}

export const MOVING_ENDS = ['HOLD', 'LOOP', 'BLANK'] as const;
/** After its last picture, and before its first: the nearest one stays, it goes round, or nothing shows. */
export type MovingEnd = (typeof MOVING_ENDS)[number];

/** A moving picture where it is shown: an imported one, or a shot of this film as its own camera sees it. */
export interface MovingSource {
  movie?: string;
  shot?: string;
  end: MovingEnd;
}

/** A moving picture on a surface, or as the colour of a lamp. */
export interface MovingPicture extends MovingSource {
  /** The scene frame at which it begins. */
  start: number;
  /** Seconds left out at its beginning. */
  offset: number;
  speed: number;
}

export const CLIP_WINDOWS = ['RECTANGLE', 'ELLIPSE', 'LINE'] as const;

/**
 * The part of the frame a clip shows in. Places and sizes are shares of the frame's width and height.
 * LINE: the side of a line through its middle that `angle` points to (0 = to the right of it, 180 = to the
 * left, 90 = above).
 */
export interface ClipWindow {
  shape: (typeof CLIP_WINDOWS)[number];
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees, counter-clockwise. */
  angle: number;
  /** Width of its soft edge, a share of the frame's height. */
  soft: number;
  /** A line drawn along its edge: its width (share of the frame's height; 0 = none) and colour. */
  line: number;
  line_color: Vec4;
}

/** Where a clip is at a frame counted from its strip's start; between two keys it goes softly. */
export interface ClipKey {
  frame: number;
  scale?: number;
  shift?: [number, number];
  turn?: number;
  opacity?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  angle?: number;
}

/** What a CLIP strip shows, besides the fields it has in common with an image. */
export interface StripClip extends MovingSource {
  /** Degrees, counter-clockwise. */
  turn: number;
  window?: ClipWindow | null;
  keys?: ClipKey[];
}

/** A finished picture of a shot that stands in place of the drawn one (film/plates.ts). */
export interface ShotPlate {
  movie: string;
  /** Number of the picture (from 0) that the shot's first scene frame shows; may be negative or a fraction. */
  from: number;
  /** Scene frames from one picture to the next: the speed of the shot when they went out. */
  step: number;
  /** DONE: shown as it is. APPLY: its scene-linear light goes through the look of the shot. */
  look: 'APPLY' | 'DONE';
  /** What the shot showed when its pictures went out to be finished (film/shown.ts). */
  shown?: ShownPart[];
}

// ---------------------------------------------------------------------------- the edit

export const STRIP_TYPES = ['SOUND', 'TITLE', 'SUBTITLE', 'IMAGE', 'COLOR', 'ADJUSTMENT', 'CLIP'] as const;
export type StripType = (typeof STRIP_TYPES)[number];

export const STRIP_BLENDS = ['OVER', 'ADD', 'MULTIPLY', 'SCREEN'] as const;
export type StripBlend = (typeof STRIP_BLENDS)[number];

export const TITLE_ANIMATIONS = ['NONE', 'FADE', 'RISE', 'TYPE', 'TRACK', 'ROLL'] as const;
/**
 * How a title comes and goes: FADE in and out; RISE fades while moving up; TYPE letter by letter;
 * TRACK opens the letter spacing slowly; ROLL scrolls the text up through the frame (end credits).
 */
export type TitleAnimation = (typeof TITLE_ANIMATIONS)[number];

/** How a TITLE or SUBTITLE strip's text looks. Sizes are shares of the picture's height. */
export interface TitleStyle {
  /** A font datablock, or a built-in face by its name (film/fonts/face.ts); null: the built-in sans serif. */
  font: string | null;
  size: number;
  color: Vec4;
  align: 'LEFT' | 'CENTER' | 'RIGHT';
  /** Where the text block's anchor is in the picture, 0…1 from the left and from the top. */
  x: number;
  y: number;
  /** Extra space between letters (shares of the size) and lines (1 = single). */
  tracking: number;
  leading: number;
  /** Outline and drop shadow, shares of the size (0 = none). */
  outline: number;
  outline_color: Vec4;
  shadow: number;
  /** A box behind the text (alpha 0 = none). */
  background: Vec4;
  animation: TitleAnimation;
}

/**
 * A strip of the edit, over the cut the shots make. SOUND plays a sound; TITLE and SUBTITLE draw
 * text; IMAGE lays an image over the picture, CLIP a moving one or another shot; COLOR a flat colour;
 * ADJUSTMENT changes the look of the picture under it. Fields a type does not use keep their defaults.
 */
export interface StripData {
  id: string;
  name: string;
  type: StripType;
  /** Track, from 1. Picture strips draw over the shots from the lowest channel up. */
  channel: number;
  /**
   * The shot the strip moves with: `frame_start` then counts from the shot's first film frame (it may
   * be negative: a sound leading into the shot). Null: it counts from the film's start.
   */
  shot: string | null;
  frame_start: number;
  /** Frames it lasts. SOUND: 0 plays the sound to its end. */
  frame_length: number;
  mute: boolean;
  lock: boolean;
  /** Frames to fade in from and out to nothing (sound: silence). */
  fade_in: number;
  fade_out: number;

  // SOUND
  sound: string | null;
  bus: SoundBus;
  gain_db: number;
  /** −1 left … 1 right. */
  pan: number;
  /** Seconds skipped at the sound's start. */
  offset: number;
  /** Playback rate (pitch changes with it, as tape does). */
  speed: number;
  loop: boolean;
  /** Level changes over the strip: [frame from the strip's start, dB], linear in dB between them. */
  envelope: [number, number][];
  /** Where it is over the strip: [frame from the strip's start, pan]; it then stands for `pan`. */
  pan_curve?: [number, number][];
  /** Hertz above which it is softened: far away, or behind a wall (absent: nothing is). */
  lowpass?: number;
  /** The room it sounds in. Absent: a line or an effect sounds in the room of its shot's scene; null: in none. */
  room?: SoundRoom | null;

  // pictures (TITLE, SUBTITLE, IMAGE, COLOR, ADJUSTMENT)
  opacity: number;
  blend: StripBlend;
  text: string;
  /** SUBTITLE: who speaks. */
  speaker: string;
  style: TitleStyle;
  image: string | null;
  /** IMAGE: how it fills the frame, its scale and its shift (shares of the frame's height). */
  fit: 'CONTAIN' | 'COVER' | 'STRETCH';
  scale: number;
  shift: [number, number];
  /** IMAGE: a slow pan or zoom: the scale and shift it ends with (absent or null: it stands still). */
  motion?: { scale: number; shift: [number, number] } | null;
  /** CLIP: what it shows, from `offset` seconds on at its `speed` (absent for other types). */
  clip?: StripClip;
  color: Vec4;
  /** ADJUSTMENT: what of the look it changes (mixed in by its opacity and fades). */
  look: Partial<LookSettings> | null;
}

export const TRANSITION_TYPES = ['DISSOLVE', 'DIP', 'WIPE', 'PUSH', 'IRIS', 'WHIP'] as const;
/**
 * DISSOLVE mixes the two shots; DIP goes through a colour; WIPE uncovers the new shot along
 * `angle`; PUSH moves the old shot out as the new one comes in; IRIS opens a circle; WHIP blurs both
 * along `angle`.
 */
export type TransitionType = (typeof TRANSITION_TYPES)[number];

/**
 * How a shot begins from the one before it, centred on the cut (the film's length does not change).
 * Across a gap (ShotFilmData.gap), or before the first shot, it goes through `color`: its first half
 * ends the shot before the gap, its second begins the shot after it.
 */
export interface TransitionData {
  type: TransitionType;
  /** Film frames it lasts, half of them on each side of the cut. */
  length: number;
  color: Vec3;
  /** Direction in radians: 0 = towards the right, π/2 = up. */
  angle: number;
  /** Width of the soft edge, a share of the frame (WIPE, IRIS). */
  softness: number;
  /**
   * Where the circle of an IRIS closes and opens (absent: the middle): a place in the picture, shares of it from the
   * left and from the top, or an object by its id, which it follows (the face of an actor).
   */
  center?: [number, number] | string | null;
}

export const MARKER_SPACES = ['SCENE', 'FILM'] as const;

/** A named frame: of the scene's timeline, or of the film (a beat of the music, a turn of the story). */
export interface MarkerData {
  id: string;
  name: string;
  space: (typeof MARKER_SPACES)[number];
  frame: number;
  color: string;
}

// ---------------------------------------------------------------------------- animation clips

/**
 * One animated channel of an action: a data path on the object that plays it ('OBJECT'), or on its
 * data ('DATA': a mesh's shape keys, a light, a camera, a curve).
 */
export interface ActionChannel {
  target: 'OBJECT' | 'DATA';
  path: string;
  index: number;
  keyframes: Keyframe[];
  /**
   * Instead of keyframes, one value per frame from the action's frame_start on (linear between them):
   * what motion capture and bakes give. Packed as base64 of little endian 32-bit floats
   * (anim/nla.ts encodeSamples), a tenth of what keyframes take.
   */
  samples?: string;
  extrapolation: 'CONSTANT' | 'LINEAR' | 'CYCLIC';
  modifiers?: FModifierData[];
}

/** An animation clip, played by the NLA strips of any object that has its channels. */
export interface ActionData {
  id: string;
  name: string;
  channels: ActionChannel[];
  frame_start: number;
  frame_end: number;
  /** Its last frame leads back into its first (walks, idles). */
  use_cyclic: boolean;
  /** The rig it was made for: 'humanoid', 'quadruped', another rig's name, '' for any object. */
  rig: string;
  /**
   * How high the hips of the armature it was made on are at rest (metres): bone locations are scaled by
   * the ratio when it plays on a larger or smaller one (NlaStripData.location_scale). Absent: unknown.
   */
  rig_size?: number;
  /**
   * The skeleton it was recorded on, at rest, facing −Y with its feet at 0: motion capture brings its own, and
   * mocap.retarget carries the motion over from it. Absent: the bones of the film's own figures.
   */
  skeleton?: ClipBone[];
  /** What a clip of hanging hair and cloth was made from: another movement now, and it is out of date. */
  follow?: FollowSource;
  tags: string[];
  description: string;
}

/** What a clip of things that swing was made from (clips/follow-track.ts). */
export interface FollowSource {
  /** The script scene it is for; absent: the frames somebody asked for. */
  scene?: string;
  /** What was asked for: chains by name, or one by its bones, and how they swing. */
  chains?: string[];
  bones?: string[];
  stiffness?: number;
  damping?: number;
  gravity: number;
  /** World, m/s; SCENE: what blows where the figure is. */
  wind: Vec3 | 'SCENE';
  /** Most degrees a bone leaves its pose. */
  limit: number;
  collide: boolean;
  /** A mark of the chains and their bones. */
  rig: string;
  /** The bones the chains hang on or go by, and where they were at every n-th frame (packed samples). */
  parents: string[];
  every: number;
  at: string;
}

/** A bone of a clip's own skeleton (see BoneData). */
export interface ClipBone {
  name: string;
  parent: string | null;
  head: Vec3;
  tail: Vec3;
  roll: number;
}

export const NLA_BLENDS = ['REPLACE', 'ADD', 'COMBINE'] as const;
/**
 * How a strip's values join what is below it: REPLACE mixes towards them by the influence; ADD adds
 * them; COMBINE adds their change from the rest value (scales multiply).
 */
export type NlaBlend = (typeof NLA_BLENDS)[number];

/** A clip placed on an object's timeline (scene frames). */
export interface NlaStripData {
  id: string;
  name: string;
  action: string;
  frame_start: number;
  frame_end: number;
  /** The part of the action it plays. */
  action_frame_start: number;
  action_frame_end: number;
  /** Time scale: 2 plays the action at half speed. */
  scale: number;
  /** Times the action's part plays (may be fractional). */
  repeat: number;
  use_reverse: boolean;
  blend_type: NlaBlend;
  influence: number;
  /**
   * Factor on the bone locations of its action (the hips of a sit, a jump): a clip made on a large body
   * played by a small one. Absent: 1.
   */
  location_scale?: number;
  /** Frames over which its influence grows from 0 and falls back to 0. */
  blend_in: number;
  blend_out: number;
  /** Outside its frames: HOLD both ends, HOLD_FORWARD after it, or NOTHING. */
  extrapolation: 'HOLD' | 'HOLD_FORWARD' | 'NOTHING';
  mute: boolean;
}

/** A track of an object's NLA, evaluated from the first (lowest) to the last. */
export interface NlaTrackData {
  id: string;
  name: string;
  mute: boolean;
  /** When any track of the object is solo, only solo tracks play. */
  solo: boolean;
  strips: NlaStripData[];
}

// ---------------------------------------------------------------------------- the look

/**
 * The finish of the picture, the same in every renderer (render/look): exposure and white balance on
 * the rendered light, lens effects, then the view transform, the grade and the film's grain. Each
 * field's neutral value leaves the picture as it is.
 */
export interface LookSettings {
  /** The preset it was set from ('' = none); a name only, its values are the fields below. */
  preset: string;

  // light (scene-linear, before the view transform)
  /** Stops, on top of the render settings' exposure. */
  exposure: number;
  /** −1 cool … 1 warm, and −1 green … 1 magenta. */
  temperature: number;
  tint: number;
  /** How much of the sky's light the things in its way keep off (0…1; absent: 1). */
  sky_shade?: number;
  /** How far the small shade in folds and where things touch reaches, in metres (0: none; absent: 0.3). */
  contact_shade?: number;

  // lens (scene-linear)
  /** Glow of bright areas: its strength (0…1), the brightness it starts at and its reach (share of the height). */
  bloom: number;
  bloom_threshold: number;
  bloom_radius: number;
  /** Red glow around highlights, as film has (0…1). */
  halation: number;
  /** Light scattered over the whole picture, as a mist filter does (0…1). */
  diffusion: number;
  /** Darkening towards the corners (0…1), and how soft it starts. */
  vignette: number;
  vignette_softness: number;
  /** Colour fringes towards the edges (0…1) and barrel (+) or pincushion (−) distortion. */
  aberration: number;
  distortion: number;

  // grade (display values, after the view transform)
  contrast: number;
  saturation: number;
  /** Saturation of the less saturated colours only (−1…1). */
  vibrance: number;
  /** Per channel: added to the blacks (0), exponent of the midtones (1) and factor of the whites (1). */
  lift: Vec3;
  gamma: Vec3;
  gain: Vec3;
  /** Colours mixed into the shadows and the highlights, and how much (0…1). */
  shadow_color: Vec3;
  shadow_amount: number;
  highlight_color: Vec3;
  highlight_amount: number;
  /** Lifts the blacks to a soft grey (0…1). */
  fade: number;
  /** A 3D look-up table: an image of n blue slices of n × n side by side; how much of it (0…1). */
  lut: string | null;
  lut_amount: number;
  sharpen: number;
  /** Film grain (0…1) and its size (1 = one pixel at 1080 lines). */
  grain: number;
  grain_size: number;

  // drawing
  /** Steps of light of a cartoon shade (0 = smooth shading; 2…8), and how soft the steps are (0…1). */
  toon: number;
  toon_softness: number;
  /** Ink lines: width in pixels at 1080 lines (0 = none), colour, and how strong inner lines are (0…1). */
  outline: number;
  outline_color: Vec3;
  outline_inner: number;

  // air
  /** Visible beams of the shadowed lights in the scene's mist (0…1). */
  shafts: number;

  /** What changes only a part of the picture (absent: nothing). Those of the film, a scene and a shot add up. */
  corrections?: LookCorrection[];
}

/** What a correction is tied to; what it names of them is multiplied. */
export const CORRECTION_TIES = ['who', 'depth', 'shape', 'colour'] as const;
export type CorrectionTie = (typeof CORRECTION_TIES)[number];
export const CORRECTION_SHAPES = ['ELLIPSE', 'RECTANGLE', 'OUTLINE'] as const;
export type CorrectionShapeKind = (typeof CORRECTION_SHAPES)[number];

/** A change of the light in one part of the picture (look/corrections.ts). */
export interface LookCorrection {
  /** Of a scene's or a shot's corrections, one with the name of another above it takes its place. */
  name: string;
  /** Nothing said: the whole picture. */
  where: CorrectionPlace;
  adjust: CorrectionAdjust;
  /** How much of it (0…1; 0: off). */
  amount: number;
  /** Scene frames it holds for (absent: always), and over how many it comes in and goes (absent: 0). */
  from?: number;
  to?: number;
  fade?: number;
}

export interface CorrectionPlace {
  /** Ids of objects, with all that hangs from them, and of collections. */
  who?: string[];
  /** Metres before the camera, and over how many the edges are spread. */
  depth?: { from?: number; to?: number; soft: number };
  shape?: CorrectionShape;
  colour?: CorrectionColour;
  /** Which of these count the other way round: everything but that. */
  not?: CorrectionTie[];
}

/** An area of the picture, soft at its edge. */
export interface CorrectionShape {
  kind: CorrectionShapeKind;
  /** Corners of an OUTLINE in its own frame: −1…1 from the middle to the right and down. */
  points?: [number, number][];
  /** Part of its size the edge is spread over (0…1). */
  soft: number;
  /**
   * The object it goes with (a figure: with its face). Places and sizes are metres beside it then, as the
   * camera sees them, else shares of the picture's width and height.
   */
  follow?: string;
  /** Where it is, in the order of the frames; one alone holds for all of them. */
  keys: CorrectionKey[];
}

export interface CorrectionKey {
  /** Scene frame. */
  frame: number;
  /** Its middle: from the left and the top, or beside what it follows, to the right and down. */
  x: number;
  y: number;
  /** All of it, from edge to edge, before it is turned. */
  width: number;
  height: number;
  /** Turned clockwise, degrees. */
  angle: number;
}

/** A range of colours as the picture shows them before its grade. */
export interface CorrectionColour {
  /** Degrees (0 red, 120 green, 240 blue), and how many to both sides. */
  hue?: number;
  hue_range?: number;
  /** 0…1. */
  saturation?: [number, number];
  brightness?: [number, number];
  /** How wide the edges of the range are (0…1). */
  soft: number;
}

/** What is changed; what is absent stays. */
export interface CorrectionAdjust {
  /** Stops. */
  exposure?: number;
  /** −1 cool … 1 warm, and −1 green … 1 magenta. */
  temperature?: number;
  tint?: number;
  /** About middle grey (1). */
  contrast?: number;
  saturation?: number;
  /** Factors of red, green and blue in what is dark, middling and bright (1). */
  shadows?: Vec3;
  midtones?: Vec3;
  highlights?: Vec3;
  /** Radius in pixels of a picture 1080 lines high. */
  blur?: number;
  /** 0…1. */
  sharpen?: number;
}

// ---------------------------------------------------------------------------- what a shot changes

export const SHOT_STATUSES = ['PLANNED', 'BLOCKING', 'ANIMATION', 'LIGHTING', 'EFFECTS', 'FINAL'] as const;
/** How far a shot's work is. */
export type ShotStatus = (typeof SHOT_STATUSES)[number];

/**
 * Somebody's word that a shot is as it should be (doc/approved.ts): with TIMING its length, speed and joins stay, with
 * ALL also what it shows.
 */
export interface ShotApproval {
  what: 'TIMING' | 'ALL';
  by?: string;
  /** When: ISO 8601. */
  at: string;
  note?: string;
  /** Film frames it had then. */
  frames: number;
  /** With ALL, what it showed then, part by part. */
  shown?: ShownPart[];
}

/** A part of what a shot shows: id, name, and a word for its contents (film/shown.ts). */
export type ShownPart = [id: string, name: string, contents: string];

/** What a shot does to one light: off, dimmed or brightened, coloured. */
export interface ShotLight {
  mute?: boolean;
  /** Factor of its energy. */
  gain?: number;
  color?: Vec3;
  /** Its power in watts here, before `gain`: a street lamp that is off by day burns in a night scene. */
  energy?: number;
}

/** What a scene or shot shows otherwise than the document has it; it holds for all that hangs from the object. */
export interface ShotObject {
  /** false shows what is hidden for renders: the lamps of a rig, the moon of a night. */
  hide?: boolean;
  /** Its materials here, slot by slot: the lit panes of a house by night. */
  materials?: (string | null)[];
}

/** What a scene or shot does to one material: its colour (linear), and how it glows. */
export interface ShotMaterial {
  color?: Vec3;
  glow?: number;
  glow_color?: Vec3;
}

/** An hour a scene or shot gives its set, kept to be made again when the set changes (sets/light/hours.ts). */
export interface SceneHour {
  /** Id of TIMES_OF_DAY; 'SET': the light of its set, in another season or year. */
  time: string;
  /** Another season, another year, and the layers of dressing that are there (absent: all); absent: as the set. */
  season?: string;
  age?: number;
  density?: number;
  dressing?: string[];
  /** The set it was made for. */
  set: string | null;
  /** What else was asked of it. */
  sun_azimuth?: number;
  sun_elevation?: number;
  mist?: number;
  brightness?: number;
  /** Parameters of the set's kind that differ then: calmer waves, a beam that is off. */
  params?: Record<string, unknown>;
  /** The objects made for it alone, and the overrides and fields of the world and look it wrote. */
  wrote: { lights: string[]; objects: string[]; materials: string[]; world: string[]; look: string[] };
}

/** A weather of a script scene (sets/weather.ts), and what it stands in the place of. */
export interface SceneWeather {
  kind: string;
  /** The hour it brought (TIMES_OF_DAY); null: it kept the scene's. */
  time: string | null;
  /** What was asked of the hour before (sets/light/hours.ts HourRequest); null: that of the set. */
  hour: object | null;
  /** Set when it brought clouds: the scene's own before, or none of its own. */
  sky?: { clouds?: SkyClouds | null };
}

/** A line drawn over the picture of a review note. */
export interface NoteStroke {
  /** '#rrggbb' */
  color: string;
  /** Width as a share of the picture's height. */
  width: number;
  /** x, y, x, y …: shares of the picture's width and height, from its upper left corner. */
  points: number[];
}

/** A note of a review of the shot. */
export interface ReviewNote {
  id: string;
  author: string;
  text: string;
  /** Film frame of the shot it is about (from the shot's start), null for the whole shot. */
  frame: number | null;
  /** Whoever decides is content with it. */
  resolved: boolean;
  created_at: string;
  /** What was drawn over the picture (absent: nothing). */
  drawing?: NoteStroke[];
  /** Whom it is for, in words: a name, "light" (absent: whoever takes it). */
  for?: string;
  /** What was said to it since, oldest first (absent: nothing). */
  answers?: NoteAnswer[];
  /** Who has done what it asks for, and when: it waits for a look (absent: it is to do). */
  done?: { by: string; at: string };
}

/** Something said to a note of a review. */
export interface NoteAnswer {
  author: string;
  text: string;
  created_at: string;
}

/** A line of the script heard in a shot (or the part of it heard there). */
export interface ShotLine {
  /** Its place among the lines of the shot's script scene, from 0. */
  line: number;
  speaker: string;
  text: string;
  /** Scene frames from the shot's start, how many it is heard, and how many were heard in shots before. */
  frame: number;
  length: number;
  skip: number;
}

/** A sentence of the script's action that happens in a shot. */
export interface ShotBeat {
  /** Its place among the beats of the shot's script scene, from 0, and its words. */
  beat: number;
  text: string;
  /** Scene frames from the shot's start, and how many it has. */
  frame: number;
  length: number;
}

/** What a shot is to show, as the script's coverage planned it (film/coverage.ts). */
export interface ShotPlan {
  /** ESTABLISH, MASTER, TWO_SHOT, OVER_SHOULDER, SINGLE, REACTION, INSERT, POV or ACTION ('' = not said). */
  purpose: string;
  /** Whom it shows, by the script's names, the most important first. */
  who: string[];
  /** The thing or place it shows ('' = people). */
  what: string;
  lines: ShotLine[];
  /** The action that happens in it. */
  beats?: ShotBeat[];
  /** What happens in it, in the script's words. */
  text: string;
  /** What the script writes on its picture ('SUPER: Three years later'); absent: nothing. */
  caption?: string;
  /** A mark of the camera the program gave it: while it is as it was, it may be placed anew. */
  camera?: string;
}

/**
 * What the film adds to a shot, kept by the shot's id (the shot itself stays as it is). Its set, world,
 * lights and look start from those of its script scene (FilmSceneInfo), so a change of the scene
 * reaches every shot of it that does not say otherwise (eval/shot-scene.ts).
 */
export interface ShotFilmData {
  /** Number of the script's scene it belongs to ('' = none). */
  scene: string;
  status: ShotStatus;
  /** The sets it plays in (FilmSettings.sets): the others are hidden. Null: its scene's. */
  sets: string[] | null;
  /** World settings that replace the scene's in this shot (time of day, mist, sky). */
  world: Partial<WorldSettings> | null;
  /** Lights this shot changes, by light object id. */
  lights: Record<string, ShotLight>;
  /** Objects and materials it shows otherwise, by id (absent: none). */
  objects?: Record<string, ShotObject>;
  materials?: Record<string, ShotMaterial>;
  /** What its people wear when it is not what they wear in its scene, as there (film.costume). */
  wears?: Record<string, string>;
  /** The hour it plays at when it is not that of its scene (set.time_of_day). */
  hour?: SceneHour | null;
  /** Shows the plants that stand before the faces of its people too (eval/trimmed.ts leaves them out else). */
  through_plants?: boolean;
  /** What this shot changes of the film's look. */
  look: Partial<LookSettings> | null;
  /** How it begins from the shot before it (null: a cut). */
  transition: TransitionData | null;
  /**
   * How it ends into its colour, before empty frames or the end of the film (absent: a cut). All of its frames are the
   * last of this shot. A shot that follows at once and begins with a transition goes before it.
   */
  transition_out?: TransitionData | null;
  /** Film frames with nothing in them before it: the place of a title card, or of a held breath. */
  gap: number;
  /** Scene frames per film frame: 0.5 is slow motion, twice as long in the film. */
  speed: number;
  /** Film frames it stays on its last frame at its end. */
  hold: number;
  /** An image that stands for it until it is drawn (a storyboard panel). */
  board: string | null;
  notes: ReviewNote[];
  /** What the script wants of it: whom it shows, and which lines are heard in it from which frame. */
  plan?: ShotPlan | null;
  /** Findings of film.check about it that are meant so (film/accepted.ts); absent: none. */
  accepted?: AcceptedFinding[];
  /** Who has approved it, and what of it (absent or null: nobody). */
  approved?: ShotApproval | null;
  /** The marks its camera goes through (film/camera-marks.ts); absent or null: it has one place and a move. */
  camera_marks?: CameraMarks | null;
  /** Finished pictures shown instead of drawing it (absent or null: it is drawn). */
  plate?: ShotPlate | null;
}

/** What a camera does once it is at a mark. */
export const MARK_STAYS = ['STAY', 'TURN', 'FOLLOW'] as const;
export type MarkStays = (typeof MARK_STAYS)[number];

/** The way to a mark: straight, or round whom it is on. */
export const MARK_PATHS = ['STRAIGHT', 'ARC'] as const;
export type MarkPath = (typeof MARK_PATHS)[number];

/** Where a shot's camera is for a while, in the words film.camera was given. */
export interface CameraMarkData {
  /** Scene frames from the shot's first one: when it sets off for this mark, and when it is there. */
  from: number;
  to: number;
  /** The words of a line or an action it goes by, and whether it is there, not sets off, at them. */
  on?: string;
  lands?: boolean;
  who?: string;
  framing?: DeskFraming;
  distance?: number;
  side_deg?: number;
  height?: number;
  spot?: string;
  at?: Vec3;
  look?: string | Vec3;
  x?: number;
  y?: number;
  lens_mm?: number;
  focus?: string | Vec3 | number;
  path?: MarkPath;
  then?: MarkStays;
  /** Whom or what it looks at, by object, and where that was when the marks were laid. */
  saw?: { object: string; at: Vec3 };
}

/** The marks of a shot's camera. */
export interface CameraMarks {
  marks: CameraMarkData[];
  /** How much the whole shot breathes (1: the usual); absent: not at all. */
  handheld?: number;
  /** What it goes along with, by object; null: nothing, though it may stand on something; absent: as it finds. */
  aboard?: string | null;
  /** How long the shot was when they were laid (scene frames). */
  length: number;
  /** How the camera stood and moved then (film/camera-mark.ts): while it does, nobody has touched it. */
  made: string;
}

/** A finding of film.check that is as somebody wants it, until it says something else (film/accepted.ts). */
export interface AcceptedFinding {
  code: string;
  /** What it said when it was accepted. */
  says: string;
  why: string;
  by?: string;
  /** The strip it is about. */
  strip?: string;
}

// ---------------------------------------------------------------------------- the film

/** A voice of the built-in speech synthesis (audio/voice). */
export interface VoiceSettings {
  /** SPEECH says the words; BABBLE speaks a made-up tongue with their rhythm. */
  style: 'SPEECH' | 'BABBLE';
  /** Hertz of the speaking pitch. */
  pitch: number;
  /** 1 = an adult's vocal tract; smaller is a child's or a small creature's. */
  size: number;
  /** Words per minute. */
  rate: number;
  /** 0 clear … 1 breathy, and 0 even … 1 lively pitch. */
  breath: number;
  expression: number;
  /** 0 smooth (absent) … 1 hoarse: an old or worn voice. */
  rough?: number;
}

/** A character of the script: who plays it and how it sounds. */
export interface FilmRole {
  /** The name as the script's cues have it (upper case). */
  name: string;
  /** The actor object (null: not cast yet). */
  actor: string | null;
  voice: VoiceSettings;
  /** Colour of its lines and cards in the editor. */
  color: string;
  notes: string;
}

/** What the film knows of a script scene beyond its text, by scene number: its shots start from it. */
export interface FilmSceneInfo {
  /** The set it plays in (a collection of FilmSettings.sets; null: every set is seen). */
  set: string | null;
  /** How its shots were planned (film.shots_from_script); absent: CLASSIC at a pace of 1, or not at all. */
  covered?: { style: string; pace: number };
  /** The heading its shots were made for, while the script has another one (film.conform tells it). */
  made_for?: string;
  mood: string;
  /** Its colours, '#rrggbb' (the film's colour script). */
  palette: string[];
  /** Its light: what it changes of the world, of the lamps (by object id) and of the film's look. */
  world: Partial<WorldSettings> | null;
  lights: Record<string, ShotLight>;
  /** Objects and materials it shows otherwise, by id (absent: none). */
  objects?: Record<string, ShotObject>;
  materials?: Record<string, ShotMaterial>;
  /**
   * What its people wear when it is not their usual clothes: names of outfits (character/wardrobe.ts) by the ids
   * of the characters, 'usual' for the clothes they always wear (film.costume).
   */
  wears?: Record<string, string>;
  look: Partial<LookSettings> | null;
  /** The hour it plays at when it is not that of its set (set.time_of_day); absent: the set's own. */
  hour?: SceneHour | null;
  /** The weather set.weather gave it, and the hour and the clouds it had before; absent: none. */
  weather?: SceneWeather;
  notes: string;
  /** Who stands where when it begins (film.stage); absent: nobody was given a place. */
  staging?: SceneStaging;
  /** What its people do by the script (film.perform); absent: nobody was told to act. */
  acting?: SceneActing;
  /** How its people were told to play it (film.perform {direct}); absent: nobody was told anything. */
  directions?: SceneDirection[];
  /** The version of its acting that counts, from 1 (film.take_use); absent: the first. */
  take?: number;
  /** What its light was laid for (light_rig.auto, sets/light/lit.ts); absent: it was not laid by itself. */
  lit?: string;
  /** The exposure light_rig.auto gave its look; another value there is somebody's own, and stays. */
  lit_exposure?: number;
  /** The room its lines and effects sound in (absent: none). */
  room?: SoundRoom;
}

/** A stroke of the hands or the head (clips/speech), or a clip of the library, somebody is to do. */
export interface DirectedStroke {
  stroke: string;
  /** The word of the line it falls on; absent: the one that weighs most. */
  word?: string;
  hand?: 'left' | 'right';
}

/** What somebody of a script scene was told: about a line, a sentence of the action, a time, or all of the scene. */
export interface SceneDirection {
  id: string;
  /** A name of the cast; absent: whoever says the line or does the action, and everybody for a time or the scene. */
  who?: string;
  /** The place of the line, or of the sentence of the action, among the scene's from 0, and its words to find it by. */
  line?: { index: number; text: string };
  beat?: { index: number; text: string };
  /** Seconds after the beginning of the scene. */
  from?: number;
  to?: number;
  /** How much of everything: 0 next to nothing, 1 as the line has it, 2 twice as much. */
  energy?: number;
  hands?: 'still' | DirectedStroke[];
  /** Seconds of silence before the line, and the film frames that were put in for it. */
  pause_before?: number;
  paused?: number;
  /** How fast hands and head go (1: as the line has it). */
  tempo?: number;
  /** Somebody's name, 'away', 'down', or a thing of the set in words. */
  look?: string;
  /** How they hold themselves, in words. */
  posture?: string;
  /** An expression of the face. */
  face?: string;
  /** Another version of this line alone. */
  take?: number;
  /** The direction as it was given in words. */
  note?: string;
}

/** Where somebody of a script scene is when it begins. */
export interface ScenePlace {
  /** A name of the cast, and the object that plays it. */
  who: string;
  actor: string;
  /** Where the feet are (scene coordinates, m), and the way they face (radians about Z; 0: towards −Y). */
  at: [number, number, number];
  yaw: number;
  /** On a seat, whose top is `at`: the height of the floor before it. Null: on their feet. */
  floor: number | null;
  /** The mark of the set they are at or near, '' for none. */
  mark: string;
  pose: string;
  /** Seconds after the scene's beginning at which they come in; they are away until then. */
  from: number;
  /** The shot they come in with: `from` follows its first frame (absent: no shot). */
  shot?: string;
}

/** The places of a script scene, and the scene frames their keys are at. */
export interface SceneStaging {
  /** The set the places were found in. */
  set: string | null;
  places: ScenePlace[];
  /** Objects of the cast that are put away in this scene, and those that come back in it without a place. */
  away: string[];
  back: string[];
  /** The frame the places are keyed at as a cut (null: the scene has no shots yet), and the scene's first one. */
  frame: number | null;
  start: number | null;
}

/** What was written into a script scene by film.perform. */
export interface SceneActing {
  /** A mark of what it was made from: the scene's words, the frames of its shots and its places. */
  made_from: string;
  /**
   * The people who act and the things they take: whose part it is by the script's names, the object, and a mark
   * of its keys in the scene (another one now: they were changed by hand).
   */
  parts: { who: string; object: string; mark: string }[];
  /** What was touched, stepped on or let go when, for its sound (absent: not known). */
  touches?: SceneTouch[];
  /** What did not come out as the script has it (absent: nothing, or not known). */
  faults?: ActingFault[];
}

/** Something of a scene's acting that did not come out as the script has it. */
export interface ActingFault {
  /** The scene frame, and the words of the script it comes from ('' for none). */
  frame: number;
  text: string;
  /** Whose it is by the script's names; '' for what nobody does at all. */
  who: string;
  why: string;
}

/** A moment of the acting that is heard: a hit of a clip, or a thing taken or let go. */
export interface SceneTouch {
  who: string;
  /** Who does it, as an object. */
  object: string;
  frame: number;
  /** What a hit of the clip is called ('tap', 'rattle', 'knee'), or 'take' and 'let go'. */
  what: string;
  /** The clip, '' for none; the thing taken or let go. */
  clip: string;
  thing?: string;
  /** The words of the script it comes from. */
  text: string;
}

/** A strip `sound.design` made, and how it was then: one that is no longer so was changed by hand. */
export interface DesignedStrip {
  strip: string;
  /** What it is for: making the same again replaces it. */
  key: string;
  mark: string;
}

/** What somebody chose for the sound of a scene's place, in place of what the film tells of it. */
export interface PlaceSoundChoice {
  /** Words for the place ('forest', 'kitchen'). */
  place?: string;
  inside?: boolean;
  night?: boolean;
  /** 0…1 each. */
  rain?: number;
  wind?: number;
  snow?: number;
  thunder?: boolean;
  /** dB added to it. */
  level?: number;
  /** Seconds its sound begins before its picture, and goes on after it. */
  lead?: number;
  lag?: number;
  /** Whether single sounds come now and then. */
  spots?: boolean;
}

/** What somebody chose for how people are heard to move; where several fit, the last one counts. */
export interface PeopleSoundChoice {
  /** The object of an actor, a script scene and a shot (id); null: all. */
  who: string | null;
  scene: string | null;
  shot: string | null;
  /** Surface and shoes of sfx.steps_in_time. */
  surface?: string;
  shoes?: string;
  /** dB added to steps and clothes. */
  level?: number;
}

/** What `sound.design` has made in the film, and what was chosen for it. */
export interface SoundDesign {
  strips: DesignedStrip[];
  /** The rooms it gave to scenes, by their number. */
  rooms: Record<string, SoundRoom>;
  /** Choices for all scenes ('*') and for single ones, by their number. */
  places?: Record<string, PlaceSoundChoice>;
  people?: PeopleSoundChoice[];
  /** dB added to its parts. */
  levels?: Record<string, number>;
}

/** Levels of the mix. */
export interface FilmMix {
  /** Loudness of the finished film (LUFS, integrated) and its highest true peak (dBTP). */
  loudness: number;
  peak: number;
  /** Level of each bus (dB). */
  gain_db: Record<SoundBus, number>;
  mute: SoundBus[];
  /** How much music and ambience go down under dialogue (dB ≥ 0). */
  duck_db: number;
}

/** The film's settings: one record per project. */
/**
 * A model of the film's own in the place of one of the catalogue (sets/swap.ts): for a `model` (with these `params`), or
 * for the piece of a set that has this `key`.
 */
export interface SetSwap {
  model?: string;
  params?: Record<string, unknown>;
  key?: string;
  /** Id of the object that holds the model (sets/own.ts); null: the catalogue's all the same. */
  own: string | null;
  /** As high or as wide as what stood there, as high and as wide (BOX), or as it is. */
  fit: 'HEIGHT' | 'WIDTH' | 'BOX' | 'AS_IS';
  /** Larger or smaller than that; absent: 1. */
  size?: number;
  /** Which side of it stays where it was; absent: its middle, or the back of what stands at a wall. */
  place?: 'MIDDLE' | 'BACK' | 'FRONT';
  turn_deg?: number;
  /** false: the light of what stood there goes with it. */
  light?: boolean;
}

export interface FilmSettings {
  title: string;
  logline: string;
  author: string;
  look: LookSettings;
  /** Collections that are sets: a shot shows only those it names (ShotFilmData.sets). */
  sets: string[];
  /** Width / height of the picture inside the frame, the rest black (null: the whole frame). */
  aspect: number | null;
  /**
   * Film frames over which the picture comes from `fade_color` at the first shot and goes to it at the
   * last one, evenly (FADE) or in a circle that opens and closes (IRIS). Strips have their own fades.
   */
  fade_in: number;
  fade_out: number;
  fade_color: Vec3;
  fade_shape: 'FADE' | 'IRIS';
  /** Film frames after the last shot with nothing but strips: the end credits. */
  tail: number;
  /** Whether subtitle strips are drawn into the picture (they are always written as files). */
  burn_subtitles: boolean;
  mix: FilmMix;
  cast: FilmRole[];
  scenes: Record<string, FilmSceneInfo>;
  /** Models of its own that take the place of others in every set; absent: none. */
  set_swaps?: SetSwap[];
  /** What the film's sound was given by itself (absent: nothing). */
  sound_design?: SoundDesign;
  /** Findings of film.check that belong to no shot and are meant so (film/accepted.ts); absent: none. */
  accepted?: AcceptedFinding[];
}
