import { z } from 'zod';
import { DeskScene } from '../../desk/layout';
import { requireActor } from '../../desk/characters/rig';
import { getShots } from '../../desk/shots';
import type { SceneDoc } from '../../doc/scene-doc';
import type { SceneHour, ShotData, ShotLight, WorldSettings } from '../../doc/types';
import { createExportRenderDocument } from '../../export/document';
import { filmBreakdown } from '../../film/breakdown';
import { hourOfHeading, missingHour } from '../../film/scene-set';
import { asList, colorParam, listed, refs, refuse, rgb, sceneNumberParam, shotOf } from '../../film/params';
import { keepApproved, settledInScene } from '../../film/settled';
import { pollObjectMode, setSelection } from '../../operators/helpers';
import type { OperatorContext } from '../../operators/context';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { placeWorld, rewrite } from '../change-operators';
import { checkSetParams, findSet } from '../operators';
import { SET_KINDS } from '../plan';
import { SEASONS } from '../planner';
import { listSets, readSet, type SetRecord } from '../write';
import { lightScene, type LitScene } from './auto';
import {
  OWN_HOUR,
  askedOf,
  openSky,
  requestAt,
  writeHour,
  yearOf,
  type HourRequest,
  type HourTarget,
  type YearWish,
} from './hours';
import { ShotLightProbe } from './measure';
import { LIGHT_RIGS, farSide, layRig, turnBetween, type RigSubject } from './rigs';
import { markLit } from './lit';
import { isRigLamp, listRigs, removeRigs, rigOf, writeRig, type RigInfo, type RigRecord } from './rig-write';
import { TIMES_OF_DAY } from './times';

/*
 * The operators of light: rigs round a figure, the light of whole scenes, the lamps of one shot, what the light of a
 * shot is like, and the time of day of a project, a scene or a shot.
 */

const DEG = Math.PI / 180;
const RIG_IDS = Object.keys(LIGHT_RIGS) as [string, ...string[]];
const TIME_IDS = Object.keys(TIMES_OF_DAY) as [string, ...string[]];
const r2 = (v: number): number => Math.round(v * 100) / 100;
const keepLight = (doc: SceneDoc, shots: Iterable<string>): void =>
  keepApproved(doc, shots, 'PICTURE', 'its light stays');

const intensityParam = z.number().min(0).max(20).describe('Factor of the strength of all its lamps');
const warmthParam = z.number().min(-1).max(1).describe('−1 cooler (blue) … 1 warmer (orange)');
const sideParam = z
  .enum(['AUTO', 'LEFT', 'RIGHT'])
  .describe('Side of the picture the key light stands on; AUTO: the cheek that is turned from the camera');
const distanceParam = z
  .number()
  .min(0.2)
  .max(10)
  .describe(
    'Factor of the distances: farther is harder, and falls off less over the set; the face stays as bright',
  );
const onlyParam = z
  .boolean()
  .describe('Its lamps light the figure alone (true) or the set as well (false); default: as the rig has it');

const sceneRefs = z
  .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(500)])
  .transform((v) => [...new Set(Array.isArray(v) ? v : [v])]);

function sceneOf(doc: SceneDoc, number: string): string {
  const { scenes } = doc.getFilm();
  if (!scenes[number])
    refuse(
      `The film has no scene ${number} yet (film.scene makes one). Scenes: ${listed(Object.keys(scenes))}`,
      'NOT_FOUND',
    );
  return number;
}

const shotsOf = (doc: SceneDoc, scene: string): ShotData[] =>
  getShots(doc).filter((s) => s.enabled && doc.getShotFilm(s.id).scene === scene);

function rigNamed(doc: SceneDoc, ref: string): RigRecord {
  const all = listRigs(doc);
  const hit = all.find((r) => r.root === ref || r.name === ref) ?? rigOf(doc, ref);
  return (
    hit ?? refuse(`There is no light rig '${ref}'. Rigs: ${listed(all.map((r) => r.name))}`, 'NOT_FOUND')
  );
}

// ---------------------------------------------------------------- rigs

/** Lays the lamps a rig's record asks for round its figure as it stands at a frame. */
function layFor(doc: SceneDoc, info: RigInfo, frame: number, name: string, into?: RigRecord): RigRecord {
  const desk = new DeskScene(doc);
  const actor = info.subjects[0];
  const s = desk.subject(actor, frame);
  if (!s) return refuse(`'${desk.name(actor)}' cannot be seen at frame ${frame}`, 'FAILED');
  const cam = info.camera ? desk.camera(info.camera, frame) : null;
  const looks = s.face ?? s.facing;
  const subject: RigSubject = {
    face: s.eyes,
    stature: s.stature,
    facing: Math.atan2(looks[1], looks[0]),
    camera: cam ? Math.atan2(cam.position[1] - s.eyes[1], cam.position[0] - s.eyes[0]) : null,
  };
  const space = desk.setSpace(frame);
  const lamps = layRig(LIGHT_RIGS[info.rig].lamps, subject, info, (from, towards, far) => {
    const hit = space?.cast(from, towards, far + 0.3, { minDistance: 0.25 * s.stature });
    return hit ? Math.max(0.3, hit.distance - 0.3) : far;
  });
  return writeRig(
    doc,
    info,
    lamps,
    { name, at: s.eyes, follows: info.follow ? { id: actor, at: desk.origin(actor, frame) } : null },
    into,
  );
}

