import { z } from 'zod';
import type { StyleMix } from '../desk/characters/gait-styles';
import type { SceneDoc } from '../doc/scene-doc';
import type { Vec3 } from '../math/types';
import { getShots } from '../desk/shots';
import { OperatorError, type OperatorContext } from '../operators/context';
import { suggestNames } from '../operators/params-check';
import { strokeOf } from '../clips/speech';
import { clearSceneFollow } from '../clips/follow-track';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { filmBreakdown } from './breakdown';
import { marksStand, placedByProgram } from './camera-mark';
import { layMarksAgain } from './camera-marks';
import {
  directedAs,
  checkPauses,
  directionsOf,
  directSchema,
  givePauses,
  MAX_DIRECTIONS,
  partNamed,
  readDirections,
  sceneNamed,
  setSceneInfo,
} from './direction-operators';
import type { SceneDirection } from '../doc/film-types';
import { asList, listed, refs, refuse, sceneNumberParam } from './params';
import { performScene, type PerformedScene } from './perform';
import type { Act } from './perform-stage';
import { faultWords } from './perform-stage';
import type { ScriptScene } from './scenes';
import { keepApproved, settledInScene } from './settled';
import { camerasOfScene } from './stage-shots';
import { facingDeg, sceneCast } from './staging';
import { swingScene } from './swing';

/* The operator that has the people of the script act it (perform.ts, docs/film-editing.md). */

const round = (v: number): number => Math.round(v * 100) / 100;
const point = (p: Readonly<Vec3>): string => `[${p.map(round).join(', ')}]`;

const STANCE_WORDS = {
  stand: 'gets up',
  sit: 'sits down',
  ground: 'sits down on the ground',
  kneel: 'kneels down',
  crouch: 'crouches',
  lie: 'lies down',
} as const;

/** 'old 0.7, sad 0.5'. */
const stylesInShort = (mix: StyleMix): string =>
  Object.entries(mix)
    .map(([s, a]) => `${s} ${round(a)}`)
    .join(', ');

/** So many takes there are of the acting of a scene. */
const TAKES = 3;
const TAKE_WORDS = ['as it is meant', 'smaller and slower', 'bigger and quicker'] as const;

const HAND = { L: 'left', R: 'right' } as const;
/** 'push away on "never" (right, frame 612), slow nod on "sea"'. */
function strokesInWords(a: Extract<Act, { type: 'STROKES' }>): string {
  const all = a.beats.map((b) => {
    const s = strokeOf(b.stroke);
    const where = s?.hands === 'ONE' ? `${HAND[b.hand]} hand, ` : '';
    const at = b.word ? ` on '${b.word}'` : '';
    return `${(s?.label ?? b.stroke).toLowerCase()}${at} (${where}frame ${Math.round(b.at)})`;
  });
  return `${a.listens ? 'listens: ' : ''}${all.join(', ')}`;
}

