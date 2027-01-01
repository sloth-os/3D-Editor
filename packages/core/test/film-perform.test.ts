import { beforeAll, describe, expect, it } from 'vitest';
import {
  createFCurve,
  evaluateFCurve,
  fcurveKey,
  filmBreakdown,
  filmTimeline,
  FrameState,
  getShots,
  outdatedActing,
  outdatedStagings,
  scenesWithoutActing,
  sceneTimes,
  type FCurve,
  type SceneDoc,
  type Vec3,
} from '../src';
import { DeskScene } from '../src/desk/layout';
import { undoManager } from './film-script-fixture';
import { apart, yardFilm, type Yard } from './film-yard-fixture';

/* film.perform: what is planned (film-perform-plan.test.ts) becomes keys, which belong to their scene and to nobody else. */

interface PerformResult {
  acts: number;
  scenes: {
    scene: string;
    acts: { who: string; frames: [number, number]; does: string; by?: string }[];
    not_acted: { frame: number; by: string; why: string }[];
    late: { by: string; seconds: number; shot: string }[];
    left_as_they_are: { who: string; why: string }[];
    cameras_placed?: string[];
    cameras_kept?: string[];
  }[];
}

function yard(text: string, numbers: readonly string[] = ['1']): Yard {
  const y = yardFilm(text, numbers);
  y.box('Gate', [6, 5, 1], [2, 0.2, 2]);
  y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
  y.box('Ball', [1.5, -1, 0.12], [0.24, 0.24, 0.24]);
  y.mark('Gate', [6, 3.8, 0]);
  y.mark('Middle', [0, 0, 0]);
  return y;
}
const perform = (y: Yard, o: object = {}): PerformResult =>
  y.ok('film.perform', o) as unknown as PerformResult;
const spot = (doc: SceneDoc, id: string, frame: number, bone?: string): Vec3 => {
  const s = new FrameState(doc, frame);
  const m = bone ? s.boneMatrix(id, bone)!.matrix : s.world(id)!;
  return [m[12], m[13], m[14]];
};
/** What every curve of some objects is worth at some frames. */
function values(doc: SceneDoc, ids: readonly string[], frames: readonly number[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const id of ids)
    for (const c of doc.listFCurves(id))
      out[fcurveKey(c)] = frames.map((f) => Math.round((evaluateFCurve(c, f, c.keyframes) ?? 0) * 1e4) / 1e4);
  return out;
}
const span = (doc: SceneDoc, number: string): [number, number] => {
  const own = getShots(doc).filter((s) => doc.getShotFilm(s.id).scene === number);
  return [Math.min(...own.map((s) => s.frame_start)), Math.max(...own.map((s) => s.frame_end))];
};
const every = (from: number, to: number, step: number): number[] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_x, i) => from + i * step);

