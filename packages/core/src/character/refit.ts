import { boneRestMatrix, invertRigid } from '../armature/bone-math';
import { onBone, SWINGS } from '../armature/limbs';
import { movedMeshes, packSurface, readSurface } from '../armature/surfaces';
import type { ActorMeta } from '../desk/characters/rig';
import { bonePath } from '../desk/characters/keys';
import type { SceneDoc } from '../doc/scene-doc';
import type { BoneData, FCurve, ObjectData, PoseFix } from '../doc/types';
import { identity4, invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformDirection3, transformPoint3 } from '../math/vec3';

/* What an actor's animation needs when it gets a body with other legs. */

/**
 * Scales the hips' keys and pose, and the shifts of corrections, when the legs got longer or shorter. Returns whether
 * keys were changed.
 */
export function refitHips(doc: SceneDoc, meta: Pick<ActorMeta, 'id'>, k: number): boolean {
  if (Math.abs(k - 1) < 1e-4) return false;
  const o = doc.getObject(meta.id)!;
  const { bones, fixes } = o.pose;
  const sized = (v: Readonly<Vec3>): Vec3 => v.map((x) => x * k) as Vec3;
  if (bones.hips || fixes)
    doc.updateObject(meta.id, {
      pose: {
        ...o.pose,
        ...(bones.hips
          ? { bones: { ...bones, hips: { ...bones.hips, location: sized(bones.hips.location) } } }
          : {}),
        ...(fixes ? { fixes: fixes.map((f) => sizedFix(f, sized)) } : {}),
      },
    });
  const path = bonePath('hips', 'location');
  const curves = doc.listFCurves(meta.id).filter((c) => c.path === path);
  for (const c of curves)
    doc.setFCurve({
      ...c,
      keyframes: c.keyframes.map((key) => ({
        ...key,
        value: key.value * k,
        ...(key.handle_left ? { handle_left: [key.handle_left[0], key.handle_left[1] * k] } : {}),
        ...(key.handle_right ? { handle_right: [key.handle_right[0], key.handle_right[1] * k] } : {}),
      })),
    } as FCurve);
  return curves.length > 0;
}

/** A correction whose shifts are as much larger as the body. */
const sizedFix = (f: PoseFix, sized: (v: Readonly<Vec3>) => Vec3): PoseFix => ({
  ...f,
  keys: f.keys.map((key) => ({
    ...key,
    bones: Object.fromEntries(
      Object.entries(key.bones).map(([n, b]) => [n, b.move ? { ...b, move: sized(b.move) } : b]),
    ),
  })),
});

/** Bones farther away than the nearest one by more than so many times do not say where a place of a surface goes. */
const BESIDE = 3;

/**
 * Lets the places corrections move on the surfaces of a figure go along when it gets another skeleton: each keeps its
 * place beside the bones it lies at. `was`: the bones it had.
 */
export function refitSurfaces(doc: SceneDoc, actor: string, was: readonly BoneData[]): void {
  const meshes = movedMeshes(doc, actor).filter((o) => o.surfaces);
  const fit = meshes.length ? surfacesFitted(doc, actor, was) : null;
  if (fit) for (const o of meshes) doc.updateObject(o.id, { surfaces: fit(o, o.surfaces!) });
}

/** What fits surfaces that were kept with a mesh of a figure when it had other bones; null: they are the same. */
export function surfacesFitted(
  doc: SceneDoc,
  actor: string,
  was: readonly BoneData[],
): ((o: ObjectData, surfaces: Readonly<Record<string, string>>) => Record<string, string>) | null {
  const now = new Map(doc.getArmature(doc.getObject(actor)?.data ?? '')?.bones.map((b) => [b.name, b]));
  const moved: { bone: BoneData; by: Mat4 }[] = [];
  let same = true;
  for (const bone of was) {
    const next = now.get(bone.name);
    if (!next || SWINGS.test(bone.name)) continue;
    const a = boneRestMatrix(bone.head, bone.tail, bone.roll);
    const b = boneRestMatrix(next.head, next.tail, next.roll);
    const size = a.length > 1e-6 ? b.length / a.length : 1;
    const sized = identity4();
    for (const i of [0, 5, 10]) sized[i] = size;
    moved.push({ bone, by: multiply4(multiply4(b.matrix, sized), invertRigid(a.matrix)) });
    same &&= [...bone.head, ...bone.tail].every(
      (v, i) => Math.abs(v - [...next.head, ...next.tail][i]) < 1e-6,
    );
  }
  if (same || !moved.length) return null;
  return (o, kept) => {
    const to = multiply4(invert4(doc.worldMatrix(actor)) ?? identity4(), doc.worldMatrix(o.id));
    const back = invert4(to) ?? identity4();
    const surfaces = Object.entries(kept).map(([id, text]) => {
      const { at, by, of } = readSurface(text);
      const s = { at: new Float32Array(at.length), by: new Float32Array(by.length), of };
      for (let v = 0; v < at.length; v += 3) {
        const p = transformPoint3(to, [at[v], at[v + 1], at[v + 2]]);
        const d = transformDirection3(to, [by[v], by[v + 1], by[v + 2]]);
        const far = moved.map(({ bone }) => onBone(p, bone.head, bone.tail).far);
        const near = Math.max(1e-3, Math.min(...far));
        const [place, shift]: [Vec3, Vec3] = [
          [0, 0, 0],
          [0, 0, 0],
        ];
        let all = 0;
        moved.forEach((m, i) => {
          if (far[i] > BESIDE * near) return;
          const w = (near / Math.max(far[i], near)) ** 4;
          const [there, along] = [transformPoint3(m.by, p), transformDirection3(m.by, d)];
          all += w;
          for (let k = 0; k < 3; k++) {
            place[k] += w * there[k];
            shift[k] += w * along[k];
          }
        });
        s.at.set(transformPoint3(back, place.map((x) => x / all) as Vec3), v);
        s.by.set(transformDirection3(back, shift.map((x) => x / all) as Vec3), v);
      }
      return [id, packSurface(s)];
    });
    return Object.fromEntries(surfaces);
  };
}

/** Whether the object itself is carried along (a walk). */
export const travels = (doc: SceneDoc, id: string): boolean =>
  doc.listFCurves(id).some((c) => {
    if (c.path !== 'location' || c.index > 1) return false;
    const v = c.keyframes.map((k) => k.value);
    return Math.max(...v) - Math.min(...v) > 0.05;
  });

/** What is said when the legs of somebody who walks got `k` times as long. */
export const feetSlide = (name: string, k: number): string =>
  `${name}'s legs are ${Math.round(Math.abs(k - 1) * 100)}% ${k > 1 ? 'longer' : 'shorter'} than when its walks were ` +
  'made, so its feet slide a little: make them again with desk.actor_move';
