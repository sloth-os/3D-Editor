import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { searchItems, THING_KINDS, type LibraryItem, type ThingKind } from '@3d-editor/core';
import { openDialog, session } from '../app/store';
import { run } from '../editor/editor';
import type { MenuItem } from '../editor/menus';
import { Icon } from '../ui/icons';
import { MenuList } from '../ui/Menu';
import { attempt, bringItem, busyItems, ITEM_DRAG_TYPE, saveItemFile } from './bring';
import { dayOf, KIND_ICONS, KIND_LABELS } from './labels';
import { changeShelf, refreshShelf, shelf, shelfState } from './shelf';
import './library.css';

/*
 * My library in the Assets tab: what was kept, as cards. Add brings an item to the 3D cursor, a drag into the
 * viewport to where it is dropped; sets stay where they stood. What else can be done with an item is in its menu.
 */

/** How old what is shown may be when the tab is opened or the window is looked at again (ms). */
const FRESH_MS = 3000;

export function LibraryShelf({ views }: { views?: ComponentChildren }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ThingKind | null>(null);
  const [menu, setMenu] = useState<{ item: LibraryItem; x: number; y: number } | null>(null);
  useEffect(() => {
    const look = () => void refreshShelf(FRESH_MS);
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  const { items, error, loading } = shelfState.value;
  const all = items ?? [];
  const kinds = THING_KINDS.filter((k) => k === kind || all.some((i) => i.kind === k));
  const shown = searchItems(all, query, kind ?? undefined);
  return (
    <>
      <div class="asset-toolbar">
        {views}
        <div class="asset-search">
          <Icon name="search" size={13} />
          <input
            class="textfield"
            type="search"
            value={query}
            placeholder="Search my library"
            aria-label="Search my library"
            data-testid="library-search"
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
        <button
          class="btn"
          data-testid="library-save-selected"
          title="Keep what is selected in the library"
          onClick={() => run('library.save_dialog', {}, 'ui')}
        >
          <Icon name="plus" size={12} /> Save Selected…
        </button>
        <button
          class="btn flat icon"
          title={`Read the library again (it is ${shelf().where})`}
          aria-label="Read the library again"
          data-testid="library-refresh"
          onClick={() => void refreshShelf()}
        >
          <Icon name="loop" size={13} />
        </button>
      </div>
      {kinds.length > 1 && (
        <div class="asset-chips" role="toolbar" aria-label="Kinds" data-testid="library-kinds">
          <button class="asset-chip" aria-pressed={kind === null} onClick={() => setKind(null)}>
            All
          </button>
          {kinds.map((k) => (
            <button
              key={k}
              class="asset-chip"
              aria-pressed={kind === k}
              data-testid={`library-kind-${k}`}
              onClick={() => setKind(kind === k ? null : k)}
            >
              <Icon name={KIND_ICONS[k]} size={12} />
              {KIND_LABELS[k][1]}
            </button>
          ))}
        </div>
      )}
      <div class="asset-results" data-testid="library-items" aria-busy={loading}>
        {shown.length > 0 && (
          <div class="asset-grid" role="list">
            {shown.map((i) => (
              <ItemCard key={i.id} item={i} onMenu={(x, y) => setMenu({ item: i, x, y })} />
            ))}
          </div>
        )}
        {error ? (
          <div class="asset-empty" role="alert" data-testid="library-error">
            <span class="error-text">{error}</span>
            <button class="btn" onClick={() => void refreshShelf()}>
              Retry
            </button>
          </div>
        ) : !items ? (
          <div class="asset-note">Reading the library…</div>
        ) : !all.length ? (
          <div class="asset-empty" data-testid="library-empty">
            <Icon name="collection" size={28} />
            <span>
              Nothing kept yet. Select a character, a prop or a piece of a set and choose Save to Library… in
              the Object menu; it can then be brought into every project.
            </span>
          </div>
        ) : !shown.length ? (
          <div class="asset-empty" data-testid="library-none">
            <span>Nothing in the library matches.</span>
          </div>
        ) : (
          <div class="asset-note">
            {shown.length === all.length ? `${all.length} kept` : `${shown.length} of ${all.length}`},{' '}
            {shelf().where}
          </div>
        )}
      </div>
      {menu && <MenuList items={itemMenu(menu.item)} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </>
  );
}

const itemMenu = (i: LibraryItem): MenuItem[] => [
  { title: i.name },
  { label: 'Add', action: () => void bringItem(i), enabled: () => !!session.value },
  {
    label: 'Add with Its Acting',
    action: () => void bringItem(i, { motion: true }),
    enabled: () =>
      !!session.value && ['CHARACTER', 'OBJECT', 'EFFECT', 'LIGHT', 'COLLECTION'].includes(i.kind),
  },
  { sep: true },
  { label: 'Rename and Tags…', action: () => openDialog('library', { view: 'item', item: i }) },
  {
    label: 'Replace with Selected…',
    action: () => openDialog('library', { view: 'save', replace: i }),
    enabled: () => !!session.value?.state.activeId,
  },
  { label: 'Save as File', action: () => void saveItemFile(i) },
  { sep: true },
  {
    label: 'Throw Away…',
    action: () => {
      if (!confirm(`Throw '${i.name}' out of the library? Projects that have it keep what they have.`))
        return;
      void attempt(`Removing ${i.name}`, () => changeShelf((s) => s.remove(i.id)));
    },
  },
];

function ItemCard({ item: i, onMenu }: { item: LibraryItem; onMenu: (x: number, y: number) => void }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    void shelf()
      .picture(i)
      .catch(() => null)
      .then((url) => here && setSrc(url));
    return () => {
      here = false;
    };
  }, [i.id, i.revision]);
  const busy = busyItems.value.has(i.id);
  const add = () => void bringItem(i);
  const kind = KIND_LABELS[i.kind][0];
  return (
    <div
      class={`asset-card ${busy ? 'busy' : ''}`}
      role="listitem"
      tabIndex={0}
      draggable
      data-testid={`library-card-${i.name}`}
      title={`${i.name}: ${i.about || kind}${i.from ? `\nFrom '${i.from}', ${dayOf(i.saved_at)}` : ''}${
        i.tags.length ? `\nTags: ${i.tags.join(', ')}` : ''
      }\nDrag into the viewport, or Add to place it at the 3D cursor`}
      onDragStart={(e) => {
        if (!e.dataTransfer) return;
        e.dataTransfer.setData(ITEM_DRAG_TYPE, JSON.stringify(i));
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDblClick={(e) => {
        if (!(e.target as Element | null)?.closest('button')) add();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) add();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <div class="asset-thumb">
        {src ? (
          <img class="loaded" src={src} alt="" loading="lazy" decoding="async" draggable={false} />
        ) : (
          <Icon name={KIND_ICONS[i.kind]} size={34} />
        )}
      </div>
      <div class="asset-info">
        <div class="asset-name">{i.name}</div>
        <div class="asset-meta">
          <span class="asset-licence">{kind}</span>
          <span class="asset-provider">{i.tags.join(', ')}</span>
        </div>
      </div>
      <div class="asset-actions">
        <button class="btn" disabled={busy} data-testid={`library-add-${i.name}`} onClick={add}>
          {busy ? 'Adding…' : 'Add'}
        </button>
        <button
          class="btn icon library-more"
          aria-label={`More for ${i.name}`}
          title="More"
          data-testid={`library-menu-${i.name}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(r.left, r.bottom + 2);
          }}
        >
          <Icon name="menu" size={12} />
        </button>
      </div>
    </div>
  );
}
