import { madeFaceCurves } from '../character/face-curves';
import { getShots, setShots } from '../desk/shots';
import { ApprovedError, approvedMessage, keepApprovedFilm, keepApprovedShots } from '../doc/approved';
import { SHOT_FILM_MAP, SceneDoc, fcurveKey } from '../doc/scene-doc';
import type { ShotApproval, ShotData, ShotFilmData, StripData } from '../doc/types';
import { cameraMark, markCamera, marksStand } from '../film/camera-mark';
import { movedPlan } from '../film/cut';
import { freeStripChannel } from '../film/edit';
import { keepingMarks, rippleFilm } from '../film/ripple';
import { shownChange, shownParts, type ShownChange } from '../film/shown';
import { filmStrips, filmTimeline, type FilmStrip, type FilmTimeline } from '../film/timeline';
import { idsIn } from '../library/ids';
import type { Thing } from '../library/kinds';
import { addBlock, replaceBlock } from '../library/records';
import { findThing, Holdings } from '../library/things';
import { OperatorError } from '../operators/context';
import { suggestNames } from '../operators/params-check';
import { newId } from '../util/id';
import { cloneJson } from '../util/json';
import { Bringing, some, told, type Open, type Told } from './bringing';
import { bringCuts, cutsSince } from './kept-cuts';
import { diffDocs, type DocPatch } from './patch';
import { inTimeOf } from './scene-time';
import { spliceCurve, targetOfCurve } from './stretch';
import { takeKeys } from './take-keys';
import { dataSince, madeOf, sweep, takeThing, theirOwn } from './take-thing';

/*
 * Going back to an older state of a project (docs/storage-and-sync.md "Versions"): all of it, some things as they
 * were, or some shots. What comes back is written into a copy of the document, and the difference is what the caller
 * gets: whoever works on the project keeps everything else. Both documents are of one project, so a person, a shot
 * and a lamp go by the same ids in them; that is what makes this another thing than bringing something from the
 * library (library/put.ts).
 */

// ---------------------------------------------------------------- all of it

/** What an approved shot shows otherwise in another state, in words; null: what it shows now, or what was approved. */
function shownOtherwise(now: SceneDoc, next: SceneDoc, s: ShotData, a: ShotApproval): string | null {
  const to = getShots(next).find((x) => x.id === s.id);
  if (!to) return null;
  const parts = shownParts(next, to);
  if (a.shown && !changeWords(shownChange(a.shown, parts))) return null;
  return changeWords(shownChange(shownParts(now, s), parts)) || null;
}

const changeWords = (c: ShownChange): string =>
  (
    [
      [c.changed, 'otherwise'],
      [c.gone, 'missing'],
      [c.fresh, 'there now'],
    ] as const
  )
    .flatMap(([names, how]) =>
      names.length ? `${some(names)} ${names.length > 1 ? 'are' : 'is'} ${how}` : [],
    )
    .join(', ');

/** The approved shots of `now` of which `then` has or shows something else than was approved. */
export function settledOtherwise(now: SceneDoc, then: SceneDoc): { id: string; name: string; why: string }[] {
  const out: { id: string; name: string; why: string }[] = [];
  const [shots, next] = [getShots(now), getShots(then)];
  for (const [id, a] of now.approvedShots()) {
    const s = shots.find((x) => x.id === id);
    if (!s) continue;
    try {
      keepApprovedShots(new Map([[id, a]]), shots, next);
      const film = now.getShotFilm(id);
      // (a field that one of them does not have is none there)
      const none = Object.fromEntries(Object.keys(film).map((k) => [k, null]));
      keepApprovedFilm(s.name, a, film, { ...none, ...then.getShotFilm(id) } as Partial<ShotFilmData>);
      const seen = a.what === 'ALL' && shownOtherwise(now, then, s, a);
      if (seen) out.push({ id, name: s.name, why: `In ${s.name} ${seen}` });
    } catch (err) {
      if (!(err instanceof ApprovedError)) throw err;
      out.push({ id, name: s.name, why: err.message });
    }
  }
  return out;
}

/**
 * Makes `now` what `then` was. An approval given since stays while the shot is the same; where it is not, the whole is
 * refused, unless `approved` says that they may go.
 */
