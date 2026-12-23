import { beforeAll, describe, expect, it } from 'vitest';
import {
  curveValue,
  DeskScene,
  filmBreakdown,
  filmTimeline,
  getShots,
  heardLines,
  lineSeconds,
  outdatedActing,
  sceneTimes,
  stripStart,
  VOICES,
  type SceneDoc,
} from '../src';
import { yardFilm, type Yard } from './film-yard-fixture';

/* Voices and people together: shots as long as what is said in them, mouths and hands that go with the sound. */

const SCRIPT =
  'EXT. YARD - DAY\n\nANNA (9) sits on the bench.\n\nBEN walks to the bench.\n\n' +
  'BEN\nWhat are you looking at, my dear?\n\n' +
  'ANNA\n(whispering)\nThe light. It is gone. It has never been gone before.\n\n' +
  'BEN\nNo.\n\n' +
  'EXT. YARD - NIGHT\n\nBen stands by the bench.\n\nBEN\nNo.\n';

let y: Yard;
let doc: SceneDoc;
interface Spoken {
  lines: {
    scene: string;
    line: number;
    strip: string;
    film_frame: number;
    frames: number;
    moved_by?: number;
  }[];
}
let spoken: Spoken;
const scenes = () => filmBreakdown(doc).scenes;

beforeAll(() => {
  y = yardFilm(SCRIPT);
  y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
  y.mark('Middle', [0, 0, 0]);
  y.ok('character.create', { preset: 'mila', name: 'Anna' });
  y.ok('character.create', { preset: 'ben', name: 'Ben' });
  y.ok('film.script_breakdown', { apply: true });
  y.ok('film.role', { name: 'BEN', voice: { rate: 110 } });
  y.ok('film.shots_from_script', {});
  doc = y.doc;
});

describe('voices of a scene that is acted', () => {
  it('give the script its time: what a voice needs for a line, slow or whispered', () => {
    const [first] = scenes();
    const { cast } = doc.getFilm();
    const voice = (name: string) => cast.find((r) => r.name === name)!.voice;
    for (const l of first.lines)
      expect(l.seconds).toBe(lineSeconds(voice(l.speaker), l.speaker, l.text, l.parenthetical));
    expect(lineSeconds(VOICES.MAN, 'BEN', first.lines[0].text)!).toBeLessThan(first.lines[0].seconds);
    // what no voice here can read is timed by its letters
    expect(lineSeconds(VOICES.MAN, 'BEN', '灯が消えた。')).toBeNull();
    expect(lineSeconds(VOICES.MAN, 'BEN', '…')).toBeNull();
  });

  it('are heard whole in the shots that have their lines', () => {
    spoken = y.ok('sound.speak_script', {}) as unknown as Spoken;
    expect(spoken.lines).toHaveLength(4);
    const film = filmTimeline(doc);
    for (const l of spoken.lines) {
      expect(l.moved_by, `line ${l.line} of scene ${l.scene}`).toBeUndefined();
      const with_ = film.shots.filter(
        (s) => s.film.scene === l.scene && s.film.plan?.lines.some((x) => x.line === l.line - 1),
      );
      const end = Math.max(...with_.map((s) => s.start + s.length));
      expect(l.film_frame + l.frames).toBeLessThanOrEqual(end + 1);
    }
  });

  it('are found where they are heard, each for its own scene', () => {
    const [first, second] = scenes();
    const film = filmTimeline(doc);
    const heard = heardLines(doc, first, film);
    expect([...heard.keys()]).toEqual([0, 1, 2]);
    // both scenes have a 'No.' of Ben's
    expect(heard.get(2)!.strip).toBe(spoken.lines[2].strip);
    expect(heardLines(doc, second, film).get(0)!.strip).toBe(spoken.lines[3].strip);
    const planned = sceneTimes(doc, first)!;
    for (const [line, h] of heard) expect(Math.abs(h.from - planned.lines[line].from)).toBeLessThanOrEqual(1);
    // nobody says it in the first scene any more: the other scene's is not taken for it
    const strip = doc.getStrip(spoken.lines[2].strip)!;
    doc.updateStrip(strip.id, { mute: true });
    expect([...heardLines(doc, first).keys()]).toEqual([0, 1]);
    doc.updateStrip(strip.id, { mute: false });
  });

  it('are what people move their mouths and hands to', () => {
    y.ok('film.perform', {});
    expect(outdatedActing(doc)).toEqual([]);
    const ben = y.id('Ben');
    const jaw = () => doc.listFCurves(ben).find((c) => /\["jaw"\]\.rotation/.test(c.path) && c.index === 0);
    const opens = (from: number, to: number): number => {
      const c = jaw()!;
      const at = Array.from({ length: to - from }, (_, i) => curveValue(c, from + i)!);
      return Math.max(...at) - Math.min(...at);
    };
    const [first] = scenes();
    const { from, to } = heardLines(doc, first).get(0)!;
    expect(opens(from, to)).toBeGreaterThan(0.05);

    // the line comes a second later: the acting is out of date, and goes by it when it is done again
    const strip = doc.getStrip(spoken.lines[0].strip)!;
    const late = doc.getScene().fps;
    doc.updateStrip(strip.id, { frame_start: strip.frame_start + late });
    expect(outdatedActing(doc)).toEqual(['1']);
    y.ok('film.perform', { scene: '1' });
    expect(outdatedActing(doc)).toEqual([]);
    expect(opens(from - 12, from + 6)).toBeLessThan(0.02);
    expect(opens(from + late, to + late)).toBeGreaterThan(0.05);
    doc.updateStrip(strip.id, { frame_start: stripStart(filmTimeline(doc), strip)! && strip.frame_start });
  });
});

describe('a child on a bench for grown-ups', () => {
  it('sits on it, though its feet hang', () => {
    const scene = new DeskScene(doc);
    const [s] = getShots(doc);
    const seat = scene.seat(y.id('Anna'), s.frame_start);
    expect(seat).not.toBeNull();
    expect(seat!.hips[2]).toBeGreaterThan(0.45);
    const { findings } = y.ok('film.check', {}) as unknown as {
      findings: { code: string; message: string }[];
    };
    expect(findings.filter((f) => f.code === 'stands_inside').map((f) => f.message)).toEqual([]);
  });
});
