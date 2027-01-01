import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { filmSteps, type FilmCall, type FilmStep, type FilmStepId } from '@3d-editor/core';
import { session } from '../../app/store';
import { backgroundRun, runInBackground } from '../../editor/background/run';
import { run } from '../../editor/editor';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Icon } from '../../ui/icons';
import { openOperator } from '../../ui/operators/state';
import { showBottom, showMain, showSide, type PanelProps } from '../../ui/panels';
import type { Workspace } from '../../ui/workspaces';
import './story.css';

/*
 * How far the film is and what comes next (docs/film-interface.md, "Steps"): the steps the core knows
 * (film/steps.ts), each with the place where it is done by hand and a button that lets the editor do it.
 */

/** Where a step is done by hand: the workspace, and the panel in place of the viewport, beside it or under it. */
const PLACES: Record<FilmStepId, { in: Workspace; main?: string; side?: string; under?: string }> = {
  settings: { in: 'Edit', side: 'clip' },
  script: { in: 'Story', main: 'script' },
  breakdown: { in: 'Story', main: 'script', side: 'scenes' },
  cast: { in: 'Character', side: 'creator' },
  sets: { in: 'Layout', side: 'sets' },
  things: { in: 'Layout', side: 'tools' },
  shots: { in: 'Director', side: 'director' },
  voices: { in: 'Story', main: 'voices' },
  acting: { in: 'Story', side: 'scenes' },
  effects: { in: 'FX', side: 'effects' },
  surfaces: { in: 'Shading', side: 'surfaces' },
  light: { in: 'Lighting', side: 'light' },
  look: { in: 'Lighting', side: 'look' },
  titles: { in: 'Edit', side: 'clip', under: 'edit' },
  music: { in: 'Edit', under: 'mixer' },
  ambience: { in: 'Edit', under: 'mixer' },
  sounds: { in: 'Edit', under: 'mixer' },
  subtitles: { in: 'Edit', side: 'clip', under: 'edit' },
  check: { in: 'Edit', side: 'review' },
};

/** The steps are counted this long after the last change (ms): over a whole film that takes a while. */
const REST_MS = 500;

/** Whether a call has to be told something first (film/steps.ts puts it in angle brackets). */
const asks = (c: FilmCall): boolean => /"<[^"]*>"/.test(JSON.stringify(c.params));

/** What a step says, without the hints that are for programs. */
export const plainWords = (about: string): string =>
  about.replace(/\s*\([^()]*\{[^()]*\)/g, '').replace(/\.? The calls .*$/, '');

/** The first step something is missing of, before all one that the editor can go on with. */
export function nextStep(steps: readonly FilmStep[]): FilmStep | undefined {
  const missing = steps.filter((x) => x.state === 'open' || x.state === 'partly');
  return missing.find((x) => x.calls.length > 0) ?? missing[0];
}

function goTo(id: FilmStepId): void {
  const at = PLACES[id];
  if (at.main) showMain(at.in, at.main);
  if (at.side) showSide(at.in, at.side);
  run('screen.workspace_set', { name: at.in }, 'ui');
  // on a phone what stands beside the viewport is a tab under it
  const phone = window.matchMedia?.('(max-width: 760px)').matches;
  const beside = at.side === 'director' ? 'shots' : at.side;
  const under = at.under ?? (phone && !at.main ? beside : undefined);
  if (under) showBottom(under);
}

/** Does a step for the whole film: its calls in their order, until one does not work. */
async function make(s: ProjectSession, step: FilmStep): Promise<void> {
  const unknown = step.calls.find(asks);
  if (unknown) {
    const known = Object.entries(unknown.params).filter(([, v]) => !/"<[^"]*>"/.test(JSON.stringify(v)));
    openOperator(unknown.operator, Object.fromEntries(known));
    return;
  }
  for (const c of step.calls) {
    const res = await runInBackground(s, c.operator, c.params);
    if (!res?.ok || session.peek() !== s) return;
  }
}

/** The steps as the film stands, counted again when it has rested for a moment after a change. */
function useSteps(s: ProjectSession): readonly FilmStep[] | null {
  const scene = sceneRevisionOf(s).value;
  const film = filmRevisionOf(s).value;
  const [steps, setSteps] = useState<readonly FilmStep[] | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setSteps(filmSteps(s.doc)), steps ? REST_MS : 0);
    return () => clearTimeout(t);
  }, [s, scene, film]);
  return steps;
}

export function StepsPanel({ s }: PanelProps) {
  const steps = useSteps(s);
  const list = useRef<HTMLOListElement>(null);
  // what comes next is in sight when the panel opens, whatever is done above it
  useEffect(() => {
    list.current?.querySelector('.next')?.scrollIntoView?.({ block: 'center' });
  }, [!steps]);
  const busy = backgroundRun.value !== null;
  if (!steps) return <p class="steps-wait">Looking through the film …</p>;
  const next = nextStep(steps);
  const ready = steps.some((x) => x.id === 'shots' && x.state === 'done') && !next;
  const row = (id: string, state: string, isNext: boolean, text: ComponentChildren) => (
    <li key={id} class={`${state} ${isNext ? 'next' : ''}`} data-testid={`step-${id}`} data-state={state}>
      <span role="img" aria-label={{ done: 'Done', partly: 'Begun', open: 'To do' }[state] ?? 'If you like'}>
        {state === 'done' && <Icon name="check" />}
      </span>
      {text}
    </li>
  );
  return (
    <ol class="film-steps" ref={list} data-testid="film-steps">
      {steps
        .filter((x) => x.state !== 'none')
        .map((x) =>
          row(
            x.id,
            x.state,
            x === next,
            <>
              <div>
                <button type="button" class="step-name" onClick={() => goTo(x.id)}>
                  {x.label}
                  {x === next && <b>Next</b>}
                </button>
                <p>{plainWords(x.about)}</p>
              </div>
              {x.state !== 'done' && x.id !== 'check' && x.calls.length > 0 && (
                <button
                  type="button"
                  class={`btn ${x === next ? 'primary' : ''}`}
                  disabled={busy}
                  data-testid={`step-make-${x.id}`}
                  title={
                    x.calls.some(asks) ? 'Opens the form' : 'The editor does this step for the whole film'
                  }
                  onClick={() => void make(s, x)}
                >
                  {x.calls.some(asks) ? 'Set…' : 'Make it'}
                </button>
              )}
            </>,
          ),
        )}
      {row(
        'file',
        'open',
        ready,
        <div>
          <button
            type="button"
            class="step-name"
            onClick={() => run('screen.workspace_set', { name: 'Deliver' }, 'ui')}
          >
            The finished file
            {ready && <b>Next</b>}
          </button>
          <p>MP4 with sound, or frames for other programs</p>
        </div>,
      )}
    </ol>
  );
}
