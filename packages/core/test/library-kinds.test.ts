import { describe, expect, it } from 'vitest';
import { crowdOf } from '../src/fx/crowd/data';
import { originOf } from '../src/library';
import { box, filmEditor, idOf, key, lent, type FilmEditor } from './library-fixture';

/* What comes along with effects, lamps, painted things, clips, sounds and looks (docs/library.md). */

const append = (from: FilmEditor, to: FilmEditor, things: string[], more: Record<string, unknown> = {}) =>
  to.ok('library.append', { data: lent(from.doc), things, ...more });

/** The names of what lies in a project, without the numbers. */
const names = (e: FilmEditor) =>
  e.doc
    .listObjects()
    .map((o) => o.name.replace(/\.\d{3}$/, ''))
    .sort();

describe('what comes along', () => {
  it('a fire with its light and logs, and nothing it burnt beside', () => {
    const a = filmEditor();
    box(a, 'Table', [3, 0, 0.5], [1, 1, 1]);
    const fire = a.ok('fx.add', { preset: 'campfire', name: 'Camp', location: [2, 2, 0] });
    const listed = a.ok('library.things').things;
    expect(listed.filter((t: any) => t.kind === 'EFFECT').map((t: any) => t.name)).toEqual(['Camp']);
    const b = filmEditor();
    const [t] = append(a, b, ['Camp'], { at: [0, 0, 0] }).things;
    const was = a.doc.resolveObject(fire.effect ?? 'Camp')!;
    const o = b.doc.getObject(t.id)!;
    expect(o.location).toEqual([0, 0, 0]);
    expect(o.effect!.preset).toBe('campfire');
    expect(o.effect!.emitters).toEqual(was.effect!.emitters);
    expect(b.doc.getObject(o.effect!.light!)!.type).toBe('LIGHT');
    expect(o.effect!.pieces).toHaveLength(was.effect!.pieces.length);
    for (const id of o.effect!.pieces) expect(b.doc.getObject(id)).not.toBeNull();
    expect(names(b)).not.toContain('Table');
    // its light still flickers
    const light = b.doc.getObject(o.effect!.light!)!;
    const flickers = (e: FilmEditor, data: string) => e.doc.listFCurves(data).length;
    expect(flickers(b, light.data!)).toBe(flickers(a, a.doc.getObject(was.effect!.light!)!.data!));
    // and it can be changed here
    b.ok('fx.update', { effect: 'Camp', intensity: 2 });
  });

  it('a swarm with its lamps, a crowd with its bodies', () => {
    const a = filmEditor();
    a.ok('fx.swarm', {
      name: 'Fireflies',
      count: 40,
      lamps: 2,
      path: [{ frame: 1, at: [0, 0, 1], radius: 2 }],
    });
    a.ok('fx.crowd', { kind: 'CROWS', name: 'Crows', at: [0, 0, 20], count: 12 });
    const b = filmEditor();
    const { things } = append(a, b, ['Fireflies', 'Crows'], { keep_place: true });
    const swarm = b.doc.getObject(things.find((t: any) => t.name === 'Fireflies').id)!;
    const lamps = (swarm.swarm as { lights: string[] }).lights;
    expect(lamps).toHaveLength(2);
    for (const id of lamps) expect(b.doc.getObject(id)!.type).toBe('LIGHT');
    const crowd = crowdOf(b.doc.getObject(things.find((t: any) => t.name === 'Crows').id)!)!;
    expect(crowd.bodies.length).toBeGreaterThan(0);
    for (const id of crowd.bodies) expect(b.doc.getObject(id)!.crowd).toBeTruthy();
    expect(b.doc.listObjects().length).toBe(a.doc.listObjects().length);
  }, 60_000);

  it('a light rig without the figure it was made for', () => {
    const a = filmEditor();
    a.ok('desk.actor_add', { kind: 'adult', name: 'Ann', location: [0, 0, 0] });
    a.ok('light_rig.add', { rig: 'THREE_POINT', subject: 'Ann', name: 'Portrait' });
    const listed = a.ok('library.things').things.map((t: any) => `${t.kind}:${t.name}`);
    expect(listed).toEqual(['CHARACTER:Ann', 'LIGHT:Portrait']);
    const b = filmEditor();
    const [t] = append(a, b, ['Portrait'], { at: [5, 0, 1.6] }).things;
    const lamps = b.doc.listObjects().filter((o) => o.parent === t.id);
    expect(lamps.length).toBeGreaterThan(2);
    const rig = JSON.parse(String(b.doc.getObject(t.id)!.custom_props.light_rig));
    expect(rig).toMatchObject({ subjects: [], scenes: [], shots: [] });
    // a lamp for Ann alone lights who stands there now
    for (const l of lamps) expect(b.doc.getLight(l.data!)!.only ?? []).toEqual([]);
    expect(names(b)).not.toContain('Ann');
  });

  it('what modifiers need, helpers a constraint aims at, but nobody it only looked at', () => {
    const a = filmEditor();
    const hull = box(a, 'Hull', [0, 0, 1], [1, 1, 1]);
    const cutter = box(a, 'Cutter', [0.5, 0, 1], [0.4, 0.4, 0.4]);
    a.ok('desk.actor_add', { kind: 'adult', name: 'Ann', location: [4, 0, 0] });
    const aim = a.doc.addObject({ type: 'EMPTY', name: 'Aim', location: [0, -5, 1] });
    a.doc.updateObject(hull, {
      modifiers: [
        {
          id: 'm1',
          name: 'Cut',
          type: 'BOOLEAN',
          show_viewport: true,
          show_render: true,
          show_in_editmode: true,
          show_expanded: true,
          params: { operation: 'DIFFERENCE', object: cutter },
        },
      ],
      constraints: [
        { id: 'c1', name: 'Aim', type: 'TRACK_TO', target: aim, influence: 1, enabled: true, params: {} },
        {
          id: 'c2',
          name: 'Look',
          type: 'TRACK_TO',
          target: idOf(a.doc, 'Ann'),
          influence: 1,
          enabled: true,
          params: {},
        },
      ] as never,
    });
    const b = filmEditor();
    const [t] = append(a, b, ['Hull']).things;
    expect(names(b)).toEqual(['Aim', 'Cutter', 'Hull']);
    const o = b.doc.getObject(t.id)!;
    expect(b.doc.getObject(String(o.modifiers[0].params.object))!.name).toBe('Cutter');
    expect(o.constraints.map((c) => c.name)).toEqual(['Aim']);
    expect(b.doc.getObject(o.constraints[0].target!)!.name).toBe('Aim');
  });

  it('a thing that hung from another keeps its size and turn', () => {
    const a = filmEditor();
    const table = box(a, 'Table', [2, 0, 0], [2, 2, 2]);
    a.doc.updateObject(table, { rotation_euler: [0, 0, Math.PI / 2] });
    box(a, 'Cup', [0, 0, 0.6], [0.1, 0.1, 0.1], table);
    expect(a.ok('library.things').things.map((t: any) => t.name)).toEqual(['Table']);
    const b = filmEditor();
    const [t] = append(a, b, ['Cup'], { at: [0, 0, 0] }).things;
    const o = b.doc.getObject(t.id)!;
    expect(o.parent).toBeNull();
    o.scale.forEach((s) => expect(s).toBeCloseTo(0.2, 9));
    expect(o.rotation_euler[2]).toBeCloseTo(Math.PI / 2, 9);
    expect(o.location[2]).toBeCloseTo(0.1, 9);
  });

  it('a painted thing with its strokes', () => {
    const a = filmEditor();
    const id = box(a, 'Mask', [0, 0, 0], [1, 1, 1]);
    a.ok('texture.paint_fill', { object: 'Mask', color: '#3355ff', size: 256 });
    a.ok('texture.paint_stroke', {
      object: 'Mask',
      color: '#ff0000',
      radius: 0.2,
      points: [{ co: [0, -0.5, 0] }, { co: [0.3, -0.5, 0.2] }],
    });
    const before = a.doc.getMeshPaint(a.doc.getObject(id)!.data!)!;
    expect(before.strokes.length).toBeGreaterThan(0);
    const b = filmEditor();
    const [t] = append(a, b, ['Mask']).things;
    const data = b.doc.getObject(t.id)!.data!;
    const paint = b.doc.getMeshPaint(data)!;
    expect(paint.record).toEqual(before.record);
    expect(paint.strokes).toEqual(before.strokes);
    // and somebody can go on painting it
    b.ok('texture.paint_stroke', {
      object: 'Mask',
      color: '#00ff00',
      radius: 0.1,
      points: [{ co: [0, -0.5, 0] }],
    });
    expect(b.doc.getMeshPaint(data)!.strokes.length).toBe(before.strokes.length + 1);
  });

  it('brings a recorded line as a sound, not as a take of whatever line stands there', () => {
    const a = filmEditor();
    a.ok('sound.generate', { generator: 'sfx.door', params: { action: 'SLAM' }, name: 'Hello 1' });
    const id = a.doc.listSounds()[0].id;
    a.doc.updateSound(id, { take: { scene: '1', line: 1, number: 1, from: 0, to: 0.2, said: [0, 0.2] } });
    const b = filmEditor();
    append(a, b, ['Hello 1']);
    expect(b.doc.listSounds().map((s) => [s.name, s.take])).toEqual([['Hello 1', undefined]]);
    expect(a.doc.listSounds()[0].take?.line).toBe(1);
  });

  it('pictures, clips and sounds once, however often they come', () => {
    const a = filmEditor();
    box(a, 'Crate', [0, 0, 0], [1, 1, 1]);
    const wood = a.doc.addMaterial({ name: 'Crate Wood' });
    a.doc.updateObject(idOf(a.doc, 'Crate'), { material_slots: [wood] });
    a.ok('texture.dress', { on: 'Crate', resolution: 256, materials: { 'Crate Wood': 'PLANKS' } });
    const ball = box(a, 'Ball', [0, 0, 0], [1, 1, 1]);
    key(a.doc, ball, 'location', 2, [
      [1, 0],
      [10, 1],
      [20, 0],
    ]);
    a.ok('action.create_from', { object: 'Ball', from: 1, to: 20, name: 'hop' });
    a.ok('sound.generate', { generator: 'sfx.door', params: { action: 'SLAM' }, name: 'Slam' });
    const b = filmEditor();
    append(a, b, ['Crate', 'CLIP:hop', 'Slam']);
    const pictures = b.doc.listImages().length;
    expect(pictures).toBeGreaterThan(0);
    const again = append(a, b, ['Crate', 'CLIP:hop', 'Slam']);
    expect(b.doc.listImages()).toHaveLength(pictures);
    expect(b.doc.listActions().map((c) => c.name)).toEqual(['hop']);
    expect(b.doc.listSounds().map((c) => c.name)).toEqual(['Slam']);
    expect(again.warnings.filter((w: string) => /in the project already/.test(w))).toHaveLength(2);
    // the surface is one of its own: changing the one does not change the other
    const crates = b.doc.listObjects().filter((o) => o.name.startsWith('Crate'));
    expect(crates).toHaveLength(2);
    expect(crates[0].material_slots[0]).not.toBe(crates[1].material_slots[0]);
  }, 60_000);

  it('the look of the film', () => {
    const a = filmEditor();
    a.ok('look.apply_preset', { preset: 'noir' });
    const b = filmEditor();
    expect(a.ok('library.things').things.at(-1)).toMatchObject({ kind: 'LOOK' });
    append(a, b, ['LOOK:Noir']);
    expect(b.doc.getFilm().look).toEqual(a.doc.getFilm().look);
  });

  it('a collection with everything in it', () => {
    const a = filmEditor();
    const band = a.doc.addCollection({ name: 'Band' });
    const drums = a.doc.addCollection({ name: 'Drums', parent: band });
    const one = box(a, 'Piano', [1, 0, 0.5], [1, 1, 1]);
    const two = box(a, 'Drum', [3, 0, 0.5], [1, 1, 1]);
    a.doc.updateObject(one, { collection: band });
    a.doc.updateObject(two, { collection: drums });
    const b = filmEditor();
    const [t] = append(a, b, ['Band'], { at: [0, 0, 0] }).things;
    expect(t).toMatchObject({ kind: 'COLLECTION', name: 'Band', objects: 2 });
    const piano = b.doc.getObject(idOf(b.doc, 'Piano'))!;
    const drum = b.doc.getObject(idOf(b.doc, 'Drum'))!;
    expect(piano.collection).toBe(t.id);
    expect(b.doc.getCollection(drum.collection)).toMatchObject({ name: 'Drums', parent: t.id });
    // they keep their places among each other, the middle of them where they were put
    expect(piano.location).toEqual([-1, 0, 0.5]);
    expect(drum.location).toEqual([1, 0, 0.5]);
  });

  it('knows again what it took before', () => {
    const a = filmEditor();
    box(a, 'Chair', [0, 0, 0.5], [1, 1, 1]);
    const b = filmEditor();
    append(a, b, ['Chair']);
    const c = filmEditor();
    append(b, c, ['Chair']);
    const ids = (e: FilmEditor) => originOf(e.doc.getObject(idOf(e.doc, 'Chair')))!.ids;
    expect(ids(c)).toEqual(ids(b));
  });
});
