import type { ViewportEngine } from '../viewport/engine';
import type { ModalKind, ModalTool } from '../viewport/modal-transform';
import type { ProjectSession } from '../project/session';
import type { MenuItem } from '../editor/menus';
import type { EditorMode } from '@3d-editor/core';
import type { ComponentType } from 'preact';

/*
 * Where the animation tools of the viewport join it (docs/film-interface.md, "Pose Mode"): the viewport and
 * its pointer handling know only this interface. The editor's entry names the module that fills it
 * (ui/film-panels.ts), loaded when a viewport opens; the embedded desk names none and never loads it.
 */

export interface ScreenPoint {
  x: number;
  y: number;
}

/** What is chosen by clicks and boxes, and moved with the gizmo and G, R, S: bones. */
export interface ChoiceTools {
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
}

/** A place of a pen, a mouse or a finger, with its pressure (0 … 1; 1 where nothing is pressed). */
export interface PenPoint extends ScreenPoint {
  pressure: number;
}

export interface PenKeys {
  shift: boolean;
  ctrl: boolean;
  /** The other end of the pen. */
  eraser: boolean;
}

/** What draws where the pointer goes: a brush. */
export interface PenTools {
  /** The pointer went down; false: there is nothing to draw on, the view is moved instead. */
  press(p: PenPoint, keys: PenKeys): boolean;
  move(points: readonly PenPoint[]): void;
  /** It went up, or (`cancel`) what was drawn since is taken back. */
  release(cancel: boolean): void;
  hover(p: ScreenPoint | null): void;
}

/** A place on the map of what is painted (u right, v up) with the brush's radius there, in parts of the map. */
export interface MapPoint {
  u: number;
  v: number;
  radius: number;
  pressure: number;
}

/** A brush on the map itself, in the UV Editor: the same one as on the surface. */
export interface MapPen {
  press(p: MapPoint, keys: PenKeys): boolean;
  move(points: readonly MapPoint[]): void;
  release(cancel: boolean): void;
}

interface SharedTools {
  /** The menu of the mode, also the context menu of the viewport. */
  menu(): MenuItem[];
  /** What Frame Selected shows: the chosen bones, or the whole rig. */
  sphere(): { center: [number, number, number]; radius: number } | null;
  /** A shortcut over the viewport in the mode, as the keymap names it; true when it was one of these. */
  key(combo: string): boolean;
  dispose(): void;
}

/** What the pointer handling and the keymap ask the animation tools while Pose Mode is on. */
export type StageTools = ChoiceTools & SharedTools;

/** The tools of a mode for work by hand: painting, weights, the bones of a skeleton. */
export interface ModeTools extends SharedTools {
  readonly choice?: ChoiceTools;
  readonly pen?: PenTools;
  readonly map?: MapPen;
  /** What lies over the viewport in this mode: tools and settings in reach of a thumb. */
  readonly Bar?: ComponentType;
  /** The tools for clicking, moving, turning and scaling are in its bar: the toolbar is not shown. */
  readonly ownTools?: boolean;
}

/** The UV Editor that edits; without it the tab only shows the map, as in the embedded desk. */
export const uvModule: {
  load: (() => Promise<{ UVEdit: ComponentType<{ session: ProjectSession }> }>) | null;
} = { load: null };

/** The modes that are loaded when they are first entered; none in the embedded desk. */
export const modeModules: Partial<
  Record<
    EditorMode,
    {
      /** As the list of modes names it. */
      label: string;
      /** Its menu in the header of the viewport. */
      menu: string;
      load: () => Promise<{
        createTools(engine: ViewportEngine, session: ProjectSession, host: HTMLElement): ModeTools;
      }>;
    }
  >
> = {};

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

/** Flying through the scene, loaded when it is first begun; none in the embedded desk. */
export const flyModule: {
  load: (() => Promise<{ startFlight(engine: ViewportEngine, session: ProjectSession): void }>) | null;
} = { load: null };
