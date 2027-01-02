import type { Vec3 } from '../math/types';
import type {
  ActionChannel,
  ActionData,
  ArmatureData,
  FollowSource,
  NlaStripData,
  NlaTrackData,
  ObjectData,
} from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { defaultNlaTrack } from '../doc/film-defaults';
import { FrameState } from '../eval/frame-state';
import { frameInput } from '../eval/frame-input';
import { readBy } from '../eval/reads';
import { formatDataPath, poseBonePath } from '../armature/edit';
import { decodeSamples, encodeSamples } from '../anim/nla';
import { transformPoint3 } from '../math/vec3';
import { newId } from '../util/id';
import { ContentHash } from '../util/content-hash';
import { characterParts } from '../character/parts';
import { plainBone } from '../character/wardrobe';
import { shownOutfit, USUAL_OUTFIT, wornWith } from '../character/worn';
import { getShots } from '../desk/shots';
import { wornIn } from '../eval/shot-scene';
import { chainsOf, parseFollow, type FollowChain } from './follow';
import { followSteps, windOfSim, type FollowFigure, type FollowMotion, type FollowWind } from './follow-sim';
import { rigKind, rigSize, tracksOf } from './action';
import { storeTracks } from './lookup';
import { placeStrip } from './place';

/*
 * What swings is kept as sampled clips on a track of its own on top of the others: one for each scene of the script
 * somebody is in, or for the frames somebody asked for. Each clip knows where the bones were that its chains hang on:
 * when they are elsewhere now, somebody has changed the movement and the clip is out of date. That holds whatever the
 * change was (keys, clips, holds, timing, what the figure stands on), and a change that moves nothing is none.
 */

export const FOLLOW_TRACK = 'Follow-through';
export const FOLLOW_TAG = 'follow_through';

/** What is asked of chains that swing (FollowSource without what is measured). */
export type FollowWish = Omit<FollowSource, 'rig' | 'parents' | 'every' | 'at' | 'scene'>;

/** So often (frames) the movement is looked at for whether it is still the one a clip was made from. */
const EVERY = 5;
/** Farther than this (m, for a grown-up) from where it was, a bone moves in another way. */
const MOVED_M = 0.004;
/** How a speed of the wind counts among these distances. */
const WIND_M = 0.05;
/** A point beside each bone, in its frame: the place of it tells its turn as well. */
const BESIDE: Vec3 = [0.21, 0.37, 0];

/** The clip and how its strip runs when it is one of these. */
export interface FollowStrip {
  object: ObjectData;
  track: NlaTrackData;
  strip: NlaStripData;
  action: ActionData;
  source: FollowSource;
}

/** The strips of swinging things in a document that play, of some objects or of all. */
export function followStrips(doc: SceneDoc, ids?: ReadonlySet<string>): FollowStrip[] {
  const input = frameInput(doc);
  const out: FollowStrip[] = [];
  for (const object of input.raw) {
    if (!object.nla_tracks?.length || (ids && !ids.has(object.id))) continue;
    for (const track of object.nla_tracks) {
      if (track.mute) continue;
      for (const strip of track.strips) {
        const action = strip.mute ? null : input.action(strip.action);
        if (action?.follow) out.push({ object, track, strip, action, source: action.follow });
      }
    }
  }
  return out;
}

const armOf = (doc: SceneDoc, o: ObjectData): ArmatureData | null =>
  o.type === 'ARMATURE' && o.data ? frameInput(doc).armature(o.data) : null;

/** The tracks of a figure without what swings; null when it has none of that. */
function plainTracks(doc: SceneDoc, o: ObjectData): NlaTrackData[] | null {
  const tracks = tracksOf(o);
  const input = frameInput(doc);
  const made = (s: NlaStripData) => input.action(s.action)?.tags?.includes(FOLLOW_TAG) ?? false;
  if (!tracks.some((t) => t.strips.some(made))) return null;
  return tracks.map((t) => ({ ...t, strips: t.strips.filter((s) => !made(s)) }));
}