describe('a ball thrown and caught', () => {
  let y: Yard;
  let ball: string;
  let frames: [number, number];
  beforeAll(() => {
    y = yard(
      'EXT. YARD - DAY\n\nANNA and BEN stand in the yard. A BALL lies on the ground.\n\n' +
        'Anna picks up the ball and throws it to Ben.\n\nBen catches the ball.\n\nBen puts the ball down on the bench.\n',
    );
    y.actor('Anna');
    y.actor('Ben');
    y.ok('film.shots_from_script', { scene: '1' });
    const r = perform(y);
    expect(r.scenes[0].not_acted).toEqual([]);
    expect(r.scenes[0].late).toEqual([]);
    ball = y.id('Ball');
    frames = span(y.doc, '1');
  });

  it('takes the ball on one way: from the ground to a hand, through the air, to the other hand, onto the bench', () => {
    const { doc } = y;
    const at = every(frames[0], frames[1], 1).map((f) => spot(doc, ball, f));
    expect(at[0].map((v) => Math.round(v * 100) / 100)).toEqual([1.5, -1, 0.12]);
    const last = at[at.length - 1];
    expect(Math.abs(last[0])).toBeLessThan(1);
    expect(Math.abs(last[1] - 3)).toBeLessThan(0.25);
    expect(last[2]).toBeCloseTo(0.57, 1);
    // never into the ground, and never faster than a throw, but where a cut leaves out a way it is carried on
    for (const p of at) expect(p[2]).toBeGreaterThan(0.09);
    const cuts = new Set(getShots(doc).map((x) => x.frame_start));
    at.slice(1).forEach((p, i) => {
      const step = Math.hypot(p[0] - at[i][0], p[1] - at[i][1], p[2] - at[i][2]);
      const frame = frames[0] + i + 1;
      if (!cuts.has(frame)) expect(step, `frame ${frame}`).toBeLessThan(0.75);
    });
    // in the air it goes up and down again
    expect(Math.max(...at.map((p) => p[2]))).toBeGreaterThan(1.2);
  });

  it('has it in the hands it is said to be in', () => {
    const { doc } = y;
    const all = perform(y, { apply: false }).scenes[0].acts;
    for (const who of ['ANNA', 'BEN']) {
      const [from, to] = all.find((a) => a.who === who && a.does.startsWith('takes Ball'))!.frames;
      const hand = (f: number) => spot(doc, y.id(who === 'ANNA' ? 'Anna' : 'Ben'), f, 'hand.R');
      for (const f of every(from + 1, to - 1, 6)) {
        const [a, b] = [spot(doc, ball, f), hand(f)];
        expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), `${who} at ${f}`).toBeLessThan(0.4);
      }
    }
  });

  it('keeps the way of the ball when one of them is animated on', () => {
    const { doc } = y;
    const at = every(frames[0], frames[1], 3);
    const before = at.map((f) => spot(doc, ball, f));
    // a look more has the holds keyed anew
    y.ok('desk.actor_look_at', { actor: 'Anna', target: 'Gate', frame: frames[1] - 2 });
    at.forEach((f, i) => {
      const p = spot(doc, ball, f);
      expect(
        Math.hypot(p[0] - before[i][0], p[1] - before[i][1], p[2] - before[i][2]),
        `frame ${f}`,
      ).toBeLessThan(0.02);
    });
  });
});

