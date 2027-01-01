import type { Vec3 } from '../../math/types';
import type {
  Keyframe,
  MaterialData,
  MaterialMapChannel,
  ModifierData,
  ObjectType,
  PoseBone,
  ShapeKeyData,
  VertexGroupData,
} from '../../doc/types';
import type { ActionChannel } from '../../doc/film-types';
import type { SceneDoc } from '../../doc/scene-doc';
import { newId } from '../../util/id';
import { identity4, invert4, multiply4 } from '../../math/mat4';
import { createFCurve } from '../../anim/fcurve';
import { encodeFloat32 } from '../../mesh/shape-keys';
import { placeStrip } from '../../clips/place';
import { freeName } from '../../clips/lookup';
import { MAX_GROUP_BYTES, skeletonName } from '../gltf-skins';
import { readImageInfo, sniffImageMime } from '../image-info';
import { isTga, pngFromTga } from '../tga';
import type { ImportOptions, ImportResult } from '../types';
import { FbxError, parseFbx } from './container';
import { moves, takesOf, trackReader, type FbxTake } from './curves';
import { cameraOf, lightOf, type FbxCamera, type FbxLight } from './devices';
import { meshOf, type FbxMesh } from './geometry';
import { materialOf, pictureBytes, type FbxMaterial } from './material';
import { channelOf, channelsOf, framesOfTake, motionOf, Player, type TakeFrames } from './motion';
import { numberProp, sceneOf, type FbxObject, type FbxScene } from './scene';
import { shapesOf, targetPositions, targetValues, type ShapeChannel } from './shapes';
import { stageOf, type Item, type Rig, type Skin } from './stage';
import type { NodeFrame } from './transform';

/*
 * FBX import: objects with their hierarchy, meshes, materials with pictures, cameras and lights; skeletons as
 * armatures with vertex groups on the meshes they hold, blend shapes as shape keys, every take as clips. Everything
 * is read before the document is touched.
 */

/** Vertices of all shape keys together before a file is refused. */
const MAX_KEY_BYTES = 400 * 1024 * 1024;
const NAME_OF: Readonly<Record<string, string>> = {
  MESH: 'Mesh',
  CAMERA: 'Camera',
  LIGHT: 'Light',
  EMPTY: 'Empty',
  ARMATURE: 'Armature',
};

interface ReadMesh extends FbxMesh {
  channels: ShapeChannel[];
  keys: ShapeKeyData[];
  groups: VertexGroupData[];
}

/** What a take changes of one item, by where it is stored. */
interface TakeOfItem {
  item: Item;
  channels: ActionChannel[];
}

interface ReadTake {
  name: string;
  frames: TakeFrames;
  own: TakeOfItem[];
}

