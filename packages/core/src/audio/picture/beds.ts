import { findSoundGenerator, readSoundParams } from '../generators';
import type { SoundRoom } from '../../doc/film-types';
import type { SoundSource } from './cue';
import { BEGINS, STOPS, type Falls } from './weather';

/*
 * What a place sounds like while nobody does anything there: layers that lie under a whole scene, single
 * sounds that come now and then, and the room everything in it is heard in. A table by the kinds of sets;
 * a place that has no set yet is found by its name.
 */

export interface Weather {
  /** 0 … 1 each. */
  rain: number;
  wind: number;
  snow: number;
  /** Thunder now and then. */
  thunder: boolean;
}

/** A place at an hour, as its sound needs it. */
export interface Place {
  /** Kind and variant of its set, or what its name stands for. */
  kind: string;
  variant: string;
  inside: boolean;
  night: boolean;
  dawn: boolean;
  /** Words of its heading and its action. */
  words: string;
  /** Height of its waves, 0 … 1. */
  waves: number;
  /** The beam of a lighthouse turns. */
  beam: boolean;
  season: string;
  weather: Weather;
  /** What of it stops in the course of the scene: the next one begins without it. */
  gone?: readonly Falls[];
  /** What is outside a room: the place of the neighbouring scene (null: nothing is known). */
  outside: Place | null;
}

export interface BedLayer {
  /** What it is, for the strip's name. */
  what: string;
  source: SoundSource;
  gain: number;
  lowpass?: number;
  /** The sentence of the script with which it begins, and the one with which it is over. */
  starts?: RegExp;
  ends?: RegExp;
}

/** Single sounds that come now and then. */
export interface Spots {
  what: string;
  /** One of these each time. */
  sources: readonly SoundSource[];
  /** Seconds between two of them, about. */
  every: number;
  gain: number;
  lowpass?: number;
  room?: SoundRoom;
  starts?: RegExp;
  ends?: RegExp;
}

export interface Bed {
  layers: BedLayer[];
  spots: Spots[];
  /** null: things sound dry there. */
  room: SoundRoom | null;
}

const PLACES: readonly (readonly [string, string, RegExp])[] = [
  ['UNDERWATER', '', /\b(?:under ?water|seabed|reef|ocean floor|bottom of the sea|kelp)\b/i],
  ['SPACE', 'BRIDGE', /\b(?:space ?(?:ship|station)|capsule|cockpit|moon base|airlock)\b/i],
  ['SPACE', '', /\b(?:space|moon|asteroid|planet|orbit)\b/i],
  ['COAST', 'HARBOUR', /\b(?:harbou?r|port|marina|docks?)\b/i],
  ['COAST', 'LIGHTHOUSE_ISLAND', /\b(?:lighthouse|island|cliffs?|pier|jetty)\b/i],
  ['COAST', 'BEACH', /\b(?:sea|ocean|beach|coast|shore|waves|boat|ship|raft)\b/i],
  ['CAVE', '', /\b(?:cave|cavern|mine|tunnel|grotto|sewer)\b/i],
  ['FOREST', 'JUNGLE', /\b(?:jungle|rain ?forest)\b/i],
  ['FOREST', '', /\b(?:forest|woods?|grove|trees|swamp|clearing)\b/i],
  ['SNOWFIELD', '', /\b(?:snow\w*|ice|arctic|glacier|polar)\b/i],
  ['DESERT', '', /\b(?:desert|dunes?|oasis)\b/i],
  ['MOUNTAIN_VALLEY', '', /\b(?:mountains?|valley|peak|summit|ridge|lake)\b/i],
  ['CASTLE', '', /\b(?:castle|fortress|ruins?|palace|throne|dungeon)\b/i],
  ['STAGE', '', /\b(?:stage|theat(?:re|er)|concert|circus)\b/i],
  ['VILLAGE_STREET', '', /\b(?:village|cottages?|market ?(?:place|square)|small town)\b/i],
  ['CITY_STREET', '', /\b(?:city|street|alley|road|town|roof ?tops?|square|station|bus stop|bridge)\b/i],
  ['MEADOW', '', /\b(?:meadow|field|farm|garden|park|hill|hollow|playground|yard|grass)\b/i],
];
const ROOMS_BY_NAME: readonly (readonly [string, RegExp])[] = [
  ['KITCHEN', /\b(?:kitchen|bakery|caf[eé]|diner|restaurant)\b/i],
  ['BEDROOM', /\b(?:bed ?room|nursery|bed)\b/i],
  ['CLASSROOM', /\b(?:class ?room|school|library)\b/i],
  ['ATTIC', /\b(?:attic|loft|barn|cabin|hut|shed)\b/i],
  ['WORKSHOP', /\b(?:workshop|garage|studio|laborator\w+|lab)\b/i],
  ['SHOP', /\b(?:shop|store|office|bank)\b/i],
  ['LAMP_ROOM', /\b(?:lamp room|lighthouse)\b/i],
  ['HALL', /\b(?:hall|church|cathedral|museum|temple|gym\w*|station|theat(?:re|er))\b/i],
];

