import type { SceneDoc } from '../../doc/scene-doc';
import { fcurveKey } from '../../doc/scene-doc';
import type { ObjectData } from '../../doc/types';
import { FrameState } from '../../eval/frame-state';
import type { Vec3 } from '../../math/types';
import { KeyWriter } from '../characters/keys';
import { DeskScene, type DeskSubject } from '../layout';
import { bodyInside } from '../stand';
import type { RideoImportResult } from '../rideo/import';
import type { BriefBlocking } from './blocking';

/*
 * A host's hugs touch what they hug (blocking.ts: a shot mark posed `hug`). The host places the mark
 * by a piece's box, which says nothing of where a pine's bark is; the desk has its geometry: a ray from
 * the hugger's chest along its facing finds the first surface within HUG_REACH_M, and the actor is
 * moved along its facing, for the whole shot (its keys from the shot's pre-roll to its end), until its
 * chest is a body's depth (CHEST_DEPTH of its height) from that surface, no further than its body stays
 * out of every piece (a root at the trunk's foot stops it short); what it is stopped short of it leans in
 * from its feet for the shot (at most HUG_LEAN_MAX_DEG: the hiking film's round 18, "no trunk hug — straight
 * arms and a clear gap to the bark"). Nothing within reach is a warning; a hug that walks is left alone.
 *
 * freeMarks: an actor whose body is in a piece at a shot's first frame (stand.ts bodyInside: a mark in a
 * gravel bank, a root, a rock) moves to the nearest spot where it is not, FREE_RINGS_M round its mark
 * in eight directions, for the whole shot (a walk with it); none within reach is a warning.
 */

/** How far in front of the middle of the chest the body's front is, per metre of height. */
const CHEST_DEPTH = 0.09;
/** How far ahead of the chest a hug looks for what it hugs (m). */
const HUG_REACH_M = 1.2;
/** A hug this close to its contact already (m) is not moved. */
const CONTACT_TOLERANCE_M = 0.02;
/** The most a hugger its feet cannot bring to what it hugs leans in from them (degrees). */
const HUG_LEAN_MAX_DEG = 20;

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Moves each `hug` mark of blocking `b` to touch what is in front of it (see above); returns the warnings. */
export function closeHugs(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    for (const [castId, m] of Object.entries(marks)) {
      if (m.pose !== 'hug' || (m.toX !== null && m.toZ !== null)) continue;
      const actor = actors.get(castId);
      if (!actor) continue;
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(actor.id, shot.frame_start);
      if (!sub) continue;
      const rays = scene.solidRays(shot.frame_start);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      const dir: Vec3 = [sub.facing[0], sub.facing[1], 0];
      const hit = rays.rc.cast(sub.chest, dir, HUG_REACH_M, {
        skip: (t) => {
          const own = rays.owners.get(t.id);
          return !own || holds(own.owner);
        },
      });
      if (!hit) {
        warnings.push(`${actor.name} hugs nothing within reach in ${shot.name}`);
        continue;
      }
      const want = hit.distance - CHEST_DEPTH * sub.height;
      let move = want;
      // no further than its body stays out of every piece (a root at the trunk's foot)
      while (
        move > CONTACT_TOLERANCE_M &&
        bodyInside(rays, shifted(sub, dir[0] * move, dir[1] * move), holds)
      )
        move -= 0.05;
      const from = shot.frame_start - shot.pre_roll;
      if (Math.abs(move) > CONTACT_TOLERANCE_M)
        shiftLocation(doc, actor.id, from, shot.frame_end, [dir[0] * move, dir[1] * move]);
      // what its feet could not step it leans in from them (HUG_LEAN_MAX_DEG at most)
      const short = want - Math.max(0, move);
      const up = sub.chest[2] - sub.feet[2];
      if (short > CONTACT_TOLERANCE_M && up > 0.1)
        leanIn(
          doc,
          actor.id,
          from,
          shot.frame_end,
          Math.min(rad(HUG_LEAN_MAX_DEG), Math.asin(Math.min(1, short / up))),
        );
    }
  }
  return warnings;
}