export function restoreState(
  now: SceneDoc,
  then: SceneDoc,
  o: { approved?: boolean } = {},
): { patch: DocPatch; told: Told } {
  const out = told();
  const other = settledOtherwise(now, then);
  if (other.length && !o.approved)
    throw new OperatorError(
      `${some(other.map((s) => s.name))} ${other.length > 1 ? 'are' : 'is'} approved and ${other.length > 1 ? 'were' : 'was'} otherwise in that state: ` +
        'take single shots or things from it, or say `approved: true` to let the approvals go',
      'POLL_FAILED',
    );
  out.approved = other.map((s) => s.name);
  // what somebody has put aside since stays, and so does an approval of what is the same
  const cuts = cutsSince(now, then);
  const target = cuts.length ? SceneDoc.fromUpdate(then.encodeState()) : then;
  let patch: DocPatch;
  try {
    if (cuts.length) target.transact(() => out.left.push(...bringCuts(now, target, cuts)));
    patch = diffDocs(now, target);
  } finally {
    if (target !== then) target.destroy();
  }
  const gone = new Set(other.map((s) => s.id));
  const c = patch.keys[SHOT_FILM_MAP];
  if (c) {
    const mine = (k: string) => k.endsWith(':approved') && !gone.has(k.slice(0, k.indexOf(':')));
    const kept = new Set(getShots(then).map((s) => `${s.id}:approved`));
    c.clear = c.clear.filter((k) => !(mine(k) && kept.has(k) && now.map(SHOT_FILM_MAP).get(k)));
    if (!c.clear.length && !Object.keys(c.set).length) delete patch.keys[SHOT_FILM_MAP];
  }
  return { patch, told: out };
}

// ---------------------------------------------------------------- shots

const sameScene = (a: ShotFilmData, b: ShotFilmData): boolean =>
  a.scene.toUpperCase() === b.scene.toUpperCase();

/** The shot of `doc` that stands where `was` stood: itself, or the one that has its name in its scene since. */
function successor(doc: SceneDoc, old: SceneDoc, was: ShotData): ShotData | null {
  const shots = getShots(doc);
  const film = old.getShotFilm(was.id);
  return (
    shots.find((s) => s.id === was.id) ??
    shots.find((s) => s.name === was.name && sameScene(doc.getShotFilm(s.id), film)) ??
    null
  );
}

function findShot(old: SceneDoc, ref: string): ShotData {
  const shots = getShots(old);
  const lower = ref.trim().toLowerCase();
  const found =
    shots.find((s) => s.id === ref) ??
    shots.find((s) => s.name === ref) ??
    shots.find((s) => s.name.toLowerCase() === lower);
  if (found) return found;
  const near = suggestNames(
    ref,
    shots.map((s) => s.name),
  );
  throw new OperatorError(
    `That state has no shot '${ref}'${near.length ? ` (did you mean ${near.join(' or ')}?)` : ''}. Its shots: ${some(shots.map((s) => s.name)) || 'none'}`,
    'NOT_FOUND',
  );
}

/**
 * Puts time into the scene, or takes it out, and everything beside it moves as it did: a curve whose keys are pulled
 * apart would lean otherwise on both sides.
 */
function giveTime(doc: SceneDoc, open: Open, after: number, delta: number): void {
  const before = open(doc.encodeState());
  try {
    rippleFilm(doc, { after, delta });
    const shots = getShots(before);
    const ends = shots.flatMap((s) => [Math.round(s.frame_start), Math.round(s.frame_end)]);
    const scene = before.getScene();
    const [first, last] = [Math.min(scene.frame_start, ...ends), Math.max(scene.frame_end, ...ends)];
    const film = { from: first, to: last + delta };
    const faces = new Set(
      doc
        .objectIds()
        .flatMap((id) => (doc.getObject(id)?.type === 'ARMATURE' ? madeFaceCurves(doc, id) : [])),
    );
    for (const c of before.listFCurves()) {
      if (faces.has(fcurveKey(c)) || !targetOfCurve(doc, c)) continue;
      const was = targetOfCurve(before, c);
      if (after > first) spliceCurve(doc, c, c, was, { from: first, to: after, by: 0 }, film);
      if (last > after) spliceCurve(doc, c, c, was, { from: after + 1, to: last, by: delta }, film);
    }
  } finally {
    before.destroy();
  }
}

const frames = (s: ShotData): number => Math.round(s.frame_end) - Math.round(s.frame_start);

