import { z } from 'zod';
import type { Mat4, Vec3 } from '../../math/types';
import { invert4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import type { SceneDoc } from '../../doc/scene-doc';
import { FrameState } from '../../eval/frame-state';
import { createUVSphere } from '../../mesh/primitives';
import { createMesh, type MeshData } from '../../mesh/types';
import { OperatorError } from '../../operators/context';
import { setSelection, vec3 } from '../../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { groundHeight, readSet } from '../../sets/write';
import { sceneAir } from '../fields';
import { homeOf, setAround, setField } from '../home';
import { PIN_PLACES } from './body';
import {
  CLOTH_PART_PROP,
  CLOTH_PROP,
  PINS,
  TAKEN_PROP,
  clothOf,
  meshesOf,
  modifier,
  objectOf,
} from './operators';
import { ropeSchema, type RopeParams } from './rope';
import { groupOf } from './shapes';
import { clothSchema, type ClothParams } from './simulate';

/*
 * Operators of ropes and soft bodies:
 *
 *   fx.rope_add   a rope, a chain, a hanging bridge, a thing on a string, a balloon
 *   fx.soft_add   an object made jelly, rubber, a cushion
 *
 * Both are made of what cloth is made of (the modifier CLOTH), so fx.cloth_update changes them and fx.remove
 * takes them away.
 */

const ROPES = {
  ROPE: { what: 'a twisted rope', thickness: 0.03, density: 750, color: [0.42, 0.29, 0.15], stiff: 0.3 },
  CHAIN: { what: 'an iron chain', thickness: 0.012, density: 17_000, color: [0.16, 0.16, 0.17], stiff: 0 },
  STRING: { what: 'a thin line', thickness: 0.006, density: 900, color: [0.6, 0.56, 0.48], stiff: 0.05 },
  BRIDGE: {
    what: 'a hanging bridge of planks',
    thickness: 0.05,
    density: 750,
    color: [0.38, 0.27, 0.15],
    stiff: 0.3,
  },
  BALLOON: {
    what: 'a balloon on a string',
    thickness: 0.004,
    density: 150,
    color: [0.75, 0.04, 0.05],
    stiff: 0.02,
  },
} as const;
type RopeKind = keyof typeof ROPES;
const KINDS = Object.keys(ROPES) as [RopeKind, ...RopeKind[]];

const endField = z.object({
  at: vec3.optional().describe('World metres; with `object`: metres from it, along the axes of the world'),
  object: z.string().optional().describe('Object or character it is tied to: it goes along with it'),
  bone: z.string().optional().describe('With a character: the bone, e.g. hand.R'),
});
type End = z.infer<typeof endField>;

interface Tied {
  place: Vec3;
  follow: { object: string; bone: string; at: Vec3 } | null;
}

function tie(doc: SceneDoc, e: End, frame: number, what: string): Tied {
  if (!e.object) {
    if (!e.at) throw new OperatorError(`\`${what}\` needs \`at\` or \`object\``, 'INVALID_PARAMS');
    return { place: [...e.at], follow: null };
  }
  const o = objectOf(doc, e.object);
  const fs = new FrameState(doc, frame);
  let m: Mat4 | null = fs.world(o.id);
  if (e.bone) {
    m = o.type === 'ARMATURE' ? (fs.boneMatrix(o.id, e.bone)?.matrix ?? null) : null;
    if (!m) throw new OperatorError(`'${o.name}' has no bone '${e.bone}'`, 'NOT_FOUND');
  }
  const inv = m && invert4(m);
  if (!m || !inv) throw new OperatorError(`'${o.name}' has no place at frame ${frame}`, 'FAILED');
  const [x, y, zz] = e.at ?? [0, 0, 0];
  const place: Vec3 = [m[12] + x, m[13] + y, m[14] + zz];
  return { place, follow: { object: o.id, bone: e.bone ?? '', at: transformPoint3(inv, place) } };
}

/** The meshes of what hangs on a rope as one, its place to be held at the origin, and their materials. */
function loadOf(
  doc: SceneDoc,
  ref: string,
): { mesh: MeshData; materials: (string | null)[]; ids: string[]; plain: boolean } {
  const ids = meshesOf(doc, [ref]);
  const out = createMesh();
  const materials: (string | null)[] = [];
  let plain = true;
  for (const id of ids) {
    const o = doc.getObject(id)!;
    const mesh = o.data ? doc.getMesh(o.data) : null;
    if (!mesh) continue;
    if (o.modifiers.length) plain = false;
    const m = doc.worldMatrix(id);
    const first = out.positions.length / 3;
    for (let i = 0; i < mesh.positions.length; i += 3)
      out.positions.push(
        ...transformPoint3(m, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]),
      );
    mesh.faces.forEach((f, i) => {
      out.faces.push(f.map((v) => v + first));
      out.faceMaterials.push(materials.length + mesh.faceMaterials[i]);
      out.faceSmooth.push(mesh.faceSmooth[i]);
    });
    const slots = Math.max(1, o.material_slots.length);
    for (let i = 0; i < slots; i++) materials.push(o.material_slots[i] ?? null);
  }
  if (!out.positions.length)
    throw new OperatorError(`'${ref}' has no mesh that could hang there`, 'INVALID_PARAMS');
  if (out.faces.length > 20_000)
    throw new OperatorError(
      `'${ref}' has ${out.faces.length} faces: at most 20,000 can hang on a rope; decimate it`,
      'INVALID_PARAMS',
    );
  // held at the middle of its top
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  out.positions.forEach((v, i) => {
    lo[i % 3] = Math.min(lo[i % 3], v);
    hi[i % 3] = Math.max(hi[i % 3], v);
  });
  const at = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, hi[2]];
  out.positions = out.positions.map((v, i) => v - at[i % 3]);
  return { mesh: out, materials, ids, plain };
}

