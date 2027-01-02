import { curveValue } from '../anim/keys';
import { movedMeshes } from '../armature/surfaces';
import { moveFaceEvents } from '../character/face-actions';
import { faceEvents, madeFaceCurves } from '../character/face-curves';
import { surfacesFitted } from '../character/refit';
import { keepSurfaces } from '../clips/surfaces';
import { fcurveKey } from '../doc/scene-doc';
import type { ConstraintData, FCurve, NlaTrackData, ObjectData } from '../doc/types';
import { sameFields } from '../library/records';
import { newId } from '../util/id';
import { uniqueName } from '../util/names';
import type { Bringing } from './bringing';
import { spliceFaceEvents } from './face';
import { spliceCurve, targetOfCurve, type Stretch } from './stretch';

/* What people and things do in a stretch of an older state: keys, faces, clips, pins and corrections. */

const CONSTRAINT = /^(?:pose\.bones\[("(?:[^"\\]|\\.)*")\]\.)?constraints\[("(?:[^"\\]|\\.)*")\]\./;

/** Whether two constraints tie to the same thing in the same way, whatever they are called. */
const sameTie = (a: ConstraintData, b: ConstraintData): boolean =>
  a.type === b.type && a.target === b.target && a.subtarget === b.subtarget;

const tiesOf = (o: ObjectData | null, bone: string): ConstraintData[] =>
  (bone ? o?.pose?.bones?.[bone]?.constraints : o?.constraints) ?? [];

/**
 * The constraints the curves of an older state are about, found in the document: a look or a hold that was made anew
 * since has the name of another one, and one that is gone is lent again, holding nothing but where it is told to.
 */
class Ties {
  private readonly names = new Map<string, string>();

  constructor(private readonly b: Bringing) {}

  private static split(c: FCurve): { bone: string; name: string; head: string; rest: string } | null {
    const m = c.target_type === 'object' ? CONSTRAINT.exec(c.path) : null;
    if (!m) return null;
    return {
      bone: m[1] ? (JSON.parse(m[1]) as string) : '',
      name: JSON.parse(m[2]!) as string,
      head: m[1] ? `pose.bones[${m[1]}].` : '',
      rest: c.path.slice(m[0].length),
    };
  }

  /** Whether what a curve of the document is about was there in the older state under the same name. */
  known(c: FCurve): boolean {
    const t = Ties.split(c);
    if (!t) return true;
    const now = tiesOf(this.b.doc.getObject(c.target_id), t.bone).find((x) => x.name === t.name);
    const was = tiesOf(this.b.old.getObject(c.target_id), t.bone).find((x) => x.name === t.name);
    return !now || (!!was && sameTie(now, was));
  }

  /** The channel of the document a curve of the older state goes to; null: it held nothing in the stretch. */
  channel(c: FCurve, s: Stretch): FCurve | null {
    const t = Ties.split(c);
    if (!t) return c;
    const { doc, old } = this.b;
    const o = doc.getObject(c.target_id);
    const was = old.getObject(c.target_id);
    const had = tiesOf(was, t.bone).find((x) => x.name === t.name);
    if (!o || !was || !had) return c;
    const list = tiesOf(o, t.bone);
    const named = (name: string): FCurve => ({
      ...c,
      path: `${t.head}constraints[${JSON.stringify(name)}].${t.rest}`,
    });
    const same = list.find((x) => x.name === t.name && sameTie(x, had));
    if (same) return c;
    const other = list.find((x) => sameTie(x, had));
    if (other) return named(other.name);
    if (t.rest === 'influence' && !holds(c, s)) return null;
    // the same name for all the bones that look there together
    const key = `${o.id} ${t.name}`;
    let name = this.names.get(key);
    if (name === undefined) {
      const taken = new Set(
        [o.constraints, ...Object.values(o.pose?.bones ?? {}).map((x) => x.constraints ?? [])]
          .flat()
          .map((x) => x.name),
      );
      this.names.set(key, (name = uniqueName(t.name, taken)));
    }
    if (had.target && !this.b.has(had.target)) this.b.addMissing(this.b.withNeeds([had.target]), true);
    // before what came after it: limits come last
    const order = tiesOf(was, t.bone);
    const later = new Set(order.slice(order.indexOf(had) + 1).map((x) => x.name));
    const at = list.findIndex((x) => later.has(x.name));
    const next = [...list];
    next.splice(at < 0 ? next.length : at, 0, { ...had, name, influence: 0 });
    if (!t.bone) doc.updateObject(o.id, { constraints: next });
    else {
      const p = o.pose.bones[t.bone] ?? was.pose.bones[t.bone]!;
      doc.updateObject(o.id, {
        pose: { ...o.pose, bones: { ...o.pose.bones, [t.bone]: { ...p, constraints: next } } },
      });
    }
    return named(name);
  }
}

/** Whether a curve is anything but 0 in a stretch of the older state. */
function holds(c: FCurve, s: Stretch): boolean {
  for (let f = s.from; f <= s.to; f += 0.5) if (Math.abs(curveValue(c, f) ?? 0) > 1e-6) return true;
  return false;
}

/** The clips that play within a stretch. */
function clips(b: Bringing, id: string, s: Stretch): void {
  const [was, now] = [b.old.getObject(id)?.nla_tracks ?? [], b.doc.getObject(id)?.nla_tracks ?? []];
  if (!was.length && !now.length) return;
  const [from, to] = [s.from + s.by, s.to + s.by];
  const back = was.map((t) => ({
    ...t,
    strips: t.strips
      .filter((x) => x.frame_start >= s.from - NEXT && x.frame_end <= s.to + NEXT)
      .map((x) => ({ ...x, frame_start: x.frame_start + s.by, frame_end: x.frame_end + s.by })),
  }));
  const tracks: NlaTrackData[] = now.map((t) => ({
    ...t,
    strips: t.strips.filter((x) => !(x.frame_start >= from - NEXT && x.frame_end <= to + NEXT)),
  }));
  for (const t of back) {
    if (!t.strips.length) continue;
    const i = tracks.findIndex((x) => x.id === t.id);
    if (i < 0) tracks.push(t);
    else
      tracks[i] = {
        ...tracks[i]!,
        strips: [...tracks[i]!.strips, ...t.strips].sort((x, y) => x.frame_start - y.frame_start),
      };
  }
  if (sameFields(tracks, now)) return;
  b.addMissing(b.withNeeds(back.flatMap((t) => t.strips.map((x) => x.action))), false);
  b.doc.updateObject(id, { nla_tracks: tracks });
}
/** A clip of a shot may begin or end this many frames beside it. */
const NEXT = 1;

/** What holds from a frame to a frame and comes and goes round it: a pin, a correction. */
interface Held {
  id: string;
  from: number;
  until: number;
  ease_in: number;
  ease_out: number;
}

/**
 * What holds within a stretch as it did in the older state, and beside it as it does now: what reaches over an end of
 * the stretch is cut there, unless it is the same within it in both states.
 */
function spans<T extends Held>(was: readonly T[], now: readonly T[], s: Stretch, moved: (x: T) => T): T[] {
  const [from, to] = [s.from + s.by, s.to + s.by];
  const over = (x: T) => x.from <= to && x.until >= from;
  const within = (x: T): T => {
    const [a, b] = [Math.max(from, x.from), Math.min(to, x.until)];
    return {
      ...x,
      from: a,
      until: b,
      ease_in: Math.min(x.ease_in, a - from),
      ease_out: Math.min(x.ease_out, to - b),
    };
  };
  const back = new Map(was.map(moved).flatMap((x) => (over(x) ? [[x.id, within(x)] as const] : [])));
  const beside = now.flatMap((x): T[] => {
    if (!over(x)) return [x];
    const same = back.get(x.id);
    if (same && sameFields(within(x), same)) {
      back.delete(x.id);
      return [x];
    }
    const before = x.from < from ? [{ ...x, until: from - 1, ease_out: 0 }] : [];
    const after = x.until > to ? [{ ...x, from: to + 1, ease_in: 0 }] : [];
    return [...before, ...after];
  });
  const ids = new Set<string>();
  return [...beside, ...back.values()].map((x) => {
    const id = ids.has(x.id) ? newId() : x.id;
    ids.add(id);
    return id === x.id ? x : { ...x, id };
  });
}

/** What pins hold and what corrections do within a stretch. */
function layers(b: Bringing, id: string, s: Stretch): void {
  const [was, now] = [b.old.getObject(id)?.pose, b.doc.getObject(id)?.pose];
  if (!was || !now || ![was, now].some((p) => p.pins?.length || p.fixes?.length)) return;
  const at = <T extends Held>(x: T): T => ({ ...x, from: x.from + s.by, until: x.until + s.by });
  const pins = spans(was.pins ?? [], now.pins ?? [], s, at);
  const names = new Set<string>();
  const fixes = spans(was.fixes ?? [], now.fixes ?? [], s, (f) => ({
    ...at(f),
    keys: f.keys.map((k) => ({ ...k, frame: k.frame + s.by })),
  })).map((f) => {
    const name = uniqueName(f.name, names);
    names.add(name);
    return name === f.name ? f : { ...f, name };
  });
  if (sameFields([pins, fixes], [now.pins ?? [], now.fixes ?? []])) return;
  const held = pins.flatMap((p) => (p.object && !b.has(p.object) ? p.object : []));
  if (held.length) b.addMissing(b.withNeeds(held), true);
  const { pins: _pins, fixes: _fixes, ...pose } = now;
  b.doc.updateObject(id, {
    pose: { ...pose, ...(pins.length ? { pins } : {}), ...(fixes.length ? { fixes } : {}) },
  });
  // (the surfaces a correction asks for are kept with the meshes, and fitted to the body as it is now)
  const fit = surfacesFitted(b.doc, id, b.old.getArmature(b.old.getObject(id)?.data ?? '')?.bones ?? []);
  for (const o of movedMeshes(b.doc, id)) {
    const then = b.old.getObject(o.id)?.surfaces;
    keepSurfaces(b.doc, o.id, then ? { ...(fit?.(o, then) ?? then), ...o.surfaces } : o.surfaces, fixes);
  }
}

/** Everybody does in the frames of a shot what they did; whoever `only` names alone. */
export function takeKeys(b: Bringing, s: Stretch, only: ReadonlySet<string> | null): void {
  const { doc, old } = b;
  const scene = doc.getScene();
  const film = { from: scene.frame_start, to: scene.frame_end };
  const mine = (c: Pick<FCurve, 'target_id'>): boolean => !only || only.has(c.target_id);
  const faces = doc.listObjects().flatMap((o) => {
    if (o.type !== 'ARMATURE' || !mine({ target_id: o.id })) return [];
    const was = old.getObject(o.id);
    if (!was) return [];
    const events = spliceFaceEvents(faceEvents(o), faceEvents(was), s);
    if (!events) return [];
    const wasMade = new Set(madeFaceCurves(old, o.id));
    return [{ id: o.id, events, made: madeFaceCurves(doc, o.id).filter((k) => wasMade.has(k)) }];
  });
  const ties = new Ties(b);
  const done = new Set<string>();
  const put = (channel: FCurve, then: FCurve | null, was: Record<string, unknown> | null): void => {
    done.add(fcurveKey(channel));
    spliceCurve(doc, channel, then, was, s, film);
  };
  for (const c of old.listFCurves()) {
    if (!mine(c) || !targetOfCurve(doc, c)) continue;
    const channel = ties.channel(c, s);
    if (channel) put(channel, c, targetOfCurve(old, c));
  }
  for (const c of doc.listFCurves()) {
    if (!mine(c) || done.has(fcurveKey(c))) continue;
    // somebody who came to the film since did nothing in that state: they stay as they are
    const was = targetOfCurve(old, c);
    if (was) put(c, null, ties.known(c) ? was : null);
  }
  for (const id of doc.objectIds())
    if (mine({ target_id: id })) {
      clips(b, id, s);
      layers(b, id, s);
    }
  for (const f of faces) moveFaceEvents(doc, f.id, f.events, f.made);
}
