import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { FILM_STEPS, filmSteps, SceneDoc } from '@3d-editor/core';
import { session as sessionSignal, workspace } from '../src/app/store';
import { backgroundRun } from '../src/editor/background/run';
import { registry, run } from '../src/editor/editor';
import { registerUiOperators } from '../src/editor/ui-operators';
import { plainWords, StepsPanel } from '../src/film/story/StepsPanel';
import type { ProjectSession } from '../src/project/session';
import { closeOperator, operatorWindow } from '../src/ui/operators/state';
import { askedBottom, chosenSide, mainShown } from '../src/ui/panels';
import '../src/ui/film-panels';
import { filmSession } from './film-session';

/* How far a film is, and what comes next (docs/film-interface.md, "Steps"). */

const SCRIPT = 'INT. HUT - NIGHT\n\nMARA (40) sits by the stove.\n\nMARA\nIt is late.\n';

let s: ProjectSession;
beforeEach(() => {
  if (!registry.has('screen.workspace_set')) registerUiOperators(registry);
  s = filmSession(SceneDoc.create({ empty: true }));
  sessionSignal.value = s;
});
afterEach(() => {
  cleanup();
  closeOperator();
  sessionSignal.value = null;
  workspace.value = 'Layout';
  askedBottom.value = null;
});
const step = (id: string) => screen.findByTestId(`step-${id}`);

describe('the steps of a film', () => {
  it('begin with what has to be said first, and leave out what the film has nothing for', async () => {
    render(<StepsPanel s={s} />);
    expect((await step('settings')).className).toContain('next');
    expect(screen.queryByTestId('step-voices')).toBeNull();
    fireEvent.click(screen.getByTestId('step-make-settings'));
    // nothing that stands for an answer gets into the form
    expect(operatorWindow.value).toMatchObject({ id: 'film.settings', params: {} });
    expect(s.doc.getFilm().title).toBe('');
  });

  it('make what the script lacks in the background, and go on to the next', { timeout: 60_000 }, async () => {
    run('film.settings', { title: 'Late' });
    run('film.script_set', { text: SCRIPT });
    render(<StepsPanel s={s} />);
    expect((await step('breakdown')).className).toContain('next');
    fireEvent.click(screen.getByTestId('step-make-breakdown'));
    await waitFor(() => expect(screen.getByTestId('step-breakdown').dataset.state).toBe('done'), {
      timeout: 20_000,
    });
    expect(screen.getByTestId('step-cast').className).toContain('next');
    // a click on a list that is a moment behind does nothing twice
    s.undo.undo();
    await waitFor(() => expect(screen.getByTestId('step-breakdown').className).toContain('next'));
    run('film.script_breakdown', { apply: true });
    fireEvent.click(screen.getByTestId('step-make-breakdown'));
    expect(backgroundRun.value).toBeNull();
    await waitFor(() => expect(screen.getByTestId('step-breakdown').dataset.state).toBe('done'));
    s.undo.undo();
    await waitFor(() => expect(screen.getByTestId('step-breakdown').className).toContain('next'), {
      timeout: 5_000,
    });
  });

  it('lead to the place where each is done by hand', async () => {
    run('film.script_set', { text: SCRIPT });
    render(<StepsPanel s={s} />);
    const go = async (id: string) =>
      fireEvent.click((await step(id)).querySelector<HTMLButtonElement>('.step-name')!);
    await go('voices');
    expect([workspace.value, mainShown('Story')]).toEqual(['Story', 'voices']);
    await go('sets');
    expect([workspace.value, chosenSide.value.Layout]).toEqual(['Layout', 'sets']);
    await go('music');
    expect([workspace.value, askedBottom.value]).toEqual(['Edit', 'mixer']);
    await go('file');
    expect(workspace.value).toBe('Deliver');
  });

  it('say it without the hints that are for programs', () => {
    expect(plainWords('None: as they are (look.describe {"presets": true} tells the ready ones)')).toBe(
      'None: as they are',
    );
    expect(plainWords('Not there yet: MARA (woman: 40). The calls read their looks')).toBe(
      'Not there yet: MARA (woman: 40)',
    );
    const steps = filmSteps(s.doc);
    expect(steps.map((x) => x.id)).toEqual(Object.keys(FILM_STEPS));
    expect(steps.map((x) => plainWords(x.about)).join()).not.toMatch(/[{}]/);
  });
});
