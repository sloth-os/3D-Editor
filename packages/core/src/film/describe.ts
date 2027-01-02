import { USUAL_OUTFIT } from '../character/worn';
import type { SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import { shotSets } from '../eval/shot-scene';
import { lookWords } from '../look/words';
import { completeLook, isNeutralLook } from '../look/settings';
import { approvalTold } from './approve';
import { filmBreakdown, tellsLine } from './breakdown';
import { marksSeen, marksStand } from './camera-mark';
import { wholeMark } from './camera-marks';
import { filmChecks } from './checks';
import { filmNotes, noteDrawn, noteState, noteWords } from './notes';
import { roleActor } from './stage-shots';
import { titlePlain } from './title-layout';
import { filmStrips, filmTimecode, filmTimeline, markerFilmFrame, type FilmShot } from './timeline';

/*
 * The whole film told in words and in data: for an agent, or a person who opens a project somebody else
 * made. It reads the document and changes nothing.
 */

const round = (v: number): number => Math.round(v * 100) / 100;

/** The marks of a shot's camera as a director said them, with when it sets off for each and when it is there. */
function marksTold(s: FilmShot, fps: number) {
  const { marks } = s.film.camera_marks!;
  const seconds = (f: number): number => round(f / fps / s.speed);
  return marksSeen(s).map(({ mark, index, from, to, own }) => {
    // (those before the shot are not told: the first one says all it has from them)
    const { from: _from, to: _to, saw: _, ...words } = mark === 1 && index ? wholeMark(marks, index) : own;
    return { leaves_s: seconds(from), there_s: seconds(to), ...words };
  });
}

/** The film as data (scenes, shots with their film time, strips, sounds, what is missing) and as text. */
export function describeFilm(doc: SceneDoc, o: { scene?: string; detail?: boolean; checks?: boolean } = {}) {
  const film = filmTimeline(doc);
  const { fps } = film;
  const settings = doc.getFilm();
  const script = filmBreakdown(doc);
  const time = (frame: number) => filmTimecode(frame, fps);
  const object = (id: string | null) => (id ? (doc.getObject(id)?.name ?? null) : null);
  const collection = (id: string | null) => (id ? (doc.getCollection(id)?.name ?? null) : null);
  const wanted = (n: string) => !o.scene || n === o.scene;
  const notes = filmNotes(film);

  const shots = film.shots
    .filter((s) => wanted(s.film.scene))
    .map((s) => {
      const plan = s.film.plan;
      const sets = shotSets(settings, s.film);
      return {
        id: s.shot.id,
        name: s.shot.name,
        scene: s.film.scene || null,
        status: s.film.status,
        ...(s.film.approved ? { approved: approvalTold(s.film.approved) } : {}),
        film_start: s.start,
        film_end: s.start + s.length - 1,
        timecode: time(s.start),
        seconds: round(s.length / fps),
        scene_frames: [s.shot.frame_start, s.shot.frame_end],
        camera: object(s.shot.camera),
        framing: s.shot.framing,
        ...(o.detail === false
          ? {}
          : {
              purpose: plan?.purpose || null,
              angle: s.shot.angle,
              height: s.shot.height,
              move: s.shot.move,
              ...(s.film.camera_marks
                ? {
                    camera_marks: marksTold(s, fps),
                    ...(marksStand(doc, s.shot) ? {} : { camera_changed_by_hand: true }),
                  }
                : {}),
              subjects: s.shot.subjects.map((id) => object(id)),
              who: plan?.who ?? [],
              shows: plan?.text ?? s.shot.notes,
              lines: (plan?.lines ?? []).map((l) => ({
                speaker: l.speaker,
                text: l.text,
                film_frame: Math.round(s.start + l.frame / s.speed),
              })),
              sets: sets ? sets.map((id) => collection(id) ?? 'a set that is gone') : null,
              transition: s.transition ? { type: s.transition.type, length: s.transition.length } : null,
              ...(s.ending ? { ending: { type: s.ending.type, length: s.ending.length } } : {}),
              ...(s.gap ? { gap: s.gap } : {}),
              ...(s.speed !== 1 ? { speed: s.speed } : {}),
              ...(s.hold ? { hold: s.hold } : {}),
              ...wears(s.film.wears),
              ...(s.film.look ? { own_look: Object.keys(s.film.look) } : {}),
              ...(s.film.world ? { own_world: Object.keys(s.film.world) } : {}),
              ...(s.film.notes.length
                ? {
                    notes: notes
                      .filter((n) => n.shot.id === s.shot.id)
                      .map(({ number, note: { drawing, created_at: _, answers, done, ...note } }) => ({
                        ...note,
                        ...(number === null ? {} : { number }),
                        ...(drawing?.length ? { drawn: noteDrawn({ drawing }) } : {}),
                        ...(answers
                          ? { answers: answers.map((a) => ({ author: a.author, text: a.text })) }
                          : {}),
                        ...(done ? { done_by: done.by } : {}),
                      })),
                  }
                : {}),
            }),
      };
    });

  const scenes = script.scenes
    .filter((s) => wanted(s.number) && (s.heading || s.lines.length))
    .map((s) => {
      const mine = film.shots.filter((x) => x.film.scene === s.number);
      const info = settings.scenes[s.number];
      return {
        number: s.number,
        heading: s.heading,
        characters: s.characters,
        lines: s.lines.length,
        script_seconds: round(s.seconds),
        film_seconds: round(mine.reduce((n, x) => n + x.length, 0) / fps),
        film_start: mine.length ? mine[0].start : null,
        shots: mine.map((x) => x.shot.name),
        set: collection(info?.set ?? null),
        places: (info?.staging?.places ?? []).map((p) => ({
          who: p.who,
          mark: p.mark || null,
          pose: p.pose,
          at: p.at.map(round),
          ...(p.from > 0 ? { comes_in_after_s: p.from } : {}),
        })),
        ...wears(info?.wears),
        acts: [...new Set((info?.acting?.parts ?? []).map((p) => p.who))],
        away: (info?.staging?.away ?? []).map((id) => object(id) ?? 'somebody who is gone'),
        mood: info?.mood ?? '',
        palette: info?.palette ?? [],
        synopsis: s.synopsis,
      };
    });

  const strips = filmStrips(doc, film, { muted: true })
    .filter((s) => {
      if (!o.scene) return true;
      const on = film.shots.find((x) => x.shot.id === s.strip.shot);
      return on?.film.scene === o.scene;
    })
    .map((s) => ({
      id: s.strip.id,
      name: s.strip.name,
      type: s.strip.type,
      channel: s.strip.channel,
      film_start: round(s.start),
      frames: Number.isFinite(s.length) ? round(s.length) : null,
      timecode: time(s.start),
      shot: s.strip.shot ? (film.shots.find((x) => x.shot.id === s.strip.shot)?.shot.name ?? null) : null,
      ...(s.strip.mute ? { mute: true } : {}),
      ...(s.strip.type === 'SOUND'
        ? { bus: s.strip.bus, sound: s.strip.sound ? (doc.getSound(s.strip.sound)?.name ?? null) : null }
        : {}),
      ...(s.strip.text ? { text: titlePlain(s.strip.text).slice(0, 200) } : {}),
    }));

  const findings = o.checks === false ? [] : filmChecks(doc, { desk: false, breakdown: script });
  const missing = o.scene ? findings.filter((f) => !f.shot || shots.some((s) => s.id === f.shot)) : findings;
  const disabled = getShots(doc).filter((s) => !s.enabled).length;
  const seconds = film.length / fps;
  const cast = settings.cast.map((r) => ({
    name: r.name,
    actor: object(roleActor(doc, r.name)),
    notes: r.notes,
    ...((c) => (c ? { lines: c.lines, scenes: c.scenes } : { lines: 0, scenes: [] }))(
      script.cast.find((c) => c.name === r.name.toUpperCase()),
    ),
  }));

  // the same in words
  const text: string[] = [];
  const look = completeLook(settings.look);
  text.push(
    `${settings.title || script.title || 'Untitled film'}${settings.author ? `, by ${settings.author}` : ''}: ` +
      `${film.shots.length} shots, ${time(film.length)} (${seconds.toFixed(1)} s at ${fps} frames a second)` +
      `${disabled ? `; ${disabled} shots are left out of the cut` : ''}.`,
  );
  if (settings.logline) text.push(settings.logline);
  if (!isNeutralLook(look)) text.push(`Look: ${lookWords(look)}.`);
  if (settings.sets.length)
    text.push(`Sets: ${settings.sets.map((id) => collection(id) ?? '(gone)').join(', ')}.`);
  if (cast.length)
    text.push(
      `Cast: ${cast.map((r) => `${r.name} (${r.actor ? `played by ${r.actor}` : 'not cast'})`).join(', ')}.`,
    );
  if (shots.length) text.push('', 'Shots: film frame, timecode, name, length, picture: what it is to show.');
  for (const s of scenes) {
    const many = `${s.shots.length} ${s.shots.length === 1 ? 'shot' : 'shots'}`;
    text.push(
      '',
      `Scene ${s.number}: ${s.heading}. ${s.film_start === null ? `No shots yet; reads as ${s.script_seconds} s.` : `${many}, ${s.film_seconds} s.`}` +
        `${s.set ? ` Set: ${s.set}.` : ''}${s.mood ? ` Mood: ${s.mood}.` : ''}`,
    );
    if (s.places.length) text.push(`  Begins with ${s.places.map(placeWords).join(', ')}.`);
    if (s.wears) text.push(`  Worn: ${s.wears.map(wornWords).join('; ')}.`);
    for (const x of shots) if (x.scene === s.number) text.push(shotLine(x));
  }
  const loose = shots.filter((x) => !scenes.some((s) => s.number === x.scene));
  if (loose.length) text.push('', 'Shots of no scene:', ...loose.map(shotLine));
  if (strips.length) {
    const by = new Map<string, typeof strips>();
    for (const s of strips) {
      const kind = s.type === 'SOUND' ? `Sound, ${(s.bus ?? 'SFX').toLowerCase()}` : titleCase(s.type);
      by.set(kind, [...(by.get(kind) ?? []), s]);
    }
    text.push('', 'Over the shots, by film frame:');
    for (const [kind, list] of by)
      text.push(
        `  ${kind}: ${list
          .slice(0, STRIPS_TOLD)
          .map((s) => `${Math.round(s.film_start)} ${stripName(s)}`)
          .join('; ')}${list.length > STRIPS_TOLD ? `; and ${list.length - STRIPS_TOLD} more` : ''}.`,
      );
  }
  const open = notes.filter((n) => n.number !== null && shots.some((s) => s.id === n.shot.id));
  for (const [state, title] of [
    [
      'TO_DO',
      'Notes of the review to do (film.note_answer {shot, note: its id, text, done: true} when one is)',
    ],
    [
      'DONE',
      'Notes that are done, to be looked at (film.note_set {shot, note: its id, resolved: true} settles one)',
    ],
  ] as const) {
    const list = open.filter((n) => noteState(n.note) === state);
    if (!list.length) continue;
    text.push('', `${title}:`);
    for (const n of list.slice(0, NOTES_TOLD))
      text.push(`  ${n.frame}  ${time(n.frame)}  ${n.shot.name}  ${noteWords(n)}, id ${n.note.id}`);
    if (list.length > NOTES_TOLD) text.push(`  and ${list.length - NOTES_TOLD} more`);
  }
  if (missing.length) {
    text.push('', 'Open:');
    for (const f of missing.slice(0, 20)) text.push(`  ${f.severity} ${f.code}: ${f.message}. ${f.fix}.`);
    if (missing.length > 20) text.push(`  and ${missing.length - 20} more (film.check)`);
  }

  return {
    title: settings.title,
    author: settings.author,
    logline: settings.logline,
    fps,
    frames: film.length,
    seconds: round(seconds),
    timecode: time(film.length),
    aspect: settings.aspect,
    look: lookWords(look),
    sets: settings.sets.map((id) => ({ id, name: collection(id) })),
    cast,
    scenes,
    shots,
    strips,
    sounds: doc.listSounds().map((s) => ({
      id: s.id,
      name: s.name,
      seconds: round(s.duration),
      ...(s.speech ? { speaker: s.speech.speaker, says: s.speech.text } : {}),
    })),
    markers: doc.listMarkers().map((m) => ({
      id: m.id,
      name: m.name,
      space: m.space,
      frame: m.frame,
      film_frame: markerFilmFrame(film, m),
    })),
    missing: missing.map((f) => ({ ...f })),
    text: text.join('\n'),
  };

  function placeWords(p: (typeof scenes)[number]['places'][number]): string {
    const late = p.comes_in_after_s ? ` after ${p.comes_in_after_s} s` : '';
    return `${p.who} (${p.pose.replace(/_/g, ' ')}${p.mark ? `, ${p.mark.replace(/_/g, ' ')}` : ''}${late})`;
  }

  /** Who wears what in a scene or a shot, where it says so. */
  function wears(worn: Record<string, string> | undefined): { wears?: { who: string; outfit: string }[] } {
    const list = Object.entries(worn ?? {}).flatMap(([id, outfit]) => {
      const who = object(id);
      return who ? [{ who, outfit }] : [];
    });
    return list.length ? { wears: list } : {};
  }

  function wornWords(w: { who: string; outfit: string }): string {
    return `${w.who} ${w.outfit === USUAL_OUTFIT ? 'the usual clothes' : `“${w.outfit}”`}`;
  }

  function shotLine(x: (typeof shots)[number]): string {
    const d = x as typeof x & ShotDetail;
    const picture = [
      (x.framing ?? 'no framing').replace(/_/g, ' '),
      d.move && d.move !== 'locked_off' ? d.move.replace(/_/g, ' ') : '',
      x.camera ? '' : 'no camera',
      d.speed ? `speed ${d.speed}` : '',
      d.transition ? d.transition.type.toLowerCase().replace(/_/g, ' ') : '',
      d.ending ? `ends with ${d.ending.type.toLowerCase()}` : '',
      d.wears ? d.wears.map(wornWords).join('; ') : '',
      x.approved
        ? `${x.approved.what === 'TIMING' ? 'timing approved' : 'approved'}${x.approved.by ? ` by ${x.approved.by}` : ''}`
        : '',
    ].filter(Boolean);
    const shows = oneLine(d.shows ?? '', SHOWS_TOLD);
    // the plan's words often hold the line already
    const said = (d.lines ?? []).flatMap((l) =>
      tellsLine(shows, l.text) ? [] : [`${l.speaker}: "${oneLine(l.text, SHOWS_TOLD)}"`],
    );
    return (
      `  ${String(x.film_start).padStart(String(film.length).length)}  ${x.timecode}  ${x.name}  ${x.seconds} s  ` +
      `${picture.join(', ')}${shows || said.length ? `: ${[shows, ...said].filter(Boolean).join(' ')}` : ''}`
    );
  }

  function stripName(s: (typeof strips)[number]): string {
    const words = s.text ? `"${oneLine(s.text, 40)}"` : oneLine(s.name, 50);
    return s.mute ? `${words} (muted)` : words;
  }
}

/** What a shot is told with besides, with `detail`. */
interface ShotDetail {
  move?: string | null;
  wears?: { who: string; outfit: string }[];
  speed?: number;
  shows?: string;
  lines?: { speaker: string; text: string }[];
  transition?: { type: string } | null;
  ending?: { type: string };
}

/** Strips of a kind, open notes, and characters of what a shot shows, that the text tells. */
const STRIPS_TOLD = 12;
const NOTES_TOLD = 40;
const SHOWS_TOLD = 160;

const titleCase = (s: string): string => s.charAt(0) + s.slice(1).toLowerCase();

function oneLine(text: string, most: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > most ? `${t.slice(0, most - 1).trimEnd()}…` : t;
}
