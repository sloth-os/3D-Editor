import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  faceEvents,
  filmChecks,
  filmTimeline,
  FrameState,
  getShots,
  outdatedActing,
  outdatedStagings,
  SceneDoc,
  placedByProgram,
  shotStillness,
  emitterSettingsOf,
  type ShotData,
} from '../src';
import { filmEditor, undoManager, type FilmEditor } from './film-script-fixture';
import { yardFilm } from './film-yard-fixture';

/* film.shot_time: what comes after a shot that gets longer or shorter stays as it was, only later or earlier. */

const SCRIPT = `EXT. YARD - DAY

ANNA stands by the gate. BEN sits on the bench.

ANNA
Is it far to the lighthouse?

Anna walks to Ben.

BEN
Not when you know the way.

Ben stands up.

EXT. YARD - NIGHT

Anna waves.

ANNA
There it is!
`;

function film(): SceneDoc {
  const y = yardFilm(SCRIPT, ['1', '2']);
  y.box('Gate', [6, 5, 1], [2, 0.2, 2]);
  y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
  y.mark('Gate', [6, 3.8, 0]);
  y.mark('Middle', [0, 0, 0]);
  y.ok('character.create', { name: 'Anna', preset: 'mila' });
  y.ok('character.create', { name: 'Ben', preset: 'ben' });
  y.ok('film.shots_from_script', {});
  y.ok('sound.speak_script', {});
  y.ok('film.perform', {});
  y.ok('fx.add', { preset: 'poof', location: [2, 0, 0], frame: getShots(y.doc).at(-1)!.frame_start + 5 });
  y.ok('film.marker_set', { name: 'Turn', space: 'SCENE', frame: getShots(y.doc).at(-1)!.frame_start });
  return y.doc;
}
/** What the edit may touch, as text. */
const snapshot = (doc: SceneDoc): string =>
  JSON.stringify([
    doc.listFCurves(),
    doc.listObjects(),
    getShots(doc),
    getShots(doc).map((s) => doc.getShotFilm(s.id)),
    doc.listStrips(),
    doc.listMarkers(),
    doc.getFilm(),
  ]);
const shots = (doc: SceneDoc): ShotData[] => getShots(doc);

/** Where everybody's bones are at a frame, and the camera. */
function pose(doc: SceneDoc, frame: number, camera: string | null): number[] {
  const s = new FrameState(doc, frame);
  const out: number[] = [];
  for (const o of doc.listObjects()) {
    if (o.type === 'ARMATURE')
      for (const b of ['head', 'hand.L', 'foot.R', 'hips']) out.push(...s.boneMatrix(o.id, b)!.matrix);
    if (o.id === camera) out.push(...(s.world(o.id) ?? []));
  }
  return out.map((v) => Math.round(v * 1e3) / 1e3);
}
const far = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

