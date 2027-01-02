/*
 * What a script says of a place, as layers of dressing (sets/lived.ts): "a messy kitchen", "packed boxes everywhere".
 * The words are data: a theme each, and how much of it and in which order.
 */

/** Words that name a theme. */
export const LIVED_WORDS: readonly (readonly [theme: string, words: RegExp, order?: number])[] = [
  [
    'MEAL',
    /\b(?:table (?:is |has been )?(?:laid|set)\b|(?:laid|set) table\b|before (?:the |a )?(?:dinner|supper|lunch|breakfast|meal)\b|(?:dinner|supper|lunch|breakfast) is ready\b)/i,
    0.9,
  ],
  [
    'DISHES',
    /\b(?:(?:dirty|unwashed|used|piled|stacked) (?:dishes|plates|pots|cups)|(?:dishes|plates|cups) (?:pile|piled|stacked|everywhere|in the sink)|after (?:the |a )?(?:dinner|supper|lunch|breakfast|meal|feast)|left-?overs)\b/i,
  ],
  [
    'PAPERS',
    /\b(?:(?:papers|letters|documents|files|sheets of paper|newspapers|drafts|manuscripts) (?:lie|lying|are|cover|covering|everywhere|all over|on the floor|strewn|scattered|piled|in piles)|(?:piles|stacks|heaps|mountains) of (?:paper|papers|letters|files|documents|newspapers)|crumpled (?:paper|papers|pages))\b/i,
  ],
  [
    'LAUNDRY',
    /\b(?:laundry|washing (?:hangs|lies|basket)|dirty clothes|(?:clothes|shirts|socks) (?:lie|lying|are|cover|everywhere|all over|on the floor|strewn|scattered)|(?:piles?|heaps?) of (?:clothes|washing))\b/i,
  ],
  ['CABLES', /\b(?:cables?|wires|extension leads?|power cords?)\b/i],
  [
    'SHOES',
    /\b(?:(?:shoes|boots) (?:by|at|beside|near) the door|(?:pairs?|row|rows) of (?:shoes|boots)|(?:shoes|boots) (?:lie|everywhere|all over|on the floor))\b/i,
  ],
  [
    'TOOLS',
    /\b(?:tools (?:lie|lying|are|cover|everywhere|all over|on the|strewn|scattered)|(?:scattered|strewn) tools|hammers? and nails?|(?:full of|covered (?:in|with)) tools)\b/i,
  ],
  [
    'BOOKS',
    /\b(?:(?:piles?|stacks?|towers?|heaps?|mountains?) of (?:old )?books|books (?:lie|are piled|piled|stacked|everywhere|all over|on the floor|in piles)|full of books)\b/i,
  ],
  [
    'CHILD',
    /\b(?:toys (?:lie|lying|are|cover|everywhere|all over|on the floor|strewn|scattered)|(?:scattered|strewn) toys|full of toys|child(?:ren)?['’]s (?:room|drawings?)|nursery|playroom)\b/i,
  ],
  [
    'PARTY',
    /\b(?:birthday|balloons?|confetti|streamers|(?:after|during|before) (?:the |a )?party|party (?:hats?|decorations?))\b/i,
  ],
  [
    'MOVING',
    /\b(?:(?:packed|moving|cardboard|packing|unopened|unpacked|open) boxes|boxes (?:everywhere|all over|are packed|are stacked|stacked|in every corner|to the ceiling)|(?:half|not yet) (?:packed|unpacked)|moving (?:day|house|out|in)\b)/i,
    0.55,
  ],
  [
    'NEGLECT',
    /\b(?:dust ?sheets?|(?:white )?sheets (?:over|cover|on) the furniture|furniture (?:is )?(?:covered|under sheets)|abandoned|deserted|neglected|uninhabited|empty bottles|nobody has (?:lived|been) here|not been lived in)\b/i,
  ],
];

/** What lies about in a place of which a script only says that it is a mess. */
export const MESS_OF: Readonly<Record<string, readonly string[]>> = {
  KITCHEN: ['DISHES', 'PAPERS'],
  LIVING_ROOM: ['BOOKS', 'LAUNDRY', 'DISHES'],
  BEDROOM: ['LAUNDRY', 'SHOES', 'BOOKS'],
  CLASSROOM: ['PAPERS', 'BOOKS'],
  SHOP: ['MOVING', 'PAPERS'],
  ATTIC: ['MOVING', 'NEGLECT'],
  WORKSHOP: ['TOOLS', 'CABLES'],
  '': ['PAPERS', 'BOOKS'],
};

/** In which order a place is. */
export const ORDER_WORDS: readonly (readonly [order: number, words: RegExp, mess: boolean])[] = [
  [
    0,
    /\b(?:after (?:the|an|their) (?:argument|fight|quarrel|row|struggle|burglary)|ransacked|wrecked|overturned|knocked over|turned upside down|in ruins|chaos|chaotic|devastated)\b/i,
    true,
  ],
  [
    0.2,
    /\b(?:mess|messy|untidy|cluttered|littered|filthy|slovenly|disorder(?:ly)?|dishevelled|pigsty)\b/i,
    true,
  ],
  [0.95, /\b(?:tidy|neat|neatly|spotless|immaculate|in perfect order|orderly|clean and bright)\b/i, false],
];

/** How much there is. */
export const AMOUNT_WORDS: readonly (readonly [amount: number, words: RegExp])[] = [
  [
    1.6,
    /\b(?:everywhere|full of|all over|covered (?:in|with)|mountains? of|towers? of|heaps of|crammed|to the ceiling|in every corner)\b/i,
  ],
  [0.6, /\b(?:a few|some|a couple of|one or two|a little)\b/i],
];

export interface LivedSaid {
  theme: string;
  order: number;
  density: number;
}

/**
 * The layers a text asks for. `place`: the variant of the room, for a text that only says it is a mess. What is said
 * to be tidy gets none of itself: a tidy room is how a set is built.
 */
export function livedFromWords(text: string, place = ''): LivedSaid[] {
  const plain = text.replace(
    /\b(?:no|not|without|never)(?: longer| more)?(?: an?| any| the)? (?:mess(?:y)?|untidy|cluttered|chaos|toys|boxes|papers|cables|dishes|books)\b/gi,
    ' ',
  );
  const mood = ORDER_WORDS.find(([, w]) => w.test(plain));
  const named = LIVED_WORDS.filter(([, w]) => w.test(plain));
  // how much is said of a thing in its own sentence
  const amountOf = (w: RegExp): number => {
    const said = plain.split(/[.!?;\n]+/).find((s) => w.test(s)) ?? plain;
    return AMOUNT_WORDS.find(([, a]) => a.test(said))?.[0] ?? 1;
  };
  const out = named.map(([theme, w, usual]) => ({
    theme,
    order: mood?.[0] ?? usual ?? 0.4,
    density: amountOf(w),
  }));
  if (mood?.[2] && !out.length)
    for (const [i, theme] of (MESS_OF[place] ?? MESS_OF['']).entries())
      out.push({ theme, order: mood[0], density: i ? 0.5 : 1 });
  return out;
}
