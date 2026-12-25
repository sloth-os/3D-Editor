import type { ShadingMode } from '../editor/state';
import type { DirectorTab } from './director/state';
import type { PropertiesTabId } from './properties/active-tab';

/*
 * The workspaces as data (docs/film-interface.md, "Workspaces"): what each step of making a film shows
 * and what entering it sets. The tabs at the top, the phone's list, the operator screen.workspace_set
 * and the shell (App.tsx) read this table; the panels of a film step join it through registerPanel
 * (panels.tsx). Only data here: the store and the operators import it.
 */

/** In the order a film is made: the order of the tabs. */
export const WORKSPACE_IDS = [
  'Story',
  'Director',
  'Layout',
  'Modeling',
  'Shading',
  'Character',
  'Animation',
  'FX',
  'Lighting',
  'Edit',
  'Deliver',
  'Scripting',
] as const;
export type Workspace = (typeof WORKSPACE_IDS)[number];

/** The tabs of the area under the viewport that every page has (App.tsx BOTTOM_TABS), in order. */
export const BOTTOM_EDITORS = [
  'timeline',
  'sequence',
  'shots',
  'assets',
  'dopesheet',
  'uv',
  'info',
  'console',
  'diagnostics',
] as const;
export type BottomEditor = (typeof BOTTOM_EDITORS)[number];

/** The panels of the right column, under the Outliner. */
export const SIDE_PANELS = ['properties', 'director'] as const;
export type SidePanel = (typeof SIDE_PANELS)[number];

/** What entering a workspace sets for this person (never in the document). */
export interface WorkspaceEntry {
  shading?: ShadingMode;
  /** Looks through the camera, when the scene or a shot has one. */
  cameraView?: true;
  /** Looks through the camera of the shot at the current frame. */
  followShots?: true;
  /** Shows the film, when it has shots. */
  filmView?: true;
  /** Shows the look of the film in Rendered shading. */
  filmLook?: true;
  propertiesTab?: PropertiesTabId;
  directorTab?: DirectorTab;
  /** What it set stays when the workspace is left (else it is put back, see enter-workspace.ts). */
  stays?: true;
}

export interface WorkspaceDef {
  /** What it is for: the tooltip of its tab. */
  hint: string;
  /** The tab the area under the viewport opens on. */
  bottom: BottomEditor;
  /** The tabs offered there (default: every one). */
  tabs?: readonly BottomEditor[];
  /** The least height of that area, in pixels. */
  minBottom?: number;
  /** The panels of the right column; more than one are tabs, the first opens. */
  side: readonly SidePanel[];
  /** Sizes in pixels of its own, kept apart from those the other workspaces share. */
  sizes?: { right?: number; bottom?: number };
  enter?: WorkspaceEntry;
}

export const WORKSPACES: Readonly<Record<Workspace, WorkspaceDef>> = {
  Story: {
    hint: 'The script and what it needs',
    bottom: 'sequence',
    tabs: ['timeline', 'sequence', 'assets', 'info'],
    side: ['director'],
    enter: { directorTab: 'shots' },
  },
  Director: {
    hint: 'Blocking: actors, cameras, shots',
    bottom: 'sequence',
    side: ['director'],
  },
  Layout: { hint: 'Building and placing', bottom: 'timeline', side: ['properties'] },
  Modeling: { hint: 'Shapes', bottom: 'timeline', side: ['properties'] },
  Shading: {
    hint: 'Materials',
    bottom: 'uv',
    side: ['properties'],
    enter: { shading: 'MATERIAL', stays: true },
  },
  Character: {
    hint: 'Bodies, faces, clothes, poses',
    bottom: 'dopesheet',
    tabs: ['timeline', 'assets', 'dopesheet', 'info'],
    minBottom: 240,
    side: ['properties', 'director'],
  },
  Animation: { hint: 'Keys and curves', bottom: 'dopesheet', minBottom: 260, side: ['properties'] },
  FX: {
    hint: 'Particles, weather, simulations',
    bottom: 'timeline',
    tabs: ['timeline', 'dopesheet', 'info'],
    side: ['properties'],
  },
  Lighting: {
    hint: 'Light and the look of the picture',
    bottom: 'timeline',
    tabs: ['timeline', 'dopesheet', 'info'],
    side: ['properties'],
    enter: { shading: 'RENDERED', cameraView: true, followShots: true, filmLook: true },
  },
  Edit: {
    hint: 'The cut, sound, titles',
    bottom: 'sequence',
    tabs: ['timeline', 'sequence', 'assets', 'dopesheet'],
    side: ['director'],
    enter: { filmView: true, cameraView: true, followShots: true, directorTab: 'shots' },
  },
  Deliver: {
    hint: 'Checks and the finished film',
    bottom: 'sequence',
    tabs: ['sequence', 'info', 'diagnostics'],
    side: ['properties'],
    enter: { filmView: true, cameraView: true, followShots: true, propertiesTab: 'render' },
  },
  Scripting: {
    hint: 'The console and the log of what the editor did',
    bottom: 'console',
    minBottom: 260,
    side: ['properties'],
  },
};
