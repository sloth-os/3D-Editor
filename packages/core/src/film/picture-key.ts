import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, ShotData } from '../doc/types';
import type { EvaluatedScene, SceneEvaluator } from '../eval/evaluate';
import { renderItems, type RenderItem } from '../eval/renderables';
import type { ExportRenderDocument } from '../export/document';
import { lookMovesWithFilm } from '../look/finish';
import { drawShownShots } from '../look/shown-shots';
import {
  displayOptions,
  drawnByLook,
  finalLook,
  pictureMoments,
  shotSpan,
  shutterOf,
  type ShotPictureOptions,
} from '../look/picture';
import { evaluatedOrco } from '../material/orco';
import type { MeshData } from '../mesh/types';
import { breezeOf, parentProps } from '../instancing/sway';
import { movers } from '../render/movers';
import { boxProjectionScale } from '../render/textures';
import { ContentHash } from '../util/content-hash';
import { placeCorrections } from './correction-place';

/*
 * What a shot's picture is drawn from, as one key: the same key, the same picture. A film is exported
 * many times; with the key a picture drawn once is found again, whatever happened to the project
 * meanwhile, and after a change only the shots it touches are drawn anew.
 *
 * The key is made of the evaluated scene at the frame, not of the document: an object keyed in another
 * shot's frames, in a set this shot does not show, or hidden, changes nothing. An object outside the
 * camera's view counts: it can throw a shadow into it and is part of what light and occlusion are fitted
 * to. What is evaluated goes in whole, but for the few fields named here that no renderer reads: a field
 * nobody thought of here makes a picture be drawn once too often, never a wrong one be shown. One thing does
 * not show in a scene at one frame: what moves while the shot runs (render/movers.ts).
 *
 * A second key names the picture's light, which is kept too: everything but what the finish does to it, so
 * that another grade finds it again.
 */

/** Fields of an object that are already in its matrix, mesh and materials, or belong to the editor. */
const OBJECT_AWAY = new Set([
  'id',
  'name',
  'type',
  'parent',
  'parent_type',
  'parent_bone',
  'collection',
  'location',
  'rotation_euler',
  'rotation_mode',
  'rotation_quaternion',
  'scale',
  'data',
  'material_slots',
  'surfaces',
  'modifiers',
  'hide_viewport',
  'hide_render',
  'hide_select',
  'display_type',
  'show_wire',
  'show_in_front',
  // the display colour is for solid shading, which no film has
  'color',
  'empty_display_type',
  'empty_display_size',
  'custom_props',
  'constraints',
  'instance_type',
  'instance_collection',
  'particle_systems',
  'pose',
  'rigid_body',
  'nla_tracks',
  'anim_step',
  'force_field',
  'float',
  'effect',
  'swarm',
  'crowd',
]);
const NAMES = new Set(['id', 'name']);
/** Settings of other renders: a film's size and samples come with the options. */
const RENDER_AWAY = new Set([
  'engine',
  'resolution_x',
  'resolution_y',
  'resolution_percentage',
  'samples',
  'max_bounces',
  'use_denoising',
  // how light is shown, not what is drawn (`displayOptions`, in the key of the finished picture)
  'view_transform',
]);
/** What of an evaluated scene is hashed below, piece by piece, or shows nothing. */
const SCENE_KNOWN = new Set([
  'frame',
  'objects',
  'byId',
  'scene',
  'render',
  'world',
  'activeCamera',
  'instances',
  'sprites',
  'errors',
]);

const without = (v: object, away: ReadonlySet<string>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (!away.has(k)) out[k] = x;
  return out;
};

/** Hashes of arrays and files that never change in place, kept with them. */
const arrays = new WeakMap<object, string>();

function arrayHash(v: object, add: (h: ContentHash) => void): string {
  let h = arrays.get(v);
  if (h === undefined) {
    const c = new ContentHash();
    add(c);
    arrays.set(v, (h = c.digest()));
  }
  return h;
}

