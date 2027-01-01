import { signal, type Signal } from '@preact/signals';
import {
  linearHex,
  meshesUnder,
  paintSizeFor,
  type FlatBlend,
  type MeshData,
  type MeshPaint,
  type ObjectData,
  type SceneDoc,
  type Vec3,
} from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';

export type PaintTool = 'DRAW' | 'SOFTEN' | 'SMEAR' | 'ERASE' | 'FILL' | 'PICK';
export type FillReach = 'PIECE' | 'MATERIAL' | 'ALL';

/** What this person paints with, kept while the project is open. */
export interface PaintState {
  tool: Signal<PaintTool>;
  colour: Signal<string>;
  /** The colour before, which X brings back. */
  other: Signal<string>;
  blend: Signal<Exclude<FlatBlend, 'ERASE'>>;
  /** Radius in pixels. */
  size: Signal<number>;
  strength: Signal<number>;
  hardness: Signal<number>;
  grain: Signal<number>;
  mirror: Signal<boolean>;
  /** What the pressure of a pen changes. */
  pressSize: Signal<boolean>;
  pressStrength: Signal<boolean>;
  fill: Signal<FillReach>;
  /** Whether the active object can be painted at once, or is being unwrapped. */
  ready: Signal<'NOTHING' | 'WAIT' | 'READY' | 'FAILED'>;
  /** The painting under the brush: the stored one, or the one that the first stroke begins. */
  under: Signal<MeshPaint | null>;
}

const states = new WeakMap<object, PaintState>();

export function paintStateOf(s: Pick<ProjectSession, 'view'>): PaintState {
  let state = states.get(s.view);
  if (!state)
    states.set(
      s.view,
      (state = {
        tool: signal('DRAW'),
        colour: signal('#c0392b'),
        other: signal('#f4efe4'),
        blend: signal('MIX'),
        size: signal(28),
        strength: signal(1),
        hardness: signal(0.6),
        grain: signal(0),
        mirror: signal(false),
        pressSize: signal(true),
        pressStrength: signal(false),
        fill: signal('PIECE'),
        ready: signal('NOTHING'),
        under: signal(null),
      }),
    );
  return state;
}

/** Takes a colour; the one before stays at hand. */
export function takeColour(state: PaintState, colour: string): void {
  if (colour === state.colour.peek()) return;
  state.other.value = state.colour.peek();
  state.colour.value = colour;
}

/** Lengths of a matrix's axes. */
export const axesOf = (m: ArrayLike<number>): Vec3 =>
  [0, 4, 8].map((k) => Math.sqrt(m[k] ** 2 + m[k + 1] ** 2 + m[k + 2] ** 2) || 1) as Vec3;

/** The mesh the hand tools are for: the active one, or the only one under the root of a model. */
export function activeMesh(s: ProjectSession): ObjectData | null {
  const o = s.state.activeId ? s.doc.getObject(s.state.activeId) : null;
  if (!o || o.type === 'MESH') return o;
  const under = meshesUnder(s.doc, o.id);
  return under.length === 1 ? under[0] : o;
}

/** The mesh that would be painted. */
export function paintedMesh(s: ProjectSession): { object: ObjectData; id: string; mesh: MeshData } | null {
  const o = activeMesh(s);
  const mesh = o?.type === 'MESH' && o.data ? s.doc.getMesh(o.data) : null;
  return o && mesh?.faces.length ? { object: o, id: o.data!, mesh } : null;
}

/** The size its painting has, or would be begun with, and the scale it is measured in. */
export function paintingOf(doc: SceneDoc, o: ObjectData, mesh: MeshData) {
  const scale = axesOf(doc.worldMatrix(o.id));
  return { scale, size: paintSizeFor(mesh, scale) };
}

/** The colours of a project's materials and strokes, those used most first, no two alike. */
export function projectColours(doc: SceneDoc, active: string | null, most = 28): string[] {
  const seen = new Map<string, number>();
  const add = (c: Readonly<Vec3>, weight: number) => {
    const hex = linearHex(c);
    seen.set(hex, (seen.get(hex) ?? 0) + weight);
  };
  const used = new Map<string, number>();
  for (const o of doc.listObjects()) {
    if (o.type !== 'MESH' || !o.data) continue;
    for (const slot of o.material_slots)
      if (slot) used.set(slot, (used.get(slot) ?? 0) + (o.id === active ? 50 : 1));
    // (a stroke is a colour somebody chose: before those of materials)
    for (const stroke of doc.getMeshPaint(o.data)?.strokes ?? [])
      if (stroke.blend === 'MIX' || stroke.blend === 'MULTIPLY' || stroke.blend === 'LIGHTEN')
        add(stroke.color as Vec3, 200);
  }
  for (const [id, n] of used) {
    const m = doc.getMaterial(id);
    if (m && !m.textures?.base_color) add([m.base_color[0], m.base_color[1], m.base_color[2]], n);
  }
  const out: { hex: string; rgb: number[] }[] = [];
  for (const [hex] of [...seen].sort((a, b) => b[1] - a[1])) {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    if (out.some((c) => c.rgb.every((x, i) => Math.abs(x - rgb[i]) < 10))) continue;
    out.push({ hex, rgb });
    if (out.length === most) break;
  }
  return out.map((c) => c.hex);
}
