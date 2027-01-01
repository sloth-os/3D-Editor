import type { SceneTouch, VoiceSettings } from '../../doc/film-types';
import { filmBreakdown } from '../../film/breakdown';
import type { Vec3 } from '../../math/types';
import type { StepSurface } from '../sfx/steps';
import { voicesOfScript } from '../voice/made-line';
import { seedOf, type SoundCue, type SoundSource } from './cue';
import type { PictureReader } from './reader';
import { isPaper, materialNamed } from './words';

/*
 * What people do with their hands and bodies, as `film.perform` has written it: a knock on the glass, a
 * lever that rattles, a lamp set down, knees on the ground, a laugh.
 */

type SoundsLike = Pick<VoiceSettings, 'pitch' | 'size' | 'breath' | 'rough'>;

interface TouchSound {
  what: string;
  source: SoundSource;
  gain: number;
}

/** What a touch is about: what it says of itself, and the thing in the hand. */
interface TouchInfo {
  t: SceneTouch;
  /** Name of the thing taken or let go, '' without. */
  thing: string;
  surface: StepSurface;
  /** Seconds from the beginning of its clip to its end (for what lasts as long as the clip). */
  seconds: number;
  voice: SoundsLike;
}

const LEVER = /\b(?:lever|handle|crank|switch|valve|gear)\b/i;
const DOOR = /\b(?:door|gate|hatch)\b/i;

const clampSeconds = (v: number, least: number, most: number): number =>
  Math.round(Math.max(least, Math.min(most, v)) * 10) / 10;

/** The sound of a thing that is taken (soft) or set down. */
function thingSound(name: string, force: number): SoundSource {
  if (isPaper(name)) return { generator: 'sfx.paper', params: { kind: 'PAGE', seconds: 0.5 } };
  if (/\bkeys?\b/i.test(name))
    return { generator: 'sfx.jingle', params: { kind: 'KEYS', seconds: 0.5, energy: force } };
  const material = materialNamed(name) ?? 'WOOD';
  return { generator: 'sfx.impact', params: { material, size: 0.14, force, damped: 0.55 } };
}

const MACHINE = /\btypewriter\b/i;
const KEYBOARD = /\b(?:typ(?:e|es|ing)|keyboard|computer|laptop|screen|emails?)\b/i;
const WRITES = /\b(?:writ(?:e|es|ing)|draw(?:s|ing)?|sketch(?:es|ing)?|diary)\b/i;
const SEWS = /\b(?:sew(?:s|ing)?|knit(?:s|ting)?|stitch(?:es|ing)?|nets?|sails?)\b/i;
const PLAYS = /\b(?:piano|organ|accordion)\b/i;

/** What hands do before somebody who sits at work, by the words of the script; null for the keys of an instrument. */
export function workSound(
  text: string,
  seconds: number,
): (Omit<TouchSound, 'gain'> & { gain?: number }) | null {
  const written = (what: string, kind: string) => ({
    what,
    source: { generator: 'sfx.typing', params: { kind, seconds } },
  });
  if (PLAYS.test(text)) return null;
  if (MACHINE.test(text)) return written('typewriter', 'TYPEWRITER');
  if (KEYBOARD.test(text)) return written('keyboard', 'KEYBOARD');
  if (WRITES.test(text)) return written('pencil', 'PENCIL');
  if (SEWS.test(text))
    return {
      what: 'needlework',
      source: { generator: 'sfx.cloth', params: { seconds: Math.min(seconds, 4), energy: 0.25 } },
    };
  if (isPaper(text))
    return {
      what: 'paper',
      source: { generator: 'sfx.paper', params: { kind: 'SHUFFLE', seconds: Math.min(seconds, 4) } },
      gain: -6,
    };
  // a file, a knife, a small tool
  const material = materialNamed(text);
  return {
    what: 'tool',
    source: {
      generator: 'sfx.scrape',
      params: {
        material: material === 'METAL' || material === 'STONE' ? material : 'WOOD',
        size: 0.12,
        pressure: 0.25,
        seconds: Math.min(seconds, 3),
      },
    },
    gain: -10,
  };
}

/** What a voice does without words. */
const VOICES: Readonly<Record<string, readonly [string, number, number]>> = {
  laugh: ['LAUGH', 0.5, -3],
  cry: ['CRY', 0.45, -4],
  scared: ['GASP', 0.6, -5],
  startle: ['GASP', 0.7, -3],
  stretch: ['YAWN', 0.4, -7],
  push: ['EFFORT', 0.4, -7],
  pull: ['EFFORT', 0.45, -7],
  throw: ['EFFORT', 0.4, -8],
};

