import { effectOptions } from '../../fx/effects';
import { seedOf, type SoundCue, type SoundSource } from './cue';
import { lasting } from './lasting';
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
      const last = opts.length === null ? Infinity : first + opts.length;
      const seen = run.shots.find((s) => s.shot.frame_end >= first && s.shot.frame_start < last);
      if (!seen) continue;
      const at = r.desk.origin(o.id, Math.max(first, seen.shot.frame_start));
      const base = {
        part: 'EFFECTS' as const,
        scene: run.scene,
        name: o.name.replace(/[_.\d]+$/, ''),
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
      const cue = lasting(r, run, first, last, () => at);
      if (!cue) continue;
      out.push({
        ...base,
        ...cue,
        key: `effect:${run.scene}:${run.part}:${o.id}`,
        source: {
          ...sound.source({ seconds: cue.length / r.fps, intensity: opts.intensity }),
          seed: seedOf(o.id),
        },
        fade_in: opts.frame === null ? Math.round(r.fps / 3) : 3,
        fade_out: Math.round(r.fps / 2),
      });
    }
  return out;
}
