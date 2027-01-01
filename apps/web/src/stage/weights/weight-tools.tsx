import { effect, untracked } from '@preact/signals';
import {
  MAX_WEIGHT_POINTS,
  REST_CHANNELS,
  otherSide,
  poseAt,
  sameFaces,
  skinNormals,
  strokeSkin,
  vertexNeighbours,
  weightColours,
  weightCoverage,
  type Mat4,
  type MeshData,
  type Vec3,
  type VertexNeighbours,
  type WeightBlend,
  type WeightDab,
} from '@3d-editor/core';
import { toast, workspace } from '../../app/store';
import { viewport } from '../../editor/editor';
import type { MenuItem } from '../../editor/menus';
import { lastOperator } from '../../editor/runner';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import type { ViewportEngine } from '../../viewport/engine';
import { showSide } from '../../ui/panels';
import { run } from '../act';
import { boneShapes, nearestShape, projectShapes, type BoneShape } from '../bone-shapes';
import { SurfaceBrush, type BrushHit, type BrushSize } from '../hands/surface-brush';
import type { ModeTools, PenKeys, ScreenPoint } from '../hooks';
import { paintBones } from '../overlay-paint';
import { axesOf } from '../paint/paint-state';
import { WeightBar } from './WeightBar';
import { OnSkin } from './on-skin';
import { SkinMap, type Parts } from './skin-map';
import {
  boneOf,
  skinOfActive,
  weightStateOf,
  weightsAt,
  type Skin,
  type WeightState,
  type WeightTool,
} from './weight-state';

/*
 * Weight Paint: the weights of one bone in colours on the figure as it stands, bent for a look where one
 * likes. A stroke is reckoned while it is drawn by the functions the operator uses, from the same places on
 * the mesh at rest, and stored when the brush is lifted.
 */

export function createTools(engine: ViewportEngine, session: ProjectSession, host: HTMLElement): ModeTools {
  const brush = new WeightBrush(engine, session, host);
  showSide(workspace.peek(), 'weights');
  return {
    pen: brush,
    Bar: () => <WeightBar s={session} />,
    menu: () => brush.menu(),
    key: (k) => brush.key(k),
    sphere: () => null,
    dispose: () => brush.dispose(),
  };
}

interface Stroke {
  skin: Skin;
  bone: string;
  /** The bone of the other side, which is painted at the mirrored places. */
  other: string | null;
  names: string[];
  start: Float32Array[];
  share: number[] | null;
  locked: Set<number>;
  blend: WeightBlend;
  weight: number;
  hardness: number;
  scale: Vec3;
  normals: Float32Array;
  neighbours?: VertexNeighbours;
  dabs: WeightDab[];
  cover: Float32Array;
  mirrored: Float32Array | null;
}

const flip = (d: WeightDab): WeightDab => ({
  ...d,
  at: [-d.at[0], d.at[1], d.at[2]],
  ...(d.normal ? { normal: [-d.normal[0], d.normal[1], d.normal[2]] as Vec3 } : {}),
});

class WeightBrush extends SurfaceBrush {
  private readonly state: WeightState;
  private readonly disposers: (() => void)[] = [];
  private readonly colours: OnSkin;
  private skin: Skin | null = null;
  private bone: string | null = null;
  private live: Float32Array[] | null = null;
  private stroke: Stroke | null = null;
  private lifted = false;
  private map: SkinMap | null = null;
  private known: { mesh: MeshData; around?: VertexNeighbours; normals?: Float32Array; by?: string } | null =
    null;
  private shapes: { of: unknown; list: BoneShape[] } | null = null;
  private under: ScreenPoint | null = null;

  constructor(engine: ViewportEngine, session: ProjectSession, host: HTMLElement) {
    super(engine, session, host);
    const state = (this.state = weightStateOf(session));
    this.colours = new OnSkin(engine);
    lastOperator.value = null;
    state.bend.value = 0;
    let first = true;
    this.disposers.push(
      effect(() => {
        const id = session.state.$activeId.value;
        void sceneRevisionOf(session).value;
        void state.bone.value;
        untracked(() => {
          if (this.pressed) return;
          this.skin = skinOfActive(session);
          const bone = this.skin && boneOf(state, this.skin);
          if (bone !== this.bone) state.bend.value = 0;
          this.bone = bone;
          this.live = null;
          this.colours.show(this.skin ? id : null, () => this.shades());
          this.schedule();
        });
      }),
      effect(() => {
        const [bend, axis] = [state.bend.value, state.axis.value];
        void state.bone.value;
        if (first) return void (first = false);
        untracked(() => this.bend(bend, axis));
      }),
      effect(() => {
        void state.size.value;
        void state.hardness.value;
        void state.strength.value;
        void state.tool.value;
        this.schedule();
      }),
    );
  }

