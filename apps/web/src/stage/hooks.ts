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
export type StageTools = ChoiceTools &
  SharedTools & {
    /** A brush that is on in place of the bones. */
    readonly pen?: PenTools | null;
  };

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

/** The brush that strews things over a set, a tool of Object Mode (stage/sets/strew-tools.tsx); none in the embedded desk. */
export const strewModule: {
  load:
    | (() => Promise<{
        createTools(engine: ViewportEngine, session: ProjectSession, host: HTMLElement): ModeTools;
      }>)
    | null;
} = { load: null };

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

/** What is held while a guided tool is used. */
export interface GuideKeys {
  shift: boolean;
  ctrl: boolean;
  /** A finger: no place to hover over, a wider reach. */
  touch: boolean;
}

/**
 * A tool of Edit Mode that is guided by hand until it is finished: the knife, a slide (stage/model/). It
 * shows what it would make; nothing is stored before it is confirmed.
 */
export interface GuidedTool {
  /** The pointer went down; false: not for the tool. A finger then turns the view, or taps. */
  press(p: ScreenPoint, keys: GuideKeys): boolean;
  /** Moved while it is down. */
  move(p: ScreenPoint, keys: GuideKeys): void;
  release(cancel: boolean): void;
  /** A short touch the tool did not take as a press. */
  tap(p: ScreenPoint, keys: GuideKeys): void;
  hover(p: ScreenPoint | null, keys: GuideKeys): void;
  /** The mouse wheel; false: it zooms. */
  wheel(up: boolean): boolean;
  key(e: KeyboardEvent): boolean;
  /** Ends the tool and changes nothing. */
  cancel(): void;
  /** Lies over the viewport instead of the toolbar. */
  readonly Bar: ComponentType;
}

/** The guided tools by name (stage/model/tools.ts says what each does). */
export const GUIDED_TOOLS = [
  'KNIFE',
  'BISECT',
  'LOOP_CUT',
  'EDGE_SLIDE',
  'VERT_SLIDE',
  'OFFSET_LOOPS',
  'EXTRUDE',
  'INSET',
  'BEVEL',
  'RIP',
  'SHRINK_FATTEN',
  'PUSH_PULL',
  'TO_SPHERE',
  'CREASE',
] as const;
export type GuidedToolId = (typeof GUIDED_TOOLS)[number];

/** What a guided tool works with. */
export interface GuideHost {
  engine: ViewportEngine;
  session: ProjectSession;
  /** Where it may draw over the picture. */
  layer: HTMLElement;
  /** Takes the tool off the viewport. */
  done(): void;
}

/** The guided tools of Edit Mode, loaded with the first one; none in the embedded desk. */
export const modelModule: {
  load:
    | (() => Promise<{
        createGuided(host: GuideHost, tool: GuidedToolId, params: Record<string, unknown>): GuidedTool | null;
      }>)
    | null;
} = { load: null };

/** Flying through the scene, loaded when it is first begun; none in the embedded desk. */
export const flyModule: {
  load: (() => Promise<{ startFlight(engine: ViewportEngine, session: ProjectSession): void }>) | null;
} = { load: null };
