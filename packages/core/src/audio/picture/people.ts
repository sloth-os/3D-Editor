import { invert4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import type { Vec3 } from '../../math/types';
import type { PrintShape } from '../../doc/types';
import { multiply4 } from '../../math/mat4';
import { isHumanoidKind } from '../../desk/characters/kinds';
import { legRigs, type LegRig } from '../../desk/characters/gait';
import { requireActor, restMatrices, type ActorMeta } from '../../desk/characters/rig';
import { readCharacterSpec, specInOutfit } from '../../character/spec';
import { USUAL_OUTFIT } from '../../character/worn';
import { wornIn } from '../../eval/shot-scene';
import type { PeopleSoundChoice } from '../../doc/film-types';
import type { FilmShot } from '../../film/timeline';
import { STEP_SHOES, STEP_SURFACES, type StepShoe, type StepSurface } from '../sfx/steps';
import { seedOf, type SoundCue } from './cue';
import { bodyMoves, footfalls, type Footfall, type Sole } from './feet';
import type { PictureReader } from './reader';

/*
 * What the bodies in the picture are heard to do: their feet on the ground they walk on, and their clothes.
 * Read from the evaluated skeletons, so walks, clips, keys and cuts all count, whoever wrote them.
 */

/** Whose steps the camera is far away from are not heard (m). */
const TOO_FAR_M = 90;
/** Frames between two first looks: who does not move between them is not looked at closer. */
const COARSE = 4;
/** What a sole or a hand has to move between two first looks (m). */
const STIRS_M = 0.02;

export interface PeopleOptions {
  /** Objects of actors; absent: everybody. */
  who?: ReadonlySet<string>;
  steps: boolean;
  clothes: boolean;
}

type Fabric = 'COTTON' | 'SILK' | 'COAT' | 'JACKET' | 'LEATHER';

/** How somebody sounds: what they weigh, what they have on. */
interface Dress {
  weight: number;
  shoe: StepShoe;
  fabric: Fabric;
}

const HOOVES = /horse|donkey|cow|sheep|goat|deer|pig|pony|zebra/i;

/** Weight by height: a child of a metre is light, a man of two metres is not. */
const weightOf = (height: number): number =>
  Math.round(Math.max(0.05, Math.min(1, (height - 0.75) / 1.95)) * 100) / 100;

function dressOf(r: PictureReader, meta: ActorMeta, worn: string): Dress {
  const weight = weightOf(meta.height);
  if (!isHumanoidKind(meta.kind))
    return { weight, shoe: HOOVES.test(meta.kind) ? 'HOOVES' : 'PAWS', fabric: 'COTTON' };
  const spec = readCharacterSpec(r.doc.getObject(meta.id)?.custom_props);
  const wears = new Set((spec ? specInOutfit(spec, worn).clothes : undefined)?.map((c) => c.item));
  const shoe: StepShoe =
    wears.has('boots') || wears.has('wellies')
      ? 'BOOT'
      : wears.has('sneakers')
        ? 'SNEAKER'
        : spec
          ? 'BAREFOOT'
          : 'SHOE';
  const over = wears.has('raincoat') ? 'JACKET' : wears.has('coat') || wears.has('cape') ? 'COAT' : null;
  // (who changes sounds like what they have on, not like all the script says of them)
  if (over || spec?.outfits)
    return { weight, shoe, fabric: over ?? (wears.has('dress') ? 'SILK' : 'COTTON') };
  // what the script says somebody wears is heard as well
  const said = [...r.scenes.values()].flatMap((x) => x.beats.map((b) => b.text));
  const own = said.filter((t) => t.toLowerCase().includes(meta.name.toLowerCase())).join('\n');
  const cloth: Fabric = /oilskin|rain ?coat|anorak|parka|space ?suit/i.test(own)
    ? 'JACKET'
    : /leather|armou?r/i.test(own)
      ? 'LEATHER'
      : /\b(?:coat|cape|cloak|robe)\b/i.test(own)
        ? 'COAT'
        : /\b(?:gown|silk|dress)\b/i.test(own)
          ? 'SILK'
          : 'COTTON';
  return { weight, shoe, fabric: cloth };
}

/** How everybody sounds in a shot: in the clothes they wear in it. */
function dresser(r: PictureReader): (meta: ActorMeta, s: FilmShot) => Dress {
  const film = r.doc.getFilm();
  const worn = new Map<string, Record<string, string>>();
  const known = new Map<string, Dress>();
  return (meta, s) => {
    let wears = worn.get(s.shot.id);
    if (!wears) worn.set(s.shot.id, (wears = wornIn(r.doc, film, s.film)));
    const outfit = wears[meta.id] ?? USUAL_OUTFIT;
    const key = `${meta.id} ${outfit}`;
    let dress = known.get(key);
    if (!dress) known.set(key, (dress = dressOf(r, meta, outfit)));
    return dress;
  };
}

/** The skeleton of somebody as far as it is heard. */
class Watched {
  private readonly legs: LegRig[];
  private readonly soles: { foot: [string, Vec3[]]; toe: [string, Vec3[]] }[];
  private readonly undo = new Map<string, ReturnType<typeof invert4>>();
  readonly hands: string[];
  readonly hips: string;

  constructor(
    private readonly r: PictureReader,
    readonly meta: ActorMeta,
  ) {
    const arm = r.doc.getArmature(meta.armature)!;
    const person = isHumanoidKind(meta.kind);
    this.legs = legRigs(arm, person ? 'humanoid' : 'quadruped');
    const rest = restMatrices(arm.bones);
    const has = (n: string) => arm.bones.some((b) => b.name === n);
    this.hands = ['hand.L', 'hand.R'].filter(has);
    this.hips = has('hips') ? 'hips' : (this.legs[0]?.parent ?? arm.bones[0]?.name ?? '');
    this.soles = this.legs.map((leg) => {
      const behind = 0.45 * leg.footLen;
      const toe = leg.toe ? arm.bones.find((b) => b.name === leg.toe) : undefined;
      const tip = (toe?.tail ?? leg.tip) as Vec3;
      return {
        foot: [
          leg.foot,
          [
            [leg.end[0], leg.end[1] + (leg.toe ? behind : 0), 0],
            [leg.tip[0], leg.tip[1], 0],
          ],
        ],
        toe: [leg.toe ?? leg.foot, [[tip[0], tip[1], 0]]],
      };
    });
    for (const s of this.soles)
      for (const [b] of [s.foot, s.toe])
        if (!this.undo.has(b)) this.undo.set(b, invert4(rest.get(b)!.matrix));
  }

  get count(): number {
    return this.legs.length;
  }

  side(foot: number): 1 | -1 {
    return this.legs[foot].side;
  }

  at(frame: number): { feet: Sole[]; body: Vec3; hands: Vec3[] } {
    const fs = this.r.desk.frameState(frame);
    const { id } = this.meta;
    const m = (bone: string) => fs.boneMatrix(id, bone)?.matrix;
    const part = ([bone, points]: [string, Vec3[]]): Vec3[] => {
      const now = m(bone);
      if (!now) return points;
      const d = multiply4(now, this.undo.get(bone)!);
      return points.map((p) => transformPoint3(d, p));
    };
    const hips = m(this.hips);
    const body: Vec3 = hips ? [hips[12], hips[13], hips[14]] : this.r.desk.origin(id, frame);
    return {
      feet: this.soles.map((s) => [...part(s.foot), ...part(s.toe)]),
      body,
      hands: this.hands.map((h) => {
        const x = m(h);
        return x ? [x[12] - body[0], x[13] - body[1], x[14] - body[2]] : [0, 0, 0];
      }),
    };
  }
}

/** What was chosen for how somebody is heard in a shot. */
function choiceFor(r: PictureReader, who: string, s: FilmShot): PeopleSoundChoice {
  const all = r.doc.getFilm().sound_design?.people ?? [];
  const fits = (x: PeopleSoundChoice) =>
    (x.who === null || x.who === who) &&
    (x.scene === null || x.scene === s.film.scene) &&
    (x.shot === null || x.shot === s.shot.id);
  return Object.assign({ who: null, scene: null, shot: null }, ...all.filter(fits)) as PeopleSoundChoice;
}

type Seen = ReturnType<Watched['at']>;

/** Frames of a shot in which somebody moves, found by looking at every fourth. */
function stirring(w: Watched, from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  let before: Seen | null = null;
  for (let f = from; ; f = Math.min(to, f + COARSE)) {
    const now = w.at(f);
    if (before) {
      const was = before;
      const apart = (a: Readonly<Vec3>, b: Readonly<Vec3>) =>
        Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      const moves =
        now.feet.some((s, i) => s.some((p, k) => apart(p as Vec3, was.feet[i][k] as Vec3) > STIRS_M)) ||
        now.hands.some((h, i) => apart(h, was.hands[i]) > STIRS_M * 3);
      if (moves) {
        const last = out[out.length - 1];
        const a = Math.max(from, f - 2 * COARSE);
        const b = Math.min(to, f + COARSE);
        if (last && a <= last[1] + 1) last[1] = b;
        else out.push([a, b]);
      }
    }
    before = now;
    if (f >= to) break;
  }
  return out;
}

/** A foot set down on the ground, for the print it leaves (fx/footprints.ts). */
export interface Tread extends Footfall {
  who: string;
  shot: string;
  surface: StepSurface;
  shape: PrintShape;
  /** Radians about Z from +X: where the foot points to. */
  yaw: number;
  /** From heel to tip (m). */
  length: number;
  /** 1 left, −1 right. */
  side: 1 | -1;
  /** 1 for a grown-up. */
  weight: number;
}

const PRINTS: Partial<Record<StepShoe, PrintShape>> = { HOOVES: 'HOOF', PAWS: 'PAW', BAREFOOT: 'BARE' };

/** Where the feet of everybody in some shots come down, shot by shot, `at` at the heel. */
export function treadsOf(r: PictureReader, shots: readonly FilmShot[], who?: ReadonlySet<string>): Tread[] {
  const out: Tread[] = [];
  const people = r.desk
    .actorIds()
    .filter((id) => !who || who.has(id))
    .map((id) => new Watched(r, requireActor(r.doc, id)))
    .filter((w) => w.count);
  const fps = r.doc.getScene().fps || 24;
  const dressed = dresser(r);
  const top = (x: Sole) => Math.max(...x.map((q) => q[2]));
  for (const s of shots) {
    const { frame_start: from, frame_end: to } = s.shot;
    for (const w of people) {
      const { id, height, kind } = w.meta;
      if (r.desk.hidden(id, from) && r.desk.hidden(id, to)) continue;
      const shape = PRINTS[dressed(w.meta, s).shoe] ?? 'SHOE';
      for (const [a, b] of stirring(w, from, to)) {
        const seen = Array.from({ length: b - a + 1 }, (_v, i) => w.at(a + i));
        const body = seen.map((x) => x.body);
        const feet = seen[0].feet.map((_f, k) => seen.map((x) => x.feet[k]));
        for (const f of footfalls({ from: a, fps, size: height / 1.7, body, feet })) {
          if (r.desk.hidden(id, Math.round(f.frame))) continue;
          // as the foot lies flattest in the moment after
          const first = Math.min(seen.length - 1, Math.max(0, Math.ceil(f.frame) - a));
          let flat = feet[f.foot][first];
          for (const x of feet[f.foot].slice(first, first + Math.round(fps * 0.3)))
            if (top(x) < top(flat)) flat = x;
          const [heel, tip] = [flat[0], flat[flat.length - 1]];
          const length = Math.hypot(tip[0] - heel[0], tip[1] - heel[1]);
          if (length < 0.02) continue;
          out.push({
            ...f,
            ...{ who: id, shot: s.shot.id, shape, length },
            surface: r.surfaceAt(s, f.at, f.frame),
            yaw: Math.atan2(tip[1] - heel[1], tip[0] - heel[0]),
            side: w.side(f.foot),
            weight: isHumanoidKind(kind) ? 0.55 + 0.45 * Math.min(1.6, height / 1.7) : 0.8,
            at: [heel[0], heel[1], Math.min(...flat.map((q) => q[2]))],
          });
        }
      }
    }
  }
  return out;
}

export interface HeardSteps {
  who: string;
  shot: string;
  steps: (Footfall & { surface: StepSurface })[];
}

/** The steps and clothes of everybody in the film's shots. `heard` is told of every step found. */
export function peopleCues(
  r: PictureReader,
  shots: readonly FilmShot[],
  o: PeopleOptions,
  heard?: (s: HeardSteps) => void,
): SoundCue[] {
  const out: SoundCue[] = [];
  const dressed = dresser(r);
  const watched = new Map<string, Watched>();
  for (const id of r.desk.actorIds()) {
    if (o.who && !o.who.has(id)) continue;
    const w = new Watched(r, requireActor(r.doc, id));
    if (w.count) watched.set(id, w);
  }
  for (const s of shots) {
    const { frame_start: from, frame_end: to } = s.shot;
    for (const [id, w] of watched) {
      if (r.desk.hidden(id, from) && r.desk.hidden(id, to)) continue;
      const dress = dressed(w.meta, s);
      const size = w.meta.height / 1.7;
      const chosen = choiceFor(r, id, s);
      const ground = STEP_SURFACES.find((x) => x === chosen.surface);
      const shoe = STEP_SHOES.find((x) => x === chosen.shoes) ?? dress.shoe;
      const steps: (Footfall & { surface: StepSurface })[] = [];
      const moves: { from: number; to: number; energy: number }[] = [];
      const places: { frame: number; at: Vec3 }[] = [];
      for (const [a, b] of stirring(w, from, to)) {
        const seen = Array.from({ length: b - a + 1 }, (_v, i) => w.at(a + i));
        const view = r.view(s, a);
        const p = seen[0].body;
        if (view && Math.hypot(...[0, 1, 2].map((i) => p[i] - view.position[i])) > TOO_FAR_M) continue;
        const body = seen.map((x) => x.body);
        for (let i = 0; i < body.length; i += 6) places.push({ frame: a + i, at: body[i] });
        const input = { from: a, fps: r.fps * s.speed, size, body };
        const gone = (frame: number) => r.desk.hidden(id, Math.round(frame));
        if (o.steps)
          for (const f of footfalls({
            ...input,
            feet: w.at(a).feet.map((_f, k) => seen.map((x) => x.feet[k])),
          }))
            if (!gone(f.frame)) steps.push({ ...f, surface: ground ?? r.surfaceAt(s, f.at, f.frame) });
        if (o.clothes && w.hands.length)
          for (const m of bodyMoves({ ...input, hands: w.hands.map((_h, k) => seen.map((x) => x.hands[k])) }))
            if (!gone(m.from)) moves.push(m);
      }
      const { name } = w.meta;
      const film = (frame: number) => (frame - from) / s.speed;
      const seconds = (frame: number, first: number) =>
        Math.round((Math.max(0, frame - first) / s.speed / r.fps) * 1000) / 1000;
      heard?.({ who: id, shot: s.shot.id, steps });
      for (const surface of new Set(steps.map((x) => x.surface))) {
        const mine = steps.filter((x) => x.surface === surface).slice(0, 400);
        const first = mine[0].frame;
        out.push({
          part: 'STEPS',
          key: `steps:${s.shot.id}:${id}:${surface}`,
          name: `${name}: steps, ${surface.toLowerCase()}`,
          scene: s.film.scene,
          source: {
            generator: 'sfx.steps_in_time',
            params: {
              surface,
              shoe,
              weight: dress.weight,
              steps: mine.map((x) => ({
                at: seconds(x.frame, first),
                gait: x.gait,
                force: Math.round(x.force * 100) / 100,
                foot: x.foot,
              })),
            },
            seed: seedOf(`${name} ${surface}`),
          },
          shot: s.shot.id,
          at: film(first),
          bus: 'EFFECTS',
          gain: chosen.level ?? 0,
          heard: r.heardAt(
            s,
            first,
            mine.map((x) => ({ frame: x.frame, at: x.at })),
          ),
        });
      }
      if (moves.length) {
        const first = moves[0].from;
        const near = places.filter((p) => p.frame >= first - 6);
        out.push({
          part: 'CLOTHES',
          key: `clothes:${s.shot.id}:${id}`,
          name: `${name}: clothes`,
          scene: s.film.scene,
          source: {
            generator: 'sfx.moves_in_time',
            params: {
              fabric: dress.fabric,
              moves: moves.slice(0, 200).map((m) => ({
                at: seconds(m.from, first),
                seconds: Math.max(0.12, Math.min(4, seconds(m.to, m.from) + 0.1)),
                energy: Math.round(m.energy * 100) / 100,
              })),
            },
            seed: seedOf(`${name} clothes`),
          },
          shot: s.shot.id,
          at: film(first),
          bus: 'EFFECTS',
          // felt more than heard: the steps are what one listens to
          gain: (chosen.level ?? 0) - 5,
          heard: r.heardAt(s, first, near.length ? near : places.slice(-1)),
        });
      }
    }
  }
  return out;
}
