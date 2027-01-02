import { EXPRESSION_NAMES } from '../character/face-controls';
import { strokeInWords, strokeOf } from '../clips/speech';
import { WALK_STYLES, type StyleMix, type WalkStyle } from '../desk/characters/gait-styles';
import type { DirectedStroke, SceneDirection } from '../doc/film-types';
import { moodOf } from './deeds';
import { mannerInWords } from './manner';
import type { LineDirection, ToldAct } from './perform-speech';
import type { SceneTimes } from './scene-times';
import type { ScriptScene } from './scenes';

/*
 * What a director says of a scene (docs/film-editing.md, "Directing the acting"). Directions are kept with the scene
 * (FilmSceneInfo.directions), each about a line, a sentence of the action, a time or the whole of it, and acting it
 * anew obeys them. The words in the script's parentheses are read in the same way, and come under them.
 */

/** What a direction says, without whom and when. */
export type DirectionWords = Pick<
  SceneDirection,
  'energy' | 'hands' | 'pause_before' | 'tempo' | 'look' | 'posture' | 'face'
>;

// ------------------------------------------------------------------------------------- in words

const ENERGY: readonly (readonly [RegExp, number])[] = [
  [
    /\b(?:whisper\w*|under (?:his|her|their) breath|barely (?:audible|moving)|much (?:smaller|less|quieter))\b/i,
    0.35,
  ],
  [
    /\b(?:small(?:er)?|less|quiet(?:er|ly)?|calm(?:er|ly)?|soft(?:er|ly)?|low(?:er)?|held back|restrained|tired(?:ly)?)\b/i,
    0.6,
  ],
  [/\b(?:much (?:bigger|more|louder)|shout\w*|yell\w*|scream\w*|furious(?:ly)?)\b/i, 1.7],
  [/\b(?:big(?:ger)?|more|loud(?:er|ly)?|strong(?:er|ly)?|excited(?:ly)?)\b/i, 1.35],
];
const TEMPO: readonly (readonly [RegExp, number])[] = [
  [/\b(?:slow(?:er|ly)?|without hurry|takes? (?:his|her|their) time)\b/i, 0.75],
  [/\b(?:fast(?:er)?|quick(?:er|ly)?|hurried(?:ly)?|hasty|hastily)\b/i, 1.3],
];
const STILL =
  /\b(?:still|motionless|without (?:moving|a movement|moving a muscle)|(?:does not|doesn't|not) move|not moving|no (?:hands|gestures?)|hands (?:still|down)|frozen)\b/i;
/** 'on the word never', 'on "never"', 'at never'. */
const ON_WORD =
  /\b(?:on|at|until|till|with)\s+(?:the\s+)?(?:word\s+)?(?:['"‘’“”]([\p{L}\p{N}'’ -]+?)['"‘’“”]|(?<=\bword\s+)([\p{L}\p{N}'’]+))/iu;