/** Whether no other shot shows frames of a stretch, or lies on the wrong side of it. */
function isFree(shots: readonly ShotData[], index: number, from: number, to: number): boolean {
  return shots.every((s, i) => (i === index ? true : s.frame_end < from || s.frame_start > to));
}

/**
 * Where in the scene's time a shot goes that stands there already: where it was, when nobody else is there, else where
 * it is. Time is put in only when it was longer than there is room for; frames that are left over are shown by no shot.
 */
function placeIn(open: Open, doc: SceneDoc, was: ShotData, now: ShotData): number {
  const shots = getShots(doc);
  const index = shots.findIndex((s) => s.id === now.id);
  const [from, to] = [Math.round(was.frame_start), Math.round(was.frame_end)];
  const near = from <= now.frame_end && to >= now.frame_start;
  if (near && isFree(shots, index, from, to)) return from;
  const start = Math.round(now.frame_start);
  const more = frames(was) - frames(now);
  if (more > 0 && !isFree(shots, index, start, start + frames(was))) {
    giveTime(doc, open, Math.round(now.frame_end), more);
  }
  return start;
}

/** Makes room in the scene's time for a shot that is gone, after the shot it came after; where it begins. */
function makeRoom(open: Open, doc: SceneDoc, old: SceneDoc, was: ShotData): { frame: number; index: number } {
  const order = getShots(old);
  const here = getShots(doc);
  const own = Math.round(was.frame_start);
  const at = order.findIndex((s) => s.id === was.id);
  let index = 0;
  let after: ShotData | null = null;
  for (let i = at - 1; i >= 0 && !after; i--) {
    after = successor(doc, old, order[i]!);
    if (after) index = here.findIndex((s) => s.id === after!.id) + 1;
  }
  // the frames it had, when they lie behind the shot before it and no other shot shows them
  if ((!after || after.frame_end < own) && isFree(here, -1, own, Math.round(was.frame_end)))
    return { frame: own, index };
  let frame = after
    ? Math.round(after.frame_end)
    : Math.min(...here.map((s) => Math.round(s.frame_start)), Infinity) - 1;
  if (!Number.isFinite(frame)) return { frame: Math.round(was.frame_start), index: 0 };
  // not in the middle of another shot that shows the same frames
  for (let moved = true; moved;) {
    moved = false;
    for (const s of here)
      if (s.frame_start <= frame && s.frame_end > frame) {
        frame = Math.round(s.frame_end);
        moved = true;
      }
  }
  if (here.some((s) => s.frame_end > frame)) giveTime(doc, open, frame, frames(was) + 1);
  return { frame: frame + 1, index };
}

/** The strips that belong to a shot: those that move with it, and those that lie within it. */
function stripsOf(doc: SceneDoc, film: FilmTimeline, id: string): FilmStrip[] {
  const shot = film.shots.find((s) => s.shot.id === id);
  return filmStrips(doc, film, { muted: true }).filter(
    (s) =>
      s.strip.shot === id ||
      (!s.strip.shot && !!shot && s.start >= shot.start && s.start + s.length <= shot.start + shot.length),
  );
}

/** The other shot a strip moves with by now, as long as that one is not taken back as well. */
function elsewhere(
  doc: SceneDoc,
  strip: string,
  shot: string,
  wanted: ReadonlySet<string>,
): ShotData | undefined {
  const at = doc.getStrip(strip)?.shot;
  return at && at !== shot && !wanted.has(at) ? getShots(doc).find((s) => s.id === at) : undefined;
}

/** What somebody says is in the film once. */
const isLine = (s: StripData): boolean =>
  s.type === 'SUBTITLE' || (s.type === 'SOUND' && s.bus === 'DIALOGUE');

