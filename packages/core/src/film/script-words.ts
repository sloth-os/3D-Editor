import type { DeskFraming, DeskHeight, DeskMove } from '../doc/types';

/*
 * What the words of a script mean to someone who has to film it: which verb a sentence of action turns
 * on, how long it takes on screen, what in it is a sound, which words ask for a camera, and how long a
 * line takes to say. Word lists, not a grammar: they know the verbs screenplays use, in English; text in
 * other languages is timed by its length.
 */

/**
 * What a piece of action is, by its verb: LOOK (sees something), MOVE (goes somewhere), ENTER, EXIT,
 * HANDLE (does something with the hands), POSE (sits, turns), FACE (shows something), SPEAK, TOUCH
 * (two people), IMPACT (something happens at once), SOUND, WAIT, STATE (how things are).
 */
export const ACT_KINDS = [
  'LOOK',
  'MOVE',
  'ENTER',
  'EXIT',
  'HANDLE',
  'POSE',
  'FACE',
  'SPEAK',
  'TOUCH',
  'IMPACT',
  'SOUND',
  'WAIT',
  'STATE',
] as const;
export type ActKind = (typeof ACT_KINDS)[number];

/** Seconds a viewer needs for one action of a kind. */
export const ACT_SECONDS: Readonly<Record<ActKind, number>> = {
  LOOK: 1.6,
  MOVE: 2.6,
  ENTER: 2.4,
  EXIT: 2,
  HANDLE: 1.9,
  POSE: 1.7,
  FACE: 1.4,
  SPEAK: 1.6,
  TOUCH: 2.2,
  IMPACT: 0.9,
  SOUND: 1,
  WAIT: 1.8,
  STATE: 2.2,
};

const VERBS: Readonly<Record<Exclude<ActKind, 'STATE' | 'WAIT'>, string>> = {
  LOOK:
    'look see watch stare gaze glance notice spot peer peek search examine study read observe scan squint ' +
    'discover find recognize recognise inspect check admire point spy marvel survey witness',
  MOVE:
    'walk run go come cross climb jump leap fly crawl march race rush hurry wander stroll drive ride swim float ' +
    'drift follow chase approach step stagger limp dash sprint skip hop tiptoe sneak creep slide roll gallop trot ' +
    'sail soar descend ascend head move circle dance travel pass paddle row skate trudge stride wade plod scurry ' +
    'scamper dart bolt speed glide spin tumble land dive slip balance pace shuffle back hike pedal steer reverse sink ' +
    'bounce charge dodge hover jog join lunge meet plunge retreat roam scramble stomp strut stumble swerve wobble ' +
    'saunter amble hobble swagger totter lumber slog slink prowl waddle prance shamble lurch',
  ENTER: 'enter arrive appear emerge return',
  EXIT: 'exit leave depart disappear vanish flee escape',
  HANDLE:
    'take pick grab hold lift open close shut put place set lay pull push press throw catch drop give hand offer ' +
    'pour drink eat cook cut write draw paint type light switch wipe wash fold tie build fix hammer unwrap unlock ' +
    'lock knock carry drag touch tap dig plant sweep wrap pack fill empty tear pluck reach play feed brush mix stir ' +
    'bake sew load unload show wave use tug wind screw polish clean hide bring fetch squeeze toss scoop dip unfold ' +
    'untie attach hang shake raise lower remove drape hoist unpack balance aim swing bite chew sip lick blow clear peel spread knit fan ' +
    'stroke pet comb button zip shovel hand help warm guide nudge mend repair saw carve chop sharpen bury clap clench ' +
    'clutch collect cradle dump exchange extend fiddle flick flip fumble gather gesture grip heave hurl juggle kick ' +
    'mop nibble pat pinch poke prepare punch release rip rub rummage salute scrape scratch scribble scrub shove slap ' +
    'snatch spill steal struggle stuff swipe taste tidy tighten tilt tuck twist unroll unscrew wring yank',
  POSE:
    'sit stand lie kneel crouch bend lean wake sleep stretch bow turn settle curl straighten rest slump perch duck ' +
    'rise stop halt doze nap squat recline huddle brace cling cower die faint flap pray recoil squirm stoop twirl wag ' +
    'whirl wiggle',
  FACE:
    'smile laugh cry weep frown grin sigh gasp blush nod blink shrug hesitate freeze wince swallow tremble shiver ' +
    'beam sob yawn pout scowl wink think realize realise remember relax breathe listen gulp chuckle giggle sniff ' +
    'flinch glare ponder consider grimace smirk hope wonder cough decide exhale hear ignore inhale react sneeze',
  SPEAK:
    'whisper shout call sing hum say ask talk chat scream yell mutter murmur answer reply speak cheer explain greet ' +
    'mumble plead tease tell thank warn welcome yelp',
  TOUCH: 'hug embrace kiss comfort cuddle tickle fight wrestle',
  IMPACT:
    'crash explode burst break shatter slam bang hit snap collapse fall crack erupt flash smash collide trip topple ' +
    'splinter splash bump pop strike',
  SOUND:
    'ring sound honk whistle howl roar creak buzz beep boom thud click chime toll hoot bark meow chirp croak rumble ' +
    'hiss squeak clang tick blare wail growl snore crunch clatter crackle echo gurgle jingle patter rattle sizzle',
};

/** How things are: no verb of these makes an action. */
const STATES =
  'be have wear seem contain surround cover shine glow glitter sparkle gleam loom flicker rain snow burn smoke sway ' +
  'lead belong consist begin start continue keep try want need become remain stay grow rock bob flutter ' +
  'tower shimmer fade darken brighten dominate sprawl billow blaze dangle dim drip droop melt pulse ripple stream ' +
  'stutter swell swirl thicken throb trickle';

