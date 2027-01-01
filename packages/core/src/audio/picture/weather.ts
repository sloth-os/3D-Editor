import type { Weather } from './beds';

/*
 * The weather the words of a scene tell of: what falls and blows in it, when it begins and when it is over.
 * "The storm is over" is a calm, not a storm.
 */

/** What can begin and end for itself. */
export type Falls = keyof Weather;
export const FALLS: readonly Falls[] = ['rain', 'wind', 'snow', 'thunder'];

const STORM = '(?:thunder ?|snow ?|sand ?)?storms?|blizzard|tempest|hurricane|gale|bad weather';
const NAMES: Readonly<Record<Falls, string>> = {
  rain: `rain(?:fall)?|downpour|drizzle|showers?|${STORM}`,
  wind: `wind|${STORM}`,
  snow: `snow(?:fall)?|${STORM}`,
  thunder: `thunder|rain|${STORM}`,
};
const WATER_VERB: Readonly<Record<Falls, string>> = {
  rain: 'rain',
  wind: 'blow',
  snow: 'snow',
  thunder: 'thunder',
};
const byKind = (make: (names: string, verb: string) => string): Readonly<Record<Falls, RegExp>> =>
  Object.fromEntries(
    FALLS.map((k) => [k, new RegExp(make(`\\b(?:${NAMES[k]})`, WATER_VERB[k]), 'i')]),
  ) as Record<Falls, RegExp>;

const SLOWLY = '(?: \\w+ly| suddenly| now| finally| at last)?';
/** The sentence with which it begins. */
export const BEGINS = byKind(
  (s, v) =>
    `${s}${SLOWLY} (?:begins?|starts?|sets? in|comes? up|picks? up|rises|rolls? in|breaks|arrives)\\b` +
    `|\\b(?:begins?|starts?) (?:to ${v}|${v}ing)\\b|\\bfirst (?:drops|flakes) (?:of (?:${v})\\b)?`,
);
/** The sentence with which it stops, heard until then. */
export const STOPS = byKind(
  (s, v) =>
    `${s}${SLOWLY} (?:stops?|ends?|ceases?|dies|eases|lets? up|passes|clears|abates|subsides|fades|moves (?:on|away|off)|blows (?:over|out))\\b` +
    `|\\bstops? ${v}ing\\b`,
);
/** Words that say it is over already. */
const OVER = byKind(
  (s, v) =>
    `${s}(?: [\\w’']+)? (?:is|are|was|has|have|had)(?: (?:now|long|finally|almost|already|all))? (?:over|gone|past|passed|stopped|ended|died|ceased|eased|blown|cleared|moved|subsided)\\b` +
    `|\\b(?:no|without|no more|after|since) (?:(?:the|a|any|more|last|heavy|night['’]s) )*${s}\\b` +
    `|\\b(?:has|have|had) stopped ${v}ing\\b`,
);

const SAYS: readonly (readonly [RegExp, Partial<Weather>])[] = [
  [/\bblizzard\b|\bsnow ?storm\b/i, { snow: 1, wind: 0.9 }],
  [/\bsand ?storm\b/i, { wind: 0.95 }],
  [
    /\b(?<!sand ?|snow ?)(?:storm\w*|thunderstorm|tempest|hurricane|gale)\b/i,
    { wind: 0.85, rain: 0.6, thunder: true },
  ],
  // rain that nobody tells of and nobody sees is none
  [/\bthunder\w*\b|\blightning\b/i, { thunder: true, wind: 0.5 }],
  [/\b(?:pouring|heavy|lashing|driving|torrential) rain\b|\bdownpour\b/i, { rain: 0.9, wind: 0.4 }],
  [/\brain(?:s|ing|y|drops?)?\b(?! ?(?:coat|bow|boots))/i, { rain: 0.55 }],
  [/\bdrizzl\w+\b/i, { rain: 0.2 }],
  [
    /\b(?:windy|wind (?:howls|blows|whips|tears|roars|rushes|rises|picks up|comes up|dies|drops|eases|stops))\b/i,
    { wind: 0.6 },
  ],
  [/\b(?:breeze|breezy)\b/i, { wind: 0.25 }],
  [
    /\bsnow(?:s|ing|fall|flakes?)\b|\bsnow (?:falls|is falling|drifts|whirls|begins|starts)\b|\b(?:falling|to) snow\b/i,
    { snow: 0.5 },
  ],
];

/** What some words tell of the weather. */
export interface WeatherTold {
  says: Partial<Weather>[];
  /** The words without the sentences that tell of an end. */
  rest: string;
  /** What is over before the scene begins. */
  over: Falls[];
  /** What stops in the course of it. */
  stops: Falls[];
}

export function weatherTold(words: string): WeatherTold {
  const over = new Set<Falls>();
  const stops = new Set<Falls>();
  const rest = words
    .split(/(?<=[.!?;])\s+|\n+/)
    .filter((sentence) => {
      const gone = FALLS.filter((k) => OVER[k].test(sentence));
      for (const k of gone) over.add(k);
      for (const k of FALLS) if (STOPS[k].test(sentence)) stops.add(k);
      return !gone.length;
    })
    .join('\n');
  return {
    says: SAYS.filter(([re]) => re.test(rest)).map(([, w]) => w),
    rest,
    over: [...over],
    stops: [...stops],
  };
}
