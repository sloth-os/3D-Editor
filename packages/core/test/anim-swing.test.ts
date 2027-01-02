import { beforeAll, describe, expect, it } from 'vitest';
import {
  filmChecks,
  followStrips,
  freshSwings,
  FrameState,
  getShots,
  renewSwings,
  runThrough,
  SceneDoc,
  staleSwings,
  transformPoint3,
  withoutSwing,
  type Vec3,
} from '../src';
import { filmEditor, undoManager } from './film-script-fixture';
import { dressed, NIGHT, WINTER } from './outfit-fixture';
import { yardFilm, type Yard } from './film-yard-fixture';

/* What hangs on people swings after them: film.perform writes it, and it knows when it is out of date. */

const TEXT =
  'EXT. YARD - DAY\n\nANNA stands in the yard.\n\nAnna runs to the gate and stops.\n\n' +
  'INT. HUT - NIGHT\n\nBEN stands in the hut. Anna stands by the table.\n';

function film(text = TEXT, numbers: readonly string[] = ['1', '2']): Yard {
  const y = yardFilm(text, numbers);
  y.ok('character.create', { preset: 'mira', name: 'Anna', location: [0, 0, 0] });
  y.actor('Ben');
  y.mark('Gate', [6, 3.8, 0]);
  y.ok('film.shots_from_script', {});
  return y;
}
const end = (doc: SceneDoc, id: string, bone: string, frame: number, without = false): Vec3 => {
  const o = doc.getObject(id)!;
  const tracks = o.nla_tracks!.filter((t) => t.name !== 'Follow-through');
  const fs = new FrameState(
    doc,
    frame,
    null,
    without ? { preview: { tracks: new Map([[id, tracks]]) } } : {},
  );
  return transformPoint3(fs.boneMatrix(id, bone)!.matrix, [0, 0.1, 0]);
};
const apart = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const stale = (doc: SceneDoc) => runThrough(staleSwings(doc));
const twin = (doc: SceneDoc): SceneDoc => SceneDoc.fromUpdate(doc.encodeState());

describe('film.perform and what swings', () => {
  let y: Yard;
  let anna: string;
  let result: { scenes: { scene: string; swings?: { who: string; chains: number; tip_cm: number }[] }[] };
  beforeAll(() => {
    y = film();
    result = y.ok('film.perform', {}) as unknown as typeof result;
    anna = y.id('Anna');
  });

  it('lets hair and scarf swing in every scene, for those who have some', () => {
    const { doc } = y;
    expect(result.scenes.map((s) => s.swings?.map((x) => x.who))).toEqual([['Anna'], ['Anna']]);
    const strips = followStrips(doc);
    expect(strips.map((s) => [s.object.id, s.source.scene])).toEqual([
      [anna, '1'],
      [anna, '2'],
    ]);
    // from the first frame of the scene to the end of its last one
    expect(strips[0].strip.frame_end).toBe(strips[1].strip.frame_start);
    for (const s of strips) {
      const own = getShots(doc).filter((x) => doc.getShotFilm(x.id).scene === s.source.scene);
      expect(s.strip.frame_start).toBeLessThanOrEqual(Math.min(...own.map((x) => x.frame_start)));
      expect(s.strip.frame_end).toBeGreaterThan(Math.max(...own.map((x) => x.frame_end)));
    }
    expect(stale(doc)).toEqual([]);
    expect(withoutSwing(doc)).toEqual([]);
  });

  it('is out of date once the movement is another one, and the film check says so with the call that mends it', () => {
    const copy = twin(y.doc);
    const [s] = followStrips(copy);
    // the same value again is no other movement
    copy.updateObject(anna, { scale: [...copy.getObject(anna)!.scale] });
    expect(stale(copy)).toEqual([]);
    const o = copy.getObject(anna)!;
    const acted = copy.listFCurves(anna).find((c) => c.path === 'location' && c.index === 0)!;
    copy.setFCurve({
      ...acted,
      keyframes: acted.keyframes.map((k) => (k.frame < s.strip.frame_end ? { ...k, value: k.value + 1 } : k)),
    });
    const old = stale(copy);
    expect(old.map((x) => [x.source.scene, x.why])).toEqual([['1', 'MOVED']]);
    const found = filmChecks(copy).filter((f) => f.code === 'swing_outdated');
    expect(found[0]).toMatchObject({
      severity: 'warning',
      call: { operator: 'anim.follow_through', params: { object: o.name, outdated: true } },
    });
    // made anew in place: the same clip on the same strip
    runThrough(renewSwings(copy, old, { inPlace: true }));
    expect(stale(copy)).toEqual([]);
    expect(copy.getObject(anna)!.nla_tracks).toEqual(o.nla_tracks);
    expect(followStrips(copy)[0].action.channels).not.toEqual(s.action.channels);
  });

  it('is not out of date when a title comes long after the last scene, nor when frames nobody sees are left', () => {
    const copy = filmEditor(twin(y.doc));
    const last = Math.max(...getShots(copy.doc).map((s) => s.frame_end));
    copy.ok('desk.shot_add', {
      ...{ name: 'Title', frame_start: last + 200, frame_end: last + 260 },
      from_view: { position: [0, -9, 2], target: [0, 0, 1], lens_mm: 35 },
    });
    expect(stale(copy.doc)).toEqual([]);
    // a longer last shot shows more than it swings for
    const shot = getShots(copy.doc).find((s) => s.frame_end === last)!;
    copy.ok('desk.shot_update', { shot: shot.name, frame_end: last + 40 });
    expect(stale(copy.doc).map((s) => [s.source.scene, s.why])).toEqual([['2', 'TIMED']]);
  });

  it('comes out the same twice, and in the copy an export makes', async () => {
    const copy = twin(y.doc);
    const was = followStrips(copy).map((s) => s.action.channels);
    y.doc.transact(() => undefined);
    expect(await freshSwings(copy, async () => undefined)).toEqual([]);
    runThrough(
      renewSwings(
        copy,
        followStrips(copy).map((s) => ({ ...s, why: 'MOVED' as const, frame: 1 })),
      ),
    );
    followStrips(copy).forEach((s, i) => expect(s.action.channels).toEqual(was[i]));
  });
});