function soundsOf({ t, thing, surface, seconds, voice }: TouchInfo): TouchSound[] {
  const { what, clip, text } = t;
  if (what === 'begin') {
    const says = VOICES[clip];
    if (says) {
      const { pitch, size, breath, rough } = voice;
      const params = { kind: says[0], pitch, size, breath, rough: rough ?? 0, strength: says[1] };
      return [{ what: says[0].toLowerCase(), source: { generator: 'voice.sound', params }, gain: says[2] }];
    }
    const over = (what: string, generator: string, params: Record<string, unknown>, gain: number) => [
      { what, source: { generator, params }, gain },
    ];
    switch (clip) {
      case 'turn_wheel':
        return over(
          'wheel',
          'sfx.creak',
          { material: 'WOOD', seconds: clampSeconds(seconds, 0.6, 6), pitch: 0.35 },
          -4,
        );
      case 'type': {
        const work = workSound(text, clampSeconds(seconds, 0.4, 20));
        return work ? [{ gain: 0, ...work }] : [];
      }
      case 'eat':
        return over(
          'chewing',
          'sfx.mouth',
          { kind: 'CHEW', times: Math.max(1, Math.round(seconds * 1.4)) },
          -6,
        );
      case 'drink':
        return over('drinking', 'sfx.mouth', { kind: 'SIP', times: 1 }, -4);
      case 'push':
      case 'pull':
        return over(
          'dragging',
          'sfx.scrape',
          {
            material: materialNamed(text) === 'STONE' ? 'STONE' : 'WOOD',
            seconds: clampSeconds(seconds * 0.8, 0.5, 8),
          },
          -5,
        );
      case 'sleep':
        return over(
          'sleeping breath',
          'sfx.breath',
          { kind: 'SLEEP', breaths: Math.max(1, Math.round(seconds / 4)) },
          0,
        );
      case 'hug':
        return over('hug', 'sfx.cloth', { fabric: 'COAT', seconds: 1, energy: 0.4 }, 0);
    }
    return [];
  }
  const one = (name: string, generator: string, params: Record<string, unknown>, gain = 0): TouchSound[] => [
    { what: name, source: { generator, params }, gain },
  ];
  switch (what) {
    case 'tap': {
      const material = materialNamed(text);
      const on = material === 'GLASS' || material === 'METAL' ? material : 'WOOD';
      return one(
        `tap on ${on.toLowerCase()}`,
        'sfx.knock',
        { on, with: 'KNUCKLES', knocks: 1, force: 0.4 },
        -2,
      );
    }
    case 'rattle':
      if (DOOR.test(text) && !LEVER.test(text))
        return one('door rattles', 'sfx.knock', { on: 'WOOD', with: 'FIST', knocks: 1, force: 0.35 }, -4);
      return [
        ...one('lever', 'sfx.switch', { kind: 'LEVER' }, -3),
        ...one('lever', 'sfx.impact', { material: 'METAL', size: 0.4, force: 0.35, damped: 0.75 }, -12),
      ];
    case 'clap':
      return one('clap', 'sfx.bonk', { kind: 'SLAP', force: 0.35, size: 0.3 }, -7);
    case 'slap':
      return one('slap', 'sfx.bonk', { kind: 'SLAP', force: 0.4, size: 0.4 }, -6);
    case 'kick':
      return one('kick', 'sfx.bonk', { kind: 'PUNCH', force: 0.5, size: 0.4 }, -4);
    case 'page':
      return one('page', 'sfx.paper', { kind: 'PAGE', seconds: 0.8 });
    case 'rung':
      return one('rung', 'sfx.impact', { material: 'WOOD', size: 0.35, force: 0.3, damped: 0.5 }, -7);
    case 'heave':
      return one('scrape', 'sfx.scrape', { material: 'WOOD', seconds: 0.7, pressure: 0.6 }, -4);
    case 'scrape':
      return one('paw', 'sfx.scrape', { material: 'STONE', seconds: 0.35, pressure: 0.3, size: 0.2 }, -8);
    case 'knee':
      return one(
        'knee',
        'sfx.footsteps',
        { surface, shoe: 'BAREFOOT', gait: 'LAND', steps: 1, weight: 0.4 },
        -3,
      );
    case 'sit':
      return one('sits down', 'sfx.impact', { material: 'SOFT', size: 0.55, force: 0.25 }, -10);
    case 'bump':
      return one('fall', 'sfx.body_fall', { surface, force: 0.55, weight: 0.45 });
    case 'down':
      return one('lies down', 'sfx.body_fall', { surface, force: 0.05, weight: 0.4 }, -7);
    case 'grab':
    case 'catch':
    case 'take':
      return one(`takes ${thing || 'something'}`, ...pair(thingSound(thing || text, 0.14)), -9);
    case 'put down':
    case 'let go':
      return one(`puts ${thing || 'something'} down`, ...pair(thingSound(thing || text, 0.3)), -5);
    case 'land':
      return thing ? one(`${thing} lands`, ...pair(thingSound(thing, 0.5)), -2) : [];
  }
  return [];
}

