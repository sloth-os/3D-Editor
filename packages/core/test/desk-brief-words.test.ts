import { describe, expect, it } from 'vitest';
import { isHumanoid } from '../src/desk/rideo/rules';
import { castKinds, planBrief } from '../src/desk/brief/plan';
import {
  animalOf,
  forearmGesturers,
  heldOnTheirFeet,
  bracedOn,
  threeQuarterTurns,
  headOnlyLooks,
  framingFromWords,
  handsDown,
  interiorFromWords,
  pointRaised,
  profileAsked,
  nearHeadWhole,
  nearHeadCut,
  faceProfileAsked,
  forearmPinned,
  offerKeptClear,
  shotFraming,
  cameraTilt,
  askedWhole,
  claspHolder,
  claspedFromFrameOne,
  contactHeld,
  cheekLaid,
  placedInFrame,
  pulledBackFor,
  cameraMatchOf,
  chestUp,
  headKeptDown,
  headLowered,
  leanedIn,
  frameShareOf,
  thingSharesOf,
  frameSharesOf,
  figureShare,
  halfCrouched,
  leanedInBy,
  MOVE_SHALLOW_AMOUNT,
  MOVE_VERY_SHALLOW_AMOUNT,
  moveAmount,
  opensToCamera,
  sizesAtMost,
  strideCheckers,
  fearFrozen,
  kneelers,
  opensStanding,
  headTurners,
  shoulderLookers,
  lensRefused,
  frameExits,
  armRiseOf,
  lengthSaid,
  railBelowFeet,
  belowLinesOf,
  sameDepthAsked,
  sameSizeAsked,
  LEANED_IN_DEG,
  TILT_HIGH_ANGLE_DEG,
  TILT_PLAIN_DEG,
  TILT_SLIGHT_DEG,
  TILT_STEEP_DEG,
  steadyWalkAsked,
  pairGap,
  eyelinesOf,
  opensOnLastOf,
  tightWide,
  lowCameraAsked,
  keptOutListed,
  keptOutNames,
  eyelineSideOf,
} from '../src/desk/brief/words';
import type { SceneBrief } from '../src/desk/brief';

/*
 * What a brief's words say (desk/brief words.ts) where the brief leaves it to them: a cast member
 * without a kind hint (rideo sends none: its descriptions open with an identity line, "Name: age
 * gender, build; marks; wearing …") is the animal its own words name only when they name it before
 * any person and not as something the member has, does or wears; an identity line that gives a
 * gender is a person's unless an item before its first ";" names an animal as what the member is
 * ("golden retriever", "sturdy pony build", "hulking bear build"; not "bull neck" or "strong as an
 * ox"), whatever animal words follow in its marks, and its age and gender make the person a child,
 * an elder, a woman or a man; a set without `interior` is one only when a room is named, not
 * an outdoor place that "inside", "flat", "bar", "cafe", "factory" or "museum" qualifies, and an
 * outdoor word naming a building ("the lake house") is not the place.
 */

function kindOf(name: string, description: string, hint: string | null = null) {
  const brief = {
    id: 'scene',
    name: 'Scene',
    fps: 24,
    width: 640,
    height: 360,
    set: { description: '', interior: false, timeOfDay: null },
    cast: [{ id: 'c', name, description, kind: hint, heightM: null }],
    elements: [],
    shots: [],
  } as SceneBrief;
  const { kinds, warnings } = castKinds(brief);
  return { ...kinds.get('c')!, warnings };
}

