import type { ObjectData } from '../../doc/types';
import { DESK_PROPS } from '../../desk/props';
import { boltSchema, strikeFrames } from '../../fx/energy/bolt';
import { dissolveSchema } from '../../fx/energy/dissolve';
import { crowdOf, type CrowdData } from '../../fx/crowd/data';
import type { CreatureName } from '../../fx/crowd/creatures';
import { Way } from '../../fx/crowd/place';
import { SHATTER_KIND_PROP, SHATTER_PROP, type ShatterKind } from '../../fx/shatter/operators';
import { shatterSchema } from '../../fx/shatter/simulate';
import type { Vec3 } from '../../math/types';
import { transformPoint3 } from '../../math/vec3';
import { seedOf, type SoundCue, type SoundSource } from './cue';
import { lasting } from './lasting';
import type { PictureReader, SceneRun } from './reader';

/*
 * What strikes, crackles, breaks and dissolves in the picture, and what crowds and flocks sound like. Each is
 * heard when it is seen, but thunder: that needs three seconds for a kilometre.
 */

/** Metres sound goes in a second. */
const SOUND_MPS = 343;
/** How far away a flash is taken to be in a shot that has no camera yet. */
const NO_CAMERA_M = 150;

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
const round = (v: number, d = 2): number => Math.round(v * 10 ** d) / 10 ** d;
const nameOf = (o: ObjectData): string => o.name.replace(/[_.\d]+$/, '');

const base = (run: SceneRun, name: string) => ({
  part: 'EFFECTS' as const,
  scene: run.scene,
  name,
  bus: 'EFFECTS' as const,
});

/** Something that happens at a frame of the scene, in the shot that shows it. */
function moment(
  r: PictureReader,
  run: SceneRun,
  key: string,
  name: string,
  frame: number,
  at: Readonly<Vec3>,
  source: SoundSource,
  gain: number,
): SoundCue[] {
  const [shown] = r.shownAt(frame, run.scene);
  if (!shown || !run.shots.includes(shown.shot)) return [];
  return [
    {
      ...base(run, name),
      key: `effect:${run.scene}:${key}`,
      source: { ...source, seed: seedOf(key) },
      gain,
      shot: shown.shot.shot.id,
      at: shown.at,
      accent: true,
      heard: r.heardAt(shown.shot, frame, [{ frame, at }]),
    },
  ];
}

// ------------------------------------------------------------------------------------------ bolts

/** How far away thunder sounds (0 here … 1 on the horizon) for something so many metres away. */
export const thunderDistance = (m: number): number => round(clamp(Math.log2(Math.max(1, m) / 40) / 7, 0, 1));

