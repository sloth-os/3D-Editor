import { ACT_SECONDS, type ActKind } from './script-words';
import type { ScriptBeat } from './beats';
import type { ScriptDeed } from './deeds';
import type { ScriptScene } from './scenes';

/*
 * Who goes where, by the words of the script: which deeds lead somewhere and how fast, and who comes into a scene or
 * leaves it. Coverage shows nobody before they are there, staging puts them where they begin, the acting has them walk.
 */

/** How somebody goes, by the verb: metres a second of an adult. */
export const GOES: Readonly<Record<string, number>> = {
  walk: 1.25,
  go: 1.25,
  come: 1.25,
  cross: 1.3,
  step: 1,
  stroll: 0.95,
  wander: 0.85,
  pace: 1.1,
  march: 1.45,
  hurry: 1.9,
  storm: 1.9,
  rush: 3,
  run: 3.1,
  race: 3.6,
  dash: 3.6,
  chase: 3.3,
  flee: 3.5,
  jog: 2.4,
  skip: 2.2,
  sneak: 0.6,
  creep: 0.5,
  tiptoe: 0.6,
  stagger: 0.8,
  limp: 0.7,
  shuffle: 0.6,
  trudge: 0.8,
  approach: 1.1,
  follow: 1.3,
  join: 1.25,
  return: 1.25,
  leave: 1.3,
  enter: 1.2,
  exit: 1.3,
  hide: 1.7,
  retreat: 0.9,
  move: 1.1,
  head: 1.3,
  arrive: 1.2,
  pass: 1.3,
  climb: 0.7,
  back: 0.8,
};

/** The same of verbs that are of going only with a way ('stomps to the door'; 'stomps' alone is done on the spot). */
const WITH_A_WAY: Readonly<Record<string, number>> = {
  saunter: 0.95,
  amble: 0.9,
  stride: 1.55,
  strut: 1.15,
  swagger: 1.1,
  prance: 1.4,
  bounce: 1.4,
  stomp: 1.4,
  plod: 0.75,
  slog: 0.75,
  lumber: 0.95,
  waddle: 0.85,
  hobble: 0.65,
  totter: 0.6,
  shamble: 0.75,
  lurch: 0.85,
  stumble: 0.9,
  wobble: 0.8,
  slink: 0.7,
  prowl: 0.7,
  scurry: 2.3,
  scamper: 2.4,
};

/** Whether a deed gets somebody on their feet: 'jumps up', 'gets up from the chair', 'springs to her feet'. */
export const getsUp = (d: ScriptDeed): boolean =>
  /\bto (?:his|her|their|its) feet\b/i.test(d.rest) ||
  ((/^(?:rise|arise)$/.test(d.verb) ||
    (/^(?:get|stand|jump|leap|spring|shoot|bolt|scramble|struggle)$/.test(d.verb) && d.particle === 'up')) &&
    // 'jumps up and down', 'climbs up on the wall', 'rises into the air' do not
    !d.ways.some((w) => /^(?:down|on|onto|to|at|in|into|over|above)$/.test(w.how)));

/** Whether a deed ends somebody's sleep. */
export const wakes = (d: ScriptDeed): boolean =>
  /^(?:wake|awake|awaken)$/.test(d.verb) || (d.verb === 'sit' && d.particle === 'up');

/** What the way of going is changed by. */
const MANNERS: readonly [RegExp, number][] = [
  [/\b(?:slow\w*|careful\w*|cautious\w*|hesitant\w*|heav\w+)\b/i, 0.7],
  [/\b(?:quiet\w*|silent\w*|soft\w*|gentl\w*)\b/i, 0.8],
  [/\b(?:quick\w*|fast|swift\w*|hurried\w*|brisk\w*|excited\w*|at once)\b/i, 1.4],
];

/** Whether a deed leads somewhere. */
export function goesSomewhere(d: ScriptDeed): boolean {
  if (d.verb === 'hide') return d.ways.length > 0;
  if (d.kind !== 'MOVE' && d.kind !== 'ENTER' && d.kind !== 'EXIT') return false;
  return (
    Object.hasOwn(GOES, d.verb) ||
    d.kind !== 'MOVE' ||
    (d.ways.length > 0 && !/^(?:dance|jump|float|fly|swim|fall|land)$/.test(d.verb))
  );
}

/** How fast somebody `height` tall goes by a deed (m/s). */
export function paceOf(d: Pick<ScriptDeed, 'verb' | 'rest'>, height: number): number {
  const manner = MANNERS.find(([re]) => re.test(d.rest))?.[1] ?? 1;
  return (GOES[d.verb] ?? WITH_A_WAY[d.verb] ?? 1.2) * manner * Math.sqrt(height / 1.7);
}

