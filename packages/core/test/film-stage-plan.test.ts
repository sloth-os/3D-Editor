import { describe, expect, it } from 'vitest';
import {
  comesByDoor,
  describedAs,
  groupShape,
  headingMark,
  isCalled,
  mainMark,
  parseFountain,
  planPlaces,
  scriptScenes,
  scriptedStart,
  talkDistance,
  wholeOf,
  type PlannedPlace,
  type StageBody,
  type StageInput,
  type StageMark,
  type StageRoom,
  type StageThing,
  type Vec3,
} from '../src';

const CAST = ['ANNA', 'BEN', 'CLEO', 'DOV', 'EVE'];
const HEADING = 'INT. WORKSHOP - DAY';
const sceneOf = (text: string, heading = HEADING) =>
  scriptScenes(parseFountain(`${heading}\n\n${text}\n`), { cast: CAST })[0];

const mark = (name: string, at: Vec3, note: string, radius = 1, yaw = 0): StageMark => ({
  name,
  at,
  yaw,
  radius,
  note,
});
const DOOR = mark('door', [-6, 0, 0], 'before the door, coming in', 0.8, Math.PI / 2);
const BENCH = mark('bench', [5, 3, 0], 'before the workbench; the tools hang behind it', 0.7, Math.PI);
const WINDOW = mark('window', [6, -2, 0], 'at the window', 0.6, Math.PI / 2);
const SOFA = mark('seat_sofa', [-3, 4, 0.45], 'on the sofa', 0);
const BED = mark('bed', [3, 6, 0.5], 'lying in the bed', 0);
const CENTRE = mark('centre', [0, 0, 0], 'free floor in the middle', 2);
const MARKS = [DOOR, BENCH, WINDOW, SOFA, BED, CENTRE];

