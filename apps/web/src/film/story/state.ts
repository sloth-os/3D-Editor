import { computed, signal, type ReadonlySignal, type Signal } from '@preact/signals';
import { parseFountain, scriptBreakdown, type FountainScript, type ScriptBreakdown } from '@3d-editor/core';
import { filmBreakdown, filmTimeline, type FilmTimeline } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import { filmRevisionOf } from '../../project/revisions';
import { workspace } from '../../app/store';
import { showMain } from '../../ui/panels';

/* Where a person is in the story of an open project: the scene they work on, and the script as it reads. */

export interface StoryState {
  /** The number of the scene the caret is in or that was chosen; null: none. */
  scene: Signal<string | null>;
  /** A place of the script the page is to show; `serial` makes the same place count again. */
  goal: Signal<{ at: number; serial: number } | null>;
  /** The script, its scenes and its cast as the film has them: lines last as long as they are heard. */
  told: ReadonlySignal<{ text: string; breakdown: ScriptBreakdown; film: FilmTimeline }>;
}

const states = new WeakMap<object, StoryState>();

export function storyOf(s: ProjectSession): StoryState {
  let t = states.get(s.view);
  if (!t) {
    const revision = filmRevisionOf(s);
    t = {
      scene: signal(null),
      goal: signal(null),
      told: computed(() => {
        void revision.value;
        return { text: s.doc.getScript(), breakdown: filmBreakdown(s.doc), film: filmTimeline(s.doc) };
      }),
    };
    states.set(s.view, t);
  }
  return t;
}

/** Opens the script at a scene. */
export function openScene(s: ProjectSession, number: string): void {
  const scene = storyOf(s)
    .told.peek()
    .breakdown.scenes.find((x) => x.number === number);
  if (scene) openPlace(s, number, scene.from);
}

/** Opens the script at a place of a scene. */
export function openPlace(s: ProjectSession, scene: string, at: number): void {
  const story = storyOf(s);
  workspace.value = 'Story';
  showMain('Story', 'script');
  story.scene.value = scene;
  story.goal.value = { at, serial: (story.goal.peek()?.serial ?? 0) + 1 };
}

/** A script that is being typed: read at once, its lines timed by their words alone. */
export function readTyped(text: string): { script: FountainScript; breakdown: ScriptBreakdown } {
  const script = parseFountain(text);
  return { script, breakdown: scriptBreakdown(script) };
}
