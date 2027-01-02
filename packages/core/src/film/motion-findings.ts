import { filmShape } from '../character/blueprint';
import { requireActor } from '../desk/characters/rig';
import { pinBone } from '../armature/pins';
import { partWords, PIN_NEAR, pinMisses, pinsOf } from '../clips/pins';
import { attachSpans, HOLD_PREFIX } from '../desk/characters/attach';
import { DeskScene, inPicture, projectPoint } from '../desk/layout';
import type { SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import { readBy } from '../eval/reads';
import type { Mat4, Vec3 } from '../math/types';
import { length3, normalize3 } from '../math/vec3';
import { filmCall, type FilmCall } from './calls';
import type { FilmFinding, FilmSeverity } from './checks';
import { MotionReader, type FootAt, type SeenAt, type SeenFigure } from './motion-check';
import { filmTimeline, type FilmShot } from './timeline';

/*
 * What only watching the film would show: feet that slide, sink or hover, joints that snap, an arm through a body,
 * somebody who stands like a statue. Every shot is gone through frame by frame, with the people it shows as large
 * as it shows them; what is out of the picture, behind something or tiny is no finding.
 */

export const FILM_MOTION_SEVERITY = {
  foot_slides: 'warning',
  foot_sinks: 'warning',
  foot_floats: 'warning',
  joint_snaps: 'warning',
  limb_through_body: 'warning',
  hand_off_thing: 'warning',
  pin_missed: 'warning',
  pin_lost: 'warning',
  jumps_in_shot: 'error',
  stands_frozen: 'warning',
} as const satisfies Record<string, FilmSeverity>;
export type FilmMotionCode = keyof typeof FILM_MOTION_SEVERITY;

/** All lengths are for somebody of 1.7 m and go with the size. */
const LIMITS = {
  /** A sole this low over the ground carries (m). */
  down: 0.016,
  /** Farther than this nobody's weight may slide (m): a stand under all of it, and a single foot beside another. */
  slide: 0.02,
  drag: 0.04,
  /** Shorter than this (s) no foot is seen to slide. */
  moment: 0.12,
  /** A sole that lies on the ground turns no farther than this in one go (degrees). */
  swivel: 40,
  /** Slower than this (m/s) a foot that is down stands; faster it is on its way. */
  stands: 0.9,
  /** Deeper in the ground, or higher over it, than this shows (m). */
  sink: 0.03,
  float: 0.035,
  /** Longer than this (s) nobody is in the air who jumps. */
  air: 0.7,
  /** A joint turns no faster than this (degrees a second), a neck and a back no faster than that. */
  turn: 1250,
  trunk: 700,
  /** A turn of so many degrees at once, so many times what comes before and after it, is a pop. */
  pop: 16,
  popTimes: 4,
  /** An arm this deep in a body (m), for so many frames. */
  into: 0.03,
  intoFrames: 3,
  /** Somebody goes so far in a frame (m), and so many times farther than in those beside it. */
  jump: 0.25,
  jumpTimes: 4,
  /** A thing goes so far to a hand that takes it (m). */
  leap: 0.06,
  /** Metres a thing flies to a hand further than the hand comes for it. */
  flies: 0.3,
  /** Nobody moves for longer than this (s) by more than that (m); only people this large in the picture count. */
  still: 1.5,
  stir: 0.0012,
  stillLarge: 0.2,
} as const;

const TRUNK_JOINTS = new Set(['spine', 'chest', 'neck', 'head']);
/** Legs start and stop at once by nature: where the ground takes a foot, and gives it free. */
const LEG_JOINT = /^(?:thigh|shin|foot|upper_leg|lower_leg)/;

const WORDS: Readonly<Record<string, string>> = {
  upper_arm: 'upper arm',
  forearm: 'forearm',
  hand: 'hand',
  thigh: 'thigh',
  shin: 'shin',
  foot: 'foot',
};
/** A bone in words: 'left forearm'. */
function boneWords(bone: string): string {
  const [name, side] = bone.split('.');
  const word = WORDS[name] ?? name.replace(/_/g, ' ');
  return side === 'L' ? `left ${word}` : side === 'R' ? `right ${word}` : word;
}
const cm = (m: number): string => `${Math.max(1, Math.round(m * 100))} cm`;
const flat = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Something seen in one shot, before it is a finding. */
interface Fault {
  code: FilmMotionCode;
  /** How bad it is among those of its kind. */
  by: number;
  /** Scene frames: where it is worst, and where it begins and ends. */
  frame: number;
  from: number;
  to: number;
  message: string;
  fix: string;
  call?: FilmCall;
  /** The place it is seen at, for whether it is seen at all. */
  at?: Vec3;
}

/** How far a foot that is down at two frames goes between them: the slowest of its points on the ground. */
function slip(a: FootAt, b: FootAt, size: number): number | null {
  if (a.over > LIMITS.down * size || b.over > LIMITS.down * size) return null;
  const low = Math.min(...b.at.map((p) => p[2]));
  const wasLow = Math.min(...a.at.map((p) => p[2]));
  const on = b.at.map((p, j) => p[2] < low + 0.01 * size && a.at[j][2] < wasLow + 0.02 * size);
  const ways = b.at.flatMap((p, j) => (on[j] ? [flat(p, a.at[j])] : []));
  // a sole that turns where it lies goes nowhere: its middle stays
  if (on[0] && on[1]) ways.push(flat(middle(b), middle(a)));
  return ways.length ? Math.min(...ways) : null;
}

const middle = ({ at }: FootAt): Vec3 => [(at[0][0] + at[1][0]) / 2, (at[0][1] + at[1][1]) / 2, at[0][2]];

/** How far a sole that lies flat on the ground at two frames turns between them (degrees). */
function swivel(a: FootAt, b: FootAt, size: number): number {
  const lies = (x: FootAt): boolean => x.at[0][2] - Math.min(...x.at.map((p) => p[2])) < 0.01 * size;
  if (a.over > LIMITS.down * size || b.over > LIMITS.down * size || !lies(a) || !lies(b)) return 0;
  const [u, v] = [a, b].map((x) => Math.atan2(x.at[1][1] - x.at[0][1], x.at[1][0] - x.at[0][0]));
  return ((((v - u) * 180) / Math.PI + 540) % 360) - 180;
}

/** Whether a foot stays where it is at a frame, rather than being on its way. */
function rests(spell: readonly SeenAt[], i: number, k: number, fps: number, size: number): boolean {
  const at = (j: number): Vec3 => middle(spell[j].feet[k]);
  const [a, b] = [Math.max(0, i - 1), Math.min(spell.length - 1, i + 1)];
  return b > a && (length3(minus(at(b), at(a))) * fps) / (b - a) < 0.25 * size;
}

/** The feet of somebody in one spell of being seen. */
function feetFaults(f: SeenFigure, spell: SeenAt[], fps: number): Fault[] {
  const out: Fault[] = [];
  const { size } = f;
  const ground = (s: SeenAt, t: SeenAt): FilmCall =>
    filmCall('anim.ground', { actor: f.name, from: s.frame, to: t.frame });
  const slides: { a: number; b: number; way: number; foot: number; all: boolean }[] = [];
  const count = f.legs.length;
  // all the weight of somebody slides: no foot that is down stands still
  let run: { a: number; way: number; foot: number } | null = null;
  const end = (b: number): void => {
    // (for a moment, as it touches down or leaves, a foot is on its way)
    if (run && run.way > LIMITS.slide * size && (b - run.a + 1) / fps > LIMITS.moment) {
      // a foot that is down all the while goes as far as it gets from there, not the sum of its trembling
      for (let k = 0; k < count; k++) {
        let far = 0;
        for (let j = run.a; j <= b && far < run.way; j++)
          far = Math.max(far, slip(spell[run.a - 1].feet[k], spell[j].feet[k], size) ?? Infinity);
        if (far < run.way) [run.way, run.foot] = [far, k];
      }
      // (on its tips it leaves, and the other one takes the weight)
      const [heel, , toe] = spell[b].feet[run.foot].at;
      const tips = heel[2] - toe[2] > 0.06 * size;
      if (run.way > (tips ? LIMITS.drag : LIMITS.slide) * size)
        slides.push({ a: run.a, b, way: run.way, foot: run.foot, all: true });
    }
    run = null;
  };
  for (let i = 1; i < spell.length; i++) {
    const [p, q] = [spell[i - 1], spell[i]];
    let least = Infinity;
    let foot = 0;
    if (p.upright && q.upright)
      for (let k = 0; k < count; k++) {
        const d = slip(p.feet[k], q.feet[k], size);
        if (d !== null && d < least) [least, foot] = [d, k];
      }
    // (a landing foot brakes, and one that leaves is on its way: a frame of each is no slide)
    if (least === Infinity || least < 0.0012 * size) end(i - 1);
    else if (run) run.way += least;
    else run = { a: i, way: least, foot };
  }
  end(spell.length - 1);
  // one foot is dragged while another stands (how it touches down and leaves belongs to the step)
  const edge = Math.max(1, Math.round((LIMITS.moment * fps) / 1.5));
  for (let k = 0; k < count; k++) {
    let a = -1;
    for (let i = 1; i <= spell.length; i++) {
      const q = spell[i];
      const d = q && q.upright ? slip(spell[i - 1].feet[k], q.feet[k], size) : null;
      if (d !== null && d * fps < LIMITS.stands * size) {
        if (a < 0) a = i - 1;
        continue;
      }
      // (from where it came down, not the sum of its trembling)
      let way = 0;
      if (a >= 0)
        for (let j = a + edge + 1; j < i - edge; j++)
          way = Math.max(way, slip(spell[a + edge].feet[k], spell[j].feet[k], size) ?? 0);
      if (way > LIMITS.drag * size) slides.push({ a, b: i - 1, way, foot: k, all: false });
      a = -1;
    }
  }
  const worst = slides.sort((x, y) => Number(y.all) - Number(x.all) || y.way - x.way)[0];
  if (worst) {
    const [s, t] = [spell[worst.a], spell[worst.b]];
    out.push({
      code: 'foot_slides',
      by: worst.way,
      frame: s.frame,
      from: s.frame,
      to: t.frame,
      at: t.feet[worst.foot].at[1],
      message:
        `The ${boneWords(f.legs[worst.foot])} of ${f.name} slides ${cm(worst.way)} over the ground ` +
        `while ${worst.all ? 'it carries' : 'it is down'}`,
      fix: `anim.ground holds it; where ${f.name} should go there, give a walk (desk.actor_move) in place of moving the body`,
      call: ground(s, t),
    });
  }
  // a whole sole turned round on the ground, in one go
  for (let k = 0; k < count; k++) {
    let a = 0;
    let turn = 0;
    for (let i = 1; i <= spell.length; i++) {
      const q = spell[i];
      const by = q?.upright ? swivel(spell[i - 1].feet[k], q.feet[k], size) : 0;
      if (Math.abs(by) > 0.5 && by * turn >= 0) {
        if (!turn) a = i - 1;
        turn += by;
        continue;
      }
      if (Math.abs(turn) > LIMITS.swivel)
        out.push({
          code: 'foot_slides',
          by: Math.abs(turn) / 1000,
          frame: spell[a].frame,
          from: spell[a].frame,
          to: spell[i - 1].frame,
          at: spell[i - 1].feet[k].at[1],
          message: `The ${boneWords(f.legs[k])} of ${f.name} turns by ${Math.round(Math.abs(turn))}° flat on the ground`,
          fix: 'Let them step round: a turn of its own (desk.actor_face) that begins once the last step of the walk is made',
        });
      turn = 0;
    }
  }
  // (a foot on its way brushes what lies there, and nobody stands on the feet of who sits)
  const sinks = (s: SeenAt, i: number, k: number): boolean =>
    s.upright && -s.feet[k].over > LIMITS.sink * size && rests(spell, i, k, fps, size);
  let sunk: { s: SeenAt; k: number } | null = null;
  spell.forEach((s, i) =>
    s.feet.forEach((x, k) => {
      if (sinks(s, i, k) && (!sunk || x.over < sunk.s.feet[sunk.k].over)) sunk = { s, k };
    }),
  );
  const deep = sunk as { s: SeenAt; k: number } | null;
  if (deep) {
    const { s, k } = deep;
    const list = spell.filter((x, i) => sinks(x, i, k));
    out.push({
      code: 'foot_sinks',
      by: -s.feet[k].over,
      frame: s.frame,
      from: list[0].frame,
      to: list[list.length - 1].frame,
      at: s.feet[k].at[1],
      message: `The ${boneWords(f.legs[k])} of ${f.name} is ${cm(-s.feet[k].over)} in the ground`,
      fix: 'anim.ground lifts it out; on a step or a bump, place the figure on top of it (film.stage)',
      call: filmCall('anim.ground', {
        actor: f.name,
        from: list[0].frame,
        to: Math.max(list[0].frame + 1, list[list.length - 1].frame),
        hold: false,
      }),
    });
  }
  // in the air for longer than a jump lasts
  let a = -1;
  for (let i = 0; i <= spell.length; i++) {
    const s = spell[i];
    if (s && s.upright && count && Math.min(...s.feet.map((x) => x.over)) > LIMITS.float * size) {
      if (a < 0) a = i;
      continue;
    }
    if (a >= 0 && (i - a) / fps > LIMITS.air) {
      const part = spell.slice(a, i);
      const over = (x: SeenAt): number => Math.min(...x.feet.map((y) => y.over));
      const top = part.reduce((x, y) => (over(y) > over(x) ? y : x));
      out.push({
        code: 'foot_floats',
        by: over(top),
        frame: top.frame,
        from: part[0].frame,
        to: part[part.length - 1].frame,
        at: top.feet[0].at[1],
        message: `${f.name} stands ${cm(over(top))} over the ground for ${((i - a) / fps).toFixed(1)} s`,
        fix: 'Put the figure down with film.stage or desk.actor_move; who flies needs nothing',
      });
    }
    a = -1;
  }
  return out;
}

/** Joints that turn faster than a body can, or all at once. */
function jointFaults(f: SeenFigure, spell: SeenAt[], fps: number): Fault[] {
  const deg = (i: number, j: number): number =>
    i > 0 && i < spell.length ? (spell[i].turned[j] * 180) / Math.PI : 0;
  let worst: { i: number; j: number; by: number; turn: number } | null = null;
  // (who sits down in one frame has more wrong than a joint: the jump of the body is told then)
  for (let j = 0; j < f.joints.length; j++) {
    const most = (TRUNK_JOINTS.has(f.joints[j]) ? LIMITS.trunk : LIMITS.turn) / fps;
    for (let i = 1; i < spell.length; i++) {
      const turn = deg(i, j);
      if (turn < LIMITS.pop) continue;
      const beside = Math.max(deg(i - 1, j), deg(i + 1, j));
      const pop =
        !LEG_JOINT.test(f.joints[j]) &&
        turn > (LIMITS.pop * 24) / fps &&
        turn > LIMITS.popTimes * beside &&
        i > 1 &&
        i < spell.length - 1;
      if (!pop && turn < most) continue;
      const by = Math.max(turn / most, pop ? turn / LIMITS.pop / 2 : 0);
      if (!worst || by > worst.by) worst = { i, j, by, turn };
    }
  }
  if (!worst) return [];
  const { i, j, by, turn } = worst;
  const s = spell[i];
  return [
    {
      code: 'joint_snaps',
      by,
      frame: s.frame,
      from: s.frame - 1,
      to: s.frame,
      message: `The ${boneWords(f.joints[j])} of ${f.name} turns by ${Math.round(turn)}° from one frame to the next`,
      fix:
        `Look at the keys and strips of ${f.name} at scene frame ${s.frame}: let the movement before it end earlier, ` +
        'or the one after it blend in over some frames (action.apply blend_in, nla.strip_update blend_in)',
    },
  ];
}

/** Somebody who is at another place from one frame to the next. */
function jumpFaults(f: SeenFigure, spell: SeenAt[]): Fault[] {
  const way = (i: number): number =>
    i > 0 && i < spell.length ? length3(minus(spell[i].origin, spell[i - 1].origin)) : 0;
  const out: Fault[] = [];
  for (let i = 1; i < spell.length; i++) {
    const d = way(i);
    if (d < LIMITS.jump * f.size || d < LIMITS.jumpTimes * Math.max(way(i - 1), way(i + 1))) continue;
    out.push({
      code: 'jumps_in_shot',
      by: d,
      frame: spell[i].frame,
      from: spell[i].frame - 1,
      to: spell[i].frame,
      message: `${f.name} is ${d.toFixed(2)} m farther from one frame to the next, in the middle of the shot`,
      fix: 'Cut the shot there (film.shot_split), or let them walk the way (desk.actor_move)',
    });
  }
  return out;
}

const minus = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** An arm that is in a body for some frames. */
function bodyFaults(f: SeenFigure, spell: SeenAt[], name: (id: string) => string): Fault[] {
  const deep = spell.filter((s) => (s.into?.depth ?? 0) > LIMITS.into * f.size);
  if (deep.length < LIMITS.intoFrames) return [];
  const top = deep.reduce((a, b) => (b.into!.depth > a.into!.depth ? b : a));
  const { limb, whose, part, depth } = top.into!;
  return [
    {
      code: 'limb_through_body',
      by: depth,
      frame: top.frame,
      from: deep[0].frame,
      to: deep[deep.length - 1].frame,
      message:
        `The ${boneWords(limb)} of ${f.name} goes ${cm(depth)} into ` +
        (whose === f.id ? `their own ${boneWords(part)}` : `the ${boneWords(part)} of ${name(whose)}`),
      fix:
        whose === f.id
          ? `Turn the upper arm outwards there (pose.bone_transform_set), or give the hands another place (anim.reach)`
          : `action.together keeps two people at arm's length; else put them farther apart (film.stage)`,
    },
  ];
}

/** Everybody in a picture stands still for too long: even who listens breathes. */
function frozenFault(
  doc: SceneDoc,
  figures: readonly SeenFigure[],
  [from, to]: [number, number],
  fps: number,
): Fault | null {
  const most = Math.ceil(LIMITS.still * fps);
  if (to - from < most) return null;
  // whether anything of anybody has gone anywhere, by frame, looked at from the frame the stillness began
  const at = new Map<number, { f: SeenFigure; s: SeenAt }[]>();
  for (const f of figures)
    for (const spell of f.spells)
      for (const s of spell)
        if (s.large >= LIMITS.stillLarge) at.set(s.frame, [...(at.get(s.frame) ?? []), { f, s }]);
  let began = from;
  let best: [number, number] | null = null;
  for (let frame = from; frame <= to + 1; frame++) {
    const now = at.get(frame);
    const then = at.get(began);
    const still =
      !!now?.length &&
      now.length === then?.length &&
      now.every(({ f, s }) => {
        const was = then.find((x) => x.f === f)?.s;
        return !!was && s.lively.every((p, j) => length3(minus(p, was.lively[j])) < LIMITS.stir * f.size);
      });
    if (still) continue;
    if (at.get(began)?.length && frame - began > most && (!best || frame - began > best[1] - best[0]))
      best = [began, frame - 1];
    began = frame;
  }
  if (!best) return null;
  const who = at.get(best[0])!.map((x) => x.f.name);
  const first = at.get(best[0])![0].f.id;
  // (mannequins and animals have no face that could idle)
  const idles = !!filmShape(requireActor(doc, first).film ?? '');
  const span = { from: best[0], to: best[1] };
  return {
    code: 'stands_frozen',
    by: best[1] - best[0],
    frame: best[0],
    from: best[0],
    to: best[1],
    message:
      `${who.join(' and ')} ${who.length > 1 ? 'do' : 'does'} not move at all ` +
      `for ${((best[1] - best[0]) / fps).toFixed(1)} s, not even breathing`,
    fix: idles
      ? 'character.idle lets them breathe, blink and shift their look'
      : 'anim.noise with the preset alive lets them breathe',
    call: idles
      ? filmCall('character.idle', { character: who[0], ...span })
      : filmCall('anim.noise', { objects: [who[0]], preset: 'alive', ...span }),
  };
}

/** Parts that do not get to where they are pinned, and pins on what is not there any more (anim.pin). */
function pinFaults(doc: SceneDoc, f: SeenFigure, from: number, to: number): Fault[] {
  const pins = pinsOf(doc.getObject(f.id))
    .filter((p) => p.from <= to && p.until >= from)
    .map((p) => ({ ...p, from: Math.max(from, p.from), until: Math.min(to, p.until) }));
  if (!pins.length) return [];
  const misses = pinMisses(doc, f.id, pins, 48);
  const within = readBy(doc, [f.id]);
  return pins.flatMap((p): Fault[] => {
    const miss = misses.get(p.id);
    const frame = miss?.frame ?? p.from;
    const at = placeOf(
      new FrameState(doc, frame, null, { within }).boneMatrix(f.id, pinBone(p.part))?.matrix,
    );
    const seen = { frame, ...(at ? { at } : {}) };
    if (!miss)
      return [
        {
          code: 'pin_lost',
          by: p.until - p.from,
          ...seen,
          from: p.from,
          to: p.until,
          message: `The ${partWords(p.part)} of ${f.name} is pinned to something that is gone and holds on to nothing`,
          fix: 'Take the pin out, or pin it to what stands there now (anim.pin_update with object and point)',
          call: filmCall('anim.pin_remove', { actor: f.name, pins: [p.id] }),
        },
      ];
    if (!miss.frames || miss.metres <= PIN_NEAR * Math.max(1, f.size)) return [];
    return [
      {
        code: 'pin_missed',
        by: miss.metres,
        ...seen,
        from: miss.frames[0],
        to: miss.frames[1],
        message: `The ${partWords(p.part)} of ${f.name} stays ${cm(miss.metres)} short of where it is pinned (${p.id})`,
        fix: `The body is too far away there: bring it nearer, or end the pin before (anim.pin_update {"actor": "${f.name}", "pins": ["${p.id}"], "until": ${Math.max(p.from, miss.frames[0] - 1)}})`,
      },
    ];
  });
}

const placeOf = (m: Mat4 | null | undefined): Vec3 | null => (m ? [m[12], m[13], m[14]] : null);

/** Things that leap to a hand that takes them, or away from one that lets go. */
function* thingFaults(doc: SceneDoc, desk: DeskScene, s: FilmShot): Generator<void, Fault[]> {
  const out: Fault[] = [];
  const from = Math.round(s.shot.frame_start);
  const to = Math.round(s.shot.frame_end);
  for (const o of doc.listObjects()) {
    const holds = attachSpans(doc, o.id, HOLD_PREFIX);
    if (!holds.length) continue;
    const frames = new Set(
      holds.flatMap((h) => [Math.ceil(h.grab), Math.ceil(h.release)]).filter((f) => f > from && f <= to),
    );
    const within = readBy(doc, [o.id]);
    for (const h of holds) {
      if (!(h.start < h.grab && h.start >= from && h.grab <= to)) continue;
      const states = [h.start - 1, h.start, h.grab].map((f) => new FrameState(doc, f, null, { within }));
      const [before, start, end] = states.map((x) => placeOf(x.world(o.id)));
      const [there, grabs] = states
        .slice(1)
        .map((x) => placeOf(x.boneMatrix(h.constraint.target!, h.constraint.subtarget)?.matrix));
      const view = desk.camera(s.shot.camera!, h.grab);
      yield;
      if (!before || !start || !end || !there || !grabs || !view || !inPicture(projectPoint(view, end)))
        continue;
      // what is thrown comes by itself
      const moving = length3(minus(start, before)) > LIMITS.leap / 2;
      const flies = length3(minus(end, start)) - length3(minus(grabs, there));
      if (moving || flies < LIMITS.flies) continue;
      const who = doc.getObject(h.constraint.target!)?.name ?? 'somebody';
      out.push({
        code: 'hand_off_thing',
        by: flies,
        frame: h.start,
        from: h.start,
        to: h.grab,
        at: end,
        message: `${o.name} flies ${cm(flies)} through the air to the hand of ${who}`,
        fix: `Let the hand come for it first: anim.reach {"actor": "${who}", "object": "${o.name}", "frame": ${h.grab}}, then desk.actor_hold again`,
      });
    }
    for (const frame of frames) {
      const [a, b, c, d] = [frame - 2, frame - 1, frame, frame + 1].map((f) =>
        placeOf(new FrameState(doc, f, null, { within }).world(o.id)),
      );
      const view = desk.camera(s.shot.camera!, frame);
      yield;
      if (!a || !b || !c || !d || !view || !inPicture(projectPoint(view, c))) continue;
      const leap = length3(minus(c, b)) - Math.max(length3(minus(b, a)), length3(minus(d, c)));
      if (leap < LIMITS.leap) continue;
      const hold = holds.find((h) => Math.abs(h.grab - frame) < 1 || Math.abs(h.release - frame) < 1);
      const who = (hold && doc.getObject(hold.constraint.target!)?.name) ?? 'somebody';
      out.push({
        code: 'hand_off_thing',
        by: leap,
        frame,
        from: frame - 1,
        to: frame,
        at: c,
        message: `${o.name} leaps ${cm(leap)} at once where the hand of ${who} takes it or lets it go`,
        fix: `Let the hand be at it at that frame: anim.reach {"actor": "${who}", "object": "${o.name}", "frame": ${frame}}, then desk.actor_hold again`,
      });
    }
  }
  return out;
}

export interface MotionCheckOptions {
  /** Only these shots (ids) or the shots of these script scenes. */
  shots?: readonly string[];
  scenes?: readonly string[];
  desk?: DeskScene;
}

/** What is wrong with the movement of the people in each shot, the worst of each kind for everybody; in pieces. */
export function* motionSteps(doc: SceneDoc, o: MotionCheckOptions = {}): Generator<void, FilmFinding[]> {
  const film = filmTimeline(doc);
  const desk = o.desk ?? new DeskScene(doc);
  const reader = new MotionReader(doc, desk);
  const out: FilmFinding[] = [];
  for (const s of film.shots) {
    if (!s.shot.camera || !doc.getObject(s.shot.camera)) continue;
    if (o.shots?.length && !o.shots.includes(s.shot.id)) continue;
    if (!o.shots?.length && o.scenes?.length && !o.scenes.includes(s.film.scene)) continue;
    // as long as the film shows it: a shot held on its last frame stands still on purpose
    const from = Math.round(s.shot.frame_start);
    const to = Math.max(from, Math.round(s.shot.frame_end));
    const fps = film.fps * Math.max(0.1, s.speed);
    const motion = yield* reader.shot(s.shot.camera, from, to);
    const faults: Fault[] = [];
    for (const f of motion.figures) {
      const mine = f.spells.flatMap((spell) => [
        ...feetFaults(f, spell, fps),
        ...jointFaults(f, spell, fps),
        ...jumpFaults(f, spell),
        ...bodyFaults(f, spell, (id) => desk.name(id)),
      ]);
      mine.push(...pinFaults(doc, f, from, to));
      const jumps = new Set(mine.filter((x) => x.code === 'jumps_in_shot').map((x) => x.frame));
      const kinds = new Map<FilmMotionCode, Fault>();
      for (const x of mine) {
        if (x.code === 'joint_snaps' && jumps.has(x.frame)) continue;
        if (x.at && !shown(desk, s.shot.camera, x)) continue;
        const best = kinds.get(x.code);
        if (!best || x.by > best.by) kinds.set(x.code, x);
      }
      faults.push(...kinds.values());
    }
    const frozen = frozenFault(doc, motion.figures, motion.frames, fps);
    if (frozen) faults.push(frozen);
    faults.push(...(yield* thingFaults(doc, desk, s)));
    for (const x of faults)
      out.push({
        code: x.code,
        severity: FILM_MOTION_SEVERITY[x.code],
        shot: s.shot.id,
        strip: null,
        frame: s.start + Math.round((x.frame - from) / Math.max(0.1, s.speed)),
        message: `${x.message} (shot ${s.shot.name}, scene frame${x.to > x.from ? `s ${x.from} to ${x.to}` : ` ${x.frame}`})`,
        fix: x.fix,
        ...(x.call ? { call: x.call } : {}),
      });
  }
  return out;
}

/** Whether a place is in the picture at a frame and nothing of the set stands before it. */
function shown(desk: DeskScene, camera: string, x: Fault): boolean {
  const view = desk.camera(camera, x.frame);
  if (!view || !inPicture(projectPoint(view, x.at!))) return false;
  const way = minus(x.at!, view.position);
  const far = length3(way);
  return !desk.viewRays(x.frame).rc.cast(view.position, normalize3(way), far - 0.12, {});
}