/**
 * Leans actor `id` forward by `lean` (radians, about its feet: its own left–right axis, rotation_euler x) over
 * frames [from, to], as it stands outside them.
 */
function leanIn(doc: SceneDoc, id: string, from: number, to: number, lean: number): void {
  const at = (f: number) => new FrameState(doc, f).get<ObjectData>('object', id)?.rotation_euler[0] ?? 0;
  const before = at(from - 1);
  const after = at(to + 1);
  const w = new KeyWriter();
  w.key(id, 'rotation_euler', 0, from - 1, before, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, from, before + lean, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, to, before + lean, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, to + 1, after, 'CONSTANT');
  w.commit(doc);
}

/** Moves an object's location keys in [from, to] (and its stored location without keys) by (dx, dy). */
function shiftLocation(
  doc: SceneDoc,
  id: string,
  from: number,
  to: number,
  [dx, dy]: [number, number],
): void {
  const o = doc.getObject(id);
  if (!o) return;
  let keyed = false;
  for (const [index, d] of [
    [0, dx],
    [1, dy],
  ] as const) {
    const key = fcurveKey({ target_type: 'object', target_id: id, path: 'location', index });
    const fc = doc.getFCurve(key);
    if (!fc) continue;
    keyed = true;
    doc.setFCurve({
      ...fc,
      keyframes: fc.keyframes.map((k) =>
        k.frame >= from - 1e-6 && k.frame <= to + 1e-6 ? { ...k, value: k.value + d } : k,
      ),
    });
  }
  if (!keyed) doc.updateObject(id, { location: [o.location[0] + dx, o.location[1] + dy, o.location[2]] });
}

/** A subject's body points moved by (dx, dy) on the floor. */
function shifted(sub: DeskSubject, dx: number, dy: number): DeskSubject {
  const by = (p: Readonly<Vec3>): Vec3 => [p[0] + dx, p[1] + dy, p[2]];
  return { ...sub, feet: by(sub.feet), chest: by(sub.chest), head: by(sub.head), eyes: by(sub.eyes) };
}

/** How much further than the first free spot freeMarks moves a mark (m): half a body's width. */
const FREE_CLEARANCE_M = 0.25;

/** The distances (m) round a mark that freeMarks looks for a free spot at, nearest first. */
const FREE_RINGS_M = [0.2, 0.35, 0.5, 0.7, 0.9, 1.2] as const;

/** Moves each actor whose body is in a piece at a shot's first frame to the nearest free spot (see above). */
export function freeMarks(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  for (const shot of r.shots) {
    const marks = b.shots[shot.rideo_shot];
    if (!marks) continue;
    for (const castId of Object.keys(marks)) {
      const actor = actors.get(castId);
      if (!actor) continue;
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(actor.id, shot.frame_start);
      if (!sub) continue;
      const rays = scene.solidRays(shot.frame_start);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      const inside = bodyInside(rays, sub, holds);
      if (!inside) continue;
      let moved: [number, number] | null = null as [number, number] | null;
      for (const ring of FREE_RINGS_M) {
        for (let k = 0; k < 8 && !moved; k++) {
          const a = (k * Math.PI) / 4;
          const d: [number, number] = [Math.cos(a) * ring, Math.sin(a) * ring];
          if (!bodyInside(rays, shifted(sub, d[0], d[1]), holds)) moved = d;
        }
        if (moved) break;
      }
      if (!moved) {
        warnings.push(`${actor.name} stands inside ${inside.label} in ${shot.name}, with no free spot near`);
        continue;
      }
      // a body's width clear of what it stood in (the test reads its middle line), when that is free too
      const len = Math.hypot(moved[0], moved[1]);
      const clear: [number, number] = [
        (moved[0] * (len + FREE_CLEARANCE_M)) / len,
        (moved[1] * (len + FREE_CLEARANCE_M)) / len,
      ];
      if (!bodyInside(rays, shifted(sub, clear[0], clear[1]), holds)) moved = clear;
      shiftLocation(doc, actor.id, shot.frame_start - shot.pre_roll, shot.frame_end, moved);
    }
  }
  return warnings;
}
