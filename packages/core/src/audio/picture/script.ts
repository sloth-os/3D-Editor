import { filmLibrary } from '../../film/library';
import { heardLines } from '../../film/script-lines';
import { sceneTimes } from '../../film/scene-times';
import { thingNamed } from '../../film/stage-shots';
import type { Vec3 } from '../../math/types';
import { seedOf, type SoundCue, type SoundSource } from './cue';
import type { PictureReader } from './reader';

/*
 * The sounds the words of the script name: a horn, a knock, a door that slams, an owl. Each at the moment
 * its sentence has in the picture.
 */

interface Said {
  what: string;
  re: RegExp;
  source: SoundSource | ((text: string) => SoundSource);
  gain?: number;
}

const s = (generator: string, params: Record<string, unknown> = {}): SoundSource => ({ generator, params });
const door =
  (action: string, creak = 0.2) =>
  (text: string) =>
    s('sfx.door', {
      action,
      creak: /creak|old|rust/i.test(text) ? 0.8 : creak,
      kind: /car door/i.test(text)
        ? 'CAR'
        : /gate/i.test(text)
          ? 'GATE'
          : /iron|steel|metal|hatch/i.test(text)
            ? 'METAL'
            : /heavy|castle/i.test(text)
              ? 'HEAVY'
              : /cupboard|cabinet/i.test(text)
                ? 'CUPBOARD'
                : 'WOOD',
    });
const counted = (text: string, usual: number): number => {
  const words = ['zero', 'once', 'twice', 'three times', 'four times', 'five times', 'six times'];
  const n = words.findIndex((w, i) => i > 0 && new RegExp(`\\b${w}\\b`, 'i').test(text));
  return n > 0 ? n : usual;
};