describe('what the script says about where somebody begins', () => {
  const start = (text: string, who = 'ANNA') => {
    const s = scriptedStart(sceneOf(text), who, MARKS);
    return `${s.mark?.name ?? '-'} ${s.pose ?? '-'}${s.busy ? ' busy' : ''}${s.enters ? ' enters' : ''}`;
  };

  it.each([
    ['ANNA stands at the door.', 'door -'],
    ['ANNA waits by the window.', 'window -'],
    ['ANNA sets a lamp on the workbench.', 'bench - busy'],
    ['ANNA saws a board at the bench.', 'bench - busy'],
    ['ANNA looks out of the window.', 'window - busy'],
    ['ANNA stands in the middle of the room.', 'centre -'],
    // seats: with a word of sitting, or on them
    ['ANNA sits on the couch.', 'seat_sofa sit'],
    ['ANNA lies in the bed.', 'bed lie'],
    ['ANNA is asleep in the bed.', 'bed lie'],
    ['ANNA dusts the sofa.', '- -'],
    ['ANNA kneels beside the bed.', '- kneel'],
    // no seat is meant
    ['ANNA sits on the floor by the door.', 'door sit_ground'],
    ['ANNA crouches at the door.', 'door crouch'],
    // she begins somewhere else than where she goes or looks
    ['ANNA walks to the window.', '- -'],
    ['ANNA looks at the door.', '- -'],
    ['ANNA leaves through the door.', '- -'],
    // who comes in does so at the door
    ['ANNA enters.', 'door - enters'],
    ['ANNA comes in, wet from the rain.', 'door - enters'],
    // what others do is none of hers
    ['BEN stands at the door.', '- -'],
    ['BEN stands at the door. ANNA sits on the sofa.', 'seat_sofa sit'],
    // together
    ['ANNA and BEN stand at the window.', 'window -'],
    ['ANNA and BEN sit at the door. They laugh.', 'door sit'],
  ])('%s', (text, expected) => {
    expect(start(text)).toBe(expected);
  });

  it('knows where the second one of two is', () => {
    expect(start('ANNA and BEN stand at the window.', 'BEN')).toBe('window -');
    for (const text of ['Behind ANNA, BEN stands at the window.', 'Next to ANNA stands BEN at the window.']) {
      expect(start(text, 'ANNA')).toBe('- -');
      expect(start(text, 'BEN')).toBe('window -');
    }
    expect(start('Behind the door ANNA waits. BEN stands at the window.')).not.toContain('window');
  });

  it('finds a thing where no mark is meant', () => {
    const there = (w: string) => ['anvil', 'barrel', 'tree', 'door'].includes(w);
    const thing = (text: string) => scriptedStart(sceneOf(text), 'ANNA', MARKS, { there }).thing;
    expect(thing('ANNA hides behind the anvil.')).toEqual({ way: 'behind', word: 'anvil' });
    expect(thing('ANNA stands in front of the barrel.')).toEqual({ way: 'before', word: 'barrel' });
    expect(thing('ANNA sleeps under the tree.')).toEqual({ way: 'under', word: 'tree' });
    expect(thing('ANNA sits on the barrel.')).toEqual({ way: 'on', word: 'barrel' });
    // what is put on it is on it, not she
    expect(thing('ANNA puts a hammer on the anvil.')).toEqual({ way: 'by', word: 'anvil' });
    // a mark of that name is where the set wants her
    expect(scriptedStart(sceneOf('ANNA stands at the door.'), 'ANNA', MARKS, { there }).mark).toBe(DOOR);
    expect(thing('ANNA stands at the lathe.')).toBeNull();
    // what only has to do with it is near it, and nothing to stand on
    const lamp = (w: string, on: boolean) => w === 'stage' && !on;
    const near = (text: string) => scriptedStart(sceneOf(text), 'ANNA', MARKS, { there: lamp }).thing;
    expect(near('ANNA stands on the stage.')).toBeNull();
    expect(near('ANNA stands by the stage.')).toEqual({ way: 'by', word: 'stage' });
  });

  it('takes the mark of the heading, else the one with the most room', () => {
    expect(headingMark(sceneOf('Nothing.', 'INT. WORKSHOP - THE DOOR - DAY'), MARKS)).toBe(DOOR);
    expect(headingMark(sceneOf('Nothing.'), MARKS)).toBeNull();
    expect(mainMark(sceneOf('Nothing.'), MARKS)).toBe(CENTRE);
    expect(mainMark(sceneOf('Nothing.', 'INT. WORKSHOP, WINDOW - DAY'), MARKS)).toBe(WINDOW);
    expect(mainMark(sceneOf('Nothing.'), [SOFA, BED])).toBeNull();
    // who is inside is not out on the balcony, however much room there is
    const out = { ...CENTRE, name: 'balcony', radius: 5, note: 'outside, over the yard' };
    const deck = { ...CENTRE, name: 'deck', radius: 4, note: 'outside before the door' };
    expect(mainMark(sceneOf('Nothing.', 'INT. HOUSE - DAY'), [DOOR, out, CENTRE])).toBe(CENTRE);
    expect(mainMark(sceneOf('Nothing.', 'EXT. HOUSE - DAY'), [DOOR, out, CENTRE])).toBe(out);
    expect(mainMark(sceneOf('Nothing.', 'INT. HOUSE, BALCONY - DAY'), [DOOR, out, CENTRE])).toBe(out);
    expect(mainMark(sceneOf('Nothing.', 'INT. HOUSE - DAY'), [out, deck])).toBe(out);
    // by what the place is, or by the mark's own name, and not by what else lies there
    const shelf = { ...WINDOW, name: 'shelf', note: 'at the shelf with the hand lamp' };
    expect(headingMark(sceneOf('Nothing.', 'INT. LAMP ROOM - NIGHT'), [shelf])).toBeNull();
    expect(headingMark(sceneOf('Nothing.', 'INT. LAMP ROOM, THE SHELF - NIGHT'), [shelf])).toBe(shelf);
    const cliff = { ...WINDOW, name: 'cliff', note: 'high over the sea' };
    expect(headingMark(sceneOf('Nothing.', 'EXT. CLIFF EDGE - DAY'), [shelf, cliff])).toBe(cliff);
    expect(headingMark(sceneOf('Nothing.', 'EXT. HUT BY THE SEA - DAY'), [cliff])).toBeNull();
  });
});

