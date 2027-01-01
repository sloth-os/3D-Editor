import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  WALK_STYLES,
  WALK_STYLE_DEFS,
  createEditorState,
  createOperatorRegistry,
  fcurveKey,
  habitOf,
  joinMixes,
  postureNumbers,
  stanceAt,
  stanceEvents,
  type EditorState,
  type OperatorContext,
  type Vec3,
} from '../src';
import { HUMAN_GAITS, gaitStride } from '../src/desk/characters/gait';
import { styledGait } from '../src/desk/characters/gait-styles';
import { requireActor } from '../src/desk/characters/rig';
import { moveKeyBound } from '../src/desk/characters/estimate';
import { clipGait } from '../src/clips/mocap/gait';
import { bvhOfFigure } from './mocap-fixture';

const registry = createOperatorRegistry();
let doc: SceneDoc;
let state: EditorState;
let reports: string[];

function run<R = any>(id: string, params?: unknown): R {
  const ctx: OperatorContext = {
    doc,
    state,
    origin: doc.origin,
    source: 'test',
    report: (_level, text) => void reports.push(text),
  };
  const r = registry.run<R>(ctx, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.code}: ${r.error}`);
  return r.result as R;
}
const snapshot = () => JSON.stringify(doc.toSnapshot());
const refused = (id: string, params: unknown): string => {
  const before = snapshot();
  let text = '';
  try {
    run(id, params);
  } catch (e) {
    text = (e as Error).message;
  }
  expect(text).not.toBe('');
  expect(snapshot()).toBe(before);
  return text;
};
const undone = (id: string, params: unknown) => {
  const undo = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  const before = snapshot();
  run(id, params);
  expect(snapshot()).not.toBe(before);
  undo.undo();
  expect(snapshot()).toBe(before);
};
const id = (name: string) => doc.resolveObject(name)!.id;
const bone = (name: string, b: string, frame: number) =>
  new FrameState(doc, frame).boneMatrix(id(name), b)!.matrix;
const at = (name: string, b: string, frame: number): Vec3 => {
  const m = bone(name, b, frame);
  return [m[12], m[13], m[14]];
};
/** Degrees the head's own up axis leans from the vertical. */
const bowed = (name: string, frame: number, b = 'chest'): number => {
  const m = bone(name, b, frame);
  return (Math.acos(Math.min(1, m[6] / Math.hypot(m[4], m[5], m[6]))) * 180) / Math.PI;
};
const keys = (name: string) =>
  doc
    .listFCurves(id(name))
    .map((c) => [c.path, c.index, c.keyframes.map((k) => [k.frame, k.value])])
    .sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`));

/** The furthest a foot goes while it lies flat on the ground (cm). */
function slide(name: string, from: number, to: number): number {
  let worst = 0;
  for (const s of ['L', 'R']) {
    const [toe0, heel0] = [at(name, `toe.${s}`, 0)[2], at(name, `foot.${s}`, 0)[2]];
    let span: Vec3[] = [];
    const done = () => {
      const q = span.slice(2, -2);
      for (const a of q) worst = Math.max(worst, Math.hypot(a[0] - q[0][0], a[1] - q[0][1]));
      span = [];
    };
    for (let f = from; f <= to; f += 0.5) {
      const [t, h] = [at(name, `toe.${s}`, f), at(name, `foot.${s}`, f)];
      if (Math.abs(t[2] - toe0) < 0.004 && Math.abs(h[2] - heel0) < 0.004) span.push(t);
      else done();
    }
    done();
  }
  return 100 * worst;
}

beforeEach(() => {
  doc = new SceneDoc();
  state = createEditorState();
  state.frame = 1;
  reports = [];
});
const film = (name: string, preset = 'tom', more: object = {}) =>
  run('character.create', { preset, name, detail: 0, location: [0, 0, 0], ...more });
const mannequin = (name: string) => run('desk.actor_add', { kind: 'man', name, location: [0, 0, 0] });