/** The place on the way from a to b that is nearest to p. */
function nearest(a: Readonly<Vec3>, b: Readonly<Vec3>, p: Readonly<Vec3>): Vec3 {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const long = d[0] ** 2 + d[1] ** 2 + d[2] ** 2 || 1;
  const t = clamp(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / long, 0, 1);
  return [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
}

function boltCues(r: PictureReader, run: SceneRun, o: ObjectData): SoundCue[] {
  const m = o.modifiers.find((x) => x.type === 'BOLT');
  const p = m && boltSchema.safeParse(m.params).data;
  if (!p) return [];
  const ends = (frame: number): [Vec3, Vec3] => {
    const a = r.desk.origin(o.id, frame);
    if (!p.target || !r.objects.has(p.target))
      return [a, transformPoint3(r.desk.world(o.id, frame), p.to as Vec3)];
    const t = r.desk.origin(p.target, frame);
    return [a, [t[0] + p.to[0], t[1] + p.to[1], t[2] + p.to[2]]];
  };
  if (p.kind === 'LIGHTNING')
    return strikeFrames(p, r.fps).flatMap((frame, n) => {
      const [shown] = r.shownAt(frame, run.scene);
      if (!shown || !run.shots.includes(shown.shot)) return [];
      const [a, b] = ends(frame);
      const eye = r.view(shown.shot, frame)?.position;
      const at = eye ? nearest(a, b, eye) : b;
      const far = eye ? Math.hypot(at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]) : NO_CAMERA_M;
      const { pan } = r.heardAt(shown.shot, frame, [{ frame, at }]);
      const distance = thunderDistance(far);
      return [
        {
          ...base(run, 'Thunder'),
          key: `effect:${run.scene}:${o.id}:${n}`,
          source: {
            generator: 'sfx.thunder',
            params: { distance },
            seed: seedOf(`${o.id} ${n}`),
          },
          // the sound itself is quieter and duller the farther away it is; what strikes right here is so loud
          // that the limiter would press the whole film down with it
          gain: round(-5 * (1 - distance)),
          shot: shown.shot.shot.id,
          at: shown.at + (far / SOUND_MPS) * r.fps,
          accent: true,
          heard: { envelope: [], pan: round(pan) },
          ...(r.place(run.scene).inside ? { lowpass: 1400 } : {}),
        },
      ];
    });
  const last = p.length === null ? Infinity : p.frame + p.length;
  const middle = (frame: number): Vec3 => {
    const [a, b] = ends(frame);
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  };
  const cue = lasting(r, run, p.frame, last, middle);
  if (!cue) return [];
  const seconds = cue.length / r.fps;
  const beam = p.kind === 'BEAM';
  // (an arc sounds as long as it is asked to, up to ten seconds; a beam goes round)
  const once = !beam && seconds <= 10;
  return [
    {
      ...base(run, nameOf(o)),
      ...cue,
      key: `effect:${run.scene}:${run.part}:${o.id}`,
      source: {
        generator: 'sfx.laser',
        params: {
          kind: beam ? 'BEAM' : 'ZAP',
          size: 0.5,
          seconds: beam ? 6 : round(clamp(seconds, 0.1, 10)),
        },
        seed: seedOf(o.id),
      },
      gain: beam ? -7 : -4,
      ...(once ? { loop: false, length: undefined } : {}),
      fade_in: beam ? 4 : 0,
      fade_out: once ? 0 : 4,
    },
  ];
}

// --------------------------------------------------------------------------------- what breaks

type Breaking = { hit: SoundSource; gain: number; falls: 'STONE' | 'WOOD' | 'GLASS' | 'CERAMIC' | null };
const BREAKS: Record<ShatterKind, (size: number, fall: number) => Breaking> = {
  STONE: (size) => ({
    hit: { generator: 'sfx.impact', params: { material: 'STONE', size, force: 1 } },
    gain: 0,
    falls: 'STONE',
  }),
  BRICK: (size) => ({
    hit: { generator: 'sfx.impact', params: { material: 'STONE', size, force: 1, hollow: 0.2 } },
    gain: 0,
    falls: 'STONE',
  }),
  GLASS: (size, fall) => ({
    hit: { generator: 'sfx.glass_break', params: { kind: 'WINDOW', size, fall } },
    gain: 0,
    falls: null,
  }),
  CERAMIC: (size) => ({
    hit: { generator: 'sfx.impact', params: { material: 'CERAMIC', size, force: 0.9, hollow: 0.4 } },
    gain: -2,
    falls: 'CERAMIC',
  }),
  WOOD: (size) => ({
    hit: { generator: 'sfx.impact', params: { material: 'WOOD', size, force: 1, hollow: 0.5 } },
    gain: 0,
    falls: 'WOOD',
  }),
  ICE: (size, fall) => ({
    hit: { generator: 'sfx.glass_break', params: { kind: 'BOTTLE', size, fall } },
    gain: -2,
    falls: 'GLASS',
  }),
};