const KIND_OF = new Map<string, ActKind>();
for (const w of STATES.split(' ')) KIND_OF.set(w, 'STATE');
for (const [kind, words] of Object.entries(VERBS))
  for (const w of words.split(' ')) if (!KIND_OF.has(w)) KIND_OF.set(w, kind as ActKind);
for (const w of ['wait', 'pause', 'linger']) KIND_OF.set(w, 'WAIT');

const IRREGULAR: Readonly<Record<string, string>> = {
  is: 'be',
  are: 'be',
  was: 'be',
  were: 'be',
  has: 'have',
  goes: 'go',
  went: 'go',
  lying: 'lie',
  tying: 'tie',
  dying: 'die',
  gone: 'go',
};

type VerbForm = 'BASE' | 'S' | 'ING';

/** The verb a word is a form of, with its form; null when it is none the lists know. */
function verbOf(word: string): { base: string; form: VerbForm } | null {
  if (IRREGULAR[word]) return { base: IRREGULAR[word], form: word.endsWith('ing') ? 'ING' : 'S' };
  if (KIND_OF.has(word)) return { base: word, form: 'BASE' };
  const tries: [RegExp, string, VerbForm][] = [
    [/ies$/, 'y', 'S'],
    [/s$/, '', 'S'],
    [/es$/, '', 'S'],
    [/ing$/, '', 'ING'],
    [/ing$/, 'e', 'ING'],
    [/([bdglmnprt])\1ing$/, '$1', 'ING'],
  ];
  for (const [end, by, form] of tries) {
    if (!end.test(word)) continue;
    const base = word.replace(end, by);
    if (KIND_OF.has(base)) return { base, form };
  }
  return null;
}

/** After one of these a word is a noun: 'her hands', 'the light', 'with one look'. */
const BEFORE_NOUN = new Set(
  (
    'a an the his her their its my your our this that these those of in on at by with from for some no any every each ' +
    'one two three four five six ten several many few another other into onto under over behind beside'
  ).split(' '),
);
/** After one of these a bare verb is a verb. */
const BEFORE_VERB = new Set(
  'to they both all we you i and then not never suddenly slowly quickly still just people children men women others help helps'.split(
    ' ',
  ),
);
/** Weather, light and the like: what they do is how the place is. */
const SURROUNDINGS = new Set(
  (
    'snow rain leaves night dusk dawn darkness fog mist sun moon wind waves water clouds dust light lights smoke music ' +
    'silence sea stars fire flames shadow shadows sunlight moonlight daylight sky storm tide river stream grass'
  ).split(' '),
);

/** Whether a noun is weather, light or the like: what it does is how the place is. */
export const isSurrounding = (noun: string): boolean => SURROUNDINGS.has(noun.toLowerCase());

/** A verb of a sentence: which word it is, and what kind of action it makes. */
export interface ScriptVerb {
  /** Place among the sentence's words. */
  at: number;
  base: string;
  kind: ActKind;
}

/** Things that move by themselves, and so are no characters when they arrive or pass. */
const MOVING_THINGS = new Set(
  (
    'car cars train bus truck van boat ship plane airplane helicopter rocket spaceship bicycle bike motorbike taxi cab ' +
    'tram subway ferry balloon ball kite cart sled wagon carriage tractor elevator lift door doors gate curtain ' +
    'window leaf leaves feather paper letter stone rock rocks tree trees branch wave waves cloud clouds fog mist smoke ' +
    'snow rain light lights lightning shadow shadows sun moon stars wind river water sea fire flame flames dust ' +
    'machine drone satellite comet meteor arrow bullet'
  ).split(' '),
);

/** Whether a noun names something that moves without being alive. */
export function isMovingThing(noun: string): boolean {
  return MOVING_THINGS.has(noun.toLowerCase());
}

/** Those a script may call by what they are, with an article: 'A ROBOT sits by the door'. */
const BEINGS = new Set(
  (
    'man woman men women boy girl child children kid baby toddler teenager lady gentleman figure stranger somebody ' +
    'king queen prince princess knight wizard witch fairy elf dwarf giant troll ogre goblin ghost spirit angel demon ' +
    'monster dragon robot android alien astronaut clown pirate captain sailor soldier guard officer detective spy agent ' +
    'thief burglar robber judge lawyer mayor president priest monk nun doctor nurse patient teacher professor scientist ' +
    'inventor student pupil farmer gardener shepherd baker butcher smith tailor shoemaker clockmaker carpenter ' +
    'plumber mechanic engineer builder worker miner hunter keeper shopkeeper seller vendor cashier clerk barber ' +
    'waiter waitress driver pilot conductor cook chef maid butler servant messenger beggar traveller traveler ' +
    'passenger tourist visitor guest customer neighbour neighbor friend singer dancer actor actress musician painter ' +
    'writer runner rider cyclist hiker climber swimmer diver skater skier player hero heroine villain brother sister ' +
    'mother father mum mom dad son daughter uncle aunt grandmother grandfather grandma grandpa granny twin bride groom ' +
    'widow orphan puppy dog wolf fox hound cat kitten lion tiger monkey ape elephant pony foal horse donkey cow bull ' +
    'sheep lamb goat pig piglet deer fawn moose bear bird gull crow raven owl eagle duck goose swan hen rooster ' +
    'mouse rat rabbit hare squirrel hedgehog badger fish whale dolphin octopus crab snail frog toad turtle snake ' +
    'lizard bee beetle butterfly spider ant creature animal scarecrow snowman puppet doll'
  ).split(' '),
);