describe('scenes of one film', () => {
  const TEXT =
    'EXT. YARD - DAY\n\nANNA stands by the gate.\n\nAnna walks to the bench and sits down.\n\n' +
    'EXT. YARD - LATER\n\nANNA stands by the bench.\n\nAnna walks to the gate.\n\n' +
    'EXT. YARD - EVENING\n\nANNA stands by the gate.\n\nAnna waves.\n';
  let y: Yard;
  let anna: string;
  beforeAll(() => {
    y = yard(TEXT, ['1', '2', '3']);
    anna = y.actor('Anna');
    y.ok('film.shots_from_script', {});
  });

  it('acts one of them, and leaves the others as they were', () => {
    const { doc } = y;
    const [a, b] = span(doc, '1');
    const [c, d] = span(doc, '3');
    const others = [...every(a, b, 5), ...every(c, d, 5)];
    const before = values(doc, [anna], others);
    const manager = undoManager(doc);
    const r = perform(y, { scene: '2' });
    expect(r.scenes.map((s) => s.scene)).toEqual(['2']);
    const after = values(doc, [anna], others);
    for (const [k, v] of Object.entries(before)) expect(after[k] ?? v.map(() => v[0]), k).toEqual(v);
    // what is new holds still there
    for (const [k, v] of Object.entries(after))
      if (!before[k]) expect(new Set(v).size, k).toBeLessThanOrEqual(2);
    expect(scenesWithoutActing(doc, filmBreakdown(doc).scenes)).toEqual(['1', '3']);
    // one step back
    manager.undo();
    expect(values(doc, [anna], others)).toEqual(before);
    expect(scenesWithoutActing(doc, filmBreakdown(doc).scenes)).toEqual(['1', '2', '3']);
    manager.redo();
  });

  it('acts all of them; doing it again changes nothing', () => {
    const { doc } = y;
    const r = perform(y);
    expect(r.scenes.map((s) => s.scene)).toEqual(['1', '2', '3']);
    expect(r.scenes.flatMap((s) => s.left_as_they_are)).toEqual([]);
    const all = every(1, span(doc, '3')[1], 4);
    const first = values(doc, [anna], all);
    const again = perform(y);
    expect(again.scenes.flatMap((s) => s.left_as_they_are)).toEqual([]);
    const second = values(doc, [anna], all);
    expect(Object.keys(second).sort()).toEqual(Object.keys(first).sort());
    for (const [k, v] of Object.entries(first))
      second[k].forEach((x, i) => expect(Math.abs(x - v[i]), `${k} at ${all[i]}`).toBeLessThan(2e-3));
    expect(outdatedActing(doc)).toEqual([]);
  });

  it('begins each scene where its places say, whatever the one before ended with', () => {
    const { doc } = y;
    for (const n of ['1', '2', '3']) {
      const [place] = doc.getFilm().scenes[n].staging!.places;
      expect(apart(spot(doc, anna, span(doc, n)[0]), place.at), n).toBeLessThan(0.15);
    }
    // she sat at the end of the first, and stands in the second
    const hips = (f: number) => spot(doc, anna, f, 'hips')[2];
    expect(hips(span(doc, '1')[1])).toBeLessThan(0.75);
    expect(hips(span(doc, '2')[0])).toBeGreaterThan(0.8);
  });

  it('leaves what was changed by hand, until it is told to replace it', () => {
    const { doc } = y;
    const [from, to] = span(doc, '2');
    const key = fcurveKey({ target_type: 'object', target_id: anna, path: 'location', index: 2 });
    const c = (doc.getFCurve(key) ?? {
      ...doc.listFCurves(anna).find((x) => x.path === 'location')!,
      index: 2,
      keyframes: [{ frame: from, value: 0, interpolation: 'LINEAR' }],
    }) as FCurve;
    const mine = [
      { frame: from + 10, value: 0.5, interpolation: 'CONSTANT' as const },
      { frame: from + 20, value: 0, interpolation: 'CONSTANT' as const },
    ];
    doc.setFCurve({
      ...c,
      keyframes: [...c.keyframes.filter((k) => k.frame < from + 10 || k.frame > from + 20), ...mine].sort(
        (a, b) => a.frame - b.frame,
      ),
    });
    const kept = perform(y, { scene: '2' }).scenes[0];
    expect(kept.left_as_they_are).toEqual([{ who: 'ANNA', why: 'was changed by hand since' }]);
    expect(kept.acts).toEqual([]);
    expect(spot(doc, anna, from + 12)[2]).toBeCloseTo(0.5, 3);
    const anew = perform(y, { scene: '2', replace: true }).scenes[0];
    expect(anew.left_as_they_are).toEqual([]);
    expect(Math.max(...every(from, to, 2).map((f) => spot(doc, anna, f)[2]))).toBeLessThan(0.05);
  });

  it('stays good when shots are trimmed or parted, and people stand at their places before it', () => {
    const y = yard(
      'EXT. YARD - DAY #1#\n\nANNA stands by the gate.\n\nAnna walks to the bench.\n\n' +
        'EXT. YARD - LATER #2#\n\nAnna stands by the bench.\n\nAnna walks to the gate.\n\nAnna waves.\n',
      ['1', '2'],
    );
    const { doc, ok } = y;
    y.actor('Anna');
    ok('film.shots_from_script', {});
    perform(y);
    const anna = y.actor('Anna');
    const [from, to] = span(doc, '2');
    const shots = () => getShots(doc).filter((s) => doc.getShotFilm(s.id).scene === '2');
    const fine = () => {
      expect(outdatedActing(doc)).toEqual([]);
      expect(outdatedStagings(doc)).toEqual([]);
    };
    const all = every(from, to, 4);
    const before = values(doc, [anna], all);
    ok('film.trim', { shot: shots()[0].id, start_by: 9 });
    ok('film.trim', { shot: shots().at(-1)!.id, end_by: -7 });
    const last = filmTimeline(doc).shots.find((s) => s.shot.id === shots().at(-1)!.id)!;
    ok('film.shot_split', { frame: last.start + 12 });
    fine();
    expect(values(doc, [anna], all)).toEqual(before);
    // the shot before ends sooner, and this one begins before the frame the places were keyed at
    ok('film.trim', {
      shot: getShots(doc)
        .filter((s) => doc.getShotFilm(s.id).scene === '1')
        .at(-1)!.id,
      end_by: -20,
    });
    ok('film.trim', { shot: shots()[0].id, start_by: -30 });
    fine();
    const [place] = doc.getFilm().scenes['2'].staging!.places;
    const first = shots()[0].frame_start;
    expect(first).toBeLessThan(from - 12);
    expect(apart(spot(doc, anna, first), place.at)).toBeLessThan(0.05);
  });

  it('is taken back when the shots are made anew, but for what was changed by hand', () => {
    const y = yard(
      'EXT. YARD - DAY\n\nANNA stands by the gate. BEN stands by the bench.\n\n' +
        'Anna walks to the bench.\n\nBen walks to the ball.\n',
    );
    const { doc, ok } = y;
    const [anna, ben] = [y.actor('Anna'), y.actor('Ben')];
    ok('film.shots_from_script', {});
    perform(y, { scene: '1' });
    // somebody has Ben end elsewhere
    const own = doc.listFCurves(ben).find((c) => c.path === 'location' && c.keyframes.length > 1)!;
    const half = own.keyframes.length / 2;
    const keyframes = own.keyframes.map((k, i) => (i > half ? { ...k, value: k.value + 0.7 } : k));
    doc.setFCurve({ ...own, keyframes });
    y.reports.length = 0;
    const r = ok('film.shots_from_script', { scene: '1', replace: true });
    expect(r.acting_to_do).toEqual(['1']);
    expect(y.reports.join('\n')).toMatch(/film\.perform has them act for these/);
    const acting = doc.getFilm().scenes['1'].acting;
    expect(acting?.parts.map((p) => p.who)).toEqual(['BEN']);
    // nothing of her moves through the whole scene
    for (const [k, v] of Object.entries(values(doc, [anna], every(...span(doc, '1'), 6))))
      expect(new Set(v).size, k).toBe(1);
    // and act for the new ones
    const again = perform(y, { scene: '1' }).scenes[0];
    expect(again.acts.some((a) => a.who === 'ANNA')).toBe(true);
    expect(again.left_as_they_are.map((x) => x.who)).toEqual(['BEN']);
  });

  it('tells when the script changed since', () => {
    y.ok('film.script_set', { text: TEXT.replace('Anna waves.', 'Anna waves and bows.') });
    expect(outdatedActing(y.doc)).toEqual(['3']);
    const { findings } = y.ok('film.check', { continuity: false }) as {
      findings: { code: string; scene?: string }[];
    };
    expect(findings.map((f) => f.code)).toContain('acting_outdated');
  });
});

