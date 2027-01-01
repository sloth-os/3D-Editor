import { filmLibrary } from '../../film/library';
import { heardLines } from '../../film/script-lines';
import { sceneTimes } from '../../film/scene-times';
import type { FilmShot } from '../../film/timeline';
import { thingNamed } from '../../film/stage-shots';
import type { Vec3 } from '../../math/types';
import { seedOf, type SoundCue, type SoundSource } from './cue';
import { secondsOf } from './places';
import type { PictureReader } from './reader';
import { FAR, saidSounds, type SaidSound } from './said';

/*
 * The sounds the words of the script name: a horn, a knock, a door that slams, an owl. Each at the moment
 * its sentence has in the picture.
 */

const OUTSIDE =
  /\b(?:outside|outdoors|through the (?:open )?(?:window|wall)s?|in the (?:street|garden|yard))\b/i;

/** What has no end of its own comes, stays for `seconds` or to the end of the scene, and goes. */
function goesOn(
  r: PictureReader,
  seconds: number,
  shown: { shot: FilmShot; at: number },
): Pick<SoundCue, 'length' | 'loop' | 'fade_in' | 'fade_out'> {
  const from = shown.shot.start + shown.at;
  const run = r.runs.find((x) => x.shots.includes(shown.shot));
  const length = Math.max(r.fps, Math.min(seconds * r.fps, (run?.to ?? r.film.length) - from));
  return {
    length: Math.round(length),
    loop: true,
    fade_in: Math.round(Math.min(0.4 * r.fps, length / 4)),
    fade_out: Math.round(Math.min(2 * r.fps, length / 2)),
  };
}

/** The sounds the action of some scenes names. */
export function scriptCues(r: PictureReader, scenes: ReadonlySet<string>): SoundCue[] {
  const out: SoundCue[] = [];
  const film = r.doc.getFilm();
  for (const number of scenes) {
    const scene = r.scenes.get(number);
    const times = scene && sceneTimes(r.doc, scene, heardLines(r.doc, scene, r.film));
    if (!scene || !times) continue;
    const touched = new Set(
      (film.scenes[number]?.acting?.touches ?? [])
        .filter((t) => /^(?:tap|rattle)$/.test(t.what))
        .map((t) => t.text),
    );
    /** Ends a sound of the `from`th sentence at a frame of the scene. */
    const cutAt = (from: number, frame: number | undefined): Pick<SoundCue, 'length' | 'fade_out'> => {
      const begin = times.beats[from];
      const [a] = begin ? r.shownAt(begin.from, number) : [];
      const [z] = frame === undefined ? [] : r.shownAt(frame, number);
      if (!a || !z) return {};
      const length = z.shot.start + z.at - (a.shot.start + a.at);
      return length > 2 ? { length: Math.round(length), fade_out: 2 } : {};
    };
    /** … with the sentence after it that stops it. */
    const cutShort = (until: RegExp, from: number) => {
      const stop = times.beats[scene.beats.findIndex((x, n) => n > from && until.test(x.text))];
      return cutAt(from, stop && stop.from + (stop.to - stop.from) * 0.5);
    };
    /** … before the next line: nobody whistles and speaks at once. */
    const beforeWords = (from: number, seconds: number) => {
      const begin = times.beats[from]?.from ?? 0;
      const next = Math.min(...times.lines.flatMap((l) => (l && l.from > begin ? [l.from] : [])));
      return next < begin + (seconds + 0.3) * r.fps ? cutAt(from, next - 0.3 * r.fps) : {};
    };
    scene.beats.forEach((b, i) => {
      const time = times.beats[i];
      if (!time || touched.has(b.text)) return;
      const [shown] = r.shownAt(time.from, number);
      if (!shown) return;
      const thing = b.subject || b.object;
      const id = thing ? thingNamed(r.doc, thing, film.scenes[number]?.set ?? null, number) : null;
      const at: Vec3 | null = id ? r.desk.origin(id, time.from) : null;
      const said: SaidSound[] = saidSounds(b.text);
      const outside = r.place(number).inside && OUTSIDE.test(b.text);
      // what is written in capitals is meant to be heard: the library knows more words than the list here
      if (!said.length)
        for (const name of b.sounds.slice(0, 2)) {
          const [m] = filmLibrary({ search: name, kind: 'sound', limit: 1 }).matches;
          const { generator, params } = (m?.use.params ?? {}) as Partial<SoundSource>;
          if (generator && !/^(?:ambience|music|voice)\.|slide_whistle/.test(generator))
            said.push({
              what: name.toLowerCase(),
              source: { generator, params: params ?? {} },
              gain: 0,
              far: FAR.test(b.text),
            });
        }
      said.forEach((x) => {
        const heard =
          at && !x.far && !outside ? r.heardAt(shown.shot, time.from, [{ frame: time.from, at }]) : undefined;
        out.push({
          part: 'SCRIPT',
          key: `script:${number}:${i}:${x.what}`,
          name: x.far ? `${x.what}, far away` : outside ? `${x.what} outside` : x.what,
          scene: number,
          source: { ...x.source, seed: seedOf(`${number} ${b.text} ${x.what}`) },
          shot: shown.shot.shot.id,
          // a breath after the picture is there
          at: shown.at + Math.min(6, (time.to - time.from) * 0.12) / shown.shot.speed,
          bus: 'EFFECTS',
          gain: x.gain - (x.far ? 10 : outside ? 4 : 0),
          ...(x.far
            ? { lowpass: 1600, room: { type: 'OUTDOORS' as const, amount: 0.7 } }
            : outside
              ? // through the window
                { lowpass: 4500 }
              : {}),
          ...(x.lasts ? goesOn(r, x.lasts, shown) : {}),
          ...(x.until ? cutShort(x.until, i) : {}),
          ...(x.source.generator === 'sfx.whistle' ? beforeWords(i, secondsOf(x.source)) : {}),
          // what the script names is meant to be heard, however far the camera is
          ...(heard
            ? {
                heard: {
                  ...heard,
                  envelope: heard.envelope.map(([f, db]): [number, number] => [f, Math.max(-7, db)]),
                },
              }
            : {}),
        });
      });
    });
  }
  return out;
}
