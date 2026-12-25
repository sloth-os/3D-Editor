import { heardLines } from '../../film/script-lines';
import { sceneTimes } from '../../film/scene-times';
import { filmStrips } from '../../film/timeline';
import { Rng } from '../../generate/random';
import { bedOf, type Bed } from './beds';
import { seedOf, type SoundCue } from './cue';
import type { PictureReader, SceneRun } from './reader';

/*
 * The beds of the places laid under the film: each scene's layers from its first shot to its last, over its
 * ends into its neighbours, and single sounds where nobody speaks.
 */

export interface PlaceOptions {
  /** Seconds the sound of a scene begins before its picture, and goes on after it. */
  lead: number;
  lag: number;
  /** dB added to all of it. */
  level: number;
  /** Whether single sounds come now and then. */
  spots: boolean;
  /** Beds given by the caller, by scene. */
  beds?: ReadonlyMap<string, Bed>;
}

export function placeCues(r: PictureReader, runs: readonly SceneRun[], o: PlaceOptions): SoundCue[] {
  const out: SoundCue[] = [];
  const { fps, film } = r;
  const spoken = filmStrips(r.doc, film)
    .filter((s) => s.strip.type === 'SOUND' && s.strip.bus === 'DIALOGUE')
    .map((s) => [s.start, s.start + s.length] as const);
  for (const run of runs) {
    const bed = o.beds?.get(run.scene) ?? bedOf(r.place(run.scene));
    const anchor = run.shots[0];
    const at = r.runs.indexOf(run);
    // a title card before a scene, or a picture that dissolves into it, takes its sound earlier
    const gap = anchor.gap || 0;
    const mixes = anchor.transition ? anchor.transition.length / 2 : 0;
    const next = r.runs[at + 1]?.shots[0];
    const leaves = next?.transition ? next.transition.length / 2 : 0;
    const before = at > 0 ? Math.max(o.lead * fps, mixes) : 0;
    const after = next ? Math.max(o.lag * fps, leaves) : film.length - run.to;
    const from = Math.max(0, run.from - Math.max(before, gap / 2));
    const to = Math.min(film.length, run.to + after);
    const rise =
      at > 0
        ? Math.max(2, Math.round(run.from - from + (o.lead + o.lag) * fps * 0.5))
        : Math.round(fps * 0.6);
    const fall = next
      ? Math.max(2, Math.round(to - run.to + (o.lead + o.lag) * fps * 0.5))
      : Math.round(Math.max(fps, Math.min(3 * fps, after)));
    const long = to - from;
    if (long < 1) continue;
    const half = Math.floor(long / 2);
    bed.layers.forEach((l, i) => {
      const ends = l.ends ? endOf(r, run, l.ends) : null;
      const length = ends === null ? long : Math.max(4, ends - from);
      out.push({
        part: 'PLACES',
        key: `place:${run.scene}:${run.part}:${i}`,
        name: l.what,
        scene: run.scene,
        source: { ...l.source, seed: seedOf(`${l.source.generator} ${l.what}`) },
        shot: anchor.shot.id,
        at: from - anchor.start,
        length: Math.round(length * 100) / 100,
        loop: true,
        bus: 'AMBIENCE',
        gain: l.gain + o.level,
        ...(l.lowpass ? { lowpass: l.lowpass } : {}),
        fade_in: Math.min(half, rise),
        fade_out: ends === null ? Math.min(half, fall) : Math.min(half, Math.round(fps * 0.7)),
      });
    });
    if (!o.spots) continue;
    bed.spots.forEach((s, k) => {
      const rng = new Rng(seedOf(`${run.scene} ${s.what}`), 41 + k);
      const seconds = (run.to - run.from) / fps;
      // a short scene has them now and then only
      if (seconds < s.every && !rng.chance((1.5 * seconds) / s.every)) return;
      // the first may come soon, as long as the picture is not a blink
      let t = Math.min(s.every, seconds) * rng.range(0.18, 0.6);
      let last = -1;
      for (let n = 0; t < seconds - 0.8 && n < 60; n++, t += s.every * rng.range(0.6, 1.5)) {
        const frame = run.from + t * fps;
        const talk = spoken.some(([a, b]) => frame > a - 1.2 * fps && frame < b + 0.2 * fps);
        const pick =
          s.sources.length > 1 ? (last + 1 + rng.int(0, s.sources.length - 2)) % s.sources.length : 0;
        last = pick;
        const pan = Math.round(rng.range(-0.6, 0.6) * 100) / 100;
        const softer = Math.round(rng.range(-5, 0));
        if (talk) continue;
        const shot = run.shots.findLast((x) => x.start <= frame) ?? anchor;
        out.push({
          part: 'PLACES',
          key: `spot:${run.scene}:${run.part}:${s.what}:${n}`,
          name: s.what,
          scene: run.scene,
          source: { ...s.sources[pick], seed: seedOf(`${run.scene} ${s.what} ${n}`) },
          shot: shot.shot.id,
          at: Math.round(frame - shot.start),
          bus: 'AMBIENCE',
          gain: s.gain + softer + o.level,
          heard: { envelope: [], pan },
          ...(s.lowpass ? { lowpass: s.lowpass } : {}),
          ...(s.room ? { room: s.room } : {}),
        });
      }
    });
  }
  return out;
}

/** The film frame at which a sentence of the scene is over, null when none says so. */
function endOf(r: PictureReader, run: SceneRun, re: RegExp): number | null {
  const scene = r.scenes.get(run.scene);
  const times = scene && sceneTimes(r.doc, scene, heardLines(r.doc, scene, r.film));
  if (!scene || !times) return null;
  const i = scene.beats.findIndex((b) => re.test(b.text));
  const time = i < 0 ? undefined : times.beats[i];
  if (!time) return null;
  const [shown] = r.shownAt(time.from + (time.to - time.from) * 0.6, run.scene);
  return shown ? shown.shot.start + shown.at : null;
}
