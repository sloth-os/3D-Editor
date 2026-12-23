import { describe, expect, it } from 'vitest';
import { cutAt, filmBreakdown, getShots, sceneTimes, setShots, shotAt, type SceneTimes } from '../src';
import { yardFilm, type Yard } from './film-yard-fixture';

const SCRIPT = `EXT. YARD - DAY

ANNA walks to the gate.

She waits.

ANNA
Is anybody there?

Nobody comes. She sits down.

EXT. SEA - DAY

Waves.
`;
const times = (y: Yard, number = '1'): SceneTimes | null =>
  sceneTimes(
    y.doc,
    filmBreakdown(y.doc).scenes.find((s) => s.number === number)!,
  );

describe('when a scene happens what it tells', () => {
  it('is not known while it has no shots', () => {
    expect(times(yardFilm(SCRIPT))).toBeNull();
  });

  it('is what its shots were made from', () => {
    const y = yardFilm(SCRIPT);
    y.actor('Anna', 'child');
    y.ok('film.shots_from_script', { scene: '1' });
    const t = times(y)!;
    const shots = getShots(y.doc);
    expect([t.start, t.end]).toEqual([shots[0].frame_start, shots.at(-1)!.frame_end]);
    expect(t.beats).toHaveLength(4);
    expect(t.lines).toHaveLength(1);
    // in the order of the script, each in the frames of the scene
    const order = [t.beats[0], t.beats[1], t.lines[0], t.beats[2], t.beats[3]];
    for (const [i, x] of order.entries()) {
      expect(x.to).toBeGreaterThan(x.from);
      expect(x.from).toBeGreaterThanOrEqual(i ? order[i - 1].from : t.start);
      expect(x.to).toBeLessThanOrEqual(t.end + 1);
    }
    expect(t.lines[0].planned).toBe(true);
    // the other scene has none yet
    expect(times(y, '2')).toBeNull();
  });

  it('is spread over shots made by hand, a long sentence longer', () => {
    const y = yardFilm(SCRIPT);
    y.ok('desk.shot_add', { name: 'A', frame_start: 101, frame_end: 200 });
    y.ok('desk.shot_add', { name: 'B', frame_start: 201, frame_end: 300 });
    y.ok('film.shot', { shot: ['A', 'B'], scene: '1' });
    const t = times(y)!;
    expect([t.start, t.end]).toEqual([101, 300]);
    const order = [t.beats[0], t.beats[1], t.lines[0], t.beats[2], t.beats[3]];
    expect(order.every((x) => !x.planned)).toBe(true);
    expect(order[0].from).toBe(101);
    for (const [i, x] of order.entries()) if (i) expect(x.from).toBe(order[i - 1].to);
    expect(order.at(-1)!.to).toBeLessThanOrEqual(301);
    expect(t.beats[0].to - t.beats[0].from).toBeGreaterThan(t.beats[1].to - t.beats[1].from);
  });

  it('forgets a sentence that was reworded since', () => {
    const y = yardFilm(SCRIPT);
    y.actor('Anna', 'child');
    y.ok('film.shots_from_script', { scene: '1' });
    expect(times(y)!.beats[1].planned).toBe(true);
    y.ok('film.script_set', { text: SCRIPT.replace('She waits.', 'She counts to ten.') });
    const t = times(y)!;
    expect(t.beats[1].planned).toBe(false);
    expect(t.beats[0].planned).toBe(true);
    expect(t.beats[1].from).toBeGreaterThanOrEqual(t.beats[0].to);
    expect(t.beats[1].to).toBeLessThanOrEqual(t.lines[0].from);
  });

  it('knows its shots and cuts', () => {
    const y = yardFilm(SCRIPT);
    y.ok('desk.shot_add', { name: 'B', frame_start: 60, frame_end: 99 });
    y.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 50 });
    y.ok('film.shot', { shot: ['A', 'B'], scene: '1' });
    const t = times(y)!;
    expect(t.shots.map((s) => s.start)).toEqual([1, 60]);
    expect(shotAt(t, 50)?.start).toBe(1);
    expect(shotAt(t, 55)).toBeNull();
    expect(cutAt(t, 61)).toBe(true);
    expect(cutAt(t, 70)).toBe(false);
    setShots(
      y.doc,
      getShots(y.doc).map((s) => ({ ...s, enabled: false })),
    );
    expect(times(y)).toBeNull();
  });
});
