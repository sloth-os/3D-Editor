import type { ViewportEngine } from '../viewport/engine';
import type { ModalKind, ModalTool } from '../viewport/modal-transform';
import type { ProjectSession } from '../project/session';
import type { MenuItem } from '../editor/menus';

/*
 * Where the animation tools of the viewport join it (docs/film-interface.md, "Pose Mode"): the viewport and
 * its pointer handling know only this interface. The editor's entry names the module that fills it
 * (ui/film-panels.ts), loaded when a viewport opens; the embedded desk names none and never loads it.
 */

export interface ScreenPoint {
  x: number;
  y: number;
}

/** What the pointer handling and the keymap ask the animation tools while Pose Mode is on. */
export interface StageTools {
  /** Where the gizmo sits and which way it is turned; null without chosen bones. */
  gizmo(
    kind: ModalKind,
  ): { position: [number, number, number]; quaternion: [number, number, number, number] } | null;
  /** A transform of the chosen bones; null without any. */
  transform(kind: ModalKind, mouse: ScreenPoint): ModalTool | null;
  /** A press on a bone: whether a drag from here poses it (a finger only drags what is chosen already). */
  grabs(p: ScreenPoint, touch: boolean): boolean;
  click(p: ScreenPoint, extend: boolean, touch: boolean): void;
  box(r: { x0: number; y0: number; x1: number; y1: number }, extend: boolean, subtract: boolean): void;
  hover(p: ScreenPoint | null): void;
  /** The Pose menu, also the context menu of the viewport. */
  menu(): MenuItem[];
  /** What Frame Selected shows: the chosen bones, or the whole rig. */
  sphere(): { center: [number, number, number]; radius: number } | null;
  /** A shortcut over the viewport in Pose Mode, as the keymap names it; true when it was one of these. */
  key(combo: string): boolean;
  dispose(): void;
}

export type StageLoader = () => Promise<{
  createStage(engine: ViewportEngine, session: ProjectSession, host: HTMLElement): StageTools;
}>;

/**
 * The module with the animation tools, and what takes a tile dropped on the viewport; none in the embedded
 * desk.
 */
export const stageModule: { load: StageLoader | null; drop: ((e: DragEvent) => boolean) | null } = {
  load: null,
  drop: null,
};
