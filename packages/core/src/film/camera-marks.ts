import { isActor } from '../desk/characters';
import { DeskScene, viewFromPose, type DeskSubject } from '../desk/layout';
import { getShots, setShots } from '../desk/shots';
import { FRAMING_TABLE } from '../desk/solver';
import { tieTo } from '../desk/aboard';
import type { SceneDoc } from '../doc/scene-doc';
import type { CameraMarkData, CameraMarks, DeskFraming, MarkPath, MarkStays, ShotData } from '../doc/types';
import { whileStill } from '../eval/still';
import { invert4 } from '../math/mat4';
import type { Vec3 } from '../math/types';
import { lerp3, transformPoint3 } from '../math/vec3';
import { cameraRide, Carriers, rideOn, type CameraRide } from './aboard';
import { cameraMark, marksInSight, marksSeen, marksStand, type SeenMark } from './camera-mark';
import {
  aimAside,
  aimOf,
  cameraFaults,
  framingFrom,
  framingShown,
  insideOf,
  ownCamera,
  placeRound,
  seenIn,
  type SeenInShot,
} from './camera-place';
import {
  between,
  eased,
  followed,
  passing,
  wayKeys,
  writeCameraWay,
  type Between,
  type CameraWay,
  type Followed,
} from './camera-way';
import { ShotWords, type CameraMarkWords } from './camera-words';
import { cutHeadsTold } from './cut-heads';
import { listed, refuse } from './params';
import { movedTo } from './set-marks';
import { filmStrips, filmTimeline, type FilmShot } from './timeline';

/*
 * A camera that goes through several pictures in one shot (docs/film-editing.md, "Several pictures in one shot"). Each
 * mark is a picture in the words of film.camera, measured at the frame the camera is there. From mark to mark the way
 * is worked out frame by frame: the place in the room, and what is looked at in the picture, so that whom it looks at
 * keeps their place there while it moves. The keys are as few as show the same (camera-way.ts).
 */

/** The most marks a shot's camera goes through. */
export const MOST_MARKS = 12;

/** An operator lets somebody stir so much (m), and follows so evenly (s). */
const STIRS_M = 0.06;
const EVEN_S = 0.35;
/** The focus stays nearer to the eyes than the camera does to the body (s). */
const EYES_S = 0.12;
/** What an operator does on the way to a mark: metres a second three metres from whom it is on, and degrees. */
const GOES_MPS = 0.9;
const NEAR_M = 3;
const TURNS_DEG = 35;
/** The most and the least a way to a mark takes by itself, and one that only pulls the focus (s). */
const WAY_S = [0.8, 4] as const;
const FOCUS_S = 0.6;
/** Rest at both ends of a shot whose marks have no times, when it is longer than LONG_S. */
const REST_S = 0.5;
const LONG_S = 3;
/** The camera goes round somebody from so many degrees on. */
const ROUND_DEG = 25;
/** Faster than this nobody follows: degrees and metres a second. */
const FAST_DEG = 110;
const FAST_MPS = 3.5;
/** Who is this far from where a mark saw them stands elsewhere (m); words that moved by so much come at another time (s). */
const ELSEWHERE_M = 0.25;
const LATER_S = 0.25;
/** Nothing nearer to the lens than this (m) is brought into focus. */
const NO_FOCUS_M = 0.05;
/** The camera's way is looked at in steps of this (m), so that it goes through no door without its being told. */
const THIN_M = 0.04;

const rad = (deg: number): number => (deg * Math.PI) / 180;
const deg = (r: number): number => (r * 180) / Math.PI;
const sub = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const far = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** An angle between −π and π. */
const turned = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const angles = (d: Readonly<Vec3>): [yaw: number, pitch: number] => [
  Math.atan2(d[1], d[0]),
  Math.atan2(d[2], Math.hypot(d[0], d[1])),
];

// ------------------------------------------------------------------------ the words of a cue