describe('the styles', () => {
  it('say what they are, and differ from each other and from the plain walk', () => {
    const seen = new Set([JSON.stringify(styledGait(HUMAN_GAITS.walk, {}))]);
    for (const s of WALK_STYLES) {
      expect(WALK_STYLE_DEFS[s].about.length).toBeGreaterThan(20);
      const g = styledGait(HUMAN_GAITS.walk, { [s]: 1 });
      const text = JSON.stringify(g);
      expect(seen.has(text)).toBe(false);
      seen.add(text);
      expect(gaitStride(g, 'humanoid', 1.7, g.speed)).toBeGreaterThan(0.3);
      expect(postureNumbers({ [s]: 1 })).not.toBeNull();
    }
    expect(postureNumbers({})).toBeNull();
  });

  it('mix, each at its larger amount, and never bend anybody out of reach', () => {
    expect(joinMixes({ old: 0.7 }, { old: 0.4, sad: 0.5 })).toEqual({ old: 0.7, sad: 0.5 });
    const all = joinMixes(Object.fromEntries(WALK_STYLES.map((s) => [s, 1.5])));
    expect(Object.values(all).reduce((a, b) => a + b, 0)).toBeLessThan(2.01);
    for (const a of WALK_STYLES)
      for (const b of WALK_STYLES)
        for (const seat of [0, 1]) {
          const p = postureNumbers(joinMixes({ [a]: 1.5 }, { [b]: 1.5 }), seat)!;
          expect(Math.abs(p.curl)).toBeLessThanOrEqual(34);
          expect(Math.abs(p.chin)).toBeLessThanOrEqual(40);
        }
  });

  it('walk with the feet where they are put, each one', { timeout: 120_000 }, () => {
    for (const s of WALK_STYLES) {
      doc = new SceneDoc();
      film('Tom');
      const r = run('desk.actor_move', {
        actor: 'Tom',
        points: [
          [0, -2, 0],
          [1, -3.2, 0],
        ],
        frame_start: 1,
        style: s,
      });
      expect(slide('Tom', 1, Math.min(r.frame_end, 220)), s).toBeLessThan(1);
      const end = at('Tom', 'hips', r.frame_end + 30);
      expect(Math.hypot(end[0] - 1, end[1] + 3.2), s).toBeLessThan(0.12);
    }
  });

  it('go at their own speed: an old man takes longer than an angry one', () => {
    film('Tom');
    const took = (style?: string) =>
      run('desk.actor_move', { actor: 'Tom', points: [[0, -4, 0]], frame_start: 1, style }).frame_end;
    const [plain, old, angry] = [took(), took('old'), took('angry')];
    expect(old).toBeGreaterThan(1.4 * plain);
    expect(angry).toBeLessThan(plain);
  });

  it('climb with everybody', { timeout: 60_000 }, () => {
    for (const style of ['old', 'skip', 'march', 'limp', 'drunk', 'sneaky']) {
      doc = new SceneDoc();
      film('Tom');
      const r = run('desk.actor_move', {
        actor: 'Tom',
        points: [
          [0, -1, 0],
          [0, -4, 1.5],
          [0, -5, 1.5],
        ],
        frame_start: 1,
        style,
      });
      const ground = (y: number) => 1.5 * Math.min(1, Math.max(0, (-y - 1) / 3));
      const rest = at('Tom', 'toe.L', 0)[2];
      for (let f = 1; f <= r.frame_end; f += 2)
        for (const t of ['toe.L', 'toe.R']) {
          const p = at('Tom', t, f);
          expect(p[2] - rest - ground(p[1]), `${style} ${t} ${f}`).toBeGreaterThan(-0.11);
        }
      expect(at('Tom', 'toe.L', r.frame_end + 20)[2] - rest).toBeCloseTo(1.5, 1);
    }
  });

  it('are the same every time, and another on another name', () => {
    const made = (name: string) => {
      doc = new SceneDoc();
      film(name);
      run('desk.actor_move', { actor: name, points: [[0, -3, 0]], frame_start: 1, style: 'drunk' });
      return keys(name);
    };
    const a = made('Tom');
    expect(made('Tom')).toEqual(a);
    expect(made('Ben')).not.toEqual(a);
  });
});

