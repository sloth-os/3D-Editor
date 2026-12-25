import type { ProjectSession } from '../../project/session';
import { formatBytes, formatSeconds } from '../../ui/dialogs/ExportVideoDialog';
import { localFilmsOf, type LocalFilm } from './local-films';
import './deliver.css';

/* The films made in this browser, with their progress, a player and their files. */

const STAGE = { sound: 'Listening to the sound', pictures: 'Drawing', finishing: 'Finishing' } as const;

const nameOf = (file: string, i: number): string =>
  i === 0
    ? 'The film'
    : file.endsWith('.srt')
      ? 'Subtitles (srt)'
      : file.endsWith('.vtt')
        ? 'Subtitles (vtt)'
        : file.endsWith('.jpg')
          ? 'Poster'
          : file.endsWith('.wav')
            ? 'Sound'
            : file.endsWith('.csv')
              ? 'Shot list'
              : 'Credits';

export function LocalFilmList({ s }: { s: ProjectSession }) {
  const films = localFilmsOf(s);
  return (
    <>
      {films.list.value.map((x) => (
        <One key={x.id} x={x} onDrop={() => films.drop(x.id)} />
      ))}
    </>
  );
}

function One({ x, onDrop }: { x: LocalFilm; onDrop: () => void }) {
  const p = x.progress;
  const f = x.film;
  return (
    <section class="deliver-job" data-testid="local-film" data-status={x.status}>
      {x.status === 'making' && (
        <>
          <div class="deliver-progress">
            <progress
              max={1}
              value={
                p?.stage === 'pictures' ? p.done / Math.max(1, p.total) : p?.stage === 'finishing' ? 1 : 0
              }
              aria-label="Progress of the export"
            />
            <span>
              {STAGE[p?.stage ?? 'sound']}
              {p?.stage === 'pictures' && `, ${p.done} of ${p.total} frames`}
              {p?.left ? `, about ${formatSeconds(p.left)} left` : ''}
            </span>
          </div>
          <p class="hint">
            Keep this page open. You can go on working: the film shows the project as it was.
          </p>
          <div class="film-buttons">
            <button type="button" class="btn" data-testid="local-film-cancel" onClick={onDrop}>
              Cancel
            </button>
          </div>
        </>
      )}
      {x.status === 'failed' && (
        <p class="deliver-error" role="alert">
          {x.error}
        </p>
      )}
      {f && (
        <>
          <video controls playsInline preload="metadata" src={x.urls[0]} data-testid="local-film-video" />
          {f.warnings.length > 0 && (
            <div class="deliver-found">
              <b>Worth a look</b>
              <ul>
                {f.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          <p class="hint">
            {f.plan.width} × {f.plan.height}, made in this browser at{' '}
            {x.at.toLocaleTimeString([], { timeStyle: 'short' })}. Download it: it is gone when the page is
            closed.
          </p>
          <ul class="deliver-files">
            {f.files.map((file, i) => (
              <li key={file.name}>
                <a href={x.urls[i]} download={file.name} title={file.name} data-testid="local-film-file">
                  {nameOf(file.name, i)}
                </a>
                <span>{formatBytes(file.size)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {x.status !== 'making' && (
        <div class="film-buttons">
          <button type="button" class="btn" onClick={onDrop}>
            Delete it
          </button>
        </div>
      )}
    </section>
  );
}