const describeRig = (doc: SceneDoc, r: RigRecord) => ({
  rig: r.root,
  name: r.name,
  kind: r.info.rig,
  subjects: r.info.subjects.map((id) => doc.getObject(id)?.name ?? id),
  scenes: r.info.scenes,
  shots: r.info.shots.map((id) => getShots(doc).find((s) => s.id === id)?.name ?? id),
  side: r.info.side > 0 ? 'RIGHT' : 'LEFT',
  intensity: r.info.intensity,
  warmth: r.info.warmth,
  distance: r.info.distance,
  follow: r.info.follow,
  lamps: r.lamps.map((l) => ({
    object: l.id,
    key: l.key,
    role: l.role,
    type: l.light.type,
    watts: r2(l.light.energy),
    figure_only: !!l.light.only,
    ...(l.changed ? { changed: true } : {}),
  })),
});

const freeName = (doc: SceneDoc, base: string): string => {
  const names = new Set(doc.listObjects().map((o) => o.name));
  for (let i = 1; ; i++) if (!names.has(i > 1 ? `${base} ${i}` : base)) return i > 1 ? `${base} ${i}` : base;
};

const addSchema = z.object({
  rig: z.enum(RIG_IDS).describe('Which rig; light_rig.describe lists them with what they are for'),
  subject: z.string().min(1).max(200).describe('The character it lights (name or id)'),
  shot: refs(
    'The shots it burns in (names or ids); the sides are chosen for the camera of the first',
  ).optional(),
  scene: sceneRefs
    .optional()
    .describe('The film scenes it burns in, by number. Without shot and scene it burns everywhere'),
  camera: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Camera (name or id) the sides are chosen for; default: that of the shot, else of the scene'),
  frame: z
    .number()
    .int()
    .optional()
    .describe('Frame at which it is laid; default: middle of the shot, else now'),
  side: sideParam.default('AUTO'),
  intensity: intensityParam.default(1),
  warmth: warmthParam.default(0),
  distance: distanceParam.default(1),
  figure_only: onlyParam.optional(),
  follow: z.boolean().default(true).describe('Its lamps go along with the figure'),
  name: z.string().min(1).max(100).optional().describe('Name of the rig; default: figure and rig'),
});

function cameraNamed(doc: SceneDoc, ref: string): string {
  const all = doc.listObjects().filter((o) => o.type === 'CAMERA');
  const hit = all.find((o) => o.id === ref) ?? all.find((o) => o.name === ref);
  return (
    hit?.id ?? refuse(`There is no camera '${ref}'. Cameras: ${listed(all.map((o) => o.name))}`, 'NOT_FOUND')
  );
}

const sideFor = (doc: SceneDoc, actor: string, camera: string | null, frame: number): 1 | -1 => {
  const desk = new DeskScene(doc);
  const s = desk.subject(actor, frame);
  const cam = camera ? desk.camera(camera, frame) : null;
  if (!s || !cam) return -1;
  const looks = s.face ?? s.facing;
  return farSide(
    Math.atan2(looks[1], looks[0]),
    Math.atan2(cam.position[1] - s.eyes[1], cam.position[0] - s.eyes[0]),
  );
};

const middleOf = (s: ShotData): number => Math.round((s.frame_start + s.frame_end) / 2);

const addOp = defineOperator({
  id: 'light_rig.add',
  label: 'Add Light Rig',
  description:
    'Light a character with a whole rig of lamps in one step: three point, soft portrait, Rembrandt, butterfly, ' +
    'split, rim, silhouette, high and low key, window, candle, campfire, street lamp, moonlight, neon, from below, ' +
    'flashlight, car, stage, under water. Strengths come from the light that arrives: near or far, a face is ' +
    'lit the same. The rig hangs from an empty that goes along with the figure; for shots or scenes it burns ' +
    'in those alone and is hidden elsewhere. Returns {rig, name, kind, subjects, scenes, shots, side, lamps: [{object, ' +
    'key, role, type, watts, figure_only}]}.',
  category: 'Light',
  redoable: true,
  schema: addSchema,
  poll: pollObjectMode,
  execute(ctx, p) {
    const { doc } = ctx;
    const actor = requireActor(doc, p.subject);
    const shots = p.shot ? asList(p.shot).map((s) => shotOf(doc, s)) : [];
    keepLight(
      doc,
      shots.map((s) => s.id),
    );
    const scenes = (p.scene ?? []).map((n) => sceneOf(doc, n));
    const first = shots[0] ?? scenes.flatMap((n) => shotsOf(doc, n))[0];
    const camera = p.camera ? cameraNamed(doc, p.camera) : (first?.camera ?? doc.getScene().camera ?? null);
    const frame = p.frame ?? (first ? middleOf(first) : ctx.state.frame);
    const info: RigInfo = {
      rig: p.rig,
      subjects: [actor.id],
      scenes,
      shots: shots.map((s) => s.id),
      camera,
      side: p.side === 'AUTO' ? sideFor(doc, actor.id, camera, frame) : p.side === 'RIGHT' ? 1 : -1,
      intensity: p.intensity,
      warmth: p.warmth,
      distance: p.distance,
      figure_only: p.figure_only ?? null,
      follow: p.follow,
    };
    const name = freeName(
      doc,
      p.name ?? `${doc.getObject(actor.id)?.name ?? 'Figure'} ${LIGHT_RIGS[p.rig].label}`,
    );
    const made = layFor(doc, info, frame, name);
    setSelection(ctx, [made.root]);
    return describeRig(doc, made);
  },
});

