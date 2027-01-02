import type { SceneDoc } from '../doc/scene-doc';
import { fcurveKey } from '../doc/scene-doc';
import { defaultPoseBone } from '../doc/defaults';
import type {
  ActionChannel,
  BoneData,
  ConstraintData,
  DriverData,
  FCurve,
  ObjectData,
  PoseBone,
  PoseFix,
} from '../doc/types';
import { parseDataPath, type PathSegment } from '../anim/path';
import { uniqueName } from '../util/names';

/*
 * Document-level editing of armatures: bones live in the armature datablock, pose channels on
 * every object using it, and bone names are referenced from F-curves and drivers
 * (`pose.bones["Name"]…`), bone parenting, constraint (pole) sub-targets and the vertex groups
 * of deformed meshes. These helpers keep all of them consistent.
 */

/** Objects whose data is the armature datablock `armatureId`. */
export function armatureUsers(doc: SceneDoc, armatureId: string): ObjectData[] {
  return doc.listObjects().filter((o) => o.type === 'ARMATURE' && o.data === armatureId);
}

/** Formats data path segments back into a path string. */
export function formatDataPath(segs: readonly PathSegment[]): string {
  let out = '';
  for (const s of segs) {
    if (s.kind === 'prop') out += out ? `.${s.name}` : s.name;
    else if (s.kind === 'key') out += `[${JSON.stringify(s.key)}]`;
    else out += `[${s.index}]`;
  }
  return out;
}

/** Bone name addressed by a `pose.bones["Name"]…` path (null for other paths). */
export function poseBoneOfPath(path: string): string | null {
  let segs: PathSegment[];
  try {
    segs = parseDataPath(path);
  } catch {
    return null;
  }
  const [a, b, c] = segs;
  return a?.kind === 'prop' &&
    a.name === 'pose' &&
    b?.kind === 'prop' &&
    b.name === 'bones' &&
    c?.kind === 'key'
    ? c.key
    : null;
}

export function renamePoseBonePath(path: string, names: ReadonlyMap<string, string>): string | null {
  const to = names.get(poseBoneOfPath(path) ?? '');
  if (to === undefined) return null;
  const segs = parseDataPath(path).slice();
  segs[2] = { kind: 'key', key: to };
  return formatDataPath(segs);
}

/** Data path of a pose bone channel, e.g. `pose.bones["Arm"].rotation_euler`. */
export function poseBonePath(bone: string, channel: string): string {
  return `pose.bones[${JSON.stringify(bone)}].${channel}`;
}

/**
 * Makes the pose channels of every user of an armature match its bones: missing channels are
 * created with the rest transform, channels of bones that no longer exist are dropped.
 */
export function syncPoseChannels(doc: SceneDoc, armatureId: string): void {
  const arm = doc.getArmature(armatureId);
  if (!arm) return;
  const names = arm.bones.map((b) => b.name);
  for (const o of armatureUsers(doc, armatureId)) {
    const cur = o.pose?.bones ?? {};
    let changed = Object.keys(cur).length !== names.length;
    // own entries only (bone names are user data: never pick up Object.prototype members)
    const next = names.map((n): [string, PoseBone] => {
      if (Object.hasOwn(cur, n) && cur[n]) return [n, cur[n]];
      changed = true;
      return [n, defaultPoseBone()];
    });
    if (changed) doc.updateObject(o.id, { pose: { ...o.pose, bones: Object.fromEntries(next) } });
  }
}

/**
 * Names that cannot key a plain JavaScript object safely (`__proto__`, `constructor`, …). Pose
 * channels are stored in an object keyed by bone name, so bones never get these names.
 */
const RESERVED_NAMES: readonly string[] = Object.getOwnPropertyNames(Object.prototype);

/** Unique bone name within an armature (Blender style "Bone", "Bone.001", …). */
export function uniqueBoneName(bones: readonly BoneData[], base: string, except?: string): string {
  return uniqueName(
    base,
    new Set([...RESERVED_NAMES, ...bones.map((b) => b.name).filter((n) => n !== except)]),
  );
}