/** The part of a beat's time each of its deeds has: what follows the first one overlaps with it. */
export function deedShares(deeds: readonly { kind: ActKind }[]): number[] {
  const weights = deeds.map((d, i) => (i ? 0.6 : 1) * (ACT_SECONDS[d.kind] ?? 1));
  const all = weights.reduce((x, y) => x + y, 0) || 1;
  return weights.map((w) => w / all);
}

/** What one comes in and goes out by. */
export const DOOR = /\b(?:door|doorway|entrance|exit|gate|gateway|entry)\b/i;

/** Whether a deed opens or closes a door: 'opens the gate', 'pushes the door open', 'slams it shut' is not told of one. */
export function worksDoor(
  d: Pick<ScriptDeed, 'verb' | 'object' | 'rest' | 'particle'>,
): 'open' | 'closed' | null {
  if (!LEAF.test(d.object)) return null;
  if (/^(?:close|shut|slam)$/.test(d.verb)) return 'closed';
  if (/^(?:open|unlock)$/.test(d.verb)) return 'open';
  if (!/^(?:push|pull|throw|kick|swing|fling|draw|tear)$/.test(d.verb)) return null;
  return /\b(?:shut|closed|to)\b/i.test(d.rest) ? 'closed' : /\bopen\b/i.test(d.rest) ? 'open' : null;
}
const LEAF = /\b(?:door|gate)s?\b/i;

/** Rooms, and places under the open sky: what one comes into, or leaves for. */
const ROOMS =
  /\b(?:room|kitchen|hall(?:way)?|corridor|house|home|shop|store|workshop|studio|class(?:room)?|office|attic|cellar|basement|bed ?room|bath ?room|barn|stable|church|inn|tavern|caf[eé]|bakery|library|museum|station|cabin|hut|shed|tent|cave|castle|tower|lighthouse|building)\b/i;
const OUTDOORS =
  /\b(?:yard|courtyard|garden|clearing|street|alley|square|village|town|city|camp|harbou?r|meadow|field|forest|woods|night|rain|snow|storm|fog|mist|dark(?:ness)?|distance|open)\b/i;
const VIEW = /\b(?:view|sight|frame|picture|shot|scene)\b/i;
/** Verbs that say by themselves that somebody comes, or goes for good. */
const COMES = /^(?:enter|arrive|appear|emerge|return)$/;
const LEAVES = /^(?:exit|depart|disappear|vanish|flee|escape)$/;

/** Whether somebody comes into the scene by a deed ('IN'), goes out of it ('OUT'), or neither (null). */
export type Passage = 'IN' | 'OUT' | null;

type PlaceOfScene = Pick<ScriptScene, 'place' | 'area' | 'int_ext'>;

/** What leads from somewhere outside a picture into it. */
const ROUTES =
  /\b(?:path|road|street|lane|alley|track|trail|drive(?:way)?|avenue|pavement|sidewalk|pier|jetty|dock|quay|bridge|beach|sand|shore|dunes?|hill(?:side)?|slope|bank|field|meadow|grass|snow|ice|stairs?|stairway|steps|corridor|hall(?:way)?|passage|tunnel)\b/i;

/**
 * Whether somebody of whom a scene tells only later than of others arrives by what they do first: 'comes down the
 * pier', 'comes running', 'walks up the path', 'runs over the sand'.
 */
function arrives(d: ScriptDeed, next: ScriptDeed | undefined): boolean {
  if (d.kind !== 'MOVE') return false;
  const [way] = d.ways;
  const comes = d.verb === 'come';
  if (!way) return comes && !d.object && !d.particle && next?.kind === 'MOVE';
  if (!way.where || way.who) return false;
  if (comes)
    return (
      /^(?:down|up|along|over|across|around|through|by|past)$/.test(way.how) &&
      /^(?:the|an?|his|her|their|its)\b/i.test(way.where)
    );
  return (
    (Object.hasOwn(GOES, d.verb) || Object.hasOwn(WITH_A_WAY, d.verb)) &&
    !/^(?:go|climb|pace|pass|cross)$/.test(d.verb) &&
    /^(?:down|up|along|over)$/.test(way.how) &&
    ROUTES.test(way.where)
  );
}

