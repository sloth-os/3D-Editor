import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import {
  characterSkeleton,
  faceEvents,
  listHours,
  listRigs,
  listSets,
  modelFigures,
  modelOf,
  readCharacterSpec,
  readSet,
  resolveCharacter,
  setShots,
  type CharacterSpec,
} from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { runResult, viewport } from '../src/editor/editor';
import { lastOperator } from '../src/editor/runner';
import type { ProjectSession } from '../src/project/session';
import type { Answer, WorkerLike } from '../src/playback/doc-thread';
import { CreatorPanel } from '../src/stage/creator/CreatorPanel';
import {
  actorOf,
  actorsIn,
  byChance,
  changesOf,
  newDraft,
  stepped,
  wear,
  wearLike,
  withField,
  wornOf,
} from '../src/stage/creator/draft';
import { EffectsPanel } from '../src/stage/effects/EffectsPanel';
import { paintWind } from '../src/stage/effects/wind-arrows';
import { FacePanel } from '../src/stage/face/FacePanel';
import { FACE_PARTS, FACE_POINTS, dragFace } from '../src/stage/face/face-map';
import { LightPanel } from '../src/stage/light/LightPanel';
import { LookPanel } from '../src/stage/look/LookPanel';
import { chroma, waveform } from '../src/stage/look/scopes';
import { onlyLooks, smaller } from '../src/stage/look/shown-shot';
import { fromWheel, toWheel } from '../src/stage/look/wheel';
import { SurfacePanel } from '../src/stage/surface/SurfacePanel';
import { SetsPanel, standAt } from '../src/stage/sets/SetsPanel';
import { placesFor } from '../src/stage/sets/places';
import { dragMade, dropMade } from '../src/stage/studio/drag';
import { drawWish } from '../src/stage/studio/engine';
import { figureLook, figureProject } from '../src/stage/studio/figures';
import type { PersonLook, StudioRequest, StudioWish } from '../src/stage/studio/protocol';
import { Studio, Unwanted } from '../src/stage/studio/studio';
import { foreignFigure } from '../../../packages/core/test/model-fixture';
import { filmSession } from './film-session';

/*
 * The panels that make characters, faces, sets, effects and light: what they work out, and that a click is
 * one operator and one undo step. Their pictures are drawn when they come into sight, which nothing does here.
 */

let s: ProjectSession;
const steps = () => s.undo.undoStack.length;
const op = <T,>(id: string, params: Record<string, unknown>): T => {
  const r = runResult(id, params);
  if (!r?.ok) throw new Error(`${id}: ${JSON.stringify(r)}`);
  return r.result as T;
};
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

beforeEach(() => {
  s = filmSession();
  sessionSignal.value = s;
});
afterEach(() => {
  cleanup();
  sessionSignal.value = null;
  viewport.engine = null;
});

describe('the draft of a character', () => {
  it('steps back, but not through every place of a slider', () => {
    let d = newDraft('mila');
    d = stepped(d, withField(d.spec, 'eyes', 'size', 1.1));
    d = stepped(d, withField(d.spec, 'eyes', 'size', 1.2), true);
    d = stepped(d, withField(d.spec, 'eyes', 'size', 1.3), true);
    expect(d.spec.eyes?.size).toBe(1.3);
    expect(d.past).toHaveLength(1);
    expect(d.past[0]).toEqual(newDraft('mila').spec);
  });

  it('changes clothes part by part and keeps their colours', () => {
    const spec: CharacterSpec = { kind: 'woman', clothes: [{ item: 'tshirt', color: '#aa3322' }] };
    const other = wear(spec, 'top', 'sweater');
    expect(other.clothes).toEqual([{ item: 'sweater', color: '#aa3322' }]);
    expect(wear(other, 'feet', 'boots').clothes).toHaveLength(2);
    expect(wear(other, 'top', null).clothes).toEqual([]);
    expect(wearLike(other, 'top', { color: '#112233' }).clothes![0].color).toBe('#112233');
    // what a kind wears by itself becomes a list that can be changed
    expect(wornOf({ kind: 'man' }).length).toBeGreaterThan(1);
  });

  it('leaves to chance only what was asked for, and names what differs', () => {
    const spec = newDraft('mila').spec;
    const hair = byChance(spec, 'hair', 7);
    expect({ ...hair, hair: 0 }).toEqual({ ...spec, hair: 0 });
    expect(Object.keys(changesOf(spec, byChance(spec, 'clothes', 7)))).toEqual(['clothes']);
    expect(changesOf(spec, spec)).toEqual({});
    for (let seed = 0; seed < 12; seed++)
      expect(() => resolveCharacter(byChance(spec, 'all', seed))).not.toThrow();
  });
});

