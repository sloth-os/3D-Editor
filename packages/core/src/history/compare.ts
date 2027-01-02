import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData, ShotFilmData, SoundData } from '../doc/types';
import { parseFountain } from '../film/fountain';
import { scriptScenes } from '../film/scenes';
import { shownChange, shownParts, type ShownChange } from '../film/shown';
import { filmStrips, filmTimeline, type FilmStrip, type FilmTimeline } from '../film/timeline';
import { sameFields } from '../library/records';
import { Holdings, listThings } from '../library/things';
import type { ThingKind } from '../library/kinds';
import { ContentHash } from '../util/content-hash';
import { stableStringify } from '../util/json';
import { diffDocs } from './patch';

/*
 * What is otherwise between two states of a film, for the morning after: which shots look, sound or last otherwise,
 * who came and who is gone, which scenes of the script read otherwise (docs/storage-and-sync.md "Versions"). `was` is
 * the earlier state, `now` the later one.
 */

/** A shot that is in both states, and what of it is otherwise. */
export interface ShotCompared {
  shot: string;
  id: string;
  scene: string;
  /** Parts of the picture that look otherwise, are gone, or are there now. */
  looks?: ShownChange;
  /** Seconds in the film then and now. */
  seconds?: [was: number, now: number];
  /** Strips heard or seen over it that are others. */
  strips?: string[];
  /** How it is cut in, in words. */
  cut?: string[];
}

export interface FilmCompared {
  name: string;
  /** Shots of the film then and now, and seconds. */
  shots: [was: number, now: number];
  seconds: [was: number, now: number];
  same: number;
  changed: ShotCompared[];
  /** Shots that are only in one of them, by name. */
  added: string[];
  gone: string[];
  /** The shots both have come in another order. */
  reordered: boolean;
  things: { added: string[]; gone: string[] };
  script: { scene: string; what: 'changed' | 'added' | 'gone' }[];
  /** Strips over the film that came, went or are others. */
  strips: { added: string[]; gone: string[]; changed: string[] };
  /** Settings of the film and the scene, in words. */
  film: string[];
  /** All of it in lines. */
  words: string[];
}

const round = (v: number): number => Math.round(v * 100) / 100;

const SEEN_KINDS = ['CHARACTER', 'SET', 'OBJECT', 'EFFECT', 'LIGHT'] as const satisfies readonly ThingKind[];
/** Kinds whose records make the picture. */
const PICTURE = [
  'objects',
  'meshes',
  'materials',
  'lights',
  'cameras',
  'images',
  'movies',
  'collections',
  'curves',
  'armatures',
  'actions',
] as const;

const SETTINGS: Readonly<Record<string, string>> = {
  title: 'the title',
  look: 'the look of the film',
  mix: 'the mix',
  aspect: 'the picture format',
  fade_in: 'the fade at the beginning',
  fade_out: 'the fade at the end',
  tail: 'what comes after the last shot',
  burn_subtitles: 'whether subtitles are in the picture',
  fps: 'the frame rate',
  world: 'the sky of the scene',
  resolution_x: 'the size of the picture',
  resolution_y: 'the size of the picture',
};

/** What of a shot's place in the cut is otherwise. */
function cutWords(a: ShotFilmData, b: ShotFilmData): string[] {
  const out: string[] = [];
  const kind = (t: ShotFilmData['transition'] | undefined) => (t ? t.type.toLowerCase() : 'a cut');
  if (!sameFields(a.transition, b.transition))
    out.push(`begins with ${kind(b.transition)} (it was ${kind(a.transition)})`);
  if (!sameFields(a.transition_out ?? null, b.transition_out ?? null)) out.push('ends otherwise');
  if (a.speed !== b.speed) out.push(`speed ${b.speed} (it was ${a.speed})`);
  if (a.hold !== b.hold) out.push(`held for ${b.hold} frames (it was ${a.hold})`);
  if (a.gap !== b.gap) out.push(`${b.gap} empty frames before it (there were ${a.gap})`);
  return out;
}

