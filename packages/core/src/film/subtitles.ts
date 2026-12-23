/*
 * Subtitles: what is said, cut into pieces an eye can take in while it watches the picture. A piece is
 * at most two lines of 42 letters; it breaks where the sentence breaks; it stands long enough to be
 * read, and is gone before the next one comes.
 */

export interface SubtitleRules {
  /** Letters in a line, and lines. */
  max_chars: number;
  max_lines: number;
  /** Letters a second the film gives an eye where there is room, and the most it can take. */
  cps: number;
  max_cps: number;
  /** Seconds the shortest and the longest stand. */
  min_seconds: number;
  max_seconds: number;
  /** Frames between two of them. */
  gap: number;
}

export const SUBTITLE_RULES: Readonly<SubtitleRules> = {
  max_chars: 42,
  max_lines: 2,
  cps: 17,
  max_cps: 20,
  min_seconds: 5 / 6,
  max_seconds: 7,
  gap: 2,
};

/** Something said: film frames, and when its words are said if that is known (frames from its start). */
export interface SpokenLine {
  start: number;
  length: number;
  speaker: string;
  text: string;
  words?: readonly { text: string; start: number; end: number }[];
}

export interface SubtitleCue {
  start: number;
  length: number;
  speaker: string;
  /** With its line breaks. */
  text: string;
}

/** Letters a reader reads: line breaks count as spaces. */
export const subtitleLetters = (text: string): number => Array.from(text.replace(/\s+/g, ' ').trim()).length;

/** How well a text breaks before word `i`: after a sentence, a clause, before a small word. */
function breakAt(words: readonly string[], i: number): number {
  const before = words[i - 1];
  if (/[.!?…]["”'’)]*$/.test(before)) return 0;
  if (/[,;:–—-]["”'’)]*$/.test(before)) return 1;
  if (
    /^(?:and|or|but|so|because|that|which|who|when|where|while|if|than|as|for|to|in|on|at|with|from|of|und|oder|aber|weil|dass|wenn|et|ou|mais|que|qui|pour|dans|y|o|pero|porque)$/i.test(
      words[i],
    )
  )
    return 2;
  // never between an article or a preposition and what belongs to it
  if (
    /^(?:a|an|the|my|your|his|her|its|our|their|der|die|das|ein|eine|le|la|les|un|une|el|los|las|una|of|to|in|on|at|with|from|for|before|after|and|or|but|not)$/i.test(
      before,
    )
  )
    return 6;
  return 3.5;
}

/** Breaks a text into lines of at most `max` letters, evenly and where the sentence allows; null when it does not fit. */
export function breakLines(text: string, max: number, lines: number): string[] | null {
  const words = text.split(/\s+/).filter(Boolean);
  const all = words.join(' ');
  if (all.length <= max) return [all];
  if (lines < 2) return null;
  if (lines > 2) {
    for (let n = 2; n < lines; n++) {
      const fewer = breakLines(text, max, n);
      if (fewer) return fewer;
    }
    // more than two: filled from the top
    const out: string[] = [];
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (next.length > max && line) {
        out.push(line);
        line = w;
      } else line = next;
    }
    out.push(line);
    return out.length <= lines && out.every((l) => l.length <= max) ? out : null;
  }
  let best: { cost: number; at: number } | null = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ').length;
    const b = words.slice(i).join(' ').length;
    if (a > max || b > max) continue;
    // a longer second line leaves more of the picture free
    const cost = Math.abs(a - b) / max + breakAt(words, i) * 0.22 + (a > b ? 0.08 : 0);
    if (!best || cost < best.cost) best = { cost, at: i };
  }
  return best && [words.slice(0, best.at).join(' '), words.slice(best.at).join(' ')];
}

/** Parts a line into pieces that fit, each as whole a thought as can be. */
export function splitForSubtitles(
  text: string,
  r: Pick<SubtitleRules, 'max_chars' | 'max_lines'>,
): string[][] {
  const words = text
    .split(/\s+/)
    .filter(Boolean)
    // a word longer than a line is cut: there is no other way to show it
    .flatMap((w) => {
      const letters = Array.from(w);
      const parts: string[] = [];
      for (let i = 0; i < letters.length; i += r.max_chars)
        parts.push(letters.slice(i, i + r.max_chars).join(''));
      return parts;
    });
  const n = words.length;
  if (!n) return [];
  const fits = (from: number, to: number) =>
    breakLines(words.slice(from, to).join(' '), r.max_chars, r.max_lines);
  const full = r.max_chars * r.max_lines;
  // the cheapest way through the words: few pieces, broken at the ends of sentences, none tiny
  const cost: number[] = new Array<number>(n + 1).fill(Infinity);
  const from: number[] = new Array<number>(n + 1).fill(0);
  cost[0] = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(cost[i])) continue;
    let letters = -1;
    for (let j = i + 1; j <= n; j++) {
      letters += words[j - 1].length + 1;
      if (letters > full) break;
      if (!fits(i, j)) continue;
      const end = j === n ? 0 : breakAt(words, j);
      const small = letters < 12 && n > j - i ? 1.5 : 0;
      // two sentences in one piece are fine when they are short
      const c = cost[i] + 1.2 + end * 0.9 + small + ((full - letters) / full) * 0.6;
      if (c < cost[j]) {
        cost[j] = c;
        from[j] = i;
      }
    }
  }
  const out: string[][] = [];
  for (let j = n; j > 0; j = from[j]) out.unshift(fits(from[j], j) ?? [words.slice(from[j], j).join(' ')]);
  return out;
}