const pair = (s: SoundSource): [string, Record<string, unknown>] => [s.generator, s.params];

/** One thing is not heard twice when a clip and the keys of the thing both tell of it (s). */
const ONCE_S = 0.4;
const SAME: Readonly<Record<string, string>> = { grab: 'take', catch: 'take', 'put down': 'let go' };

/** The sounds of what the people of some scenes touch. */
export function touchCues(
  r: PictureReader,
  scenes: ReadonlySet<string>,
  who?: ReadonlySet<string>,
): SoundCue[] {
  const { doc } = r;
  const film = doc.getFilm();
  const out: SoundCue[] = [];
  let ofScript: ((name: string) => VoiceSettings) | null = null;
  /** With which voice somebody laughs: that of the cast, else that of the lines spoken, else one by the script. */
  const voiceOf = (t: SceneTouch): SoundsLike => {
    const role = film.cast.find((c) => c.actor === t.object);
    if (role) return role.voice;
    const name = t.who.toUpperCase();
    for (const s of doc.listSounds())
      if (s.recipe?.generator === 'voice.speech' && s.speech?.speaker?.toUpperCase() === name) {
        const { pitch, size, breath, rough } = s.recipe.params as unknown as SoundsLike;
        return { pitch, size, breath, rough };
      }
    return (ofScript ??= voicesOfScript(doc, filmBreakdown(doc)))(name);
  };
  for (const number of scenes) {
    const acting = film.scenes[number]?.acting;
    const touches = acting?.touches ?? [];
    const last = new Map<string, number>();
    const counts = new Map<string, number>();
    touches.forEach((t, i) => {
      if (!doc.getObject(t.object) || (who && !who.has(t.object))) return;
      const [shown] = r.shownAt(t.frame, number);
      if (!shown || r.desk.hidden(t.object, Math.round(t.frame))) return;
      const kind = `${t.object} ${SAME[t.what] ?? t.what}`;
      const near = last.get(kind);
      if (/ (?:take|let go)$/.test(kind)) {
        if (near !== undefined && Math.abs(t.frame - near) < ONCE_S * r.fps) return;
        last.set(kind, t.frame);
      }
      const hand = handOf(r, t.object, t.frame);
      const end = touches
        .slice(i)
        .find((x) => x.what === 'end' && x.clip === t.clip && x.object === t.object);
      const sounds = soundsOf({
        t,
        thing: t.thing ? (doc.getObject(t.thing)?.name ?? '').replace(/[_.\d]+$/g, '') : '',
        surface: /knee|bump|down/.test(t.what)
          ? r.surfaceAt(shown.shot, r.desk.origin(t.object, t.frame), t.frame)
          : 'WOOD',
        seconds: end ? (end.frame - t.frame) / r.fps : 1,
        voice: voiceOf(t),
      });
      sounds.forEach((s, k) => {
        const id = `${shown.shot.shot.id}:${t.object}:${t.clip}:${t.what}:${k}`;
        const n = counts.get(id) ?? 0;
        counts.set(id, n + 1);
        out.push({
          part: 'TOUCHES',
          key: `touch:${id}:${n}`,
          name: `${t.who.charAt(0)}${t.who.slice(1).toLowerCase()}: ${s.what}`,
          scene: number,
          // no two taps are the same
          source: { ...s.source, seed: seedOf(`${id}`) + (n % 4) },
          shot: shown.shot.shot.id,
          at: shown.at,
          accent: true,
          bus: 'EFFECTS',
          gain: s.gain,
          heard: r.heardAt(shown.shot, t.frame, [{ frame: t.frame, at: hand }]),
        });
      });
    });
  }
  return out;
}

function handOf(r: PictureReader, actor: string, frame: number): Vec3 {
  const m = r.desk.frameState(Math.round(frame)).boneMatrix(actor, 'hand.R')?.matrix;
  return m ? [m[12], m[13], m[14]] : r.desk.origin(actor, frame);
}
