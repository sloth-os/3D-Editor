import type { InstrumentName } from './instruments';
import type { ScaleName } from './theory';

/*
 * What makes a mood: its scale, pace and metre, the chords it moves through, who plays what, and how the
 * accompaniment moves. A layer joins when the music is as strong as its `from` says.
 */

export const MOODS = [
  'TENDER',
  'PLAYFUL',
  'ADVENTUROUS',
  'MYSTERIOUS',
  'SAD',
  'TENSE',
  'TRIUMPHANT',
  'EERIE',
  'DREAMY',
  'COMIC',
  'BUSY',
  'PASTORAL',
  'LULLABY',
  'CHASE',
  'WONDER',
  'ENDING',
] as const;
export type MoodName = (typeof MOODS)[number];

/** How a layer plays the chords. */
export type Pattern =
  | 'HOLD' // the chord as long as it lasts
  | 'SWELL' // the same, rising and falling
  | 'TREMBLE' // tremolo
  | 'BLOCK' // chords on the strong beats
  | 'BROKEN' // eighths up and down through the chord
  | 'RIPPLE' // the same twice as fast and wider, a harp
  | 'ROLL' // spread from below once a bar
  | 'OFFBEAT' // chords behind the beat, the bass on it
  | 'PULSE' // repeated eighths
  | 'DRIVE' // an eighth-note figure that comes back every bar
  | 'SPARK'; // single high notes now and then
export type BassPattern = 'LONG' | 'TWO' | 'PEDAL' | 'WALK' | 'DRIVE' | 'STEP';
export type DrumPattern = 'HEART' | 'MARCH' | 'BRUSH' | 'DRUMS' | 'CLOCK' | 'BELLS' | 'WOOD';

export interface Layer {
  part: InstrumentName;
  play: Pattern;
  /** Strength (0…1) from which it joins. */
  from: number;
  level?: number;
  /** Voices, and the pitches they lie between. */
  voices?: number;
  range?: readonly [number, number];
}

export interface Mood {
  about: string;
  scale: ScaleName;
  /** Beats a minute. */
  tempo: number;
  /** Beats in a bar. */
  beats: 3 | 4;
  /** Strength it plays with unless told otherwise. */
  energy: number;
  /** Four chords each: phrases that stay open and ones that come home. */
  open: readonly string[];
  home: readonly string[];
  /** What leads into an accent or an ending, and the chord the ending rests on. */
  lead: string;
  rest: string;
  /** Who has the melody, in turn. */
  voices: readonly InstrumentName[];
  /** Where the melody lies: its lowest pitch, about an octave and a half up from there. */
  low: number;
  /** Notes of the melody: long and few (0) … quick and many (1); and how short they are played. */
  busy: number;
  short: number;
  /** Second line, a bass, drums. */
  counter?: InstrumentName;
  bass: { part: InstrumentName; play: BassPattern; from: number; level?: number };
  drums?: { play: DrumPattern; from: number };
  layers: readonly Layer[];
  /** Eighths long and short (0 even … 1 as triplets). */
  swing?: number;
  /** Freedom of the timing: 0 a machine, 1 a singer. */
  free: number;
}

