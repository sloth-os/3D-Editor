import type { ObjectData } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import type { TOOL_WORKSPACES } from './tool-workspaces';
import type { OperatorGroup, OperatorRow } from './OperatorPanel';

/*
 * The film's operators by the step they belong to: what the Tools panel of each workspace offers
 * (docs/film-interface.md, "Tools"). Rows show what one sets by hand most; everything else is behind
 * "All settings…". A row whose operator the editor does not have is left out.
 */

/** The selected object, or the character, set or effect it belongs to. */
function chosen(
  s: ProjectSession,
  ids: readonly string[],
  fits: (o: ObjectData) => boolean,
): string | undefined {
  for (const id of ids) {
    let o: ObjectData | null = s.doc.getObject(id);
    for (let i = 0; o && i < 32; i++) {
      if (fits(o)) return o.id;
      o = o.parent ? s.doc.getObject(o.parent) : null;
    }
  }
  return undefined;
}

type Start = NonNullable<OperatorRow['start']>;

const isActorRoot = (o: ObjectData) => o.type === 'ARMATURE';
/** Fills a parameter with the character that is selected. */
const who =
  (key: string): Start =>
  (s, ids) => {
    const id = chosen(s, ids, isActorRoot);
    return id ? { [key]: id } : {};
  };
const thing =
  (key: string, several = false): Start =>
  (_, ids): Record<string, unknown> =>
    ids.length ? { [key]: several ? [...ids] : ids[0] } : {};

const SHOT_LOOK = { target: 'For', id: 'Shot or scene' };
const WHEN = { frame: 'At frame', from: 'From frame', to: 'To frame' };

const SCRIPT: OperatorGroup = {
  title: 'Script to shots',
  rows: [
    {
      id: 'film.script_breakdown',
      title: 'Read the script',
      hint: 'Finds scenes, people, lines and actions, and makes the cast.',
      only: ['scene', 'apply'],
      labels: { apply: 'Make the cast' },
      preset: {},
      start: () => ({ apply: true }),
      verb: 'Read',
    },
    {
      id: 'film.role',
      title: 'Who plays whom',
      only: ['name', 'actor', 'voice', 'color', 'notes'],
      labels: { name: 'Role', actor: 'Played by' },
      verb: 'Cast',
    },
    {
      id: 'film.scene',
      title: 'A scene’s set and mood',
      only: ['number', 'set', 'mood', 'palette', 'notes'],
      labels: { number: 'Scene' },
      verb: 'Set',
    },
    {
      id: 'film.costume',
      title: 'What they wear',
      hint: 'In a scene or in single shots: an outfit by its name, or words one is made from.',
      only: ['scene', 'shots', 'who', 'wears'],
      labels: { shots: 'Or only these shots' },
      verb: 'Put on',
    },
    {
      id: 'film.shots_from_script',
      title: 'Shots from the script',
      hint: 'Cuts each scene into shots with cameras that see who speaks and acts.',
      only: ['scene', 'style', 'pace', 'cameras', 'replace', 'captions'],
      labels: { scene: 'Scenes' },
      verb: 'Make shots',
    },
    {
      id: 'film.conform',
      title: 'Shots to the new script',
      hint: 'A rewritten scene keeps its shots: new lines get pictures, other words their time.',
      only: ['scene', 'style', 'pace', 'finish', 'remove'],
      labels: { scene: 'Scenes', finish: 'Then speak and act it', remove: 'Take out empty shots' },
      preset: { apply: true },
      verb: 'Fit them',
    },
    {
      id: 'film.stage',
      title: 'Who stands where',
      only: ['scene', 'mark', 'distance', 'keep', 'places'],
      labels: { mark: 'Gather at' },
      verb: 'Place them',
    },
    {
      id: 'film.perform',
      title: 'Act it out',
      hint: 'The people walk, look, speak and handle things as the script says.',
      only: ['scene', 'who', 'replace', 'cameras'],
      labels: { scene: 'Scenes' },
      verb: 'Act',
    },
    {
      id: 'film.take_use',
      title: 'Another take',
      hint: 'The same scene, or one line of it, acted smaller or bigger, with other hands.',
      only: ['scene', 'line', 'take'],
      verb: 'Use',
    },
  ],
};

