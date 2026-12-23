import { channelsOf, pathPointAt, type PathPoint, type SceneDoc, type Vec3 } from '@3d-editor/core';

/*
 * Motion paths: where hands, feet and objects go, one point a frame. They are worked out a few
 * milliseconds at a time, from the current frame outwards, so that posing stays quick; the old path shows
 * until the new one has taken its place.
 */

export interface MotionPath {
  point: PathPoint;
  from: number;
  /** x, y, z a frame; NaN where not known yet. */
  at: Float64Array;
  /** Frames with a key of what moves the point. */
  keys: ReadonlySet<number>;
}

/** Frames of a path at most: what is further from the current frame is left out. */
export const PATH_FRAMES = 480;

export const pathRange = (doc: SceneDoc, frame: number): { from: number; to: number } => {
  const { frame_start: a, frame_end: b } = doc.getScene();
  if (b - a < PATH_FRAMES) return { from: a, to: b };
  const from = Math.max(a, Math.min(b - PATH_FRAMES + 1, Math.round(frame) - PATH_FRAMES / 2));
  return { from, to: from + PATH_FRAMES - 1 };
};

const idOf = (p: PathPoint) => `${p.object}/${p.bone ?? ''}/${p.end ?? ''}`;

export class Paths {
  /** The paths to draw. */
  shown: MotionPath[] = [];
  private work: { path: MotionPath; order: number[]; next: number }[] = [];
  private token = '';

  constructor(private readonly doc: SceneDoc) {}

  /** What to show; work begins when it, the range or the document (`token`) changed. */
  want(points: readonly PathPoint[], frame: number, token: string): void {
    const { from, to } = pathRange(this.doc, frame);
    const key = `${token}|${from}|${to}|${points.map(idOf).join()}`;
    if (key === this.token) return;
    this.token = key;
    const old = new Map(this.shown.map((p) => [idOf(p.point), p]));
    this.work = points.map((point) => {
      const keys = keyFramesOf(this.doc, point);
      const path = { point, from, at: new Float64Array((to - from + 1) * 3).fill(NaN), keys };
      const order = Array.from({ length: to - from + 1 }, (_, i) => i).sort(
        (a, b) => Math.abs(from + a - frame) - Math.abs(from + b - frame) || a - b,
      );
      return { path, order, next: 0 };
    });
    this.shown = this.work.flatMap(({ path }) => {
      const before = old.get(idOf(path.point));
      return before ? [{ ...before, keys: path.keys }] : [];
    });
  }

  get busy(): boolean {
    return this.work.length > 0;
  }

  /** Goes on with the work for some milliseconds; true when there is something new to draw. */
  step(milliseconds = 6, now: () => number = () => performance.now()): boolean {
    const until = now() + milliseconds;
    let drawn = false;
    while (this.work.length && now() < until) {
      const w = this.work[0];
      if (w.next < w.order.length) {
        const i = w.order[w.next++];
        const p: Vec3 | null = pathPointAt(this.doc, w.path.point, w.path.from + i);
        if (p) w.path.at.set(p, i * 3);
        continue;
      }
      this.work.shift();
      const id = idOf(w.path.point);
      this.shown = [...this.shown.filter((p) => idOf(p.point) !== id), w.path];
      drawn = true;
    }
    return drawn;
  }

  clear(): void {
    this.shown = [];
    this.work = [];
    this.token = '';
  }
}

/** The frames with keys on a bone, the bones above it and the object; or on the object itself. */
function keyFramesOf(doc: SceneDoc, p: PathPoint): Set<number> {
  const o = doc.getObject(p.object);
  const frames = new Set<number>();
  const arm = o?.data && o.type === 'ARMATURE' ? doc.getArmature(o.data) : null;
  const bones = new Set<string>();
  for (let b = p.bone; b;) {
    bones.add(b);
    const parent: string | undefined = arm?.bones.find((x) => x.name === b)?.parent ?? undefined;
    b = parent && !bones.has(parent) ? parent : undefined;
  }
  const walk = (groups: ReturnType<typeof channelsOf>): void => {
    for (const g of groups) {
      if (g.kind !== 'bone' || !p.bone || bones.has(g.label))
        for (const c of g.channels) for (const k of c.curve?.keyframes ?? []) frames.add(k.frame);
      walk(g.groups ?? []);
    }
  };
  walk(channelsOf(doc, [p.object]));
  return frames;
}
