import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import { defaultSceneInfo } from '../doc/film-defaults';
import type { FilmSceneInfo } from '../doc/film-types';
import { filmCall, type FilmCall } from './calls';
import { missingHour } from './scene-set';
import { parseHeading, type ScriptScene } from './scenes';
import { filmTimeline } from './timeline';

/*
 * Where the film is another one than its script though every scene has its lines and actions: scenes in another order,
 * shots of scenes that are gone, headings that name another place or hour than the one the shots were made for.
 */

export interface ScriptDiffers {
  /** Scenes that stand elsewhere in the cut, and the call that puts each where the script has it, in this order. */
  order: { scene: string; call: FilmCall }[];
  /** Scenes the script does not have, and their shots. */
  gone: { scene: string; shots: string[] }[];
  headings: {
    scene: string;
    /** The heading the shots were made for. */
    was: string;
    heading: string;
    place: boolean;
    /** The call that gives it the hour of its heading, when its set has another one. */
    call?: FilmCall;
  }[];
}

const sameHeading = (a: string, b: string): boolean => {
  const key = (h: string) => JSON.stringify(parseHeading(h));
  return key(a) === key(b);
};

/** The scenes whose number no other one has. */
const once = (list: readonly ScriptScene[]): ScriptScene[] => {
  const all = new Map<string, number>();
  for (const s of list) all.set(s.number, (all.get(s.number) ?? 0) + 1);
  return list.filter((s) => all.get(s.number) === 1);
};

/** Keeps the headings that shots were made for when a script comes that has others. Gives those that changed. */
export function keepHeadings(
  doc: SceneDoc,
  olds: readonly ScriptScene[],
  news: readonly ScriptScene[],
): { scene: string; was: string; heading: string }[] {
  const shown = new Set(getShots(doc).map((s) => doc.getShotFilm(s.id).scene));
  const scenes = { ...doc.getFilm().scenes };
  const before = new Map(olds.map((s) => [s.number, s.heading]));
  const out: { scene: string; was: string; heading: string }[] = [];
  let some = false;
  for (const { number, heading } of once(news)) {
    const had = before.get(number);
    if (had === undefined || !shown.has(number) || sameHeading(had, heading)) continue;
    const { made_for, ...info } = scenes[number] ?? defaultSceneInfo();
    const was = made_for ?? had;
    scenes[number] = sameHeading(was, heading) ? info : { ...info, made_for: was };
    out.push({ scene: number, was: had, heading });
    some = true;
  }
  if (some) doc.updateFilm({ scenes });
  return out;
}

/** The shots of scenes are made for the headings they have now. */
export function forgetHeadings(doc: SceneDoc, numbers: readonly string[]): void {
  const scenes: Record<string, FilmSceneInfo> = { ...doc.getFilm().scenes };
  const old = numbers.filter((n) => scenes[n]?.made_for !== undefined);
  for (const n of old) {
    const { made_for: _gone, ...info } = scenes[n];
    scenes[n] = info;
  }
  if (old.length) doc.updateFilm({ scenes });
}

/** The longest run of a list of numbers that goes up. */
function rising(list: readonly number[]): Set<number> {
  let best: number[] = [];
  const ending: number[][] = [];
  list.forEach((v, i) => {
    const before = ending.filter((_r, k) => list[k] < v).reduce((a, r) => (r.length > a.length ? r : a), []);
    ending[i] = [...before, v];
    if (ending[i].length > best.length) best = ending[i];
  });
  return new Set(best);
}

export function scriptDiffers(
  doc: SceneDoc,
  script: readonly ScriptScene[],
  only?: readonly string[],
): ScriptDiffers {
  const own = once(script);
  const place = new Map(own.map((s, i) => [s.number, i]));
  const numbers = new Set(script.map((s) => s.number));
  const { scenes } = doc.getFilm();
  const headings: ScriptDiffers['headings'] = own.flatMap((s) => {
    const was = scenes[s.number]?.made_for;
    if (was === undefined || (only && !only.includes(s.number))) return [];
    const [a, b] = [parseHeading(was), parseHeading(s.heading)];
    const other = a.int_ext !== b.int_ext || a.place !== b.place || a.area !== b.area;
    const hour = missingHour(doc, s);
    return [
      {
        scene: s.number,
        was,
        heading: s.heading,
        place: other,
        ...(hour && !other ? { call: filmCall('set.time_of_day', { time: 'SCRIPT', id: [s.number] }) } : {}),
      },
    ];
  });
  if (only) return { order: [], gone: [], headings };

  const gone = new Map<string, string[]>();
  for (const s of getShots(doc)) {
    const { scene } = doc.getShotFilm(s.id);
    if (scene && !numbers.has(scene)) gone.set(scene, [...(gone.get(scene) ?? []), s.name]);
  }
  const runs = filmTimeline(doc)
    .shots.map((s) => s.film.scene)
    .filter((n) => place.has(n))
    .filter((n, i, all) => n !== all[i - 1]);
  // (scenes cut into each other are so on purpose)
  const cut = runs.filter((n) => runs.indexOf(n) === runs.lastIndexOf(n));
  const stay = rising(cut.map((n) => place.get(n)!));
  const wanted = [...cut].sort((a, b) => place.get(a)! - place.get(b)!);
  const order = wanted.flatMap((n, i) =>
    stay.has(place.get(n)!)
      ? []
      : [
          {
            scene: n,
            call: filmCall(
              'film.reorder',
              i
                ? { scene: n, after: wanted[i - 1] }
                : { scene: n, before: wanted.find((x) => stay.has(place.get(x)!))! },
            ),
          },
        ],
  );
  return { order, gone: [...gone].map(([scene, shots]) => ({ scene, shots })), headings };
}
