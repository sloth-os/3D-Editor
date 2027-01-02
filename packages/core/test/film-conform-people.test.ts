import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  cloneJson,
  DeskScene,
  faceEvents,
  filmTimeline,
  getShots,
  outdatedActing,
  SceneDoc,
  scriptLinePlaces,
  type ConformedScene,
  type FCurve,
  type ShotData,
  type Vec3,
} from '../src';
import { HARBOUR, filmEditor, type FilmEditor } from './film-script-fixture';

/*
 * What stays when a rewritten scene is conformed (docs/film-editing.md, "A scene that is rewritten"): a scene with
 * cameras, people who act, voices and subtitles, some of it set by hand.
 */

const ASKS = 'And where is your dad?';
const ASKS_NOW = 'And where is he now, this dad of yours, that he lets you run about here?';
const SNOW = "Out there. He said he'd be back before the snow.\n";
const SNOW_NOW = `${SNOW}\nOTTO\nThe snow is early this year.\n`;
const ONLY = 'MILA\n(without looking up)\nIt only has to get to my dad.\n\n';
const OPENS = 'Grey water. Fishing boats knock';
const OPENS_NOW = `The moon goes down. Otto mends a net.\n\n${OPENS}`;

/** The finished scene, as bytes: each test rewrites its own. */
let finished: Uint8Array;
let e: FilmEditor;
let doc: SceneDoc;
/** A camera and a lamp somebody set by hand. */
const BY_HAND = '1-100';

beforeAll(() => {
  const f = filmEditor();
  f.ok('film.script_set', { text: HARBOUR });
  f.ok('desk.set_build', { width: 14, depth: 10, interior: false, sky: true });
  f.ok('character.create', { preset: 'mila', name: 'Mila', location: [-0.55, 0, 0], facing_deg: 90 });
  f.ok('character.create', { preset: 'walter', name: 'Otto', location: [0.65, 0.1, 0], facing_deg: -90 });
  f.ok('film.script_breakdown', { apply: true });
  f.ok('film.shots_from_script', { scene: '1' });
  f.ok('film.stage', { scene: '1', keep: false });
  f.ok('sound.speak_script', { scene: '1' });
  f.ok('film.perform', { scene: '1' });
  f.ok('film.subtitles', { scene: '1' });
  const shot = getShots(f.doc).find((s) => s.name === BY_HAND)!;
  const [x, y, z] = f.doc.getObject(shot.camera!)!.location;
  f.ok('object.transform_set', { objects: [shot.camera], location: [x + 0.2, y, z + 0.1] });
  f.ok('film.shot', { shot: BY_HAND, look: { exposure: 0.4 } });
  f.ok('desk.shot_update', { shot: BY_HAND, notes: 'the best one' });
  finished = f.doc.encodeState();
}, 120_000);
beforeEach(() => {
  e = filmEditor(SceneDoc.fromUpdate(finished));
  doc = e.doc;
});

const shotNamed = (name: string): ShotData => {
  const s = getShots(doc).find((x) => x.name === name);
  if (!s) throw new Error(`no shot ${name}: ${getShots(doc).map((x) => x.name)}`);
  return s;
};
const id = (name: string): string => doc.listObjects().find((o) => o.name === name)!.id;
function rewrite(...edits: (readonly [string, string])[]): void {
  let text = doc.getScript();
  for (const [was, now] of edits) {
    expect(text.split(was), was).toHaveLength(2);
    text = text.replace(was, () => now);
  }
  e.ok('film.script_set', { text });
}
const conform = (more: object = {}): ConformedScene =>
  e.ok('film.conform', { scene: '1', apply: true, ...more }).scenes[0];

