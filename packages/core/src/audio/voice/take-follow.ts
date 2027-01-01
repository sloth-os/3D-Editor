import type { StripData } from '../../doc/film-types';
import type { SceneDoc } from '../../doc/scene-doc';
import { clearFace, lipsyncStrip } from '../../character/face-actions';
import { faceEvents } from '../../character/face-curves';
import { requireFigure } from '../../character/character';
import { markActing, outdatedActing } from '../../film/perform';
import { doneInSpan, sceneSpan } from '../../film/scene-keys';
import { roleActor } from '../../film/stage-shots';
import { makeSubtitles, SUBTITLE_RULES } from '../../film/subtitles';
import { filmStrips, filmTimeline } from '../../film/timeline';
import { OperatorError } from '../../operators/context';
import type { VoiceLine } from './lines';

/*
 * What goes with the voice of a line: the mouth of whoever says it, and its subtitles. A line that sounds
 * otherwise now (another take, other ends, another place) takes both along.
 */

const plain = (t: string): string => (t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');

/** The subtitles of a line: theirs by their words, near where it is heard. */
export function subtitlesOf(
  doc: SceneDoc,
  l: Pick<VoiceLine, 'speaker' | 'text'>,
  at: { start: number; length: number },
) {
  const film = filmTimeline(doc);
  const near = film.fps;
  const text = ` ${plain(l.text)} `;
  return filmStrips(doc, film, { muted: true })
    .filter((s) => {
      if (
        s.strip.type !== 'SUBTITLE' ||
        s.start > at.start + at.length + near ||
        s.start + s.length < at.start - near
      )
        return false;
      const words = plain((s.strip.text ?? '').replace(/^[^\n:]{1,60}: /, ''));
      return (
        !!words &&
        (!s.strip.speaker || s.strip.speaker.toUpperCase() === l.speaker.toUpperCase()) &&
        text.includes(` ${words} `)
      );
    })
    .sort((a, b) => a.start - b.start);
}

/** Lays the subtitles a line had anew over its voice; says how many there are now. */
function subtitlesFollow(
  doc: SceneDoc,
  l: VoiceLine,
  strip: StripData,
  was: { start: number; length: number },
): number {
  const old = subtitlesOf(doc, l, was);
  const film = filmTimeline(doc);
  const now = filmStrips(doc, film).find((s) => s.strip.id === strip.id);
  const speech = strip.sound ? doc.getSound(strip.sound)?.speech : null;
  if (!old.length || !now || !speech) return 0;
  const inFilm = (seconds: number) => ((seconds - strip.offset) / Math.max(0.01, strip.speed)) * film.fps;
  const longest = Math.max(...old.flatMap((s) => (s.strip.text ?? '').split('\n').map((x) => x.length)));
  const named = /^([^\n:]{1,60}: )/.exec(old[0].strip.text ?? '')?.[1] ?? '';
  const cues = makeSubtitles(
    [
      {
        start: now.start,
        length: now.length,
        speaker: l.speaker,
        text: named && !plain(l.text).startsWith(plain(named)) ? named + l.text : l.text,
        words: speech.words.map((w) => ({ text: w.text, start: inFilm(w.start), end: inFilm(w.end) })),
      },
    ],
    film.fps,
    // (an upright film has them in shorter lines)
    { max_chars: Math.max(longest, SUBTITLE_RULES.max_chars) },
  );
  const mine = new Set(old.map((s) => s.strip.id));
  const others = filmStrips(doc, film, { muted: true }).filter(
    (s) => s.strip.type === 'SUBTITLE' && !mine.has(s.strip.id) && s.strip.channel === old[0].strip.channel,
  );
  const next = Math.min(...others.filter((s) => s.start > now.start).map((s) => s.start));
  const before = others.filter((s) => s.start <= now.start).sort((a, b) => b.start - a.start)[0];
  const [first] = cues;
  const { gap } = SUBTITLE_RULES;
  if (
    first &&
    before &&
    before.start + before.length > first.start - gap &&
    first.start - gap - before.start >= 1
  )
    doc.updateStrip(before.strip.id, { frame_length: first.start - gap - before.start });
  cues.forEach((c, i) => {
    const on =
      film.shots.find((s) => c.start >= s.start && c.start < s.start + s.length) ??
      film.shots[film.shots.length - 1];
    const length = Math.max(1, Math.min(c.length, next - gap - c.start));
    const set: Partial<StripData> = {
      shot: on?.shot.id ?? null,
      frame_start: c.start - (on?.start ?? 0),
      frame_length: length,
      text: c.text,
      name: c.text.replace(/\s+/g, ' ').slice(0, 60),
    };
    const own = old[i]?.strip;
    if (own) doc.updateStrip(own.id, set);
    else {
      const { id: _id, ...like } = old[0].strip;
      doc.addStrip({ ...like, ...set });
    }
  });
  for (const s of old.slice(cues.length)) doc.removeStrip(s.strip.id);
  return cues.length;
}

export interface Followed {
  /** Who moves the mouth to it now. */
  mouth: string | null;
  subtitles: number;
  /** Its people act by the line as it was: film.perform fits their gestures to it. */
  acting_to_do: boolean;
  warnings: string[];
}

/**
 * Runs a change of a line's strip and has the mouth and the subtitles go along. What film.perform wrote still
 * counts as written by it afterwards.
 */
export function followingVoice(doc: SceneDoc, l: VoiceLine, change: () => string | null): Followed {
  const { fps } = doc.getScene();
  const { scenes } = doc.getFilm();
  const outdated = new Set(outdatedActing(doc));
  const already = outdated.has(l.scene);
  const acting = scenes[l.scene]?.acting;
  const span = acting ? sceneSpan(doc, l.scene) : null;
  const written = new Set(
    span ? acting!.parts.filter((p) => doneInSpan(doc, p.object, span) === p.mark).map((p) => p.object) : [],
  );
  const sounds = new Set([l.strip?.sound, l.made, ...l.takes.map((t) => t.sound)].filter(Boolean));
  const was = l.strip ?? { start: l.place?.start ?? 0, length: l.place?.length ?? 0 };
  const out: Followed = { mouth: null, subtitles: 0, acting_to_do: false, warnings: [] };

  const id = change();
  const strip = id ? doc.getStrip(id) : null;

  const actor = l.off ? null : roleActor(doc, l.speaker);
  let face = null;
  try {
    face = actor && requireFigure(doc, actor).meta;
  } catch {
    // (a mannequin has no mouth)
  }
  if (face) {
    try {
      // the line as it sounded before: its mouth may lie where the new one does not
      for (const e of faceEvents(doc.getObject(face.id)))
        if (e.type === 'speech' && e.sound && sounds.has(e.sound) && near(e.frame))
          clearFace(doc, face.id, { from: e.frame, to: e.frame, types: ['speech'] });
      if (strip) {
        lipsyncStrip(doc, face.id, strip.id);
        out.mouth = face.name;
      }
    } catch (e) {
      if (!(e instanceof OperatorError)) throw e;
      out.warnings.push(`The mouth of ${face.name} did not go along: ${e.message}.`);
    }
  }
  if (strip) out.subtitles = subtitlesFollow(doc, l, strip, was);

  if (acting && span) {
    const film = filmTimeline(doc);
    const now = strip && filmStrips(doc, film).find((s) => s.strip.id === strip.id);
    // whoever listens and answers does it by the line's end
    const moved = now
      ? Math.max(Math.abs(now.start - was.start), Math.abs(now.start + now.length - was.start - was.length))
      : fps;
    if (moved > fps * 0.35) outdated.add(l.scene);
    markActing(doc, outdated, (number, parts) =>
      number === l.scene
        ? parts.map((p) =>
            written.has(p.object) ? { ...p, mark: doneInSpan(doc, p.object, span) ?? '' } : p,
          )
        : parts,
    );
    out.acting_to_do = already || outdated.has(l.scene);
  }
  return out;

  /** Whether a mouth's event lies in the pictures of this line: the same take may be heard twice. */
  function near(frame: number): boolean {
    const s = sceneSpan(doc, l.scene);
    return !s || (frame >= s.from - fps && frame <= s.to + fps);
  }
}
