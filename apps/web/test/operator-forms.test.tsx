// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { SceneDoc } from '@3d-editor/core';
import { registry } from '../src/editor/editor';
import { lastOperator, runOperator } from '../src/editor/runner';
import { FILM_TOOLS } from '../src/ui/operators/film-tools';
import { formErrors, OperatorForm } from '../src/ui/operators/OperatorForm';
import { OperatorPanel } from '../src/ui/operators/OperatorPanel';
import { OperatorWindow } from '../src/ui/operators/OperatorWindow';
import { ParamForm, readValue, shape } from '../src/ui/operators/param-form';
import { refChoices, refKind } from '../src/ui/operators/param-refs';
import { presetPreview, registerPresetPreview } from '../src/ui/operators/preset-preview';
import { namesOf, objectsIn, resultWords } from '../src/ui/operators/result-words';
import { paramSchema, recordSchema } from '../src/ui/operators/schemas';
import { searchOperators } from '../src/ui/operators/search';
import { closeOperator, needsParams, openOperator, operatorWindow } from '../src/ui/operators/state';
import { filmSession } from './film-session';

/* Every operator by hand: forms from schemas, the window, panels made of tables. */

afterEach(() => {
  cleanup();
  closeOperator();
});

/** Types into a Blender-style number field (click, type, Enter). */
function type(el: HTMLElement, value: string): void {
  fireEvent.pointerDown(el, { button: 0, clientX: 5, pointerId: 1 });
  fireEvent.pointerUp(el, { button: 0, clientX: 5, pointerId: 1 });
  const input = el.querySelector('input')!;
  fireEvent.input(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

const run = (s: ReturnType<typeof filmSession>, id: string, params: unknown = {}) => {
  const r = runOperator(s, registry, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.result as Record<string, unknown>;
};

describe('the form of an operator', () => {
  it('has a field for every parameter of every operator', () => {
    const s = filmSession();
    const bare: string[] = [];
    for (const def of registry.list()) {
      const schema = paramSchema(def.id)!;
      const { container, unmount } = render(
        <ParamForm s={s} op={def.id} schema={schema} values={{}} onChange={() => undefined} />,
      );
      const rows = [...container.querySelectorAll<HTMLElement>('[data-param]')];
      expect(rows.length, def.id).toBeGreaterThanOrEqual(Object.keys(schema.properties ?? {}).length);
      for (const r of rows)
        if (!r.querySelector('input, select, textarea, button, .numfield, .checkbox, .segmented'))
          bare.push(`${def.id}.${r.dataset.param}`);
      unmount();
    }
    expect(bare).toEqual([]);
  }, 60_000);

  it('draws vectors that belong together as one group: all of them, or none', () => {
    const s = filmSession();
    const sent: unknown[] = [];
    const form = (values: Record<string, unknown>) => (
      <ParamForm
        s={s}
        op="fx.trail"
        schema={paramSchema('fx.trail')!}
        values={values}
        testIdPrefix="t"
        onChange={(key, v) => sent.push([key, v])}
      />
    );
    const { rerender } = render(form({}));
    expect(screen.queryByTestId('t-blade-0')).toBeNull();
    fireEvent.click(screen.getByTestId('t-blade-add'));
    const both = [
      [0, 0, 0],
      [0, 0, 0],
    ];
    expect(sent.pop()).toEqual(['blade', both]);
    rerender(form({ blade: both }));
    type(screen.getByTestId('t-blade-1-2'), '0.9');
    expect(sent.pop()).toEqual([
      'blade',
      [
        [0, 0, 0],
        [0, 0, 0.9],
      ],
    ]);
    fireEvent.click(screen.getByLabelText(/leave it out/));
    expect(sent.pop()).toEqual(['blade', undefined]);
  });

  it('knows what a parameter names, and what there is to choose from', () => {
    const s = filmSession();
    run(s, 'desk.actor_add', { kind: 'woman', name: 'Mara' });
    run(s, 'desk.shot_add', { name: 'She waits', frame_start: 1, frame_end: 48 });
    const kind = (op: string, key: string, values = {}) =>
      refKind(op, key, paramSchema(op)!.properties![key], values);
    expect(kind('film.trim', 'shot')).toBe('shot');
    expect(kind('sound.place', 'sound')).toBe('sound');
    expect(kind('look.set', 'id', { target: 'shot' })).toBe('shot');
    expect(kind('look.set', 'id', { target: 'scene' })).toBe('scene');
    expect(kind('armature.bone_add', 'parent')).toBe('bone');
    // a flag or a number is no name, whatever it is called
    expect(kind('fx.add', 'surface')).toBeNull();
    expect(kind('film.camera_mark', 'mark')).toBeNull();
    // and the words of a line are none
    expect(kind('film.camera_mark', 'on')).toBeNull();
    expect(kind('film.shot_split', 'on')).toBeNull();
    const of = (op: string, key: string, values = {}) =>
      refChoices(kind(op, key, values)!, key, { doc: s.doc, op, values });
    expect(of('film.trim', 'shot').map((c) => c.label)).toEqual(['1 · She waits']);
    const actors = of('character.dress', 'actor');
    expect(actors.map((c) => c.label)).toEqual(['Mara']);
    expect(of('pose.bone_transform_set', 'bone', { object: 'Mara' }).map((c) => c.value)).toContain('hand.R');
    // the own lamp for the set's, not a piece of the set for itself
    const set = run(s, 'set.create', { kind: 'INTERIOR', variant: 'LIVING_ROOM' }) as { collection: string };
    run(s, 'mesh.primitive_cube_add', { name: 'Our Lamp' });
    expect(of('set.swap', 'by').map((c) => c.label)).toContain('Our Lamp');
    expect(of('set.swap', 'by').every((c) => c.group !== 'Parts of sets')).toBe(true);
    const places = of('set.swap', 'what', { set: set.collection });
    expect(places.some((c) => c.value === 'lamp')).toBe(true);
    expect(places.some((c) => c.group === 'This one piece')).toBe(true);
    // characters stand before their parts and the rest
    const groups = of('action.create_from', 'object').map((c) => c.group);
    expect(groups[0]).toBe('Characters');
  });

  it('shows the parameters of the kind that is chosen', () => {
    expect(recordSchema('set.create', 'params', { kind: 'FOREST' })?.properties).toHaveProperty(
      'undergrowth',
    );
    expect(
      recordSchema('sound.generate', 'params', { generator: 'sfx.footsteps' })?.properties,
    ).toHaveProperty('surface');
    expect(recordSchema('set.create', 'params', {})).toBeNull();
    // every record of parameters that follows a type finds its schema
    expect(recordSchema('object.modifier_add', 'params', { type: 'BEVEL' })?.properties).toHaveProperty(
      'width',
    );
  });

  it('reads words as the values they mean', () => {
    expect(readValue('3.5')).toBe(3.5);
    expect(readValue('true')).toBe(true);
    expect(readValue('[1, 2]')).toEqual([1, 2]);
    expect(readValue('oak')).toBe('oak');
    expect(readValue('3 oaks')).toBe('3 oaks');
    expect(shape({ type: 'array', items: { type: 'object', properties: { at: { type: 'number' } } } })).toBe(
      '[{"at": 0}, …]',
    );
  });

  it('gives pictures to presets somebody can draw', () => {
    const off = registerPresetPreview((op, param, v) =>
      op === 'fx.add' && param === 'preset' ? `<${v}>` : null,
    );
    expect(presetPreview('fx.add', 'preset', 'fire')).toBe('<fire>');
    const s = filmSession();
    render(<OperatorForm s={s} id="fx.add" testId="t" />);
    expect(screen.getByTestId('t-preset').querySelector('[data-value="campfire"]')?.textContent).toContain(
      '<campfire>',
    );
    off();
    expect(presetPreview('fx.add', 'preset', 'fire')).toBeNull();
  });
});

describe('running from a form', () => {
  it('says what is missing, runs, and changes the run in place as one undo step', async () => {
    const s = filmSession();
    const steps = s.undo.undoStack.length;
    render(<OperatorForm s={s} id="fx.add" testId="t" />);
    fireEvent.click(screen.getByTestId('t-run'));
    await waitFor(() => expect(document.querySelector('.param.wrong')).not.toBeNull());
    expect(s.undo.undoStack.length).toBe(steps);

    const pick = screen.getByTestId('t-preset') as HTMLSelectElement;
    fireEvent.change(pick, { target: { value: 'torch' } });
    fireEvent.click(screen.getByTestId('t-run'));
    await waitFor(() => screen.getByTestId('t-answer'));
    expect(s.undo.undoStack.length).toBe(steps + 1);
    // not one the Adjust Last Operation panel offers, or it is: the form changes it either way
    const before = s.doc.listObjects().length;

    fireEvent.change(pick, { target: { value: 'campfire' } });
    if (!lastOperator.peek() || screen.queryByTestId('t-change'))
      fireEvent.click(screen.getByTestId('t-change'));
    await waitFor(() => expect(s.doc.listObjects().some((o) => /campfire/i.test(o.name))).toBe(true));
    expect(s.doc.listObjects().some((o) => /torch/i.test(o.name))).toBe(false);
    expect(s.undo.undoStack.length).toBe(steps + 1);
    expect(s.doc.listObjects().length).toBeGreaterThanOrEqual(before - 3);
    s.undo.undo();
    expect(s.doc.listObjects().some((o) => /campfire/i.test(o.name))).toBe(false);
  });

  it('has a switch that can also say how much', async () => {
    const s = filmSession();
    render(<OperatorForm s={s} id="character.look_at" testId="t" />);
    const head = screen.getByTestId('t-head') as HTMLInputElement;
    expect(head.checked).toBe(true);
    expect(screen.getByTestId('t-head-amount')).toBeTruthy();
    fireEvent.click(head);
    await waitFor(() => expect(screen.queryByTestId('t-head-amount')).toBeNull());
    expect((screen.getByTestId('t-head') as HTMLInputElement).checked).toBe(false);
  });

  it('shows why an operator cannot run, and what one that failed said', async () => {
    const s = filmSession();
    render(<OperatorForm s={s} id="film.trim" testId="t" />);
    expect(formErrors('film.trim', {})).toHaveProperty('shot');
    cleanup();
    render(<OperatorForm s={s} id="film.trim" start={{ shot: 'Nobody', end_by: 3 }} testId="t" />);
    fireEvent.click(screen.getByTestId('t-run'));
    await waitFor(() => expect(screen.getByTestId('t-answer').className).toContain('failed'));
    expect(screen.getByTestId('t-answer').textContent).toMatch(/shot/i);
  });

  it('keeps what was filled in while the project is open', () => {
    const s = filmSession();
    const { unmount } = render(<OperatorForm s={s} id="film.settings" testId="t" />);
    const title = screen.getByTestId('t-title') as HTMLInputElement;
    fireEvent.input(title, { target: { value: 'The Kite' } });
    fireEvent.change(title);
    unmount();
    render(<OperatorForm s={s} id="film.settings" testId="t" />);
    expect((screen.getByTestId('t-title') as HTMLInputElement).value).toBe('The Kite');
  });
});

describe('the operator window', () => {
  it('opens any operator, and Escape closes it', () => {
    const s = filmSession();
    openOperator('film.strip_add');
    render(<OperatorWindow s={s} />);
    const box = screen.getByRole('dialog', { name: 'Add Strip' });
    expect(box.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(operatorWindow.value).toBeNull();
    openOperator('no.such');
    expect(operatorWindow.value).toBeNull();
    expect(needsParams('film.trim')).toBe(true);
    expect(needsParams('film.check')).toBe(false);
  });
});

describe('panels made of tables', () => {
  it('name operators and parameters that exist', () => {
    const wrong: string[] = [];
    for (const groups of Object.values(FILM_TOOLS))
      for (const g of groups)
        for (const r of g.rows) {
          const known = paramSchema(r.id)?.properties;
          if (!known) {
            // (those the light department brings)
            if (!/^light_rig\.|^set\.time_of_day$/.test(r.id)) wrong.push(r.id);
            continue;
          }
          for (const k of [...(r.only ?? []), ...Object.keys(r.preset ?? {})])
            if (!(k in known)) wrong.push(`${r.id}.${k}`);
          for (const k of paramSchema(r.id)?.required ?? [])
            if (r.only && !r.only.includes(k)) wrong.push(`${r.id} hides ${k}`);
        }
    expect(wrong).toEqual([]);
  });

  it('open a row with its form, filled in from the selection', () => {
    const s = filmSession();
    run(s, 'desk.actor_add', { kind: 'man', name: 'Theo' });
    const theo = s.doc.listObjects().find((o) => o.name === 'Theo')!;
    s.state.selectedIds = [theo.id];
    s.state.activeId = theo.id;
    render(<OperatorPanel s={s} id="tools" groups={FILM_TOOLS.Character} />);
    fireEvent.click(screen.getByTestId('tools-character.expression-open'));
    expect(screen.getByTestId('tools-character.expression-character').dataset.value).toBe(theo.id);
  });
});

describe('an answer in words', () => {
  it('names things, rounds numbers and sets warnings apart', () => {
    const doc = SceneDoc.create();
    const [id] = doc.objectIds();
    const name = doc.getObject(id)!.name;
    const w = resultWords(
      {
        object: id,
        name,
        at: [1.23456, 0, 2],
        shots: [{ name: 'A', x: 1 }, { name: 'B' }],
        none: [],
        warnings: ['Too dark'],
      },
      namesOf(doc),
    );
    expect(w.lines).toEqual([
      { label: 'Object', value: name },
      { label: 'At', value: '(1.23, 0, 2)' },
      { label: 'Shots', value: 'A; B' },
    ]);
    expect(w.warnings).toEqual(['Too dark']);
    expect(resultWords(undefined).text).toBe('Done');
    expect(objectsIn({ object: id }, doc)).toEqual([id]);
  });
});

describe('the operator search', () => {
  it('puts what is called so before what mentions it', () => {
    const list = registry.list();
    const first = (q: string) => searchOperators(list, q)[0]?.id;
    expect(first('subtitles')).toBe('film.subtitles');
    expect(first('add cube')).toBe('mesh.primitive_cube_add');
    expect(first('wind')).toBe('fx.wind');
    expect(first('apply look')).toBe('look.apply_preset');
    expect(first('fx.add')).toBe('fx.add');
    expect(searchOperators(list, '', ['film.check'])[0].id).toBe('film.check');
    expect(searchOperators(list, 'zzzz')).toEqual([]);
  });
});

it('keeps the keyboard in the window after a run, so that Escape closes it', async () => {
  const s = filmSession();
  openOperator('mesh.primitive_cube_add');
  render(<OperatorWindow s={s} />);
  const button = screen.getByTestId('op-run');
  button.focus();
  fireEvent.click(button);
  await screen.findByTestId('op-answer');
  await waitFor(() => expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(operatorWindow.value).toBeNull();
});