/** A camera as its shot has it: where it stands, its lens, and its keys by the frames of the shot. */
function cameraOf(name: string) {
  const s = shotNamed(name);
  const o = doc.getObject(s.camera!)!;
  const keys = (owner: string): [string, FCurve['keyframes']][] =>
    doc
      .listFCurves(owner)
      .map((c) => [
        `${c.path} ${c.index}`,
        c.keyframes.map((k) => ({ ...k, frame: k.frame - s.frame_start })),
      ]);
  return cloneJson({
    location: o.location,
    rotation: o.rotation_euler,
    constraints: o.constraints,
    camera: doc.getCamera(o.data!),
    keys: [...keys(o.id), ...keys(o.data!)],
  });
}
/** Where everybody is and how they hold themselves when a shot begins. */
function peopleAt(name: string): Record<string, { feet: Vec3; head: Vec3; facing: Vec3 }> {
  const desk = new DeskScene(doc);
  const frame = shotNamed(name).frame_start;
  return Object.fromEntries(
    ['Mila', 'Otto'].map((n) => {
      const s = desk.subject(id(n), frame)!;
      return [n, { feet: s.feet, head: s.head, facing: s.facing }];
    }),
  );
}
const closeTo = (a: Vec3, b: Vec3, most = 0.005): void =>
  a.forEach((x, i) => expect(Math.abs(x - b[i])).toBeLessThan(most));