function renameInConstraints(
  list: ConstraintData[] | undefined,
  users: Set<string>,
  names: ReadonlyMap<string, string>,
): ConstraintData[] | null {
  if (!list?.length) return null;
  let changed = false;
  const next = list.map((c) => {
    let out = c;
    if (c.target && users.has(c.target) && c.subtarget && names.has(c.subtarget)) {
      out = { ...out, subtarget: names.get(c.subtarget)! };
      changed = true;
    }
    const pole = c.params?.pole_target;
    const sub = c.params?.pole_subtarget;
    if (typeof pole === 'string' && users.has(pole) && typeof sub === 'string' && names.has(sub)) {
      out = { ...out, params: { ...out.params, pole_subtarget: names.get(sub) } };
      changed = true;
    }
    return out;
  });
  return changed ? next : null;
}

/** Custom properties of an armature object that list chains of its bones: JSON `[{ bones: string[] }]`. */
const CHAIN_PROPS = ['follow'];

function renameInChains(
  props: ObjectData['custom_props'],
  names: ReadonlyMap<string, string>,
): ObjectData['custom_props'] | null {
  let out = props;
  for (const key of CHAIN_PROPS) {
    const text = props?.[key];
    if (typeof text !== 'string' || !text) continue;
    try {
      const list = JSON.parse(text) as { bones?: unknown[] }[];
      const next = list.map((c) => ({
        ...c,
        bones: c.bones?.map((b) => (typeof b === 'string' ? (names.get(b) ?? b) : b)),
      }));
      const json = JSON.stringify(next);
      if (json !== JSON.stringify(list)) out = { ...out, [key]: json };
    } catch {
      // (something else than a list of chains: left as it is)
    }
  }
  return out === props ? null : out;
}

/** A correction (PoseFix) whose bones are called otherwise by now, or are gone (null). */
function fixOfBones(f: PoseFix, now: (bone: string) => string | null): PoseFix {
  const named = <T>(rec: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(rec).flatMap(([b, v]) => {
        const name = now(b);
        return name === null ? [] : [[name, v] as const];
      }),
    );
  return {
    ...f,
    keys: f.keys.map((k) => ({ ...k, bones: named(k.bones), ...(k.over ? { over: named(k.over) } : {}) })),
  };
}

/** True when `mesh` object is deformed by (or skinned to) one of the armature objects in `users`. */
export function isDeformedBy(o: ObjectData, users: Set<string>): boolean {
  if (o.type !== 'MESH') return false;
  return o.modifiers.some(
    (m) => m.type === 'ARMATURE' && typeof m.params?.object === 'string' && users.has(m.params.object),
  );
}

/**
 * Renames a bone of an armature datablock and every reference to it (see {@link renameBones}). Returns
 * the final (unique) name.
 */
export function renameBone(doc: SceneDoc, armatureId: string, from: string, to: string): string {
  const arm = doc.getArmature(armatureId);
  if (!arm) throw new Error(`armature ${armatureId} not found`);
  if (!arm.bones.some((b) => b.name === from)) throw new Error(`bone "${from}" not found`);
  const name = uniqueBoneName(arm.bones, to.trim() || from, from);
  if (name !== from) renameBones(doc, armatureId, new Map([[from, name]]));
  return name;
}

/**
 * Renames bones of an armature datablock, all at once (two may swap their names), and every reference to
 * them: pose channels, child bones, F-curves, drivers, the clips of strips, bone parenting, constraint
 * sub-targets, chains that swing, vertex groups of deformed meshes. The new names must be unique.
 */
