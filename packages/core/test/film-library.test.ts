import { describe, expect, it } from 'vitest';
import {
  createOperatorRegistry,
  filmLibrary,
  libraryOperators,
  LIBRARY_KIND_NAMES,
  LIBRARY_KINDS,
  WordIndex,
  askedWords,
  type FilmCall,
  type LibraryEntry,
} from '../src';

/** What stands in angle brackets in a call, filled in. */
const SAMPLES: Record<string, unknown> = {
  '<scene number>': '1',
  '<scene frame>': 1,
  '<set>': 'Island',
  '<object>': 'Cube',
  '<set, character or object>': 'Island',
  '<image>': 'Poster',
  '<camera>': 'Camera',
  '<light>': 'Lamp',
  '<character>': 'Mira',
  '<animal>': 'Rex',
  '<shot>': '1-010',
  '<scene>': '1',
  '<what else they wear>': { item: 'trousers' },
  '<#rrggbb>': '#a04030',
  '<role>': 'MIRA',
  '<name>': 'Mira',
  '<what the script calls it>': 'Lantern',
  '<text>': 'The Lamp',
  '<[x, y, z]>': [0, 0, 0],
  '<{at: [x, y, z]}>': { at: [4, 0, 0] },
  '<{at: [x, y, z]} or {object, bone}>': { object: 'Mira', bone: 'hand.R' },
  '<{frame, object or at, form: REST|CLOUD|RING|STREAM|FILL}>': { frame: 1, object: 'Mira', form: 'RING' },
};
const filled = (v: unknown): unknown => {
  if (typeof v === 'string') {
    if (!v.startsWith('<')) return v;
    if (!(v in SAMPLES)) throw new Error(`No sample for ${v}`);
    return SAMPLES[v];
  }
  if (Array.isArray(v)) return v.map(filled);
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filled(x)]));
  return v;
};
const names = (list: readonly LibraryEntry[]) => list.map((e) => `${e.kind} ${e.id}`);
const found = (search: string, limit = 8) => names(filmLibrary({ search, limit }).matches);