/** What somebody does in a few words, for a caller who cannot see it. */
function inWords(a: Act): string {
  switch (a.type) {
    case 'WALK': {
      const how = a.clip === 'sneak' ? 'sneaks' : a.gait === 'run' ? 'runs' : 'walks';
      const manner = a.style ? `, ${stylesInShort(a.style)}` : '';
      const speed = a.speed;
      if (a.backwards) return `steps back ${round(a.length)} m to ${point(a.points[a.points.length - 1])}`;
      return `${how} ${round(a.length)} m to ${point(a.points[a.points.length - 1])} (${speed.toFixed(1)} m/s${manner})`;
    }
    case 'CUT':
      return a.shown
        ? `is at ${point(a.at)} from here on (nobody sees the way there)`
        : 'is gone from here on';
    case 'TURN':
      return `turns to ${facingDeg(a.yaw)}°`;
    case 'STANCE':
      return STANCE_WORDS[a.stance];
    case 'CLIP':
      return `${a.clip.replace(/^pose:/, 'pose ')}${a.upper ? ' (arms and head only)' : ''}${a.at ? `, hands at ${a.at.what}` : ''}`;
    case 'TOGETHER':
      return `${a.what.replace(/_/g, ' ')} with ${a.with}`;
    case 'DOOR':
      return `${a.does === 'open' ? 'opens' : 'closes'} ${a.what}`;
    case 'HOLD':
      return `takes ${a.what}${a.let_go === null ? '' : ` and lets go of it at frame ${a.let_go}`}`;
    case 'FLY':
      return `${a.what} ${a.arc ? 'flies' : 'is put'} to ${point(a.at)}`;
    case 'LOOK':
      return a.target.type === 'POINT' && /^(?:away|down|up)$/.test(a.target.what)
        ? `looks ${a.target.what}`
        : `looks at ${a.target.type === 'WHO' ? a.target.who : a.target.what}`;
    case 'FACE':
      return `${a.expression} (${round(a.amount)})`;
    case 'CARRY':
      return `stands and sits ${stylesInShort(a.styles)} from here on`;
    case 'SPEAK':
      return 'speaks';
    case 'STROKES':
      return strokesInWords(a);
  }
}

/** The people of the scenes a call names, or a refusal that says who there is. */
function whoOf(scenes: readonly ScriptScene[], asked: readonly string[]): string[] {
  const names = [...new Set(scenes.flatMap((s) => s.characters))];
  return asked.map((ref) => {
    const key = ref.trim().toUpperCase();
    const hit = names.find((n) => n.toUpperCase() === key);
    if (!hit) {
      const near = suggestNames(ref, names);
      const hint = near.length
        ? `did you mean ${near.map((n) => `'${n}'`).join(' or ')}?`
        : `there are ${listed(names)}`;
      refuse(
        `Nobody in ${scenes.length > 1 ? 'these scenes' : 'this scene'} is called '${ref}'; ${hint}`,
        'NOT_FOUND',
      );
    }
    return hit!;
  });
}

const hasShots = (doc: SceneDoc, s: ScriptScene): boolean =>
  getShots(doc).some((x) => x.enabled && doc.getShotFilm(x.id).scene === s.number);

/** Gives the shots of an acted scene cameras that see where its people are now. */
function filmAgain(ctx: OperatorContext, s: ScriptScene, how: 'AUTO' | 'AGAIN' | 'KEEP') {
  const { doc } = ctx;
  const mine = getShots(doc).filter((x) => x.enabled && doc.getShotFilm(x.id).scene === s.number);
  // a camera with marks goes through them again, where its people are now
  const marked = mine.filter((x) => x.camera && doc.getShotFilm(x.id).camera_marks?.marks.length);
  const planned = mine.filter((x) => x.camera && doc.getShotFilm(x.id).plan && !marked.includes(x));
  const free =
    how === 'KEEP' ? [] : how === 'AGAIN' ? planned : planned.filter((x) => placedByProgram(doc, x));
  const done = free.length
    ? camerasOfScene(
        ctx,
        s,
        free.map((x) => x.id),
      ).solved
    : [];
  const placed = new Set(done.map((x) => x.id));
  const approved = doc.approvedShots();
  for (const x of how === 'KEEP' ? [] : marked) {
    if (approved.has(x.id) || (how === 'AUTO' && !marksStand(doc, x))) continue;
    try {
      for (const why of layMarksAgain(doc, x).warnings) ctx.report('WARNING', `Shot ${x.name}: ${why}`);
      placed.add(x.id);
    } catch (e) {
      if (!(e instanceof OperatorError)) throw e;
      ctx.report('WARNING', `The camera of shot ${x.name} stays as it is: ${e.message}`);
    }
  }
  return {
    placed: mine.filter((x) => placed.has(x.id)).map((x) => x.name),
    kept: mine.filter((x) => x.camera && !placed.has(x.id)).map((x) => x.name),
    blocked: done.filter((x) => x.blocked).map((x) => x.name),
  };
}

