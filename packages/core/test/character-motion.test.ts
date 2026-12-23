import { describe, expect, it, vi } from 'vitest';
import { createCharacter } from '../src/character/character';
import type { CharacterSpec } from '../src/character/spec';
import { HUMAN_POSES, applyPose, createActor, moveAlongPath } from '../src/desk/characters';
import { SceneDoc } from '../src/doc/scene-doc';
import { SceneEvaluator } from '../src/eval/evaluate';
import { FrameState } from '../src/eval/frame-state';
import type { MeshData } from '../src/mesh/types';

/*
 * Film characters in motion: every built-in pose and the gaits keep the skin whole (no face turns
 * inside out over its neighbours, none collapses or is torn), the limbs keep their thickness, the feet
 * stay on the ground, a frame is the same whether it is played or jumped to.
 */

vi.setConfig({ testTimeout: 120_000 });

type Posed = Map<string, MeshData>;

/** The meshes of a scene at a frame, by the name of their object. */
function meshesAt(ev: SceneEvaluator, frame: number): Posed {
  const out: Posed = new Map();
  for (const o of ev.evaluate(frame).objects)
    if (o.type === 'MESH' && o.mesh) out.set(o.name, o.mesh as MeshData);
  return out;
}

function faceArea(m: MeshData, f: readonly number[]): number {
  const p = m.positions;
  let [x, y, z] = [0, 0, 0];
  for (let i = 0; i < f.length; i++) {
    const [a, b] = [f[i] * 3, f[(i + 1) % f.length] * 3];
    x += p[a + 1] * p[b + 2] - p[a + 2] * p[b + 1];
    y += p[a + 2] * p[b] - p[a] * p[b + 2];
    z += p[a] * p[b + 1] - p[a + 1] * p[b];
  }
  return Math.hypot(x, y, z) / 2;
}

/** Volume inside a mesh (open edges closed to the origin of its first vertex). */
function volume(m: MeshData): number {
  const p = m.positions;
  let v = 0;
  for (const f of m.faces)
    for (let i = 1; i + 1 < f.length; i++) {
      const [a, b, c] = [f[0] * 3, f[i] * 3, f[i + 1] * 3];
      v +=
        p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) +
        p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
  return v / 6;
}

const make = (spec: CharacterSpec = {}) => {
  const doc = SceneDoc.create({ empty: true });
  const id = createCharacter(doc, { detail: 0, ...spec }, { location: [0, 0, 0] }).character;
  return { doc, id };
};

describe('every built-in pose', () => {
  it('keeps the skin and the clothes whole', () => {
    const { doc, id } = make({ clothes: [] });
    const dressed = make();
    for (const s of [{ doc, id }, dressed]) {
      const rest = meshesAt(new SceneEvaluator(s.doc), 1);
      const areas = new Map([...rest].map(([n, m]) => [n, m.faces.map((f) => faceArea(m, f))]));
      HUMAN_POSES.forEach((pose, i) => applyPose(s.doc, s.id, pose, { frame: 10 + 20 * i, blend_frames: 0 }));
      const ev = new SceneEvaluator(s.doc);
      HUMAN_POSES.forEach((pose, i) => {
        for (const [name, m] of meshesAt(ev, 10 + 20 * i)) {
          const was = areas.get(name)!;
          let [bad, total] = [0, 0];
          m.faces.forEach((f, k) => {
            const r = faceArea(m, f) / Math.max(1e-12, was[k]);
            total += was[k];
            if (r < 0.06 || r > 6) bad += was[k];
          });
          expect(m.positions.every(Number.isFinite), `${pose}: ${name}`).toBe(true);
          expect(bad / total, `${pose}: torn or collapsed share of ${name}`).toBeLessThan(0.02);
        }
      });
    }
  });

  it('keeps the volume of the body', () => {
    const { doc, id } = make({ clothes: [] });
    const v0 = volume(meshesAt(new SceneEvaluator(doc), 1).get('Adult.Body')!);
    for (const [i, pose] of (['sit', 'crouch', 'arms_crossed', 'run', 'wave', 'kneel'] as const).entries())
      applyPose(doc, id, pose, { frame: 10 + 20 * i, blend_frames: 0 });
    const ev = new SceneEvaluator(doc);
    for (let i = 0; i < 6; i++) {
      const v = volume(meshesAt(ev, 10 + 20 * i).get('Adult.Body')!);
      expect(v / v0, `pose ${i}`).toBeGreaterThan(0.85);
      expect(v / v0, `pose ${i}`).toBeLessThan(1.2);
    }
  });
});

describe('a walk', () => {
  it('keeps the soles on the ground, the standing foot in its place, whoever walks', () => {
    for (const spec of [{ kind: 'adult' }, { kind: 'child', build: { legs: -0.6 } }] as CharacterSpec[]) {
      const { doc, id } = make(spec);
      const r = moveAlongPath(doc, id, [[0, -5, 0]], { frame_start: 1, gait: 'walk' });
      const ev = new SceneEvaluator(doc);
      const mid = Math.round(r.frame_end / 2);
      let slides = 0;
      let last: [number, number, number][] | null = null;
      for (let f = mid; f < mid + 24; f++) {
        const shoes = [...meshesAt(ev, f)].find(([n]) => /Sneakers/.test(n))![1].positions;
        let low = Infinity;
        for (let v = 2; v < shoes.length; v += 3) low = Math.min(low, shoes[v]);
        expect(Math.abs(low), `${spec.kind} frame ${f}`).toBeLessThan(0.02);
        const fs = new FrameState(doc, f);
        const feet = (['L', 'R'] as const).map((s) => {
          const m = fs.boneMatrix(id, `toe.${s}`)!.matrix;
          return [m[12], m[13], m[14]] as [number, number, number];
        });
        if (last) {
          // one of the feet stands still from frame to frame
          const moved = feet.map((p, i) => Math.hypot(p[0] - last![i][0], p[1] - last![i][1]));
          if (Math.min(...moved) > 0.02) slides++;
        }
        last = feet;
      }
      expect(slides, `${spec.kind}: frames on which both feet slide`).toBeLessThan(3);
    }
  });

  it('is the same frame played or jumped to, and evaluating changes nothing', () => {
    const { doc, id } = make();
    moveAlongPath(doc, id, [[1, -4, 0]], { frame_start: 1 });
    const before = JSON.stringify(doc.toSnapshot().objects);
    const played = new SceneEvaluator(doc);
    let a: Posed = new Map();
    for (let f = 1; f <= 30; f++) a = meshesAt(played, f);
    const b = meshesAt(new SceneEvaluator(doc), 30);
    for (const [name, m] of a) expect(Array.from(m.positions)).toEqual(Array.from(b.get(name)!.positions));
    expect(JSON.stringify(doc.toSnapshot().objects)).toBe(before);
  });
});

describe('mannequins', () => {
  it('pose as before beside a character: no bones or constraints of a character on them', () => {
    const { doc } = make();
    const m = createActor(doc, { kind: 'adult', location: [2, 0, 0], name: 'Stand-in' }).actor;
    applyPose(doc, m, 'arms_crossed', { frame: 10 });
    const o = doc.getObject(m)!;
    expect(doc.getArmature(o.data!)!.bones).toHaveLength(22);
    expect(Object.keys(o.pose.bones).some((b) => /index|elbow|knee/.test(b))).toBe(false);
    expect(Object.values(o.pose.bones).every((b) => !b.constraints?.length)).toBe(true);
  });
});
