import type { z } from 'zod';
import { VOICE_NAMES, type VoiceName } from '../audio/voice/voices';
import { VOICE_NOISES, type VoiceNoise } from '../audio/voice/noises';
import { SOUND_GENERATORS } from '../audio/generators';
import { soundParams } from '../audio/library';
import { MOOD_DATA, MOODS } from '../audio/music/moods';
import { STING_ABOUT, STINGS } from '../audio/music/stings';
import { EXPRESSIONS } from '../character/face-controls';
import { HAND_SHAPE_NAMES, type HandShape } from '../character/hand-shape';
import { CHARACTER_PRESETS } from '../character/presets';
import {
  BEARDS,
  CLOTHES_ITEMS,
  HAIR_STYLES,
  type BeardStyle,
  type ClothesItem,
  type HairStyle,
} from '../character/spec';
import { ANIMAL_CLIPS, HUMAN_CLIPS } from '../clips/library';
import { MOTIONS } from '../clips/motion';
import { SHAKES, type ShakePreset } from '../clips/shake';
import { ANIMAL_POSES, HUMAN_POSES, type ActorPose } from '../desk/characters/types';
import { TRANSITION_TYPES, type TransitionType } from '../doc/film-types';
import {
  DESK_ANGLES,
  DESK_FRAMINGS,
  DESK_HEIGHTS,
  DESK_MOVES,
  type DeskAngle,
  type DeskFraming,
  type DeskHeight,
  type DeskMove,
} from '../doc/types';
import { GARMENTS } from '../fx/cloth/garments';
import { CLOTH_PRESETS } from '../fx/cloth/operators';
import { CREATURES } from '../fx/crowd/creatures';
import { EFFECT_PRESETS } from '../fx/presets';
import type { ShatterKind } from '../fx/shatter/operators';
import { WATER_KINDS, type WaterKindName } from '../fx/water/presets';
import { WINDS } from '../fx/wind-operator';
import { LOOK_PRESETS } from '../look/presets';
import { MATERIAL_PRESETS } from '../material/presets';
import { DECAL_STAINS, type DecalShape, type DecalStain } from '../paint/decal-pictures';
import { TEXTURE_KINDS, TEXTURE_LIBRARY, type TextureKind } from '../paint/library';
import { LIGHT_RIGS } from '../sets/light/rigs';
import { TIMES_OF_DAY } from '../sets/light/times';
import { SET_KINDS } from '../sets/plan';
import { SET_PROPS } from '../sets/props';
import { BUILTIN_CATALOG } from '../store/catalog';
import { askedWords, spokenForms, WordIndex } from '../util/word-index';
import { searchWords } from '../util/words';
import type { FilmCall } from './calls';
import { TITLE_PRESETS, type TitlePreset } from './titles';

/*
 * Everything ready-made a film can use, in one index: movements, faces, characters, voices, effects,
 * sounds, music, places, things, looks, framings, camera moves, titles. An entry says what is seen or
 * heard and which call brings it in, so that "somebody waves" and "it rains" lead to something to send.
 * What a call still needs stands in it in angle brackets: '<character>', '<shot>'.
 */

/** The kinds in the order of making a film, with what each is. */
export const LIBRARY_KINDS = {
  place: 'A whole place to film in, planned and built in one step',
  light: 'An hour and a weather: for the film, for a scene, for a shot',
  light_rig: 'Lamps for a person, laid out in one step',
  prop: 'A thing in the style of the sets: furniture, trees, lamps, rocks, houses',
  model: 'A model of the built-in store in its real size: people, animals, vehicles, things',
  material: 'A plain surface: metal, glass, wood, stone, cloth',
  texture: 'A surface with its pattern, bumps and wear: boards, bricks, rock, wool, rust',
  decal: 'What lies on a surface: letters, a poster, dirt, rust, moss, snow',
  character: 'A person or a creature with a face, hands, hair and clothes',
  garment: 'Something a character wears',
  hair: 'A haircut or a beard',
  voice: 'A voice for a role',
  movement: 'Something a person does',
  animal_movement: 'Something an animal on four legs does',
  pose: 'A pose a figure holds',
  expression: 'What a face says',
  hand_shape: 'A shape of the hands',
  prop_motion: 'A movement with weight for a thing',
  shake: 'Unrest over a movement: a camera on a shoulder, an engine, cold',
  framing: 'How much of somebody a shot shows',
  angle: 'From which side a shot looks',
  height: 'From how high a shot looks',
  camera_move: 'How the camera moves during a shot',
  transition: 'How one shot goes over into the next',
  effect: 'Fire, smoke, splashes, weather, magic, a swarm of lights',
  water: 'A sea, a lake or a river that moves',
  wind: 'The wind of the whole scene',
  cloth: 'Cloth that hangs, flies and swings: flags, curtains, sails, clothes over the clothes',
  rope: 'What hangs on a line: ropes, chains, bridges, balloons',
  soft: 'What makes a thing soft: it is pressed flat, wobbles and springs back',
  look: 'A colour grade with its lens and grain',
  sound: 'A sound or an ambience the editor makes itself',
  speech: 'A spoken line, a sigh, a laugh, a scream in the voice of a role',
  music: 'A mood the score is composed in',
  sting: 'Music for one moment',
  title: 'A title or credit card',
  setting: 'How the picture is taken: blur, focus, shadows, haze, shape, speed',
} as const;
export type LibraryKind = keyof typeof LIBRARY_KINDS;
export const LIBRARY_KIND_NAMES = Object.keys(LIBRARY_KINDS) as [LibraryKind, ...LibraryKind[]];

export interface LibraryEntry {
  kind: LibraryKind;
  id: string;
  /** What is seen or heard. */
  about: string;
  /** The call that brings it in; what it still needs is in angle brackets. */
  use: FilmCall;
}

/** An entry with the words it is found by. */
interface Item extends LibraryEntry {
  label: string;
  words: string;
  /** Choices inside it that have words of their own: a parameter, its choices. */
  choices?: { param: string; options: readonly string[] }[];
}

// ------------------------------------------------------------------------------------ what has no text

/** What a name shows, and more words it is looked for by. */
type Told = readonly [about: string, words?: string];

const FRAMINGS: Readonly<Record<DeskFraming, Told>> = {
  extreme_wide: ['The place, people small in it', 'establishing landscape long shot els vista scenery'],
  wide: ['People whole with the place around them', 'long shot ls establishing master'],
  full: ['One figure from head to toe', 'full shot body entire'],
  medium: ['From the waist up', 'waist mid ms cowboy'],
  medium_close: ['From the chest up: talk', 'chest mcu dialogue bust'],
  close_up: ['The face', 'face cu feeling emotion closeup'],
  extreme_close_up: ['Eyes, a mouth, a detail of a face', 'ecu eyes eye detail macro'],
  over_shoulder: ['One person past the shoulder of another', 'ots dialogue conversation shot reverse'],
  pov: ['What somebody sees', 'point of view subjective eyes'],
  insert: ['A thing or a hand, filling the picture', 'detail object prop hand cutaway'],
};

