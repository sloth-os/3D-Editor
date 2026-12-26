import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { identity4, invert4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import { PALMS, inPalms, isPalm } from '../desk/characters/palm';
import type { Keyframe, ObjectData } from '../doc/types';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import { OperatorError } from '../operators/context';
import { setSelection, vec3 } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { ownScenes } from '../eval/shot-scene';
import { homeOf, keepToScenes, moveHome, sceneField, scenesNamed, setAround, setField } from './home';
import {
  SWARM_FORMS,
  swarmLampKeys,
  swarmLegs,
  swarmOf,
  swarmSchema,
  swarmOrder,
  type SwarmData,
  type SwarmForm,
  type SwarmPoint,
} from './swarm';

/*
 * fx.swarm: a swarm of fireflies, sparks or will-o'-the-wisps that acts (fx/swarm.ts), with lamps that go along
 * with it and light what it passes.
 */

/** Size of each form unless it is given: radius, height (m), and frames from the first light to the last. */
const FORMS: Record<SwarmForm, { radius: number; height: number; after: number; what: string }> = {
  REST: { radius: 3, height: 0.35, after: 30, what: 'they sit in the grass over the ground there' },
  CLOUD: { radius: 1.2, height: 1.4, after: 30, what: 'they hover as a cloud' },
  RING: { radius: 1.1, height: 1.5, after: 30, what: 'they go round it: round somebody' },
  STREAM: { radius: 0.25, height: 0, after: 48, what: 'they pass it: a window, a door, a bend of the way' },
  FILL: { radius: 0.35, height: 0, after: 48, what: 'they fill a ball: a lantern, a lens, cupped hands' },
};

const pointField = z.object({
  frame: z.number().min(-1e6).max(1e6).describe('Frame at which the first one is there'),
  at: vec3
    .optional()
    .describe('Where (world metres); with `object`: metres from it, along the axes of the world'),
  object: z
    .string()
    .optional()
    .describe(
      'Object or character it is at, where that is at `frame` (a character: CLOUD and RING are round its body)',
    ),
  bone: z
    .string()
    .optional()
    .describe(
      'With `object` a character: `palms` in both hands, over them when they are open, `palm.L` and `palm.R` in ' +
        'one; or the bone it is at, e.g. head',
    ),
  form: z
    .enum(SWARM_FORMS)
    .default('CLOUD')
    .describe(
      SWARM_FORMS.map((f) => `${f}: ${FORMS[f].what} (radius ${FORMS[f].radius} m)`).join('; ') + '. ',
    ),
  radius: z.number().min(0).max(1000).optional().describe('Radius of the form (m)'),
  height: z.number().min(0).max(1000).optional().describe('Height of REST, CLOUD and RING (m)'),
  after: z
    .number()
    .min(0)
    .max(1e5)
    .optional()
    .describe(
      'Frames until the last one is there too: more makes a longer ribbon (default: a ribbon of a third of the way)',
    ),
  until: z
    .number()
    .optional()
    .describe('Frame at which the first one flies on (default: in time for the next place, at a calm pace)'),
  glow: z.number().min(0).max(20).optional().describe('Brightness there: 0 out, 1 as `brightness`'),
  wake: z
    .number()
    .optional()
    .describe(
      'Frame at which the first one lights up; dark until then: a firefly out of the night (default: they shine)',
    ),
  wake_over: z.number().min(0).max(1e5).optional().describe('Frames until all have woken (default 72)'),
  turns: z
    .number()
    .min(-100)
    .max(100)
    .optional()
    .describe(
      'Times they wind round `round` on their way here: 3 for a ribbon up a tower; negative: clockwise',
    ),
  round: z
    .union([z.string(), z.tuple([z.number(), z.number()])])
    .optional()
    .describe('With `turns`: upright axis they wind round, an object or [x, y]'),
  turn_radius: z.number().min(0).max(1000).optional().describe('With `turns`: metres from that axis'),
});
type PointInput = z.infer<typeof pointField>;

const looks = {
  count: z
    .number()
    .int()
    .min(1)
    .max(5000)
    .optional()
    .describe('How many (default 300); 1 is a single firefly'),
  color: z
    .tuple([z.number().min(0).max(10), z.number().min(0).max(10), z.number().min(0).max(10)])
    .optional()
    .describe('Scene-linear rgb (default a warm gold [1, 0.46, 0.07])'),
  size: z
    .number()
    .min(0.002)
    .max(2)
    .optional()
    .describe('Half width of a light in metres (default 0.035; 0.1 and more for a picture from far away)'),
  brightness: z.number().min(0).max(200).optional().describe('How strongly each glows (default 6)'),
  width: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe('Half width of the ribbon on its way (m, default 0.3)'),
  wander: z.number().min(0).max(20).optional().describe('Metres each strays by itself (default 0.12)'),
  blink: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('How much each goes on and off while they stay (default 0.6)'),
  pulse: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('Depth of the wave of brightness that runs through all of them (default 0.25)'),
  seed: z.number().int().min(-1e9).max(1e9).optional(),
};

const round = (v: readonly number[], d = 3): number[] => v.map((x) => Math.round(x * 10 ** d) / 10 ** d);

/** Where a point of the way is in the world. */
function placeOf(doc: SceneDoc, p: PointInput): Vec3 {
  if (!p.object) {
    if (p.bone) throw new OperatorError('`bone` needs `object`: the character', 'INVALID_PARAMS');
    if (!p.at)
      throw new OperatorError(
        `The place at frame ${p.frame} is missing: give \`at\` or \`object\``,
        'INVALID_PARAMS',
      );
    return [...p.at];
  }
  const o = doc.resolveObject(p.object);
  if (!o) throw new OperatorError(`There is no object '${p.object}'`, 'NOT_FOUND');
  const fs = new FrameState(doc, p.frame);
  let m = fs.world(o.id);
  if (p.bone && isPalm(p.bone)) {
    const at = inPalms(doc, fs, o.id, p.bone);
    if (!at) throw new OperatorError(`'${o.name}' has no hands`, 'INVALID_PARAMS');
    return at.map((v, k) => v + (p.at?.[k] ?? 0)) as Vec3;
  }
  if (p.bone) {
    const b = o.type === 'ARMATURE' ? fs.boneMatrix(o.id, p.bone) : null;
    if (!b)
      throw new OperatorError(
        `'${o.name}' has no bone '${p.bone}' (somebody’s hands: ${Object.keys(PALMS).join(', ')})`,
        'NOT_FOUND',
      );
    m = b.matrix;
  }
  if (!m) throw new OperatorError(`'${o.name}' has no place at frame ${p.frame}`, 'FAILED');
  // round somebody, not round the feet
  const lift = o.type === 'ARMATURE' && !p.bone && (p.form === 'CLOUD' || p.form === 'RING');
  const [x, y, zz] = p.at ?? [0, 0, lift ? 0.15 + (p.height ?? FORMS[p.form].height) / 2 : 0];
  return [m[12] + x, m[13] + y, m[14] + zz];
}

function axisOf(doc: SceneDoc, p: PointInput): [number, number] | null {
  if (!p.round) return null;
  if (typeof p.round !== 'string') return p.round;
  const o = doc.resolveObject(p.round);
  if (!o) throw new OperatorError(`There is no object '${p.round}'`, 'NOT_FOUND');
  const m = new FrameState(doc, p.frame).world(o.id);
  return m ? [m[12], m[13]] : null;
}

/** The points as a swarm holds them, in the space of its object. */
function pointsOf(
  doc: SceneDoc,
  list: readonly PointInput[],
  root: ObjectData | null,
  fps: number,
): SwarmPoint[] {
  const inv = root ? invert4(doc.worldMatrix(root.id)) : identity4();
  if (!inv) throw new OperatorError(`'${root!.name}' is squeezed flat: it has no space`, 'FAILED');
  const sorted = [...list].sort((a, b) => a.frame - b.frame);
  const at = sorted.map((p) => placeOf(doc, p));
  const lengthTo = (i: number): number =>
    Math.hypot(...[0, 1, 2].map((k) => at[i][k] - at[i - 1][k])) +
    Math.abs(sorted[i].turns ?? 0) * 2 * Math.PI * (sorted[i].turn_radius ?? 2.5);
  const secondsTo = (i: number): number => {
    const far = lengthTo(i);
    const calm = Math.max(0.9, far / (2.2 + 0.25 * far));
    const from = sorted[i - 1];
    const all = (sorted[i].frame - (from.until ?? from.wake ?? from.frame)) / fps;
    return Math.max(0.3, from.until !== undefined || from.form === 'STREAM' ? all : Math.min(all, calm));
  };
  // a ribbon of a third of its way
  const delays = sorted.map((_, i) => {
    if (!i) return 0;
    const speed = lengthTo(i) / secondsTo(i);
    return Math.round(Math.min(96, Math.max(16, (Math.max(5, 0.3 * lengthTo(i)) / speed) * fps)));
  });
  return sorted.map((p, i): SwarmPoint => {
    const d = FORMS[p.form];
    const next = sorted[i + 1];
    const axis = axisOf(doc, p);
    if (p.turns && !i)
      throw new OperatorError(
        'The first place has no way to it: `turns` belongs to a later one',
        'INVALID_PARAMS',
      );
    if (p.turns && !axis)
      throw new OperatorError('`turns` needs `round`: the tower or [x, y] they wind round', 'INVALID_PARAMS');
    let until = p.until ?? null;
    if (next && until === null && p.form !== 'STREAM') {
      // off in time: about 3 m/s, longer ways faster
      const seconds = secondsTo(i + 1);
      const wakes = p.wake === undefined ? p.frame : p.wake;
      until = Math.max(p.frame, Math.min(wakes, next.frame - 8), next.frame - seconds * fps);
    }
    const spun = axis && transformPoint3(inv, [axis[0], axis[1], at[i][2]]);
    return {
      frame: p.frame,
      after: p.after ?? (i ? delays[i] : d.after),
      until: until === null ? null : Math.round(until),
      at: round(transformPoint3(inv, at[i]), 4) as Vec3,
      form: p.form,
      radius: p.radius ?? d.radius,
      height: p.height ?? d.height,
      glow: p.glow ?? 1,
      wake: p.wake ?? null,
      wake_over: p.wake_over ?? 72,
      turns: p.turns ?? 0,
      round: spun ? (round([spun[0], spun[1]], 4) as [number, number]) : null,
      turn_radius: p.turn_radius ?? 2.5,
    };
  });
}

// ---------------------------------------------------------------------------------- lamps

const LAMP = { target_type: 'light', path: 'energy', index: 0 } as const;

function removeLamps(doc: SceneDoc, root: string, ids: readonly string[]): number {
  let n = 0;
  for (const id of ids) {
    const o = doc.getObject(id);
    if (o?.parent !== root) continue;
    doc.removeObjects([id]);
    if (o.data && !doc.getLight(o.data)) doc.removeFCurve(fcurveKey({ ...LAMP, target_id: o.data }));
    n++;
  }
  return n;
}

/** Lamps that go with the swarm, keyed along its way; their ids. The ones `kept` go on as they are: eyes follow them. */
function writeLamps(
  doc: SceneDoc,
  root: ObjectData,
  s: SwarmData,
  lamps: { count: number; watts: number; shadow: boolean },
  fps: number,
  kept: readonly string[],
): string[] {
  const end = doc.getScene().frame_end;
  removeLamps(doc, root.id, kept.slice(lamps.count));
  return Array.from({ length: lamps.count }, (_, k) => {
    const have = k < kept.length ? doc.getObject(kept[k]) : null;
    const data = have?.data ?? doc.addLight({ type: 'POINT', name: `${root.name} Light` });
    doc.updateLight(data, {
      color: s.color.map((c) => c / Math.max(...s.color, 1e-6)) as Vec3,
      shadow_soft_size: Math.max(0.15, Math.min(1.2, 0.25 * s.count ** 0.25)),
      use_shadow: lamps.shadow,
    });
    const called = {
      name: `${root.name} Light${lamps.count > 1 ? ` ${k + 1}` : ''}`,
      collection: root.collection,
    };
    const id = have?.id ?? doc.addObject({ type: 'LIGHT', ...called, data, parent: root.id });
    if (have) doc.updateObject(id, called);
    const keys = swarmLampKeys(s, k, lamps.count, fps, Math.min(end, s.points[0].frame));
    const curve = (value: (q: (typeof keys)[number]) => number): Keyframe[] =>
      keys.map((q) => ({ frame: q.frame, value: Math.round(value(q) * 1e4) / 1e4, interpolation: 'LINEAR' }));
    const base = { extrapolation: 'CONSTANT' as const, mute: false };
    (['x', 'y', 'z'] as const).forEach((a, index) =>
      doc.setFCurve({
        ...base,
        target_type: 'object',
        target_id: id,
        path: 'location',
        index,
        keyframes: curve((q) => q[a]),
      }),
    );
    const watts = lamps.watts / lamps.count;
    doc.setFCurve({ ...base, ...LAMP, target_id: data, keyframes: curve((q) => q.glow * watts) });
    doc.updateLight(data, { energy: keys[keys.length - 1].glow * watts });
    return id;
  });
}

/** Removes a swarm with its lamps. */
export function removeSwarm(doc: SceneDoc, id: string): number {
  const o = doc.getObject(id);
  if (!o?.swarm) return 0;
  const n = removeLamps(doc, id, swarmOf(o)?.lights ?? []);
  doc.removeObjects([id]);
  return n + 1;
}

/** What an agent wants to know of a swarm. */
export function describeSwarm(doc: SceneDoc, o: ObjectData) {
  const s = swarmOf(o)!;
  const fps = doc.getScene().fps || 24;
  const m = doc.worldMatrix(o.id);
  const legs = swarmLegs(s, fps);
  const warnings: string[] = [];
  for (const l of legs)
    if (l.speed > 25)
      warnings.push(
        `Between the frames ${s.points[l.from].until ?? s.points[l.from].frame} and ${s.points[l.to].frame} it flies ` +
          `${Math.round(l.speed)} m/s: an eye hardly follows that; leave earlier (\`until\`) or arrive later`,
      );
  const last = s.points[s.points.length - 1];
  const set = setAround(doc, o.collection);
  return {
    swarm: o.id,
    name: o.name,
    count: s.count,
    set: set && (doc.getCollection(set)?.name ?? null),
    ...(ownScenes(o) && { scenes: ownScenes(o) }),
    way: s.points.map((p, i) => ({
      form: p.form,
      at: round(transformPoint3(m, p.at)),
      radius: p.radius,
      frames: [p.frame, p.frame + p.after],
      ...(p.wake !== null && { wakes: [p.wake, p.wake + p.wake_over] }),
      ...(i > 0 && {
        way_m: round([legs[i - 1].length], 1)[0],
        speed: round([legs[i - 1].speed], 1)[0],
        ribbon_m: round([legs[i - 1].ribbon], 1)[0],
      }),
      ...(i + 1 < s.points.length && { leaves: p.until ?? p.frame }),
    })),
    complete_at: last.frame + last.after,
    lights: s.lights,
    warnings,
  };
}

export function registerSwarmOperator(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.swarm',
      label: 'Swarm of Lights',
      description:
        'A swarm of fireflies (or sparks, spirits, stars) that behaves like one creature: it sleeps in the grass, ' +
        'wakes one light after another, rises round somebody, winds up a tower as a ribbon, streams through a ' +
        'window, fills a lamp, sits in an open hand. `path` lists its places with frames and the form it takes at ' +
        'each; in between it draws together and flies there, those in front first. Lamps go with it and light what ' +
        'it passes. With `swarm` it changes one: what is not given stays. Its way is fixed when it is made: call it ' +
        'again when an `object` of the way has been moved. Returns for each place when it is there, how fast it ' +
        'comes, how long its ribbon is, and warnings. fx.remove takes it away.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        swarm: z.string().optional().describe('A swarm to change (id or name)'),
        name: z.string().min(1).max(100).optional(),
        path: z
          .array(pointField)
          .min(1)
          .max(64)
          .optional()
          .describe('Its places in the order of their frames'),
        ...looks,
        lamps: z
          .number()
          .int()
          .min(0)
          .max(8)
          .optional()
          .describe('Point lights that go with it (default 1, a long ribbon 3; 0: it lights nothing)'),
        watts: z
          .number()
          .min(0)
          .max(1e5)
          .optional()
          .describe(
            'Power of these lamps together when all shine (default by its count: 1 for one, 54 for 300)',
          ),
        shadows: z.boolean().optional().describe('Whether these lamps throw shadows (slower; default false)'),
        set: setField,
        scene: sceneField,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const scenes = scenesNamed(doc, p.scene);
        const old = p.swarm ? doc.resolveObject(p.swarm) : null;
        if (p.swarm && !old?.swarm) {
          const names = doc.listObjects().filter((o) => o.swarm);
          throw new OperatorError(
            `There is no swarm '${p.swarm}' (swarms: ${names.map((o) => `'${o.name}'`).join(', ') || 'none'})`,
            'NOT_FOUND',
          );
        }
        if (!old && !p.path)
          throw new OperatorError(
            'A swarm needs `path`: at least one place with its frame',
            'INVALID_PARAMS',
          );
        const fps = doc.getScene().fps || 24;
        const was = old && swarmOf(old);
        const points = p.path ? swarmOrder(pointsOf(doc, p.path, old, fps)) : was!.points;
        const warnings: string[] = [];
        let id = old?.id;
        if (!id) {
          const first = p.path!.reduce((a, b) => (b.frame < a.frame ? b : a));
          const home = homeOf(doc, p.set, {
            at: placeOf(doc, first),
            frame: first.wake ?? first.frame,
            scenes,
          });
          warnings.push(...home.warnings);
          id = doc.addObject({
            type: 'EMPTY',
            name: p.name ?? (p.count === 1 ? 'Firefly' : 'Fireflies'),
            ...(home.collection && { collection: home.collection }),
            empty_display_type: 'SPHERE',
            empty_display_size: 0.2,
          });
        } else {
          if (p.name) doc.updateObject(id, { name: p.name });
          if (p.set !== undefined) moveHome(doc, id, p.set);
        }
        if (p.scene !== undefined) keepToScenes(doc, id, scenes);
        const root = doc.getObject(id)!;
        const over = Object.fromEntries(
          Object.keys(looks).flatMap((k) => {
            const v = p[k as keyof typeof looks];
            return v === undefined ? [] : [[k, v]];
          }),
        );
        const s = swarmSchema.parse({
          ...was,
          ...over,
          points,
          lights: [],
        });
        const kept = (was?.lights ?? []).filter((x) => doc.getObject(x)?.parent === id);
        const one = kept.length ? doc.getLight(doc.getObject(kept[0])!.data!) : null;
        const longest = Math.max(0, ...swarmLegs(s, fps).map((l) => l.ribbon));
        const count = p.lamps ?? (was ? kept.length : s.count > 20 && longest > 5 ? 3 : 1);
        const watts =
          p.watts ??
          (typeof root.custom_props.swarm_watts === 'number' && p.count === undefined
            ? root.custom_props.swarm_watts
            : s.count ** 0.7);
        const shadow = p.shadows ?? one?.use_shadow ?? false;
        const lights = writeLamps(doc, root, s, { count, watts, shadow }, fps, kept);
        doc.updateObject(id, {
          swarm: { ...s, lights } as unknown as Record<string, unknown>,
          custom_props: { ...root.custom_props, swarm_watts: Math.round(watts * 100) / 100 },
        });
        setSelection(ctx, [id], id);
        const told = describeSwarm(doc, doc.getObject(id)!);
        return { ...told, watts: Math.round(watts * 100) / 100, warnings: [...warnings, ...told.warnings] };
      },
    }),
  );
}