function takeStrips(
  b: Bringing,
  was: ShotData,
  had: readonly FilmStrip[],
  film: FilmTimeline,
  wanted: ReadonlySet<string>,
  out: Told,
): void {
  const { doc, old } = b;
  const before = filmTimeline(old);
  const back = stripsOf(old, before, was.id);
  const by =
    (film.shots.find((s) => s.shot.id === was.id)?.start ?? 0) -
    (before.shots.find((s) => s.shot.id === was.id)?.start ?? 0);
  const keep = new Set(back.map((s) => s.strip.id));
  for (const s of had)
    if (!keep.has(s.strip.id) && doc.has('strips', s.strip.id)) {
      out.removed.push(s.strip.name);
      doc.removeStrip(s.strip.id);
    }
  for (const s of back) {
    const record = b.record(s.strip.id) as Partial<StripData>;
    if (!s.strip.shot) record.frame_start = s.strip.frame_start + by;
    b.addMissing(
      [...b.withNeeds(idsIn(record, b.kinds))].filter((id) => b.kinds.get(id) !== 'objects'),
      false,
    );
    const at = elsewhere(doc, s.strip.id, was.id, wanted);
    const id = at && !isLine(s.strip) ? newId() : s.strip.id;
    if (at) {
      const approval = id === s.strip.id ? doc.approvedShots().get(at.id) : null;
      if (approval?.what === 'ALL')
        throw new ApprovedError(
          approvedMessage(at.name, approval, `the line ${s.strip.name} is not taken out of it`),
        );
      out.left.push(
        id === s.strip.id
          ? `The line ${s.strip.name} is no longer in shot ${at.name}: it is back in ${was.name}`
          : `${s.strip.name} is in shot ${at.name} now and stays there: ${was.name} has one of its own`,
      );
    }
    if (doc.has('strips', id)) {
      replaceBlock(doc, 'strips', id, record as Record<string, unknown>);
      continue;
    }
    addBlock(doc, 'strips', id, record as Record<string, unknown>);
    const start = s.start + by;
    const strips = filmStrips(doc, film, { muted: true });
    const inWay = strips.some(
      (x) =>
        x.strip.id !== id &&
        x.strip.channel === s.strip.channel &&
        x.start < start + s.length &&
        start < x.start + x.length,
    );
    if (inWay)
      doc.updateStrip(id, {
        channel: freeStripChannel(
          doc,
          s.strip.type,
          { start, length: s.length },
          film,
          strips.filter((x) => x.strip.id !== id),
        ),
      });
  }
}

/** What the film keeps of a shot, as it was: without the approval, and with the notes of both. */
function takeShotFilm(b: Bringing, was: ShotData, by: number, notesOf: string): void {
  const { doc, old } = b;
  const film = old.getShotFilm(was.id);
  const notes = new Map([...film.notes, ...doc.getShotFilm(notesOf).notes].map((n) => [n.id, n]));
  const sets = film.sets?.filter((id) => doc.getCollection(id)) ?? null;
  const { approved: _a, ...rest } = cloneJson(film);
  doc.removeShotFilm(was.id);
  doc.updateShotFilm(was.id, {
    ...rest,
    sets: sets?.length ? sets : null,
    notes: [...notes.values()],
    ...movedPlan(film, by),
  });
  const needs = idsIn([film.board, film.look, film.materials], b.kinds);
  b.addMissing(
    [...b.withNeeds(needs)].filter((id) => b.kinds.get(id) !== 'objects'),
    false,
  );
}

/** The camera of a shot, standing as it stood: wholly when no other shot sees through it. */
function takeCamera(b: Bringing, was: ShotData): void {
  const { doc, old } = b;
  const o = was.camera ? old.getObject(was.camera) : null;
  if (!o) return;
  const ids = [...b.withNeeds([o.id])];
  b.addMissing(ids, false);
  if (getShots(doc).some((s) => s.camera === o.id && s.id !== was.id)) return;
  for (const id of ids) {
    const kind = b.kinds.get(id)!;
    if (id !== o.id && id !== o.data) continue;
    const record = b.record(id);
    if (kind === 'objects') {
      if (record.parent && !doc.has('objects', String(record.parent))) continue;
      record.collection = doc.getObject(id)!.collection;
    }
    replaceBlock(doc, kind, id, record);
  }
}