describe('the face as something to take hold of', () => {
  const point = (id: string) => FACE_POINTS.find((p) => p.id === id)!;

  it('pulls both corners of the mouth up, or one', () => {
    expect(dragFace(point('corner'), 'L', true, {}, 0, -0.065)).toMatchObject({
      'smile.L': 0.5,
      'smile.R': 0.5,
      'frown.L': 0,
    });
    const one = dragFace(point('corner'), 'R', false, {}, 0, 0.13);
    expect(one).toMatchObject({ 'frown.R': 1, 'smile.R': 0 });
    expect('frown.L' in one).toBe(false);
  });

  it('goes on from where a control stands, through nothing to its counterpart', () => {
    expect(dragFace(point('corner'), 'L', false, { 'smile.L': 0.5 }, 0, 0.13)).toMatchObject({
      'smile.L': 0,
      'frown.L': 0.5,
    });
    expect(dragFace(point('gaze'), null, true, { eyesX: 0.5 }, -0.13, 0).eyesX).toBe(-0.5);
  });

  it('has a place on every face, and only controls a face has', () => {
    const { face } = characterSkeleton(resolveCharacter({ kind: 'child' }));
    expect(face.mouth.half).toBeGreaterThan(0);
    const known = new Set<string>(FACE_PARTS.flatMap((p) => p.controls));
    for (const p of FACE_POINTS)
      for (const w of [p.up, p.down, p.out, p.into]) if (w) expect(known.has(w.control)).toBe(true);
  });
});

describe('the scopes and the wheels', () => {
  it('counts the values of each column', () => {
    const p = { width: 2, height: 1, data: [255, 0, 0, 255, 255, 255, 255, 255] };
    const luma = waveform(p, 'luma', 2);
    expect(luma[54]).toBe(1);
    expect(luma[256 + 255]).toBe(1);
    expect(chroma(120, 120, 120).map(Math.abs)).toEqual([0, 0]);
  });

  it('finds the channels of a point on a wheel again', () => {
    const w = toWheel([0.1, -0.05, 0.02], 0.5);
    const back = fromWheel(w, 0.5, -1, 1);
    [0.1, -0.05, 0.02].forEach((v, i) => expect(back[i]).toBeCloseTo(v, 3));
    // outside the wheel: on its rim
    const far = fromWheel({ x: 3, y: 0, level: 0 }, 0.5, -1, 1);
    expect(Math.max(...far.map(Math.abs))).toBeLessThanOrEqual(0.5);
  });

  it('makes a light smaller without losing any', () => {
    const film = new Float32Array(4 * 4 * 4).map((_, i) => i % 7);
    const half = smaller({ film, width: 4, height: 4 } as never, 2);
    const sum = (a: Float32Array) => a.reduce((x, y) => x + y, 0);
    expect(half.film.length).toBe(16);
    expect(sum(half.film) * 4).toBeCloseTo(sum(film), 3);
  });

  it('draws the light of a shot anew for all but a look', () => {
    const seen: boolean[] = [];
    s.doc.onChange((c) => seen.push(onlyLooks(c)));
    op('look.apply_preset', { preset: 'storybook' });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
    s.doc.updateWorld({ strength: 2 });
    expect(seen.at(-1)).toBe(false);
  });
});