export function renameBones(doc: SceneDoc, armatureId: string, names: ReadonlyMap<string, string>): void {
  const arm = doc.getArmature(armatureId);
  if (!arm) throw new Error(`armature ${armatureId} not found`);
  const now = (n: string) => names.get(n) ?? n;
  if (new Set(arm.bones.map((b) => now(b.name))).size !== arm.bones.length)
    throw new Error('two bones would have the same name');
  doc.transact(() => {
    doc.updateArmature(armatureId, {
      bones: arm.bones.map((b) => ({
        ...b,
        name: now(b.name),
        parent: b.parent === null ? null : now(b.parent),
      })),
    });
    const userList = armatureUsers(doc, armatureId);
    const users = new Set(userList.map((o) => o.id));
    // pose channels (keep their order)
    for (const o of userList) {
      const bones = Object.entries(o.pose?.bones ?? {}).map(([k, v]): [string, PoseBone] => [now(k), v]);
      const custom_props = renameInChains(o.custom_props, names);
      doc.updateObject(o.id, {
        pose: {
          ...o.pose,
          bones: Object.fromEntries(bones),
          ...(o.pose?.fixes ? { fixes: o.pose.fixes.map((f) => fixOfBones(f, now)) } : {}),
        },
        ...(custom_props ? { custom_props } : {}),
      });
    }
    // animation curves and drivers of the armature objects (all taken out first: two may swap)
    const curves: FCurve[] = [];
    for (const fc of doc.listFCurves()) {
      if (fc.target_type !== 'object' || !users.has(fc.target_id)) continue;
      const path = renamePoseBonePath(fc.path, names);
      if (!path) continue;
      doc.removeFCurve(fcurveKey(fc));
      curves.push({ ...fc, path } as FCurve);
    }
    for (const fc of curves) doc.setFCurve(fc);
    const drivers: DriverData[] = [];
    for (const d of doc.listDrivers()) {
      let next: DriverData = d;
      if (d.target_type === 'object' && users.has(d.target_id)) {
        const path = renamePoseBonePath(d.path, names);
        if (path) next = { ...next, path };
      }
      const vars = d.variables.map((v) => {
        if (v.target_type !== 'object' || !users.has(v.target_id)) return v;
        const path = renamePoseBonePath(v.path, names);
        return path ? { ...v, path } : v;
      });
      if (vars.some((v, i) => v !== d.variables[i])) next = { ...next, variables: vars };
      if (next === d) continue;
      if (next.path !== d.path) doc.removeDriver(fcurveKey(d));
      drivers.push(next);
    }
    for (const d of drivers) doc.setDriver(d);
    // the clips its strips play
    editClips(doc, users, (c) => {
      const path = c.target === 'OBJECT' ? renamePoseBonePath(c.path, names) : null;
      return path ? { ...c, path } : c;
    });
    // objects referring to the bones
    const renamedGroups = new Set<string>();
    for (const o of doc.listObjects()) {
      const patch: Partial<ObjectData> = {};
      if (o.parent && users.has(o.parent) && o.parent_type === 'BONE' && names.has(o.parent_bone ?? ''))
        patch.parent_bone = names.get(o.parent_bone!)!;
      const cs = renameInConstraints(o.constraints, users, names);
      if (cs) patch.constraints = cs;
      if (o.modifiers.some((m) => m.bind && users.has(String(m.params.object))))
        patch.modifiers = o.modifiers.map((m) =>
          m.bind && users.has(String(m.params.object))
            ? { ...m, bind: Object.fromEntries(Object.entries(m.bind).map(([b, x]) => [now(b), x])) }
            : m,
        );
      if (o.type === 'ARMATURE' && o.pose?.bones) {
        let changed = false;
        const bones = Object.entries(o.pose.bones).map(([k, pb]): [string, PoseBone] => {
          const bc = renameInConstraints(pb.constraints, users, names);
          if (bc) changed = true;
          return [k, bc ? { ...pb, constraints: bc } : pb];
        });
        if (changed)
          patch.pose = { ...(patch.pose ?? doc.getObject(o.id)!.pose), bones: Object.fromEntries(bones) };
        const pose = patch.pose ?? doc.getObject(o.id)!.pose;
        if (pose.pins?.some((p) => p.bone && p.object && users.has(p.object) && names.has(p.bone)))
          patch.pose = {
            ...pose,
            pins: pose.pins.map((p) =>
              p.bone && p.object && users.has(p.object) ? { ...p, bone: now(p.bone) } : p,
            ),
          };
      }
      if (Object.keys(patch).length) doc.updateObject(o.id, patch);
      // vertex groups of meshes deformed by this armature follow the bone names
      if (
        o.data &&
        !renamedGroups.has(o.data) &&
        (isDeformedBy(o, users) || (o.parent && users.has(o.parent)))
      ) {
        const groups = doc.getVertexGroups(o.data);
        // (a group whose new name another one has keeps its own)
        const stays = new Set(groups.map((g) => g.name).filter((n) => !names.has(n)));
        const next = groups.map((g) => {
          const name = now(g.name);
          return name === g.name || stays.has(name) ? g : { ...g, name };
        });
        if (next.some((g, i) => g !== groups[i])) {
          doc.setVertexGroups(o.data, next);
          renamedGroups.add(o.data);
        }
      }
    }
  });
}

