import { isActor } from '../../desk/characters';
import { isAnimalKind, DeskScene, projectPoint, deskProp, v3norm } from '../../desk/layout';
import { DESK_PROPS } from '../../desk/props';
import { getShots } from '../../desk/shots';
import type { SceneDoc } from '../../doc/scene-doc';
import type { ShotData } from '../../doc/types';
import type { ExportRenderDocument } from '../../export/document';
import { filmScenes } from '../../film/breakdown';
import { lightOfScene } from '../../film/scene-set';
import type { ScriptScene } from '../../film/scenes';
import type { Vec3 } from '../../math/types';
import { sunDirection } from '../../render/sky';
import { isDark, type SetLight } from '../kinds/light';
import { SET_KINDS } from '../plan';
import { readSet } from '../write';
import { lightOfSet } from './hours';
import { settleExposure, type SceneExposure } from './exposure';
import { markLit } from './lit';
import { TIMES_OF_DAY } from './times';
import { ShotLightProbe, type FaceLight, type MeasuredFace, type TrialLight } from './measure';
import {
  KEY_IRRADIANCE,
  direction,
  evenLight,
  farSide,
  kelvinColor,
  layRig,
  luminance,
  turnBetween,
  type LaidLamp,
  type RigLamp,
} from './rigs';
import { alsoInShot, isRigLamp, listRigs, removeRigs, writeRig, type RigRecord } from './rig-write';

/*
 * Light for whole scenes, as somebody who lights films would begin: what burns in the set already is looked at first, by
 * a small picture of every shot. The strongest source (the sun, the moon, a window, a lamp on a table) says from
 * where the light of the scene comes, and that stays so in all its shots. Then every face the shots show gets what
 * it lacks: a key from the side of that source, on the cheek turned away from the camera, soft fill until its dark
 * side can be read, an edge that takes the hair off the background, a small light for the eyes. These lamps light
 * their figure alone, go along with it, and burn in their shots only.
 */

/** How the faces of an hour stand in the finished picture. */
interface FaceAim {
  /** Brightness of a face (0 … 1). */
  face: number;
  /** Its lit side against its dark one, at most. */
  ratio: number;
  /** Edge from behind, against the light its face needs. */
  rim: number;
}

const AIMS: Record<SetLight | 'ROOM' | 'EVENING', FaceAim> = {
  DAY: { face: 0.56, ratio: 2.6, rim: 0.7 },
  GOLDEN: { face: 0.54, ratio: 3, rim: 1.3 },
  DAWN: { face: 0.54, ratio: 3, rim: 1.5 },
  DUSK: { face: 0.42, ratio: 3.6, rim: 1.2 },
  NIGHT: { face: 0.32, ratio: 4.6, rim: 1.5 },
  OVERCAST: { face: 0.5, ratio: 1.9, rim: 0.6 },
  STORM: { face: 0.33, ratio: 4.4, rim: 1.4 },
  ROOM: { face: 0.53, ratio: 2.8, rim: 0.7 },
  EVENING: { face: 0.41, ratio: 5.2, rim: 1 },
};

/** How light the skin is the hours are meant for (luminance of its surface). */
const USUAL_SKIN = 0.45;
/**
 * The share of the difference between skins that is left in the picture. Dark skin gets more light than light
 * skin, as somebody who lights films would give it, so that a face can be read; but it stays dark.
 */
const SKIN_SHOWS = 0.6;
/** No skin makes a face darker than this (brightness in the picture), nor lighter than the second. */
const READABLE = [0.2, 0.8] as const;

/** How bright a face with such a skin is meant to stand in the picture where a usual one stands at `face`. */
export function faceAim(face: number, skin: number): number {
  const light = Math.pow(Math.max(0.02, skin) / USUAL_SKIN, SKIN_SHOWS);
  // brightness of the picture goes with about the 2.2nd root of light
  const shown = face * Math.pow(light, 1 / 2.2);
  return Math.min(Math.max(face, READABLE[1]), Math.max(Math.min(face, READABLE[0]), shown));
}

