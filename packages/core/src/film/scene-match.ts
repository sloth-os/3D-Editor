import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import { withSceneNumber } from './breakdown';
import { parseFountain } from './fountain';
import { scriptWords } from './script-words';
import { sceneNumbers, scriptScenes, type ScriptScene } from './scenes';

/*
 * Shots, places and acting hang on the numbers of their scenes, and these stand in the headings. A script that comes
 * back from another program without them would hang everything on its neighbour: the scenes it had before are found
 * again by their words and get their numbers back, and no other scene gets a number that shots still have.
 */

export interface RenumberedScript {
  text: string;
  /** Scenes that had lost their number and have it again. */
  given_back: { number: string; heading: string }[];
  /** Scenes that were not there before, with the numbers written for them. */
  fresh: { number: string; heading: string }[];
}

/** How much of its words a scene must still have to be the same one, and with the same heading. */
const SAME_SCENE = 0.35;
const SAME_PLACE = 0.2;

const wordsIn = (text: string): string[] => scriptWords(text).map((w) => w.word.toLowerCase());
const headingKey = (s: ScriptScene): string => wordsIn(s.heading).join(' ');

/** The words of a scene, counted. */
function countedWords(s: ScriptScene): Map<string, number> {
  const out = new Map<string, number>();
  const all = [...s.beats.map((b) => b.text), ...s.lines.map((l) => `${l.speaker} ${l.text}`)];
  for (const w of all.flatMap(wordsIn)) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}

/** Pairs of old and new scenes that are the same one, by their words and headings; each scene is in one at most. */
export function sameScenes(olds: readonly ScriptScene[], news: readonly ScriptScene[]): Map<number, number> {
  const [a, b] = [olds.map(countedWords), news.map(countedWords)];
  // what every scene says tells little of which one it is
  const inScenes = new Map<string, number>();
  for (const words of a) for (const w of words.keys()) inScenes.set(w, (inScenes.get(w) ?? 0) + 1);
  const weight = (w: string) => 1 / (inScenes.get(w) ?? 1);
  const sum = (m: ReadonlyMap<string, number>) => [...m].reduce((n, [w, k]) => n + k * weight(w), 0);
  const [sumA, sumB] = [a.map(sum), b.map(sum)];
  const [keyA, keyB] = [olds.map(headingKey), news.map(headingKey)];
  const found: { i: number; j: number; alike: number }[] = [];
  a.forEach((x, i) =>
    b.forEach((y, j) => {
      let both = 0;
      for (const [w, k] of x) both += Math.min(k, y.get(w) ?? 0) * weight(w);
      const all = sumA[i] + sumB[j];
      const same = keyA[i] === keyB[j];
      const alike = all ? (2 * both) / all : same ? 1 : 0;
      if (alike >= (same ? SAME_PLACE : SAME_SCENE)) found.push({ i, j, alike: alike + (same ? 0.1 : 0) });
    }),
  );
  const out = new Map<number, number>();
  const taken = new Set<number>();
  for (const { i, j } of found.sort((x, y) => y.alike - x.alike || x.i - y.i || x.j - y.j)) {
    if (out.has(i) || taken.has(j)) continue;
    out.set(i, j);
    taken.add(j);
  }
  // one that was written anew from its heading on stands between the same neighbours
  olds.forEach((_o, i) => {
    if (out.has(i)) return;
    const from = Math.max(-1, ...[...out].filter(([x]) => x < i).map(([, j]) => j));
    const to = Math.min(news.length, ...[...out].filter(([x]) => x > i).map(([, j]) => j));
    const here = news.flatMap((_n, j) =>
      j > from && j < to && !taken.has(j) && keyB[j] === keyA[i] ? [j] : [],
    );
    if (here.length !== 1) return;
    out.set(i, here[0]);
    taken.add(here[0]);
  });
  return out;
}

/** The script `next` with the scene numbers of the script the film has, where it lost them. */
export function keepSceneNumbers(doc: SceneDoc, next: string): RenumberedScript {
  const plain: RenumberedScript = { text: next, given_back: [], fresh: [] };
  const news = scriptScenes(parseFountain(next));
  // (a number that is just being typed is none yet)
  const bare = news.filter((s) => s.heading && !s.numbered && !s.heading.includes('#'));
  if (!bare.length) return plain;
  const has = new Set(news.flatMap((s) => (s.numbered ? [s.number] : [])));
  const lost = scriptScenes(parseFountain(doc.getScript())).filter((s) => s.numbered && !has.has(s.number));
  const shown = new Set(getShots(doc).flatMap((s) => doc.getShotFilm(s.id).scene ?? []));
  const same = lost.length ? sameScenes(lost, bare) : new Map<number, number>();
  // a script of which nothing is the same is another story: it begins with 1
  if (lost.length && !same.size && !has.size) return plain;
  const back = new Map([...same].map(([i, j]) => [bare[j], lost[i].number]));
  const kept = new Set([...back.values()]);
  const free = (n: string) => !has.has(n) && !kept.has(n);
  const gone = new Set(
    [...shown, ...(back.size ? lost.map((s) => s.number) : [])].filter((n) => free(n) && n !== '0'),
  );
  const given = news.map((s) => (s.numbered || !s.heading ? s.number : (back.get(s) ?? null)));
  const numbers = sceneNumbers(given, gone);
  if (!back.size && !news.some((s, i) => gone.has(s.number) && numbers[i] !== s.number)) return plain;
  let text = next;
  const out: RenumberedScript = { ...plain };
  // from the last to the first: the places of the others stay right
  news.forEach((_s, k) => {
    const i = news.length - 1 - k;
    const s = news[i];
    if (!bare.includes(s)) return;
    text = withSceneNumber(text, s, numbers[i]);
    (back.has(s) ? out.given_back : out.fresh).unshift({ number: numbers[i], heading: s.heading });
  });
  return { ...out, text };
}
