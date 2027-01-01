import { SOUND_ROOMS, type SoundRoom, type SoundRoomType, type StripData } from '../doc/film-types';
import { biquad, runBiquad } from './dsp/filters';
import { dB, loudestOf } from './dsp/level';
import { reverb, ROOMS, type Room, type RoomName } from './dsp/reverb';
import { saturate } from './dsp/wave';
import { SOUND_RATE, soundSamples, type PcmSound } from './pcm';

/*
 * The space a strip is heard in: the echo of a room, the narrow band of a telephone, the dullness of what
 * is far away or behind a wall. It is worked into the whole sound before the mixer reads it, so any
 * stretch of the film can be mixed on its own.
 */

/** What a sound goes through on its way. */
interface Way {
  label: string;
  about: string;
  /** The echo, and its loudness at amount 1 against the sound itself (factor). */
  echo?: readonly [RoomName, number];
  /** What stays of the sound itself at amount 1. */
  direct: number;
  /** The band that comes through (Hz). */
  low?: number;
  high?: number;
  /** How far it is driven into distortion. */
  drive?: number;
}

export const SPACES: Readonly<Record<SoundRoomType, Way>> = {
  SMALL_ROOM: { label: 'Small room', about: 'a cabin, a car, a cupboard', echo: ['small', 0.9], direct: 0.6 },
  ROOM: { label: 'Room', about: 'a living room, an office', echo: ['room', 0.9], direct: 0.55 },
  HALL: { label: 'Hall', about: 'a castle, a theatre, a station', echo: ['hall', 0.85], direct: 0.5 },
  CHURCH: { label: 'Church', about: 'a cathedral, a temple', echo: ['church', 0.8], direct: 0.45 },
  CAVE: { label: 'Cave', about: 'a cave, a mine, a tunnel', echo: ['cave', 0.8], direct: 0.45 },
  OUTDOORS: {
    label: 'Outdoors',
    about: 'far echoes of houses, a wood, mountains',
    echo: ['outdoors', 1],
    direct: 0.75,
  },
  UNDERWATER: { label: 'Under water', about: 'dull and near', echo: ['hall', 0.7], direct: 0.6, high: 620 },
  NEXT_DOOR: {
    label: 'Next door',
    about: 'through a wall or a closed door',
    echo: ['room', 0.5],
    direct: 0.7,
    high: 480,
  },
  PHONE: {
    label: 'Telephone',
    about: 'the other end of a line',
    direct: 1,
    low: 380,
    high: 3100,
    drive: 1.6,
  },
  RADIO: {
    label: 'Radio',
    about: 'a small loudspeaker',
    echo: ['small', 0.3],
    direct: 1,
    low: 260,
    high: 4600,
    drive: 2.2,
  },
};

/** The same room at another sample rate. */
const roomAt = (room: Room, k: number): Room =>
  k === 1
    ? room
    : {
        ...room,
        seconds: room.seconds * k,
        size: room.size * k,
        before: room.before * k,
        early: room.early.map(([t, l]) => [t * k, l] as const),
      };

/** What a strip is heard through. */
export interface SoundSpace {
  room: SoundRoom | null;
  /** Hertz; 0: nothing is softened. */
  lowpass: number;
}

/** The space of a strip whose shot's scene has the room `scene` (null: none); null when it changes nothing. */
export function spaceOf(
  strip: Pick<StripData, 'room' | 'lowpass' | 'bus'>,
  scene: SoundRoom | null,
): SoundSpace | null {
  const given = strip.room !== undefined;
  // music is in no room, and an ambience is one
  const own = strip.bus === 'DIALOGUE' || strip.bus === 'EFFECTS' ? scene : null;
  const room = given ? strip.room! : own;
  const heard = room && room.amount > 0 && SOUND_ROOMS.includes(room.type) ? room : null;
  const lowpass = strip.lowpass && strip.lowpass < 18_000 ? Math.max(40, strip.lowpass) : 0;
  return heard || lowpass ? { room: heard, lowpass } : null;
}

export const spaceKey = (s: SoundSpace | null): string =>
  s ? `${s.room ? `${s.room.type}:${s.room.amount}` : ''}:${s.lowpass}` : '';

/** Seconds a sound goes on in a room after it is over. */
export function tailSeconds(s: SoundSpace | null): number {
  const echo = s?.room && SPACES[s.room.type].echo;
  return echo ? ROOMS[echo[0]].seconds + ROOMS[echo[0]].before : 0;
}

/**
 * A sound as it is heard in a space; the sound itself is not changed. A mono sound gets the two sides of a
 * room. One that does not go round is longer by the room's tail.
 */
export function inSpace(sound: PcmSound, space: SoundSpace, loop = false): PcmSound {
  const { rate } = sound;
  const n = soundSamples(sound);
  const longer = loop ? 0 : Math.round(tailSeconds(space) * rate);
  const dry = sound.channels.slice(0, 2).map((c) => {
    const x = new Float32Array(n + longer);
    x.set(c.subarray(0, n));
    return x;
  });
  const warm = loop ? Math.min(n, SOUND_RATE) : 0;
  const hz = (f: number) => Math.min(0.49 * SOUND_RATE, (f * SOUND_RATE) / rate);
  if (space.lowpass)
    for (const x of dry) {
      // far things lose their high tones slowly, not at an edge
      runBiquad(x, biquad('low', hz(space.lowpass), 0.6), warm);
    }
  if (!space.room) return { rate, channels: dry };
  const way = SPACES[space.room.type];
  const amount = Math.min(1, Math.max(0, space.room.amount));
  let through = dry;
  if (way.low || way.high) {
    // a narrow band of a voice is a quieter voice: a receiver is turned up until it is heard as well
    const louder = (y: Float32Array, x: Float32Array) => {
      const g = dB(Math.max(0, Math.min(8, loudestOf(x) - loudestOf(y))));
      for (let i = 0; i < y.length; i++) y[i] *= g;
    };
    through = dry.map((x) => {
      const y = Float32Array.from(x);
      if (way.low) for (const q of [0.54, 1.31]) runBiquad(y, biquad('high', hz(way.low), q), warm);
      if (way.high) for (const q of [0.54, 1.31]) runBiquad(y, biquad('low', hz(way.high), q), warm);
      if (way.drive) {
        const g = 1 / Math.max(0.05, saturate(0.5 * way.drive) * 2);
        for (let i = 0; i < y.length; i++) y[i] = saturate(y[i] * way.drive) * g;
        louder(y, x);
      }
      return y;
    });
  }
  // a narrow band takes the place of the sound; a room comes to it
  const narrow = through !== dry;
  const keeps = narrow ? 1 - amount : 0;
  const direct = narrow ? amount * way.direct : 1 - amount * (1 - way.direct);
  const mixed = dry.map((x, c) => {
    const out = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) out[i] = x[i] * keeps + through[c][i] * direct;
    return out;
  });
  if (!way.echo) return { rate, channels: mixed };
  const [name, level] = way.echo;
  const sides = through.length === 1 ? [through[0], through[0]] : through;
  const wet = reverb(sides, roomAt(ROOMS[name], rate / SOUND_RATE), loop);
  // the mixer gives each side of a mono sound this much
  const k = through.length === 1 ? Math.SQRT1_2 : 1;
  const g = amount * level * k;
  return {
    rate,
    channels: wet.map((w, side) => {
      const x = mixed[Math.min(side, mixed.length - 1)];
      for (let i = 0; i < w.length; i++) w[i] = x[i] * k + w[i] * g;
      return w;
    }),
  };
}
