import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { cleanup, fireEvent, render } from '@testing-library/preact';
import { SceneDoc, type ObjectData, type SelectMode } from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { hoveredArea, popupMenu, registry, runResult, viewport } from '../src/editor/editor';
import { installKeymap } from '../src/editor/keymap';
import { MESH_CONTEXT, MESH_MENU, SELECT_MENU_EDIT, availableItems, menuByName } from '../src/editor/menus';
import type { MenuItem } from '../src/editor/menus';
import { registerUiOperators } from '../src/editor/ui-operators';
import type { ProjectSession } from '../src/project/session';
import { GUIDED_TOOLS, modelModule } from '../src/stage/hooks';
import { VALUE_TOOLS, type ValueSpec, type ValueToolId } from '../src/stage/model/value-table';
import { ModifiersTab } from '../src/ui/properties/ModifiersTab';
import { filmSession } from './film-session';

/* Edit Mode in the browser (docs/modelling.md, "By hand"): menus, keys, the table of the guided tools. */

registerUiOperators(registry);

let s: ProjectSession;
const startGuided = vi.fn();
const loadTools = () => import('../src/stage/model/tools');

function ok(id: string, params: Record<string, unknown> = {}) {
  const r = runResult(id, params, 'test');
  if (!r?.ok) throw new Error(`${id}: ${r?.error}`);
  return r.result as Record<string, unknown>;
}
const cube = (): ObjectData => s.doc.findObjectByName('Cube')!;
const mesh = () => s.doc.getMesh(cube().data!)!;

beforeEach(() => {
  localStorage.clear();
  s = filmSession(SceneDoc.create({ empty: true }));
  sessionSignal.value = s;
  modelModule.load = loadTools;
  viewport.interaction = {
    startGuided,
    guided: signal(null),
    tools: null,
    stage: null,
  } as unknown as typeof viewport.interaction;
  startGuided.mockClear();
  ok('mesh.primitive_cube_add', { name: 'Cube', size: 2 });
  ok('object.mode_set', { mode: 'EDIT' });
  ok('mesh.subdivide', { number_cuts: 2 });
});
afterEach(() => {
  cleanup();
  modelModule.load = null;
  viewport.interaction = null;
  sessionSignal.value = null;
  popupMenu.value = null;
});

function entries(items: MenuItem[], path: string[] = []): { item: MenuItem; path: string }[] {
  return availableItems(items).flatMap((item) => {
    const here = item.label ? [...path, item.label] : path;
    const sub = typeof item.submenu === 'function' ? item.submenu() : (item.submenu ?? []);
    return [...(item.op ? [{ item, path: here.join(' > ') }] : []), ...entries(sub, here)];
  });
}
/** What the hand adds: a loop cut wants the edge it points at, others how far it went. */
const required = (spec: ValueSpec, params: unknown = {}) => ({
  ...(spec.operator === 'mesh.loopcut' ? { edge: [0, 1] } : {}),
  [spec.value.param]: spec.value.map === 'FREE' ? [0, 0, 1] : 0.1,
  ...(params as Record<string, unknown>),
});
const modes: SelectMode[] = ['VERT', 'EDGE', 'FACE'];

