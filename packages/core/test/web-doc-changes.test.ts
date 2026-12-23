import { describe, expect, it } from 'vitest';
import { SceneDoc, changesFilm, changesScene, defaultSceneInfo, setShots, type DocChanges } from '../src';

/*
 * What a change of the document concerns: the 3D scene, the film around it, or both. A change of the
 * film's words, sounds or strips must never count for the scene (the editor would draw it again), and
 * one that can be seen always must.
 */

/** What `edit` changes, by one listener call per transaction. */
function changesOf(doc: SceneDoc, edit: () => void): DocChanges {
  const seen: DocChanges[] = [];
  const off = doc.onChange((c) => seen.push(c));
  doc.transact(edit);
  off();
  expect(seen).toHaveLength(1);
  return seen[0];
}

function film() {
  const doc = SceneDoc.create();
  const strip = doc.addStrip({ type: 'TITLE', text: 'The Kite' });
  const sound = doc.addSound({ name: 'Wind' });
  const marker = doc.addMarker({ name: 'Beat', space: 'FILM', frame: 12 });
  const cube = doc.objectIds()[0];
  doc.setScript('INT. ATTIC - NIGHT\n');
  doc.updateFilm({ scenes: { '1': { ...defaultSceneInfo(), mood: 'quiet' } } });
  return { doc, strip, sound, marker, cube };
}

describe('what a change concerns', () => {
  const only = (edit: (f: ReturnType<typeof film>) => void) => {
    const f = film();
    const c = changesOf(f.doc, () => edit(f));
    return { scene: changesScene(c), film: changesFilm(c) };
  };

  it('leaves the 3D scene out of the film’s words, sounds, strips, notes and markers', () => {
    const filmOnly = { scene: false, film: true };
    expect(only(({ doc }) => doc.setScript('INT. ATTIC - NIGHT\n\nMIRA\nLook!\n'))).toEqual(filmOnly);
    expect(only(({ doc }) => doc.updateFilm({ title: 'The Kite', logline: 'A girl and the wind.' }))).toEqual(
      filmOnly,
    );
    expect(only(({ doc, strip }) => doc.updateStrip(strip, { text: 'THE KITE', frame_start: 24 }))).toEqual(
      filmOnly,
    );
    expect(only(({ doc }) => void doc.addStrip({ type: 'SOUND' }))).toEqual(filmOnly);
    expect(only(({ doc, strip }) => doc.removeStrip(strip))).toEqual(filmOnly);
    expect(only(({ doc, sound }) => doc.updateSound(sound, { name: 'Storm' }))).toEqual(filmOnly);
    expect(only(({ doc, marker }) => doc.updateMarker(marker, { frame: 24 }))).toEqual(filmOnly);
    expect(
      only(({ doc }) => doc.updateShotFilm('s1', { status: 'ANIMATION', gap: 12, notes: [], hold: 2 })),
    ).toEqual(filmOnly);
    // the words of a script scene, not its light
    expect(
      only(({ doc }) => {
        const { scenes } = doc.getFilm();
        doc.updateFilm({ scenes: { '1': { ...scenes['1'], mood: 'tense', notes: 'rain on the roof' } } });
      }),
    ).toEqual(filmOnly);
  });

  it('counts what a shot or a script scene shows of the 3D scene', () => {
    const both = { scene: true, film: true };
    expect(only(({ doc }) => doc.updateShotFilm('s1', { world: { strength: 0.2 } }))).toEqual(both);
    expect(only(({ doc }) => doc.updateShotFilm('s1', { status: 'FINAL', look: { exposure: 1 } }))).toEqual(
      both,
    );
    // a shot takes the light of the scene it belongs to
    expect(only(({ doc }) => doc.updateShotFilm('s1', { scene: '1' }))).toEqual(both);
    expect(only(({ doc }) => doc.updateFilm({ look: { ...doc.getFilm().look, contrast: 1.2 } }))).toEqual(
      both,
    );
    expect(only(({ doc }) => doc.updateFilm({ sets: ['c1'] }))).toEqual(both);
    expect(
      only(({ doc }) => {
        const { scenes } = doc.getFilm();
        doc.updateFilm({ scenes: { '1': { ...scenes['1'], world: { strength: 0.1 } } } });
      }),
    ).toEqual(both);
  });

  it('counts shots, frame rate and picture size for both, the scene’s things for the scene alone', () => {
    const both = { scene: true, film: true };
    expect(only(({ doc }) => void setShots(doc, [{ name: 'Wide', frame_start: 1, frame_end: 24 }]))).toEqual(
      both,
    );
    expect(only(({ doc }) => doc.updateScene({ fps: 25 }))).toEqual(both);
    expect(only(({ doc }) => doc.updateRender({ resolution_x: 1280 }))).toEqual(both);
    const scene = { scene: true, film: false };
    expect(only(({ doc, cube }) => doc.updateObject(cube, { location: [1, 2, 3] }))).toEqual(scene);
    expect(only(({ doc }) => doc.updateWorld({ strength: 2 }))).toEqual(scene);
    expect(only(({ doc }) => void doc.addAction({ name: 'Wave' }))).toEqual(scene);
    expect(only(({ doc }) => void doc.addMaterial({ name: 'Paint' }))).toEqual(scene);
  });

  it('counts a change of several things for all of them, and a new name of the project for none', () => {
    expect(
      only(({ doc, cube }) => {
        doc.setScript('');
        doc.updateObject(cube, { name: 'Box' });
      }),
    ).toEqual({ scene: true, film: true });
    expect(only(({ doc }) => doc.setName('Night Kite'))).toEqual({ scene: false, film: false });
  });

  it('says so for a change that comes from elsewhere too', () => {
    const { doc } = film();
    const other = SceneDoc.fromUpdate(doc.encodeState());
    other.setScript(`${other.getScript()}\nMIRA\nHold the string.\n`);
    const seen: DocChanges[] = [];
    doc.onChange((c) => seen.push(c));
    doc.applyUpdate(other.encodeState());
    expect(seen.map((c) => [c.local, changesScene(c), changesFilm(c)])).toEqual([[false, false, true]]);
    expect([...seen[0].fields.get('film')!]).toEqual(['script']);
  });
});
