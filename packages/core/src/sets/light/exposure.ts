import type { ShotData } from '../../doc/types';
import type { ExportRenderDocument } from '../../export/document';
import { sampleShot } from '../../look/match';
import { finalLook } from '../../look/picture';

/*
 * How a scene is exposed. A set in bright sun, a bright look and the lamps of a scene add up to pale colours: a
 * scene that is brighter than a picture should be is taken down to it, all its shots alike, before anybody in it
 * is lit. Dark scenes stay dark: what they lack is light, not exposure.
 */

/** Mean brightness a scene may have, how far its exposure may go down for it, and how many of its shots tell. */
const BRIGHT = 0.58;
const MOST_STOPS = 1;
const STEP = 0.1;
const MEASURED_SHOTS = 4;

export interface SceneExposure {
  /** Stops taken off the film's exposure, below 0. */
  stops: number;
  /** Mean brightness before and after (0 … 1). */
  before: number;
  after: number;
}

/**
 * Sets the exposure of a scene that is too bright; null: it is well as it is, or somebody has set it himself. What
 * was set here before goes first.
 */
export function settleExposure(
  entry: ExportRenderDocument,
  scene: string,
  shots: readonly ShotData[],
): SceneExposure | null {
  const { doc } = entry;
  const info = doc.getFilm().scenes[scene];
  if (!info) return null;
  const { lit_exposure: mine, ...rest } = info;
  const own = info.look?.exposure;
  if (own !== undefined && own !== mine) return null;
  const { exposure: _was, ...look } = info.look ?? {};
  const put = (exposure?: number): void => {
    const { scenes } = doc.getFilm();
    const next = exposure === undefined ? look : { ...look, exposure };
    doc.updateFilm({
      scenes: {
        ...scenes,
        [scene]: {
          ...rest,
          look: Object.keys(next).length ? next : null,
          ...(exposure === undefined ? {} : { lit_exposure: exposure }),
        },
      },
    });
  };
  if (mine !== undefined) put();
  // shots with an exposure of their own do not follow the scene's
  const follow = shots.filter((s) => doc.getShotFilm(s.id).look?.exposure === undefined);
  if (!follow.length) return null;
  const step = Math.max(1, follow.length / MEASURED_SHOTS);
  const samples = Array.from({ length: Math.min(MEASURED_SHOTS, follow.length) }, (_, i) => {
    const shot = follow[Math.floor((i + 0.5) * step)];
    return {
      sample: sampleShot(entry, shot, Math.round((shot.frame_start + shot.frame_end) / 2)),
      look: finalLook(doc, shot.id),
    };
  });
  const mean = (stops: number): number =>
    samples.reduce(
      (n, { sample, look: l }) => n + sample.stats({ ...l, exposure: l.exposure + stops }).mean,
      0,
    ) / samples.length;
  const before = mean(0);
  let [stops, after] = [0, before];
  for (let k = 1; after > BRIGHT && k * STEP <= MOST_STOPS + 1e-9; k++) {
    stops = -k * STEP;
    after = mean(stops);
  }
  if (!stops) return null;
  put(Math.round((doc.getFilm().look.exposure + stops) * 100) / 100);
  return { stops: Math.round(stops * 10) / 10, before, after };
}
