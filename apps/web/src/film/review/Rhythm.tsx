import { useMemo } from 'preact/hooks';
import { filmPacing, filmTimecode, PACE_REFERENCES, type FilmShot } from '@3d-editor/core';
import { run } from '../../editor/editor';
import { transportOf } from '../../playback/transport';
import { chooseShots, editStateOf } from '../edit/state';
import type { PanelProps } from '../../ui/panels';
import { goTo } from './go';
import { fixWords } from './ReviewPanel';

/*
 * The rhythm of the cut (`film.pacing`): a bar for each shot, as high as the shot is long, over the time of
 * the film, with the mean length round each point as a line; what kind of film cuts like this, and what an
 * editor would look at again.
 */

const HEIGHT = 64;
/** The height of a bar: the root, so that a long take does not press the short ones flat. */
const share = (seconds: number, longest: number): number => Math.sqrt(seconds / Math.max(0.01, longest));

export function Rhythm({ s }: PanelProps) {
  const t = transportOf(s);
  const { film } = t.cut.value;
  const at = t.frame.value;
  const pace = useMemo(() => filmPacing(s.doc, undefined, film), [film]);
  const all = pace.film;
  if (!all) return null;
  const like = PACE_REFERENCES.find((x) => x.pace === all.pace)!.like;
  const seconds = (x: FilmShot) => x.length / film.fps;
  const hinted = new Set(pace.hints.flatMap((h) => h.shots));
  const wide = (frames: number): number => (frames / Math.max(1, film.length)) * 100;
  const line = pace.curve
    .map((c) => `${wide(c.at * film.fps)},${HEIGHT * (1 - share(c.seconds, all.longest))}`)
    .join(' ');
  return (
    <section class="rhythm" aria-label="The rhythm of the cut" data-testid="rhythm">
      <p>
        <b>{all.mean.toFixed(1)} s</b> a shot, from {all.shortest.toFixed(1)} to {all.longest.toFixed(1)} s,{' '}
        {Math.round(all.cuts_per_minute)} cuts a minute: like {like}.
      </p>
      <div class="rhythm-bars" style={{ height: `${HEIGHT}px` }}>
        {film.shots.map((x) => (
          <button
            key={x.shot.id}
            type="button"
            class={`${hinted.has(x.shot.id) ? 'hint' : ''} ${at >= x.start && at < x.start + x.length ? 'now' : ''}`}
            style={{
              left: `${wide(x.start)}%`,
              width: `${wide(x.length)}%`,
              height: `${share(seconds(x), all.longest) * 100}%`,
            }}
            title={`${x.shot.name}: ${seconds(x).toFixed(1)} s`}
            aria-label={`${x.shot.name}, ${seconds(x).toFixed(1)} seconds`}
            onClick={() => {
              editStateOf(s).chosen.value = chooseShots([x.shot.id]);
              goTo(s, x.start);
            }}
          />
        ))}
        <svg viewBox={`0 0 100 ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
          <polyline points={line} />
        </svg>
      </div>
      {pace.hints.length > 0 && (
        <ul>
          {pace.hints.map((h, i) => (
            <li key={`${h.code}${i}`} data-testid="rhythm-hint">
              <button type="button" class="btn flat" onClick={() => goTo(s, h.frame)}>
                {filmTimecode(h.frame, film.fps)}
              </button>
              <span>{fixWords(h.message)}</span>
              {h.do && (
                <button
                  type="button"
                  class="btn"
                  title={`${h.do.operator} ${JSON.stringify(h.do.params)}`}
                  onClick={() => run(h.do!.operator, h.do!.params, 'ui')}
                >
                  Do it
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