const updateOp = defineOperator({
  id: 'light_rig.update',
  label: 'Update Light Rig',
  description:
    'Change a light rig: another kind, side, strength, warmth, distance, other shots or scenes. Its lamps are laid ' +
    'again round the figure as it stands at `frame`; what was changed on them by hand goes. Returns the rig as ' +
    'light_rig.add does.',
  category: 'Light',
  redoable: true,
  schema: z.object({
    name: z.string().min(1).max(200).describe('The rig: its name, its id or that of one of its lamps'),
    rig: z.enum(RIG_IDS).optional().describe('Another kind of rig'),
    shot: refs('The shots it burns in, in the place of those it had').optional(),
    scene: sceneRefs.optional().describe('The scenes it burns in, in the place of those it had'),
    frame: z
      .number()
      .int()
      .optional()
      .describe('Frame at which it is laid; default: middle of its shot, else now'),
    side: sideParam.optional(),
    intensity: intensityParam.optional(),
    warmth: warmthParam.optional(),
    distance: distanceParam.optional(),
    figure_only: onlyParam.nullable().optional(),
    follow: z.boolean().optional().describe('Its lamps go along with the figure'),
  }),
  poll: pollObjectMode,
  execute(ctx, p) {
    const { doc } = ctx;
    const was = rigNamed(doc, p.name);
    const kind = p.rig ?? was.info.rig;
    if (!LIGHT_RIGS[kind])
      refuse(
        `'${was.name}' was laid by light_rig.auto: run that again with other wishes, change its lamps, or give \`rig\``,
      );
    const shots = p.shot ? asList(p.shot).map((s) => shotOf(doc, s)) : null;
    const scenes = p.scene?.map((n) => sceneOf(doc, n)) ?? null;
    const info: RigInfo = {
      ...was.info,
      rig: kind,
      ...(shots || scenes ? { shots: shots?.map((s) => s.id) ?? [], scenes: scenes ?? [] } : {}),
      ...(shots?.[0]?.camera ? { camera: shots[0].camera } : {}),
      intensity: p.intensity ?? was.info.intensity,
      warmth: p.warmth ?? was.info.warmth,
      distance: p.distance ?? was.info.distance,
      figure_only: p.figure_only === undefined ? was.info.figure_only : p.figure_only,
      follow: p.follow ?? was.info.follow,
    };
    keepLight(doc, [...was.info.shots, ...info.shots]);
    const first =
      getShots(doc).find((s) => info.shots.includes(s.id)) ?? info.scenes.flatMap((n) => shotsOf(doc, n))[0];
    const frame = p.frame ?? (first ? middleOf(first) : ctx.state.frame);
    if (p.side)
      info.side =
        p.side === 'AUTO' ? sideFor(doc, info.subjects[0], info.camera, frame) : p.side === 'RIGHT' ? 1 : -1;
    return describeRig(doc, layFor(doc, info, frame, was.name, was));
  },
});

const removeOp = defineOperator({
  id: 'light_rig.remove',
  label: 'Remove Light Rig',
  description:
    'Remove light rigs with all their lamps: one by name, all of a scene or a shot, or every rig. Returns {removed: ' +
    'names}.',
  category: 'Light',
  redoable: true,
  schema: z.object({
    name: refs('Rigs by name or id').optional(),
    scene: sceneNumberParam.optional().describe('All rigs that burn in this scene or its shots alone'),
    shot: z.string().min(1).max(200).optional().describe('All rigs that burn in this shot alone'),
    all: z.boolean().default(false).describe('Every rig of the project'),
  }),
  poll: pollObjectMode,
  execute(ctx, p) {
    const { doc } = ctx;
    if (!p.name && p.scene === undefined && !p.shot && !p.all)
      refuse('Say which rigs: `name`, `scene`, `shot` or `all`');
    const rigs = listRigs(doc);
    const gone = new Set(p.name ? asList(p.name).map((n) => rigNamed(doc, n).root) : []);
    const within = (scenes: readonly string[], shots: ReadonlySet<string>): void => {
      for (const { root, info } of rigs) {
        const [a, b] = [info.scenes, info.shots];
        if (a.length + b.length && a.every((n) => scenes.includes(n)) && b.every((s) => shots.has(s)))
          gone.add(root);
      }
    };
    if (p.scene !== undefined)
      within(
        [p.scene],
        new Set(
          getShots(doc)
            .filter((s) => doc.getShotFilm(s.id).scene === p.scene)
            .map((s) => s.id),
        ),
      );
    if (p.shot) within([], new Set([shotOf(doc, p.shot).id]));
    const list = rigs.filter((r) => p.all || gone.has(r.root));
    keepLight(
      doc,
      list.flatMap((r) => r.info.shots),
    );
    removeRigs(doc, list);
    // the light laid for a scene goes with its rigs
    const bare = new Set(
      list.flatMap((r) => [...r.info.scenes, ...r.info.shots.map((s) => doc.getShotFilm(s).scene)]),
    );
    for (const n of bare) if (doc.getFilm().scenes[n]?.lit) markLit(doc, n, false);
    return { removed: list.map((r) => r.name) };
  },
});