const ANGLES: Readonly<Record<DeskAngle, Told>> = {
  front: ['Straight on', 'frontal face'],
  three_quarter_left: ['From the front and their left: the usual view of a face', 'three quarters 3/4'],
  three_quarter_right: ['From the front and their right: the usual view of a face', 'three quarters 3/4'],
  profile_left: ['From their left side', 'side'],
  profile_right: ['From their right side', 'side'],
  back: ['From behind', 'behind rear following'],
  over_shoulder: ['Past the shoulder of somebody', 'ots behind'],
  pov: ['With somebody’s eyes', 'point of view subjective'],
};

const HEIGHTS: Readonly<Record<DeskHeight, Told>> = {
  eye: ['At the height of the eyes', 'level neutral'],
  low: ['From below: big, proud, threatening', 'low angle below hero worm'],
  high: ['From above: small, lost', 'high angle above'],
  overhead: ['Straight down', 'top bird birds eye down plan'],
};

const CAMERA_MOVES: Readonly<Record<DeskMove, Told>> = {
  locked_off: ['Stands still', 'static still tripod fixed none'],
  push_in: ['Goes slowly nearer: something matters', 'dolly in closer zoom approach forward'],
  pull_out: ['Goes slowly back: shows where they are, leaves', 'dolly out zoom back away reveal'],
  dolly_left: ['Drives to the left', 'truck slide lateral sideways tracking'],
  dolly_right: ['Drives to the right', 'truck slide lateral sideways tracking'],
  pan_left: ['Turns to the left', 'turn swivel'],
  pan_right: ['Turns to the right', 'turn swivel'],
  tilt_up: ['Looks up from below: how high something is', 'raise look up'],
  tilt_down: ['Looks down from above', 'lower look down'],
  tracking_follow: ['Goes along with somebody', 'follow walk with track alongside chase'],
  steadicam_walk: ['Walks along with somebody, a little alive', 'follow float gimbal walk'],
  orbit_left: ['Circles to the left around the subject', 'arc circle around rotate'],
  orbit_right: ['Circles to the right around the subject', 'arc circle around rotate'],
  crane_up: ['Rises over the scene: an ending', 'boom rise lift jib up ascend'],
  crane_down: ['Comes down into the scene: a beginning', 'boom lower jib down descend'],
  whip_pan: ['Turns so fast that everything blurs', 'swish quick fast turn'],
  handheld: ['Breathes on a shoulder: unrest, near', 'shaky documentary shoulder'],
  dolly_zoom: ['Drives back while it zooms in: the ground goes from under them', 'vertigo zolly shock'],
  drone_flyover: ['Flies over the place', 'aerial fly bird helicopter over'],
  rack_focus: ['The sharpness goes from one thing to another', 'focus pull blur depth'],
};

/** More words the hours and weathers are looked for by. */
const HOUR_WORDS: Readonly<Record<string, string>> = {
  DAWN: 'early daybreak morning pink',
  SUNRISE: 'morning early',
  MORNING: 'sunny day daylight',
  NOON: 'midday sunny day daylight',
  AFTERNOON: 'day sunny daylight',
  GOLDEN_HOUR: 'evening late afternoon warm',
  SUNSET: 'evening',
  DUSK: 'evening twilight nightfall',
  BLUE_HOUR: 'evening twilight',
  NIGHT: 'midnight dark starry',
  FULL_MOON: 'night moonlight moonlit',
  OVERCAST: 'cloudy grey gray clouds dull rainy',
  STORM: 'stormy thunderstorm tempest rain clouds',
  FOG: 'foggy mist misty haze',
  SNOW_LIGHT: 'winter snowy',
};

/** Places a script calls otherwise, that can be played in one of these. */
const PLACE_WORDS: Readonly<Record<string, string>> = {
  'INTERIOR/LIVING_ROOM': 'parlour lounge flat apartment library study office lobby',
  'INTERIOR/KITCHEN': 'canteen dining scullery',
  'INTERIOR/BEDROOM': 'nursery hospital ward hotel dormitory',
  'INTERIOR/CLASSROOM': 'school lecture',
  'INTERIOR/SHOP': 'bakery store cafe pharmacy bookshop grocery bar pub',
  'INTERIOR/ATTIC': 'loft barn storeroom',
  'INTERIOR/WORKSHOP': 'garage shed smithy studio forge',
  'SPACE/LABORATORY': 'lab',
};

const RIG_WORDS: Readonly<Record<string, string>> = {
  SOFT_PORTRAIT: 'romantic gentle',
  RIM: 'backlight edge outline',
  SILHOUETTE: 'backlight outline',
  LOW_KEY: 'dark noir thriller',
  HIGH_KEY: 'bright comedy cheerful',
  UNDERLIGHT: 'horror scary',
};

const WARDROBE: Readonly<Record<ClothesItem, Told>> = {
  trousers: ['Long trousers', 'pants jeans slacks'],
  shorts: ['Short trousers'],
  tshirt: ['A T-shirt', 'tee shirt'],
  longsleeve: ['A shirt with long sleeves', 'shirt top'],
  tank: ['A top without sleeves', 'tank top vest'],
  shirt: ['A shirt with collar and buttons', 'blouse'],
  skirt: ['A skirt'],
  dungarees: ['Trousers with a bib and straps', 'overalls'],
  sweater: ['A knitted sweater', 'jumper pullover wool'],
  hoodie: ['A sweater with a hood', 'hooded'],
  dress: ['A dress', 'gown frock'],
  jacket: ['An open jacket'],
  coat: ['A long coat', 'overcoat'],
  raincoat: ['An oilskin coat with a hood', 'rain oilskin mac'],
  apron: ['An apron', 'cook baker'],
  sneakers: ['Sneakers', 'trainers shoes'],
  boots: ['Boots', 'shoes'],
  wellies: ['Rubber boots', 'wellington shoes rain'],
  gloves: ['Gloves', 'mittens'],
  backpack: ['A rucksack on the back', 'rucksack bag satchel school'],
  cape: ['A cape that lies on the shoulders', 'cloak hero'],
  scarf: ['A scarf round the neck', 'shawl'],
  glasses: ['Glasses', 'spectacles'],
  headband: ['A band round the head', 'hair band'],
  beanie: ['A wool cap', 'knitted hat bobble'],
  cap: ['A cap with a peak', 'baseball hat'],
  hat: ['A hat with a brim', 'straw'],
  sou_wester: ['A rain hat of a fisherman', 'oilskin sailor'],
  helmet: ['A helmet', 'knight armour armor'],
  space_helmet: ['The helmet of an astronaut', 'space suit'],
};