describe('desk.actor_move and anim.drive', () => {
  it('leave a mannequin without a style as it was, and give it one when asked', () => {
    mannequin('M');
    run('desk.actor_move', { actor: 'M', points: [[0, -3, 0]], frame_start: 1 });
    const plain = keys('M');
    expect(plain.some(([p]) => String(p).includes('shoulder'))).toBe(false);
    run('desk.actor_move', { actor: 'M', points: [[0, -3, 0]], frame_start: 1, style: 'sad' });
    expect(keys('M')).not.toEqual(plain);
    expect(bowed('M', 40)).toBeGreaterThan(12);
  });

  it('take several styles, an amount, and none at all', () => {
    film('Old', 'walter');
    const bend = (more: object) => {
      run('desk.actor_move', { actor: 'Old', points: [[0, -3, 0]], frame_start: 1, ...more });
      return bowed('Old', 40);
    };
    const [habit, none, both] = [bend({}), bend({ style_amount: 0 }), bend({ style: ['old', 'sad'] })];
    expect(habit).toBeGreaterThan(none + 3);
    expect(both).toBeGreaterThan(habit + 3);
  });

  it('is one step to take back, and refuses animals', () => {
    film('Tom');
    undone('desk.actor_move', { actor: 'Tom', points: [[0, -3, 0]], frame_start: 1, style: 'march' });
    run('desk.actor_add', { kind: 'dog', name: 'Rex', location: [2, 0, 0] });
    expect(
      refused('desk.actor_move', { actor: 'Rex', points: [[0, -3, 0]], frame_start: 1, style: 'sad' }),
    ).toMatch(/for people: 'Rex' is a dog/);
    expect(
      refused('desk.actor_move', { actor: 'Tom', points: [[0, -3, 0]], frame_start: 1, style: 'silly' }),
    ).toMatch(/style/);
  });

  it('steer with a style', () => {
    film('Tom');
    const path = Array.from({ length: 73 }, (_v, i) => [0, -i / 18]);
    const plain = run('anim.drive', { actor: 'Tom', from: 1, path });
    expect(plain).toBeTruthy();
    const a = keys('Tom');
    run('anim.drive', {
      actor: 'Tom',
      from: 1,
      path,
      style: 'proud',
    });
    expect(keys('Tom')).not.toEqual(a);
  });

  it('ends in the way they stand: no one straightens up', () => {
    film('Old', 'walter', { habit: { walk: 'old', amount: 1.2 } });
    const r = run('desk.actor_move', { actor: 'Old', points: [[0, -3, 0]], frame_start: 1 });
    expect(bowed('Old', r.frame_end + 40)).toBeGreaterThan(14);
  });
});

describe('habits', () => {
  it('come from age and build, from the spec when it says so, and with amount 0 not at all', () => {
    const habit = (name: string) => habitOf(requireActor(doc, id(name)));
    film('Walter', 'walter');
    film('Otto', 'otto');
    film('Limps', 'tom', { habit: { walk: ['limp', 'sad'], stance: 'sad', amount: 0.8 } });
    film('Any', 'walter', { habit: { amount: 0 } });
    mannequin('M');
    expect(habit('Walter').walk.old).toBeCloseTo(0.7);
    expect(habit('Otto').walk.child).toBeCloseTo(0.6);
    expect(habit('Limps')).toEqual({ walk: { sad: 0.8, limp: 0.8 }, stance: { sad: 0.8 } });
    expect(habit('Any')).toEqual({ walk: {}, stance: {} });
    expect(habit('M')).toEqual({ walk: {}, stance: {} });
  });

  it('stay when other parts are changed, and can be given later', () => {
    film('Tom');
    run('character.update', { character: 'Tom', habit: { walk: 'proud' } });
    run('character.update', { character: 'Tom', habit: { amount: 0.5 } });
    expect(habitOf(requireActor(doc, id('Tom'))).walk).toEqual({ proud: 0.5 });
  });
});

