import { describe, expect, it, vi } from 'vitest';
import { multiply4 } from '../src/math/mat4';
import { SceneEvaluator } from '../src/eval/evaluate';
import { evaluateFCurve } from '../src/anim/fcurve';
import { requireActor } from '../src/desk/characters/rig';
import type { MeshData } from '../src/mesh/types';
import { scene } from './character-fixture';

/*
 * From one thing to the next: what a character does in a row goes without a limb that snaps round, a body that
 * flickers between two ways to solve it, or hands that lie in the cloth on their own lap.
 */

vi.setConfig({ testTimeout: 180_000 });

type Scene = ReturnType<typeof scene>;

function made(s: Scene, spec: Record<string, unknown>): { character: string; height: number } {
  const { character } = s.create(spec);
  return { character, height: requireActor(s.doc, character).height };
}

/** The largest change of speed of a bone from one frame to the next, in heights. */
function worstJolt(s: Scene, id: string, height: number, bones: readonly string[], from: number, to: number) {
  const ev = new SceneEvaluator(s.doc);
  const at: number[][][] = [];
  for (let f = from; f <= to; f++) {
    const o = ev.evaluate(f).byId.get(id)!;
    at.push(
      bones.map((b) => [...multiply4(o.worldMatrix, o.pose!.bones.get(b)!.matrix).slice(12, 15)] as number[]),
    );
  }
  let worst = { jolt: 0, bone: '', frame: 0 };
  for (let i = 2; i < at.length; i++)
    bones.forEach((bone, k) => {
      const d = [0, 1, 2].map((a) => at[i][k][a] - 2 * at[i - 1][k][a] + at[i - 2][k][a]);
      const jolt = Math.hypot(...d) / height;
      if (jolt > worst.jolt) worst = { jolt, bone, frame: from + i - 1 };
    });
  return worst;
}

const LIMBS = ['forearm.L', 'forearm.R', 'hand.L', 'hand.R', 'shin.L', 'shin.R', 'foot.L', 'foot.R'];

describe('what a character does one after the other', () => {
  it('goes down on its knees without a flicker, also on short legs', () => {
    for (const spec of [{ preset: 'otto' }, { preset: 'walter' }]) {
      const s = scene();
      const { character, height } = made(s, { name: 'A', ...spec });
      const r = s.run('action.apply', { actor: 'A', clip: 'kneel', frame: 1 });
      expect(worstJolt(s, character, height, LIMBS, 1, r.frame_end).jolt).toBeLessThan(0.13);
    }
  });

  it('comes out of a clip that swings an arm right round without turning it back', () => {
    const s = scene();
    const { character, height } = made(s, { name: 'A', preset: 'otto' });
    const first = s.run('action.apply', { actor: 'A', clip: 'throw', frame: 1 });
    const end = first.frame_end;
    const next = s.run('action.apply', { actor: 'A', clip: 'lie_down', frame: end });
    expect(next.frame_start).toBe(end);
    expect(worstJolt(s, character, height, ['hand.R', 'forearm.R'], end - 4, end + 12).jolt).toBeLessThan(
      0.06,
    );
  });

  it('puts such a clip between others: what comes after goes on from there', () => {
    const s = scene();
    const { character, height } = made(s, { name: 'A', preset: 'otto' });
    s.run('action.apply', { actor: 'A', clip: 'nod', frame: 1, layer: 'full' });
    const later = s.run('action.apply', { actor: 'A', clip: 'wave', frame: 130 });
    const arm = () =>
      s.doc
        .listFCurves(character)
        .filter((c) => c.path === 'pose.bones["upper_arm.R"].rotation_euler')
        .map((c) => evaluateFCurve(c, later.frame_start + 20)!);
    const before = arm();
    const r = s.run('action.apply', { actor: 'A', clip: 'throw', frame: 60 });
    expect(r.frame_end).toBeLessThan(130);
    expect(worstJolt(s, character, height, ['hand.R'], r.frame_end - 4, 134).jolt).toBeLessThan(0.06);
    // the same pose as before, whole turns apart
    arm().forEach((v, i) => {
      const turns = (v - before[i]) / (2 * Math.PI);
      expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-6);
    });
  });

  it('turns no forearm over from one frame to the next', () => {
    const s = scene();
    const { character } = s.create({ name: 'A', preset: 'otto' });
    let frame = 1;
    for (const clip of ['sit_down', 'stand_up', 'bow'])
      frame = s.run('action.apply', { actor: 'A', clip, frame }).frame_end;
    const ev = new SceneEvaluator(s.doc);
    let worst = 0;
    const last = new Map<string, number[]>();
    for (let f = 1; f <= frame; f++) {
      const pose = ev.evaluate(f).byId.get(character)!.pose!;
      for (const b of ['forearm.L', 'forearm.R', 'hand.L', 'hand.R']) {
        const m = pose.bones.get(b)!.matrix;
        const was = last.get(b);
        if (was) {
          const cos = m[0] * was[0] + m[1] * was[1] + m[2] * was[2];
          worst = Math.max(worst, Math.acos(Math.min(1, Math.max(-1, cos))));
        }
        last.set(b, [m[0], m[1], m[2]]);
      }
    }
    expect((worst * 180) / Math.PI).toBeLessThan(50);
  });
});

