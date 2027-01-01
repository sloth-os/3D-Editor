import type {
  ActionData,
  FilmMix,
  FilmRole,
  FilmSceneInfo,
  FilmSettings,
  FontData,
  LookSettings,
  MarkerData,
  NlaStripData,
  NlaTrackData,
  ShotFilmData,
  SoundData,
  StripData,
  StripType,
  TitleStyle,
  TransitionData,
  VoiceSettings,
} from './film-types';

/*
 * Defaults of the film's datablocks (doc/film-types.ts). Reading a stored record fills in what it
 * lacks from these, so a field added here later reads as its default in the projects stored before.
 */

/** The neutral look: every field leaves the picture as it is. */
export function defaultLook(): LookSettings {
  return {
    preset: '',
    exposure: 0,
    temperature: 0,
    tint: 0,
    sky_shade: 1,
    contact_shade: 0.3,
    bloom: 0,
    bloom_threshold: 1,
    bloom_radius: 0.08,
    halation: 0,
    diffusion: 0,
    vignette: 0,
    vignette_softness: 0.5,
    aberration: 0,
    distortion: 0,
    contrast: 1,
    saturation: 1,
    vibrance: 0,
    lift: [0, 0, 0],
    gamma: [1, 1, 1],
    gain: [1, 1, 1],
    shadow_color: [0.1, 0.25, 0.35],
    shadow_amount: 0,
    highlight_color: [1, 0.85, 0.6],
    highlight_amount: 0,
    fade: 0,
    lut: null,
    lut_amount: 1,
    sharpen: 0,
    grain: 0,
    grain_size: 1.5,
    toon: 0,
    toon_softness: 0.1,
    outline: 0,
    outline_color: [0.02, 0.02, 0.03],
    outline_inner: 0.5,
    shafts: 0,
  };
}

export function defaultMix(): FilmMix {
  return {
    loudness: -16,
    peak: -1,
    gain_db: { DIALOGUE: 0, MUSIC: 0, EFFECTS: 0, AMBIENCE: 0 },
    mute: [],
    duck_db: 8,
  };
}

export function defaultFilmSettings(): FilmSettings {
  return {
    title: '',
    logline: '',
    author: '',
    look: defaultLook(),
    sets: [],
    aspect: null,
    fade_in: 0,
    fade_out: 0,
    fade_color: [0, 0, 0],
    fade_shape: 'FADE',
    tail: 0,
    burn_subtitles: true,
    mix: defaultMix(),
    cast: [],
    scenes: {},
  };
}

export function defaultVoice(): VoiceSettings {
  return { style: 'SPEECH', pitch: 150, size: 1, rate: 160, breath: 0.15, expression: 0.5 };
}

export function defaultRole(name: string): FilmRole {
  return { name, actor: null, voice: defaultVoice(), color: '#7a9cc6', notes: '' };
}

export function defaultSceneInfo(): FilmSceneInfo {
  return { set: null, mood: '', palette: [], world: null, lights: {}, look: null, notes: '' };
}

export function defaultShotFilm(): ShotFilmData {
  return {
    scene: '',
    status: 'PLANNED',
    sets: null,
    world: null,
    lights: {},
    look: null,
    transition: null,
    gap: 0,
    speed: 1,
    hold: 0,
    board: null,
    notes: [],
    plan: null,
  };
}

export function defaultTransition(type: TransitionData['type'] = 'DISSOLVE'): TransitionData {
  return { type, length: 24, color: [0, 0, 0], angle: 0, softness: 0.1 };
}

export function defaultSound(id: string, name: string): SoundData {
  return {
    id,
    name,
    source: 'FILE',
    mime: '',
    recipe: null,
    duration: 0,
    sample_rate: 48000,
    channels: 1,
    speech: null,
    credit: '',
  };
}

export function defaultFont(id: string, name: string): FontData {
  return { id, name, family: '', style: 'Regular', mime: '', credit: '' };
}

export function defaultTitleStyle(type: StripType = 'TITLE'): TitleStyle {
  const subtitle = type === 'SUBTITLE';
  return {
    font: null,
    size: subtitle ? 0.045 : 0.1,
    color: [1, 1, 1, 1],
    align: 'CENTER',
    x: 0.5,
    y: subtitle ? 0.9 : 0.5,
    tracking: 0,
    leading: 1.2,
    outline: subtitle ? 0.08 : 0,
    outline_color: [0, 0, 0, 1],
    shadow: subtitle ? 0 : 0.04,
    background: [0, 0, 0, 0],
    animation: subtitle ? 'NONE' : 'FADE',
  };
}

export function defaultStrip(type: StripType, id: string, name: string): StripData {
  return {
    id,
    name,
    type,
    channel: 1,
    shot: null,
    frame_start: 0,
    frame_length: type === 'SOUND' ? 0 : 48,
    mute: false,
    lock: false,
    fade_in: 0,
    fade_out: 0,
    sound: null,
    bus: 'EFFECTS',
    gain_db: 0,
    pan: 0,
    offset: 0,
    speed: 1,
    loop: false,
    envelope: [],
    opacity: 1,
    blend: 'OVER',
    text: '',
    speaker: '',
    style: defaultTitleStyle(type),
    image: null,
    fit: 'CONTAIN',
    scale: 1,
    shift: [0, 0],
    color: [0, 0, 0, 1],
    look: null,
  };
}

export function defaultMarker(id: string, name: string, frame = 0): MarkerData {
  return { id, name, space: 'SCENE', frame, color: '#e8b04a' };
}

export function defaultAction(id: string, name: string): ActionData {
  return {
    id,
    name,
    channels: [],
    frame_start: 1,
    frame_end: 24,
    use_cyclic: false,
    rig: '',
    tags: [],
    description: '',
  };
}

export function defaultNlaStrip(id: string, name: string, action: string): NlaStripData {
  return {
    id,
    name,
    action,
    frame_start: 1,
    frame_end: 24,
    action_frame_start: 1,
    action_frame_end: 24,
    scale: 1,
    repeat: 1,
    use_reverse: false,
    blend_type: 'REPLACE',
    influence: 1,
    blend_in: 0,
    blend_out: 0,
    extrapolation: 'HOLD',
    mute: false,
  };
}

export function defaultNlaTrack(id: string, name: string): NlaTrackData {
  return { id, name, mute: false, solo: false, strips: [] };
}
