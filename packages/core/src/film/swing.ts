import type { Vec3 } from '../math/types';
import { parseDataPath } from '../anim/path';
import { chainsOf, FOLLOW_PROP, parseFollow, type FollowChain } from '../clips/follow';
import type { FollowAir, FollowFigure, FollowWind } from '../clips/follow-sim';
import {
  clearSceneFollow,
  followStrips,
  followSwing,
  runThrough,
  staleFollow,
  type FollowStrip,
  type FollowWish,
  type FollowWritten,
  type StaleFollow,
} from '../clips/follow-track';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { WIND_PROP, WIND_YAW_PROP } from '../instancing/sway';
import { readSet } from '../sets/write';
import { filmBreakdown } from './breakdown';
import { isIndoorSet } from './calls';
import { sceneSpan } from './scene-keys';
import type { ScriptScene } from './scenes';
import { sceneCast } from './staging';

/*
 * Hair, scarves, coats and tails of the people of a film swing by themselves: film.perform lets them, scene by
 * scene, once everybody does what they do, in the wind their scene has. What follows here says who and when, and
 * which of it is out of date because somebody changed the movement since (clips/follow-track.ts).
 */

/** How things swing when nobody asks for more. */
export const SWING: FollowWish = { gravity: 0.5, wind: 'SCENE', limit: 45, collide: true };

/** The air outdoors where nobody has made a wind (m/s), and where to (radians). */
const BREEZE = { speed: 1.8, gusts: 0.5, yaw: 0.6 };

/** The speed (m/s) of the wind a set's plants sway in, 0 … 1 (fx.wind has it the other way round). */
const speedOf = (sway: number): number => 15 * Math.pow(Math.min(1, Math.max(0, sway)), 4 / 3);