const TENSE =
  /\b(?:fear|afraid|tense|tension|dark|danger|threat|sad|grief|lonely|eerie|mystery|suspense|angst|spannung|traurig|dunkel)/i;
const LIGHT =
  /\b(?:joy|happy|tender|warm|wonder|hope|cosy|cozy|playful|comic|funny|gentle|love|freude|zart|heiter|fröhlich)/i;

/** Where the light of a scene comes from. */
export interface LightSource {
  /** PLACE: what lies about a place without a sky of its own (a cave, the sea, a black studio). */
  kind: 'SUN' | 'MOON' | 'LAMP' | 'WINDOW' | 'SKY' | 'PLACE';
  name: string;
  /** Unit vector from the people to it. */
  towards: Vec3;
  color: Vec3;
}

export interface LitPerson {
  actor: string;
  name: string;
  before: FaceLight | null;
  after: FaceLight | null;
  /** What was put there, null when the light of the set was enough. */
  rig: string | null;
  says: string;
}

export interface LitShot {
  id: string;
  name: string;
  people: LitPerson[];
}

export interface LitScene {
  scene: string;
  hour: SetLight;
  room: boolean;
  source: LightSource;
  /** Side of the world the key comes from (degrees round Z from +X). */
  key_from: number;
  shots: LitShot[];
  rigs: string[];
  removed: number;
  kept: string[];
  /** What was taken off its exposure; null: nothing. */
  exposure: SceneExposure | null;
}

export interface AutoOptions {
  /** Factor of the brightness faces are brought to. */
  brightness: number;
  /** −1 softer and flatter … 1 darker shadows. */
  contrast: number;
  /** Lights rigs anew that somebody has changed. */
  replace: boolean;
  /** Takes scenes down that are too bright. */
  exposure: boolean;
  onProgress?: (done: number, all: number) => void;
}

const DEG = Math.PI / 180;

/** Light in which skin looks ill: more green or blue than red. */
const isCold = (c: Readonly<Vec3>): boolean => c[0] < 0.9 * Math.max(c[1], c[2]);

/** The hour a scene is lit for: its own, that of its set, or the one its heading names. */
export function hourOf(
  doc: SceneDoc,
  scene: ScriptScene | null,
  set: string | null,
): { light: SetLight; room: boolean; sky: boolean } {
  const info = scene ? doc.getFilm().scenes[scene.number] : undefined;
  const record = set ? readSet(doc, set) : null;
  const room = record ? record.info.kind === 'INTERIOR' : scene?.int_ext === 'INT';
  const own = info?.hour ? TIMES_OF_DAY[info.hour.time]?.light : undefined;
  const sky = !record || !SET_KINDS[record.info.kind]?.own_sky;
  const light = own ?? (record && lightOfSet(record)) ?? (scene && lightOfScene(scene)) ?? 'DAY';
  return { light, room, sky };
}

interface Person {
  actor: string;
  name: string;
  /** Middle of the face, and which way it looks in the plane (radians), over the shot. */
  face: Vec3;
  facing: number;
  /** Where the figure itself is then. */
  origin: Vec3;
  stature: number;
  /** Height of the head as a share of the picture's. */
  size: number;
}

interface ShotView {
  shot: ShotData;
  frame: number;
  eye: Vec3;
  people: Person[];
}

/** Heads smaller than this in the picture (share of its height) get no light of their own. */
const SMALLEST = 0.035;

/** Parts of a shot its people are looked at. */
const MOMENTS = [0.5, 0.3, 0.7, 0.1, 0.9];