function breakCues(r: PictureReader, run: SceneRun, o: ObjectData): SoundCue[] {
  const m = o.modifiers.find((x) => x.type === 'SHATTER');
  const p = m && shatterSchema.safeParse(m.params).data;
  if (!p) return [];
  const whole = String(o.custom_props[SHATTER_PROP] ?? '').split(' ')[0];
  const kind = (o.custom_props[SHATTER_KIND_PROP] as ShatterKind | undefined) ?? 'STONE';
  const box = r.desk.bounds(r.objects.has(whole) ? whole : o.id, p.frame - 1);
  const large = Math.max(...[0, 1, 2].map((k) => box.max[k] - box.min[k]));
  const size = round(clamp(0.45 + 0.17 * Math.log2(Math.max(0.05, large)), 0.05, 1));
  const at = transformPoint3(r.desk.world(o.id, p.frame), p.impact as Vec3);
  const height = clamp((box.min[2] + box.max[2]) / 2 - (p.floor ?? box.min[2]), 0, 30);
  const breaks = (BREAKS[kind] ?? BREAKS.STONE)(size, round(clamp(height, 0, 3)));
  const name = nameOf(r.objects.get(whole) ?? o);
  const out: SoundCue[] = [];
  if (p.way === 'BURST')
    out.push(...moment(r, run, o.id, `${name} breaks`, p.frame, at, breaks.hit, breaks.gain));
  // without weight nothing comes down
  if (breaks.falls && p.gravity > 0.05) {
    const down = Math.sqrt((2 * Math.max(0.05, height)) / (9.81 * p.gravity));
    const first = p.frame + (p.way === 'BURST' ? 0.4 * down * r.fps : 0);
    const seconds = round(clamp((p.way === 'CRUMBLE' ? p.seconds : 0.5) + down + 0.4, 0.5, 15));
    out.push(
      ...moment(
        r,
        run,
        `${o.id}:pieces`,
        `${name} falls to pieces`,
        first,
        at,
        {
          generator: 'sfx.debris',
          params: {
            material: breaks.falls,
            amount: round(clamp(0.25 + (p.starts.length - 1) / 160, 0.2, 1)),
            size: round(clamp(size * 0.8, 0.05, 1)),
            seconds,
          },
        },
        p.way === 'CRUMBLE' ? 0 : -3,
      ).map((c) => ({ ...c, accent: false })),
    );
  }
  return out;
}

/** What dissolves or comes into being; the parts of a figure do it together. */
function dissolveCues(r: PictureReader, run: SceneRun, done: Set<string>, o: ObjectData): SoundCue[] {
  const m = o.modifiers.find((x) => x.type === 'DISSOLVE');
  const p = m && dissolveSchema.safeParse(m.params).data;
  if (!p) return [];
  const actor = o.custom_props[DESK_PROPS.actor];
  const root = typeof actor === 'string' ? actor : (o.parent ?? o.id);
  const key = `${root}:${p.frame}:${p.appear}`;
  if (done.has(key)) return [];
  done.add(key);
  const who = r.objects.get(typeof actor === 'string' ? actor : o.id) ?? o;
  const box = r.desk.bounds(o.id, p.frame);
  const at = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2) as Vec3;
  const seconds = p.length / r.fps;
  const burns = p.char > 0;
  return moment(
    r,
    run,
    `${root}:${p.appear ? 'appears' : 'dissolves'}`,
    `${nameOf(who)} ${p.appear ? 'appears' : burns ? 'burns away' : 'dissolves'}`,
    p.frame,
    at,
    burns
      ? { generator: 'sfx.fire', params: { kind: 'IGNITE', seconds: round(clamp(seconds + 0.5, 1, 60)) } }
      : {
          generator: 'sfx.magic',
          params: {
            kind: p.appear ? 'TRANSFORM' : 'SPARKLE',
            seconds: round(clamp(seconds, 0.3, 20)),
            pitch: 0.6,
          },
        },
    -4,
  ).map((c) => ({ ...c, accent: false }));
}

// --------------------------------------------------------------------------- crowds and flocks

interface Bed {
  source: SoundSource;
  gain: number;
  bus?: 'AMBIENCE';
}
/** Fish and butterflies are not heard. */
const FLOCKS: Partial<Record<CreatureName, (many: number) => Bed>> = {
  GULLS: (busy) => ({
    source: { generator: 'ambience.birds', params: { place: 'HARBOUR', busy } },
    gain: 3,
    bus: 'AMBIENCE',
  }),
  CROWS: (busy) => ({
    source: { generator: 'ambience.birds', params: { place: 'CROWS', busy } },
    gain: 3,
    bus: 'AMBIENCE',
  }),
  SONGBIRDS: (busy) => ({
    source: { generator: 'ambience.birds', params: { place: 'GARDEN', busy } },
    gain: 0,
    bus: 'AMBIENCE',
  }),
  GEESE: () => ({
    source: { generator: 'sfx.bird', params: { kind: 'DUCK', size: 1, phrases: 6 } },
    gain: -4,
  }),
  PIGEONS: () => ({
    source: { generator: 'sfx.wings', params: { size: 0.4, flaps: 60, pace: 9 } },
    gain: -8,
  }),
  BATS: () => ({
    source: { generator: 'sfx.wings', params: { size: 0.1, flaps: 80, pace: 12 } },
    gain: -16,
  }),
};