/** The bones of an armature its chains hang on or go by: where these go, decides how the chains swing. */
function parentsOf(o: ObjectData, arm: ArmatureData, chains: readonly FollowChain[]): string[] {
  const mine = new Set(chains.flatMap((c) => c.bones));
  const out = new Set<string>();
  const parent = new Map(arm.bones.map((b) => [b.name, b.parent]));
  for (const b of mine) {
    const p = parent.get(b) ?? '';
    if (!mine.has(p)) out.add(p);
    for (const c of o.pose?.bones[b]?.constraints ?? [])
      if (c.target === o.id && c.subtarget && parent.has(c.subtarget) && !mine.has(c.subtarget))
        out.add(c.subtarget);
  }
  if (parent.has('hips')) out.add('hips');
  return [...out].sort();
}

/** A mark of each chain as it is built. What the outfit it belongs to is called makes no difference. */
function chainMarks(arm: ArmatureData, chains: readonly FollowChain[]): string[] {
  const at = new Map(arm.bones.map((b) => [b.name, b]));
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  return chains.map((c) =>
    new ContentHash()
      .value([c.stiffness, c.damping, c.limit ?? null])
      .value(
        c.bones.map((name) => {
          const b = at.get(name);
          return [plainBone(name), plainBone(b?.parent ?? ''), b?.head.map(round), b?.tail.map(round)];
        }),
      )
      .digest()
      .slice(0, 12),
  );
}

/** Whether a clip was made for the chains its figure has on in the frames it plays. */
function madeFor(doc: SceneDoc, { object, strip, source }: FollowStrip, arm: ArmatureData): boolean {
  const chains = chainsOf(object, arm, source, parseFollow);
  // (one mark for all of them, as clips had before)
  if (/^[0-9a-f]{32}$/.test(source.rig)) return source.rig === rigMark(arm, chains);
  const off = bonesTakenOff(doc, object.id, strip.frame_start, strip.frame_end);
  const on = chains.filter((c) => !c.bones.every((b) => off.has(b)));
  const made = new Set(source.rig.split(' '));
  return chainMarks(arm, on).every((m) => made.has(m));
}

/**
 * The bones on which only clothes hang that somebody does not have on in some frames of the scene: in the shots there,
 * else in the scene itself.
 */
function bonesTakenOff(doc: SceneDoc, actor: string, from: number, to: number): Set<string> {
  const film = doc.getFilm();
  const shots = getShots(doc).filter((s) => s.frame_start < to && s.frame_end > from);
  const worn = shots.map((s) => wornIn(doc, film, doc.getShotFilm(s.id))[actor] ?? USUAL_OUTFIT);
  if (!worn.length) worn.push(shownOutfit(doc, actor));
  const [on, off] = [new Set<string>(), new Set<string>()];
  for (const id of characterParts(doc, actor).values()) {
    const { data, custom_props } = doc.getObject(id)!;
    const goes = wornWith(custom_props);
    const bones = !goes || goes.some((name) => worn.includes(name)) ? on : off;
    for (const name of data ? doc.vertexGroupNames(data) : []) bones.add(name);
  }
  for (const name of on) off.delete(name);
  return off;
}

/** A mark of all chains together. */
function rigMark(arm: ArmatureData, chains: readonly FollowChain[]): string {
  const mine = new Set(chains.flatMap((c) => c.bones));
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  return new ContentHash()
    .value(chains.map((c) => [c.name, c.bones, c.stiffness, c.damping, c.limit ?? null]))
    .value(
      arm.bones
        .filter((b) => mine.has(b.name))
        .map((b) => [b.name, b.parent, b.head.map(round), b.tail.map(round)]),
    )
    .digest();
}

// ------------------------------------------------------------------ where the parents are

interface Look {
  object: string;
  parents: readonly string[];
  /** Scene frames. */
  frames: readonly number[];
  wind: FollowWind;
}

/** Notes where the parents of a look are, frame by frame as they come. */
class Looking {
  readonly values: Float32Array;
  readonly ids: readonly string[];
  private readonly place: Map<number, number>;
  private readonly wind: ReturnType<typeof windOfSim>;

  constructor(
    doc: SceneDoc,
    private readonly look: Look,
    fps: number,
  ) {
    this.values = new Float32Array(look.frames.length * (look.parents.length + 1) * 3);
    this.place = new Map(look.frames.map((f, i) => [f, i]));
    this.wind = windOfSim(doc, look.wind, fps, true);
    this.ids = [look.object, ...this.wind.ids];
  }

