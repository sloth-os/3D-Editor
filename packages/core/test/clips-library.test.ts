import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ANIMAL_CLIPS,
  EXPRESSION_NAMES,
  FACE_CONTROL_NAMES,
  FrameState,
  HUMAN_CLIPS,
  SceneDoc,
  animalClipsForVerb,
  clipsForVerb,
  createEditorState,
  createOperatorRegistry,
  libraryClip,
  searchClips,
  type EditorState,
  type ObjectData,
  type OperatorContext,
  type Vec3,
} from '../src';
import { between, spanAt } from '../src/clips/act/track';

const registry = createOperatorRegistry();
let doc: SceneDoc;
let state: EditorState;

function run<R = any>(id: string, params?: unknown): R {
  const ctx: OperatorContext = { doc, state, origin: doc.origin, source: 'test', report: () => {} };
  const r = registry.run<R>(ctx, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.code}: ${r.error}`);
  return r.result as R;
}
const refused = (id: string, params: unknown): string => {
  const before = JSON.stringify(doc.toSnapshot());
  let text = '';
  try {
    run(id, params);
  } catch (e) {
    text = (e as Error).message;
  }
  expect(text).not.toBe('');
  expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  return text;
};
const object = (name: string) => doc.resolveObject(name)!;
const shown = (name: string, frame: number): ObjectData =>
  new FrameState(doc, frame).get<ObjectData>('object', object(name).id)!;
/** Where the head of a bone is, world. */
const head = (name: string, bone: string, frame: number): Vec3 => {
  const m = new FrameState(doc, frame).boneMatrix(object(name).id, bone)!.matrix;
  return [m[12], m[13], m[14]];
};
const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
const actor = (kind: string, name = 'Ann') => run('desk.actor_add', { kind, name, location: [0, 0, 0] });

beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  state = createEditorState();
});

describe('the motion library as data', () => {
  it('has clips with a plain id, verbs, tags and keys in their order inside their length', () => {
    const lists = (c: object): { t: number }[][] =>
      Object.entries(c)
        .filter(([k, v]) => k !== 'face' && Array.isArray(v) && typeof v[0] === 'object')
        .map(([, v]) => v) as { t: number }[][];
    for (const c of [...HUMAN_CLIPS, ...ANIMAL_CLIPS]) {
      expect(c.id).toMatch(/^[a-z][a-z_]*$/);
      expect(c.verbs.length, c.id).toBeGreaterThan(0);
      expect(c.tags.length, c.id).toBeGreaterThan(0);
      expect(c.about.length, c.id).toBeGreaterThan(20);
      const parts = 'paws' in c ? [...lists(c), ...lists(c.paws as object)] : lists(c);
      expect(parts.length, c.id).toBeGreaterThan(0);
      for (const keys of parts)
        keys.forEach((k, i) => {
          expect(k.t, `${c.id} ${JSON.stringify(k)}`).toBeGreaterThanOrEqual(i ? keys[i - 1].t : 0);
          expect(k.t, `${c.id} ${JSON.stringify(k)}`).toBeLessThanOrEqual(c.seconds + 1e-9);
        });
      if (c.holdAt !== undefined) expect(c.holdAt, c.id).toBeLessThan(c.seconds);
    }
    for (const list of [HUMAN_CLIPS, ANIMAL_CLIPS])
      expect(new Set(list.map((c) => c.id)).size).toBe(list.length);
  });

  it('names only expressions and controls a face has', () => {
    for (const c of HUMAN_CLIPS)
      for (const f of c.face ?? []) {
        if (f.expression) expect(EXPRESSION_NAMES, c.id).toContain(f.expression);
        for (const n of Object.keys(f.controls ?? {})) expect(FACE_CONTROL_NAMES, c.id).toContain(n);
      }
  });

  it('finds clips by the words of a script', () => {
    const first = (v: string) => clipsForVerb(v)[0]?.id;
    expect(first('sat down')).toBe('sit_down');
    expect(first('waves')).toBe('wave');
    expect(first('laughing')).toBe('laugh');
    expect(first('cries')).toBe('cry');
    expect(first('fly to the moon')).toBeUndefined();
    expect(animalClipsForVerb('barked')[0].id).toBe('call');
    expect(searchClips('lamp').map((c) => c.id)).toContain('lift_lamp');
    expect(run('action.library', { verb: 'begged' }).clips[0].clip).toBe('plead');
    const all = run('action.library', {});
    expect(all.clips).toHaveLength(HUMAN_CLIPS.length);
    expect(run('action.library', { who: 'animal' }).clips).toHaveLength(ANIMAL_CLIPS.length);
    expect(run('action.library', { group: 'dance' }).clips.length).toBeGreaterThan(0);
  });
});

/** Clips to play first for one that begins low. */
const BEFORE: Record<string, string> = { sit: 'sit_down', kneel: 'kneel', ground: 'fall', lie: 'lie_down' };

describe('action.apply', () => {
  it('has every clip acted by a man and a child, in reach and not under the ground', () => {
    for (const kind of ['man', 'child'])
      for (const c of HUMAN_CLIPS) {
        doc = SceneDoc.create({ empty: true });
        actor(kind);
        const from = c.from ?? 'stand';
        let f = 1;
        if (from !== 'stand')
          f = run('action.apply', { actor: 'Ann', clip: BEFORE[from], frame: 1 }).frame_end;
        const r = run('action.apply', { actor: 'Ann', clip: c.id, frame: f });
        expect(r.warnings, `${kind} ${c.id}`).toBeUndefined();
        expect(r.frame_end).toBeGreaterThan(r.frame_start);
        for (let i = 0; i <= 6; i++) {
          const at = f + ((r.frame_end - f) * i) / 6;
          const o = shown('Ann', at);
          for (const b of Object.values(o.pose!.bones))
            for (const v of [...b.rotation_euler, ...b.location]) expect(Number.isFinite(v)).toBe(true);
          const height = Number(object('Ann').custom_props.desk_height_m);
          for (const bone of ['head', 'hand.L', 'hand.R', 'foot.L', 'foot.R'])
            expect(head('Ann', bone, at)[2], `${kind} ${c.id} ${bone} ${at}`).toBeGreaterThan(-0.02 * height);
        }
      }
  }, 120_000);

  it('goes back to the pose before, and stays where the clip ends low', () => {
    actor('woman');
    run('desk.actor_pose', { actor: 'Ann', pose: 'stand', frame: 1 });
    const before = shown('Ann', 1).pose!.bones['upper_arm.R'].rotation_euler;
    const r = run('action.apply', { actor: 'Ann', clip: 'wave', frame: 10 });
    const up = head('Ann', 'hand.R', (r.frame_start + r.frame_end) / 2)[2];
    expect(up).toBeGreaterThan(head('Ann', 'upper_arm.R', 1)[2]);
    const after = shown('Ann', r.frame_end + 5).pose!.bones['upper_arm.R'].rotation_euler;
    after.forEach((v, i) => expect(v).toBeCloseTo(before[i], 2));
    const s = run('action.apply', { actor: 'Ann', clip: 'sit_down', frame: r.frame_end });
    expect(s.stands_at).toBeDefined();
    expect(head('Ann', 'hips', s.frame_end + 50)[2]).toBeLessThan(0.7 * head('Ann', 'hips', 1)[2]);
  });

  it('keeps standing feet where they stand', () => {
    actor('man');
    const r = run('action.apply', { actor: 'Ann', clip: 'listen', frame: 1 });
    const start = head('Ann', 'foot.L', 1);
    for (let f = 1; f <= r.frame_end; f += 7)
      expect(apart(head('Ann', 'foot.L', f), start)).toBeLessThan(0.02);
  });

  it('plays over a walk with the upper body alone, and says so when asked for the whole', () => {
    actor('man');
    run('desk.actor_move', {
      actor: 'Ann',
      points: [
        [0, 0, 0],
        [3, 0, 0],
      ],
      frame_start: 1,
    });
    const thigh = () => shown('Ann', 30).pose!.bones['thigh.L'].rotation_euler;
    const before = thigh();
    const r = run('action.apply', { actor: 'Ann', clip: 'wave', frame: 15 });
    expect(r.layer).toBe('upper');
    expect(thigh()).toEqual(before);
    expect(refused('action.apply', { actor: 'Ann', clip: 'nod', layer: 'lower' })).toMatch(/upper body/);
  });

  it('repeats loops without a seam, holds clips at their height, and mirrors', () => {
    actor('man');
    const strip = run('action.apply', { actor: 'Ann', clip: 'laugh', frame: 1, as: 'strip' });
    expect(strip.keys).toBe(0);
    expect(object('Ann').nla_tracks!.length).toBe(1);
    const idle = run('action.apply', { actor: 'Ann', clip: 'idle', frame: 100, repeat: 2, as: 'strip' });
    const one = (idle.frame_end - idle.frame_start) / 2;
    const [a, b] = [40, 40 + one].map((f) => shown('Ann', 100 + f).pose!.bones['chest'].rotation_euler);
    a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 4));

    doc = SceneDoc.create({ empty: true });
    actor('man');
    const plain = run('action.apply', { actor: 'Ann', clip: 'point', frame: 1 });
    const held = run('action.apply', { actor: 'Ann', clip: 'point', frame: 200, hold: 60, mirror: true });
    expect(held.frame_end - held.frame_start).toBe(plain.frame_end - plain.frame_start + 60);
    const right = head('Ann', 'hand.R', 1 + 40);
    const left = head('Ann', 'hand.L', 200 + 40);
    expect(left[0]).toBeCloseTo(-right[0], 1);
    expect(left[2]).toBeCloseTo(right[2], 1);
    expect(refused('action.apply', { actor: 'Ann', clip: 'nod', hold: 20 })).toMatch(/cannot be held/);
  });

  it('goes on round after round, also far beyond the first', () => {
    const knots = [
      { t: 0, v: 1, ease: 'smooth' as const },
      { t: 1, v: 2, ease: 'smooth' as const },
      { t: 2.5, v: 0, ease: 'smooth' as const },
    ];
    const value = (t: number) => {
      const s = spanAt(knots, t, 4)!;
      return between(s, s.a.v, s.b.v, s.c.v, s.d.v);
    };
    for (const t of [0.3, 1.7, 2.5, 3.9])
      for (const round of [1, 2, 7])
        expect(value(t + round * 4), `${t}, round ${round}`).toBeCloseTo(value(t), 9);
  });

  it('seats a child on a chair for adults: hips on it, feet hanging, and the arms alone act there', () => {
    actor('child');
    actor('adult', 'Bea');
    const sit = (who: string) =>
      run('action.apply', { actor: who, clip: 'sit_down', frame: 1, seat: 0.45 }).frame_end as number;
    const [child, adult] = [sit('Ann'), sit('Bea')];
    const knee = (who: string, f: number) => head(who, 'shin.L', f)[2];
    const foot = (who: string, f: number) => head(who, 'foot.L', f)[2];
    // the seat carries both: a thigh lies on it
    for (const [who, f] of [
      ['Ann', child],
      ['Bea', adult],
    ] as const) {
      expect(head(who, 'thigh.L', f)[2], who).toBeGreaterThan(0.45);
      expect(head(who, 'thigh.L', f)[2], who).toBeLessThan(0.62);
      expect(Math.abs(knee(who, f) - head(who, 'thigh.L', f)[2]), who).toBeLessThan(0.12);
    }
    // the adult's feet are on the floor, the child's hang under the knees
    expect(foot('Bea', adult)).toBeLessThan(0.14);
    expect(foot('Ann', child)).toBeGreaterThan(foot('Ann', 1) + 0.04);
    expect(foot('Ann', child)).toBeLessThan(knee('Ann', child) - 0.15);
    // a gesture leaves the legs where they are, though the hips are as high as when it stands
    const r = run('action.apply', { actor: 'Ann', clip: 'wave', frame: child + 5 });
    expect(r.layer).toBe('upper');
    expect(foot('Ann', (r.frame_start + r.frame_end) / 2)).toBeCloseTo(foot('Ann', child), 2);
  });

  it('is one undo step, gives the same keys each time, and touches no other object', () => {
    const make = () => {
      doc = SceneDoc.create({ empty: true });
      actor('man');
      actor('woman', 'Bea');
    };
    const curves = (n: string) =>
      doc
        .listFCurves(object(n).id)
        .map((c) => [c.path, c.index, c.keyframes.map((k) => [k.frame, k.value])])
        .sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1));
    make();
    run('action.apply', { actor: 'Ann', clip: 'cheer', frame: 5 });
    const once = curves('Ann');
    make();
    const undo = new Y.UndoManager(doc.sharedTypes(), {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    });
    const before = JSON.stringify(doc.toSnapshot());
    run('action.apply', { actor: 'Ann', clip: 'cheer', frame: 5 });
    expect(curves('Ann')).toEqual(once);
    expect(curves('Bea')).toEqual([]);
    undo.undo();
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  });

  it('says what to do when it refuses', () => {
    actor('man');
    expect(refused('action.apply', { actor: 'Ann', clip: 'weeping' })).toMatch(/cry.*action\.library/);
    expect(refused('action.apply', { actor: 'Ann', clip: 'idle', frame: 20, until: 10 })).toMatch(/'until'/);
    expect(refused('action.apply', { actor: 'Ann', clip: 'nod', travel: 2 })).toMatch(/stays where it is/);
    expect(refused('action.apply', { actor: 'Nobody', clip: 'nod' })).toMatch(/Nobody/);
    run('mesh.primitive_cube_add', { size: 1 });
    expect(refused('action.apply', { actor: 'Cube', clip: 'nod' })).toMatch(/Cube/);
  });

  it('is heard at the frames it returns and acts with a film figure’s face', () => {
    run('character.create', { preset: 'mila', name: 'Mila', location: [0, 0, 0] });
    const r = run('action.apply', { actor: 'Mila', clip: 'laugh', frame: 1 });
    expect(r.face).toBe(true);
    const still = run('action.apply', { actor: 'Mila', clip: 'clap', frame: 150, face: false });
    expect(still.face).toBe(false);
    expect(still.hits.length).toBeGreaterThan(1);
    for (const h of still.hits) expect(h.frame).toBeGreaterThanOrEqual(150);
    expect(libraryClip('clap')!.hits!.length).toBeGreaterThan(0);
  });
});

describe('animals', () => {
  it('act every clip, each foot on or over the ground', () => {
    for (const kind of ['dog', 'horse'])
      for (const c of ANIMAL_CLIPS) {
        doc = SceneDoc.create({ empty: true });
        actor(kind, 'Rex');
        let f = 1;
        if (c.from === 'sit') f = run('action.apply', { actor: 'Rex', clip: 'sit', frame: 1 }).frame_end;
        if (c.from === 'lie') f = run('action.apply', { actor: 'Rex', clip: 'lie', frame: 1 }).frame_end;
        const r = run('action.apply', { actor: 'Rex', clip: c.id, frame: f });
        expect(r.warnings).toBeUndefined();
        const h = Number(object('Rex').custom_props.desk_height_m);
        for (let i = 0; i <= 8; i++) {
          const at = f + ((r.frame_end - f) * i) / 8;
          for (const bone of ['foot.FL', 'foot.FR', 'foot.BL', 'foot.BR', 'head'])
            expect(head('Rex', bone, at)[2], `${kind} ${c.id} ${bone} ${at}`).toBeGreaterThan(-0.02 * h);
        }
      }
  }, 60_000);

  it('graze with the muzzle at the ground and wag while they walk', () => {
    actor('horse', 'Rex');
    const r = run('action.apply', { actor: 'Rex', clip: 'graze', frame: 1, until: 100 });
    expect(r.frame_end).toBe(100);
    expect(head('Rex', 'head', 50)[2]).toBeLessThan(0.5 * head('Rex', 'head', 1)[2]);
    doc = SceneDoc.create({ empty: true });
    actor('dog', 'Rex');
    run('desk.actor_move', {
      actor: 'Rex',
      points: [
        [0, 0, 0],
        [3, 0, 0],
      ],
      frame_start: 1,
      gait: 'walk',
    });
    expect(run('action.apply', { actor: 'Rex', clip: 'wag', frame: 10, until: 60 }).layer).toBe('upper');
    expect(refused('action.apply', { actor: 'Rex', clip: 'wave' })).toMatch(/for animals/);
    expect(refused('action.apply', { actor: 'Rex', clip: 'sit', as: 'strip' })).toMatch(/push_down/);
  });
});
