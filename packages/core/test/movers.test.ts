import { beforeEach, describe, expect, it } from 'vitest';
import { SceneEvaluator, type SceneDoc } from '../src';
import { renderItems } from '../src/eval/renderables';
import { movers } from '../src/render/movers';
import { filmEditor, type FilmEditor } from './film-script-fixture';

/*
 * What counts as moving while a shot runs (render/movers.ts). The sky's shade keeps what stands still from picture
 * to picture, and the key of a kept picture counts the answer.
 */

describe('what moves while a shot runs', () => {
  let e: FilmEditor;
  let doc: SceneDoc;
  const A = [1, 12] as const;
  const B = [13, 24] as const;

  beforeEach(() => {
    e = filmEditor();
    doc = e.doc;
  });

  const cube = (name: string): string => {
    const before = new Set(doc.listObjects().map((o) => o.id));
    e.ok('mesh.primitive_cube_add', { size: 1 });
    const id = doc.listObjects().find((o) => !before.has(o.id))!.id;
    doc.updateObject(id, { name });
    return id;
  };
  /** Names of the things that move between two frames, or at any time. */
  const moving = (span?: readonly [number, number]): string[] => {
    const moves = movers(doc, span);
    const scene = new SceneEvaluator(doc).evaluate(1, { forRender: true });
    return renderItems(scene, { forRender: true }).flatMap((o) => (moves(o) ? [o.data.name] : []));
  };
  const keys = (id: string, list: [number, number][], more: object = {}) =>
    doc.setFCurve({
      ...{ target_type: 'object', target_id: id, path: 'location', index: 0, mute: false },
      keyframes: list.map(([frame, value]) => ({ frame, value, interpolation: 'LINEAR' })),
      extrapolation: 'CONSTANT',
      ...more,
    } as never);

  it('is what is keyed between its first and its last frame', () => {
    const box = cube('Box');
    cube('Stone');
    expect(moving()).toEqual([]);
    keys(box, [
      [13, 0],
      [24, 2],
    ]);
    expect(moving(A)).toEqual([]);
    expect(moving(B)).toEqual(['Box']);
    expect(moving([20, 21])).toEqual(['Box']);
    expect(moving([24, 40])).toEqual([]);
    expect(moving()).toEqual(['Box']);
    // what runs on before its first key moves there too
    keys(
      box,
      [
        [13, 0],
        [24, 2],
      ],
      { extrapolation: 'LINEAR' },
    );
    expect(moving(A)).toEqual(['Box']);
  });

  it('is what goes away and comes back, and not what is keyed to stay', () => {
    const box = cube('Box');
    keys(box, [
      [1, 1],
      [5, 3],
      [12, 1],
    ]);
    expect(moving(A)).toEqual(['Box']);
    keys(box, [
      [1, 1],
      [5, 1],
      [12, 1],
    ]);
    expect(moving(A)).toEqual([]);
    // one short hop between the places a curve is looked at
    keys(box, [
      [1, 1],
      [500, 1],
      [501, 1.5],
      [502, 1],
      [1200, 1],
    ]);
    expect(moving([1, 1200])).toEqual(['Box']);
  });

  it('is what hangs from something that moves', () => {
    const cart = cube('Cart');
    const barrel = cube('Barrel');
    const lid = cube('Lid');
    doc.updateObject(barrel, { parent: cart });
    doc.updateObject(lid, { parent: barrel });
    expect(moving(A)).toEqual([]);
    keys(cart, [
      [1, 0],
      [12, 4],
    ]);
    expect(moving(A).sort()).toEqual(['Barrel', 'Cart', 'Lid']);
    // people breathe: what hangs from a bone is never still; without a parent the word means nothing
    doc.updateObject(lid, { parent: null, parent_type: 'BONE' });
    expect(moving(A).sort()).toEqual(['Barrel', 'Cart']);
    const rig = e.ok('object.armature_add', { name: 'Rig', bone_name: 'Hand' }).object as string;
    doc.updateObject(lid, { parent: rig, parent_type: 'BONE', parent_bone: 'Hand' });
    expect(moving(A)).toContain('Lid');
  });

  it('is what a clip plays on, while it plays', () => {
    const box = cube('Box');
    keys(box, [
      [1, 0],
      [10, 2],
    ]);
    e.ok('action.create_from', { object: 'Box', from: 1, to: 10, name: 'Slide' });
    doc
      .listFCurves(box)
      .forEach((c) => doc.removeFCurve([c.target_type, c.target_id, c.path, c.index].join(':')));
    const strip = {
      ...{ id: 'strip', name: 'Slide', action: doc.listActions()[0].id, frame_start: 14, frame_end: 20 },
      ...{ action_frame_start: 1, action_frame_end: 10, scale: 1, repeat: 1, use_reverse: false },
      ...{
        blend_type: 'REPLACE',
        influence: 1,
        blend_in: 0,
        blend_out: 0,
        extrapolation: 'HOLD',
        mute: false,
      },
    };
    const track = { id: 'track', name: 'Track', mute: false, solo: false, strips: [strip] };
    doc.updateObject(box, { nla_tracks: [track] } as never);
    expect(doc.listFCurves(box)).toEqual([]);
    expect(moving(A)).toEqual([]);
    expect(moving(B)).toEqual(['Box']);
    doc.updateObject(box, { nla_tracks: [{ ...track, mute: true }] } as never);
    expect(moving(B)).toEqual([]);
  });

  it('is what bends by itself', () => {
    const flag = cube('Flag');
    const wave = {
      id: 'wave',
      name: 'Wave',
      type: 'WAVE',
      show_viewport: true,
      show_render: true,
      params: {},
    };
    doc.updateObject(flag, { modifiers: [wave] } as never);
    expect(moving(A)).toEqual(['Flag']);
    const bevel = { ...wave, type: 'BEVEL' };
    doc.updateObject(flag, { modifiers: [bevel] } as never);
    expect(moving(A)).toEqual([]);
  });
});