  see(fs: FrameState): void {
    const i = this.place.get(fs.frame);
    if (i === undefined) return;
    const { object, parents } = this.look;
    let p = i * (parents.length + 1) * 3;
    let first: Vec3 | null = null;
    for (const b of parents) {
      const m = b ? fs.boneMatrix(object, b)?.matrix : fs.world(object);
      const v = m ? transformPoint3(m, BESIDE) : ([0, 0, 0] as Vec3);
      first ??= v;
      for (let c = 0; c < 3; c++) this.values[p++] = v[c];
    }
    const blows = this.wind.at(fs)(first ?? [0, 0, 0]);
    for (let c = 0; c < 3; c++) this.values[p++] = blows[c] * WIND_M;
  }
}

/** Where the parents of chains are at some frames, for several figures; in pieces. */
function* looks(doc: SceneDoc, list: readonly Look[]): Generator<void, Float32Array[]> {
  const fps = doc.getScene().fps || 24;
  const all = list.map((l) => new Looking(doc, l, fps));
  const at = new Map<number, number[]>();
  list.forEach((l, k) => l.frames.forEach((f) => at.set(f, [...(at.get(f) ?? []), k])));
  const within = new Map<string, Set<string>>();
  let n = 0;
  for (const [f, here] of [...at].sort((a, b) => a[0] - b[0])) {
    const key = here.join();
    let w = within.get(key);
    if (!w)
      within.set(
        key,
        (w = readBy(
          doc,
          here.flatMap((k) => all[k].ids),
        )),
      );
    const fs = new FrameState(doc, f, null, { within: w });
    for (const k of here) all[k].see(fs);
    if (++n % 8 === 0) yield;
  }
  return all.map((l) => l.values);
}

const sampleFrames = (from: number, to: number, every: number): number[] => {
  const out: number[] = [];
  for (let f = from; f < to; f += every) out.push(f);
  out.push(to);
  return out;
};

