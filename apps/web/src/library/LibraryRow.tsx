import { useEffect } from 'preact/hooks';
import { isOutOfDate, type ThingOrigin } from '@3d-editor/core';
import type { ProjectSession } from '../project/session';
import { Row } from '../ui/fields/fields';
import { bringUpToDate, busyItems } from './bring';
import { dayOf } from './labels';
import { refreshShelf, shelfState } from './shelf';

/** How old what is known of the library may be when an object that came from it is looked at (ms). */
const FRESH_MS = 10_000;

/** Where an object was brought in from, and its later version when the library has one. */
export function LibraryRow({ s, root, origin }: { s: ProjectSession; root: string; origin: ThingOrigin }) {
  useEffect(() => {
    if (origin.item) void refreshShelf(FRESH_MS);
  }, [root]);
  const item = origin.item ? shelfState.value.items?.find((i) => i.id === origin.item) : undefined;
  // (a place is not brought up to date: what was built on in it would go)
  const later = item && item.kind !== 'SET' && isOutOfDate(origin, item) ? item : null;
  const busy = later && busyItems.value.has(later.id);
  return (
    <Row
      label="Library"
      title="Where this was brought in from, and whether the library has a later version of it"
    >
      <div class="library-origin" data-testid="object-library">
        <span title={`Brought in ${dayOf(origin.at)}`}>
          {origin.name}
          {origin.project ? ` from ‘${origin.project}’` : ''}
        </span>
        {later ? (
          <button
            class="btn"
            disabled={!!busy}
            data-testid="object-library-update"
            title={`Saved ${dayOf(later.saved_at)}. Its shape, rig, clothes and surfaces become those of the later version; its place and its acting stay`}
            onClick={() => void bringUpToDate(s, root, later)}
          >
            {busy ? 'Updating…' : 'Bring Up to Date'}
          </button>
        ) : (
          item && item.kind !== 'SET' && <span class="hint">up to date</span>
        )}
      </div>
    </Row>
  );
}
