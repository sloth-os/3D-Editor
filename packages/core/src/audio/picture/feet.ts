import type { StepGait } from '../sfx/steps';

/*
 * When feet come down: from where the soles are, frame by frame, to the moments a foot begins to stand.
 * Works for walks, runs, clips and keys alike, on any ground, because it only asks what the foot does.
 */

/** Where the points of a sole (heel, ball, tip) are at a frame, in metres. */
export type Sole = readonly (readonly [number, number, number])[];

export interface FeetInput {
  /** Scene frame of the first sample; one sample a frame. */
  from: number;
  fps: number;
  /** Height of the body against a grown-up of 1.7 m. */
  size: number;
  /** Of each foot, by frame. */
  feet: readonly (readonly Sole[])[];
  /** Where the body is (hips), by frame. */
  body: readonly (readonly [number, number, number])[];
}

export interface Footfall {
  /** Scene frame at which the foot is down (between two frames where it is). */
  frame: number;
  foot: number;
  gait: StepGait;
  /** 0 … 1, 0.5 as usual for that gait. */
  force: number;
  /** Where. */
  at: [number, number, number];
}

/** A foot slower than this stands (m/s for a body of 1.7 m); one that stood goes on until it is faster. */
const STANDS = 0.22;
const LEAVES = 0.5;
/** What a foot has to do before it can come down again: rise so far, or go so far (m). */
const LIFTED = 0.012;
const WENT = 0.05;
/** A foot stands on the ground, not in the air: no higher than this over the lowest one near that time (m). */
const HIGH = 0.45;

/** Steps nearer together than this are one (s): of the same foot, and of two. */
const SAME_FOOT_S = 0.2;
const BOTH_S = 0.09;

const lowest = (s: Sole): number => Math.min(...s.map((p) => p[2]));

/** The moments the feet of one body come down, in the order of time. */
export function footfalls(o: FeetInput): Footfall[] {
  const { fps, size } = o;
  const n = o.body.length;
  if (n < 3) return [];
  const out: Footfall[] = [];
  /** Metres a second of a point of the body between two frames. */
  const bodySpeed = (i: number): number => {
    const w = Math.max(1, Math.round(fps / 6));
    const [a, b] = [Math.max(0, i - w), Math.min(n - 1, i + w)];
    return (
      (Math.hypot(o.body[b][0] - o.body[a][0], o.body[b][1] - o.body[a][1]) * fps) / Math.max(1, b - a) / size
    );
  };
  const low = o.feet.map((f) => f.map(lowest));
  const stands = o.feet.map((soles) => {
    /** How fast the slowest point goes from a frame to the next: a foot that rolls stands on it. */
    const speed = (i: number): number =>
      (Math.min(
        ...soles[i].map((p, k) => {
          const q = soles[i + 1][k];
          return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
        }),
      ) *
        fps) /
      size;
    const down = new Uint8Array(n);
    let on = true;
    for (let i = 0; i < n - 1; i++) {
      const v = speed(i);
      on = on ? v < LEAVES : v < STANDS;
      down[i] = on ? 1 : 0;
    }
    down[n - 1] = down[n - 2];
    return down;
  });
  o.feet.forEach((soles, foot) => {
    const down = stands[foot];
    /** Where it last stood. */
    let last = down[0] ? 0 : -1;
    let top = low[foot][0];
    for (let i = 1; i < n; i++) {
      top = Math.max(top, low[foot][i]);
      if (!down[i]) continue;
      const before = last;
      last = i;
      if (down[i - 1]) {
        top = low[foot][i];
        continue;
      }
      const z = low[foot][i];
      const from = before >= 0 ? before : 0;
      const went = Math.min(
        ...soles[i].map((p, k) => Math.hypot(p[0] - soles[from][k][0], p[1] - soles[from][k][1])),
      );
      const rose = top - z;
      top = z;
      // a tremble, or the end of a slide on the spot
      if (rose < LIFTED * size && went < WENT * size) continue;
      const near = Math.max(1, Math.round(fps * 0.35));
      let floor = Infinity;
      for (const f of low)
        for (let j = Math.max(0, i - near); j < Math.min(n, i + near); j++) floor = Math.min(floor, f[j]);
      if (z - floor > HIGH * size) continue;
      // it was down when its way to the ground was over, somewhere between two frames
      const [h2, h1] = [low[foot][Math.max(0, i - 2)] - z, low[foot][i - 1] - z];
      const fall = (h2 - h1) * fps;
      const share = h1 <= 0.002 * size ? 0 : fall > 0 ? Math.min(1, (h1 * fps) / fall) : 1;
      const speed = bodySpeed(i);
      const others = stands.filter((_s, k) => k !== foot);
      const air = others.length > 0 && [i - 2, i - 1].every((j) => j < 0 || others.every((s) => !s[j]));
      const dropped = hipsFall(o.body, i, fps) / size;
      const both = others.length === 1 && [i - 1, i, i + 1].some((j) => others[0][j] && !others[0][j - 1]);
      const gait: StepGait =
        air && both && dropped > 0.8
          ? 'LAND'
          : air && speed > 1.2
            ? 'RUN'
            : speed > 2.6
              ? 'RUN'
              : rose < 0.02 * size && went < 0.3 * size
                ? 'SHUFFLE'
                : rose > 0.16 * size && speed < 0.4
                  ? 'STOMP'
                  : 'WALK';
      const usual = gait === 'RUN' ? 2.6 : gait === 'LAND' ? 2.4 : 1.2;
      const pace = gait === 'LAND' ? dropped : speed;
      out.push({
        frame: o.from + i - 1 + share,
        foot,
        gait,
        force: Math.max(0.12, Math.min(1, 0.5 * (0.35 + (0.65 * pace) / usual))),
        at: soles[i].reduce((a, p) => (p[2] < a[2] ? p : a)).slice() as [number, number, number],
      });
    }
  });
  out.sort((a, b) => a.frame - b.frame);
  // a foot that is set right before it stands, and two feet that land together, are one sound
  const kept: Footfall[] = [];
  for (const f of out) {
    const near = kept.findLast(
      (k) => f.frame - k.frame < (k.foot === f.foot ? SAME_FOOT_S : k.gait === 'LAND' ? 0.06 : BOTH_S) * fps,
    );
    if (!near) kept.push(f);
    else if (f.force > near.force && f.gait !== 'LAND' && near.gait !== 'LAND')
      kept[kept.indexOf(near)] = { ...f, frame: near.frame };
  }
  return kept;
}

