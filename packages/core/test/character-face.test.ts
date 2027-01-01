import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { characterParts } from '../src/character/character';
import { FILM_FACE_PROP, faceEvents } from '../src/character/face-curves';
import { FACE_KEYS } from '../src/character/face-keys';
import { HEAD_SLOTS, faceMesh } from '../src/character/face';
import { bodyShape } from '../src/character/shape';
import { FACE_SHAPES, NOSES, resolveCharacter } from '../src/character/spec';
import { SceneDoc } from '../src/doc/scene-doc';
import { SceneEvaluator } from '../src/eval/evaluate';
import { FrameState } from '../src/eval/frame-state';
import type { Vec3 } from '../src/math/types';
import { createEditorState, createOperatorRegistry, type OperatorContext } from '../src/operators';

/*
 * Heads and what acts with them in a document: the mesh, its keys, looks, blinks, speech and idling.
 */

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

function scene(doc = SceneDoc.create({ empty: true })) {
  const reg = createOperatorRegistry();
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => {},
  };
  const run = (id: string, p: unknown = {}): any => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  return { doc, ctx, run };
}

type Scene = ReturnType<typeof scene>;

/** A scene with one character, made once and copied for each test. */
let plain: Uint8Array;
let ids: { character: string; head: string; mesh: string };
beforeAll(() => {
  const s = scene();
  const c = s.run('character.create', { preset: 'mila', detail: 0, location: [0, 0, 0] });
  const head = characterParts(s.doc, c.character).get('Head')!;
  ids = { character: c.character, head, mesh: s.doc.getObject(head)!.data! };
  plain = s.doc.encodeState();
});
const mila = (): Scene => scene(SceneDoc.fromUpdate(plain));

const undo = (doc: SceneDoc) =>
  new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set([doc.origin]), captureTimeout: 0 });
const curves = (doc: SceneDoc) =>
  [...doc.listFCurves(ids.character), ...doc.listFCurves(ids.mesh)]
    .map((c) => [c.path, c.index, c.keyframes, c.modifiers])
    .map((x) => JSON.stringify(x))
    .sort();
const forward = (doc: SceneDoc, bone: string, frame: number): Vec3 => {
  const m = new FrameState(doc, frame).boneMatrix(ids.character, bone)!.matrix;
  const l = Math.hypot(m[4], m[5], m[6]);
  return [m[4] / l, m[5] / l, m[6] / l];
};
const headPositions = (doc: SceneDoc, frame: number): Float32Array => {
  const o = new SceneEvaluator(doc).evaluate(frame).objects.find((x) => x.id === ids.head)!;
  return Float32Array.from(o.mesh!.positions);
};

