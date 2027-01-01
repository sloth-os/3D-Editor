import { describe, expect, it } from 'vitest';
import { filmBreakdown, parseFountain, scriptScenes, type ScriptBeat, type ScriptScene } from '../src';
import { filmEditor } from './film-script-fixture';

/** A scene with three who talk, and what happens after that. */
const TALK = 'ANNA (9), BEN and TOM stand in the yard.\n\nANNA\nHere.\n\nBEN\nNow.\n\nTOM\nWell.\n\n';
const scene = (action: string, first = ''): ScriptScene =>
  scriptScenes(parseFountain(`EXT. YARD - DAY\n\n${first}${action}\n`))[0];
const last = (action: string): ScriptBeat => scene(action, TALK).beats.at(-1)!;
const who = (action: string): string[] => scene(action).characters;

describe('who does something', () => {
  it.each([
    ['ANNA laughs.', 'ANNA'],
    ['Behind ANNA, BEN laughs.', 'BEN'],
    ['Behind ANNA stands BEN.', 'BEN'],
    ['Next to ANNA, BEN waits.', 'BEN'],
    ['Before ANNA can speak, BEN laughs.', 'BEN'],
    ['With BEN at her side, ANNA goes to the gate.', 'ANNA'],
    ["Anna's hand opens the gate.", 'ANNA'],
    ['The gate opens.', null],
  ])('%s', (text, by) => expect(last(text).by).toBe(by));

  it('is a thing, without what stands before it', () => {
    expect(last('Far away, a ship crosses the horizon.')).toMatchObject({ by: null, subject: 'a ship' });
    expect(last('Behind the crates, the old gate falls shut.').subject).toBe('the old gate');
    expect(last('The old, rusty gate falls shut.').subject).toBe('The old, rusty gate');
  });

  it.each([
    ['Something scratches at the door.', 'the door', ''],
    ['Somebody knocks at the door.', 'the door', ''],
    ['Something moves behind the long curtain.', 'the long curtain', 'Something'],
    ['Someone laughs outside.', '', ''],
    ['Nobody is in the yard.', '', ''],
    ['Something falls from the sky.', '', 'Something'],
  ])('is nobody the script names, and the picture shows where: %s', (text, subject, happens) =>
    expect(last(text)).toMatchObject({ by: null, subject, happens }),
  );

  it('is a crew when several do it together', () => {
    const crew = (text: string) => [last(text).by, ...last(text).with];
    for (const text of [
      'ANNA, BEN and TOM run to the gate.',
      'ANNA (9), BEN (11) and TOM run to the gate.',
      'They laugh.',
      'Everybody laughs.',
      'The friends run.',
    ])
      expect(crew(text), text).toEqual(['ANNA', 'BEN', 'TOM']);
    expect(crew('ANNA and BEN look at the lamp.')).toEqual(['ANNA', 'BEN']);
    expect(crew('Both kneel.')).toEqual(['BEN', 'TOM']);
  });

  it('is no crew with whom somebody only looks at, stands by or leaves', () => {
    for (const text of [
      'ANNA looks at BEN and TOM.',
      'ANNA stands beside BEN.',
      'ANNA walks away from BEN, and TOM laughs.',
      'With BEN at her side, ANNA goes to the gate.',
    ])
      expect(last(text), text).toMatchObject({ by: 'ANNA', with: [] });
  });
});