/** How fast the body came down just before a frame (m/s). */
function hipsFall(body: FeetInput['body'], i: number, fps: number): number {
  let most = 0;
  for (let j = Math.max(1, i - Math.round(fps * 0.15)); j <= i; j++)
    most = Math.max(most, (body[j - 1][2] - body[j][2]) * fps);
  return most;
}

/** A stretch in which the body or an arm moves fast enough for its clothes to be heard. */
export interface BodyMove {
  /** Scene frames. */
  from: number;
  to: number;
  /** 0 … 1. */
  energy: number;
}

/** Clothes are heard from this speed of a hand against the body on, and at their loudest from this one (m/s). */
const CLOTH = [0.7, 4.5] as const;

/**
 * When clothes are heard: `hands` are the places of the hands against the hips, by frame; the body adds how
 * fast its hips go up and down and how fast it turns.
 */
export function bodyMoves(
  o: Pick<FeetInput, 'from' | 'fps' | 'size' | 'body'> & { hands: FeetInput['body'][] },
) {
  const { fps, size } = o;
  const n = o.body.length;
  const speed = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    const dz = (Math.abs(o.body[i][2] - o.body[i - 1][2]) * fps) / size;
    let v = dz * 1.6;
    for (const h of o.hands)
      v = Math.max(v, (Math.hypot(...([0, 1, 2] as const).map((k) => h[i][k] - h[i - 1][k])) * fps) / size);
    speed[i] = v;
  }
  const smooth = speed.map((_v, i) => {
    let sum = 0;
    let c = 0;
    for (let j = Math.max(0, i - 1); j <= Math.min(n - 1, i + 1); j++) [sum, c] = [sum + speed[j], c + 1];
    return sum / c;
  });
  const out: BodyMove[] = [];
  const [least, most] = CLOTH;
  for (let i = 0; i < n; i++) {
    if (smooth[i] < least) continue;
    let end = i;
    let top = 0;
    // one movement is over when it has nearly stopped, or after a second
    while (end < n && smooth[end] >= least * 0.6 && end - i < fps * 1.1) top = Math.max(top, smooth[end++]);
    if (end - i >= Math.max(2, fps * 0.1))
      out.push({
        from: o.from + i,
        to: o.from + end,
        energy: Math.min(1, Math.max(0.05, (top - least) / (most - least))),
      });
    i = end;
  }
  return out;
}