const describeOp = defineOperator({
  id: 'light_rig.describe',
  label: 'Describe Light Rigs',
  description:
    'What light there is to choose from and what the project has: {catalogue: [{id, label, description}], times: ' +
    '[{id, label, description, light}], rigs: [as light_rig.add returns them]}.',
  category: 'Light',
  redoable: false,
  schema: z.object({
    catalogue: z.boolean().default(true).describe('List the rigs and times of day that can be had'),
  }),
  execute(ctx, p) {
    return {
      ...(p.catalogue
        ? {
            catalogue: Object.values(LIGHT_RIGS).map(({ id, label, description }) => ({
              id,
              label,
              description,
            })),
            times: Object.values(TIMES_OF_DAY).map(({ id, label, description, light }) => ({
              id,
              label,
              description,
              light,
            })),
          }
        : {}),
      rigs: listRigs(ctx.doc).map((r) => describeRig(ctx.doc, r)),
    };
  },
});

// ---------------------------------------------------------------- light for whole scenes

const autoOp = defineOperator({
  id: 'light_rig.auto',
  label: 'Light Scenes',
  description:
    'Light the people of film scenes by itself, as one would begin on a stage. Every shot is looked at in a small ' +
    'picture: what burns there already (sun, moon, windows, lamps) says from which side the light of the scene ' +
    'comes, and that side is kept in all its shots. Faces that are too dark, too hard or too flat get a key, ' +
    'fill, an edge against the background and a light in the eyes, as much as they lack for the hour and the mood of ' +
    'the scene (film.scene mood). A scene so bright that its colours get pale is exposed less first. The lamps light their figure alone, go along with it, cannot be seen and ' +
    'burn in their shots only. Run it again after changes of staging, cameras or the hour: it replaces its own ' +
    'lamps and keeps rigs whose lamps somebody has changed. Needs shots with cameras. Returns {scenes: [{scene, hour, ' +
    'room, key_from, light, shots: [{shot, people: [{name, did, before, after, rig}]}], rigs, removed, kept?, exposure?: {stops, picture_pct}}], rigs, hours}.',
  category: 'Light',
  redoable: true,
  schema: z.object({
    scene: sceneRefs.optional().describe('Scenes by number; default: every scene of the film'),
    brightness: z
      .number()
      .min(0.4)
      .max(1.8)
      .default(1)
      .describe('Factor of how bright faces are brought to stand; 1 is usual for the hour'),
    contrast: z
      .number()
      .min(-1)
      .max(1)
      .default(0)
      .describe('−1 soft and flat … 1 deep shadows; the mood of the scene counts besides'),
    replace: z.boolean().default(false).describe('Lay rigs anew too whose lamps somebody has changed'),
    hours: z
      .boolean()
      .default(true)
      .describe(
        'First give scenes the hour of their headings when their set is made for another (set.time_of_day SCRIPT); ' +
          'scenes that have an hour or a sky of their own keep it',
      ),
    exposure: z
      .boolean()
      .default(true)
      .describe(
        'Take the exposure of scenes down that come out pale in bright light (their look, by at most one stop); an ' +
          'exposure somebody has set with look.set stays',
      ),
  }),
  poll: pollObjectMode,
  execute(ctx, p) {
    const { doc } = ctx;
    const shots = getShots(doc).filter((s) => s.enabled && s.camera);
    if (!shots.length)
      refuse('There are no shots with cameras yet: desk.shot_add or film.cover makes them', 'POLL_FAILED');
    const inShots = [...new Set(shots.map((s) => doc.getShotFilm(s.id).scene).filter((n) => n !== ''))];
    if (!inShots.length && !p.scene)
      refuse('No shot belongs to a scene of the film: film.shot {shot, scene} says which', 'POLL_FAILED');
    const settled = inShots.filter((n) => settledInScene(doc, n).length > 0);
    for (const n of p.scene ?? []) keepLight(doc, settledInScene(doc, n));
    if (!p.scene && settled.length)
      ctx.report('INFO', `Approved, the light of scene ${listed(settled)} stays as it is`);
    const numbers =
      p.scene?.map((n) => (inShots.includes(n) ? n : sceneOf(doc, n))) ??
      inShots.filter((n) => !settled.includes(n));
    const hours = p.hours ? hoursBefore(doc, numbers) : [];
    const entry = createExportRenderDocument(doc);
    const scenes: ReturnType<typeof tell>[] = [];
    for (const n of numbers) {
      const lit = lightScene(entry, new DeskScene(doc), n, {
        ...p,
        onProgress: (done, of) => ctx.progress?.(`scene ${n}, shot ${done} of ${of}`),
      });
      if (lit) scenes.push(tell(lit));
      else ctx.report('WARNING', `Scene ${n} has no shots with cameras: there is nothing to light it for`);
    }
    return {
      scenes,
      rigs: scenes.reduce((n, s) => n + s.rigs.length, 0),
      ...(hours.length ? { hours } : {}),
    };
  },
});