describe('who is a character', () => {
  it.each([
    ['A ROBOT looks up.', ['ROBOT']],
    ['A ROBOT sits by the door.', ['ROBOT']],
    ['An old FISHERMAN mends a net.', ['FISHERMAN']],
    ['A LIGHTHOUSE KEEPER climbs the stairs.', ['LIGHTHOUSE KEEPER']],
    ['The ZORG looks at the moon.', ['ZORG']],
    ['LUCY sits by the door.', ['LUCY']],
    ['A bird, PIP, sits on the rail.', ['PIP']],
    ['A FOX and a CROW sit on the wall.', ['FOX', 'CROW']],
    ['ANNA (9) waits. ANNA and the BAKER sit on the step.', ['ANNA', 'BAKER']],
  ])('%s', (text, names) => expect(who(text)).toEqual(names));

  it.each([
    'An old LANTERN lies between the crates.',
    'A LETTER lies on the table.',
    'A MAP hangs on the wall.',
    'A CLOCK turns.',
    'A SIGN says: keep out.',
    'A PHOTO shows a boy.',
    'A MESSAGE appears on the screen.',
    'A COIN spins on the table.',
    'The TRAIN stops.',
    'A HAND reaches into the picture.',
    'SMOKE rises.',
  ])('nobody in: %s', (text) => {
    const s = scene(text);
    expect(s.characters).toEqual([]);
    // it is a thing the scene shows
    expect(s.beats.flatMap((b) => b.things).length).toBeGreaterThan(0);
  });

  it('is a thing that speaks, or is cast', () => {
    expect(who('An old LANTERN lies between the crates.\n\nLANTERN\nPsst.')).toEqual(['LANTERN']);
    const { doc, ok } = filmEditor();
    ok('film.script_set', { text: 'EXT. YARD - DAY\n\nAn old LANTERN lies between the crates.\n' });
    expect(filmBreakdown(doc).cast).toEqual([]);
    ok('film.role', { name: 'LANTERN' });
    expect(filmBreakdown(doc).cast.map((r) => r.name)).toEqual(['LANTERN']);
  });
});

describe('what happens to things', () => {
  it.each([
    ['The gate opens.', 'The gate'],
    ['Slowly the drawbridge lowers.', 'the drawbridge'],
    ['The raft swings round towards the tower.', 'The raft'],
    ['The great lamp begins to turn.', 'The great lamp'],
    ['The beam stutters, flickers and dies.', 'The beam'],
    ['The lights go out.', 'The lights'],
    ['Hundreds of lights wake in the grass.', 'Hundreds of lights'],
    ['The wind blows the candle out.', 'the candle'],
    ['A vase falls from the shelf.', 'A vase'],
    ['A cart rolls down the hill.', 'A cart'],
  ])('somebody has to make it: %s', (text, what) => expect(last(text).happens).toBe(what));

  it.each([
    'The road climbs the hill.',
    'A path winds up to the tower.',
    'The tower rises over the roofs.',
    'The hatch opens onto the yard.',
    'Smoke rises from the chimney.',
    'The sign swings in the wind.',
    'Sunlight streams through the window.',
    'The fire flickers.',
    'The wind takes the sail.',
    'A map lies on the table.',
    'ANNA opens the gate.',
  ])('it is so, or somebody does it: %s', (text) => {
    expect(last(text).happens).toBe('');
    expect(last(text).kind).not.toBe('IMPACT');
  });

  it('is found by what it stands for', () => {
    expect(last('The gate is shut. It opens.').happens).toBe('The gate');
  });
});