describe('a cast member without a kind hint', () => {
  it.each([
    ['Tom', 'Tom: A farmer with a goat.', 'adult'],
    ['Anna', 'Anna: A girl who loves birds.', 'child'],
    ['Old Joe', 'Old Joe: An old fisherman feeding the ducks.', 'adult'],
    ['Rita', 'Rita: A zookeeper who looks after the lions.', 'adult'],
    ['Kit', 'Kit: A girl in a rabbit costume.', 'child'],
    ['Mira', 'Mira: 8 girl, slim; a small bird tattoo on her wrist; wearing a yellow raincoat.', 'child'],
    ['Tom', 'Tom: 45 man, stocky; wearing a fox-fur hat.', 'man'],
    ['Ana', 'Ana: 30 woman; wearing rabbit ears for the party.', 'woman'],
    ['Sam', 'Sam: 40 man; a horse tattoo on his arm.', 'man'],
    ['Jo', 'Jo: A girl in a horse costume.', 'child'],
    ['Ned', 'A horse trainer from the valley.', 'adult'],
    ['Mr Fox', 'A fox in a waistcoat who talks and wears glasses.', 'adult'],
  ])('%s (%s) is a person', (name, description, kind) => {
    const k = kindOf(name, description);
    expect(isHumanoid(k.kind), `${name}: ${k.kind} (${k.reason})`).toBe(true);
    expect(k.kind).toBe(kind);
    expect(k.warnings).toEqual([]);
  });

  it.each([
    ['Daisy', 'A white duck.', 'cat', 'duck'],
    ['Daisy', "Daisy, the farmer's duck.", 'cat', 'duck'],
    ['Leo', 'Two old lions.', 'bear', 'lion'],
    [
      'Quackers',
      'Quackers: 2 female, small; white feathers, orange bill. A curious white duck.',
      'cat',
      'duck',
    ],
    ['Rusty', 'A red fox who steals hens.', 'dog', 'fox'],
  ])('%s (%s) is an animal the desk stands in for', (name, description, kind, word) => {
    const k = kindOf(name, description);
    expect(k.kind).toBe(kind);
    // one animal, named as one: "Leo is a lion", not "a lions"
    expect(k.warnings).toEqual([
      `${name} is a ${word}: the desk has no ${word} figure, so a ${kind} of its size stands in`,
    ]);
  });

  it.each([
    ['Pip', 'A golden retriever puppy.', 'dog'],
    ['Pip', 'Pip: 3 male, small; golden fur. A golden retriever puppy who chases everything.', 'dog'],
    ['Star', 'Star: a brown horse with a white blaze.', 'horse'],
  ])('%s (%s) is the animal it names', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, warnings: [] });
  });

  it('reads the name when the words say nothing of what the member is', () => {
    expect(animalOf('Duck', 'Lives by the pond.')).toMatchObject({ kind: 'cat', word: 'duck' });
    expect(animalOf('Wolf', 'Wolf: 40 man, tall.')).toBeNull();
    // rideo's identity line with a gender is a person's: the name does not make it a wolf
    expect(animalOf('Wolf', 'Wolf: 40 male, tall.')).toBeNull();
  });

  // rideo's identity lines (compactIdentity: "Name: <age> <gender>, <build>; <marks>; wearing …"):
  // an animal word among the marks is a feature of a person
  it.each([
    ['Tom', 'Tom: 45 male, stocky; bull neck, broken nose.', 'man'],
    ['Dee', 'Dee: 25 female; doe eyes.', 'woman'],
    ['Sol', "Sol: 70 male; crow's feet around his eyes.", 'elder'],
    ['Roy', 'Roy: 65 male; a parrot on his shoulder.', 'elder'],
    ['Max', 'Max: 30 non-binary; fox-red hair.', 'adult'],
    ['Tom', 'Tom: 45 male, stocky; bull neck, broken nose; wearing a grey suit.', 'man'],
  ])('%s (%s) is a person, its identity line says so', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, reason: 'a person', warnings: [] });
  });

  // its age and gender, by humanKindOf's thresholds (3 and under a toddler, 12 and under a child,
  // 65 and over an elder)
  it.each([
    ['Bo', 'Bo: 6 male, small; wearing shorts.', 'child'],
    ['Pia', 'Pia: 8 female, slight; wearing a school uniform. A pupil.', 'child'],
    ['Tom', 'Tom: 72 male, stooped; wearing a flat cap.', 'elder'],
    ['Ana', 'Ana: 30 female, slim; wearing a red coat.', 'woman'],
    ['Lea', 'Lea: early 30s female, tall; wearing a lab coat.', 'woman'],
    ['Ben', 'Ben: mid-40s male; wearing overalls.', 'man'],
    ['Kit', 'Kit: 3 female; wearing a sun hat.', 'toddler'],
    ['Pia', 'Pia: 8 years old female, slight; wearing a school uniform.', 'child'],
  ])('%s (%s) is staged by the age and gender of its identity line', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, warnings: [] });
    // as when the brief's kind says "person"
    expect(kindOf(name, description, 'person')).toMatchObject({ kind, warnings: [] });
  });

  // the identity line runs to its first real sentence end: a period after a title, inside a number
  // or after an abbreviation does not end it, so what follows is not read as rideo's summary; a gender
  // word in its first item is a person's whatever the age says, and a worded age is read as an age
  it.each([
    ['Dr. Okafor', 'Dr. Okafor: 52 female; doe eyes.', 'woman'],
    ['Mr. Lee', 'Mr. Lee: 70 male, stooped; bull neck. A retired boxer.', 'elder'],
    ['Tom', 'Tom: 45 male, 1.85 m tall; bull neck, broken nose.', 'man'],
    ['Ann', 'Ann: 30 female, approx. 160 cm; doe eyes.', 'woman'],
    ['Okafor', 'Okafor: 52 female; doe eyes.', 'woman'],
    ['Dr. Okafor', 'Dr. Okafor: 52 female, tall; owl eyes; wearing a white coat. A surgeon.', 'woman'],
    ['Mrs. Hay', 'Mrs. Hay: 40 female; e.g. a fox-red scarf, a crow tattoo. A vet.', 'woman'],
    ['Dee2', 'Dee2: early twenties female; doe eyes.', 'woman'],
    ['Ivy', 'Ivy: 30-ish female; cat-eye glasses.', 'woman'],
    ['Jo', 'Jo: tall, thin; crow’s feet.', 'adult'],
    ['Gwen', 'Gwen: 70 female. A crow-like old woman.', 'elder'],
  ])('%s (%s) is a person: its identity line ends where its sentence does', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, reason: 'a person', warnings: [] });
  });

  // worded ages by humanKindOf's thresholds (late sixties: 68, an elder)
  it.each([
    ['Gus', 'Gus: late sixties male; walrus moustache.', 'elder'],
    ['Ida', 'Ida: seventy-two female; bird-like hands.', 'elder'],
    ['Lea', 'Lea: thirty-something female; doe eyes.', 'woman'],
    ['Bo', 'Bo: six male, small; wearing shorts.', 'child'],
    ['Kit', 'Kit: eighteen months female; wearing a bonnet.', 'toddler'],
    ['Al', 'Al: late 60s male; bull neck.', 'elder'],
  ])('%s (%s) is staged by its worded age', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, warnings: [] });
  });

  it('still reads the animal its summary names after a period inside the identity line or the summary', () => {
    expect(kindOf('Bella', 'Bella: 4 female, 1.6 m; chestnut coat. Dr. Hay’s gentle mare.')).toMatchObject({
      kind: 'horse',
      warnings: [],
    });
    expect(kindOf('Quackers', 'Quackers: 2 female, approx. 30 cm; white feathers. A duck.').kind).toBe('cat');
  });

  // an animal the identity line names before its marks (as its age, ethnicity or build: rideo's pets
  // and mounts) is what the member is, whatever gender word follows the age
  it.each([
    ['Pip2', 'Pip2: puppy male, small; golden fur. Loves to chase balls.', 'small_dog'],
    ['Pip3', 'Pip3: puppy male, small; golden fur.', 'small_dog'],
    ['Rex', 'Rex: young male, golden retriever; floppy ears.', 'dog'],
    ['Kit2', 'Kit2: kitten female; white paws.', 'cat'],
    ['Pip', 'Pip: 3 male, golden retriever, small; golden fur; wearing a red collar.', 'dog'],
    ['Bella2', 'Bella2: adult female, chestnut mare; white blaze.', 'horse'],
    ['Clover', 'Clover: 7 female, Shetland pony, small; white mane.', 'pony'],
  ])('%s (%s) is the animal its identity line names', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, warnings: [] });
  });

  // ... but not one it names as a feature or a figure of speech, nor one among its marks
  it.each([
    ['Tom', 'Tom: 45 male, bull-necked; broken nose.', 'man'],
    ['Dee', 'Dee: 25 female, doe-eyed; freckles.', 'woman'],
    ['Bob', 'Bob: 60 male, owl-eyed, stocky; grey beard.', 'man'],
    ['Sam', 'Sam: 40 male, bear of a man; beard.', 'man'],
    ['Leo', 'Leo: 8 boy, slim; lion tattoo.', 'child'],
    ['Ned', 'A bull-necked farmer.', 'adult'],
  ])('%s (%s) is a person: its animal word is a feature', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, reason: 'a person', warnings: [] });
  });

  // an animal word in an item before the ";" is a feature of a person, whichever item it is in: before
  // a body part or a look ("bull neck", "pony tail") or likened ("strong as an ox", "as strong as a
  // big old bull", "built like a bear")
  it.each([
    ['Tom', 'Tom: 45 male, stocky, bull neck; broken nose.', 'man'],
    ['Dee', 'Dee: 25 female, Latina, petite, doe eyes. A shy librarian.', 'woman'],
    ['Ken', 'Ken: 40 male, Asian, horse face; scar.', 'man'],
    ['Tim', 'Tim: 30 male, slim, chicken legs; freckles.', 'man'],
    ['Ned', 'Ned: 50 male, bull-neck; scar.', 'man'],
    ['Al', 'Al: 40 male, strong as an ox; scar.', 'man'],
    ['Gus', 'Gus: 70 male, as strong as a young bull; scar.', 'elder'],
    ['Kai', 'Kai: 35 male, Pacific Islander, as strong as a big old bull; tattoos.', 'man'],
    // Bo and Mia are guards, persons without these rules too: "like" ends the words read (NOT_ITSELF)
    // and "pony" before "tail" is a modifier (MODIFIED)
    ['Bo', 'Bo: 40 male, White, built like a bear; beard.', 'man'],
    ['Mia', 'Mia: 7 female, slim, pony tail; freckles.', 'child'],
    // a likeness of an animal word ending in -er or -or, whose article blankModifiers blanks
    ['X', 'X: 30 female, White, fierce as a tiger; freckles. A teacher.', 'woman'],
    ['Lea', 'Lea: 28 female, White, lithe as a panther; freckles.', 'woman'],
    ['Ben', 'Ben: 40 male, White, busy as a beaver; freckles.', 'man'],
    ['Ray', 'Ray: 50 male, White, proud as a rooster; moustache.', 'man'],
    ['Oda', 'Oda: 25 female, White, sleek as an otter; freckles.', 'woman'],
    ['Ted', 'Ted: 60 male, White, tenacious as a terrier; scar.', 'man'],
    // an -ed word after a hyphen that says what the member has or is like is no verb that gives a role
    ['Thor', 'Thor: 40 male, White, thick-necked as a bull; beard.', 'man'],
    ['Wes', 'Wes: 35 male, White, wide-eyed as a deer; freckles.', 'man'],
    ['Max', 'Max: 45 male, White, broad-shouldered as an ox; beard.', 'man'],
    ['Ivy', 'Ivy: 30 female, White, quick-witted as a fox; freckles.', 'woman'],
    ['Ezra', 'Ezra: 72 male, White, grey-bearded as an old goat; rheumy eyes.', 'elder'],
    ['Vera', 'Vera: 45 female, White, sharp-featured as a fox; thin lips.', 'woman'],
    ['Mort', 'Mort: 55 male, White, heavy-jowled as a basset hound; sad eyes.', 'man'],
    ['Ellie', 'Ellie: 13 female, White, knock-kneed as a newborn foal; braces.', 'woman'],
    // "bear", "bull", "ox" or "gorilla" before a build word is a person's build when the outfit names
    // a garment only a person wears, next to an animal's gear too (a collar, a harness)
    ['Hank', 'Hank: 50 male, White, bear build; scar on chin; wearing a flannel shirt and jeans.', 'man'],
    ['Moe', 'Moe: 40 male, Black, bull build; wearing a grey hoodie.', 'man'],
    ['Gil', 'Gil: 40 male, White, gorilla build; beard; wearing a leather vest.', 'man'],
    ['Kai', 'Kai: 35 male, Pacific Islander, ox build; tattoos; wearing a rugby jersey.', 'man'],
    [
      'Brennan',
      'Brennan: 58 male, Irish, bear build; grey stubble; wearing a black cassock and a white clerical collar.',
      'man',
    ],
    ['Chad', 'Chad: 21 male, White, bull build; wearing a pink polo shirt with a popped collar.', 'man'],
    [
      'Ty',
      'Ty: 26 male, White, bull build; sunburned neck; wearing a climbing harness over a grey t-shirt.',
      'man',
    ],
    ['Joe', 'Joe: 37 male, White, bear build; full beard; wearing a horseshoe belt buckle and jeans.', 'man'],
  ])('%s (%s) is a person: its animal word is a feature or a likeness', (name, description, kind) => {
    expect(animalOf(name, description)).toBeNull();
    expect(kindOf(name, description)).toMatchObject({ kind, reason: 'a person', warnings: [] });
  });

  // a role is no likeness: an animal word after "as" that follows a verb giving the member a role
  // (worked, used, bred, trained as one) names what the member is
  it.each([
    [
      'Bess',
      'Bess: 9 female, chestnut, worked as a plough horse; white blaze. Retired to the meadow.',
      'horse',
    ],
    ['Jenny', 'Jenny: 12 female, grey, used as a pack mule; long ears.', 'donkey'],
    ['Buddy', 'Buddy: 7 male, golden, works as a therapy dog; grey muzzle.', 'dog'],
    ['Nell2', 'Nell2: 6 female, black and white, bred as a working dog; one blue eye.', 'dog'],
    [
      'Moss5',
      'Moss5: 4 male, black and white, trained as a sheepdog; one blue eye. Never lets a lamb stray.',
      'dog',
    ],
    // any past participle gives a role, not only those of work and training
    [
      'Thunder',
      'Thunder: 12 male, bay, retired as a race horse; white blaze. Grazes in the paddock.',
      'horse',
    ],
    [
      'Ranger',
      'Ranger: 9 male, sable, registered as a service dog; calm eyes. Guides his blind owner.',
      'dog',
    ],
    [
      'Goldie',
      'Goldie: 3 female, golden, registered as a retriever; feathered tail. Fetches the ducks.',
      'dog',
    ],
    ['Hobbes', 'Hobbes: 8 male, ginger, adopted as a kitten; torn ear.', 'cat'],
    ['Juniper', 'Juniper: 3 female, chestnut, bought as a foal; white sock.', 'horse'],
    ['Duchess', 'Duchess: 14 female, bay, proven as a brood mare, deep-bodied; white sock.', 'horse'],
    ['Bubbles', 'Bubbles: 3 female, grey, spoilt as a kitten, fluffy; blue eyes.', 'cat'],
    ['Scout2', 'Scout2: 4 female, liver and white, doubles as a gun dog, athletic; freckled muzzle.', 'dog'],
    ['Bonzo', 'Bonzo: 3 male, black, lives as a farm dog, scruffy; one white paw.', 'dog'],
    // ... and so does one after a hyphen ("hand-reared", "bottle-fed", "farm-born")
    [
      'Star',
      'Star: 6 female, grey, hand-reared as a foal; white star. Nuzzles everyone for treats.',
      'horse',
    ],
    ['Larry', 'Larry: 1 male, white, bottle-fed as a lamb; black face. Follows Mary to school.', 'sheep'],
    ['Ruby3', 'Ruby3: 4 female, chestnut, hand-raised as a calf; white face.', 'cow'],
    ['Ozzy', 'Ozzy: 2 male, black, bottle-fed as a piglet; floppy ears.', 'pig'],
    ['Sable', 'Sable: 5 female, bay, home-bred as a foal; white sock.', 'horse'],
    ['Daisy2', 'Daisy2: 3 female, red, farm-born as a calf; white face.', 'cow'],
    // ... and "home", "life", "up", "out", "years" or "family" after such a word
    ['Rosie', 'Rosie: 5 female, golden, brought home as a puppy, medium; feathered ears.', 'small_dog'],
    [
      'Champ',
      'Champ: 10 male, bay, began life as a race horse; narrow white blaze. Now pulls the milk cart.',
      'horse',
    ],
    ['Patch', 'Patch: 2 male, black, grew up as a farm dog; one white paw.', 'dog'],
    ['Rex2', 'Rex2: 9 male, sable, started out as a farm dog; grey muzzle.', 'dog'],
    ['Major', 'Major: 16 male, grey, spent years as a pack horse; dappled rump.', 'horse'],
    ['Tilly', 'Tilly: 3 female, grey, joined the family as a kitten; white bib.', 'cat'],
    ['Biscuit', 'Biscuit: 4 male, cream, given away as a puppy; one floppy ear.', 'small_dog'],
    ['Shamrock', 'Shamrock: 9 male, grey, came over as a foal; dappled rump.', 'horse'],
    // ... and so do the irregular past participles, "began" and "begun" by themselves, and the forms
    // of run, compete, perform and volunteer
    ['Domino', 'Domino: 15 male, black, driven as a carriage horse; feathered feet.', 'horse'],
    ['Flash', 'Flash: 5 male, bay, stolen as a foal; white star.', 'horse'],
    ['Smudge', 'Smudge: 5 female, grey, left as a kitten on the church steps; white socks.', 'cat'],
    ['Dancer', 'Dancer: 11 female, bay, began as a race horse; white sock.', 'horse'],
    ['Scout', 'Scout: 4 male, grey and white, runs as a sled dog; one blue eye.', 'dog'],
    ['Sugar', 'Sugar: 7 female, palomino, competes as a show pony; plaited mane.', 'pony'],
    ['Pegasus', 'Pegasus: 12 male, white, performing as a circus horse; long flowing mane.', 'horse'],
    ['Biscuit2', 'Biscuit2: 7 male, golden, volunteers as a therapy dog; grey muzzle.', 'dog'],
  ])('%s (%s) is the animal its role names', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, warnings: [] });
  });

  // ... but an animal word before another word names what the member is: a species in the build item
  // ("sturdy pony build", "lean collie build", "heavy cow build") or before its type, its sex, its
  // age or a size ("golden retriever type", "tabby tom", "pony yearling", "mare sixteen hands")
  it.each([
    [
      'Clover',
      'Clover: 7 female, chestnut, sturdy pony build; white mane; wearing a red saddle. Loves apples.',
      'pony',
      'pony',
    ],
    ['Moss', 'Moss: 4 male, black and white, lean collie build; one blue eye.', 'dog', 'dog'],
    ['Bruiser', 'Bruiser: 4 male, brindle, muscular terrier build; scarred ear.', 'small dog', 'small_dog'],
    ['Pip', 'Pip: 3 male, golden, retriever build; floppy ears.', 'dog', 'dog'],
    ['Pip11', 'Pip11: 3 male, golden retriever type, medium; floppy ears.', 'dog', 'dog'],
    ['Tibbs', 'Tibbs: 5 male, ginger tabby tom, lean; torn ear.', 'cat', 'cat'],
    ['Hoot3', 'Hoot3: 4 female, barn owl species, small; white face.', 'owl', 'cat'],
    ['Star2', 'Star2: 1 female, pony yearling, leggy; white star.', 'pony', 'pony'],
    ['Jack', 'Jack: 5 male, donkey jack, grey; long ears.', 'donkey', 'donkey'],
    ['Bella4', 'Bella4: 10 female, chestnut mare sixteen hands; white blaze.', 'horse', 'horse'],
    [
      'Bella',
      'Bella: 8 female, chestnut, sleek horse build; white blaze; wearing a leather saddle.',
      'horse',
      'horse',
    ],
    ['Pip16', 'Pip16: 3 male, golden, medium-sized dog build; floppy ears.', 'dog', 'dog'],
    ['Tibbs2', 'Tibbs2: 5 male, ginger, lean cat build; torn ear.', 'cat', 'cat'],
    ['Billy', 'Billy: 3 male, white, scruffy goat build; horns.', 'goat', 'sheep'],
    ['Daisy', 'Daisy: 4 female, brown, heavy cow build; bell around her neck.', 'cow', 'cow'],
    ['Clover3', 'Clover3: 7 female, chestnut, sturdy pony body; white mane.', 'pony', 'pony'],
    ['Pepper', 'Pepper: 6 female, dapple grey, stocky pony shape; braided mane.', 'pony', 'pony'],
    ['Clover6', 'Clover6: 7 female, chestnut, small pony size; white mane.', 'pony', 'pony'],
    ['Moss3', 'Moss3: 4 male, black and white, lean sheepdog body; one blue eye.', 'dog', 'dog'],
  ])(
    '%s (%s) is an animal (%s): an animal word before another word names it',
    (name, description, word, kind) => {
      expect(animalOf(name, description)).toMatchObject({ word, kind });
      expect(kindOf(name, description).kind).toBe(kind);
    },
  );

  // ... and so does "bear", "bull", "ox" or "gorilla" before a build word, after an animal's coat,
  // breed or region, or "N/A"
  it.each([
    [
      'Bruno',
      'Bruno: 6 male, brown, hulking bear build; scar over one eye. Raids the campsite every night.',
      'bear',
      'bear',
    ],
    [
      'Ferdinand',
      'Ferdinand: 5 male, black, massive bull build; ring through his nose. Would rather smell the flowers than fight.',
      'cow',
      'cow',
    ],
    [
      'Babe',
      'Babe: 4 male, blue, giant ox frame; long curved horns. Pulls the logging sledge.',
      'cow',
      'cow',
    ],
    ['Koko', 'Koko: 12 female, black, gorilla build; grey hair on her back.', 'gorilla', 'bear'],
    [
      'Bruno7',
      'Bruno7: 6 male, N/A, hulking bear build; scar over one eye. Steals honey from the campsite.',
      'bear',
      'bear',
    ],
    [
      'Kodiak2',
      'Kodiak2: 8 male, Brown, massive bear build; torn left ear. Fishes for salmon in the river.',
      'bear',
      'bear',
    ],
    [
      'Ferdinand4',
      'Ferdinand4: 5 male, Black Angus, massive bull build; ring through his nose.',
      'cow',
      'cow',
    ],
    ['Kong3', 'Kong3: 20 male, Silverback, massive gorilla build; scarred chest.', 'gorilla', 'bear'],
    ['Oxford', 'Oxford: 10 male, Bovine, giant ox frame; long horns.', 'cow', 'cow'],
    ['Duke', 'Duke: 6 male, Hereford, massive bull build; ring through his nose.', 'cow', 'cow'],
    ['Babe', 'Babe: 4 male, Blue, giant ox frame; long curved horns.', 'cow', 'cow'],
    ['Bubba2', 'Bubba2: 4 male, Angus, stocky bull frame; short horns.', 'cow', 'cow'],
    ['Hercules2', 'Hercules2: 6 male, Highland, powerful ox build; shaggy coat.', 'cow', 'cow'],
    ['Kodiak2b', 'Kodiak2b: 15 male, Alaskan, enormous bear frame; grey muzzle.', 'bear', 'bear'],
    ['Ursa', 'Ursa: 9 female, Ursine, hulking bear build; grey muzzle.', 'bear', 'bear'],
    ['Ebon', 'Ebon: 9 male, American Black, hulking bear build; torn ear.', 'bear', 'bear'],
    ['Bram', 'Bram: 9 male, Dark brown, hulking bear build; torn ear.', 'bear', 'bear'],
    ['Jet', 'Jet: 9 male, Jet black, massive bull build; ring through his nose.', 'cow', 'cow'],
    ['Cinna', 'Cinna: 9 female, Cinnamon, hulking bear build; torn ear.', 'bear', 'bear'],
    ['Charlie', 'Charlie: 9 male, Charolais, massive bull build; ring through his nose.', 'cow', 'cow'],
  ])(
    '%s (%s) is an animal (%s): its build word after a coat, a breed or a region names it',
    (name, description, word, kind) => {
      expect(animalOf(name, description)).toMatchObject({ word, kind });
      expect(kindOf(name, description).kind).toBe(kind);
    },
  );

  // ... and after an ethnicity written for people too, whatever the marks: "White" and "Black" are
  // coats, "Indian" or "African" where a bull or a gorilla comes from, and hair, eyes, a nose, freckles,
  // piercings, tattoos, a belt or a necklace an animal's as well as a person's (so "Rob: 35 male, White,
  // bear build; beard" is a bear); only a garment in the outfit makes the build a person's (above), not
  // an animal's gear or adornments ("wearing a faded circus collar", "a marigold necklace and bells")
  it.each([
    [
      'Diablo',
      'Diablo: 6 male, Black, muscular bull build; long curved horns. Charges anything red.',
      'cow',
      'cow',
    ],
    [
      'Nanuk',
      'Nanuk: 9 male, White, massive polar bear build; black nose. Hunts seals on the ice.',
      'bear',
      'bear',
    ],
    [
      'Koko2',
      'Koko2: 30 female, Black, stocky gorilla build; gentle eyes. Signs to her keeper.',
      'gorilla',
      'bear',
    ],
    [
      'Domino',
      'Domino: 5 male, Black and White, heavy bull build; ear tag. Grazes by the fence.',
      'cow',
      'cow',
    ],
    [
      'Brahma',
      'Brahma: 8 male, Indian, massive bull build; hump and dewlap. Wanders the village lanes.',
      'cow',
      'cow',
    ],
    [
      'Kumbuka',
      'Kumbuka: 25 male, African, huge gorilla build; silver back. Guards his family in the enclosure.',
      'gorilla',
      'bear',
    ],
    ['Ferdinand2', 'Ferdinand2: 5 male, Black, massive bull build; piercing dark eyes.', 'cow', 'cow'],
    ['Diablo2', 'Diablo2: 6 male, Black, muscular bull build; curly hair between his horns.', 'cow', 'cow'],
    [
      'Brahma2',
      'Brahma2: 8 male, Indian, massive bull build; painted horns; wearing a marigold necklace and brass bells.',
      'cow',
      'cow',
    ],
    [
      'Domino2',
      'Domino2: 5 male, Black, heavy bull build; broad white belt around his middle.',
      'cow',
      'cow',
    ],
    ['Charlie2', 'Charlie2: 6 male, White, massive bull build; freckled pink nose.', 'cow', 'cow'],
    ['Samson', 'Samson: 9 male, Black, massive bull frame; short horns, pierced nose.', 'cow', 'cow'],
    ['Monty', 'Monty: 12 male, Black and White, heavy ox build; tattoo in his left ear.', 'cow', 'cow'],
    ['Chianina', 'Chianina: 9 male, Italian, giant ox build; short hair, black nose.', 'cow', 'cow'],
    ['Baloo', 'Baloo: 20 male, Indian, shaggy sloth bear build; long hair on his chest.', 'bear', 'bear'],
    [
      'Ursula',
      'Ursula: 22 female, Black, old bear build; balding patches on her flanks; wearing a faded circus collar.',
      'bear',
      'bear',
    ],
    ['Kong', 'Kong: 18 male, Black, massive gorilla frame; thinning hair on his crown.', 'gorilla', 'bear'],
    ['Rob', 'Rob: 35 male, White, bear build; beard.', 'bear', 'bear'],
  ])(
    '%s (%s) is an animal (%s): its build word names it after an ethnicity too, whatever its marks',
    (name, description, word, kind) => {
      expect(animalOf(name, description)).toMatchObject({ word, kind });
      expect(kindOf(name, description).kind).toBe(kind);
    },
  );

  it.each([
    'Tornado: 7 male, black, massive bull build; ring through his nose. Has never been ridden for eight seconds.',
    'Tornado: 7 male, Brahman, massive bull build; ring through his nose.',
    'Tornado: 7 male, Black, massive bull build; ring through his nose.',
  ])('keeps a bull whose build names it the mount the shot says it is: %s', (tornado) => {
    const brief = {
      id: 'scene',
      name: 'Scene',
      fps: 24,
      width: 640,
      height: 360,
      set: { description: 'A dusty rodeo arena.', interior: false, timeOfDay: null },
      cast: [
        {
          id: 'colt',
          name: 'Colt',
          description: 'Colt: 25 male, White, lanky; stubble; wearing a denim jacket. A young rodeo rider.',
          kind: null,
          heightM: null,
        },
        { id: 'tornado', name: 'Tornado', description: tornado, kind: null, heightM: null },
      ],
      elements: [],
      shots: [
        {
          id: 's1',
          index: 0,
          durationSec: 3,
          description: 'Wide: the arena.',
          action: 'Colt rides Tornado out of the chute.',
          castIds: ['colt', 'tornado'],
          elementIds: [],
          framing: 'wide',
          movement: 'static',
          move: null,
          lensMm: null,
          continuity: 'cut',
          layout: [],
        },
      ],
    } as SceneBrief;
    const { kinds } = castKinds(brief);
    expect(kinds.get('tornado')).toEqual({ kind: 'cow', reason: 'a cow another character rides' });
    expect(kinds.get('colt')).toEqual({ kind: 'man', reason: 'a person' });
  });

  // ... and one before another animal word is that one's: the later is the animal ("a cattle dog" is a
  // dog, not a cow), unless it is the young, the sex or a breed word ("Shetland pony mare", "bear
  // cub"); "and", "or" and the words that say what it has or is with do not change it
  it.each([
    ['Blue', 'Blue: 3 male, Australian cattle dog; merle coat.', 'dog'],
    ['Scout', 'Scout: 2 female, bird dog, lean; liver spots.', 'dog'],
    ['Spike', 'Spike: 4 male, bull terrier, stocky; scarred ear.', 'small_dog'],
    ['Cub', 'Cub: 2 male, bear cub, small; brown fur.', 'bear'],
    ['Mutt', 'Mutt: 4 male, terrier mix, scruffy; one ear up.', 'small_dog'],
    ['Lab', 'Lab: 6 female, Labrador cross; grey muzzle.', 'dog'],
    ['Mix', 'Mix: 6 female, Labrador and poodle mix; curly coat.', 'dog'],
    ['Clover2', 'Clover2: 9 female, Shetland pony mare; white mane.', 'pony'],
    ['Pip4', 'Pip4: 3 male, golden retriever with a white chest; floppy ears.', 'dog'],
    ['Bella3', 'Bella3: adult female, chestnut mare (Arabian); white blaze.', 'horse'],
  ])('%s (%s) is the animal its identity line names', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, warnings: [] });
  });

  // ... but a breed of dog before it names the dog, as in a sentence: a cross of a retriever, a husky
  // or a Labrador with a poodle is no small dog ("puppy" before "dog" is still its young, a feature
  // in "puppy-dog eyes")
  it('reads a cross of two breeds of dog as its first breed', () => {
    for (const [name, description] of [
      ['Barney', 'Barney: 4 male, golden retriever-poodle mix, fluffy; apricot coat.'],
      ['Juno', 'Juno: 3 female, husky-poodle mix, fluffy; one blue eye.'],
      ['Biscuit3', 'Biscuit3: 2 male, Labrador poodle mix, curly; cream coat.'],
      ['Rover', 'Rover: 5 male, Labrador-poodle cross, curly; cream coat.'],
    ])
      expect(kindOf(name, description), name).toMatchObject({ kind: 'dog', warnings: [] });
    expect(animalOf('Joel', 'Joel: 27 male, White, lanky, puppy-dog eyes; mop of curls.')).toBeNull();
  });

  // a summary that names a person does not undo it: dogs are "good boys", and a companion who follows
  // the boy is not the boy
  it.each([
    ['Max', 'Max: 5 male, Labrador. A good boy.', 'dog'],
    [
      'Pip5',
      'Pip5: 3 male, golden retriever, small. A loyal companion who follows the boy everywhere.',
      'dog',
    ],
  ])('%s (%s) stays the animal its identity line names', (name, description, kind) => {
    expect(kindOf(name, description)).toMatchObject({ kind, warnings: [] });
  });
});