/** A worker that answers when it is told to. */
function slowWorkers() {
  const asked: { r: StudioRequest; answer: () => void; fail: () => void }[] = [];
  let made = 0;
  let ended = 0;
  const make = (): WorkerLike<Answer> => {
    made++;
    const w: WorkerLike<Answer> = {
      onmessage: null,
      onerror: null,
      postMessage: (m) => {
        const r = m as StudioRequest;
        asked.push({
          r,
          answer: () =>
            w.onmessage?.({
              data: {
                id: r.id,
                ok: true,
                result: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
              },
            } as MessageEvent<Answer>),
          fail: () =>
            w.onmessage?.({ data: { id: r.id, ok: false, error: 'out of memory' } } as MessageEvent<Answer>),
        });
      },
      terminate: () => void ended++,
    };
    return w;
  };
  return { asked, make, made: () => made, ended: () => ended };
}

describe('the studio', () => {
  const wish = (preset: string): StudioWish => ({ kind: 'effect', params: { preset } });
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('draws a wish once, however many ask, and keeps it', async () => {
    const w = slowWorkers();
    const studio = new Studio(w.make, 1);
    const both = [studio.draw(wish('fire'), 8, 8), studio.draw(wish('fire'), 8, 8)];
    await tick();
    expect(w.asked).toHaveLength(1);
    w.asked[0].answer();
    expect((await both[0]) === (await both[1])).toBe(true);
    expect(studio.has(wish('fire'), 8, 8)).not.toBeNull();
    await studio.draw(wish('fire'), 8, 8);
    expect(w.asked).toHaveLength(1);
    studio.stop();
    expect(w.ended()).toBe(1);
  });

  it('draws what is worked on first and what nobody waits for never', async () => {
    const w = slowWorkers();
    const studio = new Studio(w.make, 1);
    void studio.draw(wish('fire'), 8, 8);
    await tick();
    const gone = new AbortController();
    const unwanted = studio.draw(wish('smoke'), 8, 8, gone.signal);
    void studio.draw(wish('steam'), 8, 8);
    void studio.draw(wish('rain'), 8, 8, undefined, true);
    gone.abort();
    await expect(unwanted).rejects.toBeInstanceOf(Unwanted);
    for (let i = 0; i < 3; i++) {
      w.asked[i].answer();
      await tick();
      await tick();
    }
    expect(w.asked.map((a) => (a.r.wish as { params: { preset: string } }).params.preset)).toEqual([
      'fire',
      'rain',
      'steam',
    ]);
    expect(w.made()).toBe(1);
  });

  it('draws a thing, and finds the parts of a face on its picture', () => {
    const thing = drawWish({ wish: { kind: 'prop', params: { model: 'barrel' } }, width: 24, height: 20 });
    expect(thing.data.length).toBe(24 * 20 * 4);
    const face = drawWish({
      wish: { kind: 'person', spec: { kind: 'child' }, view: 'face', turn: 0 },
      width: 24,
      height: 24,
    });
    const at = face.places!;
    // its own left is on the right of the picture
    expect(at['corner.L'][0]).toBeGreaterThan(0.5);
    expect(at['corner.L'][0] + at['corner.R'][0]).toBeCloseTo(1, 1);
    expect(at.jaw[1]).toBeGreaterThan(at.lips[1]);
    expect(at.lips[1]).toBeGreaterThan(at.gaze[1]);
    expect(at.gaze[1]).toBeGreaterThan(at['brow.L'][1]);
    for (const [x, y] of Object.values(at)) expect(x > 0 && x < 1 && y > 0 && y < 1).toBe(true);
  }, 60_000);

  it('does not leave the face of one picture on the next', () => {
    const face = (expression?: string) =>
      drawWish({
        wish: {
          kind: 'person',
          spec: { kind: 'child' },
          view: 'face',
          ...(expression ? { expression } : {}),
        },
        width: 40,
        height: 40,
      }).data;
    const neutral = face('neutral');
    const surprise = face('surprise');
    expect(surprise).not.toEqual(neutral);
    expect(face()).toEqual(neutral);
  }, 60_000);
});

