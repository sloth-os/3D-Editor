import { useEffect, useMemo, useRef } from 'preact/hooks';
import { actionChannelValue, clipPose, type ActionData, type ArmatureData } from '@3d-editor/core';
import { frameOf, limbsOf, strokes, type Frame, type Limb } from '../figure';
import { channelColor } from '../graph/model';

/*
 * A clip as a small moving picture: the figure of a rig that has its bones, or the curves of what else it
 * moves. The poses are worked out when a card comes into view, a few per second of the clip; all cards share
 * one clock, which runs only while one shows.
 */

/** Pictures a second, and pictures of one clip at most. */
const RATE = 12;
const MOST = 48;

type Painter = (seconds: number) => void;
const painters = new Set<Painter>();
let timer: ReturnType<typeof setInterval> | undefined;
const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function follow(p: Painter): () => void {
  painters.add(p);
  timer ??= setInterval(() => {
    if (document.hidden) return;
    const now = performance.now() / 1000;
    for (const f of painters) f(now);
  }, 1000 / RATE);
  return () => {
    painters.delete(p);
    if (!painters.size && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

interface Film {
  poses: Limb[][];
  frame: Frame;
}

/** The poses of a clip on a rig; null when the clip moves none of its bones. */
function filmOf(clip: ActionData, arm: ArmatureData | null, skip: (bone: string) => boolean): Film | null {
  if (!arm) return null;
  const names = new Set(arm.bones.map((b) => b.name));
  if (!Object.keys(clipPose(clip)).some((b) => names.has(b))) return null;
  const length = Math.max(0, clip.frame_end - clip.frame_start);
  const n = Math.max(1, Math.min(MOST, Math.ceil(length / 2) + 1));
  const poses = Array.from({ length: n }, (_, i) =>
    limbsOf(arm, clipPose(clip, clip.frame_start + (n > 1 ? (length * i) / (n - 1) : 0)), skip).filter(
      (l) => l.role !== 'digit',
    ),
  );
  const height = heightOf(arm);
  return { poses, frame: frameOf(poses, height * 1.02) };
}

const heightOf = (arm: ArmatureData) =>
  arm.bones.reduce((h, b) => Math.max(h, b.head[2], b.tail[2]), 0.1);

export function ClipPreview(p: {
  clip: ActionData;
  arm: ArmatureData | null;
  /** Bones that only follow others. */
  skip: (bone: string) => boolean;
  fps: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { clip, arm } = p;
  const film = useRef<Film | null | undefined>(undefined);
  const key = useMemo(() => ({}), [clip, arm]);
  useEffect(() => {
    film.current = undefined;
    const c = canvas.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const draw: Painter = (now) => {
      if (film.current === undefined) film.current = filmOf(clip, arm, p.skip);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const [w, h] = [c.clientWidth, c.clientHeight];
      if (!w || !h) return;
      if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
      if (c.height !== Math.round(h * dpr)) c.height = Math.round(h * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const length = Math.max(1, clip.frame_end - clip.frame_start);
      // (a clip that does not come round rests a moment before it starts again)
      const span = length / p.fps + (clip.use_cyclic ? 0 : 0.6);
      const t = Math.min(1, ((now % span) * p.fps) / length);
      if (film.current && arm) paintFigure(g, film.current, t, heightOf(arm), w, h);
      else paintCurves(g, clip, t, w, h);
    };
    if (still() || typeof IntersectionObserver === 'undefined') {
      draw(0);
      return;
    }
    let stop: (() => void) | undefined;
    const seen = new IntersectionObserver((entries) => {
      const on = entries[entries.length - 1].isIntersecting;
      if (on) stop ??= follow(draw);
      else {
        stop?.();
        stop = undefined;
      }
    });
    seen.observe(c);
    return () => {
      seen.disconnect();
      stop?.();
    };
  }, [key, p.fps]);
  return <canvas ref={canvas} class="clip-preview" aria-hidden="true" />;
}

function paintFigure(
  g: CanvasRenderingContext2D,
  film: Film,
  t: number,
  height: number,
  w: number,
  h: number,
): void {
  const { frame, poses } = film;
  const k = Math.min(w / frame.w, h / frame.h);
  const x = (v: number) => (v - frame.x - frame.w / 2) * k + w / 2;
  const y = (v: number) => (v - frame.y) * k + (h - frame.h * k);
  g.fillStyle = 'rgba(0,0,0,0.22)';
  g.fillRect(0, y(0.02 * height), w, h);
  const list = strokes(poses[Math.min(poses.length - 1, Math.round(t * (poses.length - 1)))], height);
  g.lineCap = 'round';
  for (const edge of [true, false])
    for (const s of list) {
      g.strokeStyle = edge ? '#17191c' : s.color;
      g.lineWidth = s.w * k + (edge ? 2.4 : 0);
      g.beginPath();
      g.moveTo(x(s.x1), y(s.y1));
      g.lineTo(x(s.x2), y(s.y2));
      g.stroke();
    }
}

/** Curves of a clip that moves no figure, each over the whole height, with a line where it is. */
function paintCurves(g: CanvasRenderingContext2D, clip: ActionData, t: number, w: number, h: number): void {
  const n = 40;
  const at = (i: number) => clip.frame_start + ((clip.frame_end - clip.frame_start) * i) / n;
  const list = clip.channels.slice(0, 6).map((c, k) => ({
    color: channelColor(c, k),
    values: Array.from({ length: n + 1 }, (_, i) => actionChannelValue(clip, c, at(i)) ?? 0),
  }));
  let [lo, hi] = [Infinity, -Infinity];
  for (const c of list) for (const v of c.values) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  const span = hi - lo > 1e-9 ? hi - lo : 1;
  g.lineWidth = 1.5;
  for (const c of list) {
    g.strokeStyle = c.color;
    g.beginPath();
    c.values.forEach((v, i) => {
      const [x, y] = [4 + ((w - 8) * i) / n, h - 6 - ((h - 12) * (v - lo)) / span];
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    });
    g.stroke();
  }
  g.fillStyle = 'rgba(255,255,255,0.5)';
  g.fillRect(4 + (w - 8) * t, 3, 1, h - 6);
}
