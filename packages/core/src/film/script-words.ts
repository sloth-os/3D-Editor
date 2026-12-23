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
    'discover find recognize recognise inspect check admire point spy',
  MOVE:
    'walk run go come cross climb jump leap fly crawl march race rush hurry wander stroll drive ride swim float ' +
    'drift follow chase approach step stagger limp dash sprint skip hop tiptoe sneak creep slide roll gallop trot ' +
    'sail soar descend ascend head move circle dance travel pass paddle row skate trudge stride wade plod scurry ' +
    'scamper dart bolt speed glide spin tumble land dive slip balance pace shuffle back hike pedal steer reverse sink',
  ENTER: 'enter arrive appear emerge return',
  EXIT: 'exit leave depart disappear vanish flee escape',
  HANDLE:
    'take pick grab hold lift open close shut put place set lay pull push press throw catch drop give hand offer ' +
    'pour drink eat cook cut write draw paint type light switch wipe wash fold tie build fix hammer unwrap unlock ' +
    'lock knock carry drag touch tap dig plant sweep wrap pack fill empty tear pluck reach play feed brush mix stir ' +
    'bake sew load unload show wave use tug wind screw polish clean hide bring fetch squeeze toss scoop dip unfold ' +
    'untie attach hang shake raise lower remove drape hoist unpack balance aim swing bite chew sip lick blow clear peel spread knit fan ' +
    'stroke pet comb button zip shovel hand',
  POSE:
    'sit stand lie kneel crouch bend lean wake sleep stretch bow turn settle curl straighten rest slump perch duck ' +
    'rise stop halt',
  FACE:
    'smile laugh cry weep frown grin sigh gasp blush nod blink shrug hesitate freeze wince swallow tremble shiver ' +
    'beam sob yawn pout scowl wink think realize realise remember relax breathe listen gulp chuckle giggle sniff ' +
    'flinch glare ponder consider grimace smirk hope wonder',
  SPEAK: 'whisper shout call sing hum say ask talk chat scream yell mutter murmur answer reply speak cheer',
  TOUCH: 'hug embrace kiss comfort cuddle tickle fight wrestle',
  IMPACT:
    'crash explode burst break shatter slam bang hit snap collapse fall crack erupt flash smash collide trip topple ' +
    'splinter splash bump pop strike',
  SOUND:
    'ring sound honk whistle howl roar creak buzz beep boom thud click chime toll hoot bark meow chirp croak rumble ' +
    'hiss squeak clang tick blare wail growl snore crunch',
};

/** How things are: no verb of these makes an action. */
const STATES =
  'be have wear seem contain surround cover shine glow glitter sparkle gleam loom flicker rain snow burn smoke sway ' +
  'lead belong consist begin start continue keep try want need become remain stay grow rock bob flutter ' +
  'tower shimmer fade darken brighten dominate sprawl';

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
  'to they both all we you i and then not never suddenly slowly quickly still just people children men women others'.split(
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

/** Parts of a body: what they do, their owner does. */
const FACE_PARTS = /^(?:eyes?|face|mouth|lips?|eyebrows?|brows?|nose|cheeks?|throat|head|smile|ears?|jaw)$/;
const HAND_PARTS = /^(?:hands?|fingers?|thumb|fist|arms?|paws?)$/;

/** The kind of action a part of the body stands for, null when the noun is none. */
export function bodyPart(noun: string): 'FACE' | 'HANDLE' | null {
  const n = noun.toLowerCase();
  return FACE_PARTS.test(n) ? 'FACE' : HAND_PARTS.test(n) ? 'HANDLE' : null;
}

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;

/** The words of a text, as written, with their places. */
export function scriptWords(text: string): { word: string; at: number }[] {
  return [...text.matchAll(WORD)].map((m) => ({ word: m[0], at: m.index }));
}

const NOT = /^(?:not|never|cannot|can't|don't|doesn't|didn't|without|no|nobody|nothing|hardly|barely)$/;

/** The verbs of a sentence of action, in order. */
export function actionVerbs(sentence: string): ScriptVerb[] {
  const words = scriptWords(sentence).map((w) => w.word.toLowerCase().replace(/’/g, "'"));
  // 'IDA (8, in a red coat) walks': what stands in brackets is no action
  const bracket = words.map(() => false);
  if (sentence.includes('(')) {
    const at = scriptWords(sentence).map((w) => w.at);
    for (const m of sentence.matchAll(/\([^)]*\)/g))
      at.forEach((x, i) => (bracket[i] ||= x > m.index && x < m.index + m[0].length));
  }
  const out: ScriptVerb[] = [];
  words.forEach((w, i) => {
    const v = bracket[i] ? null : verbOf(w);
    if (!v) return;
    let p = i - 1;
    while (p >= 0 && bracket[p]) p--;
    const before = words[p] ?? '';
    const next = words[i + 1] ?? '';
    if (BEFORE_NOUN.has(before) || before.endsWith("'s") || (!i && SURROUNDINGS.has(w))) return;
    // the last thing of a list ('ropes, buoys and glass floats')
    if (v.form === 'S' && !out.length && i === words.length - 1 && words.slice(i - 3, i).includes('and'))
      return;
    if (v.form === 'BASE' && !BEFORE_VERB.has(before) && !(before.endsWith('s') && !verbOf(before))) {
      // it can begin the sentence ('Look.'), or tell what several do ('Mila and Otto watch')
      if (i > 0 && !NOT.test(before) && !(!out.length && words.slice(0, p).includes('and'))) return;
    }
    let kind = KIND_OF.get(v.base)!;
    const after = words.slice(i + 1, i + 5);
    if (SURROUNDINGS.has(before) && kind !== 'SOUND' && kind !== 'IMPACT') kind = 'STATE';
    else if (kind === 'MOVE' && /^(?:in|into|inside)$/.test(next)) kind = 'ENTER';
    else if (kind === 'MOVE' && /^(?:out|away|off|outside)$/.test(next)) kind = 'EXIT';
    else if (kind === 'LOOK' && next === 'like') kind = 'STATE';
    else if (v.base === 'turn' && /^(?:the|a|an|it|on|off)$/.test(next)) kind = 'HANDLE';
    else if (v.base === 'fall' && next === 'asleep') kind = 'POSE';
    else if (/^(?:his|her|their|its)$/.test(next) && after.slice(1, 3).some((x) => FACE_PARTS.test(x)))
      kind = 'FACE';
    if (words.slice(Math.max(0, i - 2), i).some((x) => NOT.test(x))) {
      // 'He does not move', 'She does not look up': seen, but nothing to follow
      if (before === 'without') return;
      kind = kind === 'LOOK' ? 'POSE' : 'WAIT';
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

const NO_OBJECT =
  /^(?:and|but|while|as|who|which|that|then|so|because|until|when|again|back|away|from|with|without|behind|under|beneath|above|below|beside|between|before|against|near|by|like)$/;
const LEADS =
  /^(?:at|to|toward|towards|up|down|out|in|into|on|onto|over|through|off|around|round|across|along|after|past|for)$/;

/** What a verb acts on: 'the paper boat' of 'He looks down at the paper boat.', '' without. */
export function verbObject(sentence: string, verb: ScriptVerb): string {
  const words = scriptWords(sentence);
  let i = verb.at + 1;
  while (i < words.length && LEADS.test(words[i].word.toLowerCase())) i++;
  const from = i;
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