describe('what stays when a scene is conformed', () => {
  it('is every camera, and what was set by hand', () => {
    const names = getShots(doc)
      .filter((s) => s.camera)
      .map((s) => s.name);
    const was = new Map(names.map((n) => [n, cameraOf(n)]));
    const films = new Map(getShots(doc).map((s) => [s.id, doc.getShotFilm(s.id)]));
    rewrite([ASKS, ASKS_NOW], [SNOW, SNOW_NOW], [ONLY, '']);
    const s = conform();
    expect(s.made.map((x) => [x.name, !!x.camera])).toEqual([['1-135', true]]);
    for (const n of names) {
      const now = cameraOf(n);
      const old = was.get(n)!;
      expect(now.location, n).toEqual(old.location);
      expect(now.rotation, n).toEqual(old.rotation);
      expect(now.camera, n).toEqual(old.camera);
      // (one that moves does so over the new length of its shot)
      if (n !== BY_HAND) expect(now.keys, n).toEqual(old.keys);
    }
    for (const [shot, film] of films) {
      const { plan: _was, ...old } = film;
      const { plan: _now, ...now } = doc.getShotFilm(shot);
      expect(now).toEqual(old);
    }
    expect(doc.getShotFilm(shotNamed(BY_HAND).id).look?.exposure).toBe(0.4);
  });

  it('is where people are and how they stand, also when a shot is put before the first one', () => {
    const names = getShots(doc).map((s) => s.name);
    const was = new Map(names.map((n) => [n, peopleAt(n)]));
    const staging = doc.getFilm().scenes['1'].staging!;
    rewrite([OPENS, OPENS_NOW]);
    const s = conform();
    expect(s.made.length).toBeGreaterThan(0);
    const [first] = getShots(doc);
    expect(first.name).toBe(s.made[0].name);
    for (const n of names) {
      const now = peopleAt(n);
      for (const who of ['Mila', 'Otto']) {
        closeTo(now[who].feet, was.get(n)![who].feet);
        closeTo(now[who].head, was.get(n)![who].head);
      }
    }
    // the scene opens as it did: they are there from the first frame
    const begin = peopleAt(first.name);
    closeTo(begin.Mila.feet, was.get(names[0])!.Mila.feet);
    expect(doc.getFilm().scenes['1'].staging!.places).toEqual(
      staging.places.map((p) => expect.objectContaining({ who: p.who, at: p.at, yaw: p.yaw })),
    );
    // they are told to act anew, and what they did is still there
    expect(outdatedActing(doc)).toEqual(['1']);
  });

  it('is the place of everybody but of who is new', () => {
    e.ok('desk.actor_add', { kind: 'man', name: 'Ben' });
    rewrite([
      "Come. I'll show you something.\n",
      "Come. I'll show you something.\n\nBEN walks up to them.\n\nBEN\nIs there room for one more?\n",
    ]);
    e.ok('film.role', { name: 'BEN', actor: 'Ben' });
    const names = getShots(doc).map((s) => s.name);
    const was = new Map(names.map((n) => [n, peopleAt(n)]));
    const s = conform();
    expect(s.made.some((x) => x.who.includes('BEN') && x.camera)).toBe(true);
    for (const n of names) {
      const now = peopleAt(n);
      for (const who of ['Mila', 'Otto']) closeTo(now[who].feet, was.get(n)![who].feet);
    }
    const { places } = doc.getFilm().scenes['1'].staging!;
    expect(places.map((p) => p.who).sort()).toEqual(['BEN', 'MILA', 'OTTO']);
    // he stands with them, in nobody's place
    const at = (who: string) => places.find((p) => p.who === who)!.at;
    for (const who of ['MILA', 'OTTO']) {
      const far = Math.hypot(at('BEN')[0] - at(who)[0], at('BEN')[1] - at(who)[1]);
      expect(far).toBeGreaterThan(0.5);
      expect(far).toBeLessThan(12);
    }
  });

  it('leaves no voice, subtitle or mouth of words that are gone', () => {
    const spoken = () =>
      doc
        .listStrips()
        .filter((x) => x.bus === 'DIALOGUE')
        .map((x) => doc.getSound(x.sound!)?.speech?.text);
    const written = () =>
      doc
        .listStrips()
        .filter((x) => x.type === 'SUBTITLE')
        .map((x) => x.text);
    const [voices, lines] = [spoken(), written()];
    expect(voices).toContain(ASKS);
    const mouths = () =>
      ['Mila', 'Otto'].map((n) => faceEvents(doc.getObject(id(n))).filter((x) => x.type === 'speech').length);
    const moves = mouths();
    rewrite([ASKS, ASKS_NOW], [SNOW, SNOW_NOW], [ONLY, '']);
    const s = conform();
    expect(spoken().sort()).toEqual(voices.filter((t) => t !== ASKS && !/get to my dad/.test(t!)).sort());
    expect(written().some((t) => /dad\?|get to my dad/.test(t!))).toBe(false);
    expect(written().length).toBeLessThan(lines.length);
    expect(mouths()).toEqual(moves.map((n) => n - 1));
    // and says what brings the new ones
    expect(s.next.map((c) => c.operator)).toEqual(['sound.speak_script', 'film.perform', 'film.subtitles']);
  });

  it('may get longer than told when somebody has to walk, and says so', () => {
    rewrite(['Mila points at the horizon.', 'Mila walks to Otto.\n\nMila points at the horizon.']);
    const [told] = e.ok('film.conform', { scene: '1' }).scenes as ConformedScene[];
    expect(told.may_take_longer).toEqual(['Mila walks to Otto.']);
    expect(e.reports.join()).toMatch(/longer than this tells.*Mila walks to Otto/);
    const done = conform();
    expect(done.longer).toBeGreaterThanOrEqual(told.longer);
    expect(done).not.toHaveProperty('may_take_longer');
  });

  it('finishes the scene when it is to', () => {
    rewrite([ASKS, ASKS_NOW], [SNOW, SNOW_NOW]);
    const r = e.ok('film.conform', { scene: '1', apply: true, finish: true });
    expect(r.ran.map((x: { operator: string }) => x.operator)).toEqual([
      'sound.speak_script',
      'film.perform',
      'film.subtitles',
    ]);
    expect(r.scenes[0].next).toEqual([]);
    expect(outdatedActing(doc)).toEqual([]);
    const film = filmTimeline(doc);
    const places = scriptLinePlaces(doc, film).filter((p) => p.scene === '1');
    const voices = doc.listStrips().filter((x) => x.bus === 'DIALOGUE');
    for (const p of places) {
      const shot = film.shots.find((x) => x.shot.id === p.parts[0].shot)!;
      const voice = voices.find((v) => doc.getSound(v.sound!)?.speech?.text === p.text);
      expect(voice, p.text).toBeDefined();
      expect(voice!.shot).toBe(shot.shot.id);
    }
    expect(places).toHaveLength(6);
  });

  it('is done as far as it can be while a shot is approved, and says what is not', () => {
    e.ok('film.approve', { shots: ['1-130'] });
    rewrite([ASKS, ASKS_NOW], [SNOW, SNOW_NOW]);
    const before = JSON.stringify(doc.toSnapshot());
    const plan = e.ok('film.conform', { scene: '1' });
    expect(plan.scenes[0].approved).toEqual(['1-130']);
    expect(e.reports.join()).toMatch(/1-130 is approved/);
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
    e.reports.length = 0;
    const r = e.ok('film.conform', { scene: '1', apply: true, finish: true });
    const ran = new Map(
      r.ran.map((x: { operator: string; failed?: string }) => [x.operator, x.failed ?? 'done']),
    );
    expect(ran.get('sound.speak_script')).toBe('done');
    expect(ran.get('film.perform')).toMatch(/1-130 is approved/);
    expect(ran.get('film.subtitles')).toBe('done');
    expect(r.scenes[0].next.map((c: { operator: string }) => c.operator)).toEqual(['film.perform']);
  });

  it.each([0, 20])('is every picture from before somebody made at %s m comes down the pier', (x) => {
    e.ok('desk.actor_add', { kind: 'woman', name: 'Carla', location: [x, 0, 0] });
    e.ok('film.role', { name: 'CARLA', actor: 'Carla' });
    rewrite([
      `OTTO\n${ASKS}`,
      `CARLA (50) comes down the pier with a rope.\n\nCARLA\nIs that my paper?\n\nOTTO\n${ASKS}`,
    ]);
    const before = ['1-010', '1-020', '1-030', '1-060', '1-090'];
    const pictures = () =>
      before.map((n) => {
        const { subjects, camera } = shotNamed(n);
        return [n, subjects, camera && cameraOf(n).location];
      });
    const were = pictures();
    const r = e.ok('film.conform', { scene: '1', apply: true, finish: true });
    const [made] = r.scenes[0].made.map((m: { name: string }) => m.name);
    const desk = new DeskScene(doc);
    for (const n of before) expect(desk.hidden(id('Carla'), shotNamed(n).frame_start), n).toBe(true);
    expect(desk.hidden(id('Carla'), shotNamed(made).frame_end)).toBe(false);
    expect(pictures()).toEqual(were);
    // she is in the wide picture after it, and the answer says so
    expect(shotNamed('1-140').subjects).toContain(id('Carla'));
    expect(r.cameras_anew).toContain('1-140');
    for (const n of [...before, BY_HAND, made]) expect(r.cameras_anew).not.toContain(n);
    expect(e.reports.join()).toMatch(/placed anew.*1-140/);
  });

  it('is what people do in scenes nobody rewrote, when somebody new is away there', () => {
    e.ok('film.shots_from_script', { scene: '2', cameras: 'NONE' });
    e.ok('film.stage', { scene: '2', keep: false });
    e.ok('film.perform', { scene: '2', replace: true });
    e.ok('desk.actor_add', { kind: 'man', name: 'Ben' });
    const start = (n: string) =>
      Math.min(
        ...getShots(doc)
          .filter((s) => doc.getShotFilm(s.id).scene === n)
          .map((s) => s.frame_start),
      );
    /** The keys of Mila and Otto from the cut to scene 2 on, by the frames of the scene; eyes blink over the cut. */
    const keys = () => {
      const from = start('2');
      const people = [id('Mila'), id('Otto')];
      return doc
        .listFCurves()
        .filter((c) => people.includes(c.target_id) && !c.path.includes('eye.'))
        .map((c) => [
          `${c.target_id} ${c.path} ${c.index}`,
          c.keyframes
            .filter((k) => k.frame >= from - 6)
            .map((k) => [Math.round((k.frame - from) * 100) / 100, k.value]),
        ])
        .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
    };
    const were = keys();
    rewrite([
      "Come. I'll show you something.\n",
      "Come. I'll show you something.\n\nBEN (40) comes in.\n\nBEN\nIs there room for one more?\n",
    ]);
    e.ok('film.role', { name: 'BEN', actor: 'Ben' });
    conform();
    expect(doc.getFilm().scenes['2'].staging!.away).toContain(id('Ben'));
    expect(keys()).toEqual(were);
    e.reports.length = 0;
    const r = e.ok('film.perform', { scene: '2' });
    expect(r.scenes[0].left_as_they_are).toEqual([]);
  });
});
