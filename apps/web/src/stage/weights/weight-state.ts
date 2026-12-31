import { signal, type Signal } from '@preact/signals';
import {
  armatureOf,
  decodeFloat32,
  type MeshData,
  type ObjectData,
  type SceneDoc,
  type WeightBlend,
} from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';

/** What the brush does: the blends of a stroke, or taking the bone that is clicked. */
export type WeightTool = WeightBlend | 'BONE';

/** What this person has chosen in Weight Paint, kept while the project is open. */
export interface WeightState {
  tool: Signal<WeightTool>;
  /** The bone (or another group) whose weights are shown and painted. */
  bone: Signal<string | null>;
  weight: Signal<number>;
  /** Radius in pixels of the page. */
  size: Signal<number>;
  strength: Signal<number>;
  hardness: Signal<number>;
  mirror: Signal<boolean>;
  through: Signal<boolean>;
  share: Signal<boolean>;
  locked: Signal<ReadonlySet<string>>;
  /** How far the bone is turned for a look, in degrees, and about which of its axes. */
  bend: Signal<number>;
  axis: Signal<0 | 1 | 2>;
}

const states = new WeakMap<object, WeightState>();

export function weightStateOf(s: Pick<ProjectSession, 'view'>): WeightState {
  let state = states.get(s.view);
  if (!state)
    states.set(
      s.view,
      (state = {
        tool: signal('MIX'),
        bone: signal(null),
        weight: signal(1),
        size: signal(40),
        strength: signal(0.5),
        hardness: signal(0),
        mirror: signal(false),
        through: signal(false),
        share: signal(true),
        locked: signal(new Set<string>()),
        bend: signal(0),
        axis: signal(0),
      }),
    );
  return state;
}

export interface Skin {
  object: ObjectData;
  id: string;
  mesh: MeshData;
  rig: ObjectData | null;
  /** The bones that move it, in the order of the skeleton; the groups when there is no skeleton. */
  bones: string[];
  names: string[];
  groups: Float32Array[];
  /** Numbers of the groups that belong to bones. */
  share: number[];
}

/** What was read of the groups, by what they are stored in. */
const read = new WeakMap<object, { names: string[]; groups: Float32Array[] }>();

function groupsOf(doc: SceneDoc, id: string, n: number) {
  const token = doc.vertexGroupsToken(id);
  const had = token && read.get(token);
  if (had && had.groups[0]?.length === n) return had;
  const list = doc.getVertexGroups(id);
  const now = {
    names: list.map((g) => g.name),
    groups: list.map((g) => {
      const w = decodeFloat32(g.weights);
      return w.length === n ? w : new Float32Array(n);
    }),
  };
  if (token) read.set(token, now);
  return now;
}

/** The skin of the active object, or null. The arrays of weights are the same as long as they are stored so. */
export function skinOfActive(s: { doc: SceneDoc; state: { activeId: string | null } }): Skin | null {
  const o = s.state.activeId ? s.doc.getObject(s.state.activeId) : null;
  const mesh = o?.type === 'MESH' && o.data ? s.doc.getMesh(o.data) : null;
  if (!o || !mesh?.faces.length) return null;
  const { names, groups } = groupsOf(s.doc, o.data!, mesh.positions.length / 3);
  const rig = armatureOf(s.doc, o);
  const armature = rig?.data ? s.doc.getArmature(rig.data) : null;
  const deform = armature?.bones.filter((b) => b.use_deform).map((b) => b.name) ?? [];
  const bones = deform.length ? deform : names;
  return {
    object: o,
    id: o.data!,
    mesh,
    rig,
    bones,
    names,
    groups,
    share: names.flatMap((name, i) => (bones.includes(name) ? [i] : [])),
  };
}

/** The bone being painted: the chosen one as long as the skin has it, else the first with weights. */
export function boneOf(state: WeightState, skin: Skin): string | null {
  const b = state.bone.value;
  if (b && (skin.bones.includes(b) || skin.names.includes(b))) return b;
  return skin.bones.find((x) => skin.names.includes(x)) ?? skin.bones[0] ?? null;
}

/** The largest weights of a place, the largest first. `parts`: vertices and their shares. */
export function weightsAt(
  skin: Pick<Skin, 'names' | 'groups' | 'share'>,
  parts: readonly (readonly [number, number])[],
  most = 4,
): { name: string; weight: number }[] {
  return skin.share
    .map((i) => ({
      name: skin.names[i],
      weight: parts.reduce((sum, [v, k]) => sum + skin.groups[i][v] * k, 0),
    }))
    .filter((w) => w.weight > 0.0005)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, most);
}