/** What the words of a deed alone say; `there`: whether they were there before it. */
function saidPassage(d: ScriptDeed, scene: PlaceOfScene, there: boolean): Passage {
  const [way] = d.ways;
  const where = way?.where ?? '';
  const own = where !== '' && isPlaceOf(scene, where);
  if (d.kind === 'ENTER') {
    if (COMES.test(d.verb)) return 'IN';
    if (way?.how !== 'in') return !way || /^(?:from|out)$/.test(way.how) ? 'IN' : null;
    // 'comes in', 'drifts into view'; 'into the sea', 'into the chair' is from where one is
    if (!where || own || VIEW.test(where)) return way.who ? null : 'IN';
    const inside = ROOMS.test(where);
    if (!inside && !OUTDOORS.test(where)) return null;
    // into a room out of a house's garden is out of the picture, into the kitchen at the start is into it
    if (there) return 'OUT';
    return scene.int_ext === '' || inside === (scene.int_ext !== 'EXT') ? 'IN' : 'OUT';
  }
  if (d.kind !== 'EXIT') return null;
  if (LEAVES.test(d.verb)) return 'OUT';
  if (d.verb === 'leave') return !d.object || isPlaceOf(scene, d.object) || goesOut(d.object) ? 'OUT' : null;
  if (!way) return 'OUT';
  if (way.how === 'from') return own || goesOut(where) ? 'OUT' : null;
  if (way.how !== 'out' && way.how !== 'away') return null;
  // 'walks out onto the pier', 'walks away from the window': still there; 'runs out into the garden': gone
  const to = d.ways.slice(1).find((w) => w.where || w.who);
  if (!to || to.how === 'through') return 'OUT';
  if (to.how === 'from') return to.who || isPlaceOf(scene, to.where) ? 'OUT' : null;
  return to.where && goesOut(to.where) && !isPlaceOf(scene, to.where) ? 'OUT' : null;
}

const goesOut = (where: string): boolean => DOOR.test(where) || ROOMS.test(where) || OUTDOORS.test(where);

/** Whether words mean the place a scene plays at. */
function isPlaceOf(scene: PlaceOfScene, where: string): boolean {
  const words = where.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
  const own = `${scene.place} ${scene.area}`.toLowerCase();
  return words.some((w) => w !== 'the' && new RegExp(`\\b${w}\\b`, 'u').test(own));
}

/** What of a scene tells who is there. */
export type PresenceScene = PlaceOfScene & Pick<ScriptScene, 'parts' | 'beats' | 'characters'>;

/** What somebody does or says in a scene, by the part it stands in. */
type Doing = { part: number; beat: number; deed: ScriptDeed } | { part: number; deed: null };

/**
 * Who of a scene is there at each moment of it. Somebody is away from the start when the first thing they do is to
 * come in; and gone after they went out, unless the script goes on about them as if they were there.
 */
export class ScenePresence {
  private readonly there: ReadonlySet<string>[];
  private readonly passages = new Map<string, Map<ScriptDeed, 'IN' | 'OUT'>>();
  private readonly first = new Map<string, number>();

  constructor(scene: PresenceScene) {
    const there = scene.parts.map(() => new Set<string>());
    this.there = there;
    for (const who of scene.characters) {
      const doing = doingOf(scene, who);
      const mine = new Map<ScriptDeed, 'IN' | 'OUT'>();
      this.passages.set(who, mine);
      /** From which part on they are there; −1: they are away. */
      let since = 0;
      const said = (x: Doing, is: boolean): Passage => (x.deed ? saidPassage(x.deed, scene, is) : null);
      // 'opens the door and comes in': from the other side of it
      const [first, second] = doing;
      const opens =
        !!first?.deed && worksDoor(first.deed) === 'open' && !!second && first.part === second.part;
      const comes = opens ? second : first;
      const arrival = !opens && !!first?.deed && isArrival(scene, who, first, second);
      if ((comes && said(comes, false) === 'IN') || arrival) since = -1;
      const from = since;
      doing.forEach((x, i) => {
        const goes = i === 0 && arrival ? 'IN' : said(x, since >= 0);
        const next = doing[i + 1];
        if (from < 0 && opens && i < 2) {
          since = x.part;
          if (i && x.deed) mine.set(x.deed, 'IN');
          else if (x.deed) this.first.set(who, x.beat);
        } else if (since < 0) {
          // whoever speaks or acts is there, also when nothing says how they came
          since = x.part;
          if (goes === 'IN' && x.deed) {
            mine.set(x.deed, 'IN');
            if (i === 0 && from < 0) this.first.set(who, x.beat);
          }
        } else if (goes === 'OUT' && x.deed && (!next || said(next, false) === 'IN')) {
          mine.set(x.deed, 'OUT');
          for (let k = since; k <= x.part; k++) there[k].add(who);
          since = -1;
        }
      });
      if (since >= 0) for (let k = since; k < there.length; k++) there[k].add(who);
    }
  }

