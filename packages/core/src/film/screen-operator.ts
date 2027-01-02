import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import { MOVING_ENDS, type MovingPicture, type ObjectData, type ShotData } from '../doc/types';
import { DeskScene } from '../desk/layout';

import { shotScene } from '../eval/shot-scene';
import { add3, cross3, dot3, normalize3, scale3, sub3 } from '../math/vec3';
import { eulerFromRotation, invert4, multiply4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import type { Mat4, Vec3 } from '../math/types';
import { createMesh } from '../mesh/types';
import type { OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { movieOf } from './clip-fields';
import { filmFrame, listed, refuse, shotOf } from './params';
import { placeInPicture } from './stage-shots';

/*
 * A moving picture or another shot of the film on a screen that stands in the scene: a television, a laptop, a telephone,
 * the wall of a cinema. The picture is a sheet of its own just before the glass, so that the prop stays as it is, however
 * it was made, and a lamp of the size of the screen shines into the room in the mean colour of what shows.
 */

/** Custom property of the sheet and the lamp: the object whose screen they are. */
export const SCREEN_PROP = 'screen_of';
/** Metres the picture lies before the glass. */
const BEFORE = 0.0015;

interface Glass {
  object: ObjectData;
  world: Mat4;
  /** Out of the screen, to the right and up as it is seen. */
  out: Vec3;
  right: Vec3;
  up: Vec3;
  middle: Vec3;
  width: number;
  height: number;
}

const isScreen = (doc: SceneDoc, slot: string | null | undefined): boolean =>
  !!slot && /screen|display/i.test(doc.getMaterial(slot)?.name ?? '');

/** The glass of an object: its faces of a material called a screen, else the whole of it when it is a flat sheet. */
function glassOf(
  doc: SceneDoc,
  scene: DeskScene,
  root: ObjectData,
  frame: number,
  material?: string,
): Glass | null {
  const parts: ObjectData[] = [];
  const open = [root];
  for (let o = open.pop(); o; o = open.pop()) {
    if (o.type === 'MESH' && o.data && !(SCREEN_PROP in o.custom_props)) parts.push(o);
    open.push(...doc.childrenOf(o.id));
  }
  let found: { object: ObjectData; faces: Vec3[][]; world: Mat4; area: number; out: Vec3 } | null = null;
  const all: Vec3[] = [];
  const seen: {
    object: ObjectData;
    world: Mat4;
    planes: { out: Vec3; at: number; area: number; faces: Vec3[][] }[];
  }[] = [];
  for (const object of parts) {
    const mesh = doc.getMesh(object.data!);
    if (!mesh) continue;
    const world = scene.world(object.id, frame);
    const point = (i: number): Vec3 =>
      transformPoint3(world, [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]);
    const planes: (typeof seen)[number]['planes'] = [];
    const sheet = parts.length === 1 && mesh.faces.length <= 400;
    mesh.faces.forEach((face, f) => {
      const p = face.map(point);
      if (all.length < 20_000) all.push(...p);
      const slot = object.material_slots[mesh.faceMaterials[f] ?? 0];
      const wanted = material ? slot === material : isScreen(doc, slot) || (sheet && flat(mesh.positions));
      if (!wanted) return;
      let n: Vec3 = [0, 0, 0];
      for (let i = 1; i + 1 < p.length; i++) n = add3(n, cross3(sub3(p[i], p[0]), sub3(p[i + 1], p[0])));
      const area = Math.sqrt(dot3(n, n)) / 2;
      if (!(area > 1e-9)) return;
      const out = normalize3(n);
      const at = dot3(out, p[0]);
      const plane = planes.find((k) => dot3(k.out, out) > 0.995 && Math.abs(k.at - at) < 0.004);
      if (plane) {
        plane.area += area;
        plane.faces.push(p);
      } else planes.push({ out, at, area, faces: [p] });
    });
    if (planes.length) seen.push({ object, world, planes });
  }
  if (!seen.length) return null;
  const middle = boxMiddle(all);
  for (const { object, world, planes } of seen)
    for (const k of planes) {
      // of the two sides of a pane the one that looks out of the thing
      const outward = k.at - dot3(k.out, middle) > -1e-4 ? 1 : 0.01;
      if (!found || k.area * outward > found.area * 1.02)
        found = { object, world, faces: k.faces, area: k.area * outward, out: k.out };
    }
  const { object, world, out, faces } = found!;
  let up: Vec3 = [0, 0, 1];
  // one that lies flat is read from the thing's own foot
  if (Math.abs(out[2]) > 0.85) up = [world[4], world[5], world[6]];
  up = normalize3(sub3(up, scale3(out, dot3(up, out))));
  const right = cross3(up, out);
  const range = (axis: Vec3) => {
    const v = faces.flat().map((p) => dot3(p, axis));
    return [Math.min(...v), Math.max(...v)];
  };
  const [x0, x1] = range(right);
  const [y0, y1] = range(up);
  const at = Math.max(...faces.flat().map((p) => dot3(p, out)));
  return {
    ...{ object, world, out, right, up },
    width: x1 - x0,
    height: y1 - y0,
    middle: add3(add3(scale3(right, (x0 + x1) / 2), scale3(up, (y0 + y1) / 2)), scale3(out, at)),
  };
}

function boxMiddle(points: readonly Vec3[]): Vec3 {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[k]);
      hi[k] = Math.max(hi[k], p[k]);
    }
  return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
}

