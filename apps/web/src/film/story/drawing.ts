/*
 * Drawing a storyboard panel: what a pen, a marker and an eraser leave on paper. A stroke is kept as its
 * points, so taking one back draws the others again.
 */

export type BoardTool = 'PEN' | 'MARKER' | 'ERASER';

export interface BoardStroke {
  tool: BoardTool;
  color: string;
  /** Width at full pressure, in pixels of the panel. */
  width: number;
  /** x, y, pressure, x, y, pressure … in pixels of the panel. */
  points: number[];
}

export const PAPER = '#f6f3ec';
/** Width of a panel's picture; its height follows the film's shape. */
export const BOARD_WIDTH = 1280;

/** What a pen's pressure makes of its width: thin when it barely touches. A mouse presses half. */
export const penWidth = (width: number, pressure: number): number =>
  width * (0.25 + 1.1 * Math.max(0, Math.min(1, pressure || 0.5)) ** 1.2);

/** Points so close to the last one that they only make the line tremble are left out. */
export function addPoint(points: number[], x: number, y: number, pressure: number): boolean {
  const n = points.length;
  if (n && Math.hypot(points[n - 3] - x, points[n - 2] - y) < 1.5) return false;
  points.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(pressure * 100) / 100);
  return true;
}

export type BoardCanvas = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function paintStroke(g: BoardCanvas, s: BoardStroke): void {
  const p = s.points;
  const n = p.length / 3;
  if (!n) return;
  g.save();
  g.lineCap = g.lineJoin = 'round';
  g.strokeStyle = g.fillStyle = s.tool === 'ERASER' ? PAPER : s.color;
  if (s.tool === 'MARKER') {
    // one stroke is one coat, however often it crosses itself
    g.globalCompositeOperation = 'multiply';
    g.globalAlpha = 0.55;
  }
  const widthAt = (i: number) => (s.tool === 'PEN' ? penWidth(s.width, p[3 * i + 2]) : s.width);
  if (n === 1) {
    g.beginPath();
    g.arc(p[0], p[1], widthAt(0) / 2, 0, 2 * Math.PI);
    g.fill();
  } else if (s.tool === 'PEN') {
    // from the middle of a stretch to the middle of the next, each as wide as it was pressed
    let [x, y] = [p[0], p[1]];
    for (let i = 1; i < n; i++) {
      const last = i === n - 1;
      const mx = last ? p[3 * i] : (p[3 * i] + p[3 * i + 3]) / 2;
      const my = last ? p[3 * i + 1] : (p[3 * i + 1] + p[3 * i + 4]) / 2;
      g.lineWidth = widthAt(i);
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(p[3 * i], p[3 * i + 1], mx, my);
      g.stroke();
      [x, y] = [mx, my];
    }
  } else {
    g.lineWidth = s.width;
    g.beginPath();
    g.moveTo(p[0], p[1]);
    for (let i = 1; i < n - 1; i++)
      g.quadraticCurveTo(
        p[3 * i],
        p[3 * i + 1],
        (p[3 * i] + p[3 * i + 3]) / 2,
        (p[3 * i + 1] + p[3 * i + 4]) / 2,
      );
    g.lineTo(p[3 * n - 3], p[3 * n - 2]);
    g.stroke();
  }
  g.restore();
}
