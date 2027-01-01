import type { SoundSource } from './cue';

/*
 * The words of a script that are sounds: a horn, a knock, a door that slams, an owl, birds that sing. A
 * table of phrases, each with what makes its sound; a phrase that says that something is not heard has none.
 */

interface Said {
  what: string;
  re: RegExp;
  source: SoundSource | ((text: string) => SoundSource);
  gain?: number;
  /** Words with which the phrase means something else. */
  but?: RegExp;
  /** A later sentence with which it stops: nobody lets a telephone ring that is in his hand. */
  until?: RegExp;
  /** Seconds it goes on, of what has no end of its own: birds that sing, a fire that crackles. */
  lasts?: number;
}

const s = (generator: string, params: Record<string, unknown> = {}): SoundSource => ({ generator, params });
const door =
  (action: string, creak = 0.2) =>
  (text: string) =>
    s('sfx.door', {
      action,
      creak: /creak|old|rust/i.test(text) ? 0.8 : creak,
      kind: /car door/i.test(text)
        ? 'CAR'
        : /gate/i.test(text)
          ? 'GATE'
          : /iron|steel|metal|hatch/i.test(text)
            ? 'METAL'
            : /heavy|castle/i.test(text)
              ? 'HEAVY'
              : /cupboard|cabinet/i.test(text)
                ? 'CUPBOARD'
                : 'WOOD',
    });
const counted = (text: string, usual: number): number => {
  const words = ['zero', 'once', 'twice', 'three times', 'four times', 'five times', 'six times'];
  const n = words.findIndex((w, i) => i > 0 && new RegExp(`\\b${w}\\b`, 'i').test(text));
  return n > 0 ? n : usual;
};