/** Whether all points lie in a plane of the object's own axes: a sheet. */
function flat(positions: readonly number[]): boolean {
  for (let k = 0; k < 3; k++) {
    let [lo, hi] = [Infinity, -Infinity];
    for (let i = k; i < positions.length; i += 3) {
      lo = Math.min(lo, positions[i]);
      hi = Math.max(hi, positions[i]);
    }
    if (hi - lo < 1e-4) return true;
  }
  return false;
}

/** Takes the picture and the lamp off an object's screen; how many things went. */
function takeOff(doc: SceneDoc, object: string): number {
  const own = doc.listObjects().filter((o) => o.custom_props[SCREEN_PROP] === object);
  const materials = own.flatMap((o) => o.material_slots.filter((m): m is string => !!m));
  doc.removeObjects(own.map((o) => o.id));
  for (const m of materials)
    if (!doc.listObjects().some((o) => o.material_slots.includes(m))) doc.removeMaterial(m);
  return own.length;
}

/** Whether a shot has a screen in its own picture, at one of a few of its moments. */
function seesScreen(doc: SceneDoc, scene: DeskScene, shot: ShotData, o: ObjectData): boolean {
  if (!shot.camera || shotScene(doc, shot.id)?.hides(o)) return false;
  const last = shot.frame_end - shot.frame_start;
  return [0, 0.25, 0.5, 0.75, 1].some((t) => {
    const p = placeInPicture(scene, shot.camera!, o.id, Math.round(shot.frame_start + last * t), shot);
    return !!p && p.every((v) => v > -0.15 && v < 1.15);
  });
}

