import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import * as THREE from 'three';
import {
  fixesOf,
  movedMeshes,
  partName,
  SceneDoc,
  SceneEvaluator,
  transformPoint3,
  vertexAdjacency,
  type MeshData,
  type PoseFix,
  type Vec3,
} from '@3d-editor/core';
import { session as sessionSignal, toasts } from '../src/app/store';
import { backgroundRun, type BackgroundRun } from '../src/editor/background/run';
import { runResult } from '../src/editor/editor';
import type { ProjectSession } from '../src/project/session';
import { FixBrush, inSpaceOf, partAtHand, partsSeen } from '../src/stage/fix-brush';
import { PosePanel } from '../src/stage/PosePanel';
import { poseStateOf } from '../src/stage/pose-state';
import { chosenFix } from '../src/ui/time/fixes';
import { filmSession } from './film-session';
import { frontView } from './hand-engine';

/* Corrections of a surface by hand (docs/film-interface.md, "Surfaces by hand"). */

let girl: Uint8Array;
let s: ProjectSession;
let mira: string;
const op = <T,>(id: string, params: Record<string, unknown>): T => {
  const r = runResult(id, params, 'test');
  if (!r?.ok) throw new Error(`${id}: ${JSON.stringify(r)}`);
  return r.result as T;
};
const fixes = (): readonly PoseFix[] => fixesOf(s.doc.getObject(mira));
const part = (name: string) => movedMeshes(s.doc, mira).find((o) => partName(o) === name)!;
const get = (id: string) => screen.getByTestId(id);
const click = (id: string) => act(() => get(id).click());

/** A girl in a raincoat who kneels, so that her knee comes through it. */
beforeAll(() => {
  s = filmSession();
  sessionSignal.value = s;
  op('character.create', { preset: 'mira', name: 'Mira', detail: 0, location: [0, 0, 0] });
  op('desk.actor_pose', { actor: 'Mira', pose: 'kneel', frame: 1 });
  op('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48, solve: false });
  op('desk.shot_add', { name: 'B', frame_start: 49, frame_end: 96, solve: false });
  girl = s.doc.encodeState();
}, 120_000);

beforeEach(() => {
  s = filmSession(SceneDoc.fromUpdate(girl));
  sessionSignal.value = s;
  toasts.value = [];
  mira = s.doc.resolveObject('Mira')!.id;
  s.state.selectedIds = [mira];
  s.state.activeId = mira;
  s.state.mode = 'POSE';
  s.state.frame = 24;
});
afterEach(() => {
  cleanup();
  sessionSignal.value = null;
});

/** Where the vertices of the coat are in the world: as it is stored, or as the first stroke on it showed it. */
function coat(frame: number, tried?: MeshData | null): Vec3[] {
  const o = part('Raincoat');
  const shown = tried && {
    meshOverrides: new Map([[o.id, tried]]),
    preview: { fixes: new Map([[mira, []]]) },
  };
  const ev = new SceneEvaluator(s.doc).evaluate(frame, { only: new Set([o.id]), ...shown }).byId.get(o.id)!;
  const p = ev.mesh!.positions;
  return Array.from({ length: p.length / 3 }, (_, v) =>
    transformPoint3(ev.worldMatrix, [p[3 * v], p[3 * v + 1], p[3 * v + 2]]),
  );
}
const ways = (now: Vec3[], was: Vec3[]) => now.map((p, v) => p.map((x, k) => x - was[v][k]) as Vec3);
const far = (v: Vec3) => Math.hypot(...v);

/** The brush over a viewport that looks at her from the front, 100 pixels a metre. */
function atWork() {
  const tried: (MeshData | null)[] = [];
  const bones: boolean[] = [];
  const view = frontView();
  const shown = () => new SceneEvaluator(s.doc).evaluate(s.state.frame, {});
  const engine = Object.assign(view, {
    ev: shown(),
    setMeshOverride: (_id: string, mesh: MeshData | null) => void tried.push(mesh),
    showBones: (on: boolean) => void bones.push(on),
    viewPlanePoint: (x: number, y: number, through: THREE.Vector3) => {
      const { ray } = view.rayAt(x, y);
      return ray.at((through.y - ray.origin.y) / ray.direction.y, new THREE.Vector3());
    },
  });
  const host = document.createElement('div');
  const brush = new FixBrush(engine, s, host);
  const none = { shift: false, ctrl: false, eraser: false };
  return {
    brush,
    bones,
    /** Where the ring lies when the pointer is at a place of the picture. */
    ring([x, y]: number[]): string | undefined {
      const canvas = host.querySelector('canvas')!;
      canvas.getContext = (() => new Proxy({}, { get: () => () => {}, set: () => true })) as never;
      brush.hover({ x, y } as never);
      for (const draw of engine.onAfterRender) draw();
      return canvas.dataset.over;
    },
    /** An object is what is seen under the pointer, so far along y. */
    standing(name: string, y: number) {
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(4, 4).rotateX(Math.PI / 2),
        new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
      );
      mesh.userData.objectId = s.doc.resolveObject(name)!.id;
      mesh.position.y = y;
      mesh.updateMatrixWorld(true);
      (engine as unknown as { objects: unknown }).objects = { pickables: () => [mesh] };
    },
    /** What the viewport was shown of the strokes, the last one last; null: what is stored again. */
    tried,
    /** A stroke through places of the picture. */
    stroke(way: [number, number][], keys: Partial<typeof none> = {}, cancel = false) {
      const [first, ...more] = way.map(([x, y]) => ({ x, y, pressure: 1 }));
      engine.ev = shown();
      const on = brush.press(first, { ...none, ...keys });
      if (on) {
        if (more.length) brush.move(more);
        brush.release(cancel);
      }
      return on;
    },
  };
}
/** The front of the coat, half a metre up. */
const FRONT: [number, number] = [200, 250];

