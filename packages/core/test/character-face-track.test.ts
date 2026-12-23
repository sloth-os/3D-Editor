import { describe, expect, it } from 'vitest';
import {
  EXPRESSION_NAMES,
  FACE_CONTROLS,
  FACE_CONTROL_NAMES,
  bothSides,
  expressionValues,
  faceChannels,
  parseControl,
  visemeControls,
  type FaceValues,
} from '../src/character/face-controls';
import { FACE_KEYS } from '../src/character/face-keys';
import { LID_KEYS, LID_WIDE_KEYS, lidTurns } from '../src/character/face-skin';
import {
  BREATH,
  FaceTimeline,
  bakeFace,
  blinkAt,
  readFaceEvent,
  speechFrames,
  type FaceEvent,
  type IdleEvent,
  type SpeechEvent,
} from '../src/character/face-track';
import { characterSkeleton } from '../src/character/skeleton';
import { SPOKEN_TEXT_LIMIT, speechCues } from '../src/character/speech-text';
import { resolveCharacter } from '../src/character/spec';
import { VISEMES, type SpeechCue } from '../src/doc/film-types';

/*
 * What a face's events come to: controls over time and the keys of its curves, without a document.
 */

const face = characterSkeleton(resolveCharacter({ kind: 'adult' })).face;
const cue = (time: number, viseme: SpeechCue['viseme'], strength = 1): SpeechCue => ({
  time,
  viseme,
  strength,
});
const line = (cues: SpeechCue[], start = 0, end = 48): SpeechEvent => ({
  type: 'speech',
  frame: start,
  end: start + end,
  cues: speechFrames(cues, { start, fps: 24, lead: 0 }),
  brows: 1,
});
const joy: FaceEvent = { type: 'expression', frame: 10, name: 'joy', amount: 1, in: 6, hold: null, out: 10 };

describe('the controls of a face', () => {
  it('drive shape keys the head has and bones it has', () => {
    const keys = new Set([...FACE_KEYS, ...Object.values(LID_KEYS), ...Object.values(LID_WIDE_KEYS)]);
    const bones = new Set(characterSkeleton(resolveCharacter({})).extra.map((b) => b.name));
    for (const name of FACE_CONTROL_NAMES)
      for (const v of FACE_CONTROLS[name].min < 0 ? [1, -1] : [1]) {
        const ch = faceChannels(face, bothSides({ [name]: v }));
        expect(ch.size, name).toBeGreaterThan(0);
        for (const id of ch.keys())
          expect(id.includes(':') ? bones.has(id.split(':')[0]) : keys.has(id), `${name}: ${id}`).toBe(true);
      }
  });

  it('take one side over both', () => {
    const v = bothSides({ 'smile.L': 1, smile: 0.2, jawOpen: 3 });
    expect(v.get('smile.L')).toBe(1);
    expect(v.get('smile.R')).toBe(0.2);
    expect(v.get('jawOpen')).toBe(1);
    expect(parseControl('jawOpen.L')).toBeNull();
    expect(parseControl('toString')).toBeNull();
  });

  it('shut the eye from wherever the lids are', () => {
    const shut = lidTurns(face.lids).upper;
    const from: FaceValues[] = [{}, { lidDrop: 1 }, { wide: 1 }, { squint: 1 }];
    for (const over of from) {
      const ch = faceChannels(face, bothSides({ ...over, blink: 1 }));
      expect(ch.get('lid_upper.L:x'), JSON.stringify(over)).toBeGreaterThan(shut);
    }
    // opened lids never turn the other way round
    expect(faceChannels(face, bothSides({ wide: 1 })).get('lid_upper.L:x')).toBeLessThan(0);
  });

  it('give every expression a face of its own, and living ones two different halves', () => {
    const seen = new Set(EXPRESSION_NAMES.map((n) => JSON.stringify([...expressionValues(n)].sort())));
    expect(seen.size).toBe(EXPRESSION_NAMES.length);
    expect(EXPRESSION_NAMES.length).toBeGreaterThanOrEqual(24);
    const smug = expressionValues('smug');
    expect(smug.get('smile.L')).toBeGreaterThan(2 * smug.get('smile.R')!);
    expect(expressionValues('joy', 0.5).get('smile.L')).toBeCloseTo(
      expressionValues('joy').get('smile.L')! / 2,
    );
  });

  it('close the lips for m, b and p however soft they are said', () => {
    expect(visemeControls('MBP', 0.1).press).toBeGreaterThan(0.5);
    expect(visemeControls('MBP', 1).jawOpen).toBe(0);
    for (const v of VISEMES)
      for (const c of Object.keys(visemeControls(v))) expect(parseControl(c), `${v}: ${c}`).not.toBeNull();
  });
});