/** Whether words name a room rather than an open place. */
export function isRoomName(name: string): boolean {
  if (/\b(?:INT|inside|room|house)\b/i.test(name)) return true;
  if (PLACES.some(([, , re]) => re.test(name)))
    return /\b(?:space ?(?:ship|station)|capsule|cave|stage|theat)/i.test(name);
  return ROOMS_BY_NAME.some(([, re]) => re.test(name));
}

/** Kind and variant of a place by its name; what nothing says is a room, or a meadow. */
export function placeNamed(name: string, inside: boolean): [string, string] {
  if (inside) {
    const own = PLACES.find(
      ([kind, , re]) => /^(?:UNDERWATER|SPACE|CAVE|CASTLE|STAGE)$/.test(kind) && re.test(name),
    );
    if (own) return [own[0], own[1]];
    return ['INTERIOR', ROOMS_BY_NAME.find(([, re]) => re.test(name))?.[0] ?? 'LIVING_ROOM'];
  }
  const hit = PLACES.find(([, , re]) => re.test(name));
  return hit ? [hit[0], hit[1]] : ['MEADOW', ''];
}

const src = (generator: string, params: Record<string, unknown> = {}): SoundSource => ({ generator, params });
const clamp = (v: number): number => Math.round(Math.max(0, Math.min(1, v)) * 100) / 100;
const layer = (what: string, source: SoundSource, gain: number, lowpass?: number): BedLayer => ({
  what,
  source,
  gain,
  ...(lowpass ? { lowpass } : {}),
});

/** Loudness the layers of a bed add up to at most (LUFS, before the film's own gain): a storm over a voice. */
const LOUDEST_BED = -28;

/** Loudness a sound is made with (LUFS); layers are dulled by a wall as well, which is not counted. */
function levelOf(s: SoundSource): number {
  const g = findSoundGenerator(s.generator);
  return g ? g.level(readSoundParams(g, s.params)) : -40;
}

/** The bed of a place. */
export function bedOf(p: Place): Bed {
  const bed = p.inside ? indoors(p) : outdoors(p);
  // the first layers carry the place: more than five are only noise
  const layers = bed.layers.slice(0, 5);
  // several that are loud at once add up to one that is no louder than a place is
  const sum = 10 * Math.log10(layers.reduce((e, l) => e + 10 ** ((l.gain + levelOf(l.source)) / 10), 0));
  const over = Math.max(0, Math.round((sum - LOUDEST_BED) * 2) / 2);
  bed.layers = layers.map((l) => ({ ...l, gain: l.gain - over }));
  return bed;
}