describe('who decides what swings', () => {
  it('switches off, and is taken back as one step with the acting', () => {
    const y = film();
    y.ok('film.perform', { swing: false });
    expect(followStrips(y.doc)).toEqual([]);
    expect(withoutSwing(y.doc)).toEqual([
      { scene: '1', who: [y.id('Anna')] },
      { scene: '2', who: [y.id('Anna')] },
    ]);
    const undo = undoManager(y.doc);
    const r = y.ok('anim.follow_through', { scenes: ['1', '2'] }) as unknown as {
      swings: { object: string; scene: string; tips: { chain: string; away_cm: number }[] }[];
    };
    expect(r.swings.map((s) => [s.object, s.scene])).toEqual([
      ['Anna', '1'],
      ['Anna', '2'],
    ]);
    expect(Math.max(...r.swings[0].tips.map((t) => t.away_cm))).toBeGreaterThan(5);
    expect(followStrips(y.doc)).toHaveLength(2);
    undo.undo();
    expect(followStrips(y.doc)).toEqual([]);
  });

  it('keeps what somebody made by hand, and a track that is switched off', () => {
    const y = film();
    y.ok('film.perform', { swing: false });
    const anna = y.id('Anna');
    y.ok('anim.follow_through', { object: 'Anna', from: 10, to: 30, stiffness: 1 });
    y.ok('film.perform', { replace: true });
    const own = followStrips(y.doc).filter((s) => s.source.scene === undefined);
    expect(own.map((s) => [s.strip.frame_start, s.strip.frame_end])).toEqual([[10, 31]]);
    const o = y.doc.getObject(anna)!;
    y.doc.updateObject(anna, {
      nla_tracks: o.nla_tracks!.map((t) => (t.name === 'Follow-through' ? { ...t, mute: true } : t)),
    });
    expect(withoutSwing(y.doc)).toEqual([]);
  });

  it('refuses what does not go together', () => {
    const y = film();
    expect(y.no('anim.follow_through', {})).toMatch(/`object`, or `scenes`/);
    expect(y.no('anim.follow_through', { scenes: '1', from: 3 })).toMatch(/leave out from and to/);
    expect(y.no('anim.follow_through', { scenes: '9' })).toMatch(/no scene 9/);
  });
});

describe('somebody who runs and stops', () => {
  it('has the scarf trail behind a runner and swing past when she stops', () => {
    const { doc, ok } = filmEditor();
    ok('character.create', { preset: 'mira', name: 'Anna' });
    ok('desk.actor_move', {
      actor: 'Anna',
      gait: 'run',
      points: [
        [0, 0, 0],
        [0, -6, 0],
      ],
      frame_start: 1,
    });
    ok('anim.follow_through', { object: 'Anna', from: 1, to: 90 });
    const anna = doc.listObjects().find((o) => o.name === 'Anna')!.id;
    const frames = Array.from({ length: 90 }, (_x, i) => 1 + i);
    const at = frames.map((f) => end(doc, anna, 'chest', f));
    const speed = at.map((p, i) => (i ? apart(p, at[i - 1]) * (doc.getScene().fps || 24) : 0));
    const fast = speed.indexOf(Math.max(...speed));
    const stop = speed.findIndex((v, i) => i > fast && v < 0.15);
    expect(speed[fast]).toBeGreaterThan(1);
    expect(stop).toBeGreaterThan(fast);
    const way = [at[fast][0] - at[fast - 1][0], at[fast][1] - at[fast - 1][1]];
    const l = Math.hypot(way[0], way[1]);
    /** How far ahead of where the pose has it the end of the scarf is, along her way (m). */
    const ahead = (i: number): number => {
      const [a, b] = [
        end(doc, anna, 'scarf_back.4', frames[i]),
        end(doc, anna, 'scarf_back.4', frames[i], true),
      ];
      return ((a[0] - b[0]) * way[0] + (a[1] - b[1]) * way[1]) / l;
    };
    expect(ahead(fast)).toBeLessThan(-0.05);
    const after = Array.from({ length: 14 }, (_x, i) => ahead(Math.min(frames.length - 1, stop + i)));
    expect(Math.max(...after)).toBeGreaterThan(0.02);
  });
});