const AWAY = /\b(?:looks? away|looking away|(?:not|without) looking|avoids? (?:his|her|their|the) eyes?)\b/i;
const DOWN = /\b(?:looks? down|looking down|eyes? (?:down|lowered|on the (?:floor|table|ground)))\b/i;
const LOOKS_AT =
  /\b(?:looks?|looking|eyes|stares?|staring) (?:at|on|to) (?:the |his |her |their )?([\p{L}'’-]+)/iu;
const PAUSE = /\b(?:(long|short)\s+)?(?:pause|beat|silence|hesitat(?:es|ing|ion))\b/i;
const SECONDS = /\b(\d+(?:[.,]\d+)?)\s*(?:s|sec|seconds?)\b/i;

/** What a direction in words asks for: 'smaller; still until the word never; then the flat hand on the table'. */
export function directionInWords(text: string): DirectionWords {
  const out: DirectionWords = {};
  const strokes: DirectedStroke[] = [];
  let still = false;
  /** The word something was to last until: what comes next falls on it. */
  let until: string | null = null;
  for (const part of text.split(/[;,.]|\band then\b|\bthen\b/i)) {
    if (!part.trim()) continue;
    const said = ON_WORD.exec(part);
    const word = said ? (said[1] ?? said[2]) : null;
    if (STILL.test(part)) {
      still = true;
      if (word) until = word;
      continue;
    }
    const away = AWAY.test(part);
    const down = DOWN.test(part);
    const at = LOOKS_AT.exec(part)?.[1];
    if (away || down || at) out.look = away ? 'away' : down ? 'down' : at!;
    const without = said ? part.replace(said[0], '') : part;
    const stroke = away || down || at ? undefined : strokeInWords(without);
    if (stroke) {
      const on = word ?? until;
      const hand = /\b(left|right) (?:hand|fist|finger|palm)\b/i.exec(part)?.[1].toLowerCase();
      strokes.push({
        stroke: stroke.id,
        ...(on ? { word: on } : {}),
        ...(hand ? { hand: hand as 'left' | 'right' } : {}),
      });
      until = null;
      continue;
    }
    const pause = PAUSE.exec(part);
    if (pause) {
      const n = Number(SECONDS.exec(part)?.[1].replace(',', '.'));
      out.pause_before = n || (pause[1] === 'long' ? 2 : pause[1] === 'short' ? 0.5 : 1);
      continue;
    }
    const energy = ENERGY.find(([re]) => re.test(part))?.[1];
    if (energy !== undefined) out.energy = energy;
    const tempo = TEMPO.find(([re]) => re.test(part))?.[1];
    if (tempo !== undefined) out.tempo = tempo;
    const mood = energy === undefined || energy > 1.5 ? moodOf(part) : null;
    if (mood) out.face = mood.expression;
    if (Object.keys(postureInWords(part)).length && !/\b(?:quietly|silently)\b/i.test(part))
      out.posture = part.trim();
  }
  if (strokes.length) out.hands = strokes;
  else if (still) out.hands = 'still';
  return out;
}

/** How somebody holds themselves by words: 'hunched', 'chin up', 'proud', 'tired'. */
export function postureInWords(text: string): StyleMix {
  const own = text.trim().toLowerCase() as WalkStyle;
  return WALK_STYLES.includes(own) ? { [own]: 1 } : mannerInWords(text);
}

/** What the parentheses before a line ask of hands and eyes; how loud it is, and what is felt, is read elsewhere. */
function inParentheses(text: string): Pick<DirectionWords, 'hands' | 'look' | 'tempo'> {
  if (!text) return {};
  const { hands, look, tempo } = directionInWords(text);
  return { ...(hands && { hands }), ...(look && { look }), ...(tempo && { tempo }) };
}

// --------------------------------------------------------------------------- where a direction belongs

const plain = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** How much two texts have in common (0 … 1). */
function alike(a: string, b: string): number {
  const [x, y] = [new Set(plain(a)), new Set(plain(b))];
  if (!x.size || !y.size) return 0;
  return [...x].filter((w) => y.has(w)).length / Math.max(x.size, y.size);
}

/** Half of the words have to be there still for a line that was rewritten to keep its direction. */
const SAME_ENOUGH = 0.5;

/** The place of a line or sentence among those of its scene now, by where it was and its words; null when it is gone. */
export function placeNow(
  was: { index: number; text: string },
  now: readonly { text: string }[],
): number | null {
  if (now[was.index]?.text === was.text) return was.index;
  let best: number | null = null;
  let much = 0;
  now.forEach((x, i) => {
    const same = x.text === was.text ? 2 : alike(x.text, was.text);
    const nearer = best === null || Math.abs(i - was.index) < Math.abs(best - was.index);
    if (same >= SAME_ENOUGH && (same > much || (same === much && nearer))) [best, much] = [i, same];
  });
  return best;
}

/** A direction at its place in the scene as it is now. */
export interface PlacedDirection {
  d: SceneDirection;
  line: number | null;
  beat: number | null;
  /** What it was about is not in the script any more. */
  lost: boolean;
}

export function placedDirections(
  scene: Pick<ScriptScene, 'lines' | 'beats'>,
  list: readonly SceneDirection[],
): PlacedDirection[] {
  return list.map((d) => {
    const line = d.line ? placeNow(d.line, scene.lines) : null;
    const beat = d.beat ? placeNow(d.beat, scene.beats) : null;
    return { d, line, beat, lost: !!(d.line && line === null) || !!(d.beat && beat === null) };
  });
}

/** Everything that is asked of the people of a scene, for the planner of their acts. */
export interface SceneTold {
  direction(who: string, line: number): LineDirection;
  told: ToldAct[];
  lost: SceneDirection[];
}

const asFace = (name: string | undefined): LineDirection['face'] => {
  const expression = EXPRESSION_NAMES.find((n) => n === name);
  return expression && { expression, amount: 0.85 };
};

function asLine(d: DirectionWords & { take?: number }): LineDirection {
  const posture = d.posture ? postureInWords(d.posture) : {};
  const face = asFace(d.face);
  return {
    ...(d.energy !== undefined && { energy: d.energy }),
    ...(d.tempo !== undefined && { tempo: d.tempo }),
    ...(d.hands !== undefined && { hands: d.hands }),
    ...(d.take !== undefined && { take: d.take }),
    ...(d.look && { look: d.look }),
    ...(face && { face }),
    ...(Object.keys(posture).length && { posture }),
  };
}

export function toldOfScene(
  scene: Pick<ScriptScene, 'lines' | 'beats' | 'characters'>,
  list: readonly SceneDirection[],
  times: SceneTimes,
): SceneTold {
  const placed = placedDirections(scene, list);
  const all = (p: PlacedDirection): boolean => !p.d.line && !p.d.beat;
  const at = (s: number): number => times.start + Math.round(s * times.fps);
  const covers = (d: SceneDirection, frame: number): boolean =>
    frame >= at(d.from ?? 0) - 1 && frame < (d.to === undefined ? Infinity : at(d.to));
  const script = scene.lines.map((l) => inParentheses(l.parenthetical));

  const direction = (who: string, line: number): LineDirection => {
    const l = scene.lines[line];
    if (!l) return {};
    const speaks = l.speaker === who;
    const out: LineDirection = speaks ? asLine(script[line]) : {};
    for (const p of placed) {
      const { d } = p;
      if (!all(p) || (d.who && d.who !== who) || !covers(d, times.lines[line].from)) continue;
      // eyes, face and posture go over the whole time, not line by line
      const { energy, tempo, hands } = asLine(d);
      Object.assign(out, energy !== undefined && { energy }, tempo !== undefined && { tempo });
      if (hands === 'still') out.hands = hands;
    }
    for (const { d, line: own } of placed) {
      if (own !== line) continue;
      if (d.take !== undefined) out.take = d.take;
      if (d.who ? d.who === who : speaks) Object.assign(out, asLine(d));
    }
    return out;
  };

  const told = placed.flatMap((p): ToldAct[] => {
    const { d } = p;
    // (a time before the first picture, since the scene begins later, is nobody's)
    if (p.lost || d.line || (d.to !== undefined && d.to <= 0)) return [];
    const b = p.beat === null ? null : scene.beats[p.beat];
    const time = p.beat === null ? null : times.beats[p.beat];
    const { energy, tempo, ...rest } = asLine(d);
    if (!b && typeof rest.hands !== 'object' && !rest.look && !rest.face && !rest.posture) return [];
    const from = time ? time.from : at(Math.max(0, d.from ?? 0));
    const to = time
      ? Math.max(time.to, time.from + times.fps)
      : d.to === undefined
        ? times.end + 1
        : at(d.to);
    const who = d.who ? [d.who] : b ? (b.by ? [b.by, ...b.with] : []) : scene.characters;
    const more = { ...(energy !== undefined && { energy }), ...(tempo !== undefined && { tempo }) };
    return who.map((w) => ({ who: w, from, to, text: b?.text ?? d.note ?? '', ...rest, ...more }));
  });
  return { direction, told, lost: placed.filter((p) => p.lost).map((p) => p.d) };
}

// ------------------------------------------------------------------------------------ keeping and telling

const sameTarget = (a: Omit<SceneDirection, 'id'>, b: Omit<SceneDirection, 'id'>): boolean =>
  a.who === b.who &&
  a.line?.index === b.line?.index &&
  a.beat?.index === b.beat?.index &&
  a.from === b.from &&
  a.to === b.to;

/** Directions put to those a scene has; one about the same line and person takes over what it says anew. */
export function addDirections(
  had: readonly SceneDirection[],
  more: readonly Omit<SceneDirection, 'id'>[],
  /** They stand in the place of those about the same, whole. */
  anew = false,
): SceneDirection[] {
  const out = [...had];
  let last = Math.max(0, ...had.map((d) => Number(/^d(\d+)$/.exec(d.id)?.[1] ?? 0)));
  for (const d of more) {
    const i = out.findIndex((x) => sameTarget(x, d));
    const was = out[i];
    // (the time a pause has taken, and another take of the line, are no words of the direction)
    if (was && anew) {
      const { id, paused, take } = was;
      out[i] = { id, ...d, ...(paused ? { paused } : {}), ...(take ? { take } : {}) };
    } else if (was) out[i] = { ...was, ...d };
    else out.push({ id: `d${++last}`, ...d });
  }
  return out;
}

/** A direction in a few words: 'energy 0.6, flat hand down on 'never''. */
export function toldInWords(d: SceneDirection): string {
  const hands =
    d.hands === 'still'
      ? 'hands still'
      : d.hands
          ?.map(
            (h) =>
              (strokeOf(h.stroke)?.label ?? h.stroke).toLowerCase() +
              (h.word ? ` on '${h.word}'` : '') +
              (h.hand ? ` (${h.hand} hand)` : ''),
          )
          .join(', ');
  return [
    d.energy !== undefined && `energy ${d.energy}`,
    hands,
    d.pause_before && `a pause of ${d.pause_before} s before it`,
    d.tempo !== undefined && `tempo ${d.tempo}`,
    d.look && (/^(?:away|down|up)$/.test(d.look) ? `looks ${d.look}` : `looks at ${d.look}`),
    d.posture && `holds themselves ${d.posture}`,
    d.face && `face: ${d.face}`,
    d.take !== undefined && `take ${d.take}`,
  ]
    .filter(Boolean)
    .join('; ');
}