/** Whom a shot shows, and how they stand to its camera; at the frame that shows most of their faces. */
function viewOf(desk: DeskScene, shot: ShotData, actors: readonly string[]): ShotView | null {
  if (!shot.camera) return null;
  const { frame_start: from, frame_end: to } = shot;
  const at = MOMENTS.map((q) => Math.round(from + (to - from) * q));
  const seen = at.map(() => 0);
  const people: Person[] = [];
  for (const actor of actors) {
    let [x, y, weights] = [0, 0, 0];
    let size = 0;
    const face: Vec3 = [0, 0, 0];
    const origin: Vec3 = [0, 0, 0];
    let stature = 1.7;
    at.forEach((f, k) => {
      const cam = desk.camera(shot.camera!, f);
      const s = desk.subject(actor, f);
      if (!cam || !s || s.hidden) return;
      const p = projectPoint(cam, s.eyes);
      if (!(p.depth > 0) || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05) return;
      const looks = s.face ?? s.facing;
      const o = desk.origin(actor, f);
      const high = (s.stature * 0.16) / (2 * p.depth * cam.tanV);
      // turned to the camera it counts most
      const to = v3norm([cam.position[0] - s.eyes[0], cam.position[1] - s.eyes[1], 0]);
      const w = 0.15 + Math.max(0, looks[0] * to[0] + looks[1] * to[1]);
      seen[k] += w * Math.min(high, 0.4) - k * 1e-4;
      x += looks[0] * w;
      y += looks[1] * w;
      weights += w;
      for (let i = 0; i < 3; i++) {
        face[i] += s.eyes[i] * w;
        origin[i] += o[i] * w;
      }
      stature = s.stature;
      size = Math.max(size, high);
    });
    if (!weights || size < SMALLEST) continue;
    people.push({
      actor,
      name: desk.name(actor),
      face: face.map((v) => v / weights) as Vec3,
      origin: origin.map((v) => v / weights) as Vec3,
      facing: Math.atan2(y, x),
      stature,
      size,
    });
  }
  const frame = at[seen.indexOf(Math.max(...seen))];
  const eye = desk.camera(shot.camera, frame)?.position;
  return eye ? { shot, frame, eye, people } : null;
}

const angleOf = (v: Readonly<Vec3>): number => Math.atan2(v[1], v[0]);
const cameraAngle = (v: ShotView, p: Person): number =>
  Math.atan2(v.eye[1] - p.face[1], v.eye[0] - p.face[0]);