/** 0 a handful … 1 hundreds. */
export const howMany = (count: number): number =>
  round(clamp(Math.log2(Math.max(1, count) / 4) / 6.2, 0.05, 1));

/** What a crowd that does this sounds like: once when it begins, or for as long as it does it. */
function crowdSound(
  loops: readonly string[],
  c: { many: number; children: boolean; inside: boolean; seconds: number },
): { bed?: Bed; once?: { source: SoundSource; gain: number } } {
  const does = (re: RegExp) => loops.some((l) => re.test(l));
  const reaction = (kind: string, seconds: number) => ({
    once: {
      source: {
        generator: 'sfx.crowd_reaction',
        params: {
          kind,
          many: c.many,
          children: c.children ? 1 : 0.1,
          seconds: round(clamp(seconds, 0.8, 12)),
        },
      },
      gain: 0,
    },
  });
  if (does(/^cheer/)) return reaction('CHEER', Math.min(6, c.seconds));
  if (does(/^clap/))
    return {
      once: {
        source: {
          generator: 'sfx.applause',
          params: { many: c.many, seconds: round(clamp(c.seconds, 1.5, 40)) },
        },
        gain: 0,
      },
    };
  if (does(/^laugh/)) return reaction('LAUGH', Math.min(4, c.seconds));
  if (does(/^scared/)) return reaction('GASP', 1.4);
  const talk = does(/^talk/);
  const dance = does(/^dance/);
  if (!talk && !dance && !does(/^(?:idle_shift|look_around|walk)/)) return {};
  const place = c.children ? 'PLAYGROUND' : c.inside ? 'ROOM' : 'MARKET';
  return {
    bed: {
      source: {
        generator: 'ambience.crowd',
        params: { place, many: c.many, lively: dance ? 0.75 : talk ? 0.45 : 0.2 },
      },
      gain: talk || dance ? -4 : -9,
      bus: 'AMBIENCE',
    },
  };
}