const SPEECH: OperatorGroup = {
  title: 'Voices',
  rows: [
    {
      id: 'sound.speak_script',
      title: 'Speak the script',
      hint: 'Each line in the voice of its role, at its place in the film.',
      only: ['scene', 'role', 'again', 'emotions', 'gap'],
      verb: 'Speak',
    },
    {
      id: 'sound.speak',
      title: 'Speak a line',
      only: ['text', 'role', 'emotion', 'strength', 'delivery', 'shot', 'frame'],
      labels: WHEN,
      verb: 'Speak',
    },
    { id: 'sound.align', title: 'Fit words to a recording', only: ['sound', 'text', 'speaker'], verb: 'Fit' },
    {
      id: 'character.lipsync',
      title: 'Lips to the words',
      only: ['character', 'sound', 'strip', 'text', 'frame', 'brows'],
      start: who('character'),
      labels: WHEN,
      verb: 'Move the lips',
    },
  ],
};

const CHECKS: OperatorGroup = {
  title: 'Look it over',
  open: false,
  rows: [
    { id: 'film.check', title: 'Check the film', only: ['scene', 'shots', 'min_severity'], verb: 'Check' },
    { id: 'film.describe', title: 'What the film holds', only: ['scene', 'detail'], verb: 'Tell' },
    { id: 'look.exposure_check', title: 'Too dark, too bright', only: ['shots', 'frame'], verb: 'Measure' },
  ],
};

const SETS: OperatorGroup = {
  title: 'Sets',
  rows: [
    {
      id: 'set.create',
      title: 'Build a set',
      hint: 'Another seed is another place of the same sort.',
      only: [
        'kind',
        'variant',
        'seed',
        'scene',
        'light',
        'season',
        'size',
        'density',
        'age',
        'mist',
        'palette',
        'leaves',
        'params',
      ],
      labels: { scene: 'For scene', params: 'Of this kind' },
      units: { size: ' m' },
      verb: 'Build',
    },
    {
      id: 'set.update',
      title: 'Change a set',
      only: ['set', 'variant', 'seed', 'season', 'density', 'age', 'mist', 'palette', 'leaves', 'wind'],
      verb: 'Change',
    },
    {
      id: 'set.prop',
      title: 'Place a prop',
      only: ['model', 'location', 'rotation_z', 'scale', 'set', 'spot', 'palette', 'leaves', 'params'],
      labels: { rotation_z: 'Turn', spot: 'At the mark', params: 'Of this prop' },
      angleKeys: ['rotation_z'],
      start: (s) => ({ location: s.state.cursorLocation.map((x) => Math.round(x * 100) / 100) }),
      verb: 'Place',
    },
    {
      id: 'set.dress',
      title: 'Strew things about',
      only: [
        'set',
        'theme',
        'words',
        'things',
        'model',
        'order',
        'where',
        'at',
        'radius',
        'spacing',
        'density',
        'clear',
        'seed',
        'scene',
      ],
      units: { radius: ' m', spacing: ' m' },
      verb: 'Strew',
    },
    {
      id: 'set.strew',
      title: 'Strew things at places',
      only: ['set', 'kind', 'things', 'points', 'stand', 'size', 'turn_deg', 'layer', 'erase', 'radius'],
      labels: { points: 'Places', turn_deg: 'Turned from, to', erase: 'Take away', radius: 'About them' },
      units: { radius: ' m' },
      verb: 'Strew',
    },
    {
      id: 'set.swap',
      title: 'Your own model in place of another',
      only: ['what', 'by', 'set', 'film', 'fit', 'size', 'front', 'keep_light', 'remove', 'renew'],
      labels: { what: 'In the place of', by: 'Your model', film: 'In every set', renew: 'Take them again' },
      verb: 'Put it there',
    },
    {
      id: 'set.ground',
      title: 'Shape the ground',
      only: ['set', 'kind', 'points', 'spot', 'width', 'height'],
      units: { width: ' m', height: ' m' },
      verb: 'Shape',
    },
  ],
};

const PEOPLE: OperatorGroup = {
  title: 'Characters',
  rows: [
    {
      id: 'character.create',
      title: 'Create a character',
      only: [
        'preset',
        'name',
        'kind',
        'height',
        'skin',
        'hair',
        'clothes',
        'build',
        'face',
        'eyes',
        'seed',
        'location',
      ],
      units: { height: ' m' },
      verb: 'Create',
    },
    {
      id: 'character.update',
      title: 'Change a character',
      only: ['character', 'kind', 'height', 'skin', 'hair', 'clothes', 'build', 'face', 'eyes', 'seed'],
      units: { height: ' m' },
      start: who('character'),
      verb: 'Change',
    },
    {
      id: 'character.outfit',
      title: 'Another outfit',
      hint: 'Beside the usual clothes: scenes and shots say where it is worn.',
      only: ['character', 'name', 'words', 'over', 'clothes', 'hair', 'show'],
      labels: { words: 'In words', show: 'Put it on here' },
      start: who('character'),
      verb: 'Make',
    },
    {
      id: 'character.dress',
      title: 'Mannequin to character',
      only: ['actor', 'preset', 'kind', 'skin', 'hair', 'clothes'],
      start: who('actor'),
      verb: 'Dress',
    },
  ],
};