/** What film.perform is asked for, with its defaults. */
interface ActOrder {
  scene?: string | string[];
  who?: string | string[];
  replace: boolean;
  cameras: 'AUTO' | 'AGAIN' | 'KEEP';
  swing: boolean;
  apply: boolean;
  takes?: number;
}

/** Has the people of scenes act them, after they were directed (`direct`, by scene). */
function actScenes(
  ctx: OperatorContext,
  p: ActOrder,
  direct?: ReadonlyMap<string, readonly Omit<SceneDirection, 'id'>[]>,
) {
  const { doc } = ctx;
  const all = filmBreakdown(doc).scenes;
  if (!all.length) refuse('The film has no script yet: film.script_set gives it one', 'POLL_FAILED');
  const wanted = p.scene === undefined ? null : typeof p.scene === 'string' ? [p.scene] : p.scene;
  const scenes = wanted
    ? wanted.map((n) => {
        const hit = all.find((s) => s.number.toUpperCase() === n);
        if (!hit)
          refuse(`The script has no scene ${n}; it has ${listed(all.map((s) => s.number))}`, 'NOT_FOUND');
        return hit!;
      })
    : all;
  const shown = scenes.filter((s) => hasShots(doc, s));
  const without = scenes.filter((s) => !shown.includes(s)).map((s) => s.number);
  const settled = p.apply ? shown.filter((s) => settledInScene(doc, s.number).length > 0) : [];
  if (wanted)
    for (const s of settled)
      keepApproved(doc, settledInScene(doc, s.number), 'PICTURE', 'its people do what they do');
  if (settled.length)
    ctx.report(
      'INFO',
      `Approved, the acting of scene ${listed(settled.map((s) => s.number))} stays as it is`,
    );
  const filmed = shown.filter((s) => !settled.includes(s));
  if (!shown.length)
    refuse(
      `Scene ${listed(without)} ${without.length > 1 ? 'have' : 'has'} no shots yet, which say when what happens: ` +
        'film.shots_from_script makes them',
      'POLL_FAILED',
    );
  if (without.length)
    ctx.report(
      'INFO',
      `Scene ${listed(without)} ${without.length > 1 ? 'have' : 'has'} no shots and nobody acts there yet`,
    );
  const who = p.who === undefined ? undefined : whoOf(filmed, asList(p.who));
  const directions = new Map<string, SceneDirection[]>();
  for (const s of filmed) {
    const had = doc.getFilm().scenes[s.number]?.directions ?? [];
    directions.set(s.number, directedAs(had, direct?.get(s.number) ?? []));
  }
  if (p.apply) {
    for (const s of filmed) checkPauses(doc, s, directions.get(s.number)!);
    for (const s of filmed) {
      if (direct?.has(s.number)) setSceneInfo(doc, s.number, { directions: directions.get(s.number) });
      givePauses(ctx, s);
    }
  }
  /** What swings is made of what everybody does: last, scene by scene. */
  const swings = (s: ScriptScene, acted: PerformedScene) => {
    const ids = new Set(acted.cast.map((c) => c.actor));
    if (!p.swing) {
      clearSceneFollow(doc, s.number, ids);
      return {};
    }
    const r = swingScene(doc, s, { who: ids });
    if (!r) return {};
    return {
      swings: r.swings.map((w) => {
        const widest = w.motion.chains.reduce((a, b) => (b.metres > a.metres ? b : a));
        return {
          who: w.object,
          chains: w.chains.length,
          widest: widest.name,
          tip_cm: Math.round(widest.metres * 100),
        };
      }),
    };
  };
  let acts = 0;
  const missing = new Set<string>();
  const scenesDone = filmed.flatMap((s) => {
    ctx.progress?.(`scene ${s.number}`);
    const r = performScene(doc, s, {
      replace: p.replace,
      who,
      apply: p.apply,
      ...(p.apply ? {} : { directions: directions.get(s.number) }),
    });
    if (!r) return [];
    acts += r.acts.length;
    for (const x of sceneCast(doc, s)) if (!x.actor) missing.add(x.who);
    for (const f of r.faults) ctx.report('WARNING', `Scene ${s.number}: ${faultWords(f)}`);
    if (r.late.length)
      ctx.report(
        'WARNING',
        `Scene ${s.number}: ${listed(r.late.map((l) => `'${l.text}' comes ${l.seconds} s late`))}: what is before it ` +
          'takes longer than its shot gives it; make the shots named in `late` so much longer, or the shots of the ' +
          'scene again (film.shots_from_script with replace: true gives them the time people need), then act it again',
      );
    const cameras = p.apply && r.acts.length ? filmAgain(ctx, s, p.cameras) : null;
    if (cameras?.blocked.length)
      ctx.report('WARNING', `Something stands before what ${listed(cameras.blocked)} should show`);
    const told = {
      ...(direct?.has(s.number) && p.apply ? { directions: directionsOf(doc, s) } : {}),
      ...(p.takes ? { takes: takesOf(doc, s, p.takes, directions.get(s.number)!) } : {}),
    };
    return [{ ...report(doc, s, r, cameras), ...told, ...(p.apply ? swings(s, r) : {}) }];
  });
  if (missing.size)
    ctx.report(
      'WARNING',
      `Nobody plays ${listed([...missing])}: character.create with the name, or film.role with actor`,
    );
  const left = scenesDone.flatMap((s) => s.left_as_they_are.filter((x) => /by hand|already/.test(x.why)));
  if (left.length)
    ctx.report(
      'INFO',
      `${listed([...new Set(left.map((x) => x.who))])} kept what they do (replace: true has them act anew)`,
    );
  return { scenes: scenesDone, acts };
}