describe('character.stance', () => {
  const idle = (name: string, until = 200) =>
    run('action.apply', { actor: name, clip: 'idle', frame: 1, until });

  it('bends back, head and knees, leaves the feet, and comes in over the blend', () => {
    film('Tom');
    idle('Tom');
    const feet = ['foot.L', 'foot.R'].map((b) => at('Tom', b, 120));
    const before = [bowed('Tom', 60), bowed('Tom', 150), at('Tom', 'head', 150)[2]];
    const r = run('character.stance', { character: 'Tom', mood: 'sad', frame: 80, blend: 24 });
    expect(r.styles.sad).toBeGreaterThan(0.8);
    expect(r.face_down_deg).toBeGreaterThan(15);
    expect(bowed('Tom', 60)).toBeCloseTo(before[0], 3);
    expect(bowed('Tom', 92)).toBeGreaterThan(before[0] + 2);
    expect(bowed('Tom', 150)).toBeGreaterThan(before[1] + 10);
    expect(at('Tom', 'head', 150)[2]).toBeLessThan(before[2] - 0.03);
    ['foot.L', 'foot.R'].forEach((b, i) =>
      at('Tom', b, 120).forEach((v, k) => expect(Math.abs(v - feet[i][k])).toBeLessThan(0.006)),
    );
  });

  it('takes the place of the stance there was, and goes again at until', () => {
    film('Tom');
    idle('Tom', 300);
    const plain = bowed('Tom', 250);
    run('character.stance', { character: 'Tom', style: 'afraid', frame: 50, until: 200, blend: 20 });
    expect(Math.abs(bowed('Tom', 250) - plain)).toBeLessThan(1.5);
    const once = bowed('Tom', 120);
    run('character.stance', { character: 'Tom', style: 'afraid', frame: 50, until: 200, blend: 20 });
    expect(Math.abs(bowed('Tom', 120) - once)).toBeLessThan(0.6);
    expect(stanceEvents(doc.getObject(id('Tom')))).toHaveLength(2);
    run('character.stance', { character: 'Tom', amount: 0, frame: 50, blend: 20 });
    expect(Math.abs(bowed('Tom', 120) - plain)).toBeLessThan(4);
  });

  it('lies under what is applied afterwards: a gesture stays bowed, a seat is slumped on', () => {
    const [sad, plain] = ['sad', null].map((style) => {
      doc = new SceneDoc();
      film('Tom');
      if (style) run('character.stance', { character: 'Tom', style, frame: 1, blend: 0 });
      idle('Tom', 60);
      run('action.apply', { actor: 'Tom', clip: 'talk', frame: 60 });
      const talks = bowed('Tom', 80);
      run('action.apply', { actor: 'Tom', clip: 'sit_down', frame: 200 });
      return [talks, bowed('Tom', 300)];
    });
    expect(sad[0]).toBeGreaterThan(plain[0] + 8);
    expect(sad[1]).toBeGreaterThan(plain[1] + 5);
  });

  it('leaves walks their manner and says which', () => {
    film('Tom');
    const r = run('desk.actor_move', { actor: 'Tom', points: [[0, -3, 0]], frame_start: 30 });
    const mid = Math.round((30 + r.frame_end) / 2);
    const was = bone('Tom', 'chest', mid);
    const s = run('character.stance', { character: 'Tom', style: 'sad', frame: 1 });
    expect(s.walks.length).toBe(1);
    expect(reports.join()).toMatch(/They walk in frames/);
    bone('Tom', 'chest', mid).forEach((v, i) => expect(Math.abs(v - was[i])).toBeLessThan(0.01));
    expect(slide('Tom', 30, r.frame_end)).toBeLessThan(1);
  });

  it('undoes in one step; refuses animals, both words at once, nothing at all, and an until too early', () => {
    film('Tom');
    idle('Tom');
    undone('character.stance', { character: 'Tom', mood: 'proud', frame: 10 });
    run('desk.actor_add', { kind: 'horse', name: 'Bo', location: [3, 0, 0] });
    expect(refused('character.stance', { character: 'Bo', mood: 'sad' })).toMatch(/for people/);
    expect(refused('character.stance', { character: 'Tom', mood: 'sad', style: 'old' })).toMatch(/not both/);
    expect(refused('character.stance', { character: 'Tom' })).toMatch(/Say how/);
    expect(refused('character.stance', { character: 'Tom', mood: 'sad', frame: 10, until: 12 })).toMatch(
      /until/,
    );
  });

  it('reads what holds at a frame', () => {
    const e = [
      { frame: 10, mix: { sad: 1 }, blend: 10 },
      { frame: 50, mix: {}, blend: 0 },
    ];
    expect(stanceAt({ old: 0.7 }, e, 5)).toEqual({ old: 0.7 });
    expect(stanceAt({ old: 0.7 }, e, 15).sad).toBeCloseTo(0.5);
    expect(stanceAt({ old: 0.7 }, e, 30)).toEqual({ old: 0.7, sad: 1 });
    expect(stanceAt({ old: 0.7 }, e, 50)).toEqual({ old: 0.7 });
  });

  it('two who wait beside each other do not sway together; a child shifts more than an old man', () => {
    film('A', 'walter');
    film('B', 'walter');
    film('C', 'otto');
    for (const n of ['A', 'B', 'C']) idle(n, 400);
    const sway = (n: string) => {
      const z = Number(doc.getObject(id(n))!.custom_props.desk_height_m);
      return Array.from({ length: 100 }, (_v, i) => at(n, 'chest', 1 + 4 * i)[0] / z);
    };
    const [a, b, c] = ['A', 'B', 'C'].map(sway);
    expect(Math.max(...a.map((v, i) => Math.abs(v - b[i])))).toBeGreaterThan(0.002);
    const travel = (v: number[]) => v.slice(1).reduce((n, x, i) => n + Math.abs(x - v[i]), 0);
    expect(travel(c)).toBeGreaterThan(1.3 * travel(a));
  });
});