describe('film.perform as an operator', () => {
  const TEXT = 'EXT. YARD - DAY\n\nANNA stands by the gate.\n\nBEN comes in from the left.\n\nBEN\nHello.\n';
  let y: Yard;
  beforeAll(() => {
    y = yard(TEXT);
    y.actor('Anna');
    y.actor('Ben');
  });

  it('needs a script with shots', () => {
    expect(() => y.ok('film.perform', { scene: '1' })).toThrow(/no shots yet.*film\.shots_from_script/);
    expect(() => y.ok('film.perform', { scene: '7' })).toThrow(/no scene 7; it has 1/);
    y.ok('film.shots_from_script', {});
    expect(() => y.ok('film.perform', { who: ['Clara'] })).toThrow(/Clara/i);
  });

  it('only tells what they would do with apply: false', () => {
    const before = y.doc.encodeState().length;
    const r = perform(y, { apply: false });
    expect(r.acts).toBeGreaterThan(2);
    expect(r.scenes[0].cameras_placed).toBeUndefined();
    expect(y.doc.encodeState().length).toBe(before);
    expect(r.scenes[0].acts.find((a) => a.who === 'BEN')!.does).toMatch(/^walks [\d.]+ m to \[/);
  });

  it('has who comes in not be there before', () => {
    const r = perform(y).scenes[0];
    const ben = y.id('Ben');
    const [from] = r.acts.find((a) => a.who === 'BEN' && a.does.startsWith('walks'))!.frames;
    const size = (f: number) => Math.hypot(...new FrameState(y.doc, f).world(ben)!.slice(0, 3));
    expect(size(from - 2)).toBeLessThan(1e-3);
    expect(size(from)).toBeCloseTo(1, 3);
    expect(r.left_as_they_are).toEqual([]);
  });

  it('acts only who is asked for, and has the others stay', () => {
    const ben = y.id('Ben');
    const at = every(...span(y.doc, '1'), 6);
    const before = values(y.doc, [ben], at);
    const r = perform(y, { who: ['Anna'] }).scenes[0];
    expect(new Set(r.acts.map((a) => a.who))).toEqual(new Set(['ANNA']));
    expect(values(y.doc, [ben], at)).toEqual(before);
  });

  it('places its cameras by where they are now, and leaves one set by hand', () => {
    const { doc } = y;
    const shots = getShots(doc);
    const names = shots.map((s) => s.name);
    expect(perform(y).scenes[0].cameras_placed!.sort()).toEqual([...names].sort());
    const own = shots[1];
    // moved by hand, and the keys of its move with it
    const by = [3, 0, 1];
    const { location } = doc.getObject(own.camera!)!;
    doc.updateObject(own.camera!, { location: location.map((v, i) => v + by[i]) as Vec3 });
    for (const c of doc.listFCurves(own.camera!).filter((x) => x.path === 'location'))
      doc.setFCurve({ ...c, keyframes: c.keyframes.map((k) => ({ ...k, value: k.value + by[c.index] })) });
    const mine = spot(doc, own.camera!, own.frame_start);
    const auto = perform(y).scenes[0];
    expect(auto.cameras_kept).toEqual([own.name]);
    expect(spot(doc, own.camera!, own.frame_start)).toEqual(mine);
    expect(perform(y, { cameras: 'KEEP' }).scenes[0].cameras_placed).toEqual([]);
    expect(perform(y, { cameras: 'AGAIN' }).scenes[0].cameras_placed).toContain(own.name);
    expect(spot(doc, own.camera!, own.frame_start)).not.toEqual(mine);
  });

  it('says who has nobody to play them', () => {
    const e = yard('EXT. YARD - DAY\n\nANNA stands by the gate.\n\nCLARA walks to the bench.\n');
    e.actor('Anna');
    e.ok('film.shots_from_script', {});
    e.reports.length = 0;
    const r = perform(e).scenes[0];
    expect(r.left_as_they_are).toContainEqual({ who: 'CLARA', why: 'nobody plays them' });
    expect(e.reports.join('\n')).toMatch(/Nobody plays CLARA: character\.create/);
  });
});

describe('what goes about by itself', () => {
  const TEXT =
    'EXT. YARD - NIGHT\n\nANNA stands in the yard.\n\nA FIREFLY drifts past her face.\n\n' +
    'Anna follows the firefly.\n';
  /** The yard with one firefly that hovers before Anna and flies off as she is told to follow it. */
  const night = (): { y: Yard; lamp: string; frames: [number, number]; follow: number } => {
    const y = yard(TEXT);
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    const frames = span(y.doc, '1');
    const times = sceneTimes(y.doc, filmBreakdown(y.doc).scenes[0])!;
    const follow = times.beats[2].from;
    const a = spot(y.doc, y.id('Anna'), frames[0]);
    const r = y.ok('fx.swarm', {
      count: 1,
      name: 'Firefly',
      scene: '1',
      path: [
        { frame: frames[0], at: [a[0] + 0.8, a[1] - 0.9, 1.5], until: times.beats[1].from },
        { frame: times.beats[1].to, at: [a[0] - 0.6, a[1] - 0.9, 1.5], until: follow },
        { frame: frames[1], at: [a[0] - 5, a[1] - 3, 1.3] },
      ],
    }) as { lights: string[] };
    return { y, lamp: r.lights[0], frames, follow };
  };

  it('is followed by eyes and feet, and nobody has to key it', () => {
    const { y, lamp, frames, follow } = night();
    const [scene] = perform(y).scenes;
    expect(scene.not_acted).toEqual([]);
    const did = scene.acts.map((a) => a.does).join('; ');
    expect(did).toMatch(/looks at (?:the |a )?firefly/i);
    expect(did).toMatch(/(?:walks|runs) \d/);
    const anna = y.id('Anna');
    const [first, last] = [spot(y.doc, anna, follow), spot(y.doc, anna, frames[1])];
    const light = spot(y.doc, lamp, frames[1]);
    // some steps behind it, on the ground
    expect(apart(first, last)).toBeGreaterThan(1.5);
    expect(apart(last, light)).toBeLessThan(apart(first, light) - 1.5);
    expect(apart(last, light)).toBeGreaterThan(0.6);
    expect(Math.abs(last[2])).toBeLessThan(0.02);
    // the head is turned to where it is, not to where it was
    const bones = Object.values(y.doc.getObject(anna)!.pose.bones);
    const target = bones.flatMap((b) => (b.constraints ?? []).map((c) => c.target));
    expect(target).toContain(lamp);
    // again: the same
    const was = values(y.doc, [anna], every(frames[0], frames[1], 7));
    perform(y);
    expect(values(y.doc, [anna], every(frames[0], frames[1], 7))).toEqual(was);
  });

  it.each([
    ['in one sentence without a stop', 'Anna walks to the middle and follows the firefly.\n', true],
    ['after another way without a rush', 'Anna walks to the middle.\n\nShe follows the firefly.\n', false],
  ])('is gone after %s', (_how, says, oneWay) => {
    const y = yard(`EXT. YARD - NIGHT\n\nANNA stands by the gate.\n\n${says}`);
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = span(y.doc, '1');
    const anna = y.id('Anna');
    const beats = sceneTimes(y.doc, filmBreakdown(y.doc).scenes[0])!.beats;
    const goes = beats[beats.length - 1].from;
    const at = (share: number) => Math.round(goes + share * (to - goes));
    y.ok('fx.swarm', {
      count: 1,
      name: 'Firefly',
      scene: '1',
      path: [
        { frame: from, at: [-1.5, 0.5, 1.5], until: at(0.5) },
        { frame: to, at: [-7, -2, 1.3] },
      ],
    });
    const [scene] = perform(y).scenes;
    expect(scene.not_acted).toEqual([]);
    // from where the picture finds her on her way
    const [, comes] = getShots(y.doc);
    const step = 6;
    const speed = every(comes.frame_start, to - step, step).map(
      (f) => (apart(spot(y.doc, anna, f), spot(y.doc, anna, f + step)) * 24) / step,
    );
    expect(Math.max(...speed)).toBeLessThan(1.8);
    // the picture is cut while she walks after it
    expect(speed[speed.length - 1]).toBeGreaterThan(0.8);
    expect(Math.min(...speed) > 0.5).toBe(oneWay);
  });

  it('is turned after when it passes behind somebody', () => {
    const y = yard(
      'EXT. YARD - NIGHT\n\nANNA stands in the yard.\n\nA FIREFLY drifts past her face. Her eyes follow it.\n',
    );
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = span(y.doc, '1');
    const anna = y.id('Anna');
    const a = spot(y.doc, anna, from);
    const passes = sceneTimes(y.doc, filmBreakdown(y.doc).scenes[0])!.beats[1].from;
    const round = (frame: number, dx: number, dy: number) => ({ frame, at: [a[0] + dx, a[1] + dy, 1.5] });
    y.ok('fx.swarm', {
      count: 1,
      name: 'Firefly',
      path: [
        round(from, 0, -0.8),
        round(passes, 0, -0.8),
        round((passes + to) >> 1, 0.8, 0),
        round(to, 0, 1.2),
      ],
    });
    const [scene] = perform(y).scenes;
    expect(scene.acts.map((x) => x.does).join('; ')).toMatch(/turns to/);
    const face = (frame: number): number => {
      const p = new DeskScene(y.doc).subject(anna, frame)!;
      return (Math.atan2(p.facing[0], -p.facing[1]) * 180) / Math.PI;
    };
    // round by her left hand, where it went
    expect(Math.abs(face(passes))).toBeLessThan(25);
    expect(face(to)).toBeGreaterThan(100);
    expect(apart(spot(y.doc, anna, to), a)).toBeLessThan(0.1);
  });

  it('is only looked at where it stays near', () => {
    const y = yard(TEXT);
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = span(y.doc, '1');
    const a = spot(y.doc, y.id('Anna'), from);
    const near = (frame: number, dx: number) => ({ frame, at: [a[0] + dx, a[1] - 0.8, 1.5] });
    y.ok('fx.swarm', {
      count: 1,
      name: 'Firefly',
      path: [near(from, 0.6), near((from + to) >> 1, -0.6), near(to, 0.4)],
    });
    const [scene] = perform(y).scenes;
    expect(scene.not_acted).toEqual([]);
    expect(scene.acts.filter((x) => /walks|runs/.test(x.does))).toEqual([]);
    expect(apart(spot(y.doc, y.id('Anna'), to), a)).toBeLessThan(0.05);
  });

  it('is told of until its light, its colour or its place changes', () => {
    const y = yard('EXT. YARD - NIGHT\n\nANNA stands in the yard.\n\nThe lamp flickers and dies.\n');
    const lamp = y.box('Lamp', [1, -1, 1], [0.3, 0.3, 0.3]);
    const light = y.doc.addLight({ type: 'POINT', energy: 40 });
    const bulb = y.doc.addObject({ name: 'Bulb', type: 'LIGHT', data: light, parent: lamp });
    expect(bulb).toBeTruthy();
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    expect(perform(y).scenes[0].not_acted).toEqual([
      {
        frame: expect.any(Number),
        by: 'The lamp flickers and dies.',
        why: expect.stringMatching(/nothing makes The lamp do that yet/),
      },
    ]);
    const { from, to } = sceneTimes(y.doc, filmBreakdown(y.doc).scenes[0])!.beats[1];
    y.doc.setFCurve({
      ...createFCurve({ target_type: 'light', target_id: light, path: 'energy', index: 0 }),
      keyframes: [
        [from, 40],
        [to, 0],
      ].map(([frame, value]) => ({ frame, value, interpolation: 'LINEAR' as const })),
    });
    expect(perform(y).scenes[0].not_acted).toEqual([]);
  });

  it('is told of when it stands still', () => {
    const y = yard('EXT. YARD - DAY\n\nANNA stands in the yard.\n\nThe ball rolls to the gate.\n');
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    expect(
      perform(y)
        .scenes[0].not_acted.map((n) => n.why)
        .join(),
    ).toMatch(/nothing makes The ball do that yet/);
    const [from, to] = span(y.doc, '1');
    const way = { target_type: 'object', target_id: y.id('Ball'), path: 'location' } as const;
    [0, 1].forEach((index) =>
      y.doc.setFCurve({
        ...createFCurve({ ...way, index }),
        keyframes: [
          { frame: from, value: [1.5, -1][index], interpolation: 'LINEAR' },
          { frame: to, value: [6, 4][index], interpolation: 'LINEAR' },
        ],
      }),
    );
    expect(perform(y).scenes[0].not_acted).toEqual([]);
  });

  it('is all round somebody: they look at the lights before them', () => {
    const y = yard('EXT. YARD - NIGHT\n\nANNA stands in the yard.\n\nAnna looks at the fireflies.\n');
    // with eyes that turn
    y.ok('character.create', { name: 'Anna', preset: 'amara', detail: 0, location: [0, 0, 0] });
    y.ok('film.shots_from_script', { scene: '1' });
    const a = spot(y.doc, y.id('Anna'), span(y.doc, '1')[0]);
    y.ok('fx.swarm', { count: 90, path: [{ frame: 1, at: [a[0], a[1], 0], form: 'REST', radius: 5 }] });
    const [scene] = perform(y).scenes;
    expect(scene.not_acted).toEqual([]);
    const points = y.doc
      .listObjects()
      .filter((o) => o.name.endsWith('looks here'))
      .map((o) => spot(y.doc, o.id, 1));
    // three metres before her, down in the grass
    expect(points.some((p) => apart(p, a) > 2 && p[2] < 1)).toBe(true);
  });
});