/** Whether a noun names a living being, or one that plays one. */
export function isBeing(noun: string): boolean {
  const w = noun.toLowerCase();
  return BEINGS.has(w) || (w.endsWith('s') && BEINGS.has(w.slice(0, -1))) || /.(?:wo)?m[ae]n$/.test(w);
}

/** Of the kinds of action that things have a part in too, what only the living do. */
const LIVELY = new Set(
  (
    'walk run climb jump leap crawl march rush hurry wander stroll swim chase stagger limp dash sprint skip hop ' +
    'tiptoe sneak creep trot gallop dance paddle row skate trudge stride wade plod scurry scamper dart shuffle hike ' +
    'saunter amble hobble swagger totter lumber slog slink prowl waddle prance shamble lurch ' +
    'pedal ride steer take pick grab lift put place set push pull throw catch give offer pour drink eat cook cut write ' +
    'draw paint type wipe wash fold tie build fix hammer unwrap unlock lock knock carry drag dig plant wrap pack ' +
    'reach feed brush mix stir bake sew load unload tug polish clean bring fetch squeeze toss scoop dip unfold untie ' +
    'attach remove drape hoist unpack aim bite chew sip lick peel knit stroke pet comb button zip shovel help guide ' +
    'nudge mend repair saw carve chop sharpen kneel crouch bow wake sleep slump squat recline huddle doze nap duck ' +
    'enter exit flee escape bury clap clench clutch collect cower cradle dodge exchange faint fiddle fumble gather ' +
    'gesture grip heave hurl jog join juggle kick lunge mop nibble pat pinch poke pray prepare punch retreat rub ' +
    'rummage salute scramble scribble scrub shove slap snatch squirm steal stomp stoop strut struggle stuff stumble ' +
    'swipe taste tidy tuck twirl unroll unscrew wring yank'
  ).split(' '),
);
/** … and of the others, what a sign, a lamp or a kettle does as well. */
const LIFELESS = new Set(
  'read find say sing call face point see blink tremble shiver relax breathe beam tell warn react'.split(' '),
);

/** Whether a verb tells that who does it is alive: a man looks and walks, a lamp only stands there. */
export function isLively(v: { base: string; kind: ActKind }): boolean {
  if (['LOOK', 'FACE', 'SPEAK', 'TOUCH'].includes(v.kind)) return !LIFELESS.has(v.base);
  return LIVELY.has(v.base);
}

/** Parts of a body: what they do, their owner does. */
const FACE_PARTS =
  /^(?:eyes?|face|mouth|lips?|eyebrows?|brows?|nose|cheeks?|throat|head|smile|ears?|jaw|heart|breath)$/;
const HAND_PARTS = /^(?:hands?|fingers?|thumb|fist|arms?|paws?)$/;
const OTHER_PARTS = /^(?:legs?|knees?|foot|feet|toes?|shoulders?)$/;
export type BodyPart = 'FACE' | 'HANDLE' | 'POSE';

/** The kind of action a part of the body stands for, null when the noun is none. */
export function bodyPart(noun: string): BodyPart | null {
  const n = noun.toLowerCase();
  return FACE_PARTS.test(n) ? 'FACE' : HAND_PARTS.test(n) ? 'HANDLE' : OTHER_PARTS.test(n) ? 'POSE' : null;
}

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;

/** The words of a text, as written, with their places. */
export function scriptWords(text: string): { word: string; at: number }[] {
  return [...text.matchAll(WORD)].map((m) => ({ word: m[0], at: m.index }));
}

/** What somebody is that one sees them do, and what shows in a face. */
const IS_POSE = /^(?:asleep|awake|alone)$/;
const IS_FACE =
  /^(?:sad|happy|angry|afraid|scared|frightened|nervous|bored|tired|exhausted|puzzled|surprised|astonished|worried|proud|excited|shocked|confused|delighted|relieved|ashamed|lonely)$/;
const VERY = /^(?:still|already|fast|sound|very|so|too|quite|really|almost|all|now|a|bit|little)$/;

/** What a hand, a wing or a stone is called looks like a verb: 'Her small hands hold the cup'. */
const STARTS_NOUN = /^(?:an?|the|his|her|their|its|my|our|your|these|those|two|three|four|five|many|some)$/;
/** Verbs that take another word of the lists as what they do ('takes hold', 'helps carry'), and words after a verb. */
const LIGHT_VERB =
  /^(?:is|was|takes|gives|keeps|makes|lets|helps|goes|comes|gets|holds|stands|sits|lies|stops|has|plays)$/;
const NO_VERB_HERE = /^(?:open|close|clear|empty|clean|warm|light|back|head|hand|help|still)$/;

/** Verbs that are more often how something is when they begin a sentence, and what follows a command. */
const LIKE_ADJECTIVE =
  /^(?:open|close|clear|empty|clean|warm|light|dry|still|back|slow|slip|cross|rest|head|like|chill|cool)$/;
const AFTER_COMMAND =
  /^(?:an?|the|his|her|their|its|my|our|your|it|them|him|me|us|up|down|in|out|on|off|to|at|over|with|for|and)$/;

/** Verbs that are names of things more often: only right after who does it. */
const RARE_VERBS: Readonly<Record<string, ActKind>> = {
  face: 'POSE',
  eye: 'LOOK',
  edge: 'MOVE',
  inch: 'MOVE',
  count: 'SPEAK',
  wheel: 'MOVE',
  gape: 'LOOK',
};
const OBJECT_NEXT =
  /^(?:an?|the|his|her|their|its|my|our|your|one|two|three|some|another|this|that|it|them)$/;
