import type { SceneDoc } from '../doc/scene-doc';
import type { StripData } from '../doc/film-types';
import { ownScenes } from '../eval/shot-scene';
import { setAround } from '../fx/home';
import { EFFECT_PRESETS, type EffectPresetName } from '../fx/presets';
import { isNeutralLook } from '../look/settings';
import { lookWords } from '../look/words';
import { sceneLit } from '../sets/light/lit';
import { listRigs } from '../sets/light/rig-write';
import { listSets, readSet } from '../sets/write';
import { isGroupName, isNarratorName } from './beats';
import { filmBreakdown, spokenKey, type RoleBreakdown, type ScriptBreakdown } from './breakdown';
import { castCall, creditsCall, filmCall, setCall, type FilmCall } from './calls';
import { filmChecks, type FilmFinding } from './checks';
import { filmLibrary } from './library';
import { scenesWithoutActing } from './perform';
import { missingHour } from './scene-set';
import type { ScriptScene } from './scenes';
import { roleActor } from './stage-shots';
import { filmStrips, filmTimeline, type FilmShot, type FilmStrip } from './timeline';

/*
 * How far a film is: the steps of making one in the order that works, what each has and lacks, and the
 * calls that go on with it. A step that is not needed (a script for a film made shot by shot) says so
 * and stands in nobody's way. Calls can be sent as they are, together with `batch`; where somebody has
 * to say something first, it stands in angle brackets.
 */

export const FILM_STEPS = {
  settings: 'The film: title, shape',
  script: 'The script',
  breakdown: 'What the script calls for',
  cast: 'The people',
  sets: 'The places',
  shots: 'The shots and their cameras',
  voices: 'The voices',
  acting: 'The acting',
  effects: 'Weather, fire, magic',
  light: 'The light',
  look: 'The look',
  titles: 'Title and credits',
  music: 'The music',
  ambience: 'The sound of the places',
  sounds: 'The sounds of what happens',
  subtitles: 'Subtitles',
  check: 'What the checks say',
} as const;
export type FilmStepId = keyof typeof FILM_STEPS;

/** `optional`: nothing lacks it, though it could be done; `none`: this film has nothing for it. */
export type FilmStepState = 'done' | 'partly' | 'open' | 'optional' | 'none';

export interface FilmStep {
  id: FilmStepId;
  label: string;
  state: FilmStepState;
  /** What is there and what is missing. */
  about: string;
  /** What goes on with it, in this order (at most MAX_STEP_CALLS). */
  calls: FilmCall[];
}

export const MAX_STEP_CALLS = 12;

const few = (list: readonly string[], most = 8): string =>
  list.length > most ? `${list.slice(0, most).join(', ')} and ${list.length - most} more` : list.join(', ');
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** done, partly or open by how many of all there are. */
const stateOf = (have: number, all: number): FilmStepState =>
  have >= all ? 'done' : have > 0 ? 'partly' : 'open';