export const MOOD_DATA: Readonly<Record<MoodName, Mood>> = {
  TENDER: {
    about: 'close and warm: piano, strings, a cello',
    scale: 'major',
    tempo: 76,
    beats: 4,
    energy: 0.4,
    open: ['I vi IV V', 'I iii IV Vsus4', 'I V/3 vi IV', 'vi IV I/3 V'],
    home: ['IV V vi I', 'ii V I/3 I', 'IV I/3 ii7 I', 'vi ii V I'],
    lead: 'V7',
    rest: 'Iadd9',
    voices: ['PIANO', 'CELLO', 'FLUTE'],
    low: 64,
    busy: 0.35,
    short: 0,
    counter: 'CELLO',
    bass: { part: 'PIANO', play: 'LONG', from: 0 },
    layers: [
      { part: 'PIANO', play: 'BROKEN', from: 0, level: 0.75, range: [50, 69] },
      { part: 'STRINGS', play: 'SWELL', from: 0.35, voices: 4, range: [52, 74] },
      { part: 'BASSES', play: 'HOLD', from: 0.55, voices: 1, range: [31, 43] },
    ],
    free: 0.8,
  },
  PLAYFUL: {
    about: 'light on its feet: clarinet, pizzicato, marimba',
    scale: 'major',
    tempo: 112,
    beats: 4,
    energy: 0.5,
    open: ['I vi ii V', 'I IV I V', 'I I/3 IV V', 'I bVII IV V'],
    home: ['I vi ii I', 'IV V I I', 'ii V I I', 'I IV V I'],
    lead: 'V7',
    rest: 'I6',
    voices: ['CLARINET', 'MARIMBA', 'FLUTE'],
    low: 67,
    busy: 0.75,
    short: 0.55,
    counter: 'CLARINET',
    bass: { part: 'PIZZICATO', play: 'TWO', from: 0 },
    drums: { play: 'BRUSH', from: 0.5 },
    layers: [
      { part: 'PIZZICATO', play: 'OFFBEAT', from: 0, voices: 3, range: [55, 72] },
      { part: 'MARIMBA', play: 'BROKEN', from: 0.6, level: 0.6, range: [60, 79] },
    ],
    swing: 0.15,
    free: 0.35,
  },
  ADVENTUROUS: {
    about: 'setting out: horns, driving strings, drums',
    scale: 'mixolydian',
    tempo: 124,
    beats: 4,
    energy: 0.7,
    open: ['I bVII IV V', 'I IV bVII IV', 'I V vi IV', 'I bIII IV V'],
    home: ['IV V I I', 'bVI bVII I I', 'IV bVII I I', 'vi IV V I'],
    lead: 'V',
    rest: 'I',
    voices: ['HORN', 'STRINGS', 'HORN'],
    low: 60,
    busy: 0.55,
    short: 0.1,
    counter: 'CELLO',
    bass: { part: 'BASSES', play: 'DRIVE', from: 0 },
    drums: { play: 'DRUMS', from: 0.45 },
    layers: [
      { part: 'SPICCATO', play: 'DRIVE', from: 0, voices: 3, range: [52, 74] },
      { part: 'BRASS', play: 'HOLD', from: 0.65, voices: 3, range: [48, 67] },
      { part: 'STRINGS', play: 'HOLD', from: 0.5, voices: 3, range: [62, 82], level: 0.8 },
    ],
    free: 0.15,
  },
  MYSTERIOUS: {
    about: 'something hidden: celesta, low strings, a harp',
    scale: 'dorian',
    tempo: 80,
    beats: 4,
    energy: 0.35,
    open: ['i IV i bVII', 'i bIII IV i', 'i ii i IV', 'i v IV i'],
    home: ['i IV bVII i', 'bVI bVII i i', 'IV v i i', 'i bIII bVII i'],
    lead: 'bVII',
    rest: 'iadd9',
    voices: ['CELESTA', 'CLARINET', 'FLUTE'],
    low: 67,
    busy: 0.4,
    short: 0,
    counter: 'CLARINET',
    bass: { part: 'BASSES', play: 'PEDAL', from: 0 },
    layers: [
      { part: 'HARP', play: 'BROKEN', from: 0, level: 0.8, range: [52, 74] },
      { part: 'STRINGS', play: 'SWELL', from: 0.25, voices: 3, range: [52, 70], level: 0.8 },
      { part: 'CHOIR', play: 'HOLD', from: 0.6, voices: 3, range: [57, 74], level: 0.7 },
    ],
    free: 0.5,
  },
  SAD: {
    about: 'loss: a cello alone, piano, soft strings',
    scale: 'minor',
    tempo: 62,
    beats: 4,
    energy: 0.35,
    open: ['i bVI iv V', 'i v bVI V', 'i iv i V', 'i bIII bVI V'],
    home: ['bVI iv V i', 'iv V bVI i', 'iio V i i', 'bVI bVII i i'],
    lead: 'V7',
    rest: 'i',
    voices: ['CELLO', 'PIANO', 'CELLO'],
    low: 55,
    busy: 0.25,
    short: 0,
    counter: 'FLUTE',
    bass: { part: 'PIANO', play: 'LONG', from: 0 },
    layers: [
      { part: 'PIANO', play: 'BLOCK', from: 0, voices: 3, level: 0.7, range: [52, 69] },
      { part: 'STRINGS', play: 'SWELL', from: 0.3, voices: 4, range: [50, 72] },
      { part: 'BASSES', play: 'HOLD', from: 0.55, voices: 1, range: [29, 41] },
    ],
    free: 0.9,
  },
  TENSE: {
    about: 'danger waits: low strings, a pulse, tremolo',
    scale: 'minor',
    tempo: 96,
    beats: 4,
    energy: 0.5,
    open: ['i i bVI V', 'i iv i V', 'i bII i V', 'i i iv bVI'],
    home: ['i bVI iv i', 'bVI bVII i i', 'iv bII i i', 'i iv V i'],
    lead: 'V',
    rest: 'i5',
    voices: ['CELLO', 'HORN', 'CELLO'],
    low: 48,
    busy: 0.2,
    short: 0,
    bass: { part: 'BASSES', play: 'PEDAL', from: 0 },
    drums: { play: 'HEART', from: 0.4 },
    layers: [
      { part: 'STRINGS', play: 'TREMBLE', from: 0.25, voices: 3, range: [48, 66], level: 0.75 },
      { part: 'SPICCATO', play: 'PULSE', from: 0.55, voices: 2, range: [45, 62] },
      { part: 'BRASS', play: 'SWELL', from: 0.75, voices: 3, range: [43, 60] },
    ],
    free: 0.1,
  },
  TRIUMPHANT: {
    about: 'it is done: brass, full strings, choir, drums',
    scale: 'major',
    tempo: 100,
    beats: 4,
    energy: 0.9,
    open: ['I V vi IV', 'I IV vi V', 'I V/3 IV V', 'I bVII IV V'],
    home: ['IV V I I', 'bVI bVII I I', 'IV I/5 V I', 'vi IV V I'],
    lead: 'V7',
    rest: 'I',
    voices: ['HORN', 'STRINGS', 'HORN'],
    low: 62,
    busy: 0.45,
    short: 0,
    counter: 'CELLO',
    bass: { part: 'BASSES', play: 'TWO', from: 0 },
    drums: { play: 'MARCH', from: 0.4 },
    layers: [
      { part: 'STRINGS', play: 'HOLD', from: 0, voices: 4, range: [55, 79] },
      { part: 'BRASS', play: 'BLOCK', from: 0.5, voices: 3, range: [50, 67] },
      { part: 'CHOIR', play: 'HOLD', from: 0.7, voices: 4, range: [57, 77], level: 0.85 },
      { part: 'SPICCATO', play: 'PULSE', from: 0.6, voices: 2, range: [62, 79], level: 0.7 },
    ],
    free: 0.2,
  },
  EERIE: {
    about: 'not of this world: glass, a cluster, a far voice',
    scale: 'phrygian',
    tempo: 60,
    beats: 4,
    energy: 0.3,
    open: ['i bII i bII', 'i bvi i bII', 'i bvii bII i', 'i #ivo i bII'],
    home: ['i bII bvii i', 'bII i i i', 'i bvi bII i', 'bvii bII i i'],
    lead: 'bII',
    rest: 'i5',
    voices: ['CELESTA', 'CHOIR', 'FLUTE'],
    low: 70,
    busy: 0.15,
    short: 0,
    bass: { part: 'BASSES', play: 'PEDAL', from: 0 },
    layers: [
      { part: 'GLASS', play: 'HOLD', from: 0, voices: 3, range: [67, 86], level: 0.7 },
      { part: 'STRINGS', play: 'TREMBLE', from: 0.35, voices: 3, range: [62, 80], level: 0.55 },
      { part: 'CHOIR', play: 'SWELL', from: 0.45, voices: 3, range: [55, 70], level: 0.7 },
    ],
    free: 0.6,
  },
  DREAMY: {
    about: 'half asleep: music box, soft pads, harp',
    scale: 'lydian',
    tempo: 72,
    beats: 4,
    energy: 0.3,
    open: ['Imaj7 II Imaj7 II', 'Imaj7 vi7 II iii7', 'Iadd9 iii7 IVmaj7 II', 'Imaj7 V vi7 II'],
    home: ['IVmaj7 II Imaj7 Imaj7', 'vi7 II V Iadd9', 'II iii7 Imaj7 Imaj7', 'IVmaj7 V Iadd9 Iadd9'],
    lead: 'II',
    rest: 'Imaj7',
    voices: ['MUSIC_BOX', 'FLUTE', 'CELESTA'],
    low: 74,
    busy: 0.35,
    short: 0,
    bass: { part: 'WARM', play: 'LONG', from: 0 },
    layers: [
      { part: 'WARM', play: 'HOLD', from: 0, voices: 4, range: [50, 72], level: 0.8 },
      { part: 'HARP', play: 'RIPPLE', from: 0.3, level: 0.6, range: [55, 84] },
      { part: 'CHOIR', play: 'HOLD', from: 0.55, voices: 3, range: [60, 77], level: 0.7 },
    ],
    free: 0.7,
  },
  COMIC: {
    about: 'tiptoe and stumble: clarinet, bassy pizzicato, wood blocks',
    scale: 'major',
    tempo: 120,
    beats: 4,
    energy: 0.5,
    open: ['I #io ii V', 'I VI7 II7 V7', 'I I IV #ivo', 'I vio ii V'],
    home: ['ii V I I', 'IV #ivo I/5 I', 'II7 V7 I I', 'I VI7 V7 I'],
    lead: 'V7',
    rest: 'I6',
    voices: ['CLARINET', 'PIZZICATO', 'CLARINET'],
    low: 62,
    busy: 0.7,
    short: 0.75,
    bass: { part: 'PIZZICATO', play: 'STEP', from: 0 },
    drums: { play: 'WOOD', from: 0.35 },
    layers: [
      { part: 'PIZZICATO', play: 'OFFBEAT', from: 0, voices: 3, range: [57, 74] },
      { part: 'MARIMBA', play: 'OFFBEAT', from: 0.65, voices: 2, range: [64, 81], level: 0.6 },
    ],
    swing: 0.3,
    free: 0.3,
  },
  BUSY: {
    about: 'things to do: running marimba, light strings, a shaker',
    scale: 'major',
    tempo: 132,
    beats: 4,
    energy: 0.55,
    open: ['I vi IV V', 'I IV ii V', 'I iii vi V', 'vi IV I V'],
    home: ['IV V I I', 'ii V I I', 'vi IV V I', 'IV ii V I'],
    lead: 'V',
    rest: 'Iadd9',
    voices: ['PIANO', 'MARIMBA', 'FLUTE'],
    low: 69,
    busy: 0.8,
    short: 0.4,
    bass: { part: 'BASS', play: 'TWO', from: 0 },
    drums: { play: 'CLOCK', from: 0.25 },
    layers: [
      { part: 'MARIMBA', play: 'BROKEN', from: 0, range: [55, 76], level: 0.8 },
      { part: 'SPICCATO', play: 'PULSE', from: 0.5, voices: 2, range: [60, 76], level: 0.7 },
      { part: 'STRINGS', play: 'HOLD', from: 0.7, voices: 3, range: [62, 81], level: 0.7 },
    ],
    free: 0.12,
  },
  PASTORAL: {
    about: 'open country: flute, guitar, warm strings',
    scale: 'major',
    tempo: 92,
    beats: 3,
    energy: 0.4,
    open: ['I IV I V', 'I vi IV V', 'I V/3 IV I/3', 'I ii7 IV V'],
    home: ['IV I V I', 'ii V I I', 'IV V vi I', 'I IV V I'],
    lead: 'V7',
    rest: 'Iadd9',
    voices: ['FLUTE', 'CLARINET', 'GUITAR'],
    low: 69,
    busy: 0.5,
    short: 0.05,
    counter: 'CLARINET',
    bass: { part: 'GUITAR', play: 'LONG', from: 0 },
    layers: [
      { part: 'GUITAR', play: 'BROKEN', from: 0, range: [52, 71] },
      { part: 'STRINGS', play: 'SWELL', from: 0.35, voices: 4, range: [55, 74], level: 0.8 },
      { part: 'HARP', play: 'ROLL', from: 0.6, voices: 4, range: [55, 79], level: 0.7 },
    ],
    free: 0.6,
  },
  LULLABY: {
    about: 'to sleep: music box and harp, rocking in three',
    scale: 'major',
    tempo: 84,
    beats: 3,
    energy: 0.25,
    open: ['I V/3 vi V', 'I IV I V', 'I iii IV V', 'I vi ii V'],
    home: ['IV I V I', 'ii V I I', 'IV V I I', 'vi IV V I'],
    lead: 'V7',
    rest: 'I',
    voices: ['MUSIC_BOX', 'CELESTA', 'MUSIC_BOX'],
    low: 74,
    busy: 0.4,
    short: 0,
    bass: { part: 'HARP', play: 'LONG', from: 0, level: 0.8 },
    layers: [
      { part: 'HARP', play: 'BROKEN', from: 0, level: 0.65, range: [55, 72] },
      { part: 'STRINGS', play: 'SWELL', from: 0.4, voices: 3, range: [57, 74], level: 0.6 },
    ],
    free: 0.7,
  },
  CHASE: {
    about: 'run: a racing string figure, drums, stabs',
    scale: 'minor',
    tempo: 152,
    beats: 4,
    energy: 0.8,
    open: ['i i bVI bVII', 'i bVI iv V', 'i bIII bVII IV', 'i i iv V'],
    home: ['bVI bVII i i', 'iv V i i', 'i bVII bVI i', 'iv bII V i'],
    lead: 'V',
    rest: 'i',
    voices: ['HORN', 'STRINGS', 'CELLO'],
    low: 57,
    busy: 0.4,
    short: 0.2,
    bass: { part: 'BASSES', play: 'DRIVE', from: 0 },
    drums: { play: 'DRUMS', from: 0.3 },
    layers: [
      { part: 'SPICCATO', play: 'DRIVE', from: 0, voices: 3, range: [50, 72] },
      { part: 'BRASS', play: 'BLOCK', from: 0.7, voices: 3, range: [48, 65] },
      { part: 'STRINGS', play: 'TREMBLE', from: 0.55, voices: 3, range: [60, 80], level: 0.7 },
    ],
    free: 0.05,
  },
  WONDER: {
    about: 'eyes wide open: harp, choir, strings that rise',
    scale: 'lydian',
    tempo: 84,
    beats: 4,
    energy: 0.6,
    open: ['I II vi7 V', 'Iadd9 bVImaj7 bVII I', 'I iii IVmaj7 II', 'Imaj7 V/3 vi II'],
    home: ['IV V vi Iadd9', 'bVI bVII I I', 'ii V Iadd9 I', 'IVmaj7 II Iadd9 I'],
    lead: 'Vsus4',
    rest: 'Iadd9',
    voices: ['FLUTE', 'STRINGS', 'CELESTA'],
    low: 69,
    busy: 0.4,
    short: 0,
    counter: 'HORN',
    bass: { part: 'BASSES', play: 'LONG', from: 0.15 },
    layers: [
      { part: 'HARP', play: 'RIPPLE', from: 0, range: [52, 88], level: 0.9 },
      { part: 'CHOIR', play: 'SWELL', from: 0.35, voices: 4, range: [57, 77], level: 0.8 },
      { part: 'STRINGS', play: 'SWELL', from: 0.25, voices: 4, range: [55, 79] },
      { part: 'CELESTA', play: 'SPARK', from: 0.5, range: [79, 96], level: 0.7 },
    ],
    free: 0.5,
  },
  ENDING: {
    about: 'home again: the theme slowly, piano, strings, a music box',
    scale: 'major',
    tempo: 70,
    beats: 4,
    energy: 0.4,
    open: ['I V/3 vi IV', 'I iii IV V', 'I vi IV V', 'IV I/3 ii V'],
    home: ['IV V I I', 'ii7 V I I', 'IV iv I I', 'vi IV V I'],
    lead: 'V7',
    rest: 'Iadd9',
    voices: ['PIANO', 'STRINGS', 'MUSIC_BOX'],
    low: 67,
    busy: 0.3,
    short: 0,
    counter: 'CELLO',
    bass: { part: 'PIANO', play: 'LONG', from: 0 },
    layers: [
      { part: 'PIANO', play: 'BROKEN', from: 0, level: 0.7, range: [50, 69] },
      { part: 'STRINGS', play: 'SWELL', from: 0.25, voices: 4, range: [52, 76] },
      { part: 'HORN', play: 'HOLD', from: 0.6, voices: 2, range: [50, 65], level: 0.6 },
      { part: 'BASSES', play: 'HOLD', from: 0.45, voices: 1, range: [31, 43] },
    ],
    free: 0.9,
  },
};