  override dispose(): void {
    super.dispose();
    for (const d of this.disposers) d();
    this.state.bend.value = 0;
    this.engine.setPreview(null);
    this.colours.dispose();
  }

  // ---------------------------------------------------------------- what is shown

  /** The bone turned about its own axis on top of the pose it has: shown, never stored. */
  private bend(degrees: number, axis: 0 | 1 | 2): void {
    const { rig } = this.skin ?? {};
    const { bone } = this;
    if (!rig || !bone || !degrees) return this.engine.setPreview(null);
    const now = poseAt(this.session.doc, rig.id, this.session.state.frame)[bone];
    const base = now ?? REST_CHANNELS;
    const turned = [...base.rotation_euler] as Vec3;
    turned[axis] += (degrees * Math.PI) / 180;
    this.engine.setPreview({ poses: new Map([[rig.id, { [bone]: { ...base, rotation_euler: turned } }]]) });
  }

  private mapOf(): SkinMap | null {
    const { skin } = this;
    const mesh = this.shown()?.mesh;
    if (!skin || !mesh) return null;
    if (this.map?.rest !== skin.mesh || !sameFaces(this.map.shown, mesh))
      this.map = new SkinMap(skin.mesh, mesh, skin.object.modifiers);
    else if (this.map.shown !== mesh) this.map = this.map.moved(mesh);
    return this.map;
  }

  private shades(): Float32Array | null {
    const { skin, bone } = this;
    const map = this.mapOf();
    if (!skin || !map?.fits) return null;
    const groups = this.live ?? skin.groups;
    const n = skin.mesh.positions.length / 3;
    const sum = new Float32Array(n);
    for (const i of skin.share) {
      const g = groups[i];
      for (let v = 0; v < n; v++) sum[v] += g[v];
    }
    const own = (this.stroke?.names ?? skin.names).indexOf(bone ?? '');
    const w = own < 0 ? new Float32Array(n) : groups[own];
    return Float32Array.from(weightColours(map.spread(w), [map.spread(sum)]));
  }

  private bones(): BoneShape[] {
    const { skin } = this;
    const ev = skin?.rig && this.engine.ev?.byId.get(skin.rig.id);
    if (!skin || !ev || !ev.pose) return [];
    if (this.shapes?.of !== ev)
      this.shapes = {
        of: ev,
        list: boneShapes(ev.worldMatrix as Mat4, ev.pose, (name) => !skin.bones.includes(name)),
      };
    return this.shapes.list;
  }

  protected override drawMore(g: CanvasRenderingContext2D): void {
    const { bone } = this;
    const shapes = this.bones();
    const pixels = projectShapes(shapes, (p) => this.engine.project(p));
    const hover =
      this.state.tool.peek() === 'BONE' && this.under
        ? (nearestShape(pixels, this.under.x, this.under.y, 12)?.name ?? null)
        : null;
    paintBones(g, shapes, pixels, { chosen: bone ? [bone] : [], hover, pinned: [] });
    if (this.under) this.drawNumbers(g, this.under);
  }

