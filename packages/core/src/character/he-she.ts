/*
 * Whether words that say who somebody is mean a woman or a girl, or a man or a boy.
 */

const SHE =
  'woman|girl|mother|mum|mom|mommy|mama|grandmother|grandma|granny|aunt|auntie|sister|daughter|niece|wife|widow|lady|' +
  'madam|queen|princess|witch|nun|waitress|actress|mrs|ms|miss';
const HE =
  'man|boy|father|dad|daddy|papa|grandfather|grandpa|grandad|granddad|uncle|brother|son|nephew|husband|widower|' +
  'gentleman|king|prince|lord|wizard|monk|waiter|fisherman|mr|sir';
/** The first such word that owns nothing: 'a girl in her father's coat', 'the king's daughter'. */
const EITHER = new RegExp(`\\b(?:(${SHE})|(?:${HE}))\\b(?!['’]s\\b)`, 'i');

/** First names that mostly women, and mostly men, bear. */
const HER_NAMES = new Set(
  (
    'ada agnes alice alma amara amelia amy anna anne astrid aya beatrice bella carla carmen cara charlotte chloe clara ' +
    'daisy diana dora edda edith elena elif elisa ella ellen elsa emily emma erika esther eva eve fatima fiona flora ' +
    'frida gerda grace greta hanna hannah hazel heidi helen helena hilda ida ines ingrid irene iris isabel jane jenny ' +
    'jill joan johanna josephine judith julia kara kate katrin kira lara laura lea lena leila lily lina linda lisa ' +
    'lola lotte louise lucia lucy luisa maja mara margaret maria marie marta martha mary maya mei mia mila mina mira ' +
    'molly nadia nina nora oda olga olivia pearl petra rita rosa rose ruby ruth sara sarah selma sofia sophie stella ' +
    'susan tara tess tilda tina tove ursula vera victoria violet wanda yara yuki zara zoe zuri'
  ).split(' '),
);
const HIS_NAMES = new Set(
  (
    'abel adam ahmed albert alfred ali andre anton arthur axel ben bert boris bruno carl carlos charles charlie dan ' +
    'daniel david diego edgar emil eric ernst felix finn frank fred fritz georg george gustav hans harry hassan hector ' +
    'hein henrik henry hugo ibrahim igor ivan jack jacob jakob jamal james jan jean jim joe johann john jonas jorge ' +
    'joseph juan karl kenji klaus kurt lars leo leon liam louis lukas luke magnus marco mark martin max michael miguel ' +
    'mike miles moritz niels noah olaf oliver omar oscar oskar otto pablo paul pedro peter philip pierre rafael ralf ' +
    'ravi richard robert ruben rudi sam samuel sebastian sergei simon stefan sven ted theo thomas tim tobias tom tomas ' +
    'tony victor viktor walter werner will william yusuf'
  ).split(' '),
);

/** What the words call somebody; null when they do not tell. */
export function sexOf(words: string): 'he' | 'she' | null {
  const m = EITHER.exec(words);
  return m && (m[1] ? 'she' : 'he');
}

/** What somebody with this name most likely is: 'GRANDPA JOE', 'NORA'. */
export function sexOfName(name: string): 'he' | 'she' | null {
  const parts = name.toLowerCase().split(/[^\p{L}]+/u);
  return (
    sexOf(name) ??
    (parts.some((w) => HER_NAMES.has(w)) ? 'she' : parts.some((w) => HIS_NAMES.has(w)) ? 'he' : null)
  );
}