function weatherLayers(p: Place, open: boolean): BedLayer[] {
  const { rain, thunder } = p.weather;
  if (rain <= 0) return [];
  const on = open
    ? /^(?:FOREST|MEADOW)$/.test(p.kind)
      ? 'LEAVES'
      : p.kind === 'CITY_STREET'
        ? 'PUDDLES'
        : 'OPEN'
    : 'WINDOW';
  return [
    {
      ...layer(
        thunder ? 'driving rain' : 'rain',
        src('ambience.rain', { on, amount: clamp(0.3 + 0.6 * rain) }),
        open ? 0 : -8,
      ),
      starts: BEGINS.rain,
      ends: STOPS.rain,
    },
  ];
}

const THUNDER: Spots = {
  what: 'thunder',
  sources: [0.75, 0.55, 0.9].map((distance) => src('sfx.thunder', { distance })),
  every: 14,
  gain: -8,
  // a script that names the thunder means the first one
  starts: /\bthunder(?!cloud)|\blightning (?:strikes|cracks|flashes)\b/i,
  ends: STOPS.thunder,
};

function outdoors(p: Place): Bed {
  const { night, dawn, words, weather } = p;
  const { wind } = weather;
  const storm = weather.thunder || wind > 0.7 || weather.rain > 0.6;
  const layers: BedLayer[] = [];
  const spots: Spots[] = [];
  let room: SoundRoom | null = null;
  const windy = (kind: string, usual: number, gain = -3) =>
    layers.push({
      ...layer(
        storm ? 'storm' : 'wind',
        src('ambience.wind', {
          kind,
          strength: clamp(Math.max(usual, wind)),
          gusts: clamp(0.35 + 0.5 * wind),
        }),
        storm ? Math.max(gain, -1) : gain,
      ),
      ...(storm ? { starts: BEGINS.wind, ends: STOPS.wind } : {}),
    });
  const sheltered = /\b(?:hollow|shelter\w*|behind the|out of the wind)\b/i.test(words);
  const birds = (place: string, busy: number, gain = -4) => {
    if (!night && !storm && weather.snow < 0.3)
      layers.push(
        layer('birds', src('ambience.birds', { place, busy: clamp(dawn ? busy + 0.2 : busy) }), gain),
      );
  };
  const insects = (many: number, gain = -5) => {
    if (night && !storm && p.season !== 'WINTER')
      layers.push(layer('crickets', src('ambience.crickets', { kind: 'CRICKETS', many }), gain));
  };
  switch (p.kind) {
    case 'COAST': {
      const kind =
        p.variant === 'BEACH'
          ? 'BEACH'
          : /\b(?:open sea|EXT\.? SEA|on the water|in (?:his|her|the) boat)\b/i.test(words)
            ? 'OPEN'
            : 'ROCKS';
      const sea = src('ambience.sea', { kind, size: clamp(0.12 + 0.85 * p.waves) });
      if (sheltered) {
        layers.push(layer('sea behind the rock', sea, -12, 900));
        windy('GRASS', 0.18, -7);
        insects(0.45, -4);
        break;
      }
      layers.push(
        layer(p.waves > 0.6 ? 'heavy sea' : p.waves < 0.2 ? 'calm sea' : 'sea', sea, p.waves < 0.2 ? -3 : -1),
      );
      if (p.beam)
        layers.push({
          ...layer('the lamp turns', src('sfx.machine', { kind: 'HUM', seconds: 16, speed: 0.3 }), -11),
          ends: /\b(?:beam|lamp|light)\b[^.]*\b(?:dies|goes out(?! over)|stops|fails)\b/i,
        });
      windy(storm ? 'HOWL' : 'OPEN', 0.12 + 0.4 * p.waves, -5);
      birds('HARBOUR', 0.35, -6);
      if (!night && !storm)
        spots.push({
          what: 'gull',
          sources: [1, 2].map((phrases) => src('sfx.bird', { kind: 'SEAGULL', phrases })),
          every: 9,
          gain: -13,
          lowpass: 5000,
        });
      if (p.variant === 'HARBOUR')
        spots.push({
          what: 'mooring',
          sources: [src('sfx.creak', { material: 'ROPE', seconds: 1.6 })],
          every: 11,
          gain: -12,
        });
      break;
    }
    case 'FOREST': {
      const kind = night ? 'NIGHT' : p.variant === 'JUNGLE' ? 'JUNGLE' : 'FOREST';
      layers.push(
        layer(
          night ? 'forest at night' : 'forest',
          src('ambience.nature', {
            kind,
            life: p.season === 'WINTER' ? 0.1 : 0.45,
            wind: clamp(0.2 + wind * 0.5),
          }),
          0,
        ),
      );
      windy('LEAVES', 0.2, -8);
      if (night && !storm)
        spots.push({
          what: 'owl',
          sources: [src('sfx.owl', { far: 0.7 }), src('sfx.owl', { far: 0.9 })],
          every: 16,
          gain: -10,
        });
      room = { type: 'OUTDOORS', amount: 0.15 };
      break;
    }
    case 'MEADOW':
      layers.push(
        layer(
          night ? 'meadow at night' : 'meadow',
          src('ambience.nature', { kind: night ? 'NIGHT' : 'MEADOW', life: 0.4 }),
          -1,
        ),
      );
      windy('GRASS', 0.2, -7);
      if (p.variant === 'WINDMILL')
        spots.push({
          what: 'windmill',
          sources: [src('sfx.creak', { material: 'WOOD', seconds: 2.2, pitch: 0.2 })],
          every: 5,
          gain: -14,
        });
      break;
    case 'MOUNTAIN_VALLEY':
      layers.push(
        layer('mountains', src('ambience.nature', { kind: night ? 'NIGHT' : 'MOUNTAIN', life: 0.35 }), -1),
      );
      windy('OPEN', 0.25, -6);
      layers.push(layer('water far away', src('ambience.stream', { kind: 'RIVER' }), -12, 1800));
      room = { type: 'OUTDOORS', amount: 0.3 };
      break;
    case 'CITY_STREET':
      layers.push(
        layer(
          night ? 'street at night' : 'street',
          src('ambience.city', { kind: night ? 'NIGHT_STREET' : 'STREET', busy: night ? 0.3 : 0.55 }),
          -1,
        ),
      );
      if (p.variant === 'NEON')
        layers.push(layer('neon', src('sfx.machine', { kind: 'HUM', seconds: 12 }), -19));
      room = { type: 'OUTDOORS', amount: 0.2 };
      break;
    case 'VILLAGE_STREET':
      if (night)
        layers.push(layer('village at night', src('ambience.nature', { kind: 'NIGHT', life: 0.3 }), -3));
      birds('GARDEN', 0.45, -2);
      windy('LEAVES', 0.12, -9);
      spots.push(
        night
          ? {
              what: 'dog far away',
              sources: [
                src('sfx.dog', { kind: 'BARK', times: 2 }),
                src('sfx.dog', { kind: 'BARK', times: 3, size: 0.7 }),
              ],
              every: 18,
              gain: -24,
              lowpass: 1500,
              room: { type: 'OUTDOORS', amount: 0.5 },
            }
          : {
              what: 'church bell',
              sources: [src('sfx.bell', { kind: 'CHURCH', times: 3 })],
              every: 40,
              gain: -20,
              lowpass: 2500,
              room: { type: 'OUTDOORS', amount: 0.4 },
            },
      );
      room = { type: 'OUTDOORS', amount: 0.15 };
      break;
    case 'CASTLE':
      windy(p.variant === 'RUIN' ? 'HOWL' : 'OPEN', 0.35, -2);
      birds('CROWS', 0.3, -6);
      insects(0.3, -8);
      room = { type: 'OUTDOORS', amount: 0.3 };
      break;
    case 'SNOWFIELD':
      windy('SNOW', 0.35, 0);
      break;
    case 'DESERT':
      windy('DESERT', 0.3, 0);
      insects(0.3, -7);
      if (p.variant === 'OASIS') birds('GARDEN', 0.35, -8);
      break;
    case 'STAGE':
      return indoors(p);
    case 'CAVE':
    case 'UNDERWATER':
    case 'SPACE':
      return special(p);
    default:
      layers.push(
        layer('outdoors', src('ambience.nature', { kind: night ? 'NIGHT' : 'MEADOW', life: 0.35 }), -1),
      );
      windy('OPEN', 0.15, -8);
  }
  // wind and falling snow are heard everywhere, also where the calm place has no wind of its own
  if ((wind > 0.3 || weather.snow > 0.2) && !layers.some((l) => /wind|storm/.test(l.what)))
    windy(weather.snow > 0.2 ? 'SNOW' : 'OPEN', 0.2, -5);
  if (
    !night &&
    !storm &&
    /\bmarket\b/i.test(p.words) &&
    !/\b(?:empty|deserted|closed|abandoned)\b/i.test(p.words)
  )
    layers.push(layer('market', src('ambience.crowd', { place: 'MARKET', many: 0.5, lively: 0.5 }), -6));
  layers.splice(1, 0, ...weatherLayers(p, true));
  if (weather.thunder) spots.push(THUNDER);
  return { layers, spots: spots.filter((s) => !(storm && /gull|owl|dog/.test(s.what))), room };
}

