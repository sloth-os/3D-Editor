import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  nlaStripInfluence,
  stripRound,
  tracksOf,
  type NlaStripData,
  type NlaTrackData,
  type ObjectData,
  type StripTiming,
} from '@3d-editor/core';
import { toast } from '../../app/store';
import { run, viewport } from '../../editor/editor';
import { shownFrame } from '../../editor/shown-frame';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { TextField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import {
  TIME_COLORS,
  paintGround,
  paintKeys,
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
import {
  NEW_TRACK,
  clipOwners,
  clipRows,
  dragEnd,
  dragFade,
  moveStrips,
  retimeStrip,
  stripStops,
  stripText,
  type ClipRow,
  type StripChange,
} from './model';
import { placeClip } from './place';
import { CLIP_MIME, clipStateOf, draggedClip } from './state';
import { StripDetails } from './StripDetails';
import '../stage.css';

/*
 * Clip editor (docs/film-interface.md): the clips an object plays, on tracks over each other, the upper
 * ones over those below. Strips are moved, trimmed, repeated, cut and faded into each other; every drag
 * is shown in the viewport as it will be stored and is one operator on release.
 */

const FILL = { REPLACE: '#46699c', ADD: '#4a7f55', COMBINE: '#735a9e' } as const;
const REACH = 6;
const TOUCH_REACH = 16;
const PAD = 3;

const rowHeight = (): number => (window.matchMedia?.('(pointer: coarse)').matches ? 38 : 28);

/** What is being dragged, for the painting: never in the document before the release. */
interface Live {
  object?: string;
  tracks?: NlaTrackData[];
  blocked?: NlaStripData | null;
  snapped?: number | null;
  note?: string;
  /** A clip of the library over the tracks. */
  drop?: { row: number; start: number; end: number; name: string; ok: boolean };
}

interface Hit {
  row: Extract<ClipRow, { kind: 'track' }>;
  strip: NlaStripData;
  part: 'body' | 'left' | 'right' | 'fadeIn' | 'fadeOut';
}

export function ClipEditor({ s }: PanelProps) {
  const revision = sceneRevisionOf(s).value;
  const film = filmRevisionOf(s).value;
  const state = clipStateOf(s);
  const ids = s.state.$selectedIds.value;
  const scene = s.doc.getScene();
  const range = { start: scene.frame_start, end: scene.frame_end };
  const count: TimeCount = { unit: timeUnit.value, fps: scene.fps, origin: scene.frame_start };
  const [ROW] = useState(rowHeight);
  const rows = useMemo(() => clipRows(s.doc, clipOwners(s.doc, ids)), [s, revision, ids]);
  const clips = useMemo(() => new Map(s.doc.listActions().map((a) => [a.id, a])), [s, revision]);
  const marks = useMemo(() => sceneMarks(s.doc), [s, film]);
  const top = rulerHeight(marks);
  const live = useRef<Live>({});

  // the chosen strips that are still there
  const picked = state.chosen.value;
  const chosen = useMemo(() => {
    if (!picked) return null;
    const o = s.doc.getObject(picked.object);
    const all = o ? tracksOf(o).flatMap((t) => t.strips.map((x) => x.id)) : [];
    const there = picked.ids.filter((id) => all.includes(id));
    return o && there.length ? { object: o, ids: new Set(there) } : null;
  }, [picked, rows]);
  const one = useMemo(() => {
    if (!chosen || chosen.ids.size !== 1) return null;
    const [id] = chosen.ids;
    for (const track of tracksOf(chosen.object))
      for (const strip of track.strips) if (strip.id === id) return { object: chosen.object, track, strip };
    return null;
  }, [chosen]);
  const pick = (object: string, id: string, toggle: boolean) => {
    const now = chosen?.object.id === object ? [...chosen.ids] : [];
    const next = toggle ? (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]) : [id];
    state.chosen.value = next.length ? { object, ids: next } : null;
  };

  // ---------------------------------------------------------------- gestures: shown, then stored once

  const redraw = () => refs.canvas.current?.invalidate();
  const show = (object: string, change: StripChange, more: Partial<Live>) => {
    live.current = { object, tracks: change.tracks, blocked: change.blocked, ...more };
    // where it cannot stay the picture is the one before
    viewport.engine?.setPreview(change.blocked ? null : { tracks: new Map([[object, change.tracks]]) });
    redraw();
  };
  const settle = (store?: () => void) => {
    const { blocked, tracks } = live.current;
    live.current = {};
    viewport.engine?.setPreview(null);
    if (store && tracks) {
      if (blocked)
        toast(`'${blocked.name}' is there already: strips fade over at their ends, or use another track`);
      else store();
    }
    redraw();
  };

  // ---------------------------------------------------------------- painting

  const tracksShown = (r: Extract<ClipRow, { kind: 'track' }>): readonly NlaStripData[] => {
    const { object, tracks } = live.current;
    if (object !== r.object.id || !tracks) return r.track.strips;
    return tracks.find((t) => t.id === r.track.id)?.strips ?? [];
  };

  const paintStrip = (
    g: CanvasRenderingContext2D,
    m: TimeMap,
    x: NlaStripData,
    y: number,
    how: { silent: boolean; hidden?: 'ALL' | 'SOME'; on: boolean; blocked: boolean; next: number },
  ) => {
    const x0 = m.toX(x.frame_start);
    const x1 = Math.max(x0 + 3, m.toX(x.frame_end));
    if (x1 < -4 || x0 > m.width + 4) return;
    const h = ROW - 2 * PAD;
    const quiet = how.silent || x.mute;
    g.globalAlpha = quiet ? 0.4 : 1;
    // the pose it holds after its end
    if (x.extrapolation !== 'NOTHING' && how.next > x1) {
      g.fillStyle = 'rgba(150,170,200,0.16)';
      g.fillRect(x1, y + h / 2 - 2, Math.min(how.next, m.width + 4) - x1, 4);
    }
    const body = () => {
      g.beginPath();
      g.roundRect(x0, y, x1 - x0, h, 4);
    };
    g.save();
    body();
    g.clip();
    g.fillStyle = how.blocked ? '#8c4040' : FILL[x.blend_type];
    g.fillRect(x0, y, x1 - x0, h);
    // its rounds
    const round = stripRound(x) * m.view.ppf;
    if (round > 4 && x.repeat > 1) {
      g.fillStyle = 'rgba(0,0,0,0.35)';
      for (let at = x0 + round, n = 0; at < x1 - 1 && n < 2000; at += round, n++) g.fillRect(at, y, 1, h);
    }
    // how much it counts: dark over what fades
    if (x.blend_in > 0 || x.blend_out > 0 || x.influence < 1) {
      g.fillStyle = 'rgba(20,22,26,0.55)';
      g.beginPath();
      g.moveTo(x0, y);
      const steps = 24;
      const at = (f: number) => g.lineTo(m.toX(f), y + h * (1 - nlaStripInfluence(x, f)));
      for (let i = 0; i <= steps; i++) at(x.frame_start + (x.blend_in * i) / steps);
      for (let i = steps; i >= 0; i--) at(x.frame_end - (x.blend_out * i) / steps);
      g.lineTo(x1, y);
      g.closePath();
      g.fill();
    }
    if (how.hidden) {
      // keys of the object lie over it
      g.strokeStyle = how.hidden === 'ALL' ? 'rgba(255,190,80,0.6)' : 'rgba(255,190,80,0.3)';
      g.lineWidth = 2;
      g.beginPath();
      for (let at = Math.max(x0, -h) - h; at < Math.min(x1, m.width); at += 9) {
        g.moveTo(at, y + h);
        g.lineTo(at + h, y);
      }
      g.stroke();
    }
    // (beside the grip of the fade, where there is room)
    const grip = how.on ? m.toX(x.frame_start + x.blend_in) + 8 : 0;
    const from = Math.max(x0 + 5, 5, grip < x1 - 60 ? grip : 0);
    const room = Math.min(x1, m.width) - from - 3;
    if (room > 12) {
      g.font = '11px system-ui, sans-serif';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      let text = stripText(x);
      if (how.hidden) text = `${text} (under keys)`;
      if (g.measureText(text).width > room) {
        let n = text.length;
        while (n > 1 && g.measureText(`${text.slice(0, n)}…`).width > room) n--;
        text = n > 1 ? `${text.slice(0, n)}…` : '';
      }
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.fillText(text, from + 0.5, y + h / 2 + 1.5);
      g.fillStyle = '#f2f5fa';
      g.fillText(text, from, y + h / 2 + 0.5);
    }
    g.restore();
    body();
    g.strokeStyle = how.on ? '#ffb45e' : 'rgba(0,0,0,0.55)';
    g.lineWidth = how.on ? 1.75 : 1;
    g.stroke();
    if (how.on && !quiet && x1 - x0 > 26)
      for (const f of [x.frame_start + x.blend_in, x.frame_end - x.blend_out]) {
        const at = Math.min(x1 - 5, Math.max(x0 + 5, m.toX(f)));
        g.fillStyle = '#ffb45e';
        g.strokeStyle = '#1b1b1b';
        g.lineWidth = 1;
        g.beginPath();
        g.arc(at, y + 4.5, 3.4, 0, 7);
        g.fill();
        g.stroke();
      }
    g.globalAlpha = 1;
  };

  const paint = (g: CanvasRenderingContext2D, m: TimeMap) => {
    const now = live.current;
    g.fillStyle = TIME_COLORS.background;
    g.fillRect(0, 0, m.width, m.height);
    const yOf = (i: number) => top + i * ROW - m.scroll;
    rows.forEach((r, i) => {
      g.fillStyle = r.kind === 'object' ? '#333333' : i % 2 ? '#2c2c2c' : '#292929';
      g.fillRect(0, yOf(i), m.width, ROW - 1);
    });
    paintGround(g, m, count, true);
    let spot = '';
    rows.forEach((r, i) => {
      const y = yOf(i);
      if (y > m.height || y + ROW < top) return;
      if (r.kind === 'object') {
        paintKeys(g, m, r.keys, y + ROW / 2, r.over.curves ? '#e0a94a' : TIME_COLORS.key, 4);
        const fresh = now.object === r.object.id && now.tracks?.find((t) => t.id === NEW_TRACK);
        if (fresh)
          for (const x of fresh.strips)
            paintStrip(g, m, x, y + PAD, { silent: false, on: true, blocked: false, next: 0 });
        return;
      }
      const strips = [...tracksShown(r)].sort((a, b) => a.frame_start - b.frame_start);
      strips.forEach((x, k) => {
        const on = !!chosen && chosen.object.id === r.object.id && chosen.ids.has(x.id);
        paintStrip(g, m, x, y + PAD, {
          silent: r.silent,
          hidden: r.over(x.id),
          on,
          blocked: on && !!now.blocked,
          next: strips[k + 1] ? m.toX(strips[k + 1].frame_start) : Infinity,
        });
        if (on && !spot) spot = `${m.toX(x.frame_start)},${m.toX(x.frame_end)},${y + ROW / 2}`;
      });
    });
    const { drop } = now;
    if (drop) {
      const y = yOf(drop.row) + PAD;
      g.fillStyle = drop.ok ? 'rgba(255,180,94,0.35)' : 'rgba(200,80,80,0.4)';
      g.strokeStyle = drop.ok ? '#ffb45e' : '#e06060';
      g.beginPath();
      g.roundRect(m.toX(drop.start), y, Math.max(6, m.toX(drop.end) - m.toX(drop.start)), ROW - 2 * PAD, 4);
      g.fill();
      g.stroke();
      g.fillStyle = '#fff';
      g.font = '11px system-ui, sans-serif';
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      g.fillText(drop.name, m.toX(drop.start) + 7, y + ROW / 2 - PAD);
    }
    paintOutside(g, m, range);
    paintRuler(g, m, count, marks);
    // where the first chosen strip lies (browser tests take hold of it there)
    g.canvas.dataset.strip = spot;
  };

  const paintOver = (g: CanvasRenderingContext2D, m: TimeMap) => {
    paintPlayhead(g, m, s.state.$frame.peek(), count);
    const { snapped, note, blocked } = live.current;
    if (snapped != null) {
      g.fillStyle = TIME_COLORS.keyAtFrame;
      g.fillRect(m.toX(snapped) - 0.5, top, 1, m.height);
    }
    if (note) {
      g.font = '11px system-ui, sans-serif';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      const text = blocked ? `'${blocked.name}' is in the way` : note;
      const w = g.measureText(text).width + 12;
      g.fillStyle = blocked ? 'rgba(110,30,30,0.95)' : 'rgba(20,20,20,0.92)';
      g.beginPath();
      g.roundRect(m.width - w - 6, top + 4, w, 18, 4);
      g.fill();
      g.fillStyle = '#ffd9b0';
      g.fillText(text, m.width - w, top + 13.5);
    }
  };

  // ---------------------------------------------------------------- what is where

  const rowAt = (rowY: number) => (rowY < 0 ? -1 : Math.floor(rowY / ROW));
  const hit = (p: TimePoint, m: TimeMap): Hit | null => {
    const r = rows[rowAt(p.rowY)];
    if (r?.kind !== 'track') return null;
    const reach = p.touch ? TOUCH_REACH : REACH;
    const inRow = p.rowY - rowAt(p.rowY) * ROW;
    let best: { h: Hit; d: number } | null = null;
    for (const strip of r.track.strips) {
      const [x0, x1] = [m.toX(strip.frame_start), m.toX(strip.frame_end)];
      if (p.x < x0 - reach / 2 || p.x > x1 + reach / 2) continue;
      const on = !!chosen?.ids.has(strip.id);
      const wide = x1 - x0 > 26;
      const near = Math.min(reach, (x1 - x0) / 4);
      let part: Hit['part'] = 'body';
      if (on && wide && inRow < ROW * 0.45) {
        if (Math.abs(p.x - Math.max(x0 + 5, m.toX(strip.frame_start + strip.blend_in))) <= reach)
          part = 'fadeIn';
        else if (Math.abs(p.x - Math.min(x1 - 5, m.toX(strip.frame_end - strip.blend_out))) <= reach)
          part = 'fadeOut';
      }
      // (a finger trims only what is chosen already: else it would trim what it wants to move)
      if (part === 'body' && (on || !p.touch)) {
        if (Math.abs(p.x - x0) <= near) part = 'left';
        else if (Math.abs(p.x - x1) <= near) part = 'right';
      }
      const d = (on ? -100 : 0) + (part === 'body' ? 0 : -1);
      if (!best || d < best.d) best = { h: { row: r, strip, part }, d };
    }
    return best?.h ?? null;
  };

  const stops = (o: ObjectData, but: ReadonlySet<string>) =>
    sortedFrames([
      Math.round(s.state.frame),
      range.start,
      range.end,
      ...marks.markers.map((k) => k.frame),
      ...marks.shots.flatMap((x) => [x.start, x.end]),
      ...stripStops(tracksOf(o), but),
    ]);
  const to = (frame: number, at: readonly number[], m: TimeMap, free: boolean) =>
    free ? { frame: Math.round(frame * 100) / 100, snapped: null } : snapFrame(frame, at, m.view.ppf);

  const dragStrips = (from: TimePoint, h: Hit, moving: ReadonlySet<string>): TimeDrag => {
    const o = h.row.object;
    const tracks = tracksOf(o);
    const at = stops(o, moving);
    const list = tracks.flatMap((t) => t.strips.filter((x) => moving.has(x.id)));
    const onOne = tracks.filter((t) => t.strips.some((x) => moving.has(x.id))).length === 1;
    const first = Math.min(...list.map((x) => x.frame_start));
    const last = Math.max(...list.map((x) => x.frame_end));
    let delta = 0;
    let track: string | null = null;
    return {
      move(p, m) {
        const raw = p.mods.shift ? 0 : p.frame - from.frame;
        const a = to(first + raw, at, m, p.mods.ctrl);
        const b = to(last + raw, at, m, p.mods.ctrl);
        // the end that meets something decides; else the start lies on a whole frame
        const byEnd = a.snapped === null && b.snapped !== null;
        delta = raw === 0 ? 0 : byEnd ? b.frame - last : a.frame - first;
        const r = rows[rowAt(p.rowY)];
        track = null;
        if (onOne && r?.object.id === o.id && r.id !== h.row.id)
          track = r.kind === 'track' ? r.track.id : NEW_TRACK;
        show(o.id, moveStrips(tracks, moving, delta, track), {
          snapped: byEnd ? b.snapped : a.snapped,
          note: `${formatFrame(first + delta, count)} – ${formatFrame(last + delta, count)}${track === NEW_TRACK ? '   on a new track' : ''}`,
        });
      },
      commit() {
        if (!delta && !track) return settle();
        settle(() =>
          run(
            'nla.strip_move',
            {
              object: o.id,
              strips: list.map((x) => x.id),
              delta,
              ...(track === NEW_TRACK ? { new_track: true } : track ? { track } : {}),
            },
            'ui',
          ),
        );
      },
      cancel: () => settle(),
    };
  };

  const dragPart = (h: Hit): TimeDrag => {
    const o = h.row.object;
    const tracks = tracksOf(o);
    const x = h.strip;
    const at = stops(o, new Set([x.id]));
    let timing: StripTiming | null = null;
    return {
      move(p, m) {
        let snapped: number | null = null;
        if (h.part === 'fadeIn' || h.part === 'fadeOut') {
          const t = to(p.frame, at, m, p.mods.ctrl);
          snapped = t.snapped;
          timing =
            h.part === 'fadeIn'
              ? dragFade(x, 'left', t.frame - x.frame_start)
              : dragFade(x, 'right', x.frame_end - t.frame);
        } else {
          const t = to(p.frame, at, m, p.mods.ctrl);
          snapped = t.snapped;
          timing = dragEnd(x, clips.get(x.action) ?? null, h.part as 'left' | 'right', t.frame, p.mods.shift);
        }
        const change = retimeStrip(tracks, x.id, timing);
        const now = change.tracks.flatMap((t) => t.strips).find((y) => y.id === x.id)!;
        const fade = h.part === 'fadeIn' ? now.blend_in : now.blend_out;
        show(o.id, change, {
          snapped,
          note: h.part.startsWith('fade')
            ? `Fades ${h.part === 'fadeIn' ? 'in' : 'out'} over ${+fade.toFixed(1)} frames`
            : `${formatFrame(now.frame_start, count)} – ${formatFrame(now.frame_end, count)}   ×${+now.repeat.toFixed(2)}${
                now.scale !== 1 ? `   ${Math.round(100 / now.scale)} % speed` : ''
              }`,
        });
      },
      commit() {
        const t = timing;
        if (!t) return settle();
        settle(() => run('nla.strip_update', { object: o.id, strip: x.id, ...t }, 'ui'));
      },
      cancel: () => settle(),
    };
  };

  const scrub = (p: TimePoint) => (s.state.frame = Math.max(-100_000, Math.round(p.frame)));
  const extent = useMemo(() => {
    let [start, end] = [range.start, range.end];
    for (const r of rows) {
      const at = r.kind === 'object' ? r.keys : r.track.strips.flatMap((x) => [x.frame_start, x.frame_end]);
      for (const f of at) [start, end] = [Math.min(start, f), Math.max(end, f)];
    }
    return { start, end };
  }, [rows, range.start, range.end]);

  const refs = useTimeCanvas(
    {
      view: timeViewOf(s, 'scene'),
      range,
      extent,
      zooms: true,
      top,
      rows: { height: rows.length * ROW, scroll: state.scroll },
      paint,
      paintOver,
      press(p, m) {
        if (p.y < top) return scrub(p);
        const h = p.touch ? null : hit(p, m);
        if (h && !chosen?.ids.has(h.strip.id)) pick(h.row.object.id, h.strip.id, p.mods.shift);
      },
      click(p, m, n) {
        if (p.y < top) {
          if (n === 2) refs.canvas.current?.fit();
          return;
        }
        const h = hit(p, m);
        if (!h) {
          if (!p.mods.shift) state.chosen.value = null;
        } else if (p.touch || !p.mods.shift) pick(h.row.object.id, h.strip.id, false);
        if (h && n === 2) refs.canvas.current?.fit({ start: h.strip.frame_start, end: h.strip.frame_end });
      },
      drag(from, m, held) {
        if (from.y < top) return { move: scrub, commit: () => undefined };
        const h = hit(from, m);
        if (!h) return null;
        const on = chosen?.ids.has(h.strip.id) ?? false;
        if (from.touch && !on && !held) return null;
        if (h.part !== 'body') return dragPart(h);
        if (from.touch && !on) pick(h.row.object.id, h.strip.id, false);
        return dragStrips(from, h, on ? chosen!.ids : new Set([h.strip.id]));
      },
      cursor(p, m) {
        if (p.y < top) return 'col-resize';
        const h = hit(p, m);
        if (!h) return 'default';
        return h.part === 'body' ? 'grab' : 'ew-resize';
      },
    },
    () => ({ frame: s.state.$frame.value, playing: s.view.playing.value }),
  );

  // ---------------------------------------------------------------- clips dropped on the tracks

  const dropAt = (e: DragEvent) => {
    const c = refs.canvas.current;
    const clip = draggedClip.peek() ? clips.get(draggedClip.peek()!) : null;
    if (!c || !clip || !rows.length) return null;
    const box = refs.host.current!.getBoundingClientRect();
    const m = c.map();
    const row = Math.max(0, Math.min(rows.length - 1, rowAt(e.clientY - box.top - top + m.scroll)));
    const r = rows[row];
    const frame = snapFrame(m.toFrame(e.clientX - box.left), stops(r.object, new Set()), m.view.ppf).frame;
    const start = Math.round(frame);
    const end = start + Math.max(1, clip.frame_end - clip.frame_start);
    const taken =
      r.kind === 'track' &&
      r.track.strips.some((x) => x.frame_start < end - 1e-6 && x.frame_end > start + 1e-6);
    return { clip, r, row, start, end, ok: !taken };
  };
  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes(CLIP_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    const at = dropAt(e);
    e.dataTransfer.dropEffect = at ? 'copy' : 'none';
    live.current = at
      ? { drop: { row: at.row, start: at.start, end: at.end, name: at.clip.name, ok: at.ok } }
      : {};
    redraw();
  };
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes(CLIP_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    const at = dropAt(e);
    live.current = {};
    redraw();
    if (!at) return;
    // where a track is taken, the clip goes over it on another one
    const track = at.r.kind === 'track' && at.ok ? at.r.track.id : at.r.kind === 'object' ? NEW_TRACK : null;
    placeClip(s, at.r.object, at.clip, at.start, track);
  };

  // ---------------------------------------------------------------- keys and the header

  const split = () => {
    if (!chosen) return;
    const frame = s.state.frame;
    const under = tracksOf(chosen.object)
      .flatMap((t) => t.strips)
      .filter((x) => chosen.ids.has(x.id) && x.frame_start < frame && x.frame_end > frame);
    if (!under.length) toast('Move the current frame into the chosen strip to cut it there');
    for (const x of under.slice(0, 1))
      run('nla.strip_split', { object: chosen.object.id, strip: x.id, frame }, 'ui');
  };
  const remove = () => {
    if (chosen && run('nla.strip_remove', { object: chosen.object.id, strips: [...chosen.ids] }, 'ui'))
      state.chosen.value = null;
  };
  const mute = () => {
    if (one)
      run('nla.strip_update', { object: one.object.id, strip: one.strip.id, mute: !one.strip.mute }, 'ui');
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || e.ctrlKey || e.metaKey) return;
    const key = e.key.toLowerCase();
    if (key === 'delete' || key === 'backspace' || key === 'x') remove();
    else if (key === 'y' || key === 'k') split();
    else if (key === 'm') mute();
    else if (key === 'home') refs.canvas.current?.fit();
    else if (key === '+' || key === '=') refs.canvas.current?.zoom(1.4);
    else if (key === '-') refs.canvas.current?.zoom(1 / 1.4);
    else if (e.altKey && (key === 'arrowleft' || key === 'arrowright') && chosen)
      run(
        'nla.strip_move',
        {
          object: chosen.object.id,
          strips: [...chosen.ids],
          delta: (key === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 10 : 1),
        },
        'ui',
      );
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  useEffect(
    () => () => {
      if (live.current.tracks) viewport.engine?.setPreview(null);
    },
    [],
  );

  const heads = rows.filter((r) => r.kind === 'object');
  const covered = heads.filter((r) => r.over.curves > 0);
  const active = chosen?.object ?? (heads.length ? heads[0].object : null);
  const head = heads.find((r) => r.object.id === active?.id);
  const details = state.details.value;

  return (
    <div
      class="column dope"
      style={{ height: '100%' }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
      data-testid="clip-editor"
    >
      <div class="area-header time-header graph-header">
        <button
          type="button"
          class="btn"
          disabled={!head?.keys.length}
          title="Turn the object's own keys into a clip on a track on top"
          data-testid="clips-push-down"
          onClick={() => active && run('nla.push_down', { object: active.id }, 'ui')}
        >
          Keys to clip
        </button>
        <button
          type="button"
          class="btn"
          disabled={!active || !tracksOf(active).length}
          title="Write what clips and keys give together as plain keys; the tracks are muted"
          data-testid="clips-bake"
          onClick={() => active && run('nla.bake', { object: active.id, into: 'KEYS' }, 'ui')}
        >
          Clips to keys
        </button>
        <button
          type="button"
          class="btn flat"
          disabled={!chosen}
          title="Cut the chosen strip at the current frame (K)"
          data-testid="clips-split"
          onClick={split}
        >
          Cut
        </button>
        <button
          type="button"
          class="btn flat"
          disabled={!chosen}
          title="Take the chosen strips away; their clips stay in the library (X)"
          data-testid="clips-remove"
          onClick={remove}
        >
          Delete
        </button>
        <span style={{ marginLeft: 'auto' }} />
        <button
          type="button"
          class={`btn flat ${details ? 'active' : ''}`}
          aria-pressed={details}
          title="The settings of the chosen strip"
          data-testid="clips-details"
          onClick={() => (state.details.value = !details)}
        >
          Settings
        </button>
        <button
          type="button"
          class="btn flat icon"
          title="Show everything (Home)"
          aria-label="Show everything"
          onClick={() => refs.canvas.current?.fit()}
        >
          <Icon name="fit" />
        </button>
        <TimeUnitButton />
      </div>
      {covered.map((r) => (
        <div class="clip-notice" key={r.id} role="status" data-testid="clips-hidden">
          <Icon name="warning" size={13} />
          <span>
            Keys of {r.object.name} lie over{' '}
            {r.over.strips.size === 1 ? 'a clip' : `${r.over.strips.size} clips`}, at every frame: what they
            move, the clip does not.
          </span>
          <button
            type="button"
            class="btn"
            title="Turn those keys into a clip on the lowest track"
            data-testid="clips-keys-below"
            onClick={() => run('nla.push_down', { object: r.object.id, index: 0 }, 'ui')}
          >
            Put them below
          </button>
        </div>
      ))}
      <div class="dope-body">
        <div class="dope-names">
          <div style={{ height: `${top}px` }} class="dope-names-top" />
          <Names rows={rows} height={ROW} scroll={state.scroll.value} />
        </div>
        <div
          class="clip-canvas"
          onDragOver={onDragOver}
          onDrop={onDrop}
          onDragLeave={() => {
            if (!live.current.drop) return;
            live.current = {};
            redraw();
          }}
        >
          <TimeCanvasView refs={refs} testId="clips" label="Clips on tracks">
            <TimeSlider
              frame={() => shownFrame(s)}
              range={range}
              count={count}
              height={top}
              onFrame={(f) => (s.state.frame = f)}
            />
            {!rows.some((r) => r.kind === 'track') && (
              <div
                class="dope-empty"
                style={{ top: `${top + heads.length * ROW + 12}px` }}
                data-testid="clips-empty"
              >
                <p>
                  {rows.length
                    ? 'No clips on it yet: drag one here from the Motion panel, or turn its keys into one.'
                    : 'Select what shall play a clip.'}
                </p>
              </div>
            )}
          </TimeCanvasView>
        </div>
        {details && one && (
          <StripDetails
            s={s}
            key={one.strip.id}
            object={one.object}
            track={one.track}
            strip={one.strip}
            onSplit={split}
            onRemove={remove}
          />
        )}
      </div>
    </div>
  );
}

/** The names beside the tracks, with their switches. */
function Names({ rows, height, scroll }: { rows: readonly ClipRow[]; height: number; scroll: number }) {
  const [naming, setNaming] = useState<string | null>(null);
  return (
    <div class="dope-tree" role="list" aria-label="Tracks">
      <div style={{ transform: `translateY(${-scroll}px)` }}>
        {rows.map((r) =>
          r.kind === 'object' ? (
            <div
              key={r.id}
              class="dope-name object clip-name"
              role="listitem"
              style={{ height: `${height}px` }}
              data-testid={`clip-row-${r.object.name}`}
            >
              <span class="dope-label" title={r.object.name}>
                {r.object.name}
              </span>
              <span class="hint">{r.keys.length ? 'keys' : ''}</span>
            </div>
          ) : (
            <div
              key={r.id}
              class={`dope-name clip-name ${r.silent ? 'muted' : ''}`}
              role="listitem"
              style={{ height: `${height}px` }}
              data-testid={`clip-track-${r.track.name}`}
            >
              {naming === r.id ? (
                <TextField
                  value={r.track.name}
                  ariaLabel="Name of the track"
                  onChange={(name) => {
                    setNaming(null);
                    if (name.trim())
                      run(
                        'nla.track_update',
                        { object: r.object.id, track: r.track.id, name: name.trim() },
                        'ui',
                      );
                  }}
                />
              ) : (
                <span
                  class="dope-label"
                  title={`${r.track.name}: double click to rename`}
                  onDblClick={() => setNaming(r.id)}
                >
                  {r.track.name}
                </span>
              )}
              <Switch r={r} what="mute" label="M" title="Mute: it does not play" />
              <Switch r={r} what="solo" label="S" title="Solo: only this one plays" />
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function Switch(p: {
  r: Extract<ClipRow, { kind: 'track' }>;
  what: 'mute' | 'solo';
  label: string;
  title: string;
}) {
  const on = p.r.track[p.what];
  return (
    <button
      type="button"
      class={`clip-switch ${p.what} ${on ? 'on' : ''}`}
      aria-pressed={on}
      aria-label={`${p.what === 'mute' ? 'Mute' : 'Solo'} ${p.r.track.name}`}
      title={p.title}
      data-testid={`clip-${p.what}-${p.r.track.name}`}
      onClick={() =>
        run('nla.track_update', { object: p.r.object.id, track: p.r.track.id, [p.what]: !on }, 'ui')
      }
    >
      {p.label}
    </button>
  );
}