const HAIRCUTS: Readonly<Record<HairStyle, Told>> = {
  side_part: ['Hair parted at the side', 'parting neat'],
  short: ['Short hair'],
  tousled: ['Hair that stands every way', 'messy wild'],
  bob: ['Hair to the chin'],
  fringe: ['Hair over the forehead', 'bangs'],
  long: ['Long hair'],
  ponytail: ['Long hair tied behind', 'pony tail'],
  bun: ['Hair tied up in a knot', 'updo knot chignon'],
  curls: ['Curly hair', 'curly locks'],
  afro: ['A round head of tight curls', 'curly'],
  braids: ['Two braids', 'plaits pigtails'],
  undercut: ['Short at the sides, long on top', 'shaved'],
  spiky: ['Hair in spikes', 'punk gel'],
  combed_back: ['Hair combed back', 'slick slicked'],
  wreath: ['Hair round a bald crown', 'balding old'],
  none: ['No hair', 'bald'],
};
const BEARD_WORDS: Readonly<Record<BeardStyle, Told>> = {
  none: ['No beard', 'shaved'],
  stubble: ['A beard of three days'],
  moustache: ['A moustache', 'mustache'],
  goatee: ['A beard on the chin'],
  short: ['A short beard'],
  full: ['A full beard'],
  long: ['A long beard', 'wizard'],
};

const TRANSITIONS: Readonly<Record<TransitionType, Told>> = {
  DISSOLVE: ['The shots melt into each other: time passes', 'crossfade fade mix blend'],
  DIP: ['Through a colour: an end and a beginning', 'fade black white through'],
  WIPE: ['An edge uncovers the new shot', 'sweep edge'],
  PUSH: ['The new shot pushes the old one out', 'slide'],
  IRIS: ['A circle closes and opens', 'circle hole cartoon'],
  WHIP: ['A blur as if the camera had whipped round', 'whip pan swish blur fast'],
};

const TITLES: Readonly<Record<TitlePreset, Told>> = {
  OPENING: ['The name of the film', 'title main logo start opening'],
  CHAPTER: ['A chapter or a part', 'act part section'],
  LOWER_THIRD: ['Who somebody is, low on the left', 'name caption'],
  CAPTION: ['Where and when', 'place time later location'],
  BIG_WORD: ['One word that fills the picture', 'huge text slam comic'],
  CARD: ['A text to read on its own', 'silent film narration text prologue'],
  CREDIT: ['One name with what they did', 'credits director by'],
  THE_END: ['The end', 'end finish last'],
};

const VOICE_WORDS: Readonly<Record<VoiceName, Told>> = {
  GIRL: ['A girl of about nine', 'child kid daughter'],
  BOY: ['A boy of about nine', 'child kid son'],
  SMALL_CHILD: ['A small child', 'toddler baby kid'],
  WOMAN: ['A woman', 'female mother adult'],
  WARM_WOMAN: ['A woman, low and close', 'female mother gentle soft'],
  OLD_WOMAN: ['An old woman', 'female grandmother granny witch elderly'],
  MAN: ['A man', 'male father adult'],
  DEEP_MAN: ['A man with a deep voice', 'male low bass strong'],
  OLD_MAN: ['An old man, a little hoarse', 'male grandfather grandpa wizard elderly'],
  NARRATOR: ['A calm teller', 'storyteller announcer voice over'],
  GIANT: ['A slow, huge voice', 'ogre troll monster big'],
  TINY: ['A high, quick, tiny voice', 'mouse fairy elf insect small'],
  CREATURE: ['A made-up tongue of a small creature', 'alien monster gibberish babble robot'],
};

const NOISE_WORDS: Readonly<Record<VoiceNoise, Told>> = {
  SIGH: ['A sigh', 'relief tired sad breath'],
  GASP: ['A short breath in: fright, surprise', 'shock fright surprise breath'],
  LAUGH: ['A laugh', 'laughter haha joy'],
  GIGGLE: ['A giggle', 'laugh titter child'],
  HUM: ['Humming to oneself', 'hum melody happy'],
  CRY: ['Sobbing', 'sob weep tears sad'],
  YAWN: ['A yawn', 'tired sleepy'],
  HM: ['“Hm?”: a question', 'question thinking doubt'],
  MHM: ['“Mhm”: yes', 'agree yes nod'],
  AH: ['“Ah!”: understood', 'understand idea realise'],
  OH: ['“Oh”: surprise', 'surprise disappointment'],
  GROAN: ['A groan', 'pain annoyed hurt'],
  EFFORT: ['The sound of lifting or pushing', 'grunt lift push strain'],
  COUGH: ['A cough', 'cold ill throat'],
  SCREAM: ['A scream', 'shriek fear yell terror'],
};

const HANDS: Readonly<Record<HandShape, Told>> = {
  relaxed: ['Hanging loose', 'rest neutral'],
  open: ['Open, fingers together', 'palm stop'],
  spread: ['Fingers wide apart', 'star five fright'],
  flat: ['Flat and firm, as on a table or a wall', 'lay press push'],
  soft: ['A little curled, gentle', 'gentle cup stroke'],
  fist: ['A fist', 'punch anger closed'],
  grip: ['Around a handle', 'hold grab grasp rail lever'],
  point: ['The index finger points', 'index finger show'],
  two: ['Two fingers up', 'victory peace two'],
  thumbs_up: ['Thumb up', 'good like yes okay'],
  pinch: ['Thumb and finger hold something small', 'small thread key pick'],
};

const SHAKE_WORDS: Readonly<Record<ShakePreset, Told>> = {
  handheld: ['A camera on a shoulder', 'camera shaky documentary'],
  rumble: ['An engine, a heavy vehicle', 'engine truck motor vibrate'],
  earthquake: ['The ground shakes', 'quake tremor ground'],
  impact: ['A blow that dies away', 'hit explosion crash blow jolt'],
  tremble: ['Cold, fear', 'shiver cold fear nervous'],
  alive: ['The unrest of a body that stands still', 'idle breathing'],
  sway: ['A tree or a lamp in the wind', 'wind tree lamp swing boat'],
  float: ['Adrift in water or in space', 'space water hover drift'],
  flicker: ['A flame, a broken tube (for lights)', 'light candle lamp fire broken'],
};

const WIND_WORDS: Readonly<Record<keyof typeof WINDS, Told>> = {
  CALM: ['Hardly a breath of air', 'still quiet windless'],
  BREEZE: ['A light breeze: leaves and hems move', 'light soft air'],
  WIND: ['A real wind: flags stand out, trees sway', 'windy blow blows'],
  STORM: ['A storm: everything bends', 'gale hurricane tempest stormy'],
};

const WATER_WORDS: Readonly<Record<WaterKindName, string>> = {
  CALM: 'sea ocean waves beach bay swell quiet still',
  BREEZE: 'sea ocean waves',
  ROUGH: 'sea ocean waves high',
  STORM: 'sea ocean waves stormy high tempest',
  LAKE: 'water ripples harbour',
  POND: 'pool puddle water mirror well',
  RIVER: 'stream brook creek flow flows water',
};

