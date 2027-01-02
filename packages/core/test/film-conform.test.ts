import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COVERAGE_STYLES,
  filmBreakdown,
  filmChecks,
  filmSteps,
  filmTimeline,
  getShots,
  lackingScenes,
  rewrittenScenes,
  rewrittenWords,
  sceneChanges,
  scriptLinePlaces,
  type ConformedPart,
  type ConformedScene,
  type SceneDoc,
  type ShotData,
} from '../src';
import { HARBOUR, filmEditor, undoManager, type FilmEditor } from './film-script-fixture';

/*
 * A scene that is rewritten after its shots were made (docs/film-editing.md, "A scene that is rewritten"): what became
 * of each line and sentence, and what film.conform makes of it while everything that stays keeps what it has.
 */

type Edits = readonly (readonly [was: string, now: string])[];

/** The script with some of its words changed. */
function edited(text: string, edits: Edits): string {
  return edits.reduce((t, [was, now]) => {
    if (t.split(was).length !== 2) throw new Error(`not once in the script: ${was}`);
    return t.replace(was, () => now);
  }, text);
}

/** A project with a covered script, without people or cameras. */
function covered(text: string, more: object = {}): FilmEditor {
  const e = filmEditor();
  e.ok('film.script_set', { text });
  e.ok('film.shots_from_script', { cameras: 'NONE', stage: 'NONE', ...more });
  e.reports.length = 0;
  return e;
}

const shotNamed = (doc: SceneDoc, name: string): ShotData => {
  const s = getShots(doc).find((x) => x.name === name);
  if (!s) throw new Error(`no shot ${name}: ${getShots(doc).map((x) => x.name)}`);
  return s;
};
const planOf = (doc: SceneDoc, name: string) => doc.getShotFilm(shotNamed(doc, name).id).plan!;
const changesOf = (doc: SceneDoc, number = '1') =>
  sceneChanges(
    doc,
    filmBreakdown(doc).scenes.find((s) => s.number === number)!,
  )!;
/** What is not as it was: 'NEW LINE The snow is early this year.' */
const told = (doc: SceneDoc, number = '1') =>
  changesOf(doc, number)
    .parts.filter((p) => p.is !== 'KEPT')
    .map((p) => `${p.is} ${p.what} ${p.text}`);
const partOf = (s: ConformedScene, words: string): ConformedPart => {
  const p = s.parts.find((x) => x.text.includes(words));
  if (!p) throw new Error(`nothing is told of ${words}: ${s.parts.map((x) => x.text)}`);
  return p;
};
const lengths = (doc: SceneDoc) =>
  new Map(getShots(doc).map((s) => [s.name, s.frame_end - s.frame_start + 1]));

const LAMP = `INT. ATTIC - NIGHT

ANNA (30) opens a box of letters.
SUPER: Three years later

SUPER: Autumn

BEN (40) sits by the stove.

ANNA
Did you keep all of it?

BEN
Only what was yours.

Anna takes a letter out of the box.
`;

const ASKS: Edits[number] = [
  'And where is your dad?',
  'And where is he now, this dad of yours, that he lets you run about here?',
];
const SNOW: Edits[number] = [
  "Out there. He said he'd be back before the snow.\n",
  "Out there. He said he'd be back before the snow.\n\nOTTO\nThe snow is early this year.\n",
];
const ONLY: Edits[number] = ['MILA\n(without looking up)\nIt only has to get to my dad.\n\n', ''];

describe('what was written since the shots were made', () => {
  it('is nothing right after they were made, however the scenes are covered', () => {
    const lights = readFileSync(
      join(import.meta.dirname, '../../../examples/small-lights/script.fountain'),
      'utf8',
    );
    for (const script of [HARBOUR, LAMP, lights])
      for (const style of COVERAGE_STYLES)
        for (const pace of style === 'CLASSIC' ? [0.5, 1, 2, 4] : [1]) {
          const { doc } = covered(script, { style, pace });
          const { scenes } = filmBreakdown(doc);
          expect(
            rewrittenScenes(doc, scenes).map((r) => [r.scene.number, told(doc, r.scene.number)]),
            `${style} ${pace}`,
          ).toEqual([]);
        }
  });

  it('is found by the words: kept, reworded, new, gone', () => {
    const { doc, ok } = covered(HARBOUR);
    const all = changesOf(doc).parts.length;
    ok('film.script_set', { text: edited(HARBOUR, [ASKS, SNOW, ONLY]) });
    expect(told(doc)).toEqual([
      'GONE LINE It only has to get to my dad.',
      `REWORDED LINE ${ASKS[1]}`,
      'NEW LINE The snow is early this year.',
    ]);
    const { parts } = changesOf(doc);
    expect(parts).toHaveLength(all + 1);
    const asks = parts.find((p) => p.is === 'REWORDED')!;
    expect(asks).toMatchObject({ was: 'And where is your dad?', speaker: 'OTTO', index: 1 });
    expect(asks.places.map((p) => p.shot)).toEqual([shotNamed(doc, '1-100').id]);
    // the other scenes are as they were
    expect(rewrittenScenes(doc, filmBreakdown(doc).scenes).map((r) => r.scene.number)).toEqual(['1']);
  });

  it('knows a sentence of the action by what it tells, not by where it stands', () => {
    const { doc, ok } = covered(HARBOUR);
    ok('film.script_set', {
      text: edited(HARBOUR, [
        // the same happens in other words
        [
          'She kneels at the edge and sets the boat on the water.',
          'She kneels and sets the boat on the black water.',
        ],
        // something else happens
        ['Neither of them says anything.', 'A dog barks behind the nets.'],
      ]),
    });
    expect(told(doc).sort()).toEqual([
      'GONE BEAT Neither of them says anything.',
      'NEW BEAT A dog barks behind the nets.',
      'REWORDED BEAT She kneels and sets the boat on the black water.',
    ]);
  });

  it('tells lines that changed places as moved, and as few as can be', () => {
    const { doc, ok } = covered(HARBOUR);
    const come = "OTTO\nCome. I'll show you something.\n\n";
    ok('film.script_set', {
      text: edited(HARBOUR, [
        [come, ''],
        ['Otto puts down the net.', `${come}Otto puts down the net.`],
      ]),
    });
    expect(told(doc)).toEqual(["MOVED LINE Come. I'll show you something."]);
    // conforming would not mend it: nothing lacks
    expect(lackingScenes(doc, filmBreakdown(doc).scenes)).toEqual([]);
  });

  it('lets the sentence stand that is the same when another one is put before it in other words', () => {
    const { doc, ok } = covered(LAMP);
    ok('film.script_set', {
      text: edited(LAMP, [
        ['BEN (40) sits by the stove.', '@'],
        ['ANNA (30) opens a box of letters.', 'BEN (40) sits by the stove.'],
        ['@', 'ANNA (30) opens the box of letters.'],
      ]),
    });
    expect(told(doc)).toEqual([
      'GONE BEAT ANNA (30) opens a box of letters.',
      'NEW BEAT ANNA (30) opens the box of letters.',
    ]);
  });

  it('counts the texts on the picture too', () => {
    const { doc, ok } = covered(LAMP);
    ok('film.script_set', {
      text: edited(LAMP, [
        ['SUPER: Three years later', 'SUPER: Ten years later'],
        ['SUPER: Autumn\n\n', ''],
      ]),
    });
    expect(told(doc)).toEqual(['REWORDED BEAT SUPER: Ten years later', 'GONE BEAT SUPER: Autumn']);
    expect(rewrittenWords(changesOf(doc).parts)).toBe('1 title reads otherwise, 1 title is gone');
  });

  it('is unknown of shots that were made by hand', () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: HARBOUR });
    e.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48 });
    e.ok('film.shot', { shot: 'A', scene: '1' });
    expect(sceneChanges(e.doc, filmBreakdown(e.doc).scenes[0])).toBeNull();
    expect(e.no('film.conform', { scene: '1' })).toMatch(/do not know which lines they show/);
    expect(e.no('film.conform', { scene: '2' })).toMatch(/has no shots yet: film\.shots_from_script/);
    expect(e.no('film.conform', { scene: '9' })).toMatch(/9/);
    // told which lines it has, it can be asked
    e.ok('film.shot', { shot: 'A', lines: [1] });
    expect(told(e.doc)).toContain('NEW LINE It only has to get to my dad.');
  });
});

