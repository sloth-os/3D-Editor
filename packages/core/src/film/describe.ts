import type { SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import { shotSets } from '../eval/shot-scene';
import { lookWords } from '../look/words';
import { completeLook, isNeutralLook } from '../look/settings';
import { filmBreakdown } from './breakdown';
import { filmChecks } from './checks';
import { titlePlain } from './title-layout';
import { filmStrips, filmTimecode, filmTimeline, markerFilmFrame } from './timeline';

/*
 * The whole film told in words and in data: for an agent, or a person who opens a project somebody else
 * made. It reads the document and changes nothing.
 */

const round = (v: number): number => Math.round(v * 100) / 100;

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
              ...(s.gap ? { gap: s.gap } : {}),
              ...(s.speed !== 1 ? { speed: s.speed } : {}),
              ...(s.hold ? { hold: s.hold } : {}),
              ...(s.film.look ? { own_look: Object.keys(s.film.look) } : {}),
              ...(s.film.world ? { own_world: Object.keys(s.film.world) } : {}),
              ...(s.film.notes.length
                ? {
                    notes: s.film.notes.map(({ id, author, text, frame, resolved }) => ({
                      id,
                      author,
                      text,
                      frame,
                      resolved,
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
    actor: object(r.actor),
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
  for (const s of scenes) {
    text.push(
      '',
      `Scene ${s.number}: ${s.heading}. ${s.film_start === null ? `No shots yet; reads as ${s.script_seconds} s.` : `${s.shots.length} shots, ${s.film_seconds} s from ${time(s.film_start)}.`}` +
        `${s.set ? ` Set: ${s.set}.` : ''}${s.mood ? ` Mood: ${s.mood}.` : ''}`,
    );
    if (s.places.length) text.push(`  Begins with ${s.places.map(placeWords).join(', ')}.`);
    for (const x of shots) if (x.scene === s.number) text.push(shotLine(x));
  }
  const loose = shots.filter((x) => !scenes.some((s) => s.number === x.scene));
  if (loose.length) text.push('', 'Shots of no scene:', ...loose.map(shotLine));
  if (strips.length) {
    const by = new Map<string, number>();
    for (const s of strips) by.set(s.type, (by.get(s.type) ?? 0) + 1);
    text.push('', `Strips: ${[...by].map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ')}.`);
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

  function shotLine(x: (typeof shots)[number]): string {
    const d = x as (typeof shots)[number] & { shows?: string; move?: string | null };
    return (
      `  ${x.timecode}  ${x.name}  ${x.seconds} s  ${(x.framing ?? 'no framing').replace(/_/g, ' ')}` +
      `${d.move && d.move !== 'locked_off' ? `, ${d.move.replace(/_/g, ' ')}` : ''}` +
      `${x.camera ? '' : ' (no camera)'}${d.shows ? `  ${d.shows.replace(/\s+/g, ' ').slice(0, 140)}` : ''}`
    );
  }
}
