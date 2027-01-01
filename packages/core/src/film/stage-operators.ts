import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { Vec3 } from '../math/types';
import { ACTOR_POSES, ANIMAL_POSES, HUMAN_POSES } from '../desk/characters/types';
import { isActor } from '../desk/characters';
import { isHumanoidKind } from '../desk/characters/kinds';
import { requireActor } from '../desk/characters/rig';
import { suggestNames } from '../operators/params-check';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { filmBreakdown } from './breakdown';
import { listed, refuse, sceneNumberParam } from './params';
import { keepApproved, settledInScene } from './settled';
import { isSeat, type StageMark } from './stage-marks';
import type { GivenPlace } from './stage-plan';
import { roleActor, thingNamed } from './stage-shots';
import { clearStaging, facingDeg, planStaging, sceneCast, writeStaging, type StagedPlaces } from './staging';
import { stageMarks } from './set-marks';

/* The operator that puts the people of a script scene into its set (staging.ts, docs/film-editing.md). */

const coordinate = z.number().min(-100_000).max(100_000);
const point = z.union([z.tuple([coordinate, coordinate]), z.tuple([coordinate, coordinate, coordinate])]);
const name = z.string().min(1).max(200);

const placeParam = z.strictObject({
  who: name.describe('Name of the character'),
  mark: name.optional().describe('Mark of the set to stand at, or to sit on when it is a seat'),
  at: point.optional().describe('Point [x, y] of the scene, on the ground, or [x, y, z] for the feet (m)'),
  beside: name.optional().describe('Character to stand beside'),
  facing: z
    .union([z.number().min(-3600).max(3600), name, point])
    .optional()
    .describe(
      'Degrees (0 towards −Y, 90 towards +X), or the name of a character, a mark or a thing, or a point, to face',
    ),
  pose: z.enum(ACTOR_POSES).optional().describe('Pose at the beginning; on a seat it is sit or lie'),
  from: z
    .number()
    .min(0)
    .max(3600)
    .optional()
    .describe('Seconds after the beginning of the scene at which they come in; away until then'),
});
type PlaceParam = z.infer<typeof placeParam>;

const same = (a: string, b: string): boolean => a.trim().toUpperCase() === b.trim().toUpperCase();
const hint = (ref: string, names: readonly string[]): string => {
  const near = suggestNames(ref, names);
  return near.length
    ? `did you mean ${near.map((n) => `'${n}'`).join(' or ')}?`
    : `there are ${listed(names)}`;
};

/** The mark a name means: as the set calls it, whatever stands between its words. */
function markOf(marks: readonly StageMark[], ref: string): StageMark {
  const key = (s: string) => s.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const hit = marks.find((m) => m.name === ref) ?? marks.find((m) => key(m.name) === key(ref));
  if (!hit)
    refuse(
      marks.length
        ? `The set has no mark '${ref}'; ${hint(
            ref,
            marks.map((m) => m.name),
          )}`
        : `There is no mark '${ref}': the scene has no set with marks (film.scene with set, set.create makes one); give a point with at`,
      'NOT_FOUND',
    );
  return hit!;
}

/** The names of a scene and of the cast, as the script writes them. */
function whoOf(names: readonly string[], ref: string): string {
  const hit = names.find((n) => same(n, ref));
  if (!hit) refuse(`Nobody is called '${ref}'; ${hint(ref, names)}`, 'NOT_FOUND');
  return hit!;
}