describe('two who look at each other', () => {
  it('are noted alike whether one of them is asked alone or after the other', () => {
    const y = yardFilm(
      'INT. HUT - NIGHT\n\nANNA and BEN stand in the hut.\n\nANNA\nAre you still there?\n\n' +
        'BEN\nI am right here. I am not going anywhere.\n',
      ['1'],
    );
    y.ok('character.create', { preset: 'mira', name: 'Anna', location: [0, 0, 0], detail: 0 });
    y.ok('character.create', { preset: 'grandpa', name: 'Ben', location: [1.3, 0, 0], detail: 0 });
    y.ok('film.shots_from_script', {});
    y.ok('film.perform', {});
    const noted = (name: string) => followStrips(y.doc).find((s) => s.object.name === name)!.source.at;
    const both = [noted('Anna'), noted('Ben')];
    for (const object of ['Anna', 'Ben']) y.ok('anim.follow_through', { scenes: ['1'], object });
    expect([noted('Anna'), noted('Ben')]).toEqual(both);
    expect(stale(y.doc)).toEqual([]);
  });
});

describe('the ground and the seat', () => {
  it('leaves a cape lying on the ground under somebody who kneels', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nANNA stands.\n', ['1']);
    y.ok('character.create', { preset: 'knight', name: 'Anna', location: [0, 0, 0] });
    y.ok('action.apply', { actor: 'Anna', clip: 'kneel', frame: 1 });
    const id = y.id('Anna');
    const lowest = (): number => {
      const arm = y.doc.getArmature(y.doc.getObject(id)!.data!)!;
      const last = arm.bones
        .filter((b) => b.name.startsWith('cape_'))
        .filter((b) => !arm.bones.some((x) => x.parent === b.name));
      const fs = new FrameState(y.doc, 80);
      return Math.min(
        ...last.map((b) => {
          const long = Math.hypot(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]);
          return transformPoint3(fs.boneMatrix(id, b.name)!.matrix, [0, long, 0])[2];
        }),
      );
    };
    expect(lowest()).toBeLessThan(-0.01);
    y.ok('anim.follow_through', { object: 'Anna', from: 1, to: 90 });
    expect(lowest()).toBeGreaterThan(-0.01);
  });
});

describe('a coat that one outfit has', () => {
  it('swings on as it was made while only what is worn elsewhere changes', () => {
    const { doc, run } = dressed({ storm: WINTER, night: NIGHT });
    run('film.costume', { scene: '2', who: 'Mila', wears: 'storm' });
    run('desk.actor_move', { actor: 'Mila', points: [[1.5, 0, 0]], frame_start: 21, frame_end: 40 });
    run('anim.follow_through', { object: 'Mila', from: 21, to: 50 });
    const bones = (): string[] => [...new Set(followStrips(doc)[0].action.channels.map((c) => c.path))];
    expect(bones().some((p) => /coat_front\.1_storm\.L/.test(p))).toBe(true);
    expect(stale(doc)).toEqual([]);
    for (const [operator, params] of [
      ['character.outfit', { name: 'night', words: 'a nightgown' }],
      ['film.costume', { scene: '1', who: 'Mila', wears: 'winter clothes' }],
      ['character.outfit', { name: 'winter clothes', remove: true }],
      ['character.update', { clothes: [{ item: 'tshirt' }, { item: 'skirt' }] }],
      ['character.outfit', { name: 'storm', rename: 'rain' }],
    ] as const) {
      run(operator, operator === 'film.costume' ? params : { character: 'Mila', ...params });
      expect([operator, params, stale(doc).map((s) => s.why)]).toEqual([operator, params, []]);
    }
    expect(bones().some((p) => /coat_front\.1_rain\.L/.test(p))).toBe(true);
    // but not in a coat of another cut, nor on somebody of another size
    run('character.outfit', { character: 'Mila', name: 'rain', words: 'a yellow raincoat and boots' });
    expect(stale(doc).map((s) => s.why)).toEqual(['RIG']);
  });
});
