import { SWINGS } from '../armature/limbs';
import { plainBone } from '../character/wardrobe';
import { outfitsIn } from '../character/worn';
import { DESK_PROPS } from '../desk/props';
import type { SceneDoc } from '../doc/scene-doc';
import {
  ROOT_COLLECTION_ID,
  type AnimTargetType,
  type CameraData,
  type LightData,
  type MaterialData,
  type ObjectData,
  type ShapeKeyData,
  type ShotApproval,
  type ShotData,
  type WorldSettings,
} from '../doc/types';
import { copiedObjects } from '../eval/copied';
import { frameInput } from '../eval/frame-input';
import { FrameState } from '../eval/frame-state';
import { shotLook, shotScene } from '../eval/shot-scene';
import { moverOf } from '../armature/surfaces';
import { completeLook } from '../look/settings';
import { SET_PROPS_KEYS } from '../sets/write';
import { ContentHash } from '../util/content-hash';
import { movedObject } from './ripple';

/*
 * What a shot shows, part by part: its camera, the look, the sky, every person, every set, every other lamp and thing,
 * each with a word for its contents at a few moments of the shot. Two of these lists side by side say what of a shot
 * has changed, by name (film/approve.ts). They are made of the document without building a mesh, so that a whole film
 * is looked through in seconds, and go by the shot's own frames: a shot that only comes later in the film is the same.
 */

export type ShownParts = NonNullable<ShotApproval['shown']>;

/** Moments of a shot that are looked at, its first and last frame among them. */
const MOMENTS = 5;
/** Frames before a shot from which on it makes no difference how long an effect has been going. */
const BEFORE = 24;
/** More loose things of one collection than this are told as one. */
const LOOSE = 40;

/** Fields of an object that are in its matrix or hashed beside them, that the editor alone shows, or that only name it. */
const AWAY = new Set([
  'id',
  'name',
  'parent',
  'parent_type',
  'parent_bone',
  'collection',
  'location',
  'rotation_euler',
  'scale',
  'data',
  'material_slots',
  // (each has an id of its own, and the correction that asks for it is hashed with its armature)
  'surfaces',
  'constraints',
  'hide_viewport',
  'hide_render',
  'hide_select',
  'display_type',
  'show_wire',
  'show_in_front',
  'color',
  'empty_display_type',
  'empty_display_size',
  'custom_props',
  'nla_tracks',
  'effect',
]);
const NAMES = new Set(['id', 'name']);
/** What of the render settings every shot of a film shows. */
const RENDER = [
  'view_transform',
  'exposure',
  'film_transparent',
  'use_motion_blur',
  'motion_blur_shutter',
] as const;

const without = (v: object, away: ReadonlySet<string>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(v).filter(([k]) => !away.has(k)));

/** What a bone counts as in a shot: its name, or null where it moves nothing that is seen. */
type BoneSeen = (bone: string) => string | null;

/** Entries by bones, as far as these count. */
const byBones = <T, U>(all: Record<string, T>, seen: BoneSeen, as: (v: T) => U): Record<string, U> =>
  Object.fromEntries(
    Object.entries(all).flatMap(([bone, v]) => {
      const name = seen(bone);
      return name === null ? [] : [[name, as(v)] as const];
    }),
  );

/**
 * A pose without what its bones are not tied to at that moment, looks and holds of other shots, and without
 * corrections that do nothing in the shot (`span`: its frames, counted from its first).
 */
function heldPose(pose: ObjectData['pose'] | undefined, span: number, seen: BoneSeen): unknown {
  if (!pose?.bones) return pose;
  const fixes = (pose.fixes ?? [])
    .filter((f) => !f.mute && f.amount !== 0 && f.until + f.ease_out > 0 && f.from - f.ease_in < span + 1)
    .map(({ id: _id, name: _name, ...f }) => ({
      ...f,
      keys: f.keys.map(({ over: _over, ...k }) => ({ ...k, bones: byBones(k.bones, seen, (b) => b) })),
    }));
  const bones = byBones(pose.bones, seen, (b) => {
    const on = (b.constraints ?? [])
      .filter((c) => c.influence !== 0 && !c.mute)
      .map((c) => ({ ...c, id: '', name: '' }));
    return { ...b, constraints: on };
  });
  const { fixes: _all, ...rest } = pose;
  return { ...rest, bones, ...(fixes.length ? { fixes } : {}) };
}