describe('the menus of Edit Mode', () => {
  const all = () => [
    ...entries(MESH_MENU(), ['Mesh']),
    ...entries(SELECT_MENU_EDIT(), ['Select']),
    ...entries(MESH_CONTEXT(), ['Context']),
    ...['extrude', 'vertex', 'edge', 'face', 'select_similar'].flatMap((n) => entries(menuByName(n), [n])),
  ];

  it.each(modes)('only name operators that exist, with values they take (%s)', (type) => {
    ok('mesh.select_mode', { type });
    const list = all();
    expect(list.length).toBeGreaterThan(120);
    for (const { item, path } of list) {
      expect(registry.has(item.op!), path).toBe(true);
      const p = registry.parseParams(item.op!, item.params ?? {}) as Record<string, unknown>;
      if (item.op !== 'view3d.edit_modal') continue;
      const spec = VALUE_TOOLS[p.tool as ValueToolId];
      if (spec)
        expect(() => registry.parseParams(spec.operator, required(spec, p.params)), path).not.toThrow();
    }
  });
  it.each(modes)('do something, or say why they cannot (%s)', (type) => {
    const shut: string[] = [];
    ok('mesh.select_mode', { type });
    for (const { item, path } of all()) {
      if (item.op!.startsWith('view3d.')) continue;
      ok('object.mode_set', { mode: 'OBJECT' });
      ok('object.select_all', { action: 'SELECT' });
      ok('object.delete');
      ok('mesh.primitive_cube_add', { name: 'Cube', size: 2 });
      ok('object.mode_set', { mode: 'EDIT' });
      ok('mesh.subdivide', { number_cuts: 2 });
      ok('mesh.select_mode', { type });
      // the faces on top, or one edge or vertex of them
      if (type === 'FACE') ok('mesh.select_by_normal', { direction: [0, 0, 1] });
      else ok('mesh.select_elements', { [type === 'VERT' ? 'verts' : 'edges']: pick(type) });
      const r = runResult(item.op!, item.params ?? {}, 'test');
      // (a refusal speaks to a person; what a program says when it breaks is none)
      if (!r?.ok) shut.push(`${path}: ${r?.error}`);
    }
    expect(shut.filter((m) => /undefined|null|is not a|cannot read|NaN|Invalid parameters/i.test(m))).toEqual(
      [],
    );
  });
  const pick = (type: SelectMode) => {
    const f = mesh().faces[0];
    return type === 'VERT' ? [f[0], f[2]] : [[f[0], f[1]]];
  };

  it('offer the knife only where hands can guide it', () => {
    const knife = () => entries(MESH_MENU()).filter((e) => e.path.startsWith('Knife'));
    expect(knife().length).toBeGreaterThan(0);
    modelModule.load = null;
    expect(knife()).toEqual([]);
    for (const { item, path } of all()) expect(item.op, path).not.toBe('view3d.edit_modal');
  });
});

describe('the keys of Edit Mode', () => {
  const press = (key: string, mods: KeyboardEventInit = {}) =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, cancelable: true, ...mods }),
    );

  it.each<[string, KeyboardEventInit, string, Record<string, unknown>]>([
    ['k', {}, 'KNIFE', {}],
    ['K', { shiftKey: true }, 'KNIFE', { only_selected: true }],
    ['r', { ctrlKey: true }, 'LOOP_CUT', {}],
    ['i', {}, 'INSET', {}],
    ['b', { ctrlKey: true }, 'BEVEL', {}],
    ['B', { ctrlKey: true, shiftKey: true }, 'BEVEL', { affect: 'VERTICES' }],
    ['v', {}, 'RIP', {}],
    ['V', { shiftKey: true }, 'VERT_SLIDE', {}],
    ['E', { shiftKey: true }, 'CREASE', {}],
    ['s', { altKey: true }, 'SHRINK_FATTEN', {}],
    ['S', { altKey: true, shiftKey: true }, 'TO_SPHERE', {}],
  ])('%s with %o begins %s', (key, mods, tool, params) => {
    const off = installKeymap();
    try {
      hoveredArea.value = 'viewport';
      press(key, mods);
      expect(startGuided).toHaveBeenCalledWith(tool, params);
    } finally {
      off();
    }
  });

  it('J joins the chosen vertices, and letters open the menus', () => {
    const off = installKeymap();
    try {
      hoveredArea.value = 'viewport';
      ok('mesh.select_mode', { type: 'VERT' });
      const f = mesh().faces[0];
      ok('mesh.select_elements', { verts: [f[0], f[2]] });
      const before = mesh().faces.length;
      press('j');
      expect(mesh().faces.length).toBe(before + 1);
      for (const [key, name] of [
        ['e', 'edge'],
        ['v', 'vertex'],
        ['f', 'face'],
      ]) {
        press(key, { ctrlKey: true });
        expect(popupMenu.value?.name).toBe(name);
        popupMenu.value = null;
      }
    } finally {
      off();
    }
  });
});

