import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  sceneChanges,
  type ConformedPart,
  type ConformResult,
  type FilmTimeline,
  type SceneChanges,
  type ScriptChange,
  type ScriptScene,
} from '@3d-editor/core';
import { toast } from '../../app/store';
import { backgroundRun, runInBackground } from '../../editor/background/run';
import type { ProjectSession } from '../../project/session';
import { runLong } from '../../stage/act';
import { Checkbox, Panel } from '../../ui/fields/fields';
import { goTo } from '../review/go';
import { placeOf } from './rewritten';
import { openPlace } from './state';

/*
 * What was written since a scene's shots were made, what it does to them, and the button that fits them
 * (docs/film-interface.md, "What the shots do not have yet"). film.conform does the work, in the background.
 */

const IS: Record<Exclude<ScriptChange['is'], 'KEPT'>, string> = {
  NEW: 'New',
  REWORDED: 'Other words',
  GONE: 'Gone',
  MOVED: 'Elsewhere',
};

/** What the operator tells of a scene, and the changes it told it of. */
interface Told {
  of: SceneChanges;
  parts: readonly ConformedPart[];
  left: readonly string[];
}

export function Rewritten({ s, scene, film }: { s: ProjectSession; scene: ScriptScene; film: FilmTimeline }) {
  const [then, setThen] = useState(true);
  const [remove, setRemove] = useState(false);
  const [told, setTold] = useState<Told | null>(null);
  const changes = useMemo(() => sceneChanges(s.doc, scene), [s, scene, film]);
  useEffect(() => setTold(null), [changes]);
  if (!changes?.changed) return null;
  const busy = backgroundRun.value !== null;
  const parts = changes.parts.filter((p) => p.is !== 'KEPT');
  const look = async (): Promise<void> => {
    const r = await runLong(s, 'film.conform', { scene: scene.number });
    const one = (r?.result as ConformResult | undefined)?.scenes[0];
    if (one) setTold({ of: changes, parts: one.parts, left: one.left_over });
  };
  const fit = async (): Promise<void> => {
    const r = await runInBackground(s, 'film.conform', {
      scene: scene.number,
      apply: true,
      finish: then,
      remove,
    });
    const one = r?.ok && (r.result as ConformResult).scenes[0];
    if (!one) return;
    const { made, longer } = one;
    const time =
      Math.abs(longer) < 0.05
        ? 'as long as before'
        : `${Math.abs(longer).toFixed(1)} s ${longer > 0 ? 'longer' : 'shorter'}`;
    toast(
      `Scene ${scene.number}: ${made.length ? `${made.length} new shot${made.length > 1 ? 's' : ''}, ` : ''}${time}`,
    );
  };
  const go = (p: ScriptChange): void => {
    const at = placeOf(s.doc.getScript(), scene, p);
    if (at) openPlace(s, scene.number, at[0]);
    else {
      const shot = film.shots.find((x) => x.shot.id === p.places[0]?.shot);
      if (shot) goTo(s, shot.start);
    }
  };
  const known = told?.of === changes ? told : null;
  return (
    <Panel title={`Rewritten since its shots (${parts.length})`} id="story:rewritten">
      <ul class="scene-rewritten" data-testid="scene-rewritten">
        {parts.map((p, i) => {
          const does = known?.parts[i];
          return (
            <li key={i} data-is={p.is}>
              <button type="button" onClick={() => go(p)}>
                <i>{IS[p.is as keyof typeof IS]}</i>
                <span>
                  {p.speaker && <b>{p.speaker} </b>}
                  {p.text}
                </span>
                {p.was && <del>{p.was}</del>}
                {does?.does && <small>{does.does}</small>}
                {does?.not_done && <small class="not">{does.not_done}</small>}
              </button>
            </li>
          );
        })}
      </ul>
      <Checkbox value={then} label="Then speak and act it" testId="rewritten-then" onChange={setThen} />
      <Checkbox
        value={remove}
        label="Take out shots nothing is left of"
        testId="rewritten-remove"
        onChange={setRemove}
      />
      {known && known.left.length > 0 && <p class="hint">Nothing is left of {known.left.join(', ')}.</p>}
      <div class="scene-fit">
        <button
          type="button"
          class="btn"
          disabled={busy}
          data-testid="rewritten-look"
          onClick={() => void look()}
        >
          What it does to them
        </button>
        <button
          type="button"
          class="btn primary"
          disabled={busy}
          data-testid="rewritten-fit"
          onClick={() => void fit()}
        >
          Fit the shots
        </button>
      </div>
    </Panel>
  );
}
