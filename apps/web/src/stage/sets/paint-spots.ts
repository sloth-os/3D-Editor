import type { SetRecord, Vec3 } from '@3d-editor/core';

/* The marks and camera spots of a set over the viewport: a ring with the way one faces, a small camera. */

type Project = (p: Vec3) => { x: number; y: number; z: number };

const ahead = (p: { z: number }): boolean => p.z > -1 && p.z < 1;

export function paintSpots(
  g: CanvasRenderingContext2D,
  set: SetRecord,
  hover: string,
  project: Project,
  size: { width: number; height: number },
): number {
  let drawn = 0;
  g.font = '11px sans-serif';
  g.textBaseline = 'middle';
  for (const s of set.spots) {
    const on = s.name === hover;
    const at = project(s.at);
    if (!ahead(at) || at.x < -40 || at.y < -40 || at.x > size.width + 40 || at.y > size.height + 40) continue;
    const color = on ? '#ffb347' : s.kind === 'mark' ? '#8fd0ff' : '#d9c8ff';
    drawn++;
    g.lineWidth = on ? 2.5 : 1.5;
    if (s.kind === 'mark') {
      const r = Math.min(0.5, Math.max(0.25, s.radius || 0.3));
      const ring = Array.from({ length: 33 }, (_, i) => {
        const a = (i / 32) * 2 * Math.PI;
        return project([s.at[0] + Math.cos(a) * r, s.at[1] + Math.sin(a) * r, s.at[2] + 0.02]);
      });
      // 0 faces −Y
      const face: Vec3 = [Math.sin(s.yaw), -Math.cos(s.yaw), 0];
      const tip = project([s.at[0] + face[0] * r * 1.9, s.at[1] + face[1] * r * 1.9, s.at[2] + 0.02]);
      const foot = project([s.at[0] + face[0] * r, s.at[1] + face[1] * r, s.at[2] + 0.02]);
      if (![...ring, tip, foot].every(ahead)) continue;
      for (const [style, width] of [
        ['rgba(12,14,18,0.6)', g.lineWidth + 2],
        [color, g.lineWidth],
      ] as const) {
        g.beginPath();
        ring.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
        g.moveTo(foot.x, foot.y);
        g.lineTo(tip.x, tip.y);
        g.strokeStyle = style;
        const before = g.lineWidth;
        g.lineWidth = width;
        g.stroke();
        g.lineWidth = before;
      }
    } else {
      g.fillStyle = color;
      g.strokeStyle = 'rgba(12,14,18,0.8)';
      g.beginPath();
      g.rect(at.x - 7, at.y - 4.5, 10, 9);
      g.moveTo(at.x + 3, at.y);
      g.lineTo(at.x + 8, at.y - 4);
      g.lineTo(at.x + 8, at.y + 4);
      g.closePath();
      g.stroke();
      g.fill();
    }
    const text = s.name.replaceAll('_', ' ');
    const y = s.kind === 'mark' ? at.y - 13 : at.y - 12;
    g.textAlign = 'center';
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(12,14,18,0.75)';
    g.strokeText(text, at.x, y);
    g.fillStyle = color;
    g.fillText(text, at.x, y);
  }
  return drawn;
}