const CLOTH_WORDS: Readonly<Record<keyof typeof CLOTH_PRESETS, Told>> = {
  FLAG: ['A flag on a pole', 'flutter waves pole'],
  PENNANT: ['A flag with two tails', 'streamer flutter knight'],
  BANNER: ['A banner that hangs from its top', 'hanging castle sign'],
  CURTAIN: ['A curtain in folds', 'drape window stage'],
  TABLECLOTH: ['A cloth over a table', 'table spread'],
  BLANKET: ['A blanket over a bed, a sofa, somebody asleep', 'cover quilt duvet bed sheet'],
  SAIL: ['A square sail on a yard', 'ship boat mast'],
  JIB: ['A three-cornered sail', 'ship boat mast triangle'],
  LAUNDRY: ['Washing on a line', 'clothesline clothes shirts sheets'],
  COAT: ['A wide coat that swings with who wears it', 'cloak robe raincoat mantle'],
  CAPE: ['A cape', 'cloak superhero mantle'],
  SKIRT: ['A skirt', 'dress'],
  SCARF: ['A scarf', 'shawl neck winter'],
  CUSTOM: ['Any thin mesh becomes cloth', 'fabric simulate paper net'],
};
/** What a cloth of the list needs to be told. */
const clothNeeds = (id: keyof typeof CLOTH_PRESETS): Record<string, unknown> =>
  (GARMENTS as readonly string[]).includes(id)
    ? { wearer: '<character>' }
    : id === 'TABLECLOTH' || id === 'BLANKET'
      ? { on: '<object>' }
      : id === 'CUSTOM'
        ? { object: '<object>' }
        : { location: '<[x, y, z]>' };

const ROPE_WORDS = {
  ROPE: ['A rope that hangs or swings, with or without something on it', 'cord line swing hang tyre tie'],
  CHAIN: ['A chain', 'links iron anchor hang'],
  STRING: ['A string', 'thread wire cord thin'],
  BRIDGE: ['A hanging bridge of planks between ropes', 'rope suspension gorge planks'],
  BALLOON: ['A balloon on a string', 'party float string'],
} as const satisfies Record<string, Told>;

const SOFT_WORDS = {
  JELLY: ['Soft as jelly: it wobbles for long', 'pudding slime wobble blob'],
  RUBBER: ['Springy as a ball', 'ball bounce bouncy'],
  CUSHION: ['Gives way and comes back slowly', 'pillow sofa soft'],
  BALLOON: ['Light and round, full of air', 'air beach ball'],
} as const satisfies Record<string, Told>;

const FLOCK_WORDS: Readonly<Record<keyof typeof CREATURES, Told>> = {
  GULLS: ['Gulls that glide and circle over the water', 'seagull seagulls bird birds sea harbour flock'],
  CROWS: ['Crows that flap over a field or a ruin', 'raven ravens bird birds flock gloomy'],
  PIGEONS: ['Pigeons that fly up from a square', 'dove doves bird birds flock town'],
  SONGBIRDS: ['Small birds that dart about', 'sparrow swallow starling bird birds flock'],
  GEESE: ['Geese that cross the sky in a wedge', 'goose duck swan wild bird birds flock formation'],
  BATS: ['Bats that flutter at dusk or in a cave', 'bat night vampire flock'],
  FISH: ['A school of fish that turns together', 'shoal school swim underwater'],
  REEF_FISH: ['A few bright fish of a reef', 'tropical coral aquarium swim underwater'],
  BUTTERFLIES: ['Butterflies, each on its own way over the flowers', 'butterfly moth insects meadow'],
};

const SHATTER_WORDS: Readonly<Record<ShatterKind, Told>> = {
  STONE: [
    'Rock, concrete or plaster breaks in lumps, with dust',
    'break breaks crumble collapse statue rubble',
  ],
  BRICK: ['A wall falls into its bricks', 'break breaks crumble collapse tower ruin'],
  GLASS: ['A pane or a bottle breaks in shards', 'break breaks smash window mirror shards'],
  WOOD: ['A crate, a door, a boat breaks in splinters', 'break breaks smash barrel plank splinters'],
  CERAMIC: ['A cup, a vase, a plate breaks', 'break breaks smash pot jug porcelain crockery'],
  ICE: ['Ice breaks in clear blocks', 'break breaks crack frozen'],
};

const POSE_WORDS: Partial<Record<ActorPose, Told>> = {
  stand: ['Stands upright'],
  walk: ['A stride of a walk (desk.actor_move walks a way)', 'step stride'],
  run: ['A stride of a run (desk.actor_move runs a way)', 'step stride'],
  sit: ['Sits on a seat', 'seat chair sitting'],
  crouch: ['Crouches low', 'squat duck hide'],
  kneel: ['Kneels', 'knee'],
  lie: ['Lies on the back', 'lying bed down'],
  reach: ['Reaches out ahead', 'grab stretch out'],
  point: ['Points ahead', 'finger show'],
  wave: ['An arm raised in greeting', 'greet hello'],
  idle: ['Stands at ease', 'rest relaxed'],
  talk: ['Hands up as in talking', 'speak gesture'],
  arms_crossed: ['Arms folded', 'folded stubborn defiant wait'],
  hands_on_hips: ['Hands on the hips', 'proud annoyed akimbo'],
  carry: ['Carries something before the body', 'hold box'],
  throw: ['An arm drawn back to throw', 'toss'],
  kick: ['A leg swung', 'football'],
  jump: ['In the air', 'leap'],
  look_up: ['Looks up', 'sky above'],
  ride: ['Astride: a horse, a bicycle', 'horse bike saddle'],
  sit_ground: ['Sits on the ground', 'floor sitting'],
  hug: ['Arms around somebody', 'embrace'],
  offer_hand: ['A hand held out to somebody', 'help handshake give'],
  stumble: ['Out of balance', 'trip fall'],
  half_crouch: ['Knees bent, ready', 'ready bend duck'],
  point_up: ['Points up', 'sky above finger'],
  check: ['Stops in mid-step', 'halt stop brake'],
  freeze: ['Frozen with fear', 'scared fear stiff'],
};
const ANIMAL_POSE_WORDS: Partial<Record<ActorPose, Told>> = {
  trot: ['A horse or dog at a trot'],
  gallop: ['A horse or dog at a gallop', 'run'],
  eat: ['The head down to the ground', 'graze feed'],
};

/** More words for the surfaces of the material library; what they are called and used for says the library itself. */
const TEXTURE_WORDS: Readonly<Partial<Record<TextureKind, string>>> = {
  WOOD: 'wooden timber oak pine grain beam',
  PLANKS: 'wooden timber floorboards parquet floor deck',
  PAINTED_WOOD: 'peeling chipped paint wooden',
  BARK: 'tree trunk',
  SHINGLES: 'roof wooden',
  THATCH: 'straw reed roof',
  BRICK: 'bricks wall masonry',
  CUT_STONE: 'ashlar castle wall stones blocks',
  RUBBLE_WALL: 'dry stone wall fieldstone',
  COBBLES: 'cobblestones cobblestone paving street',
  ROCK: 'cliff boulder rocky',
  PLASTER: 'stucco whitewash wall',
  CONCRETE: 'cement',
  ROOF_TILES: 'roof terracotta clay',
  TILES: 'bathroom kitchen ceramic floor',
  GRASS: 'lawn meadow ground',
  FOREST_FLOOR: 'leaves needles ground woods',
  SOIL: 'dirt earth mud ground field',
  GRAVEL: 'pebbles ground path',
  SAND: 'beach desert ground',
  SNOW: 'snowy ground winter',
  ASPHALT: 'road tarmac street ground',
  WATER: 'waves pond',
  LINEN: 'cotton fabric canvas shirt',
  TWILL: 'denim jeans fabric wool coat',
  KNIT: 'knitted wool sweater jumper scarf fabric',
  OILSKIN: 'raincoat rubber waxed fabric',
  FUR: 'animal coat hair',
  BRUSHED_METAL: 'steel aluminium',
  OLD_METAL: 'brass copper iron bronze patina',
  PAINTED_METAL: 'ship railing machine chipped',
  RUST: 'rusty rusted iron',
};