/** What is asked for somebody by hand, its names made out. */
function givenPlace(
  doc: SceneDoc,
  p: PlaceParam,
  o: { names: readonly string[]; marks: readonly StageMark[]; set: string | null; scene: string },
): GivenPlace {
  const who = whoOf(o.names, p.who);
  const places = [p.mark, p.at, p.beside].filter((x) => x !== undefined).length;
  if (places > 1) refuse(`Give ${who} one place: mark, at or beside`);
  const beside = p.beside === undefined ? undefined : whoOf(o.names, p.beside);
  if (beside === who) refuse(`${who} cannot stand beside themselves`);
  const actor = roleActor(doc, who);
  if (p.pose && actor && isActor(doc, actor)) {
    const poses: readonly string[] = isHumanoidKind(requireActor(doc, actor).kind)
      ? HUMAN_POSES
      : ANIMAL_POSES;
    if (!poses.includes(p.pose)) refuse(`${who} has no pose '${p.pose}'; there are ${listed(poses, 60)}`);
  }
  let facing: GivenPlace['facing'];
  if (typeof p.facing === 'number') facing = (p.facing * Math.PI) / 180;
  else if (Array.isArray(p.facing)) facing = [p.facing[0], p.facing[1], p.facing[2] ?? 0];
  else if (typeof p.facing === 'string') {
    const ref = p.facing;
    const name = o.names.find((n) => same(n, ref));
    const mark = o.marks.find((m) => same(m.name.replace(/_/g, ' '), ref.replace(/_/g, ' ')));
    const thing = name || mark ? null : thingNamed(doc, ref, o.set, o.scene);
    if (name) facing = name;
    else if (mark) facing = mark.at;
    else if (thing) {
      const m = doc.worldMatrix(thing);
      facing = [m[12], m[13], m[14]];
    } else refuse(`${who} cannot face '${ref}': no character, mark or thing is called that`, 'NOT_FOUND');
  }
  const at: Vec3 | undefined = p.at && [p.at[0], p.at[1], p.at[2] ?? NaN];
  return {
    who,
    ...(p.mark === undefined ? {} : { mark: markOf(o.marks, p.mark) }),
    ...(at ? { at } : {}),
    ...(beside ? { beside } : {}),
    ...(facing === undefined ? {} : { facing }),
    ...(p.pose ? { pose: p.pose } : {}),
    ...(p.from === undefined ? {} : { from: p.from }),
  };
}

const round = (v: number): number => Math.round(v * 1000) / 1000 || 0;
const rounded = (p: Readonly<Vec3>): Vec3 => [round(p[0]), round(p[1]), round(p[2])];

/** Who stands where in a scene, for the answer of an operator. */
export function stagingReport(doc: SceneDoc, p: StagedPlaces) {
  const names = (id: string): string =>
    doc.getFilm().cast.find((r) => r.actor === id)?.name ?? doc.getObject(id)?.name ?? id;
  const s = doc.getFilm().scenes[p.number]?.staging;
  return {
    places: p.places.map((x) => {
      const now = s?.places.find((y) => y.who === x.who) ?? x;
      return {
        who: x.who,
        actor: doc.getObject(x.actor)?.name ?? null,
        mark: x.mark || null,
        at: rounded(now.at),
        facing_deg: facingDeg(x.yaw),
        pose: x.pose,
        ...(x.floor === null ? {} : { seated: true }),
        ...(x.aboard ? { aboard: doc.getObject(x.aboard)?.name } : {}),
        ...(x.from > 0 ? { comes_in_after_s: x.from } : {}),
        why: x.why,
        ...(x.warning ? { warning: x.warning } : {}),
      };
    }),
    left: p.left.map((x) => ({
      who: x.who,
      why: 'is in the scene already: animated there, or put there by hand',
    })),
    away: (s?.away ?? []).map(names),
    not_cast: p.missing,
  };
}