describe('the head', () => {
  it('is one surface, open at the neck and the eyes, with finite places, for every shape and nose', () => {
    for (const [i, shape] of FACE_SHAPES.entries()) {
      const design = resolveCharacter({ detail: 0, face: { shape, nose: NOSES[i % NOSES.length] } });
      const f = faceMesh(bodyShape(design), 0.02);
      expect(f.surface.positions.every(Number.isFinite), shape).toBe(true);
      const edges = new Map<string, number>();
      for (const face of f.surface.faces)
        face.forEach((a, k) => {
          const b = face[(k + 1) % face.length];
          const key = `${a}>${b}`;
          edges.set(key, (edges.get(key) ?? 0) + 1);
        });
      expect(Math.max(...edges.values()), shape).toBe(1);
      expect(f.lids.L.length, shape).toBe(f.lids.R.length);
    }
  });

  it('has teeth that are white from the front and dark towards the tongue', () => {
    const { surface, info } = faceMesh(bodyShape(resolveCharacter({ detail: 0 })), 0.02);
    const P = surface.positions;
    const seen = { front: new Set<string>(), back: new Set<string>() };
    surface.faces.forEach((f, i) => {
      if (!f.every((v) => info.zone[v].startsWith('teeth'))) return;
      const [a, b, c] = f.map((v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
      const n = [0, 1, 2].map((k) => {
        const [p, q] = [(k + 1) % 3, (k + 2) % 3];
        return (b[p] - a[p]) * (c[q] - a[q]) - (b[q] - a[q]) * (c[p] - a[p]);
      });
      // the middle of the row, where the face looks along −Y
      const steep = n[1] / Math.hypot(...n);
      if (Math.abs(steep) > 0.9) seen[steep < 0 ? 'front' : 'back'].add(HEAD_SLOTS[surface.materials[i]]);
    });
    expect([...seen.front]).toEqual(['teeth']);
    expect([...seen.back]).toEqual(['mouth']);
  });

  it('has the shape keys the controls drive, at rest', () => {
    const { doc } = mila();
    const keys = doc.getShapeKeys(ids.mesh);
    const names = keys.map((k) => k.name);
    for (const k of FACE_KEYS) expect(names).toContain(k);
    expect(keys.every((k) => k.value === 0)).toBe(true);
  });
});

describe('character.expression and character.face_key', () => {
  it('key the head in one undo step, with the face at rest before and after', () => {
    const { doc, run } = mila();
    const before = curves(doc);
    const rest = headPositions(doc, 1);
    const u = undo(doc);
    const r = run('character.expression', {
      character: 'Mila',
      expression: 'laugh',
      frame: 20,
      hold: 20,
      out: 8,
    });
    expect(r).toMatchObject({ character: ids.character, expression: 'laugh', frame: 20 });
    expect(r.keys).toBeGreaterThan(20);
    expect(u.undoStack).toHaveLength(1);
    const far = (a: Float32Array, b: Float32Array) =>
      a.reduce((m, x, i) => Math.max(m, Math.abs(x - b[i])), 0);
    expect(far(headPositions(doc, 18), rest)).toBeLessThan(1e-6);
    expect(far(headPositions(doc, 34), rest)).toBeGreaterThan(0.02);
    expect(far(headPositions(doc, 80), rest)).toBeLessThan(1e-6);
    u.undo();
    expect(curves(doc)).toEqual(before);
    expect(faceEvents(doc.getObject(ids.character))).toEqual([]);
  });

  it('show the same on a frame come to cold as in passing', () => {
    const { doc, run } = mila();
    run('character.expression', { character: ids.character, expression: 'fear', frame: 5 });
    run('character.idle', { character: ids.character, from: 1, to: 60 });
    const played = new SceneEvaluator(doc);
    let last: Float32Array | null = null;
    for (let f = 1; f <= 30; f++)
      last = Float32Array.from(played.evaluate(f).objects.find((x) => x.id === ids.head)!.mesh!.positions);
    expect(headPositions(doc, 30)).toEqual(last);
  });

  it('replace what began at the same frame, and merge keys of the same frame', () => {
    const { doc, run } = mila();
    const character = ids.character;
    run('character.expression', { character, expression: 'joy', frame: 5 });
    run('character.expression', { character, expression: 'sad', frame: 5 });
    run('character.face_key', { character, controls: { 'smile.L': 0.5 }, frame: 30 });
    run('character.face_key', { character, controls: { jawOpen: 0.5 }, frame: 30 });
    const events = faceEvents(doc.getObject(character));
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ type: 'key', values: { 'smile.L': 0.5, jawOpen: 0.5 } });
  });

  it('leave a curve edited by hand alone, and say so', () => {
    const { doc, run } = mila();
    const character = ids.character;
    run('character.expression', { character, expression: 'joy', frame: 5 });
    const mine = doc.listFCurves(ids.mesh).find((c) => c.path.includes('mouthSmileLeft'))!;
    doc.setFCurve({ ...mine, keyframes: [{ frame: 1, value: 0.33, interpolation: 'LINEAR' }] });
    const r = run('character.expression', { character, expression: 'sad', frame: 40 });
    expect(r.warnings[0]).toContain('mouthSmileLeft');
    const now = doc.listFCurves(ids.mesh).find((c) => c.path.includes('mouthSmileLeft'))!;
    expect(now.keyframes).toHaveLength(1);
  });

  it('refuse what they do not know, in a sentence', () => {
    const { doc, run } = mila();
    const before = curves(doc);
    expect(() => run('character.face_key', { character: 'Mila', controls: { grin: 1 }, frame: 1 })).toThrow(
      /no control 'grin'.*smile/s,
    );
    expect(() => run('character.face_key', { character: 'Mila', controls: {}, frame: 1 })).toThrow(
      /at least one/,
    );
    expect(() => run('character.face_clear', { character: 'Mila' })).toThrow(/does nothing there/);
    run('desk.actor_add', { kind: 'adult', name: 'Dummy' });
    expect(() => run('character.expression', { character: 'Dummy', expression: 'joy' })).toThrow(
      /character\.dress/,
    );
    expect(curves(doc)).toEqual(before);
  });

  it('go again with face_clear, all or some', () => {
    const { doc, run } = mila();
    const character = ids.character;
    run('character.expression', { character, expression: 'joy', frame: 5 });
    run('character.blink', { character, frames: [30, 60] });
    expect(run('character.face_clear', { character, kinds: ['blink'], from: 50 }).removed).toBe(1);
    expect(faceEvents(doc.getObject(character))).toHaveLength(2);
    run('character.face_clear', { character });
    expect(doc.listFCurves(ids.mesh)).toHaveLength(0);
    expect(doc.getObject(character)!.custom_props).not.toHaveProperty(FILM_FACE_PROP);
  });

  it('follow the head when the character changes', () => {
    const { doc, run } = mila();
    const character = ids.character;
    run('character.face_key', { character, controls: { jawSide: 1 }, frame: 5 });
    const most = () =>
      Math.max(
        ...doc
          .listFCurves(character)
          .find((c) => c.path.includes('jaw'))!
          .keyframes.map((k) => k.value),
      );
    const was = most();
    run('character.update', { character, height: 1.9, kind: 'adult' });
    expect(most()).toBeGreaterThan(1.1 * was);
    expect(doc.listFCurves(ids.mesh).length + doc.listFCurves(character).length).toBeGreaterThan(0);
  });
});

