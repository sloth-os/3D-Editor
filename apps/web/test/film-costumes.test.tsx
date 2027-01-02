import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import {
  filmTimeline,
  getShots,
  outfitsOf,
  readCharacterSpec,
  resolveCharacter,
  shownOutfit,
  specInOutfit,
  type CharacterSpec,
} from '@3d-editor/core';
import { session as sessionSignal, toasts } from '../src/app/store';
import { backgroundRun } from '../src/editor/background/run';
import { runResult } from '../src/editor/editor';
import { ScenePanel } from '../src/film/story/ScenePanel';
import { fromOn, stretches } from '../src/film/story/Costumes';
import type { ProjectSession } from '../src/project/session';
import { CreatorPanel } from '../src/stage/creator/CreatorPanel';
import { newDraft, outfitOn, putIn, renamed, wear } from '../src/stage/creator/draft';
import { refChoices } from '../src/ui/operators/param-refs';
import { filmSession } from './film-session';

/*
 * What people wear, chosen in the browser: in the Scene panel for a scene and from one of its shots on, in the
 * Creator as outfits of a person, and in the forms of the operators.
 */

let s: ProjectSession;
const op = <T,>(id: string, params: Record<string, unknown>): T => {
  const r = runResult(id, params);
  if (!r?.ok) throw new Error(`${id}: ${JSON.stringify(r)}`);
  return r.result as T;
};
const get = (id: string) => screen.queryByTestId(id)!;
const texts = (id: string) => screen.queryAllByTestId(id).map((e) => e.textContent);
/** Opens the list of a field and takes a row of it, or words of one's own. */
const choose = (id: string, label: string, i = 0): void => {
  act(() => screen.getAllByTestId(id)[i].click());
  const list = screen.getByTestId(`${id}-list`);
  const row = [...list.querySelectorAll<HTMLElement>('[role=option]')].find((r) =>
    r.textContent!.startsWith(label),
  );
  if (row) {
    act(() => row.click());
    return;
  }
  const field = list.querySelector('input')!;
  act(() => void fireEvent.input(field, { target: { value: label } }));
  act(() => void fireEvent.keyDown(field, { key: 'Enter' }));
};
/** An outfit that has to be made is built in the background. */
const built = () => vi.waitFor(() => expect(backgroundRun.value).toBeNull(), { timeout: 60_000 });

beforeEach(() => {
  s = filmSession();
  sessionSignal.value = s;
  toasts.value = [];
});
afterEach(() => {
  cleanup();
  sessionSignal.value = null;
});

const MILA: CharacterSpec = { kind: 'child', detail: 0, clothes: [{ item: 'tshirt' }, { item: 'shorts' }] };

describe('the draft of somebody with several outfits', () => {
  const spec: CharacterSpec = {
    ...MILA,
    hair: { style: 'bob', beard: 'none' },
    outfits: { night: { clothes: [{ item: 'dress' }] } },
  };

  it('keeps what is changed in an outfit with that outfit, and a beard with the person', () => {
    const night = specInOutfit(spec, 'night');
    const other = putIn(spec, 'night', {
      ...wear(night, 'feet', 'boots'),
      hair: { ...night.hair, style: 'braids', beard: 'goatee' },
    });
    expect(other).toMatchObject({
      clothes: MILA.clothes,
      hair: { style: 'bob', beard: 'goatee' },
      outfits: { night: { clothes: [{ item: 'dress' }, { item: 'boots' }], hair: { style: 'braids' } } },
    });
    expect(other.outfits!.night.hair).toEqual({ style: 'braids' });
    // the same cut as ever is no cut of its own
    const back = putIn(other, 'night', { ...specInOutfit(other, 'night'), hair: other.hair });
    expect(back.outfits!.night).not.toHaveProperty('hair');
    // the usual clothes are changed without touching the others
    expect(putIn(spec, 'usual', wear(specInOutfit(spec, 'usual'), 'feet', 'boots'))).toEqual({
      ...spec,
      clothes: [...MILA.clothes!, { item: 'boots' }],
    });
  });

  it('renames an outfit in its place and takes it away', () => {
    const two = { ...spec, outfits: { ...spec.outfits, rain: { clothes: [{ item: 'raincoat' as const }] } } };
    expect(Object.keys(renamed(two, 'night', 'pyjamas').outfits!)).toEqual(['pyjamas', 'rain']);
    expect(Object.keys(renamed(two, 'night', null).outfits!)).toEqual(['rain']);
    expect(renamed(two, 'storm', 'x')).toBe(two);
    expect(outfitOn({ ...newDraft(), spec: two, outfit: 'rain' })).toBe('rain');
    expect(outfitOn({ ...newDraft(), spec, outfit: 'rain' })).toBe('usual');
  });
});

