import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  SceneDoc,
  faceEvents,
  filmStrips,
  filmTimeline,
  measureLoudness,
  readWav,
  readyTake,
  renderRecipe,
  voiceLines,
  writeWav,
  type PcmSound,
} from '@3d-editor/core';
import { PLAIN } from './helpers';

/*
 * Recording the voices (docs/film-interface.md). The browser's microphone is a file: a voice the film's own
 * generator makes, in a quiet room. What the page keeps of it is compared with that voice. The troubles a
 * microphone can have are made by hand, in place of the browser's getUserMedia.
 */

const RATE = 48000;
const TEXT = 'The light is gone, my dear.';
const VOICE = renderRecipe({ generator: 'voice.speech', params: { text: TEXT, pitch: 180 }, seed: 5 });
/** Seconds of room before the voice: three are counted. */
const BEFORE = 3.9;

/** The voice in a quiet room, as a microphone hears it. */
function room(voice: PcmSound, gain: number): PcmSound {
  const v = voice.channels[0]!;
  const x = new Float32Array(v.length + Math.round((BEFORE + 3.5) * RATE));
  let r = 1;
  for (let i = 0; i < x.length; i++) {
    r = (r * 16807) % 2147483647;
    x[i] = (r / 2147483647 - 0.5) * 6e-4;
  }
  for (let i = 0; i < v.length; i++) x[i + Math.round(BEFORE * RATE)]! += v[i]! * gain;
  return { rate: RATE, channels: [x] };
}
const HEARD = room(VOICE, 0.3);
const dir = path.join(tmpdir(), 'editor-e2e-voices');
mkdirSync(dir, { recursive: true });
const MICROPHONE = path.join(dir, `microphone-${process.pid}.wav`);
writeFileSync(MICROPHONE, writeWav(HEARD, 'S16'));

test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${MICROPHONE}%noloop`,
    ],
  },
});

const SCRIPT = `INT. ROOM - NIGHT

ANNA sits by the window.

ANNA
${TEXT}