const files = new WeakMap<Uint8Array, string>();
/** A word for the bytes of a mesh or a picture, which never change in place. */
function bytesWord(v: Uint8Array): string {
  let w = files.get(v);
  if (!w) files.set(v, (w = new ContentHash().bytes(v).digest()));
  return w;
}

/** A number as far as it counts: a curve that moved along with its shot gives its values but for their last bits. */
const near = (v: number): number =>
  Number.isFinite(v) ? (Math.abs(v) < 1 ? Math.round(v * 1e5) / 1e5 : Number(v.toPrecision(6))) + 0 : 0;

/** Values with their numbers as far as they count, files as their words. */
function plain(v: unknown): unknown {
  if (typeof v === 'number') return near(v);
  if (v === null || typeof v !== 'object') return v;
  if (v instanceof Uint8Array) return bytesWord(v);
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number>, near);
  if (Array.isArray(v)) return v.map(plain);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
}

/** Everything `shot` shows, by parts that have a name. */
export function shownParts(doc: SceneDoc, shot: ShotData): ShownParts {
  // (what is on screens counts by what they name: drawn or not must make no difference)
  doc.drawnShots.clear();
  const { raw, rawById, curves, drivers, nla, vertexGroups } = frameInput(doc);
  const film = doc.getFilm();
  const view = shotScene(doc, shot.id);
  const from = Math.round(shot.frame_start);
  const span = Math.round(shot.frame_end) - from;
  const at = new Set(
    Array.from({ length: MOMENTS }, (_, i) => from + Math.round((span * i) / (MOMENTS - 1))),
  );
  const states = [...at].map((f) => new FrameState(doc, f));
  // (always another frame than the one given, so that every record is written out in full)
  const moved = (f: number): number => Math.min(span + 1, Math.max(-BEFORE, f - from)) + 0.25;

  const images = (s: string): string | null => {
    const bytes = doc.getImage(s) && doc.getImageBytes(s);
    return bytes ? `image ${bytesWord(bytes)}` : null;
  };
  const word = (v: unknown): string => new ContentHash().value(plain(v), images).digest();
  /** One word for what is the same at every moment, else one for each. */
  const words = (list: readonly string[]): string =>
    list.every((w) => w === list[0]) ? (list[0] ?? '') : list.join();
  /** A datablock over the shot. */
  const over = <T>(type: AnimTargetType, id: string, pick: (v: T) => unknown): string => {
    const key = `${type}:${id}`;
    const moves = curves.has(key) || drivers.has(key) || nla.has(key);
    return words(
      (moves ? states : states.slice(0, 1)).map((s) => {
        const v = s.get<T>(type, id);
        return v ? word(pick(v)) : '';
      }),
    );
  };

  const materials = new Map<string, string>();
  const material = (id: string): string => {
    let w = materials.get(id);
    if (w === undefined)
      materials.set(
        id,
        (w = over<MaterialData>('material', id, (m) => without(view?.material(m) ?? m, NAMES))),
      );
    return w;
  };
  const visible = new Map<string, boolean>();
  const there = (o: ObjectData): boolean => {
    let v = visible.get(o.collection);
    if (v === undefined) visible.set(o.collection, (v = doc.isCollectionVisible(o.collection)));
    return v && !view?.hides(o);
  };
  const hiddenAt = (s: FrameState, o: ObjectData): boolean => {
    const now = s.byId.get(o.id) ?? o;
    return (view?.hidden(now) ?? now).hide_render;
  };
  const seen = (o: ObjectData): boolean => there(o) && states.some((s) => !hiddenAt(s, o));

  /**
   * The bones of somebody who has several outfits: those that swing clothes the shot does not show do not count, and
   * what an outfit is called makes no difference.
   */
  const bonesSeen = (arm: ObjectData): BoneSeen => {
    if (arm.type !== 'ARMATURE' || !arm.data || !outfitsIn(arm.custom_props).length) return (bone) => bone;
    const used = new Set<string>();
    for (const o of raw) {
      if (o.parent === arm.id && o.parent_type === 'BONE' && seen(o)) used.add(o.parent_bone);
      if (o.type === 'MESH' && o.data && moverOf(o) === arm.id && seen(o))
        for (const g of vertexGroups(o.data) ?? []) used.add(g.name);
    }
    const parents = new Map(states[0]!.armature(arm.data)?.bones.map((b) => [b.name, b.parent]));
    for (const bone of [...used])
      for (let p = parents.get(bone); p && !used.has(p); p = parents.get(p)) used.add(p);
    return (bone) => {
      if (SWINGS.test(bone) && !used.has(bone)) return null;
      const plain = plainBone(bone);
      return plain === bone ? bone : `${plain}*`;
    };
  };

  const contents = (o: ObjectData): string => {
    const h = new ContentHash().text(o.type);
    const bone = bonesSeen(o);
    h.text(
      over<ObjectData>('object', o.id, (v) => {
        const now = { ...v, ...movedObject(v, moved) };
        return without({ ...now, pose: o.type === 'ARMATURE' ? heldPose(now.pose, span, bone) : null }, AWAY);
      }),
    );
    // (where it is while nobody sees it makes no difference)
    h.text(words(states.map((s) => (hiddenAt(s, o) && there(o) ? 'hidden' : word(s.world(o.id))))));
    if (!o.data) return h.digest();
    if (o.type === 'MESH') {
      const mesh = doc.meshBytes(o.data);
      h.text(mesh ? bytesWord(mesh) : '');
      h.text(over<{ shape_keys?: ShapeKeyData[] }>('mesh', o.data, (m) => m.shape_keys ?? null));
      const paint = doc.getMeshPaint(o.data);
      h.text(paint ? word([paint.record, paint.strokes]) : '');
      // (an armature nobody sees moves it all the same)
      const arm = rawById.get(moverOf(o) ?? '');
      if (arm?.type === 'ARMATURE' && !seen(arm))
        h.text(contents(arm)).text(words(states.map((s) => word(s.world(arm.id)))));
    } else if (o.type === 'CURVE' || o.type === 'FONT')
      h.text(over<object>('curve', o.data, (c) => without(c, NAMES)));
    else if (o.type === 'LIGHT')
      h.text(
        over<LightData>('light', o.data, (l) => {
          const lit = view ? view.light(o.id, l) : l;
          return lit && without(lit, NAMES);
        }),
      );
    else if (o.type === 'ARMATURE') {
      const bones = states[0]!.armature(o.data)?.bones.flatMap((b) => {
        const name = bone(b.name);
        return name === null ? [] : [{ ...b, name, parent: b.parent && (bone(b.parent) ?? b.parent) }];
      });
      h.text(word(bones ?? null));
    }
    if (o.type === 'MESH' || o.type === 'CURVE' || o.type === 'FONT')
      for (const m of view ? view.slots(o) : o.material_slots) h.text(m ? material(m) : '');
    return h.digest();
  };

  const collections = new Map(doc.listCollections().map((c) => [c.id, c]));
  const setOf = (o: ObjectData): { id: string; name: string } | null => {
    const way = new Set<string>();
    for (let c = collections.get(o.collection); c && !way.has(c.id); c = collections.get(c.parent ?? '')) {
      if (film.sets.includes(c.id)) return c;
      way.add(c.id);
    }
    return null;
  };
  /** Whose part an object is: the person it hangs from, the set it stands in, else the topmost thing it hangs from. */
  const wholeOf = (o: ObjectData): { id: string; name: string } => {
    const way = new Set<string>();
    let top = o;
    for (let p: ObjectData | undefined = o; p && !way.has(p.id); p = rawById.get(p.parent ?? '')) {
      if (p.custom_props?.[DESK_PROPS.role] === 'actor') return p;
      way.add(p.id);
      top = p;
    }
    // a lamp somebody has put up is told by its name, one the set came with is part of the set
    const loose = o.type === 'LIGHT' && o.custom_props?.[SET_PROPS_KEYS.key] === undefined;
    return (loose ? null : setOf(o)) ?? top;
  };

  const cam = shot.camera ? rawById.get(shot.camera) : undefined;
  const lens = (c: CameraData) => without(c, NAMES);
  const camera = word([
    cam ? words(states.map((s) => word(s.world(cam.id)))) : null,
    cam?.data ? over<CameraData>('camera', cam.data, lens) : null,
    cam?.data
      ? words(
          states.map((s) => {
            const c = s.get<CameraData>('camera', cam.data!);
            return c?.dof_use && c.dof_focus_object ? word(s.world(c.dof_focus_object)) : '';
          }),
        )
      : null,
  ]);
  const render = doc.getRender();
  const look = word([
    completeLook(shotLook(film, doc.getShotFilm(shot.id))),
    RENDER.map((k) => render[k] ?? null),
  ]);
  const sky = over<WorldSettings>('world', 'world', (w) => view?.world(w) ?? w);

  const drawn = (o: ObjectData): boolean =>
    o.type === 'EMPTY'
      ? o.instance_type !== 'NONE' ||
        o.particle_systems.length > 0 ||
        !!o.swarm ||
        !!o.crowd ||
        !!o.force_field
      : o.type !== 'CAMERA';
  const visibleOnes = raw.filter((o) => drawn(o) && seen(o));
  const isSeen = new Set(visibleOnes.map((o) => o.id));
  const copied = copiedObjects(doc, raw, (o) => isSeen.has(o.id));
  const wholes = new Map<string, { name: string; in: string; of: string[] }>();
  for (const o of raw) {
    if (!isSeen.has(o.id) && !(copied.has(o.id) && drawn(o))) continue;
    const whole = wholeOf(o);
    let w = wholes.get(whole.id);
    if (!w) {
      const thing = rawById.get(whole.id);
      const alone = thing && thing.type !== 'LIGHT' && thing.custom_props?.[DESK_PROPS.role] !== 'actor';
      wholes.set(whole.id, (w = { name: whole.name, in: alone ? thing.collection : '', of: [] }));
    }
    w.of.push(contents(o));
  }
  // a heap of loose things is one part
  const heaps = new Map<string, string[]>();
  for (const [id, w] of wholes) if (w.in) heaps.set(w.in, [...(heaps.get(w.in) ?? []), id]);
  for (const [id, of] of heaps)
    if (of.length > LOOSE) {
      const name = id === ROOT_COLLECTION_ID ? 'the things of the scene' : (collections.get(id)?.name ?? id);
      wholes.set(id, { name, in: '', of: of.flatMap((x) => wholes.get(x)!.of) });
      for (const x of of) wholes.delete(x);
    }

  const short = (w: string) => w.slice(0, 10);
  return [
    ['camera', 'the camera', short(camera)],
    ['look', 'the look', short(look)],
    ['sky', 'the sky', short(word(sky))],
    ...[...wholes].map(([id, w]): ShownParts[number] => [id, w.name, short(word(w.of.sort()))]),
  ];
}

/** What of a shot's parts is other than it was, by name. */
export interface ShownChange {
  changed: string[];
  gone: string[];
  fresh: string[];
}

export function shownChange(was: Readonly<ShownParts>, now: Readonly<ShownParts>): ShownChange {
  const left = new Map(now.map((p) => [p[0], p]));
  const out: ShownChange = { changed: [], gone: [], fresh: [] };
  const lost: ShownParts = [];
  for (const p of was) {
    const q = left.get(p[0]);
    if (!q) {
      lost.push(p);
      continue;
    }
    left.delete(p[0]);
    if (q[2] !== p[2]) out.changed.push(q[1]);
  }
  for (const p of lost) {
    // put there anew, as a rig or a set that is laid again: the same contents, or the same name
    const rest = [...left.values()];
    const q = rest.find((x) => x[2] === p[2]) ?? rest.find((x) => x[1] === p[1]);
    if (!q) {
      out.gone.push(p[1]);
      continue;
    }
    left.delete(q[0]);
    if (q[2] !== p[2]) out.changed.push(q[1]);
  }
  out.fresh.push(...[...left.values()].map((q) => q[1]));
  return out;
}