/** Strips of both films side by side: the same ones by id, else by their kind, name and shot. */
function strips(was: SceneDoc, now: SceneDoc, before: FilmTimeline, after: FilmTimeline) {
  const [a, b] = [filmStrips(was, before, { muted: true }), filmStrips(now, after, { muted: true })];
  const sounds = new Map<string, boolean>();
  const soundSame = (x: string | null, y: string | null): boolean => {
    if (x === null || y === null) return x === y;
    const key = `${x} ${y}`;
    let same = sounds.get(key);
    if (same === undefined) {
      const plain = (s: SoundData | null) => s && { ...s, id: '', name: '' };
      sounds.set(
        key,
        (same =
          sameFields(plain(was.getSound(x)), plain(now.getSound(y))) &&
          sameFields(was.getSoundBytes(x) ?? null, now.getSoundBytes(y) ?? null)),
      );
    }
    return same;
  };
  const same = (x: FilmStrip, y: FilmStrip): boolean => {
    const plain = ({ strip: s }: FilmStrip) => ({
      ...s,
      id: '',
      name: '',
      channel: 0,
      lock: false,
      sound: null,
      shot: null,
    });
    return (
      !!x.strip.shot === !!y.strip.shot &&
      soundSame(x.strip.sound, y.strip.sound) &&
      sameFields(plain(x), plain(y))
    );
  };
  const left = new Map(b.map((s) => [s.strip.id, s]));
  const out = { added: [] as FilmStrip[], gone: [] as FilmStrip[], changed: [] as [FilmStrip, FilmStrip][] };
  for (const s of a) {
    const t =
      left.get(s.strip.id) ??
      [...left.values()].find((x) => x.strip.name === s.strip.name && x.strip.type === s.strip.type);
    if (!t) {
      out.gone.push(s);
      continue;
    }
    left.delete(t.strip.id);
    if (!same(s, t)) out.changed.push([s, t]);
  }
  out.added = [...left.values()];
  return out;
}

const names = (list: readonly string[], most = 8): string =>
  list.length > most ? `${list.slice(0, most).join(', ')} and ${list.length - most} more` : list.join(', ');

