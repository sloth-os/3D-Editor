import { z } from 'zod';
import { SOUND_GENERATORS, type SoundGenerator } from './generators';

/*
 * Finding a generator and what it takes: for the library panel, the operators and the docs.
 */

/** A parameter of a generator, as panels and agents show it. */
export interface SoundParamInfo {
  name: string;
  about: string;
  default: unknown;
  options?: string[];
  min?: number;
  max?: number;
  /** Of a list of records: the fields each one has. */
  fields?: string[];
}

/** The parameters of a generator in plain words. */
export function soundParams(g: SoundGenerator): SoundParamInfo[] {
  const schema = z.toJSONSchema(g.params, { io: 'input' }) as {
    properties?: Record<
      string,
      {
        description?: string;
        default?: unknown;
        enum?: string[];
        minimum?: number;
        maximum?: number;
        items?: { properties?: Record<string, unknown> };
      }
    >;
  };
  return Object.entries(schema.properties ?? {}).map(([name, p]) => ({
    name,
    about: p.description ?? '',
    default: p.default,
    ...(p.enum ? { options: p.enum } : {}),
    ...(p.minimum !== undefined ? { min: p.minimum, max: p.maximum } : {}),
    ...(p.items?.properties ? { fields: Object.keys(p.items.properties) } : {}),
  }));
}

/**
 * Generators that fit the words of `search`, the best first: those that have every word (in their name,
 * their kinds or their description) when there are any, else those that have some of them.
 */
export function searchSounds(search: string): SoundGenerator[] {
  const words = search
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 1);
  if (!words.length) return [...SOUND_GENERATORS];
  const scored = SOUND_GENERATORS.map((g) => {
    const title = `${g.id} ${g.label}`.toLowerCase();
    const text = `${g.words} ${g.about}`.toLowerCase();
    const kinds = soundParams(g)
      .flatMap((p) => p.options ?? [])
      .join(' ')
      .toLowerCase()
      .replace(/_/g, ' ');
    let score = 0;
    let missed = 0;
    for (const w of words) {
      const stem = w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w;
      // rain is no train: a word that begins so counts more than letters within one
      const begins = (s: string) => s.startsWith(stem) || s.includes(` ${stem}`) || s.includes(`.${stem}`);
      // what is called just so comes before what has the word in its name
      if (g.id.endsWith(`.${w}`)) score += 8;
      else if (begins(title)) score += 7;
      else if (title.includes(stem)) score += 3.5;
      else if (kinds.includes(stem)) score += 3;
      else if (text.includes(stem)) score += 2;
      else missed++;
    }
    return { g, score, missed };
  }).filter((x) => x.score > 0);
  const whole = scored.filter((x) => !x.missed);
  // those that take a list of moments are made by sound.foley: by hand one takes the plain ones
  const timed = (g: SoundGenerator) => Number(g.id.endsWith('_in_time'));
  return (whole.length ? whole : scored)
    .sort((a, b) => timed(a.g) - timed(b.g) || b.score - a.score)
    .map((x) => x.g);
}