describe("a shot's sentences", () => {
  // Mira and Pip (rideo sends no kind hints) and a kite: who holds it is read sentence by sentence
  function kiteShot(description: string, action: string) {
    const brief = {
      id: 'scene',
      name: 'Scene',
      fps: 24,
      width: 640,
      height: 360,
      set: { description: 'A meadow.', interior: false, timeOfDay: null },
      cast: [
        {
          id: 'mira',
          name: 'Mira',
          description: 'A girl of 8 in a yellow raincoat.',
          kind: null,
          heightM: null,
        },
        { id: 'pip', name: 'Pip', description: 'A golden retriever puppy.', kind: null, heightM: null },
      ],
      elements: [{ id: 'kite', name: 'Red kite', description: 'A red diamond kite.', kind: 'prop' }],
      shots: [
        {
          id: 's1',
          index: 0,
          durationSec: 2,
          description,
          action,
          castIds: ['mira', 'pip'],
          elementIds: ['kite'],
          framing: 'wide',
          movement: 'static',
          move: null,
          lensMm: null,
          continuity: 'cut',
          layout: [],
        },
      ],
    } as SceneBrief;
    const plan = planBrief(brief);
    return { holder: plan.holders.get('kite') ?? null, pip: plan.cast.get('pip')!.kind };
  }

  it('give a prop to the subject of the sentence that says so, not to one named in the sentence before', () => {
    // "in." ends the description: "She" names nobody, so nobody holds the kite and Pip stays a dog
    expect(kiteShot('Wide: Pip bounds in.', 'She grabs the kite and runs.')).toEqual({
      holder: null,
      pip: 'dog',
    });
    expect(kiteShot('Wide: Pip bounds in', 'Mira grabs the kite and runs.')).toEqual({
      holder: 'mira',
      pip: 'dog',
    });
    // a dog that holds a prop in its own sentence is a person
    expect(kiteShot('Wide: Pip bounds in and grabs the kite.', '')).toEqual({ holder: 'pip', pip: 'adult' });
  });
});

describe("a shot's framing words", () => {
  it('name the framing named first in the first sentence, not one the shot is said not to be', () => {
    expect(framingFromWords('Wide establishing frame from downstream, 24 mm.')).toBe('wide');
    expect(framingFromWords('Establishing aerial of the valley.')).toBe('extreme_wide');
    expect(framingFromWords('Medium full at panda eye height from the fern bank.')).toBe('full');
    expect(framingFromWords('Full-figure medium from the fern-bank side, 32 mm.')).toBe('full');
    expect(framingFromWords('Medium close-up on Rosie.')).toBe('medium_close');
    expect(
      framingFromWords('Locked-off 35 mm medium of Sammy frozen at the crown, the wide river behind.'),
    ).toBe('medium');
    expect(framingFromWords('Not a wide: a medium of the two at the sign.')).toBe('medium');
    expect(framingFromWords('Sammy reaches the sign. Wide.')).toBeNull();
    expect(framingFromWords('', 'A full shot of the pair.')).toBe('full');
  });

  it('frame a shot by its own camera before its words, and a medium they ask the whole figure of full', () => {
    // the host's camera choice wins over its words
    expect(shotFraming('wide', 'Locked-off medium of the freeze at the crown.')).toBe('wide');
    expect(shotFraming(null, 'Locked-off medium of the freeze at the crown.')).toBe('medium');
    expect(shotFraming(null, 'Sammy and Rosie at the sign.')).toBe('medium');
    expect(shotFraming('medium', 'Medium full at panda eye height from the fern bank.')).toBe('full');
    expect(shotFraming(null, 'Full-figure medium from the fern-bank side.')).toBe('full');
    expect(shotFraming('medium_close', 'Medium full of the pair.')).toBe('medium_close');
    expect(
      shotFraming(
        'medium',
        'Medium at eye height, framed from the sunlit dirt below her boots to above her head.',
      ),
    ).toBe('full');
    expect(
      shotFraming('medium', 'Two-shot, camera low enough that both pairs of boots are inside frame.'),
    ).toBe('full');
    expect(shotFraming('medium', 'Medium on Rosie, her paws low at her sides.')).toBe('medium');
    // round 18: "framed from boots to a head's width above the heads"
    expect(
      shotFraming(
        'medium',
        "Medium two-shot from the fern-bank side, framed from boots to a head's width above the heads.",
      ),
    ).toBe('full');
    expect(shotFraming('medium', 'Medium of the pair from their feet up to their shoulders.')).toBe('full');
    // round 22: words between "from" and the boots, and between the boots and "to"; a footfall to be seen
    expect(
      shotFraming(
        'medium',
        "Medium two-shot, framed from both pairs of boots on the dirt to a head's width above both heads.",
      ),
    ).toBe('full');
    expect(
      shotFraming('medium', "Medium of Sammy, full figure from flat boots to a head's width above."),
    ).toBe('full');
    expect(
      shotFraming(
        'medium',
        'Medium two-shot.',
        'Both walk left to right with clearly visible footfall on the dirt.',
      ),
    ).toBe('full');
    expect(shotFraming('medium', 'Medium of Rosie turning from the boots, to the trail.')).toBe('medium');
    expect(shotFraming('medium', 'Medium of Sammy walking from the bridge to the bank.')).toBe('medium');
    expect(shotFraming('close_up', 'Close-up on the boots in frame.')).toBe('close_up');
  });
});

describe('a set without `interior`', () => {
  it.each([
    'A flat sandy beach at low tide.',
    'A flat open field under a grey sky.',
    'Deep inside the forest, a mossy clearing.',
    'The cafe terrace on the village square.',
    'A sand bar in the middle of the river.',
    'The factory yard at dusk, rain on the asphalt.',
  ])('%s is outdoors', (words) => {
    expect(interiorFromWords(words)).toBe(false);
  });

  it.each([
    'A small kitchen with a view of the garden.',
    "Mira's flat.",
    'A tiny flat in the city.',
    'A dimly lit bar.',
    'Inside the old barn.',
    'The factory floor, machines humming.',
    'A meadow behind the house.',
  ])('%s', (words) => {
    expect(interiorFromWords(words)).toBe(!/meadow/.test(words));
  });

  // a room is never qualified by an outdoor word after it, and an outdoor word that names a
  // building ("the lake house", "the park's cafe") is not the place
  it.each([
    'The kitchen of the lake house, morning light.',
    'The bedroom of the beach house.',
    'The kitchen of the farm, a fire in the hearth.',
    'The hall of the mountain lodge.',
    "Inside the park's cafe.",
    'The office of the harbour master.',
    'A cosy kitchen, a garden outside the window.',
    'The lobby of the forest hotel.',
    'Inside the lake house.',
  ])('%s is an interior', (words) => {
    expect(interiorFromWords(words)).toBe(true);
  });

  it('reads an outdoor word that names a building as neither indoors nor outdoors', () => {
    expect(interiorFromWords('A lake house at dusk.')).toBeNull();
    expect(interiorFromWords('The lake at dusk.')).toBe(false);
  });

  // boats, ships, sheds, tents, caravans and other shelters are buildings: "inside the river boat" is
  // inside the boat, not deep inside the river
  it.each([
    'Inside the river boat.',
    'Inside the garden shed.',
    'Inside the mountain tent.',
    'Inside the beach caravan.',
    'Inside the harbour ship, below deck.',
    'Inside the lake yacht.',
    'Inside the sea ferry.',
  ])('%s is an interior', (words) => {
    expect(interiorFromWords(words)).toBe(true);
  });

  // ... but an ocean liner or a sea trawler is no building the sea names: the ocean or the sea is
  // still the place
  it.each([
    'On the deck of the river boat.',
    'The river by the boat shed.',
    'A tent pitched in the meadow.',
    'Passengers crowd the rail of the ocean liner while the band plays in the lounge.',
    'The sea trawler heads out at dawn; the skipper climbs from the galley kitchen to the rail.',
  ])('%s is outdoors', (words) => {
    expect(interiorFromWords(words)).toBe(false);
  });

  // a deck is a boat's or a house's (outdoors), not a deck of (old playing, his) cards, a tape, DJ
  // or skateboard deck or a deck chair; the deck of a ship where cards are dealt is still the ship's,
  // and so is the deck of a ship, a riverboat, a yacht, a river boat, a schooner, a galleon or a
  // treehouse before "cards"
  it.each([
    ['A deck of cards lies on the kitchen table.', true],
    ['A deck of old playing cards lies on the kitchen table.', true],
    ['A deck of worn old playing cards in the bedroom.', true],
    ['A deck of his old cards lies on the kitchen table.', true],
    ['A worn deck of Bicycle playing cards on the kitchen table.', true],
    ['The deck of his cards lies on the kitchen table.', true],
    ['Grandpa shuffles the deck of his cards in the kitchen.', true],
    ['She deals from a deck of the cards in the living room.', true],
    ['On the deck of the ship as cards are dealt.', false],
    ['On the deck of the ship his cards lie scattered.', false],
    ['A tape deck plays in the bedroom.', true],
    ['A cassette deck hums in the living room.', true],
    ['DJ decks spin in the bedroom.', true],
    ["The DJ's decks glow in the living room.", true],
    ['A skateboard deck leans on the bedroom wall.', true],
    ['A skate deck leans on the bedroom wall.', true],
    ['A deck chair in the living room.', true],
    ["The ship's deck at dawn, a cabin below.", false],
    ['On deck, the crew hauls the sail.', false],
    ['The deck of the ferry, a deck of cards on the bench.', false],
    ['On the deck of the ship where cards are dealt.', false],
    ['Sailors on the deck of the ship play cards while the cook works in the kitchen below.', false],
    ['On the deck of the riverboat gamblers play cards beside the dining room door.', false],
    ['On the deck of the ship men play cards near the dining room.', false],
    ['A poker game on the deck of the yacht cards dealt beside the galley kitchen.', false],
    ['On the deck of the ship cards are dealt to the sailors.', false],
    ['The deck of the river boat cards scattered everywhere.', false],
    ['Sailors on the deck of the galleon play cards while the cook works in the kitchen below.', false],
    ['On the deck of the schooner cards are dealt to the sailors near the dining room.', false],
    ['Kids on the deck of the treehouse play cards while Mum cooks in the kitchen.', false],
  ])('%s', (words, interior) => {
    expect(interiorFromWords(words)).toBe(interior);
  });

  // "inside" or "indoors" opening a clause says where the scene is, of itself or of a room or a
  // building, whatever outdoor words came before
  it.each([
    ['A cabin in the woods, inside by the fire.', true],
    ['The farmyard, inside the barn.', true],
    ['The campsite; indoors, a storm rages.', true],
    ['The garden, inside the gate.', false],
    ['Deep inside the forest, a mossy clearing.', false],
  ])('%s', (words, interior) => {
    expect(interiorFromWords(words)).toBe(interior);
  });
});