describe('what somebody does', () => {
  /** What the last sentence tells: its kinds, who does it, what with. */
  const told = (action: string) => {
    const b = last(action);
    return [b.kinds.join('+'), b.by, b.object];
  };

  it.each([
    // the lists do not know these verbs: the word after them tells
    ['ANNA waters the plants.', 'HANDLE', 'the plants'],
    ['ANNA slowly unclasps the lid.', 'HANDLE', 'the lid'],
    ['ANNA gapes at the ship.', 'LOOK', 'the ship'],
    ['ANNA inches towards the edge.', 'MOVE', 'the edge'],
    ['ANNA (9) shudders.', 'POSE', ''],
    ['ANNA takes hold of the rope.', 'HANDLE', 'the rope'],
    ['ANNA helps carry the crate.', 'HANDLE', 'the crate'],
    ['ANNA jumps up.', 'POSE', ''],
    ['ANNA jumps over the fence.', 'MOVE', 'the fence'],
    ['ANNA turns to the window.', 'LOOK', 'the window'],
    // what a part of the body does, its owner does, and only with that part
    ['Her small hands hold the cup.', 'HANDLE', 'the cup'],
    ['Her eyes follow it.', 'LOOK', ''],
    ['Her eyes widen.', 'FACE', ''],
    ['Her eyes widen and she runs.', 'FACE+MOVE', ''],
    ['Her heart pounds.', 'FACE', ''],
  ])('%s', (text, kinds, object) => {
    expect(told(`ANNA smiles. She waits.\n\n${text}`)).toEqual([kinds, 'ANNA', object]);
  });

  it.each([
    ['The lamp sputters, flickers and dies.', 'The lamp', ''],
    ['Warm light falls on the wall.', 'Warm light', 'the wall'],
    ['Lights stream in and fill the yard.', 'Lights', ''],
    ['Then the lights rise.', 'the lights', ''],
    ['One after the other, hundreds of lights wake.', 'hundreds of lights', ''],
    ['On the crate lies a map.', 'a map', 'a map'],
    ['Between the waves, a small boat with a red lantern.', 'a small boat', ''],
    ['A long silence.', '', ''],
  ])('is nobody’s doing: %s', (text, subject, object) => {
    expect(last(text)).toMatchObject({
      kind: expect.stringMatching(/STATE|WAIT/),
      by: null,
      subject,
      object,
    });
  });

  it('takes no words for verbs or people that are none', () => {
    expect(last('ANNA, soaked, stands in the doorway.').kinds).toEqual(['POSE']);
    expect(last('ANNA always waits here.').kinds).toEqual(['WAIT']);
    expect(last('ANNA and BEN alone in the dark.')).toMatchObject({ by: 'ANNA', kinds: ['STATE'] });
    expect(last('ANNA grips the rail with both hands.')).toMatchObject({ others: [] });
    expect(last('Rain and waves.')).toMatchObject({ by: null, subject: '' });
  });

  it('touches somebody when it is their face, or hand', () => {
    const it_ = (text: string) => last(`ANNA smiles. She waits.\n\n${text}`);
    expect(it_('BEN wipes her face.')).toMatchObject({ by: 'BEN', kind: 'TOUCH', others: ['ANNA'] });
    expect(it_('ANNA wipes her face.')).toMatchObject({ by: 'ANNA', kind: 'FACE', others: [] });
    expect(it_('A leaf lands on her hand.')).toMatchObject({
      by: null,
      near: { name: 'ANNA', part: 'HANDLE' },
    });
  });

  it('comes into a yard out of the door, and leaves a room so', () => {
    const first = (heading: string) =>
      scriptScenes(parseFountain(`${heading}\n\nMIRA (11) steps out of the door.\n`))[0].beats[0].kind;
    expect(first('EXT. YARD - DAY')).toBe('ENTER');
    expect(first('INT. ROOM - DAY')).toBe('EXIT');
    expect(last('ANNA steps out of the shed.').kind).toBe('EXIT');
  });
});

describe('what “it” is', () => {
  const about = (first: string, then: string) => last(`${first} ${then}`);

  it('is what the sentence before tells of', () => {
    expect(about('A lighthouse stands on its rock.', 'Its beam sweeps over the sea.').subject).toBe(
      'A lighthouse',
    );
    expect(about('ANNA lifts a lamp.', 'It flickers in the wind.').subject).toBe('a lamp');
    expect(about('ANNA opens her hands. One firefly.', 'It rises.').subject).toBe('One firefly');
    expect(about('On the crate lies a map.', 'Its corner lifts.').subject).toBe('a map');
  });

  it('is not the wind', () => {
    expect(about('ANNA lifts a lamp.', 'The wind blows its flame out.').about).toBe('a lamp');
    expect(about('ANNA lifts a lamp. The wind blows.', 'It goes out.').subject).toBe('a lamp');
  });
});

describe('who he and she are', () => {
  const doer = (text: string, part: string): string | null =>
    scene(text).beats.find((b) => b.text.includes(part))!.by;

  it('is somebody else than who does it to him', () => {
    const text = 'NORA stares at him. BEN waits. NORA waves.\n\nNORA turns round. She sits down.';
    expect(doer(text, 'She sits')).toBe('NORA');
  });

  it('is who was named before, in a sentence that opens with it and names another', () => {
    const text = 'ANNA stands up. She runs to BEN and hugs him.';
    const b = scene(text, TALK).beats.find((x) => x.deeds.some((d) => d.verb === 'hug'))!;
    expect(b.by).toBe('ANNA');
    expect(b.deeds.find((d) => d.verb === 'hug')!.partner).toBe('BEN');
  });

  it('is told by a name that says it', () => {
    const text = 'GRANDPA JOE and NORA stand in the yard. She laughs. He hugs PIP.';
    expect(doer(text, 'He hugs')).toBe('GRANDPA JOE');
  });

  it('comes to us who comes out and was not there before', () => {
    const kinds = (text: string) => scene(text, TALK).beats.at(-1)!.kind;
    expect(kinds('NORA comes out.')).toBe('ENTER');
    expect(kinds('ANNA goes out.')).toBe('EXIT');
  });
});