/** Compares two states of a film. */
export function compareFilms(was: SceneDoc, now: SceneDoc): FilmCompared {
  const patch = diffDocs(was, now);
  const [before, after] = [filmTimeline(was), filmTimeline(now)];
  const at = (film: FilmTimeline, id: string) => film.shots.find((s) => s.shot.id === id)!;
  // whether anything that makes a picture is another: else no shot has to be looked through
  const maps = patch.keys;
  const pictures =
    PICTURE.some((k) => patch.blocks[k]) ||
    !!(
      maps.fcurves ??
      maps.drivers ??
      maps.world ??
      maps.render ??
      maps.scene ??
      maps.shot_film ??
      maps.film
    );

  const later = new Map(after.shots.map((s) => [s.shot.id, s.shot]));
  const pairs: [ShotData, ShotData][] = [];
  const gone: ShotData[] = [];
  for (const { shot } of before.shots) {
    const scene = was.getShotFilm(shot.id).scene;
    const t =
      later.get(shot.id) ??
      [...later.values()].find((s) => s.name === shot.name && now.getShotFilm(s.id).scene === scene);
    if (!t) gone.push(shot);
    else {
      later.delete(t.id);
      pairs.push([shot, t]);
    }
  }
  const other = strips(was, now, before, after);
  /** What of the strips over a shot is heard or seen in it, by name: a bed that is longer elsewhere is the same here. */
  const over = (film: FilmTimeline, id: string, list: readonly FilmStrip[]): Map<string, string> => {
    const s = at(film, id);
    const out = new Map<string, string>();
    for (const x of list) {
      const [from, to] = [x.start - s.start, x.start + x.length - s.start];
      if (from >= s.length || to <= 0) continue;
      const bed = x.strip.loop || x.strip.bus === 'AMBIENCE' || x.strip.bus === 'MUSIC';
      const { strip } = x;
      const at0 = bed ? Math.max(0, Math.round(from)) : Math.round(from);
      const until = to >= s.length ? 'on' : Math.round(to);
      const how = bed ? { ...strip, envelope: [], pan_curve: [], offset: 0, fade_in: 0, fade_out: 0 } : strip;
      const word = stableStringify({
        ...how,
        id: '',
        name: '',
        channel: 0,
        lock: false,
        sound: null,
        shot: null,
        frame_start: 0,
        frame_length: 0,
      });
      out.set(`${at0} ${until} ${word} ${soundWord(film, strip.sound)}`, strip.name);
    }
    return out;
  };
  const sounds = new Map<string, string>();
  const soundWord = (film: FilmTimeline, id: string | null): string => {
    // (one that is the same in both goes by its id)
    if (!id || !(id in (patch.blocks.sounds ?? {}))) return id ?? '';
    const doc = film === before ? was : now;
    const key = `${film === before ? 'was' : 'now'} ${id}`;
    let w = sounds.get(key);
    if (w === undefined) {
      const { id: _i, name: _n, ...sound } = doc.getSound(id) ?? { id: '', name: '' };
      const bytes = doc.getSoundBytes(id);
      w = new ContentHash()
        .value(sound)
        .bytes(bytes ?? new Uint8Array())
        .digest();
      sounds.set(key, w);
    }
    return w;
  };
  const [stripsWas, stripsNow] = [filmStrips(was, before), filmStrips(now, after)];
  const changed: ShotCompared[] = [];
  for (const [a, b] of pairs) {
    const films = [was.getShotFilm(a.id), now.getShotFilm(b.id)] as const;
    const lasts: [number, number] = [
      at(before, a.id).length / before.fps,
      at(after, b.id).length / after.fps,
    ];
    const looks = pictures ? shownChange(shownParts(was, a), shownParts(now, b)) : null;
    const [x, y] = [over(before, a.id, stripsWas), over(after, b.id, stripsNow)];
    const heard = [
      ...new Set(
        [...[...x].filter(([k]) => !y.has(k)), ...[...y].filter(([k]) => !x.has(k))].map(([, n]) => n),
      ),
    ];
    const cut = cutWords(...films);
    const c: ShotCompared = {
      shot: b.name,
      id: b.id,
      scene: films[1].scene,
      ...(looks && (looks.changed.length || looks.gone.length || looks.fresh.length) ? { looks } : {}),
      ...(Math.abs(lasts[0] - lasts[1]) > 1e-6 ? { seconds: [round(lasts[0]), round(lasts[1])] } : {}),
      ...(heard.length ? { strips: heard } : {}),
      ...(cut.length ? { cut } : {}),
    };
    if (c.looks || c.seconds || c.strips || c.cut) changed.push(c);
  }
  const order = (film: FilmTimeline, ids: ReadonlySet<string>) =>
    film.shots.map((s) => s.shot.id).filter((id) => ids.has(id));
  const then = order(before, new Set(pairs.map(([a]) => a.id))).map(
    (id) => pairs.find(([a]) => a.id === id)![1].id,
  );
  const today = order(after, new Set(pairs.map(([, b]) => b.id)));

  const things = (doc: SceneDoc) => {
    const h = new Holdings(doc);
    return new Map(
      listThings(doc, h)
        .filter((t) => (SEEN_KINDS as readonly string[]).includes(t.kind))
        .map((t) => [t.id, t.name]),
    );
  };
  const [had, have] =
    patch.blocks.objects || patch.blocks.collections
      ? [things(was), things(now)]
      : [new Map<string, string>(), new Map<string, string>()];
  const added = [...have].filter(([id]) => !had.has(id)).map(([, n]) => n);
  const lost = [...had].filter(([id]) => !have.has(id)).map(([, n]) => n);

  const script: FilmCompared['script'] = [];
  if (patch.script !== undefined) {
    const scenes = (doc: SceneDoc) => {
      const text = doc.getScript();
      return new Map(
        scriptScenes(parseFountain(text)).map((s) => [s.number, text.slice(s.from, s.to).trim()]),
      );
    };
    const [a, b] = [scenes(was), scenes(now)];
    for (const [n, text] of b)
      if (!a.has(n)) script.push({ scene: n, what: 'added' });
      else if (a.get(n) !== text) script.push({ scene: n, what: 'changed' });
    for (const n of a.keys()) if (!b.has(n)) script.push({ scene: n, what: 'gone' });
  }
  const film = [
    ...new Set(
      (['film', 'scene', 'render'] as const).flatMap((k) =>
        [...Object.keys(maps[k]?.set ?? {}), ...(maps[k]?.clear ?? [])].flatMap((f) => SETTINGS[f] ?? []),
      ),
    ),
    ...(maps.world ? [SETTINGS.world!] : []),
  ];

  const out: FilmCompared = {
    name: now.name,
    shots: [before.shots.length, after.shots.length],
    seconds: [round(before.length / before.fps), round(after.length / after.fps)],
    same: pairs.length - changed.length,
    changed,
    added: [...later.values()].map((s) => s.name),
    gone: gone.map((s) => s.name),
    reordered: !sameFields(then, today),
    things: { added, gone: lost },
    script,
    strips: {
      added: other.added.map((s) => s.strip.name),
      gone: other.gone.map((s) => s.strip.name),
      changed: other.changed.map(([, s]) => s.strip.name),
    },
    film,
    words: [],
  };
  out.words = compareWords(out);
  return out;
}