const perform = defineOperator({
  id: 'film.perform',
  label: 'Act the Script',
  description:
    'Has the people of script scenes act what the script says, on the frames their shots give it: they walk where it ' +
    'sends them, sit down, get up, turn, take things; look at whoever speaks or moves and at what the script shows; ' +
    'show what they feel; speak with mouth and hands (by the sound of a line when it has one); and stay alive in ' +
    'between. All of it is keys on the characters, to be changed by hand. Last, hair, scarves, coats and tails swing ' +
    'after them, as clips of their own. Needs shots (film.shots_from_script) and ' +
    'characters that play the roles; then places the cameras of the scene again, by where everybody is now. Whoever ' +
    'was animated by hand in a scene keeps that. Tells what nobody could act: key that, or say it in other words.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    scene: z
      .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(500)])
      .optional()
      .describe('Number of the scene, or a list; without it all scenes that have shots'),
    who: refs(
      'Names of the people who act; the others stay as they are. Without it everybody',
      200,
    ).optional(),
    replace: z
      .boolean()
      .default(false)
      .describe('true: also who was animated or changed by hand in these scenes acts anew, and loses that'),
    cameras: z
      .enum(['AUTO', 'AGAIN', 'KEEP'])
      .default('AUTO')
      .describe(
        'AUTO: places those cameras of the scene anew that stand as the program put them; AGAIN: all of its planned ' +
          'shots; KEEP: none',
      ),
    swing: z
      .boolean()
      .default(true)
      .describe(
        'Hair, scarves, coats and tails swing after them, in the wind of the scene (anim.follow_through {scenes}); ' +
          'false: they stay as they are built, and what swung in these scenes is taken out',
      ),
    direct: z
      .array(directSchema)
      .min(1)
      .max(MAX_DIRECTIONS)
      .optional()
      .describe(
        'How they are to play it; kept with the scene, so that acting it anew obeys it (film.direction lists)',
      ),
    takes: z
      .number()
      .int()
      .min(1)
      .max(TAKES)
      .optional()
      .describe(
        'Tells besides how so many takes of each scene differ; film.take_use makes one of them count',
      ),
    apply: z.boolean().default(true).describe('false: only tell what they would do, change nothing'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const only = typeof p.scene === 'string' ? p.scene : undefined;
    const direct = p.direct ? readDirections(filmBreakdown(doc).scenes, p.direct, only) : undefined;
    return actScenes(
      ctx,
      { ...p, scene: p.scene ?? (direct && [...direct.keys()].map((n) => n.toUpperCase())) },
      direct,
    );
  },
});