  /** The vertex under the brush, its weights beside it. */
  private drawNumbers(g: CanvasRenderingContext2D, p: ScreenPoint): void {
    const hit = this.hit(p);
    const map = this.mapOf();
    const { skin } = this;
    delete this.canvas.dataset.vertex;
    if (!hit || !skin || !map?.fits) return;
    const parts = this.partsAt(hit, map);
    if (!parts.length) return;
    const v = parts[0][0];
    const groups = this.live ?? skin.groups;
    const names = this.stroke?.names ?? skin.names;
    const share = this.stroke?.share ?? skin.share;
    const list = weightsAt({ names, groups, share }, [[v, 1]]);
    const all = list.map((w) => [w.name, w.weight.toFixed(2)] as const);
    this.canvas.dataset.vertex = JSON.stringify({ vertex: v, weights: Object.fromEntries(all) });
    // (while the brush is down only its own bone, so that the box does not cover what is painted)
    const lines = this.pressed ? [] : [`Vertex ${v}`, ...(list.length ? [] : ['held by no bone'])];
    const rows = this.pressed ? all.filter(([name]) => name === this.bone) : all;
    if (!lines.length && !rows.length) return;
    g.font = '11px system-ui, sans-serif';
    g.textBaseline = 'middle';
    const wide = Math.max(
      ...lines.map((l) => g.measureText(l).width),
      ...rows.map(([n]) => g.measureText(n).width + 34),
    );
    const tall = (lines.length + rows.length) * 14 + 8;
    const { size } = this.state;
    const r = Math.min(size.peek(), 60);
    // (beside the brush, on the side with room for it; above a finger)
    const x = p.x + r + 14 + wide + 14 < this.engine.width ? p.x + r + 14 : p.x - r - 28 - wide;
    const y = Math.max(6, Math.min(this.engine.height - tall - 6, p.y - tall - 6));
    g.globalAlpha = 0.82;
    g.fillStyle = '#161616';
    g.beginPath();
    g.roundRect(x, y, wide + 14, tall, 4);
    g.fill();
    g.globalAlpha = 1;
    g.textAlign = 'left';
    lines.forEach((l, i) => {
      g.fillStyle = '#9a9a9a';
      g.fillText(l, x + 7, y + 11 + i * 14);
    });
    rows.forEach(([name, w], i) => {
      const at = y + 11 + (lines.length + i) * 14;
      g.fillStyle = name === this.bone ? '#ff9a3c' : '#e6e6e6';
      g.fillText(name, x + 7, at);
      g.textAlign = 'right';
      g.fillText(w, x + 7 + wide, at);
      g.textAlign = 'left';
    });
  }

  private partsAt(hit: BrushHit, map: SkinMap): Parts {
    const o = this.shown()!;
    const q = new DOMMatrix(o.worldMatrix as number[]).inverse().transformPoint(new DOMPoint(...hit.point));
    return map.at(hit.face, [q.x, q.y, q.z]);
  }

  // ---------------------------------------------------------------- the brush

  protected brush(): BrushSize {
    const { size, strength, hardness } = this.state;
    return { size: size.peek(), strength: strength.peek(), hardness: hardness.peek() };
  }

  protected target(): string | null {
    return this.skin?.object.id ?? null;
  }

  override hover(p: ScreenPoint | null): void {
    this.under = p;
    super.hover(p);
  }

  override press(p: Parameters<SurfaceBrush['press']>[0], keys: PenKeys): boolean {
    this.under = p;
    if (this.state.tool.peek() === 'BONE') {
      this.pickBone(p);
      return true;
    }
    return super.press(p, keys);
  }

  override move(points: Parameters<SurfaceBrush['move']>[0]): void {
    this.under = points[points.length - 1] ?? this.under;
    super.move(points);
  }

  /** The bone drawn at a place, or the one that holds the surface there most. */
  private pickBone(p: ScreenPoint): void {
    const { skin } = this;
    if (!skin) return;
    const near = nearestShape(
      projectShapes(this.bones(), (q) => this.engine.project(q)),
      p.x,
      p.y,
      12,
    );
    const map = this.mapOf();
    const hit = near || !map?.fits ? null : this.hit(p);
    const name = near?.name ?? (hit && weightsAt(skin, this.partsAt(hit, map!), 1)[0]?.name);
    if (name) this.state.bone.value = name;
  }

  protected begin(_at: BrushHit, keys: PenKeys): boolean {
    const { skin, bone, state, session } = this;
    const map = this.mapOf();
    if (!skin || !bone || !map) return false;
    if (!map.fits) {
      toast('The modifiers of this mesh hide its vertices: switch them off in the viewport first', 'warning');
      return false;
    }
    if (state.locked.peek().has(bone)) {
      toast(`The weights of ${bone} are locked`, 'warning');
      return false;
    }
    const tool = state.tool.peek() as WeightBlend;
    const blend =
      keys.ctrl || keys.eraser ? (tool === 'SUBTRACT' ? 'ADD' : 'SUBTRACT') : keys.shift ? 'SMOOTH' : tool;
    const names = [...skin.names];
    const start = [...skin.groups];
    const n = skin.mesh.positions.length / 3;
    const add = (name: string) => {
      if (names.includes(name)) return;
      names.push(name);
      start.push(new Float32Array(n));
    };
    add(bone);
    const twin = otherSide(bone);
    const both = state.mirror.peek() && (twin === bone || skin.bones.includes(twin));
    if (both) add(twin);
    const scale = axesOf(session.doc.worldMatrix(skin.object.id));
    if (this.known?.mesh !== skin.mesh) this.known = { mesh: skin.mesh };
    if (this.known.by !== scale.join()) {
      this.known.normals = skinNormals(skin.mesh, scale);
      this.known.by = scale.join();
    }
    if (blend === 'SMOOTH') this.known.around ??= vertexNeighbours(skin.mesh);
    this.stroke = {
      skin,
      bone,
      other: both ? twin : null,
      names,
      start,
      share: state.share.peek() ? names.flatMap((name, i) => (skin.bones.includes(name) ? [i] : [])) : null,
      locked: new Set(names.flatMap((name, i) => (state.locked.peek().has(name) ? [i] : []))),
      blend,
      weight: state.weight.peek(),
      hardness: state.hardness.peek(),
      scale,
      normals: this.known.normals!,
      neighbours: this.known.around,
      dabs: [],
      cover: new Float32Array(n),
      mirrored: both ? new Float32Array(n) : null,
    };
    this.live = start;
    this.lifted = false;
    return true;
  }

