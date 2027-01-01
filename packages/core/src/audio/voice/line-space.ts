import type { StripData } from '../../doc/film-types';
import type { ScriptLine, ScriptScene } from '../../film/scenes';
import type { Delivery } from './feelings';

/*
 * Where a line comes from, by what stands in brackets round it in the script: the other end of a telephone, a
 * loudspeaker, behind a door, from afar, or out of no place at all (a narrator).
 */

const PHONE = /\b(?:(?:tele)?phone|handset|receiver|cell|on the line|voicemail|answering machine)\b/i;
const RADIO =
  /\b(?:radio|tv|television|intercom|loud ?speakers?|speakers?|walkie[- ]?talkie|megaphone|tannoy|p\.?a\.?|recording|robot voice)\b/i;
const WALL =
  /\b(?:(?:through|behind|from behind) (?:the|a) (?:\w+ )?(?:door|wall|floor|ceiling)|next door|(?:from|in) the next room|from (?:up|down)stairs|muffled)\b/i;
const AFAR = /\b(?:from afar|far (?:off|away)|in the distance|(?:from|at) a distance|distant|faint)\b/i;
const OVER = /^(?:v\.?\s?o\.?|voice[- ]?over|narrat\w*|thinking|inner voice|thought)$/i;
const OFF = /^o\.?\s?[sc]\.?$|^off(?:[- ]?screen)?$/i;

export type LineSpace = Pick<StripData, 'room' | 'lowpass'> & { gain_db: number };

/** How a line is heard, null when nothing is said of it: as its scene has it. */
export function lineSpace(
  line: Pick<ScriptLine, 'extensions' | 'parenthetical' | 'speaker'>,
  scene: Pick<ScriptScene, 'int_ext'>,
  delivery: Delivery,
): LineSpace | null {
  const told = [...line.extensions, line.parenthetical].join(' ; ');
  if (PHONE.test(told)) return { room: { type: 'PHONE', amount: 1 }, gain_db: 0 };
  if (RADIO.test(told)) return { room: { type: 'RADIO', amount: 1 }, gain_db: 0 };
  if (WALL.test(told)) return { room: { type: 'NEXT_DOOR', amount: 0.75 }, gain_db: 0 };
  const open = scene.int_ext !== 'INT';
  const off = line.extensions.some((x) => OFF.test(x.trim()));
  // who shouts and is not seen out in the open is not near
  if (AFAR.test(told) || (off && open && delivery === 'SHOUT'))
    return {
      room: { type: open ? 'OUTDOORS' : 'HALL', amount: 0.6 },
      lowpass: AFAR.test(told) ? 3200 : 4500,
      gain_db: AFAR.test(told) ? -5 : -3,
    };
  if (
    line.extensions.some((x) => OVER.test(x.trim())) ||
    /^(?:NARRATOR|NARRATION|VOICE-?OVER)$/.test(line.speaker)
  )
    return { room: null, gain_db: 0 };
  return null;
}
