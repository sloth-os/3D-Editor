import { smoothTake } from './record';

/*
 * A walk steered by hand (anim.drive): one place on the floor a frame, cut into stretches in which
 * somebody goes somewhere and the pauses between them.
 */

export interface DriveStretch {
  /** Frames after the start. */
  start: number;
  end: number;
  /** The way, without its first place. */
  points: [number, number][];
}

/** Slower than this (m/s) is standing. */
const STANDS = 0.18;
/** Seconds a pause and a walk last at least: a step takes longer. */
const PAUSE = 0.3;
const WALK = 0.35;
/** Metres the way may be off the hand's. */
const OFF = 0.03;

/** The points of a line that keep it within `off` (the ends always). */
function simplified(line: [number, number][], off: number): [number, number][] {
  const keep = new Set([0, line.length - 1]);
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = line[a];
    const [dx, dy] = [line[b][0] - ax, line[b][1] - ay];
    const l = Math.hypot(dx, dy);
    let far = off;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = [line[i][0] - ax, line[i][1] - ay];
      const d = l > 1e-9 ? Math.abs(px * dy - py * dx) / l : Math.hypot(px, py);
      if (d > far) [far, at] = [d, i];
    }
    if (at < 0) continue;
    keep.add(at);
    stack.push([a, at], [at, b]);
  }
  return [...keep].sort((a, b) => a - b).map((i) => line[i]);
}

/** The stretches of a way given as one place a frame. */
export function driveStretches(places: readonly (readonly [number, number])[], fps: number): DriveStretch[] {
  if (places.length < 2) return [];
  const radius = Math.max(1, fps * 0.12);
  const x = smoothTake(
    places.map((p) => p[0]),
    radius,
  );
  const y = smoothTake(
    places.map((p) => p[1]),
    radius,
  );
  const goes = Array.from(
    { length: places.length - 1 },
    (_, i) => Math.hypot(x[i + 1] - x[i], y[i + 1] - y[i]) * fps > STANDS,
  );
  const runs: { goes: boolean; start: number; end: number }[] = [];
  goes.forEach((g, i) => {
    const last = runs[runs.length - 1];
    if (last?.goes === g) last.end = i + 1;
    else runs.push({ goes: g, start: i, end: i + 1 });
  });
  // a moment's hesitation is no pause
  const joined: { start: number; end: number }[] = [];
  for (const r of runs.filter((x1) => x1.goes)) {
    const last = joined[joined.length - 1];
    if (last && r.start - last.end < PAUSE * fps) last.end = r.end;
    else joined.push({ start: r.start, end: r.end });
  }
  return joined
    .filter((r) => r.end - r.start >= WALK * fps)
    .map((r) => {
      const line = Array.from({ length: r.end - r.start + 1 }, (_, i): [number, number] => [
        x[r.start + i],
        y[r.start + i],
      ]);
      return { ...r, points: simplified(line, OFF).slice(1) };
    })
    .filter((r) => r.points.some((p) => Math.hypot(p[0] - x[r.start], p[1] - y[r.start]) > 0.05));
}
