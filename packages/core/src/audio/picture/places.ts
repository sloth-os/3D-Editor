import { heardLines } from '../../film/script-lines';
import { sceneTimes } from '../../film/scene-times';
import { filmStrips } from '../../film/timeline';
import { Rng } from '../../generate/random';
import { recipeInfo } from '../generators';
import { bedOf } from './beds';
import { seedOf, type SoundCue, type SoundSource } from './cue';
import type { PictureReader, SceneRun } from './reader';

/*
 * The beds of the places laid under the film: each scene's layers from its first shot to its last, over its
 * ends into its neighbours, and single sounds where nobody speaks.
 */

/** Seconds the sounds of two scenes overlap, on either side of the cut. */
export const PLACE_OVERLAP_S = 0.25;

export function placeCues(r: PictureReader, runs: readonly SceneRun[]): SoundCue[] {
  const out: SoundCue[] = [];
  const { fps, film } = r;
  const spoken = filmStrips(r.doc, film)
    .filter((s) => s.strip.type === 'SOUND' && s.strip.bus === 'DIALOGUE')
    .map((s) => [s.start, s.start + s.length] as const);
  for (const run of runs) {
    const bed = bedOf(r.place(run.scene));
    const chosen = r.choice(run.scene);
    const lead = chosen.lead ?? PLACE_OVERLAP_S;
    const lag = chosen.lag ?? PLACE_OVERLAP_S;
    const level = chosen.level ?? 0;
    const anchor = run.shots[0];
    const at = r.runs.indexOf(run);
    // a title card before a scene, or a picture that dissolves into it, takes its sound earlier
    const gap = anchor.gap || 0;
    const mixes = anchor.transition ? anchor.transition.length / 2 : 0;
    const next = r.runs[at + 1]?.shots[0];
    const leaves = next?.transition ? next.transition.length / 2 : 0;
    const before = at > 0 ? Math.max(lead * fps, mixes) : 0;
    const after = next ? Math.max(lag * fps, leaves) : film.length - run.to;
    const from = Math.max(0, run.from - Math.max(before, gap / 2));
    const to = Math.min(film.length, run.to + after);
    const rise =
      at > 0 ? Math.max(2, Math.round(run.from - from + (lead + lag) * fps * 0.5)) : Math.round(fps * 0.6);
    const fall = next
      ? Math.max(2, Math.round(to - run.to + (lead + lag) * fps * 0.5))
      : Math.round(Math.max(fps, Math.min(3 * fps, after)));
    const long = to - from;
    if (long < 1) continue;
    bed.layers.forEach((l, i) => {
      const said = l.starts ? momentOf(r, run, l.starts, 0) : null;
      const begins = said === null ? from : Math.max(from, said);
      const over = l.ends ? momentOf(r, run, l.ends, 0.6) : null;
      // what stops before it begins ("the rain stops, then it starts again") goes on to the end
      const ends = over !== null && over > begins ? over : null;
      const length = ends === null ? to - begins : Math.max(4, ends - begins);
      const most = Math.floor(length / 2);
      out.push({
        part: 'PLACES',
        key: `place:${run.scene}:${run.part}:${i}`,
        name: l.what,
        scene: run.scene,
        source: { ...l.source, seed: seedOf(`${l.source.generator} ${l.what}`) },
        shot: anchor.shot.id,
        at: Math.round((begins - anchor.start) * 100) / 100,
        length: Math.round(length * 100) / 100,
        loop: true,
        bus: 'AMBIENCE',
        gain: l.gain + level,
        ...(l.lowpass ? { lowpass: l.lowpass } : {}),
        fade_in: Math.min(most, said === null ? rise : Math.round(fps * 2)),
        // a lamp goes out at once, a rain takes its time
        fade_out: Math.min(most, ends === null ? fall : Math.round(fps * (l.starts ? 2.5 : 0.7))),
      });
    });
    if (chosen.spots === false) continue;
    bed.spots.forEach((s, k) => {
      const rng = new Rng(seedOf(`${run.scene} ${s.what}`), 41 + k);
      const seconds = (run.to - run.from) / fps;
      // a short scene has them now and then only
      if (seconds < s.every && !rng.chance((1.5 * seconds) / s.every)) return;
      // the first may come soon, as long as the picture is not a blink
      let t = Math.min(s.every, seconds) * rng.range(0.18, 0.6);
      let last = -1;
      const begins = (s.starts && momentOf(r, run, s.starts, 1)) ?? -Infinity;
      const ends = (s.ends && momentOf(r, run, s.ends, 0)) ?? Infinity;
      for (let n = 0; t < seconds - 0.8 && n < 60; n++, t += s.every * rng.range(0.6, 1.5)) {
        const frame = run.from + t * fps;
        const pick =
          s.sources.length > 1 ? (last + 1 + rng.int(0, s.sources.length - 2)) % s.sources.length : 0;
        last = pick;
        // the loud half of it lies clear of what is said
        const loud = Math.max(1.2, Math.min(3.5, secondsOf(s.sources[pick]) * 0.5));
        const talk = spoken.some(([a, b]) => frame > a - loud * fps && frame < b + 0.2 * fps);
        const pan = Math.round(rng.range(-0.6, 0.6) * 100) / 100;
        const softer = Math.round(rng.range(-5, 0));
        if (talk || frame < begins || frame > ends) continue;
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
          gain: s.gain + softer + level,
          heard: { envelope: [], pan },
          ...(s.lowpass ? { lowpass: s.lowpass } : {}),
          ...(s.room ? { room: s.room } : {}),
        });
      }
    });
  }
  return out;
}

/** Seconds a sound lasts. */
export function secondsOf(s: SoundSource): number {
  return recipeInfo({ generator: s.generator, params: s.params })?.seconds ?? 0;
}

/** The film frame `share` into the picture of the first sentence of a scene that says something, or null. */
function momentOf(r: PictureReader, run: SceneRun, re: RegExp, share: number): number | null {
  const scene = r.scenes.get(run.scene);
  const times = scene && sceneTimes(r.doc, scene, heardLines(r.doc, scene, r.film));
  if (!scene || !times) return null;
  const i = scene.beats.findIndex((b) => re.test(b.text));
  const time = i < 0 ? undefined : times.beats[i];
  if (!time) return null;
  const [shown] = r.shownAt(time.from + (time.to - time.from) * share, run.scene);
  return shown ? shown.shot.start + shown.at : null;
}
