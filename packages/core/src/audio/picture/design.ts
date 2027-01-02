import type { DesignedStrip, SoundDesign, SoundRoom, StripData } from '../../doc/film-types';
import { defaultSceneInfo } from '../../doc/film-defaults';
import type { SceneDoc } from '../../doc/scene-doc';
import { playedSounds } from '../../film/other-cuts';
import { filmStrips, filmTimecode, filmTimeline } from '../../film/timeline';
import { ContentHash } from '../../util/content-hash';
import { stableStringify } from '../../util/json';
import { freeSoundChannel } from '../files';
import { findSoundGenerator, recipeInfo, renderRecipe } from '../generators';
import { soundOfRecipe } from '../placing';
import { bedOf } from './beds';
import type { DesignPart, SoundCue } from './cue';
import { effectCues } from './effects';
import { happeningCues } from './happenings';
import { impactCues } from './impacts';
import { peopleCues } from './people';
import { placeCues } from './places';
import { PictureReader, type SceneRun } from './reader';
import { scriptCues } from './script';
import { touchCues } from './touches';

/*
 * The whole sound of a film but its voices and its music, from what is in the picture: collects the cues of
 * all parts, and writes them as strips. A strip is known by its key; how it was written is kept as a mark,
 * so that making the sound again replaces what is still as it was made and leaves alone what somebody has
 * changed or thrown away.
 */

export interface DesignOptions {
  parts: ReadonlySet<DesignPart>;
  /** Only these script scenes; absent: all. */
  scenes?: ReadonlySet<string>;
  /** Only these shots (steps, clothes, impacts). */
  shots?: ReadonlySet<string>;
  /** Also what was changed or thrown away by hand is made anew. */
  replace: boolean;
  /** Only these people, by their objects. */
  who?: ReadonlySet<string>;
  /** Whether scenes get the room their place has. */
  rooms: boolean;
  /** Only these things (impacts). */
  things?: ReadonlySet<string>;
}

export interface DesignedScene {
  scene: string;
  heading: string;
  from: number;
  to: number;
  room: SoundRoom | null;
  bed: string[];
  /** Strips written, by part. */
  made: Partial<Record<DesignPart, number>>;
  sounds: { name: string; strip: string; film_frame: number; timecode: string }[];
}

export interface Designed {
  strips: number;
  /** Strips of an earlier time that were replaced or are no longer needed. */
  removed: number;
  /** Left as they are, because somebody changed them or threw them away. */
  kept: { name: string; strip: string | null; why: 'changed by hand' | 'removed by hand' }[];
  scenes: DesignedScene[];
  steps: number;
  warnings: string[];
}

const round = (v: number, d = 2): number => Math.round(v * 10 ** d) / 10 ** d;

/** A mark of a strip as it is heard: another channel is only another place for it. */
export function stripMark(s: StripData): string {
  const { id: _id, channel: _channel, ...rest } = s;
  return new ContentHash().value(stableStringify(rest)).digest();
}