function special(p: Place): Bed {
  switch (p.kind) {
    case 'CAVE':
      return {
        layers: [
          layer('cave', src('ambience.room', { kind: 'CAVE' }), 6),
          layer('draught', src('ambience.wind', { kind: 'HOWL', strength: 0.15 }), -10, 900),
        ],
        spots: [
          {
            what: 'drip',
            sources: [
              src('sfx.drip', { into: 'WATER', drops: 2, cave: 0.8 }),
              src('sfx.drip', { into: 'STONE', drops: 1, cave: 0.8 }),
              src('sfx.drip', { into: 'WATER', drops: 1, cave: 0.9 }),
            ],
            every: 3.5,
            gain: -4,
          },
        ],
        room: { type: 'CAVE', amount: 0.35 },
      };
    case 'UNDERWATER':
      return {
        layers: [
          layer(
            'under water',
            src('ambience.underwater', {
              depth: p.variant === 'DEEP' ? 0.9 : 0.45,
              bubbles: 0.35,
              whales: p.variant === 'DEEP' ? 0.4 : 0,
            }),
            0,
          ),
        ],
        spots: [
          {
            what: 'bubbles',
            sources: [src('sfx.bubbles', { kind: 'RISING', seconds: 2.5, amount: 0.4 })],
            every: 7,
            gain: -9,
          },
        ],
        room: { type: 'UNDERWATER', amount: 0.45 },
      };
    default:
      return p.inside || /BRIDGE|LABORATORY/.test(p.variant)
        ? {
            layers: [
              layer('spaceship', src('ambience.room', { kind: 'SPACESHIP' }), 9),
              layer('computers', src('sfx.machine', { kind: 'COMPUTER', seconds: 14 }), -18),
            ],
            spots: [
              {
                what: 'instruments',
                sources: [src('sfx.robot', { kind: 'BEEPS', seconds: 0.6 })],
                every: 9,
                gain: -17,
              },
            ],
            room: { type: 'SMALL_ROOM', amount: 0.3 },
          }
        : { layers: [layer('space', src('ambience.drone', { kind: 'SPACE' }), -4)], spots: [], room: null };
  }
}