/** The hours of the headings for scenes that nobody has given a light yet. */
function hoursBefore(doc: SceneDoc, numbers: readonly string[]): { scene: string; time: string }[] {
  const out: { scene: string; time: string }[] = [];
  for (const s of filmBreakdown(doc).scenes) {
    const time = numbers.includes(s.number) ? missingHour(doc, s) : null;
    if (time && writeHour(doc, { scene: s.number }, { time }, doc.getFilm().scenes[s.number].set!))
      out.push({ scene: s.number, time });
  }
  return out;
}

const compass = (degrees: number): string =>
  ['+X', '+X +Y', '+Y', '−X +Y', '−X', '−X −Y', '−Y', '+X −Y'][((Math.round(degrees / 45) % 8) + 8) % 8];

const percent = (v: number): number => Math.round(v * 100);

const faceOf = (f: { brightness: number; ratio: number } | null) =>
  f ? { face_pct: percent(f.brightness), ratio: Math.round(f.ratio * 10) / 10 } : null;

function tell(s: LitScene) {
  return {
    scene: s.scene,
    hour: s.hour,
    room: s.room,
    key_from: { degrees: s.key_from, towards: compass(s.key_from) },
    light: `The light comes from ${s.source.name}; the key stands towards ${compass(s.key_from)} in every shot.`,
    shots: s.shots.map((q) => ({
      shot: q.name,
      people: q.people.map((w) => ({
        name: w.name,
        did: w.says,
        before: faceOf(w.before),
        after: faceOf(w.after),
        rig: w.rig,
      })),
    })),
    rigs: s.rigs,
    removed: s.removed,
    ...(s.kept.length ? { kept: s.kept } : {}),
    ...(s.exposure
      ? {
          exposure: {
            stops: s.exposure.stops,
            picture_pct: { before: percent(s.exposure.before), after: percent(s.exposure.after) },
          },
        }
      : {}),
  };
}

// ---------------------------------------------------------------- the lamps of one shot

const shotLightOp = defineOperator({
  id: 'light_rig.shot_light',
  label: 'Shot Light',
  description:
    'Turn a lamp off, up, down or into another colour in one shot or scene and leave it as it is elsewhere. Without ' +
    'mute, gain and color the lamp goes back to what it was. Returns {changed: [{target, light, mute?, gain?, color?}]}.',
  category: 'Light',
  redoable: true,
  schema: z.object({
    shot: refs('Shots by name or id').optional(),
    scene: sceneRefs.optional().describe('Scenes by number'),
    light: refs("Lamps by name or id; a rig's name means all its lamps, 'ALL' every lamp but those of rigs"),
    mute: z.boolean().optional().describe('Off (true) or on (false)'),
    gain: z.number().min(0).max(100).optional().describe('Factor of its strength; 1 leaves it as it is'),
    color: colorParam('Its colour here').optional(),
  }),
  poll: pollObjectMode,
  execute(ctx, p) {
    const { doc } = ctx;
    if (!p.shot && !p.scene) refuse('Say where: `shot` or `scene`');
    const lamps = doc.listObjects().filter((o) => o.type === 'LIGHT');
    const ids = new Set(
      asList(p.light).flatMap((ref) => {
        if (ref === 'ALL') return lamps.filter((o) => !isRigLamp(o)).map((o) => o.id);
        const rig = listRigs(doc).find((r) => r.name === ref || r.root === ref);
        if (rig) return rig.lamps.map((l) => l.id);
        const hit = lamps.find((o) => o.id === ref) ?? lamps.find((o) => o.name === ref);
        return hit
          ? [hit.id]
          : refuse(`There is no lamp '${ref}'. Lamps: ${listed(lamps.map((o) => o.name))}`, 'NOT_FOUND');
      }),
    );
    const plain = p.mute === undefined && p.gain === undefined && !p.color;
    const change = (from: Record<string, ShotLight>): Record<string, ShotLight> => {
      const next = { ...from };
      for (const id of ids) {
        const { mute, gain, color, ...own } = next[id] ?? {};
        const now: ShotLight = plain
          ? own
          : {
              ...own,
              ...((p.mute ?? mute) ? { mute: true } : {}),
              ...((p.gain ?? gain ?? 1) !== 1 ? { gain: p.gain ?? gain } : {}),
              ...(p.color ? { color: rgb(p.color) } : color ? { color } : {}),
            };
        if (Object.keys(now).length) next[id] = now;
        else delete next[id];
      }
      return next;
    };
    const targets: string[] = [];
    const shots = (p.shot ? asList(p.shot) : []).map((ref) => shotOf(doc, ref));
    keepLight(
      doc,
      shots.map((s) => s.id),
    );
    for (const s of shots) {
      doc.updateShotFilm(s.id, { lights: change(doc.getShotFilm(s.id).lights) });
      targets.push(s.name);
    }
    for (const n of p.scene ?? []) {
      sceneOf(doc, n);
      const { scenes } = doc.getFilm();
      doc.updateFilm({ scenes: { ...scenes, [n]: { ...scenes[n], lights: change(scenes[n].lights) } } });
      targets.push(`scene ${n}`);
    }
    return {
      changed: targets.flatMap((target) =>
        [...ids].map((id) => ({
          target,
          light: doc.getObject(id)!.name,
          ...(plain ? { back: true } : {}),
          ...(p.mute === undefined ? {} : { mute: p.mute }),
          ...(p.gain === undefined ? {} : { gain: p.gain }),
          ...(p.color ? { color: rgb(p.color) } : {}),
        })),
      ),
    };
  },
});