describe('the library of ready-made things', () => {
  it('has every kind, says what each is and which operator brings it in', () => {
    const { kinds, found: all, matches } = filmLibrary();
    expect(matches).toEqual([]);
    expect(kinds!.map((k) => k.kind)).toEqual(LIBRARY_KIND_NAMES);
    expect(kinds!.reduce((n, k) => n + k.count, 0)).toBe(all);
    for (const k of kinds!) {
      expect(k.count, k.kind).toBeGreaterThan(3);
      expect(k.about).toBe(LIBRARY_KINDS[k.kind]);
      expect(k.examples.length).toBeGreaterThan(3);
    }
  });

  it('gives calls the operators take as they are, once the brackets are filled in', () => {
    const reg = createOperatorRegistry();
    const wrong: string[] = [];
    let n = 0;
    for (const kind of LIBRARY_KIND_NAMES)
      for (const e of filmLibrary({ kind, limit: 10_000 }).matches) {
        n++;
        try {
          reg.parseParams(e.use.operator, filled(e.use.params));
        } catch (err) {
          wrong.push(`${kind} ${e.id}: ${(err as Error).message}`);
        }
        if (!e.about.trim() || e.about.length > 700) wrong.push(`${kind} ${e.id}: about '${e.about}'`);
      }
    expect(wrong).toEqual([]);
    expect(n).toBe(filmLibrary().found);
  });

  it('knows a thing once', () => {
    for (const kind of LIBRARY_KIND_NAMES) {
      const ids = filmLibrary({ kind, limit: 10_000 }).matches.map((e) => e.id);
      expect(new Set(ids).size, kind).toBe(ids.length);
    }
  });

  it('finds what plain words mean', () => {
    expect(found('somebody waves')[0]).toBe('movement wave');
    expect(found('she sits down')[0]).toBe('movement sit_down');
    expect(found('it rains')).toEqual(expect.arrayContaining(['effect rain', 'sound ambience.rain']));
    expect(found('thunderstorm at night')).toEqual(
      expect.arrayContaining(['light STORM', 'light NIGHT', 'sound sfx.thunder']),
    );
    expect(found('he walks to the window')[0]).toBe('movement walk_to');
    expect(found('the camera circles around them').slice(0, 2)).toEqual([
      'camera_move orbit_left',
      'camera_move orbit_right',
    ]);
    expect(found('fade to black')).toEqual(
      expect.arrayContaining(['transition FADE_OUT', 'transition DIP', 'transition DISSOLVE']),
    );
    expect(found('she is afraid')[0]).toBe('expression fear');
    expect(found('she is afraid')).toContain('movement scared');
    expect(found('she looks at him')[0]).toBe('movement look_at');
    expect(found('they look at the lamp')).toContain('movement look_at');
    expect(found('he winks')[0]).toBe('movement blink');
    expect(found('she whispers something')).toEqual(['movement whisper', 'speech LINE']);
    expect(found('lighthouse')[0]).toBe('place COAST/LIGHTHOUSE_ISLAND');
    expect(found('vertigo')).toEqual(['camera_move dolly_zoom']);
    expect(found('a stormy sea').slice(0, 3)).toContain('water STORM');
    expect(found('fireflies fly round her')).toEqual(
      expect.arrayContaining(['effect fireflies', 'effect swarm']),
    );
    expect(found('a crowd at the market').slice(0, 3)).toContain('effect crowd');
    expect(found('the audience claps').slice(0, 3)).toContain('effect audience');
    expect(found('gulls circle over the harbour').slice(0, 3)).toContain('effect GULLS');
    expect(found('lightning strikes')[0]).toBe('effect lightning');
    expect(found('the window shatters')[0]).toBe('effect break_glass');
    expect(found('the ghost vanishes').slice(0, 3)).toContain('effect dissolve');
    expect(found('the flag flutters in the wind')[0]).toBe('cloth FLAG');
    expect(found('it is windy')).toContain('wind WIND');
    expect(found('a hanging bridge')[0]).toBe('rope BRIDGE');
    expect(found('the jelly wobbles')[0]).toBe('soft JELLY');
    expect(found('a cape')[0]).toMatch(/^(cloth CAPE|garment cape)$/);
    expect(found('a brick wall').slice(0, 2)).toContain('texture BRICK');
    expect(found('knitted wool')[0]).toBe('texture KNIT');
    expect(found('cobblestones')[0]).toBe('texture COBBLES');
    expect(found('peeling paint').slice(0, 2)).toContain('texture PAINTED_WOOD');
    expect(found('textures').slice(0, 3)).toContain('texture DRESS');
    expect(found('the name of the boat in letters').slice(0, 3)).toContain('decal TEXT');
    expect(found('a poster').slice(0, 2)).toContain('decal IMAGE');
    expect(found('snow on the roofs').slice(0, 4)).toContain('decal SNOW');
    expect(found('moss')[0]).toBe('decal MOSS');
    // what somebody wears comes before who wears one, and who somebody is before their beard
    expect(found('scarf').slice(0, 2).sort()).toEqual(['cloth SCARF', 'garment scarf']);
    expect(found('a hat')[0]).toBe('garment hat');
    expect(found('pigtails')[0]).toBe('hair braids');
    expect(found('an old fisherman')[0]).toBe('character grandpa');
    expect(found('a fox')[0]).toBe('character finn');
    expect(found('sunset')[0]).toBe('light SUNSET');
    expect(found('a foggy morning').slice(0, 2)).toContain('light FOG');
    expect(found('candle light').slice(0, 2)).toContain('light_rig CANDLE');
    expect(found('a boat alone on the open sea')[0]).toBe('place COAST/OPEN_SEA');
    expect(found('motion blur')[0]).toBe('setting motion_blur');
    expect(found('depth of field')[0]).toBe('setting depth_of_field');
    expect(found('slow motion')[0]).toBe('setting slow_motion');
    // a word that names a kind means things of that kind
    expect(found('music')[0]).toMatch(/^music /);
    expect(found('the sound of a door')[0]).toBe('sound sfx.door');
  });

  it('names the operators that bring in what the words name outright, and none for what it does not know', () => {
    const named = (t: string) => libraryOperators(t).map((x) => x.operator);
    expect(named('somebody waves')).toContain('action.apply');
    expect(named('rain').slice(0, 2)).toEqual(expect.arrayContaining(['fx.add', 'sound.place']));
    expect(named('he walks to the window')[0]).toBe('desk.actor_move');
    expect(named('music')[0]).toBe('sound.score');
    expect(named('motion blur')[0]).toBe('data.set_property');
    for (const no of ['bevel', 'extrude', 'delete object', 'undo', '', 'qwertz'])
      expect(named(no), no).toEqual([]);
  });

  it('puts the choice the words name into the call', () => {
    const cow = filmLibrary({ search: 'a cow moos', kind: 'sound' }).matches[0];
    expect(cow.use).toEqual({
      operator: 'sound.place',
      params: { generator: 'sfx.farm_animal', shot: '<shot>', params: { kind: 'COW' } },
    });
    const engine = filmLibrary({ search: 'the car drives off', kind: 'sound' }).matches[0];
    expect(engine.use.params.params).toEqual({ vehicle: 'CAR', action: 'DRIVE' });
    // without words nothing is chosen
    const plain = filmLibrary({ kind: 'sound', limit: 100 }).matches.find((e) => e.id === 'sfx.farm_animal')!;
    expect(plain.use.params).toEqual({ generator: 'sfx.farm_animal', shot: '<shot>' });
  });

  it('keeps to a kind, to a number, and lets no kind take all the room', () => {
    const trees = filmLibrary({ search: 'tree', limit: 9 });
    expect(trees.matches).toHaveLength(9);
    expect(trees.found).toBeGreaterThan(9);
    const by = new Map<string, number>();
    for (const e of trees.matches) by.set(e.kind, (by.get(e.kind) ?? 0) + 1);
    expect(by.size).toBeGreaterThan(2);
    const models = filmLibrary({ search: 'tree', kind: 'model', limit: 50 }).matches;
    expect(models.length).toBeGreaterThan(4);
    expect(models.every((e) => e.kind === 'model')).toBe(true);
  });

  it('finds nothing where nothing is, and nothing in words that say nothing', () => {
    expect(filmLibrary({ search: 'qwertz' })).toEqual({ matches: [], found: 0 });
    expect(filmLibrary({ search: 'the of and' })).toEqual({ matches: [], found: 0 });
    // spaces alone are no search
    expect(filmLibrary({ search: '  ' }).kinds).toBeDefined();
  });

  it('does not hand out its own records', () => {
    const [a] = filmLibrary({ search: 'wave', kind: 'movement' }).matches;
    (a.use as FilmCall).params.clip = 'changed';
    expect(filmLibrary({ search: 'wave', kind: 'movement' }).matches[0].use.params.clip).toBe('wave');
  });
});

describe('WordIndex', () => {
  const index = new WordIndex(
    [
      { name: 'wooden boat', about: 'drifts on the waves' },
      { name: 'boathouse', about: 'where boats lie' },
      { name: 'oar', about: 'rows a boat' },
      { name: 'lamp', about: 'shines' },
    ],
    (x) => [
      [x.name, 10],
      [x.about, 3],
    ],
  );
  const search = (t: string) => index.search(t).map((x) => x.item.name);

  it('weighs names over descriptions, whole words over parts, and every word over some', () => {
    expect(search('boat')).toEqual(['wooden boat', 'boathouse', 'oar']);
    expect(search('boats')).toEqual(search('boat'));
    expect(search('drifting boat')[0]).toBe('wooden boat');
    expect(search('shining')).toEqual(['lamp']);
    expect(search('heart')).toEqual([]);
  });

  it('leaves out words that say nothing', () => {
    expect(askedWords('Somebody makes the lamp shine')).toEqual(['lamp', 'shine']);
    expect(search('a the of')).toEqual([]);
  });

  it('takes only what it is asked to look among', () => {
    expect(index.search('boat', (x) => x.name === 'oar').map((x) => x.item.name)).toEqual(['oar']);
  });
});