/** What is laid on a surface by hand, and what time and weather leave there. */
const DECAL_MARK_WORDS: Readonly<Record<'TEXT' | 'IMAGE' | DecalShape, Told>> = {
  TEXT: [
    'Letters in paint: a name on a boat, a sign, a number',
    'letters lettering writing name sign number',
  ],
  IMAGE: ['A picture on a surface: a poster, a label', 'picture poster label sticker sign print'],
  STRIPE: ['A painted stripe', 'line band painted'],
  CIRCLE: ['A painted circle', 'dot disc painted'],
  RING: ['A painted ring', 'circle painted'],
  STAR: ['A painted star', 'painted'],
  HEART: ['A painted heart', 'love painted'],
  ARROW: ['A painted arrow that points the way', 'direction pointing sign painted'],
  CROSS: ['A painted cross', 'mark painted'],
};
const DECAL_STAIN_WORDS: Readonly<Record<DecalStain, string>> = {
  GRIME: 'dirt dirty mud muddy splashed',
  DAMP: 'wet moisture wall',
  MOSS: 'mossy green overgrown',
  RUST_RUNS: 'rusty streaks runs',
  SOOT: 'sooty burnt black smoke chimney fire',
  STAIN: 'stained spot dirty',
  SPLASH: 'splatter spatter paint mud',
  CRACK: 'cracked cracks broken',
  SCRATCHES: 'scratched worn',
  SNOW: 'snowy covered winter roof',
  DUST: 'dusty old covered',
  LEAVES: 'fallen leaves autumn covered',
};

// ------------------------------------------------------------------------------------ the index

/** More words the single things of a set are looked for by. */
const ITEM_WORDS: Readonly<Record<string, string>> = {
  LANTERN: 'lamp light oil storm',
  OPEN_BOOK: 'reading diary',
  PAPERS: 'letter letters map sheet',
  TEDDY: 'bear toy',
  BLOCKS: 'toy bricks',
  ALARM_CLOCK: 'watch time',
  GRAMOPHONE: 'music record player',
  CUP: 'tea coffee',
  MUG: 'tea coffee cocoa cup',
  BREAD_BOARD: 'loaf',
  FRUIT_BOWL: 'apple apples fruit',
};

const plain = (id: string): string => id.replace(/_/g, ' ').toLowerCase();

