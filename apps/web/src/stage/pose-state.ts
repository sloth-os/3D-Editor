import { signal, type Signal } from '@preact/signals';
import type { PoseChannels, PoseFix } from '@3d-editor/core';
import type { ProjectSession } from '../project/session';

/** Neighbouring poses shown as ghosts. */
export interface GhostSettings {
  on: boolean;
  /** The keyed poses beside the current frame, or frames a step apart. */
  by: 'KEYS' | 'FRAMES';
  before: number;
  after: number;
  step: number;
}

/** Clips with this tag are poses of the pose library. */
export const POSE_TAG = 'pose';

/** What this person has chosen in Pose Mode and shows of motion, kept while the project is open. */
export interface PoseState {
  /** Chosen bones of the active armature, the active one last. */
  bones: Signal<readonly string[]>;
  /** The bone under the pointer. */
  hover: Signal<string | null>;
  /** Hands and feet that stay where they are when the body moves; null: the feet. */
  pins: Signal<ReadonlySet<string> | null>;
  /** Which bones the viewport draws. */
  show: Signal<'CONTROLS' | 'ALL' | 'NONE'>;
  ghosts: Signal<GhostSettings>;
  /** Draws the paths of the chosen bones or objects. */
  paths: Signal<boolean>;
  /** A pose being mixed in the panel: shown, not stored. */
  mixing: Signal<{ object: string; pose: PoseChannels } | null>;
  /** Whether changes lie on top of the motion of a figure; null: where clips move the chosen bones. */
  onTop: Signal<{ arm: string; on: boolean } | null>;
  /** A new correction holds for a moment only, not through the shot. */
  moment: Signal<boolean>;
  /** Corrections being tried in the panel: shown, not stored. */
  trying: Signal<{ object: string; fixes: readonly PoseFix[] } | null>;
}

const states = new WeakMap<object, PoseState>();

export function poseStateOf(s: Pick<ProjectSession, 'view'>): PoseState {
  let state = states.get(s.view);
  if (!state)
    states.set(
      s.view,
      (state = {
        bones: signal([]),
        hover: signal(null),
        pins: signal(null),
        show: signal('CONTROLS'),
        ghosts: signal({ on: false, by: 'KEYS', before: 1, after: 1, step: 4 }),
        paths: signal(false),
        mixing: signal(null),
        onTop: signal(null),
        moment: signal(false),
        trying: signal(null),
      }),
    );
  return state;
}

/** The pose copied last, for this page: it can be pasted into another project's character too. */
export const poseClipboard = signal<{ pose: PoseChannels; size: number | undefined; from: string } | null>(
  null,
);