const WAY_NEXT =
  /^(?:to|into|toward|towards|across|along|through|past|onto|out|away|around|round|over|forward|forwards|after|off)$/;

/** What kind of action an unknown verb makes, by the word after it. */
function guessKind(base: string, next: string): ActKind {
  return (
    RARE_VERBS[base] ??
    (OBJECT_NEXT.test(next) ? 'HANDLE' : next === 'at' ? 'LOOK' : WAY_NEXT.test(next) ? 'MOVE' : 'POSE')
  );
}

const THIRD_PERSON = /^[a-z]{2,}[^siu\W]s$/;
const NO_VERB =
  /^(?:always|sometimes|perhaps|besides|towards|afterwards|upstairs|downstairs|across|yes|this|as)$/;

/**
 * The verb right after who does something when the lists do not know it: 'Mira waters the plants', 'They huddle'.
 * `at` is the word after the name; with `several` it stands without its s.
 */
export function unknownVerb(sentence: string, at: number, several = false): ScriptVerb | null {
  const words = scriptWords(sentence);
  const low = (i: number): string => words[i]?.word.toLowerCase() ?? '';
  const bracket = inBrackets(sentence, words);
  let i = at;
  while (bracket[i] || /^\w+ly$|^(?:now|then|still|also|just|again|both|all)$/.test(low(i))) i++;
  // nothing but blanks and brackets between them: after a comma it tells who it is
  const from = at > 0 ? words[at - 1].at + words[at - 1].word.length : 0;
  if (!words[i] || /[,;:–—-]/.test(sentence.slice(from, words[i].at).replace(/\([^()]*\)/g, ''))) return null;
  const w = low(i);
  const own = words[i].word === w && !verbOf(w) && !NO_VERB.test(w);
  if (!own) return null;
  if (THIRD_PERSON.test(w)) {
    const base = w
      .replace(/(?<=ch|sh|x|z|s)es$/, '')
      .replace(/ies$/, 'y')
      .replace(/s$/, '');
    return { at: i, base, kind: guessKind(base, low(i + 1)) };
  }
  const after = low(i + 1);
  if (several && /^[a-z]{3,}$/.test(w) && !/(?:ed|ing|ly)$/.test(w) && !SMALL_WORDS.has(w))
    if (!after || OBJECT_NEXT.test(after) || WAY_NEXT.test(after) || /^(?:in|on|at|by|with|and)$/.test(after))
      return { at: i, base: w, kind: guessKind(w, after) };
  return null;
}

const SMALL_WORDS = new Set(
  (
    'and but the with who whom whose that which are were have had not for from into onto over under behind beside ' +
    'between near next alone together inside outside here there too very down'
  ).split(' '),
);

const NOT = /^(?:not|never|cannot|can't|don't|doesn't|didn't|without|no|nobody|nothing|hardly|barely)$/;

/** Which words of a sentence stand in brackets. */
function inBrackets(sentence: string, words: readonly { at: number }[]): boolean[] {
  const spans = sentence.includes('(')
    ? [...sentence.matchAll(/\([^)]*\)/g)].map((m) => [m.index, m.index + m[0].length])
    : [];
  return words.map((w) => spans.some(([from, to]) => w.at > from && w.at < to));
}

/** What one does with hands, which are no verb then. */
const WITH_HANDS: ReadonlySet<string> = new Set(
  'shake hold join clap raise wave wring rub take fold lift clasp wash lower'.split(' '),
);

