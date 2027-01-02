import { describe, expect, it } from 'vitest';
import {
  deedShares,
  goesSomewhere,
  goesTo,
  metBy,
  paceOf,
  parseFountain,
  passesWith,
  presenceOf,
  scriptScenes,
  throwsTo,
  worksDoor,
  type ScriptScene,
} from '../src';

/* Who goes where by the words of a script, and who is there when (film/going.ts). */

const CAST = ['ANNA', 'BEN', 'CLEO'];
const sceneOf = (text: string, heading = 'INT. WORKSHOP - DAY'): ScriptScene =>
  scriptScenes(parseFountain(`${heading}\n\n${text}\n`), { cast: CAST })[0];
const deedsOf = (text: string) => sceneOf(text).beats.flatMap((b) => b.deeds);

describe('what leads somewhere', () => {
  it.each([
    ['ANNA walks to the window.', true],
    ['ANNA hides behind the bench.', true],
    ['ANNA enters.', true],
    ['ANNA leaves.', true],
    ['ANNA climbs onto the bench.', true],
    ['ANNA hides the letter.', false],
    ['ANNA looks at the window.', false],
    ['ANNA picks up a saw.', false],
    ['ANNA dances.', false],
  ])('%s %s', (text, expected) => {
    expect(deedsOf(text).some(goesSomewhere)).toBe(expected);
  });

  it('goes as fast as the words and the legs are', () => {
    const pace = (text: string, height = 1.7) => paceOf(deedsOf(text)[0], height);
    expect(pace('ANNA walks to the window.')).toBeCloseTo(1.25, 5);
    expect(pace('ANNA walks slowly to the window.')).toBeLessThan(0.95);
    expect(pace('ANNA runs to the window.')).toBeGreaterThan(2.5);
    expect(pace('ANNA walks quickly to the window.')).toBeLessThan(pace('ANNA runs to the window.'));
    expect(pace('ANNA walks to the window.', 1.1)).toBeLessThan(1.05);
  });

  it('shares the time of a sentence among what is done in it', () => {
    const shares = deedShares(deedsOf('ANNA walks to the bench and picks up the saw.'));
    expect(shares).toHaveLength(2);
    expect(shares[0] + shares[1]).toBeCloseTo(1, 9);
    expect(shares[0]).toBeGreaterThan(shares[1]);
  });
});

describe('what goes from one to the other', () => {
  it.each([
    ['ANNA gives Ben the saw.', 'BEN'],
    ['ANNA hands the saw to Ben.', 'BEN'],
    ['ANNA throws a cloth at Ben.', 'BEN'],
    ['ANNA takes the saw from Ben.', null],
    ['ANNA puts the saw on the bench.', null],
  ])('%s %s', (text, expected) => {
    expect(goesTo(deedsOf(text)[0])).toBe(expected);
  });

  it('changes hands with who gets it, or who it is taken from', () => {
    expect(passesWith(deedsOf('ANNA gives Ben the saw.')[0])).toBe('BEN');
    expect(passesWith(deedsOf('ANNA takes the saw from Ben.')[0])).toBe('BEN');
    expect(passesWith(deedsOf('ANNA puts the saw on the bench.')[0])).toBeNull();
  });

  it('knows who throws to whom, either way', () => {
    const s = sceneOf('ANNA throws the ball to Ben. CLEO gives Ben a cloth.');
    expect(throwsTo(s, 'ANNA', 'BEN')).toBe(true);
    expect(throwsTo(s, 'BEN', 'ANNA')).toBe(true);
    expect(throwsTo(s, 'BEN', 'CLEO')).toBe(false);
  });
});