function items(): Item[] {
  const out: Item[] = [];
  const add = (
    kind: LibraryKind,
    id: string,
    label: string,
    about: string,
    words: string,
    operator: string,
    params: Record<string, unknown>,
    choices?: Item['choices'],
  ) =>
    out.push({
      kind,
      id,
      label,
      about,
      words,
      use: { operator, params },
      ...(choices ? { choices } : {}),
    });
  const told = <K extends string>(
    kind: LibraryKind,
    names: readonly K[],
    list: Readonly<Partial<Record<K, Told>>>,
    operator: string,
    params: (id: K) => Record<string, unknown>,
  ) => {
    for (const id of names) {
      const t = list[id];
      if (t) add(kind, id, plain(id), t[0], t[1] ?? '', operator, params(id));
    }
  };

  for (const k of Object.values(SET_KINDS))
    for (const [variant, v] of Object.entries(k.variants)) {
      const params = { kind: k.id, variant, scene: '<scene number>' };
      const id = `${k.id}/${variant}`;
      add(
        'place',
        id,
        `${plain(k.id)} ${plain(variant)}`,
        `${k.name}: ${v.note}`,
        `${k.name} ${PLACE_WORDS[id] ?? ''}`,
        'set.create',
        params,
      );
    }
  for (const t of Object.values(TIMES_OF_DAY))
    add('light', t.id, t.label, t.description, HOUR_WORDS[t.id] ?? '', 'set.time_of_day', {
      time: t.id,
      id: '<scene>',
    });
  for (const r of Object.values(LIGHT_RIGS))
    add(
      'light_rig',
      r.id,
      plain(r.id),
      r.description,
      `lamps lighting ${RIG_WORDS[r.id] ?? ''}`,
      'light_rig.add',
      {
        rig: r.id,
        subject: '<character>',
        shot: '<shot>',
      },
    );
  for (const p of SET_PROPS.values())
    add('prop', p.id, p.name, `${p.name}: ${p.description}`, plain(p.category), 'set.prop', {
      model: p.id,
      set: '<set>',
      location: '<[x, y, z]>',
    });
  // what is one of a prop's choices is looked for by its own name: a lantern, a cup
  for (const id of ['thing', 'tableware']) {
    const p = SET_PROPS.get(id)!;
    const items = (p.schema.shape as unknown as { item: z.ZodDefault<z.ZodEnum> }).item
      .unwrap()
      .options.map(String);
    for (const item of items)
      add(
        'prop',
        `${id}/${item}`,
        plain(item),
        `${plain(item).replace(/^./, (c) => c.toUpperCase())}, small enough to be held: with a \`name\` people of the script take it`,
        `${plain(p.category)} hand ${ITEM_WORDS[item] ?? ''}`,
        'set.prop',
        { model: id, params: { item }, name: '<what the script calls it>', location: '<[x, y, z]>' },
      );
  }
  // the store's mannequins stand in for people in a plan: a film has characters
  for (const m of BUILTIN_CATALOG.filter((x) => !x.tags.includes('mannequin')))
    add(
      'model',
      m.id,
      m.name,
      `${m.name}: ${m.description}`,
      [...m.synonyms, ...m.tags].join(' '),
      'store.add',
      {
        model: m.id,
        location: '<[x, y, z]>',
      },
    );
  for (const m of MATERIAL_PRESETS)
    add('material', m.id, m.name, m.description, plain(m.category), 'material.preset_apply', {
      preset: m.id,
      objects: ['<object>'],
    });
  add(
    'texture',
    'DRESS',
    'dressed surfaces',
    'Everything in a set or on a person gets the surface that suits it, in one step: boards, bricks, rock, wool, oilskin',
    'textures dress dressing everything whole set character realistic painted detail',
    'texture.dress',
    { on: '<set, character or object>' },
  );
  for (const kind of TEXTURE_KINDS) {
    const r = TEXTURE_LIBRARY[kind];
    add(
      'texture',
      kind,
      r.label,
      `${r.label}: ${r.note}`,
      `texture pattern ${plain(r.group)} ${TEXTURE_WORDS[kind] ?? ''}`,
      'texture.generate',
      { kind, object: '<object>' },
    );
  }
  const marks = Object.keys(DECAL_MARK_WORDS) as (keyof typeof DECAL_MARK_WORDS)[];
  told('decal', marks, DECAL_MARK_WORDS, 'texture.decal', (mark) => ({
    on: '<object>',
    mark,
    ...(mark === 'TEXT' ? { text: '<text>' } : mark === 'IMAGE' ? { image: '<image>' } : {}),
  }));
  for (const [mark, d] of Object.entries(DECAL_STAINS))
    add(
      'decal',
      mark,
      plain(mark),
      `${d.note[0]!.toUpperCase()}${d.note.slice(1)}`,
      DECAL_STAIN_WORDS[mark as DecalStain],
      'texture.decal',
      { on: '<object>', mark },
    );

  for (const [id, p] of Object.entries(CHARACTER_PRESETS)) {
    // nobody looks for a Walter: who a character is stands in the sentence about them, before what they wear
    const [who] = p.about.split(/[:,.]|\b(?:in|with)\b/);
    add(
      'character',
      id,
      `${p.label} ${who}`,
      p.about,
      `${p.about.slice(who.length)} person actor figure human people ${p.spec.kind ?? ''}`,
      'character.create',
      { preset: id, name: '<name>' },
    );
  }
  // (the list of clothes is given whole)
  told('garment', CLOTHES_ITEMS, WARDROBE, 'character.update', (item) => ({
    character: '<character>',
    clothes: ['<what else they wear>', { item, color: '<#rrggbb>' }],
  }));
  told('hair', HAIR_STYLES, HAIRCUTS, 'character.update', (style) => ({
    character: '<character>',
    hair: { style },
  }));
  for (const beard of [...BEARDS.slice(1), BEARDS[0]])
    add(
      'hair',
      `beard_${beard}`,
      `${beard} beard`,
      BEARD_WORDS[beard][0],
      BEARD_WORDS[beard][1] ?? '',
      'character.update',
      {
        character: '<character>',
        hair: { beard },
      },
    );
  told('voice', VOICE_NAMES, VOICE_WORDS, 'film.role', (voice) => ({ name: '<role>', voice }));
  add(
    'movement',
    'look_at',
    'look at',
    'Turns eyes and head to somebody, a thing or a place, and keeps looking',
    'look looks see watch stare glance gaze turn head eyes follow',
    'character.look_at',
    { character: '<character>', target: '<object>', from: '<scene frame>' },
  );
  add(
    'movement',
    'blink',
    'blink',
    'Blinks, winks (one eye), blinks slowly from tiredness',
    'blink wink eyes lids close',
    'character.blink',
    { character: '<character>', frame: '<scene frame>' },
  );
  for (const c of HUMAN_CLIPS)
    add('movement', c.id, plain(c.id), c.about, [...c.verbs, ...c.tags].join(' '), 'action.apply', {
      actor: '<character>',
      clip: c.id,
      frame: '<scene frame>',
    });
  for (const c of ANIMAL_CLIPS)
    add('animal_movement', c.id, plain(c.id), c.about, [...c.verbs, ...c.tags].join(' '), 'action.apply', {
      actor: '<animal>',
      clip: c.id,
      frame: '<scene frame>',
    });
  for (const [gait, about, words] of [
    [
      'walk',
      'Walks a way, step by step on the ground',
      'walk go goes come cross step stroll wander enter leave',
    ],
    ['run', 'Runs a way', 'run rush hurry dash chase flee race'],
  ] as const)
    add('movement', `${gait}_to`, gait, about, words, 'desk.actor_move', {
      actor: '<character>',
      points: ['<[x, y, z]>'],
      frame_start: '<scene frame>',
      gait,
    });
  const posed = (pose: ActorPose) => ({ actor: '<character>', pose, frame: '<scene frame>' });
  told<ActorPose>('pose', HUMAN_POSES, POSE_WORDS, 'desk.actor_pose', posed);
  told<ActorPose>('pose', ANIMAL_POSES, ANIMAL_POSE_WORDS, 'desk.actor_pose', posed);
  for (const [id, e] of Object.entries(EXPRESSIONS))
    add('expression', id, plain(id), e.about, `face ${e.about}`, 'character.expression', {
      character: '<character>',
      expression: id,
      frame: '<scene frame>',
    });
  told('hand_shape', HAND_SHAPE_NAMES, HANDS, 'character.hands', (shape) => ({
    character: '<character>',
    shape,
    frame: '<scene frame>',
  }));
  for (const [id, m] of Object.entries(MOTIONS))
    add('prop_motion', id, plain(id), `It ${m.about}`, 'object thing prop', 'anim.motion', {
      object: '<object>',
      preset: id,
      frame: '<scene frame>',
    });
  told('shake', SHAKES, SHAKE_WORDS, 'anim.noise', (preset) => ({ objects: ['<object>'], preset }));

  const shot = (params: Record<string, unknown>) => ({ shot: '<shot>', ...params });
  told('framing', DESK_FRAMINGS, FRAMINGS, 'desk.shot_update', (framing) => shot({ framing }));
  told('angle', DESK_ANGLES, ANGLES, 'desk.shot_update', (angle) => shot({ angle }));
  told('height', DESK_HEIGHTS, HEIGHTS, 'desk.shot_update', (height) => shot({ height }));
  told('camera_move', DESK_MOVES, CAMERA_MOVES, 'desk.shot_update', (move) => shot({ move }));
  told('transition', TRANSITION_TYPES, TRANSITIONS, 'film.transition', (type) => shot({ type }));

  add(
    'transition',
    'FADE_IN',
    'fade in',
    'The film begins out of black',
    'fade black start opening',
    'film.settings',
    {
      fade_in: 24,
    },
  );
  add(
    'transition',
    'FADE_OUT',
    'fade out',
    'The film ends in black',
    'fade to black end ending',
    'film.settings',
    {
      fade_out: 48,
    },
  );

  add(
    'transition',
    'IRIS_OUT',
    'iris out',
    'A circle closes on a face: the scene or the film is over',
    'close circle hole cartoon end ending black',
    'film.transition',
    shot({ end: true, type: 'IRIS', center: '<name>' }),
  );

  for (const [id, e] of Object.entries(EFFECT_PRESETS))
    add(
      'effect',
      id,
      e.label,
      `${e.description}${e.kind === 'ONCE' ? ' It happens once, at `frame`.' : ''}`,
      '',
      'fx.add',
      {
        preset: id,
        ...(e.kind === 'AROUND' ? {} : { location: '<[x, y, z]>' }),
        ...(e.kind === 'ONCE' ? { frame: '<scene frame>' } : {}),
      },
    );
  add(
    'effect',
    'swarm',
    'swarm of lights',
    'Many small lights that act as one creature: they wake in the grass, rise round somebody, fly as a ribbon, fill a lamp; `count` 1 is a single firefly',
    'firefly fireflies glow worms sparks spirits fairies ribbon flock magic lights fly',
    'fx.swarm',
    { path: ['<{frame, object or at, form: REST|CLOUD|RING|STREAM|FILL}>'] },
  );
  const place = '<[x, y, z]>';
  const crowd = (id: string, about: string, words: string, params: Record<string, unknown>) =>
    add('effect', id, plain(id), about, words, 'fx.crowd', params);
  crowd(
    'crowd',
    'Many people who stand in groups and talk: a market, a party, a festival. `count` up to hundreds',
    'people bystanders villagers guests market party festival square extras background',
    { at: place, count: 40, arrange: 'GROUPS' },
  );
  crowd(
    'audience',
    'Rows of people who watch, clap and cheer (`acts`): a theatre, a stadium, a school hall',
    'crowd people spectators viewers fans stadium theatre applaud clap cheer rows seats',
    { at: place, face: place, count: 60, rows: 5, arrange: 'ROWS', seated: true },
  );
  crowd(
    'passers_by',
    'People who walk along a street or over a square, both ways',
    'crowd people pedestrians walkers passersby street traffic busy extras background',
    { path: [place, place], width: 4, count: 20 },
  );
  told(
    'effect',
    Object.keys(FLOCK_WORDS) as (keyof typeof FLOCK_WORDS)[],
    FLOCK_WORDS,
    'fx.crowd',
    (kind) => ({
      kind,
      at: place,
    }),
  );
  add(
    'effect',
    'lightning',
    'lightning',
    'Lightning strikes and lights the whole scene for a moment; `strikes` over `length` frames make a storm',
    'thunderstorm flash thunderbolt bolt strike strikes',
    'fx.bolt',
    { scene: '<scene number>' },
  );
  add(
    'effect',
    'electric_arc',
    'electric arc',
    'Electricity crackles between two things for a while; a spell from a hand',
    'electricity spark sparks spell magic crackle laboratory current shock',
    'fx.bolt',
    { kind: 'ARC', from: '<object>', to: '<object>', frame: '<scene frame>' },
  );
  add(
    'effect',
    'beam',
    'beam',
    'A steady ray of light between two places: a laser, a spell',
    'laser ray light spell magic scanner',
    'fx.bolt',
    { kind: 'BEAM', from: place, to: place, frame: '<scene frame>' },
  );
  add(
    'effect',
    'light_trail',
    'trail of light',
    'The light that something moving leaves behind: the sweep of a sword, a wand, a comet',
    'sword blade swoosh swing wand comet shooting star streak ribbon',
    'fx.trail',
    { object: '<object>' },
  );
  add(
    'effect',
    'dissolve',
    'dissolve',
    'A thing or a person burns away along a glowing front and is gone',
    'burn burns away vanish vanishes disappear disappears ashes disintegrate',
    'fx.dissolve',
    { object: '<object>', frame: '<scene frame>' },
  );
  add(
    'effect',
    'materialize',
    'materialize',
    'A thing or a person appears out of light',
    'appear appears magic teleport ghost summon arrive',
    'fx.dissolve',
    { object: '<object>', frame: '<scene frame>', appear: true, look: 'MAGIC' },
  );
  for (const [kind, [about, words]] of Object.entries(SHATTER_WORDS))
    add(
      'effect',
      `break_${kind.toLowerCase()}`,
      `break ${plain(kind)}`,
      about,
      `${words} shatter shatters`,
      'fx.shatter',
      {
        object: '<object>',
        kind,
        frame: '<scene frame>',
      },
    );
  for (const [id, w] of Object.entries(WATER_KINDS))
    add(
      'water',
      id,
      w.label,
      `${w.label}: ${w.description}`,
      WATER_WORDS[id as WaterKindName],
      'fx.ocean_add',
      {
        kind: id,
        ...(id === 'RIVER' || id === 'POND' ? { surface: '<object>' } : { set: '<set>' }),
      },
    );
  told('wind', Object.keys(WINDS) as (keyof typeof WINDS)[], WIND_WORDS, 'fx.wind', (wind) => ({ wind }));
  told(
    'cloth',
    Object.keys(CLOTH_PRESETS) as (keyof typeof CLOTH_PRESETS)[],
    CLOTH_WORDS,
    'fx.cloth_add',
    (id) => ({
      preset: id,
      ...clothNeeds(id),
    }),
  );
  told('rope', Object.keys(ROPE_WORDS) as (keyof typeof ROPE_WORDS)[], ROPE_WORDS, 'fx.rope_add', (kind) => ({
    kind,
    from: '<{at: [x, y, z]} or {object, bone}>',
    ...(kind === 'BRIDGE' ? { to: '<{at: [x, y, z]}>' } : {}),
  }));
  told('soft', Object.keys(SOFT_WORDS) as (keyof typeof SOFT_WORDS)[], SOFT_WORDS, 'fx.soft_add', (kind) => ({
    object: '<object>',
    kind,
  }));
  for (const l of LOOK_PRESETS)
    add('look', l.id, l.label, l.description, 'grade colour color', 'look.apply_preset', {
      preset: l.id,
      target: 'film',
    });

  for (const g of SOUND_GENERATORS) {
    // speech and music have calls of their own
    if (g.id.startsWith('voice.') || g.id.startsWith('music.')) continue;
    const choices = soundParams(g)
      .filter((p) => p.options?.length)
      .map((p) => ({ param: p.name, options: p.options! }));
    add(
      'sound',
      g.id,
      g.label,
      `${g.label}: ${g.about}`,
      `${g.words} ${g.group}`,
      'sound.place',
      {
        generator: g.id,
        shot: '<shot>',
      },
      choices,
    );
  }
  add(
    'speech',
    'LINE',
    'spoken line',
    'Somebody says a line (sound.speak_script speaks the whole script)',
    'say says speak speaks talk tell whisper shout dialogue words voice',
    'sound.speak',
    { text: '<text>', role: '<role>', shot: '<shot>' },
  );
  told('speech', VOICE_NOISES, NOISE_WORDS, 'sound.speak', (noise) => ({
    noise,
    role: '<role>',
    shot: '<shot>',
  }));
  for (const id of MOODS)
    add('music', id, plain(id), `Score: ${MOOD_DATA[id].about}`, 'music score soundtrack', 'sound.score', {
      mood: id,
    });
  for (const id of STINGS)
    add('sting', id, plain(id), `Sting: ${STING_ABOUT[id]}`, 'music accent stinger', 'sound.place', {
      generator: 'music.sting',
      params: { kind: id },
      shot: '<shot>',
      align: 'ACCENT',
    });
  told('title', TITLE_PRESETS, TITLES, 'film.title', (preset) => ({
    preset,
    ...(preset === 'THE_END' ? {} : { text: '<text>' }),
  }));
  for (const [id, about, words, operator, params] of SETTINGS)
    add('setting', id, plain(id), about, words, operator, params);
  return out;
}

