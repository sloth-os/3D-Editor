import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  createOperatorRegistry,
  createEditorState,
  defaultFilmSettings,
  defaultMaterial,
  projectObjects,
  storedImageBytes,
  type OperatorContext,
  type SceneSnapshot,
} from '../src';

const copy = (doc: SceneDoc) => {
  const y = new Y.Doc();
  Y.applyUpdate(y, Y.encodeStateAsUpdate(doc.ydoc));
  return new SceneDoc(y);
};
const sync = (a: SceneDoc, b: SceneDoc) => {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)));
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)));
};

describe('the film in a document', () => {
  it('adds nothing to a project that has none', () => {
    const doc = SceneDoc.create();
    const before = Y.encodeStateAsUpdate(doc.ydoc);
    doc.sharedTypes();
    doc.getFilm();
    doc.getScript();
    doc.getShotFilm('nothing');
    doc.listStrips();
    expect(Y.encodeStateAsUpdate(doc.ydoc)).toEqual(before);
    const snap = doc.toSnapshot();
    for (const k of ['film', 'script', 'sounds', 'fonts', 'strips', 'actions', 'markers', 'shot_film'])
      expect(snap).not.toHaveProperty(k);
  });

  it('reads settings with the defaults of what is not stored, inside look, mix, cast and scenes too', () => {
    const doc = SceneDoc.create();
    expect(doc.getFilm()).toEqual(defaultFilmSettings());
    doc.updateFilm({
      title: 'The Lighthouse Mouse',
      look: { bloom: 0.4 } as never,
      mix: { duck_db: 3, gain_db: { MUSIC: -20 } } as never,
      cast: [{ name: 'PIP', voice: { pitch: 300 } }] as never,
      scenes: { '1': { mood: 'calm' } } as never,
    });
    const f = doc.getFilm();
    expect(f.title).toBe('The Lighthouse Mouse');
    expect(f.look).toMatchObject({ bloom: 0.4, contrast: 1, gamma: [1, 1, 1] });
    expect(f.mix).toMatchObject({ duck_db: 3, loudness: -16, gain_db: { MUSIC: -20, DIALOGUE: 0 } });
    expect(f.cast[0]).toMatchObject({ name: 'PIP', actor: null, voice: { pitch: 300, style: 'SPEECH' } });
    expect(f.scenes['1']).toMatchObject({ mood: 'calm', set: null, lights: {} });
  });

  it('writes only the changed part of the script, so edits of different places merge', () => {
    const a = SceneDoc.create();
    a.setScript('INT. MILL - DAY\n\nPIP\nHello.\n\nEXT. SEA - NIGHT\n\nWaves 🌊.\n');
    const b = copy(a);
    a.setScript(a.getScript().replace('Hello.', 'Good morning.'));
    b.setScript(b.getScript().replace('Waves 🌊', 'Tall waves 🌊🌊'));
    sync(a, b);
    expect(a.getScript()).toBe(
      'INT. MILL - DAY\n\nPIP\nGood morning.\n\nEXT. SEA - NIGHT\n\nTall waves 🌊🌊.\n',
    );
    expect(b.getScript()).toBe(a.getScript());
    // never half of a surrogate pair
    a.setScript('x🌊');
    a.setScript('x🌕');
    expect(a.getScript()).toBe('x🌕');
    a.setScript('');
    expect(a.getScript()).toBe('');
  });

  it('keeps both changes when two people change different things of a shot that had nothing', () => {
    const a = SceneDoc.create();
    const b = copy(a);
    a.updateShotFilm('s1', { status: 'FINAL' });
    b.updateShotFilm('s1', { scene: '4', sets: ['mill'] });
    sync(a, b);
    for (const d of [a, b])
      expect(d.getShotFilm('s1')).toMatchObject({ status: 'FINAL', scene: '4', sets: ['mill'], look: null });
    expect(a.shotFilmIds()).toEqual(['s1']);
    a.removeShotFilm('s1');
    expect(a.shotFilmIds()).toEqual([]);
    expect(a.getShotFilm('s1').status).toBe('PLANNED');
  });

  it('stores sounds, strips, clips and markers, with unique names, and what refers to a removed one goes', () => {
    const doc = SceneDoc.create();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const s = doc.addSound({ name: 'Door', mime: 'audio/wav', duration: 1.5 }, bytes);
    const s2 = doc.addSound({
      name: 'Door',
      source: 'RECIPE',
      recipe: { generator: 'sfx.door', params: {}, seed: 1 },
    });
    expect(doc.getSound(s)).toMatchObject({ name: 'Door', duration: 1.5, sample_rate: 48000 });
    expect(doc.getSound(s)).not.toHaveProperty('data');
    expect(doc.getSoundBytes(s)).toEqual(bytes);
    expect(doc.getSoundBytes(s2)).toBeNull();
    expect(doc.getSound(s2)!.name).toBe('Door.001');
    const strip = doc.addStrip({ type: 'SOUND', sound: s, channel: 2 });
    const title = doc.addStrip({ type: 'TITLE', text: 'The End', style: { size: 0.2 } as never });
    expect(doc.getStrip(title)!.style).toMatchObject({ size: 0.2, animation: 'FADE', align: 'CENTER' });
    expect(doc.listStrips().map((x) => x.id)).toEqual([title, strip]);
    doc.removeSound(s);
    expect(doc.getStrip(strip)).toBeNull();
    const act = doc.addAction({ name: 'Wave' });
    const o = doc.listObjects()[0].id;
    doc.updateObject(o, {
      nla_tracks: [
        { id: 't', name: 'Track', mute: false, solo: false, strips: [{ id: 'x', action: act } as never] },
      ],
    });
    doc.removeAction(act);
    expect(doc.getObject(o)!.nla_tracks![0].strips).toEqual([]);
    const m1 = doc.addMarker({ name: 'Beat', frame: 40, space: 'FILM' });
    doc.addMarker({ name: 'Start', frame: 3 });
    expect(doc.listMarkers().map((m) => m.name)).toEqual(['Start', 'Beat']);
    expect(doc.listMarkers('FILM').map((m) => m.id)).toEqual([m1]);
  });

  it('stores fonts with their file, and titles that lose theirs keep standing', () => {
    const doc = SceneDoc.create();
    const id = doc.addFont(
      { family: 'Harbour', style: 'Bold', credit: 'A. Nyone, OFL' },
      new Uint8Array([0, 1, 0, 0]),
    );
    expect(doc.getFont(id)).toEqual({
      id,
      name: 'Harbour',
      family: 'Harbour',
      style: 'Bold',
      mime: '',
      credit: 'A. Nyone, OFL',
    });
    expect(doc.getFontBytes(id)).toEqual(new Uint8Array([0, 1, 0, 0]));
    doc.updateFont(id, { name: 'Harbour Bold' });
    expect(doc.listFonts().map((f) => f.name)).toEqual(['Harbour Bold']);
    const title = doc.addStrip({ type: 'TITLE', style: { font: id } as never });
    doc.removeFont(id);
    expect([doc.getFont(id), doc.getFontBytes(id), doc.listFonts()]).toEqual([null, null, []]);
    expect(doc.getStrip(title)!.style!.font).toBe(id);
  });

  it('removes optional fields, so that they read as absent', () => {
    const doc = SceneDoc.create();
    const o = doc.listObjects()[0].id;
    doc.updateObject(o, { anim_step: 2, nla_tracks: [] });
    doc.updateObject(o, { anim_step: undefined });
    expect(doc.getObject(o)!.anim_step).toBe(2);
    let changes = 0;
    doc.onChange(() => changes++);
    doc.clearFields('objects', o, ['anim_step', 'nla_tracks', 'name', 'id']);
    expect(changes).toBe(1);
    expect(doc.getObject(o)).not.toHaveProperty('anim_step');
    expect(doc.getObject(o)).not.toHaveProperty('nla_tracks');
    expect(doc.getObject(o)!.name).toBeTruthy();
    doc.clearFields('objects', o, ['anim_step']);
    expect(changes).toBe(1);
    expect(() => doc.clearFields('objects', 'nobody', ['anim_step'])).toThrow(/not found/);
    doc.updateRender({ use_motion_blur: true });
    doc.clearSettings('render', ['use_motion_blur']);
    expect(doc.getRender()).not.toHaveProperty('use_motion_blur');
  });

  it('comes back from a snapshot as it was, through JSON', () => {
    const doc = SceneDoc.create();
    doc.addFont({ family: 'Harbour' }, new Uint8Array([0, 1, 0, 0]), 'fnt');
    doc.updateFilm({ title: 'T', sets: ['c1'] });
    doc.setScript('EXT. HILL - DAWN\n');
    doc.addSound({ name: 'Hum', mime: 'audio/wav' }, new Uint8Array([9, 8, 7]), 'snd');
    doc.addStrip({ type: 'SOUND', sound: 'snd' }, 'st');
    doc.addAction(
      {
        name: 'Nod',
        channels: [
          {
            target: 'OBJECT',
            path: 'location',
            index: 2,
            keyframes: [],
            samples: 'AACAPw==',
            extrapolation: 'CONSTANT',
          },
        ],
      },
      'act',
    );
    doc.addMarker({ name: 'M' }, 'mk');
    doc.updateShotFilm('shot', { status: 'LIGHTING', look: { exposure: 1 } });
    const back = SceneDoc.fromSnapshot(JSON.parse(JSON.stringify(doc.toSnapshot())) as SceneSnapshot);
    expect(back.toSnapshot()).toEqual(doc.toSnapshot());
    expect(back.getSoundBytes('snd')).toEqual(new Uint8Array([9, 8, 7]));
    expect(back.getFontBytes('fnt')).toEqual(new Uint8Array([0, 1, 0, 0]));
  });

  it('tells listeners of every change, and undo takes it back', () => {
    const doc = SceneDoc.create();
    const seen: string[] = [];
    doc.onChange((c) => {
      for (const k of c.settings) seen.push(k);
      for (const k of c.changed.keys()) seen.push(k);
    });
    const undo = new Y.UndoManager(doc.sharedTypes(), {
      captureTimeout: 0,
      trackedOrigins: new Set([doc.origin]),
    });
    doc.setScript('INT. X - DAY\n');
    doc.updateShotFilm('a', { status: 'FINAL' });
    doc.addStrip({ type: 'COLOR' }, 'c');
    expect(seen).toEqual(expect.arrayContaining(['film', 'shot_film', 'strips']));
    undo.undo();
    expect(doc.getStrip('c')).toBeNull();
    undo.undo();
    expect(doc.getShotFilm('a').status).toBe('PLANNED');
    undo.undo();
    expect(doc.getScript()).toBe('');
  });

  it('counts its datablocks and sound files in what a project keeps', () => {
    const doc = SceneDoc.create();
    const before = projectObjects(doc).bytes;
    doc.addSound({ name: 'A' }, new Uint8Array(30_000));
    doc.addFont({ family: 'B' }, new Uint8Array(20_000));
    expect(storedImageBytes(doc)).toBe(50_000);
    doc.addStrip({ type: 'SOUND' });
    const after = projectObjects(doc).bytes;
    expect(after - before).toBeGreaterThan(50_000 + 15_000);
    expect(after - before).toBeLessThan(50_000 + 25_000);
  });

  it('leaves the operators and the other datablocks as they were', () => {
    const doc = SceneDoc.create();
    const id = doc.addMaterial({ ...defaultMaterial('m', 'Red') });
    const ctx: OperatorContext = {
      doc,
      state: createEditorState(),
      origin: 'test',
      source: 'test',
      report: () => {},
    };
    const res = createOperatorRegistry().run(ctx, 'material.update', { material: id, roughness: 0.2 });
    expect(res.ok, res.error).toBe(true);
    expect(doc.getMaterial(id)!.roughness).toBe(0.2);
  });
});