describe('who is there when', () => {
  /** For each part of a scene who is there, by initials. */
  const there = (text: string, heading?: string): string => {
    const s = sceneOf(text, heading);
    const p = presenceOf(s);
    return s.parts.map((_x, i) => [...p.at(i)].map((n) => n[0]).join('')).join(' ');
  };

  it.each([
    // there from the start, whoever is told of first
    ['ANNA saws a board. BEN waits.', 'AB AB'],
    // who comes in is away before, and there from then on
    ['ANNA saws a board. BEN enters. Ben sits down.', 'A AB AB'],
    ['ANNA saws a board. BEN comes in from the yard.', 'A AB'],
    // who goes out is there until then
    ['ANNA and BEN saw a board. Ben leaves. Anna goes on.', 'AB AB A'],
    ['ANNA saws a board. BEN runs out through the door. Anna sighs.', 'AB AB A'],
    // out and in again
    ['ANNA and BEN wait. Ben leaves. Anna sighs. Ben returns with a lamp.', 'AB AB A AB'],
    // goes away from something, and is still there
    ['ANNA stands by the window. Anna walks away from the window. Anna sits down.', 'A A A'],
    // goes on about them as if they were there: they were not gone
    ['ANNA goes to the door. Anna leaves the saw on the bench. Anna sits down.', 'A A A'],
    // who speaks is there
    ['ANNA saws a board.\n\nBEN\nGood morning.', 'AB AB'],
  ])('%s', (text, expected) => {
    expect(there(text)).toBe(expected);
  });

  it('is gone into another room, but not into the one the scene plays in', () => {
    expect(there('ANNA waits. Anna walks into the kitchen.', 'INT. HALL - DAY')).toBe('A A');
    const s = sceneOf('ANNA walks into the kitchen. Anna sits down.', 'INT. KITCHEN - DAY');
    expect(presenceOf(s).passage('ANNA', s.beats[0].deeds[0])).toBe('IN');
    const g = sceneOf('ANNA waits. Anna walks into the kitchen.', 'INT. HALL - DAY');
    expect(presenceOf(g).passage('ANNA', g.beats[1].deeds[0])).toBe('OUT');
    const chair = sceneOf('ANNA sinks into the chair.');
    expect(presenceOf(chair).passage('ANNA', chair.beats[0].deeds[0])).toBeNull();
  });

  it('names the sentence by which somebody comes who was away', () => {
    const p = presenceOf(sceneOf('ANNA saws a board. She looks up. BEN enters.'));
    expect(p.comes('BEN')).toBe(2);
    expect(p.comes('ANNA')).toBeNull();
    expect(presenceOf(sceneOf('BEN leaves. Ben returns.')).comes('BEN')).toBeNull();
  });

  it.each([
    'BEN comes down the pier with a rope.',
    'BEN walks up the path.',
    'BEN runs over the sand.',
    'BEN comes along the beach.',
    'BEN comes running.',
    'BEN walks down the steps to Anna.',
  ])('%s: has come when the scene went on without them before', (text) => {
    const s = sceneOf(`ANNA waits. ${text} Ben sits down.`, 'EXT. HARBOUR - DAY');
    const p = presenceOf(s);
    expect(p.comes('BEN')).toBe(1);
    expect(p.passage('BEN', s.beats[1].deeds[0])).toBe('IN');
    expect(s.parts.map((_x, i) => p.at(i).has('BEN'))).toEqual([false, true, true]);
  });

  it.each([
    // the first one the scene tells of
    'Waves. BEN comes down the pier.',
    // somebody who is there already goes somewhere
    'ANNA looks at Ben. BEN walks down the pier.',
    'ANNA waits. BEN looks up. Ben comes down the pier.',
    'ANNA waits. BEN walks over to Anna.',
    'ANNA waits. BEN runs to the window.',
    'ANNA waits. BEN walks up and down the pier.',
    'ANNA waits. BEN comes closer.',
    'ANNA waits. BEN goes down the stairs.',
    'ANNA waits.\n\nBEN\nHello.\n\nBEN walks up the path.',
  ])('%s: was there from the start', (text) => {
    expect(presenceOf(sceneOf(text, 'EXT. HARBOUR - DAY')).comes('BEN')).toBeNull();
  });
});

describe('who is met', () => {
  it('names who comes to somebody soon after', () => {
    const s = sceneOf('ANNA stands at the window. BEN enters. Ben walks over to Anna.');
    expect(metBy(s, 'ANNA', 0)).toBe('BEN');
    expect(metBy(s, 'BEN', 0)).toBeNull();
    // from a part on
    expect(metBy(s, 'ANNA', 2)).toBeNull();
  });

  it('is not met by who comes much later, or goes away from them', () => {
    const late = sceneOf(
      'ANNA waits. Anna sighs. Anna saws. Anna sneezes. Anna sits. BEN walks over to Anna.',
    );
    expect(metBy(late, 'ANNA', 0)).toBeNull();
    const away = sceneOf('ANNA waits. BEN walks away from Anna.');
    expect(metBy(away, 'ANNA', 0)).toBeNull();
  });
});

describe('doors', () => {
  it.each([
    ['ANNA opens the door.', 'open'],
    ['ANNA pushes the gate open.', 'open'],
    ['ANNA closes the door.', 'closed'],
    ['ANNA slams the door.', 'closed'],
    ['ANNA opens the letter.', null],
    ['ANNA knocks at the door.', null],
    ['ANNA pushes the door.', null],
  ])('%s %s', (text, expected) => {
    expect(worksDoor(deedsOf(text)[0])).toBe(expected);
  });

  it('has whoever opens the door and comes in be on the other side of it before', () => {
    const scene = sceneOf(
      'BEN sits at the bench.\n\nANNA opens the door and comes in.\n\nBEN\nYou are late.',
    );
    const here = presenceOf(scene);
    const beat = scene.beats.find((b) => b.deeds.some((d) => d.verb === 'open'))!;
    const [opens, comes] = beat.deeds;
    expect(here.passage('ANNA', opens)).toBeNull();
    expect(here.passage('ANNA', comes)).toBe('IN');
    // who opens a window or a door and stays was there all along
    const stays = sceneOf('BEN sits at the bench.\n\nANNA opens the door.\n\nANNA walks to the bench.');
    const there = presenceOf(stays);
    expect(stays.beats.flatMap((b) => b.deeds).map((d) => there.passage('ANNA', d))).not.toContain('IN');
  });
});

describe('who comes out', () => {
  it('was not there before', () => {
    const scene = sceneOf('BEN sits at the bench.\n\nANNA comes out.\n\nANNA\nHello.', 'EXT. YARD - DAY');
    expect(presenceOf(scene).comes('ANNA')).toBe(1);
  });
});