/** Rooms: the hum of the room itself, its own things, the room its sounds are in, and how open it is. */
const INSIDE: Readonly<
  Record<string, { tone: string; gain: number; own?: BedLayer; spots?: Spots; room: SoundRoom; wall: number }>
> = {
  LIVING_ROOM: {
    tone: 'ROOM',
    gain: 5,
    own: layer('clock', src('sfx.clock', { kind: 'KITCHEN', ticks: 60 }), -6),
    room: { type: 'ROOM', amount: 0.2 },
    wall: 600,
  },
  KITCHEN: {
    tone: 'ROOM',
    gain: 5,
    own: layer('refrigerator', src('sfx.machine', { kind: 'HUM', seconds: 16 }), -22),
    room: { type: 'ROOM', amount: 0.28 },
    wall: 700,
  },
  BEDROOM: {
    tone: 'ROOM',
    gain: 3,
    own: layer('clock', src('sfx.clock', { kind: 'WATCH', ticks: 80 }), -9),
    room: { type: 'SMALL_ROOM', amount: 0.25 },
    wall: 600,
  },
  CLASSROOM: {
    tone: 'OFFICE',
    gain: 4,
    own: layer('clock', src('sfx.clock', { kind: 'KITCHEN', ticks: 60 }), -6),
    room: { type: 'ROOM', amount: 0.35 },
    wall: 800,
  },
  SHOP: { tone: 'OFFICE', gain: 5, room: { type: 'ROOM', amount: 0.22 }, wall: 1100 },
  ATTIC: {
    tone: 'CELLAR',
    gain: 3,
    spots: {
      what: 'old wood',
      sources: [0.2, 0.4, 0.6].map((pitch) => src('sfx.creak', { material: 'WOOD', seconds: 1.4, pitch })),
      every: 9,
      gain: -13,
    },
    room: { type: 'ROOM', amount: 0.2 },
    wall: 1000,
  },
  LAMP_ROOM: {
    tone: 'CELLAR',
    gain: 4,
    spots: {
      what: 'iron creaks',
      sources: [0.2, 0.35].map((pitch) => src('sfx.creak', { material: 'METAL', seconds: 1.6, pitch })),
      every: 10,
      gain: -18,
    },
    room: { type: 'ROOM', amount: 0.3 },
    wall: 1400,
  },
  WORKSHOP: {
    tone: 'CELLAR',
    gain: 4,
    own: layer('clockwork', src('sfx.machine', { kind: 'CLOCKWORK', seconds: 16 }), -18),
    room: { type: 'ROOM', amount: 0.25 },
    wall: 800,
  },
  HALL: { tone: 'HALL', gain: 8, room: { type: 'HALL', amount: 0.35 }, wall: 700 },
};

