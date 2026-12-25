import { existsSync } from 'node:fs';
import {
  describeFilm,
  filmBreakdown,
  filmChecks,
  filmSteps,
  filmTimeline,
  listenFilm,
  nextFilmStep,
  seenFindings,
  type ExportRenderDocument,
  type FilmFinding,
  type FilmListening,
  type FilmStep,
  type FilmStepId,
  type MixMeasurement,
  type SceneDoc,
  type SoundBus,
} from '@3d-editor/core';
import { WavFile } from '../render/wav-file';
import { decodeSound } from '../video/sound-decode';

/*
 * What a render process answers about a film (request `film-ask`): how far it is, what is wrong with it,
 * what is to be seen and heard in it. Reading a whole film takes seconds and hundreds of megabytes, so the
 * server never does it itself.
 */

export interface FilmQuestions {
  /** How far the film is, and what is in it. */
  overview: { scene?: string; step?: FilmStepId; detail?: boolean };
  /** What is missing or wrong (core `filmChecks`). `continuity`: also through the cameras. */
  check: { scenes?: string[]; shots?: string[]; continuity?: boolean };
  /** How the picture of a shot is exposed, from a small render of its middle. */
  look: { shot: string };
  /** What is to be heard in a stretch of the film. */
  listen: FilmListenRequest;
}

export interface FilmListenRequest {
  /** Film frames, `to` the first one not heard. */
  from?: number;
  to?: number;
  buses?: SoundBus[];
  /** Width of the picture (0: none). */
  width: number;
  /** What an earlier listening to this state of the project measured. */
  measured?: MixMeasurement;
  /** The WAV file to write. */
  wav?: string;
  ffmpegPath: string;
  /** Folder for the files between; the listening stops when `stopFile` exists. */
  dir: string;
  stopFile: string;
}

export interface FilmAnswers {
  overview: FilmOverviewData;
  check: FilmFinding[];
  look: FilmFinding[];
  listen: FilmListening & { samples: number };
}

export type FilmTopic = keyof FilmQuestions;
export type FilmQuestion = { [K in FilmTopic]: { ask: K; what: FilmQuestions[K] } }[FilmTopic];

/** A film told for somebody who goes on with it. */
export interface FilmOverviewData {
  title: string;
  fps: number;
  /** Film frames, and the same as seconds and timecode. */
  frames: number;
  seconds: number;
  timecode: string;
  scenes: number;
  shots: number;
  steps: Omit<FilmStep, 'calls'>[];
  /** The step to go on with, or the one asked for, with its calls. */
  next: FilmStep | null;
  /** The whole film as a table. */
  text: string;
  /** With `detail`: all of it as data (core `describeFilm`). */
  film?: Record<string, unknown>;
}

function overview(doc: SceneDoc, o: FilmQuestions['overview']): FilmOverviewData {
  const breakdown = filmBreakdown(doc);
  const steps = filmSteps(doc, { breakdown });
  const { text, ...film } = describeFilm(doc, { scene: o.scene, checks: false });
  return {
    title: film.title,
    fps: film.fps,
    frames: film.frames,
    seconds: film.seconds,
    timecode: film.timecode,
    scenes: film.scenes.length,
    shots: film.shots.length,
    steps: steps.map(({ calls: _, ...s }) => s),
    next: o.step ? steps.find((s) => s.id === o.step)! : nextFilmStep(steps),
    text,
    ...(o.detail ? { film } : {}),
  };
}

function look(entry: ExportRenderDocument, shot: string): FilmFinding[] {
  const s = filmTimeline(entry.doc).shots.find((x) => x.shot.id === shot);
  return s ? seenFindings(entry, s) : [];
}

async function listen(doc: SceneDoc, o: FilmListenRequest): Promise<FilmAnswers['listen']> {
  const wav = o.wav ? await WavFile.create(o.wav, 'S16') : null;
  let samples = 0;
  try {
    const heard = await listenFilm(doc, {
      from: o.from,
      to: o.to,
      buses: o.buses,
      width: o.width,
      measured: o.measured,
      decode: (bytes, mime) => decodeSound(o.ffmpegPath, bytes, mime, o.dir),
      pause: async () => {
        await new Promise<void>((r) => setImmediate(r));
        if (existsSync(o.stopFile)) throw new Error('the listening was stopped');
      },
      onBlock: async (block) => {
        samples += block[0].length;
        await wav?.write(block, 0, block[0].length);
      },
    });
    return { ...heard, samples };
  } finally {
    await wav?.close();
  }
}

/** Answers a question about the film of a document. */
export function answerFilm(
  entry: ExportRenderDocument,
  q: FilmQuestion,
): FilmAnswers[FilmTopic] | Promise<FilmAnswers[FilmTopic]> {
  switch (q.ask) {
    case 'overview':
      return overview(entry.doc, q.what);
    case 'check':
      return filmChecks(entry.doc, {
        scenes: q.what.scenes,
        shots: q.what.shots,
        desk: q.what.continuity ?? true,
      });
    case 'look':
      return look(entry, q.what.shot);
    case 'listen':
      return listen(entry.doc, q.what);
  }
}