/** The first that fits of each `what` counts. */
const SAID: readonly Said[] = [
  {
    what: 'horn',
    re: /\b(?:fog ?horns?|(?:boat|ship|ferry|steamer)(?:['’]s)? (?:horn|whistle)s?|horn .*(?:boat|ship))\b/i,
    source: s('sfx.horn', { kind: 'SHIP', times: 1, seconds: 2.4 }),
  },
  {
    what: 'train whistle',
    re: /\btrain(?:['’]s)? (?:whistles?|horn)\b/i,
    source: s('sfx.horn', { kind: 'STEAM_WHISTLE', seconds: 1.6 }),
  },
  {
    what: 'horn',
    re: /\b(?:car|truck|taxi|bus)(?:['’]s)? horns?\b|\bhonk\w*\b|\bhorn blares\b/i,
    source: (t) => s('sfx.horn', { kind: 'CAR', times: counted(t, 2), seconds: 0.4 }),
  },
  {
    what: 'knocking',
    re: /\bknock(?:s|ing)?\b(?! (?:over|down|out|him|her|it))/i,
    source: (t) => s('sfx.knock', { on: /glass|window/i.test(t) ? 'GLASS' : 'WOOD', knocks: counted(t, 3) }),
  },
  {
    what: 'door',
    re: /\b(?:door|gate|hatch|lid)\b[^.]*\b(?:slams?|bangs?|crash\w*)\b|\bslams?\b[^.]*\b(?:door|gate|hatch)\b/i,
    source: door('SLAM'),
  },
  {
    what: 'door',
    re: /\b(?:door|gate|hatch)\b[^.]*\b(?:opens?|creaks?|swings?|flies open)\b|\b(?:opens?|pushes open|unlocks?)\b[^.]*\b(?:door|gate|hatch)\b|\bsteps? (?:out of|through|in through) (?:the|a|an|her|his) (?:\w+ )?door\b/i,
    source: door('OPEN', 0.35),
  },
  {
    what: 'door',
    but: /\b(?:eyes?|mouth|fist|hands?|book|lid)\b/i,
    re: /\b(?:door|gate|hatch)\b[^.]*\b(?:closes?|shuts?|clicks?)\b|\b(?:closes?|shuts?|locks?)\b[^.]*\b(?:door|gate|hatch)\b/i,
    source: door('CLOSE'),
  },
  {
    what: 'telephone',
    re: /\b(?:tele)?phones?\b[^.]*\b(?:rings?|buzz\w*|vibrat\w*)\b/i,
    until:
      /\b(?:picks? (?:it |the (?:\w+ )?)?(?:tele)?(?:phone|receiver)? ?up|picks? up|answers?|lifts? the (?:receiver|phone)|stops? ringing)\b/i,
    source: (t) => s('sfx.phone', { kind: /mobile|cell|buzz|vibrat/i.test(t) ? 'MOBILE' : 'OLD', rings: 2 }),
  },
  { what: 'doorbell', re: /\bdoor ?bell\b/i, source: s('sfx.bell', { kind: 'DOORBELL', times: 1 }) },
  {
    what: 'alarm clock',
    re: /\balarm clock\b[^.]*\b(?:rings?|goes|shrills?)\b/i,
    source: s('sfx.alarm', { kind: 'CLOCK_BELL', seconds: 2.5 }),
  },
  {
    what: 'siren',
    re: /\bsirens?\b/i,
    but: /\b(?:sea|song|sings?|sing|mermaids?|temptress)\b/i,
    source: s('sfx.alarm', { kind: 'POLICE', seconds: 5 }),
    gain: -6,
  },
  {
    what: 'alarm',
    re: /\balarms?\b[^.]*\b(?:sounds?|rings?|blares?|goes off|shrieks?)\b/i,
    source: s('sfx.alarm', { kind: 'DIGITAL', seconds: 3 }),
  },
  {
    what: 'clock strikes',
    re: /\bclock\b[^.]*\b(?:strikes?|chimes?)\b/i,
    source: (t) => s('sfx.bell', { kind: 'TOWER_CLOCK', times: counted(t, 3) }),
  },
  {
    what: 'bell',
    but: /\b(?:bicycle|bike|elevator|lift)\b/i,
    re: /(?<!door )\bbells?\b[^.]*\b(?:rings?|tolls?|chimes?|jingles?)\b|\brings? (?:the|a) bell\b/i,
    source: (t) =>
      s('sfx.bell', {
        kind: /church|toll|tower/i.test(t)
          ? 'CHURCH'
          : /school/i.test(t)
            ? 'SCHOOL'
            : /cow/i.test(t)
              ? 'COW'
              : /shop/i.test(t)
                ? 'SHOP'
                : 'HAND',
        times: counted(t, 3),
      }),
  },
  {
    what: 'thunder',
    re: /\bthunder(?!cloud)\w*\b|\blightning (?:strikes|cracks|flashes)\b/i,
    source: (t) => s('sfx.thunder', { distance: /distant|far|rumbl/i.test(t) ? 0.75 : 0.25 }),
  },
  {
    what: 'explosion',
    re: /\bexplo(?:des?|sion)\b|\bblows? up\b/i,
    source: s('sfx.explosion', { kind: 'BLAST' }),
    gain: -4,
  },
  {
    what: 'glass breaks',
    re: /\b(?:glass|window|bottle|vase|mirror|lamp|cup|mug|plate|bowl|jar|jug)\b[^.]*\b(?:shatters?|breaks?|smash\w*)\b|\b(?:shatters?|breaks?|smash\w*) (?:the|a|an|his|her) (?:glass|window|bottle|vase|mirror|cup|mug|plate|bowl|jar|jug)\b|^(?:it|they|everything) (?:shatters?|breaks?|smash(?:es)?)\b|\b(?:breaks?|shatters?|smash(?:es)?) (?:in|into|to) (?:a (?:thousand|hundred) )?(?:pieces|shards|bits)\b/i,
    but: /\b(?:hearts?|silence|down|free|through|loose|ice)\b/i,
    source: (t) =>
      s('sfx.glass_break', {
        kind: /window|mirror/i.test(t) ? 'WINDOW' : /bottle/i.test(t) ? 'BOTTLE' : 'GLASS',
      }),
  },
  {
    what: 'beep',
    re: /\bbeep(?:s|ing)?\b/i,
    but: /\b(?:cars?|trucks?|lorry|taxis?|horns?|drivers?)\b/i,
    source: s('sfx.blip', { kind: 'NOTIFY' }),
  },
  {
    what: 'crash',
    re: /\bcrash(?:es|ing)?\b|\bcollapses into\b/i,
    but: /\b(?:waves?|surf|sea|breakers|thunder|cymbals?)\b|\bcrash(?:es|ed)? (?:out|on (?:the|his|her|a) (?:sofa|bed|couch))\b/i,
    source: s('sfx.debris', { material: 'WOOD', amount: 0.7, seconds: 1.8 }),
  },
  {
    what: 'splash',
    re: /\bsplash(?:es)?\b|\b(?:falls?|jumps?|dives?|plunges?|drops?) into the (?:water|sea|river|lake|pond|pool)\b/i,
    source: s('sfx.splash', { size: 0.6 }),
  },
  {
    what: 'gust',
    re: /\bwind (?:blows|gusts|slams|tears|rips|snuffs|puts|whistles|howls)\b|\bgust\b/i,
    source: s('sfx.whoosh', { size: 0.75, seconds: 2.4, peak: 0.4, tone: 0.05 }),
    gain: -6,
  },
  {
    what: 'switch',
    re: /\b(?:switch(?:es)?|turns?|flicks?|clicks?) (?:it |the \w+ (?:\w+ )?)?(?:on|off)\b|\b(?:light|lamp|bulb|beam)s?\b[^.]*\b(?:goe?s? out(?! (?:over|into|across|to|for))|dies|flickers?|snaps? (?:on|off)|comes? on)\b/i,
    source: s('sfx.switch', { kind: 'TOGGLE' }),
  },
  {
    what: 'car',
    re: /\b(?:car|taxi|truck|van|bus)\b[^.]*\b(?:passes|drives (?:by|past|off|away)|speeds|roars)\b/i,
    source: (t) =>
      s('sfx.engine', { vehicle: /truck|bus|van/i.test(t) ? 'TRUCK' : 'CAR', action: 'PASS', seconds: 5 }),
  },
  {
    what: 'engine',
    re: /\bengine\b[^.]*\b(?:starts?|roars?|coughs?|sputters?)\b|\bstarts? the (?:engine|car|motor)\b/i,
    source: s('sfx.engine', { vehicle: 'OLD_CAR', action: 'START', seconds: 4 }),
  },
  {
    what: 'train',
    re: /\btrain\b[^.]*\b(?:passes|arrives|pulls|roars|rattles|thunders)\b/i,
    source: s('sfx.train', { kind: 'STEAM', action: 'PASS', seconds: 8 }),
  },
  {
    what: 'rocket',
    re: /\brocket\b[^.]*\b(?:launch\w*|lifts? off|takes? off|ignites?|roars?)\b/i,
    source: s('sfx.rocket', { action: 'LAUNCH', seconds: 8 }),
    gain: -6,
  },
  {
    what: 'dog',
    re: /\bdogs?\b[^.]*\b(?:barks?|barking|howls?|growls?|whines?)\b|\bbark(?:s|ing)\b/i,
    source: (t) =>
      s('sfx.dog', {
        kind: /howl/i.test(t) ? 'HOWL' : /growl/i.test(t) ? 'GROWL' : /whin/i.test(t) ? 'WHINE' : 'BARK',
        times: counted(t, 2),
      }),
    gain: -3,
  },
  {
    what: 'cat',
    re: /\b(?:cat|kitten)\b[^.]*\b(?:meows?|purrs?|hisses)\b|\bmeows?\b/i,
    source: (t) => s('sfx.cat', { kind: /purr/i.test(t) ? 'PURR' : /hiss/i.test(t) ? 'HISS' : 'MEOW' }),
  },
  {
    what: 'owl',
    re: /\bowls?\b[^.]*\b(?:hoots?|calls?|cries|screech\w*)\b|\bhoot of an owl\b/i,
    source: s('sfx.owl', { far: 0.4 }),
  },
  { what: 'rooster', re: /\b(?:rooster|cock)\b[^.]*\bcrows?\b/i, source: s('sfx.bird', { kind: 'ROOSTER' }) },
  {
    what: 'gulls',
    re: /\b(?:sea)?gulls?\b[^.]*\b(?:cry|cries|scream\w*|calls?|screech\w*)\b/i,
    source: s('sfx.bird', { kind: 'SEAGULL', phrases: 2 }),
    gain: -4,
  },
  {
    what: 'crow',
    re: /\b(?:crow|raven)s?\b[^.]*\bcaws?\b/i,
    source: s('sfx.bird', { kind: 'CROW', phrases: 2 }),
  },
  {
    what: 'horse',
    re: /\bhorse\b[^.]*\b(?:neighs?|whinn\w+|snorts?)\b/i,
    source: (t) => s('sfx.horse', { kind: /snort/i.test(t) ? 'SNORT' : 'NEIGH' }),
  },
  {
    what: 'roar',
    re: /\b(?:dragon|monster|creature|bear|lion|beast|troll|giant)\b[^.]*\b(?:roars?|growls?|bellows?)\b/i,
    source: (t) => s('sfx.creature', { kind: /growl/i.test(t) ? 'GROWL' : 'ROAR' }),
    gain: -3,
  },
  {
    what: 'applause',
    re: /\bapplau\w+\b|\b(?:crowd|audience|everybody|everyone) (?:claps?|applauds?)\b/i,
    source: s('sfx.applause', { seconds: 5 }),
  },
  {
    what: 'crowd',
    re: /\b(?:crowd|audience|everybody|everyone|children)\b[^.]*\b(?:cheers?|laughs?|gasps?|boos?)\b/i,
    source: (t) =>
      s('sfx.crowd_reaction', {
        kind: /laugh/i.test(t) ? 'LAUGH' : /gasp/i.test(t) ? 'GASP' : /boo/i.test(t) ? 'BOO' : 'CHEER',
        children: /children/i.test(t) ? 1 : 0.2,
      }),
  },
  {
    what: 'magic',
    re: /\b(?:vanish(?:es)?|disappears?|appears?) in (?:a )?(?:puff|cloud)\b|\bpoof\b/i,
    source: s('sfx.magic', { kind: 'POOF' }),
  },
  {
    what: 'magic',
    but: /\binto (?:a|an) (?:[\w-]+ ){0,2}(?:street|road|lane|alley\w*|path|drive\w*|corridor|passage|tunnel|yard|square|room|field|wind|corner)\b/i,
    re: /\b(?:casts? a spell|spell|transforms? into|turns (?:him|her|it|them|\w+ )?into (?:a|an)\b|enchant\w*)\b/i,
    source: s('sfx.magic', { kind: 'TRANSFORM', seconds: 2.4 }),
  },
  {
    what: 'lights wake',
    re: /\b(?:lights|fireflies|stars|sparks|swarm)\b[^.]*\b(?:wakes?|rises?|stream in|winds? up|swirls?|fill|gather|dance|light up)\b/i,
    source: s('sfx.magic', { kind: 'SPARKLE', seconds: 3.5, pitch: 0.6 }),
    gain: -7,
  },
  { what: 'typing', re: /\btyp(?:es|ing)\b/i, source: s('sfx.typing', { kind: 'KEYBOARD', seconds: 3 }) },
  {
    what: 'writing',
    re: /\b(?:writes?|scribbles?|draws?) (?:on|in|a|the|down)\b/i,
    source: s('sfx.typing', { kind: 'PENCIL', seconds: 2.5 }),
  },
  {
    what: 'machine',
    re: /\b(?:machine|motor|gears?|clockwork)\b[^.]*\b(?:whirs?|hums?|rattles?|starts?|clanks?|grinds?)\b/i,
    source: s('sfx.machine', { kind: 'CONTRAPTION', seconds: 4 }),
    gain: -4,
  },
  {
    what: 'boat',
    re: /\bboat\b[^.]*\b(?:turns?|chugs?|motors?|glides?|comes?|approaches|sails?)\b/i,
    but: /\bturns? over\b/i,
    source: (t) =>
      s('sfx.boat', { kind: /row|oar/i.test(t) ? 'ROWING' : /sail/i.test(t) ? 'SAIL' : 'MOTOR', seconds: 6 }),
    gain: -4,
  },
  {
    what: 'kettle',
    re: /\bkettle\b[^.]*\b(?:whistl\w+|sings?|screams?|shrieks?|boils?)\b|\bwhistl\w+ (?:of )?(?:a |the )?kettle\b/i,
    source: s('sfx.kitchen', { kind: 'KETTLE', seconds: 4 }),
  },
  {
    what: 'boiling',
    re: /\b(?:soup|stew|water|pot|porridge|cauldron|potion)\b[^.]*\b(?:boils?|simmers?|bubbles?)\b/i,
    source: (t) =>
      s('sfx.bubbles', { kind: /cauldron|potion/i.test(t) ? 'CAULDRON' : 'BOILING', seconds: 5 }),
    gain: -3,
  },
  {
    what: 'sizzling',
    re: /\bsizzl\w+\b|\bfr(?:ies|ying)\b[^.]*\b(?:eggs?|bacon|fish|onions?|pancakes?|sausages?|pan)\b/i,
    source: s('sfx.kitchen', { kind: 'SIZZLE', seconds: 5 }),
    lasts: 5,
  },
  {
    what: 'pouring',
    re: /\bpours?\b[^.]*\b(?:into|tea|coffee|water|milk|wine|juice|soup)\b/i,
    source: (t) =>
      s('sfx.pour', {
        into: /cup|tea|coffee|mug/i.test(t) ? 'CUP' : /bucket/i.test(t) ? 'BUCKET' : 'GLASS',
        seconds: 2.2,
      }),
  },
  {
    what: 'whistling',
    re: /\bwhistles?\b|\bwhistling\b|\bwhistled\b/i,
    but: /\b(?:kettle|train|engine|locomotive|ship|boat|steam\w*|ferry|factory|wind|storm|draught|bullet|arrow|slide|past|by|blows?)\b/i,
    source: (t) =>
      s('sfx.whistle', {
        kind: /\b(?:tune|song|melody|to (?:him|her|them)sel(?:f|ves)|cheerful\w*|happily|along)\b/i.test(t)
          ? 'TUNE'
          : 'CALL',
      }),
  },
  {
    what: 'pea whistle',
    re: /\bblows?\b[^.]*\bwhistle\b/i,
    but: /\b(?:train|engine|ship|boat|steam\w*|whistles)\b/i,
    source: s('sfx.whistle', { kind: 'PEA' }),
  },
  {
    what: 'birds',
    re: /\b(?:birds?|sparrows?|blackbirds?|robins?|larks?|nightingales?)\b[^.]*\b(?:sings?|singing|chirps?|chirping|twitters?|twittering|tweets?|call(?:s|ing)?|chatter\w*)\b|\bbirdsong\b|\bdawn chorus\b/i,
    source: s('ambience.birds', { place: 'GARDEN', busy: 0.6 }),
    gain: 7,
    lasts: 9,
  },
  {
    what: 'crickets',
    re: /\b(?:crickets|cicadas|grasshoppers)\b(?![^.]*\b(?:jump|hop|sit)s?\b)/i,
    source: (t) =>
      s('ambience.crickets', {
        kind: /cicada/i.test(t) ? 'CICADAS' : /grasshopper/i.test(t) ? 'GRASSHOPPERS' : 'CRICKETS',
      }),
    gain: 5,
    lasts: 8,
  },
  {
    what: 'frogs',
    re: /\bfrogs?\b[^.]*\b(?:croaks?|croaking|calls?|sings?)\b/i,
    source: (t) => (/\bfrogs\b/i.test(t) ? s('sfx.frog', { croaks: 5 }) : s('sfx.frog', { croaks: 2 })),
  },
  {
    what: 'insect',
    re: /\b(?:bees?|wasps?|flies|fly|mosquito\w*|bumblebees?|dragonfl\w+)\b[^.]*\b(?:buzz\w*|hums?|humming|whines?|past|circles?)\b/i,
    source: (t) =>
      s('sfx.insect', {
        kind: /\b(?:bees|wasps|swarm)\b/i.test(t)
          ? 'SWARM'
          : /mosquito/i.test(t)
            ? 'MOSQUITO'
            : /dragonfl/i.test(t)
              ? 'DRAGONFLY'
              : /\b(?:fly|flies)\b(?=[^.]*\b(?:buzz|circles?))/i.test(t) && !/bee|wasp/i.test(t)
                ? 'FLY'
                : 'BEE',
        seconds: 4,
      }),
    lasts: 4,
  },
  {
    what: 'wolf',
    re: /\bwol(?:f|ves)\b[^.]*\bhowls?\b/i,
    source: s('sfx.dog', { kind: 'HOWL', times: 1, size: 0.85 }),
    gain: -2,
  },
  {
    what: 'farm animal',
    re: /\b(?:cows?|sheep|lambs?|goats?|pigs?|donkeys?)\b[^.]*\b(?:moos?|mooing|lows?|bleats?|bleating|baas?|oinks?|grunts?|squeals?|brays?|calls?)\b/i,
    source: (t) =>
      s('sfx.farm_animal', {
        kind: /cow/i.test(t)
          ? 'COW'
          : /sheep|lamb/i.test(t)
            ? 'SHEEP'
            : /goat/i.test(t)
              ? 'GOAT'
              : /pig/i.test(t)
                ? 'PIG'
                : 'DONKEY',
        times: 2,
      }),
  },
  {
    what: 'clock',
    re: /\b(?:clock|watch|bomb|timer)\b[^.]*\bticks?\b|\bticking (?:of (?:a|the) )?(?:clock|watch|bomb)\b/i,
    source: (t) =>
      s('sfx.clock', {
        kind: /watch|bomb|timer/i.test(t) ? 'WATCH' : /grandfather|tall/i.test(t) ? 'GRANDFATHER' : 'KITCHEN',
      }),
    gain: 10,
    lasts: 6,
  },
  {
    what: 'dripping',
    re: /\b(?:tap|faucet|water|ceiling|roof|pipe)\b[^.]*\bdrips?\b|\bdripping\b/i,
    source: (t) => s('sfx.drip', { into: /tap|faucet|sink/i.test(t) ? 'SINK' : 'WATER', drops: 4 }),
  },
  {
    what: 'jingle',
    re: /\b(?:keys?|coins?|chains?)\b[^.]*\b(?:jingles?|jangles?|rattles?|clinks?|falls?|drops?)\b|\b(?:drops?|jingles?|rattles?|shakes?) (?:(?:the|a|an|his|her|their|some|a bunch of) )?(?:keys|coins|chains?)\b/i,
    source: (t) =>
      s('sfx.jingle', { kind: /coin/i.test(t) ? 'COINS' : /chain/i.test(t) ? 'CHAIN' : 'KEYS', seconds: 1 }),
  },
  {
    what: 'glasses',
    re: /\bclinks?\b[^.]*\b(?:glasses|cups|mugs)\b|\b(?:glasses|cups|mugs)\b[^.]*\bclink\b/i,
    source: s('sfx.jingle', { kind: 'GLASSES', seconds: 0.8 }),
  },
  {
    what: 'dishes',
    re: /\b(?:dishes|plates|pots|pans|cutlery)\b[^.]*\b(?:clatters?|rattles?|clinks?)\b/i,
    source: s('sfx.jingle', { kind: 'DISHES', seconds: 1.4 }),
  },
  {
    what: 'baby',
    re: /\bbab(?:y|ies)\b[^.]*\b(?:cries|cry|crying|screams?|wails?)\b/i,
    source: s('voice.sound', { kind: 'CRY', pitch: 430, size: 0.55, strength: 0.7 }),
    gain: -2,
  },
  {
    what: 'aircraft',
    re: /\b(?:(?:air)?planes?|aeroplanes?|jets?|helicopters?)\b[^.]*\b(?:flies|fly|pass(?:es)?|roars?|overhead|lands?|takes? off|circles?|drones?)\b/i,
    source: (t) =>
      s('sfx.aircraft', {
        kind: /helicopter/i.test(t) ? 'HELICOPTER' : /\bjets?\b/i.test(t) ? 'JET' : 'PROPELLER',
        action: 'PASS',
        seconds: 7,
      }),
    gain: -4,
  },
  {
    what: 'fire',
    re: /\bfires?\b[^.]*\b(?:crackles?|crackling|roars?|burns?|blazes?)\b|\bcrackling (?:of (?:a|the) )?fire\b/i,
    source: (t) =>
      s('sfx.fire', { kind: /roar|blaze/i.test(t) ? 'BLAZE' : /camp/i.test(t) ? 'CAMPFIRE' : 'FIREPLACE' }),
    lasts: 9,
  },
  {
    what: 'creak',
    re: /\b(?:floor(?:board)?s?|boards?|stairs?|steps?|planks?|chair|bed|mast|roof|branch(?:es)?|trees?|ropes?|ice)\b[^.]*\b(?:creaks?|creaking|groans?)\b/i,
    source: (t) => s('sfx.creak', { material: /rope/i.test(t) ? 'ROPE' : 'WOOD', seconds: 1.4 }),
  },
  {
    what: 'gunshot',
    re: /\b(?:gun|rifle|pistol|revolver|musket)\b[^.]*\b(?:fires?|goes off|bangs?)\b|\bgun ?shots?\b|\bshots? (?:rings?|is fired|are fired)\b/i,
    source: (t) => s('sfx.explosion', { kind: 'BANG', size: 0.7, distance: FAR.test(t) ? 0.6 : 0.15 }),
    gain: -3,
  },
  {
    what: 'cannon',
    re: /\bcannons?\b[^.]*\b(?:fires?|booms?|roars?|thunders?)\b|\bfires? (?:the|a|an|his|her|their) cannons?\b/i,
    source: s('sfx.explosion', { kind: 'CANNON' }),
    gain: -3,
  },
  {
    what: 'waves',
    re: /\b(?:waves?|surf|breakers)\b[^.]*\b(?:crash|break|smash|pound|slam|hit|roll)(?:es|s)?\b/i,
    but: /\bwaves? (?:at|to|goodbye|back|his|her|a|from)\b/i,
    source: s('sfx.splash', { size: 0.95, spray: 0.9 }),
    gain: -4,
  },
  {
    what: 'mouse',
    re: /\bm(?:ouse|ice)\b[^.]*\bsqueaks?\b/i,
    source: (t) => s('sfx.squeak', { kind: 'MOUSE', count: counted(t, 2) }),
  },
  {
    what: 'snoring',
    re: /\b(?:snores?|snoring)\b/i,
    source: s('sfx.breath', { kind: 'SNORE', breaths: 3 }),
  },
  {
    what: 'sneeze',
    re: /\bsneezes?\b/i,
    source: (t) => s('sfx.mouth', { kind: 'SNEEZE', times: counted(t, 1) }),
  },
  {
    what: 'lift bell',
    re: /\b(?:elevator|lift)\b[^.]*\b(?:dings?|arrives|bell)\b/i,
    source: s('sfx.bell', { kind: 'DESK', times: 1 }),
  },
  {
    what: 'bicycle bell',
    re: /\b(?:bicycle|bike)\b[^.]*\bbell\b|\brings? (?:his|her|the) (?:bicycle|bike) bell\b/i,
    source: s('sfx.horn', { kind: 'BICYCLE', times: 1 }),
  },
  {
    what: 'footsteps',
    re: /\bfootsteps\b[^.]*\b(?:approach\w*|come|echo\w*|outside|above|upstairs|behind|near\w*|fade|die)\b|\bsound of footsteps\b|\bhears? footsteps\b/i,
    source: (t) =>
      s('sfx.footsteps', {
        surface: /snow/i.test(t) ? 'SNOW' : /gravel|path/i.test(t) ? 'GRAVEL' : 'WOOD',
        steps: 7,
      }),
  },
  {
    what: 'hammering',
    re: /\bhammers?\b[^.]*\b(?:nails?|on|away|at)\b|\bhammering\b/i,
    source: s('sfx.knock', { on: 'WOOD', with: 'HAMMER', knocks: 4 }),
  },
];

/** What is not near: quiet, dull and wide. */
export const FAR = /\b(?:far (?:off|away)|distant|in the distance|somewhere|from afar)\b/i;
/** Words right before a phrase, or in it, that say that it is not heard. */
const NOT =
  /\b(?:no|not|never|without|nobody|neither|nor|stop(?:s|ped)?|cease[sd]?|silent|(?:does|do|did|is|are|was|were|ca|could|wo|would)n['’]t)\b/i;

/** A sound a sentence names. */
export interface SaidSound {
  what: string;
  source: SoundSource;
  gain: number;
  far: boolean;
  /** Seconds it goes on, of what has no end of its own. */
  lasts?: number;
  /** A later sentence with which it stops. */
  until?: RegExp;
}

/** The sounds of a sentence. */
export function saidSounds(text: string): SaidSound[] {
  const out: SaidSound[] = [];
  for (const x of SAID) {
    const hit = x.re.exec(text);
    if (!hit || x.but?.test(text) || out.some((o) => o.what === x.what)) continue;
    // "no dog barks", "the phone does not ring"
    const before = text.slice(0, hit.index).split(/[,;:]/).pop()!.trim().split(/\s+/).slice(-2).join(' ');
    if (NOT.test(`${before} ${hit[0]}`)) continue;
    const source = typeof x.source === 'function' ? x.source(text) : x.source;
    out.push({
      what: x.what,
      source,
      gain: x.gain ?? 0,
      far: FAR.test(text),
      ...(x.lasts ? { lasts: x.lasts } : {}),
      ...(x.until ? { until: x.until } : {}),
    });
  }
  return out;
}
