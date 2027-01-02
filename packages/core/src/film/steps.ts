import type { SceneDoc } from '../doc/scene-doc';
import type { StripData } from '../doc/film-types';
import type { ObjectData } from '../doc/types';
import { ownScenes } from '../eval/shot-scene';
import type { CREATURES } from '../fx/crowd/creatures';
import { crowdOf } from '../fx/crowd/data';
import { setAround } from '../fx/home';
import { EFFECT_PRESETS, type EffectPresetName } from '../fx/presets';
import { swarmOf } from '../fx/swarm';
import { collectionMembers } from '../instancing/collections';
import { isNeutralLook } from '../look/settings';
import { lookWords } from '../look/words';
import type { Vec3 } from '../math/types';
import { textureUses } from '../paint/assign';
import { isLeafEntry } from '../sets/leaves';
import { sceneLit } from '../sets/light/lit';
import { listRigs } from '../sets/light/rig-write';
import { listSets, type SetRecord } from '../sets/write';
import { isGroupName, isNarratorName } from './beats';
import { filmBreakdown, spokenKey, type RoleBreakdown, type ScriptBreakdown } from './breakdown';
import { castCalls, creditsCall, filmCall, setCall, type FilmCall } from './calls';
import { filmChecks, type FilmFinding } from './checks';
import { missingCostumes } from './costume-calls';
import { heldCalls, heldThings, scenesWithout } from './held';
import { filmLibrary } from './library';
import { scenesWithoutActing } from './perform';
import { missingHour } from './scene-set';
import { isOnlyHeard, type ScriptScene } from './scenes';
import { lackingScenes } from './script-changes';
import { isCalled } from './stage-marks';
import { roleActor } from './stage-shots';
import { standingCalls, standingThings } from './standing';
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
  things: 'What stands there and lies in their hands',
  shots: 'The shots and their cameras',
  voices: 'The voices',
  acting: 'The acting',
  effects: 'Weather, fire, magic',
  surfaces: 'What things are made of',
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

/** Effects by the names of the library (film/library.ts): those of fx.add, and those with an operator of their own. */
type EffectName = EffectPresetName | 'swarm' | 'lightning' | 'crowd' | 'audience' | 'passers_by' | FlockName;
type FlockName = keyof typeof CREATURES;

/** Weather, fire and the like in the words of a script, with the effect that shows it. The first counts. */
const EFFECT_WORDS: readonly (readonly [RegExp, EffectName])[] = [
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
  [/\b(?:bank|wall) of fog\b|\bfog ?bank\b|\bthick fog\b|\bfog rolls in\b/i, 'fog_bank'],
  [/\bfog\b|\bmist\b/i, 'fog_wisps'],
  [/\b(?:through|above|among|into) (?:the |a )?clouds?\b(?! of\b)|\bsea of clouds\b/i, 'cloud'],
  [/\blightning\b|\bthunder ?(?:storm|bolt)s?\b/i, 'lightning'],
  [/\bsplash(?:es|ing)?\b/i, 'splash'],
  [/\bbubbles?\b/i, 'bubbles'],
  [/\bfalling leaves\b|\bleaves (?:fall|swirl|blow|dance|whirl)\b/i, 'leaves'],
  [/\bpetals?\b/i, 'petals'],
  [/\bembers?\b/i, 'embers'],
  [/\bdust (?:motes?|dances|floats|hangs)\b/i, 'dust_motes'],
  [/\bconfetti\b/i, 'confetti'],
  [/\bportal\b/i, 'portal'],
  [/\bwaterfall\b/i, 'waterfall_mist'],
  [/\baudience\b|\bspectators\b/i, 'audience'],
  [/\bpassers-?by\b|\bpedestrians\b/i, 'passers_by'],
  [/\bcrowds?\b|\b(?:onlookers|bystanders|villagers|townsfolk|townspeople)\b/i, 'crowd'],
  [/\b(?:sea ?)?gulls\b/i, 'GULLS'],
  [/\bravens\b|\bcrows (?:fly|circle|rise|scatter|caw)\b|\bflock of crows\b/i, 'CROWS'],
  [/\bpigeons\b|\bdoves\b/i, 'PIGEONS'],
  [/\bgeese\b/i, 'GEESE'],
  [/\bbats (?:fly|flutter|hang|circle|rise|burst)\b|\b(?:cloud|colony|swarm) of bats\b/i, 'BATS'],
  [/\b(?:school|shoal) of (?:\w+ )?fish\b|\bfish (?:swim|dart|glide|scatter)\b/i, 'FISH'],
  [/\bbutterflies\b/i, 'BUTTERFLIES'],
  [/\bswallows (?:fly|dart|circle)\b|\bsparrows\b|\bstarlings\b|\bflock of birds\b/i, 'SONGBIRDS'],
  [/\bbirds (?:fly|circle|rise|scatter|dart|wheel)\b/i, 'SONGBIRDS'],
];
/** What falls or drives all around whoever looks, under the open sky. */
const OUTDOORS: ReadonlySet<EffectName> = new Set(['rain', 'downpour', 'snow', 'blizzard', 'sand']);