describe('coming into a place under the open sky', () => {
  const HOLLOW = mark('hollow', [-12, 8, 0], 'in the middle of the hollow, tall grass around', 1.1);
  const TOWER = mark('door', [2, 0, 0], 'before the door of the tower', 0.9);
  const marks = [TOWER, HOLLOW];
  const text = 'ANNA wades into it.';

  it('is by no door where the heading names a place without one', () => {
    const hollow = sceneOf(text, 'EXT. HOLLOW BEHIND THE TOWER - NIGHT');
    expect(comesByDoor(hollow, marks)).toBe(false);
    expect(comesByDoor(sceneOf(text, 'EXT. TOWER DOOR - NIGHT'), marks)).toBe(true);
    expect(comesByDoor(sceneOf(text, 'EXT. ISLAND - NIGHT'), marks)).toBe(true);
    // a room has its door, whatever part of it the heading names
    expect(comesByDoor(sceneOf(text, 'INT. WORKSHOP - WINDOW - DAY'), MARKS)).toBe(true);
    expect(scriptedStart(hollow, 'ANNA', marks).mark).toBe(TOWER);
    expect(scriptedStart(hollow, 'ANNA', marks, { byDoor: false }).mark).toBeNull();
  });

  it('is from some way off to where the scene plays', () => {
    const [anna] = plan(text, ['ANNA'], {
      marks,
      scene: sceneOf(text, 'EXT. HOLLOW BEHIND THE TOWER - NIGHT'),
    });
    const off = Math.hypot(anna.at[0] - HOLLOW.at[0], anna.at[1] - HOLLOW.at[1]);
    expect(off).toBeGreaterThan(1);
    expect(off).toBeLessThan(6);
  });
});

describe('describedAs', () => {
  it.each([
    ['Hand Lamp', 'a hand lamp', 1],
    ['Ceiling Lamp', 'a hand lamp', 0],
    ['Great Lamp with Lens', 'the glass of the great lamp', 2],
    ['Old Boat', 'his old wooden boat', 1],
    ['Books', 'the book', 0],
    ['Lamp', 'lamp', 0],
  ])('%s, called %s: %i', (label, what, expected) => {
    expect(describedAs(label, what)).toBe(expected);
  });
});

describe('wholeOf', () => {
  it.each([
    ['the glass of the great lamp', 'the great lamp'],
    ['the door of his boat', 'his boat'],
    ['a glass of water', null],
    ['the lever', null],
  ])('%s is part of %s', (what, whole) => {
    expect(wholeOf(what)).toBe(whole);
  });
});

describe('isCalled', () => {
  it.each([
    ['Street Lamp 3', 'lamp', 2],
    ['Street Lamp', 'lantern', 2],
    ['Rocks', 'rock', 2],
    ['Rocks', 'stones', 2],
    ['Bush', 'bushes', 2],
    ['Bookshelf', 'bookshelves', 2],
    ['Long Shelf', 'shelves', 2],
    ['Sofa', 'couch', 2],
    ['Pine', 'tree', 2],
    ['Young Tree', 'trees', 2],
    ['House with Bakery', 'house', 2],
    ['House with Bakery', 'bakery', 1],
    ['Flower Tub', 'flower', 1],
    ['Kitchen Table', 'chair', 0],
    ['Stool', 'tool', 0],
  ])('%s is what is called a %s: %i', (label, word, expected) => {
    expect(isCalled(label, word)).toBe(expected);
  });
});

// ---------------------------------------------------------------------------- places

const body = (who: string, o: Partial<StageBody> = {}): StageBody => ({
  who,
  actor: who.toLowerCase(),
  person: true,
  height: 1.7,
  radius: 0.27,
  front: 0,
  back: 0,
  ...o,
});
/** A wide floor with nothing on it. */
const OPEN: StageRoom = { stand: () => 0, taken: () => null, sees: () => true };

/** The same with something to lie on where the bed is. */
const BEDS: StageRoom = {
  ...OPEN,
  stand: (_x, _y, near) => near?.[2] ?? 0,
  bed: (at, yaw) => (at[0] === BED.at[0] ? { at: [at[0], at[1], at[2]], yaw } : null),
};

const plan = (
  text: string,
  who: readonly (string | StageBody)[],
  o: Partial<StageInput> = {},
  heading = HEADING,
) =>
  planPlaces({
    scene: sceneOf(text, heading),
    bodies: who.map((w) => (typeof w === 'string' ? body(w) : w)),
    marks: MARKS,
    room: OPEN,
    audience: [0, -1],
    centre: [0, 0, 0],
    standing: [],
    ...o,
  });
