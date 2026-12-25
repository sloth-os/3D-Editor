import type { Vec3 } from '../../math/types';
import { DeskScene } from '../../desk/layout';
import type { FilmShot } from '../../film/timeline';
import { seedOf, type SoundCue } from './cue';
import { hear } from './hear';
import type { PictureReader } from './reader';
import { materialNamed } from './words';

/*
 * Things that hit something: found by how they move, so what the simulation throws about and what was keyed
 * by hand or made to bounce are heard alike. What flies past the camera whooshes.
 */

export interface Impact {
  /** Scene frame. */
  frame: number;
  /** How much its speed changed (m/s). */
  jolt: number;
}

/** A jolt is heard from this on, and is at its hardest here (m/s). */
const LEAST = 0.9;
const HARDEST = 9;
/** Things that jump farther in a frame are put somewhere else, not moved (m/s). */
const MOST_SPEED = 80;
/** Most hits of one thing in a shot, and most things looked at. */
const MOST_HITS = 24;
export const MOST_THINGS = 200;

/** When a thing that moves is stopped or thrown back, from where it is at every frame. */
export function impactsOf(path: readonly Readonly<Vec3>[], from: number, fps: number): Impact[] {
  const out: Impact[] = [];
  const v = path.slice(1).map((p, i) => p.map((x, k) => (x - path[i][k]) * fps) as Vec3);
  const len = (a: Readonly<Vec3>) => Math.hypot(a[0], a[1], a[2]);
  for (let i = 2; i < v.length; i++) {
    const [a, b] = [v[i - 1], v[i]];
    const speed = len(a);
    if (speed < 0.6 || speed > MOST_SPEED || len(b) > MOST_SPEED) continue;
    // it was under way before, not put there from one frame to the next
    if (len(v[i - 2]) < 0.2 * speed) continue;
    const jolt = len([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const along = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // falling and slowing down change a speed a little at a time
    if (jolt < LEAST + 9.81 / fps || along > 0.55 * speed * speed) continue;
    const last = out[out.length - 1];
    if (last && from + i - last.frame < fps * 0.1) {
      if (jolt > last.jolt) out[out.length - 1] = { frame: from + i, jolt };
      continue;
    }
    out.push({ frame: from + i, jolt });
  }
  return out;
}

/** Hits and passes of the things that move by themselves in some shots. */
export function impactCues(
  r: PictureReader,
  shots: readonly FilmShot[],
  only?: ReadonlySet<string>,
): SoundCue[] {
  const { doc } = r;
  // what the acting tells of (film.perform) is heard as touches
  const film = doc.getFilm();
  const held = new Set(
    Object.values(film.scenes).flatMap((x) =>
      (x.acting?.touches ?? []).flatMap((t) => (t.thing ? [t.thing] : [])),
    ),
  );
  const things = [...r.objects.values()].filter((o) => {
    if (held.has(o.id)) return false;
    if (o.type !== 'MESH' || o.hide_render || r.desk.isActor(o.id)) return false;
    if (only && !only.has(o.id)) return false;
    if (o.rigid_body?.enabled && o.rigid_body.type === 'ACTIVE') return true;
    return doc.listFCurves(o.id).some((c) => c.target_type === 'object' && c.path === 'location' && !c.mute);
  });
  if (!things.length) return [];
  const falls = things.some((o) => o.rigid_body?.type === 'ACTIVE');
  const desk = falls ? new DeskScene(doc, { physics: true }) : r.desk;
  const out: SoundCue[] = [];
  for (const s of shots) {
    const { frame_start: a, frame_end: b } = s.shot;
    for (const o of things.slice(0, MOST_THINGS)) {
      if (desk.hidden(o.id, a) && desk.hidden(o.id, b)) continue;
      const path = Array.from({ length: b - a + 1 }, (_v, i) => desk.origin(o.id, a + i));
      const fps = r.fps * s.speed;
      const box = desk.bounds(o.id, a);
      const large = Math.max(...[0, 1, 2].map((k) => box.max[k] - box.min[k]));
      const size =
        Math.round(Math.max(0.05, Math.min(1, 0.32 + 0.2 * Math.log2(Math.max(0.05, large) / 0.4))) * 100) /
        100;
      const slot = o.material_slots?.find(Boolean);
      const material =
        materialNamed(o.name) ?? materialNamed(slot ? (doc.getMaterial(slot)?.name ?? '') : '') ?? 'WOOD';
      const name = o.name.replace(/[_.\d]+$/, '');
      const heard = (frame: number) =>
        hear([
          {
            frame: 0,
            at: path[Math.max(0, Math.min(path.length - 1, Math.round(frame) - a))],
            view: r.view(s, frame),
          },
        ]);
      impactsOf(path, a, fps)
        .slice(0, MOST_HITS)
        .forEach((h, n) => {
          const force =
            Math.round(Math.max(0.05, Math.min(1, (h.jolt - LEAST) / (HARDEST - LEAST))) * 10) / 10;
          out.push({
            part: 'IMPACTS',
            key: `impact:${s.shot.id}:${o.id}:${n}`,
            name: `${name}: hit`,
            scene: s.film.scene,
            source: {
              generator: 'sfx.impact',
              params: { material, size, force: Math.max(0.1, force), damped: 0.3 },
              seed: seedOf(o.id) + (n % 5),
            },
            shot: s.shot.id,
            at: (h.frame - a) / s.speed,
            accent: true,
            bus: 'EFFECTS',
            // the sound of a hit has one level: how hard it was is told here too
            gain: Math.round(-14 + 14 * Math.sqrt(force)),
            heard: heard(h.frame),
          });
        });
      const pass = passes(path, a, fps, (f) => r.view(s, f)?.position ?? null);
      if (pass)
        out.push({
          part: 'IMPACTS',
          key: `pass:${s.shot.id}:${o.id}`,
          name: `${name}: whoosh`,
          scene: s.film.scene,
          source: { generator: 'sfx.whoosh', params: { size, seconds: 0.7, tone: 0.15 }, seed: seedOf(o.id) },
          shot: s.shot.id,
          at: (pass.frame - a) / s.speed,
          accent: true,
          bus: 'EFFECTS',
          gain: Math.round(-9 + Math.min(9, pass.speed / 4)),
          heard: heard(pass.frame),
        });
    }
  }
  return out;
}

/** The moment something fast is nearest to the camera, when it comes near and goes away again. */
export function passes(
  path: readonly Readonly<Vec3>[],
  from: number,
  fps: number,
  eye: (frame: number) => Readonly<Vec3> | null,
): { frame: number; speed: number } | null {
  let best = Infinity;
  let at = -1;
  const far = path.map((p, i) => {
    const e = eye(from + i);
    return e ? Math.hypot(p[0] - e[0], p[1] - e[1], p[2] - e[2]) : Infinity;
  });
  far.forEach((d, i) => {
    if (d < best) [best, at] = [d, i];
  });
  if (at < 1 || at >= path.length - 1 || best > 4) return null;
  const speed = (Math.hypot(...[0, 1, 2].map((k) => path[at + 1][k] - path[at - 1][k])) * fps) / 2;
  return speed > 5 && speed < MOST_SPEED ? { frame: from + at, speed } : null;
}