describe('the table of guided tools', () => {
  it('names parameters the operators have, with ranges they take', () => {
    expect(Object.keys(VALUE_TOOLS).sort()).toEqual(
      GUIDED_TOOLS.filter((t) => t !== 'KNIFE' && t !== 'BISECT').sort(),
    );
    for (const [tool, spec] of Object.entries(VALUE_TOOLS)) {
      const shape = (registry.get(spec.operator)!.schema as unknown as { shape: Record<string, unknown> })
        .shape;
      const names = [
        spec.value.param,
        spec.second?.param,
        spec.count?.param,
        ...(spec.switches ?? []).map((x) => x.param),
      ];
      for (const n of names) if (n) expect(Object.keys(shape), `${tool} ${n}`).toContain(n);
      const needs = spec.operator === 'mesh.loopcut' ? { edge: [0, 1] } : {};
      const takes = (param: string, value: unknown) =>
        expect(
          () => registry.parseParams(spec.operator, { ...needs, [param]: value }),
          `${tool} ${param}=${String(value)}`,
        ).not.toThrow();
      for (const v of [spec.value, spec.second])
        if (v && v.map !== 'FREE')
          for (const x of [v.min, v.max, v.from ?? 0]) if (x !== undefined) takes(v.param, x);
      for (const sw of spec.switches ?? []) for (const x of sw.values ?? [false, true]) takes(sw.param, x);
      if (spec.count) for (const x of [spec.count.min, spec.count.max]) takes(spec.count.param, x);
    }
  });

  it('switches that say nothing else begin with what the operator takes', () => {
    for (const spec of Object.values(VALUE_TOOLS)) {
      const plain = registry.parseParams(spec.operator, required(spec)) as Record<string, unknown>;
      for (const sw of spec.switches ?? [])
        if (sw.initial === undefined)
          expect(plain[sw.param], `${spec.name} ${sw.label}`).toEqual(sw.values ? sw.values[0] : false);
    }
  });
});

describe('the panels of the modifiers that shape bodies', () => {
  const tab = () => render(<ModifiersTab s={s} o={cube()} />);
  const params = () => cube().modifiers[0].params;

  it('a hook: groups to choose from, and a button that binds it', () => {
    ok('mesh.select_elements', { verts: [0, 1] });
    ok('object.hook_add', { name: 'Handle' });
    const { getByTestId } = tab();
    expect(
      [...(getByTestId('mod-hook-vertex_group') as HTMLSelectElement).options].map((o) => o.value),
    ).toEqual(['', 'Handle']);
    const before = params().matrix_inverse;
    ok('object.mode_set', { mode: 'OBJECT' });
    ok('object.transform_set', { objects: ['Handle'], location: [0, 0, 3] });
    fireEvent.click(getByTestId('mod-hook-bind'));
    expect(params().matrix_inverse).not.toEqual(before);
  });

  it('a skin: single vertices get a radius of their own, and lose it again', () => {
    ok('object.modifier_add', { type: 'SKIN' });
    ok('mesh.select_elements', { verts: [2] });
    const first = tab();
    fireEvent.click(first.getByTestId('mod-skin-take-root'));
    expect(params().root).toBe(2);
    const entry = first.getByTestId('mod-skin-chosen-radius');
    fireEvent.pointerDown(entry, { button: 0, clientX: 5, pointerId: 1 });
    fireEvent.pointerUp(entry, { button: 0, clientX: 5, pointerId: 1 });
    const input = entry.querySelector('input')!;
    fireEvent.input(input, { target: { value: '0.4' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const radii = params().radii as number[];
    expect(radii).toHaveLength(mesh().positions.length / 3);
    expect(radii[2]).toBe(0.4);
    expect(radii.filter((r) => r === 0.1)).toHaveLength(radii.length - 1);
    cleanup();
    fireEvent.click(tab().getByTestId('mod-skin-clear-radii'));
    expect(params().radii).toEqual([]);
  });

  it('a remesh says how fine it is', () => {
    ok('object.modifier_add', { type: 'REMESH', params: { voxel_size: 0.05 } });
    expect(tab().getByTestId('mod-remesh-hint').textContent).toContain('40 quads');
  });
});