/** Weather, fire and the like in the words of a script, with the effect that shows it. The first counts. */
const EFFECT_WORDS: readonly (readonly [RegExp, EffectPresetName])[] = [
  [
    /\b(?:pouring|heavy|lashing|driving|torrential) rain\b|\bdownpour\b|\brain (?:lashes|pours|whips|beats)\b/i,
    'downpour',
  ],
  [/\brain(?:s|ing|drops?)?\b(?! ?coat)|\bdrizzl(?:e|es|ing)\b/i, 'rain'],
  [/\bblizzard\b|\bsnow ?storm\b/i, 'blizzard'],
  [/\bsnow(?:s|ing|fall|flakes?)\b|\bsnow (?:falls|drifts|dances)\b/i, 'snow'],
  [/\bsand ?storm\b/i, 'sand'],
  [/\bfire ?fl(?:y|ies)\b/i, 'fireflies'],
  [/\b(?:camp|bon)fire\b/i, 'campfire'],
  [/\bflames?\b|\bon fire\b|\bcatch(?:es)? fire\b|\bburning (?!lamp|candle)/i, 'fire'],
  [/\bcandles?\b/i, 'candle'],
  [/\bsparks (?:fly|rain|jump)\b|\bshower of sparks\b/i, 'sparks'],
  [/\bfireworks?\b/i, 'fireworks'],
  [/\bexplo(?:des?|ding|sions?)\b|\bblows up\b/i, 'explosion'],
  [/\bsmok(?:e|es|ing) (?:from|out of) the chimney\b|\bchimney smokes\b/i, 'chimney_smoke'],
  [/\bsteam(?:s|ing)?\b(?! ?(?:boat|ship|er\b|engine))/i, 'steam'],
  [/\bfog\b|\bmist\b/i, 'fog_wisps'],
  [/\bsplash(?:es|ing)?\b/i, 'splash'],
  [/\bbubbles?\b/i, 'bubbles'],
  [/\bfalling leaves\b|\bleaves (?:fall|swirl|blow|dance|whirl)\b/i, 'leaves'],
  [/\bpetals?\b/i, 'petals'],
  [/\bembers?\b/i, 'embers'],
  [/\bdust (?:motes?|dances|floats|hangs)\b/i, 'dust_motes'],
  [/\bconfetti\b/i, 'confetti'],
  [/\bportal\b/i, 'portal'],
  [/\bwaterfall\b/i, 'waterfall_mist'],
];
/** Effects that show the same thing. */
const LIKE: Partial<Record<EffectPresetName, readonly EffectPresetName[]>> = {
  rain: ['downpour'],
  downpour: ['rain'],
  snow: ['blizzard'],
  blizzard: ['snow'],
  fire: ['campfire', 'torch'],
  campfire: ['fire'],
};

/** The effects the words of a scene ask for. */
function spokenEffects(scene: ScriptScene): EffectPresetName[] {
  const said = [scene.heading, ...scene.action].join('\n');
  const out: EffectPresetName[] = [];
  for (const [re, preset] of EFFECT_WORDS)
    if (re.test(said) && !out.some((x) => LIKE[x]?.includes(preset))) out.push(preset);
  return out;
}

/** What weather sounds like, outside and in a room. */
const WEATHER_SOUND: Partial<
  Record<EffectPresetName, (inside: boolean) => readonly [string, Record<string, unknown>]>
> = {
  rain: (inside) => ['ambience.rain', inside ? { on: 'WINDOW' } : {}],
  downpour: (inside) => ['ambience.rain', { ...(inside ? { on: 'WINDOW' } : {}), amount: 0.9 }],
  snow: (inside) => ['ambience.wind', { kind: inside ? 'HOWL' : 'SNOW', strength: 0.15 }],
  blizzard: (inside) => ['ambience.wind', { kind: inside ? 'HOWL' : 'SNOW', strength: 0.8 }],
  sand: (inside) => ['ambience.wind', { kind: inside ? 'HOWL' : 'DESERT', strength: 0.9 }],
};

