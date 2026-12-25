import { describe, expect, it } from 'vitest';
import { createEditorState, createOperatorRegistry, type SceneDoc } from '@3d-editor/core';
import { queryArgs } from '../../src/api/film';
import { hearRequest, lookRequest } from '../../src/film/params';
import { exportScene } from '../helpers/video-fake-renderer';

/* What the arguments of the film tools and routes mean on a film (docs/mcp.md, "Film"). */

/** Two shots of 48 frames; the second plays in scene 2 and has a music strip over its second half. */
function film(): SceneDoc {
  const { doc } = exportScene({ shots: 2, frames: 48 });
  const reg = createOperatorRegistry();
  const ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'mcp', report() {} };
  const run = (id: string, params: object) => {
    const r = reg.run(ctx as never, id, params as never);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
  };
  run('film.shot', { shot: 'Wide', scene: '1' });
  run('film.shot', { shot: 'Shot 2', scene: '2' });
  run('sound.place', {
    generator: 'ambience.wind',
    name: 'Wind',
    bus: 'AMBIENCE',
    frame: 60,
    length: 24,
  });
  return doc;
}

describe('times', () => {
  it('are film frames, seconds, minutes or a timecode', () => {
    const doc = film();
    const frames = (list: (number | string)[]) => lookRequest(doc, { frames: list }).frames;
    expect(frames([7, '2', '1.5', '1.5 s', '0:02', '00:00:01:12'])).toEqual([7, 48, 36, 36, 48, 36]);
  });

  it('that are none are refused with what is one', () => {
    expect(() => lookRequest(film(), { frames: ['soon'] })).toThrow(
      /frames: 'soon' is no time\. Give a film frame, or a time as text: '12\.5'/,
    );
    expect(() => hearRequest(film(), { from: 'x' })).toThrow(/from: 'x' is no time/);
  });
});

describe('the pictures a call means', () => {
  it('are those of a stretch when it has a beginning or an end', () => {
    const doc = film();
    expect(lookRequest(doc, {}).range).toBeUndefined();
    expect(lookRequest(doc, { from: '1', every: 6 }).range).toEqual({ from: 24, to: 95, every: 6 });
    expect(lookRequest(doc, { to: 30 }).range).toEqual({ from: 0, to: 30, every: undefined });
  });

  it('leave titles out with titles: false', () => {
    expect(lookRequest(film(), { titles: false, contact_sheet: false })).toMatchObject({
      strips: false,
      sheet: false,
    });
  });
});

describe('the sound a call means', () => {
  it('is a stretch, a scene, shots or a strip with its bus', () => {
    const doc = film();
    expect(hearRequest(doc, {})).toMatchObject({ from: undefined, to: undefined });
    expect(hearRequest(doc, { from: '0:01', to: 72 })).toMatchObject({ from: 24, to: 72 });
    expect(hearRequest(doc, { scene: '2' })).toMatchObject({ from: 48, to: 96 });
    expect(hearRequest(doc, { shots: ['Wide'] })).toMatchObject({ from: 0, to: 48 });
    expect(hearRequest(doc, { strip: 'Wind' })).toMatchObject({ from: 60, to: 84, buses: ['AMBIENCE'] });
    // other buses at the same time, when they are named
    expect(hearRequest(doc, { strip: 'Wind', buses: ['MUSIC'] }).buses).toEqual(['MUSIC']);
  });

  it('is one of them only, and there', () => {
    const doc = film();
    expect(() => hearRequest(doc, { scene: '1', shots: ['Wide'] })).toThrow(/Give one of/);
    expect(() => hearRequest(doc, { scene: '9' })).toThrow('The film has no shot of scene 9.');
    expect(() => hearRequest(doc, { shots: ['A', 'B'] })).toThrow('The film has no shot A, no shot B.');
    expect(() => hearRequest(doc, { strip: 'Rain' })).toThrow(/no strip 'Rain'/);
  });
});

describe('a query string', () => {
  it('becomes the arguments of the tool', () => {
    expect(
      queryArgs({
        scenes: '1, 2,,3',
        shots: ['1-010', '1-020'],
        frames: '12,0:12.5',
        from: '40',
        to: '1:04.5',
        per_shot: '3',
        grey: 'true',
        titles: 'false',
        quality: 'draft',
        step: 'music',
      }),
    ).toEqual({
      scenes: ['1', '2', '3'],
      shots: ['1-010', '1-020'],
      frames: [12, '0:12.5'],
      from: 40,
      to: '1:04.5',
      per_shot: 3,
      grey: true,
      titles: false,
      quality: 'draft',
      step: 'music',
    });
  });

  it('keeps what is no number as it is, for the check to refuse, and the last of two values', () => {
    expect(queryArgs({ width: '', limit: 'many', scene: ['1', '2'] })).toEqual({
      width: '',
      limit: NaN,
      scene: '2',
    });
    expect(queryArgs(undefined)).toEqual({});
  });
});