const stage = defineOperator({
  id: 'film.stage',
  label: 'Stage Scene',
  description:
    'Puts the characters of a script scene into its set: where each stands or sits when the scene begins, whom they ' +
    'face, who is away. By default they go where the action puts them, else together at the mark with the most room. ' +
    'Keyed as a cut before the first shot of the scene, so nothing they do elsewhere changes. The answer lists the ' +
    'marks of the set; apply: false only tells.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    scene: sceneNumberParam.describe('Number of the script scene'),
    places: z
      .array(placeParam)
      .max(200)
      .default([])
      .describe('Places given by hand, one for each character named'),
    mark: name.optional().describe('Mark of the set everybody else gathers at'),
    distance: z.number().min(0.3).max(20).optional().describe('Metres between two who stand together'),
    keep: z
      .boolean()
      .default(true)
      .describe('Who has a place in this scene keeps it; false finds everybody a new one'),
    clear: z
      .boolean()
      .default(false)
      .describe('Forget the places of the scene, with the keys that came from them'),
    apply: z.boolean().default(true).describe('false only tells who would stand where'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const scenes = filmBreakdown(doc).scenes;
    const found = scenes.find((s) => s.number.toUpperCase() === p.scene);
    if (!found)
      refuse(
        scenes.length
          ? `The script has no scene ${p.scene}; its scenes are ${listed(scenes.map((s) => s.number))}`
          : 'The film has no script yet: write one with film.script_set',
        'NOT_FOUND',
      );
    const scene = found!;
    if (p.apply)
      keepApproved(doc, settledInScene(doc, scene.number), 'PICTURE', 'its people stay at their places');
    const film = doc.getFilm();
    if (p.clear) {
      const had = film.scenes[scene.number]?.staging?.places.map((x) => x.who) ?? [];
      if (p.apply && !clearStaging(doc, scene.number))
        ctx.report('INFO', `Nobody has a place in scene ${scene.number}`);
      return { scene: scene.number, heading: scene.heading, cleared: had };
    }
    const names = [
      ...new Set([...scenes.flatMap((s) => s.characters), ...film.cast.map((r) => r.name.toUpperCase())]),
    ];
    const set = film.scenes[scene.number]?.set ?? null;
    const marks = stageMarks(doc, set);
    const given = p.places.map((x) => givenPlace(doc, x, { names, marks, set, scene: scene.number }));
    const twice = given.find((g, i) => given.some((h, j) => j < i && h.who === g.who));
    if (twice) refuse(`${twice.who} is given two places`);
    if (!sceneCast(doc, scene).length && !given.length)
      refuse(`Scene ${scene.number} has nobody in it; name somebody with places`, 'POLL_FAILED');
    const plan = planStaging(doc, scene, {
      given,
      gather: p.mark === undefined ? null : markOf(marks, p.mark),
      distance: p.distance,
      keep: p.keep,
    });
    if (p.apply && plan.places.length) writeStaging(doc, [plan]);
    for (const x of plan.places) if (x.warning) ctx.report('WARNING', `${x.who}: ${x.warning}`);
    if (plan.missing.length)
      ctx.report(
        'WARNING',
        `Nobody plays ${listed(plan.missing)}: desk.actor_add with the name, or film.role with actor`,
      );
    if (!set && !given.length)
      ctx.report(
        'WARNING',
        `Scene ${scene.number} has no set: film.scene with set names the one it plays in`,
      );
    else if (p.apply && !plan.frames)
      ctx.report('INFO', `Scene ${scene.number} has no shots yet: its places are keyed when it has`);
    const taken = (m: StageMark) => plan.places.filter((x) => x.mark === m.name).map((x) => x.who);
    return {
      scene: scene.number,
      heading: scene.heading,
      set: set ? (doc.getCollection(set)?.name ?? null) : null,
      frame: p.apply
        ? (doc.getFilm().scenes[scene.number]?.staging?.frame ?? null)
        : (plan.frames?.frame ?? null),
      first_frame: plan.frames?.start ?? null,
      ...stagingReport(doc, plan),
      marks: plan.marks.map((m) => ({
        name: m.name,
        at: rounded(m.at),
        facing_deg: facingDeg(m.yaw),
        ...(isSeat(m) ? { seat: true } : { room_m: round(m.radius) }),
        ...(m.note ? { note: m.note } : {}),
        ...(taken(m).length ? { taken_by: taken(m) } : {}),
      })),
    };
  },
});

export function registerStageOperators(reg: OperatorRegistry): void {
  reg.register(stage);
}