/** The strongest light on the people of a scene that comes from somewhere. */
function sourceOf(
  desk: DeskScene,
  views: readonly ShotView[],
  probes: ReadonlyMap<string, ShotLightProbe>,
  hour: SetLight,
  room: boolean,
  sky: boolean,
): { main: LightSource; accent: LightSource | null } {
  const found = new Map<string, { source: LightSource; light: number }>();
  const add = (key: string, light: number, source: () => LightSource) => {
    const was = found.get(key);
    if (was) was.light += light;
    else found.set(key, { source: source(), light });
  };
  for (const v of views) {
    const scene = probes.get(v.shot.id)?.scene;
    if (!scene) continue;
    const space = desk.setSpace(v.frame);
    for (const p of v.people) {
      const seen = (towards: Vec3, far: number) =>
        !space?.cast(p.face, towards, far, { minDistance: 0.3 * (p.stature / 1.7) });
      const { world } = scene;
      if (world.environment === 'SKY' && world.sun_intensity > 0 && world.sun_elevation > 0) {
        const towards = sunDirection(world);
        if (seen(towards, 400))
          add('sun', world.sun_intensity * luminance(world.sun_color), () => ({
            ...(sky
              ? {
                  kind: hour === 'NIGHT' || hour === 'STORM' ? 'MOON' : 'SUN',
                  name: hour === 'NIGHT' ? 'the moon' : hour === 'STORM' ? 'the storm light' : 'the sun',
                }
              : isCold(world.sun_color)
                ? { kind: 'PLACE', name: 'the light from above' }
                : { kind: 'SUN', name: 'the sun' }),
            towards,
            color: [...world.sun_color],
          }));
      }
      for (const o of scene.objects) {
        const l = o.light;
        if (!l || !o.renderVisible || isRigLamp(o.data) || !(l.energy > 0) || l.only) continue;
        const M = o.worldMatrix;
        const back: Vec3 = [M[8], M[9], M[10]];
        const sun = l.type === 'SUN';
        const d: Vec3 = sun ? back : [M[12] - p.face[0], M[13] - p.face[1], M[14] - p.face[2]];
        const far = Math.hypot(...d);
        if (far < 0.05) continue;
        const towards = d.map((q) => q / far) as Vec3;
        const cos = back[0] * towards[0] + back[1] * towards[1] + back[2] * towards[2];
        const e =
          luminance(l.color) *
          (sun
            ? l.energy
            : l.type === 'AREA'
              ? (l.energy * Math.max(0, cos)) / (Math.PI * far * far)
              : l.type === 'SPOT' && cos < Math.cos(l.spot_size / 2)
                ? 0
                : l.energy / (4 * Math.PI * far * far));
        if (e < 0.01 || !seen(towards, Math.max(0.1, far - 0.35))) continue;
        const window = room && l.type === 'AREA' && Math.abs(towards[2]) < 0.8 && !isDark(hour);
        add(o.id, e, () => ({
          kind: window ? 'WINDOW' : sun ? 'SUN' : 'LAMP',
          name: o.name,
          towards,
          color: [...l.color],
        }));
      }
    }
  }
  const all = [...found.values()].sort((a, b) => b.light - a.light);
  const lit = views.reduce((n, v) => n + v.people.length, 0) || 1;
  // out of doors by night a lamp some way off is an accent: the night itself lights the people
  const first = all.find(
    (f) =>
      f.light / lit > (room || f.source.kind !== 'LAMP' ? 0.03 : isDark(hour) ? 0.35 : 0.6) * KEY_IRRADIANCE,
  );
  const accent = all.find((f) => f !== first && f.source.kind === 'LAMP')?.source ?? null;
  if (first) return { main: first.source, accent };
  // nothing burns: the sky, from the side the camera of the first shot has at its left
  const start = views.find((v) => v.people.length);
  const a = start ? cameraAngle(start, start.people[0]) - 60 * DEG : -90 * DEG;
  const world = [...probes.values()][0]?.scene.world;
  const main: LightSource = {
    kind: sky ? 'SKY' : 'PLACE',
    name: room
      ? 'the light of the room'
      : !sky
        ? 'the place itself'
        : isDark(hour)
          ? 'the night sky'
          : 'the sky',
    towards: [Math.cos(a) * 0.8, Math.sin(a) * 0.8, 0.6],
    color:
      world?.environment === 'SKY' ? [...world.sun_color] : kelvinColor(room && isDark(hour) ? 3000 : 5600),
  };
  return { main, accent };
}

/** How well a key from `around` shapes a face, given where the scene's light comes from. */
function keyScore(around: number, facing: number, camera: number, scene: number, pull: number): number {
  const on = Math.abs(turnBetween(facing, around)) / DEG;
  const off = Math.abs(turnBetween(camera, around)) / DEG;
  const far = farSide(facing, camera);
  const side = Math.sign(turnBetween(facing, around)) === far ? 1 : 0;
  const turned = Math.min(1, Math.abs(turnBetween(camera, facing)) / (40 * DEG));
  return (
    pull * Math.cos(turnBetween(scene, around)) -
    0.55 * ((on - 52) / 28) ** 2 +
    0.45 * side * turned -
    (off < 22 ? 0.7 * (1 - off / 22) : 0) -
    (off > 125 ? 0.4 : 0)
  );
}

/** Share of a key light that the seen part of a face takes, below which it lights the wrong side of it. */
const LEAST_TAKEN = 0.24;

/** How much a light from a side misses what is seen of a face. */
function missed(face: MeasuredFace | undefined, towards: Vec3): number {
  if (!face) return 0;
  const n = face.normals;
  let sum = 0;
  for (let i = 0; i < n.length; i += 3)
    sum += Math.max(0, n[i] * towards[0] + n[i + 1] * towards[1] + n[i + 2] * towards[2]);
  return Math.max(0, 1 - (sum * 3) / n.length / LEAST_TAKEN);
}