/** What a place sounds like while nobody does anything there. */
function placeSound(
  doc: SceneDoc,
  scene: ScriptScene,
): { generator: string; params: Record<string, unknown> } {
  for (const preset of spokenEffects(scene)) {
    const weather = WEATHER_SOUND[preset]?.(scene.int_ext === 'INT');
    if (weather) return { generator: weather[0], params: weather[1] };
  }
  const set = doc.getFilm().scenes[scene.number]?.set;
  const info = set ? readSet(doc, set)?.info : null;
  const night = scene.daytime === 'NIGHT' || scene.daytime === 'DUSK';
  const bed = (generator: string, kind?: string) => ({ generator, params: kind ? { kind } : {} });
  switch (info?.kind) {
    case 'COAST':
      return bed('ambience.sea');
    case 'CITY_STREET':
      return bed('ambience.city', night ? 'NIGHT_STREET' : 'STREET');
    case 'VILLAGE_STREET':
    case 'CASTLE':
      return night ? bed('ambience.nature', 'NIGHT') : bed('ambience.birds');
    case 'FOREST':
      return bed('ambience.nature', night ? 'NIGHT' : info.variant === 'JUNGLE' ? 'JUNGLE' : 'FOREST');
    case 'MEADOW':
      return bed('ambience.nature', night ? 'NIGHT' : 'MEADOW');
    case 'MOUNTAIN_VALLEY':
      return bed('ambience.nature', 'MOUNTAIN');
    case 'SNOWFIELD':
    case 'DESERT':
      return bed('ambience.wind');
    case 'CAVE':
      return bed('ambience.room', 'CAVE');
    case 'UNDERWATER':
      return bed('ambience.underwater');
    case 'SPACE':
      return scene.int_ext === 'INT' ? bed('ambience.room', 'SPACESHIP') : bed('ambience.drone', 'SPACE');
  }
  if (scene.int_ext === 'INT') return bed('ambience.room');
  const [best] = filmLibrary({
    search: `${scene.place} ${scene.area}`,
    kind: 'sound',
    limit: 6,
  }).matches.filter((m) => m.id.startsWith('ambience.'));
  return best
    ? { generator: best.id, params: (best.use.params.params as Record<string, unknown> | undefined) ?? {} }
    : bed('ambience.nature', night ? 'NIGHT' : 'MEADOW');
}

export interface FilmStepsOptions {
  breakdown?: ScriptBreakdown;
  /** What film.check found, when it was asked already. */
  findings?: readonly FilmFinding[];
}

