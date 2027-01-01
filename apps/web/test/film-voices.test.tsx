import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import {
  SOUND_RATE,
  dbToGain,
  renderRecipe,
  voiceLines,
  type PcmSound,
  type SceneDoc,
} from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { run } from '../src/editor/editor';
import type { ProjectSession } from '../src/project/session';
import { isSoundFile, sortFiles } from '../src/film/voices/files';
import { MIC_TROUBLE, MicError, troubleOf, type Microphone } from '../src/film/voices/microphone';
import { Hearing, lineKey, meterWord, onMeter, Studio, studioOf } from '../src/film/voices/studio';
import { VoicesPage } from '../src/film/voices/VoicesPage';
import { filmSession } from './film-session';

/* Recording the voices (docs/film-interface.md): the studio with a microphone made of a clock. */

const SCRIPT = `INT. KITCHEN - DAY

A kettle.

ANNA
(whispering)
Is it still warm?

BEN
It was never on.

EXT. YARD - NIGHT

ANNA
The light is gone.
`;

let s: ProjectSession;
let doc: SceneDoc;
let now = 0;
let open: { mic: Microphone; heard: PcmSound; closed: boolean } | null = null;
/** What the next recording holds. */
let voice: PcmSound;

/** A second of a quiet room, a voice, and a second of room. */
function spoken(gain = 0.4): PcmSound {
  const v = renderRecipe({
    generator: 'voice.speech',
    params: { text: 'Is it still warm?', pitch: 180 },
    seed: 3,
  }).channels[0];
  const x = new Float32Array(v.length + 5 * SOUND_RATE);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin(i * 12.9898) * 2e-4;
  for (let i = 0; i < v.length; i++) x[i + 4 * SOUND_RATE] += v[i] * gain;
  return { rate: SOUND_RATE, channels: [x] };
}

function fakeMic(): Microphone {
  let began = 0;
  const mic: Microphone = {
    device: { id: 'a', label: 'Desk microphone' },
    level: signal(0.1),
    lost: signal(false),
    onPiece: null,
    now: () => now,
    start: () => void (began = now),
    // what was said last arrives after it was asked for
    stop: () => Promise.resolve({ sound: voice, began }),
    close: () => {
      if (open) open.closed = true;
    },
  };
  open = { mic, heard: voice, closed: false };
  return mic;
}

const host = {
  open: vi.fn(async (_: string | null) => fakeMic()),
  devices: async () => [{ id: 'a', label: 'Desk microphone' }],
};