const FACES: OperatorGroup = {
  title: 'Faces and hands',
  rows: [
    {
      id: 'character.expression',
      title: 'Expression',
      only: ['character', 'expression', 'amount', 'frame', 'in', 'hold', 'out'],
      labels: { frame: 'At frame', in: 'Comes over', hold: 'Stays', out: 'Goes over' },
      start: who('character'),
      verb: 'Set',
    },
    {
      id: 'character.look_at',
      title: 'Look at',
      only: ['character', 'target', 'point', 'camera', 'from', 'to', 'head'],
      labels: WHEN,
      start: who('character'),
      verb: 'Look',
    },
    {
      id: 'character.blink',
      title: 'Blink',
      only: ['character', 'frame', 'slow', 'side'],
      labels: WHEN,
      start: who('character'),
      verb: 'Blink',
    },
    {
      id: 'character.tears',
      title: 'Tears',
      hint: 'Drops that run down the cheeks; 0 takes them away.',
      only: ['character', 'amount', 'side', 'from', 'to', 'seed'],
      labels: WHEN,
      start: who('character'),
      verb: 'Weep',
    },
    {
      id: 'character.idle',
      title: 'Keep alive',
      hint: 'Breath, blinks and small looks while nothing else happens.',
      only: ['character', 'from', 'to', 'blinks', 'darts', 'breath', 'sway', 'seed'],
      labels: WHEN,
      start: who('character'),
      verb: 'Keep alive',
    },
    {
      id: 'character.hands',
      title: 'Hands',
      only: ['character', 'shape', 'side', 'amount', 'frame'],
      labels: WHEN,
      start: who('character'),
      verb: 'Shape',
    },
    {
      id: 'character.face_clear',
      title: 'Clear the face',
      only: ['character', 'from', 'to', 'kinds'],
      labels: WHEN,
      start: who('character'),
      verb: 'Clear',
    },
  ],
};

const ACTING: OperatorGroup = {
  title: 'Acting',
  rows: [
    {
      id: 'action.apply',
      title: 'Act a clip',
      only: ['actor', 'clip', 'frame', 'speed', 'repeat', 'hold', 'layer', 'mirror', 'strength', 'as'],
      labels: { frame: 'At frame', as: 'Written as' },
      start: who('actor'),
      verb: 'Act',
    },
    {
      id: 'anim.drive',
      title: 'Walk a way',
      only: ['actor', 'path', 'gait', 'from'],
      labels: { path: 'Points of the way', from: 'From frame' },
      start: who('actor'),
      verb: 'Walk',
    },
    {
      id: 'anim.jump',
      title: 'Jump',
      only: ['actor', 'to', 'height', 'frame'],
      labels: { to: 'Lands at', frame: 'At frame' },
      start: who('actor'),
      verb: 'Jump',
    },
    {
      id: 'anim.motion',
      title: 'Bounce, float, shake',
      only: ['object', 'preset', 'frame', 'length', 'amount', 'times'],
      labels: { frame: 'At frame' },
      start: thing('object'),
      verb: 'Move',
    },
    {
      id: 'anim.ground',
      title: 'Feet on the ground',
      only: ['actor', 'from', 'to'],
      labels: WHEN,
      start: who('actor'),
      verb: 'Plant them',
    },
  ],
};