const screen = defineOperator({
  id: 'film.screen',
  label: 'Picture on a Screen',
  description:
    'Shows a moving picture, or another shot of the film through its own camera, on the screen of a thing in the scene: ' +
    'television, laptop, telephone, tablet, monitor, a cinema’s wall (any flat sheet). A lamp of its size shines into ' +
    'the room in the mean colour of the picture, frame by frame. Called again it shows something else.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    object: z.string().min(1).max(200).describe('The thing with the screen (name or id)'),
    movie: z.string().max(200).optional().describe('A moving picture of the project (name or id)'),
    shot: z.string().max(200).optional().describe('Instead, a shot of this film (name or id)'),
    start: filmFrame('The scene frame at which it begins (default 1)').default(1),
    offset: z.number().min(0).max(100_000).default(0).describe('Seconds left out at its beginning'),
    speed: z.number().min(0.05).max(20).default(1).describe('How fast it runs'),
    end: z
      .enum(MOVING_ENDS)
      .default('LOOP')
      .describe('After its last picture it begins again (default), that one stays, or the screen is dark'),
    fit: z
      .enum(['COVER', 'CONTAIN', 'STRETCH'])
      .default('COVER')
      .describe('The screen is filled and the picture cut, the whole picture shows, or it is stretched'),
    turn: z
      .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
      .default(0)
      .describe(
        'The picture turned on the screen, degrees counter-clockwise: a film on an upright telephone',
      ),
    brightness: z
      .number()
      .min(0)
      .max(100)
      .default(1)
      .describe('How bright white is on it (1: like a white wall in full light)'),
    light: z
      .number()
      .min(0)
      .max(100)
      .default(1)
      .describe('How much it lights the room: 1 as much as such a screen does, more for effect, 0 no lamp'),
    material: z
      .string()
      .max(200)
      .optional()
      .describe('The material of the glass, when the thing has none called Screen or Display'),
    off: z.boolean().default(false).describe('Takes picture and lamp off the screen instead'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const o = doc.resolveObject(p.object) ?? refuse(`There is no object '${p.object}'`, 'NOT_FOUND');
    if (p.off) {
      const gone = takeOff(doc, o.id);
      if (!gone) refuse(`'${o.name}' shows nothing on its screen`);
      return { object: o.name, removed: gone };
    }
    if ((p.movie === undefined) === (p.shot === undefined))
      refuse(
        'Give either movie or shot: what the screen shows (film.media {"kind": "MOVIE"} lists moving pictures)',
      );
    const scene = new DeskScene(doc);
    const shot = p.shot === undefined ? null : shotOf(doc, p.shot);
    if (shot && !shot.camera) refuse(`Shot ${shot.name} has no camera, so there is nothing of it to show`);
    if (shot && seesScreen(doc, scene, shot, o))
      refuse(
        `Shot ${shot.name} has '${o.name}' in its own picture: it would show itself. Name a shot that does not see it`,
      );
    const material =
      p.material === undefined
        ? undefined
        : (doc.listMaterials().find((m) => m.id === p.material || m.name === p.material)?.id ??
          refuse(`There is no material '${p.material}'`, 'NOT_FOUND'));
    const glass = glassOf(doc, scene, o, Math.round(p.start), material);
    if (!glass)
      return refuse(
        `'${o.name}' has no screen that can be told: none of its materials is called Screen or Display. Name the one of the glass with material (it has ${listed(materialsOf(doc, o)) || 'none'})`,
      );
    // (before anything is taken off: a refusal leaves the screen as it is)
    const movie = p.movie === undefined ? null : doc.getMovie(movieOf(doc, p.movie))!;
    takeOff(doc, o.id);
    const moving: MovingPicture = {
      ...(movie ? { movie: movie.id } : { shot: shot!.id }),
      ...{ end: p.end, start: p.start, offset: p.offset, speed: p.speed },
    };
    const r = doc.getRender();
    const aspect = movie ? movie.width / movie.height : Number(r.resolution_x) / Number(r.resolution_y);
    const made = hang(ctx, o, glass, moving, aspect, p);
    return {
      object: o.name,
      shows: movie?.name ?? shot!.name,
      ...made,
      size_m: [round(glass.width), round(glass.height)],
      begins: p.start,
    };
  },
});

const round = (v: number): number => Math.round(v * 1000) / 1000;
const materialsOf = (doc: SceneDoc, o: ObjectData): string[] => {
  const ids = [o, ...doc.childrenOf(o.id)].flatMap((x) => x.material_slots);
  return [...new Set(ids)].flatMap((id) => (id ? (doc.getMaterial(id)?.name ?? []) : []));
};