describe('a clip as a gait', () => {
  /** A recording of a mannequin that walks straight on in a style, on another skeleton. */
  const recorded = (style: string, more: { tPose?: boolean } = {}) => {
    const own = [doc, state] as const;
    doc = new SceneDoc();
    state = createEditorState();
    mannequin('M');
    const r = run('desk.actor_move', { actor: 'M', points: [[0, -5, 0]], frame_start: 8, style });
    const text = bvhOfFigure(doc, 'M', { from: 1, to: Math.ceil(r.frame_end) + 12, ...more });
    [doc, state] = own;
    return text;
  };

  it('is read as its numbers: when each foot stands, the steps, the speed', () => {
    film('Ben');
    run('mocap.import', { data: recorded('limp'), name: 'limping' });
    const g = clipGait(doc, id('Ben'), 'limping');
    const was = styledGait(HUMAN_GAITS.walk, { limp: 1 });
    // the good leg stands longer than the one that hurts
    expect(g.legs!.L.duty! - g.legs!.R.duty!).toBeGreaterThan(0.1);
    expect(g.offsets.R).toBeCloseTo(was.offsets.R - was.offsets.L + 1, 1);
    expect(g.stride / was.stride).toBeGreaterThan(0.9);
    expect(g.stride / was.stride).toBeLessThan(1.1);
    expect(g.speed / was.speed).toBeGreaterThan(0.9);
    expect(g.speed / was.speed).toBeLessThan(1.1);
  });

  it('goes along any way, round bends and uphill, with the feet where they are put', () => {
    film('Ben', 'otto');
    run('mocap.import', { data: recorded('march'), name: 'marching' });
    const points = [[0, -2, 0], [1.2, -3.2, 0.3], [2.4, -3.6, 0.3]]; // prettier-ignore
    const bound = moveKeyBound(doc, id('Ben'), { points, frame_start: 1, gait: 'marching' })!;
    const r = run('desk.actor_move', { actor: 'Ben', points, frame_start: 1, gait: 'marching' });
    const end = new FrameState(doc, r.frame_end).world(id('Ben'))!;
    expect(end[12]).toBeCloseTo(2.4, 1);
    expect(end[14]).toBeCloseTo(0.3, 2);
    expect(slide('Ben', 1, r.frame_end + 10)).toBeLessThan(1);
    // the knees come up as in the recording
    const knee = (who: string) => {
      const rise = (f: number) => at(who, 'shin.L', f)[2] - new FrameState(doc, f).world(id(who))![14];
      const high = Array.from({ length: 30 }, (_v, i) => rise(r.frame_end * 0.5 + i));
      return Math.max(...high) - Math.min(...high);
    };
    const most = Math.max(...doc.listFCurves(id('Ben')).map((c) => c.keyframes.length));
    expect(most).toBeLessThanOrEqual(bound.perChannel);
    film('Cem', 'otto');
    run('desk.actor_move', { actor: 'Cem', points, frame_start: 1, style_amount: 0 });
    expect(knee('Ben')).toBeGreaterThan(1.4 * knee('Cem'));
  });

  it('takes a figure of the scene that walks, and a walk on the spot', () => {
    film('Ben');
    mannequin('M');
    run('desk.actor_move', { actor: 'M', points: [[0, -5, 0]], frame_start: 1, style: 'sad' });
    const there = clipGait(doc, id('Ben'), 'M');
    // the same without the way: as on a belt
    for (const c of doc.listFCurves(id('M')).filter((x) => x.path === 'location'))
      doc.removeFCurve(
        fcurveKey({ target_type: 'object', target_id: c.target_id, path: c.path, index: c.index }),
      );
    const belt = clipGait(doc, id('Ben'), 'M');
    expect(belt.speed / there.speed).toBeGreaterThan(0.8);
    expect(belt.speed / there.speed).toBeLessThan(1.25);
    expect(belt.legs!.L.duty).toBeCloseTo(there.legs!.L.duty!, 0);
  });

  it('undoes in one step; refuses what takes no steps, a style besides, animals and unknown names', () => {
    film('Ben');
    run('desk.actor_add', { kind: 'dog', name: 'Rex', location: [3, 0, 0] });
    const points = [[0, -3, 0]];
    undone('desk.actor_move', { actor: 'Ben', points, frame_start: 1, gait: 'sneak' });
    expect(refused('desk.actor_move', { actor: 'Ben', points, frame_start: 1, gait: 'wave' })).toMatch(
      /'wave' cannot be walked along a path: .*action\.apply/,
    );
    expect(refused('desk.actor_move', { actor: 'Ben', points, frame_start: 1, gait: 'gallopp' })).toMatch(
      /No clip, armature or library clip 'gallopp'/,
    );
    expect(
      refused('desk.actor_move', { actor: 'Ben', points, frame_start: 1, gait: 'sneak', style: 'sad' }),
    ).toMatch(/not both/);
    expect(refused('desk.actor_move', { actor: 'Rex', points, frame_start: 1, gait: 'sneak' })).toMatch(
      /for people: 'Rex' is a dog/,
    );
  });
});