/** Lets time pass, for the clock of the microphone and for the timers. */
function pass(seconds: number, level = 0): void {
  const piece = new Float32Array(1024).fill(level);
  for (let t = 0; t < seconds; t += 0.04) {
    now += 0.04;
    open?.mic.onPiece?.(piece, now);
    vi.advanceTimersByTime(40);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  localStorage.clear();
  now = 10;
  open = null;
  voice = spoken();
  host.open.mockClear();
  s = filmSession();
  doc = s.doc;
  sessionSignal.value = s;
  expect(run('film.script_set', { text: SCRIPT })).toBe(true);
  expect(run('film.script_breakdown', { apply: true })).toBe(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionSignal.value = null;
});

describe('the microphone', () => {
  const error = (name: string, message = '') => Object.assign(new Error(message), { name });
  it('says what to do about every way it can fail', () => {
    expect(troubleOf(error('NotAllowedError', 'Permission denied'))).toBe('REFUSED');
    expect(troubleOf(error('NotAllowedError', 'Permission denied by system'))).toBe('SYSTEM');
    expect(troubleOf(error('NotAllowedError', 'Permission dismissed'))).toBe('DISMISSED');
    expect(troubleOf(error('NotFoundError'))).toBe('NONE');
    expect(troubleOf(error('OverconstrainedError'))).toBe('NONE');
    expect(troubleOf(error('NotReadableError'))).toBe('IN_USE');
    expect(troubleOf(null)).toBe('FAILED');
    for (const text of Object.values(MIC_TROUBLE)) expect(text).toMatch(/Record|file|reload/);
  });

  it('shows its level where the marks of the meter are', () => {
    expect(onMeter(0)).toBe(0);
    expect(onMeter(1)).toBe(1);
    expect(onMeter(dbToGain(-30))).toBeCloseTo(0.5);
    expect([dbToGain(-40), dbToGain(-12), dbToGain(-1)].map(meterWord)).toEqual(['quiet', 'good', 'loud']);
  });

  it('hears when somebody has spoken and is silent again, not a click', () => {
    const h = new Hearing(1);
    const feed = (from: number, to: number, level: number) => {
      for (let t = from; t < to; t += 0.0213) h.hear(new Float32Array(1024).fill(level), t);
    };
    feed(0, 1, 0.002);
    feed(1, 1.03, 0.3);
    feed(1.03, 2, 0.002);
    expect(h.quiet()).toBe(0);
    feed(2, 3, 0.05);
    feed(3, 4, 0.002);
    expect(h.quiet()).toBeCloseTo(1, 1);
    // a page that was busy has not heard the last words yet: it does not take them for silence
    feed(4, 4.2, 0.05);
    expect(h.quiet()).toBe(0);
  });
});

const reviewed = (studio: Studio) => vi.waitFor(() => expect(studio.state.value).toBe('REVIEW'));

describe('the studio', () => {
  it('counts three, records, stops by itself after the words, and keeps nothing by itself', async () => {
    const studio = new Studio(s, host);
    expect(studio.line.value).toMatchObject({ scene: '1', line: 1, speaker: 'ANNA', voice: 'NOTHING' });
    await studio.record();
    expect(studio.state.value).toBe('COUNT');
    pass(2.9);
    expect(studio.state.value).toBe('COUNT');
    pass(0.3);
    expect(studio.state.value).toBe('RECORDING');
    pass(1.2, 0.2);
    pass(1);
    expect(studio.state.value).toBe('RECORDING');
    pass(1);
    await reviewed(studio);
    expect(doc.listSounds()).toHaveLength(0);
    const r = studio.review.value!;
    // 4 s of room, of which 3 were counted: the voice came a second after its turn
    expect(r.late).toBeGreaterThan(0.95);
    expect(r.late).toBeLessThan(1.15);
    const { undoStack } = s.undo;
    const steps = undoStack.length;
    expect(studio.keep()).toBe(true);
    expect(undoStack).toHaveLength(steps + 1);
    expect(studio.state.value).toBe('IDLE');
    const [line] = voiceLines(doc).lines;
    expect(line).toMatchObject({ voice: 'TAKE', take: 1 });
    expect(line.takes[0].seconds).toBeLessThan(2.4);
  });

  it('lays a take onto the line it was spoken for, though the script was written on meanwhile', async () => {
    const studio = new Studio(s, host);
    await studio.record();
    pass(3.2);
    pass(1.2, 0.2);
    pass(2);
    await reviewed(studio);
    const { speaker, text } = studio.review.value!.line;
    const before = doc.getScript();
    const first = before.indexOf('\nANNA\n');
    run('film.script_set', { text: `${before.slice(0, first)}\nANNA\nWait.\n${before.slice(first)}` });
    expect(voiceLines(doc).lines[0].text).toBe('Wait.');
    expect(studio.keep()).toBe(true);
    const taken = voiceLines(doc).lines.filter((l) => l.takes.length);
    expect(taken.map((l) => [l.speaker, l.text, l.line])).toEqual([[speaker, text, 2]]);
    expect(studio.at.value).toBe('1#2');

    // nobody says it any more: the recording is not laid onto what stands in its place
    await studio.record();
    pass(3.2);
    pass(1.2, 0.2);
    pass(2);
    await reviewed(studio);
    run('film.script_set', { text: 'INT. ROOM - DAY\n\nBEN\nNo.\n\nBEN\nReally not.\n' });
    expect(studio.keep()).toBe(false);
    expect(studio.trouble.value).toContain(speaker);
    expect(studio.review.value).not.toBeNull();
  });

  it('stops without a take on Escape while it counts, and after a silence says so', async () => {
    const studio = new Studio(s, host);
    await studio.record();
    pass(1);
    await studio.stop();
    expect(studio.state.value).toBe('IDLE');
    voice = { rate: SOUND_RATE, channels: [new Float32Array(5 * SOUND_RATE)] };
    await studio.record();
    pass(4);
    await studio.stop();
    expect(studio.state.value).toBe('IDLE');
    expect(studio.review.value).toBeNull();
    expect(studio.trouble.value).toMatch(/nobody|no voice|nothing|silen/i);
  });

  it('keeps what was heard when the microphone is pulled out or the page is hidden', async () => {
    const studio = new Studio(s, host);
    await studio.record();
    pass(4.5, 0.2);
    open!.mic.lost.value = true;
    await reviewed(studio);
    expect(studio.review.value!.notes[0]).toMatch(/disconnected/);
    await vi.waitFor(() => expect(open!.closed).toBe(true));
    studio.discard();
    await studio.record();
    pass(4.5, 0.2);
    studio.hidden();
    await reviewed(studio);
    expect(studio.review.value!.notes[0]).toMatch(/hidden/);
    studio.discard();
    expect(studio.review.value).toBeNull();
    studio.bringBack();
    expect(studio.state.value).toBe('REVIEW');
    await studio.record();
    pass(1);
    studio.hidden();
    expect(studio.state.value).toBe('IDLE');
    expect(studio.trouble.value).toMatch(/nothing was recorded/);
  });

  it('counts again with a still picture when the page hangs while the picture plays', async () => {
    expect(run('film.shots_from_script', {})).toBe(true);
    const studio = new Studio(s, host);
    // (the first line begins too early to have three seconds of picture before it)
    studio.next();
    studio.next();
    await studio.record();
    pass(0.2);
    for (let i = 0; i < 2 && !studio.tooSlow.value; i++) {
      now += 1.4;
      vi.advanceTimersByTime(40);
    }
    expect(studio.tooSlow.value).toBe(true);
    expect(studio.state.value).toBe('COUNT');
    pass(3.5);
    expect(studio.state.value).toBe('COUNT');
    pass(1.2);
    expect(studio.state.value).toBe('RECORDING');
    studio.cancel();
    // the next one does not try again
    await studio.record();
    pass(3.2);
    expect(studio.state.value).toBe('RECORDING');
    studio.leave();
  });

  it('takes nothing when a recording is thrown away while its last samples come in', async () => {
    const studio = new Studio(s, host);
    await studio.record();
    pass(4.5, 0.2);
    const stopped = studio.stop();
    studio.cancel();
    await stopped;
    expect(studio.state.value).toBe('IDLE');
    expect(studio.review.value).toBeNull();
  });

  it('says why the microphone does not open, and records when it does the next time', async () => {
    const studio = new Studio(s, host);
    host.open.mockRejectedValueOnce(new MicError('REFUSED'));
    await studio.record();
    expect(studio.state.value).toBe('IDLE');
    expect(studio.trouble.value).toBe(MIC_TROUBLE.REFUSED);
    await studio.record();
    expect(studio.trouble.value).toBeNull();
    expect(studio.state.value).toBe('COUNT');
    studio.leave();
    expect(studio.state.value).toBe('IDLE');
    expect(open!.closed).toBe(true);
  });

  it('goes through one speaker’s lines, and to the next without a take', async () => {
    const studio = new Studio(s, host);
    studio.who.value = 'ANNA';
    expect(studio.lines.value.map(lineKey)).toEqual(['1#1', '2#1']);
    studio.next();
    expect(lineKey(studio.line.value!)).toBe('2#1');
    studio.next();
    expect(lineKey(studio.line.value!)).toBe('1#1');
    studio.who.value = 'BEN';
    expect(lineKey(studio.line.value!)).toBe('1#2');
  });
});

describe('files instead', () => {
  it('find their lines by their names; one alone goes where it was dropped', () => {
    const { lines } = voiceLines(doc);
    const f = (name: string) => ({ name });
    const { found, lost } = sortFiles([f('01-02 BEN.wav'), f('2_1.mp3'), f('noise.wav')], lines, lines[0]);
    expect(found.map((x) => [x.file.name, lineKey(x.line)])).toEqual([
      ['01-02 BEN.wav', '1#2'],
      ['2_1.mp3', '2#1'],
    ]);
    expect(lost.map((x) => x.name)).toEqual(['noise.wav']);
    expect(sortFiles([f('noise.wav')], lines, lines[0]).found[0].line).toBe(lines[0]);
    expect(isSoundFile({ name: 'a.FLAC', type: '' })).toBe(true);
    expect(isSoundFile({ name: 'a.txt', type: 'text/plain' })).toBe(false);
  });
});

describe('the page', () => {
  it('shows the lines and works by its keys', async () => {
    const studio = studioOf(s, host);
    render(<VoicesPage s={s} />);
    expect(screen.getAllByTestId('voices-line')).toHaveLength(3);
    expect(screen.getByTestId('voices-words').textContent).toContain('Is it still warm?');
    expect(screen.getByTestId('voices-words').textContent).toContain('whispering');
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(screen.getByTestId('voices-words').textContent).toContain('It was never on.');
    fireEvent.keyDown(document.body, { key: 'r' });
    await vi.waitFor(() => expect(studio.state.value).toBe('COUNT'));
    expect(screen.getByTestId('voices-count-in').textContent).toBe('3');
    pass(4, 0.2);
    fireEvent.keyDown(document.body, { key: ' ' });
    await screen.findByTestId('voices-review');
    fireEvent.keyDown(screen.getByTestId('voices-review'), { key: 'Enter' });
    expect(screen.getByTestId('voices-take-1').getAttribute('aria-checked')).toBe('true');
    expect(screen.getAllByTestId('voices-line').map((l) => l.dataset.voice)).toEqual([
      'NOTHING',
      'TAKE',
      'NOTHING',
    ]);
    fireEvent.click(screen.getByTestId('voices-remove'));
    expect(screen.queryByTestId('voices-take-1')).toBeNull();
  });

  it('works by its keys after a click on its tab or a button, not for who came there with Tab', () => {
    studioOf(s, host);
    render(
      <div class="main-area">
        <button data-testid="tab">Voices</button>
        <VoicesPage s={s} />
      </div>,
    );
    const words = () => screen.getByTestId('voices-words').textContent;
    const tab = screen.getByTestId('tab');
    fireEvent.pointerDown(tab);
    fireEvent.keyDown(tab, { key: 'ArrowDown' });
    expect(words()).toContain('It was never on.');
    const back = screen.getByTestId('voices-prev');
    fireEvent.pointerDown(back);
    fireEvent.keyDown(back, { key: 'n' });
    expect(words()).toContain('The light is gone.');
    // Space is the page's after a click, the button's for the keyboard
    expect(fireEvent.keyDown(back, { key: ' ' })).toBe(false);
    fireEvent.keyDown(back, { key: 'Tab' });
    expect(fireEvent.keyDown(back, { key: ' ' })).toBe(true);
  });

  it('says what to do when nobody speaks in the script', () => {
    run('film.script_set', { text: 'INT. KITCHEN - DAY\n\nA kettle.\n' });
    render(<VoicesPage s={s} />);
    expect(screen.getByTestId('voices-none').textContent).toMatch(/Nobody says anything/);
  });
});
