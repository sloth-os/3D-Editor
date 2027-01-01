import { useEffect, useRef, useState } from 'preact/hooks';
import {
  FILM_CODECS,
  FILM_LAYERS,
  aboutLayerFileBytes,
  filmExportSize,
  filmTimecode,
  type FilmCodec,
  type FilmExportInput,
  type FilmFileName,
  type FilmLayer,
  type FilmSize,
  type FilmSubtitleMode,
} from '@3d-editor/core';
import { readStorage, writeStorage } from '../../app/safe-storage';
import { serverConfig } from '../../app/store';
import { exportFinished, videoExportFileUrl, type ExportFile, type ExportJob } from '../../io/store-client';
import { transportOf } from '../../playback/transport';
import { filmRevisionOf } from '../../project/revisions';
import {
  formatBytes,
  formatSeconds,
  projectOnServer,
  serverExportReason,
} from '../../ui/dialogs/ExportVideoDialog';
import { Checkbox, EnumButtons, Panel, Row, SelectField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { showMain, type PanelProps } from '../../ui/panels';
import '../edit/edit.css';
import { filmJobsOf, isMaster } from './jobs';
import { LocalFilmList } from './LocalFilm';
import { localFilmsOf } from './local-films';
import { TextFiles } from './TextFiles';
import './deliver.css';

/*
 * Making the film's file: what it is for (a preset) or each setting, then the job on the server with its
 * progress, the finished film to look at, its files, and what the check of the file found.
 */

/** What of an export is chosen here; kept in the browser for the next film. */
export interface DeliverChoice {
  size: FilmSize | 'own';
  quality: 'draft' | 'standard' | 'high';
  codec: FilmCodec;
  video_quality: 'small' | 'good' | 'best';
  subtitles: FilmSubtitleMode | 'own';
  part: 'ALL' | 'RANGE';
  files: FilmFileName[];
  layers: FilmLayer[];
}

const START: DeliverChoice = {
  size: '1080p',
  quality: 'standard',
  codec: 'h264',
  video_quality: 'good',
  subtitles: 'own',
  part: 'ALL',
  files: ['poster', 'contact_sheet'],
  layers: [],
};

const PRESETS: readonly { id: string; label: string; about: string; set: Partial<DeliverChoice> }[] = [
  {
    id: 'look',
    label: 'Draft',
    about: 'Small and quick, to check the cut',
    set: { size: '720p', quality: 'draft', codec: 'h264', video_quality: 'small', files: [] },
  },
  {
    id: 'web',
    label: 'Web',
    about: 'Full HD, plays everywhere',
    set: {
      size: '1080p',
      quality: 'standard',
      codec: 'h264',
      video_quality: 'good',
      files: ['poster', 'contact_sheet'],
    },
  },
  {
    id: 'cinema',
    label: 'Cinema',
    about: '4K and the finest pictures: takes long',
    set: {
      size: '2160p',
      quality: 'high',
      codec: 'h264',
      video_quality: 'best',
      files: ['poster', 'contact_sheet', 'mix'],
    },
  },
  {
    id: 'phone',
    label: 'Phone',
    about: 'Upright, words in the picture',
    set: {
      size: 'vertical',
      quality: 'standard',
      codec: 'h264',
      video_quality: 'good',
      subtitles: 'BURN',
      files: ['poster'],
    },
  },
  {
    id: 'master',
    label: 'Master',
    about: 'For editing and grading in other programs: large',
    set: {
      size: 'own',
      quality: 'high',
      codec: 'prores',
      video_quality: 'good',
      subtitles: 'FILES',
      files: ['mix', 'stems', 'shot_list'],
    },
  },
];
/** What a preset leaves open. */
const OPEN = { subtitles: 'own', layers: [] } satisfies Partial<DeliverChoice>;

const SIZES: readonly { value: DeliverChoice['size']; label: string }[] = [
  { value: 'own', label: 'As the film' },
  { value: '720p', label: '720p' },
  { value: '1080p', label: '1080p' },
  { value: '1440p', label: '1440p' },
  { value: '2160p', label: '2160p (4K)' },
  { value: 'square', label: 'Square' },
  { value: 'vertical', label: 'Upright' },
];
const FILES: readonly { id: FilmFileName; label: string }[] = [
  { id: 'poster', label: 'Poster' },
  { id: 'contact_sheet', label: 'Contact sheet' },
  { id: 'mix', label: 'Sound alone (WAV)' },
  { id: 'stems', label: 'Stems: speech, music, effects' },
  { id: 'shot_list', label: 'Shot list' },
  { id: 'credits', label: 'Credits as text' },
];
const LAYERS: Record<FilmLayer, string> = {
  LIGHT: 'Light, before the look',
  SHARP: 'The same without blurs',
  DEPTH: 'Depth in metres',
  NORMAL: 'Which way surfaces face',
  MOTION: 'Where things move',
  MATTES: 'Mattes of every object (Cryptomatte)',
};

/** What this browser can make of a choice: masters and layers are made by the server. */
const inBrowser = (c: DeliverChoice): DeliverChoice => ({
  ...c,
  codec: c.codec === 'prores' ? 'h264' : c.codec,
  layers: [],
});

/** The body of the request. `range`: film frames, the end exclusive. */
export function deliverParams(c: DeliverChoice, range: readonly [number, number] | null): FilmExportInput {
  return {
    ...(c.size === 'own' ? {} : { size: c.size }),
    quality: c.quality,
    codec: c.codec,
    video_quality: c.video_quality,
    ...(c.subtitles === 'own' ? {} : { subtitles: c.subtitles }),
    files: [...c.files],
    ...(c.layers.length ? { layers: [...c.layers] } : {}),
    ...(c.part === 'RANGE' && range
      ? { range: { from: range[0], to: Math.max(range[0], range[1] - 1) } }
      : {}),
  };
}

const KEY = '3d-editor:film-export';
function kept(): DeliverChoice {
  try {
    const v = JSON.parse(readStorage(KEY) ?? '{}') as Partial<DeliverChoice>;
    const is = <T,>(x: unknown, of: readonly T[], or: T): T => (of.includes(x as T) ? (x as T) : or);
    return {
      size: is(
        v.size,
        SIZES.map((x) => x.value),
        START.size,
      ),
      quality: is(v.quality, ['draft', 'standard', 'high'], START.quality),
      codec: is(v.codec, FILM_CODECS, START.codec),
      video_quality: is(v.video_quality, ['small', 'good', 'best'], START.video_quality),
      subtitles: is(v.subtitles, ['own', 'NONE', 'FILES', 'SOFT', 'BURN'], START.subtitles),
      part: 'ALL',
      files: Array.isArray(v.files)
        ? FILES.map((x) => x.id).filter((x) => v.files!.includes(x))
        : START.files,
      layers: Array.isArray(v.layers) ? FILM_LAYERS.filter((x) => v.layers!.includes(x)) : [],
    };
  } catch {
    return START;
  }
}

export function ExportPanel({ s }: PanelProps) {
  void filmRevisionOf(s).value;
  const t = transportOf(s);
  const { film } = t.cut.value;
  const range = t.range.value;
  const cfg = serverConfig.value;
  const reason = serverExportReason(cfg, projectOnServer(s));
  const [chosen, setChoice] = useState<DeliverChoice>(kept);
  const choice = reason ? inBrowser(chosen) : chosen;
  const films = filmJobsOf(s.id);
  const jobs = films.list.value;
  const error = films.error.value;
  const [busy, setBusy] = useState(false);
  const job = jobs.find((j) => j.id === films.shown.value) ?? null;
  const set = (patch: Partial<DeliverChoice>) => {
    const next = { ...chosen, ...patch };
    setChoice(next);
    writeStorage(KEY, JSON.stringify(next));
  };

  useEffect(() => (reason ? undefined : films.watch()), [films, reason]);

  const start = async () => {
    setBusy(true);
    await films.start(deliverParams(choice, range));
    setBusy(false);
  };

  const local = localFilmsOf(s);
  const making = local.list.value.some((x) => x.status === 'making');
  const here = () => void local.start(deliverParams(choice, range));

  const presets = PRESETS.filter((p) => !reason || p.set.codec !== 'prores');
  const preset = presets.find((p) =>
    Object.entries({ ...OPEN, ...p.set }).every(
      ([k, v]) => JSON.stringify(choice[k as keyof DeliverChoice]) === JSON.stringify(v),
    ),
  );
  const master = choice.codec === 'prores';
  const onlyServer = master || choice.layers.length > 0;
  const size = filmExportSize(s.doc.getRender(), choice.size === 'own' ? {} : { size: choice.size });
  const part = choice.part === 'RANGE' && range ? range[1] - range[0] : film.length;
  const running = !!job && !exportFinished(job.status);
  return (
    <div class="film-panel deliver" data-testid="film-export">
      <div class="deliver-presets" role="group" aria-label="What the film is for">
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            class={`btn ${preset?.id === p.id ? 'active' : ''}`}
            aria-pressed={preset?.id === p.id}
            data-testid={`film-export-preset-${p.id}`}
            onClick={() => set({ ...OPEN, ...p.set })}
          >
            <b>{p.label}</b>
            <span>{p.about}</span>
          </button>
        ))}
      </div>
      <Panel title="Picture and sound" id="deliver-picture">
        <Row label="Size">
          <SelectField
            value={choice.size}
            testId="film-export-size"
            options={[...SIZES]}
            onChange={(v) => set({ size: v })}
          />
        </Row>
        <Row label="Quality" title="How well the shots are drawn">
          <EnumButtons
            value={choice.quality}
            testId="film-export-quality"
            options={[
              { value: 'draft', label: 'Draft' },
              { value: 'standard', label: 'Good' },
              { value: 'high', label: 'Best' },
            ]}
            onChange={(quality) => set({ quality })}
            compact
          />
        </Row>
        <Row label="Format">
          <EnumButtons
            value={choice.codec}
            testId="film-export-codec"
            options={[
              { value: 'h264', label: 'MP4' },
              { value: 'vp9', label: 'WebM' },
              ...(reason ? [] : [{ value: 'prores' as const, label: 'ProRes' }]),
            ]}
            onChange={(codec) => set({ codec })}
            compact
          />
        </Row>
        <Row label="File size" title="How finely the video is encoded">
          <EnumButtons
            value={choice.video_quality}
            testId="film-export-video-quality"
            options={[
              { value: 'small', label: master ? '422' : 'Small' },
              { value: 'good', label: master ? '422 HQ' : 'Good' },
              { value: 'best', label: master ? '4444' : 'Best' },
            ]}
            onChange={(video_quality) => set({ video_quality })}
            compact
          />
        </Row>
        <Row label="Subtitles">
          <SelectField
            value={choice.subtitles}
            options={[
              { value: 'own', label: 'As the film says' },
              { value: 'BURN', label: 'Burned in' },
              { value: 'SOFT', label: 'Switchable track' },
              { value: 'FILES', label: 'Only as files' },
              { value: 'NONE', label: 'None' },
            ]}
            onChange={(subtitles) => set({ subtitles })}
          />
        </Row>
        <Row label="Range">
          <EnumButtons
            value={range ? choice.part : 'ALL'}
            testId="film-export-part"
            title={range ? undefined : 'Set In and Out over the timeline to export a part'}
            options={[
              { value: 'ALL', label: 'Whole film' },
              { value: 'RANGE', label: 'In to Out' },
            ]}
            onChange={(v) => set({ part: range ? v : 'ALL' })}
            compact
          />
        </Row>
      </Panel>
      <Panel title="More files" id="deliver-files" defaultOpen={false}>
        {FILES.map((f) => (
          <Row key={f.id} full>
            <Checkbox
              value={choice.files.includes(f.id)}
              label={f.label}
              testId={`film-export-file-${f.id}`}
              onChange={(on) =>
                set({
                  files: FILES.map((x) => x.id).filter((x) => (x === f.id ? on : choice.files.includes(x))),
                })
              }
            />
          </Row>
        ))}
      </Panel>
      {!reason && (
        <Panel title="Layers for compositing" id="deliver-layers" defaultOpen={choice.layers.length > 0}>
          <p class="hint">
            Every shot once more as OpenEXR pictures for programs that put pictures together: an archive for
            each shot. Choose a part of the film, they are large.
          </p>
          {FILM_LAYERS.map((id) => (
            <Row key={id} full>
              <Checkbox
                value={choice.layers.includes(id)}
                label={LAYERS[id]}
                testId={`film-export-layer-${id}`}
                onChange={(on) =>
                  set({ layers: FILM_LAYERS.filter((x) => (x === id ? on : choice.layers.includes(x))) })
                }
              />
            </Row>
          ))}
        </Panel>
      )}
      <TextFiles />
      <p class="hint" data-testid="film-export-sum">
        {size.width} × {size.height}, {film.fps} frames a second, {filmTimecode(part, film.fps)} long ({part}{' '}
        frames)
        {choice.layers.length > 0 &&
          `; the layers take about ${formatBytes(part * aboutLayerFileBytes(choice.layers, size.width, size.height))}`}
      </p>
      {reason ? (
        <>
          <p class="hint" data-testid="film-export-unavailable">
            {reason} This browser can make the film itself: it takes longer, and the page has to stay open.
          </p>
          <div class="film-buttons">
            <button
              type="button"
              class="btn primary"
              disabled={making || !film.length}
              data-testid="film-export-here"
              onClick={here}
            >
              <Icon name="film" /> {making ? 'Being made …' : 'Export the film'}
            </button>
          </div>
        </>
      ) : (
        <div class="film-buttons">
          <button
            type="button"
            class="btn primary"
            disabled={busy || running || !film.length}
            data-testid="film-export-start"
            onClick={() => void start()}
          >
            <Icon name="film" /> {running ? 'Being made …' : 'Export the film'}
          </button>
          <button
            type="button"
            class="btn"
            disabled={making || onlyServer || !film.length}
            title={
              onlyServer
                ? 'Masters and layers are made by the server'
                : 'Without the server, on this computer: the page has to stay open'
            }
            data-testid="film-export-here"
            onClick={here}
          >
            In this browser
          </button>
        </div>
      )}
      {error && (
        <p class="deliver-error" role="alert" data-testid="film-export-error">
          {error}
        </p>
      )}
      <LocalFilmList s={s} />
      {job && <Job key={job.id} job={job} onDrop={() => void films.drop(job.id)} />}
      {jobs.length > 1 && (
        <Panel title="Earlier exports" id="deliver-earlier">
          {jobs.map((j) => (
            <button
              key={j.id}
              type="button"
              class={`deliver-old ${j.id === job?.id ? 'active' : ''}`}
              onClick={() => (films.shown.value = j.id)}
            >
              <span>
                {new Date(j.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
              </span>
              <span>
                {j.film!.width} × {j.film!.height}
              </span>
              <span>{j.published ? `${j.published.name} ${j.published.version}` : STATUS[j.status]}</span>
            </button>
          ))}
        </Panel>
      )}
    </div>
  );
}

