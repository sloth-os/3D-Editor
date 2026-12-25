import type { FilmCall } from './calls';

/*
 * Films of about a minute to begin with (film.quickstart): each an original story with its script, the people who
 * play it and the places it plays in, chosen so that the script can be acted, lit and heard at once.
 */

/** Who plays a role: parameters of character.create (null: only a voice), and the voice of film.role. */
export interface TemplateRole {
  character: Record<string, unknown> | null;
  voice?: string;
  notes: string;
}

export interface TemplateScene {
  /** Parameters of set.create; a scene number: it plays in the set of that scene. */
  set: Record<string, unknown> | string;
  mood: string;
  /** Effects of the scene (fx.add), what is named in the script besides. */
  effects?: readonly Record<string, unknown>[];
  /** Things the story needs (set.prop), each on top of the first thing of the set called so. */
  props?: readonly { on: string; prop: Record<string, unknown> }[];
}

export interface FilmTemplate {
  id: string;
  label: string;
  genre: string;
  logline: string;
  script: string;
  cast: Readonly<Record<string, TemplateRole>>;
  /** By the number of the script scene. */
  scenes: Readonly<Record<string, TemplateScene>>;
  /** A look of look.apply_preset, and how it is cut (film.shots_from_script). */
  look: string;
  style: 'CLASSIC' | 'LYRICAL' | 'DYNAMIC' | 'COMEDY' | 'SUSPENSE';
  music?: FilmCall['params'];
  /** How its last shot ends (film.transition). */
  ending?: FilmCall['params'];
}

const GRUM = `INT. BEDROOM - NIGHT

PIM (8) sits on the bed. GRUM, a small round monster, stands by the door.

GRUM
Boo.

PIM
Hello, Grum. You are late tonight.

GRUM
(sad)
It is dark out there. I do not like the dark.

PIM
But you are a monster!

GRUM
A monster with good eyes. I see everything that is not there.

Pim stands up. He walks to Grum and takes his hand.

PIM
Then we will go and look at it together.

EXT. MEADOW - NIGHT

PIM and GRUM stand under the old oak. Fireflies drift around them.

GRUM
(whispering)
Who left all these lights on?

PIM
Somebody who does not like the dark either.

Grum smiles.

GRUM
Can we stay a little?

Pim and Grum sit down.

> THE END <
`;

const TOLL = `EXT. OLD STONE BRIDGE - MORNING

A river winds through a green valley. FINN, a fox, stands on the bridge.

RUTH (30), a knight, walks to Finn.

FINN
Halt! Nobody crosses my bridge without paying.

RUTH
I have no gold. Dragons pay badly.

FINN
Then pay with a story. A true one.

Ruth looks at the river. She sighs.

RUTH
Once there was a knight who was afraid of bridges.

FINN
How silly. And what did she do?

RUTH
(quietly)
She asked a fox to walk beside her.

Finn looks at Ruth. He smiles.

FINN
That is the best price I ever heard.

EXT. CASTLE ON THE HILL - SUNSET

Ruth and Finn walk to the gate.

FINN
Are there really dragons in there?

RUTH
Only one. She bakes on Sundays.

Finn laughs.

> THE END <
`;

const GREEN = `INT. SPACESHIP BRIDGE - NIGHT

Stars before a wide window. ZURI (35) stands at the consoles.

SHIP (V.O.)
Good morning, Zuri. This is day four hundred.

ZURI
(tired)
Is anybody out there?

SHIP (V.O.)
Nobody yet. But the laboratory reports something green.

ZURI
Green? Nothing here is green.

INT. LABORATORY - CONTINUOUS

Tanks, screens, a round window full of stars.

Zuri runs to the table and looks at a tiny plant.

She gasps.

ZURI
(whispering)
Hello, you.

SHIP (V.O.)
Shall I write it down as cargo?

Zuri smiles.

ZURI
No. Write it down as crew.

> THE END <
`;

const TUNE = `EXT. SIDE STREET - NIGHT

Rain falls on an empty street. VOSS (50), a detective, stands under a street lamp.

MILES (25), a musician, runs to Voss.

MILES
Detective! Somebody has stolen my song!

VOSS
How does it go?

MILES
That is the trouble. I do not remember.

Voss looks at the houses. He raises a hand.

VOSS
Quiet. Do you hear that?

EXT. OLD QUARTER - LATER

TABS, a cat, stands on the pavement.

TABS
(singing)
La la, la la laaa.

Miles walks to Tabs.

MILES
(whispering)
That is it. That is my song.

VOSS
Do you want it back?

Miles shakes his head.

MILES
No. She sings it better.

Tabs smiles and waves.

> THE END <
`;