/** The highest place of a mesh over a point, in the mesh's own space. */
function topOver(m: MeshData, x: number, y: number): number {
  const p = m.positions;
  let top = -Infinity;
  for (const f of m.faces)
    for (let i = 1; i + 1 < f.length; i++) {
      const [a, b, c] = [f[0] * 3, f[i] * 3, f[i + 1] * 3];
      const side = (u: number, v: number) => (p[u] - x) * (p[v + 1] - y) - (p[u + 1] - y) * (p[v] - x);
      const [wa, wb, wc] = [side(b, c), side(c, a), side(a, b)];
      if (Math.min(wa, wb, wc) < 0 && Math.max(wa, wb, wc) > 0) continue;
      const sum = wa + wb + wc;
      if (sum) top = Math.max(top, (wa * p[a + 2] + wb * p[b + 2] + wc * p[c + 2]) / sum);
    }
  return top;
}

describe('sitting in a skirt or a coat', () => {
  it('lays the hands on the cloth, not into it, and keeps the cloth behind the legs off the seat', () => {
    for (const [clothes, name] of [
      [[{ item: 'raincoat' }], 'Raincoat'],
      [[{ item: 'skirt' }], 'Skirt'],
      [[{ item: 'dress' }], 'Dress'],
    ] as const) {
      const s = scene();
      const { character, height } = made(s, { name: 'A', kind: 'child', clothes });
      s.run('desk.actor_pose', { actor: 'A', pose: 'sit', frame: 1 });
      const ev = new SceneEvaluator(s.doc).evaluate(1);
      const cloth = ev.objects.find((o) => o.name === `A.${name}`)!.mesh!;
      const pose = ev.byId.get(character)!.pose!;
      for (const S of ['L', 'R']) {
        // the middle of the hand and the roots of the fingers
        const m = pose.bones.get(`hand.${S}`)!.matrix;
        for (const t of [0.035, 0.06]) {
          const [x, y, z] = [0, 1, 2].map((i) => m[12 + i] + m[4 + i] * t * height);
          const over = (z - topOver(cloth, x, y)) / height;
          expect(over, `${name} ${S} ${t}`).toBeGreaterThan(0.004);
          expect(over, `${name} ${S} ${t}`).toBeLessThan(0.037);
        }
      }
      // the thighs lie at the height of the hips: cloth hangs no deeper under them than a thigh is thick
      const hip = pose.bones.get('thigh.L')!.matrix[14];
      const knee = pose.bones.get('shin.L')!.matrix[13];
      const p = cloth.positions;
      let low = 0;
      for (let i = 0; i < p.length; i += 3)
        if (p[i + 1] > knee + 0.05 * height && p[i + 1] < 0) low = Math.max(low, hip - p[i + 2]);
      expect(low / height, name).toBeLessThan(0.13);
    }
  });

  it('drinks from the cup it holds, and carries it before the body again after that', () => {
    const s = scene();
    const { character, height } = made(s, { name: 'A', preset: 'otto' });
    s.run('mesh.primitive_cylinder_add', { radius: 0.035, depth: 0.09, location: [-0.2, -0.3, 0.05] });
    const cup = s.doc.findObjectByName('Cylinder')!.id;
    s.run('desk.actor_hold', { actor: 'A', prop: cup, frame: 10 });
    const r = s.run('action.apply', { actor: 'A', clip: 'drink', frame: 20.4 });
    const ev = new SceneEvaluator(s.doc);
    const gap = (f: number) => {
      const fs = ev.evaluate(f);
      const o = fs.byId.get(character)!;
      const head = multiply4(o.worldMatrix, o.pose!.bones.get('head')!.matrix);
      const c = fs.byId.get(cup)!.worldMatrix;
      return Math.hypot(c[12] - head[12], c[13] - head[13], c[14] - head[14]) / height;
    };
    expect(gap(Math.round((20 + r.frame_end) / 2))).toBeLessThan(0.26);
    expect(Math.abs(gap(r.frame_end + 10) - gap(15))).toBeLessThan(0.05);
  });
});