describe('film.conform', () => {
  it('only tells, until it is to do it', () => {
    const { doc, ok } = covered(HARBOUR);
    ok('film.script_set', { text: edited(HARBOUR, [ASKS, SNOW, ONLY]) });
    const was = JSON.stringify(doc.toSnapshot());
    const r = ok('film.conform');
    expect(JSON.stringify(doc.toSnapshot())).toBe(was);
    expect(r.applied).toBe(false);
    expect(r.scenes).toHaveLength(1);
    const [s] = r.scenes;
    expect(s).toMatchObject({ number: '1', kept: changesOf(doc).parts.length - 3, left_over: ['1-070'] });
    expect(partOf(s, 'this dad of yours')).toMatchObject({ is: 'REWORDED', shots: ['1-100'] });
    expect(partOf(s, 'this dad of yours').does).toMatch(/1-100 gets \d\.\d s longer/);
    expect(partOf(s, 'early this year')).toMatchObject({ is: 'NEW', shots: ['1-135'] });
    expect(partOf(s, 'get to my dad')).toMatchObject({ is: 'GONE', does: 'nothing is left of 1-070' });
    // and it does what it told
    const done = ok('film.conform', { apply: true });
    const own = (x: ConformedScene) => x.parts.map((p) => [p.is, p.text, p.shots, p.does]);
    expect(own(done.scenes[0])).toEqual(own(s));
    expect(Math.abs(done.scenes[0].longer - s.longer)).toBeLessThan(0.1);
    expect(told(doc)).toEqual([]);
    expect(ok('film.conform').scenes).toEqual([]);
  });

  it('puts new lines between their neighbours and gives other words their time', () => {
    const { doc, ok } = covered(HARBOUR);
    const was = lengths(doc);
    const order = getShots(doc).map((s) => s.name);
    ok('film.script_set', { text: edited(HARBOUR, [ASKS, SNOW, ONLY]) });
    const [s] = ok('film.conform', { apply: true }).scenes;
    expect(s.made.map((x: { name: string }) => x.name)).toEqual(['1-135']);
    expect(getShots(doc).map((x) => x.name)).toEqual([
      ...order.slice(0, order.indexOf('1-130') + 1),
      '1-135',
      ...order.slice(order.indexOf('1-130') + 1),
    ]);
    const now = lengths(doc);
    for (const name of order) {
      if (name === '1-100') expect(now.get(name)! - was.get(name)!, name).toBeGreaterThan(48);
      else expect(now.get(name), name).toBe(was.get(name));
    }
    expect(planOf(doc, '1-135').lines).toMatchObject([
      { line: 3, speaker: 'OTTO', text: 'The snow is early this year.' },
    ]);
    expect(planOf(doc, '1-070').lines).toEqual([]);
    // what came after moved along, one shot after the other
    const shots = getShots(doc).filter((x) => doc.getShotFilm(x.id).scene === '1');
    shots.forEach((x, i) => i && expect(x.frame_start, x.name).toBe(shots[i - 1].frame_end + 1));
  });

  it('shows what a long picture had no time for, once that picture has lost what it showed', () => {
    const first =
      'The harbour lies in the dark, and only the lighthouse turns its slow beam over the water and the roofs.';
    const nets =
      'Nets hang between the poles, heavy with rain, and the boats pull at their ropes. The lamp goes out.';
    const e = covered(`EXT. HARBOUR - NIGHT\n\n${first} ${nets}\n`, { style: 'LYRICAL', pace: 0.5 });
    expect(getShots(e.doc)).toHaveLength(1);
    expect(planOf(e.doc, '1-010').beats!.map((b) => b.beat)).toEqual([0]);
    expect(told(e.doc)).toEqual([]);
    // the picture still shows the harbour: the rest is told as before
    e.ok('film.script_set', { text: `EXT. HARBOUR - NIGHT\n\n${first.replace('slow', 'pale')} ${nets}\n` });
    expect(changesOf(e.doc).parts.map((p) => p.is)).toEqual(['REWORDED', 'KEPT', 'KEPT']);
    e.ok('film.script_set', { text: `EXT. HARBOUR - NIGHT\n\n${nets}\n` });
    expect(changesOf(e.doc).parts.map((p) => p.is)).toEqual(['GONE', 'NEW', 'NEW']);
    e.ok('film.conform', { apply: true });
    expect(told(e.doc)).toEqual([]);
    expect(changesOf(e.doc).parts.every((p) => p.places.length > 0)).toBe(true);
  });

  it('takes shots nothing is left of out when told to', () => {
    const { doc, ok, reports } = covered(HARBOUR);
    ok('film.script_set', { text: edited(HARBOUR, [ONLY]) });
    const length = filmTimeline(doc).length;
    const own = lengths(doc).get('1-070')!;
    ok('film.conform', { apply: true });
    expect(reports.join()).toContain('nothing is left of 1-070; remove: true takes it out');
    const { doc: two, ok: run } = covered(HARBOUR);
    run('film.script_set', { text: edited(HARBOUR, [ONLY]) });
    const [s] = run('film.conform', { apply: true, remove: true }).scenes;
    expect(s).toMatchObject({ removed: ['1-070'], left_over: [] });
    expect(getShots(two).map((x) => x.name)).not.toContain('1-070');
    expect(filmTimeline(two).length).toBe(length - own);
  });

  it('lets a picture of both take new lines in', () => {
    const { doc, ok } = covered(HARBOUR, { style: 'LYRICAL' });
    expect(planOf(doc, '2-040')).toMatchObject({ purpose: 'TWO_SHOT', who: ['OTTO', 'MILA'] });
    const [first, second] = planOf(doc, '2-040').lines;
    const was = lengths(doc).get('2-040')!;
    ok('film.script_set', {
      text: edited(HARBOUR, [['(beat)\nIt floats.\n', '\nMILA\nWho was it?\n\nOTTO\nIt floats.\n']]),
    });
    expect(told(doc, '2')).toEqual(['NEW LINE Who was it?']);
    const [s] = ok('film.conform', { apply: true }).scenes;
    expect(s.made).toEqual([]);
    const now = planOf(doc, '2-040').lines;
    expect(now.map((l) => l.text)).toEqual([first.text, 'Who was it?', second.text]);
    expect(now[0]).toMatchObject({ frame: first.frame, length: first.length });
    expect(now[1].frame).toBeGreaterThanOrEqual(now[0].frame + now[0].length);
    expect(now[2].frame).toBeGreaterThanOrEqual(now[1].frame + now[1].length);
    // it got the time they need, and no more
    expect(lengths(doc).get('2-040')! - was).toBe(now[2].frame - second.frame);
  });

  it('gives a silent picture of somebody who listens the line they are given there', () => {
    const { doc, ok } = covered(HARBOUR);
    expect(planOf(doc, '1-170')).toMatchObject({ purpose: 'REACTION', who: ['MILA'], lines: [] });
    const n = getShots(doc).length;
    ok('film.script_set', {
      text: edited(HARBOUR, [
        ["Come. I'll show you something.\n", "Come. I'll show you something.\n\nMILA\nWhat is it?\n"],
      ]),
    });
    const [s] = ok('film.conform', { apply: true }).scenes;
    expect(partOf(s, 'What is it?').shots).toEqual(['1-170']);
    expect(getShots(doc)).toHaveLength(n);
    expect(planOf(doc, '1-170')).toMatchObject({ purpose: 'SINGLE', lines: [{ text: 'What is it?' }] });
  });

  it('works on all scenes that were rewritten, and leaves the others alone', () => {
    const { doc, ok } = covered(HARBOUR);
    const last = getShots(doc).filter((s) => doc.getShotFilm(s.id).scene === '3');
    ok('film.script_set', {
      text: edited(HARBOUR, [
        SNOW,
        ['Did you make it?', 'Did you make this one all by yourself, with your own hands?'],
      ]),
    });
    const r = ok('film.conform', { apply: true });
    expect(r.scenes.map((s: ConformedScene) => s.number)).toEqual(['1', '2']);
    const now = getShots(doc).filter((s) => doc.getShotFilm(s.id).scene === '3');
    expect(now.map((s) => [s.id, s.frame_end - s.frame_start])).toEqual(
      last.map((s) => [s.id, s.frame_end - s.frame_start]),
    );
    expect(rewrittenScenes(doc, filmBreakdown(doc).scenes)).toEqual([]);
  });

  it('is one step of the undo', () => {
    const { doc, ok } = covered(HARBOUR);
    ok('film.script_set', { text: edited(HARBOUR, [ASKS, SNOW, ONLY]) });
    const was = JSON.stringify(doc.toSnapshot());
    const undo = undoManager(doc);
    ok('film.conform', { apply: true, remove: true });
    expect(undo.undoStack).toHaveLength(1);
    undo.undo();
    expect(JSON.stringify(doc.toSnapshot())).toBe(was);
  });

  it('has the titles of the script follow it', () => {
    const { doc, ok } = covered(LAMP);
    const strips = () =>
      doc
        .listStrips()
        .filter((s) => s.type === 'TITLE')
        .map((s) => s.text);
    expect(strips()).toEqual(['Three years later', 'Autumn']);
    ok('film.script_set', {
      text: edited(LAMP, [
        ['SUPER: Three years later', 'SUPER: Ten years later'],
        ['SUPER: Autumn\n\n', ''],
        ['Only what was yours.\n', 'Only what was yours.\n\nSUPER: That night\n'],
      ]),
    });
    // one that was laid over another picture by hand is known by its words
    const strip = doc.listStrips().find((s) => s.text === 'Three years later')!;
    const other = getShots(doc)[2].id;
    doc.updateStrip(strip.id, { shot: other });
    ok('film.conform', { apply: true });
    expect(strips().sort()).toEqual(['Ten years later', 'That night']);
    expect(doc.getStrip(strip.id)).toMatchObject({ shot: other, text: 'Ten years later' });
    expect(told(doc)).toEqual([]);
  });

  it('tells a title whose words stay when it goes to another picture, and keeps what was set on it', () => {
    const e = covered(LAMP);
    const titles = () =>
      e.doc
        .listStrips()
        .filter((s) => s.type === 'TITLE')
        .map((s) => `${getShots(e.doc).find((x) => x.id === s.shot)!.name} ${s.text}`);
    expect(titles()).toEqual(['1-020 Three years later', '1-030 Autumn']);
    const autumn = e.doc.listStrips().find((s) => s.text === 'Autumn')!;
    e.doc.updateStrip(autumn.id, { frame_length: 77 });
    const sits = 'BEN (40) sits by the stove.';
    e.ok('film.script_set', { text: edited(e.doc.getScript(), [[sits, `Ben laughs.\n\n${sits}`]]) });
    const plan = e.ok('film.conform').scenes[0] as ConformedScene;
    const r = e.ok('film.conform', { apply: true }).scenes[0] as ConformedScene;
    for (const s of [plan, r])
      expect(partOf(s, 'Autumn')).toMatchObject({ is: 'MOVED', does: 'its title goes to 1-025' });
    expect(titles()).toEqual(['1-020 Three years later', '1-025 Autumn']);
    expect(e.doc.getStrip(autumn.id)).toMatchObject({ frame_length: 77 });
    expect(rewrittenScenes(e.doc, filmBreakdown(e.doc).scenes)).toEqual([]);
  });

  it('keeps approved shots as long as they are, and says what it cannot do', () => {
    const { doc, ok } = covered(HARBOUR);
    ok('film.approve', { shots: ['1-100'], what: 'TIMING', by: 'Ada' });
    const was = lengths(doc);
    ok('film.script_set', { text: edited(HARBOUR, [ASKS, SNOW]) });
    const [s] = ok('film.conform', { apply: true }).scenes;
    expect(partOf(s, 'this dad of yours').not_done).toMatch(/1-100.*Ada/);
    expect(lengths(doc).get('1-100')).toBe(was.get('1-100'));
    // the rest is done beside it
    expect(getShots(doc).map((x) => x.name)).toContain('1-135');
    expect(told(doc)).toEqual([`REWORDED LINE ${ASKS[1]}`]);
  });

  it('leaves the cuts beside the one in the film with what they show', () => {
    const { doc, ok } = covered(HARBOUR);
    ok('film.cut_save', { name: 'Long' });
    ok('film.trim', { shot: '1-040', end_by: -20 });
    /** How long each shot of the cut in the film is. */
    const shown = () => getShots(doc).map((s) => [s.name, s.frame_end - s.frame_start + 1]);
    const order = getShots(doc).map((s) => s.name);
    ok('film.script_set', { text: edited(HARBOUR, [ASKS, SNOW]) });
    ok('film.conform', { apply: true });
    const here = new Map(getShots(doc).map((s) => [s.name, s.frame_start]));
    const long = shown().find(([name]) => name === '1-100')![1];
    ok('film.cut_use', { name: 'Long', present_as: 'Short' });
    expect(getShots(doc).map((s) => s.name)).toEqual(order);
    // the scene has more time, and every picture still begins where it did
    for (const s of getShots(doc)) expect(s.frame_start, s.name).toBe(here.get(s.name));
    expect(shown().find(([name]) => name === '1-100')![1]).toBe(long);
    // this cut has not got the new line yet, and can have it too
    expect(told(doc)).toContain('NEW LINE The snow is early this year.');
    ok('film.conform', { apply: true });
    expect(told(doc)).toEqual([]);
    ok('film.cut_use', { name: 'Short' });
    expect(told(doc)).toEqual([]);
    expect(getShots(doc).map((s) => s.name)).toContain('1-135');
  });

  it('leaves a title on its picture when a sentence from elsewhere comes before it in the script', () => {
    const { doc, ok } = covered(LAMP);
    const takes = 'Anna takes a letter out of the box.';
    const on = (text: string) =>
      getShots(doc).find((s) => s.id === doc.listStrips().find((x) => x.text === text)!.shot)!.name;
    const was = on('Autumn');
    expect(was).not.toBe(on('Three years later'));
    const text = doc.getScript().replace(`${takes}\n`, '');
    ok('film.script_set', { text: edited(text, [['SUPER: Autumn', `${takes}\n\nSUPER: Autumn`]]) });
    const [s] = ok('film.conform', { apply: true }).scenes;
    expect(s.parts.map((p: { is: string; text: string }) => [p.is, p.text])).toEqual([['MOVED', takes]]);
    expect(on('Autumn')).toBe(was);
    // and later, when something else of the scene is written anew
    ok('film.script_set', { text: edited(doc.getScript(), [['Only what was yours.', 'No.']]) });
    ok('film.conform', { apply: true });
    expect(on('Autumn')).toBe(was);
  });

  it('leaves the second picture of a line over when its words end in the first', () => {
    const { doc, ok, reports } = covered(HARBOUR);
    ok('film.shot_split', { shot: '1-130', on: 'He said' });
    const length = lengths(doc).get('1-130');
    ok('film.script_set', {
      text: edited(doc.getScript(), [["Out there. He said he'd be back before the snow.", 'Out there.']]),
    });
    const told = ok('film.conform', { scene: '1' }).scenes[0];
    expect(told.left_over).toEqual(['1-130 (2)']);
    ok('film.conform', { scene: '1', apply: true });
    expect(planOf(doc, '1-130').lines.map((l) => l.text)).toEqual(['Out there.']);
    expect(lengths(doc).get('1-130')).toBe(length);
    expect(planOf(doc, '1-130 (2)').lines).toEqual([]);
    expect(reports.join()).toMatch(/nothing is left of 1-130 \(2\); .*desk\.shot_remove \{"shots":/);
  });

  it('gives a new picture the time its size needs', () => {
    const { doc, ok } = covered(HARBOUR, { style: 'COMEDY', pace: 2 });
    const sails = 'The wind takes the sail.';
    ok('film.script_set', { text: edited(doc.getScript(), [[sails, `Mila sits down.\n\n${sails}`]]) });
    const [made] = ok('film.conform', { apply: true }).scenes[0].made;
    const short = filmChecks(doc).filter((f) => f.code === 'shot_too_short');
    expect(short.map((f) => f.message).filter((m) => m.includes(made.name))).toEqual([]);
  });

  it('holds for scripts that are rewritten at random', () => {
    let seed = 0;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const SAYS = ['No.', 'Wait for me!', 'I have been sitting here since the morning, and nobody came by.'];
    const DOES = ['waits.', 'looks at the door.', 'sits down.', 'runs away as fast as the wind.'];
    for (let run = 1; run <= 48; run++) {
      seed = Math.imul(run, 2654435761) >>> 0;
      const script = [HARBOUR, LAMP][rnd(2)];
      const style = COVERAGE_STYLES[rnd(COVERAGE_STYLES.length)];
      const { doc, ok } = covered(script, { style, pace: [1, 1, 0.5, 2][rnd(4)] });
      const shots = getShots(doc);
      if (rnd(3) === 0) ok('film.approve', { shots: [shots[rnd(shots.length)].name], what: 'TIMING' });
      const names = filmBreakdown(doc).cast.map((c) => c.name);
      const blocks = script.split(/\n\s*\n/);
      const from = blocks.findIndex((b) => /^(INT|EXT)\./.test(b)) + 1;
      for (let k = 0; k <= rnd(4); k++) {
        const at = from + rnd(blocks.length - from);
        const who = names[rnd(names.length)];
        const own = !/^(INT|EXT)\.|^[>=]|^(CUT|FADE)/.test(blocks[at]);
        const what = rnd(5);
        if (what === 0) blocks.splice(at, 0, `${who}\n${SAYS[rnd(SAYS.length)]}`);
        else if (what === 1) blocks.splice(at, 0, `${who} ${DOES[rnd(DOES.length)]}`);
        else if (what === 2) blocks.splice(at, 0, 'SUPER: The next morning');
        else if (what === 3 && own) blocks.splice(at, 1);
        else if (own) blocks[at] = blocks[at].replace(/ \w+ \w+([.?!,])/, ' quite another thing$1');
      }
      ok('film.script_set', { text: blocks.join('\n\n') });
      const approved = new Map(
        [...doc.approvedShots().keys()].map((id) => [
          id,
          lengths(doc).get(doc ? getShots(doc).find((s) => s.id === id)!.name : ''),
        ]),
      );
      const plan = ok('film.conform');
      const r = ok('film.conform', { apply: true });
      // what is told before is what is done
      r.scenes.forEach((s: ConformedScene, i: number) =>
        expect(Math.abs(s.longer - plan.scenes[i].longer), `run ${run} ${style}`).toBeLessThan(0.05),
      );
      const open = new Set(
        r.scenes.flatMap((s: ConformedScene) => s.parts.filter((p) => p.not_done).map((p) => p.text)),
      );
      const where = `run ${run} ${style}`;
      for (const { scene, changes } of rewrittenScenes(doc, filmBreakdown(doc).scenes))
        for (const p of changes.parts)
          if (p.is !== 'KEPT' && p.is !== 'MOVED')
            expect(open.has(p.text), `${where}: scene ${scene.number} still has ${p.is} ${p.text}`).toBe(
              true,
            );
      const now = getShots(doc);
      const all = [...now].sort((a, b) => a.frame_start - b.frame_start);
      all.forEach(
        (s, i) => i && expect(s.frame_start, `${where}: ${s.name}`).toBeGreaterThan(all[i - 1].frame_end),
      );
      // the old ones are all there, in their order
      const old = new Set(shots.map((s) => s.id));
      expect(
        now.filter((s) => old.has(s.id)).map((s) => s.id),
        where,
      ).toEqual(shots.map((s) => s.id));
      expect(new Set(now.map((s) => s.name)).size, where).toBe(now.length);
      for (const [id, length] of approved)
        expect(lengths(doc).get(now.find((s) => s.id === id)!.name), where).toBe(length);
    }
  });
});

describe('what else tells of a rewritten scene', () => {
  const SAME = { scene: '1', apply: true };

  it('is a finding for what nobody hears, and one for the rest', () => {
    const { doc, ok } = covered(HARBOUR);
    const found = () =>
      filmChecks(doc).filter((f) => f.code === 'line_without_shot' || f.code === 'scene_rewritten');
    expect(found()).toEqual([]);
    ok('film.script_set', { text: edited(HARBOUR, [ASKS, SNOW, ONLY]) });
    expect(found()).toHaveLength(2);
    // (they are told in the order of the film)
    const [other, unheard] = found();
    expect(unheard).toMatchObject({
      code: 'line_without_shot',
      severity: 'warning',
      message: "Nobody hears 'The snow is early this year.' of scene 1: no shot has this line",
      shot: shotNamed(doc, '1-130').id,
      call: { operator: 'film.conform', params: SAME },
    });
    expect(other).toMatchObject({
      code: 'scene_rewritten',
      message: 'Scene 1 was rewritten since its shots were made: 1 line reads otherwise, 1 line is gone',
      call: { operator: 'film.conform', params: SAME },
    });
    ok('film.conform', SAME);
    expect(found()).toEqual([]);
  });

  it('is the next step of the film', () => {
    const { doc, ok } = covered(HARBOUR);
    const shots = () => filmSteps(doc).find((s) => s.id === 'shots')!;
    expect(shots().about).not.toContain('rewritten');
    ok('film.script_set', { text: edited(HARBOUR, [SNOW]) });
    expect(shots()).toMatchObject({ state: 'partly' });
    expect(shots().about).toContain('scene 1 was rewritten since');
    expect(shots().calls[0]).toMatchObject({ operator: 'film.conform', params: SAME });
  });

  it('is told by whoever goes by the lines of the film', () => {
    const { doc, ok, no, reports } = covered(HARBOUR);
    ok('film.script_set', { text: edited(HARBOUR, [SNOW]) });
    const tells =
      /No shot of scene 1 has 'The snow is early this year\.': film\.conform \{"scene": "1", "apply": true\}/;
    expect(ok('sound.speak_script', { scene: '1' }).warnings.join('\n')).toMatch(tells);
    ok('film.subtitles', { scene: '1' });
    expect(reports.join('\n')).toMatch(tells);
    reports.length = 0;
    // not of a scene that was not asked for, nor of somebody else's line
    ok('film.subtitles', { scene: '2' });
    expect(reports.join('\n')).not.toMatch(/No shot of scene/);
    const mila = ok('sound.speak_script', { scene: '1', role: 'MILA', again: true }).warnings;
    expect(mila.join('\n')).not.toMatch(/No shot of scene/);
    // the coverage that is asked for again keeps the shots there are, and says what fits them
    ok('film.shots_from_script', { cameras: 'NONE', stage: 'NONE' });
    expect(reports.join('\n')).toContain(
      'Scene 1 was rewritten since its shots were made: film.conform fits these',
    );
    expect(getShots(doc).map((s) => s.name)).not.toContain('1-135');
    expect(no('film.conform', { scene: '1', pace: 9 })).toMatch(/pace/);
  });

  it('leaves the lines that stay with their shots and voices', () => {
    const { doc, ok } = covered(HARBOUR);
    ok('sound.speak_script', { scene: '1' });
    const at = () =>
      new Map(
        scriptLinePlaces(doc, filmTimeline(doc))
          .filter((p) => p.scene === '1')
          .map((p) => [p.text, p.parts.map((x) => x.shot)]),
      );
    const was = at();
    ok('film.script_set', { text: edited(HARBOUR, [ASKS, SNOW]) });
    const now = at();
    // the one that reads otherwise is where it was, the new one nowhere yet
    expect(now.get(ASKS[1])).toEqual(was.get(ASKS[0]));
    expect(now.has('The snow is early this year.')).toBe(false);
    for (const [text, shots] of was) if (text !== ASKS[0]) expect(now.get(text), text).toEqual(shots);
  });
});

describe('time that comes into a scene', () => {
  const after = "He said he'd be back before the snow.\n";
  const snow = [after, `${after}\nOTTO\nThe snow is early this year.\n`] as const;
  const filmEnd = (doc: SceneDoc) => filmTimeline(doc).length;

  it('does not part a shot that shows some frames of the one before', () => {
    const e = covered(HARBOUR);
    e.ok('film.trim', { shot: '1-130', end_by: 6 });
    const had = lengths(e.doc);
    const long = filmEnd(e.doc);
    e.ok('film.script_set', { text: edited(e.doc.getScript(), [snow]) });
    const plan = e.ok('film.conform', { scene: '1' }).scenes[0] as ConformedScene;
    const r = e.ok('film.conform', { scene: '1', apply: true }).scenes[0] as ConformedScene;
    const [made] = r.made.map((m) => m.name);
    const now = lengths(e.doc);
    expect(filmEnd(e.doc) - long).toBe(now.get(made)! - 6);
    expect(Math.abs(plan.longer * 24 - (now.get(made)! - 6))).toBeLessThan(2);
    now.delete(made);
    expect(now).toEqual(had.set('1-140', had.get('1-140')! - 6));
    expect(partOf(plan, 'early this year').does).toMatch(/1-140 gives the 6 frames up/);
  });

  it('leaves a line that begins before its shot as long as it was, and where it was', () => {
    const e = covered(HARBOUR);
    e.ok('film.trim', { shot: '1-100', start_by: 14, mode: 'ROLL' });
    const was = planOf(e.doc, '1-100').lines;
    expect(was[0].frame).toBe(-9);
    const dad = 'OTTO\nAnd where is your dad?';
    e.ok('film.script_set', {
      text: edited(e.doc.getScript(), [[dad, `MILA\nIt swims!\n\n${dad}`]]),
    });
    const r = e.ok('film.conform', { scene: '1', apply: true }).scenes[0] as ConformedScene;
    expect(r.made.map((m) => m.name)).toEqual(['1-095']);
    const at = (l: { frame: number; length: number; text: string }) => [l.frame, l.length, l.text];
    expect(planOf(e.doc, '1-100').lines.map(at)).toEqual(was.map(at));
  });

  it('takes the directions for a time along with their moment', () => {
    const e = covered(HARBOUR);
    const { doc, ok } = e;
    const begins = () =>
      Math.min(
        ...getShots(doc)
          .filter((s) => doc.getShotFilm(s.id).scene === '1')
          .map((s) => s.frame_start),
      );
    /** The seconds of a shot in its scene, and those of the direction that was given for it. */
    const both = () => {
      const s = shotNamed(doc, '1-130');
      const [d] = doc.getFilm().scenes['1'].directions!;
      return [s.frame_start - begins(), s.frame_end + 1 - begins(), d.from! * 24, d.to! * 24];
    };
    const same = () => {
      const [a, b, from, to] = both();
      expect(Math.abs(from - a), `from ${from}, the shot ${a}`).toBeLessThan(1.5);
      expect(Math.abs(to - b), `to ${to}, the shot ${b}`).toBeLessThan(1.5);
    };
    const [a, b] = [shotNamed(doc, '1-130').frame_start, shotNamed(doc, '1-130').frame_end + 1];
    const s = (f: number) => Math.round(((f - begins()) / 24) * 10) / 10;
    ok('film.direction', { scene: '1', direct: [{ who: 'MILA', from: s(a), to: s(b), hands: 'still' }] });
    same();

    const first = filmBreakdown(doc).scenes[0].beats[0].text;
    for (const text of [
      // a shot of its own right before it, one at the beginning of the scene, and time in a shot before it
      [
        "Out there. He said he'd be back",
        "Wait.\n\nOTTO\nFor whom?\n\nMILA\nOut there. He said he'd be back",
      ],
      [first, `A dog barks behind the nets.\n\n${first}`],
      [
        'It only has to get to my dad.',
        'It only has to get to my dad, over there, behind all of that water.',
      ],
    ] as const) {
      const long = filmEnd(doc);
      ok('film.script_set', { text: edited(doc.getScript(), [text]) });
      ok('film.conform', { scene: '1', apply: true });
      expect(filmEnd(doc)).toBeGreaterThan(long);
      same();
    }
    ok('film.shot_time', { shot: '1-070', by: 1 });
    same();
    ok('film.trim', { shot: getShots(doc)[0].name, start_by: 10 });
    same();
    ok('film.shot_split', { shot: '1-100', time: 0.5 });
    same();
    ok('desk.shot_remove', { shots: [getShots(doc)[0].id] });
    same();
  });
});

describe('the voice of a line that reads otherwise', () => {
  /** What is said in scene 1, as strips that lie in the film. */
  const said = (doc: SceneDoc) =>
    filmTimeline(doc)
      .shots.filter((s) => s.film.scene === '1')
      .flatMap((s) => doc.listStrips().filter((x) => x.shot === s.shot.id && x.type === 'SOUND'))
      .map((x) => doc.getSound(x.sound!)!.speech!.text);
  const WERE = ["That won't get far.", 'It only has to get to my dad.', 'And where is your dad?'];
  const LATER = ["Out there. He said he'd be back before the snow.", "Come. I'll show you something."];
  const reword = (e: FilmEditor, was: string, now: string) =>
    e.ok('film.script_set', { text: edited(e.doc.getScript(), [[was, now]]) });

  it('takes the place of the one with the old words, and is mixed like it', () => {
    const e = covered(HARBOUR);
    e.ok('sound.speak_script', { scene: '1' });
    expect(said(e.doc)).toEqual([...WERE, ...LATER]);
    const old = e.doc.listStrips().find((x) => e.doc.getSound(x.sound!)!.speech!.text === WERE[2])!;
    e.doc.updateStrip(old.id, { gain_db: -4, pan: 0.3 });
    reword(e, WERE[2], 'And where is he now?');
    const r = e.ok('sound.speak_script', { scene: '1' });
    expect(said(e.doc)).toEqual([...WERE.slice(0, 2), 'And where is he now?', ...LATER]);
    expect(r).toMatchObject({ spoken: 1, kept: 4 });
    expect(r.lines[2]).toMatchObject({ instead_of: WERE[2] });
    expect(e.doc.getStrip(r.lines[2].strip)).toMatchObject({ gain_db: -4, pan: 0.3 });
    expect((r.warnings ?? []).join()).not.toMatch(/goes on/);

    reword(
      e,
      'And where is he now?',
      'And where is he now, this dad of yours, who went out on the ice alone?',
    );
    expect(e.ok('sound.speak_script', { scene: '1' }).warnings.join()).toMatch(
      /frames into 'MILA: Out there\./,
    );
  });

  it('is one voice also where an approval keeps the shot as it is', () => {
    const e = covered(HARBOUR);
    e.ok('sound.speak_script', { scene: '1' });
    const place = scriptLinePlaces(e.doc).find((l) => l.text === WERE[2])!;
    e.ok('film.approve', { shots: [place.parts[0].shot], what: 'TIMING', by: 'Ada' });
    const now = 'And where is he now, this dad of yours?';
    reword(e, WERE[2], now);
    const come = "Come. I'll show you something in my shed.";
    reword(e, LATER[1], come);
    const r = e.ok('film.conform', { scene: '1', apply: true, finish: true });
    expect(partOf(r.scenes[0], 'this dad of yours').not_done).toMatch(/approved/);
    expect(said(e.doc)).toEqual([...WERE.slice(0, 2), now, LATER[0], come]);
  });
});

describe('a script that comes back without the numbers of its scenes', () => {
  const split = (t: string) => {
    const i = t.search(/^(INT|EXT)\./m);
    return { head: t.slice(0, i), parts: t.slice(i).split(/(?=^(?:INT|EXT)\.)/m) };
  };
  const SEA = 'EXT. SEA - NIGHT\n\nA boat in the dark. MILA sleeps in it.\n\nMILA\nPapa?\n\n';
  const numbers = (doc: SceneDoc) => filmBreakdown(doc).scenes.map((s) => `${s.number} ${s.place}`);
  const check = (doc: SceneDoc) =>
    filmChecks(doc).filter((f) => /scene_rewritten|line_without|scene_number|unknown_scene/.test(f.code));

  it('gives them back, and a scene put in gets one of its own', () => {
    const e = covered(HARBOUR);
    const { head, parts } = split(HARBOUR);
    const r = e.ok('film.script_set', { text: head + SEA + parts.join('') });
    expect(numbers(e.doc)).toEqual(['A1 SEA', '1 HARBOUR', "2 OTTO'S SHED", '3 HARBOUR']);
    expect(r.numbers_given_back.map((s: { number: string }) => s.number)).toEqual(['1', '2', '3']);
    expect(r.new_scenes).toMatchObject([{ number: 'A1' }]);
    expect(r.shots_without_scene).toEqual([]);
    expect(check(e.doc)).toEqual([]);
  });

  it('follows scenes that changed places and were rewritten a little', () => {
    const e = covered(HARBOUR);
    const { head, parts } = split(HARBOUR.replace('Did you make it?', 'Did you make this yourself?'));
    e.ok('film.script_set', { text: head + parts[1] + parts[0] + SEA + parts[2] });
    expect(numbers(e.doc)).toEqual(["2 OTTO'S SHED", '1 HARBOUR', '1A SEA', '3 HARBOUR']);
    expect(check(e.doc).map((f) => f.code)).toEqual(['scene_rewritten']);
  });

  it('gives the number of a scene that was cut to no other, and names its shots', () => {
    const e = covered(HARBOUR);
    const { head, parts } = split(HARBOUR);
    const r = e.ok('film.script_set', { text: head + parts[0] + SEA + parts[2] });
    expect(numbers(e.doc)).toEqual(['1 HARBOUR', '1A SEA', '3 HARBOUR']);
    expect(r.shots_without_scene[0]).toBe('2-010');
    // also when the other one comes later
    const f = covered(HARBOUR);
    const kept = split(f.doc.getScript());
    f.ok('film.script_set', { text: kept.head + kept.parts[0] + kept.parts[2] });
    f.ok('film.script_set', { text: kept.head + kept.parts[0] + SEA + kept.parts[2] });
    expect(numbers(f.doc)).toEqual(['1 HARBOUR', '1A SEA', '3 HARBOUR']);
  });

  it('leaves a script alone whose numbers nobody took', () => {
    const e = covered(HARBOUR);
    const { head, parts } = split(e.doc.getScript());
    const text = head + parts[0] + SEA + parts[1] + parts[2];
    e.ok('film.script_set', { text });
    expect(e.doc.getScript()).toBe(text);
    // a story that has no shots yet begins anew with 1
    const f = filmEditor();
    f.ok('film.script_set', { text: HARBOUR });
    f.ok('film.script_breakdown', { apply: true });
    f.ok('film.script_set', { text: LAMP });
    expect(numbers(f.doc)).toEqual(['1 ATTIC']);
  });

  it('never proposes to fit shots to a scene that is another one', () => {
    const e = covered(HARBOUR);
    const { head, parts } = split(e.doc.getScript());
    const heads = parts.map((p) => p.split('\n')[0]);
    const body = (i: number) => parts[i].slice(heads[i].length);
    e.ok('film.script_set', { text: head + heads[0] + body(1) + heads[1] + body(0) + parts[2] });
    const found = check(e.doc);
    expect(found.map((f) => f.code)).toEqual(['scene_rewritten', 'scene_rewritten']);
    expect(found.every((f) => !f.call && /another scene/.test(f.message))).toBe(true);
    const calls = filmSteps(e.doc).flatMap((s) => s.calls);
    expect(calls.some((c) => c.operator === 'film.conform' && c.params.apply)).toBe(false);
    const before = JSON.stringify(e.doc.toSnapshot());
    const r = e.ok('film.conform', { apply: true });
    expect(r.scenes).toEqual([]);
    expect(e.reports.join()).toMatch(/another scene/);
    expect(JSON.stringify(e.doc.toSnapshot())).toBe(before);
    expect(e.ok('film.conform', { scene: '1' }).scenes[0].parts.length).toBeGreaterThan(5);
  });

  it('tells what else the film has otherwise than the script', () => {
    const scenesOf = (d: SceneDoc) => [...new Set(filmTimeline(d).shots.map((s) => s.film.scene))].join(' ');
    const e = covered(HARBOUR);
    const { doc } = e;
    expect(e.ok('film.conform')).not.toHaveProperty('other_order');
    expect(e.reports.splice(0).join()).toMatch(/lines and actions .* are as it has them$/);
    const { head, parts } = split(doc.getScript());

    // scenes in another order
    e.ok('film.script_set', { text: head + parts[2] + parts[1] + parts[0] });
    const { other_order } = e.ok('film.conform');
    expect(e.reports.splice(0).join()).toMatch(/another order than the script.*film\.reorder/);
    for (const { call } of other_order) e.ok(call.operator, call.params);
    expect(scenesOf(doc)).toBe('3 2 1');
    expect(e.ok('film.conform')).not.toHaveProperty('other_order');

    // a scene that is cut out
    e.ok('film.script_set', { text: head + parts[2] + parts[0] });
    e.reports.length = 0;
    const [gone] = e.ok('film.conform').scenes_gone;
    expect(gone.scene).toBe('2');
    expect(e.reports.join()).toMatch(/no scene 2 any more.*2-010.*desk\.shot_remove/);
    e.ok('desk.shot_remove', { shots: gone.shots });
    expect(e.ok('film.conform')).not.toHaveProperty('scenes_gone');
  });

  it('tells a heading that names another place or hour until the scene is conformed', () => {
    const e = covered(HARBOUR);
    const { doc } = e;
    const [was, now] = ["INT. OTTO'S SHED - CONTINUOUS", 'EXT. LIGHTHOUSE - NIGHT'];
    const write = (a: string, b: string) =>
      e.ok('film.script_set', { text: edited(doc.getScript(), [[a, b]]) });
    expect(write(was, now).changed_headings).toEqual([{ scene: '2', was, heading: now }]);
    write(now, was);
    expect(e.ok('film.conform')).not.toHaveProperty('changed_headings');

    write(was, 'EXT. LIGHT');
    write('EXT. LIGHT', now);
    e.reports.length = 0;
    expect(e.ok('film.conform').changed_headings).toEqual([{ scene: '2', was, heading: now, place: true }]);
    expect(e.reports.join()).toMatch(/Scene 2: .*SHED.*LIGHTHOUSE.*film\.scene/);
    expect(e.ok('film.conform', { scene: '1' })).not.toHaveProperty('changed_headings');
    expect(e.ok('film.conform', { scene: '2', apply: true })).toHaveProperty('changed_headings');
    expect(e.ok('film.conform')).not.toHaveProperty('changed_headings');
  });

  it('conforms none of two scenes with one number', () => {
    const e = covered(HARBOUR);
    const { head, parts } = split(e.doc.getScript());
    const copy = parts[1].replace("OTTO'S SHED", 'BOAT HOUSE').replace('Did you make it?', 'Is that yours?');
    e.ok('film.script_set', { text: head + parts[0] + parts[1] + copy + parts[2] });
    expect(check(e.doc).map((f) => [f.code, !!f.call])).toEqual([['scene_number_twice', false]]);
    expect(e.no('film.conform', { scene: '2', apply: true })).toMatch(/SHED.*BOAT HOUSE/);
    const before = JSON.stringify(e.doc.toSnapshot());
    e.ok('film.conform', { apply: true });
    expect(e.reports.join()).toMatch(/SHED.*BOAT HOUSE/);
    expect(JSON.stringify(e.doc.toSnapshot())).toBe(before);
  });
});