  protected go(at: readonly (BrushHit | null)[]): void {
    const { stroke, state } = this;
    const map = this.mapOf();
    if (!stroke || !map) return;
    const strength = state.strength.peek();
    const P = stroke.skin.mesh.positions;
    const fresh: WeightDab[] = [];
    // (the way goes on from the last place)
    const before = this.lifted ? undefined : stroke.dabs[stroke.dabs.length - 1];
    if (before) fresh.push(before);
    const flush = () => {
      if (fresh.length < (fresh[0] === before ? 2 : 1)) return;
      stroke.dabs.push(...fresh.slice(fresh[0] === before ? 1 : 0));
      const merge = (into: Float32Array, way: WeightDab[]) =>
        weightCoverage(P, stroke.normals, way, stroke.hardness, stroke.scale).forEach((k, v) => {
          if (k > into[v]) into[v] = k;
        });
      merge(stroke.cover, fresh);
      if (stroke.mirrored) merge(stroke.mirrored, fresh.map(flip));
    };
    for (const h of at) {
      if (!h) {
        this.lifted = stroke.dabs.length + fresh.length > 0;
        continue;
      }
      const parts = this.partsAt(h, map);
      const mix = (of: (v: number, k: number) => number) =>
        [0, 1, 2].map((k) => parts.reduce((sum, [v, share]) => sum + of(v, k) * share, 0)) as Vec3;
      const dab: WeightDab = {
        at: mix((v, k) => P[v * 3 + k] * stroke.scale[k]),
        ...(state.through.peek() ? {} : { normal: mix((v, k) => stroke.normals[v * 3 + k]) }),
        radius: h.radius,
        strength: strength * h.pressure,
      };
      const last = fresh[fresh.length - 1] ?? stroke.dabs[stroke.dabs.length - 1];
      const far = last ? Math.hypot(...dab.at.map((x, k) => x - last.at[k])) : 0;
      if (last && (this.lifted || far > Math.max(dab.radius, last.radius) * 2.5)) {
        // off the figure and on again somewhere else: nothing is painted in between
        fresh.push({ ...last, strength: 0 }, { ...dab, strength: 0 });
      }
      fresh.push(dab);
      this.lifted = false;
    }
    flush();
    this.shape();
    if (stroke.dabs.length > MAX_WEIGHT_POINTS - 200) this.store();
  }

  /** The weights the stroke makes, from those before it. */
  private shape(): void {
    const { stroke } = this;
    if (!stroke) return;
    const paint = (groups: Float32Array[], name: string, cover: Float32Array) =>
      cover.some((k) => k > 0)
        ? strokeSkin(groups, stroke.names.indexOf(name), cover, {
            weight: stroke.weight,
            blend: stroke.blend,
            neighbours: stroke.neighbours,
            share: stroke.share,
            locked: stroke.locked,
          }).groups
        : groups;
    let groups = paint(stroke.start, stroke.bone, stroke.cover);
    if (stroke.mirrored) groups = paint(groups, stroke.other!, stroke.mirrored);
    this.live = groups;
    this.colours.changed();
  }

  protected end(cancel: boolean): void {
    if (!cancel) this.store();
    this.stroke = null;
    this.live = null;
    this.skin = skinOfActive(this.session);
    this.colours.changed();
  }