/** `wanted`: the shots that are taken back in one. */
function takeShot(b: Bringing, was: ShotData, wanted: ReadonlySet<string>, out: Told): void {
  const { doc, old } = b;
  const now = successor(doc, old, was);
  const approval = now && doc.approvedShots().get(now.id);
  if (approval) throw new ApprovedError(approvedMessage(now.name, approval, 'nothing is taken back into it'));
  const shots = getShots(doc);
  const mark = old.getShotFilm(was.id).plan?.camera;
  const placed = !!mark && cameraMark(old, was.camera) === mark;
  const had = now ? stripsOf(doc, filmTimeline(doc), now.id) : [];
  let frame: number;
  let index: number;
  if (now) {
    index = shots.findIndex((s) => s.id === now.id);
    frame = placeIn(b.open, doc, was, now);
    if (now.id !== was.id) out.removed.push(`shot ${now.name} as it is now`);
  } else ({ frame, index } = makeRoom(b.open, doc, old, was));

  const by = frame - Math.round(was.frame_start);
  takeCamera(b, was);
  const entry: ShotData = {
    ...was,
    frame_start: frame,
    frame_end: frame + frames(was),
    subjects: was.subjects.filter((id) => doc.has('objects', id)),
    layout: was.layout.filter((l) => !('subject' in l) || doc.has('objects', String(l.subject))),
  };
  const list: ShotData[] = getShots(doc);
  list.splice(index, now ? 1 : 0, entry);
  setShots(doc, list);
  takeShotFilm(b, was, by, now?.id ?? was.id);
  if (now && now.id !== was.id) {
    for (const s of doc.listStrips()) if (s.shot === now.id) doc.updateStrip(s.id, { shot: was.id });
    doc.removeShotFilm(now.id);
  }
  const scene = doc.getScene();
  if (scene.frame_end < entry.frame_end) doc.updateScene({ frame_end: entry.frame_end });

  takeKeys(b, { from: Math.round(was.frame_start), to: Math.round(was.frame_end), by }, null);
  takeStrips(b, was, had, filmTimeline(doc), wanted, out);
  for (const m of old.listMarkers()) {
    if (doc.has('markers', m.id) || m.space !== 'SCENE') continue;
    if (m.frame >= was.frame_start && m.frame <= was.frame_end)
      addBlock(doc, 'markers', m.id, { ...b.record(m.id), frame: m.frame + by });
  }
  if (placed) markCamera(doc, entry);
  const { camera_marks } = doc.getShotFilm(was.id);
  if (camera_marks && marksStand(old, was))
    doc.updateShotFilm(was.id, {
      camera_marks: { ...camera_marks, made: cameraMark(doc, entry.camera) ?? '' },
    });

  const together = getShots(doc).filter(
    (s) =>
      s.id !== entry.id && s.enabled && s.frame_start <= entry.frame_end && s.frame_end >= entry.frame_start,
  );
  if (together.length)
    out.left.push(
      `${some(together.map((s) => s.name))} shows the same frames as ${was.name}: it changed with it`,
    );
  out.taken.push(`shot ${was.name}`);
}

/** What of a shot is still not as it was, in words; null: nothing that is seen. */
function stillOtherwise(doc: SceneDoc, old: SceneDoc, was: ShotData): string | null {
  const now = getShots(doc).find((s) => s.id === was.id);
  if (!now) return null;
  const words = changeWords(shownChange(shownParts(old, was), shownParts(doc, now)));
  return words ? `In ${was.name} ${words}` : null;
}

// ---------------------------------------------------------------- both

export interface TakeBack {
  /** Names, ids or KIND:name of things. */
  things?: readonly string[];
  /** Names or ids of shots. With `things`: only what these do in them. */
  shots?: readonly string[];
}

/**
 * Takes some things and shots back from an older state `old` of the document `now`. `open` makes a document of its
 * stored state (SceneDoc.fromUpdate): the work is done on a copy.
 */
export function takeBack(
  now: SceneDoc,
  old: SceneDoc,
  what: TakeBack,
  open: Open,
): { patch: DocPatch; told: Told } {
  const [things, shots] = [what.things ?? [], what.shots ?? []];
  if (!things.length && !shots.length)
    throw new OperatorError(
      'Say what to take back: `things` (people, sets, props) or `shots`',
      'INVALID_PARAMS',
    );
  const out = told();
  const doc = open(now.encodeState());
  try {
    doc.transact(() => {
      const b = new Bringing(doc, old, open);
      const found = things.map((r) => findThing(old, r, b.then, b.things));
      const wanted = [...new Map(shots.map((r) => findShot(old, r)).map((s) => [s.id, s])).values()];
      const order = new Map(getShots(old).map((s, i) => [s.id, i]));
      wanted.sort((x, y) => order.get(x.id)! - order.get(y.id)!);
      if (found.length && wanted.length) theirPart(b, found, wanted, out);
      else {
        takeThings(b, found, out);
        keepingMarks(doc, () => {
          for (const s of wanted) takeShot(b, s, new Set(wanted.map((x) => x.id)), out);
        });
      }
      keepSettled(now, doc, found, wanted);
      if (found.length) return;
      for (const s of wanted) {
        const other = stillOtherwise(doc, old, s);
        if (other) out.left.push(other);
      }
    });
    return { patch: diffDocs(now, doc), told: out };
  } catch (err) {
    if (err instanceof ApprovedError) throw new OperatorError(err.message, 'POLL_FAILED');
    throw err;
  } finally {
    doc.destroy();
  }
}