/** How the takes of a scene differ: what hands and heads do on which word, and where to look at it. */
function takesOf(doc: SceneDoc, s: ScriptScene, n: number, directions: readonly SceneDirection[]) {
  const counts = doc.getFilm().scenes[s.number]?.take ?? 1;
  return Array.from({ length: n }, (_, i) => {
    const r = performScene(doc, s, { replace: true, apply: false, take: i + 1, directions });
    const strokes = (r?.acts ?? []).filter((a) => a.type === 'STROKES' && !a.listens);
    return {
      take: i + 1,
      ...(i + 1 === counts ? { counts: true } : {}),
      is: TAKE_WORDS[i],
      hands: strokes.map((a) => `${a.who}: ${inWords(a)}`),
      frames: strokes.flatMap((a) => (a.type === 'STROKES' ? [Math.round(a.beats[0].at)] : [])).slice(0, 12),
    };
  });
}

function report(
  doc: SceneDoc,
  s: ScriptScene,
  r: PerformedScene,
  cameras: { placed: string[]; kept: string[] } | null,
) {
  return {
    scene: s.number,
    heading: s.heading,
    frame_start: r.start,
    frame_end: r.end,
    acts: r.acts.map((a) => ({
      who: a.who,
      frames: [a.from, a.to],
      does: inWords(a),
      ...(a.text ? { by: a.text } : {}),
    })),
    not_acted: r.not.map((n) => ({ frame: n.frame, by: n.text, why: n.why })),
    late: r.late.map((l) => ({
      frame: l.frame,
      by: l.text,
      seconds: l.seconds,
      shot: getShots(doc).find((x) => x.id === l.shot)?.name ?? l.shot,
    })),
    left_as_they_are: r.left,
    ...(cameras ? { cameras_placed: cameras.placed, cameras_kept: cameras.kept } : {}),
  };
}

const takeUse = defineOperator({
  id: 'film.take_use',
  label: 'Use a Take',
  description:
    'Makes one of three takes of the acting count, of a scene or of one line, and acts the scene with it. Takes differ in ' +
    'what hands and heads do, in energy (2 is smaller, 3 is bigger) and in tempo; directions hold in all of them, and ' +
    'the same take is always the same. film.perform {takes: 3} tells how they differ; film_frames shows the one that ' +
    'counts.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    scene: sceneNumberParam.describe('Number of the scene'),
    line: z
      .union([z.number().int().min(1).max(10_000), z.string().min(1).max(400)])
      .optional()
      .describe('Only this line: its number from 1, or some of its words'),
    take: z.number().int().min(1).max(TAKES).describe('1: as it was first, 2: smaller, 3: bigger'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const s = sceneNamed(doc, p.scene);
    keepApproved(doc, settledInScene(doc, s.number), 'PICTURE', 'its people do what they do');
    if (p.line === undefined) setSceneInfo(doc, s.number, { take: p.take });
    else {
      const line = partNamed(s.number, 'line', p.line, s.lines);
      const had = doc.getFilm().scenes[s.number]?.directions ?? [];
      setSceneInfo(doc, s.number, { directions: directedAs(had, [{ line, take: p.take }]) });
    }
    const order = { scene: p.scene, replace: false, cameras: 'AUTO', swing: true, apply: true } as const;
    return { take: p.take, ...actScenes(ctx, order) };
  },
});

export function registerPerformOperators(reg: OperatorRegistry): void {
  reg.register(perform);
  reg.register(takeUse);
}