describe('expressions over time', () => {
  it('come in, overshoot a little, stay', () => {
    const t = new FaceTimeline([joy]);
    const at = (f: number) => t.at('smile.L', f);
    expect(at(9)).toBe(0);
    expect(at(17)).toBeGreaterThan(at(30));
    expect(at(30)).toBeCloseTo(0.92);
    expect(at(1000)).toBeCloseTo(0.92);
    // the brows are there before the mouth
    expect(t.at('browRaise.L', 13) / 0.4).toBeGreaterThan(at(13) / 0.92);
  });

  it('go back to rest after their hold, and give way to the next one from where they are', () => {
    const held = new FaceTimeline([{ ...joy, hold: 20 } as FaceEvent]);
    expect(held.at('smile.L', 34)).toBeCloseTo(0.92);
    expect(held.at('smile.L', 60)).toBe(0);
    const two = new FaceTimeline([joy, { ...joy, name: 'sad', frame: 13 } as FaceEvent]);
    expect(two.at('smile.L', 13)).toBeGreaterThan(0.1);
    expect(two.at('smile.L', 13)).toBeLessThan(0.92);
    expect(two.at('smile.L', 40)).toBe(0);
    expect(two.at('frown.L', 40)).toBeCloseTo(0.75);
  });

  it('are left by keys near their frame only, and end the keys', () => {
    const key: FaceEvent = { type: 'key', frame: 40, values: { smile: 0.1 }, blend: 4 };
    const t = new FaceTimeline([joy, key, { ...joy, name: 'neutral', frame: 80 } as FaceEvent]);
    expect(t.at('smile.L', 36)).toBeCloseTo(0.92);
    expect(t.at('smile.L', 40)).toBeCloseTo(0.1);
    expect(t.at('smile.L', 70)).toBeCloseTo(0.1);
    expect(t.at('smile.L', 90)).toBe(0);
  });

  it('do not depend on the order they were given in', () => {
    const events: FaceEvent[] = [joy, { ...joy, name: 'fear', frame: 50 } as FaceEvent, blinkAt(30, 24)];
    expect(bakeFace(face, events)).toEqual(bakeFace(face, [events[2], events[1], events[0]]));
  });
});

describe('blinks', () => {
  it('close fast, open slower, and leave no key where nothing happens', () => {
    const t = new FaceTimeline([blinkAt(20, 24)]);
    expect([17, 18, 20, 24, 25].map((f) => t.at('blink.L', f))).toEqual([0, 0, 1, 0, 0]);
    expect(t.at('blink.R', 22)).toBeCloseTo(0.5);
    const keys = bakeFace(face, [blinkAt(20, 24)]).get('lid_upper.L:x')!;
    expect(keys.map((k) => k.frame)).toEqual([18, 20, 22, 24]);
  });

  it('wink with one eye', () => {
    const t = new FaceTimeline([{ ...blinkAt(20, 24), side: 'L' }]);
    expect([t.at('blink.L', 20), t.at('blink.R', 20)]).toEqual([1, 0]);
  });
});

describe('speech', () => {
  it('keeps every closing of the lips, two frames from the next shape', () => {
    const cues = [
      cue(0, 'ETC'),
      cue(0.03, 'MBP'),
      cue(0.06, 'AI'),
      cue(0.3, 'ETC'),
      cue(0.33, 'O'),
      cue(0.6, 'MBP'),
    ];
    const out = speechFrames(cues, { start: 100, fps: 24, lead: 1.5 });
    const names = out.map(([, v]) => VISEMES[v]);
    expect(names.filter((n) => n === 'MBP')).toHaveLength(2);
    expect(names).toContain('O');
    for (let i = 1; i < out.length; i++) expect(out[i][0] - out[i - 1][0]).toBeGreaterThanOrEqual(2);
  });

  it('leads the sound by the frames asked for', () => {
    const at = (lead: number) => speechFrames([cue(1, 'AI')], { start: 10, fps: 24, lead })[0][0];
    expect(at(0) - at(2)).toBe(2);
  });

  it('closes the lips over a laugh and gives the face back to it', () => {
    const e = line([cue(0, 'AI'), cue(0.5, 'MBP'), cue(0.8, 'O')], 40, 30);
    const t = new FaceTimeline([{ ...joy, name: 'laugh' } as FaceEvent, e]);
    const mbp = e.cues[1][0];
    for (const f of [mbp, mbp + 1])
      for (const c of ['jawOpen', 'upperLip.L', 'lowerLip.R', 'mouthO'])
        expect(t.at(c, f), `${c} ${f}`).toBeLessThan(0.02);
    expect(t.at('jawOpen', e.cues[0][0])).toBeGreaterThan(0.5);
    expect(t.at('press', mbp)).toBeGreaterThan(0.5);
    expect(t.at('smile.L', mbp)).toBeGreaterThan(0.3);
    // rounded lips smile less than open ones
    expect(t.at('smile.L', e.cues[2][0])).toBeLessThan(t.at('smile.L', e.cues[0][0]));
    expect(t.at('jawOpen', 100)).toBeCloseTo(expressionValues('laugh').get('jawOpen')!);
  });

  it('rounds the lips ahead of a rounded vowel', () => {
    const t = new FaceTimeline([line([cue(0, 'MBP'), cue(0.2, 'U'), cue(0.5, 'REST')])]);
    expect(t.at('pucker', 0)).toBeGreaterThan(0.1);
  });

  it('lifts the brows with stress, not with every word', () => {
    const cues = Array.from({ length: 40 }, (_, i) =>
      cue(i * 0.15, i % 2 ? 'ETC' : 'AI', i % 8 ? 0.6 : 0.95),
    );
    const t = new FaceTimeline([line(cues, 0, 150)]);
    const frames = Array.from({ length: 150 }, (_, f) => t.at('browRaise.L', f));
    expect(Math.max(...frames)).toBeGreaterThan(0.2);
    expect(frames.filter((v) => v < 0.01).length).toBeGreaterThan(50);
  });
});