/** Subtitles for what is said. The lines may overlap: two at once share one subtitle, with dashes. */
export function makeSubtitles(
  lines: readonly SpokenLine[],
  fps: number,
  rules: Partial<SubtitleRules> = {},
): SubtitleCue[] {
  const r = { ...SUBTITLE_RULES, ...rules };
  const cues: SubtitleCue[] = [];
  const sorted = [...lines].filter((l) => l.text.trim()).sort((a, b) => a.start - b.start);
  for (let i = 0; i < sorted.length; i++) {
    const l = sorted[i];
    const next = sorted[i + 1];
    // at once: most of the shorter one is said while the other is
    const over = next ? Math.min(l.start + l.length, next.start + next.length) - next.start : 0;
    if (next && next.speaker !== l.speaker && over > Math.min(l.length, next.length) * 0.5) {
      const one = (t: string) => `– ${t.replace(/\s+/g, ' ').trim()}`;
      if ([l, next].every((x) => one(x.text).length <= r.max_chars) && r.max_lines > 1) {
        const start = Math.min(l.start, next.start);
        cues.push({
          start,
          length: Math.max(l.start + l.length, next.start + next.length) - start,
          speaker: `${l.speaker} & ${next.speaker}`,
          text: `${one(l.text)}\n${one(next.text)}`,
        });
        i++;
        continue;
      }
    }
    const pieces = splitForSubtitles(l.text, r);
    const letters = pieces.map((p) => subtitleLetters(p.join(' ')));
    const sum = letters.reduce((a, b) => a + b, 0) || 1;
    let word = 0;
    let done = 0;
    for (let k = 0; k < pieces.length; k++) {
      let start = l.start + (done / sum) * l.length;
      done += letters[k];
      let end = l.start + (done / sum) * l.length;
      const count = pieces[k].join(' ').split(' ').length;
      if (l.words?.length) {
        const first = l.words[Math.min(word, l.words.length - 1)];
        const last = l.words[Math.min(word + count - 1, l.words.length - 1)];
        start = l.start + first.start;
        end = l.start + last.end;
        word += count;
      }
      cues.push({ start, length: end - start, speaker: l.speaker, text: pieces[k].join('\n') });
    }
  }
  return fitCues(cues, fps, r);
}

/** Gives every subtitle the time to be read that there is before the next one. */
export function fitCues(cues: readonly SubtitleCue[], fps: number, r: SubtitleRules): SubtitleCue[] {
  const out = [...cues].sort((a, b) => a.start - b.start).map((c) => ({ ...c }));
  const least = Math.ceil(r.min_seconds * fps);
  const most = Math.floor(r.max_seconds * fps);
  out.forEach((c, i) => {
    const start = Math.round(c.start);
    const next = out[i + 1];
    const wanted = Math.max(
      Math.round(c.start + c.length) - start,
      least,
      (subtitleLetters(c.text) / r.cps) * fps,
    );
    c.start = start;
    c.length = Math.min(most, Math.ceil(wanted));
    if (!next) return;
    const room = Math.round(next.start) - r.gap - start;
    if (c.length <= room) return;
    // the next one may wait a moment for a short one to be read, but never lag behind the voice by much
    const late = Math.min(
      Math.round(fps / 3),
      Math.max(0, Math.min(least, c.length) - room),
      next.length / 2,
    );
    next.start += late;
    next.length -= late;
    c.length = Math.max(1, Math.floor(room + late));
  });
  return out;
}