export function importFBX(doc: SceneDoc, data: Uint8Array, opts: ImportOptions = {}): ImportResult {
  const warnings: string[] = [];
  const said = new Set<string>();
  const warn = (m: string) => {
    if (!said.has(m) && warnings.length < 60) warnings.push(m);
    said.add(m);
  };
  const s = sceneOf(parseFbx(data));
  const stage = stageOf(s, opts.name || 'Armature', warn);
  for (const r of stage.rigs) r.name = skeletonName(r.name, opts.name, stage.rigs.length === 1);
  if (!stage.items.length) throw new FbxError('The file has no objects');
  const scene = doc.getScene();
  const fps = scene.fps > 0 ? scene.fps : 24;
  const still = new Map(stage.items.map((it) => [it, it.own]));
  if ([...s.objects.values()].some((o) => o.sub === 'VertexCacheDeformer'))
    warn('Meshes that move by a cache of their points in a file of its own stand still');

  // (only these programs mean what they say of subdivision, others write it into every mesh)
  const smoothed = /maya|blender/i.test(s.creator);

  // ---------------------------------------------------------------- shapes

  const materialsOf = (n: NodeFrame): FbxObject[] =>
    s.under(n.object.id).flatMap((l) => (l.object.kind === 'Material' ? [l.object] : []));
  const meshes = new Map<string, ReadMesh>();
  const meshOfItem = new Map<Item, string>();
  let keyBytes = 0;
  for (const it of stage.items) {
    if (it.kind !== 'mesh') continue;
    const geometry = it.attribute!;
    const place = multiply4(
      it.skin ? it.skin.rig!.place.get(it.skin)! : invert4(it.back),
      it.frame!.geometric ?? identity4(),
    );
    const key = `${geometry.id}:${place.map((v) => v.toPrecision(7)).join()}`;
    meshOfItem.set(it, key);
    if (meshes.has(key)) continue;
    const read = meshOf(geometry.node, place, (m) => warn(`${it.frame!.object.name}: ${m}`));
    const channels = shapesOf(s, geometry);
    const keys: ShapeKeyData[] = [];
    const taken = new Set<string>();
    keyBytes += channels.reduce((n, c) => n + c.targets.length, 0) * read.mesh.positions.length * 4;
    if (keyBytes > MAX_KEY_BYTES)
      throw new FbxError(
        'The blend shapes of the file take too much room; save fewer of them, or a mesh with fewer vertices',
      );
    for (const c of channels) {
      const values = targetValues(c, c.percent);
      c.targets.forEach((t, i) => {
        t.name = freeName(taken, t.name);
        taken.add(t.name);
        keys.push({
          name: t.name,
          value: values[i],
          slider_min: Math.min(0, values[i]),
          slider_max: Math.max(1, values[i]),
          mute: false,
          relative_key: '',
          data: encodeFloat32(targetPositions(t, read.mesh.positions, place)),
        });
      });
      if (c.targets.length > 1)
        warn(
          `'${c.targets[c.targets.length - 1].name}' has shapes in between: each became a shape key of its own`,
        );
    }
    const groups = it.skin ? groupsOf(it.skin, read.mesh.positions.length / 3) : [];
    meshes.set(key, { ...read, channels, keys, groups });
  }

  // ---------------------------------------------------------------- materials, cameras, lights

  const materials = new Map<FbxObject, FbxMaterial>();
  const pictures = new Map<
    FbxObject,
    { name: string; mime: string; width: number; height: number; data: Uint8Array } | null
  >();
  const pictureOf = (t: FbxObject) => {
    if (!pictures.has(t)) {
      const { name, bytes: found } = pictureBytes(s, t, opts.files);
      const bytes = found && isTga(found) ? (pngFromTga(found) ?? found) : found;
      const info = bytes && readImageInfo(bytes);
      const mime = bytes && (info?.mime ?? sniffImageMime(bytes));
      if (!bytes) warn(`Picture '${name}' was not provided`);
      else if (!mime)
        warn(`Picture '${name}' is of a kind that cannot be shown (PNG, JPEG, WebP and TGA can)`);
      pictures.set(
        t,
        bytes && mime
          ? { name, mime, width: info?.width ?? 0, height: info?.height ?? 0, data: bytes }
          : null,
      );
    }
    return pictures.get(t)!;
  };
  for (const it of stage.items)
    if (it.kind === 'mesh')
      for (const o of materialsOf(it.frame!)) {
        if (materials.has(o)) continue;
        const m = materialOf(s, o, warn);
        materials.set(o, m);
        for (const ref of Object.values(m.textures)) pictureOf(ref!.texture);
      }
  const cameras = new Map<Item, FbxCamera>();
  const lights = new Map<Item, FbxLight>();
  for (const it of stage.items) {
    if (it.kind === 'camera') cameras.set(it, cameraOf(s, it.attribute, it.frame!.object.name || 'Camera'));
    if (it.kind === 'light') lights.set(it, lightOf(s, it.attribute, it.frame!.object.name || 'Light'));
  }
  const hidden = hiddenOf(stage.frames, s);

  // ---------------------------------------------------------------- takes

  const takes: ReadTake[] = [];
  for (const take of takesOf(s)) {
    const read = readTake(take);
    if (read.own.length) takes.push(read);
  }

  function readTake(take: FbxTake): ReadTake {
    const player = new Player(s, stage, take);
    const { moved, frames } = motionOf(player, stage, framesOfTake(take, fps), warn);
    const own = new Map<Item, ActionChannel[]>();
    const add = (it: Item, list: ActionChannel[]) => {
      if (list.length) own.set(it, [...(own.get(it) ?? []), ...list]);
    };
    // an armature's clip holds its own movement and that of all its bones
    for (const m of moved)
      add(
        m.item.bone ? m.item.bone.rig.item : m.item,
        channelsOf(m, !m.item.bone && m.item.kind !== 'armature'),
      );
    const sample = (id: string, prop: string, start: number) => {
      const at = trackReader(take, id, prop, [start, start, start], 'plain');
      return Float64Array.from({ length: frames.count + 1 }, (_x, f) => at(frames.time(f))[0]);
    };
    const seen = hidden.take(take, frames);
    for (const it of stage.items) {
      const id = it.frame?.object.id;
      if (!id || it.bone) continue;
      const v = seen.get(it.frame!);
      if (v)
        add(
          it,
          ['hide_viewport', 'hide_render'].map((path) => ({
            ...channelOf('OBJECT', path, 0, v, 1e-3, true),
          })),
        );
      const read = it.kind === 'mesh' ? meshes.get(meshOfItem.get(it)!)! : null;
      if (read)
        for (const c of read.channels) {
          if (!moves(take, c.object.id, 'DeformPercent')) continue;
          const percent = sample(c.object.id, 'DeformPercent', c.percent);
          const each = Array.from(percent, (p) => targetValues(c, p));
          // a key may go past the whole shape, or the other way
          c.targets.forEach((t, i) => {
            const key = read.keys.find((x) => x.name === t.name)!;
            for (const x of each) {
              key.slider_min = Math.min(key.slider_min, x[i]);
              key.slider_max = Math.max(key.slider_max, x[i]);
            }
          });
          add(
            it,
            c.targets.map((t, i) =>
              channelOf(
                'DATA',
                `shape_keys[${JSON.stringify(t.name)}].value`,
                0,
                Float64Array.from(each, (x) => x[i]),
                2e-3,
                false,
                true,
              ),
            ),
          );
        }
      const camera = cameras.get(it);
      if (camera && it.attribute && moves(take, it.attribute.id, camera.lens.prop)) {
        const v0 = numberProp(it.attribute, camera.lens.prop, 40);
        add(it, [
          channelOf(
            'DATA',
            'lens',
            0,
            sample(it.attribute.id, camera.lens.prop, v0).map(camera.lens.of),
            0.05,
            false,
            true,
          ),
        ]);
      }
      const light = lights.get(it);
      if (light && it.attribute && moves(take, it.attribute.id, 'Intensity')) {
        const v = sample(it.attribute.id, 'Intensity', 100).map((x) => Math.max(0, x * light.watts));
        add(it, [channelOf('DATA', 'energy', 0, v, 1e-3 * Math.max(1e-6, ...v), false, true)]);
      }
    }
    return {
      name: take.name.trim() || 'Take',
      frames,
      own: [...own].map(([item, channels]) => ({ item, channels })),
    };
  }
  for (const [it, own] of still) it.own = own;

  // ---------------------------------------------------------------- into the document

  return doc.transact(() => {
    const offset: Vec3 = opts.location ?? [0, 0, 0];
    const imageIds = new Map<FbxObject, string | null>();
    const materialIds = new Map<FbxObject, string>();
    const materialId = (o: FbxObject): string => {
      let id = materialIds.get(o);
      if (!id) {
        const m = materials.get(o)!;
        const textures: MaterialData['textures'] = {};
        for (const [channel, ref] of Object.entries(m.textures)) {
          if (!imageIds.has(ref!.texture)) {
            const p = pictureOf(ref!.texture);
            imageIds.set(ref!.texture, p ? doc.addImage(p) : null);
          }
          const image = imageIds.get(ref!.texture);
          if (!image) continue;
          textures[channel as MaterialMapChannel] = {
            image,
            scale: ref!.scale,
            offset: ref!.offset,
            projection: 'UV',
            ...(ref!.rotation ? { rotation: ref!.rotation } : {}),
          };
        }
        materialIds.set(o, (id = doc.addMaterial({ ...m.props, textures })));
      }
      return id;
    };
    const objects: string[] = [];
    const ids = new Map<Item, string>();
    const meshIds = new Map<string, string>();
    for (const it of stage.items) {
      if (it.bone) continue;
      const type = it.kind.toUpperCase() as ObjectType;
      const rig = it.kind === 'armature' ? stage.rigs.find((r) => r.item === it)! : null;
      const name = rig?.name || it.frame?.object.name.trim() || opts.name || NAME_OF[type];
      const modifiers: ModifierData[] = [];
      let data: string | null = null;
      let slots: (string | null)[] = [];
      if (it.kind === 'mesh') {
        const key = meshOfItem.get(it)!;
        const read = meshes.get(key)!;
        slots = materialsOf(it.frame!).map(materialId);
        data = meshIds.get(key) ?? null;
        if (!data) {
          data = doc.addMesh(it.attribute!.name || name, read.mesh);
          meshIds.set(key, data);
          if (read.groups.length) doc.setVertexGroups(data, read.groups);
          if (read.keys.length) doc.setShapeKeys(data, read.keys);
        }
        if (it.skin)
          modifiers.push(
            modifier('Armature', 'ARMATURE', {
              object: ids.get(it.parent!)!,
              ...(it.skin.volume ? { use_deform_preserve_volume: true } : {}),
            }),
          );
        if (read.subdivision && smoothed)
          modifiers.push(
            modifier('Subdivision', 'SUBSURF', {
              levels: read.subdivision.preview,
              render_levels: Math.max(read.subdivision.preview, read.subdivision.render),
            }),
          );
      } else if (it.kind === 'camera') data = doc.addCamera(cameras.get(it)!.data);
      else if (it.kind === 'light') data = doc.addLight(lights.get(it)!.data);
      else if (rig) data = doc.addArmature({ name: rig.name, bones: rig.bones });
      const on = it.parent?.bone ? it.parent.bone : null;
      const parent = on ? ids.get(on.rig.item)! : it.parent ? ids.get(it.parent)! : null;
      const { location: l, rotation, scale } = it.own;
      const id = doc.addObject({
        type,
        name,
        parent,
        ...(on ? { parent_type: 'BONE' as const, parent_bone: on.name } : {}),
        data,
        material_slots: slots,
        location: parent ? l : [l[0] + offset[0], l[1] + offset[1], l[2] + offset[2]],
        rotation_euler: rotation,
        scale,
        ...(it.frame && hidden.still.has(it.frame) ? { hide_viewport: true, hide_render: true } : {}),
        ...(rig ? { pose: { bones: poseOf(rig) } } : {}),
        ...(modifiers.length ? { modifiers } : {}),
      });
      ids.set(it, id);
      objects.push(id);
      if (it.kind === 'camera' && !doc.getScene().camera) doc.updateScene({ camera: id });
    }

    const clips: string[] = [];
    const playing = new Set<Item>();
    const names = new Set(doc.listActions().map((a) => a.name));
    for (const [k, take] of takes.entries())
      for (const { item, channels } of take.own) {
        const o = doc.getObject(ids.get(item)!)!;
        if (!o.parent)
          for (const c of channels)
            if (c.path === 'location' && c.target === 'OBJECT') shift(c, offset[c.index]);
        const rig = stage.rigs.find((r) => r.item === item);
        if (!rig && k === 0) {
          for (const c of channels) {
            const where =
              c.target === 'OBJECT'
                ? ({ target_type: 'object', target_id: o.id } as const)
                : ({ target_type: item.kind as 'mesh' | 'camera' | 'light', target_id: o.data! } as const);
            const curve = createFCurve({ ...where, path: c.path, index: c.index });
            doc.setFCurve({
              ...curve,
              keyframes: c.keyframes.map((x): Keyframe => ({ ...x, frame: x.frame - 1 + scene.frame_start })),
            });
          }
          continue;
        }
        const name = freeName(
          names,
          take.own.length > 1 ? `${take.name} (${rig?.name ?? o.name})` : take.name,
        );
        names.add(name);
        const id = doc.addAction({
          name,
          channels,
          frame_start: 1,
          frame_end: Math.max(2, take.frames.count + 1),
          ...(rig
            ? {
                skeleton: rig.bones.map(({ name: bone, parent, head, tail, roll }) => ({
                  name: bone,
                  parent,
                  head,
                  tail,
                  roll,
                })),
              }
            : {}),
        });
        const action = doc.getAction(id)!;
        clips.push(action.name);
        if (rig && !playing.has(item)) {
          placeStrip(doc, o, action, { frame: scene.frame_start });
          playing.add(item);
        }
      }
    if (clips.length > playing.size)
      warn(
        `The file has several takes: each is a clip of the project, '${takes[0].name}' plays (nla.strip_add puts others on)`,
      );
    return {
      objects,
      warnings,
      armatures: stage.rigs.map((r) => doc.getObject(ids.get(r.item)!)!.name),
      clips,
    };
  });
}

