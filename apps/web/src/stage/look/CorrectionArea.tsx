import { useRef } from 'preact/hooks';
import type { PlacedShape } from '@3d-editor/core';
import { dragged, type Area } from './correction-edit';

/*
 * The area of a correction over the picture of the Look panel: drag it to move it, drag the point at its
 * corner to size it; with the keys the arrows do so, with Shift its size.
 */

const STEP = 0.01;

export function CorrectionArea(p: {
  name: string;
  area: Area & Pick<PlacedShape, 'kind' | 'points'>;
  /** The picture's width over its height. */
  aspect: number;
  onChange: (a: Area, final: boolean) => void;
}) {
  const { area, aspect } = p;
  const drag = useRef<{ x: number; y: number; from: Area; size: boolean; last: Area | null } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const begin = (size: boolean) => (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    svg.current!.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, from: area, size, last: null };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    const r = svg.current!.getBoundingClientRect();
    d.last = dragged(d.from, (e.clientX - d.x) / r.width, (e.clientY - d.y) / r.height, d.size);
    p.onChange(d.last, false);
  };
  const end = (e: PointerEvent) => {
    const last = drag.current?.last;
    drag.current = null;
    if (last) {
      e.stopPropagation();
      p.onChange(last, true);
    }
  };
  const keyed = (e: KeyboardEvent) => {
    const to = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!to) return;
    e.preventDefault();
    e.stopPropagation();
    p.onChange(dragged(area, to[0] * STEP, to[1] * STEP, e.shiftKey), true);
  };
  // in units of the picture's height
  const [rx, ry] = [(area.width * aspect) / 2, area.height / 2];
  const at = `translate(${area.x * aspect} ${area.y}) rotate(${area.angle})`;
  const shape = { class: 'look-area-shape', onPointerDown: begin(false) };
  return (
    <svg
      ref={svg}
      class="look-area"
      viewBox={`0 0 ${aspect} 1`}
      preserveAspectRatio="none"
      role="group"
      aria-label={`Where ${p.name} is`}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <g
        transform={at}
        tabIndex={0}
        role="button"
        aria-label={`${p.name}: move with the arrows, size with Shift and the arrows`}
        data-testid="look-area"
        onKeyDown={keyed}
      >
        {area.kind === 'ELLIPSE' ? (
          <ellipse {...shape} rx={rx} ry={ry} />
        ) : area.kind === 'RECTANGLE' ? (
          <rect {...shape} x={-rx} y={-ry} width={2 * rx} height={2 * ry} />
        ) : (
          <polygon {...shape} points={(area.points ?? []).map(([x, y]) => `${x * rx},${y * ry}`).join(' ')} />
        )}
      </g>
      {/* (not turned with the shape, and never out of the picture) */}
      <circle
        class="look-area-size"
        data-testid="look-area-size"
        cx={Math.min(aspect - 0.04, Math.max(0.04, area.x * aspect + rx * 0.71))}
        cy={Math.min(0.96, Math.max(0.04, area.y + ry * 0.71))}
        r={0.035}
        onPointerDown={begin(true)}
      />
    </svg>
  );
}