/** Lists of short lists (faces, their texture coordinates) as one run of numbers. */
function nested(h: ContentHash, list: readonly (readonly number[])[]): void {
  let n = 0;
  for (const x of list) n += x.length + 1;
  const flat = new Float64Array(n);
  let i = 0;
  for (const x of list) {
    flat[i++] = x.length;
    for (const v of x) flat[i++] = v;
  }
  h.numbers(flat);
}

/** Meshes by their content; the lists a deformed mesh shares with its rest shape are read once. */
function meshHash(m: MeshData): string {
  return arrayHash(m, (h) => {
    h.numbers(m.positions);
    h.text(arrayHash(m.faces, (x) => nested(x, m.faces)));
    h.text(arrayHash(m.faceMaterials, (x) => x.numbers(m.faceMaterials)));
    h.text(arrayHash(m.faceSmooth, (x) => x.numbers(Float64Array.from(m.faceSmooth, Number))));
    if (m.uvs) h.text(arrayHash(m.uvs, (x) => nested(x, m.uvs!)));
    if (m.colors) h.text(arrayHash(m.colors, (x) => x.numbers(m.colors!)));
    h.text(arrayHash(m.edgeAttrs, (x) => x.value(m.edgeAttrs)));
    const known = new Set([
      'positions',
      'faces',
      'faceMaterials',
      'faceSmooth',
      'uvs',
      'colors',
      'edgeAttrs',
      'looseEdges',
    ]);
    h.value(without(m, known));
  });
}