/** What is set at the render settings, a camera, a light, the world, the film: nothing to choose from there. */
const SETTINGS: readonly (readonly [
  id: string,
  about: string,
  words: string,
  operator: string,
  params: Record<string, unknown>,
])[] = [
  [
    'motion_blur',
    'What moves is smeared over the time the shutter is open: finished quality has it by itself, this gives it to drafts too',
    'blurry streaks shutter',
    'data.set_property',
    { kind: 'render', values: { use_motion_blur: true } },
  ],
  [
    'depth_of_field',
    'Sharp at one distance, soft before and behind it; the smaller the f-number, the softer',
    'blurry background foreground focus bokeh aperture',
    'camera.properties_set',
    { object: '<camera>', dof_use: true, dof_focus_object: '<object>', dof_aperture_fstop: 2 },
  ],
  [
    'soft_shadows',
    'The larger a lamp, the softer the edges of the shadows it throws',
    'shadow edge',
    'light.properties_set',
    { object: '<light>', shadow_soft_size: 0.5 },
  ],
  [
    'light_without_shadow',
    'A lamp that only lightens the dark side of something and throws no shadow',
    'fill brighten shadow',
    'light.properties_set',
    { object: '<light>', use_shadow: false },
  ],
  [
    'haze',
    'Air that takes the colour out of what is far away, thicker with the distance',
    'fog foggy mist misty distance air perspective',
    'world.mist_set',
    { distance: 80 },
  ],
  [
    'clouds',
    'Clouds in the sky, lit by its sun, that drift with the wind: white heaps, high towers, long banks, thin streaks, a grey lid, a storm',
    'cloudy overcast stormy sky weather heaps cirrus cumulus',
    'world.clouds_set',
    { kind: 'TOWERS', amount: 0.6 },
  ],
  ...(
    [
      [
        'rain_on_place',
        'RAIN',
        'It rains on a place: drops, wet streets, puddles that mirror, a grey sky',
        'rainy',
      ],
      [
        'after_rain',
        'AFTER_RAIN',
        'The place after the rain: wet stones and puddles that dry',
        'puddles wet',
      ],
      ['snowfall_on_place', 'SNOW', 'It snows on a place, and the snow settles', 'snowy winter'],
      ['snowed_in', 'SNOWED_IN', 'A place deep in snow under a clear sky', 'winter snowy white'],
    ] as const
  ).map(([id, kind, text, words]): (typeof SETTINGS)[number] => [
    id,
    text,
    `weather street roofs ${words}`,
    'set.weather',
    { kind, scene: '<scene>' },
  ]),
  [
    'light_pattern',
    'Light that falls in spots, stripes or as a picture: through leaves, branches, blinds, bars, a window, a church window, water, clouds, as stars, as the spots of a mirror ball',
    'gobo cookie dappled shadow venetian blinds stained glass caustics projector disco slats',
    'light.pattern_set',
    { object: 'Lamp', kind: 'LEAVES' },
  ],
  [
    'widescreen',
    'Black bars above and below: the shape of cinema pictures',
    'aspect ratio format shape letterbox bars cinemascope',
    'film.settings',
    { aspect: '2.39:1' },
  ],
  [
    'slow_motion',
    'A shot plays slower than it was animated (above 1 faster)',
    'speed fast time lapse',
    'film.shot',
    { shot: '<shot>', speed: 0.5 },
  ],
  [
    'freeze_frame',
    'A shot stands still at its end, for so many frames',
    'hold still pause',
    'film.shot',
    { shot: '<shot>', hold: 24 },
  ],
];

