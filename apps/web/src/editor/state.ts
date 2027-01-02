import { signal, type Signal } from '@preact/signals';
import type { SnapTarget } from '../viewport/surfaces';
import {
  emptySelection,
  type EditorMode,
  type EditorState,
  type FilmPicture,
  type MeshSelection,
  type PivotPoint,
  type SelectMode,
  type TransformOrientation,
  type Vec3,
} from '@3d-editor/core';

/** EditorState backed by Preact signals so the UI re-renders on change. */
export class EditorStateSignals implements EditorState {
  readonly $mode = signal<EditorMode>('OBJECT');
  readonly $selectedIds = signal<string[]>([]);
  readonly $activeId = signal<string | null>(null);
  readonly $frame = signal(1);
  readonly $cursorLocation = signal<Vec3>([0, 0, 0]);
  readonly $cursorRotation = signal<Vec3>([0, 0, 0]);
  readonly $selectMode = signal<SelectMode>('VERT');
  readonly $meshSelection = signal<MeshSelection>(emptySelection());
  readonly $pivotPoint = signal<PivotPoint>('MEDIAN_POINT');
  readonly $transformOrientation = signal<TransformOrientation>('GLOBAL');
  readonly $proportionalEditing = signal(false);
  readonly $proportionalSize = signal(1);
  readonly $proportionalFalloff = signal<EditorState['proportionalFalloff']>('SMOOTH');
  readonly $autoKeying = signal(false);

  get mode() {
    return this.$mode.value;
  }
  set mode(v) {
    this.$mode.value = v;
  }
  get selectedIds() {
    return this.$selectedIds.value;
  }
  set selectedIds(v) {
    this.$selectedIds.value = v;
  }
  get activeId() {
    return this.$activeId.value;
  }
  set activeId(v) {
    this.$activeId.value = v;
  }
  get frame() {
    return this.$frame.value;
  }
  set frame(v) {
    this.$frame.value = v;
  }
  get cursorLocation() {
    return this.$cursorLocation.value;
  }
  set cursorLocation(v) {
    this.$cursorLocation.value = v;
  }
  get cursorRotation() {
    return this.$cursorRotation.value;
  }
  set cursorRotation(v) {
    this.$cursorRotation.value = v;
  }
  get selectMode() {
    return this.$selectMode.value;
  }
  set selectMode(v) {
    this.$selectMode.value = v;
  }
  get meshSelection() {
    return this.$meshSelection.value;
  }
  set meshSelection(v) {
    this.$meshSelection.value = v;
  }
  get pivotPoint() {
    return this.$pivotPoint.value;
  }
  set pivotPoint(v) {
    this.$pivotPoint.value = v;
  }
  get transformOrientation() {
    return this.$transformOrientation.value;
  }
  set transformOrientation(v) {
    this.$transformOrientation.value = v;
  }
  get proportionalEditing() {
    return this.$proportionalEditing.value;
  }
  set proportionalEditing(v) {
    this.$proportionalEditing.value = v;
  }
  get proportionalSize() {
    return this.$proportionalSize.value;
  }
  set proportionalSize(v) {
    this.$proportionalSize.value = v;
  }
  get proportionalFalloff() {
    return this.$proportionalFalloff.value;
  }
  set proportionalFalloff(v) {
    this.$proportionalFalloff.value = v;
  }
  get autoKeying() {
    return this.$autoKeying.value;
  }
  set autoKeying(v) {
    this.$autoKeying.value = v;
  }
}

export type ShadingMode = 'WIREFRAME' | 'SOLID' | 'MATERIAL' | 'RENDERED';
export type ToolId =
  | 'select'
  | 'cursor'
  | 'move'
  | 'rotate'
  | 'scale'
  | 'sculpt_draw'
  | 'sculpt_smooth'
  | 'sculpt_grab'
  | 'sculpt_inflate'
  | 'sculpt_flatten'
  | 'paint';