const modifier = (name: string, type: ModifierData['type'], params: Record<string, unknown>): ModifierData =>
  ({
    id: newId(),
    name,
    type,
    show_viewport: true,
    show_render: true,
    show_in_editmode: true,
    show_expanded: true,
    params,
  }) as ModifierData;

function shift(c: ActionChannel, by: number): void {
  if (!by) return;
  c.keyframes = c.keyframes.map((k) => ({
    ...k,
    value: k.value + by,
    ...(k.handle_left ? { handle_left: [k.handle_left[0], k.handle_left[1] + by] } : {}),
    ...(k.handle_right ? { handle_right: [k.handle_right[0], k.handle_right[1] + by] } : {}),
  }));
}

/** The pose a file stands in. */
const poseOf = (rig: Rig): Record<string, PoseBone> =>
  Object.fromEntries(
    rig.boneItems.map(({ own, bone }) => [
      bone!.name,
      { location: own.location, rotation_euler: own.rotation, scale: own.scale },
    ]),
  );

/** The weights of a mesh as vertex groups, together one at every vertex. */
function groupsOf(skin: Skin, count: number): VertexGroupData[] {
  const sums = new Float64Array(count);
  const good = (i: number, w: number) => i >= 0 && i < count && w > 0 && Number.isFinite(w);
  for (const c of skin.clusters)
    c.indexes.forEach((i, k) => {
      if (good(i, c.weights[k])) sums[i] += c.weights[k];
    });
  const lists = new Map<NodeFrame, Float32Array>();
  for (const c of skin.clusters)
    c.indexes.forEach((i, k) => {
      if (!good(i, c.weights[k])) return;
      let list = lists.get(c.bone);
      if (!list) {
        if ((lists.size + 1) * count * 4 > MAX_GROUP_BYTES)
          throw new FbxError(
            `The weights of ${count} vertices on ${skin.clusters.length} bones take too much room; save a mesh with fewer vertices`,
          );
        lists.set(c.bone, (list = new Float32Array(count)));
      }
      list[i] += c.weights[k] / sums[i];
    });
  return [...lists].map(([bone, list]) => ({
    name: skin.rig!.names.get(bone)!,
    weights: encodeFloat32(list),
  }));
}