/** A balloon with its knot at the origin. */
function balloonMesh(r: number): MeshData {
  const mesh = createUVSphere({ segments: 24, ring_count: 16, radius: 1 });
  const positions = mesh.positions.slice();
  for (let i = 0; i < positions.length; i += 3) {
    const h = positions[i + 2];
    // a pear: narrow towards the knot
    const thin = h < 0 ? 1 - 0.28 * h * h : 1;
    positions[i] *= r * thin;
    positions[i + 1] *= r * thin;
    positions[i + 2] = r * (1.16 * h + 1.16);
  }
  return { ...mesh, positions, faceSmooth: mesh.faces.map(() => true) };
}

/** Points of a line from a to b that is longer than the way by a share `slack`, hanging through. */
function hanging(a: Vec3, b: Vec3, slack: number, n: number): Vec3[] {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const sag = d * Math.sqrt((3 * slack) / 8);
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t - 4 * sag * t * (1 - t),
    ];
  });
}

const SOFT = {
  JELLY: {
    what: 'wobbles and gives a lot',
    p: { soft: 4, squash: 0.6, weight: 4, damping: 0.05 },
  },
  RUBBER: {
    what: 'a rubber ball or tyre: gives a little, bounces',
    p: { soft: 9, squash: 0.35, weight: 6, damping: 0.04 },
  },
  CUSHION: {
    what: 'is pressed in and comes back slowly',
    p: { soft: 3.5, squash: 0.7, weight: 1.5, damping: 0.75 },
  },
  BALLOON: {
    what: 'light and tight, sinks slowly and hops',
    p: { soft: 6, squash: 0.35, weight: 0.05, damping: 0.35, gravity: 0.12 },
  },
} as const satisfies Record<string, { what: string; p: Partial<ClothParams> }>;
type SoftKind = keyof typeof SOFT;
const SOFT_KINDS = Object.keys(SOFT) as [SoftKind, ...SoftKind[]];