/** Makes the sheet with the picture and the lamp before it. */
function hang(
  ctx: OperatorContext,
  of: ObjectData,
  g: Glass,
  moving: MovingPicture,
  aspect: number,
  p: { fit: 'COVER' | 'CONTAIN' | 'STRETCH'; turn: number; brightness: number; light: number },
): { picture: string; lamp: string | null } {
  const { doc } = ctx;
  const upright = p.turn === 90 || p.turn === 270;
  const own = upright ? 1 / aspect : aspect;
  let [w, h] = [g.width, g.height];
  /** Shares of the picture's width and height that show. */
  let [su, sv] = [1, 1];
  if (p.fit === 'CONTAIN') {
    if (own > w / h) h = w / own;
    else w = h * own;
  } else if (p.fit === 'COVER') {
    const k = w / h / own;
    if (k > 1) sv = 1 / k;
    else su = k;
  }
  const inverse = invert4(g.world);
  const corner = (x: number, y: number, before: number): Vec3 =>
    add3(add3(add3(g.middle, scale3(g.right, x * w)), scale3(g.up, y * h)), scale3(g.out, before));
  // pictures have their first row at the top, which is v = 1
  const turned = (x: number, y: number): [number, number] => {
    const [a, b] = [x * 2 * su, y * 2 * sv];
    const [c, s] = [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ][p.turn / 90];
    return [0.5 + (a * c + b * s) / 2, 0.5 + (b * c - a * s) / 2];
  };
  const corners: [number, number][] = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
  ];
  const mesh = createMesh({
    positions: corners.flatMap(([x, y]) => transformPoint3(inverse, corner(x, y, BEFORE))),
    faces: [[0, 1, 2, 3]],
    uvs: [corners.flatMap(([x, y]) => turned(x, y))],
  });
  const material = doc.addMaterial({
    name: `${of.name} Picture`,
    base_color: [0.005, 0.005, 0.005, 1],
    roughness: 0.25,
    emission_color: [1, 1, 1],
    emission_strength: p.brightness,
    textures: { emission: { image: '', scale: [1, 1], offset: [0, 0], projection: 'UV', moving } },
  });
  const shared = {
    parent: g.object.id,
    collection: g.object.collection,
    custom_props: { [SCREEN_PROP]: of.id },
  };
  const picture = doc.addObject({
    ...shared,
    type: 'MESH',
    name: `${of.name} Picture`,
    data: doc.addMesh(`${of.name} Picture`, mesh),
    material_slots: [material],
    visible_shadow: false,
  });
  if (!(p.light > 0) || !(p.brightness > 0)) return { picture, lamp: null };
  // a lamp shines along its own -Z
  const at = corner(0, 0, 0.02);
  const back = scale3(g.out, 1);
  const side = g.right;
  const high = cross3(back, side);
  const world: Mat4 = [...side, 0, ...high, 0, ...back, 0, ...at, 1] as unknown as Mat4;
  const shine: Mat4 = multiply4(world, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1] as Mat4);
  const local = multiply4(inverse, shine);
  const size = (k: number) => Math.hypot(local[k], local[k + 1], local[k + 2]);
  const lamp = doc.addObject({
    ...shared,
    type: 'LIGHT',
    name: `${of.name} Glow`,
    location: [local[12], local[13], local[14]],
    rotation_euler: eulerFromRotation(
      local.map((v, i) => (i < 12 && i % 4 < 3 ? v / size(i - (i % 4)) : v)) as unknown as Mat4,
    ),
    data: doc.addLight({
      name: `${of.name} Glow`,
      type: 'AREA',
      shape: 'RECTANGLE',
      size: w,
      size_y: h,
      // what a sheet of that size and brightness gives off
      energy: Math.round(Math.PI * p.brightness * w * h * p.light * 1e4) / 1e4,
      color: [1, 1, 1],
      // (it stands for the picture, whose own reflection would be seen beside it)
      specular_factor: 0.3,
      shows: { ...moving },
    }),
  });
  return { picture, lamp };
}

export function registerScreenOperator(reg: OperatorRegistry): void {
  reg.register(screen);
}