  /** Who is there during a part of the scene: also who comes in with it, and who goes out by it. */
  at(part: number): ReadonlySet<string> {
    return this.there[part] ?? new Set();
  }

  /** Whether somebody comes in or goes out by a deed. */
  passage(who: string, d: ScriptDeed): Passage {
    return this.passages.get(who)?.get(d) ?? null;
  }

  /** The beat by which somebody comes in who is away when the scene begins, null for who is there from the start. */
  comes(who: string): number | null {
    return this.first.get(who) ?? null;
  }
}

/** Whether the first thing somebody does has them come to others the scene has told of before, without them. */
function isArrival(scene: PresenceScene, who: string, first: Doing, second: Doing | undefined): boolean {
  if (
    !first.deed ||
    !arrives(first.deed, second?.part === first.part ? (second.deed ?? undefined) : undefined)
  )
    return false;
  const before = scene.parts.slice(0, first.part);
  const others = before.some((p) =>
    p.type === 'LINE' ? !p.line.off : p.beat.by !== null && p.beat.by !== '' && p.beat.by !== who,
  );
  const name = new RegExp(
    `(?<![\\p{L}\\p{N}])${who.replace(/[^\p{L}\p{N} ]/gu, '.')}(?![\\p{L}\\p{N}])`,
    'iu',
  );
  return others && !before.some((p) => p.type === 'BEAT' && name.test(p.beat.text));
}

const known = new WeakMap<readonly unknown[], ScenePresence>();
/** The presence of the people of a scene, worked out once. */
export function presenceOf(scene: PresenceScene): ScenePresence {
  let p = known.get(scene.parts);
  if (!p) known.set(scene.parts, (p = new ScenePresence(scene)));
  return p;
}

/** Whoever is met by somebody within so many sentences and lines waits for them. */
const MEETS_WITHIN = 3;

/** Who comes to somebody soon after a part of a scene, null when nobody does: they stop some way off, and are met. */
export function metBy(scene: Pick<ScriptScene, 'parts'>, who: string, part: number): string | null {
  for (const x of scene.parts.slice(part + 1, part + 1 + MEETS_WITHIN)) {
    const [deed] = x.type === 'BEAT' && x.beat.by !== who ? x.beat.deeds : [];
    if (!deed || !goesSomewhere(deed)) continue;
    const way = deed.ways.find((w) => w.who === who);
    if (way ? way.how !== 'from' : deed.partner === who) return (x.type === 'BEAT' && x.beat.by) || null;
  }
  return null;
}

/** What makes a thing fly. */
export const THROWS = /^(?:throw|toss|hurl|fling|pitch|lob|cast|kick)$/;

/** To whom somebody gives, hands or throws something by a deed. */
export function goesTo(d: Pick<ScriptDeed, 'partner' | 'ways'>): string | null {
  const way = d.ways.find((w) => w.who);
  return way ? (/^(?:to|over|at)$/.test(way.how) ? way.who! : null) : d.partner;
}

/** With whom something changes hands by a deed: who gets it, or who it is taken from. */
export const passesWith = (d: Pick<ScriptDeed, 'partner' | 'ways'>): string | null =>
  goesTo(d) ?? d.ways.find((w) => w.who && w.how === 'from')?.who ?? null;

/** Whether one of two people throws something to the other in a scene. */
export const throwsTo = (scene: Pick<ScriptScene, 'beats'>, a: string, b: string): boolean =>
  scene.beats.some((x) =>
    x.deeds.some((d) => {
      const to = goesTo(d);
      return THROWS.test(d.verb) && ((x.by === a && to === b) || (x.by === b && to === a));
    }),
  );

/** Whether a beat says what `who` does: alone, or with others. */
const doesIt = (b: ScriptBeat, who: string): boolean => b.by === who || b.with.includes(who);

function doingOf(scene: Pick<ScriptScene, 'parts' | 'beats'>, who: string): Doing[] {
  return scene.parts.flatMap((p, part): Doing[] => {
    if (p.type === 'LINE') return p.line.who.includes(who) && !p.line.off ? [{ part, deed: null }] : [];
    const beat = scene.beats.indexOf(p.beat);
    return doesIt(p.beat, who) ? p.beat.deeds.map((deed) => ({ part, beat, deed })) : [];
  });
}