/** All cues of the film's picture. */
export function pictureCues(r: PictureReader, o: DesignOptions): { cues: SoundCue[]; steps: number } {
  const runs = r.runs.filter((x) => !o.scenes || o.scenes.has(x.scene));
  const scenes = new Set(runs.map((x) => x.scene));
  const shots = runs.flatMap((x) => x.shots).filter((s) => !o.shots || o.shots.has(s.shot.id));
  const has = (p: DesignPart) => o.parts.has(p);
  const cues: SoundCue[] = [];
  let steps = 0;
  if (has('PLACES')) cues.push(...placeCues(r, runs));
  if (has('STEPS') || has('CLOTHES'))
    cues.push(
      ...peopleCues(r, shots, { who: o.who, steps: has('STEPS'), clothes: has('CLOTHES') }, (h) => {
        steps += h.steps.length;
      }),
    );
  const touches = has('TOUCHES') || has('SCRIPT') ? touchCues(r, scenes, o.who) : [];
  if (has('TOUCHES')) cues.push(...touches.filter((c) => !o.shots || (!!c.shot && o.shots.has(c.shot))));
  const seen = has('EFFECTS') || has('SCRIPT') ? [...effectCues(r, runs), ...happeningCues(r, runs)] : [];
  if (has('EFFECTS')) cues.push(...seen);
  if (has('IMPACTS')) cues.push(...impactCues(r, shots, o.things));
  if (has('SCRIPT'))
    cues.push(
      ...scriptCues(r, scenes).filter((c) => ![...seen, ...touches].some((x) => sameMoment(r, c, x))),
    );
  afterTheBang(r, cues);
  const levels = r.doc.getFilm().sound_design?.levels;
  // a thunder now and then does not fall together with the one the film is about
  const named = cues.filter((c) => c.part === 'SCRIPT' || c.part === 'EFFECTS');
  const chance = (c: SoundCue) => c.key.startsWith('spot:') && named.some((x) => sameMoment(r, c, x));
  for (let i = cues.length - 1; i >= 0; i--) if (chance(cues[i])) cues.splice(i, 1);
  for (const c of cues) {
    c.gain += levels?.[c.part] ?? 0;
    // a film without a script has no scenes that could hold a room: its strips do
    if (!r.scenes.has(c.scene) && c.room === undefined && c.bus === 'EFFECTS' && o.rooms)
      c.room = bedOf(r.place(c.scene)).room ?? undefined;
  }
  return { cues, steps };
}

const BANG = /^sfx\.(?:thunder|explosion|glass_break|debris|knock|firework)$/;
/** Seconds until somebody gasps at what startles. */
const STARTLED_S = 0.3;

/** Who is frightened by a bang gasps after it, not before. */
function afterTheBang(r: PictureReader, cues: SoundCue[]): void {
  const bangs = cues.filter((c) => BANG.test(c.source.generator));
  for (const c of cues) {
    if (c.source.generator !== 'voice.sound' || c.source.params.kind !== 'GASP') continue;
    const at = cueStart(r, c);
    const bang = bangs
      .map((b) => cueStart(r, b) + STARTLED_S * r.fps)
      .find((t) => at < t && at > t - 1.5 * r.fps);
    if (bang !== undefined) c.at += bang - at;
  }
}

/** Film frame a cue begins at. */
const cueStart = (r: PictureReader, c: SoundCue): number =>
  (r.film.shots.find((s) => s.shot.id === c.shot)?.start ?? 0) + c.at;

/** What the words name and the picture shows is heard once: where it is seen. */
function sameMoment(r: PictureReader, said: SoundCue, seen: SoundCue): boolean {
  if (said.scene !== seen.scene || said.source.generator !== seen.source.generator) return false;
  const [a, b] = [cueStart(r, said), cueStart(r, seen)];
  return a > b - SAME_S * r.fps && a < b + (seen.length ?? 0) + SAME_S * r.fps;
}
/** Seconds between a word and its picture that are still one thing. */
const SAME_S = 5;

/** Whether a strip made before belongs to what is made now, and is replaced by it. */
function inScope(key: string, r: PictureReader, o: DesignOptions): boolean {
  const [kind, a, b] = key.split(':');
  const shotScene = (id: string) => r.film.shots.find((s) => s.shot.id === id)?.film.scene;
  const scene = (n: string | undefined) => !o.scenes || n === undefined || o.scenes.has(n);
  const shot = (id: string) => (!o.shots || o.shots.has(id)) && scene(shotScene(id));
  const gone = (id: string) => !r.film.shots.some((s) => s.shot.id === id);
  switch (kind) {
    case 'place':
    case 'spot':
      return o.parts.has('PLACES') && scene(a);
    case 'steps':
      return o.parts.has('STEPS') && (gone(a) || shot(a)) && (!o.who || o.who.has(b));
    case 'clothes':
      return o.parts.has('CLOTHES') && (gone(a) || shot(a)) && (!o.who || o.who.has(b));
    case 'touch':
      return o.parts.has('TOUCHES') && (gone(a) || shot(a)) && (!o.who || o.who.has(b));
    case 'effect':
      return o.parts.has('EFFECTS') && scene(a);
    case 'impact':
    case 'pass':
      return o.parts.has('IMPACTS') && (gone(a) || shot(a)) && (!o.things || o.things.has(b));
    case 'script':
      return o.parts.has('SCRIPT') && scene(a);
  }
  return false;
}