/** Effects that show the same thing. */
const LIKE: Partial<Record<EffectName, readonly EffectName[]>> = {
  rain: ['downpour'],
  downpour: ['rain'],
  snow: ['blizzard'],
  blizzard: ['snow'],
  fire: ['campfire', 'torch'],
  campfire: ['fire'],
  fireflies: ['swarm'],
  fog_bank: ['fog_wisps'],
  fog_wisps: ['fog_bank'],
  crowd: ['audience', 'passers_by'],
  audience: ['crowd'],
  passers_by: ['crowd'],
};

/** The effects the words of a scene ask for. */
function spokenEffects(scene: ScriptScene): EffectName[] {
  const said = [scene.heading, ...scene.action].join('\n');
  const out: EffectName[] = [];
  for (const [re, name] of EFFECT_WORDS)
    if (re.test(said) && !out.includes(name) && !out.some((x) => LIKE[x]?.includes(name))) out.push(name);
  return out;
}

/** The effect an object is, by the names of the library; null for none. */
function effectOf(o: ObjectData): string | null {
  if (o.effect) return o.effect.preset;
  if (swarmOf(o)) return 'swarm';
  const crowd = crowdOf(o);
  if (crowd) {
    if (crowd.move.form === 'WALKING') return 'passers_by';
    return crowd.move.form === 'STANDING' ? 'crowd' : String(crowd.asked?.kind ?? 'flock');
  }
  const bolt = o.modifiers?.find((m) => m.type === 'BOLT');
  return bolt ? (BOLT_NAMES[String(bolt.params.kind)] ?? null) : null;
}
const BOLT_NAMES: Readonly<Record<string, string>> = {
  LIGHTNING: 'lightning',
  ARC: 'electric arc',
  BEAM: 'beam',
};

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
  const lacking = lackingScenes(doc, scenes);
  const undressed = missingCostumes(doc, script);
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
  things();
  shots();
  voices();
  acting();
  effects();
  surfaces();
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
    const people = script.cast.filter(
      (r) => !isNarratorName(r.name) && !isGroupName(r.name) && !isOnlyHeard(script.scenes, r.name),
    );
    if (!people.length) return add('cast', 'none', 'The script names nobody who is seen');
    const missing = people.filter((r) => !roleActor(doc, r.name));
    const told = (r: RoleBreakdown) =>
      `${r.name} (${[r.kind ?? 'no kind known', r.description].filter(Boolean).join(': ')})`;
    const other = undressed.filter((c) => !c.shots);
    add(
      'cast',
      missing.length
        ? stateOf(people.length - missing.length, people.length)
        : other.length
          ? 'partly'
          : 'done',
      missing.length
        ? `Not in the scene yet: ${few(missing.map(told), 6)}. The calls read their looks from what the script says, no two alike`
        : `${few(people.map((r) => r.name))} ${people.length > 1 ? 'are' : 'is'} in the scene` +
            (other.length
              ? `. In other clothes by the script: ${few(other.map((c) => `${c.who} in scene ${c.scene} (${c.wears})`))}`
              : ''),
      missing.length ? castCalls(people, missing) : other.map((c) => c.call),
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

  /** What the script puts into hands has to be there before shots show it and people take it. */
  function things(): void {
    const held = heldThings(scenes);
    // what somebody takes later is made to fit a hand, and put where it is said to stand
    const stand = standingThings(doc, scenes).filter((t) => !held.some((h) => h.noun === t.noun));
    const lacking = stand.filter((t) => !t.there);
    const all = [...held, ...stand];
    if (!all.length)
      return add('things', 'none', 'The script puts nothing there and nothing into their hands');
    const missing = held.flatMap((t) => {
      const lack = scenesWithout(doc, t);
      return lack.length ? [{ ...t, scenes: lack }] : [];
    });
    const named = (list: readonly { what: string; scenes: string[] }[]): string =>
      few(list.map((t) => `${t.what} (scene ${t.scenes.join(', ')})`));
    const about = [
      ...(lacking.length ? [`The script has in its place what its set has not: ${named(lacking)}`] : []),
      ...(missing.length
        ? [
            `Nothing in the project is called so and fits into a hand: ${named(missing)}. Without it nobody can take, hold or give it`,
          ]
        : []),
    ];
    add(
      'things',
      // (what the set has of its own is no step made)
      stateOf(held.length - missing.length, held.length + lacking.length),
      about.length ? about.join('. ') : few([...new Set(all.map((t) => t.what))]),
      [...standingCalls(doc, lacking, scenes), ...missing.flatMap((t) => heldCalls(doc, t, scenes))],
    );
  }

  function shots(): void {
    const missing = scenes.filter((s) => !shotsOf(s.number).length);
    const blind = film.shots.filter((s) => !s.shot.camera || !doc.getObject(s.shot.camera));
    const other = lacking.map((l) => l.scene.number);
    const changing = undressed.filter((c) => c.shots);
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
      missing.length || blind.length || other.length || changing.length ? 'partly' : 'done',
      `${count(film.shots.length, 'shot')}, ${seconds} s` +
        `${missing.length ? `; none for scene ${few(missing.map((s) => s.number))}` : ''}` +
        `${other.length ? `; scene ${few(other)} ${other.length > 1 ? 'were' : 'was'} rewritten since` : ''}` +
        `${blind.length ? `; without a camera: ${few(blind.map((s) => s.shot.name))}` : ''}` +
        `${changing.length ? `; not yet changed: ${few(changing.map((c) => `${c.who} from ${c.shots![0].shot.name} on (${c.wears})`))}` : ''}`,
      [
        ...missing.map((s) => filmCall('film.shots_from_script', { scene: s.number })),
        // (where it looks like another scene it is only told what would become of the shots)
        ...lacking.flatMap(({ scene: { number: scene }, doubt }) =>
          doubt === 'TWICE' ? [] : [filmCall('film.conform', doubt ? { scene } : { scene, apply: true })],
        ),
        ...(blind.length
          ? [filmCall('desk.shot_solve', { shots: blind.slice(0, 50).map((s) => s.shot.id) })]
          : []),
        ...changing.map((c) => c.call),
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
      // (a line that no shot has is given one first)
      silent.length > lacking.reduce((n, l) => n + l.unheard.length, 0)
        ? [filmCall('sound.speak_script')]
        : [],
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
    const there = doc.listObjects().flatMap((o) => {
      const name = effectOf(o);
      return name ? [{ o, name }] : [];
    });
    // the rain on the window of a room is not in the room
    const wanted = scenes.flatMap((s) =>
      spokenEffects(s)
        .filter((name) => s.int_ext !== 'INT' || !OUTDOORS.has(name))
        .map((name) => ({ name, scene: s.number })),
    );
    /** Whether an effect that shows it is seen in the scene. */
    const seen = (w: { name: EffectName; scene: string }): boolean =>
      there.some(({ o, name }) => {
        if (![w.name, ...(LIKE[w.name] ?? [])].some((k) => k === name)) return false;
        const own = ownScenes(o);
        if (own && !own.includes(w.scene)) return false;
        const set = setAround(doc, o.collection);
        const plays = settings.scenes[w.scene]?.set;
        return !set || !plays || set === plays;
      });
    const missing = wanted.filter((w) => !seen(w));
    const plain = (name: string): string => name.replace(/_/g, ' ').toLowerCase();
    const names = [...new Set(there.map((x) => plain(x.name)))];
    if (!wanted.length)
      return add(
        'effects',
        there.length ? 'done' : 'optional',
        there.length ? few(names) : 'The script asks for none',
      );
    // what falls or drifts all around is one effect for all its scenes; what has a place is one for each
    const calls = new Map<string, { name: EffectName; scenes: string[] }>();
    for (const w of missing) {
      const around = w.name in EFFECT_PRESETS && EFFECT_PRESETS[w.name as EffectPresetName].kind === 'AROUND';
      const key = around ? w.name : `${w.name} ${w.scene}`;
      const c = calls.get(key);
      if (c) c.scenes.push(w.scene);
      else calls.set(key, { name: w.name, scenes: [w.scene] });
    }
    add(
      'effects',
      stateOf(wanted.length - missing.length, wanted.length),
      missing.length
        ? `The script speaks of ${few(
            [...new Set(missing.map((w) => w.name))].map(
              (k) =>
                `${plain(k)} (scene ${missing.flatMap((w) => (w.name === k ? w.scene : [])).join(', ')})`,
            ),
          )}`
        : few(names),
      [...calls.values()].map(({ name, scenes: numbers }) => {
        const { use } = filmLibrary({ kind: 'effect', limit: 1000 }).matches.find((m) => m.id === name)!;
        const { frame: _, ...params } = use.params;
        const at = 'location' in params ? placeCalled(plain(name), numbers[0]) : null;
        // (without a frame it happens where its scene begins)
        return filmCall(use.operator, {
          ...params,
          ...(at ? { location: at } : {}),
          scene: numbers.length > 1 ? numbers : numbers[0],
        });
      }),
    );
  }

  /** Where what a scene calls so stands in its set: the flames of a campfire are on its logs. */
  function placeCalled(what: string, scene: string): Vec3 | null {
    const set = settings.scenes[scene]?.set;
    if (!set || !doc.getCollection(set)) return null;
    const o = collectionMembers(doc, set).find((x) => x.type === 'MESH' && isCalled(x.name, what) === 2);
    if (!o) return null;
    const m = doc.worldMatrix(o.id);
    return [m[12], m[13], m[14]].map((v) => Math.round(v * 1000) / 1000) as Vec3;
  }

  /** Boards, bricks, wool where plain colours are: a matter of taste, so the film lacks nothing without them. */
  function surfaces(): void {
    // (the pictures of hair and leaves are their shapes)
    const patterned = (materials: readonly (string | null)[]): boolean =>
      materials.some((id) => {
        const m = id ? doc.getMaterial(id) : null;
        return !!m && !m.strands && textureUses(doc, m).length > 0;
      });
    const ofSet = (s: SetRecord): string[] =>
      Object.entries(s.materials).flatMap(([entry, id]) => (isLeafEntry(entry) ? [] : id));
    const players = new Set(
      scenes.flatMap((s) => s.characters.map((c) => roleActor(doc, c))).filter((id) => id !== null),
    );
    const all = [
      ...listSets(doc).map((s) => ({ name: s.name, has: patterned(ofSet(s)) })),
      ...[...players].map((id) => ({
        name: doc.getObject(id)!.name,
        has: doc.childrenOf(id).some((o) => patterned(o.material_slots)),
      })),
    ];
    const plain = all.filter((x) => !x.has).map((x) => x.name);
    const dressed = all.filter((x) => x.has).map((x) => x.name);
    if (!all.length) return add('surfaces', 'none', 'There is no set and nobody to dress');
    add(
      'surfaces',
      plain.length ? 'optional' : 'done',
      [
        ...(dressed.length ? [`Boards, stone, cloth on ${few(dressed)}`] : []),
        ...(plain.length ? [`Plain colours on ${few(plain)}`] : []),
      ].join('. '),
      plain.length ? [filmCall('texture.dress', { on: plain })] : [],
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
    // an exposure that came with the light of a scene is no look anybody chose
    const own = Object.values(settings.scenes).filter((s) =>
      Object.keys(s.look ?? {}).some((k) => k !== 'exposure' || s.look!.exposure !== s.lit_exposure),
    ).length;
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
        bare.length
          ? [
              settings.sound_design
                ? filmCall('sound.ambience', { scene: bare.map((s) => s.number), again: true })
                : filmCall('sound.design'),
            ]
          : [],
      );
    else
      add(
        'ambience',
        beds.length ? 'done' : nothing ? 'optional' : 'open',
        beds.length ? count(beds.length, 'strip') : 'None',
        beds.length
          ? []
          : [
              nothing
                ? filmCall('sound.place', { generator: 'ambience.room', frame: 0 })
                : filmCall('sound.design'),
            ],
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
      effects.length ? [] : [...(nothing ? [] : [filmCall('sound.design')]), ...named],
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

/** The step to go on with: the first open or half done one that there are calls for, else the first at all. */
export function nextFilmStep(steps: readonly FilmStep[]): FilmStep | null {
  const missing = steps.filter((s) => s.state === 'open' || s.state === 'partly');
  return missing.find((s) => s.calls.length > 0) ?? missing[0] ?? null;
}