/** Adds what the shot shows at one moment; `moves` tells what moves while it runs. */
function addScene(
  h: ContentHash,
  doc: SceneDoc,
  scene: EvaluatedScene,
  camera: string | null,
  moves: (item: RenderItem) => boolean,
  names: Set<string>,
): void {
  // a string that names an image stands for the image's content
  const images = (s: string): string | null => {
    const bytes = doc.getImage(s) && doc.getImageBytes(s);
    return bytes ? `image ${doc.getImage(s)!.mime} ${arrayHash(bytes, (x) => x.bytes(bytes))}` : null;
  };
  const materials = new Map<MaterialData | null, { hash: string; placed: boolean }>();
  const material = (m: MaterialData | null) => {
    let k = materials.get(m);
    if (!k) {
      const c = new ContentHash().value(m && without(m, NAMES), images);
      // textures laid out by the object's own shape and size
      const placed = !!m && /"(?:procedural":\{|projection":"BOX")/.test(JSON.stringify(m));
      materials.set(m, (k = { hash: c.digest(), placed }));
    }
    return k;
  };

  const cam = (camera ? scene.byId.get(camera) : null) ?? scene.activeCamera;
  h.text('camera');
  if (cam?.camera) h.value(without(cam.camera, NAMES)).numbers(cam.worldMatrix);

  for (const o of scene.objects)
    if (o.light && o.renderVisible)
      h.text('light')
        .value(without(o.light, NAMES), images)
        .value(without(o.data, OBJECT_AWAY))
        .numbers(o.worldMatrix);

  const objects = new Map<object, string>();
  for (const item of renderItems(scene, { forRender: true })) {
    if (!item.mesh.faces.length) continue;
    const o = item.object;
    names.add(o.name);
    let known = objects.get(o);
    if (known === undefined) {
      const c = new ContentHash().text(meshHash(item.mesh));
      const base = o.baseMesh;
      c.text(base && base !== item.mesh ? meshHash(base) : '');
      c.value(without(o.data, OBJECT_AWAY));
      let placed = false;
      for (const m of item.materials) {
        const k = material(m);
        c.text(k.hash);
        placed ||= k.placed;
      }
      if (placed) {
        c.numbers(boxProjectionScale(doc, o));
        const orco = evaluatedOrco(doc, scene, o, true);
        if (orco) c.numbers(orco);
      }
      objects.set(o, (known = c.digest()));
    }
    h.text(known).word(
      (item.particle ? 1 : 0) +
        (item.no_shadow ? 2 : 0) +
        (item.behind_clouds ? 4 : 0) +
        (moves(item) ? 8 : 0),
    );
    h.numbers(item.worldMatrix);
    if (item.upright) h.numbers(item.upright);
    const breeze = breezeOf(item, parentProps(scene, item), scene.frame / scene.scene.fps);
    if (breeze) h.numbers([breeze.strength, breeze.yaw, breeze.seconds]);
  }

  for (const b of scene.sprites)
    if (scene.byId.get(b.ownerId)?.renderVisible !== false) {
      const { key: _key, ...batch } = b;
      h.text('sprites').value(batch, images);
    }

  h.text('world').value(scene.world, images);
  h.text('render').value(without(scene.render, RENDER_AWAY));
  h.value(without(scene, SCENE_KNOWN), images);
}

/** The picture of a shot as it is asked for, and the scenes that were evaluated to name it. */
export interface ShotPictureKey {
  /** 32 hexadecimal digits. */
  key: string;
  /** The same for its light before the finish (`renderShotLight` with `keep`). */
  light: string;
  /** The evaluated scenes by their frame, for `withScenes`. */
  scenes: Map<number, EvaluatedScene>;
}

/**
 * The key of `renderShotPicture(entry, shot, sceneFrame, opts)`: equal for equal pictures' sources.
 * `version` names the renderer: pictures of another one are never taken for its own.
 */
export function shotPictureKey(
  entry: ExportRenderDocument,
  shot: Pick<ShotData, 'id' | 'camera'>,
  sceneFrame: number,
  opts: ShotPictureOptions,
  version = '',
): ShotPictureKey {
  const { doc, evaluator } = entry;
  const look = finalLook(doc, shot.id);
  // (what stands on the screens of the shot counts as the pictures of files do)
  drawShownShots(entry, shot, sceneFrame, opts);
  const h = new ContentHash().text(version);
  h.word(opts.width)
    .word(opts.height)
    .text(opts.quality ?? 'standard')
    .value(!!opts.plain)
    .value(drawnByLook(look));
  const scenes = new Map<number, EvaluatedScene>();
  const names = new Set<string>();
  const moves = movers(doc, shotSpan(doc, shot, opts.range));
  for (const at of pictureMoments(doc, sceneFrame, opts)) {
    const scene = evaluator.evaluate(at, { forRender: true, shot: shot.id });
    scenes.set(at, scene);
    addScene(h, doc, scene, shot.camera, moves, names);
  }
  const drawn = h.digest();
  const table = look.lut ? doc.getImageBytes(look.lut) : null;
  const graded = new ContentHash()
    .text(drawn)
    .value(displayOptions(doc))
    .value(look, (s) => (s === look.lut && table ? `image ${arrayHash(table, (x) => x.bytes(table))}` : null))
    // moving grain makes every frame of a held picture another one
    .value(!opts.plain && lookMovesWithFilm(look) ? (opts.filmFrame ?? Math.round(sceneFrame)) : null);
  // where the corrections lie in this picture
  if (look.corrections) {
    const { frame } = shutterOf(doc, sceneFrame, opts);
    graded.value(placeCorrections(doc, look, shot, frame, opts.width / opts.height));
  }
  const key = graded.digest();
  // light is kept with the names of what it shows
  const light = new ContentHash()
    .text('light')
    .text(drawn)
    .value([...names].sort())
    .digest();
  return { key, light, scenes };
}

/**
 * The entry with scenes that are evaluated already, so that a picture whose key was just made is not
 * evaluated twice.
 */
export function withScenes(
  entry: ExportRenderDocument,
  shot: string,
  scenes: ReadonlyMap<number, EvaluatedScene>,
): ExportRenderDocument {
  const evaluator = Object.create(entry.evaluator) as SceneEvaluator;
  evaluator.evaluate = (frame, o = {}) => {
    const plain = o.forRender && o.shot === shot && !o.noPhysics && !o.meshOverrides && !o.editObjectId;
    return (plain ? scenes.get(frame) : undefined) ?? entry.evaluator.evaluate(frame, o);
  };
  return { ...entry, evaluator };
}
