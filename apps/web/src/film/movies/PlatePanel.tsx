import { plateShort, plateStale, type FilmShot } from '@3d-editor/core';
import { useMemo } from 'preact/hooks';
import { openDialog } from '../../app/store';
import { run } from '../../editor/editor';
import { pickSeveral } from '../../io/movies';
import type { ProjectSession } from '../../project/session';
import { sceneRevisionOf } from '../../project/revisions';
import { NumberField, Panel, Row, SelectField } from '../../ui/fields/fields';
import './movies.css';

/* The finished picture of a shot in the inspector: which it is, whether it still fits, and the way back. */

const list = (names: readonly string[]): string =>
  names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ');

/** What is other than when the pictures went out, in words. */
export function staleWords(c: NonNullable<ReturnType<typeof plateStale>>): string {
  return [
    c.changed.length ? `changed: ${list(c.changed)}` : '',
    c.fresh.length ? `came in: ${list(c.fresh)}` : '',
    c.gone.length ? `gone: ${list(c.gone)}` : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function PlatePanel({ s, shot }: { s: ProjectSession; shot: FilmShot }) {
  const revision = sceneRevisionOf(s).value;
  const plate = shot.film.plate;
  const movie = plate ? s.doc.getMovie(plate.movie) : null;
  const stale = useMemo(() => (plate ? plateStale(s.doc, shot) : null), [s, shot, revision]);
  const short = plate && movie ? plateShort(shot, plate, movie) : 0;
  const movies = s.doc.listMovies();
  const set = (p: unknown) => void run('film.shot', { shot: shot.shot.id, plate: p }, 'ui');
  return (
    <Panel title="Finished picture" id="shot-plate" defaultOpen={!!plate}>
      <Row label="Shows" title="Pictures finished in another program, shown instead of drawing the shot">
        <SelectField
          value={plate?.movie ?? ''}
          options={[
            { value: '', label: 'The scene, drawn' },
            ...(plate && !movie ? [{ value: plate.movie, label: 'A picture that is gone' }] : []),
            ...movies.map((m) => ({ value: m.id, label: m.name })),
          ]}
          testId="plate-movie"
          onChange={(id) => set(id ? { movie: id } : null)}
        />
      </Row>
      {plate && (
        <>
          <Row label="From picture" title="Which of its pictures, from 0, the first frame of the shot shows">
            <NumberField
              value={plate.from}
              step={1}
              precision={0}
              min={-100_000}
              max={100_000}
              onChange={(v, final) => final && v !== plate.from && set({ movie: plate.movie, from: v })}
            />
          </Row>
          {movie?.light && (
            <Row label="Look">
              <SelectField
                value={plate.look}
                options={[
                  { value: 'DONE', label: 'Finished already' },
                  { value: 'APPLY', label: 'That of the shot' },
                ]}
                onChange={(look) => set({ movie: plate.movie, look })}
              />
            </Row>
          )}
          {short > 0 && (
            <p class="plate-note" data-testid="plate-short">
              It is {short} frame{short === 1 ? '' : 's'} shorter than the shot: its last picture stands still
              there.
            </p>
          )}
          {stale && (
            <p class="plate-note" role="status" data-testid="plate-stale">
              The shot was changed since these pictures went out ({staleWords(stale)}). Export its layers
              again and finish them anew, or draw the shot.
            </p>
          )}
          <div class="film-buttons">
            {stale && (
              <button
                type="button"
                class="btn"
                data-testid="plate-keep"
                title="The pictures are right as they are"
                onClick={() => set({ movie: plate.movie })}
              >
                They still fit
              </button>
            )}
            <button type="button" class="btn" data-testid="plate-back" onClick={() => set(null)}>
              Draw the shot
            </button>
          </div>
        </>
      )}
      {!plate && (
        <div class="film-buttons">
          <button
            type="button"
            class="btn"
            title="Numbered pictures or a ZIP archive of them, finished in another program"
            data-testid="plate-bring"
            onClick={() =>
              pickSeveral('.zip,.png,.jpg,.jpeg,.exr', (files) => openDialog('movies', { files }))
            }
          >
            Bring in finished pictures…
          </button>
        </div>
      )}
    </Panel>
  );
}
