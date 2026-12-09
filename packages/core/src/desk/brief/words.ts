import type { DeskFraming, DeskMove } from '../../doc/types';
import { DESK_MOVES } from '../../doc/types';
import { BUILT_KINDS, type ActorKind } from '../characters';
import { HUMANOID_KINDS } from '../characters/types';
import {
  escapeRe,
  foldText,
  humanKindOf,
  isAgeText,
  plainText,
  sentenceBreak,
  sentencesOf,
  speciesOf,
} from '../rideo/rules';
import { RIDEO_MOVEMENTS, type RideoMovement } from '../rideo/schema';
import type { TimeOfDay } from './schema';

/*
 * What a brief's words say for the staging (stage.ts): the sun of a time of day, whether the set is an
 * interior, what its ground is, the water it has and where, the framing a shot's words name, the
 * movement words of a shot as the desk's, and the actor kind of a cast member's hint. Pure functions,
 * tested alone.
 */

// ---------------------------------------------------------------- the sun

/**
 * The sun of each time of day: azimuth (degrees about the set, 0 the front, 90 its right, 180 its
 * back, as desk.set_build takes it) and elevation. The day's arc runs from the right of the set (the
 * east of a set seen from the south) over its back at noon to its left, so a front camera sees the
 * morning light come from its right and the evening's from its left; night is a high moon.
 */
export const TIME_OF_DAY_SUN: Readonly<Record<TimeOfDay, { azimuthDeg: number; elevationDeg: number }>> = {
  dawn: { azimuthDeg: 95, elevationDeg: 4 },
  morning: { azimuthDeg: 120, elevationDeg: 25 },
  noon: { azimuthDeg: 175, elevationDeg: 68 },
  afternoon: { azimuthDeg: 225, elevationDeg: 40 },
  golden_hour: { azimuthDeg: 255, elevationDeg: 10 },
  dusk: { azimuthDeg: 268, elevationDeg: 3 },
  night: { azimuthDeg: 200, elevationDeg: 35 },
};

/** The sun the desk lights a set with when the brief gives no time of day (desk.set_build's default). */
export const DEFAULT_SUN = { azimuthDeg: 135, elevationDeg: 40 } as const;

/** The sun of a time of day (null: the default sun). */
export function sunOf(time: TimeOfDay | null): { azimuthDeg: number; elevationDeg: number } {
  return time ? TIME_OF_DAY_SUN[time] : DEFAULT_SUN;
}

// ---------------------------------------------------------------- interiors

/**
 * Words that say a place is indoors. "flat" counts only as a noun (a flat in town, not a flat field),
 * "bar" not after "sand" or "candy"; "lift" and "store" are left out (a ski lift, a store front).
 */
const INDOORS =
  /\b(?:indoors?|inside|interior|room|bedroom|kitchen|bathroom|living room|lounge|hallway|hall|corridor|office|classroom|library|studio|attic|cellar|basement|garage|shop|cafe|caf|restaurant|(?<!sand |candy |chocolate |crow)bar|pub|church|chapel|museum|gallery|theatre|theater|cinema|gym|warehouse|factory|hospital|ward|lobby|apartment|flat(?=\s*(?:$|[,.;:!?)]|(?:in|on|at|of|with|where|above|below|near|by|and|that|which)\b))|cabin interior|staircase|stairwell|elevator|dining room|nursery|playroom|workshop|barn interior|tent interior)\b/g;
/**
 * Words that describe playing cards, as a regular expression's source: those that may stand, up to
 * three of them, before "cards" in a deck of cards (OUTDOORS: "a deck of worn old playing cards",
 * "a deck of Bicycle playing cards").
 */
const CARD_WORDS =
  'playing|tarot|poker|bridge|trading|flash|old|new|brand|worn|well-worn|fresh|battered|tattered|dog-eared|greasy|grubby|dirty|marked|crisp|sticky|bent|torn|faded|shiny|plastic|paper|cheap|lucky|spare|unopened|blank|antique|vintage';

/**
 * Words that say a place is outdoors (they win over a room named as being nearby); a deck too (a
 * boat's or a house's), but not "below deck", nor a deck of cards ("of", at most one word of any kind,
 * then up to three CARD_WORDS and "cards": "a deck of cards", "the deck of his cards", "a deck of
 * worn old playing cards", "a deck of Bicycle playing cards"; not "on the deck of the ship cards are
 * dealt" nor "on the deck of the galleon sailors play cards"), a tape, cassette, DJ or skateboard
 * deck or a deck chair.
 */
const OUTDOORS = new RegExp(
  String.raw`\b(?:outdoors?|outside|exterior|open air|meadow|field|park|garden|yard|backyard|street|road|lane|beach|forest|woods?|jungle|desert|mountain|hill|valley|countryside|farm|paddock|pasture|lake|river|sea|ocean|shore|harbou?r|square|playground|courtyard|rooftop|sky|campsite|camp|clearing|orchard|vineyard|savanna|tundra|cliff|canyon|dunes?|terrace|patio|porch|veranda|(?<!below |under |tape |cassette |card |cards |record |mixing |tarot |dj |dj's |skateboard |skate )decks?(?!\s+(?:chairs?|shoes?)\b|\s+of\s+(?:[a-z0-9-]+\s+)?(?:(?:${CARD_WORDS})\s+){0,3}cards\b)|car park|parking lot)\b`,
  'g',
);

/**
 * Indoor words that may say where or whose an outdoor place is rather than name a room ("deep inside
 * the forest", "the cafe terrace", "the factory yard", "the museum garden"). A room's name ("kitchen",
 * "hall", "office", "lobby") always names a room.
 */
const QUALIFIERS = /^(?:inside|flat|bar|cafe|caf|factory|museum)$/;

/**
 * Buildings, and the shelters people are inside of as they are of a building (boats, sheds, tents,
 * caravans …), that an outdoor word before them says which of ("the lake house", "the mountain lodge",
 * "the river boat", "the garden shed", "the mountain tent"): the outdoor word then names the building,
 * not the place.
 */
const BUILDING =
  /^[\s-]+(?:house|home|cottage|cabin|lodge|hotel|motel|inn|hostel|chalet|villa|hut|bungalow|mansion|manor|castle|palace|barn|shed|shack|stable|greenhouse|lighthouse|windmill|mill|boat|houseboat|riverboat|ship|yacht|barge|ferry|steamer|tent|caravan|trailer|camper|motorhome|yurt|tipi|teepee|wigwam|igloo|bothy)s?\b/;

/** What comes before "inside" or "indoors" that opens a clause ("a cabin in the woods, inside by the fire"). */
const CLAUSE_OPENING = /(?:[,;:–—]|\s-)\s*(?:(?:and|but|then)\s+)?$/;

/**
 * Whether a place is an interior by its words: "indoors", "inside" or a room's name make it one unless
 * outdoor words come first ("a meadow behind the house's kitchen"), or "inside" or "indoors" opens a
 * clause after them ("a cabin in the woods, inside by the fire"); null when the words say neither.
 * "inside", "flat", "bar", "cafe", "factory" or "museum" with an outdoor place right after it says
 * where or whose that place is ("deep inside the forest", "the cafe terrace", "the factory yard"),
 * nothing of a room; a room's name always names one ("the kitchen of the farm"). An outdoor word that
 * names a building or a shelter ("the lake house", "the forest hotel", "the river boat", "the garden
 * shed", "the mountain tent") or owns a room or building ("the park's cafe") says which building, not
 * that the place is outdoors.
 */
