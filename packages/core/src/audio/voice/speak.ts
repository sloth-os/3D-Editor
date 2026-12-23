import type { SpeechCue, SpeechWord } from '../../doc/film-types';
import { Rng } from '../../generate/random';
import { articulate, type Speaker } from './articulate';
import { babbled, babbledText } from './babble';
import { mouthCues, spokenWords } from './cues';
import { mannerOf, type Delivery, type Feeling, type Manner } from './feelings';
import { melodyOf } from './melody';
import { readLine, type SaidText } from './text';
import { timeLine, type TimedLine } from './timing';
import { soundOfTract } from './tract';

/*
 * A line of speech from its words to its samples: read (text.ts), timed (timing.ts), given a melody
 * (melody.ts), articulated (articulate.ts) and sounded (tract.ts). What is said when depends on the words
 * and the voice alone, so the cues of a mouth fit every take.
 */

/** What a line is said with. */
export interface LineOptions {
  text: string;
  style: 'SPEECH' | 'BABBLE';
  pitch: number;
  size: number;
  rate: number;
  breath: number;
  expression: number;
  rough: number;
  feeling: Feeling;
  /** How strongly it is felt, 0…1. */
  strength: number;
  delivery: Delivery;
  /** The made-up tongue of BABBLE. */
  tongue: number;
}

/** A line before it is sounded. */
export interface VoicedLine {
  seconds: number;
  said: SaidText;
  line: TimedLine;
  manner: Manner;
  cues: SpeechCue[];
  words: SpeechWord[];
}

const planned = new Map<string, VoicedLine>();

/** When everything of a line is said; the last ones asked for are kept. */
export function planLine(o: LineOptions): VoicedLine {
  const key = JSON.stringify([
    o.text,
    o.style,
    o.rate,
    o.feeling,
    o.strength,
    o.delivery,
    o.style === 'BABBLE' ? o.tongue : 0,
  ]);
  const known = planned.get(key);
  if (known) return known;
  const manner = mannerOf(o.feeling, o.strength, o.delivery);
  let said = readLine(o.text);
  if (o.style === 'BABBLE')
    said = said.words.length ? babbled(said, o.tongue) : babbledText(o.text, o.tongue);
  const line = timeLine(said, o.rate, manner);
  const made = {
    seconds: line.seconds,
    said,
    line,
    manner,
    cues: mouthCues(line),
    words: spokenWords(line, said),
  };
  planned.set(key, made);
  if (planned.size > 200) planned.delete(planned.keys().next().value!);
  return made;
}

/** The samples of a line at SOUND_RATE, not yet levelled. */
export function sayLine(o: LineOptions, rng: Rng): Float32Array {
  const plan = planLine(o);
  const speaker: Speaker = {
    pitch: o.pitch,
    size: o.size,
    breath: o.breath,
    rough: Math.min(1, o.rough + plan.manner.rough),
  };
  const melody = melodyOf(plan.line, plan.said.words, plan.manner, o.expression, rng.fork(1));
  const { tracks, hisses } = articulate(plan.line, melody, speaker, plan.manner, o.delivery, rng.fork(2));
  return soundOfTract(
    tracks,
    hisses,
    { size: o.size, rough: speaker.rough, unsteady: 1 + 0.6 * speaker.rough },
    rng.fork(3),
  );
}