describe('film.shot_time', () => {
  let y: FilmEditor;
  let whole: Uint8Array;
  beforeAll(() => {
    whole = film().encodeState();
  });
  beforeEach(() => {
    y = filmEditor(SceneDoc.fromUpdate(whole));
  });

  it('leaves everything after the shot as it was, only later', () => {
    const { doc } = y;
    const list = shots(doc);
    const k = 1;
    const later = list.slice(k + 1);
    const at = later.map((s) => [s.frame_start, Math.round((s.frame_start + s.frame_end) / 2), s.frame_end]);
    const was = later.map((s, i) => at[i].map((f) => pose(doc, f, s.camera)));
    const early = pose(doc, list[0].frame_end, list[0].camera);
    const strips = doc.listStrips().map((s) => ({ id: s.id, shot: s.shot, at: s.frame_start }));
    const burst = () =>
      doc
        .listObjects()
        .flatMap((o) =>
          (o.particle_systems ?? []).flatMap((p) =>
            p.type ? emitterSettingsOf(p).settings.bursts.map((b) => b.frame) : [],
          ),
        );
    const bursts = burst();
    expect(bursts.length).toBeGreaterThan(0);
    const undo = undoManager(doc);
    const text = snapshot(doc);

    const r = y.ok('film.shot_time', { shot: list[k].name, by: 1.5 });
    expect(r.seconds).toBeCloseTo(r.was_seconds + 1.5, 2);
    const now = shots(doc);
    expect(now.slice(k + 1).map((s) => s.frame_start)).toEqual(later.map((s) => s.frame_start + 36));
    // somebody who idles longer breathes in another rhythm
    expect(far(pose(doc, now[0].frame_end, now[0].camera), early)).toBeLessThan(0.05);
    later.forEach((s, i) =>
      at[i].forEach((f, j) => expect(far(pose(doc, f + 36, s.camera), was[i][j])).toBeLessThan(0.05)),
    );
    // lines tied to later shots go with them; burst and marker too
    for (const s of strips)
      if (later.some((x) => x.id === s.shot)) expect(doc.getStrip(s.id)!.frame_start).toBe(s.at);
    expect(burst()).toEqual(bursts.map((f) => f + 36));
    expect(doc.listMarkers()[0].frame).toBe(now.at(-1)!.frame_start);
    // the program's own work is still its own, and up to date
    expect(outdatedActing(doc)).toEqual([]);
    expect(outdatedStagings(doc)).toEqual([]);
    expect(now.filter((s) => s.camera && !placedByProgram(doc, s)).map((s) => s.name)).toEqual([]);

    undo.undo();
    expect(snapshot(doc)).toEqual(text);
  });

  it('has people idle and swing in later scenes just as before', () => {
    const { doc } = y;
    const stale = () => filmChecks(doc).filter((f) => f.code === 'swing_outdated').length;
    expect(doc.listActions().filter((a) => a.follow?.scene === '2').length).toBeGreaterThan(0);
    expect(stale()).toBe(0);
    const of2 = () => shots(doc).filter((s) => doc.getShotFilm(s.id).scene === '2');
    const poses = () => of2().map((s) => pose(doc, s.frame_start + 20, s.camera));
    const was = poses();
    y.ok('film.shot_time', { shot: shots(doc)[1].name, by: 1.5 });
    poses().forEach((p, i) => expect(far(p, was[i])).toBeLessThan(0.0015));
    const scenes = filmChecks(doc).filter((f) => f.code === 'swing_outdated' && !/scene 1 /.test(f.message));
    expect(scenes).toEqual([]);
  });

  it('keeps the mouth on its line when the time goes in before it', () => {
    const { doc } = y;
    const speaking = () =>
      doc
        .listObjects()
        .flatMap((o) =>
          faceEvents(o).flatMap((e) => (e.type === 'speech' ? [[e.sound, e.frame] as const] : [])),
        );
    const heard = () => {
      const f = filmTimeline(doc);
      return new Map(
        doc.listStrips().flatMap((s) => {
          const own = f.shots.find((x) => x.shot.id === s.shot);
          return s.sound && own ? [[s.sound, own.shot.frame_start + s.frame_start] as const] : [];
        }),
      );
    };
    const apart = () => speaking().map(([sound, frame]) => frame - heard().get(sound!)!);
    const was = apart();
    expect(was.length).toBe(3);
    y.ok('film.shot_time', { shot: shots(doc)[0].name, by: 0.7 });
    for (const s of shots(doc).slice(0, 4)) {
      const still = shotStillness(doc, s);
      if (still.lines.length && s.frame_end - s.frame_start > 30)
        y.ok('film.shot_time', { shot: s.name, by: 0.4 });
    }
    expect(apart()).toEqual(was);
  });

  it('takes time from the holds and never from a line', () => {
    const { doc } = y;
    const line = shots(doc).find((s) => doc.getShotFilm(s.id).plan!.lines.length)!;
    const said = doc.listStrips().filter((s) => s.bus === 'DIALOGUE' && s.sound).length;
    const r = y.ok('film.shot_time', { shot: line.name, seconds: 0.3 });
    expect(r.seconds).toBeGreaterThan(0.8);
    expect(y.reports.join()).toMatch(/lines and movement/);
    expect(doc.listStrips().filter((s) => s.bus === 'DIALOGUE' && s.sound).length).toBe(said);
    expect(outdatedActing(doc)).toEqual([]);
  });

  it('leaves what comes after a shorter shot as it was, only earlier', () => {
    const { doc } = y;
    const list = shots(doc);
    const last = list.at(-1)!;
    const frames = [last.frame_start, last.frame_end];
    const was = frames.map((f) => pose(doc, f, last.camera));
    y.ok('film.shot_time', { shot: list[0].name, by: -0.5 });
    const by = last.frame_start - shots(doc).at(-1)!.frame_start;
    expect(by).toBeGreaterThan(0);
    frames.forEach((f, i) => expect(far(pose(doc, f - by, last.camera), was[i])).toBeLessThan(0.05));
    expect(outdatedActing(doc)).toEqual([]);
  });

  it('gives a whole scene another length', () => {
    const { doc } = y;
    const of = (n: string) =>
      filmTimeline(doc)
        .shots.filter((s) => s.film.scene === n)
        .reduce((v, s) => v + s.length, 0);
    const [one, two] = [of('1'), of('2')];
    y.ok('film.shot_time', { scene: 1, by: 3 });
    expect(Math.abs(of('1') - one - 72)).toBeLessThan(2);
    expect(of('2')).toBe(two);
    y.ok('film.shot_time', { scene: 1, seconds: (of('1') - 48) / 24 });
    expect(of('1')).toBeLessThan(one + 72);
  });

  it('refuses with what to do instead', () => {
    const name = shots(y.doc)[0].name;
    expect(y.no('film.shot_time', { shot: name })).toMatch(/seconds or by/);
    expect(y.no('film.shot_time', { shot: 'nope', by: 1 })).toMatch(/not found/);
    expect(y.no('film.shot_time', { scene: 9, by: 1 })).toMatch(/no shots/);
  });
});