const apart = (a: PlannedPlace, b: PlannedPlace) => Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]);
/** Degrees from the way somebody faces to a point; positive: they would turn to their left. */
const turnTo = (p: PlannedPlace, at: readonly number[]) => {
  const yaw = Math.atan2(at[0] - p.at[0], -(at[1] - p.at[1]));
  return (Math.atan2(Math.sin(yaw - p.yaw), Math.cos(yaw - p.yaw)) * 180) / Math.PI;
};
const TALK = 'ANNA\nGood morning.\n\nBEN\nIs it?\n\nANNA\nIt is.';

describe('the places of a scene', () => {
  it('puts two who talk across the picture, turned to each other and a little to the audience', () => {
    const [anna, ben] = plan(TALK, ['ANNA', 'BEN']);
    expect(anna.mark).toBe('centre');
    expect(anna.at[1]).toBeCloseTo(ben.at[1], 5);
    expect(apart(anna, ben)).toBeCloseTo(talkDistance(body('A'), body('B')), 5);
    for (const [p, q] of [
      [anna, ben],
      [ben, anna],
    ]) {
      expect(Math.abs(turnTo(p, q.at))).toBeCloseTo(20, 1);
      // towards −Y, where the audience is
      expect(-Math.cos(p.yaw)).toBeLessThan(0);
    }
  });

  it('stands nobody in another, whatever the number', () => {
    for (const n of [2, 3, 4, 5]) {
      const places = plan('They wait.', CAST.slice(0, n));
      expect(places).toHaveLength(n);
      for (const [i, p] of places.entries())
        for (const q of places.slice(i + 1)) expect(apart(p, q), `${n}`).toBeGreaterThan(0.6);
    }
    const shape = groupShape(5, 1);
    // the ends are nearest to the audience, and nobody stands in line with another towards it
    expect(shape[0][1]).toBeCloseTo(shape[4][1], 9);
    expect(shape[2][1]).toBeGreaterThan(shape[0][1]);
    const across = shape.map((p) => p[0]).sort((a, b) => a - b);
    for (let i = 1; i < 5; i++) expect(across[i] - across[i - 1]).toBeGreaterThan(0.25);
  });

  it('leaves who works at a mark turned to the work', () => {
    const [anna] = plan('ANNA planes a board at the workbench.', ['ANNA']);
    expect([anna.mark, anna.yaw]).toEqual(['bench', Math.PI]);
    expect(anna.why).toContain('planes a board');
  });

  it('keeps whom one talks with in hearing', () => {
    const [anna, ben] = plan(`ANNA planes a board at the workbench.\n\n${TALK}`, ['ANNA', 'BEN']);
    expect(anna.mark).toBe('bench');
    expect(apart(anna, ben)).toBeLessThan(2);
    expect(ben.why).toBe('beside ANNA');
  });

  it('gathers several at one mark round it, and only them', () => {
    const text = 'ANNA, BEN and CLEO stand at the window. DOV sits on the sofa.';
    const [anna, ben, cleo, dov] = plan(text, ['ANNA', 'BEN', 'CLEO', 'DOV']);
    for (const p of [anna, ben, cleo]) expect(p.mark).toBe('window');
    expect(dov).toMatchObject({ mark: 'seat_sofa', pose: 'sit' });
    expect(dov.floor).not.toBeNull();
    expect(Math.min(apart(anna, ben), apart(ben, cleo), apart(anna, cleo))).toBeGreaterThan(0.6);
  });

  it('seats two who sit down together evenly on one seat', () => {
    const room: StageRoom = {
      ...OPEN,
      // a sofa 1.8 m wide
      stand: (x, y, from) =>
        Math.abs(x - SOFA.at[0]) < 0.9 && Math.abs(y - SOFA.at[1]) < 0.3 && from[2] > 0.3 ? 0.45 : 0,
    };
    const [anna, ben] = plan('ANNA and BEN sit on the sofa.', ['ANNA', 'BEN'], { room });
    expect([anna.pose, ben.pose]).toEqual(['sit', 'sit']);
    expect((anna.at[0] + ben.at[0]) / 2).toBeCloseTo(SOFA.at[0], 5);
    expect(apart(anna, ben)).toBeGreaterThanOrEqual(0.54);
    expect(anna.floor).toBeCloseTo(0, 5);
    expect(anna.yaw).toBeCloseTo(ben.yaw, 9);
  });

  it('sits down on the ground without a seat, and on an edge where there is one', () => {
    const [low] = plan('ANNA sits at the door.', ['ANNA']);
    expect(low).toMatchObject({ pose: 'sit_ground', floor: null, mark: 'door' });
    const room: StageRoom = { ...OPEN, ledge: () => ({ at: [-6, 0.4, 0.4], yaw: 0, floor: 0 }) };
    const [step] = plan('ANNA sits at the door.', ['ANNA'], { room });
    expect(step).toMatchObject({ pose: 'sit', floor: 0, at: [-6, 0.4, 0.4] });
  });

  describe('who gets up first of all', () => {
    it.each([
      // the seat the words name, else the one nearest to what comes next
      ['ANNA gets up from the couch.', 'seat_sofa sit'],
      ['ANNA (11) jumps up. She taps on the window.', 'bed sit'],
      ['ANNA springs to her feet and runs to the door.', 'seat_sofa sit'],
      ['ANNA rises slowly.', 'seat_sofa sit'],
      ['ANNA wakes. She looks at the window.', 'bed lie'],
      ['ANNA sits up.', 'bed lie'],
    ])('%s', (text, expected) => {
      const [p] = plan(text, ['ANNA'], { room: BEDS });
      expect(`${p.mark} ${p.pose}`).toBe(expected);
      expect(p.why).toContain('the script:');
    });

    it.each([
      // she stands already, or does something else
      'ANNA stands at the window. She jumps up.',
      'ANNA jumps up and down.',
      'ANNA climbs up on the bench.',
      'ANNA stands by the bench.',
      'BEN gets up. ANNA looks at him.',
    ])('not: %s', (text) => {
      const [p] = plan(text, ['ANNA'], { room: BEDS });
      expect(p.pose).not.toMatch(/sit|lie/);
    });

    it('stands where there is no seat', () => {
      const [p] = plan('ANNA jumps up.', ['ANNA'], { marks: [DOOR, CENTRE] });
      expect(p).toMatchObject({ pose: 'stand', floor: null });
    });
  });

  describe('who steers a boat', () => {
    const HELM_MARK = { ...CENTRE, name: 'helm', at: [4, 4, 0] as Vec3, radius: 0.4, note: 'at the wheel' };
    const BENCH = { ...SOFA, name: 'boat_bench', note: 'on the bench of the boat' };
    const marks = [CENTRE, HELM_MARK, BENCH];
    it.each([
      ['ANNA steers the boat through the waves.', 'helm'],
      ['ANNA looks at the sea. She turns the wheel.', 'helm'],
      ['ANNA sits. She takes the tiller.', 'helm'],
      ['ANNA sits on the bench.', 'boat_bench'],
      // she has to go there first
      ['ANNA walks to the bench. She takes the helm.', ''],
      ['BEN steers. ANNA looks at him.', 'centre'],
    ])('%s', (text, mark) => {
      const [p] = plan(text, ['ANNA'], { marks });
      expect(p.mark).toBe(mark);
    });
  });

  it('puts who enters away until their shot', () => {
    const comes = (who: string) => (who === 'BEN' ? { shot: 'S3', from: 7.5 } : null);
    const [anna, ben] = plan('ANNA saws at the bench. BEN enters.', ['ANNA', 'BEN'], { comes });
    expect(anna.from).toBe(0);
    expect(ben).toMatchObject({ from: 7.5, shot: 'S3', mark: 'door' });
  });

  it('does by hand what it is told', () => {
    const [anna, ben, cleo, dov] = plan(TALK, ['ANNA', 'BEN', 'CLEO', 'DOV'], {
      given: [
        { who: 'ANNA', mark: WINDOW, facing: 0 },
        { who: 'BEN', at: [2, 2, 0], facing: 'ANNA', pose: 'kneel' },
        { who: 'CLEO', beside: 'BEN', from: 3 },
        { who: 'DOV', at: [-2, -2, 0], facing: [-2, 5, 0] },
      ],
    });
    expect(anna).toMatchObject({ mark: 'window', yaw: 0, why: 'given', at: WINDOW.at });
    expect(ben).toMatchObject({ at: [2, 2, 0], pose: 'kneel' });
    expect(turnTo(ben, anna.at)).toBeCloseTo(0, 5);
    expect(apart(cleo, ben)).toBeLessThan(2);
    expect(cleo.from).toBe(3);
    expect(Math.abs(dov.yaw)).toBeCloseTo(Math.PI, 5);
  });

  it('gathers everybody at the mark it is told, at the distance it is told', () => {
    const [anna, ben] = plan(`ANNA planes a board at the workbench.\n\n${TALK}`, ['ANNA', 'BEN'], {
      gather: DOOR,
      distance: 3,
    });
    expect([anna.mark, ben.mark]).toEqual(['door', 'door']);
    expect(apart(anna, ben)).toBeCloseTo(3, 5);
  });

  it('leaves who has a place where they are, and goes to them', () => {
    const was = {
      who: 'BEN',
      actor: 'ben',
      at: [8, 8, 0] as Vec3,
      yaw: 0,
      floor: null,
      mark: '',
      pose: 'stand',
      from: 0,
    };
    const places = plan(TALK, ['ANNA'], { standing: [{ place: was, body: body('BEN') }] });
    expect(places.map((p) => p.who)).toEqual(['ANNA']);
    expect(Math.hypot(places[0].at[0] - 8, places[0].at[1] - 8)).toBeLessThan(2);
  });

  it('finds room beside what stands in the way, and says so when there is none', () => {
    const pillar: StageRoom = {
      ...OPEN,
      taken: (at, _yaw, b) => (Math.hypot(at[0], at[1]) < 0.8 + b.radius ? 'Pillar' : null),
    };
    const [anna] = plan('ANNA waits.', ['ANNA'], { room: pillar });
    expect(Math.hypot(anna.at[0], anna.at[1])).toBeGreaterThan(1.05);
    expect(Math.hypot(anna.at[0], anna.at[1])).toBeLessThan(1.8);
    expect(anna.warning).toBeUndefined();
    const full: StageRoom = { ...OPEN, taken: () => 'Boxes' };
    const [ben] = plan('BEN stands at the door.', ['BEN'], { room: full });
    expect(ben).toMatchObject({ at: DOOR.at, warning: "there is no room at 'door' (Boxes)" });
    const [cleo] = plan('CLEO waits.', ['CLEO'], { room: full });
    expect(cleo.warning).toBe('there is no room for them');
  });

  it('puts nobody before another in the picture of the whole set', () => {
    // seen from the front: across is x, and what is nearer hides what is behind it
    const picture = (at: Readonly<Vec3>, height: number, radius: number) => {
      const far = at[1] + 12;
      return {
        left: (at[0] - radius) / far,
        right: (at[0] + radius) / far,
        top: (height - 1.5) / far,
        bottom: -1.5 / far,
      };
    };
    const given = [{ who: 'ANNA', at: [0, 3, 0] as Vec3 }];
    const text = 'ANNA waits. BEN stands in front of the anvil.';
    const anvil: StageThing = { label: 'Anvil', min: [-0.5, 1.6, 0], max: [0.5, 2.2, 0.8], floor: 0 };
    const room: StageRoom = {
      ...OPEN,
      things: () => [anvil],
      taken: (at, _yaw, b) =>
        [0, 1].every((i) => at[i] > anvil.min[i] - b.radius && at[i] < anvil.max[i] + b.radius)
          ? 'Anvil'
          : null,
    };
    const blind = plan(text, ['ANNA', 'BEN'], { given, room });
    expect(Math.abs(blind[1].at[0])).toBeLessThan(0.1);
    expect(blind[1].at[1]).toBeLessThan(1.6 - 0.2);
    const seeing = plan(text, ['ANNA', 'BEN'], { given, room: { ...room, picture } });
    const [a, b] = seeing.map((p) => picture(p.at, 1.7, 0.27));
    expect(Math.min(a.right, b.right) - Math.max(a.left, b.left)).toBeLessThan(
      0.05 * (a.right - a.left) + 1e-9,
    );
  });

  it('keeps an animal clear with its whole length', () => {
    const horse = body('CLEO', { person: false, height: 1.6, radius: 0.4, front: 1.3, back: 1.1 });
    const [anna, cleo] = plan('ANNA pats CLEO.', ['ANNA', horse]);
    expect(apart(anna, cleo)).toBeGreaterThan(1.3);
    expect(talkDistance(body('ANNA'), horse)).toBeGreaterThan(1.3 + 0.27);
  });
});