describe('outfits in the Creator', () => {
  it('are made from words, changed piece by piece, named, put on and taken away', () => {
    const { character: id } = op<{ character: string }>('character.create', { ...MILA, name: 'Mila' });
    op('film.scene', { number: '1' });
    s.state.selectedIds = [id];
    s.state.activeId = id;
    render(<CreatorPanel s={s} />);
    const spec = () => readCharacterSpec(s.doc.getObject(id)!.custom_props)!;
    const outfit = () => (get('creator-outfit') as HTMLSelectElement).value;
    expect(outfit()).toBe('usual');
    expect(get('creator-outfit-show')).toBeNull();

    choose('creator-outfit-add', 'blue pyjamas');
    expect(outfit()).toBe('blue pyjamas');
    expect(document.querySelector('.creator')!.textContent).toContain('Clothes: blue pyjamas');
    // it is no part of the figure yet
    expect(spec().outfits).toBeUndefined();
    expect((get('creator-outfit-show') as HTMLButtonElement).disabled).toBe(true);
    act(() => void fireEvent.click(screen.getByText('Clothes: blue pyjamas')));
    act(() => void fireEvent.change(get('creator-wear-feet'), { target: { value: 'sneakers' } }));
    act(() => get('creator-apply').click());
    expect(spec().outfits!['blue pyjamas'].clothes.map((c) => c.item)).toEqual([
      'longsleeve',
      'trousers',
      'sneakers',
    ]);
    expect(spec().clothes).toEqual(MILA.clothes);
    expect(outfitsOf(s.doc, id)).toEqual(['blue pyjamas']);

    // a scene that has it worn goes by the new name
    op('film.costume', { scene: '1', who: id, wears: 'blue pyjamas' });
    act(() => void fireEvent.change(get('creator-outfit'), { target: { value: 'blue pyjamas' } }));
    const name = get('creator-outfit-name');
    act(() => {
      fireEvent.input(name, { target: { value: 'night' } });
      fireEvent.blur(name);
    });
    expect(outfit()).toBe('night');
    expect(Object.keys(spec().outfits!)).toEqual(['night']);
    expect(s.doc.getFilm().scenes['1'].wears).toEqual({ [id]: 'night' });
    expect((get('creator-apply') as HTMLButtonElement).disabled).toBe(true);

    expect(shownOutfit(s.doc, id)).toBe('usual');
    act(() => get('creator-outfit-show').click());
    expect(shownOutfit(s.doc, id)).toBe('night');
    expect(get('creator-outfit-show').textContent).toBe('Has it on');

    act(() => get('creator-outfit-remove').click());
    expect(outfit()).toBe('usual');
    expect(spec().outfits ?? {}).toEqual({});
    expect(s.doc.getFilm().scenes['1'].wears ?? {}).toEqual({});
  }, 60_000);

  it('say what the wardrobe does not have, and refuse a name that is taken', () => {
    render(<CreatorPanel s={s} />);
    choose('creator-outfit-add', 'Pyjamas');
    choose('creator-outfit-add', 'a purple tutu');
    expect(toasts.value.at(-1)!.message).toMatch(/purple tutu/);
    const name = get('creator-outfit-name');
    act(() => {
      fireEvent.input(name, { target: { value: 'Usual' } });
      fireEvent.blur(name);
    });
    expect(toasts.value.at(-1)!.message).toMatch(/something else called “usual”/);
    expect((get('creator-outfit') as HTMLSelectElement).value).toBe('pyjamas');
  });
});