describe('figures from other programs', () => {
  const ACTS = { eyeBlinkLeft: { 'blink.L': 1 }, eyeBlinkRight: { 'blink.R': 1 }, jawOpen: { jawOpen: 1 } };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  /** A project with a figure that has other names than the film for some of its bones. */
  const bring = (unknown: Record<string, string> = {}, preset = 'pip') => {
    const known = foreignFigure({ units: 1, shapes: ACTS, preset });
    const { doc } = known.there;
    const armature = doc.getArmature(doc.getObject(known.figure)!.data!)!;
    for (const [slot, name] of Object.entries(unknown)) {
      const was = known.names(slot);
      doc.updateArmature(doc.getObject(known.figure)!.data!, {
        bones: armature.bones.map((b) => ({
          ...b,
          name: b.name === was ? name : b.name,
          parent: b.parent === was ? name : b.parent,
        })),
      });
    }
    s = filmSession(doc);
    sessionSignal.value = s;
    return known.figure;
  };
  const figureOf = (look: PersonLook) => (look as { figure: string }).figure;

  it('are drawn as they will be, on their feet, and say what their face can do', () => {
    const id = bring();
    const look = figureLook(s.doc, id);
    const draw = (view: 'body' | 'face', expression?: string) =>
      drawWish({
        wish: { kind: 'person', ...look, view, turn: 0, ...(expression ? { expression } : {}) },
        width: 40,
        height: 40,
        project: figureProject(figureOf(look)),
      });
    const whole = draw('body');
    expect(whole.figure!.acts).toEqual(expect.arrayContaining(['blink', 'jawOpen']));
    expect(whole.figure!.lacks).toContain('smile');
    // it stands three metres off in its project and looks the other way: the picture shows it all the same
    const middle = (d: Uint8ClampedArray, x: number, y: number) => [
      ...d.slice(4 * (40 * y + x), 4 * (40 * y + x) + 3),
    ];
    expect(middle(whole.data, 20, 20)).not.toEqual(middle(whole.data, 2, 20));
    const face = draw('face');
    expect(face.places!['corner.L'][0]).toBeGreaterThan(0.5);
    expect(draw('face', 'sleepy').data).not.toEqual(face.data);
    // nothing of this touches the project
    expect(s.doc.getObject(id)!.custom_props?.desk_role).toBeUndefined();
  }, 60_000);

  it('are sent to a worker once for all pictures of them, and again when one has failed', async () => {
    const look = figureLook(
      s.doc,
      op<{ character: string }>('character.create', { kind: 'child' }).character,
    );
    const w = slowWorkers();
    const studio = new Studio(w.make, 1);
    const wish = (turn: number): StudioWish => ({ kind: 'person', ...look, view: 'body', turn });
    for (const turn of [0, 15]) {
      void studio.draw(wish(turn), 8, 8);
      await tick();
      w.asked.at(-1)!.answer();
      await tick();
      await tick();
    }
    expect(w.asked.map((a) => (a.r.project ? 'project' : 'nothing'))).toEqual(['project', 'nothing']);
    const failing = studio.draw(wish(30), 8, 8);
    await tick();
    w.asked.at(-1)!.fail();
    await expect(failing).rejects.toThrow('out of memory');
    void studio.draw(wish(45), 8, 8).catch(() => undefined);
    await tick();
    expect(w.asked.at(-1)!.r.project).toBeInstanceOf(Uint8Array);
    studio.stop();
  });

  it('that are gone before their picture is drawn leave the worker to the others', async () => {
    const id = bring();
    const w = slowWorkers();
    const studio = new Studio(w.make, 1);
    const wish: StudioWish = { kind: 'person', ...figureLook(s.doc, id), view: 'body', turn: 0 };
    s.doc.removeObject(id);
    await expect(studio.draw(wish, 8, 8)).rejects.toThrow('This figure is gone');
    const next = studio.draw({ kind: 'person', spec: {}, view: 'body', turn: 0 }, 8, 8);
    await tick();
    expect(w.asked).toHaveLength(1);
    w.asked[0].answer();
    await expect(next).resolves.toBeDefined();
    studio.stop();
  }, 60_000);

  it('go by another key when their surfaces or meshes change', () => {
    const id = bring();
    const was = figureOf(figureLook(s.doc, id));
    expect(figureOf(figureLook(s.doc, id))).toBe(was);
    const part = s.doc.listObjects().find((o) => o.type === 'MESH' && o.material_slots[0])!;
    s.doc.updateMaterial(part.material_slots[0]!, { base_color: [1, 0, 0, 1] });
    const red = figureOf(figureLook(s.doc, id));
    expect(red).not.toBe(was);
    const mesh = s.doc.getMeshCopy(part.data!)!;
    mesh.positions[2] += 0.1;
    s.doc.setMesh(part.data!, mesh);
    expect(figureOf(figureLook(s.doc, id))).not.toBe(red);
  });

  it('become actors in the Creator, and show there what they can do', () => {
    const id = bring({ head: 'Bone.017' });
    expect(modelFigures(s.doc)[0].lacks).toEqual(['head']);
    s.state.activeId = s.doc.listObjects().find((o) => o.type === 'MESH')!.id;
    render(<CreatorPanel s={s} />);
    // it goes along with the selection: any part of it will do
    expect((get('creator-target') as HTMLSelectElement).value).toBe(id);
    expect(get('figure-bones-missing').textContent).toContain('names nobody can guess');
    expect((get('figure-make') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(get('figure-bone-head'), { target: { value: 'Bone.017' } });
    expect(get('figure-bones-missing')).toBeNull();
    fireEvent.change(get('figure-kind'), { target: { value: 'child' } });
    const before = steps();
    fireEvent.click(get('figure-make'));
    expect(steps()).toBe(before + 1);
    const [actor] = actorsIn(s.doc);
    expect(actor).toMatchObject({ name: 'Figure', spec: null, model: { kind: 'child' } });
    expect(modelFigures(s.doc)).toHaveLength(0);
    expect(get('model-about').textContent).toMatch(/^From another program: child, \d\.\d\d m\./);
    expect(get('model-face-Jaw and tongue').textContent).toBe('Only jaw open');
    expect(get('model-face-Brows').textContent).toBe('Nothing');
    // somebody of the film's own takes its place, and the undo brings it back
    fireEvent.click(get('model-recast'));
    fireEvent.click(get('creator-apply'));
    expect(actorsIn(s.doc)[0]).toMatchObject({ id: actor.id, model: null });
    expect(actorsIn(s.doc)[0].spec).not.toBeNull();
  }, 60_000);

  it('take over the part of an actor', () => {
    const id = bring();
    op('desk.actor_add', { kind: 'adult', name: 'Tom', location: [4, 0, 0] });
    const [tom] = actorsIn(s.doc);
    s.state.activeId = null;
    render(<CreatorPanel s={s} />);
    fireEvent.change(get('creator-target'), { target: { value: id } });
    fireEvent.change(get('figure-plays'), { target: { value: tom.id } });
    expect(get('figure-place')).toBeNull();
    expect(get('figure-make').textContent).toBe('Let it play Tom');
    fireEvent.click(get('figure-make'));
    const [now] = actorsIn(s.doc);
    expect(actorsIn(s.doc)).toHaveLength(1);
    expect(now).toMatchObject({ id: tom.id, name: 'Tom' });
    expect(modelOf(s.doc.getObject(now.id))).not.toBeNull();
    expect(s.doc.getObject(now.id)!.location[0]).toBeCloseTo(4);
  }, 60_000);

  it('show in the Face panel the face they have, and only what it can do', () => {
    op('character.from_model', { model: bring() });
    const { container } = render(<FacePanel s={s} />);
    const titles = [...container.querySelectorAll('.panel .title')].map((t) => t.textContent);
    expect(titles).toEqual(expect.arrayContaining(['Jaw and tongue', 'Eyes']));
    expect(titles).not.toContain('Brows');
    expect(titles).not.toContain('Cheeks and nose');
    expect(get('face-expression-surprise')).not.toBeNull();
  }, 60_000);

  it('may be taken away by somebody else while their card is open', async () => {
    const id = bring({ head: 'Bone.017' });
    op('desk.actor_add', { kind: 'adult', name: 'Tom', location: [4, 0, 0] });
    const [tom] = actorsIn(s.doc);
    s.state.activeId = null;
    render(<CreatorPanel s={s} />);
    fireEvent.change(get('creator-target'), { target: { value: id } });
    fireEvent.change(get('figure-bone-head'), { target: { value: 'Bone.017' } });
    fireEvent.change(get('figure-plays'), { target: { value: tom.id } });
    const remove = (object: string) =>
      act(() => {
        // as it comes from another browser: no operator of this one, no step of its undo
        s.doc.ydoc.transact(() => s.doc.removeObject(object), 'remote');
      });
    // whoever it was to play is gone: it becomes somebody new again
    remove(tom.id);
    await waitFor(() => expect(get('figure-make').textContent).toBe('Make it an actor'));
    const look = figureOf(figureLook(s.doc, id));
    remove(id);
    await waitFor(() => expect(get('figure-make')).toBeNull());
    expect((get('creator-target') as HTMLSelectElement).value).toBe('');
    expect(get('creator-create')).not.toBeNull();
    // a picture of it that was still to be drawn says so instead of breaking
    expect(() => figureProject(look)).toThrow('is gone');
  }, 60_000);

  it('have a card and a Face panel without any face, and may go while they are open', async () => {
    const { there, figure } = foreignFigure({ units: 1, shapes: {}, preset: 'pip' });
    const { doc } = there;
    const data = doc.getObject(figure)!.data!;
    doc.updateArmature(data, {
      bones: doc.getArmature(data)!.bones.filter((b) => !/eye|jaw/i.test(b.name)),
    });
    s = filmSession(doc);
    sessionSignal.value = s;
    const { character } = op<{ character: string }>('character.from_model', { model: figure });
    expect(modelOf(s.doc.getObject(character))!.acts).toEqual([]);
    s.state.activeId = character;
    render(<CreatorPanel s={s} />);
    expect(get('model-face-none').textContent).toContain('no blend shapes');
    cleanup();
    const { container } = render(<FacePanel s={s} />);
    const titles = [...container.querySelectorAll('.panel .title')].map((t) => t.textContent);
    for (const part of FACE_PARTS) expect(titles).not.toContain(part.title);
    act(() => {
      s.doc.ydoc.transact(() => s.doc.removeObject(character), 'remote');
    });
    await waitFor(() => expect(get('face-who')?.textContent ?? '').not.toContain('Figure'));
  }, 60_000);
});

describe('tiles dragged into the viewport', () => {
  const drag = () => {
    const data = new Map<string, string>();
    return {
      dataTransfer: {
        setData: (t: string, v: string) => data.set(t, v),
        getData: (t: string) => data.get(t) ?? '',
      },
      clientX: 5,
      clientY: 5,
    } as unknown as DragEvent;
  };

  it('put what they show where they are dropped, and nothing else', () => {
    viewport.engine = {
      canvas: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      rayAt: () => ({
        intersectObjects: () => [],
        ray: { intersectPlane: () => null },
      }),
      objects: { pickables: () => [] },
      camera: { far: 1000 },
    } as never;
    expect(dropMade(drag())).toBe(false);
    const evil = drag();
    dragMade(evil, 'object.delete', {});
    expect(dropMade(evil)).toBe(false);
    const fire = drag();
    dragMade(fire, 'fx.add', { preset: 'campfire' });
    expect(dropMade(fire)).toBe(true);
    expect(s.doc.listObjects().some((o) => o.effect?.preset === 'campfire')).toBe(true);
  });
});

describe('the panels', () => {
  it('put a character on a free mark of the set and change it', () => {
    op('set.create', { kind: 'MEADOW', cameras: false });
    const set = listSets(s.doc)[0];
    const marks = set.spots.filter((x) => x.kind === 'mark');
    expect(placesFor(s)[0]).toMatchObject({ at: marks[0].at });
    const view = render(<CreatorPanel s={s} />);
    const before = steps();
    fireEvent.click(get('creator-create'));
    expect(steps()).toBe(before + 1);
    const [actor] = actorsIn(s.doc);
    expect(actor.name).toBe('Mila');
    marks[0].at.forEach((v, i) => expect(s.doc.getObject(actor.id)!.location[i]).toBeCloseTo(v, 3));
    // the next one gets another place, and the form of the last operation stays away
    expect(placesFor(s).some((p) => p.spot?.name === marks[0].name)).toBe(false);
    expect(lastOperator.value).toBeNull();
    expect(actorOf(s.doc, s.state.activeId)?.id).toBe(actor.id);
    view.unmount();
  });

  it('build a set, move an actor to a mark of it and look at another one', async () => {
    render(<SetsPanel s={s} />);
    fireEvent.click(get('sets-kind-BEACH') ?? get('sets-kind-COAST') ?? get('sets-kind-MEADOW'));
    const before = steps();
    fireEvent.click(get('sets-build'));
    await waitFor(() => expect(steps()).toBe(before + 1));
    const set = listSets(s.doc)[0];
    expect(readSet(s.doc, set.root)!.spots.length).toBeGreaterThan(2);
    const { object } = op<{ object: string }>('desk.actor_add', { kind: 'adult' }) ?? {};
    const who = object ?? actorsIn(s.doc)[0].id;
    const mark = set.spots.filter((x) => x.kind === 'mark').at(-1)!;
    standAt(s, who, mark);
    expect(s.doc.getObject(who)!.location[0]).toBeCloseTo(mark.at[0], 2);
    expect(s.doc.getObject(who)!.rotation_euler[2]).toBeCloseTo(mark.yaw, 3);
  });

  it('make an object of a material, and a place of what suits it', async () => {
    op('mesh.primitive_cube_add', { size: 1, name: 'Crate' });
    const crate = s.state.activeId!;
    op('set.create', { kind: 'STAGE', variant: 'STUDIO', name: 'Hut', cameras: false });
    s.state.activeId = crate;
    render(<SurfacePanel s={s} />);
    const pictures = (id: string) =>
      s.doc
        .getObject(id)!
        .material_slots.flatMap((m) => Object.values(s.doc.getMaterial(m ?? '')?.textures ?? {}));
    fireEvent.click(get('surface-PLANKS'));
    expect(get('surface-lay').textContent).toContain('Crate');
    const before = steps();
    fireEvent.click(get('surface-lay'));
    await waitFor(() => expect(steps()).toBe(before + 1), { timeout: 20_000 });
    expect(pictures(crate).length).toBeGreaterThan(0);
    const images = s.doc.listImages().length;
    fireEvent.click(get('surface-dress'));
    await waitFor(() => expect(steps()).toBe(before + 2), { timeout: 60_000 });
    expect(s.doc.listImages().length).toBeGreaterThan(images);
    // letters go where the picture is clicked: nothing happens before that
    fireEvent.click(screen.getByText('Marks and wear'));
    expect((get('surface-put') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(get('surface-mark'), { target: { value: 'MOSS' } });
    s.state.activeId = crate;
    await waitFor(() => expect(get('surface-put').textContent).toContain('Crate'));
    fireEvent.click(get('surface-put'));
    await waitFor(() => expect(steps()).toBe(before + 3), { timeout: 20_000 });
  }, 120_000);

  it('put an expression on a face at the current frame', () => {
    op('character.create', { kind: 'woman' });
    const [who] = actorsIn(s.doc);
    s.state.activeId = who.id;
    s.state.frame = 30;
    render(<FacePanel s={s} />);
    const before = steps();
    fireEvent.click(get('face-expression-joy'));
    expect(steps()).toBe(before + 1);
    const events = faceEvents(s.doc.getObject(who.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ frame: 30 });
    expect(readCharacterSpec(s.doc.getObject(who.id)!.custom_props)).not.toBeNull();
  });

  it('add an effect at the cursor and turn the wind on', () => {
    s.state.cursorLocation = [2, 3, 0];
    const { getByText } = render(<EffectsPanel s={s} />);
    fireEvent.click(get('effect-campfire'));
    const fire = s.doc.listObjects().find((o) => o.effect)!;
    expect(fire.location.slice(0, 2)).toEqual([2, 3]);
    expect(s.state.activeId).toBe(fire.id);
    fireEvent.click(getByText('Wind'));
    fireEvent.click(get('wind-WIND'));
    const strokes = { n: 0 };
    const g = new Proxy({} as CanvasRenderingContext2D, {
      get: (_, k) => (k === 'stroke' ? () => strokes.n++ : () => undefined),
      set: () => true,
    });
    const n = paintWind(g, s.doc, 1, [0, 0, 0], 12, (p) => ({ x: p[0] * 40, y: p[1] * 40, z: 0.5 }));
    expect(n).toBeGreaterThan(20);
    expect(strokes.n).toBe(n * 2);
  });

  it('say in words how a shot is exposed', async () => {
    op('object.camera_add', { location: [0, -6, 1.5] });
    const camera = s.state.activeId!;
    setShots(s.doc, [{ name: '1-010', camera, frame_start: 1, frame_end: 40 }]);
    render(<LookPanel s={s} />);
    fireEvent.click(get('look-check'));
    expect(get('look-check').textContent).toBe('Measures…');
    await waitFor(
      () => expect(get('look-checked').textContent).toContain('The picture has hardly any contrast'),
      { timeout: 20_000 },
    );
    expect(get('look-check').textContent).toBe('Check the exposure');
  });

  it('set the hour of a scene or a shot, and light a face', () => {
    op('object.camera_add', { location: [0, -6, 1.5] });
    const camera = s.state.activeId!;
    op('character.create', { kind: 'woman' });
    const [{ id }] = setShots(s.doc, [{ name: '1-010', camera, frame_start: 1, frame_end: 40 }]);
    s.doc.updateShotFilm(id, { scene: '1' });
    s.state.frame = 5;
    render(<LightPanel s={s} />);
    fireEvent.click(get('light-time-SUNSET'));
    expect(listHours(s.doc)).toMatchObject([{ target: { shot: id }, hour: { time: 'SUNSET' } }]);
    const sun = get('light-sun');
    fireEvent.keyDown(sun, { key: 'ArrowUp' });
    expect(listHours(s.doc)[0].hour.sun_elevation).toBeGreaterThan(1);
    fireEvent.click(get('light-hour-remove'));
    expect(listHours(s.doc)).toHaveLength(0);
    fireEvent.click(get('light-rig-THREE_POINT'));
    const [rig] = listRigs(s.doc);
    expect(rig.info).toMatchObject({ rig: 'THREE_POINT', shots: [id] });
    fireEvent.click(get('light-rig-remove'));
    expect(listRigs(s.doc)).toHaveLength(0);
  });

  it('give a scene its weather and its season, and take the weather back', () => {
    op('film.script_set', { text: 'EXT. MEADOW - DAY\n\nThe wind in the grass.\n' });
    op('set.create', { kind: 'MEADOW', name: 'Hill', scene: '1' });
    op('object.camera_add', { location: [0, -6, 1.5] });
    const [{ id }] = setShots(s.doc, [
      { name: '1-010', camera: s.state.activeId!, frame_start: 1, frame_end: 40 },
    ]);
    s.doc.updateShotFilm(id, { scene: '1' });
    s.state.frame = 5;
    render(<LightPanel s={s} />);
    fireEvent.click(screen.getByText('Scene 1'));
    const info = () => s.doc.getFilm().scenes['1'];
    fireEvent.change(get('light-weather'), { target: { value: 'RAIN' } });
    expect(info()).toMatchObject({ weather: { kind: 'RAIN' }, hour: { time: 'OVERCAST' } });
    fireEvent.change(get('light-season'), { target: { value: 'AUTUMN' } });
    expect(info().hour).toMatchObject({ time: 'OVERCAST', season: 'AUTUMN' });
    fireEvent.change(get('light-weather'), { target: { value: 'DRY' } });
    expect(info().weather).toBeUndefined();
    expect(info().hour).toMatchObject({ time: 'SET', season: 'AUTUMN' });
    // a picture of an hour is an hour again
    fireEvent.click(get('light-time-SUNSET'));
    expect(info().hour).toMatchObject({ time: 'SUNSET', season: 'AUTUMN' });
  }, 60_000);
});
