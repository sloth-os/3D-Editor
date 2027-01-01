import type { ObjectData, PoseBone } from '../../doc/types';
import type { SceneDoc } from '../../doc/scene-doc';
import { habitOf } from '../../desk/characters/habit';
import { poseBones } from '../../desk/characters/poses';
import type { ActorMeta } from '../../desk/characters/rig';
import {
  betweenMixes,
  cleanMix,
  joinMixes,
  postureNumbers,
  type StyleMix,
} from '../../desk/characters/gait-styles';
import { smooth, type ActBody } from './body';
import { Performance } from './perform';
import type { HumanClip } from './types';

/*
 * How somebody carries themself: the numbers of the walks without the steps. A figure has a habit (its spec) and, from
 * a frame on, moods that somebody gave it (character.stance, film.perform); they are kept on its armature, and every
 * clip that poses it reads them: gestures, looks and breathing go over them.
 */

/** Custom property of an armature: how it carries itself from which frame on. */
export const FILM_STANCE_PROP = 'film_stance';
/** Most changes one figure keeps. */
export const STANCE_LIMIT = 400;

export interface StanceEvent {
  frame: number;
  /** Styles over the habit. */
  mix: StyleMix;
  /** Frames it takes to come in. */
  blend: number;
  /** Nothing of the habit either. */
  plain?: boolean;
  /** It is over at this frame, as if it had not been: the end of the script scene whose acting gave it. */
  until?: number;
  /** The script scene whose acting gave it (film.perform). */
  scene?: string;
}

/** The changes of somebody's stance, in order of time. */
export function stanceEvents(o: Pick<ObjectData, 'custom_props'> | null | undefined): StanceEvent[] {
  const text = o?.custom_props?.[FILM_STANCE_PROP];
  if (typeof text !== 'string') return [];
  try {
    const list = JSON.parse(text) as unknown;
    if (!Array.isArray(list)) return [];
    return (list as Partial<StanceEvent>[])
      .filter((e) => !!e && Number.isFinite(e.frame))
      .map((e) => ({
        frame: e.frame!,
        mix: cleanMix(e.mix),
        blend: Number.isFinite(e.blend) ? Math.max(0, e.blend!) : 0,
        ...(e.plain ? { plain: true } : {}),
        ...(Number.isFinite(e.until) ? { until: e.until } : {}),
        ...(typeof e.scene === 'string' ? { scene: e.scene } : {}),
      }))
      .sort((a, b) => a.frame - b.frame);
  } catch {
    return [];
  }
}

export function setStanceEvents(doc: SceneDoc, id: string, events: readonly StanceEvent[]): void {
  const o = doc.getObject(id)!;
  const { [FILM_STANCE_PROP]: old, ...props } = o.custom_props ?? {};
  const text = JSON.stringify([...events].sort((a, b) => a.frame - b.frame));
  if (events.length ? old === text : old === undefined) return;
  doc.updateObject(id, { custom_props: events.length ? { ...props, [FILM_STANCE_PROP]: text } : props });
}

/** The styles somebody stands in at a frame, by their habit and the changes of it. */
export function stanceAt(habit: StyleMix, events: readonly StanceEvent[], frame: number): StyleMix {
  let now = habit;
  for (const e of events) {
    if (e.frame > frame) break;
    if (e.until !== undefined && frame >= e.until) continue;
    const then = e.plain ? e.mix : joinMixes(habit, e.mix);
    now =
      e.blend > 0 && frame < e.frame + e.blend
        ? betweenMixes(now, then, smooth((frame - e.frame) / e.blend))
        : then;
  }
  return now;
}

/** The styles of a figure by frame, null when it never carries itself in a way of its own. */
export function stancesOf(
  doc: SceneDoc,
  meta: Pick<ActorMeta, 'id' | 'film'>,
): ((frame: number) => StyleMix) | null {
  const habit = habitOf(meta).stance;
  const events = stanceEvents(doc.getObject(meta.id));
  if (!events.length && !Object.keys(habit).length) return null;
  return (frame) => stanceAt(habit, events, frame);
}

const STAND: HumanClip = {
  id: 'stand',
  family: 'humanoid',
  about: 'Stands.',
  group: 'idle',
  verbs: [],
  tags: [],
  seconds: 1,
  loop: true,
  life: 0,
  hips: [{ t: 0, z: 1 }],
  chest: [{ t: 0, lean: 0 }],
  head: [{ t: 0, nod: 0 }],
  armL: [{ t: 0, to: 'hang' }],
  armR: [{ t: 0, to: 'hang' }],
  footL: [{ t: 0, x: 0, y: 0 }],
  footR: [{ t: 0, x: 0, y: 0 }],
};

/** The bones of somebody who stands in a manner, null for one without any. */
export function standingBones(body: ActBody, mix: StyleMix): Record<string, PoseBone> | null {
  if (!postureNumbers(mix)) return null;
  const pose = new Performance(body, STAND, { posture: () => mix }).at(0);
  return poseBones(body.arm, pose.rot, pose.hips);
}
