import { useEffect, useRef, useState } from 'preact/hooks';
import { filmTimecode } from '@3d-editor/core';
import { serverConfig, workspace } from '../../app/store';
import { exportFinished, videoExportFileUrl, type ExportFile, type ExportJob } from '../../io/store-client';
import { transportOf } from '../../playback/transport';
import {
  formatBytes,
  formatSeconds,
  projectOnServer,
  serverExportReason,
} from '../../ui/dialogs/ExportVideoDialog';
import { TextField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { showMain, type PanelProps } from '../../ui/panels';
import { FILE_NAMES, STATUS } from './ExportPanel';
import { filmJobsOf, isMaster, type FilmJobs } from './jobs';
import { LocalFilmList } from './LocalFilm';
import './deliver.css';

/*
 * The finished films of the project: those kept under a name and a version first, then the other exports.
 * One is played large; from any moment of it the edit is one press away.
 */

const kind = (job: ExportJob, k: ExportFile['kind'], end = '') =>
  job.files.find((f) => f.kind === k && f.name.endsWith(end));

/** Published films by name, the newest version first; then the rest, newest first. */
export function filmGroups(list: readonly ExportJob[]): { title: string; jobs: ExportJob[] }[] {
  const names = new Map<string, ExportJob[]>();
  for (const j of list)
    if (j.published) names.set(j.published.name, [...(names.get(j.published.name) ?? []), j]);
  const out = [...names].map(([title, jobs]) => ({
    title,
    jobs: jobs.sort((a, b) => b.published!.version - a.published!.version),
  }));
  const rest = list.filter((j) => !j.published);
  if (rest.length) out.push({ title: out.length ? 'Not published' : 'Exports', jobs: rest });
  return out;
}

const day = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export function FilmsPage({ s }: PanelProps) {
  const films = filmJobsOf(s.id);
  const reason = serverExportReason(serverConfig.value, projectOnServer(s));
  useEffect(() => (reason ? undefined : films.watch()), [films, reason]);
  const list = films.list.value;
  const job = list.find((j) => j.id === films.shown.value) ?? null;
  if (!list.length)
    return (
      <div class="films-none" data-testid="films-none">
        <p>
          {(reason &&
            `${reason} This browser can make the film: press Export the film in the panel Export.`) ??
            (films.loaded.value
              ? 'No film was made yet. Choose what it is for in the panel Export, then press Export the film.'
              : 'Looking for finished films…')}
        </p>
        <LocalFilmList s={s} />
      </div>
    );
  return (
    <div class="films" data-testid="films">
      <nav class="films-list" aria-label="Finished films">
        {filmGroups(list).map((g) => (
          <section key={g.title}>
            <h3>{g.title}</h3>
            {g.jobs.map((j) => (
              <Card key={j.id} job={j} chosen={j === job} onChoose={() => (films.shown.value = j.id)} />
            ))}
          </section>
        ))}
      </nav>
      {job && <FilmStage key={job.id} s={s} job={job} films={films} />}
    </div>
  );
}

function Card({ job, chosen, onChoose }: { job: ExportJob; chosen: boolean; onChoose: () => void }) {
  const poster = kind(job, 'poster', '.jpg');
  const p = job.published;
  return (
    <button
      type="button"
      class={`films-card ${chosen ? 'active' : ''}`}
      aria-pressed={chosen}
      data-testid="films-card"
      onClick={onChoose}
    >
      <span class="films-poster">
        {poster ? <img src={videoExportFileUrl(poster)} alt="" loading="lazy" /> : <Icon name="film" />}
        {!exportFinished(job.status) && <progress max={1} value={job.progress.fraction} />}
      </span>
      <span class="films-words">
        <b>{p ? `Version ${p.version}` : job.status === 'done' ? day(job.created_at) : STATUS[job.status]}</b>
        <span>
          {job.film!.width} × {job.film!.height}, {formatSeconds(job.film!.duration_s)}
        </span>
        {p?.note && <span class="films-note">{p.note}</span>}
      </span>
    </button>
  );
}

function FilmStage({ s, job, films }: { s: PanelProps['s']; job: ExportJob; films: FilmJobs }) {
  const video = useRef<HTMLVideoElement>(null);
  const [view, setView] = useState<'film' | 'sheet'>('film');
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const f = job.film!;
  const file = kind(job, 'film');
  const master = !!file && isMaster(file);
  const poster = kind(job, 'poster', '.jpg');
  const sheet = kind(job, 'contact_sheet');
  const p = job.published;
  const error = films.error.value;
  const found = [...(f.check?.findings ?? []), ...job.warnings];

  /** Shows in the edit what the player shows. */
  const toEdit = () => {
    const el = video.current;
    el?.pause();
    s.view.filmView.value = true;
    transportOf(s).seek(f.from + Math.floor((el?.currentTime ?? 0) * f.fps + 1e-3));
    showMain(workspace.peek(), null);
  };
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    setBusy(false);
  };
  return (
    <article class="films-stage" data-testid="films-stage" data-status={job.status}>
      <div class="films-screen">
        {view === 'sheet' && sheet ? (
          <a class="films-sheet" href={videoExportFileUrl(sheet)} target="_blank" rel="noreferrer">
            <img src={videoExportFileUrl(sheet)} alt="Contact sheet of the film" />
          </a>
        ) : master && job.status === 'done' ? (
          <div class="films-progress">
            <b>A master for other programs</b>
            <span>Browsers do not play it. Export the film as MP4 to look at it here.</span>
          </div>
        ) : file && job.status === 'done' ? (
          <video
            ref={video}
            controls
            playsInline
            preload="metadata"
            src={videoExportFileUrl(file)}
            poster={poster && videoExportFileUrl(poster)}
            data-testid="films-video"
          />
        ) : (
          <div class="films-progress" role="status">
            <b>{job.status === 'failed' ? (job.error ?? 'It failed.') : STATUS[job.status]}</b>
            {!exportFinished(job.status) && (
              <>
                <progress max={1} value={job.progress.fraction} aria-label="Progress of the export" />
                <span>
                  {job.progress.frames_done} of {job.progress.frames_total} frames
                  {job.progress.eta_s !== null && `, about ${formatSeconds(job.progress.eta_s)} left`}
                </span>
              </>
            )}
          </div>
        )}
      </div>
      <header class="films-head">
        <div>
          <h2>{p ? p.name : f.title || 'Film'}</h2>
          <p>
            {p && <b>Version {p.version} · </b>}
            {f.width} × {f.height} · {filmTimecode(f.frames, f.fps)} · {f.shots}{' '}
            {f.shots === 1 ? 'shot' : 'shots'} · {day(p?.at ?? job.created_at)}
            {typeof f.sound?.loudness === 'number' && ` · ${f.sound.loudness.toFixed(1)} LUFS`}
          </p>
          {p?.note && <p class="films-said">{p.note}</p>}
        </div>
        <div class="films-buttons">
          {sheet && (
            <button
              type="button"
              class="btn"
              aria-pressed={view === 'sheet'}
              onClick={() => setView(view === 'sheet' ? 'film' : 'sheet')}
            >
              {view === 'sheet' ? 'Play the film' : 'Contact sheet'}
            </button>
          )}
          {file && job.status === 'done' && !master && (
            <button
              type="button"
              class="btn"
              data-testid="films-to-edit"
              title="Go to this moment of the film in the editor, to change it or to write a note"
              onClick={toEdit}
            >
              Go to this moment
            </button>
          )}
          {file && job.status === 'done' && (
            <a class="btn" href={videoExportFileUrl(file)} download={file.name}>
              Download ({formatBytes(file.bytes)})
            </a>
          )}
          {file && job.status === 'done' && !master && (
            <button
              type="button"
              class={`btn ${p ? '' : 'primary'}`}
              data-testid="films-publish"
              aria-expanded={naming}
              onClick={() => setNaming(!naming)}
            >
              {p ? 'Rename' : 'Publish…'}
            </button>
          )}
        </div>
      </header>
      {naming && (
        <PublishForm
          job={job}
          busy={busy}
          onSend={(body) =>
            void act(async () => {
              if (await films.publish(job.id, body)) setNaming(false);
            })
          }
        />
      )}
      {error && (
        <p class="deliver-error" role="alert">
          {error}
        </p>
      )}
      {found.length > 0 && (
        <div class="deliver-found">
          <b>Worth a look</b>
          <ul>
            {found.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      <footer class="films-foot">
        {job.files
          .filter((x) => x.kind !== 'film')
          .map((x) => (
            <a key={x.name} href={videoExportFileUrl(x)} download={x.name} title={x.name}>
              {FILE_NAMES[x.kind] ?? x.name}
              {x.kind === 'poster' || x.kind === 'subtitles' ? ` (${x.name.split('.').pop()})` : ''}
              <span>{formatBytes(x.bytes)}</span>
            </a>
          ))}
        <span class="films-gap" />
        {p ? (
          <button
            type="button"
            class="btn"
            disabled={busy}
            data-testid="films-take-back"
            title="It is then an export like the others, which go after a while"
            onClick={() => void act(() => films.publish(job.id, { publish: false }))}
          >
            Take back
          </button>
        ) : (
          <button
            type="button"
            class="btn"
            disabled={busy}
            data-testid="films-delete"
            onClick={() => void act(() => films.drop(job.id))}
          >
            {exportFinished(job.status) ? 'Delete' : 'Cancel'}
          </button>
        )}
      </footer>
    </article>
  );
}

function PublishForm(p: {
  job: ExportJob;
  busy: boolean;
  onSend: (body: { name?: string; note?: string }) => void;
}) {
  const was = p.job.published;
  const [name, setName] = useState(was?.name ?? p.job.film!.title);
  const [note, setNote] = useState(was?.note ?? '');
  return (
    <form
      class="films-form"
      data-testid="films-form"
      onSubmit={(e) => {
        e.preventDefault();
        p.onSend({ ...(name.trim() ? { name: name.trim() } : {}), note });
      }}
    >
      <label>
        <span>Name</span>
        <TextField value={name} onChange={setName} placeholder="The title of the film" testId="films-name" />
      </label>
      <label>
        <span>What is new, or whom it is for</span>
        <TextField value={note} onChange={setNote} testId="films-note" />
      </label>
      <button type="submit" class="btn primary" disabled={p.busy} data-testid="films-send">
        {was ? 'Save' : 'Publish'}
      </button>
      <p>
        {was
          ? 'Its version and its files stay as they are.'
          : 'A published film keeps its files until it is taken back. The same name again makes its next version. Whoever may open the project sees it, nobody else.'}
      </p>
    </form>
  );
}