/** Refuses what would show an approved shot otherwise: things that are in it, shots that show the same frames. */
function keepSettled(
  now: SceneDoc,
  doc: SceneDoc,
  things: readonly Thing[],
  shots: readonly ShotData[],
): void {
  const taken = new Set(shots.map((s) => s.id));
  const list = getShots(doc);
  const touched = (s: ShotData): boolean =>
    !shots.length ||
    list.some((x) => taken.has(x.id) && x.frame_start <= s.frame_end && x.frame_end >= s.frame_start);
  for (const [id, a] of now.approvedShots()) {
    const s = getShots(now).find((x) => x.id === id);
    const to = list.find((x) => x.id === id);
    if (a.what !== 'ALL' || !s || !to || taken.has(id) || !touched(to)) continue;
    const words = shownOtherwise(now, doc, s, a);
    if (!words) continue;
    const what = some([...things.map((t) => t.name), ...shots.map((x) => `shot ${x.name}`)]);
    throw new ApprovedError(
      `${approvedMessage(s.name, a, `${what} cannot come back`)}: in it ${words} then` +
        (shots.length ? '' : '. With `shots` only what they do in other shots comes back'),
    );
  }
}

/** The older state with its scene at the time the scene has now; `known`: whether the shots told it. */
function inPresentTime(b: Bringing, use: (from: Bringing, known: boolean) => void): void {
  const old = inTimeOf(b.old, b.doc);
  try {
    use(old && old !== b.old ? new Bringing(b.doc, old, b.open) : b, !!old);
  } finally {
    if (old && old !== b.old) old.destroy();
  }
}

/** Single things, with what they did at the time the scene has now. */
function takeThings(b: Bringing, things: readonly Thing[], out: Told): void {
  if (!things.length) return;
  const timed = [b.old, b.doc].every((d) => getShots(d).length);
  const now = new Holdings(b.doc);
  const newer = dataSince(b, now, things);
  inPresentTime(b, (from, known) => {
    const together = madeOf(from, now, things);
    for (const t of things) {
      takeThing(from, new Holdings(b.doc), t, out, together);
      if (!known && timed && b.then.family(t.id).some((o) => b.old.listFCurves(o.id).length))
        out.left.push(
          `The shots do not tell where the scene's time of that state lies now: what ${t.name} does is at the frames it had`,
        );
    }
  });
  sweep(b.doc, newer);
}

/** What some things did in some shots, which stay as they are otherwise. */
function theirPart(b: Bringing, things: readonly Thing[], shots: readonly ShotData[], out: Told): void {
  for (const t of things)
    if (!b.has(t.id))
      throw new OperatorError(
        `'${t.name}' is no longer in the project: take it back first, without \`shots\``,
        'NOT_FOUND',
      );
  const ids = theirOwn(b, new Holdings(b.doc), things);
  inPresentTime(b, (from, known) => {
    for (const then of shots) {
      const was = getShots(from.old).find((s) => s.id === then.id)!;
      const now = successor(b.doc, b.old, then);
      if (!now)
        throw new OperatorError(
          `The film no longer has shot ${was.name}: take the shot back itself`,
          'NOT_FOUND',
        );
      const approval = b.doc.approvedShots().get(now.id);
      if (approval?.what === 'ALL')
        throw new ApprovedError(approvedMessage(now.name, approval, 'nothing is taken back into it'));
      if (frames(now) !== frames(was))
        out.left.push(
          `${was.name} lasted ${frames(then) + 1} frames and lasts ${frames(now) + 1} now: as much as fits came back`,
        );
      // (at the same time the shot shows the same frames, wherever it was made to begin since)
      const by = known && now.id === was.id ? 0 : Math.round(now.frame_start) - Math.round(was.frame_start);
      const first = Math.max(Math.round(was.frame_start), Math.round(now.frame_start) - by);
      const last = Math.min(Math.round(was.frame_end), Math.round(now.frame_end) - by);
      if (last >= first) takeKeys(from, { from: first, to: last, by }, ids);
      out.taken.push(`${some(things.map((t) => t.name))} in ${was.name}`);
    }
  });
}
