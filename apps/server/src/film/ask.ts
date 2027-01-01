import { existsSync } from 'node:fs';
import {
  describeFilm,
  filmBreakdown,
  filmChecks,
  filmSteps,
  filmTimeline,
  listenFilm,
  motionSteps,
  nextFilmStep,
  runThrough,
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
import { soundStore, type SoundStoreOptions } from '../render/sound-store';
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
  /** How the people in a shot move (core `motionSteps`). */
  watch: { shot: string };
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
  /** Where the sounds of the film are kept (render/sound-store.ts). */
  sounds?: SoundStoreOptions;
  /** When to answer with what there is (Date.now()): the next listening goes on from it. */
  until: number;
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
  watch: FilmFinding[];
  listen: (FilmListening & { samples: number }) | FilmUnheard;
}

/** A listening for which the time was too short. */
export interface FilmUnheard {
  /** The share of the film whose sounds are made and measured. */
  ready: number;
  /** When all of it is: for the next listening. */
  measurement: MixMeasurement | null;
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
  const sounds = o.sounds && soundStore(o.sounds);
  const late = new Error('no time left');
  let measurement: MixMeasurement | null = null;
  let ready = 0;
  let samples = 0;
  try {
    const heard = await listenFilm(doc, {
      from: o.from,
      to: o.to,
      buses: o.buses,
      width: o.width,
      measured: o.measured,
      keep: sounds?.keep,
      onProgress: (share) => (ready = share),
      onMeasured: (m) => (measurement = m),
      decode: (bytes, mime) => decodeSound(o.ffmpegPath, bytes, mime, o.dir),
      pause: async () => {
        await new Promise<void>((r) => setImmediate(r));
        if (existsSync(o.stopFile)) throw new Error('the listening was stopped');
        // only where the next call has less to do: it never goes round in circles
        if (Date.now() > o.until && (sounds?.stored || (measurement && !o.measured))) throw late;
      },
      onBlock: async (block) => {
        samples += block[0].length;
        await wav?.write(block, 0, block[0].length);
      },
    });
    return { ...heard, samples };
  } catch (err) {
    if (err === late) return { ready, measurement };
    throw err;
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
        accepted: true,
      });
    case 'look':
      return look(entry, q.what.shot);
    case 'watch':
      return runThrough(motionSteps(entry.doc, { shots: [q.what.shot] }));
    case 'listen':
      return listen(entry.doc, q.what);
  }
}