describe('character.blink', () => {
  it('shuts the eyes: the lids meet, and open again', () => {
    const { doc, run } = mila();
    run('character.blink', { character: 'Mila', frame: 20 });
    const lid = (f: number) => new FrameState(doc, f).boneMatrix(ids.character, 'lid_upper.L')!.matrix[6];
    expect(lid(20)).toBeLessThan(lid(10) - 0.3);
    expect(lid(30)).toBeCloseTo(lid(10), 6);
    expect(lid(19)).toBeLessThan(lid(18));
  });
});

describe('character.look_at', () => {
  const degrees = (a: Vec3, b: Vec3) =>
    (Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI;

  it('turns the eyes first, then the head, and the lids with the eyes', () => {
    const { doc, run } = mila();
    const u = undo(doc);
    run('character.look_at', { character: 'Mila', point: [1.2, -2, 0.2], from: 10, blink: false });
    expect(u.undoStack).toHaveLength(1);
    const eye0 = forward(doc, 'eye.L', 9);
    const head0 = forward(doc, 'jaw', 9);
    expect(degrees(eye0, forward(doc, 'eye.L', 12))).toBeGreaterThan(20);
    expect(degrees(head0, forward(doc, 'jaw', 12))).toBeLessThan(1);
    expect(degrees(head0, forward(doc, 'jaw', 30))).toBeGreaterThan(15);
    // both eyes are on the point
    for (const S of ['L', 'R']) {
      const m = new FrameState(doc, 40).boneMatrix(ids.character, `eye.${S}`)!.matrix;
      const d = [1.2 - m[12], -2 - m[13], 0.2 - m[14]];
      const l = Math.hypot(...d);
      expect(degrees(forward(doc, `eye.${S}`, 40), d.map((x) => x / l) as Vec3)).toBeLessThan(2);
    }
    // looking down lowers the lids
    expect(forward(doc, 'lid_upper.L', 12)[2]).toBeLessThan(forward(doc, 'lid_upper.L', 9)[2] - 0.05);
  });

  it('goes back at `to`, and one point has one empty', () => {
    const { doc, run } = mila();
    const point = [1, -2, 1];
    run('character.look_at', { character: 'Mila', point, from: 10, to: 40 });
    run('character.look_at', { character: 'Mila', point, from: 80, head: false });
    expect(doc.listObjects().filter((o) => o.type === 'EMPTY')).toHaveLength(1);
    expect(degrees(forward(doc, 'eye.L', 9), forward(doc, 'eye.L', 70))).toBeLessThan(0.5);
    expect(degrees(forward(doc, 'eye.L', 9), forward(doc, 'eye.L', 90))).toBeGreaterThan(10);
    expect(degrees(forward(doc, 'jaw', 9), forward(doc, 'jaw', 90))).toBeLessThan(0.5);
  });

  it('gives the head a share of the way, and the eyes the rest', () => {
    const point: Vec3 = [0, -4, 4.6];
    const pitch = (head: boolean | number) => {
      const { doc, run } = mila();
      run('character.look_at', { character: 'Mila', point, from: 10, head, blink: false });
      const m = new FrameState(doc, 40).boneMatrix(ids.character, 'eye.L')!.matrix;
      const d = [0, 1, 2].map((i) => point[i] - m[12 + i]);
      const l = Math.hypot(...d);
      return {
        head: degrees(forward(doc, 'jaw', 9), forward(doc, 'jaw', 40)),
        off: degrees(forward(doc, 'eye.L', 40), d.map((x) => x / l) as Vec3),
      };
    };
    const [all, most, none] = [true, 0.75, 0].map(pitch);
    expect(all.head).toBeGreaterThan(35);
    expect(most.head / all.head).toBeCloseTo(0.75, 1);
    expect(none.head).toBeLessThan(1);
    // and still looks there
    expect(most.off).toBeLessThan(2);
  });

  it('follows the light of a swarm, also when the swarm gets another way', () => {
    const { doc, run } = mila();
    const fly = (from: Vec3, to: Vec3) => ({
      path: [
        { frame: 1, at: from, form: 'FILL', radius: 0, until: 30 },
        { frame: 60, at: to, form: 'FILL', radius: 0 },
      ],
    });
    const s = run('fx.swarm', { count: 1, wander: 0, ...fly([0.7, -1.5, 0.7], [-0.7, -1.5, 1.6]) });
    const look = { character: 'Mila', target: s.swarm, from: 5, blink: false };
    expect(run('character.look_at', look).target.id).toBe(s.lights[0]);
    const off = (frame: number) => {
      const fs = new FrameState(doc, frame);
      const [eye, lamp] = [fs.boneMatrix(ids.character, 'eye.L')!.matrix, fs.world(s.lights[0])!];
      const d = [0, 1, 2].map((k) => lamp[12 + k] - eye[12 + k]);
      const l = Math.hypot(...d);
      return degrees(forward(doc, 'eye.L', frame), d.map((x) => x / l) as Vec3);
    };
    for (const frame of [25, 45, 70]) expect(off(frame)).toBeLessThan(2);
    run('fx.swarm', { swarm: s.swarm, ...fly([-0.6, -1.4, 0.8], [0.8, -1.4, 1.5]) });
    for (const frame of [25, 45, 70]) expect(off(frame)).toBeLessThan(2);
    run('fx.swarm', { swarm: s.swarm, lamps: 0 });
    expect(run('character.look_at', look).warnings.join()).toMatch(/no lamp for the eyes to follow/);
  });

  it('never turns the eyes out of the head', () => {
    const { doc, run } = mila();
    run('character.look_at', { character: 'Mila', point: [0.5, 3, 1], from: 10, head: false });
    expect(degrees(forward(doc, 'eye.L', 9), forward(doc, 'eye.L', 30))).toBeLessThan(46);
  });

  it('turns no head round like an owl: face and eyes stop, and it says that the body has to turn', () => {
    const { doc, run } = mila();
    const face = (f: number): Vec3 => {
      const m = new FrameState(doc, f).boneMatrix(ids.character, 'head')!.matrix;
      return [m[8], m[9], m[10]];
    };
    const ahead = face(1);
    const side = run('character.look_at', { character: 'Mila', point: [3, -0.3, 1], from: 10 });
    expect(side.warnings).toBeUndefined();
    expect(degrees(ahead, face(30))).toBeGreaterThan(75);
    const r = run('character.look_at', { character: 'Mila', point: [0.3, 3, 1], from: 50 });
    expect(r.warnings.join()).toMatch(/17\d° round .* stops at 110°.*desk\.actor_face/);
    const turned = degrees(ahead, face(70));
    expect(turned).toBeGreaterThan(95);
    expect(turned).toBeLessThan(118);
  });

  it('refuses two targets, itself, nothing to turn and a camera there is none of', () => {
    const { run } = mila();
    const look = (p: object) => () => run('character.look_at', { character: 'Mila', from: 1, ...p });
    expect(look({ point: [0, 0, 0], camera: true })).toThrow(/one of/);
    expect(look({ target: 'Mila' })).toThrow(/itself/);
    expect(look({ target: 'Nobody' })).toThrow(/no object 'Nobody'/);
    expect(look({ point: [0, 0, 0], eyes: false, head: false })).toThrow(/eyes.*head/);
    expect(look({ camera: true })).toThrow(/camera/i);
    expect(look({ to: 20 })).toThrow(/ends a look/);
    expect(look({ point: [0, 0, 0], to: 0 })).toThrow(/after 'from'/);
  });
});

describe('character.idle', () => {
  it('moves head, chest and eyes a little and repeats itself for the same seed', () => {
    const a = mila();
    const b = mila();
    for (const s of [a, b]) s.run('character.idle', { character: 'Mila', from: 1, to: 200 });
    expect(curves(a.doc)).toEqual(curves(b.doc));
    let most = 0;
    for (let f = 1; f <= 200; f += 7) {
      const [p, q] = [forward(a.doc, 'jaw', 1), forward(a.doc, 'jaw', f)];
      most = Math.max(most, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
    }
    expect(most).toBeGreaterThan(0.005);
    expect(most).toBeLessThan(0.15);
  });

  it('is replaced, not piled up, and leaves other shakes alone', () => {
    const { doc, run } = mila();
    const idle = { character: 'Mila', from: 1, to: 100 };
    run('anim.noise', { objects: [ids.character], preset: 'alive', from: 1, to: 100 });
    const mods = () => doc.listFCurves(ids.character).reduce((n, c) => n + (c.modifiers?.length ?? 0), 0);
    const shaken = mods();
    run('character.idle', idle);
    const once = mods();
    expect(once).toBeGreaterThan(shaken);
    run('character.idle', { ...idle, seed: 4 });
    expect(mods()).toBe(once);
    run('character.idle', { ...idle, sway: 0 });
    expect(mods()).toBe(shaken);
    expect(faceEvents(doc.getObject(ids.character))).toHaveLength(1);
  });

  it('refuses a stretch that ends before it begins or never', () => {
    const { run } = mila();
    expect(() => run('character.idle', { character: 'Mila', from: 9, to: 9 })).toThrow(/after 'from'/);
    expect(() => run('character.idle', { character: 'Mila', from: 1, to: 9_000_000 })).toThrow(
      /shorter stretch/,
    );
  });
});

describe('character.lipsync', () => {
  const cues = [
    { time: 0, viseme: 'MBP', strength: 1 },
    { time: 0.25, viseme: 'AI', strength: 1 },
    { time: 0.75, viseme: 'MBP', strength: 1 },
    { time: 1, viseme: 'O', strength: 0.9 },
    { time: 1.4, viseme: 'REST', strength: 1 },
  ];
  const withSound = (s: Scene) =>
    s.doc.addSound({
      name: 'Line 1',
      source: 'RECIPE',
      recipe: null,
      duration: 1.5,
      speech: { speaker: 'Mila', text: 'Mama, oh', cues, words: [] },
    } as never);
  const jaw = (doc: SceneDoc, f: number) => forward(doc, 'jaw', f)[2];

  it('moves the mouth to the cues of a sound, ahead of it, and replaces what was said there', () => {
    const s = mila();
    withSound(s);
    const { fps } = s.doc.getScene();
    const u = undo(s.doc);
    const r = s.run('character.lipsync', { character: 'Mila', sound: 'Line 1', frame: 100, lead: 2 });
    expect(u.undoStack).toHaveLength(1);
    expect(r.lines[0].from).toBe(98);
    const rest = jaw(s.doc, 50);
    expect(jaw(s.doc, 98 + 0.25 * fps)).toBeLessThan(rest - 0.1);
    expect(jaw(s.doc, 98 + 0.75 * fps)).toBeCloseTo(rest, 3);
    expect(jaw(s.doc, 200)).toBeCloseTo(rest, 5);
    s.run('character.lipsync', { character: 'Mila', text: 'Yes!', frame: 110 });
    expect(faceEvents(s.doc.getObject(ids.character))).toHaveLength(1);
  });

  it('puts the mouth where the film shows it over a strip', () => {
    const s = mila();
    const sound = withSound(s);
    const { fps } = s.doc.getScene();
    const shot = (name: string, a: number, b: number) =>
      s.run('desk.shot_add', { name, frame_start: a, frame_end: b });
    const cut = Math.round(0.9 * fps);
    shot('A', 101, 100 + cut);
    shot('B', 501, 600);
    s.doc.addStrip({ type: 'SOUND', name: 'Mila says', sound, frame_start: 0, channel: 1 } as never);
    const r = s.run('character.lipsync', { character: 'Mila', strip: 'Mila says', lead: 0 });
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0].from).toBe(101);
    // the o is heard after the cut: it is on the pictures of the second shot
    expect(r.lines[1].from).toBe(Math.round(501 + fps - cut));
  });

  it('refuses no words, a silent sound, two sources', () => {
    const s = mila();
    s.doc.addSound({ name: 'Rain', source: 'RECIPE', recipe: null, duration: 3, speech: null } as never);
    const say = (p: object) => () => s.run('character.lipsync', { character: 'Mila', ...p });
    expect(say({})).toThrow(/'sound', 'strip' and 'text'/);
    expect(say({ sound: 'Rain', text: 'x' })).toThrow(/one of/);
    expect(say({ sound: 'Rain', frame: 1 })).toThrow(/'text' instead/);
    expect(say({ sound: 'Song' })).toThrow(/Sounds: Rain/);
    expect(say({ strip: 'Nope' })).toThrow(/no sound strip/);
    expect(say({ text: '?!', frame: 1 })).toThrow(/no letters/);
  });
});
