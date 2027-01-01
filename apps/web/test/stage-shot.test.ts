import { beforeEach, describe, expect, it } from 'vitest';
import { getShots, SceneDoc, type ObjectData } from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { run } from '../src/editor/editor';
import type { ProjectSession } from '../src/project/session';
import { posePosition } from '../src/viewport/navigation';
import { hasSets, poseFromCamera, showSet, stageShot } from '../src/viewport/stage-shot';
import { filmSession } from './film-session';

/* Which places of the film the viewport shows (viewport/stage-shot.ts). */

let s: ProjectSession;
const rootOf = (name: string) => s.doc.listCollections().find((c) => c.name === name)!.id;
const shot = (name: string) => getShots(s.doc).find((x) => x.name === name)!.id;
const pieceOf = (set: string): ObjectData => {
  const inside = new Set([set]);
  for (const c of s.doc.listCollections()) if (c.parent && inside.has(c.parent)) inside.add(c.id);
  return s.doc.listObjects().find((o) => inside.has(o.collection))!;
};

beforeEach(() => {
  s = filmSession(SceneDoc.create());
  sessionSignal.value = s;
  for (const name of ['Hut', 'Hall'])
    run('set.create', { kind: 'STAGE', variant: 'STUDIO', name, cameras: false }, 'ui');
  for (const [i, name] of ['A', 'B'].entries())
    run('desk.shot_add', { name, frame_start: 1 + i * 48, frame_end: 48 + i * 48 }, 'ui');
  run('film.shot', { shot: 'A', sets: ['Hut'] }, 'ui');
  run('film.shot', { shot: 'B', sets: ['Hall'] }, 'ui');
});

describe('the places the viewport shows', () => {
  it('are those of the shot at the frame', () => {
    expect(hasSets(s.doc)).toBe(true);
    expect(stageShot(s.doc, 10, null, null)).toBe(shot('A'));
    expect(stageShot(s.doc, 60, null, null)).toBe(shot('B'));
    expect(stageShot(s.doc, 500, null, null)).toBeNull();
  });

  it('are all when the object being worked on is in another place', () => {
    expect(stageShot(s.doc, 10, null, pieceOf(rootOf('Hut')).id)).toBe(shot('A'));
    expect(stageShot(s.doc, 10, null, pieceOf(rootOf('Hall')).id)).toBeNull();
  });

  it('come into view by the frame, and all at once when no shot plays there', () => {
    s.state.frame = 1;
    showSet(s, rootOf('Hall'));
    expect(s.state.frame).toBe(49);
    expect(s.view.everySet.value).toBe(false);
    run('set.create', { kind: 'STAGE', variant: 'STUDIO', name: 'Yard', cameras: false }, 'ui');
    showSet(s, rootOf('Yard'));
    expect(s.state.frame).toBe(49);
    expect(s.view.everySet.value).toBe(true);
  });
});

describe('the view from a camera', () => {
  it('stands where it stands and looks where it looks', () => {
    run('object.camera_add', { location: [3, -4, 2], name: 'Cam' }, 'ui');
    run('object.look_at', { objects: ['Cam'], target: [0, 0, 1] }, 'ui');
    const ev = s.evaluator.evaluate(1);
    const cam = ev.objects.find((o) => o.data.name === 'Cam')!;
    const pose = poseFromCamera(cam.worldMatrix, 0.8);
    const at = posePosition(pose);
    for (const [i, v] of [3, -4, 2].entries()) expect(at.toArray()[i]).toBeCloseTo(v, 4);
    // on the way from the camera to its target
    const t = pose.target;
    expect(t.x / t.y).toBeCloseTo(-3 / 4, 4);
  });
});
