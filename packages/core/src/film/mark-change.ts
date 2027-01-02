import { carrierOfCamera } from '../desk/aboard';
import { isActor } from '../desk/characters';
import { DeskScene, projectPoint, viewFromPose, type CameraView } from '../desk/layout';
import { FOLLOW_MOVES } from '../desk/solver';
import type { SceneDoc } from '../doc/scene-doc';
import type { CameraMarkData, ShotData } from '../doc/types';
import { invert4, multiply4 } from '../math/mat4';
import type { Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { OperatorError } from '../operators/context';
import { marksInSight, marksSeen } from './camera-mark';
import { aimAside, aimOf, seenIn } from './camera-place';
import {
  asBuilt,
  besideIt,
  cueInShot,
  hasPoint,
  layMarksAt,
  markMeter,
  MOST_MARKS,
  rideFrom,
  saysPlace,
  saysRound,
  wayAt,
  wholeMark,
  type LaidMarks,
  type MarkMeasured,
} from './camera-marks';
import { ShotWords, type CameraMarkWords } from './camera-words';
import { listed, refuse } from './params';
import { filmTimeline, type FilmShot } from './timeline';

/*
 * One mark of a shot's camera changed, put in or taken out (docs/film-editing.md, "One mark at a time"). Those beside
 * it stay where they are in time. One put in or taken out changes nothing of what they show: what one of them had from
 * a mark that is no longer before it, it says itself from then on. What is said anew in one goes on to those after it
 * that do not say otherwise, as it does in film.camera. The list of marks in the browser and the diamonds of its edit
 * timeline go through this too.
 */

/** A picture as a view shows it. */
export interface MarkView {
  position: Vec3;
  target: Vec3;
  lens_mm: number;
}

/** The words of a mark that can be taken back: it is then as the mark before it. */
export const MARK_CLEAR = [
  'who',
  'framing',
  'distance',
  'side_deg',
  'height',
  'spot',
  'at',
  'look',
  'x',
  'y',
  'lens_mm',
  'focus',
  'path',
  'then',
] as const;

export interface MarkChange {
  /** Its number, from 1; absent: the one that is there at that moment, else a new one. */
  mark?: number;
  remove?: boolean;
  /** What is new of it. */
  words: CameraMarkWords;
  clear?: readonly (typeof MARK_CLEAR)[number][];
  view?: MarkView;
}

export interface ChangedMarks extends LaidMarks {
  /** The number of the mark now; null: it is gone. */
  mark: number | null;
  /** What became of a camera that had no marks: it stood, went along with somebody, or moved from one picture to another. */
  began: 'STOOD' | 'WENT' | 'MOVED' | null;
}

/** What a mark says of its picture, without when it is. */
type Picture = Omit<CameraMarkData, 'from' | 'to'>;

const PLACES = ['who', 'spot', 'at'] as const;
const ROUND = ['framing', 'distance', 'side_deg', 'height'] as const;
/** What a view says of a picture. */
const IN_A_VIEW = [...PLACES, ...ROUND, 'look', 'x', 'y', 'lens_mm'] as const;

/** Farther from the middle than this nobody is who a picture is of. */
const AT_THE_EDGE = 0.9;
/** Somebody in the middle counts for so much more than at the edge; a thing the shot is of as somebody this small. */
const ASIDE = 0.5;
const THING = 0.03;
/** Whom the camera goes closer to stays at most so far beside the middle of the picture. */
const BESIDE = 0.5;
/** Two pictures are the same that differ by less: metres, parts of the picture, and of the lens. */
const SAME_M = 0.03;
const SAME_SHARE = 0.01;
/** Moments that lie so many frames apart are the same: a mark is there already, a way still begins at its words. */
const SAME_FRAMES = 2;
/** An operator who has less than this share of the time a way takes takes that time. */
const TOO_FAST = 0.5;

const fine = (v: number, n = 3): number => Math.round(v * 10 ** n) / 10 ** n || 0;
const far = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Whether marks that were measured show the same. */
const showsSame = (a: MarkMeasured, b: MarkMeasured): boolean =>
  far(a.position, b.position) < SAME_M &&
  far(a.aim, b.aim) < Math.min(SAME_M, SAME_SHARE * far(a.position, a.aim)) &&
  a.off.every((v, i) => Math.abs(v - b.off[i]) < SAME_SHARE) &&
  Math.abs(a.lens / b.lens - 1) < SAME_SHARE &&
  a.looks === b.looks &&
  a.then === b.then &&
  (a.focus === b.focus || a.focus === null || b.focus === null);

/** The marks of one shot, measured where what carries its camera stays as it is at the first frame. */
class ShotMarks {
  readonly words: ShotWords;
  private readonly measure: (marks: readonly CameraMarkData[]) => MarkMeasured[];

  constructor(
    private readonly doc: SceneDoc,
    private readonly scene: DeskScene,
    private readonly film: FilmShot,
    /** What the camera goes along with, by object. */
    private readonly on: string | null,
  ) {
    this.words = new ShotWords(doc, film.shot);
    this.measure = markMeter(doc, scene, film, on);
  }

  /** The scene frame so many frames after the shot's first one, inside it. */
  private frame(at: number): number {
    const { frame_start, frame_end } = this.film.shot;
    return Math.round(Math.min(frame_end, Math.max(frame_start, frame_start + at)));
  }

  /** A point as a mark keeps it. */
  private kept(p: Readonly<Vec3>, f: number): Vec3 {
    return this.on ? asBuilt(this.doc, this.scene, this.on, f, p) : (p.map((v) => fine(v)) as Vec3);
  }

  /** Where somebody or something lies in a picture, by a name the marks may use. */
  private lies(v: CameraView, name: string, f: number): { x: number; y: number } | null {
    const at = this.words.place(name)(f, this.scene);
    const p = at && projectPoint(v, at);
    return p && Number.isFinite(p.x) ? { x: fine(p.x), y: fine(p.y) } : null;
  }

  /**
   * A view in the words of a mark: where the camera stands, and whom it looks at, who then keeps that place in the
   * picture. Of several the one asked for, else the largest and nearest to its middle, of `first` if one of them is
   * there; with nobody there, the point it is turned to.
   */
  picture(
    v: CameraView,
    target: Readonly<Vec3>,
    at: number,
    wanted?: CameraMarkData['look'],
    first: readonly string[] = [],
  ): Picture {
    const { doc, scene, words } = this;
    const { shot: s } = this.film;
    const f = this.frame(at);
    const inside = (p: { x: number; y: number } | null): boolean =>
      !!p && Math.abs(p.x) < AT_THE_EDGE && Math.abs(p.y) < AT_THE_EDGE;
    const place = { at: this.kept(v.position, f), lens_mm: fine(v.lens, 2) };
    const same = typeof wanted === 'string' ? this.lies(v, wanted, f) : null;
    if (inside(same)) return { ...place, look: wanted, ...same! };
    const { cast } = doc.getFilm();
    const things = s.subjects.filter((id) => doc.has('objects', id) && !isActor(doc, id));
    const seen = [...scene.actorIds(), ...things].flatMap((id) => {
      const q = isActor(doc, id) ? seenIn(scene, v, id, f) : null;
      if (isActor(doc, id) && (!q || q.hidden_by)) return [];
      const names = [doc.getObject(id)!.name, ...cast.filter((r) => r.actor === id).map((r) => r.name)];
      const look = names.find((n) => words.object(n) === id);
      const p = look === undefined ? null : this.lies(v, look, f);
      if (!p || !inside(p)) return [];
      const counts = (q?.size ?? THING) / (ASIDE + Math.hypot(p.x, p.y));
      return [{ look, ...p, counts, before: first.includes(id) ? 1 : 0 }];
    });
    const [main] = seen.sort((a, b) => b.before - a.before || b.counts - a.counts);
    if (!main) return { ...place, look: this.kept(target, f) };
    return { ...place, look: main.look, x: main.x, y: main.y };
  }

  /** A view of the editor, where everything goes as it does, as it is beside what stays where it is at the first frame. */
  shown(view: MarkView, moving: DeskScene, at: number): Picture {
    const f = this.frame(at);
    const beside = this.on
      ? multiply4(this.scene.world(this.on, f), invert4(moving.world(this.on, f)))
      : null;
    const [position, target] = [view.position, view.target].map((p): Vec3 =>
      beside ? transformPoint3(beside, [...p]) : p,
    );
    return this.picture(viewFromPose(position, target, view.lens_mm, this.scene.aspect), target, at);
  }

  /**
   * A mark that says a size or a side, but nothing of whom: it is put round whom the camera looks at there, and stays
   * on the side, as high and as far off as it is without these words. So `framing` goes closer from where it stands.
   */
  roundWhom(before: readonly CameraMarkData[], m: CameraMarkData, words: CameraMarkWords): CameraMarkData {
    const i = before.length;
    const { who, look: whom } = wholeMark([...before, m], i);
    if (!saysRound(m) || who !== undefined || typeof whom !== 'string' || !this.words.object(whom)) return m;
    const { framing, distance, side_deg, height, ...stands } = m;
    if (!i && !saysPlace(stands)) return m;
    const now = this.measure([...before, stands])[i];
    const { p } = this.words.subject(whom, this.scene, this.frame(m.to));
    const d = now.position.map((v, k) => v - aimOf(p, null)[k]) as Vec3;
    const side = ((Math.atan2(d[1], d[0]) - Math.atan2(p.facing[1], p.facing[0])) * 180) / Math.PI;
    const { at: _at, spot: _spot, look: _look, x: _x, y: _y, ...own } = stands;
    return {
      ...own,
      who: whom,
      ...(framing ? { framing } : { distance: distance ?? fine(Math.hypot(...d), 2) }),
      side_deg: side_deg ?? Math.round(side - 360 * Math.round(side / 360)),
      height: height ?? fine(now.position[2] - p.feet[2], 2),
      x: words.x ?? fine(Math.max(-BESIDE, Math.min(BESIDE, now.off[0])), 2),
      ...(words.y === undefined ? {} : { y: words.y }),
    };
  }

  /** What a camera without marks does: the picture it begins with and, where it moves, the one it ends with. */
  begins(): { marks: CameraMarkData[]; began: ChangedMarks['began'] } {
    const { scene } = this;
    const { shot: s } = this.film;
    const at = (f: number): CameraView | null =>
      s.camera ? scene.camera(s.camera, s.frame_start + f) : null;
    const first = at(0);
    if (!first) return { marks: [], began: null };
    const ahead = (v: CameraView): Vec3 => v.position.map((x, i) => x + 5 * v.forward[i]) as Vec3;
    // one that goes along with somebody looks at them, whoever else stands nearer to the middle of its picture
    const follows = s.move !== null && FOLLOW_MOVES.has(s.move);
    const whom = follows ? s.subjects : [];
    const one: CameraMarkData = { from: 0, to: 0, ...this.picture(first, ahead(first), 0, undefined, whom) };
    if (follows && typeof one.look === 'string')
      return { marks: [{ ...one, then: 'FOLLOW' }], began: 'WENT' };
    const stands = (f: number, v: CameraView): boolean => {
      const now = at(f)!;
      return (
        far(now.position, v.position) < 0.002 &&
        far(now.forward, v.forward) < 0.0005 &&
        Math.abs(now.lens / v.lens - 1) < 0.002
      );
    };
    const length = s.frame_end - s.frame_start;
    let from = 0;
    while (from < length && stands(from + 1, first)) from++;
    if (from === length || s.move === 'handheld')
      return { marks: [{ ...one, then: 'STAY' }], began: 'STOOD' };
    const last = at(length)!;
    let to = length;
    while (to > from + 1 && stands(to - 1, last)) to--;
    const two: CameraMarkData = { from, to, ...this.picture(last, ahead(last), length, one.look) };
    return { marks: [one, two].map((m) => ({ ...m, then: 'STAY' as const })), began: 'MOVED' };
  }

  /**
   * What a mark of a list shows, said by itself (`before`: what holds before it now). In its words; where somebody it is
   * put before has more said of them by now, with what it did not need to say; at last from where the camera is.
   */
  private *inFull(
    marks: readonly CameraMarkData[],
    i: number,
    before: CameraMarkData,
  ): Generator<Picture, void> {
    const seen = this.measure(marks)[i];
    const { from: _from, to: _to, ...all } = wholeMark(marks, i);
    const focus = marks.slice(0, i + 1).some((m) => m.focus !== undefined)
      ? this.focusOf(marks, i)
      : undefined;
    const sharp = { lens_mm: fine(seen.lens, 2), ...(focus === undefined ? {} : { focus }) };
    const f = this.frame(marks[i].to);
    const aim = aimAside(seen.position, seen.aim, seen.lens, this.scene.aspect, seen.off);
    const view = viewFromPose(seen.position, aim, seen.lens, this.scene.aspect);
    if (saysPlace(all as CameraMarkData)) {
      yield { ...all, ...sharp };
      const { who } = all;
      if (who !== undefined && before.who === who) {
        const face = before.y === undefined ? null : this.lies(view, who, f);
        const plain: Picture = {
          ...(all.framing === undefined && all.distance === undefined ? { framing: 'medium' } : {}),
          side_deg: 0,
          height: fine(seen.position[2] - this.words.subject(who, this.scene, f).p.feet[2], 2),
          look: who,
          x: 0,
          ...face,
        };
        const more = (Object.keys(plain) as (keyof Picture)[]).filter(
          (k) =>
            all[k] === undefined &&
            before[k] !== plain[k] &&
            (before[k] !== undefined || k === 'framing' || (k === 'x' && face)),
        );
        yield { ...Object.fromEntries(more.map((k) => [k, plain[k]])), ...all, ...sharp };
      }
    }
    const looks = all.look ?? all.who;
    const at = typeof looks === 'string' && seen.looks ? this.lies(view, looks, f) : null;
    const then = at || seen.then === 'STAY' ? all.then : undefined;
    yield {
      ...sharp,
      ...(then ? { then } : {}),
      at: this.kept(seen.position, f),
      ...(at ? { look: looks, ...at } : { look: this.kept(aim, f) }),
    };
  }

  /** What is sharp at a mark, as the marks up to it say it. */
  private focusOf(marks: readonly CameraMarkData[], i: number): CameraMarkData['focus'] {
    const seen = this.measure(marks);
    let focus: CameraMarkData['focus'];
    for (const [k, m] of marks.slice(0, i + 1).entries())
      if (m.focus !== undefined) focus = m.focus;
      else if (!k || m.look !== undefined || seen[k].looks !== seen[k - 1].looks) {
        const all = wholeMark(marks, k);
        focus = all.look ?? all.who;
      }
    return focus;
  }

  /** Whether a mark of a list shows what was measured; not when it cannot be there at all. */
  private same(list: readonly CameraMarkData[], i: number, as: MarkMeasured | null): boolean {
    try {
      const now = this.measure(list.slice(0, i + 1))[i];
      return !as || showsSame(now, as);
    } catch (e) {
      if (e instanceof OperatorError) return false;
      throw e;
    }
  }

  /**
   * A list in which marks come after others than before (`was`: their numbers then; null: new). Those that would show
   * something else (`shows`), or only those that could not be there any more, say themselves what they had.
   */
  settled(
    old: readonly CameraMarkData[],
    list: readonly CameraMarkData[],
    was: readonly (number | null)[],
    shows: boolean,
  ): CameraMarkData[] {
    const seen = shows ? this.measure(old) : [];
    const out = [...list];
    for (const [j, m] of list.entries()) {
      const o = was[j];
      if (o === null) continue;
      const fits = (as: CameraMarkData): boolean => {
        out[j] = as;
        return this.same(out, j, seen[o] ?? null);
      };
      if (fits(m)) continue;
      const { path, ...free } = m;
      // (round whom both were on)
      if (path && fits(free)) continue;
      const { from, to, on, lands } = m;
      const when = { from, to, ...(on === undefined ? {} : { on }), ...(lands ? { lands } : {}) };
      for (const words of this.inFull(old, o, wholeMark(out, j - 1)))
        if ((path && fits({ ...words, ...when, path })) || fits({ ...words, ...when })) break;
    }
    return out;
  }

  /**
   * The marks the shot shows, the first of which says all of the picture it begins with. `among`: these, changed or
   * not, and those a trim has left outside, which a trim may bring back.
   */
  inSight(all: readonly CameraMarkData[]): {
    marks: CameraMarkData[];
    among: (now: readonly CameraMarkData[]) => CameraMarkData[];
  } {
    const { frame_start, frame_end } = this.film.shot;
    const [first, end] = marksInSight(all, frame_end - frame_start);
    const list = all.slice(first, end);
    if (first) list[0] = asFirst(list[0], all[first + 1]?.from < 0 ? list[0].to : 0);
    const marks = first
      ? this.settled(
          all,
          list,
          list.map((_m, k) => first + k),
          true,
        )
      : list;
    const among = (now: readonly CameraMarkData[]): CameraMarkData[] => {
      const before = all.slice(0, first);
      const [one, ...rest] = now;
      // what is said outside the shot goes on to none of these
      const own = first
        ? this.settled(
            now,
            [...before, { ...one, from: Math.min(all[first].from, one.to) }, ...rest],
            [...before.map(() => null), ...now.keys()],
            true,
          )
        : [...now];
      const after = all.slice(end).map((m): CameraMarkData => {
        const from = Math.max(m.from, now[now.length - 1].to);
        return { ...m, from, to: Math.max(m.to, from + 1) };
      });
      const was = [...own.map(() => null), ...after.map((_m, k) => end + k)];
      return after.length ? this.settled(all, [...own, ...after], was, false) : own;
    };
    return { marks, among };
  }

  /** Frames an operator takes for the way to a mark of a list. */
  needs(list: readonly CameraMarkData[], i: number): number {
    return this.measure(list.slice(0, i + 1))[i].needs;
  }
}

/** A mark with other words in it. */
function reworded(m: CameraMarkData, { words, clear = [] }: MarkChange, name: string): CameraMarkData {
  const { time: _time, travel: _travel, on: _on, lands: _lands, ...w } = words;
  const places = PLACES.filter((k) => w[k] !== undefined);
  if (places.length > 1) refuse(`${name}: give the camera one place: who, spot or at`);
  if (w.framing && w.distance) refuse(`${name}: give framing or distance, not both`);
  const out: CameraMarkData = { ...m };
  for (const k of clear) delete out[k];
  if (places.length) for (const k of PLACES) delete out[k];
  if (places.length && places[0] !== 'who') for (const k of ROUND) delete out[k];
  if (w.framing) delete out.distance;
  if (w.distance) delete out.framing;
  return Object.assign(out, w);
}

/** A mark as the first of its shot, which begins with it. */
function asFirst(m: CameraMarkData, to: number): CameraMarkData {
  const { on: _on, lands: _lands, path: _path, ...one } = m;
  return { ...one, from: to, to };
}

/** Moves when the camera sets off for a mark: it does so no longer at the words it went by. */
function setsOff(m: CameraMarkData, from: number): void {
  if (m.on !== undefined && !m.lands && Math.abs(from - m.from) > SAME_FRAMES) delete m.on;
  m.from = from;
  m.to = Math.max(m.to, from + 1);
}

/** Cuts the way to a mark short, where the camera sets off for the next one: it is no longer there at its words. */
function isThere(m: CameraMarkData, to: number): void {
  if (to >= m.to) return;
  if (m.on !== undefined && m.lands && m.to - to > SAME_FRAMES) delete m.on;
  m.to = to;
}

/** Changes one mark of a shot's camera, puts one in, or takes one out. */
export function changeMark(doc: SceneDoc, s: ShotData, c: MarkChange): ChangedMarks {
  const film =
    filmTimeline(doc).shots.find((x) => x.shot.id === s.id) ??
    refuse(`Shot ${s.name} is switched off: it has no time in the film`, 'FAILED');
  const has = doc.getShotFilm(s.id).camera_marks;
  const moving = new DeskScene(doc);
  const now = s.camera ? moving.camera(s.camera, s.frame_start) : null;
  const on =
    has?.aboard === null
      ? null
      : (has?.aboard ??
        carrierOfCamera(doc, s.camera) ??
        (has || !now
          ? null
          : (rideFrom(doc, moving, s, now.position, s.subjects[0] ?? null, s.framing)?.on ?? null)));
  const made = besideIt(doc, moving, s, on, (scene) => {
    const desk = new ShotMarks(doc, scene, film, on);
    const sight = has && desk.inSight(has.marks.map(({ saw: _, ...m }) => m));
    const now = changed(doc, film, c, sight?.marks ?? null, desk, moving);
    return { ...now, marks: sight?.among(now.marks) ?? now.marks };
  });
  const handheld = has ? (has.handheld ?? null) : s.move === 'handheld' ? 1 : null;
  const aboard = on && made.marks.some(hasPoint) ? on : has?.aboard;
  return { ...layMarksAt(doc, film, made.marks, { handheld, aboard, f_stop: null }), ...made.about };
}

/** The list of marks with one of them changed. */
function changed(
  doc: SceneDoc,
  film: FilmShot,
  c: MarkChange,
  has: readonly CameraMarkData[] | null,
  desk: ShotMarks,
  moving: DeskScene,
): { marks: CameraMarkData[]; about: Pick<ChangedMarks, 'mark' | 'began'> } {
  const { shot: s } = film;
  const { words, view } = c;
  const perSecond = doc.getScene().fps * film.speed;
  const seconds = (frames: number): number => fine(frames / perSecond, 2);
  const { marks: old, began } = has ? { marks: has, began: null } : desk.begins();
  const answer = (marks: CameraMarkData[], mark: number | null) => ({ marks, about: { mark, began } });

  // when
  if (words.time !== undefined && words.on !== undefined) refuse('Give time or on, not both');
  const last = s.frame_end - s.frame_start;
  const cue = (): number | null => {
    if (words.time === undefined && words.on === undefined) return null;
    const at =
      words.on === undefined
        ? Math.round(words.time! * perSecond)
        : (cueInShot(doc, film, words.on) ??
          refuse(`Nobody says or does '${words.on}' in shot ${s.name}`, 'NOT_FOUND'));
    if (at > last) refuse(`That is after the end of shot ${s.name}, which lasts ${seconds(last)} s`);
    return at;
  };
  const at = cue();
  const travel = words.travel === undefined ? null : words.travel * perSecond;

  // which
  let i = c.mark === undefined ? -1 : c.mark - 1;
  if (c.remove && !has) refuse(`The camera of shot ${s.name} has no marks`, 'NOT_FOUND');
  if (c.mark !== undefined && !old[i] && (i || c.remove))
    refuse(
      old.length
        ? `The camera of shot ${s.name} has no mark ${c.mark}: there ${old.length > 1 ? `are ${old.length}` : 'is 1'}`
        : `Shot ${s.name} has no camera yet: give mark 1 a place (who, spot or at)`,
      'NOT_FOUND',
    );
  if (i < 0 && at !== null && !c.remove)
    i = old.findIndex((m, k) =>
      k ? Math.abs((words.lands ? m.to : m.from) - at) <= SAME_FRAMES : at <= m.to + SAME_FRAMES,
    );
  if (c.remove) {
    if (i < 0) refuse('Say by its number which mark is to go');
    if (old.length < 2) refuse(`The camera of shot ${s.name} has no other mark: give this one another place`);
    const was = [...old.keys()].filter((k) => k !== i);
    const rest = was.map((k) => old[k]);
    if (i) return answer(inTime(desk.settled(old, rest, was, true), i), null);
    // the next one is where the shot begins now, and the others come after it as it is there
    const [one] = desk.settled(old, rest.slice(0, 1), was.slice(0, 1), true);
    const list = [asFirst(one, old[0].to), ...rest.slice(1)];
    return answer(desk.settled(old, list, [null, ...was.slice(1)], true), null);
  }
  if (i < 0 && at === null && old.length) refuse('Say which mark (mark), or when a new one is (time or on)');

  /** When the camera goes to a mark: after it was at the one before, if there is time enough for that. */
  const way = (
    when: number,
    lands: boolean,
    takes: number,
    before: CameraMarkData,
    next?: CameraMarkData,
  ): [number, number] => {
    const waits = before.lands || when - before.to >= TOO_FAST * takes;
    // one that lands shares the time there is before that
    const until = !next
      ? last
      : !next.lands
        ? next.from
        : Math.max(next.from, when + ((next.to - when) * takes) / (takes + next.to - next.from));
    const { from, to } = wayAt(when, lands, takes, { ...before, lands: waits }, until);
    return [Math.round(from), Math.round(to)];
  };
  /** A mark with what is new of it. */
  const anew = (m: CameraMarkData, name: string, before: readonly CameraMarkData[]): CameraMarkData =>
    asViewed(desk.roundWhom(before, reworded(m, c, name), words));
  /** What the view shows of it when the camera is there. */
  const asViewed = (m: CameraMarkData): CameraMarkData => {
    if (!view) return m;
    const twice = IN_A_VIEW.filter((k) => words[k] !== undefined);
    if (twice.length) refuse(`${listed(twice)}: from_view says that already`);
    const out = { ...m };
    for (const k of IN_A_VIEW) delete out[k];
    return { ...out, ...desk.shown(view, moving, m.to) };
  };

  // the one the shot begins with
  if (i === 0 || !old.length) {
    const when = (['time', 'on', 'travel', 'lands'] as const).find((k) => words[k] !== undefined);
    if (c.mark !== undefined && when) refuse(`The first mark is where the shot begins: it has no ${when}`);
    const one = anew(old[0] ?? { from: 0, to: 0 }, 'Mark 1', []);
    if (!old.length && !saysPlace(one))
      refuse(`Shot ${s.name} has no camera yet: say where it stands with who, spot, at or from_view`);
    const list = [asFirst(one, one.to), ...old.slice(1)];
    const was = list.map((_m, k) => (k && k < old.length ? k : null));
    return answer(desk.settled(old, list, was, false), 1);
  }

  const list = old.map((m): CameraMarkData => ({ ...m }));
  if (i > 0) {
    // the same one: at its time, or at another
    const [m, before, next] = [list[i], list[i - 1], list[i + 1]];
    const name = `Mark ${i + 1}`;
    if (at !== null) {
      delete m.on;
      if (words.on !== undefined) m.on = words.on;
    }
    if (words.lands !== undefined) m.lands = words.lands;
    if (at !== null || words.lands !== undefined || travel !== null) {
      const when = at ?? (m.lands ? m.to : m.from);
      if (when <= before.from)
        refuse(`${name} would come at ${seconds(when)} s, before mark ${i} (${seconds(before.from)} s)`);
      if (next && when >= next.to - SAME_FRAMES)
        refuse(`${name} would come at ${seconds(when)} s, after mark ${i + 2} (${seconds(next.to)} s)`);
      [m.from, m.to] = way(when, !!m.lands, travel ?? m.to - m.from, before, next);
      if (next && m.to > next.from) setsOff(next, m.to);
      isThere(before, m.from);
    }
    list[i] = anew(m, name, list.slice(0, i));
    return answer(
      desk.settled(
        old,
        list,
        [...old.keys()].map((k) => (k === i ? null : k)),
        false,
      ),
      i + 1,
    );
  }

  // a new one
  if (old.length >= MOST_MARKS) refuse(`The camera of a shot goes through ${MOST_MARKS} marks at most`);
  const k = old.filter((m, j) => !j || (words.lands ? m.to : m.from) < at!).length;
  const [before, next] = [list[k - 1], list[k]];
  let fresh = anew({ from: at!, to: at! }, 'The new mark', list.slice(0, k));
  if (words.on !== undefined) fresh.on = words.on;
  if (words.lands) fresh.lands = true;
  const needs = travel ?? desk.needs([...list.slice(0, k), fresh], k);
  [fresh.from, fresh.to] = way(at!, !!words.lands, needs, before, next);
  if (next && words.lands && travel === null && at! - next.from >= TOO_FAST * needs) {
    // on its way to the next one the camera goes through this one, and sets off when it did
    fresh.from = next.from;
    if (next.on !== undefined && !next.lands && fresh.on === undefined) {
      fresh.on = next.on;
      delete fresh.lands;
    }
  }
  if (fresh.to !== at) fresh = asViewed(fresh);
  if (next && fresh.to > next.from) setsOff(next, fresh.to);
  isThere(before, fresh.from);
  list.splice(k, 0, fresh);
  const was = [...old.keys()].map((j): number | null => j);
  was.splice(k, 0, null);
  return answer(inTime(desk.settled(old, list, was, true), k + 1), k + 1);

  /** The way to a mark that has another one before it than it had takes what time it needs, when that is far more. */
  function inTime(marks: CameraMarkData[], j: number): CameraMarkData[] {
    const m = marks[j];
    if (!m) return marks;
    const needs = desk.needs(marks, j);
    if (m.to - m.from >= TOO_FAST * needs) return marks;
    const out = { ...m };
    if (m.lands) out.from = Math.round(Math.max(marks[j - 1].to, m.to - needs));
    else out.to = Math.round(Math.max(m.to, Math.min(marks[j + 1]?.from ?? last, m.from + needs)));
    return marks.map((x, n) => (n === j ? out : x));
  }
}

/** A mark of a shot's camera for a list of them. */
export interface MarkRow {
  /** Its number, from 1. */
  mark: number;
  /** Seconds of the film from the beginning of the shot: when the camera sets off for it, and when it is there. */
  leaves_s: number;
  there_s: number;
  /** What it says itself. */
  own: CameraMarkData;
  /** What holds there, with what it has from those before it. */
  all: CameraMarkData;
}

/** The marks a shot's camera goes through in it. */
export function cameraMarkRows(doc: SceneDoc, film: FilmShot): MarkRow[] {
  const marks = film.film.camera_marks?.marks ?? [];
  const perSecond = doc.getScene().fps * film.speed;
  let lens: number | undefined = film.shot.lens_mm ?? undefined;
  let focus: CameraMarkData['focus'];
  let was: CameraMarkData['look'];
  const whole = marks.map((own, i): CameraMarkData => {
    const all = wholeMark(marks, i);
    lens = own.lens_mm ?? lens;
    // once one has a focus it goes to whom a later one looks at
    const sees = all.look ?? all.who;
    if (own.focus !== undefined) focus = own.focus;
    else if (focus !== undefined && (own.look !== undefined || sees !== was)) focus = sees ?? focus;
    was = sees;
    return {
      ...all,
      ...(lens === undefined ? {} : { lens_mm: lens }),
      ...(focus === undefined ? {} : { focus }),
    };
  });
  return marksSeen(film).map(({ mark, index, from, to, own }) => ({
    mark,
    leaves_s: fine(from / perSecond, 2),
    there_s: fine(to / perSecond, 2),
    own,
    all: { ...whole[index], from, to },
  }));
}