export const FILM_TEMPLATES: readonly FilmTemplate[] = [
  {
    id: 'cosy',
    label: 'A Light for Grum',
    genre: 'bedtime story',
    logline: 'A small monster is afraid of the dark, and a boy takes him by the hand to look at it.',
    script: GRUM,
    cast: {
      PIM: { character: { preset: 'pupil' }, voice: 'BOY', notes: 'Eight, wide awake, kind' },
      GRUM: {
        character: { preset: 'grum' },
        voice: 'CREATURE',
        notes: 'A monster who should frighten others',
      },
    },
    scenes: {
      '1': { set: { kind: 'INTERIOR', variant: 'BEDROOM' }, mood: 'tender, playful' },
      '2': {
        set: { kind: 'MEADOW', variant: 'LONE_TREE', light: 'NIGHT' },
        mood: 'wonder',
        effects: [{ preset: 'fireflies' }],
      },
    },
    look: 'storybook',
    style: 'CLASSIC',
  },
  {
    id: 'adventure',
    label: 'The Toll',
    genre: 'fairy tale, adventure',
    logline: 'A knight who is afraid of bridges meets a fox who sells the way across for a true story.',
    script: TOLL,
    cast: {
      RUTH: { character: { preset: 'knight' }, voice: 'WOMAN', notes: 'Brave, except on bridges' },
      FINN: { character: { preset: 'finn' }, voice: 'BOY', notes: 'A fox with a trade' },
    },
    scenes: {
      '1': { set: { kind: 'MOUNTAIN_VALLEY', variant: 'RIVER' }, mood: 'playful, adventurous' },
      '2': { set: { kind: 'CASTLE', variant: 'ON_THE_HILL' }, mood: 'triumphant, warm' },
    },
    look: 'sunny',
    style: 'CLASSIC',
  },
  {
    id: 'space',
    label: 'Something Green',
    genre: 'science fiction',
    logline: 'On day four hundred of a lonely flight something begins to grow.',
    script: GREEN,
    cast: {
      ZURI: { character: { preset: 'astronaut' }, voice: 'WARM_WOMAN', notes: 'Alone for four hundred days' },
      SHIP: { character: null, voice: 'NARRATOR', notes: 'The voice of the ship: polite, curious' },
    },
    scenes: {
      '1': { set: { kind: 'SPACE', variant: 'BRIDGE' }, mood: 'mysterious, lonely' },
      '2': {
        set: { kind: 'SPACE', variant: 'LABORATORY' },
        mood: 'wonder',
        props: [
          {
            on: 'table',
            prop: {
              ...{ model: 'potted_plant', name: 'Plant', params: { height: 0.3, form: 'SMALL' } },
              colors: { leaf_b: '#4fc24a' },
            },
          },
        ],
      },
    },
    look: 'teal_orange',
    style: 'LYRICAL',
  },
  {
    id: 'mystery',
    label: 'The Stolen Song',
    genre: 'comedy, detective story',
    logline: 'A musician has lost his song, and a detective finds who sings it now.',
    script: TUNE,
    cast: {
      VOSS: { character: { preset: 'detective' }, voice: 'DEEP_MAN', notes: 'Has heard it all' },
      MILES: { character: { preset: 'musician' }, voice: 'MAN', notes: 'In despair, and wet' },
      TABS: { character: { preset: 'tabs' }, voice: 'GIRL', notes: 'A cat with an ear for music' },
    },
    scenes: {
      '1': { set: { kind: 'CITY_STREET', variant: 'SIDE_STREET', light: 'NIGHT' }, mood: 'mysterious' },
      '2': { set: { kind: 'CITY_STREET', variant: 'OLD_QUARTER', light: 'NIGHT' }, mood: 'comic, tender' },
    },
    look: 'moonlit_night',
    style: 'CLASSIC',
    ending: { type: 'IRIS', center: 'TABS' },
  },
];

export const filmTemplate = (id: string): FilmTemplate | null =>
  FILM_TEMPLATES.find((t) => t.id === id.toLowerCase() || t.label.toLowerCase() === id.toLowerCase()) ?? null;