const EFFECTS: OperatorGroup = {
  title: 'Effects',
  rows: [
    {
      id: 'fx.add',
      title: 'Add an effect',
      only: [
        'preset',
        'location',
        'object',
        'scale',
        'intensity',
        'frame',
        'length',
        'color',
        'area',
        'seed',
      ],
      labels: { object: 'Goes with', frame: 'From frame', length: 'Frames' },
      start: (s) => ({ location: s.state.cursorLocation.map((x) => Math.round(x * 100) / 100) }),
      verb: 'Add',
    },
    {
      id: 'fx.update',
      title: 'Change an effect',
      only: ['effect', 'preset', 'scale', 'intensity', 'frame', 'length', 'color', 'seed'],
      start: thing('effect'),
      verb: 'Change',
    },
    { id: 'fx.remove', title: 'Remove effects', start: thing('effects', true), verb: 'Remove' },
    {
      id: 'fx.wind',
      title: 'Wind',
      only: ['heading', 'speed', 'gusts', 'gust_size', 'sets', 'frame', 'over', 'remove'],
      verb: 'Blow',
    },
    {
      id: 'fx.pane_drops',
      title: 'Drops on panes',
      labels: { on: 'Only on', scene: 'In scene', from: 'First drop' },
      verb: 'Rain',
    },
    {
      id: 'fx.footprints',
      title: 'Footprints',
      labels: { scene: 'In scene', who: 'Of', on: 'In', fades: 'Gone after' },
      verb: 'Press',
    },
  ],
};

const SOFT: OperatorGroup = {
  title: 'Cloth, water, ropes',
  rows: [
    {
      id: 'fx.cloth_add',
      title: 'Cloth',
      only: ['preset', 'location', 'size', 'on', 'wearer', 'color', 'fabric', 'wind'],
      labels: { on: 'Laid over', wearer: 'Worn by' },
      verb: 'Hang',
    },
    {
      id: 'fx.ocean_add',
      title: 'Moving water',
      only: ['kind', 'set', 'level', 'height', 'length', 'heading', 'foam', 'deep', 'shallow', 'floats'],
      verb: 'Fill',
    },
    {
      id: 'fx.float',
      title: 'Float on it',
      only: ['objects', 'water', 'tilt', 'drift', 'wake', 'remove'],
      start: thing('objects', true),
      verb: 'Float',
    },
    {
      id: 'fx.rope_add',
      title: 'Rope',
      only: ['kind', 'from', 'to', 'length', 'thickness', 'load', 'color'],
      verb: 'Tie',
    },
    {
      id: 'fx.soft_add',
      title: 'Make it soft',
      only: ['object', 'kind', 'wobble', 'squash', 'held'],
      start: thing('object'),
      verb: 'Soften',
    },
    {
      id: 'fx.swarm',
      title: 'Swarm of lights',
      only: ['swarm', 'path', 'count', 'color', 'size', 'width', 'wander', 'lamps'],
      verb: 'Release',
    },
  ],
};

const LIGHT: OperatorGroup = {
  title: 'Light and sky',
  rows: [
    {
      id: 'light_rig.auto',
      title: 'Light the scenes',
      hint: 'Reads the hour, the set and where people stand, and places the lamps.',
      only: ['scene', 'brightness', 'contrast', 'hours', 'replace'],
      labels: { scene: 'Scenes', hours: 'By the hour' },
      verb: 'Light',
    },
    {
      id: 'light_rig.add',
      title: 'A light rig',
      only: ['rig', 'subject', 'shot', 'scene', 'side', 'intensity', 'warmth', 'distance', 'follow'],
      start: thing('subject'),
      verb: 'Set up',
    },
    {
      id: 'set.time_of_day',
      title: 'Time of day',
      only: ['time', 'season', 'age', 'target', 'id', 'sun_azimuth', 'sun_elevation', 'mist', 'brightness'],
      labels: { ...SHOT_LOOK, sun_azimuth: 'Sun from', sun_elevation: 'Sun height' },
      verb: 'Set',
    },
    {
      id: 'set.weather',
      title: 'Weather of a scene',
      hint: 'Rain or snow with all that goes with it: wet streets, puddles, light and clouds.',
      only: ['kind', 'scene', 'amount', 'from', 'to', 'light', 'effect'],
      labels: { kind: 'Weather', scene: 'Scenes', light: 'Light and clouds', effect: 'Seen falling' },
      verb: 'Set',
    },
    {
      id: 'set.sky',
      title: 'Hour and weather of a set',
      only: ['set', 'light', 'sun_azimuth', 'sun_elevation', 'mist', 'clouds', 'stars', 'moon', 'aurora'],
      labels: { light: 'Hour', sun_azimuth: 'Sun from', sun_elevation: 'Sun height' },
      verb: 'Set',
    },
    {
      id: 'light.properties_set',
      title: 'The selected lights',
      only: ['energy', 'color', 'shadow_soft_size', 'size', 'spot_size', 'spot_blend', 'use_shadow'],
      labels: { shadow_soft_size: 'Softness', energy: 'Strength', spot_size: 'Cone' },
      verb: 'Set',
    },
    {
      id: 'film.scene',
      key: 'scene-light',
      title: 'Lights of a scene',
      only: ['number', 'world', 'lights', 'look', 'clear'],
      labels: { number: 'Scene' },
      verb: 'Set',
    },
    {
      id: 'film.shot',
      key: 'shot-light',
      title: 'Lights of a shot',
      only: ['shot', 'world', 'lights', 'look', 'clear'],
      verb: 'Set',
    },
  ],
};