export function interiorFromWords(text: string): boolean | null {
  const t = plainText(text);
  const indoors = [...t.matchAll(INDOORS)];
  const building = (at: number) => BUILDING.test(` ${t.slice(at)}`) || indoors.some((m) => m.index === at);
  const namesBuilding = (end: number) => {
    if (BUILDING.test(t.slice(end))) return true;
    const own = /^'s\s+/.exec(t.slice(end));
    if (!own) return false;
    // the word after "'s", or the one after that ("the park's old cafe")
    const at = end + own[0].length;
    const next = /^[a-z'-]+\s+/.exec(t.slice(at));
    return building(at) || (next !== null && building(at + next[0].length));
  };
  const places = [...t.matchAll(OUTDOORS)].filter((o) => !namesBuilding(o.index + o[0].length));
  const qualifies = (m: RegExpExecArray) => {
    const end = m.index + m[0].length;
    return (
      QUALIFIERS.test(m[0]) &&
      places.some(
        (o) =>
          o.index >= end &&
          /^\W*(?:(?:the|a|an|of|its|their)\W+)?(?:[a-z'-]+\W+)?$/.test(t.slice(end, o.index)),
      )
    );
  };
  // "inside" or "indoors" opening a clause says where the scene is, whatever outdoor words came
  // before: on its own ("inside by the fire") or of a room or a building ("inside the barn"), not of
  // anything else ("inside the gate")
  const insideClause = (m: RegExpExecArray) => {
    if (!/^(?:inside|indoors?)$/.test(m[0]) || qualifies(m) || !CLAUSE_OPENING.test(t.slice(0, m.index)))
      return false;
    const end = m.index + m[0].length;
    const object =
      /^\s+(?:the|an?|his|her|their|its|our|my|your|this|that)\s+(?:[a-z'-]+\s+){0,2}[a-z'-]+/.exec(
        t.slice(end),
      );
    if (!object) return true;
    const objectEnd = end + object[0].length;
    return (
      indoors.some((x) => x.index > end && x.index < objectEnd) ||
      (t.slice(end, objectEnd).match(/[a-z'-]+/g) ?? []).some((w) => BUILDING.test(` ${w}`))
    );
  };
  const inside = indoors.find((m) => !qualifies(m));
  const outside = places[0];
  if (indoors.some(insideClause)) return true;
  if (inside && outside) return inside.index < outside.index;
  if (inside) return true;
  if (outside) return false;
  return null;
}

// ---------------------------------------------------------------- the ground

/** Ground words, the first named winning, and the name the set's ground gets (set.ts GROUND_COLORS reads it). */
const GROUND_WORDS: readonly (readonly [RegExp, string])[] = [
  [/\bsnow(?:y|field)?\b/, 'snow'],
  [/\b(?:ice|icy|frozen)\b/, 'ice'],
  [/\b(?:sand|sandy|beach|dunes?|desert)\b/, 'sand'],
  [
    /\b(?:grass|grassy|lawn|meadow|field|park|pasture|paddock|garden|prairie|savanna|clearing|hillside)\b/,
    'grass',
  ],
  [/\b(?:wood(?:en)? floor|floorboards?|planks?|deck|decking|parquet|wooden)\b/, 'wood'],
  [/\b(?:carpet(?:ed)?|rug)\b/, 'carpet'],
  [/\b(?:dirt|soil|mud|muddy|earth|trail|path|track|farmyard|forest floor|woods?|forest)\b/, 'dirt'],
  [
    /\b(?:stone|rock|rocky|concrete|asphalt|road|street|tiles?|tiled|pavement|marble|cobbles?|cobbled|plaza|square|courtyard|car park|parking)\b/,
    'stone',
  ],
];

/**
 * The ground of a place by its words (the first ground word named: grass, sand, snow, wood, stone …),
 * else a wooden floor for an interior and plain ground outside. Water is never the ground: a pond or
 * the sea is a water landmark (waterFromWords).
 */
export function groundFromWords(text: string, interior: boolean): string {
  const t = plainText(text);
  let best: { at: number; name: string } | null = null;
  for (const [re, name] of GROUND_WORDS) {
    const m = re.exec(t);
    if (m && (!best || m.index < best.at)) best = { at: m.index, name };
  }
  return best?.name ?? (interior ? 'wood' : 'ground');
}

// ---------------------------------------------------------------- water

/** Open water a place may have, with the size of its landmark (width across × depth, m) and whether it is a strip. */
export const WATER_SIZES: Readonly<Record<string, { width: number; depth: number; strip: boolean }>> = {
  puddle: { width: 1.2, depth: 0.9, strip: false },
  pond: { width: 5, depth: 4, strip: false },
  pool: { width: 8, depth: 4, strip: false },
  fountain: { width: 3, depth: 3, strip: false },
  stream: { width: 16, depth: 1.5, strip: true },
  brook: { width: 16, depth: 1.5, strip: true },
  creek: { width: 16, depth: 2, strip: true },
  canal: { width: 30, depth: 3, strip: true },
  river: { width: 30, depth: 6, strip: true },
  lake: { width: 20, depth: 10, strip: false },
  lagoon: { width: 20, depth: 10, strip: false },
  loch: { width: 20, depth: 10, strip: false },
  reservoir: { width: 30, depth: 14, strip: false },
  bay: { width: 60, depth: 24, strip: true },
  harbour: { width: 40, depth: 16, strip: true },
  sea: { width: 80, depth: 30, strip: true },
  ocean: { width: 80, depth: 30, strip: true },
};

const WATER_NOUN = new RegExp(`\\b(${[...Object.keys(WATER_SIZES), 'harbor'].join('|')})s?\\b`);
const SIDE_WORDS: readonly (readonly [RegExp, 'left' | 'right' | 'behind' | 'front'])[] = [
  [/\b(?:on|to|at) the left\b|\bleft of\b|\bon (?:our|the camera's) left\b|\bleft side\b/, 'left'],
  [/\b(?:on|to|at) the right\b|\bright of\b|\bon (?:our|the camera's) right\b|\bright side\b/, 'right'],
  [
    /\b(?:in front|in the foreground|foreground|before them|nearby in front|at the front|downstage)\b/,
    'front',
  ],
  [
    /\b(?:behind|in the background|background|at the back|beyond|in the distance|far side|upstage)\b/,
    'behind',
  ],
];

/** The water a place has by its words: its noun (pond, lake, river, sea …) and the side it lies on (null: unsaid). */
export function waterFromWords(
  text: string,
): { noun: string; side: 'left' | 'right' | 'behind' | 'front' | null } | null {
  const t = plainText(text);
  for (const sentence of t.split(/[.!?;\n]+/)) {
    const m = WATER_NOUN.exec(sentence);
    if (!m) continue;
    // "no pond", "without water": nothing
    if (/\b(?:no|without|never|not)\s+(?:\w+\s+)?$/.test(sentence.slice(0, m.index))) continue;
    const noun = m[1] === 'harbor' ? 'harbour' : m[1];
    // the side the clause naming the water gives it ("a pond on the left, an oak tree behind")
    const clause = sentence.slice(m.index).split(/,|\band\b|\bwhile\b/)[0];
    const lead =
      sentence
        .slice(0, m.index)
        .split(/,|\band\b|\bwhile\b/)
        .pop() ?? '';
    let side: 'left' | 'right' | 'behind' | 'front' | null = null;
    for (const [re, s] of SIDE_WORDS)
      if (re.test(clause) || re.test(lead)) {
        side = s;
        break;
      }
    return { noun, side };
  }
  return null;
}

// ---------------------------------------------------------------- lengths

/** The counts a length is given in (lengthSaid). */
const LENGTH_COUNTS: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
  'a couple of': 2,
  'a few': 3,
  several: 4,
  'a dozen': 12,
  'half a dozen': 6,
};
/**
 * A length in words: a count of metres ("3 m long", "two metres long", "a 4-metre-long"), or of steps, strides or
 * paces with at most three words between ("only a few slow panda steps long"), then "long".
 */
const LENGTH_SAID = new RegExp(
  String.raw`\b(\d+(?:\.\d+)?|half a dozen|a dozen|a couple of|a few|several|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve)` +
    String.raw`(?:[\s-]*(m|metres?|meters?)|[\s-]+(?:[a-z'’]+[\s-]+){0,3}?(?:steps?|strides?|paces?))[\s-]+long\b`,
);

/**
 * How long `words` make a thing (m): the first length LENGTH_SAID finds, a step, a stride or a pace `step` m, or null.
 * `subject`: in a sentence whose subject is it, by its name or the name's last word ("The Wooden Footbridge is …", "a
 * footbridge …"), for words about many things (a set's); without, in any sentence (a thing's own description). The
 * hiking film's round 57: "The Wooden Footbridge is a short wooden footbridge …, its deck only a few slow panda steps
 * long", built at its model's 6.12 m.
 */
export function lengthSaid(words: string, step: number, subject?: string): number | null {
  const name = subject ? plainText(subject).toLowerCase().trim() : '';
  const last = name.split(/\s+/).pop() ?? '';
  const lead = subject
    ? new RegExp(String.raw`^(?:the |a |an |this |that )?(?:${escapeRe(name)}|${escapeRe(last)})\b`)
    : null;
  for (const sentence of sentencesOf(plainText(words).toLowerCase())) {
    if (lead && !lead.test(sentence)) continue;
    const m = LENGTH_SAID.exec(sentence);
    if (!m) continue;
    const count = LENGTH_COUNTS[m[1]!] ?? Number(m[1]);
    if (!Number.isFinite(count) || count <= 0) continue;
    return m[2] ? count : count * step;
  }
  return null;
}

// ---------------------------------------------------------------- shots

/** Framing words, the more precise first (of two named at one place, the earlier here). */
const FRAMING_WORDS: readonly (readonly [RegExp, DeskFraming])[] = [
  [/\b(?:extreme close[- ]?up|extreme closeup|ecu|macro)\b/, 'extreme_close_up'],
  [/\b(?:medium close[- ]?up|medium closeup|mcu)\b/, 'medium_close'],
  [/\b(?:close[- ]?up|closeup|cu|tight shot)\b/, 'close_up'],
  [/\b(?:extreme wide|extreme long shot|establishing(?: shot)?|ews|els|aerial)\b/, 'extreme_wide'],
  [/\b(?:over[- ]the[- ]shoulder|ots)\b/, 'over_shoulder'],
  [/\b(?:pov|point[- ]of[- ]view)\b/, 'pov'],
  [/\b(?:insert(?: shot)?|cutaway)\b/, 'insert'],
  [
    /\b(?:full[- ](?:shot|figure|body|length)|medium[- ](?:full|wide)|medium long shot|head[- ]to[- ](?:toe|foot)|whole figure)\b/,
    'full',
  ],
  [/\b(?:wide(?: shot)?|long shot|ws|ls)\b/, 'wide'],
  [/\b(?:medium(?: shot)?|mid[- ]shot|ms|cowboy shot)\b/, 'medium'],
];

/** Words before a framing that say the shot is not it ("not a wide", "instead of a close-up"). */
const NOT_THIS = /\b(?:not|no|never|instead of|rather than)\s+(?:an?\s+|the\s+)?$/;

/**
 * The framing a shot's words name (its description's first sentence, else its action's), or null: the
 * one named first in it ("Wide establishing frame" is a wide; "Medium full at eye height" a full shot),
 * not one it says the shot is not.
 */
export function framingFromWords(description: string, action = ''): DeskFraming | null {
  for (const text of [description, action]) {
    const first = (plainText(text).split(/[.!?\n]+/)[0] ?? '').toLowerCase();
    let best: { at: number; framing: DeskFraming } | null = null;
    for (const [re, framing] of FRAMING_WORDS) {
      const all = new RegExp(re.source, 'g');
      for (let m = all.exec(first); m; m = all.exec(first)) {
        if (NOT_THIS.test(first.slice(Math.max(0, m.index - 24), m.index))) continue;
        if (!best || m.index < best.at) best = { at: m.index, framing };
        break;
      }
    }
    if (best) return best.framing;
  }
  return null;
}

/** Words asking for a shot's feet inside its frame ("from the dirt below her boots", "both pairs of boots inside frame"). */
const FEET_IN_FRAME = [
  /\bbelow (?:(?:his|her|their|its|both|the|all)\s+)*(?:[\w-]+\s+)?(?:boots|feet|shoes|soles|hooves)\b/,
  // "framed from boots to a head's width above the heads" (the hiking film's round 18), "from both pairs of
  // boots on the dirt to a head's width above both heads", "full figure from flat boots to" (round 22)
  /\bfrom\b[^.;:,]{0,30}?\b(?:boots|feet|shoes|soles|hooves|toes)\b[^.;:,]{0,30}?\bto\b/,
  /\b(?:boots|feet|shoes|soles|hooves)\b[^.;:]{0,60}\b(?:in(?:side)? (?:the )?(?:frame|shot|view)|in frame|in shot)\b/,
  // "clearly visible footfall on the dirt" (round 22)
  /\bvisible (?:footfalls?|footsteps?)\b/,
];

/**
 * The framing of a brief's shot: its own (a host's camera choice wins over its words), else the one its
 * words name, else a medium; a medium whose words name a full shot ("Medium full at eye height") or ask
 * for the feet inside the frame is a full shot (rideo's framings stop at wide).
 */
export function shotFraming(own: DeskFraming | null, description: string, action = ''): DeskFraming {
  const named = framingFromWords(description, action);
  const framing = own ?? named ?? 'medium';
  if (framing !== 'medium') return framing;
  const words = plainText(`${description}\n${action}`).toLowerCase();
  return named === 'full' || FEET_IN_FRAME.some((re) => re.test(words)) ? 'full' : 'medium';
}

/**
 * Words keeping a shot's hands down: its paws, hands or arms at, by, close to or near the sides, at, by, close to, near,
 * against or on the thighs or legs, or hanging, held or staying low, down or motionless ("both paws hanging low and
 * motionless at his sides touching nothing", "arms at his sides touching nothing", "both paws staying low at her
 * sides", "his free right arm stays down": the hiking film's round 23; "both paws empty and close to his sides": round
 * 68's C3·S4, his talk's paw out over the rail, "a paw leaves his side"; round 69's, "both paws staying flat against
 * his thighs, and speaks", "Fear pose reads as reaching, not freezing"). "Arms still wrapped" keeps them where they
 * are, not down.
 */
const HANDS_DOWN = [
  /\b(?:paws?|hands?|arms?)\b[^.;:]{0,50}?\b(?:(?:at|by|close to|near|against) (?:his|her|their|its|the) sides?|(?:at|by|close to|near|against|on) (?:his|her|their|its|the) (?:thighs?|legs?))\b/,
  /\b(?:paws?|hands?|arms?)\b(?: [a-z]+){0,3}? (?:hang(?:s|ing)?|held|kept|stay(?:s|ing)?|rest(?:s|ing)?) (?:low|down|still|motionless)\b/,
  /\b(?:paws?|hands?|arms?) (?:down|low|motionless)\b/,
];

/**
 * Words raising a shot's point above the shoulder line: an arm, a paw or a point that rises, goes up or above the
 * shoulder ("raises his right arm into a rising diagonal about 30 degrees ABOVE the shoulder line": the hiking
 * film's round 23, where the point read "flat, lands on the sign"), or one pointing up at, to or toward something.
 */
const POINT_UP = [
  /\b(?:arms?|paws?|hands?|points?|pointing)\b[^.;:]{0,60}?\b(?:rising|upward|upwards|skyward|overhead|above (?:the |his |her |their )?(?:shoulder|head))/,
  /\bpoint(?:s|ing)? up\b/,
];

/** Whether a shot's words raise its point (POINT_UP): a point in it is a point_up (hands.ts). */
export function pointRaised(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  return POINT_UP.some((re) => re.test(words));
}

/**
 * Words raising an arm an angle above the shoulder line ("a rising diagonal about 30 degrees ABOVE the shoulder line",
 * "no more than 20 degrees above the shoulder line"), the angle in their first group; RISE_HELD_UNDER before them holds
 * it under that (the hiking film's round 56, C1·S4: Sammy's reach for "one shallow rising diagonal no more than 20
 * degrees above the shoulder line", held flat and a little down: "the point aims downward").
 */
const ARM_RISE = () =>
  new RegExp(
    String.raw`(?:about |around |roughly |some |only |just )?${DEGREES}\s+(?:above|over|higher than)\s+` +
      String.raw`(?:the |his |her |their |its )?shoulders?(?:[- ]?(?:line|level|height))?\b`,
    'g',
  );
/** Words holding an angle under the one they give: "no more than", "at most", "up to", "under", "less than". */
const RISE_HELD_UNDER = /\b(?:no more than|not more than|at most|up to|under|less than|below|within)\s+$/;
/** How far under an angle its words hold it under (degrees) armRiseOf takes it. */
const RISE_UNDER_DEG = 5;

/**
 * The angle (degrees) a shot's words raise an arm above the shoulder line (ARM_RISE): the first they give,
 * RISE_UNDER_DEG under it when they hold it under it, 5° at least; null when they give none (reach.ts holds a reach, an
 * offer or a point that high).
 */
export function armRiseOf(description: string, action = ''): number | null {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(ARM_RISE())) {
    const deg = Number(m[1]);
    if (!(deg > 0) || deg > 80) continue;
    const under = RISE_HELD_UNDER.test(words.slice(Math.max(0, m.index - 24), m.index));
    return Math.max(5, under ? deg - RISE_UNDER_DEG : deg);
  }
  return null;
}

/**
 * Words lifting only a forearm for a gesture, the elbow kept at the body: an elbow pinned, tucked, kept or held, or
 * one that stays bent, or only a forearm ("right elbow pinned to her ribs and only her forearm lifting so the open
 * palm-up paw is at chest height": the hiking film's round 33, C1·S6; round 23's "her right elbow stays bent against
 * her ribs and only her forearm lifts"), or a palm or paw softly, gently or lightly offered or held up (round 68's
 * C3·S8: "one palm softly offered toward him", reached with the arm locked straight, "The offered paw reads as a
 * stiff point across a gap"), or a palm-up or open-palmed paw or hand at chest height (round 69's C1·S7: "palm-up paw
 * held at chest height as S6 left it", reached with the arm straight out, "Rosie's arm pose breaks between S6 and
 * S7"). "Elbows out" keeps them out.
 */
const FOREARM_ONLY = [
  /\belbows?\b(?: (?:stays?|stayed|is|are|kept|held))? (?:(?:softly|slightly|gently|loosely|lightly) )?(?:pinned|tucked|bent|kept|held)\b/,
  /\bonly (?:(?:his|her|their|its|the|one|right|left) )*forearms?\b/,
  /\b(?:palms?|paws?) (?:softly|gently|lightly) (?:offered|held up|raised|lifted)\b/,
  /\b(?:palms?[- ]up|open[- ]palm(?:ed)?)(?: (?:paws?|hands?))?\b[^.;:]{0,24}?\bat (?:(?:his|her|their|its) )?(?:seated )?chest height\b/,
];
/**
 * Words holding an arm out from the body: extended, stretched or reaching out, held out, outward, away from the body.
 * A bent elbow, or a palm up at chest height, in their sentence is the arm's, held out (the hiking film's round 55,
 * C3·S6: "extends one open paw outward toward off-screen LEFT at waist height, palm up, elbow bent, the hand held a
 * clear head's width away from her body", gestured with the forearm, "folded flat across her belly").
 */
const ARM_HELD_OUT = [
  /\b(?:extends?|extended|extending|outstretched|outward)\b/,
  /\b(?:stretch(?:es|ed|ing)?|reach(?:es|ed|ing)?|holds?|held|holding|puts?|putting)(?: (?:his|her|their|its|the|one|an?|open|right|left|near|far))*(?: (?:paws?|hands?|arms?))? out\b/,
  /\baway from (?:his|her|their|its|the) (?:body|chest|ribs|side)\b/,
];

/**
 * Who of `names` (the shot's cast) a shot's words lift only a forearm of (FOREARM_ONLY): the last of them named
 * before those words in their sentence, else the one when `names` has one (hands.ts gestures with that forearm what
 * the blocking has reach or point).
 */
export function forearmGesturers(description: string, action: string, names: readonly string[]): string[] {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const out = new Set<string>();
  for (const re of FOREARM_ONLY)
    for (const m of words.matchAll(new RegExp(re.source, 'g'))) {
      // a stop that ends a sentence, not a number's point ("Rosie never lifts a boot at 0.62: … palm-up paw held at
      // chest height")
      const sentence =
        words
          .slice(0, m.index)
          .split(/[.;!?](?=\s|$)|\n/)
          .at(-1) ?? '';
      const rest = words.slice(m.index).split(/[.;!?](?=\s|$)|\n/)[0] ?? '';
      if (/\b(?:bent|chest height)$/.test(m[0]) && ARM_HELD_OUT.some((out) => out.test(`${sentence}${rest}`)))
        continue;
      const who = lastNamed(sentence, names);
      if (who !== null) out.add(who);
    }
  return [...out];
}

/** The last of `names` named in `sentence` (lower case), else the one when `names` has one, else null. */
function lastNamed(sentence: string, names: readonly string[]): string | null {
  let who: string | null = null;
  let at = -1;
  for (const name of names)
    for (const n of sentence.matchAll(new RegExp(`\\b${escapeRe(name.toLowerCase())}\\b`, 'g')))
      if (n.index > at) {
        at = n.index;
        who = name;
      }
  return who ?? (names.length === 1 ? names[0]! : null);
}

/**
 * Words checking one's stride: a stride or step checked, a stop, freeze or hold mid-stride, the front boot (lightly)
 * lifted or light, the weight on the rear boot (the hiking film's rounds 53 and 55, C2·S1: "Rosie checks her stride one
 * full stride behind and holds: rear boot weighted, front boot lifted, weight back … never feet together", stood with
 * her boots together, "a dead stand"; round 56's C2·S3, "weight on the rear boot with the front boot lightly lifted").
 */
const STRIDE_CHECKED = [
  /\bchecks? (?:his|her|their|its|the) (?:stride|step)\b/,
  /\b(?:stops?|stopped|freezes?|froze|halts?|halted|holds?|held|catches?|caught) mid[- ](?:stride|step)\b/,
  /\bfront (?:boot|foot|paw) (?:(?:lightly|slightly|just) )?(?:lifted|light|raised|off the ground)\b/,
  /\b(?:weight (?:back )?on the rear (?:boot|foot)|rear (?:boot|foot) weighted)\b/,
];

/**
 * Who of `names` (the shot's cast) a shot's words check the stride of (STRIDE_CHECKED): the last of them named before
 * those words in their sentence, else the one when `names` has one (stage.ts checkedStrides stands them so).
 */
export function strideCheckers(description: string, action: string, names: readonly string[]): string[] {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const out = new Set<string>();
  for (const re of STRIDE_CHECKED)
    for (const m of words.matchAll(new RegExp(re.source, 'g'))) {
      const sentence =
        words
          .slice(0, m.index)
          .split(/[.;\n!?]/)
          .at(-1) ?? '';
      const who = lastNamed(sentence, names);
      if (who !== null) out.add(who);
    }
  return [...out];
}

/**
 * Words kneeling one of the cast: down on one knee (a, her, both knees), kneels or kneeling, knelt, drops to a knee.
 */
const KNEELS = [
  /\bon\s+(?:one|a|her|his|their|its|both)\s+knees?\b/,
  /\bkneel(?:s|ing)?\b|\bknelt\b/,
  /\bdrops?\s+(?:down\s+)?(?:on)?to\s+(?:one|a|her|his|their|its)\s+knees?\b/,
];
/** Words before a kneel that refuse it ("never kneeling", "instead of kneeling", "rather than on one knee"). */
const KNEEL_REFUSED = /\b(?:never|not|no|nor|without|instead of|rather than)\b[^.;:,]{0,16}$/;

/**
 * Who of `names` (the shot's cast) a shot's words kneel (KNEELS, none refused): the last of them named before those
 * words in their sentence, else the one when `names` has one (steps.ts kneltStances kneels them). The hiking film's
 * rounds 61 to 64, C2·S5: "Rosie frame left on open dirt a full step clear of the root and boulder, down on ONE KNEE —
 * rear knee on dirt", blocked to offer her hand on her feet: "Rosie stands instead of kneeling".
 */
export function kneelers(description: string, action: string, names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const sentence of plainText(`${description}\n${action}`)
    .toLowerCase()
    .split(/[.;!?\n]/))
    for (const re of KNEELS)
      for (const m of sentence.matchAll(new RegExp(re.source, 'g'))) {
        if (KNEEL_REFUSED.test(sentence.slice(Math.max(0, m.index - 24), m.index))) continue;
        const who = lastNamed(sentence.slice(0, m.index), names);
        if (who !== null) out.add(who);
      }
  return [...out];
}

/**
 * Words opening one standing: it starts or opens with both boots (feet, paws) together, planted or flat, opens
 * boots-planted, opens halted or still, both boots on something at frame one, both boots on the same (or one) board,
 * plank, stone or spot (the hiking film's round 70, C3·S6: "both boots still on the same warm brown board with his
 * leading boot already tipping up at the heel", opened mid-stride, "a full stride across two boards"), no stride.
 */
const OPENS_STANDING = [
  /\bboth\s+(?:boots|feet|paws)\s+(?:still\s+)?on\s+(?:the\s+same|one)\s+(?:[a-z-]+\s+){0,3}?(?:board|plank|stone|rock|spot|mark|step)\b/,
  /\b(?:starts?|starting|opens?|opening|begins?)\b[^.;:!?]{0,30}?\bboth\s+(?:boots|feet|paws)\s+(?:together|planted|flat|side by side|level)\b/,
  /\b(?:starts?|opens?|begins?)\s+(?:with\s+)?(?:(?:his|her|their|its)\s+)?(?:boots?|feet|paws?)[- ]planted\b/,
  /\b(?:starts?|opens?|begins?)\s+(?:already\s+)?(?:halted|stopped|standing|still|at rest)\b/,
  /\b(?:frame one|first frame|opening frame)\b[^.;!?]{0,40}?\bboth\s+(?:boots|feet|paws)\b(?!\s+(?:lifted|off|clear|in the air))/,
  /\bno\s+stride\b/,
];

/**
 * Who of `names` (the shot's cast) a shot's words open standing (OPENS_STANDING): the last of them named before those
 * words in their sentence, else the one when `names` has one (steps.ts stoodStarts sets its walk off from a stand).
 * The hiking film's round 65, C3·S3: "Rosie STARTS with both boots together on the last boards … no stride", blocked as
 * a walk whose first frame is a stride: "Rosie starts mid-stride on the deck, not on the S1 mark".
 */
export function opensStanding(description: string, action: string, names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const sentence of plainText(`${description}\n${action}`)
    .toLowerCase()
    .split(/[.;!?\n]/))
    for (const re of OPENS_STANDING)
      for (const m of sentence.matchAll(new RegExp(re.source, 'g'))) {
        const who = lastNamed(sentence.slice(0, m.index), names);
        if (who !== null) out.add(who);
      }
  return [...out];
}

/**
 * Cues of a fear freeze in words: a chin buried, tucked, pressed, jammed or clamped (to the chest), shoulders hunched,
 * lifted, raised, hiked, bunched or drawn up (toward the ears: "shoulders-hunched"), elbows (slightly) out.
 */
const FEAR_CUES = [
  /\bchin\s+(?:(?:hard|firmly|tightly|deeply)\s+)?(?:buried|tucked|pressed|jammed|clamped)\b/,
  /\bshoulders?[\s-]+(?:(?:visibly|hard|high|tight(?:ly)?|right)\s+)?(?:hunched|lifted|raised|hiked|bunched|drawn\s+up|pulled\s+up)\b/,
  /\belbows?\s+(?:(?:slightly|wide|bent)\s+)?out\b/,
];
/** A fear freeze named: "an unmistakable fear freeze", "holds the freeze", "frozen with fear", "cowering". */
const FEAR_NAMED =
  /\b(?:fear|terror)[\s-]+freeze\b|\bholds?\s+(?:the|a|an|his|her|their|its)\s+(?:[a-z-]+\s+){0,3}?freeze\b|\bfrozen\s+(?:with|in|by)\s+(?:fear|terror)\b|\bcower(?:s|ed|ing)?\b/;
/** Words before a cue that refuse it ("not buried", "never hunching"). */
const FEAR_REFUSED = /\b(?:not|never|no|nor|without)\b[^.;:,]{0,12}$/;

/**
 * Who of `names` (the shot's cast) a shot's words freeze in fear: in one sentence, a fear freeze named (FEAR_NAMED) or
 * two cues of one (FEAR_CUES: chin, shoulders, elbows), none refused; the last of them named before the first of those
 * words in the sentence, else the one when `names` has one (stage.ts frozenStances stands them so). The hiking film's
 * rounds 40 to 64, C3·S1: "chin buried hard onto the chest, shoulders hunched toward the ears, elbows out and back,
 * weight on the rear foot", stood neutral: "Fear freeze not staged in the opening image"; C3·S2, "chin buried against
 * chest, shoulders lifted toward ears", "Close-up carries no fear pose".
 */
export function fearFrozen(description: string, action: string, names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const sentence of plainText(`${description}\n${action}`)
    .toLowerCase()
    .split(/[.;!?\n]/)) {
    const at: number[] = [];
    const named = FEAR_NAMED.exec(sentence);
    if (named && !FEAR_REFUSED.test(sentence.slice(Math.max(0, named.index - 24), named.index)))
      at.push(named.index);
    let cues = 0;
    let first = -1;
    for (const re of FEAR_CUES) {
      const m = [...sentence.matchAll(new RegExp(re.source, 'g'))].find(
        (x) => !FEAR_REFUSED.test(sentence.slice(Math.max(0, x.index - 24), x.index)),
      );
      if (!m) continue;
      cues++;
      if (first < 0 || m.index < first) first = m.index;
    }
    if (cues >= 2) at.push(first);
    if (!at.length) continue;
    const who = lastNamed(sentence.slice(0, Math.min(...at)), names);
    if (who !== null) out.add(who);
  }
  return [...out];
}

/**
 * Words turning a head during a shot: a head or face that swings, turns, snaps, whips, swivels or jerks, or one who
 * turns, swings or snaps the head (the hiking film's round 56, C2·S2: "In the first second the head swings a full 90
 * degrees back over his LEFT shoulder", the head already turned at the cut: "The head turn never happens"). Not
 * refused ("never turns his head"): HEAD_DOWN_REFUSED.
 */
const HEAD_TURNS = [
  /\b(?:head|face) (?:(?:then|slowly|sharply|quickly|suddenly) )?(?:swings?|turns?|snaps?|whips?|swivels?|jerks?)\b/,
  /\b(?:swings?|turns?|snaps?|whips?|swivels?|jerks?) (?:his|her|their|its|the) head\b/,
];

/**
 * Who of `names` (the shot's cast) a shot's action turns the head of during it (HEAD_TURNS): the last of them named
 * before those words in their sentence, else the one when `names` has one (stage.ts turnedHeads turns it after the
 * cut). The action only: the description is the shot's first frame.
 */
export function headTurners(action: string, names: readonly string[]): string[] {
  const words = plainText(action).toLowerCase();
  const out = new Set<string>();
  for (const re of HEAD_TURNS)
    for (const m of words.matchAll(new RegExp(re.source, 'g'))) {
      if (HEAD_DOWN_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) continue;
      const sentence =
        words
          .slice(0, m.index)
          .split(/[.;\n!?]/)
          .at(-1) ?? '';
      const who = lastNamed(sentence, names);
      if (who !== null) out.add(who);
    }
  return [...out];
}

/**
 * Words turning a head (back) over a shoulder: a head, face, chin, muzzle or gaze turned or looking (partway) back over
 * his, her, their, its or the (left or right) shoulder, or one who looks, glances, peeks or peers (back) over it (the
 * hiking film's round 67, C3·S7: "her head already turned partway back over her shoulder toward frame right", her look
 * at the mountain top behind her held 0.8 s and turned her round: "Rosie turns her back to the scene"; round 72's
 * C2·S2, "head rotated back over the LEFT shoulder", unread, looked round the shoulder away from the lens: "we see the
 * back of the skull"); not a camera's, over the shoulder of one ("framed over the right shoulder of Sammy"). Not refused
 * ("never looks back over her shoulder", "rather than back over her shoulder"): SHOULDER_LOOK_REFUSED, before the
 * words or between the head and the shoulder.
 */
const SHOULDER_LOOKS = [
  /\b(?:head|face|chin|muzzle|gaze)\b[^.;!?]{0,60}?\bover (?:his|her|their|its|the) (?:left |right )?shoulder\b(?! of\b)/,
  /\b(?:looks?|looking|looked|glances?|glancing|glanced|peeks?|peeking|peeked|peers?|peering)(?: back| round| around)? over (?:his|her|their|its|the) (?:left |right )?shoulder\b(?! of\b)/,
];
const SHOULDER_LOOK_REFUSED = /\b(?:never|not|nor|without|rather than|instead of)\b|n't\b/;

/**
 * Who of `names` (the shot's cast) a shot's words turn the head of (back) over a shoulder (SHOULDER_LOOKS): the last of
 * them named before those words in their sentence, else the one when `names` has one (beats.ts: a look of theirs
 * behind them goes over the shoulder, the body not turned round to it).
 */
export function shoulderLookers(description: string, action: string, names: readonly string[]): string[] {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const out = new Set<string>();
  for (const re of SHOULDER_LOOKS)
    for (const m of words.matchAll(new RegExp(re.source, 'g'))) {
      const head = words.slice(Math.max(0, m.index - 24), m.index + m[0].lastIndexOf(' over '));
      if (SHOULDER_LOOK_REFUSED.test(head.split(/[.;:,\n!?]/).at(-1) ?? '')) continue;
      const sentence =
        words
          .slice(0, m.index)
          .split(/[.;\n!?]/)
          .at(-1) ?? '';
      const who = lastNamed(sentence, names);
      if (who !== null) out.add(who);
    }
  return [...out];
}

/**
 * Words keeping one's looks to the head, the body left as it is: a head-only look or glance, "following him with her
 * head only", "head only tracking Sammy", "his head alone turns", "only her head turns", "turning only his head",
 * "without turning her body"; not a head only a little lowered ("her head only slightly lowered"), nor one only seen
 * ("head only visible above the rail"), but a head alone that turns only a little ("only her head turns a little to the
 * right": the hiking film's round 72, C3·S7, read as none, Rosie turned round to the mountain top behind her, "Rosie's
 * whole body turns away at mid-shot").
 */
const HEAD_ONLY =
  /\b(?:(?:(?:her|his|its|their|the) heads? (?:only|alone)|heads?[- ]only)\b(?! (?:slightly|a little|a touch|a few|just|barely|partly|half|visible|seen|showing|in frame|in the frame|above|over|clears?)\b)|(?:only (?:her|his|its|their|the) heads? (?:turns?|tracks?|follows?|moves?|swivels?|rotates?)|(?:turn(?:s|ing)?|track(?:s|ing)?|follow(?:s|ing)?|rotat(?:es|ing)?) only (?:her|his|its|their|the) heads?|without turning (?:her|his|its|their|the) (?:body|bodies|torso|chest|shoulders))\b)/g;

/** Words before a name that make it the one looked at, not the one looking ("following Pip", "eyes on Pip"). */
const LOOKED_AT =
  /\b(?:follow(?:s|ed|ing)?|track(?:s|ed|ing)?|watch(?:es|ed|ing)?|eye(?:s|d|ing)?|at|to|after|toward|towards|on)\s+$/;

/**
 * Who of `names` (the shot's cast) a shot's words keep the looks of to the head (HEAD_ONLY): the last of them named
 * before those words in their sentence but one looked at (LOOKED_AT: "following Pip with her head only"), all of them
 * where the sentence names them together ("both"), else the one when `names` has one (beats.ts: a look of theirs behind
 * them goes over the shoulder, the body not turned round to it). The hiking film's round 69, C3·S7: "She finishes a
 * small head-only glance right toward the mountain top … her body staying three-quarter frame left and her face
 * readable to the lens", her 0.8 s look at the mountain top behind her turned her round: "Rosie's reaction is played
 * with her back to the lens" (round 62's C1·S5 too: "following him with her head only", turned round square to the
 * lens to Sammy walking up behind her).
 */
export function headOnlyLooks(description: string, action: string, names: readonly string[]): string[] {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const out = new Set<string>();
  for (const m of words.matchAll(HEAD_ONLY)) {
    const sentence =
      words
        .slice(0, m.index)
        // a stop that ends a sentence, not a number's point ("at 0.58, following him with her head only")
        .split(/[.!?;](?=\s|$)|\n/)
        .at(-1) ?? '';
    let who: string | null = null;
    let at = -1;
    for (const name of names)
      for (const n of sentence.matchAll(new RegExp(`\\b${escapeRe(name.toLowerCase())}\\b`, 'g')))
        if (n.index > at && !LOOKED_AT.test(sentence.slice(0, n.index))) {
          at = n.index;
          who = name;
        }
    if (ALL_OF_THEM.test(sentence.slice(Math.max(0, at)))) for (const name of names) out.add(name);
    else if (who !== null) out.add(who);
    else if (names.length === 1) out.add(names[0]!);
  }
  return [...out];
}

/**
 * Words taking one of a shot's cast out of the frame past one of its sides: fully (completely, entirely, cleanly) out of
 * frame (or shot) past (through, beyond, off, over, across) the left or right (edge, border, side); exits, leaves or
 * clears frame left or right; exits, leaves, or walks, strides, steps or runs out (of frame) to, toward, past, through
 * or at the left or right; clears the left or right edge (the hiking film's rounds 66 and 67, C2·S3: "three easy
 * strides frame right so she is fully OUT of frame past the right edge on the final frame", her walk blocked to end
 * inside a locked medium: "Rosie never clears the right edge"). Not refused ("never leaves frame right"): EXIT_REFUSED.
 */
const FRAME_EXITS = [
  /\b(?:fully |completely |entirely |cleanly |clean )?out of (?:the )?(?:frame|shot),? (?:past|through|beyond|off|over|across) (?:the )?(?:frame[- ])?(left|right)\b/,
  /\b(?:exits?|exiting|leaves?|leaving|clears?|clearing) (?:the )?frame[- ](left|right)\b/,
  /\b(?:exits?|exiting|leaves?|leaving|(?:walks?|walking|strides?|striding|steps?|stepping|runs?|running) out)(?: of (?:the )?(?:frame|shot))? (?:to|toward|towards|past|through|at) (?:the )?(?:frame[- ])?(left|right)\b/,
  /\bclears? the (left|right) (?:edge|border|frame edge)\b/,
];
const EXIT_REFUSED = /\b(?:never|not|no|nor|without)\b[^.;:,]{0,24}$/;

/**
 * Who of `names` (the shot's cast) a shot's words take out of the frame (FRAME_EXITS), and past which side: the last of
 * them named before those words in their sentence, else the one when `names` has one (exits.ts walkOutOfFrame).
 */
export function frameExits(
  description: string,
  action: string,
  names: readonly string[],
): Map<string, 'left' | 'right'> {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const out = new Map<string, 'left' | 'right'>();
  for (const re of FRAME_EXITS)
    for (const m of words.matchAll(new RegExp(re.source, 'g'))) {
      if (EXIT_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) continue;
      const sentence =
        words
          .slice(0, m.index)
          .split(/[.;\n!?]/)
          .at(-1) ?? '';
      const who = lastNamed(sentence, names);
      if (who !== null && !out.has(who)) out.set(who, m[1] as 'left' | 'right');
    }
  return out;
}

/**
 * Words holding a shot's action to its end: "HOLD to the final frame", "holds it to the last frame", "holding the
 * brace until the end"; not a hold of a look, a head, a paw or a mark ("holds that eyeline to the final frame").
 */
const HELD_TO_THE_END =
  /\bhold(?:s|ing)?(?: (?:it|that|this|still|(?:the|that|this|his|her|their|its) (?:pose|brace|pitch|stance|lean|freeze|position)))? (?:to|until|till|through) the (?:very )?(?:final|last|end)\b/;
/**
 * Words holding a contact to a shot's end: a clasp, a grip, a hold, joined paws or hands, contact, then in its sentence
 * holding, held, staying, kept or remaining to, until or through the end, the final or last frame or beat ("Contact
 * holds unchanged to the final beat"), or the middle and final frames ("the joined paws hold in clear air between their
 * chests through middle and final frames"), or the verb first ("keeps the grip until the end"), or one that never
 * separates, parts, breaks or lets go (the hiking film's round 69, C2·S5: "the joined paws never separate"); not one let
 * go before ("stay clasped … until both are standing").
 */
const CONTACT_HELD_END = String.raw`\b(?:to|until|till|through) (?:the (?:very )?|(?:the )?(?:middle|mid-shot|mid|first|opening)(?: frames?)?,? and (?:the )?)(?:final|last|end)\b`;
const CONTACT_HELD = new RegExp(
  [
    String.raw`\b(?:contact|clasp|grip|handhold|joined (?:paws|hands)|(?:paws|hands) (?:stays? )?(?:joined|clasped|locked))\b[^.;!?]{0,40}?\b(?:holds?|held|holding|stays?|staying|kept|keeps?|remains?|remaining)\b[^.;!?]{0,50}?` +
      CONTACT_HELD_END,
    // the verb first: "keeps the grip until the end"
    String.raw`\b(?:holds?|holding|keeps?|keeping|kept|maintains?|maintaining)\s+(?:(?:the|her|his|their|its|that|this)\s+)?(?:contact|clasp|grip|handhold)\b[^.;!?]{0,30}?` +
      CONTACT_HELD_END,
    // never let go: "the joined paws never separate"
    String.raw`\b(?:contact|clasp|grip|handhold|joined (?:paws|hands)|(?:paws|hands) (?:stays? )?(?:joined|clasped|locked))\b[^.;!?]{0,30}?\bnever (?:separates?|parts?|breaks?|releases?|lets? go|loosens?|comes? apart)\b`,
  ].join('|'),
);

/** Whether a shot's words hold a contact to its end (CONTACT_HELD: stage.ts heldContacts keeps its gesture so). */
export function contactHeld(description: string, action = ''): boolean {
  return CONTACT_HELD.test(plainText(`${description}\n${action}`).toLowerCase());
}

/**
 * Words joining two of the cast's paws or hands: paws or hands (already, still) clasped, joined, locked or linked;
 * joined, clasped, linked or locked paws or hands; one's paw or hand closed, clasped, resting, held or tucked in
 * another's palm, paw or hand; hand in hand, paw in paw; holding hands or paws.
 */
const JOINED_PAWS =
  /\b(?:(?:paws|hands) (?:already |still |firmly )?(?:clasped|joined|locked|linked)|(?:joined|clasped|linked|locked) (?:paws|hands)|(?:paw|hand) (?:already |still |firmly )?(?:closed|clasped|rests?|resting|held|tucked) in (?:his|her|their|its|[a-z]+['’]s) (?:(?:right|left|open|offered|near|far) )?(?:palm|paw|hand)|hand in hand|paw in paw|holding (?:hands|paws))\b/g;
/** Words putting what their sentence joins there from its shot's first frame. */
const FROM_FRAME_ONE = /\b(?:frame one|frame 1|first frame|opening frame|already)\b/;
/** Words refusing a join just before it ("never clasped", "not yet joined", "before their paws are joined"). */
const JOIN_REFUSED = /\b(?:never|not|no|nor|without|before|until|yet)\b|n't\b/;

/**
 * Whether a shot's words join two of its cast's paws or hands from its first frame (JOINED_PAWS in a sentence with
 * FROM_FRAME_ONE, not refused: stage.ts claspedStarts offers the hand there). The hiking film's round 69, C2·S5: "Frame
 * one: paws already clasped in clear air between their chests", "his near left paw closed IN her palm at frame one",
 * blocked kneeling and seated with no hand held out: "The clasp of paws never happens".
 */
export function claspedFromFrameOne(description: string, action = ''): boolean {
  // a stop that ends a sentence, not a number's point ("torsos 0.35 m apart, his left paw closed in her right paw")
  for (const sentence of plainText(`${description}\n${action}`)
    .toLowerCase()
    .split(/[.!?;](?=\s|$)|\n/)) {
    if (!FROM_FRAME_ONE.test(sentence)) continue;
    for (const m of sentence.matchAll(JOINED_PAWS))
      if (!JOIN_REFUSED.test(sentence.slice(Math.max(0, m.index - 16), m.index))) return true;
  }
  return false;
}

/** Words naming whose palm, paw or hand holds a clasp: in his, her, their or its own, or in one's by name; a palm up. */
const CLASP_HOLDER =
  /\bin (?:(his|her|their|its)|([a-z]+)['’]s) (?:(?:right|left|open|offered|near|far) )?(?:palm|paw|hand)\b|\b(?:palm[- ]up|open[- ]palm(?:ed)?)\b/;

/**
 * Who of `names` (a shot's cast) holds the clasp a shot's words join (CLASP_HOLDER, the first such words): the one
 * named there ("in Rosie's palm"), else the last of them named before those words in the shot's words ("Rosie …
 * down on ONE KNEE … Her right elbow bent 90 with an open palm-up paw"), else null.
 */
export function claspHolder(description: string, action: string, names: readonly string[]): string | null {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const m = CLASP_HOLDER.exec(words);
  if (!m) return null;
  const named = m[2] ? names.find((n) => n.toLowerCase() === m[2]) : undefined;
  if (named) return named;
  let who: string | null = null;
  let at = -1;
  for (const name of names)
    for (const n of words
      .slice(0, m.index)
      .matchAll(new RegExp(`\\b${escapeRe(name.toLowerCase())}\\b`, 'g')))
      if (n.index > at) {
        at = n.index;
        who = name;
      }
  return who;
}

/**
 * Words keeping one's body where it is through a shot: its hips, boots, feet, legs or body, alone or in a list with its
 * knees, paws or hands, that do not or never move, shift or budge ("Hips, boots and paws do not move"); not paws or
 * hands alone, a gesture held (BODY_PART_STILL: the list must name one of them). The hiking film's round 66, C2·S2,
 * blocked with a sit on the ground 1.9 s in: "He sits down at the end of S2, then is braced standing again in S4"
 * (a critical).
 */
const STILL_PART = String.raw`(?:hips|boots|feet|legs|knees|body|paws|hands)`;
const BODY_KEPT_STILL = new RegExp(
  String.raw`\b${STILL_PART}(?:(?:,\s*|\s+)(?:and\s+|or\s+)?${STILL_PART})*\s+(?:do\s+not|does\s+not|don't|doesn't|never)\s+(?:move|shift|budge)\b`,
  'g',
);
const BODY_PART_STILL = /\b(?:hips|boots|feet|legs|body)\b/;

/**
 * Words that set one down: a fall, a sit, a kneel ("sprawls", "goes down", "seated", "on his knees"), a landing on
 * something; not a boot's, a foot's or a paw's landing (the hiking film's round 69, C2·S1: "leading boot about to land
 * on the root … hold to the final frame", its trip let go to a sit on the ground, "Trip ends in a crumple, not the
 * braced hello").
 */
const SET_DOWN =
  /\b(?:falls?|fell|falling|sprawl(?:s|ed|ing)?|tumbl(?:e|es|ed|ing)|toppl(?:e|es|ed|ing)|collaps(?:e|es|ed|ing)|go(?:es)? down|went down|sits?|sitting|sat|seated|kneel(?:s|ing)?|knelt|crouch(?:es|ed|ing)?|squat(?:s|ted|ting)?|(?<!\b(?:boots?|feet|foot|paws?|heels?|toes?|soles?|hoofs?|hooves)\b[^.;:,!?]{0,24})lands? on|on (?:his|her|their|its) (?:knees|rump|bottom|backside|seat))\b/;

/**
 * Who of `names` (the shot's cast) a shot's words hold to its end on their feet: words that hold its action there
 * (HELD_TO_THE_END) or keep its body where it is (BODY_KEPT_STILL) in a shot whose words set nobody down (SET_DOWN);
 * the last of `names` named before the hold in its sentence, else the one when `names` has one (held.ts keeps a trip
 * of theirs off the ground).
 */
export function heldOnTheirFeet(description: string, action: string, names: readonly string[]): string[] {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  if (SET_DOWN.test(words)) return [];
  const out = new Set<string>();
  const holds = [
    ...words.matchAll(new RegExp(HELD_TO_THE_END.source, 'g')),
    ...[...words.matchAll(BODY_KEPT_STILL)].filter((m) => BODY_PART_STILL.test(m[0])),
  ];
  for (const m of holds) {
    const sentence =
      words
        .slice(0, m.index)
        .split(/[.\n!?]/)
        .at(-1) ?? '';
    let who: string | null = null;
    let at = -1;
    for (const name of names)
      for (const n of sentence.matchAll(new RegExp(`\\b${escapeRe(name.toLowerCase())}\\b`, 'g')))
        if (n.index > at) {
          at = n.index;
          who = name;
        }
    if (who === null && names.length === 1) who = names[0]!;
    if (who !== null) out.add(who);
  }
  return [...out];
}

/**
 * Words setting one's paws or hands on a thing to brace or lean on it ("chest and BOTH paws flat on the bark", "both
 * paws pressed against the trunk", "hips and paws braced to the bark"): the word after on or against, or after braced,
 * pressed, pinned or flat to or into (and an article), the thing's (the hiking film's round 68, C2·S2: "hips and paws
 * braced to the bark", read as no brace, Sammy left turned off the trunk: "Look-back brace has no trunk to brace
 * against").
 */
const BRACED_ON =
  /\b(?:paws?|hands?|palms?)\b[^.;:!?\n]{0,30}?\b(?:on|against|(?:braced|pressed|pinned|flat) (?:to|into))\s+(?:(?:the|his|her|its|their)\s+)?([a-z][a-z-]*)/g;

/**
 * The things a shot's words brace the paws or hands of each of `names` (the cast) on (BRACED_ON), by name: the last of
 * `names` named before the words in their sentence, else `alone` (the shot's one member, when it has one; by default
 * the one of `names` when it has one) (held.ts bracedTrips).
 */
export function bracedOn(
  description: string,
  action: string | undefined,
  names: readonly string[],
  alone: string | null = names.length === 1 ? names[0]! : null,
): Map<string, string[]> {
  const words = plainText(`${description}\n${action ?? ''}`).toLowerCase();
  const out = new Map<string, string[]>();
  for (const m of words.matchAll(BRACED_ON)) {
    const sentence =
      words
        .slice(0, m.index)
        .split(/[.\n!?]/)
        .at(-1) ?? '';
    let who: string | null = null;
    let at = -1;
    for (const name of names)
      for (const n of sentence.matchAll(new RegExp(`\\b${escapeRe(name.toLowerCase())}\\b`, 'g')))
        if (n.index > at) {
          at = n.index;
          who = name;
        }
    who ??= alone;
    if (who === null) continue;
    out.set(who, [...(out.get(who) ?? []), m[1]!]);
  }
  return out;
}

/**
 * Words turning one three-quarters toward a side of the frame: "both rotate three-quarters to face up-trail frame
 * right", "then rotates her whole body to three-quarter facing frame LEFT"; not a stance ("body three-quarter to
 * frame RIGHT"), nor a turn to a side the audience does not see ("turned three-quarters right").
 */
const THREE_QUARTER_TURN =
  /\b(?:rotat(?:e|es|ed|ing)|turn(?:s|ed|ing)?|pivot(?:s|ed|ing)?|swivel(?:s|led|ling)?)\b[^.;!?\n]{0,40}?\bthree[- ]quarters?\b[^.;!?\n]{0,40}?\bframe[- ](left|right)\b/g;
/** Words naming all of a shot's cast at once ("both rotate", "the two turn"). */
const ALL_OF_THEM = /\b(?:both|the two|the pair|they|together)\b/;

/**
 * The side of the frame a shot's words turn each of `names` (the shot's cast) three-quarters toward
 * (THREE_QUARTER_TURN), by name: the last of `names` named before the turn in its sentence, all of them where the
 * sentence names them together ("both"), else the one when `names` has one (beats.ts faceThreeQuarters, open.ts
 * threeQuarterBeats).
 */
export function threeQuarterTurns(
  description: string,
  action: string,
  names: readonly string[],
): Map<string, 'left' | 'right'> {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const out = new Map<string, 'left' | 'right'>();
  for (const m of words.matchAll(THREE_QUARTER_TURN)) {
    const side = m[1] as 'left' | 'right';
    const sentence =
      words
        .slice(0, m.index)
        .split(/[.\n!?;]/)
        .at(-1) ?? '';
    let who: string | null = null;
    let at = -1;
    for (const name of names)
      for (const n of sentence.matchAll(new RegExp(`\\b${escapeRe(name.toLowerCase())}\\b`, 'g')))
        if (n.index > at) {
          at = n.index;
          who = name;
        }
    if (ALL_OF_THEM.test(sentence.slice(Math.max(0, at)))) for (const name of names) out.set(name, side);
    else if (who !== null) out.set(who, side);
    else if (names.length === 1) out.set(names[0]!, side);
  }
  return out;
}

/** How a shot's words tilt its camera (cameraTilt). */
export interface CameraTilt {
  /** Degrees below the horizontal its camera looks (negative: above it); null for none they give. */
  deg: number | null;
  /** Whether `deg` is the words' own number ("tilted down 15°"), not read from a word ("slightly"). */
  exact: boolean;
  /** At most this far down ("tilted down no more than 15°"); null for no limit. */
  most: number | null;
  /** The horizon kept above the frame's top ("no sky band"). */
  horizon: boolean;
}

/** Degrees down a slight tilt, a high angle and a steep tilt look (cameraTilt). */
export const TILT_SLIGHT_DEG = 6;
export const TILT_HIGH_ANGLE_DEG = 20;
export const TILT_STEEP_DEG = 25;
/** Degrees down a tilt the words give no amount look ("tilted down enough that pines fill the background"). */
export const TILT_PLAIN_DEG = 10;

const TILT = String.raw`\btilt(?:ed|s|ing)?`;
const DEGREES = String.raw`(\d{1,2}(?:\.\d)?) ?(?:°|º|degrees?\b|deg\b)`;
const TILT_MOST = new RegExp(
  String.raw`${TILT} down (?:by )?(?:no more than|at most|not more than) ${DEGREES}`,
);
const TILT_DOWN = [
  new RegExp(String.raw`${TILT} down (?:by )?(?:about |around |roughly |some |at least |a full )?${DEGREES}`),
  new RegExp(String.raw`${TILT} ${DEGREES} down`),
];
const TILT_UP = [
  new RegExp(String.raw`${TILT} up (?:by )?(?:about |around |roughly |some )?${DEGREES}`),
  new RegExp(String.raw`${TILT} ${DEGREES} up`),
];
const TILT_SLIGHTLY = new RegExp(
  String.raw`${TILT} (?:down (?:slightly|a little|a touch|gently)|(?:slightly|a little|a touch|gently) down)\b`,
);
const TILT_STEEPLY = new RegExp(
  String.raw`${TILT} (?:down (?:steeply|sharply|hard|well|far enough|far)|(?:steeply|sharply|well|far) down)\b`,
);
/** A tilt down the words give no amount (a head's tilt is none: "his head tilted down"). */
const TILT_PLAIN = new RegExp(
  String.raw`(?<!\b(?:heads?|chins?|faces?|gaze|eyes|snouts?|muzzles?|noses?) )${TILT} down\b`,
);
const HIGH_ANGLE = /\bhigh[- ]angle\b/;
/**
 * Words that keep the sky out of the frame: "no sky band", "with no empty sky", the sky in a list no part of which
 * enters the frame ("no part of the bridge, rail, water or sky enters frame"), the sky falling, staying or kept outside
 * or out of the frame ("all water and all sky fall outside the frame"), the sky kept out. The hiking film's round 65,
 * C3·S2 and C3·S5, heard as none: "Sky and water still in the re-angled close-up".
 */
const NO_SKY = new RegExp(
  [
    String.raw`\b(?:no |without (?:a |an |any )?)(?:empty )?sky\b`,
    String.raw`\bno (?:part of )?(?:the )?(?:[a-z-]+,? (?:or |and |nor )?){0,6}sky (?:band )?(?:enters?|shows?|appears?|in (?:the )?frame)\b`,
    String.raw`\b(?:all |any |the )?sky (?:band )?(?:falls?|stays?|is kept|kept|remains?|is) (?:well )?(?:outside|out of) (?:the )?(?:frame|shot|picture)\b`,
    String.raw`\b(?:keeps?|keeping|kept|leaves?|leaving) (?:the |all |any )?sky (?:band )?out\b`,
  ].join('|'),
);
/**
 * Words that stand the camera at a body's height ("at panda eye height", "at seated chest height"), not above it ("lens
 * raised a head above his eye height").
 */
const BODY_HEIGHT =
  /(?<!\babove (?:(?:his|her|their|its|the|a|an) )?(?:[a-z]+ )?)\b(?:eye|chest|shoulder|hip|waist|knee)[- ](?:height|level)\b/;

/**
 * How a shot's words tilt its camera (its description: its camera's words): down so many degrees
 * ("tilted down 15°", "tilted 10° down"), up so many (negative: "tilted up 10°"), slightly
 * (TILT_SLIGHT_DEG), from a high angle (TILT_HIGH_ANGLE_DEG) or steeply ("tilted down far enough that
 * the arched deck spans the frame": TILT_STEEP_DEG), or down by no amount given (TILT_PLAIN_DEG: the hiking
 * film's round 26, C3·S2's "tilted down enough that pines and bank fill the background with no sky band", left
 * level at eye height with its sky band); at most so far down ("tilted down no more than
 * 15°"); and the horizon kept above the frame's top ("no sky band"), unless the words stand the camera
 * at a body's height (an eye or chest height) and tilt it no way. Null when they do none of these.
 * The hiking film's round 24, scene 3: "camera 40° off the deck axis and above rail height, tilted
 * down 15° so no sky band", staged at eye level ("S4 is at eye level, not raised and tilted down").
 */
export function cameraTilt(description: string): CameraTilt | null {
  const words = plainText(description);
  const most = TILT_MOST.exec(words);
  const down = most ? null : TILT_DOWN.map((re) => re.exec(words)).find((m) => m);
  const up = TILT_UP.map((re) => re.exec(words)).find((m) => m);
  const exact = down ? Number(down[1]) : up ? -Number(up[1]) : null;
  const vague =
    exact !== null
      ? null
      : TILT_STEEPLY.test(words)
        ? TILT_STEEP_DEG
        : HIGH_ANGLE.test(words)
          ? TILT_HIGH_ANGLE_DEG
          : TILT_SLIGHTLY.test(words)
            ? TILT_SLIGHT_DEG
            : !most && TILT_PLAIN.test(words)
              ? TILT_PLAIN_DEG
              : null;
  const deg = exact ?? vague;
  const tilted = deg !== null || !!most;
  const horizon = NO_SKY.test(words) && (tilted || !BODY_HEIGHT.test(words));
  if (deg === null && !most && !horizon) return null;
  return { deg, exact: exact !== null, most: most ? Number(most[1]) : null, horizon };
}

/**
 * Words lowering a shot's heads: a head lowered, bowed, dropped or down ("head-down"), a chin tucked, buried, pressed
 * or sunk or to the chest, one who lowers or bows the head, a look or the eyes down at something (not down a trail, a
 * path or the like: along it). The hiking film's round 24: "He speaks with chin tucked and head lowered so the downward
 * look reads in silhouette", "head clearly lowered to the water"; rounds 40 to 64's C3·S2, "chin buried against the
 * chest", the head level on its look at the water: "Close-up carries no fear pose".
 */
const HEAD_DOWN = [
  /\bheads?[- ](?:(?:is|are|held|kept|stays?|clearly|visibly|deeply|slightly|fully|still) )*(?:lowered|bowed|down|dropped|hung|hanging|tucked)\b/,
  /\b(?:lowers?|lowering|lowered|bows?|bowing|bowed|drops?|dropping|dropped|hangs?|hanging|hung|ducks?|ducking|ducked) (?:his|her|their|its|the) heads?\b/,
  /\bchins? (?:(?:is|held|kept|stays?|clearly|visibly) )*(?:tucked|buried|pressed|sunk|jammed|down|dropped|lowered|to (?:his|her|their|its|the) chests?)\b/,
  /\b(?:looks?|looking|gazes?|gazing|stares?|staring|peers?|peering|glances?|glancing|eyes?) (?:straight |right |far )?down\b(?! (?:the |a |an )?(?:trail|path|road|deck|bridge|line|lane|hill|slope|street|corridor|hall|valley|river|stream|track|way|aisle|row)s?\b)/,
];
/** Words before a lowered head that refuse it ("never looking down", "not bowed"). */
const HEAD_DOWN_REFUSED = /\b(?:never|not|no|nor|without)\b[^.;:,]{0,16}$/;

/**
 * Words laying a cheek on what one holds: "chest and LEFT CHEEK flat on the bark", "her cheek pressed against the
 * trunk", "right cheek to the post"; not one lifted off it ("his cheek lifts off the bark").
 */
const CHEEK_LAID =
  /\b(?:(left|right) )?cheeks?\b(?: (?:is|are|stays?|kept|held|rests?|resting|lies|lying|laid|pressed|squashed|flat|flush|firmly|tight))* (?:on|against|to|onto|into)\b/;

/**
 * The cheek a shot's words lay on what one holds (CHEEK_LAID, none they refuse: "No cheek on the bark"): 'left' or
 * 'right' where they name it, 'either' where they do not, null for none (beats.ts cheekLookPoint: a hug's look at
 * what it hugs lays the head on that cheek).
 */
export function cheekLaid(description: string, action = ''): 'left' | 'right' | 'either' | null {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(new RegExp(CHEEK_LAID.source, 'g'))) {
    if (HEAD_DOWN_REFUSED.test(words.slice(0, m.index))) continue;
    return (m[1] as 'left' | 'right' | undefined) ?? 'either';
  }
  return null;
}

/** Whether a shot's words lower its heads (HEAD_DOWN): a look at a thing in it bows the head (beats.ts). */
export function headLowered(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const re of HEAD_DOWN)
    for (const m of words.matchAll(new RegExp(re.source, 'g')))
      if (!HEAD_DOWN_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) return true;
  return false;
}

/**
 * Words standing a shot's camera where another shot's stands: the exact, same or identical position, camera, set-up or
 * placement of (or as) shot N of the scene ("locked at the EXACT meadow-side position, height and lens of S2"); not
 * the same side of the axis as it.
 */
const CAMERA_MATCH =
  /\b(?:exact|same|identical)\b[^.;]{0,40}?\b(?:position|camera|set-?up|placement)\b[^.;]{0,40}?\b(?:of|as)\s+(?:c\d+\W?)?s(\d+)\b/;
/**
 * The same, by shot N's own: at, to or from its position, set-up, placement, slot or camera, a word or two before it
 * ("meadow-side camera at S2's exact position and height", "Lock S7 to S2's slot"); not a possessive without such a
 * word ("S2's camera pushes in").
 */
const CAMERA_MATCH_OWN =
  /\b(?:at|to|from)\s+(?:c\d+\W?)?s(\d+)['\u2019]s\s+(?:[a-z-]+\s+){0,2}?(?:position|set-?up|placement|slot|camera)\b/;

/**
 * The shot (its number in the scene, from 1) whose camera a shot's words stand its camera at (CAMERA_MATCH,
 * CAMERA_MATCH_OWN), or null (the hiking film's round 26 and 27, C1·S7: "locked at the EXACT meadow-side position,
 * height and lens of S2", solved afresh: "S7 is not the S2 camera"; round 37, C1·S5: "at S2's exact position and
 * height", "S5 is not at S2's camera slot").
 */
export function cameraMatchOf(description: string): number | null {
  const text = plainText(description).toLowerCase();
  const m = CAMERA_MATCH.exec(text) ?? CAMERA_MATCH_OWN.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * Words opening a shot on the frame shot N ended on: its first or opening frame identical to, the same as or matching
 * that shot's last, final or closing one ("First frame identical to C2·S5's last"); not a pose opened as another ended
 * ("Open exactly as C2·S2 ended", framed anew).
 */
const OPENS_ON_LAST =
  /\b(?:first|opening) frame\b[^.;:]{0,20}?\b(?:identical to|(?:the )?same as|match(?:es|ing)?)\s+(?:c\d+\W?)?s(\d+)['\u2019]s\s+(?:last|final|closing|end)\b/;

/**
 * The shot (its number in the scene, from 1) on whose last frame a shot's words open it (OPENS_ON_LAST), or null (the
 * hiking film's round 46, C2·S6: "First frame identical to C2·S5's last", its camera turned off the jump cut that made
 * and, no turn clear of the pine, pulled back half as far again: "S6 opens much wider from a different height").
 */
export function opensOnLastOf(description: string, action = ''): number | null {
  const m = OPENS_ON_LAST.exec(plainText(`${description}\n${action}`).toLowerCase());
  return m ? Number(m[1]) : null;
}

/**
 * Words keeping a shot's walk at one size in the frame: "parallel to the sensor", "at constant scale", "at a constant
 * size" (the hiking film's round 45, C1·S5: "three long strides in true right profile parallel to the sensor at constant
 * scale"); not a refusal ("not at constant scale").
 */
const STEADY_WALK =
  /\b(?:(?:at|with|in) (?:a )?constant (?:scale|size)|parallel to the (?:sensor|lens|camera|frame|film plane|image plane|picture plane))\b/;

/**
 * Whether a shot's words keep its walks at one size in the frame (STEADY_WALK): the shot results say how far one comes
 * at the camera or goes from it (results.ts).
 */
export function steadyWalkAsked(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(new RegExp(STEADY_WALK.source, 'g')))
    if (!/\b(?:not|never|no)\s+(?:\w+\s+)?$/.test(words.slice(Math.max(0, m.index - 16), m.index)))
      return true;
  return false;
}

/**
 * Who of `names` (the shot's cast) a shot's words aim another's eyes at, by the one whose they are: an eyeline, eyes or
 * gaze to, toward, at, after or on one named ("eyeline off-screen left to Sammy", "eyes off frame right after Sammy",
 * "eyeline held on Sammy at frame left", "chest and eyes three-quarters right at Sammy"; not "eyes level with Sammy's
 * near eye", nor "into Sammy's near eyeline"). One of `names` may be looked at off the shot; the one whose eyes they
 * are is the last of `lookers` (the shot's cast) but it named before them in their sentence, else the only other one. The hiking film's round 45, C3·S3: "eyeline off-screen left to
 * Sammy", blocked with no look, the face opened to the lens: "Rosie never turns back to Sammy; eyeline goes to the
 * lens".
 */
export function eyelinesOf(
  description: string,
  action: string,
  names: readonly string[],
  lookers: readonly string[] = names,
): Map<string, string> {
  const out = new Map<string, string>();
  if (names.length < 2) return out;
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const esc = (x: string) => x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    String.raw`\b(?:eyeline|eye-line|eyes|gaze)\b[^.;:!?\n]{0,60}?\b(?:to|toward|towards|at|after|on)\s+(?:off[- ](?:screen|frame)\s+(?:left|right)\s+(?:to\s+)?)?(${names.map(esc).join('|')})\b`,
    'g',
  );
  for (const m of words.matchAll(re)) {
    const target = names.find((x) => x.toLowerCase() === m[1]);
    if (!target) continue;
    const sentence =
      words
        .slice(0, m.index)
        .split(/[.\n!?]/)
        .at(-1) ?? '';
    let who: string | null = null;
    let at = -1;
    for (const name of lookers) {
      if (name === target) continue;
      for (const n of sentence.matchAll(new RegExp(`\\b${esc(name)}\\b`, 'g')))
        if (n.index > at) {
          at = n.index;
          who = name;
        }
    }
    const others = lookers.filter((x) => x !== target);
    if (who === null && others.length === 1) who = others[0]!;
    if (who !== null && !out.has(who)) out.set(who, target);
  }
  return out;
}

/** A side of the frame an eyeline goes off to: "off frame right", "off-screen LEFT", "at frame left", "frame right". */
const EYELINE_SIDE = String.raw`(?:off[- ](?:screen|frame)[- ]|(?:(?:at|to|toward|towards) )?(?:the )?frame[- ])(left|right)\b`;

/**
 * The side of the frame a shot's words send an eyeline at `target` off to: before the name ("eyes off frame right after
 * Sammy", "eyeline off-screen left to Sammy", "her eyeline reads frame left at Sammy") or just after it ("eyeline held on
 * Sammy at frame left"); null where they give none. The hiking film's round 48, C1·S6: "eyes off frame right after
 * Sammy", the look at where Sammy was last seen on her other side, "Rosie turns the wrong way".
 */
export function eyelineSideOf(description: string, action: string, target: string): 'left' | 'right' | null {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const who = target.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const eyes = String.raw`\b(?:eyeline|eye-line|eyes|gaze)\b[^.;:!?\n]{0,60}?`;
  const before = new RegExp(String.raw`${eyes}${EYELINE_SIDE}[^.;:!?\n]{0,30}?\b${who}\b`);
  const after = new RegExp(String.raw`${eyes}\b${who}\b[^.;:!?\n]{0,12}?${EYELINE_SIDE}`);
  const m = before.exec(words) ?? after.exec(words);
  return m ? (m[1] as 'left' | 'right') : null;
}

/** A count of widths in words: "half a", "a", "one", "two", "three", "1.5". */
const WIDTH_COUNT = String.raw`(half an?|an? half|half|an?|one|two|three|\d+(?:\.\d+)?)`;
/**
 * Words keeping two of the cast a number of body or head widths apart: "with only HALF a body-width of clear air
 * between silhouettes", "heads exactly ONE head-width apart", "a body width of space between them"; not a margin or
 * a room ("a body-width of margin from each frame edge", "a head's width of headroom"), nor what stands between ("a
 * body width of grass between post and Rosie").
 */
const PAIR_GAP = new RegExp(
  String.raw`\b${WIDTH_COUNT}[\s-]+(body|head)['\u2019]?s?[\s-]?widths?\s+(?:of\s+(?:clear\s+|empty\s+|open\s+)?(?:air|space|gap|daylight)\s+between|apart)\b`,
);

/**
 * The gap a shot's words keep between two of its cast (PAIR_GAP): how many body or head widths of air, or null. The
 * hiking film's round 45: C2·S7, "only HALF a body-width of clear air between silhouettes", walked two apart ("Sammy is
 * a full stride ahead … roughly two body-widths of clear air"); C3·S8, "heads exactly ONE head-width apart", two to
 * three apart ("Payoff pair split by dead space").
 */
export function pairGap(description: string, action = ''): { unit: 'body' | 'head'; count: number } | null {
  const m = PAIR_GAP.exec(plainText(`${description}\n${action}`).toLowerCase());
  if (!m) return null;
  const n = m[1]!;
  const count = n.includes('half')
    ? 0.5
    : /^an?$|^one$/.test(n)
      ? 1
      : n === 'two'
        ? 2
        : n === 'three'
          ? 3
          : Number(n);
  return Number.isFinite(count) && count >= 0 ? { unit: m[2] as 'body' | 'head', count } : null;
}

/** Shares of the frame's height in words (figureShare). */
const FRAME_HEIGHT_SHARES: Readonly<Record<string, number>> = {
  half: 1 / 2,
  'two thirds': 2 / 3,
  'a third': 1 / 3,
  'one third': 1 / 3,
  'three quarters': 3 / 4,
  'a quarter': 1 / 4,
};

/**
 * The share of the frame's height a shot's words give its figures ("both figures at least two-thirds of frame
 * height", "both pandas read at about half frame height", "Sammy … occupying at least HALF of frame height": said
 * of the figures, the cast or one of `names`, within 60 characters before it), or null. The hiking film's round 43,
 * C2·S1: "both figures at least two-thirds of frame height … no sky band", framed at 40 to 45 %.
 */
export function figureShare(description: string, names: readonly string[] = []): number | null {
  const who = [
    'figures?',
    'pandas?',
    'bodies',
    'both',
    'pair',
    'mannequins?',
    ...names.map((n) => plainText(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  ].join('|');
  const m = new RegExp(
    String.raw`\b(?:${who})\b[^.;!?\n]{0,60}?\b(half|two[- ]thirds|a third|one[- ]third|three[- ]quarters|a quarter|0?\.\d{1,2})\s+(?:of\s+)?(?:the\s+)?frame(?:'s)?\s+height\b`,
  ).exec(plainText(description));
  if (!m) return null;
  const share = FRAME_HEIGHT_SHARES[m[1]!.replace('-', ' ')] ?? Number(m[1]);
  return share > 0.1 && share <= 1 ? share : null;
}

/** Words framing a shot chest-up ("Chest-up medium close", "from the chest up"). */
const CHEST_UP_WORDS =
  /\b(?:chest-up|chest up (?:medium|close|single|shot|two[- ]shot|frame|framing)|from (?:the|his|her|their|its) chests? up)\b/;

/**
 * Whether a shot's words frame it chest-up (CHEST_UP_WORDS), not refused ("not chest-up"): its camera covers
 * solver.ts CHEST_UP of its people (the hiking film's round 26: "Chest-up medium close", framed waist-up).
 */
export function chestUp(description: string): boolean {
  const words = plainText(description).toLowerCase();
  const m = CHEST_UP_WORDS.exec(words);
  return !!m && !HEAD_DOWN_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index));
}

/**
 * Words keeping named things out of a shot's frame: "no root or boulder in frame", "no root, boulder or foreground
 * prop anywhere in frame", "No root or trunk in frame" (up to three words an item, the list joined by commas, "or",
 * "nor" or "and").
 */
const KEPT_OUT_NAMED =
  /\bno ((?:(?!anywhere\b)[a-z-]+ ){0,2}(?!anywhere\b)[a-z-]+(?:(?:,? or |,? nor |,? and |, )(?:(?!anywhere\b)[a-z-]+ ){0,2}(?!anywhere\b)[a-z-]+)*) (?:anywhere )?(?:in|enters?|inside|within) (?:the |any )?(?:frame|shot|picture|border)s?\b/g;
/** Words naming no one thing a frame keeps out (keptOutNames leaves them to the words keeping every prop out). */
const KEPT_OUT_GENERAL: ReadonlySet<string> = new Set([
  'prop',
  'thing',
  'object',
  'hardware',
  'clutter',
  'one',
]);

/**
 * The things a shot's words keep out of its frame by name (KEPT_OUT_NAMED), each the last word of its item, singular:
 * "no root, boulder or foreground prop anywhere in frame" keeps out a root and a boulder (a "prop" names no one thing:
 * KEPT_OUT_GENERAL); [] when they name none. The hiking film's rounds 45 to 47, C2·S3: "no root or boulder in frame",
 * the pine's root and the rock beside it filling the right of Rosie's frame, "Root and boulder still in Rosie's frame".
 */
export function keptOutNames(description: string, action = ''): string[] {
  const out = new Set<string>();
  for (const m of plainText(`${description}\n${action}`).toLowerCase().matchAll(KEPT_OUT_NAMED))
    for (const item of m[1]!.split(/,? or |,? nor |,? and |, /)) {
      const word = item.trim().split(' ').pop()!;
      const one = /[^s]s$/.test(word) ? word.slice(0, -1) : word;
      if (one && !KEPT_OUT_GENERAL.has(one)) out.add(one);
    }
  return [...out];
}

/** The words between a list of things and "out of frame" ("kept", "stay", "well", "entirely"): never one of the things. */
const LISTED_LINK = String.raw`(?:are|is|all|both|kept|stays?|remains?|well|clearly|entirely|completely|fully|totally|wholly|always)`;
/** One thing in such a list: up to three words, none of them a LISTED_LINK. */
const LISTED_ITEM = String.raw`(?:(?!${LISTED_LINK}\b)[a-z-]+ ){0,2}(?!${LISTED_LINK}\b)[a-z-]+`;
/**
 * Words listing things a shot's frame keeps out: "hero root, boulder and trunk out of frame", "the post and plank
 * outside the frame", "so the hero root, boulder and trunk are entirely OUT of frame" (a list after a comma, a stop or a
 * bracket, after "so", "with", "keeping" or "leaving" (and "the"), or opening the text: up to three words an item,
 * joined by commas, "and" or "or"; "out of" or "outside" the frame, shot, picture or every border, "kept", "stay",
 * "well" or "entirely" between).
 */
const KEPT_OUT_LISTED = new RegExp(
  String.raw`(?:^|[,.;:(\n]\s*|\b(?:so|with|keeping|leaving) (?:the )?)(${LISTED_ITEM}(?:(?:,? and |,? or |, )${LISTED_ITEM})*) (?:${LISTED_LINK} )*` +
    String.raw`(?:out of|outside) (?:the |every |any )?(?:frames?|shots?|pictures?|borders?)\b`,
  'g',
);

/**
 * The things a shot's words list out of its frame (KEPT_OUT_LISTED), each the last word of its item, singular, but
 * those naming no one thing (KEPT_OUT_GENERAL); [] when they list none. The hiking film's round 53, C2·S3: "hero root,
 * boulder and trunk out of frame", the pine's root and the rock beside it filling the right of Rosie's frame, its words
 * read as keeping props out only.
 */
export function keptOutListed(description: string, action = ''): string[] {
  const out = new Set<string>();
  for (const m of plainText(`${description}\n${action}`).toLowerCase().matchAll(KEPT_OUT_LISTED))
    for (const item of m[1]!.split(/,? and |,? or |, /)) {
      const word = item.trim().split(' ').pop()!;
      const one = /[^s]s$/.test(word) ? word.slice(0, -1) : word;
      if (one && !KEPT_OUT_GENERAL.has(one)) out.add(one);
    }
  return [...out];
}

/** Words tightening a wide: "Tight wide at panda eye height", "a tighter extreme wide" (not a "tight shot", a close-up). */
const TIGHT_WIDE = /\btight(?:er)?[- ](?:extreme[- ])?wide\b/;

/**
 * Whether a shot's words tighten its wide (TIGHT_WIDE): its camera covers solver.ts TIGHT_SHARE of the wide's frame (the
 * hiking film's rounds 45 and 46, C2·S1: "Tight wide at panda eye height", the trip at a wide's size, "both figures sit
 * small in the lower centre of a very wide frame").
 */
export function tightWide(description: string): boolean {
  return TIGHT_WIDE.test(plainText(description).toLowerCase());
}

/**
 * Words standing a shot's camera low: at, to or from knee, shin, ankle, ground, grass or floor height or level ("dropped
 * to knee height", "a knee-high lens"), a low angle, a camera or lens set, dropped or held low, a low camera: said of
 * the camera, not of one dropped low into a crouch.
 */
const LOW_CAMERA = new RegExp(
  [
    String.raw`\b(?:at|to|from|near|down to) (?:a |the )?(?:knee|shin|ankle|ground|grass|floor)[- ](?:height|level)\b`,
    String.raw`\b(?:knee|shin|ankle|ground)[- ](?:high|level) (?:camera|lens|angle|shot|wide|medium|two-shot|tracking|dolly)\b`,
    String.raw`\blow[- ]angle\b`,
    String.raw`\b(?:camera|lens)(?: is| sits| stands| set| placed| held| kept| dropped| lowered)? (?:very |right |well )?low\b`,
    String.raw`\blow (?:camera|lens)\b`,
  ].join('|'),
  'g',
);
/** Words before LOW_CAMERA's that say it of a hand or a body, not the camera ("her open paw held low", "paw at knee height"). */
const LOW_NOT_CAMERA =
  /\b(?:paws?|hands?|palms?|arms?|elbows?|wrists?|fingers?|tails?|heads?|chins?|boots?|feet|foot|knees?|hips?|body|bodies)\b[^,;:]{0,24}$/;
/** Words before LOW_CAMERA's that refuse it ("never a low angle", "not at knee height"). */
const LOW_REFUSED = /\b(?:never|not|no|nor|without)\b[^.;:,]{0,16}$/;

/**
 * Whether a shot's camera words (its description's first sentence) stand its camera low (LOW_CAMERA, not said of a hand
 * or a body, nor refused): the brief's plan gives the shot the `low` height (the hiking film's round 72, C2·S7: "tracking
 * follow … dropped to knee height", staged at 1.5 m, "The camera also reads at standing height, not the planned knee
 * height").
 */
export function lowCameraAsked(description: string): boolean {
  const first =
    plainText(description)
      .toLowerCase()
      .split(/(?<=[.!?])\s+/)[0] ?? '';
  for (const m of first.matchAll(LOW_CAMERA)) {
    const before = first.slice(Math.max(0, m.index - 40), m.index);
    if (!LOW_NOT_CAMERA.test(before) && !LOW_REFUSED.test(before)) return true;
  }
  return false;
}

/**
 * Words keeping a shot's heads down through what they look at: a head or chin that stays, is kept or held down
 * (lowered, bowed, tucked, low), one who keeps the head down, only the eyes lifting, rising, moving or glancing, or
 * no lifting of the head. The hiking film's round 26, C3·S2: "in the last half-second only his eyes lift toward
 * off-screen right while the head stays down"; round 55's: "Last half-second: eyes only lift toward off-screen right".
 */
const HEAD_KEPT_DOWN = [
  /\b(?:heads?|chins?) (?:(?:still|always|firmly|hard) )?(?:stays?|staying|stayed|is kept|kept|keeps?|keeping|held|holds?|holding|remains?|remaining|remained) (?:(?:still|firmly|clearly|hard) )?(?:down|lowered|bowed|tucked|low|dropped)\b/,
  /\bkeeps? (?:his|her|their|its|the) (?:heads?|chins?) (?:down|lowered|bowed|tucked|low)\b/,
  /\bonly (?:his|her|their|its|the) eyes? (?:lifts?|lifting|rises?|rising|moves?|moving|flicks?|flicking|glances?|glancing|turns?|turning|shifts?|shifting)\b/,
  /\beyes? only (?:lifts?|lifting|rises?|rising|moves?|moving|flicks?|flicking|glances?|glancing|turns?|turning|shifts?|shifting)\b/,
  /\bwithout (?:lifting|raising) (?:his|her|their|its|the) (?:heads?|chins?)\b/,
];

/**
 * Words keeping a shot's pair at one depth: the same (equal, identical, matching) distance from the lens or camera,
 * depth, scale, size or figure height ("Rosie frame left and Sammy frame right at EXACTLY the same distance from the
 * lens", "planted ... at the SAME depth and scale").
 */
const SAME_DEPTH =
  /\b(?:same|equal|identical|matching|matched)[- ](?:distance (?:from|to) (?:the )?(?:lens|camera)|depth|scale|size|figure height)\b/;

/**
 * Whether a shot's words keep its pair at one depth (SAME_DEPTH, none they refuse: "not the same depth"): its camera
 * looks over what is in its way before it turns from it (solver.ts SolveSpec.level; the hiking film's round 31,
 * C3·S7: turned 30° off the footbridge's near rail, "he is clearly smaller/deeper than Rosie").
 */
export function sameDepthAsked(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(new RegExp(SAME_DEPTH.source, 'g')))
    if (!HEAD_DOWN_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) return true;
  return false;
}

/** The shares SIZE_AT_MOST's words give, by their words (hyphens read as spaces). */
const SHARE_WORDS: Readonly<Record<string, number>> = {
  half: 0.5,
  'a half': 0.5,
  'one half': 0.5,
  'a third': 1 / 3,
  'one third': 1 / 3,
  'two thirds': 2 / 3,
  'a quarter': 0.25,
  'one quarter': 0.25,
  'three quarters': 0.75,
};
/**
 * Words keeping one of a shot's cast at most a share of another's height in the frame: no more, larger, bigger or
 * taller than, at most, or less or smaller than a share (in words, a percentage or a decimal) of the other's height,
 * size or scale ("reading no more than three-quarters of Sammy's height", "at most half the size of Pip").
 */
const SIZE_AT_MOST = new RegExp(
  String.raw`\b(?:no (?:more|larger|bigger|taller) than|not (?:more|larger|bigger|taller) than|at most|` +
    String.raw`less than|smaller than) (?:about |roughly )?` +
    String.raw`(half|a half|one half|a third|one third|two[- ]thirds|a quarter|one quarter|three[- ]quarters|` +
    String.raw`\d{1,3}(?:\.\d+)? ?%|0?\.\d+) (?:of )?` +
    String.raw`(?:(?:the )?(?:height|size|scale) of ([a-z]+)\b|` +
    String.raw`([a-z]+)'s (?:(?:on-screen|rendered|screen|apparent|figure|body) )?(?:height|size|scale)\b)`,
  'g',
);

/** One of a shot's cast its words keep at most a share of another's height in the frame (sizesAtMost). */
export interface SizeAtMost {
  who: string;
  of: string;
  share: number;
}

/**
 * Who of `names` (the shot's cast) a shot's words keep at most a share of another's height in the frame (SIZE_AT_MOST):
 * the last of the others its sentence names before the words, not as an owner ("than Sammy's"), with that other and the
 * share (the hiking film's rounds 53 to 55, C1·S1: "Rosie on the far grass line … reading no more than three-quarters
 * of Sammy's height", staged on his line at nine-tenths of it). A share of one or more is none.
 */
export function sizesAtMost(description: string, action: string, names: readonly string[]): SizeAtMost[] {
  const out: SizeAtMost[] = [];
  for (const sentence of sentencesOf(plainText(`${description}\n${action}`).toLowerCase(), true))
    for (const m of sentence.matchAll(SIZE_AT_MOST)) {
      const said = m[1]!.replace(/-/g, ' ');
      const share = said.endsWith('%')
        ? Number(said.replace(/ ?%$/, '')) / 100
        : (SHARE_WORDS[said] ?? Number(said));
      const of = names.find((n) => n.toLowerCase() === (m[2] ?? m[3]));
      if (!of || !(share > 0 && share < 1)) continue;
      let who: string | null = null;
      let at = -1;
      for (const n of names) {
        if (n === of) continue;
        for (const x of sentence
          .slice(0, m.index)
          .matchAll(new RegExp(`\\b${escapeRe(n.toLowerCase())}\\b(?!'s)`, 'g')))
          if (x.index > at) {
            at = x.index;
            who = n;
          }
      }
      if (who !== null) out.push({ who, of, share });
    }
  return out;
}

/** "The same", "equal", "matching" … before what a pair shares (SAME_SIZE). */
const SAME_WORD = String.raw`\b(?:same|equal|identical|matching|matched)[- ]`;
/** Up to two words saying of what a size is ("rendered head size", "camera depth") (SAME_SIZE). */
const SIZE_OF = String.raw`(?:(?:camera|rendered|screen|on-screen|apparent|head|figure|body)[- ]){0,2}`;
/**
 * Words keeping a shot's pair at one size in the frame: the same (equal, identical, matching) scale, size or figure
 * height, said of the picture or a head ("at the SAME camera depth and the SAME rendered head size", "the same-depth,
 * same-size two-shot", "at the SAME depth and scale").
 */
const SAME_SIZE = new RegExp(
  SAME_WORD +
    SIZE_OF +
    String.raw`(?:scale|size|figure height)\b|` +
    SAME_WORD +
    String.raw`(?:camera[- ])?depth (?:and|&) (?:rendered[- ])?(?:scale|size)\b`,
);

/**
 * Whether a shot's words keep its pair at one size in the frame (SAME_SIZE, none they refuse: "not the same size"): the
 * shot results say which shows larger and where the other would stand to show as large (results.ts sizeIssues).
 */
export function sameSizeAsked(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(new RegExp(SAME_SIZE.source, 'g')))
    if (!HEAD_DOWN_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) return true;
  return false;
}

/**
 * Words keeping a rail below a shot's feet: a rail or handrail, then (in the same clause) below, beneath or under the
 * boots or feet ("so the entire near rail projects below Sammy's boots", "the rail sits below both figures' boots").
 */
const RAIL_BELOW_FEET =
  /\b(?:hand|guard)?rails?\b[^.;:!?]*?\b(?:below|beneath|under)\b[^.;:!?]*?\b(?:boots?|feet|foot|soles?)\b/;

/**
 * Whether a shot's words keep a rail below its figures' feet (RAIL_BELOW_FEET): its camera tilts further down until no
 * piece hides them (desk-shots.ts tiltShots; the hiking film's round 32, C3·S5: tilted the 35° its words asked, "the
 * near rail's top bar runs straight across Sammy's shins").
 */
export function railBelowFeet(description: string, action = ''): boolean {
  return RAIL_BELOW_FEET.test(plainText(`${description}\n${action}`).toLowerCase());
}

/**
 * Words keeping an over-the-shoulder's near head whole in the frame: "the entire back of Sammy's head and his right
 * shoulder are inside the left quarter", "whole head inside frame" (an entire, whole or full head, or the back of one,
 * then in its clause inside, within or in).
 */
const NEAR_HEAD_WHOLE =
  /\b(?:entire|whole|full)\s+(?:back\s+of\s+)?(?:(?:his|her|its|their|the|[a-z]+'s)\s+)?head\b[^.;:!?]{0,80}?\b(?:inside|within|in)\b/;

/**
 * Whether a shot's words keep its near head whole in the frame (NEAR_HEAD_WHOLE): an over-the-shoulder stands back until
 * it is (solver.ts shoulderKept; the hiking film's rounds 61 to 63, C1·S3: "camera pulled back and lowered until the
 * entire back of Sammy's head and his right shoulder are inside the left quarter with a hand-width of sky above his
 * ear", the near head cut by the frame's top and left: "Over-shoulder foreground head still cropped").
 */
export function nearHeadWhole(description: string, action = ''): boolean {
  return NEAR_HEAD_WHOLE.test(plainText(`${description}\n${action}`).toLowerCase());
}

/**
 * Words cutting an over-the-shoulder's near head out of the frame: his, her, its, their or one's head (kept, left,
 * cropped or cut) out of or outside the frame, shot or picture ("lens 0.4 m behind Rosie's right shoulder, her head out
 * of frame"), or only one's shoulder in it ("only her shoulder and a sliver of cheek in the left quarter"); not refused
 * ("never lets her head out of frame").
 */
const NEAR_HEAD_CUT = [
  /\b(?:his|her|its|their|[a-z]+['’]s)\s+head\s+(?:(?:is|stays?|kept|left|cropped|cut)\s+)?(?:out\s+of|outside)\s+(?:the\s+)?(?:frame|shot|picture)\b/,
  /\bonly\s+(?:his|her|its|their|[a-z]+['’]s)\s+(?:(?:right|left|near)\s+)?shoulder\b/,
];
const NEAR_HEAD_CUT_REFUSED = /\b(?:never|not|no|nor|without)\b[^.;:!?]{0,24}$/;

/**
 * Whether a shot's words cut its near head out of the frame (NEAR_HEAD_CUT): an over-the-shoulder stands close behind
 * the near shoulder, below that head (solver.ts shoulderCut; the hiking film's rounds 66 to 69, C2·S4: "lens 0.4 m behind
 * Rosie's right shoulder, her head out of frame", stood back until her shoulder was the frame's edge: "S4 is a back-view
 * two-shot, not a true over-shoulder").
 */
export function nearHeadCut(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  return NEAR_HEAD_CUT.some((re) =>
    [...words.matchAll(new RegExp(re.source, 'g'))].some(
      (m) => !NEAR_HEAD_CUT_REFUSED.test(words.slice(Math.max(0, m.index - 30), m.index)),
    ),
  );
}

/**
 * The lines of a body words keep below another's feet (belowLinesOf), as shares of its height above its feet: the crown
 * and the head at the top, the eyes, the chin, the neck, the shoulders, the chest, the waist, the hips and the knees.
 */
const BODY_LINE_SHARES: Readonly<Record<string, number>> = {
  crown: 1,
  head: 1,
  eye: 0.93,
  eyeline: 0.93,
  chin: 0.87,
  neck: 0.85,
  shoulder: 0.82,
  chest: 0.72,
  waist: 0.6,
  hip: 0.53,
  knee: 0.28,
};
/** Words that may stand between a body's line and "below" ("his shoulder line stays well below …"). */
const BELOW_FILLER = String.raw`(?:\s+(?:line|lines|stays?|staying|is|are|sits?|sitting|kept|keeps|held|holds|remains?|well|just|always|entirely|fully|clearly|still|then))*`;
/** A body's line: "shoulder line", "shoulders", "head", "eyeline" (BODY_LINE_SHARES; a plural's s dropped). */
const BODY_LINE = String.raw`(crown|head|eyes?|eyeline|chin|neck|shoulders?|chest|waist|hips?|knees?)`;
/** The feet of the one a line is kept below: "Rosie's boots line", "Rosie's feet", "Pip's paws". */
const FEET_LINE = String.raw`(?:boots?|feet|foot|soles?|toes?|ankles?|paws?|hooves|hoofs?)`;

/**
 * The lines of one of the cast `names` a shot's words keep below another's feet in the picture, for a camera to stand
 * high enough that the one in front shows wholly below the one behind, never across it: "so his shoulder line stays
 * below Rosie's boots line" gives the one the sentence is about (the last of `names` it names before the words, a
 * pronoun's), its line as a share of its height (BODY_LINE_SHARES: the shoulders 0.82) and the one below whose feet it
 * is kept. The hiking film's round 51, C1·S5: "Sammy … on a near line two body depths closer to camera and offset
 * down-frame so his shoulder line stays below Rosie's boots line", filmed from 1.1 m: "Sammy and Rosie merge in S5's
 * middle frame".
 */
export function belowLinesOf(
  description: string,
  action: string,
  names: readonly string[],
): { near: string; far: string; line: number }[] {
  if (names.length < 2) return [];
  const esc = (x: string) => plainText(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const anyName = `(?:${names.map(esc).join('|')})`;
  const re = new RegExp(
    String.raw`\b(${anyName}|his|her|its|their)(?:['’]s)?\s+${BODY_LINE}${BELOW_FILLER}\s+(?:below|beneath|under|lower than)\s+(?:the\s+(?:line\s+of\s+)?)?(${anyName})['’]s\s+${FEET_LINE}\b`,
    'gi',
  );
  const out: { near: string; far: string; line: number }[] = [];
  for (const sentence of plainText(`${description}\n${action}`).split(/[.!?;\n]+(?!\d)/)) {
    for (const m of sentence.matchAll(re)) {
      const far = names.find((n) => plainText(n).toLowerCase() === m[3]!.toLowerCase());
      const said = names.find((n) => plainText(n).toLowerCase() === m[1]!.toLowerCase());
      // a pronoun stands for the last of the cast named before it in the sentence, the one behind aside
      let near = said;
      if (!near) {
        let at = -1;
        for (const n of names) {
          if (n === far) continue;
          for (const k of sentence.slice(0, m.index).matchAll(new RegExp(String.raw`\b${esc(n)}\b`, 'gi')))
            if (k.index > at) {
              at = k.index;
              near = n;
            }
        }
      }
      const part = m[2]!.toLowerCase().replace(/s$/, '');
      const line = BODY_LINE_SHARES[part];
      if (!near || !far || near === far || line === undefined) continue;
      if (!out.some((x) => x.near === near && x.far === far)) out.push({ near, far, line });
    }
  }
  return out;
}

/** The share of the move library's push or pull a shallow one takes (moveAmount), and a very shallow one. */
export const MOVE_SHALLOW_AMOUNT = 0.5;
export const MOVE_VERY_SHALLOW_AMOUNT = 0.25;
/**
 * A shallow push or pull ("a shallow push", "the very shallow pull-out", "a slight push-in"), or one said to be so
 * ("The pull-out is very shallow").
 */
const SHALLOW_MOVE =
  /\b(very |extremely )?(?:shallow|slight|subtle|gentle|small|minimal|tiny)\s+(?:push|pull|dolly[- ]?(?:in|out)\b|creep)/;
const SHALLOW_MOVE_SAID =
  /\b(?:push|pull|dolly)(?:[- ]?(?:in|out|back))?\s+(?:is|stays|remains|is kept|kept)\s+(very |extremely )?(?:shallow|slight|subtle|gentle|small|minimal|tiny)\b/;
/**
 * A push or pull said to barely move ("The pull-out is barely a move", "the push hardly moves", "locked or barely
 * pulling"): a very shallow one.
 */
const BARELY_MOVES = [
  /\b(?:push|pull|dolly)(?:[- ]?(?:in|out|back))?\s+(?:(?:is|stays|remains)\s+)?(?:barely|hardly|scarcely)\b/,
  /\b(?:barely|hardly|scarcely)\s+(?:push|pull|dolly)(?:es|s|ing|ed|ies|ied|ying)?\b/,
];

/**
 * How far a shot's words take its push or pull, as a share of the move library's: a shallow, slight, subtle, gentle or
 * small one MOVE_SHALLOW_AMOUNT, a very (or extremely) shallow one, or one that barely moves, MOVE_VERY_SHALLOW_AMOUNT;
 * null for words that size none (a slow dolly is slow, not short). The hiking film's round 30, C2·S6: "The very
 * shallow pull-out keeps both figures at least half the frame height in the last frame", pulled out the library's full
 * move on top of a jump cut's pull-back, "Pull-out goes too far"; round 31's: "The pull-out is very shallow"; round
 * 33's, "The pull-out is barely a move", pulled out in full: "Pull-out goes too far".
 */
export function moveAmount(description: string, action = ''): number | null {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  if (BARELY_MOVES.some((re) => re.test(words))) return MOVE_VERY_SHALLOW_AMOUNT;
  const m = SHALLOW_MOVE.exec(words) ?? SHALLOW_MOVE_SAID.exec(words);
  return m ? (m[1] ? MOVE_VERY_SHALLOW_AMOUNT : MOVE_SHALLOW_AMOUNT) : null;
}

/** Words making a crouch a half one: "drops into a half-crouch", "a grounded half crouch", "a half squat". */
const HALF_CROUCH = /\bhalf[- ]?(?:crouch(?:es|ed|ing)?|squat(?:s|ted|ting)?)\b/;

/**
 * Whether a shot's words make its crouches half ones (HALF_CROUCH): the hips higher, the shins forward over flat feet
 * (poses.ts half_crouch; the hiking film's round 42, C2·S5: "drops into a half-crouch on clear dirt with BOTH boots
 * flat on the ground and weight over her feet", the deep crouch "reads as kneeling, not a grounded half-crouch").
 */
export function halfCrouched(description: string, action = ''): boolean {
  return HALF_CROUCH.test(plainText(`${description}\n${action}`));
}

/**
 * Where across the frame a shot's words put one of its cast, as a share of the frame's width from its left border
 * (0 to 1): "at 0.62" in the clause that names it ("Rosie holds centre-right at 0.62"; not a length or a time: "at 0.5
 * m", "at 0.4 s"), or a part of the way across ("about one third across": FRAME_SHARE), or null. The hiking film's round 42, C1·S6: "Rosie holds centre-right at 0.62", framed in the
 * middle, its words "aimed further left so the signpost's upper section … stay clearly inside the LEFT border" leaving
 * the post just past it.
 */
export function frameShareOf(name: string, description: string): number | null {
  const who = plainText(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(String.raw`\b${who}\b[^.;:!?\n]{0,80}?(?:${FRAME_SHARE})`);
  const m = re.exec(plainText(description));
  return m ? frameShareAt(m) : null;
}

/**
 * A share of the frame's width in words: "at 0.68" (not a length or a time: "at 0.5 m", "at 0.4 s"), or a part of the
 * way across it, "one third across", "two-thirds of the way across", "halfway across" (not a size, "a third of frame
 * height", nor a turn, "three-quarters right"), or a third of the frame one stands at or reaches, "at the right third",
 * "at the left third", "at the one-third mark" (not one that fills it: "the trunk fills the right third"): its share at
 * frameShareAt.
 */
const FRAME_SHARE = String.raw`\bat (0?\.\d{1,3}|1(?:\.0+)?)(?!\d|\.\d|\s*(?:m|cm|s|secs?|seconds?|metres?|meters?)\b)|\b(one|a|two|three)[- ](thirds?|quarters?)(?: of the way)? across\b|\b(half)[- ]?way across\b|\b(?:at|to|into|reach(?:es|ing)?) (?:the |exactly the )?(left|right)[- ]third\b(?![- ]of\b)|\bat the (one)[- ]third mark\b`;
/** The share a FRAME_SHARE match gives: its number, or its part of the way across (to two places). */
function frameShareAt(m: RegExpMatchArray): number {
  if (m[1] !== undefined) return Number(m[1]);
  if (m[4] !== undefined) return 0.5;
  if (m[5] !== undefined) return m[5] === 'left' ? 0.33 : 0.67;
  if (m[6] !== undefined) return 0.33;
  const parts = m[2] === 'two' ? 2 : m[2] === 'three' ? 3 : 1;
  return Math.round(Math.min(1, parts / (m[3]!.startsWith('third') ? 3 : 4)) * 100) / 100;
}
/** Words before a share that put one there at the shot's end: "settles boots-planted at 0.68", "stops at 0.4". */
const ENDS_AT =
  /\b(?:settles?|settling|ends?|ending|stops?|stopping|arrives?|arriving|lands?|landing|finishes|halts?|comes to (?:rest|a (?:full )?stop))\b/;

/**
 * Where a shot's words put one of its cast across the frame, as shares of the frame's width from its left border (0
 * to 1): `start`, where it stands or starts ("Rosie holds centre-right at 0.62", "Sammy starts fully inside the left
 * border at 0.28"), and `end`, where it settles, stops, arrives or ends ("… and settles boots-planted at 0.68"),
 * read in the sentences that name it, each up to the next of `others` (the rest of the cast) it names (a possessive,
 * "below Rosie's boots line", names no one), and with `alone` (it is the shot's one member of the cast) in those that
 * name nobody ("Then two short strides frame right, settling at the right third": the hiking film's round 72,
 * C2·S3); null where the words put none. The hiking film's round 43, C1·S5: Sammy's walk, from 0.28 to 0.68 in the words, went from 0.25 to
 * 0.90 of the frame (shot results: results.ts). A part of the way across counts as its share (FRAME_SHARE: round
 * 52's C2·S3, "Rosie stops at LEFT OF CENTRE (about one third across)", stopped at three-quarters, "no look room").
 */
export function frameSharesOf(
  name: string,
  description: string,
  others: readonly string[] = [],
  alone = false,
): { start: number | null; end: number | null } {
  const esc = (x: string) => plainText(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const text = plainText(description);
  // a mention that is not a possessive ("below Rosie's boots line" is no clause of Rosie's)
  const named = (x: string) => String.raw`\b${x}\b(?!['’]s\b)`;
  const other = others.length ? new RegExp(named(`(?:${others.map(esc).join('|')})`)) : null;
  // from each mention of the name to its sentence's end (a stop not inside a number), or another member's name
  const clause = new RegExp(String.raw`${named(esc(name))}(?:[^.;!?\n]|\.\d)*`, 'g');
  // each clause, and whether it names it (one that does not gives only where it ends: a share it names no one at may be
  // a thing's, "post shaft at 0.40")
  const clauses: { c: string; own: boolean }[] = [];
  for (const m of text.matchAll(clause)) {
    const cut = other?.exec(m[0].slice(1));
    clauses.push({ c: cut ? m[0].slice(0, cut.index + 1) : m[0], own: true });
  }
  // alone in the shot: the sentences that name nobody are its own too
  if (alone) {
    const self = new RegExp(named(esc(name)));
    for (const sentence of text.split(/(?:[.;!?](?!\d))+|\n+/))
      if (!self.test(sentence) && !other?.test(sentence)) clauses.push({ c: sentence, own: false });
  }
  let start: number | null = null;
  let end: number | null = null;
  for (const { c, own } of clauses) {
    let from = 0;
    for (const at of c.matchAll(new RegExp(FRAME_SHARE, 'g'))) {
      const share = frameShareAt(at);
      if (ENDS_AT.test(c.slice(from, at.index))) end ??= share;
      else if (own) start ??= share;
      from = at.index + at[0].length;
    }
  }
  return { start, end };
}

/** A share of the frame's width a thing stands at, "frame" allowed before it: "post shaft at frame 0.45". */
const THING_SHARE = String.raw`\bat (?:frame )?(0?\.\d{1,3})(?!\d|\.\d|\s*(?:m|cm|s|secs?|seconds?|metres?|meters?)\b)`;
/** How many words before a thing's share thingSharesOf gives, nearest first. */
const THING_WORDS = 3;

/**
 * Where a shot's words put things that are none of its cast across the frame: each share of the frame's width ("at
 * 0.45", "at frame 0.45"; not a length or a time) in a sentence before any of `cast` is named in it (what follows a
 * name is its clause: frameSharesOf), with the words just before it back to a comma, colon or bracket, nearest first
 * (THING_WORDS at most): "post shaft at frame 0.45" gives ['shaft', 'post'], 0.45. The hiking film's round 49, C1·S2:
 * "post shaft at frame 0.45 … Sammy a full body width LEFT of the post at 0.30", the 24 mm master putting the post at
 * 0.18 and its words naming no one there.
 */
export function thingSharesOf(
  description: string,
  cast: readonly string[],
): { words: string[]; share: number }[] {
  const text = plainText(description);
  const names = cast.map(
    (n) => new RegExp(String.raw`\b${plainText(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\b`),
  );
  const out: { words: string[]; share: number }[] = [];
  // its sentences (a stop not inside a number), each up to the first of the cast it names
  for (const sentence of text.split(/(?:[.;!?](?!\d))+|\n+/)) {
    const end = Math.min(sentence.length, ...names.map((re) => re.exec(sentence)?.index ?? sentence.length));
    const head = sentence.slice(0, end);
    for (const m of head.matchAll(new RegExp(THING_SHARE, 'g'))) {
      const piece =
        head
          .slice(0, m.index)
          .split(/[,:;(]/)
          .pop() ?? '';
      const words = (piece.match(/[a-z]+/g) ?? []).reverse().slice(0, THING_WORDS);
      if (words.length) out.push({ words, share: Number(m[1]) });
    }
  }
  return out;
}

/**
 * Words opening a shot's faces to its camera: "her face three-quarter OPEN TO CAMERA", "cheated open to the lens",
 * "three-quarters to camera" (not a side of the lens: "three-quarters toward lens-LEFT"); a head turned back toward
 * the lens, a face three-quarter open (not to a side: "open toward frame left"), both eyes readable (the hiking film's
 * round 55, C3·S2: "HEAD rotated back toward the lens so the face is three-quarter OPEN with both eyes readable", the
 * look at Rosie off-screen turning it away, "the push ends on the back of Sammy's head").
 */
const OPEN_TO_CAMERA = [
  /\b(?:open(?:ed)?|cheat(?:s|ed)?(?: open)?|three[- ]quarters?(?: open)?) (?:to|toward|towards) (?:the )?(?:camera|lens)\b(?![- ](?:left|right)\b)/,
  /\b(?:heads?|faces?) (?:is |are )?(?:rotated|turned|swung|cheated)(?: back)? (?:to|toward|towards) (?:the )?(?:[a-z]+ )?(?:camera|lens)\b(?![- ](?:left|right)\b)/,
  /\bthree[- ]quarters? open\b(?! (?:to|toward|towards)\b)/,
  /\bboth eyes (?:readable|visible|seen|showing)\b/,
];

/**
 * Whether a shot's words open its faces to the camera (OPEN_TO_CAMERA): two who face each other there open further
 * (open.ts OPEN_ASKED_DEG; the hiking film's round 30, C3·S8: "his face three-quarter OPEN TO CAMERA", opened 25°,
 * "two profiles … both faces three-quarter OPEN TO CAMERA" asked).
 */
export function opensToCamera(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  return OPEN_TO_CAMERA.some((re) => re.test(words));
}

/**
 * Words keeping a shot's faces off its lens: never frontal, front-on or to (into) the lens or camera; eyes, an eyeline,
 * a gaze, a face, a muzzle or a head off the lens (the hiking film's round 67, C1·S6: "head and muzzle already turned
 * three-quarters LEFT toward Sammy at screen left from the first frame, never frontal and never to lens", her look at
 * Sammy off frame left 25° off the lens: "Rosie turns to lens").
 */
const LENS_REFUSED = [
  /\bnever (?:frontal|front-on|(?:look(?:s|ing)? )?(?:in)?to (?:the )?(?:lens|camera))\b/,
  /\b(?:eyes|eyeline|gaze|face|muzzle|head)\b[^.;:!?\n]{0,30}?\boff (?:the )?(?:lens|camera)\b/,
];

/** Whether a shot's words keep its faces off its lens (LENS_REFUSED: beats.ts keepLooksOffLens). */
export function lensRefused(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  return LENS_REFUSED.some((re) => re.test(words));
}

/**
 * Whether a shot's words keep its heads down through its looks (HEAD_KEPT_DOWN): a look at one of the cast stays
 * low too (beats.ts), as one at a thing does where the words lower the head (headLowered).
 */
export function headKeptDown(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const re of HEAD_KEPT_DOWN)
    for (const m of words.matchAll(new RegExp(re.source, 'g')))
      if (!HEAD_DOWN_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) return true;
  return false;
}

/** How far a lean the words name without a number leans in (degrees). */
export const LEANED_IN_DEG = 15;
/**
 * Words that lean a body in against what it holds: "torso leaned in about 20 degrees", "leaning into the bark",
 * "his weight leaned against the trunk", "torso pitched forward until chest and BOTH flung-forward paws meet the
 * bark" (the hiking film's round 30, C2·S1: a trip into a hug, staged upright; not "leaned back", "leaning away"),
 * "torso pitched until chest and BOTH paws are flat on the bark" (round 41's, staged upright: "No pitched torso"),
 * "torso pitched ~30 degrees, chest and BOTH paws flat on the bark" (a torso, body, chest, spine or back pitched or
 * leant by a number of degrees: round 63's C2·S2; not "the camera pitched down 10 degrees").
 */
const LEANED_IN =
  /\b(?:lean(?:s|ed|ing)?|leant|pitch(?:es|ed|ing)?)(?:\s+(?:(?:all|well|right|hard|heavily|fully|bodily) |(?:his|her|their|its) (?:whole )?(?:weight|body|torso|chest) )?(?:in(?:to)?|forward|against|onto)\b|\s+(?:until|till)\b)|\b(?:torso|body|chest|spine|back)\s+(?:is\s+|was\s+)?(?:pitched|leant|leaned|tipped)(?=\s+(?:about\s+|around\s+|~\s*|roughly\s+|some\s+)?\d{1,2}\s*(?:°|-?\s*deg))/;
/** A number of degrees after a lean's words, within the clause (`about 20 degrees`, `20°`). */
const LEAN_DEGREES = /^[^.;]{0,30}?\b(\d{1,2})\s*(?:°|-?\s*deg(?:rees?)?\b)/;

/**
 * How far a shot's words lean a body in against what it holds (degrees: the number they give, else LEANED_IN_DEG),
 * or null when they lean nothing in (or refuse it: "no lean", "never leaning in"). A hug leans in so from its feet,
 * its chest still on what it holds (contact.ts closeHugs; the hiking film's round 29, C2·S2: "torso leaned in about
 * 20 degrees", staged upright, "No cheek on the bark, no arms wrapped, … no 20-degree lean").
 */
export function leanedIn(description: string, action = ''): number | null {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(new RegExp(LEANED_IN.source, 'g'))) {
    if (HEAD_DOWN_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) continue;
    const deg = LEAN_DEGREES.exec(words.slice(m.index + m[0].length));
    return deg ? Number(deg[1]) : LEANED_IN_DEG;
  }
  return null;
}

/** How far before a lean's words (characters, in its sentence) the one who leans is named. */
const LEAN_WHO_CHARS = 60;

/**
 * Who of `names` (the cast's names) a shot's words lean in, and how far (degrees, as leanedIn): the last of them
 * named before the lean's words in their sentence, within LEAN_WHO_CHARS ("Rosie leans in close with bent elbow", "Rosie
 * at frame left turned three-quarters right and leaned in": Rosie; the hiking film's round 29, C2·S5, her offered paw
 * held out from "bolt upright", "No lean-in: the paw beat is a long straight-armed reach").
 */
export function leanedInBy(
  description: string,
  action: string,
  names: readonly string[],
): Map<string, number> {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const out = new Map<string, number>();
  for (const m of words.matchAll(new RegExp(LEANED_IN.source, 'g'))) {
    if (HEAD_DOWN_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) continue;
    const clause =
      words
        .slice(Math.max(0, m.index - LEAN_WHO_CHARS), m.index)
        .split(/[.;\n!?]/)
        .at(-1) ?? '';
    let who: string | null = null;
    let at = -1;
    for (const name of names) {
      const re = new RegExp(`\\b${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
      for (const n of clause.matchAll(re))
        if (n.index > at) {
          at = n.index;
          who = name;
        }
    }
    if (who === null || out.has(who)) continue;
    const deg = LEAN_DEGREES.exec(words.slice(m.index + m[0].length));
    out.set(who, deg ? Number(deg[1]) : LEANED_IN_DEG);
  }
  return out;
}

/** Words after a thing that put it below the cast's feet in the picture: "… sits below both figures' boots". */
const BELOW_THE_FEET = /\b(?:below|beneath|under)\b[^.;:!?]*?\b(?:boots?|feet|foot|soles?|paws?)\b/;

/**
 * Whether a shot's words ask for the thing named `name` whole: its name's last word (its head noun: "Wooden
 * Trail Sign" is a sign) within three words after entire, whole, full or complete ("the ENTIRE sign — post top
 * and blank plank — sits at frame centre", "the whole Wooden Trail Sign"; the hiking film's round 24: "the
 * post runs off the top edge of all three frames"), not where its clause puts it all below the cast's feet
 * (BELOW_THE_FEET: "the whole near rail sits below both figures' boots", a tilt the rail keeps to, railBelowFeet; the
 * hiking film's round 60, C3·S4 and S7, its footbridge framed whole for it: "framed as a wide, not the planned medium
 * full-figure", "both figures small and far apart").
 */
export function askedWhole(name: string, description: string, action = ''): boolean {
  const head = plainText(name)
    .match(/[a-z]+/g)
    ?.pop();
  if (!head) return false;
  const words = plainText(`${description}\n${action}`).toLowerCase();
  const whole = new RegExp(
    String.raw`\b(?:entire|whole|full|complete)\b(?:\W+[a-z]+){0,2}?\W+${escapeRe(head)}s?\b`,
    'g',
  );
  for (const m of words.matchAll(whole)) {
    const rest = words.slice(m.index + m[0].length).split(/[.;:!?\n]/)[0]!;
    if (!BELOW_THE_FEET.test(rest)) return true;
  }
  return false;
}

/** Words placing a thing at a side of the frame: its border, edge, side or third, or frame left or right. */
const AT_A_SIDE =
  /(?:\b(?:at|inside|on|in|along|against|by|near|to|within)\s+(?:the\s+)?(?:frame[- ])?(?:left|right)(?:[- ](?:hand\s+)?(?:border|edge|side|third))\b|\bframe[- ](?:left|right)\b|\b(?:left|right) of (?:the )?frame\b)/;

/**
 * Whether a shot's words place the thing named `name` at a side of the frame (AT_A_SIDE: "The signpost holds a fixed
 * position at the left border", "the sign at frame left"): its name's head noun, or a word it begins ("signpost"),
 * then within eight words of its sentence, before a full stop, such a place (the hiking film's rounds 26 to 35, C1·S5:
 * a medium-wide asking the signpost at its left border, framed on the cast alone: "Signpost missing from S5
 * entirely").
 */
export function placedInFrame(name: string, description: string, action = ''): boolean {
  const head = plainText(name)
    .match(/[a-z]+/g)
    ?.pop();
  if (!head) return false;
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(new RegExp(String.raw`\b${escapeRe(head)}[a-z]*\b`, 'g'))) {
    const after = words.slice(m.index + m[0].length).split(/[.;!?\n]/)[0]!;
    const near = after.split(/\s+/).filter(Boolean).slice(0, 9).join(' ');
    if (AT_A_SIDE.test(` ${near}`)) return true;
  }
  return false;
}

/**
 * Words pulling, stepping, easing, swinging or widening a camera back, out or wide so something shows ("swung left and
 * pulled back so", "eased out until").
 */
const PULLED_BACK_SO =
  /\b(?:pull(?:s|ed|ing)?|step(?:s|ped|ping)?|eas(?:e|es|ed|ing)|back(?:s|ed|ing)?|widen(?:s|ed|ing)?|swung|swing(?:s|ing)?)(?:\s+[a-z]+){0,2}?\s+(?:back|out|off|wide|wider)\b(?:[^.;!?\n]|\.(?=\d)){0,30}?\b(?:so|until|till)\b/g;

/**
 * Whether a shot's words pull its camera back so the thing named `name` (its name's last word, or a word it begins)
 * stands at a side of the frame (PULLED_BACK_SO, then in its sentence the thing and, within eight words after it,
 * AT_A_SIDE): "meadow-side camera swung left and pulled back so the post's upper shaft and the near end of the blank
 * plank sit clearly inside the LEFT border" (the hiking film's rounds 68 and 69, C1·S6, a medium framed on Rosie
 * alone: "S6 has no sign in frame"). stage.ts wholeProps frames it, in a medium too.
 */
export function pulledBackFor(name: string, description: string, action = ''): boolean {
  const head = plainText(name)
    .match(/[a-z]+/g)
    ?.pop();
  if (!head) return false;
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(PULLED_BACK_SO)) {
    // to the sentence's end: a stop, not a number's point
    const rest = words.slice(m.index + m[0].length).split(/[.;!?](?=\s|$)|\n/)[0]!;
    for (const n of rest.matchAll(new RegExp(String.raw`\b${escapeRe(head)}[a-z]*\b`, 'g'))) {
      const near = rest
        .slice(n.index + n[0].length)
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 9)
        .join(' ');
      if (AT_A_SIDE.test(` ${near}`)) return true;
    }
  }
  return false;
}

/**
 * Words lifting a hand for a gesture: a forearm lifting or raised, one who lifts or raises a paw, a hand or a forearm,
 * a palm up, out or open ("only her forearm lifting, paw open palm-up at chest height": the hiking film's round 26).
 */
const HANDS_LIFTED = [
  /\bforearms?\b[^.;:]{0,20}?\b(?:lifts?|lifting|lifted|rises?|rising|raises?|raising|raised)\b/,
  /\b(?:lifts?|lifting|lifted|raises?|raising|raised)\b (?:(?:his|her|their|its|the|one|a|an|right|left|free|open|near) )*(?:paws?|hands?|forearms?)\b/,
  /\b(?:palms?[- ](?:up|out|open)|open[- ]palm(?:ed)?)\b/,
];

/** Words before a lifted hand that refuse it ("no arm raise", "never lifting a paw"). */
const LIFT_REFUSED = /\b(?:never|not|no|nor|without)\b[^.;:,]{0,16}$/;

/**
 * Whether a shot's words keep its hands down (HANDS_DOWN) and lift none (HANDS_LIFTED, but one they refuse): a talk in
 * it gestures with neither (hands.ts). Words that keep them down at first and then lift one for a gesture keep the
 * talk's (the hiking film's round 26, C1·S6: "Rosie starts with both paws low" … "only her forearm lifting, paw open
 * palm-up at chest height", her "slow down" gesture left out: "Both arms hang straight down at her sides").
 */
export function handsDown(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  if (!HANDS_DOWN.some((re) => re.test(words))) return false;
  for (const re of HANDS_LIFTED)
    for (const m of words.matchAll(new RegExp(re.source, 'g')))
      if (!LIFT_REFUSED.test(words.slice(Math.max(0, m.index - 24), m.index))) return false;
  return true;
}

/**
 * Words keeping a hand held out close in, its elbow at the side: "elbow pinned", "upper arm vertical against her ribs",
 * "within a hand-width of her ribs", "only the forearm rotating up" (forearmPinned).
 */
const FOREARM_PINNED = [
  /\belbows? (?:pinned|tucked|clamped|kept in)\b/,
  /\bupper arms? (?:vertical|pinned|tucked|kept|held)\b[^.;:]{0,30}\b(?:ribs|side|body)\b/,
  /\bwithin a hand(?:'s)?[- ]width of (?:her|his|their|its) ribs\b/,
  /\bonly the forearm\b|\bforearm only\b/,
];

/**
 * Whether a shot's words keep a hand its cast hold out close in, the elbow at the side and only the forearm raised
 * (FOREARM_PINNED; reach.ts pins an offered hand nobody takes so). The hiking film's rounds 37 to 40, C1·S6: Rosie's
 * "slow down", "right upper arm vertical against her ribs, elbow pinned and bent at a right angle, ONLY the forearm
 * rotating up", posed to offer a hand, "reads as an offering/reaching gesture, not the elbow-pinned, forearm-only
 * 'slow down' beat".
 */
export function forearmPinned(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  return FOREARM_PINNED.some((re) => re.test(words));
}

/**
 * Words keeping an offered hand clear of whom it is offered to: the hand, palm or paw a head-, hand- or body-width
 * clear of them, short of them or of clear space (air, a gap) from them ("the open palm held a full head-width clear of
 * his silhouette", "her offered palm holding a head-width of clear space from his arm"); silhouettes that never touch;
 * hands, palms or paws that never meet; an offer not yet taken.
 */
const OFFER_KEPT_CLEAR = [
  /\b(?:hand|palm|paw)s?\b[^.;:!?]{0,60}?\b(?:a|one|half a|two)\s+(?:full\s+)?(?:head|hand|body)['’]?s?[\s-]?widths?\s+(?:clear\s+of|short\s+of|of\s+(?:clear\s+|open\s+|empty\s+)?(?:space|air|gap)\s+(?:from|between))\b/,
  /\bsilhouettes?\s+(?:never|do\s+not|don['’]t|must\s+not|will\s+not|won['’]t)\s+(?:touch|overlap|meet)\b/,
  /\b(?:hands?|palms?|paws?)\s+(?:never|do\s+not|don['’]t)\s+(?:touch|meet|join|clasp)\b/,
  /\b(?:not\s+(?:yet\s+)?taken|untaken)\b/,
];

/**
 * Whether a shot's words keep a hand its cast offer clear of whom it is offered to (OFFER_KEPT_CLEAR): nobody takes it
 * (reach.ts). The hiking film's round 64, C3·S7: "near arm offered toward frame left with the open palm held a full
 * head-width clear of his silhouette. The silhouettes never touch or overlap", the hand taken all along, Sammy's arm
 * held out to it from the deck: "Offered palm meets Sammy's hand — silhouettes touch"; round 70's C3·S8, "her open palm
 * offered low at hip height toward him, a head-width clear of his silhouette", 41 characters from the palm to its width
 * (30 read), taken: "two outstretched arms and a hand-hold".
 */
export function offerKeptClear(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  return OFFER_KEPT_CLEAR.some((re) => re.test(words));
}

/**
 * Whether a shot's words ask for a profile of its subjects ("in clean profile from her RIGHT side", "TRUE RIGHT
 * profile"): filmed side-on, not three-quarters (the hiking film's round 23: "Rosie is frontal to camera, not in
 * right profile"). A three-quarter, near or half profile is not one, nor a profile the words refuse ("never
 * profile-to-right").
 */
export function profileAsked(description: string, action = ''): boolean {
  const words = plainText(`${description}\n${action}`).toLowerCase();
  for (const m of words.matchAll(/\bprofile\b/g)) {
    const before = words.slice(Math.max(0, m.index - 40), m.index);
    if (/(?:three[- ]quarters?|3\/4|near|half)[- ]?(?:[a-z]+ )?$/.test(before)) continue;
    if (/\b(?:not|never|no)\b[^.;:,]{0,24}$/.test(before)) continue;
    return true;
  }
  return false;
}

/** A profile its words ask of a face or a head ("the face is in clean left-facing profile", "head in profile"). */
const FACE_PROFILE = /\b(?:face|head|muzzle|snout)\b[^.;:,!?]{0,40}\bprofile\b/;

/**
 * Whether the profile a shot's words ask for (profileAsked) is a face's ("so the face is in clean left-facing
 * profile"): a look back over the shoulder shows it so through a camera off the body's own profile (stage.ts
 * profilesFromWords; the hiking film's round 62, C2·S2: Sammy braced on the pine facing frame right, his body filmed
 * in profile, his look back 96° round at the lens, "Look-back is a head to the lens, not a left-facing profile").
 */
export function faceProfileAsked(description: string, action = ''): boolean {
  return (
    profileAsked(description, action) &&
    FACE_PROFILE.test(plainText(`${description}\n${action}`).toLowerCase())
  );
}

/** Movement words a host may use, read as the desk's movement (the import's) or as a named move. */
const MOVEMENT_SYNONYMS: Readonly<Record<string, RideoMovement | DeskMove>> = {
  locked: 'static',
  still: 'static',
  fixed: 'static',
  none: 'static',
  tripod: 'static',
  push: 'dolly_in',
  push_in: 'push_in',
  dolly_forward: 'dolly_in',
  track_in: 'dolly_in',
  truck_in: 'dolly_in',
  pull: 'dolly_out',
  pull_back: 'pull_out',
  pull_out: 'pull_out',
  dolly_back: 'dolly_out',
  track_out: 'dolly_out',
  track: 'tracking',
  tracking_shot: 'tracking',
  follow: 'tracking',
  following: 'tracking',
  truck: 'tracking',
  trucking: 'tracking',
  hand_held: 'handheld',
  shaky: 'handheld',
  jib: 'crane',
  boom: 'crane',
  zoom_in: 'zoom',
  zoom_out: 'zoom',
  arc: 'orbit',
  circle: 'orbit',
  circling: 'orbit',
  steadicam: 'steadicam_walk',
  gimbal: 'steadicam_walk',
  drone: 'drone_flyover',
  aerial: 'drone_flyover',
  flyover: 'drone_flyover',
  vertigo: 'dolly_zoom',
};

/**
 * A shot's movement words (the brief's `movement`) as the desk reads them: one of the ten planned
 * movements (static, pan, tilt, dolly_in, dolly_out, tracking, handheld, crane, zoom, orbit; the text
 * then gives a pan or an orbit its direction), or a named move of the 20 when the words are one
 * ("orbit_left", "steadicam"). Unknown words: static, `known` false.
 */
export function movementOf(words: string | null): {
  movement: RideoMovement;
  move: DeskMove | null;
  known: boolean;
} {
  if (!words?.trim()) return { movement: 'static', move: null, known: true };
  const key = plainText(words)
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const read = (k: string): RideoMovement | DeskMove | null =>
    (RIDEO_MOVEMENTS as readonly string[]).includes(k)
      ? (k as RideoMovement)
      : (DESK_MOVES as readonly string[]).includes(k)
        ? (k as DeskMove)
        : (MOVEMENT_SYNONYMS[k] ?? null);
  const v = read(key) ?? read(key.split('_')[0]);
  if (!v) return { movement: 'static', move: null, known: false };
  if ((RIDEO_MOVEMENTS as readonly string[]).includes(v)) {
    // a movement whose words name a move of the library ("zoom_out", "crane_down") keeps it
    const named = (DESK_MOVES as readonly string[]).includes(key) ? (key as DeskMove) : null;
    return { movement: v as RideoMovement, move: named, known: true };
  }
  return { movement: 'static', move: v as DeskMove, known: true };
}

// ---------------------------------------------------------------- actor kinds

/** Hints that name a person without saying which: the kind comes from the words (age, gender). */
const PERSON_HINTS = /^(?:person|people|human|humanoid|character|figure|someone|individual|actor|npc)$/;

/** Hints (and words) for people's kinds the desk builds. */
const HUMAN_HINTS: readonly (readonly [RegExp, ActorKind])[] = [
  [/^(?:baby|infant|toddler)$/, 'toddler'],
  [/^(?:child|kid|boy|girl|teen|teenager|schoolboy|schoolgirl)$/, 'child'],
  [/^(?:elder|elderly|senior|old man|old woman|grandma|grandpa|grandmother|grandfather)$/, 'elder'],
  [/^(?:man|male|gentleman|father|dad)$/, 'man'],
  [/^(?:woman|female|lady|mother|mum|mom)$/, 'woman'],
  [/^(?:adult|grown[- ]up)$/, 'adult'],
];

/**
 * Animals the desk has no figure for, staged as the built kind nearest their size and gait: birds
 * and small animals as a cat, wild dogs as a dog, goats as a sheep, big cats as a bear's bulk, big
 * grazers as a cow or a horse.
 */
const STAND_INS: readonly (readonly [RegExp, ActorKind])[] = [
  [
    /\b(?:ducks?|ducklings?|geese|goose|goslings?|swans?|hens?|chickens?|chicks?|roosters?|cockerels?|turkeys?|birds?|parrots?|owls?|pigeons?|doves?|crows?|ravens?|seagulls?|gulls?|penguins?|ostrich(?:es)?|emus?|rabbits?|bunn(?:y|ies)|hares?|squirrels?|hedgehogs?|mice|mouse|rats?|hamsters?|guinea pigs?|ferrets?|frogs?|toads?|turtles?|tortoises?|raccoons?|otters?|beavers?|badgers?|skunks?|possums?|monkeys?|lizards?)\b/,
    'cat',
  ],
  [/\b(?:fox(?:es)?|wolf|wolves|coyotes?|jackals?|dingos?|hyenas?)\b/, 'dog'],
  [/\b(?:goats?|kids? goat|llamas?|alpacas?)\b/, 'sheep'],
  [/\b(?:lions?|lioness(?:es)?|tigers?|leopards?|jaguars?|panthers?|cheetahs?|gorillas?)\b/, 'bear'],
  [
    /\b(?:buffalo(?:es)?|bison|yaks?|moose|elks?|rhinos?|rhinoceros(?:es)?|hippos?|hippopotam(?:us|i)|elephants?)\b/,
    'cow',
  ],
  [/\b(?:camels?|zebras?|giraffes?|unicorns?)\b/, 'horse'],
];

/** The built kind standing in for an animal the desk has no figure of, by its words (null: none named). */
export function standInKind(text: string): { kind: ActorKind; word: string } | null {
  const t = plainText(text);
  let best: { at: number; kind: ActorKind; word: string } | null = null;
  for (const [re, kind] of STAND_INS) {
    const m = re.exec(t);
    if (m && (!best || m.index < best.at)) best = { at: m.index, kind, word: m[0] };
  }
  return best && { kind: best.kind, word: best.word };
}

/** A plural or singular animal word as one animal ("ducks" → "duck", "geese" → "goose", "foxes" → "fox"). */
export function singularAnimal(word: string): string {
  const w = word.toLowerCase();
  const irregular: Readonly<Record<string, string>> = {
    geese: 'goose',
    mice: 'mouse',
    wolves: 'wolf',
    bunnies: 'bunny',
    hippopotami: 'hippopotamus',
    'guinea pigs': 'guinea pig',
  };
  if (irregular[w]) return irregular[w];
  if (/(?:ss|us)$/.test(w)) return w;
  if (/(?:x|ch|ss)es$/.test(w) || /(?:buffalo|rhinoceros|lioness|ostrich)es$/.test(w)) return w.slice(0, -2);
  if (/ies$/.test(w)) return `${w.slice(0, -3)}y`;
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/**
 * Nouns that name a person: named before any animal, they make a cast member one ("A farmer with a
 * goat", rideo's "Mira: 8 girl, slim; …"). Not before "'s" ("the farmer's duck" is a duck).
 */
const PERSON_NOUN =
  /\b(?:girls?|boys?|m[ae]n|wom[ae]n|lad(?:y|ies)|gentlem[ae]n|child(?:ren)?|bab(?:y|ies)|toddlers?|teen(?:ager)?s?|persons?|people|adults?|guys?|kings?|queens?|princes?|princess(?:es)?|knights?|witch(?:es)?|wizards?|pirates?|cowboys?|cowgirls?|mother|father|mum|mom|dad|grand(?:ma|pa|mother|father)|granny|aunt|uncle|sister|brother|son|daughter|wife|husband|farmers?|(?:zoo|shop|inn|bee|game)?keepers?|shepherd(?:ess)?s?|hunters?|vets?|veterinarians?|owners?|trainers?|riders?|jockeys?|teachers?|students?|pupils?|doctors?|nurses?|chefs?|cooks?|bakers?|pilots?|sailors?|soldiers?|officers?|police|detectives?|scientists?|explorers?|rangers?|gardeners?|builders?|drivers?|captains?|miners?|clowns?|guards?|servants?|maids?|butlers?|waiters?|waitress(?:es)?|singers?|dancers?|artists?|painters?|writers?|poets?|musicians?|mayors?|priests?|nuns?|monks?|[a-z]+(?:man|woman|men|women))\b(?!'s\b)/;

/** Words after which an animal is something a member has, does, wears or is with, not what it is. */
const NOT_ITSELF =
  /\b(?:who|whom|whose|which|that|with|without|in|on|at|by|for|from|to|of|near|like|after|behind|beside|under|wearing|wears?|dressed|carr(?:y|ies|ying)|hold(?:s|ing)?|feed(?:s|ing)?|loves?|likes?|has|have|keeps?|owns?|tends?|watch(?:es|ing)?|chas(?:es|ing)|rides?|riding|his|her|their|its|my|your|our)\b/;

/**
 * Words that make the word before them a modifier: a thing it is the shape or print of ("a bird
 * tattoo", "rabbit ears", "a fox-fur hat") or a person or thing it names ("a horse trainer", "a dog
 * walker", "a duck feather").
 */
const MODIFIED =
  /^[\s-]+(?!(?:under|over|after|ever|never|other|rather|either|neither|whether|together|for|nor|near|deer)\b)(?:[a-z]+(?:er|or|ist|man|woman|men|women)s?|costumes?|tattoos?|prints?|patterns?|ears|tails?|masks?|hats?|onesies?|suits?|slippers?|toys?|plush(?:ies)?|shaped|logos?|badges?|fur|pendants?|kites?|t-?shirts?|shirts?|pyjamas|pajamas|puppets?|figurines?|statues?|drawings?|lady|ladies|boys?|girls?)\b/;

/** Words that make the next word a toy or an image ("a teddy bear", "a wooden horse"). */
const TOY_BEFORE =
  /\b(?:teddy|toy|rocking|stuffed|plush|hobby|cuddly|wooden|paper|cardboard|origami|inflatable|plastic|china|porcelain)\s+$/;

/**
 * Words after which the word before is not what the member is: a possessive names whose something
 * is ("crow's feet", "the farmer's duck"), "-like" what it resembles ("a crow-like old woman"), a
 * hyphened "-ed" word a feature ("bull-necked", "doe-eyed", "pigeon-toed"), and "of a man" (or a
 * woman …) a figure of speech ("a bear of a man").
 */
const OWNED_OR_LIKE =
  /^(?:'s\b|-like\b|-[a-z]+ed\b|\s+of\s+an?\s+(?:m[ae]n|wom[ae]n|boy|girl|guy|fellow|lad|lass|lady|gentleman)\b)/;

/** `text` with the words a modifier makes something else (see MODIFIED, OWNED_OR_LIKE, TOY_BEFORE) blanked, same length. */
function blankModifiers(text: string): string {
  return text.replace(/[a-z]+/g, (w, at: number) => {
    const after = text.slice(at + w.length);
    return MODIFIED.test(after) || OWNED_OR_LIKE.test(after) || TOY_BEFORE.test(text.slice(0, at))
      ? ' '.repeat(w.length)
      : w;
  });
}

/**
 * Words after an animal word that keep it the animal: its young ("a bear cub", "a retriever
 * puppy", "a goat kid"), its sex ("a pony mare", "a rabbit doe") and breed words ("a terrier mix",
 * "a Labrador cross", "a collie mixed breed").
 */
const KEEPS_ANIMAL =
  /^(?:cubs?|pups?|pupp(?:y|ies)|kittens?|kits?|foals?|colts?|fill(?:y|ies)|calf|calves|lambs?|kids?|piglets?|fawns?|chicks?|ducklings?|goslings?|joeys?|mares?|stallions?|geldings?|stags?|bucks?|does?|hens?|roosters?|cocks?|drakes?|bulls?|cows?|heifers?|sows?|boars?|ewes?|rams?|mix(?:es)?|mixed|cross(?:es)?|crossbreeds?|breeds?|hybrids?|mongrels?|mutts?)$/;

/** Whether a word alone names an animal (rideo/rules.ts speciesOf's words, or STAND_INS). */
const isAnimalWord = (w: string): boolean =>
  speciesOf({ name: w, summary: '', identity: undefined }) !== null || standInKind(w) !== null;

/** Whether a word alone names a dog of any size ("retriever", "husky", "poodle", "puppy"). */
const isDogWord = (w: string): boolean =>
  /^(?:dog|small_dog)$/.test(speciesOf({ name: w, summary: '', identity: undefined }) ?? '');

/** Body parts and looks that make the animal word before them a person's feature ("bull neck", "doe eyes", "a pony tail"). */
const FEATURE_NOUNS =
  /^(?:neck|eyes?|face|nose|legs?|arms?|shoulders?|chest|jaw|jowls|lips|mouth|teeth|ears?|hands?|feet|foot|toes|hair|head|brows?|lashes|cheeks|chin|belly|gut|back|hips|thighs|skin|grin|smile|gaze|stare|glare|walk|gait|stance|posture|tail)$/;

/** Animal words used for a person's build ("a bear build", "an ox frame"). */
const FIGURATIVE = /^(?:bear|bull|ox|gorilla)$/;

/**
 * Words for a build, after which a FIGURATIVE word is a person's build when the member is dressed
 * as a person ("bear build", "ox frame", "gorilla-sized"; see blankFeatures).
 */
const BUILD_NOUNS = /^(?:build|frame|physique|body|shape|size|type|[a-z]*sized)$/;

/**
 * Garments only a person wears, read in the outfit of rideo's identity line (after "wearing";
 * identityAnimal): a shirt, a top, a suit, a dress, trousers, jeans, shorts, a jersey, a sweater, a
 * jacket, a coat, a vest, a cassock, a kurta, a uniform, a hat, shoes and others ("wearing a black
 * cassock and a white clerical collar", "wearing a climbing harness over a grey t-shirt"). An
 * animal's gear and adornments are none ("a red collar", "a leather harness", "brass bells", "a
 * marigold necklace", "a saddle blanket").
 */
const GARMENT =
  /\b(?:shirts?|t-?shirts?|tees?|polos?|blouses?|tops?|suits?|tuxedos?|dress(?:es)?|skirts?|trousers|pants|jeans|shorts|slacks|chinos|leggings|tights|hoodies?|sweaters?|jumpers?|jerseys?|cardigans?|sweatshirts?|vests?|waistcoats?|blazers?|jackets?|coats?|peacoats?|overcoats?|raincoats?|parkas?|anoraks?|cassocks?|robes?|gowns?|kurtas?|saris?|sarongs?|kimonos?|tunics?|kilts?|overalls|dungarees|aprons?|uniforms?|jumpsuits?|tracksuits?|pyjamas|pajamas|ponchos?|shawls?|cloaks?|capes?|scrubs|hats?|caps?|beanies?|berets?|helmets?|boots|shoes|trainers|sneakers|sandals|loafers|heels|gloves|scarf|scarves|ties?|belts?)\b/i;

/**
 * Stems of the hyphened "-ed" words that say what a member has or is like (a body part, a look or a
 * nature: "thick-necked", "broad-shouldered", "wide-eyed", "grey-bearded", "cold-blooded",
 * "quick-witted", "good-natured"), as a regular expression's source: before "as a(n)" such a word
 * makes a likeness (LIKENESS), where any other hyphened "-ed" word is a past participle that gives a
 * role ("hand-reared", "bottle-fed", "home-bred").
 */
const HAS_ED =
  'neck|shoulder|chest|legg|ey|ear|foot|head|heart|hair|beard|jowl|skinn|bon|bodi|lipp|jaw|back|nos|fac|featur|to|arm|hand|finger|kne|brow|cheek|chinn|hipp|thigh|belli|blood|witt|sight|tongu|skull|limb|mouth|voic|tooth|waist|muscl|temper|natur|humou?r|manner|behav|will|mind|spirit|fram|fist|tail|lash|lidd|throat|colou?r';

/**
 * Words before "as" that give the member a role (LIKENESS), as a regular expression's source: past
 * participles that do not end in "-ed" (bred, kept, bought, sold, born, brought, caught, found, got,
 * given, held, known, taken, won, shown, proven, spoilt, driven, ridden, stolen, chosen, taught,
 * lost, left, sent, drawn, thrown, broken, cast, hidden, beaten), began and begun, and forms of
 * work, use, breed, train, serve, act, double, live, run, compete, perform and volunteer ("works",
 * "using", "doubles", "competes").
 */
const ROLE_WORDS =
  'work(?:s|ing)?|use|uses|using|breed(?:s|ing)?|bred|train(?:s|ing)?|serves?|serving|act(?:s|ing)?|doubles?|doubling|lives?|living|run|runs|running|competes?|competing|performs?|performing|volunteers?|volunteering|kept|bought|sold|born|brought|caught|found|got|given|held|known|taken|won|shown|proven|spoilt|driven|ridden|stolen|chosen|taught|lost|left|sent|drawn|thrown|broken|cast|hidden|beaten|began|begun';

/**
 * An animal word's likeness in an item of rideo's identity line, read on the words before it
 * (blankFeatures): "as a(n)" with at most two words between ("strong as an ox", "as strong as a big
 * old bull", "fierce as a tiger" or "sleek as an otter", whose article MODIFIED blanked before an
 * -er word; after "like" no word is read at all, NOT_ITSELF: "built like a bear"), but not "as"
 * after a word that gives the member a role: a word ending in "-ed" ("retired", "adopted"), one
 * after a hyphen too ("hand-reared", "bottle-fed") unless it says what the member has or is like
 * (HAS_ED: "thick-necked as a bull" is a likeness), a word of ROLE_WORDS ("bred", "farm-born",
 * "works", "driven"), or "home", "life", "up", "out", "away", "over", "years" or "family" ("brought
 * home as a puppy", "began life as a race horse", "grew up as a farm dog", "given away as a puppy"):
 * "worked as a plough horse", "retired as a race horse" and "hand-reared as a foal" are the animal.
 * Another word between the role word and "as" makes a likeness ("used mainly as a pack horse").
 */
const LIKENESS = new RegExp(
  String.raw`\b(?<!(?:(?:^|[^a-z-])(?:[a-z]+ed|home|life|up|out|away|over|years|family)|(?:^|[^a-z])(?:${ROLE_WORDS})|-(?!(?:${HAS_ED})ed\b)[a-z]+ed)\s+)as(?:\s+an?\s+|\s{3,})(?:[a-z-]+\s+){0,2}$`,
);

/**
 * The words an item of rideo's identity line is read by for an animal (sentenceKind: those before
 * any person and any word of NOT_ITSELF) with the animal words that are a person's feature or
 * likeness, or another animal's modifier, blanked, same length: one whose next word (after spaces or
 * a hyphen) is a body part or a look (FEATURE_NOUNS: "bull neck", "doe eyes", "horse face", "chicken
 * legs", "pony tail"), a likeness (LIKENESS: "strong as an ox", "fierce as a tiger"; not a role,
 * "retired as a race horse"), one used for a person's build before a build word when the member is
 * `dressed` as a person (FIGURATIVE before BUILD_NOUNS, the line's outfit naming a person's garment,
 * GARMENT: "White, bear build; wearing a flannel shirt"; not otherwise, whatever the ethnicity and
 * marks say: "brown, hulking bear build", "White, bear build; beard" and "Black, old bear build;
 * wearing a faded circus collar" are bears), and one whose next word is another animal word, not its
 * young, its sex or a breed word (KEEPS_ANIMAL): the later word is the animal ("Australian cattle
 * dog", "bird dog" and "bull terrier" are dogs, but "Shetland pony mare" is a pony and "bear cub" a
 * bear), unless it names a dog and is not a young one (isDogWord): a breed of dog names the dog, the
 * first breed of a cross as in a sentence ("golden retriever-poodle mix" is a retriever, "Labrador
 * poodle mix" a Labrador; "puppy-dog eyes" stay a feature). Any other animal word is read as in a
 * sentence ("sturdy pony build", "golden retriever type", "donkey jack").
 */
function blankFeatures(head: string, dressed: boolean): string {
  return head.replace(/[a-z]+/g, (w, at: number) => {
    if (!isAnimalWord(w)) return w;
    const next = /^[\s-]+([a-z]+)/.exec(head.slice(at + w.length))?.[1] ?? '';
    const feature =
      FEATURE_NOUNS.test(next) ||
      LIKENESS.test(head.slice(0, at)) ||
      (dressed && FIGURATIVE.test(w) && BUILD_NOUNS.test(next)) ||
      (isAnimalWord(next) && !KEEPS_ANIMAL.test(next) && !(isDogWord(w) && !KEEPS_ANIMAL.test(w)));
    return feature ? ' '.repeat(w.length) : w;
  });
}

/**
 * What one sentence of a cast member's own words makes it: an animal (a built kind, or a stand-in for
 * one the desk has no figure for) named before any person and before any word that makes the animal
 * something the member has, does or wears; 'person' when a person is named first; null when it says
 * neither. In an `item` of rideo's identity line an animal word that is a person's feature or
 * likeness, or another animal's modifier, does not count (blankFeatures: "bull neck", "strong as an
 * ox", "cattle dog", and "bear build" when the member is dressed as a person, `item.dressed`).
 */
function sentenceKind(sentence: string, item?: { dressed: boolean }): AnimalWords | 'person' | null {
  const t = blankModifiers(plainText(sentence));
  const person = PERSON_NOUN.exec(t);
  const breaker = NOT_ITSELF.exec(t);
  const before = t.slice(0, Math.min(person?.index ?? t.length, breaker?.index ?? t.length));
  const head = item ? blankFeatures(before, item.dressed) : before;
  let stand: { at: number; kind: ActorKind; word: string } | null = null;
  for (const [re, kind] of STAND_INS) {
    const m = re.exec(head);
    if (m && (!stand || m.index < stand.at)) stand = { at: m.index, kind, word: m[0] };
  }
  const built = speciesOf({ name: stand ? head.slice(0, stand.at) : head, summary: '', identity: undefined });
  if (built) return { kind: built, builtIn: true, word: built.replace(/_/g, ' ') };
  if (stand) return { kind: stand.kind, builtIn: false, word: singularAnimal(stand.word) };
  return person ? 'person' : null;
}

/** An animal a cast member's words make it: a built kind, or the built kind standing in for one the desk has no figure of. */
export interface AnimalWords {
  kind: ActorKind;
  /** Whether the desk has a figure of it (else `kind` stands in for `word`). */
  builtIn: boolean;
  /** The animal as the words name it, singular ("duck"). */
  word: string;
}

/** A gender rideo's identity line gives ("<age> <gender>"). */
const IDENTITY_GENDER = /^(?:male|female|non-?binary|man|woman|boy|girl)$/;

/**
 * The line a cast member's description opens with after the member's name and a colon, as rideo
 * writes its identity line ("Name: <age> <gender>, <ethnicity>, <build>; <marks>; wearing …." —
 * rideo's compactIdentity, followed by its summary), and the text after it (accents folded, case
 * kept). The line runs to its first sentence end (rideo/rules.ts sentenceBreak): a period inside a
 * number ("1.85 m"), after a title ("Dr.", "Mr.", "Mrs.", "Ms.", "St.") or an initial
 * ("Dr. Okafor", "St. Ives", "J. Smith") unless a capitalised word that opens a sentence follows,
 * or after an abbreviation no capital follows ("approx. 160 cm", "e.g. a scar") does not end it, so
 * whatever follows such a period is still the line, not the summary. Null when the description does
 * not open with the name and a colon.
 */
export function identityLine(name: string, description: string): { line: string; rest: string } | null {
  const own = foldText(name).trim().split(/\s+/).filter(Boolean);
  if (!own.length) return null;
  const text = foldText(description);
  const opening = new RegExp(`^\\s*${own.map(escapeRe).join('\\s+')}\\s*:`, 'i').exec(text);
  if (!opening) return null;
  const after = text.slice(opening[0].length);
  const end = sentenceBreak(after);
  return { line: after.slice(0, end.end).trim(), rest: after.slice(end.next).trim() };
}

/**
 * The age and gender a cast member's description opens with as rideo writes them: the first item of
 * its identity line (identityLine), "<age> <gender>" ("45 male", "early 30s female", "8 girl", "6",
 * "male", "early twenties female", "30-ish female", "puppy male"). A gender word last in it (male,
 * female, man, woman, boy, girl, non-binary) makes it an identity line whatever the age says; without
 * one, the item must be an age alone ("8", "thirty", "6 years old"). Null otherwise. Whether the
 * member is a person or an animal is animalOf's: an animal the line names before its marks wins over
 * the gender word.
 */
export function identityOf(name: string, description: string): { age: string; gender: string } | null {
  const id = identityLine(name, description);
  if (!id) return null;
  const words = plainText(id.line.split(/[,;]/)[0]).trim().split(/\s+/).filter(Boolean);
  const gender = IDENTITY_GENDER.test(words.at(-1) ?? '') ? words.pop()! : '';
  const age = words.join(' ');
  if (!gender && !isAgeText(age)) return null;
  return { age, gender };
}

/**
 * The animal the first part of rideo's identity line (before its first ";": the age and gender, the
 * ethnicity and the build items) names as what the member is, each item read alone, as a sentence
 * but for the animal words that are a person's feature or likeness or another animal's modifier
 * (blankFeatures) — "Pip: 3 male, golden retriever, small", "Bella: adult female, chestnut mare",
 * "Clover: 7 female, chestnut, sturdy pony build", "Bruno: 6 male, brown, hulking bear build" (a
 * bear, as "Rob: 35 male, White, bear build; beard" is), "Cub: 2 male, bear cub", "Blue: 3 male,
 * Australian cattle dog" (a dog). The words read
 * end before a word that makes it something the member has, does or is with ("golden retriever with
 * a white chest"), and in the first item only the age, before the gender, can name it ("Kit: kitten
 * female", "Pip: puppy male"). Null when it names none, or names one only as a feature: before a
 * body part or a look ("Tom: 45 male, stocky, bull neck", "Dee: 25 female, Latina, petite, doe
 * eyes", "Ken: 40 male, Asian, horse face"), after "as a(n)" ("strong as an ox") or "like" ("built
 * like a bear"), before a hyphened "-ed" word ("bull-necked"), as a figure of speech ("a bear of a
 * man") or as the build of a member whose outfit (after "wearing") names a garment only a person
 * wears (GARMENT: "Hank: 50 male, White, bear build; wearing a flannel shirt", "Brennan: 58 male,
 * Irish, bear build; wearing a black cassock and a white clerical collar"); the marks after the ";"
 * ("bull neck", "doe eyes") are never read here as what the member is.
 */
function identityAnimal(line: string): AnimalWords | null {
  const [first, ...others] = line.split(';')[0].split(',');
  // "<age> <gender>": the gender is no animal's head ("puppy male")
  const age = first.trim().split(/\s+/);
  if (IDENTITY_GENDER.test(plainText(age.at(-1) ?? ''))) age.pop();
  // dressed as a person: a garment in the outfit ("wearing a flannel shirt"), next to an animal's
  // gear too ("wearing a cassock and a clerical collar"); an animal's gear alone is no garment
  const outfit = /\bwearing\b(.*)/i.exec(line.split(';').slice(1).join(';'))?.[1] ?? '';
  const dressed = GARMENT.test(outfit);
  for (const item of [age.join(' '), ...others]) {
    const k = sentenceKind(item, { dressed });
    if (k && k !== 'person') return k;
  }
  return null;
}

/**
 * The animal a cast member is by its own words, or null for a person (the actor kind of a member
 * without a kind hint, before what the shots say: who rides and holds what). The words read are the
 * description's first sentence (after rideo's "Name:" its identity line: identityLine) and, when that
 * says neither a person nor an animal, the next sentence; then the name ("Duck"). Sentences end as
 * rideo/rules.ts sentencesOf reads them: not at a period inside a number, after a title or an
 * abbreviation. In each, an animal counts only when named before any person and before any word that
 * makes it something the member has, does, wears, is with or resembles: "A white duck" and "Pip: 3
 * male, small; golden fur. A golden retriever puppy." are animals; "A farmer with a goat", "Mira: 8
 * girl, slim; a small bird tattoo …", "A girl in a rabbit costume", "wearing a fox-fur hat", "Jo:
 * tall, thin; crow's feet.", "A crow-like old woman", "A bull-necked farmer" and "Deep in love with
 * birds" are not. An identity line that gives a gender (identityOf: "Tom: 45 male, stocky; bull neck,
 * broken nose", "Dee: early twenties female; doe eyes") is a person's unless its first part names an
 * animal as what the member is, not as a feature (identityAnimal: "Pip: puppy male, small", "Rex:
 * young male, golden retriever", "Kit: kitten female"; not "Tom: 45 male, stocky, bull neck"): an
 * animal word among its marks is a feature ("bull neck", "doe eyes", "a parrot on his shoulder"),
 * and neither it nor the name ("Wolf: 40 male, tall.") makes the member an animal; only the sentence
 * after it (rideo's summary: "Quackers: 2 female, small; white feathers. A curious white duck.")
 * still can.
 */
export function animalOf(name: string, description: string): AnimalWords | null {
  const own = plainText(name).trim();
  const id = identityLine(name, description);
  const sentences = (id ? [id.line, ...sentencesOf(id.rest)] : sentencesOf(description))
    .filter(Boolean)
    .slice(0, 2);
  if (id && identityOf(name, description)?.gender) {
    const named = identityAnimal(id.line);
    if (named) return named;
    const next = id.rest ? sentenceKind(sentencesOf(id.rest)[0] ?? '') : null;
    return next && next !== 'person' ? next : null;
  }
  for (const sentence of sentences) {
    const k = sentenceKind(sentence);
    if (k === 'person') return null;
    if (k) return k;
  }
  const k = own ? sentenceKind(own) : null;
  return k && k !== 'person' ? k : null;
}

/** What a cast member's kind hint says: a built kind, "a person" (the words say which), or nothing the desk knows. */
export type KindHint =
  | { type: 'kind'; kind: ActorKind }
  | { type: 'person' }
  | { type: 'stand_in'; kind: ActorKind; word: string }
  | { type: 'unknown'; hint: string };

/** Reads a cast member's kind hint ("child", "dog", "person", "golden retriever", "duck" …). */
export function readKindHint(hint: string): KindHint {
  const h = plainText(hint).trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  const asKind = h.replace(/ /g, '_');
  if ((BUILT_KINDS as readonly string[]).includes(asKind)) return { type: 'kind', kind: asKind as ActorKind };
  if (PERSON_HINTS.test(h)) return { type: 'person' };
  for (const [re, kind] of HUMAN_HINTS) if (re.test(h)) return { type: 'kind', kind };
  const species = speciesOf({ name: h, summary: '', identity: undefined });
  if (species) return { type: 'kind', kind: species };
  const stand = standInKind(h);
  if (stand) return { type: 'stand_in', ...stand };
  return { type: 'unknown', hint: hint.trim() };
}

/**
 * The words humanKindOf and the other reading rules read of a cast member: its name, its description,
 * and the age and gender of rideo's identity line (identityOf) as rideo's identity fields.
 */
export function castWords(
  name: string,
  description: string,
): { name: string; summary: string; identity: { age: string; gender: string } | undefined } {
  return { name, summary: description, identity: identityOf(name, description) ?? undefined };
}

/**
 * A person's kind from a cast member's words (an age, child or elder words, a gender: rideo's identity
 * line gives both, "Bo: 6 male" a child, "Tom: 72 male" an elder, "Ana: early 30s female" a woman, by
 * humanKindOf's thresholds), adult when they say none.
 */
export function personKind(name: string, description: string): ActorKind {
  return humanKindOf(castWords(name, description));
}

export const isPersonKind = (kind: ActorKind): boolean => HUMANOID_KINDS.includes(kind);
