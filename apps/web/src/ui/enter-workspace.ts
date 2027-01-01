import { batch, type Signal } from '@preact/signals';
import type { SceneDoc } from '@3d-editor/core';
import type { ViewState } from '../editor/state';
import { shotsOf } from '../viewport/follow-shots';
import { directorTab } from './director/state';
import { activePropertiesTab } from './properties/active-tab';
import { WORKSPACES, type Workspace } from './workspaces';

/*
 * Entering a workspace: what the table (workspaces.ts) says it sets, for this person's view of the open
 * project. Leaving puts back what entering changed, except what the person changed meanwhile, so that a
 * look at the light or at the cut leaves the viewport as it was found.
 */

/** A project's document and this person's view of it (a ProjectSession). */
interface Entered {
  doc: SceneDoc;
  view: ViewState;
}

/** A value entering a workspace changed: put back unless someone changed it again. */
interface Held {
  signal: Signal<unknown>;
  before: unknown;
  set: unknown;
}

const entered = new WeakMap<ViewState, { workspace: Workspace; held: Held[] }>();

/** Whether the camera view would show something: the scene's camera, or a shot's. */
const hasCamera = (doc: SceneDoc): boolean =>
  !!doc.getScene().camera || shotsOf(doc).some((s) => s.enabled && s.camera);

/** Leaves the workspace the view is in and enters `workspace` (the same one again: sets its values anew). */
export function enterWorkspace(s: Entered, workspace: Workspace): void {
  const v = s.view;
  batch(() => {
    for (const h of entered.get(v)?.held ?? []) if (h.signal.peek() === h.set) h.signal.value = h.before;
    v.finder.value = false;
    const { enter } = WORKSPACES[workspace];
    const held: Held[] = [];
    const set = <T>(signal: Signal<T>, value: T | undefined) => {
      if (value === undefined || signal.peek() === value) return;
      if (!enter?.stays) held.push({ signal: signal as Signal<unknown>, before: signal.peek(), set: value });
      signal.value = value;
    };
    const camera = (enter?.cameraView || enter?.followShots) && hasCamera(s.doc);
    set(v.shading, enter?.shading);
    set(v.followShots, camera ? enter?.followShots : undefined);
    set(v.cameraView, camera ? enter?.cameraView : undefined);
    // (the transport shows it once the film has shots)
    set(v.filmView, camera ? enter?.filmView : undefined);
    set(v.filmLook, enter?.filmLook);
    set(activePropertiesTab, enter?.propertiesTab);
    set(directorTab, enter?.directorTab);
    entered.set(v, { workspace, held });
  });
}

/** Enters `workspace` for a view that is not in it yet: a project opened while it is chosen. */
export function settleWorkspace(s: Entered, workspace: Workspace): void {
  if (entered.get(s.view)?.workspace !== workspace) enterWorkspace(s, workspace);
}