/** The film's picture at a film frame. */
export interface ShownPicture extends FilmPicture {
  frame: number;
  /** The edge of a shot being trimmed: without titles and fades, which belong to `frame`. */
  edge?: boolean;
}

/** Per-session viewport/UI state (local only). */
export class ViewState {
  readonly shading = signal<ShadingMode>('SOLID');
  readonly xray = signal(false);
  readonly overlays = signal(true);
  readonly showGrid = signal(true);
  readonly showWireframe = signal(false);
  readonly showStats = signal(true);
  readonly tool = signal<ToolId>('select');
  readonly sidebar = signal(false);
  readonly toolbar = signal(true);
  readonly playing = signal(false);
  /** Whether a motion is being recorded: the film plays, and the recorder moves the frame. */
  readonly recording = signal(false);
  readonly snapping = signal(false);
  readonly snapIncrement = signal(1);
  /** What the magnet holds a move to: steps, or the surfaces, corners and edges of other things. */
  readonly snapTo = signal<SnapTarget>('INCREMENT');
  /** On a surface: what moves is turned to stand upright on it, and hangs from what it is put down on. */
  readonly snapAlign = signal(false);
  readonly snapParent = signal(false);
  /** The brush that strews things over a set is in the hand (stage/sets/strew-tools.tsx). */
  readonly strewing = signal(false);
  /** Viewing through the scene camera (Numpad 0). */
  readonly cameraView = signal(false);
  readonly ortho = signal(false);
  /** Id of the awareness client whose view we follow, or null. */
  readonly following = signal<number | null>(null);
  readonly brush = signal({
    radius: 50,
    strength: 0.5,
    color: [1, 0.2, 0.2, 1] as [number, number, number, number],
    symmetryX: false,
  });
  /** Status text shown in the viewport header during modal operations. */
  readonly hud = signal<string | null>(null);
  readonly viewLabel = signal('User Perspective');
  /** Director desk: the viewport looks through the camera of the shot at the current frame. */
  readonly followShots = signal(false);
  /** Director desk: thirds and action-safe guides over the camera view. */
  readonly cameraGuides = signal(false);
  /**
   * The viewport shows the film: each shot with its own sets, world and lights through its camera, with
   * what lies over it (playback/transport.ts keeps `filmPicture`). Never on in the embedded desk.
   */
  readonly filmView = signal(false);
  /**
   * One looks round from the film's picture for another one: the view has left it where it stood, with the frame of
   * the film over it (film/Viewfinder.tsx). Never on in the embedded desk.
   */
  readonly finder = signal(false);
  /** Dragging turns the view where it stands then, instead of round whom it shows. */
  readonly finderTurns = signal(false);
  /**
   * Rendered shading shows the scene as the film will: the shot at the frame with its own sets, world and
   * lights, finished with its look (viewport/film-hook.ts). Never on in the embedded desk.
   */
  readonly filmLook = signal(false);
  /** Something else stands in the viewport's place: it draws nothing (App.tsx MainArea). */
  readonly behind = signal(false);
  /** The scene is shown with the places of all shots, not only of the one at the frame (viewport/stage-shot.ts). */
  readonly everySet = signal(false);
  /** What the film shows now; null while the film view is off or the film has no shots. */
  readonly filmPicture = signal<ShownPicture | null>(null);
  /** How the film is drawn there; the scene keeps its own shading. */
  readonly filmShading = signal<ShadingMode>('RENDERED');
  /** A picture of the scene is taken at another frame: the film keeps its own meanwhile. */
  filmHeld = false;
  /** Whether the film plays (the timeline: `playing`). */
  readonly filmPlaying = signal(false);
  /** The clock the timeline plays by while its sound is heard (ms), the page's without one. */
  playClock: ((now: number) => number) | null = null;
}

export function sig<T>(s: Signal<T>): T {
  return s.value;
}
