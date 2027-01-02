import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  filmCut,
  filmNotes,
  filmTimecode,
  markerFilmFrame,
  marksSeen,
  type FilmStrip,
  type StripData,
  plateStale,
} from '@3d-editor/core';
import { importFiles } from '../../io/import-export';
import { run } from '../../editor/editor';
import type { MenuItem } from '../../editor/menus';
import { filmKey } from '../../playback/keys';
import { transportOf } from '../../playback/transport';
import { filmRevisionOf } from '../../project/revisions';
import { Icon } from '../../ui/icons';
import { MenuList } from '../../ui/Menu';
import type { PanelProps } from '../../ui/panels';
import {
  MARKER_H,
  NUMBERS_H,
  TIME_COLORS,
  paintGround,
  paintOutside,
  paintPlayhead,
  paintRuler,
  type RulerMarks,
} from '../../ui/time/paint';
import type { TimeDrag, TimeMap, TimePoint } from '../../ui/time/time-canvas';
import { TimeCanvasView, TimeSlider, TimeUnitButton, timeUnit } from '../../ui/time/TimeCanvasView';
import { formatFrame, snapFrame, type TimeCount } from '../../ui/time/time-view';
import { timeViewOf, useTimeCanvas } from '../../ui/time/use-time-canvas';
import { previewOf } from '../preview';
import { approve } from '../review/approval';
import { thumbsOf } from '../thumbs';
import {
  addItems,
  addShot,
  copy,
  duplicate,
  mark,
  mute,
  nudge,
  paste,
  remove,
  split,
  endingItems,
  transitionItems,
} from './actions';
import { goToMark, leaveAt, markFromView, markHere, moveMark } from './camera-marks';
import {
  ROW_HEIGHT,
  channelRoom,
  draftTrim,
  editRows,
  hitShots,
  hitStrips,
  kindOf,
  lastFrame,
  layDraft,
  levelDb,
  markRoom,
  moveStrips,
  placeInCut,
  reorder,
  rowAt,
  snapTargets,
  soundSeconds,
  trimStrip,
  type EditDraft,
  type EditHit,
  type EditRow,
  type MovedMark,
  withPoint,
} from './model';
import { cutsMenu } from './other-cuts';
import { sceneRevisionOf } from '../../project/revisions';
import { markId, paintShots, paintStrip } from './paint';
import { SoundPicker } from './SoundPicker';
import { NOTHING, chooseMark, chooseShots, chooseStrips, editStateOf, type Chosen } from './state';
import { TransportBar } from './TransportBar';
import './edit.css';

/*
 * The edit timeline (docs/film-interface.md): the shots of the film in a row, over them titles, images and
 * subtitles, under them the sounds. A drag shows on the canvas what it comes to and is one operator on
 * release; the model (model.ts) knows what is where, paint.ts draws it.
 */

/** Height of the ruler: numbers and markers. */
const TOP = NUMBERS_H + MARKER_H;
const REACH = 7;
const TOUCH_REACH = 15;

/** What a drag shows that is not stored yet. */
interface Live extends EditDraft {
  snapped?: number | null;
  note?: string;
  /** Film fades being dragged. */
  fades?: { fade_in: number; fade_out: number };
  lifted?: string;
  box?: { x0: number; y0: number; x1: number; y1: number };
  marker?: { id: string; frame: number };
  mark?: MovedMark;
}