/** What blows on the people of a script scene; without one: the wind of the whole project. */
export function airOfScene(doc: SceneDoc, scene: Pick<ScriptScene, 'number' | 'int_ext'> | null): FollowAir {
  const blows = doc.listObjects().some((o) => o.custom_props.scene_wind === true && o.force_field);
  if (!scene) return { base: [0, 0, 0], gusts: 0, fields: 'FIELDS' };
  const id = doc.getFilm().scenes[scene.number]?.set;
  const set = id ? readSet(doc, id) : null;
  if (set ? isIndoorSet(set.info) : scene.int_ext === 'INT')
    return { base: [0, 0, 0], gusts: 0, fields: 'NEAR' };
  if (blows) return { base: [0, 0, 0], gusts: 0, fields: 'FIELDS' };
  const props = set ? doc.getObject(set.root)?.custom_props : null;
  const num = (v: unknown, other: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : other;
  const sway = props?.[WIND_PROP];
  const speed = typeof sway === 'number' ? speedOf(sway) : BREEZE.speed;
  const yaw = num(props?.[WIND_YAW_PROP], BREEZE.yaw);
  const base: Vec3 = [speed * Math.cos(yaw), speed * Math.sin(yaw), 0];
  return { base, gusts: BREEZE.gusts, fields: 'FIELDS' };
}

/** Says what blows for a clip as it is now. */
function windNow(doc: SceneDoc, scenes: readonly ScriptScene[]): (s: FollowStrip) => FollowWind {
  const known = new Map<string, FollowAir>();
  return ({ source }) => {
    if (source.wind !== 'SCENE') return source.wind;
    const key = source.scene ?? '';
    let air = known.get(key);
    if (!air) known.set(key, (air = airOfScene(doc, scenes.find((s) => s.number === source.scene) ?? null)));
    return air;
  };
}

/** The chains of a figure that nobody has keyed by hand; null when it has none. */
function figureOf(doc: SceneDoc, o: ObjectData): FollowFigure | null {
  const listed = o.custom_props?.[FOLLOW_PROP];
  const arm = o.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
  if (!arm || typeof listed !== 'string' || !listed.trim()) return null;
  let chains: FollowChain[];
  try {
    chains = chainsOf(o, arm, {}, parseFollow);
  } catch {
    return null;
  }
  const keyed = new Set<string>();
  for (const c of doc.listFCurves(o.id)) {
    if (!c.path.startsWith('pose.bones[') || !c.path.endsWith('.rotation_euler') || c.mute) continue;
    const bone = parseDataPath(c.path)[2];
    if (bone.kind === 'key') keyed.add(bone.key);
  }
  chains = chains.filter((c) => !c.bones.some((b) => keyed.has(b)));
  return chains.length ? { object: o, arm, chains } : null;
}

/** Who of a script scene has something that swings. */
export function swingersOf(doc: SceneDoc, scene: ScriptScene): FollowFigure[] {
  return sceneCast(doc, scene).flatMap(({ actor }) => {
    const o = actor ? doc.getObject(actor) : null;
    return (o && figureOf(doc, o)) ?? [];
  });
}

export interface SceneSwing {
  scene: string;
  from: number;
  to: number;
  swings: FollowWritten[];
}

export interface SwingOptions {
  /** Only these people (objects). */
  who?: ReadonlySet<string>;
  /** How it swings, where that is not as usual. */
  wish?: Partial<FollowWish>;
}

/**
 * Lets everybody in a script scene swing who has something that does, over all of its frames; in pieces. What
 * somebody made by hand for some of the frames stays there. Null: the scene has no shots, or nobody swings in it.
 */
export function* swingSceneSteps(
  doc: SceneDoc,
  scene: ScriptScene,
  o: SwingOptions = {},
): Generator<void, SceneSwing | null> {
  const span = sceneSpan(doc, scene.number);
  if (!span) return null;
  const all = swingersOf(doc, scene);
  const figures = all.filter((f) => !o.who || o.who.has(f.object.id));
  // whoever is no longer in the scene, or has nothing that swings any more, loses what the scene gave them
  const mine = new Set(figures.map((f) => f.object.id));
  const gone = followStrips(doc).filter(
    (s) => s.source.scene === scene.number && !mine.has(s.object.id) && (!o.who || o.who.has(s.object.id)),
  );
  if (gone.length) clearSceneFollow(doc, scene.number, new Set(gone.map((s) => s.object.id)));
  if (!figures.length) return null;
  const leave = new Map<string, [number, number][]>();
  for (const s of followStrips(doc, mine))
    if (s.source.scene === undefined)
      leave.set(s.object.id, [...(leave.get(s.object.id) ?? []), [s.strip.frame_start, s.strip.frame_end]]);
  const beside = sceneCast(doc, scene).flatMap(({ actor }) => {
    const x = actor && !mine.has(actor) ? doc.getObject(actor) : null;
    const arm = x?.type === 'ARMATURE' && x.data ? doc.getArmature(x.data) : null;
    return x && arm ? [{ object: x, arm }] : [];
  });
  const wish: FollowWish = { ...SWING, ...o.wish };
  const wind = wish.wind === 'SCENE' ? airOfScene(doc, scene) : wish.wind;
  const swings = yield* followSwing(
    doc,
    figures,
    { from: span.from, to: span.to, scene: scene.number, leave, beside },
    wish,
    wind,
  );
  return { scene: scene.number, from: span.from, to: span.to, swings };
}

export const swingScene = (doc: SceneDoc, scene: ScriptScene, o?: SwingOptions): SceneSwing | null =>
  runThrough(swingSceneSteps(doc, scene, o));

// ------------------------------------------------------------------ out of date

/** What swings and no longer fits the movement, in pieces. */
export function* staleSwings(
  doc: SceneDoc,
  o: { who?: ReadonlySet<string>; scenes?: readonly string[] } = {},
): Generator<void, StaleFollow[]> {
  const scenes = filmBreakdown(doc).scenes;
  const strips = followStrips(doc, o.who).filter(
    (s) => !o.scenes || (s.source.scene !== undefined && o.scenes.includes(s.source.scene)),
  );
  if (!strips.length) return [];
  const spans = new Map<string, ReturnType<typeof sceneSpan>>();
  const ends = new Map<string, [number, number]>();
  for (const s of strips) {
    const n = s.source.scene;
    if (n === undefined) continue;
    if (!spans.has(n)) spans.set(n, sceneSpan(doc, n));
    const key = `${n}/${s.object.id}`;
    const [a, b] = ends.get(key) ?? [Infinity, -Infinity];
    ends.set(key, [Math.min(a, s.strip.frame_start), Math.max(b, s.strip.frame_end)]);
  }
  /** Whether more of a scene can be seen now, or it lies elsewhere, than what swings in it. */
  const timed = (s: FollowStrip): number | null => {
    const n = s.source.scene;
    if (n === undefined) return null;
    const span = spans.get(n);
    if (!span) return s.strip.frame_start;
    const [a, b] = ends.get(`${n}/${s.object.id}`)!;
    return a > span.seen[0] ? span.from : b < span.seen[1] + 1 ? b : null;
  };
  const out: StaleFollow[] = [];
  const rest: FollowStrip[] = [];
  for (const s of strips) {
    const frame = timed(s);
    if (frame === null) rest.push(s);
    else out.push({ ...s, why: 'TIMED', frame });
  }
  out.push(...(yield* staleFollow(doc, rest, windNow(doc, scenes))));
  return out.sort((a, b) => a.frame - b.frame);
}

/** Who swings in no clip though a scene shows them acting: by scene, with the objects. */
export function withoutSwing(doc: SceneDoc): { scene: string; who: string[] }[] {
  const all = followStrips(doc);
  const mute = new Set(
    doc
      .listObjects()
      .flatMap((o) => (o.nla_tracks?.some((t) => t.mute && t.name === 'Follow-through') ? [o.id] : [])),
  );
  const { scenes } = doc.getFilm();
  return filmBreakdown(doc).scenes.flatMap((scene) => {
    const acted = new Set(scenes[scene.number]?.acting?.parts.map((p) => p.object) ?? []);
    if (!acted.size) return [];
    const span = sceneSpan(doc, scene.number);
    if (!span) return [];
    const who = swingersOf(doc, scene)
      .map((f) => f.object.id)
      .filter((id) => acted.has(id) && !mute.has(id))
      .filter(
        (id) =>
          !all.some(
            (s) => s.object.id === id && s.strip.frame_start <= span.to && s.strip.frame_end >= span.from,
          ),
      );
    return who.length ? [{ scene: scene.number, who }] : [];
  });
}

/**
 * Makes what is out of date anew, as it was asked for, in pieces. `inPlace`: only clips that fit their strips, and
 * nothing but these clips (for a browser that does it by itself, beside what its user can take back).
 */
export function* renewSwings(
  doc: SceneDoc,
  stale: readonly StaleFollow[],
  o: { inPlace?: boolean } = {},
): Generator<void, FollowWritten[]> {
  const scenes = filmBreakdown(doc).scenes;
  const out: FollowWritten[] = [];
  const wind = windNow(doc, scenes);
  const done = new Set<string>();
  const uses = new Map<string, number>();
  for (const x of doc.listObjects())
    for (const t of x.nla_tracks ?? [])
      for (const s of t.strips) uses.set(s.action, (uses.get(s.action) ?? 0) + 1);
  for (const s of stale) {
    const { source } = s;
    const o1 = doc.getObject(s.object.id);
    if (!o1 || (o.inPlace && (s.why !== 'MOVED' || uses.get(s.action.id) !== 1))) continue;
    const scene = scenes.find((x) => x.number === source.scene);
    if (source.scene !== undefined) {
      if (!scene) {
        if (!o.inPlace) clearSceneFollow(doc, source.scene, new Set([o1.id]));
        continue;
      }
      // those who are in a scene together swing together: they stand in each other's way
      const key = `${source.scene}/${JSON.stringify([source.gravity, source.wind, source.limit, source.collide])}`;
      if (done.has(key)) continue;
      done.add(key);
      const who = new Set(stale.filter((x) => x.source.scene === source.scene).map((x) => x.object.id));
      const { gravity, limit, collide } = source;
      const r = yield* swingSceneSteps(doc, scene, {
        who,
        wish: { gravity, limit, collide, wind: source.wind },
      });
      out.push(...(r?.swings ?? []));
      continue;
    }
    const arm = doc.getArmature(o1.data!)!;
    let chains: FollowChain[];
    try {
      chains = chainsOf(o1, arm, source, parseFollow);
    } catch {
      continue;
    }
    const { rig: _r, parents: _p, every: _e, at: _a, scene: _s, ...wish } = source;
    const to = Math.round(s.strip.frame_end) - 1;
    const from = Math.round(s.strip.frame_start);
    if (to <= from || !chains.length) continue;
    out.push(...(yield* followSwing(doc, [{ object: o1, arm, chains }], { from, to }, wish, wind(s))));
  }
  return out;
}

/**
 * Before a film is written: makes what swings and is out of date anew, in a copy of the project that nobody else
 * reads. `pause` is awaited between pieces of some milliseconds. Returns the names of whom it was made anew for.
 */
export async function freshSwings(copy: SceneDoc, pause: () => Promise<void>): Promise<string[]> {
  const run = async <T>(steps: Generator<void, T>): Promise<T> => {
    for (;;) {
      const r = steps.next();
      if (r.done) return r.value;
      await pause();
    }
  };
  const stale = await run(staleSwings(copy));
  if (!stale.length) return [];
  const made = await run(renewSwings(copy, stale));
  return [...new Set(made.map((w) => w.object))];
}

/** What an export says when it made something swing anew. */
export const freshSwingsWarning = (who: readonly string[]): string =>
  `What swings on ${who.join(', ')} was out of date: it was made anew for this film only; ` +
  'anim.follow_through {"outdated": true} does so in the project';