export const STATUS: Record<ExportJob['status'], string> = {
  queued: 'Waiting',
  running: 'Drawing',
  encoding: 'Finishing',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export const FILE_NAMES: Partial<Record<ExportFile['kind'], string>> = {
  film: 'The film',
  subtitles: 'Subtitles',
  poster: 'Poster',
  contact_sheet: 'Contact sheet',
};

function Job({ job, onDrop }: { job: ExportJob; onDrop: () => void }) {
  const f = job.film!;
  const { progress: p } = job;
  const film = job.files.find((x) => x.kind === 'film');
  const box = useRef<HTMLElement>(null);
  const ended = exportFinished(job.status);
  const seen = useRef(true);
  useEffect(() => {
    // what was just begun, or is done, comes into sight; what was there on opening does not jump
    if (!seen.current || !ended) box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    seen.current = false;
  }, [ended]);
  const poster = job.files.find((x) => x.kind === 'poster' && x.name.endsWith('.jpg'));
  const found = [...(f.check?.findings ?? []), ...job.warnings];
  const done = job.status === 'done';
  const master = !!film && isMaster(film);
  return (
    <section class="deliver-job" ref={box} data-testid="film-export-job" data-status={job.status}>
      {!exportFinished(job.status) && (
        <>
          <div class="deliver-progress">
            <progress max={1} value={p.fraction} aria-label="Progress of the export" />
            <span>
              {STATUS[job.status]}
              {job.status === 'running' ? `, ${p.frames_done} of ${p.frames_total} frames` : ''}
              {p.eta_s !== null && job.status === 'running' ? `, about ${formatSeconds(p.eta_s)} left` : ''}
            </span>
          </div>
          <div class="film-buttons">
            <button type="button" class="btn" data-testid="film-export-cancel" onClick={onDrop}>
              Cancel
            </button>
          </div>
        </>
      )}
      {job.status === 'failed' && (
        <p class="deliver-error" role="alert">
          {job.error ?? 'It failed.'}
        </p>
      )}
      {done && film && (
        <>
          {master ? (
            <p class="hint">The master is for other programs: browsers do not play it.</p>
          ) : (
            <video
              controls
              playsInline
              preload="metadata"
              src={videoExportFileUrl(film)}
              poster={poster && videoExportFileUrl(poster)}
              data-testid="film-export-video"
            />
          )}
          {found.length > 0 ? (
            <div class="deliver-found" data-testid="film-export-findings">
              <b>Worth a look</b>
              <ul>
                {found.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p class="hint">
              Checked: nothing black, nothing stuck, and the sound is as loud as it should be.
            </p>
          )}
          {typeof f.sound?.loudness === 'number' && (
            <p class="hint">
              Sound {f.sound.loudness.toFixed(1)} LUFS, peaks {f.sound.peak.toFixed(1)} dB
            </p>
          )}
          <ul class="deliver-files">
            {job.files.map((x) => (
              <li key={x.name}>
                <a href={videoExportFileUrl(x)} download={x.name} title={x.name}>
                  {FILE_NAMES[x.kind] ?? x.name}
                  {x.kind === 'poster' || x.kind === 'subtitles' ? ` (${x.name.split('.').pop()})` : ''}
                </a>
                <span>{formatBytes(x.bytes)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {exportFinished(job.status) && (
        <div class="film-buttons">
          {done && !master && (
            <button
              type="button"
              class="btn primary"
              data-testid="film-export-open"
              onClick={() => showMain('Deliver', 'films')}
            >
              Look at it large
            </button>
          )}
          {!job.published && (
            <button type="button" class="btn" onClick={onDrop}>
              Delete this export
            </button>
          )}
        </div>
      )}
    </section>
  );
}