BEN
No.
`;

interface Hook {
  __editor: {
    run(id: string, p: unknown, by: string): { ok: boolean; error?: string };
    snapshot(): Uint8Array<ArrayBuffer>;
  };
  __mic: { trouble?: string; gain?: number; stream?: MediaStream };
}
const run = async (page: Page, id: string, params: Record<string, unknown>): Promise<void> => {
  const r = await page.evaluate(
    ([op, p]) => {
      const { ok, error } = (window as unknown as Hook).__editor.run(op as string, p, 'ui');
      return { ok, error };
    },
    [id, params] as const,
  );
  expect(r.ok, `${id}: ${r.error}`).toBe(true);
};
/** The project as it stands in the page. */
const project = async (page: Page): Promise<SceneDoc> => {
  const update = await page.evaluate(async () => {
    const blob = new Blob([(window as unknown as Hook).__editor.snapshot()]);
    const reader = new FileReader();
    return new Promise<string>((ok) => {
      reader.onload = () => ok((reader.result as string).split(',')[1]!);
      reader.readAsDataURL(blob);
    });
  });
  return SceneDoc.fromUpdate(Uint8Array.from(Buffer.from(update, 'base64')));
};
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Has the microphone fail as told in window.__mic: an error by its name, silence, or a very loud voice. */
const troubled = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as Hook;
    w.__mic = {};
    const own = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (wanted) => {
      const { trouble, gain } = w.__mic;
      if (trouble) throw new DOMException('Permission denied', trouble);
      const stream = await own(wanted);
      if (gain === undefined) return (w.__mic.stream = stream);
      const ctx = new AudioContext({ sampleRate: 48000 });
      const level = ctx.createGain();
      level.gain.value = gain;
      // as a converter does: what is louder than it can tell is cut off
      const clip = ctx.createWaveShaper();
      clip.curve = Float32Array.from({ length: 3 }, (_, i) => i - 1);
      const out = ctx.createMediaStreamDestination();
      ctx.createMediaStreamSource(stream).connect(level).connect(clip).connect(out);
      return (w.__mic.stream = out.stream);
    };
  });

async function voices(
  page: Page,
  phone: boolean,
  more: (page: Page) => Promise<void> = async () => undefined,
) {
  await page.goto(`${PLAIN}/`);
  await page.getByTestId('new-project').click();
  await expect(page.getByTestId('viewport')).toBeVisible();
  await run(page, 'film.script_set', { text: SCRIPT });
  await run(page, 'film.script_breakdown', { apply: true });
  await more(page);
  await run(page, 'film.shots_from_script', {});
  await run(page, 'sound.speak_script', {});
  if (phone) await page.getByTestId('workspace-select').selectOption('Story');
  else await page.getByTestId('workspace-story').click();
  await page.getByTestId('main-tab-voices').click();
  await expect(page.getByTestId('voices-words')).toContainText(TEXT);
}
const state = (page: Page, is: string, timeout = 45_000) =>
  expect(page.getByTestId('voices')).toHaveAttribute('data-state', is, { timeout });

/**
 * Records the line up to what is looked at before it is kept. On a machine so busy that the page counts a second
 * time, the voice of the file is over before its turn: then once more, with the still picture the page now has.
 */
async function record(page: Page) {
  const button = page.getByTestId('voices-record');
  const ended = page.getByTestId('voices-review').or(page.getByTestId('voices-trouble'));
  await button.click();
  await expect(ended).toBeVisible({ timeout: 60_000 });
  if (!(await page.getByTestId('voices-slow').isVisible())) return;
  const away = page.getByTestId('voices-discard');
  if (await away.isVisible()) await away.click();
  await page.getByTestId('voices-mic-off').click();
  await button.click();
  await state(page, 'COUNT');
  await expect(ended).toBeVisible({ timeout: 60_000 });
}

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a voice recorded against its picture is the voice that was spoken', async ({ page }) => {
    test.setTimeout(240_000);
    await voices(page, false, (p) => run(p, 'character.create', { preset: 'mila', name: 'Anna' }));
    const before = await project(page);
    const [was] = voiceLines(before).lines;
    expect(was).toMatchObject({ speaker: 'ANNA', voice: 'VOICE' });

    await record(page);
    // it stops by itself, and nothing is kept before it is asked for
    await state(page, 'REVIEW');
    expect(voiceLines(await project(page)).lines[0]!.takes).toEqual([]);
    await page.getByTestId('voices-keep').click();
    await expect(page.getByTestId('voices-take-1')).toHaveAttribute('aria-checked', 'true');

    const doc = await project(page);
    const [line] = voiceLines(doc).lines;
    expect(line).toMatchObject({ voice: 'TAKE', take: 1 });
    const sound = doc.getSound(line!.strip!.sound)!;
    const take = sound.take!;
    const pcm = readWav(doc.getSoundBytes(sound.id)!);
    const { fps } = filmTimeline(doc);
    // the voice itself, made ready the same way without a browser between
    const own = readyTake(HEARD, { text: TEXT, level: -18 });
    // its length, its loudness, its first sound and the shapes of its mouth
    expect(take.said[1] - take.said[0]).toBeCloseTo(own.said[1] - own.said[0], 1);
    expect(Math.abs(take.said[1] - take.said[0] - (own.said[1] - own.said[0]))).toBeLessThan(1 / fps);
    const heard = pcm.channels[0]!.slice(Math.round(take.from * RATE), Math.round(take.to * RATE));
    const loud = measureLoudness({ rate: RATE, channels: [heard] }).momentary;
    expect(Math.abs(loud + 18)).toBeLessThan(0.5);
    expect(Math.abs(line!.strip!.speech - was!.strip!.speech)).toBeLessThanOrEqual(1);
    const cues = sound.speech!.cues!.map((c) => [c.viseme, c.time - take.said[0]] as const);
    const wanted = own.cues.map((c) => [c.viseme, c.time - own.said[0]] as const);
    const near = wanted.filter(([shape, t]) =>
      cues.some(([s, u]) => s === shape && Math.abs(t - u) <= 1.5 / fps),
    );
    expect(near.length / wanted.length).toBeGreaterThan(0.85);
    // Anna's mouth says it, from the first word on
    const anna = doc.listObjects().find((o) => o.name === 'Anna')!;
    const speech = faceEvents(doc.getObject(anna.id)!).filter((e) => e.type === 'speech');
    expect(speech.length).toBeGreaterThan(0);

    // back to the made voice, and one step back: the take
    await page.getByTestId('voices-made').click();
    await expect(page.getByTestId('voices-made')).toHaveAttribute('aria-checked', 'true');
    await run(page, 'ed.undo', {});
    await expect(page.getByTestId('voices-take-1')).toHaveAttribute('aria-checked', 'true');
    // its end is drawn in, and the line is as much shorter
    const end = (await page.getByTestId('wave-to').boundingBox())!;
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2 - 60, end.y + end.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () => voiceLines(await project(page)).lines[0]!.takes[0]!.seconds, { timeout: 45_000 })
      .toBeLessThan(line!.takes[0]!.seconds - 0.1);
  });

  test('every trouble of a microphone is said, and what was heard is not lost', async ({ page }) => {
    test.setTimeout(300_000);
    await troubled(page);
    await voices(page, false);
    const mic = (m: Record<string, unknown>) =>
      page.evaluate((v) => {
        (window as unknown as Hook).__mic = v;
      }, m);
    const trouble = page.getByTestId('voices-trouble');
    const record = page.getByTestId('voices-record');
    for (const [name, words] of [
      ['NotAllowedError', 'does not let this page use the microphone'],
      ['NotFoundError', 'No microphone was found'],
      ['NotReadableError', 'another program may be using it'],
    ] as const) {
      await mic({ trouble: name });
      await record.click();
      await expect(trouble).toContainText(words);
      await state(page, 'IDLE');
    }
    // nobody speaks
    await mic({ gain: 0 });
    await record.click();
    await state(page, 'RECORDING');
    await page.waitForTimeout(1200);
    await page.keyboard.press('Space');
    await expect(trouble).toContainText('Nobody is heard');
    await page.getByTestId('voices-mic-off').click();
    // much too loud
    await mic({ gain: 14 });
    await record.click();
    await state(page, 'REVIEW');
    await expect(page.getByTestId('voices-note').first()).toContainText(/loud|crackle/);
    await page.getByTestId('voices-discard').click();
    await page.getByTestId('voices-mic-off').click();
    // pulled out while it records
    await mic({});
    await record.click();
    await state(page, 'RECORDING');
    await page.waitForTimeout(2600);
    await page.evaluate(() =>
      (window as unknown as Hook).__mic.stream!.getAudioTracks()[0]!.dispatchEvent(new Event('ended')),
    );
    await state(page, 'REVIEW');
    await expect(page.getByTestId('voices-note').first()).toContainText('disconnected');
    await expect(page.getByTestId('voices-mic-off')).toBeHidden();
    await expect(page.getByTestId('voices-meter')).toBeHidden();
    await page.keyboard.press('Escape');
    // the page is hidden
    await record.click();
    await state(page, 'COUNT');
    await expect(page.getByTestId('voices-count-in')).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await state(page, 'IDLE');
    await expect(trouble).toContainText('nothing was recorded');
    expect(voiceLines(await project(page)).lines[0]!.takes).toEqual([]);
  });

  test('files find their lines by their names', async ({ page }) => {
    await voices(page, false);
    const wav = Buffer.from(writeWav(HEARD, 'S16'));
    const drop = await page.evaluateHandle(
      ({ data, names }) => {
        const t = new DataTransfer();
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        for (const n of names) t.items.add(new File([bytes], n, { type: 'audio/wav' }));
        return t;
      },
      { data: wav.toString('base64'), names: ['01-01 ANNA.wav', '1_2.wav', 'birds.wav'] },
    );
    await page.getByTestId('voices').dispatchEvent('drop', { dataTransfer: drop });
    await expect
      .poll(
        async () =>
          page.getByTestId('voices-line').evaluateAll((l) => l.map((x) => (x as HTMLElement).dataset.voice)),
        {
          timeout: 30_000,
        },
      )
      .toEqual(['TAKE', 'TAKE']);
    await expect(page.getByText('No line found for birds.wav')).toBeVisible();
    // “No.” with the words of the other line in it is longer than its picture: the shot is given the time
    await page.getByTestId('voices-line').nth(1).click();
    if (await page.getByTestId('voices-over').isVisible()) {
      await page.getByTestId('voices-longer').click();
      await expect(page.getByTestId('voices-over')).toBeHidden();
    }
    const doc = await project(page);
    expect(filmStrips(doc, filmTimeline(doc)).filter((s) => s.strip.bus === 'DIALOGUE')).toHaveLength(2);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a line is recorded, looked at and kept with a thumb', async ({ page }) => {
    test.setTimeout(180_000);
    await voices(page, true);
    await expect(page.getByTestId('voices-line').first()).toBeHidden();
    await page.getByTestId('voices-list').tap();
    await expect(page.getByTestId('voices-line')).toHaveCount(2);
    await page.getByTestId('voices-line').first().tap();
    expect(await overflow(page)).toBe(0);
    const size = (await page.getByTestId('voices-record').boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(44);
    await record(page);
    await state(page, 'REVIEW');
    await expect(page.getByTestId('voices-keep')).toBeInViewport({ ratio: 1 });
    expect(await overflow(page)).toBe(0);
    await page.getByTestId('voices-keep').tap();
    await expect(page.getByTestId('voices-take-1')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('voices-next').tap();
    await expect(page.getByTestId('voices-words')).toContainText('No.');
  });
});