/**
 * Removes bones from an armature. Children of removed bones are re-parented to the removed
 * bone's parent (disconnected, their heads stay in place); pose channels and the F-curves of
 * the removed bones are deleted. Returns the names that were removed.
 */
export function removeBones(doc: SceneDoc, armatureId: string, names: readonly string[]): string[] {
  const arm = doc.getArmature(armatureId);
  if (!arm) throw new Error(`armature ${armatureId} not found`);
  const remove = new Set(names.filter((n) => arm.bones.some((b) => b.name === n)));
  if (!remove.size) return [];
  const byName = new Map(arm.bones.map((b) => [b.name, b]));
  const survivingParent = (p: string | null): string | null => {
    const seen = new Set<string>();
    while (p && remove.has(p) && !seen.has(p)) {
      seen.add(p);
      p = byName.get(p)?.parent ?? null;
    }
    return p && remove.has(p) ? null : p;
  };
  doc.transact(() => {
    doc.updateArmature(armatureId, {
      bones: arm.bones
        .filter((b) => !remove.has(b.name))
        .map((b) =>
          b.parent && remove.has(b.parent)
            ? { ...b, parent: survivingParent(b.parent), use_connect: false }
            : b,
        ),
    });
    syncPoseChannels(doc, armatureId);
    const userList = armatureUsers(doc, armatureId);
    const users = new Set(userList.map((o) => o.id));
    for (const o of userList) {
      if (!o.pose?.fixes) continue;
      const fixes = o.pose.fixes
        .map((f) => fixOfBones(f, (b) => (remove.has(b) ? null : b)))
        .filter((f) => f.keys.some((k) => Object.keys(k.bones).length > 0 || k.surfaces?.length));
      const { fixes: _old, ...pose } = o.pose;
      doc.updateObject(o.id, { pose: fixes.length ? { ...pose, fixes } : pose });
    }
    for (const fc of doc.listFCurves()) {
      if (fc.target_type !== 'object' || !users.has(fc.target_id)) continue;
      const b = poseBoneOfPath(fc.path);
      if (b && remove.has(b)) doc.removeFCurve(fcurveKey(fc));
    }
    editClips(doc, users, (c) => {
      const b = c.target === 'OBJECT' ? poseBoneOfPath(c.path) : null;
      return b && remove.has(b) ? null : c;
    });
  });
  return [...remove];
}

/**
 * Changes the channels of the clips that strips of the objects `users` play (null: drops one). A clip
 * that others play too stays as it is; the strips of `users` then play a changed copy.
 */
function editClips(
  doc: SceneDoc,
  users: ReadonlySet<string>,
  edit: (c: ActionChannel) => ActionChannel | null,
): void {
  const played = new Set<string>();
  const elsewhere = new Set<string>();
  for (const o of doc.listObjects())
    for (const t of Array.isArray(o.nla_tracks) ? o.nla_tracks : [])
      for (const s of t.strips) (users.has(o.id) ? played : elsewhere).add(s.action);
  const copies = new Map<string, string>();
  for (const id of played) {
    const a = doc.getAction(id);
    if (!a) continue;
    const channels = a.channels.map(edit).filter((c) => c !== null);
    if (channels.length === a.channels.length && channels.every((c, i) => c === a.channels[i])) continue;
    if (!elsewhere.has(id)) doc.updateAction(id, { channels });
    else {
      const { id: _id, ...init } = a;
      copies.set(id, doc.addAction({ ...init, channels }));
    }
  }
  if (!copies.size) return;
  for (const id of users) {
    const o = doc.getObject(id);
    if (!Array.isArray(o?.nla_tracks)) continue;
    doc.updateObject(id, {
      nla_tracks: o.nla_tracks.map((t) => ({
        ...t,
        strips: t.strips.map((s) => ({ ...s, action: copies.get(s.action) ?? s.action })),
      })),
    });
  }
}