/** Runs something that works in pieces to its end. */
export function runThrough<T>(steps: Generator<void, T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Why a clip of something that swings is out of date. */
export interface StaleFollow extends FollowStrip {
  /** MOVED: the figure goes in another way, or the wind does; TIMED: its strip runs in another way; RIG: its chains are others. */
  why: 'MOVED' | 'TIMED' | 'RIG';
  /** Where it shows first (scene frame). */
  frame: number;
}

/** How far a strip moves its clip, null when it plays it in another way than it was made. */
const shiftOf = (s: NlaStripData): number | null =>
  s.scale === 1 &&
  s.repeat <= 1 + 1e-6 &&
  !s.use_reverse &&
  Number.isInteger(s.frame_start - s.action_frame_start)
    ? s.frame_start - s.action_frame_start
    : null;

/** Which of these strips no longer fit the movement of their figures. `wind` says what blows for one of them now. */
export function* staleFollow(
  doc: SceneDoc,
  strips: readonly FollowStrip[],
  wind: (s: FollowStrip) => FollowWind,
): Generator<void, StaleFollow[]> {
  const out: StaleFollow[] = [];
  const same: { s: FollowStrip; kept: number[]; look: Look }[] = [];
  for (const s of strips) {
    const shift = shiftOf(s.strip);
    if (shift === null) {
      out.push({ ...s, why: 'TIMED', frame: s.strip.frame_start });
      continue;
    }
    const arm = armOf(doc, s.object);
    let fits = false;
    try {
      fits = !!arm && madeFor(doc, s, arm);
    } catch {
      // chains that are no longer there
    }
    if (!fits) {
      out.push({ ...s, why: 'RIG', frame: s.strip.frame_start });
      continue;
    }
    const all = sampleFrames(s.action.frame_start, s.action.frame_end - 1, s.source.every);
    const kept = all.flatMap((f, i) =>
      f >= s.strip.action_frame_start - 1e-6 && f <= s.strip.action_frame_end + 1e-6 ? [i] : [],
    );
    same.push({
      s,
      kept,
      look: {
        object: s.object.id,
        parents: s.source.parents,
        frames: kept.map((i) => all[i] + shift),
        wind: wind(s),
      },
    });
  }
  const now = yield* looks(
    doc,
    same.map((x) => x.look),
  );
  same.forEach(({ s, kept, look }, k) => {
    const was = decodeSamples(s.source.at);
    const n = (look.parents.length + 1) * 3;
    const size = Math.max(0.2, rigSize(armOf(doc, s.object)) ?? 1);
    for (const [j, i] of kept.entries()) {
      let far = 0;
      for (let c = 0; c < n; c++) far = Math.max(far, Math.abs(now[k][j * n + c] - was[i * n + c]));
      if (!(far <= MOVED_M * size)) {
        out.push({ ...s, why: 'MOVED', frame: look.frames[j] });
        return;
      }
    }
  });
  return out;
}

// ------------------------------------------------------------------ onto the track

/** Whose clip swings where: from a frame to a frame of the scene. */
export interface FollowSpan {
  from: number;
  to: number;
  /** The script scene: its chains begin settled, and the frames before are of something else. */
  scene?: string;
  /** Frames within that are left as they are, since somebody made something of their own there. */
  leave?: ReadonlyMap<string, readonly [number, number][]>;
  /** Others who are there: what swings bumps into them when they come close. */
  beside?: readonly Omit<FollowFigure, 'chains'>[];
}

export interface FollowWritten {
  object: string;
  motion: FollowMotion;
  chains: readonly FollowChain[];
  track: string;
  strip: string;
  action: string;
  replaced: boolean;
  warnings: string[];
}

const paths = (bones: Iterable<string>): Set<string> =>
  new Set([...bones].map((b) => poseBonePath(b, 'rotation_euler')));

/** The constraints of chains' own bones, which count already in how they swing: a clip switches them off. */
function ownConstraints(o: ObjectData, bones: readonly string[]): string[] {
  return bones.flatMap((b) =>
    (o.pose?.bones[b]?.constraints ?? []).map((c) =>
      formatDataPath([
        { kind: 'prop', name: 'pose' },
        { kind: 'prop', name: 'bones' },
        { kind: 'key', key: b },
        { kind: 'prop', name: 'constraints' },
        { kind: 'key', key: c.name },
        { kind: 'prop', name: 'influence' },
      ]),
    ),
  );
}

/** Less than this (radians) a bone does not turn. */
const STILL = 0.002;

function channelsOf(o: ObjectData, bones: readonly string[], motion: FollowMotion): ActionChannel[] {
  const base = { target: 'OBJECT' as const, extrapolation: 'CONSTANT' as const };
  const held = (path: string, index: number, value: number): ActionChannel => ({
    ...base,
    path,
    index,
    keyframes: [{ frame: 0, value, interpolation: 'CONSTANT' }],
  });
  return [
    ...bones.flatMap((b) => {
      const path = poseBonePath(b, 'rotation_euler');
      const list = motion.rot.get(b)!;
      return [0, 1, 2].map((index): ActionChannel => {
        const values = list.map((e) => e[index]);
        const middle = values.reduce((s, v) => s + v, 0) / values.length;
        if (values.every((v) => Math.abs(v - middle) < STILL)) return held(path, index, middle);
        // once more at the end: between its last frame and what follows, nothing swings back
        return {
          ...base,
          path,
          index,
          keyframes: [],
          samples: encodeSamples([...values, values[values.length - 1]]),
        };
      });
    }),
    ...ownConstraints(o, bones).map((path) => held(path, 0, 0)),
  ];
}

/** Takes the clips of these bones off the frames of a range; what plays beside the range stays. */
function clearFollow(
  doc: SceneDoc,
  o: ObjectData,
  pick: (s: NlaStripData, a: ActionData) => boolean,
  from: number,
  to: number,
): void {
  const gone = new Set<string>();
  const tracks = tracksOf(o).map((t) => ({
    ...t,
    strips: t.strips.flatMap((s) => {
      const a = doc.getAction(s.action);
      if (!a?.tags?.includes(FOLLOW_TAG) || s.frame_end <= from || s.frame_start >= to || !pick(s, a))
        return [s];
      gone.add(s.action);
      const shift = shiftOf(s);
      if (shift === null) return [];
      const parts: NlaStripData[] = [];
      const cut = (id: string, a0: number, a1: number) =>
        parts.push({
          ...s,
          id,
          frame_start: a0,
          frame_end: a1,
          action_frame_start: a0 - shift,
          action_frame_end: a1 - shift,
          blend_in: a0 === s.frame_start ? s.blend_in : 0,
          blend_out: a1 === s.frame_end ? s.blend_out : 0,
        });
      if (s.frame_start < from) cut(s.id, s.frame_start, from);
      if (s.frame_end > to) cut(s.frame_start < from ? newId() : s.id, to, s.frame_end);
      return parts;
    }),
  }));
  if (!gone.size) return;
  storeTracks(
    doc,
    o,
    // a track that is silenced stays so for what comes onto it
    tracks.filter((t) => t.name !== FOLLOW_TRACK || t.mute || t.strips.length > 0),
  );
  const used = new Set(
    doc.listObjects().flatMap((x) => tracksOf(x).flatMap((t) => t.strips.map((s) => s.action))),
  );
  for (const a of gone) if (!used.has(a)) doc.removeAction(a);
}

/** Takes the swing of a script scene off everybody or some of them. */
export function clearSceneFollow(doc: SceneDoc, scene: string, ids?: ReadonlySet<string>): void {
  doc.transact(() => {
    for (const o of doc.listObjects())
      if (o.nla_tracks?.length && (!ids || ids.has(o.id)))
        clearFollow(doc, o, (_s, a) => a.follow?.scene === scene, -Infinity, Infinity);
  });
}

/** What frames of a range are left between others. */
function freeParts(
  from: number,
  to: number,
  leave: readonly (readonly [number, number])[],
): [number, number][] {
  const out: [number, number][] = [];
  let at = from;
  for (const [a, b] of [...leave].sort((x, y) => x[0] - y[0])) {
    if (b <= at || a >= to) continue;
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < to) out.push([at, to]);
  return out;
}

/** Lets the chains of some figures swing over a range and keeps that as their clips; in pieces. */
export function* followSwing(
  doc: SceneDoc,
  figures: readonly FollowFigure[],
  span: FollowSpan,
  wish: FollowWish,
  wind: FollowWind,
): Generator<void, FollowWritten[]> {
  const { from, to, scene } = span;
  const list = figures.map((f) => ({ figure: f, parents: parentsOf(f.object, f.arm, f.chains) }));
  const frames = sampleFrames(from, to, EVERY);
  const fps = doc.getScene().fps || 24;
  const seen = list.map(
    ({ figure, parents }) => new Looking(doc, { object: figure.object.id, parents, frames, wind }, fps),
  );
  const moved = yield* followSteps(
    doc,
    [...figures, ...(span.beside ?? []).map((b) => ({ ...b, chains: [] }))],
    {
      from,
      to,
      gravity: wish.gravity,
      wind,
      limit: (wish.limit * Math.PI) / 180,
      collide: wish.collide,
      settled: scene !== undefined,
    },
    (o) => plainTracks(doc, o),
    (fs) => seen.forEach((l) => l.see(fs)),
  );
  const out: FollowWritten[] = [];
  doc.transact(() => {
    list.forEach(({ figure, parents }, k) => {
      const { object, arm, chains } = figure;
      const motion = moved.get(object.id)!;
      // who is nowhere to be seen in these frames needs none
      if (!motion.seen) return;
      const bones = chains.flatMap((c) => c.bones);
      const source: FollowSource = {
        ...(scene === undefined ? {} : { scene }),
        ...wish,
        rig: [...new Set(chainMarks(arm, chains))].sort().join(' '),
        parents,
        every: EVERY,
        at: encodeSamples(seen[k].values),
      };
      const content = {
        channels: channelsOf(object, bones, motion),
        frame_start: from,
        frame_end: to + 1,
        follow: source,
      };
      out.push({ object: object.name, motion, chains, ...store(doc, object.id, arm, bones, content, span) });
    });
  });
  return out;
}

/** Keeps a clip: in the place of the one there is for the same frames, else as a new one on the track. */
function store(
  doc: SceneDoc,
  id: string,
  arm: ArmatureData,
  bones: readonly string[],
  content: Pick<ActionData, 'channels' | 'frame_start' | 'frame_end' | 'follow'>,
  span: FollowSpan,
): Pick<FollowWritten, 'track' | 'strip' | 'action' | 'replaced' | 'warnings'> {
  const o = doc.getObject(id)!;
  const { from, to, scene } = span;
  const mine = paths(bones);
  const touches = (a: ActionData) => a.channels.some((c) => mine.has(c.path));
  const there = tracksOf(o).flatMap((t) =>
    t.strips.flatMap((strip) => {
      const action = doc.getAction(strip.action);
      const ours = action?.tags?.includes(FOLLOW_TAG) && touches(action);
      return ours && strip.frame_end > from && strip.frame_start < to + 1
        ? [{ t, strip, action: action! }]
        : [];
    }),
  );
  const leave = span.leave?.get(id) ?? [];
  const only = there.length === 1 && !leave.length ? there[0] : null;
  if (only && sameFrames(only.strip, from, to + 1) && only.action.follow?.scene === scene) {
    const names = new Set(only.action.channels.map((c) => c.path));
    const users = doc
      .listObjects()
      .reduce(
        (n, x) =>
          n + tracksOf(x).reduce((m, t) => m + t.strips.filter((s) => s.action === only.action.id).length, 0),
        0,
      );
    const shift = shiftOf(only.strip)!;
    if (users === 1 && mine.size === [...names].filter((p) => p.endsWith('.rotation_euler')).length) {
      // (its strip stays as it is, so that taking back what was done before does not meet it)
      doc.updateAction(only.action.id, {
        ...content,
        frame_start: from - shift,
        frame_end: to + 1 - shift,
      });
      return {
        track: only.t.name,
        strip: only.strip.name,
        action: only.action.name,
        replaced: true,
        warnings: [],
      };
    }
  }
  clearFollow(
    doc,
    o,
    (_s, a) => touches(a) && (scene === undefined || a.follow?.scene === scene),
    from,
    to + 1,
  );
  const action: ActionData = {
    id: newId(),
    name: `${FOLLOW_TRACK} (${o.name}${scene === undefined ? '' : `, scene ${scene}`})`,
    rig: rigKind(arm),
    rig_size: rigSize(arm),
    use_cyclic: false,
    tags: [FOLLOW_TAG],
    description: 'What hangs on the figure lags behind and swings after it',
    ...content,
  };
  const a = doc.getAction(doc.addAction(action, action.id))!;
  const now = doc.getObject(id)!;
  const tracks = tracksOf(now);
  let top = tracks.find((t) => t.name === FOLLOW_TRACK);
  if (!top) {
    top = defaultNlaTrack(newId(), FOLLOW_TRACK);
    storeTracks(doc, now, [...tracks, top]);
  }
  const range = doc.getScene();
  const soft = Math.min(Math.round(range.fps / 4), Math.floor((to - from) / 3));
  const beside = (f: number, end: 'frame_start' | 'frame_end') =>
    tracksOf(doc.getObject(id)!).some(
      (t) => t.id === top.id && t.strips.some((s) => Math.abs(s[end] - f) < 1e-6),
    );
  let strip = '';
  const warnings: string[] = [];
  for (const [a0, a1] of freeParts(from, to + 1, leave)) {
    const placed = placeStrip(doc, doc.getObject(id)!, a, {
      frame: a0,
      action_from: a0,
      action_to: a1,
      track: top.id,
      // in the middle of a movement it comes and goes softly, next to another one of its kind it goes on
      blend_in: scene === undefined && a0 > range.frame_start && !beside(a0, 'frame_end') ? soft : 0,
      blend_out: scene === undefined && a1 < range.frame_end && !beside(a1, 'frame_start') ? soft : 0,
      extrapolation: 'NOTHING',
      own_keys: 'PUSH_DOWN',
    });
    strip ||= placed.strip.name;
    warnings.push(...placed.warnings);
  }
  // keys that were pushed down made a track on top: this one goes back up
  const after = tracksOf(doc.getObject(id)!);
  if (after.at(-1)?.id !== top.id)
    storeTracks(doc, doc.getObject(id)!, [
      ...after.filter((t) => t.id !== top.id),
      after.find((t) => t.id === top.id)!,
    ]);
  return { track: FOLLOW_TRACK, strip, action: a.name, replaced: there.length > 0, warnings };
}

const sameFrames = (s: NlaStripData, from: number, to: number): boolean =>
  shiftOf(s) !== null && Math.abs(s.frame_start - from) < 1e-6 && Math.abs(s.frame_end - to) < 1e-6;

/** The same without pieces. */
export const followThrough = (...a: Parameters<typeof followSwing>): FollowWritten[] =>
  runThrough(followSwing(...a));