describe('the part whose surface is worked on', () => {
  it('is the garment worn over the others, until another one is chosen', () => {
    expect(partsSeen(s, mira, 24).map(partName)[0]).toBe('Raincoat');
    expect(partsSeen(s, mira, 24).length).toBe(movedMeshes(s.doc, mira).filter((o) => !o.hide_render).length);
    render(<PosePanel s={s} />);
    expect((get('fix-part') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Raincoat');
    act(() => void fireEvent.change(get('fix-part'), { target: { value: part('Trousers').id } }));
    expect(partName(partAtHand(s, mira, 24)!)).toBe('Trousers');
    // what is not seen cannot be worked on
    act(() => s.doc.updateObject(part('Trousers').id, { hide_render: true }));
    expect(partName(partAtHand(s, mira, 24)!)).toBe('Raincoat');
  });

  it('is laid over what comes through it, and laid anew when it is asked for again', async () => {
    render(<PosePanel s={s} />);
    const was = coat(24);
    click('fix-lay');
    await vi.waitFor(() => expect(fixes()).toHaveLength(1), 60_000);
    await vi.waitFor(() => expect(backgroundRun.value).toBeNull());
    expect(fixes()[0]).toMatchObject({ name: 'Raincoat', from: 1, until: 48 });
    expect(chosenFix(s).value).toEqual({ arm: mira, name: 'Raincoat' });
    expect(Math.max(...ways(coat(24), was).map(far))).toBeGreaterThan(0.005);
    expect(toasts.value.at(-1)?.message).toMatch(
      /^Raincoat lies over it in frames 1 to 48: up to [\d.]+ cm came through$/,
    );
    expect(get('fix-chosen').textContent).toContain('About Raincoat');
    const again = async () => {
      click('fix-lay');
      await vi.waitFor(() => expect(backgroundRun.value).not.toBeNull());
      await vi.waitFor(() => expect(backgroundRun.value).toBeNull(), 60_000);
    };
    await again();
    expect(fixes()).toHaveLength(1);
    // what was done by hand to it is not lost: it is laid over that, in a correction of its own
    act(() => {
      const more = { object: 'Mira', part: 'Raincoat', name: 'Raincoat', frame: 24 };
      op('anim.fix_surface', { ...more, at: ['elbow.L'], radius: 0.08, push: 0.03 });
    });
    const arm = ways(coat(24), was).map(far);
    const sleeve = arm.indexOf(Math.max(...arm));
    await again();
    expect(ways(coat(24), was).map(far)[sleeve]).toBeGreaterThan(0.8 * arm[sleeve]);
  }, 120_000);
});

describe('a brush on the surface', () => {
  it('pushes out what is drawn on, for the frames of the shot, just as it was seen while drawing', () => {
    const was = coat(24);
    const next = coat(60);
    const { brush, stroke, tried } = atWork();
    poseStateOf(s).brush.value = 'PUSH';
    poseStateOf(s).brushSize.value = 10;
    expect(stroke([FRONT, [203, 250], [206, 250]])).toBe(true);
    expect(tried.at(-1)).toBeNull();
    const seen = coat(24, tried.at(-2));
    expect(fixes()).toHaveLength(1);
    expect(fixes()[0]).toMatchObject({ name: 'Raincoat', from: 1, until: 48, ease_in: 0, ease_out: 0 });
    const by = ways(coat(24), was);
    // half the strength, of 0.4 of a radius of 10 cm
    expect(Math.max(...by.map(far))).toBeGreaterThan(0.018);
    expect(Math.max(...by.map(far))).toBeLessThan(0.0201);
    // towards us, who stand in front of her
    const most = by.filter((x) => far(x) > 0.015);
    expect(most.filter((x) => x[1] < -0.01).length).toBeGreaterThan(0.9 * most.length);
    expect(Math.max(...ways(coat(24), seen).map(far))).toBeLessThan(0.0005);
    expect(Math.max(...ways(coat(60), next).map(far))).toBe(0);
    // the next stroke goes into the same one, Ctrl pushes back in
    expect(stroke([FRONT, [203, 250], [206, 250]], { ctrl: true })).toBe(true);
    expect(fixes()).toHaveLength(1);
    const left = ways(coat(24), was).map(far);
    expect(left.reduce((a, b) => a + b)).toBeLessThan(0.35 * by.map(far).reduce((a, b) => a + b));
    brush.dispose();
  }, 60_000);

  it('takes the surface along with the pointer, and evens it out', () => {
    const was = coat(24);
    const { brush, stroke } = atWork();
    poseStateOf(s).brush.value = 'GRAB';
    poseStateOf(s).brushSize.value = 14;
    expect(stroke([FRONT, [215, 250], [230, 240]])).toBe(true);
    const by = ways(coat(24), was);
    const most = by.reduce((a, b) => (far(b) > far(a) ? b : a));
    // 30 pixels to the side and 10 up
    expect(most[0]).toBeCloseTo(0.3, 1);
    expect(most[2]).toBeCloseTo(0.1, 1);
    expect(Math.abs(most[1])).toBeLessThan(0.02);
    // (by how much each place stands out of what is beside it, where the surface was moved)
    const beside = vertexAdjacency(s.doc.getMesh(part('Raincoat').data!)!);
    const rough = (at: Vec3[]) =>
      by.reduce((sum, moved, v) => {
        if (far(moved) < 0.01) return sum;
        const mean = [0, 1, 2].map((k) => beside[v].reduce((t, u) => t + at[u][k], 0) / beside[v].length);
        return sum + Math.hypot(...mean.map((x, k) => x - at[v][k]));
      }, 0);
    const before = rough(coat(24));
    poseStateOf(s).brushSize.value = 40;
    poseStateOf(s).brushStrength.value = 1;
    expect(stroke([FRONT, [215, 250], [230, 240]], { shift: true })).toBe(true);
    expect(rough(coat(24))).toBeLessThan(0.85 * before);
    brush.dispose();
  }, 60_000);

  it('leaves nothing of a stroke that is taken back, and turns the view beside the figure', () => {
    const was = coat(24);
    const { brush, stroke, tried } = atWork();
    poseStateOf(s).brush.value = 'PUSH';
    expect(stroke([FRONT, [220, 250]], {}, true)).toBe(true);
    expect(tried.length).toBeGreaterThan(1);
    expect(tried[0]).not.toBeNull();
    expect(tried.at(-1)).toBeNull();
    expect(fixes()).toEqual([]);
    expect(Math.max(...ways(coat(24), was).map(far))).toBe(0);
    expect(stroke([[20, 20]])).toBe(false);
    // not while it plays, and a word where a surface cannot be worked on
    s.view.playing.value = true;
    expect(stroke([FRONT])).toBe(false);
    s.view.playing.value = false;
    expect(brush.key(']')).toBe(true);
    expect(poseStateOf(s).brushSize.value).toBeCloseTo(46, 5);
    expect(brush.key('G')).toBe(true);
    expect(poseStateOf(s).brush.value).toBe('GRAB');
    expect(brush.key('Escape')).toBe(true);
    expect(poseStateOf(s).brush.value).toBeNull();
    expect(brush.key('R')).toBe(false);
    brush.dispose();
  });

  it('does nothing when it is let go where it began, and pushes a metre at most in a wide view', () => {
    const was = coat(24);
    const { brush, stroke } = atWork();
    poseStateOf(s).brush.value = 'GRAB';
    expect(stroke([FRONT])).toBe(true);
    expect(fixes()).toEqual([]);
    expect(toasts.value).toEqual([]);
    poseStateOf(s).brush.value = 'PUSH';
    poseStateOf(s).brushSize.value = 300;
    poseStateOf(s).brushStrength.value = 1;
    expect(stroke([FRONT])).toBe(true);
    expect(toasts.value).toEqual([]);
    const most = Math.max(...ways(coat(24), was).map(far));
    expect(most).toBeGreaterThan(0.9);
    expect(most).toBeLessThan(1.01);
    brush.dispose();
  }, 60_000);

  it('leaves alone what the viewport hides, and waits while a surface is being laid', () => {
    const { brush, stroke } = atWork();
    poseStateOf(s).brush.value = 'PUSH';
    const id = part('Raincoat').id;
    s.doc.updateObject(id, { hide_viewport: true });
    expect(partsSeen(s, mira, 24).map((o) => o.id)).not.toContain(id);
    expect(partAtHand(s, mira, 24)?.id).not.toBe(id);
    s.doc.updateObject(id, { hide_viewport: false });
    expect(partAtHand(s, mira, 24)?.id).toBe(id);
    backgroundRun.value = { operator: 'anim.fix_surface' } as BackgroundRun;
    expect(stroke([FRONT])).toBe(false);
    expect(fixes()).toEqual([]);
    expect(toasts.value.at(-1)?.message).toMatch(/being laid/);
    backgroundRun.value = null;
    expect(stroke([FRONT])).toBe(true);
    brush.dispose();
  }, 60_000);

  it('works on nothing that somebody stands before', () => {
    const { brush, stroke, standing } = atWork();
    poseStateOf(s).brush.value = 'PUSH';
    s.state.mode = 'OBJECT';
    op('mesh.primitive_cube_add', { size: 0.5, name: 'Crate', location: [0, -2, 0.5] });
    s.state.mode = 'POSE';
    s.state.selectedIds = [mira];
    s.state.activeId = mira;
    // (the coat is at y = −0.13 there)
    standing('Crate', -2);
    expect(stroke([FRONT])).toBe(false);
    // (her own knee may stick out of the coat, her head before it does not)
    standing(part('Trousers').name, -0.18);
    expect(stroke([FRONT])).toBe(true);
    standing(part('Head').name, -0.4);
    expect(stroke([FRONT])).toBe(false);
    expect(fixes()).toHaveLength(1);
    brush.dispose();
  }, 60_000);

  it('has its ring on the surface but while it plays, and no bones that stick out of it', () => {
    const { brush, bones, ring } = atWork();
    poseStateOf(s).brush.value = 'PUSH';
    expect(ring(FRONT)).toBe('surface');
    expect(ring([20, 20])).toBe('nothing');
    s.view.playing.value = true;
    expect(ring(FRONT)).toBe('nothing');
    s.view.playing.value = false;
    expect(ring(FRONT)).toBe('surface');
    expect(bones).toEqual([false]);
    brush.dispose();
    expect(bones).toEqual([false, true]);
  });

  it('takes the surface the way it is drawn also where the figure is sheared', () => {
    // (one axis leans over by half of another, and each has a length of its own)
    const m = [2, 0, 0, 0, 0.5, 1, 0, 0, 0, 0.3, 0.7, 0, 0, 0, 0, 1];
    const way: Vec3 = [0.1, -0.2, 0.3];
    const along = inSpaceOf(m, way);
    const size = [0, 1, 2].map((i) => Math.hypot(m[4 * i], m[4 * i + 1], m[4 * i + 2]));
    const back = [0, 1, 2].map((k) => [0, 1, 2].reduce((t, i) => t + (along[i] * m[4 * i + k]) / size[i], 0));
    back.forEach((x, k) => expect(x).toBeCloseTo(way[k], 9));
  });

  it('may hold for a moment only, and is set at a frame of its own like every correction', () => {
    const { brush, stroke } = atWork();
    poseStateOf(s).brush.value = 'PUSH';
    poseStateOf(s).moment.value = true;
    stroke([FRONT, [220, 250]]);
    const [f] = fixes();
    expect(f.from).toBeGreaterThan(1);
    expect(f.until).toBeLessThan(48);
    const at24 = coat(24);
    render(<PosePanel s={s} />);
    act(() => void (s.state.frame = f.until));
    click('fix-set-here');
    expect(fixes()[0].keys.map((k) => k.frame)).toEqual([24, f.until]);
    act(() => void stroke([FRONT, [220, 250]], { ctrl: true }));
    expect(Math.max(...ways(coat(24), at24).map(far))).toBeLessThan(1e-6);
    brush.dispose();
  }, 60_000);

  it('is chosen in the panel, with its size and strength', () => {
    render(<PosePanel s={s} />);
    expect(screen.queryByTestId('fix-brush-size')).toBeNull();
    click('fix-brush-PUSH');
    expect(poseStateOf(s).brush.value).toBe('PUSH');
    expect(get('fix-brush-size')).toBeTruthy();
    expect(screen.getByText(/Draw on the surface/).textContent).toContain('frames 1 to 48');
    click('fix-brush-NONE');
    expect(poseStateOf(s).brush.value).toBeNull();
  });
});
