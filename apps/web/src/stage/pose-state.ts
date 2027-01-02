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

/** What a brush does to the surface of a figure: pushes it out, takes it along, evens it out. */
export type SurfaceTool = 'PUSH' | 'GRAB' | 'SMOOTH';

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
  /** The mesh of the figure whose surface is worked on; null: the garment worn over the others. */
  part: Signal<string | null>;
  /** The brush that is on; null: bones are posed. */
  brush: Signal<SurfaceTool | null>;
  /** Its radius in pixels of the page, and how much a stroke does (0 … 1). */
  brushSize: Signal<number>;
  brushStrength: Signal<number>;
  /** Clothes are laid over things beside the figure too. */
  overThings: Signal<boolean>;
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
        part: signal(null),
        brush: signal(null),
        brushSize: signal(40),
        brushStrength: signal(0.5),
        overThings: signal(false),
      }),
    );
  return state;
}

/** The pose copied last, for this page: it can be pasted into another project's character too. */
export const poseClipboard = signal<{ pose: PoseChannels; size: number | undefined; from: string } | null>(
  null,
);