  /** The stroke as one operator call; a very long one goes on from there. */
  private store(): void {
    const { stroke, session } = this;
    if (!stroke?.dabs.length || !stroke.cover.some((k) => k > 0)) return;
    const named = stroke.skin.rig ? { bone: stroke.bone } : { group: stroke.bone };
    run('object.vertex_group_stroke', {
      object: stroke.skin.object.id,
      ...named,
      points: stroke.dabs.map((d) => ({
        rest: d.at,
        ...(d.normal ? { normal: d.normal } : {}),
        radius: d.radius,
        strength: d.strength,
      })),
      weight: stroke.weight,
      blend: stroke.blend,
      hardness: stroke.hardness,
      normalize: !!stroke.share,
      locked: [...stroke.locked].map((i) => stroke.names[i]),
      mirror: !!stroke.mirrored,
    });
    const skin = skinOfActive(session);
    if (!skin) return;
    this.skin = skin;
    const { dabs } = stroke;
    const last = dabs[dabs.length - 1];
    stroke.skin = skin;
    stroke.names = [...skin.names];
    stroke.start = [...skin.groups];
    stroke.share &&= stroke.names.flatMap((name, i) => (skin.bones.includes(name) ? [i] : []));
    stroke.dabs = [last];
    stroke.cover.fill(0);
    stroke.mirrored?.fill(0);
  }

  // ---------------------------------------------------------------- keys and menu

  key(k: string): boolean {
    const { state } = this;
    const tools = viewport.interaction;
    const use = (tool: WeightTool) => ((state.tool.value = tool), true);
    const turn = (x: WeightState['mirror']) => ((x.value = !x.peek()), true);
    switch (k) {
      case 'F':
        tools?.startTool(
          this.change(
            { label: 'Size', value: state.size.peek(), min: 2, max: 400, perPixel: 0.6, percent: false },
            (v) => (state.size.value = v),
          ),
        );
        return true;
      case 'Shift+F':
        tools?.startTool(
          this.change(
            {
              label: 'Strength',
              value: state.strength.peek(),
              min: 0.01,
              max: 1,
              perPixel: 0.004,
              percent: true,
            },
            (v) => (state.strength.value = v),
          ),
        );
        return true;
      case 'B':
        return use('MIX');
      case 'A':
        return use('ADD');
      case 'D':
        return use('SUBTRACT');
      case 'O':
        return use('SMOOTH');
      case 'S':
        if (this.under) this.pickBone(this.under);
        return true;
      case 'M':
        return turn(state.mirror);
      case 'T':
        return turn(state.through);
      case 'N':
        return turn(state.share);
      case 'Alt+R':
        state.bend.value = 0;
        return true;
      case '[':
      case ']':
        state.size.value = Math.min(400, Math.max(2, state.size.peek() * (k === ']' ? 1.15 : 1 / 1.15)));
        return true;
    }
    return false;
  }

  menu(): MenuItem[] {
    const { state } = this;
    const use = (label: string, tool: WeightTool, shortcut?: string): MenuItem => ({
      label,
      ...(shortcut ? { shortcut } : {}),
      checked: () => state.tool.peek() === tool,
      action: () => (state.tool.value = tool),
    });
    const turn = (label: string, x: WeightState['mirror'], shortcut: string): MenuItem => ({
      label,
      shortcut,
      checked: () => x.peek(),
      action: () => (x.value = !x.peek()),
    });
    const act = (label: string, id: string, params: object = {}): MenuItem => ({
      label,
      enabled: () => !!this.skin?.groups.length,
      action: () => run(id, { object: this.skin!.object.id, ...params }),
    });
    return [
      use('Paint', 'MIX', 'B'),
      use('Add', 'ADD', 'A'),
      use('Subtract', 'SUBTRACT', 'D'),
      use('Smooth', 'SMOOTH', 'O'),
      use('Take a Bone', 'BONE', 'S'),
      { sep: true },
      { label: 'Size', shortcut: 'F', action: () => this.key('F') },
      { label: 'Strength', shortcut: 'Shift+F', action: () => this.key('Shift+F') },
      turn('Mirror X', state.mirror, 'M'),
      turn('Through the Limb', state.through, 'T'),
      turn('Sum 1', state.share, 'N'),
      { label: 'Straighten the Bone', shortcut: 'Alt+R', action: () => this.key('Alt+R') },
      { sep: true },
      act('Smooth All', 'object.vertex_group_smooth'),
      act('Copy Left to Right', 'object.vertex_group_mirror', { from: 'LEFT' }),
      act('Copy Right to Left', 'object.vertex_group_mirror', { from: 'RIGHT' }),
      act('Four Bones per Vertex', 'object.vertex_group_limit'),
      act('Make the Sums 1', 'object.vertex_group_normalize_all', { group_select_mode: 'BONE_DEFORM' }),
    ];
  }
}