const WEIGHT = { name: 10, words: 6, kind: 6.5, about: 2 } as const;

let built: { all: Item[]; index: WordIndex<Item> } | null = null;

function library(): NonNullable<typeof built> {
  if (built) return built;
  const all = items();
  const index = new WordIndex(all, (item) => [
    [item.id.replace(/^(sfx|ambience)\./, ''), WEIGHT.name],
    [item.label, WEIGHT.name],
    [[item.words, ...(item.choices ?? []).flatMap((c) => c.options)].join(' '), WEIGHT.words],
    // whoever looks at something wants no colour grade
    [item.kind === 'look' ? 'grade grading' : item.kind, WEIGHT.kind],
    [item.about, WEIGHT.about],
  ]);
  return (built = { all, index });
}

/** The entry with the choice the words name put into its call: a cow among the farm animals. */
function chosen(item: Item, asked: readonly string[] = []): LibraryEntry {
  const { kind, id, about } = item;
  const use: FilmCall = { operator: item.use.operator, params: structuredClone(item.use.params) };
  const params: Record<string, unknown> = {};
  for (const c of item.choices ?? []) {
    const hit = c.options.find((o) =>
      searchWords(o).some((w) => spokenForms(w).some((f) => asked.includes(f))),
    );
    if (hit) params[c.param] = hit;
  }
  if (Object.keys(params).length) use.params.params = params;
  return { kind, id, about, use };
}

export interface LibrarySearch {
  /** What is looked for, in plain words: 'she waves', 'thunderstorm at night', 'cow'. */
  search?: string;
  kind?: LibraryKind;
  /** Most entries (default 12). */
  limit?: number;
}

export interface LibraryAnswer {
  /** The best first. */
  matches: LibraryEntry[];
  /** How many there are in all. */
  found: number;
  /** Without a search and a kind: what there is. */
  kinds?: { kind: LibraryKind; about: string; count: number; operator: string; examples: string[] }[];
}

/** Looks something ready-made up; without words it lists a kind, without a kind the kinds. */
export function filmLibrary(o: LibrarySearch = {}): LibraryAnswer {
  const { all, index } = library();
  const limit = Math.max(1, o.limit ?? 12);
  if (!o.search?.trim()) {
    const list = (kind: LibraryKind) => all.filter((e) => e.kind === kind);
    if (o.kind) {
      const mine = list(o.kind);
      return { matches: mine.slice(0, limit).map((e) => chosen(e)), found: mine.length };
    }
    const kinds = LIBRARY_KIND_NAMES.map((kind) => {
      const mine = list(kind);
      return {
        kind,
        about: LIBRARY_KINDS[kind],
        count: mine.length,
        operator: mine[0].use.operator,
        examples: mine.slice(0, 5).map((e) => e.id),
      };
    });
    return { matches: [], found: all.length, kinds };
  }
  const good = index.search(o.search, (e) => !o.kind || e.kind === o.kind).map((x) => x.item);
  let list = good;
  if (!o.kind && good.length > limit) {
    // several kinds answer most questions: none takes all the room
    const most = Math.max(3, Math.ceil(limit / 3));
    const taken = new Map<LibraryKind, number>();
    const first = new Set(
      good.filter((e) => {
        const n = taken.get(e.kind) ?? 0;
        taken.set(e.kind, n + 1);
        return n < most;
      }),
    );
    list = [...first, ...good.filter((e) => !first.has(e))];
  }
  const asked = askedWords(o.search).flatMap(spokenForms);
  return { matches: list.slice(0, limit).map((e) => chosen(e, asked)), found: good.length };
}

/** An entry the words name outright scores at least this: a rare word among those it is found by. */
const NAMED_SCORE = 6;

/**
 * The operators that bring in what the words name outright, the best first, with how well they do:
 * 'somebody waves' leads to action.apply, though nothing in its own description waves.
 */
export function libraryOperators(search: string): { operator: string; score: number }[] {
  const hits = library().index.search(search);
  const least = Math.max(NAMED_SCORE, (hits[0]?.score ?? 0) * 0.6);
  const best = new Map<string, number>();
  for (const { item, score } of hits)
    if (score >= least && !best.has(item.use.operator)) best.set(item.use.operator, score);
  return [...best].map(([operator, score]) => ({ operator, score }));
}
