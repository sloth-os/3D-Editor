import { useEffect, useState } from 'preact/hooks';
import { dialog } from '../app/store';
import { hoveredArea, paletteOpen, popupMenu, viewport } from '../editor/editor';
import { cutOf } from '../playback/film';
import { transportOf } from '../playback/transport';
import type { ProjectSession } from '../project/session';
import { viewInFrame } from '../ui/director/shots';
import { NumberField } from '../ui/fields/fields';
import { Icon } from '../ui/icons';
import type { ViewportEngine } from '../viewport/engine';
import { framesIn, markHere, shotHere } from './edit/camera-marks';

/*
 * Looking round for another picture of the film (docs/film-interface.md, "Another picture"): the view has left the
 * film where its camera stood, the frame of the film lies over it (viewport/engine.ts lookRound), and here are the
 * lens, and the two ways back.
 */

const IN_A_FIELD = 'input, textarea, select, button, [contenteditable], [role=menu], [role=tree]';

export function Viewfinder({ s, engine }: { s: ProjectSession; engine: ViewportEngine }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const cb = () => redraw((n) => n + 1);
    engine.onAfterRender.add(cb);
    return () => engine.onAfterRender.delete(cb);
  }, [engine]);
  // what the shot is, and where in it one is
  void cutOf(s).value;
  void s.state.$frame.value;
  const shot = shotHere(s);
  const at = shot && framesIn(s, shot);
  const inShot = shot !== null && at !== null;
  const turns = s.view.finderTurns.value;
  // how wide the frame is, in heights of the viewport
  const width = (engine.cameraFrameRect()?.w ?? 0) / Math.max(1, engine.height);

  const back = () => {
    // (the scene can have been moved to a frame the film does not have)
    if (!inShot) transportOf(s).seek(transportOf(s).frame.peek());
    s.view.filmView.value = true;
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      // what else has the keys now
      if (hoveredArea.peek() !== 'viewport' || dialog.peek() || paletteOpen.peek() || popupMenu.peek())
        return;
      if (viewport.interaction?.modal || viewport.interaction?.guided.peek()) return;
      if ((e.target as HTMLElement | null)?.closest?.(IN_A_FIELD)) return;
      e.preventDefault();
      if (e.key === 'Enter') markHere(s);
      else back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div class="film-corner finder" data-testid="viewfinder">
      <span class="film-time">
        {inShot ? `${(at / shot.speed / s.doc.getScene().fps).toFixed(1)} s` : ''}
        <span>{inShot ? shot.shot.name : 'No shot at this frame'}</span>
      </span>
      <div onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          class={`btn ${turns ? 'active' : ''}`}
          title="Dragging turns the camera where it stands, not round whom it shows (the right button always does)"
          aria-pressed={turns}
          data-testid="finder-turns"
          onClick={() => (s.view.finderTurns.value = !turns)}
        >
          Turn
        </button>
        <span class="finder-lens" title="The lens: a longer one shows less, larger">
          <NumberField
            value={width ? viewInFrame(engine.pose, width).lens_mm : NaN}
            min={12}
            max={200}
            step={1}
            precision={0}
            unit="mm"
            testId="finder-lens"
            onChange={(mm) =>
              width && engine.setPose({ ...engine.pose, fovY: 2 * Math.atan(18 / (mm * width)) })
            }
          />
        </span>
        <button
          type="button"
          class="btn"
          title="Back to the film (Escape)"
          data-testid="finder-back"
          onClick={back}
        >
          Back
        </button>
        <button
          type="button"
          class="btn primary"
          title="The camera of the shot is at this picture at this moment (Enter)"
          disabled={!inShot}
          data-testid="finder-mark"
          onClick={() => markHere(s)}
        >
          <Icon name="cameraAdd" /> Mark here
        </button>
      </div>
    </div>
  );
}