/** The verbs of a sentence of action, in order. */
export function actionVerbs(sentence: string): ScriptVerb[] {
  const parts = scriptWords(sentence);
  const words = parts.map((w) => w.word.toLowerCase().replace(/’/g, "'"));
  const at = (i: number): number => parts[i].at;
  // 'IDA (8, in a red coat) walks': what stands in brackets is no action
  const bracket = inBrackets(sentence, parts);
  const out: ScriptVerb[] = [];
  // 'Her small hands hold the cup': the first of them is what holds
  const names = (i: number): boolean =>
    !out.length &&
    i > 0 &&
    i < 4 &&
    STARTS_NOUN.test(words[0]) &&
    verbOf(words[i])?.form === 'S' &&
    !LIGHT_VERB.test(words[i]) &&
    verbOf(words[i + 1] ?? '')?.form === 'BASE' &&
    !NO_VERB_HERE.test(words[i + 1]);
  /** Whether a word that looks like a verb is a noun where it stands: 'the lights rise', 'Lights stream in'. */
  const noun = (i: number): boolean =>
    names(i) || BEFORE_NOUN.has(words[i - 1] ?? '') || (!i && SURROUNDINGS.has(words[0]));
  words.forEach((w, i) => {
    const v = bracket[i] ? null : verbOf(w);
    if (!v || names(i)) return;
    // 'Warm light grows', but 'Open the door'
    if (!i && LIKE_ADJECTIVE.test(w) && words.length > 1 && !AFTER_COMMAND.test(words[1])) return;
    let p = i - 1;
    while (p >= 0 && bracket[p]) p--;
    const before = words[p] ?? '';
    const next = words[i + 1] ?? '';
    if (BEFORE_NOUN.has(before) || before.endsWith("'s") || (!i && SURROUNDINGS.has(w))) return;
    // 'shake hands', 'hold hands'
    if (w === 'hands' && WITH_HANDS.has(verbOf(before)?.base ?? '')) return;
    // the last thing of a list ('ropes, buoys and glass floats')
    if (
      v.form === 'S' &&
      !out.length &&
      i === words.length - 1 &&
      words.slice(Math.max(0, i - 3), i).includes('and') &&
      !/^(?:he|she|it|who)$/.test(before)
    )
      return;
    if (
      v.form === 'BASE' &&
      !BEFORE_VERB.has(before) &&
      !(before.endsWith('s') && (!verbOf(before) || noun(p)))
    ) {
      // it can begin the sentence ('Look.'), or tell what several do ('Mila and Otto watch')
      if (i > 0 && !NOT.test(before) && !(!out.length && words.slice(0, p).includes('and'))) return;
    }
    let kind = KIND_OF.get(v.base)!;
    const after = words.slice(i + 1, i + 5);
    // 'ANNA helps carry the crate'
    if (v.base === 'help' && verbOf(next)?.form === 'BASE') return;
    if (SURROUNDINGS.has(before) && kind !== 'SOUND' && (kind !== 'IMPACT' || v.base === 'fall'))
      kind = 'STATE';
    else if (v.base === 'strike' && /^(?:clock|bell|gong)$/.test(before)) kind = 'SOUND';
    else if (/^(?:jump|leap|hop|bounce)$/.test(v.base) && (next === 'up' || !next)) kind = 'POSE';
    else if (kind === 'MOVE' && /^(?:in|into|inside)$/.test(next)) kind = 'ENTER';
    else if (kind === 'MOVE' && /^(?:out|away|off|outside)$/.test(next)) kind = 'EXIT';
    else if (kind === 'LOOK' && next === 'like') kind = 'STATE';
    else if (v.base === 'turn' && /^(?:the|a|an|it|on|off)$/.test(next)) kind = 'HANDLE';
    else if (v.base === 'turn' && /^towards?$|^to$/.test(next) && STARTS_NOUN.test(words[i + 2] ?? ''))
      kind = 'LOOK';
    else if (v.base === 'gather' && /^(?:around|round|by|near|in|at|on)$/.test(next)) kind = 'MOVE';
    else if (v.base === 'fall' && next === 'asleep') kind = 'POSE';
    else if (v.base === 'be') {
      const how = after.find((x) => !VERY.test(x)) ?? '';
      if (IS_POSE.test(how)) kind = 'POSE';
      else if (IS_FACE.test(how)) kind = 'FACE';
    } else if (/^(?:his|her|their|its)$/.test(next) && after.slice(1, 3).some((x) => FACE_PARTS.test(x)))
      kind = 'FACE';
    if (words.slice(Math.max(0, i - 2), i).some((x) => NOT.test(x))) {
      // 'He does not move', 'She does not look up': seen, but nothing to follow
      if (before === 'without') return;
      kind = kind === 'LOOK' ? 'POSE' : 'WAIT';
    }
    // 'The beam sputters, flickers and dies': what stands before it in a row with it is a verb too
    if (!out.length && v.form === 'S') {
      const row: ScriptVerb[] = [];
      for (let k = i; k > 1; k--) {
        const gap = sentence.slice(at(k - 1) + words[k - 1].length, at(k));
        const x = words[k - 1];
        if (!/^\s*,\s*$/.test(gap) || !THIRD_PERSON.test(x) || NO_VERB.test(x) || PLACE_WORD.test(words[0]))
          break;
        if (BEFORE_NOUN.has(words[k - 2])) break;
        row.unshift({ at: k - 1, base: x.slice(0, -1), kind: 'STATE' });
      }
      out.push(...row);
    }
    out.push({ at: i, base: v.base, kind });
  });
  // a hand on somebody's shoulder, somebody's hand taken
  if (
    /\b(?:hand|arm)s? (?:on|around|round|over) (?:his|her|their|[\p{L}]+['’]s)\b/iu.test(sentence) ||
    /\b(?:takes?|holds?|shakes?|squeezes?) (?:his|her|each other['’]s|[\p{L}]+['’]s) hands?\b/iu.test(
      sentence,
    )
  )
    for (const v of out) if (v.kind === 'HANDLE') v.kind = 'TOUCH';
  if (/\b(?:says?|speaks?) (?:nothing|a word|anything)\b/i.test(sentence))
    for (const v of out) if (v.kind === 'SPEAK') v.kind = 'WAIT';
  return out;
}

/** A sentence that begins with where something is. */
const PLACE_WORD =
  /^(?:on|in|at|under|beneath|behind|beside|near|by|above|below|between|among|against|over|around|through|across|along|inside|outside|from|down|up|beyond|atop)$/;

/** Whether a text begins with where something is, and not with what it is: 'On the table'. */
export const beginsWithPlace = (text: string): boolean =>
  PLACE_WORD.test(scriptWords(text)[0]?.word.toLowerCase() ?? '');

/** What a thing of the script is: 'the great dark lamp by the door' is a lamp. */
export function headNoun(text: string): string {
  const own = text.split(/\s+(?:of|with|by|at|on|in|from|behind|under|next to|full of)\s+/i)[0];
  const words = own
    .replace(/[^\p{L}\p{N}'’ -]+/gu, ' ')
    .trim()
    .split(/\s+/);
  return (words[words.length - 1] ?? text).replace(/['’]s$/, '');
}

/** What a thing is part of: the great lamp of 'the glass of the great lamp'; null for a glass of water. */
export const wholeOf = (text: string): string | null =>
  /\sof\s+((?:the|his|her|its|their|our|your|my|this|that)\s.+)$/i.exec(text)?.[1] ?? null;

const NO_THING =
  /^(?:silence|darkness|quiet|pause|beat|moment|night|day|morning|evening|afternoon|dawn|dusk|year|hour|minute|second|week|while|sound|noise|voice|knock|smell|breath|nothing|kitchen|room|street)s?$/;

/** What a sentence without a verb shows: 'a small boat' of 'Between the waves, a small boat with a red lantern.' */
export function shownThing(sentence: string): string {
  const parts = sentence.replace(/[.!?…]+["”'’)\]]*$/, '').split(/\s*[,;:–—]\s*/);
  while (
    parts.length > 1 &&
    (beginsWithPlace(parts[0]) || /^(?:far|then|now|there|suddenly|and)\b/i.test(parts[0]))
  )
    parts.shift();
  const m =
    /^(?:an?|the|one|another|his|her|their|its|two|three|four|five|hundreds of|thousands of)\s+[^,]+$/i.exec(
      parts[0],
    );
  if (!m) return '';
  const words = scriptWords(m[0]);
  let n = 1;
  while (
    n < words.length &&
    !PLACE_WORD.test(words[n].word.toLowerCase()) &&
    !/^(?:with|without|that|which|who|where|and|as|like)$/i.test(words[n].word)
  )
    n++;
  const end = words[n - 1];
  if (n < 2 || NO_THING.test(end.word.toLowerCase())) return '';
  return m[0].slice(0, end.at + end.word.length);
}

const NO_OBJECT =
  /^(?:and|but|while|as|who|which|that|then|so|because|until|when|again|back|away|from|with|without|behind|under|beneath|above|below|beside|between|before|against|near|by|like)$/;
const LEADS =
  /^(?:at|to|toward|towards|up|down|out|in|into|on|onto|over|through|off|around|round|across|along|after|past|for)$/;

/** What a verb acts on: 'the paper boat' of 'He looks down at the paper boat.', '' without. */
export function verbObject(sentence: string, verb: ScriptVerb): string {
  const words = scriptWords(sentence);
  let i = verb.at + 1;
  while (i < words.length && (LEADS.test(words[i].word.toLowerCase()) || /^of$/i.test(words[i].word))) i++;
  // 'takes hold of the rope'
  if (/^hold$/i.test(words[i]?.word ?? '') && /^of$/i.test(words[i + 1]?.word ?? '')) i += 2;
  const from = i;
  // 'The beam stutters, flickers and dies'
  if (words[i] && /[,;:–—]/.test(sentence.slice(words[verb.at].at, words[i].at))) return '';
  for (; i < words.length && i < from + 6; i++) {
    const w = words[i].word.toLowerCase();
    if (NO_OBJECT.test(w) || (i > from && LEADS.test(w))) break;
    // a comma or a dash ends it
    const gap = i > from ? sentence.slice(words[i - 1].at + words[i - 1].word.length, words[i].at) : '';
    if (gap.trim() && !/^['’-]$/.test(gap.trim())) break;
  }
  if (i === from) return '';
  const last = words[i - 1];
  const text = sentence.slice(words[from].at, last.at + last.word.length);
  return /^(?:it|him|her|them|me|us|himself|herself|itself|themselves|each other|one another|\w+ly|open|closed|shut|still|awake|asleep|ready|free|loose|apart|together|alone|there|here|home|everything|nothing|something)$/i.test(
    text,
  )
    ? ''
    : text;
}

/** Words that say that somebody or something is there, and not who or what. */
const WHOEVER = /^(?:(?:some|any|every|no)(?:thing|body|one)|no one)\b/i;
/** Where that is, when it can be seen: 'in the yard' is all of the place. */
const SEEN_THERE =
  /^(?:at|on|under|beneath|behind|beside|near|by|above|below|against|over|from|through|inside|beyond)$/i;

/**
 * What a picture can show of something the script does not name: 'Something scratches at the door' the door, 'Someone
 * laughs outside' nothing (''). Null when the sentence says who or what it is about.
 */
export function shownOfWhoever(sentence: string, subject: string): string | null {
  if (!WHOEVER.test(subject)) return null;
  const words = scriptWords(sentence);
  for (let i = 1; i < words.length - 1; i++) {
    if (
      !SEEN_THERE.test(words[i].word) ||
      !/^(?:the|an?|his|her|its|their|our|my|your)$/i.test(words[i + 1].word)
    )
      continue;
    const what = verbObject(sentence, { at: i, base: '', kind: 'STATE' });
    const noun = headNoun(what).toLowerCase();
    if (noun && !isSurrounding(noun) && !NO_THING.test(noun)) return what;
  }
  return '';
}

/** What stands or lies where it is, whatever its verb: a road climbs, a tower rises over the roofs. */
const STANDS =
  /^(?:road|path|track|trail|lane|street|alley|river|stream|valley|staircase|stair|step|wall|fence|hedge|coast|shore|corridor|tunnel|ridge|mountain|hill|cliff|rock|tower|lighthouse|house|building|tree|forest|wood|city|town|village|island|square|room|field|meadow|garden|cave|hall)s?$/;
/** What rises, lifts and streams all the time, or is heard and not seen. */
const DRIFTS =
  /^(?:smoke|steam|mist|fog|haze|dust|sun|moon|sunlight|moonlight|daylight|water|tears|snow|rain|waves?|wind|storm|thunder|night|day|music|sounds?|noise|voices?|songs?|echo(?:es)?|footsteps|applause|silence)$/;
/** What a thing does by itself and has to be seen doing, by verbs that tell of people, or of how things are, too. */
const HAPPENS = new Set(
  (
    'open close shut turn swing tilt whirl twirl unroll unfold lift lower rise wind die fade darken brighten wake ' +
    'stream appear disappear vanish emerge stop'
  ).split(' '),
);
/** … and what the weather does to a thing: 'The wind blows its flame out'. */
const CARRIES_OFF = /^(?:blow|carry|tear|sweep|knock|throw|push|rip|snatch|take|pull)$/;
const WEATHER_HANDS = /^(?:wind|gust|storm|breeze|draught|draft|waves?|current|water|rain)$/;

/** Whether what a verb says of a thing is how it is: 'The road climbs the hill'. */
export const standsStill = (thing: string): boolean => STANDS.test(headNoun(thing).toLowerCase());

/**
 * What changes or moves in a sentence nobody acts in, and does so only when somebody makes it: 'The gate opens', 'The
 * beam flickers and dies', 'The wind blows its flame out'. '' where it tells how things are.
 */
export function whatHappens(sentence: string, verbs: readonly ScriptVerb[], subject: string): string {
  const head = headNoun(subject).toLowerCase();
  if (!head || STANDS.test(head)) return '';
  const words = scriptWords(sentence).map((w) => w.word.toLowerCase());
  for (const v of verbs) {
    const next = words[v.at + 1] ?? '';
    if (WEATHER_HANDS.test(head)) {
      const what = CARRIES_OFF.test(v.base) ? verbObject(sentence, v) : '';
      const goes = /^(?:out|away|off|over|open|shut|down|from|into|across)$/;
      if (what && words.slice(v.at + 1 + scriptWords(what).length).some((w) => goes.test(w))) return what;
      continue;
    }
    // 'The lights go out', 'The lamp comes on', 'Warm light grows'
    const lights =
      (v.base === 'go' && /^(?:out|dark|black|on|off)$/.test(next)) ||
      (v.base === 'come' && next === 'on') ||
      (v.base === 'grow' && /^(?:light|lights|glow|flames?|fire|beam|shadows?)$/.test(head));
    if (lights) return subject;
    if (DRIFTS.test(head) || !HAPPENS.has(v.base)) continue;
    if (/\bin the (?:wind|breeze|storm|draught|air|sun)\b/i.test(sentence)) continue;
    // 'The hatch opens onto the yard'
    if (v.base === 'open' && /^(?:into|onto|on|before|upon)$/.test(next)) continue;
    return subject;
  }
  return '';
}

const SLOW =
  /\b(?:slow(?:ly)?|gently|carefully|softly|long|gradually|quietly|smaller and smaller|for a while)\b/i;
const FAST = /\b(?:sudden(?:ly)?|quick(?:ly)?|fast|at once|instantly|abruptly|in a flash)\b/i;
const PAUSE = /\b(?:beat|pause|silence|a moment|waits?|nothing (?:happens|moves))\b/i;

/** Whether the words slow an action down (1), hurry it (−1) or neither. */
export function actionPace(text: string): -1 | 0 | 1 {
  return SLOW.test(text) ? 1 : FAST.test(text) ? -1 : 0;
}

/**
 * Seconds a piece of action takes on screen: by its kind, longer the more there is to see in it, by the
 * words that slow or hurry it.
 */
export function actionSeconds(text: string, kind: ActKind): number {
  const words = scriptWords(text).length + cjkLetters(text) / 2;
  const pace = actionPace(text);
  let s = ACT_SECONDS[kind] + Math.min(3, Math.max(0, words - 8) * 0.12);
  if (pace) s *= pace > 0 ? 1.35 : 0.75;
  if (kind !== 'WAIT' && PAUSE.test(text)) s += 1;
  return s;
}

// ---------------------------------------------------------------------------- sounds

/** Words that are sounds, or things heard before they are seen. */
const SOUND_WORDS = new Set(
  (
    'horn bell bells siren alarm phone telephone doorbell whistle gunshot shot thunder music laughter applause ' +
    'footsteps scream voice voices echo song radio knocking engine chimes cheering whoosh thump clatter rattle patter ' +
    'sizzle squeal crackle murmur drumming drums heartbeat'
  ).split(' '),
);

/** Whether a word written in capitals names a sound. */
export function isSoundWord(word: string): boolean {
  const w = word.toLowerCase();
  if (SOUND_WORDS.has(w)) return true;
  const v = verbOf(w);
  return !!v && ['SOUND', 'IMPACT'].includes(KIND_OF.get(v.base)!);
}

/** Whether a word in capitals is a verb said with emphasis ('she RUNS'). */
export function isVerbWord(word: string): boolean {
  const v = verbOf(word.toLowerCase());
  return !!v && (v.form !== 'BASE' || KIND_OF.get(v.base) === 'MOVE');
}

// ---------------------------------------------------------------------------- the camera

/** What a script asks of the camera. */
export interface CameraHint {
  framing?: DeskFraming;
  height?: DeskHeight;
  move?: DeskMove;
  /** Seen with somebody's eyes. */
  pov?: boolean;
}

const HINTS: readonly [RegExp, CameraHint][] = [
  [/\bEXTREME CLOSE[- ]?(?:UP)?\b|\bECU\b/, { framing: 'extreme_close_up' }],
  [/\bCLOSE[- ]?UP\b|\bCLOSE ON\b|\bCLOSER\b|\bCU\b|^\s*(?:Close on|Closer)\b/, { framing: 'close_up' }],
  [/\bINSERT\b/, { framing: 'insert' }],
  [/\bMEDIUM SHOT\b|\bANGLE ON\b|^\s*Angle on\b/, { framing: 'medium' }],
  [/\bAERIAL\b|\bBIRD['’]?S[- ]EYE\b/, { framing: 'extreme_wide', height: 'overhead' }],
  [/\bESTABLISHING\b|\bEXTREME WIDE\b/, { framing: 'extreme_wide' }],
  [/\bWIDE(?: SHOT| ANGLE| ON)?\b|\bLONG SHOT\b|^\s*Wide on\b/, { framing: 'wide' }],
  [/\bFULL SHOT\b/, { framing: 'full' }],
  [/\bOVERHEAD\b|\bTOP SHOT\b/, { height: 'overhead' }],
  [/\bLOW ANGLE\b/, { height: 'low' }],
  [/\bHIGH ANGLE\b/, { height: 'high' }],
  [/\bPOV\b|\bPOINT OF VIEW\b/, { framing: 'pov', pov: true }],
  [/\bTRACKING\b|\bTRACK WITH\b|\bWE FOLLOW\b|\bwe follow\b/, { move: 'tracking_follow' }],
  [/\bPULL(?:S|ING)? (?:BACK|OUT)\b|\bpull back\b/, { move: 'pull_out' }],
  [/\bPUSH(?:ES|ING)? IN\b|\bZOOM IN\b|\bMOVE IN\b|\bpush in\b/, { move: 'push_in' }],
  [/\bWHIP PAN\b/, { move: 'whip_pan' }],
  [/\bPAN(?:S|NING)? LEFT\b/, { move: 'pan_left' }],
  [/\bPAN(?:S|NING)?\b/, { move: 'pan_right' }],
  [/\bTILT(?:S|ING)? UP\b/, { move: 'tilt_up' }],
  [/\bTILT(?:S|ING)? DOWN\b/, { move: 'tilt_down' }],
  [/\bCRANE(?:S)? (?:UP|OUT)\b/, { move: 'crane_up' }],
  [/\bCRANE\b/, { move: 'crane_down' }],
  [/\bHANDHELD\b/, { move: 'handheld' }],
];

/** Words in capitals that speak of the camera or the edit, never of a thing in the picture. */
export const CAMERA_WORDS =
  /^(?:EXTREME|CLOSE(?:R|-?UP)?|ON|OF|UP|CU|ECU|INSERT|MEDIUM|ANGLE|AERIAL|BIRD['’]?S|EYE|ESTABLISHING|WIDE|LONG|FULL|SHOT|SHOTS|OVERHEAD|TOP|LOW|HIGH|POV|POINT|VIEW|TRACKING|TRACK|WITH|WE|SEE|FOLLOW|PULLS?|PUSH(?:ES)?|BACK|OUT|IN|ZOOM|MOVE|WHIP|PANS?|TILTS?|LEFT|RIGHT|DOWN|CRANES?|HANDHELD|SLOW|MOTION|FREEZE|FRAME|MONTAGE|SERIES|INTERCUT|FLASHBACK|DREAM|SUPER|TITLE|CARD|CAPTION|CHYRON|BEGIN|END|LATER|MOMENTS|CONTINUOUS|SAME|BEAT|PAUSE|SILENCE|BLACK|WHITE|CUT|FADE|DISSOLVE|SMASH|MATCH|TO|FROM|OVER|THE|A|AN|AND|OR|VO|OS|OC|MOS|SFX|FX|TV|OK|USA|UK|DJ|ID|DNA|CEO|PM|AM)$/;

/** What a sentence of action asks of the camera, null when it leaves that to the director. */
export function cameraHint(text: string): CameraHint | null {
  let out: CameraHint | null = null;
  for (const [re, hint] of HINTS) if (re.test(text)) out = Object.assign({}, hint, out);
  return out;
}

// ---------------------------------------------------------------------------- speech

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;
const cjkLetters = (text: string): number => (text.match(CJK) ?? []).length;

/** Syllables of a word, near enough to time it (groups of vowels; a silent e at its end is none). */
export function syllables(word: string): number {
  const w = word
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const cjk = cjkLetters(word);
  if (cjk) return cjk;
  const digits = (w.match(/\d/g) ?? []).length;
  if (digits) return Math.ceil(digits * 1.5);
  const n = (w.match(/[aeiouyæøœ]+/g) ?? []).length;
  const silent = n > 1 && /[^aeiouyl]e$/.test(w) ? 1 : 0;
  return Math.max(1, n - silent);
}

/** Words a minute a line is timed at when no voice says otherwise. */
export const SPEECH_RATE = 160;

/**
 * Seconds a line takes to say at `rate` words a minute (a word has about 1.4 syllables): its syllables,
 * a short breath at a comma, a longer one between sentences.
 */
export function speechSeconds(text: string, rate = SPEECH_RATE): number {
  let n = 0;
  for (const { word } of scriptWords(text)) n += syllables(word);
  if (!n) return 0;
  const inner = text.trim().replace(/[\s.!?…"”'’)]+$/, '');
  const breaks = (inner.match(/[.!?…]+(?=\s)/g) ?? []).length;
  const breaths = (inner.match(/[,;:](?=\s)|\s[-–—]+\s/g) ?? []).length;
  const speed = Math.max(40, Math.min(400, Number.isFinite(rate) ? rate : SPEECH_RATE)) / SPEECH_RATE;
  return Math.max(0.35, (n / 4.5 + 0.45 * breaks + 0.18 * breaths) / speed);
}