function indoors(p: Place): Bed {
  if (/^(?:CAVE|UNDERWATER|SPACE)$/.test(p.kind)) return special(p);
  const own = INSIDE[p.kind === 'CASTLE' || p.kind === 'STAGE' ? 'HALL' : p.variant] ?? INSIDE.LIVING_ROOM;
  const layers = [layer('room', src('ambience.room', { kind: own.tone }), own.gain)];
  const spots = own.spots ? [own.spots] : [];
  const { weather, outside } = p;
  const drafty = /^(?:ATTIC|LAMP_ROOM)$/.test(p.variant) || weather.wind > 0.5;
  if (drafty)
    layers.push(
      layer(
        'wind round the walls',
        src('ambience.wind', {
          kind: 'HOWL',
          strength: clamp(0.15 + 0.75 * weather.wind),
          gusts: clamp(0.3 + 0.5 * weather.wind),
        }),
        -6,
        2600,
      ),
    );
  layers.push(...weatherLayers(p, false));
  if (outside && !outside.inside) {
    // what is outside comes through the walls: its first layer, dull and low
    const first = outdoors(outside).layers.find((l) => !/rain|storm|wind/.test(l.what));
    if (first)
      layers.push({
        ...first,
        what: `${first.what} outside`,
        gain: first.gain - 9,
        lowpass: Math.min(first.lowpass ?? 20000, own.wall),
      });
  }
  if (p.kind === 'STAGE' && p.variant === 'CONCERT')
    layers.push(layer('audience', src('ambience.crowd', { place: 'ROOM', many: 0.7 }), -8));
  if (own.own) layers.push(own.own);
  if (weather.thunder) spots.push({ ...THUNDER, gain: THUNDER.gain - 5, lowpass: 900 });
  return { layers, spots, room: { ...own.room } };
}
