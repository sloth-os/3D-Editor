import { useEffect, useRef, useState } from 'preact/hooks';
import type { SpeechWord } from '@3d-editor/core';

/*
 * The waveform of a take with its two ends, which are dragged (or moved with the arrow keys): what lies
 * outside of them is not heard. The words stand under it where they are said.
 */

/** Seconds an arrow key moves an end by; with Shift ten times that. */
const KEY_S = 0.02;
/** Shortest take (s). */
const LEAST = 0.1;

interface Props {
  samples: Float32Array;
  rate: number;
  from: number;
  to: number;
  words?: readonly SpeechWord[];
  /** Moves an end while it is dragged… */
  onCut: (from: number, to: number) => void;
}

export function Waveform({ samples, rate, from, to, words = [], onCut }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drag, show] = useState<{ side: 'from' | 'to'; at: number } | null>(null);
  // (the hand may let go before the last move is drawn)
  const held = useRef(drag);
  const setDrag = (d: typeof drag) => show((held.current = d));
  const [width, setWidth] = useState(600);
  const seconds = samples.length / rate;
  const a = drag?.side === 'from' ? drag.at : from;
  const b = drag?.side === 'to' ? drag.at : to;

  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const seen = new ResizeObserver(() => setWidth(Math.max(80, el.clientWidth)));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  useEffect(() => {
    const el = canvas.current;
    const c = el?.getContext('2d');
    if (!el || !c) return;
    const dense = Math.min(2, window.devicePixelRatio || 1);
    const w = (el.width = Math.round(width * dense));
    const h = (el.height = Math.round(84 * dense));
    const css = getComputedStyle(el);
    const [on, off] = [
      css.getPropertyValue('--wave') || '#8fb7f0',
      css.getPropertyValue('--wave-off') || '#5a5a5a',
    ];
    c.clearRect(0, 0, w, h);
    const step = samples.length / w;
    for (let x = 0; x < w; x++) {
      let top = 0;
      for (let i = Math.floor(x * step); i < (x + 1) * step && i < samples.length; i++)
        top = Math.max(top, Math.abs(samples[i]));
      // quiet ends of words are seen too
      const high = Math.max(dense, Math.sqrt(top) * h * 0.94);
      const t = (x / w) * seconds;
      c.fillStyle = t >= a && t <= b ? on : off;
      c.fillRect(x, (h - high) / 2, 1, high);
    }
  }, [samples, seconds, width, a, b]);

  const secondsAt = (e: PointerEvent): number => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(seconds, ((e.clientX - r.left) / r.width) * seconds));
  };
  const place = (side: 'from' | 'to', t: number): number =>
    side === 'from' ? Math.max(0, Math.min(b - LEAST, t)) : Math.min(seconds, Math.max(a + LEAST, t));
  const end = (side: 'from' | 'to') => {
    const at = side === 'from' ? a : b;
    return (
      <div
        class={`wave-end ${side}`}
        style={{ left: `${(at / seconds) * 100}%` }}
        role="slider"
        tabIndex={0}
        aria-label={side === 'from' ? 'Beginning of the take' : 'End of the take'}
        aria-valuemin={0}
        aria-valuemax={Math.round(seconds * 100) / 100}
        aria-valuenow={Math.round(at * 100) / 100}
        aria-valuetext={`${at.toFixed(2)} seconds`}
        data-testid={`wave-${side}`}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag({ side, at });
        }}
        onPointerMove={(e) => held.current?.side === side && setDrag({ side, at: place(side, secondsAt(e)) })}
        onPointerUp={() => {
          const last = held.current;
          if (last?.side !== side) return;
          setDrag(null);
          if (Math.abs(last.at - (side === 'from' ? from : to)) <= 0.002) return;
          onCut(side === 'from' ? last.at : from, side === 'to' ? last.at : to);
        }}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={(e) => {
          const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!by) return;
          e.preventDefault();
          e.stopPropagation();
          const t = place(side, at + by * KEY_S * (e.shiftKey ? 10 : 1));
          onCut(side === 'from' ? t : a, side === 'to' ? t : b);
        }}
      >
        <i />
      </div>
    );
  };
  return (
    <div class="wave" data-testid="wave">
      <div class="wave-box" ref={box}>
        <canvas ref={canvas} />
        {end('from')}
        {end('to')}
      </div>
      <div class="wave-words" aria-hidden="true">
        {words.map((w, i) => (
          <span
            key={i}
            style={{
              left: `${(w.start / seconds) * 100}%`,
              maxWidth: `${(((words[i + 1]?.start ?? seconds) - w.start) / seconds) * 100}%`,
            }}
          >
            {w.text}
          </span>
        ))}
      </div>
    </div>
  );
}