const spoken = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[’']/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Where some words stand in others: the place of the first of them; −1: nowhere. */
function wordsAt(text: readonly string[], words: readonly string[]): number {
  for (let i = 0; i + words.length <= text.length; i++)
    if (words.every((w, k) => text[i + k] === w)) return i;
  return -1;
}

/** When words are said or an action is done in a shot (scene frames from its first); null: nobody says or does so. */
export function cueInShot(
  doc: SceneDoc,
  s: FilmShot,
  words: string,
  strips = filmStrips(doc),
): number | null {
  const wanted = spoken(words);
  if (!wanted.length) return null;
  const { fps } = doc.getScene();
  // as it is heard: by the words of the sound
  for (const x of strips) {
    const speech = x.strip.type === 'SOUND' && x.strip.sound ? doc.getSound(x.strip.sound)?.speech : null;
    if (!speech || x.start >= s.start + s.length || x.start + x.length <= s.start) continue;
    const own = speech.words.flatMap((w) => spoken(w.text).map((text) => ({ text, at: w.start })));
    const i = wordsAt(
      own.map((w) => w.text),
      wanted,
    );
    if (i < 0) continue;
    const film = x.start + ((own[i].at - x.strip.offset) / Math.max(0.01, x.strip.speed)) * fps;
    const frame = Math.round((film - s.start) * s.speed);
    if (frame >= 0 && frame < s.shot.frame_end - s.shot.frame_start + 1) return frame;
  }
  // as the plan has it: so far into a line or an action
  const { plan } = s.film;
  for (const x of [...(plan?.lines ?? []), ...(plan?.beats ?? [])]) {
    const own = spoken(x.text);
    const i = wordsAt(own, wanted);
    if (i < 0) continue;
    const before = own.slice(0, i).join('').length / Math.max(1, own.join('').length);
    return Math.round(x.frame + before * x.length);
  }
  return null;
}

/** What is said and done in a shot, for somebody who asked for words that are not. */
export function wordsOfShot(s: FilmShot): string {
  const { plan } = s.film;
  const list = [...(plan?.lines ?? []), ...(plan?.beats ?? [])].map((x) => `“${x.text}”`);
  return list.length
    ? `; there is ${listed(list, 8)}`
    : '; no line and no action of the script is planned in it';
}

// ------------------------------------------------------------------------ marks

/** A mark as it is asked for, its words completed by those of the mark before. */
interface Wish {
  words: CameraMarkData;
  /** When it is called, scene frames from the shot's first; null: its time is spread. */
  cue: number | null;
  /** Frames on the way when somebody said so. */
  travel: number | null;
  /** Both are known already: the marks are laid anew. */
  fixed?: boolean;
}

/** A mark measured where the camera is there. */
interface Station {
  position: Vec3;
  /** Whose way the place goes along with. */
  along: Followed | null;
  aim: Vec3;
  aimAlong: Followed | null;
  /** Where that lies in the picture. */
  off: readonly [number, number];
  lens: number;
  framing: DeskFraming | null;
  /** Whom it is put round, and whom or what it looks at, by object. */
  about: string | null;
  looks: string | null;
  /** What is sharp: a point that goes along with somebody's eyes, or metres; `of`: by object, or the point. */
  focus: { at: Vec3; along: Followed | null; frame: number; of: string } | number;
  /** The frame it was measured at. */
  frame: number;
}

/** What a laid mark shows, for the answer. */
export interface MarkShown {
  mark: number;
  /** Seconds of the film from the beginning of the shot: when it sets off, and when it is there. */
  leaves_s: number;
  there_s: number;
  frame: number;
  on?: string;
  at: Vec3;
  lens_mm: number;
  path?: MarkPath;
  shows: SeenInShot[];
}

export interface LaidMarks {
  camera: string;
  marks: MarkShown[];
  aboard: string | null;
  keys: number;
  warnings: string[];
}

interface MarksWish {
  marks: readonly CameraMarkWords[];
  handheld: number | null;
  /** What the camera goes along with; null: nothing; undefined: as it finds. */
  aboard?: string | null;
  f_stop: number | null;
}

const PLACE_WORDS = ['framing', 'distance', 'side_deg', 'height'] as const;
/** Whether a mark says how the camera is put round somebody. */
export const saysRound = (m: CameraMarkData): boolean => PLACE_WORDS.some((k) => m[k] !== undefined);
/** Whether it says where the camera is. */
export const saysPlace = (m: CameraMarkData): boolean =>
  m.who !== undefined || m.spot !== undefined || m.at !== undefined;

/**
 * What a mark says, with what it has from those before it: the words of Layer.station. Whom a camera is put before it
 * looks at without being told.
 */
export function wholeMark(marks: readonly CameraMarkData[], i: number): CameraMarkData {
  let out: Omit<CameraMarkData, 'from' | 'to'> = {};
  for (const words of marks.slice(0, i + 1)) {
    const { from: _from, to: _to, on: _on, lands: _lands, path: _path, ...m } = defined(words);
    const { framing, distance, look, x, y, then, lens_mm, focus: _focus, ...place } = out;
    if (saysPlace(words) && (m.who === undefined || m.who !== out.who)) {
      // from a point it still looks at what it looked at; a camera place has a look of its own
      const turned = m.at && m.look === undefined ? { look: look ?? out.who, x, y } : {};
      out = defined({ lens_mm, ...turned, ...m });
      continue;
    }
    const stays = !saysPlace(words) && !saysRound(words) && m.look === undefined;
    out = defined({
      ...place,
      lens_mm,
      // another size takes the place of the one before, however that was said
      ...((m.framing ?? m.distance) === undefined ? { framing, distance } : {}),
      // where something lies in the picture goes with what it looks at
      ...(m.look === undefined || m.look === look ? { look, x, y } : {}),
      ...(stays ? { then } : {}),
      ...m,
    });
  }
  return { from: 0, to: 0, ...out };
}

/**
 * The frames of a way to a mark that is called at one: the camera is there then (`lands`), having shared the time
 * there is with the way before unless that lands at a moment of its own, or it sets off then and is there before the
 * next one calls (`until`).
 */
export function wayAt(
  cue: number,
  lands: boolean,
  travel: number,
  before: Pick<CameraMarkData, 'from' | 'to' | 'lands'>,
  until: number,
): { from: number; to: number } {
  if (!lands) return { from: cue, to: Math.min(Math.max(until, cue + 2), cue + Math.max(2, travel)) };
  const own = before.to - before.from;
  const least =
    own > 0 && !before.lands ? before.from + ((cue - before.from) * own) / (own + travel) : before.to;
  return { from: Math.min(cue - 2, Math.max(least, cue - travel)), to: cue };
}

/** Lays marks that were asked for, instead of what the camera of the shot did. */
export function layMarks(doc: SceneDoc, s: ShotData, o: MarksWish): LaidMarks {
  const film = filmTimeline(doc).shots.find((x) => x.shot.id === s.id);
  if (!film) refuse(`Shot ${s.name} is switched off: it has no time in the film`, 'FAILED');
  const { fps } = doc.getScene();
  const inFrames = (seconds: number): number => seconds * fps * film!.speed;
  const last = s.frame_end - s.frame_start;
  const strips = filmStrips(doc);
  let before = -1;
  const wishes = o.marks.map(({ time, travel, ...m }, i): Wish => {
    const name = `Mark ${i + 1}`;
    if (time !== undefined && m.on !== undefined) refuse(`${name}: give time or on, not both`);
    if (!i && (time !== undefined || m.on !== undefined || travel !== undefined || m.lands !== undefined))
      refuse('The first mark is where the shot begins: it has no time, on, travel or lands');
    if (m.lands !== undefined && time === undefined && m.on === undefined)
      refuse(`${name}: lands says what the camera does at a moment: give time or on with it`);
    if ([m.who, m.spot, m.at].filter((v) => v !== undefined).length > 1)
      refuse(`${name}: give the camera one place: who, spot or at`);
    if (m.framing && m.distance) refuse(`${name}: give framing or distance, not both`);
    let cue: number | null = null;
    if (time !== undefined) cue = Math.round(inFrames(time));
    if (m.on !== undefined)
      cue =
        cueInShot(doc, film!, m.on, strips) ??
        refuse(`${name}: nobody says or does '${m.on}' in shot ${s.name}${wordsOfShot(film!)}`, 'NOT_FOUND');
    if (cue !== null) {
      if (cue > last) refuse(`${name} comes after the end of shot ${s.name}, which lasts ${seconds(last)} s`);
      if (cue <= before)
        refuse(`${name} comes at ${seconds(cue)} s, not after the mark before it (${seconds(before)} s)`);
      before = cue;
    }
    return { words: { from: 0, to: 0, ...m }, cue, travel: travel === undefined ? null : inFrames(travel) };
  });
  return lay(doc, s, film!, wishes, o);

  function seconds(frames: number): number {
    return Math.round((100 * frames) / fps / film!.speed) / 100;
  }
}

/**
 * Lays the marks a shot has anew: where everybody is now, and when their words are said now (`words: false`: at the
 * frames they have).
 */
export function layMarksAgain(
  doc: SceneDoc,
  s: ShotData,
  { f_stop = null, words = true }: { f_stop?: number | null; words?: boolean } = {},
): LaidMarks {
  const has = doc.getShotFilm(s.id).camera_marks;
  if (!has?.marks.length) return refuse(`The camera of shot ${s.name} has no marks`, 'FAILED');
  const film = filmTimeline(doc).shots.find((x) => x.shot.id === s.id);
  if (!film) return refuse(`Shot ${s.name} is switched off: it has no time in the film`, 'FAILED');
  const strips = filmStrips(doc);
  const length = s.frame_end - s.frame_start;
  let before = -Infinity;
  const wishes = has.marks.map((m): CameraMarkData => {
    const was = m.lands ? m.to : m.from;
    // (the words of a mark outside the shot are not said in it)
    const said = m.on !== undefined && words && was >= 0 && was <= length;
    const now = said ? cueInShot(doc, film, m.on!, strips) : null;
    const by = now === null ? 0 : now - was;
    const from = Math.max(before, m.from + by);
    // (as short as it was, at the shortest)
    const to = Math.max(from + Math.min(2, m.to - m.from), m.to + by);
    before = to;
    const { saw: _, ...kept } = m;
    return { ...kept, from, to };
  });
  return layMarksAt(doc, film, wishes, { handheld: has.handheld ?? null, aboard: has.aboard, f_stop });
}

/** What a mark turns out to be where the camera is there. */
export interface MarkMeasured {
  /** Where the camera is then, what it is turned to, and where that lies in the picture. */
  position: Vec3;
  aim: Vec3;
  off: readonly [number, number];
  lens: number;
  /** Whom or what it looks at, by object, and what it does then. */
  looks: string | null;
  then: MarkStays;
  /** What is sharp, by object, as a point or in metres, where a mark of the shot has a focus. */
  focus: string | null;
  /** Frames an operator takes for the way to it. */
  needs: number;
}

/** Measures lists of marks at the frames they have, without laying them. */
export function markMeter(
  doc: SceneDoc,
  scene: DeskScene,
  film: FilmShot,
  boat: string | null,
): (marks: readonly CameraMarkData[]) => MarkMeasured[] {
  const layer = new Layer(doc, scene, film.shot, film, new ShotWords(doc, film.shot), boat);
  return (marks) => {
    layer.time(marks.map((words) => ({ words, cue: null, travel: null, fixed: true })));
    return layer.measured();
  };
}

/** Lays marks at the frames they have. */
export function layMarksAt(
  doc: SceneDoc,
  film: FilmShot,
  marks: readonly CameraMarkData[],
  o: Omit<MarksWish, 'marks'>,
): LaidMarks {
  return lay(
    doc,
    film.shot,
    film,
    marks.map((words) => ({ words, cue: null, travel: null, fixed: true })),
    o,
  );
}

/**
 * What no longer fits the marks of a shot nobody has touched since: a sentence, the scene frame, and whether what they
 * went by is gone (then somebody has to say what instead). Null: they fit.
 */
export function marksOutdated(
  doc: SceneDoc,
  scene: DeskScene,
  film: FilmShot,
  strips = filmStrips(doc),
): { text: string; frame: number; gone?: boolean } | null {
  const { shot: s } = film;
  const has = film.film.camera_marks;
  if (!has || !marksStand(doc, s)) return null;
  const { fps } = doc.getScene();
  const length = s.frame_end - s.frame_start;
  const [first, end] = marksInSight(has.marks, length);
  for (const [k, m] of has.marks.slice(first, end).entries()) {
    const n = k + 1;
    // (the camera can have been there before the shot began)
    const there = s.frame_start + Math.min(length, m.to);
    const frame = Math.max(s.frame_start, there);
    const was = m.lands ? m.to : m.from;
    if (m.on !== undefined && was >= 0 && was <= length) {
      const now = cueInShot(doc, film, m.on, strips);
      if (now === null)
        return { text: `nobody says or does '${m.on}' any more (mark ${n})`, frame, gone: true };
      if (Math.abs(now - was) > LATER_S * fps)
        return {
          text: `'${m.on}' comes ${now > was ? 'later' : 'earlier'} now (mark ${n})`,
          frame,
        };
    }
    if (!m.saw || !doc.has('objects', m.saw.object)) continue;
    const at = bodyAt(scene, s, m.saw.object)(there);
    if (at && far(at, m.saw.at) > ELSEWHERE_M)
      return {
        text: `${doc.getObject(m.saw.object)!.name} is elsewhere now at mark ${n}`,
        frame,
      };
  }
  const last = has.marks[has.marks.length - 1];
  const moves = last.then !== 'STAY' && !!last.saw;
  if (moves && length > has.length + LATER_S * fps)
    return { text: 'it goes on for longer now than they follow', frame: s.frame_start + has.length };
  return null;
}

/** Where the middle of somebody's body is, or of a thing, by frame. */
function bodyAt(scene: DeskScene, s: ShotData, id: string): (f: number) => Vec3 | null {
  if (isActor(scene.doc, id))
    return (f) => {
      const p = scene.subject(id, f);
      return p && !p.hidden ? p.chest : null;
    };
  const words = new ShotWords(scene.doc, s).place(id);
  return (f) => words(f, scene);
}

// ------------------------------------------------------------------------ laying

/** What a camera goes along with that takes its first picture from a place: a boat it is on, or who it is of is. */
export const rideFrom = (
  doc: SceneDoc,
  scene: DeskScene,
  s: ShotData,
  position: Readonly<Vec3>,
  of: string | null,
  framing: string | null,
): CameraRide | null =>
  cameraRide(
    scene,
    { subjects: of ? [of] : [], framing },
    position,
    s.frame_start,
    new Carriers(doc, new ShotWords(doc, s).said.set).marked,
  );

/** Runs something where what the camera of a shot goes along with stays as it is at the shot's first frame. */
export function besideIt<T>(
  doc: SceneDoc,
  scene: DeskScene,
  s: ShotData,
  on: string | null,
  run: (scene: DeskScene) => T,
): T {
  if (!on) return run(scene);
  const at = scene.world(on, s.frame_start);
  return whileStill(doc, new Map([[on, [{ at }]]]), () => run(new DeskScene(doc)));
}

/** A point beside something that moves, as it was before that did. */
export const asBuilt = (doc: SceneDoc, scene: DeskScene, on: string, f: number, p: Readonly<Vec3>): Vec3 =>
  rounded(transformPoint3(invert4(movedTo(doc, on, scene.world(on, f))), [...p]), 3);

const POINTS = ['at', 'look', 'focus'] as const;
/** Whether a mark has a point of its own. */
export const hasPoint = (m: CameraMarkData): boolean => POINTS.some((k) => Array.isArray(m[k]));

function lay(
  doc: SceneDoc,
  s: ShotData,
  film: FilmShot,
  asked: readonly Wish[],
  o: Omit<MarksWish, 'marks'>,
): LaidMarks {
  const words = new ShotWords(doc, s);
  const scene = new DeskScene(doc);
  // what it goes along with: by where its first picture is taken from
  const probe = new Layer(doc, scene, s, film, words, o.aboard ?? null);
  const first = probe.station(asked[0].words, null, s.frame_start);
  const ride =
    o.aboard === null
      ? null
      : o.aboard
        ? rideOn(scene, o.aboard, first.position, s.frame_start)
        : rideFrom(doc, scene, s, first.position, first.about ?? first.looks, first.framing);
  // points given without a word of it are where they are as the shot begins, and go along from there
  const found = ride && !o.aboard && asked.some((w) => hasPoint(w.words)) ? ride.on : null;
  const wishes = !found
    ? asked
    : asked.map((w): Wish => {
        const own = { ...w.words };
        for (const k of POINTS) {
          const p = own[k];
          if (Array.isArray(p)) Object.assign(own, { [k]: asBuilt(doc, scene, found, s.frame_start, p) });
        }
        return { ...w, words: own };
      });
  return besideIt(doc, scene, s, ride?.on ?? null, (still) => {
    const layer = new Layer(doc, still, s, film, words, ride?.on ?? null);
    layer.time(wishes);
    layer.choosePaths();
    return layer.write(
      found ? { ...o, aboard: found } : o,
      ride ? tieTo(doc, ride.on, scene.world(ride.on, s.frame_start), ride.level) : null,
      ride?.on,
    );
  }).shown();
}

/** One camera's marks over the frames of its shot. */
/** The camera at a frame. */
interface Aimed {
  position: Vec3;
  yaw: number;
  pitch: number;
  lens: number;
}

class Layer {
  private readonly start: number;
  private readonly end: number;
  /** The frames its way is laid over: those of the shot, and where marks lie that a trim has left outside. */
  private from: number;
  private until: number;
  private readonly fps: number;
  private readonly speed: number;
  private readonly aspect: number;
  private readonly bodies = new Map<string, Followed | null>();
  private readonly eyes = new Map<string, Followed | null>();
  /** The marks with their frames in the scene, measured. */
  private marks: { words: CameraMarkData; from: number; to: number; at: Station }[] = [];
  private paths: MarkPath[] = [];
  /** Which way round somebody an ARC goes where both ways are about as long. */
  private sides: (1 | -1)[] = [];
  /** How fast the camera goes through each mark (m a frame): not at all where it rests. */
  private through: Vec3[] = [];
  /** Whether a mark of the shot has a focus. */
  private focused = false;

  constructor(
    private readonly doc: SceneDoc,
    private readonly scene: DeskScene,
    private readonly s: ShotData,
    film: FilmShot,
    private readonly words: ShotWords,
    private readonly boat: string | null,
  ) {
    this.start = this.from = s.frame_start;
    this.end = this.until = s.frame_end;
    this.fps = doc.getScene().fps || 24;
    this.speed = film.speed;
    this.aspect = scene.aspect;
  }

  // ---------------------------------------------------------------- whom it follows

  private body(id: string): Followed | null {
    return this.track(id, bodyAt(this.scene, this.s, id));
  }

  /** As an operator follows something: of a person the head, or the body. */
  private track(id: string, read: (f: number) => Vec3 | null, part = ''): Followed | null {
    let f = this.bodies.get(id + part);
    if (f === undefined) {
      f = followed(read, this.from, this.until, { stirs: STIRS_M, sigma: EVEN_S * this.fps });
      this.bodies.set(id + part, f);
    }
    return f;
  }

  /** What an aim at somebody goes along with: the head of who bows or sits down when that is nearer to it. */
  private aimed(id: string, aim: Readonly<Vec3>, frame: number): Followed | null {
    const p = this.scene.subject(id, frame);
    if (!p || !isActor(this.doc, id) || far(aim, p.eyes) >= far(aim, p.chest)) return this.body(id);
    return this.track(
      id,
      (f) => {
        const now = this.scene.subject(id, f);
        return now && !now.hidden ? now.eyes : null;
      },
      ' head',
    );
  }

  private eyesOf(id: string): Followed | null {
    let f = this.eyes.get(id);
    if (f === undefined) {
      const place = this.words.place(id);
      f = followed((x) => place(x, this.scene), this.from, this.until, {
        stirs: 0,
        sigma: EYES_S * this.fps,
      });
      this.eyes.set(id, f);
    }
    return f;
  }

  // ---------------------------------------------------------------- one picture

  /** The frame something of a mark is measured at. */
  private within(frame: number): number {
    return Math.round(Math.min(this.until, Math.max(this.from, frame)));
  }

  /** The frame of the shot a mark is seen at. */
  private inShot(frame: number): number {
    return Math.round(Math.min(this.end, Math.max(this.start, frame)));
  }

  /** A mark as it is at a frame, with what it does not say from the one before. */
  station(m: CameraMarkData, before: Station | null, at: number, was?: CameraMarkData): Station {
    const { scene, words, aspect } = this;
    const frame = this.within(at);
    const given = (v: Readonly<Vec3>): Vec3 =>
      this.boat
        ? transformPoint3(movedTo(this.doc, this.boat, scene.world(this.boat, frame)), [...v])
        : [...v];
    const round = saysRound(m);
    const who = m.who ?? (round && m.spot === undefined && m.at === undefined ? was?.who : undefined);
    if (round && who === undefined)
      refuse(`${PLACE_WORDS.find((k) => m[k] !== undefined)} is measured from somebody: give who with it`);
    const spot = m.spot === undefined ? null : words.spot(m.spot, scene, frame);
    const places = who !== undefined || !!spot || !!m.at;
    const now = before || !this.s.camera ? null : scene.camera(this.s.camera, this.start);
    if (!places && !before && !now)
      refuse(`Shot ${this.s.name} has no camera yet: say where the first mark is with who, spot or at`);
    const same = who !== undefined && who === was?.who;
    const about = who === undefined ? null : words.subject(who, scene, frame);
    const framing =
      m.framing ??
      (m.distance !== undefined ? null : same ? (was?.framing ?? null) : about ? 'medium' : null);
    const distance = m.distance ?? (m.framing === undefined && same ? was?.distance : undefined) ?? null;
    const lens =
      m.lens_mm ??
      before?.lens ??
      spot?.pose.lens ??
      (about && framing ? FRAMING_TABLE[framing].lens_mm : null) ??
      now?.lens ??
      35;
    const holds =
      framing && distance === null
        ? framing
        : about && distance !== null
          ? framingFrom(about.p, distance, lens, aspect)
          : null;
    const position: Vec3 = about
      ? placeRound(
          about.p,
          {
            side: m.side_deg ?? (same ? was?.side_deg : undefined) ?? 0,
            framing: holds,
            distance,
            height: m.height ?? (same ? was?.height : undefined) ?? null,
          },
          lens,
          aspect,
        )
      : m.at
        ? given(m.at)
        : spot
          ? [...spot.pose.position]
          : before
            ? this.placeOf(before, frame)
            : [...now!.position];

    // what it looks at: what it is told, whom it is put before (also when it is told so), or what it looked at before
    const elsewhere = (v: CameraMarkData['look']): CameraMarkData['look'] =>
      about && typeof v === 'string' && words.object(v) === about.id ? undefined : v;
    const look = elsewhere(m.look ?? (same ? was?.look : undefined));
    const keeps = look === undefined && !about && !spot;
    let looks: string | null = null;
    let aim: Vec3;
    if (typeof look === 'string') {
      aim =
        words.place(look)(frame, scene) ??
        refuse(`'${look}' is not there at frame ${frame} of the scene`, 'FAILED');
      looks = words.object(look);
    } else if (look) aim = given(look);
    else if (about) {
      const face =
        (m.y ?? (same ? was?.y : undefined)) === undefined ? null : words.place(who!)(frame, scene);
      aim = face ?? aimOf(about.p, holds);
      looks = about.id;
    } else if (spot) aim = [...spot.pose.target];
    else if (before) {
      aim = this.aimOf(before, frame);
      looks = before.looks;
    } else aim = add(now!.position, now!.forward.map((v) => 5 * v) as Vec3);
    if (far(aim, position) < 0.01) refuse('The camera stands where it is to look: give look another place');
    const onSame = keeps || (same && look === elsewhere(was?.look));
    const off = [
      m.x ?? (onSame ? before?.off[0] : undefined) ?? 0,
      m.y ?? (onSame ? before?.off[1] : undefined) ?? 0,
    ] as const;

    // and then
    const stays = !places && m.look === undefined && m.then === undefined && before;
    const then = m.then ?? (looks ? 'TURN' : 'STAY');
    if (then !== 'STAY' && !looks && m.then)
      refuse(`then: ${then} goes by somebody or something: look at them by name`);
    const way = looks && then !== 'STAY' ? this.aimed(looks, aim, frame) : null;
    const focus = this.sharp(m, before, { looks, aim, frame });
    const main: DeskSubject | null = about?.p ?? (looks ? scene.subject(looks, frame) : null);
    const view = viewFromPose(position, aim, lens, aspect);
    return {
      position: stays ? [...before.position] : position,
      along: stays ? before.along : then === 'FOLLOW' ? this.body(looks!) : null,
      aim: stays ? [...before.aim] : aim,
      aimAlong: stays ? before.aimAlong : way,
      off,
      lens,
      framing:
        holds ??
        (main ? framingShown(main, 2 * far(main.chest, position) * view.tanV) : (before?.framing ?? null)),
      about: about?.id ?? (stays ? before.about : null),
      looks,
      focus,
      frame: stays ? before.frame : frame,
    };
  }

  /** What is sharp at a mark: what it says, else what it looks at anew, else what was. */
  private sharp(
    m: CameraMarkData,
    before: Station | null,
    o: { looks: string | null; aim: Vec3; frame: number },
  ): Station['focus'] {
    const { focus } = m;
    if (typeof focus === 'number') return focus;
    if (focus !== undefined && typeof focus !== 'string')
      return {
        at: this.boat
          ? transformPoint3(movedTo(this.doc, this.boat, this.scene.world(this.boat, o.frame)), [...focus])
          : [...focus],
        along: null,
        frame: o.frame,
        of: focus.join(' '),
      };
    const id = typeof focus === 'string' ? this.words.object(focus) : o.looks;
    const anew = focus !== undefined || !before || m.look !== undefined || o.looks !== before.looks;
    if (!anew) return before.focus;
    if (id) {
      const along = this.eyesOf(id);
      if (along) return { at: along.at(o.frame), along, frame: o.frame, of: id };
    }
    if (typeof focus === 'string') {
      const at = this.words.place(focus)(o.frame, this.scene);
      if (!at) refuse(`'${focus}' is not there at frame ${o.frame} of the scene`, 'FAILED');
      return { at: at!, along: null, frame: o.frame, of: focus };
    }
    return { at: o.aim, along: null, frame: o.frame, of: rounded(o.aim, 2).join(' ') };
  }

  /** Where the camera of a mark is at a frame: it may go along with somebody. */
  private placeOf(x: Station, f: number): Vec3 {
    return x.along ? add(x.position, sub(x.along.at(f), x.along.at(x.frame))) : [...x.position];
  }

  private aimOf(x: Station, f: number): Vec3 {
    return x.aimAlong ? add(x.aim, sub(x.aimAlong.at(f), x.aimAlong.at(x.frame))) : [...x.aim];
  }

  // ---------------------------------------------------------------- when

  /** Gives every mark its frames, and measures it where the camera is there. */
  time(wishes: readonly Wish[]): void {
    const { start, end } = this;
    const length = end - start;
    const n = wishes.length;
    this.focused = wishes.some((w) => w.words.focus !== undefined);
    const fixed = wishes.filter((w) => w.fixed).map((w) => Math.round(w.words.to));
    const [from_, until] = [
      start + Math.min(0, ...fixed),
      end + Math.max(0, ...fixed.map((f) => f - length)),
    ];
    if (from_ !== this.from || until !== this.until) {
      [this.from, this.until] = [from_, until];
      this.bodies.clear();
      this.eyes.clear();
    }
    const from = wishes.map((w) => w.words.from);
    const to = wishes.map((w) => w.words.to);
    const measured = (): Station[] => {
      const out: Station[] = [];
      wishes.forEach((w, i) =>
        out.push(
          this.station(w.words, out[i - 1] ?? null, start + to[i], i ? this.whole(wishes, i - 1) : undefined),
        ),
      );
      return out;
    };
    if (!wishes.some((w) => w.fixed)) {
      const rest = length > LONG_S * this.fps * this.speed ? REST_S * this.fps * this.speed : 0;
      const guess = 1.5 * this.fps * this.speed;
      const at: Station[] = [this.station(wishes[0].words, null, start)];
      for (let i = 1; i < n; i++) {
        const w = wishes[i];
        const next = wishes.findIndex((x, k) => k > i && x.cue !== null);
        /** When the camera is wanted elsewhere; one that lands right after this one shares the time with it. */
        const until =
          next < 0
            ? length
            : wishes[next].words.lands && (w.cue === null || next > i + 1)
              ? wishes[next].cue! - (wishes[next].travel ?? guess)
              : wishes[next].cue!;
        const here = (f: number): Station =>
          this.station(w.words, at[i - 1], start + f, this.whole(wishes, i - 1));
        if (w.cue === null) {
          // spread over the time up to the next one that has its own
          const first = Math.max(i === 1 ? rest : 0, to[i - 1]);
          const many = (next < 0 ? n : next) - i;
          const last = next < 0 ? length - rest : until;
          to[i] = first + Math.max(2, (last - first) / (next < 0 ? many : many + 1 / 3));
          from[i] = w.travel === null ? first : Math.max(first, to[i] - w.travel);
        } else {
          const lands = !!w.words.lands;
          const travel = w.travel ?? this.needs(at[i - 1], here(lands ? w.cue : w.cue + guess), w.words);
          const before = { from: from[i - 1], to: to[i - 1], lands: wishes[i - 1].words.lands };
          // those after it that have no time share with it what there is
          const more = (next < 0 ? n : next) - i - 1;
          const all = more && next < 0 ? length - rest : until;
          const by = !more
            ? until
            : w.travel === null
              ? w.cue + (all - w.cue) / (more + 1)
              : until - 2 * more;
          const way = wayAt(w.cue, lands, travel, before, by);
          [from[i], to[i]] = [way.from, way.to];
          to[i - 1] = Math.min(to[i - 1], from[i]);
        }
        at.push(here(to[i]));
      }
      for (let i = 0; i < n; i++) {
        // (however close their times are, each is there at a frame of its own)
        from[i] = Math.max(i > 1 ? from[i - 1] + 1 : 0, Math.round(from[i]));
        to[i] = Math.max(i ? from[i] + 1 : 0, Math.round(to[i]));
        if (i) to[i - 1] = Math.min(to[i - 1], from[i]);
      }
    }
    this.marks = measured().map((at, i) => ({
      words: { ...wishes[i].words, from: from[i], to: to[i] },
      from: start + from[i],
      to: start + to[i],
      at,
    }));
    this.sides = this.marks.map((_m, i) => (i ? this.sideOf(i) : 1));
    this.paths = this.marks.map((_m, i) => (i ? this.usual(i) : 'STRAIGHT'));
    this.measure();
  }

  private whole(wishes: readonly Wish[], i: number): CameraMarkData {
    return wholeMark(
      wishes.map((w) => w.words),
      i,
    );
  }

  /** What the marks turned out to be. */
  measured(): MarkMeasured[] {
    return this.marks.map(({ at, to }, i) => {
      const f = this.inShot(to);
      const { focus } = at;
      return {
        position: this.placeOf(at, f),
        aim: this.aimOf(at, f),
        off: at.off,
        lens: at.lens,
        looks: at.looks,
        then: at.along ? 'FOLLOW' : at.aimAlong ? 'TURN' : 'STAY',
        focus: !this.focused ? null : typeof focus === 'number' ? `${focus} m` : focus.of,
        needs: i ? this.needs(this.marks[i - 1].at, at, this.marks[i].words) : 0,
      };
    });
  }

  /** Frames an operator takes from one mark to the next. */
  private needs(a: Station, b: Station, m: CameraMarkData): number {
    const f = b.frame;
    const [p, q] = [this.placeOf(a, f), this.placeOf(b, f)];
    const [u, v] = [sub(this.aimOf(a, f), p), sub(this.aimOf(b, f), q)];
    const cos = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    const near = Math.max(NEAR_M, Math.min(Math.hypot(...u), Math.hypot(...v)));
    const moved = (far(p, q) * NEAR_M) / near / GOES_MPS;
    const turns = deg(Math.acos(Math.max(-1, Math.min(1, cos)))) / TURNS_DEG;
    const zooms = Math.abs(Math.log2(b.lens / a.lens)) * 1.2;
    const most = Math.max(moved, turns, zooms);
    const only = most < 0.02 && m.focus !== undefined;
    return (only ? FOCUS_S : Math.min(WAY_S[1], Math.max(WAY_S[0], 1.5 * most))) * this.fps * this.speed;
  }

  // ---------------------------------------------------------------- the way

  /** Whom both ends of a way are round; null: not the same. */
  private centre(i: number): string | null {
    const [a, b] = [this.marks[i - 1].at, this.marks[i].at];
    const round = (x: Station): string | null => x.about ?? x.looks;
    return round(a) && round(a) === round(b) ? round(a) : null;
  }

  /** The way to a mark as it usually is. */
  private usual(i: number): MarkPath {
    const { words, to } = this.marks[i];
    const on = this.centre(i);
    if (words.path === 'ARC' && !on)
      refuse(`Mark ${i + 1}: path ARC goes round whom both marks are on, and they are on different ones`);
    if (words.path || !on) return words.path ?? 'STRAIGHT';
    const c = this.body(on)?.at(to);
    if (!c) return 'STRAIGHT';
    const [p, q] = [this.placeOf(this.marks[i - 1].at, to), this.placeOf(this.marks[i].at, to)];
    const by = turned(Math.atan2(q[1] - c[1], q[0] - c[0]) - Math.atan2(p[1] - c[1], p[0] - c[0]));
    return Math.abs(deg(by)) > ROUND_DEG ? 'ARC' : 'STRAIGHT';
  }

  /** The way round somebody that goes past their face, and not behind their back. */
  private sideOf(i: number): 1 | -1 {
    const on = this.centre(i);
    const f = this.marks[i].to;
    const c = on && this.body(on)?.at(f);
    if (!c) return 1;
    const front = this.scene.subject(on, this.within(f))?.facing ?? [0, -1, 0];
    const [a, b] = [this.marks[i - 1].at, this.marks[i].at].map((x) => {
      const d = sub(this.placeOf(x, f), c);
      return turned(Math.atan2(d[1], d[0]) - Math.atan2(front[1], front[0]));
    });
    return b >= a ? 1 : -1;
  }

  /** Takes the other way where the usual one goes through something and the other does not. */
  choosePaths(): void {
    for (let i = 1; i < this.marks.length; i++) {
      if (this.marks[i].words.path || !this.centre(i)) continue;
      if (!this.inTheWay(i)) continue;
      const usual = this.paths[i];
      this.paths[i] = usual === 'ARC' ? 'STRAIGHT' : 'ARC';
      this.measure();
      if (!this.inTheWay(i)) continue;
      this.paths[i] = usual;
      this.measure();
    }
  }

  /** What is in the way to a mark, and at which frame. */
  private inTheWay(i: number): { text: string; frame: number } | null {
    const { from, to } = this.marks[i];
    for (const { what, frame } of this.passes(Math.max(this.start, from), Math.min(this.end, to)))
      return { text: `through ${what}`, frame };
    return null;
  }

  /** Whom or what the camera is in from one frame to another, also where it goes through between two of them. */
  private *passes(a: number, b: number): Generator<{ what: string; frame: number }> {
    let last: Vec3 | null = null;
    for (let f = a; f <= b; f++) {
      const p = this.at(f).position;
      const steps = last ? Math.ceil(far(last, p) / THIN_M) : 1;
      // (a camera that hardly moves is looked at every other frame)
      if (steps < 2 && (f - a) % 2) continue;
      for (let k = 1; k <= Math.max(1, steps); k++) {
        const what = insideOf(this.scene, last ? lerp3(last, p, k / Math.max(1, steps)) : p, f);
        if (what) yield { what, frame: f };
      }
      last = p;
    }
  }

  /** Both ends of a way round somebody at a frame, round where they are then: angle, distance, height. */
  private round(i: number, f: number): { c: Vec3; from: Vec3; to: Vec3 } | null {
    const on = this.paths[i] === 'ARC' ? this.centre(i) : null;
    const c = on ? this.body(on)?.at(f) : null;
    if (!c) return null;
    const polar = (x: Station): Vec3 => {
      const d = sub(this.placeOf(x, f), c);
      return [Math.atan2(d[1], d[0]), Math.hypot(d[0], d[1]), d[2] + c[2]];
    };
    const [from, to] = [polar(this.marks[i - 1].at), polar(this.marks[i].at)];
    // the short way; half round them the one that was chosen
    let by = turned(to[0] - from[0]);
    const side = this.sides[i];
    if (Math.abs(by) > rad(120) && by * side < 0) by += 2 * Math.PI * side;
    return { c, from, to: [from[0] + by, to[1], to[2]] };
  }

  /** How fast a way goes on the whole at each of its ends (m a frame). */
  private pace(i: number): { from: Vec3; to: Vec3 } {
    const { from, to } = this.marks[i];
    const n = Math.max(1, to - from);
    const at = (f: number, end: 'from' | 'to'): Vec3 => {
      const x = this.round(i, f);
      if (!x) {
        const d = sub(this.placeOf(this.marks[i].at, f), this.placeOf(this.marks[i - 1].at, f));
        return [d[0] / n, d[1] / n, d[2] / n];
      }
      const [turns, out, up] = [0, 1, 2].map((k) => (x.to[k] - x.from[k]) / n);
      const [a, r] = x[end];
      return [Math.cos(a) * out - Math.sin(a) * r * turns, Math.sin(a) * out + Math.cos(a) * r * turns, up];
    };
    return { from: at(from, 'from'), to: at(to, 'to') };
  }

  /** Works out how fast the camera goes through the marks it does not stop at. */
  private measure(): void {
    this.through = this.marks.map(({ from, to }, i) => {
      const next = this.marks[i + 1];
      if (!i || !next || next.from - to >= 1) return [0, 0, 0];
      return passing(this.pace(i).to, Math.max(1, to - from), this.pace(i + 1).from, next.to - next.from);
    });
  }

  /** The camera at a frame. */
  at(f: number): Aimed & { focus: number } {
    const { marks } = this;
    let k = 0;
    while (k + 1 < marks.length && f >= marks[k + 1].to) k++;
    const next = marks[k + 1];
    if (!next || f <= next.from) {
      const { at } = marks[k];
      const position = this.placeOf(at, f);
      const [yaw, pitch] = this.towards(at, f, position, at.lens);
      return { position, yaw, pitch, lens: at.lens, focus: this.sharpAt(at, f, position, yaw, pitch) };
    }
    const own = Math.max(1, next.to - next.from);
    const t = f - next.from;

    // where it is: straight on, or round somebody
    const [v0, v1] = [this.through[k], this.through[k + 1]];
    const round = this.round(k + 1, f);
    let position: Vec3;
    if (round) {
      const { c } = round;
      const rates = ([a, r]: Vec3, v: Vec3): Vec3 => [
        (Math.cos(a) * v[1] - Math.sin(a) * v[0]) / Math.max(0.3, r),
        Math.cos(a) * v[0] + Math.sin(a) * v[1],
        v[2],
      ];
      const [m0, m1] = [rates(round.from, v0), rates(round.to, v1)];
      const [a, r, z] = [0, 1, 2].map((i) => eased(round.from[i], round.to[i], m0[i], m1[i], own, t));
      position = [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r, z];
    } else {
      const [p, q] = [this.placeOf(marks[k].at, f), this.placeOf(next.at, f)];
      position = [0, 1, 2].map((i) => eased(p[i], q[i], v0[i], v1[i], own, t)) as Vec3;
    }

    // what it shows: it does not stop at a mark it is called away from at once
    const before = k > 0 && next.from - marks[k].to < 1 ? marks[k - 1] : null;
    const after = marks[k + 2] && marks[k + 2].from - next.to < 1 ? marks[k + 2] : null;
    const frames = [
      Math.max(1, marks[k].to - marks[k].from),
      own,
      after ? Math.max(1, after.to - after.from) : 1,
    ] as const;
    const blend = (read: (x: Station) => number): number => {
      const values = [before && read(before.at), read(marks[k].at), read(next.at), after && read(after.at)];
      return between({ values: values as unknown as Between['values'], frames }, t);
    };
    const lens = Math.exp(blend((x) => Math.log(x.lens)));
    const way = (x: Station): [number, number] => this.towards(x, f, position, lens);
    // each the short way round from the one beside it
    const first = way(marks[k].at)[0];
    const second = first + turned(way(next.at)[0] - first);
    const near = (x: Station): number => (x === before?.at || x === marks[k].at ? first : second);
    const yaw = blend((x) => near(x) + turned(way(x)[0] - near(x)));
    const pitch = blend((x) => way(x)[1]);
    // (how far off each of them is once it is in the picture: till then they can be beside the lens, or behind it)
    const focus = 1 / blend((x) => 1 / this.sharpAt(x, f, position, ...way(x)));
    return { position, yaw, pitch, lens, focus };
  }

  /** Where a camera at a place turns to for the picture of a mark. */
  private towards(x: Station, f: number, position: Readonly<Vec3>, lens: number): [number, number] {
    const aim = this.aimOf(x, f);
    return angles(sub(aimAside(position, aim, lens, this.aspect, x.off), position));
  }

  /** How far what is sharp at a mark is from the lens (m). */
  private sharpAt(x: Station, f: number, position: Readonly<Vec3>, yaw: number, pitch: number): number {
    const { focus } = x;
    if (typeof focus === 'number') return focus;
    const at = focus.along ? focus.along.at(f) : focus.at;
    const ahead: Vec3 = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)];
    const d = sub(at, position);
    const depth = d[0] * ahead[0] + d[1] * ahead[1] + d[2] * ahead[2];
    // who is not before the lens cannot be sharp: then what it looks at is
    return depth > NO_FOCUS_M ? depth : Math.max(NO_FOCUS_M, far(this.aimOf(x, f), position));
  }

  // ---------------------------------------------------------------- writing

  write(
    o: Omit<MarksWish, 'marks'>,
    tie: ReturnType<typeof tieTo> | null,
    on: string | undefined,
  ): { shown: () => LaidMarks } {
    const { doc, s, start, end, from, until, marks } = this;
    const frames = Array.from({ length: until - from + 1 }, (_, i) => this.at(from + i));
    for (let i = 1; i < frames.length; i++)
      frames[i].yaw = frames[i - 1].yaw + turned(frames[i].yaw - frames[i - 1].yaw);
    const first = frames[start - from];
    const seen = this.seen();
    const warnings = [
      ...new Set(
        seen.flatMap((m) => [...(m.mark > 1 ? this.faultsTo(m, frames) : []), ...this.faultsAt(m, frames)]),
      ),
    ];

    const inside = (f: number): boolean => f > from && f < until;
    const knots = marks.flatMap((m, i) => (i ? [m.from, m.to] : [])).filter(inside);
    const width = (i: number): number => (frames[i].lens / 36) * 1920;
    const aims = frames.map((x, i) =>
      Math.max(0.3, far(x.position, this.aimOf(this.stationAt(from + i), from + i))),
    );
    const at = knots.map((k) => k - from);
    const way: CameraWay = {
      location: wayKeys(
        frames.map((x) => x.position),
        from,
        at,
        (i, d) => (Math.hypot(...d) / aims[i]) * width(i),
      ),
      rotation_euler: wayKeys(
        frames.map((x) => [Math.PI / 2 + x.pitch, 0, x.yaw - Math.PI / 2]),
        from,
        at,
        (i, d) => Math.hypot(...d) * width(i),
      ),
      lens: wayKeys(
        frames.map((x) => [x.lens]),
        from,
        at,
        (i, d) => (Math.abs(d[0]) / frames[i].lens) * 960,
      )[0],
      focus: null,
    };

    const shot: ShotData = {
      ...s,
      move: o.handheld === null ? null : 'handheld',
      lens_mm: Math.round(first.lens * 10) / 10,
      framing: marks[seen[0].index].at.framing ?? s.framing,
      angle: null,
      height: null,
      layout: [],
      subjects: this.shown(frames),
    };
    shot.camera = ownCamera(doc, shot, first.lens);
    setShots(
      doc,
      getShots(doc).map((x) => (x.id === s.id ? shot : x)),
    );
    const data = doc.getCamera(doc.getObject(shot.camera)!.data!)!;
    if (this.focused || o.f_stop !== null || data.dof_use)
      way.focus = wayKeys(
        frames.map((x) => [x.focus]),
        from,
        at,
        (i, d) => Math.abs(d[0]) / frames[i].focus / 0.01,
      )[0];
    doc.updateObject(shot.camera, { constraints: tie ? [tie] : [] });
    const keys = writeCameraWay(
      doc,
      shot.camera,
      way,
      o.handheld === null ? null : { seed: s.id, fps: this.fps, amount: o.handheld, from, to: until },
    );
    if (o.f_stop !== null) doc.updateCamera(data.id, { dof_use: true, dof_aperture_fstop: o.f_stop });
    return {
      // as the camera is now, tied to what carries it, and where everybody really is
      shown: () => {
        const after = new DeskScene(doc);
        const kept: CameraMarks = {
          marks: marks.map((m) => {
            const id = m.at.looks ?? m.at.about;
            const saw = id ? bodyAt(after, s, id)(this.within(m.to)) : null;
            return {
              ...defined(m.words),
              ...(id && saw ? { saw: { object: id, at: rounded(saw, 3) } } : {}),
            };
          }),
          ...(o.handheld === null ? {} : { handheld: o.handheld }),
          ...(o.aboard === undefined ? {} : { aboard: o.aboard }),
          length: end - start,
          made: cameraMark(doc, shot.camera) ?? '',
        };
        doc.updateShotFilm(s.id, { camera_marks: kept });
        return {
          camera: shot.camera!,
          marks: this.pictures(after, shot, warnings),
          aboard: on ?? null,
          keys,
          warnings,
        };
      },
    };
  }

  /** The mark the camera is at, or goes to. */
  private stationAt(f: number): Station {
    let k = 0;
    while (k + 1 < this.marks.length && f > this.marks[k + 1].from) k++;
    return this.marks[k].at;
  }

  /** The marks the shot shows. */
  private seen(): SeenMark[] {
    const marks = this.marks.map((m) => m.words);
    return marksSeen({ shot: this.s, film: { camera_marks: { marks, length: 0, made: '' } } });
  }

  /** Whom the shot is of: those its marks are on, then who else is seen at them, the largest first. */
  private shown(frames: readonly Aimed[]): string[] {
    const marks = this.seen().map((m) => this.marks[m.index]);
    const own = marks.flatMap(({ at }) => [at.about, at.looks].filter((id) => id !== null));
    const seen = new Map<string, number>();
    for (const m of marks) {
      const f = this.inShot(m.to);
      const x = frames[f - this.from];
      const ahead = [
        Math.cos(x.pitch) * Math.cos(x.yaw),
        Math.cos(x.pitch) * Math.sin(x.yaw),
        Math.sin(x.pitch),
      ];
      const view = viewFromPose(x.position, add(x.position, ahead as Vec3), x.lens, this.aspect);
      for (const id of this.scene.actorIds()) {
        const q = seenIn(this.scene, view, id, f);
        if (q) seen.set(id, Math.max(q.size, seen.get(id) ?? 0));
      }
    }
    const others = [...seen].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    return [...new Set([...own, ...others])].slice(0, 16);
  }

  /** What is wrong while the camera is at a mark, where it turns to somebody or goes along with them, in words. */
  private faultsAt({ mark, index, rests }: SeenMark, frames: readonly Aimed[]): string[] {
    if (!rests) return [];
    const [a, b] = rests.map((f) => this.start + f);
    const goes = !!this.marks[index].at.along || this.boat !== null;
    // (what it is in from the start is told of the mark)
    const told = new Set([insideOf(this.scene, this.at(a).position, a)]);
    const out: string[] = [];
    for (const { what, frame } of this.passes(a, b)) {
      if (told.has(what)) continue;
      told.add(what);
      out.push(
        goes
          ? `at mark ${mark} the camera goes through ${what} (scene frame ${frame})`
          : `${what} goes through the camera while it is at mark ${mark} (scene frame ${frame})`,
      );
    }
    const { at, words } = this.marks[index];
    if (typeof words.focus === 'string' && typeof at.focus !== 'number') {
      const p = this.at(a);
      const d = sub(at.focus.along ? at.focus.along.at(a) : at.focus.at, p.position);
      const ahead = d[0] * Math.cos(p.yaw) + d[1] * Math.sin(p.yaw);
      if (ahead * Math.cos(p.pitch) + d[2] * Math.sin(p.pitch) <= NO_FOCUS_M)
        out.push(`at mark ${mark} ${words.focus} is not before the lens: what it looks at is sharp instead`);
    }
    const { turns, frame } = this.haste(frames, a, b);
    if (turns > FAST_DEG)
      out.push(
        `at mark ${mark} it turns by ${Math.round(turns)}° a second (scene frame ${frame}): nobody sees what is there; let it stand farther off`,
      );
    return out;
  }

  /** How fast the camera turns (degrees a second, and at which frame) and goes (m a second) at most between two frames. */
  private haste(frames: readonly Aimed[], from: number, to: number) {
    const rate = this.fps * this.speed;
    const most = { turns: 0, goes: 0, frame: from };
    for (let f = Math.max(this.start, from) + 1; f <= Math.min(this.end, to); f++) {
      const [a, b] = [frames[f - 1 - this.from], frames[f - this.from]];
      const across = (b.yaw - a.yaw) * Math.cos((a.pitch + b.pitch) / 2);
      const turns = deg(Math.hypot(across, b.pitch - a.pitch)) * rate;
      if (turns > most.turns) Object.assign(most, { turns, frame: f });
      most.goes = Math.max(most.goes, far(a.position, b.position) * rate);
    }
    return most;
  }

  /** What is wrong on the way to a mark, in words. */
  private faultsTo({ mark, index: i }: SeenMark, frames: readonly Aimed[]): string[] {
    const { from, to } = this.marks[i];
    const out: string[] = [];
    const way = this.inTheWay(i);
    if (way) out.push(`on its way to mark ${mark} the camera goes ${way.text} (scene frame ${way.frame})`);
    const { turns, goes } = this.haste(frames, from, to);
    const near = this.marks[i].at;
    const wide = Math.max(1, far(near.position, near.aim) / NEAR_M);
    if (turns > FAST_DEG)
      out.push(
        `it turns by ${Math.round(turns)}° a second on its way to mark ${mark}: nobody sees what is there; give it more travel`,
      );
    if (goes > FAST_MPS * wide)
      out.push(
        `it goes ${Math.round(goes * 10) / 10} m a second on its way to mark ${mark}: give it more travel`,
      );
    return out;
  }

  /** What the picture shows at each mark, read from the camera as it is now. */
  private pictures(after: DeskScene, shot: ShotData, warnings: string[]): MarkShown[] {
    return this.seen().map(({ mark, index, from, to, rests }) => {
      const m = this.marks[index];
      const f = this.inShot(this.start + to);
      const view = after.camera(shot.camera!, f)!;
      const main = m.at.looks ?? m.at.about;
      const chest = main ? after.subject(main, f)?.chest : null;
      const reach = chest ? far(chest, view.position) : 1;
      if (rests) {
        const target = add(view.position, view.forward.map((v) => reach * v) as Vec3);
        for (const why of cameraFaults(after, view, target, f)) warnings.push(`at mark ${mark} ${why}`);
        const [frame_start, frame_end] = rests.map((r) => this.start + r);
        const cut = cutHeadsTold(after, { ...shot, frame_start, frame_end, framing: m.at.framing });
        if (cut) warnings.push(`at mark ${mark} ${cut}`);
      }
      return {
        mark,
        leaves_s: this.seconds(from),
        there_s: this.seconds(to),
        frame: f,
        ...(m.words.on === undefined || (mark === 1 && index) ? {} : { on: m.words.on }),
        at: rounded(view.position, 2),
        lens_mm: Math.round(view.lens * 10) / 10,
        ...(mark > 1 ? { path: this.paths[index] } : {}),
        shows: after.actorIds().flatMap((id) => seenIn(after, view, id, f) ?? []),
      };
    });
  }

  private seconds(frames: number): number {
    return Math.round((100 * frames) / this.fps / this.speed) / 100;
  }
}

const rounded = (p: Readonly<Vec3>, n: number): Vec3 =>
  p.map((v) => Math.round(v * 10 ** n) / 10 ** n || 0) as Vec3;

/** What of a record is there. */
const defined = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