/** What the file hides: models switched off with all below them, and all but the first of a group of details. */
function hiddenOf(frames: readonly NodeFrame[], s: FbxScene) {
  const inherits = (n: NodeFrame) => numberProp(n.object, 'Visibility Inheritance', 1) !== 0;
  const lesser = new Set<NodeFrame>();
  for (const n of frames)
    if (s.under(n.object.id).some((l) => l.object.kind === 'NodeAttribute' && l.object.sub === 'LodGroup'))
      n.children.slice(1).forEach((c) => lesser.add(c));
  const still = new Set<NodeFrame>();
  for (const n of frames)
    if (
      lesser.has(n) ||
      numberProp(n.object, 'Visibility', 1) <= 0 ||
      (n.parent && still.has(n.parent) && (inherits(n) || lesser.has(n.parent)))
    )
      still.add(n);
  return {
    still,
    /** For what a take shows and hides: 1 where hidden, at every frame. */
    take(take: FbxTake, f: TakeFrames): Map<NodeFrame, Float64Array> {
      const out = new Map<NodeFrame, Float64Array>();
      for (const n of frames) {
        const above = n.parent && inherits(n) ? out.get(n.parent) : undefined;
        const own = moves(take, n.object.id, 'Visibility');
        if (lesser.has(n) || !(above || own)) continue;
        const start = numberProp(n.object, 'Visibility', 1);
        const at = own ? trackReader(take, n.object.id, 'Visibility', [start, start, start], 'plain') : null;
        out.set(
          n,
          Float64Array.from({ length: f.count + 1 }, (_x, k) =>
            (above && above[k]) || (at ? at(f.time(k))[0] : start) <= 0 ? 1 : 0,
          ),
        );
      }
      return out;
    },
  };
}