/** The steps of making this film, with what each has and lacks. */
export function filmSteps(doc: SceneDoc, o: FilmStepsOptions = {}): FilmStep[] {
  const settings = doc.getFilm();
  const film = filmTimeline(doc);
  const { fps } = film;
  const script = o.breakdown ?? filmBreakdown(doc);
  const scenes = script.scenes.filter((s) => s.heading);
  const strips = filmStrips(doc, film);
  const written = !!doc.getScript().trim();
  const shotsOf = (n: string) => film.shots.filter((s) => s.film.scene === n);
  const out: FilmStep[] = [];
  const add = (
    id: FilmStepId,
    state: FilmStepState,
    about: string,
    calls: readonly FilmCall[] = [],
  ): void => {
    out.push({ id, label: FILM_STEPS[id], state, about, calls: calls.slice(0, MAX_STEP_CALLS) });
  };

  const { resolution_x, resolution_y } = doc.getRender();
  const title = settings.title || script.title;
  add(
    'settings',
    title ? 'done' : 'open',
    `${title ? `“${title}”` : 'No title'}, ${resolution_x} × ${resolution_y}, ${fps} frames a second`,
    title
      ? []
      : [filmCall('film.settings', { title: '<title>', logline: '<what it is about, in a sentence>' })],
  );

  if (written)
    add(
      'script',
      scenes.length ? 'done' : 'partly',
      scenes.length
        ? `${count(scenes.length, 'scene')}, ${count(
            script.scenes.reduce((n, s) => n + s.lines.length, 0),
            'line',
          )}, reads as ${Math.round(script.seconds)} s`
        : 'It has no scene: a scene begins with a heading such as INT. KITCHEN - DAY',
    );
  else
    add(
      'script',
      film.shots.length ? 'optional' : 'open',
      film.shots.length
        ? 'None: the film is made of shots alone. Acting, voices and subtitles can come from a script'
        : 'None yet: scenes with headings (INT. KITCHEN - DAY), what is seen, who says what, in Fountain',
      [filmCall('film.script_set', { text: '<the script>' })],
    );

  breakdown();
  cast();
  sets();
  shots();
  voices();
  acting();
  effects();
  light();
  look();
  titles();
  sound();
  subtitles();
  check();
  return out;

  function breakdown(): void {
    if (!scenes.length) return add('breakdown', 'none', 'It is made from a script');
    const known = new Set(settings.cast.map((r) => r.name.toUpperCase()));
    const roles = script.cast.filter((r) => !isGroupName(r.name));
    const kept = roles.filter((r) => known.has(r.name)).length;
    const noted = scenes.filter((s) => settings.scenes[s.number]).length;
    const state = stateOf(kept + noted, roles.length + scenes.length);
    add(
      'breakdown',
      state,
      `${kept} of ${count(roles.length, 'role')} and ${noted} of ${count(scenes.length, 'scene')} are kept in the film`,
      state === 'done' ? [] : [filmCall('film.script_breakdown', { apply: true })],
    );
  }

  function cast(): void {
    const people = script.cast.filter((r) => !isNarratorName(r.name) && !isGroupName(r.name));
    if (!people.length) return add('cast', 'none', 'The script names nobody who is seen');
    const missing = people.filter((r) => !roleActor(doc, r.name));
    const told = (r: RoleBreakdown) =>
      `${r.name} (${[r.kind ?? 'no kind known', r.description].filter(Boolean).join(': ')})`;
    add(
      'cast',
      stateOf(people.length - missing.length, people.length),
      missing.length
        ? `Not in the scene yet: ${few(missing.map(told), 6)}. Give each their own hair, clothes and colours`
        : `${few(people.map((r) => r.name))} ${people.length > 1 ? 'are' : 'is'} in the scene`,
      missing.map(castCall),
    );
  }

  function sets(): void {
    if (!scenes.length) {
      const n = listSets(doc).length;
      return add('sets', n ? 'done' : film.shots.length ? 'optional' : 'open', n ? count(n, 'set') : 'None', [
        ...(n ? [] : [filmCall('set.create', { kind: '<kind>' })]),
      ]);
    }
    const has = (s: ScriptScene) => {
      const set = settings.scenes[s.number]?.set;
      return !!set && !!doc.getCollection(set);
    };
    const missing = scenes.filter((s) => !has(s));
    // one new set for a kind of place; the other scenes there are given it in the next round
    const made = new Set<string>();
    const calls = missing.flatMap((s) => {
      const c = setCall(doc, s, scenes);
      if (c.operator !== 'set.create') return [c];
      const { scene: _, ...place } = c.params;
      const key = 'variant' in place ? JSON.stringify(place) : s.place;
      if (made.has(key)) return [];
      made.add(key);
      return [c];
    });
    add(
      'sets',
      stateOf(scenes.length - missing.length, scenes.length),
      missing.length
        ? `Without a set: ${few(missing.map((s) => `${s.number} (${s.heading})`))}. Scenes can share one`
        : `${count(scenes.length, 'scene')} in ${count(new Set(scenes.map((s) => settings.scenes[s.number]!.set)).size, 'set')}`,
      calls,
    );
  }

  function shots(): void {
    const missing = scenes.filter((s) => !shotsOf(s.number).length);
    const blind = film.shots.filter((s) => !s.shot.camera || !doc.getObject(s.shot.camera));
    if (!film.shots.length)
      return add(
        'shots',
        'open',
        'None yet',
        scenes.length
          ? [filmCall('film.shots_from_script')]
          : [filmCall('desk.shot_add', { name: '010', framing: 'wide', solve: true })],
      );
    const seconds = (film.length / fps).toFixed(1);
    add(
      'shots',
      missing.length || blind.length ? 'partly' : 'done',
      `${count(film.shots.length, 'shot')}, ${seconds} s` +
        `${missing.length ? `; none for scene ${few(missing.map((s) => s.number))}` : ''}` +
        `${blind.length ? `; without a camera: ${few(blind.map((s) => s.shot.name))}` : ''}`,
      [
        ...missing.map((s) => filmCall('film.shots_from_script', { scene: s.number })),
        ...(blind.length
          ? [filmCall('desk.shot_solve', { shots: blind.slice(0, 50).map((s) => s.shot.id) })]
          : []),
      ],
    );
  }

  function voices(): void {
    const lines = scenes.flatMap((s) => s.lines);
    if (!lines.length) return add('voices', 'none', 'Nobody speaks in the script');
    const heard = new Map<string, number>();
    for (const s of strips) {
      const speech = s.strip.sound ? doc.getSound(s.strip.sound)?.speech : null;
      if (!speech) continue;
      const key = spokenKey(speech.speaker, speech.text);
      heard.set(key, (heard.get(key) ?? 0) + 1);
    }
    const silent = lines.filter((l) => {
      const key = spokenKey(l.speaker, l.text);
      const n = heard.get(key) ?? 0;
      heard.set(key, n - 1);
      return n <= 0;
    });
    add(
      'voices',
      stateOf(lines.length - silent.length, lines.length),
      silent.length
        ? `${lines.length - silent.length} of ${count(lines.length, 'line')} can be heard`
        : `${count(lines.length, 'line')} spoken`,
      silent.length ? [filmCall('sound.speak_script')] : [],
    );
  }

  function acting(): void {
    const played = scenes.filter((s) => shotsOf(s.number).length);
    if (!played.length)
      return add(
        'acting',
        scenes.length ? 'open' : 'none',
        scenes.length ? 'It needs shots first' : 'No script to act',
      );
    const still = scenesWithoutActing(doc, script.scenes);
    const peopled = played.filter((s) => s.characters.some((c) => roleActor(doc, c)));
    if (!peopled.length) return add('acting', 'none', 'Nobody is seen in the scenes');
    add(
      'acting',
      stateOf(peopled.length - still.length, peopled.length),
      still.length
        ? `Nobody moves in scene ${few(still)}`
        : `The people of ${count(peopled.length, 'scene')} act`,
      still.length ? [filmCall('film.perform', still.length === peopled.length ? {} : { scene: still })] : [],
    );
  }

  function effects(): void {
    const there = doc.listObjects().filter((x) => x.effect);
    const wanted = scenes.flatMap((s) => spokenEffects(s).map((preset) => ({ preset, scene: s.number })));
    /** Whether an effect that shows it is seen in the scene. */
    const seen = (w: { preset: EffectPresetName; scene: string }): boolean =>
      there.some((o) => {
        if (![w.preset, ...(LIKE[w.preset] ?? [])].some((k) => k === o.effect!.preset)) return false;
        const own = ownScenes(o);
        if (own && !own.includes(w.scene)) return false;
        const set = setAround(doc, o.collection);
        const plays = settings.scenes[w.scene]?.set;
        return !set || !plays || set === plays;
      });
    const missing = wanted.filter((w) => !seen(w));
    const names = [...new Set(there.map((o) => o.effect!.preset.replace(/_/g, ' ')))];
    if (!wanted.length)
      return add(
        'effects',
        there.length ? 'done' : 'optional',
        there.length ? few(names) : 'The script asks for none',
      );
    // what falls or drifts all around is one effect for all its scenes; what has a place is one for each
    const calls = new Map<string, { preset: EffectPresetName; scenes: string[] }>();
    for (const w of missing) {
      const around = EFFECT_PRESETS[w.preset].kind === 'AROUND';
      const key = around ? w.preset : `${w.preset} ${w.scene}`;
      const c = calls.get(key);
      if (c) c.scenes.push(w.scene);
      else calls.set(key, { preset: w.preset, scenes: [w.scene] });
    }
    add(
      'effects',
      stateOf(wanted.length - missing.length, wanted.length),
      missing.length
        ? `The script speaks of ${few(
            [...new Set(missing.map((w) => w.preset))].map(
              (k) =>
                `${k.replace(/_/g, ' ')} (scene ${missing.flatMap((w) => (w.preset === k ? w.scene : [])).join(', ')})`,
            ),
          )}`
        : few(names),
      [...calls.values()].map(({ preset, scenes: numbers }) => {
        const { use } = filmLibrary({ kind: 'effect', limit: 1000 }).matches.find((m) => m.id === preset)!;
        const { frame: _, ...params } = use.params;
        // (without a frame it happens where its scene begins)
        return filmCall(use.operator, { ...params, scene: numbers.length > 1 ? numbers : numbers[0] });
      }),
    );
  }

  function light(): void {
    if (!film.shots.length)
      return add('light', scenes.length ? 'open' : 'optional', 'It is laid for shots with cameras');
    const rigs = listRigs(doc);
    if (!scenes.length)
      return add(
        'light',
        rigs.length ? 'done' : 'optional',
        rigs.length ? count(rigs.length, 'rig') : 'As it is in the scene; light_rig.add gives a person lamps',
      );
    const played = scenes.filter((s) => shotsOf(s.number).some((x) => x.shot.camera));
    const other = played.flatMap((s) => {
      const hour = missingHour(doc, s);
      return hour ? [{ scene: s.number, hour }] : [];
    });
    const peopled = played.filter((s) => s.characters.some((c) => roleActor(doc, c)));
    const lit = new Map(peopled.map((s) => [s.number, sceneLit(doc, s.number, rigs)]));
    const dark = [...lit].flatMap(([n, how]) => (how === null || how === 'OLD' ? [n] : []));
    const old = dark.filter((n) => lit.get(n) === 'OLD');
    const never = dark.filter((n) => lit.get(n) === null);
    const all = peopled.length + other.length;
    if (!all) return add('light', 'none', 'Nobody is seen who needs lamps, and the sets have their hours');
    add(
      'light',
      stateOf(all - dark.length - other.length, all),
      [
        ...(other.length
          ? [`By their headings it is another hour: ${few(other.map((x) => `scene ${x.scene} (${x.hour})`))}`]
          : []),
        ...(never.length ? [`Nobody has lit the people of scene ${few(never)}`] : []),
        ...(old.length ? [`Scene ${few(old)} has changed since it was lit`] : []),
        ...(other.length || dark.length
          ? []
          : [
              `The people of ${count(peopled.length, 'scene')} have their light, ${count(rigs.length, 'rig')} of lamps`,
            ]),
      ].join('. '),
      [
        ...(other.length
          ? [filmCall('set.time_of_day', { time: 'SCRIPT', id: other.map((x) => x.scene) })]
          : []),
        ...(dark.length
          ? [filmCall('light_rig.auto', dark.length === peopled.length ? {} : { scene: dark })]
          : []),
      ],
    );
  }

  function look(): void {
    const own = Object.values(settings.scenes).filter((s) => s.look && Object.keys(s.look).length).length;
    if (isNeutralLook({ ...settings.look }) && !own)
      return add(
        'look',
        film.shots.length ? 'open' : 'optional',
        'None: pictures as they come out of the camera (look.describe {"presets": true} tells the ready ones)',
        [filmCall('look.apply_preset', { preset: '<look>', target: 'film' })],
      );
    add(
      'look',
      'done',
      `${lookWords(settings.look) || 'neutral'}${own ? `; ${count(own, 'scene')} of their own` : ''}`,
    );
  }

  function sound(): void {
    const on = (bus: StripData['bus']) =>
      strips.filter((s) => s.strip.type === 'SOUND' && s.strip.bus === bus);
    const music = on('MUSIC');
    const nothing = !film.shots.length;
    const ends = Math.max(0, ...music.map((s) => s.start + s.length));
    const short = music.length && film.length - ends > 1.5 * fps ? (film.length - ends) / fps : 0;
    add(
      'music',
      short ? 'partly' : music.length ? 'done' : nothing ? 'optional' : 'open',
      music.length
        ? `${few(music.map((s) => s.strip.name))}${short ? `, which ends ${short.toFixed(1)} s before the film does` : ''}`
        : 'None',
      music.length && !short
        ? []
        : [filmCall('sound.score', scenes.length ? { by_scene: true } : { mood: '<mood>' })],
    );

    const beds = on('AMBIENCE');
    const covers = (list: readonly FilmStrip[], shots: readonly FilmShot[]) =>
      shots.some((x) => list.some((s) => s.start < x.start + x.length && s.start + s.length > x.start));
    const played = scenes.filter((s) => shotsOf(s.number).length);
    const bare = played.filter((s) => !covers(beds, shotsOf(s.number)));
    if (played.length)
      add(
        'ambience',
        stateOf(played.length - bare.length, played.length),
        bare.length
          ? `Nothing sounds under scene ${few(bare.map((s) => s.number))}`
          : `Under ${count(played.length, 'scene')}`,
        bare.map((s) => {
          const mine = shotsOf(s.number);
          const last = mine[mine.length - 1];
          const { generator, params } = placeSound(doc, s);
          return filmCall('sound.place', {
            generator,
            ...(Object.keys(params).length ? { params } : {}),
            shot: mine[0].shot.id,
            length: Math.round(last.start + last.length - mine[0].start),
          });
        }),
      );
    else
      add(
        'ambience',
        beds.length ? 'done' : nothing ? 'optional' : 'open',
        beds.length ? count(beds.length, 'strip') : 'None',
        [...(beds.length ? [] : [filmCall('sound.place', { generator: 'ambience.room', frame: 0 })])],
      );

    const effects = on('EFFECTS');
    // what the script names in capitals is meant to be heard
    const named = script.sounds.flatMap((x) => {
      const [m] = filmLibrary({ search: x.name, kind: 'sound', limit: 1 }).matches;
      const first = x.scenes.flatMap((n) => shotsOf(n))[0];
      return m && first ? [filmCall(m.use.operator, { ...m.use.params, shot: first.shot.id })] : [];
    });
    add(
      'sounds',
      effects.length ? 'done' : nothing ? 'optional' : 'open',
      effects.length
        ? `${count(effects.length, 'sound')}: ${few([...new Set(effects.map((s) => s.strip.name))])}`
        : `None: steps, doors, things that are put down${script.sounds.length ? `; the script names ${few(script.sounds.map((s) => s.name))}` : ''}`,
      effects.length ? [] : named,
    );
  }

  function subtitles(): void {
    const there = strips.filter((s) => s.strip.type === 'SUBTITLE').length;
    const lines = scenes.some((s) => s.lines.length);
    add(
      'subtitles',
      there ? 'done' : lines ? 'optional' : 'none',
      there ? count(there, 'subtitle') : lines ? 'None' : 'Nobody speaks',
      there || !lines ? [] : [filmCall('film.subtitles')],
    );
  }

  function titles(): void {
    const cards = strips.filter((s) => s.strip.type === 'TITLE');
    const last = film.shots[film.shots.length - 1];
    const end = last ? last.start + last.length : 0;
    const opening = cards.some((s) => s.start < Math.max(end / 4, 15 * fps));
    const credits = cards.some((s) => s.start + s.length > end);
    add(
      'titles',
      film.shots.length ? stateOf(Number(opening) + Number(credits), 2) : 'optional',
      `${opening ? 'An opening title' : 'No opening title'}, ${credits ? 'credits at the end' : 'no credits'}`,
      [
        ...(opening
          ? []
          : [
              filmCall('film.title', {
                preset: 'OPENING',
                ...(title ? { text: title } : { text: '<title>' }),
              }),
            ]),
        ...(credits
          ? []
          : [creditsCall(doc, script.cast) ?? filmCall('film.settings', { author: '<who makes it>' })]),
      ],
    );
  }

  function check(): void {
    if (!film.shots.length) return add('check', 'optional', 'There is nothing to check yet');
    const list = o.findings ?? filmChecks(doc, { desk: false, breakdown: script });
    const n = (s: FilmFinding['severity']) => list.filter((f) => f.severity === s).length;
    const bad = n('error') + n('warning');
    add(
      'check',
      bad ? 'partly' : 'done',
      `${count(n('error'), 'error')}, ${count(n('warning'), 'warning')}, ${count(n('info'), 'hint')}${o.findings ? '' : ' (without continuity)'}`,
      bad ? list.filter((f) => f.severity !== 'info' && f.call).map((f) => f.call!) : [],
    );
  }
}

/** The step to go on with: the first that is open or half done. */
export const nextFilmStep = (steps: readonly FilmStep[]): FilmStep | null =>
  steps.find((s) => s.state === 'open' || s.state === 'partly') ?? null;