export function registerRopeOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.rope_add',
      label: 'Add Rope',
      description:
        `Adds what hangs on lines and swings: ${KINDS.map((k) => `${k} (${ROPES[k].what})`).join(', ')}. From \`from\` ` +
        'to `to`, or, without `to`, down from `from` with a free end. An end tied to an object or to a hand goes along ' +
        'with it; `load` hangs a thing on the free end: a lantern, a tyre, a sign. The wind of fx.wind moves it. ' +
        'fx.cloth_update changes how it moves, fx.remove takes it away. Returns its id, length and warnings.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        kind: z.enum(KINDS).default('ROPE'),
        name: z.string().min(1).max(100).optional(),
        from: endField.describe(
          'Where it is tied: the upper end, or a bridge’s near end (the middle of its planks)',
        ),
        to: endField.optional().describe('The other end; absent: it hangs free. A bridge needs it'),
        length: z
          .number()
          .min(0.05)
          .max(300)
          .optional()
          .describe(
            'Metres; default: 5 % more than the way from `from` to `to`, 2 with a free end, a balloon 1.2',
          ),
        thickness: z.number().min(0.001).max(2).optional().describe('Metres across'),
        load: z
          .string()
          .optional()
          .describe(
            'Object whose copy hangs on the free end, held at the middle of its top (it is hidden itself)',
          ),
        load_kg: z.number().min(0.001).max(10_000).optional().describe('How heavy the load is (default 2)'),
        swing: z
          .number()
          .min(-120)
          .max(120)
          .default(0)
          .describe('Degrees it is let go from out of the plumb line, at `start`; free ends only'),
        swing_heading: z.number().default(0).describe('Direction of that swing, degrees from +X towards +Y'),
        width: z.number().min(0.3).max(20).default(1.1).describe('BRIDGE: metres between its ropes'),
        rail: z.number().min(0).max(5).default(0.95).describe('BRIDGE: height of the hand ropes; 0: none'),
        plank: z.number().min(0.05).max(2).default(0.24).describe('BRIDGE: depth of a plank (m)'),
        touches: z.array(z.string()).max(20).default([]).describe('Objects it lies on or hangs against'),
        floor: z.number().nullable().optional().describe('Height of a floor it lies on (world z)'),
        color: vec3.optional().describe('Scene-linear rgb; of a balloon: the balloon'),
        wind: z.number().min(0).max(5).default(1).describe('How much of the wind it catches'),
        start: z
          .number()
          .nullable()
          .default(null)
          .describe('Frame it starts at (default: the first of the scene)'),
        set: setField,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const kind = ROPES[p.kind];
        const warnings: string[] = [];
        const frame = p.start ?? doc.getScene().frame_start;
        const a = tie(doc, p.from, frame, 'from');
        const b = p.to ? tie(doc, p.to, frame, 'to') : null;
        const bridge = p.kind === 'BRIDGE';
        const up = p.kind === 'BALLOON';
        if (bridge && !b) throw new OperatorError('A BRIDGE needs `to`: its far end', 'INVALID_PARAMS');
        if (b && (p.load || up))
          throw new OperatorError('What hangs on it needs a free end: leave `to` out', 'INVALID_PARAMS');
        if (p.load && up) throw new OperatorError('A BALLOON is a load already', 'INVALID_PARAMS');
        const radius = (p.thickness ?? kind.thickness) / 2;
        const way = b && Math.hypot(...[0, 1, 2].map((k) => b.place[k] - a.place[k]));
        if (way !== null && way < 0.02)
          throw new OperatorError('`from` and `to` are at the same place', 'INVALID_PARAMS');
        const length = p.length ?? (way ? way * (bridge ? 1.02 : 1.05) : up ? 1.2 : 2);
        if (way && length < way)
          throw new OperatorError(
            `It is ${length} m long, but its ends are ${way.toFixed(2)} m apart: give a larger \`length\``,
            'INVALID_PARAMS',
          );
        const n = Math.round(Math.min(56, Math.max(8, length / 0.09)));
        const slack = way ? length / way - 1 : 0;

        // its lines at rest, from `from`
        const zero: Vec3 = [0, 0, 0];
        const lines: Vec3[][] = [];
        if (b) {
          const e = [0, 1, 2].map((k) => b.place[k] - a.place[k]) as Vec3;
          if (bridge) {
            const l = Math.hypot(e[0], e[1]) || 1;
            const side = [(-e[1] / l) * (p.width / 2), (e[0] / l) * (p.width / 2)];
            const at = (s: number, h: number): Vec3[] =>
              hanging(
                [side[0] * s, side[1] * s, h],
                [e[0] + side[0] * s, e[1] + side[1] * s, e[2] + h],
                slack,
                n,
              );
            lines.push(at(1, 0), at(-1, 0));
            if (p.rail > 0) lines.push(at(1, p.rail), at(-1, p.rail));
          } else lines.push(hanging(zero, e, slack, n));
        } else {
          const t = (p.swing * Math.PI) / 180;
          const h = (p.swing_heading * Math.PI) / 180;
          const d: Vec3 = [Math.sin(t) * Math.cos(h), Math.sin(t) * Math.sin(h), (up ? 1 : -1) * Math.cos(t)];
          lines.push(Array.from({ length: n }, (_, i) => d.map((v) => (v * length * i) / (n - 1)) as Vec3));
        }
        const positions = lines.flat(2);
        const looseEdges: number[] = [];
        lines.forEach((_, k) => {
          for (let i = 0; i + 1 < n; i++) looseEdges.push(k * n + i, k * n + i + 1);
        });
        if (bridge)
          for (let i = 1; i + 1 < n; i++) {
            looseEdges.push(i, n + i);
            if (lines.length > 2 && i % 3 === 0) looseEdges.push(i, 2 * n + i, n + i, 3 * n + i);
          }
        const held = positions.length / 3;
        const pins = Array.from({ length: held }, (_, i) => (i % n === 0 || (b && i % n === n - 1) ? 1 : 0));
        // what is tied to something goes along with it
        const follow: ClothParams['follow'] = [];
        lines.forEach((l, k) => {
          for (const [end, i] of [
            [a, 0],
            [b, n - 1],
          ] as const) {
            if (!end?.follow) continue;
            const off = [0, 1, 2].map((c) => l[i][c] + a.place[c]) as Vec3;
            const fs = new FrameState(doc, frame);
            const { object, bone } = end.follow;
            const m = bone ? fs.boneMatrix(object, bone)!.matrix : fs.world(object)!;
            follow.push({ object, bone, point: k * n + i, at: transformPoint3(invert4(m)!, off) });
          }
        });

        const load = p.load ? loadOf(doc, p.load) : null;
        if (load && !load.plain)
          warnings.push(`'${p.load}' hangs as it is stored, without its modifiers: apply them first`);
        const label =
          p.name ??
          (up ? 'Balloon' : bridge ? 'Hanging Bridge' : `${p.kind[0]}${p.kind.slice(1).toLowerCase()}`);
        const home = homeOf(doc, p.set, {
          at: a.place,
          frame,
          object: a.follow ? doc.getObject(a.follow.object) : null,
        });
        warnings.push(...home.warnings);
        const place = { ...(home.collection && { collection: home.collection }) };
        const colour: Vec3 = p.color && !up ? [...p.color] : up ? [0.6, 0.6, 0.58] : [...kind.color];
        const main = doc.addMaterial({
          name: label,
          base_color: [...colour, 1],
          roughness: p.kind === 'CHAIN' ? 0.45 : 0.9,
          metallic: p.kind === 'CHAIN' ? 0.8 : 0,
        });
        const slots: (string | null)[] = [main];
        if (bridge)
          slots.push(
            doc.addMaterial({ name: `${label} Planks`, base_color: [0.24, 0.15, 0.08, 1], roughness: 0.88 }),
          );
        if (up)
          slots.push(
            doc.addMaterial({
              name: `${label} Skin`,
              base_color: [...(p.color ?? kind.color), 1],
              roughness: 0.22,
              coat_weight: 0.4,
            }),
          );
        if (load) slots.push(...load.materials);
        const data = doc.addMesh(label, createMesh({ positions, looseEdges }));
        doc.setVertexGroups(data, [groupOf(PINS, pins)]);
        const kg = p.load_kg ?? 2;
        const hung = load ? boxArea(load.mesh) : 0;
        const cloth = clothSchema.parse({
          pin: 'GROUP',
          pin_group: PINS,
          stiffness: kind.stiff,
          damping: up ? 0.45 : 0.12,
          line: Math.max(0.002, Math.PI * radius * radius * kind.density * (bridge ? 3 : 1)),
          line_width: bridge ? 0.08 : radius * 2,
          thickness: radius,
          wind: p.wind,
          settle: p.swing ? 0 : 3,
          start: p.start,
          steps: load || p.kind === 'CHAIN' ? 20 : 14,
          colliders: meshesOf(doc, p.touches),
          floor: p.floor ?? null,
          follow,
          loads: up
            ? [{ point: n - 1, kg: -0.03, area: 0.05 }]
            : load
              ? [{ point: n - 1, kg, area: hung }]
              : [],
        });
        const rope: RopeParams = ropeSchema.parse({
          kind: up ? 'STRING' : p.kind,
          radius,
          points: n,
          planks: Math.min(300, Math.round(length / (p.plank * 1.12))),
          plank: p.plank,
        });
        const id = doc.addObject({
          type: 'MESH',
          name: label,
          data,
          location: a.place,
          ...place,
          material_slots: slots,
          modifiers: [modifier('CLOTH', 'Cloth', cloth)],
          custom_props: { [CLOTH_PROP]: p.kind, ...(load && { [TAKEN_PROP]: load.ids.join(' ') }) },
        });
        if (load || up) {
          const mesh = load?.mesh ?? balloonMesh(0.15);
          rope.load = doc.addObject({
            type: 'MESH',
            name: `${label} Load`,
            data: doc.addMesh(`${label} Load`, mesh),
            ...place,
            material_slots: slots.slice(1),
            hide_viewport: true,
            hide_render: true,
            hide_select: true,
            custom_props: { [CLOTH_PART_PROP]: id },
          });
          for (const x of load?.ids ?? []) doc.updateObject(x, { hide_viewport: true, hide_render: true });
        }
        doc.updateObject(id, {
          modifiers: [...doc.getObject(id)!.modifiers, modifier('ROPE', 'Rope', rope)],
        });
        setSelection(ctx, [id], id);
        const set = setAround(doc, doc.getObject(id)!.collection);
        return {
          rope: id,
          name: doc.getObject(id)!.name,
          kind: p.kind,
          length: Math.round(length * 100) / 100,
          sag: way ? Math.round(way * Math.sqrt((3 * slack) / 8) * 100) / 100 : null,
          tied_to: [a, b].flatMap((e) => (e?.follow ? [doc.getObject(e.follow.object)!.name] : [])),
          set: set && (doc.getCollection(set)?.name ?? null),
          in_wind: sceneAir(doc) !== null,
          warnings,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.soft_add',
      label: 'Make Soft',
      description:
        'Makes a mesh object soft: it is pressed flat where it lands, wobbles and goes back to its shape. ' +
        `${SOFT_KINDS.map((k) => `${k}: ${SOFT[k].what}`).join('; ')}. Until \`start\` it is where its animation has it; ` +
        'then it is let go with the speed it had: it falls, bounces and rolls. With `held` it stays where it is moved ' +
        'by hand and only wobbles: a jelly on a plate, a soft hat, an aerial. The same at every frame, whichever is ' +
        'asked for first. fx.cloth_update changes it, fx.remove makes it hard again. Returns its id and warnings.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        object: z.string().describe('The mesh object'),
        kind: z.enum(SOFT_KINDS).default('JELLY'),
        held: z
          .enum(['NONE', ...PIN_PLACES.filter((x) => x !== 'NONE')])
          .default('NONE')
          .describe('Side that goes where the object is moved to (BOTTOM: stands on it); NONE: falls freely'),
        held_share: z
          .number()
          .min(0.01)
          .max(0.9)
          .default(0.12)
          .describe('How much of its height that side is'),
        start: z
          .number()
          .nullable()
          .default(null)
          .describe('Frame it is let go at (default: the first of the scene)'),
        wobble: z
          .number()
          .min(0.5)
          .max(25)
          .optional()
          .describe('How often a second it swings to and fro: 2 slow and very soft, 10 hard'),
        squash: z.number().min(0).max(0.95).optional().describe('How far it is pressed flat and drawn long'),
        weight: z.number().min(0.01).max(20).optional().describe('kg for a square metre of its surface'),
        gravity: z
          .number()
          .min(-2)
          .max(2)
          .optional()
          .describe('Share of the scene’s gravity; below 0 it rises'),
        floor: z
          .number()
          .nullable()
          .optional()
          .describe('Height of the floor (world z); default: the ground of its set, or 0; null: none'),
        touches: z.array(z.string()).max(20).default([]).describe('Objects it falls on and is pushed by'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = objectOf(doc, p.object);
        if (o.type !== 'MESH' || !o.data) throw new OperatorError(`'${o.name}' is no mesh`, 'INVALID_PARAMS');
        if (clothOf(o))
          throw new OperatorError(
            `'${o.name}' is soft or cloth already: fx.cloth_update changes it, fx.remove takes that away`,
            'INVALID_PARAMS',
          );
        const mesh = doc.getMesh(o.data)!;
        const warnings: string[] = [];
        if (mesh.positions.length / 3 < 20)
          warnings.push(`'${o.name}' has few points: it bends as a whole; subdivide it for dents`);
        if (mesh.positions.length / 3 > 6000)
          warnings.push(
            `'${o.name}' has many points: every frame takes long; a coarser mesh with Subdivision after it is faster`,
          );
        const m = doc.worldMatrix(o.id);
        const around = setAround(doc, o.collection);
        const set = around ? readSet(doc, around) : null;
        let low = Infinity;
        for (let i = 0; i < mesh.positions.length; i += 3)
          low = Math.min(
            low,
            m[2] * mesh.positions[i] + m[6] * mesh.positions[i + 1] + m[10] * mesh.positions[i + 2] + m[14],
          );
        const ground = (set && groundHeight(doc, set, m[12], m[13])) ?? 0;
        const floor = p.floor === undefined ? (ground < low + 0.02 ? ground : null) : p.floor;
        if (p.floor === undefined && floor === null && p.held === 'NONE' && !p.touches.length)
          warnings.push(
            `'${o.name}' starts below the ground and falls without end: give \`floor\` or \`touches\``,
          );
        const params = clothSchema.parse({
          ...SOFT[p.kind].p,
          pin: p.held === 'NONE' ? 'NONE' : p.held,
          pin_share: p.held_share,
          settle: 0,
          thickness: 0.006,
          friction: 0.7,
          wind: p.kind === 'BALLOON' ? 1 : 0.2,
          floor,
          colliders: meshesOf(doc, p.touches).filter((x) => x !== o.id),
          start: p.start,
          ...(p.wobble !== undefined && { soft: p.wobble }),
          ...(p.squash !== undefined && { squash: p.squash }),
          ...(p.weight !== undefined && { weight: p.weight }),
          ...(p.gravity !== undefined && { gravity: p.gravity }),
        });
        const list = [...o.modifiers];
        const late = list.findIndex((x) => ['SUBSURF', 'SOLIDIFY', 'BEVEL'].includes(x.type));
        list.splice(late < 0 ? list.length : late, 0, modifier('CLOTH', 'Soft', params));
        doc.updateObject(o.id, {
          modifiers: list,
          custom_props: { ...o.custom_props, [CLOTH_PROP]: 'SOFT' },
        });
        setSelection(ctx, [o.id], o.id);
        return {
          soft: o.id,
          name: o.name,
          kind: p.kind,
          floor,
          points: mesh.positions.length / 3,
          let_go_at: p.held === 'NONE' ? (p.start ?? doc.getScene().frame_start) : null,
          touches: params.colliders.map((x) => doc.getObject(x)!.name),
          warnings,
        };
      },
    }),
  );
}

/** About how much of a mesh the wind meets from the side (m²). */
function boxArea(mesh: MeshData): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  mesh.positions.forEach((v, i) => {
    lo[i % 3] = Math.min(lo[i % 3], v);
    hi[i % 3] = Math.max(hi[i % 3], v);
  });
  const d = [0, 1, 2].map((k) => (hi[k] > lo[k] ? hi[k] - lo[k] : 0));
  return Math.min(1000, 0.7 * d[2] * Math.hypot(d[0], d[1]) * 0.7);
}