/** What is otherwise, a line for each thing. */
function compareWords(c: FilmCompared): string[] {
  const out: string[] = [];
  const lasts =
    c.seconds[0] === c.seconds[1] ? `${c.seconds[1]} s` : `${c.seconds[1]} s (it was ${c.seconds[0]} s)`;
  out.push(
    `${c.shots[1]} ${c.shots[1] === 1 ? 'shot' : 'shots'}${c.shots[0] === c.shots[1] ? '' : ` (there were ${c.shots[0]})`}, ${lasts}; ${c.same || 'none'} ${c.same > 1 ? 'are' : 'is'} the same.`,
  );
  if (c.gone.length) out.push(`Gone: ${names(c.gone, 20)}.`);
  if (c.added.length) out.push(`New: ${names(c.added, 20)}.`);
  if (c.reordered) out.push('The shots come in another order.');
  for (const s of c.changed) {
    const l = s.looks;
    const parts = [
      l?.changed.length ? `looks otherwise: ${names(l.changed)}` : '',
      l?.gone.length ? `no longer shows ${names(l.gone)}` : '',
      l?.fresh.length ? `now shows ${names(l.fresh)}` : '',
      s.seconds ? `lasts ${s.seconds[1]} s (it was ${s.seconds[0]} s)` : '',
      ...(s.cut ?? []),
      s.strips ? `other sound or titles: ${names(s.strips, 4)}` : '',
    ].filter(Boolean);
    out.push(`${s.shot}: ${parts.join('; ')}.`);
  }
  if (c.things.gone.length) out.push(`No longer in the project: ${names(c.things.gone, 12)}.`);
  if (c.things.added.length) out.push(`New in the project: ${names(c.things.added, 12)}.`);
  for (const what of ['changed', 'added', 'gone'] as const) {
    const scenes = c.script.filter((s) => s.what === what).map((s) => s.scene);
    if (scenes.length)
      out.push(
        `Script: scene${scenes.length > 1 ? 's' : ''} ${names(scenes, 20)} ${what === 'changed' ? (scenes.length > 1 ? 'read otherwise' : 'reads otherwise') : what}.`,
      );
  }
  if (c.film.length) out.push(`Otherwise too: ${names(c.film)}.`);
  return out;
}

/** What a list of states says of one: how long the film is, how many shots and objects there are. */
export function stateCounts(doc: SceneDoc): { shots: number; seconds: number; objects: number } {
  const film = getShots(doc).length ? filmTimeline(doc) : null;
  return {
    shots: film?.shots.length ?? 0,
    seconds: film ? round(film.length / film.fps) : 0,
    objects: doc.map('objects').size,
  };
}
