import { beforeAll, describe, expect, it } from 'vitest';
import {
  checkShots,
  DeskScene,
  FrameState,
  getShots,
  projectPoint,
  type SceneDoc,
  type ShotData,
  type Vec3,
} from '../src';
import { yardFilm, type Yard } from './film-yard-fixture';

/* Cameras of a scene whose people move: they are placed for the whole shot, not for where somebody stood before. */

const SCENE =
  'ANNA stands by the bench. BEN stands by the gate.\n\n' +
  'Ben walks over to the ball and picks it up.\n\n' +
  'BEN\nIs this one yours?\n\n' +
  'Anna turns round.\n\n' +
  'ANNA\nWhere did you find it? I have looked for it everywhere, all day long.\n\n' +
  'BEN\nRight here in the grass, next to the bench, where you must have lost it yesterday evening.\n\n' +
  'ANNA\nThank you, Ben. You are the best friend in the whole wide world.\n\n' +
  'Ben throws the ball to Anna. Anna catches the ball.\n\n' +
  'Anna runs to the gate.';

let y: Yard;
let doc: SceneDoc;
let shots: ShotData[];
let scene: DeskScene;
const plan = (s: ShotData) => doc.getShotFilm(s.id).plan!;
const showing = (words: string): ShotData => shots.find((s) => plan(s).text.includes(words))!;
const three = (s: ShotData): number[] => [
  s.frame_start,
  Math.round((s.frame_start + s.frame_end) / 2),
  s.frame_end,
];
/** Whether somebody's face is in the picture, and by how many degrees it looks past the lens. */
function face(s: ShotData, who: string, frame: number): { inside: boolean; off: number } {
  const id = y.id(who);
  const eyes = scene.subject(id, frame)!.eyes;
  const cam = scene.camera(s.camera!, frame)!;
  const p = projectPoint(cam, eyes);
  const m = new FrameState(doc, frame).boneMatrix(id, 'head')!.matrix;
  const looks = Math.atan2(m[8], -m[9]);
  const to = Math.atan2(cam.position[0] - eyes[0], -(cam.position[1] - eyes[1]));
  const off = Math.abs(Math.atan2(Math.sin(to - looks), Math.cos(to - looks)));
  return { inside: p.depth > 0 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1, off: (off * 180) / Math.PI };
}

beforeAll(() => {
  y = yardFilm(`EXT. YARD - DAY\n\n${SCENE}\n`);
  y.box('Gate', [6, 5, 1], [2, 0.2, 2]);
  y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
  y.box('Ball', [1.5, -1, 0.12], [0.24, 0.24, 0.24]);
  y.mark('Gate', [6, 3.8, 0]);
  y.mark('Middle', [0, 0, 0]);
  y.actor('Anna', 'woman');
  y.actor('Ben');
  y.ok('film.shots_from_script', { scene: '1' });
  y.ok('film.perform', {});
  doc = y.doc;
  shots = getShots(doc).filter((s) => s.camera);
  scene = new DeskScene(doc);
});

describe('cameras of a scene that is acted', () => {
  it('have whom they are about in the picture from the first frame to the last', () => {
    let seen = 0;
    for (const s of shots) {
      const p = plan(s);
      if (!p.who.length || ['POV', 'INSERT', 'ESTABLISH', 'OVER_SHOULDER'].includes(p.purpose)) continue;
      for (const f of three(s))
        expect(face(s, p.who[0] === 'ANNA' ? 'Anna' : 'Ben', f).inside, `${s.name} at ${f}`).toBe(true);
      seen++;
    }
    expect(seen).toBeGreaterThan(3);
    const found = checkShots(doc, { shots: shots.map((s) => s.id) }).issues.filter((i) =>
      /^(?:subject_blocked|absent_in_frame|camera_inside)$/.test(i.code),
    );
    expect(found).toEqual([]);
  });

  it('go with somebody who walks', () => {
    const walks = showing('walks over to the ball');
    const places = three(walks).map((f) => scene.camera(walks.camera!, f)!.position);
    const ben = three(walks).map((f) => scene.subject(y.id('Ben'), f)!.feet);
    const far = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    expect(far(ben[0], ben[2])).toBeGreaterThan(1);
    // as far from him all along, give or take
    const off = places.map((p, i) => far(p, ben[i]));
    if (far(places[0], places[2]) > 0.5) expect(Math.max(...off) / Math.min(...off)).toBeLessThan(1.6);
  });

  it('see the face of who speaks, also when they turned round just before', () => {
    let alone = 0;
    const seen = new Set<number>();
    for (const s of shots) {
      const p = plan(s);
      for (const l of p.lines) {
        // the picture may be of who listens
        if (!p.who.includes(l.speaker)) continue;
        const who = l.speaker === 'ANNA' ? 'Anna' : 'Ben';
        const { inside, off } = face(s, who, Math.min(s.frame_end, s.frame_start + l.frame + l.length / 2));
        expect(inside, `${who} in ${s.name}`).toBe(true);
        expect(off, `${who} in ${s.name}`).toBeLessThan(90);
        seen.add(l.line);
        if (p.who.length === 1) alone++;
      }
    }
    // every line is seen being said
    expect([...seen].sort()).toEqual([0, 1, 2, 3]);
    expect(alone).toBeGreaterThan(0);
  });

  it('show a throw from the side, with both in the picture all the time', () => {
    const throws = showing('throws the ball');
    expect([...plan(throws).who].sort()).toEqual(['ANNA', 'BEN']);
    for (const f of three(throws))
      for (const who of ['Anna', 'Ben']) expect(face(throws, who, f).inside, `${who} at ${f}`).toBe(true);
    const [a, b] = ['Anna', 'Ben'].map(
      (who) =>
        projectPoint(
          scene.camera(throws.camera!, throws.frame_start)!,
          scene.subject(y.id(who), throws.frame_start)!.eyes,
        ).x,
    );
    expect(Math.abs(a - b)).toBeGreaterThan(0.5);
  });
});