// ---------------------------------------------------------------- what the light is like

/** Most shots looked at in one call. */
const MOST_SHOTS = 40;

const reportOp = defineOperator({
  id: 'light_rig.report',
  label: 'Report Light',
  description:
    'Measure the light of shots in small pictures and say what to mend: how bright every face stands, its lit side ' +
    'against its dark one, from which side of the picture and which height the light comes, the face against what is ' +
    'behind it, warm or cool. Warnings: a face too dark or burnt out, no difference to the background, flat light, ' +
    'a key that changes sides within a scene. Returns {shots: [{shot, scene, picture_pct, faces: [{name, face_pct, ' +
    'ratio, side, height, from_degrees, background_pct, balance}], warnings}], next_from}.',
  category: 'Light',
  redoable: false,
  schema: z.object({
    shot: refs('Shots by name or id; default: all, from `from` on').optional(),
    scene: sceneNumberParam.optional().describe('All shots of this scene'),
    from: z.number().int().min(0).default(0).describe('Number of the shot to begin with (0 is the first)'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const all = getShots(doc).filter((s) => s.enabled && s.camera);
    const asked = p.shot
      ? asList(p.shot).map((s) => shotOf(doc, s))
      : p.scene === undefined
        ? all
        : all.filter((s) => doc.getShotFilm(s.id).scene === p.scene);
    if (!asked.length) refuse('There are no shots with cameras to look at', 'NOT_FOUND');
    const shots = asked.slice(p.from, p.from + MOST_SHOTS);
    const desk = new DeskScene(doc);
    const entry = createExportRenderDocument(doc);
    const keys = new Map<string, { around: number; shot: string }>();
    const results = shots.map((s) => {
      const scene = doc.getShotFilm(s.id).scene;
      const probe = new ShotLightProbe(entry, s, middleOf(s), desk.actorIds());
      const warnings: string[] = [];
      const faces = probe.faces.map((f) => {
        const l = probe.face(f);
        const from = probe.from(f);
        const name = desk.name(f.actor);
        const around = Math.atan2(from.towards[1], from.towards[0]);
        const pct = Math.round(l.brightness * 100);
        if (l.brightness < 0.17) warnings.push(`${name}'s face is too dark to read (${pct} %)`);
        if (l.brightness > 0.86) warnings.push(`${name}'s face burns out (${pct} %)`);
        if (Math.abs(l.brightness - l.around) < 0.04 && l.ratio < 2)
          warnings.push(
            `${name}'s face is as bright as what is behind it: a rim or another background sets it off`,
          );
        if (l.ratio < 1.25)
          warnings.push(`The light on ${name} is flat: a key from one side gives the face a shape`);
        if (l.ratio > 14) warnings.push(`Half of ${name}'s face is lost in the dark: a little fill shows it`);
        const clear = from.clear > 0.35 && Math.abs(from.towards[2]) < 0.9;
        const id = `${scene} ${f.actor}`;
        const was = keys.get(id);
        if (clear && scene && was && Math.abs(turnBetween(was.around, around)) > 110 * DEG)
          warnings.push(`The key on ${name} comes from the other side than in ${was.shot}`);
        if (clear && !was) keys.set(id, { around, shot: s.name });
        return {
          name,
          face_pct: pct,
          ratio: Math.round(l.ratio * 10) / 10,
          side: l.side > 0.15 ? 'RIGHT' : l.side < -0.15 ? 'LEFT' : 'FRONT',
          height: from.towards[2] > 0.75 ? 'ABOVE' : from.towards[2] < -0.25 ? 'BELOW' : 'LEVEL',
          from_degrees: Math.round(around / DEG),
          background_pct: Math.round(l.around * 100),
          balance: l.warmth > 0.12 ? 'WARM' : l.warmth < -0.12 ? 'COOL' : 'NEUTRAL',
        };
      });
      return {
        shot: s.name,
        scene,
        picture_pct: Math.round(probe.stats().mean * 100),
        faces,
        warnings,
      };
    });
    const next = p.from + shots.length;
    return { shots: results, next_from: next < asked.length ? next : null };
  },
});

// ---------------------------------------------------------------- the time of day

const timeSchema = z.object({
  time: z
    .enum([...TIME_IDS, 'SCRIPT'])
    .optional()
    .describe(
      'The hour or weather; light_rig.describe tells what each is. SCRIPT gives scenes the hour of their headings, ' +
        'wherever that is not the hour of their set. Needed unless `remove`, or season, age, density or dressing ' +
        'change alone',
    ),
  target: z
    .enum(['project', 'scene', 'shot'])
    .optional()
    .describe('What gets it; default: what `id` names, else the project with its sets'),
  id: z
    .union([
      z.string().min(1).max(200),
      z.number().int(),
      z.array(z.union([z.string(), z.number().int()])).max(500),
    ])
    .optional()
    .describe('Number of a scene, name or id of a shot, or a list of them'),
  set: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('The set (collection id or name); default: that of the scene, for a project all its sets'),
  sun_azimuth: z
    .number()
    .min(-360)
    .max(360)
    .optional()
    .describe(
      'Where sun or moon stand in the set (degrees): 0 in front of it, 90 to its right, 180 behind it',
    ),
  sun_elevation: z.number().min(1).max(89).optional().describe('How high it stands (degrees)'),
  mist: z.number().min(0).max(1).optional().describe('Mist besides that of the hour: 0 none … 1 thick'),
  brightness: z.number().min(0.1).max(5).optional().describe('Factor of the light of sun and sky'),
  season: z
    .enum(SEASONS)
    .optional()
    .describe('Scenes and shots: the season there: other leaves and flowers, snow in winter'),
  age: z.number().min(0).max(1).optional().describe('Scenes and shots: 0 new and tidy … 1 old, overgrown'),
  density: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe('Scenes and shots: how much grows, lies and stands about there'),
  dressing: z
    .union([z.boolean(), z.array(z.string().min(1).max(80)).max(60)])
    .optional()
    .describe('Scenes and shots: the layers of set.dress that are there, by name; true all, false none'),
  params: z
    .record(z.string(), z.union([z.number(), z.string(), z.boolean()]))
    .optional()
    .describe('Scenes and shots: parameters of the set’s kind that differ then, such as calmer waves'),
  remove: z
    .boolean()
    .default(false)
    .describe('Take the hour of a scene or shot away: it plays at that of its set'),
});

function timeOfDay(ctx: OperatorContext, p: z.output<typeof timeSchema>) {
  const { doc } = ctx;
  const ids = (p.id === undefined ? [] : Array.isArray(p.id) ? p.id : [p.id]).map(String);
  const { scenes } = doc.getFilm();
  const target =
    p.target ??
    (!ids.length ? 'project' : ids.every((i) => scenes[i.trim().toUpperCase()]) ? 'scene' : 'shot');
  const { season, age, density } = p;
  const year: YearWish = {
    ...(season === undefined ? {} : { season }),
    ...(age === undefined ? {} : { age }),
    ...(density === undefined ? {} : { density }),
    ...(p.dressing === undefined || p.dressing === true ? {} : { dressing: p.dressing || [] }),
  };
  const years = Object.keys(year).length > 0 || p.dressing === true;
  if (!p.time && !p.remove && !years) refuse('Say which `time`, or `remove`');
  const sun = [p.sun_azimuth, p.sun_elevation, p.mist, p.brightness].some((v) => v !== undefined);
  if (!p.time && !p.remove && sun) refuse('Sun, mist and brightness go with a `time`');
  if (p.time === 'SCRIPT') return byScript(ctx, p, ids);
  if (target !== 'project' && !ids.length) refuse(`\`id\` says which ${target}`);
  if (years && target === 'project')
    refuse('season, age, density and dressing are for scenes and shots; set.update changes a set for good');
  const hour: HourRequest | null = p.remove
    ? null
    : {
        ...year,
        time: p.time ?? OWN_HOUR,
        ...(p.sun_azimuth === undefined ? {} : { azimuth: p.sun_azimuth }),
        ...(p.sun_elevation === undefined ? {} : { elevation: p.sun_elevation }),
        ...(p.mist === undefined ? {} : { mist: p.mist }),
        ...(p.brightness === undefined ? {} : { brightness: p.brightness }),
        ...(p.params ? { params: p.params } : {}),
      };
  if (target === 'project') return ofProject(ctx, hour, p.set);
  if (target === 'shot')
    keepLight(
      doc,
      ids.map((ref) => shotOf(doc, ref).id),
    );

  const done = ids.map((ref) => {
    const shot = target === 'shot' ? shotOf(doc, ref) : null;
    const scene = shot ? doc.getShotFilm(shot.id).scene : sceneOf(doc, ref.trim().toUpperCase());
    const own = shot ? doc.getShotFilm(shot.id).sets?.[0] : null;
    const set = p.set ? findSet(doc, p.set).collection : (own ?? scenes[scene]?.set ?? null);
    const record = set ? readSet(doc, set) : null;
    const kind = record && SET_KINDS[record.info.kind];
    if (record && kind?.own_sky && p.time) refuse(`'${record.name}' ${kind.own_sky}`);
    if (hour?.params && record && kind) checkSetParams(record.info.kind, kind.schema, hour.params);
    const at: HourTarget = shot ? { shot: shot.id } : { scene };
    if (years && !record) refuse(`Scene ${scene} plays in no set whose season could change`);
    if (year.dressing) checkLayers(record!, year.dressing);
    const had = (shot ? doc.getShotFilm(shot.id) : doc.getFilm().scenes[scene]).hour;
    const made = writeHour(
      doc,
      at,
      hour && withYear(hour, had, !p.time, p.dressing === true),
      record ? set : null,
    );
    return {
      ...(shot ? { shot: shot.name } : { scene }),
      time: made?.time ?? null,
      ...(made
        ? {
            set: record?.name ?? null,
            changes: { objects: made.shows, lamps: made.lamps, materials: made.materials },
            sun: sunOf(made.world),
          }
        : {}),
    };
  });
  return { target, done };
}

/** An hour over what the scene had: its season stays when only the hour changes, and the other way about. */
function withYear(
  hour: HourRequest,
  had: SceneHour | null | undefined,
  same: boolean,
  all: boolean,
): HourRequest {
  const was = had ? (same ? askedOf(had) : yearOf(had)) : {};
  const out: HourRequest = { ...was, ...hour, time: same ? (had?.time ?? hour.time) : hour.time };
  if (all) delete out.dressing;
  return out;
}

function checkLayers(set: SetRecord, names: readonly string[]): void {
  const there = (set.info.extras?.dress ?? []).filter((d) => !d.scenes).map((d) => d.name);
  const not = names.filter((n) => !there.includes(n));
  if (not.length)
    refuse(
      `'${set.name}' has no layer ${listed(not.map((n) => `'${n}'`))}. Layers: ${there.join(', ') || 'none'}`,
      'NOT_FOUND',
    );
}

const sunOf = (w: Partial<WorldSettings>) => ({
  elevation: Math.round((w.sun_elevation ?? 0) / DEG),
  rotation: Math.round((w.sun_rotation ?? 0) / DEG),
});

/** Every scene at the hour its heading names. */
function byScript(ctx: OperatorContext, p: z.output<typeof timeSchema>, ids: readonly string[]) {
  const { doc } = ctx;
  if (p.target && p.target !== 'scene')
    refuse('SCRIPT is for scenes: headings name the hour of a whole scene');
  const script = filmBreakdown(doc).scenes;
  if (!script.length) refuse('The film has no script whose headings could name an hour', 'POLL_FAILED');
  const asked = ids.map((i) => sceneOf(doc, i.trim().toUpperCase()));
  const done = script
    .filter((s) => doc.getFilm().scenes[s.number]?.set && (!asked.length || asked.includes(s.number)))
    .map((s) => {
      const time = hourOfHeading(doc, s);
      const { set } = doc.getFilm().scenes[s.number];
      const year = yearOf(doc.getFilm().scenes[s.number].hour);
      const hour = time || Object.keys(year).length ? { ...year, time: time ?? OWN_HOUR } : null;
      const made = writeHour(doc, { scene: s.number }, hour, set);
      return { scene: s.number, heading: s.heading, time: made?.time ?? null };
    });
  return { target: 'scene' as const, done };
}

/** An hour for everything: the sets are planned for it, the world of the project gets its sky. */
function ofProject(ctx: OperatorContext, hour: HourRequest | null, only: string | undefined) {
  const { doc } = ctx;
  if (!hour)
    return refuse('Only a scene or a shot has an hour one can take away; a project is given another');
  if (hour.params) refuse('`params` are for scenes and shots; set.update changes a set for good');
  const sets = (only ? [findSet(doc, only)] : listSets(doc)).filter((s) => !SET_KINDS[s.info.kind]?.own_sky);
  let sky: Partial<WorldSettings> | null = null;
  const changed = sets.map((set) => {
    const { request, extras } = requestAt(set, hour);
    const r = rewrite(ctx, set, request, extras);
    const room = r.now.info.world?.environment !== 'SKY';
    const world = doc.getWorld();
    placeWorld(doc, r.now, set);
    // the world of the project is that of a place outside where there is one
    if (sky || room) doc.updateWorld(world);
    if (!room) sky ??= r.now.info.world ?? null;
    return {
      set: set.name,
      objects: r.made.objects.length,
      ...(r.made.kept.length ? { kept: r.made.kept } : {}),
    };
  });
  if (!sky && !only) doc.updateWorld((sky = openSky(TIMES_OF_DAY[hour.time], hour)));
  return { target: 'project' as const, time: hour.time, sets: changed, ...(sky ? { sun: sunOf(sky) } : {}) };
}

const timeOp = defineOperator({
  id: 'set.time_of_day',
  label: 'Time of Day',
  description:
    'Give the project, a scene or a shot an hour or a weather: dawn, sunrise, morning, noon, afternoon, golden hour, ' +
    'sunset, dusk, blue hour, night, full moon, overcast, storm, fog, snow light. Sun, sky, mist and colours change; ' +
    'when it is dark lamps burn, windows are lit, stars and a moon stand in the sky. For scenes and shots the set ' +
    'itself stays as it is: one place serves for a day scene and a night scene, for summer and winter (`season`), ' +
    'for now and years ago (`age`, `density`, `dressing`), and the hour is laid again when the set changes. Lamps and colours that somebody has set by hand are kept. Returns {target, done: [{scene|shot, ' +
    'time, set, changes, sun}]} or, for the project, {target, time, sets, sun}.',
  category: 'Sets',
  redoable: true,
  schema: timeSchema,
  poll: pollObjectMode,
  execute: timeOfDay,
});

/** Registers the operators of light. */
export function registerLight(reg: OperatorRegistry): void {
  for (const op of [addOp, updateOp, removeOp, describeOp, autoOp, shotLightOp, reportOp, timeOp])
    reg.register(op as Parameters<OperatorRegistry['register']>[0]);
}
