import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  filmExportSize,
  filmTimecode,
  type FilmExportInput,
  type FilmFileName,
  type FilmSize,
  type FilmSubtitleMode,
} from '@3d-editor/core';
import { readStorage, writeStorage } from '../../app/safe-storage';
import { serverConfig } from '../../app/store';
import {
  deleteVideoExport,
  exportFinished,
  listVideoExports,
  startFilmExport,
  videoExportFileUrl,
  type ExportFile,
  type ExportJob,
} from '../../io/store-client';
import { transportOf } from '../../playback/transport';
import { filmRevisionOf } from '../../project/revisions';
import {
  formatBytes,
  formatSeconds,
  projectOnServer,
  serverExportReason,
  useExportPolling,
} from '../../ui/dialogs/ExportVideoDialog';
import { Checkbox, EnumButtons, Panel, Row, SelectField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import '../edit/edit.css';
import './deliver.css';

/*
 * Making the film's file: what it is for (a preset) or each setting, then the job on the server with its
 * progress, the finished film to look at, its files, and what the check of the file found.
 */

/** What of an export is chosen here; kept in the browser for the next film. */
export interface DeliverChoice {
  size: FilmSize | 'own';
  quality: 'draft' | 'standard' | 'high';
  codec: 'h264' | 'vp9';
  video_quality: 'small' | 'good' | 'best';
  subtitles: FilmSubtitleMode | 'own';
  part: 'ALL' | 'RANGE';
  files: FilmFileName[];
}

const START: DeliverChoice = {
  size: '1080p',
  quality: 'standard',
  codec: 'h264',
  video_quality: 'good',
  subtitles: 'own',
  part: 'ALL',
  files: ['poster', 'contact_sheet'],
};

const PRESETS: readonly { id: string; label: string; about: string; set: Partial<DeliverChoice> }[] = [
  {
    id: 'look',
    label: 'A look',
    about: 'Small and quick, to see how it runs',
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
];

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
  { id: 'contact_sheet', label: 'All shots on a sheet' },
  { id: 'mix', label: 'Sound alone (WAV)' },
  { id: 'stems', label: 'Speech, music and effects apart' },
  { id: 'shot_list', label: 'List of the shots' },
  { id: 'credits', label: 'Credits as text' },
];

/** The body of the request. `range`: film frames, the end exclusive. */
export function deliverParams(c: DeliverChoice, range: readonly [number, number] | null): FilmExportInput {
  return {
    ...(c.size === 'own' ? {} : { size: c.size }),
    quality: c.quality,
    codec: c.codec,
    video_quality: c.video_quality,
    ...(c.subtitles === 'own' ? {} : { subtitles: c.subtitles }),
    files: [...c.files],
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
      codec: is(v.codec, ['h264', 'vp9'], START.codec),
      video_quality: is(v.video_quality, ['small', 'good', 'best'], START.video_quality),
      subtitles: is(v.subtitles, ['own', 'NONE', 'FILES', 'SOFT', 'BURN'], START.subtitles),
      part: 'ALL',
      files: Array.isArray(v.files)
        ? FILES.map((x) => x.id).filter((x) => v.files!.includes(x))
        : START.files,
    };
  } catch {
    return START;
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ExportPanel({ s }: PanelProps) {
  void filmRevisionOf(s).value;
  const t = transportOf(s);
  const { film } = t.cut.value;
  const range = t.range.value;
  const cfg = serverConfig.value;
  const reason = serverExportReason(cfg, projectOnServer(s));
  const [choice, setChoice] = useState<DeliverChoice>(kept);
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const gone = useRef(new Set<string>());
  const job = jobs.find((j) => j.id === shown) ?? null;
  const set = (patch: Partial<DeliverChoice>) => {
    const next = { ...choice, ...patch };
    setChoice(next);
    writeStorage(KEY, JSON.stringify(next));
  };

  useEffect(() => {
    if (reason) return;
    const ctrl = new AbortController();
    listVideoExports(s.id, ctrl.signal)
      .then((list) => {
        const films = list.filter((j) => j.film);
        setJobs(films);
        setShown((id) => id ?? films.find((j) => !exportFinished(j.status))?.id ?? films[0]?.id ?? null);
      })
      .catch((e: unknown) => ctrl.signal.aborted || setError(message(e)));
    return () => ctrl.abort();
  }, [s.id, reason]);
  const onJob = useCallback((j: ExportJob) => {
    // an answer from before it was cancelled
    if (!gone.current.has(j.id)) setJobs((list) => list.map((x) => (x.id === j.id ? j : x)));
  }, []);
  useExportPolling(reason ? null : s.id, job, onJob, setError);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const j = await startFilmExport(s.id, deliverParams(choice, range));
      setJobs((list) => [j, ...list]);
      setShown(j.id);
    } catch (e) {
      setError(message(e));
    }
    setBusy(false);
  };
  const drop = async (j: ExportJob) => {
    gone.current.add(j.id);
    try {
      await deleteVideoExport(s.id, j.id);
      setJobs((list) => list.filter((x) => x.id !== j.id));
      setShown((id) => (id === j.id ? null : id));
    } catch (e) {
      gone.current.delete(j.id);
      setError(message(e));
    }
  };

  const preset = PRESETS.find((p) =>
    Object.entries({ subtitles: 'own', ...p.set }).every(
      ([k, v]) => JSON.stringify(choice[k as keyof DeliverChoice]) === JSON.stringify(v),
    ),
  );
  const size = filmExportSize(s.doc.getRender(), choice.size === 'own' ? {} : { size: choice.size });
  const part = choice.part === 'RANGE' && range ? range[1] - range[0] : film.length;
  const running = !!job && !exportFinished(job.status);
  return (
    <div class="film-panel deliver" data-testid="film-export">
      <div class="deliver-presets" role="group" aria-label="What the film is for">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            class={`btn ${preset?.id === p.id ? 'active' : ''}`}
            aria-pressed={preset?.id === p.id}
            data-testid={`film-export-preset-${p.id}`}
            onClick={() => set({ subtitles: 'own', ...p.set })}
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
        <Row label="Pictures" title="How well the shots are drawn">
          <EnumButtons
            value={choice.quality}
            testId="film-export-quality"
            options={[
              { value: 'draft', label: 'Draft' },
              { value: 'standard', label: 'Good' },
              { value: 'high', label: 'Finest' },
            ]}
            onChange={(quality) => set({ quality })}
            compact
          />
        </Row>
        <Row label="File">
          <EnumButtons
            value={choice.codec}
            options={[
              { value: 'h264', label: 'MP4' },
              { value: 'vp9', label: 'WebM' },
            ]}
            onChange={(codec) => set({ codec })}
            compact
          />
        </Row>
        <Row label="Weight" title="How finely the video is encoded">
          <EnumButtons
            value={choice.video_quality}
            options={[
              { value: 'small', label: 'Small' },
              { value: 'good', label: 'Good' },
              { value: 'best', label: 'Best' },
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
              { value: 'BURN', label: 'In the picture' },
              { value: 'SOFT', label: 'To switch on and off' },
              { value: 'FILES', label: 'Only as files' },
              { value: 'NONE', label: 'None' },
            ]}
            onChange={(subtitles) => set({ subtitles })}
          />
        </Row>
        <Row label="Part">
          <EnumButtons
            value={range ? choice.part : 'ALL'}
            testId="film-export-part"
            title={range ? undefined : 'Set In and Out over the timeline to export a part'}
            options={[
              { value: 'ALL', label: 'All of it' },
              { value: 'RANGE', label: 'In to Out' },
            ]}
            onChange={(v) => set({ part: range ? v : 'ALL' })}
            compact
          />
        </Row>
      </Panel>
      <Panel title="Files beside it" id="deliver-files" defaultOpen={false}>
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
      <p class="hint" data-testid="film-export-sum">
        {size.width} × {size.height}, {film.fps} frames a second, {filmTimecode(part, film.fps)} long ({part}{' '}
        frames)
      </p>
      {reason ? (
        <p class="hint" data-testid="film-export-unavailable">
          {reason}
        </p>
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
        </div>
      )}
      {error && (
        <p class="deliver-error" role="alert" data-testid="film-export-error">
          {error}
        </p>
      )}
      {job && <Job key={job.id} job={job} onDrop={() => void drop(job)} />}
      {jobs.length > 1 && (
        <Panel title="Earlier exports" id="deliver-earlier">
          {jobs.map((j) => (
            <button
              key={j.id}
              type="button"
              class={`deliver-old ${j.id === shown ? 'active' : ''}`}
              onClick={() => setShown(j.id)}
            >
              <span>
                {new Date(j.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
              </span>
              <span>
                {j.film!.width} × {j.film!.height}
              </span>
              <span>{STATUS[j.status]}</span>
            </button>
          ))}
        </Panel>
      )}
    </div>
  );
}

const STATUS: Record<ExportJob['status'], string> = {
  queued: 'Waiting',
  running: 'Drawing',
  encoding: 'Finishing',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const NAMES: Partial<Record<ExportFile['kind'], string>> = {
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
          <video
            controls
            playsInline
            preload="metadata"
            src={videoExportFileUrl(film)}
            poster={poster && videoExportFileUrl(poster)}
            data-testid="film-export-video"
          />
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
                  {NAMES[x.kind] ?? x.name}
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
          <button type="button" class="btn" onClick={onDrop}>
            Delete this export
          </button>
        </div>
      )}
    </section>
  );
}