export function EditTimeline({ s }: PanelProps) {
  const t = transportOf(s);
  const state = editStateOf(s);
  const thumbs = thumbsOf(s);
  const preview = previewOf(s);
  const { film, strips } = t.cut.value;
  const chosen = state.chosen.value;
  const live = useRef<Live>({});
  const hover = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [picking, setPicking] = useState(false);
  const inside = useRef(false);
  const count: TimeCount = { unit: timeUnit.value, fps: film.fps, origin: 0 };
  const { rows, height } = useMemo(() => editRows(strips), [strips]);
  const revision = filmRevisionOf(s).value;
  const settings = useMemo(() => s.doc.getFilm(), [s, revision]);
  const marks = useMemo<RulerMarks>(
    () => ({
      shots: [],
      markers: s.doc
        .listMarkers()
        .flatMap((k) => {
          const frame = markerFilmFrame(film, k);
          return frame === null ? [] : [{ id: k.id, name: k.name, frame, color: k.color }];
        })
        .sort((a, b) => a.frame - b.frame),
      notes: filmNotes(film)
        .filter((n) => !n.note.resolved)
        .map((n) => n.frame),
    }),
    [s, film],
  );
  const aspect = useMemo(() => {
    const r = s.doc.getRender();
    return r.resolution_x / Math.max(1, r.resolution_y);
  }, [s, revision]);
  const range = { start: 0, end: Math.max(48, film.length) };
  const extent = useMemo(() => {
    let [start, end] = [range.start, range.end];
    for (const x of strips) {
      start = Math.min(start, x.start);
      if (Number.isFinite(x.length)) end = Math.max(end, x.start + x.length);
    }
    return { start, end: end + film.fps };
  }, [strips, range.end, film.fps]);
  const changed = sceneRevisionOf(s).value;
  const stale = useMemo(
    () => new Set(film.shots.filter((x) => x.film.plate && plateStale(s.doc, x)).map((x) => x.shot.id)),
    [s, film, changed],
  );
  // the panel paints anew when a picture or a waveform came
  void thumbs.revision.value;
  void preview.revision.value;
  void t.peaksRevision.value;

  const redraw = (what: 'all' | 'over' = 'all') => refs.canvas.current?.invalidate(what);
  const settle = (then?: () => unknown) => {
    then?.();
    live.current = {};
    redraw();
  };

  // ---------------------------------------------------------------- painting

  const shown = (): { film: typeof film; strips: readonly FilmStrip[] } => {
    const d = live.current;
    return d.shots || d.strips ? layDraft(filmCut(s.doc), strips, d, soundSeconds(s.doc)) : { film, strips };
  };

  /** Where a strip is drawn: on the row of its channel, or on one that comes to be. */
  const rowOf = (x: StripData): { top: number; height: number } => {
    const kind = kindOf(x);
    const r = rows.find((y) => y.kind === kind && y.channel === x.channel);
    if (r) return r;
    const h = ROW_HEIGHT[kind];
    if (kind === 'SOUND') return { top: height, height: h };
    const first = rows.find((y) => y.kind === kind) ?? rows.find((y) => y.kind === 'SHOTS')!;
    return { top: first.top - h, height: h };
  };

  const paint = (g: CanvasRenderingContext2D, m: TimeMap) => {
    const now = shown();
    paintGround(g, m, count);
    g.save();
    g.beginPath();
    g.rect(0, m.top, m.width, m.height - m.top);
    g.clip();
    const y0 = m.top - m.scroll;
    rows.forEach((r, i) => {
      const y = y0 + r.top;
      if (y > m.height || y + r.height < m.top) return;
      g.fillStyle =
        r.kind === 'SHOTS' ? 'rgba(0,0,0,0.22)' : i % 2 ? 'rgba(255,255,255,0.022)' : 'rgba(0,0,0,0.05)';
      g.fillRect(0, y, m.width, r.height);
    });
    const shots = rows.find((r) => r.kind === 'SHOTS')!;
    paintShots(g, m, now.film, y0 + shots.top, shots.height, {
      chosen: chosen.shots,
      transition: chosen.transition,
      lifted: live.current.lifted ?? null,
      thumb: (x) => thumbs.get(x),
      aspect: Math.min(2.4, aspect),
      stale,
      fades: live.current.fades ?? settings,
      hover: hover.current,
      mark: chosen.mark,
      moved: live.current.mark,
    });
    const o = {
      chosen: chosen.strips,
      hover: hover.current,
      fps: film.fps,
      peaks: (id: string) => t.peaks(id),
      picture: (x: StripData) => (x.image ? thumbs.image(x.image) : null),
      clipPicture: (x: StripData, at: number) => thumbs.clip(x, at),
    };
    const moving = live.current.strips;
    for (const late of moving ? [false, true] : [false])
      for (const x of now.strips) {
        // what is dragged lies over the rest
        if (moving && moving.has(x.strip.id) !== late) continue;
        const r = rowOf(x.strip);
        const y = y0 + r.top;
        if (y > m.height || y + r.height < m.top) continue;
        paintStrip(g, m, x, r, y, o);
      }
    paintTies(g, m, now, y0);
    paintOutside(g, m, { start: 0, end: now.film.length });
    g.restore();
    paintRuler(g, m, count, {
      shots: [],
      markers: live.current.marker
        ? marks.markers
            .map((k) => (k.id === live.current.marker!.id ? { ...k, frame: live.current.marker!.frame } : k))
            .sort((a, b) => a.frame - b.frame)
        : marks.markers,
      notes: marks.notes,
    });
    if (preview.on.peek()) {
      // what is drawn ahead
      g.fillStyle = '#58c26e';
      let from = -1;
      const last = Math.min(m.width, m.toX(film.length));
      for (let x = Math.max(0, Math.ceil(m.toX(0))); x <= last + 1; x++) {
        const on = x < last && preview.has(Math.floor(m.toFrame(x)));
        if (on && from < 0) from = x;
        else if (!on && from >= 0) {
          g.fillRect(from, NUMBERS_H - 2, x - from, 2);
          from = -1;
        }
      }
    }
    const r = t.range.value;
    if (r) {
      const [a, b] = [m.toX(r[0]), m.toX(r[1])];
      g.fillStyle = 'rgba(120,200,140,0.28)';
      g.fillRect(a, 0, b - a, NUMBERS_H);
      g.fillStyle = '#7fd195';
      g.fillRect(a - 1, 0, 2, m.height);
      g.fillRect(b - 1, 0, 2, m.height);
    }
  };

  /** Which shot a chosen strip moves with: a line from it to the shot's beginning. */
  const paintTies = (g: CanvasRenderingContext2D, m: TimeMap, now: ReturnType<typeof shown>, y0: number) => {
    if (chosen.strips.size !== 1) return;
    const x = now.strips.find((k) => chosen.strips.has(k.strip.id));
    const shot = x?.strip.shot ? now.film.shots.find((k) => k.shot.id === x.strip.shot) : null;
    if (!x || !shot) return;
    const r = rowOf(x.strip);
    const shots = rows.find((k) => k.kind === 'SHOTS')!;
    const under = r.top > shots.top;
    const from = y0 + (under ? r.top + 2 : r.top + r.height - 2);
    const to = y0 + (under ? shots.top + shots.height - 2 : shots.top + 2);
    const [a, b] = [m.toX(x.start), m.toX(shot.start)];
    g.strokeStyle = 'rgba(255,160,64,0.8)';
    g.lineWidth = 1.25;
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(a + 1, from);
    g.lineTo(a + 1, (from + to) / 2);
    g.lineTo(b + 1, (from + to) / 2);
    g.lineTo(b + 1, to);
    g.stroke();
    g.setLineDash([]);
  };

  const paintOver = (g: CanvasRenderingContext2D, m: TimeMap) => {
    const d = live.current;
    if (d.snapped !== null && d.snapped !== undefined) {
      g.fillStyle = '#ffd24a';
      g.fillRect(Math.round(m.toX(d.snapped)), m.top, 1, m.height - m.top);
    }
    if (d.box) {
      g.fillStyle = TIME_COLORS.box;
      g.strokeStyle = TIME_COLORS.boxEdge;
      const { x0, y0, x1, y1 } = d.box;
      g.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      g.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
    }
    paintPlayhead(g, m, t.frame.peek(), count);
    if (d.note) {
      g.font = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      g.textBaseline = 'middle';
      const w = g.measureText(d.note).width + 16;
      const x = Math.min(m.width - w - 6, Math.max(6, (pointer.current?.x ?? 0) - w / 2));
      const y = Math.max(m.top + 4, (pointer.current?.y ?? 0) - 34);
      g.fillStyle = 'rgba(18,19,22,0.92)';
      g.beginPath();
      g.roundRect(x, y, w, 21, 4);
      g.fill();
      g.fillStyle = '#fff';
      g.fillText(d.note, x + 8, y + 11);
    }
  };
  const pointer = useRef<{ x: number; y: number } | null>(null);
  /** Whether the press under way chose something. */
  const pressed = useRef(false);

  // ---------------------------------------------------------------- what is where

  const hit = (p: TimePoint, m: TimeMap): EditHit | null => {
    const row = rowAt(rows, p.rowY);
    if (!row) return null;
    const reach = p.touch ? TOUCH_REACH : REACH;
    const y = p.rowY - row.top;
    return row.kind === 'SHOTS'
      ? hitShots(film, settings, p.frame, y, m.view.ppf, reach)
      : hitStrips(row, p.frame, y, m.view.ppf, reach, film.length);
  };
  const markerAt = (p: TimePoint, m: TimeMap) =>
    p.y >= NUMBERS_H && p.y < TOP
      ? marks.markers.find((k) => Math.abs(m.toX(k.frame) - p.x) < (p.touch ? TOUCH_REACH : REACH))
      : undefined;

  const pick = (h: EditHit, extend: boolean) => {
    const add = (set: ReadonlySet<string>, id: string) => {
      const next = new Set(extend ? set : []);
      if (extend && set.has(id)) next.delete(id);
      else next.add(id);
      return next;
    };
    let next: Chosen = NOTHING;
    if (h.on === 'STRIP') next = { ...NOTHING, strips: add(chosen.strips, h.strip.strip.id) };
    else if (h.on === 'SHOT') next = { ...NOTHING, shots: add(chosen.shots, h.shot.shot.id) };
    else if (h.on === 'TRANSITION') next = { ...NOTHING, transition: h.shot.shot.id };
    else if (h.on === 'MARK') next = chooseMark(h.shot.shot.id, h.mark);
    state.chosen.value = next;
  };
  const isChosen = (h: EditHit): boolean => {
    switch (h.on) {
      case 'STRIP':
        return chosen.strips.has(h.strip.strip.id);
      case 'SHOT':
        return chosen.shots.has(h.shot.shot.id) && chosen.mark === null;
      case 'MARK':
        return chosen.shots.has(h.shot.shot.id) && chosen.mark === h.mark;
      case 'TRANSITION':
        return chosen.transition === h.shot.shot.id;
      default:
        return false;
    }
  };

  // ---------------------------------------------------------------- drags

  const targets = (without: ReadonlySet<string>) =>
    snapTargets(film, strips, without, [
      t.frame.peek(),
      ...marks.markers.map((k) => k.frame),
      ...(t.range.peek() ?? []),
    ]);
  /** A dragged frame: at a target, or on a whole frame; Ctrl or the switch turns the targets off. */
  const to = (frame: number, at: readonly number[], m: TimeMap, p: TimePoint) =>
    p.mods.ctrl || !state.snapping.peek()
      ? { frame: Math.round(frame), snapped: null }
      : snapFrame(frame, at, m.view.ppf);
  const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
  const show = (d: Live) => {
    live.current = d;
    redraw();
    redraw('over');
  };
  const cancel = () => settle(() => t.look(null));

  const dragStrips = (from: TimePoint, h: EditHit & { on: 'STRIP' }, ids: ReadonlySet<string>): TimeDrag => {
    const list = strips.filter((x) => ids.has(x.strip.id) && !x.strip.lock);
    const at = targets(ids);
    const first = Math.min(...list.map((x) => x.start));
    const last = Math.max(...list.map((x) => (Number.isFinite(x.length) ? x.start + x.length : x.start)));
    const kind = h.row.kind;
    const same = rows.filter((r) => r.kind === kind);
    let move = { by: 0, up: 0 };
    let retie = false;
    return {
      move(p, m) {
        if (!list.length) return;
        const raw = p.frame - from.frame;
        const a = to(first + raw, at, m, p);
        const b = to(last + raw, at, m, p);
        const byEnd = a.snapped === null && b.snapped !== null;
        const by = byEnd ? Math.round(b.frame - last) : Math.round(a.frame - first);
        const row = same.find((r) => p.rowY >= r.top && p.rowY < r.top + r.height);
        const above = p.rowY < same[0].top;
        const below = p.rowY >= same[same.length - 1].top + same[same.length - 1].height;
        const channels = same.map((r) => r.channel);
        const goal = row
          ? row.channel
          : (kind === 'SOUND' ? below : above)
            ? Math.max(...channels) + 1
            : h.row.channel;
        move = { by, up: channelRoom(list, goal - h.row.channel) };
        const r = moveStrips(film, list, move);
        retie = r.retie;
        const on = r.retie && list.length === 1 ? r.strips.get(list[0].strip.id)?.shot : null;
        const name = on ? film.shots.find((x) => x.shot.id === on)?.shot.name : null;
        show({
          strips: r.strips,
          snapped: byEnd ? b.snapped : a.snapped,
          note: `${signed(by)}   ${formatFrame(first + by, count)}${name ? `   goes with ${name}` : ''}`,
        });
      },
      commit() {
        settle(() => {
          if (!list.length || (!move.by && !move.up)) return;
          run(
            'film.strip_move',
            {
              strip: list.map((x) => x.strip.id),
              by: move.by,
              ...(move.up ? { channel_by: move.up } : {}),
              ...(retie ? { shot: 'AT' } : {}),
            },
            'ui',
          );
        });
      },
      cancel,
    };
  };

  const dragStripPart = (from: TimePoint, h: EditHit & { on: 'STRIP' }): TimeDrag => {
    const x = h.strip;
    const o = {
      fps: film.fps,
      ...(x.strip.sound ? { sound_seconds: s.doc.getSound(x.strip.sound)?.duration } : {}),
    };
    const at = targets(new Set([x.strip.id]));
    const end = x.start + (Number.isFinite(x.length) ? x.length : film.length - x.start);
    let patch: Partial<StripData> = {};
    // Ctrl on the line of the level sets a point there
    let envelope = x.strip.envelope;
    let point = h.point ?? -1;
    const adds = from.mods.ctrl && x.strip.type === 'SOUND' && (h.part === 'LEVEL' || h.part === 'BODY');
    if (adds) ({ envelope, point } = withPoint(x.strip, from.frame - x.start));
    return {
      move(p, m) {
        const g = to(p.frame, at, m, p);
        let note: string;
        let { snapped } = g;
        if (h.part === 'START' || h.part === 'END') {
          const by = g.frame - (h.part === 'START' ? x.start : end);
          patch = trimStrip(x, h.part, by, o);
          note = signed(Math.round(by));
        } else if (h.part === 'FADE_IN') {
          const v = Math.max(0, Math.min(x.length - x.strip.fade_out, Math.round(p.frame - x.start)));
          patch = { fade_in: v };
          note = `Fade in ${v} frames`;
          snapped = null;
        } else if (h.part === 'FADE_OUT') {
          const v = Math.max(0, Math.min(end - x.start - x.strip.fade_in, Math.round(end - p.frame)));
          patch = { fade_out: v };
          note = `Fade out ${v} frames`;
          snapped = null;
        } else {
          snapped = null;
          const db = levelDb(h.row, p.rowY - h.row.top);
          if (point < 0) {
            patch = { gain_db: db };
            note = `${signed(db)} dB`;
          } else {
            const list = envelope.map((e): [number, number] => [...e]);
            const lo = point ? list[point - 1][0] : 0;
            const hi = list[point + 1]?.[0] ?? Math.max(0, end - x.start);
            const frame = Math.round(Math.min(hi, Math.max(lo, p.frame - x.start)));
            list[point] = [frame, Math.max(-96, Math.min(24, db - x.strip.gain_db))];
            patch = { envelope: list };
            note = `${signed(db)} dB at ${formatFrame(x.start + frame, count)}`;
          }
        }
        show({ strips: new Map([[x.strip.id, patch]]), snapped, note });
      },
      commit() {
        settle(() => {
          if (Object.keys(patch).length) run('film.strip_update', { strip: x.strip.id, ...patch }, 'ui');
        });
      },
      cancel,
    };
  };

  /** The end of a shot: the film gets shorter or longer; with Shift the cut rolls, with Ctrl its
   * middle slips. */
  const dragShotEnd = (
    from: TimePoint,
    h: EditHit & { on: 'SHOT' },
    mode: 'RIPPLE' | 'ROLL' | 'SLIP',
  ): TimeDrag => {
    const { shot } = h;
    const { id } = shot.shot;
    const cut = filmCut(s.doc);
    const at = targets(new Set([id]));
    const start = h.part === 'START';
    const edge = start ? shot.start : shot.start + shot.length;
    let done = { start_by: 0, end_by: 0 };
    let stuck = false;
    return {
      move(p, m) {
        const by =
          mode === 'SLIP'
            ? Math.round(from.frame - p.frame)
            : Math.round(to(edge + p.frame - from.frame, at, m, p).frame - edge);
        const d = draftTrim(cut, strips, id, {
          mode,
          start_by: start || mode === 'SLIP' ? by : 0,
          end_by: start || mode === 'SLIP' ? 0 : by,
        });
        done = { start_by: d.start_by, end_by: d.end_by };
        const moved = start || mode === 'SLIP' ? d.start_by : d.end_by;
        // the scene has no frames left there that no other shot shows
        stuck = by !== moved && !(Math.abs(moved) > Math.abs(by));
        const now = layDraft(cut, [], d, () => 0).film.shots.find((x) => x.shot.id === id);
        // the viewport shows the picture at the edge
        if (now)
          t.look({
            shot: now,
            sceneFrame: start || mode === 'SLIP' ? now.shot.frame_start : now.shot.frame_end,
          });
        show({
          shots: d.shots,
          strips: d.strips,
          note: `${mode === 'ROLL' ? 'Cut ' : mode === 'SLIP' ? 'Slip ' : ''}${signed(moved)}   ${
            now ? filmTimecode(now.length, film.fps).slice(6) : ''
          }${stuck ? '   as far as it goes' : ''}`,
        });
      },
      commit() {
        settle(() => {
          t.look(null);
          const { start_by, end_by } = done;
          if (!start_by && !end_by) return;
          if (run('film.trim', { shot: id, mode, start_by, ...(mode === 'SLIP' ? {} : { end_by }) }, 'ui'))
            state.chosen.value = chooseShots([id]);
        });
      },
      cancel,
    };
  };

  const dragShot = (h: EditHit & { on: 'SHOT' }): TimeDrag => {
    const { id } = h.shot.shot;
    const cut = filmCut(s.doc);
    let before: string | null | undefined;
    return {
      move(p) {
        const goal = placeInCut(film, p.frame);
        const own = film.shots.findIndex((x) => x.shot.id === id);
        const stays = goal === id || goal === (film.shots[own + 1]?.shot.id ?? null);
        before = stays ? undefined : goal;
        show({
          shots: stays ? undefined : reorder(cut.shots, id, goal),
          lifted: id,
          note: stays
            ? h.shot.shot.name
            : `${h.shot.shot.name} comes ${goal ? `before ${film.shots.find((x) => x.shot.id === goal)?.shot.name}` : 'last'}`,
        });
      },
      commit() {
        settle(() => {
          if (before === undefined) return;
          const order = reorder(cut.shots, id, before);
          run('desk.shot_move', { shot: id, index: order.findIndex((x) => x.shot.id === id) }, 'ui');
          state.chosen.value = chooseShots([id]);
        });
      },
      cancel,
    };
  };

  /** A mark of a shot's camera: another moment for it, its way with it; or only when the camera sets off for it. */
  const dragMark = (from: TimePoint, h: EditHit & { on: 'MARK' }): TimeDrag => {
    const { shot, mark } = h;
    const { id } = shot.shot;
    const old = marksSeen(shot)[mark - 1].own;
    const leaves = h.part === 'LEAVES';
    // the frame under the hand, and the one that counts for where it may lie
    const held = leaves ? old.from : old.to;
    const moment = leaves || !old.lands ? old.from : old.to;
    const room = markRoom(shot, mark);
    if (leaves) room[1] = Math.min(room[1], old.to - 2);
    const at = targets(new Set());
    let by = 0;
    return {
      move(p, m) {
        const was = shot.start + held / shot.speed;
        const g = to(was + p.frame - from.frame, at, m, p);
        const wanted = moment + Math.round((g.frame - was) * shot.speed);
        by = Math.max(room[0], Math.min(room[1], wanted)) - moment;
        const goes = {
          from: old.from + by,
          to: leaves ? old.to : Math.min(lastFrame(shot), old.to + by),
        };
        const now = leaves ? goes.from : goes.to;
        // what happens at that moment, as the camera sees it now
        t.look({ shot, sceneFrame: shot.shot.frame_start + now });
        const free = by && old.on && (!leaves || !old.lands) ? `   no longer at “${old.on}”` : '';
        show({
          mark: { shot: id, mark, ...goes },
          snapped: by === wanted - moment ? g.snapped : null,
          note: `Mark ${mark}${leaves ? ' sets off' : ''}   ${(now / film.fps / shot.speed).toFixed(2)} s${free}`,
        });
      },
      commit() {
        settle(() => {
          t.look(null);
          if (!by) return;
          if (leaves) leaveAt(s, shot, mark, old.from + by);
          else moveMark(s, shot, mark, moment + by);
        });
      },
      cancel,
    };
  };

  const dragGap = (from: TimePoint, h: EditHit & { on: 'GAP' }): TimeDrag => {
    const { shot } = h;
    const cut = filmCut(s.doc);
    let gap = shot.gap;
    return {
      move(p) {
        gap = Math.max(0, shot.gap + Math.round(p.frame - from.frame));
        show({
          shots: cut.shots.map((x) => (x.shot.id === shot.shot.id ? { ...x, film: { ...x.film, gap } } : x)),
          note: `Gap ${gap}`,
        });
      },
      commit() {
        settle(() => gap !== shot.gap && run('film.shot', { shot: shot.shot.id, gap }, 'ui'));
      },
      cancel,
    };
  };

  const dragTransition = (h: EditHit & { on: 'TRANSITION' }): TimeDrag => {
    const { shot } = h;
    const cut = filmCut(s.doc);
    const old = shot.film.transition!;
    let length = old.length;
    return {
      move(p) {
        length = Math.max(2, 2 * Math.round(Math.abs(p.frame - shot.start)));
        const shots = cut.shots.map((x) =>
          x.shot.id === shot.shot.id ? { ...x, film: { ...x.film, transition: { ...old, length } } } : x,
        );
        const now = layDraft(cut, [], { shots }, () => 0).film.shots.find((x) => x.shot.id === shot.shot.id);
        // no longer than the shots let it be
        length = now?.transition?.length ?? length;
        show({ shots, note: `${length} frames` });
      },
      commit() {
        settle(() => {
          if (length !== old.length)
            run('film.transition', { shot: shot.shot.id, type: old.type, length }, 'ui');
        });
      },
      cancel,
    };
  };

  const dragFade = (side: 'fade_in' | 'fade_out'): TimeDrag => {
    const first = film.shots[0];
    const last = film.shots[film.shots.length - 1];
    let fades = { fade_in: settings.fade_in, fade_out: settings.fade_out };
    return {
      move(p) {
        const v =
          side === 'fade_in'
            ? Math.min(first.length, p.frame - first.start)
            : Math.min(last.length, last.start + last.length - p.frame);
        fades = { ...fades, [side]: Math.max(0, Math.round(v)) };
        show({
          fades,
          note: `${side === 'fade_in' ? 'The film opens' : 'The film closes'} in ${fades[side]} frames`,
        });
      },
      commit: () => settle(() => run('film.settings', { [side]: fades[side] }, 'ui')),
      cancel,
    };
  };

  const dragBox = (from: TimePoint): TimeDrag => {
    const extend = from.mods.shift;
    const before = extend ? chosen.strips : new Set<string>();
    return {
      move(p, m) {
        const [f0, f1] = [Math.min(from.frame, p.frame), Math.max(from.frame, p.frame)];
        const [y0, y1] = [Math.min(from.rowY, p.rowY), Math.max(from.rowY, p.rowY)];
        const ids = new Set(before);
        const shots = new Set<string>();
        for (const r of rows) {
          if (r.top + r.height < y0 || r.top > y1) continue;
          if (r.kind === 'SHOTS') {
            for (const x of film.shots) if (x.start < f1 && x.start + x.length > f0) shots.add(x.shot.id);
          } else for (const x of r.strips) if (x.start < f1 && x.start + x.length > f0) ids.add(x.strip.id);
        }
        const next = ids.size ? chooseStrips(ids) : chooseShots(shots);
        state.chosen.value = next;
        const top = m.top - m.scroll;
        show({ box: { x0: m.toX(from.frame), y0: top + from.rowY, x1: p.x, y1: p.y } });
      },
      commit: () => settle(),
      cancel,
    };
  };

  const dragMarker = (k: { id: string; frame: number; name: string }): TimeDrag => {
    const at = targets(new Set()).filter((f) => f !== k.frame);
    let frame = k.frame;
    return {
      move(p, m) {
        const g = to(p.frame, at, m, p);
        frame = Math.max(0, Math.round(g.frame));
        show({
          marker: { id: k.id, frame },
          snapped: g.snapped,
          note: `${k.name}   ${formatFrame(frame, count)}`,
        });
      },
      commit: () =>
        settle(() => {
          if (frame !== k.frame) run('film.marker_set', { marker: k.id, frame, space: 'FILM' }, 'ui');
        }),
      cancel,
    };
  };

  // ---------------------------------------------------------------- menus

  const menuFor = (p: TimePoint, m: TimeMap): MenuItem[] => {
    const k = markerAt(p, m);
    if (k)
      return [
        { title: k.name },
        {
          label: 'Rename…',
          action: () => {
            const name = window.prompt('Name of the marker', k.name)?.trim();
            if (name) run('film.marker_set', { marker: k.id, name }, 'ui');
          },
        },
        { label: 'Delete', action: () => run('film.marker_remove', { marker: k.id }, 'ui') },
      ];
    const h = p.y < TOP ? null : hit(p, m);
    const at = Math.round(p.frame);
    if (h && !isChosen(h)) pick(h, false);
    if (h?.on === 'STRIP') {
      const x = h.strip.strip;
      const ids = chosen.strips.has(x.id) && chosen.strips.size > 1 ? [...chosen.strips] : [x.id];
      return [
        { title: ids.length > 1 ? `${ids.length} strips` : x.name },
        { label: 'Split at the playhead', shortcut: 'S', action: () => split(s) },
        { label: 'Duplicate', shortcut: 'Shift D', action: () => duplicate(s) },
        { label: 'Copy', shortcut: 'Ctrl C', action: () => copy(s) },
        {
          label: x.mute ? 'Unmute' : 'Mute',
          action: () => run('film.strip_update', { strip: ids, mute: !x.mute }, 'ui'),
        },
        {
          label: x.lock ? 'Unlock' : 'Lock',
          action: () => run('film.strip_update', { strip: ids, lock: !x.lock }, 'ui'),
        },
        { sep: true },
        {
          label: 'Anchored to its shot',
          checked: () => !!x.shot,
          action: () => run('film.strip_move', { strip: ids, shot: x.shot ? null : 'AT' }, 'ui'),
        },
        ...(x.type === 'SOUND'
          ? [
              {
                label: 'Repeat',
                checked: () => x.loop,
                action: () =>
                  void run(
                    'film.strip_update',
                    {
                      strip: ids,
                      loop: !x.loop,
                      // one that goes round needs an end
                      ...(!x.loop && !x.frame_length
                        ? { frame_length: Math.max(1, Math.round(h.strip.length)) }
                        : {}),
                    },
                    'ui',
                  ),
              },
              {
                label: 'Level point here',
                action: () => {
                  const { envelope } = withPoint(x, at - h.strip.start);
                  run('film.strip_update', { strip: x.id, envelope }, 'ui');
                },
              },
              ...(h.part === 'POINT'
                ? [
                    {
                      label: 'Take this level point out',
                      action: () =>
                        void run(
                          'film.strip_update',
                          { strip: x.id, envelope: x.envelope.filter((_, i) => i !== h.point) },
                          'ui',
                        ),
                    },
                  ]
                : []),
              ...(x.envelope.length
                ? [
                    {
                      label: 'Level steady',
                      action: () => void run('film.strip_update', { strip: ids, clear: ['envelope'] }, 'ui'),
                    },
                  ]
                : []),
            ]
          : []),
        { sep: true },
        { label: 'Delete', shortcut: 'X', action: () => remove(s) },
      ];
    }
    if (h?.on === 'MARK')
      return [
        { title: `${h.shot.shot.name}, mark ${h.mark}` },
        { label: 'Go there', action: () => goToMark(s, h.shot, h.mark) },
        { label: 'Show what the viewport shows', action: () => markFromView(s, h.shot, h.mark) },
        { sep: true },
        { label: 'Take it out', shortcut: 'X', action: () => remove(s) },
      ];
    if (h?.on === 'SHOT' || h?.on === 'TRANSITION' || h?.on === 'GAP') {
      const x = h.shot;
      const id = x.shot.id;
      const speed = (v: number) => () => void run('film.shot', { shot: id, speed: v }, 'ui');
      return [
        { title: x.shot.name },
        ...(h.on === 'TRANSITION' ? transitionItems(s, id) : []),
        ...(h.on === 'TRANSITION' ? [{ sep: true as const }] : []),
        ...(h.on === 'SHOT'
          ? [
              { label: 'Split here', shortcut: 'S', action: () => (t.seek(at), split(s)) },
              { label: 'Camera mark here', shortcut: 'Shift M', action: () => (t.seek(at), markHere(s, x)) },
              { label: 'Transition in', submenu: () => transitionItems(s, id) },
              { label: 'Ends', submenu: () => endingItems(s, id) },
              {
                label: 'Speed',
                submenu: [0.25, 0.5, 1, 2, 4].map((v) => ({
                  label: v < 1 ? `${v}× slow motion` : `${v}×`,
                  checked: () => x.speed === v,
                  action: speed(v),
                })),
              },
              {
                label: 'Hold the last frame',
                submenu: [0, 12, 24, 48].map((v) => ({
                  label: v ? `${v} frames` : 'No',
                  checked: () => x.hold === v,
                  action: () => void run('film.shot', { shot: id, hold: v }, 'ui'),
                })),
              },
            ]
          : []),
        {
          label: x.gap ? 'Close the gap before it' : 'Gap before it',
          action: () => run('film.shot', { shot: id, gap: x.gap ? 0 : Math.round(film.fps / 2) }, 'ui'),
        },
        ...(h.on === 'SHOT'
          ? [
              {
                label: 'Approved',
                checked: () => !!x.film.approved,
                action: () => void approve([id], x.film.approved ? 'NO' : 'ALL'),
              },
              { sep: true as const },
              { label: 'Delete', shortcut: 'X', action: () => remove(s) },
            ]
          : []),
      ];
    }
    t.seek(at);
    return [
      ...addItems(s, () => setPicking(true)),
      { sep: true },
      { label: 'Paste', shortcut: 'Ctrl V', action: () => paste(s) },
    ];
  };

  const openMenu = (p: TimePoint, m: TimeMap) => {
    const box = refs.host.current!.getBoundingClientRect();
    setMenu({ x: box.left + p.x, y: box.top + p.y, items: menuFor(p, m) });
  };
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    // the canvas keeps its presses to itself: seen on their way down
    const press = (e: Event) => !(e.target as HTMLElement).closest?.('.menu') && close();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      close();
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  // ---------------------------------------------------------------- the canvas

  const refs = useTimeCanvas(
    {
      view: timeViewOf(s, 'film'),
      range,
      extent,
      zooms: true,
      top: TOP,
      rows: { height: height + 8, scroll: state.scroll },
      paint,
      paintOver,
      press(p, m) {
        pointer.current = p;
        if (p.y < TOP) {
          if (!markerAt(p, m)) t.scrub(p.frame);
          return;
        }
        const h = p.touch ? null : hit(p, m);
        pressed.current = !!h && !isChosen(h);
        if (h && pressed.current) pick(h, p.mods.shift);
      },
      click(p, m, n) {
        if (p.y < TOP) {
          const k = markerAt(p, m);
          if (k) t.seek(k.frame);
          else if (n === 2) refs.canvas.current?.fit();
          return;
        }
        const h = hit(p, m);
        if (!h || h.on === 'GAP' || h.on === 'FADE') {
          if (!p.mods.shift) state.chosen.value = NOTHING;
          t.seek(p.frame);
        } else if (p.touch) pick(h, false);
        else if (!p.mods.shift) pick(h, false);
        // pressed again with Shift: it is no longer chosen
        else if (n === 1 && !pressed.current) pick(h, true);
        if (h?.on === 'MARK') goToMark(s, h.shot, h.mark);
        if (h && n === 2) {
          const x = h.on === 'STRIP' ? h.strip : h.on === 'SHOT' || h.on === 'MARK' ? h.shot : null;
          if (x) refs.canvas.current?.fit({ start: x.start, end: x.start + Math.min(x.length, film.length) });
        }
      },
      hold(p, m) {
        pointer.current = p;
        openMenu(p, m);
      },
      drag(from, m, held) {
        pointer.current = from;
        if (from.y < TOP) {
          const k = markerAt(from, m);
          return k ? dragMarker(k) : { move: (p) => t.scrub(p.frame), commit: () => undefined };
        }
        if (held) return null;
        const h = hit(from, m);
        // a finger moves what is chosen already, and the view otherwise
        if (from.touch && (!h || (!isChosen(h) && h.on !== 'FADE'))) return null;
        const follow = (d: TimeDrag): TimeDrag => ({
          ...d,
          move(p, map) {
            pointer.current = p;
            d.move(p, map);
          },
        });
        if (!h) return follow(dragBox(from));
        switch (h.on) {
          case 'STRIP': {
            if (h.strip.strip.lock) return null;
            if (h.part !== 'BODY' || (from.mods.ctrl && h.strip.strip.type === 'SOUND'))
              return follow(dragStripPart(from, h));
            const on = chosen.strips.has(h.strip.strip.id);
            return follow(dragStrips(from, h, on ? chosen.strips : new Set([h.strip.strip.id])));
          }
          case 'SHOT':
            // (Alt moves the view, as in every time editor)
            if (from.mods.ctrl && h.part === 'BODY') return follow(dragShotEnd(from, h, 'SLIP'));
            return follow(
              h.part === 'BODY' ? dragShot(h) : dragShotEnd(from, h, from.mods.shift ? 'ROLL' : 'RIPPLE'),
            );
          case 'GAP':
            return follow(dragGap(from, h));
          case 'TRANSITION':
            return h.part === 'BODY' ? null : follow(dragTransition(h));
          case 'FADE':
            return follow(dragFade(h.side));
          case 'MARK':
            return follow(dragMark(from, h));
        }
      },
      cursor(p, m) {
        if (p.y < TOP) return markerAt(p, m) ? 'ew-resize' : 'col-resize';
        const h = hit(p, m);
        const over =
          h?.on === 'STRIP'
            ? h.strip.strip.id
            : h?.on === 'FADE'
              ? h.side
              : h?.on === 'MARK'
                ? markId(h.shot.shot.id, h.mark)
                : null;
        if (over !== hover.current) {
          hover.current = over;
          redraw();
        }
        if (!h) return 'default';
        if (h.on === 'STRIP') {
          if (h.strip.strip.lock) return 'not-allowed';
          if (h.part === 'LEVEL') return 'ns-resize';
          if (h.part === 'POINT') return 'move';
        }
        if (h.on === 'GAP' || h.on === 'FADE' || h.on === 'MARK') return 'ew-resize';
        return h.part === 'BODY' ? (h.on === 'TRANSITION' ? 'pointer' : 'grab') : 'ew-resize';
      },
    },
    () => ({ frame: t.frame.value, playing: t.playing.value }),
  );

  const made = state.made.value;
  useEffect(() => {
    const row = made && rows.find((r) => r.strips.some((x) => x.strip.id === made));
    const c = refs.canvas.current;
    if (!row || !c) return;
    const m = c.map();
    const high = m.height - m.top;
    if (row.top < m.scroll) state.scroll.value = row.top;
    else if (row.top + row.height > m.scroll + high) state.scroll.value = row.top + row.height + 8 - high;
    state.made.value = null;
  }, [made, rows]);

  // ---------------------------------------------------------------- keys

  const onKey = (e: KeyboardEvent): boolean => {
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (key === 'c') copy(s);
      else if (key === 'v') paste(s);
      else if (key === 'a') state.chosen.value = chooseStrips(strips.map((x) => x.strip.id));
      else return false;
      return true;
    }
    if (e.altKey) {
      if (key === 'arrowleft' || key === 'arrowright')
        nudge(s, (key === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
      else if (key === 'a') state.chosen.value = NOTHING;
      else return false;
      return true;
    }
    if (e.shiftKey && key === 'd') duplicate(s);
    else if (key === 's') split(s);
    else if (key === 'x' || key === 'delete' || key === 'backspace') remove(s);
    else if (key === 'm' && e.shiftKey) markHere(s);
    else if (key === 'm') mark(s);
    else if (key === 'i') setRange('in');
    else if (key === 'o') setRange('out');
    else if (key === 'a') state.chosen.value = chooseStrips(strips.map((x) => x.strip.id));
    else if (key === 'f') refs.canvas.current?.fit();
    else if (key === '+' || key === '=') zoom(1.4);
    else if (key === '-') zoom(1 / 1.4);
    else if (key === 'escape' && (chosen.strips.size || chosen.shots.size || chosen.transition))
      state.chosen.value = NOTHING;
    else if (key === ' ') t.toggle();
    else return filmKey(t, e);
    return true;
  };
  const setRange = (side: 'in' | 'out') => {
    const f = t.frame.peek();
    const [a, b] = t.range.peek() ?? [0, film.length];
    t.range.value = side === 'in' ? [f, b > f ? b : film.length] : [a < f + 1 ? a : 0, f + 1];
  };
  /** Zooms about the playhead when it is in the picture, else about the middle. */
  const zoom = (k: number) => {
    const c = refs.canvas.current;
    const m = c?.map();
    const x = m?.toX(t.frame.peek()) ?? -1;
    c?.zoom(k, m && x >= 0 && x <= m.width ? x : undefined);
  };
  const menuOpen = useRef(false);
  menuOpen.current = !!menu || picking;
  const latest = useRef(onKey);
  latest.current = onKey;
  useEffect(() => {
    // the keys of the timeline work while the pointer is over it, as everywhere in the editor
    const listen = (e: KeyboardEvent) => {
      if (menuOpen.current) return;
      const el = e.target as HTMLElement | null;
      const root = refs.host.current?.closest('.edit');
      if (
        el?.closest?.('input, textarea, select, [contenteditable], .menu, [aria-haspopup=menu]:focus-visible')
      )
        return;
      if (!inside.current && !root?.contains(document.activeElement)) return;
      if (e.repeat && !e.key.startsWith('Arrow')) return;
      if (!latest.current(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', listen, true);
    return () => {
      window.removeEventListener('keydown', listen, true);
      t.look(null);
    };
  }, [t]);

  const empty = !film.shots.length && !strips.length;
  return (
    <div
      class="column edit"
      data-testid="edit-timeline"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerEnter={() => (inside.current = true)}
      onPointerLeave={() => (inside.current = false)}
    >
      <TransportBar
        s={s}
        onFit={() => refs.canvas.current?.fit()}
        onZoom={zoom}
        onAdd={(x, y) => setMenu({ x, y, items: addItems(s, () => setPicking(true)) })}
        onCuts={(x, y) => setMenu({ x, y, items: cutsMenu(s) })}
        onRange={setRange}
        unit={<TimeUnitButton />}
      />
      <div class="dope-body">
        <div class="edit-names">
          <div class="dope-names-top" style={{ height: `${TOP}px` }} />
          <Names rows={rows} scroll={state.scroll.value} onMute={(r) => mute(s, r.strips)} />
        </div>
        <div
          class="edit-canvas"
          onContextMenu={(e) => {
            e.preventDefault();
            const c = refs.canvas.current;
            if (!c) return;
            const box = refs.host.current!.getBoundingClientRect();
            const m = c.map();
            const [x, y] = [e.clientX - box.left, e.clientY - box.top];
            const mods = { shift: false, ctrl: false, alt: false };
            openMenu({ x, y, frame: m.toFrame(x), rowY: y - m.top + m.scroll, mods, touch: false }, m);
          }}
          onDragOver={(e) => {
            if (!e.dataTransfer?.types.includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
          }}
          onDrop={(e) => {
            // sounds and pictures land at the frame under the pointer
            const files = [...(e.dataTransfer?.files ?? [])];
            const c = refs.canvas.current;
            if (!files.length || !c) return;
            e.preventDefault();
            e.stopPropagation();
            const box = refs.host.current!.getBoundingClientRect();
            const frame = Math.max(0, Math.round(c.map().toFrame(e.clientX - box.left)));
            void importFiles(files, { frame });
          }}
        >
          <TimeCanvasView refs={refs} testId="edit-canvas" label="The film: shots, titles and sounds">
            <TimeSlider
              frame={() => (t.playing.value ? t.frame.peek() : t.frame.value)}
              range={{ start: 0, end: Math.max(0, film.length - 1) }}
              count={count}
              height={TOP}
              onFrame={(f) => t.seek(f)}
            />
            {empty && (
              <div class="edit-empty" data-testid="edit-empty">
                <p>The film has no shots yet.</p>
                <button
                  type="button"
                  class="btn"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => addShot(s)}
                >
                  <Icon name="cameraAdd" /> Add a shot
                </button>
              </div>
            )}
          </TimeCanvasView>
        </div>
      </div>
      {picking && <SoundPicker s={s} onClose={() => setPicking(false)} />}
      {menu && <MenuList items={menu.items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** The names beside the rows, with their switch. */
function Names(p: { rows: readonly EditRow[]; scroll: number; onMute: (r: EditRow) => void }) {
  return (
    <div class="dope-tree" role="list" aria-label="Rows">
      <div style={{ transform: `translateY(${-p.scroll}px)` }}>
        {p.rows.map((r) => {
          const muted = r.strips.length > 0 && r.strips.every((x) => x.strip.mute);
          return (
            <div
              key={r.id}
              class={`edit-name ${r.kind === 'SHOTS' ? 'shots' : ''} ${muted ? 'muted' : ''}`}
              role="listitem"
              style={{ height: `${r.height}px` }}
            >
              <span title={r.label}>{r.label}</span>
              {r.kind !== 'SHOTS' && (
                <button
                  type="button"
                  class={`clip-switch mute ${muted ? 'on' : ''}`}
                  aria-pressed={muted}
                  aria-label={`Mute ${r.label}`}
                  title={r.kind === 'SOUND' ? 'Mute: not heard' : 'Mute: not seen'}
                  data-testid={`edit-mute-${r.id}`}
                  onClick={() => p.onMute(r)}
                >
                  M
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
