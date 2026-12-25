import { useEffect, useRef } from 'preact/hooks';
import type { Vec3 } from '@3d-editor/core';
import { NumberField } from '../../ui/fields/fields';
import { fromWheel, rimColour, toWheel } from './wheel';

/** One wheel: drag its point for a colour, the field under it for the brightness; a double click resets. */
export function Wheel(p: {
  label: string;
  title: string;
  value: Readonly<Vec3>;
  neutral: number;
  /** How far the rim moves a channel from the mean. */
  reach: number;
  min: number;
  max: number;
  testId: string;
  onChange: (v: Vec3, final: boolean) => void;
  onReset: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const at = toWheel(p.value, p.reach);
  const drag = useRef<{ x: number; y: number; from: { x: number; y: number }; last: Vec3 | null } | null>(
    null,
  );
  useEffect(() => {
    const g = canvas.current?.getContext('2d');
    if (!g) return;
    const n = g.canvas.width;
    const c = n / 2;
    const r = c - 3;
    g.clearRect(0, 0, n, n);
    const rim = g.createConicGradient(0, c, c);
    // canvas angles go clockwise from the right, the wheel's the other way
    for (let i = 0; i <= 24; i++)
      rim.addColorStop(i / 24, `rgb(${rimColour(-(i / 24) * 2 * Math.PI).join(',')})`);
    g.fillStyle = rim;
    g.beginPath();
    g.arc(c, c, r, 0, 7);
    g.fill();
    const inner = g.createRadialGradient(c, c, 0, c, c, r - 5);
    inner.addColorStop(0, '#3a3a3a');
    inner.addColorStop(1, '#262626');
    g.fillStyle = inner;
    g.beginPath();
    g.arc(c, c, r - 5, 0, 7);
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.13)';
    g.beginPath();
    g.moveTo(c - r + 6, c);
    g.lineTo(c + r - 6, c);
    g.moveTo(c, c - r + 6);
    g.lineTo(c, c + r - 6);
    g.stroke();
    const far = Math.max(1, Math.hypot(at.x, at.y));
    g.fillStyle = '#fff';
    g.strokeStyle = '#000';
    g.beginPath();
    g.arc(c + (at.x / far) * (r - 8), c - (at.y / far) * (r - 8), 5, 0, 7);
    g.fill();
    g.stroke();
  });
  const move = (x: number, y: number) => {
    const d = drag.current!;
    const size = canvas.current!.getBoundingClientRect().width / 2;
    // half the way of the hand: small colours are what one sets here
    d.last = fromWheel(
      { x: d.from.x + (x - d.x) / size / 2, y: d.from.y - (y - d.y) / size / 2, level: at.level },
      p.reach,
      p.min,
      p.max,
    );
    p.onChange(d.last, false);
  };
  return (
    <div class="look-wheel" title={p.title}>
      <span>{p.label}</span>
      <canvas
        ref={canvas}
        width={92}
        height={92}
        data-testid={p.testId}
        role="slider"
        aria-label={`${p.label} colour`}
        aria-valuetext={p.value.map((v) => v.toFixed(2)).join(', ')}
        tabIndex={0}
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, from: { x: at.x, y: at.y }, last: null };
        }}
        onPointerMove={(e) => drag.current && move(e.clientX, e.clientY)}
        onPointerUp={() => {
          const last = drag.current?.last;
          drag.current = null;
          if (last) p.onChange(last, true);
        }}
        onPointerCancel={() => {
          drag.current = null;
          p.onChange([...p.value] as Vec3, true);
        }}
        onDblClick={p.onReset}
        onKeyDown={(e) => {
          const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
          if (!step) return;
          e.preventDefault();
          e.stopPropagation();
          p.onChange(
            fromWheel({ ...at, x: at.x + step[0] * 0.03, y: at.y + step[1] * 0.03 }, p.reach, p.min, p.max),
            true,
          );
        }}
      />
      <NumberField
        value={at.level}
        min={p.min}
        max={p.max}
        step={0.005}
        precision={3}
        testId={`${p.testId}-level`}
        title={`${p.label}: brightness`}
        onChange={(level, final) => p.onChange(fromWheel({ ...at, level }, p.reach, p.min, p.max), final)}
      />
    </div>
  );
}
