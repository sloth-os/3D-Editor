import { session } from '../../app/store';
import { run, viewport } from '../../editor/editor';
import { dropPlace } from '../../ui/assets/drop';

/*
 * Tiles dragged into the viewport: a thing, an effect or a person comes to stand where it is dropped. The
 * drag carries the operator that makes it, and what the place is called in its parameters.
 */

const MADE_DRAG_TYPE = 'application/x-3d-editor-made';

/** Puts an operator on a drag; `location` is added where it is dropped. */
export function dragMade(e: DragEvent, id: string, params: Record<string, unknown>): void {
  e.dataTransfer?.setData(MADE_DRAG_TYPE, JSON.stringify({ id, params }));
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
}

/** What a tile may bring: nothing else that calls itself so is run. */
const DROPPED = new Set(['set.prop', 'fx.add', 'character.create']);

/** The viewport's drop; false when the drag brings something else. */
export function dropMade(e: DragEvent): boolean {
  const text = e.dataTransfer?.getData(MADE_DRAG_TYPE);
  const s = session.peek();
  const { engine } = viewport;
  if (!text || !s || !engine) return false;
  let made: { id?: unknown; params?: unknown };
  try {
    made = JSON.parse(text) as typeof made;
  } catch {
    return false;
  }
  if (typeof made.id !== 'string' || !DROPPED.has(made.id) || typeof made.params !== 'object') return false;
  const r = engine.canvas.getBoundingClientRect();
  const { location, settle } = dropPlace(s, engine, e.clientX - r.left, e.clientY - r.top);
  const done = run(made.id, { ...made.params, location: location.map((x) => Math.round(x * 1000) / 1000) });
  if (done) settle();
  return true;
}