/** The first that fits of each `what` counts. */
const SAID: readonly Said[] = [
  {
    what: 'horn',
    re: /\b(?:fog ?horns?|(?:boat|ship|ferry|steamer)(?:['’]s)? (?:horn|whistle)s?|horn .*(?:boat|ship))\b/i,
    source: s('sfx.horn', { kind: 'SHIP', times: 1, seconds: 2.4 }),
  },
  {
    what: 'train whistle',
    re: /\btrain(?:['’]s)? (?:whistles?|horn)\b/i,
    source: s('sfx.horn', { kind: 'STEAM_WHISTLE', seconds: 1.6 }),
  },
  {
    what: 'horn',
    re: /\b(?:car|truck|taxi|bus)(?:['’]s)? horns?\b|\bhonk\w*\b|\bhorn blares\b/i,
    source: (t) => s('sfx.horn', { kind: 'CAR', times: counted(t, 2), seconds: 0.4 }),
  },
  {
    what: 'knocking',
    re: /\bknock(?:s|ing)?\b(?! (?:over|down|out|him|her|it))/i,
    source: (t) => s('sfx.knock', { on: /glass|window/i.test(t) ? 'GLASS' : 'WOOD', knocks: counted(t, 3) }),
  },
  {
    what: 'door',
    re: /\b(?:door|gate|hatch|lid)\b[^.]*\b(?:slams?|bangs?|crash\w*)\b|\bslams?\b[^.]*\b(?:door|gate|hatch)\b/i,
    source: door('SLAM'),
  },
  {
    what: 'door',
    re: /\b(?:door|gate|hatch)\b[^.]*\b(?:opens?|creaks?|swings?|flies open)\b|\b(?:opens?|pushes open|unlocks?)\b[^.]*\b(?:door|gate|hatch)\b|\bsteps? (?:out of|through|in through) (?:the|a|an|her|his) (?:\w+ )?door\b/i,
    source: door('OPEN', 0.35),
  },
  {
    what: 'door',
    re: /\b(?:door|gate|hatch)\b[^.]*\b(?:closes?|shuts?|clicks?)\b|\b(?:closes?|shuts?|locks?)\b[^.]*\b(?:door|gate|hatch)\b/i,
    source: door('CLOSE'),
  },
  {
    what: 'telephone',
    re: /\b(?:tele)?phones?\b[^.]*\b(?:rings?|buzz\w*|vibrat\w*)\b/i,
    source: (t) => s('sfx.phone', { kind: /mobile|cell|buzz|vibrat/i.test(t) ? 'MOBILE' : 'OLD', rings: 2 }),
  },
  { what: 'doorbell', re: /\bdoor ?bell\b/i, source: s('sfx.bell', { kind: 'DOORBELL', times: 1 }) },
  {
    what: 'alarm clock',
    re: /\balarm clock\b[^.]*\b(?:rings?|goes|shrills?)\b/i,
    source: s('sfx.alarm', { kind: 'CLOCK_BELL', seconds: 2.5 }),
  },
  { what: 'siren', re: /\bsirens?\b/i, source: s('sfx.alarm', { kind: 'POLICE', seconds: 5 }), gain: -6 },
  {
    what: 'alarm',
    re: /\balarms?\b[^.]*\b(?:sounds?|rings?|blares?|goes off|shrieks?)\b/i,
    source: s('sfx.alarm', { kind: 'DIGITAL', seconds: 3 }),
  },
  {
    what: 'clock strikes',
    re: /\bclock\b[^.]*\b(?:strikes?|chimes?)\b/i,
    source: (t) => s('sfx.bell', { kind: 'TOWER_CLOCK', times: counted(t, 3) }),
  },
  {
    what: 'bell',
    re: /\bbells?\b[^.]*\b(?:rings?|tolls?|chimes?|jingles?)\b|\brings? (?:the|a) bell\b/i,
    source: (t) =>
      s('sfx.bell', {
        kind: /church|toll|tower/i.test(t)
          ? 'CHURCH'
          : /school/i.test(t)
            ? 'SCHOOL'
            : /cow/i.test(t)
              ? 'COW'
              : /shop/i.test(t)
                ? 'SHOP'
                : 'HAND',
        times: counted(t, 3),
      }),
  },
  {
    what: 'thunder',
    re: /\bthunder(?!cloud)\w*\b|\blightning (?:strikes|cracks|flashes)\b/i,
    source: (t) => s('sfx.thunder', { distance: /distant|far|rumbl/i.test(t) ? 0.75 : 0.25 }),
  },
  {
    what: 'explosion',
    re: /\bexplo(?:des?|sion)\b|\bblows? up\b/i,
    source: s('sfx.explosion', { kind: 'BLAST' }),
    gain: -4,
  },
  {
    what: 'glass breaks',
    re: /\b(?:glass|window|bottle|vase|mirror|lamp)\b[^.]*\b(?:shatters?|breaks?|smash\w*)\b|\b(?:shatters?|breaks?|smash\w*) (?:the|a|an|his|her) (?:glass|window|bottle|vase|mirror)\b/i,
    source: (t) =>
      s('sfx.glass_break', {
        kind: /window|mirror/i.test(t) ? 'WINDOW' : /bottle/i.test(t) ? 'BOTTLE' : 'GLASS',
      }),
  },
  {
    what: 'crash',
    re: /\bcrash(?:es|ing)?\b|\bcollapses into\b/i,
    source: s('sfx.debris', { material: 'WOOD', amount: 0.7, seconds: 1.8 }),
  },
  {
    what: 'splash',
    re: /\bsplash(?:es)?\b|\b(?:falls?|jumps?|dives?|plunges?|drops?) into the (?:water|sea|river|lake|pond|pool)\b/i,
    source: s('sfx.splash', { size: 0.6 }),
  },
  {
    what: 'gust',
    re: /\bwind (?:blows|gusts|slams|tears|rips|snuffs|puts)\b|\bgust\b/i,
    source: s('sfx.whoosh', { size: 0.75, seconds: 2.4, peak: 0.4, tone: 0.05 }),
    gain: -6,
  },
  {
    what: 'switch',
    re: /\b(?:switch(?:es)?|turns?|flicks?|clicks?) (?:it |the \w+ (?:\w+ )?)?(?:on|off)\b|\b(?:light|lamp|bulb|beam)s?\b[^.]*\b(?:goe?s? out(?! (?:over|into|across|to|for))|dies|flickers?|snaps? (?:on|off)|comes? on)\b/i,
    source: s('sfx.switch', { kind: 'TOGGLE' }),
  },
  {
    what: 'car',
    re: /\b(?:car|taxi|truck|van|bus)\b[^.]*\b(?:passes|drives (?:by|past|off|away)|speeds|roars)\b/i,
    source: (t) =>
      s('sfx.engine', { vehicle: /truck|bus|van/i.test(t) ? 'TRUCK' : 'CAR', action: 'PASS', seconds: 5 }),
  },
  {
    what: 'engine',
    re: /\bengine\b[^.]*\b(?:starts?|roars?|coughs?|sputters?)\b|\bstarts? the (?:engine|car|motor)\b/i,
    source: s('sfx.engine', { vehicle: 'OLD_CAR', action: 'START', seconds: 4 }),
  },
  {
    what: 'train',
    re: /\btrain\b[^.]*\b(?:passes|arrives|pulls|roars|rattles|thunders)\b/i,
    source: s('sfx.train', { kind: 'STEAM', action: 'PASS', seconds: 8 }),
  },
  {
    what: 'rocket',
    re: /\brocket\b[^.]*\b(?:launch\w*|lifts? off|takes? off|ignites?|roars?)\b/i,
    source: s('sfx.rocket', { action: 'LAUNCH', seconds: 8 }),
    gain: -6,
  },
  {
    what: 'dog',
    re: /\bdogs?\b[^.]*\b(?:barks?|barking|howls?|growls?|whines?)\b|\bbark(?:s|ing)\b/i,
    source: (t) =>
      s('sfx.dog', {
        kind: /howl/i.test(t) ? 'HOWL' : /growl/i.test(t) ? 'GROWL' : /whin/i.test(t) ? 'WHINE' : 'BARK',
        times: counted(t, 2),
      }),
    gain: -3,
  },
  {
    what: 'cat',
    re: /\b(?:cat|kitten)\b[^.]*\b(?:meows?|purrs?|hisses)\b|\bmeows?\b/i,
    source: (t) => s('sfx.cat', { kind: /purr/i.test(t) ? 'PURR' : /hiss/i.test(t) ? 'HISS' : 'MEOW' }),
  },
  {
    what: 'owl',
    re: /\bowls?\b[^.]*\b(?:hoots?|calls?|cries|screech\w*)\b|\bhoot of an owl\b/i,
    source: s('sfx.owl', { far: 0.4 }),
  },
  { what: 'rooster', re: /\b(?:rooster|cock)\b[^.]*\bcrows?\b/i, source: s('sfx.bird', { kind: 'ROOSTER' }) },
  {
    what: 'gulls',
    re: /\b(?:sea)?gulls?\b[^.]*\b(?:cry|cries|scream\w*|calls?|screech\w*)\b/i,
    source: s('sfx.bird', { kind: 'SEAGULL', phrases: 2 }),
    gain: -4,
  },
  {
    what: 'crow',
    re: /\b(?:crow|raven)s?\b[^.]*\bcaws?\b/i,
    source: s('sfx.bird', { kind: 'CROW', phrases: 2 }),
  },
  {
    what: 'horse',
    re: /\bhorse\b[^.]*\b(?:neighs?|whinn\w+|snorts?)\b/i,
    source: (t) => s('sfx.horse', { kind: /snort/i.test(t) ? 'SNORT' : 'NEIGH' }),
  },
  {
    what: 'roar',
    re: /\b(?:dragon|monster|creature|bear|lion|beast|troll|giant)\b[^.]*\b(?:roars?|growls?|bellows?)\b/i,
    source: (t) => s('sfx.creature', { kind: /growl/i.test(t) ? 'GROWL' : 'ROAR' }),
    gain: -3,
  },
  {
    what: 'applause',
    re: /\bapplau\w+\b|\b(?:crowd|audience|everybody|everyone) (?:claps?|applauds?)\b/i,
    source: s('sfx.applause', { seconds: 5 }),
  },
  {
    what: 'crowd',
    re: /\b(?:crowd|audience|everybody|everyone|children)\b[^.]*\b(?:cheers?|laughs?|gasps?|boos?)\b/i,
    source: (t) =>
      s('sfx.crowd_reaction', {
        kind: /laugh/i.test(t) ? 'LAUGH' : /gasp/i.test(t) ? 'GASP' : /boo/i.test(t) ? 'BOO' : 'CHEER',
        children: /children/i.test(t) ? 1 : 0.2,
      }),
  },
  {
    what: 'magic',
    re: /\b(?:vanish(?:es)?|disappears?|appears?) in (?:a )?(?:puff|cloud)\b|\bpoof\b/i,
    source: s('sfx.magic', { kind: 'POOF' }),
  },
  {
    what: 'magic',
    re: /\b(?:casts? a spell|spell|transforms? into|turns (?:him|her|it|them|\w+ )?into (?:a|an)\b|enchant\w*)\b/i,
    source: s('sfx.magic', { kind: 'TRANSFORM', seconds: 2.4 }),
  },
  {
    what: 'lights wake',
    re: /\b(?:lights?|fireflies|stars|sparks|swarm)\b[^.]*\b(?:wakes?|rises?|stream in|winds? up|swirls?|fills?|gather|dance|glows?|light up)\b/i,
    source: s('sfx.magic', { kind: 'SPARKLE', seconds: 3.5, pitch: 0.6 }),
    gain: -7,
  },
  { what: 'typing', re: /\btyp(?:es|ing)\b/i, source: s('sfx.typing', { kind: 'KEYBOARD', seconds: 3 }) },
  {
    what: 'writing',
    re: /\b(?:writes?|scribbles?|draws?) (?:on|in|a|the|down)\b/i,
    source: s('sfx.typing', { kind: 'PENCIL', seconds: 2.5 }),
  },
  {
    what: 'machine',
    re: /\b(?:machine|motor|gears?|clockwork)\b[^.]*\b(?:whirs?|hums?|rattles?|starts?|clanks?|grinds?)\b/i,
    source: s('sfx.machine', { kind: 'CONTRAPTION', seconds: 4 }),
    gain: -4,
  },
  {
    what: 'boat',
    re: /\bboat\b[^.]*\b(?:turns?|chugs?|motors?|glides?|comes?|approaches|sails?)\b/i,
    source: (t) =>
      s('sfx.boat', { kind: /row|oar/i.test(t) ? 'ROWING' : /sail/i.test(t) ? 'SAIL' : 'MOTOR', seconds: 6 }),
    gain: -4,
  },
];

const FAR = /\b(?:far (?:off|away)|distant|in the distance|somewhere|from afar)\b/i;

/** The sounds of a sentence. */
export function saidSounds(
  text: string,
): { what: string; source: SoundSource; gain: number; far: boolean }[] {
  const out: { what: string; source: SoundSource; gain: number; far: boolean }[] = [];
  for (const x of SAID) {
    if (!x.re.test(text) || out.some((o) => o.what === x.what)) continue;
    const source = typeof x.source === 'function' ? x.source(text) : x.source;
    out.push({ what: x.what, source, gain: x.gain ?? 0, far: FAR.test(text) });
  }
  return out;
}

/** The sounds the action of some scenes names. */
export function scriptCues(r: PictureReader, scenes: ReadonlySet<string>): SoundCue[] {
  const out: SoundCue[] = [];
  const film = r.doc.getFilm();
  for (const number of scenes) {
    const scene = r.scenes.get(number);
    const times = scene && sceneTimes(r.doc, scene, heardLines(r.doc, scene, r.film));
    if (!scene || !times) continue;
    const touched = new Set(
      (film.scenes[number]?.acting?.touches ?? [])
        .filter((t) => /^(?:tap|rattle)$/.test(t.what))
        .map((t) => t.text),
    );
    scene.beats.forEach((b, i) => {
      const time = times.beats[i];
      if (!time || touched.has(b.text)) return;
      const [shown] = r.shownAt(time.from, number);
      if (!shown) return;
      const thing = b.subject || b.object;
      const id = thing ? thingNamed(r.doc, thing, film.scenes[number]?.set ?? null, number) : null;
      const at: Vec3 | null = id ? r.desk.origin(id, time.from) : null;
      const said = saidSounds(b.text);
      // what is written in capitals is meant to be heard: the library knows more words than the list here
      if (!said.length)
        for (const name of b.sounds.slice(0, 2)) {
          const [m] = filmLibrary({ search: name, kind: 'sound', limit: 1 }).matches;
          const { generator, params } = (m?.use.params ?? {}) as Partial<SoundSource>;
          if (generator && !/^(?:ambience|music|voice)\./.test(generator))
            said.push({
              what: name.toLowerCase(),
              source: { generator, params: params ?? {} },
              gain: 0,
              far: FAR.test(b.text),
            });
        }
      said.forEach((x) => {
        const heard = at && !x.far ? r.heardAt(shown.shot, time.from, [{ frame: time.from, at }]) : undefined;
        out.push({
          part: 'SCRIPT',
          key: `script:${number}:${i}:${x.what}`,
          name: x.far ? `${x.what}, far away` : x.what,
          scene: number,
          source: { ...x.source, seed: seedOf(`${number} ${b.text} ${x.what}`) },
          shot: shown.shot.shot.id,
          // a breath after the picture is there
          at: shown.at + Math.min(6, (time.to - time.from) * 0.12) / shown.shot.speed,
          bus: 'EFFECTS',
          gain: x.gain - (x.far ? 13 : 0),
          ...(x.far ? { lowpass: 1600, room: { type: 'OUTDOORS' as const, amount: 0.7 } } : {}),
          // what the script names is meant to be heard, however far the camera is
          ...(heard
            ? {
                heard: {
                  ...heard,
                  envelope: heard.envelope.map(([f, db]): [number, number] => [f, Math.max(-7, db)]),
                },
              }
            : {}),
        });
      });
    });
  }
  return out;
}