describe("a shot's words keeping its hands down (handsDown: its talk gestures with neither)", () => {
  // the hiking film's round 23: the shots whose talking hand the review saw raised
  it.each([
    ['He speaks, both paws hanging low and motionless at his sides touching nothing.', true],
    ['He lowers the boot; upright, arms at his sides touching nothing; he says his line quietly.', true],
    ["Rosie's shoulders drop, both paws staying low at her sides as she speaks.", true],
    ['She answers with a warm laugh, paws down at her sides.', true],
    ['Their joined paws hang as one shape; his free right arm stays down.', true],
    ['Sammy stands, arms hang straight down at his sides.', true],
    // round 68's C3·S4: close to the sides; round 69's, against the thighs
    ['He stands completely still with both paws empty and close to his sides and speaks.', true],
    [
      'He finishes lowering his chin, then holds absolutely still, both paws staying flat against his thighs, and speaks.',
      true,
    ],
    ['Sammy, both paws empty and held straight against his thighs, speaks.', true],
    ['He speaks to the trunk, arms still wrapped around it.', false],
    ['Rosie leans in, an open palm-up paw at his seated chest height.', false],
    ['His near paw comes off his knee and rests visibly inside her open palm.', false],
    ['Both walk with paws empty and swinging.', false],
    ['He points up the trail with his right paw.', false],
    // down at first, then lifted for a gesture: the talk's (round 26, C1·S6)
    [
      "Rosie starts with both paws low, chin lifted; on her line she calls 'slow down', only her forearm lifting, paw open palm-up at chest height.",
      false,
    ],
    ['She says it with paws at her sides, then raises her right paw to him.', false],
    // a lift the words refuse keeps them down (round 26, C1·S1)
    [
      'Sammy stands upright, both paws hanging low and empty at his sides in EVERY frame, no arm raise, no gesture.',
      true,
    ],
    ['Both paws hang low at her sides, never raising a paw as she speaks.', true],
  ])('%s', (words, down) => {
    expect(handsDown(words)).toBe(down);
    expect(handsDown('A medium of the pair.', words)).toBe(down);
  });
});

describe("a shot's words raising its point (pointRaised: its point is a point_up)", () => {
  // the hiking film's round 23: "Point is flat and lands on the sign instead of up the trail"
  it.each([
    [
      'Sammy raises his right arm into a rising diagonal about 30 degrees ABOVE the shoulder line, aimed off frame RIGHT.',
      true,
    ],
    ['He points up the trail toward the top.', true],
    ['Her paw lifts overhead, pointing at the summit.', true],
    ['His arm held above his head.', true],
    ['He points at the sign at his shoulder.', false],
    ['Both paws hanging low at his sides; he points ahead.', false],
    ['Her chin lifts toward the canopy, rising light behind her.', false],
  ])('%s', (words, up) => {
    expect(pointRaised(words)).toBe(up);
    expect(pointRaised('A medium of Sammy.', words)).toBe(up);
  });
});

