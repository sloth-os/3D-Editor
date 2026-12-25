import { effectOptions } from '../../fx/effects';
import { seedOf, type SoundCue, type SoundSource } from './cue';
import type { PictureReader, SceneRun } from './reader';

/*
 * What the effects in the picture sound like: a fire crackles where it burns, a splash is heard when it
 * happens. Weather is part of the place's own bed (beds.ts).
 */

interface EffectSound {
  source: (o: { seconds: number; intensity: number }) => SoundSource;
  gain: number;
  /** It goes on as long as the effect does; else it is heard once, when the effect begins. */
  on?: boolean;
}

const once = (generator: string, params: Record<string, unknown>, gain = 0): EffectSound => ({
  source: () => ({ generator, params }),
  gain,
});
const on = (generator: string, params: Record<string, unknown>, gain = 0): EffectSound => ({
  source: () => ({ generator, params }),
  gain,
  on: true,
});

const SOUNDS: Readonly<Record<string, EffectSound>> = {
  campfire: on('sfx.fire', { kind: 'CAMPFIRE' }, 2),
  fire: on('sfx.fire', { kind: 'BLAZE' }, 1),
  torch: on('sfx.fire', { kind: 'TORCH' }),
  candle: on('sfx.fire', { kind: 'CANDLE' }, -4),
  embers: on('sfx.fire', { kind: 'FIREPLACE', crackle: 0.25 }, -6),
  thruster: on('sfx.rocket', { action: 'BURN', size: 0.4 }, -8),
  sparks: once('sfx.laser', { kind: 'ZAP', seconds: 0.5 }, -6),
  explosion: once('sfx.explosion', { kind: 'BLAST' }, -3),
  fireworks: on('sfx.firework', { count: 5, seconds: 14 }, -4),
  steam: on('sfx.kitchen', { kind: 'SIZZLE', seconds: 10, energy: 0.3 }, -8),
  exhaust: on('sfx.engine', { vehicle: 'CAR', action: 'IDLE', seconds: 8 }, -6),
  poof: once('sfx.magic', { kind: 'POOF', seconds: 0.9 }),
  impact_dust: once('sfx.impact', { material: 'STONE', size: 0.8, force: 0.7 }),
  splash: once('sfx.splash', { size: 0.6, spray: 0.7 }),
  fountain: on('ambience.stream', { kind: 'FOUNTAIN' }, 2),
  waterfall_mist: on('ambience.stream', { kind: 'WATERFALL' }, 2),
  bubbles: on('sfx.bubbles', { kind: 'RISING', seconds: 14 }, -3),
  fireflies: on('sfx.magic', { kind: 'CHARM', seconds: 6, pitch: 0.7 }, -14),
  magic_sparkles: once('sfx.magic', { kind: 'SPARKLE', seconds: 2.4 }, -3),
  magic_swirl: once('sfx.magic', { kind: 'SPELL', seconds: 2.4 }, -3),
  portal: on('sfx.magic', { kind: 'PORTAL', seconds: 12 }, -4),
  confetti: once('sfx.pop', { kind: 'BALLOON', size: 0.5 }, -4),
};

/** Effects that are in the picture as a mood, not as a thing one hears, once their script has said so. */
const QUIET_FAR_DB = -18;

/** The sounds of the effects in some stretches of the film. */
export function effectCues(r: PictureReader, runs: readonly SceneRun[]): SoundCue[] {
  const out: SoundCue[] = [];
  for (const run of runs)
    for (const o of r.objects.values()) {
      const e = o.effect;
      const sound = e && SOUNDS[e.preset];
      if (!sound || !r.inScene(o, run)) continue;
      const opts = effectOptions(e);
      const first = opts.frame ?? -Infinity;
      const shots = run.shots.filter((s) => s.shot.frame_end >= first);
      const last = opts.length === null ? Infinity : first + opts.length;
      const seen = shots.filter((s) => s.shot.frame_start < last);
      if (!seen.length) continue;
      const at = r.desk.origin(o.id, Math.max(first, seen[0].shot.frame_start));
      const label = `${o.name.replace(/[_.\d]+$/, '')}`;
      const base = {
        part: 'EFFECTS' as const,
        scene: run.scene,
        name: label,
        bus: 'EFFECTS' as const,
        gain: sound.gain + 6 * Math.log2(Math.max(0.3, Math.min(2.5, opts.intensity))) * 0.6,
      };
      if (!sound.on) {
        const [shown] = Number.isFinite(first) ? r.shownAt(first, run.scene) : [];
        if (!shown) continue;
        out.push({
          ...base,
          key: `effect:${run.scene}:${o.id}`,
          source: { ...sound.source({ seconds: 1, intensity: opts.intensity }), seed: seedOf(o.id) },
          shot: shown.shot.shot.id,
          at: shown.at,
          accent: true,
          heard: r.heardAt(shown.shot, first, [{ frame: first, at }]),
        });
        continue;
      }
      // one strip through all shots of the scene: its level follows the camera from shot to shot
      const start = seen[0];
      const from = start.start + Math.max(0, (first - start.shot.frame_start) / start.speed);
      const end = seen[seen.length - 1];
      const to = Math.min(
        end.start + end.length,
        end.start + Math.max(0, (last - end.shot.frame_start) / end.speed),
      );
      if (to - from < 2) continue;
      const envelope: [number, number][] = [];
      const pans: [number, number][] = [];
      for (const s of seen) {
        const a = Math.max(from, s.start);
        const h = r.heardAt(s, s.shot.frame_start, [{ frame: s.shot.frame_start, at }]);
        const db = Math.max(QUIET_FAR_DB, h.envelope[0]?.[1] ?? -6);
        // the level changes over the cut, not at it
        envelope.push(
          [a - from + (s === start ? 0 : 3), db],
          [Math.min(to, s.start + s.length) - from - 3, db],
        );
        pans.push(
          [a - from + (s === start ? 0 : 3), h.pan],
          [Math.min(to, s.start + s.length) - from - 3, h.pan],
        );
      }
      const moves = pans.some((p) => Math.abs(p[1] - pans[0][1]) > 0.08);
      out.push({
        ...base,
        key: `effect:${run.scene}:${run.part}:${o.id}`,
        source: {
          ...sound.source({ seconds: (to - from) / r.fps, intensity: opts.intensity }),
          seed: seedOf(o.id),
        },
        shot: start.shot.id,
        at: from - start.start,
        length: to - from,
        loop: true,
        fade_in: opts.frame === null ? Math.round(r.fps / 3) : 3,
        fade_out: Math.round(r.fps / 2),
        heard: {
          envelope: ordered(envelope),
          pan: moves ? 0 : (pans[0]?.[1] ?? 0),
          ...(moves ? { pan_curve: ordered(pans) } : {}),
        },
      });
    }
  return out;
}

const ordered = (points: readonly [number, number][]): [number, number][] => {
  const out: [number, number][] = [];
  for (const [t, v] of points) {
    const last = out[out.length - 1];
    if (last && t <= last[0]) continue;
    out.push([Math.round(t * 100) / 100, v]);
  }
  return out;
};
