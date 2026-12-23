import { effect, signal, type Signal } from '@preact/signals';
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import type { ProjectSession } from '../../project/session';
import { TimeCanvas, type TimeCanvasSpec } from './time-canvas';
import { pageTo, showsFrame, type TimeView } from './time-view';

/*
 * The time canvas in a component (docs/film-interface.md, "A time editor"). The component renders when
 * what it shows changes; the canvas then paints anew. The current frame is followed from an effect, so
 * that playing paints its line and renders nothing.
 */

/** Which frames a panel counts: the scene's, or the film's. */
export type TimeSpace = 'scene' | 'film';

const views = new WeakMap<object, Record<TimeSpace, Signal<TimeView | null>>>();

/** What part of the time the open project's panels of one time show; null: all of it. */
export function timeViewOf(s: Pick<ProjectSession, 'view'>, space: TimeSpace): Signal<TimeView | null> {
  let of = views.get(s.view);
  if (!of) views.set(s.view, (of = { scene: signal(null), film: signal(null) }));
  return of[space];
}

export interface TimeCanvasRefs {
  host: RefObject<HTMLDivElement>;
  base: RefObject<HTMLCanvasElement>;
  over: RefObject<HTMLCanvasElement>;
  /** The controller, once the component is on the page. */
  canvas: RefObject<TimeCanvas>;
}

/**
 * Keeps a time canvas in the elements of the refs (TimeCanvasView renders them). `playhead` reads the
 * current frame and whether it plays: reading its signals there makes the line follow them.
 */
export function useTimeCanvas(
  spec: TimeCanvasSpec,
  playhead: () => { frame: number; playing: boolean },
): TimeCanvasRefs {
  const host = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const canvas = useRef<TimeCanvas>(null);
  const latest = useRef(playhead);
  latest.current = playhead;
  useLayoutEffect(() => {
    const c = new TimeCanvas(host.current!, base.current!, over.current!, spec);
    canvas.current = c;
    let shown = NaN;
    const stop = [
      effect(() => {
        void spec.view.value;
        void spec.rows?.scroll.value;
        c.invalidate();
      }),
      effect(() => {
        const { frame, playing } = latest.current();
        const view = spec.view.peek();
        const { width } = c.map();
        // the view goes along when it shows a part: a page further while playing, and by a step of the
        // keys, but not when the frame was out of the picture before
        if (view && width && frame !== shown && !showsFrame(view, frame, width))
          if (playing || showsFrame(view, shown, width)) spec.view.value = pageTo(view, frame, width);
        shown = frame;
        c.invalidate('over');
      }),
    ];
    return () => {
      for (const f of stop) f();
      c.dispose();
      canvas.current = null;
    };
    // (the signals of a spec are those of the project, which stays the same while the panel lives)
  }, [spec.view]);
  useEffect(() => canvas.current?.update(spec));
  return { host, base, over, canvas };
}
