import { useEffect, useMemo, useRef } from 'preact/hooks';
import {
  channelsOf,
  evaluateFCurve,
  type AnimChannel,
  type ChannelGroup,
  type FCurve,
  type HandleSide,
  type KeyEdit,
  type Keyframe,
} from '@3d-editor/core';
import { run, viewport } from '../../editor/editor';
import { shownFrame } from '../../editor/shown-frame';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { NumberField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import {
  NO_KEYS,
  choose,
  choosesAll,
  keyRefs,
  keysOf,
  presentKeys,
  type KeySelection,
} from '../../ui/time/dope-rows';
import { dopeStateOf } from '../../ui/time/dope-state';
import {
  TIME_COLORS,
  paintGround,
  paintOutside,
  paintPlayhead,
  paintRuler,
  rulerHeight,
} from '../../ui/time/paint';
import { sceneMarks } from '../../ui/time/ruler-marks';
import type { TimeDrag, TimeMap, TimePoint } from '../../ui/time/time-canvas';
import { TimeCanvasView, TimeSlider, TimeUnitButton, timeUnit } from '../../ui/time/TimeCanvasView';
import { formatFrame, snapFrame, sortedFrames, type TimeCount } from '../../ui/time/time-view';
import { timeViewOf, useTimeCanvas } from '../../ui/time/use-time-canvas';
import { poseStateOf } from '../pose-state';
import { PinRow, useHeldBars } from '../../ui/time/PinBars';
import { GraphNames } from './GraphNames';
import {
  boxOf,
  changeEdits,
  channelColor,
  editedCurves,
  editedSelection,
  fitValues,
  fromScale,
  handleEdit,
  isAngle,
  lockedChannels,
  normOf,
  ofBones,
  shownChannels,
  toScale,
  valueTicks,
  type GraphCurve,
  type KeyAt,
  type KeyChange,
  type ValueView,
} from './model';
import { handlesOf, paintCurve, paintCurveKeys, type HandlePlace } from './paint';
import { graphStateOf } from './state';
import '../stage.css';

/*
 * Graph Editor (docs/film-interface.md): how things move. The curves of what is selected over time, keys
 * and handles to drag. What a drag shows, in the graph and in the viewport, is what one operator stores on
 * release; nothing is in the document before.
 */

const REACH = 8;
const TOUCH_REACH = 20;
/** The scale of the values, at the right: dragged up and down it stretches them. */
const AXIS_W = 46;

/** What is being dragged: never in the document before the release. */
interface Live {
  edits?: KeyEdit[];
  curves?: Map<string, FCurve>;
  selection?: KeySelection;
  box?: { x0: number; y0: number; x1: number; y1: number };
  note?: string;
  snapped?: number | null;
  /** A curve under the pointer. */
  near?: string;
}

const INTERPOLATIONS: [string, string][] = [
  ['CONSTANT', 'Hold'],
  ['LINEAR', 'Linear'],
  ['BEZIER', 'Bezier'],
  ['SINE', 'Sine'],
  ['QUAD', 'Quadratic'],
  ['CUBIC', 'Cubic'],
  ['QUART', 'Quartic'],
  ['QUINT', 'Quintic'],
  ['EXPO', 'Exponential'],
  ['CIRC', 'Circular'],
  ['BACK', 'Back (overshoots)'],
  ['BOUNCE', 'Bounce'],
  ['ELASTIC', 'Elastic'],
];
const EASINGS: [string, string][] = [
  ['AUTO', 'Automatic ease'],
  ['EASE_IN', 'Ease in'],
  ['EASE_OUT', 'Ease out'],
  ['EASE_IN_OUT', 'Ease in and out'],
];
const HANDLES: [string, string][] = [
  ['AUTO_CLAMPED', 'Auto, clamped'],
  ['AUTO', 'Auto'],
  ['VECTOR', 'Vector'],
  ['ALIGNED', 'Aligned'],
  ['FREE', 'Free'],
];
const ENDS: [string, string][] = [
  ['CONSTANT', 'Hold the ends'],
  ['LINEAR', 'Go on straight'],
  ['CYCLIC', 'Repeat'],
];

/** A list whose value is what all chosen things share; "Mixed" when they differ. */
function Shared(p: {
  label: string;
  short: string;
  value: string | null;
  options: readonly [string, string][];
  testId: string;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  const known = p.options.some(([v]) => v === p.value);
  return (
    <select
      class="select"
      aria-label={p.label}
      title={p.label}
      data-testid={p.testId}
      disabled={p.disabled}
      value={known ? p.value! : ''}
      onChange={(e) => {
        const v = (e.target as HTMLSelectElement).value;
        if (v) p.onChange(v);
      }}
    >
      {!known && <option value="">{p.disabled ? p.short : 'Mixed'}</option>}
      {p.options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

const same = <T,>(list: readonly T[]): T | null =>
  list.length && list.every((x) => x === list[0]) ? list[0] : null;

export function GraphEditor({ s }: PanelProps) {
  const revision = sceneRevisionOf(s).value;
  const film = filmRevisionOf(s).value;
  const state = graphStateOf(s);
  const { selection: chosenSignal } = dopeStateOf(s);
  const posing = s.state.$mode.value === 'POSE';
  const bones = poseStateOf(s).bones.value;
  const ids = s.state.$selectedIds.value;
  const scene = s.doc.getScene();
  const range = { start: scene.frame_start, end: scene.frame_end };
  const count: TimeCount = { unit: timeUnit.value, fps: scene.fps, origin: scene.frame_start };
  const only = posing && bones.length ? bones.join('\n') : '';

  const groups = useMemo(
    () => ofBones(channelsOf(s.doc, ids), only ? new Set(only.split('\n')) : null),
    [s, revision, ids, only],
  );
  const pins = useHeldBars(s, ids);
  const by = state.shown.value;
  const locks = state.locked.value;
  const shown = useMemo(() => shownChannels(groups, by), [groups, by]);
  const locked = useMemo(() => lockedChannels(groups, locks), [groups, locks]);
  const normalized = state.normalized.value;
  // the scale of a curve rests while its keys are dragged, and is measured anew after
  const curves = useMemo<GraphCurve[]>(() => {
    const out: GraphCurve[] = [];
    let place = 0;
    const walk = (list: readonly ChannelGroup[]) => {
      for (const g of list) {
        for (const channel of g.channels) {
          const n = place++;
          if (!channel.curve || !shown.has(channel.key) || out.some((c) => c.channel.key === channel.key))
            continue;
          out.push({
            channel,
            fc: channel.curve,
            color: channelColor(channel, n),
            norm: normalized ? normOf(channel.curve) : { scale: 1, offset: 0 },
            locked: locked.has(channel.key),
          });
        }
        walk(g.groups);
      }
    };
    walk(groups);
    return out;
  }, [groups, shown, locked, normalized]);
  const free = useMemo(() => curves.filter((c) => !c.locked), [curves]);
  const channels: AnimChannel[] = free.map((c) => c.channel);
  const angles = !normalized && curves.length > 0 && curves.every((c) => isAngle(c.channel.path));
  const marks = useMemo(() => sceneMarks(s.doc), [s, film]);
  const top = rulerHeight(marks);

  // another selection has other values: show them whole
  const what = `${ids.join()}|${only}|${normalized}`;
  const before = useRef(what);
  useEffect(() => {
    if (before.current !== what) state.values.value = null;
    before.current = what;
  }, [what]);

  const live = useRef<Live>({});
  const sel = presentKeys(channels, chosenSignal.value);
  const present = () => presentKeys(channels, chosenSignal.peek());
  const box = boxOf(free, sel);

  // ---------------------------------------------------------------- the scale of the values

  const heightOf = (m: Pick<TimeMap, 'height'>) => Math.max(1, m.height - top);
  const auto = useMemo(() => {
    let of: { h: number; view: ValueView } | null = null;
    return (h: number) =>
      (of?.h === h ? of : (of = { h, view: fitValues(curves, h, range, angles ? 0.05 : 1e-3) })).view;
  }, [curves, range.start, range.end]);
  const valuesOf = (m: Pick<TimeMap, 'height'>): ValueView => state.values.peek() ?? auto(heightOf(m));
  const mapY = (m: Pick<TimeMap, 'height'>) => {
    const v = valuesOf(m);
    const mid = top + heightOf(m) / 2;
    return {
      y: (value: number) => mid - (value - v.mid) * v.ppv,
      value: (y: number) => v.mid - (y - mid) / v.ppv,
      v,
    };
  };
  const zoomValues = (k: number, y: number, m: TimeMap) => {
    const { v, value } = mapY(m);
    const at = value(y);
    const ppv = Math.max(1e-6, Math.min(1e9, v.ppv * k));
    state.values.value = { ppv, mid: at + (v.mid - at) * (v.ppv / ppv) };
  };
  const freeze = (m: TimeMap) => (state.values.value = valuesOf(m));
  void state.values.value;

  // ---------------------------------------------------------------- gestures: shown, then stored once

  const redraw = () => refs.canvas.current?.invalidate();
  const show = (edits: KeyEdit[], more: Partial<Live> = {}) => {
    let made: Map<string, FCurve>;
    try {
      made = editedCurves(free, edits);
    } catch {
      // two keys would share a frame: what was shown last stays
      return;
    }
    live.current = { edits, curves: made, selection: editedSelection(present(), edits), ...more };
    viewport.engine?.setPreview({ curves: made });
    redraw();
  };
  const settle = (store: boolean) => {
    const { edits, selection } = live.current;
    live.current = {};
    viewport.engine?.setPreview(null);
    if (store && edits?.length && run('anim.keyframes_edit', { keys: edits }, 'ui') && selection)
      chosenSignal.value = selection;
    redraw();
  };
  const change = (c: KeyChange) => {
    const edits = changeEdits(free, present(), c);
    if (!edits.length) return;
    live.current = { edits, selection: editedSelection(present(), edits) };
    settle(true);
  };
  const editAll = (part: Omit<KeyEdit, 'curve' | 'frame'>) => {
    const keys = keyRefs(present()).map((k) => ({ curve: k.fcurve, frame: k.frame, ...part }));
    if (keys.length) run('anim.keyframes_edit', { keys }, 'ui');
  };
  const remove = () => {
    if (keyRefs(present()).length) editAll({ remove: true });
    chosenSignal.value = NO_KEYS;
  };

  // ---------------------------------------------------------------- painting

  const paint = (g: CanvasRenderingContext2D, m: TimeMap) => {
    const { y, v } = mapY(m);
    const now = live.current;
    const chosen = now.selection ?? sel;
    paintGround(g, m, count);
    const ticks = valueTicks(v, heightOf(m), angles);
    for (const t of ticks) {
      g.fillStyle = Math.abs(t.value) < 1e-9 ? '#4a4a4a' : TIME_COLORS.line;
      g.fillRect(0, Math.round(y(t.value)), m.width, 1);
    }
    paintOutside(g, m, range);
    const marked = curves.some((c) => chosen.get(c.channel.key)?.size);
    // curves with chosen keys lie over the others
    const order = [...curves].sort(
      (a, b) => (chosen.get(a.channel.key)?.size ? 1 : 0) - (chosen.get(b.channel.key)?.size ? 1 : 0),
    );
    for (const c of order)
      paintCurve(
        g,
        c,
        now.curves?.get(c.channel.key) ?? c.fc,
        m,
        y,
        now.near === c.channel.key || (marked && !!chosen.get(c.channel.key)?.size),
      );
    for (const c of order)
      paintCurveKeys(
        g,
        c,
        now.curves?.get(c.channel.key) ?? c.fc,
        chosen.get(c.channel.key),
        m,
        y,
        !c.locked,
      );
    // the box round several keys: its sides stretch them
    if (box && !now.edits && !now.box && box.keys > 1) {
      const r = frameBox(m)!;
      g.strokeStyle = 'rgba(255,180,94,0.45)';
      g.lineWidth = 1;
      g.strokeRect(r.x0 + 0.5, r.y0 + 0.5, r.x1 - r.x0, r.y1 - r.y0);
      g.fillStyle = '#ffb45e';
      for (const [x, at] of grips(r)) g.fillRect(x - 3, at - 3, 6, 6);
    }
    // where the first chosen key and its handle on the right are (browser tests press there)
    const first = curves.find((c) => chosen.get(c.channel.key)?.size);
    const spots: string[] = [];
    if (first) {
      const fc = now.curves?.get(first.channel.key) ?? first.fc;
      const key = fc.keyframes.find((k) => chosen.get(first.channel.key)!.has(k.frame));
      if (key) {
        spots.push(`${m.toX(key.frame)},${y(toScale(first.norm, key.value))}`);
        const right = handlesOf(first, fc, key.frame, m, y).find((h) => h.side === 'right');
        if (right) spots.push(`${right.x},${right.y}`);
      }
    }
    g.canvas.dataset.key = spots[0] ?? '';
    g.canvas.dataset.handle = spots[1] ?? '';
    // the scale over all that
    g.fillStyle = 'rgba(38,38,38,0.86)';
    g.fillRect(m.width - AXIS_W, top, AXIS_W, m.height);
    g.font = '10px system-ui, sans-serif';
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.fillStyle = TIME_COLORS.text;
    for (const t of ticks) g.fillText(t.label, m.width - 6, Math.round(y(t.value)));
    paintRuler(g, { ...m, top }, count, marks);
  };

  const paintOver = (g: CanvasRenderingContext2D, m: TimeMap) => {
    const frame = s.state.$frame.peek();
    paintPlayhead(g, m, frame, count);
    const { box: b, note, snapped, curves: made } = live.current;
    if (!b && curves.length <= 12) {
      // where each curve is now
      const { y } = mapY(m);
      for (const c of curves) {
        const value = evaluateFCurve((made?.get(c.channel.key) ?? c.fc) as FCurve, frame);
        if (value === undefined) continue;
        g.fillStyle = c.color;
        g.beginPath();
        g.arc(m.toX(frame), y(toScale(c.norm, value)), 2.4, 0, 7);
        g.fill();
      }
    }
    if (b) {
      g.fillStyle = TIME_COLORS.box;
      g.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
      g.strokeStyle = TIME_COLORS.boxEdge;
      g.lineWidth = 1;
      g.setLineDash([4, 3]);
      g.strokeRect(b.x0 + 0.5, b.y0 + 0.5, b.x1 - b.x0, b.y1 - b.y0);
      g.setLineDash([]);
    }
    if (snapped != null) {
      g.fillStyle = TIME_COLORS.keyAtFrame;
      g.fillRect(m.toX(snapped) - 0.5, top, 1, m.height);
    }
    if (note) {
      g.font = '11px system-ui, sans-serif';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      const w = g.measureText(note).width + 12;
      g.fillStyle = 'rgba(20,20,20,0.92)';
      g.beginPath();
      g.roundRect(m.width - AXIS_W - w - 6, top + 5, w, 18, 4);
      g.fill();
      g.fillStyle = '#ffd9b0';
      g.fillText(note, m.width - AXIS_W - w, top + 14.5);
    }
  };

  // ---------------------------------------------------------------- what is where

  type Box = { x0: number; y0: number; x1: number; y1: number };
  const PAD = 12;
  function frameBox(m: TimeMap): Box | null {
    if (!box || box.keys < 2) return null;
    const { y } = mapY(m);
    return { x0: m.toX(box.f0) - PAD, x1: m.toX(box.f1) + PAD, y0: y(box.v1) - PAD, y1: y(box.v0) + PAD };
  }
  function grips(r: Box): [number, number, 'left' | 'right' | 'up' | 'down'][] {
    const [cx, cy] = [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
    return [
      ...(box && box.f1 > box.f0
        ? ([
            [r.x0, cy, 'left'],
            [r.x1, cy, 'right'],
          ] as const)
        : []),
      ...(box && box.v1 - box.v0 > 1e-9
        ? ([
            [cx, r.y0, 'up'],
            [cx, r.y1, 'down'],
          ] as const)
        : []),
    ].map(([x, y, side]) => [x, y, side]);
  }
  const reach = (p: TimePoint) => (p.touch ? TOUCH_REACH : REACH);

  const gripAt = (p: TimePoint, m: TimeMap) => {
    const r = frameBox(m);
    return r ? grips(r).find(([x, y]) => Math.hypot(p.x - x, p.y - y) <= reach(p))?.[2] : undefined;
  };
  const keyAt = (p: TimePoint, m: TimeMap): KeyAt | null => {
    const { y } = mapY(m);
    const chosen = present();
    let best: (KeyAt & { d: number }) | null = null;
    for (const curve of free)
      for (const key of curve.fc.keyframes) {
        const dx = m.toX(key.frame) - p.x;
        if (Math.abs(dx) > reach(p)) continue;
        // of two keys on one spot the chosen one is taken
        const d =
          Math.hypot(dx, y(toScale(curve.norm, key.value)) - p.y) -
          (chosen.get(curve.channel.key)?.has(key.frame) ? 1.5 : 0);
        if (d <= reach(p) && (!best || d < best.d)) best = { curve, key, d };
      }
    return best;
  };
  const handleAt = (p: TimePoint, m: TimeMap): { curve: GraphCurve; h: HandlePlace } | null => {
    const { y } = mapY(m);
    let best: { curve: GraphCurve; h: HandlePlace; d: number } | null = null;
    for (const curve of free)
      for (const frame of present().get(curve.channel.key) ?? [])
        for (const h of handlesOf(curve, curve.fc, frame, m, y)) {
          const d = Math.hypot(h.x - p.x, h.y - p.y);
          if (d <= reach(p) && (!best || d < best.d)) best = { curve, h, d };
        }
    return best;
  };
  const curveAt = (p: TimePoint, m: TimeMap): GraphCurve | null => {
    const { y } = mapY(m);
    let best: { c: GraphCurve; d: number } | null = null;
    for (const c of free)
      // (a steep curve is near where it is a pixel or two further along)
      for (const dx of [-3, 0, 3]) {
        const v = evaluateFCurve(c.fc as FCurve, m.toFrame(p.x + dx));
        if (v === undefined) continue;
        const d = Math.hypot(dx, y(toScale(c.norm, v)) - p.y);
        if (d <= reach(p) && (!best || d < best.d)) best = { c, d };
      }
    return best?.c ?? null;
  };
  const oneKey = (at: KeyAt): KeySelection => new Map([[at.curve.channel.key, new Set([at.key.frame])]]);

  const valueText = (c: GraphCurve, value: number) =>
    isAngle(c.channel.path) ? `${((value * 180) / Math.PI).toFixed(1)}°` : value.toFixed(3);

  const dragKeys = (from: TimePoint, at: KeyAt, m0: TimeMap): TimeDrag => {
    freeze(m0);
    const chosen = present();
    const v0 = mapY(m0).value(from.y);
    const start = toScale(at.curve.norm, at.key.value);
    const stops = sortedFrames([
      Math.round(s.state.frame),
      ...marks.markers.map((k) => k.frame),
      ...marks.shots.flatMap((x) => [x.start, x.end]),
      ...free.flatMap((c) =>
        c.fc.keyframes.map((k) => k.frame).filter((f) => !chosen.get(c.channel.key)?.has(f)),
      ),
    ]);
    return {
      move(p, m) {
        let df = p.frame - from.frame;
        let dv = mapY(m).value(p.y) - v0;
        // Shift keeps to the way it went further
        if (p.mods.shift) {
          if (Math.abs(p.x - from.x) > Math.abs(p.y - from.y)) dv = 0;
          else df = 0;
        }
        const free1 = p.mods.ctrl;
        const goal = at.key.frame + df;
        const to = free1
          ? { frame: Math.round(goal * 100) / 100, snapped: null }
          : df
            ? snapFrame(goal, stops, m.view.ppf)
            : { frame: at.key.frame, snapped: null };
        const between = free1 || to.snapped !== null || !Number.isInteger(at.key.frame);
        show(changeEdits(free, chosen, { delta: [to.frame - at.key.frame, dv], between }), {
          snapped: to.snapped,
          note: `${formatFrame(to.frame, count)}   ${valueText(at.curve, fromScale(at.curve.norm, start + dv))}`,
        });
      },
      commit: () => settle(true),
      cancel: () => settle(false),
    };
  };

  const dragHandle = (curve: GraphCurve, frame: number, side: HandleSide, m0: TimeMap): TimeDrag => {
    freeze(m0);
    const key = curve.fc.keyframes.find((k) => k.frame === frame)!;
    return {
      move(p, m) {
        const value = fromScale(curve.norm, mapY(m).value(p.y));
        const e = handleEdit(curve.fc, frame, side, [p.frame - frame, value - key.value], p.mods.ctrl);
        if (e) show([{ ...e, curve: curve.channel.key }]);
      },
      commit: () => settle(true),
      cancel: () => settle(false),
    };
  };

  const dragBox = (from: TimePoint, side: 'left' | 'right' | 'up' | 'down', m0: TimeMap): TimeDrag => {
    freeze(m0);
    const b = box!;
    const chosen = present();
    const inTime = side === 'left' || side === 'right';
    const pivot: [number, number] = [side === 'left' ? b.f1 : b.f0, side === 'down' ? b.v1 : b.v0];
    const v0 = mapY(m0).value(from.y);
    return {
      move(p, m) {
        // Alt scales about the middle
        const mid = p.mods.alt;
        const at: [number, number] = mid ? [(b.f0 + b.f1) / 2, (b.v0 + b.v1) / 2] : pivot;
        let k: number;
        if (inTime) {
          const edge = side === 'left' ? b.f0 : b.f1;
          const to = edge + p.frame - from.frame;
          k = Math.max(0.02, ((p.mods.ctrl ? to : Math.round(to)) - at[0]) / (edge - at[0]));
        } else {
          const edge = side === 'down' ? b.v0 : b.v1;
          k = (edge + mapY(m).value(p.y) - v0 - at[1]) / (edge - at[1]);
        }
        show(
          changeEdits(free, chosen, { scale: inTime ? [k, 1] : [1, k], pivot: at, between: p.mods.ctrl }),
          {
            note: `${inTime ? 'Time' : 'Value'} ×${k.toFixed(2)}`,
          },
        );
      },
      commit: () => settle(true),
      cancel: () => settle(false),
    };
  };

  const dragChoice = (from: TimePoint): TimeDrag => {
    const was = present();
    const mode = from.mods.ctrl ? 'remove' : from.mods.shift || from.touch ? 'add' : 'set';
    const end = (done: boolean) => {
      const { selection } = live.current;
      live.current = {};
      if (done && selection) chosenSignal.value = selection;
      redraw();
    };
    return {
      move(p, m) {
        const { y } = mapY(m);
        const b = {
          x0: Math.min(from.x, p.x),
          x1: Math.max(from.x, p.x),
          y0: Math.max(top, Math.min(from.y, p.y)),
          y1: Math.max(from.y, p.y),
        };
        const inside = new Map<string, Set<number>>();
        for (const c of free)
          for (const k of c.fc.keyframes) {
            const [x, at] = [m.toX(k.frame), y(toScale(c.norm, k.value))];
            if (x < b.x0 || x > b.x1 || at < b.y0 || at > b.y1) continue;
            if (!inside.has(c.channel.key)) inside.set(c.channel.key, new Set());
            inside.get(c.channel.key)!.add(k.frame);
          }
        live.current = { box: b, selection: choose(was, inside, mode) };
        redraw();
      },
      commit: () => end(true),
      cancel: () => end(false),
    };
  };

  const scrub = (p: TimePoint) => (s.state.frame = Math.max(-100_000, Math.round(p.frame)));
  const onAxis = (p: { x: number; y: number }, m: TimeMap) => p.x > m.width - AXIS_W && p.y >= top;
  const addKey = (c: GraphCurve, frame: number) => {
    const edit = { curve: c.channel.key, frame };
    // (a key put into a curve leaves its shape as it is)
    if (run('anim.keyframes_edit', { keys: [edit] }, 'ui'))
      chosenSignal.value = new Map([[c.channel.key, new Set([frame])]]);
  };

  const all = keysOf(channels);
  const refs = useTimeCanvas(
    {
      view: timeViewOf(s, 'scene'),
      range,
      extent: extentOfAll(curves),
      zooms: true,
      top,
      values: {
        pan(dy) {
          const c = refs.canvas.current;
          if (!c || !dy) return;
          const v = valuesOf(c.map());
          state.values.value = { ppv: v.ppv, mid: v.mid - dy / v.ppv };
        },
      },
      paint,
      paintOver,
      press(p, m) {
        if (p.y < top) scrub(p);
        else if (!p.touch && !onAxis(p, m) && !gripAt(p, m) && !handleAt(p, m)) {
          const at = keyAt(p, m);
          if (at && p.mods.shift) chosenSignal.value = choose(present(), oneKey(at), 'toggle');
          else if (at && !choosesAll(present(), oneKey(at))) chosenSignal.value = oneKey(at);
        }
      },
      click(p, m, n) {
        if (p.y < top) {
          if (n === 2) refs.canvas.current?.fit();
          return;
        }
        if (onAxis(p, m)) {
          if (n === 2) state.values.value = null;
          return;
        }
        if (gripAt(p, m) || handleAt(p, m)) return;
        const at = keyAt(p, m);
        const line = at ? null : curveAt(p, m);
        if (at && !p.mods.shift) chosenSignal.value = oneKey(at);
        else if (line && (n === 2 || p.mods.ctrl)) addKey(line, Math.round(p.frame));
        // a curve's line stands for all its keys
        else if (line)
          chosenSignal.value = choose(present(), keysOf([line.channel]), p.mods.shift ? 'toggle' : 'set');
        else if (!at && !p.mods.shift) chosenSignal.value = NO_KEYS;
      },
      hold(p, m) {
        const at = p.y >= top && !onAxis(p, m) ? keyAt(p, m) : null;
        if (at) chosenSignal.value = choose(present(), oneKey(at), 'toggle');
        else if (p.y >= top) {
          live.current = { box: { x0: p.x - 12, x1: p.x + 12, y0: p.y - 12, y1: p.y + 12 } };
          redraw();
          const clear = () => {
            if (live.current.box && !live.current.selection) live.current = {};
            redraw();
          };
          window.addEventListener('pointerup', clear, { once: true });
        }
      },
      drag(from, m, held) {
        if (from.y < top) return { move: scrub, commit: () => undefined };
        if (onAxis(from, m)) {
          let last = from.y;
          return {
            move(p, m1) {
              zoomValues(Math.exp((p.y - last) * -0.012), top + heightOf(m1) / 2, m1);
              last = p.y;
            },
            commit: () => undefined,
          };
        }
        const h = handleAt(from, m);
        const at = keyAt(from, m);
        if (h && !at) return dragHandle(h.curve, h.h.frame, h.h.side, m);
        const grip = gripAt(from, m);
        if (grip && !at) return dragBox(from, grip, m);
        if (at) {
          if (from.touch && !choosesAll(present(), oneKey(at))) chosenSignal.value = oneKey(at);
          return choosesAll(present(), oneKey(at)) ? dragKeys(from, at, m) : null;
        }
        return !from.touch || held ? dragChoice(from) : null;
      },
      wheel(e, p, m) {
        if (!onAxis(p, m) && !e.altKey) return false;
        const d = Math.max(-50, Math.min(50, e.deltaY || e.deltaX));
        zoomValues(Math.exp(-d * 0.005), p.y, m);
        return true;
      },
      cursor(p, m) {
        if (p.y < top) return 'col-resize';
        if (onAxis(p, m)) return 'ns-resize';
        if (handleAt(p, m)) return 'crosshair';
        const at = keyAt(p, m);
        const grip = at ? undefined : gripAt(p, m);
        if (grip) return grip === 'left' || grip === 'right' ? 'ew-resize' : 'ns-resize';
        const near = at ? undefined : curveAt(p, m)?.channel.key;
        if (live.current.near !== near && !live.current.edits && !live.current.box) {
          live.current = { near };
          redraw();
        }
        return at ? 'move' : near ? 'pointer' : 'default';
      },
    },
    () => ({ frame: s.state.$frame.value, playing: s.view.playing.value }),
  );

  // ---------------------------------------------------------------- keys and the header

  const fit = () => {
    const m = refs.canvas.current?.map();
    const b = boxOf(free, present());
    if (!b || b.keys < 2 || !m) {
      state.values.value = null;
      refs.canvas.current?.fit();
      return;
    }
    refs.canvas.current?.fit({ start: b.f0, end: b.f1 });
    const chosen = curves.filter((c) => present().get(c.channel.key)?.size);
    state.values.value = fitValues(chosen, heightOf(m), { start: b.f0, end: b.f1 });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    const c = refs.canvas.current;
    const act = (): boolean => {
      if (e.ctrlKey || e.metaKey) return false;
      if (e.code === 'KeyA' || e.key === 'a') {
        chosenSignal.value = e.altKey ? NO_KEYS : all;
        return true;
      }
      if (e.altKey) {
        const far = e.shiftKey ? 10 : 1;
        const x = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        const y = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
        // up and down by a pixel, whatever the scale
        if (x || y) change({ delta: [x * far, c ? (y * far) / valuesOf(c.map()).ppv : 0] });
        return !!(x || y);
      }
      if (e.key === 'Delete' || e.key === 'Backspace' || e.key === 'x') remove();
      else if (e.key === 'Home') fit();
      else if (e.key === 'n') state.normalized.value = !state.normalized.peek();
      else if (e.key === '+' || e.key === '=') c?.zoom(1.4);
      else if (e.key === '-') c?.zoom(1 / 1.4);
      else return false;
      return true;
    };
    if (!act()) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const picked: { c: GraphCurve; k: Keyframe }[] = free.flatMap((c) =>
    c.fc.keyframes.filter((k) => sel.get(c.channel.key)?.has(k.frame)).map((k) => ({ c, k })),
  );
  const one = picked.length === 1 ? picked[0] : null;
  const none = !picked.length;
  const eased = same(picked.map((x) => x.k.interpolation));
  const hasEase = eased !== null && !['CONSTANT', 'BEZIER'].includes(eased);
  const ends = same(
    (none ? free : free.filter((c) => sel.get(c.channel.key)?.size)).map((c) => c.fc.extrapolation),
  );
  const setEnds = (type: string) => {
    const of = none ? free : free.filter((c) => sel.get(c.channel.key)?.size);
    run('anim.extrapolation_set', { curves: of.map((c) => c.channel.key), type }, 'ui');
  };
  const angle = one ? isAngle(one.c.channel.path) : false;

  return (
    <div
      class="column dope"
      style={{ height: '100%' }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
      data-testid="graph-editor"
    >
      <div class="area-header time-header graph-header">
        <Shared
          label="How the chosen keys lead to the next"
          short="Interpolation"
          testId="graph-interpolation"
          value={eased}
          options={INTERPOLATIONS}
          disabled={none}
          onChange={(v) => editAll({ interpolation: v as Keyframe['interpolation'] })}
        />
        {hasEase && (
          <Shared
            label="At which end it eases"
            short="Easing"
            testId="graph-easing"
            value={same(picked.map((x) => x.k.easing ?? 'AUTO'))}
            options={EASINGS}
            onChange={(v) => editAll({ easing: v as KeyEdit['easing'] })}
          />
        )}
        <Shared
          label="Handles of the chosen keys"
          short="Handles"
          testId="graph-handles"
          value={same(
            picked.map(({ k }) =>
              (k.handle_left_type ?? 'AUTO_CLAMPED') === (k.handle_right_type ?? 'AUTO_CLAMPED')
                ? (k.handle_right_type ?? 'AUTO_CLAMPED')
                : 'MIXED',
            ),
          )}
          options={HANDLES}
          disabled={none}
          onChange={(v) =>
            editAll({
              handle_left_type: v as KeyEdit['handle_left_type'],
              handle_right_type: v as KeyEdit['handle_right_type'],
            })
          }
        />
        <Shared
          label="Before the first and after the last key"
          short="Ends"
          testId="graph-ends"
          value={ends}
          options={ENDS}
          disabled={!free.length}
          onChange={setEnds}
        />
        {one && (
          <span class="dope-range">
            <span class="hint">Frame</span>
            <NumberField
              value={one.k.frame}
              testId="graph-frame"
              precision={Number.isInteger(one.k.frame) ? 0 : 2}
              step={1}
              onChange={(v, f) => f && change({ delta: [v - one.k.frame, 0], between: true })}
            />
            <span class="hint">Value</span>
            <NumberField
              value={one.k.value}
              testId="graph-value"
              unit={angle ? '°' : ''}
              toDisplay={angle ? (v) => (v * 180) / Math.PI : undefined}
              fromDisplay={angle ? (v) => (v * Math.PI) / 180 : undefined}
              onChange={(v, f) => f && editAll({ value: v })}
            />
          </span>
        )}
        <button
          type="button"
          class="btn flat"
          disabled={none}
          title="Delete the chosen keys (X)"
          onClick={remove}
        >
          Delete
        </button>
        <span class="hint" role="status" data-testid="graph-status">
          {picked.length > 1
            ? `${picked.length} keys`
            : one
              ? one.c.channel.label
              : curves.length
                ? `${curves.length} curve${curves.length === 1 ? '' : 's'}`
                : ''}
        </span>
        <span style={{ marginLeft: 'auto' }} />
        <button
          type="button"
          class={`btn flat ${normalized ? 'active' : ''}`}
          aria-pressed={normalized}
          title="Every curve between −1 and 1, so that small and large ones compare (N)"
          data-testid="graph-normalize"
          onClick={() => (state.normalized.value = !normalized)}
        >
          Normalize
        </button>
        <button
          type="button"
          class="btn flat icon"
          title="Show everything, or the chosen keys (Home)"
          aria-label="Show everything, or the chosen keys"
          data-testid="graph-fit"
          onClick={fit}
        >
          <Icon name="fit" />
        </button>
        <TimeUnitButton />
      </div>
      <div class="dope-body">
        <GraphNames
          groups={groups}
          state={state}
          shown={shown}
          locked={locked}
          top={top}
          selection={sel}
          onChoose={(list, more) => {
            const keys = keysOf(list);
            chosenSignal.value = choose(present(), keys, more ? 'toggle' : 'set');
          }}
          pins={pins}
          pinRow={(bar, depth) => (
            <PinRow
              key={`${bar.arm}/${bar.id}`}
              s={s}
              bar={bar}
              depth={depth}
              view={timeViewOf(s, 'scene')}
              range={range}
              graph={refs.canvas.current?.map().width ?? 0}
            />
          )}
        />
        <TimeCanvasView refs={refs} testId="graph" label="Curves over time">
          <TimeSlider
            frame={() => shownFrame(s)}
            range={range}
            count={count}
            height={top}
            onFrame={(f) => (s.state.frame = f)}
          />
          {!curves.length && (
            <div class="dope-empty" style={{ top: `${top + 12}px` }} data-testid="graph-empty">
              <p>
                {groups.length
                  ? 'Click a name on the left to see its curves, or choose bones in Pose Mode.'
                  : 'Nothing that is selected is animated. Select something and press I in the viewport to key it.'}
              </p>
            </div>
          )}
        </TimeCanvasView>
      </div>
    </div>
  );
}

/** How far keys reach in time. */
function extentOfAll(curves: readonly GraphCurve[]) {
  let [start, end] = [Infinity, -Infinity];
  for (const c of curves)
    for (const k of c.fc.keyframes) {
      start = Math.min(start, k.frame);
      end = Math.max(end, k.frame);
    }
  return start <= end ? { start, end } : undefined;
}