describe('people on their way, and what they reach for', () => {
  const lamp: StageThing = { label: 'Lamp', min: [-1.1, -2.1, 0], max: [-0.9, -1.9, 0.2], floor: 0 };
  const LAMP = [-1, -2, 0.1] as const;
  const things = { room: { ...OPEN, things: (word: string) => (/lamp/i.test(word) ? [lamp] : []) } };

  it('has who walks off begin some way from where they go, and who is met wait there', () => {
    const [anna, ben] = plan('ANNA stands at the window. BEN walks over to Anna.', ['ANNA', 'BEN']);
    expect(anna.mark).toBe('window');
    // a way to be seen, not the other end of the world
    expect(apart(anna, ben)).toBeGreaterThan(2);
    expect(apart(anna, ben)).toBeLessThan(6);
  });

  it('has who walks along something begin at its other end, and who runs to them come from the other side', () => {
    const PIER = mark('pier', [0, -10, 0], 'on the pier, near the land', 0.8);
    const PIER_END = mark('pier_end', [1, -17, 0], 'at the end of the pier', 0.8);
    const marks = [PIER, PIER_END, CENTRE];
    const [anna] = plan('ANNA walks up the pier.', ['ANNA'], { marks });
    expect(anna.mark).not.toBe('pier');
    const off = (p: PlannedPlace): Vec3 => p.at.map((v, i) => v - PIER.at[i]) as Vec3;
    expect(Math.hypot(...off(anna))).toBeGreaterThan(1.5);
    // from the side of the end: out there it is −Y
    expect(off(anna)[1]).toBeLessThan(-1);
    expect(Math.abs(turnTo(anna, PIER.at))).toBeLessThan(20);
    const [a, b] = plan('ANNA walks up the pier.\n\nBEN runs towards her.', ['ANNA', 'BEN'], { marks });
    const [p, q] = [off(a), off(b)];
    expect((p[0] * q[0] + p[1] * q[1]) / (Math.hypot(...p) * Math.hypot(...q))).toBeLessThan(0);
  });

  it('stands who throws and who catches as far apart as a throw needs', () => {
    const [anna, ben] = plan('ANNA and BEN wait. Anna throws a ball to Ben.', ['ANNA', 'BEN']);
    expect(apart(anna, ben)).toBeCloseTo(3.2, 1);
  });

  it('has who takes a thing first of all begin at an arm’s length from it', () => {
    const [anna] = plan('ANNA picks up the lamp.', ['ANNA'], things);
    const off = Math.hypot(anna.at[0] - LAMP[0], anna.at[1] - LAMP[1]);
    expect(off).toBeGreaterThan(0.25);
    expect(off).toBeLessThan(0.9);
    expect(Math.abs(turnTo(anna, LAMP))).toBeLessThan(5);
  });

  it('but not when they had it before, or somebody hands it to them', () => {
    const far = (p: PlannedPlace) => Math.hypot(p.at[0] - LAMP[0], p.at[1] - LAMP[1]);
    const [holds] = plan(
      'ANNA stands at the window. Anna holds the lamp. Anna puts down the lamp.',
      ['ANNA'],
      things,
    );
    expect(holds.mark).toBe('window');
    const [ben, anna] = plan(
      'BEN holds the lamp. Ben gives Anna the lamp. ANNA puts the lamp on the bench.',
      ['BEN', 'ANNA'],
      things,
    );
    // she gets it from him: she stands with him, not at the bench
    expect(apart(ben, anna)).toBeLessThan(1.6);
    expect(anna.mark).not.toBe('bench');
    expect(far(anna)).toBeGreaterThan(0.9);
  });

  it('puts who goes to the door and out where they can be seen going', () => {
    const [anna, ben] = plan('ANNA and BEN talk. Ben leaves through the door.', ['ANNA', 'BEN']);
    expect(ben.from).toBe(0);
    expect(Math.hypot(ben.at[0] - DOOR.at[0], ben.at[1] - DOOR.at[1])).toBeGreaterThan(1.5);
    expect(apart(anna, ben)).toBeLessThan(2.5);
  });
});
