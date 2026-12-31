import { beforeAll, describe, expect, it } from 'vitest';
import { FrameState, type SceneDoc, type Vec3 } from '../src';
import { filmEditor, type FilmEditor } from './film-script-fixture';
import { apart, yardFilm } from './film-yard-fixture';

/* What the hands of two do together, and doors: acted from the script in a set with a door that hangs on its hinge. */

interface Told {
  who: string;
  frames: [number, number];
  does: string;
}
interface Performed {
  acts: Told[];
  not_acted: { by: string; why: string }[];
  frame_start: number;
  frame_end: number;
}
const at = (doc: SceneDoc, id: string, frame: number, bone?: string): Vec3 => {
  const s = new FrameState(doc, frame);
  const m = bone ? s.boneMatrix(id, bone)!.matrix : s.world(id)!;
  return [m[12], m[13], m[14]];
};
const near = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const idOf = (e: FilmEditor, name: string): string => e.doc.listObjects().find((o) => o.name === name)!.id;

describe('two with each other', () => {
  const played = (action: string) => {
    const y = yardFilm(`EXT. YARD - DAY\n\nANNA and BEN stand in the yard.\n\n${action}\n`);
    y.mark('Middle', [0, 0, 0]);
    for (const n of ['Anna', 'Ben']) y.actor(n);
    y.ok('film.shots_from_script', { scene: '1' });
    return { y, r: (y.ok('film.perform', {}) as { scenes: Performed[] }).scenes[0] };
  };

  it('shakes hands: the right hands meet between them', () => {
    const { y, r } = played('Anna and Ben shake hands.');
    expect(r.not_acted).toEqual([]);
    const shakes = r.acts.filter((a) => a.does.startsWith('handshake'));
    expect(shakes).toHaveLength(1);
    // they meet when the acting says so, not once the feet have closed
    const [begins] = shakes[0].frames;
    const gap = (f: number) =>
      near(at(y.doc, y.id('Anna'), f, 'hand.R'), at(y.doc, y.id('Ben'), f, 'hand.R'));
    expect(gap(begins + 18)).toBeLessThan(0.25);
    const gaps = [];
    for (let f = shakes[0].frames[0]; f <= shakes[0].frames[1]; f += 3)
      gaps.push(near(at(y.doc, y.id('Anna'), f, 'hand.R'), at(y.doc, y.id('Ben'), f, 'hand.R')));
    expect(Math.min(...gaps)).toBeLessThan(0.22);
  });

  it('hugs: whoever begins it walks there, and both let go again', () => {
    const { y, r } = played('Anna hugs Ben.\n\nBEN\nIt is good to see you again after such a long time.');
    const [hug] = r.acts.filter((a) => a.does.startsWith('hug'));
    expect(hug.who).toBe('ANNA');
    const close = [];
    for (let f = hug.frames[0]; f <= hug.frames[1]; f += 4)
      close.push(apart(at(y.doc, y.id('Anna'), f), at(y.doc, y.id('Ben'), f)));
    expect(Math.min(...close)).toBeLessThan(0.6);
    // nobody hugs on while the other talks
    const last = r.frame_end;
    const arm = near(at(y.doc, y.id('Anna'), last, 'hand.R'), at(y.doc, y.id('Ben'), last, 'chest'));
    expect(arm).toBeGreaterThan(0.3);
    // … and stands as near to him as one talks
    expect(apart(at(y.doc, y.id('Anna'), last), at(y.doc, y.id('Ben'), last))).toBeGreaterThan(0.6);
  });

  it('does nothing to somebody who sits but reach for them', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nBEN sits on the bench. ANNA stands by.\n\nAnna hugs Ben.\n');
    y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
    y.mark('Middle', [0, 0, 0]);
    for (const n of ['Anna', 'Ben']) y.actor(n);
    y.ok('film.shots_from_script', { scene: '1' });
    const [r] = (y.ok('film.perform', {}) as { scenes: Performed[] }).scenes;
    expect(r.acts.some((a) => a.does.startsWith('hug with'))).toBe(false);
    expect(r.acts.some((a) => a.who === 'BEN' && a.does.startsWith('stands up'))).toBe(false);
  });
});

describe('the door of a room', () => {
  let e: FilmEditor;
  let r: Performed;
  let doc: SceneDoc;
  let door: string;
  const angle = (f: number) =>
    new FrameState(doc, f).get<{ rotation_euler: Vec3 }>('object', door)!.rotation_euler[2];

  beforeAll(() => {
    e = filmEditor();
    doc = e.doc;
    e.ok('film.script_set', {
      text:
        'INT. KITCHEN - DAY\n\nANNA stands at the stove.\n\nBEN opens the door and comes in.\n\n' +
        'ANNA\nYou are late again, Ben.\n\nBen closes the door.\n',
    });
    e.ok('desk.actor_add', { kind: 'woman', name: 'Anna' });
    e.ok('desk.actor_add', { kind: 'man', name: 'Ben' });
    e.ok('set.create', { kind: 'INTERIOR', variant: 'KITCHEN', name: 'Kitchen', scene: '1' });
    e.ok('film.shots_from_script', { scene: '1' });
    [r] = (e.ok('film.perform', {}) as { scenes: Performed[] }).scenes;
    door = idOf(e, 'Door');
  }, 120_000);

  it('is opened and closed by hand', () => {
    expect(r.not_acted).toEqual([]);
    const [opens, closes] = ['opens Door', 'closes Door'].map((d) => r.acts.find((a) => a.does === d)!);
    expect(opens.who).toBe('BEN');
    const shut = angle(r.frame_start);
    expect(Math.abs(angle(closes.frames[0]) - shut)).toBeGreaterThan(1);
    expect(angle(r.frame_end)).toBeCloseTo(shut, 2);
  });

  it('is what one comes in by: from the hallway, through it, into the room', () => {
    const ben = idOf(e, 'Ben');
    const middle = at(doc, door, 1);
    const [opens] = r.acts.filter((a) => a.does === 'opens Door');
    const [out, inside] = [at(doc, ben, opens.frames[0]), at(doc, ben, r.frame_end)];
    const anna = at(doc, idOf(e, 'Anna'), 1);
    expect(apart(inside, anna)).toBeLessThan(apart(out, anna));
    // the wall lies between the two places
    const x = Math.sign(out[0] - middle[0]);
    expect(Math.sign(inside[0] - middle[0])).toBe(-x);
  });

  it('comes out the same when it is acted again', () => {
    const before = angle(r.frame_end - 60);
    e.ok('film.perform', { replace: true });
    expect(angle(r.frame_end - 60)).toBeCloseTo(before, 6);
  });
});

describe('a door that does not turn', () => {
  it('is said, with what to hang there instead', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nANNA stands in the yard.\n\nAnna opens the door.\n');
    y.box('Door', [3, 3, 1], [1, 0.1, 2]);
    y.mark('Middle', [0, 0, 0]);
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    const [r] = (y.ok('film.perform', {}) as { scenes: Performed[] }).scenes;
    expect(r.not_acted[0].why).toMatch(/door_leaf/);
  });
});
