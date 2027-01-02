import type { Mat4 } from '../math/types';
import { identity4 } from '../math/mat4';
import type { ModifierData, ShapeKeyData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { docChangeToken } from '../doc/change-token';
import { applyShapeKeys } from '../mesh/shape-keys';
import { surfaced, surfacesOf } from './surfaces';
import type { MeshData } from '../mesh/types';
import {
  evaluateModifierStack,
  isModifierEnabled,
  modifierDependencies,
  modifierHistory,
  type ModifierHistory,
} from '../modifiers';
import { animationInputsKey } from '../physics/rigid-body';
import { sceneAir } from '../fx/fields';
import { stableStringify } from '../util/json';
import { frameInput } from './frame-input';
import { FrameState } from './frame-state';

/*
 * The scene at other frames than the one shown, for modifiers whose result has a past: a cloth hangs where it
 * hangs because of where its wearer was before, a wake lies where the boat went. Transforms and poses are
 * evaluated frame by frame and kept while nothing they depend on has changed. Nothing simulated is part of
 * them: what a simulation reads is known before any simulation runs.
 */

/** Matrices kept of one object, at most: 5 minutes of film. */
const MOST_MATRICES = 8000;
const MOST_STATES = 6;

interface Kept {
  /** Token of the document it was last checked with. */
  token: string | null;
  key: string;
  matrices: Map<number, Mat4 | null>;
}

export class SceneHistory {
  private token: string | null = null;
  private states: { frame: number; state: FrameState }[] = [];
  private readonly objects = new Map<string, Kept>();
  private readonly keys = new Map<string, string>();
  /** What simulations keep, by object and modifier. */
  readonly simulations = {};

  constructor(private readonly doc: SceneDoc) {}

  clear(): void {
    this.token = null;
    this.states = [];
    this.objects.clear();
    this.keys.clear();
  }

  /** Forgets the evaluated states when the document has changed. */
  private sync(): void {
    const token = docChangeToken(this.doc);
    if (token !== null && token === this.token) return;
    this.token = token;
    this.states = [];
    this.keys.clear();
    if (token === null) this.objects.clear();
  }

  private state(frame: number): FrameState {
    const at = this.states.findIndex((s) => s.frame === frame);
    if (at >= 0) return this.states[at].state;
    const state = new FrameState(this.doc, frame);
    this.states.push({ frame, state });
    if (this.states.length > MOST_STATES) this.states.shift();
    return state;
  }

  /** What the transforms of `ids` depend on, at all frames; the same text means the same transforms. */
  private inputs(ids: readonly string[]): string {
    this.sync();
    const name = ids.join();
    let key = this.keys.get(name);
    if (key === undefined) this.keys.set(name, (key = animationInputsKey(this.doc, ids)));
    return key;
  }

  worldAt(id: string, frame: number): Mat4 | null {
    this.sync();
    let kept = this.objects.get(id);
    if (!kept || kept.token !== this.token) {
      const key = this.inputs([id]);
      if (kept?.key === key) kept.token = this.token;
      else this.objects.set(id, (kept = { token: this.token, key, matrices: new Map() }));
    }
    let m = kept.matrices.get(frame);
    if (m === undefined) {
      m = this.state(frame).world(id);
      if (kept.matrices.size >= MOST_MATRICES) kept.matrices.clear();
      kept.matrices.set(frame, m);
    }
    return m;
  }

  /** The geometry of `id` at a frame, up to modifier `until` of its stack; null when it has none stored. */
  private meshAt(
    id: string,
    frame: number,
    forRender: boolean,
    until: string | null,
    depth = 0,
  ): { mesh: MeshData; matrix: Mat4 } | null {
    const fs = this.state(frame);
    const o = fs.byId.get(id);
    if (o?.type !== 'MESH' || !o.data || depth > 3) return null;
    const base = this.doc.getMesh(o.data);
    if (!base) return null;
    const matrix = fs.world(id) ?? identity4();
    const flags = { forRender, editMode: false };
    const stack: ModifierData[] = [];
    for (const m of o.modifiers) {
      if (m.id === until) break;
      if (isModifierEnabled(m, flags) && !modifierHistory(m)) stack.push(m);
    }
    let mesh = base;
    const keys = fs.get<{ shape_keys: ShapeKeyData[] }>('mesh', o.data)?.shape_keys ?? [];
    if (keys.some((k) => !k.mute && k.value !== 0)) mesh = applyShapeKeys(mesh, keys).mesh;
    mesh = surfaced(mesh, base.positions, o, surfacesOf(fs, o, frame));
    if (stack.length)
      mesh = evaluateModifierStack(mesh, stack, {
        frame,
        objectMatrix: matrix,
        ...flags,
        getObjectMesh: (d) => this.meshAt(d, frame, forRender, null, depth + 1),
        getObjectMatrix: (d) => fs.world(d),
        getArmature: (d) => armatureOf(fs, d),
        getCurvePath: (d) => {
          const r = fs.curvePath(d);
          return r ? { path: r.path, matrix: r.matrix } : null;
        },
        getObjectType: (d) => fs.byId.get(d)?.type ?? null,
        vertexGroups: fs.vertexGroups(o.data),
      }).mesh;
    return { mesh, matrix };
  }

  /** What the geometry of `id` up to modifier `until` depends on. */
  private meshKey(id: string, forRender: boolean, until: string | null, depth = 0): string {
    const { doc } = this;
    const input = frameInput(doc);
    const o = input.rawById.get(id);
    if (!o || depth > 3) return 'none';
    const stack = [];
    for (const m of o.modifiers) {
      if (m.id === until) break;
      if (!modifierHistory(m)) stack.push(m);
    }
    const parts = [id, o.type, forRender ? 'R' : 'V', stableStringify(stack)];
    if (o.type === 'MESH' && o.data) {
      parts.push(
        String(doc.meshVersion(o.data)),
        String(doc.meshAttrVersion(o.data, 'shape_keys')),
        String(doc.meshAttrVersion(o.data, 'vertex_groups')),
      );
      const k = `mesh:${o.data}`;
      if (input.curves.has(k)) parts.push(stableStringify(input.curves.get(k)));
      if (input.drivers.has(k)) parts.push(stableStringify(input.drivers.get(k)));
    }
    // (its own fields can be keyed: a modifier's strength)
    const own = input.curves.get(`object:${id}`)?.filter((c) => c.path.startsWith('modifiers'));
    if (own?.length) parts.push(stableStringify(own));
    for (const d of new Set(stack.flatMap(modifierDependencies)))
      parts.push(this.inputs([d]), this.meshKey(d, forRender, null, depth + 1));
    return parts.join(':');
  }

  /** The past modifier `m` of object `id` reads; undefined when it reads none. */
  of(id: string, m: ModifierData, forRender: boolean): ModifierHistory | undefined {
    const wanted = modifierHistory(m);
    if (!wanted) return undefined;
    this.sync();
    const until = m.id;
    const name = `${id}|${until}|${forRender ? 'R' : 'V'}`;
    let key = this.keys.get(name);
    if (key === undefined) {
      const ids = [...(wanted.input ? [id] : []), ...wanted.objects];
      const parts = [this.inputs(ids)];
      if (wanted.input) parts.push(this.meshKey(id, forRender, until));
      for (const d of wanted.objects) parts.push(this.meshKey(d, false, null));
      const { frame_start, fps, gravity, use_gravity } = this.doc.getScene();
      parts.push(`${frame_start}/${fps}`);
      if (wanted.air) parts.push(sceneAir(this.doc)?.key ?? 'still', `${use_gravity}/${String(gravity)}`);
      this.keys.set(name, (key = parts.join('|')));
    }
    const scene = this.doc.getScene();
    return {
      key,
      owner: this.simulations,
      ownerId: id,
      modifierId: until,
      frameStart: scene.frame_start,
      worldAt: (d, frame) => this.worldAt(d ?? id, frame),
      inputAt: (frame) => this.meshAt(id, frame, forRender, until)?.mesh ?? null,
      armatureAt: (d, frame) => armatureOf(this.state(frame), d),
      // (as fine as the viewport shows it: what cloth lies on needs no more)
      meshAt: (d, frame) => this.meshAt(d, frame, false, null),
      rest: () => {
        const data = frameInput(this.doc).rawById.get(id)?.data;
        return data ? this.doc.getMesh(data) : null;
      },
      gravity: scene.use_gravity === false ? [0, 0, 0] : [...scene.gravity],
      airAt: (frame) => (wanted.air ? (sceneAir(this.doc)?.at(frame) ?? null) : null),
    };
  }
}

function armatureOf(fs: FrameState, id: string) {
  const pose = fs.pose(id);
  const matrix = fs.world(id);
  return pose && matrix ? { pose, matrix } : null;
}