/** Makes the sound of the picture and writes it into the film. */
export function designSound(doc: SceneDoc, o: DesignOptions, r = new PictureReader(doc)): Designed {
  const { cues, steps } = pictureCues(r, o);
  const film = r.film;
  const before = doc.getFilm().sound_design;
  const warnings: string[] = [];
  const out: Designed = { strips: 0, removed: 0, kept: [], scenes: [], steps, warnings };
  const wanted = new Set(cues.map((c) => c.key));
  const stays: DesignedStrip[] = [];
  const locked = new Set<string>();
  const dropped = new Set<string>();

  // who threw all of it away begins anew
  const there = (before?.strips ?? []).some((d) => inScope(d.key, r, o) && doc.getStrip(d.strip));

  doc.transact(() => {
    for (const d of before?.strips ?? []) {
      const strip = doc.getStrip(d.strip);
      if (!inScope(d.key, r, o)) {
        stays.push(d);
        continue;
      }
      if (!o.replace && there && (!strip || stripMark(strip) !== d.mark)) {
        // what nobody asks for any more is forgotten once it is gone
        if (!strip && !wanted.has(d.key)) continue;
        stays.push(d);
        locked.add(d.key);
        out.kept.push({
          name: strip?.name ?? cues.find((c) => c.key === d.key)!.name,
          strip: strip?.id ?? null,
          why: strip ? 'changed by hand' : 'removed by hand',
        });
        continue;
      }
      if (!strip) continue;
      if (strip.sound) dropped.add(strip.sound);
      doc.removeStrip(strip.id);
      out.removed++;
    }

    const taken = filmStrips(doc, film, { muted: true }).map((s) => ({
      channel: s.strip.channel,
      bus: s.strip.type === 'SOUND' ? s.strip.bus : null,
      from: s.start,
      to: s.start + s.length,
    }));
    const made = new Map<string, DesignedScene>();
    for (const run of r.runs) {
      if (o.scenes && !o.scenes.has(run.scene)) continue;
      if (o.shots && !run.shots.some((s) => o.shots!.has(s.shot.id))) continue;
      const was = made.get(run.scene);
      if (was) was.to = Math.round(run.to);
      else made.set(run.scene, sceneOf(r, run));
    }
    const strips: DesignedStrip[] = [];
    // one after the other in time: channels fill from the lowest
    const inOrder = cues
      .filter((c) => !locked.has(c.key))
      .map((c) => ({ c, start: (film.shots.find((s) => s.shot.id === c.shot)?.start ?? 0) + c.at }))
      .sort((a, b) => (a.c.bus < b.c.bus ? -1 : a.c.bus > b.c.bus ? 1 : 0) || a.start - b.start);
    for (const { c, start } of inOrder) {
      const g = findSoundGenerator(c.source.generator)!;
      const sound = doc.getSound(soundOfRecipe(doc, g, c.source.params, c.source.seed ?? 1).id)!;
      const info = recipeInfo(sound.recipe!)!;
      let at = c.at;
      let begins = start;
      let offset = 0;
      if (c.accent && !info.loop) {
        const lead = renderRecipe(sound.recipe!).accent * film.fps;
        at -= lead;
        begins -= lead;
        // what would begin before the film begins in its middle
        if (begins < 0) {
          offset = -begins / film.fps;
          at -= begins;
          begins = 0;
        }
      }
      const plays = c.length ?? (c.loop ? film.length - begins : sound.duration * film.fps);
      const channel = freeSoundChannel(taken, c.bus, begins, begins + plays);
      taken.push({ channel, bus: c.bus, from: begins, to: begins + plays });
      const { heard } = c;
      const lowpass = Math.min(c.lowpass ?? Infinity, heard?.lowpass ?? Infinity);
      const envelope = heard?.envelope ?? [];
      const flat = envelope.length === 1 ? envelope[0][1] : 0;
      const id = doc.addStrip({
        type: 'SOUND',
        name: c.name,
        channel,
        shot: c.shot,
        frame_start: round(at, 4),
        frame_length: c.length === undefined ? 0 : round(c.length, 4),
        sound: sound.id,
        bus: c.bus,
        gain_db: round(c.gain + flat, 1),
        pan: heard?.pan ?? 0,
        loop: c.loop ?? false,
        offset: round(offset, 4),
        fade_in: c.fade_in ?? 0,
        fade_out: c.fade_out ?? 0,
        envelope: envelope.length > 1 ? envelope : [],
        ...(heard?.pan_curve ? { pan_curve: heard.pan_curve } : {}),
        ...(Number.isFinite(lowpass) ? { lowpass } : {}),
        ...(c.room !== undefined ? { room: c.room } : {}),
      });
      strips.push({ strip: id, key: c.key, mark: stripMark(doc.getStrip(id)!) });
      const scene = made.get(c.scene);
      if (scene) {
        scene.made[c.part] = (scene.made[c.part] ?? 0) + 1;
        if (c.part !== 'PLACES' || c.key.startsWith('spot'))
          scene.sounds.push({
            name: c.name,
            strip: id,
            film_frame: round(start),
            timecode: filmTimecode(Math.max(0, start), film.fps),
          });
      }
      out.strips++;
    }

    // sounds nothing plays any more go with their strips
    const used = playedSounds(doc);
    for (const id of dropped) if (!used.has(id) && doc.getSound(id)?.source === 'RECIPE') doc.removeSound(id);

    const rooms: SoundDesign['rooms'] = { ...before?.rooms };
    const { scenes } = doc.getFilm();
    let changed = false;
    for (const scene of made.values()) {
      if (!r.scenes.has(scene.scene)) {
        if (o.rooms) scene.room = bedOf(r.place(scene.scene)).room;
        continue;
      }
      const info = scenes[scene.scene];
      const given = info?.room;
      const mine = rooms[scene.scene];
      // a room somebody else chose stays
      const byHand = given ? stableStringify(given) !== stableStringify(mine ?? null) : !!mine;
      if (!o.rooms || (byHand && !o.replace)) {
        scene.room = given ?? null;
        continue;
      }
      const room = bedOf(r.place(scene.scene)).room;
      scene.room = room;
      if (stableStringify(room) === stableStringify(given ?? null)) continue;
      const { room: _was, ...rest } = info ?? defaultSceneInfo();
      scenes[scene.scene] = room ? { ...rest, room } : rest;
      changed = true;
      if (room) rooms[scene.scene] = room;
      else delete rooms[scene.scene];
    }
    doc.updateFilm({
      ...(changed ? { scenes } : {}),
      sound_design: { ...before, strips: [...stays, ...strips], rooms },
    });
    out.scenes = [...made.values()];
  });
  return out;
}