describe('mouth shapes read off a text', () => {
  it('knows the sounds that shape a mouth and rests at stops', () => {
    const { cues, duration } = speechCues('Bob, move! Phone off.');
    const v = cues.map((c) => c.viseme).join(' ');
    expect(v).toMatch(/^MBP O MBP REST MBP O FV REST FV O ETC O FV REST$/);
    expect(duration).toBeGreaterThan(1);
    for (let i = 1; i < cues.length; i++) expect(cues[i].time).toBeGreaterThan(cues[i - 1].time);
  });

  it('takes as long as it is told to, other writing too, and nothing for no letters', () => {
    expect(speechCues('one two three', 4).duration).toBe(4);
    expect(speechCues('Привет, мир').cues.some((c) => c.viseme === 'AI')).toBe(true);
    expect(speechCues('… !').cues.filter((c) => c.viseme !== 'REST')).toHaveLength(0);
    const t0 = performance.now();
    speechCues('ab '.repeat(SPOKEN_TEXT_LIMIT / 3));
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('idling', () => {
  const idle: IdleEvent = {
    type: 'idle',
    frame: 0,
    end: 24 * 60,
    seed: 5,
    fps: 24,
    blinks: 15,
    darts: 1,
    breath: 1,
  };

  it('is the same for the same seed and another for another', () => {
    const [a, b, c] = [idle, idle, { ...idle, seed: 6 }].map((e) => JSON.stringify([...bakeFace(face, [e])]));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('blinks about as often as asked, at uneven times', () => {
    const t = new FaceTimeline([idle]);
    const shut: number[] = [];
    for (let f = 0; f < idle.end; f++)
      if (t.at('blink.L', f) === 1 && t.at('blink.L', f - 1) < 1) shut.push(f);
    expect(shut.length).toBeGreaterThan(9);
    expect(shut.length).toBeLessThan(24);
    const gaps = shut.slice(1).map((f, i) => f - shut[i]);
    expect(new Set(gaps).size).toBeGreaterThan(gaps.length / 2);
  });

  it('keeps the darts small, breathes, and is quiet outside its frames', () => {
    const t = new FaceTimeline([idle]);
    let most = 0;
    for (let f = 0; f <= idle.end; f++) most = Math.max(most, Math.abs(t.at('eyesX', f)));
    expect(most).toBeGreaterThan(0.08);
    expect(most).toBeLessThan(0.25);
    const breath = bakeFace(face, [idle]).get(BREATH)!;
    expect(breath.filter((k) => k.value > 0.6).length).toBeGreaterThan(12);
    expect([...t.values(idle.end + 5)]).toEqual([]);
  });
});

describe('stored events', () => {
  it('are read back, and what is none is left out', () => {
    for (const e of [joy, blinkAt(3, 24), line([cue(0, 'AI')])])
      expect(readFaceEvent(JSON.parse(JSON.stringify(e)))).toEqual(e);
    for (const bad of [
      null,
      7,
      { type: 'expression', frame: 1, name: 'constructor', amount: 1, in: 1, out: 1, hold: null },
      { type: 'key', frame: 1, blend: 2, values: { nothing: 1 } },
      { type: 'speech', frame: 1, end: 2, brows: 1, cues: [[1, 99, 1]] },
      { type: 'blink', frame: Number.NaN, close: 1, shut: 0, open: 1 },
    ])
      expect(readFaceEvent(bad)).toBeNull();
  });
});