function crowdCues(r: PictureReader, run: SceneRun, o: ObjectData, c: CrowdData): SoundCue[] {
  const { move } = c;
  const world = (frame: number) => r.desk.world(o.id, frame);
  const kind = String(c.asked?.kind ?? 'PEOPLE');
  const lay = (
    key: string,
    bed: Bed,
    first: number,
    last: number,
    at: (f: number) => Vec3,
    wide: number,
  ): SoundCue[] => {
    const cue = lasting(r, run, first, last, at, { wide, moves: move.form === 'FLOCK' });
    if (!cue) return [];
    return [
      {
        ...base(run, nameOf(o)),
        bus: bed.bus ?? 'EFFECTS',
        ...cue,
        key: `effect:${run.scene}:${run.part}:${o.id}${key}`,
        source: { ...bed.source, seed: seedOf(o.id) },
        gain: bed.gain,
        fade_in: Math.round(r.fps / 2),
        fade_out: Math.round(r.fps / 2),
      },
    ];
  };
  if (move.form === 'FLOCK') {
    const bed = FLOCKS[kind as CreatureName]?.(howMany(c.count));
    if (!bed) return [];
    const way = new Way(move.way, move.closed);
    const at = (frame: number): Vec3 => {
      const s = (move.speed * (frame - move.start)) / r.fps - move.spread[1];
      return transformPoint3(world(frame), way.at(move.closed ? s % way.length : s));
    };
    const [first, last] = move.closed
      ? [-Infinity, Infinity]
      : [move.start, move.start + ((way.length + 2 * move.spread[1]) / move.speed) * r.fps];
    return lay('', bed, first, last, at, Math.max(...move.spread));
  }
  const many = howMany(move.form === 'STANDING' ? move.places.length / 4 : c.count);
  const about = { many, children: kind === 'CHILDREN', inside: r.place(run.scene).inside };
  if (move.form === 'WALKING') {
    const way = new Way(move.way, move.closed);
    const { bed } = crowdSound([move.loop], { ...about, seconds: 1 });
    const middle = way.at(way.length / 2);
    const there = (f: number) => transformPoint3(world(f), middle);
    const first = run.shots[0];
    const steps: Bed = {
      source: {
        generator: 'sfx.crowd_steps',
        params: {
          surface: first
            ? r.surfaceAt(first, there(first.shot.frame_start), first.shot.frame_start)
            : 'STONE',
          gait: /^run/.test(move.loop) ? 'RUN' : /^march/.test(move.loop) ? 'MARCH' : 'WALK',
          many,
          weight: about.children ? 0.2 : 0.5,
        },
      },
      gain: -8,
    };
    return [
      ...(bed ? lay('', bed, -Infinity, Infinity, there, way.length / 2) : []),
      ...(move.speed > 0 ? lay(':steps', steps, -Infinity, Infinity, there, way.length / 2) : []),
    ];
  }
  const middle: Vec3 = [0, 0, 0];
  const n = Math.max(1, move.places.length / 4);
  for (let i = 0; i < move.places.length; i += 4)
    for (let k = 0; k < 3; k++) middle[k] += move.places[i + k] / n;
  let wide = 0;
  for (let i = 0; i < move.places.length; i += 4)
    wide = Math.max(wide, Math.hypot(move.places[i] - middle[0], move.places[i + 1] - middle[1]));
  middle[2] += 1.4;
  const at = (f: number) => transformPoint3(world(f), middle);
  return move.acts.flatMap((act, k) => {
    // the first of them is what they do before anything happens
    const first = k ? act.frame : -Infinity;
    const last = move.acts[k + 1]?.frame ?? Infinity;
    const { bed, once } = crowdSound(act.loops, {
      ...about,
      seconds: Number.isFinite(last - first) ? (last - first) / r.fps : 8,
    });
    if (bed) return lay(`:${k}`, bed, first, last, at, wide);
    if (!once || !Number.isFinite(first)) return [];
    return moment(
      r,
      run,
      `${o.id}:${k}`,
      `${nameOf(o)}: ${String((once.source.params as { kind?: string }).kind ?? 'applause').toLowerCase()}`,
      first + act.spread * 0.3,
      at(first),
      once.source,
      once.gain,
    ).map((x) => ({ ...x, accent: false }));
  });
}

/** The sounds of all that in some stretches of the film. */
export function happeningCues(r: PictureReader, runs: readonly SceneRun[]): SoundCue[] {
  const out: SoundCue[] = [];
  for (const run of runs) {
    const done = new Set<string>();
    for (const o of r.objects.values()) {
      const crowd = crowdOf(o);
      if (!crowd && !o.modifiers.some((m) => m.show_render && SOUNDS.has(m.type))) continue;
      if (!r.inScene(o, run)) continue;
      if (crowd) out.push(...crowdCues(r, run, o, crowd));
      out.push(...boltCues(r, run, o), ...breakCues(r, run, o), ...dissolveCues(r, run, done, o));
    }
  }
  return oneClap(out);
}

/** Frames between two strikes that are heard as one. */
const ONE_STRIKE = 3;

/** Several bolts of one moment (the arms of a strike) are one clap of thunder: that of the nearest. */
function oneClap(cues: readonly SoundCue[]): SoundCue[] {
  const thunder = cues
    .filter((c) => c.source.generator === 'sfx.thunder')
    .sort((a, b) => Number(a.source.params.distance) - Number(b.source.params.distance));
  const heard: SoundCue[] = [];
  for (const c of thunder)
    if (!heard.some((h) => h.shot === c.shot && Math.abs(h.at - c.at) < ONE_STRIKE)) heard.push(c);
  return cues.filter((c) => c.source.generator !== 'sfx.thunder' || heard.includes(c));
}

const SOUNDS: ReadonlySet<string> = new Set(['BOLT', 'SHATTER', 'DISSOLVE']);
