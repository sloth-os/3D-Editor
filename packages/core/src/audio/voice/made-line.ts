import type { SpeechData, VoiceSettings } from '../../doc/film-types';
import type { SceneDoc } from '../../doc/scene-doc';
import { filmBreakdown, roleVoice, spokenKey, type ScriptBreakdown } from '../../film/breakdown';
import { OperatorError } from '../../operators/context';
import { stableStringify } from '../../util/json';
import { recipeInfo } from '../generators';
import { checkSoundParams } from '../placing';
import type { VoiceLine } from './lines';
import { FELT, lineOptions, mannerOfWords, tongueOf } from './saying';
import { planLine, type LineOptions } from './speak';
import { SPEECH_SOUND } from './voices';

/* Lines the built-in voices say: kept in the project once, whoever asks for them. */

/** Keeps a spoken line in the project, or finds it there. */
export function soundOfLine(
  doc: SceneDoc,
  speaker: string,
  o: LineOptions,
  seed: number,
  name?: string,
): { id: string; speech: SpeechData; seconds: number } {
  const recipe = { generator: SPEECH_SOUND.id, params: checkSoundParams(SPEECH_SOUND, { ...o }), seed };
  const plan = planLine(o);
  const speech: SpeechData = { speaker, text: o.text, cues: plan.cues, words: plan.words };
  return { ...keepSpoken(doc, recipe, speech, name ?? titleOf(speaker, o.text)), speech };
}

export const titleOf = (speaker: string, text: string): string => {
  const short = text.replace(/\s+/g, ' ').trim();
  return `${speaker ? `${speaker}: ` : ''}${short.length > 48 ? `${short.slice(0, 46).trimEnd()}…` : short}`;
};

export function keepSpoken(
  doc: SceneDoc,
  recipe: { generator: string; params: Record<string, unknown>; seed: number },
  speech: SpeechData,
  name: string,
): { id: string; seconds: number } {
  const key = stableStringify(recipe);
  const info = recipeInfo(recipe)!;
  const same = doc
    .listSounds()
    .find(
      (s) => s.recipe && s.speech && s.speech.speaker === speech.speaker && stableStringify(s.recipe) === key,
    );
  if (same) return { id: same.id, seconds: info.seconds };
  const id = doc.addSound({
    name,
    source: 'RECIPE',
    recipe,
    duration: info.seconds,
    channels: info.channels,
    speech,
  });
  return { id, seconds: info.seconds };
}

/**
 * The voices of the people of a script: those of the cast, and for whom the cast does not have one made from what
 * the script says of them (`missing` hears of each once).
 */
export function voicesOfScript(
  doc: SceneDoc,
  broken: Pick<ScriptBreakdown, 'cast'>,
  missing: (name: string) => void = () => {},
): (name: string) => VoiceSettings {
  const { cast } = doc.getFilm();
  const others = new Map<string, VoiceSettings>();
  return (name) => {
    const known = cast.find((r) => r.name.toUpperCase() === name);
    if (known) return known.voice;
    let v = others.get(name);
    if (!v) {
      const about = broken.cast.find((r) => r.name === name);
      v = roleVoice(about ?? { kind: null, age: null, called: null }, [
        ...cast.map((r) => r.voice),
        ...others.values(),
      ]);
      others.set(name, v);
      missing(name);
    }
    return v;
  };
}

/** The made voice of a line of the script: the one it had, or one spoken now. */
export function madeVoiceOf(doc: SceneDoc, l: Pick<VoiceLine, 'speaker' | 'text' | 'how' | 'made'>): string {
  const key = spokenKey(l.speaker, l.text);
  const had = l.made ? doc.getSound(l.made)?.speech : null;
  if (had && spokenKey(had.speaker, had.text) === key) return l.made!;
  const o = lineOptions(l.text, voicesOfScript(doc, filmBreakdown(doc))(l.speaker), {
    ...mannerOfWords(l.how),
    strength: FELT,
    tongue: tongueOf(l.speaker),
  });
  if (!planLine(o).words.length)
    throw new OperatorError(
      `The made voices cannot read '${titleOf('', l.text)}': only a recording can say it.`,
      'INVALID_PARAMS',
    );
  return soundOfLine(doc, l.speaker, o, 1).id;
}