const LOOK: OperatorGroup = {
  title: 'Look',
  rows: [
    {
      id: 'look.apply_preset',
      title: 'Looks',
      only: ['preset', 'target', 'id', 'amount'],
      labels: SHOT_LOOK,
      verb: 'Apply',
    },
    {
      id: 'look.set',
      title: 'Grade',
      only: [
        'target',
        'id',
        'exposure',
        'temperature',
        'tint',
        'contrast',
        'saturation',
        'lift',
        'gamma',
        'gain',
        'bloom',
        'vignette',
        'grain',
      ],
      labels: SHOT_LOOK,
      verb: 'Set',
    },
    {
      id: 'look.match',
      title: 'Match two shots',
      only: ['shot', 'reference_shot', 'amount', 'parts'],
      labels: { reference_shot: 'To look like' },
      verb: 'Match',
    },
    { id: 'look.exposure_check', title: 'Too dark, too bright', only: ['shots', 'frame'], verb: 'Measure' },
  ],
};

const TEXTURES: OperatorGroup = {
  title: 'Textures',
  open: false,
  rows: [
    {
      id: 'texture.assign',
      title: 'Picture on a material',
      only: ['image', 'object', 'material', 'channel', 'projection', 'scale', 'strength', 'blend'],
      start: thing('object'),
      verb: 'Put on',
    },
    {
      id: 'texture.remove',
      title: 'Take it off',
      only: ['object', 'material', 'channel'],
      start: thing('object'),
      verb: 'Take off',
    },
  ],
};

const TITLES: OperatorGroup = {
  title: 'Titles',
  rows: [
    {
      id: 'film.title',
      title: 'A title',
      only: ['preset', 'text', 'second', 'shot', 'frame', 'length', 'card'],
      labels: { second: 'Second line', length: 'Frames' },
      verb: 'Add',
    },
    {
      id: 'film.subtitles',
      title: 'Subtitles',
      only: ['from', 'scene', 'names', 'max_chars', 'max_lines', 'replace'],
      verb: 'Write',
    },
    {
      id: 'film.credits',
      title: 'End credits',
      only: ['style', 'title', 'length', 'auto', 'sections'],
      verb: 'Roll',
    },
    {
      id: 'film.transition',
      title: 'Between two shots',
      only: ['shot', 'type', 'length', 'color', 'softness'],
      labels: { shot: 'Into shot', length: 'Frames' },
      verb: 'Set',
    },
  ],
};

const SOUND: OperatorGroup = {
  title: 'Sound and music',
  rows: [
    {
      id: 'sound.place',
      title: 'A sound in the film',
      only: [
        'sound',
        'generator',
        'params',
        'shot',
        'frame',
        'bus',
        'gain_db',
        'pan',
        'loop',
        'fade_in',
        'fade_out',
      ],
      labels: { generator: 'Or make', params: 'Of this sound', gain_db: 'Loudness' },
      units: { gain_db: ' dB' },
      verb: 'Place',
    },
    {
      id: 'sound.score',
      title: 'Score the film',
      only: ['mood', 'energy', 'tempo', 'theme', 'density', 'ending', 'hits_on_cuts', 'gain_db', 'seed'],
      units: { gain_db: ' dB' },
      labels: { gain_db: 'Loudness' },
      verb: 'Compose',
    },
    { id: 'sound.remove_unused', title: 'Remove unused sounds', verb: 'Remove' },
  ],
};

/** What the Tools panel offers in each workspace. */
export const FILM_TOOLS: Record<(typeof TOOL_WORKSPACES)[number], readonly OperatorGroup[]> = {
  Story: [SCRIPT, SPEECH, CHECKS],
  Layout: [SETS, { ...PEOPLE, open: false }],
  Character: [PEOPLE, FACES, ACTING],
  FX: [EFFECTS, SOFT],
  Lighting: [LOOK, LIGHT, TEXTURES],
  Edit: [TITLES, SOUND, { ...SPEECH, open: false }],
  Deliver: [CHECKS],
};
