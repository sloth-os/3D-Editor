import type { Vec3 } from '../../math/types';
import type { Heard } from './cue';
import type { PictureReader, SceneRun } from './reader';

/*
 * Something that is heard for as long as it is there: one strip through all shots of a scene. Its level and
 * its side follow the camera from shot to shot.
 */

/** Effects that are in the picture as a mood, not as a thing one hears, once their script has said so. */
const QUIET_FAR_DB = -18;
/** Film frames between two looks at something that moves. */
const LOOKS = 12;

export interface Lasting {
  shot: string;
  at: number;
  length: number;
  loop: true;
  heard: Heard;
}

/** The strip of something that is there from scene frame `first` to `last`, null when no shot shows them. */
export function lasting(
  r: PictureReader,
  run: SceneRun,
  first: number,
  last: number,
  at: (sceneFrame: number) => Readonly<Vec3>,
  o: {
    /** How far around its middle it reaches (m): a crowd is heard from its nearest people. */
    wide?: number;
    /** It is not where it was: looked at every half second, else once a shot. */
    moves?: boolean;
  } = {},
): Lasting | null {
  const seen = run.shots.filter((s) => s.shot.frame_end >= first && s.shot.frame_start < last);
  if (!seen.length) return null;
  const [start, end] = [seen[0], seen[seen.length - 1]];
  const from = start.start + Math.max(0, (first - start.shot.frame_start) / start.speed);
  const to = Math.min(
    end.start + end.length,
    end.start + Math.max(0, (last - end.shot.frame_start) / end.speed),
  );
  if (to - from < 2) return null;
  const envelope: [number, number][] = [];
  const pans: [number, number][] = [];
  for (const s of seen) {
    // the level changes over the cut, not at it
    const a = Math.max(from, s.start) - from + (s === start ? 0 : 3);
    const b = Math.min(to, s.start + s.length) - from - 3;
    const n = o.moves ? Math.max(1, Math.round((b - a) / LOOKS)) : 1;
    for (let k = 0; k <= n; k++) {
      const t = a + ((b - a) * k) / n;
      const frame = o.moves ? s.shot.frame_start + (from + t - s.start) * s.speed : s.shot.frame_start;
      const place = nearer(at(Math.max(first, frame)), r.view(s, frame)?.position, o.wide ?? 0);
      const h = r.heardAt(s, frame, [{ frame, at: place }]);
      envelope.push([t, Math.max(QUIET_FAR_DB, h.envelope[0]?.[1] ?? -6)]);
      pans.push([t, h.pan]);
    }
  }
  const moves = pans.some((p) => Math.abs(p[1] - pans[0][1]) > 0.08);
  return {
    shot: start.shot.id,
    at: from - start.start,
    length: to - from,
    loop: true,
    heard: {
      envelope: ordered(envelope),
      pan: moves ? 0 : (pans[0]?.[1] ?? 0),
      ...(moves ? { pan_curve: ordered(pans) } : {}),
    },
  };
}

/** The place within `wide` metres of `p` that is nearest to the eye. */
function nearer(p: Readonly<Vec3>, eye: Readonly<Vec3> | undefined, wide: number): Readonly<Vec3> {
  if (!eye || wide <= 0) return p;
  const d = [eye[0] - p[0], eye[1] - p[1], eye[2] - p[2]];
  const far = Math.hypot(d[0], d[1], d[2]);
  // (whoever stands among them has the nearest an arm's length away)
  const k = Math.min(wide * 0.8, Math.max(0, far - 1)) / (far || 1);
  return [p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k];
}

const ordered = (points: readonly [number, number][]): [number, number][] => {
  const out: [number, number][] = [];
  for (const [t, v] of points) {
    const last = out[out.length - 1];
    if (last && t <= last[0]) continue;
    out.push([Math.round(t * 100) / 100, v]);
  }
  return out;
};