describe("a shot's words lifting only a forearm (forearmGesturers: its reach or point gestures with it)", () => {
  // the hiking film's round 33, C1·S6: "right elbow pinned to her ribs and only her forearm lifting", staged as a
  // straight-armed reach
  it.each([
    [
      "By the middle of the shot she calls 'slow down', right elbow pinned to her ribs and only her forearm lifting so the open palm-up paw is at chest height.",
      ['Rosie'],
      ['Rosie'],
    ],
    // round 23's: the elbow that stays bent
    [
      "Rosie holds her head angle; she calls 'slow down' as her right elbow stays bent against her ribs.",
      ['Rosie'],
      ['Rosie'],
    ],
    // of a pair, the one named before the words in their sentence (round 20, C2·S5)
    [
      'Sammy sits on the root. Rosie stands close at frame left, right elbow bent with an open palm-up paw.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    ['Sammy waves her on, only his forearm lifting.', ['Sammy', 'Rosie'], ['Sammy']],
    // round 68's C3·S8: a palm softly offered
    [
      'Sammy sets his boot down; Rosie stays planted with one palm softly offered toward him, a head-width clear of his silhouette.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    // round 69's C1·S7: a palm-up paw at chest height, a number's point no stop
    [
      'Rosie boots-planted at 0.62 on the far grass line, head turned three-quarters LEFT toward him, palm-up paw still at chest height.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    [
      'Rosie never lifts a boot at 0.62: hips angled frame right, palm-up paw held at chest height as S6 left it.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    ['Rosie extends a palm-up paw at chest height toward him.', ['Sammy', 'Rosie'], []],
    // round 70's C3·S8: an elbow softly bent
    [
      'Rosie a body-length and a half to his right on the gravel, her near elbow softly bent and her open palm offered low at hip height toward him, a head-width clear of his silhouette.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    // an arm held out, its elbow bent: no forearm alone (round 55, C3·S6)
    [
      "She extends one open paw outward toward off-screen LEFT at waist height, palm up, elbow bent, the hand held a clear head's width away from her body.",
      ['Rosie'],
      [],
    ],
    ['Rosie, elbow bent, holds her paw out to him.', ['Sammy', 'Rosie'], []],
    [
      'Rosie offers her paw, right elbow pinned, the forearm extended toward him.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    // nobody named: none of a pair
    ['The elbow stays bent through the line.', ['Sammy', 'Rosie'], []],
    // elbows out round a trunk, and a straight arm, lift no forearm alone
    ['Sammy hugs the trunk, elbows out, torso leaned in.', ['Sammy'], []],
    ['Rosie reaches her right arm out toward him.', ['Rosie'], []],
  ])('%s', (words, names, who) => {
    expect(forearmGesturers(words, '', names)).toEqual(who);
    expect(forearmGesturers('A medium.', words, names)).toEqual(who);
  });
});

describe("a shot's words checking a stride (strideCheckers: a check stance, the front boot light)", () => {
  // rounds 53 and 55, C2·S1: "Rosie checks her stride … rear boot weighted, front boot lifted, weight back"
  it.each([
    [
      'Rosie checks her stride one full stride behind and holds: rear boot weighted, front boot lifted, weight back, chest and eyes three-quarters right at Sammy, never feet together.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    ['Sammy trips. Rosie stops mid-stride behind him.', ['Sammy', 'Rosie'], ['Rosie']],
    ['He freezes mid-step, front foot light.', ['Sammy'], ['Sammy']],
    // round 56's C2·S3
    [
      'Rosie stops at one third across, paws at sides, weight on the rear boot with the front boot lightly lifted — never feet together.',
      ['Rosie'],
      ['Rosie'],
    ],
    ['Rosie walks on beside Sammy, feet together at the end.', ['Sammy', 'Rosie'], []],
    ['Both stride up the trail.', ['Sammy', 'Rosie'], []],
  ])('%s', (words, names, who) => {
    expect(strideCheckers(words, '', names)).toEqual(who);
    expect(strideCheckers('A wide.', words, names)).toEqual(who);
  });
});

describe("a shot's words opening one standing (opensStanding: its walk sets off from a stand)", () => {
  // round 65, C3·S3: "Rosie STARTS with both boots together … no stride", blocked as a walk opening in a stride
  it.each([
    [
      'Rosie STARTS with both boots together on the last boards inside the RIGHT THIRD, exactly the mark held at the end of S1, no stride and no walk along the deck.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    [
      'Sammy opens boots-planted at 0.22 and takes exactly three long strides.',
      ['Sammy', 'Rosie'],
      ['Sammy'],
    ],
    ['Open already halted at the one-third mark, weight on the rear boot.', ['Rosie'], ['Rosie']],
    [
      'Sammy at frame centre-left; at frame one BOTH boots are on the near gravel with the leading boot touching the first board.',
      ['Sammy'],
      ['Sammy'],
    ],
    [
      'Rosie waits on the deck. Sammy starts with both feet together on the gravel.',
      ['Rosie', 'Sammy'],
      ['Sammy'],
    ],
    // round 70's C3·S6: both boots on one board
    [
      'Sammy stands alone at the crown, centre of frame, both boots still on the same warm brown board with his leading boot already tipping up at the heel for the step.',
      ['Sammy'],
      ['Sammy'],
    ],
    // opened mid-stride, a stride in time, nothing said of the open
    ['Frame one: Sammy mid-stride, leading boot about to land ON the thick root.', ['Sammy', 'Rosie'], []],
    ['Sammy lands with both boots on the gravel, a stride apart.', ['Sammy'], []],
    ['Both walk left to right in matching stride, boots landing together.', ['Rosie', 'Sammy'], []],
    ['Rosie walks onto the deck; Sammy follows.', ['Rosie', 'Sammy'], []],
  ])('%s', (words, names, who) => {
    expect(opensStanding(words, '', names)).toEqual(who);
    expect(opensStanding('A medium.', words, names)).toEqual(who);
  });
});

describe("a shot's words kneeling one (kneelers: a kneel, a gesture over it)", () => {
  // rounds 61 to 64, C2·S5: "Rosie … down on ONE KNEE", blocked to offer her hand on her feet: "Rosie stands instead of
  // kneeling"
  it.each([
    [
      'Sammy seated on the flat root-base frame right. Rosie frame left on open dirt a full step clear of the root and boulder, down on ONE KNEE — rear knee on dirt, front boot flat with shin vertical.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    ['Sammy sits on the root. Rosie kneels beside him.', ['Sammy', 'Rosie'], ['Rosie']],
    ['Mira drops to one knee and offers Pip her hand.', ['Mira', 'Pip'], ['Mira']],
    ['Kneeling, she holds out her paw.', ['Rosie'], ['Rosie']],
    // refused, a knee named alone
    ['Rosie stands instead of kneeling.', ['Rosie'], []],
    ['Rosie, never kneeling, offers her paw.', ['Rosie'], []],
    ['Her knee on the dirt, no part of her body overlapping his legs.', ['Rosie'], []],
  ])('%s', (words, names, who) => {
    expect(kneelers(words, '', names)).toEqual(who);
    expect(kneelers('A medium.', words, names)).toEqual(who);
  });
});

describe("a shot's words freezing one in fear (fearFrozen: a freeze stance, chin down, shoulders up)", () => {
  // rounds 40 to 64, C3·S1: "chin buried hard onto the chest, shoulders hunched toward the ears, elbows out and back",
  // stood neutral: "Fear freeze not staged in the opening image"
  it.each([
    [
      'Sammy frame LEFT on the near gravel, body three-quarter frame right, chin buried hard onto the chest, shoulders hunched toward the ears, elbows out and back, weight on the rear foot. Rosie on the last boards, head and shoulders rotated back over her left shoulder.',
      ['Sammy', 'Rosie'],
      ['Sammy'],
    ],
    // a fear freeze named, its member named before it
    [
      'Sammy holds an unmistakable fear freeze for the whole shot. Rosie holds on the last boards.',
      ['Sammy', 'Rosie'],
      ['Sammy'],
    ],
    ['Rosie waits. Sammy, frozen with fear, stares at the water.', ['Sammy', 'Rosie'], ['Sammy']],
    // the shot's one member: two cues ("shoulders lifted, elbows out", the chin not buried)
    [
      'Chin lowered toward the water but not buried, shoulders lifted, elbows out, weight held back.',
      ['Sammy'],
      ['Sammy'],
    ],
    [
      'From frame one: chin buried against the chest, shoulders visibly lifted toward the ears.',
      ['Sammy'],
      ['Sammy'],
    ],
    // one cue, refused cues, a stride frozen, a camera frozen, a shoulder turned
    ['Sammy stands with his hands on his hips, elbows out.', ['Sammy'], []],
    ['Sammy relaxes: chin not buried, shoulders never hunched, paws loose.', ['Sammy'], []],
    ['Rosie freezes mid-step, front boot light.', ['Rosie'], []],
    ['The camera freezes that angle and height for the rest of the shot.', ['Sammy'], []],
    ['Rosie, head and shoulders rotated back over her left shoulder, smiles.', ['Rosie'], []],
  ])('%s', (words, names, who) => {
    expect(fearFrozen(words, '', names)).toEqual(who);
    expect(fearFrozen('A medium.', words, names)).toEqual(who);
  });
});

describe("a shot's words raising an arm an angle above the shoulder line (armRiseOf)", () => {
  // round 56's C1·S4: "one shallow rising diagonal no more than 20 degrees above the shoulder line"
  it.each([
    [
      'Sammy raises his right arm into one shallow rising diagonal no more than 20 degrees above the shoulder line, aimed off frame right toward the pines.',
      15,
    ],
    ['A rising diagonal about 30 degrees ABOVE the shoulder line.', 30],
    ['Her paw points up at 45° above shoulder height.', 45],
    ['He raises his arm high.', null],
    ['The camera tilts 20 degrees above the horizon.', null],
  ])('%s', (words, deg) => {
    expect(armRiseOf(words)).toBe(deg);
    expect(armRiseOf('A medium.', words)).toBe(deg);
  });
});

describe('the words giving a thing its length (lengthSaid)', () => {
  // round 57's footbridge, built at its model's 6.12 m: "its deck only a few slow panda steps long"
  it.each([
    [
      'The Wooden Footbridge is a short wooden footbridge of narrow warm brown boards, its deck only a few slow panda steps long with a gentle arch.',
      'Wooden Footbridge',
      3 * 0.48,
    ],
    ['A 4-metre-long arched plank bridge.', undefined, 4],
    ['The log is two metres long.', 'Fallen Log', 2],
    ['The path is a few steps long. The footbridge is 3 m long.', 'Wooden Footbridge', 3],
    ['A couple of strides long, the bridge.', undefined, 2 * 0.48],
    ['The bridge is three strides long.', 'Footbridge', null],
    ['A footbridge two steps wide.', undefined, null],
    ['A 3 m footbridge.', undefined, null],
  ])('%s', (words, subject, metres) => {
    const got = lengthSaid(words, 0.48, subject);
    if (metres === null) expect(got).toBeNull();
    else expect(got).toBeCloseTo(metres, 6);
  });
});

describe("a shot's action turning a head (headTurners: the look comes after the cut)", () => {
  // round 56's C2·S2: "In the first second the head swings a full 90 degrees back over his LEFT shoulder"
  it.each([
    [
      'Open on the identical grounded brace from C2·S1. In the first second the head swings a full 90 degrees back over his LEFT shoulder until the face points clearly frame LEFT in clean profile against open trail, eyes off the lens.',
      ['Sammy'],
      ['Sammy'],
    ],
    ["Rosie holds still. Sammy's head snaps round toward her.", ['Sammy', 'Rosie'], ['Sammy']],
    ['Rosie turns her head to Sammy and smiles.', ['Sammy', 'Rosie'], ['Rosie']],
    ['Her face slowly turns up to the canopy.', ['Rosie'], ['Rosie']],
    // a head held turned, kept still, or a body turning: no turn of the head in the shot
    ['Rosie holds with her head turned back over her left shoulder.', ['Sammy', 'Rosie'], []],
    ['Sammy never turns his head; his eyes stay on the water.', ['Sammy'], []],
    ['Rosie turns to face Sammy.', ['Sammy', 'Rosie'], []],
    // two named in its sentence before the words, neither last: the last of them
    ['Sammy waits while Rosie, beside him, swings her head round.', ['Sammy', 'Rosie'], ['Rosie']],
  ])('%s', (action, names, who) => {
    expect(headTurners(action, names)).toEqual(who);
  });
  it('reads the action only: the description is the first frame', () => {
    expect(headTurners('Sammy holds.', ['Sammy'])).toEqual([]);
  });
});

describe("a shot's words turning a head back over a shoulder (shoulderLookers: a look behind turns no body)", () => {
  // round 67's C3·S7: "her head already turned partway back over her shoulder toward frame right", turned round
  it.each([
    [
      'Locked medium shot from the same downstream station; Rosie stands alone right-of-centre, both paws empty, body facing frame left toward the off-screen panda on the deck, her head already turned partway back over her shoulder toward frame right.',
      ['Rosie'],
      ['Rosie'],
    ],
    [
      'Sammy waits while Rosie glances back over her left shoulder at the pines.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    [
      'In the first second the head swings a full 90 degrees back over his LEFT shoulder.',
      ['Sammy'],
      ['Sammy'],
    ],
    // round 72's C2·S2: "the LEFT shoulder", unread
    [
      'Sammy in the same grounded brace — upper chest and head rotated back over the LEFT shoulder into clean LEFT-facing profile.',
      ['Sammy'],
      ['Sammy'],
    ],
    // refused, or a camera over a shoulder: none
    ['Rosie faces Sammy rather than looking back over her shoulder.', ['Sammy', 'Rosie'], []],
    ['Sammy never looks over his shoulder.', ['Sammy'], []],
    ["Over-the-shoulder medium past Rosie's right shoulder, Sammy's face to camera.", ['Sammy', 'Rosie'], []],
    ["Over-shoulder close: Rosie's face framed over the right shoulder of Sammy.", ['Sammy', 'Rosie'], []],
  ])('%s', (description, names, who) => {
    expect(shoulderLookers(description, '', names)).toEqual(who);
  });
});

describe("a shot's words keeping its faces off the lens (lensRefused)", () => {
  // round 67's C1·S6: "never frontal and never to lens", Rosie's look at Sammy off frame left 25° off it
  it.each([
    [
      'Rosie holds centre-right, head and muzzle turned three-quarters LEFT toward Sammy at screen left, never frontal and never to lens, chin level.',
      true,
    ],
    [
      'Seated, chest and head rotated 45° frame LEFT, chin lifted up-left past her shoulder, eyes off the lens.',
      true,
    ],
    ['Sammy never looks into the camera.', true],
    ['Sammy looks straight into the lens.', false],
    ['Her face three-quarter open to camera.', false],
  ])('%s', (words, refused) => {
    expect(lensRefused(words)).toBe(refused);
  });
});

describe("a shot's words taking one of its cast out of the frame (frameExits)", () => {
  // rounds 66 and 67's C2·S3: "three easy strides frame right so she is fully OUT of frame past the right edge on the
  // final frame", her walk ending inside a locked medium
  it.each([
    [
      'Then three easy strides frame right so she is fully OUT of frame past the right edge on the final frame, still in right-facing profile.',
      ['Rosie'],
      [['Rosie', 'right']],
    ],
    ['Sammy waits while Rosie exits frame left.', ['Sammy', 'Rosie'], [['Rosie', 'left']]],
    ['Sammy strides out of frame to the right.', ['Sammy', 'Rosie'], [['Sammy', 'right']]],
    ['Rosie clears the left edge by the last frame.', ['Rosie'], [['Rosie', 'left']]],
    // refused, or things kept out: none
    ['Rosie never leaves frame right.', ['Rosie'], []],
    ['The root, boulder and trunk are entirely OUT of frame to the right.', ['Sammy', 'Rosie'], []],
  ])('%s', (words, names, who) => {
    expect([...frameExits(words, '', names)]).toEqual(who);
  });
});

describe("the things a shot's words brace paws or hands on (bracedOn)", () => {
  const names = ['Sammy', 'Rosie'];
  it.each([
    // the hiking film's C2·S2 and C2·S1
    [
      'Sammy centre-right in the grounded brace: leading boot on the root, chest and BOTH paws flat on the bark, elbows bent 90.',
      { Sammy: ['bark'] },
    ],
    [
      "Sammy's leading boot catches the root: torso pitches forward until chest and BOTH paws are flat on the bark.",
      { Sammy: ['bark'] },
    ],
    ['Rosie leans in, both hands pressed against the trunk. Sammy watches.', { Rosie: ['trunk'] }],
    // round 68's C2·S2: braced to the bark
    ['Sammy centre-right, hips and paws braced to the bark, head turned back.', { Sammy: ['bark'] }],
    // a boot on the root is no brace; a name nobody bears, nobody's
    ['Sammy plants a boot on the root and waits.', {}],
    ['Both paws on the bark.', {}],
  ])('%s', (words, want) => {
    expect(Object.fromEntries(bracedOn(words, '', names))).toEqual(want);
  });
  it('takes the one of the cast a shot has as its words when they name nobody', () => {
    expect(Object.fromEntries(bracedOn('A wide.', 'Both paws on the bark.', ['Sammy']))).toEqual({
      Sammy: ['bark'],
    });
  });
});

describe("a shot's words holding its action to the end on its feet (heldOnTheirFeet: a trip stays up)", () => {
  // the hiking film's rounds 34 and 35, C2·S1: the trip blocked with a sit on the ground a second after it
  const TRIP =
    'Sammy takes one over-long stride; leading boot jams on the root, torso pitched until both paws meet the bark ' +
    'flat, head up startled; HOLD to the final frame. Rosie stops mid-step one short stride behind, watching.';
  it.each([
    [TRIP, ['Sammy', 'Rosie'], ['Sammy']],
    // a root at seat height seats nobody
    [
      `Hero pine at frame right, thick root plainly visible at seat height. ${TRIP}`,
      ['Sammy', 'Rosie'],
      ['Sammy'],
    ],
    // one alone, unnamed; a hold of the brace
    ['Trips on the root and pitches into the trunk, holding the brace until the end.', ['Mira'], ['Mira']],
    // a hold of a look, a head or a paw holds no stance
    [
      'He lifts his chin to look up-left past her shoulder and holds that eyeline to the final frame.',
      ['Sammy'],
      [],
    ],
    ['She HOLDS that bent-elbow, chest-height paw to the last frame.', ['Rosie'], []],
    // words that set one down: the hold is of that
    ['Sammy trips and sprawls on the dirt; HOLD to the final frame.', ['Sammy'], []],
    ['Sammy trips and lands on his rump; hold to the final frame.', ['Sammy'], []],
    // a boot's landing sets nobody down (round 69's C2·S1, its trip let go to a sit on the ground)
    [
      'Frame one: Sammy mid-stride, leading boot about to land on the root; by the middle frame the boot is ' +
        'planted on the root, torso pitched ~30 degrees until chest and both paws are flat on the bark; hold to the ' +
        'final frame. Rosie checks her stride one stride behind him and holds dead.',
      ['Sammy', 'Rosie'],
      ['Sammy'],
    ],
    ['Sammy trips; Rosie sits on the root. Hold to the end.', ['Sammy', 'Rosie'], []],
    // nobody named: none of a pair
    ['A stride, a jam on the root. Hold to the last frame.', ['Sammy', 'Rosie'], []],
    // a body its words keep where it is: round 66's C2·S2, blocked with a sit on the ground 1.9 s in
    [
      'Open with chest and both paws already flat on the bark. Hips, boots and paws do not move. Hold the ' +
        'left-facing profile through middle and final frames.',
      ['Sammy'],
      ['Sammy'],
    ],
    ["Sammy pitches into the trunk; Rosie's boots never move.", ['Sammy', 'Rosie'], ['Rosie']],
    // paws or hands alone are a gesture held
    ['Her paws do not move from his shoulders.', ['Rosie'], []],
  ])('%s', (words, names, who) => {
    expect(heldOnTheirFeet(words, '', names)).toEqual(who);
    expect(heldOnTheirFeet('A wide.', words, names)).toEqual(who);
  });
});

describe("a shot's words keeping one's looks to the head (headOnlyLooks)", () => {
  // the hiking film's round 69, C3·S7: Rosie's "small head-only glance right toward the mountain top" behind her turned
  // her round, "Rosie's reaction is played with her back to the lens"; round 62, C1·S5 and C1·S7: Rosie asked to follow
  // Sammy "with her head only", turned round square to the lens to him behind her
  it.each([
    [
      'She finishes a small head-only glance right toward the mountain top, then turns her head back to frame left, her body staying three-quarter frame left.',
      ['Rosie'],
      ['Rosie'],
    ],
    [
      'Rosie stays planted on the far line in true right profile at 0.58, following him with her head only, chin level, never to lens.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    [
      'Rosie never lifts a boot: same footprints, true right profile, head only tracking Sammy, never to lens.',
      ['Sammy', 'Rosie'],
      ['Rosie'],
    ],
    ['Sammy walks on. Rosie, turning only her head, watches him go.', ['Sammy', 'Rosie'], ['Rosie']],
    ['Both hold their marks, heads only following the kite.', ['Sammy', 'Rosie'], ['Sammy', 'Rosie']],
    ['She watches him without turning her body.', ['Rosie'], ['Rosie']],
    // round 72's C3·S7: a head alone that turns only a little
    [
      'Her body and shoulders stay three-quarter frame left and never rotate; only her head turns a little to the right toward the mountain top.',
      ['Rosie'],
      ['Rosie'],
    ],
    // the one looked at named before the words is not the one looking
    ['Mira stays in true right profile, following Pip with her head only.', ['Mira', 'Pip'], ['Mira']],
    // a head only a little lowered, or only seen; one not named of a pair; no such words
    ['Rosie stands, her head only slightly lowered.', ['Rosie'], []],
    ["Sammy's head only visible above the rail.", ['Sammy'], []],
    ['Head only tracking.', ['Sammy', 'Rosie'], []],
    ['Rosie turns round to Sammy.', ['Sammy', 'Rosie'], []],
  ])('%s', (words, names, who) => {
    expect([...headOnlyLooks(words, '', names)].sort()).toEqual([...who].sort());
    expect([...headOnlyLooks('A medium.', words, names)].sort()).toEqual([...who].sort());
  });
});

describe("a shot's words turning one three-quarters toward a side of the frame (threeQuarterTurns)", () => {
  // the hiking film's round 35: C2·S6's pair turned in profile, "The turn up-trail never happens"; C3·S3's Rosie
  // turned 67° off the lens, "she ends facing out of the scene"
  it.each([
    [
      'On the last second both rotate three-quarters to face up-trail frame right, shoulders level, and hold.',
      ['Rosie', 'Sammy'],
      { Rosie: 'right', Sammy: 'right' },
    ],
    [
      'In the first second she steps onto the gravel, then rotates her whole body to three-quarter facing frame LEFT, face open to camera.',
      ['Rosie'],
      { Rosie: 'left' },
    ],
    [
      'Rosie waits. Sammy turns three-quarters toward frame left to her.',
      ['Rosie', 'Sammy'],
      { Sammy: 'left' },
    ],
    // a stance, a side the audience does not see, one not named of a pair: no turn
    ['Sammy at frame centre-left, body three-quarter to frame RIGHT, face open.', ['Sammy'], {}],
    ['Rosie at frame left turned three-quarters right and leaned in.', ['Rosie'], {}],
    ['A turn three-quarters to frame left.', ['Rosie', 'Sammy'], {}],
  ])('%s', (words, names, sides) => {
    expect(Object.fromEntries(threeQuarterTurns(words, '', names))).toEqual(sides);
    expect(Object.fromEntries(threeQuarterTurns('A medium.', words, names))).toEqual(sides);
  });
});

describe("a shot's words keeping a hand close in (forearmPinned: the elbow at the side)", () => {
  it('reads a pinned elbow, an upper arm against the ribs, a hand a hand-width from them, the forearm alone', () => {
    // the hiking film's rounds 37 to 40, C1·S6: Rosie's "slow down"
    expect(
      forearmPinned(
        '',
        "She calls 'slow down': right upper arm vertical against her ribs, elbow pinned and bent at a right angle, ONLY the forearm rotating up.",
      ),
    ).toBe(true);
    expect(forearmPinned('Medium of Pip, his elbows tucked in, a shrug.')).toBe(true);
    expect(forearmPinned('', 'The paw stops at chest height within a hand-width of her ribs.')).toBe(true);
    // a hand held out, not kept in
    expect(forearmPinned('Medium of Mira.', 'Mira holds her hand out to Pip, palm up.')).toBe(false);
  });
});

describe("a shot's words keeping an offered hand clear of whom it is offered to (offerKeptClear)", () => {
  // the hiking film's rounds 60 to 64, C3·S7: Rosie's offered hand, taken all along: "Offered palm meets Sammy's hand"
  it.each([
    ['near arm offered toward frame left with the hand a full head-width clear of his body', true],
    [
      'near arm offered toward frame left with the open palm held a full head-width clear of his silhouette',
      true,
    ],
    [
      'Rosie stays absolutely planted, her offered palm holding a head-width of clear space from his arm at all times.',
      true,
    ],
    ['The two silhouettes never touch or overlap.', true],
    ['Her paw stays half a body-width short of his.', true],
    ['Their hands never meet.', true],
    ['The offered paw is not yet taken when the shot ends.', true],
    // round 70's C3·S8: 41 characters from the palm to its width
    [
      'her near elbow softly bent and her open palm offered low at hip height toward him, a head-width clear of his silhouette',
      true,
    ],
    // a hand taken, a gap between bodies, a rail, legs clear of another's
    ['Rosie offers her paw and Sammy takes it, the paws joined at chest height.', false],
    ['Side by side, half a body-width of clear air between silhouettes, paws empty and swinging.', false],
    ["the entire near rail projects below Sammy's boots and never touches his silhouette", false],
    [
      "both boots flat, shins vertical, nothing touching the root, legs clear of Sammy's in silhouette",
      false,
    ],
  ])('%s', (words, kept) => {
    expect(offerKeptClear(words)).toBe(kept);
    expect(offerKeptClear('', words)).toBe(kept);
  });
});

describe("a shot's words asking a profile (profileAsked: filmed side-on)", () => {
  // the hiking film's round 23: "Rosie is frontal to camera, not in right profile"
  it.each([
    ['Rosie left of centre in clean profile from her RIGHT side, mid-stride toward frame right.', true],
    ['Rosie planted in the LEFT third in TRUE RIGHT profile.', true],
    ['She walks up the trail in clean right-side profile.', true],
    ['Starting on the last boards in three-quarter profile facing frame right.', false],
    ['Sammy is in near-pure profile facing right.', false],
    ['She stays planted, never profile-to-right, never back to camera.', false],
    ['Both faces readable to camera, angled three-quarters.', false],
  ])('%s', (words, asked) => {
    expect(profileAsked(words)).toBe(asked);
    expect(profileAsked('A medium of Rosie.', words)).toBe(asked);
  });
});

describe("an over-the-shoulder's words keeping its near head whole (nearHeadWhole)", () => {
  // the hiking film's rounds 61 to 63, C1·S3: "Over-shoulder foreground head still cropped"
  it.each([
    [
      "Camera pulled back and lowered until the entire back of Sammy's head and his right shoulder are inside the left quarter with a hand-width of sky above his ear.",
      true,
    ],
    ["Sammy's back stays to camera all shot, whole head inside frame, arms hanging low.", true],
    ['Over-the-shoulder close past his ear, Rosie centre at 0.55.', false],
    ['Rosie framed head to chest, her whole body turned to him.', false],
  ])('%s', (words, whole) => {
    expect(nearHeadWhole(words)).toBe(whole);
    expect(nearHeadWhole('An over-the-shoulder.', words)).toBe(whole);
  });
});

describe("an over-the-shoulder's words cutting its near head out of the frame (nearHeadCut)", () => {
  // the hiking film's rounds 66 to 69, C2·S4: "S4 is a back-view two-shot, not a true over-shoulder"
  it.each([
    [
      "True over-shoulder medium, 50 mm, lens 0.4 m behind Rosie's right shoulder, her head out of frame.",
      true,
    ],
    [
      "Lens 0.4 m behind Rosie's right shoulder so only her shoulder and a sliver of cheek occupy the left quarter.",
      true,
    ],
    ['Over-the-shoulder past Sammy, his head cropped out of the frame.', true],
    ["Rosie's head is outside the frame; Sammy frame right.", true],
    // refused, or kept whole
    ['Over-the-shoulder; she never lets her head out of frame.', false],
    ["The entire back of Sammy's head is inside the left quarter.", false],
    ['Over-the-shoulder close past his ear, Rosie centre at 0.55.', false],
  ])('%s', (words, cut) => {
    expect(nearHeadCut(words)).toBe(cut);
    expect(nearHeadCut('An over-the-shoulder.', words)).toBe(cut);
  });
});

describe("a shot's words asking a profile of a face (faceProfileAsked)", () => {
  // the hiking film's round 62, C2·S2: Sammy braced facing frame right, "so the face is in clean left-facing
  // profile", his body filmed in profile and his look back at the lens
  it.each([
    [
      'Upper chest and head rotated back over his LEFT shoulder so the face is in clean left-facing profile against open trail.',
      true,
    ],
    ['Rosie at frame right, her head in profile toward Sammy.', true],
    ['Rosie planted in the LEFT third in TRUE RIGHT profile.', false],
    ['Face three-quarter open to camera, never profile.', false],
  ])('%s', (words, asked) => {
    expect(faceProfileAsked(words)).toBe(asked);
    expect(faceProfileAsked('A medium.', words)).toBe(asked);
  });
});

describe("a shot's words tilting its camera (cameraTilt: tiltShots tilts it so)", () => {
  // the hiking film's round 24, scene 3: words that tilt the camera, staged at eye level
  it.each([
    [
      'Medium full-figure from downstream, 40 mm, camera 40° off the deck axis and above rail height, tilted down 15° so no sky band.',
      { deg: 15, exact: true, most: null, horizon: true },
    ],
    [
      'Medium full-figure, 35 mm, camera raised well ABOVE the near handrail, tilted down 25°: Sammy at frame centre-left.',
      { deg: 25, exact: true, most: null, horizon: false },
    ],
    [
      'A wide, camera tilted 10 degrees down over the stream.',
      { deg: 10, exact: true, most: null, horizon: false },
    ],
    ['A low wide, tilted up 12° to the canopy.', { deg: -12, exact: true, most: null, horizon: false }],
    [
      'Medium full-figure, LOCKED OFF, tilted down no more than 15°: Sammy alone at frame centre, no sky band.',
      { deg: null, exact: false, most: 15, horizon: true },
    ],
    [
      'Wide, camera at panda eye height, tilted down slightly so pines fill the background with no sky band.',
      { deg: TILT_SLIGHT_DEG, exact: false, most: null, horizon: true },
    ],
    [
      'Wide from the downstream bank, tilted down far enough that the arched deck spans frame left to right.',
      { deg: TILT_STEEP_DEG, exact: false, most: null, horizon: false },
    ],
    [
      'A high-angle medium of the two on the deck.',
      { deg: TILT_HIGH_ANGLE_DEG, exact: false, most: null, horizon: false },
    ],
    [
      'Locked wide with no empty sky band above the pines.',
      { deg: null, exact: false, most: null, horizon: true },
    ],
    // a camera the words stand at a body's height and tilt no way keeps it: the sky is the set's to hide
    ['Medium two-shot at panda eye height from the fern-bank side with no sky band.', null],
    ['Medium, camera at panda chest height and above rail height, no empty sky band.', null],
    ['Medium of Rosie, panda eye height, three-quarters to frame right.', null],
    // a tilt the words give no amount, at eye height: down, so the sky band goes (round 26, C3·S2 and S8)
    [
      'Chest-up medium close, 50 mm, camera at panda eye height on the downstream gravel; tilted down enough that pines and bank fill the background with no sky band.',
      { deg: TILT_PLAIN_DEG, exact: false, most: null, horizon: true },
    ],
    [
      'Medium close two-shot, camera at panda eye height, tilted down so pines and trail fill behind with no sky band.',
      { deg: TILT_PLAIN_DEG, exact: false, most: null, horizon: true },
    ],
    // round 65's C3·S2 and C3·S5: the sky kept out by a list or as falling outside the frame, from above eye height
    [
      'Tight chest-up medium close of Sammy alone on the near gravel, 85 mm, centred, lens raised a head above his eye height and angled toward the near bank so that only bank rise and pines are behind him — no part of the bridge, rail, water or sky enters frame at any point of the push.',
      { deg: null, exact: false, most: null, horizon: true },
    ],
    [
      'Chest-up medium close of Sammy alone on the crown board, 85 mm, lens raised and tilted so the near rail, every post, all water and all sky fall outside the frame.',
      { deg: null, exact: false, most: null, horizon: true },
    ],
    [
      'Medium close of Rosie that keeps the sky out behind her.',
      { deg: null, exact: false, most: null, horizon: true },
    ],
    // the sky named but not kept out
    ['Wide of the pines against a pale sky band.', null],
    ['Medium of Sammy at panda eye height; no part of the bridge or sky enters frame.', null],
    // a look that tilts is the cast's, not the camera's
    ['Sammy tilts his head down toward the water.', null],
    ['Sammy waits, his head tilted down toward the water.', null],
  ])('%s', (words, tilt) => {
    expect(cameraTilt(words)).toEqual(tilt);
  });
});

describe("a shot's words keeping a rail below its feet (railBelowFeet: tiltShots tilts until it is)", () => {
  // the hiking film's round 32, C3·S5 and C3·S7
  it.each([
    [
      "Medium full-figure from downstream, 50 mm, camera raised THREE panda-head heights above the near handrail and tilted down 35° so the entire near rail projects below Sammy's boots and never touches his silhouette.",
      true,
    ],
    [
      "Medium-wide two-shot, 35 mm, LOCKED OFF, camera raised well above the near handrail and tilted down 25° so no sky band shows and the rail sits below both figures' boots at every frame.",
      true,
    ],
    ['Raise and down-tilt every deck camera until the near rail is below the boots.', true],
    // a rail named, not below the feet; or below something else
    ['Medium full-figure, 35 mm, camera raised well ABOVE the near handrail, tilted down 25°.', false],
    ['Sammy rests a paw on the rail below the sign.', false],
    ['The rail crosses below his knees.', false],
    ['Rosie stands below the rail. Her boots are on the gravel.', false],
    ['The trail runs under their feet.', false],
  ])('%s', (words, kept) => {
    expect(railBelowFeet(words)).toBe(kept);
    expect(railBelowFeet('A medium of Sammy.', words)).toBe(kept);
  });
});

describe("a shot's words keeping one of its cast below another's feet in the picture (belowLinesOf)", () => {
  const cast = ['Sammy', 'Rosie'];
  it.each([
    // the hiking film's round 51, C1·S5: the pronoun is the one its sentence is about
    [
      "Sammy opens fully inside the left border at 0.28, on a near line two body depths closer to camera and offset down-frame so his shoulder line stays below Rosie's boots line, in true right profile.",
      [{ near: 'Sammy', far: 'Rosie', line: 0.82 }],
    ],
    ["Rosie's head stays well below Sammy's feet.", [{ near: 'Rosie', far: 'Sammy', line: 1 }]],
    [
      "Rosie waits; Sammy walks on, his crown kept under Rosie's boots.",
      [{ near: 'Sammy', far: 'Rosie', line: 1 }],
    ],
    [
      "Sammy at 0.3, Rosie at 0.6. Sammy's chest is lower than Rosie's feet.",
      [{ near: 'Sammy', far: 'Rosie', line: 0.72 }],
    ],
    // a rail kept below the feet, a line below a thing, no one named before a pronoun, or one kept below its own feet
    ["The near rail projects below Sammy's boots.", []],
    ["Sammy's shoulder line stays below the sign's plank.", []],
    ["His shoulder line stays below Rosie's boots.", []],
    ["Sammy steps so his head stays below Sammy's boots.", []],
    ["Sammy's shoulders below Rosie's head.", []],
  ])('%s', (words, lines) => {
    expect(belowLinesOf(words, '', cast)).toEqual(lines);
    expect(belowLinesOf('A wide of the meadow.', words, cast)).toEqual(lines);
  });
});

describe("a shot's words lowering its heads (headLowered: a look at a thing bows the head)", () => {
  // the hiking film's round 24, C3·S1 and S2: "his chin is level and his snout points horizontally"
  it.each([
    ['He speaks with chin tucked and head lowered so the downward look reads in silhouette.', true],
    ['Sammy on the near gravel top, facing frame right with head clearly lowered to the water.', true],
    ['Rebuild S2 as the clean free-pawed head-down chest-up.', true],
    ['She bows her head and waits.', true],
    ['He stands looking down at the water below the deck.', true],
    ['Eyes down, he takes the first board.', true],
    // rounds 40 to 64's C3·S2: "Close-up carries no fear pose"
    ['From frame one: chin buried against the chest, shoulders visibly lifted toward the ears.', true],
    ['Rosie walks on, looking down the trail toward the sign.', false],
    ['Sammy, never looking down, steps onto the deck.', false],
    ['Her chin lifts and her eyes angle up toward frame right.', false],
  ])('%s', (words, lowered) => {
    expect(headLowered(words)).toBe(lowered);
    expect(headLowered('A medium of Sammy.', words)).toBe(lowered);
  });
});

describe("a shot's words keeping its heads down through a look (headKeptDown: a look at the cast stays low)", () => {
  // the hiking film's round 26, C3·S2: "Freeze breaks: head lifts fully at the end"
  it.each([
    ['In the last half-second only his eyes lift toward off-screen right while the head stays down.', true],
    ['She keeps her head down as she glances at him.', true],
    ['His chin stays tucked hard as Rosie calls to him.', true],
    ['Without lifting his head, he glances toward Rosie.', true],
    ['Head held low, he listens.', true],
    // round 55's C3·S2
    ['Last half-second: eyes only lift toward off-screen right.', true],
    ['Mira waits with her head lowered to the pond, then looks up at Pip.', false],
    ['His head lifts to meet her eyes.', false],
    ['Her chin lifts and her eyes angle up toward frame right.', false],
    ['His head never stays down for long: he looks up at once.', false],
  ])('%s', (words, kept) => {
    expect(headKeptDown(words)).toBe(kept);
    expect(headKeptDown('A medium of Sammy.', words)).toBe(kept);
  });
});

describe("a shot's words leaning a body in against what it holds (leanedIn: a hug leans so)", () => {
  // the hiking film's round 29, C2·S2: "torso leaned in about 20 degrees", staged upright against the pine
  it.each([
    [
      'Open with chest and left cheek flat on the bark, torso leaned in about 20 degrees, leading boot on the root.',
      20,
    ],
    ['He hugs the trunk, leaning into the bark at 12°.', 12],
    ['She leans her whole weight against the post.', LEANED_IN_DEG],
    ['Sammy leans in to the trunk and hugs it hard.', LEANED_IN_DEG],
    // round 30, C2·S1: a trip into a hug
    [
      'His leading boot jams on the root, torso pitched forward until chest and BOTH paws meet the bark flat.',
      LEANED_IN_DEG,
    ],
    ['He pitches into the trunk at 25 degrees and holds on.', 25],
    // round 41's
    [
      'Leading boot jams on the root, hips high and behind, torso pitched until chest and BOTH paws are flat on the bark.',
      LEANED_IN_DEG,
    ],
    ['She leans till her shoulder rests on the post.', LEANED_IN_DEG],
    // round 63's C2·S2: a torso pitched by a number of degrees
    ['Leading boot on the root, torso pitched ~30 degrees, chest and BOTH paws flat on the bark.', 30],
    ['His body leant about 20° into the trunk.', 20],
    ['He waits until the pitch of the roof is behind him.', null],
    ['The camera pitched down 10 degrees over the pair.', null],
    ['He leans back from the trunk, arms still round it.', null],
    ['He hugs the trunk upright, never leaning in.', null],
    ['Medium of Sammy hugging the pine, 20 degrees off the lens.', null],
  ])('%s', (words, deg) => {
    expect(leanedIn(words)).toBe(deg);
    expect(leanedIn('A medium of Sammy.', words)).toBe(deg);
  });
});

describe("a shot's words making its crouches half ones (halfCrouched)", () => {
  // the hiking film's round 42, C2·S5: "drops into a half-crouch … BOTH boots flat", the deep crouch "reads as kneeling"
  it.each([
    ['Rosie drops into a half-crouch on clear dirt with BOTH boots flat on the ground.', true],
    ['Rosie frame left in a grounded half crouch a hand’s width from his shoulder.', true],
    ['She sinks into a half squat to meet his eyes.', true],
    ['Rosie half-crouched by him, paw out.', true],
    ['Rosie crouches beside him.', false],
    ['Half of the crouch is hidden by the root.', false],
  ])('%s', (words, half) => {
    expect(halfCrouched(words)).toBe(half);
    expect(halfCrouched('A medium of Rosie.', words)).toBe(half);
  });
});

describe("a shot's words putting things that are none of its cast across the frame (thingSharesOf)", () => {
  const cast = ['Sammy', 'Rosie'];
  it('reads a share before any of the cast in its sentence, with the words before it, nearest first', () => {
    // round 49's C1·S2, S5 and S7
    expect(
      thingSharesOf(
        'Locked wide, 24 mm, at the exact position of S5 and S7: post shaft at frame 0.45, whole sign inside frame. ' +
          'Sammy a full body width LEFT of the post at 0.30 on the near grass line; Rosie at 0.72.',
        cast,
      ),
    ).toEqual([{ words: ['shaft', 'post'], share: 0.45 }]);
    expect(
      thingSharesOf("Medium-wide, 24 mm at S2's position, post centre-left at 0.45, plank right.", cast),
    ).toEqual([{ words: ['left', 'centre', 'post'], share: 0.45 }]);
    // one in a clause of the cast is that one's; a length or a time is no share
    expect(thingSharesOf('Rosie at 0.62 with the post at 0.2.', cast)).toEqual([]);
    expect(thingSharesOf('The camera at 0.5 m, the pine at 0.4 s.', cast)).toEqual([]);
  });
});

describe("a shot's words putting one of its cast at a share of the frame's width (frameShareOf)", () => {
  // the hiking film's round 42, C1·S6: "Rosie holds centre-right at 0.62", framed in the middle
  it.each([
    [
      'A body width of grass between post and Rosie. Rosie holds centre-right at 0.62 on the far grass line.',
      0.62,
    ],
    ['Rosie boots-planted on the far grass line at 0.60, in true right profile.', 0.6],
    ['Sammy starts fully inside the left border at .28 and settles at 0.68.', null],
    ['Rosie walks to the post at 0.5 m from it.', null],
    ['Rosie turns at 0.4 s and holds.', null],
    ['Rosie waits. The post holds centre-left at 0.45.', null],
    ['Medium of Rosie, centre-right.', null],
    // a part of the way across, not a size or a turn
    ['Rosie holds about one third across in clean right-side profile.', 0.33],
    ['Rosie reads a third of frame height, three-quarters right.', null],
  ])('%s', (words, share) => {
    expect(frameShareOf('Rosie', words)).toBe(share);
  });
  it('reads the name its own way and in its own clause', () => {
    expect(
      frameShareOf('Sammy', 'Sammy starts fully inside the left border at 0.28 and settles at 0.68.'),
    ).toBe(0.28);
    expect(frameShareOf('Rosie', 'ROSIE at 0.7.')).toBe(0.7);
  });
});

describe("the share of the frame's height a shot's words give its figures (figureShare)", () => {
  // the hiking film's round 43, C2·S1: "both figures at least two-thirds of frame height", framed at 40 to 45 %
  it.each([
    [
      'Tight wide at panda eye height, both figures at least two-thirds of frame height from the first frame.',
      2 / 3,
    ],
    ['Locked wide, pushed in so both pandas read at about half frame height in the lower two-thirds.', 1 / 2],
    ['Sammy whole-figure at frame LEFT occupying at least HALF of frame height.', 1 / 2],
    ['Both fully inside frame head to boots at roughly two-thirds frame height.', 2 / 3],
    ['The pair at three-quarters of the frame height.', 3 / 4],
    ['Both figures at 0.6 of frame height.', 0.6],
    // said of no figure, or of no height
    ['The post reaches half frame height.', null],
    ['Both figures in the lower two-thirds of the frame.', null],
    ['Wide of the meadow.', null],
  ])('%s', (words, share) => {
    const got = figureShare(words, ['Sammy', 'Rosie']);
    if (share === null) expect(got).toBeNull();
    else expect(got).toBeCloseTo(share, 6);
  });
});

describe("where a shot's words put one of its cast across the frame at its start and its end (frameSharesOf)", () => {
  // the hiking film's round 43, C1·S5: Sammy's walk from 0.28 to 0.68 in the words went from 0.25 to 0.90 of the frame
  const S5 =
    'Rosie boots-planted on the far grass line at 0.60, a full body width right of the post. Sammy starts fully ' +
    'inside the left border at 0.28 on a near line, low enough in frame that his head passes below Rosie’s boots ' +
    'line, and settles boots-planted at 0.68 with a full body-width margin inside the right border.';
  it('reads where one starts and where it settles, in the sentences that name it', () => {
    expect(frameSharesOf('Sammy', S5, ['Rosie'])).toEqual({ start: 0.28, end: 0.68 });
    // a possessive names no one: Sammy's end is not Rosie's
    expect(frameSharesOf('Rosie', S5, ['Sammy'])).toEqual({ start: 0.6, end: null });
  });
  it.each([
    ['Rosie holds centre-right at 0.62 on the far grass line.', { start: 0.62, end: null }],
    ['Rosie walks in and stops at 0.4, a body width from the post.', { start: null, end: 0.4 }],
    ['Rosie arrives at .7.', { start: null, end: 0.7 }],
    ['Rosie comes to a full stop at 0.35.', { start: null, end: 0.35 }],
    ['Rosie walks to the post at 0.5 m from it and turns at 0.4 s.', { start: null, end: null }],
    ['Rosie waits. The post holds centre-left at 0.45.', { start: null, end: null }],
    // another of the cast named in the sentence: its share is its own
    ['Rosie stands left of frame; Sammy at 0.7.', { start: null, end: null }],
    ['Rosie at 0.3 and Sammy at 0.7.', { start: 0.3, end: null }],
    // a part of the way across (round 52's C2·S3, "Rosie stops at LEFT OF CENTRE (about one third across)")
    [
      'Rosie stops at LEFT OF CENTRE (about one third across) in clean right-side profile.',
      { start: null, end: 0.33 },
    ],
    ['Rosie holds two-thirds of the way across, facing left.', { start: 0.67, end: null }],
    ['Rosie walks in and stops halfway across.', { start: null, end: 0.5 }],
    ['Rosie settles a quarter of the way across.', { start: null, end: 0.25 }],
    // a size and a turn are no share
    ['Rosie reads about a third of frame height, three-quarters right.', { start: null, end: null }],
    // a third of the frame one stands at or reaches; not one a thing fills
    ['Rosie stands at the left third, facing right.', { start: 0.33, end: null }],
    ['Rosie walks in and settles at the right third.', { start: null, end: 0.67 }],
    ['Rosie opens at the one-third mark.', { start: 0.33, end: null }],
    ['Rosie waits while the hero trunk fills the right third.', { start: null, end: null }],
  ])('%s', (words, shares) => {
    expect(frameSharesOf('Rosie', words, ['Sammy'])).toEqual(shares);
  });

  it('reads where one alone in the shot ends in the sentences that name nobody, not where they start', () => {
    // round 72's C2·S3: "Then two short strides frame right, settling at the right third", read as no end: "Rosie's
    // two strides to the right third never happen"
    const words =
      'Rosie halted at exactly one third across in clean RIGHT-side profile.\n' +
      'Open halted at the one-third mark, post shaft at 0.40. Then two short strides frame right, settling at the right third.';
    expect(frameSharesOf('Rosie', words, ['Sammy'], true)).toEqual({ start: 0.33, end: 0.67 });
    // not alone: they are nobody's
    expect(frameSharesOf('Rosie', words, ['Sammy'])).toEqual({ start: 0.33, end: null });
    // a sentence naming another is not hers
    expect(frameSharesOf('Rosie', 'Rosie waits. Sammy settles at the right third.', ['Sammy'], true)).toEqual(
      {
        start: null,
        end: null,
      },
    );
  });
});

describe("a shot's words making its push or pull shallow (moveAmount)", () => {
  // the hiking film's round 30, C2·S6: "The very shallow pull-out keeps both figures at least half the frame height"
  it.each([
    [
      'The very shallow pull-out keeps both figures at least half the frame height.',
      MOVE_VERY_SHALLOW_AMOUNT,
    ],
    ['Head and both boots inside frame throughout a shallow push.', MOVE_SHALLOW_AMOUNT],
    ['A slight push-in on her face.', MOVE_SHALLOW_AMOUNT],
    ['An extremely subtle dolly-in.', MOVE_VERY_SHALLOW_AMOUNT],
    [
      'The pull-out is very shallow: both figures remain at least half the frame height.',
      MOVE_VERY_SHALLOW_AMOUNT,
    ],
    ['The push-in stays slight.', MOVE_SHALLOW_AMOUNT],
    // round 33: "The pull-out is barely a move"
    [
      'The pull-out is barely a move: both figures stay at least half the frame height in the last frame.',
      MOVE_VERY_SHALLOW_AMOUNT,
    ],
    ['The push hardly moves, a breath closer.', MOVE_VERY_SHALLOW_AMOUNT],
    // round 35, C2·S6: "locked or barely pulling", pulled out 1.5 times to a wide
    [
      'Full-figure medium, 32 mm, locked or barely pulling: both figures at least half the frame height.',
      MOVE_VERY_SHALLOW_AMOUNT,
    ],
    ['The camera, hardly pushing in, holds his face.', MOVE_VERY_SHALLOW_AMOUNT],
    ['He barely moves as the camera pulls out.', null],
    ['A slow dolly right keeps pace with him.', null],
    ['The pull-out is long and slow.', null],
    ['The camera pushes in to a close-up.', null],
    ['A shallow stream runs behind them.', null],
  ])('%s', (words, amount) => {
    expect(moveAmount(words)).toBe(amount);
    expect(moveAmount('A medium of Sammy.', words)).toBe(amount);
  });
});

describe("a shot's words keeping its pair at one depth (sameDepthAsked)", () => {
  // the hiking film's round 31, C2·S7 and C3·S7: "at EXACTLY the same distance from the lens", "at the SAME depth
  // and scale"
  it.each([
    ['Rosie frame left and Sammy frame right at EXACTLY the same distance from the lens.', true],
    ['Rosie planted on that same far gravel at frame right at the SAME depth and scale.', true],
    ['The planned same-depth, same-size two-shot.', true],
    ['Identical figure height, boot lines at the same frame height.', true],
    ['Both at an equal distance to the camera.', true],
    ['They are not the same depth: Rosie stands well behind him.', false],
    ['Sammy walks the same path as before.', false],
    ['A two-shot of the pair.', false],
  ])('%s', (words, asked) => {
    expect(sameDepthAsked(words)).toBe(asked);
    expect(sameDepthAsked('A medium two-shot.', words)).toBe(asked);
  });
});

describe("a shot's words keeping its pair at one size in the frame (sameSizeAsked)", () => {
  // the hiking film's round 54, C3·S7 and C3·S8: "at the SAME camera depth and SAME rendered scale", "at the SAME
  // camera depth and the SAME rendered head size"
  it.each([
    ['Rosie inside the right third at the SAME camera depth and SAME rendered scale.', true],
    [
      'Sammy frame LEFT and Rosie frame RIGHT at the SAME camera depth and the SAME rendered head size.',
      true,
    ],
    ['Rosie planted on that same far gravel at frame right at the SAME depth and scale.', true],
    ['The planned same-depth, same-size two-shot.', true],
    ['Identical figure height, boot lines at the same frame height.', true],
    ['Both at an equal distance to the camera.', false],
    ['They are not the same size: Rosie stands well behind him.', false],
    ['Sammy walks the same path as before.', false],
  ])('%s', (words, asked) => {
    expect(sameSizeAsked(words)).toBe(asked);
    expect(sameSizeAsked('A medium two-shot.', words)).toBe(asked);
  });
});

describe("a shot's words keeping one of its cast at most a share of another's height (sizesAtMost)", () => {
  // rounds 53 to 55, C1·S1: "Rosie … reading no more than three-quarters of Sammy's height"
  it.each([
    [
      "Rosie on the far grass line three body depths behind the post at 0.66, her boots line visibly higher in frame than Sammy's, reading no more than three-quarters of Sammy's height, three-quarters left toward Sammy.",
      [{ who: 'Rosie', of: 'Sammy', share: 0.75 }],
    ],
    ['Rosie stands far back, at most half the size of Sammy.', [{ who: 'Rosie', of: 'Sammy', share: 0.5 }]],
    ["Rosie no larger than 60 % of Sammy's on-screen height.", [{ who: 'Rosie', of: 'Sammy', share: 0.6 }]],
    ['Sammy reading clearly larger than Rosie.', []],
    ["Rosie no more than twice Sammy's height.", []],
    ["Rosie at most 100 % of Sammy's height.", []],
  ])('%s', (words, out) => {
    expect(sizesAtMost(words, '', ['Sammy', 'Rosie'])).toEqual(out);
    expect(sizesAtMost('A two-shot.', words, ['Sammy', 'Rosie'])).toEqual(out);
  });
});

describe("a shot's words opening its faces to the camera (opensToCamera: a pair opens further)", () => {
  // the hiking film's round 30, C3·S8: "his face three-quarter OPEN TO CAMERA"
  it.each([
    ['Sammy frame left with his face three-quarter OPEN TO CAMERA, paws low.', true],
    ['Both faces cheated open to the lens.', true],
    ['Rosie turns three-quarters to camera.', true],
    ['Her face opened toward the camera as she speaks.', true],
    // round 55's C3·S2 and S6
    ['HEAD rotated back toward the lens so the face is three-quarter OPEN with both eyes readable.', true],
    ['Her head turned back toward the downstream lens, eyeline off-screen left.', true],
    ['Body three-quarter frame LEFT and face three-quarter OPEN throughout, eyeline off-screen LEFT.', true],
    ['Sammy turned so both eyes read clearly, both eyes visible.', true],
    ['Rosie, body and face three-quarters toward lens-LEFT and Sammy.', false],
    ['Her head turned toward the lens-left post.', false],
    ['His face three-quarter open toward frame left.', false],
    ['The lens opens on the far bank.', false],
    ['Two profiles nose to nose.', false],
  ])('%s', (words, open) => {
    expect(opensToCamera(words)).toBe(open);
    expect(opensToCamera('A two-shot.', words)).toBe(open);
  });
});

describe("a shot's words leaning one of the cast in by name (leanedInBy: a hand held out leans so)", () => {
  // the hiking film's round 29, C2·S5: "Rosie leans in close with bent elbow and open palm at his seated chest height"
  const names = ['Sammy', 'Rosie'];
  it.each([
    [
      'Rosie leans in close with bent elbow and open palm at his seated chest height.',
      { Rosie: LEANED_IN_DEG },
    ],
    [
      'Rosie at frame left turned three-quarters right and leaned in, near shoulder almost touching his.',
      { Rosie: LEANED_IN_DEG },
    ],
    ['Sammy, on the root, watches as Rosie leans in about 12 degrees.', { Rosie: 12 }],
    ['Sammy leans into the bark; Rosie waits.', { Sammy: LEANED_IN_DEG }],
    ['Rosie never leans in. Sammy sits back.', {}],
    ['Rosie stands upright beside the root.', {}],
  ])('%s', (words, who) => {
    expect(Object.fromEntries(leanedInBy('A medium of the pair.', words, names))).toEqual(who);
  });
});

describe("a shot's words aiming one's eyes at another of the cast (eyelinesOf)", () => {
  // the hiking film's round 45, C3·S3: "eyeline off-screen left to Sammy", blocked looking ahead, "eyeline goes to the
  // lens"
  const cast = ['Sammy', 'Rosie'];
  it.each([
    [
      'Then rotate WHOLE body to three-quarter facing frame LEFT, chin level, eyeline off-screen left to Sammy',
      ['Rosie'],
      { Rosie: 'Sammy' },
    ],
    [
      'Rosie holds centre-right, chin lifted, eyes off frame right after Sammy.',
      ['Rosie'],
      { Rosie: 'Sammy' },
    ],
    [
      'Rosie freezes mid-step, chest and eyes three-quarters right at Sammy.',
      ['Sammy', 'Rosie'],
      { Rosie: 'Sammy' },
    ],
    ['Sammy answers, his eyeline held on Rosie at frame right.', ['Sammy', 'Rosie'], { Sammy: 'Rosie' }],
    ["Rosie framed head to chest, eyes level with Sammy's near eye.", ['Sammy', 'Rosie'], {}],
    ["Rosie looks into Sammy's near eyeline at frame left.", ['Sammy', 'Rosie'], {}],
    ['Sammy, eyes off the lens, looks down at the water.', ['Sammy'], {}],
  ])('%s', (words, lookers, eyes) => {
    expect(Object.fromEntries(eyelinesOf(words, '', cast, lookers))).toEqual(eyes);
  });
});

describe("a shot's words keeping two of its cast a number of widths apart (pairGap)", () => {
  // the hiking film's round 45: C2·S7 walked two body-widths apart, C3·S8's heads two to three head-widths
  it.each([
    [
      'with only HALF a body-width of clear air between silhouettes and a body-width of margin from each frame edge',
      { unit: 'body', count: 0.5 },
    ],
    ['heads exactly ONE head-width apart on the SAME horizontal level', { unit: 'head', count: 1 }],
    ['They stand a body width of space between them.', { unit: 'body', count: 1 }],
    ['Two head widths apart, both facing the lens.', { unit: 'head', count: 2 }],
    ['the pair 1.5 body-widths apart', { unit: 'body', count: 1.5 }],
    ['a body-width of margin from each frame edge', null],
    ["a head's width of headroom above both at the tightest point", null],
    ['with a body width of grass between post and Rosie', null],
  ])('%s', (words, gap) => {
    expect(pairGap(words)).toEqual(gap);
  });
});

describe("a shot's words keeping its walks at one size in the frame (steadyWalkAsked)", () => {
  // the hiking film's round 45, C1·S5: "three long strides in true right profile parallel to the sensor at constant
  // scale", the walk coming 1.2 m nearer the camera
  it.each([
    ['Sammy takes three long strides in true right profile parallel to the sensor at constant scale.', true],
    [
      'Sammy takes two long strides toward frame right on the near line at constant scale, never turning back.',
      true,
    ],
    ['She walks parallel to the lens.', true],
    ['They cross the frame at a constant size.', true],
    ['Sammy walks toward the camera, growing in the frame.', false],
    ['The rails run parallel to the deck.', false],
    ['The walk is not at constant scale: he comes at the lens.', false],
  ])('%s', (words, asked) => {
    expect(steadyWalkAsked(words)).toBe(asked);
  });
});

describe("a shot's words standing its camera where another shot's stands (cameraMatchOf)", () => {
  // the hiking film's round 26 and 27, C1·S7: "S7 is not the S2 camera"
  it.each([
    [
      'Wide, 24 mm, locked at the EXACT meadow-side position, height and lens of S2 so the sign reads at the same scale.',
      2,
    ],
    ['Medium from the same camera position as C1·S3, a touch tighter.', 3],
    ['The identical set-up as S1, now empty.', 1],
    ['Medium close, meadow-side camera on the same side of the axis as S5.', null],
    ['Wide from the fern bank, the same pines behind them as S2.', null],
    // round 37, C1·S5: "S5 is not at S2's camera slot"
    ["Locked medium-wide, 35 mm, panda eye height, meadow-side camera at S2's exact position and height.", 2],
    ['Lock S7 to S2\u2019s slot so the three wides cut as one.', 2],
    ["Tighter, from C1·S3's camera position.", 3],
    ["S2's camera pushes in; this one holds.", null],
    ["Rosie stands at S2's left mark, facing frame right.", null],
  ])('%s', (words, n) => {
    expect(cameraMatchOf(words)).toBe(n);
  });
});

describe("a shot's words opening it on the last frame of another (opensOnLastOf)", () => {
  // the hiking film's round 46, C2·S6: "S6 opens much wider from a different height"
  it.each([
    [
      "Full-figure medium from the fern-bank side, 32 mm, barely pulling. First frame identical to C2·S5's last: Sammy seated on the root-base block.",
      5,
    ],
    ["Opening frame the same as S3's final frame, then a slow push.", 3],
    ['First frame matches S1\u2019s closing frame exactly.', 1],
    // a pose opened as another ended, framed anew; another frame of it; or not its last
    ['Open exactly as C2·S2 ended: paws flat on the bark, torso pitched.', null],
    ['First frame: Sammy seated on the root, as in S5.', null],
    ["First frame identical to S5's first.", null],
    ["Last frame identical to S2's last.", null],
  ])('%s', (words, n) => {
    expect(opensOnLastOf(words)).toBe(n);
    expect(opensOnLastOf('A medium.', words)).toBe(n);
  });
});

describe("a shot's words tightening its wide (tightWide: solver.ts TIGHT_SHARE)", () => {
  // the hiking film's rounds 45 and 46, C2·S1: "both figures sit small in the lower centre of a very wide frame"
  it.each([
    ['Tight wide at panda eye height, uphill frame right.', true],
    ['A tighter extreme wide of the valley.', true],
    ['TIGHT-WIDE two-shot by the pine.', true],
    ['Wide at panda eye height, a tight cluster of pines behind.', false],
    ['Tight shot of the kite string.', false],
    ['Wide: they hold each other tight.', false],
  ])('%s', (words, tight) => {
    expect(tightWide(words)).toBe(tight);
  });
});

describe("a shot's camera words standing it low (lowCameraAsked)", () => {
  // the hiking film's round 72, C2·S7: "dropped to knee height", staged at 1.5 m, "The camera also reads at standing
  // height, not the planned knee height"
  it.each([
    [
      'Wide full-figure two-shot, 24 mm, tracking follow from the fern-bank side swung 40 degrees further up-trail than C2·S6 and dropped to knee height, figures filling half of frame height.',
      true,
    ],
    ['Low-angle medium, 35 mm, looking up at Sammy on the rock.', true],
    ['Locked wide with the camera at ground level beside the stream.', true],
    ['Full-figure medium, 32 mm, camera low enough that both pairs of boots are inside frame.', true],
    ['A knee-high tracking shot beside the walkers.', true],
    ['Locked medium, 50 mm, panda eye height.', false],
    ['Medium two-shot, 50 mm. Her open paw held at knee height, palm up.', false],
    ['Medium two-shot, her open paw held low at knee height.', false],
    ['Wide, 24 mm, never a low angle, at standing height.', false],
    ['Sammy dropped low into a crouch by the root.', false],
  ])('%s', (words, low) => {
    expect(lowCameraAsked(words)).toBe(low);
  });
});

describe("a shot's words keeping things out of its frame by name (keptOutNames)", () => {
  // the hiking film's rounds 45 to 47, C2·S3: "Root and boulder still in Rosie's frame"
  it.each([
    ['Only soft background trunks behind her, no root or boulder in frame.', ['root', 'boulder']],
    [
      'Only soft out-of-focus background trunks behind her — no root, boulder or foreground prop anywhere in frame.',
      ['root', 'boulder'],
    ],
    ['No root or trunk in frame.', ['root', 'trunk']],
    ['Swung clear of the bridge so no board, rail or post enters frame.', ['board', 'rail', 'post']],
    ['No stumps in the frame.', ['stump']],
    // none named
    ['Rosie at frame left, no props.', []],
    ['One step only, head and shoulders never leaving frame.', []],
  ])('%s', (words, names) => {
    expect(keptOutNames(words)).toEqual(names);
    expect(keptOutNames('A medium.', words)).toEqual(names);
  });
});

describe("a shot's words listing things out of its frame (keptOutListed)", () => {
  // the hiking film's round 53, C2·S3: "hero root, boulder and trunk out of frame"
  it.each([
    [
      'Locked medium, 50 mm, panda eye height from the fern-bank side, hero root, boulder and trunk out of frame.',
      ['root', 'boulder', 'trunk'],
    ],
    ['Over-the-shoulder close: post, plank and trail pad outside every border.', ['post', 'plank', 'pad']],
    ['Medium of Rosie. The rails stay out of the frame.', ['rail']],
    // round 62's C2·S3: "Hero geometry still fills Rosie's reverse"
    [
      'Locked medium, 50 mm, camera shifted well left so the hero root, boulder and trunk are entirely OUT of frame to the right.',
      ['root', 'boulder', 'trunk'],
    ],
    ['Medium of Mira with the post and plank completely outside the frame.', ['post', 'plank']],
    // a list of no one thing, and none at all
    ['Wide, 24 mm, every prop out of frame.', []],
    ['Head and shoulders never leaving frame.', []],
  ])('%s', (words, names) => {
    expect(keptOutListed(words)).toEqual(names);
    expect(keptOutListed('A medium.', words)).toEqual(names);
  });
});

describe("the side of the frame a shot's words send an eyeline off to (eyelineSideOf)", () => {
  // the hiking film's round 48, C1·S6: "eyes off frame right after Sammy", looking where Sammy was last seen on her left
  it.each([
    ['Rosie three-quarters to frame right, chin lifted, eyes off frame right after Sammy.', 'right'],
    ['Body three-quarter frame LEFT, eyeline off-screen LEFT to Sammy.', 'left'],
    ['Her head turned back over her left shoulder, her eyeline reads frame left at Sammy.', 'left'],
    ['Rosie holds, eyeline held on Sammy at frame left for the whole shot.', 'left'],
    // none given, or not an eyeline's
    ['Rosie looks at Sammy, smiling.', null],
    ['Eyes on Sammy; the post stands at frame left.', null],
  ])('%s', (words, side) => {
    expect(eyelineSideOf(words, '', 'Sammy')).toBe(side);
    expect(eyelineSideOf('A medium.', words, 'Sammy')).toBe(side);
  });
});

describe("a shot's words framing it chest-up (chestUp: solver.ts CHEST_UP)", () => {
  // the hiking film's round 26, C3·S2 and C3·S8: "framing is waist-up, not chest-up"
  it.each([
    ['Chest-up medium close, 50 mm, camera at panda eye height on the downstream gravel.', true],
    ['Medium close two-shot framed from the chest up, heads one head-width apart.', true],
    ['A chest up single of Rosie.', true],
    ['Medium close of Rosie at the post, head and torso unobstructed.', false],
    ['Medium of Sammy, not chest-up: his raised paw in frame.', false],
    ['She lifts her chest up toward the sky.', false],
  ])('%s', (words, up) => {
    expect(chestUp(words)).toBe(up);
  });
});

describe("a shot's words placing a prop at a side of the frame (placedInFrame: a full shot frames it)", () => {
  // the hiking film's rounds 26 to 35, C1·S5: "The signpost holds a fixed position at the left border"
  it.each([
    [
      'The signpost holds a fixed position at the left border with its blank plank pointing frame right.',
      true,
    ],
    ['Sign at frame left, plank pointing right.', true],
    ['The sign stands to the right of frame, behind Rosie.', true],
    // another sentence's side, a side nowhere, a side too far on
    ['Rosie walks past the sign. She stops at the left border.', false],
    ['Rosie stands by the sign, looking up at the pines.', false],
    [
      'The sign, its post weathered and grey and its plank blank and pointing up the trail, at frame left.',
      false,
    ],
  ])('%s', (words, placed) => {
    expect(placedInFrame('Wooden Trail Sign', words)).toBe(placed);
    expect(placedInFrame('Wooden Trail Sign', 'A medium.', words)).toBe(placed);
  });
});

describe("a shot's words pulling its camera back so a thing stands at a side of the frame (pulledBackFor)", () => {
  // the hiking film's rounds 68 and 69, C1·S6, a medium framed on Rosie alone: "S6 has no sign in frame"
  const S6 =
    "Locked medium, 50 mm, meadow-side camera swung left and pulled back so the post's upper shaft and the near end of the blank plank sit clearly inside the LEFT border in every frame, plank pointing frame right.";
  it.each([
    [S6, 'plank', true],
    [S6, 'Wooden Trail Sign', false],
    [
      'The camera eases out until the whole sign stands at frame left, Rosie centre-right.',
      'Wooden Trail Sign',
      true,
    ],
    ['Camera stepped back 0.5 m so the signpost sits at the left border.', 'Wooden Trail Sign', true],
    // a side without a pull back, or in another sentence; a pull back for something else
    ['Medium two-shot, the plank pointing frame right.', 'plank', false],
    ['The camera pulled back. The plank sits inside the left border.', 'plank', false],
    ['Camera pulled back so Rosie sits at frame right.', 'plank', false],
  ])('%s (%s)', (words, name, pulled) => {
    expect(pulledBackFor(name, words)).toBe(pulled);
    expect(pulledBackFor(name, 'A medium.', words)).toBe(pulled);
  });
});

describe("a shot's words laying a cheek on what one holds (cheekLaid: a hug's head on its side)", () => {
  // the hiking film's round 35, C2·S2: "chest and LEFT CHEEK flat on the bark"
  it.each([
    ['Sammy centre-right with chest and LEFT CHEEK flat on the body-width trunk.', 'left'],
    ['Her right cheek pressed against the post, eyes closed.', 'right'],
    ['He hugs the pine, cheek to the bark.', 'either'],
    // refused, or lifted off it
    ['Staged upright: No cheek on the bark, no arms wrapped.', null],
    ['On the last third his cheek lifts off the bark and his head turns.', null],
    ['Rosie smiles, her cheeks round.', null],
  ])('%s', (words, cheek) => {
    expect(cheekLaid(words)).toBe(cheek);
    expect(cheekLaid('A medium.', words)).toBe(cheek);
  });
});

describe("a shot's words holding a contact to its end (contactHeld)", () => {
  // the hiking film's round 61, C2·S5: "Contact holds unchanged to the final beat", the offered paw let go at 1 s
  it.each([
    [
      'his near left paw closes inside her palm in the first third. Contact holds unchanged to the final beat.',
      true,
    ],
    ['Joined paws held in clear air to the last frame.', true],
    ['She keeps the grip until the end of the shot.', true],
    ['The clasp stays locked through the final frame.', true],
    // round 65's: the kneel at 1.1 s let the offered paw go, "The clasp never closes"
    [
      "In the first second Sammy's near left paw lifts off his knee and closes into her palm; both elbows stay visibly bent and the joined paws hold in clear air between their chests through middle and final frames.",
      true,
    ],
    ['The clasp holds through the middle and the last frames.', true],
    ['Joined paws stay clasped at chest height until both are standing by the middle frame.', false],
    ['Joined paws held, then let go to end the shot.', false],
    ['In the last second both release and turn up-trail.', false],
    ['Rosie holds the pose to the final frame.', false],
    // round 69's C2·S5: a clasp that never lets go
    ['The joined paws never separate, never drop below chest height and never touch either torso.', true],
    ['Their clasp never breaks.', true],
    ['Their paws never touch.', false],
  ])('%s', (words, held) => {
    expect(contactHeld(words)).toBe(held);
  });
});

describe("a shot's words joining two of its cast's paws from its first frame (claspedFromFrameOne, claspHolder)", () => {
  // the hiking film's round 69, C2·S5 and C2·S6: blocked kneeling and seated with no hand held out, "The clasp of paws
  // never happens"
  const S5 =
    "Sammy seated on the flat root-base frame right. Rosie frame left down on ONE KNEE, turned three-quarters right, her front boot a hand's width from his near boot. Her right elbow bent 90 with an open palm-up paw at his seated CHEST height, his near left paw closed IN her palm at frame one, both elbows visibly bent, joined paws in clear air between their chests touching neither torso.";
  const S6 =
    "First frame identical to C2·S5's last: Sammy seated on the root-base frame right, Rosie frame left in a grounded kneel on open dirt clear of the root, torsos 0.35 m apart, his left paw closed in her right paw at his seated chest height, both elbows bent 90.";
  it.each([
    [S5, true],
    [S6, true],
    ['Frame one: paws already clasped in clear air between their chests at his seated chest height.', true],
    ['They stand hand in hand from the first frame.', true],
    ["Sammy's paw already rests in Rosie's palm.", true],
    ["Sammy's paw already resting in Rosie's palm.", true],
    // not from the first frame, or refused
    ['In the first second his paw closes into her palm; the joined paws hold to the last frame.', false],
    ['Frame one: Rosie offers her palm, the paws not yet joined.', false],
    ['First frame: they stand apart, never hand in hand.', false],
    ['First frame: Sammy seated, Rosie kneeling beside him.', false],
  ])('%s', (words, joined) => {
    expect(claspedFromFrameOne(words)).toBe(joined);
    expect(claspedFromFrameOne('A medium.', words)).toBe(joined);
  });
  it.each([
    [S5, 'Rosie'],
    [S6, 'Rosie'],
    ["Rosie kneels. Frame one: Sammy's paw already resting in Rosie's palm.", 'Rosie'],
    ["Frame one: Rosie's paw already resting in Sammy's paw.", 'Sammy'],
    ['Frame one: paws already clasped between them.', null],
  ])('%s', (words, holder) => {
    expect(claspHolder(words, '', ['Sammy', 'Rosie'])).toBe(holder);
  });
});

describe("a shot's words asking a prop whole (askedWhole: the shot frames it whole)", () => {
  // the hiking film's round 24, C1·S1: "the post runs off the top edge of all three frames"
  it.each([
    [
      'Medium-WIDE two-shot, raised so the ENTIRE sign — post top and blank plank — sits at frame centre.',
      true,
    ],
    [
      'Tilted up enough that the whole Wooden Trail Sign including the top of its post sits at frame CENTRE.',
      true,
    ],
    ['The complete signpost? no: the full sign at frame left.', true],
    ['Sammy one full step LEFT of the post on the left third.', false],
    ['The dirt trail runs the whole width of the frame.', false],
    ['Sign at frame left, plank pointing right.', false],
  ])('%s', (words, whole) => {
    expect(askedWhole('Wooden Trail Sign', words)).toBe(whole);
  });
  // the hiking film's round 60, C3·S4 and S7: "lens tilted down 25° so the whole near rail sits below both figures'
  // boots", its footbridge framed whole for it, "framed as a wide … both figures small and far apart"
  it.each([
    ["Lens tilted down 25° so the whole near rail sits below both figures' boots in every frame.", false],
    [
      'Tilted down 28° so the whole near rail projects across the very bottom of frame below his boots.',
      false,
    ],
    ['The whole near rail in frame, Sammy beside it.', true],
    ["The whole rail below the post; Sammy's boots on the gravel.", true],
  ])('%s', (words, whole) => {
    expect(askedWhole('rail', words)).toBe(whole);
  });
});