describe('what the people of a scene wear', () => {
  const SCRIPT =
    'INT. BEDROOM - NIGHT\n\nMILA (8), in striped pyjamas, yawns.\n\nMila puts on her red coat.\n\nMila opens the door.\n';

  /** Mila in four shots, each for one thing that happens, the last one for nothing. */
  function film(): string {
    op('film.script_set', { text: SCRIPT });
    op('film.script_breakdown', { apply: true, number_scenes: true });
    const { character: id } = op<{ character: string }>('character.create', { ...MILA, name: 'Mila' });
    ['1-010', '1-020', '1-030', '1-040'].forEach((name, i) => {
      op('desk.shot_add', { name, frame_start: 1 + 24 * i, frame_end: 24 + 24 * i });
      op('film.shot', { shot: name, scene: '1' });
    });
    for (const f of filmTimeline(s.doc).shots)
      s.doc.updateShotFilm(f.shot.id, {
        plan: {
          purpose: 'SINGLE',
          who: ['MILA'],
          what: '',
          lines: [],
          text: '',
          beats: f.index < 3 ? [{ beat: f.index, text: '', frame: 0, length: 24 }] : [],
        },
      });
    return id;
  }
  const worn = (id: string) => filmTimeline(s.doc).shots.map((x) => x.film.wears?.[id] ?? '-');
  const inScene = (id: string) => s.doc.getFilm().scenes['1']?.wears?.[id];

  it('is put on as the script tells it, and is chosen for the scene and from a shot on', async () => {
    const id = film();
    render(<ScenePanel s={s} />);
    expect(get('costume-mila')).not.toBeNull();
    expect(get('costume-scene').textContent).toBe('Usual clothes');
    expect(texts('costume-told')).toEqual([
      expect.stringMatching(/^The script: “MILA \(8\), in striped pyjamas, yawns\.”/),
      expect.stringMatching(/^The script, from 1-030 on: “Mila puts on her red coat\.”/),
    ]);
    act(() => screen.getAllByTestId('costume-put-on')[0].click());
    await built();
    expect(inScene(id)).toBe('striped pyjamas');
    expect(texts('costume-told')).toHaveLength(1);
    act(() => screen.getAllByTestId('costume-put-on')[0].click());
    await built();
    expect(worn(id)).toEqual(['-', '-', 'striped pyjamas, red coat', 'striped pyjamas, red coat']);
    expect(texts('costume-told')).toEqual([]);
    expect(get('costume-shots').textContent).toContain('1-030 to 1-040');

    // what they have already needs no building: it is there at once
    choose('costume-shots-wears', 'Usual clothes');
    expect(worn(id)).toEqual(['-', '-', 'usual', 'usual']);
    act(() => get('costume-from').click());
    expect((get('costume-new-from') as HTMLSelectElement).value).toBe(getShots(s.doc)[1].id);
    choose('costume-new-wears', 'striped pyjamas, red coat');
    expect(worn(id)).toEqual(['-', 'striped pyjamas, red coat', 'usual', 'usual']);
    expect(get('costume-new')).toBeNull();
    act(() => screen.getAllByTestId('costume-shots-remove')[1].click());
    expect(worn(id)).toEqual(['-', 'striped pyjamas, red coat', '-', '-']);
    choose('costume-scene', 'Usual clothes');
    expect(inScene(id)).toBe('usual');
  }, 120_000);

  it('is not asked of somebody who has no clothes to change', () => {
    op('film.script_set', { text: SCRIPT });
    op('film.script_breakdown', { apply: true });
    op('desk.actor_add', { kind: 'child', name: 'Mila' });
    render(<ScenePanel s={s} />);
    expect(get('scene-panel')).not.toBeNull();
    expect(get('costume-mila')).toBeNull();
  });

  it('goes on to where a shot says something else', () => {
    const id = film();
    const shots = filmTimeline(s.doc).shots;
    const at = (i: number) => shots[i].shot.id;
    expect(fromOn(shots, at(1), id).map((x) => x.shot.name)).toEqual(['1-020', '1-030', '1-040']);
    const wears = (i: number, outfit: string) => s.doc.updateShotFilm(at(i), { wears: { [id]: outfit } });
    wears(2, 'usual');
    wears(3, 'usual');
    const now = filmTimeline(s.doc).shots;
    expect(fromOn(now, at(1), id).map((x) => x.shot.name)).toEqual(['1-020']);
    expect(stretches(now, id).map((r) => [r.outfit, r.shots.length])).toEqual([['usual', 2]]);
    wears(3, 'coat');
    expect(stretches(filmTimeline(s.doc).shots, id).map((r) => r.outfit)).toEqual(['usual', 'coat']);
  });

  it('is offered in the forms: what the person has, and what there is a word for', () => {
    const { character: id } = op<{ character: string }>('character.create', {
      ...MILA,
      name: 'Mila',
      outfits: { storm: { clothes: [{ item: 'raincoat' }] } },
    });
    const offered = (kind: 'outfit' | 'costume', values: Record<string, unknown>) =>
      refChoices(kind, '', { doc: s.doc, op: 'film.costume', values }).map((c) => c.value);
    expect(offered('outfit', { character: id })).toEqual(['usual', 'storm']);
    expect(offered('costume', { who: ['Mila'] }).slice(0, 3)).toEqual(['usual', 'storm', 'pyjamas']);
    expect(offered('costume', {})).not.toContain('storm');
    expect(resolveCharacter(MILA).clothes.length).toBe(2);
  });
});
