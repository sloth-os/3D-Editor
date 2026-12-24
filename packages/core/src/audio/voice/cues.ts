import type { SpeechCue, SpeechWord, Viseme } from '../../doc/film-types';
import { PHONES } from './phones';
import type { SaidText } from './text';
import type { TimedLine } from './timing';

/*
 * What a face and a subtitle need of a spoken line: the shapes of the mouth and the words, with the same
 * times the voice has.
 */

const r3 = (v: number): number => Math.round(v * 1000) / 1000;
/** A pause shorter than this (seconds) leaves the mouth as it is. */
const HELD = 0.12;

export function mouthCues(line: TimedLine): SpeechCue[] {
  const out: SpeechCue[] = [{ time: 0, viseme: 'REST', strength: 0 }];
  const add = (time: number, viseme: Viseme, strength: number) => {
    const last = out[out.length - 1];
    if (last.viseme === viseme) {
      last.strength = Math.max(last.strength, r3(strength));
      return;
    }
    if (time - last.time < 0.001) out.pop();
    out.push({ time: r3(time), viseme, strength: r3(strength) });
  };
  line.segments.forEach((s, i) => {
    if (!s.phone) {
      if (i && s.seconds >= HELD) add(s.start, 'REST', 0);
      return;
    }
    const phone = PHONES[s.phone];
    if (phone.type === 'VOWEL') {
      const strength = Math.min(1, 0.22 + 0.72 * s.weight);
      add(s.start, phone.viseme, strength);
      if (phone.toViseme) add(s.start + s.seconds * 0.58, phone.toViseme, strength * 0.75);
      return;
    }
    // the mouth is ready for the vowel while the breath of an h flows
    if (phone.kind === 'BREATH') {
      const next = line.segments[i + 1];
      if (next?.phone) add(s.start, PHONES[next.phone].viseme, 0.4);
      return;
    }
    // the lips meet for as long as the closure lasts, then the breath of the p already has the next shape
    const firm = phone.viseme === 'MBP' || phone.viseme === 'FV';
    add(s.start, phone.viseme, firm ? 0.9 : 0.35 + 0.25 * s.weight);
    const next = line.segments[i + 1];
    if (firm && s.open > 0.03 && next?.phone && PHONES[next.phone].type === 'VOWEL')
      add(s.start + s.seconds - s.open, PHONES[next.phone].viseme, 0.5);
  });
  return out;
}

export function spokenWords(line: TimedLine, said: SaidText): SpeechWord[] {
  return said.tokens.flatMap((text, token) => {
    const own = line.segments.filter((s) => s.word >= 0 && said.words[s.word].token === token);
    if (!own.length) return [];
    const last = own[own.length - 1];
    return [{ text, start: r3(own[0].start), end: r3(last.start + last.seconds) }];
  });
}