function sceneOf(r: PictureReader, run: SceneRun): DesignedScene {
  const bed = bedOf(r.place(run.scene));
  return {
    scene: run.scene,
    heading: r.scenes.get(run.scene)?.heading ?? '',
    from: Math.round(run.from),
    to: Math.round(run.to),
    room: null,
    bed: bed.layers.map((l) => l.what),
    made: {},
    sounds: [],
  };
}

/** Strips the sound was made of whose picture has changed since: shots gone, or beds that are too short. */
export function outdatedDesign(doc: SceneDoc): boolean {
  const design = doc.getFilm().sound_design;
  if (!design?.strips.length) return false;
  const film = filmTimeline(doc);
  const ids = new Set(film.shots.map((s) => s.shot.id));
  const strips = new Map(filmStrips(doc, film, { muted: true }).map((s) => [s.strip.id, s]));
  let end = 0;
  for (const d of design.strips) {
    const [kind, shot] = d.key.split(':');
    if (/^(?:steps|clothes|touch|impact|pass)$/.test(kind) && !ids.has(shot)) return true;
    const s = strips.get(d.strip);
    if (kind === 'place' && s) end = Math.max(end, s.start + s.length);
  }
  const last = film.shots[film.shots.length - 1];
  return (
    end > 0 && !!last && Math.abs(end - Math.max(film.length, last.start + last.length)) > film.fps * 0.5
  );
}