const STEPS = Array.from({ length: 72 }, (_, i) => i * 5 * DEG);
const best = (score: (a: number) => number): number => {
  let [at, most] = [0, -Infinity];
  for (const a of STEPS) {
    const s = score(a);
    if (s > most) [at, most] = [a, s];
  }
  return at;
};

/** Halves a range until `over` turns: the value where it does. */
function bisect(lo: number, hi: number, over: (v: number) => boolean, steps = 12): number {
  for (let i = 0; i < steps; i++) {
    const m = (lo + hi) / 2;
    if (over(m)) hi = m;
    else lo = m;
  }
  return (lo + hi) / 2;
}

const scaled = (c: Readonly<Vec3>, k: number): Vec3 => [c[0] * k, c[1] * k, c[2] * k];
const mixed = (a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 =>
  evenLight([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);

/** Colours of the lamps of an hour besides the key's. */
function coloursOf(hour: SetLight, room: boolean, source: LightSource): { key: Vec3; fill: Vec3; rim: Vec3 } {
  const white: Vec3 = [1, 1, 1];
  const even = evenLight(source.color);
  const night = evenLight([0.36, 0.55, 1]);
  const pale = evenLight([0.5, 0.7, 1]);
  // what colours the place colours its people already: their own light brings the colour of skin back
  if (source.kind === 'PLACE') return { key: kelvinColor(4300), fill: white, rim: pale };
  if (isDark(hour) && source.kind !== 'LAMP')
    return {
      key: hour === 'DUSK' ? mixed(even, night, 0.4) : evenLight([0.68, 0.82, 1]),
      fill: night,
      rim: pale,
    };
  // the lamp of a set is stronger in its colour than a face can bear: skin looks well by a fire, ill in green and blue
  const key = mixed(even, white, source.kind !== 'LAMP' ? 0.2 : isCold(even) ? 0.7 : 0.3);
  if (isDark(hour)) return { key, fill: mixed(night, key, 0.2), rim: pale };
  if (hour === 'GOLDEN') return { key, fill: evenLight([0.7, 0.8, 1]), rim: kelvinColor(3400) };
  if (hour === 'DAWN') return { key, fill: evenLight([0.82, 0.84, 1]), rim: evenLight([1, 0.78, 0.66]) };
  return { key, fill: mixed(evenLight([0.8, 0.9, 1]), key, room ? 0.6 : 0.3), rim: mixed(key, white, 0.6) };
}

/** Share of a whole key light a face gets that a place without a sky makes blue or green, however bright it is. */
const OWN_KEY = 0.5;
/** Warmth of the light on a face (FaceLight) from which on skin looks ill. */
const ILL = -0.12;

/** What a face needs: strengths as irradiance. */
interface Need {
  key: number;
  fill: number;
  rim: number;
  eye: number;
  says: string;
  after: FaceLight | null;
}

function needOf(
  probe: ShotLightProbe | undefined,
  face: MeasuredFace | undefined,
  dirs: { key: Vec3; fill: Vec3 },
  colours: { key: Vec3; fill: Vec3 },
  usual: FaceAim,
  sky: boolean,
): Need {
  if (!probe || !face) {
    // turned away: what the camera sees of it is measured by nothing, it gets the light its face would
    const key = KEY_IRRADIANCE * usual.face * 0.9;
    return {
      key: key * 0.5,
      fill: (key * 0.5) / usual.ratio,
      rim: key * usual.rim,
      eye: 0,
      says: 'seen from behind',
      after: null,
    };
  }
  const trial = (k: number, f: number): TrialLight[] => [
    { towards: dirs.key, color: scaled(colours.key, k) },
    { towards: dirs.fill, color: scaled(colours.fill, f) },
  ];
  const most = 60;
  const aim = { ...usual, face: faceAim(usual.face, face.skin) };
  /** What the face would need with no other light; and a usual one, the measure of rim and eyes. */
  const whole = bisect(0, most, (k) => probe.face(face, trial(k, k / aim.ratio), true).brightness > aim.face);
  const even = whole * Math.pow(Math.min(1, face.skin / USUAL_SKIN), 1 - SKIN_SHOWS);
  const now = probe.face(face);
  let [key, fill] = [0, 0];
  const keyFor = (f: number): number =>
    probe.face(face, trial(0, f)).brightness >= aim.face
      ? 0
      : bisect(0, most, (k) => probe.face(face, trial(k, f)).brightness > aim.face);
  if (now.brightness < aim.face * 0.94) {
    key = keyFor(0);
    if (probe.face(face, trial(key, 0)).ratio > aim.ratio) {
      fill = bisect(0, whole, (f) => probe.face(face, trial(keyFor(f), f)).ratio < aim.ratio, 9);
      key = keyFor(fill);
    }
  } else if (now.ratio > aim.ratio * 1.25)
    fill = bisect(
      0,
      whole,
      (f) => {
        const s = probe.face(face, trial(0, f));
        return s.ratio < aim.ratio * 1.25 || s.brightness > Math.max(now.brightness, aim.face) * 1.12;
      },
      9,
    );
  else if (now.ratio < Math.min(1.7, aim.ratio * 0.7))
    // flat: a little more from one side gives it a shape
    key = bisect(
      0,
      whole,
      (k) => probe.face(face, trial(k, 0)).brightness > Math.max(now.brightness, aim.face) * 1.08,
      9,
    );
  if (!sky && now.warmth < ILL) key = Math.max(key, whole * OWN_KEY);
  const after = probe.face(face, trial(key, fill));
  const says =
    key > whole * 0.5
      ? 'was dark: a key and fill'
      : key > 0
        ? 'a little key'
        : fill > 0
          ? 'fill for the dark side'
          : 'lit well by the set';
  return { key, fill, rim: even * aim.rim, eye: even * 0.09, says, after };
}

/** Lamps weaker than this give nothing one could see (W/m²). */
const LEAST = 0.012;

export function lightScene(
  entry: ExportRenderDocument,
  desk: DeskScene,
  number: string,
  o: AutoOptions,
): LitScene | null {
  const { doc } = entry;
  const film = doc.getFilm();
  const shots = getShots(doc)
    .filter((s) => s.enabled && s.camera && doc.getShotFilm(s.id).scene === number)
    .sort((a, b) => a.frame_start - b.frame_start);
  if (!shots.length) return null;
  const script = filmScenes(doc).find((s) => s.number === number) ?? null;

  // what this made before goes first: the light is judged without it
  const mine = listRigs(doc).filter(
    (r) => r.info.rig === 'AUTO' && r.info.shots.some((id) => shots.some((s) => s.id === id)),
  );
  const own = o.replace ? [] : mine.filter((r) => r.lamps.some((l) => l.changed));
  const old = mine.filter((r) => !own.includes(r));
  removeRigs(doc, old);
  /** Persons of shots that keep a rig somebody has worked on. */
  const done = new Set(
    own.flatMap((r) => r.info.shots.flatMap((s) => r.info.subjects.map((a) => `${s} ${a}`))),
  );

  const exposure = o.exposure ? settleExposure(entry, number, shots) : null;
  const actors = desk
    .actorIds()
    .filter((id) => isActor(doc, id) && !isAnimalKind(deskProp(doc.getObject(id), DESK_PROPS.kind)));
  const views = shots.flatMap((s) => viewOf(desk, s, actors) ?? []);
  const set = film.scenes[number]?.set ?? null;
  const { light: hour, room, sky } = hourOf(doc, script, set);
  const mood = `${film.scenes[number]?.mood ?? ''}`;
  const shift = (TENSE.test(mood) ? 0.35 : 0) - (LIGHT.test(mood) ? 0.35 : 0) + o.contrast * 0.6;
  const usual = AIMS[room ? (isDark(hour) ? 'EVENING' : 'ROOM') : hour];
  const aim: FaceAim = {
    face: Math.min(0.8, usual.face * o.brightness * (1 - 0.18 * shift)),
    ratio: Math.max(1.3, usual.ratio * Math.pow(2, shift)),
    rim: usual.rim,
  };

  const probes = new Map<string, ShotLightProbe>();
  for (const v of views) {
    if (v.people.length)
      probes.set(
        v.shot.id,
        new ShotLightProbe(
          entry,
          v.shot,
          v.frame,
          v.people.map((p) => p.actor),
        ),
      );
    o.onProgress?.(probes.size, views.length);
  }
  const { main: source, accent } = sourceOf(desk, views, probes, hour, room, sky);
  const from = angleOf(source.towards);
  const faces = views.flatMap((v) => v.people.map((p) => ({ v, p, camera: cameraAngle(v, p) })));
  // one side for the whole scene: near the source, and where it shapes most of the faces
  const flat = Math.hypot(source.towards[0], source.towards[1]);
  const scene = faces.length
    ? best(
        (a) =>
          faces.reduce(
            (n, { p, camera }) => n + keyScore(a, p.facing, camera, a, 0) * Math.min(1, 0.3 + 3 * p.size),
            0,
          ) /
            faces.length +
          (0.5 + 1.2 * flat) * Math.cos(turnBetween(from, a)),
      )
    : from;
  const colours = coloursOf(hour, room, source);
  const rise = Math.asin(Math.min(1, Math.max(-1, source.towards[2]))) / DEG;
  const keyUp = source.kind === 'LAMP' ? Math.min(48, Math.max(-22, rise)) : Math.min(46, Math.max(22, rise));

  const rigs: { record: RigRecord; person: Person; lamps: LaidLamp[] }[] = [];
  const out: LitShot[] = [];
  for (const v of views) {
    const people: LitPerson[] = [];
    for (const p of v.people) {
      if (done.has(`${v.shot.id} ${p.actor}`)) {
        people.push({
          actor: p.actor,
          name: p.name,
          before: null,
          after: null,
          rig: null,
          says: 'keeps the light somebody gave it',
        });
        continue;
      }
      const camera = cameraAngle(v, p);
      const away = Math.abs(turnBetween(camera, p.facing)) > 115 * DEG;
      const probe = probes.get(v.shot.id);
      const face = probe?.faces.find((f) => f.actor === p.actor);
      const key = away
        ? scene
        : best(
            (a) => keyScore(a, p.facing, camera, scene, 1.1) - 4 * missed(face, direction(a, keyUp * DEG)),
          );
      const side = turnBetween(camera, key) >= 0 ? 1 : -1;
      // the edge comes from behind, away from the face, on the side the key leaves dark when both would do
      const rim = best(
        (a) =>
          -(((Math.abs(turnBetween(camera, a)) / DEG - 148) / 14) ** 2) +
          (Math.abs(turnBetween(p.facing, a)) > 100 * DEG ? 1.2 : 0) +
          (turnBetween(camera, a) * side < 0 ? 0.6 : 0),
      );
      // out of doors at night the edge is that of a warm lamp behind the figure, where one burns
      const behind = accent && !room && isDark(hour) ? angleOf(accent.towards) : null;
      const warm = behind !== null && Math.abs(turnBetween(camera, behind)) > 80 * DEG;
      const edge = warm
        ? camera +
          Math.sign(turnBetween(camera, behind)) *
            Math.min(155 * DEG, Math.max(125 * DEG, Math.abs(turnBetween(camera, behind))))
        : rim;
      const place = (around: number) => turnBetween(camera, around) / DEG;
      const lamp = (l: Omit<RigLamp, 'color' | 'level'>): RigLamp => ({
        ...l,
        level: 1,
        color: 5600,
        figure_only: true,
      });
      const lamps = [
        lamp({
          key: 'key',
          label: 'Key',
          role: 'KEY',
          around: place(key),
          up: keyUp,
          away: 2.4,
          size: source.kind === 'LAMP' ? 0.7 : 1.1,
        }),
        lamp({
          key: 'fill',
          label: 'Fill',
          role: 'FILL',
          around: -side * 40,
          up: 6,
          away: 3,
          size: 2.4,
          shadow: false,
        }),
        lamp({ key: 'rim', label: 'Rim', role: 'RIM', around: place(edge), up: 32, away: 2.4, size: 0.5 }),
        lamp({
          key: 'eye',
          label: 'Eye Light',
          role: 'EYE',
          around: side * 8,
          up: 14,
          away: 1.6,
          size: 0.18,
          shadow: false,
        }),
      ];
      const laid = layRig(
        lamps,
        { face: p.face, stature: p.stature, facing: p.facing, camera },
        { side: 1, intensity: 1, warmth: 0, distance: 1, figure_only: null },
      );
      const need = needOf(probe, face, { key: laid[0].towards, fill: laid[1].towards }, colours, aim, sky);
      const give: Record<string, [number, Vec3]> = {
        key: [need.key, colours.key],
        fill: [need.fill, colours.fill],
        rim: [need.rim, warm ? mixed(accent!.color, [1, 1, 1], 0.15) : colours.rim],
        eye: [need.eye, mixed(colours.key, [1, 1, 1], 0.5)],
      };
      const used = laid.flatMap((l) => {
        const [e, color] = give[l.key];
        return e < LEAST ? [] : [{ ...l, color, irradiance: e, energy: (l.energy * e) / l.irradiance }];
      });
      let rig: RigRecord | null = null;
      if (used.length) {
        const like = rigs.find((r) => r.record.info.subjects[0] === p.actor && alike(r, p, used));
        if (like) rig = like.record = alsoInShot(doc, like.record, v.shot.id);
        else {
          const nth = rigs.filter((r) => r.record.info.subjects[0] === p.actor).length + 1;
          rig = writeRig(
            doc,
            {
              rig: 'AUTO',
              subjects: [p.actor],
              scenes: [],
              shots: [v.shot.id],
              camera: v.shot.camera,
              side,
              intensity: 1,
              warmth: 0,
              distance: 1,
              figure_only: null,
              follow: true,
            },
            used,
            {
              name: `Scene ${number} ${p.name} Light${nth > 1 ? ` ${nth}` : ''}`,
              at: p.face,
              follows: { id: p.actor, at: p.origin },
            },
          );
          rigs.push({ record: rig, person: p, lamps: used });
        }
      }
      people.push({
        actor: p.actor,
        name: p.name,
        before: probe && face ? probe.face(face) : null,
        after: need.after,
        rig: rig?.name ?? null,
        says: need.says,
      });
    }
    out.push({ id: v.shot.id, name: v.shot.name, people });
  }
  markLit(doc, number, true);
  return {
    scene: number,
    hour,
    room,
    source,
    key_from: Math.round(scene / DEG),
    shots: out,
    rigs: rigs.map((r) => r.record.name),
    removed: old.length,
    kept: own.map((r) => r.name),
    exposure,
  };
}

/** Whether a rig does for another shot too: its lamps stand and shine nearly the same round the head. */
function alike(r: { person: Person; lamps: LaidLamp[] }, p: Person, lamps: readonly LaidLamp[]): boolean {
  if (r.lamps.length !== lamps.length) return false;
  const q = r.person;
  const moved = Math.hypot(...[0, 1, 2].map((i) => p.face[i] - p.origin[i] - (q.face[i] - q.origin[i])));
  if (moved > 0.14 * p.stature) return false;
  return lamps.every((l) => {
    const m = r.lamps.find((q) => q.key === l.key);
    if (!m) return false;
    const cos = m.towards[0] * l.towards[0] + m.towards[1] * l.towards[1] + m.towards[2] * l.towards[2];
    const k = l.irradiance / m.irradiance;
    return cos > 0.97 && k > 0.85 && k < 1.18;
  });
}
