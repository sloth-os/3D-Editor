import { useEffect, useRef, useState } from 'preact/hooks';
import type { StudioPicture as Drawn, StudioWish } from './protocol';
import { Unwanted, studio } from './studio';

/** Whether an element has come into sight (then for good). */
function useSeen<T extends Element>(): [preact.RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return;
    const o = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), {
      rootMargin: '80px',
    });
    o.observe(ref.current);
    return () => o.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** Puts pixels on a canvas of their size. */
export function show(
  canvas: HTMLCanvasElement | null,
  p: { width: number; height: number; data: Uint8ClampedArray },
) {
  const g = canvas?.getContext('2d');
  if (!canvas || !g) return;
  if (canvas.width !== p.width) canvas.width = p.width;
  if (canvas.height !== p.height) canvas.height = p.height;
  g.putImageData(new ImageData(p.data as Uint8ClampedArray<ArrayBuffer>, p.width, p.height), 0, 0);
}

/**
 * A picture from the studio. While the next one is drawn the last one stays, dimmed; it is asked for when
 * it comes into sight, and `wait` milliseconds after the last change of the wish.
 */
export function StudioView(p: {
  wish: StudioWish;
  width: number;
  height: number;
  label: string;
  wait?: number;
  /** The picture somebody works on: before the thumbnails. */
  first?: boolean;
  class?: string;
  onDrawn?: (picture: Drawn) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [box, seen] = useSeen<HTMLDivElement>();
  const [state, setState] = useState<'waiting' | 'drawn' | 'failed'>('waiting');
  const [why, setWhy] = useState('');
  const key = JSON.stringify(p.wish);
  useEffect(() => {
    if (!seen) return;
    const done = (r: Drawn) => {
      show(canvas.current, r);
      setState('drawn');
      p.onDrawn?.(r);
    };
    const ready = studio().has(p.wish, p.width, p.height);
    if (ready) return done(ready);
    setState('waiting');
    const wanted = new AbortController();
    const timer = setTimeout(() => {
      studio()
        .draw(p.wish, p.width, p.height, wanted.signal, p.first)
        .then(
          (r) => !wanted.signal.aborted && done(r),
          (e: Error) => {
            if (wanted.signal.aborted || e instanceof Unwanted) return;
            setWhy(e.message);
            setState('failed');
          },
        );
    }, p.wait ?? 0);
    return () => {
      clearTimeout(timer);
      wanted.abort();
    };
  }, [key, seen, p.width, p.height]);
  return (
    <div
      ref={box}
      class={`studio-view ${state} ${p.class ?? ''}`}
      style={{ aspectRatio: `${p.width} / ${p.height}` }}
      title={state === 'failed' ? why : undefined}
    >
      <canvas ref={canvas} role="img" aria-label={p.label} aria-busy={state === 'waiting'} />
      {state === 'failed' && <span class="studio-failed">No picture</span>}
    </div>
  );
}
